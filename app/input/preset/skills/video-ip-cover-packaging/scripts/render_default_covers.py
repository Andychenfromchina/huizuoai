#!/usr/bin/env python3
"""Render the fixed default cover style using the existing, hash-bound renderer."""
import argparse
import hashlib
import io
import json
import os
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
    path = Path(spec["path"]).expanduser()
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
    font_bytes = {key: checked_bytes(value, f"FONT_{key.upper()}") for key, value in profile["fonts"].items()}

    def strict_font(size, bold=True, art=False):
        key = "title" if art else "subtitle"
        spec = profile["fonts"][key]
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
        "wrapper_sha256": digest(Path(__file__).read_bytes()),
        "renderer": profile["renderer"], "fonts": profile["fonts"],
        "source": {"path": str(frame), "sha256": digest(source_bytes), "size": list(source_size)},
        "controls": {
            "title_mode": "center", "pad": False, "horizontal_mode": "full-bleed",
            "rectangle_panel": False, "non_text_draw_calls": 0,
            "existing_bottom_gradient_retained": True,
            "nominal_target_width_fraction": 0.97, "nominal_title_center_fraction": 0.44,
            "geometry_note": "Actual textbbox is measured below; the original font-size positioning algorithm is unchanged.",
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
            os.link(stage / "style-receipt.json", destination / "style-receipt.json")
        except OSError as exc:
            # Do not unlink paths that another process might have replaced.
            # A failed copy has no success receipt; preserve its explicit partial directory.
            raise ValueError(f"OUTPUT_COPY_FAILED_PARTIAL_DIRECTORY: {destination}") from exc
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--frame", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--subtitle", default="")
    parser.add_argument("--out-dir", required=True)
    for key in ("v", "h", "p"):
        parser.add_argument(f"--{key}-crop")
    args = parser.parse_args()
    try:
        result = render_default_covers(**vars(args))
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"DEFAULT_COVER_RENDER_FAILED: {exc}\n")
    print(json.dumps({"status": result["status"], "style_id": result["style_id"],
                      "out_dir": str(Path(args.out_dir).absolute())}, ensure_ascii=False))


if __name__ == "__main__":
    main()
