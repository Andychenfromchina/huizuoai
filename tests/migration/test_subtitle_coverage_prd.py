from pathlib import Path
import json
import sys
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'app/input/packages/dsh-local-media-drawing'))
from subtitle_coverage import (speech_regions, coverage_report, complete_dialogue_segments, chronological_display_units,
                               annotate_cues, segment_cue, reconcile_dialogue, wav_samples, text_similarity)

WORKSPACE = ROOT.parents[3]
INCIDENT = WORKSPACE / 'incoming/prd-subtitle-burnin/incident'


class SubtitleCoveragePrdTests(unittest.TestCase):
    def test_incident_report_and_script_recovery(self):
        samples, rate = wav_samples(INCIDENT / 'source-left.wav')
        regions = speech_regions(samples, rate)
        self.assertGreaterEqual(len(regions), 3)
        subtitles = json.loads((INCIDENT / 'editing/final-subtitles.json').read_text())
        source_segments = [{'text': cue['text'], 'start': cue['start'], 'end': cue['end'],
                            'words': [word for word in subtitles['words'] if word['start'] >= cue['start'] and word['end'] <= cue['end']]}
                           for cue in subtitles['cues']]
        initial = coverage_report(subtitles['videoSha256'], len(samples) / rate, regions,
                                  [segment_cue(segment, index) for index, segment in enumerate(source_segments)])
        self.assertEqual(initial['verdict'], 'INSUFFICIENT')
        self.assertLess(initial['coverageRatio'], .70)
        locked_bytes = (INCIDENT / 'locked-dialogue.v2.json').read_bytes()
        import hashlib
        segments, reconciliation = complete_dialogue_segments(json.loads(locked_bytes), source_segments, regions,
                                                               hashlib.sha256(locked_bytes).hexdigest())
        cues = annotate_cues([segment_cue(segment, index) for index, segment in enumerate(segments)], segments)
        report = coverage_report(subtitles['videoSha256'], len(samples) / rate, regions, cues)
        self.assertEqual(len(cues), 3)
        self.assertEqual(sum(cue['provenance'] == 'SCRIPT_INFERRED' for cue in cues), 2)
        self.assertEqual(sum(cue['provenance'] == 'ASR' for cue in cues), 1)
        self.assertGreaterEqual(report['coverageRatio'], .90)
        self.assertEqual(report['verdict'], 'OK')
        self.assertIn('未经听辨核验', report['scriptInferred']['notice'])
        self.assertEqual(reconciliation[-1]['status'], 'MATCHED_ASR')

    def test_inferred_text_keeps_the_correct_display_unit(self):
        originals = [{'sourceIndex': 0, 'sourceSha256': 'a' * 64, 'text': '原句甲'},
                     {'sourceIndex': 1, 'sourceSha256': 'b' * 64, 'text': '原句乙'}]
        segments = [
            {'text': '推定句', 'start': 0.0, 'end': 1.0,
             'words': [{'word': '推定句', 'start': 0.0, 'end': 1.0, 'provenance': 'SCRIPT_INFERRED'}]},
            {'text': '原句甲', 'start': 2.0, 'end': 3.0,
             'words': [{'word': '原句甲', 'start': 2.0, 'end': 3.0, 'probability': .8}]},
            {'text': '原句乙', 'start': 4.0, 'end': 5.0,
             'words': [{'word': '原句乙', 'start': 4.0, 'end': 5.0, 'probability': .8}]},
        ]
        units = chronological_display_units(segments, originals, [0, 1])
        self.assertEqual([unit['text'] for unit in units], ['推定句', '原句甲', '原句乙'])
        self.assertEqual(originals[0], {'sourceIndex': 0, 'sourceSha256': 'a' * 64, 'text': '原句甲'})
        from render_subtitle_png import timeline_cues
        cues, _ = timeline_cues([{'schema_version': 'baishang-local-wav-transcript.v1', 'status': 'TRANSCRIBED_NOT_QC',
                                  'source': {'samples': 80000, 'sha256': 'c' * 64}, 'segments': segments,
                                  'words': [word for segment in segments for word in segment['words']]}],
                                allow_empty=True, display_units=units, source_indices=list(range(len(units))))
        self.assertEqual([cue['display']['text'] for cue in cues], ['推定句', '原句甲', '原句乙'])

    def test_inferred_text_uses_original_smart_segmentation(self):
        from render_subtitle_png import timeline_cues
        request = json.loads((WORKSPACE / 'subtitle-prd-r1/incident-rendered-r10/render-request.json').read_text())
        text = '第一句是市场年增长百分之二百八十七'
        segment = {'text': text, 'start': 6.23, 'end': 10.27,
                   'words': [{'word': text, 'start': 6.23, 'end': 10.27, 'provenance': 'SCRIPT_INFERRED'}]}
        cues, _ = timeline_cues([{'schema_version': 'baishang-local-wav-transcript.v1', 'status': 'TRANSCRIBED_NOT_QC',
                                  'source': {'samples': 164320, 'sha256': 'c' * 64}, 'segments': [segment], 'words': segment['words']}],
                                request['snapshot']['styles']['subtitle'], allow_empty=True, authored=True)
        self.assertGreater(len(cues), 1)
        self.assertEqual(''.join(cue['text'] for cue in cues), text)
        self.assertNotEqual([cue['text'] for cue in cues], [text[:12], text[12:]])
        self.assertTrue(all(len(cue['text']) <= 12 for cue in cues))
        self.assertEqual(cues[0]['start'], 6.23)
        self.assertEqual(cues[-1]['end'], 10.27)
        report = coverage_report('video', 10.27, [], [{**cue, 'provenance': 'SCRIPT_INFERRED', 'evidence': {'lineIndex': 7}} for cue in cues])
        self.assertEqual(report['scriptInferred']['count'], 1)
        self.assertEqual(len(report['scriptInferred']['cueIndices']), len(cues))

    def test_control_video_is_ok_without_fallback(self):
        samples, rate = wav_samples(Path('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/incoming/prd-subtitle-burnin/control/editing/edited-analysis.wav'))
        subtitles = json.loads(Path('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/incoming/prd-subtitle-burnin/control/editing/final-subtitles.json').read_text())
        segments = [{'text': cue['text'], 'start': cue['start'], 'end': cue['end'], 'words': []} for cue in subtitles['cues']]
        report = coverage_report(subtitles['videoSha256'], len(samples) / rate, speech_regions(samples, rate),
                                 [segment_cue(segment, index) for index, segment in enumerate(segments)])
        self.assertEqual(report['verdict'], 'OK')
        self.assertGreaterEqual(report['coverageRatio'], .95)
        self.assertEqual(report['scriptInferred']['count'], 0)

    def test_silence_is_complete_without_cues(self):
        regions = speech_regions([0] * 16000)
        self.assertEqual(regions, [])
        report = coverage_report('silent', 1.0, regions, [])
        self.assertEqual(report['coverageRatio'], 1.0)
        self.assertEqual(report['verdict'], 'OK')

    def test_user_edited_subtitle_source_is_preserved(self):
        segments = [{'text': '用户原文', 'start': 0.0, 'end': 1.0, 'words': []}]
        cues = annotate_cues([segment_cue(segments[0], 0)], segments, 'USER_EDITED')
        self.assertEqual(cues[0]['text'], '用户原文')
        self.assertEqual(cues[0]['provenance'], 'USER_EDITED')

    def test_time_drift_uses_asr_timing(self):
        locked = {'lines': [{'line_id': 'line-1', 'expected_text': '同一句台词', 'start_ms': 0, 'end_ms': 2000}]}
        segments = [{'id': 4, 'text': '同一句台词', 'start': 1.2, 'end': 3.2, 'words': []}]
        rows = reconcile_dialogue(locked, segments, [])
        self.assertEqual(rows[0]['status'], 'MATCHED_BUT_DRIFTED')
        self.assertEqual(rows[0]['asrSegmentIndex'], 0)

    def test_overlapping_cues_are_counted_once(self):
        regions = [{'startSeconds': 0, 'endSeconds': 2, 'kind': 'SPEECH_LIKELY', 'meanRms': .1, 'peakRate': 3, 'zcr': .1}]
        cues = [{'text': '一', 'start': 0, 'end': 2, 'provenance': 'ASR'},
                {'text': '二', 'start': 1, 'end': 3, 'provenance': 'ASR'}]
        report = coverage_report('overlap', 3.0, regions, cues)
        self.assertEqual(report['coverageRatio'], 1.0)
        self.assertEqual(report['unspeechCueDuration'], 1.0)

    def test_text_similarity_handles_suffix_and_single_character_differences(self):
        self.assertEqual(text_similarity('投资人不是不看数据，是不信数据背后没有人', '是不信数据背后没有人'), 1.0)
        self.assertGreaterEqual(text_similarity('估值', '固值'), .5)

    def test_energy_analysis_is_linear_and_fast(self):
        started = time.monotonic()
        regions = speech_regions([0] * 960000)
        elapsed = time.monotonic() - started
        self.assertEqual(regions, [])
        self.assertLess(elapsed, 1.0)


if __name__ == '__main__':
    unittest.main()
