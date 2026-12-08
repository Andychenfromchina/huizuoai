# Shared subtitle pixels for single-frame previews and timed video overlays.
import argparse, ctypes, hashlib, json, math, subprocess, wave, io, re, os, stat, struct, time, shutil, selectors, sys, copy
from pathlib import Path
from fractions import Fraction
from PIL import Image, ImageDraw
from font_resources import verified_font, default_fonts
from render_ingest import POLICY, PCM_LIMIT
CLASSIC = {
    'enabled': True, 'referenceCanvas': {'width': 1080, 'height': 1920},
    'fontId': 'classic-subtitle', 'fontSizePx': 74, 'color': '#FFFFFF',
    'stroke': {'enabled': True, 'color': '#121212', 'widthPx': 14},
    'x': .5, 'y': .816, 'align': 'center', 'maxLines': 1,
    'maxCharsPerLine': 12, 'lineSpacingPx': 0, 'safeLeft': .04,
    'safeRight': .04, 'overflow': 'fit-font',
}



def _geometry_require(condition, reason):
    if not condition:
        raise ValueError("GEOMETRY_" + reason)


def _uncropped_hevc_sps(nal, config):
    """Restricted single-layer Main/Main10 SPS; unimplemented syntax fails closed."""
    _geometry_require(2 < len(nal) <= 16384 and nal[:2] == b"\x42\x01", "SPS_HEADER")
    rbsp, zeros, offset = bytearray(), 0, 2
    while offset < len(nal):
        value = nal[offset]
        if zeros == 2:
            if value == 3:
                _geometry_require(offset + 1 < len(nal) and nal[offset + 1] <= 3, "SPS_ESCAPE")
                zeros = 0
                offset += 1
                continue
            _geometry_require(value > 2, "SPS_ESCAPE")
        rbsp.append(value)
        zeros = zeros + 1 if value == 0 else 0
        offset += 1
    bits = "".join(format(value, "08b") for value in rbsp)
    position = 0

    def read(count):
        nonlocal position
        _geometry_require(0 <= count <= 48 and position + count <= len(bits), "SPS_TRUNCATED")
        value = int(bits[position:position + count] or "0", 2)
        position += count
        return value

    def ue(maximum):
        leading = 0
        while read(1) == 0:
            leading += 1
            _geometry_require(leading <= 31, "SPS_GOLOMB_LIMIT")
        value = (1 << leading) - 1 + read(leading)
        _geometry_require(value <= maximum, "SPS_VALUE_LIMIT")
        return value

    read(4)  # sps_video_parameter_set_id
    _geometry_require(read(3) == 0 and read(1) == 1, "SPS_TEMPORAL_LAYERS")
    _geometry_require(read(2) == 0, "SPS_PROFILE_SPACE")
    read(1)  # tier
    profile = read(5)
    compatibility = read(32)
    _geometry_require(profile in (1, 2) and compatibility & (1 << (31 - profile)), "SPS_PROFILE")
    read(4)  # source constraint flags
    _geometry_require(read(44) == 0, "SPS_PROFILE_CONSTRAINTS")
    read(8)  # level
    _geometry_require(bytes(rbsp[1:13]) == config[1:13], "HVCC_PROFILE_MISMATCH")
    ue(15)  # SPS id
    _geometry_require(ue(3) == 1, "SPS_CHROMA_FORMAT")
    width, height = ue(4096), ue(4096)
    _geometry_require(width > 0 and height > 0, "SPS_DIMENSIONS")
    # Reject the flag itself, including offsets FFmpeg would silently discard.
    _geometry_require(read(1) == 0, "SPS_CONFORMANCE_WINDOW")
    depth_luma, depth_chroma = ue(8), ue(8)
    _geometry_require(depth_luma == depth_chroma and depth_luma in (0, 2)
                      and (profile == 2 or depth_luma == 0), "SPS_BIT_DEPTH")
    _geometry_require(config[16] & 3 == 1 and config[17] & 7 == depth_luma
                      and config[18] & 7 == depth_chroma, "HVCC_FORMAT_MISMATCH")
    ue(12)  # log2_max_pic_order_cnt_lsb_minus4
    read(1)  # ordering_info_present; one layer in either branch
    buffering = ue(15)
    _geometry_require(ue(15) <= buffering, "SPS_REORDER_LIMIT")
    ue(2 ** 32 - 2)  # max_latency_increase_plus1
    min_cb, diff_cb = ue(3), ue(3)
    min_tb, diff_tb = ue(3), ue(3)
    _geometry_require(min_cb + diff_cb <= 3 and min_tb + diff_tb <= 3
                      and min_tb + 2 <= min_cb + 3, "SPS_BLOCK_SIZES")
    ue(4)  # max_transform_hierarchy_depth_inter
    ue(4)  # max_transform_hierarchy_depth_intra
    _geometry_require(read(1) == 0, "SPS_SCALING_LIST_UNSUPPORTED")
    read(1)  # amp_enabled
    read(1)  # sample_adaptive_offset_enabled
    _geometry_require(read(1) == 0, "SPS_PCM_UNSUPPORTED")
    for index in range(ue(64)):
        if index:
            _geometry_require(read(1) == 0, "SPS_PREDICTED_RPS_UNSUPPORTED")
        negative, positive = ue(15), ue(15)
        _geometry_require(negative + positive <= 16, "SPS_RPS_LIMIT")
        for _ in range(negative + positive):
            ue(32767)  # delta_poc_minus1
            read(1)  # used_by_curr_pic
    _geometry_require(read(1) == 0, "SPS_LONG_TERM_REFS_UNSUPPORTED")
    read(1)  # temporal_mvp_enabled
    read(1)  # strong_intra_smoothing_enabled
    if read(1):  # vui_parameters_present
        # This fallback is only for unspecified SAR. A present VUI SAR is not inferred.
        _geometry_require(read(1) == 0, "SPS_EXPLICIT_ASPECT")
        if read(1):  # overscan_info_present
            read(1)
        if read(1):  # video_signal_type_present
            _geometry_require(read(3) <= 5, "SPS_VIDEO_FORMAT")
            read(1)
            if read(1):
                read(24)
        _geometry_require(read(1) == 0, "SPS_CHROMA_LOCATION_UNSUPPORTED")
        read(1)  # neutral_chroma_indication
        _geometry_require(read(1) == 0, "SPS_FIELD_SEQUENCE_UNSUPPORTED")
        read(1)  # frame_field_info_present
        _geometry_require(read(1) == 0, "SPS_DEFAULT_DISPLAY_WINDOW")
        if read(1):  # vui_timing_info_present
            _geometry_require(read(32) > 0 and read(32) > 0, "SPS_TIMING")
            if read(1):
                ue(2 ** 32 - 2)
            _geometry_require(read(1) == 0, "SPS_HRD_UNSUPPORTED")
        _geometry_require(read(1) == 0, "SPS_BITSTREAM_RESTRICTION_UNSUPPORTED")
    _geometry_require(read(1) == 0, "SPS_EXTENSION_UNSUPPORTED")
    _geometry_require(read(1) == 1 and len(bits) - position < 8
                      and not any(bit == "1" for bit in bits[position:]), "SPS_TRAILING_BITS")
    return width, height


def _mp4_square_canvas(source, width, height):
    """Read bounded MP4 metadata only; never scan/copy media samples."""
    identity = (65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824)
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(fd)
        _geometry_require(stat.S_ISREG(before.st_mode), "SOURCE_NOT_REGULAR")
        read_bytes, box_count = 0, 0

        def read(offset, count):
            nonlocal read_bytes
            _geometry_require(0 <= offset and 0 <= count and offset + count <= before.st_size
                              and read_bytes + count <= 65536, "METADATA_BOUNDS")
            value = os.pread(fd, count, offset)
            read_bytes += len(value)
            _geometry_require(len(value) == count, "METADATA_TRUNCATED")
            return value

        def boxes(start, end):
            nonlocal box_count
            result = []
            while start < end:
                _geometry_require(end - start >= 8, "BOX_TRUNCATED")
                size, kind = struct.unpack(">I4s", read(start, 8))
                header = 8
                if size == 1:
                    _geometry_require(end - start >= 16, "BOX_TRUNCATED")
                    size = struct.unpack(">Q", read(start + 8, 8))[0]
                    header = 16
                if size == 0:
                    size = end - start
                _geometry_require(header <= size <= end - start, "BOX_BOUNDS")
                box_count += 1
                _geometry_require(box_count <= 512, "BOX_COUNT_LIMIT")
                result.append((kind, start + header, start + size))
                start += size
            return result

        def one(children, kind):
            matches = [box for box in children if box[0] == kind]
            _geometry_require(len(matches) == 1, "BOX_MISSING_OR_AMBIGUOUS")
            return matches[0]

        def contents(box, minimum):
            _geometry_require(box[2] - box[1] >= minimum, "BOX_TRUNCATED")
            return read(box[1], minimum)

        top = boxes(0, before.st_size)
        _geometry_require(not any(b[0] in (b"moof", b"clip") for b in top), "FRAGMENT_OR_CLIP")
        one(top, b"ftyp")
        moov = one(top, b"moov")
        movie = boxes(moov[1], moov[2])
        _geometry_require(not any(b[0] in (b"mvex", b"clip") for b in movie), "FRAGMENT_OR_CLIP")
        mvhd = one(movie, b"mvhd")
        version = contents(mvhd, 4)[0]
        _geometry_require(version in (0, 1), "MOVIE_HEADER_VERSION")
        matrix_offset = 36 if version == 0 else 48
        movie_header = contents(mvhd, matrix_offset + 36)
        _geometry_require(struct.unpack_from(">9i", movie_header, matrix_offset) == identity, "MOVIE_MATRIX")
        video_tracks = []
        for track in [box for box in movie if box[0] == b"trak"]:
            children = boxes(track[1], track[2])
            mdia = one(children, b"mdia")
            media = boxes(mdia[1], mdia[2])
            if contents(one(media, b"hdlr"), 12)[8:12] == b"vide":
                video_tracks.append((children, media))
        _geometry_require(len(video_tracks) == 1, "VIDEO_TRACK_COUNT")
        track, media = video_tracks[0]
        _geometry_require(not any(b[0] in (b"tapt", b"clip") for b in track), "TRACK_APERTURE")
        tkhd = one(track, b"tkhd")
        version = contents(tkhd, 4)[0]
        _geometry_require(version in (0, 1), "TRACK_HEADER_VERSION")
        matrix_offset = 40 if version == 0 else 52
        header = contents(tkhd, matrix_offset + 44)
        _geometry_require(struct.unpack_from(">9i", header, matrix_offset) == identity, "TRACK_MATRIX")
        _geometry_require(struct.unpack_from(">II", header, matrix_offset + 36)
                          == (width << 16, height << 16), "TRACK_DIMENSIONS")
        track_id = struct.unpack_from(">I", header, 12 if version == 0 else 20)[0]
        _geometry_require(track_id > 0, "TRACK_ID")
        minf = one(media, b"minf")
        stbl = one(boxes(minf[1], minf[2]), b"stbl")
        stsd = one(boxes(stbl[1], stbl[2]), b"stsd")
        _geometry_require(contents(stsd, 8) == b"\0\0\0\0\0\0\0\1", "SAMPLE_DESCRIPTION_COUNT")
        entries = boxes(stsd[1] + 8, stsd[2])
        _geometry_require(len(entries) == 1 and entries[0][0] == b"hvc1", "SAMPLE_ENTRY")
        entry = entries[0]
        description = contents(entry, 78)
        _geometry_require(struct.unpack_from(">HH", description, 24) == (width, height), "SAMPLE_DIMENSIONS")
        extensions = boxes(entry[1] + 78, entry[2])
        _geometry_require(all(b[0] in (b"hvcC", b"colr") for b in extensions)
                          and sum(b[0] == b"colr" for b in extensions) <= 1, "SAMPLE_APERTURE_OR_EXTENSION")
        hvcc = one(extensions, b"hvcC")
        _geometry_require(23 <= hvcc[2] - hvcc[1] <= 16384, "HVCC_SIZE")
        config = read(hvcc[1], hvcc[2] - hvcc[1])
        _geometry_require(config[0] == 1 and config[21] & 3 == 3
                          and (config[21] >> 3) & 7 == 1 and config[22] == 3, "HVCC_HEADER")
        nals, offset = {}, 23
        for _ in range(config[22]):
            _geometry_require(offset + 3 <= len(config), "HVCC_TRUNCATED")
            array_header, count = struct.unpack_from(">BH", config, offset)
            kind = array_header & 63
            _geometry_require(not array_header & 64 and kind in (32, 33, 34)
                              and kind not in nals and count == 1, "HVCC_PARAMETER_SETS")
            offset += 3
            _geometry_require(offset + 2 <= len(config), "HVCC_TRUNCATED")
            size = struct.unpack_from(">H", config, offset)[0]
            offset += 2
            _geometry_require(2 < size <= len(config) - offset, "HVCC_NAL_BOUNDS")
            nal = config[offset:offset + size]
            _geometry_require(nal[:2] == bytes((kind << 1, 1)), "HVCC_NAL_HEADER")
            nals[kind] = nal
            offset += size
        _geometry_require(offset == len(config), "HVCC_TRAILING_BYTES")
        _geometry_require(_uncropped_hevc_sps(nals[33], config) == (width, height), "SPS_DIMENSIONS_MISMATCH")
        after = os.fstat(fd)
        _geometry_require(all(getattr(before, key) == getattr(after, key)
                              for key in ("st_ino", "st_size", "st_mtime_ns", "st_ctime_ns")), "SOURCE_CHANGED")
        return {"basis": "MP4_TRACK_DISPLAY_GEOMETRY", "sourceSampleAspectRatio": "UNSPECIFIED",
                "codecSampleAspectRatio": "UNSPECIFIED", "width": width, "height": height,
                "trackId": track_id, "trackMatrix": list(identity), "movieMatrix": list(identity),
                "hvcCSha256": hashlib.sha256(config).hexdigest(), "metadataBytesRead": read_bytes}
    finally:
        os.close(fd)


def select_video_stream(probe, prefix="SUBTITLE"):
    """Only an explicit attached_pic flag excludes a cover from the video count."""
    videos = [s for s in probe.get("streams", []) if s.get("codec_type") == "video"
              and s.get("disposition", {}).get("attached_pic") != 1]
    if len(videos) != 1:
        raise ValueError(prefix + "_PIXEL_ASPECT_UNVERIFIED: video stream count")
    video = videos[0]
    if type(video.get("index")) is not int or not 0 <= video["index"] < 1024:
        raise ValueError(prefix + "_PIXEL_ASPECT_UNVERIFIED: video stream index")
    return video


def square_pixel_geometry(source, probe, prefix="SUBTITLE"):
    """Use explicit display geometry, with square pixels when SAR is unspecified."""
    video = select_video_stream(probe, prefix)
    width, height = video.get("width"), video.get("height")
    if (type(width) is not int or type(height) is not int or not 0 < width <= 4096 or not 0 < height <= 4096
            or any(s.get("side_data_type") == "Display Matrix" for s in video.get("side_data_list", []))):
        raise ValueError(prefix + "_PIXEL_ASPECT_UNVERIFIED: dimensions or display matrix")
    sar = video.get("sample_aspect_ratio")
    if isinstance(sar, str) and re.fullmatch(r"[1-9][0-9]{0,9}:[1-9][0-9]{0,9}", sar):
        if Fraction(sar.replace(":", "/")) != 1:
            raise ValueError(prefix + "_PIXEL_ASPECT_UNSUPPORTED")
        return {"basis": "EXPLICIT_SAMPLE_ASPECT_RATIO", "sourceSampleAspectRatio": sar,
                "width": video["width"], "height": video["height"], "videoStreamIndex": video["index"]}
    try:
        _geometry_require(sar in (None, "N/A", "0:1"), "INVALID_SAR")
        dar = video.get("display_aspect_ratio")
        if dar not in (None, "N/A", "0:1"):
            _geometry_require(Fraction(dar.replace(":", "/")) == Fraction(width, height), "DISPLAY_ASPECT_MISMATCH")
        return {"basis": "UNSPECIFIED_SAR_SQUARE_PIXEL_DEFAULT", "sourceSampleAspectRatio": sar,
                "width": width, "height": height, "videoStreamIndex": video["index"]}
    except (OSError, ValueError, KeyError, TypeError, struct.error) as error:
        raise ValueError(prefix + "_PIXEL_ASPECT_UNVERIFIED: " + str(error)) from error


def font_reference(settings, fonts, template=None):
    if fonts is None and template == 'classic' and settings == CLASSIC:
        fonts = default_fonts()
    matches = [f for f in (fonts or []) if f.get('fontId') == settings['fontId']]
    if len(matches) != 1:
        raise ValueError('FONT_UNAVAILABLE')
    return matches[0]


def load_font(size, ref=None, text=None):
    if not isinstance(ref, dict) or not all(k in ref for k in ('path', 'sha256', 'faceIndex', 'family', 'style')):
        raise ValueError('FONT_UNAVAILABLE')
    return verified_font(ref['path'], ref['sha256'], ref['faceIndex'],
                         ref['family'], ref['style'], size, text=text)


def selected_style(settings, template=None):
    if template is not None and (template != 'classic' or settings is not None and settings != CLASSIC):
        raise ValueError('CLASSIC_TEMPLATE_SELECTION_REQUIRED')
    if settings is None:
        if template != 'classic':
            raise ValueError('SUBTITLE_SETTINGS_REQUIRED')
        return CLASSIC
    return settings


def snapshot_binding(snapshot, target, settings, fonts):
    """Link consumed values to the Host snapshot; the Host verifies its digest."""
    if (not isinstance(snapshot, dict) or not isinstance(snapshot.get('id'), str) or not snapshot['id']
            or not isinstance(snapshot.get('sha256'), str) or not re.fullmatch(r'[a-f0-9]{64}', snapshot['sha256'])
            or type(snapshot.get('version')) is not int or snapshot['version'] < 1
            or not isinstance(snapshot.get('defaultsRevision'), str) or not snapshot['defaultsRevision']):
        raise ValueError('FORMAL_SNAPSHOT_REQUIRED')
    if (not isinstance(target, dict) or target.get('kind') not in ('subtitle', 'cover')
            or not isinstance(snapshot.get('targets'), list) or snapshot['targets'].count(target) != 1):
        raise ValueError('RENDER_TARGET_SNAPSHOT_MISMATCH')
    styles = snapshot.get('styles', {})
    if target['kind'] == 'subtitle':
        ratio = target.get('ratio', '9:16')
        expected = styles.get('subtitle') if ratio == '9:16' else styles.get('subtitleRatios', {}).get(ratio)
        selected = [settings['fontId']] if settings.get('enabled') else []
    else:
        expected = styles.get('covers', {}).get(target.get('platform'), {}).get(target.get('orientation'))
        selected = [settings['title']['fontId']]
        if settings['subtitle']['enabled']:
            selected.append(settings['subtitle']['fontId'])
    if expected is None or settings != expected:
        raise ValueError('RENDER_STYLE_SNAPSHOT_MISMATCH')
    for font_id in set(selected):
        actual = [f for f in (fonts or []) if f.get('fontId') == font_id]
        frozen = [f for f in snapshot.get('fonts', []) if f.get('fontId') == font_id]
        if len(actual) != 1 or actual != frozen:
            raise ValueError('RENDER_FONT_SNAPSHOT_MISMATCH')
    fields = ('id', 'sha256', 'version', 'defaultsRevision', 'ownerKey', 'workId', 'displayId',
              'sessionId', 'taskId', 'operationId', 'reservationId')
    return {'snapshot': {key: snapshot[key] for key in fields if key in snapshot}, 'target': dict(target)}


def _color(value):
    if not isinstance(value, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', value):
        raise ValueError('INVALID_STYLE: subtitle color')
    return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5)) + (255,)


def _lines(text, settings, font, stroke, available_width):
    """Preserve every displayed character; wrapping never manufactures times."""
    lines = []
    limit = settings['maxCharsPerLine']
    measure = ImageDraw.Draw(Image.new('RGBA', (1, 1)))
    for paragraph in text.split('\n'):
        line = ''
        for char in paragraph:
            trial = line + char
            box = measure.textbbox((0, 0), trial, font=font, stroke_width=stroke)
            wrap_width = settings['overflow'] == 'wrap' and box[2] - box[0] > available_width
            if line and (len(trial) > limit or wrap_width):
                lines.append(line)
                line = char
            else:
                line = trial
        lines.append(line)
    warnings = []
    if len(lines) > settings['maxLines']:
        if settings['overflow'] == 'wrap':
            return lines, ['SUBTITLE_LINE_CAPACITY_OVERFLOW']
        # Remove automatic wraps when necessary; explicit newlines are content.
        lines = text.split('\n')
        warnings.append('SUBTITLE_LINE_CAPACITY_OVERFLOW')
    return lines, warnings


def render_subtitle_png(text, W, H, out_path, settings=None, fonts=None, *, template=None, _verified_font=None):
    """Draw the full-size overlay and return measurements of its actual alpha."""
    if (type(W) is not int or type(H) is not int or not 160 <= W <= 4096 or not 120 <= H <= 4096
            or W * H > 16_777_216
            or not isinstance(text, str) or not text.strip() or len(text) > 4096
            or any(ord(c) < 32 and c != '\n' for c in text)):
        raise ValueError('INVALID_SUBTITLE_TEXT_OR_SIZE')
    style = selected_style(settings, template)
    ref = font_reference(style, fonts, template) if style['enabled'] else None
    # Color-only edits retain the original geometry; font scaling decisions do
    # not depend on unrelated placement, wrapping or color controls.
    geometry = {**style, 'color': CLASSIC['color'],
                'stroke': {**style['stroke'], 'color': CLASSIC['stroke']['color']}}
    legacy = geometry == CLASSIC and '\n' not in text
    classic_size = style['fontSizePx'] == 74 and style['referenceCanvas']['width'] == 1080
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    scale = W / style['referenceCanvas']['width']
    size = max(int(round(W * .06852)), 28) if classic_size else max(1, int(round(style['fontSizePx'] * scale)))
    stroke = max(int(round(size * .189)), 2) if legacy else (max(0, int(round(style['stroke']['widthPx'] * scale))) if style['stroke']['enabled'] else 0)
    spacing = max(0, int(round(style['lineSpacingPx'] * scale)))
    font = (_verified_font.font_variant(size=size) if _verified_font is not None
            else load_font(size, ref, text=text)) if style['enabled'] else None
    requested_size, warnings, lines = size, [], [text]
    if style['enabled'] and legacy:
        while size > 1:
            stroke = max(int(round(size * .189)), 2)
            box = draw.textbbox((0, 0), text, font=font, stroke_width=stroke)
            if box[2] - box[0] <= W * .92:
                break
            size = max(1, size - 2)
            font = font.font_variant(size=size)
        stroke = max(int(round(size * .189)), 2)
        box = draw.textbbox((0, 0), text, font=font, stroke_width=stroke)
        x, y = W * .5 - (box[0] + box[2]) * .5, H * .816 - (box[1] + box[3]) * .5
        if x + box[0] < 0 or y + box[1] < 0 or x + box[2] > W or y + box[3] > H:
            raise ValueError('SUBTITLE_CANVAS_OVERFLOW')
        draw.text((x, y), text, font=font, fill=_color(style['color']),
                  stroke_width=stroke, stroke_fill=_color(style['stroke']['color']))
    elif style['enabled']:
        available = W * (1 - style['safeLeft'] - style['safeRight'])
        lines, warnings = _lines(text, style, font, stroke, available)
        max_lines = max(style['maxLines'], len(text.split('\n'))) if style['overflow'] == 'fit-font' else style['maxLines']
        if max_lines > 8:
            raise ValueError('SUBTITLE_WRAP_EXCEEDS_MAX_LINES')
        displayed = '\n'.join(lines)
        anchor_x, anchor_y = W * style['x'], H * style['y']
        canvas_width = (2 * min(anchor_x, W - anchor_x) if style['align'] == 'center'
                        else W - anchor_x if style['align'] == 'left' else anchor_x)
        while True:
            box = draw.multiline_textbbox((0, 0), displayed, font=font, spacing=spacing,
                                          align=style['align'], stroke_width=stroke)
            bw, bh = math.ceil(box[2] - box[0]), math.ceil(box[3] - box[1])
            fits = (bw <= min(available, canvas_width) and bh <= 2 * min(anchor_y, H - anchor_y)
                    and len(lines) <= max_lines)
            if fits or size <= 1:
                break
            size -= 1
            font = font.font_variant(size=size)
            if style['overflow'] == 'wrap':
                lines, warnings = _lines(text, style, font, stroke, available)
                displayed = '\n'.join(lines)
        if len(lines) > max_lines:
            raise ValueError('SUBTITLE_WRAP_EXCEEDS_MAX_LINES')
        if bw <= 0 or bh <= 0 or bw * bh > 16_777_216:
            raise ValueError('SUBTITLE_TEXT_RESOURCE_LIMIT')
        layer = Image.new('RGBA', (bw, bh))
        ImageDraw.Draw(layer).multiline_text((-box[0], -box[1]), displayed, font=font,
            spacing=spacing, align=style['align'], fill=_color(style['color']),
            stroke_width=stroke, stroke_fill=_color(style['stroke']['color']))
        visible = layer.getbbox()
        if visible is None:
            raise ValueError('SUBTITLE_NO_VISIBLE_GLYPHS')
        layer = layer.crop(visible)
        x = round(anchor_x - (layer.width / 2 if style['align'] == 'center' else layer.width if style['align'] == 'right' else 0))
        y = round(anchor_y - layer.height / 2)
        if x < 0 or y < 0 or x + layer.width > W or y + layer.height > H:
            raise ValueError('SUBTITLE_CANVAS_OVERFLOW')
        img.alpha_composite(layer, (x, y))
    visible = img.getbbox()
    if visible and (visible[0] < W * style['safeLeft'] or visible[2] > W * (1 - style['safeRight'])):
        warnings.append('SUBTITLE_SAFE_AREA_OVERFLOW')
    if size != requested_size:
        warnings.append('SUBTITLE_FONT_FITTED')
    if isinstance(out_path, (str, Path)):
        with Path(out_path).open('xb') as output:
            img.save(output, format='PNG')
    else:
        img.save(out_path, format='PNG')
    return {'enabled': style['enabled'], 'width': W, 'height': H,
            'bbox': list(visible) if visible else None, 'lines': lines,
            'font': dict(ref) if ref else None, 'fontSizePx': size, 'strokeWidthPx': stroke,
            'fontSizing': 'CLASSIC_QUANTIZATION' if classic_size else 'REFERENCE_WIDTH_SCALE',
            'lineSpacingPx': spacing, 'warnings': warnings}

def validate_subtitle_layers(layers, text):
    if (not isinstance(layers, list) or not 1 <= len(layers) <= 8 or
            any(not isinstance(layer, dict) for layer in layers) or
            text != '\n'.join(layer.get('text', '') for layer in layers)):
        raise ValueError('INVALID_SUBTITLE_TRACKS')
    ids = set()
    allowed = {'x': (0, 1), 'y': (0, 1), 'fontSizePx': (1, 4096), 'maxLines': (1, 8),
               'maxCharsPerLine': (1, 120), 'lineSpacingPx': (0, 1024)}
    for layer in layers:
        if (set(layer) != {'trackId', 'text', 'layout'} or not isinstance(layer['trackId'], str)
                or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', layer['trackId']) or layer['trackId'] in ids
                or not isinstance(layer['text'], str) or not layer['text'].strip()
                or not isinstance(layer['layout'], dict) or set(layer['layout']) - (set(allowed) | {'color', 'align'})):
            raise ValueError('INVALID_SUBTITLE_TRACKS')
        ids.add(layer['trackId'])
        for key, value in layer['layout'].items():
            if key in allowed and (type(value) not in (int, float) or not math.isfinite(value)
                    or not allowed[key][0] <= value <= allowed[key][1]
                    or key in ('maxLines', 'maxCharsPerLine') and type(value) is not int):
                raise ValueError('INVALID_SUBTITLE_TRACKS')
            if key == 'color' and (not isinstance(value, str) or not re.fullmatch(r'#[0-9A-Fa-f]{6}', value)):
                raise ValueError('INVALID_SUBTITLE_TRACKS')
            if key == 'align' and value not in ('left', 'center', 'right'):
                raise ValueError('INVALID_SUBTITLE_TRACKS')


def _display_require(condition):
    if not condition:
        raise ValueError('SUBTITLE_DISPLAY_BINDING_INVALID')


def _display_text(text):
    _display_require(isinstance(text, str) and len(text) <= 4096 and
                     not any((ord(c) < 32 and c != '\n') or ord(c) == 127 or
                             0xd800 <= ord(c) <= 0xdfff for c in text))
    return text


def _display_number(value):
    _display_require(type(value) in (int, float) and math.isfinite(value))
    return struct.pack('>d', 0.0 if value == 0 else value).hex()


def _display_hash(value):
    try:
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':'),
                                          allow_nan=False).encode('utf8')).hexdigest()
    except (ValueError, TypeError, UnicodeError) as exc:
        raise ValueError('SUBTITLE_DISPLAY_BINDING_INVALID') from exc


def _display_pin(ref):
    _display_require(isinstance(ref, dict) and isinstance(ref.get('path'), str) and
                     bool(ref['path']) and isinstance(ref.get('sha256'), str) and
                     re.fullmatch(r'[a-f0-9]{64}', ref['sha256']) is not None)
    return [ref['path'], ref['sha256']]


def validate_subtitle_display(request, words):
    """Bind already pin-checked, validated semantic words before any clip/remap.

    Hashes identify sources; trusted-human authority and freezing belong to Host.
    This never derives text or edits the supplied semantic stream.
    """
    if 'subtitleDisplay' not in request:
        return None
    display = request['subtitleDisplay']
    _display_require(isinstance(display, dict) and set(display) ==
                     {'schemaVersion', 'basis', 'bindingSha256', 'units'} and
                     type(display['schemaVersion']) is int and display['schemaVersion'] == 1)
    content, snapshot, source = request['content'], request['snapshot'], request['source']
    basis, units = display['basis'], display['units']
    _display_require(isinstance(units, list) and 1 <= len(units) == len(words) <= 20000)
    if basis == 'AUTHORED_CUES':
        _display_require(isinstance(content.get('subtitleCues'), list) and
                         len(content['subtitleCues']) == len(words) and
                         not any(k in content for k in ('transcripts', 'wav')) and
                         request.get('subtitleRevision') is None)
        _display_require(words == [{'word': cue['text'], 'start': cue['start'], 'end': cue['end'],
                                    **({'layers': cue['layers']} if 'layers' in cue else {})}
                                   for cue in content['subtitleCues']])
        pins = None
    else:
        _display_require(basis == 'TRANSCRIPT_WORDS' and 'subtitleCues' not in content and
                         isinstance(content.get('transcripts'), list) and bool(content['transcripts']))
        pins = [[_display_pin(ref) for ref in content['transcripts']], _display_pin(content.get('wav'))]
    hashes = []
    layout_keys = ('x', 'y', 'fontSizePx', 'color', 'maxLines', 'maxCharsPerLine', 'lineSpacingPx', 'align')
    for index, (unit, word) in enumerate(zip(units, words)):
        _display_require(isinstance(unit, dict) and
                         set(unit) == {'sourceIndex', 'sourceSha256', 'text'} | ({'layers'} if 'layers' in word else set()) and
                         type(unit['sourceIndex']) is int and unit['sourceIndex'] == index)
        _display_text(unit['text'])
        semantic = _display_text(word['word'])
        _display_require(bool(semantic.strip()) and word['end'] > word['start'] >= 0)
        layers = None
        if 'layers' in word:
            validate_subtitle_layers(word['layers'], semantic)
            projected = unit['layers']
            _display_require(isinstance(projected, list) and len(projected) == len(word['layers']))
            layers = []
            for original, visible in zip(word['layers'], projected):
                _display_require(isinstance(visible, dict) and set(visible) == {'trackId', 'text'} and
                                 visible['trackId'] == original['trackId'])
                _display_text(visible['text'])
                layout = original['layout']
                layers.append([original['trackId'], _display_text(original['text']),
                               [None if key not in layout else layout[key] if key in ('color', 'align')
                                else _display_number(layout[key]) for key in layout_keys]])
            _display_require(unit['text'] == '\n'.join(layer['text'] for layer in projected))
        digest = _display_hash(['huizuo-subtitle-display-unit.v1', str(index), semantic,
                                _display_number(word['start']), _display_number(word['end']), layers])
        _display_require(unit['sourceSha256'] == digest)
        hashes.append(digest)
    revision = request.get('subtitleRevision')
    # The original revise_words validation has already run; retain its exact order.
    if revision is not None:
        revision = [_display_pin(revision['originalMaster']),
                    [_display_pin(ref) for ref in revision['baseTranscriptRefs']],
                    [[str(item['wordIndex']), item['text']] for item in revision['replacements']]]
    _display_require(request.get('mode') in ('preview', 'final') and source.get('kind') == 'video' and
                     all(isinstance(snapshot.get(k), str) and snapshot[k].strip()
                         for k in ('ownerKey', 'sessionId', 'taskId')) and
                     (snapshot.get('operationId') is None and request['mode'] == 'preview' or
                      isinstance(snapshot.get('operationId'), str) and snapshot['operationId'].strip()))
    binding = ['huizuo-subtitle-display-binding.v1', request['mode'], snapshot['ownerKey'],
               snapshot['sessionId'], snapshot['taskId'], snapshot.get('operationId'),
               [*_display_pin(source), source['kind']], basis, pins, revision, hashes]
    _display_require(display['bindingSha256'] == _display_hash(binding))
    return copy.deepcopy(units)


# Preserve original words, timing and hard sentence/pause/layer boundaries.
# Avoid connector/orphan boundaries first, then minimize lines. The Host verifier uses the same dynamic program.
_SUBTITLE_PARTICLES = frozenset('吗嘛呢吧啊呀啦了的么哦喔呗嗎麼唄')
_SUBTITLE_LINKERS = frozenset('跟和與与及並并而而且然後然后之後因为因為所以按照根據根据把被從从到對对讓让將将')
_SUBTITLE_PUNCT = frozenset(',.?!;:，。？！、；：…—"“”\'‘’()（）《》 ')


def _subtitle_core(text):
    return ''.join(c for c in text if c not in _SUBTITLE_PUNCT)


_ICU = None


def _subtitle_word_boundaries(texts):
    global _ICU
    if _ICU is None:
        _ICU = ctypes.CDLL('/usr/lib/libicucore.dylib')
        _ICU.ubrk_open.restype = ctypes.c_void_p
        _ICU.ubrk_open.argtypes = [ctypes.c_int, ctypes.c_char_p,
                                   ctypes.POINTER(ctypes.c_uint16), ctypes.c_int32,
                                   ctypes.POINTER(ctypes.c_int)]
        _ICU.ubrk_first.restype = _ICU.ubrk_next.restype = ctypes.c_int32
        _ICU.ubrk_first.argtypes = _ICU.ubrk_next.argtypes = [ctypes.c_void_p]
        _ICU.ubrk_close.argtypes = [ctypes.c_void_p]
    text = ''.join(texts)
    if not text:
        return {0}
    raw = text.encode('utf-16-le')
    units = (ctypes.c_uint16 * (len(raw) // 2)).from_buffer_copy(raw)
    status = ctypes.c_int(0)
    iterator = _ICU.ubrk_open(1, b'zh', units, len(units), ctypes.byref(status))
    if not iterator or status.value > 0:
        raise RuntimeError('SUBTITLE_WORD_SEGMENTATION_FAILED')
    try:
        positions = []
        offset = _ICU.ubrk_next(iterator)
        while offset != -1:
            positions.append(offset)
            offset = _ICU.ubrk_next(iterator)
    finally:
        _ICU.ubrk_close(iterator)
    code_units = [0]
    for character in text:
        code_units.append(code_units[-1] + (2 if ord(character) > 0xffff else 1))
    indexes = {units: index for index, units in enumerate(code_units)}
    return {indexes[position] for position in positions}


def _subtitle_pieces(texts, gaps, capacity):
    lengths = [len(t) for t in texts]
    cores = [_subtitle_core(t) for t in texts]
    boundaries = _subtitle_word_boundaries(texts)
    offsets = [0]
    for length in lengths:
        offsets.append(offsets[-1] + length)
    best = [(0, 0, 0, 0, 0)] + [None] * len(texts)
    prior = [0] * (len(texts) + 1)
    for end in range(1, len(texts) + 1):
        size, core_size = 0, 0
        for start in range(end - 1, -1, -1):
            size += lengths[start]
            core_size += len(cores[start])
            if size > capacity and end - start > 1:
                break
            bad = int(not cores[start] or cores[start] in _SUBTITLE_PARTICLES or core_size <= 1)
            bad += int(start and offsets[start] not in boundaries)
            bad += 2 * int(end > start + 1 and cores[end - 1] in _SUBTITLE_LINKERS)
            bad += int(end > start + 2 and cores[end - 2] in _SUBTITLE_LINKERS and len(cores[end - 1]) <= 1)
            joint = int(len(cores[start - 1]) >= 2) + int(len(cores[start]) >= 2) if start else 0
            old = best[start]
            score = (old[0] + bad, old[1] + 1, old[2] - joint,
                     old[3] - (gaps[start] if start else 0), old[4] + size * size)
            if best[end] is None or score < best[end]:
                best[end], prior[end] = score, start
    pieces, end = [], len(texts)
    while end:
        start = prior[end]
        pieces.append((start, end))
        end = start
    return pieces[::-1]


def timeline_cues(transcripts, settings=None, *, allow_empty=False, display_units=None, source_indices=None, authored=False, cue_edits=None):
    """Group unchanged semantic words first, then attach bound display copies.

    Accept only explicit absolute coordinates on the same full WAV. Gaps stay
    gaps. Window-edge/low-confidence speech stays flagged, never called QC.
    Authored sentences paginate within their supplied interval when they exceed
    the saved line capacity; source words and ASR word timings remain unchanged.
    """
    style = CLASSIC if settings is None else settings
    capacity = style['maxCharsPerLine'] * style['maxLines']
    cues, warnings = [], set()
    groups, position_in_source = [], 0
    if display_units is not None:
        _display_require(isinstance(source_indices, list) and
                         all(type(i) is int and 0 <= i < len(display_units) for i in source_indices) and
                         source_indices == sorted(set(source_indices)))
    source_sha = None
    previous_sample = 0
    for transcript in transcripts:
        source = transcript.get('source', {})
        # Existing v1 transcripts are relative to their exact complete source
        # WAV. The byte binding below prevents using a cut WAV as the full one.
        timeline = transcript.get('timeline', {'coordinate_system': 'SOURCE_WAV_ABSOLUTE_SECONDS',
            'start_sample': 0, 'end_sample': source.get('samples'), 'sample_rate': 16000})
        if (transcript.get('schema_version') != 'baishang-local-wav-transcript.v1' or
                transcript.get('status') != 'TRANSCRIBED_NOT_QC' or
                timeline.get('coordinate_system') != 'SOURCE_WAV_ABSOLUTE_SECONDS' or
                timeline.get('sample_rate') != 16000 or
                not isinstance(source.get('samples'), int) or source['samples'] <= 0 or
                not isinstance(source.get('sha256'), str) or len(source['sha256']) != 64):
            raise ValueError('SUBTITLE_ABSOLUTE_WAV_TIMELINE_REQUIRED')
        first, last = timeline.get('start_sample'), timeline.get('end_sample')
        if (any(type(v) is not int for v in (first, last)) or
                not previous_sample <= first < last <= source['samples']):
            raise ValueError('SUBTITLE_WINDOW_OVERLAP_OR_ORDER')
        if source_sha is not None and source_sha != source['sha256']:
            raise ValueError('SUBTITLE_MIXED_AUDIO_SOURCES')
        source_sha, previous_sample = source['sha256'], last
        warnings.update(timeline.get('warnings', []))
        words = transcript.get('words')
        if not isinstance(words, list):
            raise ValueError('SUBTITLE_WORDS_REQUIRED')
        previous = first / 16000
        boundaries, position = set(), 0
        if 'segments' in transcript:
            flattened = []
            for segment in transcript['segments']:
                boundaries.add(position)
                flattened.extend(segment['words'])
                position += len(segment['words'])
            if flattened != words:
                raise ValueError('SUBTITLE_SEGMENT_WORD_MISMATCH')
        runs = []
        for word_index, word in enumerate(words):
            text, start, end = word.get('word'), word.get('start'), word.get('end')
            if (not isinstance(text, str) or not text.strip() or len(text) > 4096 or
                    any((ord(c) < 32 and c != "\n") or ord(c) == 127 for c in text) or
                    any(isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) for t in (start, end)) or
                    start < previous - 1e-8 or end <= start or end > last / 16000 + 1e-8):
                raise ValueError('SUBTITLE_WORD_TIMING_OR_TEXT_INVALID')
            # Never invent per-character timing to split one ASR word.
            # Sentence and layer boundaries are hard; pauses only guide the semantic split below.
            if not runs or 'layers' in word or 'layers' in runs[-1][-1][0] or word_index in boundaries:
                runs.append([])
            display_index = None
            if display_units is not None:
                _display_require(position_in_source < len(source_indices))
                display_index = source_indices[position_in_source]
            runs[-1].append((word, text, start, end, display_index))
            position_in_source += 1
            if word.get('probability', 0) < 0.5:
                warnings.add('LOW_OR_MISSING_WORD_CONFIDENCE')
            previous = end
        for run in runs:
            gaps = [0] + [math.floor((run[i][2] - run[i - 1][3]) * 1000 + 0.5) for i in range(1, len(run))]
            layout_texts = [display_units[item[4]]['text'] if display_units is not None and not authored else item[1] for item in run]
            for a, b in _subtitle_pieces(layout_texts, gaps, capacity):
                items, first_word = run[a:b], run[a][0]
                cues.append({'text': ''.join(item[1] for item in items), 'start': items[0][2], 'end': items[-1][3],
                             **({'layers': first_word['layers']} if 'layers' in first_word else {})})
                groups.append([item[4] for item in items] if display_units is not None else [])
    if not cues and not allow_empty:
        raise ValueError('SUBTITLE_EMPTY_TRANSCRIPT')
    if display_units is not None:
        _display_require(position_in_source == len(source_indices))
        for cue, indices in zip(cues, groups):
            cue['display'] = {'sourceIndices': indices, 'text': ''.join(display_units[i]['text'] for i in indices)}
            if 'layers' in cue:
                _display_require(len(indices) == 1)
                cue['display']['layers'] = copy.deepcopy(display_units[indices[0]]['layers'])
    if cue_edits is not None:
        # Corrections address the delivered word clock. Only presentation changes;
        # raw words, source indices and unedited cues keep their sealed values.
        if authored or display_units is None or not isinstance(cue_edits, list):
            raise ValueError('SUBTITLE_CUE_EDIT_INVALID')
        words = [word for document in transcripts for word in document['words']]
        edits = {}
        previous_end = -1
        for edit in cue_edits:
            if not isinstance(edit, dict) or set(edit) != {'wordIndex', 'endWordIndex', 'text'}:
                raise ValueError('SUBTITLE_CUE_EDIT_INVALID')
            first, last, text = edit['wordIndex'], edit['endWordIndex'], edit['text']
            if (type(first) is not int or type(last) is not int or not previous_end < first <= last < len(words)
                    or not isinstance(text, str) or (text and not text.strip())
                    or len(text) > min(12, style['maxCharsPerLine']) or any(ord(c) < 32 or ord(c) == 127 for c in text)
                    or any('layers' in word for word in words[first:last + 1])):
                raise ValueError('SUBTITLE_CUE_EDIT_INVALID')
            edits[first] = edit
            previous_end = last

        original_at = {}
        position = 0
        for cue in cues:
            original_at[position] = cue
            position += len(cue['display']['sourceIndices'])
        result = []
        position = 0
        while position < len(words):
            edit = edits.pop(position, None)
            if edit is None:
                if position not in original_at:
                    raise ValueError('SUBTITLE_CUE_EDIT_INCOMPLETE')
                cue = original_at[position]
            else:
                end = edit['endWordIndex'] + 1
                cue = {'text': ''.join(word['word'] for word in words[position:end]),
                       'start': words[position]['start'], 'end': words[end - 1]['end'],
                       'display': {'sourceIndices': source_indices[position:end], 'text': edit['text']}}
            result.append(cue)
            position += len(cue['display']['sourceIndices'])
        if edits:
            raise ValueError('SUBTITLE_CUE_EDIT_INCOMPLETE')
        cues = result
    if authored:
        # Authored cues provide sentence times, not ASR word times. Paginate only
        # their display inside that interval; leave the source words untouched.
        pages = []
        for cue in cues:
            visible = cue.get('display', {}).get('text', cue['text'])
            basis = max((cue['text'], visible), key=len)
            # Punctuation supplies a display-break preference, not a word timestamp.
            pieces = (_subtitle_pieces(list(basis), [int(i > 0 and basis[i - 1] in _SUBTITLE_PUNCT) for i in range(len(basis))], capacity)
                      if 'layers' not in cue and len(basis) > capacity else [(0, len(basis))])
            for a, b in pieces:
                page = {**cue, 'text': cue['text'][len(cue['text']) * a // len(basis):len(cue['text']) * b // len(basis)],
                        'start': cue['start'] if a == 0 else cue['start'] + (cue['end'] - cue['start']) * a / len(basis),
                        'end': cue['end'] if b == len(basis) else cue['start'] + (cue['end'] - cue['start']) * b / len(basis)}
                if 'display' in cue:
                    page['display'] = {**cue['display'], 'text': visible[len(visible) * a // len(basis):len(visible) * b // len(basis)]}
                pages.append(page)
        cues = pages
    return cues, sorted(warnings)


def zero_origin_clock(probe):
    """WAV has no presentation origin; support only a known zero input origin.

    FFmpeg's default normalization uses the container start. PCM equality
    alone cannot authorize mapping WAV seconds onto filter t.
    """
    try:
        audio = next(s for s in probe['streams'] if s.get('codec_type') == 'audio')
        video = select_video_stream(probe)
        origin = Fraction(probe['format']['start_time'])
        audio_start = Fraction(audio['start_time'])
        audio_pts = Fraction(audio['start_pts'])
        audio_base = Fraction(audio['time_base'])
        video_start = Fraction(video['start_time'])
        if origin != 0 or audio_start != 0 or audio_pts != 0 or audio_base <= 0 or video_start < 0:
            raise ValueError('nonzero or invalid origin')
    except (KeyError, StopIteration, ValueError, TypeError, ZeroDivisionError) as exc:
        raise ValueError('SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED: require known zero container and audio start') from exc
    return {'policy': 'ZERO_CONTAINER_AND_AUDIO_ORIGIN_ONLY', 'format_start_seconds': 0,
            'audio_start_seconds': 0, 'audio_start_pts': 0, 'audio_time_base': str(audio_base),
            'video_start_seconds': float(video_start), 'wav_to_filter_offset_seconds': 0}


def file_sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def source_color(stream):
    tags = {key: stream.get(key, 'unknown') for key in
            ('color_primaries', 'color_transfer', 'color_space', 'color_range')}
    if tags['color_transfer'] in ('arib-std-b67', 'smpte2084') or tags['color_primaries'] == 'bt2020':
        raise ValueError('EDIT_HDR_SOURCE_UNSUPPORTED')
    return tags


def color_options(tags, codec='h264'):
    flags = {'color_primaries': '-color_primaries', 'color_transfer': '-color_trc',
             'color_space': '-colorspace', 'color_range': '-color_range'}
    options = [part for key, flag in flags.items() if tags[key] not in ('unknown', 'unspecified', None)
               for part in (flag, tags[key])]
    # Preserve original unspecified limited-range facts before H.264 encoder defaults.
    # Tagged and full-range sources do not receive this override.
    if codec == 'h264' and tags['color_range'] == 'tv' and all(tags[key] in ('unknown', 'unspecified', None)
            for key in ('color_primaries', 'color_transfer', 'color_space')):
        options += ['-bsf:v', 'h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2:video_full_range_flag=0']
    return options


def disk_budget(destinations):
    """Check each actual destination volume; retained artifacts are not temporary files."""
    volumes = {}
    for path, estimated_bytes in destinations:
        device = Path(path).stat().st_dev
        row = volumes.setdefault(device, {'device': device, 'paths': [], 'estimatedBytes': 0,
                                          'freeBytes': shutil.disk_usage(path).free})
        row['paths'].append(str(path))
        row['estimatedBytes'] += estimated_bytes
        row['freeBytes'] = min(row['freeBytes'], shutil.disk_usage(path).free)
    for row in volumes.values():
        row['requiredFreeBytes'] = math.ceil(row['estimatedBytes'] * 1.2) + 64 * 1024 ** 2
        if row['freeBytes'] < row['requiredFreeBytes']:
            error = ValueError('EDIT_DISK_SPACE_LOW')
            error.stage, error.disk = 'disk-preflight', list(volumes.values())
            raise error
    return list(volumes.values())


def bound_runtime(args):
    runtime = getattr(args, 'runtime', None)
    if runtime is None:
        if getattr(args, 'burn', False):
            raise ValueError('SUBTITLE_BOUND_RUNTIME_REQUIRED')
        ffmpeg = Path(args.ffmpeg).resolve(strict=True)
        return ffmpeg, ffmpeg.with_name('ffprobe').resolve(strict=True)
    result = []
    for name in ('ffmpeg', 'ffprobe'):
        ref = runtime[name]
        path = Path(ref['path']).resolve(strict=True)
        if (not path.is_file() or not re.fullmatch(r'[a-f0-9]{64}', ref['sha256'])
                or file_sha(path) != ref['sha256']):
            raise ValueError('SUBTITLE_RUNTIME_IDENTITY_MISMATCH')
        result.append(path)
    if Path(args.ffmpeg).resolve(strict=True) != result[0]:
        raise ValueError('SUBTITLE_RUNTIME_IDENTITY_MISMATCH')
    return tuple(result)


def budget_facts(budget, stage, timed_out=False):
    if budget is None:
        return {}
    return {'budgetMs': budget['budgetMs'], 'receivedRemainingTimeoutMs': budget['receivedRemainingTimeoutMs'],
            'elapsedMs': (time.monotonic() - budget['started']) * 1000, 'stage': stage, 'timedOut': timed_out,
            **({key: budget[key] for key in ('progressTimeoutMs', 'progressEvents', 'completedStages')}
               if 'progressTimeoutMs' in budget else {})}


def remaining_timeout(budget, stage):
    if budget is None:
        return 180  # Standalone historical utilities, not the new settings entry.
    remaining = min(budget['deadline'], budget.get('progressDeadline', budget['deadline'])) - time.monotonic()
    if remaining <= 0:
        error = ValueError('RENDER_TIMEOUT: ' + stage)
        error.stage, error.execution = stage, budget_facts(budget, stage, True)
        raise error
    return remaining


class MediaProgress:
    """Parse only increasing FFmpeg frame/time counters, with a bounded partial line."""
    def __init__(self, budget, facts):
        self.budget, self.facts, self.pending = budget, facts, b""
        self.values = {b"frame": 0, b"out_time_us": 0}
        self.discard = False
    def advance(self, key, number):
        if type(number) is int and self.values[key] < number <= 9007199254740991:
            self.values[key] = number
            self.budget["progressEvents"] += 1
            self.budget["progressDeadline"] = min(self.budget["deadline"], time.monotonic() + self.budget["progressTimeoutMs"] / 1000)
            self.facts["progress"] = {"frame": self.values[b"frame"], "outTimeUs": self.values[b"out_time_us"],
                                      "advances": self.budget["progressEvents"]}
    def feed(self, chunk):
        parts = chunk.split(b"\n")
        for i, line in enumerate(parts):
            if i == 0:
                line = self.pending + line
            if i == len(parts) - 1:
                self.pending = line if not self.discard and len(line) <= 512 else b""
                self.discard = self.discard or len(line) > 512
                break
            if not self.discard and len(line) <= 512:
                key, separator, value = line.strip().partition(b"=")
                if separator and key in self.values and value.isdigit() and len(value) <= 16:
                    self.advance(key, int(value))
            self.pending, self.discard = b"", False


def owned_media_process(argv, budget, stage, facts, *, stream_stdout=None, frame_progress=None):
    """Own one direct child; never use Popen's unbounded context-manager exit."""
    if stream_stdout is not None and not callable(stream_stdout):
        raise ValueError('MEDIA_STREAM_CONSUMER_INVALID')
    if frame_progress is not None and (stream_stdout is None or not callable(frame_progress)):
        raise ValueError('MEDIA_STREAM_CONSUMER_INVALID')
    child = None
    primary = None
    stream_stderr_bytes = 0
    stderr_head, stderr_tail = b'', b''
    stdout, stderr = b'', b''
    started = time.monotonic()
    facts.update(pid=None, writerState='NOT_SPAWNED', exitCode=None, signal=None,
                 startedAtUnix=time.time(), cleanupErrors=[], cleanupGraceSeconds=1.0)
    deadline = budget['deadline'] if budget is not None else started + 180
    tracked = budget is not None and 'progressTimeoutMs' in budget
    stderr_progress = list(argv[1:4]) == ['-progress', 'pipe:2', '-nostats']
    progress = MediaProgress(budget, facts) if tracked and (stderr_progress or frame_progress is not None) else None
    def left_seconds():
        return min(deadline, budget.get('progressDeadline', deadline) if tracked else deadline) - time.monotonic()
    try:
        remaining_timeout(budget, stage)
        import writer_control
        inherited = writer_control.writer_fds(argv)
        # Registration/identity rejection above proves this child never started.
        # Only an interrupted Popen constructor can have spawned without a handle.
        facts['writerState'] = 'UNKNOWN'
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=inherited)
        pid = child.pid
        if type(pid) is not int or pid <= 0:
            raise ValueError('MEDIA_CHILD_IDENTITY_UNPROVEN')
        facts['pid'] = pid
        writer_control.spawned(pid)
        facts['timeoutSeconds'] = max(0, deadline - time.monotonic())
        if stream_stdout is None and not tracked:
            stdout, stderr = child.communicate(timeout=facts['timeoutSeconds'])
        else:
            # Ingest consumes PCM incrementally. Keep both pipes drained without
            # threads, full PCM buffering, or a second child-ownership path.
            with selectors.DefaultSelector() as selector:
                for pipe in (child.stdout, child.stderr):
                    os.set_blocking(pipe.fileno(), False)
                    selector.register(pipe, selectors.EVENT_READ)
                while selector.get_map():
                    left = left_seconds()
                    if left <= 0:
                        raise subprocess.TimeoutExpired(argv, facts['timeoutSeconds'])
                    for key, _ in selector.select(left):
                        try:
                            chunk = os.read(key.fd, 65536)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            selector.unregister(key.fileobj)
                        elif key.fileobj is child.stdout:
                            if stream_stdout is not None:
                                stream_stdout(chunk)
                                # Only successfully parsed complete frames renew the idle
                                # window; bytes, partial rows and log noise do not.
                                if progress is not None and frame_progress is not None:
                                    progress.advance(b'frame', frame_progress())
                            else:
                                if len(stdout) + len(chunk) > 16 * 1024 * 1024:
                                    raise ValueError("RENDER_LOG_LIMIT")
                                stdout += chunk
                        else:
                            if progress is not None and stderr_progress:
                                progress.feed(chunk)
                            stream_stderr_bytes += len(chunk)
                            head_length = min(len(chunk), 32768 - len(stderr_head))
                            stderr_head += chunk[:head_length]
                            stderr_tail = (stderr_tail + chunk[head_length:])[-32768:]
                            stderr = stderr_head + stderr_tail
                            facts.update(stderrBytes=stream_stderr_bytes,
                                         stderrHeadBytes=len(stderr_head),
                                         stderrTruncatedBytes=stream_stderr_bytes - len(stderr))
            child.wait(timeout=max(0, left_seconds()))
        code = child.wait(timeout=0)
        if type(code) is not int:
            raise ValueError('MEDIA_CHILD_EXIT_UNPROVEN')
        facts.update(writerState='REAPED', exitCode=code, signal=-code if code < 0 else None)
        if tracked and code == 0:
            budget['completedStages'] += 1
            budget['progressDeadline'] = min(deadline, time.monotonic() + budget['progressTimeoutMs'] / 1000)
    except BaseException as error:
        primary = error
        if isinstance(error, subprocess.TimeoutExpired):
            stdout, stderr = error.stdout or stdout, error.stderr or stderr
    finally:
        cleanup_started = time.monotonic()
        cleanup_deadline = cleanup_started + 1.0
        if child is not None and facts['writerState'] != 'REAPED':
            if stream_stdout is not None:
                # A streaming failure must not fall back to communicate(), which
                # would collect the rejected PCM again. Closing read ends makes
                # writers fail; TERM/KILL plus the same bounded wait proves reap.
                for name in ('stdout', 'stderr'):
                    try:
                        pipe = getattr(child, name)
                        if pipe is not None:
                            pipe.close()
                    except BaseException as error:
                        facts['cleanupErrors'].append({'action': 'stream-close', 'type': type(error).__name__})
            try:
                pid = child.pid
                if type(pid) is not int or pid <= 0:
                    raise ValueError('MEDIA_CHILD_IDENTITY_UNPROVEN')
                facts['pid'] = pid
                # TERM gets at most250ms; KILL uses only the remainder of the
                # same1s cleanup grace. This never renews the media deadline.
                for action, until in (('terminate', min(cleanup_deadline, cleanup_started + .25)),
                                      ('kill', cleanup_deadline)):
                    try:
                        getattr(child, action)()
                    except BaseException as error:
                        facts['cleanupErrors'].append({'action': action, 'type': type(error).__name__, 'message': str(error)})
                    try:
                        if stream_stdout is None:
                            stdout, stderr = child.communicate(timeout=max(0, until - time.monotonic()))
                    except BaseException as error:
                        if isinstance(error, subprocess.TimeoutExpired):
                            stdout, stderr = error.stdout or stdout, error.stderr or stderr
                        facts['cleanupErrors'].append({'action': action + '-communicate', 'type': type(error).__name__, 'message': str(error)})
                    try:
                        code = child.wait(timeout=max(0, until - time.monotonic()))
                        if type(code) is not int:
                            raise ValueError('MEDIA_CHILD_EXIT_UNPROVEN')
                        facts.update(writerState='REAPED', exitCode=code, signal=-code if code < 0 else None)
                        break
                    except BaseException as error:
                        facts['cleanupErrors'].append({'action': action + '-wait', 'type': type(error).__name__, 'message': str(error)})
            except BaseException as error:
                facts['cleanupErrors'].append({'action': 'child-identity', 'type': type(error).__name__, 'message': str(error)})
        if child is not None:
            for name in ('stdin', 'stdout', 'stderr'):
                try:
                    pipe = getattr(child, name)
                    if pipe is not None:
                        pipe.close()
                except BaseException as error:
                    facts['cleanupErrors'].append({'action': 'close-' + name, 'type': type(error).__name__, 'message': str(error)})
        facts.update(finishedAtUnix=time.time(), elapsedMs=(time.monotonic() - started) * 1000,
                     cleanupElapsedMs=(time.monotonic() - cleanup_started) * 1000)
        try:
            import writer_control
            writer_control.child_outcome(facts)
        except BaseException as error:
            facts['cleanupErrors'].append({'action': 'writer-control-outcome', 'type': type(error).__name__})
            if primary is None and facts.get('exitCode') in (None, 0):
                primary = error
    if primary is not None:
        primary.mediaStdout, primary.mediaStderr, primary.mediaProcess = stdout, stderr, facts
        raise primary
    return stdout, stderr


def media_run(argv, stage, commands, budget=None, *, failure_code=None, timeout_code=None, stream_stdout=None, frame_progress=None):
    argv = list(map(str, argv))
    facts = {'writerState': 'NOT_SPAWNED'}
    record = {'stage': stage, 'label': stage, 'argv': argv, 'cwd': os.getcwd(), 'process': facts}
    commands.append(record)  # Shared with scratch cleanup, even if creation is interrupted.
    stdout, stderr, primary, timed_out = b'', b'', None, False
    streamed_bytes, streamed_sha = 0, hashlib.sha256()
    def consume(chunk):
        nonlocal streamed_bytes
        streamed_bytes += len(chunk)
        streamed_sha.update(chunk)
        stream_stdout(chunk)
    try:
        if any(c.get('process', {}).get('writerState') == 'UNKNOWN' for c in commands[:-1]):
            raise ValueError('MEDIA_CHILD_EXIT_UNPROVEN: prior child')
        stdout, stderr = owned_media_process(argv, budget, stage, facts,
                                             stream_stdout=consume if stream_stdout is not None else None,
                                             frame_progress=frame_progress)
    except BaseException as error:
        stdout, stderr = getattr(error, 'mediaStdout', b''), getattr(error, 'mediaStderr', b'')
        timed_out = isinstance(error, subprocess.TimeoutExpired) or str(error).startswith('RENDER_TIMEOUT:')
        primary = error
    record.update(exitCode=facts.get('exitCode'), timedOut=timed_out,
                  stdoutBytes=len(stdout), stdoutSha256=hashlib.sha256(stdout).hexdigest(),
                  stderr=stderr.decode('utf8', errors='replace'), stderrBytes=len(stderr),
                  stderrSha256=hashlib.sha256(stderr).hexdigest())
    record.update(budget_facts(budget, stage, timed_out))
    if stream_stdout is not None:
        record.update(stdoutBytes=streamed_bytes, stdoutSha256=streamed_sha.hexdigest(),
                      stdoutKind='STREAMED_BINARY_NOT_BUFFERED')
    elif 'AUDIO_DECODE' not in stage:
        record['stdout'] = stdout.decode('utf8', errors='replace')
    else:
        record['stdoutKind'] = 'BINARY_WAV_NOT_TEXT'
    if timed_out or (primary is None and facts.get('exitCode') != 0):
        code = ((timeout_code or ('RENDER_TIMEOUT' if budget is not None else 'SUBTITLE_' + stage + '_TIMEOUT'))
                if timed_out else (failure_code or 'SUBTITLE_' + stage + '_FAILED'))
        primary = ValueError(code + ': ' + stage + ': ' + record['stderr'][-4096:])
    if primary is not None:
        primary.commands = list(commands)
        primary.stage, primary.execution, primary.mediaProcess = stage, budget_facts(budget, stage, timed_out), facts
        raise primary
    return stdout


def available_filters(ffmpeg, command):
    text = command([ffmpeg, '-hide_banner', '-filters'], 'runtime-filters').decode('utf8')
    return {match.group(1) for match in re.finditer(r'^\s*[TSC.]{2,3}\s+(\w+)\s+[AVN|]+->[AVN|]+\s', text, re.M)}

def require_filters(names, available):
    missing = sorted(set(names) - available)
    if missing:
        raise ValueError('EDIT_RUNTIME_CAPABILITY_MISSING: ' + ','.join(missing))

def delivery_encoding(width, height, fps, settings=None):
    settings = settings or {}
    if settings.get('audioCodec', 'aac') not in ('aac', 'source-pcm'):
        raise ValueError('INVALID_STYLE: unsupported output audio codec')
    maximum = settings.get('maxFileBytes')
    if maximum is not None and (type(maximum) is not int or not 1 <= maximum <= 9007199254740991 or 'videoBitrateBps' in settings):
        raise ValueError('INVALID_STYLE: maxFileBytes must be a positive safe integer, exclusive with videoBitrateBps')
    codec, depth = settings.get('codec', 'h264'), settings.get('bitDepth', 8)
    if codec == 'source-copy':
        if any(k in settings for k in ('bitDepth', 'videoBitrateBps', 'maxFileBytes')) or settings.get('audioCodec', 'source-pcm') != 'source-pcm':
            raise ValueError('SOURCE_COPY_INCOMPATIBLE_ENCODING')
        return []
    if codec not in ('h264', 'hevc') or depth not in (8, 10) or codec == 'h264' and depth != 8:
        raise ValueError('INVALID_STYLE: unsupported delivery codec or bit depth')
    bitrate = settings.get('videoBitrateBps', min(200000000, max(1000000, round(12000000 * width * height / (1920 * 1080) * float(fps) / 30))))
    if type(bitrate) is not int or not 100000 <= bitrate <= 200000000:
        raise ValueError('INVALID_STYLE: video bitrate must be an integer from100000 to200000000')
    return ['-profile:v', 'high' if codec == 'h264' else 'main10' if depth == 10 else 'main',
            '-pix_fmt', 'yuv420p10le' if depth == 10 else 'yuv420p', '-b:v', str(bitrate),
            '-maxrate', str(round(bitrate * 4 / 3)), '-bufsize', str(bitrate * 2),
            *(['-tag:v', 'hvc1'] if codec == 'hevc' else [])]


def audio_encoding(spec=None):
    if spec is None:
        return ['-c:a', 'aac', '-ar', '48000', '-b:a', '192k']
    from render_ingest import PCM_FORMATS
    if (spec['codec'] not in PCM_FORMATS or type(spec['rate']) is not int
            or not 8000 <= spec['rate'] <= 192000 or type(spec['channels']) is not int
            or not 1 <= spec['channels'] <= 8):
        raise ValueError('EDIT_AUDIO_FORMAT_LIMIT')
    return ['-c:a', spec['codec'], '-ar', str(spec['rate']), '-ac', str(spec['channels'])]


def final_encode(ffmpeg, inputs, graph_path, output, width, height, fps, tags, command, settings=None, *, frame_count=None, audio_spec=None):
    codec = (settings or {}).get('codec', 'h264')
    if ((settings or {}).get('audioCodec') == 'source-pcm') != (audio_spec is not None):
        raise ValueError('EDIT_AUDIO_FORMAT_LIMIT')
    # Pin the encoder and MP4/MOV track clock to the exact output fraction. The default
    # track timescale rewrites avg_frame_rate (e.g. 1864000/62133 -> 559203/18640) even
    # though the decoded frame count is correct, which the strict fraction check rejects.
    exact_fps = Fraction(fps)
    common = [ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-n', '-filter_complex_threads', '1', *inputs,
              '-filter_complex_script', str(graph_path), '-map', '[vout]', '-map', '[aout]',
              '-r', str(fps), '-fps_mode', 'cfr',
              '-enc_time_base:v', str(exact_fps.denominator) + '/' + str(exact_fps.numerator),
              '-video_track_timescale', str(exact_fps.numerator)]
    if frame_count is not None:
        if type(frame_count) is not int or frame_count < 1:
            raise ValueError('EDIT_OUTPUT_FRAME_COUNT_MISMATCH')
        common.extend(['-frames:v', str(frame_count)])
    tail = [*delivery_encoding(width, height, fps, settings), *color_options(tags, codec),
            '-aspect:v', str(width) + ':' + str(height), *audio_encoding(audio_spec), '-movflags', '+faststart', str(output)]
    attempts = []
    for encoder in (('hevc_videotoolbox',) if codec == 'hevc' else ('h264_videotoolbox', 'libopenh264')):
        try:
            command([*common, '-c:v', encoder, *tail], 'final-encode-' + encoder)
            attempts.append({'encoder': encoder, 'status': 'SUCCEEDED'})
            return {'encoder': encoder, 'attempts': attempts, 'finalEncodeCount': 1, 'outputPath': tail[-1],
                    'ingestEncodeCount': None, 'ingestStatus': 'SEPARATE_NOT_RECORDED',
                    'bitrateOptions': delivery_encoding(width, height, fps, settings), 'audio': 'SOURCE_PCM' if audio_spec else 'AAC_48000_192K',
                    'filterComplexThreads': 1}
        except Exception as error:
            records = getattr(command, 'records', [])
            record = records[-1] if records else {}
            stderr = record.get('stderr', '')
            # Only this codec's session/availability/capability diagnostics permit one
            # fallback. Input, authorization, generic filter and UNKNOWN failures do not.
            session_failure = re.search(
                r'^\[h264_videotoolbox @ [^\]\r\n]+\]\s*Error:\s*cannot create (?:compression )?session:\s*(-?\d+)\s*$',
                stderr, re.I | re.M)
            hardware_failure = re.search(
                r'^\[h264_videotoolbox @ [^\]\r\n]+\]\s*(Error:\s*cannot (?:prepare encoder|encode frame)|Error encoding frame|Error setting (?:max )?bitrate property):\s*(-?\d+)\s*$',
                stderr, re.I | re.M)
            hardware_code = int(hardware_failure.group(2)) if hardware_failure else None
            supported_failure = bool(hardware_failure and (
                hardware_code == -12900 and 'bitrate property' in hardware_failure.group(1).lower()
                or hardware_code in (-12908, -12912, -12915) and 'bitrate property' not in hardware_failure.group(1).lower()))
            failure_code = int(session_failure.group(1)) if session_failure else hardware_code if supported_failure else None
            process = record.get('process', {})
            attempts.append({'encoder': encoder, 'status': 'FAILED', 'stage': getattr(error, 'stage', None)})
            if (encoder != 'h264_videotoolbox' or not failure_code
                    or not record.get('stage', '').endswith('final-encode-h264_videotoolbox') or record.get('timedOut')
                    or process.get('writerState') != 'REAPED' or process.get('exitCode') in (None, 0)):
                raise
            # Never unlink a possibly inherited writer's output or overwrite it.
            # A reaped hardware failure can leave partial output; use a distinct path
            # for fallback and return its identity only after success.
            fallback = output.with_name(output.stem + '-openh264' + output.suffix)
            tail[-1] = str(fallback)
            attempts[-1]['sessionError'] = failure_code  # Existing receipt field for the native status.
            if supported_failure:
                attempts[-1]['hardwareFailureKind'] = hardware_failure.group(1)
    raise ValueError('EDIT_ENCODER_FAILED')

def loudness_pass(ffmpeg, inputs, graph, audio_label, targets, command, available, *, probe_dir, audio_spec=None):
    if not targets['enabled']:
        return 'anull', {'status': 'DISABLED_BY_SETTING', **targets}
    require_filters(['loudnorm'], available)
    options = 'I={integratedLufs}:TP={truePeakDbtp}:LRA={lra}'.format(**targets)
    measure = ';'.join([*graph, '[' + audio_label + ']loudnorm=' + options + ':print_format=json[measure]'])
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', *inputs,
             '-filter_complex', measure, '-map', '[measure]', '-vn', '-f', 'null', '-'], 'loudness-measure')
    stderr = command.records[-1]['stderr']
    objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', stderr, re.S)
    if len(objects) != 1:
        raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
    measured = json.loads(objects[0])
    keys = ('input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset')
    if any(key not in measured for key in keys):
        raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
    if (float(measured['input_i']) == -math.inf and float(measured['input_tp']) == -math.inf
            and math.isfinite(float(measured['input_lra'])) and math.isfinite(float(measured['input_thresh']))):
        # A deliberately muted track has no finite LUFS target. Keep silence and
        # expose the final silence/loudness warning rather than inventing gain.
        return 'anull', {'status': 'SILENT_AUDIO_NOT_NORMALIZED', 'targets': targets, 'measured': measured}
    if not all(math.isfinite(float(measured[key])) for key in keys):
        raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
    template = ('loudnorm=' + options + ':measured_I={input_i}:measured_TP={input_tp}:measured_LRA={input_lra}'
                ':measured_thresh={input_thresh}:offset={target_offset}:linear=true:print_format=json')
    apply = template.format(**measured)
    facts = {'status': 'MEASURED_FIRST_PASS', 'targets': targets, 'measured': measured}
    linear_possible = (float(measured['input_tp']) != 99 and float(measured['input_thresh']) != -70
                       and float(measured['input_lra']) != 0 and float(measured['input_i']) != 0
                       and float(measured['input_lra']) <= targets['lra']
                       and float(measured['input_tp']) + (targets['integratedLufs']
                       - float(measured['input_i'])) <= targets['truePeakDbtp'])
    if not linear_possible:
        # Dynamic fallback does not reproduce the first pass's output. Measure
        # the actual apply graph once; any correction stays before its limiter.
        measure = ';'.join([*graph, '[' + audio_label + ']' + apply + '[measure]'])
        command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', *inputs,
                 '-filter_complex', measure, '-map', '[measure]', '-vn', '-f', 'null', '-'],
                'loudness-apply-measure')
        objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', command.records[-1]['stderr'], re.S)
        if len(objects) != 1:
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        observed = json.loads(objects[0])
        if (observed.get('normalization_type') not in ('linear', 'dynamic')
                or any(key not in observed for key in ('output_i', 'output_tp', 'target_offset'))):
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        if not all(math.isfinite(float(observed[key])) for key in ('output_i', 'output_tp', 'target_offset')):
            raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
        residual = float(observed['target_offset'])
        if abs(targets['integratedLufs'] - float(observed['output_i']) - residual) > 0.02:
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        offset = float(measured['target_offset'])
        corrected = observed['normalization_type'] == 'dynamic' and abs(residual) > 1
        if corrected:
            offset += residual
            if not -99 <= offset <= 99:
                raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
            apply = template.format(**{**measured, 'target_offset': format(offset, '.6f')})
        facts['dynamicCalibration'] = {'status': 'MEASURED_APPLY_GRAPH', 'observed': observed,
                                       'offsetCorrected': corrected, 'appliedOffsetDb': offset,
                                       'correctionPasses': 1 if corrected else 0}
    # AAC and the final sample-rate conversion can exceed the limiter's peak.
    # Measure this exact mix/codec first; reserve only its observed overshoot
    # plus two hundredths for the two-decimal measurements, never fixed gain.
    output_rate = audio_spec['rate'] if audio_spec else 48000
    probe = probe_dir / ('loudness-codec-probe.mov' if audio_spec else 'loudness-codec-probe.mp4')
    if os.path.lexists(probe):
        raise ValueError('EDIT_LOUDNESS_PROBE_EXISTS')
    probe_graph = ';'.join([*graph, '[' + audio_label + ']' + apply
                           + f',aresample={output_rate},asetpts=N/SR/TB[codecprobe]'])
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-n',
             '-filter_complex_threads', '1', *inputs, '-filter_complex', probe_graph,
             '-map', '[codecprobe]', '-vn', *audio_encoding(audio_spec),
             '-f', 'mov' if audio_spec else 'mp4', str(probe)], 'loudness-codec-probe')
    # The pinned FFmpeg maps -n refusal to exit0, including a late collision.
    if "File '%s' already exists. Exiting." % probe in command.records[-1]['stderr']:
        raise ValueError('EDIT_LOUDNESS_PROBE_EXISTS')
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-i', str(probe),
             '-map', '0:a:0', '-af', 'loudnorm=' + options + ':print_format=json',
             '-f', 'null', '-'], 'loudness-codec-measure')
    objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', command.records[-1]['stderr'], re.S)
    if len(objects) != 1:
        raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
    codec = json.loads(objects[0])
    if any(key not in codec for key in ('input_i', 'input_tp')):
        raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
    if not all(math.isfinite(float(codec[key])) for key in ('input_i', 'input_tp')):
        raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
    ceiling = targets['truePeakDbtp']
    peak = float(codec['input_tp'])
    adjusted = peak > ceiling or peak >= -1
    peak_facts = {'status': 'MEASURED_PCM_PRECHECK' if audio_spec else 'MEASURED_AAC_PRECHECK', 'observed': codec,
                  'probePath': str(probe), 'probeSha256': file_sha(probe), 'requestedTruePeakDbtp': ceiling,
                  'hardCeilingDbtp': -1, 'roundingGuardDb': 0.02,
                  'ceilingAdjusted': adjusted, 'probeEncodeCount': 1}
    if adjusted:
        ceiling -= max(0, peak - min(ceiling, -1)) + 0.02
        if not -9 <= ceiling <= 0:
            raise ValueError('EDIT_LOUDNESS_PEAK_HEADROOM_UNAVAILABLE')
        internal_options = 'I={integratedLufs}:TP={truePeakDbtp}:LRA={lra}'.format(
            **{**targets, 'truePeakDbtp': format(ceiling, '.6f')})
        internal_template = template.replace('loudnorm=' + options + ':', 'loudnorm=' + internal_options + ':', 1)
        offset = facts.get('dynamicCalibration', {}).get('appliedOffsetDb', float(measured['target_offset']))
        apply = internal_template.format(**{**measured, 'target_offset': format(offset, '.6f')})
        # Lowering TP may change native linear admission. Observe the actual
        # new apply once and allow one bounded residual correction for it.
        measure = ';'.join([*graph, '[' + audio_label + ']' + apply + '[measure]'])
        command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', *inputs,
                 '-filter_complex', measure, '-map', '[measure]', '-vn', '-f', 'null', '-'],
                'loudness-headroom-apply-measure')
        objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', command.records[-1]['stderr'], re.S)
        if len(objects) != 1:
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        observed = json.loads(objects[0])
        if (observed.get('normalization_type') not in ('linear', 'dynamic')
                or any(key not in observed for key in ('output_i', 'output_tp', 'target_offset'))):
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        if not all(math.isfinite(float(observed[key])) for key in ('output_i', 'output_tp', 'target_offset')):
            raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
        residual = float(observed['target_offset'])
        if abs(targets['integratedLufs'] - float(observed['output_i']) - residual) > 0.02:
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        corrected = observed['normalization_type'] == 'dynamic' and abs(residual) > 1
        if corrected:
            offset += residual
            if not -99 <= offset <= 99:
                raise ValueError('EDIT_LOUDNESS_UNMEASURABLE')
            apply = internal_template.format(**{**measured, 'target_offset': format(offset, '.6f')})
        peak_facts['applyMeasurement'] = {'observed': observed, 'offsetCorrected': corrected,
                                          'appliedOffsetDb': offset, 'correctionPasses': int(corrected)}
    peak_facts['internalTruePeakDbtp'] = ceiling
    facts['codecPeakCalibration'] = peak_facts
    return apply, {**facts, 'applyFilter': apply}

def technical_qc(ffmpeg, output, command, available, targets, channels, *, sample_rate=48000):
    require_filters(['blackdetect', 'silencedetect', 'astats'] + (['loudnorm'] if targets['enabled'] else []), available)
    first_command = len(command.records)
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-i', str(output),
             '-vf', 'blackdetect=d=0.5:pix_th=0.10',
             '-af', 'silencedetect=n=-50dB:d=2,astats=metadata=0:reset=0',
             '-f', 'null', '-'], 'technical-qc')
    stderr = command.records[-1]['stderr']
    blacks = [{'start': float(a), 'end': float(b), 'duration': float(d)}
              for a,b,d in re.findall(r'black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)', stderr)]
    silences, start = [], None
    for match in re.finditer(r'silence_start:\s*([\d.]+)|silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)', stderr):
        if match.group(1) is not None:
            start = float(match.group(1))
        elif start is not None:
            silences.append({'start': start, 'end': float(match.group(2)), 'duration': float(match.group(3))});start=None
    # astats reports peak count, not a reliable count of clipped samples. Decode
    # final PCM and count full-scale samples; label this quantized observation.
    from array import array
    clipped, decoded_bytes, pending = 0, 0, b''
    def count_samples(chunk):
        nonlocal clipped, decoded_bytes, pending
        decoded_bytes += len(chunk)
        if decoded_bytes > PCM_LIMIT:
            raise ValueError('EDIT_AUDIO_RESOURCE_LIMIT')
        data = pending + chunk
        size = len(data) // 2 * 2
        samples = array('h', data[:size])
        pending = data[size:]
        if sys.byteorder != 'little':
            samples.byteswap()
        clipped += sum(x in (-32768, 32767) for x in samples)
    from render_ingest import NativePCMStream
    pcm = NativePCMStream(sample_rate, channels, on_pcm=count_samples)
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-i', str(output),
             '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-f', 'wav', '-'],
            'QC_AUDIO_DECODE', stream_stdout=pcm.feed)
    pcm.finish()
    if pending or not decoded_bytes:
        raise ValueError('EDIT_QC_PCM_INVALID')
    command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-i', str(output),
             '-map', '0:v:0', '-an', '-vf', 'blackdetect=d=0:pix_th=0.10',
             '-frames:v', '1', '-f', 'null', '-'], 'first-frame-black-check')
    first_black = bool(re.search(r'black_start:0(?:\.0+)?\s', command.records[-1]['stderr']))
    integrated, true_peak, silent = None, None, False
    if targets['enabled']:
        options = 'I={integratedLufs}:TP={truePeakDbtp}:LRA={lra}'.format(**targets)
        command([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-i', str(output),
                 '-map', '0:a:0', '-af', 'loudnorm=' + options + ':print_format=json', '-f', 'null', '-'], 'final-loudness-measure')
        objects = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', command.records[-1]['stderr'], re.S)
        if len(objects) != 1:
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
        observed = json.loads(objects[0])
        integrated, true_peak = float(observed['input_i']), float(observed['input_tp'])
        silent = integrated == -math.inf and true_peak == -math.inf
        if not silent and (not math.isfinite(integrated) or not math.isfinite(true_peak)):
            raise ValueError('EDIT_LOUDNESS_MEASUREMENT_INVALID')
    warnings = ['BLACK_SPAN'] if blacks else []
    if first_black: warnings.append('FIRST_FRAME_BLACK')
    if silences or start is not None: warnings.append('SILENCE_SPAN')
    if clipped: warnings.append('CLIPPED_PCM_SAMPLES')
    if targets['enabled'] and (not math.isfinite(float(observed['input_i']))
            or abs(float(observed['input_i'])-targets['integratedLufs'])>1
            or float(observed['input_tp'])>=-1
            or float(observed['input_tp'])>targets['truePeakDbtp']):
        warnings.append('LOUDNESS_TARGET_MISSED')
    return {'technical': {'schemaVersion':1, 'status':'MEASURED', 'videoSha256':file_sha(output),
                'integratedLufs':None if silent else integrated, 'truePeakDbtp':None if silent else true_peak,
                'loudnessMeasurementStatus':'NOT_REQUESTED' if not targets['enabled'] else 'DIGITAL_SILENCE' if silent else 'FINITE',
                'targets':targets, 'blackSpans':blacks, 'silences':silences,
                'firstFrameBlack':first_black, 'decodedPcmBytes':decoded_bytes,
                'openSilenceStart':start, 'clippedSamples':clipped, 'clippedSampleMethod':'decoded PCM16 full-scale observations',
                'astatsLogSha256':hashlib.sha256(stderr.encode()).hexdigest(),
                'commands':[copy.deepcopy(record) for record in command.records[first_command:]]},
            'warnings': warnings, 'semantic':'UNVERIFIED'}


def _subtitle_display_pixels(text, width, height, stream, style, fonts, *,
                             template=None, _verified_font=None, allow_empty_display=False):
    if not allow_empty_display or text.strip():
        return render_subtitle_png(text, width, height, stream, style, fonts,
                                   template=template, _verified_font=_verified_font)
    _display_text(text)
    if (type(width) is not int or type(height) is not int or not 160 <= width <= 4096 or
            not 120 <= height <= 4096 or width * height > 16777216):
        raise ValueError('INVALID_SUBTITLE_TEXT_OR_SIZE')
    Image.new('RGBA', (width, height), (0, 0, 0, 0)).save(stream, format='PNG')
    return {'enabled': style['enabled'], 'width': width, 'height': height, 'bbox': None,
            'lines': [], 'font': None, 'warnings': ['EMPTY_SUBTITLE_DISPLAY']}


def displayed_subtitle_cue(cue, display):
    layers = cue.get('layers')
    if layers is not None:
        validate_subtitle_layers(layers, cue['text'])
    if not display:
        _display_require('display' not in cue)
        return cue
    visible = cue.get('display')
    _display_require(isinstance(visible, dict) and set(visible) ==
                     {'sourceIndices', 'text'} | ({'layers'} if layers is not None else set()))
    _display_text(visible['text'])
    result = {**cue, 'text': visible['text']}
    if layers is not None:
        projected = visible['layers']
        _display_require(isinstance(projected, list) and len(projected) == len(layers))
        result['layers'] = []
        for original, part in zip(layers, projected):
            _display_require(isinstance(part, dict) and set(part) == {'trackId', 'text'} and
                             part['trackId'] == original['trackId'])
            result['layers'].append({**original, 'text': _display_text(part['text'])})
        _display_require(visible['text'] == '\n'.join(part['text'] for part in projected))
    return result


def layered_subtitle_png(cue, width, height, stream, style, fonts, *, template=None, verified=None, allow_empty_display=False):
    layers = cue.get('layers')
    if layers is not None and not allow_empty_display:
        validate_subtitle_layers(layers, cue['text'])
    if layers is None:
        return _subtitle_display_pixels(cue['text'], width, height, stream, style, fonts, template=template, _verified_font=verified, allow_empty_display=allow_empty_display)
    image = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    measurements = []
    for layer in layers:
        pixels = io.BytesIO()
        measurement = _subtitle_display_pixels(layer['text'], width, height, pixels, {**style, **layer['layout']}, fonts,
                                          template=template, _verified_font=verified, allow_empty_display=allow_empty_display)
        pixels.seek(0)
        with Image.open(pixels) as part:
            image.alpha_composite(part.convert('RGBA'))
        measurements.append({'trackId': layer['trackId'], 'text': layer['text'], 'layout': layer['layout'], **measurement})
    image.save(stream, format='PNG')
    visible = image.getbbox()
    return {'enabled': style['enabled'], 'width': width, 'height': height, 'bbox': list(visible) if visible else None,
            'lines': [line for m in measurements for line in m['lines']], 'layers': measurements,
            'warnings': sorted({warning for m in measurements for warning in m['warnings']})}


def png_sequence(cues, width, height, out, style, fonts, fps, duration, *, template=None, time_base=None, playback_speed=1, display=False):
    """Reuse cue pixels on the source frame grid, including every transparent gap."""
    fps = Fraction(fps)
    if not .25 <= playback_speed <= 4 or not 1 <= fps / Fraction(str(playback_speed)) <= 120 or not math.isfinite(duration) or not 0 < duration <= POLICY["maxSourceDurationSeconds"] / playback_speed + .02 or len(cues) > 10000:
        raise ValueError('SUBTITLE_CUE_RESOURCE_LIMIT')
    total = math.ceil(Fraction(str(duration)) * fps)
    if total > POLICY["maxWorkingFrames"]:
        raise ValueError("EDIT_DURATION_OR_FRAME_LIMIT")
    time_base = Fraction(time_base) if time_base is not None else 1 / fps
    if time_base <= 0:
        raise ValueError('SUBTITLE_FRAME_CLOCK_INVALID')
    # One verified in-memory face and one union glyph check per sequence. The
    # existing font helper hashes the bytes and verifies face/family/style;
    # font_variant reuses those held bytes without reopening a mutable path.
    visible_cues = [displayed_subtitle_cue(cue, display) for cue in cues]
    glyphs = ''.join(c['text'] for c in visible_cues)
    font_ref = font_reference(style, fonts, template) if cues and style['enabled'] and (not display or glyphs.strip()) else None
    verified = load_font(32, font_ref, text=''.join(dict.fromkeys(glyphs))) if font_ref else None
    def boundary(seconds):
        n = max(0, min(total, math.ceil(Fraction(format(seconds, '.6f')) * fps)))
        # Use the verified rational output grid. Old double t comparisons miss
        # starts and retain ends at values such as 6.9 and 7.4 seconds.
        return n
    transparent = out / 'transparent.png'
    with transparent.open('xb') as stream:
        Image.new('RGBA', (width, height), (0, 0, 0, 0)).save(stream, format='PNG')
    lines, measurements, warnings, raster = ['ffconcat version 1.0'], [], set(), []
    cursor = 0
    def append(name, frames):
        if frames:
            # Names are generated locally. Rational source rate applies to every
            # image demuxer so concat timestamps land on the same frame grid.
            lines.extend(["file '" + name + "'", 'option framerate ' + str(fps),
                          'duration %.12f' % float(Fraction(frames, 1) / fps)])
    for i, cue in enumerate(cues, 1):
        # The old overlay expression serialized cue times to six decimals.
        # Preserve that contract: 0.1*3 must not postpone the 0.300000 cue.
        start, end = boundary(cue['start']), boundary(cue['end'])
        if start < cursor or end < start:
            raise ValueError('SUBTITLE_WINDOW_OVERLAP_OR_ORDER')
        png = out / ('sub-%03d.png' % i)
        with png.open('xb') as stream:
            measurement = layered_subtitle_png(visible_cues[i - 1], width, height, stream, style, fonts,
                                                template=template, verified=verified, allow_empty_display=display)
        measurements.append({'cue': i, 'start': cue['start'], 'end': cue['end'],
                             'durationSeconds': cue['end'] - cue['start'], 'charCount': len(visible_cues[i - 1]['text']), **measurement})
        warnings.update(measurement['warnings'])
        cue.update(png=str(png), png_sha256=file_sha(png))
        append(transparent.name, start - cursor)
        append(png.name, end - start)
        cursor = end
        raster.append({'cue': i, 'firstFrame': start, 'endFrameExclusive': end})
    if font_ref and file_sha(font_ref['path']) != font_ref['sha256']:
        raise ValueError('FONT_SHA_MISMATCH: ' + str(font_ref['path']))
    append(transparent.name, total - cursor)
    # Explicit transparent terminal frame prevents a last cue being repeated
    # beyond its half-open interval. Main video owns the output duration.
    lines.extend(["file '" + transparent.name + "'", 'option framerate ' + str(fps)])
    # Keep the full-canvas PNGs as the cue identity, but decode/convert/overlay
    # only their shared nontransparent region. Chroma-aligned origins and a
    # transparent margin preserve the full-canvas RGB-to-YUV sampling context.
    boxes = [m['bbox'] for m in measurements if m['bbox']]
    bounds = [0, 0, width, height]
    if boxes:
        bounds = [max(0, (min(b[0] for b in boxes) - 16) // 16 * 16),
                  max(0, (min(b[1] for b in boxes) - 16) // 16 * 16),
                  min(width, (max(b[2] for b in boxes) + 31) // 16 * 16),
                  min(height, (max(b[3] for b in boxes) + 31) // 16 * 16)]
    if bounds != [0, 0, width, height]:
        names = {}
        for png in [transparent, *(Path(cue['png']) for cue in cues)]:
            cropped = png.with_name('overlay-' + png.name)
            with Image.open(png) as image, cropped.open('xb') as stream:
                image.crop(bounds).save(stream, format='PNG')
            names["file '" + png.name + "'"] = "file '" + cropped.name + "'"
        lines = [names.get(line, line) for line in lines]
    sequence = out / 'subtitles.ffconcat'
    with sequence.open('x', encoding='utf8') as stream:
        stream.write('\n'.join(lines) + '\n')
    return {'inputs': ['-f', 'concat', '-safe', '0', '-i', str(sequence)],
            'path': str(sequence), 'sha256': file_sha(sequence), 'frameRate': str(fps),
            'mainTimeBase': str(time_base),
            'overlayBounds': bounds,
            'raster': raster, 'measurements': measurements, 'warnings': sorted(warnings),
            'overlayCount': int(bool(cues)), 'cueInputCount': int(bool(cues)), 'interval': 'start<=frameTime<end',
            'timeSerialization': 'six decimal seconds, identical to prior overlay expressions'}


def render_single_subtitle(args, settings=None, fonts=None, *, template=None):
    """Adapt the standalone burn API to the same final renderer as the Host."""
    from render_settings import validate_request, checked, is_synthetic_transcript
    from render_editing import prepare_edit
    style = selected_style(settings, template)
    binding = snapshot_binding(args.snapshot, args.target, style, fonts)
    ffmpeg, ffprobe = bound_runtime(args)
    video, wav = Path(args.video).resolve(strict=True), Path(args.wav).resolve(strict=True)
    transcripts = [{"path": str(Path(p).resolve(strict=True)), "sha256": file_sha(Path(p))}
                   for p in args.transcripts]
    if args.mode == "final" and any(is_synthetic_transcript(json.loads(checked(ref).read_text()))
                                    for ref in transcripts):
        raise ValueError("SUBTITLE_SYNTHETIC_FINAL_FORBIDDEN")
    root = Path(args.output_dir).absolute()
    started = time.monotonic()
    budget = getattr(args, "execution_budget", None) or {"started": started, "deadline": started + 180,
             "budgetMs": 180000, "receivedRemainingTimeoutMs": 180000}
    remaining = max(1, int((budget["deadline"] - time.monotonic()) * 1000))
    request = {"schemaVersion": 1, "mode": args.mode, "snapshot": args.snapshot,
               "source": {"kind": "video", "path": str(video), "sha256": file_sha(video)},
               "content": {"wav": {"path": str(wav), "sha256": file_sha(wav)}, "transcripts": transcripts},
               "outputRoot": str(root), "runtime": args.runtime, "requestSha256": args.request_sha256,
               "execution": {"schemaVersion": 1, "scratchRoot": "tmp", "budgetMs": budget["budgetMs"],
                             "remainingTimeoutMs": min(remaining, budget["budgetMs"])}}
    if getattr(args, 'subtitle_display', None) is not None:
        request['subtitleDisplay'] = args.subtitle_display
    validate_request(request)
    if not re.fullmatch(r"[a-f0-9]{64}", request["requestSha256"]):
        raise ValueError("FORMAL_SNAPSHOT_REQUIRED")
    root.mkdir()
    commands = []
    def command(argv, stage, **options):
        try:
            return media_run(argv, stage, commands, budget, **options)
        finally:
            with (root / ("command-%03d.json" % len(commands))).open("x") as handle:
                json.dump(commands[-1], handle, ensure_ascii=False, indent=2)
    command.records = commands
    probe = json.loads(command([ffprobe, "-v", "error", "-show_streams", "-of", "json", video], "standalone-source-probe"))
    stream = select_video_stream(probe)
    if (stream["width"], stream["height"]) != (args.width, args.height):
        raise ValueError("SUBTITLE_VIDEO_DIMENSIONS_MISMATCH")
    output, content, editing, artifacts = prepare_edit(request, root, command)
    integrated = editing["integratedSubtitle"]
    return {"status": "RENDERED_LOCAL", "renderStatus": "SINGLE_FINAL_RENDERED",
            "video": request["source"], "binding": binding, "settings": style,
            "measurements": integrated["measurements"], "cues": integrated["cues"],
            "warnings": editing["warnings"] + integrated["warnings"], "artifacts": artifacts,
            "editing": editing, "encoding": editing["encoding"], "singleFinal": editing["singleFinal"],
            "commands": commands, "runtime": args.runtime, "asr_accuracy": "UNVERIFIED"}


def render_timeline(args, settings=None, fonts=None, *, template=None):
    """Prepare overlays; burn only with an explicitly bound runtime and flag."""
    if getattr(args, "burn", False):
        return render_single_subtitle(args, settings, fonts, template=template)
    style = selected_style(settings, template)
    binding = None
    commands = []
    budget = getattr(args, 'execution_budget', None)
    def run(argv, stage, records):
        return media_run(argv, stage, records, budget=budget)
    paths = [Path(p).resolve(strict=True) for p in args.transcripts]
    transcript_bytes = [p.read_bytes() for p in paths]
    transcripts = [json.loads(data) for data in transcript_bytes]
    synthetic = any(t.get('synthetic') is True or t.get('provenance') in
                    ('SYNTHETIC_PREVIEW_NOT_ASR', 'SYNTHETIC_TRANSCRIPT_NOT_ASR') for t in transcripts)
    if synthetic and getattr(args, 'mode', None) == 'final':
        raise ValueError('SUBTITLE_SYNTHETIC_FINAL_FORBIDDEN')
    transcript_pins = [{'path': str(p), 'sha256': hashlib.sha256(data).hexdigest()}
                       for p, data in zip(paths, transcript_bytes)]
    display_units = None
    if getattr(args, 'subtitle_display', None) is not None:
        # Pin the actual standalone inputs; never borrow a predecessor's refs.
        display_video, display_wav = Path(args.video).resolve(strict=True), Path(args.wav).resolve(strict=True)
        display_request = {'mode': args.mode, 'snapshot': args.snapshot,
            'source': {'path': str(display_video), 'sha256': file_sha(display_video), 'kind': 'video'},
            'content': {'transcripts': transcript_pins, 'wav': {'path': str(display_wav), 'sha256': file_sha(display_wav)}},
            'subtitleDisplay': args.subtitle_display}
        if synthetic:
            raise ValueError('SUBTITLE_DISPLAY_BINDING_INVALID')
        display_units = validate_subtitle_display(display_request, [w for t in transcripts for w in t['words']])
    cues, warnings = timeline_cues(transcripts, style, allow_empty=getattr(args, 'allow_empty_transcript', False),
                                  display_units=display_units,
                                  source_indices=list(range(len(display_units))) if display_units is not None else None)
    if synthetic:
        warnings = sorted(set(warnings + ['SYNTHETIC_PREVIEW_NOT_ASR']))
    if len(cues) > 512:
        raise ValueError('SUBTITLE_CUE_RESOURCE_LIMIT')
    wav = Path(args.wav).resolve(strict=True)
    wav_bytes = wav.read_bytes()
    wav_sha = hashlib.sha256(wav_bytes).hexdigest()
    if any(t['source']['sha256'] != wav_sha for t in transcripts):
        raise ValueError('SUBTITLE_WAV_SHA_MISMATCH')
    with wave.open(str(wav), 'rb') as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate(), stream.getcomptype()) != (1, 2, 16000, 'NONE'):
            raise ValueError('SUBTITLE_PCM16_MONO_16K_REQUIRED')
        count = stream.getnframes()
        pcm = stream.readframes(count)
    if len(pcm) != count * 2 or any(t['source']['samples'] != count for t in transcripts):
        raise ValueError('SUBTITLE_WAV_DURATION_MISMATCH')
    video = Path(args.video).resolve(strict=True)
    ffmpeg, ffprobe = bound_runtime(args)
    video_sha = file_sha(video)
    if display_units is not None:
        _display_require(display_request['source']['sha256'] == video_sha and
                         display_request['content']['wav']['sha256'] == wav_sha)
    probe = json.loads(run([str(ffprobe), '-v', 'error', '-show_entries',
        'stream=index,codec_type,codec_name,codec_tag_string,width,height,coded_width,coded_height,sample_aspect_ratio,start_time,start_pts,time_base,avg_frame_rate,duration,color_primaries,color_transfer,color_space,color_range:stream_disposition=attached_pic:stream_side_data:format=start_time',
        '-of', 'json', str(video)], 'SOURCE_PROBE', commands))
    media_clock = zero_origin_clock(probe)
    video_stream = select_video_stream(probe)
    input_color = source_color(video_stream)
    if (video_stream['width'], video_stream['height']) != (args.width, args.height):
        raise ValueError('SUBTITLE_VIDEO_DIMENSIONS_MISMATCH')
    geometry = square_pixel_geometry(video, probe)
    decoded = run([str(ffmpeg), '-hide_banner', '-nostdin', '-v', 'error', '-i', str(video),
        '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', '-'],
        'SOURCE_AUDIO_DECODE', commands)
    with wave.open(io.BytesIO(decoded), 'rb') as decoded_wav:
        decoded_pcm = decoded_wav.readframes(decoded_wav.getnframes())
    if decoded_pcm != pcm:
        raise ValueError('SUBTITLE_VIDEO_AUDIO_MISMATCH')
    if file_sha(video) != video_sha:
        raise ValueError('SUBTITLE_VIDEO_CHANGED')
    out = Path(args.output_dir).absolute()
    out.mkdir()  # Never reuse or overwrite a prior result.
    # Source file size is a conservative bound for copied audio, also reserved for the browser preview.
    retained_audio_bytes = video.stat().st_size * 2
    disk = disk_budget([(out, math.ceil(count / 16000 * 1000000) * 2 + retained_audio_bytes
                        + (len(cues) + 2) * args.width * args.height * 8 + 1024 * 1024)])
    (out / 'commands.json').write_text(json.dumps(commands, ensure_ascii=False, indent=2) + '\n')
    if not style['enabled']:
        cues = []
    sequence = png_sequence(cues, args.width, args.height, out, style, fonts,
                            video_stream['avg_frame_rate'], count / 16000, template=template,
                            time_base=video_stream['time_base'], display=display_units is not None)
    measurements = sequence['measurements']
    warnings = sorted(set(warnings + sequence['warnings']))
    inputs = sequence['inputs'] if cues else []
    x, y = sequence['overlayBounds'][:2]
    graph = [f"[0:{video_stream['index']}][1:v]overlay={x}:{y}:eof_action=pass:repeatlast=0:enable='gt(n,0)'[vsub]"] if cues else []
    filter_path = out / 'subtitles.filter'
    filter_path.write_text(';'.join(graph) + '\n')
    # Preserve PCM exactly: MOV supports this source audio without a lossy AAC conversion.
    audio_stream = next(s for s in probe['streams'] if s.get('codec_type') == 'audio')
    suffix = '.mov' if getattr(args, 'burn', False) and audio_stream.get('codec_name', '').startswith('pcm_') else '.mp4'
    output = out / ('subtitled' + suffix)
    video_filter = ['-filter_complex_script', str(filter_path), '-map', '[vsub]'] if cues else ['-map', '0:' + str(video_stream['index'])]
    argv = [str(ffmpeg), '-hide_banner', '-nostdin', '-v', 'error', '-n', '-i', str(video), *inputs,
        *video_filter, '-map', '0:a:0',
        '-c:v', 'libopenh264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '8M',
        *color_options(input_color),
        '-aspect:v', str(args.width) + ':' + str(args.height),
        '-c:a', 'copy', '-movflags', '+faststart', str(output)]
    subtitle_path = out / 'final-subtitles.json'
    subtitle_data = {'schemaVersion': 1, 'status': 'SUBTITLE_DATA_NOT_QC', 'binding': binding,
        'transcripts': transcript_pins, 'wavSha256': wav_sha,
        'words': [word for transcript in transcripts for word in transcript['words']],
        'cues': [{**cue, 'png': Path(cue['png']).name} for cue in cues],
        'subtitleSemantic': 'UNVERIFIED', 'readability': 'UNVERIFIED'}
    with subtitle_path.open('x') as stream:
        json.dump(subtitle_data, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    subtitle_artifact = {'kind': 'transcript', 'role': 'final-subtitle', 'path': subtitle_path.name,
                         'sha256': file_sha(subtitle_path), 'bytes': subtitle_path.stat().st_size}
    receipt = {'status': 'PREPARED_NOT_RENDERED_NOT_QC', 'renderStatus': 'PREPARED',
        'video': {'path': str(video), 'sha256': video_sha}, 'wav_sha256': wav_sha,
        'transcripts': transcript_pins,
        'coordinate_system': 'SOURCE_WAV_ABSOLUTE_SECONDS', 'cues': cues, 'warnings': warnings,
        'media_clock': media_clock, 'dimensions': {'width': args.width, 'height': args.height},
        'sourceGeometry': geometry,
        'disk': disk, 'estimatedRetainedAudioBytes': retained_audio_bytes,
        'color': {'input': input_color, 'conversion': 'NONE', 'output': None},
        'settings': style, 'measurements': measurements, 'font': font_reference(style, fonts, template) if cues else None,
        'binding': binding, 'template': template, 'usage': 'BOUND_RENDER' if binding else 'STANDALONE_PREVIEW_NOT_FORMAL',
        'qc': {'subtitleSemantic': 'UNVERIFIED', 'readability': 'UNVERIFIED'},
        'finalSubtitles': subtitle_artifact,
        'filter': {'path': filter_path.name, 'sha256': file_sha(filter_path), 'sequence': sequence},
        'artifacts': [], 'decode': {'status': 'NOT_RUN'}, 'commands': commands,
        'runtime': getattr(args, 'runtime', None),
        'asr_accuracy': 'UNVERIFIED', 'render_argv': argv, 'timeline': 'timeline.json'}
    timeline_path = out / 'timeline.json'
    def save_receipt():
        timeline_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n')
        (out / 'commands.json').write_text(json.dumps(commands, ensure_ascii=False, indent=2) + '\n')
    save_receipt()
    return receipt


if __name__ == '__main__':
    p=argparse.ArgumentParser(allow_abbrev=False)
    p.add_argument('--timeline',action='store_true');p.add_argument('--transcripts',nargs='+')
    p.add_argument('--wav');p.add_argument('--video');p.add_argument('--ffmpeg');p.add_argument('--output-dir')
    p.add_argument('--template', choices=['classic'])
    p.add_argument('--text');p.add_argument('--width',type=int,required=True);p.add_argument('--height',type=int,required=True);p.add_argument('--output');a=p.parse_args()
    if a.template != 'classic':
        p.error('CLASSIC_TEMPLATE_SELECTION_REQUIRED')
    if not (160<=a.width<=4096 and 120<=a.height<=4096 and a.width*a.height<=16777216):
        p.error('INVALID_SUBTITLE_SIZE')
    if a.timeline:
        if not all([a.transcripts,a.wav,a.video,a.ffmpeg,a.output_dir]) or a.text is not None or a.output is not None:
            p.error('TIMELINE_INPUTS_REQUIRED')
        result = render_timeline(a, template=a.template)
        print(json.dumps({'status': result['status'], 'timeline': str(Path(a.output_dir) / 'timeline.json'),
                          'cue_count': len(result['cues']), 'warnings': result['warnings']}))
        raise SystemExit(0)
    if any([a.transcripts,a.wav,a.video,a.ffmpeg,a.output_dir]) or not a.output:
        p.error('SINGLE_SUBTITLE_INPUTS_REQUIRED')
    if not a.text or len(a.text)>12 or any(c in a.text for c in '\r\n\x00'):
        raise ValueError('INVALID_SUBTITLE_TEXT_OR_SIZE')
    with open(a.output,'xb') as output:
        render_subtitle_png(a.text,a.width,a.height,output,template=a.template)
    print(json.dumps({'status': 'LOCAL_PREVIEW_RENDERED_NOT_FORMAL', 'template': a.template,
                      'output': a.output, 'sha256': file_sha(a.output)}))
