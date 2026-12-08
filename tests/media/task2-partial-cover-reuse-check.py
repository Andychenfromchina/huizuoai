from pathlib import Path
import copy
import hashlib
import json
import sys

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = Path('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence')
sys.path.insert(0, str(ROOT / 'app/input/packages/dsh-local-media-drawing'))
import render_settings

ORIGINAL = EVIDENCE / 'original-media12/run-YEbDpa'
request = json.loads((ORIGINAL / 'host-request.json').read_text())
expected_cues = json.loads((ORIGINAL / 'host-request.json').read_text())['content']['subtitleCues']
times = [(6.46, 10.70), (11.44, 12.48), (12.48, 16.12), (17.42, 18.66),
         (20.98, 23.54), (23.54, 25.78), (28.06, 29.82)]
for cue, (start, end) in zip(expected_cues, times):
    cue['start'], cue['end'] = start, end
request['content']['subtitleCues'] = expected_cues
request['editing']['selection'] = {'mode': 'keep', 'ranges': [{'startSeconds': 0, 'endSeconds': 722 / 24}]}
request['editing']['pause'] = 'preserve'
request.pop('pauseAsr', None)
request.pop('lockedDialogue', None)
request['snapshot']['targets'] = [
    {'kind': 'editing'}, {'kind': 'subtitle', 'ratio': '9:16'},
    *[{'kind': 'cover', 'platform': platform, 'orientation': orientation}
      for platform in ('douyin', 'wechat_channels', 'kuaishou')
      for orientation in ('vertical', 'horizontal')],
]
cover = ORIGINAL / 'cover-douyin-vertical/cover.png'
request['reusedCovers'] = [{
    'path': str(cover), 'sha256': hashlib.sha256(cover.read_bytes()).hexdigest(),
    'platform': 'douyin', 'orientation': 'vertical', 'snapshotSha256': request['snapshot']['sha256'],
}]
checks = []
def check(name, passed, detail=None):
    checks.append({'name': name, 'status': 'PASS' if passed else 'FAIL', 'detail': detail})

check('seven original cues with requested times', [[c['start'], c['end']] for c in request['content']['subtitleCues']] == [list(x) for x in times])
check('public full-frame keep covers exactly 722 frames', request['editing']['selection']['ranges'] == [{'startSeconds': 0, 'endSeconds': 722 / 24}])
check('one reused and five new cover targets', len(request['reusedCovers']) == 1 and sum(t['kind'] == 'cover' for t in request['snapshot']['targets']) == 6)
try:
    render_settings.validate_request(request)
except Exception as error:
    check('real renderer accepts joint editing with partial cover reuse', False, repr(error))
else:
    check('real renderer accepts joint editing with partial cover reuse', True)

report = {
    'scope': 'Controlled original V2 request validation. No media generation, production storage or publication.',
    'expected': 'PRD requires preserving the original Douyin vertical cover and drawing only five new covers.',
    'passed': sum(c['status'] == 'PASS' for c in checks),
    'failed': sum(c['status'] == 'FAIL' for c in checks),
    'checks': checks,
}
(EVIDENCE / 't20-partial-cover-reuse-r1.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
print(json.dumps(report, ensure_ascii=False))
raise SystemExit(0 if report['failed'] == 0 else 1)
