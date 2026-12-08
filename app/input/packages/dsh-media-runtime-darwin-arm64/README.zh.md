# 字幕与静音检测原生运行时候选（2026-10-29）

[English](README.md) | 中文

版本 `0.1.7-ffmpeg8.0.3.subtitle-silence.1` 增加 `ametadata`、`subtitles`、`ass` 滤镜，`subrip`、`ass` 解码器，以及 `srt`、`ass` 解复用器。重新从已签名二进制提取的能力表仍包含原有能力。

libass 0.17.5、FreeType 2.15.0（FTL）、HarfBuzz 15.0.0（Old MIT）及 FriBidi 1.0.17 均静态链接。系统字体由 CoreText 查找，fontconfig 和 libunibreak 已禁用。FFmpeg 及新增依赖面向 macOS 13，原辅助程序的最低系统要求仍为 macOS 15，因此整包仍需 macOS 15 或更高版本。Meson、Ninja、Python 仅在构建时使用。

FFmpeg/FFprobe 已通过 Developer ID 签名，清单与绑定固定其实际字节。辅助程序未变。现有证据包括原生编译、16/16 项原生回归（109 条命令）、签名校验、当前能力表，以及签名前原生构建的字幕与静音工具复测。完整应用构建、安装、启动、视频卡业务验收和完整中文听审均为 NOT_RUN。单次渲染或探测不能证明业务和听感已通过。

`build/recipe-subtitle-silence.json` 记录当前 configure 选项、静态依赖构建方法、源文件摘要及证据的相对标识。对应源码归档和构建记录随证据保留，未据此声称已在 GitHub 发布新源码。`licenses/SUBTITLE-SILENCE-NOTICES.txt` 与新增的原始许可副本记载当前依赖。部分软件版权 © 2026 The FreeType Project（https://freetype.org），保留所有权利。

以下为历史记录。关于临时签名、缺少 libass 或先前验收的描述只适用于当时的候选，当前合同以上述说明为准。

---

# Editing44 原生音频规格候选

在固定的色彩运行时上增加 pcm_s24le、pcm_s32le、pcm_f32le 和 alac 的编解码器，保留全部原编解码器、滤镜、比特流滤镜、封装器、解复用器与协议。测试中的 16/24/32 位整型和有限的 32 位浮点 PCM WAV/MOV 数据逐字节保真，包括非零低位、声道差异和浮点正负零。测试中的 ALAC MP4 保留了 16/24 位整型。此 FFmpeg 编码器强制将 s32p 按 24 位编码，32 位整型会丢失低 8 位，浮点会量化为整数。需要保留原 32 位整型或浮点时显式使用 PCM WAV/MOV。实际 codec、sample_fmt、bits_per_raw_sample、采样率、声道、样本数和时间信息见 DELIVERY.json。ffprobe 对 PCM16/float32 不输出 bits_per_raw_sample，可用 bits_per_sample 和字节往返校验。平面 s32 存储不代表有 32 位 ALAC 精度。H264 的 unknown/tv2/2/2/0 只适用于相应原始输入，带标签或全范围的输入必须保留自身标签及范围。现有 Opus EOF 诊断只适用于三个固定夹具。辅助程序、公共 JS 解析器、Host、Engine、Python、profile 和调用方策略均未变。原生二进制当时为 LINKER_ADHOC_ONLY。ROOT 正式签名会改变字节，签后须更新原生摘要、runtime-manifest、绑定和累计描述文件。按 build/recipe-audio-spec.json 保留固定的原始源码与依赖归档，以及本次补充的 native-audio-build-materials.tar.gz。独立可复现重编为 NOT_RUN。

仓库迁移后，清单、配方和声明中的 `historical-builds/`、`historical-build-home` 是原始构建输入的相对标识。它们不提供安装路径或新的可执行构建流程。已移除原负责人的本地路径前缀，原归档名、源码摘要、二进制摘要和许可文本均保留。重建仍需记录中列出的配套源码。不要相对当前工作目录解析这些标识或自动改用其他 FFmpeg。包解析器只读取固定的包目录，并通过 `binding.mjs` 验证迁移后的清单。
