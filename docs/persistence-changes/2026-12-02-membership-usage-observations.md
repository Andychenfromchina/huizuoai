---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-membership-usage-observations

English | [中文](2026-12-02-membership-usage-observations.zh.md)

## Summary

The membership trace records receipt of usage and its settlement as separate observations on request phases and recovery events.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-membership-usage-observations
baseline: false
changes:
  - root: "event:request/phases"
    previous: "2026-11-06-session-format-v5"
    after: "9c3d63618070d15b9f1e7f2ff98a25dd397c619dd7109196a67b433a4d3c2f22"
    decision: same-version
  - root: "event:request/recovery"
    previous: "2026-11-06-session-format-v5"
    after: "1eefcb49497843ba794c67960430e96d1fced296fbda94705be9970a6e30d730"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The preceding Build 109 reader and the current reader accept the existing usage_persistence phase and the usage_received and usage_settlement phases. The events carry observations and preserve the original request identity. Reading a stored observation does not submit usage or perform settlement.

<a id="verification"></a>
## Verification

The Build 109 and candidate validation modules have identical bytes. For each event type the reader accepted all three usage phases, rejected an unrecognized phase, and rejected a recovery observation carrying another request ID.

<a id="dev-note"></a>
## Dev Note

None.
