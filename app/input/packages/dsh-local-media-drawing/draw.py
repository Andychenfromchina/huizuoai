import argparse, hashlib, json, os, runpy, sys, time, importlib.util
from pathlib import Path
# Fixed sibling dependency root only. Launch with the declared interpreter -I -B.
ingest_started=time.monotonic()
root=Path(__file__).resolve().parent
sys.path.insert(0, str(root))
from media_resource_paths import MANIFEST_PATH, COVER_SCRIPT_PATH
import writer_control
ingest_started=writer_control.entry_started(ingest_started)
p=argparse.ArgumentParser(allow_abbrev=False)
p.add_argument('kind',choices=['subtitle','subtitle-timeline','covers','fonts','settings','ingest','writer-control','technical-qc'])
a,remaining=p.parse_known_args()
if a.kind not in ('ingest', 'writer-control') and not writer_control.active():
    sys.path.insert(0, str(root / 'vendor'))

def preflight():
    # Same-host support only: exact declared interpreter and sibling CP39 vendor.
    if sys.version_info[:2] != (3, 9) or not sys.flags.isolated or not sys.dont_write_bytecode:
        raise ValueError('MEDIA_PYTHON39_ISOLATED_REQUIRED')
    manifest=json.loads(MANIFEST_PATH.read_text())
    bundled=[item for item in manifest['dependencies'] if item.get('id')=='bundled_python']
    if bundled:
        if len(bundled) != 1 or any(item.get('id')=='existing_python' for item in manifest['dependencies']):
            raise ValueError('MEDIA_PYTHON_BINDING_MISMATCH')
        python_ref=bundled[0]
        if (python_ref.get('included') is not True or python_ref.get('path_base') != 'packages_root'
                or python_ref.get('path') != 'dsh-asr-runtime-darwin-arm64/python/bin/python3.9'):
            raise ValueError('MEDIA_PYTHON_BINDING_MISMATCH')
        packages_root=root.parent.resolve(strict=True)
        declared=(packages_root/python_ref['path']).resolve(strict=True)
        try:
            declared.relative_to(packages_root)
        except ValueError:
            raise ValueError('MEDIA_PYTHON_BINDING_MISMATCH')
        if type(python_ref.get('size')) is not int or declared.stat().st_size != python_ref['size']:
            raise ValueError('MEDIA_PYTHON_BINDING_MISMATCH')
    else:
        # Compatibility only for old manifests where bundled_python is absent.
        python_ref=next(item for item in manifest['dependencies'] if item['id']=='existing_python')
        declared=Path(python_ref['path']).resolve(strict=True)
    executable=Path(sys.executable).resolve(strict=True)
    if not os.path.samefile(executable, declared) or hashlib.sha256(executable.read_bytes()).hexdigest() != python_ref['sha256']:
        raise ValueError('MEDIA_PYTHON_BINDING_MISMATCH')
    try:
        if a.kind == 'ingest' or writer_control.active():
            # Bind only the PIL package; never expose arbitrary vendor modules
            # ahead of the interpreter standard library or sibling workers.
            package=root/'vendor/PIL'
            spec=importlib.util.spec_from_file_location('PIL', str(package/'__init__.py'),
                    submodule_search_locations=[str(package)])
            pillow=importlib.util.module_from_spec(spec)
            sys.modules['PIL']=pillow
            spec.loader.exec_module(pillow)
        import PIL
        from PIL import Image, ImageFont, _imaging, _imagingft
    except (ImportError, OSError) as error:
        raise ValueError('MEDIA_PILLOW_ABI_UNAVAILABLE: ' + str(error)) from error
    pillow_ref=next(item for item in manifest['dependencies'] if item['id']=='pillow')
    vendor=(root/'vendor/PIL').resolve(strict=True)
    if PIL.__version__ != pillow_ref['version'] or Path(PIL.__file__).resolve(strict=True).parent != vendor:
        raise ValueError('MEDIA_PILLOW_BINDING_MISMATCH')

if a.kind == 'writer-control':
    raise SystemExit(writer_control.main(remaining, ingest_started))

if a.kind == 'ingest':
    from render_ingest import main
    raise SystemExit(main(remaining, preflight, ingest_started))

try:
    preflight()
except (OSError, ValueError, KeyError, StopIteration) as error:
    message=str(error)
    raise SystemExit(message if message.startswith('MEDIA_') else 'MEDIA_DEPENDENCY_UNAVAILABLE: ' + message)
if a.kind == 'settings':
    sys.argv=[str(root/'render_settings.py'),*remaining]
    runpy.run_path(sys.argv[0],run_name='__main__')
elif a.kind == 'technical-qc':
    from render_editing import technical_qc_block
    from render_subtitle_png import available_filters, media_run
    request = json.loads(remaining[0])
    from render_settings import checked
    ffmpeg = checked(request['ffmpeg'])
    if ffmpeg != root.parent / 'dsh-media-runtime-darwin-arm64/bin/ffmpeg':
        raise ValueError('MEDIA_RUNTIME_PIN_MISMATCH')
    commands = []
    budget_ms = request['budgetMs']
    budget = {'started': ingest_started, 'deadline': ingest_started + budget_ms / 1000,
              'budgetMs': budget_ms, 'receivedRemainingTimeoutMs': budget_ms}
    def run(argv, stage):
        return media_run(argv, stage, commands, budget)
    run.records = commands
    filters = available_filters(ffmpeg, run)
    source = request['source']
    result = technical_qc_block(ffmpeg, source['path'], run, filters, request['loudness'],
                                request['durationSeconds'], source['sha256'])
    print(json.dumps(result, allow_nan=False))
elif a.kind == 'fonts':
    from font_resources import font_catalog, font_coverage
    fp=argparse.ArgumentParser(allow_abbrev=False)
    fp.add_argument('--standard-directories', action='store_true')
    fp.add_argument('--font-file', action='append', default=[])
    fp.add_argument('--coverage-json')
    fa=fp.parse_args(remaining)
    print(json.dumps(font_coverage(json.loads(fa.coverage_json)) if fa.coverage_json is not None else font_catalog(fa.standard_directories, fa.font_file), ensure_ascii=False))
elif a.kind in ('subtitle','subtitle-timeline'):
    sys.argv=[str(root/'render_subtitle_png.py'),*(['--timeline'] if a.kind=='subtitle-timeline' else []),*remaining]
    runpy.run_path(sys.argv[0],run_name='__main__')
else:
    # load_dependencies validates fixed renderer/font SHAs before rendering;
    # in-process main avoids the old optional preflight subprocess launcher.
    script=COVER_SCRIPT_PATH
    sys.argv=[str(script),*remaining]
    runpy.run_path(str(script),run_name='bound_cover')['main']()
