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
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageEnhance, ImageStat

TITLE_MAX_CHARS = 6  # 封面主标题≤6字(2026-07-26 用户规则)
GOLD = (242, 198, 80)
HBIAS = 0.5  # 横向裁切偏置: 0.5=居中, >0.5 偏右(大陈固定在画面右侧时用,避免被裁掉)


def load_font(size, bold=True, art=False):
    """Use the declared exact face; a missing dependency never changes the design."""
    profile = Path(__file__).resolve().parents[1] / "references/default-cover-style.json"
    spec = json.loads(profile.read_text(encoding="utf-8"))["fonts"]["title" if art else "subtitle"]
    path = Path(spec["path"]).expanduser()
    if not path.is_absolute():
        path = profile.parent / path
    if not path.is_file():
        raise ValueError(f"FONT_MISSING: {path}; install the declared font; no fallback")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != spec["sha256"]:
        raise ValueError(f"FONT_SHA_MISMATCH: {path}")
    font = ImageFont.truetype(io.BytesIO(data), size, index=spec["index"])
    if list(font.getname()) != spec["family_style"]:
        raise ValueError(f"FONT_FACE_MISMATCH: {path}")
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
    x, y = xy
    for dx in range(-r, r + 1):
        for dy in range(-r, r + 1):
            if dx * dx + dy * dy >= r:
                draw.text((x + dx, y + dy), text, font=font, fill=outline)
    draw.text((x, y), text, font=font, fill=fill)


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


def render(frame, title, subtitle, out, W, H, title_y=0.70, pad=False, title_mode="center", crop=None):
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
    # 2026-07-26 用户规则:主标题≤6字(超出醒目告警)+加粗艺术体(庞门正道标题体)+白字黑边
    _tc = len(title.replace(' ', ''))
    if _tc > TITLE_MAX_CHARS:
        print(f'⚠️ 主标题{_tc}字,超{TITLE_MAX_CHARS}字上限:{title!r}——请改短后重出')
    if title_mode == "center":
        # 2026-07-26 用户规则②:标题放中间(遮挡人脸也允许)+加粗加大
        # 2026-07-29 用户规则:主标题铺满左右宽度——字号按标题字数自适应到画布97%宽
        # (描边r=5需两侧各留≈1.5%安全边防切边;6字≈0.162W/字,5字≈0.194W/字,4字≈0.2425W/字),短标题封顶0.28W防过高
        size = max(int(min(W * 0.97 / max(_tc, 1), W * 0.28)), 48)
        tf = load_font(size, bold=True, art=True)
        # 实测精确铺满(2026-07-29):按渲染实测宽双向缩放到97%W(字体有侧 bearings,按字号估算只到89%)
        _tw0 = d.textlength(title, font=tf)
        if _tw0 > 0 and abs(_tw0 - W * 0.97) > 2:
            tf = load_font(max(24, int(size * (W * 0.97) / _tw0)), bold=True, art=True)
        tw = d.textlength(title, font=tf)
        ty = int(H * 0.44) - int(tf.size * 0.5)   # 视觉中线略偏上
        draw_outlined(d, ((W - tw) // 2, ty), title, tf, (255, 255, 255), r=5)
        if subtitle:
            # 2026-07-29 用户规则:副标题也铺满左右宽度(实测97%)+字数控制在10个字左右
            _sc = len(subtitle.replace(' ', ''))
            if _sc < 8 or _sc > 12:
                print(f'⚠️ 副标题{_sc}字,建议控制在10个字左右:{subtitle!r}')
            sf = load_font(int(TW * 0.076), bold=True)
            _sw0 = d.textlength(subtitle, font=sf)
            _starget = min(W, TW) * 0.97   # pad模式(横封面)按前景宽,其余按画布宽
            if _sw0 > 0 and abs(_sw0 - _starget) > 2:
                sf = load_font(max(18, int(int(TW * 0.076) * _starget / _sw0)), bold=True)
            sw = d.textlength(subtitle, font=sf)
            draw_outlined(d, ((W - sw) // 2, ty + int(tf.size * 1.25)), subtitle, sf, GOLD, r=3)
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
