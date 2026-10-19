import copy
import hashlib
import importlib.util
import json
import os
import signal
import stat
import subprocess
import tempfile
import time
import unittest
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_fresh_publish_target.py"
SPEC = importlib.util.spec_from_file_location("validate_fresh_publish_target", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)
REAL_MEDIA_QC = MODULE._media_qc
REAL_COMPLETION_MEDIA_PROBE = MODULE._completion_media_probe
REAL_COMPLETION_MEDIA_PROBE_FROM_FDS = MODULE._completion_media_probe_from_fds
REAL_SHA256_FILE = MODULE._sha256_file


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


class FreshTargetFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name).resolve()
        (self.workspace / "memory/video-ip/publish-targets").mkdir(parents=True)
        (self.workspace / "approved").mkdir(parents=True)
        self.publish_ledger = self.workspace / "fixed-production-publish.sqlite"
        self.generation_ledger = self.workspace / MODULE.GENERATION_LEDGER_RELATIVE
        self.rights_authority_ledger = self.workspace / "fixed-rights-authority.sqlite"
        self.publish_ledger.write_bytes(b"publish-ledger-fixture")
        self.generation_ledger.write_bytes(b"generation-ledger-fixture")
        self.rights_authority_ledger.write_bytes(b"rights-authority-fixture")
        self.package_id = "20260826-dachen-seedance20-v1"
        self.target_id = f"publish-target-{self.package_id}"
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.recorded_at = self.iso(self.now)
        self.rights_at = self.iso(self.now - timedelta(minutes=7))
        self.approved_at = self.iso(self.now - timedelta(minutes=6))
        self.claimed_at = self.iso(self.now - timedelta(minutes=5))
        self.submitted_at = self.iso(self.now - timedelta(minutes=4, seconds=30))
        self.completed_at = self.iso(self.now - timedelta(minutes=4))
        self.lineage_at = self.iso(self.now - timedelta(minutes=3))
        self.decode_at = self.iso(self.now - timedelta(minutes=2))
        self.checked_at = self.iso(self.now - timedelta(minutes=1))
        self.patchers = [
            mock.patch.object(MODULE, "PUBLISH_LEDGER_PATH", self.publish_ledger),
            mock.patch.object(MODULE, "RIGHTS_AUTHORITY_LEDGER_PATH", self.rights_authority_ledger),
            mock.patch.object(MODULE, "_run_content_validator", side_effect=self.content_validator_result),
            mock.patch.object(MODULE, "_run_gate_validator", return_value={"valid": True}),
            mock.patch.object(MODULE, "_inspect_ledgers", return_value={
                "schema_version": "fresh-publish-ledger-inspection.v1", "valid": True, "ledger_writes": 0,
                "generation": {"created_at": self.claimed_at, "updated_at": self.completed_at},
            }),
            mock.patch.object(MODULE, "_media_qc", side_effect=self.media_qc),
            mock.patch.object(
                MODULE, "_completion_media_probe", side_effect=self.completion_media_probe
            ),
        ]
        for patcher in self.patchers:
            patcher.start()
        self.build()

    def tearDown(self):
        for patcher in reversed(self.patchers):
            patcher.stop()
        self.temp.cleanup()

    @staticmethod
    def iso(value: datetime) -> str:
        return value.isoformat().replace("+00:00", "Z")

    def write_bytes(self, relative: str, raw: bytes) -> Path:
        path = self.workspace / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        return path

    def write_json(self, relative: str, value: object) -> Path:
        return self.write_bytes(relative, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode())

    def binding(self, relative: str) -> dict[str, str]:
        path = self.workspace / relative
        return {"path": relative, "sha256": sha(path.read_bytes())}

    def media_qc(
        self,
        path: Path,
        *,
        expected_sha256=None,
        expected_size_bytes=None,
        deadline=None,
    ) -> dict[str, object]:
        self.assertIsInstance(deadline, float)
        if expected_sha256 is not None:
            self.assertEqual(expected_sha256, sha(path.read_bytes()))
        if expected_size_bytes is not None:
            self.assertEqual(expected_size_bytes, path.stat().st_size)
        name = path.name
        if name == "generated.mp4" or name == "final.mp4":
            hashes = [f"{index:016x}" for index in range(15)]
        elif name == "unrelated-final.mp4":
            hashes = ["aaaaaaaaaaaaaaaa"] * 15
        else:
            hashes = ["ffffffffffffffff"] * 15
        return {
            "duration_seconds": 15.0,
            "width": 1080,
            "height": 1920,
            "frame_dhashes": hashes,
            "stream_counts": {"video": 1, "audio": 1, "other": 0, "total": 2},
            "audio_pcm_sha256": "9" * 64,
        }

    def completion_media_probe(
        self,
        video_path: Path,
        last_frame_path: Path,
        _last_frame_mime_type: str,
        **_bindings,
    ) -> dict[str, object]:
        if video_path == self.workspace / self.generated_rel:
            duration = MODULE.Decimal("15.0")
        elif "A1_J1_LEGACY_20S" in video_path.as_posix():
            duration = MODULE.Decimal("20.064")
        else:
            duration = MODULE.Decimal("15.072")
        return {
            "passed": True,
            "duration_seconds": duration,
            "width": 720,
            "height": 1280,
            "audio_track_present": True,
            "avg_frame_rate": "24/1",
            "errors": [],
            "probe_passed": True,
            "complete_decode_passed": True,
            "last_frame_decode_passed": True,
            "video_streams": 1,
            "audio_streams": 1,
            "total_streams": 2,
            "stream_types": ["audio", "video"],
            "last_frame_dhash": "0" * 16,
            "video_sha256": sha(video_path.read_bytes()),
            "video_size_bytes": video_path.stat().st_size,
            "last_frame_sha256": sha(last_frame_path.read_bytes()),
            "last_frame_size_bytes": last_frame_path.stat().st_size,
        }

    def content_validator_result(self, *_args) -> dict[str, object]:
        return {
            "valid": True,
            "package_id": self.package_id,
            "qc_status": "PASS",
            "visual_qc_status": "MACHINE_PASSED",
            "artifacts_checked": 8,
            "source_master_status": "PASS",
            "source_master_mechanical_status": "PASS",
            "source_master_ocr_status": "PASS",
            "source_master_asr_status": "PASS",
            "source_master_asr_material_mismatches": 0,
            "source_master_asr_evidence_uncertainties": 0,
            "source_master_asr_disagreements": 1,
            "source_master_asr_alignment_method": "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1",
            "source_master_asr_alignment_anchor_engine_id": "fixture-asr@1",
            "source_master_policy_sha256": MODULE.VIDEO_POLICY_SHA256,
            "source_master_evidence_bundle_sha256": self.binding(self.evidence_bundle_rel)["sha256"],
            "source_master_source_qc_sha256": self.binding(self.source_qc_rel)["sha256"],
            "source_master_receipt_sha256": self.binding(self.master_receipt_rel)["sha256"],
            "source_master_video_sha256": self.binding(self.generated_rel)["sha256"],
            "final_audio_lineage": {
                "status": "PASS",
                "method": MODULE.AUDIO_PCM_LINEAGE_METHOD,
                "source_pcm_sha256": "9" * 64,
                "final_pcm_sha256": "9" * 64,
                "source_streams": {"video": 1, "audio": 1, "other": 0, "total": 2},
                "final_streams": {"video": 1, "audio": 1, "other": 0, "total": 2},
            },
        }

    def target(self, target_id: str, package_id: str, manifest_path: str, video_sha: str, *, sequence=1, state="TERMINAL", supersedes=None, recorded_at="2026-08-23T00:00:00Z", reason="UPLOAD_UNCERTAIN_TERMINAL"):
        return {
            "schema_version": "publish-target.v1",
            "target_id": target_id,
            "sequence": sequence,
            "state": state,
            "package_id": package_id,
            "manifest_path": manifest_path,
            "manifest_digest": sha(f"manifest-{package_id}".encode()),
            "video_sha256": video_sha,
            "source_run_id": "20260818-dachen-15s-v1-r6",
            "supersedes_target_id": supersedes,
            "recorded_at": recorded_at,
            "reason_code": reason,
        }

    def platform(self, account: str) -> dict[str, object]:
        return {
            "account": account,
            "copy": {"inline": f"copy-{account}"},
            "covers": {
                "portrait_3_4": {"path": "unused-v.png", "sha256": "1" * 64},
                "landscape_4_3": {"path": "unused-h.png", "sha256": "2" * 64},
            },
            "publish_intent": "NEW",
            "replace_target": "",
            "schedule": "IMMEDIATE",
            "work_match": {"mode": "title_contains", "text": "fresh"},
            "aigc_disclosure": "PLATFORM_UI_REQUIRED",
        }

    def build(self):
        accounts = {"douyin": "98716970017", "wechat_channels": "sphsSHpMOSTccur", "kuaishou": "智者大陈"}
        old_r6 = self.write_bytes("old/r6/video.mp4", b"old-r6-video")
        old_r8 = self.write_bytes("old/r8/video.mp4", b"old-r8-video")
        r6_manifest = {
            "schema_version": "tri-platform-package.v2", "package_id": "20260818-dachen-15s-v1-r6",
            "video": {"path": "video.mp4", "sha256": sha(old_r6.read_bytes())},
            "platforms": {platform: self.platform(account) for platform, account in accounts.items()},
        }
        r8_manifest = {
            "schema_version": "tri-platform-package.v2", "package_id": MODULE.R8_PACKAGE_ID,
            "video": {"path": "video.mp4", "sha256": sha(old_r8.read_bytes())},
            "platforms": {platform: self.platform(account) for platform, account in accounts.items()},
        }
        self.write_json("old/r6/manifest.json", r6_manifest)
        self.write_json("old/r8/manifest.json", r8_manifest)
        r6 = self.target(
            "publish-target-20260818-dachen-15s-v1-r6", "20260818-dachen-15s-v1-r6",
            "old/r6/manifest.json", sha(old_r6.read_bytes()),
        )
        r8_ready = self.target(
            MODULE.R8_TARGET_ID, MODULE.R8_PACKAGE_ID, "old/r8/manifest.json", sha(old_r8.read_bytes()),
            state="READY", supersedes=r6["target_id"], recorded_at="2026-08-24T04:12:34Z",
            reason="SUBSTANTIVE_CONTENT_REVISION_READY",
        )
        r8_terminal = copy.deepcopy(r8_ready)
        r8_terminal.update({
            "sequence": 2, "state": "TERMINAL", "recorded_at": "2026-08-25T01:23:40.845Z",
            "reason_code": MODULE.R8_REASON,
        })
        self.index_records = [r6, r8_ready, r8_terminal]
        self.write_index()
        self.write_json(f"packages/{MODULE.R8_PACKAGE_ID}/content-package.json", {
            "package_id": MODULE.R8_PACKAGE_ID,
            "artifact_integrity": [],
            "old_hash": sha(b"old-r8-input-output"),
        })

        self.final_rel = f"runs/{self.package_id}/video/final.mp4"
        self.generated_rel = f"runs/{self.package_id}/generation/output/generated.mp4"
        self.last_frame_rel = f"runs/{self.package_id}/generation/output/last-frame.png"
        self.write_bytes(self.final_rel, b"genuinely-new-final-video")
        self.write_bytes(self.generated_rel, b"genuinely-new-seedance-source")
        self.write_bytes(self.last_frame_rel, b"genuinely-new-seedance-last-frame")
        self.content_qc_rel = f"review/{self.package_id}-content-qc.md"
        self.packaging_qc_rel = f"review/{self.package_id}-packaging-qc.md"
        self.write_bytes(self.content_qc_rel, f"# content QC {self.package_id}\nPASS\n".encode())
        self.write_bytes(self.packaging_qc_rel, f"# packaging QC {self.package_id}\nPASS\n".encode())

        governance_raw = (
            "permissions:\n"
            "  production:\n"
            "    external_paid_generation_enabled: false\n"
            "    require_explicit_paid_generation_approval: true\n"
            "    allow_automatic_paid_retry: false\n"
        ).encode()
        self.write_bytes(MODULE.GOVERNANCE_RELATIVE, governance_raw)
        project_root = next(
            parent for parent in SCRIPT.parents
            if (parent / MODULE.VIDEO_POLICY_RELATIVE).is_file()
        )
        policy_source = project_root / MODULE.VIDEO_POLICY_RELATIVE
        self.write_bytes(MODULE.VIDEO_POLICY_RELATIVE, policy_source.read_bytes())

        self.job_rel = f"runs/{self.package_id}/generation/job.json"
        self.prompt_rel = f"runs/{self.package_id}/generation/video-prompt.md"
        self.write_bytes(self.prompt_rel, (
            "图片1中的人物是大陈，音频1定义音色。能交付，才叫AI员工。0–3秒、3–8秒、8–12秒、12–15秒。\n\n"
            "【机器策略固定约束，不得改写】\n"
            "无模型字幕。\n"
            "无标题卡。\n"
            "画面中不得出现任何可读文字。\n"
            "字幕与封面由后期本地制作。\n"
        ).encode("utf-8"))
        self.locked_dialogue_rel = f"runs/{self.package_id}/generation/{MODULE.LOCKED_DIALOGUE_RELATIVE}"
        self.write_json(self.locked_dialogue_rel, {
            "schema_version": "locked-dialogue.v1",
            "job_id": self.package_id,
            "version": "V1",
            "lines": [{
                "line_id": "L1", "start_ms": 0, "end_ms": 3000,
                "expected_text": "能交付，才叫AI员工。",
            }],
        })
        self.rights_rel = f"runs/{self.package_id}/generation/rights-attestation.json"
        rights_text = (
            f"确认任务 {self.package_id} V1：我确认拥有大陈形象与声音用于商业生成、传输和公开发布的合法权利，"
            "并同意本任务使用声音样本；这只是权利证明，不是平台上传或发布授权，且不泛化。"
        )
        self.rights = {
            "schema_version": "ark-human-video-rights.v2",
            "task_id": self.package_id,
            "version": "V1",
            "character_name": "大陈",
            "confirmed_at": self.rights_at,
            "source": "dsh_host_current_turn_direct_human",
            "approval_channel": MODULE.ARK_RIGHTS_CHANNEL,
            "human_message_id_sha256": sha(b"rights-human-message"),
            "human_turn": 10,
            "authorization_text": rights_text,
            "authorization_sha256": sha(rights_text.encode()),
            "commercial_generation_and_publish_rights_confirmed": True,
            "voice_sample_use_confirmed": True,
            "do_not_generalize": True,
        }
        self.write_json(self.rights_rel, self.rights)
        self.docs_rel = f"runs/{self.package_id}/generation/official-doc-index.json"
        self.docs = {
            "schema_version": "ark-task-doc-snapshot.v1",
            "captured_at": self.approved_at,
            "source_skill_index_path": (
                f"{self.workspace.as_posix()}/{MODULE.ARK_DOC_INDEX_SUFFIX}"
            ),
            "source_skill_index_sha256": "6" * 64,
            "runtime_verification_required": True,
            "user_doc_ids": list(MODULE.ARK_USER_DOC_IDS),
            "verified_facts": {
                "model": MODULE.EXPECTED_MODEL,
                "duration_seconds": 15,
                "resolution": "720p",
                "ratio": "9:16",
                "price_cny_per_million_tokens": 46,
                "pricing_source_url": MODULE.ARK_PRICE_URL,
                "input_video_seconds": 0,
                "estimated_completion_tokens": 324000,
                "estimated_amount_cny": 14.904,
                "post_auto_retry_allowed": False,
                "portrait_binding": MODULE.ARK_PORTRAIT_BINDING,
                "create_omni_reference_task_type": "omitted",
            },
        }
        self.write_json(self.docs_rel, self.docs)
        self.status_rel = f"runs/{self.package_id}/generation/character-status.json"
        self.status = {
            "schema_version": "baishang-character-status.v1",
            "captured_at": self.rights_at,
            "catalog_revision": MODULE.CURRENT_CHARACTER_CATALOG_REVISION,
            "character_name": "大陈",
            "person_configured": True,
            "ark_human_voice_configured": True,
            "video_ready": True,
            "credential_configured": True,
        }
        self.write_json(self.status_rel, self.status)
        self.job = {
            "schema_version": "ark-human-video-job.v2",
            "job_id": self.package_id,
            "version": "V1",
            "topic": "fresh Seedance 2.0 delivery",
            "provider": "volcengine-ark",
            "docs_snapshot": {
                "index_path": "official-doc-index.json",
                "index_sha256": self.binding(self.docs_rel)["sha256"],
                "captured_at": self.approved_at, "runtime_verification_required": True,
            },
            "character_binding": {
                "character_name": "大陈", "status_path": "character-status.json",
                "status_sha256": self.binding(self.status_rel)["sha256"],
                "catalog_revision": MODULE.CURRENT_CHARACTER_CATALOG_REVISION,
                "required_capabilities": ["ark_person", "ark_video_voice"],
                "raw_asset_ids_in_job": False,
            },
            "policy_binding": {
                "path": MODULE.VIDEO_POLICY_RELATIVE,
                "sha256": MODULE.VIDEO_POLICY_SHA256,
                "schema_version": MODULE.VIDEO_POLICY_SCHEMA,
                "version": MODULE.VIDEO_POLICY_VERSION,
            },
            "locked_dialogue": {"path": MODULE.LOCKED_DIALOGUE_RELATIVE, "sha256": self.binding(self.locked_dialogue_rel)["sha256"]},
            "prompt": {"path": "video-prompt.md", "sha256": self.binding(self.prompt_rel)["sha256"]},
            "settings": {
                "model": MODULE.EXPECTED_MODEL, "duration_seconds": 15, "resolution": "720p",
                "ratio": "9:16", "fps_assumption": 24, "generate_audio": True,
                "return_last_frame": True, "output_format": "mp4", "watermark": False,
            },
            "rights_attestation": {
                "path": "rights-attestation.json", "sha256": self.binding(self.rights_rel)["sha256"],
                "status": "CONFIRMED",
            },
            "output_dir": "output",
            "cost": {
                "currency": "CNY",
                "unit_price_per_million_tokens": MODULE.SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS,
                "estimated_completion_tokens": 324000,
                "estimated_amount": 14.904,
                "max_amount": MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
                "actual_by_usage": True,
                "approval_required": True,
            },
            "approval": {"status": "PENDING", "approval_id": None},
            "retry": {
                "max_paid_submissions": 1, "automatic_post_retry": False,
                "poll_get_retry": True, "reuse_successful_task": True,
            },
        }
        self.write_json(self.job_rel, self.job)
        self.job_digest = MODULE._canonical_digest(self.job)
        approval_text = (
            f"确认任务 {self.package_id}（job digest {self.job_digest}）使用模型 {MODULE.EXPECTED_MODEL} "
            f"生成 15秒 720p/9:16 视频：本地一次性授权阈值 "
            f"{MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY}元，不是云端硬上限；仅一次 Create POST，"
            "禁止自动重试；SINGLE_USE；不授权任何平台上传或发布；并同意本任务形象与声音传输。"
        )
        self.approval_rel = f"approved/ark-paid-{self.package_id}.json"
        self.approval = {
            "schema_version": "ark-paid-approval.v1",
            "approval_id": f"ark-paid-{self.job_digest[:32]}",
            "job_id": self.package_id,
            "job_path": self.job_rel,
            "job_digest": self.job_digest,
            "character_name": "大陈",
            "character_catalog_revision": MODULE.CURRENT_CHARACTER_CATALOG_REVISION,
            "model": MODULE.EXPECTED_MODEL,
            "resolution": "720p",
            "ratio": "9:16",
            "duration_seconds": 15,
            "rights_sha256": self.binding(self.rights_rel)["sha256"],
            "docs_index_sha256": self.binding(self.docs_rel)["sha256"],
            "output_dir": f"runs/{self.package_id}/generation/output",
            "max_amount_cny": MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
            "decision": "APPROVED",
            "scope": "PAID_VIDEO_GENERATION_ONLY",
            "source": "user_explicit_confirmation",
            "authorization_text": approval_text,
            "approved_at": self.approved_at,
            "expires_at": self.iso(self.now + timedelta(minutes=54)),
            "price_verified_at": self.approved_at,
            "unit_price_per_million_tokens": MODULE.SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS,
            "pricing_source_url": MODULE.ARK_PRICE_URL,
            "consumption": "SINGLE_USE",
            "nonce": "ark-12345678-1234-1234-1234-123456789abc",
        }
        self.write_json(self.approval_rel, self.approval)
        self.claim_rel = f"runs/{self.package_id}/generation/output/ark-output-claim.json"
        self.claim = {
            "schema_version": "ark-output-claim.v1",
            "approval_id": self.approval["approval_id"],
            "job_id": self.package_id,
            "job_digest": self.job_digest,
            "output_dir": f"runs/{self.package_id}/generation/output",
            "claimed_at": self.claimed_at,
            "immutable": True,
        }
        self.write_json(self.claim_rel, self.claim)
        self.submission_rel = f"runs/{self.package_id}/generation/output/ark-submission-receipt.json"
        governance = MODULE._governance_evidence(self.workspace)
        self.submission = {
            "schema_version": "ark-submission-receipt.v1",
            "approval_id": self.approval["approval_id"],
            "approval_digest": self.binding(self.approval_rel)["sha256"],
            "job_id": self.package_id,
            "job_digest": self.job_digest,
            "provider": "volcengine-ark",
            "state": "SUBMITTED",
            "task_id": f"cgt-{self.package_id}",
            "http_status": 200,
            "outcome_code": "TASK_ACCEPTED",
            "submitted_at": self.submitted_at,
            "paid_post_attempts": 1,
            "automatic_post_retries": 0,
            "credential_resolution": "HOST_RUNTIME_ONLY",
            "model_access_verification": "CREATE_ACCEPTED",
            "local_authorization_threshold_cny": MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
            "cloud_hard_spend_cap_enforced": False,
            "governance_sha256": governance["sha256"],
            "governance_external_paid_generation_enabled": False,
            "authorization_basis": governance["authorization_basis"],
            "approval_channel": MODULE.ARK_APPROVAL_CHANNEL,
            "human_message_id_sha256": sha(b"paid-human-message"),
            "human_turn": 11,
            "human_authorized_at": self.approved_at,
            "human_authorization_sha256": sha(
                MODULE._locked_human_text(approval_text, "fixture approval").encode()
            ),
            "contains_credentials_or_asset_ids": False,
        }
        self.write_json(self.submission_rel, self.submission)
        self.completion_rel = f"runs/{self.package_id}/generation/output/ark-completion-receipt.json"
        completion_tokens = 324000
        self.completion = {
            "schema_version": "ark-generation-completion.v1",
            "approval_id": self.claim["approval_id"],
            "approval_digest": self.binding(self.approval_rel)["sha256"],
            "job_id": self.package_id,
            "job_digest": self.job_digest,
            "provider": "volcengine-ark",
            "task_id": f"cgt-{self.package_id}",
            "state": "SUCCEEDED",
            "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
            "locked_dialogue_sha256": self.binding(self.locked_dialogue_rel)["sha256"],
            "checked_at": self.completed_at,
            "usage": {"completion_tokens": completion_tokens, "total_tokens": completion_tokens},
            "actual_amount_cny": round(
                completion_tokens * MODULE.SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS / 1_000_000, 6
            ),
            "max_amount_cny": MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
            "video": {
                "path": self.generated_rel,
                "sha256": sha((self.workspace / self.generated_rel).read_bytes()),
                "size_bytes": (self.workspace / self.generated_rel).stat().st_size,
                "mime_type": "video/mp4",
            },
            "last_frame": {
                "path": self.last_frame_rel,
                "sha256": self.binding(self.last_frame_rel)["sha256"],
                "size_bytes": (self.workspace / self.last_frame_rel).stat().st_size,
                "mime_type": "image/png",
            },
            "qc": {
                "scope": "SOURCE_MECHANICAL_QC",
                "passed": True, "probe_passed": True, "complete_decode_passed": True,
                "last_frame_decode_passed": True,
                "audio_track_present": True,
                "video_streams": 1, "audio_streams": 1, "total_streams": 2,
                "stream_types": ["audio", "video"],
                "width": 720, "height": 1280,
                "duration_seconds": 15.0, "avg_frame_rate": "24/1", "errors": [],
            },
            "paid_post_attempts": 1,
            "automatic_post_retries": 0,
            "local_authorization_threshold_cny": MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
            "cloud_hard_spend_cap_enforced": False,
            "signed_urls_persisted": False,
            "contains_credentials_or_asset_ids": False,
        }
        self.write_json(self.completion_rel, self.completion)

        self.lineage_rel = f"packages/{self.package_id}/editing-lineage.json"
        self.lineage = {
            "schema_version": "video-editing-lineage.v1",
            "package_id": self.package_id,
            "task_id": self.package_id,
            "checked_at": self.lineage_at,
            "source_video": self.binding(self.generated_rel),
            "final_video": self.binding(self.final_rel),
            "method": "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1",
            "minimum_bidirectional_match_ratio": 0.55,
            "result": "PASS",
        }
        self.write_json(self.lineage_rel, self.lineage)
        self.decode_rel = f"packages/{self.package_id}/full-decode.json"
        self.decode = {
            "schema_version": "video-full-decode-report.v1",
            "package_id": self.package_id,
            "task_id": self.package_id,
            "checked_at": self.decode_at,
            "video_path": self.final_rel,
            "video_sha256": self.binding(self.final_rel)["sha256"],
            "exit_code": 0,
            "stderr": "",
            "result": "PASS",
        }
        self.write_json(self.decode_rel, self.decode)

        self.source_qc_rel = f"packages/{self.package_id}/source-qc.json"
        self.master_receipt_rel = f"packages/{self.package_id}/source-master-validation-receipt.json"
        self.evidence_bundle_rel = f"packages/{self.package_id}/source-master-evidence-bundle.json"
        self.write_json(self.evidence_bundle_rel, {"fixture": "bound-by-mocked-independent-replay"})
        self.write_json(self.source_qc_rel, {"fixture": "source-qc-bound-by-mocked-content-validator"})
        self.write_json(self.master_receipt_rel, {"fixture": "accepted-source-master-receipt"})

        self.content_rel = f"packages/{self.package_id}/content-package.json"
        self.content = {
            "schema_version": 3,
            "package_id": self.package_id,
            "status": "QC_PASSED",
            "platforms": list(MODULE.PLATFORMS),
            "assets": {"video": self.final_rel},
            "source_master_validation": {
                "source_qc": self.binding(self.source_qc_rel),
                "receipt": self.binding(self.master_receipt_rel),
                "source_video_sha256": self.binding(self.generated_rel)["sha256"],
            },
            "qc": {"status": "PASS", "report": self.content_qc_rel, "reference_run": MODULE.R8_PACKAGE_ID},
            "artifact_integrity": [
                {"role": "source_generated_video", **self.binding(self.generated_rel)},
                {"role": "final_video", **self.binding(self.final_rel)},
                {"role": "content_qc_report", **self.binding(self.content_qc_rel)},
                {"role": "packaging_qc_report", **self.binding(self.packaging_qc_rel)},
                {"role": "editing_lineage_report", **self.binding(self.lineage_rel)},
                {"role": "source_master_validation_receipt", **self.binding(self.master_receipt_rel)},
            ],
        }
        self.write_json(self.content_rel, self.content)

        self.manifest_rel = f"runs/{self.package_id}/package-manifest.json"
        report_from_manifest = f"../../review/{self.package_id}"
        self.manifest = {
            "schema_version": "tri-platform-package.v2",
            "package_id": self.package_id,
            "video": {"path": "video/final.mp4", "sha256": self.binding(self.final_rel)["sha256"]},
            "packaging_qc": {
                "status": "PASS",
                "report": {"path": f"{report_from_manifest}-packaging-qc.md", "sha256": self.binding(self.packaging_qc_rel)["sha256"]},
            },
            "content_gate": {
                "machine_content_qc": {
                    "status": "PASS",
                    "report": {"path": f"{report_from_manifest}-content-qc.md", "sha256": self.binding(self.content_qc_rel)["sha256"]},
                    "rejection": None,
                },
                "human_waiver": {"status": "NONE", "record": None, "scope": "NONE", "publish_authorized": False},
                "effective_local_state": "QC_PASSED",
                "publish_state": "READY",
            },
            "platforms": {platform: self.platform(account) for platform, account in accounts.items()},
        }
        self.write_json(self.manifest_rel, self.manifest)
        self.integrity_rel = f"packages/{self.package_id}/fresh-ready-integrity.json"
        self.rewrite_integrity()

    def write_index(self):
        path = self.workspace / MODULE.TARGET_INDEX
        path.write_text("".join(json.dumps(item, separators=(",", ":")) + "\n" for item in self.index_records), encoding="utf-8")

    def rewrite_completion(self):
        self.write_json(self.completion_rel, self.completion)
        self.rewrite_integrity()

    def rewrite_content(self):
        self.write_json(self.content_rel, self.content)
        self.rewrite_integrity()

    def rewrite_manifest(self):
        self.write_json(self.manifest_rel, self.manifest)
        self.rewrite_integrity()

    def rewrite_lineage(self):
        self.write_json(self.lineage_rel, self.lineage)
        for item in self.content["artifact_integrity"]:
            if item["role"] == "editing_lineage_report":
                item.update(self.binding(self.lineage_rel))
        self.write_json(self.content_rel, self.content)
        self.rewrite_integrity()

    def rewrite_integrity(self):
        self.integrity = {
            "schema_version": "fresh-publish-target-integrity.v2",
            "target_id": self.target_id,
            "package_id": self.package_id,
            "task_id": self.package_id,
            "source_run_id": "20260818-dachen-15s-v1-r6",
            "supersedes_target_id": MODULE.R8_TARGET_ID,
            "checked_at": self.checked_at,
            "publish_manifest": {"path": self.manifest_rel, "canonical_digest": MODULE._canonical_digest(self.manifest)},
            "content_manifest": {"path": self.content_rel, "sha256": sha((self.workspace / self.content_rel).read_bytes())},
            "content_qc_report": self.binding(self.content_qc_rel),
            "packaging_qc_report": self.binding(self.packaging_qc_rel),
            "generation_job": {"path": self.job_rel, "canonical_digest": self.job_digest},
            "generation_submission": self.binding(self.submission_rel),
            "generation_paid_approval": self.binding(self.approval_rel),
            "generation_rights_attestation": self.binding(self.rights_rel),
            "generation_completion": {
                "path": self.completion_rel,
                "sha256": sha((self.workspace / self.completion_rel).read_bytes()),
                "task_id": self.completion["task_id"],
                "generated_video_sha256": self.completion["video"]["sha256"],
            },
            "generation_output_claim": self.binding(self.claim_rel),
            "final_video": self.binding(self.final_rel),
            "editing_lineage_report": self.binding(self.lineage_rel),
            "full_decode_report": self.binding(self.decode_rel),
            "source_master_validation": {
                "source_qc": self.binding(self.source_qc_rel),
                "receipt": self.binding(self.master_receipt_rel),
                "source_video_sha256": self.binding(self.generated_rel)["sha256"],
                "policy_sha256": MODULE.VIDEO_POLICY_SHA256,
                "evidence_bundle_sha256": self.binding(self.evidence_bundle_rel)["sha256"],
            },
            "checks": {key: "PASS" for key in MODULE.CHECK_KEYS},
            "result": "PASS",
        }
        self.write_json(self.integrity_rel, self.integrity)

    def validate(self):
        return MODULE.validate_candidate(
            self.workspace,
            manifest_path=self.manifest_rel,
            content_manifest_path=self.content_rel,
            integrity_path=self.integrity_rel,
            publish_ledger_path=self.publish_ledger,
            generation_ledger_path=self.generation_ledger,
            rights_authority_ledger_path=self.rights_authority_ledger,
            recorded_at=self.recorded_at,
        )

    def validate_at(self, current: datetime):
        class FrozenDateTime:
            @staticmethod
            def fromisoformat(value: str) -> datetime:
                return datetime.fromisoformat(value)

            @staticmethod
            def now(tz=None) -> datetime:
                if tz is None:
                    return current.replace(tzinfo=None)
                return current.astimezone(tz)

        with mock.patch.object(MODULE, "datetime", FrozenDateTime):
            return self.validate()

    def write_unused_shared_rights_approval(self) -> tuple[str, dict[str, object]]:
        relative = f"approved/ark-paid-{self.package_id}-r1.json"
        approval = copy.deepcopy(self.approval)
        approval["approval_id"] = "ark-paid-unused-r1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval["nonce"] = "ark-unused-r1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        self.write_json(relative, approval)
        return relative, approval

    def write_historical_shared_rights_approval(
        self,
        output_dir: str,
        job_id: str,
        *,
        legacy: bool = False,
        profile=None,
        shared_rights: bool = False,
    ) -> tuple[str, dict[str, object]]:
        profile = profile or (
            "A2_J1_LEGACY_15S" if legacy else "A4_J3_CURRENT"
        )
        legacy_profile = profile in {"A1_J1_LEGACY_20S", "A2_J1_LEGACY_15S"}
        if legacy != legacy_profile:
            raise AssertionError("fixture legacy flag/profile mismatch")
        if shared_rights and (legacy_profile or job_id != self.package_id):
            raise AssertionError("shared current rights require the candidate job id")

        output_path = Path(output_dir)
        job_parent = output_path.parent.as_posix()
        duration_seconds = 20 if profile == "A1_J1_LEGACY_20S" else 15
        model = (
            "doubao-seedance-2-5-260628" if legacy_profile else MODULE.EXPECTED_MODEL
        )
        unit_price = 70 if legacy_profile else 46
        completion_tokens = 432000 if duration_seconds == 20 else 324000
        estimated_amount = round(completion_tokens * unit_price / 1_000_000, 6)
        max_amount = 35 if profile == "A1_J1_LEGACY_20S" else 25 if legacy_profile else 16
        captured_at = self.rights_at if legacy_profile else self.approved_at
        settings = {
            "model": model,
            "resolution": "720p",
            "ratio": "9:16",
            "duration_seconds": duration_seconds,
            "fps_assumption": 24,
            "generate_audio": True,
            "return_last_frame": True,
            "output_format": "mp4",
            "watermark": False,
        }
        if legacy_profile:
            settings["omni_reference_task_type"] = "auto"
        cost = {
            "currency": "CNY",
            "unit_price_per_million_tokens": unit_price,
            "estimated_completion_tokens": completion_tokens,
            "estimated_amount": estimated_amount,
            "max_amount": max_amount,
            "actual_by_usage": True,
            "approval_required": True,
        }

        docs_relative = f"{job_parent}/official-doc-index.json"
        verified_facts = {
            "model": model,
            "duration_seconds": duration_seconds,
            "resolution": "720p",
            "ratio": "9:16",
            "price_cny_per_million_tokens": unit_price,
            "estimated_completion_tokens": completion_tokens,
            "estimated_amount_cny": estimated_amount,
            "post_auto_retry_allowed": False,
            "portrait_binding": MODULE.ARK_PORTRAIT_BINDING,
        }
        if not legacy_profile:
            verified_facts.update({
                "pricing_source_url": MODULE.ARK_PRICE_URL,
                "input_video_seconds": 0,
                "create_omni_reference_task_type": "omitted",
            })
        docs = {
            "schema_version": "ark-task-doc-snapshot.v1",
            "captured_at": captured_at,
            "source_skill_index_path": (
                f"{self.workspace.as_posix()}/{MODULE.ARK_DOC_INDEX_SUFFIX}"
            ),
            "source_skill_index_sha256": "6" * 64,
            "runtime_verification_required": True,
            "user_doc_ids": list(MODULE.ARK_USER_DOC_IDS),
            "verified_facts": verified_facts,
        }
        self.write_json(docs_relative, docs)
        docs_sha = self.binding(docs_relative)["sha256"]
        status_relative = f"{job_parent}/character-status.json"
        catalog_revision = (
            MODULE.CURRENT_CHARACTER_CATALOG_REVISION
            if profile == "A4_J3_CURRENT"
            else MODULE.LEGACY_CHARACTER_CATALOG_REVISION
        )
        status = {
            "schema_version": "baishang-character-status.v1",
            "captured_at": self.rights_at,
            "catalog_revision": catalog_revision,
            "character_name": "大陈",
            "person_configured": True,
            "ark_human_voice_configured": True,
            "video_ready": True,
            "credential_configured": True,
        }
        self.write_json(status_relative, status)
        status_sha = self.binding(status_relative)["sha256"]
        prompt_relative = f"{job_parent}/video-prompt.md"
        self.write_bytes(prompt_relative, b"historical governed fixture prompt\n")
        prompt_sha = self.binding(prompt_relative)["sha256"]
        rights_relative = f"{job_parent}/rights-attestation.json"

        historical_job = {
            "schema_version": (
                "ark-human-video-job.v2"
                if profile == "A4_J3_CURRENT"
                else "ark-human-video-job.v1"
            ),
            "job_id": job_id,
            "version": "V1",
            "topic": "historical governed fixture",
            "provider": "volcengine-ark",
            "docs_snapshot": {
                "index_path": "official-doc-index.json",
                "index_sha256": docs_sha,
                "captured_at": docs["captured_at"],
                "runtime_verification_required": True,
            },
            "character_binding": {
                "character_name": "大陈",
                "status_path": "character-status.json",
                "status_sha256": status_sha,
                "catalog_revision": catalog_revision,
                "required_capabilities": ["ark_person", "ark_video_voice"],
                "raw_asset_ids_in_job": False,
            },
            "prompt": {"path": "video-prompt.md", "sha256": prompt_sha},
            "settings": settings,
            "output_dir": output_path.name,
            "cost": cost,
            "approval": {"status": "PENDING", "approval_id": None},
            "retry": {
                "max_paid_submissions": 1,
                "automatic_post_retry": False,
                "poll_get_retry": True,
                "reuse_successful_task": True,
            },
        }
        if legacy_profile:
            rights_text = MODULE._expected_legacy_rights_authorization_text(
                job_id, historical_job["topic"], duration_seconds, "大陈"
            )
            rights = {
                "schema_version": "ark-human-video-rights.v1",
                "task_id": job_id,
                "character_name": "大陈",
                "confirmed_at": self.rights_at,
                "source": "user_explicit_confirmation",
                "authorization_text": rights_text,
                "commercial_generation_and_publish_rights_confirmed": True,
                "voice_sample_use_confirmed": True,
                "do_not_generalize": True,
            }
        else:
            if profile == "A4_J3_CURRENT":
                locked_relative = f"{job_parent}/{MODULE.LOCKED_DIALOGUE_RELATIVE}"
                locked_value = {
                    "schema_version": "locked-dialogue.v1",
                    "job_id": job_id,
                    "version": "V1",
                    "lines": [{
                        "line_id": "L1",
                        "start_ms": 0,
                        "end_ms": 3000,
                        "expected_text": "能交付，才叫AI员工。",
                    }],
                }
                self.write_json(locked_relative, locked_value)
                historical_job["policy_binding"] = {
                    "path": MODULE.VIDEO_POLICY_RELATIVE,
                    "sha256": MODULE.VIDEO_POLICY_SHA256,
                    "schema_version": MODULE.VIDEO_POLICY_SCHEMA,
                    "version": MODULE.VIDEO_POLICY_VERSION,
                }
                historical_job["locked_dialogue"] = {
                    "path": MODULE.LOCKED_DIALOGUE_RELATIVE,
                    "sha256": self.binding(locked_relative)["sha256"],
                }
            if shared_rights:
                rights_path = self.workspace / self.rights_rel
                rights_reference_path = os.path.relpath(
                    rights_path, self.workspace / job_parent
                ).replace(os.sep, "/")
                rights_sha = sha(rights_path.read_bytes())
            else:
                rights = copy.deepcopy(self.rights)
                rights_text = MODULE._expected_rights_authorization_text(
                    job_id, "V1", "大陈"
                )
                rights.update({
                    "task_id": job_id,
                    "human_message_id_sha256": sha(
                        f"historical-rights-{job_id}".encode("utf-8")
                    ),
                    "authorization_text": rights_text,
                    "authorization_sha256": sha(rights_text.encode("utf-8")),
                })
                self.write_json(rights_relative, rights)
                rights_reference_path = "rights-attestation.json"
                rights_sha = self.binding(rights_relative)["sha256"]
        if legacy_profile:
            self.write_json(rights_relative, rights)
            rights_reference_path = "rights-attestation.json"
            rights_sha = self.binding(rights_relative)["sha256"]
        historical_job["rights_attestation"] = {
            "path": rights_reference_path,
            "sha256": rights_sha,
            "status": "CONFIRMED",
        }
        job_relative = f"{job_parent}/{job_id}-job.json"
        self.write_json(job_relative, historical_job)
        job_digest = MODULE._canonical_digest(historical_job)
        approval = {
            "schema_version": "ark-paid-approval.v1",
            "approval_id": (
                f"{job_id}-paid"
                if profile == "A1_J1_LEGACY_20S"
                else f"{job_id}-paid-r2"
                if profile == "A2_J1_LEGACY_15S"
                else f"ark-paid-{job_digest[:32]}"
            ),
            "job_id": job_id,
            "job_path": job_relative,
            "job_digest": job_digest,
            "character_name": "大陈",
            "character_catalog_revision": catalog_revision,
            "model": model,
            "resolution": "720p",
            "ratio": "9:16",
            "duration_seconds": duration_seconds,
            "rights_sha256": rights_sha,
            "docs_index_sha256": docs_sha,
            "output_dir": output_dir,
            "max_amount_cny": max_amount,
            "decision": "APPROVED",
            "scope": "PAID_VIDEO_GENERATION_ONLY",
            "source": "user_explicit_confirmation",
            "authorization_text": "",
            "approved_at": self.approved_at,
            "expires_at": self.iso(
                self.now - timedelta(minutes=6)
                + timedelta(hours=24 if legacy_profile else 1)
            ),
            "price_verified_at": captured_at if legacy_profile else self.approved_at,
            "unit_price_per_million_tokens": unit_price,
            "pricing_source_url": (
                MODULE.LEGACY_ARK_PRICE_URL if legacy_profile else MODULE.ARK_PRICE_URL
            ),
            "consumption": "SINGLE_USE",
            "nonce": "ark-historical-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }
        if legacy_profile:
            approval["authorization_text"] = MODULE._expected_legacy_paid_authorization_text(
                profile, job_id, job_digest
            )
        else:
            approval["authorization_text"] = MODULE._expected_paid_authorization_text(
                job_id, job_digest
            )
        relative = f"approved/ark-paid-{self.package_id}-r1.json"
        self.write_json(relative, approval)
        return relative, approval

    def write_historical_consumed_pair(
        self,
        output_dir: str,
        job_id: str,
        profile: str,
        *,
        submission_legacy: bool,
        completion_legacy: bool,
    ):
        legacy_profile = profile in {"A1_J1_LEGACY_20S", "A2_J1_LEGACY_15S"}
        approval_rel, approval = self.write_historical_shared_rights_approval(
            output_dir,
            job_id,
            legacy=legacy_profile,
            profile=profile,
        )
        approval_digest = self.binding(approval_rel)["sha256"]
        task_id = f"cgt-{job_id}"
        submission = self.historical_submission(
            approval["approval_id"],
            approval_digest,
            legacy=submission_legacy,
            job_id=job_id,
            job_digest=approval["job_digest"],
            task_id=task_id,
        )
        submission["local_authorization_threshold_cny"] = approval["max_amount_cny"]
        if not submission_legacy:
            submission["human_message_id_sha256"] = sha(
                f"historical-paid-{job_id}".encode("utf-8")
            )
            submission["human_authorization_sha256"] = sha(
                approval["authorization_text"].encode("utf-8")
            )

        completion = self.historical_completion(
            approval["approval_id"],
            approval_digest,
            legacy=completion_legacy,
            job_id=job_id,
            job_digest=approval["job_digest"],
            task_id=task_id,
        )
        completion_tokens = 432900 if profile == "A1_J1_LEGACY_20S" else 324900
        unit_price = 70 if legacy_profile else 46
        completion["usage"] = {
            "completion_tokens": completion_tokens,
            "total_tokens": completion_tokens,
        }
        completion["actual_amount_cny"] = round(
            completion_tokens * unit_price / 1_000_000, 6
        )
        completion["max_amount_cny"] = approval["max_amount_cny"]
        completion["local_authorization_threshold_cny"] = approval["max_amount_cny"]
        completion["qc"]["duration_seconds"] = (
            20.064 if profile == "A1_J1_LEGACY_20S" else 15.072
        )
        video = self.write_bytes(f"{output_dir}/generated.mp4", f"{job_id}-video".encode())
        last_frame = self.write_bytes(
            f"{output_dir}/last-frame.png", f"{job_id}-last-frame".encode()
        )
        completion["video"] = {
            "path": f"{output_dir}/generated.mp4",
            "sha256": sha(video.read_bytes()),
            "size_bytes": video.stat().st_size,
            "mime_type": "video/mp4",
        }
        completion["last_frame"] = {
            "path": f"{output_dir}/last-frame.png",
            "sha256": sha(last_frame.read_bytes()),
            "size_bytes": last_frame.stat().st_size,
            "mime_type": "image/png",
        }
        if not completion_legacy:
            job = json.loads((self.workspace / approval["job_path"]).read_text())
            completion["locked_dialogue_sha256"] = (
                job["locked_dialogue"]["sha256"]
                if "locked_dialogue" in job
                else "f" * 64
            )
        submission_path = self.write_json(
            f"{output_dir}/ark-submission-receipt.json", submission
        )
        completion_path = self.write_json(
            f"{output_dir}/ark-completion-receipt.json", completion
        )
        return {
            "approval_rel": approval_rel,
            "approval": approval,
            "submission": submission,
            "completion": completion,
            "submission_path": submission_path,
            "completion_path": completion_path,
        }

    def historical_submission(
        self,
        approval_id: str,
        approval_digest: str,
        *,
        legacy: bool = False,
        job_id: str = "historical-r1",
        job_digest: str = "1" * 64,
        task_id: str = "cgt-historical-r1",
    ) -> dict[str, object]:
        receipt = copy.deepcopy(self.submission)
        receipt.update({
            "approval_id": approval_id,
            "approval_digest": approval_digest,
            "job_id": job_id,
            "job_digest": job_digest,
            "task_id": task_id,
        })
        if legacy:
            for key in MODULE.SUBMISSION_KEYS - MODULE.LEGACY_SUBMISSION_KEYS:
                receipt.pop(key)
        return receipt

    def historical_completion(
        self,
        approval_id: str,
        approval_digest: str,
        *,
        legacy: bool = False,
        job_id: str = "historical-r1",
        job_digest: str = "2" * 64,
        task_id: str = "cgt-historical-r1",
    ) -> dict[str, object]:
        receipt = copy.deepcopy(self.completion)
        receipt.update({
            "approval_id": approval_id,
            "approval_digest": approval_digest,
            "job_id": job_id,
            "job_digest": job_digest,
            "task_id": task_id,
        })
        receipt["video"].update({
            "path": "archive/historical/generated.mp4",
            "sha256": "3" * 64,
            "size_bytes": 123,
        })
        if legacy:
            receipt.pop("locked_dialogue_sha256")
            receipt["outcome_code"] = "GENERATED_QC_PASSED"
            for key in MODULE.CURRENT_COMPLETION_QC_KEYS - MODULE.LEGACY_COMPLETION_QC_KEYS:
                receipt["qc"].pop(key)
        return receipt

    def retime_completion_and_replay(
        self,
        *,
        completion: datetime,
        lineage: datetime,
        decode: datetime,
        checked: datetime,
        recorded: datetime,
    ) -> None:
        self.completed_at = self.iso(completion)
        self.lineage_at = self.iso(lineage)
        self.decode_at = self.iso(decode)
        self.checked_at = self.iso(checked)
        self.recorded_at = self.iso(recorded)
        self.completion["checked_at"] = self.completed_at
        self.lineage["checked_at"] = self.lineage_at
        self.decode["checked_at"] = self.decode_at
        self.write_json(self.completion_rel, self.completion)
        self.write_json(self.lineage_rel, self.lineage)
        for item in self.content["artifact_integrity"]:
            if item["role"] == "editing_lineage_report":
                item.update(self.binding(self.lineage_rel))
        self.write_json(self.content_rel, self.content)
        self.write_json(self.decode_rel, self.decode)
        self.rewrite_integrity()
        MODULE._inspect_ledgers.return_value = {
            "schema_version": "fresh-publish-ledger-inspection.v1",
            "valid": True,
            "ledger_writes": 0,
            "generation": {"created_at": self.claimed_at, "updated_at": self.completed_at},
        }

    def install_existing_ready(self, mutate=None):
        preview = self.validate()
        record = copy.deepcopy(preview["record"])
        if mutate is not None:
            mutate(record)
        self.index_records.append(record)
        self.write_index()
        return preview, record

    def verify_existing_ready(self):
        return MODULE.validate_candidate(
            self.workspace,
            manifest_path=self.manifest_rel,
            content_manifest_path=self.content_rel,
            integrity_path=self.integrity_rel,
            publish_ledger_path=self.publish_ledger,
            generation_ledger_path=self.generation_ledger,
            rights_authority_ledger_path=self.rights_authority_ledger,
            recorded_at=self.recorded_at,
            verify_existing_ready=True,
            expected_target_id=self.target_id,
        )

    def synth_media(
        self,
        name: str,
        frequencies: list[int],
        *,
        embedded_subtitle: bool = False,
    ) -> Path:
        output = self.workspace / "media-fixtures" / name
        output.parent.mkdir(parents=True, exist_ok=True)
        command = [
            str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
            "-f", "lavfi", "-i", "color=c=black:s=720x1280:r=1:d=15",
        ]
        for frequency in frequencies:
            command.extend([
                "-f", "lavfi", "-i",
                f"sine=frequency={frequency}:sample_rate=16000:duration=15",
            ])
        subtitle_index = None
        if embedded_subtitle:
            subtitle = output.with_suffix(".srt")
            subtitle.write_text(
                "1\n00:00:00,000 --> 00:00:02,000\nFORBIDDEN EMBEDDED TEXT\n",
                encoding="utf-8",
            )
            subtitle_index = len(frequencies) + 1
            command.extend(["-f", "srt", "-i", str(subtitle)])
        command.extend(["-map", "0:v:0"])
        for index in range(len(frequencies)):
            command.extend(["-map", f"{index + 1}:a:0"])
        if subtitle_index is not None:
            command.extend(["-map", f"{subtitle_index}:s:0"])
        command.extend([
            "-t", "15", "-c:v", "mpeg4", "-q:v", "10", "-c:a", "aac",
        ])
        if embedded_subtitle:
            command.extend(["-c:s", "mov_text"])
        command.extend(["-y", str(output)])
        result = subprocess.run(command, capture_output=True, check=False, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        return output

    def synth_completion_media(self) -> tuple[Path, Path, Path]:
        directory = self.workspace / "completion-media-fixtures"
        directory.mkdir(parents=True, exist_ok=True)
        video = directory / "actual-completion.mp4"
        valid_last_frame = directory / "actual-last-frame.jpg"
        wrong_last_frame = directory / "wrong-last-frame.jpg"
        commands = (
            [
                str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "color=c=black:s=720x1280:r=24:d=15",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=15",
                "-map", "0:v:0", "-map", "1:a:0", "-t", "15",
                "-c:v", "mpeg4", "-q:v", "20", "-pix_fmt", "yuv420p", "-c:a", "aac",
                "-y", str(video),
            ],
            [
                str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "color=c=black:s=720x1280",
                "-frames:v", "1", "-q:v", "2", "-y", str(valid_last_frame),
            ],
            [
                str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "smptebars=s=720x1280:r=1",
                "-frames:v", "1", "-q:v", "2", "-y", str(wrong_last_frame),
            ],
        )
        for command in commands:
            result = subprocess.run(command, capture_output=True, check=False, timeout=120)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        return video, valid_last_frame, wrong_last_frame

    def synth_hostile_completion_video(self, name: str, *, one_frame: bool) -> Path:
        directory = self.workspace / "completion-media-fixtures"
        directory.mkdir(parents=True, exist_ok=True)
        output = directory / name
        video_source = (
            "color=c=black:s=720x1280:r=1:d=0.01"
            if one_frame
            else "color=c=black:s=720x1280:r=24:d=15"
        )
        audio_duration = "15" if one_frame else "0.01"
        command = [
            str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
            "-f", "lavfi", "-i", video_source,
            "-f", "lavfi", "-i",
            f"sine=frequency=440:sample_rate=16000:duration={audio_duration}",
            "-map", "0:v:0", "-map", "1:a:0", "-c:v", "mpeg4", "-q:v", "20",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", str(output),
        ]
        result = subprocess.run(command, capture_output=True, check=False, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        return output

    def real_completion_probe(self, video: Path, image: Path) -> dict[str, object]:
        return REAL_COMPLETION_MEDIA_PROBE(
            video,
            image,
            "image/jpeg",
            video_sha256=sha(video.read_bytes()),
            video_size_bytes=video.stat().st_size,
            last_frame_sha256=sha(image.read_bytes()),
            last_frame_size_bytes=image.stat().st_size,
        )


class ValidateFreshPublishTargetTest(FreshTargetFixture):
    def test_real_completion_media_probe_binds_magic_decode_and_final_frame(self):
        video, valid_last_frame, wrong_last_frame = self.synth_completion_media()
        snapshot_directory = Path(MODULE._minimal_subprocess_env()["TMPDIR"])
        snapshots_before = set(snapshot_directory.glob(".dsh-completion-media-*.snapshot"))

        def probe(image: Path):
            return REAL_COMPLETION_MEDIA_PROBE(
                video,
                image,
                "image/jpeg",
                video_sha256=sha(video.read_bytes()),
                video_size_bytes=video.stat().st_size,
                last_frame_sha256=sha(image.read_bytes()),
                last_frame_size_bytes=image.stat().st_size,
            )

        actual = probe(valid_last_frame)

        self.assertEqual(actual["duration_seconds"], MODULE.Decimal("15.000000"))
        self.assertEqual(actual["width"], 720)
        self.assertEqual(actual["height"], 1280)
        self.assertEqual(actual["avg_frame_rate"], "24/1")
        self.assertEqual(actual["stream_types"], ["audio", "video"])
        with self.assertRaisesRegex(MODULE.FreshTargetError, "final decoded frame"):
            probe(wrong_last_frame)
        bogus = self.write_bytes("completion-media-fixtures/bogus.jpg", b"not-a-jpeg")
        with self.assertRaisesRegex(MODULE.FreshTargetError, "JPEG magic"):
            probe(bogus)
        self.assertEqual(
            set(snapshot_directory.glob(".dsh-completion-media-*.snapshot")),
            snapshots_before,
        )

    def test_real_completion_media_rejects_uniform_dhash_collision_by_color_relation(self):
        video, valid_last_frame, _ = self.synth_completion_media()
        white_last_frame = self.workspace / "completion-media-fixtures/white-last-frame.jpg"
        generated = subprocess.run(
            [
                str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "color=c=white:s=720x1280",
                "-frames:v", "1", "-q:v", "2", "-y", str(white_last_frame),
            ],
            capture_output=True,
            check=False,
            timeout=120,
        )
        self.assertEqual(
            generated.returncode, 0, generated.stderr.decode(errors="replace")
        )
        self.assertEqual(
            MODULE._frame_dhash(bytes(72), "black uniform"),
            MODULE._frame_dhash(bytes([255]) * 72, "white uniform"),
        )
        with self.assertRaisesRegex(
            MODULE.FreshTargetError, "color-block relation|RGB/Y/Cb/Cr pixel relation"
        ):
            self.real_completion_probe(video, white_last_frame)

    def test_real_completion_media_rejects_one_frame_and_short_audio(self):
        _, valid_last_frame, _ = self.synth_completion_media()
        one_frame = self.synth_hostile_completion_video("one-frame-15s-audio.mp4", one_frame=True)
        short_audio = self.synth_hostile_completion_video("video-15s-short-audio.mp4", one_frame=False)

        with self.assertRaisesRegex(MODULE.FreshTargetError, "media envelope"):
            self.real_completion_probe(one_frame, valid_last_frame)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "audio stream"):
            self.real_completion_probe(short_audio, valid_last_frame)

    def test_real_completion_media_rejects_concatenated_jpeg(self):
        video, valid_last_frame, _ = self.synth_completion_media()
        concatenated = self.write_bytes(
            "completion-media-fixtures/concatenated.jpg",
            valid_last_frame.read_bytes() + valid_last_frame.read_bytes(),
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "one complete image"):
            self.real_completion_probe(video, concatenated)

    def test_completion_media_snapshot_prevents_path_swap_decoder_confusion(self):
        video, valid_last_frame, _ = self.synth_completion_media()
        attacker = self.workspace / "completion-media-fixtures/attacker-bars.mp4"
        command = [
            str(MODULE.FFMPEG_PATH), "-nostdin", "-v", "error",
            "-f", "lavfi", "-i", "smptebars=s=720x1280:r=24:d=15",
            "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=16000:duration=15",
            "-map", "0:v:0", "-map", "1:a:0", "-t", "15", "-c:v", "mpeg4",
            "-q:v", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", str(attacker),
        ]
        generated = subprocess.run(command, capture_output=True, check=False, timeout=120)
        self.assertEqual(generated.returncode, 0, generated.stderr.decode(errors="replace"))
        original_sha = sha(video.read_bytes())
        attacker_sha = sha(attacker.read_bytes())
        parked = video.with_name("parked-declared-video.mp4")
        decoded_snapshot: list[dict[str, object]] = []

        def swap_path_during_decoder(video_fd, image_fd, mime_type, **kwargs):
            os.replace(video, parked)
            os.replace(attacker, video)
            try:
                result = REAL_COMPLETION_MEDIA_PROBE_FROM_FDS(
                    video_fd, image_fd, mime_type, **kwargs
                )
                decoded_snapshot.append(result)
                return result
            finally:
                os.replace(video, attacker)
                os.replace(parked, video)

        with mock.patch.object(
            MODULE, "_completion_media_probe_from_fds", side_effect=swap_path_during_decoder
        ):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "descriptor changed"):
                self.real_completion_probe(video, valid_last_frame)

        self.assertEqual(decoded_snapshot[0]["last_frame_dhash"], "0000000000000000")
        self.assertEqual(sha(video.read_bytes()), original_sha)
        self.assertEqual(sha(attacker.read_bytes()), attacker_sha)

    def test_media_fd_commands_restart_from_offset_zero(self):
        source = self.synth_media("shared-offset.mp4", [440])
        fd = os.open(source, os.O_RDONLY)
        try:
            command = [
                str(MODULE.FFPROBE_PATH), "-v", "error",
                "-protocol_whitelist", "file,pipe",
                "-show_entries", "format=duration", "-of", "json",
                MODULE.MEDIA_FD_PLACEHOLDER,
            ]
            deadline = time.monotonic() + 60
            with MODULE._tool_guardian_scope(deadline):
                outputs = [
                    MODULE._bounded_media_fd_command(
                        command,
                        fd,
                        timeout=10,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        stdout_limit=4096,
                    ).stdout
                    for _ in range(2)
                ]
        finally:
            os.close(fd)
        self.assertEqual(outputs[0], outputs[1])
        self.assertIn(b'"duration"', outputs[0])

    def test_decoder_json_and_fraction_parsing_are_strict(self):
        self.assertEqual(
            MODULE._strict_decoder_json('{"frames":[]}', "decoder", {"frames"}),
            {"frames": []},
        )
        for hostile in (
            '{"frames":[],"frames":[]}',
            '{"frames":[{"pts":NaN}]}',
            '{"frames":[{"pts":Infinity}]}',
            '{"frames":[{"pts":-Infinity}]}',
            '{"frames":[],"unknown":true}',
        ):
            with self.subTest(hostile=hostile):
                with self.assertRaises(MODULE.FreshTargetError):
                    MODULE._strict_decoder_json(hostile, "decoder", {"frames"})
        self.assertEqual(MODULE._decoder_fraction("48/2", "fps"), MODULE.Fraction(24, 1))
        self.assertNotEqual(
            MODULE._decoder_fraction("24000/1001", "fps"), MODULE.Fraction(24, 1)
        )

    def test_completion_media_deadline_clamps_single_and_refuses_exhausted_flow(self):
        with mock.patch.object(MODULE.time, "monotonic", return_value=100.0):
            self.assertEqual(MODULE._clamped_completion_media_deadline(None), 400.0)
            self.assertEqual(MODULE._clamped_completion_media_deadline(1000.0), 400.0)
            self.assertEqual(MODULE._clamped_completion_media_deadline(350.0), 350.0)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "wall-time"):
            REAL_COMPLETION_MEDIA_PROBE(
                self.workspace / "never-open-video.mp4",
                self.workspace / "never-open-image.jpg",
                "image/jpeg",
                video_sha256="0" * 64,
                video_size_bytes=1,
                last_frame_sha256="1" * 64,
                last_frame_size_bytes=1,
                deadline=time.monotonic() - 1,
            )

    def test_completion_asset_discovery_defers_hash_to_bounded_anchored_probe(self):
        with mock.patch.object(
            MODULE, "_sha256_file", side_effect=AssertionError("unbounded pathname hash")
        ):
            video_path, video_sha = MODULE._completion_video_asset(
                self.workspace, self.completion["video"], "completion.video"
            )
            image_path, image_sha = MODULE._completion_image_asset(
                self.workspace, self.completion["last_frame"], "completion.last_frame"
            )
        self.assertEqual(video_path, self.workspace / self.generated_rel)
        self.assertEqual(video_sha, self.completion["video"]["sha256"])
        self.assertEqual(image_path, self.workspace / self.last_frame_rel)
        self.assertEqual(image_sha, self.completion["last_frame"]["sha256"])

    def test_source_generated_artifact_hash_is_deferred_to_bounded_completion_probe(self):
        generated = self.workspace / self.generated_rel

        def hash_except_completion_source(path: Path) -> str:
            if Path(path) == generated:
                raise AssertionError("completion source used an unbounded pathname hash")
            return REAL_SHA256_FILE(Path(path))

        with mock.patch.object(MODULE, "_sha256_file", side_effect=hash_except_completion_source):
            result = self.validate()
        self.assertEqual(result["status"], "VALIDATED_PREVIEW")

    @unittest.skipUnless(hasattr(os, "fork"), "requires POSIX fork/SIGKILL")
    def test_private_snapshot_is_unlinked_before_copy_and_survives_sigkill_without_residue(self):
        source = self.write_bytes(
            "completion-media-fixtures/snapshot-kill-source.bin", b"source-bytes" * 1024
        )
        deadline = time.monotonic() + 30
        source_fd, source_snapshot = MODULE._open_completion_media_fd(
            source, "snapshot kill source", MODULE.MAX_COMPLETION_IMAGE_BYTES, deadline
        )
        snapshot_directory = Path(MODULE._minimal_subprocess_env()["TMPDIR"])
        before = set(snapshot_directory.glob(".dsh-completion-media-*.snapshot"))
        marker = self.workspace / "completion-media-fixtures/copy-started.marker"
        child = os.fork()
        if child == 0:
            def blocked_copy(*_args, **_kwargs):
                marker.write_text("copy-started", encoding="utf-8")
                time.sleep(30)
                raise AssertionError("unreachable")

            MODULE._bounded_media_copy_fd = blocked_copy
            try:
                MODULE._private_media_snapshot_fd(
                    source_fd,
                    source_snapshot,
                    source_snapshot["sha256"],
                    source_snapshot["size"],
                    "snapshot kill source",
                    time.monotonic() + 30,
                )
            finally:
                os._exit(3)
        try:
            marker_deadline = time.monotonic() + 5
            while not marker.is_file() and time.monotonic() < marker_deadline:
                time.sleep(0.01)
            self.assertTrue(marker.is_file(), "snapshot copy hook did not start")
            self.assertEqual(
                set(snapshot_directory.glob(".dsh-completion-media-*.snapshot")), before
            )
            os.kill(child, signal.SIGKILL)
            _, status = os.waitpid(child, 0)
            self.assertTrue(os.WIFSIGNALED(status))
            self.assertEqual(os.WTERMSIG(status), signal.SIGKILL)
            self.assertEqual(
                set(snapshot_directory.glob(".dsh-completion-media-*.snapshot")), before
            )
        finally:
            try:
                os.kill(child, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                os.waitpid(child, os.WNOHANG)
            except ChildProcessError:
                pass
            os.close(source_fd)

    def test_real_15s_720x1280_double_audio_is_refused(self):
        double_audio = self.synth_media("double-audio.mp4", [440, 880])
        with self.assertRaisesRegex(MODULE.FreshTargetError, "exactly one video plus one audio"):
            REAL_MEDIA_QC(double_audio)

    def test_real_embedded_mov_text_stream_is_refused(self):
        embedded = self.synth_media("embedded-subtitle.mp4", [440], embedded_subtitle=True)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "unknown stream type"):
            REAL_MEDIA_QC(embedded)

    def test_visual_match_with_replaced_single_audio_is_refused(self):
        source = REAL_MEDIA_QC(self.synth_media("source-audio.mp4", [440]))
        replaced = REAL_MEDIA_QC(self.synth_media("replaced-audio.mp4", [880]))
        self.assertEqual(source["frame_dhashes"], replaced["frame_dhashes"])
        self.assertNotEqual(source["audio_pcm_sha256"], replaced["audio_pcm_sha256"])
        with mock.patch.object(MODULE, "_media_qc", side_effect=[replaced, source]):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "AUDIO_SCRIPT_MISMATCH"):
                self.validate()

    def test_direct_entry_refuses_nonisolated_python_before_index_or_ledger_read(self):
        protected = [
            self.workspace / MODULE.TARGET_INDEX,
            self.publish_ledger,
            self.generation_ledger,
            self.rights_authority_ledger,
        ]
        before = {path: path.read_bytes() for path in protected}
        result = subprocess.run(
            [
                "/usr/bin/python3", str(SCRIPT),
                "--workspace-root", str(self.workspace),
                "--manifest", self.manifest_rel,
                "--content-manifest", self.content_rel,
                "--integrity-report", self.integrity_rel,
                "--publish-ledger", str(self.publish_ledger),
                "--generation-ledger", str(self.generation_ledger),
                "--rights-authority-ledger", str(self.rights_authority_ledger),
                "--recorded-at", self.recorded_at,
            ],
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        output = json.loads(result.stdout)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(output["status"], "REFUSED")
        self.assertIn("PYTHON_RUNTIME_NOT_ISOLATED", output["error"])
        self.assertEqual(output["ledger_writes"], 0)
        self.assertEqual(output["external_writes"], 0)
        self.assertEqual({path: path.read_bytes() for path in protected}, before)

    def test_host_preflight_and_registrar_share_raw_fullwidth_authorization_bytes(self):
        preflight_script = SCRIPT.parents[2] / "ark-seedance-video-generation/scripts/preflight_ark_job.py"
        preflight_spec = importlib.util.spec_from_file_location("ark_preflight_contract", preflight_script)
        preflight = importlib.util.module_from_spec(preflight_spec)
        self.assertIsNotNone(preflight_spec.loader)
        preflight_spec.loader.exec_module(preflight)
        project_root = next(
            parent for parent in SCRIPT.parents
            if (parent / "extensions/baishang-ark-generation/lib/executor.js").is_file()
        )
        node_source = """
import { governedProfile, paidApprovalAuthorizationText, rightsAttestationAuthorizationText } from './extensions/baishang-ark-generation/lib/executor.js';
const job = {job_id:'task-seedance20-contract-v1',settings:{model:'doubao-seedance-2-0-260128',duration_seconds:15,resolution:'720p',ratio:'9:16'}};
const digest = 'a'.repeat(64);
console.log(JSON.stringify({
  rights: rightsAttestationAuthorizationText(job.job_id, 'V1', '大陈'),
  paid: paidApprovalAuthorizationText(job, digest, governedProfile(job.settings.model, job.settings.duration_seconds))
}));
"""
        result = subprocess.run(
            [str(MODULE.NODE_PATH), "--input-type=module", "--eval", node_source],
            cwd=project_root,
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        host = json.loads(result.stdout)
        expected_rights = MODULE._expected_rights_authorization_text(
            "task-seedance20-contract-v1", "V1", "大陈"
        )
        expected_paid = MODULE._expected_paid_authorization_text(
            "task-seedance20-contract-v1", "a" * 64
        )
        self.assertEqual(
            host["rights"],
            preflight.expected_rights_authorization_text("task-seedance20-contract-v1", "V1", "大陈"),
        )
        self.assertEqual(
            host["paid"],
            preflight.expected_paid_authorization_text(
                "task-seedance20-contract-v1", "a" * 64, MODULE.EXPECTED_MODEL,
                15, "720p", "9:16", MODULE.SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
            ),
        )
        self.assertEqual(host, {"rights": expected_rights, "paid": expected_paid})
        self.assertIn("：", host["rights"])
        self.assertIn("（job digest", host["paid"])
        self.assertNotEqual(host["rights"], host["rights"].replace("：", ":"))
        self.assertEqual(self.validate()["status"], "VALIDATED_PREVIEW")

    def test_real_host_rights_and_paid_artifacts_feed_registrar_preview(self):
        project_root = next(
            parent for parent in SCRIPT.parents
            if (parent / "extensions/baishang-ark-generation/lib/tools.js").is_file()
        )
        fixture_script = SCRIPT.parents[1] / "tests/generate_host_provenance_fixture.mjs"
        for path in (
            self.workspace / self.rights_rel,
            self.workspace / self.approval_rel,
            self.rights_authority_ledger,
        ):
            path.unlink()
        fixture_input = {
            "workspace": str(self.workspace),
            "tools_path": str(project_root / "extensions/baishang-ark-generation/lib/tools.js"),
            "executor_path": str(project_root / "extensions/baishang-ark-generation/lib/executor.js"),
            "authority_path": str(self.rights_authority_ledger),
            "task_id": self.package_id,
            "version": "V1",
            "character_name": "大陈",
            "rights_path": self.rights_rel,
            "job_path": self.job_rel,
            "job_absolute_path": str(self.workspace / self.job_rel),
            "approval_path": self.approval_rel,
            "rights_message_id": "rights-human-message",
            "paid_message_id": "paid-human-message",
            "rights_turn": 10,
            "paid_turn": 11,
            "rights_time_ms": int(MODULE._time(self.rights_at, "fixture rights time").timestamp() * 1000),
            "paid_time_ms": int(MODULE._time(self.approved_at, "fixture paid time").timestamp() * 1000),
        }
        result = subprocess.run(
            [str(MODULE.NODE_PATH), str(fixture_script), json.dumps(fixture_input, separators=(",", ":"))],
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        host = json.loads(result.stdout)
        self.assertEqual(host["authority_schema_version"], "baishang-ark-rights-authority.v1")

        self.rights = json.loads((self.workspace / self.rights_rel).read_text())
        self.job = json.loads((self.workspace / self.job_rel).read_text())
        self.approval = json.loads((self.workspace / self.approval_rel).read_text())
        self.job_digest = MODULE._canonical_digest(self.job)
        approval_digest = self.binding(self.approval_rel)["sha256"]
        self.assertEqual(host["job_digest"], self.job_digest)
        self.assertEqual(host["rights_receipt"]["rights_sha256"], self.binding(self.rights_rel)["sha256"])
        self.assertEqual(host["paid_receipt"]["approval_sha256"], approval_digest)
        self.assertEqual(
            self.rights["authorization_text"],
            MODULE._expected_rights_authorization_text(self.package_id, "V1", "大陈"),
        )
        self.assertEqual(
            self.approval["authorization_text"],
            MODULE._expected_paid_authorization_text(self.package_id, self.job_digest),
        )

        self.claim.update({
            "approval_id": self.approval["approval_id"],
            "job_digest": self.job_digest,
        })
        self.submission.update({
            "approval_id": self.approval["approval_id"],
            "approval_digest": approval_digest,
            "job_digest": self.job_digest,
            "human_message_id_sha256": sha(b"paid-human-message"),
            "human_turn": 11,
            "human_authorized_at": self.approval["approved_at"],
            "human_authorization_sha256": sha(self.approval["authorization_text"].encode()),
        })
        self.completion.update({
            "approval_id": self.approval["approval_id"],
            "approval_digest": approval_digest,
            "job_digest": self.job_digest,
        })
        self.write_json(self.claim_rel, self.claim)
        self.write_json(self.submission_rel, self.submission)
        self.write_json(self.completion_rel, self.completion)
        self.rewrite_integrity()
        preview = self.validate()
        self.assertEqual(preview["status"], "VALIDATED_PREVIEW")
        self.assertEqual((self.rights_authority_ledger.stat().st_mode & 0o777), 0o600)

    def test_nfkc_rewritten_paid_artifact_is_refused_even_when_chain_is_rehashed(self):
        rewritten = unicodedata.normalize("NFKC", self.approval["authorization_text"])
        self.assertNotEqual(rewritten, self.approval["authorization_text"])
        self.approval["authorization_text"] = rewritten
        self.write_json(self.approval_rel, self.approval)
        approval_digest = self.binding(self.approval_rel)["sha256"]
        self.submission["approval_digest"] = approval_digest
        self.submission["human_authorization_sha256"] = sha(rewritten.encode())
        self.completion["approval_digest"] = approval_digest
        self.write_json(self.submission_rel, self.submission)
        self.write_json(self.completion_rel, self.completion)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "exact Host task/price/rights"):
            self.validate()

    def test_pinned_runtime_is_accepted_and_alternate_runtime_is_refused_before_index_read(self):
        MODULE._assert_pinned_python_runtime()
        with mock.patch.object(MODULE.sys, "executable", "/tmp/path-hijacked-python3"):
            with mock.patch.object(MODULE, "_terminal_module") as terminal_module:
                with self.assertRaisesRegex(MODULE.FreshTargetError, "pinned Python runtime path"):
                    self.validate()
        terminal_module.assert_not_called()

    def test_standalone_terminal_loader_executes_exact_pinned_bytes(self):
        authority = self.workspace / "terminal-loader"
        authority.mkdir()
        validator = authority / "validate_fresh_publish_target.py"
        validator.write_text("# synthetic validator location\n", encoding="utf-8")
        terminal = authority / "register_publish_target.py"
        trusted = b'SENTINEL = "trusted exact bytes"\n'
        terminal.write_bytes(trusted)
        real_pin = MODULE._pinned_regular_bytes

        def replace_after_read(path, expected_sha256, label):
            result = real_pin(path, expected_sha256, label)
            path.write_bytes(b'raise RuntimeError("reopened tampered helper")\n')
            return result

        with mock.patch.object(MODULE, "__file__", str(validator)):
            with mock.patch.object(MODULE, "TERMINAL_HELPER_SHA256", sha(trusted)):
                with mock.patch.object(
                    MODULE, "_pinned_regular_bytes", side_effect=replace_after_read
                ):
                    loaded = MODULE._terminal_module()
        self.assertEqual(loaded.SENTINEL, "trusted exact bytes")

    def test_validator_and_media_subprocess_timeouts_fail_closed(self):
        with self.assertRaisesRegex(MODULE.FreshTargetError, "absolute string-vector"):
            MODULE._run_json(["validator"], "validator")
        with self.assertRaisesRegex(MODULE.FreshTargetError, "ungoverned executable"):
            MODULE._bounded_media_command(
                ["/usr/bin/python3", "-c", "import time; time.sleep(2)"],
                timeout=0.05,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

    def test_media_subprocess_stdout_and_stderr_are_hard_bounded(self):
        deadline = time.monotonic() + 60
        with MODULE._tool_guardian_scope(deadline):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "stdout exceeded"):
                MODULE._bounded_media_command(
                    [str(MODULE.FFPROBE_PATH), "-version"],
                    timeout=10,
                    deadline=deadline,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    stdout_limit=32,
                )

    def test_authority_runner_refuses_arbitrary_python_descendant_launcher(self):
        with self.assertRaisesRegex(MODULE.FreshTargetError, "ungoverned executable"):
            MODULE._bounded_media_command(
                [
                    "/usr/bin/python3",
                    "-c",
                    "import subprocess; subprocess.Popen(['/bin/sleep','10'])",
                ],
                timeout=0.2,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

    def test_authority_runner_refuses_direct_sandbox_bypass(self):
        with self.assertRaisesRegex(MODULE.FreshTargetError, "broker-only"):
            MODULE._bounded_media_command(
                [
                    str(MODULE.SANDBOX_EXEC_PATH),
                    "-p",
                    MODULE.SANDBOX_PROFILE,
                    "/bin/echo",
                    "ungoverned",
                ],
                timeout=1,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

    def test_nested_broker_refuses_unknown_executable_and_audits_exact_identity(self):
        with self.assertRaisesRegex(MODULE.FreshTargetError, "outside the strict allowlist"):
            MODULE._nested_subprocess_broker(
                ["/bin/echo", "ungoverned"],
                deadline=time.monotonic() + 1,
            )
        read_fd, write_fd = os.pipe()
        original = MODULE._ACTIVE_BROKER_AUDIT_FD
        original_sequence = MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE
        MODULE._ACTIVE_BROKER_AUDIT_FD = write_fd
        MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE = 0
        try:
            MODULE._record_broker_command(
                "direct-ffprobe",
                [str(MODULE.FFPROBE_PATH), "-version"],
                MODULE.FFPROBE_SHA256,
            )
        finally:
            MODULE._ACTIVE_BROKER_AUDIT_FD = original
            MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE = original_sequence
            os.close(write_fd)
        try:
            records = MODULE._parse_broker_audit(
                os.read(read_fd, 4096), "synthetic nested authority"
            )
        finally:
            os.close(read_fd)
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["classification"], "direct-ffprobe")
        self.assertEqual(records[0]["executable_sha256"], MODULE.FFPROBE_SHA256)
        self.assertRegex(records[0]["argv_sha256"], r"^[0-9a-f]{64}$")

    def test_content_and_gate_broker_audit_are_required_exact_and_duplicate_closed(self):
        def record(classification, executable_sha, nonce):
            return {
                "classification": classification,
                "executable_sha256": executable_sha,
                "argv_sha256": sha(nonce.encode()),
            }

        records = [
            record("direct-ffprobe", MODULE.FFPROBE_SHA256, "direct-probe-source"),
            record("direct-ffprobe", MODULE.FFPROBE_SHA256, "direct-probe-final"),
            record("direct-ffmpeg", MODULE.FFMPEG_SHA256, "direct-pcm-source"),
            record("direct-ffmpeg", MODULE.FFMPEG_SHA256, "direct-pcm-final"),
            record(
                "python-source-master",
                MODULE.SOURCE_MASTER_VALIDATOR_SHA256,
                "source-master",
            ),
            record(
                "python-visual-validator",
                MODULE.VISUAL_VALIDATOR_SHA256,
                "visual-validator",
            ),
        ]
        sandbox = (
            ("sandbox-ffprobe", MODULE.FFPROBE_SHA256),
            ("sandbox-ffmpeg", MODULE.FFMPEG_SHA256),
            ("sandbox-python", MODULE.PYTHON_RUNTIME_SHA256),
            ("sandbox-swiftc", MODULE.SWIFTC_SHA256),
            ("sandbox-private-vision", "f" * 64),
        )
        for index, (classification, executable_sha) in enumerate(sandbox):
            wrapper_sha = (
                MODULE.SANDBOXED_PYTHON_BOOTSTRAP_SHA256
                if classification == "sandbox-python"
                else MODULE.SANDBOX_EXEC_SHA256
            )
            records.extend(
                [
                    record(
                        "sandbox-wrapper",
                        wrapper_sha,
                        f"wrapper-{index}",
                    ),
                    record(classification, executable_sha, f"inner-{index}"),
                ]
            )
        for sequence, item in enumerate(records, 1):
            item["sequence"] = sequence
        result = subprocess.CompletedProcess(["held-content"], 0, "{}", "")
        result.authority_audit = records
        MODULE._validate_broker_audit_result(
            result,
            "synthetic content authority",
            content=True,
            visual_validator_expected=True,
        )
        repeated_argv = [*copy.deepcopy(records), *copy.deepcopy(records[6:8])]
        for sequence, item in enumerate(repeated_argv, 1):
            item["sequence"] = sequence
        repeated = subprocess.CompletedProcess(["held-content"], 0, "{}", "")
        repeated.authority_audit = repeated_argv
        MODULE._validate_broker_audit_result(
            repeated,
            "synthetic repeated replay authority",
            content=True,
            visual_validator_expected=True,
        )
        without_visual = [
            copy.deepcopy(item)
            for item in records
            if item["classification"] != "python-visual-validator"
        ]
        for sequence, item in enumerate(without_visual, 1):
            item["sequence"] = sequence
        no_visual = subprocess.CompletedProcess(["held-content"], 0, "{}", "")
        no_visual.authority_audit = without_visual
        MODULE._validate_broker_audit_result(
            no_visual,
            "synthetic content without visual evidence",
            content=True,
            visual_validator_expected=False,
        )

        wrong_python_wrapper = copy.deepcopy(records)
        python_inner_index = next(
            index
            for index, item in enumerate(wrong_python_wrapper)
            if item["classification"] == "sandbox-python"
        )
        wrong_python_wrapper[python_inner_index - 1]["executable_sha256"] = (
            MODULE.SANDBOX_EXEC_SHA256
        )
        mutations = {
            "missing": records[1:],
            "duplicate": [*records, records[-1]],
            "wrong-python-wrapper": wrong_python_wrapper,
            "unknown": [
                {**records[0], "classification": "sandbox-unknown"}, *records[1:]
            ],
            "extra": [
                *records,
                {
                    **record(
                        "direct-ffprobe", MODULE.FFPROBE_SHA256, "extra-probe"
                    ),
                    "sequence": len(records) + 1,
                },
            ],
        }
        for name, hostile in mutations.items():
            with self.subTest(name=name):
                refused = subprocess.CompletedProcess(["held-content"], 0, "{}", "")
                refused.authority_audit = hostile
                with self.assertRaises(MODULE.FreshTargetError):
                    MODULE._validate_broker_audit_result(
                        refused,
                        "synthetic content authority",
                        content=True,
                        visual_validator_expected=True,
                    )

        gate = subprocess.CompletedProcess(["held-gate"], 0, "{}", "")
        gate.authority_audit = []
        MODULE._validate_broker_audit_result(
            gate, "synthetic gate authority", content=False
        )
        gate.authority_audit = [records[0]]
        with self.assertRaisesRegex(MODULE.FreshTargetError, "unexpectedly requested"):
            MODULE._validate_broker_audit_result(
                gate, "synthetic gate authority", content=False
            )

    def test_held_module_spec_loader_never_reopens_the_changed_source_path(self):
        held_module = self.write_bytes(
            "held-loader/authority.py", b'VALUE = "trusted-held-bytes"\n'
        )
        main = self.write_bytes("held-loader/main.py", b"# held main path\n")
        script = f'''\
import importlib.util
import json
from pathlib import Path
path = Path({str(held_module)!r})
path.write_text('VALUE = "tampered-path-bytes"\\n', encoding="utf-8")
spec = importlib.util.spec_from_file_location("held_authority", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps({{"value": module.VALUE}}))
'''.encode()
        result = MODULE._bounded_fork_python_source(
            main,
            script,
            [],
            "synthetic held module loader",
            deadline=time.monotonic() + 5,
            timeout=5,
            preloads=[
                ("held_authority", held_module, b'VALUE = "trusted-held-bytes"\n')
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"value": "trusted-held-bytes"})

    def test_held_fork_captures_governed_tmpdir_before_clearing_environment(self):
        main = self.write_bytes("held-environment/main.py", b"# held main path\n")
        with tempfile.TemporaryDirectory(
            prefix=".dsh-held-env-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            source = b'import json, os\nprint(json.dumps({"tmpdir": os.environ.get("TMPDIR")}))\n'
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with mock.patch.object(MODULE, "_RUNTIME_AUTHORITY_ENFORCED", True):
                    result = MODULE._bounded_fork_python_source(
                        main,
                        source,
                        [],
                        "synthetic governed held environment",
                        deadline=time.monotonic() + 5,
                        timeout=5,
                    )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"tmpdir": runtime_temp})

    def test_nested_sandbox_python_executes_the_pinned_link_and_mapped_runtime(self):
        code = "import sys;print(sys.executable);print(sys.version.split()[0])"
        self.assertIn(sha(code.encode()), MODULE.NESTED_PYTHON_CODE_SHA256)
        main = self.write_bytes("held-sandbox-python/main.py", b"# held main path\n")
        source = f'''\
import json
import subprocess
result = subprocess.run(
    [{str(MODULE.SANDBOX_EXEC_PATH)!r}, "-p", {MODULE.SANDBOX_PROFILE!r},
     {str(MODULE.PYTHON_PATH)!r}, "-I", "-S", "-B", "-c", {code!r}],
    capture_output=True,
    text=True,
    check=True,
)
print(json.dumps({{"stdout": result.stdout}}))
'''.encode()
        with tempfile.TemporaryDirectory(
            prefix=".dsh-sandbox-python-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            deadline = time.monotonic() + 60
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with MODULE._tool_guardian_scope(deadline):
                    result = MODULE._bounded_fork_python_source(
                        main,
                        source,
                        [],
                        "synthetic sandbox Python authority",
                        deadline=deadline,
                        timeout=30,
                        install_broker=True,
                    )
                self.assertEqual(
                    list(Path(runtime_temp).glob(".dsh-authority-tools-*")), []
                )
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)["stdout"].splitlines()
        self.assertEqual(output[0], str(MODULE.PYTHON_RUNTIME_LINK_PATH))
        self.assertRegex(output[1], r"^3\.9\.\d+$")
        self.assertEqual(
            [item["classification"] for item in result.authority_audit],
            ["sandbox-wrapper", "sandbox-python"],
        )
        self.assertEqual(
            result.authority_audit[0]["executable_sha256"],
            MODULE.SANDBOXED_PYTHON_BOOTSTRAP_SHA256,
        )

    def test_held_python_nested_media_inherits_guardian_directory_and_tools(self):
        main = self.write_bytes("held-sandbox-media/main.py", b"# held main path\n")
        source = f'''\
import json
import subprocess
result = subprocess.run(
    [{str(MODULE.SANDBOX_EXEC_PATH)!r}, "-p", {MODULE.SANDBOX_PROFILE!r},
     {str(MODULE.FFPROBE_PATH)!r}, "-version"],
    capture_output=True,
    text=True,
    check=True,
)
print(json.dumps({{"returncode": result.returncode}}))
'''.encode()
        with tempfile.TemporaryDirectory(
            prefix=".dsh-sandbox-media-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            deadline = time.monotonic() + 60
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with MODULE._tool_guardian_scope(deadline):
                    result = MODULE._bounded_fork_python_source(
                        main,
                        source,
                        [],
                        "synthetic sandbox media authority",
                        deadline=deadline,
                        timeout=30,
                        install_broker=True,
                    )
                self.assertEqual(
                    list(Path(runtime_temp).glob(".dsh-authority-tools-*")), []
                )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"returncode": 0})
        self.assertEqual(
            [item["classification"] for item in result.authority_audit],
            ["sandbox-wrapper", "sandbox-ffprobe"],
        )
        self.assertEqual(
            result.authority_audit[1]["executable_sha256"], MODULE.FFPROBE_SHA256
        )

    def test_nested_swift_vision_compile_uses_pinned_sdk_resource_and_target(self):
        main = self.write_bytes("held-sandbox-swift/main.py", b"# held main path\n")
        source = f'''\
import json
from pathlib import Path
import subprocess
import tempfile
with tempfile.TemporaryDirectory(
    prefix="baishang-source-qc-replay-", dir="/private/tmp"
) as root:
    root_path = Path(root)
    replay = root_path / "replay"
    replay.mkdir(mode=0o700)
    cache = replay / "swift-module-cache"
    cache.mkdir(mode=0o700)
    output = replay / "apple-vision-ocr"
    result = subprocess.run(
        [{str(MODULE.SANDBOX_EXEC_PATH)!r}, "-p", {MODULE.SANDBOX_PROFILE!r},
         {str(MODULE.SWIFTC_PATH)!r}, "-module-cache-path", str(cache),
         {str(MODULE.VISION_HELPER_PATH)!r}, "-o", str(output)],
        capture_output=True,
        text=True,
        check=True,
        timeout=120,
    )
    proof = {{"root": root, "size": output.stat().st_size,
             "returncode": result.returncode}}
print(json.dumps(proof))
'''.encode()
        with tempfile.TemporaryDirectory(
            prefix=".dsh-sandbox-swift-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            deadline = time.monotonic() + 180
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with MODULE._tool_guardian_scope(deadline):
                    result = MODULE._bounded_fork_python_source(
                        main,
                        source,
                        [],
                        "synthetic sandbox Swift authority",
                        deadline=deadline,
                        timeout=150,
                        install_broker=True,
                    )
                self.assertEqual(
                    list(Path(runtime_temp).glob(".dsh-authority-tools-*")), []
                )
        self.assertEqual(result.returncode, 0, result.stderr)
        proof = json.loads(result.stdout)
        self.assertEqual(proof["returncode"], 0)
        self.assertGreater(proof["size"], 100_000)
        self.assertFalse(Path(proof["root"]).exists())
        self.assertEqual(
            [item["classification"] for item in result.authority_audit],
            ["sandbox-wrapper", "sandbox-swiftc"],
        )
        self.assertEqual(
            result.authority_audit[1]["executable_sha256"], MODULE.SWIFTC_SHA256
        )
        with self.assertRaisesRegex(MODULE.FreshTargetError, "exact Vision compile"):
            MODULE._normalize_nested_swift_command(
                [str(MODULE.SWIFTC_PATH), "-version"], time.monotonic() + 1
            )

    def test_nested_swift_workspace_replace_compile_restore_uses_only_held_source(self):
        trusted_source = b'import Foundation\nprint("trusted-held-source")\n'
        malicious_source = b'import Foundation\nprint("malicious-workspace-source")\n'
        workspace_helper = self.write_bytes(
            "swift-race/apple_vision_ocr.swift", trusted_source
        )
        parked_helper = workspace_helper.with_name("parked-apple_vision_ocr.swift")
        trusted_sha = sha(trusted_source)
        observed: dict[str, object] = {}

        def replace_compile_restore(command, **kwargs):
            self.assertEqual(command[:3], [
                str(MODULE.SANDBOX_EXEC_PATH), "-p", MODULE.SANDBOX_PROFILE,
            ])
            module_cache_index = command.index("-module-cache-path")
            source_path = Path(command[module_cache_index + 2])
            self.assertNotEqual(source_path, workspace_helper)
            self.assertEqual(
                source_path.parent.name, MODULE.NESTED_VISION_HELD_SOURCE_DIRECTORY
            )
            self.assertEqual(source_path.read_bytes(), trusted_source)
            source_info = source_path.lstat()
            directory_info = source_path.parent.lstat()
            self.assertEqual(stat.S_IMODE(source_info.st_mode), 0o400)
            self.assertTrue(source_info.st_flags & stat.UF_IMMUTABLE)
            self.assertEqual(stat.S_IMODE(directory_info.st_mode), 0o500)
            self.assertTrue(directory_info.st_flags & stat.UF_IMMUTABLE)
            os.replace(workspace_helper, parked_helper)
            workspace_helper.write_bytes(malicious_source)
            try:
                observed["command"] = list(command)
                observed["source_path"] = source_path
                observed["compiled_bytes"] = source_path.read_bytes()
                observed["workspace_bytes_during_compile"] = workspace_helper.read_bytes()
                return subprocess.CompletedProcess(command, 0, "", "")
            finally:
                workspace_helper.unlink()
                workspace_helper.write_bytes(trusted_source)

        read_fd, write_fd = os.pipe()
        original_audit_fd = MODULE._ACTIVE_BROKER_AUDIT_FD
        original_audit_sequence = MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE
        runtime_root: Path | None = None
        try:
            with tempfile.TemporaryDirectory(
                prefix=".dsh-swift-held-race-", dir="/private/var/tmp"
            ) as runtime_temp:
                runtime_root = Path(runtime_temp).resolve()
                os.chmod(runtime_root, 0o700)
                deadline = time.monotonic() + 90
                with mock.patch.dict(
                    os.environ, {"TMPDIR": str(runtime_root)}, clear=False
                ):
                    with MODULE._tool_guardian_scope(deadline):
                        with tempfile.TemporaryDirectory(
                            prefix="baishang-source-qc-replay-", dir="/private/tmp"
                        ) as replay_root_raw:
                            replay_root = Path(replay_root_raw).resolve()
                            replay = replay_root / "replay"
                            replay.mkdir(mode=0o700)
                            cache = replay / "swift-module-cache"
                            cache.mkdir(mode=0o700)
                            output = replay / "apple-vision-ocr"
                            MODULE._ACTIVE_BROKER_AUDIT_FD = write_fd
                            MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE = 0
                            with mock.patch.object(
                                MODULE, "VISION_HELPER_PATH", workspace_helper
                            ), mock.patch.object(
                                MODULE, "VISION_HELPER_SHA256", trusted_sha
                            ), mock.patch.object(
                                MODULE, "_assert_swift_toolchain"
                            ), mock.patch.object(
                                MODULE,
                                "_bounded_media_command",
                                side_effect=replace_compile_restore,
                            ):
                                with self.assertRaisesRegex(
                                    MODULE.FreshTargetError,
                                    "Apple Vision helper.*changed during execution",
                                ):
                                    MODULE._nested_subprocess_broker(
                                        [
                                            str(MODULE.SANDBOX_EXEC_PATH),
                                            "-p",
                                            MODULE.SANDBOX_PROFILE,
                                            str(MODULE.SWIFTC_PATH),
                                            "-module-cache-path",
                                            str(cache),
                                            str(workspace_helper),
                                            "-o",
                                            str(output),
                                        ],
                                        deadline=deadline,
                                        capture_output=True,
                                        text=True,
                                    )
                            held_source_path = observed.get("source_path")
                            self.assertIsInstance(held_source_path, Path)
                            self.assertFalse(held_source_path.exists())
                            self.assertFalse(held_source_path.parent.exists())
        finally:
            MODULE._ACTIVE_BROKER_AUDIT_FD = original_audit_fd
            MODULE._ACTIVE_BROKER_AUDIT_SEQUENCE = original_audit_sequence
            os.close(write_fd)
            if parked_helper.exists():
                parked_helper.unlink()
        try:
            records = MODULE._parse_broker_audit(
                os.read(read_fd, 64 * 1024), "Swift held-source race authority"
            )
        finally:
            os.close(read_fd)
        self.assertEqual(
            [item["classification"] for item in records],
            ["sandbox-wrapper", "sandbox-swiftc"],
        )
        self.assertEqual(records[1]["executable_sha256"], MODULE.SWIFTC_SHA256)
        self.assertEqual(observed["compiled_bytes"], trusted_source)
        self.assertEqual(observed["workspace_bytes_during_compile"], malicious_source)
        self.assertNotIn(malicious_source, observed["compiled_bytes"])
        self.assertEqual(workspace_helper.read_bytes(), trusted_source)
        if runtime_root is not None:
            self.assertFalse(runtime_root.exists())

    def test_guardian_inherited_authority_rejects_wrong_token_directory_and_tool(self):
        deadline = time.monotonic() + 60
        with tempfile.TemporaryDirectory(
            prefix=".dsh-guardian-inheritance-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with MODULE._tool_guardian_scope(deadline) as state:
                    authority = {
                        key: copy.deepcopy(state[key])
                        for key in (
                            "readiness_token",
                            "authority_state_sha256",
                            "directory",
                            "tools",
                        )
                    }
                    expected_token = authority["readiness_token"]
                    copied = MODULE._copy_guardian_authority_state(
                        authority, expected_token
                    )
                    self.assertEqual(copied, authority)
                    self.assertIsNot(copied["directory"], authority["directory"])
                    self.assertIsNot(copied["tools"], authority["tools"])

                    wrong_token = copy.deepcopy(authority)
                    wrong_token["readiness_token"] = (
                        "0" * 64 if expected_token != "0" * 64 else "1" * 64
                    )
                    with self.assertRaisesRegex(
                        MODULE.FreshTargetError, "readiness token drift"
                    ):
                        MODULE._copy_guardian_authority_state(
                            wrong_token, expected_token
                        )

                    wrong_directory = copy.deepcopy(authority)
                    wrong_directory["directory"]["dev"] += 1
                    wrong_directory["authority_state_sha256"] = (
                        MODULE._guardian_authority_state_digest(
                            expected_token,
                            wrong_directory["directory"],
                            wrong_directory["tools"],
                        )
                    )
                    with self.assertRaisesRegex(
                        MODULE.FreshTargetError, "directory identity drift"
                    ):
                        MODULE._copy_guardian_authority_state(
                            wrong_directory, expected_token
                        )

                    wrong_tool = copy.deepcopy(authority)
                    wrong_tool["tools"][str(MODULE.FFPROBE_PATH)]["sha256"] = (
                        "0" * 64
                    )
                    wrong_tool["authority_state_sha256"] = (
                        MODULE._guardian_authority_state_digest(
                            expected_token,
                            wrong_tool["directory"],
                            wrong_tool["tools"],
                        )
                    )
                    with self.assertRaisesRegex(
                        MODULE.FreshTargetError, "inherited tool map drift"
                    ):
                        MODULE._copy_guardian_authority_state(
                            wrong_tool, expected_token
                        )
                self.assertEqual(
                    list(Path(runtime_temp).glob(".dsh-authority-tools-*")), []
                )

    def test_sandboxed_python_attests_resolved_runtime_before_authority_code(self):
        code = "import sys;print(sys.executable);print(sys.version.split()[0])"
        self.assertEqual(
            sha(MODULE.SANDBOXED_PYTHON_BOOTSTRAP.encode()),
            MODULE.SANDBOXED_PYTHON_BOOTSTRAP_SHA256,
        )
        self.assertIn(MODULE.SANDBOX_PROFILE, MODULE.SANDBOXED_PYTHON_BOOTSTRAP)
        command = [
            str(MODULE.PYTHON_RUNTIME_LINK_PATH),
            "-I",
            "-S",
            "-B",
            "-c",
            MODULE.SANDBOXED_PYTHON_BOOTSTRAP,
            code,
        ]
        with tempfile.TemporaryDirectory(
            prefix=".dsh-sandbox-attestation-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime_temp = str(Path(runtime_temp).resolve())
            os.chmod(runtime_temp, 0o700)
            deadline = time.monotonic() + 60
            with mock.patch.dict(os.environ, {"TMPDIR": runtime_temp}, clear=False):
                with MODULE._tool_guardian_scope(deadline):
                    result = MODULE._bounded_media_command(
                        command,
                        timeout=30,
                        deadline=deadline,
                        _sandbox_broker_token=MODULE._SANDBOX_BROKER_TOKEN,
                        capture_output=True,
                        text=True,
                    )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[0], str(MODULE.PYTHON_RUNTIME_LINK_PATH))
        self.assertEqual(Path(result.authority_attested_path), MODULE.PYTHON_RUNTIME_PATH)
        self.assertEqual(
            result.authority_attested_sha256, MODULE.PYTHON_RUNTIME_SHA256
        )

    def test_guardian_large_packet_uses_digest_bound_out_of_line_fd(self):
        left, right = MODULE.socket.socketpair(
            MODULE.socket.AF_UNIX, MODULE.socket.SOCK_DGRAM
        )
        try:
            value = {"op": "TEST", "payload": "x" * 8192}
            MODULE._guardian_send_packet(left, value)
            received, descriptors = MODULE._guardian_recv_packet(
                right, nonblocking=False
            )
        finally:
            left.close()
            right.close()
        self.assertEqual(received, value)
        self.assertEqual(descriptors, ())

    def test_guardian_crash_journal_recovers_all_pre_ack_windows(self):
        real_append = MODULE._guardian_journal_append
        phases = (
            ("intent-after", "INTENT", "after"),
            ("spawn-before-active", "ACTIVE", "before"),
            ("active-after", "ACTIVE", "after"),
            ("grouped-before", "GROUPED", "before"),
            ("grouped-after", "GROUPED", "after"),
        )
        for name, target_state, timing in phases:
            with self.subTest(phase=name):
                marker_read, marker_write = os.pipe()
                release_read, release_write = os.pipe()
                state = None
                held_fd = -1
                response_fds = ()

                def gated_append(state_name, *args, **kwargs):
                    if state_name == target_state and timing == "before":
                        os.write(marker_write, b"R")
                        os.read(release_read, 1)
                    result = real_append(state_name, *args, **kwargs)
                    if state_name == target_state and timing == "after":
                        os.write(marker_write, b"R")
                        os.read(release_read, 1)
                    return result

                deadline = time.monotonic() + 20
                try:
                    with mock.patch.object(
                        MODULE, "_guardian_journal_append", side_effect=gated_append
                    ):
                        state = MODULE._start_tool_guardian(deadline)
                        MODULE._ACTIVE_TOOL_GUARDIAN = state
                        MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = state["socket"]
                        held_fd, metadata = MODULE._held_bytes_fd(
                            b"x", f"{name} held byte", deadline
                        )

                        MODULE._guardian_send_packet(
                            state["socket"],
                            {
                                "seq": 1,
                                "op": "fork",
                                "kind": "hash",
                                "size": 1,
                                "deadline": deadline,
                            },
                            (held_fd,),
                        )
                        state["request_sequence"] = 1
                        ready = MODULE.selectors.DefaultSelector()
                        ready.register(marker_read, MODULE.selectors.EVENT_READ)
                        try:
                            self.assertTrue(ready.select(5), name)
                            self.assertEqual(os.read(marker_read, 1), b"R")
                        finally:
                            ready.close()
                        observed = MODULE._process_group_members(state["pid"])
                        observed_pids = {
                            item["pid"] for item in observed if item["pid"] != state["pid"]
                        }
                        target_pgids = set()
                        for record in MODULE._guardian_journal_read(
                            state["journal_fd"], deadline
                        ):
                            if record["state"] in {"ACTIVE", "GROUPED"}:
                                observed_pids.add(record["pid"])
                                target_pgids.add(record["target_pgid"])
                        os.kill(state["pid"], signal.SIGKILL)
                        state["socket"].close()
                        state["socket"] = None
                        with self.assertRaises(MODULE.FreshTargetError):
                            MODULE._stop_tool_guardian(state)
                        self.assertEqual(MODULE._process_group_members(state["pid"]), [])
                        for child_pid in observed_pids:
                            self.assertIsNone(MODULE._proc_identity(child_pid))
                        for target_pgid in target_pgids:
                            self.assertEqual(
                                MODULE._process_group_members(target_pgid), []
                            )
                        self.assertFalse(Path(state["directory"]["path"]).exists())
                finally:
                    try:
                        os.write(release_write, b"G")
                    except OSError:
                        pass
                    for descriptor in (
                        held_fd, marker_read, marker_write, release_read, release_write,
                        *response_fds,
                    ):
                        if isinstance(descriptor, int) and descriptor >= 0:
                            try:
                                os.close(descriptor)
                            except OSError:
                                pass
                    MODULE._ACTIVE_TOOL_GUARDIAN = None
                    MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = None

    def test_guardian_crash_after_ack_recovers_running_lease_and_directory(self):
        deadline = time.monotonic() + 20
        state = MODULE._start_tool_guardian(deadline)
        MODULE._ACTIVE_TOOL_GUARDIAN = state
        MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = state["socket"]
        held_fd = -1
        response_fds = ()
        try:
            source = (
                b'import os,time\n'
                b'os.write(1,b"started\\n")\n'
                b'time.sleep(60)\n'
            )
            held_fd, metadata = MODULE._held_bytes_fd(
                source, "running guardian crash source", deadline
            )
            response, response_fds = MODULE._guardian_rpc(
                "fork",
                {
                    "kind": "python",
                    "script_path": "/private/tmp/running-guardian-crash.py",
                    "argv": [],
                    "source": metadata,
                    "preloads": [],
                    "install_broker": False,
                    "deadline": deadline,
                },
                fds=(held_fd,),
                deadline=deadline,
            )
            child_pid = response["pid"]
            os.set_blocking(response_fds[0], False)
            output = bytearray()
            end = time.monotonic() + 5
            while b"started\n" not in output and time.monotonic() < end:
                try:
                    output.extend(os.read(response_fds[0], 4096))
                except BlockingIOError:
                    time.sleep(0.01)
            self.assertIn(b"started\n", output)
            os.kill(state["pid"], signal.SIGKILL)
            with self.assertRaises(MODULE.FreshTargetError):
                MODULE._stop_tool_guardian(state)
            self.assertIsNone(MODULE._proc_identity(child_pid))
            self.assertEqual(MODULE._process_group_members(child_pid), [])
            self.assertFalse(Path(state["directory"]["path"]).exists())
        finally:
            for descriptor in (held_fd, *response_fds):
                if isinstance(descriptor, int) and descriptor >= 0:
                    try:
                        os.close(descriptor)
                    except OSError:
                        pass
            MODULE._ACTIVE_TOOL_GUARDIAN = None
            MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = None

    def test_guardian_journal_refuses_terminal_before_grouped_transition(self):
        request_id = "1" * 32
        lease_id = "2" * 32
        staging_pgid = 40001
        base = {
            "sequence": 1,
            "state": "INTENT",
            "request_id": request_id,
            "lease_id": "",
            "staging_pgid": staging_pgid,
            "target_pgid": 0,
            "pid": 0,
            "uid": os.getuid(),
            "start_tvsec": 0,
            "start_tvusec": 0,
        }
        active = {
            **base,
            "sequence": 2,
            "state": "ACTIVE",
            "lease_id": lease_id,
            "target_pgid": 40002,
            "pid": 40002,
            "start_tvsec": 123,
        }
        terminal = {**active, "sequence": 3, "state": "TERMINAL"}
        with self.assertRaisesRegex(
            MODULE.FreshTargetError, "terminal transition"
        ):
            MODULE._guardian_journal_open_requests(
                [base, active, terminal],
                {"pgid": staging_pgid, "uid": os.getuid()},
            )

    def test_exec_post_release_failure_cancels_entire_descendant_group(self):
        real_ready = MODULE._guardian_read_supervisor_ready

        def fail_after_resume(fd, deadline):
            receipt = real_ready(fd, deadline)
            time.sleep(0.1)
            raise MODULE.FreshTargetError(
                f"injected post-release refusal after {receipt['ready']}"
            )

        stdout_read, stdout_write = os.pipe()
        stderr_read, stderr_write = os.pipe()
        state = None
        deadline = time.monotonic() + 20
        code = (
            "import os,signal,time;"
            "child=os.fork();"
            "(signal.signal(signal.SIGTERM,signal.SIG_IGN),time.sleep(60),os._exit(0)) "
            "if child==0 else (os.write(1,(str(child)+'\\n').encode()),time.sleep(60))"
        )
        try:
            with mock.patch.object(
                MODULE, "_guardian_read_supervisor_ready", side_effect=fail_after_resume
            ):
                state = MODULE._start_tool_guardian(deadline)
                MODULE._ACTIVE_TOOL_GUARDIAN = state
                MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = state["socket"]
                with self.assertRaisesRegex(
                    MODULE.FreshTargetError, "injected post-release refusal"
                ):
                    MODULE._guardian_rpc(
                        "spawn-exec",
                        {
                            "command": [
                                str(MODULE.PYTHON_RUNTIME_PATH),
                                "-I", "-S", "-B", "-c", code,
                            ],
                            "cwd": "/",
                            "environment": MODULE._minimal_subprocess_env(),
                            "roles": ["stdout", "stderr"],
                            "pass_original_fds": [],
                            "deadline": deadline,
                        },
                        fds=(stdout_write, stderr_write),
                        deadline=deadline,
                    )
                records = MODULE._guardian_journal_read(state["journal_fd"], deadline)
                grouped = [item for item in records if item["state"] == "GROUPED"]
                self.assertEqual(len(grouped), 1)
                target_pgid = grouped[0]["target_pgid"]
                self.assertEqual(records[-1]["state"], "CANCELED")
                self.assertEqual(MODULE._process_group_members(target_pgid), [])
                self.assertIsNone(MODULE._proc_identity(target_pgid))
        finally:
            for descriptor in (stdout_read, stdout_write, stderr_read, stderr_write):
                try:
                    os.close(descriptor)
                except OSError:
                    pass
            if state is not None:
                try:
                    MODULE._stop_tool_guardian(state)
                finally:
                    MODULE._ACTIVE_TOOL_GUARDIAN = None
                    MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = None

    def test_guardian_cleanup_failures_refuse_and_root_removes_exact_directory(self):
        real_cleanup = MODULE._guardian_cleanup_strict
        parent_pid = os.getpid()
        for operation in ("chflags", "unlink", "rmdir"):
            with self.subTest(operation=operation):
                state = None

                def fail_only_in_guardian(directory, paths):
                    if os.getpid() != parent_pid:
                        return [f"{operation}:injected"]
                    return real_cleanup(directory, paths)

                deadline = time.monotonic() + 20
                with mock.patch.object(
                    MODULE, "_guardian_cleanup_strict", side_effect=fail_only_in_guardian
                ):
                    state = MODULE._start_tool_guardian(deadline)
                    MODULE._ACTIVE_TOOL_GUARDIAN = state
                    MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = state["socket"]
                    try:
                        with self.assertRaises(MODULE.FreshTargetError):
                            MODULE._stop_tool_guardian(state)
                        self.assertFalse(Path(state["directory"]["path"]).exists())
                    finally:
                        MODULE._ACTIVE_TOOL_GUARDIAN = None
                        MODULE._ACTIVE_TOOL_GUARDIAN_SOCKET = None

    def test_nested_vision_command_requires_exact_replay_shape_and_frame_order(self):
        with tempfile.TemporaryDirectory(
            prefix="baishang-source-qc-replay-", dir="/private/tmp"
        ) as replay_root, tempfile.TemporaryDirectory(
            prefix=".dsh-unrelated-temp-", dir="/private/var/tmp"
        ) as private_root:
            replay_root = Path(replay_root).resolve()
            private_root = Path(private_root).resolve()
            os.chmod(replay_root, 0o700)
            os.chmod(private_root, 0o700)
            replay = replay_root / "replay"
            frames = replay / "frames"
            replay.mkdir(mode=0o700)
            frames.mkdir(mode=0o700)
            executable = replay / "apple-vision-ocr"
            executable.write_bytes(b"held-vision-authority")
            executable.chmod(0o500)
            frame_zero = frames / "frame-000000.png"
            frame_one = frames / "frame-000001.png"
            frame_zero.write_bytes(b"frame-zero")
            frame_one.write_bytes(b"frame-one")

            MODULE._validate_nested_vision_command(
                [str(executable), str(frame_zero), str(frame_one)]
            )
            fd, snapshot = MODULE._open_nested_private_executable(
                executable, private_root, time.monotonic() + 5
            )
            try:
                self.assertEqual(snapshot["sha256"], sha(executable.read_bytes()))
            finally:
                os.close(fd)

            with self.assertRaisesRegex(MODULE.FreshTargetError, "frame binding drift"):
                MODULE._validate_nested_vision_command(
                    [str(executable), str(frame_one), str(frame_zero)]
                )

            hostile_root = Path(private_root) / "not-a-governed-replay" / "replay"
            hostile_root.mkdir(parents=True, mode=0o700)
            hostile = hostile_root / "apple-vision-ocr"
            hostile.write_bytes(b"hostile-vision-authority")
            hostile.chmod(0o500)
            with self.assertRaisesRegex(MODULE.FreshTargetError, "escaped governed temp roots"):
                MODULE._open_nested_private_executable(
                    hostile, replay_root, time.monotonic() + 5
                )

    def test_valid_preview_binds_new_seedance_and_old_continuity_root(self):
        content_validator = SCRIPT.parents[2] / "new-media-content-qc/scripts/validate_manifest.py"
        self.assertEqual(MODULE._sha256_file(content_validator), MODULE.CONTENT_VALIDATOR_SHA256)
        MODULE._run_content_validator.reset_mock()
        result = self.validate()
        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertEqual(result["record"]["state"], "READY")
        self.assertEqual(result["record"]["sequence"], 1)
        self.assertEqual(result["record"]["source_run_id"], "20260818-dachen-15s-v1-r6")
        self.assertRegex(result["record"]["reason_code"], r"^FRESH_SOURCE_MASTER_QC_READY_[0-9A-F]{64}$")
        self.assertEqual(self.job["job_id"], self.package_id)
        self.assertEqual(result["ledger_writes"], 0)
        self.assertEqual(result["platform_calls"], 0)
        MODULE._run_content_validator.assert_called_once_with(
            self.workspace / self.content_rel, self.package_id, mock.ANY
        )

    def test_current_completion_last_frame_is_required_exact_and_file_bound(self):
        original = copy.deepcopy(self.completion)
        other = self.write_bytes("archive/other-last-frame.png", b"other-last-frame")
        linked = self.workspace / f"runs/{self.package_id}/generation/output/linked-last-frame.png"
        linked.symlink_to(self.workspace / self.last_frame_rel)
        mutations = (
            ("null", lambda value: value.__setitem__("last_frame", None)),
            ("scalar", lambda value: value.__setitem__("last_frame", "last-frame.png")),
            ("missing-key", lambda value: value["last_frame"].pop("sha256")),
            ("extra-key", lambda value: value["last_frame"].__setitem__("extra", True)),
            ("nonhex", lambda value: value["last_frame"].__setitem__("sha256", "not-a-sha")),
            ("uppercase", lambda value: value["last_frame"].__setitem__("sha256", "F" * 64)),
            ("digest", lambda value: value["last_frame"].__setitem__("sha256", "f" * 64)),
            (
                "size",
                lambda value: value["last_frame"].__setitem__(
                    "size_bytes", value["last_frame"]["size_bytes"] + 1
                ),
            ),
            ("bool-size", lambda value: value["last_frame"].__setitem__("size_bytes", True)),
            ("mime", lambda value: value["last_frame"].__setitem__("mime_type", "video/mp4")),
            ("escape", lambda value: value["last_frame"].__setitem__("path", "../escape.png")),
            (
                "missing-file",
                lambda value: value["last_frame"].__setitem__(
                    "path", f"runs/{self.package_id}/generation/output/missing.png"
                ),
            ),
            (
                "symlink",
                lambda value: value["last_frame"].__setitem__(
                    "path", f"runs/{self.package_id}/generation/output/linked-last-frame.png"
                ),
            ),
            (
                "wrong-directory",
                lambda value: value.__setitem__("last_frame", {
                    "path": "archive/other-last-frame.png",
                    "sha256": sha(other.read_bytes()),
                    "size_bytes": other.stat().st_size,
                    "mime_type": "image/png",
                }),
            ),
        )
        for name, mutate in mutations:
            with self.subTest(name=name):
                self.completion = copy.deepcopy(original)
                mutate(self.completion)
                self.rewrite_completion()
                with self.assertRaises(MODULE.FreshTargetError):
                    self.validate()
        self.completion = original
        self.rewrite_completion()

    def test_current_completion_qc_requires_exact_last_frame_decode_proof(self):
        original = copy.deepcopy(self.completion)
        for name, mutate in (
            ("decode-false", lambda value: value["qc"].__setitem__("last_frame_decode_passed", False)),
            ("missing", lambda value: value["qc"].pop("last_frame_decode_passed")),
            ("extra", lambda value: value["qc"].__setitem__("unexpected", True)),
        ):
            with self.subTest(name=name):
                self.completion = copy.deepcopy(original)
                mutate(self.completion)
                self.rewrite_completion()
                with self.assertRaises(MODULE.FreshTargetError):
                    self.validate()
        self.completion = original
        self.rewrite_completion()

    def test_current_completion_qc_must_match_rebuilt_media_and_tail_relation(self):
        drifted = self.completion_media_probe(
            self.workspace / self.generated_rel,
            self.workspace / self.last_frame_rel,
            "image/png",
        )
        drifted["duration_seconds"] = MODULE.Decimal("14.500000")
        with mock.patch.object(MODULE, "_completion_media_probe", return_value=drifted):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "ffprobe duration"):
                self.validate()
        with mock.patch.object(
            MODULE,
            "_completion_media_probe",
            side_effect=MODULE.FreshTargetError(
                "completion last-frame image does not match the video final decoded frame"
            ),
        ):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "final decoded frame"):
                self.validate()

    def test_unused_r1_approval_sharing_r2_rights_does_not_poison_provenance(self):
        unused_rel, unused = self.write_unused_shared_rights_approval()
        self.assertEqual(unused["rights_sha256"], self.approval["rights_sha256"])
        self.assertNotEqual(unused["approval_id"], self.approval["approval_id"])
        self.assertNotEqual(unused["nonce"], self.approval["nonce"])

        result = self.validate()

        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertTrue((self.workspace / unused_rel).is_file())

    def test_shared_rights_from_actually_submitted_old_approval_are_blocked(self):
        unused_rel, unused = self.write_historical_shared_rights_approval(
            "archive/r1", self.package_id, shared_rights=True
        )
        old_approval_sha = self.binding(unused_rel)["sha256"]
        receipt = self.historical_submission(
            unused["approval_id"],
            old_approval_sha,
            job_id=unused["job_id"],
            job_digest=unused["job_digest"],
        )
        receipt["human_authorization_sha256"] = sha(
            unused["authorization_text"].encode("utf-8")
        )
        self.write_json(
            "archive/r1/ark-submission-receipt.json",
            receipt,
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "provenance was replayed"):
            self.validate()

    def test_shared_rights_from_actually_completed_old_approval_are_blocked(self):
        unused_rel, unused = self.write_historical_shared_rights_approval(
            "archive/r1",
            self.package_id,
            profile="A3_J2_CURRENT",
            shared_rights=True,
        )
        old_approval_sha = self.binding(unused_rel)["sha256"]
        historical_video = self.write_bytes("archive/r1/generated.mp4", b"historical-video")
        historical_last_frame = self.write_bytes(
            "archive/r1/last-frame.png", b"historical-last-frame"
        )
        receipt = self.historical_completion(
            unused["approval_id"],
            old_approval_sha,
            legacy=True,
            job_id=unused["job_id"],
            job_digest=unused["job_digest"],
        )
        receipt["qc"]["duration_seconds"] = 15.072
        receipt["video"] = {
            "path": "archive/r1/generated.mp4",
            "sha256": sha(historical_video.read_bytes()),
            "size_bytes": historical_video.stat().st_size,
            "mime_type": "video/mp4",
        }
        receipt["last_frame"] = {
            "path": "archive/r1/last-frame.png",
            "sha256": sha(historical_last_frame.read_bytes()),
            "size_bytes": historical_last_frame.stat().st_size,
            "mime_type": "image/png",
        }
        self.write_json(
            "archive/r1/ark-completion-receipt.json",
            receipt,
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "provenance was replayed"):
            self.validate()

    def test_consumed_approval_identity_mismatch_is_refused_for_all_receipt_variants(self):
        mutations = {
            "approval_id": "ark-paid-cross-identity-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "job_id": "cross-identity-job",
            "job_digest": "f" * 64,
        }
        for kind in ("submission", "completion"):
            for legacy in (False, True):
                for field, invalid in mutations.items():
                    with self.subTest(kind=kind, legacy=legacy, field=field):
                        output_dir = f"archive/cross-identity/{kind}-{legacy}-{field}"
                        approval_rel, approval = self.write_historical_shared_rights_approval(
                            output_dir,
                            f"cross-identity-source-{kind}-{legacy}-{field}",
                            legacy=legacy,
                        )
                        factory = (
                            self.historical_submission
                            if kind == "submission"
                            else self.historical_completion
                        )
                        receipt = factory(
                            approval["approval_id"],
                            self.binding(approval_rel)["sha256"],
                            legacy=legacy,
                            job_id=approval["job_id"],
                            job_digest=approval["job_digest"],
                            task_id=self.submission["task_id"],
                        )
                        receipt["local_authorization_threshold_cny"] = approval[
                            "max_amount_cny"
                        ]
                        if kind == "submission" and not legacy:
                            receipt["human_authorization_sha256"] = sha(
                                approval["authorization_text"].encode("utf-8")
                            )
                        if kind == "completion":
                            receipt["max_amount_cny"] = approval["max_amount_cny"]
                            if legacy:
                                receipt["actual_amount_cny"] = 22.68
                            else:
                                governed_job = json.loads(
                                    (self.workspace / approval["job_path"]).read_text()
                                )
                                receipt["locked_dialogue_sha256"] = governed_job[
                                    "locked_dialogue"
                                ]["sha256"]
                        receipt[field] = invalid
                        path = self.write_json(
                            f"{output_dir}/ark-{kind}-receipt.json",
                            receipt,
                        )
                        with self.assertRaisesRegex(
                            MODULE.FreshTargetError, "identity does not match"
                        ):
                            self.validate()
                        path.unlink()

    def test_consumed_approval_threshold_mismatch_is_refused_for_all_receipt_variants(self):
        for kind in ("submission", "completion"):
            for legacy in (False, True):
                with self.subTest(kind=kind, legacy=legacy):
                    output_dir = f"archive/threshold/{kind}-{legacy}"
                    approval_rel, approval = self.write_historical_shared_rights_approval(
                        output_dir,
                        f"threshold-source-{kind}-{legacy}",
                        legacy=legacy,
                    )
                    factory = (
                        self.historical_submission
                        if kind == "submission"
                        else self.historical_completion
                    )
                    receipt = factory(
                        approval["approval_id"],
                        self.binding(approval_rel)["sha256"],
                        legacy=legacy,
                        job_id=approval["job_id"],
                        job_digest=approval["job_digest"],
                        task_id=self.submission["task_id"],
                    )
                    # Numeric equality is insufficient: the receipt must preserve
                    # the approval's exact JSON type as well as its value.
                    receipt["local_authorization_threshold_cny"] = float(
                        approval["max_amount_cny"]
                    )
                    if kind == "submission" and not legacy:
                        receipt["human_authorization_sha256"] = sha(
                            approval["authorization_text"].encode("utf-8")
                        )
                    if kind == "completion":
                        receipt["max_amount_cny"] = receipt[
                            "local_authorization_threshold_cny"
                        ]
                        if legacy:
                            receipt["actual_amount_cny"] = 22.68
                        else:
                            governed_job = json.loads(
                                (self.workspace / approval["job_path"]).read_text()
                            )
                            receipt["locked_dialogue_sha256"] = governed_job[
                                "locked_dialogue"
                            ]["sha256"]
                    path = self.write_json(
                        f"{output_dir}/ark-{kind}-receipt.json", receipt
                    )
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "threshold"):
                        self.validate()
                    path.unlink()

    def test_current_submission_human_binding_must_match_consumed_approval(self):
        for field, invalid in (
            ("human_authorized_at", self.submitted_at),
            ("human_authorization_sha256", "f" * 64),
        ):
            with self.subTest(field=field):
                output_dir = f"archive/human/{field}"
                approval_rel, approval = self.write_historical_shared_rights_approval(
                    output_dir, f"human-binding-{field}"
                )
                receipt = self.historical_submission(
                    approval["approval_id"],
                    self.binding(approval_rel)["sha256"],
                    job_id=approval["job_id"],
                    job_digest=approval["job_digest"],
                    task_id=self.submission["task_id"],
                )
                receipt["human_authorization_sha256"] = sha(
                    approval["authorization_text"].encode("utf-8")
                )
                receipt[field] = invalid
                path = self.write_json(
                    f"{output_dir}/ark-submission-receipt.json", receipt
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "human authorization"):
                    self.validate()
                path.unlink()

    def test_all_receipts_sharing_consumed_digest_must_share_execution_identity(self):
        approval_digest = self.binding(self.approval_rel)["sha256"]
        first = self.historical_submission(
            self.approval["approval_id"],
            approval_digest,
            job_id=self.approval["job_id"],
            job_digest=self.approval["job_digest"],
            task_id=self.submission["task_id"],
        )
        second = self.historical_submission(
            self.approval["approval_id"],
            approval_digest,
            job_id=self.approval["job_id"],
            job_digest=self.approval["job_digest"],
            task_id="cgt-cross-digest-other-task",
        )
        first_path = self.write_json(
            "archive/same-digest-a/ark-submission-receipt.json", first
        )
        second_path = self.write_json(
            "archive/same-digest-b/ark-submission-receipt.json", second
        )
        with self.assertRaisesRegex(MODULE.FreshTargetError, "execution identity"):
            self.validate()
        first_path.unlink()
        second_path.unlink()

    def test_all_completions_sharing_consumed_digest_must_share_output_identity(self):
        approval_digest = self.binding(self.approval_rel)["sha256"]
        completions = []
        for legacy in (False, False):
            receipt = self.historical_completion(
                self.approval["approval_id"],
                approval_digest,
                legacy=legacy,
                job_id=self.approval["job_id"],
                job_digest=self.approval["job_digest"],
                task_id=self.submission["task_id"],
            )
            completions.append(receipt)
        completions[1]["video"]["sha256"] = "f" * 64
        paths = [
            self.write_json(
                f"archive/output-identity-{index}/ark-completion-receipt.json", receipt
            )
            for index, receipt in enumerate(completions)
        ]
        with self.assertRaisesRegex(MODULE.FreshTargetError, "output identity"):
            self.validate()
        for path in paths:
            path.unlink()

    def test_historical_completion_media_directory_must_match_consumed_approval(self):
        other_last_frame = self.write_bytes(
            "archive/other-output/last-frame.png", b"wrong-output-last-frame"
        )
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                output_dir = f"archive/media-dir/{legacy}"
                approval_rel, approval = self.write_historical_shared_rights_approval(
                    output_dir, f"media-dir-source-{legacy}", legacy=legacy
                )
                video = self.write_bytes(f"{output_dir}/generated.mp4", b"historical-video")
                receipt = self.historical_completion(
                    approval["approval_id"],
                    self.binding(approval_rel)["sha256"],
                    legacy=legacy,
                    job_id=approval["job_id"],
                    job_digest=approval["job_digest"],
                    task_id=self.submission["task_id"],
                )
                receipt["local_authorization_threshold_cny"] = approval[
                    "max_amount_cny"
                ]
                receipt["max_amount_cny"] = approval["max_amount_cny"]
                if legacy:
                    receipt["actual_amount_cny"] = 22.68
                else:
                    governed_job = json.loads(
                        (self.workspace / approval["job_path"]).read_text()
                    )
                    receipt["locked_dialogue_sha256"] = governed_job[
                        "locked_dialogue"
                    ]["sha256"]
                receipt["video"] = {
                    "path": f"{output_dir}/generated.mp4",
                    "sha256": sha(video.read_bytes()),
                    "size_bytes": video.stat().st_size,
                    "mime_type": "video/mp4",
                }
                receipt["last_frame"] = {
                    "path": "archive/other-output/last-frame.png",
                    "sha256": sha(other_last_frame.read_bytes()),
                    "size_bytes": other_last_frame.stat().st_size,
                    "mime_type": "image/png",
                }
                path = self.write_json(
                    f"{output_dir}/ark-completion-receipt.json", receipt
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "media directory"):
                    self.validate()
                path.unlink()

    def test_historical_submission_must_be_inside_consumed_approval_window(self):
        for legacy in (False, True):
            for boundary in ("before", "expired"):
                with self.subTest(legacy=legacy, boundary=boundary):
                    output_dir = f"archive/window/{legacy}-{boundary}"
                    unused_rel, unused = self.write_historical_shared_rights_approval(
                        output_dir,
                        f"historical-window-{legacy}-{boundary}",
                        legacy=legacy,
                    )
                    receipt = self.historical_submission(
                        unused["approval_id"],
                        self.binding(unused_rel)["sha256"],
                        legacy=legacy,
                        job_id=unused["job_id"],
                        job_digest=unused["job_digest"],
                    )
                    receipt["local_authorization_threshold_cny"] = unused[
                        "max_amount_cny"
                    ]
                    if not legacy:
                        receipt["human_authorization_sha256"] = sha(
                            unused["authorization_text"].encode("utf-8")
                        )
                    receipt["submitted_at"] = (
                        self.iso(self.now - timedelta(minutes=7))
                        if boundary == "before"
                        else unused["expires_at"]
                    )
                    path = self.write_json(
                        f"{output_dir}/ark-submission-receipt.json", receipt
                    )
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "approval window"):
                        self.validate()
                    path.unlink()

    def test_historical_completion_must_not_predate_digest_bound_submission(self):
        for submission_legacy, completion_legacy in (
            (True, True),
            (False, True),
            (False, False),
        ):
            with self.subTest(
                submission_legacy=submission_legacy,
                completion_legacy=completion_legacy,
            ):
                suffix = f"{submission_legacy}-{completion_legacy}"
                output_dir = f"archive/chronology/{suffix}"
                unused_rel, unused = self.write_historical_shared_rights_approval(
                    output_dir,
                    f"historical-chronology-{suffix}",
                    legacy=submission_legacy,
                    profile=(
                        "A2_J1_LEGACY_15S"
                        if submission_legacy
                        else "A3_J2_CURRENT"
                        if completion_legacy
                        else "A4_J3_CURRENT"
                    ),
                )
                approval_digest = self.binding(unused_rel)["sha256"]
                submission = self.historical_submission(
                    unused["approval_id"],
                    approval_digest,
                    legacy=submission_legacy,
                    job_id=unused["job_id"],
                    job_digest=unused["job_digest"],
                )
                submission["local_authorization_threshold_cny"] = unused[
                    "max_amount_cny"
                ]
                if not submission_legacy:
                    submission["human_authorization_sha256"] = sha(
                        unused["authorization_text"].encode("utf-8")
                    )
                completion = self.historical_completion(
                    unused["approval_id"],
                    approval_digest,
                    legacy=completion_legacy,
                    job_id=unused["job_id"],
                    job_digest=unused["job_digest"],
                )
                completion["local_authorization_threshold_cny"] = unused[
                    "max_amount_cny"
                ]
                completion["max_amount_cny"] = unused["max_amount_cny"]
                if submission_legacy:
                    completion["actual_amount_cny"] = 22.68
                if not completion_legacy:
                    governed_job = json.loads(
                        (self.workspace / unused["job_path"]).read_text()
                    )
                    completion["locked_dialogue_sha256"] = governed_job[
                        "locked_dialogue"
                    ]["sha256"]
                completion["checked_at"] = self.iso(self.now - timedelta(minutes=5))
                video = self.write_bytes(f"{output_dir}/generated.mp4", b"chronology-video")
                last_frame = self.write_bytes(
                    f"{output_dir}/last-frame.png", b"chronology-last-frame"
                )
                completion["video"] = {
                    "path": f"{output_dir}/generated.mp4",
                    "sha256": sha(video.read_bytes()),
                    "size_bytes": video.stat().st_size,
                    "mime_type": "video/mp4",
                }
                completion["last_frame"] = {
                    "path": f"{output_dir}/last-frame.png",
                    "sha256": sha(last_frame.read_bytes()),
                    "size_bytes": last_frame.stat().st_size,
                    "mime_type": "image/png",
                }
                submission_path = self.write_json(
                    f"{output_dir}/ark-submission-receipt.json", submission
                )
                completion_path = self.write_json(
                    f"{output_dir}/ark-completion-receipt.json", completion
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "predates.*submission"):
                    self.validate()
                submission_path.unlink()
                completion_path.unlink()

    def test_all_strict_consumed_profile_and_receipt_combinations_are_accepted(self):
        cases = (
            ("A1_J1_LEGACY_20S", True, True),
            ("A2_J1_LEGACY_15S", True, True),
            ("A3_J2_CURRENT", False, True),
            ("A4_J3_CURRENT", False, False),
        )
        for profile, submission_legacy, completion_legacy in cases:
            with self.subTest(profile=profile):
                pair = self.write_historical_consumed_pair(
                    f"archive/profiles/{profile}",
                    f"historical-{profile.lower().replace('_', '-')}",
                    profile,
                    submission_legacy=submission_legacy,
                    completion_legacy=completion_legacy,
                )
                result = self.validate()
                self.assertEqual(result["status"], "VALIDATED_PREVIEW")
                pair["submission_path"].unlink()
                pair["completion_path"].unlink()

    def test_historical_completion_duration_is_bound_to_actual_media_and_job_profile(self):
        cases = (
            ("A1_J1_LEGACY_20S", True, True, 15.072),
            ("A2_J1_LEGACY_15S", True, True, 20.064),
            ("A3_J2_CURRENT", False, True, 20.064),
            ("A4_J3_CURRENT", False, False, 14.5),
        )
        for profile, submission_legacy, completion_legacy, wrong_duration in cases:
            with self.subTest(profile=profile, relation="declared-vs-actual"):
                pair = self.write_historical_consumed_pair(
                    f"archive/duration/{profile}",
                    f"historical-duration-{profile.lower().replace('_', '-')}",
                    profile,
                    submission_legacy=submission_legacy,
                    completion_legacy=completion_legacy,
                )
                pair["completion"]["qc"]["duration_seconds"] = wrong_duration
                self.write_json(
                    pair["completion_path"].relative_to(self.workspace).as_posix(),
                    pair["completion"],
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "ffprobe duration"):
                    self.validate()
                pair["submission_path"].unlink()
                pair["completion_path"].unlink()

        pair = self.write_historical_consumed_pair(
            "archive/duration/self-consistent-wrong-profile",
            "historical-duration-self-consistent-wrong-profile",
            "A3_J2_CURRENT",
            submission_legacy=False,
            completion_legacy=True,
        )
        pair["completion"]["qc"]["duration_seconds"] = 20.0
        self.write_json(
            pair["completion_path"].relative_to(self.workspace).as_posix(), pair["completion"]
        )
        wrong_actual = self.completion_media_probe(
            self.workspace / pair["completion"]["video"]["path"],
            self.workspace / pair["completion"]["last_frame"]["path"],
            pair["completion"]["last_frame"]["mime_type"],
        )
        wrong_actual["duration_seconds"] = MODULE.Decimal("20.0")
        current_actual = self.completion_media_probe(
            self.workspace / self.generated_rel,
            self.workspace / self.last_frame_rel,
            self.completion["last_frame"]["mime_type"],
        )

        def profile_drift_probe(video_path, _last_frame_path, _mime_type, **_bindings):
            return current_actual if video_path == self.workspace / self.generated_rel else wrong_actual

        with mock.patch.object(
            MODULE, "_completion_media_probe", side_effect=profile_drift_probe
        ):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "governed job profile"):
                self.validate()
        pair["submission_path"].unlink()
        pair["completion_path"].unlink()

    def test_historical_completion_video_must_exist_and_decode_as_bound_mp4(self):
        pair = self.write_historical_consumed_pair(
            "archive/media/missing-video",
            "historical-missing-video",
            "A3_J2_CURRENT",
            submission_legacy=False,
            completion_legacy=True,
        )
        video_path = self.workspace / pair["completion"]["video"]["path"]
        video_path.unlink()
        pair["completion"]["video"].update({"sha256": "0" * 64, "size_bytes": 123})
        self.write_json(
            pair["completion_path"].relative_to(self.workspace).as_posix(), pair["completion"]
        )
        with self.assertRaises(MODULE.FreshTargetError):
            self.validate()

        video_path.write_bytes(b"not-an-mp4")
        pair["completion"]["video"].update({
            "sha256": sha(video_path.read_bytes()),
            "size_bytes": video_path.stat().st_size,
        })
        self.write_json(
            pair["completion_path"].relative_to(self.workspace).as_posix(), pair["completion"]
        )
        with mock.patch.object(
            MODULE, "_completion_media_probe", side_effect=REAL_COMPLETION_MEDIA_PROBE
        ):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "MP4"):
                self.validate()
        pair["submission_path"].unlink()
        pair["completion_path"].unlink()

    def test_historical_completion_last_frame_relation_failure_is_refused(self):
        pair = self.write_historical_consumed_pair(
            "archive/media/wrong-last-frame",
            "historical-wrong-last-frame",
            "A3_J2_CURRENT",
            submission_legacy=False,
            completion_legacy=True,
        )
        with mock.patch.object(
            MODULE,
            "_completion_media_probe",
            side_effect=MODULE.FreshTargetError(
                "completion last-frame image does not match the video final decoded frame"
            ),
        ):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "final decoded frame"):
                self.validate()
        pair["submission_path"].unlink()
        pair["completion_path"].unlink()

    def test_s1_submission_with_c2_completion_is_refused(self):
        pair = self.write_historical_consumed_pair(
            "archive/profile-hybrid/s1-c2",
            "historical-s1-c2-hybrid",
            "A2_J1_LEGACY_15S",
            submission_legacy=True,
            completion_legacy=False,
        )
        with self.assertRaises(MODULE.FreshTargetError):
            self.validate()
        pair["submission_path"].unlink()
        pair["completion_path"].unlink()

    def test_strict_consumed_approval_fields_fail_closed(self):
        cases = {
            "arbitrary-self-consistent-authorization": lambda value: value.__setitem__(
                "authorization_text", "I approve anything at any cost."
            ),
            "missing-authorization-clause": lambda value: value.__setitem__(
                "authorization_text", value["authorization_text"].replace("SINGLE_USE；", "")
            ),
            "wrong-job-in-authorization": lambda value: value.__setitem__(
                "authorization_text", value["authorization_text"].replace(
                    value["job_id"], "other-governed-job", 1
                )
            ),
            "wrong-digest-in-authorization": lambda value: value.__setitem__(
                "authorization_text", value["authorization_text"].replace(
                    value["job_digest"], "f" * 64, 1
                )
            ),
            "wrong-model-in-authorization": lambda value: value.__setitem__(
                "authorization_text", value["authorization_text"].replace(
                    MODULE.EXPECTED_MODEL, "untrusted-model", 1
                )
            ),
            "wrong-amount-in-authorization": lambda value: value.__setitem__(
                "authorization_text", value["authorization_text"].replace("16元", "99元", 1)
            ),
            "model": lambda value: value.__setitem__("model", "untrusted-model"),
            "resolution": lambda value: value.__setitem__("resolution", "4k"),
            "ratio": lambda value: value.__setitem__("ratio", "1:1"),
            "duration-bool": lambda value: value.__setitem__("duration_seconds", True),
            "character-name": lambda value: value.__setitem__("character_name", "任意人"),
            "character-revision": lambda value: value.__setitem__(
                "character_catalog_revision", "e" * 64
            ),
            "missing-job": lambda value: value.__setitem__(
                "job_path", "archive/missing-authority-job.json"
            ),
            "docs-digest": lambda value: value.__setitem__("docs_index_sha256", "e" * 64),
            "rights-digest": lambda value: value.__setitem__("rights_sha256", "e" * 64),
            "max-amount": lambda value: value.__setitem__("max_amount_cny", 17),
            "price-time": lambda value: value.__setitem__("price_verified_at", "not-a-time"),
            "unit-price": lambda value: value.__setitem__(
                "unit_price_per_million_tokens", "free"
            ),
            "pricing-url": lambda value: value.__setitem__(
                "pricing_source_url", "https://example.invalid/pricing"
            ),
            "extended-expiry": lambda value: value.__setitem__(
                "expires_at", self.iso(self.now + timedelta(days=3650))
            ),
        }
        for name, mutate in cases.items():
            with self.subTest(name=name):
                pair = self.write_historical_consumed_pair(
                    f"archive/approval-attacks/{name}",
                    f"historical-approval-attack-{name}",
                    "A4_J3_CURRENT",
                    submission_legacy=False,
                    completion_legacy=False,
                )
                pair["completion_path"].unlink()
                approval = copy.deepcopy(pair["approval"])
                mutate(approval)
                self.write_json(pair["approval_rel"], approval)
                submission = copy.deepcopy(pair["submission"])
                submission["approval_digest"] = self.binding(pair["approval_rel"])["sha256"]
                submission["human_authorization_sha256"] = sha(
                    str(approval["authorization_text"]).encode("utf-8")
                )
                self.write_json(
                    pair["submission_path"].relative_to(self.workspace).as_posix(), submission
                )
                with self.assertRaisesRegex(
                    MODULE.FreshTargetError, "consumed Ark paid approval is invalid"
                ):
                    self.validate()
                pair["submission_path"].unlink()

    def test_rehashed_authority_chain_drift_is_refused(self):
        def settings_mutator(field, invalid):
            def mutate(job, approval, docs, status, rights):
                job["settings"][field] = invalid
                approval[field] = invalid
                docs["verified_facts"][field] = invalid
            return mutate

        def unit_price_mutator(job, approval, docs, status, rights):
            job["cost"]["unit_price_per_million_tokens"] = "free"
            approval["unit_price_per_million_tokens"] = "free"
            docs["verified_facts"]["price_cny_per_million_tokens"] = "free"

        def docs_fact_mutator(job, approval, docs, status, rights):
            docs["verified_facts"]["input_video_seconds"] = 1

        def docs_captured_mutator(job, approval, docs, status, rights):
            docs["captured_at"] = self.rights_at

        def status_capability_mutator(job, approval, docs, status, rights):
            status["credential_configured"] = False

        def status_time_mutator(job, approval, docs, status, rights):
            status["captured_at"] = self.iso(self.now + timedelta(minutes=1))

        def rights_text_mutator(job, approval, docs, status, rights):
            rights["authorization_text"] = "arbitrary rights text"
            rights["authorization_sha256"] = sha(
                rights["authorization_text"].encode("utf-8")
            )

        def rights_time_mutator(job, approval, docs, status, rights):
            rights["confirmed_at"] = self.iso(self.now + timedelta(minutes=1))

        def character_mutator(job, approval, docs, status, rights):
            revision = "e" * 64
            job["character_binding"]["character_name"] = "任意人"
            job["character_binding"]["catalog_revision"] = revision
            approval["character_name"] = "任意人"
            approval["character_catalog_revision"] = revision
            status["character_name"] = "任意人"
            status["catalog_revision"] = revision
            rights["character_name"] = "任意人"
            rights_text = MODULE._expected_rights_authorization_text(
                job["job_id"], "V1", "任意人"
            )
            rights["authorization_text"] = rights_text
            rights["authorization_sha256"] = sha(rights_text.encode("utf-8"))

        def job_approval_mutator(job, approval, docs, status, rights):
            job["approval"] = {"status": "READY", "approval_id": None}

        def job_extra_key_mutator(job, approval, docs, status, rights):
            job["unexpected"] = True

        def docs_extra_key_mutator(job, approval, docs, status, rights):
            docs["unexpected"] = True

        def status_extra_key_mutator(job, approval, docs, status, rights):
            status["unexpected"] = True

        def rights_extra_key_mutator(job, approval, docs, status, rights):
            rights["unexpected"] = True

        cases = {
            "model": settings_mutator("model", "untrusted-model"),
            "resolution": settings_mutator("resolution", "4k"),
            "ratio": settings_mutator("ratio", "1:1"),
            "duration-bool": settings_mutator("duration_seconds", True),
            "unit-price": unit_price_mutator,
            "docs-fact": docs_fact_mutator,
            "docs-captured": docs_captured_mutator,
            "status-capability": status_capability_mutator,
            "status-time": status_time_mutator,
            "rights-text": rights_text_mutator,
            "rights-time": rights_time_mutator,
            "character": character_mutator,
            "job-approval": job_approval_mutator,
            "job-extra-key": job_extra_key_mutator,
            "docs-extra-key": docs_extra_key_mutator,
            "status-extra-key": status_extra_key_mutator,
            "rights-extra-key": rights_extra_key_mutator,
        }
        for name, mutate in cases.items():
            with self.subTest(name=name):
                pair = self.write_historical_consumed_pair(
                    f"archive/chain-attacks/{name}",
                    f"historical-chain-attack-{name}",
                    "A4_J3_CURRENT",
                    submission_legacy=False,
                    completion_legacy=False,
                )
                pair["completion_path"].unlink()
                approval = copy.deepcopy(pair["approval"])
                job_path = self.workspace / approval["job_path"]
                job = json.loads(job_path.read_text())
                docs_path = job_path.parent / job["docs_snapshot"]["index_path"]
                status_path = job_path.parent / job["character_binding"]["status_path"]
                rights_path = job_path.parent / job["rights_attestation"]["path"]
                docs = json.loads(docs_path.read_text())
                status = json.loads(status_path.read_text())
                rights = json.loads(rights_path.read_text())
                mutate(job, approval, docs, status, rights)
                docs_path.write_bytes(
                    (json.dumps(docs, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                )
                status_path.write_bytes(
                    (json.dumps(status, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                )
                rights_path.write_bytes(
                    (json.dumps(rights, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                )
                job["docs_snapshot"]["index_sha256"] = sha(docs_path.read_bytes())
                job["character_binding"]["status_sha256"] = sha(status_path.read_bytes())
                job["rights_attestation"]["sha256"] = sha(rights_path.read_bytes())
                approval["docs_index_sha256"] = job["docs_snapshot"]["index_sha256"]
                approval["rights_sha256"] = job["rights_attestation"]["sha256"]
                job_path.write_bytes(
                    (json.dumps(job, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                )
                job_digest = MODULE._canonical_digest(job)
                approval["job_digest"] = job_digest
                approval["approval_id"] = f"ark-paid-{job_digest[:32]}"
                approval["authorization_text"] = MODULE._expected_paid_authorization_text(
                    job["job_id"], job_digest
                )
                self.write_json(pair["approval_rel"], approval)
                submission = copy.deepcopy(pair["submission"])
                submission.update({
                    "approval_id": approval["approval_id"],
                    "approval_digest": self.binding(pair["approval_rel"])["sha256"],
                    "job_digest": job_digest,
                    "human_authorization_sha256": sha(
                        approval["authorization_text"].encode("utf-8")
                    ),
                })
                self.write_json(
                    pair["submission_path"].relative_to(self.workspace).as_posix(), submission
                )
                with self.assertRaisesRegex(
                    MODULE.FreshTargetError, "consumed Ark paid approval is invalid"
                ):
                    self.validate()
                pair["submission_path"].unlink()

    def test_strict_consumed_profile_is_filename_key_order_and_mtime_neutral(self):
        pair = self.write_historical_consumed_pair(
            "archive/profile-neutral/moved-output",
            "historical-profile-neutral",
            "A4_J3_CURRENT",
            submission_legacy=False,
            completion_legacy=False,
        )
        approval = copy.deepcopy(pair["approval"])
        old_job_path = self.workspace / approval["job_path"]
        job = json.loads(old_job_path.read_text())
        renamed_job_path = old_job_path.with_name("renamed-governed-job.json")
        renamed_job_path.write_bytes(
            (json.dumps(job, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode(
                "utf-8"
            )
        )
        old_job_path.unlink()
        approval["job_path"] = renamed_job_path.relative_to(self.workspace).as_posix()
        self.write_json(pair["approval_rel"], approval)
        approval_digest = self.binding(pair["approval_rel"])["sha256"]
        for key in ("submission", "completion"):
            receipt = copy.deepcopy(pair[key])
            receipt["approval_digest"] = approval_digest
            self.write_json(
                pair[f"{key}_path"].relative_to(self.workspace).as_posix(), receipt
            )
        for path in (
            renamed_job_path,
            self.workspace / pair["approval_rel"],
            pair["submission_path"],
            pair["completion_path"],
        ):
            os.utime(path, (1_700_000_000, 1_700_000_000))
        result = self.validate()
        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        pair["submission_path"].unlink()
        pair["completion_path"].unlink()

    def test_historical_submission_missing_approval_digest_is_refused_for_both_exact_variants(self):
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                receipt = self.historical_submission("ark-paid-missing-digest", "3" * 64, legacy=legacy)
                receipt.pop("approval_digest")
                path = self.write_json(
                    "archive/digest/ark-submission-receipt.json", receipt
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "exact variant"):
                    self.validate()
                path.unlink()

    def test_historical_submission_nonhex_approval_digest_is_refused_for_both_exact_variants(self):
        for legacy in (False, True):
            for invalid_digest in ("not-a-sha256", "A" * 64):
                with self.subTest(legacy=legacy, invalid_digest=invalid_digest[:8]):
                    receipt = self.historical_submission(
                        "ark-paid-nonhex-digest", invalid_digest, legacy=legacy
                    )
                    path = self.write_json(
                        "archive/digest/ark-submission-receipt.json", receipt
                    )
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "approval_digest must be 64"):
                        self.validate()
                    path.unlink()

    def test_historical_completion_missing_approval_digest_is_refused_for_both_exact_variants(self):
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                receipt = self.historical_completion("ark-paid-missing-digest", "4" * 64, legacy=legacy)
                receipt.pop("approval_digest")
                path = self.write_json(
                    "archive/digest/ark-completion-receipt.json", receipt
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "exact variant"):
                    self.validate()
                path.unlink()

    def test_historical_completion_nonhex_approval_digest_is_refused_for_both_exact_variants(self):
        for legacy in (False, True):
            for invalid_digest in ("not-a-sha256", "B" * 64):
                with self.subTest(legacy=legacy, invalid_digest=invalid_digest[:8]):
                    receipt = self.historical_completion(
                        "ark-paid-nonhex-digest", invalid_digest, legacy=legacy
                    )
                    path = self.write_json(
                        "archive/digest/ark-completion-receipt.json", receipt
                    )
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "approval_digest must be 64"):
                        self.validate()
                    path.unlink()

    def test_historical_receipt_schema_and_unknown_key_variants_are_refused(self):
        cases = [
            ("submission", self.historical_submission("ark-paid-bad-schema", "5" * 64), "schema_version", "unknown"),
            ("completion", self.historical_completion("ark-paid-bad-schema", "6" * 64), "schema_version", "unknown"),
            ("submission", self.historical_submission("ark-paid-extra-key", "7" * 64, legacy=True), "unexpected", True),
            ("completion", self.historical_completion("ark-paid-extra-key", "8" * 64, legacy=True), "unexpected", True),
        ]
        for kind, receipt, key, value in cases:
            with self.subTest(kind=kind, key=key):
                receipt[key] = value
                path = self.write_json(f"archive/variant/ark-{kind}-receipt.json", receipt)
                expected = "schema_version" if key == "schema_version" else "exact variant"
                with self.assertRaisesRegex(MODULE.FreshTargetError, expected):
                    self.validate()
                path.unlink()

    def test_historical_receipt_duplicate_json_key_is_refused_before_consumption(self):
        for kind, receipt in (
            ("submission", self.historical_submission("ark-paid-duplicate-key", "9" * 64)),
            ("completion", self.historical_completion("ark-paid-duplicate-key", "a" * 64)),
        ):
            with self.subTest(kind=kind):
                raw = json.dumps(receipt, ensure_ascii=False, separators=(",", ":"))
                duplicate = '{"approval_digest":"' + ("b" * 64) + '",' + raw[1:]
                path = self.write_bytes(
                    f"archive/duplicate/ark-{kind}-receipt.json", duplicate.encode("utf-8")
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "duplicate key 'approval_digest'"):
                    self.validate()
                path.unlink()

    def test_historical_receipt_semantic_values_fail_closed(self):
        submission_mutations = {
            "provider": "other-provider",
            "state": "FAILED",
            "http_status": 201,
            "outcome_code": "UNKNOWN",
            "paid_post_attempts": 2,
            "automatic_post_retries": 1,
            "local_authorization_threshold_cny": 25,
            "governance_external_paid_generation_enabled": True,
            "authorization_basis": "STANDING_PERMISSION",
            "approval_channel": "other-channel",
        }
        for key, value in submission_mutations.items():
            with self.subTest(kind="submission", key=key):
                receipt = self.historical_submission("ark-paid-bad-semantic", "c" * 64)
                receipt[key] = value
                path = self.write_json("archive/semantic/ark-submission-receipt.json", receipt)
                with self.assertRaises(MODULE.FreshTargetError):
                    self.validate()
                path.unlink()

        for legacy in (False, True):
            for key, value in {
                "provider": "other-provider",
                "state": "FAILED",
                "outcome_code": "UNKNOWN",
                "paid_post_attempts": 2,
                "automatic_post_retries": 1,
            }.items():
                with self.subTest(kind="completion", legacy=legacy, key=key):
                    receipt = self.historical_completion(
                        "ark-paid-bad-semantic", "d" * 64, legacy=legacy
                    )
                    receipt[key] = value
                    path = self.write_json("archive/semantic/ark-completion-receipt.json", receipt)
                    with self.assertRaises(MODULE.FreshTargetError):
                        self.validate()
                    path.unlink()

    def test_historical_completion_nested_bindings_are_exact_and_typed(self):
        mutations = (
            lambda value: value["usage"].__setitem__("extra", 1),
            lambda value: value["video"].pop("sha256"),
            lambda value: value["last_frame"].__setitem__("extra", True),
            lambda value: value["last_frame"].pop("sha256"),
            lambda value: value["last_frame"].__setitem__("sha256", "f" * 64),
            lambda value: value["last_frame"].__setitem__("size_bytes", True),
            lambda value: value["last_frame"].__setitem__("mime_type", "video/mp4"),
            lambda value: value["last_frame"].__setitem__("path", "archive/missing.png"),
            lambda value: value["qc"].__setitem__("extra", True),
            lambda value: value["video"].__setitem__("size_bytes", True),
        )
        for legacy in (False, True):
            for index, mutate in enumerate(mutations):
                with self.subTest(legacy=legacy, index=index):
                    receipt = self.historical_completion(
                        "ark-paid-bad-nested", "e" * 64, legacy=legacy
                    )
                    mutate(receipt)
                    path = self.write_json("archive/nested/ark-completion-receipt.json", receipt)
                    with self.assertRaises(MODULE.FreshTargetError):
                        self.validate()
                    path.unlink()

    def test_historical_completion_last_frame_null_or_scalar_is_refused_for_both_variants(self):
        for legacy in (False, True):
            for invalid in (None, "last-frame.png"):
                with self.subTest(legacy=legacy, invalid=invalid):
                    receipt = self.historical_completion(
                        "ark-paid-invalid-last-frame", "e" * 64, legacy=legacy
                    )
                    receipt["last_frame"] = invalid
                    path = self.write_json(
                        "archive/last-frame/ark-completion-receipt.json", receipt
                    )
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "last_frame keys mismatch"):
                        self.validate()
                    path.unlink()

    def test_historical_completion_last_frame_symlink_is_refused_for_both_variants(self):
        link = self.workspace / "archive/last-frame/linked.png"
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(self.workspace / self.last_frame_rel)
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                receipt = self.historical_completion(
                    "ark-paid-symlink-last-frame", "e" * 64, legacy=legacy
                )
                receipt["last_frame"].update({
                    "path": "archive/last-frame/linked.png",
                    "sha256": self.binding(self.last_frame_rel)["sha256"],
                })
                path = self.write_json(
                    "archive/symlink/ark-completion-receipt.json", receipt
                )
                with self.assertRaisesRegex(MODULE.FreshTargetError, "symlink"):
                    self.validate()
                path.unlink()

    def test_historical_submission_completion_pair_binding_must_match(self):
        approval_digest = self.binding(self.approval_rel)["sha256"]
        submission = self.historical_submission(
            self.approval["approval_id"],
            approval_digest,
            job_id=self.approval["job_id"],
            job_digest=self.approval["job_digest"],
            task_id=self.submission["task_id"],
        )
        completion = self.historical_completion(
            self.approval["approval_id"],
            approval_digest,
            legacy=True,
            job_id=self.approval["job_id"],
            job_digest=self.approval["job_digest"],
            task_id=self.submission["task_id"],
        )
        completion["task_id"] = "cgt-historical-other-task"
        self.write_json("archive/pair/ark-submission-receipt.json", submission)
        self.write_json("archive/pair/ark-completion-receipt.json", completion)

        with self.assertRaisesRegex(MODULE.FreshTargetError, "pair binding is inconsistent"):
            self.validate()

    def test_historical_submission_completion_pair_threshold_must_match(self):
        approval_digest = self.binding(self.approval_rel)["sha256"]
        submission = self.historical_submission(
            self.approval["approval_id"], approval_digest
        )
        completion = self.historical_completion(
            self.approval["approval_id"], approval_digest, legacy=True,
            job_digest="1" * 64,
        )
        completion["local_authorization_threshold_cny"] = 25
        completion["max_amount_cny"] = 25
        self.write_json("archive/pair-threshold/ark-submission-receipt.json", submission)
        self.write_json("archive/pair-threshold/ark-completion-receipt.json", completion)

        with self.assertRaisesRegex(MODULE.FreshTargetError, "pair binding is inconsistent"):
            self.validate()

    def test_submitted_old_approval_missing_its_bound_file_is_refused(self):
        self.write_json(
            "archive/missing-submission/ark-submission-receipt.json",
            self.historical_submission("ark-paid-missing-submission", "4" * 64),
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "resolve to exactly one"):
            self.validate()

    def test_completed_old_approval_missing_its_bound_file_is_refused(self):
        self.write_json(
            "archive/missing-completion/ark-completion-receipt.json",
            self.historical_completion("ark-paid-missing-completion", "6" * 64),
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "resolve to exactly one"):
            self.validate()

    def test_consumed_old_approval_with_malformed_bound_file_is_refused(self):
        malformed_rel = "approved/ark-paid-malformed-consumed.json"
        malformed = self.write_bytes(malformed_rel, b'{"schema_version":"ark-paid-approval.v1"')
        self.write_json(
            "archive/malformed/ark-submission-receipt.json",
            self.historical_submission(
                "ark-paid-malformed-consumed", sha(malformed.read_bytes()), legacy=True
            ),
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "consumed Ark paid approval is invalid"):
            self.validate()

    def test_consumed_old_approval_with_ambiguous_exact_copies_is_refused(self):
        unused_rel, unused = self.write_unused_shared_rights_approval()
        raw = (self.workspace / unused_rel).read_bytes()
        self.write_bytes("approved/ark-paid-ambiguous-consumed-copy.json", raw)
        self.write_json(
            "archive/ambiguous/ark-submission-receipt.json",
            self.historical_submission(unused["approval_id"], sha(raw)),
        )

        with self.assertRaisesRegex(MODULE.FreshTargetError, "resolve to exactly one"):
            self.validate()

    def test_unused_approval_duplicate_id_is_still_blocked_globally(self):
        unused_rel, unused = self.write_unused_shared_rights_approval()
        unused["approval_id"] = self.approval["approval_id"]
        self.write_json(unused_rel, unused)

        with self.assertRaisesRegex(MODULE.FreshTargetError, "provenance was replayed"):
            self.validate()

    def test_unused_approval_duplicate_nonce_is_still_blocked_globally(self):
        unused_rel, unused = self.write_unused_shared_rights_approval()
        unused["nonce"] = self.approval["nonce"]
        self.write_json(unused_rel, unused)

        with self.assertRaisesRegex(MODULE.FreshTargetError, "provenance was replayed"):
            self.validate()

    def test_exact_approval_file_copy_digest_is_still_blocked_globally(self):
        copy_rel = f"approved/ark-paid-{self.package_id}-exact-copy.json"
        self.write_bytes(copy_rel, (self.workspace / self.approval_rel).read_bytes())
        evidence = MODULE._previous_generation_and_video_evidence(
            self.workspace,
            [],
            exclude_completion=(self.workspace / self.completion_rel).resolve(),
            exclude_submission=(self.workspace / self.submission_rel).resolve(),
            exclude_approval=(self.workspace / self.approval_rel).resolve(),
            exclude_rights=(self.workspace / self.rights_rel).resolve(),
        )
        self.assertIn(self.binding(self.approval_rel)["sha256"], evidence[5])

        with self.assertRaisesRegex(MODULE.FreshTargetError, "provenance was replayed"):
            self.validate()

    def test_old_task_bound_rights_allow_fresh_registration_replay(self):
        delayed_now = self.now + timedelta(hours=25)
        self.retime_completion_and_replay(
            completion=delayed_now - timedelta(hours=23, minutes=30),
            lineage=delayed_now - timedelta(hours=23),
            decode=delayed_now - timedelta(hours=22, minutes=30),
            checked=delayed_now - timedelta(minutes=1),
            recorded=delayed_now,
        )

        result = self.validate_at(delayed_now)

        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertGreater(
            MODULE._time(self.recorded_at, "recorded")
            - MODULE._time(self.rights_at, "rights"),
            timedelta(hours=24),
        )
        self.assertLess(
            MODULE._time(self.checked_at, "checked")
            - MODULE._time(self.completed_at, "completion"),
            timedelta(hours=24),
        )

    def test_historical_immutable_completion_allows_current_fresh_replay(self):
        delayed_now = self.now + timedelta(hours=25)
        self.checked_at = self.iso(delayed_now - timedelta(minutes=1))
        self.recorded_at = self.iso(delayed_now)
        self.rewrite_integrity()

        result = self.validate_at(delayed_now)

        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertGreater(
            MODULE._time(self.checked_at, "checked")
            - MODULE._time(self.completed_at, "completion"),
            timedelta(hours=24),
        )

    def test_rights_must_be_fresh_when_paid_approval_is_granted(self):
        rights_time = self.now
        with self.assertRaisesRegex(MODULE.FreshTargetError, "paid approval was granted"):
            MODULE._assert_generation_rights_window(
                rights_time,
                rights_time + timedelta(hours=24, seconds=1),
                rights_time + timedelta(hours=24, seconds=2),
            )

    def test_rights_must_be_fresh_when_paid_execution_is_claimed(self):
        rights_time = self.now
        MODULE._assert_generation_rights_window(
            rights_time,
            rights_time + timedelta(hours=23),
            rights_time + timedelta(hours=24),
        )
        with self.assertRaisesRegex(MODULE.FreshTargetError, "paid execution was claimed"):
            MODULE._assert_generation_rights_window(
                rights_time,
                rights_time + timedelta(hours=23),
                rights_time + timedelta(hours=24, seconds=1),
            )

    def test_stale_checked_to_recorded_replay_is_refused(self):
        delayed_now = self.now + timedelta(hours=4)
        self.checked_at = self.iso(delayed_now - timedelta(hours=3))
        self.recorded_at = self.iso(delayed_now)
        self.rewrite_integrity()

        with self.assertRaisesRegex(MODULE.FreshTargetError, "fresh QC/integrity evidence is stale"):
            self.validate_at(delayed_now)

    def test_existing_unique_ready_is_fully_replayed_without_writes(self):
        preview, record = self.install_existing_ready()
        index = self.workspace / MODULE.TARGET_INDEX
        before = index.read_bytes()
        result = self.verify_existing_ready()
        self.assertEqual(index.read_bytes(), before)
        self.assertEqual(result["status"], "VERIFIED_EXISTING_READY")
        self.assertEqual(result["operation"], "VERIFY_EXISTING_READY")
        self.assertEqual(result["record"], record)
        self.assertEqual(result["record_sha256"], MODULE._canonical_digest(record))
        self.assertEqual(result["index_sha256"], sha(before))
        self.assertEqual(result["integrity_sha256"], preview["integrity_sha256"])
        self.assertIs(result["write_performed"], False)
        self.assertEqual(result["ledger_writes"], 0)
        self.assertEqual(result["external_writes"], 0)

    def test_hand_filled_ready_reason_cannot_impersonate_verified_record(self):
        self.install_existing_ready(lambda record: record.update({"reason_code": "FRESH_PACKAGE_READY"}))
        with self.assertRaisesRegex(MODULE.FreshTargetError, "does not exactly reproduce"):
            self.verify_existing_ready()

    def test_existing_ready_record_field_drift_is_refused(self):
        self.install_existing_ready(lambda record: record.update({"manifest_digest": "f" * 64}))
        with self.assertRaisesRegex(MODULE.FreshTargetError, "does not exactly reproduce"):
            self.verify_existing_ready()

    def test_verify_existing_ready_refuses_two_effective_ready_targets(self):
        self.install_existing_ready()
        self.index_records.append(self.target(
            "publish-target-unrelated-ready",
            "unrelated-ready-package",
            "unrelated/manifest.json",
            "e" * 64,
            state="READY",
            recorded_at=self.recorded_at,
            reason="FRESH_SOURCE_MASTER_QC_READY_" + "A" * 64,
        ))
        self.write_index()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "exactly one effective READY"):
            self.verify_existing_ready()

    def test_exact_seedance20_model_is_required(self):
        self.job["settings"]["model"] = "doubao-seedance-2-5-260628"
        self.write_json(self.job_rel, self.job)
        self.job_digest = MODULE._canonical_digest(self.job)
        self.completion["job_digest"] = self.job_digest
        self.claim["job_digest"] = self.job_digest
        self.write_json(self.claim_rel, self.claim)
        self.rewrite_completion()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "must use exactly"):
            self.validate()

    def test_legacy_job_schema_cannot_become_fresh_ready(self):
        self.job["schema_version"] = "ark-human-video-job.v1"
        self.write_json(self.job_rel, self.job)
        self.job_digest = MODULE._canonical_digest(self.job)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "generation job schema"):
            self.validate()

    def test_legacy_mechanical_completion_cannot_become_fresh_ready(self):
        self.completion["outcome_code"] = "GENERATED_QC_PASSED"
        self.rewrite_completion()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "one successful, non-retried task"):
            self.validate()

    def test_mechanical_completion_must_bind_exact_stream_set(self):
        for field, bad_value in (
            ("video_streams", 2),
            ("audio_streams", 2),
            ("total_streams", 3),
            ("stream_types", ["audio", "subtitle", "video"]),
        ):
            with self.subTest(field=field):
                original = self.completion["qc"][field]
                self.completion["qc"][field] = bad_value
                self.rewrite_completion()
                with self.assertRaisesRegex(MODULE.FreshTargetError, "clean 15-second"):
                    self.validate()
                self.completion["qc"][field] = original

    def test_policy_binding_drift_is_refused_for_fresh_ready(self):
        self.job["policy_binding"]["sha256"] = "f" * 64
        self.write_json(self.job_rel, self.job)
        self.job_digest = MODULE._canonical_digest(self.job)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "exactly bind the current"):
            self.validate()

    def test_locked_dialogue_and_completion_binding_are_mandatory(self):
        self.completion["locked_dialogue_sha256"] = "f" * 64
        self.rewrite_completion()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "one successful, non-retried task"):
            self.validate()

    def test_content_master_gate_cannot_be_legacy_or_advisory(self):
        refused = self.content_validator_result()
        refused["source_master_status"] = "LEGACY_NOT_DECLARED"
        with mock.patch.object(MODULE, "_run_content_validator", return_value=refused):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "text-free/audio source master PASS"):
                self.validate()

    def test_fixed_plan_window_disagreement_remains_non_blocking_at_fresh_gate(self):
        advisory = self.content_validator_result()
        self.assertGreater(advisory["source_master_asr_disagreements"], 0)
        with mock.patch.object(MODULE, "_run_content_validator", return_value=advisory):
            result = self.validate()
        self.assertEqual(result["status"], "VALIDATED_PREVIEW")
        self.assertEqual(result["validation"]["source_master_validation"], "TEXT_FREE_AND_AUDIO_PASS")

    def test_non_authoritative_material_and_evidence_uncertainty_block_fresh_gate(self):
        cases = (
            ("source_master_asr_material_mismatches", 1),
            ("source_master_asr_evidence_uncertainties", 1),
        )
        for field, value in cases:
            with self.subTest(field=field):
                refused = self.content_validator_result()
                refused[field] = value
                with mock.patch.object(MODULE, "_run_content_validator", return_value=refused):
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "text-free/audio source master PASS"):
                        self.validate()

    def test_source_master_receipt_role_and_integrity_binding_are_mandatory(self):
        self.content["artifact_integrity"] = [
            item for item in self.content["artifact_integrity"]
            if item["role"] != "source_master_validation_receipt"
        ]
        self.rewrite_content()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "source_master_validation_receipt"):
            self.validate()

    def test_source_master_evidence_bundle_sha_is_mandatory(self):
        self.integrity["source_master_validation"]["evidence_bundle_sha256"] = "f" * 64
        self.write_json(self.integrity_rel, self.integrity)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "source master/content/policy binding drift"):
            self.validate()

    def test_fake_publish_ledger_path_is_refused_before_read(self):
        fake = self.workspace / "fake.sqlite"
        fake.write_bytes(b"forged")
        with self.assertRaisesRegex(MODULE.FreshTargetError, "governed production path"):
            MODULE.validate_candidate(
                self.workspace,
                manifest_path=self.manifest_rel,
                content_manifest_path=self.content_rel,
                integrity_path=self.integrity_rel,
                publish_ledger_path=fake,
                generation_ledger_path=self.generation_ledger,
                rights_authority_ledger_path=self.rights_authority_ledger,
                recorded_at=self.recorded_at,
            )

    def test_fake_generation_ledger_path_is_refused_before_read(self):
        fake = self.workspace / "approved/forged.sqlite"
        fake.write_bytes(b"forged")
        with self.assertRaisesRegex(MODULE.FreshTargetError, "governed production path"):
            MODULE.validate_candidate(
                self.workspace,
                manifest_path=self.manifest_rel,
                content_manifest_path=self.content_rel,
                integrity_path=self.integrity_rel,
                publish_ledger_path=self.publish_ledger,
                generation_ledger_path=fake,
                rights_authority_ledger_path=self.rights_authority_ledger,
                recorded_at=self.recorded_at,
            )

    def test_fake_rights_authority_path_is_refused_before_read(self):
        fake = self.workspace / "forged-rights.sqlite"
        fake.write_bytes(b"forged")
        with self.assertRaisesRegex(MODULE.FreshTargetError, "governed production path"):
            MODULE.validate_candidate(
                self.workspace,
                manifest_path=self.manifest_rel,
                content_manifest_path=self.content_rel,
                integrity_path=self.integrity_rel,
                publish_ledger_path=self.publish_ledger,
                generation_ledger_path=self.generation_ledger,
                rights_authority_ledger_path=fake,
                recorded_at=self.recorded_at,
            )

    def test_owned_file_walk_refuses_a_streaming_entry_flood_at_the_cap(self):
        root = self.workspace / "walk-flood"
        root.mkdir()
        for index in range(4):
            (root / f"item-{index}.json").write_text("{}", encoding="utf-8")
        with mock.patch.object(MODULE, "MAX_WORKSPACE_WALK_ENTRIES", 4):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "entry cap"):
                with MODULE._walk_owned_files(
                    root,
                    self.workspace,
                    "test governed corpus",
                    suffix=".json",
                    deadline=time.monotonic() + 10,
                ):
                    pass

    def test_absent_ledger_sidecar_refuses_a_broken_symlink(self):
        sidecar = self.workspace / "absent-ledger.sqlite-wal"
        sidecar.symlink_to(self.workspace / "missing-ledger-target")
        with self.assertRaises(MODULE.FreshTargetError):
            MODULE._held_ledger_sidecar(
                sidecar,
                "test ledger WAL",
                time.monotonic() + 10,
            )

    def test_absent_ledger_sidecar_detects_create_then_delete_window(self):
        sidecar = self.workspace / "window-ledger.sqlite-wal"
        descriptor, snapshot = MODULE._held_ledger_sidecar(
            sidecar,
            "test absent ledger WAL",
            time.monotonic() + 10,
        )
        self.assertIsNone(descriptor)
        try:
            sidecar.write_bytes(b"transient WAL")
            sidecar.unlink()
            with self.assertRaisesRegex(MODULE.FreshTargetError, "parent changed"):
                MODULE._assert_absent_ledger_sidecar(
                    snapshot, "test absent ledger WAL"
                )
        finally:
            os.close(snapshot["parent_fd"])

    def test_current_completion_is_excluded_but_historical_replay_is_refused(self):
        self.validate()
        replay_approval_rel, replay_approval = self.write_historical_shared_rights_approval(
            "archive/replay", "historical-video-replay"
        )
        replay_video = self.write_bytes(
            "archive/replay/generated.mp4", (self.workspace / self.generated_rel).read_bytes()
        )
        replay_last_frame = self.write_bytes(
            "archive/replay/last-frame.png", (self.workspace / self.last_frame_rel).read_bytes()
        )
        replay_receipt = self.historical_completion(
            replay_approval["approval_id"],
            self.binding(replay_approval_rel)["sha256"],
            job_id=replay_approval["job_id"],
            job_digest=replay_approval["job_digest"],
            task_id="cgt-historical-video-replay",
        )
        replay_receipt["qc"]["duration_seconds"] = 15.072
        replay_job = json.loads(
            (self.workspace / replay_approval["job_path"]).read_text()
        )
        replay_receipt["locked_dialogue_sha256"] = replay_job[
            "locked_dialogue"
        ]["sha256"]
        replay_receipt["video"] = {
            "path": "archive/replay/generated.mp4",
            "sha256": sha(replay_video.read_bytes()),
            "size_bytes": replay_video.stat().st_size,
            "mime_type": "video/mp4",
        }
        replay_receipt["last_frame"] = {
            "path": "archive/replay/last-frame.png",
            "sha256": sha(replay_last_frame.read_bytes()),
            "size_bytes": replay_last_frame.stat().st_size,
            "mime_type": "image/png",
        }
        self.write_json("archive/replay/ark-completion-receipt.json", replay_receipt)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "already used"):
            self.validate()

    def test_old_submission_without_current_turn_human_binding_is_refused(self):
        for key in (
            "approval_channel", "human_message_id_sha256", "human_turn",
            "human_authorized_at", "human_authorization_sha256",
        ):
            self.submission.pop(key)
        self.write_json(self.submission_rel, self.submission)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "generation submission receipt keys mismatch"):
            self.validate()

    def test_standing_paid_generation_enabled_is_refused_even_if_receipt_matches(self):
        governance_path = self.workspace / MODULE.GOVERNANCE_RELATIVE
        governance_path.write_text(
            governance_path.read_text().replace(
                "external_paid_generation_enabled: false",
                "external_paid_generation_enabled: true",
            )
        )
        self.submission["governance_sha256"] = sha(governance_path.read_bytes())
        self.submission["governance_external_paid_generation_enabled"] = True
        self.submission["authorization_basis"] = "GOVERNANCE_ENABLED_PLUS_SINGLE_USE_TASK_APPROVAL"
        self.write_json(self.submission_rel, self.submission)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "standing paid generation disabled"):
            self.validate()

    def test_absolute_job_output_dir_escape_is_structured_refusal(self):
        self.job["output_dir"] = "/tmp/forged-output"
        self.write_json(self.job_rel, self.job)
        self.job_digest = MODULE._canonical_digest(self.job)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "workspace-relative"):
            self.validate()

    def test_r8_claimed_input_or_output_sha_is_refused(self):
        old_sha = sha(b"old-r8-input-output")
        (self.workspace / self.final_rel).write_bytes(b"old-r8-input-output")
        self.manifest["video"]["sha256"] = old_sha
        self.decode["video_sha256"] = old_sha
        self.write_json(self.decode_rel, self.decode)
        self.lineage["final_video"] = self.binding(self.final_rel)
        self.write_json(self.lineage_rel, self.lineage)
        for item in self.content["artifact_integrity"]:
            if item["role"] == "final_video":
                item.update(self.binding(self.final_rel))
            if item["role"] == "editing_lineage_report":
                item.update(self.binding(self.lineage_rel))
        self.write_json(self.content_rel, self.content)
        self.write_json(self.manifest_rel, self.manifest)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "R8 claimed/input/output"):
            self.validate()

    def test_old_qc_digest_replay_is_refused(self):
        r8_content = json.loads((self.workspace / f"packages/{MODULE.R8_PACKAGE_ID}/content-package.json").read_text())
        r8_content["replayed_qc"] = self.binding(self.content_qc_rel)["sha256"]
        self.write_json(f"packages/{MODULE.R8_PACKAGE_ID}/content-package.json", r8_content)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "QC report was replayed"):
            self.validate()

    def test_unrelated_fresh_final_cannot_borrow_a_new_generation_receipt(self):
        unrelated = f"runs/{self.package_id}/video/unrelated-final.mp4"
        self.write_bytes(unrelated, b"fresh-but-unrelated-final")
        self.final_rel = unrelated
        self.manifest["video"] = {"path": "video/unrelated-final.mp4", "sha256": self.binding(unrelated)["sha256"]}
        self.decode["video_path"] = unrelated
        self.decode["video_sha256"] = self.binding(unrelated)["sha256"]
        self.write_json(self.decode_rel, self.decode)
        self.lineage["final_video"] = self.binding(unrelated)
        self.write_json(self.lineage_rel, self.lineage)
        self.content["assets"]["video"] = unrelated
        for item in self.content["artifact_integrity"]:
            if item["role"] == "final_video":
                item.update(self.binding(unrelated))
            if item["role"] == "editing_lineage_report":
                item.update(self.binding(self.lineage_rel))
        self.write_json(self.content_rel, self.content)
        self.write_json(self.manifest_rel, self.manifest)
        self.rewrite_integrity()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "not mechanically proven"):
            self.validate()

    def test_remux_or_transcode_equivalent_historical_video_is_refused(self):
        def similar_media(
            path: Path,
            *,
            expected_sha256=None,
            expected_size_bytes=None,
            deadline=None,
        ):
            if expected_sha256 is not None:
                self.assertEqual(expected_sha256, sha(path.read_bytes()))
            if expected_size_bytes is not None:
                self.assertEqual(expected_size_bytes, path.stat().st_size)
            self.assertIsInstance(deadline, float)
            hashes = ["ffffffffffffffff"] * 15
            return {
                "duration_seconds": 15.0,
                "width": 1080,
                "height": 1920,
                "frame_dhashes": hashes,
                "stream_counts": {"video": 1, "audio": 1, "other": 0, "total": 2},
                "audio_pcm_sha256": "9" * 64,
            }
        with mock.patch.object(MODULE, "_media_qc", side_effect=similar_media):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "perceptually equivalent"):
                self.validate()

    def test_duplicate_successor_is_refused(self):
        extra = copy.deepcopy(self.index_records[-1])
        extra.update({
            "target_id": "publish-target-prior-successor", "sequence": 1, "state": "RETIRED",
            "package_id": "prior-successor", "manifest_path": "old/r8/manifest.json",
            "manifest_digest": "f" * 64, "video_sha256": "e" * 64,
            "supersedes_target_id": MODULE.R8_TARGET_ID, "recorded_at": "2026-08-25T02:00:00Z",
            "reason_code": "INVALID_DRAFT",
        })
        self.index_records.append(extra)
        self.write_index()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "already has a successor"):
            self.validate()

    def test_package_target_manifest_digest_and_source_task_reuse_are_refused(self):
        duplicate = copy.deepcopy(self.index_records[0])
        duplicate["package_id"] = self.package_id
        self.index_records[0] = duplicate
        self.write_index()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "package_id was already used"):
            self.validate()

    def test_symlink_and_path_escape_are_refused(self):
        original = self.workspace / self.content_rel
        real = original.with_name("content-real.json")
        original.rename(real)
        original.symlink_to(real)
        with self.assertRaisesRegex(MODULE.FreshTargetError, "symlink"):
            self.validate()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "safe workspace-relative"):
            MODULE.validate_candidate(
                self.workspace,
                manifest_path="../escape.json",
                content_manifest_path=self.content_rel,
                integrity_path=self.integrity_rel,
                publish_ledger_path=self.publish_ledger,
                generation_ledger_path=self.generation_ledger,
                rights_authority_ledger_path=self.rights_authority_ledger,
                recorded_at=self.recorded_at,
            )

    def test_wrong_intent_and_account_drift_are_refused(self):
        self.manifest["platforms"]["douyin"]["publish_intent"] = "REPLACE"
        self.manifest["platforms"]["douyin"]["replace_target"] = "old"
        self.rewrite_manifest()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "must use NEW"):
            self.validate()

    def test_usage_amount_threshold_inconsistency_is_refused(self):
        self.completion["actual_amount_cny"] = 1
        self.rewrite_completion()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "usage/amount/threshold"):
            self.validate()

    def test_seedance25_price_and_threshold_receipt_is_refused(self):
        tokens = self.completion["usage"]["completion_tokens"]
        self.completion["actual_amount_cny"] = round(tokens * 70 / 1_000_000, 6)
        self.completion["max_amount_cny"] = 25
        self.completion["local_authorization_threshold_cny"] = 25
        self.rewrite_completion()
        with self.assertRaisesRegex(MODULE.FreshTargetError, "usage/amount/threshold"):
            self.validate()

    def test_package_marker_scan_is_bounded_and_detects_directory_replacement(self):
        with mock.patch.object(MODULE, "MAX_PACKAGE_DIRECTORY_ENTRIES", 2):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "entry cap"):
                self.validate()

        directory = self.workspace / "bounded-package-scan"
        detached = self.workspace / "bounded-package-scan-detached"
        directory.mkdir()
        (directory / "manifest.json").write_text("{}\n", encoding="utf-8")
        real_remaining = MODULE._remaining_media_timeout
        changed = False

        def replace_during_scan(*args, **kwargs):
            nonlocal changed
            if not changed:
                changed = True
                directory.rename(detached)
                directory.mkdir()
            return real_remaining(*args, **kwargs)

        try:
            with mock.patch.object(
                MODULE, "_remaining_media_timeout", side_effect=replace_during_scan
            ):
                with self.assertRaisesRegex(
                    MODULE.FreshTargetError, "directory changed"
                ):
                    MODULE._bounded_directory_names(
                        directory,
                        "replacement package",
                        deadline=time.monotonic() + 5,
                        maximum_entries=10,
                    )
        finally:
            if directory.exists():
                directory.rmdir()
            if detached.exists():
                detached.rename(directory)

    def test_governed_read_only_opens_refuse_fifo_swap_without_blocking(self):
        deadline = time.monotonic() + 10
        payload = b"governed-read-only-fixture\n"

        def digest(path):
            with mock.patch.object(
                MODULE, "_ACTIVE_TOOL_GUARDIAN", {"deadline": deadline}
            ):
                return MODULE._sha256_file(path)

        cases = (
            (
                "anchored-json",
                lambda path: MODULE._anchored_read_bytes(
                    path,
                    "fifo anchored JSON",
                    maximum_size=1024,
                    deadline=deadline,
                ),
            ),
            (
                "completion-media",
                lambda path: MODULE._open_completion_media_fd(
                    path, "fifo completion media", 1024, deadline
                ),
            ),
            (
                "pinned-source",
                lambda path: MODULE._open_pinned_regular_fd(
                    path, sha(payload), "fifo pinned source", deadline
                ),
            ),
            (
                "ledger",
                lambda path: MODULE._open_held_ledger_file(
                    path, "fifo ledger", deadline, allow_empty=False
                ),
            ),
            ("authority-digest", digest),
        )
        real_open = os.open
        for name, invoke in cases:
            with self.subTest(name=name):
                path = self.workspace / f"fifo-swap-{name}.bin"
                path.write_bytes(payload)
                swapped = False

                def swap_before_open(target, flags, mode=0o777, *, dir_fd=None):
                    nonlocal swapped
                    if dir_fd is None and Path(target) == path and not swapped:
                        self.assertTrue(flags & getattr(os, "O_NONBLOCK", 0))
                        path.unlink()
                        os.mkfifo(path, 0o600)
                        swapped = True
                    if dir_fd is None:
                        return real_open(target, flags, mode)
                    return real_open(target, flags, mode, dir_fd=dir_fd)

                started = time.monotonic()
                with mock.patch.object(MODULE.os, "open", side_effect=swap_before_open):
                    with self.assertRaises(MODULE.FreshTargetError):
                        invoke(path)
                self.assertTrue(swapped)
                self.assertLess(time.monotonic() - started, 1.0)
                path.unlink()

    def test_guardian_and_swift_directory_scans_cap_before_materializing(self):
        root = self.workspace / "bounded-scan-root"
        root.mkdir()
        for number in range(3):
            (root / f"entry-{number}").write_bytes(b"x")
        with mock.patch.object(MODULE, "MAX_GUARDIAN_RECOVERY_ENTRIES", 2):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "entry cap"):
                MODULE._guardian_recover_stale_directories(
                    root, time.monotonic() + 5
                )
        with mock.patch.object(MODULE, "SWIFT_COMPILER_ROOT", root):
            with mock.patch.object(MODULE, "MAX_SWIFT_COMPILER_TREE_ENTRIES", 2):
                with mock.patch.object(MODULE, "_assert_root_owned_path"):
                    with self.assertRaisesRegex(MODULE.FreshTargetError, "entry cap"):
                        MODULE._swift_compiler_tree_manifest(time.monotonic() + 5)

    def test_guardian_requires_session_and_tool_inherits_supervisor_group(self):
        expected_flags = (
            MODULE.POSIX_SPAWN_START_SUSPENDED
            | MODULE.POSIX_SPAWN_CLOEXEC_DEFAULT
        )
        self.assertEqual(MODULE._authority_tool_spawn_flags(), expected_flags)
        self.assertFalse(
            MODULE._authority_tool_spawn_flags() & MODULE.POSIX_SPAWN_SETSID
        )
        synthetic_pid = 4242
        ready = {
            "guardian_identity": {
                "pid": synthetic_pid,
                "ppid": os.getpid(),
                "uid": os.getuid(),
                "pgid": synthetic_pid,
                "sid": synthetic_pid,
                "start_tvsec": 1,
                "start_tvusec": 2,
            }
        }
        with mock.patch.object(MODULE.os, "getsid", return_value=synthetic_pid + 1):
            with self.assertRaisesRegex(MODULE.FreshTargetError, "identity drift"):
                MODULE._assert_guardian_readiness_identity(
                    ready, synthetic_pid, os.getpid()
                )

    def test_guardian_setsid_failure_refuses_before_private_directory_creation(self):
        with tempfile.TemporaryDirectory(
            prefix=".dsh-guardian-setsid-test-", dir="/private/var/tmp"
        ) as runtime_temp:
            runtime = Path(runtime_temp).resolve()
            os.chmod(runtime, 0o700)
            deadline = time.monotonic() + 10
            with mock.patch.dict(os.environ, {"TMPDIR": str(runtime)}, clear=False):
                with mock.patch.object(
                    MODULE.os, "setsid", side_effect=OSError("injected setsid failure")
                ):
                    with self.assertRaisesRegex(
                        MODULE.FreshTargetError, "staging session"
                    ):
                        MODULE._start_tool_guardian(deadline)
            self.assertEqual(list(runtime.glob(MODULE.GUARDIAN_CLEANUP_PREFIX + "*")), [])


if __name__ == "__main__":
    unittest.main()
