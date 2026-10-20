#!/usr/bin/env python3
"""Read-only, fail-closed validator for a three-platform publishing package.

Schema v2 (tri-platform-package.v2) separates packaging_qc from content_gate.
Human waiver records:
- human-content-qc-waiver.v2 : LOCAL_PACKAGING_ONLY only; never usable for a
  publish exception; findings are checked generically against the bound
  rejection record (verdict membership + optional renamed_or_downgraded).
- human-content-qc-waiver.v3 : LOCAL_PACKAGING_ONLY or PUBLISH_WITH_KNOWN_DEFECTS;
  finding_codes must exactly equal the sorted unique verdict strings extracted
  from the bound rejection JSON; bindings are exactly four keys:
  source_video_sha256 (bound rejection video_sha256), final_video_sha256
  (manifest.video.sha256), machine_qc_report_sha256 (gate report SHA),
  machine_rejection_sha256 (gate rejection SHA). script_sha256/prompt_sha256
  are not accepted: no authoritative manifest fields exist for them.

Content exception (publish stage, v3 PUBLISH_WITH_KNOWN_DEFECTS only):
accepted_finding_codes must be non-empty, sorted, duplicate-free and exactly
equal both the bound rejection verdict codes and the v3 waiver finding_codes;
MODEL_RENDERED_SUBTITLE, GENERATED_MASTER_TEXT_PRESENT, OCR_UNCERTAIN and
AUDIO_SCRIPT_MISMATCH are source-master policy failures and are never waivable;
every entry must first be a non-empty string (object/list/null entries fail
as structured CONTENT_EXCEPTION_CODES, never a traceback); authorization_text
must contain the full package digest, every finding code, explicit acceptance
of publishing with the known defects, SINGLE_USE and no-auto-retry. A v2 LOCAL
waiver always fails CONTENT_EXCEPTION_NOT_APPLICABLE.

one_time_authorization (any approval, not only exceptions): authorized_at must
be timezone-aware, not future beyond 5 minutes skew, not older than 24 hours.
authorization_text is the verbatim current-session human instruction: it must
express an affirmative publish/upload/submit decision and must not contain a
contradictory denial. The user does not need to repeat package digests, account
IDs, AIGC, SINGLE_USE or retry policy. Those values remain exact structured
bindings and machine-enforced execution invariants. This gate only validates
approval materials; the current DSH session/token and live platform
account/dedup state remain the governed Host's responsibility — the gate alone
never completes a publish authorization.

Governance output: governance_config_valid is true when the governance YAML
parsed cleanly (independent of enabled); governance_allows_publish is true
only when config valid AND permissions.publishing.enabled=true; a valid but
disabled governance additionally reports PUBLISHING_DISABLED. --governance and
policy-supplied paths are lstat-checked first: symlinks and non-regular files
are rejected before any canonicalized read.

Legacy v1 manifests fail closed with LEGACY_CONTENT_GATE_UNBOUND.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.util
import json
import os
import re
import stat
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

_DIRECT_ENTRY = __name__ == "__main__"
yaml = None
if not _DIRECT_ENTRY:  # Unit-level pure validator tests do not form authority.
    try:
        import yaml
    except ImportError:  # fail-closed: strict governance parsing is mandatory
        yaml = None


PLATFORMS = ("douyin", "wechat_channels", "kuaishou")
AIGC_DISCLOSURE = "PLATFORM_UI_REQUIRED"
AIGC_AUTHORIZATION_TEXT = "平台UI标注内容由AI生成（PLATFORM_UI_REQUIRED）"
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SENTINEL_ACCOUNTS = {"UNKNOWN", "UNVERIFIED", "TBD", "PENDING", "待核验", "未核验"}
WAIVER_SCOPES = {"LOCAL_PACKAGING_ONLY", "PUBLISH_WITH_KNOWN_DEFECTS", "NONE"}
NON_WAIVABLE_MASTER_FINDINGS = {
    "MODEL_RENDERED_SUBTITLE",
    "GENERATED_MASTER_TEXT_PRESENT",
    "OCR_UNCERTAIN",
    "AUDIO_SCRIPT_MISMATCH",
}
EFFECTIVE_STATES = {"PACKAGED_WITH_WAIVER", "QC_PASSED", "BLOCKED"}
PUBLISH_STATES = {"BLOCKED", "EXCEPTION_APPROVAL_REQUIRED", "READY"}
MACHINE_STATUSES = {"BLOCKED", "PASS"}
HUMAN_PUBLISH_ACTION_RE = re.compile(r"(?:发布|上传|提交)")
HUMAN_TRI_PLATFORM_TARGET = (
    r"(?:(?:三|三个|3个)平台|"
    r"抖音(?:[、，,/／\s]*(?:和|及|与)?[、，,/／\s]*)?(?:微信)?视频号"
    r"(?:[、，,/／\s]*(?:和|及|与)?[、，,/／\s]*)?快手)"
)
HUMAN_PUBLISH_OBJECT = r"(?:这条|这个|该|本次|当前|上述|最终)(?:视频|作品|内容|内容包|发布包)"
HUMAN_DIRECT_TRI_PLATFORM_OBJECT = r"(?:(?:这条|这个|该|本次|当前|上述|最终))?(?:视频|作品|内容包|发布包)"
HUMAN_ACCOUNT_CHECK_SUFFIX = (
    r"(?:[，,、；;]?并(?:请)?(?:核对|核检|检查|验证)(?:一下|一次)?"
    r"(?:(?:当前|本次|这次|三个平台|三平台|抖音、视频号和快手)(?:的)?)?(?:发布)?账号)"
)
HUMAN_PUBLISH_CANONICAL_RE = re.compile(
    r"^(?:"
    r"(?:(?:(?:我)?(?:批准|同意|确认)(?:：|:)?|(?:现在|立即|马上|开始|执行|请|让)(?:：|:)?)"
    r"(?:就)?(?:通过对话(?:框)?(?:方式)?)?(?:(?:让)?(?:百商AI(?:员工)?|新媒体员工|DSH))?(?:现在|立即|马上)?"
    rf"(?:(?:发布|上传|提交){HUMAN_PUBLISH_OBJECT}|(?:把|将){HUMAN_PUBLISH_OBJECT}(?:发布|上传|提交))"
    rf"(?:(?:到|至){HUMAN_TRI_PLATFORM_TARGET})?)"
    r"|"
    r"(?:(?:(?:我)?(?:批准|同意|确认)(?:：|:)?|(?:现在|立即|马上|开始|执行|请|让)(?:：|:)?)"
    r"(?:就)?(?:通过对话(?:框)?(?:方式)?)?(?:(?:让)?(?:百商AI(?:员工)?|新媒体员工|DSH))?(?:现在|立即|马上)?"
    rf"(?:发布|上传|提交){HUMAN_DIRECT_TRI_PLATFORM_OBJECT}(?:到|至){HUMAN_TRI_PLATFORM_TARGET})"
    r"|"
    rf"(?:(?:发布|上传|提交){HUMAN_DIRECT_TRI_PLATFORM_OBJECT}|(?:把|将){HUMAN_DIRECT_TRI_PLATFORM_OBJECT}(?:发布|上传|提交))"
    rf"(?:到|至){HUMAN_TRI_PLATFORM_TARGET}"
    r"|"
    rf"发布(?:到|至){HUMAN_TRI_PLATFORM_TARGET}"
    rf"){HUMAN_ACCOUNT_CHECK_SUFFIX}?$"
)
PLATFORM_STABLE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
HUMAN_PUBLISH_META_EDIT_RE = re.compile(r"(?:修改|更改|调整|更新|设置|配置|制定|改成|改为)")
HUMAN_PUBLISH_META_OBJECT_RE = re.compile(r"(?:规则|策略|流程|审批|批准|授权|机制|方式|文案|代码|合同|指令|卡点|校验|核对)")
HUMAN_PUBLISH_DENIAL_RE = re.compile(
    r"(?:(?:不需要|无需|不能|不可|不应|不准|不批准|不同意|未同意|未批准|尚未批准|没有批准|没有授权|未授权|不授权|不要|不得|禁止|暂不|先不|先别|别|暂缓|暂停|停止|取消|撤销|拒绝|不允许|不包含|不含|不)[^。；，,\n]{0,32}(?:发布|上传|提交)|(?:发布|上传|提交)[^。；，,\n]{0,20}(?:未授权|不授权|禁止|取消|撤销|暂停|暂缓))"
)
HUMAN_PUBLISH_NONCOMMITTAL_RE = re.compile(
    r"(?:怎么|如何|能否|可否|是否|可以[^。；，,\n]{0,8}[吗么]|[吗么呢？?]|考虑|讨论|准备|计划|如果|若|假如|等[^。；，,\n]{0,12}后|确认后|批准后|稍后|以后|之后|再决定|告诉我|说明|示例|例句|例如|比如|举例|假设|引用|原话|这句话|发布失败|上传失败|提交失败|发布了吗|上传了吗|提交了吗)"
)
LOCAL_MAX_STATE = "PACKAGED_WITH_WAIVER / PUBLISH_BLOCKED"
KNOWN_DEFECTS_MAX_STATE = "PACKAGED_WITH_WAIVER / PUBLISH_APPROVAL_REQUIRED"
PYTHON_PATH = Path("/usr/bin/python3")
PYTHON_SHA256 = "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9"
PYTHON_SITE_CONTRACT_SHA256 = "4adf1662132fa55c62308e734b685cccf30cd0a3dbd95f67813f40ae72fea57b"
PYTHON_SITE_LOCK_SHA256 = "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9"
# Resolved at run time from the home folder (no developer path ships); the pinned
# site lock still has to name this exact root, so another layout fails closed.
PYTHON_SITE_ROOT = str(Path.home() / "Library" / "Python" / "3.9" / "lib" / "python" / "site-packages")


class DuplicateKeyError(ValueError):
    pass


class Validation:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []

    def add(self, code: str, path: str, message: str) -> None:
        self.errors.append({"code": code, "path": path, "message": message})


class JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise ValueError(message)


def reject_duplicate_keys(pairs):
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_json(path_value, label, check):
    path = Path(path_value).expanduser().resolve()
    if not path.is_file():
        check.add("INPUT_NOT_FILE", label, "input must be an existing regular file")
        return None, None
    try:
        with path.open("r", encoding="utf-8") as handle:
            value = json.load(handle, object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        check.add("INVALID_JSON", label, str(exc))
        return None, None
    if not isinstance(value, dict):
        check.add("INVALID_JSON_ROOT", label, "JSON root must be an object")
        return None, None
    return value, path


def is_nonempty_string(value):
    return isinstance(value, str) and bool(value.strip())


def validate_human_publish_instruction(value, path, check):
    """Validate human authority without making the user recite machine bindings."""
    if not is_nonempty_string(value):
        check.add("INVALID_AUTHORIZATION_TEXT", path, "must be a non-empty current-session human instruction")
        return False
    text = value.strip()
    if HUMAN_PUBLISH_DENIAL_RE.search(text):
        check.add("HUMAN_INSTRUCTION_DENIES_PUBLISH", path, "human instruction contains an explicit denial or cancellation of publish/upload/submit authority")
        return False
    if HUMAN_PUBLISH_NONCOMMITTAL_RE.search(text):
        check.add("HUMAN_INSTRUCTION_NONCOMMITTAL", path, "a question, plan, condition, future instruction, status report or example is not current publish authority")
        return False
    compact = re.sub(r"\s+", "", text)
    compact = re.sub(r"[。！!]+$", "", compact)
    if HUMAN_PUBLISH_CANONICAL_RE.fullmatch(compact):
        return True
    if HUMAN_PUBLISH_ACTION_RE.search(text) and HUMAN_PUBLISH_META_EDIT_RE.search(text) and HUMAN_PUBLISH_META_OBJECT_RE.search(text):
        check.add("HUMAN_INSTRUCTION_META_ONLY", path, "a rule, policy, workflow or authorization change is not an instruction to publish the current content")
        return False
    check.add("HUMAN_INSTRUCTION_AMBIGUOUS", path, "use one standalone canonical command such as: 现在发布这条视频 / 我批准将这条视频发布到三个平台")
    return False


def has_exact_keys(value, keys, path, check):
    if not isinstance(value, dict):
        check.add("INVALID_OBJECT", path, "must be an object")
        return False
    present = set(value)
    missing = sorted(keys - present)
    extra = sorted(present - keys)
    if missing:
        check.add("MISSING_FIELD", path, f"missing field(s): {', '.join(missing)}")
    if extra:
        check.add("UNKNOWN_FIELD", path, f"unknown field(s): {', '.join(extra)}")
    return not missing and not extra


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_regular_non_symlink_file(path):
    try:
        info = path.lstat()
    except OSError:
        return False
    return stat.S_ISREG(info.st_mode) and not stat.S_ISLNK(info.st_mode)


def resolve_asset_path(value, base):
    resolved = Path(value).expanduser()
    if not resolved.is_absolute():
        resolved = base / resolved
    return resolved


def validate_asset(value, base, path, check):
    if not has_exact_keys(value, {"path", "sha256"}, path, check):
        return None
    asset_path, expected = value["path"], value["sha256"]
    if not is_nonempty_string(asset_path):
        check.add("INVALID_PATH", f"{path}.path", "must be a non-empty string")
        return None
    if not isinstance(expected, str) or not SHA256_RE.fullmatch(expected):
        check.add("INVALID_SHA256", f"{path}.sha256", "must be 64 lowercase hexadecimal characters")
        return None
    resolved = resolve_asset_path(asset_path, base)
    try:
        resolved = resolved.resolve()
    except OSError as exc:
        check.add("ASSET_UNREADABLE", f"{path}.path", str(exc))
        return None
    if not resolved.is_file():
        check.add("ASSET_NOT_FILE", f"{path}.path", "must resolve to an existing regular file")
        return None
    try:
        actual = sha256_file(resolved)
    except OSError as exc:
        check.add("ASSET_UNREADABLE", f"{path}.path", str(exc))
        return None
    if actual != expected:
        check.add("SHA256_MISMATCH", path, "file digest does not match declared sha256")
        return None
    return resolved


def validate_nullable_asset(value, base, path, check):
    if value is None:
        return None
    if not isinstance(value, dict):
        check.add("INVALID_OBJECT", path, "must be null or an asset object")
        return None
    return validate_asset(value, base, path, check)


def copy_content_key(text: str) -> str:
    normalized = text.strip().encode("utf-8")
    return f"content-sha256:{hashlib.sha256(normalized).hexdigest()}"


def validate_copy(value, base, path, check):
    if not isinstance(value, dict):
        check.add("COPY_MUST_BE_OBJECT", path, "must be {inline} or {path, sha256}; shared path strings are forbidden")
        return None
    fields = set(value)
    if fields == {"inline"}:
        if not is_nonempty_string(value["inline"]):
            check.add("INVALID_INLINE_COPY", f"{path}.inline", "must be non-empty text")
            return None
        return copy_content_key(value["inline"])
    if fields == {"path", "sha256"}:
        resolved = validate_asset(value, base, path, check)
        if resolved is None:
            return None
        try:
            raw = resolved.read_bytes()
        except OSError as exc:
            check.add("ASSET_UNREADABLE", f"{path}.path", str(exc))
            return None
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            check.add("COPY_NOT_UTF8", f"{path}.path", "copy file must be valid UTF-8 text")
            return None
        return copy_content_key(text)
    check.add("INVALID_COPY_SHAPE", path, "must contain exactly inline or exactly path and sha256")
    return None


def validate_covers(value, base, path, check):
    variants = {"portrait_3_4", "landscape_4_3"}
    if not has_exact_keys(value, variants, path, check):
        return
    for variant in sorted(variants):
        validate_asset(value[variant], base, f"{path}.{variant}", check)


def parse_time(value):
    if not is_nonempty_string(value):
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def validate_schedule(value, path, check):
    if not is_nonempty_string(value):
        check.add("INVALID_SCHEDULE", path, "must be IMMEDIATE or a timezone-aware ISO timestamp")
        return
    if value == "IMMEDIATE":
        return
    if parse_time(value) is None:
        check.add("INVALID_SCHEDULE", path, "must be IMMEDIATE or a timezone-aware ISO timestamp")


def validate_platform(value, base, path, check, publish_stage):
    expected_fields = {"account", "copy", "covers", "publish_intent", "replace_target", "schedule", "work_match", "aigc_disclosure"}
    if not has_exact_keys(value, expected_fields, path, check):
        return None
    account = value["account"]
    if not isinstance(account, str) or (publish_stage and not account.strip()):
        check.add("INVALID_ACCOUNT", f"{path}.account", "must be a non-empty string for publish stage")
    elif publish_stage:
        normalized_account = account.strip()
        if normalized_account.upper() not in SENTINEL_ACCOUNTS:
            platform = path.rsplit(".", 1)[-1]
            if platform in {"douyin", "wechat_channels"} and not PLATFORM_STABLE_ID_RE.fullmatch(normalized_account):
                check.add(
                    "INVALID_ACCOUNT_ID_CONTRACT",
                    f"{path}.account",
                    f"{platform} publish binding must contain only the stable public account ID; public name is neither required nor accepted",
                )
            if platform == "kuaishou" and (
                len(normalized_account) > 100
                or any(char in normalized_account for char in ("/", "／", "|", "｜"))
                or re.search(r"[\u0000-\u001f\u007f]", normalized_account)
            ):
                check.add(
                    "INVALID_ACCOUNT_PUBLIC_NAME_CONTRACT",
                    f"{path}.account",
                    "kuaishou publish binding must contain only the visible public name; a Kuaishou ID is neither required nor accepted",
                )
    copy_path = validate_copy(value["copy"], base, f"{path}.copy", check)
    validate_covers(value["covers"], base, f"{path}.covers", check)
    if not isinstance(value["publish_intent"], str) or value["publish_intent"] not in {"NEW", "REPLACE"}:
        check.add("INVALID_PUBLISH_INTENT", f"{path}.publish_intent", "must be NEW or REPLACE")
    replace_target = value["replace_target"]
    if value["publish_intent"] == "REPLACE" and not is_nonempty_string(replace_target):
        check.add("MISSING_REPLACE_TARGET", f"{path}.replace_target", "REPLACE requires a stable target reference")
    if value["publish_intent"] == "NEW" and (not isinstance(replace_target, str) or replace_target.strip()):
        check.add("INVALID_REPLACE_TARGET", f"{path}.replace_target", "NEW requires an empty replace_target string")
    validate_schedule(value["schedule"], f"{path}.schedule", check)
    if value["aigc_disclosure"] != AIGC_DISCLOSURE:
        check.add(
            "INVALID_AIGC_DISCLOSURE",
            f"{path}.aigc_disclosure",
            f"must exactly equal {AIGC_DISCLOSURE}",
        )
    work_match = value["work_match"]
    if has_exact_keys(work_match, {"mode", "text"}, f"{path}.work_match", check):
        if not isinstance(work_match["mode"], str) or work_match["mode"] not in {"title_contains", "description_contains"}:
            check.add("INVALID_WORK_MATCH_MODE", f"{path}.work_match.mode", "must be title_contains or description_contains")
        if not is_nonempty_string(work_match["text"]):
            check.add("INVALID_WORK_MATCH_TEXT", f"{path}.work_match.text", "must be non-empty")
    return copy_path


def validate_account_sentinels(manifest, check):
    platforms = manifest.get("platforms") or {}
    for name in PLATFORMS:
        platform = platforms.get(name)
        if not isinstance(platform, dict):
            continue
        account = platform.get("account")
        if isinstance(account, str) and account.strip().upper() in SENTINEL_ACCOUNTS:
            check.add("SENTINEL_ACCOUNT", f"manifest.platforms.{name}.account", f"sentinel value {account!r} is not a verified account identifier")


def load_bound_file(value, base, path, check):
    if not has_exact_keys(value, {"path", "sha256"}, path, check):
        return None, None
    resolved = validate_asset(value, base, path, check)
    if resolved is None:
        return None, None
    try:
        actual = sha256_file(resolved)
    except OSError:
        return None, None
    if actual != value["sha256"]:
        return None, None
    try:
        with resolved.open("r", encoding="utf-8") as handle:
            data = json.load(handle, object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        check.add("INVALID_BOUND_JSON", path, str(exc))
        return None, None
    return data, actual


def extract_verdicts(node, acc):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "verdict" and isinstance(value, str) and value.strip():
                acc.add(value)
            else:
                extract_verdicts(value, acc)
    elif isinstance(node, list):
        for item in node:
            extract_verdicts(item, acc)


def rejection_analysis(gate, base, check):
    """Reads the bound rejection record once.

    Returns (sorted_unique_verdict_codes, video_sha256): the sorted unique
    verdict strings recursively extracted from the rejection JSON and the
    top-level video_sha256 when it is a valid 64 lowercase hex string.
    Either may be None when the record is unusable (fail closed).
    """
    machine = gate.get("machine_content_qc") or {}
    rejection = machine.get("rejection")
    if not isinstance(rejection, dict):
        check.add("REJECTION_NOT_OBJECT", "manifest.content_gate.machine_content_qc.rejection", "must bind a JSON object rejection record")
        return None, None
    resolved = validate_asset(rejection, base, "manifest.content_gate.machine_content_qc.rejection", check)
    if resolved is None:
        return None, None
    try:
        with resolved.open("r", encoding="utf-8") as handle:
            data = json.load(handle, object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        check.add("REJECTION_NOT_JSON", "manifest.content_gate.machine_content_qc.rejection", f"rejection record is not valid JSON: {exc}")
        return None, None
    if not isinstance(data, dict):
        check.add("REJECTION_NOT_OBJECT", "manifest.content_gate.machine_content_qc.rejection", "rejection record JSON root must be an object")
        return None, None
    video_sha = data.get("video_sha256")
    if not (isinstance(video_sha, str) and SHA256_RE.fullmatch(video_sha)):
        video_sha = None
    acc: set[str] = set()
    extract_verdicts(data, acc)
    if not acc:
        check.add("REJECTION_NO_VERDICTS", "manifest.content_gate.machine_content_qc.rejection", "no verdict strings found in the bound rejection record")
        return None, None
    return sorted(acc), video_sha


def validate_waiver_common(waiver, package_id, check, scope):
    if waiver.get("decision") != "ACCEPT_KNOWN_DEFECTS":
        check.add("WAIVER_DECISION", "waiver_record.decision", "must be ACCEPT_KNOWN_DEFECTS")
    if scope not in ("LOCAL_PACKAGING_ONLY", "PUBLISH_WITH_KNOWN_DEFECTS"):
        check.add("WAIVER_SCOPE", "waiver_record.scope", "invalid scope")
    task_id = waiver.get("task_id")
    if not is_nonempty_string(task_id):
        check.add("WAIVER_TASK", "waiver_record.task_id", "must be a non-empty safe string")
    elif not (package_id == task_id or package_id.startswith(task_id + "-")):
        check.add("WAIVER_TASK_BINDING", "waiver_record.task_id", "must equal manifest.package_id or be its task prefix")
    if not is_nonempty_string(waiver.get("user_statement_verbatim")):
        check.add("WAIVER_STATEMENT", "waiver_record.user_statement_verbatim", "must preserve the non-empty verbatim user statement")
    publish_authorized = waiver.get("publish_authorized")
    paid_regeneration = waiver.get("paid_regeneration_authorized")
    generalize = waiver.get("do_not_generalize")
    for key, value in (("publish_authorized", publish_authorized), ("paid_regeneration_authorized", paid_regeneration), ("do_not_generalize", generalize)):
        if not isinstance(value, bool):
            check.add("WAIVER_BOOL", f"waiver_record.{key}", "must be a boolean")
    if scope == "LOCAL_PACKAGING_ONLY" and publish_authorized is not False:
        check.add("WAIVER_PUBLISH", "waiver_record.publish_authorized", "must be false for LOCAL_PACKAGING_ONLY")
    if scope == "PUBLISH_WITH_KNOWN_DEFECTS" and publish_authorized is not True:
        check.add("WAIVER_PUBLISH", "waiver_record.publish_authorized", "must be true for PUBLISH_WITH_KNOWN_DEFECTS")
    if paid_regeneration is not False:
        check.add("WAIVER_PAID_REGEN", "waiver_record.paid_regeneration_authorized", "must be false (waiver never authorizes paid regeneration)")
    if generalize is not True:
        check.add("WAIVER_GENERALIZE", "waiver_record.do_not_generalize", "must be true")
    supersedes = waiver.get("supersedes")
    if not isinstance(supersedes, str) or not SHA256_RE.fullmatch(supersedes):
        check.add("WAIVER_SUPERSEDES", "waiver_record.supersedes", "must be a 64 lowercase hex sha256")
    recorded = parse_time(waiver.get("recorded_at"))
    if recorded is None:
        check.add("WAIVER_TIME", "waiver_record.recorded_at", "must be a timezone-aware ISO timestamp")
    elif recorded.astimezone(timezone.utc) > datetime.now(timezone.utc) + timedelta(minutes=5):
        check.add("WAIVER_TIME", "waiver_record.recorded_at", "must not be in the future")
    expected_max = LOCAL_MAX_STATE if scope == "LOCAL_PACKAGING_ONLY" else KNOWN_DEFECTS_MAX_STATE
    if not is_nonempty_string(waiver.get("max_final_package_state")) or waiver["max_final_package_state"] != expected_max:
        check.add("WAIVER_MAX_STATE", "waiver_record.max_final_package_state", f"must be the fixed string {expected_max}")


def validate_waiver_bindings(waiver, gate, manifest, check, version, rejection_video_sha):
    """Binding SHA cross-checks against the manifest.

    v2 (LOCAL only, unchanged): five keys with raw_video/script/prompt as
    declarations only (no authoritative manifest fields exist) plus the
    machine_qc_report_sha256 / machine_rejection_sha256 cross-checks against
    the manifest-bound gate SHAs.

    v3: exactly four keys — source_video_sha256 (must equal the bound
    rejection record video_sha256), final_video_sha256 (must equal
    manifest.video.sha256), machine_qc_report_sha256 (must equal the gate
    report SHA) and machine_rejection_sha256 (must equal the gate rejection
    SHA). v3 does NOT accept script_sha256/prompt_sha256: there is no
    authoritative manifest field for them, so no extra declaration may be
    carried in the publish-capable record.
    """
    bindings = waiver.get("bindings")
    if not isinstance(bindings, dict):
        check.add("WAIVER_BINDINGS_TYPE", "waiver_record.bindings", "must be an object")
        return
    if version == "v2":
        expected_bindings = {"raw_video_sha256", "script_sha256", "prompt_sha256", "machine_qc_report_sha256", "machine_rejection_sha256"}
    else:
        expected_bindings = {"source_video_sha256", "final_video_sha256", "machine_qc_report_sha256", "machine_rejection_sha256"}
    if not has_exact_keys(bindings, expected_bindings, "waiver_record.bindings", check):
        return
    for key in sorted(expected_bindings):
        if not isinstance(bindings[key], str) or not SHA256_RE.fullmatch(bindings[key]):
            check.add("WAIVER_BINDING_SHA", f"waiver_record.bindings.{key}", "must be a 64 lowercase hex sha256")
    machine = gate.get("machine_content_qc") or {}
    report = machine.get("report") or {}
    rejection = machine.get("rejection")
    if report.get("sha256") and bindings["machine_qc_report_sha256"] != report["sha256"]:
        check.add("WAIVER_BINDING_DRIFT", "waiver_record.bindings.machine_qc_report_sha256", "must exactly equal content_gate.machine_content_qc.report.sha256")
    if rejection is not None and isinstance(rejection, dict) and rejection.get("sha256"):
        if bindings["machine_rejection_sha256"] != rejection["sha256"]:
            check.add("WAIVER_BINDING_DRIFT", "waiver_record.bindings.machine_rejection_sha256", "must exactly equal content_gate.machine_content_qc.rejection.sha256")
    if version == "v3":
        video = manifest.get("video") or {}
        if not video.get("sha256") or bindings["final_video_sha256"] != video["sha256"]:
            check.add("WAIVER_VIDEO_DRIFT", "waiver_record.bindings.final_video_sha256", "must exactly equal manifest.video.sha256")
        if rejection_video_sha is None or bindings["source_video_sha256"] != rejection_video_sha:
            check.add("WAIVER_VIDEO_DRIFT", "waiver_record.bindings.source_video_sha256", "must exactly equal the bound rejection record video_sha256 (a valid 64 lowercase hex string)")


def validate_waiver_v2(waiver, gate, manifest, package_id, check, rejection_codes, rejection_video_sha):
    exact = {
        "schema_version", "task_id", "recorded_at", "user_statement_verbatim", "decision",
        "scope", "publish_authorized", "paid_regeneration_authorized", "do_not_generalize",
        "supersedes", "machine_findings_acknowledged", "bindings", "orthogonal_state",
        "max_final_package_state", "forbidden",
    }
    if not has_exact_keys(waiver, exact, "waiver_record", check):
        return
    scope = waiver.get("scope")
    if scope != "LOCAL_PACKAGING_ONLY":
        check.add("WAIVER_V2_SCOPE_UNSUPPORTED", "waiver_record.scope", "waiver v2 is LOCAL_PACKAGING_ONLY only and can never authorize a publish exception")
    validate_waiver_common(waiver, package_id, check, scope)
    if not is_nonempty_string(waiver.get("forbidden")) or waiver["forbidden"] != "禁止写 QC_PASSED":
        check.add("WAIVER_FORBIDDEN", "waiver_record.forbidden", "must be the fixed string 禁止写 QC_PASSED")
    validate_waiver_bindings(waiver, gate, manifest, check, "v2", rejection_video_sha=None)
    findings = waiver.get("machine_findings_acknowledged")
    if not isinstance(findings, dict):
        check.add("WAIVER_FINDINGS_TYPE", "waiver_record.machine_findings_acknowledged", "must be an object")
    elif rejection_codes is not None:
        verdicts = []
        for key, obj in findings.items():
            if not isinstance(obj, dict):
                check.add("WAIVER_FINDINGS_TYPE", f"waiver_record.machine_findings_acknowledged.{key}", "must be an object")
                continue
            verdict = obj.get("verdict")
            if verdict not in rejection_codes:
                check.add("WAIVER_FINDING", f"waiver_record.machine_findings_acknowledged.{key}", "verdict must belong to the bound rejection record")
            if "renamed_or_downgraded" in obj and obj["renamed_or_downgraded"] is not False:
                check.add("WAIVER_FINDING", f"waiver_record.machine_findings_acknowledged.{key}.renamed_or_downgraded", "must be false")
            if isinstance(verdict, str):
                verdicts.append(verdict)
        if sorted(set(verdicts)) != sorted(rejection_codes):
            check.add("WAIVER_FINDING", "waiver_record.machine_findings_acknowledged", "acknowledged verdicts must exactly match the bound rejection record")
    ortho = waiver.get("orthogonal_state")
    if not isinstance(ortho, dict):
        check.add("WAIVER_ORTHO_TYPE", "waiver_record.orthogonal_state", "must be an object")
    else:
        if has_exact_keys(ortho, {"machine_content_qc", "human_waiver", "effective_local_gate", "publish_authorized"}, "waiver_record.orthogonal_state", check):
            if ortho.get("machine_content_qc") != "BLOCKED":
                check.add("WAIVER_ORTHO", "waiver_record.orthogonal_state.machine_content_qc", "must be BLOCKED")
            if ortho.get("human_waiver") != "VALID":
                check.add("WAIVER_ORTHO", "waiver_record.orthogonal_state.human_waiver", "must be VALID")
            if ortho.get("effective_local_gate") != "PACKAGING_ALLOWED_WITH_WAIVER":
                check.add("WAIVER_ORTHO", "waiver_record.orthogonal_state.effective_local_gate", "must be PACKAGING_ALLOWED_WITH_WAIVER")
            if ortho.get("publish_authorized") is not False:
                check.add("WAIVER_ORTHO", "waiver_record.orthogonal_state.publish_authorized", "must be false")


def validate_waiver_v3(waiver, gate, manifest, package_id, check, rejection_codes, rejection_video_sha):
    exact = {
        "schema_version", "task_id", "recorded_at", "user_statement_verbatim", "decision",
        "scope", "publish_authorized", "paid_regeneration_authorized", "do_not_generalize",
        "supersedes", "finding_codes", "accepts_all_findings_in_bound_rejection",
        "renamed_or_downgraded", "bindings", "max_final_package_state",
    }
    if not has_exact_keys(waiver, exact, "waiver_record", check):
        return
    scope = waiver.get("scope")
    validate_waiver_common(waiver, package_id, check, scope)
    validate_waiver_bindings(waiver, gate, manifest, check, "v3", rejection_video_sha)
    codes = waiver.get("finding_codes")
    if not isinstance(codes, list) or not codes or not all(is_nonempty_string(c) for c in codes):
        check.add("WAIVER_CODES_TYPE", "waiver_record.finding_codes", "must be a non-empty list of strings")
    elif rejection_codes is not None:
        if len(codes) != len(set(codes)):
            check.add("WAIVER_CODES_DUP", "waiver_record.finding_codes", "must not contain duplicates")
        if sorted(codes) != sorted(rejection_codes):
            check.add("WAIVER_CODES_DRIFT", "waiver_record.finding_codes", "must exactly equal the sorted verdict codes extracted from the bound rejection record")
    if waiver.get("accepts_all_findings_in_bound_rejection") is not True:
        check.add("WAIVER_ACCEPT_ALL", "waiver_record.accepts_all_findings_in_bound_rejection", "must be true")
    if waiver.get("renamed_or_downgraded") is not False:
        check.add("WAIVER_RENAMED", "waiver_record.renamed_or_downgraded", "must be false")


def validate_waiver_record(waiver, base, gate, manifest, check, rejection_codes, rejection_video_sha):
    version = waiver.get("schema_version")
    package_id = manifest.get("package_id", "")
    if version == "human-content-qc-waiver.v2":
        validate_waiver_v2(waiver, gate, manifest, package_id, check, rejection_codes, rejection_video_sha)
    elif version == "human-content-qc-waiver.v3":
        validate_waiver_v3(waiver, gate, manifest, package_id, check, rejection_codes, rejection_video_sha)
    else:
        check.add("WAIVER_SCHEMA", "waiver_record.schema_version", "must be human-content-qc-waiver.v2 (LOCAL only) or human-content-qc-waiver.v3")


def validate_content_gate(manifest, base, check):
    gate = manifest["content_gate"]
    if not has_exact_keys(gate, {"machine_content_qc", "human_waiver", "effective_local_state", "publish_state"}, "manifest.content_gate", check):
        return "BLOCKED", "BLOCKED", False, None, None
    machine = gate["machine_content_qc"]
    machine_ok = has_exact_keys(machine, {"status", "report", "rejection"}, "manifest.content_gate.machine_content_qc", check)
    machine_pass = False
    if machine_ok:
        if machine["status"] not in MACHINE_STATUSES:
            check.add("MACHINE_STATUS", "manifest.content_gate.machine_content_qc.status", "must be BLOCKED or PASS")
        else:
            machine_pass = machine["status"] == "PASS"
        validate_asset(machine["report"], base, "manifest.content_gate.machine_content_qc.report", check)
        validate_nullable_asset(machine["rejection"], base, "manifest.content_gate.machine_content_qc.rejection", check)
        if machine_pass and machine["rejection"] is not None:
            check.add("MACHINE_REJECTION_CONFLICT", "manifest.content_gate.machine_content_qc.rejection", "must be null when machine status is PASS")
        if not machine_pass and machine["rejection"] is None:
            check.add("MACHINE_REJECTION_MISSING", "manifest.content_gate.machine_content_qc.rejection", "must bind the immutable rejection record when machine status is BLOCKED")

    rejection_video_sha = None
    rejection_codes = None
    if not machine_pass and machine.get("rejection") is not None:
        rejection_codes, rejection_video_sha = rejection_analysis(gate, base, check)
    non_waivable = sorted(NON_WAIVABLE_MASTER_FINDINGS.intersection(rejection_codes or []))
    if non_waivable:
        check.add(
            "NON_WAIVABLE_MASTER_FINDING",
            "manifest.content_gate.machine_content_qc.rejection",
            "source-master policy findings cannot be waived for packaging or publishing: " + ", ".join(non_waivable),
        )

    waiver = gate["human_waiver"]
    waiver_ok = has_exact_keys(waiver, {"status", "record", "scope", "publish_authorized"}, "manifest.content_gate.human_waiver", check)
    waiver_valid = False
    waiver_publish_authorized = False
    waiver_schema = None
    waiver_record = None
    if waiver_ok:
        if waiver["status"] not in {"VALID", "NONE"}:
            check.add("WAIVER_STATUS", "manifest.content_gate.human_waiver.status", "must be VALID or NONE")
        if waiver["scope"] not in WAIVER_SCOPES:
            check.add("WAIVER_SCOPE", "manifest.content_gate.human_waiver.scope", "invalid scope")
        if not isinstance(waiver["publish_authorized"], bool):
            check.add("WAIVER_PUBLISH", "manifest.content_gate.human_waiver.publish_authorized", "must be a boolean")
        else:
            waiver_publish_authorized = waiver["publish_authorized"]
        if waiver["status"] == "VALID":
            if waiver["record"] is None:
                check.add("WAIVER_RECORD_MISSING", "manifest.content_gate.human_waiver.record", "must bind the waiver record file when status is VALID")
            else:
                record_json, _ = load_bound_file(waiver["record"], base, "manifest.content_gate.human_waiver.record", check)
                if record_json is not None and isinstance(record_json, dict):
                    waiver_record = record_json
                    errors_before_record = len(check.errors)
                    validate_waiver_record(record_json, base, gate, manifest, check, rejection_codes, rejection_video_sha)
                    record_clean = len(check.errors) == errors_before_record
                    waiver_schema = record_json.get("schema_version")
                    if record_json.get("scope") != waiver["scope"]:
                        check.add("WAIVER_DRIFT", "manifest.content_gate.human_waiver.scope", "does not match the bound waiver record scope")
                    if record_json.get("publish_authorized") != waiver_publish_authorized:
                        check.add("WAIVER_DRIFT", "manifest.content_gate.human_waiver.publish_authorized", "does not match the bound waiver record")
                    if record_clean:
                        waiver_valid = True
            if waiver["scope"] == "LOCAL_PACKAGING_ONLY" and waiver_publish_authorized is True:
                check.add("WAIVER_PUBLISH_CONFLICT", "manifest.content_gate.human_waiver", "LOCAL_PACKAGING_ONLY must have publish_authorized=false")
            if waiver["scope"] == "PUBLISH_WITH_KNOWN_DEFECTS" and waiver_schema == "human-content-qc-waiver.v2":
                check.add("WAIVER_V2_SCOPE_UNSUPPORTED", "manifest.content_gate.human_waiver", "waiver v2 can never be used for PUBLISH_WITH_KNOWN_DEFECTS")

    derived_effective = "BLOCKED"
    derived_publish = "BLOCKED"
    if machine_pass and machine_ok:
        derived_effective = "QC_PASSED"
        derived_publish = "READY"
    elif (not machine_pass) and waiver_valid and not non_waivable:
        derived_effective = "PACKAGED_WITH_WAIVER"
        if waiver["scope"] == "LOCAL_PACKAGING_ONLY" and not waiver_publish_authorized:
            derived_publish = "BLOCKED"
        elif waiver["scope"] == "PUBLISH_WITH_KNOWN_DEFECTS" and waiver_publish_authorized:
            derived_publish = "EXCEPTION_APPROVAL_REQUIRED"

    if gate.get("effective_local_state") not in EFFECTIVE_STATES:
        check.add("EFFECTIVE_STATE", "manifest.content_gate.effective_local_state", "invalid value")
    elif gate["effective_local_state"] != derived_effective:
        check.add("EFFECTIVE_STATE_DRIFT", "manifest.content_gate.effective_local_state", f"must equal derived state {derived_effective}")
    if gate.get("publish_state") not in PUBLISH_STATES:
        check.add("PUBLISH_STATE", "manifest.content_gate.publish_state", "invalid value")
    elif gate["publish_state"] != derived_publish:
        check.add("PUBLISH_STATE_DRIFT", "manifest.content_gate.publish_state", f"must equal derived state {derived_publish}")
    return derived_effective, derived_publish, machine_pass, rejection_codes, waiver_record


def validate_manifest_v2(manifest, source, check, publish_stage):
    if not has_exact_keys(manifest, {"schema_version", "package_id", "video", "packaging_qc", "content_gate", "platforms"}, "manifest", check):
        return "BLOCKED", "BLOCKED", False, None, None
    if not is_nonempty_string(manifest["package_id"]):
        check.add("INVALID_PACKAGE_ID", "manifest.package_id", "must be a non-empty string")
    validate_asset(manifest["video"], source.parent, "manifest.video", check)
    packaging = manifest["packaging_qc"]
    if has_exact_keys(packaging, {"status", "report"}, "manifest.packaging_qc", check):
        if packaging["status"] != "PASS":
            check.add("PACKAGING_QC_NOT_PASSED", "manifest.packaging_qc.status", "must be PASS")
        validate_asset(packaging["report"], source.parent, "manifest.packaging_qc.report", check)
    effective, publish, machine_pass, rejection_codes, waiver_record = validate_content_gate(manifest, source.parent, check)
    platforms = manifest["platforms"]
    if not isinstance(platforms, dict):
        check.add("INVALID_PLATFORM_SET", "manifest.platforms", "must be an object containing all allowlisted platforms")
    else:
        names = set(platforms)
        missing, extra = sorted(set(PLATFORMS) - names), sorted(names - set(PLATFORMS))
        if missing:
            check.add("MISSING_PLATFORM", "manifest.platforms", f"missing platform(s): {', '.join(missing)}")
        if extra:
            check.add("UNKNOWN_PLATFORM", "manifest.platforms", f"platform(s) not in allowlist: {', '.join(extra)}")
        copy_sources: dict[str, str] = {}
        for platform in PLATFORMS:
            if platform in platforms:
                source_key = validate_platform(platforms[platform], source.parent, f"manifest.platforms.{platform}", check, publish_stage)
                if source_key:
                    if source_key in copy_sources:
                        check.add("SHARED_COPY_VALUE", f"manifest.platforms.{platform}.copy", f"identical copy content must not be reused with {copy_sources[source_key]}")
                    else:
                        copy_sources[source_key] = platform
    return effective, publish, machine_pass, rejection_codes, waiver_record


def validate_manifest_legacy(manifest, source, check, publish_stage):
    check.add(
        "LEGACY_CONTENT_GATE_UNBOUND",
        "manifest",
        "legacy v1 manifest (qc-only shape) has no content_gate; it cannot prove content gating and is blocked from publish",
    )
    if has_exact_keys(manifest, {"package_id", "video", "qc", "platforms"}, "manifest", check):
        validate_asset(manifest["video"], source.parent, "manifest.video", check)
        qc = manifest.get("qc")
        if isinstance(qc, dict):
            report = qc.get("report")
            if isinstance(report, dict):
                validate_asset(report, source.parent, "manifest.qc.report", check)


def canonical_digest(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def validate_content_exception(approval, manifest, digest, check, rejection_codes, waiver_record):
    exception = approval["content_exception_authorization"]
    gate = manifest.get("content_gate") or {}
    machine = gate.get("machine_content_qc") or {}
    waiver = gate.get("human_waiver") or {}
    machine_status = machine.get("status")
    waiver_scope = waiver.get("scope")
    waiver_publish = waiver.get("publish_authorized")
    waiver_record_obj = waiver.get("record")
    rejection = machine.get("rejection")
    path = "approval.content_exception_authorization"

    def allow_none():
        return exception is None or exception == "NONE"

    if machine_status == "PASS":
        if not allow_none():
            check.add("CONTENT_EXCEPTION_UNEXPECTED", path, "must be null or NONE when machine content QC is PASS")
        return True
    if machine_status != "BLOCKED":
        return True
    non_waivable = sorted(NON_WAIVABLE_MASTER_FINDINGS.intersection(rejection_codes or []))
    if non_waivable:
        check.add(
            "CONTENT_EXCEPTION_NON_WAIVABLE",
            path,
            "PUBLISH_WITH_KNOWN_DEFECTS cannot authorize non-waivable source-master findings: " + ", ".join(non_waivable),
        )
        return False
    if waiver_scope != "PUBLISH_WITH_KNOWN_DEFECTS" or waiver_publish is not True:
        # v2 LOCAL waiver or any unpublishable waiver: the exception can never apply.
        check.add("CONTENT_EXCEPTION_NOT_APPLICABLE", path, "content exception cannot lift LOCAL_PACKAGING_ONLY, v2, or an unpublishable waiver")
        return False
    if not isinstance(exception, dict):
        check.add("CONTENT_EXCEPTION_REQUIRED", path, "must be an object for PUBLISH_WITH_KNOWN_DEFECTS")
        return False
    ok = True
    if not has_exact_keys(
        exception,
        {"allow_publish_with_known_defects", "package_digest", "waiver_sha256", "rejection_sha256", "accepted_finding_codes", "authorization_text"},
        path,
        check,
    ):
        return False
    if exception["allow_publish_with_known_defects"] is not True:
        check.add("CONTENT_EXCEPTION_NOT_GRANTED", f"{path}.allow_publish_with_known_defects", "must be true")
        ok = False
    if exception["package_digest"] != digest:
        check.add("CONTENT_EXCEPTION_DIGEST", f"{path}.package_digest", "must equal the canonical manifest digest")
        ok = False
    if not isinstance(waiver_record_obj, dict) or exception["waiver_sha256"] != waiver_record_obj.get("sha256"):
        check.add("CONTENT_EXCEPTION_WAIVER", f"{path}.waiver_sha256", "must bind the content_gate waiver record sha256")
        ok = False
    if not isinstance(rejection, dict) or exception["rejection_sha256"] != rejection.get("sha256"):
        check.add("CONTENT_EXCEPTION_REJECTION", f"{path}.rejection_sha256", "must bind the machine rejection record sha256")
        ok = False
    codes = exception["accepted_finding_codes"]
    if not isinstance(codes, list) or not codes:
        check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "must be a non-empty list of finding codes")
        ok = False
    elif not all(is_nonempty_string(c) for c in codes):
        # Every entry must be a non-empty string BEFORE any sort/set operation,
        # so object/list/null entries produce a structured error, never a traceback.
        check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "every entry must be a non-empty string")
        ok = False
    elif len(codes) != len(set(codes)):
        check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "must not contain duplicates")
        ok = False
    elif codes != sorted(codes):
        check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "must be sorted")
        ok = False
    else:
        if rejection_codes is None:
            check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "cannot be verified without a parseable bound rejection record")
            ok = False
        elif sorted(codes) != sorted(rejection_codes):
            check.add("CONTENT_EXCEPTION_CODES", f"{path}.accepted_finding_codes", "must exactly equal the sorted verdict codes extracted from the bound rejection record")
            ok = False
        waiver_codes = waiver_record.get("finding_codes") if isinstance(waiver_record, dict) else None
        if waiver_record is None or not isinstance(waiver_codes, list):
            check.add("CONTENT_EXCEPTION_WAIVER_CODES", f"{path}.accepted_finding_codes", "cannot be verified without the bound v3 waiver finding_codes")
            ok = False
        elif sorted(codes) != sorted(waiver_codes):
            check.add("CONTENT_EXCEPTION_WAIVER_CODES", f"{path}.accepted_finding_codes", "must exactly equal the bound v3 waiver finding_codes")
            ok = False
    text = exception["authorization_text"]
    if not is_nonempty_string(text):
        check.add("CONTENT_EXCEPTION_TEXT", f"{path}.authorization_text", "must be non-empty")
        ok = False
    else:
        missing = [piece for piece in (digest, "SINGLE_USE", "不自动重试", "接受已知缺陷", "发布") if piece not in text]
        if isinstance(codes, list):
            for code in codes:
                if isinstance(code, str) and code not in text:
                    missing.append(code)
        if missing:
            check.add(
                "CONTENT_EXCEPTION_TEXT",
                f"{path}.authorization_text",
                "must contain the full package digest, every finding code, explicit acceptance of publishing with the known defects, SINGLE_USE and no-auto-retry; missing: " + "、".join(repr(piece) for piece in missing),
            )
            ok = False
    return ok


def validate_approval(approval, manifest, digest, check, rejection_codes, waiver_record):
    required = {"approval_id", "package_id", "package_digest", "targets", "one_time_authorization", "content_exception_authorization"}
    exception_valid = False
    if not has_exact_keys(approval, required, "approval", check):
        return False
    if not is_nonempty_string(approval["approval_id"]):
        check.add("INVALID_APPROVAL_ID", "approval.approval_id", "must be a non-empty string")
    if approval["package_id"] != manifest.get("package_id"):
        check.add("PACKAGE_ID_MISMATCH", "approval.package_id", "must exactly match manifest.package_id")
    if approval["package_digest"] != digest:
        check.add("PACKAGE_DIGEST_MISMATCH", "approval.package_digest", "must equal the canonical manifest digest")
    targets = approval["targets"]
    if not isinstance(targets, dict) or set(targets) != set(PLATFORMS):
        check.add("APPROVAL_TARGET_SET_MISMATCH", "approval.targets", "must contain exactly the three allowlisted platforms")
    elif targets != manifest.get("platforms"):
        check.add("APPROVAL_TARGETS_MISMATCH", "approval.targets", "must exactly equal manifest.platforms")
    authorization = approval["one_time_authorization"]
    expected_auth = {"granted", "authorization_id", "authorized_at", "authorization_text", "scope", "consumed"}
    if has_exact_keys(authorization, expected_auth, "approval.one_time_authorization", check):
        if authorization["granted"] is not True:
            check.add("AUTHORIZATION_NOT_GRANTED", "approval.one_time_authorization.granted", "must be true")
        if not is_nonempty_string(authorization["authorization_id"]):
            check.add("INVALID_AUTHORIZATION_ID", "approval.one_time_authorization.authorization_id", "must be non-empty")
        authorized_at = parse_time(authorization["authorized_at"])
        if authorized_at is None:
            check.add("INVALID_AUTHORIZATION_TIME", "approval.one_time_authorization.authorized_at", "must be a timezone-aware ISO timestamp")
        else:
            now = datetime.now(timezone.utc)
            authorized_utc = authorized_at.astimezone(timezone.utc)
            if authorized_utc > now + timedelta(minutes=5):
                check.add("AUTHORIZATION_TIME_FUTURE", "approval.one_time_authorization.authorized_at", "must not be in the future (at most 5 minutes clock skew allowed)")
            if authorized_utc < now - timedelta(hours=24):
                check.add("AUTHORIZATION_TIME_STALE", "approval.one_time_authorization.authorized_at", "must not be older than 24 hours")
        validate_human_publish_instruction(
            authorization["authorization_text"],
            "approval.one_time_authorization.authorization_text",
            check,
        )
        if authorization["scope"] != "SINGLE_USE":
            check.add("AUTHORIZATION_NOT_SINGLE_USE", "approval.one_time_authorization.scope", "must be SINGLE_USE")
        if authorization["consumed"] is not False:
            check.add("AUTHORIZATION_ALREADY_CONSUMED", "approval.one_time_authorization.consumed", "must be false before a write")
    errors_before_exception = len(check.errors)
    exception_ok = validate_content_exception(approval, manifest, digest, check, rejection_codes, waiver_record)
    exception_valid = exception_ok and len(check.errors) == errors_before_exception
    return exception_valid


_UniqueKeyLoader = None


def _configure_yaml_loader(module):
    """Bind the strict loader only after the production runtime tree is verified."""
    global yaml, _UniqueKeyLoader

    class UniqueKeyLoader(module.SafeLoader):
        """SafeLoader that rejects duplicate keys at any nesting level."""

    def unique_mapping_constructor(loader, node, deep=False):
        mapping = {}
        for key_node, value_node in node.value:
            key = loader.construct_object(key_node, deep=deep)
            if key in mapping:
                raise ValueError(f"duplicate YAML key: {key!r}")
            mapping[key] = loader.construct_object(value_node, deep=deep)
        return mapping

    UniqueKeyLoader.add_constructor(
        module.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
        unique_mapping_constructor,
    )
    yaml = module
    _UniqueKeyLoader = UniqueKeyLoader


if yaml is not None:
    _configure_yaml_loader(yaml)


def _pinned_runtime_file(path, expected_sha256, label, *, executable=False):
    try:
        absolute = path.absolute()
        canonical = path.resolve(strict=True)
        info = canonical.stat()
        traverses_symlink = any(node.is_symlink() for node in (path, *path.parents))
    except OSError as exc:
        raise RuntimeError(f"PYTHON_RUNTIME_AUTHORITY_DRIFT: {label} unavailable: {exc}") from exc
    if (
        canonical != absolute
        or traverses_symlink
        or not stat.S_ISREG(info.st_mode)
        or (executable and not os.access(canonical, os.X_OK))
        or sha256_file(canonical) != expected_sha256
    ):
        raise RuntimeError(
            f"PYTHON_RUNTIME_AUTHORITY_DRIFT: {label} must be canonical regular, non-symlink and SHA-pinned"
        )
    return canonical


def _assert_isolated_python_runtime():
    required = {
        "isolated": 1,
        "no_site": 1,
        "no_user_site": 1,
        "ignore_environment": 1,
        "dont_write_bytecode": 1,
    }
    if any(getattr(sys.flags, name) != expected for name, expected in required.items()):
        raise RuntimeError("PYTHON_RUNTIME_NOT_ISOLATED: require /usr/bin/python3 -I -S -B")
    _pinned_runtime_file(PYTHON_PATH, PYTHON_SHA256, "Python launcher", executable=True)


def _yaml_package_lock(verifier, site_lock):
    """Project the immutable site manifest onto the gate's only dependency."""
    files = [
        {**record, "path": record["path"][len("yaml/"):]}
        for record in site_lock["files"] if record["path"].startswith("yaml/")
    ]
    if not files:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: pinned PyYAML files missing")
    return {
        "schema_version": "python-user-site-lock.v1",
        "root": str(Path(site_lock["root"]).expanduser() / "yaml"),
        "file_count": len(files),
        "total_size_bytes": sum(record["size_bytes"] for record in files),
        "tree_sha256": verifier.sha256_bytes(verifier.canonical_bytes(files)),
        "files": files,
    }


def _bootstrap_verified_yaml_runtime():
    """Verify and load only pinned PyYAML; unrelated user packages are not authority."""
    _assert_isolated_python_runtime()
    skills = Path(__file__).absolute().parents[2]
    generation = skills / "video-ip-ai-generation"
    contract = _pinned_runtime_file(
        generation / "scripts" / "source_qc_evidence_contract.py",
        PYTHON_SITE_CONTRACT_SHA256,
        "Python runtime-tree verifier",
    )
    lock = _pinned_runtime_file(
        generation / "references" / "python-user-site-lock.v1.json",
        PYTHON_SITE_LOCK_SHA256,
        "Python user-site lock",
    )
    spec = importlib.util.spec_from_file_location("_pinned_source_qc_evidence_contract", contract)
    if spec is None or spec.loader is None:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: cannot load runtime-tree verifier")
    verifier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verifier)
    site_lock = json.loads(lock.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys)
    declared_root = site_lock.get("root")
    if declared_root == "~/Library/Python/3.9/lib/python/site-packages":
        declared_root = PYTHON_SITE_ROOT
    if declared_root != PYTHON_SITE_ROOT:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: runtime root mismatch")
    yaml_lock = _yaml_package_lock(verifier, site_lock)
    yaml_root = Path(yaml_lock["root"])
    proof = verifier.verify_python_site_lock_value(yaml_root, yaml_lock)
    if any(name == "yaml" or name.startswith("yaml.") for name in sys.modules):
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: yaml was imported before runtime verification")
    unsafe = {Path.cwd().resolve(), Path(__file__).absolute().parent.resolve()}
    for entry in sys.path:
        if entry in {"", "."}:
            raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: current directory is importable")
        resolved = Path(entry).resolve(strict=False)
        if resolved in unsafe:
            raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: untrusted current/script directory is importable")
    spec = importlib.util.spec_from_file_location(
        "yaml", yaml_root / "__init__.py", submodule_search_locations=[str(yaml_root)]
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: cannot load pinned PyYAML")
    module = importlib.util.module_from_spec(spec)
    sys.modules["yaml"] = module
    spec.loader.exec_module(module)
    module_file = Path(module.__file__).resolve(strict=True)
    try:
        module_file.relative_to(yaml_root)
    except ValueError as exc:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: PyYAML escaped the verified runtime tree") from exc
    second = verifier.verify_python_site_lock_value(yaml_root, yaml_lock)
    if second != proof:
        raise RuntimeError("PYTHON_RUNTIME_AUTHORITY_DRIFT: runtime tree changed during PyYAML import")
    _pinned_runtime_file(
        contract,
        PYTHON_SITE_CONTRACT_SHA256,
        "Python runtime-tree verifier",
    )
    _pinned_runtime_file(
        lock,
        PYTHON_SITE_LOCK_SHA256,
        "Python user-site lock",
    )
    _configure_yaml_loader(module)


def _assert_no_pseudo_publishing(value, path, check):
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}.{key}" if path else key
            if key == "publishing" and child_path != "permissions.publishing":
                check.add("GOVERNANCE_AMBIGUOUS_PUBLISHING", f"governance.{child_path}", "extra pseudo publishing section is not allowed")
            _assert_no_pseudo_publishing(child, child_path, check)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _assert_no_pseudo_publishing(item, f"{path}[{index}]", check)


def publishing_enabled(governance, check):
    """Returns (parse_valid, enabled).

    parse_valid is true only when the governance YAML parsed cleanly as a
    strict single document (no duplicate keys, no trailing garbage, no
    pseudo publishing sections, boolean enabled). It is independent of the
    enabled value: a valid YAML with enabled=false is (True, False). Any
    structural/parse problem is (False, False) and fails closed.
    """
    errors_at_entry = len(check.errors)
    if yaml is None or _UniqueKeyLoader is None:
        check.add("YAML_UNAVAILABLE", "governance", "PyYAML is required for strict governance parsing")
        return False, False
    if not is_regular_non_symlink_file(governance):
        check.add("GOVERNANCE_NOT_FILE", "governance", "governance.yaml must be an existing regular non-symlink file")
        return False, False
    try:
        raw = governance.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        check.add("GOVERNANCE_UNREADABLE", "governance", str(exc))
        return False, False
    try:
        data = yaml.load(raw, Loader=_UniqueKeyLoader)
    except Exception as exc:
        check.add("GOVERNANCE_PARSE_FAILED", "governance", f"strict YAML parse failed: {exc}")
        return False, False
    if not isinstance(data, dict):
        check.add("GOVERNANCE_ROOT_NOT_MAPPING", "governance", "root must be a mapping")
        return False, False
    _assert_no_pseudo_publishing(data, "", check)
    permissions = data.get("permissions")
    if not isinstance(permissions, dict):
        check.add("GOVERNANCE_PERMISSIONS_MISSING", "governance.permissions", "must be a mapping")
        return False, False
    publishing = permissions.get("publishing")
    if not isinstance(publishing, dict):
        check.add("GOVERNANCE_PUBLISHING_MISSING", "governance.permissions.publishing", "must be a mapping")
        return False, False
    enabled = publishing.get("enabled")
    if not isinstance(enabled, bool):
        check.add("GOVERNANCE_ENABLED_NOT_BOOL", "governance.permissions.publishing.enabled", "must be a boolean")
        return False, False
    if len(check.errors) != errors_at_entry:
        return False, False
    return True, enabled


def skill_default_policy_candidates():
    skill_dir = Path(__file__).resolve().parent.parent
    parts = skill_dir.parts
    candidates = []
    if ".dsh" in parts:
        idx = parts.index(".dsh")
        workspace = Path(*parts[:idx]) if idx > 0 else Path(parts[0])
        candidates.append(workspace / "config/agent-presets/new-media/platform-policy.json")
    if "agent-presets" in parts:
        idx = parts.index("agent-presets")
        if idx + 2 <= len(parts):
            preset_root = Path(*parts[: idx + 2])
            candidates.append(preset_root / "platform-policy.json")
    return candidates


def governance_from_policy(policy_value, check):
    policy_path = None
    if policy_value is not None:
        explicit = Path(policy_value).expanduser()
        if not is_regular_non_symlink_file(explicit):
            check.add("POLICY_NOT_FOUND", "policy", "--policy must name an existing regular non-symlink file; no fallback is allowed")
            return None
        policy_path = explicit
    else:
        for candidate in skill_default_policy_candidates():
            if is_regular_non_symlink_file(candidate):
                policy_path = candidate
                break
        if policy_path is None:
            check.add("POLICY_NOT_FOUND", "policy", "no authoritative platform-policy.json found in the expected locations")
            return None
    policy, loaded_path = load_json(str(policy_path), "policy", check)
    if policy is None or loaded_path is None:
        return None
    publication = policy.get("publication")
    if not isinstance(publication, dict):
        check.add("INVALID_POLICY", "policy.publication", "must be an object")
        return None
    governance_value = publication.get("governance_file")
    if not is_nonempty_string(governance_value):
        check.add("INVALID_POLICY", "policy.publication.governance_file", "must be a non-empty path")
        return None
    governance = Path(governance_value).expanduser()
    if not governance.is_absolute():
        governance = policy_path.parent / governance
    # Returned without .resolve(): publishing_enabled must lstat the exact
    # user/policy-supplied path and reject symlinks before any canonical read.
    return governance


def parse_args(argv, check):
    parser = JsonArgumentParser(add_help=False)
    parser.add_argument("--stage")
    parser.add_argument("--manifest")
    parser.add_argument("--approval")
    parser.add_argument("--governance")
    parser.add_argument("--policy")
    try:
        args, unknown = parser.parse_known_args(argv)
    except (SystemExit, ValueError):
        check.add("INVALID_ARGUMENTS", "arguments", "unable to parse command arguments")
        return None
    if unknown or args.stage not in {"package", "publish"} or not args.manifest:
        check.add("INVALID_ARGUMENTS", "arguments", "require --stage package|publish and --manifest PATH; no unknown arguments")
        return None
    if args.stage == "publish" and not args.approval:
        check.add("MISSING_APPROVAL", "arguments", "--approval PATH is required for publish stage")
        return None
    if args.stage == "package" and args.approval:
        check.add("UNEXPECTED_APPROVAL", "arguments", "--approval is only valid for publish stage")
        return None
    return args


def _main_impl(argv):
    check = Validation()
    args = parse_args(argv, check)
    stage = args.stage if args else None
    manifest = None
    manifest_path = None
    digest = None
    governance_state = None
    package_valid = None
    approval_valid = None
    governance_config_valid = None
    errors_before_manifest = len(check.errors)
    is_v2 = False
    effective_state = "BLOCKED"
    publish_state = "BLOCKED"
    content_ready = False
    waiver_scope = None
    waiver_publish_authorized = False
    exception_valid = False
    rejection_codes = None
    waiver_record = None
    if args:
        manifest, manifest_path = load_json(args.manifest, "manifest", check)
        if manifest is not None and manifest_path is not None:
            if manifest.get("schema_version") == "tri-platform-package.v2":
                is_v2 = True
                effective_state, publish_state, _, rejection_codes, waiver_record = validate_manifest_v2(manifest, manifest_path, check, args.stage == "publish")
                gate = manifest.get("content_gate") or {}
                waiver = gate.get("human_waiver") or {}
                waiver_scope = waiver.get("scope")
                waiver_publish_authorized = bool(waiver.get("publish_authorized"))
                content_ready = publish_state == "READY"
            else:
                validate_manifest_legacy(manifest, manifest_path, check, args.stage == "publish")
            digest = canonical_digest(manifest)
        package_valid = len(check.errors) == errors_before_manifest
        if args.stage == "publish" and manifest is not None:
            validate_account_sentinels(manifest, check)
        if args.stage == "publish":
            errors_before_approval = len(check.errors)
            approval, _ = load_json(args.approval, "approval", check)
            if manifest is not None and approval is not None and digest is not None:
                exception_valid = validate_approval(approval, manifest, digest, check, rejection_codes, waiver_record)
            approval_valid = len(check.errors) == errors_before_approval
            if is_v2 and waiver_scope == "LOCAL_PACKAGING_ONLY":
                check.add(
                    "CONTENT_WAIVER_NOT_AUTHORIZED_FOR_PUBLISH",
                    "manifest.content_gate.human_waiver",
                    "LOCAL_PACKAGING_ONLY waiver (publish_authorized=false) can never authorize publishing, regardless of governance or approval",
                )
            governance = Path(args.governance).expanduser() if args.governance else governance_from_policy(args.policy, check)
            governance_state = None
            if governance is not None:
                governance_config_valid, governance_state = publishing_enabled(governance, check)
                if governance_config_valid and governance_state is False:
                    check.add("PUBLISHING_DISABLED", "governance.permissions.publishing.enabled", "external publishing remains disabled")
    waiver_blocked = bool(is_v2 and waiver_scope == "LOCAL_PACKAGING_ONLY")
    exception_ready = bool(is_v2 and publish_state == "EXCEPTION_APPROVAL_REQUIRED" and exception_valid)
    ready = bool(args and args.stage == "publish" and not waiver_blocked and governance_state is True and not check.errors and (content_ready or exception_ready))
    if ready:
        decision = "READY_FOR_APPROVED_EXTERNAL_ADAPTER"
    elif args and args.stage == "publish" and waiver_blocked:
        decision = "CONTENT_WAIVER_NOT_AUTHORIZED_FOR_PUBLISH"
    elif args and args.stage == "publish" and package_valid and approval_valid and governance_state is False:
        decision = "BLOCKED_BY_GOVERNANCE"
    elif args and args.stage == "package" and package_valid and is_v2 and effective_state == "PACKAGED_WITH_WAIVER":
        decision = "PACKAGE_VALID_WITH_WAIVER"
    elif args and args.stage == "package" and package_valid:
        decision = "PACKAGE_VALID"
    else:
        decision = "INVALID"
    output = {
        "valid": not check.errors,
        "stage": stage,
        "decision": decision,
        "package_valid": package_valid,
        "approval_valid": approval_valid,
        "governance_config_valid": governance_config_valid,
        "governance_valid_deprecated": governance_config_valid,
        "governance_allows_publish": governance_state if governance_config_valid else False,
        "manifest_digest": digest,
        "content_gate": {
            "effective_local_state": effective_state,
            "publish_state": publish_state,
        },
        "publish_content_ready": bool(content_ready and not waiver_blocked),
        "content_exception_valid": exception_valid if (args and args.stage == "publish") else None,
        "ready_for_external_write": ready,
        "performs_external_writes": False,
        "publish_performed": False,
        "errors": check.errors,
    }
    print(json.dumps(output, ensure_ascii=False, sort_keys=True))
    return 0 if not check.errors else 2


def main(argv):
    """Runs the validator and always returns structured JSON (never a traceback).

    Any unexpected validation failure is caught and reported as
    INTERNAL_ERROR with an INVALID decision and exit code 2, so malformed
    inputs (object/list/null codes, pathological JSON, etc.) can never
    surface as a Python traceback or exit code 1.
    """
    try:
        if _DIRECT_ENTRY:
            _bootstrap_verified_yaml_runtime()
        return _main_impl(argv)
    except Exception as exc:  # fail closed: structured output, no traceback
        output = {
            "valid": False,
            "stage": None,
            "decision": "INVALID",
            "package_valid": False,
            "approval_valid": False,
            "governance_config_valid": False,
            "governance_valid_deprecated": False,
            "governance_allows_publish": False,
            "manifest_digest": None,
            "content_gate": {"effective_local_state": "BLOCKED", "publish_state": "BLOCKED"},
            "publish_content_ready": False,
            "content_exception_valid": False,
            "ready_for_external_write": False,
            "performs_external_writes": False,
            "publish_performed": False,
            "errors": [{"code": "INTERNAL_ERROR", "path": "validation", "message": f"unexpected validation failure: {exc}"}],
        }
        print(json.dumps(output, ensure_ascii=False, sort_keys=True))
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
