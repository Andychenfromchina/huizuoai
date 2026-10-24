#!/usr/bin/env python3
"""Check the declared bundle without system font discovery or fallback."""
import hashlib, importlib.util, json, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]
checks = []
try:
    import PIL
    from PIL import ImageFont
    import io
    pillow = "AVAILABLE"
except ImportError:
    pillow = "MISSING"
try:
    p = json.loads((root / "references/default-cover-style.json").read_text())
    manifest = json.loads((root / "references/portable-dependencies.json").read_text())
    def checked(name, expected, font=False):
        path = Path(name)
        if path.is_absolute() or "~" in name:
            raise ValueError("PACKAGE_RELATIVE_PATH_REQUIRED")
        path = (root / "references" / path).resolve()
        if font and not path.is_relative_to(root.resolve() / "assets/fonts"):
            raise ValueError("PACKAGE_FONT_PATH_REQUIRED")
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError("SHA_MISMATCH")
        return data
    entries = [("renderer", p["renderer"])] + [(k + "_font", v) for k, v in p["fonts"].items()]
    video = [r for r in manifest["dependencies"] if r.get("id") == "video_subtitle_font"]
    if len(video) != 1:
        raise ValueError("FONT_UNAVAILABLE: BUNDLED_DECLARATION_MISSING_OR_DUPLICATE")
    entries.append(("video_subtitle_font", {**video[0], "path": "../" + video[0]["installed_path"],
        "license_path": "../" + video[0]["license_path"]}))
    for key, spec in entries:
        try:
            is_font = key != "renderer"
            if is_font:
                if spec.get("license") != "OFL-1.1" or type(spec.get("index")) is not int or spec["index"] != 0:
                    raise ValueError("FONT_UNAVAILABLE: BUNDLED_FACE_OR_LICENSE_INVALID")
                checked(spec["license_path"], spec["license_sha256"], True)
            data = checked(spec["path"], spec["sha256"], is_font)
            if is_font:
                if pillow != "AVAILABLE":
                    raise ValueError("PILLOW_UNAVAILABLE")
                if list(ImageFont.truetype(io.BytesIO(data), 16, index=spec["index"]).getname()) != spec["family_style"]:
                    raise ValueError("FONT_FACE_MISMATCH")
            checks.append({"id": key, "status": "MATCH", "expected_sha256": spec["sha256"]})
        except (OSError, ValueError, TypeError, KeyError) as exc:
            checks.append({"id": key, "status": "UNAVAILABLE", "reason": str(exc)[:512]})
except (OSError, ValueError, TypeError, KeyError) as exc:
    checks.append({"id": "declaration", "status": "UNAVAILABLE", "reason": str(exc)[:512]})
ok = bool(checks) and all(x["status"] == "MATCH" for x in checks) and pillow == "AVAILABLE"
print(json.dumps({"status": "DEPENDENCIES_MATCH_NOT_RENDER_QC" if ok else "COVER_DEPENDENCIES_UNAVAILABLE",
    "message": "随包字体、许可和渲染器已匹配，尚未进行封面渲染验收" if ok else "随包字体、许可或渲染器不匹配；未生成封面，不下载或替代字体。",
    "checks": checks, "pillow": pillow, "download_performed": False, "fallback_performed": False}, ensure_ascii=False))
sys.exit(0 if ok else 2)
