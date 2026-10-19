#!/usr/bin/env python3
"""Report the governed action for a DSH session's context pressure."""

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


def row_value(session: dict[str, Any], name: str) -> dict[str, Any]:
    rows = session.get("rows", {})
    if not isinstance(rows, dict):
        return {}
    row = rows.get(name, {})
    value = row.get("val", {}) if isinstance(row, dict) else {}
    return value if isinstance(value, dict) else {}


def number(value: Any, field: str, *, positive: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{field} must be a number")
    parsed = float(value)
    if not math.isfinite(parsed):
        raise ValueError(f"{field} must be finite")
    if positive and parsed <= 0:
        raise ValueError(f"{field} must be greater than zero")
    if not positive and parsed < 0:
        raise ValueError(f"{field} must not be negative")
    return parsed


def display_number(value: float) -> int | float:
    return int(value) if value.is_integer() else value


def fail_unknown(message: str, *, return_code: int = 2) -> int:
    print(
        json.dumps(
            {"status": "BUDGET_UNKNOWN", "errors": [message]},
            ensure_ascii=False,
            indent=2,
        )
    )
    return return_code


def load_thresholds(policy: dict[str, Any]) -> dict[str, float]:
    raw = policy.get("context_pressure_tiers")
    if not isinstance(raw, dict):
        raise ValueError("context_pressure_tiers missing")
    thresholds = {
        "closeout_reminder_percent": number(
            raw.get("closeout_reminder_percent"),
            "context_pressure_tiers.closeout_reminder_percent",
        ),
        "paid_generation_restriction_percent": number(
            raw.get("paid_generation_restriction_percent"),
            "context_pressure_tiers.paid_generation_restriction_percent",
        ),
        "mandatory_handoff_percent": number(
            raw.get("mandatory_handoff_percent"),
            "context_pressure_tiers.mandatory_handoff_percent",
        ),
    }
    closeout = thresholds["closeout_reminder_percent"]
    paid = thresholds["paid_generation_restriction_percent"]
    handoff = thresholds["mandatory_handoff_percent"]
    if not (0 <= closeout < paid < handoff <= 100):
        raise ValueError(
            "context pressure tiers must satisfy 0 <= closeout < paid < handoff <= 100"
        )
    return thresholds


def projected_token_count(pressure: dict[str, Any]) -> tuple[float, str]:
    if "projectedTokens" in pressure:
        return (
            number(pressure["projectedTokens"], "contextPressure.projectedTokens"),
            "projectedTokens",
        )

    projection_fields = ("pressureTokens", "surfaceTokens", "sampledSurfaceTokens")
    if all(field in pressure for field in projection_fields):
        measured = number(pressure["pressureTokens"], "contextPressure.pressureTokens")
        surface = number(pressure["surfaceTokens"], "contextPressure.surfaceTokens")
        sampled_surface = number(
            pressure["sampledSurfaceTokens"],
            "contextPressure.sampledSurfaceTokens",
        )
        return max(0.0, measured + surface - sampled_surface), "derived_projectedTokens"

    if "pressureTokens" in pressure:
        return (
            number(pressure["pressureTokens"], "contextPressure.pressureTokens"),
            "pressureTokens",
        )

    raise ValueError("contextPressure projectedTokens and pressureTokens missing")


def step_telemetry(stats: dict[str, Any]) -> int | None:
    try:
        parsed = number(stats.get("steps"), "sessionStats.steps")
    except ValueError:
        return None
    if not parsed.is_integer():
        return None
    return int(parsed)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--session-id", default="")
    parser.add_argument(
        "--cache",
        type=Path,
        default=Path.home() / ".dsh" / "storages" / "session_projcache.json",
    )
    args = parser.parse_args()
    workspace = args.workspace.expanduser().resolve()
    try:
        policy = load_json(workspace / "memory" / "video-ip" / "context-policy.json")
        cache = load_json(args.cache.expanduser().resolve())
        thresholds = load_thresholds(policy)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        return fail_unknown(str(exc))

    tables = cache.get("tables", {})
    sessions = tables.get("sessions", {}) if isinstance(tables, dict) else {}
    if not isinstance(sessions, dict):
        return fail_unknown("sessions table missing")

    candidates: list[tuple[int, str, dict[str, Any]]] = []
    for session_id, session in sessions.items():
        if not isinstance(session, dict):
            continue
        if args.session_id and session_id != args.session_id:
            continue
        identity = session.get("identity", {})
        if not isinstance(identity, dict):
            identity = {}
        if not args.session_id:
            session_cwd = identity.get("cwd")
            if not isinstance(session_cwd, str) or not session_cwd.strip():
                continue
            if Path(session_cwd).expanduser().resolve() != workspace:
                continue
        metadata = row_value(session, "sessionListMetadata")
        if metadata.get("blank"):
            continue
        timestamp = metadata.get("lastPromptAt") or identity.get("createdAt") or 0
        try:
            timestamp = int(timestamp)
        except (TypeError, ValueError):
            timestamp = 0
        candidates.append((timestamp, session_id, session))
    if not candidates:
        return fail_unknown("matching non-blank session not found", return_code=1)

    _, session_id, session = max(candidates)
    pressure = row_value(session, "contextPressure")
    stats = row_value(session, "sessionStats")
    try:
        projected_tokens, token_source = projected_token_count(pressure)
        context_window = number(
            pressure.get("contextWindow"),
            "contextPressure.contextWindow",
            positive=True,
        )
    except ValueError as exc:
        return fail_unknown(str(exc))
    steps = step_telemetry(stats)

    percent = projected_tokens / context_window * 100
    closeout_threshold = thresholds["closeout_reminder_percent"]
    paid_threshold = thresholds["paid_generation_restriction_percent"]
    handoff_threshold = thresholds["mandatory_handoff_percent"]

    if percent >= handoff_threshold:
        status = "SESSION_HANDOFF_REQUIRED"
    elif percent >= paid_threshold:
        status = "PAID_GENERATION_START_RESTRICTED"
    elif percent >= closeout_threshold:
        status = "CLOSEOUT_RECOMMENDED"
    else:
        status = "CONTINUE"

    closeout_recommended = percent >= closeout_threshold
    paid_generation_start_allowed = percent < paid_threshold
    paid_generation_authorization_allowed = paid_generation_start_allowed
    new_phase_start_allowed = percent < handoff_threshold
    handoff_required = percent >= handoff_threshold
    recommend_compaction_or_new_session = percent >= handoff_threshold
    raw_pressure_tokens: int | float | None = None
    if "pressureTokens" in pressure:
        try:
            raw_pressure_tokens = display_number(
                number(pressure["pressureTokens"], "contextPressure.pressureTokens")
            )
        except ValueError:
            raw_pressure_tokens = None

    print(
        json.dumps(
            {
                "status": status,
                "session_id": session_id,
                "projected_tokens": display_number(projected_tokens),
                "pressure_tokens": raw_pressure_tokens,
                "token_source": token_source,
                "context_window": display_number(context_window),
                "context_pressure_percent": round(percent, 2),
                "steps": steps,
                "steps_telemetry_available": steps is not None,
                "steps_are_telemetry_only": True,
                "thresholds": {
                    key: display_number(value) for key, value in thresholds.items()
                },
                "closeout_recommended": closeout_recommended,
                "paid_generation_start_allowed": paid_generation_start_allowed,
                "paid_generation_authorization_allowed": paid_generation_authorization_allowed,
                "new_phase_start_allowed": new_phase_start_allowed,
                "handoff_required": handoff_required,
                "recommend_compaction_or_new_session": recommend_compaction_or_new_session,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
