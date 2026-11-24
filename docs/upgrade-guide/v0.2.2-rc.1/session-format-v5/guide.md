---
kind: upgrade-guide
description: "The Session writer advances to format V5 with an optional accountOwner header block; older builds cannot read V5 artifacts."
---

# Session format V5 adds an optional account owner block

English | [中文](guide.zh.md)

## Change

The Session writer now stamps `SessionHeader.version: 5`. V5 headers are identical to V4 except for one optional `accountOwner` block naming exactly one canonical platform origin and one non-empty member id; event coordinates, payloads, compact runs, and physical framing are unchanged. Released V4 artifacts still open: the build-static catalog migrates them through the V4-to-V5 edge, and the stored V4 source stays unchanged. Builds without the V5 reader refuse V5 artifacts and never fall back to a predecessor generation. Anyone sharing a Session home with older builds, or parsing JSONL headers directly, observes this change.

## Migration

1. Open existing V4 Sessions with the new build and let the catalog publish V5 successors; do not rename or edit stored files.
2. Keep every build that shares one Session home at a V5-capable version once successors exist; older builds refuse the newer generation.
3. Update direct JSONL consumers to accept header version 5 and the optional `accountOwner` block; treat a missing block as no owner rather than inferring one.
4. Confirm the migration by reading a successor header: it reports `version: 5`, and the V4 source file beside it is byte-identical to before.
