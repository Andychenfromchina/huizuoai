import assert from 'node:assert/strict'
import { audioTailClockPolicy, editingOutputAudio, editingSelectionFrames, verifyAutoEditorPlan, verifyEditedCoverDecode } from '../src/audio-tail-clock.ts'

// The engineering suite and the direct media-receipt check exercise the same contract.
const test: (name: string, check: () => void) => void | Promise<void> =
  process.env.VITEST === 'true' ? (await import('vitest')).test : (await import('node:test')).test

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

void test('auto-editor and renderer may serialize the same rational frame rate differently', () => {
  assert.doesNotThrow(() => { verifyAutoEditorPlan(data, request, commands) })
})

void test('an actually different auto-editor frame rate remains rejected', () => {
  const changed = structuredClone(commands)
  const [first] = changed
  assert.ok(first)
  first.stdout = JSON.stringify({ ...original, timebase: '25/1' })
  assert.throws(() => { verifyAutoEditorPlan(data, request, changed) }, { code: 'INVALID_RENDER_FACTS' })
})

void test('only a proved sub-frame audio tail can trim one planner frame at video EOF', () => {
  const trial = structuredClone(data)
  trial.autoEditor.wordBinding.samples = 16160
  Object.assign(trial.autoEditor, { terminalBoundary:{ policy:'CLIP_AUDIO_ROUNDING_TO_VIDEO_EOF_V1',
    originalEndFrame:25,videoEndFrame:24,analysisSamples:16160,analysisSampleRate:16000 } })
  const measured = structuredClone(commands)
  assert.ok(measured[0])
  measured[0].stdout = JSON.stringify({ ...original,chunks:[[0,25,1]] })
  assert.doesNotThrow(() => { verifyAutoEditorPlan(trial,request,measured) })
  for(const samples of [16000,16400]){
    const invalid = structuredClone(trial)
    invalid.autoEditor.wordBinding.samples = samples
    Object.assign(invalid.autoEditor,{ terminalBoundary:{ policy:'CLIP_AUDIO_ROUNDING_TO_VIDEO_EOF_V1',
      originalEndFrame:25,videoEndFrame:24,analysisSamples:samples,analysisSampleRate:16000 } })
    assert.throws(() => { verifyAutoEditorPlan(invalid,request,measured) },{ code:'INVALID_RENDER_FACTS' })
  }
  const internalGap = structuredClone(measured)
  assert.ok(internalGap[0])
  internalGap[0].stdout = JSON.stringify({ ...original,chunks:[[0,10,1],[11,25,1]] })
  assert.throws(() => { verifyAutoEditorPlan(trial,request,internalGap) },{ code:'INVALID_RENDER_FACTS' })
  const tooLong = structuredClone(measured)
  assert.ok(tooLong[0])
  tooLong[0].stdout = JSON.stringify({ ...original,chunks:[[0,26,1]] })
  assert.throws(() => { verifyAutoEditorPlan(trial,request,tooLong) },{ code:'INVALID_RENDER_FACTS' })
})

void test('only a single declared producer satisfies the frozen renderer identity', () => {
  const renderer = { path: 'render_editing.py', sha256: 'a'.repeat(64), bytes: 12 }
  const subtitle = { ...renderer, path: 'render_subtitle_png.py' }
  const policy = (files: typeof renderer[]) => audioTailClockPolicy({ schemaVersion: 1, receiptPolicy: 'codec-peak-v1', files })
  assert.equal(policy([renderer, subtitle]), 'codec-peak-v1')
  for (const files of [[renderer], [renderer, subtitle, subtitle], [renderer, renderer, subtitle]]) {
    assert.throws(() => policy(files), { code: 'INVALID_RENDER_FACTS' })
  }
})

void test('selection intervals preserve both frame bounds through keep and remove', () => {
  const ranges = [{ startSeconds: 1, endSeconds: 2 }, { startSeconds: 2, endSeconds: 3 }]
  assert.deepEqual(editingSelectionFrames({ mode: 'keep', ranges }, 24, 0, 96), [[24, 72]])
  assert.deepEqual(editingSelectionFrames({ mode: 'remove', ranges }, 24, 0, 96), [[0, 24], [72, 96]])
  assert.throws(() => editingSelectionFrames({ mode: 'keep', ranges: [{ startSeconds: 1, endSeconds: 1 }] }, 24, 0, 96),
    { code: 'INVALID_RENDER_FACTS' })
})

void test('a revision inherits sealed integer frame intervals instead of re-deriving them from seconds', () => {
  const fps = 30000 / 1001
  const sealed: [number, number][] = [[44, 1736], [1755, 1805], [1814, 2070], [2085, 2995]]
  const ranges = [{ startSeconds: 1.45, endSeconds: 57.95 }, { startSeconds: 58.55, endSeconds: 60.25 },
    { startSeconds: 60.5, endSeconds: 69.1 }, { startSeconds: 69.55, endSeconds: 99.95 }]
  const inherited = editingSelectionFrames({ mode: 'keep', ranges, frameRanges: sealed }, fps, 0, 3066)
  assert.deepEqual(inherited, sealed)
  assert.equal(inherited.reduce((total, [from, to]) => total + to - from, 0), 2908)
  // A selection without sealed frames keeps deriving them from seconds.
  assert.deepEqual(editingSelectionFrames({ mode: 'keep', ranges: [{ startSeconds: 1, endSeconds: 2 }, { startSeconds: 2, endSeconds: 3 }] }, 24, 0, 96), [[24, 72]])
  // Sealed intervals are admitted exactly as the renderer admits them.
  const tooMany = Array.from({ length: 10001 }, (_, index) => [index * 2, index * 2 + 1] as [number, number])
  for (const frameRanges of [
    [], [[44]], [[44, 1736, 1805]], [[44, 1736.5]], [[true, 1736]], [[1736, 44]], [[44, 99999]],
    [[44, 1736], [1700, 1805]], [[44, 1736], [1736, 1805]], [[44, 1736], [1735, 1805]], tooMany,
  ] as unknown[]) {
    assert.throws(() => editingSelectionFrames({ mode: 'keep', ranges, frameRanges }, fps, 0, 3066),
      { code: 'INVALID_RENDER_FACTS' })
  }
  // An unrelated extra field is still a malformed selection.
  assert.throws(() => editingSelectionFrames({ mode: 'keep', ranges, sealed }, fps, 0, 3066),
    { code: 'INVALID_RENDER_FACTS' })
})

void test('native PCM requires the exact codec string written by the renderer', () => {
  const read = (nativePcmCodec: unknown) => editingOutputAudio({
    editing: { outputEncoding: { audioCodec: 'source-pcm' } },
    snapshot: { ingest: { normalization: { parameters: { nativePcmCodec, nativeAudioChannels: 2, nativeAudioRate: 48000 } } } },
  })
  for (const codec of ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le']) {
    assert.equal(read(codec).codec, codec)
  }
  for (const malformed of [['pcm_s16le'], [], {}, 42, 'bogus']) {
    assert.throws(() => read(malformed), { code: 'INVALID_RENDER_FACTS' })
  }
})

void test('newly signed and original Auto-Editor receipts retain separate exact binary identities', () => {
  for (const bytes of [27241808, 27241968]) {
    for (const sha256 of [data.autoEditor.runtime.sha256, '667ea08110b23726abe51e232440f542af19a49dd135151dd647a8ddcb1edeb3']) {
      const trial = structuredClone(data)
      Object.assign(trial.autoEditor.runtime, { bytes, sha256 })
      const check = () => { verifyAutoEditorPlan(trial, request, commands) }
      if ((bytes === data.autoEditor.runtime.bytes) === (sha256 === data.autoEditor.runtime.sha256)) assert.doesNotThrow(check)
      else assert.throws(check, { code: 'INVALID_RENDER_FACTS' })
    }
  }
})

void test('edited cover decoder accepts only a matching signed size and digest with the original command', () => {
  const path = '/fixtures/dsh-imagemagick-runtime-darwin-arm64/bin/magick'
  const image = { path: '/fixtures/edited.png' }
  const edited = { image, binding: { canvas: { width: 2, height: 3 } } }
  const command = {
    ...commands[0], stage: 'edited-cover-imagemagick', stdout: 'PNG 2 3', process: { writerState: 'REAPED', exitCode: 0, signal: null },
    exitCode: 0, timedOut: false, argv: [path, '-regard-warnings', '-limit', 'memory', '256MiB', '-limit', 'map', '0',
      '-limit', 'disk', '0', 'PNG:' + image.path, '-format', '%m %w %h', 'info:'],
  }
  const sourceHash = '95eeb56074ef7ecc41ab24c5e8f4f9dbf28d5585649816db750b547c191b42fe'
  for (const bytes of [5860480, 5860656]) {
    for (const sha256 of [sourceHash, 'ab6d454823c853cd76485a91578a9992a0a76b48a8306b7d35655a1c028ca224']) {
      const facts = { imageMagick: { runtime: { path, bytes, sha256 }, decoded: 'PNG 2 3' } }
      const check = () => { verifyEditedCoverDecode(edited, facts, [command]) }
      if ((bytes === 5860480) === (sha256 === sourceHash)) assert.doesNotThrow(check)
      else assert.throws(check, { code: 'INVALID_RENDER_FACTS' })
    }
  }
})
