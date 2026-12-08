"""Local editing uses one measured frame/sample timeline; it never calls a provider."""
import argparse
from array import array
import copy
from fractions import Fraction
import hashlib
import json
import math
import mmap
import re
from itertools import repeat
from dialogue_plan import validate_dialogue_plan, dialogue_segments
import shutil
import sys
import wave
from pathlib import Path
from PIL import Image, ImageStat
from render_settings import checked, sha, write_json, number, enum, flag, fields, is_synthetic_transcript, subtitle_style
from render_subtitle_png import (validate_subtitle_display, timeline_cues, zero_origin_clock, square_pixel_geometry, select_video_stream,
    source_color, color_options, disk_budget, png_sequence, available_filters, require_filters,
    final_encode, delivery_encoding, audio_encoding, loudness_pass, technical_qc, snapshot_binding)

from render_ingest import POLICY, PCM_LIMIT, NativePCMStream, VideoFrameClock, PCM_FORMATS, source_pcm_codec, pcm_wave_header

RATE = 16000
PACE = {"soothing": .600, "natural": .350, "tight": .150}
PAUSE = {"preserve": 0, "moderate": .5, "tight": 1}
# Concat timestamps are microseconds. Round up so framesync never treats a
# subtitle on the same rational frame as a future frame. The encoder uses the output frame rate.
OUTPUT_FRAME_PTS = "ceil(N*{rate.denominator}/{rate.numerator}/TB)"
VERIFIED_COLOR_RUNTIME_SHAS = frozenset()  # Owner-only: stays empty until the E2 comparison is accepted.
COLOR_ORIGINAL_ONLY_CODE = "EDIT_COLOR_ORIGINAL_ONLY"
COLOR_ORIGINAL_ONLY_MESSAGE = "本版本仅支持原色输出，调色功能将在后续版本提供。"

def refuse_unsupported_color(editing, runtime=None):
    """Release gate, checked before any probe, scratch directory or render.

    Auto/custom colour is refused by its requested mode, not by its computed
    factors, so an "auto" request is never silently rendered as original."""
    if not isinstance(editing, dict):
        return  # No editing settings means the default, original colour.
    color = editing.get("color")
    mode = color.get("mode") if isinstance(color, dict) else None
    if mode in (None, "original"):
        return  # Missing/malformed shapes are reported by settings validation.
    if VERIFIED_COLOR_RUNTIME_SHAS:
        ffmpeg = runtime.get("ffmpeg") if isinstance(runtime, dict) else None
        if isinstance(ffmpeg, dict) and ffmpeg.get("sha256") in VERIFIED_COLOR_RUNTIME_SHAS:
            return
        if mode in ("auto", "custom"):
            raise ValueError("EDIT_COLOR_MAPPING_NOT_VERIFIED: editing.color.mode=" + str(mode))
    raise ValueError(COLOR_ORIGINAL_ONLY_CODE + ": " + json.dumps(
        {"field": "editing.color.mode", "requested": mode if isinstance(mode, str) else None,
         "expected": "original", "message": COLOR_ORIGINAL_ONLY_MESSAGE}, ensure_ascii=False))

# Card contract (chat D, CR-E-CARD-CONTRACT): stage tokens for RENDER_TIMEOUT.
STAGE_TOKENS = ("probe", "asr", "editing", "subtitle", "cover", "final")
FINAL_STAGE_LABELS = ("final-encode", "loudness", "technical-qc", "QC_AUDIO_DECODE", "first-frame-black-check",
                      "full-decode", "output-probe", "output-analysis-audio", "render-complete")

def timeout_stage_token(label):
    """Map a worker command label (e.g. 'editing-final-encode-libopenh264') to the card's token."""
    text = str(label or "")
    if "subtitle" in text.lower():
        return "subtitle"
    if "cover" in text:
        return "cover"
    if "asr" in text.lower():
        return "asr"
    if any(part in text for part in FINAL_STAGE_LABELS):
        return "final"
    if text.endswith(("-probe", "-full-frame-count", "-frame-clock", "-runtime-filters")) or text == "probe":
        return "probe"
    return "editing"

def with_error_details(error):
    """Attach the card's details to EDIT_DISK_SPACE_LOW and RENDER_TIMEOUT (in place)."""
    code = str(error).split(":", 1)[0].strip()
    if code == "EDIT_DISK_SPACE_LOW" and isinstance(getattr(error, "disk", None), list):
        short = [row for row in error.disk if isinstance(row.get("requiredFreeBytes"), int)
                 and isinstance(row.get("freeBytes"), int) and row["freeBytes"] < row["requiredFreeBytes"]]
        if short:
            row = max(short, key=lambda r: r["requiredFreeBytes"] - r["freeBytes"])
            if 0 <= row["freeBytes"] <= 2 ** 53 - 1 and 0 < row["requiredFreeBytes"] <= 2 ** 53 - 1:
                error.details = {"requiredBytes": row["requiredFreeBytes"], "availableBytes": row["freeBytes"],
                                 "estimatedBytes": row.get("estimatedBytes")}
    elif code == "RENDER_TIMEOUT":
        label = getattr(error, "stage", None) or str(error).partition(": ")[2].split(":", 1)[0]
        details = dict(getattr(error, "details", None) or {})
        details.update(stage=timeout_stage_token(label), workerStage=str(label)[:64] or None)
        error.details = details
    return error

QC_SPAN_LIMIT = 500
SILENCE_DETECTION_FLOOR_SECONDS = 0.1  # below this silencedetect reports waveform zero-crossings

def _qc_spans(rows, duration):
    """All detected spans; if more than the card's 500, keep the first-frame span and the longest."""
    rows = [(round(max(0.0, a), 3), round(min(duration, b if b is not None else duration), 3)) for a, b in rows]
    rows = [(a, b) for a, b in rows if b >= a]
    total = len(rows)
    if total > QC_SPAN_LIMIT:
        first = [r for r in rows if r[0] <= .05][:1]
        rest = sorted((r for r in rows if r not in first), key=lambda r: r[1] - r[0], reverse=True)
        rows = first + rest[:QC_SPAN_LIMIT - len(first)]
    return [{"startSeconds": a, "endSeconds": b} for a, b in sorted(rows)], total

def technical_qc_block(ffmpeg, final, run, available, loudness_targets, duration, video_sha256):
    """ED-07 block for the card (measurements.technicalQc). Thresholds are the card's job:
    every detected span is reported. LGPL filters only. A measuring failure is NOT_RUN,
    never a pass; a timeout or an unproven child is not swallowed."""
    try:
        require_filters(["blackdetect", "silencedetect", "ebur128"], available)
        run([ffmpeg, "-hide_banner", "-nostdin", "-nostats", "-v", "info", "-i", str(final),
             "-map", "0:v:0", "-map", "0:a:0", "-filter:v", "blackdetect=d=0:pix_th=0.10",
             "-filter:a", "silencedetect=n=-50dB:d=%g,ebur128=peak=true:framelog=quiet" % SILENCE_DETECTION_FLOOR_SECONDS,
             "-f", "null", "-"], "technical-qc-spans")
        stderr = run.records[-1]["stderr"]
        blacks = [(float(a), float(b)) for a, b in re.findall(r"black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)", stderr)]
        silences, start = [], None
        for m in re.finditer(r"silence_start:\s*(-?[\d.]+)|silence_end:\s*([\d.]+)", stderr):
            if m.group(1) is not None:
                start = float(m.group(1))
            elif start is not None:
                silences.append((start, float(m.group(2)))); start = None
        if start is not None:
            silences.append((start, None))
        summary = stderr[stderr.rfind("Summary:"):]
        if "Summary:" not in stderr:
            raise ValueError("EDIT_TECHNICAL_QC_PARSE_FAILED")
        integrated = re.search(r"I:\s+(-?[\d.]+|-?inf)\s+LUFS", summary)
        peak = re.search(r"True peak:\s+Peak:\s+(-?[\d.]+|-?inf)\s+dBFS", summary, re.S)
        lufs = float(integrated.group(1)) if integrated else math.nan
        tp = float(peak.group(1)) if peak else math.nan
        black_rows, black_total = _qc_spans(blacks, duration)
        silence_rows, silence_total = _qc_spans(silences, duration)
        return {"schemaVersion": 1, "state": "MEASURED", "videoSha256": video_sha256,
                "durationSeconds": round(duration, 6),
                "loudness": {"integratedLufs": lufs if math.isfinite(lufs) and lufs > -70 else None,
                             "truePeakDbtp": tp if math.isfinite(tp) else None,
                             "targetLufs": loudness_targets["integratedLufs"]},
                "blackSpans": black_rows, "silenceSpans": silence_rows,
                "spanTotals": {"black": black_total, "silence": silence_total, "limit": QC_SPAN_LIMIT},
                "detection": {"black": "blackdetect=d=0:pix_th=0.10",
                              "silence": "silencedetect=n=-50dB:d=%g" % SILENCE_DETECTION_FLOOR_SECONDS,
                              "loudness": "ebur128=peak=true"}}
    except (ValueError, KeyError, IndexError, TypeError) as error:
        code = str(error).split(":", 1)[0].strip()
        if code in ("RENDER_TIMEOUT", "RENDER_CANCELLED") or code.startswith("MEDIA_CHILD_EXIT_UNPROVEN"):
            raise
        return {"schemaVersion": 1, "state": "NOT_RUN", "_reason": code or type(error).__name__}

def checked_disk_budget(destinations):
    try:
        return disk_budget(destinations)
    except ValueError as error:
        raise with_error_details(error)

def selection_sample_ranges(selection, ranges, rate):
    """Keep exact word-clock PCM; frame-edge padding must contain no adjacent speech."""
    if not selection or selection["mode"] != "keep-words":
        return None
    wanted = [(round(Fraction(str(r["startSeconds"])) * rate),
               round(Fraction(str(r["endSeconds"])) * rate)) for r in selection["ranges"]]
    result, first = [], 0
    for a, b in ranges:
        while first < len(wanted) and wanted[first][1] <= a:
            first += 1
        selected, index = [], first
        while index < len(wanted) and wanted[index][0] < b:
            left, right = max(a, wanted[index][0]), min(b, wanted[index][1])
            if left < right:
                selected.append([left, right])
            index += 1
        result.append(selected)
    return result

def selection_audio_graph(source, target, a, b, selected=None):
    def cut(left, right, label, silent=False):
        return (f"[{source}]atrim=start_sample={left}:end_sample={right},asetpts=PTS-STARTPTS"
                + (",volume=0:precision=double" if silent else "") + f"[{label}]")
    if selected is None:
        return [cut(a, b, target)]
    pieces, cursor = [], a
    for left, right in selected:
        if cursor < left:
            pieces.append((cursor, left, True))
        pieces.append((left, right, False))
        cursor = right
    if cursor < b:
        pieces.append((cursor, b, True))
    if len(pieces) == 1:
        left, right, silent = pieces[0]
        return [cut(left, right, target, silent)]
    graph = [cut(left, right, f"{target}w{i}", silent) for i, (left, right, silent) in enumerate(pieces)]
    graph.append(''.join(f"[{target}w{i}]" for i in range(len(pieces))) + f"concat=n={len(pieces)}:v=0:a=1[{target}]")
    return graph

def selected_pcm_samples(pcm, ranges, channels, selections=None):
    for index, (a, b) in enumerate(ranges):
        if selections is None:
            yield from pcm[a * channels:b * channels]
            continue
        cursor = a
        for left, right in selections[index]:
            yield from repeat(0, (left - cursor) * channels)
            yield from pcm[left * channels:right * channels]
            cursor = right
        yield from repeat(0, (b - cursor) * channels)

def native_sample_map(segments, fps, rate, *, speed=1):
    """Keep source cuts exact; reject accumulated drift instead of silently retiming PCM."""
    ranges, boundaries, cumulative = [], [], 0
    for segment in segments:
        a = round(segment["sourceStartFrame"] * rate / fps)
        b = round(segment["sourceEndFrame"] * rate / fps)
        start = cumulative
        cumulative += b - a
        expected_start = Fraction(segment["outputStartFrame"], 1) / fps
        expected_end = Fraction(segment["outputEndFrame"], 1) / fps
        start_drift = Fraction(start, rate) - expected_start
        end_drift = Fraction(cumulative, rate) - expected_end
        if max(abs(start_drift), abs(end_drift)) > 1 / fps:
            raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: cumulative cut exceeds one frame")
        ranges.append((a, b))
        boundaries.append({"sourceStartSample": a, "sourceEndSample": b,
                           "outputStartSample": start, "outputEndSample": cumulative,
                           "expectedOutputStartSample": round(expected_start * rate),
                           "expectedOutputEndSample": round(expected_end * rate),
                           "startDriftSeconds": float(start_drift), "endDriftSeconds": float(end_drift)})
    if abs(end_drift) > min(Fraction(1, 50), Fraction(str(speed)) / 50):
        raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: cumulative output exceeds 20ms")
    return ranges, boundaries

def read_pcm(path, rate=RATE, channels=1):
    """Map verified native PCM without allocating the entire WAV or sample array."""
    parser = NativePCMStream(rate, channels)
    with Path(path).open("rb") as source:
        while parser.state != "data":
            size = 12 if parser.state == "riff" else 8 if parser.state == "chunk" else parser.length + parser.length % 2
            block = source.read(size)
            if len(block) != size:
                raise ValueError("EDIT_PCM16_REQUIRED")
            parser.feed(block)
        offset = source.tell()
        source.seek(0, 2)
        size = source.tell() - offset
        if (sys.byteorder != "little" or not 0 < size <= PCM_LIMIT or size % (channels * 2)
                or parser.data_length not in (size, 0xffffffff)):
            raise ValueError("EDIT_PCM16_REQUIRED")
        data = mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ)
    return memoryview(data)[offset:].cast("h"), rate, channels

def save_pcm(path, samples, rate, channels, padding_frames=0):
    """Write a separate completed WAV in bounded chunks; retain the original."""
    data = memoryview(samples).cast("B")
    with Path(path).open("xb") as output, wave.open(output, "wb") as handle:
        handle.setparams((channels, 2, rate, len(samples) // channels + padding_frames, "NONE", "not compressed"))
        for offset in range(0, len(data), 1048576):
            handle.writeframesraw(data[offset:offset + 1048576])
        if padding_frames:
            handle.writeframesraw(bytes(padding_frames * channels * 2))

def complete_source_pcm_tail(ffmpeg, source, rate, channels, codec, padding, scratch, run, expected_sha):
    """Preserve native PCM bytes and append only the already-admitted EOF silence."""
    native = scratch / "source-audio-native.wav"
    output = scratch / "source-audio-native-completed.wav"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source),
         "-map", "0:a:0", "-vn", "-c:a", codec, str(native)], "native-source-audio")
    width = PCM_FORMATS[codec][0]
    completed_sha = hashlib.sha256()
    with output.open("xb") as handle:
        size = pcm_wave_header(handle, rate, channels, padding["completedSamplesPerChannel"], codec)
        def consume(block):
            handle.write(block)
            completed_sha.update(block)
        parser = NativePCMStream(rate, channels, consume, codec=codec)
        with native.open("rb") as decoded:
            while block := decoded.read(1048576): parser.feed(block)
        parser.finish()
        if (parser.count != padding["originalSamplesPerChannel"] * channels * width
                or parser.sha.hexdigest() != expected_sha):
            raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: native PCM completion source changed")
        remaining = padding["paddedSamplesPerChannel"] * channels * width
        while remaining:
            block = min(remaining, 1048576); consume(bytes(block)); remaining -= block
        if size % 2: handle.write(b"\0")
    padding["originalNativePcmSha256"] = parser.sha.hexdigest()
    ref = lambda p: {"path": str(p), "sha256": sha(p)}
    padding["nativeCompletion"] = {"pcmCodec": codec, "inputWav": ref(native), "outputWav": ref(output),
                                   "completedPcmSha256": completed_sha.hexdigest()}
    return output

def stretch_audio(ffmpeg, source_wav, ranges, rate, channels, speed, output_samples, scratch, run, *, codec="pcm_s16le", source_media=False, selections=None):
    """Flush native atempo with silence, then keep the exact requested sample clock."""
    factors, remaining = [], speed
    while remaining < .5:
        factors.append(.5)
        remaining /= .5
    while remaining > 2:
        factors.append(2)
        remaining /= 2
    factors.append(remaining)
    flush = scratch / "speed-flush.wav"
    flush_samples = round(rate / 2)
    if source_media:
        with flush.open("xb") as handle:
            size = pcm_wave_header(handle, rate, channels, flush_samples, codec)
            remaining = size
            while remaining:
                block = min(remaining, 1048576); handle.write(bytes(block)); remaining -= block
            if size % 2: handle.write(b"\0")
    else:
        save_pcm(flush, array("h", [0]) * (flush_samples * channels), rate, channels)
    graph = [line for i, (a, b) in enumerate(ranges) for line in selection_audio_graph("0:a:0", f"s{i}", a, b, selections[i] if selections is not None else None)]
    graph.append(''.join(f"[s{i}]" for i in range(len(ranges))) + f"[1:a:0]concat=n={len(ranges)+1}:v=0:a=1[flush]")
    graph.append("[flush]" + ','.join("atempo=" + format(f, '.17g') for f in factors)
                 + f",atrim=end_sample={output_samples},asetpts=N/SR/TB[speed]")
    text = ';'.join(graph)
    output = scratch / "speed-audio.wav"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-filter_complex_threads", "1",
         "-i", str(source_wav), "-i", str(flush), "-filter_complex", text, "-map", "[speed]", "-vn",
         "-ar", str(rate), "-ac", str(channels), "-c:a", codec, str(output)], "speed-audio")
    analysis_path = output
    if source_media:
        parser = NativePCMStream(rate, channels, codec=codec)
        with output.open("rb") as handle:
            while block := handle.read(1048576): parser.feed(block)
        parser.finish()
        if parser.count != output_samples * channels * PCM_FORMATS[codec][0]:
            raise ValueError("EDIT_SPEED_AUDIO_CLOCK_MISMATCH")
        analysis_path = scratch / "speed-analysis.wav"
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(output),
             "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", str(analysis_path)], "speed-analysis")
    pcm, _, _ = read_pcm(analysis_path, rate, channels)
    if len(pcm) != output_samples * channels:
        raise ValueError("EDIT_SPEED_AUDIO_CLOCK_MISMATCH")
    ref = lambda p: {"path": str(p), "sha256": sha(p)}
    return output, pcm, {"policy": "ATEMPO_FLUSH_THEN_EXACT_SAMPLES", "speed": speed, "factors": factors,
        "sourceSampleFrames": sum(b-a for a, b in ranges), "outputSampleFrames": output_samples,
        "flushSampleFrames": flush_samples, ("inputSource" if source_media else "inputWav"): ref(source_wav), "flushWav": ref(flush),
        **({"pcmCodec": codec, "analysisWav": ref(analysis_path)} if source_media else {}),
        "outputWav": ref(output), "filter": text, "backgroundMusic": "ORIGINAL_SPEED"}

def complete_native_audio_tail(pcm, rate, channels, segments, fps, source_frames,
                               declared_audio_duration, analysis_samples, *, speed=1):
    """Complete only a declared, bounded source EOF gap; never retime existing PCM."""
    ranges, boundaries = native_sample_map(segments, fps, rate, speed=speed)
    available = len(pcm) // channels
    if all(0 <= a < b <= available for a, b in ranges):
        return ranges, boundaries, None
    expected = round(source_frames * rate / fps)
    missing = expected - available
    gap = Fraction(source_frames, 1) / fps - Fraction(available, rate)
    declared = round(Fraction(str(declared_audio_duration)) * rate)
    if (not available or len(pcm) % channels or not 0 < missing
            or Fraction(missing, rate) > min(Fraction(1, 50), 1 / fps)
            or not 0 < gap <= min(Fraction(1, 50), 1 / fps)
            or abs(available - declared) > 1
            or abs(Fraction(available, rate) - Fraction(analysis_samples, RATE)) > Fraction(1, RATE)
            or segments[-1]["sourceEndFrame"] != source_frames
            or ranges[-1][1] != expected or not 0 <= ranges[-1][0] < available
            or any(not 0 <= a < b <= available for a, b in ranges[:-1])):
        raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: native source samples unavailable")
    original_pcm_sha = hashlib.sha256(memoryview(pcm).cast("B")).hexdigest()
    return ranges, boundaries, {
        "policy": "DECLARED_SOURCE_EOF_SILENCE_NO_RETIME", "sourceFrames": source_frames,
        "frameRate": str(fps), "sampleRate": rate, "channels": channels,
        "declaredAudioDurationSeconds": declared_audio_duration, "analysisSamples": analysis_samples,
        "sourceTailGapSeconds": float(gap), "originalNativePcmSha256": original_pcm_sha,
        "originalSamplesPerChannel": available, "declaredSamplesPerChannel": declared,
        "paddedSamplesPerChannel": missing, "completedSamplesPerChannel": expected,
        "paddingSeconds": missing / rate, "maxPaddingSeconds": float(min(Fraction(1, 50), 1 / fps)),
        "originalSamplesPreserved": True, "placement": "SOURCE_EOF_ONLY"}

def waveform(samples, rate, channels, buckets=120):
    count = len(samples) // channels
    step = max(1, math.ceil(count / buckets))
    return [{"startSeconds": i / rate, "endSeconds": min(count, i + step) / rate,
             "peak": max((abs(s) for s in samples[i * channels:(i + step) * channels]), default=0) / 32768}
            for i in range(0, count, step)]

def noise_threshold(pcm):
    # Retain the existing 20 ms peak-window statistic; change only its threshold.
    peaks = [max((abs(v) for v in pcm[i:i + 320]), default=0) for i in range(0, len(pcm), 320)]
    levels = sorted(20 * math.log10(peak / 32768) if peak else -math.inf for peak in peaks)
    floor = levels[max(0, math.ceil(len(levels) * .1) - 1)] if levels else -math.inf
    return {"windowMs": 20, "statistic": "peak", "percentile": 10, "percentileMethod": "nearest-rank",
            "noiseFloorDbfs": floor if math.isfinite(floor) else None,
            "floorStatus": "FINITE" if math.isfinite(floor) else "DIGITAL_SILENCE" if levels else "NO_SAMPLES",
            "thresholdDbfs": max(-50.0, min(-30.0, floor + 6)),
            "marginDb": 6, "clampDbfs": [-50, -30], "windowCount": len(levels),
            "silentWindows": peaks.count(0), "tailWindowSamples": len(pcm) % 320,
            "tailPolicy": "include short final peak window"}

def quiet_spans(pcm, threshold_dbfs=None):
    spans, start = [], None
    if threshold_dbfs is None:
        threshold_dbfs = noise_threshold(pcm)["thresholdDbfs"]
    window, threshold = 320, 32768 * 10 ** (threshold_dbfs / 20)
    for offset in range(0, len(pcm), window):
        quiet = max((abs(v) for v in pcm[offset:offset + window]), default=0) <= threshold
        if quiet and start is None:
            start = offset
        if not quiet and start is not None:
            if offset - start >= .3 * RATE:
                spans.append((start / RATE, offset / RATE))
            start = None
    if start is not None and len(pcm) - start >= .3 * RATE:
        spans.append((start / RATE, len(pcm) / RATE))
    return spans

def time_before(left, right):
    """Compare transcript seconds without treating IEEE roundoff as a speech cut."""
    return left < right and right - left > 4 * max(math.ulp(left), math.ulp(right))


def word_cut_error(request, index, word, fps, requested, aligned, code="EDIT_WORD_CROSSES_CUT"):
    """Keep the refusal; report source coordinates without text or private paths."""
    relevant_requested = [r for r in requested if r["startSeconds"] <= word["end"] and r["endSeconds"] >= word["start"]]
    relevant_aligned = [[a, b] for a, b in aligned if a <= word["end"] and b >= word["start"]]
    error = ValueError(code)
    error.stage = "editing"
    error.details = {"stage": "editing", "conflictWordIndex": index,
        "wordStart": word["start"], "wordEnd": word["end"],
        "coordinateSystem": "SOURCE_WAV_ABSOLUTE_SECONDS",
        "sourceSha256": request["source"]["sha256"], "wavSha256": request["content"].get("wav", {}).get("sha256"),
        "frameRate": str(fps), "requestedRanges": relevant_requested[:4], "alignedRanges": relevant_aligned[:4],
        "rangesTruncated": len(relevant_requested) > 4 or len(relevant_aligned) > 4,
        "automaticSnap": "NOT_APPLIED"}
    return error


def cover_frame_selection(seconds, segments, source_fps, output_fps, output_count):
    """The public time is in the inspected source (combined source for concat).

    Speed changes output FPS, not frame identity. Deleted source frames cannot
    silently select another picture in the retained output.
    """
    number(seconds, "frameSeconds", 0, max(s["sourceEndFrame"] for s in segments) / source_fps)
    source_frame = math.ceil(seconds * source_fps - 1e-8)
    matches = [s for s in segments if s["sourceStartFrame"] <= source_frame < s["sourceEndFrame"]]
    if len(matches) != 1:
        raise ValueError("COVER_FRAME_MAPPING_INVALID")
    segment = matches[0]
    output_frame = segment["outputStartFrame"] + source_frame - segment["sourceStartFrame"]
    if not (0 <= output_frame < output_count and output_frame < segment["outputEndFrame"]
            and segment["outputEndFrame"] - segment["outputStartFrame"] == segment["sourceEndFrame"] - segment["sourceStartFrame"]):
        raise ValueError("COVER_FRAME_MAPPING_INVALID")
    return {"requestedSeconds": seconds, "coordinateSystem": "SOURCE_VIDEO_SECONDS",
        "outputFrame": output_frame, "outputSeconds": output_frame / output_fps,
        "sourceFrame": source_frame, "sourceSeconds": source_frame / source_fps,
        "personSuitability": "UNVERIFIED"}


def selected_ranges(selection, fps, first, last):
    if selection is None:
        return [(first, last)]
    fields(selection, ("mode", "ranges", "frameRanges"), "selection")
    enum(selection["mode"], ("keep", "remove", "keep-words"), "selection.mode")
    sealed = selection.get("frameRanges")
    if sealed is not None:
        # A revision of a delivered version inherits that version's sealed integer half-open
        # source frames; re-deriving them from seconds would drift with the rounding rule.
        if not isinstance(sealed, list) or not 1 <= len(sealed) <= 10000:
            raise ValueError("INVALID_STYLE: selection.frameRanges needs ordered frame intervals")
        inherited = []
        for pair in sealed:
            if not isinstance(pair, list) or len(pair) != 2 or not all(
                    isinstance(frame, int) and not isinstance(frame, bool) for frame in pair):
                raise ValueError("INVALID_STYLE: selection.frameRanges needs integer frame pairs")
            left, right = pair[0], pair[1]
            if left < first or right > last:
                raise ValueError("INVALID_STYLE: selection.frameRanges must stay inside the source")
            if left >= right or inherited and left <= inherited[-1][1]:
                raise ValueError("INVALID_STYLE: selection.frameRanges must be ordered and non-overlapping")
            inherited.append((left, right))
        return inherited
    ranges = selection["ranges"]
    if not isinstance(ranges, list) or not 1 <= len(ranges) <= 10000:
        raise ValueError("INVALID_STYLE: selection needs ordered ranges")
    selected, end = [], first / fps
    for r in ranges:
        fields(r, ("startSeconds", "endSeconds"), "selection.range")
        a = number(r["startSeconds"], "selection.startSeconds", end, last / fps)
        b = number(r["endSeconds"], "selection.endSeconds", a, last / fps)
        if b <= a:
            raise ValueError("INVALID_STYLE: selection range must have positive duration")
        end = b
        if selection["mode"] == "keep":
            left, right = math.ceil(a * fps - 1e-8), math.floor(b * fps + 1e-8)
        else:
            left, right = math.floor(a * fps + 1e-8), math.ceil(b * fps - 1e-8)
        left, right = max(first, left), min(last, right)
        if left >= right:
            raise ValueError("INVALID_STYLE: selection is empty after frame alignment")
        if selected and left <= selected[-1][1]:
            selected[-1] = (selected[-1][0], max(selected[-1][1], right))
        else:
            selected.append((left, right))
    if selection["mode"] == "remove":
        kept, end = [], first
        for a, b in selected + [(last, last)]:
            if a > end:
                kept.append((end, a))
            end = b
        selected = kept
    if not selected:
        raise ValueError("EDIT_EMPTY_OUTPUT")
    return selected

def disk_timeline(request, fps, frame_count, words):
    """Retained duration and display-page upper bounds before quiet-span cuts."""
    duration = frame_count / fps
    first, last = 0, frame_count
    if request.get("clip") is not None:
        clip = request["clip"]
        a = number(clip["startSeconds"], "clip.startSeconds", 0, duration)
        b = number(clip["endSeconds"], "clip.endSeconds", a, duration)
        first, last = math.ceil(a * fps - 1e-8), math.floor(b * fps + 1e-8)
        if first >= last:
            raise ValueError("CLIP_EMPTY_AFTER_FRAME_ALIGNMENT")
    editing = request.get("editing") or {}
    selection = editing.get("selection")
    ranges = selected_ranges(selection, fps, first, last)
    speech = ([(r["startSeconds"], r["endSeconds"]) for r in selection["ranges"]]
              if selection is not None and selection["mode"] == "keep-words" else [(a / fps, b / fps) for a, b in ranges])
    cues = 0
    target = next((t for t in request["snapshot"]["targets"] if t["kind"] == "subtitle"), None)
    if target is not None:
        authored = bool(request.get("content", {}).get("subtitleCues"))
        if authored:
            style = subtitle_style(request["snapshot"], target)
            capacity = style["maxCharsPerLine"] * style["maxLines"]
        units = request.get("subtitleDisplay", {}).get("units", [])
        for index, word in enumerate(words):
            a = number(word["start"], "word.start", 0, math.inf)
            b = number(word["end"], "word.end", a, math.inf)
            if b <= a:
                raise ValueError("INVALID_TRANSCRIPT")
            pages = 1
            if authored and "layers" not in word:
                visible = units[index]["text"] if index < len(units) else word["text"]
                pages = max(1, math.ceil(max(len(word["text"]), len(visible)) / capacity))
            cues += pages * int(any(a < right and b > left for left, right in speech))
    speed = number(editing.get("speed", 1), "speed", .25, 4)
    return {"outputDurationUpperBoundSeconds": sum(b - a for a, b in ranges) / fps / speed, "cueUpperBound": cues}

def plan_cuts(pcm, words, fps, frame_count, settings, clip=None, *, candidate_cuts=None):
    first, last = clip if clip is not None else (0, frame_count)
    selected = selected_ranges(settings.get("selection"), fps, first, last)
    duration = sum(b - a for a, b in selected) / fps
    spans = []
    if candidate_cuts is None:
        for start, end in selected:
            sample_first, sample_last = round(start / fps * RATE), round(end / fps * RATE)
            spans.extend((a + sample_first / RATE, b + sample_first / RATE) for a, b in quiet_spans(pcm[sample_first:sample_last]))
        # A word with quiet consonants is still protected. Do not infer word safety from amplitude.
        protected = [(max(0, w["start"] - .1), min(frame_count / fps, w["end"] + .1)) for w in words]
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
    else:
        # The bound Auto-Editor proposal already passed the word-margin guard.
        # Intersect it with the user's selection; never run a second quiet pass.
        previous = 0
        for start, end in candidate_cuts:
            if (type(start) is not int or type(end) is not int or
                    not previous <= start < end <= frame_count or
                    any(start / fps < w["end"] + .1 - 1e-8 and
                        end / fps > w["start"] - .1 + 1e-8 for w in words)):
                raise ValueError("AUTO_EDITOR_CUT_INVALID")
            previous = end
            for first, last in selected:
                a, b = max(start, first), min(end, last)
                if a < b:
                    spans.append((a / fps, b / fps))
    cuts = []
    for a, b in spans:
        amount = max(0, b - a - PACE[settings["pace"]]) * PAUSE[settings["pause"]]
        if b - a < .3 or amount <= 0:
            continue
        start = math.ceil((a + (b - a - amount) / 2) * fps - 1e-8)
        end = math.floor((b - (b - a - amount) / 2) * fps + 1e-8)
        if end > start:
            cuts.append([start, end])
    available = sum(b - a for a, b in cuts)
    target = settings["targetDuration"]
    if target["mode"] == "range":
        speed = settings.get("speed", 1)
        low, high = target["minSeconds"] * speed, target["maxSeconds"] * speed
        min_remove = max(0, math.ceil((duration - high) * fps - 1e-8))
        budget = max(available, min_remove)
        if candidate_cuts is not None and min_remove > available:
            # Shorten safe pauses further only when the requested maximum duration requires it.
            cuts = [[round(a * fps), round(b * fps)] for a, b in spans]
            available = sum(b - a for a, b in cuts)
        max_remove = min(available, math.floor((duration - low) * fps + 1e-8))
        if max_remove < min_remove:
            raise ValueError("DURATION_UNACHIEVABLE: " + json.dumps({
                "achievableMinSeconds": (duration - available / fps) / speed, "achievableMaxSeconds": duration / speed,
                "requestedMinSeconds": target["minSeconds"], "requestedMaxSeconds": target["maxSeconds"],
                "frameDurationSeconds": 1 / (fps * speed),
                "reason": "No whole-frame duration is inside the requested range using only safe quiet-span cuts."}))
        budget = min(budget, max_remove)
        limited = []
        for a, b in cuts:
            length = min(b - a, budget)
            if length:
                limited.append([a, a + length])
            budget -= length
        cuts = limited
    segments, output = [], 0
    for first, last in selected:
        end = first
        for a, b in [cut for cut in cuts if first <= cut[0] and cut[1] <= last] + [[last, last]]:
            if a > end:
                segments.append({"sourceStartFrame": end, "sourceEndFrame": a,
                                 "outputStartFrame": output, "outputEndFrame": output + a - end})
                output += a - end
            end = b
    if not segments:
        raise ValueError("EDIT_EMPTY_OUTPUT")
    return cuts, segments

def refuse_unsupported_selection(request):
    """§10/T21: a selection field at the wrong layer must never be silently dropped.

    The original incident ignored a top-level selection and rendered the full video anyway. This
    gate runs inside settings_of, before any probe, scratch directory or render, so a wrong-layer
    request renders nothing and names the public path instead. The internal word-clock mode stays
    bound to a validated dialogue plan and can never arrive as a public parameter.
    """
    if "selection" in request:
        raise ValueError("EDIT_SELECTION_WRONG_LAYER: " + json.dumps({
            "field": "selection", "expected": "editing.selection",
            "required": {"mode": "keep", "pause": "preserve"},
            "message": "选段字段必须写在 editing.selection 下；公开入口用 mode=keep、pause=preserve。"
        }, ensure_ascii=False))
    editing = request.get("editing")
    selection = editing.get("selection") if isinstance(editing, dict) else None
    if isinstance(selection, dict) and selection.get("mode") == "keep-words":
        plan = (request.get("snapshot") or {}).get("dialoguePlan")
        if not (isinstance(plan, dict) and selection == {"mode": "keep-words", "ranges": plan.get("ranges")}):
            raise ValueError("EDIT_SELECTION_INTERNAL_MODE: " + json.dumps({
                "field": "editing.selection.mode", "requested": "keep-words",
                "publicModes": ["keep", "remove"],
                "message": "keep-words 是内部词表通道，不能作为公开参数；公开入口用 mode=keep。"
            }, ensure_ascii=False))


def settings_of(request):
    refuse_unsupported_selection(request)
    settings = request.get("editing")
    if settings is None:
        settings = {"pace": "natural", "pause": "preserve", "targetDuration": {"mode": "smart"},
                    "color": {"mode": "original"}, "audio": {"originalEnabled": True, "originalVolume": 1,
                    "music": {"mode": "none"}}}
    refuse_unsupported_color(settings, request.get("runtime"))
    settings = copy.deepcopy(settings)
    fields(settings, ("pace", "pause", "targetDuration", "color", "audio", *(key for key in ("outputSize", "outputAspectRatio", "crop", "selection", "outputEncoding", "speed") if key in settings)), "editing")
    if "outputAspectRatio" in settings:
        enum(settings["outputAspectRatio"], ("4:3", "9:16"), "editing.outputAspectRatio")
    if "speed" in settings:
        number(settings["speed"], "speed", .25, 4)
    if "outputEncoding" in settings:
        e = settings["outputEncoding"]
        fields(e, ("codec", *(["bitDepth"] if "bitDepth" in e else []), *(["videoBitrateBps"] if "videoBitrateBps" in e else []), *(["maxFileBytes"] if "maxFileBytes" in e else []), *(["audioCodec"] if "audioCodec" in e else [])), "outputEncoding")
        enum(e["codec"], ("h264", "hevc", "source-copy"), "outputEncoding.codec")
        delivery_encoding(1920, 1080, 30, e)
    if "crop" in settings:
        crop = settings["crop"]
        fields(crop, ("x", "y", "width", "height"), "crop")
        for key in ("x", "y", "width", "height"):
            number(crop[key], "crop." + key, 0, 1)
        if crop["width"] <= 0 or crop["height"] <= 0 or crop["x"] + crop["width"] > 1 or crop["y"] + crop["height"] > 1:
            raise ValueError("INVALID_STYLE: crop must be a positive rectangle inside the picture")
    if "outputSize" in settings:
        fields(settings["outputSize"], ("width", "height"), "outputSize")
        for key, minimum in (("width", 160), ("height", 120)):
            number(settings["outputSize"][key], "outputSize." + key, minimum, 4096, True)
            if settings["outputSize"][key] % 2:
                raise ValueError("INVALID_STYLE: outputSize requires even pixels")
    enum(settings["pace"], PACE, "pace")
    enum(settings["pause"], PAUSE, "pause")
    target = settings["targetDuration"]
    fields(target, ("mode",) if target.get("mode") == "smart" else ("mode", "minSeconds", "maxSeconds"), "targetDuration")
    enum(target["mode"], ("smart", "range"), "targetDuration.mode")
    if target["mode"] == "range":
        number(target["minSeconds"], "minSeconds", .05, POLICY["maxSourceDurationSeconds"])
        number(target["maxSeconds"], "maxSeconds", target["minSeconds"], POLICY["maxSourceDurationSeconds"])
    color = settings["color"]
    fields(color, ("mode", "brightness", "contrast", "saturation") if color.get("mode") == "custom" else ("mode",), "color")
    enum(color["mode"], ("original", "auto", "custom"), "color.mode")
    if color["mode"] == "custom":
        for key in ("brightness", "contrast", "saturation"):
            number(color[key], key, 0, 2)
    audio = settings["audio"]
    fields(audio, ("originalEnabled", "originalVolume", "music", "loudness"), "audio")
    loudness = audio.setdefault("loudness", {"enabled": request.get("editing") is not None, "integratedLufs": -16,
                                           "truePeakDbtp": -1.5, "lra": 11})
    fields(loudness, ("enabled", "integratedLufs", "truePeakDbtp", "lra"), "audio.loudness")
    flag(loudness["enabled"], "audio.loudness.enabled")
    number(loudness["integratedLufs"], "audio.loudness.integratedLufs", -70, -5)
    number(loudness["truePeakDbtp"], "audio.loudness.truePeakDbtp", -9, 0)
    number(loudness["lra"], "audio.loudness.lra", 1, 50)
    flag(audio["originalEnabled"], "originalEnabled")
    number(audio["originalVolume"], "originalVolume", 0, 2)
    enum(audio["music"]["mode"], ("none", "selected"), "music.mode")
    if audio["music"]["mode"] == "selected":
        fields(audio["music"], ("mode", "volume", "resource"), "music")
        number(audio["music"]["volume"], "music.volume", 0, 2)
        checked(audio["music"]["resource"])
    else:
        # Host resolves selected sources; no undeclared worker setting is applied.
        fields(audio["music"], ("mode",), "music")
        audio["music"] = {"mode": "none"}
    return settings

def revise_words(request, content, words):
    """Apply text only, in the exact global word order granted by the Host."""
    revision = request["subtitleRevision"]
    fields(revision, ("originalMaster", "baseTranscriptRefs", "replacements"), "subtitleRevision")
    if (revision["originalMaster"] != {k: request["source"][k] for k in ("path", "sha256")} or
            revision["baseTranscriptRefs"] != content.get("transcripts") or not words):
        raise ValueError("REVISION_ORIGINAL_MASTER_REQUIRED")
    changes = revision["replacements"]
    if not isinstance(changes, list) or not changes:
        raise ValueError("REVISION_EMPTY")
    seen, changed = set(), False
    for item in changes:
        fields(item, ("wordIndex", "text"), "replacement")
        i, text = item["wordIndex"], item["text"]
        if (type(i) is not int or i in seen or not 0 <= i < len(words) or
                not isinstance(text, str) or not text.strip() or len(text) > 120 or any(ord(c) < 32 or ord(c) == 127 for c in text)):
            raise ValueError("REVISION_WORD_INVALID")
        seen.add(i)
        changed = changed or words[i]["word"] != text
        words[i]["word"] = text
    if not changed:
        raise ValueError("REVISION_NO_CHANGE")


def prepare_subtitle_revision(request, root):
    """Reuse the Host's clean source and clock; no frame extraction or audio mix."""
    targets = request["snapshot"]["targets"]
    if (request["source"]["kind"] != "video" or request.get("editing") is not None
            or request.get("clip") is not None or any(t["kind"] == "editing" for t in targets)
            or sum(t["kind"] == "subtitle" for t in targets) != 1):
        raise ValueError("REVISION_SUBTITLE_TARGET_REQUIRED")
    from render_settings import subtitle_style
    if not subtitle_style(request["snapshot"], next(t for t in targets if t["kind"] == "subtitle"))["enabled"]:
        raise ValueError("REVISION_SUBTITLE_DISABLED")
    checked(request["source"])
    content = copy.deepcopy(request["content"])
    refs = content.get("transcripts", [])
    if not refs or not content.get("wav"):
        raise ValueError("EDIT_BOUND_WAV_REQUIRED")
    transcripts = [json.loads(checked(ref).read_text(encoding="utf-8")) for ref in refs]
    timeline_cues(transcripts)
    wav = checked(content["wav"])
    pcm, rate, channels = read_pcm(wav)
    if rate != RATE or channels != 1:
        raise ValueError("SUBTITLE_PCM16_MONO_16K_REQUIRED")
    if any(t["source"]["sha256"] != content["wav"]["sha256"] or t["source"]["samples"] != len(pcm) for t in transcripts):
        raise ValueError("EDIT_TRANSCRIPT_SOURCE_MISMATCH")
    words = [w for t in transcripts for w in t["words"]]
    revise_words(request, content, words)
    for transcript in transcripts:
        # JSON has separate flattened and segment dictionaries. Rejoin their
        # verified order without changing segment clocks or source evidence.
        offset = 0
        for segment in transcript.get("segments", []):
            length = len(segment["words"])
            segment["words"] = transcript["words"][offset:offset + length]
            if "text" in segment:
                segment["text"] = "".join(w["word"] for w in segment["words"])
            offset += length
        if "text" in transcript:
            transcript["text"] = "".join(w["word"] for w in transcript["words"])
        if is_synthetic_transcript(transcript):
            transcript.update(synthetic=True, asr_run=False)
        transcript.update(provenance="LOCAL_SUBTITLE_TEXT_REVISION_NOT_NEW_ASR", asr_accuracy="UNVERIFIED",
                          original_transcripts=copy.deepcopy(refs), text_revision=copy.deepcopy(request["subtitleRevision"]))
    timeline_cues(transcripts)
    folder = root / "subtitle-revision"
    folder.mkdir()  # Exclusive operation output; never replace a prior revision.
    derived, artifacts = [], []
    for index, transcript in enumerate(transcripts):
        path = folder / ("transcript-%03d.json" % index)
        write_json(path, transcript)
        pin = {"path": str(path), "sha256": sha(path)}
        derived.append(pin)
        artifacts.append({"kind": "transcript", "role": "mapped-transcript",
                          **pin, "path": str(path.relative_to(root)), "bytes": path.stat().st_size})
    content["transcripts"] = derived
    for ref in [request["source"], content["wav"], *refs]:
        checked(ref)
    return content, artifacts


LUMA_601 = (0.299, 0.587, 0.114)  # Pillow's RGB->L weights (ImageEnhance.Contrast/Color).
MATRICES = {"bt709": "bt709", "smpte170m": "bt601", "bt470bg": "bt601", "bt2020nc": "bt2020",
            "bt2020c": "bt2020", "smpte240m": "smpte240m", "fcc": "fcc"}

def color_matrix(tags, width, height):
    """Explicit YUV<->RGB matrix: the source tag, else the HD/SD convention."""
    tags = tags or {}
    declared = tags.get("color_space")
    if declared in MATRICES:
        return MATRICES[declared], "SOURCE_TAG"
    return ("bt709" if width * height >= 1280 * 720 else "bt601"), "UNTAGGED_SIZE_CONVENTION"

def contrast_pivot(image, brightness):
    """Pillow's Contrast pivot, measured after the brightness stage on one RGB frame."""
    from PIL import ImageEnhance
    rgb = image.convert("RGB")
    if brightness != 1:
        rgb = ImageEnhance.Brightness(rgb).enhance(brightness)
    return int(ImageStat.Stat(rgb.convert("L")).mean[0] + 0.5)

def color_filters(factors, available, pivot=None, tags=None, size=(1920, 1080), bit_depth=8):
    """LGPL-only mapping of the old Pillow per-frame enhancers, in the same order:
    Brightness -> Contrast -> Color. Next-release candidate: refused upstream by
    refuse_unsupported_color until the owner fills VERIFIED_COLOR_RUNTIME_SHAS.

    Brightness: x*b (colorlevels, clamps like Pillow).
    Contrast:   m + c*(x - m), m = Pillow's mean-L pivot measured on the mid-clip
                reference frame (Pillow measures every frame; the clip-level pivot
                is the one deliberate difference and is measured in E2).
    Saturation: L + s*(x - L) with Rec.601 weights in RGB (colorchannelmixer),
                which is Pillow's ImageEnhance.Color, not a YUV chroma scale."""
    if all(factors[k] == 1 for k in ("brightness", "contrast", "saturation")):
        return "null"
    require_filters(["colorlevels", "colorchannelmixer", "format", "scale"], available)
    brightness, contrast, saturation = (factors[k] for k in ("brightness", "contrast", "saturation"))
    tags = tags or {}
    matrix, _ = color_matrix(tags, *size)
    yuv_range = "pc" if tags.get("color_range") == "pc" else "tv"
    graph = [f"scale=in_color_matrix={matrix}:in_range={yuv_range}", "format=gbrp10le" if bit_depth == 10 else "format=gbrp"]
    if brightness != 1:
        if brightness == 0:
            graph.append("colorlevels=romin=0:romax=0:gomin=0:gomax=0:bomin=0:bomax=0")
        elif brightness >= 1:
            graph.append("colorlevels=" + ":".join(channel + "imax=%.12f" % (1/brightness) for channel in "rgb"))
        else:
            graph.append("colorlevels=" + ":".join(channel + "omax=%.12f" % brightness for channel in "rgb"))
    if contrast != 1:
        if pivot is None or type(pivot) is not int or not 0 <= pivot <= 255:
            raise ValueError("EDIT_COLOR_PIVOT_REQUIRED")
        m = pivot / 255
        if contrast <= 1:
            low, high = m * (1 - contrast), m * (1 - contrast) + contrast
            graph.append("colorlevels=" + ":".join(channel + suffix + "=%.12f" % value
                for channel in "rgb" for suffix, value in (("omin", low), ("omax", high))))
        else:
            low, high = m - m / contrast, m + (1 - m) / contrast
            graph.append("colorlevels=" + ":".join(channel + suffix + "=%.12f" % value
                for channel in "rgb" for suffix, value in (("imin", low), ("imax", high))))
    if saturation != 1:
        keep = 1 - saturation
        weights = [w * keep for w in LUMA_601]
        coefficients = []
        for row, out in enumerate("rgb"):
            for column, src in enumerate("rgb"):
                coefficients.append("%s%s=%.12f" % (out, src, weights[column] + (saturation if row == column else 0)))
        graph.append("colorchannelmixer=" + ":".join(coefficients))
    graph.append(f"scale=out_color_matrix={matrix}:out_range={yuv_range}")
    graph.append("format=yuv420p10le" if bit_depth == 10 else "format=yuv420p")
    return ",".join(graph)



class CopyPacketDigest:
    """Bounded packet witness; hash payload and exact relative presentation/decode clock."""
    def __init__(self, timebase, start, end, count, *, entire=False, eof=False):
        self.timebase, self.start, self.end, self.expected = timebase, start, end, count
        self.entire, self.end_key, self.first_key = entire, eof, False
        self.buffer, self.count, self.bytes = b"", 0, 0
        self.digest = hashlib.sha256()

    def feed(self, chunk):
        self.buffer += chunk
        while b"\n" in self.buffer:
            line, self.buffer = self.buffer.split(b"\n", 1)
            if not line:
                continue
            fields = dict(item.split(b"=", 1) for item in line.split(b"|") if b"=" in item)
            if b"pts" not in fields:
                raise ValueError("SOURCE_COPY_PACKET_CLOCK_INVALID")
            pts = int(fields[b"pts"]) * self.timebase
            if pts == self.end and b"K" in fields.get(b"flags", b""):
                self.end_key = True
            if self.start <= pts < self.end:
                if not self.count:
                    self.first_key = pts == self.start and b"K" in fields.get(b"flags", b"")
                dts, duration = int(fields[b"dts"]) * self.timebase, int(fields[b"duration"]) * self.timebase
                value = fields[b"data_hash"].decode("ascii")
                if not re.fullmatch(r"SHA256:[a-f0-9]{64}", value) or duration <= 0:
                    raise ValueError("SOURCE_COPY_PACKET_INVALID")
                self.digest.update(f"{value}:{pts-self.start}:{dts-self.start}:{duration}\n".encode("ascii"))
                self.count += 1
                self.bytes += int(fields[b"size"])
                if self.count > self.expected:
                    raise ValueError("SOURCE_COPY_PACKET_COUNT_MISMATCH")
            elif self.entire:
                raise ValueError("SOURCE_COPY_PACKET_OUTSIDE_INTERVAL")
        if len(self.buffer) > 65536:
            raise ValueError("SOURCE_COPY_PACKET_LINE_LIMIT")

    def finish(self):
        if self.buffer or self.count != self.expected or not self.first_key or not self.end_key:
            raise ValueError("SOURCE_COPY_KEYFRAME_BOUNDARY_REQUIRED")
        return {"sha256": self.digest.hexdigest(), "packets": self.count, "payloadBytes": self.bytes}


def copy_video_probe(ffprobe, source, run, label):
    data = json.loads(run([ffprobe, "-v", "error", "-show_streams", "-show_format",
                           "-show_data_hash", "sha256", "-of", "json", str(source)], label))
    return data


def source_copy_plan(request, settings, segments, count, fps, width, height, ffprobe, run):
    audio = settings["audio"]
    if (settings["pause"] != "preserve" or settings.get("speed", 1) != 1 or settings["color"]["mode"] != "original"
            or settings.get("crop") or settings.get("outputSize") or len(segments) != 1
            or not audio["originalEnabled"] or audio["originalVolume"] != 1 or audio["music"]["mode"] != "none"
            or audio["loudness"]["enabled"] or any(t["kind"] == "subtitle" for t in request["snapshot"]["targets"])):
        raise ValueError("SOURCE_COPY_INCOMPATIBLE_EDIT")
    ingest = request["snapshot"]["ingest"]
    original = checked(ingest["originalSource"])
    data = copy_video_probe(ffprobe, original, run, "copy-original-probe")
    index = ingest["normalization"]["parameters"]["videoStreamIndex"]
    video = next(s for s in data["streams"] if s["index"] == index and s["codec_type"] == "video")
    # A normalized or relocated presentation clock must not silently become an original-file trim.
    if (video["codec_name"] not in ("h264", "hevc") or float(video.get("start_time", -1)) != 0
            or Fraction(video["avg_frame_rate"]) != fps or abs(float(video["duration"]) - count / float(fps)) > .001
            or video["width"] != width or video["height"] != height
            or video.get("sample_aspect_ratio", "1:1") != "1:1"
            or ingest["normalization"]["parameters"]["appliedRotationDegrees"] != 0
            or any(s.get("rotation", 0) != 0 for s in video.get("side_data_list", []))):
        raise ValueError("SOURCE_COPY_ORIGINAL_CLOCK_OR_GEOMETRY_UNSUPPORTED")
    clock = VideoFrameClock(count, Fraction(video["time_base"]), fps, zero_origin=True)
    run([ffprobe, "-v", "error", "-select_streams", str(index),
         "-show_entries", "frame=best_effort_timestamp", "-of", "compact=p=0", str(original)],
        "copy-original-clock", stream_stdout=clock.feed, frame_progress=lambda: clock.count)
    clock.finish()
    if not clock.cfr:
        raise ValueError("SOURCE_COPY_ORIGINAL_CLOCK_OR_GEOMETRY_UNSUPPORTED")
    segment = segments[0]
    start, end = Fraction(segment["sourceStartFrame"], 1) / fps, Fraction(segment["sourceEndFrame"], 1) / fps
    packet = CopyPacketDigest(Fraction(video["time_base"]), start, end, segment["outputEndFrame"], eof=segment["sourceEndFrame"] == count)
    args = ["-v", "error", "-select_streams", str(index), "-show_packets", "-show_data_hash", "sha256",
            "-show_entries", "packet=pts,dts,duration,size,flags,data_hash:packet_side_data=", "-of", "compact=p=0", str(original)]
    run([ffprobe, *args], "copy-original-packets", stream_stdout=packet.feed)
    original_packets = packet.finish()
    return {"policy": "ORIGINAL_VIDEO_PACKETS_NATIVE_PCM", "originalSource": ingest["originalSource"],
            "videoStreamIndex": index, "sourceStartFrame": segment["sourceStartFrame"], "sourceEndFrame": segment["sourceEndFrame"],
            "startSeconds": float(start), "endSeconds": float(end), "originalPackets": original_packets,
            "originalVideo": video, "originalClockSha256": clock.timestamps_sha256}


def source_copy_finish(plan, output_video, output, ffmpeg, ffprobe, run):
    source = plan["originalVideo"]
    fields = ("codec_name", "profile", "pix_fmt", "width", "height", "extradata_hash")
    if any(source.get(k) != output_video.get(k) for k in fields) or source_color(source) != source_color(output_video):
        raise ValueError("SOURCE_COPY_VIDEO_METADATA_MISMATCH")
    duration = Fraction(plan["sourceEndFrame"] - plan["sourceStartFrame"], 1) / Fraction(source["avg_frame_rate"])
    packet = CopyPacketDigest(Fraction(output_video["time_base"]), Fraction(0), duration,
                              plan["originalPackets"]["packets"], entire=True, eof=True)
    run([ffprobe, "-v", "error", "-select_streams", str(output_video["index"]), "-show_packets", "-show_data_hash", "sha256",
         "-show_entries", "packet=pts,dts,duration,size,flags,data_hash:packet_side_data=", "-of", "compact=p=0", str(output)],
        "copy-output-packets", stream_stdout=packet.feed)
    plan["outputPackets"] = packet.finish()
    if plan["outputPackets"] != plan["originalPackets"]:
        raise ValueError("SOURCE_COPY_PACKET_IDENTITY_MISMATCH")
    # Closed-boundary bytes alone cannot prove open-GOP references decode correctly.
    # Stream pixels through a bounded digest; do not retain another raw video file.
    pixels = source["pix_fmt"]
    if pixels not in ("yuv420p", "yuv420p10le"):
        raise ValueError("SOURCE_COPY_PIXEL_FORMAT_UNSUPPORTED")
    expected = source["width"] * source["height"] * plan["originalPackets"]["packets"] * (3 if pixels == "yuv420p10le" else 1.5)
    def decoded(path, original):
        digest, size = hashlib.sha256(), 0
        def feed(chunk):
            nonlocal size
            size += len(chunk)
            if size > expected:
                raise ValueError("SOURCE_COPY_DECODED_SIZE_MISMATCH")
            digest.update(chunk)
        args = [ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
                "-i", str(path), "-map", "0:" + str(plan["videoStreamIndex"]) if original else "0:v:0"]
        if original:
            args.extend(["-vf", f"trim=start_frame={plan['sourceStartFrame']}:end_frame={plan['sourceEndFrame']},setpts=PTS-STARTPTS"])
        run([*args, "-an", "-fps_mode", "passthrough", "-pix_fmt", pixels, "-f", "rawvideo", "-"],
            "copy-original-pixels" if original else "copy-output-pixels", stream_stdout=feed)
        if size != expected:
            raise ValueError("SOURCE_COPY_DECODED_SIZE_MISMATCH")
        return {"sha256": digest.hexdigest(), "bytes": size, "pixelFormat": pixels}
    plan["originalPixels"] = decoded(plan["originalSource"]["path"], True)
    plan["outputPixels"] = decoded(output, False)
    if plan["originalPixels"] != plan["outputPixels"]:
        raise ValueError("SOURCE_COPY_DECODED_PIXELS_MISMATCH")
    plan["outputVideo"] = output_video
    checked(plan["originalSource"])


def bound_transcript_words(transcripts, wav_pin, analysis, *, for_pause=False):
    if not wav_pin:
        raise ValueError("EDIT_BOUND_WAV_REQUIRED")
    wav = checked(wav_pin)
    pcm, rate, channels = read_pcm(wav)
    if rate != RATE or channels != 1 or pcm != analysis:
        raise ValueError("EDIT_SOURCE_AUDIO_MISMATCH")
    if any(t.get("source", {}).get("sha256") != wav_pin["sha256"] or
           t.get("source", {}).get("samples") != len(analysis) for t in transcripts):
        raise ValueError("EDIT_TRANSCRIPT_SOURCE_MISMATCH")
    if for_pause and any(is_synthetic_transcript(t) or t.get("asr_run") is False
                         or t.get("provenance") == "AUTHORED_TIMED_SUBTITLES_NOT_ASR" for t in transcripts):
        raise ValueError("AUTO_EDITOR_BOUND_ASR_REQUIRED")
    timeline_cues(transcripts)
    return [word for transcript in transcripts for word in transcript["words"]]


def prepare_edit(request, root, command, *, scratch=None):
    if request["source"]["kind"] != "video":
        raise ValueError("EDIT_VIDEO_REQUIRED")
    settings = settings_of(request)
    executable = None
    if settings["pause"] != "preserve":
        # Check only the capability this edit needs, before decoding full media.
        from auto_editor_planner import resolve_auto_editor
        executable = resolve_auto_editor()
    speed = settings.get("speed", 1)
    output_encoding = settings.get("outputEncoding", {})
    output_depth = output_encoding.get("bitDepth", 8)
    output_codec = output_encoding.get("codec", "h264")
    source_copy = output_codec == "source-copy"
    source = checked(request["source"])
    content = copy.deepcopy(request["content"])
    runtime = request["runtime"]
    ffmpeg, ffprobe = map(str, (checked(runtime[k]) for k in ("ffmpeg", "ffprobe")))
    folder = root / "editing"
    folder.mkdir()
    scratch = folder if scratch is None else scratch
    def run(argv, label, **options):
        try:
            return command(argv, "editing-" + label, **options)
        except ValueError as error:
            raise with_error_details(error)
    run.records = command.records
    filters = available_filters(ffmpeg, run)
    require_filters(['blackdetect', 'silencedetect', 'astats', 'aresample', 'asetpts'] + (['loudnorm'] if settings['audio']['loudness']['enabled'] else []), filters)
    probe_fields = "stream=index,codec_type,codec_name,codec_tag_string,pix_fmt,width,height,coded_width,coded_height,sample_aspect_ratio,avg_frame_rate,start_time,start_pts,time_base,duration,sample_rate,channels,sample_fmt,bits_per_sample,bits_per_raw_sample,color_primaries,color_transfer,color_space,color_range:stream_disposition=attached_pic:stream_side_data:format=duration,start_time"
    data = json.loads(run([ffprobe, "-v", "error", "-show_entries", probe_fields, "-of", "json", str(source)], "probe"))
    if not any(s.get("codec_type") == "audio" for s in data.get("streams", [])):
        # Named code (same as ingest). Without it a silent video surfaced as the
        # generic SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED from the clock check below.
        raise ValueError("EDIT_INGEST_AUDIO_REQUIRED")
    zero_origin_clock(data)
    video = select_video_stream(data, "EDIT")
    input_color = source_color(video)
    target_color = dict(input_color)
    range_policy = "PRESERVE"
    # HEVC decoding reports limited range even when its VUI omits video signal type.
    # Preserve the input fact and record this narrow output-format default explicitly.
    if output_codec == "hevc" and input_color["color_range"] in ("unknown", "unspecified", None):
        if video.get("pix_fmt") not in ("yuv420p", "yuv420p10le"):
            raise ValueError("EDIT_OUTPUT_COLOR_MISMATCH")
        target_color["color_range"] = "tv"
        range_policy = "HEVC_LIMITED_RANGE_DEFAULT"
    source_map = "0:" + str(video["index"])
    source_geometry = square_pixel_geometry(source, data, "EDIT")
    audio_stream = next(s for s in data["streams"] if s["codec_type"] == "audio")
    fps_ratio = Fraction(video["avg_frame_rate"])
    fps = float(fps_ratio)
    output_fps_ratio = fps_ratio * Fraction(str(speed))
    output_fps = float(output_fps_ratio)
    if speed != 1:
        require_filters(["atempo"], filters)
    number(fps, "frameRate", 1, 120)
    video_duration = number(float(video["duration"]), "video.duration", .001, POLICY["maxSourceDurationSeconds"])
    audio_duration = number(float(audio_stream["duration"]), "audio.duration", .001, POLICY["maxSourceDurationSeconds"] + .02)
    if abs(audio_duration - video_duration) > .0201:
        raise ValueError("EDIT_AUDIO_VIDEO_DURATION_MISMATCH")
    source_width, source_height = width, height = int(video["width"]), int(video["height"])
    crop_filter = ""
    if settings.get("crop"):
        require_filters(["crop"], filters)
        crop = settings["crop"]
        x, y = 2 * math.floor(width * crop["x"] / 2), 2 * math.floor(height * crop["y"] / 2)
        width, height = 2 * math.floor(width * crop["width"] / 2), 2 * math.floor(height * crop["height"] / 2)
        if min(width, height) < 2 or x + width > source_width or y + height > source_height:
            raise ValueError("INVALID_STYLE: crop is empty or outside the working picture")
        crop_filter = f",crop={width}:{height}:{x}:{y}"
    size = settings.get("outputSize")
    canvas_filter = ""
    if settings.get("outputAspectRatio"):
        rw, rh = map(int, settings["outputAspectRatio"].split(":"))
        long_edge = max(width, height)
        bounds = size or {"width": long_edge, "height": long_edge}
        unit = min(bounds["width"] // (2 * rw), bounds["height"] // (2 * rh)) * 2
        if not size:
            unit = max(unit, 2 * math.ceil(max(160 / (2 * rw), 120 / (2 * rh))))
        width, height = unit * rw, unit * rh
        canvas_filter = (f",scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1"
                         f",pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black")
    elif size:
        factor = min(Fraction(size["width"], width), Fraction(size["height"], height))
        width, height = 2 * int(width * factor / 2), 2 * int(height * factor / 2)
        if width < 160 or height < 120:
            raise ValueError("INVALID_STYLE: outputSize cannot preserve this aspect within supported canvas")
        canvas_filter = f",scale={width}:{height}:reset_sar=1"
    if width < 160 or height < 120:
        raise ValueError("INVALID_STYLE: output canvas needs at least 160 by 120 pixels; select a larger region or explicit outputSize")
    number(width * height, "pixels", 1, 16777216)
    # The accepted output canvas is square; do not relabel an unspecified source SAR.
    source_dar = Fraction(width, height)
    declared_channels = number(int(audio_stream["channels"]), "audio.channels", 1, 8, True)
    declared_rate = number(int(audio_stream["sample_rate"]), "audio.sampleRate", 8000, 192000, True)
    source_pcm = source_copy or output_encoding.get("audioCodec") == "source-pcm"
    audio_spec = {"codec": source_pcm_codec(audio_stream), "rate": declared_rate, "channels": declared_channels} if source_pcm else None
    output_audio_codec = audio_spec["codec"] if source_pcm else "aac"
    output_audio_rate = declared_rate if source_pcm else 48000
    output_audio_width = PCM_FORMATS[output_audio_codec][0] if source_pcm else 2
    audio_bps = declared_rate * declared_channels * output_audio_width * 8 if source_pcm else 192000
    if audio_duration * declared_rate * declared_channels * max(2, output_audio_width) > PCM_LIMIT:
        raise ValueError("EDIT_AUDIO_RESOURCE_LIMIT")
    output_upper_bound = disk_timeline(request, fps, math.ceil(video_duration * fps - 1e-8), [])["outputDurationUpperBoundSeconds"]
    if output_upper_bound * max(output_audio_rate, declared_rate) * declared_channels * max(2, output_audio_width) > PCM_LIMIT:
        raise ValueError("EDIT_AUDIO_RESOURCE_LIMIT: final 48kHz QC exceeds RIFF PCM capacity")
    if video_duration * fps > POLICY["maxSourceFrames"]:
        raise ValueError("EDIT_DURATION_OR_FRAME_LIMIT")
    # Count the complete validated timeline once; -count_frames decodes the same
    # video again and cannot report progress until that silent pass finishes.
    clock = VideoFrameClock(None, Fraction(video["time_base"]), fps_ratio, zero_origin=True)
    run([ffprobe, "-v", "error", "-select_streams", str(video["index"]),
         "-show_entries", "frame=best_effort_timestamp", "-of", "compact=p=0", str(source)],
        "frame-clock", stream_stdout=clock.feed, frame_progress=lambda: clock.count)
    clock.finish()
    count = clock.count
    if count / fps > POLICY["maxSourceDurationSeconds"]:
        raise ValueError("EDIT_DURATION_OR_FRAME_LIMIT")
    if not clock.cfr:
        raise ValueError("EDIT_VARIABLE_FRAME_RATE_UNSUPPORTED")
    duration = count / fps
    if abs(duration - video_duration) > .001:
        raise ValueError("EDIT_FRAME_DURATION_MISMATCH")
    transcripts = [json.loads(checked(ref).read_text()) for ref in content.get("transcripts", [])]
    budget_words = content.get("subtitleCues") or [w for t in transcripts for w in t.get("words", [])]
    retained_timeline = disk_timeline(request, fps, count, budget_words)
    output_upper_bound = retained_timeline["outputDurationUpperBoundSeconds"]
    native_bytes = math.ceil(duration * declared_rate * declared_channels * 2)
    temporary_bytes = math.ceil(duration * RATE * 2) + native_bytes * (2 + int(settings["audio"]["music"]["mode"] == "selected"))
    if speed != 1:
        temporary_bytes += math.ceil((output_upper_bound + .5) * declared_rate * declared_channels * 2)
    if source_pcm:
        temporary_bytes += math.ceil(duration * declared_rate * declared_channels * output_audio_width) * 2
        temporary_bytes += math.ceil((output_upper_bound + .5) * declared_rate * declared_channels * output_audio_width)
        if settings["audio"]["music"]["mode"] == "selected":
            temporary_bytes += math.ceil(output_upper_bound * declared_rate * declared_channels * output_audio_width)
    delivery_options = delivery_encoding(width, height, output_fps_ratio, output_encoding)
    max_video_bps = 0 if source_copy else int(delivery_options[delivery_options.index("-maxrate") + 1])
    cue_count = retained_timeline["cueUpperBound"]
    if not budget_words and request["mode"] == "preview" and any(t["kind"] == "subtitle" for t in request["snapshot"]["targets"]):
        cue_count = 1
    retained_bytes = (math.ceil(output_upper_bound * (max_video_bps * 2 + 8000000
                      + 192000 * 2 + audio_bps * (1 + int(settings["audio"]["loudness"]["enabled"]))) / 8)
                      + math.ceil(duration * RATE * 2) + width * height * 4 * (2 * cue_count + 5) + 1024 * 1024)
    if source_copy:
        retained_bytes += checked(request["snapshot"]["ingest"]["originalSource"]).stat().st_size * 2
    disk = {"estimatedTemporaryBytes": temporary_bytes, "estimatedRetainedBytes": retained_bytes,
            "retainedTimeline": retained_timeline,
            "volumes": checked_disk_budget([(scratch, temporary_bytes), (folder, retained_bytes)]),
            "scope": "PCM scratch, final/previews and retained chosen-codec loudness probe, actual timed-cue count full/cropped PNG pairs and receipts; no per-frame PNG sequence"}
    analysis_wav = scratch / "source-analysis.wav"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source), "-map", "0:a:0",
         "-t", str(duration + .05), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(analysis_wav)], "analysis-audio")
    analysis, rate, channels = read_pcm(analysis_wav)
    if abs(len(analysis) / RATE - duration) > .0201:
        raise ValueError("EDIT_AUDIO_VIDEO_DURATION_MISMATCH")
    authored_cues = content.get("subtitleCues")
    if authored_cues:
        if transcripts or content.get("wav"):
            raise ValueError("SUBTITLE_MULTIPLE_TEXT_SOURCES")
        words = [{"word": cue["text"], "start": cue["start"], "end": cue["end"], **({"layers": cue["layers"]} if "layers" in cue else {})} for cue in authored_cues]
        transcripts = [{"schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
                        "source": {"path": str(analysis_wav), "sha256": sha(analysis_wav), "samples": len(analysis)},
                        "words": words, "segments": [{"words": [word]} for word in words],
                        "provenance": "AUTHORED_TIMED_SUBTITLES_NOT_ASR", "asr_run": False}]
        timeline_cues(transcripts)
        content["wav"] = {"path": str(analysis_wav), "sha256": sha(analysis_wav)}
    synthetic_preview = (request["mode"] == "preview" and request.get("editing") is None
                         and request.get("clip") is None and request.get("subtitleRevision") is None
                         and any(t["kind"] == "subtitle" for t in request["snapshot"]["targets"])
                         and (content.get("subtitleText") or not transcripts))
    if synthetic_preview:
        end = min(len(analysis) / RATE, duration)
        if end <= .1:
            raise ValueError("PREVIEW_CLIP_TOO_SHORT")
        preview_words = [{"word": content.get("subtitleText") or "字幕样式预览",
                          "start": min(.15, end / 4), "end": end * .9}]
        transcripts = [{"schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
                        "source": {"path": str(analysis_wav), "sha256": sha(analysis_wav), "samples": len(analysis)},
                        "words": preview_words, "segments": [{"words": preview_words}],
                        "provenance": "SYNTHETIC_PREVIEW_NOT_ASR", "synthetic": True, "asr_run": False}]
        timeline_cues(transcripts)
    elif transcripts:
        bound_transcript_words(transcripts, content.get("wav"), analysis)
    elif settings["pause"] != "preserve":
        raise ValueError("EDIT_WORD_TIMELINE_REQUIRED")
    elif request["mode"] == "final" and any(t["kind"] == "subtitle" for t in request["snapshot"]["targets"]):
        raise ValueError("EDIT_WORD_TIMELINE_REQUIRED")
    words = [copy.deepcopy(w) for t in transcripts for w in t["words"]]
    auto_editor = None
    if settings["pause"] != "preserve":
        pause_asr = request.get("pauseAsr")
        if pause_asr:
            pause_transcripts = [json.loads(checked(ref).read_text(encoding="utf-8")) for ref in pause_asr["transcripts"]]
            pause_words = bound_transcript_words(pause_transcripts, pause_asr["wav"], analysis, for_pause=True)
        elif synthetic_preview or authored_cues or not transcripts or any(is_synthetic_transcript(t) for t in transcripts):
            raise ValueError("AUTO_EDITOR_BOUND_ASR_REQUIRED")
        else:
            pause_words = words
        # The existing branch above matched the complete ASR WAV PCM to this
        # video's analysis PCM, then checked every transcript's WAV SHA/samples.
        from auto_editor_planner import plan_auto_editor
        auto_editor = plan_auto_editor(request["source"], executable, pause_words, subtitle_words=words if pause_asr else (),
            fps=str(fps_ratio), frame_count=count, analysis_samples=len(analysis),
            words_source_identity={"path": str(source), "sha256": request["source"]["sha256"],
                                   "bytes": source.stat().st_size}, run=run)
        auto_editor["runtime"] = executable
        binding = pause_asr or content
        auto_editor["wordBinding"] = {"wav": binding["wav"], "transcripts": binding["transcripts"],
                                     "samples": len(analysis), "pcmMatched": True}
    original_words = copy.deepcopy(words)
    dialogue = validate_dialogue_plan(request, original_words)
    word_indices = list(range(len(words)))
    if request.get("subtitleRevision") is not None:
        from render_settings import subtitle_style
        revision_targets = [t for t in request["snapshot"]["targets"] if t["kind"] == "subtitle"]
        if len(revision_targets) != 1:
            raise ValueError("REVISION_SUBTITLE_TARGET_REQUIRED")
        if not subtitle_style(request["snapshot"], revision_targets[0])["enabled"]:
            raise ValueError("REVISION_SUBTITLE_DISABLED")
        revise_words(request, content, words)
    if synthetic_preview and 'subtitleDisplay' in request:
        raise ValueError('SUBTITLE_DISPLAY_BINDING_INVALID')
    display_units = validate_subtitle_display(request, words)
    clip = None
    if request.get("clip") is not None:
        selection = request["clip"]
        a = number(selection["startSeconds"], "clip.startSeconds", 0, duration)
        b = number(selection["endSeconds"], "clip.endSeconds", a, duration)
        first, last = math.ceil(a * fps - 1e-8), math.floor(b * fps + 1e-8)
        if first >= last:
            raise ValueError("CLIP_EMPTY_AFTER_FRAME_ALIGNMENT")
        for index, w in zip(word_indices, original_words):
            if w["start"] < first / fps < w["end"] or w["start"] < last / fps < w["end"]:
                raise word_cut_error(request, index, w, fps_ratio, [selection], [(first / fps, last / fps)], "CLIP_EDGE_CROSSES_WORD")
        indices = [i for i, w in enumerate(original_words) if not time_before(w["start"], first / fps) and not time_before(last / fps, w["end"])]
        words, original_words = [words[i] for i in indices], [original_words[i] for i in indices]
        word_indices = indices
        clip = (first, last)
    if settings.get("selection") is not None:
        retained = selected_ranges(settings["selection"], fps, *(clip or (0, count)))
        speech_ranges = ([(r["startSeconds"], r["endSeconds"]) for r in settings["selection"]["ranges"]]
                         if settings["selection"]["mode"] == "keep-words" else [(a / fps, b / fps) for a, b in retained])
        for index, w in zip(word_indices, original_words):
            if any(time_before(w["start"], edge) and time_before(edge, w["end"]) for a, b in speech_ranges for edge in (a, b)):
                raise word_cut_error(request, index, w, fps_ratio, settings["selection"]["ranges"], [(a / fps, b / fps) for a, b in retained])
        kept_indices = [i for i, w in enumerate(original_words) if any(not time_before(w["start"], a) and not time_before(b, w["end"]) for a, b in speech_ranges)]
        words, original_words, word_indices = [words[i] for i in kept_indices], [original_words[i] for i in kept_indices], [word_indices[i] for i in kept_indices]
    cuts, segments = plan_cuts(analysis, original_words, fps, count, settings, clip,
        candidate_cuts=None if auto_editor is None else
            [(cut["sourceStartFrame"], cut["sourceEndFrame"]) for cut in auto_editor["cuts"]])
    # Validate the selected source frame before audio processing or final encode.
    # The absent-frame fallback belongs to previews; formal covers require an
    # explicit frame in validate_request. Cover-only reads its existing video.
    frame_selection = None
    if any(t["kind"] == "cover" for t in request["snapshot"]["targets"]):
        frame_selection = cover_frame_selection(request["source"].get("frameSeconds", segments[0]["sourceStartFrame"] / fps),
            segments, fps, output_fps, segments[-1]["outputEndFrame"])
        frame_selection["sourceSha256"] = request["source"]["sha256"]
    for s in segments:
        s.update({key.replace("Frame", "Seconds"): value / (output_fps if key.startswith("output") else fps) for key, value in list(s.items())})
    mapped_words = []
    for index, word in zip(word_indices, words):
        matches = [s for s in segments if word["start"] >= s["sourceStartSeconds"] - 1e-8
                   and word["end"] <= s["sourceEndSeconds"] + 1e-8]
        if len(matches) != 1:
            raise word_cut_error(request, index, word, fps_ratio,
                settings.get("selection", {}).get("ranges", [request["clip"]] if request.get("clip") else []),
                [(s["sourceStartSeconds"], s["sourceEndSeconds"]) for s in segments])
        s = matches[0]
        shift = s["sourceStartSeconds"] - s["outputStartSeconds"]
        mapped_words.append({**word, **{key: word[key] - shift if speed == 1 else (word[key] - s["sourceStartSeconds"]) / speed + s["outputStartSeconds"] for key in ("start", "end")}})
    by_index = dict(zip(word_indices, mapped_words))
    mapped_segments, offset = [], 0
    for transcript in transcripts:
        for segment in transcript.get("segments", [{"words": transcript["words"]}]):
            retained = [by_index[i] for i in range(offset, offset + len(segment["words"])) if i in by_index]
            offset += len(segment["words"])
            if retained:
                copied = {**segment, "words": retained}
                if "text" in copied:
                    copied["text"] = "".join(w["word"] for w in retained)
                if "start" in copied:
                    copied["start"] = retained[0]["start"]
                if "end" in copied:
                    copied["end"] = retained[-1]["end"]
                mapped_segments.append(copied)
    if dialogue is not None:
        mapped_segments = dialogue_segments(dialogue, word_indices, mapped_words)
    source_wav = scratch / "source-audio.wav"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source), "-map", "0:a:0",
         "-t", str(duration + .05), "-vn", "-c:a", "pcm_s16le", str(source_wav)], "native-audio")
    pcm, audio_rate, audio_channels = read_pcm(source_wav, declared_rate, declared_channels)
    if audio_channels != declared_channels or audio_rate != declared_rate:
        raise ValueError("EDIT_AUDIO_FORMAT_LIMIT")
    sample_ranges, sample_boundaries, source_tail_padding = complete_native_audio_tail(
        pcm, audio_rate, audio_channels, segments, fps_ratio, count, audio_duration, len(analysis), speed=speed)
    if source_tail_padding is not None:
        source_tail_padding["sourceSha256"] = request["source"]["sha256"]
        source_tail_padding["originalWavSha256"] = sha(source_wav)
        completed_wav = scratch / "source-audio-completed.wav"
        save_pcm(completed_wav, pcm, audio_rate, audio_channels, source_tail_padding["paddedSamplesPerChannel"])
        source_wav = completed_wav
        pcm, _, _ = read_pcm(source_wav, audio_rate, audio_channels)
        source_tail_padding["completedWavSha256"] = sha(source_wav)
    if any(not 0 <= a < b <= len(pcm) // audio_channels for a, b in sample_ranges):
        raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: native source samples unavailable")
    selected_count = sum(b - a for a, b in sample_ranges) * audio_channels
    sample_selections = selection_sample_ranges(settings.get("selection"), sample_ranges, audio_rate)
    if sample_selections is not None:
        for item, selected_samples in zip(sample_boundaries, sample_selections):
            item["selectionRanges"] = selected_samples
    selected_pcm = selected_pcm_samples(pcm, sample_ranges, audio_channels, sample_selections)
    output_count = segments[-1]["outputEndFrame"]
    output_duration = output_count / output_fps
    encoding_settings = {k: v for k, v in output_encoding.items() if k != "maxFileBytes"}
    file_budget = None
    if "maxFileBytes" in output_encoding:
        maximum = output_encoding["maxFileBytes"]
        # Reserve MP4 overhead and 10 percent headroom; verify actual bytes after the one final encode.
        video_bps = min(200000000, math.floor((maximum - 16384) * 8 * .9 / output_duration - audio_bps))
        if video_bps < 100000:
            raise ValueError("EDIT_FILE_SIZE_BUDGET_TOO_SMALL")
        encoding_settings["videoBitrateBps"] = video_bps
        file_budget = {"policy": "MAX_BYTES_SINGLE_FINAL_ENCODE", "maxFileBytes": maximum,
                       "durationSeconds": output_duration, "containerReserveBytes": 16384,
                       "headroomFraction": .1, "audioBitrateBps": audio_bps, "videoBitrateBps": video_bps}
    if abs(selected_count / audio_channels / audio_rate - output_count / fps) > .02:
        raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH")
    time_stretch = None
    # PCM16 is only the clipping/VAD analysis. Decode final audio directly from
    # the pinned source media to avoid quantizing its native samples.
    if source_pcm:
        source_wav = source
        if source_tail_padding is not None:
            expected_sha = request["snapshot"]["ingest"]["normalization"]["receipt"]["audioEvidence"]["workingPcmSha256"]
            source_wav = complete_source_pcm_tail(ffmpeg, source, audio_rate, audio_channels, output_audio_codec,
                source_tail_padding, scratch, run, expected_sha)
    elif source_tail_padding is not None:
        # The ingest digest covers native PCM, not the PCM16 analysis WAV.
        # Measure that same format before binding its digest to the tail proof.
        native_codec = source_pcm_codec(audio_stream)
        native = NativePCMStream(audio_rate, audio_channels, codec=native_codec)
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-i", str(source),
             "-map", "0:a:0", "-vn", "-c:a", native_codec, "-f", "wav", "-"],
            "native-source-pcm", stream_stdout=native.feed)
        native.finish()
        expected_sha = request["snapshot"]["ingest"]["normalization"]["receipt"]["audioEvidence"]["workingPcmSha256"]
        if (native.count != source_tail_padding["originalSamplesPerChannel"] * audio_channels * PCM_FORMATS[native_codec][0]
                or native.sha.hexdigest() != expected_sha):
            raise ValueError("EDIT_SAMPLE_MAPPING_MISMATCH: native PCM tail source changed")
        source_tail_padding["originalNativePcmSha256"] = native.sha.hexdigest()
    if speed != 1:
        source_wav, selected_pcm, time_stretch = stretch_audio(ffmpeg, source_wav, sample_ranges,
            audio_rate, audio_channels, speed, round(Fraction(output_count * audio_rate, 1) / output_fps_ratio), scratch, run,
            codec=output_audio_codec if source_pcm else "pcm_s16le", source_media=source_pcm, selections=sample_selections)
    sound = settings["audio"]
    original_gain = sound["originalVolume"] if sound["originalEnabled"] else 0
    music, music_ref, music_gain = array("h"), None, 0
    if sound["music"]["mode"] == "selected":
        music_ref = sound["music"]["resource"]
        music_path = checked(music_ref)
        music_wav = scratch / "selected-music.wav"
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(music_path), "-t", str(output_duration),
             "-vn", "-ac", str(audio_channels), "-ar", str(audio_rate), "-c:a", "pcm_s16le", str(music_wav)], "selected-music")
        music, _, _ = read_pcm(music_wav, audio_rate, audio_channels)
        music_gain = sound["music"]["volume"]
        if source_pcm:
            music_wav = scratch / "selected-music-native.wav"
            run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(music_path), "-t", str(output_duration),
                 "-map", "0:a:0", "-vn", "-ac", str(audio_channels), "-ar", str(audio_rate), "-c:a", output_audio_codec, str(music_wav)], "selected-music-native")
    color = settings["color"]
    indices = [i for s in segments for i in range(s["sourceStartFrame"], s["sourceEndFrame"])]
    factors = {k: 1 for k in ("brightness", "contrast", "saturation")}
    luminance = None
    pivot = None
    if color["mode"] != "original":
        # Reached only when the owner has enabled colour for this runtime.
        refuse_unsupported_color(settings, runtime)
        if color["mode"] == "custom":
            factors = {k: color[k] for k in factors}
        mid = folder / "color-reference.png"
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source),
             "-map", source_map, "-vf", f"select=eq(n\\,{indices[len(indices)//2]})",
             "-frames:v", "1", "-an", "-c:v", "png", "-pix_fmt", "rgb24", str(mid)], "color-reference")
        with Image.open(mid) as image:
            if color["mode"] == "auto":
                luminance = ImageStat.Stat(image.convert("L")).mean[0]
                factors["brightness"] = max(.9, min(1.1, 110 / max(1, luminance)))
            pivot = contrast_pivot(image, factors["brightness"])
    apply_color = any(v != 1 for v in factors.values())
    if apply_color and runtime["ffmpeg"]["sha256"] not in VERIFIED_COLOR_RUNTIME_SHAS:
        raise ValueError("EDIT_COLOR_MAPPING_NOT_VERIFIED")
    color_graph = (color_filters(factors, filters, pivot, input_color, (source_width, source_height), bit_depth=output_depth)
                   if apply_color else "null")
    visual_graph = color_graph + crop_filter + canvas_filter
    clipped = sum(not -32768 <= round(value * original_gain +
                  (music[i] if i < len(music) else 0) * music_gain) <= 32767
                  for i, value in enumerate(selected_pcm)) if original_gain > 1 or music_gain else 0
    video_graph, audio_graph = [], []
    for i, segment in enumerate(segments):
        start, end = segment["sourceStartFrame"], segment["sourceEndFrame"]
        a, b = sample_ranges[i]
        video_graph.append(f"[0:{video['index']}]trim=start_frame={start}:end_frame={end},setpts=PTS-STARTPTS[v{i}]")
        audio_graph.extend(selection_audio_graph("1:a:0", f"a{i}", a, b, sample_selections[i] if sample_selections is not None else None))
    video_graph.append(''.join(f"[v{i}]" for i in range(len(segments))) + f"concat=n={len(segments)}:v=1:a=0[vcut]")
    video_graph.append(f"[vcut]setpts={OUTPUT_FRAME_PTS.format(rate=output_fps_ratio)},{visual_graph}[visual]")
    audio_graph.append(''.join(f"[a{i}]" for i in range(len(segments))) + f"concat=n={len(segments)}:v=0:a=1[acut]")
    if speed != 1:
        audio_graph = ["[1:a:0]anull[acut]"]
    audio_graph.append(f"[acut]volume={original_gain}:precision=double[original]")
    if music_ref:
        audio_graph.append(f"[2:a:0]volume={music_gain}:precision=double[music]")
        audio_graph.append("[original][music]amix=inputs=2:normalize=0:duration=first:dropout_transition=0[mixed]")
    else:
        audio_graph.append("[original]anull[mixed]")
    inputs = ["-i", str(source), "-i", str(source_wav)]
    if music_ref:
        inputs.extend(["-i", str(music_wav)])
    normalization, loudness = loudness_pass(ffmpeg, inputs, audio_graph, "mixed", sound["loudness"], run, filters, probe_dir=folder, audio_spec=audio_spec)
    # Dynamic loudnorm can leave an EOF PTS gap without adding samples. Keep all
    # normalized samples and rebuild their continuous clock after the 48k resample.
    audio_graph.append("[mixed]" + normalization + f",aresample={output_audio_rate},asetpts=N/SR/TB[aout]")
    subtitle = None
    targets = [t for t in request["snapshot"]["targets"] if t["kind"] == "subtitle"]
    if len(targets) > 1:
        raise ValueError("SUBTITLE_SINGLE_FINAL_TARGET_REQUIRED")
    if targets:
        from render_settings import subtitle_style
        style = subtitle_style(request["snapshot"], targets[0], (width, height))
        binding = snapshot_binding(request["snapshot"], targets[0], style, request["snapshot"]["fonts"])
        binding.update(requestSha256=request["requestSha256"], mode=request["mode"])
        # Timing derivation only: the final transcript is pinned to decoded final
        # audio below, after the sole encode. No recognition result is invented.
        cue_plan = {"schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
                    "source": {"samples": round(output_duration * RATE), "sha256": sha(analysis_wav)},
                    "words": mapped_words, "segments": mapped_segments}
        cues, cue_warnings = timeline_cues([cue_plan], style, allow_empty=True,
                                                display_units=display_units, source_indices=word_indices, authored=bool(authored_cues),
                                                cue_edits=request["snapshot"].get("cueEdits"))
        if not style["enabled"]:
            cues = []
        subtitle_folder = folder / "subtitle-assets"
        subtitle_folder.mkdir()
        sequence = png_sequence(cues, width, height, subtitle_folder, style,
                                request["snapshot"]["fonts"], output_fps_ratio, output_duration,
                                time_base=video["time_base"], playback_speed=speed, display=display_units is not None)
        if cues:
            subtitle_index = 3 if music_ref else 2
            inputs.extend(sequence["inputs"])
            x, y = sequence["overlayBounds"][:2]
            overlay_format = ":format=yuv420p10" if output_depth == 10 else ""
            video_graph.append(f"[visual][{subtitle_index}:v]overlay={x}:{y}{overlay_format}:eof_action=pass:repeatlast=0:enable='gt(n,0)'[vout]")
        else:
            video_graph.append("[visual]null[vout]")
        subtitle = {"binding": binding, "sequence": sequence, "cues": cues,
                    "measurements": sequence["measurements"], "warnings": cue_warnings + sequence["warnings"],
                    "status": "PREPARED_FOR_SINGLE_FINAL_ENCODE"}
    else:
        video_graph.append("[visual]null[vout]")
    copy_plan = None
    if source_copy:
        copy_plan = source_copy_plan(request, settings, segments, count, fps_ratio, width, height, ffprobe, run)
        if source_tail_padding is not None:
            raise ValueError("SOURCE_COPY_AUDIO_TAIL_ADJUSTMENT_UNSUPPORTED")
        target_color = source_color(copy_plan["originalVideo"])
        range_policy = "ORIGINAL_PACKETS_PRESERVED"
        video_graph = []
        inputs.extend(["-ss", str(copy_plan["startSeconds"]), "-i", copy_plan["originalSource"]["path"]])
    filter_path = folder / "edit.filter"
    filter_path.write_text(';\n'.join(video_graph + audio_graph) + '\n', encoding="utf8")
    if source_copy:
        output = folder / "edited-final.mov"
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-filter_complex_threads", "1", *inputs,
             "-filter_complex_script", str(filter_path), "-map", "2:" + str(copy_plan["videoStreamIndex"]), "-map", "[aout]",
             "-c:v", "copy", *audio_encoding(audio_spec), "-t", str(output_duration), "-avoid_negative_ts", "disabled",
             "-movflags", "+faststart", str(output)], "final-copy")
        encoding = {"encoder": "copy", "attempts": [{"encoder": "copy", "status": "SUCCEEDED"}],
                    "finalEncodeCount": 0, "finalRemuxCount": 1, "outputPath": str(output),
                    "ingestEncodeCount": None, "ingestStatus": "SEPARATE_NOT_RECORDED",
                    "audio": "SOURCE_PCM", "filterComplexThreads": 1, "sourceCopy": copy_plan}
    else:
        encoding = final_encode(ffmpeg, inputs, filter_path, folder / ("edited-final.mov" if source_pcm else "edited-final.mp4"),
                                width, height, output_fps_ratio, target_color, run, encoding_settings,
                                frame_count=output_count if speed != 1 else None, audio_spec=audio_spec)
    edited = Path(encoding["outputPath"])
    if file_budget is not None:
        file_budget["actualFileBytes"] = edited.stat().st_size
        if file_budget["actualFileBytes"] > file_budget["maxFileBytes"]:
            raise ValueError("EDIT_FILE_SIZE_LIMIT_EXCEEDED")
        encoding["fileSizeBudget"] = file_budget


    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
         "-i", str(edited), "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"], "full-decode")
    final_info = copy_video_probe(ffprobe, edited, run, "output-probe") if source_copy else json.loads(run([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(edited)], "output-probe"))
    output_video = select_video_stream(final_info, "EDIT")
    if source_copy:
        source_copy_finish(copy_plan, output_video, edited, ffmpeg, ffprobe, run)
        output_codec = copy_plan["originalVideo"]["codec_name"]
        output_depth = 10 if "10" in copy_plan["originalVideo"]["pix_fmt"] else 8
    output_color = source_color(output_video)
    if output_color != target_color:
        raise ValueError("EDIT_OUTPUT_COLOR_MISMATCH")
    if (int(output_video.get("nb_frames", -1)) != output_count
            or Fraction(output_video["avg_frame_rate"]) != output_fps_ratio):
        raise ValueError("EDIT_OUTPUT_FRAME_COUNT_MISMATCH")
    if (output_video.get("width") != width or output_video.get("height") != height
            or output_video.get("sample_aspect_ratio") != (copy_plan["originalVideo"].get("sample_aspect_ratio") if source_copy else "1:1")):
        raise ValueError("EDIT_OUTPUT_PIXEL_ASPECT_MISMATCH")
    actual_duration = float(final_info["format"]["duration"])
    if not math.isfinite(actual_duration) or abs(actual_duration - output_duration) > .0201:
        raise ValueError("EDIT_OUTPUT_DURATION_MISMATCH")
    if settings["targetDuration"]["mode"] == "range":
        target = settings["targetDuration"]
        if not target["minSeconds"] - .00001 <= actual_duration <= target["maxSeconds"] + .00001:
            raise ValueError("EDIT_OUTPUT_OUTSIDE_REQUESTED_RANGE")
    output_audio = next(x for x in final_info["streams"] if x["codec_type"] == "audio")
    expected_profile = copy_plan["originalVideo"]["profile"] if source_copy else "High" if output_codec == "h264" else "Main 10" if output_depth == 10 else "Main"
    if (output_audio["codec_name"] != output_audio_codec or int(output_audio["sample_rate"]) != output_audio_rate
            or int(output_audio["channels"]) != audio_channels
            or output_video.get("codec_name") != output_codec or output_video.get("profile") != expected_profile
            or output_video.get("pix_fmt") != (copy_plan["originalVideo"]["pix_fmt"] if source_copy else "yuv420p10le" if output_depth == 10 else "yuv420p")):
        raise ValueError("EDIT_FINAL_CODEC_MISMATCH")
    if abs(float(output_audio["duration"]) - float(output_video["duration"])) > .0201:
        raise ValueError("EDIT_AUDIO_VIDEO_DURATION_MISMATCH")
    qc = technical_qc(ffmpeg, edited, run, filters, sound["loudness"], int(output_audio["channels"]), sample_rate=output_audio_rate)
    technical_qc_card = technical_qc_block(ffmpeg, edited, run, filters, sound["loudness"], actual_duration, sha(edited))
    if technical_qc_card["state"] != "MEASURED":
        qc["warnings"].append("TECHNICAL_QC_NOT_RUN")
    qc["technical"].update(runtime=runtime, normalization=loudness,
                           warnings=qc["warnings"],
                           fullDecode="PASS", frameCount=output_count, frameRate=str(output_fps_ratio),
                           videoProfile=output_video["profile"], audioCodec=output_audio["codec_name"],
                           audioSampleRate=int(output_audio["sample_rate"]),
                           avDurationDifferenceSeconds=abs(float(output_audio["duration"]) - float(output_video["duration"])))
    if output_encoding:
        qc["technical"].update(videoCodec=output_video["codec_name"], pixelFormat=output_video["pix_fmt"])
    output_wav = folder / "edited-analysis.wav"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(edited), "-map", "0:a:0",
         "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(output_wav)], "output-analysis-audio")
    after_pcm, _, _ = read_pcm(output_wav)
    if transcripts or request["mode"] == "preview":
        mapped = {"schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
                  "source": {"path": str(output_wav), "sha256": sha(output_wav), "samples": len(after_pcm)},
                  "timeline": {"coordinate_system": "SOURCE_WAV_ABSOLUTE_SECONDS", "start_sample": 0,
                               "end_sample": len(after_pcm), "sample_rate": RATE},
                  "words": mapped_words, "segments": mapped_segments,
                  "provenance": "AUTHORED_TIMED_SUBTITLES_NOT_ASR" if authored_cues else "LOCAL_EDIT_FROM_BOUND_TRANSCRIPT_NOT_NEW_ASR",
                  **({"authored_cues": authored_cues, "asr_run": False} if authored_cues else {}),
                  "asr_accuracy": "UNVERIFIED", "original_transcripts": content.get("transcripts"),
                  "text_revision": request.get("subtitleRevision"),
                  **({"dialogue_plan": request["snapshot"]["dialoguePlan"]} if dialogue is not None else {})}
        if any(is_synthetic_transcript(t) for t in transcripts):
            mapped.update(synthetic=True, asr_run=False)
        timeline_cues([mapped], allow_empty=True)
        mapped_path = folder / "mapped-transcript.json"
        write_json(mapped_path, mapped)
        content["transcripts"] = [{"path": str(mapped_path), "sha256": sha(mapped_path)}]
    content["wav"] = {"path": str(output_wav), "sha256": sha(output_wav)}
    subtitle_path = None
    if subtitle is not None:
        subtitle_path = folder / "final-subtitles.json"
        # A supplied SRT or a member's correction can also have authored timing.
        # Count only retained lines matching the original generation script and its timing.
        if subtitle["cues"] and authored_cues and request.get("lockedDialogue"):
            script = json.loads(checked(request["lockedDialogue"]).read_text(encoding="utf-8"))
            lines = {(line.get("expected_text"), line.get("start_ms"), line.get("end_ms")) for line in script["lines"]}
            matched = sum((authored_cues[i]["text"], round(authored_cues[i]["start"] * 1000),
                           round(authored_cues[i]["end"] * 1000)) in lines for i in set(word_indices))
            if matched:
                subtitle["scriptInferred"] = {"count": matched, "notice": f"含 {matched} 句按剧本推定字幕，未经听辨核验"}
        write_json(subtitle_path, {"schemaVersion": 1, "status": "SUBTITLE_DATA_NOT_QC",
            "binding": subtitle["binding"], "transcripts": content.get("transcripts", []),
            "wavSha256": sha(output_wav), "words": mapped_words, "videoSha256": sha(edited),
            "cues": [{**cue, "png": str(Path(cue["png"]).relative_to(folder))}
                     for cue in subtitle["cues"]],
            **({"scriptInferred": subtitle["scriptInferred"]} if "scriptInferred" in subtitle else {}),
            "subtitleSemantic": "UNVERIFIED", "readability": "UNVERIFIED"})
        subtitle.update(status="RENDERED_LOCAL", finalSubtitles={"path": str(subtitle_path),
                        "sha256": sha(subtitle_path)}, videoSha256=sha(edited))
    clean_cover = None
    if any(t["kind"] == "cover" for t in request["snapshot"]["targets"]):
        source_frame, output_frame = frame_selection["sourceFrame"], frame_selection["outputFrame"]
        clean_png = folder / "clean-cover-frame.png"
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source),
             "-map", source_map, "-vf", f"select=eq(n\\,{source_frame}),{visual_graph}",
             "-frames:v", "1", "-vsync", "0", "-an", "-c:v", "png", str(clean_png)], "clean-cover-frame")
        clean_cover = {"path": str(clean_png), "sha256": sha(clean_png), "sourceFrame": source_frame,
                       "outputFrame": output_frame, "colorFilter": visual_graph, "selection": frame_selection}
    pair = len(indices) // 2
    before_png, after_png = folder / "before.png", folder / "after.png"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(source),
         "-map", source_map, "-vf", f"select=eq(n\\,{indices[pair]})", "-frames:v", "1",
         "-vsync", "0", "-an", "-c:v", "png", str(before_png)], "before-preview")
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-ss", str(pair / output_fps), "-i", str(edited),
         "-map", "0:v:0", "-frames:v", "1", "-an", "-c:v", "png", str(after_png)], "after-preview")
    before_mp4, after_mp4 = folder / "before.mp4", folder / "after.mp4"
    clip_start, clip_end = (clip[0] / fps, clip[1] / fps) if clip else (0, duration)
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-ss", str(clip_start), "-i", str(source),
         "-t", str(clip_end - clip_start), "-map", source_map, "-map", "0:a:0", "-c:v", "libopenh264",
         "-profile:v", "high", "-pix_fmt", "yuv420p", "-b:v", "8M", "-c:a", "aac",
         *color_options(input_color),
         "-movflags", "+faststart", str(before_mp4)], "before-browser-preview")
    # Use the verified final probe, including source-copy HEVC; the formal file stays untouched.
    preview_video_encode = output_video["codec_name"] == "hevc"
    preview_audio_encode = output_audio["codec_name"] != "aac"
    run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n", "-i", str(edited),
         "-map", "0:v:0", "-map", "0:a:0",
         *(["-c:v", "libopenh264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-b:v", "8M",
            *color_options(output_color)] if preview_video_encode else ["-c:v", "copy"]),
         *(["-c:a", "aac", "-ar", "48000", "-b:a", "192k"] if preview_audio_encode else ["-c:a", "copy"]),
         "-movflags", "+faststart", str(after_mp4)], "after-browser-preview")
    for path in (before_mp4, after_mp4):
        run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
             "-i", str(path), "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"], path.stem + "-preview-full-decode")
    def artifact(path, kind, **extra):
        return {"kind": kind, "path": str(path.relative_to(root)), "sha256": sha(path),
                "bytes": path.stat().st_size, **extra}
    master_kind = "video"
    artifacts = [artifact(edited, master_kind, role="final-video", width=width, height=height,
                          parentSha256=request["source"]["sha256"], renderGraphVersion=1),
                 artifact(output_wav, "audio", role="edited-analysis"),
                 artifact(before_png, "preview", role="before-editing", width=source_width, height=source_height,
                          parentSha256=request["source"]["sha256"], startSeconds=indices[pair] / fps),
                 artifact(after_png, "preview", role="after-editing", width=width, height=height,
                          parentSha256=sha(edited), startSeconds=pair / output_fps),
                 artifact(before_mp4, "preview", role="before-editing-video", width=source_width, height=source_height,
                          parentSha256=request["source"]["sha256"], startSeconds=clip_start, endSeconds=clip_end),
                 artifact(after_mp4, "preview", role="after-editing-video", width=width, height=height,
                          parentSha256=sha(edited))]
    if transcripts or request["mode"] == "preview":
        artifacts.append(artifact(mapped_path, "transcript", role="mapped-transcript"))
    if subtitle_path is not None:
        artifacts.append(artifact(subtitle_path, "transcript", role="final-subtitle"))
    if clean_cover is not None:
        with Image.open(clean_cover["path"]) as image:
            image.load()
            if image.format != "PNG":
                raise ValueError("PREVIEW_DECODE_FAILED")
            cover_width, cover_height = image.size
        artifacts.append(artifact(Path(clean_cover["path"]), "preview", role="clean-cover-frame",
                                  width=cover_width, height=cover_height,
                                  parentSha256=request["source"]["sha256"]))
    # ROOT assigns the paired v1 technical validator extension to T3. This new
    # document is gated on that consumer; the saved six-key validator rejects it.
    qc_path = folder / "content-qc.json"
    write_json(qc_path, {"schema_version": "baishang-video-content-qc.v1",
        "status": "NEEDS_REVIEW", "video_sha256": sha(edited),
        "subtitle": {"path": str(subtitle_path), "sha256": sha(subtitle_path)} if subtitle_path else None,
        "technical_status": "FAIL" if any(w in qc["warnings"] for w in
                            ("LOUDNESS_TARGET_MISSED", "CLIPPED_PCM_SAMPLES")) else "PASS",
        "subtitle_sync_status": "NOT_VERIFIED" if subtitle_path else "NOT_APPLICABLE",
        "technical": qc["technical"]})
    artifacts.append(artifact(qc_path, "receipt", role="content-qc"))
    selected_analysis = analysis[round(clip[0] / fps * RATE):round(clip[1] / fps * RATE)] if clip else analysis
    pause_detection = noise_threshold(selected_analysis)
    pause_detection["sourceSampleRange"] = [round(clip[0] / fps * RATE), round(clip[1] / fps * RATE)] if clip else [0, len(analysis)]
    encoding.update(previewVideoEncodeCount=1 + int(preview_video_encode), previewAudioEncodeCount=1 + int(preview_audio_encode),
                    previewRemuxCount=int(not preview_video_encode and not preview_audio_encode), measurementPassCount=int(sound["loudness"]["enabled"])
                    + int("dynamicCalibration" in loudness)
                    + int("codecPeakCalibration" in loudness)
                    + int("applyMeasurement" in loudness.get("codecPeakCalibration", {})),
                    loudnessProbeEncodeCount=int("codecPeakCalibration" in loudness))
    single_final = {"schemaVersion": 1, "source": request["source"],
                    "video": artifacts[0], "graph": {"path": str(filter_path), "sha256": sha(filter_path)},
                    "targets": [t for t in request["snapshot"]["targets"] if t["kind"] in ("editing", "subtitle")],
                    "subtitle": subtitle["finalSubtitles"] if subtitle is not None else None,
                    "requestSha256": request["requestSha256"]}
    receipt = {"schemaVersion": 1, "settings": settings, "source": request["source"], "runtime": runtime,
               "disk": disk, "pauseDetection": pause_detection, "autoEditor": auto_editor, "encoding": encoding, "singleFinal": single_final,
               "integratedSubtitle": subtitle, "qc": qc, "cleanCoverFrame": clean_cover,
               **({"coverVisualFilter": visual_graph} if clean_cover is None else {}),
               "technicalQc": {k: v for k, v in technical_qc_card.items() if not k.startswith("_")},
               "technicalQcNotRunReason": technical_qc_card.get("_reason"),
               "reeditSource": {"original": request["source"], "segments": segments,
                                "originalContent": request["content"], "settings": settings,
                                "cleanEditedMaster": "NOT_CREATED_SOURCE_COPY" if source_copy else "NOT_CREATED_SINGLE_ENCODE", "burnedFinalNotRevisionSource": True},
               "sourceGeometry": source_geometry,
               "clip": {"requested": request.get("clip"), "actualStartSeconds": clip[0] / fps if clip else 0,
                        "actualEndSeconds": clip[1] / fps if clip else duration},
               "before": {"durationSeconds": (clip[1] - clip[0]) / fps if clip else duration, "audioSamples": len(selected_analysis),
                          "waveform": waveform(selected_analysis, RATE, 1)},
               "after": {"durationSeconds": actual_duration, "audioSamples": len(after_pcm),
                         "waveform": waveform(after_pcm, RATE, 1)},
               "pauseReducedSeconds": sum(b - a for a, b in cuts) / fps,
               "cuts": [{"sourceStartSeconds": a / fps, "sourceEndSeconds": b / fps} for a, b in cuts],
               "segments": segments, "subtitleMap": {"before": original_words, "after": mapped_words,
                           "wordIndices": word_indices,
                           "originalTranscripts": request["content"].get("transcripts", []),
                           "derivedTranscripts": content.get("transcripts", [])},
               "color": {"mode": color["mode"], "measuredLuminance": luminance, **factors, "applied": apply_color,
                         "input": input_color, "output": output_color,
                         **({"rangePolicy": range_policy, "inputPixelFormat": video["pix_fmt"]} if output_encoding else {}),
                         "conversion": "NONE" if color["mode"] == "original" else "LGPL_RGB_LEVELS_CHANNELMIXER_PILLOW_ORDER",
                         "contrastPivot": pivot,
                         "matrix": color_matrix(input_color, source_width, source_height) if color["mode"] != "original" else None},
               "audio": {"originalGain": original_gain, "music": music_ref, "musicGain": music_gain,
                         "clippedSamples": clipped, "channels": audio_channels, "sampleRate": audio_rate,
                         "encoding": "SOURCE_PCM" if source_pcm else "AAC_48000_192K", "loudness": loudness, "sampleCutRounding": "nearest native sample ties to even",
                         "sampleMapping": sample_boundaries,
                         "outputSampleClock": {"policy": "POST_NORMALIZATION_SAMPLE_COUNT",
                                               "sampleRate": output_audio_rate, "originSamples": 0},
                         "sampleAdjustment": "SOURCE_EOF_SILENCE" if source_tail_padding else "NONE",
                         "sourceTailPadding": source_tail_padding,
                         **({"timeStretch": time_stretch} if time_stretch else {})},
               "comparison": {"sourceFrame": indices[pair], "outputFrame": pair, "frameRate": str(fps_ratio)},
               "warnings": ["ASR_ACCURACY_UNVERIFIED", *qc["warnings"],
                            *(["PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED"] if source_pcm else []),
                            *(["SYNTHETIC_PREVIEW_NOT_ASR"] if synthetic_preview else [])],
               "artifacts": artifacts}
    receipt_path = folder / "editing-receipt.json"
    write_json(receipt_path, receipt)
    artifacts.append(artifact(receipt_path, "receipt", role="editing"))
    for inputs in (request["content"], request.get("pauseAsr", {})):
        for ref in inputs.get("transcripts", []):
            checked(ref)
        if inputs.get("wav"):
            checked(inputs["wav"])
    if music_ref:
        checked(music_ref)
    checked(request["source"])
    return edited, content, receipt, artifacts
