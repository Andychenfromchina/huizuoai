import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = resolve(import.meta.dirname, '../..'), sha = value => createHash('sha256').update(value).digest('hex');
function read(path) {
 const bytes = readFileSync(path);
 if (process.env.G5_LOAD_LOG) appendFileSync(process.env.G5_LOAD_LOG, JSON.stringify({ pid: process.pid, path, bytes: bytes.length, sha256: sha(bytes), at: new Date().toISOString() }) + '\n');
 return bytes.toString();
}
registerHooks({ resolve(s, c, next) {
 if (s === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true };
 return next(s, c);
}, load(url, context, next) { const result = next(url, context); if (url.startsWith('file:' + root + '/') && result.source != null) read(fileURLToPath(url)); return result; } });
const { loadHost, createHost, createWorld, SESSION } = await import('./helpers/pipeline-fake-host.mjs');
const mod = await loadHost(root);
const { createGenerationPreparer, readBundledGenerationContracts } = await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const { createHostRuns } = await import('../../app/input/guard/lib/host-runs.js');
const { ArkBridgeError } = await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
const latch = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
const A = { modelSubtitles: false, titleCards: false, localSubtitles: false, localCover: false };
// R69 / UR-15 (C §3.2 F5): title cards are never model text (they go on the cover), so B differs from A by the local
// subtitles and the local cover only.
const B = { modelSubtitles: false, titleCards: false, localSubtitles: true, localCover: true };
async function fixture(t) {
 const world = createWorld(); world.styles.generation.presentation = structuredClone(A);
 const host = createHost(mod, world, { text: '大陈站在窗边，生成5秒视频。' });
 const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'presentation-snapshot-')));
 mkdirSync(join(workspace, 'media-output'), { mode: 0o700 });
 const at = Date.parse('2026-10-23T17:00:00Z');
 const pin = path => ({ path, sha256: sha(readFileSync(join(root, path))) });
 const contracts = () => readBundledGenerationContracts({ bundleRoot: root,
  catalog: pin('app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json'), policy: pin('app/input/config/contracts/video-generation-policy.v1.json'),
  docs: pin('app/input/packages/dsh-ark-generation/data/official-doc-index.v2.json') }, { now: at });
 const provider = { schemaVersion: 1, configId: 'legacy-ark', revision: 'legacy', kind: 'volcengine-ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-5-260628', endpointId: null, credentialRef: 'ARK_API_KEY' };
 let beforeProvider, beforeRead, onSaved, revoked = false, liveReads = 0, persisted = 0;
 const check = () => { if (revoked) throw Object.assign(Error('OWNER_CHANGED'), { code: 'OWNER_CHANGED' }); };
 host.services.set('videoSettings', { async call() { liveReads++; await beforeRead?.(); check(); return { ok: true, styles: structuredClone(world.styles) }; } });
 const config = { workspaceRoot: workspace, preparationRuns: createHostRuns(join(workspace, 'media-output')),
  readCharacterBinding: async () => ({ schema_version: 'baishang-character-status.v2', captured_at: new Date(at).toISOString(), character_id: 'role-dachen', character_name: '大陈', catalog_revision: 'c'.repeat(64), image: { kind: 'ark_person', reference_sha256: 'a'.repeat(64) }, voice: { kind: 'ark_video_voice', reference_sha256: 'b'.repeat(64) }, video_ready: true, credential_configured: true }),
  readCharacterDirectory: async () => ({ config: { characters: [{ id: 'role-dachen', name: '大陈' }] } }),
  readGenerationOwner: () => ({ ownerId: 'e'.repeat(64) }), captureMemberCostPolicy() {},
  captureGenerationOwner: () => ({ assertCurrent: check }), ctx: host.ctx,
  serviceIdentity: value => value?.[Symbol.for('cordis.original')] ?? value, ArkBridgeError,
  executor: { durable: { async persistPreparation(_input, verify) { verify(); persisted++; await onSaved?.(); return { durableJobId: 'original-' + persisted, revision: 1 }; }, loadPreparation() {} } },
  generationProfile: { readContracts: contracts }, rightsAuthority: undefined,
  selectProvider: async () => { await beforeProvider?.(); check(); return provider; }, captureCharacterAuthority() {}, revalidateCharacterAuthority() {},
  createGenerationPreparer: options => createGenerationPreparer({ ...options, now: () => at }),
  // R69 (chat E §2.4): the registration also passes the media fitter and the role-portrait reader; neither is used here.
  fitMedia: undefined, readCharacterReferenceImage: undefined };
 // Evaluate the exact ordinary registration assignment, including its actual
 // readPresentationDefaults callback; only surrounding services are controlled.
 const text = read(root + '/app/input/packages/dsh-ark-generation/lib/index.js');
 const start = text.indexOf('preparationService = preparationRuns && executor.durable ?');
 const end = text.indexOf('\n      if (preparationService)', start);
 assert(start > 0 && end > start);
 const preparer = new Function(...Object.keys(config), 'let preparationService;\n' + text.slice(start, end) + '\nreturn preparationService;')(...Object.values(config));
 t.after(async () => { await preparer.close(); rmSync(workspace, { recursive: true, force: true }); rmSync(host.userData, { recursive: true, force: true }); });
 const human = { sessionId: SESSION, humanMessageId: 'human-1', rawText: '大陈站在窗边，生成5秒视频。', contentSha256: sha('大陈站在窗边，生成5秒视频。') };
 let nextTask = 0;
 const prepare = (control = {}) => preparer.prepare({ taskId: 'original-' + (++nextTask), version: 'V7', characterNames: ['大陈'], settings: { duration_seconds: 5, ratio: '9:16', generate_audio: true } }, { readHuman: () => human, ...control });
 return { world, host, prepare, workspace, get persisted() { return persisted; }, get liveReads() { return liveReads; },
  providerBarrier(fn) { beforeProvider = fn; }, readBarrier(fn) { beforeRead = fn; }, saved(fn) { onSaved = fn; }, revoke() { revoked = true; },
  job(receipt) { return JSON.parse(readFileSync(resolve(workspace, receipt.job_path), 'utf8')); } };
}
function snapshot(presentation = A) {
 const world = createWorld(); world.styles.generation.presentation = structuredClone(presentation);
 return mod.settings.buildTaskSettingsSnapshot({ task: { sessionId: SESSION, taskId: 'original' }, capturedBy: 'seedance_generate', read: { styles: world.styles, fonts: world.fonts, defaultsRevision: world.revision() } });
}

test('O06 real Host scope and registered preparer keep snapshot A across live B then restored revision A', async t => {
 const f = await fixture(t), reached = latch(), release = latch(), originalRevision = f.world.revision();
 f.providerBarrier(async () => { reached.resolve(); await release.promise; });
 f.saved(() => { f.world.styles.generation.presentation = structuredClone(A); });
 const execute = f.host.ctx.tools.execute; let prepared, captured;
 f.host.ctx.tools.execute = async input => {
  if (input.name !== 'ark_generation_prepare') return execute(input);
  captured = mod.settings.currentTaskSettings(); assert(captured); assert.deepEqual(captured.generationPlan.presentation, A);
  prepared = await f.prepare({ signal: input.signal });
  return { value: prepared, content: [{ type: 'text', text: JSON.stringify(prepared) }] };
 };
 const pending = f.host.call('seedance_generate', { mode: 'quote', characters: ['大陈'], prompt: 'fixture', duration_seconds: 5 });
 await reached.promise; f.world.styles.generation.presentation = structuredClone(B); release.resolve();
 const result = await pending;
 assert.equal(result.status, 'QUOTED', JSON.stringify(result)); assert.equal(f.world.revision(), originalRevision);
 assert.deepEqual(f.job(prepared).presentation, A, 'restoring the live revision must not hide B in the immutable job');
 assert.deepEqual(captured.generationPlan.presentation, A); assert.equal(f.host.hostCalls('ark_generation_execute').length, 0);
 assert.equal(f.world.executed ?? 0, 0); assert.equal(prepared.provider_calls, 0); assert.equal(prepared.paid_admission, false);
});

test('O06 unscoped read stays live; parallel original scopes and across-await cancellation stay isolated', async t => {
 const f = await fixture(t); f.world.styles.generation.presentation = structuredClone(B);
 const ordinary = await f.prepare(); assert.deepEqual(f.job(ordinary).presentation, B); assert.equal(f.liveReads, 1);
 const scope = mod.settings.taskSettingsAccessor();
 const receipts = await Promise.all([scope.run(snapshot(A), () => f.prepare()), scope.run(snapshot(B), () => f.prepare())]);
 assert.deepEqual(receipts.map(r => f.job(r).presentation), [A, B]); assert.equal(scope.current(), null);
 const reached = latch(), release = latch(), controller = new AbortController();
 f.providerBarrier(async () => { reached.resolve(); await release.promise; });
 const pending = scope.run(snapshot(A), () => f.prepare({ signal: controller.signal })); const rejected = assert.rejects(pending);
 await reached.promise; controller.abort(); release.resolve(); await rejected;
 assert.equal(f.persisted, 3); assert.equal(scope.current(), null);
});

test('O06 tampered or incomplete scoped snapshot refuses instead of falling back to live settings', async t => {
 const f = await fixture(t), scope = mod.settings.taskSettingsAccessor();
 const altered = structuredClone(snapshot()); altered.generationPlan.presentation = structuredClone(B);
 for (const value of [altered, {}]) await assert.rejects(scope.run(value, () => f.prepare()), error => ['TASK_SETTINGS_DRIFT', 'TASK_SETTINGS_UNAVAILABLE'].includes(error.code));
 assert.equal(f.persisted, 0); assert.equal(f.liveReads, 0); assert.equal(scope.current(), null);
});

test('O06 original unscoped service identity and scoped owner/exception guards survive async boundaries', async t => {
 for (const boundary of ['service', 'owner', 'exception']) {
  const f = await fixture(t), entered = latch(), release = latch(), scope = mod.settings.taskSettingsAccessor();
  const barrier = async () => { entered.resolve(); await release.promise; if (boundary === 'exception') throw Error('controlled dependency failure'); };
  if (boundary === 'service') f.readBarrier(barrier); else f.providerBarrier(barrier);
  const pending = boundary === 'service' ? f.prepare() : scope.run(snapshot(), () => f.prepare());
  const rejected = assert.rejects(pending, error => boundary === 'service' ? error.code === 'GENERATION_SETTINGS_UNAVAILABLE' : boundary === 'owner' ? error.code === 'OWNER_CHANGED' : /controlled dependency/.test(error.message));
  await entered.promise;
  if (boundary === 'service') f.host.services.set('videoSettings', { call() { throw Error('replacement must not run'); } });
  if (boundary === 'owner') f.revoke();
  release.resolve(); await rejected; assert.equal(f.persisted, 0); assert.equal(scope.current(), null);
 }
});
