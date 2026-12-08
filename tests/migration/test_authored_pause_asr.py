import json
from pathlib import Path
import sys
import tempfile
import unittest
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'app/input/packages/dsh-local-media-drawing'))
from auto_editor_planner import plan_auto_editor
import render_editing
from render_settings import sha


class AuthoredPauseAsrTests(unittest.TestCase):
    def test_saved_pace_controls_safe_cuts_and_keeps_requested_range_reachable(self):
        proposed = [[39, 62], [104, 125]]  # Safe cuts of the original five-second authored clip at 25 fps.
        for pace, frames in [('soothing', 119), ('natural', 113), ('tight', 109)]:
            settings = {'pace': pace, 'pause': 'moderate', 'targetDuration': {'mode': 'smart'}}
            cuts, segments = render_editing.plan_cuts(None, [], 25, 125, settings, candidate_cuts=proposed)
            self.assertEqual(segments[-1]['outputEndFrame'], frames)
            self.assertTrue(all(any(a <= start < end <= b for a, b in proposed) for start, end in cuts))
            settings['targetDuration'] = {'mode': 'range', 'minSeconds': 3.3, 'maxSeconds': 3.4}
            cuts, segments = render_editing.plan_cuts(None, [], 25, 125, settings, candidate_cuts=proposed)
            self.assertEqual(segments[-1]['outputEndFrame'], 85)
            self.assertTrue(all(any(a <= start < end <= b for a, b in proposed) for start, end in cuts))

    def test_safe_cuts_keep_recognized_words_and_overlapping_script_cues(self):
        with tempfile.TemporaryDirectory() as folder:
            video = Path(folder) / 'sample.mp4'
            video.write_bytes(b'local fixture')
            source = {'path': str(video), 'sha256': sha(video), 'bytes': video.stat().st_size}
            proposal = {'version': '1', 'timebase': '25', 'source': str(video), 'chunks': [[0, 125, 99999]]}
            spoken = [{'word': '识别内容', 'start': 0.8, 'end': 1.2}, {'word': '对白', 'start': 3, 'end': 3.4}]
            authored = [{'word': '原剧本', 'start': 1, 'end': 2}]
            plan = plan_auto_editor(source, source, spoken, fps='25', frame_count=125, words_source_identity=source,
                                    subtitle_words=authored, run=lambda *_: json.dumps(proposal))
            self.assertEqual([(c['sourceStartFrame'], c['sourceEndFrame']) for c in plan['cuts']],
                             [(0, 17), (53, 72), (88, 125)])
            self.assertEqual(spoken[0]['end'], 1.2)
            self.assertEqual(authored, [{'word': '原剧本', 'start': 1, 'end': 2}])

    def test_pause_recognition_requires_the_same_pcm_and_real_words(self):
        with tempfile.TemporaryDirectory() as folder:
            wav = Path(folder) / 'asr.wav'
            with wave.open(str(wav), 'wb') as output:
                output.setparams((1, 2, 16000, 0, 'NONE', ''))
                output.writeframes(bytes(32000))
            wav_pin = {'path': str(wav), 'sha256': sha(wav)}
            pcm, _, _ = render_editing.read_pcm(wav)
            spoken = {'word': '实词', 'start': 0.1, 'end': 0.8}
            transcript = {'schema_version': 'baishang-local-wav-transcript.v1', 'status': 'TRANSCRIBED_NOT_QC',
                          'source': {**wav_pin, 'samples': len(pcm)}, 'words': [spoken]}
            self.assertEqual(render_editing.bound_transcript_words([transcript], wav_pin, pcm, for_pause=True), [spoken])
            for change in ({'asr_run': False}, {'synthetic': True}, {'words': []},
                           {'source': {**transcript['source'], 'sha256': 'a' * 64}}):
                with self.subTest(change=change), self.assertRaises(ValueError):
                    render_editing.bound_transcript_words([{**transcript, **change}], wav_pin, pcm, for_pause=True)
            changed = list(pcm)
            changed[-1] = 1
            with self.assertRaisesRegex(ValueError, 'EDIT_SOURCE_AUDIO_MISMATCH'):
                render_editing.bound_transcript_words([transcript], wav_pin, changed, for_pause=True)


if __name__ == '__main__':
    unittest.main()
