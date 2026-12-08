from pathlib import Path
import json
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'app/input/packages/dsh-local-media-drawing'))
import render_subtitle_png as subtitle

path = Path(sys.argv[1]).resolve(strict=True)
request = json.loads(path.read_text())
display = request['subtitleDisplay']
source, snapshot = request['source'], request['snapshot']
assert display['basis'] == 'AUTHORED_CUES' and request.get('subtitleRevision') is None
binding = ['huizuo-subtitle-display-binding.v1', request['mode'], snapshot['ownerKey'], snapshot['sessionId'],
           snapshot['taskId'], snapshot['operationId'], [source['path'], source['sha256'], source['kind']],
           display['basis'], None, None, [unit['sourceSha256'] for unit in display['units']]]
display['bindingSha256'] = subtitle._display_hash(binding)
path.write_text(json.dumps(request, ensure_ascii=False, indent=2) + '\n')
words = [{'word': cue['text'], 'start': cue['start'], 'end': cue['end'], **({'layers': cue['layers']} if 'layers' in cue else {})}
        for cue in request['content']['subtitleCues']]
units = subtitle.validate_subtitle_display(request, words)
print(json.dumps({'status': 'PASS', 'units': len(units), 'bindingSha256': display['bindingSha256']}, ensure_ascii=False))
