"""Protect bound source words before importing Auto-Editor 31.7.2 v1 cuts.

This plans cuts only. The caller verifies the source/ASR receipts, owns output
publication and cancellation, and renders through the existing product chain.
"""
from fractions import Fraction
import math
from pathlib import Path
import re


def _identity(value):
    if (not isinstance(value, dict) or
            not isinstance(value.get("path"), str) or
            not Path(value["path"]).is_absolute() or
            not isinstance(value.get("sha256"), str) or
            not re.fullmatch(r"[0-9a-f]{64}", value["sha256"]) or
            type(value.get("bytes")) is not int or value["bytes"] <= 0):
        raise ValueError("AUTO_EDITOR_SOURCE_IDENTITY_REQUIRED")
    return {key: value[key] for key in ("path", "sha256", "bytes")}


def _seconds(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("AUTO_EDITOR_WORD_TIMING_INVALID")
    return Fraction(str(value))


def protect_timeline(timeline, words, *, fps, frame_count, source_identity,
                     words_source_identity=None):
    """Return protected v1, ordinary editing.selection and source/output maps.

    Both identities must come from the caller's verified video-to-ASR binding;
    supplying two matching dictionaries does not itself verify an ASR receipt.
    All words, including low-confidence words, receive 100 ms on either side.
    """
    source = _identity(source_identity)
    if _identity(words_source_identity) != source:
        raise ValueError("AUTO_EDITOR_WORD_SOURCE_MISMATCH")
    if not isinstance(timeline, dict) or timeline.get("version") != "1":
        raise ValueError("AUTO_EDITOR_V1_REQUIRED")
    if timeline.get("source") != source["path"]:
        raise ValueError("AUTO_EDITOR_TIMELINE_SOURCE_MISMATCH")
    if type(fps) not in (str, int, Fraction) or not isinstance(timeline.get("timebase"), str):
        raise ValueError("AUTO_EDITOR_TIMEBASE_INVALID")
    try:
        rate = Fraction(fps)
        timeline_rate = Fraction(timeline["timebase"])
    except (TypeError, ValueError, ZeroDivisionError, KeyError):
        raise ValueError("AUTO_EDITOR_TIMEBASE_INVALID") from None
    if rate <= 0 or timeline_rate != rate or type(frame_count) is not int or frame_count <= 0:
        raise ValueError("AUTO_EDITOR_TIMEBASE_MISMATCH")
    chunks = timeline.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        raise ValueError("AUTO_EDITOR_CHUNKS_REQUIRED")
    end = 0
    candidates = []
    for index, chunk in enumerate(chunks):
        if not isinstance(chunk, (list, tuple)) or len(chunk) != 3:
            raise ValueError("AUTO_EDITOR_CHUNK_INVALID")
        a, b, speed = chunk
        if (type(a) is not int or type(b) is not int or a != end or
                not a < b <= frame_count):
            raise ValueError("AUTO_EDITOR_CHUNK_TIMELINE_INVALID")
        if type(speed) not in (int, float) or speed not in (1, 99999):
            raise ValueError("AUTO_EDITOR_SPEED_UNSUPPORTED")
        if speed == 99999:
            candidates.append((index, a, b))
        end = b
    if end != frame_count:
        raise ValueError("AUTO_EDITOR_FRAME_COUNT_MISMATCH")
    if not isinstance(words, list) or not words:
        raise ValueError("AUTO_EDITOR_WORD_TIMELINE_REQUIRED")
    duration, previous, protected = Fraction(frame_count, 1) / rate, Fraction(0), []
    for word in words:
        if not isinstance(word, dict) or not isinstance(word.get("word"), str) or not word["word"].strip():
            raise ValueError("AUTO_EDITOR_WORD_TEXT_INVALID")
        a, b = _seconds(word.get("start")), _seconds(word.get("end"))
        if a < previous or b <= a or b > duration:
            raise ValueError("AUTO_EDITOR_WORD_TIMING_INVALID")
        protected.append((max(0, a - Fraction(1, 10)), min(duration, b + Fraction(1, 10))))
        previous = b
    safe = []
    for index, start, end in candidates:
        spans = [(Fraction(start, 1) / rate, Fraction(end, 1) / rate)]
        for left, right in protected:
            reduced = []
            for a, b in spans:
                if b <= left or a >= right:
                    reduced.append((a, b))
                else:
                    if a < left:
                        reduced.append((a, left))
                    if b > right:
                        reduced.append((right, b))
            spans = reduced
        for a, b in spans:
            start, end = math.ceil(a * rate), math.floor(b * rate)
            if end > start and Fraction(end - start, 1) / rate >= Fraction(3, 10):
                safe.append((index, start, end))
    chunks, segments, cuts, output, cursor = [], [], [], 0, 0
    for index, start, end in safe + [(None, frame_count, frame_count)]:
        if start > cursor:
            chunks.append([cursor, start, 1.0])
            segments.append({"sourceStartFrame": cursor, "sourceEndFrame": start,
                             "outputStartFrame": output, "outputEndFrame": output + start - cursor,
                             "sourceStartSeconds": float(Fraction(cursor, 1) / rate),
                             "sourceEndSeconds": float(Fraction(start, 1) / rate),
                             "outputStartSeconds": float(Fraction(output, 1) / rate),
                             "outputEndSeconds": float(Fraction(output + start - cursor, 1) / rate)})
            output += start - cursor
        if end > start:
            chunks.append([start, end, 99999.0])
            cuts.append({"originalChunkIndex": index, "sourceStartFrame": start,
                         "sourceEndFrame": end, "outputFrame": output,
                         "sourceStartSeconds": float(Fraction(start, 1) / rate),
                         "sourceEndSeconds": float(Fraction(end, 1) / rate),
                         "outputSeconds": float(Fraction(output, 1) / rate)})
        cursor = end
    if not segments:
        raise ValueError("AUTO_EDITOR_EMPTY_OUTPUT")
    if len(segments) > 10000:
        raise ValueError("AUTO_EDITOR_SELECTION_LIMIT_EXCEEDED")
    return {
        "sourceIdentity": source,
        "timeline": {"version": "1", "source": source["path"],
                     "timebase": str(rate), "chunks": chunks},
        "selection": {"mode": "keep", "ranges": [
            {"startSeconds": s["sourceStartSeconds"], "endSeconds": s["sourceEndSeconds"]}
            for s in segments]},
        "cuts": cuts, "segments": segments,
        "summary": {"sourceFrames": frame_count, "outputFrames": output,
                    "removedFrames": frame_count - output,
                    "removedSeconds": float(Fraction(frame_count - output, 1) / rate),
                    "outputSeconds": float(Fraction(output, 1) / rate),
                    "wordMarginSeconds": .1, "minimumCutSeconds": .3,
                    "status": "SAFE_CUTS_PLANNED" if cuts else "NO_SAFE_CUTS"},
    }
