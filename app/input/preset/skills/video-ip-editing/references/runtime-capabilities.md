# 运行清单声明

以下摘要来自同一发行输入 `app/input/packages/dsh-media-runtime-darwin-arm64/runtime-manifest.json`，随该清单同步；运行时解析仍由产品原解析器校验 manifest 和二进制。

<!-- BEGIN RUNTIME CAPABILITIES -->
运行清单声明（由构建输入生成；不是业务能力或验收结果）：
- manifest SHA-256: bc61738efcd07d16052d14264b9f07b1b9354edb2db39954324679c9093e5b34
- version: 0.1.7-ffmpeg8.0.3.subtitle-silence.1; target: darwin-arm64; ffmpeg_version: 8.0.3-huizuo.11-subtitle-silence
- minimum_macos: 15.0; acceptance_scope: NATIVE_BUILD_SIGNED_BINDING_AND_TWO_TOOL_RETESTS_ONLY_INSTALL_AND_BUSINESS_NOT_RUN
- filters: abuffer, abuffersink, afade, aformat, alimiter, ametadata, amix, anull, aresample, asetpts, ashowinfo, ass, astats, atempo, atrim, avgblur, blackdetect, buffer, buffersink, colorchannelmixer, colorlevels, colorspace, concat, crop, curves, ebur128, fade, format, fps, gblur, hflip, hue, loudnorm, null, overlay, pad, rotate, scale, select, setpts, showinfo, silencedetect, subtitles, tonemap, transpose, trim, vflip, volume, zscale
- decoders: aac, alac, ass, flac, h263, h264, hevc, mjpeg, mp3float, mpeg4, opus, pcm_f32le, pcm_s16le, pcm_s24le, pcm_s32le, png, subrip, vorbis, vp8, vp9
- encoders: aac, alac, h263, h264_videotoolbox, hevc_videotoolbox, libopenh264, mpeg4, pcm_f32le, pcm_s16le, pcm_s24le, pcm_s32le, png, rawvideo, wrapped_avframe
- demuxers: ass, concat, flac, image2, image2pipe, matroska,webm, mov,mp4,m4a,3gp,3g2,mj2, mp3, ogg, srt, wav
- muxers: image2, image2pipe, mov, mp4, null, rawvideo, s16le, wav
清单声明与其中历史验收只证明各自记载的范围，不代表本次 App 制作、字幕、封面、交付、人工听辨或平台发布已经通过。以本次实际工具结果及相应验收为准；未执行项保留 NOT_RUN，不能把能力存在当作业务通过。
<!-- END RUNTIME CAPABILITIES -->
