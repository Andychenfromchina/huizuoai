// Task 2 safe recovery: the first local revision of a generated work must resolve a baseline
// from the Host-proven generated source, keep every earlier record, burn the retimed
// subtitles once into the clean source and never treat an UNKNOWN execution as success.
//
// The Engine is the real implementation; only the Host bindings are local stand-ins.
import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks, stripTypeScriptTypes} from 'node:module'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

const typesUrl = new URL('../../packages/settings/video-settings/src/types.ts', import.meta.url)
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return {url: typesUrl.href, shortCircuit: true}
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (url.includes('/video-settings/src/') && url.endsWith('.ts'))
      return {format: 'module', source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), {mode: 'transform'}), shortCircuit: true}
    return loaded
  },
})
const {VideoSettingsEngine} = await import(new URL('../../packages/settings/video-settings/src/engine.ts', import.meta.url).href)
const {createDefaultStyles, getStyle, setStyle, styleSha256} = await import(new URL('../../packages/settings/video-settings/src/style.ts', import.meta.url).href)

// The seven accepted cues, verbatim, with the reviewed timings.
const CUES = [
  {start: 6.46, end: 10.70, text: '大陈……不是一单，已经一百单了。'},
  {start: 11.44, end: 12.48, text: '谁买的？'},
  {start: 12.48, end: 16.12, text: '都是同一句话，你们真把丑数据放上来了。'},
  {start: 17.42, end: 18.66, text: '所以我们没白熬。'},
  {start: 20.98, end: 23.54, text: '等等，后台刷不开了，服务器撑不住——'},
  {start: 23.54, end: 25.78, text: '那就再借一台，怕什么。'},
  {start: 28.06, end: 29.82, text: '这次我们真开始了。'},
]
const COVERS = ['douyin', 'wechat_channels', 'kuaishou']
  .flatMap(platform => ['vertical', 'horizontal'].map(orientation => ({kind: 'cover', platform, orientation})))
const WORK_ID = '53cb8d2c-c888-421b-a657-4dfc6ec3e8ea'
const TASK = {sessionId: 'session-1b1fd38c-a750-45c0-82ef-150a8f703037', taskId: 'generation-c5cd47869b438b10db3afdb44e70c855'}

/** A generated work: V1 is the delivered generation, V2 the earlier local edit. */
function legacyWork() {
  return {workId: WORK_ID, displayId: '202612050002', task: {...TASK}, versions: [
    {version: 1, kind: 'generate', status: 'COMPLETED'},
    {version: 2, kind: 'make', status: 'COMPLETED', receipt: {version: 2}, snapshot: {styles: {editing: {audio: {}}}}},
  ]}
}

async function fixture(t, {history} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'task2-baseline-'))
  const bytes = Buffer.from('clean generated source video bytes')
  const sourcePath = join(dir, 'run-9xKfGb', 'generated.mp4')
  mkdirSync(join(dir, 'run-9xKfGb'), {recursive: true})
  writeFileSync(sourcePath, bytes)
  const source = {kind: 'video', path: sourcePath, sha256: createHash('sha256').update(bytes).digest('hex')}
  const fontBytes = Buffer.from('font fixture')
  writeFileSync(join(dir, 'font.otf'), fontBytes)
  const font = {family: 'Noto Sans CJK SC', style: 'Regular', faceIndex: 0, available: true,
    path: join(dir, 'font.otf'), sha256: createHash('sha256').update(fontBytes).digest('hex')}
  const captured = {accountOwner: {memberId: 'member-task2'}, ownerEpoch: 'epoch-task2', assertCurrent() {}}
  const ownerKey = styleSha256(captured.accountOwner)
  const work = legacyWork()
  const workBefore = structuredClone(work)
  const calls = {reserve: [], frozen: undefined, released: 0}
  const bindings = {
    root: dir,
    captureOwner: () => captured,
    runtime: {},
    taskHistory: history ?? (async () => ({exists: true, generatedSource: {version: 1, sha256: source.sha256}})),
    capabilities: async () => ({rendererIdentity: {schemaVersion: 1, files: []}, samples: [],
      fonts: ['classic-subtitle', 'classic-cover-title', 'classic-cover-subtitle'].map(fontId => ({...font, fontId}))}),
    inspectSource: async () => ({durationSeconds: 30}),
    assertContentReadPath: () => {},
    requestSha256: value => styleSha256(value),
    prepareIngest: async pin => ({originalSource: pin, workingSource: pin, normalization: {mode: 'none'},
      clock: {durationSeconds: 30, frameCount: 750}}),
    verifyIngest: async () => {},
    ingestExecution: async () => {},
    reserveExecution: async input => {
      calls.reserve.push(structuredClone(input))
      const version = work.versions.length + 1
      const record = {version, kind: 'make', status: 'RESERVED', operationId: input.operationId, reservationId: 'res-' + version}
      work.versions.push(record)
      return {workId: WORK_ID, displayId: '202612050002', version, reservationId: record.reservationId,
        operationId: input.operationId, replayed: false, status: 'RESERVED'}
    },
    allocateRun: async (cwd, outputDirectory) => {
      const run = join(outputDirectory ?? join(cwd, 'media-output'), 'run-task2')
      mkdirSync(run, {recursive: true})
      return run
    },
    prepareExecution: async input => { calls.frozen = structuredClone(input) },
    render: async () => { throw Object.assign(Error('CONTROLLED_BEFORE_RENDER'), {code: 'CONTROLLED_BEFORE_RENDER'}) },
    releaseExecution: async () => { calls.released++ },
    readTaskDisplayInputs: async request => ({content: structuredClone(request.content), check() {}, assertCurrent: async () => {}}),
  }
  const engine = new VideoSettingsEngine(bindings)
  engine.owned = () => ({id: TASK.sessionId, cwd: dir})
  t.after(async () => { await engine.close() })
  // The member preference predates the loudness field and keeps the original audio.
  let legacy = createDefaultStyles()
  legacy = setStyle(legacy, {kind: 'editing'}, getStyle(legacy, {kind: 'editing'}))
  legacy.editing.pause = 'preserve'
  delete legacy.editing.audio.loudness
  await engine.store.update(ownerKey, () => {}, state => { state.styles = legacy })
  const request = {action: 'render', ownerEpoch: 'epoch-task2', operationId: 'produce-task2', task: {...TASK},
    targets: [{kind: 'editing'}, {kind: 'subtitle', ratio: '9:16'}, ...COVERS],
    content: {title: '一百单', subtitle: '第一单之后的一百单', subtitleCues: CUES},
    source: {path: sourcePath, sha256: source.sha256, frameSeconds: 29}, redoOfVersion: 1}
  return {engine, work, workBefore, calls, source, request, ownerKey, dir}
}

test('a task without a Host-proven generated source still fails the baseline gate', async t => {
  const f = await fixture(t, {history: async () => ({exists: true})})
  const result = await f.engine.call(f.request, {sessionId: TASK.sessionId}, new AbortController().signal)
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'TASK_BASELINE_MIGRATION_REQUIRED')
  assert.equal(result.error?.execution?.state, 'UNKNOWN')
  assert.equal(f.calls.reserve.length, 0, 'no work version may be reserved')
  assert.equal(f.calls.frozen, undefined)
  assert.deepEqual(f.work, f.workBefore, 'the earlier work versions stay untouched')
})

test('the Host-proven generated source opens the safe recovery path for the first local revision', async t => {
  const f = await fixture(t)
  const result = await f.engine.call(f.request, {sessionId: TASK.sessionId}, new AbortController().signal)
  assert.equal(result.ok, false, 'the local renderer is not started by this fixture')
  assert.notEqual(result.error?.code, 'TASK_BASELINE_MIGRATION_REQUIRED')
  assert.equal(f.calls.reserve.length, 1, 'exactly one successor version is reserved')
  assert.equal(f.calls.frozen !== undefined, true, 'the new execution selection is frozen')
  // The new execution selection states the legacy no-normalization behaviour explicitly.
  const loudness = f.calls.frozen.snapshot.styles.editing.audio.loudness
  assert.deepEqual(loudness, {enabled: false, integratedLufs: -16, truePeakDbtp: -1.5, lra: 11})
  assert.deepEqual(f.calls.frozen.editing.audio.loudness, {enabled: false, integratedLufs: -16, truePeakDbtp: -1.5, lra: 11})
  // The stored member preference keeps its missing loudness field.
  const stored = await f.engine.store.read(f.ownerKey, () => {})
  assert.equal(Object.hasOwn(stored.styles.editing.audio, 'loudness'), false)
  // The retimed subtitles are burnt once into the clean source, with the reviewed cues.
  assert.deepEqual(f.calls.frozen.content.subtitleCues, CUES)
  assert.deepEqual(f.calls.reserve[0].snapshot.content.subtitleCues, CUES)
  assert.equal(f.calls.frozen.source.path, f.source.path)
  assert.equal(f.calls.frozen.source.sha256, f.source.sha256)
  assert.equal(f.calls.frozen.source.frameSeconds, 29)
  assert.equal(f.calls.reserve[0].snapshot.source.sha256, f.source.sha256)
  // One version carries all six platform covers.
  assert.deepEqual(f.calls.frozen.snapshot.targets.filter(target => target.kind === 'cover'), COVERS)
  // The work keeps its number and its version chain; the earlier versions stay as they were.
  assert.equal(f.work.workId, WORK_ID)
  assert.equal(f.work.versions.length, 3)
  assert.deepEqual(f.work.versions.slice(0, 2), f.workBefore.versions)
  assert.equal(f.work.versions[2].version, 3)
})

test('the recovery path needs no loudness parameter and never rewrites the old records', async t => {
  const f = await fixture(t)
  assert.equal(Object.hasOwn(f.request, 'editing'), false, 'the request carries no editing parameters')
  await f.engine.call(f.request, {sessionId: TASK.sessionId}, new AbortController().signal)
  const state = await f.engine.store.read(f.ownerKey, () => {})
  const task = state.tasks[JSON.stringify([TASK.sessionId, TASK.taskId])]
  assert.equal(task.versions.length, 0, 'no earlier local version is rewritten')
  assert.equal(task.createdDefaults !== undefined, true, 'the creation baseline is recorded once')
  assert.equal(Object.hasOwn(task.createdDefaults.styles.editing.audio, 'loudness'), false,
    'the recorded creation baseline still misses the field the stored preference misses')
})

test('an UNKNOWN execution is never recorded as a finished local version', async t => {
  const f = await fixture(t)
  const result = await f.engine.call(f.request, {sessionId: TASK.sessionId}, new AbortController().signal)
  assert.equal(result.ok, false)
  assert.equal(result.error?.execution?.state, 'UNKNOWN')
  assert.equal(result.render, undefined, 'no render receipt is returned')
  assert.equal(f.calls.reserve.length, 1, 'the successor version is reserved once')
  assert.equal(f.work.versions.at(-1).status, 'RESERVED', 'the successor version stays unconfirmed')
  assert.equal(f.work.versions.at(-1).receipt, undefined)
})
