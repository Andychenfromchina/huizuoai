"""Verified local font faces. No download, substitution or font copying."""
import ctypes
import hashlib
import io
import json
import re
from pathlib import Path
from PIL import ImageFont
from media_resource_paths import MEDIA_ROOT, MANIFEST_PATH, media_resource

ROOT = Path(__file__).resolve().parent
MAX_FONT_BYTES = 128 * 1024 * 1024
FONT_ROLES = (("classic-subtitle", "video_subtitle_font"),
              ("noto-sans-cjk-sc-bold", "video_subtitle_font"),
              ("classic-cover-title", "title_font"), ("classic-cover-subtitle", "subtitle_font"))


def _package_path(name):
    if not isinstance(name, str) or not name or Path(name).is_absolute() or '~' in name:
        raise ValueError('FONT_UNAVAILABLE: PACKAGE_RELATIVE_PATH_REQUIRED')
    try:
        path = media_resource(name)
    except (OSError, ValueError) as exc:
        raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED') from exc
    if not path.is_relative_to(MEDIA_ROOT / 'assets/fonts'):
        raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED')
    return path


def declared_fonts():
    """Manifest declares the only redistributable fonts; no host discovery."""
    try:
        manifest = json.loads(MANIFEST_PATH.read_text())
        if not isinstance(manifest, dict) or not isinstance(manifest.get('dependencies'), list) or any(not isinstance(x, dict) for x in manifest['dependencies']):
            raise ValueError('FONT_UNAVAILABLE: BUNDLED_DECLARATION_INVALID')
        result = {}
        for alias, role in FONT_ROLES:
            matches = [s for s in manifest['dependencies'] if s.get('id') == role]
            if len(matches) != 1:
                raise ValueError('FONT_UNAVAILABLE: BUNDLED_DECLARATION_MISSING_OR_DUPLICATE')
            spec = matches[0]
            if (spec.get('included') is not True or spec.get('license') != 'OFL-1.1' or
                    type(spec.get('index')) is not int or spec['index'] != 0 or
                    not isinstance(spec.get('family_style'), list) or len(spec['family_style']) != 2 or
                    any(not isinstance(n, str) or not n.strip() for n in spec['family_style']) or
                    any(not isinstance(spec.get(k), str) or not re.fullmatch('[a-f0-9]{64}', spec[k])
                        for k in ('sha256', 'license_sha256'))):
                raise ValueError('FONT_UNAVAILABLE: BUNDLED_DECLARATION_INVALID')
            result[alias] = {'fontId': alias, 'path': str(_package_path(spec['installed_path'])),
                'sha256': spec['sha256'], 'faceIndex': spec['index'],
                'family': spec['family_style'][0], 'style': spec['family_style'][1],
                'licensePath': str(_package_path(spec['license_path'])), 'licenseSha256': spec['license_sha256']}
        return result
    except (OSError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ValueError('FONT_UNAVAILABLE: BUNDLED_DECLARATION_INVALID') from exc


def _declared_path(path):
    p = Path(path)
    if not p.is_absolute():
        raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED')
    # Lexical membership first: do not stat or resolve a caller's system path.
    matches = [r for r in declared_fonts().values() if str(p) == r['path']]
    if not matches:
        raise ValueError('FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED')
    first = matches[0]
    if any({k:v for k,v in r.items() if k!='fontId'} !=
           {k:v for k,v in first.items() if k!='fontId'} for r in matches):
        raise ValueError('FONT_UNAVAILABLE: CONFLICTING_BUNDLED_DECLARATIONS')
    return first


def font_bytes(path):
    ref = _declared_path(path)
    try:
        license_data = Path(ref['licensePath']).read_bytes()
        if hashlib.sha256(license_data).hexdigest() != ref['licenseSha256']:
            raise ValueError('FONT_UNAVAILABLE: LICENSE_SHA_MISMATCH')
        p = Path(ref['path'])
        if not p.is_file():
            raise ValueError('FONT_UNAVAILABLE: FONT_FILE_MISSING')
        if p.stat().st_size > MAX_FONT_BYTES:
            raise ValueError('FONT_RESOURCE_TOO_LARGE')
        data = p.read_bytes()
    except OSError as exc:
        raise ValueError('FONT_UNAVAILABLE: FONT_OR_LICENSE_UNREADABLE') from exc
    if hashlib.sha256(data).hexdigest() != ref['sha256']:
        raise ValueError('FONT_SHA_MISMATCH: ' + str(p))
    return p, data


def verified_font(path, sha256, face_index, family, style, size, text=None):
    """Verify package path, exact bytes/face and OFL before any glyph drawing."""
    if type(face_index) is not int or not 0 <= face_index < 256:
        raise ValueError('FONT_FACE_INVALID')
    if type(size) is not int or not 1 <= size <= 4096:
        raise ValueError('FONT_SIZE_INVALID')
    ref = _declared_path(path)
    p, data = font_bytes(path)
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError('FONT_SHA_MISMATCH: ' + str(p))
    if (face_index, family, style) != (ref['faceIndex'], ref['family'], ref['style']):
        raise ValueError('FONT_FACE_MISMATCH: ' + str(p))
    try:
        font = ImageFont.truetype(io.BytesIO(data), size=size, index=face_index)
    except (OSError, ValueError) as exc:
        raise ValueError('FONT_UNAVAILABLE: BUNDLED_FACE_LOAD_FAILED') from exc
    if font.getname() != (family, style):
        raise ValueError('FONT_FACE_MISMATCH: ' + str(p))
    if text is not None:
        missing = missing_glyphs(data, face_index, family, style, text)
        if missing:
            raise ValueError('FONT_MISSING_GLYPHS: ' + json.dumps({'missingCodepoints': ['U+%04X' % ord(char) for char in missing], 'fontChoice': replacement_font(text)}, ensure_ascii=False))
    return font


def default_fonts():
    return [{k:v for k,v in ref.items() if k not in ('licensePath','licenseSha256')}
            for ref in declared_fonts().values()]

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
    family = {"Source Han Sans SC": "思源黑体 简体",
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
    """Only declared bundled faces. Legacy scan flags never read system fonts."""
    results = []
    refs = default_fonts()
    for ref in refs:
        try:
            verified_font(ref['path'], ref['sha256'], ref['faceIndex'], ref['family'], ref['style'], 32)
            result = {**ref, 'available': True, 'redistributed': True}
        except (OSError, ValueError) as exc:
            result = {**ref, 'available': False, 'error': str(exc), 'redistributed': True}
        result.update(font_display(result))
        results.append(result)
    for path in sorted(set(map(str, selected_paths))):
        if path not in {ref['path'] for ref in refs}:
            results.append({'path': path, 'available': False, 'error': 'FONT_UNAVAILABLE: PACKAGE_FONT_PATH_REQUIRED', 'redistributed': False})
    return {'schema': 'baishang-local-font-catalog.v1', 'fonts': results,
            'scope': 'exact bundled open-licensed resources only; no system scan or fallback'}


def replacement_font(text):
    """Offer one exact local face covering the whole text; never replace silently."""
    for ref in font_catalog()["fonts"]:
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
            if type(ref["faceIndex"]) is not int or ref["faceIndex"] != 0:
                raise ValueError("FONT_FACE_MISMATCH")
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
