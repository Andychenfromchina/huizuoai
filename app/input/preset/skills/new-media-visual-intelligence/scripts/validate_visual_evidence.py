#!/usr/bin/env python3
"""Validate a baishang-visual-evidence.v1 report without external packages."""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any


SCHEMA_VERSION = "baishang-visual-evidence.v1"
MODEL_ID = "deepseek-v4-flash-vision-exp"
HEX_ATTACHMENT = re.compile(r"^sha256:[0-9a-f]{64}$")
SIMPLE_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")
MODE_VALUES = {
    "MATERIAL_UNDERSTANDING", "OCR", "COVER_QC", "VIDEO_FRAME_QC",
    "UI_STATE", "CHART", "MULTI_IMAGE_COMPARE",
}
ROLE_VALUES = {
    "SOURCE_SCREENSHOT", "PRODUCT", "PERSON_REFERENCE", "COVER",
    "VIDEO_FRAME", "CONTACT_SHEET", "CHART", "UI_SCREENSHOT", "OTHER",
}
EVIDENCE_TYPES = {"OBSERVED", "OCR", "INFERRED", "UNCERTAIN"}
STATUSES = {"PASS", "NEEDS_REVISION", "BLOCKED", "INSUFFICIENT_EVIDENCE"}
SEVERITIES = {"BLOCKER", "MAJOR", "MINOR"}
TOP_KEYS = {
    "schema_version", "report_id", "task_id", "created_at", "model",
    "review_scope", "authority", "status", "modes", "inputs",
    "observations", "issues", "limitations", "recommendations",
}
MODEL_KEYS = {"provider", "id", "experimental"}
INPUT_KEYS = {"input_id", "attachment_id", "role", "request_dimensions", "available"}
DIMENSION_KEYS = {"width", "height"}
OBSERVATION_KEYS = {"evidence_id", "input_ids", "evidence_type", "region", "text", "confidence"}
ISSUE_KEYS = {"issue_id", "severity", "category", "input_ids", "evidence_ids", "description", "recommendation"}


class ValidationError(ValueError):
    pass


def no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValidationError(f"duplicate key: {key}")
        result[key] = value
    return result


def load_report(path: Path) -> dict[str, Any]:
    if path.is_symlink():
        raise ValidationError(f"report path must not be a symlink: {path}")
    if not path.is_file():
        raise ValidationError(f"report not found: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=no_duplicates)
    except UnicodeDecodeError as exc:
        raise ValidationError("report must be UTF-8") from exc
    except json.JSONDecodeError as exc:
        raise ValidationError(f"invalid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ValidationError("report root must be an object")
    return data


def exact_keys(value: Any, expected: set[str], where: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValidationError(f"{where} must be an object")
    actual = set(value)
    if actual != expected:
        missing = sorted(expected - actual)
        unknown = sorted(actual - expected)
        raise ValidationError(f"{where} keys mismatch; missing={missing}, unknown={unknown}")
    return value


def text(value: Any, where: str, maximum: int = 4096) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{where} must be a non-empty string")
    if len(value) > maximum:
        raise ValidationError(f"{where} exceeds {maximum} characters")
    return value


def simple_id(value: Any, where: str) -> str:
    value = text(value, where, 128)
    if not SIMPLE_ID.fullmatch(value):
        raise ValidationError(f"{where} must match {SIMPLE_ID.pattern}")
    return value


def string_list(value: Any, where: str, *, allow_empty: bool, maximum: int = 100) -> list[str]:
    if not isinstance(value, list) or len(value) > maximum:
        raise ValidationError(f"{where} must be an array with at most {maximum} entries")
    if not allow_empty and not value:
        raise ValidationError(f"{where} must not be empty")
    output = [text(item, f"{where}[{index}]", 4096) for index, item in enumerate(value)]
    if len(set(output)) != len(output):
        raise ValidationError(f"{where} must not contain duplicates")
    return output


def timestamp(value: Any, where: str) -> str:
    value = text(value, where, 64)
    candidate = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError as exc:
        raise ValidationError(f"{where} must be ISO 8601") from exc
    if parsed.tzinfo is None:
        raise ValidationError(f"{where} must include a timezone")
    return value


def validate(data: dict[str, Any]) -> dict[str, Any]:
    exact_keys(data, TOP_KEYS, "$" )
    if data["schema_version"] != SCHEMA_VERSION:
        raise ValidationError(f"schema_version must be {SCHEMA_VERSION}")
    report_id = simple_id(data["report_id"], "report_id")
    task_id = simple_id(data["task_id"], "task_id")
    timestamp(data["created_at"], "created_at")

    model = exact_keys(data["model"], MODEL_KEYS, "model")
    if model != {"provider": "deepseek-official", "id": MODEL_ID, "experimental": True}:
        raise ValidationError("model must bind the experimental deepseek-official Vision Exp route")
    if data["review_scope"] != "MACHINE_VISUAL_REVIEW":
        raise ValidationError("review_scope must be MACHINE_VISUAL_REVIEW")
    if data["authority"] != "ADVISORY_ONLY":
        raise ValidationError("authority must be ADVISORY_ONLY")
    status = data["status"]
    if status not in STATUSES:
        raise ValidationError(f"unsupported status: {status!r}")

    modes = string_list(data["modes"], "modes", allow_empty=False, maximum=7)
    if not set(modes) <= MODE_VALUES:
        raise ValidationError(f"modes contains unsupported values: {sorted(set(modes) - MODE_VALUES)}")

    raw_inputs = data["inputs"]
    if not isinstance(raw_inputs, list) or not 1 <= len(raw_inputs) <= 20:
        raise ValidationError("inputs must contain 1 to 20 entries")
    input_ids: set[str] = set()
    available_input_ids: set[str] = set()
    unavailable = False
    for index, raw in enumerate(raw_inputs):
        item = exact_keys(raw, INPUT_KEYS, f"inputs[{index}]")
        input_id = simple_id(item["input_id"], f"inputs[{index}].input_id")
        if input_id in input_ids:
            raise ValidationError(f"duplicate input_id: {input_id}")
        input_ids.add(input_id)
        if item["role"] not in ROLE_VALUES:
            raise ValidationError(f"inputs[{index}].role is unsupported")
        if not isinstance(item["available"], bool):
            raise ValidationError(f"inputs[{index}].available must be boolean")
        if item["available"]:
            available_input_ids.add(input_id)
            if not isinstance(item["attachment_id"], str) or not HEX_ATTACHMENT.fullmatch(item["attachment_id"]):
                raise ValidationError(f"inputs[{index}].attachment_id must be a lowercase sha256 attachment id")
            dimensions = exact_keys(item["request_dimensions"], DIMENSION_KEYS, f"inputs[{index}].request_dimensions")
            for key in ("width", "height"):
                value = dimensions[key]
                if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 8192:
                    raise ValidationError(f"inputs[{index}].request_dimensions.{key} must be 1..8192")
        else:
            unavailable = True
            if item["attachment_id"] is not None or item["request_dimensions"] is not None:
                raise ValidationError(f"inputs[{index}] unavailable inputs require null attachment_id and dimensions")

    raw_observations = data["observations"]
    if not isinstance(raw_observations, list) or len(raw_observations) > 500:
        raise ValidationError("observations must be an array with at most 500 entries")
    evidence_ids: set[str] = set()
    evidence_input_refs: dict[str, set[str]] = {}
    evidence_types: list[str] = []
    direct_evidence_confidences: list[float] = []
    for index, raw in enumerate(raw_observations):
        item = exact_keys(raw, OBSERVATION_KEYS, f"observations[{index}]")
        evidence_id = simple_id(item["evidence_id"], f"observations[{index}].evidence_id")
        if evidence_id in evidence_ids:
            raise ValidationError(f"duplicate evidence_id: {evidence_id}")
        evidence_ids.add(evidence_id)
        refs = string_list(item["input_ids"], f"observations[{index}].input_ids", allow_empty=False, maximum=20)
        if not set(refs) <= input_ids:
            raise ValidationError(f"observations[{index}] references unknown input ids")
        if not set(refs) <= available_input_ids:
            raise ValidationError(f"observations[{index}] references unavailable input ids")
        evidence_input_refs[evidence_id] = set(refs)
        if item["evidence_type"] not in EVIDENCE_TYPES:
            raise ValidationError(f"observations[{index}].evidence_type is unsupported")
        evidence_types.append(item["evidence_type"])
        if item["region"] is not None:
            text(item["region"], f"observations[{index}].region", 512)
        text(item["text"], f"observations[{index}].text")
        confidence = item["confidence"]
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not math.isfinite(confidence) or not 0 <= confidence <= 1:
            raise ValidationError(f"observations[{index}].confidence must be finite and between 0 and 1")
        if item["evidence_type"] in {"OBSERVED", "OCR"}:
            direct_evidence_confidences.append(float(confidence))

    raw_issues = data["issues"]
    if not isinstance(raw_issues, list) or len(raw_issues) > 200:
        raise ValidationError("issues must be an array with at most 200 entries")
    issue_ids: set[str] = set()
    blocker_count = 0
    for index, raw in enumerate(raw_issues):
        item = exact_keys(raw, ISSUE_KEYS, f"issues[{index}]")
        issue_id = simple_id(item["issue_id"], f"issues[{index}].issue_id")
        if issue_id in issue_ids:
            raise ValidationError(f"duplicate issue_id: {issue_id}")
        issue_ids.add(issue_id)
        if item["severity"] not in SEVERITIES:
            raise ValidationError(f"issues[{index}].severity is unsupported")
        blocker_count += int(item["severity"] == "BLOCKER")
        category = text(item["category"], f"issues[{index}].category", 64)
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{1,63}", category):
            raise ValidationError(f"issues[{index}].category must be uppercase underscore notation")
        input_refs = string_list(item["input_ids"], f"issues[{index}].input_ids", allow_empty=False, maximum=20)
        evidence_refs = string_list(item["evidence_ids"], f"issues[{index}].evidence_ids", allow_empty=False, maximum=100)
        if not set(input_refs) <= input_ids:
            raise ValidationError(f"issues[{index}] references unknown input ids")
        if not set(input_refs) <= available_input_ids:
            raise ValidationError(f"issues[{index}] references unavailable input ids")
        if not set(evidence_refs) <= evidence_ids:
            raise ValidationError(f"issues[{index}] references unknown evidence ids")
        referenced_inputs: set[str] = set()
        for evidence_ref in evidence_refs:
            referenced_inputs.update(evidence_input_refs[evidence_ref])
        if referenced_inputs != set(input_refs):
            raise ValidationError(
                f"issues[{index}].input_ids must exactly match the inputs referenced by its evidence_ids"
            )
        text(item["description"], f"issues[{index}].description")
        text(item["recommendation"], f"issues[{index}].recommendation")

    limitations = string_list(data["limitations"], "limitations", allow_empty=False, maximum=100)
    recommendations = string_list(data["recommendations"], "recommendations", allow_empty=True, maximum=100)

    if status == "PASS":
        if unavailable or not raw_observations or raw_issues:
            raise ValidationError("PASS requires all inputs available, observations present, and no issues")
        if not any(confidence > 0 for confidence in direct_evidence_confidences):
            raise ValidationError("PASS requires at least one OBSERVED or OCR evidence item with confidence greater than zero")
        if "UNCERTAIN" in evidence_types:
            raise ValidationError("PASS must not contain UNCERTAIN evidence")
    elif status == "NEEDS_REVISION":
        if not raw_issues or blocker_count:
            raise ValidationError("NEEDS_REVISION requires non-blocker issues")
        if not recommendations:
            raise ValidationError("NEEDS_REVISION requires recommendations")
    elif status == "BLOCKED":
        if blocker_count == 0 or not recommendations:
            raise ValidationError("BLOCKED requires a BLOCKER issue and recommendations")
    elif status == "INSUFFICIENT_EVIDENCE":
        if not unavailable and raw_observations:
            raise ValidationError("INSUFFICIENT_EVIDENCE requires unavailable input or zero observations")
        if not recommendations:
            raise ValidationError("INSUFFICIENT_EVIDENCE requires recommendations")

    return {
        "valid": True,
        "schema_version": SCHEMA_VERSION,
        "report_id": report_id,
        "task_id": task_id,
        "status": status,
        "input_count": len(raw_inputs),
        "observation_count": len(raw_observations),
        "issue_count": len(raw_issues),
        "limitations_count": len(limitations),
        "authority": "ADVISORY_ONLY",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    try:
        summary = validate(load_report(args.report))
    except (OSError, ValidationError) as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
        return 2
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
