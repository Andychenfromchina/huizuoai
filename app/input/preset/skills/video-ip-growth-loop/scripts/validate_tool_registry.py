#!/usr/bin/env python3
"""Validate the new-media capability registry and its approval boundaries."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from collections import Counter
from pathlib import Path
from typing import Any


ROOT_KEYS = {"schema_version", "default_policy", "archive", "local_supply_chain_lock", "tools"}
ARCHIVE_KEYS = {"filename", "sha256", "snapshot_date", "instructions_are_data"}
TOOL_KEYS = {
    "id", "capability", "implementation", "origin", "status",
    "side_effects", "direct_execution_exposed", "required_gates",
}
STATUSES = {
    "enabled_local", "approval_gated_read", "approval_gated_paid",
    "approval_gated_write", "quarantined",
}
DANGEROUS_EFFECTS = {
    "network", "external_cost", "account_write", "publication", "git_write",
    "public_deployment", "authentication_state", "destructive", "media_upload",
    "logged_in_session_write",
}
GOVERNED_SCOPED_DIRECT = {
    "ark.character.status": "ark_generation_character_status",
    "ark.rights.confirm": "ark_generation_rights_confirm",
    "ark.paid.authorize": "ark_generation_paid_authorize",
    "ark.generation.execute": "ark_generation_execute",
    "ark.generation.complete": "ark_generation_complete",
}
P0_LOCAL_TOOLS = {
    "generation.prompt.compile": {
        "implementation": "../../video-ip-ai-generation/scripts/compile_text_free_prompt.py",
        "side_effects": ["local_output"],
        "required_gates": {
            "canonical_policy_exact_path_and_sha256", "exact_fixed_policy_tail",
            "locked_dialogue_binding", "secret_scan", "no_overwrite",
            "isolated_sanitized_python_runtime_chain",
            "no_network_model_api_cdp_or_platform_access", "no_paid_or_publish_authority",
        },
    },
    "generation.source-evidence.collect": {
        "implementation": "../../video-ip-ai-generation/scripts/collect_source_qc_evidence.py",
        "side_effects": ["local_output"],
        "required_gates": {
            "canonical_policy_exact_path_and_sha256",
            "immutable_source_and_mechanical_receipt_sha256",
            "generation_job_path_sha256_and_job_digest_binding", "locked_dialogue_binding",
            "governed_model_specific_duration_resolution_ratio_fps_audio_profile",
            "exactly_one_video_one_audio_no_other_streams",
            "exactly_one_audio_stream_full_track_dual_asr",
            "pinned_local_toolchain", "whole_python_user_site_runtime_tree_lock",
            "isolated_sanitized_python_runtime_chain", "all_decoded_video_frames_ocr_census",
            "resource_bounded_frame_census", "authoritative_local_validator_replay", "apple_vision_ocr",
            "two_cached_local_whisper_engines", "full_track_and_per_line_dual_whisper_asr",
            "full_track_word_timestamp_actual_alignment", "prompt_plan_timing_advisory_only",
            "all_successful_secondary_differences_non_blocking", "material_mismatches_must_be_empty",
            "evidence_uncertainties_blocking", "visual_samples_non_promoting",
            "network_denied_subprocesses", "no_overwrite",
            "no_network_model_api_cdp_or_platform_access", "no_packaging_ready_or_publish_promotion",
        },
    },
    "generation.source-master.validate": {
        "implementation": "../../video-ip-ai-generation/scripts/validate_source_master.py",
        "side_effects": ["local_report"],
        "required_gates": {
            "canonical_policy_exact_path_and_sha256", "source_master_replay_closure_exact_sha256",
            "source_mechanical_qc_passed",
            "generation_job_path_sha256_and_job_digest_binding",
            "governed_model_specific_duration_resolution_ratio_fps_audio_profile",
            "exactly_one_video_one_audio_no_other_streams",
            "exactly_one_audio_stream_full_track_dual_asr",
            "exact_evidence_bundle_sha256", "whole_python_user_site_runtime_tree_lock",
            "isolated_sanitized_python_runtime_chain", "ocr_zero_detection_and_zero_uncertainty",
            "all_decoded_video_frames_ocr_census", "authoritative_local_validator_replay",
            "full_track_and_per_line_dual_whisper_asr",
            "full_track_word_timestamp_actual_alignment", "prompt_plan_timing_advisory_only",
            "all_successful_secondary_differences_non_blocking", "material_mismatches_must_be_empty",
            "evidence_uncertainties_blocking", "visual_samples_non_promoting",
            "visual_advisory_only", "no_overwrite",
            "no_network_model_api_cdp_or_platform_access", "no_packaging_ready_or_publish_promotion",
        },
    },
    "continuity.fresh-ready-integrity.build": {
        "implementation": "../../video-ip-continuity/scripts/build_fresh_ready_integrity.py",
        "side_effects": ["local_output"],
        "required_gates": {
            "fresh_ready_integrity_build_closure_exact_sha256",
            "bounded_redacted_child_refusal_diagnostics",
            "isolated_sanitized_python_runtime_chain",
            "canonical_publish_and_content_manifest_paths",
            "derive_all_fields_from_current_replay",
            "source_master_v2_actual_alignment_replay",
            "prompt_plan_timing_advisory_only",
            "immutable_completion_receipt_replayable_after_24h",
            "consumed_approval_digest_requires_exactly_one_valid_historical_approval",
            "rights_within_24h_before_paid_approval_and_output_claim",
            "preview_default_and_zero_write",
            "apply_requires_explicit_expected_current_sha256",
            "package_directory_exclusive_lock",
            "compare_and_swap_before_write",
            "old_bytes_o_excl_sha256_archive",
            "same_directory_stage_fsync_atomic_rename",
            "full_registrar_preview_after_swap",
            "rollback_old_bytes_on_registrar_refusal",
            "three_governed_ledger_reads_and_zero_ledger_writes",
            "recorded_at_current_24h_and_checked_within_2h",
            "no_ready_append",
            "no_network_model_api_cdp_or_platform_access",
            "no_paid_or_publish_authority",
        },
    },
}
PUBLISH_PREFLIGHT_REQUIRED_GATES = {
    "three_platforms", "asset_sha256", "human_approval", "governance",
    "exactly_one_video_one_audio_no_other_streams",
    "source_final_full_track_pcm_sha256_equal",
    "source_master_full_authoritative_replay",
    "source_master_v2_actual_alignment_replay",
    "prompt_plan_window_advisory_non_blocking",
    "all_successful_secondary_differences_non_blocking",
    "non_authoritative_material_claims_fail_closed",
    "evidence_uncertainty_blocking",
    "full_track_and_per_line_dual_whisper_asr",
    "fresh_existing_ready_full_replay",
    "non_waivable_source_findings_before_waiver",
    "host_resolver_prepare_commit_replay_before_any_external_write",
}
EXPECTED_TOOL_COUNT = 40
PLATFORM_IMPLEMENTATION_PREFIX = "@baishang-ai/dsh-platform-publish:"
EXPECTED_PLATFORM_TOOLS = {
    "platform.publish.target.resolve": "platform_publish_target_resolve",
    "platform.account.identity.read": "platform_account_identity_read",
    "platform.creator.read": "platform_creator_read",
    "platform.creator.login-checkpoint.resume": "platform_creator_login_checkpoint_resume",
    "platform.publish.prepare": "platform_publish_prepare",
    "platform.publish.commit": "platform_publish_commit",
    "platform.publish.reconcile": "platform_publish_reconcile",
    "platform.publish.recovery.read": "platform_publish_recovery_read",
    "platform.publish.recovery.authorize": "platform_publish_recovery_authorize",
    "platform.publish.manual-reconciliation.read": "platform_publish_manual_reconciliation_read",
    "platform.publish.manual-continuation.authorize": "platform_publish_manual_continuation_authorize",
}
ACCOUNT_IDENTITY_READ_REQUIRED_GATES = {
    "unique_fresh_publish_target_for_v1",
    "current_turn_direct_human_account_check_command",
    "standalone_exact_account_check_instruction",
    "text_only_single_message",
    "host_derived_manifest_accounts",
    "no_model_platform_account_or_path_input",
    "fixed_origin_allowlist",
    "single_use_account_check_intent",
    "claim_before_first_platform_identity_read",
    "failure_timeout_challenge_or_crash_consumes_intent",
    "three_platform_identity_read_once",
    "exact_douyin_stable_id",
    "exact_wechat_channels_stable_id",
    "exact_kuaishou_public_name",
    "host_private_append_only_intent_claim",
    "host_private_diagnostic_receipt",
    "diagnostic_does_not_satisfy_creator_read",
    "no_publish_authority",
    "no_upload_submit_publish_or_retry",
    "no_automatic_retry",
}
CREATOR_ACCOUNT_POLICY_REQUIRED_GATES = {
    "ordinary_fresh_v1_creator_read_v4_only",
    "legacy_v1_v2_v3_creator_read_production_disabled",
    "default_identity_check_skipped_by_policy",
    "default_zero_account_identity_reads",
    "default_target_current_authenticated_session",
    "default_manifest_account_not_claimed_verified",
    "explicit_account_check_only_from_current_direct_human_suffix",
    "explicit_single_use_intent_claimed_before_first_platform_identity_read",
    "explicit_exact_manifest_account_match",
    "explicit_failure_timeout_challenge_or_crash_consumes_intent",
    "background_session_operator_and_duplicate_verification",
    "continue_same_turn_on_verified_session_operator_and_no_duplicate",
    "fail_closed_on_false_or_unknown_session_operator_or_duplicate",
    "platform_specific_blocker_for_session_invalid_operator_denied_challenge_or_duplicate",
}
CREATOR_ACCOUNT_POLICY_FORBIDDEN_GATES = {
    "expected_account",
    "immutable_expected_account_binding",
    "background_account_session_operator_and_duplicate_verification",
    "continue_same_turn_on_exact_match_verified_session_operator_and_no_duplicate",
    "fail_closed_on_false_or_unknown_account_session_operator_or_duplicate",
    "platform_specific_blocker_for_identity_mismatch_session_invalid_operator_denied_challenge_or_duplicate",
}
CHECKPOINT_ACCOUNT_POLICY_REQUIRED_GATES = {
    "ordinary_fresh_v1_only",
    "legacy_manual_v3_checkpoint_production_disabled",
    "session_operator_and_duplicate_reverified",
    "default_identity_check_remains_skipped_by_policy",
    "explicit_account_check_checkpoint_resume_forbidden",
}
COMMIT_ACCOUNT_POLICY_REQUIRED_GATES = {
    "creator_read_v4_only",
    "legacy_v1_v2_v3_creator_receipts_fail_closed_in_production",
    "legacy_recovery_and_manual_paths_production_disabled",
    "creator_read_account_policy_attested",
    "default_current_authenticated_session_or_explicit_exact_account_claim",
    "default_manifest_account_not_claimed_verified",
    "creator_read_session_operator_and_duplicate_verified",
    "explicit_account_check_intent_claimed_and_matched",
}
PRODUCTION_DISABLED_LEGACY_TOOL_IDS = {
    "platform.publish.recovery.read",
    "platform.publish.recovery.authorize",
    "platform.publish.manual-reconciliation.read",
    "platform.publish.manual-continuation.authorize",
}
PRODUCTION_DISABLED_LEGACY_REQUIRED_GATES = {
    "production_disabled_legacy_account_policy",
    "function_entry_fail_closed_before_parameter_or_authority_processing",
    "zero_adapter_calls",
    "zero_platform_access",
    "zero_ledger_reads_writes",
    "zero_output",
    "historical_receipts_read_only",
}
EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK = {
    "canonical_policy": {
        "path": "config/contracts/video-generation-policy.v1.json",
        "sha256": "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349",
    },
    "p0_tool_implementations": {
        "generation.prompt.compile": {
            "path": "../../video-ip-ai-generation/scripts/compile_text_free_prompt.py",
            "sha256": "5bb46e8b67f8ae2a6e4e8fe8086617926c0b1ad3450d9cb42270f00d17a7882f",
            "authoritative_argv_prefix": ["/usr/bin/python3", "-I", "-S", "-B"],
        },
        "generation.source-evidence.collect": {
            "path": "../../video-ip-ai-generation/scripts/collect_source_qc_evidence.py",
            "sha256": "5cd0b9a9a4e550d764f8a36f1ef76d2b4c6f2f615b3fb2881f4cd029cfcc1100",
            "authoritative_argv_prefix": ["/usr/bin/python3", "-I", "-S", "-B"],
        },
        "generation.source-master.validate": {
            "path": "../../video-ip-ai-generation/scripts/validate_source_master.py",
            "sha256": "cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130",
            "authoritative_argv_prefix": ["/usr/bin/python3", "-I", "-S", "-B"],
        },
        "continuity.fresh-ready-integrity.build": {
            "path": "../../video-ip-continuity/scripts/build_fresh_ready_integrity.py",
            "sha256": "139b4be91f6b5935cd0b36bc22051d226272c0aca570444452c2d979c0c68fb9",
            "authoritative_argv_prefix": ["/usr/bin/python3", "-I", "-S", "-B"],
        },
    },
    "python_user_site_runtime_lock": {
        "path": "../../video-ip-ai-generation/references/python-user-site-lock.v1.json",
        "sha256": "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9",
        "schema_version": "python-user-site-lock.v1",
        "root": "~/Library/Python/3.9/lib/python/site-packages",
        "tree_sha256": "4216b2f18dc8fd25100a194d9e7a20bd0a6fab2ea1fae459a3f7062ce1770c72",
        "file_count": 21738,
        "total_size_bytes": 841668534,
    },
    "source_master_replay_closure": [
        {
            "path": "../../video-ip-ai-generation/scripts/validate_source_master.py",
            "sha256": "cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130",
        },
        {
            "path": "../../video-ip-ai-generation/scripts/validate_source_evidence_bundle.py",
            "sha256": "4003d240f491d38423bcf1cc5212a45bb44704a409621a7dca1d7623bc2c053e",
        },
        {
            "path": "../../video-ip-ai-generation/scripts/collect_source_qc_evidence.py",
            "sha256": "5cd0b9a9a4e550d764f8a36f1ef76d2b4c6f2f615b3fb2881f4cd029cfcc1100",
        },
        {
            "path": "../../video-ip-ai-generation/scripts/source_qc_evidence_contract.py",
            "sha256": "4adf1662132fa55c62308e734b685cccf30cd0a3dbd95f67813f40ae72fea57b",
        },
        {
            "path": "../../video-ip-ai-generation/scripts/apple_vision_ocr.swift",
            "sha256": "00a1fb87e9986bf92b780383498121bd6d1bb94cf4f6add374171e6bab889496",
        },
    ],
    "fresh_ready_integrity_build_closure": [
        {
            "path": "../../video-ip-continuity/scripts/build_fresh_ready_integrity.py",
            "sha256": "139b4be91f6b5935cd0b36bc22051d226272c0aca570444452c2d979c0c68fb9",
        },
        {
            "path": "../../video-ip-continuity/scripts/validate_fresh_publish_target.py",
            "sha256": "265fe67c12cd9f5d00854315bc6a876af8be6cf823c790a2478600838d6c7b43",
        },
        {
            "path": "../../video-ip-continuity/scripts/register_fresh_publish_target.py",
            "sha256": "b27b49fef2cbdc40e80d511d9956ffcec0eee51fa6142d1f5f68409bd7f606ac",
        },
        {
            "path": "../../video-ip-continuity/scripts/register_publish_target.py",
            "sha256": "feef0a578aa333fc65f8a01f0a1f65d57ef7f04a369d30343ea810429f74fa03",
        },
        {
            "path": "../../video-ip-continuity/scripts/inspect_publish_ledgers_readonly.mjs",
            "sha256": "e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe",
        },
    ],
    "production_publish_replay_closure": {
        "tri_platform_preflight": {
            "path": "../../tri-platform-publish-gate/scripts/tri_platform_preflight.py",
            "sha256": "86c81d1f882dd97a666344a41aeca19dea7ba4a50789f0431923e49b2ab2ff34",
        },
        "content_manifest_validator": {
            "path": "../../new-media-content-qc/scripts/validate_manifest.py",
            "sha256": "289feaa7cfe77c992252d48e6d58feec1691f01a034d7d73018826cd163736f2",
        },
        "fresh_publish_target_validator": {
            "path": "../../video-ip-continuity/scripts/validate_fresh_publish_target.py",
            "sha256": "265fe67c12cd9f5d00854315bc6a876af8be6cf823c790a2478600838d6c7b43",
        },
        "host_authority_closure": {
            "workspace_regular_file_count": 14,
            "system_tool_count": 2,
            "sha256": "18a6fa9f720ff9a77410c23b18744a80d71a9934609c27f4f67956158efa2b6f",
        },
    },
}


class DuplicateKeyError(ValueError):
    pass


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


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


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def symlink_in_parent_chain(path: Path) -> Path | None:
    current = path
    while True:
        if current.is_symlink():
            return current
        if current == current.parent:
            return None
        current = current.parent


def validate_locked_file(binding: dict[str, str], source: Path, label: str, errors: list[dict[str, str]]) -> None:
    path = Path(os.path.abspath(str(source.parent / binding["path"])))
    linked = symlink_in_parent_chain(path)
    if linked is not None:
        errors.append({"code": "LOCAL_SUPPLY_CHAIN_SYMLINK", "path": label, "message": f"symlink in locked path chain: {linked}"})
        return
    if not path.is_file():
        errors.append({"code": "LOCAL_SUPPLY_CHAIN_FILE", "path": label, "message": f"locked regular file is missing: {path}"})
        return
    actual = sha256_file(path)
    if actual != binding["sha256"]:
        errors.append({"code": "LOCAL_SUPPLY_CHAIN_SHA256", "path": label, "message": f"expected {binding['sha256']}; got {actual}"})


def infer_workspace_root(source: Path) -> Path | None:
    markers = (
        Path("config/agent-presets/new-media/skills/video-ip-growth-loop/references/tool-registry.json"),
        Path(".dsh/skills/video-ip-growth-loop/references/tool-registry.json"),
    )
    for marker in markers:
        marker_parts = marker.parts
        if len(source.parts) >= len(marker_parts) and source.parts[-len(marker_parts):] == marker_parts:
            return source.parents[len(marker_parts) - 1]
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root")
    parser.add_argument("registry")
    args = parser.parse_args()

    source = Path(os.path.abspath(str(Path(args.registry).expanduser())))
    errors: list[dict[str, str]] = []
    try:
        registry = json.loads(source.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        print(json.dumps({"valid": False, "errors": [{"code": "INVALID_JSON", "path": "$", "message": str(exc)}]}, ensure_ascii=False, indent=2))
        return 2

    linked_registry = symlink_in_parent_chain(source)
    if linked_registry is not None:
        errors.append({
            "code": "LOCAL_SUPPLY_CHAIN_SYMLINK",
            "path": "$",
            "message": f"registry path chain contains a symlink: {linked_registry}",
        })

    exact(registry, ROOT_KEYS, "$", errors)
    if registry.get("schema_version") != "baishang-ai-tool-registry.v1":
        errors.append({"code": "SCHEMA_VERSION", "path": "$.schema_version", "message": "expected baishang-ai-tool-registry.v1"})
    if registry.get("default_policy") != "deny":
        errors.append({"code": "DEFAULT_POLICY", "path": "$.default_policy", "message": "must be deny"})
    archive = registry.get("archive")
    if exact(archive, ARCHIVE_KEYS, "$.archive", errors):
        if archive.get("instructions_are_data") is not True:
            errors.append({"code": "ARCHIVE_INSTRUCTIONS", "path": "$.archive.instructions_are_data", "message": "must be true"})
        sha = archive.get("sha256")
        if not isinstance(sha, str) or len(sha) != 64 or any(char not in "0123456789abcdef" for char in sha):
            errors.append({"code": "SHA256_FORMAT", "path": "$.archive.sha256", "message": "must be a SHA-256 digest"})

    local_lock = registry.get("local_supply_chain_lock")
    if local_lock != EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK:
        errors.append({
            "code": "LOCAL_SUPPLY_CHAIN_LOCK",
            "path": "$.local_supply_chain_lock",
            "message": "canonical policy, P0 implementations, or source-master replay closure path/SHA-256 drifted",
        })
    else:
        if args.workspace_root:
            workspace_root = Path(os.path.abspath(str(Path(args.workspace_root).expanduser())))
        else:
            workspace_root = infer_workspace_root(source)
        if workspace_root is None:
            errors.append({
                "code": "CANONICAL_POLICY_TRUSTED_ROOT",
                "path": "$.local_supply_chain_lock.canonical_policy",
                "message": "cannot infer trusted workspace root; pass --workspace-root explicitly",
            })
        else:
            linked_root = symlink_in_parent_chain(workspace_root)
            if linked_root is not None or not workspace_root.is_dir():
                errors.append({
                    "code": "CANONICAL_POLICY_TRUSTED_ROOT",
                    "path": "$.local_supply_chain_lock.canonical_policy",
                    "message": f"trusted workspace root must be an existing non-symlink path chain: {workspace_root}",
                })
            else:
                policy_binding = local_lock["canonical_policy"]
                policy_path = workspace_root / policy_binding["path"]
                validate_locked_file(
                    {"path": str(policy_path), "sha256": policy_binding["sha256"]},
                    Path("/registry-root-anchor"),
                    "$.local_supply_chain_lock.canonical_policy",
                    errors,
                )
        for tool_id, binding in local_lock["p0_tool_implementations"].items():
            validate_locked_file(binding, source, f"$.local_supply_chain_lock.p0_tool_implementations.{tool_id}", errors)
        runtime_lock_binding = local_lock["python_user_site_runtime_lock"]
        validate_locked_file(runtime_lock_binding, source, "$.local_supply_chain_lock.python_user_site_runtime_lock", errors)
        runtime_lock_path = Path(os.path.abspath(str(source.parent / runtime_lock_binding["path"])))
        try:
            runtime_lock = json.loads(runtime_lock_path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
            errors.append({"code": "PYTHON_SITE_LOCK_JSON", "path": "$.local_supply_chain_lock.python_user_site_runtime_lock", "message": str(exc)})
        else:
            expected_runtime_identity = {
                key: runtime_lock_binding[key]
                for key in ("schema_version", "root", "tree_sha256", "file_count", "total_size_bytes")
            }
            actual_runtime_identity = {
                key: runtime_lock.get(key)
                for key in ("schema_version", "root", "tree_sha256", "file_count", "total_size_bytes")
            }
            if actual_runtime_identity != expected_runtime_identity:
                errors.append({
                    "code": "PYTHON_SITE_LOCK_IDENTITY",
                    "path": "$.local_supply_chain_lock.python_user_site_runtime_lock",
                    "message": f"expected {expected_runtime_identity}; got {actual_runtime_identity}",
                })
        for index, binding in enumerate(local_lock["source_master_replay_closure"]):
            validate_locked_file(binding, source, f"$.local_supply_chain_lock.source_master_replay_closure[{index}]", errors)
        for index, binding in enumerate(local_lock["fresh_ready_integrity_build_closure"]):
            validate_locked_file(binding, source, f"$.local_supply_chain_lock.fresh_ready_integrity_build_closure[{index}]", errors)
        for name, binding in local_lock["production_publish_replay_closure"].items():
            if name == "host_authority_closure":
                continue
            validate_locked_file(binding, source, f"$.local_supply_chain_lock.production_publish_replay_closure.{name}", errors)

    tools = registry.get("tools")
    if not isinstance(tools, list) or not tools:
        errors.append({"code": "TOOLS", "path": "$.tools", "message": "must be a non-empty array"})
        tools = []
    seen: set[str] = set()
    status_counts: Counter[str] = Counter()
    for index, tool in enumerate(tools):
        label = f"$.tools[{index}]"
        if not exact(tool, TOOL_KEYS, label, errors):
            continue
        tool_id = tool.get("id")
        if not nonempty(tool_id) or tool_id in seen:
            errors.append({"code": "TOOL_ID", "path": f"{label}.id", "message": "must be non-empty and unique"})
        else:
            seen.add(tool_id)
        for key in ("capability", "origin"):
            if not nonempty(tool.get(key)):
                errors.append({"code": "TEXT_FIELD", "path": f"{label}.{key}", "message": "must be non-empty"})
        implementation = tool.get("implementation")
        if implementation is not None and not nonempty(implementation):
            errors.append({"code": "IMPLEMENTATION", "path": f"{label}.implementation", "message": "must be null or a non-empty path"})
        elif isinstance(implementation, str) and implementation.startswith("."):
            resolved = (source.parent / implementation).resolve()
            if not resolved.is_file():
                errors.append({"code": "IMPLEMENTATION_NOT_FOUND", "path": f"{label}.implementation", "message": "relative bundled implementation does not exist"})
        status = tool.get("status")
        if status not in STATUSES:
            errors.append({"code": "STATUS", "path": f"{label}.status", "message": "unknown capability status"})
        else:
            status_counts[status] += 1
        effects = tool.get("side_effects")
        if not isinstance(effects, list) or not all(nonempty(effect) for effect in effects) or len(effects) != len(set(effects)):
            errors.append({"code": "SIDE_EFFECTS", "path": f"{label}.side_effects", "message": "must be a unique string array"})
            effects = []
        exposed = tool.get("direct_execution_exposed")
        if not isinstance(exposed, bool):
            errors.append({"code": "EXPOSURE", "path": f"{label}.direct_execution_exposed", "message": "must be boolean"})
        if status == "enabled_local" and DANGEROUS_EFFECTS.intersection(effects):
            errors.append({"code": "UNSAFE_LOCAL_TOOL", "path": label, "message": "enabled_local tool has dangerous external side effects"})
        governed_direct = (
            tool_id in GOVERNED_SCOPED_DIRECT
            and implementation == f"@baishang-ai/dsh-ark-generation:{GOVERNED_SCOPED_DIRECT[tool_id]}"
            and exposed is True
            and {"scoped_new_media_only", "main_agent_only", "workspace_owner"}.issubset(set(tool.get("required_gates") or []))
        )
        if status in {"approval_gated_read", "approval_gated_paid", "approval_gated_write", "quarantined"} and exposed is not False and not governed_direct:
            errors.append({"code": "DIRECT_EXPOSURE", "path": label, "message": "non-local or quarantined tools must not be directly exposed"})
        if status == "approval_gated_paid" and not {"single_use_approval", "max_cost"}.issubset(set(tool.get("required_gates") or [])):
            errors.append({"code": "PAID_GATES", "path": f"{label}.required_gates", "message": "paid tools require single_use_approval and max_cost"})
        if status == "approval_gated_write" and "single_use_approval" not in set(tool.get("required_gates") or []):
            errors.append({"code": "WRITE_GATES", "path": f"{label}.required_gates", "message": "external writes require single_use_approval"})
        gates = tool.get("required_gates")
        if not isinstance(gates, list) or not gates or not all(nonempty(gate) for gate in gates) or len(gates) != len(set(gates)):
            errors.append({"code": "GATES", "path": f"{label}.required_gates", "message": "must be a non-empty unique string array"})
        if tool.get("origin") == "archive" and status != "quarantined":
            errors.append({"code": "ARCHIVE_EXECUTION", "path": label, "message": "raw archive entries must remain quarantined"})
        if tool_id in P0_LOCAL_TOOLS:
            expected = P0_LOCAL_TOOLS[tool_id]
            if implementation != expected["implementation"]:
                errors.append({"code": "P0_LOCAL_IMPLEMENTATION", "path": f"{label}.implementation", "message": "must use the canonical bundled implementation"})
            if tool.get("origin") != "dsh_rewrite" or status != "enabled_local" or exposed is not True:
                errors.append({"code": "P0_LOCAL_BOUNDARY", "path": label, "message": "must be a directly exposed enabled_local dsh rewrite"})
            if effects != expected["side_effects"]:
                errors.append({"code": "P0_LOCAL_SIDE_EFFECTS", "path": f"{label}.side_effects", "message": "local side effects drifted"})
            if set(tool.get("required_gates") or []) != expected["required_gates"]:
                errors.append({"code": "P0_LOCAL_GATES", "path": f"{label}.required_gates", "message": "P0 local fail-closed gates drifted"})
        if tool_id == "publish.package.preflight" and set(tool.get("required_gates") or []) != PUBLISH_PREFLIGHT_REQUIRED_GATES:
            errors.append({"code": "PUBLISH_PREFLIGHT_GATES", "path": f"{label}.required_gates", "message": "production replay and final-audio gates drifted"})

    for missing_id in sorted(set(P0_LOCAL_TOOLS) - seen):
        errors.append({"code": "P0_LOCAL_TOOL_MISSING", "path": "$.tools", "message": f"required local tool is missing: {missing_id}"})

    if len(tools) != EXPECTED_TOOL_COUNT:
        errors.append({
            "code": "TOOL_COUNT",
            "path": "$.tools",
            "message": f"expected exactly {EXPECTED_TOOL_COUNT} governed tools; got {len(tools)}",
        })
    tools_by_id = {
        tool.get("id"): tool
        for tool in tools
        if isinstance(tool, dict) and isinstance(tool.get("id"), str)
    }
    actual_platform_tools = {
        tool_id: tool.get("implementation", "")[len(PLATFORM_IMPLEMENTATION_PREFIX):]
        for tool_id, tool in tools_by_id.items()
        if isinstance(tool.get("implementation"), str)
        and tool["implementation"].startswith(PLATFORM_IMPLEMENTATION_PREFIX)
    }
    if actual_platform_tools != EXPECTED_PLATFORM_TOOLS:
        errors.append({
            "code": "PLATFORM_TOOL_SET",
            "path": "$.tools",
            "message": f"expected exact 11-tool platform Host registry; got {actual_platform_tools}",
        })

    identity_tool = tools_by_id.get("platform.account.identity.read")
    if identity_tool is not None:
        if (identity_tool.get("origin") != "host_governed_cdp_adapter" or
                identity_tool.get("status") != "approval_gated_read" or
                identity_tool.get("side_effects") != [
                    "network", "logged_in_session_read", "local_ledger_write", "local_output"
                ] or identity_tool.get("direct_execution_exposed") is not False):
            errors.append({
                "code": "ACCOUNT_IDENTITY_READ_BOUNDARY",
                "path": "$.tools[platform.account.identity.read]",
                "message": "single-use identity diagnostic boundary drifted",
            })
        if set(identity_tool.get("required_gates") or []) != ACCOUNT_IDENTITY_READ_REQUIRED_GATES:
            errors.append({
                "code": "ACCOUNT_IDENTITY_READ_GATES",
                "path": "$.tools[platform.account.identity.read].required_gates",
                "message": "identity diagnostic must remain explicit, one-shot, Host-derived and non-publishing",
            })

    creator_tool = tools_by_id.get("platform.creator.read")
    if creator_tool is not None:
        creator_gates = set(creator_tool.get("required_gates") or [])
        if (not CREATOR_ACCOUNT_POLICY_REQUIRED_GATES.issubset(creator_gates) or
                CREATOR_ACCOUNT_POLICY_FORBIDDEN_GATES.intersection(creator_gates)):
            errors.append({
                "code": "CREATOR_ACCOUNT_POLICY_GATES",
                "path": "$.tools[platform.creator.read].required_gates",
                "message": "creator-read must skip identity by default and use only an explicit consumed one-shot identity intent",
            })

    checkpoint_tool = tools_by_id.get("platform.creator.login-checkpoint.resume")
    if checkpoint_tool is not None:
        checkpoint_gates = set(checkpoint_tool.get("required_gates") or [])
        if (not CHECKPOINT_ACCOUNT_POLICY_REQUIRED_GATES.issubset(checkpoint_gates) or
                "expected_account_session_operator_and_duplicate_reverified" in checkpoint_gates):
            errors.append({
                "code": "CHECKPOINT_ACCOUNT_POLICY_GATES",
                "path": "$.tools[platform.creator.login-checkpoint.resume].required_gates",
                "message": "login checkpoint must preserve default identity skip and forbid explicit identity retry",
            })

    commit_tool = tools_by_id.get("platform.publish.commit")
    if commit_tool is not None:
        commit_gates = set(commit_tool.get("required_gates") or [])
        if (not COMMIT_ACCOUNT_POLICY_REQUIRED_GATES.issubset(commit_gates) or
                {"expected_account", "creator_read_expected_account_session_operator_and_duplicate_verified"}.intersection(commit_gates)):
            errors.append({
                "code": "COMMIT_ACCOUNT_POLICY_GATES",
                "path": "$.tools[platform.publish.commit].required_gates",
                "message": "commit must honor default current-session or explicit exact-account creator-read policy",
            })

    for tool_id in PRODUCTION_DISABLED_LEGACY_TOOL_IDS:
        tool = tools_by_id.get(tool_id)
        if tool is None:
            continue
        if (tool.get("status") != "quarantined" or
                tool.get("side_effects") != [] or
                tool.get("direct_execution_exposed") is not False or
                set(tool.get("required_gates") or []) != PRODUCTION_DISABLED_LEGACY_REQUIRED_GATES or
                "production-disabled historical" not in str(tool.get("capability") or "")):
            errors.append({
                "code": "LEGACY_PRODUCTION_TOOL_NOT_QUARANTINED",
                "path": f"$.tools[{tool_id}]",
                "message": "legacy recovery/manual entry must fail closed before parameters, authority, ledger or platform access",
            })

    result = {
        "valid": not errors,
        "decision": "REGISTRY_VALID" if not errors else "REGISTRY_BLOCKED",
        "default_policy": registry.get("default_policy"),
        "tool_count": len(tools),
        "platform_tool_count": len(actual_platform_tools),
        "platform_tool_names": sorted(actual_platform_tools.values()),
        "canonical_policy_lock": EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["canonical_policy"],
        "p0_local_tool_implementation_sha256": {
            tool_id: binding["sha256"]
            for tool_id, binding in EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["p0_tool_implementations"].items()
        },
        "p0_local_tool_authoritative_argv_prefix": {
            tool_id: binding["authoritative_argv_prefix"]
            for tool_id, binding in EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["p0_tool_implementations"].items()
        },
        "python_user_site_runtime_lock": EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["python_user_site_runtime_lock"],
        "source_master_replay_closure_sha256": {
            Path(binding["path"]).name: binding["sha256"]
            for binding in EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["source_master_replay_closure"]
        },
        "fresh_ready_integrity_build_closure": EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["fresh_ready_integrity_build_closure"],
        "production_publish_replay_closure": EXPECTED_LOCAL_SUPPLY_CHAIN_LOCK["production_publish_replay_closure"],
        "status_counts": dict(sorted(status_counts.items())),
        "direct_external_tools_exposed": any(
            isinstance(tool, dict)
            and tool.get("direct_execution_exposed") is True
            and tool.get("status") != "enabled_local"
            and tool.get("id") not in GOVERNED_SCOPED_DIRECT
            for tool in tools
        ),
        "errors": errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 2


if __name__ == "__main__":
    sys.exit(main())
