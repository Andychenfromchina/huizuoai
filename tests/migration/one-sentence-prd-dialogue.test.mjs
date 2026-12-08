// stage2-r73 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-dialogue.test.mjs, sha256 6c3fcf9b…).
// The only changes are the 5 处 core/packages locations: the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks, stripTypeScriptTypes} from 'node:module';
import {mkdtempSync, rmSync, realpathSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root = new URL('../../', import.meta.url);
// Reuse the repository's source-engine migration-test hooks, loading the whole
// real Engine, not an extracted replacement implementation of its projection.
registerHooks({
  resolve(specifier, context, next) {
    const aliases = {'@deepseek-ai/dsh-atomic-write': 'packages/util/atomic-write/lib/index.js',
      '@deepseek-ai/dsh-tools': 'packages/core/tools/lib/types/json-schema.js'};
    if (aliases[specifier]) return {url: new URL(aliases[specifier], root).href, shortCircuit: true};
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return {url: new URL('packages/settings/video-settings/src/types.ts', root).href, shortCircuit: true};
    return next(specifier.replace('core/packages/', 'packages/').replace('core/vendor/', 'vendor/'), context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    if (url.includes('/video-settings/src/') && url.endsWith('.ts')) return {format: 'module',
      source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), {mode: 'transform'}), shortCircuit: true};
    return loaded;
  },
});
const {VideoSettingsEngine} = await import(new URL('packages/settings/video-settings/src/engine.ts', root));
const {createDefaultStyles, getStyle, setStyle, styleSha256} = await import(new URL('packages/settings/video-settings/src/style.ts', root));
const {validateSelectionPlan, selectedRenderInputs, digest} = await import(new URL('app/input/packages/dsh-delivery-results/lib/work-store.js', root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const STOP = Object.assign(new Error('CAPTURED_RENDERER_INPUT'), {code: 'CAPTURED_RENDERER_INPUT'});

async function fixture(t, directoryMode = 'default') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'one-sentence-prd-dialogue-')));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const originalBodies = new Map();
  const pin = (name, bytes) => {const path = join(cwd, name); writeFileSync(path, bytes);
    originalBodies.set(path, Buffer.from(bytes)); return {path, sha256: sha(bytes)};};
  const original = {kind: 'video', ...pin('original.mp4', 'original fixture')};
  const working = {kind: 'video', ...pin('working.mov', 'working fixture')};
  const wav = pin('speech.wav', 'settled ASR evidence fixture');
  const words = [
    {word: '汇做', start: 0.5, end: 1}, {word: '视频', start: 1.25, end: 1.75},
    {word: '本地', start: 2, end: 2.5}, {word: '验收', start: 2.75, end: 3.25},
  ];
  const transcript = pin('words.json', JSON.stringify({schema_version: 'baishang-local-wav-transcript.v1',
    status: 'TRANSCRIBED_NOT_QC', source: {sha256: wav.sha256, samples: 160000}, words}));
  const accountOwner = {platformOrigin: 'https://prd.invalid', memberId: 'member'}, ownerKey = styleSha256(accountOwner);
  const task = {sessionId: 'session', taskId: 'task'}, operationId = 'one-sentence-selection';
  const captured = {accountOwner, generation: 'generation', ownerEpoch: 'epoch', assertCurrent() {}};
  const availableFonts = ['classic-subtitle', 'classic-cover-title', 'classic-cover-subtitle'].map(fontId => ({
    ...pin(fontId + '.otf', 'font fixture ' + fontId), fontId, family: 'Saved', style: 'Regular', faceIndex: 0, available: true}));
  let output, reservation, allocations = 0, reserved = 0;
  const explicitRoot = directoryMode === 'explicit' ? join(cwd, 'selected-output') : undefined;
  const engine = new VideoSettingsEngine({root: join(cwd, 'settings'), captureOwner: () => captured,
    session: id => id === task.sessionId ? {id, cwd, accountOwner, currentTask: task} : undefined,
    assertContentReadPath() {}, runtime: {},
    capabilities: async () => ({rendererIdentity: {build: 'fixture'}, fonts: availableFonts, samples: []}),
    lookupExecution: async () => undefined,
    taskHistory: async () => ({exists: false}),
    // Native ingest/ASR and renderer effects are outside this protocol regression.
    // Settled fixtures are consumed; no new recognition or media render is run.
    verifyIngest: async (_ingest, control) => {await control.assertCurrent();},
    readTaskDisplayInputs: async () => null,
    reserveExecution: async input => {reserved++; reservation = structuredClone(input); return {workId: 'work', displayId: 'work', version: 1,
      operationId: input.operationId, reservationId: 'reservation', replayed: false};},
    ingestExecution: async () => {},
    releaseExecution: async () => {},
    allocateRun: async (ownedCwd, selected) => {
      allocations++; assert.equal(ownedCwd, cwd); assert.equal(selected, explicitRoot);
      const base = directoryMode === 'wrong' ? join(cwd, 'wrong-output') : selected ?? join(cwd, 'media-output');
      const path = join(base, 'run-protocol'); mkdirSync(path, {recursive: true}); return path;
    },
    prepareExecution: async input => {output = structuredClone(input); throw STOP;},
  });
  t.after(() => engine.close());
  const id = engine.identity(), targets = [{kind: 'editing'}, {kind: 'subtitle'}];
  let styles = createDefaultStyles();
  styles = setStyle(styles, {kind: 'editing'}, getStyle(styles, {kind: 'editing'}));
  const fonts = await engine.fonts(styles, targets, {fonts: availableFonts});
  const editing = await engine.editing(await engine.store.read(ownerKey, id.check), styles, targets, id, undefined, task.sessionId, 'video', false);
  const ingest = {originalSource: original, workingSource: {...working, bytes: readFileSync(working.path).length},
    clock: {id: 'c'.repeat(64), frameRate: {numerator: 25, denominator: 1}, frameCount: 250, durationSeconds: 10},
    normalization: {parameters: {audioStreamIndex: 0}, receipt: {audioEvidence: {sourceAbsent: false}}}};
  const request = {action: 'render', task, operationId, targets, ...(explicitRoot ? {outputDirectory: explicitRoot} : {}), source: {path: original.path, sha256: original.sha256},
    content: {}, selectionGoal: '保留原讲解，核对字幕并按画面选封面', dialogueReview: true};
  const content = {transcriptRefs: [transcript], wav};
  const frame = {requestedSeconds: 1, observedFrameIndex: 25, observedSeconds: 1,
    png: {...pin('frame.png', 'already-presented frame fixture'), width: 10, height: 10}};
  frame.png.bytes = readFileSync(frame.png.path).length;
  frame.frameId = digest({ownerKey, task, operationId, attemptId: 'attempt', workingSource: ingest.workingSource,
    clockId: ingest.clock.id, requestedSeconds: frame.requestedSeconds, observedFrameIndex: frame.observedFrameIndex,
    observedSeconds: frame.observedSeconds, png: frame.png});
  frame.readImage = {callId: 'image-child', parentCallId: 'image-parent', attachment: {attachmentId: 'frame-attachment',
    mediaType: 'image/png', bytes: frame.png.bytes, width: 10, height: 10}};
  frame.presentation = {parentResultSeq: 1, imageIndex: 0};
  const plan = {attemptId: 'attempt', transcriptSha256: styleSha256(content), ranges: [{startSeconds: 0.25, endSeconds: 3.5}],
    reason: '保留整句并核对专名', dialogue: {task, operationId, sourceSha256: working.sha256, wavSha256: wav.sha256,
      coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS', coverage: 'selected-ranges', contextProposalCount: 2,
      corrections: [
        {wordIndex: 0, originalText: '汇做', text: '汇作', evidence: {kind: 'USER_CONFIRMED', note: '用户已核对原句中的专名'}},
        {wordIndex: 1, originalText: '视频', text: '影片', evidence: {kind: 'USER_CONFIRMED', note: '用户已确认用词'}},
        {wordIndex: 2, originalText: '本地', text: '本地', evidence: {kind: 'CONTEXT_ONLY', note: '保留原词', context: 'PROTECTED_ENTITY'}},
        {wordIndex: 3, originalText: '验收', text: '验收', evidence: {kind: 'CONTEXT_ONLY', note: '保留原词', context: 'UNCERTAIN'}},
      ], sentences: [{firstWordIndex: 0, lastWordIndex: 1}, {firstWordIndex: 2, lastWordIndex: 3}]},
    cover: {title: '汇作视频', subtitle: '原素材画面', frame: {operationId, attemptId: 'attempt', frameId: frame.frameId}},
    platformCopy: {douyin: {title: '汇作视频', description: '保留完整讲解并呈现本地验收内容。', lead: '看完开头第一句'}}};
  const record = {ownerKey, task, cwd, operationId, currentAttemptId: 'attempt', cancelled: false, render: null,
    selectionPlan: plan,
    selection: {cwd, request: structuredClone(request), selected: {styles, fonts, source: working, content: {}, editing, ingest, defaultsRevision: 'd'.repeat(64)},
      sourceBinding: {sessionId: task.sessionId}, runtime: {}, asrRuntime: {}, rendererIdentity: {build: 'fixture'}},
    attempts: [{attemptId: 'attempt', status: 'TRANSCRIBED_NOT_QC', stage: 'ASR', hostAdopted: true,
      writer: {pid: process.pid, instanceId: engine.bootId},
      result: {status: 'TRANSCRIBED_NOT_QC', processSettled: true, emptyResult: false, content},
      evidence: {operationId, attemptId: 'attempt', status: 'TRANSCRIBED_NOT_QC', semanticQC: 'UNVERIFIED', warnings: [], emptyResult: false},
      frameEvidence: {clockId: ingest.clock.id, coverRequirements: {title: true, subtitle: true, frame: true}, frames: [frame],
        planUse: {callId: 'choose-plan', assistantMessageSeq: 3}}}]};
  record.intentDigest = styleSha256(record.selection);
  const before = structuredClone(record);
  return {cwd, record, before, plan, words, engine, output: () => output, reserved: () => reserved, reservation: () => reservation, allocations: () => allocations,
    run: signal => engine.renderInternal(request, id, undefined, signal ?? new AbortController().signal, undefined, record),
    preserved() {assert.deepEqual(record, before);
      for (const [path, bytes] of originalBodies) assert.deepEqual(readFileSync(path), bytes, path);}};
}

function python(request, words) {
  const script = 'import sys,json;sys.path.insert(0,sys.argv[1]);from dialogue_plan import validate_dialogue_plan\n' +
    'v=json.load(sys.stdin);print(json.dumps(validate_dialogue_plan(v["request"],v["words"]),ensure_ascii=False))\n';
  return spawnSync('python3', ['-B', '-c', script, fileURLToPath(new URL('app/input/packages/dsh-local-media-drawing', root))],
    {input: JSON.stringify({request, words}), encoding: 'utf8', timeout: 10000, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}});
}

test('A11-A12/A34: one upstream selection with cover evidence reaches the actual Engine renderer input and Python parser', async t => {
  const f = await fixture(t);
  validateSelectionPlan(f.record, f.plan);
  const upstream = selectedRenderInputs(f.record);
  assert.equal(upstream.source.frameSeconds, 1);
  assert.equal(upstream.content.title, f.plan.cover.title);
  assert.deepEqual(upstream.content.platformCopy, f.plan.platformCopy);
  assert.equal(f.plan.dialogue.corrections.length, 4);
  await assert.rejects(f.run(), {code: STOP.code});
  const input = f.output();
  assert.deepEqual(Object.keys(input.snapshot.dialoguePlan).sort(), ['attemptId', 'dialogue', 'ranges', 'reason', 'transcriptSha256']);
  assert.equal(input.snapshot.operationId, f.record.operationId);
  assert.equal(input.source.frameSeconds, upstream.source.frameSeconds);
  assert.equal(input.content.title, upstream.content.title);
  assert.deepEqual(input.content.platformCopy, f.plan.platformCopy);
  assert.deepEqual(input.subtitleRevision.replacements, [{wordIndex: 0, text: '汇作'}, {wordIndex: 1, text: '影片'}]);
  const valid = python(input, f.words);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), f.plan.dialogue);
  f.preserved();
  // These are mutations of that same emitted object, never independent happy fixtures.
  const unprojected = structuredClone(input); unprojected.snapshot.dialoguePlan = structuredClone(f.plan);
  const changed = structuredClone(input); changed.source.sha256 = '0'.repeat(64);
  const missingCorrection = structuredClone(input); delete missingCorrection.subtitleRevision;
  for (const rejected of [unprojected, changed, missingCorrection]) {
    const result = python(rejected, f.words);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DIALOGUE_PLAN_INVALID/);
  }
  f.preserved();
});

test('A14-A15: cancel before handoff leaves the original plan, frame evidence and transcript untouched', async t => {
  const f = await fixture(t), controller = new AbortController();
  controller.abort(Object.assign(new Error('cancelled'), {code: 'OWNER_CANCELLED'}));
  await assert.rejects(f.run(controller.signal), {code: 'OWNER_CANCELLED'});
  assert.equal(f.reserved(), 0); assert.equal(f.output(), undefined); f.preserved();
});

test('Build93 task3 applies the name from the supplied production brief without inventing audio evidence', async () => {
  const {checkDialoguePlan} = await import(new URL('packages/settings/video-settings/src/selection-plan-contract.js', root));
  const actual = JSON.parse(readFileSync(new URL('./fixtures/test3-name-correction.json', import.meta.url)));
  const before = structuredClone(actual);
  assert.deepEqual(checkDialoguePlan(actual.plan.dialogue, actual.selection, actual.selection.words, actual.plan.ranges), [{wordIndex: 1, text: '陈'}]);
  assert.deepEqual(actual, before);
});

test('task-material name correction reaches the Engine and Python with the original CONTEXT_ONLY evidence', async t => {
  const f = await fixture(t);
  f.plan.dialogue.corrections[0].evidence = {kind: 'CONTEXT_ONLY', context: 'PROTECTED_ENTITY', note: '制作规格文档中的品牌名称为汇作'};
  f.plan.dialogue.contextProposalCount = 3;
  f.before.selectionPlan = structuredClone(f.plan);
  validateSelectionPlan(f.record, f.plan);
  await assert.rejects(f.run(), {code: STOP.code});
  const input = f.output();
  assert.deepEqual(input.subtitleRevision.replacements, [{wordIndex: 0, text: '汇作'}, {wordIndex: 1, text: '影片'}]);
  assert.equal(input.snapshot.dialoguePlan.dialogue.corrections[0].evidence.kind, 'CONTEXT_ONLY');
  const result = python(input, f.words);
  assert.equal(result.status, 0, result.stderr);
  f.preserved();
});

for (const mode of ['default', 'explicit', 'wrong']) test('output parent must match the reservation before media: ' + mode, async t => {
  const f = await fixture(t, mode);
  await assert.rejects(f.run(), {code: mode === 'wrong' ? 'OUTPUT_DIRECTORY_INVALID' : STOP.code});
  assert.equal(f.reserved(), 1);
  assert.equal(f.allocations(), 1);
  const selected = mode === 'explicit' ? join(f.cwd, 'selected-output') : undefined;
  assert.equal(f.reservation().snapshot.outputDirectory, selected);
  if (mode === 'wrong') {
    assert.equal(f.output(), undefined);
  } else {
    assert.equal(f.output().snapshot.outputDirectory, selected);
    assert.equal(f.output().outputRoot, join(selected ?? join(f.cwd, 'media-output'), 'run-protocol'));
  }
  f.preserved();
});
