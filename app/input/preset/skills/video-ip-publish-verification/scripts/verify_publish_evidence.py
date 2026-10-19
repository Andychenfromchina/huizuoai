#!/usr/bin/env python3
"""Validate three-platform publication evidence without platform access."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any


PLATFORMS = ("douyin", "wechat_channels", "kuaishou")
SHA256_LENGTH = 64
CURRENT_AUTHENTICATED_SESSION = "CURRENT_AUTHENTICATED_SESSION"
ROOT_KEYS_V1 = {"schema_version", "package_id", "approved_manifest", "approval_record", "platforms"}
ROOT_KEYS_V2 = {*ROOT_KEYS_V1, "creator_read_receipt"}
PLATFORM_BASE_KEYS = {
    "account", "content", "duplicate_check", "management_page_accessible",
    "observed_at", "platform_state", "work_id", "public_url", "evidence",
    "publish_intent", "replace_target", "candidate_match",
}
ACCOUNT_V1_KEYS = {"expected", "observed", "stable_ref_match"}
ACCOUNT_V2_KEYS = {
    "creator_read_mode", "target_account_mode", "identity_match_state",
    "account_claim_key", "expected", "observed", "stable_ref_match",
    "post_publish_identity_read_performed",
}
CONTENT_KEYS = {
    "expected_video_sha256", "observed_video_sha256",
    "cover_variant",
    "expected_cover_sha256", "observed_cover_sha256",
    "expected_copy_sha256", "observed_copy_sha256",
}
DUPLICATE_KEYS = {"performed", "duplicate_found"}
EVIDENCE_KEYS = {"path", "sha256"}
CANDIDATE_KEYS = {"mode", "expected_text", "observed_text", "submitted_at", "observed_created_at"}
MANIFEST_KEYS_V1 = {"package_id", "video", "qc", "platforms"}
MANIFEST_KEYS_V2 = {"schema_version", "package_id", "video", "packaging_qc", "content_gate", "platforms"}
QC_KEYS = {"status", "report"}
MANIFEST_PLATFORM_KEYS_V1 = {"account", "copy", "covers", "publish_intent", "replace_target", "schedule", "work_match"}
MANIFEST_PLATFORM_KEYS_V2 = {*MANIFEST_PLATFORM_KEYS_V1, "aigc_disclosure"}
COVER_KEYS = {"portrait_3_4", "landscape_4_3"}
WORK_MATCH_KEYS = {"mode", "text"}
APPROVAL_KEYS_V1 = {"approval_id", "package_id", "package_digest", "targets", "one_time_authorization"}
APPROVAL_KEYS_V2 = {*APPROVAL_KEYS_V1, "content_exception_authorization"}
AUTHORIZATION_KEYS = {"granted", "authorization_id", "authorized_at", "authorization_text", "scope", "consumed"}
CREATOR_READ_KEYS = {
    "schema_version", "read_id", "package_id", "manifest_digest", "session_call_id",
    "session_root_call_id", "approval_channel", "preflight_binding_digest", "observed_at",
    "state", "platforms", "identity_check",
}
CREATOR_IDENTITY_KEYS = {"mode", "state", "intent_id", "authorization_text_sha256", "claimed_at"}
CREATOR_PLATFORM_KEYS = {
    "account", "origin", "account_verified", "session_verified", "operator_verified",
    "duplicate_found", "candidate_asset_sha256", "asset_digest_check", "work_match", "evidence",
    "target_account_mode", "identity_match_state", "account_claim_key",
}
CREATOR_EVIDENCE_KEYS = {"path", "sha256", "observed_at"}
CREATOR_EVIDENCE_FILE_KEYS = {"schema_version", "platform", "origin", "account", "observed_at", "snapshot"}
ACCOUNT_CHECK_INTENT = re.compile(r"^human-account-check-intent-v1:[0-9a-f]{64}$")
ACCOUNT_CHECK_SUFFIX = re.compile(
    r"(?:[,\u3001;]?并(?:请)?(?:核对|核检|检查|验证)(?:一下|一次)?"
    r"(?:(?:当前|本次|这次|三个平台|三平台|抖音、视频号和快手)(?:的)?)?(?:发布)?账号)$"
)
FINAL_STATES = {"VERIFIED_PUBLIC", "VERIFIED_PLATFORM_FINAL"}
NONFINAL_STATES = {
    "DRAFT", "SUBMISSION_ATTEMPTED", "SUBMITTED", "UNDER_REVIEW",
    "ORIGINALITY_REVIEW", "PROCESSING",
}
TERMINAL_FAILURE_STATES = {"REJECTED", "REMOVED"}
ALL_STATES = FINAL_STATES | NONFINAL_STATES | TERMINAL_FAILURE_STATES


class DuplicateKeyError(ValueError):
    pass


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def is_sha(value: Any) -> bool:
    return (
        isinstance(value, str)
        and len(value) == SHA256_LENGTH
        and all(char in "0123456789abcdef" for char in value)
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def canonical_digest(value: dict[str, Any]) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def exact(value: Any, keys: set[str], label: str, errors: list[dict[str, str]]) -> bool:
    if not isinstance(value, dict):
        errors.append({"code": "TYPE", "path": label, "message": "must be an object"})
        return False
    for key in sorted(keys - set(value)):
        errors.append({"code": "MISSING_FIELD", "path": f"{label}.{key}", "message": "required field is missing"})
    for key in sorted(set(value) - keys):
        errors.append({"code": "UNKNOWN_FIELD", "path": f"{label}.{key}", "message": "unknown field is not allowed"})
    return set(value) == keys


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def parse_time(value: Any) -> datetime | None:
    if not nonempty(value):
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def under(path: Path, roots: list[Path]) -> bool:
    resolved = path.expanduser().resolve()
    return any(resolved == root or root in resolved.parents for root in roots)


def verify_artifact(
    source: Path,
    value: Any,
    label: str,
    roots: list[Path],
    errors: list[dict[str, str]],
) -> Path | None:
    if not exact(value, EVIDENCE_KEYS, label, errors):
        return None
    raw_path = value.get("path")
    path = (
        (source.parent / str(raw_path)).resolve()
        if nonempty(raw_path) and not Path(str(raw_path)).is_absolute()
        else Path(str(raw_path or "")).expanduser().resolve()
    )
    if not nonempty(raw_path) or not under(path, roots):
        errors.append({"code": "UNTRUSTED_EVIDENCE_PATH", "path": f"{label}.path", "message": "must be inside a trusted read root"})
        return None
    if not path.is_file() or path.is_symlink():
        errors.append({"code": "EVIDENCE_FILE", "path": f"{label}.path", "message": "must be an existing non-symlink file"})
        return None
    digest = value.get("sha256")
    if not is_sha(digest):
        errors.append({"code": "SHA256_FORMAT", "path": f"{label}.sha256", "message": "must be a SHA-256 digest"})
    else:
        try:
            actual = sha256_file(path)
        except OSError as exc:
            errors.append({"code": "EVIDENCE_READ", "path": f"{label}.sha256", "message": f"unable to read evidence bytes: {exc}"})
        else:
            if actual != digest:
                errors.append({"code": "SHA256_MISMATCH", "path": f"{label}.sha256", "message": "evidence bytes do not match the digest"})
    return path


def verify_bound_reference(
    source: Path,
    value: Any,
    label: str,
    roots: list[Path],
    errors: list[dict[str, str]],
) -> Path | None:
    """Resolve Host workspace-relative receipt references without widening trust."""

    if not exact(value, EVIDENCE_KEYS, label, errors):
        return None
    raw_path = value.get("path")
    if not nonempty(raw_path):
        errors.append({"code": "UNTRUSTED_EVIDENCE_PATH", "path": f"{label}.path", "message": "must name a trusted evidence file"})
        return None
    raw = Path(str(raw_path))
    candidates = [raw.expanduser().resolve()] if raw.is_absolute() else [
        (source.parent / raw).resolve(),
        *((root / raw).resolve() for root in roots),
    ]
    unique_candidates: list[Path] = []
    for candidate in candidates:
        if candidate not in unique_candidates:
            unique_candidates.append(candidate)
    matches = [
        candidate for candidate in unique_candidates
        if under(candidate, roots) and candidate.is_file() and not candidate.is_symlink()
    ]
    if len(matches) != 1:
        errors.append({
            "code": "EVIDENCE_FILE", "path": f"{label}.path",
            "message": "must resolve to exactly one existing non-symlink file inside the trusted roots",
        })
        return None
    path = matches[0]
    digest = value.get("sha256")
    if not is_sha(digest):
        errors.append({"code": "SHA256_FORMAT", "path": f"{label}.sha256", "message": "must be a SHA-256 digest"})
    else:
        try:
            actual = sha256_file(path)
        except OSError as exc:
            errors.append({"code": "EVIDENCE_READ", "path": f"{label}.sha256", "message": f"unable to read evidence bytes: {exc}"})
        else:
            if actual != digest:
                errors.append({"code": "SHA256_MISMATCH", "path": f"{label}.sha256", "message": "evidence bytes do not match the digest"})
    return path


def load_json_object(path: Path, label: str, errors: list[dict[str, str]]) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        errors.append({"code": "JSON_RECORD", "path": label, "message": str(exc)})
        return None
    if not isinstance(value, dict):
        errors.append({"code": "JSON_RECORD", "path": label, "message": "record root must be an object"})
        return None
    return value


def normalized_text_sha256(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).strip().encode("utf-8")
    return hashlib.sha256(normalized).hexdigest()


def requests_account_check(value: Any) -> bool:
    if not nonempty(value):
        return False
    compact = re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value)).strip())
    compact = re.sub(r"[.。！!]+$", "", compact)
    return ACCOUNT_CHECK_SUFFIX.search(compact) is not None


def validate_creator_read_v4(
    source: Path,
    descriptor: Any,
    roots: list[Path],
    manifest: dict[str, Any] | None,
    manifest_bindings: dict[str, dict[str, Any]],
    authorization: dict[str, Any] | None,
    errors: list[dict[str, str]],
) -> dict[str, dict[str, Any]]:
    """Validate an existing creator-read binding; never perform a new identity read."""

    receipt_path = verify_artifact(source, descriptor, "$.creator_read_receipt", roots, errors)
    if receipt_path is None:
        return {}
    receipt = load_json_object(receipt_path, "$.creator_read_receipt.data", errors)
    if receipt is None or not exact(receipt, CREATOR_READ_KEYS, "$.creator_read_receipt.data", errors):
        return {}
    if receipt.get("schema_version") != "baishang-platform-creator-read-receipt.v4":
        errors.append({
            "code": "CREATOR_READ_SCHEMA", "path": "$.creator_read_receipt.data.schema_version",
            "message": "new publish evidence requires creator-read receipt v4",
        })
    if receipt.get("package_id") != (manifest or {}).get("package_id"):
        errors.append({"code": "CREATOR_READ_PACKAGE", "path": "$.creator_read_receipt.data.package_id", "message": "does not bind the approved manifest package"})
    if manifest is None or receipt.get("manifest_digest") != canonical_digest(manifest):
        errors.append({"code": "CREATOR_READ_MANIFEST", "path": "$.creator_read_receipt.data.manifest_digest", "message": "does not bind the canonical approved manifest"})
    if receipt.get("state") != "VERIFIED":
        errors.append({"code": "CREATOR_READ_STATE", "path": "$.creator_read_receipt.data.state", "message": "must be VERIFIED"})
    for key in ("read_id", "session_call_id", "session_root_call_id", "approval_channel"):
        if not nonempty(receipt.get(key)):
            errors.append({"code": "CREATOR_READ_BINDING", "path": f"$.creator_read_receipt.data.{key}", "message": "must be non-empty"})
    if not is_sha(receipt.get("preflight_binding_digest")):
        errors.append({"code": "CREATOR_READ_BINDING", "path": "$.creator_read_receipt.data.preflight_binding_digest", "message": "must be a SHA-256 digest"})
    receipt_observed = parse_time(receipt.get("observed_at"))
    if receipt_observed is None:
        errors.append({"code": "CREATOR_READ_TIME", "path": "$.creator_read_receipt.data.observed_at", "message": "must be a timezone-aware ISO timestamp"})

    identity = receipt.get("identity_check")
    mode: str | None = None
    if exact(identity, CREATOR_IDENTITY_KEYS, "$.creator_read_receipt.data.identity_check", errors):
        mode = identity.get("mode") if isinstance(identity.get("mode"), str) else None
        authorization_text = authorization.get("authorization_text") if isinstance(authorization, dict) else None
        if mode == "SKIPPED_BY_DEFAULT":
            if identity != {
                "mode": "SKIPPED_BY_DEFAULT", "state": "SKIPPED_BY_POLICY",
                "intent_id": None, "authorization_text_sha256": None, "claimed_at": None,
            }:
                errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": "$.creator_read_receipt.data.identity_check", "message": "default mode must be the exact SKIPPED_BY_POLICY record"})
            if requests_account_check(authorization_text):
                errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": "$.approval_record.data.one_time_authorization.authorization_text", "message": "an explicit account-check suffix cannot be downgraded to default skip"})
        elif mode == "EXPLICIT_SINGLE_USE":
            if identity.get("state") != "CLAIMED_ONCE" or not isinstance(identity.get("intent_id"), str) or not ACCOUNT_CHECK_INTENT.fullmatch(identity["intent_id"]):
                errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": "$.creator_read_receipt.data.identity_check", "message": "explicit mode must bind one claimed human account-check intent"})
            if not is_sha(identity.get("authorization_text_sha256")):
                errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": "$.creator_read_receipt.data.identity_check.authorization_text_sha256", "message": "must be a SHA-256 digest"})
            if not nonempty(authorization_text) or identity.get("authorization_text_sha256") != normalized_text_sha256(authorization_text):
                errors.append({"code": "CREATOR_READ_AUTHORITY", "path": "$.creator_read_receipt.data.identity_check.authorization_text_sha256", "message": "does not bind the approved direct-human instruction"})
            if not requests_account_check(authorization_text):
                errors.append({"code": "CREATOR_READ_AUTHORITY", "path": "$.approval_record.data.one_time_authorization.authorization_text", "message": "explicit creator-read requires the approved direct-human account-check suffix"})
            claimed_at = parse_time(identity.get("claimed_at"))
            if claimed_at is None or receipt_observed is None or claimed_at > receipt_observed:
                errors.append({"code": "CREATOR_READ_CAUSAL_ORDER", "path": "$.creator_read_receipt.data.identity_check.claimed_at", "message": "claim must be timezone-aware and no later than creator-read observation"})
        else:
            errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": "$.creator_read_receipt.data.identity_check.mode", "message": "must be SKIPPED_BY_DEFAULT or EXPLICIT_SINGLE_USE"})

    receipt_platforms = receipt.get("platforms")
    if not isinstance(receipt_platforms, dict) or set(receipt_platforms) != set(PLATFORMS):
        errors.append({"code": "CREATOR_READ_PLATFORM_SET", "path": "$.creator_read_receipt.data.platforms", "message": "must contain exactly the three supported platforms"})
        receipt_platforms = receipt_platforms if isinstance(receipt_platforms, dict) else {}

    bindings: dict[str, dict[str, Any]] = {}
    for platform in PLATFORMS:
        row = receipt_platforms.get(platform)
        label = f"$.creator_read_receipt.data.platforms.{platform}"
        if not exact(row, CREATOR_PLATFORM_KEYS, label, errors):
            continue
        manifest_binding = manifest_bindings.get(platform, {})
        manifest_account = manifest_binding.get("account")
        explicit = mode == "EXPLICIT_SINGLE_USE"
        expected_target_mode = "EXACT_EXPECTED_ACCOUNT" if explicit else "CURRENT_AUTHENTICATED_SESSION"
        expected_identity_state = "MATCHED" if explicit else "SKIPPED_BY_POLICY"
        expected_claim = manifest_account if explicit else CURRENT_AUTHENTICATED_SESSION
        if row.get("account") != manifest_account:
            errors.append({"code": "CREATOR_READ_ACCOUNT_METADATA", "path": f"{label}.account", "message": "does not equal manifest account metadata"})
        if row.get("target_account_mode") != expected_target_mode or row.get("identity_match_state") != expected_identity_state or row.get("account_claim_key") != expected_claim:
            errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": label, "message": "platform account policy does not match creator-read mode"})
        if row.get("account_verified") is not explicit:
            errors.append({"code": "CREATOR_READ_ACCOUNT_POLICY", "path": f"{label}.account_verified", "message": "must be true only for explicit single-use identity matching"})
        if row.get("session_verified") is not True or row.get("operator_verified") is not True:
            errors.append({"code": "CREATOR_READ_SESSION", "path": label, "message": "session and operator permission must both be verified"})
        if row.get("duplicate_found") is not False:
            errors.append({"code": "CREATOR_READ_DUPLICATE", "path": f"{label}.duplicate_found", "message": "must be false"})
        if row.get("candidate_asset_sha256") != manifest_binding.get("video_sha256") or row.get("work_match") != manifest_binding.get("work_match"):
            errors.append({"code": "CREATOR_READ_CONTENT_BINDING", "path": label, "message": "candidate asset or work match drifted from the approved manifest"})

        creator_evidence = row.get("evidence")
        if exact(creator_evidence, CREATOR_EVIDENCE_KEYS, f"{label}.evidence", errors):
            evidence_at = parse_time(creator_evidence.get("observed_at"))
            if evidence_at is None:
                errors.append({"code": "CREATOR_READ_TIME", "path": f"{label}.evidence.observed_at", "message": "must be timezone-aware"})
            elif receipt_observed is not None and evidence_at > receipt_observed:
                errors.append({"code": "CREATOR_READ_CAUSAL_ORDER", "path": f"{label}.evidence.observed_at", "message": "platform observation must be no later than the creator-read receipt"})
            evidence_path = verify_bound_reference(
                receipt_path,
                {"path": creator_evidence.get("path"), "sha256": creator_evidence.get("sha256")},
                f"{label}.evidence", roots, errors,
            )
            if evidence_path is not None:
                evidence_record = load_json_object(evidence_path, f"{label}.evidence.data", errors)
                if evidence_record is not None and exact(evidence_record, CREATOR_EVIDENCE_FILE_KEYS, f"{label}.evidence.data", errors):
                    snapshot = evidence_record.get("snapshot")
                    if evidence_record.get("schema_version") != "baishang-platform-read-evidence.v1" or evidence_record.get("platform") != platform or evidence_record.get("origin") != row.get("origin") or evidence_record.get("account") != row.get("account") or evidence_record.get("observed_at") != creator_evidence.get("observed_at") or not isinstance(snapshot, dict):
                        errors.append({"code": "CREATOR_READ_EVIDENCE_DRIFT", "path": f"{label}.evidence.data", "message": "does not bind the creator-read platform row"})
                    elif mode == "SKIPPED_BY_DEFAULT" and (
                        snapshot.get("identity_check_mode") != "SKIPPED_BY_DEFAULT"
                        or snapshot.get("identity_check_performed") is not False
                        or snapshot.get("identity_surface_visited") is not False
                    ):
                        errors.append({"code": "CREATOR_READ_IDENTITY_SKIP_PROOF", "path": f"{label}.evidence.data.snapshot", "message": "default creator-read must prove zero identity reads"})
                    elif mode == "EXPLICIT_SINGLE_USE" and (
                        snapshot.get("identity_check_mode") != "EXPLICIT_SINGLE_USE"
                        or snapshot.get("identity_check_performed") is not True
                        or not isinstance(snapshot.get("identity_surface_visited"), bool)
                    ):
                        errors.append({"code": "CREATOR_READ_IDENTITY_MATCH_PROOF", "path": f"{label}.evidence.data.snapshot", "message": "explicit creator-read must contain its earlier one-shot identity-check proof"})

        bindings[platform] = {
            "creator_read_mode": mode,
            "target_account_mode": expected_target_mode,
            "identity_match_state": expected_identity_state,
            "account_claim_key": expected_claim,
            "manifest_account": manifest_account,
            "read_id": receipt.get("read_id"),
        }
    return bindings


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("evidence")
    parser.add_argument("--max-age-hours", type=float, default=168.0)
    parser.add_argument("--candidate-window-hours", type=float, default=2.0)
    parser.add_argument("--trusted-read-root", action="append", default=[])
    args = parser.parse_args()

    source = Path(args.evidence).expanduser().resolve()
    read_roots = [source.parent] + [Path(value).expanduser().resolve() for value in args.trusted_read_root]
    errors: list[dict[str, str]] = []
    try:
        data = json.loads(source.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        result = {
            "valid": False,
            "decision": "VERIFICATION_BLOCKED",
            "performs_external_writes": False,
            "errors": [{"code": "INVALID_JSON", "path": "$", "message": str(exc)}],
        }
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2

    if not isinstance(data, dict):
        result = {
            "valid": False,
            "decision": "VERIFICATION_BLOCKED",
            "performs_external_writes": False,
            "errors": [{"code": "INVALID_ROOT", "path": "$", "message": "root must be an object"}],
        }
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2

    schema_version = data.get("schema_version")
    evidence_v2 = schema_version == "video-ip-publish-evidence.v2"
    exact(data, ROOT_KEYS_V2 if evidence_v2 else ROOT_KEYS_V1, "$", errors)
    if schema_version not in {"video-ip-publish-evidence.v1", "video-ip-publish-evidence.v2"}:
        errors.append({"code": "SCHEMA_VERSION", "path": "$.schema_version", "message": "expected video-ip-publish-evidence.v1 or video-ip-publish-evidence.v2"})
    if not nonempty(data.get("package_id")):
        errors.append({"code": "PACKAGE_ID", "path": "$.package_id", "message": "must be non-empty"})

    manifest_path = verify_artifact(source, data.get("approved_manifest"), "$.approved_manifest", read_roots, errors)
    approval_path = verify_artifact(source, data.get("approval_record"), "$.approval_record", read_roots, errors)
    manifest: dict[str, Any] | None = None
    if manifest_path is not None:
        try:
            loaded = json.loads(manifest_path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
            if isinstance(loaded, dict):
                manifest = loaded
            else:
                errors.append({"code": "MANIFEST_RECORD", "path": "$.approved_manifest", "message": "manifest root must be an object"})
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
            errors.append({"code": "MANIFEST_RECORD", "path": "$.approved_manifest", "message": str(exc)})
    manifest_bindings: dict[str, dict[str, Any]] = {}
    if manifest is not None and manifest_path is not None:
        exact(manifest, MANIFEST_KEYS_V2 if evidence_v2 else MANIFEST_KEYS_V1, "$.approved_manifest.data", errors)
        if evidence_v2 and manifest.get("schema_version") != "tri-platform-package.v2":
            errors.append({"code": "MANIFEST_SCHEMA", "path": "$.approved_manifest.data.schema_version", "message": "publish evidence v2 requires tri-platform-package.v2"})
        if manifest.get("package_id") != data.get("package_id"):
            errors.append({"code": "MANIFEST_PACKAGE", "path": "$.approved_manifest", "message": "manifest package_id does not match"})
        video = manifest.get("video")
        verify_artifact(manifest_path, video, "$.approved_manifest.data.video", read_roots, errors)
        qc_name = "packaging_qc" if evidence_v2 else "qc"
        qc = manifest.get(qc_name)
        if exact(qc, QC_KEYS, f"$.approved_manifest.data.{qc_name}", errors):
            if qc.get("status") != "PASS":
                errors.append({"code": "MANIFEST_QC", "path": f"$.approved_manifest.data.{qc_name}.status", "message": "must be PASS"})
            verify_artifact(manifest_path, qc.get("report"), f"$.approved_manifest.data.{qc_name}.report", read_roots, errors)
        if evidence_v2:
            content_gate = manifest.get("content_gate")
            if not isinstance(content_gate, dict) or content_gate.get("publish_state") not in {"READY", "EXCEPTION_APPROVAL_REQUIRED"}:
                errors.append({"code": "MANIFEST_CONTENT_GATE", "path": "$.approved_manifest.data.content_gate.publish_state", "message": "must be READY or EXCEPTION_APPROVAL_REQUIRED"})
        manifest_platforms = manifest.get("platforms")
        if not isinstance(manifest_platforms, dict) or set(manifest_platforms) != set(PLATFORMS):
            errors.append({"code": "MANIFEST_PLATFORM_SET", "path": "$.approved_manifest.data.platforms", "message": "must contain exactly the three supported platforms"})
            manifest_platforms = manifest_platforms if isinstance(manifest_platforms, dict) else {}
        video_sha = video.get("sha256") if isinstance(video, dict) else None
        for platform in PLATFORMS:
            platform_data = manifest_platforms.get(platform)
            label = f"$.approved_manifest.data.platforms.{platform}"
            expected_manifest_platform_keys = MANIFEST_PLATFORM_KEYS_V2 if evidence_v2 else MANIFEST_PLATFORM_KEYS_V1
            if not exact(platform_data, expected_manifest_platform_keys, label, errors):
                continue
            account_name = platform_data.get("account")
            if not nonempty(account_name):
                errors.append({"code": "MANIFEST_ACCOUNT", "path": f"{label}.account", "message": "must be non-empty"})
            intent = platform_data.get("publish_intent")
            replace_target = platform_data.get("replace_target")
            if not isinstance(intent, str) or intent not in {"NEW", "REPLACE"}:
                errors.append({"code": "MANIFEST_INTENT", "path": f"{label}.publish_intent", "message": "must be NEW or REPLACE"})
            if intent == "REPLACE" and not nonempty(replace_target):
                errors.append({"code": "MANIFEST_REPLACE_TARGET", "path": f"{label}.replace_target", "message": "REPLACE requires a target"})
            if intent == "NEW" and (not isinstance(replace_target, str) or replace_target.strip()):
                errors.append({"code": "MANIFEST_REPLACE_TARGET", "path": f"{label}.replace_target", "message": "NEW requires an empty target"})
            if not nonempty(platform_data.get("schedule")):
                errors.append({"code": "MANIFEST_SCHEDULE", "path": f"{label}.schedule", "message": "must be non-empty"})
            if evidence_v2 and platform_data.get("aigc_disclosure") != "PLATFORM_UI_REQUIRED":
                errors.append({"code": "MANIFEST_AIGC_DISCLOSURE", "path": f"{label}.aigc_disclosure", "message": "must be PLATFORM_UI_REQUIRED"})

            work_match = platform_data.get("work_match")
            if exact(work_match, WORK_MATCH_KEYS, f"{label}.work_match", errors):
                match_mode = work_match.get("mode")
                if not isinstance(match_mode, str) or match_mode not in {"title_contains", "description_contains"}:
                    errors.append({"code": "MANIFEST_MATCH_MODE", "path": f"{label}.work_match.mode", "message": "invalid work match mode"})
                if not nonempty(work_match.get("text")):
                    errors.append({"code": "MANIFEST_MATCH_TEXT", "path": f"{label}.work_match.text", "message": "must be non-empty"})

            covers = platform_data.get("covers")
            cover_hashes: dict[str, Any] = {}
            if exact(covers, COVER_KEYS, f"{label}.covers", errors):
                for variant in sorted(COVER_KEYS):
                    verify_artifact(manifest_path, covers.get(variant), f"{label}.covers.{variant}", read_roots, errors)
                    value = covers.get(variant)
                    cover_hashes[variant] = value.get("sha256") if isinstance(value, dict) else None

            copy_value = platform_data.get("copy")
            copy_digest: str | None = None
            copy_text: str | None = None
            if isinstance(copy_value, dict) and set(copy_value) == {"inline"}:
                copy_text = copy_value.get("inline")
                if nonempty(copy_text):
                    copy_digest = hashlib.sha256(copy_text.strip().encode("utf-8")).hexdigest()
                else:
                    errors.append({"code": "MANIFEST_COPY", "path": f"{label}.copy.inline", "message": "must be non-empty"})
            elif isinstance(copy_value, dict) and set(copy_value) == EVIDENCE_KEYS:
                copy_path = verify_artifact(manifest_path, copy_value, f"{label}.copy", read_roots, errors)
                copy_digest = copy_value.get("sha256") if is_sha(copy_value.get("sha256")) else None
                if copy_path is not None:
                    try:
                        copy_text = copy_path.read_text(encoding="utf-8")
                    except (OSError, UnicodeDecodeError) as exc:
                        errors.append({"code": "MANIFEST_COPY", "path": f"{label}.copy.path", "message": str(exc)})
            else:
                errors.append({"code": "MANIFEST_COPY", "path": f"{label}.copy", "message": "must contain exactly inline or path and sha256"})
            if isinstance(work_match, dict) and nonempty(work_match.get("text")) and nonempty(copy_text) and work_match.get("text").strip() not in copy_text:
                errors.append({"code": "MANIFEST_MATCH_COPY", "path": f"{label}.work_match.text", "message": "approved work match text must occur in approved copy"})

            manifest_bindings[platform] = {
                "account": account_name,
                "video_sha256": video_sha,
                "cover_sha256s": cover_hashes,
                "copy_sha256": copy_digest,
                "publish_intent": intent,
                "replace_target": replace_target,
                "work_match": work_match,
            }

    approval: dict[str, Any] | None = None
    if approval_path is not None:
        try:
            loaded = json.loads(approval_path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
            if isinstance(loaded, dict):
                approval = loaded
            else:
                errors.append({"code": "APPROVAL_RECORD", "path": "$.approval_record", "message": "approval record root must be an object"})
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
            errors.append({"code": "APPROVAL_RECORD", "path": "$.approval_record", "message": str(exc)})
    if approval is not None:
        exact(approval, APPROVAL_KEYS_V2 if evidence_v2 else APPROVAL_KEYS_V1, "$.approval_record.data", errors)
        if not nonempty(approval.get("approval_id")):
            errors.append({"code": "APPROVAL_ID", "path": "$.approval_record.data.approval_id", "message": "must be non-empty"})
        if approval.get("package_id") != data.get("package_id"):
            errors.append({"code": "APPROVAL_PACKAGE", "path": "$.approval_record", "message": "approval package_id does not match"})
        if manifest is None or approval.get("package_digest") != canonical_digest(manifest):
            errors.append({"code": "APPROVAL_MANIFEST", "path": "$.approval_record", "message": "approval package digest does not bind the canonical approved manifest"})
        targets = approval.get("targets")
        manifest_platforms = manifest.get("platforms") if isinstance(manifest, dict) else None
        if not isinstance(targets, dict) or set(targets) != set(PLATFORMS) or targets != manifest_platforms:
            errors.append({"code": "APPROVAL_TARGETS", "path": "$.approval_record.data.targets", "message": "must exactly equal the approved manifest platform objects"})
        authorization = approval.get("one_time_authorization")
        if exact(authorization, AUTHORIZATION_KEYS, "$.approval_record.data.one_time_authorization", errors):
            if authorization.get("granted") is not True or authorization.get("scope") != "SINGLE_USE":
                errors.append({"code": "APPROVAL_SCOPE", "path": "$.approval_record.data.one_time_authorization", "message": "must be granted for SINGLE_USE"})
            if not nonempty(authorization.get("authorization_id")) or not nonempty(authorization.get("authorization_text")):
                errors.append({"code": "APPROVAL_AUTHORITY", "path": "$.approval_record.data.one_time_authorization", "message": "authorization id and human text are required"})
            if parse_time(authorization.get("authorized_at")) is None:
                errors.append({"code": "APPROVAL_TIME", "path": "$.approval_record.data.one_time_authorization.authorized_at", "message": "must be a timezone-aware ISO timestamp"})
            if not isinstance(authorization.get("consumed"), bool):
                errors.append({"code": "APPROVAL_CONSUMPTION", "path": "$.approval_record.data.one_time_authorization.consumed", "message": "must be boolean"})

    creator_read_bindings: dict[str, dict[str, Any]] = {}
    if evidence_v2:
        creator_read_bindings = validate_creator_read_v4(
            source,
            data.get("creator_read_receipt"),
            read_roots,
            manifest,
            manifest_bindings,
            approval.get("one_time_authorization") if isinstance(approval, dict) else None,
            errors,
        )

    platforms = data.get("platforms")
    platform_results: dict[str, dict[str, Any]] = {}
    if not isinstance(platforms, dict) or set(platforms) != set(PLATFORMS):
        errors.append({
            "code": "PLATFORM_SET",
            "path": "$.platforms",
            "message": "must contain exactly douyin, wechat_channels and kuaishou",
        })
        platforms = platforms if isinstance(platforms, dict) else {}
    global_errors = list(errors)

    now = datetime.now(timezone.utc)
    max_age = timedelta(hours=max(0.0, args.max_age_hours))
    for platform in PLATFORMS:
        item = platforms.get(platform)
        prefix = f"$.platforms.{platform}"
        item_errors: list[dict[str, str]] = []
        if not exact(item, PLATFORM_BASE_KEYS, prefix, item_errors):
            platform_results[platform] = {"status": "VERIFICATION_BLOCKED", "errors": global_errors + item_errors}
            errors.extend(item_errors)
            continue
        binding = manifest_bindings.get(platform)
        if not isinstance(binding, dict):
            item_errors.append({"code": "MANIFEST_BINDING", "path": prefix, "message": "approved manifest did not yield a valid platform binding"})
            binding = {}

        account = item.get("account")
        account_policy_result: dict[str, Any] = {
            "mode": "LEGACY_REQUIRED" if not evidence_v2 else None,
            "target_account_mode": "EXACT_EXPECTED_ACCOUNT" if not evidence_v2 else None,
            "identity_match_state": "MATCHED" if not evidence_v2 else None,
            "account_reference": None,
            "manifest_account_match": True if not evidence_v2 else None,
            "post_publish_identity_read_performed": False if evidence_v2 else None,
        }
        if evidence_v2:
            creator_binding = creator_read_bindings.get(platform, {})
            if exact(account, ACCOUNT_V2_KEYS, f"{prefix}.account", item_errors):
                for field in ("creator_read_mode", "target_account_mode", "identity_match_state", "account_claim_key"):
                    if account.get(field) != creator_binding.get(field):
                        item_errors.append({"code": "ACCOUNT_POLICY_BINDING", "path": f"{prefix}.account.{field}", "message": "does not equal the bound creator-read v4 policy"})
                if account.get("post_publish_identity_read_performed") is not False:
                    item_errors.append({"code": "POST_PUBLISH_IDENTITY_READ_FORBIDDEN", "path": f"{prefix}.account.post_publish_identity_read_performed", "message": "publication verification must not repeat account identity reads"})
                creator_mode = creator_binding.get("creator_read_mode")
                if creator_mode == "SKIPPED_BY_DEFAULT":
                    if account.get("expected") is not None or account.get("observed") != CURRENT_AUTHENTICATED_SESSION or account.get("stable_ref_match") is not None:
                        item_errors.append({"code": "DEFAULT_ACCOUNT_CLAIM_FORBIDDEN", "path": f"{prefix}.account", "message": "default mode must not claim the manifest account was observed or matched"})
                    account_policy_result.update({
                        "mode": "SKIPPED_BY_DEFAULT",
                        "target_account_mode": "CURRENT_AUTHENTICATED_SESSION",
                        "identity_match_state": "SKIPPED_BY_POLICY",
                        "account_reference": CURRENT_AUTHENTICATED_SESSION,
                        "manifest_account_match": None,
                    })
                elif creator_mode == "EXPLICIT_SINGLE_USE":
                    manifest_account = creator_binding.get("manifest_account")
                    if account.get("expected") != manifest_account or account.get("observed") != manifest_account or account.get("stable_ref_match") is not True:
                        item_errors.append({"code": "EXPLICIT_ACCOUNT_BINDING", "path": f"{prefix}.account", "message": "must reuse the existing creator-read exact match without a new identity read"})
                    account_policy_result.update({
                        "mode": "EXPLICIT_SINGLE_USE",
                        "target_account_mode": "EXACT_EXPECTED_ACCOUNT",
                        "identity_match_state": "MATCHED",
                        "account_reference": manifest_account,
                        "manifest_account_match": True,
                    })
                else:
                    item_errors.append({"code": "ACCOUNT_POLICY_BINDING", "path": f"{prefix}.account.creator_read_mode", "message": "creator-read v4 policy is unavailable"})
        elif exact(account, ACCOUNT_V1_KEYS, f"{prefix}.account", item_errors):
            if not nonempty(account.get("expected")) or not nonempty(account.get("observed")):
                item_errors.append({"code": "ACCOUNT", "path": f"{prefix}.account", "message": "expected and observed account names are required"})
            elif account.get("expected").strip() != account.get("observed").strip():
                item_errors.append({"code": "ACCOUNT_MISMATCH", "path": f"{prefix}.account", "message": "observed account does not match expected account"})
            if account.get("expected") != binding.get("account"):
                item_errors.append({"code": "MANIFEST_ACCOUNT", "path": f"{prefix}.account.expected", "message": "expected account is not the account approved in the manifest"})
            if account.get("stable_ref_match") is not True:
                item_errors.append({"code": "ACCOUNT_REF", "path": f"{prefix}.account.stable_ref_match", "message": "stable account reference did not match"})
            account_policy_result["account_reference"] = account.get("observed")

        content = item.get("content")
        if exact(content, CONTENT_KEYS, f"{prefix}.content", item_errors):
            for key in CONTENT_KEYS - {"cover_variant"}:
                if not is_sha(content.get(key)):
                    item_errors.append({"code": "SHA256_FORMAT", "path": f"{prefix}.content.{key}", "message": "must be a SHA-256 digest"})
            if content.get("expected_video_sha256") != binding.get("video_sha256"):
                item_errors.append({"code": "MANIFEST_VIDEO", "path": f"{prefix}.content.expected_video_sha256", "message": "expected video digest is not the approved manifest video"})
            if content.get("expected_video_sha256") != content.get("observed_video_sha256"):
                item_errors.append({"code": "VIDEO_MISMATCH", "path": f"{prefix}.content", "message": "observed video digest differs from approved video"})
            cover_variant = content.get("cover_variant")
            approved_cover = (
                binding.get("cover_sha256s", {}).get(cover_variant)
                if isinstance(cover_variant, str) and isinstance(binding.get("cover_sha256s"), dict)
                else None
            )
            if not isinstance(cover_variant, str) or cover_variant not in COVER_KEYS or content.get("expected_cover_sha256") != approved_cover:
                item_errors.append({"code": "MANIFEST_COVER", "path": f"{prefix}.content.expected_cover_sha256", "message": "cover variant or digest is not the approved manifest cover"})
            if content.get("expected_cover_sha256") != content.get("observed_cover_sha256"):
                item_errors.append({"code": "COVER_MISMATCH", "path": f"{prefix}.content", "message": "observed cover digest differs from approved cover"})
            if content.get("expected_copy_sha256") != binding.get("copy_sha256"):
                item_errors.append({"code": "MANIFEST_COPY", "path": f"{prefix}.content.expected_copy_sha256", "message": "expected copy digest is not derived from the approved manifest copy"})
            if content.get("expected_copy_sha256") != content.get("observed_copy_sha256"):
                item_errors.append({"code": "COPY_MISMATCH", "path": f"{prefix}.content", "message": "observed copy digest differs from approved copy"})

        intent = item.get("publish_intent")
        if not isinstance(intent, str) or intent not in {"NEW", "REPLACE"}:
            item_errors.append({"code": "PUBLISH_INTENT", "path": f"{prefix}.publish_intent", "message": "must be NEW or REPLACE"})
        if intent == "REPLACE" and not nonempty(item.get("replace_target")):
            item_errors.append({"code": "REPLACE_TARGET", "path": f"{prefix}.replace_target", "message": "REPLACE requires a stable target reference"})
        if intent == "NEW" and str(item.get("replace_target", "")).strip():
            item_errors.append({"code": "REPLACE_TARGET", "path": f"{prefix}.replace_target", "message": "NEW must not carry a replace target"})
        if intent != binding.get("publish_intent") or str(item.get("replace_target", "")).strip() != str(binding.get("replace_target", "")).strip():
            item_errors.append({"code": "MANIFEST_INTENT", "path": f"{prefix}.publish_intent", "message": "publish intent or replace target is not the approved manifest value"})

        candidate = item.get("candidate_match")
        if exact(candidate, CANDIDATE_KEYS, f"{prefix}.candidate_match", item_errors):
            mode = candidate.get("mode")
            if not isinstance(mode, str) or mode not in {"title_contains", "description_contains"}:
                item_errors.append({"code": "MATCH_MODE", "path": f"{prefix}.candidate_match.mode", "message": "must be title_contains or description_contains"})
            expected_text = candidate.get("expected_text")
            observed_text = candidate.get("observed_text")
            approved_match = binding.get("work_match") if isinstance(binding.get("work_match"), dict) else {}
            if mode != approved_match.get("mode") or expected_text != approved_match.get("text"):
                item_errors.append({"code": "MANIFEST_WORK_MATCH", "path": f"{prefix}.candidate_match", "message": "candidate mode and expected text must equal the approved manifest work_match"})
            if not nonempty(expected_text) or not nonempty(observed_text):
                item_errors.append({"code": "MATCH_TEXT", "path": f"{prefix}.candidate_match", "message": "expected and observed match text are required"})
            elif str(expected_text).strip() not in str(observed_text):
                item_errors.append({"code": "WORK_TEXT_MISMATCH", "path": f"{prefix}.candidate_match", "message": "expected title or description is not present in the observed work"})
            submitted = parse_time(candidate.get("submitted_at"))
            created = parse_time(candidate.get("observed_created_at"))
            if submitted is None or created is None:
                item_errors.append({"code": "MATCH_TIME", "path": f"{prefix}.candidate_match", "message": "submitted_at and observed_created_at must be timezone-aware ISO timestamps"})
            elif abs((created.astimezone(timezone.utc) - submitted.astimezone(timezone.utc)).total_seconds()) > max(0.0, args.candidate_window_hours) * 3600:
                item_errors.append({"code": "WORK_TIME_MISMATCH", "path": f"{prefix}.candidate_match", "message": "observed work is outside the allowed submission-time window"})

        duplicate = item.get("duplicate_check")
        if exact(duplicate, DUPLICATE_KEYS, f"{prefix}.duplicate_check", item_errors):
            if duplicate.get("performed") is not True:
                item_errors.append({"code": "DUPLICATE_CHECK", "path": f"{prefix}.duplicate_check.performed", "message": "duplicate check is required"})
            if duplicate.get("duplicate_found") is not False:
                item_errors.append({"code": "DUPLICATE_FOUND", "path": f"{prefix}.duplicate_check.duplicate_found", "message": "duplicate or unknown duplicate state blocks verification"})

        if item.get("management_page_accessible") is not True:
            item_errors.append({"code": "MANAGEMENT_PAGE", "path": f"{prefix}.management_page_accessible", "message": "creator management page must be accessible"})

        observed = parse_time(item.get("observed_at"))
        if observed is None:
            item_errors.append({"code": "OBSERVED_AT", "path": f"{prefix}.observed_at", "message": "must be a timezone-aware ISO timestamp"})
        else:
            age = now - observed.astimezone(timezone.utc)
            if age < timedelta(minutes=-5):
                item_errors.append({"code": "FUTURE_EVIDENCE", "path": f"{prefix}.observed_at", "message": "observation timestamp is in the future"})
            elif age > max_age:
                item_errors.append({"code": "STALE_EVIDENCE", "path": f"{prefix}.observed_at", "message": "observation is older than the allowed evidence age"})

        state = item.get("platform_state")
        state_valid = isinstance(state, str) and state in ALL_STATES
        if not state_valid:
            item_errors.append({"code": "PLATFORM_STATE", "path": f"{prefix}.platform_state", "message": "state is not in the normalized allowlist"})
        if state_valid and state in FINAL_STATES and not nonempty(item.get("work_id")):
            item_errors.append({"code": "WORK_ID", "path": f"{prefix}.work_id", "message": "final state requires a stable work reference"})

        evidence_items = item.get("evidence")
        if not isinstance(evidence_items, list) or not evidence_items:
            item_errors.append({"code": "EVIDENCE", "path": f"{prefix}.evidence", "message": "at least one evidence artifact is required"})
        else:
            for index, evidence in enumerate(evidence_items):
                label = f"{prefix}.evidence[{index}]"
                verify_artifact(source, evidence, label, read_roots, item_errors)

        combined_errors = global_errors + item_errors
        if combined_errors:
            normalized = "VERIFICATION_BLOCKED"
        elif state_valid and state in FINAL_STATES:
            normalized = "PUBLISHED_VERIFIED"
        elif state_valid and state in TERMINAL_FAILURE_STATES:
            normalized = state
        elif state == "DRAFT":
            normalized = "DRAFT"
        else:
            normalized = "SUBMITTED_NOT_FINAL"
        platform_results[platform] = {
            "status": normalized,
            "platform_state": state,
            "account_policy": account_policy_result,
            "errors": combined_errors,
        }
        errors.extend(item_errors)

    all_verified = (
        not errors
        and set(platform_results) == set(PLATFORMS)
        and all(value.get("status") == "PUBLISHED_VERIFIED" for value in platform_results.values())
    )
    result = {
        "valid": not errors,
        "decision": "PUBLISHED_VERIFIED" if all_verified else "VERIFICATION_INCOMPLETE",
        "evidence_schema_version": schema_version,
        "legacy_read_only": schema_version == "video-ip-publish-evidence.v1",
        "all_platforms_verified": all_verified,
        "platforms": platform_results,
        "performs_external_writes": False,
        "performs_browser_actions": False,
        "errors": errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if all_verified else 2


if __name__ == "__main__":
    sys.exit(main())
