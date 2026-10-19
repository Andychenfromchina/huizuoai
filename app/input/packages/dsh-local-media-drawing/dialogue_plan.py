"""First-final dialogue review; keeps original ASR, word timing and review evidence."""
import hashlib
import json
import re


def _require(value):
    if not value:
        raise ValueError("DIALOGUE_PLAN_INVALID")


def _fields(value, keys):
    _require(isinstance(value, dict) and set(value) == set(keys))


def _text(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= limit and not re.search(r"[\x00-\x1f\x7f]", value)


def validate_dialogue_plan(request, words):
    plan = request["snapshot"].get("dialoguePlan")
    if plan is None:
        return None
    _fields(plan, ("attemptId", "transcriptSha256", "ranges", "reason", "dialogue"))
    d = plan["dialogue"]
    _fields(d, ("task", "operationId", "sourceSha256", "wavSha256", "coordinateSystem", "corrections", "sentences"))
    _fields(d["task"], ("sessionId", "taskId"))
    snapshot, content = request["snapshot"], request["content"]
    content_hash = hashlib.sha256(json.dumps({"transcriptRefs": content.get("transcripts"), "wav": content.get("wav")},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    _require(request["mode"] == "final" and plan["transcriptSha256"] == content_hash
        and d["task"] == {key: snapshot[key] for key in ("sessionId", "taskId")}
        and d["operationId"] == snapshot.get("operationId")
        and d["sourceSha256"] == request["source"]["sha256"]
        and d["wavSha256"] == content.get("wav", {}).get("sha256")
        and d["coordinateSystem"] == "SOURCE_WAV_ABSOLUTE_SECONDS"
        and request.get("editing", {}).get("selection") == {"mode": "keep-words", "ranges": plan["ranges"]})
    _require(isinstance(d["sentences"], list) and 0 < len(d["sentences"]) <= 20000)
    next_index = 0
    for sentence in d["sentences"]:
        _fields(sentence, ("firstWordIndex", "lastWordIndex"))
        first, last = sentence["firstWordIndex"], sentence["lastWordIndex"]
        _require(type(first) is int and type(last) is int and first == next_index and first <= last < len(words))
        next_index = last + 1
    _require(next_index == len(words))
    _require(isinstance(d["corrections"], list) and len(d["corrections"]) <= 1000)
    replacements, seen = [], set()
    for change in d["corrections"]:
        _fields(change, ("wordIndex", "originalText", "text", "evidence"))
        _fields(change["evidence"], ("kind", "note"))
        index, evidence = change["wordIndex"], change["evidence"]
        _require(type(index) is int and 0 <= index < len(words) and index not in seen)
        _require(change["originalText"] == words[index]["word"] and _text(change["text"], 120)
            and evidence["kind"] in ("AUDIO_REVIEW", "USER_CONFIRMED", "CONTEXT_ONLY", "EXPLICIT_REVISION") and _text(evidence["note"], 1024))
        seen.add(index)
        if evidence["kind"] != "CONTEXT_ONLY" and change["text"] != change["originalText"]:
            replacements.append({"wordIndex": index, "text": change["text"]})
    revision = request.get("subtitleRevision")
    _require((revision is None and not replacements) or isinstance(revision, dict) and revision.get("replacements") == replacements)
    return d


def dialogue_segments(dialogue, word_indices, mapped_words):
    """Use semantic boundaries first; visual wrapping remains in timeline_cues."""
    by_index = dict(zip(word_indices, mapped_words))
    segments = []
    for sentence in dialogue["sentences"]:
        retained = [by_index[i] for i in range(sentence["firstWordIndex"], sentence["lastWordIndex"] + 1) if i in by_index]
        if retained:
            segments.append({"words": retained, "text": "".join(w["word"] for w in retained),
                "start": retained[0]["start"], "end": retained[-1]["end"]})
    return segments
