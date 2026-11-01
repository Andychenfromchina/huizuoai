"""First-final dialogue review; keeps original ASR, word timing and review evidence."""
import hashlib
import json
import math
import re


def _require(value):
    if not value:
        raise ValueError("DIALOGUE_PLAN_INVALID")


def _fields(value, keys):
    _require(isinstance(value, dict) and set(value) == set(keys))


def _text(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= limit and not re.search(r"[\x00-\x1f\x7f]", value)


CONTEXT_CORRECTION_LIMIT = 8
CONTEXT_KINDS = ("COMMON_WORD", "PROTECTED_ENTITY", "AMOUNT", "UNCERTAIN")


def context_correction_applies(original, replacement, context=None):
    if context != "COMMON_WORD":
        return False
    han = r"[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f]+"
    if not re.fullmatch(han, original) or not re.fullmatch(han, replacement) or not 1 <= len(original) <= 4 or len(original) != len(replacement):
        return False
    changes = [(a, b) for a, b in zip(original, replacement) if a != b]
    return 1 <= len(changes) <= 2 and all(a not in "不没未无别非莫勿否" and b not in "不没未无别非莫勿否〇零一二两三四五六七八九十百千万亿" for a, b in changes)


def validate_dialogue_plan(request, words):
    plan = request["snapshot"].get("dialoguePlan")
    if plan is None:
        return None
    _fields(plan, ("attemptId", "transcriptSha256", "ranges", "reason", "dialogue"))
    d = plan["dialogue"]
    _fields(d, ("task", "operationId", "sourceSha256", "wavSha256", "coordinateSystem", "corrections", "sentences")
            + (("coverage",) if "coverage" in d else ()) + (("contextProposalCount",) if "contextProposalCount" in d else ()))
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
    coverage = d.get("coverage", "all-words")
    _require(coverage in ("all-words", "selected-ranges"))
    expected = list(range(len(words)))
    if coverage == "selected-ranges":
        ranges = plan["ranges"]
        _require(isinstance(ranges, list) and 0 < len(ranges) <= 1000)
        end = 0
        for r in ranges:
            _fields(r, ("startSeconds", "endSeconds"))
            a, b = r["startSeconds"], r["endSeconds"]
            _require(all(type(v) in (int, float) and math.isfinite(v) for v in (a, b)) and end <= a < b)
            _require(not any(w["start"] < edge < w["end"] for w in words for edge in (a, b)))
            end = b
        expected = [i for i, w in enumerate(words) if any(r["startSeconds"] <= w["start"] and w["end"] <= r["endSeconds"] for r in ranges)]
    covered = []
    for sentence in d["sentences"]:
        _fields(sentence, ("firstWordIndex", "lastWordIndex"))
        first, last = sentence["firstWordIndex"], sentence["lastWordIndex"]
        _require(type(first) is int and type(last) is int and 0 <= first <= last < len(words))
        indices = list(range(first, last + 1))
        _require(indices == expected[len(covered):len(covered) + len(indices)])
        covered.extend(indices)
    _require(covered == expected and bool(expected))
    allowed = set(expected)
    _require(isinstance(d["corrections"], list) and len(d["corrections"]) <= 1000)
    replacements, seen = [], set()
    current_contextual = sum(1 for c in d["corrections"] if isinstance(c, dict) and isinstance(c.get("evidence"), dict)
        and c["evidence"].get("kind") == "CONTEXT_ONLY" and c.get("text") != c.get("originalText"))
    contextual = d.get("contextProposalCount", current_contextual)
    _require(type(contextual) is int and current_contextual <= contextual <= 1000)
    for change in d["corrections"]:
        _fields(change, ("wordIndex", "originalText", "text", "evidence"))
        _fields(change["evidence"], ("kind", "note") + (("context",) if isinstance(change["evidence"], dict) and "context" in change["evidence"] else ()))
        index, evidence = change["wordIndex"], change["evidence"]
        _require(type(index) is int and index in allowed and index not in seen)
        _require(change["originalText"] == words[index]["word"] and _text(change["text"], 120)
            and evidence["kind"] in ("AUDIO_REVIEW", "USER_CONFIRMED", "CONTEXT_ONLY", "EXPLICIT_REVISION") and _text(evidence["note"], 1024))
        _require("context" not in evidence or evidence["kind"] == "CONTEXT_ONLY" and evidence["context"] in CONTEXT_KINDS)
        seen.add(index)
        if change["text"] != change["originalText"] and (evidence["kind"] != "CONTEXT_ONLY"
                or contextual <= CONTEXT_CORRECTION_LIMIT and context_correction_applies(change["originalText"], change["text"], evidence.get("context"))):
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
