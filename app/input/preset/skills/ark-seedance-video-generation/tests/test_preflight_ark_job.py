import importlib.util
import json
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "scripts" / "preflight_ark_job.py"
SPEC = importlib.util.spec_from_file_location("preflight_ark_job", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


def digest(path: Path) -> str:
    return sha256(path.read_bytes()).hexdigest()


def governed_source_facts():
    return json.loads(json.dumps(MODULE.GOVERNED_SOURCE_FACTS))


def product_paths() -> tuple[Path, Path]:
    for parent in Path(__file__).resolve().parents:
        if not (parent / MODULE.CANONICAL_POLICY_PATH).is_file():
            continue
        for module in ("packages/dsh-ark-generation", "extensions/baishang-ark-generation"):
            executor = parent / module / "lib/executor.js"
            if executor.is_file():
                return parent, executor
    raise RuntimeError("Ark executor and its policy not found in the same workspace")


class ArkPreflightTests(unittest.TestCase):
    def test_javascript_host_and_python_preflight_share_raw_fullwidth_authority_bytes(self):
        node_source = """
const { paidApprovalAuthorizationText, rightsAttestationAuthorizationText } = await import(process.argv[1]);
const job = { job_id: 'task-seedance20-v1', settings: { model: 'doubao-seedance-2-0-260128', duration_seconds: 15, resolution: '720p', ratio: '9:16' } };
process.stdout.write(JSON.stringify({
  rights: rightsAttestationAuthorizationText(job.job_id, 'V1', '大陈'),
  paid: paidApprovalAuthorizationText(job, 'a'.repeat(64), { max_amount_cny: 16 })
}));
"""
        root, executor = product_paths()
        result = subprocess.run(["node", "--input-type=module", "--eval", node_source, executor.as_uri()], cwd=root, text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        host = json.loads(result.stdout)
        self.assertEqual(host["rights"], MODULE.expected_rights_authorization_text("task-seedance20-v1", "V1", "大陈"))
        self.assertEqual(host["paid"], MODULE.expected_paid_authorization_text("task-seedance20-v1", "a" * 64, MODULE.SEEDANCE_20_MODEL, 15, "720p", "9:16", 16))
        self.assertIn("：", host["rights"])
        self.assertIn("（job digest", host["paid"])
        self.assertNotEqual(host["rights"], host["rights"].replace("：", ":"))
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.output_root = self.root / "output"
        self.output_root.mkdir()
        self.now = datetime.now(timezone.utc).isoformat()
        self.source_index = self.root / ".dsh/skills/ark-seedance-video-generation/references/official-doc-index.json"
        self.source_index.parent.mkdir(parents=True)
        self.source_index.write_text(json.dumps({
            "schema_version": "ark-official-doc-index.v1",
            "captured_at": self.now,
            "region": "cn-beijing",
            "runtime_verification_required": True,
            "sources": MODULE.REQUIRED_OFFICIAL_SOURCES,
            "verified_facts": governed_source_facts(),
        }), "utf-8")
        self.docs = self.root / "official-doc-index.json"
        self.docs.write_text(json.dumps({
            "schema_version": "ark-task-doc-snapshot.v1",
            "captured_at": self.now,
            "source_skill_index_path": str(self.source_index),
            "source_skill_index_sha256": digest(self.source_index),
            "runtime_verification_required": True,
            "user_doc_ids": ["2607688", "2607689", "2291680", "2222480", "2298881", "2608626"],
            "verified_facts": {
                "model": "doubao-seedance-2-5-260628",
                "duration_seconds": 20,
                "resolution": "720p",
                "ratio": "9:16",
                "price_cny_per_million_tokens": 70,
                "pricing_source_url": MODULE.GOVERNED_MODEL_PROFILES[MODULE.SEEDANCE_25_MODEL]["pricing_source_url"],
                "input_video_seconds": 0,
                "estimated_completion_tokens": 432000,
                "estimated_amount_cny": 30.24,
                "post_auto_retry_allowed": False,
                "portrait_binding": "authorized concrete image/audio Asset IDs resolved only inside DSH Host",
                "create_omni_reference_task_type": "auto",
            }
        }), "utf-8")
        self.status = self.root / "character-status.json"
        self.status.write_text(json.dumps({
            "schema_version": "baishang-character-status.v1",
            "captured_at": self.now,
            "catalog_revision": "a" * 64,
            "character_name": "大陈",
            "person_configured": True,
            "ark_human_voice_configured": True,
            "video_ready": True,
            "credential_configured": True,
        }, ensure_ascii=False), "utf-8")
        self.policy = self.root / MODULE.CANONICAL_POLICY_PATH
        self.policy.parent.mkdir(parents=True)
        self.policy.write_bytes((product_paths()[0] / MODULE.CANONICAL_POLICY_PATH).read_bytes())
        self.locked_dialogue = self.root / "locked-dialogue.v1.json"
        self.locked_dialogue.write_text(json.dumps({
            "schema_version": "locked-dialogue.v1",
            "job_id": "20260818-dachen-delivery-v1",
            "version": "V1",
            "lines": [
                {"line_id": "L01", "start_ms": 0, "end_ms": 3000, "expected_text": "跑得快不等于交付稳。"},
                {"line_id": "L02", "start_ms": 3000, "end_ms": 8000, "expected_text": "交付必须可复核。"},
            ],
        }, ensure_ascii=False), "utf-8")
        self.prompt = self.root / "video-prompt.md"
        self.prompt.write_text(
            "图片1中的人物是大陈，音频1定义音色。跑得快不等于交付稳。交付必须可复核。\n"
            "0–3秒：开门见山。\n3–8秒：经营问题。\n8–15秒：交付判断。\n15–20秒：正脸收束。\n"
            + MODULE.TEXT_FREE_PROMPT_TAIL + "\n",
            "utf-8",
        )
        self.rights = self.root / "rights-attestation.json"
        # Fixed historical V2 input, also retained in video-ip-continuity's archived contract.
        rights_text = (
            "确认任务 20260818-dachen-delivery-v1 V1：我确认拥有大陈形象与声音用于商业生成、传输和公开发布的合法权利，"
            "并同意本任务使用声音样本；这只是权利证明，不是平台上传或发布授权，且不泛化。"
        )
        self.rights.write_text(json.dumps({
            "schema_version": "ark-human-video-rights.v2",
            "task_id": "20260818-dachen-delivery-v1",
            "version": "V1",
            "character_name": "大陈",
            "confirmed_at": self.now,
            "source": "dsh_host_current_turn_direct_human",
            "approval_channel": "dsh-current-session-human-generation-rights",
            "human_message_id_sha256": "b" * 64,
            "human_turn": 1,
            "authorization_text": rights_text,
            "authorization_sha256": sha256(rights_text.encode("utf-8")).hexdigest(),
            "commercial_generation_and_publish_rights_confirmed": True,
            "voice_sample_use_confirmed": True,
            "do_not_generalize": True,
        }, ensure_ascii=False), "utf-8")
        self.job = {
            "schema_version": "ark-human-video-job.v2",
            "job_id": "20260818-dachen-delivery-v1",
            "version": "V1",
            "topic": "选 AI 员工：看速度还是看交付",
            "provider": "volcengine-ark",
            "docs_snapshot": {
                "index_path": self.docs.name,
                "index_sha256": digest(self.docs),
                "captured_at": self.now,
                "runtime_verification_required": True,
            },
            "character_binding": {
                "character_name": "大陈",
                "status_path": self.status.name,
                "status_sha256": digest(self.status),
                "catalog_revision": "a" * 64,
                "required_capabilities": ["ark_person", "ark_video_voice"],
                "raw_asset_ids_in_job": False,
            },
            "policy_binding": {
                "path": MODULE.CANONICAL_POLICY_PATH,
                "sha256": MODULE.CANONICAL_POLICY_SHA256,
                "schema_version": MODULE.CANONICAL_POLICY_SCHEMA_VERSION,
                "version": MODULE.CANONICAL_POLICY_VERSION,
            },
            "locked_dialogue": {"path": self.locked_dialogue.name, "sha256": digest(self.locked_dialogue)},
            "prompt": {"path": self.prompt.name, "sha256": digest(self.prompt)},
            "settings": {
                "model": "doubao-seedance-2-5-260628",
                "resolution": "720p",
                "ratio": "9:16",
                "duration_seconds": 20,
                "fps_assumption": 24,
                "generate_audio": True,
                "return_last_frame": True,
                "output_format": "mp4",
                "watermark": False,
                "omni_reference_task_type": "auto",
            },
            "rights_attestation": {"path": self.rights.name, "sha256": digest(self.rights), "status": "CONFIRMED"},
            "output_dir": "output/run-v1",
            "cost": {
                "currency": "CNY",
                "unit_price_per_million_tokens": 70,
                "estimated_completion_tokens": 432000,
                "estimated_amount": 30.24,
                "max_amount": 35,
                "actual_by_usage": True,
                "approval_required": True,
            },
            "approval": {"status": "PENDING", "approval_id": None},
            "retry": {
                "max_paid_submissions": 1,
                "automatic_post_retry": False,
                "poll_get_retry": True,
                "reuse_successful_task": True,
            },
        }

    def tearDown(self):
        self.temp.cleanup()

    def validate(self):
        path = self.root / "job.json"
        path.write_text(json.dumps(self.job, ensure_ascii=False), "utf-8")
        return MODULE.validate(self.job, path, self.root, self.output_root)

    def rewrite_for_duration(self, duration):
        self.rewrite_for_profile(MODULE.SEEDANCE_25_MODEL, duration)

    def rewrite_for_profile(self, model, duration):
        selected_model = MODULE.GOVERNED_MODEL_PROFILES[model]
        profile = selected_model["durations"][duration]
        self.job["settings"]["model"] = model
        self.job["settings"]["duration_seconds"] = duration
        if selected_model["create_omni_reference_task_type"] is None:
            self.job["settings"].pop("omni_reference_task_type", None)
        else:
            self.job["settings"]["omni_reference_task_type"] = selected_model["create_omni_reference_task_type"]
        self.job["cost"]["unit_price_per_million_tokens"] = selected_model["unit_price"]
        self.job["cost"]["estimated_completion_tokens"] = profile["estimated_completion_tokens"]
        self.job["cost"]["estimated_amount"] = profile["estimated_amount"]
        self.job["cost"]["max_amount"] = profile["max_amount"]
        self.prompt.write_text(
            "图片1中的人物是大陈，音频1定义音色。跑得快不等于交付稳。交付必须可复核。\n"
            + "。".join(profile["prompt_markers"]) + "。\n"
            + MODULE.TEXT_FREE_PROMPT_TAIL + "\n",
            "utf-8",
        )
        self.job["prompt"]["sha256"] = digest(self.prompt)
        facts = json.loads(self.docs.read_text("utf-8"))
        facts["verified_facts"]["model"] = model
        facts["verified_facts"]["duration_seconds"] = duration
        facts["verified_facts"]["price_cny_per_million_tokens"] = selected_model["unit_price"]
        facts["verified_facts"]["pricing_source_url"] = selected_model["pricing_source_url"]
        facts["verified_facts"]["estimated_completion_tokens"] = profile["estimated_completion_tokens"]
        facts["verified_facts"]["estimated_amount_cny"] = profile["estimated_amount"]
        facts["verified_facts"]["create_omni_reference_task_type"] = selected_model["create_omni_reference_task_type"] or "omitted"
        self.docs.write_text(json.dumps(facts, ensure_ascii=False), "utf-8")
        self.job["docs_snapshot"]["index_sha256"] = digest(self.docs)

    def test_valid_20_second_job_reaches_paid_approval_gate(self):
        report = self.validate()
        self.assertTrue(report["valid"], report["errors"])
        self.assertEqual(report["status"], "READY_FOR_PAID_APPROVAL")
        self.assertFalse(report["performs_network_calls"])
        self.assertFalse(report["submits_paid_job"])

    def test_missing_policy_binding_is_blocked(self):
        self.job.pop("policy_binding")
        report = self.validate()
        self.assertIn("MACHINE_POLICY_BINDING", {error["code"] for error in report["errors"]})

    def test_missing_canonical_policy_file_is_blocked(self):
        self.policy.unlink()
        report = self.validate()
        self.assertIn("MACHINE_POLICY_MISSING", {error["code"] for error in report["errors"]})

    def test_canonical_policy_hash_drift_is_blocked(self):
        self.policy.write_bytes(self.policy.read_bytes() + b"\n")
        report = self.validate()
        self.assertIn("MACHINE_POLICY_DIGEST_MISMATCH", {error["code"] for error in report["errors"]})

    def test_policy_binding_hash_drift_is_blocked(self):
        self.job["policy_binding"]["sha256"] = "f" * 64
        report = self.validate()
        self.assertIn("MACHINE_POLICY_BINDING", {error["code"] for error in report["errors"]})

    def test_positive_model_subtitle_intent_is_blocked(self):
        text = self.prompt.read_text("utf-8").replace(
            "【机器策略固定约束，不得改写】", "字幕由模型生成。\n【机器策略固定约束，不得改写】",
        )
        self.prompt.write_text(text, "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_POSITIVE_SUBTITLE_INTENT", {error["code"] for error in report["errors"]})

    def test_scattered_policy_markers_without_exact_tail_are_blocked(self):
        self.prompt.write_text(
            "图片1中的人物是大陈，音频1定义音色。0–3秒 3–8秒 8–15秒 15–20秒。"
            + "；".join(MODULE.REQUIRED_TEXT_FREE_PROMPT_MARKERS),
            "utf-8",
        )
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_POLICY_TAIL", {error["code"] for error in report["errors"]})

    def test_missing_locked_dialogue_binding_is_blocked(self):
        self.job.pop("locked_dialogue")
        report = self.validate()
        self.assertIn("LOCKED_DIALOGUE_BINDING", {error["code"] for error in report["errors"]})

    def test_locked_dialogue_hash_drift_is_blocked(self):
        self.locked_dialogue.write_bytes(self.locked_dialogue.read_bytes() + b"\n")
        report = self.validate()
        self.assertIn("LOCKED_DIALOGUE_DIGEST_MISMATCH", {error["code"] for error in report["errors"]})

    def test_prompt_must_contain_locked_dialogue_exactly_once(self):
        self.prompt.write_text(self.prompt.read_text("utf-8").replace("交付必须可复核。", "交付可以复核。"), "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_DIALOGUE_MISMATCH", {error["code"] for error in report["errors"]})

    def test_seedance_20_15_second_job_reaches_paid_approval_gate(self):
        self.rewrite_for_profile(MODULE.SEEDANCE_20_MODEL, 15)
        report = self.validate()
        self.assertTrue(report["valid"], report["errors"])

    def test_seedance_20_rejects_20_seconds(self):
        self.rewrite_for_profile(MODULE.SEEDANCE_20_MODEL, 15)
        self.job["settings"]["duration_seconds"] = 20
        report = self.validate()
        self.assertFalse(report["valid"])
        self.assertIn("RUNTIME_SPEC", {error["code"] for error in report["errors"]})

    def test_seedance_20_rejects_25_only_omni_field(self):
        self.rewrite_for_profile(MODULE.SEEDANCE_20_MODEL, 15)
        self.job["settings"]["omni_reference_task_type"] = "auto"
        report = self.validate()
        self.assertIn("UNKNOWN_FIELD", {error["code"] for error in report["errors"]})

    def test_seedance_20_rejects_25_price(self):
        self.rewrite_for_profile(MODULE.SEEDANCE_20_MODEL, 15)
        self.job["cost"]["unit_price_per_million_tokens"] = 70
        report = self.validate()
        self.assertIn("PRICE", {error["code"] for error in report["errors"]})

    def test_string_duration_is_rejected(self):
        self.job["settings"]["duration_seconds"] = "15"
        report = self.validate()
        self.assertFalse(report["valid"])
        self.assertIn("RUNTIME_SPEC", {error["code"] for error in report["errors"]})

    def test_valid_15_second_job_reaches_paid_approval_gate(self):
        self.rewrite_for_duration(15)
        report = self.validate()
        self.assertTrue(report["valid"], report["errors"])
        self.assertEqual(report["status"], "READY_FOR_PAID_APPROVAL")
        self.assertFalse(report["performs_network_calls"])
        self.assertFalse(report["submits_paid_job"])

    def test_16_second_job_is_rejected(self):
        self.rewrite_for_duration(20)
        self.job["settings"]["duration_seconds"] = 16
        report = self.validate()
        self.assertFalse(report["valid"])
        self.assertIn("RUNTIME_SPEC", {error["code"] for error in report["errors"]})

    def test_15_second_cost_cap_must_be_25(self):
        self.rewrite_for_duration(15)
        self.job["cost"]["max_amount"] = 35
        report = self.validate()
        self.assertIn("COST_CAP", {error["code"] for error in report["errors"]})

    def test_20_second_cost_cap_must_remain_35(self):
        self.job["cost"]["max_amount"] = 25
        report = self.validate()
        self.assertIn("COST_CAP", {error["code"] for error in report["errors"]})

    def test_15_second_prompt_requires_15_second_markers(self):
        self.rewrite_for_duration(15)
        self.prompt.write_text("图片1中的人物是大陈，音频1定义音色。0–3秒 3–8秒 8–15秒 15–20秒", "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_CONTRACT", {error["code"] for error in report["errors"]})

    def test_15_second_prompt_rejects_20_second_cross_markers(self):
        self.rewrite_for_duration(15)
        self.prompt.write_text("图片1中的人物是大陈，音频1定义音色。0–3秒 3–8秒 8–12秒 12–15秒 8–15秒 15–20秒", "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_CONTRACT", {error["code"] for error in report["errors"]})
        self.assertTrue(any("cross-profile" in error["message"] for error in report["errors"]))

    def test_20_second_prompt_rejects_15_second_cross_markers(self):
        self.prompt.write_text("图片1中的人物是大陈，音频1定义音色。0–3秒 3–8秒 8–15秒 15–20秒 8–12秒 12–15秒", "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("PROMPT_CONTRACT", {error["code"] for error in report["errors"]})
        self.assertTrue(any("cross-profile" in error["message"] for error in report["errors"]))

    def test_rights_text_must_bind_task_and_version(self):
        rights = json.loads(self.rights.read_text("utf-8"))
        rights["authorization_text"] = "确认形象与声音用于商业生成，并同意使用声音样本。"
        self.rights.write_text(json.dumps(rights, ensure_ascii=False), "utf-8")
        self.job["rights_attestation"]["sha256"] = digest(self.rights)
        report = self.validate()
        self.assertIn("RIGHTS_TEXT", {error["code"] for error in report["errors"]})

    def test_15_second_docs_facts_must_match_15_second_profile(self):
        self.rewrite_for_duration(15)
        facts = json.loads(self.docs.read_text("utf-8"))
        facts["verified_facts"]["estimated_completion_tokens"] = 432000
        self.docs.write_text(json.dumps(facts, ensure_ascii=False), "utf-8")
        self.job["docs_snapshot"]["index_sha256"] = digest(self.docs)
        report = self.validate()
        self.assertIn("DOC_SNAPSHOT", {error["code"] for error in report["errors"]})

    def test_raw_asset_reference_is_rejected(self):
        self.prompt.write_text("图片1 asset://secret 音频1 0–3秒 3–8秒 8–15秒 15–20秒", "utf-8")
        self.job["prompt"]["sha256"] = digest(self.prompt)
        report = self.validate()
        self.assertIn("SENSITIVE_PROMPT", {error["code"] for error in report["errors"]})

    def test_raw_asset_id_without_scheme_is_rejected(self):
        self.job["topic"] = "do not expose asset-20260818DACHEN01"
        report = self.validate()
        self.assertIn("SENSITIVE_JOB", {error["code"] for error in report["errors"]})

    def test_missing_task_rights_is_blocked(self):
        rights = json.loads(self.rights.read_text("utf-8"))
        rights["voice_sample_use_confirmed"] = False
        self.rights.write_text(json.dumps(rights, ensure_ascii=False), "utf-8")
        self.job["rights_attestation"]["sha256"] = digest(self.rights)
        report = self.validate()
        self.assertIn("RIGHTS_NOT_CONFIRMED", {error["code"] for error in report["errors"]})

    def test_character_revision_drift_is_blocked(self):
        self.job["character_binding"]["catalog_revision"] = "b" * 64
        report = self.validate()
        self.assertIn("CHARACTER_DRIFT", {error["code"] for error in report["errors"]})

    def test_post_retry_policy_is_fail_closed(self):
        self.job["retry"]["automatic_post_retry"] = True
        report = self.validate()
        self.assertIn("RETRY_POLICY", {error["code"] for error in report["errors"]})

    def test_malformed_cost_is_rejected_without_crashing(self):
        self.job["cost"]["estimated_amount"] = "30.24"
        report = self.validate()
        self.assertIn("ESTIMATE", {error["code"] for error in report["errors"]})

    def test_non_object_job_is_rejected_without_crashing(self):
        report = MODULE.validate([], self.root / "job.json", self.root, self.output_root)
        self.assertEqual(report["status"], "PREFLIGHT_BLOCKED")
        self.assertIn("TYPE", {error["code"] for error in report["errors"]})

    def test_structured_evidence_cannot_be_replaced_by_text_file(self):
        fake = self.root / "rights.txt"
        fake.write_text("not a JSON rights object", "utf-8")
        self.job["rights_attestation"]["path"] = fake.name
        self.job["rights_attestation"]["sha256"] = digest(fake)
        report = self.validate()
        self.assertIn("RIGHTS_SCOPE", {error["code"] for error in report["errors"]})

    def test_empty_authorization_text_is_blocked(self):
        rights = json.loads(self.rights.read_text("utf-8"))
        rights["authorization_text"] = ""
        self.rights.write_text(json.dumps(rights, ensure_ascii=False), "utf-8")
        self.job["rights_attestation"]["sha256"] = digest(self.rights)
        report = self.validate()
        self.assertIn("RIGHTS_TEXT", {error["code"] for error in report["errors"]})

    def test_future_rights_timestamp_is_blocked(self):
        rights = json.loads(self.rights.read_text("utf-8"))
        rights["confirmed_at"] = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        self.rights.write_text(json.dumps(rights, ensure_ascii=False), "utf-8")
        self.job["rights_attestation"]["sha256"] = digest(self.rights)
        report = self.validate()
        self.assertIn("FUTURE_TIMESTAMP", {error["code"] for error in report["errors"]})

    def test_stale_rights_timestamp_is_blocked(self):
        rights = json.loads(self.rights.read_text("utf-8"))
        rights["confirmed_at"] = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat()
        self.rights.write_text(json.dumps(rights, ensure_ascii=False), "utf-8")
        self.job["rights_attestation"]["sha256"] = digest(self.rights)
        report = self.validate()
        self.assertIn("STALE_RIGHTS_ATTESTATION", {error["code"] for error in report["errors"]})

    def test_non_authoritative_source_index_is_blocked(self):
        alternate = self.root / "alternate-source-index.json"
        alternate.write_bytes(self.source_index.read_bytes())
        task_docs = json.loads(self.docs.read_text("utf-8"))
        task_docs["source_skill_index_path"] = str(alternate)
        task_docs["source_skill_index_sha256"] = digest(alternate)
        self.docs.write_text(json.dumps(task_docs), "utf-8")
        self.job["docs_snapshot"]["index_sha256"] = digest(self.docs)
        report = self.validate()
        self.assertIn("DOC_SNAPSHOT", {error["code"] for error in report["errors"]})

    def rewrite_source_index(self, mutate):
        source = json.loads(self.source_index.read_text("utf-8"))
        mutate(source)
        self.source_index.write_text(json.dumps(source, ensure_ascii=False), "utf-8")
        task_docs = json.loads(self.docs.read_text("utf-8"))
        task_docs["source_skill_index_sha256"] = digest(self.source_index)
        self.docs.write_text(json.dumps(task_docs, ensure_ascii=False), "utf-8")
        self.job["docs_snapshot"]["index_sha256"] = digest(self.docs)

    def test_tampered_official_url_is_blocked(self):
        self.rewrite_source_index(lambda source: source["sources"][0].update({"url": "https://example.invalid/"}))
        report = self.validate()
        self.assertIn("DOC_SNAPSHOT", {error["code"] for error in report["errors"]})

    def test_non_object_official_source_entry_is_blocked(self):
        self.rewrite_source_index(lambda source: source["sources"].append("not-an-object"))
        report = self.validate()
        self.assertIn("DOC_SNAPSHOT", {error["code"] for error in report["errors"]})

    def test_wrong_create_endpoint_is_blocked(self):
        self.rewrite_source_index(lambda source: source["verified_facts"].update({"create_endpoint": "https://example.invalid/tasks"}))
        report = self.validate()
        self.assertIn("DOC_SNAPSHOT", {error["code"] for error in report["errors"]})

    def test_stale_character_status_is_blocked(self):
        status = json.loads(self.status.read_text("utf-8"))
        status["captured_at"] = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
        self.status.write_text(json.dumps(status, ensure_ascii=False), "utf-8")
        self.job["character_binding"]["status_sha256"] = digest(self.status)
        report = self.validate()
        self.assertIn("STALE_CHARACTER_STATUS", {error["code"] for error in report["errors"]})

    def test_non_finite_or_excessive_cost_cap_is_blocked(self):
        self.job["cost"]["max_amount"] = float("inf")
        report = self.validate()
        self.assertIn("COST_CAP", {error["code"] for error in report["errors"]})

    def test_duplicate_json_key_is_rejected(self):
        with self.assertRaises(MODULE.DuplicateKey):
            json.loads('{"a":1,"a":2}', object_pairs_hook=MODULE.strict_object)


if __name__ == "__main__":
    unittest.main()
