#!/usr/bin/python3
"""Validate one mechanically fresh R8 successor without mutating any state."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import os
import re
import resource
import array
import errno
import fcntl
import selectors
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import ctypes
import types
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from pathlib import Path, PurePosixPath
from typing import Any, Iterable


TARGET_INDEX = Path("memory/video-ip/publish-targets/index.jsonl")
R8_TARGET_ID = "publish-target-20260818-dachen-15s-v1-r8"
R8_PACKAGE_ID = "20260818-dachen-15s-v1-r8"
R8_SEQUENCE = 2
R8_STATE = "TERMINAL"
R8_REASON = "UPLOAD_UNCERTAIN_TERMINAL"
EXPECTED_MODEL = "doubao-seedance-2-0-260128"
SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS = 46
SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY = 16
DSH_HOME = Path(os.environ.get("DSH_HOME", Path.home() / ".dsh"))
if not DSH_HOME.is_absolute():
    raise ValueError("DSH_HOME must be absolute")
PUBLISH_LEDGER_PATH = DSH_HOME / "host-state/baishang-platform-publish/.baishang-platform-publish.sqlite"
GENERATION_LEDGER_RELATIVE = Path("approved/.ark-generation-consumption.sqlite")
RIGHTS_AUTHORITY_LEDGER_PATH = DSH_HOME / "host-state/baishang-ark-generation/rights-authority.sqlite"


def configured_legacy_tool(name: str) -> Path | None:
    value = os.environ.get(name)
    if value is None:
        return None
    if not value or "\0" in value or not Path(value).is_absolute():
        raise ValueError(f"{name} must be an explicit absolute path to the frozen legacy tool")
    return Path(value)


FFMPEG_PATH = configured_legacy_tool("HUIZUO_LEGACY_FFMPEG")
FFMPEG_SHA256 = "77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a"
FFPROBE_PATH = configured_legacy_tool("HUIZUO_LEGACY_FFPROBE")
FFPROBE_SHA256 = "babf170e86bd6b0b2fefee5fa56f57721b0acb98ad2794b095d8030b02857dfe"
NODE_PATH = configured_legacy_tool("HUIZUO_LEGACY_NODE")
NODE_SHA256 = "27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1"
LEDGER_HELPER_SHA256 = "e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe"
TERMINAL_HELPER_SHA256 = "feef0a578aa333fc65f8a01f0a1f65d57ef7f04a369d30343ea810429f74fa03"
PYTHON_PATH = Path("/usr/bin/python3")
PYTHON_SHA256 = "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9"
PYTHON_RUNTIME_LINK_PATH = Path("/Library/Developer/CommandLineTools/usr/bin/python3")
PYTHON_RUNTIME_LINK_TARGET = "../../Library/Frameworks/Python3.framework/Versions/3.9/bin/python3"
PYTHON_RUNTIME_PATH = Path(
    "/Library/Developer/CommandLineTools/Library/Frameworks/"
    "Python3.framework/Versions/3.9/bin/python3.9"
)
PYTHON_RUNTIME_SHA256 = "4b42b1a117605cafc8607b67b0892a609c2cd125012dd56288abeed8c89cdfb1"
PYTHON_FRAMEWORK_PATH = Path(
    "/Library/Developer/CommandLineTools/Library/Frameworks/"
    "Python3.framework/Versions/3.9/Python3"
)
PYTHON_FRAMEWORK_SHA256 = "0432398c0d1b2ff35a741b2758dccfb08d9f1aad39abac2c4da9cfcc84e6d225"
SANDBOX_EXEC_PATH = Path("/usr/bin/sandbox-exec")
SANDBOX_EXEC_SHA256 = "abc5bb136d6b5cce8fa85d789f78e3326c51ca60cae637b2064adfb67a1dcd9a"
SANDBOX_PROFILE = "(version 1)(allow default)(deny network*)"
_SANDBOX_BROKER_TOKEN = object()
SANDBOXED_PYTHON_BOOTSTRAP = (
    "import ctypes,sys;"
    "_profile=b'(version 1)(allow default)(deny network*)';"
    "_error=ctypes.c_char_p();"
    "_sandbox=ctypes.CDLL('/usr/lib/libsandbox.1.dylib',use_errno=True);"
    "_sandbox.sandbox_init.argtypes=[ctypes.c_char_p,ctypes.c_uint64,ctypes.POINTER(ctypes.c_char_p)];"
    "_sandbox.sandbox_init.restype=ctypes.c_int;"
    "_code=sys.argv[1];_argv=sys.argv[2:];"
    "_result=_sandbox.sandbox_init(_profile,0,ctypes.byref(_error));"
    "(_result==0)or(_ for _ in()).throw(RuntimeError('network-deny sandbox initialization failed'));"
    "sys.argv=['-c',*_argv];"
    "exec(compile(_code,'<sandboxed-authority>','exec'),"
    "{'__name__':'__main__','__file__':'<sandboxed-authority>'})"
)
SANDBOXED_PYTHON_BOOTSTRAP_SHA256 = (
    "252089a0657d471256e5c5fc4f8f2bcf78b1184cdf1631ee722e5587c151f3ed"
)
NESTED_REPLAY_TEMP_PARENT = Path("/private/tmp")
NESTED_VISION_HELD_SOURCE_DIRECTORY = ".dsh-held-vision-source"
SWIFTC_PATH = Path("/usr/bin/swiftc")
SWIFTC_DISPATCHER_SHA256 = PYTHON_SHA256
XCODE_SELECT_PATH = Path("/usr/bin/xcode-select")
XCODE_SELECT_SHA256 = "e7c2963f798dca1b7fc2fd6fce9639d1fd25d914c85d17ea0c79eb693112b006"
XCRUN_PATH = Path("/usr/bin/xcrun")
XCRUN_SHA256 = "178e19cfe796ce33815195c42d34562c20ec4d5131534fb7e6a55b91f14371d5"
CLT_ROOT = Path("/Library/Developer/CommandLineTools")
REAL_SWIFTC_PATH = CLT_ROOT / "usr/bin/swiftc"
SWIFT_FRONTEND_PATH = CLT_ROOT / "usr/bin/swift-frontend"
SWIFT_FRONTEND_SHA256 = "6828424f9e7bd78bc985927589071534a2d5248c4f2bcc798beff926d87c8a35"
SWIFTC_SHA256 = SWIFT_FRONTEND_SHA256
SWIFT_SDK_LINK_PATH = CLT_ROOT / "SDKs/MacOSX.sdk"
SWIFT_SDK_LINK_TARGET = "MacOSX26.5.sdk"
SWIFT_SDK_PATH = CLT_ROOT / "SDKs" / SWIFT_SDK_LINK_TARGET
SWIFT_SDK_SETTINGS_PATH = SWIFT_SDK_PATH / "SDKSettings.json"
SWIFT_SDK_SETTINGS_SHA256 = "f8d005f09381389167f9e0aeaa169bc9e7dff162ef22ca2fd8e98df7ff1acafe"
SWIFT_RESOURCE_DIR = CLT_ROOT / "usr/lib/swift"
SWIFT_TARGET = "arm64-apple-macosx26.0"
SWIFT_COMPILER_ROOT = CLT_ROOT / "usr/lib/swift/host/compiler"
SWIFT_COMPILER_MANIFEST_SHA256 = "4ce75f779242fe03f517e735499c74b0d36f66ae2d83d7902fedb4390678e5e4"
SWIFT_COMPILER_FILE_COUNT = 15
SWIFT_COMPILER_ENTRY_COUNT = 16
SWIFT_COMPILER_TOTAL_SIZE = 396_729_615
GOVERNANCE_RELATIVE = "config/governance.yaml"
VIDEO_POLICY_RELATIVE = "config/contracts/video-generation-policy.v1.json"
VIDEO_POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"
VIDEO_POLICY_SCHEMA = "baishang-video-production-policy.v1"
VIDEO_POLICY_VERSION = "1.0.0"
AUDIO_PCM_LINEAGE_METHOD = "PCM_S16LE_MONO_16000_SHA256_V1"
SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS = 16200
CONTENT_VALIDATOR_SHA256 = "289feaa7cfe77c992252d48e6d58feec1691f01a034d7d73018826cd163736f2"
TRI_GATE_VALIDATOR_SHA256 = "86c81d1f882dd97a666344a41aeca19dea7ba4a50789f0431923e49b2ab2ff34"
SOURCE_MASTER_VALIDATOR_SHA256 = "cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130"
SOURCE_EVIDENCE_VALIDATOR_SHA256 = "4003d240f491d38423bcf1cc5212a45bb44704a409621a7dca1d7623bc2c053e"
SOURCE_EVIDENCE_COLLECTOR_SHA256 = "5cd0b9a9a4e550d764f8a36f1ef76d2b4c6f2f615b3fb2881f4cd029cfcc1100"
SOURCE_EVIDENCE_CONTRACT_SHA256 = "4adf1662132fa55c62308e734b685cccf30cd0a3dbd95f67813f40ae72fea57b"
VISION_HELPER_PATH = (
    Path(__file__).resolve().parents[2]
    / "video-ip-ai-generation/scripts/apple_vision_ocr.swift"
)
VISION_HELPER_SHA256 = "00a1fb87e9986bf92b780383498121bd6d1bb94cf4f6add374171e6bab889496"
VISUAL_VALIDATOR_SHA256 = "d8a86f7f49a3ce875a3138a74bc424fccb1e6d988770a09b660098bda1604346"
NESTED_PYTHON_CODE_SHA256 = {
    "a68d2edbcaf0af88934e0dae0ee25f448b5109ca42dffa966100c99750e900cc",
    "4fffcc3a3ab15358fa4156e3a778474b896a09686932ef82c1970ce44fb2e772",
    "9cae05b387cb02ee01b352aadce4008bc9909839258df83b27d4f8bddcfcb6ac",
}
LOCKED_DIALOGUE_RELATIVE = "locked-dialogue.v1.json"
ARK_APPROVAL_CHANNEL = "dsh-current-session-human-paid-generation-approval"
ARK_RIGHTS_CHANNEL = "dsh-current-session-human-generation-rights"
ARK_PRICE_URL = "https://www.volcengine.com/product/ark"
LEGACY_ARK_PRICE_URL = (
    "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1544106?lang=zh"
)
PLATFORMS = ("douyin", "wechat_channels", "kuaishou")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
SAFE_LINE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
SAFE_NONCE = re.compile(r"^[A-Za-z0-9._-]{32,128}$")
SENSITIVE_EVIDENCE = re.compile(
    r"asset://|\basset[-_][A-Za-z0-9][A-Za-z0-9._:-]{7,}\b|"
    r"authorization\s*:\s*bearer|(?:api|secret)[_-]?key\s*[:=]|\bAKLT[A-Za-z0-9_-]{8,}",
    re.IGNORECASE,
)
FRESH_REASON = re.compile(r"^FRESH_(?:GENERATED_QC|SOURCE_MASTER_QC)_READY_([0-9A-F]{64})$")
INVALID_MARKER = re.compile(r"(?:INVALID_DRAFT|SUPERSEDED)", re.IGNORECASE)
MAX_JSON_BYTES = 1024 * 1024
MAX_PACKAGE_DIRECTORY_ENTRIES = 4096
MAX_GUARDIAN_RECOVERY_ENTRIES = 10_000
MAX_SWIFT_COMPILER_TREE_ENTRIES = 128
MAX_COMPLETION_VIDEO_BYTES = 256 * 1024 * 1024
MAX_COMPLETION_IMAGE_BYTES = 32 * 1024 * 1024
MAX_COMPLETION_DECODED_FRAMES = 22 * 24
MAX_MEDIA_STDOUT_BYTES = 4 * 1024 * 1024
MAX_MEDIA_STDERR_BYTES = 256 * 1024
MAX_MEDIA_PROBE_JSON_BYTES = 512 * 1024
MAX_MEDIA_PTS_JSON_BYTES = 256 * 1024
MAX_IMAGE_PROBE_JSON_BYTES = 64 * 1024
MAX_NORMALIZED_FRAME_BYTES = 73
TAIL_RGB_WIDTH = 180
TAIL_RGB_HEIGHT = 320
TAIL_RGB_BYTES = TAIL_RGB_WIDTH * TAIL_RGB_HEIGHT * 3
MAX_TAIL_RGB_BYTES = TAIL_RGB_BYTES + 1
MAX_MEDIA_PROCESS_GROUP_GRACE_SECONDS = 0.25
MAX_SINGLE_COMPLETION_MEDIA_SECONDS = 300
MAX_COMPLETION_MEDIA_FLOW_SECONDS = 900
COMPLETION_DURATION_TOLERANCE = Decimal("1")
COMPLETION_DECLARED_DURATION_TOLERANCE = Decimal("0.000001")
STREAM_DURATION_TOLERANCE = Decimal("0.100000")
FRAME_COUNT_TOLERANCE = Decimal("2")
FRAME_DELTA_TOLERANCE = Decimal("0.000002")
STREAM_START_TOLERANCE = Decimal("0.010000")
MIN_AUDIO_FRAMES_PER_SECOND = Decimal("5")
MEDIA_FD_PLACEHOLDER = "{MEDIA_FD}"
POSIX_SPAWN_START_SUSPENDED = 0x0080
POSIX_SPAWN_SETSID = 0x0400
POSIX_SPAWN_CLOEXEC_DEFAULT = 0x4000
PROC_PIDREGIONPATHINFO = 8
PROC_PIDTBSDINFO = 3
PROC_PGRP_ONLY = 2
WAITID_P_PID = 1
WAITID_WNOHANG = 0x00000001
WAITID_WEXITED = 0x00000004
WAITID_WNOWAIT = 0x00000020
CLD_EXITED = 1
CLD_KILLED = 2
CLD_DUMPED = 3
CLD_STOPPED = 5
GUARDIAN_PACKET_MAX_BYTES = 64 * 1024
GUARDIAN_INLINE_PACKET_MAX_BYTES = 1800
GUARDIAN_MAX_RIGHTS_FDS = 32
GUARDIAN_JOURNAL_MAX_BYTES = 4 * 1024 * 1024
GUARDIAN_CLEANUP_PREFIX = ".dsh-authority-tools-"
MAX_WORKSPACE_WALK_ENTRIES = 20_000
MAX_WORKSPACE_WALK_FILES = 10_000
MAX_WORKSPACE_WALK_DEPTH = 32
MAX_AUTHORITY_FILE_BYTES = 4 * 1024 * 1024 * 1024
VM_PROT_READ = 0x01
VM_PROT_EXECUTE = 0x04
MACHO_LC_RPATH = 0x8000001C
MACHO_DYLIB_COMMANDS = {
    0x0000000C,
    0x80000018,
    0x8000001F,
    0x00000020,
    0x80000023,
}
TRUSTED_SYSTEM_LIBRARY_PREFIXES = ("/usr/lib/", "/System/Library/")
PINNED_SCRIPT_BOOTSTRAP = (
    "import os,sys\n"
    "script=sys.argv[1]; fd=int(sys.argv[2]); limit=int(sys.argv[3])\n"
    "raw=bytearray()\n"
    "while True:\n"
    " chunk=os.read(fd,65536)\n"
    " if not chunk: break\n"
    " raw.extend(chunk)\n"
    " if len(raw)>limit: raise RuntimeError('pinned script exceeded cap')\n"
    "sys.argv=[script,*sys.argv[4:]]\n"
    "scope={'__name__':'__main__','__file__':script,'__package__':None,'__cached__':None}\n"
    "exec(compile(bytes(raw),script,'exec'),scope,scope)\n"
)
MEDIA_HASH_WORKER = (
    "import hashlib,os,sys,time\n"
    "fd=int(sys.argv[1]); size=int(sys.argv[2]); budget=float(sys.argv[3])\n"
    "deadline=time.monotonic()+budget; digest=hashlib.sha256(); offset=0\n"
    "while offset < size:\n"
    "    if time.monotonic() >= deadline: raise TimeoutError('hash deadline')\n"
    "    chunk=os.pread(fd,min(1048576,size-offset),offset)\n"
    "    if not chunk: raise OSError('truncated')\n"
    "    digest.update(chunk); offset += len(chunk)\n"
    "print(digest.hexdigest())\n"
)
MEDIA_COPY_WORKER = (
    "import hashlib,os,sys,time\n"
    "source=int(sys.argv[1]); target=int(sys.argv[2]); size=int(sys.argv[3]); budget=float(sys.argv[4])\n"
    "deadline=time.monotonic()+budget; source_hash=hashlib.sha256(); offset=0\n"
    "os.ftruncate(target,0)\n"
    "while offset < size:\n"
    "    if time.monotonic() >= deadline: raise TimeoutError('copy deadline')\n"
    "    chunk=os.pread(source,min(1048576,size-offset),offset)\n"
    "    if not chunk: raise OSError('source truncated')\n"
    "    written=0\n"
    "    while written < len(chunk):\n"
    "        if time.monotonic() >= deadline: raise TimeoutError('write deadline')\n"
    "        count=os.pwrite(target,chunk[written:],offset+written)\n"
    "        if count <= 0: raise OSError('snapshot write failed')\n"
    "        written += count\n"
    "    source_hash.update(chunk); offset += len(chunk)\n"
    "os.ftruncate(target,size); os.fsync(target)\n"
    "target_hash=hashlib.sha256(); offset=0\n"
    "while offset < size:\n"
    "    if time.monotonic() >= deadline: raise TimeoutError('snapshot hash deadline')\n"
    "    chunk=os.pread(target,min(1048576,size-offset),offset)\n"
    "    if not chunk: raise OSError('snapshot truncated')\n"
    "    target_hash.update(chunk); offset += len(chunk)\n"
    "print(source_hash.hexdigest()+' '+target_hash.hexdigest()+' '+str(size))\n"
)
_RUNTIME_AUTHORITY_ENFORCED = False
_ACTIVE_TOOL_GUARDIAN: dict[str, Any] | None = None
_ACTIVE_TOOL_GUARDIAN_CONTROL_FD = -1
_ACTIVE_TOOL_GUARDIAN_SOCKET: socket.socket | None = None
_ACTIVE_TOOL_GUARDIAN_REQUEST_SEQUENCE = 0
_IN_TOOL_GUARDIAN = False
_ACTIVE_GUARDIAN_READINESS_TOKEN: str | None = None
_ACTIVE_GUARDIAN_JOURNAL_FD = -1
_ACTIVE_GUARDIAN_JOURNAL_SEQUENCE = 0
_ACTIVE_BROKER_AUDIT_FD = -1
_ACTIVE_BROKER_AUDIT_SEQUENCE = 0
INTEGRITY_KEYS = {
    "schema_version", "target_id", "package_id", "task_id", "source_run_id", "supersedes_target_id",
    "checked_at", "publish_manifest", "content_manifest", "content_qc_report",
    "packaging_qc_report", "generation_job", "generation_submission",
    "generation_paid_approval", "generation_rights_attestation", "generation_completion",
    "generation_output_claim", "final_video", "editing_lineage_report", "full_decode_report",
    "source_master_validation",
    "checks", "result",
}
CHECK_KEYS = {
    "validate_manifest", "tri_platform_package_gate", "fresh_content_qc",
    "fresh_packaging_qc", "artifact_integrity", "full_decode",
    "substantive_generation_lineage",
    "source_master_validation",
}
COMPLETION_KEYS = {
    "schema_version", "approval_id", "approval_digest", "job_id", "job_digest",
    "provider", "task_id", "state", "outcome_code", "checked_at", "usage",
    "actual_amount_cny", "max_amount_cny", "video", "last_frame", "qc",
    "paid_post_attempts", "automatic_post_retries", "local_authorization_threshold_cny",
    "cloud_hard_spend_cap_enforced", "signed_urls_persisted",
    "contains_credentials_or_asset_ids",
    "locked_dialogue_sha256",
}
OUTPUT_CLAIM_KEYS = {
    "schema_version", "approval_id", "job_id", "job_digest", "output_dir",
    "claimed_at", "immutable",
}
JOB_KEYS = {
    "schema_version", "job_id", "version", "topic", "provider", "docs_snapshot",
    "character_binding", "policy_binding", "locked_dialogue", "prompt", "settings", "rights_attestation", "output_dir",
    "cost", "approval", "retry",
}
LEGACY_JOB_KEYS = JOB_KEYS - {"policy_binding", "locked_dialogue"}
JOB_DOCS_KEYS = {"index_path", "index_sha256", "captured_at", "runtime_verification_required"}
JOB_CHARACTER_KEYS = {
    "character_name", "status_path", "status_sha256", "catalog_revision",
    "required_capabilities", "raw_asset_ids_in_job",
}
JOB_SETTINGS_KEYS = {
    "model", "resolution", "ratio", "duration_seconds", "fps_assumption",
    "generate_audio", "return_last_frame", "output_format", "watermark",
}
LEGACY_JOB_SETTINGS_KEYS = JOB_SETTINGS_KEYS | {"omni_reference_task_type"}
JOB_COST_KEYS = {
    "currency", "unit_price_per_million_tokens", "estimated_completion_tokens",
    "estimated_amount", "max_amount", "actual_by_usage", "approval_required",
}
JOB_RETRY_KEYS = {
    "max_paid_submissions", "automatic_post_retry", "poll_get_retry", "reuse_successful_task",
}
JOB_RIGHTS_REFERENCE_KEYS = {"path", "sha256", "status"}
CHARACTER_STATUS_KEYS = {
    "schema_version", "captured_at", "catalog_revision", "character_name",
    "person_configured", "ark_human_voice_configured", "video_ready", "credential_configured",
}
DOC_SNAPSHOT_KEYS = {
    "schema_version", "captured_at", "source_skill_index_path",
    "source_skill_index_sha256", "runtime_verification_required", "user_doc_ids",
    "verified_facts",
}
LEGACY_DOC_FACT_KEYS = {
    "model", "duration_seconds", "resolution", "ratio",
    "price_cny_per_million_tokens", "estimated_completion_tokens",
    "estimated_amount_cny", "post_auto_retry_allowed", "portrait_binding",
}
CURRENT_DOC_FACT_KEYS = LEGACY_DOC_FACT_KEYS | {
    "pricing_source_url", "input_video_seconds", "create_omni_reference_task_type",
}
ARK_USER_DOC_IDS = ["2607688", "2607689", "2291680", "2222480", "2298881", "2608626"]
ARK_DOC_INDEX_SUFFIX = (
    ".dsh/skills/ark-seedance-video-generation/references/official-doc-index.json"
)
ARK_PORTRAIT_BINDING = (
    "authorized concrete image/audio Asset IDs resolved only inside DSH Host"
)
LEGACY_CHARACTER_CATALOG_REVISION = (
    "cb7afd81d2824dab7ef2932cc96ba852cdccd69300912ecded7a275d32435dbf"
)
CURRENT_CHARACTER_CATALOG_REVISION = (
    "a49f55669593515514e8ac9d9f58d50e0dabb2ae90a03ff01d988855f2b31fe5"
)
SUBMISSION_KEYS = {
    "schema_version", "approval_id", "approval_digest", "job_id", "job_digest",
    "provider", "state", "task_id", "http_status", "outcome_code", "submitted_at",
    "paid_post_attempts", "automatic_post_retries", "credential_resolution",
    "model_access_verification", "local_authorization_threshold_cny",
    "cloud_hard_spend_cap_enforced", "governance_sha256",
    "governance_external_paid_generation_enabled", "authorization_basis",
    "approval_channel", "human_message_id_sha256", "human_turn", "human_authorized_at",
    "human_authorization_sha256", "contains_credentials_or_asset_ids",
}
LEGACY_SUBMISSION_KEYS = SUBMISSION_KEYS - {
    "governance_sha256", "governance_external_paid_generation_enabled",
    "authorization_basis", "approval_channel", "human_message_id_sha256",
    "human_turn", "human_authorized_at", "human_authorization_sha256",
}
LEGACY_COMPLETION_KEYS = COMPLETION_KEYS - {"locked_dialogue_sha256"}
HISTORICAL_RECEIPT_ASSET_KEYS = {"path", "sha256", "size_bytes", "mime_type"}
HISTORICAL_RECEIPT_USAGE_KEYS = {"completion_tokens", "total_tokens"}
LEGACY_COMPLETION_QC_KEYS = {
    "passed", "duration_seconds", "width", "height", "audio_track_present",
    "avg_frame_rate", "errors", "probe_passed", "complete_decode_passed",
    "last_frame_decode_passed",
}
CURRENT_COMPLETION_QC_KEYS = LEGACY_COMPLETION_QC_KEYS | {
    "scope", "video_streams", "audio_streams", "total_streams", "stream_types",
}
PAID_APPROVAL_KEYS = {
    "schema_version", "approval_id", "job_id", "job_path", "job_digest", "character_name",
    "character_catalog_revision", "model", "resolution", "ratio", "duration_seconds",
    "rights_sha256", "docs_index_sha256", "output_dir", "max_amount_cny", "decision",
    "scope", "source", "authorization_text", "approved_at", "expires_at",
    "price_verified_at", "unit_price_per_million_tokens", "pricing_source_url",
    "consumption", "nonce",
}
RIGHTS_KEYS = {
    "schema_version", "task_id", "version", "character_name", "confirmed_at", "source",
    "approval_channel", "human_message_id_sha256", "human_turn", "authorization_text",
    "authorization_sha256", "commercial_generation_and_publish_rights_confirmed",
    "voice_sample_use_confirmed", "do_not_generalize",
}
LEGACY_RIGHTS_KEYS = {
    "schema_version", "task_id", "character_name", "confirmed_at", "source",
    "authorization_text", "commercial_generation_and_publish_rights_confirmed",
    "voice_sample_use_confirmed", "do_not_generalize",
}
FULL_DECODE_KEYS = {
    "schema_version", "package_id", "task_id", "checked_at", "video_path",
    "video_sha256", "exit_code", "stderr", "result",
}
LINEAGE_KEYS = {
    "schema_version", "package_id", "task_id", "checked_at", "source_video",
    "final_video", "method", "minimum_bidirectional_match_ratio", "result",
}
POLICY_BINDING_KEYS = {"path", "sha256", "schema_version", "version"}
SOURCE_MASTER_INTEGRITY_KEYS = {
    "source_qc", "receipt", "source_video_sha256", "policy_sha256", "evidence_bundle_sha256",
}
FINAL_AUDIO_LINEAGE_KEYS = {
    "status", "method", "source_pcm_sha256", "final_pcm_sha256", "source_streams", "final_streams",
}
MEDIA_STREAM_PROOF_KEYS = {"video", "audio", "other", "total"}
LOCKED_DIALOGUE_KEYS = {"schema_version", "job_id", "version", "lines"}
LOCKED_DIALOGUE_LINE_KEYS = {"line_id", "start_ms", "end_ms", "expected_text"}


class FreshTargetError(ValueError):
    """The proposed READY target lacks fresh, mechanically bound evidence."""


def _terminal_module() -> Any:
    script, raw = _pinned_regular_bytes(
        Path(__file__).resolve().with_name("register_publish_target.py"),
        TERMINAL_HELPER_SHA256,
        "terminal registration helper",
    )
    spec = importlib.util.spec_from_file_location("terminal_publish_target_registration", script)
    if spec is None or spec.loader is None:
        raise FreshTargetError("terminal registration helper is unavailable")
    module = importlib.util.module_from_spec(spec)
    code = compile(raw, str(script), "exec", dont_inherit=True)
    exec(code, module.__dict__)
    return module


def _sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _governed_read_only_flags() -> int:
    return (
        os.O_RDONLY
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )


def _sha256_file(path: Path) -> str:
    state = _ACTIVE_TOOL_GUARDIAN
    if state is not None:
        deadline = float(state["deadline"])
        try:
            canonical = path.resolve(strict=True)
            before = path.lstat()
        except OSError as exc:
            raise FreshTargetError("bounded authority digest input is unavailable") from exc
        if canonical != path or stat.S_ISLNK(before.st_mode) or not stat.S_ISREG(before.st_mode):
            raise FreshTargetError("bounded authority digest requires a canonical regular file")
        fd = os.open(path, _governed_read_only_flags())
        try:
            opened = os.fstat(fd)
            if (
                not stat.S_ISREG(opened.st_mode)
                or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
                or opened.st_size > 4 * 1024 * 1024 * 1024
            ):
                raise FreshTargetError("bounded authority digest descriptor drift")
            snapshot = (
                opened.st_dev,
                opened.st_ino,
                opened.st_size,
                opened.st_mtime_ns,
                opened.st_ctime_ns,
            )
            value = _bounded_media_hash_fd(
                fd, opened.st_size, "authority file", deadline
            )
            after = os.fstat(fd)
            pathname = path.lstat()
            if snapshot != (
                after.st_dev,
                after.st_ino,
                after.st_size,
                after.st_mtime_ns,
                after.st_ctime_ns,
            ) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
                raise FreshTargetError("bounded authority digest input changed")
            return value
        finally:
            os.close(fd)
    deadline = time.monotonic() + 120
    with _tool_guardian_scope(deadline):
        return _sha256_file(path)


def _authority_deadline(label: str) -> float:
    state = _ACTIVE_TOOL_GUARDIAN
    deadline = float(state["deadline"]) if state is not None else time.monotonic() + 120
    _remaining_media_timeout(deadline, 1, label)
    return deadline


def _ancestor_identity(path: Path, label: str) -> tuple[tuple[str, int, int, int], ...]:
    values: list[tuple[str, int, int, int]] = []
    for node in reversed(path.parent.parents):
        try:
            info = node.lstat()
        except OSError as exc:
            raise FreshTargetError(f"{label} ancestor is unavailable") from exc
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise FreshTargetError(f"{label} must not traverse a symlink or non-directory")
        values.append((str(node), info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)))
    parent = path.parent
    try:
        info = parent.lstat()
    except OSError as exc:
        raise FreshTargetError(f"{label} parent is unavailable") from exc
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise FreshTargetError(f"{label} parent is not a regular directory")
    values.append((str(parent), info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)))
    return tuple(values)


def _assert_ancestor_identity(
    expected: tuple[tuple[str, int, int, int], ...], label: str
) -> None:
    for raw_path, dev, ino, mode in expected:
        try:
            info = Path(raw_path).lstat()
        except OSError as exc:
            raise FreshTargetError(f"{label} ancestor changed during read") from exc
        if (
            stat.S_ISLNK(info.st_mode)
            or (info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)) != (dev, ino, mode)
        ):
            raise FreshTargetError(f"{label} ancestor identity changed during read")


def _anchored_read_bytes(
    path: Path,
    label: str,
    *,
    maximum_size: int,
    allow_empty: bool = False,
    deadline: float | None = None,
) -> bytes:
    if not path.is_absolute() or maximum_size < 1:
        raise FreshTargetError(f"{label} anchored read contract is invalid")
    bounded_deadline = _authority_deadline(f"{label} anchored read") if deadline is None else deadline
    ancestors = _ancestor_identity(path, label)
    try:
        before = path.lstat()
        fd = os.open(path, _governed_read_only_flags())
    except OSError as exc:
        raise FreshTargetError(f"{label} cannot be opened as one held file") from exc
    try:
        opened = os.fstat(fd)
        snapshot = (
            opened.st_dev,
            opened.st_ino,
            opened.st_size,
            opened.st_mode,
            opened.st_mtime_ns,
            opened.st_ctime_ns,
        )
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or opened.st_size > maximum_size
            or (opened.st_size == 0 and not allow_empty)
        ):
            raise FreshTargetError(f"{label} held file type or byte envelope is invalid")
        raw = bytearray()
        offset = 0
        while offset < opened.st_size:
            _remaining_media_timeout(bounded_deadline, 1, f"{label} anchored read")
            chunk = os.pread(fd, min(64 * 1024, opened.st_size - offset), offset)
            if not chunk:
                raise FreshTargetError(f"{label} held file was truncated")
            raw.extend(chunk)
            offset += len(chunk)
        after = os.fstat(fd)
        pathname = path.lstat()
        if snapshot != (
            after.st_dev,
            after.st_ino,
            after.st_size,
            after.st_mode,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
            raise FreshTargetError(f"{label} changed during held read")
        _assert_ancestor_identity(ancestors, label)
        return bytes(raw)
    finally:
        os.close(fd)


def _bounded_directory_names(
    directory: Path,
    label: str,
    *,
    deadline: float,
    maximum_entries: int,
) -> tuple[str, ...]:
    if not directory.is_absolute() or maximum_entries < 1:
        raise FreshTargetError(f"{label} directory scan contract is invalid")
    ancestors = _ancestor_identity(directory, label)
    try:
        before = directory.lstat()
        fd = os.open(
            directory,
            os.O_RDONLY
            | getattr(os, "O_DIRECTORY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_CLOEXEC", 0),
        )
    except OSError as exc:
        raise FreshTargetError(f"{label} directory cannot be held for scanning") from exc
    try:
        opened = os.fstat(fd)
        snapshot = (
            opened.st_dev,
            opened.st_ino,
            opened.st_mode,
            opened.st_mtime_ns,
            opened.st_ctime_ns,
        )
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISDIR(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
        ):
            raise FreshTargetError(f"{label} directory identity drift")
        names: list[str] = []
        with os.scandir(fd) as iterator:
            for entry in iterator:
                _remaining_media_timeout(deadline, 1, f"{label} directory scan")
                if len(names) >= maximum_entries:
                    raise FreshTargetError(f"{label} directory entry cap exceeded")
                if (
                    entry.name in {"", ".", ".."}
                    or "/" in entry.name
                    or "\0" in entry.name
                ):
                    raise FreshTargetError(f"{label} directory contains an unsafe entry name")
                entry.stat(follow_symlinks=False)
                names.append(entry.name)
        after = os.fstat(fd)
        pathname = directory.lstat()
        if snapshot != (
            after.st_dev,
            after.st_ino,
            after.st_mode,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ) or (pathname.st_dev, pathname.st_ino) != (after.st_dev, after.st_ino):
            raise FreshTargetError(f"{label} directory changed during bounded scan")
        _assert_ancestor_identity(ancestors, label)
        return tuple(sorted(names))
    finally:
        os.close(fd)


def _canonical_digest(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return _sha256_bytes(raw)


def _locked_human_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 2_000:
        raise FreshTargetError(f"{label} must be non-empty bounded text")
    normalized = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized or any(ord(character) < 32 and character not in "\n\t" for character in normalized):
        raise FreshTargetError(f"{label} contains invalid control text")
    return normalized


def _expected_rights_authorization_text(task_id: str, version: str, character_name: str) -> str:
    return (
        f"确认任务 {task_id} {version}：我确认拥有{character_name}形象与声音用于商业生成、传输和公开发布的合法权利，"
        "并同意本任务使用声音样本；这只是权利证明，不是平台上传或发布授权，且不泛化。"
    )


def _expected_paid_authorization_text(job_id: str, job_digest: str) -> str:
    return (
        f"确认任务 {job_id}（job digest {job_digest}）使用模型 {EXPECTED_MODEL} 生成 15秒 720p/9:16 视频："
        f"本地一次性授权阈值 {SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY}元，不是云端硬上限；仅一次 Create POST，"
        "禁止自动重试；SINGLE_USE；不授权任何平台上传或发布；并同意本任务形象与声音传输。"
    )


def _expected_legacy_paid_authorization_text(
    profile: str,
    job_id: str,
    job_digest: str,
) -> str:
    if profile == "A1_J1_LEGACY_20S":
        return (
            f"我批准 DSH 对任务 {job_id}（job digest：{job_digest}）执行一次方舟付费视频生成："
            "模型 doubao-seedance-2-5-260628，20秒、720p、9:16，预计30.24元，"
            "本地单次授权阈值35元；我理解35元不是云端消费硬上限，实际费用按方舟成功用量结算；"
            "仅允许一次Create POST，禁止自动重试，本批准不包含任何平台上传或发布。"
        )
    if profile == "A2_J1_LEGACY_15S":
        return (
            f"我批准任务 {job_id}（job digest {job_digest}）使用模型 "
            "doubao-seedance-2-5-260628 生成 15秒 720p/9:16 视频："
            "预计324000 completion tokens / 22.68元；本地一次性授权阈值25元，不是云端硬上限，"
            "实际费用按成功 usage 结算；仅一次 Create POST，禁止自动重试；SINGLE_USE；"
            "不授权任何平台上传或发布；批准后24小时内有效。"
        )
    raise FreshTargetError("historical Ark paid approval legacy authorization profile is unknown")


def _expected_legacy_rights_authorization_text(
    job_id: str,
    topic: str,
    duration_seconds: int,
    character_name: str,
) -> str:
    return (
        f"我确认：任务 {job_id}《{topic}》{duration_seconds}秒视频，我拥有并使用{character_name}真人形象、"
        f"方舟真人视频声音的商业生成与发布权利，同意本次将{character_name}声音样本用于该视频生成，"
        "脚本为本任务原创且权利无争议；此确认仅限本任务 V1 这一次生成，不授权任何平台上传或发布。"
    )


def _assert_no_sensitive(value: Any, label: str) -> None:
    serialized = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    if SENSITIVE_EVIDENCE.search(serialized):
        raise FreshTargetError(f"{label} contains credentials or raw provider asset identifiers")


def _exact_keys(value: Any, expected: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != expected:
        actual = set(value) if isinstance(value, dict) else set()
        raise FreshTargetError(
            f"{label} keys mismatch; missing={sorted(expected - actual)}, extra={sorted(actual - expected)}"
        )
    return value


def _hex(value: Any, label: str) -> str:
    if not isinstance(value, str) or HEX64.fullmatch(value) is None:
        raise FreshTargetError(f"{label} must be 64 lowercase hexadecimal characters")
    return value


def _identifier(value: Any, label: str) -> str:
    if not isinstance(value, str) or SAFE_ID.fullmatch(value) is None:
        raise FreshTargetError(f"{label} is not a safe identifier")
    return value


def _time(value: Any, label: str) -> datetime:
    if not isinstance(value, str):
        raise FreshTargetError(f"{label} must be a timezone-aware ISO timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise FreshTargetError(f"{label} must be a timezone-aware ISO timestamp") from exc
    if parsed.tzinfo is None:
        raise FreshTargetError(f"{label} must include a timezone")
    return parsed.astimezone(timezone.utc)


def _assert_generation_rights_window(
    rights_time: datetime,
    approval_time: datetime,
    claim_time: datetime,
) -> None:
    if approval_time - rights_time > timedelta(hours=24):
        raise FreshTargetError("generation rights were stale when the paid approval was granted")
    if claim_time - rights_time > timedelta(hours=24):
        raise FreshTargetError("generation rights were stale when paid execution was claimed")


def _safe_relative(value: Any, label: str, *, allow_parent: bool = False) -> PurePosixPath:
    if not isinstance(value, str) or not value:
        raise FreshTargetError(f"{label} must be a non-empty workspace-relative POSIX path")
    path = PurePosixPath(value)
    if path.is_absolute() or value != path.as_posix() or (not allow_parent and ".." in path.parts):
        raise FreshTargetError(f"{label} must be a safe workspace-relative POSIX path")
    if any(part in ("", ".") for part in path.parts):
        raise FreshTargetError(f"{label} contains an unsafe path component")
    return path


def _secure_file(workspace: Path, value: Any, label: str, *, base: Path | None = None) -> Path:
    relative = _safe_relative(value, label, allow_parent=base is not None)
    candidate = (base or workspace).joinpath(*relative.parts)
    normalized = Path(os.path.normpath(candidate))
    try:
        normalized.relative_to(workspace)
    except ValueError as exc:
        raise FreshTargetError(f"{label} escapes the workspace") from exc
    current = workspace
    for part in normalized.relative_to(workspace).parts:
        current = current / part
        try:
            info = current.lstat()
        except OSError as exc:
            raise FreshTargetError(f"{label} is missing") from exc
        if stat.S_ISLNK(info.st_mode):
            raise FreshTargetError(f"{label} must not traverse a symlink")
    try:
        actual = normalized.resolve(strict=True)
        actual.relative_to(workspace)
    except (OSError, ValueError) as exc:
        raise FreshTargetError(f"{label} is missing or outside the workspace") from exc
    if not actual.is_file() or actual.is_symlink():
        raise FreshTargetError(f"{label} must be a regular non-symlink file")
    return actual


def _secure_directory(workspace: Path, value: Any, label: str, *, base: Path) -> Path:
    relative = _safe_relative(value, label)
    candidate = Path(os.path.normpath(base.joinpath(*relative.parts)))
    try:
        candidate.relative_to(workspace)
    except ValueError as exc:
        raise FreshTargetError(f"{label} escapes the workspace") from exc
    current = workspace
    for part in candidate.relative_to(workspace).parts:
        current = current / part
        try:
            info = current.lstat()
        except OSError as exc:
            raise FreshTargetError(f"{label} is missing") from exc
        if stat.S_ISLNK(info.st_mode):
            raise FreshTargetError(f"{label} must not traverse a symlink")
    try:
        actual = candidate.resolve(strict=True)
        actual.relative_to(workspace)
    except (OSError, ValueError) as exc:
        raise FreshTargetError(f"{label} is missing or outside the workspace") from exc
    if not actual.is_dir() or actual.is_symlink():
        raise FreshTargetError(f"{label} must be a regular non-symlink directory")
    return actual


def _governance_evidence(workspace: Path) -> dict[str, Any]:
    path = _secure_file(workspace, GOVERNANCE_RELATIVE, "generation governance")
    raw = _anchored_read_bytes(
        path, "generation governance", maximum_size=64 * 1024
    )
    if not raw or len(raw) > 64 * 1024:
        raise FreshTargetError("generation governance must be non-empty and at most 64 KiB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise FreshTargetError("generation governance must be UTF-8") from exc
    wanted: dict[str, bool | None] = {
        "external_paid_generation_enabled": None,
        "require_explicit_paid_generation_approval": None,
        "allow_automatic_paid_retry": None,
    }
    in_permissions = False
    in_production = False
    for line in text.splitlines():
        if re.fullmatch(r"permissions:\s*(?:#.*)?", line):
            in_permissions = True
            in_production = False
            continue
        if re.match(r"^[^\s#]", line):
            in_permissions = False
            in_production = False
            continue
        if in_permissions and re.fullmatch(r"  production:\s*(?:#.*)?", line):
            in_production = True
            continue
        if in_production and re.match(r"^  [^\s#]", line):
            in_production = False
            continue
        if not in_production:
            continue
        match = re.fullmatch(
            r"    (external_paid_generation_enabled|require_explicit_paid_generation_approval|"
            r"allow_automatic_paid_retry):\s*(true|false)\s*(?:#.*)?",
            line,
        )
        if match is None:
            continue
        name = match.group(1)
        if wanted[name] is not None:
            raise FreshTargetError(f"generation governance duplicates {name}")
        wanted[name] = match.group(2) == "true"
    if (
        any(value is None for value in wanted.values())
        or wanted["external_paid_generation_enabled"] is not False
        or wanted["require_explicit_paid_generation_approval"] is not True
        or wanted["allow_automatic_paid_retry"] is not False
    ):
        raise FreshTargetError(
            "generation governance must keep standing paid generation disabled, require explicit approval, "
            "and forbid paid POST retry"
        )
    enabled = wanted["external_paid_generation_enabled"]
    return {
        "sha256": _sha256_bytes(raw),
        "external_paid_generation_enabled": enabled,
        "authorization_basis": (
            "GOVERNANCE_ENABLED_PLUS_SINGLE_USE_TASK_APPROVAL"
            if enabled else "SINGLE_USE_TASK_APPROVAL_OVERRIDE"
        ),
    }


def _load_json(workspace: Path, value: Any, label: str, *, base: Path | None = None) -> tuple[dict[str, Any], Path, bytes]:
    path = _secure_file(workspace, value, label, base=base)
    raw = _anchored_read_bytes(path, label, maximum_size=MAX_JSON_BYTES)
    if not raw or len(raw) > MAX_JSON_BYTES:
        raise FreshTargetError(f"{label} must be non-empty and at most {MAX_JSON_BYTES} bytes")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise FreshTargetError(f"{label} must be UTF-8") from exc

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, item in items:
            if key in result:
                raise FreshTargetError(f"{label} contains duplicate key {key!r}")
            result[key] = item
        return result

    try:
        parsed = json.loads(text, object_pairs_hook=pairs)
    except json.JSONDecodeError as exc:
        raise FreshTargetError(f"{label} is invalid JSON") from exc
    if not isinstance(parsed, dict):
        raise FreshTargetError(f"{label} root must be an object")
    return parsed, path, raw


def _strict_integer(value: Any, label: str, *, minimum: int = 0) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < minimum:
        raise FreshTargetError(f"{label} must be an integer >= {minimum}")
    return value


def _strict_number(value: Any, label: str, *, minimum: float = 0.0) -> float:
    if (
        not isinstance(value, (int, float))
        or isinstance(value, bool)
        or not math.isfinite(float(value))
        or float(value) < minimum
    ):
        raise FreshTargetError(f"{label} must be a finite number >= {minimum}")
    return float(value)


def _historical_receipt_asset(value: Any, label: str, *, video: bool) -> dict[str, Any]:
    item = _exact_keys(value, HISTORICAL_RECEIPT_ASSET_KEYS, label)
    _safe_relative(item.get("path"), f"{label}.path")
    _hex(item.get("sha256"), f"{label}.sha256")
    _strict_integer(item.get("size_bytes"), f"{label}.size_bytes", minimum=1)
    allowed_mime_types = {"video/mp4"} if video else {"image/jpeg", "image/png"}
    if item.get("mime_type") not in allowed_mime_types:
        raise FreshTargetError(f"{label}.mime_type is not an allowed media type")
    return item


def _historical_completion_qc(value: Any, label: str, *, current: bool) -> None:
    expected_keys = CURRENT_COMPLETION_QC_KEYS if current else LEGACY_COMPLETION_QC_KEYS
    qc = _exact_keys(value, expected_keys, label)
    duration_seconds = _strict_number(
        qc.get("duration_seconds"), f"{label}.duration_seconds", minimum=0.001
    )
    width = _strict_integer(qc.get("width"), f"{label}.width", minimum=1)
    height = _strict_integer(qc.get("height"), f"{label}.height", minimum=1)
    if (
        qc.get("passed") is not True
        or qc.get("audio_track_present") is not True
        or qc.get("probe_passed") is not True
        or qc.get("complete_decode_passed") is not True
        or qc.get("last_frame_decode_passed") is not True
        or qc.get("avg_frame_rate") != "24/1"
        or width != 720
        or height != 1280
        or not 14.0 <= duration_seconds <= 21.0
        or not isinstance(qc.get("errors"), list)
        or any(not isinstance(item, str) for item in qc["errors"])
        or qc["errors"]
    ):
        raise FreshTargetError(f"{label} does not prove successful mechanical QC")
    if current:
        video_streams = _strict_integer(qc.get("video_streams"), f"{label}.video_streams")
        audio_streams = _strict_integer(qc.get("audio_streams"), f"{label}.audio_streams")
        total_streams = _strict_integer(qc.get("total_streams"), f"{label}.total_streams")
        if (
            qc.get("scope") != "SOURCE_MECHANICAL_QC"
            or not 14.0 <= duration_seconds <= 16.0
            or video_streams != 1
            or audio_streams != 1
            or total_streams != 2
            or qc.get("stream_types") != ["audio", "video"]
        ):
            raise FreshTargetError(f"{label} current variant stream proof is invalid")


def _historical_submission_approval_digest(receipt: dict[str, Any], label: str) -> str:
    if receipt.get("schema_version") != "ark-submission-receipt.v1":
        raise FreshTargetError(f"{label}.schema_version is invalid")
    keys = set(receipt)
    if keys == SUBMISSION_KEYS:
        current = True
    elif keys == LEGACY_SUBMISSION_KEYS:
        current = False
    else:
        raise FreshTargetError(
            f"{label} keys do not match a unique allowed current or pre-contract exact variant"
        )
    _identifier(receipt.get("approval_id"), f"{label}.approval_id")
    approval_digest = _hex(receipt.get("approval_digest"), f"{label}.approval_digest")
    _identifier(receipt.get("job_id"), f"{label}.job_id")
    _hex(receipt.get("job_digest"), f"{label}.job_digest")
    _identifier(receipt.get("task_id"), f"{label}.task_id")
    _time(receipt.get("submitted_at"), f"{label}.submitted_at")
    http_status = _strict_integer(receipt.get("http_status"), f"{label}.http_status", minimum=100)
    paid_post_attempts = _strict_integer(
        receipt.get("paid_post_attempts"), f"{label}.paid_post_attempts"
    )
    automatic_post_retries = _strict_integer(
        receipt.get("automatic_post_retries"), f"{label}.automatic_post_retries"
    )
    if (
        receipt.get("provider") != "volcengine-ark"
        or receipt.get("state") != "SUBMITTED"
        or http_status != 200
        or receipt.get("outcome_code") != "TASK_ACCEPTED"
        or paid_post_attempts != 1
        or automatic_post_retries != 0
        or receipt.get("credential_resolution") != "HOST_RUNTIME_ONLY"
        or receipt.get("model_access_verification") != "CREATE_ACCEPTED"
        or receipt.get("cloud_hard_spend_cap_enforced") is not False
        or receipt.get("contains_credentials_or_asset_ids") is not False
    ):
        raise FreshTargetError(f"{label} does not prove one accepted, non-retried Ark submission")
    local_threshold = _strict_number(
        receipt.get("local_authorization_threshold_cny"),
        f"{label}.local_authorization_threshold_cny",
        minimum=0.001,
    )
    if current:
        _hex(receipt.get("governance_sha256"), f"{label}.governance_sha256")
        _hex(receipt.get("human_message_id_sha256"), f"{label}.human_message_id_sha256")
        _hex(receipt.get("human_authorization_sha256"), f"{label}.human_authorization_sha256")
        _time(receipt.get("human_authorized_at"), f"{label}.human_authorized_at")
        _strict_integer(receipt.get("human_turn"), f"{label}.human_turn")
        if (
            receipt.get("governance_external_paid_generation_enabled") is not False
            or receipt.get("authorization_basis") != "SINGLE_USE_TASK_APPROVAL_OVERRIDE"
            or receipt.get("approval_channel") != ARK_APPROVAL_CHANNEL
            or local_threshold != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
        ):
            raise FreshTargetError(f"{label} current authorization binding is invalid")
    elif local_threshold not in {16.0, 25.0, 35.0}:
        raise FreshTargetError(f"{label} pre-contract authorization threshold is invalid")
    _assert_no_sensitive(receipt, label)
    return approval_digest


def _historical_completion_approval_digest(receipt: dict[str, Any], label: str) -> str:
    if receipt.get("schema_version") != "ark-generation-completion.v1":
        raise FreshTargetError(f"{label}.schema_version is invalid")
    keys = set(receipt)
    if keys == COMPLETION_KEYS:
        current = True
    elif keys == LEGACY_COMPLETION_KEYS:
        current = False
    else:
        raise FreshTargetError(
            f"{label} keys do not match a unique allowed current or pre-contract exact variant"
        )
    _identifier(receipt.get("approval_id"), f"{label}.approval_id")
    approval_digest = _hex(receipt.get("approval_digest"), f"{label}.approval_digest")
    _identifier(receipt.get("job_id"), f"{label}.job_id")
    _hex(receipt.get("job_digest"), f"{label}.job_digest")
    _identifier(receipt.get("task_id"), f"{label}.task_id")
    _time(receipt.get("checked_at"), f"{label}.checked_at")
    paid_post_attempts = _strict_integer(
        receipt.get("paid_post_attempts"), f"{label}.paid_post_attempts"
    )
    automatic_post_retries = _strict_integer(
        receipt.get("automatic_post_retries"), f"{label}.automatic_post_retries"
    )
    expected_outcome = "SOURCE_MECHANICAL_QC_PASSED" if current else "GENERATED_QC_PASSED"
    if (
        receipt.get("provider") != "volcengine-ark"
        or receipt.get("state") != "SUCCEEDED"
        or receipt.get("outcome_code") != expected_outcome
        or paid_post_attempts != 1
        or automatic_post_retries != 0
        or receipt.get("cloud_hard_spend_cap_enforced") is not False
        or receipt.get("signed_urls_persisted") is not False
        or receipt.get("contains_credentials_or_asset_ids") is not False
    ):
        raise FreshTargetError(f"{label} does not prove one successful, non-retried Ark completion")
    if current:
        _hex(receipt.get("locked_dialogue_sha256"), f"{label}.locked_dialogue_sha256")

    usage = _exact_keys(receipt.get("usage"), HISTORICAL_RECEIPT_USAGE_KEYS, f"{label}.usage")
    completion_tokens = _strict_integer(
        usage.get("completion_tokens"), f"{label}.usage.completion_tokens", minimum=1
    )
    total_tokens = _strict_integer(
        usage.get("total_tokens"), f"{label}.usage.total_tokens", minimum=completion_tokens
    )
    if total_tokens < completion_tokens:
        raise FreshTargetError(f"{label}.usage.total_tokens is below completion_tokens")
    actual_amount = _strict_number(receipt.get("actual_amount_cny"), f"{label}.actual_amount_cny")
    max_amount = _strict_number(receipt.get("max_amount_cny"), f"{label}.max_amount_cny", minimum=0.001)
    local_threshold = _strict_number(
        receipt.get("local_authorization_threshold_cny"),
        f"{label}.local_authorization_threshold_cny",
        minimum=0.001,
    )
    if max_amount != local_threshold or actual_amount > max_amount:
        raise FreshTargetError(f"{label} amount/threshold binding is invalid")
    if current and (
        actual_amount
        != round(completion_tokens * SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS / 1_000_000, 6)
        or max_amount != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
    ):
        raise FreshTargetError(f"{label} current amount/price binding is invalid")
    if not current and (
        max_amount not in {16.0, 25.0, 35.0}
        or actual_amount not in {
            round(completion_tokens * 46 / 1_000_000, 6),
            round(completion_tokens * 70 / 1_000_000, 6),
        }
    ):
        raise FreshTargetError(f"{label} pre-contract amount/price binding is invalid")

    _historical_receipt_asset(receipt.get("video"), f"{label}.video", video=True)
    _historical_receipt_asset(receipt.get("last_frame"), f"{label}.last_frame", video=False)
    _historical_completion_qc(receipt.get("qc"), f"{label}.qc", current=current)
    _assert_no_sensitive(receipt, label)
    return approval_digest


def _asset(
    workspace: Path,
    base: Path,
    value: Any,
    label: str,
    *,
    verify_digest: bool = True,
) -> tuple[Path, str]:
    item = _exact_keys(value, {"path", "sha256"}, label)
    path = _secure_file(workspace, item["path"], f"{label}.path", base=base)
    expected = _hex(item["sha256"], f"{label}.sha256")
    if verify_digest and _sha256_file(path) != expected:
        raise FreshTargetError(f"{label} digest mismatch")
    return path, expected


def _completion_video_asset(workspace: Path, value: Any, label: str) -> tuple[Path, str]:
    item = _exact_keys(value, {"path", "sha256", "size_bytes", "mime_type"}, label)
    path = _secure_file(workspace, item["path"], f"{label}.path", base=workspace)
    expected = _hex(item["sha256"], f"{label}.sha256")
    size_bytes = _strict_integer(item.get("size_bytes"), f"{label}.size_bytes", minimum=1)
    if (
        size_bytes > MAX_COMPLETION_VIDEO_BYTES
        or item.get("mime_type") != "video/mp4"
    ):
        raise FreshTargetError(f"{label} size or MIME binding drift")
    return path, expected


def _completion_image_asset(workspace: Path, value: Any, label: str) -> tuple[Path, str]:
    item = _exact_keys(value, HISTORICAL_RECEIPT_ASSET_KEYS, label)
    path = _secure_file(workspace, item.get("path"), f"{label}.path")
    expected = _hex(item.get("sha256"), f"{label}.sha256")
    size_bytes = _strict_integer(item.get("size_bytes"), f"{label}.size_bytes", minimum=1)
    if (
        size_bytes > MAX_COMPLETION_IMAGE_BYTES
        or item.get("mime_type") not in {"image/jpeg", "image/png"}
    ):
        raise FreshTargetError(f"{label} size or MIME binding drift")
    return path, expected


def _decimal_number(value: Any, label: str) -> Decimal:
    if not isinstance(value, (int, float, str)) or isinstance(value, bool):
        raise FreshTargetError(f"{label} must be a finite decimal number")
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise FreshTargetError(f"{label} must be a finite decimal number") from exc
    if not result.is_finite():
        raise FreshTargetError(f"{label} must be a finite decimal number")
    return result


def _frame_dhash(frame: bytes, label: str) -> str:
    if len(frame) != 72:
        raise FreshTargetError(f"{label} must contain exactly one normalized 9x8 frame")
    bits = 0
    for row in range(8):
        for column in range(8):
            bits = (bits << 1) | int(
                frame[row * 9 + column] > frame[row * 9 + column + 1]
            )
    return f"{bits:016x}"


def _tail_rgb_relation(video_frame: bytes, image_frame: bytes) -> dict[str, Any]:
    if len(video_frame) != TAIL_RGB_BYTES or len(image_frame) != TAIL_RGB_BYTES:
        raise FreshTargetError(
            "completion tail RGB relation requires two exact 180x320 RGB24 frames"
        )
    pixels = TAIL_RGB_WIDTH * TAIL_RGB_HEIGHT
    total_abs = 0
    total_squared = 0
    maximum = 0
    channel_abs = [0, 0, 0]
    y_abs = 0
    cb_abs = 0
    cr_abs = 0
    for offset in range(0, TAIL_RGB_BYTES, 3):
        red = video_frame[offset] - image_frame[offset]
        green = video_frame[offset + 1] - image_frame[offset + 1]
        blue = video_frame[offset + 2] - image_frame[offset + 2]
        differences = (red, green, blue)
        for channel, difference in enumerate(differences):
            absolute = abs(difference)
            total_abs += absolute
            total_squared += difference * difference
            channel_abs[channel] += absolute
            maximum = max(maximum, absolute)
        y_abs += abs(77 * red + 150 * green + 29 * blue)
        cb_abs += abs(-43 * red - 85 * green + 128 * blue)
        cr_abs += abs(128 * red - 107 * green - 21 * blue)

    block_metrics: dict[str, list[int]] = {}
    for block in (4, 20):
        sums = [0, 0, 0]
        blocks = 0
        for top in range(0, TAIL_RGB_HEIGHT, block):
            for left in range(0, TAIL_RGB_WIDTH, block):
                channel_sums = [0, 0, 0]
                for row in range(top, top + block):
                    row_offset = row * TAIL_RGB_WIDTH * 3
                    for column in range(left, left + block):
                        pixel_offset = row_offset + column * 3
                        for channel in range(3):
                            channel_sums[channel] += (
                                video_frame[pixel_offset + channel]
                                - image_frame[pixel_offset + channel]
                            )
                for channel in range(3):
                    sums[channel] += abs(channel_sums[channel])
                blocks += 1
        block_area = block * block
        if any(value > blocks * block_area * 6 for value in sums):
            raise FreshTargetError(
                f"completion last-frame {block}x{block} color-block relation drift"
            )
        block_metrics[str(block)] = sums

    if (
        total_abs > pixels * 3 * 6
        or total_squared > pixels * 3 * 64
        or any(value > pixels * 7 for value in channel_abs)
        or maximum > 64
        or y_abs > pixels * 6 * 256
        or cb_abs > pixels * 4 * 256
        or cr_abs > pixels * 4 * 256
    ):
        raise FreshTargetError(
            "completion last-frame RGB/Y/Cb/Cr pixel relation does not match the video tail"
        )
    return {
        "width": TAIL_RGB_WIDTH,
        "height": TAIL_RGB_HEIGHT,
        "rgb_abs_sum": total_abs,
        "rgb_squared_sum": total_squared,
        "rgb_max_delta": maximum,
        "channel_abs_sums": channel_abs,
        "y_abs_sum": y_abs,
        "cb_abs_sum": cb_abs,
        "cr_abs_sum": cr_abs,
        "block_abs_sums": block_metrics,
    }


def _kill_fork_worker(pid: int) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


def _guardian_lease_status(
    lease: dict[str, Any],
    deadline: float,
    *,
    terminate: bool,
) -> int | None:
    response, response_fds = _guardian_rpc(
        "terminate" if terminate else "poll",
        {
            "lease_id": lease["lease_id"],
            "identity": lease["identity"],
            "deadline": deadline,
        },
        deadline=deadline,
    )
    if response_fds:
        for fd in response_fds:
            os.close(fd)
        raise FreshTargetError("authority guardian lease status returned descriptors")
    value = response.get("returncode")
    if value is not None and (type(value) is not int or not -255 <= value <= 255):
        raise FreshTargetError("authority guardian lease returncode is invalid")
    return value


def _collect_fork_worker(
    lease: dict[str, Any],
    read_fd: int,
    deadline: float,
    label: str,
    *,
    limit: int = 512,
) -> bytes:
    buffer = bytearray()
    returncode: int | None = None
    selector = selectors.DefaultSelector()
    os.set_blocking(read_fd, False)
    selector.register(read_fd, selectors.EVENT_READ)
    try:
        while selector.get_map() or returncode is None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError(f"{label} exceeded its bounded worker deadline")
            if selector.get_map():
                for key, _ in selector.select(min(remaining, 0.05)):
                    try:
                        chunk = os.read(key.fd, min(64 * 1024, limit - len(buffer) + 1))
                    except BlockingIOError:
                        continue
                    if not chunk:
                        selector.unregister(key.fd)
                        continue
                    buffer.extend(chunk)
                    if len(buffer) > limit:
                        raise FreshTargetError(f"{label} exceeded its bounded worker output cap")
            if returncode is None:
                returncode = _guardian_lease_status(lease, deadline, terminate=False)
            if not selector.get_map() and returncode is None:
                time.sleep(min(0.005, max(0.0, remaining)))
        if returncode != 0:
            raise FreshTargetError(f"{label} bounded worker refused its input")
        return bytes(buffer)
    except BaseException:
        if returncode is None:
            try:
                _guardian_lease_status(lease, max(deadline, time.monotonic() + 5), terminate=True)
            except FreshTargetError:
                pass
        raise
    finally:
        selector.close()
        try:
            os.close(read_fd)
        except OSError:
            pass


def _bounded_media_hash_fd(fd: int, size_bytes: int, label: str, deadline: float) -> str:
    budget = _remaining_media_timeout(deadline, 120, f"{label} descriptor hash")
    if _IN_TOOL_GUARDIAN:
        return _guardian_hash_fd(fd, size_bytes, min(deadline, time.monotonic() + budget))
    if _ACTIVE_TOOL_GUARDIAN is None:
        with _tool_guardian_scope(deadline):
            return _bounded_media_hash_fd(fd, size_bytes, label, deadline)
    response, response_fds = _guardian_rpc(
        "fork",
        {"kind": "hash", "size": size_bytes, "deadline": min(deadline, time.monotonic() + budget)},
        fds=(fd,),
        deadline=deadline,
    )
    if response.get("streams") != ["stdout"] or len(response_fds) != 1:
        for item in response_fds:
            os.close(item)
        raise FreshTargetError(f"{label} bounded descriptor hash response drift")
    lease = {"lease_id": response.get("lease_id"), "identity": response.get("identity")}
    raw = _collect_fork_worker(
        lease,
        response_fds[0],
        min(deadline, time.monotonic() + budget),
        f"{label} descriptor hash",
        limit=128,
    )
    try:
        value = raw.decode("ascii").strip()
    except UnicodeDecodeError as exc:
        raise FreshTargetError(f"{label} bounded descriptor hash returned non-ASCII") from exc
    if HEX64.fullmatch(value) is None:
        raise FreshTargetError(f"{label} bounded descriptor hash failed")
    return value


def _bounded_media_copy_fd(
    source_fd: int,
    target_fd: int,
    size_bytes: int,
    label: str,
    deadline: float,
) -> tuple[str, str]:
    budget = _remaining_media_timeout(deadline, 180, f"{label} private snapshot copy")
    if _IN_TOOL_GUARDIAN:
        worker_deadline = min(deadline, time.monotonic() + budget)
        source_hash = hashlib.sha256()
        os.ftruncate(target_fd, 0)
        offset = 0
        while offset < size_bytes:
            if time.monotonic() >= worker_deadline:
                raise FreshTargetError(f"{label} private snapshot copy deadline")
            chunk = os.pread(source_fd, min(1024 * 1024, size_bytes - offset), offset)
            if not chunk:
                raise FreshTargetError(f"{label} private snapshot source truncated")
            written = 0
            while written < len(chunk):
                if time.monotonic() >= worker_deadline:
                    raise FreshTargetError(f"{label} private snapshot write deadline")
                count = os.pwrite(target_fd, chunk[written:], offset + written)
                if count <= 0:
                    raise FreshTargetError(f"{label} private snapshot write failed")
                written += count
            source_hash.update(chunk)
            offset += len(chunk)
        os.ftruncate(target_fd, size_bytes)
        os.fsync(target_fd)
        target_hash = _guardian_hash_fd(target_fd, size_bytes, worker_deadline)
        return source_hash.hexdigest(), target_hash
    if _ACTIVE_TOOL_GUARDIAN is None:
        with _tool_guardian_scope(deadline):
            return _bounded_media_copy_fd(source_fd, target_fd, size_bytes, label, deadline)
    response, response_fds = _guardian_rpc(
        "fork",
        {"kind": "copy", "size": size_bytes, "deadline": min(deadline, time.monotonic() + budget)},
        fds=(source_fd, target_fd),
        deadline=deadline,
    )
    if response.get("streams") != ["stdout"] or len(response_fds) != 1:
        for item in response_fds:
            os.close(item)
        raise FreshTargetError(f"{label} private snapshot response drift")
    lease = {"lease_id": response.get("lease_id"), "identity": response.get("identity")}
    raw = _collect_fork_worker(
        lease,
        response_fds[0],
        min(deadline, time.monotonic() + budget),
        f"{label} private snapshot copy",
        limit=256,
    )
    try:
        value = raw.decode("ascii").strip()
    except UnicodeDecodeError as exc:
        raise FreshTargetError(f"{label} private snapshot worker returned non-ASCII") from exc
    match = re.fullmatch(r"([0-9a-f]{64}) ([0-9a-f]{64}) (0|[1-9][0-9]*)", value)
    if (
        match is None
        or int(match.group(3)) != size_bytes
    ):
        raise FreshTargetError(f"{label} bounded private snapshot copy failed")
    return match.group(1), match.group(2)


def _open_completion_media_fd(
    path: Path, label: str, maximum_size: int, deadline: float
) -> tuple[int, dict[str, Any]]:
    if not path.is_absolute():
        raise FreshTargetError(f"{label} path must remain canonical")
    try:
        resolved = path.resolve(strict=True)
    except OSError as exc:
        raise FreshTargetError(f"{label} path became unavailable before descriptor open") from exc
    if resolved != path:
        raise FreshTargetError(f"{label} path must remain canonical")
    flags = _governed_read_only_flags()
    try:
        before = path.lstat()
        fd = os.open(path, flags)
    except OSError as exc:
        raise FreshTargetError(f"{label} cannot be opened without following links") from exc
    try:
        opened = os.fstat(fd)
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(before.st_mode)
            or not stat.S_ISREG(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or opened.st_size < 1
            or opened.st_size > maximum_size
        ):
            raise FreshTargetError(f"{label} descriptor identity, type or size is invalid")
        snapshot = {
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": stat.S_IFMT(opened.st_mode),
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "sha256": _bounded_media_hash_fd(fd, opened.st_size, label, deadline),
        }
        after_hash = os.fstat(fd)
        if any(
            snapshot[key] != value
            for key, value in {
                "dev": after_hash.st_dev,
                "ino": after_hash.st_ino,
                "size": after_hash.st_size,
                "mode": stat.S_IFMT(after_hash.st_mode),
                "mtime_ns": after_hash.st_mtime_ns,
                "ctime_ns": after_hash.st_ctime_ns,
            }.items()
        ):
            raise FreshTargetError(f"{label} changed while anchoring its descriptor")
        return fd, snapshot
    except BaseException:
        os.close(fd)
        raise


def _assert_completion_media_fd_stable(
    path: Path,
    fd: int,
    snapshot: dict[str, Any],
    label: str,
    maximum_size: int,
    deadline: float,
) -> None:
    current = os.fstat(fd)
    current_values = {
        "dev": current.st_dev,
        "ino": current.st_ino,
        "size": current.st_size,
        "mode": stat.S_IFMT(current.st_mode),
        "mtime_ns": current.st_mtime_ns,
        "ctime_ns": current.st_ctime_ns,
    }
    if any(snapshot[key] != value for key, value in current_values.items()):
        raise FreshTargetError(f"{label} anchored descriptor changed during mechanical QC")
    if _bounded_media_hash_fd(fd, current.st_size, label, deadline) != snapshot["sha256"]:
        raise FreshTargetError(f"{label} anchored bytes changed during mechanical QC")
    path_fd, path_snapshot = _open_completion_media_fd(path, label, maximum_size, deadline)
    try:
        if any(
            path_snapshot[key] != snapshot[key]
            for key in ("dev", "ino", "size", "mode", "mtime_ns", "ctime_ns", "sha256")
        ):
            raise FreshTargetError(f"{label} canonical pathname changed during mechanical QC")
    finally:
        os.close(path_fd)


def _private_media_snapshot_fd(
    source_fd: int,
    source_snapshot: dict[str, Any],
    expected_sha256: str,
    expected_size_bytes: int,
    label: str,
    deadline: float,
) -> tuple[int, dict[str, Any]]:
    if (
        source_snapshot.get("sha256") != expected_sha256
        or source_snapshot.get("size") != expected_size_bytes
    ):
        raise FreshTargetError(f"{label} anchored bytes do not match declared SHA/size")
    directory = Path(_minimal_subprocess_env()["TMPDIR"])
    try:
        canonical = directory.resolve(strict=True)
        info = canonical.stat()
    except OSError as exc:
        raise FreshTargetError("media snapshot directory is unavailable") from exc
    if (
        directory != canonical
        or any(node.is_symlink() for node in (canonical, *canonical.parents))
        or not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o700
        or (hasattr(os, "getuid") and info.st_uid != os.getuid())
    ):
        raise FreshTargetError("media snapshot directory must be canonical owned 0700")
    snapshot_fd = -1
    snapshot_path: Path | None = None
    try:
        snapshot_fd, raw_path = tempfile.mkstemp(
            prefix=".dsh-completion-media-", suffix=".snapshot", dir=str(canonical)
        )
        snapshot_path = Path(raw_path)
        os.fchmod(snapshot_fd, 0o600)
        created_info = os.fstat(snapshot_fd)
        path_info = snapshot_path.lstat()
        if (
            (path_info.st_dev, path_info.st_ino)
            != (created_info.st_dev, created_info.st_ino)
            or not stat.S_ISREG(created_info.st_mode)
            or stat.S_IMODE(created_info.st_mode) != 0o600
        ):
            raise FreshTargetError(f"{label} private snapshot creation identity drift")
        snapshot_path.unlink()
        snapshot_path = None
        source_before = os.fstat(source_fd)
        if any(
            source_snapshot[key] != value
            for key, value in {
                "dev": source_before.st_dev,
                "ino": source_before.st_ino,
                "size": source_before.st_size,
                "mode": stat.S_IFMT(source_before.st_mode),
                "mtime_ns": source_before.st_mtime_ns,
                "ctime_ns": source_before.st_ctime_ns,
            }.items()
        ):
            raise FreshTargetError(f"{label} changed before private snapshot")
        source_hash, snapshot_hash = _bounded_media_copy_fd(
            source_fd,
            snapshot_fd,
            expected_size_bytes,
            label,
            deadline,
        )
        source_after = os.fstat(source_fd)
        if any(
            source_snapshot[key] != value
            for key, value in {
                "dev": source_after.st_dev,
                "ino": source_after.st_ino,
                "size": source_after.st_size,
                "mode": stat.S_IFMT(source_after.st_mode),
                "mtime_ns": source_after.st_mtime_ns,
                "ctime_ns": source_after.st_ctime_ns,
            }.items()
        ) or source_hash != expected_sha256:
            raise FreshTargetError(f"{label} changed while creating private snapshot")
        snapshot_info = os.fstat(snapshot_fd)
        snapshot = {
            "dev": snapshot_info.st_dev,
            "ino": snapshot_info.st_ino,
            "size": snapshot_info.st_size,
            "mode": stat.S_IFMT(snapshot_info.st_mode),
            "mtime_ns": snapshot_info.st_mtime_ns,
            "ctime_ns": snapshot_info.st_ctime_ns,
            "sha256": snapshot_hash,
        }
        if (
            stat.S_IMODE(snapshot_info.st_mode) != 0o600
            or snapshot["size"] != expected_size_bytes
            or snapshot["sha256"] != expected_sha256
        ):
            raise FreshTargetError(f"{label} private snapshot does not match declared bytes")
        os.lseek(snapshot_fd, 0, os.SEEK_SET)
        return snapshot_fd, snapshot
    except BaseException:
        if snapshot_path is not None:
            try:
                path_info = snapshot_path.lstat()
                if snapshot_fd >= 0:
                    opened = os.fstat(snapshot_fd)
                    if (path_info.st_dev, path_info.st_ino) == (opened.st_dev, opened.st_ino):
                        snapshot_path.unlink()
            except OSError:
                pass
        if snapshot_fd >= 0:
            os.close(snapshot_fd)
        raise


def _bounded_media_fd_command(
    command: list[str],
    input_fd: int,
    *,
    timeout: int,
    **kwargs: Any,
) -> subprocess.CompletedProcess[Any]:
    if command.count(MEDIA_FD_PLACEHOLDER) != 1 or "pass_fds" in kwargs:
        raise FreshTargetError("media descriptor command must contain one governed input")
    try:
        os.lseek(input_fd, 0, os.SEEK_SET)
        child_fd = os.dup(input_fd)
    except OSError as exc:
        raise FreshTargetError("media descriptor cannot be prepared for decoder child") from exc
    try:
        resolved = [
            f"/dev/fd/{child_fd}" if item == MEDIA_FD_PLACEHOLDER else item
            for item in command
        ]
        return _bounded_media_command(
            resolved, timeout=timeout, pass_fds=(child_fd,), **kwargs
        )
    finally:
        os.close(child_fd)


def _strict_json_object(raw: Any, label: str) -> dict[str, Any]:
    if not isinstance(raw, str):
        raise FreshTargetError(f"{label} did not return bounded UTF-8 JSON")

    def no_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        value: dict[str, Any] = {}
        for key, item in pairs:
            if not isinstance(key, str) or key in value:
                raise FreshTargetError(f"{label} contains a duplicate or non-string key")
            value[key] = item
        return value

    def no_nonfinite_constant(value: str) -> Any:
        raise FreshTargetError(f"{label} contains forbidden non-finite JSON value {value}")

    try:
        value = json.loads(
            raw,
            object_pairs_hook=no_duplicate_pairs,
            parse_constant=no_nonfinite_constant,
        )
    except json.JSONDecodeError as exc:
        raise FreshTargetError(f"{label} returned invalid JSON") from exc
    if not isinstance(value, dict):
        raise FreshTargetError(f"{label} returned a non-object JSON value")
    return value


def _strict_decoder_json(raw: Any, label: str, expected_keys: set[str]) -> dict[str, Any]:
    return _exact_keys(_strict_json_object(raw, label), expected_keys, label)


def _decoder_decimal_string(value: Any, label: str) -> Decimal:
    if not isinstance(value, str):
        raise FreshTargetError(f"{label} must be one finite decoder decimal string")
    return _decimal_number(value, label)


def _decoder_count(value: Any, label: str, *, minimum: int = 0) -> int:
    if not isinstance(value, str) or re.fullmatch(r"(?:0|[1-9][0-9]*)", value) is None:
        raise FreshTargetError(f"{label} must be one canonical decoder integer string")
    result = int(value)
    if result < minimum:
        raise FreshTargetError(f"{label} is below its governed minimum")
    return result


def _decoder_fraction(value: Any, label: str, *, allow_zero: bool = False) -> Fraction:
    if not isinstance(value, str):
        raise FreshTargetError(f"{label} must be one canonical decoder fraction")
    if allow_zero and value == "0/0":
        return Fraction(0, 1)
    if re.fullmatch(r"(?:0|[1-9][0-9]*)/[1-9][0-9]*", value) is None:
        raise FreshTargetError(f"{label} must be one canonical decoder fraction")
    return Fraction(value)


def _media_tool_identity(path: Path) -> tuple[int, int, int, int, int, int]:
    info = path.stat()
    return (
        info.st_dev,
        info.st_ino,
        info.st_size,
        info.st_mode,
        info.st_mtime_ns,
        info.st_ctime_ns,
    )


def _assert_single_image_container(fd: int, mime_type: str, deadline: float) -> None:
    size = os.fstat(fd).st_size
    try:
        raw = bytearray()
        offset = 0
        while offset < size:
            _remaining_media_timeout(
                deadline, 1, "completion last-frame image container read"
            )
            chunk = os.pread(fd, min(1024 * 1024, size - offset), offset)
            if not chunk:
                raise FreshTargetError("completion last-frame image truncated during EOF proof")
            raw.extend(chunk)
            offset += len(chunk)
    except OSError as exc:
        raise FreshTargetError("completion last-frame image cannot be read for EOF proof") from exc
    data = bytes(raw)
    if mime_type == "image/jpeg":
        position = 2
        entropy = False
        while position < len(data):
            if entropy:
                marker_start = data.find(b"\xff", position)
                if marker_start < 0 or marker_start + 1 >= len(data):
                    break
                marker_position = marker_start + 1
                while marker_position < len(data) and data[marker_position] == 0xFF:
                    marker_position += 1
                if marker_position >= len(data):
                    break
                marker = data[marker_position]
                if marker == 0x00 or 0xD0 <= marker <= 0xD7:
                    position = marker_position + 1
                    continue
                position = marker_start
                entropy = False
                continue
            if data[position] != 0xFF:
                break
            marker_position = position + 1
            while marker_position < len(data) and data[marker_position] == 0xFF:
                marker_position += 1
            if marker_position >= len(data):
                break
            marker = data[marker_position]
            position = marker_position + 1
            if marker == 0xD9:
                if position != len(data):
                    break
                return
            if marker == 0xD8:
                break
            if marker == 0x01 or 0xD0 <= marker <= 0xD7:
                continue
            if position + 2 > len(data):
                break
            segment_length = int.from_bytes(data[position : position + 2], "big")
            if segment_length < 2 or position + segment_length > len(data):
                break
            position += segment_length
            if marker == 0xDA:
                entropy = True
        raise FreshTargetError(
            "completion last-frame JPEG must contain one complete image and no trailing payload"
        )
    if mime_type != "image/png" or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise FreshTargetError("completion last-frame image container does not match its MIME")
    offset = 8
    chunks = 0
    saw_ihdr = False
    while offset < len(data):
        if len(data) - offset < 12:
            raise FreshTargetError("completion last-frame PNG chunk envelope is truncated")
        length = int.from_bytes(data[offset : offset + 4], "big")
        chunk_type = data[offset + 4 : offset + 8]
        end = offset + 12 + length
        if end > len(data):
            raise FreshTargetError("completion last-frame PNG chunk payload is truncated")
        chunks += 1
        if chunks > 100000:
            raise FreshTargetError("completion last-frame PNG has too many chunks")
        if chunks == 1:
            saw_ihdr = chunk_type == b"IHDR" and length == 13
        if chunk_type == b"IEND":
            if length != 0 or end != len(data) or not saw_ihdr:
                raise FreshTargetError(
                    "completion last-frame PNG must end at one valid IEND chunk"
                )
            return
        offset = end
    raise FreshTargetError("completion last-frame PNG lacks one terminal IEND chunk")


def _remaining_media_timeout(deadline: float, maximum: float, label: str) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise FreshTargetError(f"{label} exceeded the completion-media wall-time limit")
    return min(maximum, remaining)


def _completion_media_probe_from_fds(
    video_fd: int,
    last_frame_fd: int,
    last_frame_mime_type: str,
    *,
    deadline: float | None = None,
) -> dict[str, Any]:
    """Rebuild one completion's media QC from bounded, pinned local decoders."""
    ffprobe = FFPROBE_PATH
    ffmpeg = FFMPEG_PATH
    if deadline is None:
        deadline = time.monotonic() + 300
    _remaining_media_timeout(deadline, 1, "completion media header read")
    try:
        video_header = os.pread(video_fd, 12, 0)
        image_header = os.pread(last_frame_fd, 12, 0)
    except OSError as exc:
        raise FreshTargetError("completion media headers are unreadable") from exc
    if len(video_header) < 8 or video_header[4:8] != b"ftyp":
        raise FreshTargetError("completion video magic is not an ISO BMFF MP4")
    expected_image_codec: str
    if last_frame_mime_type == "image/jpeg":
        if not image_header.startswith(b"\xff\xd8\xff"):
            raise FreshTargetError("completion last-frame MIME does not match JPEG magic")
        expected_image_codec = "mjpeg"
    elif last_frame_mime_type == "image/png":
        if not image_header.startswith(b"\x89PNG\r\n\x1a\n"):
            raise FreshTargetError("completion last-frame MIME does not match PNG magic")
        expected_image_codec = "png"
    else:
        raise FreshTargetError("completion last-frame MIME is unsupported")
    _assert_single_image_container(last_frame_fd, last_frame_mime_type, deadline)

    protocol_args = ["-protocol_whitelist", "file,pipe"]
    probe = _bounded_media_fd_command(
        [
            str(ffprobe), "-v", "error", *protocol_args,
            "-count_frames", "-count_packets",
            "-show_entries",
            (
                "format=format_name,start_time,duration:"
                "stream=index,codec_type,codec_name,width,height,avg_frame_rate,"
                "r_frame_rate,start_time,duration,nb_read_frames,nb_read_packets,"
                "sample_rate,channels,channel_layout"
            ),
            "-of", "json", MEDIA_FD_PLACEHOLDER,
        ],
        video_fd,
        timeout=_remaining_media_timeout(deadline, 30, "completion video probe"),
        text=True,
        capture_output=True,
        stdout_limit=MAX_MEDIA_PROBE_JSON_BYTES,
    )
    if probe.returncode != 0 or probe.stderr:
        raise FreshTargetError("ffprobe failed for completion video")
    value = _strict_decoder_json(
        probe.stdout,
        "ffprobe completion video JSON",
        {"programs", "stream_groups", "streams", "format"},
    )
    if value.get("programs") != [] or value.get("stream_groups") != []:
        raise FreshTargetError("completion video must not contain programs or stream groups")
    streams = value.get("streams")
    media_format = value.get("format")
    if not isinstance(streams, list) or not isinstance(media_format, dict):
        raise FreshTargetError("ffprobe completion video result is incomplete")
    video_keys = {
        "index", "codec_name", "codec_type", "width", "height", "r_frame_rate",
        "avg_frame_rate", "start_time", "duration", "nb_read_frames", "nb_read_packets",
    }
    audio_keys = {
        "index", "codec_name", "codec_type", "sample_rate", "channels", "channel_layout",
        "r_frame_rate", "avg_frame_rate", "start_time", "duration", "nb_read_frames",
        "nb_read_packets",
    }
    typed_streams: list[dict[str, Any]] = []
    for index, item in enumerate(streams):
        if not isinstance(item, dict):
            raise FreshTargetError("completion video stream entry must be an object")
        codec_type = item.get("codec_type")
        if codec_type == "video":
            typed_streams.append(_exact_keys(item, video_keys, f"completion video stream[{index}]"))
        elif codec_type == "audio":
            typed_streams.append(_exact_keys(item, audio_keys, f"completion audio stream[{index}]"))
        else:
            raise FreshTargetError("completion video contains a non-audio/video stream")
    video_streams = [item for item in typed_streams if item["codec_type"] == "video"]
    audio_streams = [item for item in typed_streams if item["codec_type"] == "audio"]
    stream_types = sorted(item["codec_type"] for item in typed_streams)
    if len(video_streams) != 1 or len(audio_streams) != 1 or len(streams) != 2:
        raise FreshTargetError(
            "completion video stream set must be exactly one video plus one audio"
        )
    _exact_keys(
        media_format,
        {"format_name", "start_time", "duration"},
        "completion video format",
    )
    format_names = str(media_format.get("format_name", "")).split(",")
    if "mp4" not in format_names:
        raise FreshTargetError("completion video decoder did not identify MP4")
    video = video_streams[0]
    audio = audio_streams[0]
    if video.get("index") != 0 or audio.get("index") != 1:
        raise FreshTargetError("completion video stream indexes must be governed video=0/audio=1")
    for stream, label in ((video, "video"), (audio, "audio")):
        codec_name = stream.get("codec_name")
        if (
            not isinstance(codec_name, str)
            or not codec_name
            or len(codec_name) > 64
            or re.fullmatch(r"[A-Za-z0-9._-]+", codec_name) is None
        ):
            raise FreshTargetError(f"completion {label} codec name is invalid")
    duration = _decoder_decimal_string(
        media_format.get("duration"), "completion video format.duration"
    )
    format_start = _decoder_decimal_string(
        media_format.get("start_time"), "completion video format.start_time"
    )
    width = _strict_integer(video.get("width"), "completion video width", minimum=1)
    height = _strict_integer(video.get("height"), "completion video height", minimum=1)
    avg_frame_rate = _decoder_fraction(
        video.get("avg_frame_rate"), "completion video avg_frame_rate"
    )
    r_frame_rate = _decoder_fraction(video.get("r_frame_rate"), "completion video r_frame_rate")
    decoded_frames = _decoder_count(
        video.get("nb_read_frames"), "completion video decoded frame count", minimum=1
    )
    video_packets = _decoder_count(
        video.get("nb_read_packets"), "completion video packet count", minimum=1
    )
    video_start = _decoder_decimal_string(
        video.get("start_time"), "completion video stream.start_time"
    )
    video_duration = _decoder_decimal_string(
        video.get("duration"), "completion video stream.duration"
    )
    if (
        duration < Decimal("14")
        or duration > Decimal("21")
        or width != 720
        or height != 1280
        or avg_frame_rate != Fraction(24, 1)
        or r_frame_rate != Fraction(24, 1)
        or abs(format_start) > STREAM_START_TOLERANCE
        or abs(video_start - format_start) > STREAM_START_TOLERANCE
        or abs(video_duration - duration) > STREAM_DURATION_TOLERANCE
        or decoded_frames != video_packets
        or abs(Decimal(decoded_frames) - video_duration * Decimal(24)) > FRAME_COUNT_TOLERANCE
        or decoded_frames > MAX_COMPLETION_DECODED_FRAMES
    ):
        raise FreshTargetError("completion video probe is outside the governed media envelope")

    sample_rate = _decoder_count(
        audio.get("sample_rate"), "completion audio sample_rate", minimum=1
    )
    channels = _strict_integer(audio.get("channels"), "completion audio channels", minimum=1)
    channel_layout = audio.get("channel_layout")
    audio_start = _decoder_decimal_string(
        audio.get("start_time"), "completion audio stream.start_time"
    )
    audio_duration = _decoder_decimal_string(
        audio.get("duration"), "completion audio stream.duration"
    )
    audio_frames = _decoder_count(
        audio.get("nb_read_frames"), "completion audio decoded frame count", minimum=1
    )
    audio_packets = _decoder_count(
        audio.get("nb_read_packets"), "completion audio packet count", minimum=1
    )
    audio_avg_rate = _decoder_fraction(
        audio.get("avg_frame_rate"), "completion audio avg_frame_rate", allow_zero=True
    )
    audio_r_rate = _decoder_fraction(
        audio.get("r_frame_rate"), "completion audio r_frame_rate", allow_zero=True
    )
    if (
        sample_rate < 8000
        or sample_rate > 192000
        or channels > 8
        or not isinstance(channel_layout, str)
        or not channel_layout
        or len(channel_layout) > 64
        or audio_avg_rate != Fraction(0, 1)
        or audio_r_rate != Fraction(0, 1)
        or abs(audio_start - format_start) > STREAM_START_TOLERANCE
        or abs((audio_start + audio_duration) - (format_start + duration))
        > STREAM_DURATION_TOLERANCE
        or Decimal(audio_frames) <= audio_duration * MIN_AUDIO_FRAMES_PER_SECOND
        or Decimal(audio_frames) > audio_duration * Decimal(sample_rate)
        or abs(audio_packets - audio_frames) > 2
    ):
        raise FreshTargetError("completion audio stream does not cover the governed full video")

    frame_probe = _bounded_media_fd_command(
        [
            str(ffprobe), "-v", "error", *protocol_args, "-select_streams", "v:0",
            "-show_frames", "-show_entries", "frame=best_effort_timestamp_time",
            "-of", "json", MEDIA_FD_PLACEHOLDER,
        ],
        video_fd,
        timeout=_remaining_media_timeout(deadline, 60, "completion video frame cadence probe"),
        text=True,
        capture_output=True,
        stdout_limit=MAX_MEDIA_PTS_JSON_BYTES,
    )
    if frame_probe.returncode != 0 or frame_probe.stderr:
        raise FreshTargetError("ffprobe failed for completion video frame cadence")
    frame_value = _strict_decoder_json(
        frame_probe.stdout, "ffprobe completion frame JSON", {"frames"}
    )
    frames = frame_value.get("frames")
    if not isinstance(frames, list) or len(frames) != decoded_frames:
        raise FreshTargetError("completion decoded frame cadence count is inconsistent")
    frame_times: list[Decimal] = []
    for index, frame in enumerate(frames):
        if not isinstance(frame, dict):
            raise FreshTargetError("completion decoded frame cadence entry is not an object")
        allowed = {"best_effort_timestamp_time"}
        if "side_data_list" in frame:
            allowed.add("side_data_list")
        _exact_keys(frame, allowed, f"completion decoded frame cadence[{index}]")
        side_data = frame.get("side_data_list")
        if side_data is not None:
            if not isinstance(side_data, list) or not 1 <= len(side_data) <= 8:
                raise FreshTargetError("completion decoded frame side data is invalid")
            for side_index, side_item in enumerate(side_data):
                item = _exact_keys(
                    side_item,
                    {"side_data_type"},
                    f"completion decoded frame side_data[{side_index}]",
                )
                if item.get("side_data_type") != "H.26[45] User Data Unregistered SEI message":
                    raise FreshTargetError("completion decoded frame contains unknown side data")
        frame_times.append(
            _decoder_decimal_string(
                frame.get("best_effort_timestamp_time"),
                f"completion decoded frame cadence[{index}].timestamp",
            )
        )
    expected_delta = Decimal(1) / Decimal(24)
    if abs(frame_times[0] - video_start) > STREAM_START_TOLERANCE:
        raise FreshTargetError("completion decoded frame cadence start drift")
    if any(
        later <= earlier or abs((later - earlier) - expected_delta) > FRAME_DELTA_TOLERANCE
        for earlier, later in zip(frame_times, frame_times[1:])
    ):
        raise FreshTargetError("completion decoded frame PTS cadence is not exact 24fps")
    if abs((frame_times[-1] + expected_delta) - (video_start + video_duration)) > STREAM_DURATION_TOLERANCE:
        raise FreshTargetError("completion decoded frame cadence does not cover its video stream")

    decode = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-i", MEDIA_FD_PLACEHOLDER, "-map", "0:v:0", "-map", "0:a:0",
            "-f", "null", "-",
        ],
        video_fd,
        timeout=_remaining_media_timeout(deadline, 120, "completion video full decode"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    if decode.returncode != 0 or decode.stderr:
        raise FreshTargetError("completion video full audio/video decode failed")

    image_probe = _bounded_media_fd_command(
        [
            str(ffprobe), "-v", "error", *protocol_args,
            "-count_frames", "-count_packets", "-show_entries",
            "stream=index,codec_type,codec_name,width,height,nb_read_frames,nb_read_packets",
            "-of", "json", "-f", "image2pipe",
            MEDIA_FD_PLACEHOLDER,
        ],
        last_frame_fd,
        timeout=_remaining_media_timeout(deadline, 30, "completion last-frame probe"),
        text=True,
        capture_output=True,
        stdout_limit=MAX_IMAGE_PROBE_JSON_BYTES,
    )
    if image_probe.returncode != 0 or image_probe.stderr:
        raise FreshTargetError("ffprobe failed for completion last-frame image")
    image_value = _strict_decoder_json(
        image_probe.stdout,
        "ffprobe completion last-frame JSON",
        {"programs", "stream_groups", "streams"},
    )
    if image_value.get("programs") != [] or image_value.get("stream_groups") != []:
        raise FreshTargetError("completion last-frame must not contain programs or stream groups")
    image_streams = image_value.get("streams")
    if not isinstance(image_streams, list) or len(image_streams) != 1:
        raise FreshTargetError("completion last-frame must decode as exactly one image stream")
    image_stream = _exact_keys(
        image_streams[0],
        {
            "index", "codec_name", "codec_type", "width", "height",
            "nb_read_frames", "nb_read_packets",
        },
        "completion last-frame image stream",
    )
    if (
        image_stream.get("index") != 0
        or image_stream.get("codec_type") != "video"
        or image_stream.get("codec_name") != expected_image_codec
        or image_stream.get("width") != width
        or image_stream.get("height") != height
        or _decoder_count(
            image_stream.get("nb_read_frames"),
            "completion last-frame decoded frame count",
            minimum=1,
        )
        != 1
        or _decoder_count(
            image_stream.get("nb_read_packets"),
            "completion last-frame packet count",
            minimum=1,
        )
        != 1
    ):
        raise FreshTargetError("completion last-frame decoder, codec or dimensions drift")

    image_decode = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-f", "image2pipe", "-i", MEDIA_FD_PLACEHOLDER,
            "-map", "0:v:0", "-f", "null", "-",
        ],
        last_frame_fd,
        timeout=_remaining_media_timeout(deadline, 30, "completion last-frame full decode"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    if image_decode.returncode != 0 or image_decode.stderr:
        raise FreshTargetError("completion last-frame full EOF decode failed")

    tail = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-i", MEDIA_FD_PLACEHOLDER, "-map", "0:v:0",
            "-vf", f"select=eq(n\\,{decoded_frames - 1}),scale=9:8,format=gray",
            "-vsync", "0", "-frames:v", "1", "-f", "rawvideo", "pipe:1",
        ],
        video_fd,
        timeout=_remaining_media_timeout(deadline, 120, "completion final-frame extraction"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdout_limit=MAX_NORMALIZED_FRAME_BYTES,
    )
    image = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-f", "image2pipe", "-i", MEDIA_FD_PLACEHOLDER,
            "-map", "0:v:0", "-vf", "scale=9:8,format=gray",
            "-frames:v", "1", "-f", "rawvideo", "pipe:1",
        ],
        last_frame_fd,
        timeout=_remaining_media_timeout(deadline, 30, "completion last-frame normalization"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdout_limit=MAX_NORMALIZED_FRAME_BYTES,
    )
    if tail.returncode != 0 or tail.stderr:
        raise FreshTargetError("completion video final decoded frame extraction failed")
    if image.returncode != 0 or image.stderr:
        raise FreshTargetError("completion last-frame image decode failed")
    tail_dhash = _frame_dhash(tail.stdout, "completion video final decoded frame")
    image_dhash = _frame_dhash(image.stdout, "completion last-frame image")
    if tail_dhash != image_dhash:
        raise FreshTargetError(
            "completion last-frame image does not match the video final decoded frame"
        )
    tail_rgb = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-i", MEDIA_FD_PLACEHOLDER, "-map", "0:v:0",
            "-vf",
            (
                f"select=eq(n\\,{decoded_frames - 1}),"
                f"scale={TAIL_RGB_WIDTH}:{TAIL_RGB_HEIGHT}:flags=area,format=rgb24"
            ),
            "-vsync", "0", "-frames:v", "1", "-f", "rawvideo", "pipe:1",
        ],
        video_fd,
        timeout=_remaining_media_timeout(
            deadline, 120, "completion final-frame RGB extraction"
        ),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdout_limit=MAX_TAIL_RGB_BYTES,
    )
    image_rgb = _bounded_media_fd_command(
        [
            str(ffmpeg), "-nostdin", "-v", "error", "-xerror", *protocol_args,
            "-f", "image2pipe", "-i", MEDIA_FD_PLACEHOLDER,
            "-map", "0:v:0",
            "-vf",
            f"scale={TAIL_RGB_WIDTH}:{TAIL_RGB_HEIGHT}:flags=area,format=rgb24",
            "-frames:v", "1", "-f", "rawvideo", "pipe:1",
        ],
        last_frame_fd,
        timeout=_remaining_media_timeout(
            deadline, 30, "completion last-frame RGB extraction"
        ),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdout_limit=MAX_TAIL_RGB_BYTES,
    )
    if tail_rgb.returncode != 0 or tail_rgb.stderr:
        raise FreshTargetError("completion video final RGB frame extraction failed")
    if image_rgb.returncode != 0 or image_rgb.stderr:
        raise FreshTargetError("completion last-frame RGB image extraction failed")
    rgb_relation = _tail_rgb_relation(tail_rgb.stdout, image_rgb.stdout)
    return {
        "passed": True,
        "duration_seconds": duration,
        "width": width,
        "height": height,
        "audio_track_present": True,
        "avg_frame_rate": "24/1",
        "errors": [],
        "probe_passed": True,
        "complete_decode_passed": True,
        "last_frame_decode_passed": True,
        "video_streams": 1,
        "audio_streams": 1,
        "total_streams": 2,
        "stream_types": stream_types,
        "last_frame_dhash": image_dhash,
        "last_frame_rgb_relation": rgb_relation,
    }


def _clamped_completion_media_deadline(flow_deadline: float | None) -> float:
    single_deadline = time.monotonic() + MAX_SINGLE_COMPLETION_MEDIA_SECONDS
    return single_deadline if flow_deadline is None else min(flow_deadline, single_deadline)


def _completion_media_probe_impl(
    video_path: Path,
    last_frame_path: Path,
    last_frame_mime_type: str,
    *,
    video_sha256: str,
    video_size_bytes: int,
    last_frame_sha256: str,
    last_frame_size_bytes: int,
    deadline: float | None = None,
) -> dict[str, Any]:
    deadline = _clamped_completion_media_deadline(deadline)
    _remaining_media_timeout(deadline, 1, "completion media flow")
    video_fd, video_snapshot = _open_completion_media_fd(
        video_path, "completion video", MAX_COMPLETION_VIDEO_BYTES, deadline
    )
    try:
        last_frame_fd, last_frame_snapshot = _open_completion_media_fd(
            last_frame_path, "completion last-frame", MAX_COMPLETION_IMAGE_BYTES, deadline
        )
    except BaseException:
        os.close(video_fd)
        raise
    video_snapshot_fd = -1
    last_frame_snapshot_fd = -1
    try:
        video_snapshot_fd, video_private_snapshot = _private_media_snapshot_fd(
            video_fd,
            video_snapshot,
            video_sha256,
            video_size_bytes,
            "completion video",
            deadline,
        )
        last_frame_snapshot_fd, last_frame_private_snapshot = _private_media_snapshot_fd(
            last_frame_fd,
            last_frame_snapshot,
            last_frame_sha256,
            last_frame_size_bytes,
            "completion last-frame",
            deadline,
        )
        _remaining_media_timeout(deadline, 1, "completion media snapshot flow")
        result = _completion_media_probe_from_fds(
            video_snapshot_fd,
            last_frame_snapshot_fd,
            last_frame_mime_type,
            deadline=deadline,
        )
        for snapshot_fd, snapshot, label in (
            (video_snapshot_fd, video_private_snapshot, "completion video snapshot"),
            (
                last_frame_snapshot_fd,
                last_frame_private_snapshot,
                "completion last-frame snapshot",
            ),
        ):
            current = os.fstat(snapshot_fd)
            if any(
                snapshot[key] != value
                for key, value in {
                    "dev": current.st_dev,
                    "ino": current.st_ino,
                    "size": current.st_size,
                    "mode": stat.S_IFMT(current.st_mode),
                    "mtime_ns": current.st_mtime_ns,
                    "ctime_ns": current.st_ctime_ns,
                }.items()
            ) or _bounded_media_hash_fd(
                snapshot_fd, current.st_size, label, deadline
            ) != snapshot["sha256"]:
                raise FreshTargetError(f"{label} changed during decoder replay")
        _assert_completion_media_fd_stable(
            video_path,
            video_fd,
            video_snapshot,
            "completion video",
            MAX_COMPLETION_VIDEO_BYTES,
            deadline,
        )
        _assert_completion_media_fd_stable(
            last_frame_path,
            last_frame_fd,
            last_frame_snapshot,
            "completion last-frame",
            MAX_COMPLETION_IMAGE_BYTES,
            deadline,
        )
        result.update({
            "video_sha256": video_snapshot["sha256"],
            "video_size_bytes": video_snapshot["size"],
            "last_frame_sha256": last_frame_snapshot["sha256"],
            "last_frame_size_bytes": last_frame_snapshot["size"],
        })
        return result
    finally:
        if last_frame_snapshot_fd >= 0:
            os.close(last_frame_snapshot_fd)
        if video_snapshot_fd >= 0:
            os.close(video_snapshot_fd)
        os.close(last_frame_fd)
        os.close(video_fd)


def _completion_media_probe(
    video_path: Path,
    last_frame_path: Path,
    last_frame_mime_type: str,
    *,
    video_sha256: str,
    video_size_bytes: int,
    last_frame_sha256: str,
    last_frame_size_bytes: int,
    deadline: float | None = None,
) -> dict[str, Any]:
    deadline = _clamped_completion_media_deadline(deadline)
    if _ACTIVE_TOOL_GUARDIAN is not None:
        return _completion_media_probe_impl(
            video_path,
            last_frame_path,
            last_frame_mime_type,
            video_sha256=video_sha256,
            video_size_bytes=video_size_bytes,
            last_frame_sha256=last_frame_sha256,
            last_frame_size_bytes=last_frame_size_bytes,
            deadline=deadline,
        )
    with _tool_guardian_scope(deadline):
        return _completion_media_probe_impl(
            video_path,
            last_frame_path,
            last_frame_mime_type,
            video_sha256=video_sha256,
            video_size_bytes=video_size_bytes,
            last_frame_sha256=last_frame_sha256,
            last_frame_size_bytes=last_frame_size_bytes,
            deadline=deadline,
        )


def _assert_completion_media_qc(
    receipt: dict[str, Any],
    actual: dict[str, Any],
    expected_duration_seconds: int,
    label: str,
) -> None:
    qc = receipt.get("qc")
    if not isinstance(qc, dict):
        raise FreshTargetError(f"{label}.qc must be an object")
    expected_duration = Decimal(expected_duration_seconds)
    actual_duration = actual.get("duration_seconds")
    if not isinstance(actual_duration, Decimal) or not actual_duration.is_finite():
        raise FreshTargetError(f"{label} actual duration proof is invalid")
    declared_duration = _decimal_number(qc.get("duration_seconds"), f"{label}.qc.duration_seconds")
    if abs(declared_duration - actual_duration) > COMPLETION_DECLARED_DURATION_TOLERANCE:
        raise FreshTargetError(f"{label}.qc.duration_seconds does not match actual ffprobe duration")
    if abs(actual_duration - expected_duration) > COMPLETION_DURATION_TOLERANCE:
        raise FreshTargetError(f"{label} actual duration does not match its governed job profile")
    if (
        actual.get("video_sha256") != receipt["video"].get("sha256")
        or actual.get("video_size_bytes") != receipt["video"].get("size_bytes")
        or actual.get("last_frame_sha256") != receipt["last_frame"].get("sha256")
        or actual.get("last_frame_size_bytes") != receipt["last_frame"].get("size_bytes")
    ):
        raise FreshTargetError(f"{label} media descriptors do not match receipt SHA/size bindings")
    fields = (
        "passed", "width", "height", "audio_track_present", "avg_frame_rate", "errors",
        "probe_passed", "complete_decode_passed", "last_frame_decode_passed",
    )
    if any(not _same_typed_scalar(qc.get(field), actual.get(field)) for field in fields):
        raise FreshTargetError(f"{label}.qc does not match rebuilt completion media evidence")
    if set(receipt) == COMPLETION_KEYS:
        current_fields = ("video_streams", "audio_streams", "total_streams", "stream_types")
        if any(
            not _same_typed_scalar(qc.get(field), actual.get(field))
            for field in current_fields
        ):
            raise FreshTargetError(f"{label}.qc stream proof does not match actual ffprobe streams")


def _binding(workspace: Path, value: Any, label: str) -> tuple[Path, str]:
    item = _exact_keys(value, {"path", "sha256"}, label)
    path = _secure_file(workspace, item["path"], f"{label}.path")
    expected = _hex(item["sha256"], f"{label}.sha256")
    if _sha256_file(path) != expected:
        raise FreshTargetError(f"{label} digest mismatch")
    return path, expected


def _run_json(
    command: list[str],
    label: str,
    *,
    timeout: int = 120,
    deadline: float | None = None,
    pass_fds: tuple[int, ...] = (),
) -> dict[str, Any]:
    result = _bounded_media_command(
        command,
        timeout=timeout,
        deadline=deadline,
        pass_fds=pass_fds,
        text=True,
        capture_output=True,
        stdout_limit=MAX_MEDIA_STDOUT_BYTES,
        stderr_limit=MAX_MEDIA_STDERR_BYTES,
    )
    output = _strict_json_object(result.stdout, label)
    if result.returncode != 0:
        raise FreshTargetError(f"{label} refused the candidate: {json.dumps(output, ensure_ascii=False, sort_keys=True)}")
    return output


def _run_json_stdin_module(
    command: list[str],
    source: bytes,
    label: str,
    *,
    timeout: int = 120,
    deadline: float | None = None,
) -> dict[str, Any]:
    try:
        text_source = source.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise FreshTargetError(f"{label} source is not UTF-8") from exc
    result = _bounded_media_command(
        command,
        timeout=timeout,
        deadline=deadline,
        input=text_source,
        text=True,
        capture_output=True,
        stdout_limit=MAX_MEDIA_STDOUT_BYTES,
        stderr_limit=MAX_MEDIA_STDERR_BYTES,
    )
    output = _strict_json_object(result.stdout, label)
    if result.returncode != 0:
        raise FreshTargetError(f"{label} refused the candidate: {json.dumps(output, ensure_ascii=False, sort_keys=True)}")
    return output


def _run_content_validator(
    content_manifest: Path, package_id: str, deadline: float
) -> dict[str, Any]:
    validator = (
        Path(__file__).resolve().parents[2]
        / "new-media-content-qc"
        / "scripts"
        / "validate_manifest.py"
    )
    validator, source = _pinned_regular_bytes(
        validator,
        CONTENT_VALIDATOR_SHA256,
        "content manifest validator",
    )
    result = _bounded_fork_python_source(
        validator,
        source,
        [str(content_manifest)],
        "content manifest validator",
        deadline=deadline,
        timeout=min(
            SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS,
            _remaining_media_timeout(
                deadline, SOURCE_MASTER_REPLAY_TIMEOUT_SECONDS, "validate_manifest"
            ),
        ),
        install_broker=True,
    )
    output = _strict_json_object(result.stdout, "validate_manifest")
    _validate_broker_audit_result(
        result,
        "content manifest validator",
        content=True,
        visual_validator_expected=output.get("visual_evidence_status") is not None,
    )
    if result.returncode != 0:
        raise FreshTargetError(
            "validate_manifest refused the candidate: "
            + json.dumps(output, ensure_ascii=False, sort_keys=True)
        )
    if output.get("valid") is not True or output.get("package_id") != package_id or output.get("qc_status") != "PASS":
        raise FreshTargetError("validate_manifest did not prove a package-bound QC PASS")
    if output.get("visual_qc_status") in (None, "NOT_RUN", "BLOCKED"):
        raise FreshTargetError("validate_manifest did not prove completed visual QC")
    if not isinstance(output.get("artifacts_checked"), int) or output["artifacts_checked"] < 1:
        raise FreshTargetError("validate_manifest did not verify artifact integrity")
    if (
        output.get("source_master_status") != "PASS"
        or output.get("source_master_mechanical_status") != "PASS"
        or output.get("source_master_ocr_status") != "PASS"
        or output.get("source_master_asr_status") != "PASS"
        or output.get("source_master_asr_material_mismatches") != 0
        or output.get("source_master_asr_evidence_uncertainties") != 0
        or not isinstance(output.get("source_master_asr_disagreements"), int)
        or isinstance(output.get("source_master_asr_disagreements"), bool)
        or output["source_master_asr_disagreements"] < 0
        or output.get("source_master_asr_alignment_method") != "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1"
        or not isinstance(output.get("source_master_asr_alignment_anchor_engine_id"), str)
        or not output["source_master_asr_alignment_anchor_engine_id"]
        or output.get("source_master_policy_sha256") != VIDEO_POLICY_SHA256
        or not isinstance(output.get("source_master_source_qc_sha256"), str)
        or HEX64.fullmatch(output["source_master_source_qc_sha256"]) is None
        or not isinstance(output.get("source_master_receipt_sha256"), str)
        or HEX64.fullmatch(output["source_master_receipt_sha256"]) is None
        or not isinstance(output.get("source_master_video_sha256"), str)
        or HEX64.fullmatch(output["source_master_video_sha256"]) is None
        or not isinstance(output.get("source_master_evidence_bundle_sha256"), str)
        or HEX64.fullmatch(output["source_master_evidence_bundle_sha256"]) is None
    ):
        raise FreshTargetError(
            "validate_manifest did not mechanically reproduce a policy-bound text-free/audio source master PASS"
        )
    audio_lineage = _exact_keys(
        output.get("final_audio_lineage"), FINAL_AUDIO_LINEAGE_KEYS,
        "validate_manifest final_audio_lineage",
    )
    source_streams = _exact_keys(
        audio_lineage.get("source_streams"), MEDIA_STREAM_PROOF_KEYS,
        "validate_manifest final_audio_lineage.source_streams",
    )
    final_streams = _exact_keys(
        audio_lineage.get("final_streams"), MEDIA_STREAM_PROOF_KEYS,
        "validate_manifest final_audio_lineage.final_streams",
    )
    expected_streams = {"video": 1, "audio": 1, "other": 0, "total": 2}
    source_pcm = _hex(
        audio_lineage.get("source_pcm_sha256"),
        "validate_manifest final_audio_lineage.source_pcm_sha256",
    )
    final_pcm = _hex(
        audio_lineage.get("final_pcm_sha256"),
        "validate_manifest final_audio_lineage.final_pcm_sha256",
    )
    if (
        audio_lineage.get("status") != "PASS"
        or audio_lineage.get("method") != AUDIO_PCM_LINEAGE_METHOD
        or source_streams != expected_streams
        or final_streams != expected_streams
        or source_pcm != final_pcm
    ):
        raise FreshTargetError(
            "validate_manifest did not prove exact one-video/one-audio final PCM lineage to the locked-dialogue source"
        )
    return output


def _run_gate_validator(manifest: Path, digest: str, deadline: float) -> dict[str, Any]:
    validator = (
        Path(__file__).resolve().parents[2]
        / "tri-platform-publish-gate"
        / "scripts"
        / "tri_platform_preflight.py"
    )
    validator, source = _pinned_regular_bytes(
        validator,
        TRI_GATE_VALIDATOR_SHA256,
        "tri-platform package validator",
    )
    contract_path, contract_source = _nested_script_source(
        _nested_generation_script("source_qc_evidence_contract.py"),
        SOURCE_EVIDENCE_CONTRACT_SHA256,
        "tri-platform Python runtime-tree verifier",
    )
    result = _bounded_fork_python_source(
        validator,
        source,
        ["--stage", "package", "--manifest", str(manifest)],
        "tri-platform package validator",
        deadline=deadline,
        timeout=_remaining_media_timeout(deadline, 120, "tri-platform package validator"),
        preloads=[
            (
                "_pinned_source_qc_evidence_contract",
                contract_path,
                contract_source,
            )
        ],
        install_broker=True,
    )
    _validate_broker_audit_result(result, "tri-platform package validator", content=False)
    output = _strict_json_object(result.stdout, "tri_platform_preflight")
    if result.returncode != 0:
        raise FreshTargetError(
            "tri_platform_preflight refused the candidate: "
            + json.dumps(output, ensure_ascii=False, sort_keys=True)
        )
    gate = output.get("content_gate") if isinstance(output.get("content_gate"), dict) else {}
    if (
        output.get("valid") is not True
        or output.get("decision") != "PACKAGE_VALID"
        or output.get("package_valid") is not True
        or output.get("publish_content_ready") is not True
        or output.get("manifest_digest") != digest
        or gate.get("publish_state") != "READY"
    ):
        raise FreshTargetError("tri-platform package gate did not prove PACKAGE_VALID/READY")
    return output


def _pinned_regular_bytes(path: Path, expected_sha256: str, label: str) -> tuple[Path, bytes]:
    actual = path.resolve(strict=True)
    deadline = (
        float(_ACTIVE_TOOL_GUARDIAN["deadline"])
        if _ACTIVE_TOOL_GUARDIAN is not None
        else time.monotonic() + 120
    )
    fd, snapshot = _open_pinned_regular_fd(
        actual, expected_sha256, label, deadline
    )
    try:
        raw = bytearray()
        offset = 0
        while offset < snapshot["size"]:
            _remaining_media_timeout(deadline, 1, f"pinned {label} read")
            chunk = os.pread(fd, min(64 * 1024, snapshot["size"] - offset), offset)
            if not chunk:
                raise FreshTargetError(f"pinned {label} was truncated during read")
            raw.extend(chunk)
            offset += len(chunk)
        _assert_pinned_regular_fd_stable(actual, fd, snapshot, label, deadline)
    finally:
        os.close(fd)
    return actual, bytes(raw)


def _open_pinned_regular_fd(
    path: Path,
    expected_sha256: str,
    label: str,
    deadline: float,
) -> tuple[int, dict[str, Any]]:
    if not path.is_absolute():
        path = path.resolve(strict=False)
    try:
        before = path.lstat()
        actual = path.resolve(strict=True)
    except OSError as exc:
        raise FreshTargetError(f"pinned {label} is unavailable") from exc
    if (
        actual != path
        or stat.S_ISLNK(before.st_mode)
        or not stat.S_ISREG(before.st_mode)
        or before.st_size < 1
        or before.st_size > MAX_JSON_BYTES
    ):
        raise FreshTargetError(f"pinned {label} must be one canonical bounded regular file")
    fd = os.open(path, _governed_read_only_flags())
    try:
        opened = os.fstat(fd)
        snapshot = {
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": opened.st_mode,
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "sha256": expected_sha256,
        }
        if (
            not stat.S_ISREG(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or _bounded_media_hash_fd(fd, opened.st_size, f"pinned {label}", deadline)
            != expected_sha256
        ):
            raise FreshTargetError(f"pinned {label} identity or digest drift")
        return fd, snapshot
    except BaseException:
        os.close(fd)
        raise


def _assert_pinned_regular_fd_stable(
    path: Path,
    fd: int,
    snapshot: dict[str, Any],
    label: str,
    deadline: float,
) -> None:
    try:
        opened = os.fstat(fd)
        pathname = path.lstat()
    except OSError as exc:
        raise FreshTargetError(f"pinned {label} disappeared during execution") from exc
    fields = {
        "dev": opened.st_dev,
        "ino": opened.st_ino,
        "size": opened.st_size,
        "mode": opened.st_mode,
        "mtime_ns": opened.st_mtime_ns,
        "ctime_ns": opened.st_ctime_ns,
    }
    if (
        (pathname.st_dev, pathname.st_ino) != (opened.st_dev, opened.st_ino)
        or any(snapshot.get(key) != value for key, value in fields.items())
        or _bounded_media_hash_fd(fd, opened.st_size, f"pinned {label}", deadline)
        != snapshot.get("sha256")
    ):
        raise FreshTargetError(f"pinned {label} changed during execution")


def _assert_pinned_python_runtime(deadline: float | None = None) -> None:
    """Reject PATH/launcher/runtime drift before any candidate or ledger read."""
    if any(tool is None for tool in (FFMPEG_PATH, FFPROBE_PATH, NODE_PATH)):
        raise FreshTargetError("LEGACY_TOOLCHAIN_CONFIGURATION_REQUIRED: configure HUIZUO_LEGACY_FFMPEG, HUIZUO_LEGACY_FFPROBE and HUIZUO_LEGACY_NODE; frozen SHA pins still apply")
    if deadline is None:
        deadline = (
            float(_ACTIVE_TOOL_GUARDIAN["deadline"])
            if _ACTIVE_TOOL_GUARDIAN is not None
            else time.monotonic() + 120
        )
    launcher_fd, launcher = _open_completion_media_fd(
        PYTHON_PATH, "pinned Python launcher", 16 * 1024 * 1024, deadline
    )
    try:
        if launcher["sha256"] != PYTHON_SHA256:
            raise FreshTargetError("pinned Python launcher digest drift")
    finally:
        os.close(launcher_fd)
    reported = Path(sys.executable)
    if reported != PYTHON_RUNTIME_LINK_PATH:
        raise FreshTargetError("registrar must run under the pinned Python runtime path")
    try:
        link_info = reported.lstat()
        link_target = os.readlink(reported)
        actual = reported.resolve(strict=True)
        actual_info = actual.stat()
    except OSError as exc:
        raise FreshTargetError("pinned Python runtime is unavailable") from exc
    if not stat.S_ISLNK(link_info.st_mode) or link_target != PYTHON_RUNTIME_LINK_TARGET:
        raise FreshTargetError("pinned Python runtime link drift")
    if (
        actual != PYTHON_RUNTIME_PATH
        or not stat.S_ISREG(actual_info.st_mode)
        or not os.access(actual, os.X_OK)
    ):
        raise FreshTargetError("pinned Python runtime target or digest drift")
    runtime_fd, runtime = _open_completion_media_fd(
        PYTHON_RUNTIME_PATH, "pinned Python runtime", 16 * 1024 * 1024, deadline
    )
    framework_fd, framework = _open_completion_media_fd(
        PYTHON_FRAMEWORK_PATH, "pinned Python framework", 16 * 1024 * 1024, deadline
    )
    try:
        if (
            runtime["sha256"] != PYTHON_RUNTIME_SHA256
            or framework["sha256"] != PYTHON_FRAMEWORK_SHA256
        ):
            raise FreshTargetError("pinned Python runtime/framework digest drift")
        _assert_root_owned_path(PYTHON_RUNTIME_PATH, "Python runtime")
        _assert_root_owned_path(PYTHON_FRAMEWORK_PATH, "Python framework")
    finally:
        os.close(framework_fd)
        os.close(runtime_fd)


def _assert_isolated_python_runtime() -> None:
    """Require the exact isolated/no-site/no-bytecode authority entry flags."""
    global _RUNTIME_AUTHORITY_ENFORCED
    required = {
        "isolated": 1,
        "no_site": 1,
        "no_user_site": 1,
        "ignore_environment": 1,
        "dont_write_bytecode": 1,
    }
    if any(getattr(sys.flags, name) != expected for name, expected in required.items()):
        raise FreshTargetError("PYTHON_RUNTIME_NOT_ISOLATED: require /usr/bin/python3 -I -S -B")
    _RUNTIME_AUTHORITY_ENFORCED = True


def _minimal_subprocess_env() -> dict[str, str]:
    """Never pass user Python/proxy/dynamic-loader state to an authority child."""
    raw = os.environ.get("TMPDIR")
    if not raw:
        if _RUNTIME_AUTHORITY_ENFORCED:
            raise FreshTargetError("PYTHON_RUNTIME_NOT_ISOLATED: TMPDIR is required")
        raw = tempfile.gettempdir()
    candidate = Path(raw)
    try:
        canonical = candidate.resolve(strict=True)
        info = canonical.stat()
        traverses_symlink = any(node.is_symlink() for node in (candidate, *candidate.parents))
    except OSError as exc:
        raise FreshTargetError("PYTHON_RUNTIME_NOT_ISOLATED: TMPDIR is unavailable") from exc
    if _RUNTIME_AUTHORITY_ENFORCED and (
        not candidate.is_absolute()
        or candidate.absolute() != canonical
        or traverses_symlink
        or not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o700
        or (hasattr(os, "getuid") and info.st_uid != os.getuid())
    ):
        raise FreshTargetError("PYTHON_RUNTIME_NOT_ISOLATED: TMPDIR must be a canonical owned 0700 directory")
    return {
        "LANG": "en_US.UTF-8",
        "LC_ALL": "en_US.UTF-8",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "TMPDIR": str(canonical),
        "DSH_HOME": str(DSH_HOME),
        **{key: str(tool) for key, tool in (("HUIZUO_LEGACY_FFMPEG", FFMPEG_PATH),
            ("HUIZUO_LEGACY_FFPROBE", FFPROBE_PATH), ("HUIZUO_LEGACY_NODE", NODE_PATH)) if tool is not None},
    }


def _authority_tool_specs() -> dict[str, tuple[str, str]]:
    return {
        str(FFMPEG_PATH): (FFMPEG_SHA256, "ffmpeg"),
        str(FFPROBE_PATH): (FFPROBE_SHA256, "ffprobe"),
        str(NODE_PATH): (NODE_SHA256, "node"),
    }


def _macho_direct_dependencies_fd(fd: int, label: str) -> tuple[str, ...]:
    try:
        header = os.pread(fd, 32, 0)
    except OSError as exc:
        raise FreshTargetError(f"pinned {label} Mach-O header is unreadable") from exc
    if len(header) != 32 or header[:4] != b"\xcf\xfa\xed\xfe":
        raise FreshTargetError(f"pinned {label} must be one little-endian 64-bit Mach-O")
    ncmds, sizeofcmds = struct.unpack_from("<II", header, 16)
    if not 1 <= ncmds <= 4096 or not 1 <= sizeofcmds <= 2 * 1024 * 1024:
        raise FreshTargetError(f"pinned {label} Mach-O load-command envelope is invalid")
    try:
        commands = os.pread(fd, sizeofcmds, 32)
    except OSError as exc:
        raise FreshTargetError(f"pinned {label} Mach-O load commands are unreadable") from exc
    if len(commands) != sizeofcmds:
        raise FreshTargetError(f"pinned {label} Mach-O load commands are truncated")
    offset = 0
    dependencies: list[str] = []
    code_signature = False
    for _ in range(ncmds):
        if offset + 8 > len(commands):
            raise FreshTargetError(f"pinned {label} Mach-O load-command table is truncated")
        command, command_size = struct.unpack_from("<II", commands, offset)
        if command_size < 8 or command_size % 4 or offset + command_size > len(commands):
            raise FreshTargetError(f"pinned {label} Mach-O load-command size is invalid")
        if command == MACHO_LC_RPATH:
            raise FreshTargetError(f"pinned {label} must not contain LC_RPATH")
        if command == 0x1D:
            code_signature = True
        if command in MACHO_DYLIB_COMMANDS:
            if command_size < 24:
                raise FreshTargetError(f"pinned {label} dylib load command is truncated")
            name_offset = struct.unpack_from("<I", commands, offset + 8)[0]
            if name_offset < 24 or name_offset >= command_size:
                raise FreshTargetError(f"pinned {label} dylib name offset is invalid")
            raw_name = commands[offset + name_offset : offset + command_size]
            terminator = raw_name.find(b"\0")
            if terminator <= 0:
                raise FreshTargetError(f"pinned {label} dylib name is not terminated")
            try:
                name = raw_name[:terminator].decode("utf-8")
            except UnicodeDecodeError as exc:
                raise FreshTargetError(f"pinned {label} dylib name is not UTF-8") from exc
            if not name.startswith(TRUSTED_SYSTEM_LIBRARY_PREFIXES):
                raise FreshTargetError(
                    f"pinned {label} has a non-system or relative dylib dependency"
                )
            dependencies.append(name)
        offset += command_size
    if offset != len(commands) or not dependencies or not code_signature:
        raise FreshTargetError(f"pinned {label} Mach-O dependency/signature closure is incomplete")
    return tuple(dependencies)


def _swift_macho_closure_fd(fd: int) -> tuple[tuple[str, ...], tuple[str, ...]]:
    header = os.pread(fd, 8, 0)
    if len(header) != 8 or header[:4] != b"\xca\xfe\xba\xbe":
        raise FreshTargetError("real Swift compiler must be one governed universal Mach-O")
    architecture_count = struct.unpack_from(">I", header, 4)[0]
    if architecture_count != 2:
        raise FreshTargetError("real Swift compiler architecture envelope drift")
    table = os.pread(fd, architecture_count * 20, 8)
    if len(table) != architecture_count * 20:
        raise FreshTargetError("real Swift compiler fat-header is truncated")
    arm_offset = arm_size = None
    for index in range(architecture_count):
        cpu_type, _, offset, size, _ = struct.unpack_from(">IIIII", table, index * 20)
        if cpu_type == 0x0100000C:
            arm_offset, arm_size = offset, size
    if arm_offset is None or arm_size is None:
        raise FreshTargetError("real Swift compiler lacks its arm64 slice")
    macho = os.pread(fd, 32, arm_offset)
    if len(macho) != 32 or macho[:4] != b"\xcf\xfa\xed\xfe":
        raise FreshTargetError("real Swift compiler arm64 Mach-O header drift")
    ncmds, command_bytes = struct.unpack_from("<II", macho, 16)
    if not 1 <= ncmds <= 4096 or not 1 <= command_bytes <= 4 * 1024 * 1024:
        raise FreshTargetError("real Swift compiler load-command envelope drift")
    commands = os.pread(fd, command_bytes, arm_offset + 32)
    if len(commands) != command_bytes:
        raise FreshTargetError("real Swift compiler load commands are truncated")
    offset = 0
    dependencies: list[str] = []
    rpaths: list[str] = []
    code_signature = False
    for _ in range(ncmds):
        if offset + 8 > len(commands):
            raise FreshTargetError("real Swift compiler load-command table is truncated")
        command, size = struct.unpack_from("<II", commands, offset)
        if size < 8 or size % 4 or offset + size > len(commands):
            raise FreshTargetError("real Swift compiler load-command size drift")
        if command == 0x1D:
            code_signature = True
        if command == MACHO_LC_RPATH or command in MACHO_DYLIB_COMMANDS:
            name_offset = struct.unpack_from("<I", commands, offset + 8)[0]
            if name_offset < 12 or name_offset >= size:
                raise FreshTargetError("real Swift compiler load-command string offset drift")
            raw = commands[offset + name_offset : offset + size]
            end = raw.find(b"\0")
            if end <= 0:
                raise FreshTargetError("real Swift compiler load-command string is unterminated")
            try:
                name = raw[:end].decode("utf-8", "strict")
            except UnicodeDecodeError as exc:
                raise FreshTargetError("real Swift compiler load-command string is invalid") from exc
            if command == MACHO_LC_RPATH:
                rpaths.append(name)
            else:
                dependencies.append(name)
        offset += size
    expected_rpaths = {
        "/usr/lib/swift",
        "@executable_path/../lib/swift/host/compiler",
    }
    if offset != len(commands) or set(rpaths) != expected_rpaths or not code_signature:
        raise FreshTargetError("real Swift compiler rpath/signature closure drift")
    for dependency in dependencies:
        if dependency.startswith(TRUSTED_SYSTEM_LIBRARY_PREFIXES):
            continue
        if dependency.startswith("@rpath/"):
            candidate = SWIFT_COMPILER_ROOT / dependency.removeprefix("@rpath/")
            if candidate.parent == SWIFT_COMPILER_ROOT and candidate.is_file() and not candidate.is_symlink():
                continue
        raise FreshTargetError("real Swift compiler dependency escaped trusted roots")
    return tuple(dependencies), tuple(rpaths)


def _swift_compiler_tree_manifest(deadline: float) -> tuple[str, int, int, int]:
    _assert_root_owned_path(SWIFT_COMPILER_ROOT, "Swift compiler library root")
    rows: list[str] = []
    file_count = 0
    total_size = 0
    stack = [SWIFT_COMPILER_ROOT]
    while stack:
        directory = stack.pop()
        _remaining_media_timeout(deadline, 1, "Swift compiler tree manifest")
        with os.scandir(directory) as iterator:
            entries: list[os.DirEntry[str]] = []
            for entry in iterator:
                _remaining_media_timeout(deadline, 1, "Swift compiler tree manifest")
                if len(rows) + len(entries) >= MAX_SWIFT_COMPILER_TREE_ENTRIES:
                    raise FreshTargetError("Swift compiler library tree entry cap exceeded")
                entries.append(entry)
        entries.sort(key=lambda item: item.name)
        for entry in entries:
            path = directory / entry.name
            relative = path.relative_to(SWIFT_COMPILER_ROOT).as_posix()
            info = entry.stat(follow_symlinks=False)
            if entry.is_symlink():
                raise FreshTargetError("Swift compiler library tree contains a symlink")
            if stat.S_ISDIR(info.st_mode):
                if info.st_uid != 0 or info.st_mode & 0o022:
                    raise FreshTargetError("Swift compiler library directory trust drift")
                rows.append(f"D\0{relative}\0{info.st_mode:o}")
                stack.append(path)
            elif stat.S_ISREG(info.st_mode):
                if info.st_uid != 0 or info.st_mode & 0o022 or info.st_size > 512 * 1024 * 1024:
                    raise FreshTargetError("Swift compiler library file trust drift")
                digest = _sha256_file(path)
                rows.append(f"F\0{relative}\0{info.st_size}\0{digest}\0{info.st_mode:o}")
                file_count += 1
                total_size += info.st_size
            else:
                raise FreshTargetError("Swift compiler library tree contains a special file")
            if len(rows) > MAX_SWIFT_COMPILER_TREE_ENTRIES:
                raise FreshTargetError("Swift compiler library tree entry cap exceeded")
    payload = ("\n".join(sorted(rows)) + "\n").encode("utf-8")
    return _sha256_bytes(payload), len(rows), file_count, total_size


def _assert_swift_toolchain(deadline: float) -> dict[str, Any]:
    if Path("/var/db/xcode_select_link").exists():
        raise FreshTargetError("Xcode selection must remain the default CommandLineTools root")
    _assert_root_owned_path(CLT_ROOT, "CommandLineTools root")
    for path, digest, label in (
        (XCODE_SELECT_PATH, XCODE_SELECT_SHA256, "xcode-select"),
        (XCRUN_PATH, XCRUN_SHA256, "xcrun"),
        (SWIFTC_PATH, SWIFTC_DISPATCHER_SHA256, "swiftc dispatcher"),
    ):
        fd, snapshot = _open_completion_media_fd(path, label, 16 * 1024 * 1024, deadline)
        try:
            if snapshot["sha256"] != digest:
                raise FreshTargetError(f"{label} digest drift")
            _assert_root_owned_path(path, label)
        finally:
            os.close(fd)
    try:
        link = REAL_SWIFTC_PATH.lstat()
        link_target = os.readlink(REAL_SWIFTC_PATH)
        resolved = REAL_SWIFTC_PATH.resolve(strict=True)
    except OSError as exc:
        raise FreshTargetError("real Swift compiler resolution is unavailable") from exc
    if (
        not stat.S_ISLNK(link.st_mode)
        or link_target != "swift-frontend"
        or resolved != SWIFT_FRONTEND_PATH
    ):
        raise FreshTargetError("xcrun Swift compiler resolution drift")
    try:
        sdk_link = SWIFT_SDK_LINK_PATH.lstat()
        sdk_link_target = os.readlink(SWIFT_SDK_LINK_PATH)
        sdk_resolved = SWIFT_SDK_LINK_PATH.resolve(strict=True)
    except OSError as exc:
        raise FreshTargetError("Swift SDK resolution is unavailable") from exc
    if (
        not stat.S_ISLNK(sdk_link.st_mode)
        or sdk_link.st_uid != 0
        or sdk_link_target != SWIFT_SDK_LINK_TARGET
        or sdk_resolved != SWIFT_SDK_PATH
    ):
        raise FreshTargetError("Swift SDK resolution drift")
    _assert_root_owned_path(SWIFT_SDK_PATH, "Swift SDK root")
    _assert_root_owned_path(SWIFT_RESOURCE_DIR, "Swift resource root")
    settings_fd, settings = _open_completion_media_fd(
        SWIFT_SDK_SETTINGS_PATH,
        "Swift SDK settings",
        64 * 1024,
        deadline,
    )
    try:
        if settings["sha256"] != SWIFT_SDK_SETTINGS_SHA256:
            raise FreshTargetError("Swift SDK settings digest drift")
    finally:
        os.close(settings_fd)
    frontend_fd, frontend = _open_completion_media_fd(
        SWIFT_FRONTEND_PATH, "real Swift compiler", 512 * 1024 * 1024, deadline
    )
    try:
        if frontend["sha256"] != SWIFT_FRONTEND_SHA256:
            raise FreshTargetError("real Swift compiler digest drift")
        dependencies, rpaths = _swift_macho_closure_fd(frontend_fd)
    finally:
        os.close(frontend_fd)
    manifest = _swift_compiler_tree_manifest(deadline)
    if manifest != (
        SWIFT_COMPILER_MANIFEST_SHA256,
        SWIFT_COMPILER_ENTRY_COUNT,
        SWIFT_COMPILER_FILE_COUNT,
        SWIFT_COMPILER_TOTAL_SIZE,
    ):
        raise FreshTargetError("Swift compiler library manifest drift")
    return {
        "resolved_path": str(REAL_SWIFTC_PATH),
        "frontend_sha256": SWIFT_FRONTEND_SHA256,
        "sdk_path": str(SWIFT_SDK_LINK_PATH),
        "sdk_settings_sha256": SWIFT_SDK_SETTINGS_SHA256,
        "resource_dir": str(SWIFT_RESOURCE_DIR),
        "target": SWIFT_TARGET,
        "dependencies": dependencies,
        "rpaths": rpaths,
        "tree_manifest": manifest[0],
    }


class _ProcBsdInfo(ctypes.Structure):
    _fields_ = [
        ("flags", ctypes.c_uint32),
        ("status", ctypes.c_uint32),
        ("xstatus", ctypes.c_uint32),
        ("pid", ctypes.c_uint32),
        ("ppid", ctypes.c_uint32),
        ("uid", ctypes.c_uint32),
        ("gid", ctypes.c_uint32),
        ("ruid", ctypes.c_uint32),
        ("rgid", ctypes.c_uint32),
        ("svuid", ctypes.c_uint32),
        ("svgid", ctypes.c_uint32),
        ("reserved", ctypes.c_uint32),
        ("comm", ctypes.c_char * 16),
        ("name", ctypes.c_char * 32),
        ("nfiles", ctypes.c_uint32),
        ("pgid", ctypes.c_uint32),
        ("pjobc", ctypes.c_uint32),
        ("tdev", ctypes.c_uint32),
        ("tpgid", ctypes.c_uint32),
        ("nice", ctypes.c_int32),
        ("start_tvsec", ctypes.c_uint64),
        ("start_tvusec", ctypes.c_uint64),
    ]


if ctypes.sizeof(_ProcBsdInfo) != 136:
    raise RuntimeError("unsupported Darwin proc_bsdinfo ABI")


def _proc_identity(pid: int) -> dict[str, int] | None:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return None
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    proc_pidinfo = libproc.proc_pidinfo
    proc_pidinfo.argtypes = [
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint64,
        ctypes.c_void_p,
        ctypes.c_int,
    ]
    proc_pidinfo.restype = ctypes.c_int
    value = _ProcBsdInfo()
    count = proc_pidinfo(
        pid,
        PROC_PIDTBSDINFO,
        0,
        ctypes.byref(value),
        ctypes.sizeof(value),
    )
    if count == 0:
        return None
    if count != ctypes.sizeof(value) or value.pid != pid:
        raise FreshTargetError("authority process identity record is partial")
    return {
        "pid": int(value.pid),
        "ppid": int(value.ppid),
        "uid": int(value.uid),
        "pgid": int(value.pgid),
        "start_tvsec": int(value.start_tvsec),
        "start_tvusec": int(value.start_tvusec),
    }


def _same_proc_identity(expected: dict[str, Any], actual: dict[str, int] | None) -> bool:
    return actual is not None and all(
        type(expected.get(key)) is int and expected.get(key) == actual.get(key)
        for key in ("pid", "ppid", "uid", "pgid", "start_tvsec", "start_tvusec")
    )


def _waitid_terminal(pid: int) -> tuple[int, int] | None:
    libc = ctypes.CDLL(None, use_errno=True)
    raw = (ctypes.c_ubyte * 104)()
    result = libc.waitid(
        WAITID_P_PID,
        pid,
        ctypes.byref(raw),
        WAITID_WEXITED | WAITID_WNOHANG | WAITID_WNOWAIT,
    )
    if result != 0:
        error = ctypes.get_errno()
        if error == errno.ECHILD:
            raise FreshTargetError("authority guardian lost ownership of its child")
        raise OSError(error, os.strerror(error))
    payload = bytes(raw)
    code = struct.unpack_from("=i", payload, 8)[0]
    reported_pid = struct.unpack_from("=i", payload, 12)[0]
    status_value = struct.unpack_from("=i", payload, 20)[0]
    if reported_pid == 0:
        return None
    if reported_pid != pid:
        raise FreshTargetError("authority waitid returned a different child")
    if code in (CLD_EXITED, CLD_KILLED, CLD_DUMPED):
        return code, status_value
    if code == CLD_STOPPED:
        return None
    raise FreshTargetError("authority waitid returned a non-terminal child state")


def _process_group_members(pgid: int) -> list[dict[str, int]]:
    if not isinstance(pgid, int) or pgid <= 1:
        raise FreshTargetError("authority process group identity is invalid")
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    proc_listpids = libproc.proc_listpids
    proc_listpids.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]
    proc_listpids.restype = ctypes.c_int
    byte_count = proc_listpids(PROC_PGRP_ONLY, pgid, None, 0)
    if byte_count < 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    capacity = max(64, byte_count // ctypes.sizeof(ctypes.c_int) + 32)
    while True:
        if capacity > 4096:
            raise FreshTargetError("authority process group exceeded its member cap")
        values = (ctypes.c_int * capacity)()
        returned = proc_listpids(
            PROC_PGRP_ONLY,
            pgid,
            ctypes.byref(values),
            ctypes.sizeof(values),
        )
        if returned < 0 or returned > ctypes.sizeof(values):
            error = ctypes.get_errno()
            raise OSError(error or errno.EIO, os.strerror(error or errno.EIO))
        if returned < ctypes.sizeof(values):
            break
        capacity *= 2
    members: list[dict[str, int]] = []
    for pid in values[: returned // ctypes.sizeof(ctypes.c_int)]:
        if pid <= 1:
            continue
        identity = _proc_identity(int(pid))
        if identity is not None and identity["pgid"] == pgid:
            members.append(identity)
    return members


def _same_recovery_proc_identity(
    expected: dict[str, Any], actual: dict[str, int] | None
) -> bool:
    return actual is not None and all(
        type(expected.get(key)) is int and expected.get(key) == actual.get(key)
        for key in ("pid", "uid", "start_tvsec", "start_tvusec")
    )


def _guardian_journal_append(
    state: str,
    request_id: str,
    lease_id: str,
    staging_pgid: int,
    target_pgid: int,
    identity: dict[str, Any] | None,
    deadline: float,
) -> None:
    global _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE
    fd = _ACTIVE_GUARDIAN_JOURNAL_FD
    if (
        not _IN_TOOL_GUARDIAN
        or fd < 0
        or state not in {"INTENT", "ACTIVE", "GROUPED", "TERMINAL", "CANCELED"}
        or re.fullmatch(r"[0-9a-f]{32}", request_id) is None
        or (lease_id and re.fullmatch(r"[0-9a-f]{32}", lease_id) is None)
        or type(staging_pgid) is not int
        or staging_pgid <= 1
        or type(target_pgid) is not int
        or target_pgid < 0
    ):
        raise FreshTargetError("authority guardian crash-journal record drift")
    _remaining_media_timeout(deadline, 1, "authority guardian crash journal")
    _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE += 1
    values = identity or {}
    record = {
        "sequence": _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE,
        "state": state,
        "request_id": request_id,
        "lease_id": lease_id,
        "staging_pgid": staging_pgid,
        "target_pgid": target_pgid,
        "pid": int(values.get("pid", 0)),
        "uid": int(values.get("uid", os.getuid())),
        "start_tvsec": int(values.get("start_tvsec", 0)),
        "start_tvusec": int(values.get("start_tvusec", 0)),
    }
    record_raw = json.dumps(
        record, separators=(",", ":"), sort_keys=True
    ).encode("utf-8")
    envelope = {
        "record": record,
        "sha256": _sha256_bytes(record_raw),
    }
    line = json.dumps(
        envelope, separators=(",", ":"), sort_keys=True
    ).encode("utf-8") + b"\n"
    opened = os.fstat(fd)
    if (
        not stat.S_ISREG(opened.st_mode)
        or opened.st_uid != os.getuid()
        or opened.st_size + len(line) > GUARDIAN_JOURNAL_MAX_BYTES
    ):
        raise FreshTargetError("authority guardian crash journal envelope drift")
    offset = opened.st_size
    written = 0
    while written < len(line):
        _remaining_media_timeout(deadline, 1, "authority guardian crash journal")
        count = os.pwrite(fd, line[written:], offset + written)
        if count <= 0:
            raise FreshTargetError("authority guardian crash journal write failed")
        written += count
    os.fsync(fd)


def _guardian_journal_read(
    fd: int, deadline: float | None = None
) -> list[dict[str, Any]]:
    opened = os.fstat(fd)
    if (
        not stat.S_ISREG(opened.st_mode)
        or opened.st_uid != os.getuid()
        or not 0 <= opened.st_size <= GUARDIAN_JOURNAL_MAX_BYTES
    ):
        raise FreshTargetError("authority guardian crash journal descriptor drift")
    raw = bytearray()
    offset = 0
    while offset < opened.st_size:
        if deadline is not None:
            _remaining_media_timeout(deadline, 1, "authority guardian crash journal read")
        chunk = os.pread(fd, min(64 * 1024, opened.st_size - offset), offset)
        if not chunk:
            raise FreshTargetError("authority guardian crash journal was truncated")
        raw.extend(chunk)
        offset += len(chunk)
    complete = bytes(raw)
    if complete and not complete.endswith(b"\n"):
        complete = complete.rsplit(b"\n", 1)[0] + (b"\n" if b"\n" in complete else b"")
    records: list[dict[str, Any]] = []
    record_keys = {
        "sequence", "state", "request_id", "lease_id", "staging_pgid",
        "target_pgid", "pid", "uid", "start_tvsec", "start_tvusec",
    }
    for index, line in enumerate(complete.splitlines(), start=1):
        envelope = _guardian_decode_packet(line, "authority guardian crash journal")
        if set(envelope) != {"record", "sha256"}:
            raise FreshTargetError("authority guardian crash journal envelope keys drift")
        record = envelope.get("record")
        if not isinstance(record, dict) or set(record) != record_keys:
            raise FreshTargetError("authority guardian crash journal record keys drift")
        canonical = json.dumps(
            record, separators=(",", ":"), sort_keys=True
        ).encode("utf-8")
        if (
            envelope.get("sha256") != _sha256_bytes(canonical)
            or record.get("sequence") != index
            or record.get("state")
            not in {"INTENT", "ACTIVE", "GROUPED", "TERMINAL", "CANCELED"}
            or re.fullmatch(r"[0-9a-f]{32}", str(record.get("request_id"))) is None
            or (
                record.get("lease_id") != ""
                and re.fullmatch(r"[0-9a-f]{32}", str(record.get("lease_id"))) is None
            )
            or any(
                type(record.get(key)) is not int
                for key in (
                    "staging_pgid", "target_pgid", "pid", "uid",
                    "start_tvsec", "start_tvusec",
                )
            )
        ):
            raise FreshTargetError("authority guardian crash journal record integrity drift")
        records.append(record)
    return records


def _guardian_journal_open_requests(
    records: list[dict[str, Any]], guardian_identity: dict[str, Any]
) -> list[dict[str, Any]]:
    staging_pgid = guardian_identity.get("pgid")
    guardian_uid = guardian_identity.get("uid")
    if (
        type(staging_pgid) is not int
        or staging_pgid <= 1
        or type(guardian_uid) is not int
        or guardian_uid != os.getuid()
    ):
        raise FreshTargetError("authority guardian recovery identity is invalid")
    latest: dict[str, dict[str, Any]] = {}
    for record in records:
        request_id = str(record["request_id"])
        state = str(record["state"])
        previous = latest.get(request_id)
        if record["staging_pgid"] != staging_pgid or record["uid"] != guardian_uid:
            raise FreshTargetError("authority guardian crash journal staging identity drift")
        if state == "INTENT":
            if (
                previous is not None
                or record["lease_id"] != ""
                or any(
                    record[key] != 0
                    for key in (
                        "target_pgid", "pid", "start_tvsec", "start_tvusec"
                    )
                )
            ):
                raise FreshTargetError("authority guardian INTENT transition drift")
        elif state == "ACTIVE":
            if (
                previous is None
                or previous["state"] != "INTENT"
                or record["lease_id"] == ""
                or record["target_pgid"] <= 1
                or record["pid"] != record["target_pgid"]
                or record["start_tvsec"] <= 0
                or record["start_tvusec"] < 0
            ):
                raise FreshTargetError("authority guardian ACTIVE transition drift")
        elif state == "GROUPED":
            if (
                previous is None
                or previous["state"] != "ACTIVE"
                or any(
                    record[key] != previous[key]
                    for key in (
                        "lease_id", "target_pgid", "pid", "uid",
                        "start_tvsec", "start_tvusec",
                    )
                )
            ):
                raise FreshTargetError("authority guardian GROUPED transition drift")
        elif state in {"TERMINAL", "CANCELED"}:
            allowed_previous = (
                {"GROUPED"}
                if state == "TERMINAL"
                else {"INTENT", "ACTIVE", "GROUPED"}
            )
            if previous is None or previous["state"] not in allowed_previous:
                raise FreshTargetError("authority guardian terminal transition drift")
            if previous["state"] == "INTENT":
                if (
                    state != "CANCELED"
                    or record["lease_id"] != ""
                    or any(
                        record[key] != 0
                        for key in (
                            "target_pgid", "pid", "start_tvsec", "start_tvusec"
                        )
                    )
                ):
                    raise FreshTargetError("authority guardian pre-ACTIVE cancellation drift")
            elif any(
                record[key] != previous[key]
                for key in (
                    "lease_id", "target_pgid", "pid", "uid",
                    "start_tvsec", "start_tvusec",
                )
            ):
                raise FreshTargetError("authority guardian terminal identity drift")
        latest[request_id] = record
    return [
        record
        for record in latest.values()
        if record["state"] in {"INTENT", "ACTIVE", "GROUPED"}
    ]


def _guardian_recover_process_group(
    pgid: int,
    *,
    expected_uid: int,
    not_before: tuple[int, int],
    expected_sid: int,
    deadline: float,
    label: str,
) -> None:
    if pgid <= 1 or expected_sid <= 1 or expected_uid != os.getuid():
        raise FreshTargetError(f"{label} recovery identity is invalid")

    def checked_members() -> list[dict[str, int]]:
        members = _process_group_members(pgid)
        for member in members:
            try:
                member_sid = os.getsid(member["pid"])
            except ProcessLookupError:
                continue
            if (
                member["uid"] != expected_uid
                or (member["start_tvsec"], member["start_tvusec"]) < not_before
                or member_sid != expected_sid
            ):
                raise FreshTargetError(f"{label} recovery found a reused process group")
        return members

    members = checked_members()
    if members:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except PermissionError as exc:
            raise FreshTargetError(f"{label} recovery could not signal its process group") from exc
    grace = min(deadline, time.monotonic() + MAX_MEDIA_PROCESS_GROUP_GRACE_SECONDS)
    while members and time.monotonic() < grace:
        time.sleep(0.005)
        members = checked_members()
    if members:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except PermissionError as exc:
            raise FreshTargetError(f"{label} recovery could not kill its process group") from exc
    stable_empty = 0
    while stable_empty < 2:
        _remaining_media_timeout(deadline, 1, f"{label} recovery")
        members = checked_members()
        if members:
            stable_empty = 0
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError as exc:
                raise FreshTargetError(
                    f"{label} recovery could not empty its process group"
                ) from exc
            time.sleep(0.005)
        else:
            stable_empty += 1
            if stable_empty < 2:
                time.sleep(0.002)


def _guardian_recover_journal(
    state: dict[str, Any], deadline: float
) -> list[dict[str, Any]]:
    journal_fd = state.get("journal_fd")
    guardian_identity = state.get("guardian_identity")
    if not isinstance(journal_fd, int) or journal_fd < 0 or not isinstance(
        guardian_identity, dict
    ):
        raise FreshTargetError("authority guardian recovery state is incomplete")
    errors: list[str] = []
    open_requests: list[dict[str, Any]] = []
    try:
        records = _guardian_journal_read(journal_fd, deadline)
        open_requests = _guardian_journal_open_requests(records, guardian_identity)
    except BaseException as exc:
        errors.append(f"journal:{type(exc).__name__}:{str(exc)[:160]}")
    for record in open_requests:
        try:
            if record["state"] == "INTENT":
                continue
            actual = _proc_identity(int(record["pid"]))
            if actual is not None:
                try:
                    actual_sid = os.getsid(actual["pid"])
                except ProcessLookupError:
                    actual = None
                    actual_sid = -1
            else:
                actual_sid = -1
            if actual is not None:
                if (
                    not _same_recovery_proc_identity(record, actual)
                    or actual["pgid"]
                    not in {
                        int(record["staging_pgid"]), int(record["target_pgid"])
                    }
                    or actual_sid != int(record["staging_pgid"])
                ):
                    raise FreshTargetError(
                        "authority guardian recovery refused a changed lease identity"
                    )
                target_established = actual["pgid"] == int(record["target_pgid"])
            else:
                target_established = record["state"] == "GROUPED"
            if not target_established:
                continue
            _guardian_recover_process_group(
                int(record["target_pgid"]),
                expected_uid=int(record["uid"]),
                not_before=(
                    int(record["start_tvsec"]), int(record["start_tvusec"])
                ),
                expected_sid=int(record["staging_pgid"]),
                deadline=deadline,
                label="authority active lease",
            )
        except BaseException as exc:
            errors.append(
                f"lease:{record.get('lease_id')}:{type(exc).__name__}:{str(exc)[:160]}"
            )
    try:
        _guardian_recover_process_group(
            int(guardian_identity["pgid"]),
            expected_uid=int(guardian_identity["uid"]),
            not_before=(
                int(guardian_identity["start_tvsec"]),
                int(guardian_identity["start_tvusec"]),
            ),
            expected_sid=int(guardian_identity["pgid"]),
            deadline=deadline,
            label="authority guardian staging group",
        )
    except BaseException as exc:
        errors.append(f"staging:{type(exc).__name__}:{str(exc)[:160]}")
    if errors:
        raise FreshTargetError(
            "authority guardian crash recovery was incomplete: " + ";".join(errors[:16])
        )
    return open_requests


def _guardian_hash_fd(fd: int, size: int, deadline: float) -> str:
    digest = hashlib.sha256()
    offset = 0
    while offset < size:
        if time.monotonic() >= deadline:
            raise TimeoutError("tool guardian hash deadline")
        chunk = os.pread(fd, min(1024 * 1024, size - offset), offset)
        if not chunk:
            raise OSError("tool guardian source truncated")
        digest.update(chunk)
        offset += len(chunk)
    return digest.hexdigest()


def _set_fd_cloexec(fd: int) -> None:
    flags = fcntl.fcntl(fd, fcntl.F_GETFD)
    if fcntl.fcntl(fd, fcntl.F_SETFD, flags | fcntl.FD_CLOEXEC) != 0:
        raise OSError("failed to seal received guardian descriptor")


def _guardian_packet(value: dict[str, Any]) -> bytes:
    raw = json.dumps(value, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if not raw or len(raw) > GUARDIAN_PACKET_MAX_BYTES:
        raise FreshTargetError("authority guardian packet exceeded its hard byte cap")
    return raw


def _guardian_decode_packet(raw: bytes, label: str) -> dict[str, Any]:
    if not raw or len(raw) > GUARDIAN_PACKET_MAX_BYTES:
        raise FreshTargetError(f"{label} packet is empty or oversized")

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, item in items:
            if not isinstance(key, str) or key in result:
                raise FreshTargetError(f"{label} packet contains a duplicate key")
            result[key] = item
        return result

    try:
        value = json.loads(
            raw.decode("utf-8", "strict"),
            object_pairs_hook=pairs,
            parse_constant=lambda item: (_ for _ in ()).throw(
                FreshTargetError(f"{label} packet contains {item}")
            ),
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise FreshTargetError(f"{label} packet is invalid JSON") from exc
    if not isinstance(value, dict):
        raise FreshTargetError(f"{label} packet root must be an object")
    return value


def _guardian_send_packet(
    channel: socket.socket,
    value: dict[str, Any],
    fds: tuple[int, ...] = (),
) -> None:
    raw = _guardian_packet(value)
    body_fd = -1
    wire_fds = fds
    if len(raw) > GUARDIAN_INLINE_PACKET_MAX_BYTES:
        if len(fds) >= GUARDIAN_MAX_RIGHTS_FDS:
            raise FreshTargetError(
                "authority guardian out-of-line packet descriptor count exceeded its cap"
            )
        body_fd, body_path = tempfile.mkstemp(
            prefix=".dsh-guardian-packet-",
            dir=_minimal_subprocess_env()["TMPDIR"],
        )
        try:
            os.unlink(body_path)
            os.fchmod(body_fd, 0o600)
            offset = 0
            while offset < len(raw):
                count = os.pwrite(body_fd, raw[offset:], offset)
                if count <= 0:
                    raise FreshTargetError(
                        "authority guardian out-of-line packet write failed"
                    )
                offset += count
            raw = _guardian_packet({
                "op": "BODY_FD",
                "size": offset,
                "sha256": _sha256_bytes(raw),
            })
            wire_fds = (body_fd, *fds)
        except BaseException:
            os.close(body_fd)
            body_fd = -1
            raise
    ancillary: list[tuple[int, int, bytes]] = []
    if wire_fds:
        if len(wire_fds) > GUARDIAN_MAX_RIGHTS_FDS:
            raise FreshTargetError("authority guardian descriptor count exceeded its cap")
        ancillary.append(
            (socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", wire_fds).tobytes())
        )
    try:
        sent = channel.sendmsg([raw], ancillary)
    except BlockingIOError as exc:
        raise FreshTargetError("authority guardian response channel is backpressured") from exc
    finally:
        if body_fd >= 0:
            os.close(body_fd)
    if sent != len(raw):
        raise FreshTargetError("authority guardian packet write was partial")


def _guardian_recv_packet(
    channel: socket.socket,
    *,
    nonblocking: bool,
) -> tuple[dict[str, Any], tuple[int, ...]] | None:
    flags = socket.MSG_DONTWAIT if nonblocking else 0
    try:
        raw, ancillary, message_flags, _ = channel.recvmsg(
            GUARDIAN_PACKET_MAX_BYTES + 1,
            socket.CMSG_SPACE(GUARDIAN_MAX_RIGHTS_FDS * array.array("i").itemsize),
            flags,
        )
    except BlockingIOError:
        return None
    if not raw:
        return ({"op": "EOF"}, ())
    received: list[int] = []
    try:
        if message_flags & (getattr(socket, "MSG_TRUNC", 0) | getattr(socket, "MSG_CTRUNC", 0)):
            raise FreshTargetError("authority guardian packet or descriptor control was truncated")
        for level, kind, data in ancillary:
            if level != socket.SOL_SOCKET or kind != socket.SCM_RIGHTS:
                raise FreshTargetError("authority guardian received unknown ancillary data")
            descriptor_array = array.array("i")
            if len(data) % descriptor_array.itemsize:
                raise FreshTargetError(
                    "authority guardian descriptor control length drift"
                )
            descriptor_array.frombytes(data)
            received.extend(int(item) for item in descriptor_array)
        if len(received) > GUARDIAN_MAX_RIGHTS_FDS:
            raise FreshTargetError("authority guardian received too many descriptors")
        for fd in received:
            _set_fd_cloexec(fd)
        value = _guardian_decode_packet(raw, "authority guardian")
        if value.get("op") == "BODY_FD":
            if (
                set(value) != {"op", "size", "sha256"}
                or type(value.get("size")) is not int
                or not 1 <= value["size"] <= GUARDIAN_PACKET_MAX_BYTES
                or not isinstance(value.get("sha256"), str)
                or HEX64.fullmatch(value["sha256"]) is None
                or not received
            ):
                raise FreshTargetError(
                    "authority guardian out-of-line packet envelope drift"
                )
            body_fd = received.pop(0)
            try:
                body_info = os.fstat(body_fd)
                if (
                    not stat.S_ISREG(body_info.st_mode)
                    or body_info.st_size != value["size"]
                    or body_info.st_uid != os.getuid()
                ):
                    raise FreshTargetError(
                        "authority guardian out-of-line packet descriptor drift"
                    )
                body = bytearray()
                offset = 0
                while offset < body_info.st_size:
                    chunk = os.pread(
                        body_fd,
                        min(64 * 1024, body_info.st_size - offset),
                        offset,
                    )
                    if not chunk:
                        raise FreshTargetError(
                            "authority guardian out-of-line packet was truncated"
                        )
                    body.extend(chunk)
                    offset += len(chunk)
                if _sha256_bytes(body) != value["sha256"]:
                    raise FreshTargetError(
                        "authority guardian out-of-line packet digest drift"
                    )
                value = _guardian_decode_packet(
                    bytes(body), "authority guardian out-of-line"
                )
            finally:
                os.close(body_fd)
        return value, tuple(received)
    except BaseException:
        for fd in received:
            try:
                os.close(fd)
            except OSError:
                pass
        raise


def _guardian_cleanup_strict(directory: Path | None, paths: list[Path]) -> list[str]:
    errors: list[str] = []
    candidates: list[Path] = []
    directories: list[Path] = []
    if directory is not None:
        try:
            stack = [directory]
            while stack:
                current = stack.pop()
                with os.scandir(current) as entries:
                    for entry in entries:
                        path = current / entry.name
                        info = entry.stat(follow_symlinks=False)
                        if stat.S_ISDIR(info.st_mode) and not entry.is_symlink():
                            directories.append(path)
                            stack.append(path)
                        else:
                            candidates.append(path)
                        if len(candidates) + len(directories) > 256:
                            raise OSError(errno.E2BIG, "guardian cleanup entry cap")
        except FileNotFoundError:
            pass
        except OSError as exc:
            errors.append(f"scandir:{exc.errno}")
    if directory is not None:
        try:
            os.chflags(directory, 0, follow_symlinks=False)
        except FileNotFoundError:
            return errors
        except OSError as exc:
            errors.append(f"chflags-dir:{exc.errno}")
        try:
            os.chmod(directory, 0o700, follow_symlinks=False)
        except FileNotFoundError:
            return errors
        except OSError as exc:
            errors.append(f"chmod-dir:{exc.errno}")
    for child_directory in directories:
        try:
            os.chflags(child_directory, 0, follow_symlinks=False)
            os.chmod(child_directory, 0o700, follow_symlinks=False)
        except OSError as exc:
            errors.append(f"unlock-dir:{child_directory.name}:{exc.errno}")
    for path in dict.fromkeys([*paths, *candidates]):
        try:
            os.chflags(path, 0, follow_symlinks=False)
        except FileNotFoundError:
            continue
        except OSError as exc:
            errors.append(f"chflags:{path.name}:{exc.errno}")
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        except OSError as exc:
            errors.append(f"unlink:{path.name}:{exc.errno}")
    if directory is None:
        return errors
    for child_directory in sorted(directories, key=lambda item: len(item.parts), reverse=True):
        try:
            child_directory.rmdir()
        except FileNotFoundError:
            pass
        except OSError as exc:
            errors.append(f"rmdir-child:{child_directory.name}:{exc.errno}")
    try:
        directory.rmdir()
    except FileNotFoundError:
        pass
    except OSError as exc:
        errors.append(f"rmdir:{exc.errno}")
    return errors


def _guardian_recover_stale_directories(base: Path, deadline: float) -> None:
    try:
        entries: list[tuple[str, os.stat_result, bool]] = []
        with os.scandir(base) as iterator:
            for entry in iterator:
                if time.monotonic() >= deadline:
                    raise FreshTargetError(
                        "authority guardian recovery exceeded its deadline"
                    )
                if len(entries) >= MAX_GUARDIAN_RECOVERY_ENTRIES:
                    raise FreshTargetError(
                        "authority guardian recovery root entry cap exceeded"
                    )
                entries.append((
                    entry.name,
                    entry.stat(follow_symlinks=False),
                    entry.is_symlink(),
                ))
    except OSError as exc:
        raise FreshTargetError("authority guardian recovery root is unavailable") from exc
    for entry_name, info, is_symlink in entries:
        if time.monotonic() >= deadline:
            raise FreshTargetError("authority guardian recovery exceeded its deadline")
        if not entry_name.startswith(GUARDIAN_CLEANUP_PREFIX):
            continue
        path = base / entry_name
        try:
            live = path.lstat()
        except FileNotFoundError:
            continue
        if (
            (live.st_dev, live.st_ino, live.st_mode)
            != (info.st_dev, info.st_ino, info.st_mode)
        ):
            raise FreshTargetError(
                "authority guardian recovery entry changed during bounded scan"
            )
        if is_symlink or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            raise FreshTargetError("authority guardian recovery found an unsafe residue")
        lease_path = path / ".lease"
        lease_fd = -1
        active = False
        try:
            lease_fd = os.open(
                lease_path,
                os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0),
            )
            try:
                fcntl.flock(lease_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                active = True
        except FileNotFoundError:
            if time.time_ns() - info.st_mtime_ns < int((MAX_COMPLETION_MEDIA_FLOW_SECONDS + 60) * 1e9):
                continue
        if active:
            if lease_fd >= 0:
                os.close(lease_fd)
            continue
        errors = _guardian_cleanup_strict(path, [])
        if lease_fd >= 0:
            os.close(lease_fd)
        if errors or path.exists():
            raise FreshTargetError("authority guardian could not recover a stale private directory")


def _guardian_apply_network_deny() -> None:
    profile = b"(version 1)(allow default)(deny network*)"
    error_value = ctypes.c_char_p()
    sandbox = ctypes.CDLL("/usr/lib/libsandbox.1.dylib", use_errno=True)
    sandbox.sandbox_init.argtypes = [
        ctypes.c_char_p,
        ctypes.c_uint64,
        ctypes.POINTER(ctypes.c_char_p),
    ]
    sandbox.sandbox_init.restype = ctypes.c_int
    if sandbox.sandbox_init(profile, 0, ctypes.byref(error_value)) != 0:
        raise OSError("authority fork network-deny sandbox initialization failed")


def _guardian_read_exact_fd(fd: int, size: int, digest: str, deadline: float) -> bytes:
    if not 0 <= size <= MAX_JSON_BYTES or HEX64.fullmatch(digest) is None:
        raise OSError("authority fork held-source envelope is invalid")
    output = bytearray()
    offset = 0
    while offset < size:
        if time.monotonic() >= deadline:
            raise TimeoutError("authority fork held-source deadline")
        chunk = os.pread(fd, min(64 * 1024, size - offset), offset)
        if not chunk:
            raise OSError("authority fork held source truncated")
        output.extend(chunk)
        offset += len(chunk)
    if hashlib.sha256(output).hexdigest() != digest:
        raise OSError("authority fork held source digest drift")
    return bytes(output)


def _guardian_authority_state_digest(
    readiness_token: str,
    directory: dict[str, Any],
    tools: dict[str, Any],
) -> str:
    return _sha256_bytes(json.dumps(
        {
            "readiness_token": readiness_token,
            "directory": directory,
            "tools": tools,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8"))


def _copy_guardian_authority_state(
    state: dict[str, Any], expected_readiness_token: str
) -> dict[str, Any]:
    token = state.get("readiness_token")
    authority_sha = state.get("authority_state_sha256")
    directory = state.get("directory")
    tools = state.get("tools")
    if (
        not isinstance(token, str)
        or token != expected_readiness_token
        or HEX64.fullmatch(token) is None
    ):
        raise FreshTargetError("authority guardian readiness token drift")
    if (
        not isinstance(authority_sha, str)
        or HEX64.fullmatch(authority_sha) is None
        or not isinstance(directory, dict)
        or not isinstance(tools, dict)
    ):
        raise FreshTargetError("authority guardian inherited state is invalid")
    try:
        copied = json.loads(json.dumps(
            {"directory": directory, "tools": tools},
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
        ))
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        raise FreshTargetError("authority guardian inherited state is not canonical JSON") from exc
    copied_directory = copied.get("directory")
    copied_tools = copied.get("tools")
    if (
        not isinstance(copied_directory, dict)
        or set(copied_directory) != {
            "path", "dev", "ino", "mode", "mtime_ns", "ctime_ns", "flags",
            "ledger_path",
        }
        or not isinstance(copied_tools, dict)
        or set(copied_tools) != set(_authority_tool_specs())
        or _guardian_authority_state_digest(
            token, copied_directory, copied_tools
        ) != authority_sha
    ):
        raise FreshTargetError("authority guardian inherited state digest drift")
    _assert_guardian_directory({"directory": copied_directory})
    for source_name, (expected_sha, expected_label) in _authority_tool_specs().items():
        item = copied_tools.get(source_name)
        if (
            not isinstance(item, dict)
            or set(item) != {
                "path", "sha256", "label", "dev", "ino", "size", "mode",
                "mtime_ns", "ctime_ns", "flags", "dependencies",
            }
            or item.get("sha256") != expected_sha
            or item.get("label") != expected_label
            or not isinstance(item.get("path"), str)
            or Path(item["path"]).parent != Path(copied_directory["path"])
            or not isinstance(item.get("dependencies"), list)
            or any(not isinstance(value, str) for value in item["dependencies"])
            or any(
                type(item.get(key)) is not int
                for key in (
                    "dev", "ino", "size", "mode", "mtime_ns", "ctime_ns", "flags"
                )
            )
        ):
            raise FreshTargetError("authority guardian inherited tool map drift")
    return {
        "readiness_token": token,
        "authority_state_sha256": authority_sha,
        "directory": copied_directory,
        "tools": copied_tools,
    }


def _guardian_fork_worker_entry(
    request: dict[str, Any],
    descriptors: tuple[int, ...],
    stream_writes: tuple[int, ...],
    client_socket: socket.socket | None,
    ready_write: int,
    release_read: int,
    expected_readiness_token: str,
) -> None:
    global _ACTIVE_GUARDIAN_JOURNAL_FD, _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE
    try:
        inherited_guardian = _ACTIVE_TOOL_GUARDIAN
        keep = {
            0, 1, 2, ready_write, release_read,
            *descriptors, *stream_writes,
        }
        if client_socket is not None:
            keep.add(client_socket.fileno())
        _close_fds_except(keep)
        _ACTIVE_GUARDIAN_JOURNAL_FD = -1
        _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE = 0
        identity = _proc_identity(os.getpid())
        if identity is None or identity["ppid"] <= 1:
            raise OSError("authority fork did not remain in its guardian staging group")
        os.write(ready_write, b"R")
        os.close(ready_write)
        ready_write = -1
        if os.read(release_read, 1) != b"G":
            os._exit(111)
        os.close(release_read)
        release_read = -1
        kind = request.get("kind")
        deadline = float(request["deadline"])
        if kind == "hash":
            if len(descriptors) != 1 or len(stream_writes) != 1:
                raise OSError("authority hash descriptor shape drift")
            size = int(request["size"])
            value = _guardian_hash_fd(descriptors[0], size, deadline)
            os.write(stream_writes[0], (value + "\n").encode("ascii"))
            os._exit(0)
        if kind == "copy":
            if len(descriptors) != 2 or len(stream_writes) != 1:
                raise OSError("authority copy descriptor shape drift")
            source_fd, target_fd = descriptors
            size = int(request["size"])
            source_hash = hashlib.sha256()
            offset = 0
            os.ftruncate(target_fd, 0)
            while offset < size:
                if time.monotonic() >= deadline:
                    raise TimeoutError("authority copy deadline")
                chunk = os.pread(source_fd, min(1024 * 1024, size - offset), offset)
                if not chunk:
                    raise OSError("authority copy source truncated")
                written = 0
                while written < len(chunk):
                    if time.monotonic() >= deadline:
                        raise TimeoutError("authority copy write deadline")
                    count = os.pwrite(target_fd, chunk[written:], offset + written)
                    if count <= 0:
                        raise OSError("authority copy write failed")
                    written += count
                source_hash.update(chunk)
                offset += len(chunk)
            os.ftruncate(target_fd, size)
            os.fsync(target_fd)
            target_hash = _guardian_hash_fd(target_fd, size, deadline)
            payload = f"{source_hash.hexdigest()} {target_hash} {size}\n".encode("ascii")
            os.write(stream_writes[0], payload)
            os._exit(0)
        if kind != "python" or len(stream_writes) != 3 or client_socket is None:
            raise OSError("authority fork worker kind is invalid")
        if not isinstance(inherited_guardian, dict):
            raise OSError("authority Python fork did not inherit its guardian authority state")
        child_authority = _copy_guardian_authority_state(
            inherited_guardian, expected_readiness_token
        )
        source_meta = request.get("source")
        preloads_meta = request.get("preloads")
        if (
            not isinstance(source_meta, dict)
            or not isinstance(preloads_meta, list)
            or len(descriptors) != 1 + len(preloads_meta)
        ):
            raise OSError("authority Python held-source descriptor shape drift")
        source = _guardian_read_exact_fd(
            descriptors[0],
            int(source_meta["size"]),
            str(source_meta["sha256"]),
            deadline,
        )
        preloads: list[tuple[str, Path, bytes]] = []
        for index, item in enumerate(preloads_meta):
            if not isinstance(item, dict) or set(item) != {"name", "path", "size", "sha256"}:
                raise OSError("authority Python preload metadata drift")
            preloads.append((
                str(item["name"]),
                Path(str(item["path"])),
                _guardian_read_exact_fd(
                    descriptors[index + 1],
                    int(item["size"]),
                    str(item["sha256"]),
                    deadline,
                ),
            ))
        os.dup2(stream_writes[0], 1)
        os.dup2(stream_writes[1], 2)
        globals()["_ACTIVE_BROKER_AUDIT_FD"] = stream_writes[2]
        globals()["_ACTIVE_BROKER_AUDIT_SEQUENCE"] = 0
        globals()["_ACTIVE_TOOL_GUARDIAN"] = {
            "socket": client_socket,
            "deadline": deadline,
            "owner_pid": os.getpid(),
            "request_sequence": 0,
            **child_authority,
        }
        globals()["_ACTIVE_TOOL_GUARDIAN_SOCKET"] = client_socket
        globals()["_ACTIVE_TOOL_GUARDIAN_REQUEST_SEQUENCE"] = 0
        if request.get("install_broker") is True:
            for source_name in _authority_tool_specs():
                tool_fd, tool_path, tool_expected = _open_guardian_tool(
                    source_name, deadline
                )
                try:
                    _assert_guardian_tool_stable(
                        tool_fd,
                        tool_path,
                        tool_expected,
                        deadline,
                        "after inherited held-Python authority verification",
                    )
                finally:
                    os.close(tool_fd)
        os.chdir("/")
        _guardian_apply_network_deny()
        exit_code = _exec_held_python_modules(
            Path(str(request["script_path"])),
            source,
            list(request["argv"]),
            preloads,
            deadline if request.get("install_broker") is True else None,
        )
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except BaseException:
            pass
        os._exit(exit_code)
    except BaseException as exc:
        try:
            os.write(2, f"{type(exc).__name__}: {str(exc)[:2048]}\n".encode("utf-8", "replace"))
        except BaseException:
            pass
        os._exit(111)


def _guardian_wait_gate(fd: int, deadline: float, label: str) -> None:
    os.set_blocking(fd, False)
    selector = selectors.DefaultSelector()
    selector.register(fd, selectors.EVENT_READ)
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"{label} gate deadline")
            if selector.select(min(remaining, 0.05)):
                if os.read(fd, 1) != b"R":
                    raise OSError(f"{label} gate closed")
                return
    finally:
        selector.close()


def _guardian_cancel_gated_child(
    pid: int,
    expected: dict[str, Any] | None,
    staging_pgid: int,
    deadline: float,
    label: str,
) -> None:
    if pid <= 1 or staging_pgid <= 1:
        return
    try:
        waited, status_value = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError as exc:
        raise FreshTargetError(f"{label} lost its gated child") from exc
    if waited == pid:
        return
    current = _proc_identity(pid)
    if (
        current is None
        or current["ppid"] != os.getpid()
        or current["uid"] != os.getuid()
        or current["pgid"] != staging_pgid
        or (expected is not None and not _same_proc_identity(expected, current))
    ):
        raise FreshTargetError(f"{label} gated child identity drift")
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError as exc:
        raise FreshTargetError(f"{label} gated child kill was denied") from exc
    while True:
        _remaining_media_timeout(deadline, 1, f"{label} gated child cleanup")
        try:
            waited, status_value = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError as exc:
            raise FreshTargetError(f"{label} lost its gated child during cleanup") from exc
        if waited == pid:
            return
        time.sleep(0.002)


def _guardian_start_fork_request(
    request: dict[str, Any],
    descriptors: tuple[int, ...],
    leases: dict[str, dict[str, Any]],
    owner_token: str,
    deadline: float,
) -> tuple[dict[str, Any], tuple[int, ...], socket.socket | None]:
    readiness_token = _ACTIVE_GUARDIAN_READINESS_TOKEN
    if not isinstance(readiness_token, str) or HEX64.fullmatch(readiness_token) is None:
        raise FreshTargetError("authority guardian fork readiness token is unavailable")
    kind = request.get("kind")
    stream_names = ["stdout"] if kind in {"hash", "copy"} else ["stdout", "stderr", "audit"]
    if kind not in {"hash", "copy", "python"}:
        raise FreshTargetError("authority guardian fork kind is not allowlisted")
    reads: list[int] = []
    writes: list[int] = []
    for _ in stream_names:
        read_fd, write_fd = os.pipe()
        _set_fd_cloexec(read_fd)
        _set_fd_cloexec(write_fd)
        reads.append(read_fd)
        writes.append(write_fd)
    ready_read, ready_write = os.pipe()
    release_read, release_write = os.pipe()
    child_side: socket.socket | None = None
    guardian_side: socket.socket | None = None
    if kind == "python":
        child_side, guardian_side = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
        child_side.setblocking(False)
        guardian_side.setblocking(False)
    pid = -1
    completed = False
    lease_id = ""
    request_id = os.urandom(16).hex()
    staging_pgid = os.getpgrp()
    intent_written = False
    active_written = False
    active_identity: dict[str, Any] | None = None
    target_group_established = False
    try:
        _guardian_journal_append(
            "INTENT", request_id, "", staging_pgid, 0, None, deadline
        )
        intent_written = True
        pid = os.fork()
        if pid == 0:
            os.close(ready_read)
            os.close(release_write)
            for fd in reads:
                os.close(fd)
            if guardian_side is not None:
                guardian_side.close()
            _guardian_fork_worker_entry(
                request,
                descriptors,
                tuple(writes),
                child_side,
                ready_write,
                release_read,
                readiness_token,
            )
        os.close(ready_write)
        ready_write = -1
        os.close(release_read)
        release_read = -1
        for fd in writes:
            os.close(fd)
        writes.clear()
        if child_side is not None:
            child_side.close()
            child_side = None
        _guardian_wait_gate(ready_read, deadline, "authority fork")
        identity = _proc_identity(pid)
        if (
            identity is None
            or identity["ppid"] != os.getpid()
            or identity["pgid"] != staging_pgid
            or identity["uid"] != os.getuid()
        ):
            raise FreshTargetError("authority guardian fork identity drift")
        lease_id = os.urandom(16).hex()
        leases[lease_id] = {
            "lease_id": lease_id,
            "request_id": request_id,
            "kind": f"fork-{kind}",
            "identity": identity,
            "owner_token": owner_token,
            "staging_pgid": staging_pgid,
            "tool_fd": -1,
            "tool_path": None,
            "tool_expected": None,
            "client_socket": guardian_side,
            "deadline": min(deadline, float(request["deadline"])),
        }
        _guardian_journal_append(
            "ACTIVE", request_id, lease_id, staging_pgid, pid, identity, deadline
        )
        active_written = True
        active_identity = identity
        os.setpgid(pid, pid)
        target_identity = _proc_identity(pid)
        if (
            target_identity is None
            or target_identity["ppid"] != identity["ppid"]
            or target_identity["uid"] != identity["uid"]
            or target_identity["pgid"] != pid
            or target_identity["start_tvsec"] != identity["start_tvsec"]
            or target_identity["start_tvusec"] != identity["start_tvusec"]
        ):
            raise FreshTargetError("authority guardian fork target-group drift")
        identity = target_identity
        leases[lease_id]["identity"] = identity
        target_group_established = True
        _guardian_journal_append(
            "GROUPED", request_id, lease_id, staging_pgid, pid,
            active_identity, deadline,
        )
        os.write(release_write, b"G")
        os.close(release_write)
        release_write = -1
        completed = True
        return ({
            "lease_id": lease_id,
            "pid": pid,
            "identity": identity,
            "streams": stream_names,
        }, tuple(reads), guardian_side)
    except BaseException:
        lease = leases.get(lease_id) if lease_id else None
        if target_group_established and lease is not None:
            try:
                _guardian_finalize_lease(
                    lease,
                    terminate=True,
                    deadline=deadline,
                    journal_state="CANCELED",
                )
            except BaseException:
                os.kill(os.getpid(), signal.SIGKILL)
                os._exit(111)
        else:
            _guardian_cancel_gated_child(
                pid,
                active_identity,
                staging_pgid,
                deadline,
                "authority fork",
            )
            if intent_written:
                _guardian_journal_append(
                    "CANCELED",
                    request_id,
                    lease_id if active_written else "",
                    staging_pgid,
                    pid if active_written else 0,
                    active_identity if active_written else None,
                    deadline,
                )
        if lease_id:
            lease = leases.pop(lease_id, None)
            if lease is not None:
                child_channel = lease.get("client_socket")
                if isinstance(child_channel, socket.socket):
                    child_channel.close()
        if guardian_side is not None:
            guardian_side.close()
        raise
    finally:
        if not completed:
            for fd in reads:
                try:
                    os.close(fd)
                except OSError:
                    pass
        for fd in (ready_read, ready_write, release_read, release_write, *writes):
            if isinstance(fd, int) and fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass


def _close_fds_except(keep: set[int]) -> None:
    soft_limit = resource.getrlimit(resource.RLIMIT_NOFILE)[0]
    if soft_limit == resource.RLIM_INFINITY:
        soft_limit = 1_048_576
    upper = max(max(keep, default=2) + 1, min(int(soft_limit), 1_048_576))
    cursor = 3
    for descriptor in sorted(item for item in keep if item >= 3):
        if cursor < descriptor:
            os.closerange(cursor, descriptor)
        cursor = descriptor + 1
    if cursor < upper:
        os.closerange(cursor, upper)


def _authority_tool_spawn_flags() -> int:
    """The gated supervisor owns the PGID; the suspended tool must inherit it."""
    return POSIX_SPAWN_START_SUSPENDED | POSIX_SPAWN_CLOEXEC_DEFAULT


def _guardian_exec_supervisor_entry(
    request: dict[str, Any],
    descriptors: tuple[int, ...],
    ready_write: int,
    release_read: int,
    deadline: float,
) -> None:
    tool_pid = -1
    tool_fd = -1
    actions = ctypes.c_void_p()
    attributes = ctypes.c_void_p()
    devnull = -1
    libc = ctypes.CDLL(None, use_errno=True)
    try:
        _close_fds_except({0, 1, 2, ready_write, release_read, *descriptors})
        os.write(ready_write, b"R")
        if os.read(release_read, 1) != b"G":
            raise OSError("authority exec supervisor release gate closed")
        os.close(release_read)
        release_read = -1
        roles = request["roles"]
        originals = request["pass_original_fds"]
        role_fds = dict(zip(roles, descriptors))
        pass_received = [role_fds[f"pass:{item}"] for item in originals]
        remap = {
            f"/dev/fd/{original}": f"/dev/fd/{received}"
            for original, received in zip(originals, pass_received)
        }
        governed_command = [remap.get(item, item) for item in request["command"]]
        tool_fd, tool_path, tool_expected = _open_guardian_tool(
            governed_command[0], deadline
        )
        devnull = os.open("/dev/null", os.O_RDWR | getattr(os, "O_CLOEXEC", 0))
        if libc.posix_spawn_file_actions_init(ctypes.byref(actions)) != 0:
            raise FreshTargetError("authority supervisor file-actions initialization failed")
        if libc.posix_spawnattr_init(ctypes.byref(attributes)) != 0:
            raise FreshTargetError("authority supervisor attributes initialization failed")
        adddup2 = libc.posix_spawn_file_actions_adddup2
        addinherit = libc.posix_spawn_file_actions_addinherit_np
        addchdir = getattr(
            libc,
            "posix_spawn_file_actions_addchdir",
            libc.posix_spawn_file_actions_addchdir_np,
        )
        for source, target in (
            (role_fds.get("stdin", devnull), 0),
            (role_fds["stdout"], 1),
            (role_fds["stderr"], 2),
        ):
            if adddup2(ctypes.byref(actions), source, target) != 0:
                raise FreshTargetError("authority supervisor stdio action failed")
        for inherited in pass_received:
            if addinherit(ctypes.byref(actions), inherited) != 0:
                raise FreshTargetError("authority supervisor inherited descriptor failed")
        if addchdir(ctypes.byref(actions), os.fsencode(request["cwd"])) != 0:
            raise FreshTargetError("authority supervisor cwd action failed")
        flags = _authority_tool_spawn_flags()
        if libc.posix_spawnattr_setflags(
            ctypes.byref(attributes), ctypes.c_short(flags)
        ) != 0:
            raise FreshTargetError("authority supervisor spawn flags failed")
        encoded = [
            os.fsencode(tool_path),
            *[os.fsencode(item) for item in governed_command[1:]],
        ]
        argv = (ctypes.c_char_p * (len(encoded) + 1))(*encoded, None)
        environment_items = [
            os.fsencode(f"{key}={value}")
            for key, value in sorted(request["environment"].items())
        ]
        envp = (ctypes.c_char_p * (len(environment_items) + 1))(
            *environment_items, None
        )
        child_pid = ctypes.c_int()
        result = libc.posix_spawn(
            ctypes.byref(child_pid),
            os.fsencode(tool_path),
            ctypes.byref(actions),
            ctypes.byref(attributes),
            argv,
            envp,
        )
        if result != 0 or child_pid.value <= 1:
            raise FreshTargetError("authority supervisor could not spawn its held tool")
        tool_pid = child_pid.value
        stopped: int | None = None
        while stopped is None:
            if time.monotonic() >= deadline:
                raise TimeoutError("authority supervisor suspended-tool deadline")
            waited, status_value = os.waitpid(
                tool_pid, os.WUNTRACED | os.WNOHANG
            )
            if waited == tool_pid:
                stopped = status_value
            else:
                time.sleep(0.001)
        if not os.WIFSTOPPED(stopped):
            raise FreshTargetError("authority tool executed before supervisor attestation")
        tool_identity = _proc_identity(tool_pid)
        if (
            tool_identity is None
            or tool_identity["ppid"] != os.getpid()
            or tool_identity["pgid"] != os.getpgrp()
            or tool_identity["uid"] != os.getuid()
        ):
            raise FreshTargetError("authority supervisor tool identity drift")
        mapped = Path(str(tool_expected.get("mapped_path", tool_path)))
        label = str(tool_expected.get("label", "tool"))
        _attest_suspended_executable(tool_pid, mapped, tool_fd, label)
        _assert_guardian_tool_stable(
            tool_fd, tool_path, tool_expected, deadline, "before supervisor resume"
        )
        os.kill(tool_pid, signal.SIGCONT)
        receipt = json.dumps(
            {
                "ready": True,
                "attested_path": str(mapped),
                "attested_sha256": str(tool_expected["sha256"]),
            },
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8") + b"\n"
        os.write(ready_write, receipt)
        os.close(ready_write)
        ready_write = -1
        while True:
            waited, status_value = os.waitpid(tool_pid, os.WNOHANG)
            if waited == tool_pid:
                break
            if time.monotonic() >= deadline:
                os.kill(tool_pid, signal.SIGKILL)
                waited, status_value = os.waitpid(tool_pid, 0)
                break
            time.sleep(0.005)
        tool_pid = -1
        _assert_guardian_tool_stable(
            tool_fd, tool_path, tool_expected, deadline, "after supervisor command"
        )
        if os.WIFEXITED(status_value):
            os._exit(os.WEXITSTATUS(status_value))
        if os.WIFSIGNALED(status_value):
            os.kill(os.getpid(), os.WTERMSIG(status_value))
        os._exit(111)
    except BaseException as exc:
        if tool_pid > 1:
            try:
                os.kill(tool_pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                os.waitpid(tool_pid, 0)
            except (OSError, ChildProcessError):
                pass
        if ready_write >= 0:
            try:
                os.write(
                    ready_write,
                    json.dumps(
                        {
                            "ready": False,
                            "error": f"{type(exc).__name__}: {str(exc)[:512]}",
                        },
                        separators=(",", ":"),
                        sort_keys=True,
                    ).encode("utf-8") + b"\n",
                )
            except OSError:
                pass
        os._exit(111)
    finally:
        if actions.value:
            libc.posix_spawn_file_actions_destroy(ctypes.byref(actions))
        if attributes.value:
            libc.posix_spawnattr_destroy(ctypes.byref(attributes))
        for descriptor in (tool_fd, devnull, ready_write, release_read):
            if descriptor >= 0:
                try:
                    os.close(descriptor)
                except OSError:
                    pass


def _guardian_read_supervisor_ready(
    fd: int, deadline: float
) -> dict[str, Any]:
    buffer = bytearray()
    os.set_blocking(fd, False)
    selector = selectors.DefaultSelector()
    selector.register(fd, selectors.EVENT_READ)
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError("authority exec supervisor readiness timed out")
            if not selector.select(min(remaining, 0.05)):
                continue
            chunk = os.read(fd, min(4096, 4097 - len(buffer)))
            if not chunk:
                raise FreshTargetError("authority exec supervisor closed before readiness")
            buffer.extend(chunk)
            if len(buffer) > 4096:
                raise FreshTargetError("authority exec supervisor readiness exceeded cap")
            if b"\n" in buffer:
                raw, trailing = bytes(buffer).split(b"\n", 1)
                if trailing:
                    raise FreshTargetError("authority exec supervisor readiness trailing bytes")
                value = _guardian_decode_packet(raw, "authority exec supervisor readiness")
                if value.get("ready") is True:
                    if set(value) != {"ready", "attested_path", "attested_sha256"}:
                        raise FreshTargetError("authority exec supervisor receipt keys drift")
                elif value.get("ready") is False:
                    if set(value) != {"ready", "error"}:
                        raise FreshTargetError("authority exec supervisor error keys drift")
                else:
                    raise FreshTargetError("authority exec supervisor receipt state drift")
                return value
    finally:
        selector.close()
        os.close(fd)


def _guardian_start_exec_request(
    request: dict[str, Any],
    descriptors: tuple[int, ...],
    leases: dict[str, dict[str, Any]],
    owner_token: str,
    deadline: float,
) -> dict[str, Any]:
    required = {
        "seq", "op", "command", "cwd", "environment", "roles",
        "pass_original_fds", "deadline",
    }
    if set(request) != required:
        raise FreshTargetError("authority guardian exec request keys drift")
    command = request["command"]
    roles = request["roles"]
    originals = request["pass_original_fds"]
    if (
        not isinstance(command, list)
        or not command
        or any(not isinstance(item, str) or "\0" in item for item in command)
        or not isinstance(roles, list)
        or len(roles) != len(descriptors)
        or len(set(roles)) != len(roles)
        or not isinstance(originals, list)
        or any(type(item) is not int or item < 0 for item in originals)
    ):
        raise FreshTargetError("authority guardian exec request shape drift")
    role_fds = dict(zip(roles, descriptors))
    allowed_roles = {"stdin", "stdout", "stderr", *[f"pass:{item}" for item in originals]}
    if set(roles) - allowed_roles or "stdout" not in role_fds or "stderr" not in role_fds:
        raise FreshTargetError("authority guardian exec descriptor roles drift")
    pass_received = [role_fds[f"pass:{item}"] for item in originals]
    cwd = request["cwd"]
    environment = request["environment"]
    if not isinstance(cwd, str) or not isinstance(environment, dict):
        raise FreshTargetError("authority guardian exec cwd/environment drift")
    ready_read, ready_write = os.pipe()
    release_read, release_write = os.pipe()
    pid = -1
    lease_id = ""
    request_id = os.urandom(16).hex()
    staging_pgid = os.getpgrp()
    intent_written = False
    active_written = False
    active_identity: dict[str, Any] | None = None
    target_group_established = False
    completed = False
    try:
        _guardian_journal_append(
            "INTENT", request_id, "", staging_pgid, 0, None, deadline
        )
        intent_written = True
        pid = os.fork()
        if pid == 0:
            os.close(ready_read)
            os.close(release_write)
            _guardian_exec_supervisor_entry(
                request, descriptors, ready_write, release_read, deadline
            )
        os.close(ready_write)
        ready_write = -1
        os.close(release_read)
        release_read = -1
        _guardian_wait_gate(ready_read, deadline, "authority exec supervisor")
        identity = _proc_identity(pid)
        if (
            identity is None or identity["ppid"] != os.getpid()
            or identity["pgid"] != staging_pgid or identity["uid"] != os.getuid()
        ):
            raise FreshTargetError("authority suspended child identity drift")
        lease_id = os.urandom(16).hex()
        leases[lease_id] = {
            "lease_id": lease_id,
            "request_id": request_id,
            "kind": "exec",
            "identity": identity,
            "owner_token": owner_token,
            "staging_pgid": staging_pgid,
            "tool_fd": -1,
            "tool_path": None,
            "tool_expected": None,
            "client_socket": None,
            "deadline": min(deadline, float(request["deadline"])),
        }
        _guardian_journal_append(
            "ACTIVE", request_id, lease_id, staging_pgid, pid, identity, deadline
        )
        active_written = True
        active_identity = identity
        os.setpgid(pid, pid)
        target_identity = _proc_identity(pid)
        if (
            target_identity is None
            or target_identity["ppid"] != identity["ppid"]
            or target_identity["uid"] != identity["uid"]
            or target_identity["pgid"] != pid
            or target_identity["start_tvsec"] != identity["start_tvsec"]
            or target_identity["start_tvusec"] != identity["start_tvusec"]
        ):
            raise FreshTargetError("authority suspended child target-group drift")
        identity = target_identity
        leases[lease_id]["identity"] = identity
        target_group_established = True
        _guardian_journal_append(
            "GROUPED", request_id, lease_id, staging_pgid, pid,
            active_identity, deadline,
        )
        os.write(release_write, b"G")
        os.close(release_write)
        release_write = -1
        supervisor = _guardian_read_supervisor_ready(ready_read, deadline)
        ready_read = -1
        if supervisor.get("ready") is not True:
            raise FreshTargetError(
                "authority exec supervisor refused: " + str(supervisor.get("error"))
            )
        mapped = supervisor.get("attested_path")
        attested_sha256 = supervisor.get("attested_sha256")
        if (
            not isinstance(mapped, str)
            or not Path(mapped).is_absolute()
            or not isinstance(attested_sha256, str)
            or HEX64.fullmatch(attested_sha256) is None
        ):
            raise FreshTargetError("authority exec supervisor attestation drift")
        completed = True
        return {
            "lease_id": lease_id,
            "pid": pid,
            "identity": identity,
            "attested_path": str(mapped),
            "attested_sha256": attested_sha256,
        }
    except BaseException:
        lease = leases.get(lease_id) if lease_id else None
        if target_group_established and lease is not None:
            try:
                _guardian_finalize_lease(
                    lease,
                    terminate=True,
                    deadline=deadline,
                    journal_state="CANCELED",
                )
            except BaseException:
                os.kill(os.getpid(), signal.SIGKILL)
                os._exit(111)
        else:
            _guardian_cancel_gated_child(
                pid,
                active_identity,
                staging_pgid,
                deadline,
                "authority exec supervisor",
            )
            if intent_written:
                _guardian_journal_append(
                    "CANCELED",
                    request_id,
                    lease_id if active_written else "",
                    staging_pgid,
                    pid if active_written else 0,
                    active_identity if active_written else None,
                    deadline,
                )
        if lease_id:
            leases.pop(lease_id, None)
        raise
    finally:
        for descriptor in (ready_read, ready_write, release_read, release_write):
            if descriptor >= 0:
                try:
                    os.close(descriptor)
                except OSError:
                    pass


def _guardian_finalize_lease(
    lease: dict[str, Any],
    *,
    terminate: bool,
    deadline: float,
    journal_state: str = "TERMINAL",
) -> int | None:
    if journal_state not in {"TERMINAL", "CANCELED"}:
        raise FreshTargetError("authority guardian terminal journal state is invalid")
    identity = lease["identity"]
    pid = int(identity["pid"])
    pgid = int(identity["pgid"])
    terminal = _waitid_terminal(pid)
    if terminal is None and not terminate:
        return None
    current = _proc_identity(pid)
    if current is not None and not _same_proc_identity(identity, current):
        raise FreshTargetError("authority guardian child PID identity changed")
    def signal_group(signum: int) -> None:
        current_leader = _proc_identity(pid)
        if current_leader is not None and not _same_proc_identity(identity, current_leader):
            raise FreshTargetError("authority guardian refused to signal a reused PID")
        try:
            os.killpg(pgid, signum)
            return
        except ProcessLookupError:
            return
        except PermissionError:
            members = _process_group_members(pgid)
            for member in members:
                refreshed = _proc_identity(member["pid"])
                if not _same_proc_identity(member, refreshed):
                    raise FreshTargetError("authority guardian group member identity changed")
                try:
                    os.kill(member["pid"], signum)
                except ProcessLookupError:
                    pass

    if terminal is None:
        signal_group(signal.SIGTERM)
        grace = min(deadline, time.monotonic() + MAX_MEDIA_PROCESS_GROUP_GRACE_SECONDS)
        while time.monotonic() < grace:
            terminal = _waitid_terminal(pid)
            if terminal is not None:
                break
            time.sleep(0.005)
    members = _process_group_members(pgid)
    nonleader = [item for item in members if item["pid"] != pid]
    if terminal is None or nonleader:
        signal_group(signal.SIGKILL)
    while terminal is None:
        if time.monotonic() >= deadline:
            raise FreshTargetError("authority guardian child did not reach a terminal state")
        terminal = _waitid_terminal(pid)
        if terminal is None:
            time.sleep(0.005)
    stable_empty = 0
    while stable_empty < 2:
        if time.monotonic() >= deadline:
            raise FreshTargetError("authority process group descendants survived cleanup")
        members = _process_group_members(pgid)
        nonleader = [item for item in members if item["pid"] != pid]
        if nonleader:
            stable_empty = 0
            signal_group(signal.SIGKILL)
            time.sleep(0.005)
        else:
            stable_empty += 1
            if stable_empty < 2:
                time.sleep(0.002)
    waited, wait_status = os.waitpid(pid, 0)
    if waited != pid:
        raise FreshTargetError("authority guardian reaped a different child")
    code, status_value = terminal
    returncode = status_value if code == CLD_EXITED else -status_value
    if os.WIFEXITED(wait_status):
        reaped_returncode = os.WEXITSTATUS(wait_status)
    elif os.WIFSIGNALED(wait_status):
        reaped_returncode = -os.WTERMSIG(wait_status)
    else:
        raise FreshTargetError("authority guardian child reap state drift")
    if returncode != reaped_returncode:
        raise FreshTargetError("authority guardian waitid/waitpid result drift")
    tool_fd = lease.get("tool_fd", -1)
    if isinstance(tool_fd, int) and tool_fd >= 0:
        _assert_guardian_tool_stable(
            tool_fd,
            lease["tool_path"],
            lease["tool_expected"],
            deadline,
            "after command exit",
        )
        os.close(tool_fd)
        lease["tool_fd"] = -1
    _guardian_journal_append(
        journal_state,
        str(lease["request_id"]),
        str(lease["lease_id"]),
        int(lease["staging_pgid"]),
        pgid,
        identity,
        deadline,
    )
    return returncode


def _guardian_snapshot_ledgers(
    request: dict[str, Any],
    descriptors: tuple[int, ...],
    ledger_directory: Path,
    created: list[Path],
    deadline: float,
) -> list[dict[str, Any]]:
    if set(request) != {"seq", "op", "ledgers", "deadline"}:
        raise FreshTargetError("authority ledger snapshot request keys drift")
    ledgers = request.get("ledgers")
    if not isinstance(ledgers, list) or len(ledgers) != 3 or len(descriptors) != 3:
        raise FreshTargetError("authority ledger snapshot count drift")
    response: list[dict[str, Any]] = []
    for index, (meta, source_fd) in enumerate(zip(ledgers, descriptors)):
        if (
            not isinstance(meta, dict)
            or set(meta) != {"name", "size", "sha256"}
            or meta.get("name") not in {"publish", "generation", "rights"}
            or type(meta.get("size")) is not int
            or not 1 <= meta["size"] <= 1024 * 1024 * 1024
            or not isinstance(meta.get("sha256"), str)
            or HEX64.fullmatch(meta["sha256"]) is None
        ):
            raise FreshTargetError("authority ledger snapshot metadata drift")
        opened = os.fstat(source_fd)
        if not stat.S_ISREG(opened.st_mode) or opened.st_size != meta["size"]:
            raise FreshTargetError("authority ledger source descriptor drift")
        if _guardian_hash_fd(source_fd, opened.st_size, deadline) != meta["sha256"]:
            raise FreshTargetError("authority ledger source digest drift")
        path = ledger_directory / f"{index}-{meta['name']}.sqlite"
        target_fd = os.open(
            path,
            os.O_RDWR | os.O_CREAT | os.O_EXCL
            | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0),
            0o600,
        )
        created.append(path)
        try:
            source_sha, target_sha = _bounded_media_copy_fd(
                source_fd, target_fd, opened.st_size,
                f"{meta['name']} ledger snapshot", deadline,
            )
            os.fchmod(target_fd, 0o600)
            final = os.fstat(target_fd)
            if source_sha != meta["sha256"] or target_sha != meta["sha256"]:
                raise FreshTargetError("authority ledger private snapshot digest drift")
        finally:
            os.close(target_fd)
        os.chflags(path, stat.UF_IMMUTABLE, follow_symlinks=False)
        final_path = path.lstat()
        response.append({
            "name": meta["name"],
            "path": str(path),
            "sha256": target_sha,
            "size": final_path.st_size,
            "dev": final_path.st_dev,
            "ino": final_path.st_ino,
            "mode": final_path.st_mode,
            "mtime_ns": final_path.st_mtime_ns,
            "ctime_ns": final_path.st_ctime_ns,
            "flags": final_path.st_flags,
        })
    return response


def _tool_guardian_child(
    request_fd: int,
    status_fd: int,
    liveness_fd: int,
    journal_fd: int,
    deadline: float,
) -> None:
    global _ACTIVE_TOOL_GUARDIAN, _ACTIVE_TOOL_GUARDIAN_SOCKET, _IN_TOOL_GUARDIAN
    global _ACTIVE_GUARDIAN_JOURNAL_FD, _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE
    global _ACTIVE_GUARDIAN_READINESS_TOKEN
    directory: Path | None = None
    created: list[Path] = []
    lease_fd = -1
    request_socket: socket.socket | None = None
    setup_error: BaseException | None = None
    runtime_errors: list[str] = []
    cleanup_errors: list[str] = []
    orderly_stop: tuple[socket.socket, int] | None = None
    try:
        _IN_TOOL_GUARDIAN = True
        _ACTIVE_GUARDIAN_JOURNAL_FD = journal_fd
        _ACTIVE_GUARDIAN_JOURNAL_SEQUENCE = 0
        try:
            os.setsid()
        except OSError as exc:
            raise OSError("tool guardian could not establish its staging session") from exc
        guardian_identity = _proc_identity(os.getpid())
        guardian_sid = os.getsid(0)
        if (
            guardian_identity is None
            or guardian_identity["pgid"] != os.getpid()
            or guardian_sid != os.getpid()
            or guardian_identity["ppid"] <= 1
        ):
            raise OSError("tool guardian could not establish its staging session and process group")
        guardian_identity = {**guardian_identity, "sid": guardian_sid}
        base = Path(_minimal_subprocess_env()["TMPDIR"])
        os.set_blocking(liveness_fd, False)
        _guardian_recover_stale_directories(base, deadline)
        directory = Path(tempfile.mkdtemp(prefix=GUARDIAN_CLEANUP_PREFIX, dir=str(base)))
        directory_info = directory.lstat()
        if (
            not stat.S_ISDIR(directory_info.st_mode)
            or stat.S_IMODE(directory_info.st_mode) != 0o700
            or directory_info.st_uid != os.getuid()
        ):
            raise OSError("tool guardian directory identity drift")
        lease_path = directory / ".lease"
        lease_fd = os.open(
            lease_path,
            os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_CLOEXEC", 0),
            0o600,
        )
        created.append(lease_path)
        fcntl.flock(lease_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ledger_directory = directory / "ledgers"
        ledger_directory.mkdir(mode=0o700)

        def parent_alive() -> bool:
            try:
                return os.read(liveness_fd, 1) != b""
            except BlockingIOError:
                return True

        tools: dict[str, dict[str, Any]] = {}
        for index, (source_name, (expected_sha, label)) in enumerate(
            _authority_tool_specs().items()
        ):
            if time.monotonic() >= deadline or not parent_alive():
                raise TimeoutError("tool guardian setup deadline")
            source = Path(source_name)
            before = source.lstat()
            source_fd = os.open(source, _governed_read_only_flags())
            try:
                opened = os.fstat(source_fd)
                if (
                    stat.S_ISLNK(before.st_mode)
                    or not stat.S_ISREG(opened.st_mode)
                    or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
                    or opened.st_size < 1
                    or opened.st_size > 256 * 1024 * 1024
                    or not (opened.st_mode & 0o111)
                ):
                    raise OSError("tool guardian source identity/type drift")
                dependencies = _macho_direct_dependencies_fd(source_fd, label)
                source_sha = _guardian_hash_fd(source_fd, opened.st_size, deadline)
                if source_sha != expected_sha:
                    raise OSError("tool guardian source digest drift")
                snapshot = directory / f"{index:02d}-{label}"
                target_fd = os.open(
                    snapshot,
                    os.O_WRONLY
                    | os.O_CREAT
                    | os.O_EXCL
                    | getattr(os, "O_NOFOLLOW", 0)
                    | getattr(os, "O_CLOEXEC", 0),
                    0o600,
                )
                created.append(snapshot)
                try:
                    offset = 0
                    target_hash = hashlib.sha256()
                    while offset < opened.st_size:
                        if time.monotonic() >= deadline or not parent_alive():
                            raise TimeoutError("tool guardian copy deadline")
                        chunk = os.pread(
                            source_fd, min(1024 * 1024, opened.st_size - offset), offset
                        )
                        if not chunk:
                            raise OSError("tool guardian source truncated during copy")
                        written = 0
                        while written < len(chunk):
                            if time.monotonic() >= deadline or not parent_alive():
                                raise TimeoutError("tool guardian snapshot write deadline")
                            count = os.pwrite(target_fd, chunk[written:], offset + written)
                            if count <= 0:
                                raise OSError("tool guardian snapshot write failed")
                            written += count
                        target_hash.update(chunk)
                        offset += len(chunk)
                    os.ftruncate(target_fd, opened.st_size)
                    if time.monotonic() >= deadline or not parent_alive():
                        raise TimeoutError("tool guardian snapshot fsync deadline")
                    os.fsync(target_fd)
                    if time.monotonic() >= deadline or not parent_alive():
                        raise TimeoutError("tool guardian snapshot fsync exceeded deadline")
                    os.fchmod(target_fd, 0o500)
                finally:
                    os.close(target_fd)
                after = os.fstat(source_fd)
                if (
                    (opened.st_dev, opened.st_ino, opened.st_size, opened.st_mtime_ns,
                     opened.st_ctime_ns)
                    != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns,
                        after.st_ctime_ns)
                    or target_hash.hexdigest() != expected_sha
                    or _guardian_hash_fd(source_fd, opened.st_size, deadline) != expected_sha
                ):
                    raise OSError("tool guardian source changed during snapshot")
            finally:
                os.close(source_fd)
            os.chflags(snapshot, stat.UF_IMMUTABLE, follow_symlinks=False)
            snapshot_info = snapshot.lstat()
            tools[source_name] = {
                "path": str(snapshot),
                "sha256": expected_sha,
                "label": label,
                "dev": snapshot_info.st_dev,
                "ino": snapshot_info.st_ino,
                "size": snapshot_info.st_size,
                "mode": snapshot_info.st_mode,
                "mtime_ns": snapshot_info.st_mtime_ns,
                "ctime_ns": snapshot_info.st_ctime_ns,
                "flags": snapshot_info.st_flags,
                "dependencies": list(dependencies),
            }
        os.chmod(directory, 0o500, follow_symlinks=False)
        os.chflags(directory, stat.UF_IMMUTABLE, follow_symlinks=False)
        final_directory = directory.lstat()
        readiness_token = os.urandom(32).hex()
        authority_state_sha256 = _guardian_authority_state_digest(
            readiness_token, {
                "path": str(directory),
                "dev": final_directory.st_dev,
                "ino": final_directory.st_ino,
                "mode": final_directory.st_mode,
                "mtime_ns": final_directory.st_mtime_ns,
                "ctime_ns": final_directory.st_ctime_ns,
                "flags": final_directory.st_flags,
                "ledger_path": str(ledger_directory),
            }, tools,
        )
        payload = {
            "ready": True,
            "guardian_identity": guardian_identity,
            "readiness_token": readiness_token,
            "authority_state_sha256": authority_state_sha256,
            "directory": {
                "path": str(directory),
                "dev": final_directory.st_dev,
                "ino": final_directory.st_ino,
                "mode": final_directory.st_mode,
                "mtime_ns": final_directory.st_mtime_ns,
                "ctime_ns": final_directory.st_ctime_ns,
                "flags": final_directory.st_flags,
                "ledger_path": str(ledger_directory),
            },
            "tools": tools,
        }
        encoded = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        if len(encoded) > 64 * 1024:
            raise OSError("tool guardian readiness payload is too large")
        os.write(status_fd, encoded + b"\n")
        os.close(status_fd)
        status_fd = -1
        request_socket = socket.socket(fileno=request_fd)
        request_fd = -1
        request_socket.setblocking(False)
        _ACTIVE_GUARDIAN_READINESS_TOKEN = readiness_token
        _ACTIVE_TOOL_GUARDIAN_SOCKET = request_socket
        _ACTIVE_TOOL_GUARDIAN = {
            "socket": request_socket,
            "deadline": deadline,
            "owner_pid": os.getpid(),
            "readiness_token": readiness_token,
            "authority_state_sha256": authority_state_sha256,
            "directory": payload["directory"],
            "tools": tools,
        }
        leases: dict[str, dict[str, Any]] = {}
        sequences: dict[int, int] = {request_socket.fileno(): 0}
        clients: dict[int, socket.socket] = {request_socket.fileno(): request_socket}
        client_tokens: dict[int, str] = {
            request_socket.fileno(): os.urandom(16).hex()
        }
        selector = selectors.DefaultSelector()
        selector.register(request_socket, selectors.EVENT_READ, "client")
        selector.register(liveness_fd, selectors.EVENT_READ, "liveness")
        stopping = False
        root_dead = False

        def close_client(channel: socket.socket, *, clean_owned: bool = True) -> None:
            descriptor = channel.fileno()
            owner_token = client_tokens.pop(descriptor, None)
            try:
                selector.unregister(channel)
            except (KeyError, ValueError):
                pass
            clients.pop(descriptor, None)
            sequences.pop(descriptor, None)
            try:
                channel.close()
            except OSError:
                pass
            if clean_owned and isinstance(owner_token, str):
                owner_deadline = max(time.monotonic() + 10, deadline)
                for lease_id, lease in list(leases.items()):
                    if lease.get("owner_token") != owner_token:
                        continue
                    result = _guardian_finalize_lease(
                        lease, terminate=True, deadline=owner_deadline
                    )
                    if result is None:
                        raise FreshTargetError(
                            "authority guardian owner cleanup remained non-terminal"
                        )
                    close_lease_client(lease)
                    leases.pop(lease_id, None)

        def close_lease_client(lease: dict[str, Any]) -> None:
            child_channel = lease.get("client_socket")
            if isinstance(child_channel, socket.socket):
                close_client(child_channel)
                lease["client_socket"] = None

        def validate_lease_request(
            value: dict[str, Any], owner_token: str
        ) -> dict[str, Any]:
            if set(value) != {"seq", "op", "lease_id", "identity", "deadline"}:
                raise FreshTargetError("authority guardian lease request keys drift")
            lease_id = value.get("lease_id")
            lease = leases.get(lease_id) if isinstance(lease_id, str) else None
            if (
                lease is None
                or value.get("identity") != lease.get("identity")
                or lease.get("owner_token") != owner_token
            ):
                raise FreshTargetError("authority guardian lease identity drift")
            if (
                not isinstance(value.get("deadline"), (int, float))
                or isinstance(value.get("deadline"), bool)
            ):
                raise FreshTargetError("authority guardian lease deadline drift")
            return lease

        def handle_packet(
            channel: socket.socket,
            request: dict[str, Any],
            descriptors: tuple[int, ...],
        ) -> None:
            nonlocal stopping, orderly_stop
            seq = request.get("seq")
            op = request.get("op")
            descriptor = channel.fileno()
            owner_token = client_tokens.get(descriptor)
            if type(seq) is not int or seq != sequences.get(descriptor, 0) + 1:
                raise FreshTargetError("authority guardian request sequence drift")
            sequences[descriptor] = seq
            if not isinstance(op, str):
                raise FreshTargetError("authority guardian request operation is invalid")
            if not isinstance(owner_token, str):
                raise FreshTargetError("authority guardian client owner token is missing")
            response: dict[str, Any]
            response_fds: tuple[int, ...] = ()
            child_channel: socket.socket | None = None
            try:
                if root_dead and op not in {"poll", "terminate", "stop"}:
                    raise FreshTargetError("authority guardian root liveness ended")
                if op == "spawn-exec":
                    result = _guardian_start_exec_request(
                        request, descriptors, leases, owner_token, deadline
                    )
                    response = {"seq": seq, "ok": True, "op": op, **result}
                elif op == "fork":
                    result, response_fds, child_channel = _guardian_start_fork_request(
                        request, descriptors, leases, owner_token, deadline
                    )
                    response = {"seq": seq, "ok": True, "op": op, **result}
                    if child_channel is not None:
                        clients[child_channel.fileno()] = child_channel
                        sequences[child_channel.fileno()] = 0
                        client_tokens[child_channel.fileno()] = os.urandom(16).hex()
                        selector.register(child_channel, selectors.EVENT_READ, "client")
                elif op == "snapshot-ledgers":
                    snapshots = _guardian_snapshot_ledgers(
                        request,
                        descriptors,
                        ledger_directory,
                        created,
                        min(deadline, float(request.get("deadline", deadline))),
                    )
                    response = {
                        "seq": seq,
                        "ok": True,
                        "op": op,
                        "snapshots": snapshots,
                    }
                elif op in {"poll", "terminate"}:
                    if descriptors:
                        raise FreshTargetError("authority guardian lease request carried descriptors")
                    lease = validate_lease_request(request, owner_token)
                    result = _guardian_finalize_lease(
                        lease,
                        terminate=op == "terminate",
                        deadline=min(deadline, float(request["deadline"])),
                    )
                    if result is not None:
                        close_lease_client(lease)
                        leases.pop(str(request["lease_id"]), None)
                    response = {
                        "seq": seq,
                        "ok": True,
                        "op": op,
                        "returncode": result,
                    }
                elif op == "stop":
                    if channel is not request_socket or descriptors or set(request) != {"seq", "op"}:
                        raise FreshTargetError("authority guardian stop request drift")
                    orderly_stop = (channel, seq)
                    stopping = True
                    return
                else:
                    raise FreshTargetError("authority guardian request operation is not allowlisted")
                _guardian_send_packet(channel, response, response_fds)
            finally:
                for fd in response_fds:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
                for fd in descriptors:
                    try:
                        os.close(fd)
                    except OSError:
                        pass

        try:
            while not stopping:
                events = selector.select(0.1)
                for key, _ in events:
                    if key.data == "liveness":
                        try:
                            message = os.read(liveness_fd, 4096)
                        except BlockingIOError:
                            continue
                        if not message:
                            root_dead = True
                            stopping = True
                        continue
                    channel = key.fileobj
                    try:
                        packet = _guardian_recv_packet(channel, nonblocking=True)
                    except BaseException as exc:
                        runtime_errors.append(f"request:{type(exc).__name__}:{str(exc)[:128]}")
                        root_dead = True
                        stopping = True
                        continue
                    if packet is None:
                        continue
                    request, descriptors = packet
                    if request.get("op") == "EOF":
                        if channel is request_socket:
                            root_dead = True
                            stopping = True
                        else:
                            close_client(channel)
                        continue
                    try:
                        handle_packet(channel, request, descriptors)
                    except BaseException as exc:
                        for fd in descriptors:
                            try:
                                os.close(fd)
                            except OSError:
                                pass
                        try:
                            _guardian_send_packet(channel, {
                                "seq": request.get("seq"),
                                "ok": False,
                                "op": request.get("op"),
                                "error": f"{type(exc).__name__}: {str(exc)[:512]}",
                            })
                        except BaseException:
                            root_dead = True
                            stopping = True
        finally:
            if root_dead:
                for channel in list(clients.values()):
                    while True:
                        try:
                            packet = _guardian_recv_packet(channel, nonblocking=True)
                        except BaseException as exc:
                            runtime_errors.append(f"drain:{type(exc).__name__}:{str(exc)[:128]}")
                            break
                        if packet is None or packet[0].get("op") == "EOF":
                            break
                        for fd in packet[1]:
                            try:
                                os.close(fd)
                            except OSError:
                                pass
            cleanup_deadline = max(time.monotonic() + 10, deadline)
            for lease_id, lease in list(leases.items()):
                try:
                    result = _guardian_finalize_lease(
                        lease, terminate=True, deadline=cleanup_deadline
                    )
                    if result is None:
                        runtime_errors.append(f"lease:{lease_id}:not-terminal")
                except BaseException as exc:
                    runtime_errors.append(f"lease:{lease_id}:{type(exc).__name__}:{str(exc)[:128]}")
                close_lease_client(lease)
                leases.pop(lease_id, None)
            for channel in list(clients.values()):
                if orderly_stop is not None and channel is orderly_stop[0]:
                    continue
                close_client(channel)
            selector.close()
    except BaseException as exc:
        setup_error = exc
        if status_fd >= 0:
            try:
                message = json.dumps(
                    {
                        "ready": False,
                        "guardian_identity": None,
                        "readiness_token": None,
                        "authority_state_sha256": None,
                        "directory": None,
                        "tools": {
                            "error": f"{type(exc).__name__}: {str(exc)[:256]}"
                        },
                    },
                    separators=(",", ":"),
                ).encode("ascii")
                os.write(status_fd, message + b"\n")
            except OSError:
                pass
    finally:
        if status_fd >= 0:
            try:
                os.close(status_fd)
            except OSError:
                pass
        if request_fd >= 0:
            try:
                os.close(request_fd)
            except OSError:
                pass
        try:
            os.close(liveness_fd)
        except OSError:
            pass
        try:
            os.close(journal_fd)
        except OSError as exc:
            cleanup_errors.append(f"close-journal:{exc.errno}")
        cleanup_errors.extend(_guardian_cleanup_strict(directory, created))
        if lease_fd >= 0:
            try:
                os.close(lease_fd)
            except OSError as exc:
                cleanup_errors.append(f"close-lease:{exc.errno}")
        if orderly_stop is not None:
            channel, seq = orderly_stop
            try:
                _guardian_send_packet(channel, {
                    "seq": seq,
                    "ok": not runtime_errors and not cleanup_errors and setup_error is None,
                    "op": "stop",
                    "cleanup_errors": [*runtime_errors, *cleanup_errors],
                    "directory_removed": directory is None or not directory.exists(),
                })
            except BaseException as exc:
                cleanup_errors.append(f"stop-receipt:{type(exc).__name__}")
        if request_socket is not None:
            try:
                request_socket.close()
            except OSError:
                pass
        os._exit(0 if setup_error is None and not runtime_errors and not cleanup_errors else 111)


def _read_guardian_ready(fd: int, deadline: float) -> dict[str, Any]:
    buffer = bytearray()
    selector = selectors.DefaultSelector()
    os.set_blocking(fd, False)
    selector.register(fd, selectors.EVENT_READ)
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError("authority tool guardian setup exceeded its wall-time limit")
            events = selector.select(min(remaining, 0.05))
            for key, _ in events:
                chunk = os.read(key.fd, min(4096, 64 * 1024 - len(buffer) + 1))
                if not chunk:
                    raise FreshTargetError("authority tool guardian closed before readiness")
                buffer.extend(chunk)
                if len(buffer) > 64 * 1024:
                    raise FreshTargetError("authority tool guardian readiness exceeded its cap")
                if b"\n" in buffer:
                    raw, trailing = bytes(buffer).split(b"\n", 1)
                    if trailing:
                        raise FreshTargetError("authority tool guardian returned trailing output")
                    value = _strict_decoder_json(raw.decode("utf-8"), "tool guardian readiness", {
                        "ready", "guardian_identity", "readiness_token",
                        "authority_state_sha256", "directory", "tools"
                    })
                    if value.get("ready") is not True:
                        error = value.get("tools")
                        detail = error.get("error") if isinstance(error, dict) else None
                        raise FreshTargetError(
                            "authority tool guardian refused setup"
                            + (f": {detail}" if isinstance(detail, str) else "")
                        )
                    return value
    finally:
        selector.close()
        os.close(fd)


def _assert_guardian_readiness_identity(
    ready: dict[str, Any], pid: int, expected_parent_pid: int,
) -> dict[str, Any]:
    guardian_identity = ready.get("guardian_identity")
    try:
        live_guardian_sid = os.getsid(pid)
    except OSError:
        live_guardian_sid = None
    if (
        not isinstance(guardian_identity, dict)
        or guardian_identity.get("pid") != pid
        or guardian_identity.get("pgid") != pid
        or guardian_identity.get("sid") != pid
        or live_guardian_sid != pid
        or guardian_identity.get("ppid") != expected_parent_pid
        or guardian_identity.get("uid") != os.getuid()
    ):
        raise FreshTargetError("authority guardian readiness identity drift")
    return guardian_identity


def _start_tool_guardian(deadline: float) -> dict[str, Any]:
    parent_socket, child_socket = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
    parent_socket.setblocking(False)
    child_socket.setblocking(False)
    liveness_read, liveness_write = os.pipe()
    status_read, status_write = os.pipe()
    journal_fd, journal_path = tempfile.mkstemp(
        prefix=".dsh-guardian-journal-",
        dir=_minimal_subprocess_env()["TMPDIR"],
    )
    os.unlink(journal_path)
    os.fchmod(journal_fd, 0o600)
    _set_fd_cloexec(journal_fd)
    pid = os.fork()
    if pid == 0:
        parent_socket.close()
        os.close(liveness_write)
        os.close(status_read)
        _tool_guardian_child(
            child_socket.detach(), status_write, liveness_read, journal_fd, deadline
        )
    child_socket.close()
    os.close(liveness_read)
    os.close(status_write)
    try:
        ready = _read_guardian_ready(status_read, deadline)
    except BaseException:
        parent_socket.close()
        os.close(liveness_write)
        os.close(journal_fd)
        _kill_fork_worker(pid)
        raise
    try:
        guardian_identity = _assert_guardian_readiness_identity(
            ready, pid, os.getpid()
        )
    except FreshTargetError:
        parent_socket.close()
        os.close(liveness_write)
        os.close(journal_fd)
        _kill_fork_worker(pid)
        raise
    authority = _copy_guardian_authority_state(
        ready, str(ready.get("readiness_token", ""))
    )
    return {
        "pid": pid,
        "owner_pid": os.getpid(),
        "socket": parent_socket,
        "request_sequence": 0,
        "liveness_fd": liveness_write,
        "journal_fd": journal_fd,
        "guardian_identity": guardian_identity,
        "deadline": deadline,
        **authority,
    }


def _guardian_rpc(
    op: str,
    body: dict[str, Any],
    *,
    fds: tuple[int, ...] = (),
    deadline: float | None = None,
) -> tuple[dict[str, Any], tuple[int, ...]]:
    state = _ACTIVE_TOOL_GUARDIAN
    if state is None:
        raise FreshTargetError("authority guardian is not active")
    channel = state.get("socket")
    if not isinstance(channel, socket.socket):
        raise FreshTargetError("authority guardian request channel is unavailable")
    shared = float(state["deadline"])
    requested = float(deadline) if deadline is not None else shared
    request_deadline = requested if op == "stop" else min(shared, requested)
    _remaining_media_timeout(request_deadline, 1, f"authority guardian {op}")
    seq = state.get("request_sequence", 0) + 1
    if type(seq) is not int or seq <= 0:
        raise FreshTargetError("authority guardian request sequence is invalid")
    request = {"seq": seq, "op": op, **body}

    def guardian_exited() -> bool:
        guardian_pid = state.get("pid")
        return (
            state.get("owner_pid") == os.getpid()
            and isinstance(guardian_pid, int)
            and guardian_pid > 1
            and _waitid_terminal(guardian_pid) is not None
        )

    selector = selectors.DefaultSelector()
    try:
        selector.register(channel, selectors.EVENT_WRITE)
        while True:
            remaining = request_deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError(f"authority guardian {op} request exceeded its deadline")
            if guardian_exited():
                raise FreshTargetError(f"authority guardian died before its {op} request")
            if selector.select(min(remaining, 0.05)):
                _guardian_send_packet(channel, request, fds)
                state["request_sequence"] = seq
                break
        selector.modify(channel, selectors.EVENT_READ)
        while True:
            remaining = request_deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError(f"authority guardian {op} response exceeded its deadline")
            if guardian_exited():
                raise FreshTargetError(f"authority guardian died before its {op} response")
            if not selector.select(min(remaining, 0.05)):
                continue
            packet = _guardian_recv_packet(channel, nonblocking=True)
            if packet is None:
                continue
            response, response_fds = packet
            if response.get("op") == "EOF":
                raise FreshTargetError("authority guardian died before its response")
            if response.get("seq") != seq or response.get("op") != op:
                for fd in response_fds:
                    os.close(fd)
                raise FreshTargetError("authority guardian response identity drift")
            if response.get("ok") is not True:
                for fd in response_fds:
                    os.close(fd)
                detail = response.get("error")
                if not isinstance(detail, str) and isinstance(response.get("cleanup_errors"), list):
                    detail = ",".join(str(item) for item in response["cleanup_errors"][:8])
                raise FreshTargetError(
                    f"authority guardian {op} refused"
                    + (f": {detail}" if isinstance(detail, str) else "")
                )
            return response, response_fds
    except (OSError, FreshTargetError):
        raise
    finally:
        selector.close()


def _stop_tool_guardian(state: dict[str, Any]) -> None:
    failures: list[BaseException] = []
    stop_deadline = time.monotonic() + 15
    cleanup_deadline = time.monotonic() + 30
    try:
        response, response_fds = _guardian_rpc("stop", {}, deadline=stop_deadline)
        if response_fds:
            for fd in response_fds:
                os.close(fd)
            raise FreshTargetError("authority guardian stop returned descriptors")
        if (
            response.get("directory_removed") is not True
            or response.get("cleanup_errors") != []
        ):
            raise FreshTargetError("authority guardian did not prove strict zero-residue cleanup")
    except BaseException as exc:
        failures.append(exc)
    channel = state.get("socket")
    if isinstance(channel, socket.socket):
        try:
            channel.close()
        except OSError as exc:
            failures.append(
                FreshTargetError(f"authority guardian channel close failed: {exc.errno}")
            )
        state["socket"] = None
    liveness_fd = state.get("liveness_fd")
    if isinstance(liveness_fd, int) and liveness_fd >= 0:
        try:
            os.close(liveness_fd)
        except OSError as exc:
            failures.append(
                FreshTargetError(f"authority guardian liveness close failed: {exc.errno}")
            )
        state["liveness_fd"] = -1
    pid = state.get("pid")
    guardian_identity = state.get("guardian_identity")
    status_value: int | None = None
    if (
        isinstance(pid, int)
        and pid > 1
        and isinstance(guardian_identity, dict)
        and guardian_identity.get("pid") == pid
    ):
        kill_sent = False
        while time.monotonic() < cleanup_deadline:
            try:
                waited, candidate = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError as exc:
                failures.append(FreshTargetError(
                    "authority guardian child ownership was lost before cleanup proof"
                ))
                break
            if waited == pid:
                status_value = candidate
                break
            if not kill_sent and (failures or time.monotonic() >= stop_deadline):
                current = _proc_identity(pid)
                if current is None:
                    time.sleep(0.002)
                    continue
                if not _same_proc_identity(guardian_identity, current):
                    failures.append(FreshTargetError(
                        "authority guardian PID identity changed before fallback cleanup"
                    ))
                    break
                try:
                    current_sid = os.getsid(pid)
                except OSError:
                    current_sid = None
                if guardian_identity.get("sid") != pid or current_sid != pid:
                    failures.append(FreshTargetError(
                        "authority guardian SID identity changed before fallback cleanup"
                    ))
                    break
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                except PermissionError as exc:
                    failures.append(FreshTargetError(
                        "authority guardian fallback kill was denied"
                    ))
                    break
                kill_sent = True
            time.sleep(0.01)
        if status_value is None:
            failures.append(FreshTargetError("authority guardian cleanup receipt timed out"))
        elif not os.WIFEXITED(status_value) or os.WEXITSTATUS(status_value) != 0:
            failures.append(FreshTargetError("authority guardian exited without a clean receipt"))
    else:
        failures.append(FreshTargetError("authority guardian cleanup identity is missing"))

    journal_fd = state.get("journal_fd")
    if isinstance(journal_fd, int) and journal_fd >= 0:
        try:
            if status_value is None:
                raise FreshTargetError(
                    "authority guardian journal cannot be recovered before guardian exit"
                )
            open_requests = _guardian_recover_journal(state, cleanup_deadline)
            if open_requests:
                failures.append(FreshTargetError(
                    "authority guardian crash journal required orphan recovery"
                ))
        except BaseException as exc:
            failures.append(exc)
        finally:
            try:
                os.close(journal_fd)
            except OSError as exc:
                failures.append(FreshTargetError(
                    f"authority guardian crash journal close failed: {exc.errno}"
                ))
            state["journal_fd"] = -1
    else:
        failures.append(FreshTargetError(
            "authority guardian crash journal descriptor is missing"
        ))
    expected = state.get("directory")
    path = Path(expected["path"]) if isinstance(expected, dict) and isinstance(expected.get("path"), str) else None
    if path is None:
        failures.append(FreshTargetError("authority guardian cleanup path identity is missing"))
    else:
        try:
            remaining = path.lstat()
        except FileNotFoundError:
            remaining = None
        if remaining is not None:
            if (
                not isinstance(expected.get("dev"), int)
                or not isinstance(expected.get("ino"), int)
                or (remaining.st_dev, remaining.st_ino)
                != (expected["dev"], expected["ino"])
                or remaining.st_uid != os.getuid()
                or not stat.S_ISDIR(remaining.st_mode)
            ):
                failures.append(FreshTargetError(
                    "authority guardian cleanup directory identity drift"
                ))
            else:
                recovery_errors = _guardian_cleanup_strict(path, [])
                try:
                    path.lstat()
                except FileNotFoundError:
                    removed = True
                else:
                    removed = False
                if recovery_errors or not removed:
                    failures.append(FreshTargetError(
                        "authority guardian left a private directory residue"
                        + (
                            f" ({','.join(recovery_errors)})"
                            if recovery_errors else ""
                        )
                    ))
    if failures:
        detail = "; ".join(
            f"{type(item).__name__}: {str(item)[:320]}" for item in failures[:16]
        )
        raise FreshTargetError(detail) from failures[0]


@contextmanager
def _tool_guardian_scope(deadline: float) -> Iterable[dict[str, Any]]:
    global _ACTIVE_TOOL_GUARDIAN, _ACTIVE_TOOL_GUARDIAN_CONTROL_FD
    global _ACTIVE_TOOL_GUARDIAN_SOCKET, _ACTIVE_TOOL_GUARDIAN_REQUEST_SEQUENCE
    if _ACTIVE_TOOL_GUARDIAN is not None:
        yield _ACTIVE_TOOL_GUARDIAN
        return
    state = _start_tool_guardian(deadline)
    _ACTIVE_TOOL_GUARDIAN = state
    _ACTIVE_TOOL_GUARDIAN_SOCKET = state["socket"]
    _ACTIVE_TOOL_GUARDIAN_CONTROL_FD = state["socket"].fileno()
    _ACTIVE_TOOL_GUARDIAN_REQUEST_SEQUENCE = 0
    try:
        yield state
    finally:
        try:
            _stop_tool_guardian(state)
        finally:
            _ACTIVE_TOOL_GUARDIAN = None
            _ACTIVE_TOOL_GUARDIAN_SOCKET = None
            _ACTIVE_TOOL_GUARDIAN_CONTROL_FD = -1
            _ACTIVE_TOOL_GUARDIAN_REQUEST_SEQUENCE = 0


def _guardian_track_process(pid: int, active: bool) -> None:
    raise FreshTargetError(
        "direct parent process registration is forbidden; guardian must own the child"
    )


class _ProcRegionInfo(ctypes.Structure):
    _fields_ = [
        ("protection", ctypes.c_uint32),
        ("max_protection", ctypes.c_uint32),
        ("inheritance", ctypes.c_uint32),
        ("flags", ctypes.c_uint32),
        ("offset", ctypes.c_uint64),
        ("behavior", ctypes.c_uint32),
        ("user_wired_count", ctypes.c_uint32),
        ("user_tag", ctypes.c_uint32),
        ("pages_resident", ctypes.c_uint32),
        ("pages_shared_now_private", ctypes.c_uint32),
        ("pages_swapped_out", ctypes.c_uint32),
        ("pages_dirtied", ctypes.c_uint32),
        ("ref_count", ctypes.c_uint32),
        ("shadow_depth", ctypes.c_uint32),
        ("share_mode", ctypes.c_uint32),
        ("private_pages_resident", ctypes.c_uint32),
        ("shared_pages_resident", ctypes.c_uint32),
        ("obj_id", ctypes.c_uint32),
        ("depth", ctypes.c_uint32),
        ("address", ctypes.c_uint64),
        ("size", ctypes.c_uint64),
    ]


class _VInfoStat(ctypes.Structure):
    _fields_ = [
        ("dev", ctypes.c_uint32),
        ("mode", ctypes.c_uint16),
        ("nlink", ctypes.c_uint16),
        ("ino", ctypes.c_uint64),
        ("uid", ctypes.c_uint32),
        ("gid", ctypes.c_uint32),
        ("atime", ctypes.c_int64),
        ("atimensec", ctypes.c_int64),
        ("mtime", ctypes.c_int64),
        ("mtimensec", ctypes.c_int64),
        ("ctime", ctypes.c_int64),
        ("ctimensec", ctypes.c_int64),
        ("birthtime", ctypes.c_int64),
        ("birthtimensec", ctypes.c_int64),
        ("size", ctypes.c_int64),
        ("blocks", ctypes.c_int64),
        ("blksize", ctypes.c_int32),
        ("flags", ctypes.c_uint32),
        ("gen", ctypes.c_uint32),
        ("rdev", ctypes.c_uint32),
        ("qspare", ctypes.c_int64 * 2),
    ]


class _VnodeInfo(ctypes.Structure):
    _fields_ = [
        ("stat", _VInfoStat),
        ("type", ctypes.c_int),
        ("pad", ctypes.c_int),
        ("fsid", ctypes.c_int32 * 2),
    ]


class _VnodeInfoPath(ctypes.Structure):
    _fields_ = [("info", _VnodeInfo), ("path", ctypes.c_char * 1024)]


class _ProcRegionWithPathInfo(ctypes.Structure):
    _fields_ = [("region", _ProcRegionInfo), ("vnode", _VnodeInfoPath)]


if ctypes.sizeof(_ProcRegionWithPathInfo) != 1272:
    raise RuntimeError("unsupported Darwin proc_regionwithpathinfo ABI")


def _assert_guardian_directory(state: dict[str, Any]) -> None:
    expected = state.get("directory")
    if not isinstance(expected, dict) or not isinstance(expected.get("path"), str):
        raise FreshTargetError("authority tool guardian directory state is invalid")
    path = Path(expected["path"])
    try:
        info = path.lstat()
    except OSError as exc:
        raise FreshTargetError("authority tool guardian directory disappeared") from exc
    actual = {
        "dev": info.st_dev,
        "ino": info.st_ino,
        "mode": info.st_mode,
        "mtime_ns": info.st_mtime_ns,
        "ctime_ns": info.st_ctime_ns,
        "flags": info.st_flags,
    }
    if (
        any(expected.get(key) != value for key, value in actual.items())
        or not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o500
        or info.st_uid != os.getuid()
        or not (info.st_flags & stat.UF_IMMUTABLE)
    ):
        raise FreshTargetError("authority tool guardian directory identity drift")


def _assert_root_owned_path(path: Path, label: str) -> None:
    for node in (path, *path.parents):
        try:
            info = node.lstat()
        except OSError as exc:
            raise FreshTargetError(f"{label} trusted system path is unavailable") from exc
        if stat.S_ISLNK(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise FreshTargetError(
                f"{label} trusted system path must be root-owned and non-writable"
            )
        if node == Path("/"):
            break


def _assert_python_runtime_link() -> None:
    try:
        link = PYTHON_RUNTIME_LINK_PATH.lstat()
        target = os.readlink(PYTHON_RUNTIME_LINK_PATH)
        resolved = PYTHON_RUNTIME_LINK_PATH.resolve(strict=True)
    except OSError as exc:
        raise FreshTargetError("pinned Python runtime link is unavailable") from exc
    if (
        not stat.S_ISLNK(link.st_mode)
        or link.st_uid != 0
        or target != PYTHON_RUNTIME_LINK_TARGET
        or resolved != PYTHON_RUNTIME_PATH
    ):
        raise FreshTargetError("pinned Python runtime link drift")
    _assert_root_owned_path(PYTHON_RUNTIME_LINK_PATH.parent, "Python runtime link parent")


def _open_system_python_runtime(
    deadline: float,
) -> tuple[int, Path, dict[str, Any]]:
    _assert_python_runtime_link()
    _assert_root_owned_path(PYTHON_RUNTIME_PATH, "Python runtime")
    _assert_root_owned_path(PYTHON_FRAMEWORK_PATH, "Python framework")
    flags = _governed_read_only_flags()
    runtime_fd = os.open(PYTHON_RUNTIME_PATH, flags)
    framework_fd = -1
    try:
        runtime = os.fstat(runtime_fd)
        framework_fd = os.open(PYTHON_FRAMEWORK_PATH, flags)
        framework = os.fstat(framework_fd)
        if (
            not stat.S_ISREG(runtime.st_mode)
            or not stat.S_ISREG(framework.st_mode)
            or not (runtime.st_mode & 0o111)
            or _bounded_media_hash_fd(
                runtime_fd, runtime.st_size, "pinned Python runtime", deadline
            )
            != PYTHON_RUNTIME_SHA256
            or _bounded_media_hash_fd(
                framework_fd, framework.st_size, "pinned Python framework", deadline
            )
            != PYTHON_FRAMEWORK_SHA256
        ):
            raise FreshTargetError("pinned root-owned Python runtime/framework drift")
        expected = {
            "path": str(PYTHON_RUNTIME_LINK_PATH),
            "mapped_path": str(PYTHON_RUNTIME_PATH),
            "sha256": PYTHON_RUNTIME_SHA256,
            "label": "python3.9 runtime",
            "dev": runtime.st_dev,
            "ino": runtime.st_ino,
            "size": runtime.st_size,
            "mode": runtime.st_mode,
            "mtime_ns": runtime.st_mtime_ns,
            "ctime_ns": runtime.st_ctime_ns,
            "flags": runtime.st_flags,
            "system_root": True,
            "system_kind": "python-runtime",
            "framework": {
                "dev": framework.st_dev,
                "ino": framework.st_ino,
                "size": framework.st_size,
                "mode": framework.st_mode,
                "mtime_ns": framework.st_mtime_ns,
                "ctime_ns": framework.st_ctime_ns,
                "flags": framework.st_flags,
                "sha256": PYTHON_FRAMEWORK_SHA256,
            },
        }
        return runtime_fd, PYTHON_RUNTIME_LINK_PATH, expected
    except BaseException:
        os.close(runtime_fd)
        raise
    finally:
        if framework_fd >= 0:
            os.close(framework_fd)


def _open_root_owned_system_tool(
    path: Path,
    expected_sha256: str,
    label: str,
    deadline: float,
) -> tuple[int, Path, dict[str, Any]]:
    """Anchor an Apple/root-owned executable that cannot run from a copied path."""
    _assert_root_owned_path(path, label)
    flags = _governed_read_only_flags()
    fd = os.open(path, flags)
    try:
        opened = os.fstat(fd)
        if (
            not stat.S_ISREG(opened.st_mode)
            or not (opened.st_mode & 0o111)
            or _bounded_media_hash_fd(fd, opened.st_size, f"pinned {label}", deadline)
            != expected_sha256
        ):
            raise FreshTargetError(f"pinned root-owned {label} drift")
        expected = {
            "path": str(path),
            "sha256": expected_sha256,
            "label": label,
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": opened.st_mode,
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "flags": opened.st_flags,
            "system_root": True,
            "system_kind": "apple-system-tool",
            "dependencies": ["APPLE_SEALED_SYSTEM_ROOT"],
        }
        return fd, path, expected
    except BaseException:
        os.close(fd)
        raise


def _open_guardian_tool(
    original_path: str, deadline: float
) -> tuple[int, Path, dict[str, Any]]:
    if original_path in {str(PYTHON_RUNTIME_PATH), str(PYTHON_RUNTIME_LINK_PATH)}:
        return _open_system_python_runtime(deadline)
    if original_path == str(SANDBOX_EXEC_PATH):
        return _open_root_owned_system_tool(
            SANDBOX_EXEC_PATH,
            SANDBOX_EXEC_SHA256,
            "sandbox-exec",
            deadline,
        )
    state = _ACTIVE_TOOL_GUARDIAN
    if state is None:
        raise FreshTargetError("authority tool guardian is not active")
    _remaining_media_timeout(deadline, 1, "authority tool guardian lookup")
    _assert_guardian_directory(state)
    tools = state.get("tools")
    expected = tools.get(original_path) if isinstance(tools, dict) else None
    if not isinstance(expected, dict) or not isinstance(expected.get("path"), str):
        raise FreshTargetError("authority command requested an ungoverned executable")
    path = Path(expected["path"])
    flags = _governed_read_only_flags()
    try:
        before = path.lstat()
        fd = os.open(path, flags)
    except OSError as exc:
        raise FreshTargetError("authority executable snapshot cannot be opened") from exc
    try:
        opened = os.fstat(fd)
        actual = {
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": opened.st_mode,
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "flags": opened.st_flags,
        }
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(opened.st_mode)
            or stat.S_IMODE(opened.st_mode) != 0o500
            or opened.st_nlink != 1
            or not (opened.st_flags & stat.UF_IMMUTABLE)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or any(expected.get(key) != value for key, value in actual.items())
            or _bounded_media_hash_fd(
                fd,
                opened.st_size,
                f"pinned {expected.get('label', 'authority tool')}",
                deadline,
            )
            != expected.get("sha256")
        ):
            raise FreshTargetError("authority executable snapshot identity or digest drift")
        return fd, path, expected
    except BaseException:
        os.close(fd)
        raise


def _assert_guardian_tool_stable(
    fd: int,
    path: Path,
    expected: dict[str, Any],
    deadline: float,
    phase: str,
) -> None:
    state = _ACTIVE_TOOL_GUARDIAN
    if state is None:
        raise FreshTargetError("authority tool guardian ended during command")
    if expected.get("system_root") is not True:
        _assert_guardian_directory(state)
    try:
        opened = os.fstat(fd)
        identity_path = (
            PYTHON_RUNTIME_PATH
            if expected.get("system_kind") == "python-runtime"
            else path
        )
        pathname = identity_path.lstat()
    except OSError as exc:
        raise FreshTargetError(f"authority executable snapshot disappeared {phase}") from exc
    fields = {
        "dev": opened.st_dev,
        "ino": opened.st_ino,
        "size": opened.st_size,
        "mode": opened.st_mode,
        "mtime_ns": opened.st_mtime_ns,
        "ctime_ns": opened.st_ctime_ns,
        "flags": opened.st_flags,
    }
    if (
        (pathname.st_dev, pathname.st_ino) != (opened.st_dev, opened.st_ino)
        or opened.st_nlink != 1
        or (
            expected.get("system_root") is not True
            and (
                stat.S_IMODE(opened.st_mode) != 0o500
                or not (opened.st_flags & stat.UF_IMMUTABLE)
            )
        )
        or any(expected.get(key) != value for key, value in fields.items())
        or _bounded_media_hash_fd(
            fd,
            opened.st_size,
            f"pinned {expected.get('label', 'authority tool')} {phase}",
            deadline,
        )
        != expected.get("sha256")
    ):
        raise FreshTargetError(f"authority executable snapshot changed {phase}")
    if (
        expected.get("system_root") is True
        and expected.get("system_kind") != "python-runtime"
    ):
        _assert_root_owned_path(path, str(expected.get("label", "system tool")))
    if expected.get("system_kind") == "python-runtime":
        framework_expected = expected.get("framework")
        if not isinstance(framework_expected, dict):
            raise FreshTargetError("pinned Python framework state is missing")
        _assert_python_runtime_link()
        _assert_root_owned_path(PYTHON_RUNTIME_PATH, "Python runtime")
        _assert_root_owned_path(PYTHON_FRAMEWORK_PATH, "Python framework")
        framework_fd = os.open(PYTHON_FRAMEWORK_PATH, _governed_read_only_flags())
        try:
            framework = os.fstat(framework_fd)
            fields = {
                "dev": framework.st_dev,
                "ino": framework.st_ino,
                "size": framework.st_size,
                "mode": framework.st_mode,
                "mtime_ns": framework.st_mtime_ns,
                "ctime_ns": framework.st_ctime_ns,
                "flags": framework.st_flags,
            }
            if (
                any(framework_expected.get(key) != value for key, value in fields.items())
                or _bounded_media_hash_fd(
                    framework_fd,
                    framework.st_size,
                    f"pinned Python framework {phase}",
                    deadline,
                )
                != PYTHON_FRAMEWORK_SHA256
            ):
                raise FreshTargetError(f"pinned Python framework changed {phase}")
        finally:
            os.close(framework_fd)


def _attest_suspended_executable(
    pid: int, path: Path, fd: int, label: str
) -> None:
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    proc_pidinfo = libproc.proc_pidinfo
    proc_pidinfo.argtypes = [
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint64,
        ctypes.c_void_p,
        ctypes.c_int,
    ]
    proc_pidinfo.restype = ctypes.c_int
    opened = os.fstat(fd)
    address = 0
    matched = 0
    for _ in range(4096):
        region = _ProcRegionWithPathInfo()
        count = proc_pidinfo(
            pid,
            PROC_PIDREGIONPATHINFO,
            address,
            ctypes.byref(region),
            ctypes.sizeof(region),
        )
        if count == 0:
            break
        if count != ctypes.sizeof(region):
            raise FreshTargetError(f"suspended {label} returned a partial mapped-vnode record")
        region_path = bytes(region.vnode.path).split(b"\0", 1)[0]
        try:
            decoded_path = region_path.decode("utf-8") if region_path else ""
        except UnicodeDecodeError as exc:
            raise FreshTargetError(f"suspended {label} mapped path is not UTF-8") from exc
        protection = region.region.protection
        vnode = region.vnode.info.stat
        if decoded_path == str(path) and (
            protection & (VM_PROT_READ | VM_PROT_EXECUTE)
        ) == (VM_PROT_READ | VM_PROT_EXECUTE):
            matched += 1
            if (
                vnode.dev != opened.st_dev
                or vnode.ino != opened.st_ino
                or vnode.size != opened.st_size
                or stat.S_IFMT(vnode.mode) != stat.S_IFREG
                or vnode.mtime * 1_000_000_000 + vnode.mtimensec
                != opened.st_mtime_ns
                or vnode.ctime * 1_000_000_000 + vnode.ctimensec
                != opened.st_ctime_ns
            ):
                raise FreshTargetError(
                    f"suspended {label} mapped executable vnode does not match its held snapshot"
                )
        elif (
            decoded_path
            and protection & VM_PROT_EXECUTE
            and decoded_path != "/usr/lib/dyld"
            and not decoded_path.startswith(TRUSTED_SYSTEM_LIBRARY_PREFIXES)
        ):
            raise FreshTargetError(
                f"suspended {label} mapped an unexpected executable dependency"
            )
        next_address = region.region.address + region.region.size
        if next_address <= address:
            raise FreshTargetError(f"suspended {label} mapped region walk did not advance")
        address = next_address
    if matched < 1:
        raise FreshTargetError(f"suspended {label} did not map its held executable vnode")


class _SuspendedSpawnProcess:
    def __init__(
        self,
        command: list[str],
        *,
        stdout_pipe: bool,
        stderr_pipe: bool,
        stdin_fd: int | None,
        pass_fds: tuple[int, ...],
        deadline: float,
        cwd: Path,
        environment: dict[str, str],
    ) -> None:
        self.command = command
        self.pid = -1
        self.returncode: int | None = None
        self.stdout: Any = None
        self.stderr: Any = None
        self._deadline = deadline
        self._lease: dict[str, Any] | None = None
        stdout_read = stdout_write = stderr_read = stderr_write = -1
        devnull = -1
        try:
            if stdout_pipe:
                stdout_read, stdout_write = os.pipe()
                _set_fd_cloexec(stdout_read)
                _set_fd_cloexec(stdout_write)
            if stderr_pipe:
                stderr_read, stderr_write = os.pipe()
                _set_fd_cloexec(stderr_read)
                _set_fd_cloexec(stderr_write)
            devnull = os.open("/dev/null", os.O_RDWR | getattr(os, "O_CLOEXEC", 0))
            roles: list[str] = []
            descriptors: list[int] = []
            if stdin_fd is not None:
                roles.append("stdin")
                descriptors.append(stdin_fd)
            roles.extend(["stdout", "stderr"])
            descriptors.extend([
                stdout_write if stdout_pipe else devnull,
                stderr_write if stderr_pipe else devnull,
            ])
            for inherited in pass_fds:
                if not isinstance(inherited, int) or inherited < 0:
                    raise FreshTargetError("authority spawn inherited descriptor is invalid")
                roles.append(f"pass:{inherited}")
                descriptors.append(inherited)
            response, response_fds = _guardian_rpc(
                "spawn-exec",
                {
                    "command": command,
                    "cwd": str(cwd),
                    "environment": environment,
                    "roles": roles,
                    "pass_original_fds": list(pass_fds),
                    "deadline": deadline,
                },
                fds=tuple(descriptors),
                deadline=deadline,
            )
            if response_fds:
                for fd in response_fds:
                    os.close(fd)
                raise FreshTargetError("authority exec start returned unexpected descriptors")
            identity = response.get("identity")
            if not isinstance(identity, dict) or response.get("pid") != identity.get("pid"):
                raise FreshTargetError("authority exec start identity response drift")
            attested_path = response.get("attested_path")
            attested_sha256 = response.get("attested_sha256")
            if (
                not isinstance(attested_path, str)
                or not Path(attested_path).is_absolute()
                or not isinstance(attested_sha256, str)
                or HEX64.fullmatch(attested_sha256) is None
            ):
                raise FreshTargetError("authority exec attestation receipt drift")
            self.pid = int(response["pid"])
            self._lease = {"lease_id": response.get("lease_id"), "identity": identity}
            self.authority_attested_path = attested_path
            self.authority_attested_sha256 = attested_sha256
            if stdout_write >= 0:
                os.close(stdout_write)
                stdout_write = -1
            if stderr_write >= 0:
                os.close(stderr_write)
                stderr_write = -1
            self.stdout = (
                os.fdopen(stdout_read, "rb", buffering=0) if stdout_read >= 0 else None
            )
            stdout_read = -1
            self.stderr = (
                os.fdopen(stderr_read, "rb", buffering=0) if stderr_read >= 0 else None
            )
            stderr_read = -1
        except BaseException:
            if self._lease is not None:
                try:
                    self.returncode = _guardian_lease_status(
                        self._lease, max(deadline, time.monotonic() + 5), terminate=True
                    )
                except FreshTargetError:
                    pass
            raise
        finally:
            for descriptor in (
                stdout_read,
                stdout_write,
                stderr_read,
                stderr_write,
                devnull,
            ):
                if descriptor >= 0:
                    try:
                        os.close(descriptor)
                    except OSError:
                        pass

    def poll(self) -> int | None:
        if self.returncode is not None:
            return self.returncode
        if self._lease is None:
            raise FreshTargetError("authority exec lease is unavailable")
        self.returncode = _guardian_lease_status(self._lease, self._deadline, terminate=False)
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        end = None if timeout is None else time.monotonic() + timeout
        while True:
            result = self.poll()
            if result is not None:
                return result
            if end is not None and time.monotonic() >= end:
                raise subprocess.TimeoutExpired(self.command, timeout)
            time.sleep(0.005)

    def terminate(self) -> None:
        if self.returncode is None and self._lease is not None:
            self.returncode = _guardian_lease_status(
                self._lease, max(self._deadline, time.monotonic() + 5), terminate=True
            )

    def kill(self) -> None:
        self.terminate()

    def assert_tool_stable(self, deadline: float, phase: str) -> None:
        if self.returncode is None:
            raise FreshTargetError("authority child executable closure is not terminal")

    def close_tool(self) -> None:
        return


def _kill_media_process_group(process: subprocess.Popen[Any]) -> None:
    try:
        process.terminate()
    except (OSError, ProcessLookupError, FreshTargetError):
        raise


def _governed_child_environment(value: Any) -> dict[str, str]:
    expected = _minimal_subprocess_env()
    if value is None:
        return expected
    if not isinstance(value, dict) or set(value) != set(expected):
        raise FreshTargetError("authority subprocess environment keys are not allowlisted")
    if value.get("LANG") != "en_US.UTF-8" or value.get("LC_ALL") != "en_US.UTF-8":
        raise FreshTargetError("authority subprocess locale drift")
    allowed_paths = {
        expected["PATH"],
        (f"{FFMPEG_PATH.parent}:" if FFMPEG_PATH is not None else "") + "/usr/bin:/bin:/usr/sbin:/sbin",
    }
    for key in ("DSH_HOME", "HUIZUO_LEGACY_FFMPEG", "HUIZUO_LEGACY_FFPROBE", "HUIZUO_LEGACY_NODE"):
        if value.get(key) != expected.get(key):
            raise FreshTargetError("authority subprocess runtime location drift")
    if value.get("PATH") not in allowed_paths:
        raise FreshTargetError("authority subprocess PATH drift")
    raw_tmp = value.get("TMPDIR")
    if not isinstance(raw_tmp, str) or not raw_tmp:
        raise FreshTargetError("authority subprocess TMPDIR is invalid")
    candidate = Path(raw_tmp)
    try:
        canonical = candidate.resolve(strict=True)
        info = canonical.stat()
    except OSError as exc:
        raise FreshTargetError("authority subprocess TMPDIR is unavailable") from exc
    if (
        not candidate.is_absolute()
        or candidate.absolute() != canonical
        or candidate.is_symlink()
        or not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o700
        or info.st_uid != os.getuid()
    ):
        raise FreshTargetError("authority subprocess TMPDIR must be canonical owned 0700")
    return {key: str(value[key]) for key in sorted(expected)}


def _governed_child_cwd(value: Any) -> Path:
    if value is None:
        return Path("/")
    if not isinstance(value, (str, os.PathLike)):
        raise FreshTargetError("authority subprocess cwd is invalid")
    candidate = Path(value)
    try:
        canonical = candidate.resolve(strict=True)
        info = canonical.stat()
    except OSError as exc:
        raise FreshTargetError("authority subprocess cwd is unavailable") from exc
    if (
        not candidate.is_absolute()
        or candidate.absolute() != canonical
        or candidate.is_symlink()
        or not stat.S_ISDIR(info.st_mode)
        or info.st_uid != os.getuid()
        or stat.S_IMODE(info.st_mode) & 0o022
    ):
        raise FreshTargetError("authority subprocess cwd must be canonical owned private directory")
    return canonical


def _validate_authority_command_shape(command: Any, sandbox_token: object | None = None) -> None:
    if (
        not isinstance(command, list)
        or not command
        or any(not isinstance(argument, str) for argument in command)
        or not Path(command[0]).is_absolute()
    ):
        raise FreshTargetError("authority command must be one absolute string-vector")
    executable = command[0]
    if executable in {str(FFMPEG_PATH), str(FFPROBE_PATH)}:
        if command[1:] == ["-version"]:
            return
        if "-protocol_whitelist" not in command:
            raise FreshTargetError("authority media command lacks its fixed protocol whitelist")
        index = command.index("-protocol_whitelist")
        if index + 1 >= len(command) or command[index + 1] != "file,pipe":
            raise FreshTargetError("authority media protocol whitelist drift")
        if executable == str(FFMPEG_PATH) and "-nostdin" not in command:
            raise FreshTargetError("authority ffmpeg command must disable stdin")
        return
    if executable == str(NODE_PATH):
        if len(command) != 4 or command[1:3] != ["--input-type=module", "-"]:
            raise FreshTargetError("authority Node command shape drift")
        return
    if executable == str(SANDBOX_EXEC_PATH):
        if sandbox_token is not _SANDBOX_BROKER_TOKEN:
            raise FreshTargetError("authority sandbox command is broker-only")
        if len(command) < 4 or command[1:3] != ["-p", SANDBOX_PROFILE]:
            raise FreshTargetError("authority sandbox command shape drift")
        return
    if executable == str(PYTHON_RUNTIME_LINK_PATH):
        if sandbox_token is not _SANDBOX_BROKER_TOKEN:
            raise FreshTargetError("authority sandboxed Python command is broker-only")
        if (
            len(command) < 7
            or command[1:5] != ["-I", "-S", "-B", "-c"]
            or command[5] != SANDBOXED_PYTHON_BOOTSTRAP
            or hashlib.sha256(command[5].encode("utf-8")).hexdigest()
            != SANDBOXED_PYTHON_BOOTSTRAP_SHA256
            or hashlib.sha256(command[6].encode("utf-8")).hexdigest()
            not in NESTED_PYTHON_CODE_SHA256
        ):
            raise FreshTargetError("authority sandboxed Python command shape drift")
        return
    raise FreshTargetError("authority command requested an ungoverned executable or mode")


def _bounded_media_command(
    command: list[str], *, timeout: int, **kwargs: Any
) -> subprocess.CompletedProcess[Any]:
    sandbox_token = kwargs.pop("_sandbox_broker_token", None)
    _validate_authority_command_shape(command, sandbox_token)
    shared_deadline = kwargs.pop("deadline", None)
    if shared_deadline is None and _ACTIVE_TOOL_GUARDIAN is not None:
        shared_deadline = _ACTIVE_TOOL_GUARDIAN.get("deadline")
    if shared_deadline is None:
        shared_deadline = time.monotonic() + timeout
    if not isinstance(shared_deadline, (int, float)) or isinstance(shared_deadline, bool):
        raise FreshTargetError("authority subprocess deadline is invalid")
    if _ACTIVE_TOOL_GUARDIAN is None:
        with _tool_guardian_scope(float(shared_deadline)):
            return _bounded_media_command(
                command,
                timeout=timeout,
                deadline=float(shared_deadline),
                _sandbox_broker_token=sandbox_token,
                **kwargs,
            )
    command_deadline = min(float(shared_deadline), time.monotonic() + timeout)
    _remaining_media_timeout(command_deadline, 1, "authority subprocess")
    if "start_new_session" in kwargs:
        raise FreshTargetError("authority subprocess session cannot be overridden")
    environment = _governed_child_environment(kwargs.pop("env", None))
    child_cwd = _governed_child_cwd(kwargs.pop("cwd", None))
    capture_output = kwargs.pop("capture_output", False)
    text_mode = kwargs.pop("text", kwargs.pop("universal_newlines", False))
    encoding = kwargs.pop("encoding", "utf-8")
    errors = kwargs.pop("errors", "strict")
    pass_fds = tuple(kwargs.pop("pass_fds", ()))
    input_value = kwargs.pop("input", None)
    stdout_limit = kwargs.pop("stdout_limit", MAX_MEDIA_STDOUT_BYTES)
    stderr_limit = kwargs.pop("stderr_limit", MAX_MEDIA_STDERR_BYTES)
    stdout_target = kwargs.pop("stdout", None)
    stderr_target = kwargs.pop("stderr", None)
    if capture_output:
        if stdout_target is not None or stderr_target is not None:
            raise FreshTargetError("capture_output cannot be combined with explicit media pipes")
        stdout_target = subprocess.PIPE
        stderr_target = subprocess.PIPE
    if kwargs:
        raise FreshTargetError("unsupported authority subprocess option")
    if stdout_target not in {subprocess.PIPE, subprocess.DEVNULL}:
        raise FreshTargetError("media stdout must be bounded PIPE or DEVNULL")
    if stderr_target not in {subprocess.PIPE, subprocess.DEVNULL}:
        raise FreshTargetError("media stderr must be bounded PIPE or DEVNULL")
    if (
        not isinstance(stdout_limit, int)
        or isinstance(stdout_limit, bool)
        or stdout_limit < 1
        or stdout_limit > MAX_MEDIA_STDOUT_BYTES
        or not isinstance(stderr_limit, int)
        or isinstance(stderr_limit, bool)
        or stderr_limit < 1
        or stderr_limit > MAX_MEDIA_STDERR_BYTES
    ):
        raise FreshTargetError("media command byte limits are outside the governed envelope")
    stdin_fd = -1
    stdin_path: Path | None = None
    try:
        if input_value is not None:
            if isinstance(input_value, str):
                if not text_mode:
                    raise FreshTargetError("text authority input requires text mode")
                input_bytes = input_value.encode(encoding, errors)
            elif isinstance(input_value, bytes):
                input_bytes = input_value
            else:
                raise FreshTargetError("authority subprocess input must be bytes or text")
            if len(input_bytes) > MAX_JSON_BYTES:
                raise FreshTargetError("authority subprocess input exceeded its hard byte cap")
            stdin_fd, raw_path = tempfile.mkstemp(
                prefix=".dsh-authority-stdin-",
                suffix=".input",
                dir=_minimal_subprocess_env()["TMPDIR"],
            )
            stdin_path = Path(raw_path)
            os.fchmod(stdin_fd, 0o600)
            stdin_path.unlink()
            stdin_path = None
            offset = 0
            while offset < len(input_bytes):
                _remaining_media_timeout(
                    command_deadline, 1, "authority subprocess input staging"
                )
                count = os.write(stdin_fd, input_bytes[offset:])
                if count <= 0:
                    raise FreshTargetError("authority subprocess input staging failed")
                offset += count
            os.lseek(stdin_fd, 0, os.SEEK_SET)
        process = _SuspendedSpawnProcess(
            command,
            stdout_pipe=stdout_target == subprocess.PIPE,
            stderr_pipe=stderr_target == subprocess.PIPE,
            stdin_fd=stdin_fd if stdin_fd >= 0 else None,
            pass_fds=pass_fds,
            deadline=command_deadline,
            cwd=child_cwd,
            environment=environment,
        )
    finally:
        if stdin_path is not None:
            try:
                stdin_path.unlink()
            except OSError:
                pass
        if stdin_fd >= 0:
            os.close(stdin_fd)

    buffers: dict[str, bytearray] = {"stdout": bytearray(), "stderr": bytearray()}
    limits = {"stdout": stdout_limit, "stderr": stderr_limit}
    selector = selectors.DefaultSelector()
    try:
        for name, stream in (("stdout", process.stdout), ("stderr", process.stderr)):
            if stream is None:
                continue
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ, name)
        while selector.get_map():
            remaining = command_deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError(
                    f"media command exceeded its {timeout}-second timeout"
                )
            events = selector.select(min(remaining, 0.1))
            if not events and process.poll() is not None:
                events = [(key, selectors.EVENT_READ) for key in selector.get_map().values()]
            for key, _ in events:
                name = key.data
                try:
                    chunk = os.read(
                        key.fileobj.fileno(),
                        min(64 * 1024, limits[name] - len(buffers[name]) + 1),
                    )
                except BlockingIOError:
                    continue
                if not chunk:
                    selector.unregister(key.fileobj)
                    key.fileobj.close()
                    continue
                buffers[name].extend(chunk)
                if len(buffers[name]) > limits[name]:
                    raise FreshTargetError(
                        f"media command {name} exceeded its hard byte limit"
                    )
        remaining = command_deadline - time.monotonic()
        if remaining <= 0:
            raise FreshTargetError(f"media command exceeded its {timeout}-second timeout")
        try:
            returncode = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired as exc:
            raise FreshTargetError(
                f"media command exceeded its {timeout}-second timeout"
            ) from exc
        process.assert_tool_stable(command_deadline, "after command exit")
    except BaseException:
        _kill_media_process_group(process)
        raise
    finally:
        for key in list(selector.get_map().values()):
            try:
                selector.unregister(key.fileobj)
            except (KeyError, ValueError):
                pass
            try:
                key.fileobj.close()
            except OSError:
                pass
        selector.close()
        process.close_tool()

    stdout_value: bytes | str | None = (
        bytes(buffers["stdout"]) if stdout_target == subprocess.PIPE else None
    )
    stderr_value: bytes | str | None = (
        bytes(buffers["stderr"]) if stderr_target == subprocess.PIPE else None
    )
    if text_mode:
        try:
            if isinstance(stdout_value, bytes):
                stdout_value = stdout_value.decode(encoding, errors)
            if isinstance(stderr_value, bytes):
                stderr_value = stderr_value.decode(encoding, errors)
        except UnicodeDecodeError as exc:
            raise FreshTargetError("media command returned non-text output") from exc
    completed = subprocess.CompletedProcess(command, returncode, stdout_value, stderr_value)
    completed.authority_attested_path = process.authority_attested_path
    completed.authority_attested_sha256 = process.authority_attested_sha256
    return completed


def _record_broker_command(classification: str, command: list[str], executable_sha256: str) -> None:
    if SAFE_ID.fullmatch(classification) is None or HEX64.fullmatch(executable_sha256) is None:
        raise FreshTargetError("nested authority broker audit identity is invalid")
    _write_broker_audit_record(
        {
            "classification": classification,
            "executable_sha256": executable_sha256,
            "argv_sha256": hashlib.sha256(
                json.dumps(command, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            ).hexdigest(),
        }
    )


def _write_broker_audit_record(record: dict[str, str]) -> None:
    global _ACTIVE_BROKER_AUDIT_SEQUENCE
    _exact_keys(
        record,
        {"classification", "executable_sha256", "argv_sha256"},
        "nested authority broker audit record",
    )
    if (
        SAFE_ID.fullmatch(record["classification"]) is None
        or HEX64.fullmatch(record["executable_sha256"]) is None
        or HEX64.fullmatch(record["argv_sha256"]) is None
    ):
        raise FreshTargetError("nested authority broker audit record is invalid")
    audit_fd = _ACTIVE_BROKER_AUDIT_FD
    if not isinstance(audit_fd, int) or audit_fd < 0:
        raise FreshTargetError("nested authority broker audit channel is unavailable")
    _ACTIVE_BROKER_AUDIT_SEQUENCE += 1
    payload = json.dumps(
        {**record, "sequence": _ACTIVE_BROKER_AUDIT_SEQUENCE},
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8") + b"\n"
    if len(payload) > 4096 or os.write(audit_fd, payload) != len(payload):
        raise FreshTargetError("nested authority broker audit write failed")


def _forward_broker_audit(result: subprocess.CompletedProcess[Any]) -> None:
    records = getattr(result, "authority_audit", None)
    if not isinstance(records, list) or len(records) > 512:
        raise FreshTargetError("nested authority child broker audit is unavailable")
    for record in records:
        if not isinstance(record, dict):
            raise FreshTargetError("nested authority child broker audit is invalid")
        _exact_keys(
            record,
            {"sequence", "classification", "executable_sha256", "argv_sha256"},
            "nested authority child broker audit record",
        )
        _write_broker_audit_record(
            {
                "classification": str(record["classification"]),
                "executable_sha256": str(record["executable_sha256"]),
                "argv_sha256": str(record["argv_sha256"]),
            }
        )


def _read_bounded_fork_streams(
    lease: dict[str, Any],
    descriptors: dict[str, int],
    deadline: float,
    label: str,
    limits: dict[str, int],
) -> tuple[int, dict[str, bytes]]:
    buffers = {name: bytearray() for name in descriptors}
    returncode: int | None = None
    selector = selectors.DefaultSelector()
    try:
        for name, descriptor in descriptors.items():
            os.set_blocking(descriptor, False)
            selector.register(descriptor, selectors.EVENT_READ, name)
        while selector.get_map() or returncode is None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise FreshTargetError(f"{label} exceeded its bounded fork deadline")
            if selector.get_map():
                for key, _ in selector.select(min(remaining, 0.05)):
                    name = key.data
                    try:
                        chunk = os.read(
                            key.fd,
                            min(64 * 1024, limits[name] - len(buffers[name]) + 1),
                        )
                    except BlockingIOError:
                        continue
                    if not chunk:
                        selector.unregister(key.fd)
                        os.close(key.fd)
                        continue
                    buffers[name].extend(chunk)
                    if len(buffers[name]) > limits[name]:
                        raise FreshTargetError(f"{label} {name} exceeded its hard byte limit")
            if returncode is None:
                returncode = _guardian_lease_status(lease, deadline, terminate=False)
            if not selector.get_map() and returncode is None:
                time.sleep(min(0.005, max(0.0, remaining)))
        if returncode is None:
            raise FreshTargetError(f"{label} fork did not return a terminal receipt")
        return returncode, {name: bytes(value) for name, value in buffers.items()}
    except BaseException:
        if returncode is None:
            try:
                _guardian_lease_status(
                    lease, max(deadline, time.monotonic() + 5), terminate=True
                )
            except FreshTargetError:
                pass
        raise
    finally:
        for key in list(selector.get_map().values()):
            try:
                selector.unregister(key.fd)
            except (KeyError, ValueError):
                pass
            try:
                os.close(key.fd)
            except OSError:
                pass
        selector.close()


def _held_bytes_fd(raw: bytes, label: str, deadline: float) -> tuple[int, dict[str, Any]]:
    if not raw or len(raw) > MAX_JSON_BYTES:
        raise FreshTargetError(f"{label} held bytes are outside their envelope")
    fd, path_value = tempfile.mkstemp(
        prefix=".dsh-held-authority-",
        suffix=".source",
        dir=_minimal_subprocess_env()["TMPDIR"],
    )
    path = Path(path_value)
    try:
        os.fchmod(fd, 0o600)
        path.unlink()
        offset = 0
        while offset < len(raw):
            _remaining_media_timeout(deadline, 1, f"{label} held-byte staging")
            written = os.pwrite(fd, raw[offset:], offset)
            if written <= 0:
                raise FreshTargetError(f"{label} held-byte staging failed")
            offset += written
        os.ftruncate(fd, len(raw))
        _remaining_media_timeout(deadline, 1, f"{label} held-byte fsync")
        os.fsync(fd)
        return fd, {"size": len(raw), "sha256": _sha256_bytes(raw)}
    except BaseException:
        try:
            path.unlink()
        except OSError:
            pass
        os.close(fd)
        raise


def _parse_broker_audit(raw: bytes, label: str) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    if not raw:
        return records
    if not raw.endswith(b"\n"):
        raise FreshTargetError(f"{label} broker audit is truncated")
    for index, line in enumerate(raw.splitlines()):
        try:
            text = line.decode("utf-8", "strict")
        except UnicodeDecodeError as exc:
            raise FreshTargetError(f"{label} broker audit is not UTF-8") from exc
        value = _strict_decoder_json(
            text,
            f"{label} broker audit[{index}]",
            {"sequence", "classification", "executable_sha256", "argv_sha256"},
        )
        if (
            type(value.get("sequence")) is not int
            or value.get("sequence") != index + 1
            or SAFE_ID.fullmatch(str(value.get("classification", ""))) is None
            or HEX64.fullmatch(str(value.get("executable_sha256", ""))) is None
            or HEX64.fullmatch(str(value.get("argv_sha256", ""))) is None
        ):
            raise FreshTargetError(f"{label} broker audit identity is invalid")
        records.append(
            {
                "sequence": value["sequence"],
                "classification": str(value["classification"]),
                "executable_sha256": str(value["executable_sha256"]),
                "argv_sha256": str(value["argv_sha256"]),
            }
        )
        if len(records) > 512:
            raise FreshTargetError(f"{label} broker audit command count exceeded its cap")
    return records


def _validate_broker_audit_result(
    result: subprocess.CompletedProcess[Any],
    label: str,
    *,
    content: bool,
    visual_validator_expected: bool | None = None,
) -> None:
    records = getattr(result, "authority_audit", None)
    if not isinstance(records, list) or len(records) > 512:
        raise FreshTargetError(f"{label} broker audit is unavailable")
    if not content:
        if records:
            raise FreshTargetError(f"{label} unexpectedly requested a child authority")
        return
    if type(visual_validator_expected) is not bool:
        raise FreshTargetError(f"{label} visual authority expectation is invalid")
    expected_sha = {
        "direct-ffmpeg": FFMPEG_SHA256,
        "direct-ffprobe": FFPROBE_SHA256,
        "python-source-master": SOURCE_MASTER_VALIDATOR_SHA256,
        "python-visual-validator": VISUAL_VALIDATOR_SHA256,
        "sandbox-ffmpeg": FFMPEG_SHA256,
        "sandbox-ffprobe": FFPROBE_SHA256,
        "sandbox-python": PYTHON_RUNTIME_SHA256,
        "sandbox-swiftc": SWIFTC_SHA256,
    }
    counts: dict[str, int] = {}
    sandbox_inner = {
        "sandbox-ffmpeg",
        "sandbox-ffprobe",
        "sandbox-python",
        "sandbox-swiftc",
        "sandbox-private-vision",
    }
    pending_sandbox_wrapper_sha: str | None = None
    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise FreshTargetError(f"{label} broker audit[{index}] is invalid")
        _exact_keys(
            record,
            {"sequence", "classification", "executable_sha256", "argv_sha256"},
            f"{label} broker audit[{index}]",
        )
        classification = record.get("classification")
        executable_sha = record.get("executable_sha256")
        argv_sha = record.get("argv_sha256")
        if (
            type(record.get("sequence")) is not int
            or record.get("sequence") != index + 1
            or not isinstance(classification, str)
            or not isinstance(executable_sha, str)
        ):
            raise FreshTargetError(f"{label} broker audit[{index}] identity is invalid")
        if HEX64.fullmatch(str(argv_sha)) is None:
            raise FreshTargetError(f"{label} broker audit[{index}] argv digest is invalid")
        if classification == "sandbox-wrapper":
            if HEX64.fullmatch(executable_sha) is None:
                raise FreshTargetError(f"{label} sandbox wrapper authority digest is invalid")
        elif classification == "sandbox-private-vision":
            if HEX64.fullmatch(executable_sha) is None:
                raise FreshTargetError(f"{label} Vision authority digest is invalid")
        elif expected_sha.get(classification) != executable_sha:
            raise FreshTargetError(f"{label} broker authority digest drift")
        if classification == "sandbox-wrapper":
            if pending_sandbox_wrapper_sha is not None:
                raise FreshTargetError(f"{label} broker sandbox audit pairing drift")
            pending_sandbox_wrapper_sha = executable_sha
        elif classification in sandbox_inner:
            if pending_sandbox_wrapper_sha is None:
                raise FreshTargetError(f"{label} broker sandbox authority lacks its wrapper")
            expected_wrapper_sha = (
                SANDBOXED_PYTHON_BOOTSTRAP_SHA256
                if classification == "sandbox-python"
                else SANDBOX_EXEC_SHA256
            )
            if pending_sandbox_wrapper_sha != expected_wrapper_sha:
                raise FreshTargetError(f"{label} broker sandbox wrapper authority drift")
            pending_sandbox_wrapper_sha = None
        elif pending_sandbox_wrapper_sha is not None:
            raise FreshTargetError(f"{label} broker sandbox wrapper lacks its authority")
        counts[classification] = counts.get(classification, 0) + 1
    if pending_sandbox_wrapper_sha is not None:
        raise FreshTargetError(f"{label} broker sandbox audit is truncated")
    required_exact = {
        "direct-ffprobe": 2,
        "direct-ffmpeg": 2,
        "python-source-master": 1,
        "python-visual-validator": int(visual_validator_expected),
    }
    if any(counts.get(name, 0) != count for name, count in required_exact.items()):
        raise FreshTargetError(f"{label} broker top-level authority coverage is incomplete")
    if any(counts.get(name, 0) < 1 for name in sandbox_inner):
        raise FreshTargetError(f"{label} broker replay authority coverage is incomplete")
    if counts.get("sandbox-wrapper") != sum(
        counts.get(name, 0) for name in sandbox_inner
    ):
        raise FreshTargetError(f"{label} broker sandbox command count drift")


def _exec_held_python_modules(
    script_path: Path,
    source: bytes,
    argv: list[str],
    preloads: list[tuple[str, Path, bytes]],
    broker_deadline: float | None,
) -> int:
    global _ACTIVE_BROKER_AUDIT_FD
    original_run = subprocess.run
    original_spec_from_file_location = importlib.util.spec_from_file_location
    try:
        minimal_environment = _minimal_subprocess_env()
        os.environ.clear()
        os.environ.update(minimal_environment)
        sys.dont_write_bytecode = True
        sys.argv = [str(script_path), *argv]
        forbidden_paths = {os.getcwd(), str(script_path.parent), "", "."}
        safe_paths = [
            item
            for item in sys.path
            if item not in forbidden_paths and "Library/Python" not in item
        ]
        sys.path[:] = safe_paths
        held_imports = {
            (module_name, str(module_path.absolute())): (module_path, module_source)
            for module_name, module_path, module_source in preloads
        }

        class HeldSourceLoader:
            def __init__(self, module_path: Path, module_source: bytes):
                self.module_path = module_path
                self.module_source = module_source

            def create_module(self, _spec: Any) -> None:
                return None

            def exec_module(self, module: types.ModuleType) -> None:
                module.__file__ = str(self.module_path)
                module.__cached__ = None
                exec(
                    compile(self.module_source, str(self.module_path), "exec"),
                    module.__dict__,
                    module.__dict__,
                )

        def held_spec_from_file_location(
            name: str, location: Any, *args: Any, **kwargs: Any
        ) -> Any:
            try:
                key = (name, str(Path(location).absolute()))
            except (TypeError, ValueError):
                key = ("", "")
            held = held_imports.get(key)
            if held is None:
                return original_spec_from_file_location(name, location, *args, **kwargs)
            if args or kwargs:
                raise FreshTargetError("held authority module import options drift")
            return importlib.util.spec_from_loader(
                name,
                HeldSourceLoader(held[0], held[1]),
                origin=str(held[0]),
            )

        importlib.util.spec_from_file_location = held_spec_from_file_location
        for module_name, module_path, module_source in preloads:
            module = types.ModuleType(module_name)
            module.__file__ = str(module_path)
            module.__package__ = ""
            module.__cached__ = None
            sys.modules[module_name] = module
            exec(
                compile(module_source, str(module_path), "exec"),
                module.__dict__,
                module.__dict__,
            )
        if broker_deadline is not None:
            subprocess.run = lambda command, *args, **kwargs: _nested_subprocess_broker(
                command,
                *args,
                deadline=broker_deadline,
                **kwargs,
            )
        scope: dict[str, Any] = {
            "__name__": "__main__",
            "__file__": str(script_path),
            "__package__": None,
            "__cached__": None,
        }
        exec(compile(source, str(script_path), "exec"), scope, scope)
        return 0
    except SystemExit as exc:
        if exc.code is None:
            return 0
        if isinstance(exc.code, int) and not isinstance(exc.code, bool):
            return exc.code
        os.write(2, (str(exc.code)[:2048] + "\n").encode("utf-8", "replace"))
        return 1
    except BaseException as exc:
        detail = f"{type(exc).__name__}: {str(exc)[:2048]}\n"
        os.write(2, detail.encode("utf-8", "replace"))
        return 111
    finally:
        if broker_deadline is not None:
            contract = sys.modules.get("source_qc_evidence_contract")
            collector = sys.modules.get("collect_source_qc_evidence")
            if contract is not None and collector is not None:
                if time.monotonic() >= broker_deadline:
                    raise FreshTargetError("source authority post-check deadline exhausted")
                contract_path = Path(str(contract.__file__)).absolute()
                site_lock = (
                    contract_path.parent.parent
                    / "references"
                    / contract.PYTHON_SITE_LOCK_FILENAME
                )
                proof = contract.verify_python_site_tree(site_lock)
                if (
                    proof.get("tree_sha256") != contract.PYTHON_SITE_TREE_SHA256
                    or proof.get("file_count") != contract.PYTHON_SITE_FILE_COUNT
                    or proof.get("total_size_bytes") != contract.PYTHON_SITE_TOTAL_SIZE_BYTES
                ):
                    raise FreshTargetError("source authority Python site post-check drift")
                collector.verify_file(
                    contract.WHISPER_CLI,
                    contract.WHISPER_CLI_SHA256,
                    "Whisper CLI post-check",
                )
                if contract.sha256_python_tree(contract.WHISPER_PACKAGE) != contract.WHISPER_PACKAGE_TREE_SHA256:
                    raise FreshTargetError("source authority Whisper package post-check drift")
                for model in contract.WHISPER_MODELS:
                    collector.verify_file(
                        Path(model["path"]),
                        str(model["sha256"]),
                        str(model["engine_id"]) + " post-check",
                        int(model["size_bytes"]),
                    )
        subprocess.run = original_run
        importlib.util.spec_from_file_location = original_spec_from_file_location


def _bounded_fork_python_source(
    script_path: Path,
    source: bytes,
    argv: list[str],
    label: str,
    *,
    deadline: float,
    timeout: float,
    preloads: list[tuple[str, Path, bytes]] | None = None,
    install_broker: bool = False,
) -> subprocess.CompletedProcess[str]:
    if len(source) < 1 or len(source) > MAX_JSON_BYTES:
        raise FreshTargetError(f"{label} held source is outside its byte envelope")
    command_deadline = min(deadline, time.monotonic() + timeout)
    _remaining_media_timeout(command_deadline, 1, label)
    if _ACTIVE_TOOL_GUARDIAN is None:
        with _tool_guardian_scope(command_deadline):
            return _bounded_fork_python_source(
                script_path,
                source,
                argv,
                label,
                deadline=command_deadline,
                timeout=timeout,
                preloads=preloads,
                install_broker=install_broker,
            )
    held_fds: list[int] = []
    try:
        source_fd, source_meta = _held_bytes_fd(source, f"{label} source", command_deadline)
        held_fds.append(source_fd)
        preload_meta: list[dict[str, Any]] = []
        for name, path, raw in list(preloads or []):
            held_fd, meta = _held_bytes_fd(raw, f"{label} preload {name}", command_deadline)
            held_fds.append(held_fd)
            preload_meta.append({
                "name": name,
                "path": str(path),
                "size": meta["size"],
                "sha256": meta["sha256"],
            })
        response, response_fds = _guardian_rpc(
            "fork",
            {
                "kind": "python",
                "script_path": str(script_path),
                "argv": argv,
                "source": source_meta,
                "preloads": preload_meta,
                "install_broker": install_broker,
                "deadline": command_deadline,
            },
            fds=tuple(held_fds),
            deadline=command_deadline,
        )
    finally:
        for fd in held_fds:
            try:
                os.close(fd)
            except OSError:
                pass
    if response.get("streams") != ["stdout", "stderr", "audit"] or len(response_fds) != 3:
        for fd in response_fds:
            os.close(fd)
        raise FreshTargetError(f"{label} authority fork response drift")
    lease = {"lease_id": response.get("lease_id"), "identity": response.get("identity")}
    returncode, streams = _read_bounded_fork_streams(
        lease,
        {"stdout": response_fds[0], "stderr": response_fds[1], "audit": response_fds[2]},
        command_deadline,
        label,
        {
            "stdout": MAX_MEDIA_STDOUT_BYTES,
            "stderr": MAX_MEDIA_STDERR_BYTES,
            "audit": 256 * 1024,
        },
    )
    try:
        stdout_text = streams["stdout"].decode("utf-8", "strict")
        stderr_text = streams["stderr"].decode("utf-8", "strict")
    except UnicodeDecodeError as exc:
        raise FreshTargetError(f"{label} returned non-UTF-8 output") from exc
    result = subprocess.CompletedProcess(
        [str(script_path), *argv], returncode, stdout_text, stderr_text
    )
    setattr(result, "authority_audit", _parse_broker_audit(streams["audit"], label))
    return result


def _nested_script_source(
    path: Path, expected_sha256: str, label: str
) -> tuple[Path, bytes]:
    return _pinned_regular_bytes(path, expected_sha256, label)


def _nested_generation_script(name: str) -> Path:
    return Path(__file__).resolve().parents[2] / "video-ip-ai-generation" / "scripts" / name


def _run_nested_known_python(
    command: list[str],
    *,
    timeout: float,
    deadline: float,
) -> subprocess.CompletedProcess[str]:
    if len(command) < 6 or command[1:4] != ["-I", "-S", "-B"]:
        raise FreshTargetError("nested Python command flags are not the isolated allowlist")
    script_path = Path(command[4])
    source_master = _nested_generation_script("validate_source_master.py")
    visual = (
        Path(__file__).resolve().parents[2]
        / "new-media-visual-intelligence"
        / "scripts"
        / "validate_visual_evidence.py"
    )
    if script_path == source_master:
        script_path, source = _nested_script_source(
            source_master, SOURCE_MASTER_VALIDATOR_SHA256, "source-master validator"
        )
        contract_path, contract_source = _nested_script_source(
            _nested_generation_script("source_qc_evidence_contract.py"),
            SOURCE_EVIDENCE_CONTRACT_SHA256,
            "source evidence contract",
        )
        collector_path, collector_source = _nested_script_source(
            _nested_generation_script("collect_source_qc_evidence.py"),
            SOURCE_EVIDENCE_COLLECTOR_SHA256,
            "source evidence collector",
        )
        bundle_path, bundle_source = _nested_script_source(
            _nested_generation_script("validate_source_evidence_bundle.py"),
            SOURCE_EVIDENCE_VALIDATOR_SHA256,
            "source evidence validator",
        )
        _record_broker_command(
            "python-source-master",
            command,
            SOURCE_MASTER_VALIDATOR_SHA256,
        )
        return _bounded_fork_python_source(
            script_path,
            source,
            command[5:],
            "source-master deterministic replay",
            deadline=deadline,
            timeout=timeout,
            preloads=[
                ("source_qc_evidence_contract", contract_path, contract_source),
                ("collect_source_qc_evidence", collector_path, collector_source),
                ("validate_source_evidence_bundle", bundle_path, bundle_source),
            ],
            install_broker=True,
        )
    if script_path == visual:
        script_path, source = _nested_script_source(
            visual, VISUAL_VALIDATOR_SHA256, "visual evidence validator"
        )
        _record_broker_command(
            "python-visual-validator", command, VISUAL_VALIDATOR_SHA256
        )
        return _bounded_fork_python_source(
            script_path,
            source,
            command[5:],
            "visual evidence validator",
            deadline=deadline,
            timeout=timeout,
            install_broker=True,
        )
    raise FreshTargetError("nested Python script is outside the exact authority allowlist")


def _normalize_nested_media_command(command: list[str]) -> list[str]:
    if command[0] not in {str(FFMPEG_PATH), str(FFPROBE_PATH)}:
        raise FreshTargetError("nested media executable is not allowlisted")
    if len(command) > 128:
        raise FreshTargetError("nested media command argument count exceeded its cap")
    forbidden = ("http:", "https:", "tcp:", "udp:", "rtmp:", "hls:", "concat:")
    if any(
        not isinstance(argument, str)
        or "\0" in argument
        or len(argument.encode("utf-8")) > 16 * 1024
        or argument.lower().startswith(forbidden)
        for argument in command
    ):
        raise FreshTargetError("nested media command contains a forbidden argument")
    if "-protocol_whitelist" in command or "-protocol_blacklist" in command:
        raise FreshTargetError("nested media command cannot override protocol governance")
    normalized = [command[0]]
    if command[0] == str(FFMPEG_PATH) and "-nostdin" not in command[1:]:
        normalized.append("-nostdin")
    normalized.extend(["-protocol_whitelist", "file,pipe"])
    normalized.extend(command[1:])
    return normalized


def _normalize_nested_swift_command(
    command: list[str], deadline: float
) -> tuple[list[str], dict[str, Any] | None]:
    if command == [str(SWIFTC_PATH), "--version"]:
        return [str(REAL_SWIFTC_PATH), "--version"], None
    if (
        len(command) != 6
        or command[0] != str(SWIFTC_PATH)
        or command[1] != "-module-cache-path"
        or command[3] != str(VISION_HELPER_PATH)
        or command[4] != "-o"
    ):
        raise FreshTargetError("nested Swift command is not the exact Vision compile contract")
    cache = Path(command[2])
    output = Path(command[5])
    replay_dir = output.parent
    replay_root = replay_dir.parent
    try:
        private_root = NESTED_REPLAY_TEMP_PARENT.resolve(strict=True)
        resolved_root = replay_root.resolve(strict=True)
        root_relative = resolved_root.relative_to(private_root)
        root_info = replay_root.lstat()
        replay_info = replay_dir.lstat()
        cache_info = cache.lstat()
        helper_resolved = VISION_HELPER_PATH.resolve(strict=True)
        helper_info = VISION_HELPER_PATH.lstat()
    except (OSError, ValueError) as exc:
        raise FreshTargetError("nested Swift Vision compile paths are unavailable") from exc
    if (
        len(root_relative.parts) != 1
        or not root_relative.name.startswith("baishang-source-qc-replay-")
        or not replay_root.is_absolute()
        or replay_root.absolute() != resolved_root
        or replay_dir.name != "replay"
        or cache != replay_dir / "swift-module-cache"
        or output != replay_dir / "apple-vision-ocr"
        or output.exists()
        or not output.is_absolute()
        or output.absolute() != output
        or helper_resolved != VISION_HELPER_PATH
        or stat.S_ISLNK(helper_info.st_mode)
    ):
        raise FreshTargetError("nested Swift Vision compile path binding drift")
    for info, label in (
        (root_info, "replay root"),
        (replay_info, "replay directory"),
        (cache_info, "module cache"),
    ):
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o700
        ):
            raise FreshTargetError(f"nested Swift {label} is not owned private state")
    helper_fd, helper_snapshot = _open_pinned_regular_fd(
        VISION_HELPER_PATH,
        VISION_HELPER_SHA256,
        "Apple Vision helper",
        deadline,
    )
    try:
        held_source = _create_nested_swift_held_source(
            replay_dir,
            helper_fd,
            helper_snapshot,
            deadline,
        )
        compile_tail = [*command[1:]]
        compile_tail[2] = str(held_source["path"])
        normalized = [
            str(REAL_SWIFTC_PATH),
            "-sdk",
            str(SWIFT_SDK_LINK_PATH),
            "-resource-dir",
            str(SWIFT_RESOURCE_DIR),
            "-target",
            SWIFT_TARGET,
            *compile_tail,
        ]
        return normalized, {
            "workspace_fd": helper_fd,
            "workspace_snapshot": helper_snapshot,
            "held_source": held_source,
        }
    except BaseException:
        os.close(helper_fd)
        raise


def _create_nested_swift_held_source(
    replay_dir: Path,
    helper_fd: int,
    helper_snapshot: dict[str, Any],
    deadline: float,
) -> dict[str, Any]:
    source_directory = replay_dir / NESTED_VISION_HELD_SOURCE_DIRECTORY
    source_path = source_directory / f"apple-vision-ocr-{VISION_HELPER_SHA256}.swift"
    source_fd = -1
    directory_created = False
    try:
        source_directory.mkdir(mode=0o700)
        directory_created = True
        directory_info = source_directory.lstat()
        replay_info = replay_dir.lstat()
        if (
            source_directory.is_symlink()
            or not stat.S_ISDIR(directory_info.st_mode)
            or directory_info.st_uid != os.getuid()
            or stat.S_IMODE(directory_info.st_mode) != 0o700
            or replay_dir.is_symlink()
            or not stat.S_ISDIR(replay_info.st_mode)
            or replay_info.st_uid != os.getuid()
            or stat.S_IMODE(replay_info.st_mode) != 0o700
            or source_directory.parent != replay_dir
            or source_directory.absolute() != source_directory
        ):
            raise FreshTargetError("nested Swift held-source directory identity drift")
        source_fd = os.open(
            source_path,
            os.O_RDWR
            | os.O_CREAT
            | os.O_EXCL
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_CLOEXEC", 0),
            0o600,
        )
        created = os.fstat(source_fd)
        pathname = source_path.lstat()
        if (
            stat.S_ISLNK(pathname.st_mode)
            or not stat.S_ISREG(created.st_mode)
            or (pathname.st_dev, pathname.st_ino) != (created.st_dev, created.st_ino)
            or created.st_uid != os.getuid()
            or created.st_nlink != 1
            or stat.S_IMODE(created.st_mode) != 0o600
        ):
            raise FreshTargetError("nested Swift held-source creation identity drift")
        source_hash, target_hash = _bounded_media_copy_fd(
            helper_fd,
            source_fd,
            helper_snapshot["size"],
            "Apple Vision held source",
            deadline,
        )
        if source_hash != VISION_HELPER_SHA256 or target_hash != VISION_HELPER_SHA256:
            raise FreshTargetError("nested Swift held-source copy digest drift")
        os.fchmod(source_fd, 0o400)
        os.fsync(source_fd)
        os.chflags(source_path, stat.UF_IMMUTABLE, follow_symlinks=False)
        os.chmod(source_directory, 0o500, follow_symlinks=False)
        os.chflags(source_directory, stat.UF_IMMUTABLE, follow_symlinks=False)
        final_source = os.fstat(source_fd)
        final_path = source_path.lstat()
        final_directory = source_directory.lstat()
        if (
            (final_path.st_dev, final_path.st_ino)
            != (final_source.st_dev, final_source.st_ino)
            or not stat.S_ISREG(final_source.st_mode)
            or final_source.st_uid != os.getuid()
            or final_source.st_nlink != 1
            or stat.S_IMODE(final_source.st_mode) != 0o400
            or not (final_source.st_flags & stat.UF_IMMUTABLE)
            or not stat.S_ISDIR(final_directory.st_mode)
            or final_directory.st_uid != os.getuid()
            or stat.S_IMODE(final_directory.st_mode) != 0o500
            or not (final_directory.st_flags & stat.UF_IMMUTABLE)
        ):
            raise FreshTargetError("nested Swift held-source final identity drift")
        return {
            "fd": source_fd,
            "path": source_path,
            "sha256": target_hash,
            "source": {
                "dev": final_source.st_dev,
                "ino": final_source.st_ino,
                "size": final_source.st_size,
                "mode": final_source.st_mode,
                "mtime_ns": final_source.st_mtime_ns,
                "ctime_ns": final_source.st_ctime_ns,
                "flags": final_source.st_flags,
                "nlink": final_source.st_nlink,
            },
            "directory": {
                "path": source_directory,
                "dev": final_directory.st_dev,
                "ino": final_directory.st_ino,
                "mode": final_directory.st_mode,
                "mtime_ns": final_directory.st_mtime_ns,
                "ctime_ns": final_directory.st_ctime_ns,
                "flags": final_directory.st_flags,
            },
            "replay_directory": {
                "path": replay_dir,
                "dev": replay_info.st_dev,
                "ino": replay_info.st_ino,
                "mode": replay_info.st_mode,
                "uid": replay_info.st_uid,
            },
        }
    except BaseException:
        if source_fd >= 0:
            try:
                os.close(source_fd)
            except OSError:
                pass
        if directory_created:
            _cleanup_nested_swift_held_source_paths(
                source_path,
                source_directory,
                None,
                None,
            )
        raise


def _assert_nested_swift_held_source_stable(
    held_source: dict[str, Any], deadline: float
) -> None:
    fd = held_source.get("fd")
    path = held_source.get("path")
    source = held_source.get("source")
    directory = held_source.get("directory")
    replay = held_source.get("replay_directory")
    if (
        not isinstance(fd, int)
        or fd < 0
        or not isinstance(path, Path)
        or not isinstance(source, dict)
        or not isinstance(directory, dict)
        or not isinstance(directory.get("path"), Path)
        or not isinstance(replay, dict)
        or not isinstance(replay.get("path"), Path)
    ):
        raise FreshTargetError("nested Swift held-source snapshot is invalid")
    try:
        opened = os.fstat(fd)
        pathname = path.lstat()
        directory_info = directory["path"].lstat()
        replay_info = replay["path"].lstat()
    except OSError as exc:
        raise FreshTargetError("nested Swift held source disappeared") from exc
    source_actual = {
        "dev": opened.st_dev,
        "ino": opened.st_ino,
        "size": opened.st_size,
        "mode": opened.st_mode,
        "mtime_ns": opened.st_mtime_ns,
        "ctime_ns": opened.st_ctime_ns,
        "flags": opened.st_flags,
        "nlink": opened.st_nlink,
    }
    directory_actual = {
        "dev": directory_info.st_dev,
        "ino": directory_info.st_ino,
        "mode": directory_info.st_mode,
        "mtime_ns": directory_info.st_mtime_ns,
        "ctime_ns": directory_info.st_ctime_ns,
        "flags": directory_info.st_flags,
    }
    replay_actual = {
        "dev": replay_info.st_dev,
        "ino": replay_info.st_ino,
        "mode": replay_info.st_mode,
        "uid": replay_info.st_uid,
    }
    if (
        (pathname.st_dev, pathname.st_ino) != (opened.st_dev, opened.st_ino)
        or source_actual != source
        or directory_actual != {key: value for key, value in directory.items() if key != "path"}
        or replay_actual != {key: value for key, value in replay.items() if key != "path"}
        or stat.S_IMODE(opened.st_mode) != 0o400
        or opened.st_nlink != 1
        or not (opened.st_flags & stat.UF_IMMUTABLE)
        or stat.S_IMODE(directory_info.st_mode) != 0o500
        or not (directory_info.st_flags & stat.UF_IMMUTABLE)
        or stat.S_IMODE(replay_info.st_mode) != 0o700
        or replay_info.st_uid != os.getuid()
        or _bounded_media_hash_fd(
            fd, opened.st_size, "Apple Vision held source", deadline
        )
        != held_source.get("sha256")
        or held_source.get("sha256") != VISION_HELPER_SHA256
    ):
        raise FreshTargetError("nested Swift held source changed during compilation")


def _cleanup_nested_swift_held_source_paths(
    source_path: Path,
    source_directory: Path,
    source_identity: tuple[int, int] | None,
    directory_identity: tuple[int, int] | None,
) -> list[str]:
    errors: list[str] = []
    safe_source = False
    safe_directory = False
    try:
        source_info = source_path.lstat()
        safe_source = (
            not stat.S_ISLNK(source_info.st_mode)
            and stat.S_ISREG(source_info.st_mode)
            and (
                source_identity is None
                or (source_info.st_dev, source_info.st_ino) == source_identity
            )
        )
    except FileNotFoundError:
        safe_source = False
    except OSError as exc:
        errors.append(f"lstat-source:{exc.errno}")
    try:
        directory_info = source_directory.lstat()
        safe_directory = (
            not stat.S_ISLNK(directory_info.st_mode)
            and stat.S_ISDIR(directory_info.st_mode)
            and (
                directory_identity is None
                or (directory_info.st_dev, directory_info.st_ino) == directory_identity
            )
        )
    except FileNotFoundError:
        safe_directory = False
    except OSError as exc:
        errors.append(f"lstat-directory:{exc.errno}")
    if safe_directory:
        try:
            os.chflags(source_directory, 0, follow_symlinks=False)
            os.chmod(source_directory, 0o700, follow_symlinks=False)
        except OSError as exc:
            errors.append(f"unlock-directory:{exc.errno}")
    if safe_source:
        try:
            os.chflags(source_path, 0, follow_symlinks=False)
            source_path.unlink()
        except OSError as exc:
            errors.append(f"unlink-source:{exc.errno}")
    if safe_directory:
        try:
            source_directory.rmdir()
        except OSError as exc:
            errors.append(f"rmdir-directory:{exc.errno}")
    try:
        source_path.lstat()
    except FileNotFoundError:
        pass
    except OSError as exc:
        errors.append(f"post-source:{exc.errno}")
    else:
        errors.append("post-source:present")
    try:
        source_directory.lstat()
    except FileNotFoundError:
        pass
    except OSError as exc:
        errors.append(f"post-directory:{exc.errno}")
    else:
        errors.append("post-directory:present")
    return errors


def _finalize_nested_swift_source(
    state: dict[str, Any], deadline: float
) -> None:
    failures: list[BaseException] = []
    held_source = state.get("held_source")
    workspace_fd = state.get("workspace_fd")
    workspace_snapshot = state.get("workspace_snapshot")
    try:
        if not isinstance(workspace_fd, int) or not isinstance(workspace_snapshot, dict):
            raise FreshTargetError("nested Swift workspace-source snapshot is invalid")
        _assert_pinned_regular_fd_stable(
            VISION_HELPER_PATH,
            workspace_fd,
            workspace_snapshot,
            "Apple Vision helper",
            deadline,
        )
    except BaseException as exc:
        failures.append(exc)
    try:
        if not isinstance(held_source, dict):
            raise FreshTargetError("nested Swift held-source state is invalid")
        _assert_nested_swift_held_source_stable(held_source, deadline)
    except BaseException as exc:
        failures.append(exc)
    if isinstance(held_source, dict):
        source = held_source.get("source")
        directory = held_source.get("directory")
        source_path = held_source.get("path")
        directory_path = directory.get("path") if isinstance(directory, dict) else None
        if (
            isinstance(source, dict)
            and isinstance(directory, dict)
            and isinstance(source_path, Path)
            and isinstance(directory_path, Path)
        ):
            cleanup_errors = _cleanup_nested_swift_held_source_paths(
                source_path,
                directory_path,
                (source.get("dev"), source.get("ino")),
                (directory.get("dev"), directory.get("ino")),
            )
            if cleanup_errors:
                failures.append(FreshTargetError(
                    "nested Swift held-source cleanup failed: "
                    + ",".join(cleanup_errors)
                ))
        else:
            failures.append(FreshTargetError(
                "nested Swift held-source cleanup identity is invalid"
            ))
        source_fd = held_source.get("fd")
        if isinstance(source_fd, int) and source_fd >= 0:
            try:
                os.close(source_fd)
            except OSError as exc:
                failures.append(FreshTargetError(
                    f"nested Swift held-source descriptor close failed: {exc.errno}"
                ))
            held_source["fd"] = -1
    if isinstance(workspace_fd, int) and workspace_fd >= 0:
        try:
            os.close(workspace_fd)
        except OSError as exc:
            failures.append(FreshTargetError(
                f"nested Swift workspace-source descriptor close failed: {exc.errno}"
            ))
        state["workspace_fd"] = -1
    if failures:
        detail = "; ".join(
            f"{type(item).__name__}: {str(item)[:240]}" for item in failures[:8]
        )
        raise FreshTargetError(detail) from failures[0]


def _open_nested_private_executable(
    path: Path, private_root: Path, deadline: float
) -> tuple[int, dict[str, Any]]:
    try:
        canonical = path.resolve(strict=True)
        before = path.lstat()
    except OSError as exc:
        raise FreshTargetError("nested private executable is unavailable") from exc
    private_root = private_root.resolve(strict=True)
    replay_parent = NESTED_REPLAY_TEMP_PARENT.resolve(strict=True)
    try:
        canonical.relative_to(private_root)
    except ValueError:
        try:
            relative = canonical.relative_to(replay_parent)
        except ValueError as exc:
            raise FreshTargetError("nested private executable escaped governed temp roots") from exc
        if (
            len(relative.parts) != 3
            or not relative.parts[0].startswith("baishang-source-qc-replay-")
            or relative.parts[1:] != ("replay", "apple-vision-ocr")
        ):
            raise FreshTargetError("nested private Vision executable path shape drift")
        for directory in (canonical.parent, canonical.parent.parent):
            try:
                info = directory.lstat()
            except OSError as exc:
                raise FreshTargetError("nested private Vision directory is unavailable") from exc
            if (
                directory.is_symlink()
                or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o700
            ):
                raise FreshTargetError("nested private Vision directory identity drift")
    fd = os.open(canonical, _governed_read_only_flags())
    try:
        opened = os.fstat(fd)
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or opened.st_uid != os.getuid()
            or opened.st_mode & 0o022
            or not (opened.st_mode & 0o100)
            or not 1 <= opened.st_size <= 32 * 1024 * 1024
        ):
            raise FreshTargetError("nested private executable identity/type is invalid")
        digest = _bounded_media_hash_fd(
            fd, opened.st_size, "nested private executable", deadline
        )
        return fd, {
            "path": canonical,
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": opened.st_mode,
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "sha256": digest,
        }
    except BaseException:
        os.close(fd)
        raise


def _validate_nested_vision_command(command: list[str]) -> None:
    if not 2 <= len(command) <= 529:
        raise FreshTargetError("nested private Vision frame count is outside its envelope")
    executable = Path(command[0])
    if executable.name != "apple-vision-ocr":
        raise FreshTargetError("nested private executable is not the Vision authority")
    frames_parent = executable.parent / "frames"
    for index, raw in enumerate(command[1:]):
        frame = Path(raw)
        try:
            canonical = frame.resolve(strict=True)
            before = frame.lstat()
        except OSError as exc:
            raise FreshTargetError("nested private Vision frame is unavailable") from exc
        if (
            not frame.is_absolute()
            or frame.absolute() != canonical
            or stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(before.st_mode)
            or canonical.parent != frames_parent
            or canonical.name != f"frame-{index:06d}.png"
            or not 1 <= before.st_size <= 16 * 1024 * 1024
        ):
            raise FreshTargetError("nested private Vision frame binding drift")


def _assert_nested_private_executable_stable(
    fd: int, snapshot: dict[str, Any], deadline: float
) -> None:
    path = snapshot.get("path")
    if not isinstance(path, Path):
        raise FreshTargetError("nested private executable snapshot is invalid")
    try:
        opened = os.fstat(fd)
        pathname = path.lstat()
    except OSError as exc:
        raise FreshTargetError("nested private executable disappeared") from exc
    actual = {
        "dev": opened.st_dev,
        "ino": opened.st_ino,
        "size": opened.st_size,
        "mode": opened.st_mode,
        "mtime_ns": opened.st_mtime_ns,
        "ctime_ns": opened.st_ctime_ns,
    }
    if (
        (pathname.st_dev, pathname.st_ino) != (opened.st_dev, opened.st_ino)
        or any(snapshot.get(key) != value for key, value in actual.items())
        or _bounded_media_hash_fd(
            fd, opened.st_size, "nested private executable", deadline
        )
        != snapshot.get("sha256")
    ):
        raise FreshTargetError("nested private executable changed during execution")


def _nested_subprocess_broker(
    command: Any,
    *positional: Any,
    deadline: float,
    **kwargs: Any,
) -> subprocess.CompletedProcess[Any]:
    if positional or not isinstance(command, (list, tuple)) or not command:
        raise FreshTargetError("nested authority command shape is invalid")
    argv = list(command)
    if any(not isinstance(argument, str) for argument in argv):
        raise FreshTargetError("nested authority command arguments must be strings")
    timeout_value = kwargs.pop("timeout", None)
    timeout = (
        deadline - time.monotonic()
        if timeout_value is None
        else float(timeout_value)
    )
    if timeout <= 0:
        raise subprocess.TimeoutExpired(argv, timeout_value)
    timeout = min(timeout, max(0.001, deadline - time.monotonic()))
    check = kwargs.pop("check", False)
    capture_output = kwargs.pop("capture_output", False)
    text_mode = kwargs.pop("text", kwargs.pop("universal_newlines", False))
    encoding = kwargs.pop("encoding", "utf-8")
    errors = kwargs.pop("errors", "strict")
    environment = kwargs.pop("env", None)
    cwd = kwargs.pop("cwd", None)
    stdout = kwargs.pop("stdout", None)
    stderr = kwargs.pop("stderr", None)
    if kwargs or not isinstance(check, bool) or not isinstance(capture_output, bool):
        raise FreshTargetError("nested authority subprocess options are not allowlisted")
    if capture_output:
        if stdout is not None or stderr is not None:
            raise FreshTargetError("nested authority capture/output options conflict")
        stdout = subprocess.PIPE
        stderr = subprocess.PIPE
    if stdout not in {None, subprocess.PIPE, subprocess.DEVNULL} or stderr not in {
        None, subprocess.PIPE, subprocess.DEVNULL
    }:
        raise FreshTargetError("nested authority stdio is not bounded")
    stdout = subprocess.DEVNULL if stdout is None else stdout
    stderr = subprocess.DEVNULL if stderr is None else stderr

    result: subprocess.CompletedProcess[Any]
    executable = argv[0]
    if executable in {str(PYTHON_PATH), str(PYTHON_RUNTIME_PATH)} and len(argv) >= 5:
        result = _run_nested_known_python(argv, timeout=timeout, deadline=deadline)
        _forward_broker_audit(result)
        if not text_mode:
            result = subprocess.CompletedProcess(
                argv,
                result.returncode,
                result.stdout.encode(encoding, errors),
                result.stderr.encode(encoding, errors),
            )
    elif executable in {str(FFMPEG_PATH), str(FFPROBE_PATH)}:
        normalized = _normalize_nested_media_command(argv)
        authority_sha = FFMPEG_SHA256 if executable == str(FFMPEG_PATH) else FFPROBE_SHA256
        _record_broker_command(
            "direct-ffmpeg" if executable == str(FFMPEG_PATH) else "direct-ffprobe",
            normalized,
            authority_sha,
        )
        result = _bounded_media_command(
            normalized,
            timeout=timeout,
            deadline=deadline,
            env=environment,
            cwd=cwd,
            text=text_mode,
            encoding=encoding,
            errors=errors,
            stdout=stdout,
            stderr=stderr,
        )
    elif executable == str(SANDBOX_EXEC_PATH):
        if len(argv) < 4 or argv[1:3] != ["-p", SANDBOX_PROFILE]:
            raise FreshTargetError("nested sandbox command profile drift")
        governed_environment = _governed_child_environment(environment)
        inner = argv[3:]
        inner_executable = inner[0]
        held: list[tuple[int, Path, dict[str, Any]]] = []
        private: tuple[int, dict[str, Any]] | None = None
        swift_source: dict[str, Any] | None = None
        sandboxed_python_command: list[str] | None = None
        try:
            if inner_executable in {str(FFMPEG_PATH), str(FFPROBE_PATH)}:
                inner = _normalize_nested_media_command(inner)
                authority_sha = (
                    FFMPEG_SHA256 if inner_executable == str(FFMPEG_PATH) else FFPROBE_SHA256
                )
                tool_fd, tool_path, tool_snapshot = _open_guardian_tool(
                    inner_executable, deadline
                )
                held.append((tool_fd, tool_path, tool_snapshot))
                inner[0] = str(tool_path)
                classification = (
                    "sandbox-ffmpeg" if inner_executable == str(FFMPEG_PATH)
                    else "sandbox-ffprobe"
                )
            elif inner_executable in {str(PYTHON_PATH), str(PYTHON_RUNTIME_PATH)}:
                if len(inner) < 5 or inner[1:4] != ["-I", "-S", "-B"] or inner[4] != "-c":
                    raise FreshTargetError("nested sandbox Python command flags drift")
                if len(inner) < 6 or hashlib.sha256(inner[5].encode("utf-8")).hexdigest() not in NESTED_PYTHON_CODE_SHA256:
                    raise FreshTargetError("nested sandbox Python code is not allowlisted")
                original_code = inner[5]
                inner[0] = str(PYTHON_RUNTIME_LINK_PATH)
                sandboxed_python_command = [
                    str(PYTHON_RUNTIME_LINK_PATH),
                    "-I",
                    "-S",
                    "-B",
                    "-c",
                    SANDBOXED_PYTHON_BOOTSTRAP,
                    original_code,
                    *inner[6:],
                ]
                authority_sha = PYTHON_RUNTIME_SHA256
                classification = "sandbox-python"
            elif inner_executable == str(SWIFTC_PATH):
                _assert_swift_toolchain(deadline)
                inner, swift_source = _normalize_nested_swift_command(
                    inner, deadline
                )
                authority_sha = SWIFTC_SHA256
                classification = "sandbox-swiftc"
            else:
                _validate_nested_vision_command(inner)
                private = _open_nested_private_executable(
                    Path(inner_executable),
                    Path(governed_environment["TMPDIR"]),
                    deadline,
                )
                authority_sha = str(private[1]["sha256"])
                classification = "sandbox-private-vision"
            sandbox_command = (
                sandboxed_python_command
                if sandboxed_python_command is not None
                else [str(SANDBOX_EXEC_PATH), "-p", SANDBOX_PROFILE, *inner]
            )
            wrapper_sha = (
                SANDBOXED_PYTHON_BOOTSTRAP_SHA256
                if sandboxed_python_command is not None
                else SANDBOX_EXEC_SHA256
            )
            _record_broker_command("sandbox-wrapper", sandbox_command, wrapper_sha)
            _record_broker_command(classification, inner, authority_sha)
            result = _bounded_media_command(
                sandbox_command,
                timeout=timeout,
                deadline=deadline,
                _sandbox_broker_token=_SANDBOX_BROKER_TOKEN,
                env=environment,
                cwd=cwd,
                text=text_mode,
                encoding=encoding,
                errors=errors,
                stdout=stdout,
                stderr=stderr,
            )
            for tool_fd, tool_path, tool_snapshot in held:
                _assert_guardian_tool_stable(
                    tool_fd, tool_path, tool_snapshot, deadline, "after nested sandbox"
                )
            if classification == "sandbox-swiftc":
                _assert_swift_toolchain(deadline)
            if private is not None:
                _assert_nested_private_executable_stable(private[0], private[1], deadline)
        finally:
            for tool_fd, _, _ in held:
                try:
                    os.close(tool_fd)
                except OSError:
                    pass
            if private is not None:
                os.close(private[0])
            if swift_source is not None:
                _finalize_nested_swift_source(swift_source, deadline)
    else:
        raise FreshTargetError("nested authority executable is outside the strict allowlist")

    if check and result.returncode != 0:
        raise subprocess.CalledProcessError(
            result.returncode, argv, output=result.stdout, stderr=result.stderr
        )
    return result


def _media_qc_impl(
    path: Path,
    *,
    expected_sha256: str | None = None,
    expected_size_bytes: int | None = None,
    deadline: float | None = None,
) -> dict[str, Any]:
    if deadline is None:
        if _ACTIVE_TOOL_GUARDIAN is not None:
            deadline = float(_ACTIVE_TOOL_GUARDIAN["deadline"])
        else:
            deadline = time.monotonic() + MAX_SINGLE_COMPLETION_MEDIA_SECONDS
    deadline = min(deadline, time.monotonic() + MAX_SINGLE_COMPLETION_MEDIA_SECONDS)
    if _ACTIVE_TOOL_GUARDIAN is None:
        with _tool_guardian_scope(deadline):
            return _media_qc_impl(
                path,
                expected_sha256=expected_sha256,
                expected_size_bytes=expected_size_bytes,
                deadline=deadline,
            )
    video_fd, original = _open_completion_media_fd(
        path, "governed video", MAX_COMPLETION_VIDEO_BYTES, deadline
    )
    private_fd = -1
    try:
        expected_sha = (
            original["sha256"]
            if expected_sha256 is None
            else _hex(expected_sha256, "governed video declared sha256")
        )
        expected_size = (
            original["size"]
            if expected_size_bytes is None
            else _strict_integer(
                expected_size_bytes, "governed video declared size", minimum=1
            )
        )
        private_fd, private = _private_media_snapshot_fd(
            video_fd,
            original,
            expected_sha,
            expected_size,
            "governed video",
            deadline,
        )
        try:
            header = os.pread(private_fd, 12, 0)
        except OSError as exc:
            raise FreshTargetError("governed video header is unreadable") from exc
        if len(header) < 8 or header[4:8] != b"ftyp":
            raise FreshTargetError("governed video is not one local ISO BMFF MP4")
        protocols = ["-protocol_whitelist", "file,pipe"]
        probe = _bounded_media_fd_command(
            [
                str(FFPROBE_PATH),
                "-v",
                "error",
                *protocols,
                "-show_entries",
                "stream=codec_type,width,height:format=duration",
                "-of",
                "json",
                MEDIA_FD_PLACEHOLDER,
            ],
            private_fd,
            timeout=_remaining_media_timeout(deadline, 30, "governed video probe"),
            text=True,
            capture_output=True,
            stdout_limit=MAX_MEDIA_PROBE_JSON_BYTES,
        )
        if probe.returncode != 0 or probe.stderr:
            raise FreshTargetError(f"ffprobe failed for governed {path.name}")
        value = _strict_decoder_json(
            probe.stdout,
            "governed video ffprobe JSON",
            {"programs", "stream_groups", "streams", "format"},
        )
        if value.get("programs") != [] or value.get("stream_groups") != []:
            raise FreshTargetError("governed video contains programs or stream groups")
        streams = value.get("streams")
        if not isinstance(streams, list) or any(not isinstance(item, dict) for item in streams):
            raise FreshTargetError("ffprobe did not return a complete governed stream list")
        video_streams: list[dict[str, Any]] = []
        audio_streams: list[dict[str, Any]] = []
        for index, item in enumerate(streams):
            stream_type = item.get("codec_type")
            if stream_type == "video":
                video_streams.append(
                    _exact_keys(
                        item,
                        {"codec_type", "width", "height"},
                        f"governed video stream[{index}]",
                    )
                )
            elif stream_type == "audio":
                audio_streams.append(
                    _exact_keys(item, {"codec_type"}, f"governed audio stream[{index}]")
                )
            else:
                raise FreshTargetError("governed media contains an unknown stream type")
        stream_counts = {
            "video": len(video_streams),
            "audio": len(audio_streams),
            "other": len(streams) - len(video_streams) - len(audio_streams),
            "total": len(streams),
        }
        if stream_counts != {"video": 1, "audio": 1, "other": 0, "total": 2}:
            raise FreshTargetError(
                "media stream set must be exactly one video plus one audio and no other streams"
            )
        media_format = _exact_keys(value.get("format"), {"duration"}, "governed video format")
        duration_decimal = _decoder_decimal_string(
            media_format.get("duration"), "governed video duration"
        )
        video = video_streams[0]
        width = _strict_integer(video.get("width"), "governed video width", minimum=1)
        height = _strict_integer(video.get("height"), "governed video height", minimum=1)
        if (
            duration_decimal < Decimal("14")
            or duration_decimal > Decimal("16")
            or height * 100 < width * 170
        ):
            raise FreshTargetError("final video must be a decoded 14-16 second vertical video")
        decode = _bounded_media_fd_command(
            [
                str(FFMPEG_PATH),
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                *protocols,
                "-i",
                MEDIA_FD_PLACEHOLDER,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0",
                "-f",
                "null",
                "-",
            ],
            private_fd,
            timeout=_remaining_media_timeout(deadline, 120, "governed video full decode"),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        if decode.returncode != 0 or decode.stderr:
            raise FreshTargetError("full audio/video decode must complete without ffmpeg errors")
        pcm = _bounded_media_fd_command(
            [
                str(FFMPEG_PATH),
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                *protocols,
                "-i",
                MEDIA_FD_PLACEHOLDER,
                "-map",
                "0:a:0",
                "-vn",
                "-sn",
                "-dn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-acodec",
                "pcm_s16le",
                "-f",
                "s16le",
                "pipe:1",
            ],
            private_fd,
            timeout=_remaining_media_timeout(deadline, 120, "governed video PCM decode"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdout_limit=2 * 1024 * 1024,
        )
        if pcm.returncode != 0 or pcm.stderr or not pcm.stdout or len(pcm.stdout) % 2:
            raise FreshTargetError("complete audio PCM extraction must be non-empty and error-free")
        signature = _bounded_media_fd_command(
            [
                str(FFMPEG_PATH),
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                *protocols,
                "-i",
                MEDIA_FD_PLACEHOLDER,
                "-map",
                "0:v:0",
                "-vf",
                "fps=1,scale=9:8,format=gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ],
            private_fd,
            timeout=_remaining_media_timeout(deadline, 60, "governed frame signatures"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdout_limit=72 * 32,
        )
        if (
            signature.returncode != 0
            or signature.stderr
            or not signature.stdout
            or len(signature.stdout) % 72
        ):
            raise FreshTargetError("perceptual frame signature extraction failed")
        hashes = [
            _frame_dhash(
                signature.stdout[offset : offset + 72],
                f"governed perceptual frame[{offset // 72}]",
            )
            for offset in range(0, len(signature.stdout), 72)
        ]
        if len(hashes) < 10:
            raise FreshTargetError("perceptual frame signature is too short for a 15 second video")
        private_after = os.fstat(private_fd)
        if (
            any(
                private[key] != value
                for key, value in {
                    "dev": private_after.st_dev,
                    "ino": private_after.st_ino,
                    "size": private_after.st_size,
                    "mode": stat.S_IFMT(private_after.st_mode),
                    "mtime_ns": private_after.st_mtime_ns,
                    "ctime_ns": private_after.st_ctime_ns,
                }.items()
            )
            or _bounded_media_hash_fd(
                private_fd, private_after.st_size, "governed video snapshot", deadline
            )
            != private["sha256"]
        ):
            raise FreshTargetError("governed video snapshot changed during media QC")
        _assert_completion_media_fd_stable(
            path,
            video_fd,
            original,
            "governed video",
            MAX_COMPLETION_VIDEO_BYTES,
            deadline,
        )
        return {
            "duration_seconds": float(duration_decimal),
            "width": width,
            "height": height,
            "frame_dhashes": hashes,
            "stream_counts": stream_counts,
            "audio_pcm_sha256": _sha256_bytes(pcm.stdout),
            "sha256": original["sha256"],
            "size_bytes": original["size"],
        }
    finally:
        if private_fd >= 0:
            os.close(private_fd)
        os.close(video_fd)


def _media_qc(
    path: Path,
    *,
    expected_sha256: str | None = None,
    expected_size_bytes: int | None = None,
    deadline: float | None = None,
) -> dict[str, Any]:
    return _media_qc_impl(
        path,
        expected_sha256=expected_sha256,
        expected_size_bytes=expected_size_bytes,
        deadline=deadline,
    )


def _too_visually_similar(candidate: list[str], prior: list[str]) -> bool:
    count = min(len(candidate), len(prior))
    if count < 10:
        return True
    near = 0
    for left, right in zip(candidate[:count], prior[:count]):
        if bin(int(left, 16) ^ int(right, 16)).count("1") <= 6:
            near += 1
    return near / count >= 0.70


def _time_normalized_directional_match(left: list[str], right: list[str], threshold: int = 12) -> float:
    if len(left) < 10 or len(right) < 10:
        return 0.0
    matched = 0
    for index, value in enumerate(left):
        center = round(index * (len(right) - 1) / max(1, len(left) - 1))
        candidates = right[max(0, center - 1):min(len(right), center + 2)]
        if any(bin(int(value, 16) ^ int(other, 16)).count("1") <= threshold for other in candidates):
            matched += 1
    return matched / len(left)


def _bidirectional_lineage(source: list[str], final: list[str]) -> tuple[float, float]:
    return (
        _time_normalized_directional_match(source, final),
        _time_normalized_directional_match(final, source),
    )


def _all_hex_strings(value: Any) -> set[str]:
    found: set[str] = set()
    if isinstance(value, dict):
        for item in value.values():
            found.update(_all_hex_strings(item))
    elif isinstance(value, list):
        for item in value:
            found.update(_all_hex_strings(item))
    elif isinstance(value, str) and HEX64.fullmatch(value):
        found.add(value)
    return found


def _load_optional_json_file(path: Path) -> dict[str, Any] | None:
    try:
        raw = _anchored_read_bytes(path, "historical JSON", maximum_size=MAX_JSON_BYTES)
    except FreshTargetError:
        return None
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError:
        return None

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        output: dict[str, Any] = {}
        for key, item in items:
            if key in output:
                raise FreshTargetError("historical JSON contains a duplicate key")
            output[key] = item
        return output

    try:
        value = json.loads(
            text,
            object_pairs_hook=pairs,
            parse_constant=lambda item: (_ for _ in ()).throw(
                FreshTargetError(f"historical JSON contains {item}")
            ),
        )
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def _same_typed_json(left: Any, right: Any) -> bool:
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return set(left) == set(right) and all(
            _same_typed_json(left[key], right[key]) for key in left
        )
    if isinstance(left, list):
        return len(left) == len(right) and all(
            _same_typed_json(left_item, right_item)
            for left_item, right_item in zip(left, right)
        )
    return left == right


def _validate_historical_locked_dialogue(
    workspace: Path,
    job_file: Path,
    job: dict[str, Any],
) -> None:
    binding = _exact_keys(
        job.get("locked_dialogue"), {"path", "sha256"},
        "historical consumed Ark job.locked_dialogue",
    )
    if binding.get("path") != LOCKED_DIALOGUE_RELATIVE:
        raise FreshTargetError("historical consumed Ark job locked dialogue path is invalid")
    path, _ = _asset(
        workspace, job_file.parent, binding, "historical consumed Ark job.locked_dialogue"
    )
    dialogue, _, _ = _load_json(
        workspace,
        path.relative_to(workspace).as_posix(),
        "historical consumed Ark locked dialogue",
    )
    _exact_keys(dialogue, LOCKED_DIALOGUE_KEYS, "historical consumed Ark locked dialogue")
    if (
        dialogue.get("schema_version") != "locked-dialogue.v1"
        or dialogue.get("job_id") != job.get("job_id")
        or dialogue.get("version") != job.get("version")
        or not isinstance(dialogue.get("lines"), list)
        or not dialogue["lines"]
    ):
        raise FreshTargetError("historical consumed Ark locked dialogue binding is invalid")
    seen: set[str] = set()
    previous_end = -1
    for offset, line in enumerate(dialogue["lines"]):
        _exact_keys(
            line, LOCKED_DIALOGUE_LINE_KEYS,
            f"historical consumed Ark locked dialogue.lines[{offset}]",
        )
        line_id = line.get("line_id")
        start_ms = line.get("start_ms")
        end_ms = line.get("end_ms")
        if (
            not isinstance(line_id, str)
            or SAFE_LINE_ID.fullmatch(line_id) is None
            or line_id in seen
            or type(start_ms) is not int
            or type(end_ms) is not int
            or start_ms < 0
            or end_ms <= start_ms
            or start_ms < previous_end
            or not isinstance(line.get("expected_text"), str)
            or not line["expected_text"].strip()
        ):
            raise FreshTargetError("historical consumed Ark locked dialogue lines are invalid")
        seen.add(line_id)
        previous_end = end_ms


def _historical_consumed_approval_profile(
    workspace: Path,
    approval: dict[str, Any],
    approved_at: datetime,
    expires_at: datetime,
) -> str:
    label = "historical consumed Ark paid approval"
    job, job_file, _ = _load_json(workspace, approval.get("job_path"), f"{label} job")
    if _canonical_digest(job) != approval.get("job_digest"):
        raise FreshTargetError(f"{label} job canonical digest mismatch")
    if job.get("schema_version") == "ark-human-video-job.v2" and set(job) == JOB_KEYS:
        job_variant = "J3"
    elif job.get("schema_version") == "ark-human-video-job.v1" and set(job) == LEGACY_JOB_KEYS:
        job_variant = "J1_OR_J2"
    else:
        raise FreshTargetError(f"{label} job does not match one exact allowed variant")
    if (
        job.get("job_id") != approval.get("job_id")
        or job.get("version") != "V1"
        or job.get("provider") != "volcengine-ark"
        or not isinstance(job.get("topic"), str)
        or job.get("topic") != _locked_human_text(job.get("topic"), f"{label} job.topic")
        or len(job["topic"]) > 200
    ):
        raise FreshTargetError(f"{label} job identity/topic is invalid")

    settings = job.get("settings")
    cost = job.get("cost")
    current_settings = {
        "model": EXPECTED_MODEL,
        "resolution": "720p",
        "ratio": "9:16",
        "duration_seconds": 15,
        "fps_assumption": 24,
        "generate_audio": True,
        "return_last_frame": True,
        "output_format": "mp4",
        "watermark": False,
    }
    legacy_15_settings = {
        **current_settings,
        "model": "doubao-seedance-2-5-260628",
        "omni_reference_task_type": "auto",
    }
    legacy_20_settings = {**legacy_15_settings, "duration_seconds": 20}
    current_cost = {
        "currency": "CNY",
        "unit_price_per_million_tokens": 46,
        "estimated_completion_tokens": 324000,
        "estimated_amount": 14.904,
        "max_amount": 16,
        "actual_by_usage": True,
        "approval_required": True,
    }
    legacy_15_cost = {
        **current_cost,
        "unit_price_per_million_tokens": 70,
        "estimated_amount": 22.68,
        "max_amount": 25,
    }
    legacy_20_cost = {
        **legacy_15_cost,
        "estimated_completion_tokens": 432000,
        "estimated_amount": 30.24,
        "max_amount": 35,
    }
    if _same_typed_json(settings, current_settings) and _same_typed_json(cost, current_cost):
        profile = "A4_J3_CURRENT" if job_variant == "J3" else "A3_J2_CURRENT"
    elif (
        job_variant == "J1_OR_J2"
        and _same_typed_json(settings, legacy_20_settings)
        and _same_typed_json(cost, legacy_20_cost)
    ):
        profile = "A1_J1_LEGACY_20S"
    elif (
        job_variant == "J1_OR_J2"
        and _same_typed_json(settings, legacy_15_settings)
        and _same_typed_json(cost, legacy_15_cost)
    ):
        profile = "A2_J1_LEGACY_15S"
    else:
        raise FreshTargetError(f"{label} job settings/cost do not match one exact profile")
    if not _same_typed_json(
        job.get("approval"), {"status": "PENDING", "approval_id": None}
    ) or not _same_typed_json(
        job.get("retry"),
        {
            "max_paid_submissions": 1,
            "automatic_post_retry": False,
            "poll_get_retry": True,
            "reuse_successful_task": True,
        },
    ):
        raise FreshTargetError(f"{label} job approval/retry contract is invalid")

    docs = _exact_keys(job.get("docs_snapshot"), JOB_DOCS_KEYS, f"{label} job.docs_snapshot")
    docs_sha = _hex(docs.get("index_sha256"), f"{label} job.docs_snapshot.index_sha256")
    docs_time = _time(docs.get("captured_at"), f"{label} job.docs_snapshot.captured_at")
    if docs.get("runtime_verification_required") is not True or docs_time > approved_at:
        raise FreshTargetError(f"{label} job documentation snapshot is invalid")
    docs_path, _ = _asset(
        workspace,
        job_file.parent,
        {"path": docs.get("index_path"), "sha256": docs_sha},
        f"{label} job.docs_snapshot",
    )
    docs_value, _, _ = _load_json(
        workspace, docs_path.relative_to(workspace).as_posix(), f"{label} documentation snapshot"
    )
    _exact_keys(docs_value, DOC_SNAPSHOT_KEYS, f"{label} documentation snapshot")
    docs_source_path = docs_value.get("source_skill_index_path")
    if not isinstance(docs_source_path, str):
        raise FreshTargetError(f"{label} documentation source index path is invalid")
    docs_source = PurePosixPath(docs_source_path)
    if (
        not docs_source.is_absolute()
        or docs_source_path != docs_source.as_posix()
        or any(part in ("", ".", "..") for part in docs_source.parts[1:])
        or not docs_source_path.endswith(ARK_DOC_INDEX_SUFFIX)
    ):
        raise FreshTargetError(f"{label} documentation source index path is invalid")
    _hex(
        docs_value.get("source_skill_index_sha256"),
        f"{label} documentation snapshot.source_skill_index_sha256",
    )
    facts = docs_value.get("verified_facts")
    expected_fact_keys = (
        CURRENT_DOC_FACT_KEYS
        if profile in {"A3_J2_CURRENT", "A4_J3_CURRENT"}
        else LEGACY_DOC_FACT_KEYS
    )
    _exact_keys(facts, expected_fact_keys, f"{label} documentation snapshot.verified_facts")
    expected_facts = {
        "model": settings["model"],
        "duration_seconds": settings["duration_seconds"],
        "resolution": settings["resolution"],
        "ratio": settings["ratio"],
        "price_cny_per_million_tokens": cost["unit_price_per_million_tokens"],
        "estimated_completion_tokens": cost["estimated_completion_tokens"],
        "estimated_amount_cny": cost["estimated_amount"],
        "post_auto_retry_allowed": job["retry"]["automatic_post_retry"],
        "portrait_binding": ARK_PORTRAIT_BINDING,
    }
    if profile in {"A3_J2_CURRENT", "A4_J3_CURRENT"}:
        expected_facts.update({
            "pricing_source_url": ARK_PRICE_URL,
            "input_video_seconds": 0,
            "create_omni_reference_task_type": "omitted",
        })
    if (
        docs_value.get("schema_version") != "ark-task-doc-snapshot.v1"
        or docs_value.get("captured_at") != docs.get("captured_at")
        or docs_value.get("runtime_verification_required") is not True
        or docs_value.get("user_doc_ids") != ARK_USER_DOC_IDS
        or not _same_typed_json(facts, expected_facts)
    ):
        raise FreshTargetError(f"{label} documentation snapshot contract is invalid")
    if _time(
        docs_value.get("captured_at"), f"{label} documentation snapshot.captured_at"
    ) != docs_time:
        raise FreshTargetError(f"{label} documentation captured time binding is invalid")
    _assert_no_sensitive(docs_value, f"{label} documentation snapshot")

    character = _exact_keys(
        job.get("character_binding"), JOB_CHARACTER_KEYS, f"{label} job.character_binding"
    )
    character_name = character.get("character_name")
    if (
        not isinstance(character_name, str)
        or not character_name.strip()
        or len(character_name) > 64
        or character.get("required_capabilities") != ["ark_person", "ark_video_voice"]
        or character.get("raw_asset_ids_in_job") is not False
    ):
        raise FreshTargetError(f"{label} job character binding is invalid")
    status_sha = _hex(
        character.get("status_sha256"), f"{label} job.character_binding.status_sha256"
    )
    catalog_revision = _hex(
        character.get("catalog_revision"), f"{label} job.character_binding.catalog_revision"
    )
    expected_catalog_revision = (
        CURRENT_CHARACTER_CATALOG_REVISION
        if profile == "A4_J3_CURRENT"
        else LEGACY_CHARACTER_CATALOG_REVISION
    )
    if character_name != "大陈" or catalog_revision != expected_catalog_revision:
        raise FreshTargetError(f"{label} character profile is not an allowed authority snapshot")
    status_path, _ = _asset(
        workspace,
        job_file.parent,
        {"path": character.get("status_path"), "sha256": status_sha},
        f"{label} job.character_binding.status",
    )
    status_value, _, _ = _load_json(
        workspace, status_path.relative_to(workspace).as_posix(), f"{label} character status"
    )
    _exact_keys(status_value, CHARACTER_STATUS_KEYS, f"{label} character status")
    if (
        status_value.get("schema_version") != "baishang-character-status.v1"
        or status_value.get("character_name") != character_name
        or status_value.get("catalog_revision") != catalog_revision
        or status_value.get("person_configured") is not True
        or status_value.get("ark_human_voice_configured") is not True
        or status_value.get("video_ready") is not True
        or status_value.get("credential_configured") is not True
        or _time(status_value.get("captured_at"), f"{label} character status.captured_at")
        > approved_at
    ):
        raise FreshTargetError(f"{label} character status binding is invalid")
    _assert_no_sensitive(status_value, f"{label} character status")

    prompt = _exact_keys(job.get("prompt"), {"path", "sha256"}, f"{label} job.prompt")
    _asset(workspace, job_file.parent, prompt, f"{label} job.prompt")

    rights_reference = _exact_keys(
        job.get("rights_attestation"), JOB_RIGHTS_REFERENCE_KEYS,
        f"{label} job.rights_attestation",
    )
    if rights_reference.get("status") != "CONFIRMED":
        raise FreshTargetError(f"{label} job rights status is invalid")
    rights_sha = _hex(
        rights_reference.get("sha256"), f"{label} job.rights_attestation.sha256"
    )
    rights_path, _ = _asset(
        workspace,
        job_file.parent,
        {"path": rights_reference.get("path"), "sha256": rights_sha},
        f"{label} job.rights_attestation",
    )
    rights, _, _ = _load_json(
        workspace, rights_path.relative_to(workspace).as_posix(), f"{label} rights attestation"
    )

    output_directory = _secure_directory(
        workspace, job.get("output_dir"), f"{label} job.output_dir", base=job_file.parent
    )
    if output_directory.relative_to(workspace).as_posix() != approval.get("output_dir"):
        raise FreshTargetError(f"{label} job/approval output directory binding is invalid")

    approval_job_bindings = (
        ("character_name", character_name),
        ("character_catalog_revision", catalog_revision),
        ("model", settings["model"]),
        ("resolution", settings["resolution"]),
        ("ratio", settings["ratio"]),
        ("duration_seconds", settings["duration_seconds"]),
        ("rights_sha256", rights_sha),
        ("docs_index_sha256", docs_sha),
        ("max_amount_cny", cost["max_amount"]),
        ("unit_price_per_million_tokens", cost["unit_price_per_million_tokens"]),
    )
    if any(
        not _same_typed_scalar(approval.get(field), expected)
        for field, expected in approval_job_bindings
    ):
        raise FreshTargetError(f"{label} fields do not exactly bind the governed job/assets")

    rights_time = _time(rights.get("confirmed_at"), f"{label} rights.confirmed_at")
    if rights_time > approved_at or approved_at - rights_time > timedelta(hours=24):
        raise FreshTargetError(f"{label} rights chronology is invalid")
    if profile in {"A3_J2_CURRENT", "A4_J3_CURRENT"}:
        _exact_keys(rights, RIGHTS_KEYS, f"{label} current rights")
        expected_rights = _expected_rights_authorization_text(
            job["job_id"], "V1", character_name
        )
        locked_rights = _locked_human_text(
            rights.get("authorization_text"), f"{label} current rights.authorization_text"
        )
        if (
            rights.get("schema_version") != "ark-human-video-rights.v2"
            or rights.get("task_id") != job.get("job_id")
            or rights.get("version") != "V1"
            or rights.get("character_name") != character_name
            or rights.get("source") != "dsh_host_current_turn_direct_human"
            or rights.get("approval_channel") != ARK_RIGHTS_CHANNEL
            or locked_rights != expected_rights
            or rights.get("authorization_text") != locked_rights
            or rights.get("authorization_sha256")
            != _sha256_bytes(expected_rights.encode("utf-8"))
            or rights.get("commercial_generation_and_publish_rights_confirmed") is not True
            or rights.get("voice_sample_use_confirmed") is not True
            or rights.get("do_not_generalize") is not True
            or type(rights.get("human_turn")) is not int
            or rights["human_turn"] < 0
        ):
            raise FreshTargetError(f"{label} current rights contract is invalid")
        _hex(rights.get("human_message_id_sha256"), f"{label} current rights.human_message_id_sha256")
        if job_variant == "J3":
            policy = _exact_keys(
                job.get("policy_binding"), POLICY_BINDING_KEYS, f"{label} job.policy_binding"
            )
            if policy != {
                "path": VIDEO_POLICY_RELATIVE,
                "sha256": VIDEO_POLICY_SHA256,
                "schema_version": VIDEO_POLICY_SCHEMA,
                "version": VIDEO_POLICY_VERSION,
            }:
                raise FreshTargetError(f"{label} job policy binding is invalid")
            policy_path = _secure_file(workspace, policy["path"], f"{label} job policy")
            if _sha256_file(policy_path) != VIDEO_POLICY_SHA256:
                raise FreshTargetError(f"{label} job policy digest drift")
            _validate_historical_locked_dialogue(workspace, job_file, job)
    else:
        _exact_keys(rights, LEGACY_RIGHTS_KEYS, f"{label} legacy rights")
        expected_rights = _expected_legacy_rights_authorization_text(
            job["job_id"], job["topic"], settings["duration_seconds"], character_name
        )
        locked_rights = _locked_human_text(
            rights.get("authorization_text"), f"{label} legacy rights.authorization_text"
        )
        if (
            rights.get("schema_version") != "ark-human-video-rights.v1"
            or rights.get("task_id") != job.get("job_id")
            or rights.get("character_name") != character_name
            or rights.get("source") != "user_explicit_confirmation"
            or locked_rights != expected_rights
            or rights.get("authorization_text") != locked_rights
            or rights.get("commercial_generation_and_publish_rights_confirmed") is not True
            or rights.get("voice_sample_use_confirmed") is not True
            or rights.get("do_not_generalize") is not True
        ):
            raise FreshTargetError(f"{label} legacy rights contract is invalid")
    _assert_no_sensitive(rights, f"{label} rights attestation")

    price_verified_at = _time(
        approval.get("price_verified_at"), f"{label}.price_verified_at"
    )
    locked_authorization = _locked_human_text(
        approval.get("authorization_text"), f"{label}.authorization_text"
    )
    canonical_job_digest = _canonical_digest(job)
    if profile in {"A3_J2_CURRENT", "A4_J3_CURRENT"}:
        expected_authorization = _expected_paid_authorization_text(
            job["job_id"], canonical_job_digest
        )
        if (
            approval.get("approval_id") != f"ark-paid-{canonical_job_digest[:32]}"
            or approval.get("pricing_source_url") != ARK_PRICE_URL
            or approval.get("price_verified_at") != approval.get("approved_at")
            or expires_at - approved_at != timedelta(hours=1)
            or locked_authorization != expected_authorization
            or approval.get("authorization_text") != locked_authorization
        ):
            raise FreshTargetError(f"{label} current approval profile is invalid")
    else:
        expected_authorization = _expected_legacy_paid_authorization_text(
            profile, job["job_id"], canonical_job_digest
        )
        expected_approval_id = (
            f"{job['job_id']}-paid"
            if profile == "A1_J1_LEGACY_20S"
            else f"{job['job_id']}-paid-r2"
        )
        if (
            approval.get("approval_id") != expected_approval_id
            or approval.get("pricing_source_url") != LEGACY_ARK_PRICE_URL
            or price_verified_at != docs_time
            or price_verified_at > approved_at
            or approved_at - price_verified_at > timedelta(hours=8)
            or expires_at - approved_at != timedelta(hours=24)
            or locked_authorization != expected_authorization
            or approval.get("authorization_text") != locked_authorization
        ):
            raise FreshTargetError(f"{label} legacy approval profile is invalid")
    _assert_no_sensitive(job, f"{label} job")
    return profile


def _load_consumed_paid_approval(
    workspace: Path, path: Path, expected_sha256: str
) -> tuple[dict[str, Any], str]:
    label = "historical consumed Ark paid approval"
    try:
        relative = path.relative_to(workspace).as_posix()
        value, actual, raw = _load_json(workspace, relative, label)
        _exact_keys(value, PAID_APPROVAL_KEYS, label)
        if actual != path or _sha256_bytes(raw) != expected_sha256:
            raise FreshTargetError(f"{label} digest/path drift")
        _identifier(value.get("approval_id"), f"{label}.approval_id")
        _identifier(value.get("job_id"), f"{label}.job_id")
        _safe_relative(value.get("job_path"), f"{label}.job_path")
        _safe_relative(value.get("output_dir"), f"{label}.output_dir")
        for name in (
            "job_digest", "character_catalog_revision", "rights_sha256", "docs_index_sha256",
        ):
            _hex(value.get(name), f"{label}.{name}")
        approved_at = _time(value.get("approved_at"), f"{label}.approved_at")
        expires_at = _time(value.get("expires_at"), f"{label}.expires_at")
        _strict_number(value.get("max_amount_cny"), f"{label}.max_amount_cny", minimum=0.001)
        if (
            value.get("schema_version") != "ark-paid-approval.v1"
            or value.get("decision") != "APPROVED"
            or value.get("scope") != "PAID_VIDEO_GENERATION_ONLY"
            or value.get("source") != "user_explicit_confirmation"
            or value.get("consumption") != "SINGLE_USE"
            or not isinstance(value.get("authorization_text"), str)
            or not value["authorization_text"]
            or not isinstance(value.get("nonce"), str)
            or SAFE_NONCE.fullmatch(value["nonce"]) is None
            or expires_at <= approved_at
        ):
            raise FreshTargetError(f"{label} is not a valid SINGLE_USE approval")
        profile = _historical_consumed_approval_profile(
            workspace, value, approved_at, expires_at
        )
        _assert_no_sensitive(value, label)
    except (FreshTargetError, OSError, ValueError) as exc:
        raise FreshTargetError(f"{label} is invalid") from exc
    return value, profile


def _same_typed_scalar(left: Any, right: Any) -> bool:
    return type(left) is type(right) and left == right


def _bind_consumed_paid_approval_references(
    workspace: Path,
    approval_sha256: str,
    approval: dict[str, Any],
    approval_profile: str,
    references: list[tuple[Path, dict[str, Any]]],
    media_deadline: float,
) -> None:
    if not references:
        return

    current_submission = any(
        receipt.get("schema_version") == "ark-submission-receipt.v1"
        and set(receipt) == SUBMISSION_KEYS
        for _, receipt in references
    )
    legacy_submission = any(
        receipt.get("schema_version") == "ark-submission-receipt.v1"
        and set(receipt) == LEGACY_SUBMISSION_KEYS
        for _, receipt in references
    )
    current_completion = any(
        receipt.get("schema_version") == "ark-generation-completion.v1"
        and set(receipt) == COMPLETION_KEYS
        for _, receipt in references
    )
    legacy_completion = any(
        receipt.get("schema_version") == "ark-generation-completion.v1"
        and set(receipt) == LEGACY_COMPLETION_KEYS
        for _, receipt in references
    )
    current_profile = approval_profile in {"A3_J2_CURRENT", "A4_J3_CURRENT"}
    if (
        current_submission and legacy_submission
        or current_submission and not current_profile
        or legacy_submission and current_profile
        or current_completion and not current_profile
        or current_completion and approval_profile != "A4_J3_CURRENT"
        or legacy_completion and approval_profile == "A4_J3_CURRENT"
    ):
        raise FreshTargetError(
            "historical Ark receipt variant does not match its strict paid approval profile"
        )

    common_fields = (
        "approval_id", "job_id", "job_digest", "provider", "task_id",
        "local_authorization_threshold_cny",
    )
    baseline = references[0][1]
    for _, receipt in references[1:]:
        if any(
            not _same_typed_scalar(receipt.get(field), baseline.get(field))
            for field in common_fields
        ):
            raise FreshTargetError(
                "historical Ark receipts referencing one consumed paid approval "
                "disagree on execution identity"
            )

    completion_references = [
        receipt for _, receipt in references
        if receipt.get("schema_version") == "ark-generation-completion.v1"
    ]
    if completion_references:
        completion_baseline = completion_references[0]
        for receipt in completion_references[1:]:
            if (
                not _same_typed_scalar(
                    receipt.get("max_amount_cny"), completion_baseline.get("max_amount_cny")
                )
                or not _same_typed_scalar(
                    receipt["video"].get("sha256"), completion_baseline["video"].get("sha256")
                )
                or not _same_typed_scalar(
                    receipt["last_frame"].get("sha256"),
                    completion_baseline["last_frame"].get("sha256"),
                )
            ):
                raise FreshTargetError(
                    "historical Ark completions referencing one consumed paid approval "
                    "disagree on output identity"
                )

    approval_identity_fields = ("approval_id", "job_id", "job_digest")
    approval_output_dir = _safe_relative(
        approval.get("output_dir"), "historical consumed Ark paid approval.output_dir"
    )
    approval_max_amount = approval.get("max_amount_cny")
    governed_job, _, _ = _load_json(
        workspace,
        approval.get("job_path"),
        "historical consumed Ark paid approval bound job",
    )
    governed_unit_price = governed_job["cost"]["unit_price_per_million_tokens"]
    governed_duration_seconds = _strict_integer(
        governed_job["settings"].get("duration_seconds"),
        "historical consumed Ark paid approval bound job.settings.duration_seconds",
        minimum=1,
    )
    governed_locked_dialogue_sha = (
        governed_job["locked_dialogue"]["sha256"]
        if approval_profile == "A4_J3_CURRENT"
        else None
    )
    approved_at = _time(
        approval.get("approved_at"), "historical consumed Ark paid approval.approved_at"
    )
    expires_at = _time(
        approval.get("expires_at"), "historical consumed Ark paid approval.expires_at"
    )
    submission_times: list[datetime] = []
    completion_times: list[datetime] = []
    for receipt_path, receipt in references:
        if (
            receipt.get("approval_digest") != approval_sha256
            or any(
                not _same_typed_scalar(receipt.get(field), approval.get(field))
                for field in approval_identity_fields
            )
        ):
            raise FreshTargetError(
                "historical Ark receipt identity does not match its digest-resolved paid approval"
            )
        if not _same_typed_scalar(
            receipt.get("local_authorization_threshold_cny"), approval_max_amount
        ):
            raise FreshTargetError(
                "historical Ark receipt threshold does not match its digest-resolved paid approval"
            )
        receipt_output_dir = PurePosixPath(receipt_path.parent.relative_to(workspace).as_posix())
        if receipt_output_dir != approval_output_dir:
            raise FreshTargetError(
                "historical Ark receipt output directory does not match its digest-resolved paid approval"
            )

        if receipt.get("schema_version") == "ark-submission-receipt.v1":
            submitted_at = _time(receipt.get("submitted_at"), "historical Ark submission.submitted_at")
            if submitted_at < approved_at or submitted_at >= expires_at:
                raise FreshTargetError(
                    "historical Ark submission is outside its digest-resolved paid approval window"
                )
            submission_times.append(submitted_at)
            if set(receipt) == SUBMISSION_KEYS:
                locked_authorization = _locked_human_text(
                    approval.get("authorization_text"),
                    "historical consumed Ark paid approval.authorization_text",
                )
                if (
                    approval.get("authorization_text") != locked_authorization
                    or receipt.get("human_authorized_at") != approval.get("approved_at")
                    or receipt.get("human_authorization_sha256")
                    != _sha256_bytes(locked_authorization.encode("utf-8"))
                ):
                    raise FreshTargetError(
                        "historical current Ark submission human authorization does not match "
                        "its digest-resolved paid approval"
                    )
        else:
            if not _same_typed_scalar(receipt.get("max_amount_cny"), approval_max_amount):
                raise FreshTargetError(
                    "historical Ark completion max amount does not match its "
                    "digest-resolved paid approval"
                )
            completion_tokens = receipt["usage"]["completion_tokens"]
            if receipt.get("actual_amount_cny") != round(
                completion_tokens * governed_unit_price / 1_000_000, 6
            ):
                raise FreshTargetError(
                    "historical Ark completion usage amount does not match its "
                    "digest-resolved paid approval profile"
                )
            if (
                set(receipt) == COMPLETION_KEYS
                and receipt.get("locked_dialogue_sha256") != governed_locked_dialogue_sha
            ):
                raise FreshTargetError(
                    "historical current Ark completion locked dialogue does not match its "
                    "digest-resolved paid approval profile"
                )
            checked_at = _time(receipt.get("checked_at"), "historical Ark completion.checked_at")
            if checked_at < approved_at:
                raise FreshTargetError(
                    "historical Ark completion predates its digest-resolved paid approval"
                )
            completion_times.append(checked_at)
            for asset_name in ("video", "last_frame"):
                asset_path = _safe_relative(
                    receipt[asset_name].get("path"),
                    f"historical Ark completion.{asset_name}.path",
                )
                if asset_path.parent != approval_output_dir:
                    raise FreshTargetError(
                        "historical Ark completion media directory does not match its "
                        "digest-resolved paid approval"
                    )

    if submission_times and completion_times and max(submission_times) > min(completion_times):
        raise FreshTargetError(
            "historical Ark completion predates its digest-bound submission"
        )

    for receipt_path, receipt in references:
        if receipt.get("schema_version") != "ark-generation-completion.v1":
            continue
        video_path, _ = _completion_video_asset(
            workspace, receipt.get("video"), "historical Ark completion.video"
        )
        last_frame_path, _ = _completion_image_asset(
            workspace, receipt.get("last_frame"), "historical Ark completion.last_frame"
        )
        if (
            video_path.parent != receipt_path.parent
            or last_frame_path.parent != receipt_path.parent
        ):
            raise FreshTargetError(
                "historical Ark completion actual media is outside its governed output directory"
            )
        actual_media = _completion_media_probe(
            video_path,
            last_frame_path,
            receipt["last_frame"]["mime_type"],
            video_sha256=receipt["video"]["sha256"],
            video_size_bytes=receipt["video"]["size_bytes"],
            last_frame_sha256=receipt["last_frame"]["sha256"],
            last_frame_size_bytes=receipt["last_frame"]["size_bytes"],
            deadline=media_deadline,
        )
        _assert_completion_media_qc(
            receipt,
            actual_media,
            governed_duration_seconds,
            "historical Ark completion",
        )


@contextmanager
def _walk_owned_files(
    root: Path,
    workspace: Path,
    label: str,
    *,
    exact_name: str | None = None,
    suffix: str | None = None,
    deadline: float | None = None,
) -> Iterable[list[Path]]:
    if (exact_name is None) == (suffix is None):
        raise FreshTargetError(f"{label} traversal selector is invalid")
    bounded_deadline = _authority_deadline(f"{label} traversal") if deadline is None else deadline
    ancestors = _ancestor_identity(root, label)
    try:
        root.relative_to(workspace)
        before = root.lstat()
        workspace_info = workspace.lstat()
    except (OSError, ValueError) as exc:
        raise FreshTargetError(f"{label} root is unavailable or outside workspace") from exc
    if (
        stat.S_ISLNK(before.st_mode)
        or not stat.S_ISDIR(before.st_mode)
        or stat.S_ISLNK(workspace_info.st_mode)
        or not stat.S_ISDIR(workspace_info.st_mode)
        or before.st_uid != workspace_info.st_uid
        or before.st_mode & 0o022
    ):
        raise FreshTargetError(
            f"{label} root must be an owned, non-writable, non-symlink directory"
        )
    flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    root_fd = os.open(root, flags)
    root_snapshot: tuple[int, int, int, int, int]
    try:
        opened = os.fstat(root_fd)
        if (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino):
            raise FreshTargetError(f"{label} root identity changed before traversal")
        root_snapshot = (
            opened.st_dev,
            opened.st_ino,
            opened.st_mode,
            opened.st_mtime_ns,
            opened.st_ctime_ns,
        )

        def scan_tree() -> tuple[list[Path], tuple[tuple[Any, ...], ...]]:
            scan_root_fd = os.open(".", flags, dir_fd=root_fd)
            stack: list[tuple[Path, int, int]] = [(root, scan_root_fd, 0)]
            result: list[Path] = []
            manifest: list[tuple[Any, ...]] = []
            entries_seen = 0
            files_seen = 0
            try:
                while stack:
                    directory, directory_fd, depth = stack.pop()
                    try:
                        _remaining_media_timeout(
                            bounded_deadline, 1, f"{label} traversal"
                        )
                        directory_before = os.fstat(directory_fd)
                        entries: list[tuple[str, os.stat_result]] = []
                        with os.scandir(directory_fd) as iterator:
                            for entry in iterator:
                                _remaining_media_timeout(
                                    bounded_deadline, 1, f"{label} traversal"
                                )
                                entries_seen += 1
                                if entries_seen >= MAX_WORKSPACE_WALK_ENTRIES:
                                    raise FreshTargetError(
                                        f"{label} traversal entry cap exceeded"
                                    )
                                if (
                                    entry.name in {"", ".", ".."}
                                    or "/" in entry.name
                                    or "\0" in entry.name
                                ):
                                    raise FreshTargetError(
                                        f"{label} traversal found an unsafe entry name"
                                    )
                                entries.append((
                                    entry.name,
                                    entry.stat(follow_symlinks=False),
                                ))
                        for entry_name, info in sorted(entries, key=lambda item: item[0]):
                            _remaining_media_timeout(
                                bounded_deadline, 1, f"{label} traversal"
                            )
                            path = directory / entry_name
                            relative = path.relative_to(root).as_posix()
                            manifest.append((
                                relative,
                                info.st_dev,
                                info.st_ino,
                                info.st_mode,
                                info.st_size,
                                info.st_mtime_ns,
                                info.st_ctime_ns,
                            ))
                            matched = (
                                entry_name == exact_name
                                if exact_name is not None
                                else entry_name.endswith(str(suffix))
                            )
                            if stat.S_ISLNK(info.st_mode):
                                if matched:
                                    raise FreshTargetError(
                                        f"{label} matching file must not be a symlink"
                                    )
                                continue
                            if stat.S_ISDIR(info.st_mode):
                                if depth >= MAX_WORKSPACE_WALK_DEPTH:
                                    raise FreshTargetError(
                                        f"{label} traversal depth cap exceeded"
                                    )
                                child_fd = os.open(entry_name, flags, dir_fd=directory_fd)
                                child = os.fstat(child_fd)
                                if (
                                    not stat.S_ISDIR(child.st_mode)
                                    or (info.st_dev, info.st_ino)
                                    != (child.st_dev, child.st_ino)
                                    or child.st_uid != before.st_uid
                                    or child.st_mode & 0o022
                                ):
                                    os.close(child_fd)
                                    raise FreshTargetError(
                                        f"{label} directory ownership or identity drift"
                                    )
                                stack.append((path, child_fd, depth + 1))
                                continue
                            if not stat.S_ISREG(info.st_mode):
                                if matched:
                                    raise FreshTargetError(
                                        f"{label} matching entry is not a regular file"
                                    )
                                continue
                            files_seen += 1
                            if files_seen >= MAX_WORKSPACE_WALK_FILES:
                                raise FreshTargetError(
                                    f"{label} traversal file cap exceeded"
                                )
                            if matched:
                                if info.st_uid != before.st_uid or info.st_mode & 0o022:
                                    raise FreshTargetError(
                                        f"{label} matching file ownership or mode drift"
                                    )
                                result.append(path)
                        directory_after = os.fstat(directory_fd)
                        if (
                            directory_before.st_dev,
                            directory_before.st_ino,
                            directory_before.st_mode,
                            directory_before.st_mtime_ns,
                            directory_before.st_ctime_ns,
                        ) != (
                            directory_after.st_dev,
                            directory_after.st_ino,
                            directory_after.st_mode,
                            directory_after.st_mtime_ns,
                            directory_after.st_ctime_ns,
                        ):
                            raise FreshTargetError(
                                f"{label} directory changed during traversal"
                            )
                    finally:
                        os.close(directory_fd)
                return sorted(result), tuple(sorted(manifest))
            finally:
                for _, descriptor, _ in stack:
                    try:
                        os.close(descriptor)
                    except OSError:
                        pass

        result, manifest = scan_tree()
        try:
            yield result
        finally:
            second_result, second_manifest = scan_tree()
            if result != second_result or manifest != second_manifest:
                raise FreshTargetError(
                    f"{label} tree changed between discovery and complete consumption"
                )
            held_after = os.fstat(root_fd)
            pathname = root.lstat()
            if root_snapshot != (
                held_after.st_dev,
                held_after.st_ino,
                held_after.st_mode,
                held_after.st_mtime_ns,
                held_after.st_ctime_ns,
            ) or (pathname.st_dev, pathname.st_ino) != (before.st_dev, before.st_ino):
                raise FreshTargetError(f"{label} root changed during consumption")
            _assert_ancestor_identity(ancestors, label)
    finally:
        if root_fd >= 0:
            os.close(root_fd)


def _r8_hash_corpus(workspace: Path, predecessor: dict[str, Any], predecessor_manifest: dict[str, Any]) -> set[str]:
    corpus = _all_hex_strings(predecessor) | _all_hex_strings(predecessor_manifest)
    content_path = workspace / "packages" / R8_PACKAGE_ID / "content-package.json"
    content = _load_optional_json_file(content_path)
    if content is None:
        raise FreshTargetError("R8 content-package evidence is missing or invalid")
    corpus.update(_all_hex_strings(content))
    for item in content.get("artifact_integrity", []):
        if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not item["path"].endswith(".json"):
            continue
        try:
            bound = _secure_file(workspace, item["path"], "R8 artifact-integrity JSON")
        except FreshTargetError:
            continue
        value = _load_optional_json_file(bound)
        if value is not None:
            corpus.update(_all_hex_strings(value))
    for root_name in ("approved", "publish-jobs", "publish-records"):
        root = workspace / root_name
        if not root.is_dir() or root.is_symlink():
            continue
        with _walk_owned_files(
            root, workspace, "R8 JSON corpus", suffix=".json"
        ) as paths:
            for path in paths:
                if R8_PACKAGE_ID not in path.as_posix():
                    continue
                value = _load_optional_json_file(path)
                if value is not None:
                    corpus.update(_all_hex_strings(value))
    return corpus


def _previous_generation_and_video_evidence(
    workspace: Path,
    records: Iterable[dict[str, Any]],
    *,
    exclude_completion: Path,
    exclude_submission: Path,
    exclude_approval: Path,
    exclude_rights: Path,
    media_deadline: float | None = None,
) -> tuple[
    set[str], set[str], set[str], set[str], list[tuple[Path, str]],
    set[str], set[str], set[str],
]:
    if media_deadline is None:
        media_deadline = time.monotonic() + MAX_COMPLETION_MEDIA_FLOW_SECONDS
    task_ids: set[str] = set()
    job_digests: set[str] = set()
    generated_shas: set[str] = set()
    qc_shas: set[str] = set()
    prior_videos: list[tuple[Path, str]] = []
    provenance_shas: set[str] = set()
    approval_ids: set[str] = set()
    nonces: set[str] = set()
    consumed_approval_shas: set[str] = set()
    consumed_rights_shas: set[str] = set()
    consumed_approval_references: dict[str, list[tuple[Path, dict[str, Any]]]] = {}
    historical_completions_by_directory: dict[Path, dict[str, Any]] = {}
    historical_submissions_by_directory: dict[Path, dict[str, Any]] = {}
    seen_video_paths: set[Path] = set()
    for record in records:
        try:
            manifest, manifest_file, _ = _load_json(workspace, record["manifest_path"], "historical target manifest")
            video = manifest.get("video")
            if isinstance(video, dict) and isinstance(video.get("path"), str):
                path = _secure_file(workspace, video["path"], "historical target video", base=manifest_file.parent)
                if path not in seen_video_paths:
                    prior_videos.append(
                        (
                            path,
                            _hex(
                                video.get("sha256"),
                                "historical target manifest.video.sha256",
                            ),
                        )
                    )
                    seen_video_paths.add(path)
        except FreshTargetError:
            raise FreshTargetError("historical target manifest/video evidence is unreadable")
        match = FRESH_REASON.fullmatch(str(record.get("reason_code", "")))
        if match is None:
            continue
        evidence_path = f"packages/{record['package_id']}/fresh-ready-integrity.json"
        evidence, _, raw = _load_json(workspace, evidence_path, "historical fresh-ready integrity")
        if _sha256_bytes(raw).upper() != match.group(1):
            raise FreshTargetError("historical fresh-ready integrity digest drift")
        completion = evidence.get("generation_completion")
        job = evidence.get("generation_job")
        if not isinstance(completion, dict) or not isinstance(job, dict):
            raise FreshTargetError("historical fresh-ready integrity is structurally invalid")
        task_ids.add(str(completion.get("task_id")))
        job_digests.add(str(job.get("canonical_digest")))
        generated_shas.add(str(completion.get("generated_video_sha256")))
        for name in ("content_qc_report", "packaging_qc_report"):
            binding = evidence.get(name)
            if isinstance(binding, dict):
                qc_shas.add(str(binding.get("sha256")))
        for name in (
            "generation_submission", "generation_paid_approval", "generation_rights_attestation",
        ):
            binding = evidence.get(name)
            if isinstance(binding, dict) and isinstance(binding.get("sha256"), str):
                binding_sha = binding["sha256"]
                provenance_shas.add(binding_sha)
                if HEX64.fullmatch(binding_sha):
                    if name == "generation_paid_approval":
                        consumed_approval_shas.add(binding_sha)
                    elif name == "generation_rights_attestation":
                        consumed_rights_shas.add(binding_sha)

    with _walk_owned_files(
        workspace,
        workspace,
        "historical Ark completion receipt discovery",
        exact_name="ark-completion-receipt.json",
        deadline=media_deadline,
    ) as receipt_paths:
        for receipt_path in receipt_paths:
            if Path(os.path.abspath(receipt_path)) == exclude_completion:
                continue
            relative = receipt_path.relative_to(workspace).as_posix()
            receipt, loaded_path, raw = _load_json(
                workspace, relative, "historical Ark completion receipt"
            )
            approval_digest = _historical_completion_approval_digest(
                receipt, "historical Ark completion receipt"
            )
            if loaded_path != receipt_path:
                raise FreshTargetError("historical Ark completion receipt path drift")
            _completion_image_asset(
                workspace,
                receipt.get("last_frame"),
                "historical Ark completion receipt.last_frame",
            )
            provenance_shas.add(_sha256_bytes(raw))
            provenance_shas.update(_all_hex_strings(receipt))
            approval_ids.add(receipt["approval_id"])
            consumed_approval_shas.add(approval_digest)
            consumed_approval_references.setdefault(approval_digest, []).append(
                (loaded_path, receipt)
            )
            task_ids.add(receipt["task_id"])
            job_digests.add(receipt["job_digest"])
            generated_shas.add(receipt["video"]["sha256"])
            historical_completions_by_directory[receipt_path.parent] = receipt

    with _walk_owned_files(
        workspace,
        workspace,
        "historical Ark submission receipt discovery",
        exact_name="ark-submission-receipt.json",
        deadline=media_deadline,
    ) as receipt_paths:
        for receipt_path in receipt_paths:
            if Path(os.path.abspath(receipt_path)) == exclude_submission:
                continue
            relative = receipt_path.relative_to(workspace).as_posix()
            receipt, loaded_path, raw = _load_json(
                workspace, relative, "historical Ark submission receipt"
            )
            approval_digest = _historical_submission_approval_digest(
                receipt, "historical Ark submission receipt"
            )
            if loaded_path != receipt_path:
                raise FreshTargetError("historical Ark submission receipt path drift")
            provenance_shas.add(_sha256_bytes(raw))
            provenance_shas.update(_all_hex_strings(receipt))
            approval_ids.add(receipt["approval_id"])
            consumed_approval_shas.add(approval_digest)
            consumed_approval_references.setdefault(approval_digest, []).append(
                (loaded_path, receipt)
            )
            task_ids.add(receipt["task_id"])
            job_digests.add(receipt["job_digest"])
            historical_submissions_by_directory[receipt_path.parent] = receipt

    paired_fields = (
        "approval_id", "approval_digest", "job_id", "job_digest", "provider", "task_id",
        "local_authorization_threshold_cny",
    )
    for directory in historical_completions_by_directory.keys() & historical_submissions_by_directory.keys():
        completion = historical_completions_by_directory[directory]
        submission = historical_submissions_by_directory[directory]
        if any(
            not _same_typed_scalar(completion[field], submission[field])
            for field in paired_fields
        ):
            raise FreshTargetError(
                "historical Ark submission/completion receipt pair binding is inconsistent"
            )

    approval_paths_by_sha: dict[str, list[Path]] = {
        digest: [] for digest in consumed_approval_shas
    }
    approved_root = workspace / "approved"
    if approved_root.is_dir() and not approved_root.is_symlink():
        with _walk_owned_files(
            approved_root,
            workspace,
            "historical Ark paid approval discovery",
            suffix=".json",
            deadline=media_deadline,
        ) as approval_paths:
            for approval_path in approval_paths:
                if approval_path.is_symlink():
                    raise FreshTargetError(
                        "historical Ark paid approval must not be a symlink"
                    )
                if not approval_path.is_file():
                    continue
                approval_sha = _sha256_file(approval_path)
                if approval_sha in approval_paths_by_sha:
                    approval_paths_by_sha[approval_sha].append(approval_path)
                if approval_path.resolve(strict=False) == exclude_approval:
                    continue
                value = _load_optional_json_file(approval_path)
                if value is None or value.get("schema_version") != "ark-paid-approval.v1":
                    continue
                # Every approval keeps globally unique identity and exact-file reuse
                # protection.  Its rights/human provenance becomes historical only
                # after a registered target or an actual submission/completion binds
                # this exact approval digest.  A never-consumed approval must not
                # poison a later approval that legitimately reuses durable rights.
                provenance_shas.add(approval_sha)
                approval_ids.add(str(value.get("approval_id")))
                nonces.add(str(value.get("nonce")))

    for approval_sha, matching_paths in approval_paths_by_sha.items():
        if len(matching_paths) != 1:
            raise FreshTargetError(
                "historical consumed Ark paid approval must resolve to exactly one regular approval file"
            )
        value, approval_profile = _load_consumed_paid_approval(
            workspace, matching_paths[0], approval_sha
        )
        _bind_consumed_paid_approval_references(
            workspace,
            approval_sha,
            value,
            approval_profile,
            consumed_approval_references.get(approval_sha, []),
            media_deadline,
        )
        provenance_shas.update(_all_hex_strings(value))
        consumed_rights_shas.add(value["rights_sha256"])

    with _walk_owned_files(
        workspace,
        workspace,
        "historical Ark rights discovery",
        exact_name="rights-attestation.json",
        deadline=media_deadline,
    ) as rights_paths:
        for rights_path in rights_paths:
            if rights_path.resolve(strict=False) == exclude_rights:
                continue
            if rights_path.is_symlink():
                raise FreshTargetError(
                    "historical Ark rights attestation must not be a symlink"
                )
            value = _load_optional_json_file(rights_path)
            if value is None:
                raise FreshTargetError(
                    "historical Ark rights attestation is unreadable"
                )
            rights_sha = _sha256_file(rights_path)
            if rights_sha in consumed_rights_shas:
                provenance_shas.add(rights_sha)
                provenance_shas.update(_all_hex_strings(value))
    return (
        task_ids, job_digests, generated_shas, qc_shas, prior_videos,
        provenance_shas, approval_ids, nonces,
    )


def _open_held_ledger_file(
    path: Path,
    label: str,
    deadline: float,
    *,
    allow_empty: bool,
) -> tuple[int, dict[str, Any]]:
    ancestors = _ancestor_identity(path, label)
    try:
        before = path.lstat()
        fd = os.open(path, _governed_read_only_flags())
    except OSError as exc:
        raise FreshTargetError(f"{label} cannot be held read-only") from exc
    try:
        opened = os.fstat(fd)
        if (
            stat.S_ISLNK(before.st_mode)
            or not stat.S_ISREG(opened.st_mode)
            or (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino)
            or opened.st_size > 1024 * 1024 * 1024
            or (opened.st_size == 0 and not allow_empty)
        ):
            raise FreshTargetError(f"{label} held descriptor envelope drift")
        snapshot = {
            "path": str(path),
            "dev": opened.st_dev,
            "ino": opened.st_ino,
            "size": opened.st_size,
            "mode": opened.st_mode,
            "mtime_ns": opened.st_mtime_ns,
            "ctime_ns": opened.st_ctime_ns,
            "sha256": _bounded_media_hash_fd(fd, opened.st_size, label, deadline),
            "ancestors": ancestors,
        }
        return fd, snapshot
    except BaseException:
        os.close(fd)
        raise


def _assert_held_ledger_file(
    fd: int, snapshot: dict[str, Any], label: str, deadline: float
) -> None:
    path = Path(str(snapshot["path"]))
    try:
        opened = os.fstat(fd)
        pathname = path.lstat()
    except OSError as exc:
        raise FreshTargetError(f"{label} disappeared during ledger inspection") from exc
    actual = {
        "dev": opened.st_dev,
        "ino": opened.st_ino,
        "size": opened.st_size,
        "mode": opened.st_mode,
        "mtime_ns": opened.st_mtime_ns,
        "ctime_ns": opened.st_ctime_ns,
    }
    if (
        (pathname.st_dev, pathname.st_ino) != (opened.st_dev, opened.st_ino)
        or any(snapshot.get(key) != value for key, value in actual.items())
        or _bounded_media_hash_fd(fd, opened.st_size, label, deadline) != snapshot.get("sha256")
    ):
        raise FreshTargetError(f"{label} changed during ledger inspection")
    _assert_ancestor_identity(snapshot["ancestors"], label)


def _held_ledger_sidecar(
    path: Path, label: str, deadline: float
) -> tuple[int, dict[str, Any]] | tuple[None, dict[str, Any]]:
    ancestors = _ancestor_identity(path, label)
    parent_fd = -1
    try:
        parent_before = path.parent.lstat()
        parent_fd = os.open(
            path.parent,
            os.O_RDONLY
            | getattr(os, "O_DIRECTORY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_CLOEXEC", 0),
        )
        parent_opened = os.fstat(parent_fd)
        if (
            stat.S_ISLNK(parent_before.st_mode)
            or not stat.S_ISDIR(parent_opened.st_mode)
            or (parent_before.st_dev, parent_before.st_ino)
            != (parent_opened.st_dev, parent_opened.st_ino)
            or parent_opened.st_uid != os.getuid()
            or parent_opened.st_mode & 0o022
        ):
            raise FreshTargetError(f"{label} parent authority drift")
        try:
            os.stat(path.name, dir_fd=parent_fd, follow_symlinks=False)
        except FileNotFoundError:
            snapshot = {
                "path": str(path),
                "absent": True,
                "parent_fd": parent_fd,
                "parent_path": str(path.parent),
                "parent": {
                    "dev": parent_opened.st_dev,
                    "ino": parent_opened.st_ino,
                    "mode": parent_opened.st_mode,
                    "mtime_ns": parent_opened.st_mtime_ns,
                    "ctime_ns": parent_opened.st_ctime_ns,
                },
                "ancestors": ancestors,
            }
            parent_fd = -1
            return None, snapshot
    finally:
        if parent_fd >= 0:
            os.close(parent_fd)
    return _open_held_ledger_file(path, label, deadline, allow_empty=True)


def _assert_absent_ledger_sidecar(snapshot: dict[str, Any], label: str) -> None:
    if snapshot.get("absent") is not True:
        return
    path = Path(str(snapshot["path"]))
    parent_fd = snapshot.get("parent_fd")
    parent_expected = snapshot.get("parent")
    if (
        type(parent_fd) is not int
        or parent_fd < 0
        or not isinstance(parent_expected, dict)
        or set(parent_expected)
        != {"dev", "ino", "mode", "mtime_ns", "ctime_ns"}
    ):
        raise FreshTargetError(f"{label} absence snapshot is invalid")
    try:
        try:
            os.stat(path.name, dir_fd=parent_fd, follow_symlinks=False)
        except FileNotFoundError:
            parent_after = os.fstat(parent_fd)
            parent_path = Path(str(snapshot["parent_path"])).lstat()
            if any(
                parent_expected.get(key) != value
                for key, value in {
                    "dev": parent_after.st_dev,
                    "ino": parent_after.st_ino,
                    "mode": parent_after.st_mode,
                    "mtime_ns": parent_after.st_mtime_ns,
                    "ctime_ns": parent_after.st_ctime_ns,
                }.items()
            ) or (parent_path.st_dev, parent_path.st_ino) != (
                parent_after.st_dev,
                parent_after.st_ino,
            ):
                raise FreshTargetError(
                    f"{label} parent changed while absence was held"
                )
            _assert_ancestor_identity(snapshot["ancestors"], label)
            return
        raise FreshTargetError(f"{label} appeared during ledger inspection")
    except FreshTargetError:
        raise
    except OSError as exc:
        raise FreshTargetError(f"{label} absence could not be proven") from exc


def _inspect_ledgers(
    publish_ledger: Path,
    generation_ledger: Path,
    rights_authority_ledger: Path,
    input_value: dict[str, Any],
    deadline: float,
) -> dict[str, Any]:
    original_paths = [publish_ledger, generation_ledger, rights_authority_ledger]
    names = ["publish", "generation", "rights"]
    held_main: list[tuple[int, dict[str, Any]]] = []
    held_sidecars: list[tuple[int | None, dict[str, Any], str]] = []
    snapshots: list[dict[str, Any]] = []
    try:
        for name, path in zip(names, original_paths):
            parent_info = path.parent.lstat()
            file_info = path.lstat()
            if (
                stat.S_IMODE(parent_info.st_mode) != 0o700
                or stat.S_IMODE(file_info.st_mode) != 0o600
                or parent_info.st_uid != os.getuid()
                or file_info.st_uid != os.getuid()
            ):
                raise FreshTargetError(f"{name} ledger must remain owned 0700/0600 authority state")
            main_fd, main_snapshot = _open_held_ledger_file(
                path, f"{name} ledger", deadline, allow_empty=False
            )
            held_main.append((main_fd, main_snapshot))
            for suffix in ("-wal", "-shm"):
                side_fd, side_snapshot = _held_ledger_sidecar(
                    Path(str(path) + suffix), f"{name} ledger{suffix}", deadline
                )
                held_sidecars.append((side_fd, side_snapshot, f"{name} ledger{suffix}"))
                if suffix == "-wal" and side_fd is not None and side_snapshot.get("size") != 0:
                    raise FreshTargetError(f"{name} ledger WAL must be absent or empty for a read-only snapshot")
        response, response_fds = _guardian_rpc(
            "snapshot-ledgers",
            {
                "ledgers": [
                    {"name": name, "size": snapshot["size"], "sha256": snapshot["sha256"]}
                    for name, (_, snapshot) in zip(names, held_main)
                ],
                "deadline": deadline,
            },
            fds=tuple(fd for fd, _ in held_main),
            deadline=deadline,
        )
        if response_fds:
            for fd in response_fds:
                os.close(fd)
            raise FreshTargetError("authority ledger snapshot unexpectedly returned descriptors")
        snapshots_value = response.get("snapshots")
        if (
            not isinstance(snapshots_value, list)
            or len(snapshots_value) != 3
            or [item.get("name") for item in snapshots_value if isinstance(item, dict)] != names
        ):
            raise FreshTargetError("authority ledger snapshot receipt drift")
        snapshots = snapshots_value
        governed_input = dict(input_value)
        governed_input.update({
            "publish_ledger_path": snapshots[0]["path"],
            "generation_ledger_path": snapshots[1]["path"],
            "rights_authority_ledger_path": snapshots[2]["path"],
        })
        helper = Path(__file__).resolve().with_name("inspect_publish_ledgers_readonly.mjs")
        helper_fd, helper_snapshot = _open_pinned_regular_fd(
            helper, LEDGER_HELPER_SHA256, "readonly ledger helper", deadline
        )
        try:
            raw = bytearray()
            offset = 0
            while offset < helper_snapshot["size"]:
                _remaining_media_timeout(deadline, 1, "readonly ledger helper read")
                chunk = os.pread(
                    helper_fd,
                    min(64 * 1024, helper_snapshot["size"] - offset),
                    offset,
                )
                if not chunk:
                    raise FreshTargetError("readonly ledger helper was truncated")
                raw.extend(chunk)
                offset += len(chunk)
            output = _run_json_stdin_module(
                [
                    str(NODE_PATH), "--input-type=module", "-",
                    json.dumps(governed_input, separators=(",", ":")),
                ],
                bytes(raw),
                "readonly ledger inspection",
                deadline=deadline,
            )
            _assert_pinned_regular_fd_stable(
                helper, helper_fd, helper_snapshot, "readonly ledger helper", deadline
            )
        finally:
            os.close(helper_fd)
        for (fd, snapshot), name in zip(held_main, names):
            _assert_held_ledger_file(fd, snapshot, f"{name} ledger", deadline)
        for fd, snapshot, label in held_sidecars:
            if fd is None:
                _assert_absent_ledger_sidecar(snapshot, label)
            else:
                _assert_held_ledger_file(fd, snapshot, label, deadline)
        for item in snapshots:
            raw_snapshot = _anchored_read_bytes(
                Path(item["path"]),
                f"{item['name']} ledger private snapshot",
                maximum_size=1024 * 1024 * 1024,
                deadline=deadline,
            )
            if _sha256_bytes(raw_snapshot) != item.get("sha256") or len(raw_snapshot) != item.get("size"):
                raise FreshTargetError("authority ledger private snapshot changed during Node inspection")
        if output.get("valid") is not True or output.get("ledger_writes") != 0:
            raise FreshTargetError("readonly ledgers did not prove a globally fresh target and succeeded generation")
        output["authority_snapshot"] = {
            "mode": "HELD_WAL_ZERO_PRIVATE_COPY",
            "originals": [
                {key: snapshot[key] for key in ("path", "dev", "ino", "size", "ctime_ns", "sha256")}
                for _, snapshot in held_main
            ],
            "snapshots": [
                {key: item[key] for key in ("name", "dev", "ino", "size", "ctime_ns", "sha256")}
                for item in snapshots
            ],
            "wal_policy": "ABSENT_OR_ZERO_STABLE",
        }
        return output
    finally:
        for fd, _ in held_main:
            try:
                os.close(fd)
            except OSError:
                pass
        for fd, _, _ in held_sidecars:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
        for _, snapshot, _ in held_sidecars:
            parent_fd = snapshot.get("parent_fd")
            if type(parent_fd) is int and parent_fd >= 0:
                try:
                    os.close(parent_fd)
                except OSError:
                    pass
                snapshot["parent_fd"] = -1


def _absolute_db(value: Path, label: str, expected: Path) -> Path:
    if not value.is_absolute():
        raise FreshTargetError(f"{label} must be an explicit absolute path")
    if value != expected:
        raise FreshTargetError(f"{label} must exactly equal the governed production path {expected}")
    if value.is_symlink():
        raise FreshTargetError(f"{label} must not be a symlink")
    try:
        resolved = value.resolve(strict=True)
        info = resolved.stat()
    except OSError as exc:
        raise FreshTargetError(f"{label} is missing") from exc
    if resolved != value or not stat.S_ISREG(info.st_mode):
        raise FreshTargetError(f"{label} must be a canonical regular file")
    return resolved


def _validate_candidate_impl(
    workspace: Path,
    *,
    manifest_path: str,
    content_manifest_path: str,
    integrity_path: str,
    publish_ledger_path: Path,
    generation_ledger_path: Path,
    rights_authority_ledger_path: Path,
    recorded_at: str,
    media_deadline: float,
    verify_existing_ready: bool = False,
    expected_target_id: str | None = None,
) -> dict[str, Any]:
    _assert_pinned_python_runtime(media_deadline)
    terminal = _terminal_module()
    snapshot = terminal._index_snapshot(workspace)
    records: list[dict[str, Any]] = snapshot["records"]
    latest: dict[str, dict[str, Any]] = snapshot["latest"]
    predecessor = latest.get(R8_TARGET_ID)
    if (
        predecessor is None
        or predecessor.get("sequence") != R8_SEQUENCE
        or predecessor.get("state") != R8_STATE
        or predecessor.get("package_id") != R8_PACKAGE_ID
        or predecessor.get("reason_code") != R8_REASON
    ):
        raise FreshTargetError("supersedes is limited to the current effective TERMINAL R8 sequence 2")
    superseded_target_ids = {
        record["supersedes_target_id"]
        for record in records
        if record.get("supersedes_target_id") is not None
    }
    effective_ready = [
        record for record in latest.values()
        if record.get("state") == "READY" and record.get("target_id") not in superseded_target_ids
    ]
    existing_record: dict[str, Any] | None = None
    comparison_records = records
    if verify_existing_ready:
        if not isinstance(expected_target_id, str) or SAFE_ID.fullmatch(expected_target_id) is None:
            raise FreshTargetError("verify-existing-ready requires one safe expected_target_id")
        if len(effective_ready) != 1:
            raise FreshTargetError("verify-existing-ready requires exactly one effective READY target")
        existing_record = effective_ready[0]
        if existing_record.get("target_id") != expected_target_id:
            raise FreshTargetError("effective READY target_id does not match expected_target_id")
        successors = [
            record for record in records
            if record.get("supersedes_target_id") == R8_TARGET_ID
        ]
        if len(successors) != 1 or successors[0] != existing_record:
            raise FreshTargetError("existing READY must be the unique sequence-1 successor of effective TERMINAL R8")
        if (
            existing_record.get("manifest_path") != manifest_path
            or existing_record.get("recorded_at") != recorded_at
        ):
            raise FreshTargetError("existing READY manifest/recorded_at input binding drift")
        comparison_records = [record for record in records if record is not existing_record]
    else:
        if expected_target_id is not None:
            raise FreshTargetError("expected_target_id is only valid with verify-existing-ready")
        if any(record.get("supersedes_target_id") == R8_TARGET_ID for record in records):
            raise FreshTargetError("R8 already has a successor; duplicate successor registration is forbidden")
        if effective_ready:
            raise FreshTargetError("another effective READY target exists; registration would be ambiguous")

    manifest, manifest_file, _ = _load_json(workspace, manifest_path, "publish manifest")
    package_entry_names = _bounded_directory_names(
        manifest_file.parent,
        "publish package",
        deadline=media_deadline,
        maximum_entries=MAX_PACKAGE_DIRECTORY_ENTRIES,
    )
    if any(
        INVALID_MARKER.search(part) for part in manifest_file.relative_to(workspace).parts
    ) or any(INVALID_MARKER.search(name) for name in package_entry_names):
        raise FreshTargetError("publish manifest is marked INVALID_DRAFT or SUPERSEDED")
    manifest_digest = _canonical_digest(manifest)
    package_id = _identifier(manifest.get("package_id"), "manifest.package_id")
    target_id = f"publish-target-{package_id}"
    _identifier(target_id, "derived target_id")
    if existing_record is not None and existing_record.get("target_id") != target_id:
        raise FreshTargetError("existing READY target/package binding drift")
    if any(record["target_id"] == target_id for record in comparison_records):
        raise FreshTargetError("target_id was already used")
    if any(record["package_id"] == package_id for record in comparison_records):
        raise FreshTargetError("package_id was already used")
    if any(record["manifest_digest"] == manifest_digest for record in comparison_records):
        raise FreshTargetError("manifest canonical digest was already used")
    if any(record["manifest_path"] == manifest_path for record in comparison_records):
        raise FreshTargetError("manifest path was already used")

    content_manifest, content_file, content_raw = _load_json(workspace, content_manifest_path, "content manifest")
    expected_content_path = f"packages/{package_id}/content-package.json"
    if content_manifest_path != expected_content_path:
        raise FreshTargetError(f"content manifest must be {expected_content_path}")
    integrity, integrity_file, integrity_raw = _load_json(workspace, integrity_path, "fresh-ready integrity")
    expected_integrity_path = f"packages/{package_id}/fresh-ready-integrity.json"
    if integrity_path != expected_integrity_path:
        raise FreshTargetError(f"fresh-ready integrity must be {expected_integrity_path}")
    _exact_keys(integrity, INTEGRITY_KEYS, "fresh-ready integrity")
    if integrity.get("schema_version") != "fresh-publish-target-integrity.v2" or integrity.get("result") != "PASS":
        raise FreshTargetError("fresh-ready integrity schema/result is invalid")
    if (
        integrity.get("target_id") != target_id
        or integrity.get("package_id") != package_id
        or integrity.get("task_id") != package_id
        or integrity.get("source_run_id") != predecessor.get("source_run_id")
        or integrity.get("supersedes_target_id") != R8_TARGET_ID
    ):
        raise FreshTargetError("fresh-ready integrity task/package/target/lineage-root/supersedes binding drift")
    checks = _exact_keys(integrity.get("checks"), CHECK_KEYS, "fresh-ready integrity.checks")
    if any(checks[key] != "PASS" for key in CHECK_KEYS):
        raise FreshTargetError("every fresh-ready integrity check must be PASS")
    publish_binding = _exact_keys(integrity.get("publish_manifest"), {"path", "canonical_digest"}, "publish_manifest binding")
    if publish_binding != {"path": manifest_path, "canonical_digest": manifest_digest}:
        raise FreshTargetError("fresh-ready integrity publish manifest binding drift")
    content_binding = _exact_keys(integrity.get("content_manifest"), {"path", "sha256"}, "content_manifest binding")
    if content_binding != {"path": content_manifest_path, "sha256": _sha256_bytes(content_raw)}:
        raise FreshTargetError("fresh-ready integrity content manifest binding drift")

    if (
        content_manifest.get("schema_version") != 3
        or content_manifest.get("package_id") != package_id
        or content_manifest.get("status") != "QC_PASSED"
    ):
        raise FreshTargetError("content manifest task/package/status binding drift")
    if content_manifest.get("platforms") != list(PLATFORMS):
        raise FreshTargetError("content manifest must bind the ordered three-platform set")
    if (content_manifest.get("qc") or {}).get("reference_run") != R8_PACKAGE_ID:
        raise FreshTargetError("fresh content QC must explicitly use effective TERMINAL R8 as its reference_run")
    content_video_path = _secure_file(workspace, (content_manifest.get("assets") or {}).get("video"), "content manifest video")
    manifest_video = _asset(
        workspace,
        manifest_file.parent,
        manifest.get("video"),
        "manifest.video",
        verify_digest=False,
    )
    video_path, video_sha = manifest_video
    if content_video_path != video_path:
        raise FreshTargetError("content/publish manifests do not bind the same actual final video")
    if integrity.get("final_video") != {"path": str(video_path.relative_to(workspace)).replace(os.sep, "/"), "sha256": video_sha}:
        raise FreshTargetError("fresh-ready integrity final video binding drift")

    content_qc_file, content_qc_sha = _binding(workspace, integrity.get("content_qc_report"), "content QC report")
    packaging_qc_file, packaging_qc_sha = _binding(workspace, integrity.get("packaging_qc_report"), "packaging QC report")
    tri_content_path, tri_content_sha = _asset(
        workspace,
        manifest_file.parent,
        ((manifest.get("content_gate") or {}).get("machine_content_qc") or {}).get("report"),
        "manifest.content_gate.machine_content_qc.report",
    )
    tri_packaging_path, tri_packaging_sha = _asset(
        workspace,
        manifest_file.parent,
        (manifest.get("packaging_qc") or {}).get("report"),
        "manifest.packaging_qc.report",
    )
    content_qc_declared = _secure_file(workspace, (content_manifest.get("qc") or {}).get("report"), "content manifest QC report")
    if (content_qc_file, content_qc_sha) != (tri_content_path, tri_content_sha) or content_qc_file != content_qc_declared:
        raise FreshTargetError("fresh content QC report is not identically bound by both manifests")
    if (packaging_qc_file, packaging_qc_sha) != (tri_packaging_path, tri_packaging_sha):
        raise FreshTargetError("fresh packaging QC report is not identically bound by the publish manifest")
    for report_path, label in ((content_qc_file, "content QC"), (packaging_qc_file, "packaging QC")):
        try:
            report_text = _anchored_read_bytes(
                report_path, f"{label} report", maximum_size=MAX_JSON_BYTES
            ).decode("utf-8", "strict")
        except (FreshTargetError, UnicodeDecodeError) as exc:
            raise FreshTargetError(f"{label} report must be readable UTF-8") from exc
        if package_id not in report_text:
            raise FreshTargetError(f"{label} report must explicitly bind package_id {package_id}")

    integrity_roles: dict[str, tuple[Path, str]] = {}
    artifact_items = content_manifest.get("artifact_integrity")
    if not isinstance(artifact_items, list) or not artifact_items:
        raise FreshTargetError("content manifest artifact_integrity is missing")
    for offset, item in enumerate(artifact_items):
        if not isinstance(item, dict) or not isinstance(item.get("role"), str):
            raise FreshTargetError(f"artifact_integrity[{offset}] lacks a unique role")
        role = item["role"]
        if role in integrity_roles:
            raise FreshTargetError(f"artifact_integrity role {role!r} is duplicated")
        path = _secure_file(workspace, item.get("path"), f"artifact_integrity[{offset}].path")
        digest = _hex(item.get("sha256"), f"artifact_integrity[{offset}].sha256")
        if role not in {"source_generated_video", "final_video"} and _sha256_file(path) != digest:
            raise FreshTargetError(f"artifact_integrity[{offset}] digest mismatch")
        integrity_roles[role] = (path, digest)
    required_roles = {
        "final_video", "source_generated_video", "content_qc_report",
        "packaging_qc_report", "editing_lineage_report", "source_master_validation_receipt",
    }
    if not required_roles.issubset(integrity_roles):
        raise FreshTargetError(
            "artifact_integrity must bind source_generated_video, final_video, content_qc_report, "
            "packaging_qc_report, editing_lineage_report and source_master_validation_receipt"
        )
    if integrity_roles["final_video"] != (video_path, video_sha):
        raise FreshTargetError("artifact_integrity final_video binding drift")
    if integrity_roles["content_qc_report"] != (content_qc_file, content_qc_sha):
        raise FreshTargetError("artifact_integrity content_qc_report binding drift")
    if integrity_roles["packaging_qc_report"] != (packaging_qc_file, packaging_qc_sha):
        raise FreshTargetError("artifact_integrity packaging_qc_report binding drift")

    content_validation = _run_content_validator(content_file, package_id, media_deadline)
    if any(
        content_validation.get(key) != "PASS"
        for key in (
            "source_master_status", "source_master_mechanical_status",
            "source_master_ocr_status", "source_master_asr_status",
        )
    ) or (
        content_validation.get("source_master_asr_material_mismatches") != 0
        or content_validation.get("source_master_asr_evidence_uncertainties") != 0
        or not isinstance(content_validation.get("source_master_asr_disagreements"), int)
        or isinstance(content_validation.get("source_master_asr_disagreements"), bool)
        or content_validation["source_master_asr_disagreements"] < 0
        or content_validation.get("source_master_asr_alignment_method")
        != "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1"
        or not isinstance(content_validation.get("source_master_asr_alignment_anchor_engine_id"), str)
        or not content_validation["source_master_asr_alignment_anchor_engine_id"]
    ) or content_validation.get("source_master_policy_sha256") != VIDEO_POLICY_SHA256:
        raise FreshTargetError(
            "content validation did not preserve a policy-bound text-free/audio source master PASS"
        )
    content_master = _exact_keys(
        content_manifest.get("source_master_validation"),
        {"source_qc", "receipt", "source_video_sha256"},
        "content manifest.source_master_validation",
    )
    content_source_qc = _exact_keys(
        content_master.get("source_qc"), {"path", "sha256"}, "content manifest.source_master_validation.source_qc"
    )
    content_receipt = _exact_keys(
        content_master.get("receipt"), {"path", "sha256"}, "content manifest.source_master_validation.receipt"
    )
    master_binding = _exact_keys(
        integrity.get("source_master_validation"), SOURCE_MASTER_INTEGRITY_KEYS,
        "fresh-ready integrity.source_master_validation",
    )
    expected_master_binding = {
        "source_qc": content_source_qc,
        "receipt": content_receipt,
        "source_video_sha256": content_master.get("source_video_sha256"),
        "policy_sha256": VIDEO_POLICY_SHA256,
        "evidence_bundle_sha256": content_validation.get("source_master_evidence_bundle_sha256"),
    }
    if master_binding != expected_master_binding:
        raise FreshTargetError("fresh-ready source master/content/policy binding drift")
    source_qc_file, source_qc_sha = _binding(workspace, master_binding.get("source_qc"), "source master source_qc")
    master_receipt_file, master_receipt_sha = _binding(
        workspace, master_binding.get("receipt"), "source master validation receipt"
    )
    source_master_sha = _hex(master_binding.get("source_video_sha256"), "source master video sha256")
    if source_qc_sha != content_validation.get("source_master_source_qc_sha256"):
        raise FreshTargetError("source master source_qc SHA summary binding drift")
    if (
        master_receipt_sha != content_validation.get("source_master_receipt_sha256")
        or source_master_sha != content_validation.get("source_master_video_sha256")
        or integrity_roles["source_master_validation_receipt"] != (master_receipt_file, master_receipt_sha)
        or integrity_roles["source_generated_video"][1] != source_master_sha
    ):
        raise FreshTargetError("source master receipt/video/artifact integrity binding drift")
    policy_path = _secure_file(workspace, VIDEO_POLICY_RELATIVE, "canonical video generation policy")
    if _sha256_file(policy_path) != VIDEO_POLICY_SHA256:
        raise FreshTargetError("canonical video generation policy digest drift")

    predecessor_manifest, _, _ = _load_json(workspace, predecessor["manifest_path"], "R8 predecessor manifest")
    predecessor_platforms = predecessor_manifest.get("platforms")
    if not isinstance(predecessor_platforms, dict) or any(
        not isinstance(predecessor_platforms.get(platform), dict)
        or not isinstance(predecessor_platforms[platform].get("account"), str)
        or not predecessor_platforms[platform]["account"]
        for platform in PLATFORMS
    ):
        raise FreshTargetError("R8 predecessor platform account bindings are structurally invalid")
    predecessor_accounts = {
        platform: predecessor_platforms[platform]["account"] for platform in PLATFORMS
    }
    platforms = manifest.get("platforms")
    if not isinstance(platforms, dict) or tuple(platforms) != PLATFORMS:
        raise FreshTargetError("publish manifest platforms must be the ordered governed set")
    accounts: dict[str, str] = {}
    for platform in PLATFORMS:
        value = platforms[platform]
        if not isinstance(value, dict) or value.get("account") != predecessor_accounts[platform]:
            raise FreshTargetError(f"{platform} account must exactly preserve the governed R8 account binding")
        if value.get("publish_intent") != "NEW" or value.get("replace_target") != "":
            raise FreshTargetError(f"{platform} must use NEW intent with an empty replace_target")
        accounts[platform] = value["account"]

    job_binding = _exact_keys(integrity.get("generation_job"), {"path", "canonical_digest"}, "generation_job binding")
    job, job_file, _ = _load_json(workspace, job_binding.get("path"), "generation job")
    _exact_keys(job, JOB_KEYS, "generation job")
    job_digest = _canonical_digest(job)
    if job_binding.get("canonical_digest") != job_digest:
        raise FreshTargetError("generation job canonical digest mismatch")
    if (
        job.get("schema_version") != "ark-human-video-job.v2"
        or job.get("job_id") != package_id
        or job.get("version") != "V1"
        or job.get("provider") != "volcengine-ark"
    ):
        raise FreshTargetError("generation job schema/task/package/provider binding drift")
    if not isinstance(job.get("topic"), str) or not job["topic"].strip() or len(job["topic"]) > 200:
        raise FreshTargetError("generation job topic must be non-empty bounded text")
    docs = _exact_keys(
        job.get("docs_snapshot"),
        {"index_path", "index_sha256", "captured_at", "runtime_verification_required"},
        "generation job.docs_snapshot",
    )
    _hex(docs.get("index_sha256"), "generation job.docs_snapshot.index_sha256")
    _time(docs.get("captured_at"), "generation job.docs_snapshot.captured_at")
    if docs.get("runtime_verification_required") is not True:
        raise FreshTargetError("generation job must preserve runtime documentation verification")
    character = _exact_keys(
        job.get("character_binding"),
        {
            "character_name", "status_path", "status_sha256", "catalog_revision",
            "required_capabilities", "raw_asset_ids_in_job",
        },
        "generation job.character_binding",
    )
    if (
        not isinstance(character.get("character_name"), str)
        or not character["character_name"].strip()
        or len(character["character_name"]) > 64
        or character.get("required_capabilities") != ["ark_person", "ark_video_voice"]
        or character.get("raw_asset_ids_in_job") is not False
    ):
        raise FreshTargetError("generation job character binding is invalid or not redacted")
    _hex(character.get("status_sha256"), "generation job.character_binding.status_sha256")
    _hex(character.get("catalog_revision"), "generation job.character_binding.catalog_revision")
    policy_binding = _exact_keys(
        job.get("policy_binding"), POLICY_BINDING_KEYS, "generation job.policy_binding"
    )
    if policy_binding != {
        "path": VIDEO_POLICY_RELATIVE,
        "sha256": VIDEO_POLICY_SHA256,
        "schema_version": VIDEO_POLICY_SCHEMA,
        "version": VIDEO_POLICY_VERSION,
    }:
        raise FreshTargetError("generation job must exactly bind the current non-waivable video policy")
    locked_dialogue_binding = _exact_keys(
        job.get("locked_dialogue"), {"path", "sha256"}, "generation job.locked_dialogue"
    )
    if locked_dialogue_binding.get("path") != LOCKED_DIALOGUE_RELATIVE:
        raise FreshTargetError(f"generation job.locked_dialogue.path must equal {LOCKED_DIALOGUE_RELATIVE}")
    locked_dialogue_path, locked_dialogue_sha = _asset(
        workspace, job_file.parent, locked_dialogue_binding, "generation job.locked_dialogue"
    )
    locked_dialogue, _, _ = _load_json(
        workspace,
        str(locked_dialogue_path.relative_to(workspace)).replace(os.sep, "/"),
        "generation locked dialogue",
    )
    _exact_keys(locked_dialogue, LOCKED_DIALOGUE_KEYS, "generation locked dialogue")
    if (
        locked_dialogue.get("schema_version") != "locked-dialogue.v1"
        or locked_dialogue.get("job_id") != package_id
        or locked_dialogue.get("version") != job.get("version")
        or not isinstance(locked_dialogue.get("lines"), list)
        or not locked_dialogue["lines"]
    ):
        raise FreshTargetError("generation locked dialogue schema/job/version/lines binding drift")
    dialogue_line_ids: set[str] = set()
    previous_end = -1
    for offset, line in enumerate(locked_dialogue["lines"]):
        _exact_keys(line, LOCKED_DIALOGUE_LINE_KEYS, f"generation locked dialogue.lines[{offset}]")
        line_id = line.get("line_id")
        start_ms = line.get("start_ms")
        end_ms = line.get("end_ms")
        if (
            not isinstance(line_id, str)
            or SAFE_LINE_ID.fullmatch(line_id) is None
            or line_id in dialogue_line_ids
            or not isinstance(start_ms, int)
            or isinstance(start_ms, bool)
            or not isinstance(end_ms, int)
            or isinstance(end_ms, bool)
            or start_ms < 0
            or end_ms <= start_ms
            or start_ms < previous_end
            or not isinstance(line.get("expected_text"), str)
            or not line["expected_text"].strip()
        ):
            raise FreshTargetError("generation locked dialogue lines must be unique, ordered and non-empty")
        dialogue_line_ids.add(line_id)
        previous_end = end_ms
    prompt = _exact_keys(job.get("prompt"), {"path", "sha256"}, "generation job.prompt")
    _safe_relative(prompt.get("path"), "generation job.prompt.path")
    _hex(prompt.get("sha256"), "generation job.prompt.sha256")
    settings = job.get("settings")
    if (
        not isinstance(settings, dict)
        or set(settings) != {
            "model", "resolution", "ratio", "duration_seconds", "fps_assumption",
            "generate_audio", "return_last_frame", "output_format", "watermark",
        }
        or settings.get("model") != EXPECTED_MODEL
        or settings.get("duration_seconds") != 15
        or settings.get("resolution") != "720p"
        or settings.get("ratio") != "9:16"
        or settings.get("fps_assumption") != 24
        or settings.get("generate_audio") is not True
        or settings.get("return_last_frame") is not True
        or settings.get("output_format") != "mp4"
        or settings.get("watermark") is not False
    ):
        raise FreshTargetError(
            f"generation job must use exactly {EXPECTED_MODEL} for a governed 15-second 720p/9:16 task"
        )
    cost = _exact_keys(
        job.get("cost"),
        {
            "currency", "unit_price_per_million_tokens", "estimated_completion_tokens",
            "estimated_amount", "max_amount", "actual_by_usage", "approval_required",
        },
        "generation job.cost",
    )
    if cost != {
        "currency": "CNY",
        "unit_price_per_million_tokens": SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS,
        "estimated_completion_tokens": 324000,
        "estimated_amount": 14.904,
        "max_amount": SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY,
        "actual_by_usage": True,
        "approval_required": True,
    }:
        raise FreshTargetError("generation job cost is not the exact governed Seedance 2.0/15s profile")
    if _exact_keys(job.get("approval"), {"status", "approval_id"}, "generation job.approval") != {
        "status": "PENDING", "approval_id": None,
    }:
        raise FreshTargetError("generation job must remain immutable PENDING; approval belongs in a separate file")
    if _exact_keys(
        job.get("retry"),
        {"max_paid_submissions", "automatic_post_retry", "poll_get_retry", "reuse_successful_task"},
        "generation job.retry",
    ) != {
        "max_paid_submissions": 1,
        "automatic_post_retry": False,
        "poll_get_retry": True,
        "reuse_successful_task": True,
    }:
        raise FreshTargetError("generation job retry policy must allow one paid POST and no automatic POST retry")
    output_directory = _secure_directory(
        workspace, job.get("output_dir"), "generation job.output_dir", base=job_file.parent
    )
    output_dir = str(output_directory.relative_to(workspace)).replace(os.sep, "/")
    _assert_no_sensitive(job, "generation job")

    rights_reference = _exact_keys(
        job.get("rights_attestation"), {"path", "sha256", "status"},
        "generation job.rights_attestation",
    )
    rights_from_job = _secure_file(
        workspace, rights_reference.get("path"), "generation job.rights_attestation.path", base=job_file.parent
    )
    rights_sha = _hex(rights_reference.get("sha256"), "generation job.rights_attestation.sha256")
    if rights_reference.get("status") != "CONFIRMED" or _sha256_file(rights_from_job) != rights_sha:
        raise FreshTargetError("generation job rights attestation is not exact, hash-bound and CONFIRMED")
    rights_file, bound_rights_sha = _binding(
        workspace, integrity.get("generation_rights_attestation"), "generation rights attestation"
    )
    if (rights_file, bound_rights_sha) != (rights_from_job, rights_sha):
        raise FreshTargetError("generation rights attestation integrity/job binding drift")
    rights, _, _ = _load_json(
        workspace, str(rights_file.relative_to(workspace)).replace(os.sep, "/"),
        "generation rights attestation",
    )
    _exact_keys(rights, RIGHTS_KEYS, "generation rights attestation")
    expected_rights_text = _expected_rights_authorization_text(
        package_id, "V1", character["character_name"]
    )
    rights_authorization_sha = _sha256_bytes(expected_rights_text.encode("utf-8"))
    locked_rights_text = _locked_human_text(
        rights.get("authorization_text"), "generation rights authorization_text"
    )
    if (
        rights.get("schema_version") != "ark-human-video-rights.v2"
        or rights.get("task_id") != package_id
        or rights.get("version") != "V1"
        or rights.get("character_name") != character.get("character_name")
        or rights.get("source") != "dsh_host_current_turn_direct_human"
        or rights.get("approval_channel") != ARK_RIGHTS_CHANNEL
        or rights.get("authorization_sha256") != rights_authorization_sha
        or locked_rights_text != expected_rights_text
        or rights.get("authorization_text") != locked_rights_text
        or rights.get("commercial_generation_and_publish_rights_confirmed") is not True
        or rights.get("voice_sample_use_confirmed") is not True
        or rights.get("do_not_generalize") is not True
    ):
        raise FreshTargetError("generation rights attestation is not the exact Host current-turn task binding")
    _hex(rights.get("human_message_id_sha256"), "generation rights.human_message_id_sha256")
    if (
        not isinstance(rights.get("human_turn"), int)
        or isinstance(rights.get("human_turn"), bool)
        or rights["human_turn"] < 0
    ):
        raise FreshTargetError("generation rights.human_turn must be a non-negative integer")
    _assert_no_sensitive(rights, "generation rights attestation")

    approval_file, approval_sha = _binding(
        workspace, integrity.get("generation_paid_approval"), "generation paid approval"
    )
    try:
        approval_file.relative_to(workspace / "approved")
    except ValueError as exc:
        raise FreshTargetError("generation paid approval must be inside the governed approved directory") from exc
    approval, _, approval_raw = _load_json(
        workspace, str(approval_file.relative_to(workspace)).replace(os.sep, "/"), "generation paid approval"
    )
    _exact_keys(approval, PAID_APPROVAL_KEYS, "generation paid approval")
    if approval_sha != _sha256_bytes(approval_raw):
        raise FreshTargetError("generation paid approval digest drift")
    approval_id = _identifier(approval.get("approval_id"), "generation paid approval.approval_id")
    expected_approval_text = _expected_paid_authorization_text(package_id, job_digest)
    locked_approval_text = _locked_human_text(
        approval.get("authorization_text"), "generation paid approval.authorization_text"
    )
    if (
        approval_id != f"ark-paid-{job_digest[:32]}"
        or approval.get("schema_version") != "ark-paid-approval.v1"
        or approval.get("job_id") != package_id
        or approval.get("job_path") != str(job_file.relative_to(workspace)).replace(os.sep, "/")
        or approval.get("job_digest") != job_digest
        or approval.get("character_name") != character.get("character_name")
        or approval.get("character_catalog_revision") != character.get("catalog_revision")
        or approval.get("model") != EXPECTED_MODEL
        or approval.get("resolution") != "720p"
        or approval.get("ratio") != "9:16"
        or approval.get("duration_seconds") != 15
        or approval.get("rights_sha256") != rights_sha
        or approval.get("docs_index_sha256") != docs.get("index_sha256")
        or approval.get("output_dir") != output_dir
        or approval.get("max_amount_cny") != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
        or approval.get("decision") != "APPROVED"
        or approval.get("scope") != "PAID_VIDEO_GENERATION_ONLY"
        or approval.get("source") != "user_explicit_confirmation"
        or locked_approval_text != expected_approval_text
        or approval.get("authorization_text") != locked_approval_text
        or approval.get("price_verified_at") != approval.get("approved_at")
        or approval.get("unit_price_per_million_tokens") != SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS
        or approval.get("pricing_source_url") != ARK_PRICE_URL
        or approval.get("consumption") != "SINGLE_USE"
        or not isinstance(approval.get("nonce"), str)
        or SAFE_NONCE.fullmatch(approval["nonce"]) is None
    ):
        raise FreshTargetError("generation paid approval is not the exact Host task/price/rights SINGLE_USE binding")
    _assert_no_sensitive(approval, "generation paid approval")

    submission_file, submission_sha = _binding(
        workspace, integrity.get("generation_submission"), "generation submission receipt"
    )
    submission, _, submission_raw = _load_json(
        workspace, str(submission_file.relative_to(workspace)).replace(os.sep, "/"),
        "generation submission receipt",
    )
    _exact_keys(submission, SUBMISSION_KEYS, "generation submission receipt")
    if submission_sha != _sha256_bytes(submission_raw):
        raise FreshTargetError("generation submission receipt digest drift")
    governance = _governance_evidence(workspace)
    locked_approval = _locked_human_text(
        approval.get("authorization_text"), "generation paid approval.authorization_text"
    )
    human_authorization_sha = _sha256_bytes(locked_approval.encode("utf-8"))
    if (
        submission.get("schema_version") != "ark-submission-receipt.v1"
        or submission.get("approval_id") != approval_id
        or submission.get("approval_digest") != approval_sha
        or submission.get("job_id") != package_id
        or submission.get("job_digest") != job_digest
        or submission.get("provider") != "volcengine-ark"
        or submission.get("state") != "SUBMITTED"
        or submission.get("http_status") != 200
        or submission.get("outcome_code") != "TASK_ACCEPTED"
        or submission.get("paid_post_attempts") != 1
        or submission.get("automatic_post_retries") != 0
        or submission.get("credential_resolution") != "HOST_RUNTIME_ONLY"
        or submission.get("model_access_verification") != "CREATE_ACCEPTED"
        or submission.get("local_authorization_threshold_cny") != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
        or submission.get("cloud_hard_spend_cap_enforced") is not False
        or submission.get("governance_sha256") != governance["sha256"]
        or submission.get("governance_external_paid_generation_enabled")
        is not governance["external_paid_generation_enabled"]
        or submission.get("authorization_basis") != governance["authorization_basis"]
        or submission.get("approval_channel") != ARK_APPROVAL_CHANNEL
        or submission.get("human_authorized_at") != approval.get("approved_at")
        or submission.get("human_authorization_sha256") != human_authorization_sha
        or submission.get("contains_credentials_or_asset_ids") is not False
    ):
        raise FreshTargetError("generation submission lacks the exact governed current-turn Host authorization binding")
    _hex(submission.get("human_message_id_sha256"), "generation submission.human_message_id_sha256")
    if (
        not isinstance(submission.get("human_turn"), int)
        or isinstance(submission.get("human_turn"), bool)
        or submission["human_turn"] < 0
    ):
        raise FreshTargetError("generation submission.human_turn must be a non-negative integer")
    _assert_no_sensitive(submission, "generation submission receipt")

    completion_binding = _exact_keys(
        integrity.get("generation_completion"),
        {"path", "sha256", "task_id", "generated_video_sha256"},
        "generation_completion binding",
    )
    completion, completion_file, completion_raw = _load_json(workspace, completion_binding.get("path"), "generation completion")
    _exact_keys(completion, COMPLETION_KEYS, "generation completion")
    if completion_binding.get("sha256") != _sha256_bytes(completion_raw):
        raise FreshTargetError("generation completion receipt digest mismatch")
    task_id = _identifier(completion.get("task_id"), "generation completion.task_id")
    if completion_binding.get("task_id") != task_id:
        raise FreshTargetError("generation completion task_id binding drift")
    if (
        completion.get("schema_version") != "ark-generation-completion.v1"
        or completion.get("approval_id") != approval_id
        or completion.get("approval_digest") != approval_sha
        or completion.get("job_id") != package_id
        or completion.get("job_digest") != job_digest
        or completion.get("provider") != "volcengine-ark"
        or completion.get("state") != "SUCCEEDED"
        or completion.get("outcome_code") != "SOURCE_MECHANICAL_QC_PASSED"
        or completion.get("locked_dialogue_sha256") != locked_dialogue_sha
        or completion.get("paid_post_attempts") != 1
        or completion.get("automatic_post_retries") != 0
        or completion.get("contains_credentials_or_asset_ids") is not False
    ):
        raise FreshTargetError("generation completion does not prove one successful, non-retried task")
    _assert_no_sensitive(completion, "generation completion")
    usage = completion.get("usage")
    if not isinstance(usage, dict) or set(usage) != {"completion_tokens", "total_tokens"}:
        raise FreshTargetError("generation completion usage binding is invalid")
    completion_tokens = usage.get("completion_tokens")
    total_tokens = usage.get("total_tokens")
    actual_amount = completion.get("actual_amount_cny")
    if (
        not isinstance(completion_tokens, int)
        or isinstance(completion_tokens, bool)
        or completion_tokens <= 0
        or not isinstance(total_tokens, int)
        or isinstance(total_tokens, bool)
        or total_tokens < completion_tokens
        or not isinstance(actual_amount, (int, float))
        or isinstance(actual_amount, bool)
        or float(actual_amount) != round(
            completion_tokens * SEEDANCE20_UNIT_PRICE_CNY_PER_MILLION_TOKENS / 1_000_000, 6
        )
        or completion.get("max_amount_cny") != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
        or completion.get("local_authorization_threshold_cny") != SEEDANCE20_LOCAL_AUTHORIZATION_THRESHOLD_CNY
        or completion.get("cloud_hard_spend_cap_enforced") is not False
        or completion.get("signed_urls_persisted") is not False
    ):
        raise FreshTargetError("generation completion usage/amount/threshold fields are inconsistent")
    generated_path, generated_sha = _completion_video_asset(
        workspace, completion.get("video"), "generation completion.video"
    )
    last_frame_path, _ = _completion_image_asset(
        workspace, completion.get("last_frame"), "generation completion.last_frame"
    )
    if completion_binding.get("generated_video_sha256") != generated_sha:
        raise FreshTargetError("generated video SHA binding drift")
    if (
        _identifier(submission.get("task_id"), "generation submission.task_id") != task_id
        or submission_file.name != "ark-submission-receipt.json"
        or submission_file.parent != generated_path.parent
        or completion_file.parent != generated_path.parent
        or last_frame_path.parent != generated_path.parent
        or generated_path.parent != output_directory
    ):
        raise FreshTargetError("generation submission/completion/task/output-directory binding drift")
    generated_qc = completion.get("qc")
    if (
        not isinstance(generated_qc, dict)
        or generated_qc.get("scope") != "SOURCE_MECHANICAL_QC"
        or generated_qc.get("passed") is not True
        or generated_qc.get("probe_passed") is not True
        or generated_qc.get("complete_decode_passed") is not True
        or generated_qc.get("last_frame_decode_passed") is not True
        or generated_qc.get("audio_track_present") is not True
        or generated_qc.get("video_streams") != 1
        or generated_qc.get("audio_streams") != 1
        or generated_qc.get("total_streams") != 2
        or generated_qc.get("stream_types") != ["audio", "video"]
        or generated_qc.get("width") != 720
        or generated_qc.get("height") != 1280
        or not isinstance(generated_qc.get("duration_seconds"), (int, float))
        or not 14.0 <= float(generated_qc["duration_seconds"]) <= 16.0
        or generated_qc.get("errors") != []
    ):
        raise FreshTargetError("generation completion QC is not a clean 15-second 720x1280 PASS")
    _historical_completion_qc(generated_qc, "generation completion.qc", current=True)
    actual_completion_media = _completion_media_probe(
        generated_path,
        last_frame_path,
        completion["last_frame"]["mime_type"],
        video_sha256=completion["video"]["sha256"],
        video_size_bytes=completion["video"]["size_bytes"],
        last_frame_sha256=completion["last_frame"]["sha256"],
        last_frame_size_bytes=completion["last_frame"]["size_bytes"],
        deadline=media_deadline,
    )
    _assert_completion_media_qc(
        completion,
        actual_completion_media,
        settings["duration_seconds"],
        "generation completion",
    )

    claim_binding = integrity.get("generation_output_claim")
    claim_file, claim_sha = _binding(workspace, claim_binding, "generation output claim")
    claim, _, claim_raw = _load_json(
        workspace,
        str(claim_file.relative_to(workspace)).replace(os.sep, "/"),
        "generation output claim",
    )
    _exact_keys(claim, OUTPUT_CLAIM_KEYS, "generation output claim")
    if claim_sha != _sha256_bytes(claim_raw):
        raise FreshTargetError("generation output claim digest drift")
    if (
        claim.get("schema_version") != "ark-output-claim.v1"
        or claim.get("approval_id") != approval_id
        or claim.get("job_id") != package_id
        or claim.get("job_digest") != job_digest
        or claim.get("output_dir") != output_dir
        or claim.get("immutable") is not True
        or claim_file.parent != generated_path.parent
    ):
        raise FreshTargetError("generation output claim/job/completion/output-dir binding drift")
    _assert_no_sensitive(claim, "generation output claim")

    lineage_file, lineage_sha = _binding(
        workspace, integrity.get("editing_lineage_report"), "editing lineage report"
    )
    lineage, _, _ = _load_json(
        workspace,
        str(lineage_file.relative_to(workspace)).replace(os.sep, "/"),
        "editing lineage report",
    )
    _exact_keys(lineage, LINEAGE_KEYS, "editing lineage report")
    source_binding = {"path": str(generated_path.relative_to(workspace)).replace(os.sep, "/"), "sha256": generated_sha}
    final_binding = {"path": str(video_path.relative_to(workspace)).replace(os.sep, "/"), "sha256": video_sha}
    if (
        lineage.get("schema_version") != "video-editing-lineage.v1"
        or lineage.get("package_id") != package_id
        or lineage.get("task_id") != package_id
        or lineage.get("source_video") != source_binding
        or lineage.get("final_video") != final_binding
        or lineage.get("method") != "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1"
        or lineage.get("minimum_bidirectional_match_ratio") != 0.55
        or lineage.get("result") != "PASS"
    ):
        raise FreshTargetError("editing lineage report source/final/method/result binding drift")
    if integrity_roles["source_generated_video"] != (generated_path, generated_sha):
        raise FreshTargetError("artifact_integrity source_generated_video binding drift")
    if integrity_roles["editing_lineage_report"] != (lineage_file, lineage_sha):
        raise FreshTargetError("artifact_integrity editing_lineage_report binding drift")

    full_decode_file, full_decode_sha = _binding(workspace, integrity.get("full_decode_report"), "full decode report")
    full_decode, _, _ = _load_json(
        workspace,
        str(full_decode_file.relative_to(workspace)).replace(os.sep, "/"),
        "full decode report",
    )
    _exact_keys(full_decode, FULL_DECODE_KEYS, "full decode report")
    if (
        full_decode.get("schema_version") != "video-full-decode-report.v1"
        or full_decode.get("package_id") != package_id
        or full_decode.get("task_id") != package_id
        or full_decode.get("video_path") != str(video_path.relative_to(workspace)).replace(os.sep, "/")
        or full_decode.get("video_sha256") != video_sha
        or full_decode.get("exit_code") != 0
        or full_decode.get("stderr") != ""
        or full_decode.get("result") != "PASS"
    ):
        raise FreshTargetError("full decode report binding/result drift")

    recorded = _time(recorded_at, "recorded_at")
    checked = _time(integrity.get("checked_at"), "fresh-ready integrity.checked_at")
    rights_time = _time(rights.get("confirmed_at"), "generation rights.confirmed_at")
    approval_time = _time(approval.get("approved_at"), "generation paid approval.approved_at")
    approval_expiry = _time(approval.get("expires_at"), "generation paid approval.expires_at")
    human_authorized_time = _time(
        submission.get("human_authorized_at"), "generation submission.human_authorized_at"
    )
    submission_time = _time(submission.get("submitted_at"), "generation submission.submitted_at")
    completion_time = _time(completion.get("checked_at"), "generation completion.checked_at")
    claim_time = _time(claim.get("claimed_at"), "generation output claim.claimed_at")
    lineage_time = _time(lineage.get("checked_at"), "editing lineage report.checked_at")
    decode_time = _time(full_decode.get("checked_at"), "full decode report.checked_at")
    predecessor_time = _time(predecessor.get("recorded_at"), "R8 recorded_at")
    now = datetime.now(timezone.utc)
    if not (
        predecessor_time < rights_time < approval_time == human_authorized_time <= claim_time
        <= submission_time <= completion_time <= lineage_time <= decode_time <= checked <= recorded
    ):
        raise FreshTargetError("generation/QC/integrity/registration timestamps are stale or out of order")
    if approval_expiry - approval_time != timedelta(hours=1) or submission_time >= approval_expiry:
        raise FreshTargetError("generation paid approval expiry/current-turn submission binding drift")
    if (
        rights["human_message_id_sha256"] == submission["human_message_id_sha256"]
        or rights["human_turn"] >= submission["human_turn"]
    ):
        raise FreshTargetError("rights confirmation and paid approval must come from distinct ordered human turns")
    _assert_generation_rights_window(rights_time, approval_time, claim_time)
    if recorded > now + timedelta(minutes=5) or recorded < now - timedelta(hours=24):
        raise FreshTargetError("recorded_at must be current within the 24-hour registration window")
    if recorded - checked > timedelta(hours=2):
        raise FreshTargetError("fresh QC/integrity evidence is stale")

    _run_gate_validator(manifest_file, manifest_digest, media_deadline)
    media = _media_qc(
        video_path,
        expected_sha256=video_sha,
        deadline=media_deadline,
    )
    generated_media = _media_qc(
        generated_path,
        expected_sha256=generated_sha,
        expected_size_bytes=completion["video"]["size_bytes"],
        deadline=media_deadline,
    )
    expected_streams = {"video": 1, "audio": 1, "other": 0, "total": 2}
    source_pcm_sha256 = _hex(
        generated_media.get("audio_pcm_sha256"), "generated source audio PCM sha256"
    )
    final_pcm_sha256 = _hex(media.get("audio_pcm_sha256"), "final audio PCM sha256")
    content_audio_lineage = _exact_keys(
        content_validation.get("final_audio_lineage"), FINAL_AUDIO_LINEAGE_KEYS,
        "content validation final_audio_lineage",
    )
    if (
        generated_media.get("stream_counts") != expected_streams
        or media.get("stream_counts") != expected_streams
        or source_pcm_sha256 != final_pcm_sha256
        or content_audio_lineage.get("status") != "PASS"
        or content_audio_lineage.get("method") != AUDIO_PCM_LINEAGE_METHOD
        or content_audio_lineage.get("source_streams") != expected_streams
        or content_audio_lineage.get("final_streams") != expected_streams
        or content_audio_lineage.get("source_pcm_sha256") != source_pcm_sha256
        or content_audio_lineage.get("final_pcm_sha256") != final_pcm_sha256
    ):
        raise FreshTargetError(
            "AUDIO_SCRIPT_MISMATCH: final audio must exactly preserve the locked-dialogue-validated source PCM"
        )
    source_to_final, final_to_source = _bidirectional_lineage(
        generated_media["frame_dhashes"], media["frame_dhashes"]
    )
    if (
        abs(float(generated_media["duration_seconds"]) - float(media["duration_seconds"])) > 1.0
        or source_to_final < 0.55
        or final_to_source < 0.55
    ):
        raise FreshTargetError(
            "final video is not mechanically proven as a time-normalized visual derivative of this generation"
        )

    (
        prior_tasks, prior_jobs, prior_generated, prior_qc, prior_videos,
        prior_provenance, prior_approvals, prior_nonces,
    ) = _previous_generation_and_video_evidence(
        workspace,
        comparison_records,
        exclude_completion=completion_file,
        exclude_submission=submission_file,
        exclude_approval=approval_file,
        exclude_rights=rights_file,
        media_deadline=media_deadline,
    )
    if task_id in prior_tasks or job_digest in prior_jobs or generated_sha in prior_generated:
        raise FreshTargetError("generation task/job/source video was already used; replay is forbidden")
    current_provenance = {
        submission_sha, approval_sha, rights_sha,
        submission["human_message_id_sha256"], submission["human_authorization_sha256"],
        rights["human_message_id_sha256"], rights["authorization_sha256"],
    }
    if (
        current_provenance & prior_provenance
        or approval_id in prior_approvals
        or approval["nonce"] in prior_nonces
    ):
        raise FreshTargetError("generation submission/approval/rights provenance was replayed")
    r8_corpus = _r8_hash_corpus(workspace, predecessor, predecessor_manifest)
    historical_target_shas = {record["video_sha256"] for record in comparison_records}
    if generated_sha in r8_corpus or generated_sha in historical_target_shas:
        raise FreshTargetError("generated source video SHA reuses an R8 claimed/input/output or historical target asset")
    if video_sha in r8_corpus or video_sha in historical_target_shas or video_sha in prior_generated:
        raise FreshTargetError("final video SHA reuses an R8 claimed/input/output or historical asset")
    if content_qc_sha in r8_corpus or packaging_qc_sha in r8_corpus or content_qc_sha in prior_qc or packaging_qc_sha in prior_qc:
        raise FreshTargetError("content or packaging QC report was replayed from an older target")
    for prior_video, prior_video_sha in prior_videos:
        prior_media = _media_qc(
            prior_video,
            expected_sha256=prior_video_sha,
            deadline=media_deadline,
        )
        if _too_visually_similar(media["frame_dhashes"], prior_media["frame_dhashes"]):
            raise FreshTargetError("final video is perceptually equivalent to a historical target (remux/transcode blocked)")

    publish_ledger = _absolute_db(publish_ledger_path, "publish ledger", PUBLISH_LEDGER_PATH)
    generation_ledger = _absolute_db(
        generation_ledger_path,
        "generation ledger",
        workspace / GENERATION_LEDGER_RELATIVE,
    )
    rights_authority_ledger = _absolute_db(
        rights_authority_ledger_path,
        "rights authority ledger",
        RIGHTS_AUTHORITY_LEDGER_PATH,
    )
    ledger = _inspect_ledgers(
        publish_ledger,
        generation_ledger,
        rights_authority_ledger,
        {
            "publish_ledger_path": str(publish_ledger),
            "generation_ledger_path": str(generation_ledger),
            "rights_authority_ledger_path": str(rights_authority_ledger),
            "target_id": target_id,
            "package_id": package_id,
            "manifest_digest": manifest_digest,
            "video_sha256": video_sha,
            "platform_accounts": accounts,
            "approval_id": completion["approval_id"],
            "job_id": package_id,
            "job_digest": job_digest,
            "output_dir": output_dir,
            "task_id": task_id,
            "rights_path": str(rights_file.relative_to(workspace)).replace(os.sep, "/"),
            "rights_sha256": rights_sha,
            "rights_version": rights["version"],
            "rights_character_name": rights["character_name"],
            "rights_authorization_sha256": rights["authorization_sha256"],
            "rights_human_message_id_sha256": rights["human_message_id_sha256"],
            "rights_human_turn": rights["human_turn"],
            "rights_confirmed_at": rights["confirmed_at"],
        },
        media_deadline,
    )
    generation_snapshot = ledger.get("generation")
    if not isinstance(generation_snapshot, dict):
        raise FreshTargetError("generation ledger snapshot is missing")
    ledger_created = _time(generation_snapshot.get("created_at"), "generation ledger.created_at")
    ledger_updated = _time(generation_snapshot.get("updated_at"), "generation ledger.updated_at")
    if not approval_time <= ledger_created <= claim_time or ledger_updated != completion_time:
        raise FreshTargetError("generation ledger timestamps do not bind this current approval/claim/completion chain")

    integrity_sha = _sha256_bytes(integrity_raw)
    record = {
        "schema_version": "publish-target.v1",
        "target_id": target_id,
        "sequence": 1,
        "state": "READY",
        "package_id": package_id,
        "manifest_path": manifest_path,
        "manifest_digest": manifest_digest,
        "video_sha256": video_sha,
        "source_run_id": predecessor["source_run_id"],
        "supersedes_target_id": R8_TARGET_ID,
        "recorded_at": recorded_at,
        "reason_code": f"FRESH_SOURCE_MASTER_QC_READY_{integrity_sha.upper()}",
    }
    record_sha256 = _canonical_digest(record)
    if existing_record is None:
        prospective_line = (json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        terminal._validate_index_bytes(snapshot["raw"] + prospective_line)
    elif existing_record != record:
        raise FreshTargetError("existing READY record does not exactly reproduce the mechanically validated candidate")
    result = {
        "schema_version": "fresh-publish-target-validation.v1",
        "status": "VALIDATED_PREVIEW" if existing_record is None else "VERIFIED_EXISTING_READY",
        "operation": "REGISTER_FRESH_READY" if existing_record is None else "VERIFY_EXISTING_READY",
        "index_path": TARGET_INDEX.as_posix(),
        "integrity_path": integrity_path,
        "integrity_sha256": integrity_sha,
        "record": record,
        "record_sha256": record_sha256,
        "validation": {
            "content_manifest": "PASS",
            "tri_platform_gate": "PACKAGE_VALID",
            "fresh_qc": "PASS",
            "artifact_integrity": "PASS",
            "source_master_validation": "TEXT_FREE_AND_AUDIO_PASS",
            "full_decode": "PASS",
            "generated_to_final_lineage": {
                "method": "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1",
                "source_to_final": source_to_final,
                "final_to_source": final_to_source,
            },
            "final_audio_lineage": {
                "method": AUDIO_PCM_LINEAGE_METHOD,
                "source_pcm_sha256": source_pcm_sha256,
                "final_pcm_sha256": final_pcm_sha256,
                "source_streams": generated_media["stream_counts"],
                "final_streams": media["stream_counts"],
                "result": "PASS",
            },
            "historical_sha_and_perceptual_dedup": "PASS",
            "publish_ledger": "FRESH",
            "generation_ledger": "SUCCEEDED_BOUND",
            "rights_authority_ledger": "HOST_CURRENT_TURN_BOUND",
        },
        "ledger_snapshot": ledger,
        "platform_calls": 0,
        "host_tool_calls": 0,
        "ledger_reads": 3,
        "ledger_writes": 0,
        "external_writes": 0,
    }
    if existing_record is None:
        result["index_sha256_before"] = snapshot["sha256"]
    else:
        result["index_sha256"] = snapshot["sha256"]
        result["write_performed"] = False
    return result


def validate_candidate(
    workspace: Path,
    *,
    manifest_path: str,
    content_manifest_path: str,
    integrity_path: str,
    publish_ledger_path: Path,
    generation_ledger_path: Path,
    rights_authority_ledger_path: Path,
    recorded_at: str,
    verify_existing_ready: bool = False,
    expected_target_id: str | None = None,
) -> dict[str, Any]:
    media_deadline = time.monotonic() + MAX_COMPLETION_MEDIA_FLOW_SECONDS
    with _tool_guardian_scope(media_deadline):
        _assert_pinned_python_runtime(media_deadline)
        return _validate_candidate_impl(
            workspace,
            manifest_path=manifest_path,
            content_manifest_path=content_manifest_path,
            integrity_path=integrity_path,
            publish_ledger_path=publish_ledger_path,
            generation_ledger_path=generation_ledger_path,
            rights_authority_ledger_path=rights_authority_ledger_path,
            recorded_at=recorded_at,
            media_deadline=media_deadline,
            verify_existing_ready=verify_existing_ready,
            expected_target_id=expected_target_id,
        )


def _workspace(value: Path) -> Path:
    if value.is_symlink():
        raise FreshTargetError("workspace root must not be a symlink")
    resolved = value.expanduser().resolve(strict=True)
    if not resolved.is_dir():
        raise FreshTargetError("workspace root must be a directory")
    return resolved


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--content-manifest", required=True)
    parser.add_argument("--integrity-report", required=True)
    parser.add_argument("--publish-ledger", type=Path, required=True)
    parser.add_argument("--generation-ledger", type=Path, required=True)
    parser.add_argument("--rights-authority-ledger", type=Path, required=True)
    parser.add_argument("--recorded-at", required=True)
    parser.add_argument("--verify-existing-ready", action="store_true")
    parser.add_argument("--expected-target-id")
    args = parser.parse_args(argv)
    try:
        if __name__ == "__main__":
            _assert_isolated_python_runtime()
        if args.verify_existing_ready != (args.expected_target_id is not None):
            raise FreshTargetError(
                "--verify-existing-ready and --expected-target-id must be supplied together"
            )
        result = validate_candidate(
            _workspace(args.workspace_root),
            manifest_path=args.manifest,
            content_manifest_path=args.content_manifest,
            integrity_path=args.integrity_report,
            publish_ledger_path=args.publish_ledger,
            generation_ledger_path=args.generation_ledger,
            rights_authority_ledger_path=args.rights_authority_ledger,
            recorded_at=args.recorded_at,
            verify_existing_ready=args.verify_existing_ready,
            expected_target_id=args.expected_target_id,
        )
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (FreshTargetError, OSError) as exc:
        print(json.dumps({
            "schema_version": "fresh-publish-target-validation.v1",
            "status": "REFUSED",
            "error": str(exc),
            "platform_calls": 0,
            "host_tool_calls": 0,
            "ledger_writes": 0,
            "external_writes": 0,
        }, ensure_ascii=False, sort_keys=True))
        return 2


if __name__ == "__main__":
    sys.exit(main())
