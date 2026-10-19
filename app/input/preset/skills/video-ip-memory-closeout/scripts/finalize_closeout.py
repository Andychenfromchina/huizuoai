#!/usr/bin/env python3
"""Validate and persist a compact, credential-free video-IP task closeout."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any


SENSITIVE_KEYS = {
    "password",
    "cookie",
    "api_key",
    "secret",
    "credential",
    "credentials",
    "verification_code",
}
ALLOWED_STATUS = {"QC_PASSED", "NEEDS_REVISION", "BLOCKED"}
ALLOWED_PUBLICATION = {
    "NOT_SUBMITTED",
    "WAITING_HUMAN_APPROVAL",
    "APPROVED",
    "SUBMITTED_UNVERIFIED",
    "VERIFICATION_BLOCKED",
    "VERIFIED_PUBLISHED",
}


def load_json(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path} root must be an object")
    return data


def find_workspace(path: Path) -> Path:
    for candidate in (path.parent, *path.parents):
        if (candidate / "AGENTS.md").is_file() and (candidate / "config" / "governance.yaml").is_file():
            return candidate.resolve()
    raise ValueError("cannot locate DSH workspace")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def scan_sensitive(value: Any, errors: list[str], location: str = "root") -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            if str(key).lower() in SENSITIVE_KEYS:
                errors.append(f"forbidden sensitive field at {location}.{key}")
            scan_sensitive(child, errors, f"{location}.{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            scan_sensitive(child, errors, f"{location}[{index}]")


def load_trusted_roots(workspace: Path) -> list[Path]:
    config = load_json(workspace / "config" / "trusted-artifact-roots.json")
    roots = [workspace]
    for item in config.get("roots", []):
        if isinstance(item, dict) and isinstance(item.get("path"), str):
            roots.append(Path(item["path"]).expanduser().resolve())
    return roots


def resolve_workspace(workspace: Path, value: str, label: str) -> Path:
    path = (workspace / value).resolve() if not Path(value).is_absolute() else Path(value).resolve()
    if not is_within(path, workspace):
        raise ValueError(f"{label} must stay inside workspace: {value}")
    return path


def upsert_jsonl(path: Path, records: list[dict[str, Any]], key: str) -> None:
    current: list[dict[str, Any]] = []
    if path.is_file():
        for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            item = json.loads(line)
            if not isinstance(item, dict) or key not in item:
                raise ValueError(f"invalid {path} line {line_number}")
            current.append(item)
    by_key = {str(item[key]): item for item in current}
    for item in records:
        by_key[str(item[key])] = item
    ordered = [by_key[item_key] for item_key in sorted(by_key)]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "".join(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n" for item in ordered),
        encoding="utf-8",
    )


def require_text(data: dict[str, Any], field: str, errors: list[str]) -> str:
    value = data.get(field)
    if not isinstance(value, str) or not value.strip():
        errors.append(f"missing required field: {field}")
        return ""
    return value.strip()


def validate_rules(rules: Any, errors: list[str]) -> list[dict[str, Any]]:
    if rules is None:
        return []
    if not isinstance(rules, list):
        errors.append("new_rules must be an array")
        return []
    required = ("id", "classification", "priority", "scope", "statement", "source", "confirmed_at", "status", "supersedes")
    for index, rule in enumerate(rules):
        if not isinstance(rule, dict):
            errors.append(f"new_rules[{index}] must be an object")
            continue
        for field in required:
            if field not in rule or rule[field] in (None, ""):
                errors.append(f"new_rules[{index}].{field} is required")
        if rule.get("classification") not in {"STABLE", "DATED"}:
            errors.append(f"new_rules[{index}].classification must be STABLE or DATED")
        if rule.get("priority") not in {"HARD", "NORMAL"}:
            errors.append(f"new_rules[{index}].priority must be HARD or NORMAL")
        if not isinstance(rule.get("scope"), list) or not rule["scope"]:
            errors.append(f"new_rules[{index}].scope must be non-empty")
    return [item for item in rules if isinstance(item, dict)]


def validate_lessons(lessons: Any, errors: list[str]) -> list[dict[str, Any]]:
    if lessons is None:
        return []
    if not isinstance(lessons, list):
        errors.append("failure_lessons must be an array")
        return []
    required = ("id", "classification", "observed_at", "symptom", "cause", "correction", "source", "status")
    for index, lesson in enumerate(lessons):
        if not isinstance(lesson, dict):
            errors.append(f"failure_lessons[{index}] must be an object")
            continue
        for field in required:
            if field not in lesson or lesson[field] in (None, ""):
                errors.append(f"failure_lessons[{index}].{field} is required")
        if lesson.get("classification") != "DATED":
            errors.append(f"failure_lessons[{index}].classification must be DATED")
    return [item for item in lessons if isinstance(item, dict)]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("closeout", type=Path)
    parser.add_argument("--output-dir", type=Path, help="Export to a new directory under the confined invocation output; do not update shared memory")
    args = parser.parse_args()
    try:
        closeout_path = args.closeout.expanduser().resolve()
        closeout = load_json(closeout_path)
        workspace = find_workspace(closeout_path)
        trusted_roots = load_trusted_roots(workspace)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
        return 2

    errors: list[str] = []
    scan_sensitive(closeout, errors)
    package_id = require_text(closeout, "package_id", errors)
    run_id = require_text(closeout, "run_id", errors)
    completed_at = require_text(closeout, "completed_at", errors)
    summary = require_text(closeout, "summary", errors)
    manifest_value = require_text(closeout, "package_manifest", errors)
    if closeout.get("status") not in ALLOWED_STATUS:
        errors.append(f"invalid closeout status: {closeout.get('status')!r}")

    manifest: dict[str, Any] = {}
    manifest_path: Path | None = None
    if manifest_value:
        try:
            manifest_path = resolve_workspace(workspace, manifest_value, "package_manifest")
            manifest = load_json(manifest_path)
        except (OSError, json.JSONDecodeError, ValueError) as exc:
            errors.append(str(exc))
    if manifest and manifest.get("package_id") != package_id:
        errors.append("package_id does not match manifest")
    if manifest and manifest.get("qc", {}).get("status") != "PASS":
        errors.append("manifest qc.status must be PASS before closeout")

    qc = closeout.get("qc")
    if not isinstance(qc, dict):
        errors.append("qc must be an object")
        qc = {}
    if qc.get("status") != "PASS":
        errors.append("qc.status must be PASS")
    if qc.get("visual_qc_status") not in {"HUMAN_PASSED", "MACHINE_PASSED", "HUMAN_VISUAL_QC_PASS"}:
        errors.append("qc.visual_qc_status must be HUMAN_PASSED, HUMAN_VISUAL_QC_PASS or MACHINE_PASSED")
    if not isinstance(qc.get("reference_run"), str) or not qc["reference_run"].strip():
        errors.append("qc.reference_run is required")
    if not isinstance(qc.get("invariants_checked"), list) or not qc["invariants_checked"]:
        errors.append("qc.invariants_checked must be non-empty")

    publication = closeout.get("publication")
    if not isinstance(publication, dict) or publication.get("status") not in ALLOWED_PUBLICATION:
        errors.append("invalid publication.status")
        publication = {"status": "NOT_SUBMITTED", "verified_at": ""}

    artifacts = closeout.get("artifacts")
    if not isinstance(artifacts, list) or not artifacts:
        errors.append("artifacts must be a non-empty array")
        artifacts = []
    normalized_artifacts: list[dict[str, Any]] = []
    for index, item in enumerate(artifacts):
        if not isinstance(item, dict):
            errors.append(f"artifacts[{index}] must be an object")
            continue
        role = item.get("role")
        value = item.get("path")
        expected = item.get("sha256")
        if not isinstance(role, str) or not role.strip():
            errors.append(f"artifacts[{index}].role is required")
        if not isinstance(value, str) or not value.strip():
            errors.append(f"artifacts[{index}].path is required")
            continue
        path = Path(value).expanduser().resolve() if Path(value).is_absolute() else (workspace / value).resolve()
        if not any(is_within(path, root) for root in trusted_roots):
            errors.append(f"artifacts[{index}] is outside trusted roots: {value}")
            continue
        if not path.is_file():
            errors.append(f"artifacts[{index}] does not exist: {value}")
            continue
        actual = sha256(path)
        if not isinstance(expected, str) or actual.lower() != expected.lower():
            errors.append(f"artifacts[{index}] SHA-256 mismatch: {value}")
        normalized_artifacts.append({"role": role, "path": str(path), "sha256": actual, "bytes": path.stat().st_size})

    rules = validate_rules(closeout.get("new_rules", []), errors)
    lessons = validate_lessons(closeout.get("failure_lessons", []), errors)

    if errors:
        print(json.dumps({"valid": False, "package_id": package_id, "errors": errors}, ensure_ascii=False, indent=2))
        return 1

    memory_root = workspace / "memory" / "video-ip"
    if args.output_dir is not None:
        try:
            invocation_value = os.environ.get("BAISHANG_OUTPUT_DIR", "")
            if not invocation_value or not Path(invocation_value).is_absolute():
                raise ValueError("BAISHANG_OUTPUT_DIR must identify the Host invocation output")
            invocation = Path(invocation_value).resolve(strict=True)
            memory_root = args.output_dir.expanduser().resolve()
            if memory_root == invocation or not is_within(memory_root, invocation) or not is_within(memory_root, workspace):
                raise ValueError("output-dir must be a new child of the invocation output inside workspace")
            if not package_id or package_id in {".", ".."} or any(char in package_id for char in "/\\\0\r\n"):
                raise ValueError("package_id must be a safe single filename component")
            # The worker environment is a routing hint, not authority. Seatbelt
            # independently limits writes even if the command overrides the env.
            memory_root.mkdir(exist_ok=False)
        except (OSError, ValueError) as exc:
            print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
            return 2
    record = dict(closeout)
    record["artifacts"] = normalized_artifacts
    record["memory_classification"] = "AUDITABLE_CLOSEOUT"
    closeout_output = memory_root / "closeouts" / f"{package_id}.json"
    closeout_output.parent.mkdir(parents=True, exist_ok=True)
    closeout_output.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if rules:
        upsert_jsonl(memory_root / "decisions.jsonl", rules, "id")
    if lessons:
        upsert_jsonl(memory_root / "lessons.jsonl", lessons, "id")

    handoff_output = memory_root / "handoffs" / f"{package_id}.md"
    handoff_output.parent.mkdir(parents=True, exist_ok=True)
    artifact_lines = "\n".join(f"- `{item['role']}`: `{item['path']}` · `{item['sha256']}`" for item in normalized_artifacts)
    invariant_lines = "\n".join(f"- `{item}`" for item in qc["invariants_checked"])
    handoff_output.write_text(
        f"# {package_id} 任务交接\n\n"
        f"- run：`{run_id}`\n"
        f"- 完成时间：`{completed_at}`\n"
        f"- 状态：`{closeout['status']}`\n"
        f"- 发布：`{publication['status']}`\n"
        f"- manifest：`{manifest_value}`\n\n"
        f"## 摘要\n\n{summary}\n\n"
        f"## 已检查不变量\n\n{invariant_lines}\n\n"
        f"## 产物与哈希\n\n{artifact_lines}\n\n"
        "## 恢复规则\n\n先读 manifest 与本交接；只在哈希变化或状态冲突时重扫外部 run。收口与本地文件不证明平台已发布。\n",
        encoding="utf-8",
    )

    run_record = {
        "package_id": package_id,
        "run_id": run_id,
        "completed_at": completed_at,
        "status": closeout["status"],
        "topic": manifest.get("topic", ""),
        "manifest": str(manifest_path.relative_to(workspace)) if manifest_path else manifest_value,
        "closeout": str(closeout_output.relative_to(workspace)),
        "handoff": str(handoff_output.relative_to(workspace)),
        "qc": qc,
        "publication": publication,
        "artifacts": normalized_artifacts,
    }
    upsert_jsonl(memory_root / "runs" / "index.jsonl", [run_record], "package_id")

    manifest["memory_closeout"] = {
        "status": "EXPORTED" if args.output_dir is not None else "COMPLETE",
        "record": str(closeout_output.relative_to(workspace)),
        "handoff": str(handoff_output.relative_to(workspace)),
    }
    if args.output_dir is not None:
        manifest["memory_closeout"]["shared_memory"] = "NOT_APPLIED"
        manifest_path = memory_root / "package-manifest.json"
    if manifest_path:
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "valid": True,
                "status": "CLOSEOUT_EXPORTED" if args.output_dir is not None else "CLOSEOUT_COMPLETE",
                "shared_memory": "NOT_APPLIED" if args.output_dir is not None else "UPDATED",
                "manifest": str(manifest_path),
                "package_id": package_id,
                "closeout": str(closeout_output),
                "handoff": str(handoff_output),
                "run_index": str(memory_root / "runs" / "index.jsonl"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
