---
description: "Member-scoped video styles, fonts, previews and local media controls in the existing Web client."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-video

English | [中文](README.zh.md)

## Summary

This package registers video style settings, subtitle ratio drafts, cover previews, local media controls and the existing conversation bindings. It keeps Host drafts and member identity authoritative. Platform covers display only backend-rendered previews; subtitle ratio schematics remain separate from rendered results.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Activating the video settings page reads metadata and then loads the font catalog required by the first subtitle or cover preview. Users do not need to open the font selector to trigger that read. Font loading shares an in-flight request and never replaces the selected draft or local edits. A failed font read leaves an explicit manual reload action; it does not retry in the background.

Subtitle ratios use each draft's own font. Cover previews bind the title, subtitle, canvas, target and member scope. Resource and media failures preserve the current draft and identify the failed projection instead of substituting a completed render.

The cover page displays only current backend-rendered portrait and landscape images. A missing, stale or mismatched result shows a pending message. Opening the cover page, switching platform or orientation, and changing style or text schedules the existing Preview action for both orientations after a brief edit debounce. Preview remains available for manual refresh. Preview does not save defaults, produce a work or publish it. Fit to width calculates sizes from text and available width; the displayed manual sizes apply only in Manual mode. Title-to-subtitle line spacing is measured between line origins in title font sizes. These labels do not change stored settings.

The cover copy dialog lists other platforms in the selected orientation. After copying, each target draft can be saved independently.

<a id="understand-the-implementation"></a>
## Understand the implementation

The controller separates metadata, font and capability reads, preview loads, selection and writes. Read results are tied to the current member, selected draft and preview input. Closing the page or changing members cancels the page's pending reads without cancelling a Host task or provider task. No periodic refresh is started by font loading.

<a id="model-experience"></a>
## Model Experience

### Browser previews

#### What the model sees

Subtitle and cover previews appear in the settings page. A draft edit does not send a `video_settings_render` tool result to the model.

#### Token effect

Previewing a draft creates no model request or input tokens.

#### KV Cache effect

A local preview leaves the model request prefix unchanged.

## Known Limitations and Deferred Work

- Subtitle ratio schematics are not the formal ffmpeg/Pillow render. Previewing sample content does not prove exported visual quality, subtitle accuracy or publication for different production content.
- Font availability is a Host resource fact; browser fallback text is not evidence that the requested font was applied by the formal renderer.
- The package still relies on the actual Host and native runtime for playable media, files and final production checks.

<a id="dev-note"></a>
### Dev Note

None.
