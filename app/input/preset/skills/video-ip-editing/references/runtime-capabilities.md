# 运行清单声明

本文件内容由 build 82 的 `SKILL.md` 原文逐字移入（chat E，E6-1，SKILL.md 精简到 4,000 字以内）；规则与措辞未改。文中相对链接以本技能根目录（`SKILL.md` 所在目录）为准。

<!-- BEGIN RUNTIME CAPABILITIES -->
运行清单声明（由构建输入生成；不是业务能力或验收结果）：
- manifest SHA-256: c65acb41c57e2ea081c3e071321bd2c12200d90168c8a9d18281b75d1f197f01
- minimum_macos: 15.0; acceptance_scope: NATIVE_CAPABILITIES_VERIFIED_LOCAL_CONSUMER_TESTS_PENDING_ROOT_SIGNING_AND_INSTALL
- filters: abuffer, abuffersink, afade, aformat, alimiter, amix, anull, aresample, asetpts, ashowinfo, astats, atrim, avgblur, blackdetect, buffer, buffersink, colorchannelmixer, colorlevels, colorspace, concat, crop, curves, ebur128, fade, format, fps, gblur, hflip, hue, loudnorm, null, overlay, pad, rotate, scale, select, setpts, showinfo, silencedetect, tonemap, transpose, trim, vflip, volume, zscale
- decoders: aac, flac, h263, h264, hevc, mjpeg, mp3float, mpeg4, opus, pcm_s16le, png, vorbis
- encoders: aac, h263, h264_videotoolbox, libopenh264, mpeg4, pcm_s16le, png, rawvideo, wrapped_avframe
- demuxers: concat, flac, image2, image2pipe, mov,mp4,m4a,3gp,3g2,mj2, mp3, ogg, wav
- muxers: image2, image2pipe, mov, mp4, null, rawvideo, s16le, wav
滤镜、编解码器存在不证明 ED-06/07/08/09/10/11 已接通或通过。以本次工具结果及相应验收为准；缺失、未实现、未验能力继续门控，不能承诺调色、响度、HDR 转换、单层字幕、一次最终编码或静音裁剪。
<!-- END RUNTIME CAPABILITIES -->
