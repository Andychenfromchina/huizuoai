#!/usr/bin/env python3
"""Compile a base video prompt with the immutable text-free master policy tail.

Preview is the default. --apply writes one new prompt with O_EXCL + fsync.
The compiler performs no network, model, credential, READY, or platform action.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
import unicodedata
from pathlib import Path
from typing import Any


POLICY_PATH = "config/contracts/video-generation-policy.v1.json"
POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"
POLICY_SCHEMA_VERSION = "baishang-video-production-policy.v1"
POLICY_ID = "baishang-text-free-master"
POLICY_VERSION = "1.0.0"
PYTHON_RUNTIME = Path("/Library/Developer/CommandLineTools/usr/bin/python3")
REQUIRED_MARKERS = (
    "无模型字幕",
    "无标题卡",
    "画面中不得出现任何可读文字",
    "字幕与封面由后期本地制作",
)
FIXED_POLICY_BLOCK = "\n".join((
    "【机器策略固定约束，不得改写】",
    "无模型字幕。",
    "无标题卡。",
    "画面中不得出现任何可读文字。",
    "字幕与封面由后期本地制作。",
))
SECRET_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
    re.compile(r"\b(?:sk|ark)-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"(?i)(?:asset://)?asset-[A-Za-z0-9_-]+"),
)


class CompileError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def authoritative_runtime_active() -> bool:
    flags = sys.flags
    return (
        sys.executable == str(PYTHON_RUNTIME)
        and flags.isolated == 1
        and flags.no_site == 1
        and flags.no_user_site == 1
        and flags.ignore_environment == 1
        and flags.dont_write_bytecode == 1
    )


def inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def absolute_lexical(path: Path) -> Path:
    return Path(os.path.abspath(os.fspath(path.expanduser())))


def symlink_in_existing_path_chain(path: Path) -> Path | None:
    """Return the first symlink in the lexical path chain, without resolving it."""
    lexical = absolute_lexical(path)
    cursor = Path(lexical.anchor)
    for component in lexical.parts[1:]:
        cursor = cursor / component
        try:
            mode = cursor.lstat().st_mode
        except OSError:
            continue
        if stat.S_ISLNK(mode):
            return cursor
    return None


def secure_existing_file(raw: str, root: Path, label: str) -> Path:
    lexical = Path(raw).expanduser()
    if not lexical.is_absolute():
        lexical = root / lexical
    lexical = absolute_lexical(lexical)
    if symlink_in_existing_path_chain(lexical) is not None:
        raise CompileError("UNTRUSTED_INPUT", f"{label} path chain must not contain symlinks")
    try:
        resolved = lexical.resolve(strict=True)
    except OSError as exc:
        raise CompileError("INPUT_NOT_FOUND", f"{label}: {exc}") from exc
    if not inside(resolved, root) or resolved != lexical or not resolved.is_file():
        raise CompileError("UNTRUSTED_INPUT", f"{label} must be a non-symlink regular file inside workspace")
    return resolved


def load_policy(root: Path) -> tuple[Path, dict[str, Any]]:
    path = secure_existing_file(POLICY_PATH, root, "machine policy")
    expected = absolute_lexical(root / POLICY_PATH)
    if path != expected:
        raise CompileError("POLICY_CANONICAL_PATH", "machine policy must resolve to the exact canonical workspace path")
    if sha256_file(path) != POLICY_SHA256:
        raise CompileError("POLICY_SHA256_MISMATCH", "machine policy bytes do not match the frozen digest")
    try:
        policy = json.loads(path.read_text(encoding="utf-8", errors="strict"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CompileError("POLICY_INVALID", str(exc)) from exc
    if not isinstance(policy, dict):
        raise CompileError("POLICY_INVALID", "machine policy root must be an object")
    if (
        policy.get("schema_version") != POLICY_SCHEMA_VERSION
        or policy.get("policy_id") != POLICY_ID
        or policy.get("version") != POLICY_VERSION
    ):
        raise CompileError("POLICY_CONTRACT", "machine policy schema/id/version drift")
    master = policy.get("master_video")
    final = policy.get("final_video")
    prompt = policy.get("prompt_contract")
    if master != {
        "readable_text": "FORBID_ALL",
        "model_subtitles": "FORBIDDEN",
        "title_cards": "FORBIDDEN",
        "watermarks": "FORBIDDEN",
        "allowed_text_regions": [],
    }:
        raise CompileError("POLICY_CONTRACT", "text-free master policy drift")
    if final != {
        "subtitle_source": "LOCKED_SCRIPT_ONLY",
        "subtitle_render": "LOCAL_DETERMINISTIC_BURN_IN_ONLY",
    }:
        raise CompileError("POLICY_CONTRACT", "local subtitle policy drift")
    if not isinstance(prompt, dict) or prompt.get("required_markers") != list(REQUIRED_MARKERS):
        raise CompileError("POLICY_CONTRACT", "required prompt markers drift")
    if not isinstance(prompt.get("forbidden_positive_subtitle_phrases"), list):
        raise CompileError("POLICY_CONTRACT", "forbidden prompt phrases must be an array")
    return path, policy


def contains_positive_text_intent(text: str, forbidden: list[str]) -> bool:
    normalized = unicodedata.normalize("NFKC", text).lower()
    if any(unicodedata.normalize("NFKC", item).lower() in normalized for item in forbidden):
        return True
    chinese = re.compile(
        r"(?:生成|添加|显示|出现|呈现|包含|带上|带有|内嵌|嵌入|烧录|制作)"
        r"[^。！？!\n；;]{0,16}(?:中文字幕|字幕|标题卡|可读文字|文字叠加|文本叠加)"
    )
    for match in chinese.finditer(normalized):
        prefix = normalized[max(0, match.start() - 16):match.start()]
        if not re.search(r"(?:不得|不要|禁止|严禁|避免|不可|不能|无需|不应|不允许)[^。！？!\n；;]{0,10}$", prefix):
            return True
    english = re.compile(
        r"(?:generate|add|render|show|display|include|embed|burn(?:-|\s)?in)"
        r"[^.\n]{0,24}(?:subtitles?|captions?|title cards?|readable text|text overlays?)"
    )
    for match in english.finditer(normalized):
        prefix = normalized[max(0, match.start() - 16):match.start()]
        if not re.search(r"(?:do not|don't|never|without|no)\s*$", prefix):
            return True
    return bool(re.search(r"model[-\s]+generated[^.\n]{0,12}(?:subtitles?|captions?|title cards?|text overlays?)", normalized))


def compile_prompt(base_bytes: bytes, policy: dict[str, Any]) -> tuple[str, bytes]:
    try:
        base = base_bytes.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise CompileError("BASE_PROMPT_UTF8", str(exc)) from exc
    base = base.strip()
    if not base:
        raise CompileError("BASE_PROMPT_EMPTY", "base prompt is empty")
    if len(base_bytes) > 512 * 1024:
        raise CompileError("BASE_PROMPT_TOO_LARGE", "base prompt exceeds 512 KiB")
    if any(pattern.search(base) for pattern in SECRET_PATTERNS):
        raise CompileError("SECRET_OR_INTERNAL_ID", "base prompt contains credential-like or internal identifiers")
    if any(marker in base for marker in REQUIRED_MARKERS) or "【机器策略固定约束，不得改写】" in base:
        raise CompileError("BASE_PROMPT_ALREADY_POLICY_TAGGED", "base prompt must not contain the fixed policy block or markers")
    forbidden = policy["prompt_contract"]["forbidden_positive_subtitle_phrases"]
    if contains_positive_text_intent(base, forbidden):
        raise CompileError("POSITIVE_MODEL_TEXT_INTENT", "base prompt asks the model to render subtitles or readable text")
    compiled = f"{base}\n\n{FIXED_POLICY_BLOCK}\n"
    for marker in REQUIRED_MARKERS:
        if compiled.count(marker) != 1:
            raise CompileError("PROMPT_POLICY_MARKER", f"compiled marker count drift: {marker}")
    return compiled, compiled.encode("utf-8")


def output_path(raw: str, workspace: Path) -> Path:
    lexical = Path(raw).expanduser()
    if not lexical.is_absolute():
        lexical = workspace / lexical
    lexical = Path(os.path.abspath(lexical))
    if not inside(lexical, workspace):
        raise CompileError("UNTRUSTED_OUTPUT", "output must be a new regular file inside workspace")
    cursor = workspace
    for component in lexical.relative_to(workspace).parts[:-1]:
        cursor = cursor / component
        if cursor.is_symlink():
            raise CompileError("UNTRUSTED_OUTPUT", "output parent chain must not contain symlinks")
    parent = lexical.parent.resolve(strict=True)
    if not parent.is_dir():
        raise CompileError("UNTRUSTED_OUTPUT", "output parent must be a directory")
    return parent / lexical.name


def write_exclusive(path: Path, data: bytes) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    try:
        fd = os.open(path, flags, 0o600)
    except FileExistsError as exc:
        raise CompileError("OUTPUT_EXISTS", "output already exists; no-clobber policy refused the write") from exc
    try:
        with os.fdopen(fd, "wb", closefd=False) as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
    finally:
        os.close(fd)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("base_prompt")
    parser.add_argument("--workspace-root", required=True)
    parser.add_argument("--output")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    result: dict[str, Any] = {
        "schema_version": "text-free-prompt-compilation-receipt.v1",
        "valid": False,
        "decision": "TEXT_FREE_PROMPT_COMPILE_FAILED",
        "applied": False,
        "network_calls": 0,
        "model_calls": 0,
        "ready_registrations": 0,
        "platform_calls": 0,
        "errors": [],
    }
    try:
        if not authoritative_runtime_active():
            raise CompileError(
                "PYTHON_RUNTIME_NOT_ISOLATED",
                "authority requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
            )
        workspace_lexical = absolute_lexical(Path(args.workspace_root))
        if symlink_in_existing_path_chain(workspace_lexical) is not None:
            raise CompileError("WORKSPACE_ROOT", "--workspace-root path chain must not contain symlinks")
        workspace = workspace_lexical.resolve(strict=True)
        if workspace != workspace_lexical:
            raise CompileError("WORKSPACE_ROOT", "--workspace-root must resolve to its exact lexical path")
        if not workspace.is_dir():
            raise CompileError("WORKSPACE_ROOT", "--workspace-root must be a directory")
        policy_path, policy = load_policy(workspace)
        base_path = secure_existing_file(args.base_prompt, workspace, "base prompt")
        if base_path == policy_path:
            raise CompileError("BASE_PROMPT_PATH", "base prompt cannot be the policy file")
        base_bytes = base_path.read_bytes()
        _, compiled_bytes = compile_prompt(base_bytes, policy)
        target = output_path(args.output, workspace) if args.output else None
        if args.apply and target is None:
            raise CompileError("OUTPUT_REQUIRED", "--apply requires --output")
        if target is not None and target in {base_path, policy_path}:
            raise CompileError("OUTPUT_COLLISION", "output cannot replace an input")
        if args.apply:
            write_exclusive(target, compiled_bytes)
        result.update({
            "valid": True,
            "decision": "TEXT_FREE_PROMPT_COMPILED",
            "applied": bool(args.apply),
            "bindings": {
                "base_prompt_path": str(base_path.relative_to(workspace)),
                "base_prompt_sha256": sha256_bytes(base_bytes),
                "policy_path": POLICY_PATH,
                "policy_sha256": POLICY_SHA256,
                "compiled_prompt_sha256": sha256_bytes(compiled_bytes),
                "fixed_policy_block_sha256": sha256_bytes(FIXED_POLICY_BLOCK.encode("utf-8")),
                "output_path": str(target.relative_to(workspace)) if target is not None else None,
            },
        })
    except (OSError, CompileError) as exc:
        code = exc.code if isinstance(exc, CompileError) else "FILESYSTEM_ERROR"
        result["errors"] = [{"code": code, "message": str(exc)}]

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["valid"] else 2


if __name__ == "__main__":
    sys.exit(main())
