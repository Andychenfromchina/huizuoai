---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-scheduled-first-step-code

English | [中文](2026-12-01-scheduled-first-step-code.zh.md)

## Summary

The first pre-step rejection can include a stable code on the existing blocked turn ending.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-scheduled-first-step-code
baseline: false
changes:
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "019584ef326ec45e1da95e8567480b5e7ceb87b3296856893784d8e5a2d6b6d6"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The code is optional. Existing readers continue to dispatch on reason.kind, and existing blocked records retain their original meaning. A missing code leaves the cause unknown.

<a id="verification"></a>
## Verification

The agent-loop interception suite passed 24 tests. Its pre-step rejection cases assert both reason shapes and verify that the loop opens no step and issues no model request.

<a id="dev-note"></a>
## Dev Note

None.
