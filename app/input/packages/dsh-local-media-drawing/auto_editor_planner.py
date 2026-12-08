"""Worker-side candidate planner; the existing Host owns task and output effects.

Call only after the existing renderer has matched the bound ASR WAV PCM to the
selected video's analysis PCM. The result is a proposal for the existing keep
selection consumer. It does not replace a draft, render, or publish a video.
"""
import json
from fractions import Fraction
from render_settings import checked
from word_safe_auto_editor import protect_timeline

# Updated by the ordinary signed-tool rebinder; the manifest must agree.
_AUTO_EDITOR_RUNTIME = {"sha256": "21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99", "bytes": 27241808}


def plan_auto_editor(source, auto_editor, words, *, fps, frame_count,
                     words_source_identity, run, subtitle_words=(), analysis_samples=None):
    """Use render_settings.command so cancellation, budget and logs stay shared."""
    source_path = checked(source)
    executable = checked(auto_editor)
    identity = {"path": str(source_path), "sha256": source["sha256"],
                "bytes": source_path.stat().st_size}
    arguments = {"fps": fps, "frame_count": frame_count,
                 "source_identity": identity,
                 "words_source_identity": words_source_identity}
    # Validate the independent source/word binding and all words before spawn.
    protect_timeline({"version": "1", "source": identity["path"],
                      "timebase": str(fps), "chunks": [[0, frame_count, 1]]},
                     words, **arguments)
    if subtitle_words:
        # Both timelines have already been validated separately. Only their union
        # is a cutting guard; subtitle wording and timing remain in the render input.
        protected = []
        for word in sorted([*words, *subtitle_words], key=lambda item: item["start"]):
            if protected and word["start"] <= protected[-1]["end"]:
                protected[-1]["end"] = max(protected[-1]["end"], word["end"])
            else:
                protected.append(dict(word))
        words = protected
    # v1 '-' is the upstream stdout path: no candidate file can overwrite an
    # existing task artifact, and no separate subprocess implementation is used.
    raw = run([str(executable), str(source_path),
               "--frame-rate", str(Fraction(fps)), "--edit", "audio:threshold=-35dB,stream=all", "--margin", "0.2s",
               "--smooth", "0.3s,0.2s", "--export", "v1", "--output", "-",
               "--no-cache", "--progress", "none"], "auto-editor-plan")
    checked(source)
    checked(auto_editor)
    if not isinstance(raw, (str, bytes)) or len(raw) > 16 * 1024 * 1024:
        raise ValueError("AUTO_EDITOR_PLAN_INVALID")
    try:
        timeline = json.loads(raw)
    except (ValueError, UnicodeError):
        raise ValueError("AUTO_EDITOR_PLAN_INVALID") from None
    # Auto-Editor rounds the audio extent up to frames. A sub-frame AAC tail can
    # therefore propose one frame beyond the independently decoded video EOF.
    # Clip only that proved terminal rounding; the strict timeline validator below
    # still rejects every internal gap/overlap, unsupported speed and larger extent.
    boundary = None
    chunks = timeline.get("chunks") if isinstance(timeline, dict) else None
    if (isinstance(chunks, list) and chunks and isinstance(chunks[-1], list)
            and len(chunks[-1]) == 3 and type(chunks[-1][1]) is int
            and chunks[-1][1] == frame_count + 1 and type(analysis_samples) is int
            and analysis_samples > 0):
        audio_extent = Fraction(analysis_samples, 16000)
        video_extent = Fraction(frame_count, 1) / Fraction(fps)
        audio_frames = audio_extent * Fraction(fps)
        rounded = -(-audio_frames.numerator // audio_frames.denominator)
        if (0 < audio_extent - video_extent <= Fraction(201, 10000)
                and rounded == frame_count + 1):
            boundary = {"policy": "CLIP_AUDIO_ROUNDING_TO_VIDEO_EOF_V1",
                        "originalEndFrame": chunks[-1][1], "videoEndFrame": frame_count,
                        "analysisSamples": analysis_samples, "analysisSampleRate": 16000}
            final = chunks[-1]
            # A separate audio-only tail contains no source video frame at all.
            # Preserve malformed starts/speeds for strict rejection below.
            retained = ([] if type(final[0]) is int and final[0] == frame_count
                        and type(final[2]) in (int, float) and final[2] in (1, 99999)
                        else [[final[0], frame_count, final[2]]])
            timeline = {**timeline, "chunks": [*chunks[:-1], *retained]}
    result = protect_timeline(timeline, words, **arguments)
    if boundary is not None:
        result["terminalBoundary"] = boundary
    return result


def resolve_auto_editor():
    """Only the exact pinned runtime; no PATH, shell or fallback download."""
    from pathlib import Path
    import re, stat
    root = Path(__file__).resolve().parent.parent / "dsh-auto-editor-runtime-darwin-arm64"
    path = root / "bin/auto-editor"
    try:
        manifest = json.loads((root / "runtime-manifest.json").read_text())
        binary = manifest["binary"]
        if (manifest["schema"] != "huizuo-auto-editor-runtime-candidate.v1"
                or manifest["architecture"] != "arm64" or binary["path"] != "bin/auto-editor"
                or {k: binary.get(k) for k in ("sha256", "bytes")} != _AUTO_EDITOR_RUNTIME
                or type(binary["bytes"]) is not int or binary["bytes"] <= 0
                or not isinstance(binary["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", binary["sha256"])):
            raise ValueError("AUTO_EDITOR_RUNTIME_UNAVAILABLE")
        ref = {"path": str(path), "sha256": binary["sha256"], "bytes": binary["bytes"]}
        info = path.lstat()
        if (path.resolve() != path or info.st_nlink != 1 or
                not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o755 or
                info.st_size != ref["bytes"]):
            raise ValueError("AUTO_EDITOR_RUNTIME_UNAVAILABLE")
        checked(ref)
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError("AUTO_EDITOR_RUNTIME_UNAVAILABLE") from None
    return ref
