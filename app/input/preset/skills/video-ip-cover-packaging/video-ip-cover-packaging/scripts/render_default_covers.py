#!/usr/bin/env python3
"""Render the fixed default cover style using the existing, hash-bound renderer."""
import argparse
import hashlib
import io
import json
import os
import stat
from pathlib import Path
import tempfile
import types

import subprocess
import sys
if __name__ == "__main__":
    result = subprocess.run([sys.executable, str(Path(__file__).with_name("check_portable_dependencies.py"))], check=False)
    if result.returncode:
        raise SystemExit("默认封面依赖尚未就绪：请按上面的中文提示补齐指定字体或 Python/Pillow；未生成封面，也不会回退字体。")

from PIL import Image, ImageDraw, ImageFont

PROFILE_PATH = Path(__file__).resolve().parents[1] / "references/default-cover-style.json"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def checked_bytes(spec, label):
    path = Path(spec['path'])
    if label.startswith('FONT'):
        if path.is_absolute() or '~' in spec['path']:
            raise ValueError('FONT_UNAVAILABLE: PACKAGE_RELATIVE_PATH_REQUIRED')
        if not (PROFILE_PATH.parent / path).resolve().is_relative_to(PROFILE_PATH.parent.parent.resolve() / 'assets/fonts'):
            raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED')
    if not path.is_absolute():
        path = (PROFILE_PATH.parent / path).resolve()
    if not path.is_file():
        raise ValueError(f"{label}_MISSING: {path}; install the declared dependency explicitly; no automatic download")
    data = path.read_bytes()
    if digest(data) != spec["sha256"]:
        raise ValueError(f"{label}_SHA_MISMATCH: {path}")
    return data


def load_dependencies(profile):
    renderer_bytes = checked_bytes(profile["renderer"], "RENDERER")
    for key, spec in profile['fonts'].items():
        if spec.get('license') != 'OFL-1.1':
            raise ValueError('FONT_UNAVAILABLE: OFL_DECLARATION_REQUIRED')
        checked_bytes({'path': spec['license_path'], 'sha256': spec['license_sha256']}, 'FONT_LICENSE_' + key.upper())
    font_bytes = {key: checked_bytes(value, f"FONT_{key.upper()}") for key, value in profile["fonts"].items()}

    def strict_font(size, bold=True, art=False):
        key = "title" if art else "subtitle"
        spec = profile["fonts"][key]
        if type(spec.get("index")) is not int or spec["index"] != 0:
            raise ValueError(f"FONT_{key.upper()}_FACE_MISMATCH")
        try:
            font = ImageFont.truetype(io.BytesIO(font_bytes[key]), size, index=spec["index"])
        except Exception as exc:
            raise ValueError(f"FONT_{key.upper()}_LOAD_FAILED: no fallback permitted") from exc
        if list(font.getname()) != spec["family_style"]:
            raise ValueError(f"FONT_{key.upper()}_FACE_MISMATCH: {font.getname()!r}")
        return font

    strict_font(48, art=True)
    strict_font(48)
    renderer = types.ModuleType("bound_default_cover_renderer")
    renderer.__file__ = profile["renderer"]["path"]
    exec(compile(renderer_bytes, renderer.__file__, "exec"), renderer.__dict__)
    renderer.load_font = strict_font
    return renderer


class TextOnlyDraw:
    """The bound renderer only needs text measurement and text drawing."""
    def __init__(self, image):
        self.draw = ImageDraw.Draw(image)

    def __getattr__(self, name):
        if name not in {"text", "textbbox", "textlength"}:
            raise ValueError(f"NON_TEXT_DRAW_OPERATION_REJECTED: {name}")
        return getattr(self.draw, name)


def parse_crop(value, source_size, output_size):
    if not value:
        return None
    try:
        result = tuple(int(x.strip()) for x in value.split(","))
        x0, y0, x1, y1 = result
    except (ValueError, TypeError) as exc:
        raise ValueError("CROP_EXPECTED_X0_Y0_X1_Y1") from exc
    sw, sh = source_size
    if not (0 <= x0 < x1 <= sw and 0 <= y0 < y1 <= sh):
        raise ValueError("CROP_OUTSIDE_SOURCE")
    if abs((x1 - x0) / (y1 - y0) - output_size[0] / output_size[1]) > 0.01:
        raise ValueError("CROP_RATIO_MISMATCH")
    return result


def render_default_covers(frame, title, subtitle, out_dir, v_crop=None, h_crop=None, p_crop=None):
    """Only cover text, a source frame, a new destination and background crops vary."""
    frame = Path(frame).expanduser().resolve(strict=True)
    destination = Path(out_dir).expanduser().absolute()
    if os.path.lexists(destination):
        raise ValueError(f"OUTPUT_ALREADY_EXISTS: {destination}")
    if not destination.parent.is_dir():
        raise ValueError("OUTPUT_PARENT_MISSING")
    if not title.strip() or any(char in title + subtitle for char in "\r\n\x00"):
        raise ValueError("SINGLE_LINE_NONEMPTY_TITLE_REQUIRED")
    profile_bytes = PROFILE_PATH.read_bytes()
    sys.path.insert(0, str(PROFILE_PATH.resolve().parents[2]))
    profile = json.loads(profile_bytes)
    if profile["style_id"] != "cover-default-reference-v2" or profile["title_mode"] != "center" or profile["pad"] is not False:
        raise ValueError("DEFAULT_STYLE_CONTRACT_CHANGED")
    renderer = load_dependencies(profile)
    source_bytes = frame.read_bytes()
    with Image.open(io.BytesIO(source_bytes)) as source:
        source.load()
        source_size = source.size
    crops = dict(zip(("vertical", "horizontal", "poster"), (v_crop, h_crop, p_crop)))
    for spec in profile["outputs"]:
        crops[spec["role"]] = parse_crop(crops[spec["role"]], source_size, spec["size"])
    renderer.ImageDraw = types.SimpleNamespace(Draw=TextOnlyDraw)
    original_draw = renderer.draw_outlined
    measured = []

    def measured_draw(draw, xy, text, font, fill, outline=(18, 18, 18), r=3):
        box = draw.textbbox(xy, text, font=font)
        if not (box[0] - r >= 0 and box[1] - r >= 0
                and box[2] + r <= width and box[3] + r <= height):
            raise ValueError("TEXT_OUTLINE_OUTSIDE_OUTPUT: 封面文字含描边超出画布，请调整封面文案后重试")
        role = "title" if not measured else "subtitle"
        font_spec = profile["fonts"][role]
        measured.append({
            "role": role, "text": text, "font_family_style": list(font.getname()),
            "font_index": font_spec["index"], "font_size": font.size,
            "draw_xy": list(xy), "textbbox": list(box),
            "textbbox_center": [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
            "textbbox_width": box[2] - box[0], "textlength": draw.textlength(text, font=font),
            "fill": list(fill), "outline": list(outline), "outline_radius": r,
        })
        return original_draw(draw, xy, text, font, fill, outline=outline, r=r)

    renderer.draw_outlined = measured_draw
    receipt = {
        "schema": "baishang-default-cover-style-receipt.v1", "style_id": profile["style_id"],
        "status": "LOCAL_COVERS_RENDERED", "style_sha256": digest(profile_bytes),
        "template": "classic", "usage": "STANDALONE_PREVIEW_NOT_FORMAL",
        "wrapper_sha256": digest(Path(__file__).read_bytes()),
        "renderer": profile["renderer"], "fonts": profile["fonts"],
        "source": {"path": str(frame), "sha256": digest(source_bytes), "size": list(source_size)},
        "controls": {
            "title_mode": "center", "pad": False, "horizontal_mode": "full-bleed",
            "rectangle_panel": False, "non_text_draw_calls": 0,
            "existing_bottom_gradient_retained": True,
            "nominal_target_width_fraction": 0.97, "nominal_title_center_fraction": 0.44,
            "geometry_note": "Outlined ink is fitted to the canvas; subtitle ink starts 1.25 title em below title ink.",
        },
        "approval_required_by_wrapper": False, "outputs": [],
    }
    with tempfile.TemporaryDirectory(prefix=".default-covers-", dir=destination.parent) as temporary:
        stage = Path(temporary)
        for spec in profile["outputs"]:
            measured.clear()
            width, height = spec["size"]
            output = stage / spec["name"]
            renderer.render(io.BytesIO(source_bytes), title, subtitle, str(output), width, height,
                            pad=False, title_mode="center", crop=crops[spec["role"]])
            if len(measured) != (2 if subtitle else 1):
                raise ValueError("TEXT_DRAW_COUNT_MISMATCH")
            with Image.open(output) as image:
                if image.size != (width, height):
                    raise ValueError("OUTPUT_DIMENSION_MISMATCH")
                preview_size = (int(width * 0.25 + 0.5), int(height * 0.25 + 0.5))
                preview_name = output.stem + "-preview-25pct.png"
                image.resize(preview_size, Image.Resampling.LANCZOS).save(stage / preview_name)
                pixels_sha = digest(image.convert("RGB").tobytes())
            receipt["outputs"].append({
                "role": spec["role"], "path": spec["name"], "size": [width, height],
                "sha256": digest(output.read_bytes()), "rgb_pixels_sha256": pixels_sha,
                "crop": list(crops[spec["role"]]) if crops[spec["role"]] else None,
                "text": list(measured),
                "preview": {"path": preview_name, "requested_scale": 0.25, "size": list(preview_size),
                            "sha256": digest((stage / preview_name).read_bytes())},
            })
        (stage / "style-receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n")
        # Reserve exclusively: never replace even an empty, concurrently created directory.
        destination.mkdir()
        try:
            for source in sorted(stage.iterdir()):
                if source.name == "style-receipt.json":
                    continue
                target = destination / source.name
                with target.open("xb") as stream:
                    stream.write(source.read_bytes())
                    stream.flush()
                    os.fsync(stream.fileno())
            # Publish the complete receipt last, exclusively and without replacing
            # an existing path. Stage cleanup leaves the final inode intact.
            with (stage / "style-receipt.json").open("rb") as stream:
                os.fsync(stream.fileno())
            with (destination / "style-receipt.json").open("xb") as stream:
                stream.write((stage / "style-receipt.json").read_bytes())
                stream.flush()
                os.fsync(stream.fileno())
        except OSError as exc:
            # Do not unlink paths that another process might have replaced.
            # A failed copy has no success receipt; preserve its explicit partial directory.
            raise ValueError(f"OUTPUT_COPY_FAILED_PARTIAL_DIRECTORY: {destination}") from exc
    return receipt


def configured_renderer(title, subtitle, settings, fonts):
    """Shared exact-byte fonts and renderer for both preflight and final layout."""
    from font_resources import verified_font
    profile = json.loads(PROFILE_PATH.read_bytes())
    renderer_bytes = checked_bytes(profile["renderer"], "RENDERER")
    renderer = types.ModuleType("bound_configured_cover_renderer")
    renderer.__file__ = str((PROFILE_PATH.parent / profile["renderer"]["path"]).resolve())
    exec(compile(renderer_bytes, renderer.__file__, "exec"), renderer.__dict__)
    references, base_fonts = {}, {}
    for role in ("title", "subtitle"):
        if role == "subtitle" and not (settings[role]["enabled"] and subtitle):
            continue
        font_id = settings[role]["fontId"]
        matches = [ref for ref in fonts if ref["fontId"] == font_id]
        if len(matches) != 1:
            raise ValueError("FONT_UNAVAILABLE")
        ref = matches[0]
        try:
            font = verified_font(ref["path"], ref["sha256"], ref["faceIndex"], ref["family"], ref["style"], 32, text=title if role == "title" else subtitle)
        except (OSError, ValueError) as exc:
            if str(exc).startswith(("FONT_MISSING_GLYPHS", "FONT_GLYPH_CHECK_UNAVAILABLE")):
                raise
            raise ValueError("FONT_UNAVAILABLE") from None
        references[role], base_fonts[role] = dict(ref), font

    def selected_font(size, bold=True, art=False):
        if type(size) is not int or not 1 <= size <= 4096:
            raise ValueError("FONT_SIZE_RESOURCE_LIMIT")
        role = "title" if art else "subtitle"
        # font_variant keeps the verified in-memory font bytes, avoiding a path reopen.
        return base_fonts[role].font_variant(size=size)

    renderer.load_font = selected_font
    return renderer, references, renderer_bytes


def preflight_configured_cover(title, subtitle, settings, fonts, target, snapshot, mode="final"):
    from render_subtitle_png import snapshot_binding
    if mode not in ("preview", "final"):
        raise ValueError("INVALID_RENDER_MODE")
    binding = snapshot_binding(snapshot, target, settings, fonts)
    renderer, _, _ = configured_renderer(title, subtitle, settings, fonts)
    width, height = settings["canvas"]["width"], settings["canvas"]["height"]
    layouts = renderer.measure_configured(title, subtitle, width, height, settings, require_quality=mode == "final")
    return {"binding": binding, "canvas": settings["canvas"],
            "text": [record for layout, _ in layouts for record in layout["records"]],
            "warnings": [warning for layout, _ in layouts for warning in layout["warnings"]]}


def render_configured_cover(frame, title, subtitle, out_dir, settings, fonts, target=None, snapshot=None, mode="final"):
    """One validated target, one new directory; no preferences or member state read."""
    from render_subtitle_png import snapshot_binding

    if mode not in ("preview", "final"):
        raise ValueError("INVALID_RENDER_MODE")
    if not isinstance(target, dict) or target.get("kind") != "cover":
        raise ValueError("RENDER_TARGET_SNAPSHOT_MISMATCH")
    binding = snapshot_binding(snapshot, target, settings, fonts)

    destination = Path(out_dir).absolute()
    if os.path.lexists(destination):
        raise ValueError("OUTPUT_ALREADY_EXISTS")
    if destination.parent.resolve(strict=True) != destination.parent:
        raise ValueError("OUTPUT_PARENT_ALIAS")
    if not destination.parent.is_dir():
        raise ValueError("OUTPUT_PARENT_MISSING")
    source_path = Path(frame).absolute()
    if source_path.resolve(strict=True) != source_path:
        raise ValueError("SOURCE_PATH_ALIAS")
    descriptor = os.open(source_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as source_file:
        source_stat = os.fstat(source_file.fileno())
        if not stat.S_ISREG(source_stat.st_mode) or source_stat.st_nlink != 1:
            raise ValueError("SOURCE_NOT_REGULAR")
        if source_stat.st_size > 128 * 1024 * 1024:
            raise ValueError("SOURCE_RESOURCE_LIMIT")
        source_bytes = source_file.read(128 * 1024 * 1024 + 1)
        if len(source_bytes) > 128 * 1024 * 1024:
            raise ValueError("SOURCE_RESOURCE_LIMIT")
    with Image.open(io.BytesIO(source_bytes)) as source:
        if source.width * source.height > 67108864:
            raise ValueError("SOURCE_DECODED_RESOURCE_LIMIT")
        source.load()
        source_size = source.size

    renderer, references, renderer_bytes = configured_renderer(title, subtitle, settings, fonts)
    width, height = settings["canvas"]["width"], settings["canvas"]["height"]
    with tempfile.TemporaryDirectory(prefix=".configured-cover-", dir=destination.parent) as temporary:
        stage = Path(temporary)
        output = stage / "cover.png"
        measurement = renderer.render(io.BytesIO(source_bytes), title, subtitle, str(output), width, height,
                                      settings=settings, require_quality=mode == "final")
        with Image.open(output) as rendered:
            rendered.load()
            if rendered.size != (width, height):
                raise ValueError("OUTPUT_DIMENSION_MISMATCH")
            pixel_sha = digest(rendered.convert("RGB").tobytes())
            preview_size = (int(width * .25 + .5), int(height * .25 + .5))
            rendered.resize(preview_size, Image.Resampling.LANCZOS).save(stage / "preview.png")
        full_sha, preview_sha = digest(output.read_bytes()), digest((stage / "preview.png").read_bytes())
        target_fields = {key: target[key] for key in ("platform", "orientation") if target and key in target}
        artifacts = [
            {"kind": "cover", "path": "cover.png", "sha256": full_sha, "width": width, "height": height, **target_fields},
            {"kind": "preview", "path": "preview.png", "sha256": preview_sha,
             "width": preview_size[0], "height": preview_size[1], "parentSha256": full_sha, **target_fields},
        ]
        receipt = {
            "schemaVersion": 1, "status": "RENDERED_LOCAL",
            "snapshotId": snapshot.get("id") if snapshot else None,
            "snapshotSha256": snapshot.get("sha256") if snapshot else None,
            "binding": binding,
            "target": target, "settings": settings,
            "sourceSha256": digest(source_bytes), "sourceSize": list(source_size),
            "renderer": {"sha256": digest(renderer_bytes), "bytes": len(renderer_bytes)},
            "wrapper": {"sha256": digest(Path(__file__).read_bytes())},
            "fontPins": list(references.values()), "artifacts": artifacts,
            "rgbPixelsSha256": pixel_sha, "measurements": measurement,
            "warnings": measurement["warnings"],
        }
        receipt_bytes = (json.dumps(receipt, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()
        destination.mkdir()
        try:
            for name in ("cover.png", "preview.png"):
                with (destination / name).open("xb") as stream:
                    stream.write((stage / name).read_bytes())
                    stream.flush()
                    os.fsync(stream.fileno())
            with (destination / "style-receipt.json").open("xb") as stream:
                stream.write(receipt_bytes)
                stream.flush()
                os.fsync(stream.fileno())
        except OSError:
            raise ValueError("OUTPUT_COPY_FAILED_PARTIAL_DIRECTORY") from None
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--frame", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--subtitle", default="")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--template", choices=["classic"])
    for key in ("v", "h", "p"):
        parser.add_argument(f"--{key}-crop")
    args = parser.parse_args()
    if args.template != "classic":
        parser.error("CLASSIC_TEMPLATE_SELECTION_REQUIRED")
    del args.template
    try:
        result = render_default_covers(**vars(args))
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"DEFAULT_COVER_RENDER_FAILED: {exc}\n")
    print(json.dumps({"status": result["status"], "style_id": result["style_id"],
                      "template": result["template"], "usage": result["usage"],
                      "out_dir": str(Path(args.out_dir).absolute())}, ensure_ascii=False))


if __name__ == "__main__":
    main()
