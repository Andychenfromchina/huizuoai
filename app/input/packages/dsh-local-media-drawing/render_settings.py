"""One formal rendering worker for previews and task artifacts."""
import argparse
import hashlib
import json
import math
import os
import re
import runpy
import stat
import subprocess
import sys
import tempfile
import time
import wave
from fractions import Fraction
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from PIL import Image
import render_subtitle_png
from render_ingest import POLICY
from media_resource_paths import COVER_SCRIPT_PATH

ROOT = Path(__file__).resolve().parent
SUBTITLE_RATIOS = ("21:9", "16:9", "4:3", "1:1", "3:4", "9:16")

def fields(value, allowed, name):
    if not isinstance(value, dict):
        raise ValueError("INVALID_STYLE: " + name)
    unknown = set(value) - set(allowed)
    if unknown:
        raise ValueError("UNSUPPORTED_RENDER_FIELD: " + name + "." + sorted(unknown)[0])

def number(value, name, low, high, integer=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high or (integer and int(value) != value):
        raise ValueError("INVALID_STYLE: " + name)
    return value

def enum(value, choices, name):
    if value not in choices:
        raise ValueError("INVALID_STYLE: " + name)

def flag(value, name):
    if type(value) is not bool:
        raise ValueError("INVALID_STYLE: " + name)

def color(value):
    if not isinstance(value, str) or len(value) != 7 or value[0] != "#" or any(c not in "0123456789abcdefABCDEF" for c in value[1:]):
        raise ValueError("INVALID_STYLE: color")

def canvas(value):
    fields(value, ("width", "height"), "canvas")
    number(value["width"], "width", 160, 4096, True)
    number(value["height"], "height", 120, 4096, True)
    if value["width"] * value["height"] > 16777216:
        raise ValueError("INVALID_STYLE: canvas pixels")

def text_style(value, fonts, max_lines, require_font=True):
    if not isinstance(value["fontId"], str) or not value["fontId"].strip():
        raise ValueError("INVALID_STYLE: fontId")
    if require_font and value["fontId"] not in fonts:
        raise ValueError("FONT_UNAVAILABLE: unbound fontId")
    number(value["fontSizePx"], "fontSizePx", 1, 4096)
    color(value["color"])
    stroke = value["stroke"]
    fields(stroke, ("enabled", "color", "widthPx"), "stroke")
    flag(stroke["enabled"], "stroke.enabled")
    color(stroke["color"])
    number(stroke["widthPx"], "stroke.widthPx", 0, 128)
    enum(value["align"], ("left", "center", "right"), "align")
    for axis in ("x", "y"):
        number(value[axis], axis, 0, 1)
    number(value["maxLines"], "maxLines", 1, max_lines, True)
    number(value["lineSpacingPx"], "lineSpacingPx", 0, 1024)

def subtitle_style(snapshot, target, dimensions=None):
    if (not isinstance(target, dict) or target.get("kind") != "subtitle"
            or set(target) - {"kind", "ratio"}):
        raise ValueError("INVALID_TARGET")
    ratio = target.get("ratio", "9:16")
    if ratio not in SUBTITLE_RATIOS:
        raise ValueError("INVALID_TARGET")
    styles = snapshot["styles"]
    if ratio == "9:16":
        style = styles.get("subtitle")
    else:
        ratios = styles.get("subtitleRatios", {})
        style = ratios.get(ratio) if isinstance(ratios, dict) else None
    if not isinstance(style, dict):
        raise ValueError("SUBTITLE_STYLE_REQUIRED: " + ratio)
    # Legacy snapshots keep their original canvas behavior; explicit targets bind it.
    if dimensions is not None and "ratio" in target:
        width, height = dimensions
        ratio_width, ratio_height = map(int, ratio.split(":"))
        if width * ratio_height != height * ratio_width:
            raise ValueError("SUBTITLE_RATIO_DIMENSIONS_MISMATCH")
    return style

def validate_styles(snapshot):
    fonts = {}
    for ref in snapshot["fonts"]:
        if not isinstance(ref["fontId"], str) or ref["fontId"] in fonts:
            raise ValueError("INVALID_FONT_PINS")
        fonts[ref["fontId"]] = ref
    subtitle_count = 0
    for target in snapshot["targets"]:
        if target["kind"] == "editing":
            fields(target, ("kind",), "target")
            continue
        if target["kind"] == "subtitle":
            subtitle_count += 1
            if subtitle_count > 1:
                raise ValueError("MULTIPLE_SUBTITLE_TARGETS")
            style = subtitle_style(snapshot, target)
            fields(style, ("enabled", "referenceCanvas", "fontId", "fontSizePx", "color", "stroke",
                   "x", "y", "align", "maxLines", "maxCharsPerLine", "lineSpacingPx", "safeLeft",
                   "safeRight", "overflow"), "subtitle")
            canvas(style["referenceCanvas"])
            flag(style["enabled"], "enabled")
            text_style(style, fonts, 8, require_font=style["enabled"])
            number(style["maxCharsPerLine"], "maxCharsPerLine", 1, 120, True)
            for name in ("safeLeft", "safeRight"):
                number(style[name], name, 0, 1)
            if style["safeLeft"] + style["safeRight"] >= 1:
                raise ValueError("INVALID_STYLE: safe margins")
        else:
            if target.get("kind") != "cover":
                raise ValueError("INVALID_TARGET")
            fields(target, ("kind", "platform", "orientation"), "target")
            style = snapshot["styles"]["covers"][target["platform"]][target["orientation"]]
            fields(style, ("canvas", "background", "title", "subtitle", "titleAnchor", "textMaxWidth",
                   "safeInset", "overflow"), "cover")
            canvas(style["canvas"])
            flag(style["subtitle"]["enabled"], "subtitle.enabled")
            for name in ("title", "subtitle"):
                fields(style[name], ("fontId", "sizeMode", "fontSizePx", "color", "stroke", "align",
                       "x", "y", "maxLines", "lineSpacingPx") +
                       (("enabled", "positionMode", "gapEm") if name == "subtitle" else ()), "cover." + name)
                text_style(style[name], fonts, 8, require_font=name == "title" or style["subtitle"]["enabled"])
                enum(style[name]["sizeMode"], ("classic-fit", "manual"), "sizeMode")
            enum(style["subtitle"]["positionMode"], ("after-title", "absolute"), "positionMode")
            number(style["subtitle"]["gapEm"], "gapEm", 0, 10)
            enum(style["titleAnchor"], ("classic-reference", "visible-center"), "titleAnchor")
            number(style["textMaxWidth"], "textMaxWidth", 0.01, 1)
            number(style["safeInset"], "safeInset", 0, 0.49)
            background = style["background"]
            fields(background, ("cropPolicy", "fit", "zoom", "focusX", "focusY", "autoBrightness",
                   "brightness", "gradient"), "background")
            enum(background["cropPolicy"], ("classic", "full-source"), "cropPolicy")
            enum(background["fit"], ("cover", "contain"), "fit")
            number(background["zoom"], "zoom", 0.01, 8)
            for name in ("focusX", "focusY"):
                number(background[name], name, 0, 1)
            flag(background["autoBrightness"], "autoBrightness")
            number(background["brightness"], "brightness", 0, 4)
            gradient = background["gradient"]
            fields(gradient, ("enabled", "start", "strength"), "gradient")
            flag(gradient["enabled"], "gradient.enabled")
            number(gradient["start"], "gradient.start", 0, 1)
            number(gradient["strength"], "gradient.strength", 0, 255)
        enum(style["overflow"], ("warn", "wrap", "fit-font"), "overflow")
    return fonts

def sha(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def checked(ref):
    p = Path(ref["path"])
    if not p.is_absolute() or p.is_symlink() or not p.is_file() or sha(p) != ref["sha256"]:
        raise ValueError("RESOURCE_CHANGED")
    return p

def write_json(path, value):
    with Path(path).open("x") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

def publication_copy_artifacts(root, copies, wechat_title_draft=False):
    fields(copies, ("douyin", "wechat_channels", "kuaishou"), "platformCopy")
    if not copies:
        raise ValueError("PLATFORM_COPY_INVALID")
    artifacts = []
    for platform, copy in copies.items():
        fields(copy, ("title", "description", "lead") if platform == "douyin" else ("title", "description"), "platformCopy." + platform)
        for key in ("title", "description", *(("lead",) if "lead" in copy else ())):
            text = copy.get(key)
            deferred_title = wechat_title_draft and platform == "wechat_channels" and key == "title"
            if not isinstance(text, str) or (not text.strip() and not deferred_title) or len(text) > (16000 if key == "description" else 4096) or re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text) or key != "description" and ("\n" in text or "\r" in text):
                raise ValueError("PLATFORM_COPY_INVALID")
        path = root / ("publish-copy-" + platform + ".json")
        write_json(path, copy)
        artifacts.append({"kind":"receipt", "role":"platform-copy", "platform":platform,
                          "path":path.name, "sha256":sha(path), "bytes":path.stat().st_size})
    return artifacts

def is_synthetic_transcript(transcript):
    return (transcript.get("synthetic") is True or transcript.get("provenance") in
            ("SYNTHETIC_PREVIEW_NOT_ASR", "SYNTHETIC_TRANSCRIPT_NOT_ASR"))

@contextmanager
def editing_scratch(root, commands):
    import writer_control
    manager = writer_control.scratch(root, commands) if writer_control.active() else _legacy_editing_scratch(root, commands)
    with manager as path:
        yield path

@contextmanager
def _legacy_editing_scratch(root, commands):
    """Remove only this invocation's four WAV intermediates, through held directory FDs."""
    tmp = root / "tmp"
    root_id = (root.stat().st_dev, root.stat().st_ino)
    if tmp.is_symlink() or not tmp.is_dir() or stat.S_IMODE(tmp.stat().st_mode) != 0o700:
        raise ValueError("EDIT_SCRATCH_INVALID")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    tmp_fd = os.open(str(tmp), flags)
    tmp_stat = os.fstat(tmp_fd)
    scratch = None
    try:
        scratch = Path(tempfile.mkdtemp(prefix="editing-", dir=str(tmp)))
        scratch_stat = scratch.lstat()
        yield scratch
    finally:
        primary = sys.exc_info()[1]
        facts = {"status": "NOT_PROVEN", "scratch": scratch.name if scratch else None}
        cleanup_error = None
        try:
            facts["writers"] = [{"pid": c.get("process", {}).get("pid"),
                                "state": c.get("process", {}).get("writerState", "UNKNOWN")} for c in commands]
            if any(w["state"] not in ("REAPED", "NOT_SPAWNED") for w in facts["writers"]):
                facts["status"] = "UNKNOWN"
                raise ValueError("EDIT_SCRATCH_WRITERS_NOT_DRAINED")
            if (root.is_symlink() or (root.stat().st_dev, root.stat().st_ino) != root_id
                    or tmp.is_symlink() or (tmp.stat().st_dev, tmp.stat().st_ino) != (tmp_stat.st_dev, tmp_stat.st_ino)):
                raise ValueError("EDIT_SCRATCH_IDENTITY_CHANGED")
            if scratch is not None:
                scratch_fd = os.open(scratch.name, flags, dir_fd=tmp_fd)
                try:
                    current = os.fstat(scratch_fd)
                    if (current.st_dev, current.st_ino) != (scratch_stat.st_dev, scratch_stat.st_ino):
                        raise ValueError("EDIT_SCRATCH_IDENTITY_CHANGED")
                    names = os.listdir(scratch_fd)
                    allowed = {"source-analysis.wav", "source-audio.wav", "source-audio-completed.wav", "selected-music.wav"}
                    if set(names) - allowed:
                        raise ValueError("EDIT_SCRATCH_UNKNOWN_ENTRY")
                    sizes = {}
                    for name in names:
                        entry = os.stat(name, dir_fd=scratch_fd, follow_symlinks=False)
                        if not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1:
                            raise ValueError("EDIT_SCRATCH_UNKNOWN_ENTRY")
                        sizes[name] = entry.st_size
                    for name in names:
                        os.unlink(name, dir_fd=scratch_fd)
                    current = os.stat(scratch.name, dir_fd=tmp_fd, follow_symlinks=False)
                    if (current.st_dev, current.st_ino) != (scratch_stat.st_dev, scratch_stat.st_ino):
                        raise ValueError("EDIT_SCRATCH_IDENTITY_CHANGED")
                    os.rmdir(scratch.name, dir_fd=tmp_fd)
                    facts.update(status="CLEANED", removedFiles=sizes, removedBytes=sum(sizes.values()))
                finally:
                    os.close(scratch_fd)
        except (OSError, ValueError) as error:
            cleanup_error = error
            facts["error"] = str(error)
        finally:
            os.close(tmp_fd)
        if primary is not None:
            primary.cleanup = facts
        try:
            if not root.is_symlink() and (root.stat().st_dev, root.stat().st_ino) == root_id:
                write_json(root / "editing-cleanup.json", facts)
        except (OSError, ValueError) as error:
            cleanup_error = cleanup_error or error
            facts["receiptError"] = str(error)
        if cleanup_error is not None and primary is None:
            error = ValueError("EDIT_SCRATCH_CLEANUP_FAILED: " + str(cleanup_error))
            error.stage, error.cleanup = "editing-cleanup", facts
            raise error from cleanup_error

def validate_request(request):
    fields(request, ("schemaVersion", "mode", "snapshot", "source", "content", "outputRoot", "runtime",
                    "editing", "clip", "subtitleRevision", "subtitleDisplay", "lockedDialogue", "pauseAsr", "requestSha256", "execution",
                    "coverSource", "reusedCovers"), "request")
    if request.get("schemaVersion") != 1 or request.get("mode") not in ("preview", "final"):
        raise ValueError("INVALID_RENDER_REQUEST")
    snapshot = request.get("snapshot")
    if not isinstance(snapshot, dict):
        raise ValueError("FORMAL_SNAPSHOT_REQUIRED")
    if request["mode"] == "final":
        for key in ("id", "ownerKey", "sessionId", "taskId", "workId", "operationId", "reservationId"):
            if not isinstance(snapshot.get(key), str) or not snapshot[key].strip():
                raise ValueError("FORMAL_SNAPSHOT_REQUIRED: " + key)
        if type(snapshot.get("version")) is not int or snapshot["version"] < 1:
            raise ValueError("FORMAL_SNAPSHOT_REQUIRED: version")
        for key in ("sha256", "defaultsRevision"):
            if not isinstance(snapshot.get(key), str) or not re.fullmatch(r"[a-f0-9]{64}", snapshot[key]):
                raise ValueError("FORMAL_SNAPSHOT_REQUIRED: " + key)
    fields(request["content"], ("title", "subtitle", "subtitleText", "subtitleCues", "subtitleProvenance", "transcripts", "wav", "editedCover", "platformCopy", "wechatTitleDraft"), "content")
    if "pauseAsr" in request:
        recognition = request["pauseAsr"]
        fields(recognition, ("wav", "transcripts"), "pauseAsr")
        if (request["mode"] != "final" or not request["content"].get("subtitleCues")
                or (request.get("editing") or {}).get("pause") not in ("moderate", "tight")
                or not isinstance(recognition.get("wav"), dict)
                or not isinstance(recognition.get("transcripts"), list) or not recognition["transcripts"]):
            raise ValueError("AUTO_EDITOR_BOUND_ASR_REQUIRED")
    fields(request["source"], ("path", "sha256", "bytes", "kind", "frameSeconds"), "source")
    if request["source"].get("kind") not in ("video", "image"):
        raise ValueError("INVALID_SOURCE_KIND")
    # 部分封面复用必须能与剪辑/字幕联合修订共存：只有在没有剪辑与字幕工作时才算仅复制。
    copy_only = ("reusedCovers" in request and not request.get("editing")
                 and not request["content"].get("subtitleCues")
                 and not any(target.get("kind") in ("editing", "subtitle")
                             for target in request["snapshot"].get("targets", [])))
    if copy_only and (not isinstance(request["reusedCovers"], list) or not request["content"].get("platformCopy")
                      or any(t["kind"] != "cover" for t in snapshot["targets"]) or request.get("editing") or request.get("clip")):
        raise ValueError("COVER_VERSION_BINDING_INVALID")
    if not isinstance(snapshot.get("targets"), list) or not (0 if copy_only else 1) <= len(snapshot["targets"]) <= 32:
        raise ValueError("INVALID_TARGETS")
    if 'subtitleDisplay' in request and not any(t.get('kind') == 'subtitle' for t in snapshot['targets']):
        raise ValueError('SUBTITLE_DISPLAY_BINDING_INVALID')
    execution = request.get("execution")
    if execution is None:
        if (request.get("editing") is not None or request.get("clip") is not None
                or any(t.get("kind") in ("editing", "subtitle") for t in snapshot["targets"])):
            raise ValueError("RENDER_EXECUTION_REQUIRED")
    else:
        fields(execution, ("schemaVersion", "scratchRoot", "budgetMs", "remainingTimeoutMs", *(["progressTimeoutMs"] if "progressTimeoutMs" in execution else [])), "execution")
        if (type(execution.get("schemaVersion")) is not int or execution["schemaVersion"] != 1
                or execution.get("scratchRoot") != "tmp"
                or type(execution.get("budgetMs")) is not int or not 1 <= execution["budgetMs"] <= 2700000
                or type(execution.get("remainingTimeoutMs")) is not int
                or not 1 <= execution["remainingTimeoutMs"] <= execution["budgetMs"]
                or "progressTimeoutMs" in execution and (type(execution["progressTimeoutMs"]) is not int or not 1 <= execution["progressTimeoutMs"] <= min(300000, execution["budgetMs"]))):
            raise ValueError("RENDER_EXECUTION_INVALID")
    if request.get("clip") is not None:
        fields(request["clip"], ("startSeconds", "endSeconds"), "clip")
    # Release gate before any probe, scratch directory or media command.
    from render_editing import refuse_unsupported_color
    refuse_unsupported_color(request.get("editing"), request.get("runtime"))
    validate_styles({**snapshot, "targets": []} if copy_only else snapshot)
    # Reject missing cover intent before allocating scratch or executing media.
    # A selected frame proves only coordinates, never a person's identity/quality.
    if "editedCover" in request["content"]:
        from edited_cover import validate_edited_cover
        validate_edited_cover(request)
    if request["mode"] == "final" and "editedCover" not in request["content"] and "reusedCovers" not in request:
        covers = [t for t in snapshot["targets"] if t["kind"] == "cover"]
        if covers:
            title = request["content"].get("title")
            if not isinstance(title, str) or not title.strip() or title.strip() in ("视频", "新作品"):
                raise ValueError("COVER_TITLE_REQUIRED")
            subtitle = request["content"].get("subtitle")
            if any(snapshot["styles"]["covers"][t["platform"]][t["orientation"]]["subtitle"]["enabled"] for t in covers):
                if not isinstance(subtitle, str) or not subtitle.strip():
                    raise ValueError("COVER_SUBTITLE_REQUIRED")
            if request["source"]["kind"] == "video":
                if "frameSeconds" not in request["source"]:
                    raise ValueError("COVER_FRAME_REQUIRED")
                number(request["source"]["frameSeconds"], "frameSeconds", 0, 9007199254740991)
    return copy_only

def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--request", required=True)
    args = parser.parse_args()
    request_path = Path(args.request).resolve(strict=True)
    try:
        render(request_path)
    except Exception as error:
        # The adapter owns this exclusive request directory. Preserve the real
        # failure and completed-stage files; never rewrite a successful result.
        try:
            request_bytes = request_path.read_bytes()
            import writer_control
            writer_control.check_request(request_path, request_bytes, 'settings')
            request = json.loads(request_bytes)
            if isinstance(request, dict) and isinstance(request.get("outputRoot"), str) and Path(request["outputRoot"]).resolve(strict=True) == request_path.parent:
                code, _, _ = str(error).partition(":")
                snapshot = request.get("snapshot")
                snapshot = snapshot if isinstance(snapshot, dict) else {}
                write_json(request_path.parent / "render-failure.json", {
                    "status": "FAILED_NOT_ACCEPTED", "code": code if re.fullmatch(r"[A-Z][A-Z0-9_]+", code) else "RENDER_FAILED",
                    "message": str(error), "stage": getattr(error, "stage", "render"),
                    "execution": getattr(error, "execution", None), "cleanup": getattr(error, "cleanup", None),
                    "disk": getattr(error, "disk", None), "diagnosticErrors": getattr(error, "diagnosticErrors", []),
                    "details": getattr(error, "details", None) or (
                        {"stage": __import__("render_editing").timeout_stage_token(getattr(error, "stage", None)),
                         "workerStage": getattr(error, "stage", None)} if code == "RENDER_TIMEOUT" else None),
                    "snapshotId": snapshot.get("id"), "snapshotSha256": snapshot.get("sha256"),
                    "requestSha256": request.get("requestSha256"),
                    "requestFileSha256": hashlib.sha256(request_bytes).hexdigest()})
        except (OSError, ValueError, TypeError):
            pass  # A missing/unwritable diagnostic must not replace the original failure.
        raise

def edited_cover_seconds(request, editing):
    """Check the inner edit's source-to-output mapping before the outer duration gate."""
    from fractions import Fraction
    from render_editing import cover_frame_selection
    try:
        clean = editing["cleanCoverFrame"]
        selection = clean["selection"]
        technical = editing["qc"]["technical"]
        expected = cover_frame_selection(request["source"]["frameSeconds"], editing["segments"],
            float(Fraction(editing["comparison"]["frameRate"])), float(Fraction(technical["frameRate"])), technical["frameCount"])
        expected["sourceSha256"] = request["source"]["sha256"]
        if editing["source"] != request["source"] or selection != expected or any(clean[key] != expected[key] for key in ("sourceFrame", "outputFrame")):
            raise ValueError("COVER_FRAME_MAPPING_INVALID")
        return expected["outputSeconds"]
    except (KeyError, TypeError, ZeroDivisionError, OverflowError) as error:
        raise ValueError("COVER_FRAME_MAPPING_INVALID") from error


def render(request_path):
    request_bytes = request_path.read_bytes()
    import writer_control
    writer_control.check_request(request_path, request_bytes, 'settings')
    request = json.loads(request_bytes)
    root = Path(request["outputRoot"]).resolve(strict=True)
    if request_path.parent != root:
        raise ValueError("REQUEST_ROOT_MISMATCH")
    copy_only = validate_request(request)
    execution = request.get("execution")
    started = time.monotonic()
    budget = ({"budgetMs": execution["budgetMs"], "receivedRemainingTimeoutMs": execution["remainingTimeoutMs"],
               "started": started, "deadline": started + execution["remainingTimeoutMs"] / 1000}
              if execution is not None else None)
    budget = writer_control.clamp_budget(budget)
    if execution is not None and "progressTimeoutMs" in execution:
        budget.update(progressTimeoutMs=execution["progressTimeoutMs"],
                      progressDeadline=min(budget["deadline"], time.monotonic() + execution["progressTimeoutMs"] / 1000),
                      progressEvents=0, completedStages=0)
    snapshot = request["snapshot"]
    source = checked(request["source"])
    fonts = snapshot["fonts"]
    for ref in fonts:
        checked(ref)
    runtime = request["runtime"]
    commands, artifacts, measurements, warnings = [], [], [], []
    if "platformCopy" in request["content"]:
        artifacts.extend(publication_copy_artifacts(root, request["content"]["platformCopy"], request["content"].get("wechatTitleDraft") is True))
    def stage_receipt(target, stage_measurements=None):
        # Append-only completed-stage facts survive a later preview/extract failure.
        result = {"schemaVersion": 1, "status": "RENDERED_LOCAL", "mode": request["mode"],
            "snapshotId": snapshot["id"], "snapshotSha256": snapshot["sha256"],
            "requestSha256": request["requestSha256"], "requestFileSha256": hashlib.sha256(request_bytes).hexdigest(),
            "sourceSha256": request["source"]["sha256"], "target": target,
            "binding": {"snapshot": {key: snapshot[key] for key in
                ("id", "sha256", "version", "defaultsRevision", "ownerKey", "sessionId", "taskId", "workId",
                 "displayId", "operationId", "reservationId") if key in snapshot},
                "target": target, "requestSha256": request["requestSha256"], "mode": request["mode"]},
            "artifacts": list(artifacts), "measurements": {"targets": list(
                measurements if stage_measurements is None else stage_measurements)},
            "asrAccuracy": "UNVERIFIED", "warnings": list(warnings), "commands": list(commands)}
        write_json(root / ("render-stage-%02d.json" % (len(list(root.glob("render-stage-*.json"))) + 1)), result)
    def command(argv, label, **options):
        if budget is not None and "progressTimeoutMs" in budget and str(argv[0]) == runtime["ffmpeg"]["path"] and "-filters" not in argv:
            argv = [argv[0], "-progress", "pipe:2", "-nostats", *argv[1:]]
        try:
            stdout = render_subtitle_png.media_run(argv, label, commands, budget,
                                                   failure_code="MEDIA_COMMAND_FAILED", timeout_code="RENDER_TIMEOUT", **options)
        except BaseException as error:
            try:
                write_json(root / ("command-%02d.json" % len(commands)), commands[-1])
            except BaseException as diagnostic_error:
                error.diagnosticErrors = getattr(error, "diagnosticErrors", []) + [
                    {"stage": "command-receipt", "message": str(diagnostic_error)}]
            raise
        write_json(root / ("command-%02d.json" % len(commands)), commands[-1])
        return stdout

    command.records = commands

    def probe(video, require_explicit_sar=False):
        output = command([checked(runtime["ffprobe"]), "-v", "error", "-show_entries",
                          "stream=index,codec_type,codec_name,codec_tag_string,width,height,coded_width,coded_height,sample_aspect_ratio,start_time,duration,color_primaries,color_transfer,color_space,color_range:stream_disposition=attached_pic:stream_side_data:format=duration,start_time",
                          "-of", "json", video], "probe")
        data = json.loads(output)
        video_stream = render_subtitle_png.select_video_stream(data)
        render_subtitle_png.source_color(video_stream)
        geometry = None
        if any(t["kind"] == "subtitle" for t in snapshot["targets"]):
            if require_explicit_sar and video_stream.get("sample_aspect_ratio") != "1:1":
                raise ValueError("SUBTITLE_OUTPUT_PIXEL_ASPECT_MISMATCH")
            geometry = render_subtitle_png.square_pixel_geometry(video, data)
        dimensions = (int(video_stream["width"]), int(video_stream["height"]))
        canvas({"width": dimensions[0], "height": dimensions[1]})
        duration = float(data.get("format", {}).get("duration", video_stream.get("duration", 0)))
        number(duration, "duration", 0.001, 86400)
        if budget is not None and any(t["kind"] in ("editing", "subtitle") for t in snapshot["targets"]):
            number(float(video_stream.get("duration", duration)), "video.duration", .001, POLICY["maxSourceDurationSeconds"])
        return dimensions, duration, geometry, video_stream["index"]

    def extract(video, seconds, dest, label, stream_index, *, source_frame=None, visual_filter=None):
        seek = ["-ss", str(seconds)] if source_frame is None else []
        filters = [] if source_frame is None else ["-vf", f"select=eq(n\\,{source_frame}),{visual_filter}", "-vsync", "0"]
        command([checked(runtime["ffmpeg"]), "-hide_banner", "-nostdin", "-v", "error",
                 *seek, "-i", video, "-map", "0:" + str(stream_index), *filters, "-frames:v", "1",
                 "-an", "-c:v", "png", dest], label)
        with Image.open(dest) as image:
            image.load()
            if image.format != "PNG":
                raise ValueError("PREVIEW_DECODE_FAILED")

    content = request["content"]
    for name in ("title", "subtitle", "subtitleText"):
        if name in content and (not isinstance(content[name], str) or len(content[name]) > 4096 or any((ord(c) < 32 and c != "\n") or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF for c in content[name])):
            raise ValueError("INVALID_CONTENT: " + name)

    # 本次绘制排除已复用项，其余目标照常绘制；已复用项仍按 pinnedFile/platform/orientation/snapshotSha256 绑定核验。
    _reused_pairs = {(cover.get("platform"), cover.get("orientation")) for cover in request.get("reusedCovers", [])}
    targets_to_draw = ([target for target in snapshot["targets"]
                        if target.get("kind") != "cover" or (target.get("platform"), target.get("orientation")) not in _reused_pairs]
                       if "reusedCovers" in request else snapshot["targets"])
    for cover in request.get("reusedCovers", []):
        checked(cover)
    cover_wrapper = None
    cover_preflights = {}
    for target in targets_to_draw:
        if target["kind"] != "cover" or "editedCover" in content:
            continue
        if cover_wrapper is None:
            cover_wrapper = runpy.run_path(str(COVER_SCRIPT_PATH), run_name="bound_cover")
        style = snapshot["styles"]["covers"][target["platform"]][target["orientation"]]
        cover_preflights[(target["platform"], target["orientation"])] = cover_wrapper["preflight_configured_cover"](
            content.get("title", ""), content.get("subtitle", ""), style, fonts, target, snapshot, request["mode"])

    # Check original pins before editing can change the recorded transcript source.
    for ref in content.get("transcripts", []):
        transcript = json.loads(checked(ref).read_text(encoding="utf-8"))
        if is_synthetic_transcript(transcript):
            if request["mode"] != "preview":
                raise ValueError("SUBTITLE_SYNTHETIC_FINAL_FORBIDDEN")
            warnings.append("SYNTHETIC_PREVIEW_NOT_ASR")
    editing = None
    if (request.get("editing") is not None or request.get("clip") is not None
            or any(t["kind"] == "subtitle" for t in snapshot["targets"])):
        from render_editing import prepare_edit
        try:
            with editing_scratch(root, commands) as scratch:
                source, content, editing, editing_artifacts = prepare_edit(request, root, command, scratch=scratch)
        except (ValueError, KeyError, TypeError) as error:
            try:
                code, _, message = str(error).partition(": ")
                details = json.loads(message) if code in ("DURATION_UNACHIEVABLE", "FONT_MISSING_GLYPHS") else getattr(error, "details", None)
                write_json(root / "editing-failure.json", {"code": code if code.isupper() else "EDITING_INVALID_REQUEST",
                           "message": str(error), "details": details})
            except Exception as diagnostic_error:
                error.diagnosticErrors = getattr(error, "diagnosticErrors", []) + [
                    {"stage": "editing-failure-receipt", "message": str(diagnostic_error)}]
            raise
        artifacts.extend(editing_artifacts)
        warnings.extend(editing.get("warnings", []))
        master = next(a for a in editing_artifacts if a.get("role") in ("edited-master", "final-video"))
        # The completed edit precedes later probes; implicit editing stays stage-only.
        editing_measurement = {"target": {"kind": "editing"},
            "canvas": {"width": master["width"], "height": master["height"]}, "boxes": []}
        stage_receipt(editing_measurement["target"], [editing_measurement])
    elif request.get("subtitleRevision") is not None:
        from render_editing import prepare_subtitle_revision
        content, revision_artifacts = prepare_subtitle_revision(request, root)
        artifacts.extend(revision_artifacts)
    rendered_source_sha = sha(source)
    # 联合修订（有剪辑/字幕/需绘制目标）必须真实 probe；只有无视频工作的全部 copy-only 才保留跳过捷径。
    video_info = probe(source) if request["source"]["kind"] == "video" and "editedCover" not in content and "coverSource" not in request and not copy_only else None
    frame_seconds = request["source"].get("frameSeconds", 0)
    if editing is not None and editing.get("cleanCoverFrame"):
        frame_seconds = edited_cover_seconds(request, editing)
    if video_info:
        number(frame_seconds, "frameSeconds", 0, video_info[1])
        if frame_seconds >= video_info[1]:
            raise ValueError("FRAME_OUTSIDE_DURATION")
    elif "frameSeconds" in request["source"] and "editedCover" not in content and "coverSource" not in request and not copy_only:
        raise ValueError("FRAME_REQUIRES_VIDEO")
    cover_source = source
    revision_frame = None
    if "coverSource" in request and "reusedCovers" not in request and "editedCover" not in content:
        clean = request["coverSource"]
        if clean.get("image"):
            cover_source = checked(clean["image"])
        elif clean.get("master"):
            master = checked(clean["master"])
            _, duration, _, stream_index = probe(master)
            if not 0 <= frame_seconds < duration:
                raise ValueError("FRAME_OUTSIDE_DURATION")
            cover_source = root / "source-frame.png"
            extract(master, frame_seconds, cover_source, "cover-clean-master-frame", stream_index)
            revision_frame = {"parentSha256": clean["master"]["sha256"]}
        elif clean.get("editing"):
            edit_bytes = checked(clean["editing"]).read_bytes()
            if hashlib.sha256(edit_bytes).hexdigest() != clean["editing"]["sha256"]:
                raise ValueError("RESOURCE_CHANGED")
            edited = json.loads(edit_bytes)
            graph = (edited.get("cleanCoverFrame") or {}).get("colorFilter") or edited.get("coverVisualFilter")
            if not graph or (edited.get("singleFinal") or {}).get("video", {}).get("sha256") != request["source"]["sha256"]:
                raise ValueError("COVER_FRAME_MAPPING_UNAVAILABLE")
            technical = edited["qc"]["technical"]
            output_frame = math.ceil(frame_seconds * float(Fraction(technical["frameRate"])) - 1e-8)
            if not 0 <= output_frame < technical["frameCount"]:
                raise ValueError("FRAME_OUTSIDE_DURATION")
            matches = [s for s in edited["segments"] if s["outputStartFrame"] <= output_frame < s["outputEndFrame"]]
            if len(matches) != 1 or matches[0]["sourceEndFrame"] - matches[0]["sourceStartFrame"] != matches[0]["outputEndFrame"] - matches[0]["outputStartFrame"]:
                raise ValueError("COVER_FRAME_MAPPING_UNAVAILABLE")
            segment = matches[0]
            source_frame = segment["sourceStartFrame"] + output_frame - segment["outputStartFrame"]
            original = checked(edited["source"])
            if original == source:
                raise ValueError("COVER_FRAME_MAPPING_UNAVAILABLE")
            stream_index = probe(original)[3]
            cover_source = root / "source-frame.png"
            extract(original, frame_seconds, cover_source, "cover-clean-source-frame", stream_index,
                    source_frame=source_frame, visual_filter=graph)
            checked(edited["source"])
            revision_frame = {"sourceFrame": source_frame, "outputFrame": output_frame, "parentSha256": edited["source"]["sha256"],
                              "colorFilter": graph}
        else:
            raise ValueError("COVER_FRAME_MAPPING_UNAVAILABLE")
        if revision_frame is not None:
            revision_frame.update(path=cover_source.name, sha256=sha(cover_source))
    elif video_info and any(t["kind"] == "cover" for t in snapshot["targets"]):
        if editing is not None and editing.get("cleanCoverFrame"):
            cover_source = checked(editing["cleanCoverFrame"])
        else:
            cover_source = root / "source-frame.png"
            extract(source, frame_seconds, cover_source, "cover-source-frame", video_info[3])

    for target in targets_to_draw:
        if target["kind"] == "editing":
            if editing is None:
                raise ValueError("EDITING_SETTINGS_REQUIRED")
            measurements.append({"target": target, "canvas": {"width": video_info[0][0], "height": video_info[0][1]}, "boxes": []})
            continue
        if target["kind"] == "cover" and "editedCover" in content:
            from edited_cover import render_edited_cover
            output,measurement=render_edited_cover(request,root,command)
            artifacts.extend(output);measurements.append(measurement);stage_receipt(target)
            continue
        if target["kind"] == "cover":
            platform, orientation = target["platform"], target["orientation"]
            folder = root / ("cover-" + platform + "-" + orientation)
            receipt = cover_wrapper["render_configured_cover"](cover_source, content.get("title", ""), content.get("subtitle", ""),
                       folder, snapshot["styles"]["covers"][platform][orientation], fonts, target=target, snapshot=snapshot,
                       mode=request["mode"])
            if receipt["sourceSha256"] != sha(cover_source):
                raise ValueError("COVER_SOURCE_CHANGED")
            # The single-cover wrapper returns relative paths; preserve target identity.
            for artifact in receipt["artifacts"]:
                value = {**artifact, "path": str(folder.relative_to(root) / artifact["path"]),
                         "platform": platform, "orientation": orientation,
                         "role": "portrait_3_4" if orientation == "vertical" else "landscape_4_3"}
                artifacts.append(value)
            details = receipt.get("measurements", {})
            if details.get("text") != cover_preflights[(platform, orientation)]["text"]:
                raise ValueError("COVER_PREFLIGHT_MISMATCH")
            boxes = []
            for role in ("title", "subtitle"):
                bounds = [r["visibleBbox"] for r in details.get("text", []) if r["role"] == role and r.get("visibleBbox")]
                if bounds:
                    boxes.append({"role": role, "bbox": [min(b[0] for b in bounds), min(b[1] for b in bounds), max(b[2] for b in bounds), max(b[3] for b in bounds)]})
            measurements.append({"target": target, "canvas": snapshot["styles"]["covers"][platform][orientation]["canvas"], "boxes": boxes, **details})
            warnings.extend(receipt.get("warnings", []))
            stage_receipt(target)
            if orientation == "horizontal" and platform in ("wechat_channels", "kuaishou"):
                warnings.append({"code": "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD", "target": target})
        else:
            if video_info is None:
                raise ValueError("SUBTITLE_REQUIRES_VIDEO")
            width, height = video_info[0]
            style = subtitle_style(snapshot, target, (width, height))
            if editing is not None and editing.get("integratedSubtitle") is not None:
                integrated = editing["integratedSubtitle"]
                cue_measurements = integrated["measurements"]
                measurements.append({"target": target, "canvas": {"width": width, "height": height},
                    "boxes": [{"role": "caption", "cueIndex": m["cue"], "bbox": m["bbox"]}
                              for m in cue_measurements if m.get("bbox")],
                    "subtitle": cue_measurements, "encoding": editing["encoding"]})
                warnings.extend(integrated["warnings"])
                stage_receipt(target)
                continue
            raise ValueError("EDIT_SINGLE_FINAL_REQUIRED")
    checked(request["source"])
    for ref in fonts:
        checked(ref)
    for ref in content.get("transcripts", []):
        checked(ref)
    for ref in request["content"].get("transcripts", []):
        checked(ref)
    if content.get("wav"):
        checked(content["wav"])
    if video_info:
        checked(runtime["ffmpeg"])
        checked(runtime["ffprobe"])
    result = {"schemaVersion": 1, "status": "RENDERED_LOCAL",
        "snapshotId": snapshot["id"], "snapshotSha256": snapshot["sha256"],
        "requestSha256": request["requestSha256"], "requestFileSha256": hashlib.sha256(request_bytes).hexdigest(),
        "sourceSha256": request["source"]["sha256"], "sourceFrameSeconds": frame_seconds if video_info or request.get("coverSource") and "reusedCovers" not in request else None,
        "fontPins": fonts, "artifacts": artifacts, "measurements": {"targets": measurements,
            **({"technicalQc": editing["technicalQc"]} if editing is not None and "technicalQc" in editing else {})},
        "warnings": [w if isinstance(w, str) else json.dumps(w, ensure_ascii=False, sort_keys=True) for w in warnings],
        "asrAccuracy": "UNVERIFIED", "commands": commands}
    if revision_frame is not None:
        result["cleanCoverFrame"] = revision_frame
    if editing is not None:
        result["sourceGeometry"] = editing["sourceGeometry"]
    elif video_info and video_info[2] is not None:
        result["sourceGeometry"] = video_info[2]
    if editing is not None:
        result["editing"] = editing
    result["encoding"] = editing["encoding"] if editing is not None else {"finalEncodeCount": sum(t["kind"] == "subtitle" for t in snapshot["targets"]),
                          "editEncodeCount": int(editing is not None),
                          "subtitleEncodeCount": sum(t["kind"] == "subtitle" for t in snapshot["targets"]),
                          "ingestEncodeCount": None, "ingestStatus": "NOT_RECORDED_BY_THIS_WORKER",
                          "encoder": "libopenh264", "previewVideoEncodeCount": int(editing is not None)}
    render_subtitle_png.remaining_timeout(budget, "render-complete")
    if budget is not None:
        result["execution"] = render_subtitle_png.budget_facts(budget, "render-complete")
        if editing is not None:
            result["execution"]["cleanup"] = ({"status": "NOT_PROVEN",
                "reason": "REQUIRES_SEPARATE_EXCLUSIVE_CLAIM",
                "bindingSha256": writer_control.ACTIVE['bindingSha256']}
                if writer_control.active() else json.loads((root / "editing-cleanup.json").read_text()))
    write_json(root / "render-result.json", result)
    print(json.dumps({"status": result["status"], "artifacts": len(artifacts), "snapshotId": result["snapshotId"]}))

if __name__ == "__main__":
    main()
