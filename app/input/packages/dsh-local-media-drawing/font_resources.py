"""Verified local font faces. No download, substitution or font copying."""
import ctypes
import hashlib
import io
import json
import struct
from pathlib import Path
from PIL import ImageFont

ROOT = Path(__file__).resolve().parent
PINGFANG = {
    "path": "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc",
    "sha256": "9ff3ce9439fe285cdabb46f9ceb46b1ac58f1ca07e6f4a764e8286db621a0af9",
    "faceIndex": 11, "family": "PingFang SC", "style": "Semibold",
}
STANDARD_DIRS = (Path("/System/Library/Fonts"), Path("/Library/Fonts"))
MAX_FONT_BYTES = 128 * 1024 * 1024

def font_bytes(path):
    p = Path(path)
    if not p.is_absolute() or not p.is_file():
        raise ValueError("FONT_UNAVAILABLE: " + str(p))
    if p.stat().st_size > MAX_FONT_BYTES:
        raise ValueError("FONT_RESOURCE_TOO_LARGE")
    return p.resolve(strict=True), p.read_bytes()

def verified_font(path, sha256, face_index, family, style, size, text=None):
    """Load verified bytes, so a changed file cannot silently change a render."""
    if type(face_index) is not int or not 0 <= face_index < 256:
        raise ValueError("FONT_FACE_INVALID")
    if not isinstance(size, int) or isinstance(size, bool) or not 1 <= size <= 4096:
        raise ValueError("FONT_SIZE_INVALID")
    p, data = font_bytes(path)
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError("FONT_SHA_MISMATCH: " + str(p))
    font = ImageFont.truetype(io.BytesIO(data), size=size, index=face_index)
    if font.getname() != (family, style):
        raise ValueError("FONT_FACE_MISMATCH: " + str(p))
    if text is not None:
        missing = missing_glyphs(data, face_index, family, style, text)
        if missing:
            raise ValueError("FONT_MISSING_GLYPHS: " + json.dumps({"missingCodepoints": ["U+%04X" % ord(char) for char in missing], "fontChoice": replacement_font(text)}, ensure_ascii=False))
    return font

def default_fonts():
    profile = json.loads((ROOT / "video-ip-cover-packaging/references/default-cover-style.json").read_text())
    # Exact forward-compatible ID; both records retain the same verified face pins.
    records = [{"fontId": alias, **PINGFANG}
               for alias in ("classic-subtitle", "pingfang-sc-semibold")]
    references = ROOT / "video-ip-cover-packaging/references"
    for role, alias in (("title", "classic-cover-title"), ("subtitle", "classic-cover-subtitle")):
        spec = profile["fonts"][role]
        # Bundled fonts are declared relative to the profile (as render_default_covers
        # resolves them); system fonts keep their absolute exact-byte path.
        path = Path(spec["path"])
        path = path if path.is_absolute() else (references / path).resolve(strict=True)
        records.append({"fontId": alias, "path": str(path), "sha256": spec["sha256"],
                        "faceIndex": spec["index"], "family": spec["family_style"][0],
                        "style": spec["family_style"][1]})
    return records

GLYPH_SAMPLE = "AI新媒体员工工作台，。！？0123456789Aa"


def missing_glyphs(data, face_index, family, style, text):
    """macOS CoreText maps exact in-memory face glyphs; no cascade/fallback lookup."""
    try:
        cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        ct = ctypes.CDLL('/System/Library/Frameworks/CoreText.framework/CoreText')
        ptr, integer = ctypes.c_void_p, ctypes.c_long
        def api(lib, name, result, args):
            fn = getattr(lib, name); fn.restype = result; fn.argtypes = args
            return fn
        create = api(cf, 'CFDataCreate', ptr, [ptr, ptr, integer])
        descriptors = api(ct, 'CTFontManagerCreateFontDescriptorsFromData', ptr, [ptr])
        count = api(cf, 'CFArrayGetCount', integer, [ptr])
        at = api(cf, 'CFArrayGetValueAtIndex', ptr, [ptr, integer])
        create_font = api(ct, 'CTFontCreateWithFontDescriptor', ptr, [ptr, ctypes.c_double, ptr])
        family_name = api(ct, 'CTFontCopyFamilyName', ptr, [ptr])
        copy_name = api(ct, 'CTFontCopyName', ptr, [ptr, ptr])
        style_key = ptr.in_dll(ct, 'kCTFontStyleNameKey')
        string_bytes = api(cf, 'CFStringGetCString', ctypes.c_bool, [ptr, ptr, integer, ctypes.c_uint32])
        glyphs = api(ct, 'CTFontGetGlyphsForCharacters', ctypes.c_bool, [ptr, ptr, ptr, integer])
        release = api(cf, 'CFRelease', None, [ptr])
        held = []
        def keep(value):
            if not value: raise ValueError('FONT_GLYPH_CHECK_UNAVAILABLE')
            held.append(value); return value
        def string(value):
            buffer = ctypes.create_string_buffer(2048)
            if not string_bytes(keep(value), buffer, len(buffer), 0x08000100):
                raise ValueError('FONT_GLYPH_CHECK_UNAVAILABLE')
            return buffer.value.decode('utf8')
        try:
            source = keep(create(None, data, len(data)))
            faces = keep(descriptors(source))
            if not 0 <= face_index < count(faces): raise ValueError('FONT_FACE_MISMATCH')
            face = keep(create_font(at(faces, face_index), 32, None))
            if (string(family_name(face)), string(copy_name(face, style_key))) != (family, style):
                raise ValueError('FONT_FACE_MISMATCH')
            missing = []
            for char in dict.fromkeys(text):
                if char.isspace(): continue
                encoded = char.encode('utf-16-le')
                units = (ctypes.c_uint16 * (len(encoded) // 2)).from_buffer_copy(encoded)
                output = (ctypes.c_uint16 * len(units))()
                if not glyphs(face, units, output, len(units)): missing.append(char)
            return missing
        finally:
            for value in reversed(held): release(value)
    except (OSError, AttributeError, UnicodeError) as exc:
        raise ValueError('FONT_GLYPH_CHECK_UNAVAILABLE') from exc


def font_display(ref):
    family = {"PingFang SC": "苹方 简体", "Hiragino Sans GB": "冬青黑体 简体中文",
              "Source Han Sans SC": "思源黑体 简体",
              "Noto Sans CJK SC": "Noto 思源黑体 简体",
              "Source Han Serif SC": "思源宋体 简体"}.get(ref["family"], ref["family"])
    style = {"Regular": "常规", "Semibold": "中粗", "Medium": "中等", "Bold": "粗体",
             "Light": "细体", "Thin": "纤细", "W3": "W3", "W6": "W6", "Black": "特粗"}.get(ref["style"], ref["style"])
    metadata = {"label": family + " " + style, "glyphSample": GLYPH_SAMPLE,
                "glyphCheck": "UNVERIFIED", "missingGlyphs": [], "chineseRecommended": False}
    if ref.get("available"):
        try:
            _, data = font_bytes(ref["path"])
            if hashlib.sha256(data).hexdigest() != ref["sha256"]: raise ValueError("FONT_SHA_MISMATCH")
            missing = missing_glyphs(data, ref["faceIndex"], ref["family"], ref["style"], GLYPH_SAMPLE)
            metadata.update(glyphCheck="MISSING" if missing else "SUPPORTED", missingGlyphs=missing,
                            chineseRecommended=not missing)
        except (OSError, ValueError):
            pass  # Unverified glyphs never become a Chinese recommendation.
    return metadata


def font_catalog(include_standard=False, selected_paths=()):
    """Only declared defaults, standard font directories, or explicit selections."""
    results, seen = [], set()
    for ref in default_fonts():
        try:
            verified_font(ref["path"], ref["sha256"], ref["faceIndex"], ref["family"], ref["style"], 32)
            result = {**ref, "available": True, "redistributed": False}
            seen.add((ref["sha256"], ref["faceIndex"]))
        except (OSError, ValueError) as exc:
            result = {**ref, "available": False, "error": str(exc), "redistributed": False}
        results.append(result)
    paths = list(map(Path, selected_paths))
    if include_standard:
        for directory in (*STANDARD_DIRS, Path.home() / "Library/Fonts"):
            if directory.is_dir():
                paths.extend(p for p in directory.rglob("*")
                             if p.is_file() and p.suffix.lower() in (".ttf", ".ttc", ".otf", ".otc"))
    for path in sorted(set(paths)):
        try:
            canonical, data = font_bytes(path)
            digest = hashlib.sha256(data).hexdigest()
            faces = struct.unpack(">I", data[8:12])[0] if data[:4] == b"ttcf" and len(data) >= 12 else 1
            if not 1 <= faces <= 256:
                raise ValueError("FONT_FACE_COUNT_INVALID")
            for index in range(faces):
                if (digest, index) in seen:
                    continue
                font = ImageFont.truetype(io.BytesIO(data), size=32, index=index)
                family, style = font.getname()
                results.append({"fontId": digest + ":" + str(index), "path": str(canonical),
                                "sha256": digest, "faceIndex": index, "family": family,
                                "style": style, "available": True, "redistributed": False})
                seen.add((digest, index))
        except (OSError, ValueError) as exc:
            results.append({"path": str(path), "available": False, "error": str(exc), "redistributed": False})
    for result in results:
        if "fontId" in result: result.update(font_display(result))
    return {"schema": "baishang-local-font-catalog.v1", "fonts": results,
            "scope": "local resources only; presence is not redistribution permission"}


def replacement_font(text):
    """Offer one exact local face covering the whole text; never replace silently."""
    for ref in font_catalog(include_standard=True)["fonts"]:
        if not ref.get("available") or "lastresort" in ref.get("family", "").lower():
            continue  # LastResort maps missing characters to placeholders, not actual glyphs.
        try:
            _, data = font_bytes(ref["path"])
            if hashlib.sha256(data).hexdigest() != ref["sha256"]:
                continue
            if missing_glyphs(data, ref["faceIndex"], ref["family"], ref["style"], text):
                continue
            return {key: ref[key] for key in ("fontId", "family", "style")}
        except (OSError, ValueError):
            continue
    return None


def font_coverage(request):
    """Check exact local faces against every requested codepoint; never substitute here."""
    if not isinstance(request, dict) or set(request) != {"fonts", "text"}:
        raise ValueError("FONT_COVERAGE_INVALID")
    fonts, text = request["fonts"], request["text"]
    if not isinstance(fonts, list) or len(fonts) > 256 or not isinstance(text, str) or len(text) > 10000:
        raise ValueError("FONT_COVERAGE_INVALID")
    result = []
    for ref in fonts:
        if not isinstance(ref, dict) or set(ref) != {"fontId", "path", "sha256", "faceIndex", "family", "style"}:
            raise ValueError("FONT_COVERAGE_INVALID")
        state = "UNAVAILABLE"
        diagnostic = None
        observed_sha256 = None
        stage = "FONT_FILE"
        try:
            _, data = font_bytes(ref["path"])
            stage = "FONT_SHA256"
            observed_sha256 = hashlib.sha256(data).hexdigest()
            if observed_sha256 != ref["sha256"]:
                raise ValueError("FONT_SHA_MISMATCH")
            stage = "PILLOW_FACE"
            face = ImageFont.truetype(io.BytesIO(data), size=16, index=ref["faceIndex"])
            stage = "FONT_FACE_NAME"
            if face.getname() != (ref["family"], ref["style"]) or "lastresort" in ref["family"].lower():
                raise ValueError("FONT_FACE_MISMATCH")
            stage = "CORETEXT_GLYPHS"
            state = "MISSING" if missing_glyphs(data, ref["faceIndex"], ref["family"], ref["style"], text) else "SUPPORTED"
        except (OSError, ValueError, TypeError, KeyError) as exc:
            diagnostic = {"stage": stage, "errorType": type(exc).__name__, "message": str(exc)[:512]}
            if observed_sha256 is not None:
                diagnostic["observedSha256"] = observed_sha256
            if exc.__cause__ is not None:
                diagnostic["cause"] = {"errorType": type(exc.__cause__).__name__,
                                       "message": str(exc.__cause__)[:512]}
        row = {"fontId": ref["fontId"], "sha256": ref["sha256"], "faceIndex": ref["faceIndex"], "state": state}
        if diagnostic is not None:
            row["diagnostic"] = diagnostic
        result.append(row)
    return {"schemaVersion": 1, "fonts": result}
