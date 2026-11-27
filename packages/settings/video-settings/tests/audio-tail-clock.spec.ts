import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAutoEditorPlan } from '../src/audio-tail-clock.ts'

const source = { path: '/fixtures/source.mov', sha256: 'a'.repeat(64) }
const transcripts = [{ path: '/fixtures/source.json', sha256: 'b'.repeat(64) }]
const wav = { path: '/fixtures/source.wav', sha256: 'c'.repeat(64) }
const original = { version: '1', source: source.path, timebase: '24/1', chunks: [[0, 24, 1]] }
const data = {
  settings: {},
  comparison: { frameRate: '24' },
  subtitleMap: { before: [{ start: 0, end: 1 }] },
  cuts: [],
  autoEditor: {
    sourceIdentity: { ...source, bytes: 1 },
    wordBinding: { pcmMatched: true, wav, transcripts, samples: 1 },
    runtime: {
      path: '/fixtures/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor', bytes: 27241808,
      sha256: '21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99',
    },
    timeline: { version: '1', source: source.path, timebase: '24', chunks: [[0, 24, 1]] },
    cuts: [],
    summary: { sourceFrames: 24, outputFrames: 24, removedFrames: 0, wordMarginSeconds: .1, minimumCutSeconds: .3, status: 'NO_SAFE_CUTS' },
  },
}
const request = {
  source,
  content: { wav, transcripts },
  snapshot: { rendererIdentity: { files: [{ path: 'auto_editor_planner.py' }] } },
}
const commands = [{
  stage: 'editing-auto-editor-plan', exitCode: 0, timedOut: false,
  process: { writerState: 'REAPED', exitCode: 0, signal: null },
  argv: [data.autoEditor.runtime.path, source.path, '--edit', 'audio:threshold=-35dB,stream=all', '--margin', '0.2s', '--smooth', '0.3s,0.2s', '--export', 'v1', '--output', '-', '--no-cache', '--progress', 'none'],
  stdout: JSON.stringify(original),
}]

test('auto-editor and renderer may serialize the same rational frame rate differently', () => {
  assert.doesNotThrow(() => verifyAutoEditorPlan(data, request, commands))
})

test('an actually different auto-editor frame rate remains rejected', () => {
  const changed = structuredClone(commands)
  changed[0]!.stdout = JSON.stringify({ ...original, timebase: '25/1' })
  assert.throws(() => verifyAutoEditorPlan(data, request, changed), { code: 'INVALID_RENDER_FACTS' })
})
