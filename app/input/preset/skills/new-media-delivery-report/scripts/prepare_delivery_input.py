#!/usr/bin/env python3
"""Add current-package copy and packaging QC links before delivery validation."""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from pathlib import Path

from render_delivery_report import ValidationError, sha256_file, verified_file, workspace_file, video_identity, rounded_video_seconds
from video_numbering import read_mp4_duration, reserve_video_number


def source_from_brief(package: Path, root: Path) -> dict | None:
    """Only this task's original-media brief, not publish-manifest.video (final)."""
    path = package / "brief.json"
    if not path.exists() and not path.is_symlink():
        return None
    path = workspace_file(path, root, "source brief")
    if path.stat().st_size > 2 * 1024 * 1024:
        raise ValidationError("source brief: exceeds 2 MiB")
    brief = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(brief, dict):
        return None
    required = ("source_video", "source_sha256", "source_duration_seconds")
    if not all(key in brief for key in required) or not isinstance(brief["source_video"], str):
        return None
    # DJI embeds the capture date and clock in the ORIGINAL filename. The task
    # directory, file mtime and the final movie's duration are not substitutes.
    name = Path(brief["source_video"]).name
    match = re.match(r"^DJI_([0-9]{8})[0-9]{6}_", name)
    date = brief.get("source_date") or (match.group(1) if match else None)
    if date is None:
        return None
    source = {"date": date, "duration_seconds": brief["source_duration_seconds"],
              "sha256": brief["source_sha256"]}
    video_identity(source)
    return source


def prepare(data: dict, root: Path) -> tuple[dict, list[str]]:
    result = copy.deepcopy(data)
    # No publication observation exists for an explicitly unrequested platform.
    # Preserve supplied values so the strict renderer can reject contradictions.
    rows = result.get("platforms")
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and row.get("status") == "NOT_REQUESTED":
                for key in ("account", "observed_at", "evidence_path", "evidence_sha256", "note"):
                    row.setdefault(key, None)
    task = result.get("task_id", "")
    if not isinstance(task, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,159}", task):
        raise ValidationError("task_id: expected one canonical task directory name")
    artifacts = result.get("artifacts")
    if not isinstance(artifacts, list):
        raise ValidationError("artifacts: expected list")
    package = root / "packages" / task
    seen = {}
    has_package_video = False
    for item in artifacts:
        path = verified_file(item["path"], item["sha256"], root, "artifact")
        if path in seen:
            raise ValidationError("artifacts: duplicate path")
        seen[path] = item
        has_package_video |= item["kind"] == "video" and path.is_relative_to(package)
    # Documents and unrelated packages must not inherit a video's default links.
    if not has_package_video:
        return result, []
    if result.get("video_source") is not None:
        video_identity(result["video_source"])
    else:
        source = source_from_brief(package, root)
        if source is not None:
            result["video_source"] = source
    copies = {
        "douyin": ("抖音文案", "douyin-copy.txt"),
        "wechat_channels": ("视频号文案", "wechat-channels-copy.txt"),
        "kuaishou": ("快手文案", "kuaishou-copy.txt"),
        "xiaohongshu": ("小红书文案", "xiaohongshu-copy.txt"),
    }
    rows = result.get("platforms", [])
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValidationError("platforms: expected a list of objects")
    selected = [row.get("platform") for row in rows if row.get("status") != "NOT_REQUESTED"]
    if any(not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", name) for name in selected) or len(set(selected)) != len(selected):
        raise ValidationError("platforms: duplicate or unsupported copy selection")
    defaults = [(copies.get(name, (name + "文案", name.replace("_", "-") + "-copy.txt"))[0], package / "package" / copies.get(name, (name + "文案", name.replace("_", "-") + "-copy.txt"))[1]) for name in selected]
    defaults.append(("包装 QC", root / "review" / f"{task}-packaging-qc.md"))
    missing = []
    for label, path in defaults:
        if not path.exists() and not path.is_symlink():
            missing.append(f"{label}: {path.relative_to(root)}")
            continue
        path = workspace_file(path, root, label)
        if path.stat().st_size == 0:
            missing.append(f"{label}: empty file {path.relative_to(root)}")
            continue
        if path in seen:
            # A douyin file must not masquerade as all three platform copies.
            seen[path]["label"] = label
            continue
        item = {"label": label, "kind": "document", "path": path.relative_to(root).as_posix(),
                "sha256": sha256_file(path)}
        # Keep the handoff as the last link without truncating existing artifacts.
        index = next((i for i, entry in enumerate(artifacts) if entry["label"] == "任务交接"), len(artifacts))
        artifacts.insert(index, item)
        seen[path] = item
    if len(artifacts) > 24:
        raise ValidationError("artifacts: exceeds 24; consolidate ancillary files, never silently truncate")
    source = result.get("video_source")
    if source is not None:
        videos = [item for item in artifacts if item["kind"] == "video"]
        finals = [item for item in videos if item["label"] == "最终成片"]
        candidates = finals if finals else videos
        if len(candidates) != 1:
            raise ValidationError("video_output: mark exactly one final video as 最终成片")
        final = candidates[0]
        if result.get("video_output") is not None:
            output = result["video_output"]
            identity = video_identity(source, output)
            if identity["video_sha256"] != final["sha256"]:
                raise ValidationError("video_output: existing metadata belongs to another final video")
        else:
            final_path = workspace_file(Path(final["path"]), root, "final video")
            duration = read_mp4_duration(final_path)
            seconds = rounded_video_seconds(duration, "video_output.duration_seconds")
            sequence = reserve_video_number(root, source["date"], seconds, final["sha256"])
            result["video_output"] = {"duration_seconds": duration,
                                      "sha256": final["sha256"], "sequence": sequence}
    # Do not derive PASS, publication status, or timestamps from file presence.
    return result, missing


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--workspace-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        root = args.workspace_root.resolve(strict=True)
        source = workspace_file(args.input, root, "input")
        result, missing = prepare(json.loads(source.read_text(encoding="utf-8")), root)
        output = args.output if args.output.is_absolute() else root / args.output
        parent = output.parent.resolve(strict=True)
        if not parent.is_relative_to(root) or parent != output.parent.absolute():
            raise ValidationError("output: non-canonical or outside workspace")
        # New revision only; never rewrite an already displayed delivery card.
        with output.open("x", encoding="utf-8") as handle:
            handle.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        print(json.dumps({"status": "PREPARED_WITH_MISSING" if missing else "PREPARED",
                          "output": output.relative_to(root).as_posix(),
                          "missing": missing, "artifact_count": len(result["artifacts"]),
                          "video_identity": video_identity(result.get("video_source"), result.get("video_output")),
                          "sha256": sha256_file(output)}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
