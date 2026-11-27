from fractions import Fraction
from pathlib import Path
import subprocess
import tempfile
import sys
import unittest

MEDIA = Path(__file__).resolve().parents[2] / 'app/input/packages/dsh-local-media-drawing'
sys.path.insert(0, str(MEDIA))


class SubtitleSentenceEditTests(unittest.TestCase):
    def test_burn_switches_on_the_raster_frame_including_transparent_gaps(self):
        from PIL import Image
        from render_editing import OUTPUT_FRAME_PTS
        ffmpeg = MEDIA.parent / 'dsh-media-runtime-darwin-arm64/bin/ffmpeg'
        # From 202611260002 V7: the cue at 9.5127667 s belongs on frame 286.
        # Feed distinguishable pixels through concat and overlay, then decode every frame.
        for rate in (Fraction(30000, 1001), Fraction(24), Fraction(25), Fraction(37500, 1001), Fraction(128)):
            with self.subTest(rate=rate), tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                spans = [(0, 15), (80, 191), (150, 80), (230, 41), (0, 12), (150, 11), (0, 6)]
                sequence = ['ffconcat version 1.0']
                for value in {value for value, _ in spans}:
                    Image.new('RGBA', (16, 16), (value, value, value, 255 if value else 0)).save(folder / f'{value}.png')
                Image.new('RGB', (16, 16)).save(folder / 'main.png')
                for value, frames in spans:
                    sequence.extend([f"file '{value}.png'", f'option framerate {rate}', f'duration {float(frames / rate):.12f}'])
                sequence.extend(["file '0.png'", f'option framerate {rate}'])
                (folder / 'cues.ffconcat').write_text('\n'.join(sequence) + '\n')
                graph = (f'[0:v]concat=n=1:v=1:a=0,setpts={OUTPUT_FRAME_PTS.format(rate=rate)}[v];'
                         "[v][1:v]overlay=eof_action=pass:repeatlast=0:enable='gt(n,0)'[out]")
                expected = [value for value, count in spans for _ in range(count)]
                raw = subprocess.check_output([str(ffmpeg), '-loglevel', 'error', '-filter_complex_threads', '1',
                    '-loop', '1', '-framerate', str(rate), '-i', 'main.png', '-f', 'concat', '-safe', '0', '-i', 'cues.ffconcat',
                    '-filter_complex', graph, '-map', '[out]', '-frames:v', str(len(expected)), '-fps_mode', 'passthrough',
                    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], cwd=folder)
                actual = raw[::16 * 16 * 3]
                self.assertEqual(len(actual), len(expected))
                self.assertEqual([i for i, (a, b) in enumerate(zip(actual, expected)) if abs(a - b) > 3], [])

    def test_sentence_edits_reflow_at_real_word_boundaries_without_changing_raw_words(self):
        from render_subtitle_png import timeline_cues
        pieces = [
            [('前句?', 5.193, 6.853)],
            [('剪', 6.853, 7.073), ('辑、视', 7.073, 8.413), ('频、发', 8.413, 8.673), ('布', 8.673, 8.833)],
            [('视', 8.833, 9.113), ('频、', 9.113, 9.513), ('运', 9.513, 9.573), ('营', 9.573, 9.633)],
            [('视频号', 9.633, 10.233), ('跟', 10.233, 10.393), ('抖音号', 10.393, 10.893)],
            [('后句', 10.893, 12.233)]]
        segments = [{'words': [{'word': text, 'start': start, 'end': end} for text, start, end in row]} for row in pieces]
        words = [word for row in segments for word in row['words']]
        document = {'schema_version': 'baishang-local-wav-transcript.v1', 'status': 'TRANSCRIBED_NOT_QC',
                    'source': {'samples': 200000, 'sha256': 'b' * 64}, 'words': words, 'segments': segments}
        units = [{'text': '前句' if word['word'] == '前句?' else word['word']} for word in words]
        # Retained words may span a source cut. Editor indices refer to the delivered clock.
        indices = list(range(8)) + list(range(12, 17))
        display = {'display_units': units[:8] + [{'text': '未选用'}] * 4 + units[8:], 'source_indices': indices}
        style = {'maxCharsPerLine': 12, 'maxLines': 1}
        baseline, _ = timeline_cues([document], style, **display)
        first = {'wordIndex': 1, 'endWordIndex': 6, 'text': '剪辑视频、发布视频'}
        second = {'wordIndex': 7, 'endWordIndex': 11, 'text': '运营视频号跟抖音号'}
        edits = [first, second]
        cues, _ = timeline_cues([document], style, cue_edits=edits, **display)
        self.assertEqual([cue['display']['text'] for cue in cues], ['前句', first['text'], second['text'], '后句'])
        self.assertEqual(cues[0], baseline[0])
        self.assertEqual(cues[-1], baseline[-1])
        self.assertEqual([(cue['start'], cue['end']) for cue in cues[1:3]], [(6.853, 9.513), (9.513, 10.893)])
        self.assertEqual(cues[1]['text'], '剪辑、视频、发布视频、')
        self.assertEqual(cues[2]['display']['sourceIndices'], [7, 12, 13, 14, 15])
        deleted, _ = timeline_cues([document], style, cue_edits=[{**second, 'wordIndex': 9, 'text': ''}], **display)
        self.assertEqual(deleted[3]['display']['text'], '')
        self.assertEqual(deleted[3]['text'], baseline[3]['text'])
        self.assertEqual(deleted[3]['start'], baseline[3]['start'])
        self.assertEqual(deleted[3]['end'], baseline[3]['end'])
        self.assertEqual(deleted[:3], baseline[:3])
        for invalid in ([first], [second, first], [first, {**second, 'wordIndex': 6}],
                        [{**first, 'endWordIndex': 50}], [{**first, 'endWordIndex': 4, 'text': '字' * 13}]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                timeline_cues([document], style, cue_edits=invalid, **display)

if __name__ == '__main__':
    unittest.main()
