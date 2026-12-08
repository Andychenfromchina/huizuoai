# HuiZuo ImageMagick native cover runtime

English | [中文](README.zh.md)

ImageMagick 7.1.2-34, arm64, rebuilt from the recorded original sources for macOS 13.0 using the Apple toolchain. PNG, JPEG and FreeType CJK rendering are statically linked. zlib, libc++ and libSystem are supplied by macOS. All static dependencies were rebuilt at target 13.0; no Mach-O headers were patched.

Invoke bin/magick using an argv array and an explicit existing Chinese font path. The integrating Host must retain source identity, output isolation, cancellation/failure handling and completed-image validation.

Original Chinese portrait/landscape covers, PNG/JPEG round-trip, and relocation to a Chinese path containing spaces passed on the current Mac. All five decoded images exactly match prior accepted outputs. Actual macOS 13 machine execution, final App integration/signing/notarization, installation and video-card acceptance have not been run for this input. This is PRE_SIGN_INPUT_NOT_FINAL with a linker adhoc signature only.

This software is based in part on the work of the Independent JPEG Group and uses the FreeType Project under the FreeType License. See licenses/ for original complete notices. Existing product fonts retain their separate OFL terms. Distribution review remains pending.
