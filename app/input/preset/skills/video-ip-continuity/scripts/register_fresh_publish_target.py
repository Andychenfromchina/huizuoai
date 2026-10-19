#!/usr/bin/python3
"""Preview by default; append one validated fresh R8 successor when pinned."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import stat
import sys
from pathlib import Path
from typing import Any


MAX_AUTHORITY_BYTES = 1024 * 1024
FRESH_VALIDATOR_SHA256 = "8263644e7e449b112295315d98c582588ae2788bcfa5f7d22a7741fb5e6ae71f"
TERMINAL_HELPER_SHA256 = "feef0a578aa333fc65f8a01f0a1f65d57ef7f04a369d30343ea810429f74fa03"
LEDGER_HELPER_SHA256 = "e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe"


def _pinned_authority_file(path: Path, expected_sha256: str, label: str) -> tuple[Path, bytes]:
    """Validate an import dependency using only stdlib primitives."""
    candidate = Path(os.path.abspath(path))
    current = Path(candidate.anchor)
    for offset, part in enumerate(candidate.parts[1:]):
        current /= part
        try:
            info = current.lstat()
        except OSError as exc:
            raise RuntimeError(f"pinned {label} is unavailable") from exc
        if stat.S_ISLNK(info.st_mode):
            raise RuntimeError(f"pinned {label} path must not traverse a symlink")
        if offset < len(candidate.parts[1:]) - 1 and not stat.S_ISDIR(info.st_mode):
            raise RuntimeError(f"pinned {label} parent chain is not canonical directories")
    info = candidate.lstat()
    if (
        candidate.resolve(strict=True) != candidate
        or not stat.S_ISREG(info.st_mode)
        or info.st_size <= 0
        or info.st_size > MAX_AUTHORITY_BYTES
    ):
        raise RuntimeError(f"pinned {label} must be a canonical bounded regular file")
    flags = os.O_RDONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(candidate, flags)
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
            raise RuntimeError(f"pinned {label} changed during open")
        chunks: list[bytes] = []
        while True:
            chunk = os.read(fd, 1024 * 1024)
            if not chunk:
                break
            chunks.append(chunk)
    finally:
        os.close(fd)
    raw = b"".join(chunks)
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise RuntimeError(f"pinned {label} digest drift")
    return candidate, raw


def _module(authority: tuple[Path, bytes], module_name: str) -> Any:
    script, raw = authority
    spec = importlib.util.spec_from_file_location(module_name, script)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load {script.name}")
    module = importlib.util.module_from_spec(spec)
    code = compile(raw, str(script), "exec", dont_inherit=True)
    exec(code, module.__dict__)
    return module


_SCRIPT_DIRECTORY = Path(__file__).absolute().parent
_INITIAL_AUTHORITY = {
    "validator": _pinned_authority_file(
        _SCRIPT_DIRECTORY / "validate_fresh_publish_target.py",
        FRESH_VALIDATOR_SHA256,
        "fresh publish target validator",
    ),
    "terminal": _pinned_authority_file(
        _SCRIPT_DIRECTORY / "register_publish_target.py",
        TERMINAL_HELPER_SHA256,
        "terminal registration helper",
    ),
    "ledger": _pinned_authority_file(
        _SCRIPT_DIRECTORY / "inspect_publish_ledgers_readonly.mjs",
        LEDGER_HELPER_SHA256,
        "readonly ledger helper",
    ),
}
FRESH = _module(_INITIAL_AUTHORITY["validator"], "fresh_publish_target_validation")
TERMINAL = _module(
    _INITIAL_AUTHORITY["terminal"], "terminal_publish_target_registration_for_fresh"
)
# validate_candidate resolves this helper at call time.  Bind it to the exact
# bytes compiled above so the validator cannot reopen a replaced sibling.
FRESH._terminal_module = lambda: TERMINAL


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace-root", type=Path, default=Path.cwd())
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--content-manifest", required=True)
    parser.add_argument("--integrity-report", required=True)
    parser.add_argument("--publish-ledger", type=Path, required=True)
    parser.add_argument("--generation-ledger", type=Path, required=True)
    parser.add_argument("--rights-authority-ledger", type=Path, required=True)
    parser.add_argument("--recorded-at", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-index-sha256")
    parser.add_argument("--expected-integrity-sha256")
    args = parser.parse_args(argv)
    try:
        if __name__ == "__main__":
            FRESH._assert_isolated_python_runtime()
        FRESH._assert_pinned_python_runtime()
        workspace = FRESH._workspace(args.workspace_root)

        def planner() -> dict[str, Any]:
            return FRESH.validate_candidate(
                workspace,
                manifest_path=args.manifest,
                content_manifest_path=args.content_manifest,
                integrity_path=args.integrity_report,
                publish_ledger_path=args.publish_ledger,
                generation_ledger_path=args.generation_ledger,
                rights_authority_ledger_path=args.rights_authority_ledger,
                recorded_at=args.recorded_at,
            )

        result = planner()
        if args.apply:
            if not args.expected_index_sha256 or not args.expected_integrity_sha256:
                raise FRESH.FreshTargetError(
                    "--apply requires --expected-index-sha256 and --expected-integrity-sha256 from a fresh preview"
                )
            FRESH._hex(args.expected_index_sha256, "expected_index_sha256")
            FRESH._hex(args.expected_integrity_sha256, "expected_integrity_sha256")
            if result["integrity_sha256"] != args.expected_integrity_sha256:
                raise FRESH.FreshTargetError("fresh-ready integrity changed after preview; refusing append")

            def locked_planner() -> dict[str, Any]:
                locked = planner()
                if locked["integrity_sha256"] != args.expected_integrity_sha256:
                    raise FRESH.FreshTargetError("fresh-ready integrity changed after preview; refusing append")
                return locked

            result = TERMINAL.append_planned_record(
                workspace,
                args.expected_index_sha256,
                locked_planner,
            )
            result["schema_version"] = "fresh-publish-target-registration-result.v1"
        else:
            result["write_performed"] = False
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (FRESH.FreshTargetError, TERMINAL.RegistrationError, OSError, RuntimeError) as exc:
        print(json.dumps({
            "schema_version": "fresh-publish-target-registration-result.v1",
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
