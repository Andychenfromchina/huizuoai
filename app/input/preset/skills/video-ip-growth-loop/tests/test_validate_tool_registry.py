from __future__ import annotations

import copy
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_tool_registry.py"
REGISTRY = Path(__file__).resolve().parents[1] / "references" / "tool-registry.json"


def workspace_root() -> Path:
    for parent in Path(__file__).resolve().parents:
        if (parent / "extensions" / "baishang-platform-publish" / "lib" / "index.js").is_file():
            return parent
    raise RuntimeError("workspace root with baishang-platform-publish extension not found")


WORKSPACE = workspace_root()


class ToolRegistryTest(unittest.TestCase):
    def run_registry(self, path: Path) -> tuple[int, dict]:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--workspace-root", str(WORKSPACE), str(path)],
            text=True, capture_output=True, check=False,
        )
        return result.returncode, json.loads(result.stdout)

    def test_bundled_registry_is_fail_closed_and_valid(self) -> None:
        code, result = self.run_registry(REGISTRY)
        self.assertEqual(code, 0, result)
        self.assertEqual(result["default_policy"], "deny")
        self.assertFalse(result["direct_external_tools_exposed"])
        self.assertEqual(result["tool_count"], 40)
        self.assertEqual(result["platform_tool_count"], 11)
        self.assertIn("platform_account_identity_read", result["platform_tool_names"])
        self.assertEqual(
            result["canonical_policy_lock"],
            {
                "path": "config/contracts/video-generation-policy.v1.json",
                "sha256": "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349",
            },
        )
        self.assertEqual(len(result["source_master_replay_closure_sha256"]), 5)
        self.assertEqual(
            result["production_publish_replay_closure"]["host_authority_closure"],
            {
                "workspace_regular_file_count": 14,
                "system_tool_count": 2,
                "sha256": "d2d32e515c9ebe3ac7acefac51931f04e2b4866eae9eb3966090fe0e0a3f18c4",
            },
        )
        self.assertEqual(
            result["fresh_ready_integrity_build_closure"],
            [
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
        )
        self.assertEqual(
            result["python_user_site_runtime_lock"],
            {
                "path": "../../video-ip-ai-generation/references/python-user-site-lock.v1.json",
                "sha256": "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9",
                "schema_version": "python-user-site-lock.v1",
                "root": "~/Library/Python/3.9/lib/python/site-packages",
                "tree_sha256": "4216b2f18dc8fd25100a194d9e7a20bd0a6fab2ea1fae459a3f7062ce1770c72",
                "file_count": 21738,
                "total_size_bytes": 841668534,
            },
        )
        self.assertEqual(
            set(tuple(value) for value in result["p0_local_tool_authoritative_argv_prefix"].values()),
            {("/usr/bin/python3", "-I", "-S", "-B")},
        )

    def test_p0_media_compiler_collector_and_validator_are_local_only(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {tool["id"]: tool for tool in data["tools"]}
        expected = {
            "generation.prompt.compile": "../../video-ip-ai-generation/scripts/compile_text_free_prompt.py",
            "generation.source-evidence.collect": "../../video-ip-ai-generation/scripts/collect_source_qc_evidence.py",
            "generation.source-master.validate": "../../video-ip-ai-generation/scripts/validate_source_master.py",
        }
        for tool_id, implementation in expected.items():
            tool = tools[tool_id]
            self.assertEqual(tool["implementation"], implementation)
            self.assertEqual(tool["status"], "enabled_local")
            self.assertTrue(tool["direct_execution_exposed"])
            self.assertNotIn("network", tool["side_effects"])
            self.assertIn("no_network_model_api_cdp_or_platform_access", tool["required_gates"])
            self.assertIn("canonical_policy_exact_path_and_sha256", tool["required_gates"])
            self.assertIn("isolated_sanitized_python_runtime_chain", tool["required_gates"])
        self.assertIn("network_denied_subprocesses", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("all_decoded_video_frames_ocr_census", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("resource_bounded_frame_census", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("authoritative_local_validator_replay", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("full_track_and_per_line_dual_whisper_asr", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("generation_job_path_sha256_and_job_digest_binding", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("exactly_one_video_one_audio_no_other_streams", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("exactly_one_audio_stream_full_track_dual_asr", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("whole_python_user_site_runtime_tree_lock", tools["generation.source-evidence.collect"]["required_gates"])
        self.assertIn("governed_model_specific_duration_resolution_ratio_fps_audio_profile", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("exactly_one_video_one_audio_no_other_streams", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("exactly_one_audio_stream_full_track_dual_asr", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("source_master_replay_closure_exact_sha256", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("whole_python_user_site_runtime_tree_lock", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("full_track_word_timestamp_actual_alignment", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("prompt_plan_timing_advisory_only", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("all_successful_secondary_differences_non_blocking", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("material_mismatches_must_be_empty", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("evidence_uncertainties_blocking", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("visual_samples_non_promoting", tools["generation.source-master.validate"]["required_gates"])
        self.assertNotIn("dual_asr_exact_locked_dialogue_match", tools["generation.source-master.validate"]["required_gates"])
        self.assertIn("no_packaging_ready_or_publish_promotion", tools["generation.source-master.validate"]["required_gates"])
        for gate in (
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
        ):
            self.assertIn(gate, tools["publish.package.preflight"]["required_gates"])

    def test_fresh_ready_integrity_builder_is_fixed_isolated_and_non_promoting(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tool = {item["id"]: item for item in data["tools"]}[
            "continuity.fresh-ready-integrity.build"
        ]
        self.assertEqual(
            tool["implementation"],
            "../../video-ip-continuity/scripts/build_fresh_ready_integrity.py",
        )
        self.assertEqual(tool["origin"], "dsh_rewrite")
        self.assertEqual(tool["status"], "enabled_local")
        self.assertEqual(tool["side_effects"], ["local_output"])
        self.assertTrue(tool["direct_execution_exposed"])
        for gate in (
            "fresh_ready_integrity_build_closure_exact_sha256",
            "bounded_redacted_child_refusal_diagnostics",
            "isolated_sanitized_python_runtime_chain",
            "derive_all_fields_from_current_replay",
            "immutable_completion_receipt_replayable_after_24h",
            "consumed_approval_digest_requires_exactly_one_valid_historical_approval",
            "rights_within_24h_before_paid_approval_and_output_claim",
            "preview_default_and_zero_write",
            "apply_requires_explicit_expected_current_sha256",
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
        ):
            self.assertIn(gate, tool["required_gates"])

    def test_fresh_ready_builder_cannot_drop_non_promoting_gate(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            tool = next(
                item for item in data["tools"]
                if item["id"] == "continuity.fresh-ready-integrity.build"
            )
            tool["required_gates"].remove("no_ready_append")
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("P0_LOCAL_GATES", {e["code"] for e in result["errors"]})

    def test_local_supply_chain_lock_drift_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            data["local_supply_chain_lock"]["source_master_replay_closure"][0]["sha256"] = "0" * 64
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_LOCK", {e["code"] for e in result["errors"]})

    def test_locked_local_implementation_byte_drift_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            copied_skills = Path(temp).resolve() / "skills"
            shutil.copytree(REGISTRY.parents[2] / "video-ip-growth-loop", copied_skills / "video-ip-growth-loop")
            shutil.copytree(REGISTRY.parents[2] / "video-ip-ai-generation", copied_skills / "video-ip-ai-generation")
            compiler = copied_skills / "video-ip-ai-generation" / "scripts" / "compile_text_free_prompt.py"
            compiler.write_bytes(compiler.read_bytes() + b"\n# drift\n")

            copied_registry = copied_skills / "video-ip-growth-loop" / "references" / "tool-registry.json"
            copied_validator = copied_skills / "video-ip-growth-loop" / "scripts" / "validate_tool_registry.py"
            result = subprocess.run(
                [sys.executable, str(copied_validator), "--workspace-root", str(WORKSPACE), str(copied_registry)],
                text=True, capture_output=True, check=False,
            )
            report = json.loads(result.stdout)
            self.assertEqual(result.returncode, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_SHA256", {e["code"] for e in report["errors"]})

    def test_locked_python_site_manifest_byte_drift_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            copied_skills = Path(temp).resolve() / "skills"
            shutil.copytree(REGISTRY.parents[2] / "video-ip-growth-loop", copied_skills / "video-ip-growth-loop")
            shutil.copytree(REGISTRY.parents[2] / "video-ip-ai-generation", copied_skills / "video-ip-ai-generation")
            lock = copied_skills / "video-ip-ai-generation" / "references" / "python-user-site-lock.v1.json"
            lock.write_bytes(lock.read_bytes() + b"\n")
            copied_registry = copied_skills / "video-ip-growth-loop" / "references" / "tool-registry.json"
            copied_validator = copied_skills / "video-ip-growth-loop" / "scripts" / "validate_tool_registry.py"
            result = subprocess.run(
                [sys.executable, str(copied_validator), "--workspace-root", str(WORKSPACE), str(copied_registry)],
                text=True, capture_output=True, check=False,
            )
            report = json.loads(result.stdout)
            self.assertEqual(result.returncode, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_SHA256", {e["code"] for e in report["errors"]})

    def test_p0_tool_cannot_drop_isolated_authoritative_python_prefix(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            data["local_supply_chain_lock"]["p0_tool_implementations"]["generation.source-master.validate"]["authoritative_argv_prefix"] = ["python3"]
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_LOCK", {e["code"] for e in result["errors"]})

    def test_canonical_policy_byte_drift_under_explicit_trusted_root_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            trusted_root = Path(temp).resolve() / "workspace"
            policy = trusted_root / "config" / "contracts" / "video-generation-policy.v1.json"
            policy.parent.mkdir(parents=True)
            policy.write_bytes((WORKSPACE / "config" / "contracts" / "video-generation-policy.v1.json").read_bytes() + b"\n")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--workspace-root", str(trusted_root), str(REGISTRY)],
                text=True, capture_output=True, check=False,
            )
            report = json.loads(result.stdout)
            self.assertEqual(result.returncode, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_SHA256", {e["code"] for e in report["errors"]})

    def test_canonical_policy_symlink_under_explicit_trusted_root_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            trusted_root = Path(temp).resolve() / "workspace"
            policy = trusted_root / "config" / "contracts" / "video-generation-policy.v1.json"
            policy.parent.mkdir(parents=True)
            policy.symlink_to(WORKSPACE / "config" / "contracts" / "video-generation-policy.v1.json")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--workspace-root", str(trusted_root), str(REGISTRY)],
                text=True, capture_output=True, check=False,
            )
            report = json.loads(result.stdout)
            self.assertEqual(result.returncode, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_SYMLINK", {e["code"] for e in report["errors"]})

    def test_registry_symlink_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            linked_registry = Path(temp).resolve() / "tool-registry.json"
            linked_registry.symlink_to(REGISTRY)
            code, result = self.run_registry(linked_registry)
            self.assertEqual(code, 2)
            self.assertIn("LOCAL_SUPPLY_CHAIN_SYMLINK", {e["code"] for e in result["errors"]})

    def test_p0_local_tool_cannot_drop_its_network_and_platform_fence(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            tool = next(item for item in data["tools"] if item["id"] == "generation.source-evidence.collect")
            tool["required_gates"].remove("no_network_model_api_cdp_or_platform_access")
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("P0_LOCAL_GATES", {e["code"] for e in result["errors"]})

    def test_source_master_tool_cannot_drop_single_audio_stream_gate(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            tool = next(item for item in data["tools"] if item["id"] == "generation.source-master.validate")
            tool["required_gates"].remove("exactly_one_audio_stream_full_track_dual_asr")
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("P0_LOCAL_GATES", {e["code"] for e in result["errors"]})

    def test_source_tools_cannot_drop_exact_stream_topology_gate(self) -> None:
        for tool_id in ("generation.source-evidence.collect", "generation.source-master.validate"):
            with self.subTest(tool_id=tool_id), tempfile.TemporaryDirectory() as temp:
                data = json.loads(REGISTRY.read_text(encoding="utf-8"))
                tool = next(item for item in data["tools"] if item["id"] == tool_id)
                tool["required_gates"].remove("exactly_one_video_one_audio_no_other_streams")
                path = Path(temp) / "registry.json"
                path.write_text(json.dumps(data), encoding="utf-8")
                code, result = self.run_registry(path)
                self.assertEqual(code, 2)
                self.assertIn("P0_LOCAL_GATES", {e["code"] for e in result["errors"]})

    def test_publish_preflight_cannot_drop_final_audio_replay_gate(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            tool = next(item for item in data["tools"] if item["id"] == "publish.package.preflight")
            tool["required_gates"].remove("source_final_full_track_pcm_sha256_equal")
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("PUBLISH_PREFLIGHT_GATES", {e["code"] for e in result["errors"]})

    def test_paid_tool_cannot_be_directly_exposed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            data = json.loads(REGISTRY.read_text(encoding="utf-8"))
            changed = copy.deepcopy(data)
            paid = next(tool for tool in changed["tools"] if tool["id"] == "seedream.scene.generate")
            self.assertEqual(paid["status"], "quarantined")
            # Exercise the paid-exposure rejection even though the imported external adapter is quarantined.
            paid["status"] = "approval_gated_paid"
            paid["direct_execution_exposed"] = True
            path = Path(temp) / "registry.json"
            path.write_text(json.dumps(changed), encoding="utf-8")
            code, result = self.run_registry(path)
            self.assertEqual(code, 2)
            self.assertIn("DIRECT_EXPOSURE", {e["code"] for e in result["errors"]})

    def test_legacy_recovery_tools_are_registered_but_quarantined(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {tool["id"]: tool for tool in data["tools"]}
        recovery_read = tools["platform.publish.recovery.read"]
        recovery_authorize = tools["platform.publish.recovery.authorize"]

        self.assertEqual(
            recovery_read["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_recovery_read",
        )
        self.assertEqual(recovery_read["status"], "quarantined")
        self.assertFalse(recovery_read["direct_execution_exposed"])
        self.assertEqual(recovery_read["side_effects"], [])
        self.assertIn("production_disabled_legacy_account_policy", recovery_read["required_gates"])
        self.assertIn("zero_ledger_reads_writes", recovery_read["required_gates"])

        self.assertEqual(
            recovery_authorize["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_recovery_authorize",
        )
        self.assertEqual(recovery_authorize["status"], "quarantined")
        self.assertFalse(recovery_authorize["direct_execution_exposed"])
        self.assertEqual(recovery_authorize["side_effects"], [])
        self.assertIn("production_disabled_legacy_account_policy", recovery_authorize["required_gates"])
        self.assertIn("function_entry_fail_closed_before_parameter_or_authority_processing", recovery_authorize["required_gates"])

    def test_publish_prepare_is_registered_as_offline_fail_closed_preflight(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        prepare = {tool["id"]: tool for tool in data["tools"]}["platform.publish.prepare"]

        self.assertEqual(
            prepare["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_prepare",
        )
        self.assertEqual(prepare["status"], "approval_gated_read")
        self.assertEqual(prepare["side_effects"], [])
        self.assertFalse(prepare["direct_execution_exposed"])
        self.assertIn("creator_read_v4_only", prepare["required_gates"])
        self.assertIn("legacy_v1_v2_v3_creator_receipts_fail_closed_in_production", prepare["required_gates"])
        self.assertNotIn("active_retry_grant_for_v2", prepare["required_gates"])
        self.assertIn("zero_adapter_calls", prepare["required_gates"])
        self.assertIn("zero_upload_submit_or_authorization_consumption", prepare["required_gates"])

        commit = {tool["id"]: tool for tool in data["tools"]}["platform.publish.commit"]
        self.assertEqual(commit["capability"], "single-use tri-platform publish commit")
        self.assertNotIn("single-platform", commit["capability"])

    def test_publish_target_resolver_is_local_read_only_and_not_directly_exposed(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {tool["id"]: tool for tool in data["tools"]}
        resolver = tools["platform.publish.target.resolve"]

        self.assertEqual(
            resolver["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_target_resolve",
        )
        self.assertEqual(resolver["status"], "enabled_local")
        self.assertEqual(resolver["side_effects"], [])
        self.assertFalse(resolver["direct_execution_exposed"])
        self.assertIn("fixed_publish_target_index", resolver["required_gates"])
        self.assertIn("unique_ready_target", resolver["required_gates"])
        self.assertIn("fresh_video_sha256", resolver["required_gates"])
        self.assertIn("no_platform_access", resolver["required_gates"])

        code, result = self.run_registry(REGISTRY)
        self.assertEqual(code, 0, result)
        self.assertEqual(result["tool_count"], 40)
        self.assertEqual(result["platform_tool_count"], 11)
        self.assertFalse(result["direct_external_tools_exposed"])

    def test_registry_exactly_maps_five_scoped_ark_tools(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        ark = {
            item["id"]: item
            for item in data["tools"]
            if isinstance(item.get("implementation"), str)
            and item["implementation"].startswith("@baishang-ai/dsh-ark-generation:")
        }
        expected = {
            "ark.character.status": "ark_generation_character_status",
            "ark.rights.confirm": "ark_generation_rights_confirm",
            "ark.paid.authorize": "ark_generation_paid_authorize",
            "ark.generation.execute": "ark_generation_execute",
            "ark.generation.complete": "ark_generation_complete",
        }
        self.assertEqual(
            {key: value["implementation"].split(":", 1)[1] for key, value in ark.items()},
            expected,
        )
        self.assertTrue(all(value["direct_execution_exposed"] for value in ark.values()))
        self.assertEqual(ark["ark.rights.confirm"]["side_effects"], ["local_ledger_write", "local_output"])
        self.assertIn("private_authority_dir_0700_main_wal_shm_0600", ark["ark.rights.confirm"]["required_gates"])
        self.assertIn("private_authority_permission_failure_closes_before_tool_or_consumption", ark["ark.rights.confirm"]["required_gates"])
        self.assertEqual(ark["ark.paid.authorize"]["side_effects"], ["local_output"])
        self.assertIn("one_create_post", ark["ark.generation.execute"]["required_gates"])
        self.assertIn("no_new_submission", ark["ark.generation.complete"]["required_gates"])

    def test_registry_exactly_matches_eleven_production_host_tools(self) -> None:
        node_source = """
import { registerProductionTools } from './extensions/baishang-platform-publish/lib/index.js';
const names = [];
const ctx = { tools: { register(tool) { names.push(tool.name); } } };
const returned = registerProductionTools(ctx, {}, process.cwd());
if (returned.length !== names.length) throw new Error('registration return drift');
process.stdout.write(JSON.stringify(names));
"""
        result = subprocess.run(
            ["node", "--input-type=module", "--eval", node_source],
            cwd=WORKSPACE,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        production_names = json.loads(result.stdout)
        self.assertEqual(len(production_names), 11)
        self.assertIn("platform_account_identity_read", production_names)

        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        implementation_prefix = "@baishang-ai/dsh-platform-publish:"
        registry_names = [
            tool["implementation"][len(implementation_prefix):]
            for tool in data["tools"]
            if isinstance(tool.get("implementation"), str)
            and tool["implementation"].startswith(implementation_prefix)
        ]
        self.assertEqual(len(registry_names), 11)
        self.assertIn("platform_account_identity_read", registry_names)
        self.assertEqual(set(registry_names), set(production_names))

    def test_publish_reconcile_is_local_append_only_and_zero_authority(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        reconcile = {tool["id"]: tool for tool in data["tools"]}["platform.publish.reconcile"]

        self.assertEqual(
            reconcile["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_reconcile",
        )
        self.assertEqual(reconcile["origin"], "host_private_ledger")
        self.assertEqual(reconcile["status"], "approval_gated_write")
        self.assertEqual(reconcile["side_effects"], ["local_ledger_write", "local_output"])
        self.assertFalse(reconcile["direct_execution_exposed"])
        for gate in (
            "single_use_approval",
            "existing_consumed_single_use_run_only",
            "exact_existing_approval_and_run",
            "append_only_crash_reconciliation",
            "manual_continuation_scope_enforced",
            "fail_closed_on_manual_scope_lineage_or_run_drift",
            "started_without_immutable_acceptance_receipt_becomes_absorbing_uncertain",
            "zero_platform_cdp_or_adapter_calls",
            "no_upload_submit_retry_or_publish",
            "no_publish_retry_or_continuation_authority",
            "local_ledger_and_receipt_output_mutation_only",
            "final_publication_unverified",
        ):
            self.assertIn(gate, reconcile["required_gates"])
        self.assertNotIn("network", reconcile["side_effects"])
        self.assertNotIn("account_write", reconcile["side_effects"])
        self.assertNotIn("publication", reconcile["side_effects"])

    def test_login_checkpoint_policy_is_ordinary_fresh_v1_only(self) -> None:
        policy_path = WORKSPACE / "config" / "agent-presets" / "new-media" / "platform-policy.json"
        policy = json.loads(policy_path.read_text(encoding="utf-8"))
        checkpoint = policy["publication"]["login_checkpoint_resume"]

        self.assertEqual(
            checkpoint["scope"],
            "ordinary_fresh_v1_only_before_any_upload_or_submit",
        )
        self.assertTrue(checkpoint["legacy_manual_v3_checkpoint_production_disabled"])
        self.assertTrue(checkpoint["legacy_manual_v3_receipts_history_read_only"])
        self.assertTrue(checkpoint["structured_depth_1_v2_forbidden"])
        self.assertTrue(checkpoint["exact_depth_1_v2_forbidden"])
        self.assertTrue(checkpoint["reuse_original_canonical_human_intent"])
        self.assertFalse(checkpoint["narrow_ack_is_publish_authority"])
        self.assertFalse(checkpoint["new_publish_command_required"])
        self.assertFalse(checkpoint["account_confirmation_required"])

    def test_creator_login_checkpoint_resume_is_read_only_and_not_authority(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {item["id"]: item for item in data["tools"]}
        creator = tools["platform.creator.read"]
        tool = tools[
            "platform.creator.login-checkpoint.resume"
        ]

        self.assertIn("transient_human_authorized_at", creator["required_gates"])
        self.assertIn("unique_fresh_publish_target_for_v1", creator["required_gates"])
        self.assertIn("ordinary_fresh_v1_creator_read_v4_only", creator["required_gates"])
        self.assertIn("legacy_v1_v2_v3_creator_read_production_disabled", creator["required_gates"])
        self.assertEqual(
            tool["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_creator_login_checkpoint_resume",
        )
        self.assertEqual(tool["status"], "approval_gated_read")
        self.assertFalse(tool["direct_execution_exposed"])
        self.assertIn("network", tool["side_effects"])
        self.assertIn("ordinary fresh v1 creator-read", tool["capability"])
        self.assertNotIn("manual v3", tool["capability"])
        self.assertNotIn("exact_r6_scope", tool["required_gates"])
        self.assertNotIn("ten_minute_ttl_capped_by_manual_grant", tool["required_gates"])
        self.assertIn("ordinary_fresh_v1_only", tool["required_gates"])
        self.assertIn("legacy_manual_v3_checkpoint_production_disabled", tool["required_gates"])
        self.assertIn("depth_1_v2_recovery_checkpoint_forbidden", tool["required_gates"])
        self.assertIn("v1_unique_fresh_publish_target_revalidated", tool["required_gates"])
        self.assertIn("opaque_checkpoint_id", tool["required_gates"])
        self.assertIn("same_process_checkpoint", tool["required_gates"])
        self.assertIn("ten_minute_ttl_capped_by_active_authority_window", tool["required_gates"])
        self.assertIn("narrow_human_capability_ack", tool["required_gates"])
        self.assertIn("ack_is_not_publish_authority", tool["required_gates"])
        self.assertIn("no_new_publish_command_or_account_confirmation", tool["required_gates"])
        self.assertIn("fresh_tri_platform_creator_read", tool["required_gates"])
        self.assertIn("session_operator_and_duplicate_reverified", tool["required_gates"])
        self.assertIn("default_identity_check_remains_skipped_by_policy", tool["required_gates"])
        self.assertIn("explicit_account_check_checkpoint_resume_forbidden", tool["required_gates"])
        self.assertNotIn("expected_account_session_operator_and_duplicate_reverified", tool["required_gates"])
        self.assertIn("zero_external_operation_fence", tool["required_gates"])
        self.assertIn("original_human_intent_v1", tool["required_gates"])
        self.assertIn("transient_human_authorized_at_from_original_intent", tool["required_gates"])
        self.assertIn("original_human_message_in_session_history", tool["required_gates"])
        self.assertIn("required_stable_session_id_hash", tool["required_gates"])
        self.assertIn("same_ack_turn_publish_continuation", tool["required_gates"])
        self.assertIn("no_upload_or_submit", tool["required_gates"])

    def test_creator_account_policy_defaults_to_skip_and_explicit_check_is_single_use(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {item["id"]: item for item in data["tools"]}
        creator = tools["platform.creator.read"]
        identity = tools["platform.account.identity.read"]
        commit = tools["platform.publish.commit"]

        self.assertIn("background read-only", creator["capability"])
        for gate in (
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
        ):
            self.assertIn(gate, creator["required_gates"])
        for legacy_gate in (
            "expected_account",
            "immutable_expected_account_binding",
            "background_account_session_operator_and_duplicate_verification",
            "continue_same_turn_on_exact_match_verified_session_operator_and_no_duplicate",
            "fail_closed_on_false_or_unknown_account_session_operator_or_duplicate",
            "platform_specific_blocker_for_identity_mismatch_session_invalid_operator_denied_challenge_or_duplicate",
        ):
            self.assertNotIn(legacy_gate, creator["required_gates"])
        self.assertIn(
            "no_user_account_confirmation_identifier_repetition_or_second_authorization",
            creator["required_gates"],
        )
        self.assertIn("row_level_duplicate_check", creator["required_gates"])
        self.assertEqual(
            identity["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_account_identity_read",
        )
        self.assertEqual(identity["status"], "approval_gated_read")
        self.assertEqual(
            identity["side_effects"],
            ["network", "logged_in_session_read", "local_ledger_write", "local_output"],
        )
        self.assertFalse(identity["direct_execution_exposed"])
        for gate in (
            "current_turn_direct_human_account_check_command",
            "host_derived_manifest_accounts",
            "no_model_platform_account_or_path_input",
            "single_use_account_check_intent",
            "claim_before_first_platform_identity_read",
            "failure_timeout_challenge_or_crash_consumes_intent",
            "diagnostic_does_not_satisfy_creator_read",
            "no_publish_authority",
            "no_upload_submit_publish_or_retry",
            "no_automatic_retry",
        ):
            self.assertIn(gate, identity["required_gates"])
        for gate in (
            "creator_read_account_policy_attested",
            "default_current_authenticated_session_or_explicit_exact_account_claim",
            "default_manifest_account_not_claimed_verified",
            "creator_read_session_operator_and_duplicate_verified",
            "explicit_account_check_intent_claimed_and_matched",
        ):
            self.assertIn(gate, commit["required_gates"])
        self.assertNotIn("expected_account", commit["required_gates"])
        self.assertNotIn(
            "creator_read_expected_account_session_operator_and_duplicate_verified",
            commit["required_gates"],
        )
        self.assertIn("duplicate_check", commit["required_gates"])
        self.assertIn("one_upload_one_submit_no_retry", commit["required_gates"])

    def test_account_policy_gates_fail_closed_on_default_or_one_shot_drift(self) -> None:
        cases = (
            ("platform.creator.read", "default_zero_account_identity_reads", "CREATOR_ACCOUNT_POLICY_GATES"),
            ("platform.account.identity.read", "no_publish_authority", "ACCOUNT_IDENTITY_READ_GATES"),
            ("platform.creator.login-checkpoint.resume", "explicit_account_check_checkpoint_resume_forbidden", "CHECKPOINT_ACCOUNT_POLICY_GATES"),
            ("platform.publish.commit", "default_manifest_account_not_claimed_verified", "COMMIT_ACCOUNT_POLICY_GATES"),
        )
        for tool_id, gate, expected_code in cases:
            with self.subTest(tool_id=tool_id, gate=gate), tempfile.TemporaryDirectory() as temp:
                data = json.loads(REGISTRY.read_text(encoding="utf-8"))
                tool = next(item for item in data["tools"] if item["id"] == tool_id)
                tool["required_gates"].remove(gate)
                path = Path(temp) / "registry.json"
                path.write_text(json.dumps(data), encoding="utf-8")
                code, result = self.run_registry(path)
                self.assertEqual(code, 2)
                self.assertIn(expected_code, {error["code"] for error in result["errors"]})

    def test_legacy_production_paths_fail_closed_if_quarantine_drifts(self) -> None:
        cases = (
            ("platform.publish.recovery.read", "status", "approval_gated_read"),
            ("platform.publish.recovery.authorize", "side_effects", ["local_ledger_write"]),
            ("platform.publish.manual-reconciliation.read", "required_gates", ["historical_receipts_read_only"]),
            ("platform.publish.manual-continuation.authorize", "capability", "manual continuation"),
        )
        for tool_id, field, value in cases:
            with self.subTest(tool_id=tool_id, field=field), tempfile.TemporaryDirectory() as temp:
                data = json.loads(REGISTRY.read_text(encoding="utf-8"))
                tool = next(item for item in data["tools"] if item["id"] == tool_id)
                tool[field] = value
                path = Path(temp) / "registry.json"
                path.write_text(json.dumps(data), encoding="utf-8")
                code, result = self.run_registry(path)
                self.assertEqual(code, 2)
                self.assertIn(
                    "LEGACY_PRODUCTION_TOOL_NOT_QUARANTINED",
                    {error["code"] for error in result["errors"]},
                )

    def test_legacy_manual_continuation_tools_are_quarantined(self) -> None:
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        tools = {tool["id"]: tool for tool in data["tools"]}
        reconciliation = tools["platform.publish.manual-reconciliation.read"]
        authorize = tools["platform.publish.manual-continuation.authorize"]

        self.assertEqual(
            reconciliation["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_manual_reconciliation_read",
        )
        self.assertEqual(reconciliation["status"], "quarantined")
        self.assertFalse(reconciliation["direct_execution_exposed"])
        self.assertEqual(reconciliation["side_effects"], [])
        self.assertIn("production_disabled_legacy_account_policy", reconciliation["required_gates"])
        self.assertIn("zero_adapter_calls", reconciliation["required_gates"])
        self.assertIn("zero_ledger_reads_writes", reconciliation["required_gates"])

        self.assertEqual(
            authorize["implementation"],
            "@baishang-ai/dsh-platform-publish:platform_publish_manual_continuation_authorize",
        )
        self.assertEqual(authorize["status"], "quarantined")
        self.assertFalse(authorize["direct_execution_exposed"])
        self.assertEqual(authorize["side_effects"], [])
        self.assertIn("production_disabled_legacy_account_policy", authorize["required_gates"])
        self.assertIn("function_entry_fail_closed_before_parameter_or_authority_processing", authorize["required_gates"])

        prepare = tools["platform.publish.prepare"]
        commit = tools["platform.publish.commit"]
        self.assertIn("creator_read_v4_only", prepare["required_gates"])
        self.assertIn("unique_fresh_publish_target_for_v1", prepare["required_gates"])
        self.assertIn("legacy_v1_v2_v3_creator_receipts_fail_closed_in_production", prepare["required_gates"])
        self.assertNotIn("active_manual_continuation_grant_for_v3", prepare["required_gates"])
        self.assertIn("real_human_authorized_at_preserved", prepare["required_gates"])
        self.assertIn("authorized_at_matches_direct_human_event", prepare["required_gates"])
        self.assertIn("creator_read_v4_only", commit["required_gates"])
        self.assertIn("unique_fresh_publish_target_for_v1", commit["required_gates"])
        self.assertIn("legacy_recovery_and_manual_paths_production_disabled", commit["required_gates"])
        self.assertNotIn("host_private_manual_continuation_anchor", commit["required_gates"])
        self.assertIn("authorized_at_matches_direct_human_event", commit["required_gates"])
        self.assertIn("same_human_intent_v1_chain", commit["required_gates"])
        self.assertNotIn("manual_successor_absorbing_uncertainty", commit["required_gates"])


if __name__ == "__main__":
    unittest.main()
