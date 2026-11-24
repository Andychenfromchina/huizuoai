---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-06-session-format-v5

English | [中文](2026-11-06-session-format-v5.zh.md)

## Summary

Advances the declared SessionHeader.version from 4 to 5, adds the optional accountOwner block carrying exactly one canonical platform origin and one non-empty member id, and acknowledges the request-tracing vocabulary: the request/images, request/phases, and request/recovery event roots plus the optional requestTrace field on assistant/message and assistant/attempt payloads.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-06-session-format-v5
baseline: false
changes:
  - root: "SessionHeader"
    previous: "2026-09-16-session-format-v4"
    after: "009d370296ad52ac9470e02c775d6a58c16a0ec9969122cd25e14f4dc519584a"
    decision: version-bump
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "ecd8c79d23c08a9115bf3d3af6bf881a926a001bee624a0481ab54e3d4472aab"
    decision: version-bump
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "ca230dcda994218bf4495720d4f029ad1ddd6b3880d18c8f6df130a6380e5a91"
    decision: version-bump
  - root: "event:request/images"
    previous: null
    after: "544ad26c9eab1a17864f195abd3d5081fcd2297b6fe732353c0ba45aee63ca2e"
    decision: version-bump
  - root: "event:request/phases"
    previous: null
    after: "354202f96c135d9718515b64e3f744b8eb4b2c542dbc48b7d8214f44e5d06362"
    decision: version-bump
  - root: "event:request/recovery"
    previous: null
    after: "498e51b2a91b45dc03b49ef3c8a282d2aa4b6bd0c3358dd3ef4eca1b90c34435"
    decision: version-bump
```

<a id="compatibility"></a>
## Compatibility

This is a version-bump: account ownership is product-visible and must never be inferred or silently dropped, so a V4 reader must not admit a V5 header as V4. The V4-to-V5 edge migrates a released V4 header by preserving every field, stamping version 5, and validating the ownership block when present; a missing block stays missing. V5 readers accept released V4 artifacts only through that build-static catalog edge, and V4 readers refuse V5 headers through the existing version discriminator, so both read directions are explicit. Live forks additionally record their source in the existing optional parentSession field and carry a present owner forward; readers already retain historical fork lineage in that field, so no new reader obligation arises. The three request-tracing events are appended only after their assistant settlement commits and always carry the envelope's ignorable marker, so a reader that predates them retains and skips them without misreading the log; the optional requestTrace field on assistant payloads is absent from older records and its absence carries no meaning.

<a id="verification"></a>
## Verification

verify-persistence-formats passes v0 through v5, and the archived V4 inventory differs from the current V5 inventory only in the roots this record declares; gen-persistence-catalog --check and gen-session-format-catalog --check pass on the regenerated artifacts. The account-owner behavior suite passes 5/5 (V5 writer pin, snapshotAccountOwner validation, creation-metadata propagation, restore retention and refusal, fork lineage with owner carry), the V4-to-V5 behavior suite passes 25/25, the V5 compatibility suite passes 7/7 including the writer pin, the request-events vocabulary regression passes 5/5, the request-trace wiring suites pass 7/7 (agent emitter) and 4/4 (deepseek adapter observation), and the WS01 core-runtime regression passes 5/5. Official vitest aggregates and build:check remain unrun in this offline environment.

<a id="dev-note"></a>
## Dev Note

None.
