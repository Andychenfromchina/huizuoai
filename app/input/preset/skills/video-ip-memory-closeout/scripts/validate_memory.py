#!/usr/bin/env python3
"""Validate DSH video-IP memory indexes, rule references and session policy."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any


def load_json(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path} root must be an object")
    return data


def load_jsonl(path: Path, key: str, errors: list[str]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    if not path.is_file():
        errors.append(f"missing index: {path}")
        return records
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"{path}:{line_number} invalid JSON: {exc}")
            continue
        if not isinstance(item, dict) or not isinstance(item.get(key), str) or not item[key]:
            errors.append(f"{path}:{line_number} missing {key}")
            continue
        value = item[key]
        if value in seen:
            errors.append(f"{path}:{line_number} duplicate {key}: {value}")
        seen.add(value)
        records.append(item)
    return records


def is_finite_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
    )


def validate_context_policy(context: dict[str, Any], errors: list[str]) -> dict[str, Any]:
    expected_tiers = {
        "closeout_reminder_percent": 80,
        "paid_generation_restriction_percent": 90,
        "mandatory_handoff_percent": 95,
    }
    if context.get("schema_version") != 2:
        errors.append("context-policy schema_version must be 2")

    tiers = context.get("context_pressure_tiers")
    if not isinstance(tiers, dict) or set(tiers) != set(expected_tiers):
        errors.append("context_pressure_tiers must contain the exact 80/90/95 tier keys")
        tiers = {}
    elif not all(is_finite_number(tiers.get(key)) for key in expected_tiers):
        errors.append("context pressure tiers must be finite numbers")
    elif tiers != expected_tiers:
        errors.append("context pressure tiers must be exactly 80/90/95")

    native = context.get("native_compaction")
    if not isinstance(native, dict):
        errors.append("native_compaction must be an object")
    else:
        expected_native = {
            "enabled": True,
            "trigger_source": "DSH_NATIVE_DEFAULT",
            "default_trigger_percent": 80,
            "independent_from_governance_tiers": True,
            "configuration_changed_by_this_policy": False,
        }
        for key, expected in expected_native.items():
            if native.get(key) != expected:
                errors.append(f"native_compaction.{key} must equal {expected!r}")

    metric = context.get("context_pressure_metric")
    if not isinstance(metric, dict) or metric.get("not_a_model_capacity_limit") is not True:
        errors.append("context pressure must be declared as not a model capacity limit")

    actions = context.get("context_pressure_actions")
    levels = actions.get("levels") if isinstance(actions, dict) else None
    expected_levels = [
        ("CONTINUE", False, True, True, True, False, False),
        ("CLOSEOUT_RECOMMENDED", True, True, True, True, False, False),
        ("PAID_GENERATION_START_RESTRICTED", True, False, False, True, False, False),
        ("SESSION_HANDOFF_REQUIRED", True, False, False, False, True, True),
    ]
    if not isinstance(levels, list) or len(levels) != len(expected_levels):
        errors.append("context_pressure_actions.levels must define exactly four governance levels")
    else:
        flag_names = (
            "closeout_recommended",
            "paid_generation_start_allowed",
            "paid_generation_authorization_allowed",
            "new_phase_start_allowed",
            "handoff_required",
            "recommend_compaction_or_new_session",
        )
        for index, expected in enumerate(expected_levels):
            level = levels[index]
            if not isinstance(level, dict):
                errors.append(f"context pressure level {index} must be an object")
                continue
            if level.get("status") != expected[0]:
                errors.append(f"context pressure level {index} status must be {expected[0]}")
            for key, expected_value in zip(flag_names, expected[1:]):
                if level.get(key) is not expected_value:
                    errors.append(
                        f"context pressure level {expected[0]} {key} must be {expected_value}"
                    )
    return tiers


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    args = parser.parse_args()
    workspace = args.workspace.expanduser().resolve()
    memory = workspace / "memory" / "video-ip"
    errors: list[str] = []

    try:
        truth = load_json(memory / "source-of-truth.json")
        context = load_json(memory / "context-policy.json")
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
        return 2

    priorities = truth.get("priority")
    if not isinstance(priorities, list) or not priorities:
        errors.append("source-of-truth priority must be non-empty")
    else:
        ranks = [item.get("rank") for item in priorities if isinstance(item, dict)]
        sources = [item.get("source") for item in priorities if isinstance(item, dict)]
        if ranks != list(range(1, len(priorities) + 1)):
            errors.append("source-of-truth ranks must be contiguous from 1")
        if len(sources) != len(set(sources)):
            errors.append("source-of-truth sources must be unique")

    tiers = validate_context_policy(context, errors)

    decisions = load_jsonl(memory / "decisions.jsonl", "id", errors)
    lessons = load_jsonl(memory / "lessons.jsonl", "id", errors)
    runs = load_jsonl(memory / "runs" / "index.jsonl", "package_id", errors)
    decision_ids = {item["id"] for item in decisions if "id" in item}

    for rule in decisions:
        for field in ("classification", "priority", "scope", "statement", "source", "confirmed_at", "status", "supersedes"):
            if field not in rule:
                errors.append(f"decision {rule['id']} missing {field}")
    for lesson in lessons:
        for field in ("classification", "observed_at", "symptom", "cause", "correction", "source", "status"):
            if field not in lesson:
                errors.append(f"lesson {lesson['id']} missing {field}")

    for run in runs:
        package_id = run["package_id"]
        for field in ("manifest", "closeout", "handoff"):
            value = run.get(field)
            path = (workspace / value).resolve() if isinstance(value, str) else None
            if not path or not path.is_file():
                errors.append(f"run {package_id} missing {field}: {value}")
        qc = run.get("qc")
        invariants = qc.get("invariants_checked", []) if isinstance(qc, dict) else []
        for invariant in invariants:
            if invariant not in decision_ids:
                errors.append(f"run {package_id} references unknown invariant: {invariant}")
        manifest_value = run.get("manifest")
        if isinstance(manifest_value, str) and (workspace / manifest_value).is_file():
            manifest = load_json(workspace / manifest_value)
            if manifest.get("memory_closeout", {}).get("status") != "COMPLETE":
                errors.append(f"run {package_id} manifest closeout is not COMPLETE")

    result = {
        "valid": not errors,
        "decisions": len(decisions),
        "lessons": len(lessons),
        "runs": len(runs),
        "closeout_reminder_context_percent": tiers.get("closeout_reminder_percent"),
        "paid_generation_restriction_context_percent": tiers.get(
            "paid_generation_restriction_percent"
        ),
        "mandatory_handoff_context_percent": tiers.get("mandatory_handoff_percent"),
        "native_auto_compaction_context_percent": context.get(
            "native_compaction", {}
        ).get("default_trigger_percent")
        if isinstance(context.get("native_compaction"), dict)
        else None,
        "errors": errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
