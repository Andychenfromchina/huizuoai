#!/usr/bin/env python3
"""Transcribe a decoded 16 kHz mono PCM16 WAV without FFmpeg or model downloads.

Reuses the wave-to-float32 approach in dachen-pipeline's
transcribe_local_whisper_timestamps.py. This entry point does not decode video.
"""
import argparse
import copy
import ctypes
import hashlib
import importlib
import io
import json
import math
import os
from pathlib import Path
import tempfile
import sys
import wave


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def local_model(backend, value):
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError("MODEL_LOCAL_ABSOLUTE_PATH_REQUIRED: use an installed checkpoint, not a model name or repository")
    path = path.resolve(strict=True)
    if backend == "whisper":
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError("WHISPER_LOCAL_CHECKPOINT_REQUIRED")
    elif backend == "mlx":
        if not path.is_dir():
            raise ValueError("MLX_LOCAL_MODEL_DIRECTORY_REQUIRED")
        config = path / "config.json"
        weights = path / "weights.safetensors"
        if not weights.exists():
            weights = path / "weights.npz"
        if not config.is_file() or not weights.is_file() or weights.stat().st_size == 0:
            raise ValueError("MLX_LOCAL_CONFIG_AND_WEIGHTS_REQUIRED")
        if not isinstance(json.loads(config.read_text(encoding="utf-8")), dict):
            raise ValueError("MLX_LOCAL_CONFIG_INVALID")
    else:
        raise ValueError("ASR_BACKEND_UNSUPPORTED")
    return path


def read_wav(path):
    """Return waveform plus hashes of the exact WAV bytes supplied to ASR."""
    import numpy as np

    path = Path(path).resolve(strict=True)
    data = path.read_bytes()
    try:
        with wave.open(io.BytesIO(data), "rb") as audio:
            if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) != (1, 2, 16000, "NONE"):
                raise ValueError("ASR_WAV_FORMAT_REQUIRED: expected 16 kHz mono PCM16 WAV")
            samples = audio.getnframes()
            pcm = audio.readframes(samples)
    except (wave.Error, EOFError) as exc:
        raise ValueError("ASR_WAV_INVALID") from exc
    if samples < 1 or len(pcm) != samples * 2:
        raise ValueError("ASR_WAV_EMPTY_OR_TRUNCATED")
    waveform = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    return waveform, {
        "path": str(path), "sha256": sha256(data), "pcm_sha256": sha256(pcm),
        "sample_rate": 16000, "channels": 1, "sample_format": "s16le",
        "samples": samples, "duration_seconds": samples / 16000,
    }


def transcribe_array(waveform, backend, model_path, language, *, on_stage=None):
    # Only local paths reach a backend. Offline mode also prevents MLX from
    # downloading if its model directory disappears after the initial check.
    offline = {key: os.environ.get(key) for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE")}
    try:
        os.environ.update({key: "1" for key in offline})
        options = dict(language=None if language == 'auto' else language, word_timestamps=True, verbose=False,
                       condition_on_previous_text=False)
        if backend == "mlx":
            engine = importlib.import_module("mlx_whisper")
            if on_stage:
                on_stage("TRANSCRIBING")
            result = engine.transcribe(waveform, path_or_hf_repo=str(model_path), fp16=True, **options)
        else:
            engine = importlib.import_module("whisper")
            if on_stage:
                on_stage("MODEL_LOADING")
            model = engine.load_model(str(model_path), device="cpu")
            if on_stage:
                on_stage("TRANSCRIBING")
            result = model.transcribe(waveform, fp16=False, **options)
        return result, getattr(engine, "__version__", None)
    finally:
        for key, previous in offline.items():
            if previous is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = previous


NORMALIZATION_REVISION = "WHISPER_SHARED_BOUNDARY_V2"


def _safe_actual(value):
    """Summarize invalid values without copying transcript text or repr objects."""
    if value is None or type(value) is bool:
        return value
    if type(value) in (int, float):
        if abs(value) <= 1e100 and math.isfinite(value):
            return value
        return {"type": "number", "finite": abs(value) != math.inf and value == value}
    for kind, name in ((str, "string"), (list, "array"), (dict, "object")):
        if type(value) is kind:
            return {"type": name, "length": len(value)}
    return {"type": "unsupported"}


def _finite_number(value):
    try:
        return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)
    except OverflowError:
        return False


class AsrValidationError(ValueError):
    """Preserve the legacy code while exposing bounded, text-free validation data."""

    def __init__(self, reason, *, segment_index=None, word_index=None, field,
                 actual=None, constraint, stage="TRANSCRIPT_VALIDATING"):
        super().__init__(reason)
        self.diagnostic = {"schemaVersion": 1, "reason": reason, "stage": stage,
            "segmentIndex": segment_index, "wordIndex": word_index,
            "indexSpace": "ORIGINAL_ASR_SEGMENT_WORDS", "field": field,
            "actual": _safe_actual(actual), "constraint": constraint}


def validation_diagnostic(exc):
    """Worker integration point; unrelated failures have no producer diagnostic."""
    return copy.deepcopy(exc.diagnostic) if isinstance(exc, AsrValidationError) else None


def transcript_fields(result, *, group_whisper_words=False):
    """Keep strict render units; optionally group Whisper zero-time boundary words.

    Group text retains every original word in order, using an unchanged positive
    neighbour interval. Original word values stay in segment timing_groups;
    normalized word indices there always refer to this original producer output.
    """
    segment_index = word_index = None

    def fail(reason, field, actual, constraint, stage="TRANSCRIPT_VALIDATING"):
        raise AsrValidationError(reason, segment_index=segment_index, word_index=word_index,
                                 field=field, actual=actual, constraint=constraint, stage=stage)

    if not isinstance(result, dict):
        fail("ASR_RESULT_INVALID", "result", result, "object required")
    for key, kind in (("text", str), ("segments", list)):
        if not isinstance(result.get(key), kind):
            fail("ASR_RESULT_INVALID", key, result.get(key), kind.__name__ + " required")
    if any(ord(char) < 32 for char in result["text"]):
        fail("ASR_RESULT_TEXT_INVALID", "text", result["text"], "no control characters")
    segments = copy.deepcopy(result["segments"])
    words = []
    previous_segment_end = previous_word_end = 0
    for segment_index, segment in enumerate(segments):
        word_index = None
        if not isinstance(segment, dict):
            fail("ASR_WORD_TIMESTAMPS_MISSING", "segment", segment, "object required")
        for key, kind in (("text", str), ("words", list)):
            if not isinstance(segment.get(key), kind):
                fail("ASR_WORD_TIMESTAMPS_MISSING", key, segment.get(key), kind.__name__ + " required")
        if any(ord(char) < 32 for char in segment["text"]):
            fail("ASR_RESULT_TEXT_INVALID", "text", segment["text"], "no control characters")
        if segment["text"].strip() and not segment["words"]:
            fail("ASR_WORD_TIMESTAMPS_MISSING", "words", segment["words"], "nonempty text requires timed words")
        # Whisper retains instantaneous segments after clearing all content.
        # Keep these placeholders and their original indices; they are not words.
        empty_segment = segment["text"] == "" and not segment["words"] and segment.get("tokens") == []
        for position, item in enumerate([segment, *segment["words"]]):
            word_index = position - 1 if position else None
            if not isinstance(item, dict):
                fail("ASR_TIMESTAMPS_INVALID", "word", item, "object required")
            for key in ("start", "end"):
                value = item.get(key)
                if not _finite_number(value):
                    fail("ASR_TIMESTAMPS_INVALID", key, value, "finite number required; boolean excluded")
            if item["start"] < 0:
                fail("ASR_TIMESTAMPS_INVALID", "start", item["start"], "start >= 0")
            if item["end"] < item["start"]:
                fail("ASR_TIMESTAMPS_INVALID", "end", item["end"], "end >= start")
            if item["end"] == item["start"] and (not empty_segment if position == 0 else not group_whisper_words):
                fail("ASR_TIMESTAMPS_INVALID", "end", item["end"], "end > start")
        word_index = None
        if segment["start"] < previous_segment_end - 1e-8:
            fail("ASR_TIMESTAMPS_INVALID", "start", segment["start"], "segment start >= previous segment end minus 1e-8")
        previous_segment_end = segment["end"]
        for word_index, item in enumerate(segment["words"]):
            text = item.get("word")
            if (not isinstance(text, str) or not text.strip() or len(text) > 4096
                    or any(ord(char) < 32 for char in text)):
                fail("ASR_WORD_TIMESTAMPS_INVALID", "word", text, "nonblank string, at most 4096 characters, no control characters")
            if item["start"] < previous_word_end - 1e-8:
                fail("ASR_TIMESTAMPS_INVALID", "start", item["start"], "word start >= previous word end minus 1e-8")
            previous_word_end = item["end"]
            if "probability" in item:
                probability = item["probability"]
                if not _finite_number(probability) or not 0 <= probability <= 1:
                    fail("ASR_WORD_PROBABILITY_INVALID", "probability", probability, "finite number in [0, 1]; boolean excluded")
        if group_whisper_words:
            grouped, groups = [], []
            source_words = segment["words"]
            index = 0
            while index < len(source_words):
                item = source_words[index]
                if item["end"] > item["start"]:
                    grouped.append(item)
                    index += 1
                    continue
                # Prefer the preceding interval. Otherwise only consecutive zero
                # words sharing the immediately following positive start can join it.
                if grouped and grouped[-1]["end"] == item["start"]:
                    anchor = grouped[-1]
                    if not groups or groups[-1]["normalized_word_index"] != len(grouped) - 1:
                        groups.append({"normalized_word_index": len(grouped) - 1,
                            "source_word_start_index": index - 1,
                            "source_words": [copy.deepcopy(anchor)]})
                    groups[-1]["source_words"].append(copy.deepcopy(item))
                    anchor["word"] += item["word"]
                else:
                    first = index
                    while (index < len(source_words)
                           and source_words[index]["start"] == source_words[index]["end"] == item["start"]):
                        index += 1
                    if index == len(source_words) or source_words[index]["start"] != item["start"]:
                        word_index = first
                        fail("ASR_TIMESTAMPS_INVALID", "start", item["start"],
                             "zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment",
                             "TIMESTAMP_NORMALIZATION")
                    anchor = source_words[index]
                    grouped.append(anchor)
                    groups.append({"normalized_word_index": len(grouped) - 1,
                        "source_word_start_index": first,
                        "source_words": copy.deepcopy(source_words[first:index + 1])})
                    anchor["word"] = "".join(word["word"] for word in groups[-1]["source_words"])
                index += 1
                if len(anchor["word"]) > 4096:
                    word_index = groups[-1]["source_word_start_index"]
                    fail("ASR_WORD_TIMESTAMPS_INVALID", "word", anchor["word"],
                         "grouped word at most 4096 characters", "TIMESTAMP_NORMALIZATION")
                # A grouped unit has no model-produced joint probability.
                anchor.pop("probability", None)
            if groups:
                word_index = None
                if "timing_groups" in segment:
                    fail("ASR_TIMING_GROUPS_CONFLICT", "timing_groups", segment["timing_groups"],
                         "existing timing_groups must not be overwritten", "TIMESTAMP_NORMALIZATION")
                for group in groups:
                    originals = group["source_words"]
                    anchor_index = next(i for i, word in enumerate(originals) if word["end"] > word["start"])
                    group["anchor_source_word_index"] = group["source_word_start_index"] + anchor_index
                    group["merge_direction"] = ("PREVIOUS" if anchor_index == 0 else
                                                "FOLLOWING" if anchor_index == len(originals) - 1 else "BOTH")
                segment["timing_groups"] = {
                    "normalization_revision": NORMALIZATION_REVISION,
                    "source_segment_index": segment_index,
                    "method": "WHISPER_ZERO_DURATION_SHARED_BOUNDARY",
                    "coordinate_system": "ASR_SAMPLED_WAVEFORM_SECONDS",
                    "index_space": "ORIGINAL_PRODUCER_SEGMENT",
                    "probability_policy": "OMITTED_FOR_GROUP_ORIGINAL_VALUES_PRESERVED",
                    "groups": groups}
                segment["words"] = grouped
        words.extend(segment["words"])
    if result["text"].strip() and not words:
        segment_index = word_index = None
        fail("ASR_WORD_TIMESTAMPS_MISSING", "words", words, "nonempty text requires timed words")
    return {"text": result["text"], "language": result.get("language"),
            "segments": segments, "words": words}


def write_new_json(output, value):
    data = (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    temporary = None
    identity = None
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, prefix=".asr-", delete=False) as stream:
            temporary = stream.name
            identity = os.fstat(stream.fileno())
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if sys.platform == "darwin":
            # macOS native atomic no-replace publication, without forbidden links.
            libc = ctypes.CDLL(None, use_errno=True)
            rename = libc.renamex_np
            rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
            rename.restype = ctypes.c_int
            if rename(os.fsencode(temporary), os.fsencode(output), 0x00000004):  # RENAME_EXCL
                error = ctypes.get_errno()
                raise OSError(error, os.strerror(error), str(output))
        else:
            os.link(temporary, output)  # Existing portable no-replace behavior.
    finally:
        if temporary is not None and identity is not None:
            try:
                current = os.lstat(temporary)
                if (current.st_dev, current.st_ino) == (identity.st_dev, identity.st_ino):
                    os.unlink(temporary)
            except FileNotFoundError:
                pass


def transcribe(input_path, output_path, backend, model_path, language="auto", start_seconds=0, end_seconds=None,
               *, raw_result_path=None, on_stage=None):
    output = Path(output_path).absolute()
    if os.path.lexists(output):
        raise FileExistsError(f"ASR_OUTPUT_EXISTS: {output}")
    if not output.parent.is_dir():
        raise ValueError("ASR_OUTPUT_PARENT_MISSING")
    raw_output = Path(raw_result_path).absolute() if raw_result_path is not None else None
    if raw_output is not None:
        if raw_output == output:
            raise ValueError("ASR_RAW_OUTPUT_CONFLICT")
        if os.path.lexists(raw_output):
            raise FileExistsError(f"ASR_RAW_OUTPUT_EXISTS: {raw_output}")
        if not raw_output.parent.is_dir():
            raise ValueError("ASR_RAW_OUTPUT_PARENT_MISSING")
    model = local_model(backend, model_path)
    waveform, source = read_wav(input_path)
    end_seconds = source["duration_seconds"] if end_seconds is None else end_seconds
    if any(isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t)
           for t in (start_seconds, end_seconds)) or not 0 <= start_seconds < end_seconds <= source["duration_seconds"]:
        raise ValueError("ASR_WINDOW_INVALID")
    first, last = round(start_seconds * 16000), round(end_seconds * 16000)
    if last <= first:
        raise ValueError("ASR_WINDOW_EMPTY")
    sampled = waveform[first:last]
    # Exact digital silence has no acoustic evidence. Do not feed it to a
    # generative recognizer that may hallucinate words. No loudness threshold
    # is imposed on quiet speech; this is not a general voice detector.
    if not sampled.any():
        raise ValueError("ASR_INPUT_DIGITAL_SILENCE")
    result, version = transcribe_array(sampled, backend, model, language, on_stage=on_stage)
    if on_stage:
        on_stage("TRANSCRIPT_VALIDATING")
    if raw_output is not None:
        try:
            write_new_json(raw_output, result)
        except (TypeError, ValueError) as exc:
            # Invalid engine values (for example NaN) still need diagnostics;
            # this explicit repr is not a valid transcript or repaired result.
            write_new_json(raw_output, {"status": "NON_JSON_ASR_RESULT",
                "serialization_error": str(exc), "raw_result_repr": repr(result)})
    fields = transcript_fields(result, group_whisper_words=backend == "whisper")
    offset, window_duration = first / 16000, (last - first) / 16000
    warnings = []
    # Segment words and flattened words share objects: shift each only once.
    for segment_index, segment in enumerate(fields["segments"]):
        if "timing_groups" in segment:
            # These evidence times remain relative to the original sampled WAV
            # even when a later editor remaps segment/word times to another WAV.
            segment["timing_groups"].update(source_wav=copy.deepcopy(source),
                window_start_sample=first, window_end_sample=last)
            warnings.append("ZERO_DURATION_WORDS_GROUPED")
        original_word_index = 0
        # Only freshly formed groups map this invocation's raw indices. Existing
        # metadata on a positive-only input describes an earlier invocation.
        raw_words = result["segments"][segment_index]["words"]
        groups = ({g["normalized_word_index"]: g for g in segment["timing_groups"]["groups"]}
                  if any(w["start"] == w["end"] for w in raw_words) else {})
        for position, item in enumerate([segment, *segment["words"]]):
            # Do not publish successful ASR with words beyond the sampled
            # window: the subtitle consumer cannot render those bounds.
            if item["end"] > window_duration:
                # Report raw input indices, even after earlier groups contracted.
                group = groups.get(position - 1) if position else None
                word_index = (group["anchor_source_word_index"] if group else original_word_index) if position else None
                raise AsrValidationError("ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE",
                    segment_index=segment_index, word_index=word_index, field="end", actual=item["end"],
                    constraint=f"end <= sampled window duration {window_duration} seconds")
            item["start"] += offset
            item["end"] += offset
            if position:
                group = groups.get(position - 1)
                original_word_index += len(group["source_words"]) if group else 1
        for word in segment["words"]:
            if word.get("probability", 0) < 0.5:
                warnings.append("LOW_OR_MISSING_WORD_CONFIDENCE")
            if (first and word["start"] < offset + 0.1) or (last < len(waveform) and word["end"] > last / 16000 - 0.1):
                warnings.append("WINDOW_EDGE_WORD_REQUIRES_REVIEW")
    payload = {
        "schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
        "source": source, "engine": {"backend": backend, "version": version, "model_path": str(model)},
        "parameters": {"language": language, "word_timestamps": True, "condition_on_previous_text": False},
        **fields,
        "asr_result": {"status": "WORDS_PRESENT" if fields["words"] else "EMPTY_RESULT",
                       "word_count": len(fields["words"])},
        "timeline": {"coordinate_system": "SOURCE_WAV_ABSOLUTE_SECONDS", "start_sample": first,
                     "end_sample": last, "sample_rate": 16000, "warnings": sorted(set(warnings)),
                     "accuracy": "ASR_ESTIMATE_NOT_HUMAN_VERIFIED"},
    }
    if sha256(Path(source["path"]).read_bytes()) != source["sha256"]:
        raise ValueError("ASR_INPUT_CHANGED")
    write_new_json(output, payload)
    return payload


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--input", required=True, help="already decoded 16 kHz mono PCM16 WAV")
    parser.add_argument("--output", required=True, help="new transcript JSON; never overwritten")
    parser.add_argument("--raw-result", help="new raw engine result JSON for diagnostics; never overwritten")
    parser.add_argument("--backend", required=True, choices=("mlx", "whisper"))
    parser.add_argument("--model-path", required=True, help="installed local MLX model directory or Whisper checkpoint")
    parser.add_argument("--language", default="auto")
    parser.add_argument("--start-seconds", type=float, default=0)
    parser.add_argument("--end-seconds", type=float)
    args = parser.parse_args()
    try:
        payload = transcribe(args.input, args.output, args.backend, args.model_path, args.language,
                             args.start_seconds, args.end_seconds, raw_result_path=args.raw_result)
    except AsrValidationError as exc:
        parser.exit(1, f"LOCAL_WAV_ASR_FAILED: {exc}\nASR_VALIDATION_DIAGNOSTIC: "
                    + json.dumps(validation_diagnostic(exc), ensure_ascii=False, allow_nan=False) + "\n")
    except (OSError, ValueError, ImportError) as exc:
        parser.exit(1, f"LOCAL_WAV_ASR_FAILED: {exc}\n")
    print(json.dumps({"status": payload["status"], "output": str(Path(args.output).absolute()),
                      "source_sha256": payload["source"]["sha256"], "segments": len(payload["segments"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
