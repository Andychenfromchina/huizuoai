#!/usr/bin/env python3
"""Write a credential-free local routing snapshot for the Dachen video pipeline."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


POINTERS = ("LATEST_RUN", "LAST_PUBLISHED_RUN")
EVIDENCE_FILES = (
    "brief.json",
    "delivery-manifest.json",
    "review-and-decision.md",
    "publish-summary.md",
    "publish-result-summary.json",
    "qa/qc-report.json",
)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_pointer(output_root: Path, pointer: Path) -> dict[str, Any]:
    item: dict[str, Any] = {
        "pointer": pointer.name,
        "pointer_exists": pointer.is_file(),
        "run_path": None,
        "run_exists": False,
        "evidence": [],
    }
    if not pointer.is_file():
        return item
    raw = pointer.read_text(encoding="utf-8", errors="replace").splitlines()
    if not raw or not raw[0].strip():
        item["warning"] = "pointer is empty"
        return item
    run = Path(raw[0].strip()).expanduser().resolve()
    item["run_path"] = str(run)
    try:
        run.relative_to(output_root)
    except ValueError:
        item["warning"] = "pointer escapes pipeline output root"
        return item
    item["run_exists"] = run.is_dir()
    if not run.is_dir():
        return item
    for relative in EVIDENCE_FILES:
        path = run / relative
        if path.is_file():
            stat = path.stat()
            item["evidence"].append(
                {
                    "path": str(path),
                    "bytes": stat.st_size,
                    "modified_at": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
                    "sha256": sha256(path),
                }
            )
    return item


def load_registered_runs(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    runs: list[dict[str, Any]] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid run index line {line_number}: {exc}") from exc
        if not isinstance(item, dict) or not item.get("package_id") or not item.get("run_id"):
            raise ValueError(f"invalid run index line {line_number}")
        runs.append(item)
    return sorted(runs, key=lambda item: str(item.get("completed_at", "")))[-10:]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pipeline", type=Path, default=Path("/Users/andy/dachen-pipeline"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--run-index", type=Path, default=Path("memory/video-ip/runs/index.jsonl"))
    args = parser.parse_args()

    pipeline = args.pipeline.expanduser().resolve()
    output_root = (pipeline / "output").resolve()
    if not pipeline.is_dir() or not output_root.is_dir():
        print("pipeline or output directory not found", file=sys.stderr)
        return 2

    try:
        registered_runs = load_registered_runs(args.run_index.expanduser().resolve())
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    snapshot = {
        "schema_version": 2,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "classification": "ROUTING_ONLY",
        "pipeline_root": str(pipeline),
        "warning": "Local artifacts and pointers do not prove live platform publication.",
        "pointers": [safe_pointer(output_root, output_root / name) for name in POINTERS],
        "registered_runs": registered_runs,
        "latest_registered_package": registered_runs[-1]["package_id"] if registered_runs else None,
        "context_policy": "memory/video-ip/context-policy.json",
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": "SNAPSHOT_WRITTEN", "output": str(args.output)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
