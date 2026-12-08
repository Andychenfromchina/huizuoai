---
description: "Manage member-owned video settings, render local revisions, and inspect the files registered to each work."
kind: "package-reference"
---

# @deepseek-ai/dsh-video-settings

English | [中文](README.zh.md)

## Summary

Manage member-owned video settings, render local revisions, and inspect the files registered to each work.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Read the current task before editing its settings. A local render records its operation and version. Read the work card to see which outputs are available.

<a id="understand-the-implementation"></a>
## Understand the implementation

The same member-scoped engine serves the settings page and task tools. Render results carry the operation receipt to the delivery observer.

When revising a delivered caption, the card offers cuts at verified source word starts. Corrected text keeps its spelling and timing. A word without sufficient timing evidence stays within its caption.

The [subsystem reference](../../../docs/subsystems/video-settings.md) describes the service interface.

<a id="model-experience"></a>
## Model Experience

### Local video tools

#### What the model sees

The model can call `video_settings`, `video_settings_render`, and `video_cards`. Each call returns its own structured result.

#### Token effect

Tool declarations and returned results contribute input tokens when included in the conversation. A render can return a separate receipt for a new version.

#### KV Cache effect

A result appends to the conversation. Reading a card preserves the existing request prefix.

## Known Limitations and Deferred Work

- A successful local render establishes the registered media output. Platform submission and review require their own evidence.

<a id="dev-note"></a>
### Dev Note

None.
