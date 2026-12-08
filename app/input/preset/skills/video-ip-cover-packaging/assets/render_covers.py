#!/usr/bin/env python3
# render_covers.py — 本地双封面渲染器
# 本地渲染；字体由随包的 default-cover-style.json 明确声明并校验。
# 从成片真实帧裁出 3:4 与 4:3,底部安全区压主标题(白粗体)+副标题(金色,无标点)。
# 用法: python3 render_covers.py --frame <jpg> --title "换新不如用熟" --subtitle "先把一个用透" --out-dir <dir>
import argparse
import hashlib
import io
import json
from pathlib import Path
import math
import unicodedata
import os
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageEnhance, ImageStat

TITLE_MAX_CHARS = 6  # 封面主标题≤6字(2026-07-26 用户规则)
GOLD = (242, 198, 80)
HBIAS = 0.5  # 横向裁切偏置: 0.5=居中, >0.5 偏右(大陈固定在画面右侧时用,避免被裁掉)


def load_font(size, bold=True, art=False):
    """Exact declared package bytes/face/OFL; no external font lookup."""
    profile = Path(__file__).resolve().parents[1] / 'references/default-cover-style.json'
    spec = json.loads(profile.read_text(encoding='utf-8'))['fonts']['title' if art else 'subtitle']
    def checked(name, expected):
        if not isinstance(name, str) or Path(name).is_absolute() or '~' in name:
            raise ValueError('FONT_UNAVAILABLE: PACKAGE_RELATIVE_PATH_REQUIRED')
        path = (profile.parent / name).resolve()
        if not path.is_relative_to(profile.parent.parent.resolve() / 'assets/fonts'):
            raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED')
        try:data = path.read_bytes()
        except OSError as exc:raise ValueError('FONT_UNAVAILABLE: FONT_OR_LICENSE_UNREADABLE') from exc
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('FONT_SHA_MISMATCH: ' + str(path))
        return data
    if spec.get('license') != 'OFL-1.1':
        raise ValueError('FONT_UNAVAILABLE: OFL_DECLARATION_REQUIRED')
    checked(spec['license_path'], spec['license_sha256'])
    data = checked(spec['path'], spec['sha256'])
    if type(spec.get('index')) is not int or spec['index'] != 0:
        raise ValueError('FONT_FACE_MISMATCH')
    try:font = ImageFont.truetype(io.BytesIO(data), size, index=spec['index'])
    except (OSError, ValueError) as exc:raise ValueError('FONT_UNAVAILABLE: BUNDLED_FACE_LOAD_FAILED') from exc
    if list(font.getname()) != spec['family_style']:
        raise ValueError('FONT_FACE_MISMATCH')
    return font


def crop_to_ratio(img, ratio):
    """先切掉底部约27%(视频硬字幕区,避免残影),再居中裁到目标 w/h(过高时偏下保住脸)。"""
    w, h = img.size
    img = img.crop((0, 0, w, int(h * 0.73)))
    w, h = img.size
    cur = w / h
    if cur > ratio:                            # 过宽 -> 居中裁宽
        nw = int(round(h * ratio)); x = int((w - nw) * HBIAS)
        return img.crop((x, 0, x + nw, h))
    nh = int(round(w / ratio)); top = int((h - nh) * 0.6)   # 过高 -> 偏下裁高,保住正脸
    return img.crop((0, top, w, top + nh))


def _fg_width(img, W, H):
    """pad 模式下前景(真实画面)在 W×H 里的实际宽度——字号/夹紧都按它算,别按画布宽。"""
    src = img.crop((0, 0, img.width, int(img.height * 0.73)))
    return min(W, max(1, int(round(src.width * (H / src.height)))))


def fit_pad_to_ratio(img, W, H):
    """把整帧【完整】装进 W×H(绝不裁掉人),两侧留白用同帧放大模糊压暗填充。
    为什么要这个:底片是 9:16,横封面 4:3 比它宽得多,用 crop_to_ratio 只能裁出一条窄横带,
    人必被拦腰截断 → 抖音判「封面存在封面主要人/物展示不全问题·会导致作品流量减少」(2026-07-15 实测)。
    改成 fit+模糊填充后人物完整,该问题消失。只用于横封面;竖封面/海报仍走 crop_to_ratio。"""
    src = img.crop((0, 0, img.width, int(img.height * 0.73)))  # 同样先切掉底部硬字幕区
    sw, sh = src.size
    scale = H / sh                       # 以高度为准 → 整个人完整保留
    nw = max(1, int(round(sw * scale)))
    fg = src.resize((nw, H), Image.LANCZOS)
    if nw >= W:                          # 万一比目标还宽,退回居中裁
        x = int((nw - W) * HBIAS)
        return fg.crop((x, 0, x + W, H))
    bs = max(W / sw, H / sh) * 1.2        # 背景:同帧放大铺满 + 高斯模糊 + 压暗
    bg = src.resize((max(W, int(sw * bs)), max(H, int(sh * bs))), Image.LANCZOS)
    left, top = (bg.width - W) // 2, (bg.height - H) // 2
    bg = bg.crop((left, top, left + W, top + H)).filter(ImageFilter.GaussianBlur(30))
    # 横封面两侧必须看起来像同帧自然延展，不能因压暗而形成黑色边框。
    # 保持背景明亮并略提饱和，让左右填充与中间真实画面连续。
    bg = ImageEnhance.Brightness(bg).enhance(1.08)
    bg = ImageEnhance.Color(bg).enhance(1.06)
    bg.paste(fg, ((W - nw) // 2, 0))   # pad 模式没有"防裁"需求,前景居中即可(hbias 只服务于裁切)
    return bg


def bottom_gradient(w, h, strength=165, start=0.5):
    col = Image.new("L", (1, h), 0)
    px = col.load()
    for y in range(h):
        t = (y / h - start) / (1 - start)
        px[0, y] = int(max(0.0, min(1.0, t)) * strength)
    return col.resize((w, h))


def draw_outlined(draw, xy, text, font, fill, outline=(18, 18, 18), r=3):
    draw.text(xy, text, font=font, fill=fill, stroke_width=r, stroke_fill=outline)


_draw_ink_outlined = draw_outlined


def auto_brighten(img):
    # 成片偏暗(很多帧 luma~100,封面发灰)→ 抬亮到约 128 并微调对比/饱和
    luma = ImageStat.Stat(img.convert("L")).mean[0]
    if luma < 125:
        img = ImageEnhance.Brightness(img).enhance(min(1.7, 128.0 / max(luma, 1)))
        img = ImageEnhance.Contrast(img).enhance(1.08)
        img = ImageEnhance.Color(img).enhance(1.06)
    return img


def parse_crop(spec):
    if not spec:
        return None
    values = tuple(int(part.strip()) for part in spec.split(","))
    if len(values) != 4:
        raise ValueError(f"crop must be x0,y0,x1,y1, got: {spec}")
    x0, y0, x1, y1 = values
    if x1 <= x0 or y1 <= y0:
        raise ValueError(f"invalid crop: {spec}")
    return values


def _configured_background(src, W, H, settings):
    """Keep classic crop explicit; custom focus never changes the source policy."""
    bg = settings["background"]
    classic = bg["cropPolicy"] == "classic"
    geometry = (bg["fit"], bg["zoom"], bg["focusX"], bg["focusY"])
    if classic and geometry == ("cover", 1, .5, .5):
        image = crop_to_ratio(src, W / H).resize((W, H), Image.LANCZOS)
        crop = {"policy": "classic", "algorithm": "original-crop-to-ratio", "bottomTrimFraction": .27}
    else:
        usable = src.crop((0, 0, src.width, int(src.height * .73))) if classic else src
        sw, sh = usable.size
        if bg["fit"] == "cover":
            scale = max(W / sw, H / sh) * bg["zoom"]
        else:
            scale = min(W / sw, H / sh) * bg["zoom"]
        rw, rh = max(1, int(sw * scale + .5)), max(1, int(sh * scale + .5))
        if rw * rh > 33554432 or max(rw, rh) > 32768:
            raise ValueError("BACKGROUND_RESOURCE_LIMIT")
        foreground = usable.resize((rw, rh), Image.LANCZOS)
        x, y = int((W - rw) * bg["focusX"]), int((H - rh) * bg["focusY"])
        # Contain/zoom-out uses the same source as a blurred full-bleed backing.
        scale_back = max(W / sw, H / sh)
        bw, bh = max(W, int(sw * scale_back + .5)), max(H, int(sh * scale_back + .5))
        if bw * bh > 33554432 or max(bw, bh) > 32768:
            raise ValueError("BACKGROUND_RESOURCE_LIMIT")
        backing = usable.resize((bw, bh), Image.LANCZOS)
        bx, by = int((bw - W) * bg["focusX"]), int((bh - H) * bg["focusY"])
        image = backing.crop((bx, by, bx + W, by + H)).filter(ImageFilter.GaussianBlur(30))
        image.paste(foreground, (x, y))
        crop = {"policy": bg["cropPolicy"], "algorithm": "configured-fit", "fit": bg["fit"],
                "bottomTrimFraction": .27 if classic else 0, "zoom": bg["zoom"],
                "focus": [bg["focusX"], bg["focusY"]], "scaledSize": [rw, rh], "offset": [x, y]}
    if bg["autoBrightness"]:
        image = auto_brighten(image)
    if bg["brightness"] != 1:
        image = ImageEnhance.Brightness(image).enhance(bg["brightness"])
    gradient = bg["gradient"]
    if gradient["enabled"] and gradient["start"] < 1:
        image = Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), image,
                                bottom_gradient(W, H, gradient["strength"], gradient["start"]))
    return image, crop


def _rgb(value):
    return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))


def _classic_configured_font(draw, text, W, max_width, role):
    """The adopted center algorithm, including its integer rounding, unchanged."""
    if role == "title":
        count = len(text.replace(' ', ''))
        size = max(int(min(max_width / max(count, 1), W * .28)), 48)
        font = load_font(size, bold=True, art=True)
        width = draw.textlength(text, font=font)
        if width > 0 and abs(width - max_width) > 2:
            font = load_font(max(24, int(size * max_width / width)), bold=True, art=True)
    else:
        size = int(W * .076)
        font = load_font(size, bold=True)
        width = draw.textlength(text, font=font)
        if width > 0 and abs(width - max_width) > 2:
            font = load_font(max(18, int(size * max_width / width)), bold=True)
    return font


def _wrapped_lines(draw, text, font, width, radius):
    lines = []
    for paragraph in text.split("\n"):
        line = ""
        for char in paragraph:
            trial = line + char
            box = draw.textbbox((0, 0), trial, font=font)
            # Keep combining marks with their preceding glyph.
            if line and not unicodedata.combining(char) and box[2] - box[0] + radius * 2 > width:
                lines.append(line)
                line = char
            else:
                line = trial
        lines.append(line)
    return lines


def _ink_bbox(text, font, radius):
    """Measure the real outlined alpha, padded so the measurement cannot clip."""
    box = font.getbbox(text, stroke_width=radius)
    padding = 4
    width, height = max(1, box[2] - box[0] + padding * 2), max(1, box[3] - box[1] + padding * 2)
    if width * height > 16777216 or max(width, height) > 32768:
        raise ValueError("TEXT_MASK_RESOURCE_LIMIT")
    mask = Image.new("L", (width, height), 0)
    offset = (padding - box[0], padding - box[1])
    _draw_ink_outlined(ImageDraw.Draw(mask), offset, text, font, 255, 255, radius)
    visible = mask.getbbox()
    if visible is None:
        return None
    if min(visible[:2]) <= 0 or visible[2] >= width or visible[3] >= height:
        raise ValueError("TEXT_MASK_CLIPPED")
    return (visible[0] - offset[0], visible[1] - offset[1], visible[2] - offset[0], visible[3] - offset[1])


CLASSIC_TITLE_Y = .44


def _fit_floor(role, width, height):
    if role == "title":
        return max(32, math.ceil(min(height * .045, width * .05)))
    return max(24, math.ceil(height * .033))


def _configured_layout(draw, text, spec, role, settings, W, H, title_layout=None, max_font_size=None):
    max_width = W * min(settings["textMaxWidth"], 1 - settings["safeInset"] * 2)
    requested_radius = spec["stroke"]["widthPx"] if spec["stroke"]["enabled"] else 0
    radius = int(requested_radius + .5)
    base_text = max(text.split("\n"), key=lambda line: draw.textlength(line, font=load_font(32, art=role == "title")))
    if spec["sizeMode"] == "classic-fit":
        font = _classic_configured_font(draw, base_text, W, max_width, role)
    else:
        font = load_font(max(1, int(spec["fontSizePx"] + .5)), art=role == "title")
    requested_size = font.size
    floor = _fit_floor(role, W, H) if settings["overflow"] == "fit-font" else 1
    if spec["sizeMode"] == "manual":
        floor = min(floor, requested_size)
    if font.size < floor or (max_font_size is not None and max_font_size < floor):
        raise ValueError("TEXT_CANNOT_FIT: " + role)
    if max_font_size is not None and font.size > max_font_size:
        font = load_font(max_font_size, art=role == "title")
    # Explicit newlines carry content. Classic fitting may shrink these lines,
    # within the existing eight-line resource bound, instead of discarding them.
    max_lines = max(spec["maxLines"], len(text.split("\n"))) if spec["sizeMode"] == "classic-fit" else spec["maxLines"]
    if max_lines > 8:
        raise ValueError("TEXT_LINE_RESOURCE_LIMIT")
    def smaller_font():
        if font.size <= floor:
            raise ValueError("TEXT_CANNOT_FIT: " + role)
        return load_font(max(floor, int(font.size * .9)), art=role == "title")

    while True:
        lines = (_wrapped_lines(draw, text, font, max_width, radius)
                 if settings["overflow"] == "wrap" else text.split("\n"))
        if len(lines) > max_lines:
            if spec["sizeMode"] != "classic-fit" or font.size <= 1:
                raise ValueError("TEXT_MAX_LINES_EXCEEDED: " + role)
            font = smaller_font()
            continue
        line_step = font.size + spec["lineSpacingPx"]
        try:
            ink_boxes = [_ink_bbox(line, font, radius) for line in lines]
        except ValueError as exc:
            if (str(exc) != "TEXT_MASK_RESOURCE_LIMIT" or font.size <= 1 or
                    (settings["overflow"] != "fit-font" and spec["sizeMode"] != "classic-fit")):
                raise
            font = smaller_font()
            continue
        ink_lines = [(index, box) for index, box in enumerate(ink_boxes) if box is not None]
        if not ink_lines:
            raise ValueError("TEXT_HAS_NO_VISIBLE_INK: " + role)
        line_step = max(font.size, max(box[3] for _, box in ink_lines) - min(box[1] for _, box in ink_lines)) + spec["lineSpacingPx"]
        visible = (settings["titleAnchor"] == "visible-center" or
                   (role == "subtitle" and spec["positionMode"] == "absolute"))
        if role == "subtitle" and spec["positionMode"] == "after-title":
            # Preserve the configured line spacing from the last title origin.
            y = title_layout["lastDrawY"] + math.floor(title_layout["fontSize"] * spec["gapEm"])
            if max_font_size is not None and spec["gapEm"] > 0:
                # A positive gap in a fitted hierarchy must clear both outlines.
                first_ink = min(box[1] + i * line_step for i, box in ink_lines)
                y = max(y, title_layout["bounds"][3] + 1 - first_ink)
        elif visible:
            y = H * spec["y"] - (min(b[1] + i * line_step for i, b in ink_lines) +
                                    max(b[3] + i * line_step for i, b in ink_lines)) / 2
        else:
            y = int(H * spec["y"]) - int(font.size * .5)
        records = []
        for index, (line, ink) in enumerate(zip(lines, ink_boxes)):
            advance = draw.textlength(line, font=font)
            factor = {"left": 0, "center": .5, "right": 1}[spec["align"]]
            x = (W * spec["x"] - ink[0] - (ink[2] - ink[0]) * factor if ink and (visible or spec["align"] != "center")
                 else math.floor(W * spec["x"] - advance * factor))
            xy = (math.floor(x + .5), math.floor(y + index * line_step + .5))
            actual = draw.textbbox(xy, line, font=font)
            visible_box = [ink[0] + xy[0], ink[1] + xy[1], ink[2] + xy[0], ink[3] + xy[1]] if ink else None
            records.append({"role": role, "lineIndex": index, "text": line, "fontId": spec["fontId"],
                            "fontSize": font.size, "requestedFontSize": spec["fontSizePx"], "sizeMode": spec["sizeMode"],
                            "drawXY": list(xy), "textbbox": list(actual),
                            "outlineBbox": [actual[0] - radius, actual[1] - radius, actual[2] + radius, actual[3] + radius],
                            "visibleBbox": visible_box,
                            "outlineRadius": radius, "requestedOutlineWidth": requested_radius, "textlength": advance,
                            "fontFamily": font.getname()[0], "fontStyle": font.getname()[1]})
        visible_boxes = [r["visibleBbox"] for r in records if r["visibleBbox"] is not None]
        bounds = [min(b[0] for b in visible_boxes), min(b[1] for b in visible_boxes),
                  max(b[2] for b in visible_boxes), max(b[3] for b in visible_boxes)]
        safe_x, safe_y = W * settings["safeInset"], H * settings["safeInset"]
        in_canvas = bounds[0] >= 0 and bounds[1] >= 0 and bounds[2] <= W and bounds[3] <= H
        in_safe = bounds[0] >= safe_x and bounds[1] >= safe_y and bounds[2] <= W - safe_x and bounds[3] <= H - safe_y
        in_width = all(b[2] - b[0] <= max_width for b in visible_boxes)
        # Width fitting does not authorize a second resize for vertical placement.
        fit_width = spec["sizeMode"] == "classic-fit" and (not in_width or bounds[0] < safe_x or bounds[2] > W - safe_x)
        fit_overflow = settings["overflow"] == "fit-font" and not (in_canvas and in_safe and in_width)
        if not (fit_width or fit_overflow):
            break
        font = smaller_font()
    if not in_canvas:
        raise ValueError("TEXT_OVERFLOW: " + role + "; text including outline would be clipped")
    warnings = []
    if not in_safe:
        warnings.append({"code": "TEXT_SAFE_INSET_EXCEEDED", "role": role, "bounds": bounds})
    if not in_width:
        warnings.append({"code": "TEXT_MAX_WIDTH_EXCEEDED", "role": role, "bounds": bounds})
    if font.size != requested_size:
        warnings.append({"code": "TEXT_FONT_FITTED", "role": role, "from": requested_size, "to": font.size})
    return {"font": font, "fontSize": font.size, "lastDrawY": records[-1]["drawXY"][1],
            "records": records, "bounds": bounds, "radius": radius, "warnings": warnings}


def check_subtitle_length(subtitle):
    if len(subtitle) > 10:
        raise ValueError("COVER_SUBTITLE_TOO_LONG: 封面副标题最多10个字（含标点、空格和换行）")


def measure_configured(title, subtitle, W, H, settings, require_quality=False):
    """Use the final glyph layout for preflight; no source frame or output write."""
    if type(W) is not int or type(H) is not int or W < 160 or H < 120 or max(W, H) > 4096 or W * H > 16777216:
        raise ValueError("CANVAS_RESOURCE_LIMIT")
    for spec in (settings["title"], settings["subtitle"]):
        if type(spec["maxLines"]) is not int or not 1 <= spec["maxLines"] <= 8:
            raise ValueError("TEXT_LINE_RESOURCE_LIMIT")
    check_subtitle_length(subtitle)
    if not title.strip() or any(c in title + subtitle for c in "\x00\r") or max(len(title), len(subtitle)) > 4096:
        raise ValueError("INVALID_COVER_TEXT")
    draw = ImageDraw.Draw(Image.new("L", (1, 1)))
    automatic_hierarchy = (settings["title"]["sizeMode"] == settings["subtitle"]["sizeMode"] == "classic-fit"
                           and settings["title"]["fontSizePx"] > settings["subtitle"]["fontSizePx"])
    max_title_size = None
    while True:
        title_layout = _configured_layout(draw, title, settings["title"], "title", settings, W, H, max_font_size=max_title_size)
        layouts = [(title_layout, settings["title"])]
        if not (settings["subtitle"]["enabled"] and subtitle):
            break
        try:
            cap = None
            if automatic_hierarchy:
                cap = max(_fit_floor("subtitle", W, H),
                          math.floor(title_layout["fontSize"] * settings["subtitle"]["fontSizePx"] /
                                     settings["title"]["fontSizePx"]))
                if settings["overflow"] == "fit-font" and cap >= title_layout["fontSize"]:
                    raise ValueError("TEXT_CANNOT_FIT: subtitle")
            sub = _configured_layout(draw, subtitle, settings["subtitle"], "subtitle", settings, W, H,
                                     title_layout, cap if settings["overflow"] == "fit-font" else None)
            # Only the unshifted classic anchor has automatic group placement. Fit a
            # following subtitle within the saved hierarchy before enforcing quality.
            if (cap is not None and cap < sub["fontSize"] and settings["overflow"] == "warn"
                    and settings["titleAnchor"] == "classic-reference" and settings["title"]["y"] == CLASSIC_TITLE_Y
                    and settings["subtitle"]["positionMode"] == "after-title"
                    and sub["bounds"][3] > H * (1 - settings["safeInset"])):
                sub = _configured_layout(draw, subtitle, settings["subtitle"], "subtitle", settings, W, H, title_layout, cap)
        except ValueError as exc:
            if (str(exc) != "TEXT_CANNOT_FIT: subtitle" or settings["title"]["sizeMode"] != "classic-fit"
                    or settings["subtitle"]["positionMode"] != "after-title" or title_layout["fontSize"] <= 1):
                raise
            floor = _fit_floor("title", W, H) if settings["overflow"] == "fit-font" else 1
            if title_layout["fontSize"] <= floor:
                raise
            max_title_size = max(floor, int(title_layout["fontSize"] * .9))
            continue
        layouts.append((sub, settings["subtitle"]))
        break
    if require_quality:
        for layout, _ in layouts:
            failures = [w for w in layout["warnings"] if w["code"] in ("TEXT_SAFE_INSET_EXCEEDED", "TEXT_MAX_WIDTH_EXCEEDED")]
            if failures:
                error = ValueError("COVER_TEXT_QUALITY_FAILED")
                error.details = {"stage": "cover", "failures": failures,
                                 "canvas": {"width": W, "height": H},
                                 "safeInset": settings["safeInset"], "textMaxWidth": settings["textMaxWidth"]}
                raise error
        if (len(layouts) == 2
                and settings["title"]["sizeMode"] == settings["subtitle"]["sizeMode"] == "classic-fit"
                and settings["title"]["fontSizePx"] > settings["subtitle"]["fontSizePx"]
                and layouts[0][0]["fontSize"] < layouts[1][0]["fontSize"]):
            error = ValueError("COVER_TEXT_QUALITY_FAILED")
            error.details = {"stage": "cover", "failures": [{
                "code": "COVER_TITLE_HIERARCHY_INVERTED",
                "configuredFontSizePx": {"title": settings["title"]["fontSizePx"], "subtitle": settings["subtitle"]["fontSizePx"]},
                "measuredFontSizePx": {"title": layouts[0][0]["fontSize"], "subtitle": layouts[1][0]["fontSize"]},
                "hint": "请缩短封面主标题后重新检查，保留已设置的字体、描边和版式。"}],
                "canvas": {"width": W, "height": H}}
            raise error
    return layouts


def _vision_face_rectangles(png):
    """Run the existing Vision face request in this process so it shares the writer's lifetime."""
    import ctypes as c
    import threading

    objc = c.CDLL("/usr/lib/libobjc.A.dylib")
    vision = c.CDLL("/System/Library/Frameworks/Vision.framework/Vision")
    ptr = c.c_void_p
    objc.objc_getClass.argtypes = [c.c_char_p]
    objc.objc_getClass.restype = ptr
    objc.sel_registerName.argtypes = [c.c_char_p]
    objc.sel_registerName.restype = ptr
    objc.objc_autoreleasePoolPush.restype = ptr
    objc.objc_autoreleasePoolPop.argtypes = [ptr]
    objc.objc_autoreleasePoolPop.restype = None

    class Rect(c.Structure):
        _fields_ = [(field, c.c_double) for field in ("x", "y", "width", "height")]

    def send(receiver, selector, result=ptr, argtypes=(), args=()):
        if not receiver:
            raise ValueError("Vision receiver unavailable")
        # Intel uses a hidden return pointer for CGRect. arm64 returns it in FP registers.
        name = "objc_msgSend_stret" if result is Rect and os.uname().machine == "x86_64" else "objc_msgSend"
        method = c.CFUNCTYPE(result, ptr, ptr, *argtypes)((name, objc))
        return method(receiver, objc.sel_registerName(selector.encode("ascii")), *args)

    pool = objc.objc_autoreleasePoolPush()
    try:
        data = send(objc.objc_getClass(b"NSData"), "dataWithBytes:length:", ptr,
                    (c.c_char_p, c.c_size_t), (png, len(png)))
        options = send(objc.objc_getClass(b"NSDictionary"), "dictionary")
        handler = send(send(objc.objc_getClass(b"VNImageRequestHandler"), "alloc"), "initWithData:options:",
                       ptr, (ptr, ptr), (data, options))
        send(handler, "autorelease")
        request = send(objc.objc_getClass(b"VNDetectFaceRectanglesRequest"), "new")
        send(request, "autorelease")
        requests = send(objc.objc_getClass(b"NSArray"), "arrayWithObject:", ptr, (ptr,), (request,))
        timeout = threading.Timer(3, send, args=(request, "cancel", None))
        timeout.start()
        try:
            if not send(handler, "performRequests:error:", c.c_bool, (ptr, ptr), (requests, None)):
                raise ValueError("Face detection unavailable")
        finally:
            timeout.cancel()
            timeout.join()
        observations = send(request, "results")
        rectangles = []
        for index in range(send(observations, "count", c.c_size_t)):
            observation = send(observations, "objectAtIndex:", ptr, (c.c_size_t,), (index,))
            rect = send(observation, "boundingBox", Rect)
            rectangles.append([rect.x, 1 - rect.y - rect.height, rect.x + rect.width, 1 - rect.y])
        return rectangles
    finally:
        objc.objc_autoreleasePoolPop(pool)


def face_safety(background, layouts, settings):
    """Measure faces on the composed background before the text obscures them."""
    if sys.platform != "darwin":
        return {"status": "NOT_VERIFIED"}
    width, height = background.size
    thumb = background.copy()
    thumb.thumbnail((640, 640))
    encoded = io.BytesIO()
    thumb.save(encoded, format="PNG")
    try:
        normalized = _vision_face_rectangles(encoded.getvalue())
        if not isinstance(normalized, list) or any(
                not isinstance(rect, list) or len(rect) != 4
                or any(type(v) not in (float, int) or not math.isfinite(v) for v in rect)
                or not 0 <= rect[0] < rect[2] <= 1 or not 0 <= rect[1] < rect[3] <= 1 for rect in normalized):
            return {"status": "NOT_VERIFIED"}
    except (OSError, ValueError, AttributeError):
        return {"status": "NOT_VERIFIED"}
    faces = [[round(l*width), round(t*height), round(r*width), round(b*height)] for l,t,r,b in normalized]
    roles = [(item["role"], item["visibleBbox"]) for layout, _ in layouts
             for item in layout["records"] if item.get("visibleBbox")]
    def overlaps(box, face, shift):
        return (box[0] < face[2] and box[2] > face[0]
                and box[1] + shift < face[3] and box[3] + shift > face[1])
    hits = sorted({role for role, box in roles if any(overlaps(box, face, 0) for face in faces)})
    result = {"status": "MEASURED" if faces else "NO_FACE_DETECTED", "faceBoxes": faces, "overlapRoles": hits}
    if hits:
        inset = height * settings["safeInset"]
        # Try the smallest vertical move that separates every visible line from every face.
        gap = max(2, round(height * .012))
        candidates = {edge for _, box in roles for face in faces
                      for edge in (face[1]-box[3]-gap, face[3]-box[1]+gap)}
        for shift in sorted(candidates, key=lambda value: (abs(value), value)):
            if all(inset <= box[1]+shift < box[3]+shift <= height-inset
                   and not any(overlaps(box, face, shift) for face in faces) for _, box in roles):
                result["suggestedShiftY"] = shift / height
                break
    return result


def render_configured(frame, title, subtitle, out, W, H, settings, require_quality=False):
    layouts = measure_configured(title, subtitle, W, H, settings, require_quality)
    with Image.open(frame) as original:
        if original.width * original.height > 67108864:
            raise ValueError("SOURCE_DECODED_RESOURCE_LIMIT")
        src = original.convert("RGB")
    image, background = _configured_background(src, W, H, settings)
    safety = face_safety(image, layouts, settings)
    draw = ImageDraw.Draw(image)
    for layout, spec in layouts:
        for record in layout["records"]:
            draw_outlined(draw, record["drawXY"], record["text"], layout["font"], _rgb(spec["color"]),
                          _rgb(spec["stroke"]["color"]), layout["radius"])
    image.save(out, quality=95)
    return {"background": background, "faceSafety": safety, "text": [r for layout, _ in layouts for r in layout["records"]],
            "roles": [{"role": layout["records"][0]["role"], "visibleBbox": layout["bounds"]} for layout, _ in layouts],
            "warnings": [w for layout, _ in layouts for w in layout["warnings"]]
                + (["COVER_FACE_TEXT_OVERLAP"] if safety.get("overlapRoles") else [])}


def render(frame, title, subtitle, out, W, H, title_y=0.70, pad=False, title_mode="center", crop=None, settings=None, require_quality=False):
    if settings is not None:
        return render_configured(frame, title, subtitle, out, W, H, settings, require_quality)
    check_subtitle_length(subtitle)
    src = Image.open(frame).convert("RGB")
    if crop:
        x0, y0, x1, y1 = crop
        expected = W / H
        actual = (x1 - x0) / (y1 - y0)
        if abs(actual - expected) > 0.01:
            raise ValueError(f"crop ratio {actual:.4f} does not match target {expected:.4f}: {crop}")
        img = src.crop(crop).resize((W, H), Image.LANCZOS)
    elif pad:   # 横封面:完整装入+模糊填充,防抖音判「主要人/物展示不全」
        img = fit_pad_to_ratio(src, W, H)
    else:
        img = crop_to_ratio(src, W / H).resize((W, H), Image.LANCZOS)
    img = auto_brighten(img)
    # 横版已经用模糊同帧填满两侧；若继续套竖版的重黑渐变，会重新形成黑边观感。
    gradient = bottom_gradient(W, H, strength=55, start=0.72) if pad else bottom_gradient(W, H)
    img = Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), img, gradient)
    d = ImageDraw.Draw(img)
    # 字号基准宽度:pad 模式下前景只占中间一条(两侧是模糊填充),若仍按画布宽 W 算字号,
    # 标题会横向铺满整幅、直接盖住人脸 → 抖音照样判「主要人/物展示不全」(2026-07-16 实测)。
    # 故 pad 模式改按前景实际宽度算,让字随人走、不糊脸。
    TW = _fg_width(src, W, H) if pad else W
    # 2026-07-26 用户规则:主标题≤6字(超出醒目告警)+随包 Noto Black+白字黑边
    _tc = len(title.replace(' ', ''))
    if _tc > TITLE_MAX_CHARS:
        print(f'⚠️ 主标题{_tc}字,超{TITLE_MAX_CHARS}字上限:{title!r}——请改短后重出')
    if title_mode == "center":
        # Standalone defaults and frozen classic covers use the same ink layout.
        title_spec = {"fontId": "classic-cover-title", "sizeMode": "classic-fit", "fontSizePx": 128,
                      "stroke": {"enabled": True, "widthPx": 5, "color": "#121212"}, "maxLines": 1,
                      "lineSpacingPx": 0, "align": "center", "x": .5, "y": CLASSIC_TITLE_Y, "color": "#FFFFFF"}
        subtitle_spec = {**title_spec, "fontId": "classic-cover-subtitle", "fontSizePx": 64,
                         "stroke": {"enabled": True, "widthPx": 3, "color": "#121212"}, "enabled": True,
                         "positionMode": "after-title", "gapEm": 1.25, "color": "#F2C650"}
        layout_settings = {"title": title_spec, "subtitle": subtitle_spec, "titleAnchor": "classic-reference",
                           "textMaxWidth": min(W, TW) / W * .97, "safeInset": 0, "overflow": "fit-font"}
        for layout, spec in measure_configured(title, subtitle, W, H, layout_settings, True):
            for record in layout["records"]:
                draw_outlined(d, record["drawXY"], record["text"], layout["font"], _rgb(spec["color"]),
                              _rgb(spec["stroke"]["color"]), layout["radius"])
        img.save(out, quality=95)
        print("wrote", out, (W, H), "mode=center")
        return
    tf = load_font(int(TW * 0.140), bold=True, art=True)
    # 超宽自缩(2026-07-24):竖版10字标题按0.140会溢出画布被切字→宽超94%时按比例缩字号
    _tw0 = d.textlength(title, font=tf)
    if _tw0 > W * 0.94:
        tf = load_font(max(24, int(int(TW * 0.140) * (W * 0.94) / _tw0)), bold=True, art=True)
    ty = int(H * title_y)
    # 夹紧:保证副标题不会被画布下沿裁掉(抖音会判「横封面存在问题·导致流量减少」)。
    # 各画幅高宽比不同,同一个 title_y 在竖版放得下、横版会溢出,故按本画幅算上限。
    if subtitle:
        sf_size = int(TW * 0.076)
        max_ty = H - int(TW * 0.165) - sf_size - int(H * 0.02)
        ty = min(ty, max_ty)
    tw = d.textlength(title, font=tf)
    draw_outlined(d, ((W - tw) // 2, ty), title, tf, (255, 255, 255), r=4)
    if subtitle:
        sf = load_font(int(TW * 0.076), bold=True)
        _sw0 = d.textlength(subtitle, font=sf)
        if _sw0 > W * 0.94:
            sf = load_font(max(18, int(int(TW * 0.076) * (W * 0.94) / _sw0)), bold=True)
        sw = d.textlength(subtitle, font=sf); sy = ty + int(TW * 0.165)
        draw_outlined(d, ((W - sw) // 2, sy), subtitle, sf, GOLD, r=3)
    img.save(out, quality=95)
    print("wrote", out, (W, H))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frame", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--subtitle", default="")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--hbias", type=float, default=0.5)
    ap.add_argument(
        "--horizontal-mode",
        choices=("full-bleed", "blur-fill"),
        default="full-bleed",
        help="横封面默认满版裁切、无左右补边；仅需保留完整竖屏人物时才用 blur-fill",
    )
    # 标题纵向位置(占画面高度比例),默认0.70=历史行为不变;当底片里大陈偏低、标题压脸时,调到0.78~0.80把标题压到脸下方
    ap.add_argument("--title-y", type=float, default=0.70)
    ap.add_argument(
        "--title-mode",
        choices=("center", "bottom"),
        default="center",
        help="center=主标题居中铺满；bottom=标题压在下方安全区，避免遮住人物面部",
    )
    ap.add_argument("--v-crop", default="", help="竖封面源图精确裁框 x0,y0,x1,y1；提供后不再切底部27%%")
    ap.add_argument("--p-crop", default="", help="9:16海报源图精确裁框 x0,y0,x1,y1；提供后不再切底部27%%")
    a = ap.parse_args()
    global HBIAS; HBIAS = a.hbias
    vertical_crop = parse_crop(a.v_crop)
    poster_crop = parse_crop(a.p_crop)
    render(
        a.frame,
        a.title,
        a.subtitle,
        f"{a.out_dir}/cover-vertical-3x4.png",
        1080,
        1440,
        a.title_y,
        title_mode=a.title_mode,
        crop=vertical_crop,
    )
    # 用户要求横封面无黑框：默认 full-bleed 直接铺满 4:3；需要保留完整竖屏人物时可显式选 blur-fill。
    render(
        a.frame,
        a.title,
        a.subtitle,
        f"{a.out_dir}/cover-horizontal-4x3.png",
        1440,
        1080,
        a.title_y,
        pad=a.horizontal_mode == "blur-fill",
        title_mode=a.title_mode,
    )
    render(
        a.frame,
        a.title,
        a.subtitle,
        f"{a.out_dir}/poster-9x16.png",
        810,
        1440,
        a.title_y,
        title_mode=a.title_mode,
        crop=poster_crop,
    )  # 抖音首帧海报(9:16,标题自适应)


if __name__ == "__main__":
    main()
