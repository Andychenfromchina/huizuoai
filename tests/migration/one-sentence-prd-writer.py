"""Real Planner -> media_run -> active writer -> supplied Auto-Editor boundary."""
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import unittest
import wave

REPO = Path(__file__).resolve().parents[2]
MEDIA = REPO / 'app/input/packages/dsh-local-media-drawing'
sys.path.insert(0, str(MEDIA))
import auto_editor_planner as planner
import render_subtitle_png as renderer
import writer_control as writer


class WriterHandoff(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix='one-sentence-prd-writer-')
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name).resolve()
        self.root.chmod(0o700)
        for name in ('tmp', '.writer-control'):
            (self.root / name).mkdir(mode=0o700)
        lock = self.root / '.writer-control/writer.lock'
        lock.touch(mode=0o600)
        self.source = self.root / '原声 fixture.wav'
        with wave.open(str(self.source), 'wb') as out:
            out.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
            out.writeframes(b''.join(struct.pack('<h', int(12000 * math.sin(i * 2 * math.pi * 440 / 48000))
                if i < 28800 or i >= 115200 else 0) for i in range(144000)))
        self.original = self.source.read_bytes()
        self.old_result = self.root / 'already-completed-result.txt'
        self.old_result.write_text('earlier operation result remains', encoding='utf8')
        self.binary = planner.resolve_auto_editor()
        manifest = json.loads((Path(self.binary['path']).parents[1] / 'runtime-manifest.json').read_text())
        self.assertEqual({k: self.binary[k] for k in ('bytes', 'sha256')},
                         {k: manifest['binary'][k] for k in ('bytes', 'sha256')})
        self.commands = []

    def run_plan(self, ref=None):
        start = time.monotonic()
        budget = {'started': start, 'deadline': start + 15,
                  'budgetMs': 15000, 'receivedRemainingTimeoutMs': 15000}
        source = {'path': str(self.source), 'sha256': hashlib.sha256(self.original).hexdigest()}
        # The real opened()/ready() establish and retain the writer's lock FDs.
        # ffmpeg/ffprobe are not used in this small audio-only candidate-plan call.
        binding = {'runRoot': str(self.root), 'uid': os.getuid(),
                   'runtime': {'ffmpeg': {'path': '/unused/ffmpeg'}, 'ffprobe': {'path': '/unused/ffprobe'}},
                   'root': writer.describe(self.root.stat()),
                   'control': writer.describe((self.root / '.writer-control').stat()),
                   'tmp': writer.describe((self.root / 'tmp').stat()),
                   'lock': {**writer.describe((self.root / '.writer-control/writer.lock').stat()), 'nlink': 1}}
        with writer.opened(binding, budget) as ctx:
            read_fd, write_fd = os.pipe()
            try:
                writer.ready(ctx, write_fd)
                ready = json.loads(os.read(read_fd, 4096))
                self.assertEqual(ready['status'], 'WRITER_READY')
            finally:
                os.close(read_fd)
            writer.ACTIVE = ctx
            if not writer.AUDIT_INSTALLED:
                sys.addaudithook(writer.audit)
                writer.AUDIT_INSTALLED = True
            try:
                return planner.plan_auto_editor(source, ref or self.binary,
                    [{'word': '开场', 'start': 0.1, 'end': 0.5}, {'word': '结尾', 'start': 2.5, 'end': 2.9}],
                    fps='30', frame_count=90,
                    words_source_identity={**source, 'bytes': len(self.original)},
                    run=lambda argv, stage: renderer.media_run(argv, stage, self.commands, budget))
            finally:
                writer.ACTIVE = None
                self.assertEqual(self.source.read_bytes(), self.original)
                self.assertEqual(self.old_result.read_text(), 'earlier operation result remains')

    def test_registered_runtime_produces_native_timeline_under_active_writer(self):
        try:
            result = self.run_plan()
        except Exception:
            print(json.dumps({'boundary': 'active-writer', 'commands': self.commands,
                              'priorResultPreserved': self.old_result.exists()}, ensure_ascii=False))
            raise
        self.assertEqual(len(self.commands), 1)
        command = self.commands[0]
        self.assertEqual(command['argv'][0], self.binary['path'])
        self.assertEqual(command['exitCode'], 0)
        self.assertEqual(command['process']['writerState'], 'REAPED')
        self.assertGreater(command['process']['pid'], 0)
        timeline = json.loads(command['stdout'])
        self.assertEqual(timeline['source'], str(self.source))
        self.assertEqual(result['summary']['sourceFrames'], 90)
        self.assertGreater(result['summary']['removedFrames'], 0)
        self.assertLess(result['summary']['outputFrames'], 90)
        self.assertFalse((self.root / '.writer-control/unknown.json').exists())
        print(json.dumps({'nativeChild': command['process'], 'nativeStdoutBytes': command['stdoutBytes'],
                          'nativeStdoutSha256': command['stdoutSha256'], 'summary': result['summary'],
                          'binaryBytes': self.binary['bytes'], 'binarySha256': self.binary['sha256']}, ensure_ascii=False))

    def test_missing_runtime_is_rejected_before_this_child_not_before_the_whole_task(self):
        with self.assertRaisesRegex(ValueError, '^RESOURCE_CHANGED$'):
            self.run_plan({**self.binary, 'path': str(self.root / 'missing-auto-editor')})
        self.assertEqual(self.commands, [])
        self.assertEqual(self.old_result.read_text(), 'earlier operation result remains')

    def test_corrupt_binding_is_rejected_without_launch_or_erasing_prior_result(self):
        with self.assertRaisesRegex(ValueError, 'RESOURCE_CHANGED'):
            self.run_plan({**self.binary, 'sha256': '0' * 64})
        self.assertEqual(self.commands, [])
        self.assertEqual(self.old_result.read_text(), 'earlier operation result remains')


if __name__ == '__main__':
    unittest.main()
