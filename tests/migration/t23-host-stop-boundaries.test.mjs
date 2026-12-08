// T23 uses the real Host writer and reopens the work ledger for completed local stages.
// The real app/video-settings.mjs apply(ctx, config) Host is used for the reachable
// assertions; the sliced unit cases below remain as corroboration only.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile, rm, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { apply } from '../../app/video-settings.mjs';
import { canonical, digest, VideoWorkStore } from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';
import { createVideoWorks } from '../../app/input/packages/dsh-delivery-results/lib/work-service.js';
import { implementationIdentity } from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';
import { createDefaultStyles } from '../../packages/settings/video-settings/lib/types/style.js';

const source = await readFile(new URL('../../app/video-settings.mjs', import.meta.url), 'utf8');

// ---------- real Host ----------
async function realHost(t, ingest) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 't23-host-stop-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const accountOwner = { memberId: 'member-a', platformOrigin: 'https://test.invalid' };
  const task = { sessionId: 'session-a', taskId: 'task-a' };
  const session = { id: task.sessionId, header: { ...task, id: task.sessionId, accountOwner, cwd: root } };
  const services = new Map();
  const ctx = {
    get: name => services.get(name), provide: (name, value) => services.set(name, value),
    reflect: { _getImpl: name => services.get(name) }, sessions: { get: id => id === session.id ? session : undefined },
    on: () => () => {}, inject() {}, effect(fn) { const end = fn(); if (typeof end === 'function') t.after(end); },
    fileUploads: { registerMediaPreflight: () => () => {} },
  };
  ctx.provide('membershipSession', { captureBusinessSession: () => ({ accountOwner, assertCurrent() {} }) });
  const inert = { path: join(root, 'unused'), sha256: '1'.repeat(64) };
  const binary = ({ path, sha256 }) => ({ path, sha256 });
  const runtime = ingest ? { ffprobe: binary(ingest.runtime.ffprobe), ffmpeg: binary(ingest.runtime.ffmpeg) } : { ffprobe: inert, ffmpeg: inert };
  apply(ctx, { root, runtime, ...(ingest && { ingest }), pathProtection: { workspaceRoot: root } });
  const host = ctx.get('videoSettingsBindings');
  t.after(() => host.close?.());
  return { root, host, accountOwner, task, session, ownerKey: digest(accountOwner), runtime };
}

async function renderInput(t) {
  const checkout = fileURLToPath(new URL('../../', import.meta.url));
  const drawing = join(checkout, 'app/input/packages/dsh-local-media-drawing');
  const closure = await readFile(join(drawing, 'ingest-closure.mjs'), 'utf8');
  const files = JSON.parse(closure.match(/^const ROLES = (.*);$/m)[1]).map(({ role, runtimeRelativePath, bytes, sha256 }) =>
    ({ role, path: join(checkout, runtimeRelativePath), bytes, sha256 }));
  const pin = role => { const { path, bytes, sha256 } = files.find(file => file.role === role); return { path, bytes, sha256 }; };
  const ingest = { runtime: { ffmpeg: pin('ffmpeg'), ffprobe: pin('ffprobe'), bundledPython: pin('bundled-python') },
    implementation: { files, sha256: implementationIdentity(files).sha256 } };
  const h = await realHost(t, ingest);
  const outputRoot = await h.host.allocateRun(h.root, join(h.root, 'media-output'));
  const bytes = await readFile(join(drawing, 'samples/cover-layout-sample.png'));
  const path = join(h.root, 'sample.png');
  await writeFile(path, bytes);
  const { rendererIdentity, fonts: catalog } = await h.host.capabilities();
  const styles = createDefaultStyles(['douyin']);
  const fonts = catalog.filter(({ fontId }) => fontId.startsWith('classic-cover-'))
    .map(({ fontId, path, sha256, faceIndex, family, style }) => ({ fontId, path, sha256, faceIndex, family, style }));
  const snapshot = { id: 'render-stop', operationId: 'render-stop', ownerKey: h.ownerKey, ...h.task, workId: 'work',
    displayId: 'work', reservationId: 'reservation', version: 2, defaultsRevision: digest(styles),
    targets: [{ kind: 'cover', platform: 'douyin', orientation: 'vertical' }], fonts, rendererIdentity, styles };
  const input = { schemaVersion: 1, mode: 'final', outputRoot, snapshot: { ...snapshot, sha256: digest(snapshot) },
    source: { path, kind: 'image', sha256: createHash('sha256').update(bytes).digest('hex') },
    content: { title: 'Local cover test', subtitle: 'T23' }, runtime: h.runtime };
  await writeFile(join(outputRoot, 'snapshot.json'), canonical(input.snapshot), { flag: 'wx', mode: 0o600 });
  const stop = new AbortController();
  const record = join(h.root, 'members', h.ownerKey, 'writer-records', digest({ ownerKey: h.ownerKey, operationId: snapshot.operationId, kind: 'settings' }));
  await mkdir(join(h.root, 'members', h.ownerKey), { recursive: true, mode: 0o700 });
  const intent = { task: h.task, targets: snapshot.targets, styles, fonts, rendererIdentity, source: input.source, content: input.content, runtime: input.runtime };
  const requestDigest = digest(intent);
  const render = onWriterResult => h.host.render(input, { signal: stop.signal, requestDigest,
    beforeFreeze: async () => {}, assertCurrent: async () => {}, onWriterResult,
    freeze: async () => writeFile(join(outputRoot, 'host-request.json'), canonical(input), { flag: 'wx', mode: 0o600 }),
  });
  return { ...h, input, stop, outputRoot, record, render, intent, requestDigest };
}

async function verifyStoppedCard(f, evidence) {
  const snapshot=f.input.snapshot;
  const payload={code:'RENDER_CANCELLED'};
  if(evidence) {
    const {renderFailure,mediaStages}=evidence.details;
    const snapshotBytes=await readFile(join(f.outputRoot,'snapshot.json'));
    payload.mediaFailure={outputRoot:f.outputRoot,snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',
      file_sha256:createHash('sha256').update(snapshotBytes).digest('hex')},
      requestSha256:renderFailure.requestSha256,requestFileSha256:renderFailure.requestFileSha256,
      failure:{...renderFailure,evidence:{...renderFailure.evidence,path:basename(renderFailure.evidence.path)}},
      stages:mediaStages.map(stage=>({...stage,evidence:{...stage.evidence,path:basename(stage.evidence.path)}}))};
  }
  const bindings={root:join(f.root,'works'),captureOwner:()=>f.host.captureOwner(),session:()=>f.session.header};
  const store=new VideoWorkStore(join(bindings.root,'video-works'));
  await store.update(f.ownerKey,()=>{},state=>{
    state.works[snapshot.workId]={workId:snapshot.workId,displayId:snapshot.displayId,title:'T23',cwd:f.root,task:f.task,
      grants:{[f.task.sessionId]:{enabled:true,revision:1}},versions:[{version:snapshot.version,kind:'repair',status:'PROCESSING',
        operationId:snapshot.operationId,reservationId:snapshot.reservationId,requestDigest:f.requestDigest,snapshot:f.intent,
        artifacts:[],diagnostics:[],publishing:[]}]};
  });
  const open=()=>createVideoWorks({getBindings:()=>bindings,workspaceRoot:f.root,sessionQuery:{listSessions:async()=>[f.session.header],
    readSession:async()=>({session:f.session.header,events:[],inheritedEventCount:0})}});
  const caller={sessionId:f.task.sessionId};
  const service=open();
  const event={eventId:'stop-render',operationId:snapshot.operationId,workId:snapshot.workId,version:snapshot.version,
    requestDigest:f.requestDigest,kind:'failed',at:new Date().toISOString(),payload};
  try {await service.ingestExecution(event,caller);} finally {await service.close();}
  for(let reopen=0;reopen<2;reopen++) {
    const cold=open();
    try {
      const card=await cold.call({action:'detail',workId:snapshot.workId,version:snapshot.version,
        ownerEpoch:f.host.captureOwner().ownerEpoch,projection:'basic'},caller);
      assert.equal(card.work.status,'FAILED');
      assert.ok(card.work.diagnostics.items.some(item=>item.code==='RENDER_CANCELLED'));
      assert.equal(Boolean(card.work.outcome.partialMedia?.files?.length),Boolean(evidence));
      assert.deepEqual(card.work.delivery.artifacts,[]);
      assert.deepEqual(card.work.publishing.items,[]);
    } finally {await cold.close();}
  }
}

test('rendering stop signals an actually spawned and accepted settings writer', { timeout: 30000 }, async t => {
  const f = await renderInput(t);
  await f.host.prepareExecution(f.input, { signal: f.stop.signal });
  let settled = false;
  const active = f.render().then(() => null, error => error).finally(() => { settled = true; });
  try {
    const deadline = Date.now() + 10000;
    while (!settled && Date.now() < deadline) {
      const accepted = await stat(join(f.record, 'accepted.json')).then(() => true, error => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
      if (accepted) break;
      await delay(2);
    }
    assert.equal(settled, false, (settled && String(await active)) || 'writer settled before cancellation');
    assert.ok(await stat(join(f.record, 'accepted.json')), 'stop must follow acceptance by the live writer');
    await delay(15);
    assert.equal(settled, false, (settled && String(await active)) || 'writer settled during its acceptance callback');
    f.stop.abort(Object.assign(new Error('RENDER_CANCELLED'), { code: 'RENDER_CANCELLED' }));
    assert.equal((await active)?.code, 'RENDER_CANCELLED');
    const processResult = JSON.parse(await readFile(join(f.outputRoot, 'process.json'), 'utf8'));
    t.diagnostic(JSON.stringify({ error: processResult.error, signal: processResult.signal,
      ready: processResult.ready?.completed, group: processResult.processControl.groupState }));
    assert.equal(processResult.processControl.groupState, 'ABSENT');
    assert.equal(processResult.processControl.directChildReaped, true);
    assert.equal(processResult.ready.completed, true);
    await assert.rejects(stat(join(f.record, 'artifacts-accepted.json')), { code: 'ENOENT' });
    await verifyStoppedCard(f);
  } finally {
    f.stop.abort();
    await active;
    f.host.releaseExecution(f.input);
    await f.host.finishRun(f.root, f.outputRoot);
  }
});

for (const boundary of ['files written', 'before registration']) {
  test(`stop at ${boundary} retains the real writer output without writing a manifest`, { timeout: 30000 }, async t => {
    const f = await renderInput(t);
    await f.host.prepareExecution(f.input, { signal: f.stop.signal });
    const cancel = () => f.stop.abort(Object.assign(new Error('RENDER_CANCELLED'), { code: 'RENDER_CANCELLED' }));
    try {
      if (boundary === 'files written') {
        let reached = false;
        await assert.rejects(f.render(() => { reached = true; cancel(); }), { code: 'RENDER_CANCELLED' });
        assert.equal(reached, true);
        await assert.rejects(stat(join(f.record, 'artifacts-request.json')), { code: 'ENOENT' });
        const requestBytes=await readFile(join(f.outputRoot,'render-request.json'));
        const request=JSON.parse(requestBytes);
        const workerFailure={status:'FAILED_NOT_ACCEPTED',code:'RENDER_CANCELLED',message:'Worker observed stop',stage:'render',
          snapshotId:request.snapshot.id,snapshotSha256:request.snapshot.sha256,requestSha256:request.requestSha256,
          requestFileSha256:createHash('sha256').update(requestBytes).digest('hex')};
        await writeFile(join(f.outputRoot,'render-failure.json'),JSON.stringify(workerFailure,null,2),{flag:'wx'});
      } else {
        const rendered = await f.render();
        assert.equal(rendered.status, 'RENDERED_LOCAL');
        assert.ok(await stat(join(f.record, 'artifacts-accepted.json')));
        cancel();
        await assert.rejects(f.host.finalizeArtifactPublication(f.input, {
          signal: f.stop.signal, assertCurrent: async () => {},
        }), { code: 'RENDER_CANCELLED' });
        await assert.rejects(stat(join(f.record, 'manifest-plan.json')), { code: 'ENOENT' });
      }
      const stopped = await f.host.retainStoppedRender(f.input, f.host.captureOwner());
      assert.equal(stopped.details.renderFailure.code, 'RENDER_CANCELLED');
      assert.equal(stopped.details.renderFailure.stage,boundary==='files written'?'render':'registration');
      assert.ok(stopped.details.mediaStages.some(stage => stage.artifacts.some(file => file.kind === 'cover')));
      await verifyStoppedCard(f,stopped);
      const result = JSON.parse(await readFile(join(f.outputRoot, 'render-result.json'), 'utf8'));
      assert.equal(result.snapshotId, f.input.snapshot.id);
      assert.ok(result.artifacts.some(file => file.kind === 'cover'));
      for (const file of result.artifacts) {
        const actual = await readFile(join(f.outputRoot, file.path));
        assert.equal(createHash('sha256').update(actual).digest('hex'), file.sha256);
      }
      await assert.rejects(stat(join(f.outputRoot, 'manifest.json')), { code: 'ENOENT' });
    } finally {
      f.host.releaseExecution(f.input);
      await f.host.finishRun(f.root, f.outputRoot);
    }
  });
}

test('pre-dispatch stop through the real Host releases its reservation and never starts the writer', async t => {
  const f = await renderInput(t);
  await f.host.prepareExecution(f.input, { signal: f.stop.signal });
  f.stop.abort(Object.assign(new Error('RENDER_CANCELLED'), { code: 'RENDER_CANCELLED' }));
  await assert.rejects(f.render(), { code: 'RENDER_CANCELLED' });
  f.host.releaseExecution(f.input);
  await f.host.prepareExecution(f.input, { signal: new AbortController().signal });
  f.host.releaseExecution(f.input);
  await f.host.finishRun(f.root, f.outputRoot);
  const marker = join(f.outputRoot, 'host-writer-status.json');
  await assert.rejects(stat(marker), { code: 'ENOENT' }, 'a pre-dispatch stop must not record a writer status marker');
  const recordRoot = join(f.root, 'members', f.ownerKey, 'writer-records');
  await assert.rejects(stat(recordRoot), { code: 'ENOENT' }, 'a pre-dispatch stop must not create a writer record');
  await assert.rejects(f.host.finishRun(f.root, join(f.root, 'media-output', 'run-absent')), { code: 'OUTPUT_NOT_OWNED' });
  await verifyStoppedCard(f);
});

// ---------- sliced unit corroboration ----------
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + 1);
  assert.ok(start >= 0 && end > start, startMarker);
  return source.slice(start, end);
}
const prepareExecution = slice('    async prepareExecution(', '    releaseExecution(');
const releaseExecution = slice('    releaseExecution(', '    async capabilities(');
const finishRun = slice('    async finishRun(', '\n  });');

function unitHost(overrides = {}) {
  const renderBudgets = new Map();
  const runs = new Map();
  const writes = [];
  const finished = [];
  const context = {
    join, performance,
    config: { root: '/member-settings' },
    captureOwner: () => ({ accountOwner: 'owner', assertCurrent() {} }),
    digest: value => value,
    fail: code => { throw Object.assign(Error(code), { code }); },
    error: code => Object.assign(Error(code), { code }),
    renderBudgets, runs,
    mediaBudgets: new Map(), writers: new Set(), sourceDimensions: new Map(),
    allDiskPlans: () => [],
    estimateRenderBudget: () => ({ budgetMs: 60000 }),
    estimateMediaDisk: () => ({ destinations: [] }),
    checkMediaDisk: async () => ({ ok: true }),
    prepareVideoSettings: async () => ({ diskInputs: {} }),
    diskSettlementAuthority: () => ({ signal: new AbortController().signal, check: async () => {} }),
    lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    realpath: async path => path,
    writeFile: async (path, body) => { writes.push({ path, body }); },
    ...overrides,
  };
  const api = vm.runInNewContext('({' + prepareExecution + releaseExecution + finishRun + '})', context);
  return { api, renderBudgets, runs, writes, finished };
}

function reservedUnitRun() {
  const h = unitHost();
  const outputRoot = '/member-settings/media-output/run-original';
  h.runs.set(outputRoot, {
    cwd: '/member-settings', writers: new Set(), finishing: false, writerTree: 'NOT_STARTED',
    host: { assertOwned() {}, finish(root) { h.finished.push(root); } },
  });
  const input = { mode: 'final', outputRoot, source: { kind: 'image', path: '/src.png', sha256: 'a'.repeat(64) },
    snapshot: { id: 'snapshot-original', sha256: 'b'.repeat(64) } };
  return { ...h, input, outputRoot, cwd: '/member-settings' };
}

test('unit: a pre-dispatch reservation converges its budget and finishes the run', async () => {
  const h = reservedUnitRun();
  await h.api.prepareExecution(h.input, { signal: new AbortController().signal });
  assert.equal(h.renderBudgets.size, 1);
  assert.equal(h.renderBudgets.get(h.outputRoot).writerTree, 'NOT_STARTED');
  h.api.releaseExecution(h.input);
  assert.equal(h.renderBudgets.size, 0, 'a pre-dispatch stop must converge its budget');
  await h.api.finishRun(h.cwd, h.outputRoot);
  assert.deepEqual(h.finished, [h.outputRoot]);
  assert.deepEqual(h.writes, []);
});

test('unit: a dispatched writer keeps its reservation and records the unproven writer tree', async () => {
  const h = reservedUnitRun();
  await h.api.prepareExecution(h.input, { signal: new AbortController().signal });
  // onProcess updates the run and the budget together; mirror that real signal.
  h.renderBudgets.get(h.outputRoot).writerTree = 'NOT_PROVEN';
  h.runs.get(h.outputRoot).writerTree = 'NOT_PROVEN';
  h.api.releaseExecution(h.input);
  assert.equal(h.renderBudgets.size, 1, 'an unproven writer tree must never be released as unstarted');
  await h.api.finishRun(h.cwd, h.outputRoot);
  assert.deepEqual(h.finished, []);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].path, join(h.outputRoot, 'host-writer-status.json'));
  const status = JSON.parse(h.writes[0].body);
  assert.deepEqual([status.writerTree, status.cleanup, status.tmp], ['NOT_PROVEN', 'NOT_PROVEN', 'RETAINED']);
});

test('unit: releasing a foreign input never touches another reservation', async () => {
  const h = reservedUnitRun();
  await h.api.prepareExecution(h.input, { signal: new AbortController().signal });
  h.api.releaseExecution({ ...h.input, outputRoot: '/member-settings/media-output/run-other' });
  assert.equal(h.renderBudgets.size, 1);
});
