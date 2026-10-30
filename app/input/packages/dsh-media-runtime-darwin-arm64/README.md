# Subtitle and silence native runtime candidate (2026-10-29)

Version `0.1.7-ffmpeg8.0.3.subtitle-silence.1` adds `ametadata`, `subtitles`, and `ass` filters, `subrip` and `ass` decoders, and `srt` and `ass` demuxers. Existing capabilities remain present in fresh tables from the signed binaries.

libass 0.17.5, FreeType 2.15.0 (FTL), HarfBuzz 15.0.0 (Old MIT), and FriBidi 1.0.17 are linked statically. CoreText provides system font discovery; fontconfig and libunibreak are disabled. The package still requires macOS 15 or later because its unchanged helper retains that floor; FFmpeg and new dependencies target macOS 13. Meson, Ninja, and Python are build-only tools.

The FFmpeg/FFprobe bytes are Developer ID signed and pinned by this manifest and binding. The helper is unchanged. Current evidence covers native compilation, 16/16 native regressions (109 commands), signature verification, current capability tables, and caption/silence tool retests of the pre-signing native build. Full application build checks, installation, launch, video-card business acceptance, and complete Chinese listening review are NOT_RUN. Rendering/probing does not establish business acceptance or listening quality.

`build/recipe-subtitle-silence.json` records the current configure options, static dependency recipes, source pins, and relative evidence labels. Corresponding source archives and build records are retained with the build evidence; this does not claim a new GitHub source release. `licenses/SUBTITLE-SILENCE-NOTICES.txt` and the added original license copies describe the current dependency set. Portions of this software are copyright © 2026 The FreeType Project (https://freetype.org). All rights reserved.

The material below is retained historical context. Its statements about ad-hoc-only signatures, absent libass, or prior acceptance describe those earlier candidates and are superseded by the current description above.

---

# Editing44 native audio specification candidate

Adds pcm_s24le, pcm_s32le, pcm_f32le and alac encoder+decoder pairs to the fixed color runtime.
All previous codecs, filters, bitstream filters, muxers, demuxers and protocols are retained.
PCM WAV/MOV preserve tested16/24/32-bit integer and finite32-bit float payloads exactly, including
nonzero low bits, channel differences and float signed zero.
ALAC MP4 preserves16-bit and24-bit integer input in tested cases. This FFmpeg encoder forces s32p
to24-bit:32-bit integer loses low8 bits; float is converted/quantized to integer. Do not promise
original32-bit/float preservation via ALAC. Use explicit PCM WAV/MOV for those original representations.
Actual codec/sample_fmt/bits_per_raw_sample/rate/channels/sample count/timing are in DELIVERY.json.
bits_per_raw_sample is absent for PCM16/float32 in ffprobe; bits_per_sample plus byte roundtrip
verify those representations. Do not mistake planar s32 storage for32-bit ALAC precision.
H264 unknown/tv2/2/2/0 remains conditional on original source facts; tagged/full-range sources
must retain their own tags and range. Existing Opus EOF diagnosis is limited to the three fixed fixtures.
No helper, public JS resolver, Host/Engine/Python/profile or consumer policy changes.
Native binaries are LINKER_ADHOC_ONLY. ROOT formal signing changes bytes; refresh native hashes,
runtime-manifest, binding and cumulative descriptor after signing.
Retain the fixed original native source/dependency archive and this native-audio-build-materials.tar.gz
supplement as pinned in build/recipe-audio-spec.json. Independent reproducible rebuild NOT_RUN.

Repository migration: `historical-builds/` and `historical-build-home` in the
manifest, recipes and notices are relative labels for the original build inputs,
not installed paths or a new executable recipe. The original owner-local prefix
has been removed; archive names, source hashes, binary hashes and license text
are unchanged. Rebuilding those native inputs still requires the referenced
source companions. Do not resolve these labels against the current working
directory or silently use another FFmpeg. The package resolver reads only its
fixed package directory and verifies the migrated manifest with `binding.mjs`.
