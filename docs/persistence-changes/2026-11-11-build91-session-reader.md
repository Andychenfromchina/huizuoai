---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-11-build91-session-reader

English | [中文](2026-11-11-build91-session-reader.zh.md)

## Summary

Adds optional account ownership to JSONL Session headers and an optional reasoning-effort source to model selections.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-11-build91-session-reader
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-09-11-initial"
    after: "6e2a7adfaa1a4a6b516df43d08f061e9250544605a5d8204564953472a134e34"
    decision: same-version
  - root: "event:model/selection"
    previous: "2026-09-11-initial"
    after: "a840bf69afa840c86ce38ef2d2c663821c92ca1c13823f6220f9f313b9aa860a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records without either optional field remain valid and retain automatic effort routing and the prior ownership interpretation. accountOwner is preserved only from a valid historical owner and is never inferred; other unknown fields still fail safely. reasoningEffortSource is accepted only as user together with an explicit effort; absence remains automatic, and the marker never enters provider configuration. Readers that do not recognize a new field may reject it explicitly without assigning a different owner or effort. These behaviors do not require a Session-header version transition.

<a id="verification"></a>
## Verification

V4-to-V5 migration tests: 24/24; preserved backup migration: 21/21 recovered and 151/151 current after reopen; T4 effort and selection-source tests: 16/16; Agent and AgentLoop model/request tests: 44/44; model selector component tests: 60/60.

<a id="dev-note"></a>
## Dev Note

None.
