---
description: "Member subtitle, cover and editing drafts with font and video model choices."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-video

English | [中文](README.zh.md)

## Summary

Users can edit subtitle, cover and editing drafts, choose fonts from the Host catalog, and inspect video model choices. Unavailable saved choices remain visible until explicitly replaced. Editing presentation settings does not establish media generation; the Host owns generation readiness.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

This Client plugin presents member-owned subtitle, cover and editing drafts through the existing video-settings service. It belongs to the [Web Client subsystem](../../../docs/subsystems/web-client.md).

### Cover preview text

Douyin, WeChat Channels and Kuaishou cover editors initialize both orientations with title “全自动工作” and subtitle “会说更会工作的员工”. Selecting a draft or explicitly resetting restores these preview texts; refreshing without replacing the draft or preview keeps the current input. These are preview inputs: saving defaults stores styles, not title text, and does not change existing work content. Subtitle sample text and other platforms keep their own defaults.

### Font choices

`StyleControls` uses the Host catalog without substituting or rewriting `fontId`. Common family names and weights have locale-owned display aliases. Unknown families keep their supplied label, and unknown styles keep their original text. Missing fonts remain unavailable until the user explicitly chooses an available face; glyph warnings and the recommendation evidence remain Host-owned.

`ChoiceField` renders contiguous groups as non-interactive headings in the shared `Menu`. The single list uses the primitive's viewport height limit and internal scroll region. Arrow keys, Home and End move focus, Tab selects, and Escape closes without changing the field.

### Video model selection

A generation plan without a provider inherits the current member's saved Ark default only when the public catalog and plan inspection agree on its configuration, revision, model and endpoint. Existing selections remain unchanged. The menu offers Seedance 2.0 and 2.5 for that configuration; an unavailable saved selection remains visible until explicitly replaced. Missing defaults lead to the existing model settings page. Initialization writes the existing plan draft once per default selection and does not generate media.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Styling

Neutral borders use the shared 0.5px hairline. Focus outlines use the theme's modality-aware color while retaining each control's outline width and offset; selected-state borders and preview guides remain independent.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Shared primitives](../ui-primitives/README.md): menus and modals.
- [Theme](../ui-theme/README.md): shared styling tokens.
- [Web styling](../../../docs/web-styling.md): component styling rules.

<a id="model-experience"></a>
## Model Experience

Font labels and menu navigation add no model-visible input, tokens or KV-cache content. Video model choices use the existing plan provider fields without adding role preferences or configuration forms. Only an explicit selection passes the original font identity to the existing draft callback.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

Verification remains bounded by these conditions.

- A saved local portrait and voice do not establish remote generation readiness. The existing Host inspection and generation consumer continue to reject unsupported local media bindings.
- The display dictionary covers common fonts, not every installed font. DOM tests cover selection and focus; actual wheel movement, viewport bounds and zoom require installed UI verification.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
