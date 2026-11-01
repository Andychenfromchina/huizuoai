import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const media=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url));
test('registered Auto-Editor reaches the active writer; pre-spawn refusal stays NOT_SPAWNED',()=>{
 const r=spawnSync('python3',['-B','-c',`
import sys, json, time
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,sys.argv[1])
import writer_control as writer
import render_subtitle_png as renderer
from auto_editor_planner import resolve_auto_editor
ref=resolve_auto_editor()
manifest=json.loads((Path(sys.argv[1]).parent/'dsh-auto-editor-runtime-darwin-arm64/runtime-manifest.json').read_text())
assert ref['sha256']==manifest['binary']['sha256'] and ref['bytes']==manifest['binary']['bytes']
ctx={'phase':'READY','lock':42,'binding':{'runtime':{'ffmpeg':{'path':'/unused/ffmpeg'},'ffprobe':{'path':'/unused/ffprobe'}}},'budget':{'deadline':time.monotonic()+10}}
writer.ACTIVE=ctx
try:
 with patch.object(writer,'recheck'), patch.object(writer,'state') as state, patch.object(writer,'poison') as poison:
  assert writer.writer_fds([ref['path']])==(42,)
  state.assert_called_once_with(ctx,'SPAWNING')
  assert ctx['spawnPermit']==ref['path']
  poison.assert_not_called()
 ctx.pop('spawnPermit')
 ctx['phase']='READY'
 with patch.object(writer,'recheck'), patch.object(writer,'poison') as poison, patch.object(renderer.subprocess,'Popen') as spawn:
  try: renderer.owned_media_process(['/unregistered/tool'], None, 'test-pre-spawn', {})
  except ValueError as error:
   assert str(error)=='EDIT_WRITER_EXECUTABLE_UNREGISTERED',str(error)
   assert error.mediaProcess['writerState']=='NOT_SPAWNED',error.mediaProcess
   assert error.mediaProcess['pid'] is None
  else: raise AssertionError('unregistered executable accepted')
  spawn.assert_not_called()
  poison.assert_not_called()
finally: writer.ACTIVE=None
`,media],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
 assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
});
test('Auto-Editor planner validates binding, words, native result, change and cancellation',()=>{
 const r=spawnSync('python3',['-B','-c',"import sys\nsys.dont_write_bytecode=True\nsys.path.insert(0,sys.argv.pop(1))\nimport hashlib\nimport json\nfrom pathlib import Path\nimport tempfile\nimport unittest\nfrom auto_editor_planner import plan_auto_editor\n\n\nclass PlannerTests(unittest.TestCase):\n    def setUp(self):\n        self.folder = tempfile.TemporaryDirectory(prefix='huizuo-planner-fixture-')\n        self.addCleanup(self.folder.cleanup)\n        self.source_path = Path(self.folder.name) / '\u4e2d\u6587 \u539f\u7247.mp4'\n        self.binary_path = Path(self.folder.name) / 'auto-editor'\n        self.source_path.write_bytes(b'unit source boundary')\n        self.binary_path.write_bytes(b'unit executable boundary')\n        self.source = self.pin(self.source_path)\n        self.binary = self.pin(self.binary_path)\n        self.binding = {**self.source, 'bytes': self.source_path.stat().st_size}\n        self.words = [{'word': '\u4f60\u597d', 'start': 1.0, 'end': 1.4}]\n        self.timeline = {'version': '1', 'source': str(self.source_path), 'timebase': '30',\n                         'chunks': [[0, 15, 1], [15, 60, 99999], [60, 90, 1]]}\n        self.calls = []\n\n    @staticmethod\n    def pin(path):\n        return {'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}\n\n    def native_run(self, arguments, label):\n        self.calls.append((arguments, label))\n        return json.dumps(self.timeline)\n\n    def plan(self, **overrides):\n        args = {'source': self.source, 'auto_editor': self.binary, 'words': self.words,\n                'fps': '30', 'frame_count': 90, 'words_source_identity': self.binding, 'run': self.native_run}\n        args.update(overrides)\n        return plan_auto_editor(**args)\n\n    def test_existing_runner_receives_native_plan_only_and_guard_protects_word(self):\n        result = self.plan()\n        self.assertEqual(len(self.calls), 1)\n        arguments, label = self.calls[0]\n        self.assertEqual(label, 'auto-editor-plan')\n        self.assertEqual(arguments[arguments.index('--output') + 1], '-')\n        self.assertEqual(arguments[arguments.index('--export') + 1], 'v1')\n        self.assertIn('--no-cache', arguments)\n        self.assertEqual(result['selection']['mode'], 'keep')\n        self.assertTrue(all(c['sourceEndSeconds'] <= .9 or c['sourceStartSeconds'] >= 1.5 for c in result['cuts']))\n        self.assertEqual(sorted(p.name for p in Path(self.folder.name).iterdir()), ['auto-editor', '\u4e2d\u6587 \u539f\u7247.mp4'])\n\n    def test_mismatched_binding_rejected_before_native_process(self):\n        with self.assertRaisesRegex(ValueError, 'AUTO_EDITOR_WORD_SOURCE_MISMATCH'):\n            self.plan(words_source_identity={**self.binding, 'sha256': '0' * 64})\n        self.assertEqual(self.calls, [])\n\n    def test_invalid_words_rejected_before_native_process(self):\n        with self.assertRaisesRegex(ValueError, 'AUTO_EDITOR_WORD_TIMING_INVALID'):\n            self.plan(words=[{'word': '\u4f60\u597d', 'start': 1, 'end': 0}])\n        self.assertEqual(self.calls, [])\n\n    def test_changed_input_is_not_used(self):\n        self.source_path.write_bytes(b'changed before start')\n        with self.assertRaisesRegex(ValueError, 'RESOURCE_CHANGED'):\n            self.plan()\n        self.assertEqual(self.calls, [])\n\n    def test_changed_source_while_planning_rejects_result(self):\n        def run(arguments, label):\n            self.source_path.write_bytes(b'changed while native planner ran')\n            return json.dumps(self.timeline)\n        with self.assertRaisesRegex(ValueError, 'RESOURCE_CHANGED'):\n            self.plan(run=run)\n\n    def test_cancellation_from_existing_runner_remains_cancellation(self):\n        def run(arguments, label):\n            raise ValueError('RENDER_CANCELLED')\n        with self.assertRaisesRegex(ValueError, 'RENDER_CANCELLED'):\n            self.plan(run=run)\n\n    def test_foreign_timeline_source_and_invalid_stdout_are_rejected(self):\n        with self.assertRaisesRegex(ValueError, 'AUTO_EDITOR_TIMELINE_SOURCE_MISMATCH'):\n            self.plan(run=lambda *args: json.dumps({**self.timeline, 'source': '/other/video.mp4'}))\n        for output in ['not JSON', 'x' * (16 * 1024 * 1024 + 1), None]:\n            with self.assertRaisesRegex(ValueError, 'AUTO_EDITOR_PLAN_INVALID'):\n                self.plan(run=lambda *args: output)\n\n    def test_no_safe_cut_keeps_full_source(self):\n        self.timeline['chunks'] = [[0, 90, 1]]\n        result = self.plan()\n        self.assertEqual(result['summary']['status'], 'NO_SAFE_CUTS')\n        self.assertEqual(result['summary']['outputFrames'], 90)\n\n\nif __name__ == '__main__':\n    unittest.main()\n",media],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
 assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
});

test('Auto-Editor cuts preserve explicit selections, words and target duration without a second silence pass',()=>{
 const r=spawnSync('python3',['-B','-c',"\nimport sys\nsys.dont_write_bytecode=True\nsys.path.insert(0,sys.argv[1])\nfrom array import array\nimport render_editing as e\nsettings={\"pace\":\"natural\",\"pause\":\"reduce\",\"targetDuration\":{\"mode\":\"smart\"}}\nwords=[{\"word\":\"kept\",\"start\":1,\"end\":1.4}]\ndef forbidden(*args): raise AssertionError(\"second quiet pass\")\ne.quiet_spans=forbidden\ncuts,segments=e.plan_cuts(array('h'),words,30,90,settings,candidate_cuts=[(15,27),(45,60)])\nassert cuts==[[15,27],[45,60]]\nassert sum(s[\"outputEndFrame\"]-s[\"outputStartFrame\"]for s in segments)==63\nscoped={**settings,\"selection\":{\"mode\":\"keep\",\"ranges\":[{\"startSeconds\":.5,\"endSeconds\":2.5}]}}\ncuts,segments=e.plan_cuts(array('h'),words,30,90,scoped,(15,75),candidate_cuts=[(0,20),(45,80)])\nassert cuts==[[15,20],[45,75]],cuts\nassert all(15<=s[\"sourceStartFrame\"]<s[\"sourceEndFrame\"]<=75 for s in segments)\nfor bad in [[(20,35)],[(50,40)],[(45,100)],[(45,60),(15,27)]]:\n try:e.plan_cuts(array('h'),words,30,90,settings,candidate_cuts=bad)\n except ValueError:pass\n else:raise AssertionError(bad)\ntarget={**settings,\"targetDuration\":{\"mode\":\"range\",\"minSeconds\":2.5,\"maxSeconds\":2.6}}\ncuts,segments=e.plan_cuts(array('h'),words,30,90,target,candidate_cuts=[(15,27),(45,60)])\nassert sum(b-a for a,b in cuts)==15\nassert sum(s[\"outputEndFrame\"]-s[\"outputStartFrame\"]for s in segments)==75\ntry:e.plan_cuts(array('h'),words,30,90,{**settings,\"targetDuration\":{\"mode\":\"range\",\"minSeconds\":.5,\"maxSeconds\":1}},candidate_cuts=[])\nexcept ValueError as ex:assert str(ex).startswith(\"DURATION_UNACHIEVABLE\")\nelse:raise AssertionError(\"impossible duration accepted\")\n",media],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
 assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
});
