"""Physical packaged cover-skill resources; renderer dependencies stay siblings."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MEDIA_ROOT = (ROOT.parent.parent / 'preset/skills/video-ip-cover-packaging').resolve(strict=True)


def media_resource(relative):
    """Reject aliases, absolute paths and traversal before using a resource."""
    if (not isinstance(relative, str) or not relative or Path(relative).is_absolute()
            or '\\' in relative or '\0' in relative
            or any(part in ('', '.', '..') for part in relative.split('/'))):
        raise ValueError('MEDIA_RESOURCE_PATH_INVALID')
    candidate = MEDIA_ROOT.joinpath(*relative.split('/'))
    resolved = candidate.resolve(strict=True)
    if (not resolved.is_relative_to(MEDIA_ROOT) or candidate.absolute() != resolved
            or not resolved.is_file() and not resolved.is_dir()):
        raise ValueError('MEDIA_RESOURCE_PATH_INVALID')
    return resolved


MANIFEST_PATH = media_resource('references/portable-dependencies.json')
COVER_SCRIPT_PATH = media_resource('scripts/render_default_covers.py')
