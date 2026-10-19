#!/usr/bin/python3
"""Compatibility refusal shim for the retired local-edit validator contract.

The only canonical source preview is preview_local_edit_publish_target.py.
This legacy entrypoint deliberately never validates, appends, reads authority,
or returns success. Keeping a stable refusal avoids accidentally reviving the
conflicting LOCAL_REAL_FOOTAGE_EDIT_V1 contract from older automation.
"""

from __future__ import annotations

import json
import sys
from typing import Any


def refusal() -> dict[str, Any]:
    return {
        "schema_version": "local-edit-publish-target-preview.v1",
        "status": "BLOCKED_HOST_ADOPTION_REQUIRED",
        "authoritative": False,
        "append_allowed": False,
        "reason_codes": [
            "LEGACY_LOCAL_EDIT_VALIDATOR_RETIRED",
            "USE_CANONICAL_PREVIEW_LOCAL_EDIT_PUBLISH_TARGET",
        ],
        "canonical_profile": "HUMAN_REAL_FOOTAGE_EDIT",
        "canonical_manifest": "publish-manifest-local-edit.json",
        "canonical_manifest_schema": "local-edit-publish-manifest.v1",
        "requested_platforms": ["douyin", "wechat_channels"],
        "aigc_disclosure": "NOT_APPLICABLE_REAL_FOOTAGE",
        "write_performed": False,
        "platform_calls": 0,
        "host_tool_calls": 0,
        "ledger_reads": 0,
        "ledger_writes": 0,
        "external_writes": 0,
    }


def main(_argv: list[str] | None = None) -> int:
    print(json.dumps(refusal(), ensure_ascii=False, sort_keys=True))
    return 2


if __name__ == "__main__":
    sys.exit(main())
