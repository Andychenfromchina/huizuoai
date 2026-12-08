from pathlib import Path
from PIL import Image
import hashlib
import json
import subprocess

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = Path('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence')
OUTPUT = EVIDENCE / 't20-controlled-m1'
ORIGINAL = EVIDENCE / 'original-media12/run-YEbDpa'
BINARIES = ROOT / 'app/input/packages/dsh-media-runtime-darwin-arm64/bin'
request = json.loads((EVIDENCE / 't20-controlled-m1-input.json').read_text())
checks = []
def check(name, passed, detail=None):
    checks.append({'name': name, 'status': 'PASS' if passed else 'FAIL', 'detail': detail})
def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()

check('original V2 snapshot bytes unchanged', sha(EVIDENCE / 'original-media12/v2-edit-snapshot.json') == '3a1865694b69d5a132e08212389e48e8d89b7cb8d6e08aeff19c6a6c054d57e4')
check('original V2 manifest unchanged', sha(ORIGINAL / 'manifest.json') == '559514976a9bccb8c1c65c211944bad5696921341dd82b336ad24303a1280b63')
check('revision redoOfVersion is V2', request['snapshot']['version'] == 3)
check('public keep covers exactly 722 frames', request['editing']['selection'] == {'mode': 'keep', 'ranges': [{'startSeconds': 0, 'endSeconds': 722 / 24}]})
check('exactly one reused cover and six targets', len(request['reusedCovers']) == 1 and sum(t['kind'] == 'cover' for t in request['snapshot']['targets']) == 6)

video = OUTPUT / 'editing/edited-final.mp4'
check('final video exists', video.is_file(), str(video))
if video.is_file():
    probe = json.loads(subprocess.check_output([str(BINARIES / 'ffprobe'), '-v', 'error', '-show_entries',
        'stream=index,codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration,sample_rate,channels:format=duration',
        '-of', 'json', str(video)]))
    pictures = [s for s in probe['streams'] if s['codec_type'] == 'video']
    audio = [s for s in probe['streams'] if s['codec_type'] == 'audio']
    check('one video stream at 24 fps and 722 frames', len(pictures) == 1 and pictures[0].get('avg_frame_rate') == '24/1'
          and int(pictures[0].get('nb_frames', 0)) == 722, pictures)
    check('real audio stream retained', len(audio) == 1, audio)
    check('container duration matches 722 frames', abs(float(probe['format']['duration']) - 722 / 24) < 1 / 24,
          probe['format']['duration'])
    decoded = subprocess.run([str(BINARIES / 'ffmpeg'), '-v', 'error', '-i', str(video), '-f', 'null', '-'],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    check('full audio/video decode succeeds', decoded.returncode == 0, decoded.stderr.decode(errors='replace'))

subtitles_path = OUTPUT / 'editing/final-subtitles.json'
check('final subtitles exist', subtitles_path.is_file(), str(subtitles_path))
if subtitles_path.is_file():
    subtitles = json.loads(subtitles_path.read_text())
    words = subtitles.get('words', [])
    expected = request['content']['subtitleCues']
    check('exactly seven authored words', len(words) == 7, len(words))
    for index, (expected_cue, actual) in enumerate(zip(expected, words), 1):
        check(f'cue {index} original text preserved', actual.get('word') == expected_cue['text'],
              {'expected': expected_cue['text'], 'actual': actual.get('word')})
        for field in ('start', 'end'):
            check(f'cue {index} {field} matches requested time within one frame',
                  abs(actual[field] - expected_cue[field]) <= 1 / 24 + 1e-6,
                  {'expected': expected_cue[field], 'actual': actual[field]})

for platform in ('douyin', 'wechat_channels', 'kuaishou'):
    path = OUTPUT / f'publish-copy-{platform}.json'
    check(f'{platform} original copy retained', path.is_file() and json.loads(path.read_text()) == request['content']['platformCopy'][platform])
    for orientation, dimensions in (('vertical', (1080, 1440)), ('horizontal', (1440, 1080))):
        path = ORIGINAL / 'cover-douyin-vertical/cover.png' if platform == 'douyin' and orientation == 'vertical' else OUTPUT / f'cover-{platform}-{orientation}/cover.png'
        try:
            with Image.open(path) as image:
                actual = image.size
                image.verify()
            check(f'{platform}/{orientation} real cover and dimensions', actual == dimensions, actual)
        except Exception as error:
            check(f'{platform}/{orientation} real cover and dimensions', False, repr(error))

original_cover = ORIGINAL / 'cover-douyin-vertical/cover.png'
reused = request['reusedCovers'][0]
check('original Douyin vertical cover digest unchanged', sha(original_cover) == reused['sha256'] == 'daefca80986fe1f2a6e2f13c8a3bcd763bf5307f35c6d6017bf4f265d30968d2')
render_result_path = OUTPUT / 'render-result.json'
if render_result_path.is_file():
    rendered = json.loads(render_result_path.read_text())
    rendered_covers = [a for a in rendered['artifacts'] if a.get('kind') == 'cover']
    check('renderer drew exactly five covers', len(rendered_covers) == 5, [a.get('path') for a in rendered_covers])
    check('renderer did not redraw reused Douyin vertical cover',
          all(not (a.get('platform') == 'douyin' and a.get('orientation') == 'vertical') for a in rendered_covers))
else:
    check('renderer drew exactly five covers', False, 'render-result.json MISSING')
    check('renderer did not redraw reused Douyin vertical cover', False, 'render-result.json MISSING')

for prefix in ('before', 'after'):
    check(f'{prefix} image preview exists', (OUTPUT / 'editing' / f'{prefix}.png').is_file())
    check(f'{prefix} video preview exists', (OUTPUT / 'editing' / f'{prefix}.mp4').is_file())

manifest_path = OUTPUT / 'manifest.json'
check('manifest exists', manifest_path.is_file(), str(manifest_path))
if manifest_path.is_file():
    manifest = json.loads(manifest_path.read_text())
    check('manifest is V3 based on V2', manifest.get('version') == 3 and manifest.get('redo_of_version') == 2)
    artifacts = manifest.get('artifacts', [])
    mismatches = []
    for artifact in artifacts:
        path = OUTPUT / artifact['path']
        if not path.is_file() or sha(path) != artifact['sha256'] or ('bytes' in artifact and path.stat().st_size != artifact['bytes']):
            mismatches.append(artifact['path'])
    check('all rendered manifest artifact bytes and digests match', not mismatches, mismatches)
    platforms = manifest.get('platforms', {})
    check('manifest contains six covers across three platforms',
          all(len(platforms.get(platform, {}).get('covers', {})) == 2 for platform in ('douyin', 'wechat_channels', 'kuaishou')))
    portrait = platforms.get('douyin', {}).get('covers', {}).get('portrait_3_4', {})
    reused_path = (OUTPUT / portrait.get('path', '')).resolve()
    check('manifest reused cover points to original V2 artifact',
          reused_path == original_cover.resolve() and portrait.get('sha256') == reused['sha256']
          and portrait.get('snapshot_sha256') == reused['snapshotSha256'], portrait)

report = {'scope': 'Controlled local task 2 revision. No production UI, production Store or platform verification.',
          'output': str(OUTPUT), 'passed': sum(c['status'] == 'PASS' for c in checks),
          'failed': sum(c['status'] == 'FAIL' for c in checks), 'checks': checks}
(EVIDENCE / 't20-controlled-m1-validation.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'checks'}, ensure_ascii=False))
raise SystemExit(0 if report['failed'] == 0 else 1)
