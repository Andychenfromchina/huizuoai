#!/usr/bin/env python3
"""Read-only preflight for an approval-gated audio generation job."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any


SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
SECRET_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
    re.compile(r"\b(?:sk|ark)-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
)
ROOT_KEYS = {
    "schema_version", "job_id", "version", "prompt_path", "reference_audio",
    "settings", "outputs", "cost",
}
REFERENCE_KEYS = {"path", "sha256", "rights_confirmed", "consent_reference"}
SETTINGS_KEYS = {
    "format", "sample_rate_hz", "enable_word_timestamps", "target_lufs",
    "true_peak_db", "duration_limit_seconds",
}
OUTPUT_KEYS = {"audio", "timestamps", "request_summary", "result_report"}
COST_KEYS = {"currency", "max_amount", "approval_required"}


class DuplicateKeyError(ValueError):
    pass


class Checks:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []

    def add(self, code: str, path: str, message: str) -> None:
        self.errors.append({"code": code, "path": path, "message": message})


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        out[key] = value
    return out


def exact(value: Any, keys: set[str], label: str, checks: Checks) -> bool:
    if not isinstance(value, dict):
        checks.add("TYPE", label, "must be an object")
        return False
    for key in sorted(keys - set(value)):
        checks.add("MISSING_FIELD", f"{label}.{key}", "required field is missing")
    for key in sorted(set(value) - keys):
        checks.add("UNKNOWN_FIELD", f"{label}.{key}", "unknown field is not allowed")
    return set(value) == keys


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def contained(path: Path, roots: list[Path]) -> bool:
    resolved = path.expanduser().resolve()
    return any(resolved == root or root in resolved.parents for root in roots)


def resolve_input(value: Any, label: str, base: Path, roots: list[Path], checks: Checks) -> Path | None:
    if not nonempty(value):
        checks.add("PATH", label, "must be a non-empty path")
        return None
    path = (base / str(value)).resolve() if not Path(str(value)).is_absolute() else Path(str(value)).expanduser().resolve()
    if not contained(path, roots):
        checks.add("UNTRUSTED_INPUT_PATH", label, "path is outside trusted read roots")
        return None
    if not path.is_file() or path.is_symlink():
        checks.add("INPUT_NOT_REGULAR_FILE", label, "must be an existing non-symlink file")
        return None
    return path


def scan_secret(text: str, label: str, checks: Checks) -> None:
    for pattern in SECRET_PATTERNS:
        if pattern.search(text):
            checks.add("SECRET_FOUND", label, "credential-like content is forbidden")
            return


def read_prompt(path: Path, label: str, checks: Checks) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeDecodeError) as exc:
        checks.add("PROMPT_READ", label, f"prompt must be readable UTF-8 text: {exc}")
        return None


def canonical_digest(job: dict[str, Any]) -> str:
    raw = json.dumps(job, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("job")
    parser.add_argument("--trusted-root", required=True)
    parser.add_argument("--trusted-read-root", action="append", default=[])
    args = parser.parse_args()

    checks = Checks()
    job_path = Path(args.job).expanduser().resolve()
    output_root = Path(args.trusted_root).expanduser().resolve()
    read_roots = [job_path.parent] + [Path(p).expanduser().resolve() for p in args.trusted_read_root]
    if not output_root.is_dir():
        checks.add("TRUSTED_ROOT", "--trusted-root", "must be an existing directory")

    try:
        job = json.loads(job_path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        checks.add("INVALID_JSON", "$", str(exc))
        job = None
    if not isinstance(job, dict):
        if job is not None:
            checks.add("INVALID_ROOT", "$", "root must be an object")
        result = {"valid": False, "decision": "AUDIO_PREFLIGHT_FAILED", "errors": checks.errors}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2

    scan_secret(json.dumps(job, ensure_ascii=False), "$", checks)
    exact(job, ROOT_KEYS, "$", checks)
    if job.get("schema_version") != "video-ip-audio.v1":
        checks.add("SCHEMA_VERSION", "$.schema_version", "expected video-ip-audio.v1")
    if not nonempty(job.get("job_id")) or not SAFE_ID_RE.fullmatch(str(job.get("job_id", ""))):
        checks.add("JOB_ID", "$.job_id", "must be a safe 3-128 character identifier")
    if not isinstance(job.get("version"), str) or job.get("version") not in {"V1", "V2", "V3"}:
        checks.add("VERSION", "$.version", "must be V1, V2 or V3")

    prompt = resolve_input(job.get("prompt_path"), "$.prompt_path", job_path.parent, read_roots, checks)
    if prompt:
        prompt_text = read_prompt(prompt, "$.prompt_path", checks)
        if prompt_text is not None:
            if not prompt_text.strip():
                checks.add("EMPTY_PROMPT", "$.prompt_path", "prompt file is empty")
            scan_secret(prompt_text, "$.prompt_path", checks)

    refs = job.get("reference_audio")
    if not isinstance(refs, list) or not 1 <= len(refs) <= 3:
        checks.add("REFERENCE_AUDIO", "$.reference_audio", "must contain 1..3 authorized references")
    else:
        seen: set[Path] = set()
        for index, ref in enumerate(refs):
            label = f"$.reference_audio[{index}]"
            if not exact(ref, REFERENCE_KEYS, label, checks):
                continue
            path = resolve_input(ref.get("path"), f"{label}.path", job_path.parent, read_roots, checks)
            if path and path in seen:
                checks.add("DUPLICATE_REFERENCE", f"{label}.path", "duplicate reference file")
            elif path:
                seen.add(path)
            digest = ref.get("sha256")
            if not isinstance(digest, str) or not SHA256_RE.fullmatch(digest):
                checks.add("SHA256_FORMAT", f"{label}.sha256", "must be 64 lowercase hexadecimal characters")
            elif path:
                try:
                    actual = sha256_file(path)
                except OSError as exc:
                    checks.add("ASSET_READ", f"{label}.sha256", f"unable to read reference bytes: {exc}")
                else:
                    if actual != digest:
                        checks.add("SHA256_MISMATCH", f"{label}.sha256", "reference bytes do not match the digest")
            if ref.get("rights_confirmed") is not True:
                checks.add("VOICE_RIGHTS", f"{label}.rights_confirmed", "must be true")
            if not nonempty(ref.get("consent_reference")):
                checks.add("VOICE_CONSENT", f"{label}.consent_reference", "current-task consent reference is required")

    settings = job.get("settings")
    if exact(settings, SETTINGS_KEYS, "$.settings", checks):
        if not isinstance(settings.get("format"), str) or settings.get("format") not in {"wav", "mp3"}:
            checks.add("FORMAT", "$.settings.format", "must be wav or mp3")
        if settings.get("sample_rate_hz") != 48000:
            checks.add("SAMPLE_RATE", "$.settings.sample_rate_hz", "delivery sample rate must be 48000")
        if settings.get("enable_word_timestamps") is not True:
            checks.add("TIMESTAMPS", "$.settings.enable_word_timestamps", "must be true")
        lufs = settings.get("target_lufs")
        if isinstance(lufs, bool) or not isinstance(lufs, (int, float)) or not -24 <= lufs <= -10:
            checks.add("LOUDNESS", "$.settings.target_lufs", "must be in -24..-10 LUFS")
        peak = settings.get("true_peak_db")
        if isinstance(peak, bool) or not isinstance(peak, (int, float)) or not -3 <= peak <= 0:
            checks.add("TRUE_PEAK", "$.settings.true_peak_db", "must be in -3..0 dBTP")
        limit = settings.get("duration_limit_seconds")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 120:
            checks.add("DURATION_LIMIT", "$.settings.duration_limit_seconds", "must be an integer in 1..120")

    outputs = job.get("outputs")
    output_paths: list[Path] = []
    if exact(outputs, OUTPUT_KEYS, "$.outputs", checks) and output_root.is_dir():
        for key in sorted(OUTPUT_KEYS):
            value = outputs.get(key)
            label = f"$.outputs.{key}"
            if not nonempty(value):
                checks.add("OUTPUT_PATH", label, "must be a non-empty path")
                continue
            path = (job_path.parent / str(value)).resolve() if not Path(str(value)).is_absolute() else Path(str(value)).expanduser().resolve()
            if not contained(path, [output_root]):
                checks.add("UNTRUSTED_OUTPUT_PATH", label, "must be inside --trusted-root")
            elif path.exists():
                checks.add("OUTPUT_EXISTS", label, "existing output blocks overwrite or duplicate billing")
            output_paths.append(path)
        if len(set(output_paths)) != len(output_paths):
            checks.add("OUTPUT_COLLISION", "$.outputs", "output paths must be distinct")

    cost = job.get("cost")
    if exact(cost, COST_KEYS, "$.cost", checks):
        if not nonempty(cost.get("currency")):
            checks.add("CURRENCY", "$.cost.currency", "must be non-empty")
        amount = cost.get("max_amount")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or amount <= 0:
            checks.add("MAX_COST", "$.cost.max_amount", "must be a positive number")
        if cost.get("approval_required") is not True:
            checks.add("APPROVAL_REQUIRED", "$.cost.approval_required", "must be true")

    valid = not checks.errors
    result = {
        "valid": valid,
        "decision": "READY_FOR_PAID_APPROVAL" if valid else "AUDIO_PREFLIGHT_FAILED",
        "job_digest": canonical_digest(job),
        "performs_network_calls": False,
        "submits_paid_job": False,
        "credential_source": "environment_only_at_external_adapter",
        "errors": checks.errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if valid else 2


if __name__ == "__main__":
    sys.exit(main())
