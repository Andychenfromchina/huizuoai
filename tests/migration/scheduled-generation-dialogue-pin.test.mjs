// 14:32 incident, fix 1: request.lockedDialogue is accepted only as issued by the bound Host generation post-process.
// Fragment-level: the issuing statement and the verifier are taken from app/video-settings.mjs as written and run with
// controlled owner, binding and task scope. The engine and the two genuine Host paths need the native harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const host = read('app/video-settings.mjs');
const between = (source, start, end) => { const a = source.indexOf(start); assert.notEqual(a, -1, start); return source.slice(a, source.indexOf(end, a) + end.length); };
const helpers = between(host, 'const sorted = ', ".digest('hex');\n");
assert.match(helpers, /const digest = /u);
const issue = between(host, 'if(lockedDialogue&&!localRevision)generationDialogues.set(', '}});');
const verify = between(host, 'async assertGenerationDialogue(request, caller) {', '\n    },').slice(0, -1);

const scopeKey = Symbol.for('huizuo.task-settings.scope.v1');
const als = new AsyncLocalStorage();
if (!globalThis[scopeKey]) Object.defineProperty(globalThis, scopeKey, { value: { schema: 'huizuo-task-settings.v1', current: () => als.getStore() ?? null }, configurable: true });
const inPipeline = (task, fn) => als.run({ task }, fn);

function hostFixture() {
  const state = { owner: { platformOrigin: 'https://p.test', memberId: 'A' }, leaseCurrent: true };
  const build = new Function('createHash', 'state', 'ctx', `${helpers}
    const generationDialogues = new Map();
    const fail = code => { throw Object.assign(new Error(code), { code }); };
    const captureGenerationOwner = () => { const accountOwner = { ...state.owner };
      return { accountOwner, assertCurrent() { if (state.owner.memberId !== accountOwner.memberId) fail('MEMBER_CHANGED'); } }; };
    const lease = { async assertCurrent() { if (!state.leaseCurrent) fail('EXECUTION_BINDING_CHANGED'); } };
    return { restart() { generationDialogues.clear(); }, issued: () => generationDialogues.size,
      prepare({ durableJobId, jobDigest, task, source, dialogue, recovery = false, localRevision = false }) {
        const record = { ownerKey: digest(state.owner) }, bound = { task, authority: lease }, delivery = lease;
        const baseOperation = 'generation-postprocess-' + digest([durableJobId, jobDigest]), operationId = baseOperation + (recovery ? '-recovery-1' : '');
        const lockedDialogue = { path: dialogue.path, sha256: dialogue.sha256 };
        ${issue}
        return { action: 'render', ownerEpoch: 'e1', task, operationId, targets: [{ kind: 'subtitle' }], source, lockedDialogue, content: {} };
      },
      ${verify} };`);
  return { state, ...build(createHash, state, { get: () => undefined }) };
}
const sha = text => createHash('sha256').update(text).digest('hex');
const task = { sessionId: 's1', taskId: 'generation-1' };
const original = { durableJobId: 'job-1', jobDigest: sha('job-1'), task, source: { path: '/ws/out/generated.mp4', sha256: sha('video') },
  dialogue: { path: '/ws/ark/job-1/locked-dialogue.v2.json', sha256: sha('dialogue') } };
const tool = request => ({ sessionId: 's1', tool: { name: 'video_settings_render', args: { request } } });
const rejected = promise => assert.rejects(promise, { code: 'INVALID_REQUEST' });

test('genuine private delivery and genuine Host pipeline tool call both carry the issued pin', async () => {
  const h = hostFixture(), request = h.prepare(original);
  await h.assertGenerationDialogue(request, { sessionId: 's1' });
  await inPipeline({ sessionId: 's1', pipelineId: 'seedance:abc' }, () => h.assertGenerationDialogue(request, tool(request)));
});

test('a generic tool call replaying the same fields is not authority', async () => {
  const h = hostFixture(), request = h.prepare(original);
  await rejected(h.assertGenerationDialogue(request, tool(request)));
  await rejected(inPipeline({ sessionId: 's1', pipelineId: 'produce:abc' }, () => h.assertGenerationDialogue(request, tool(request))));
  await rejected(inPipeline({ sessionId: 's2', pipelineId: 'seedance:abc' }, () => h.assertGenerationDialogue(request, tool(request))));
});

test('another allowed file with its own correct hash, another path, source or task is refused', async () => {
  const h = hostFixture(), request = h.prepare(original), caller = { sessionId: 's1' };
  await rejected(h.assertGenerationDialogue({ ...request, lockedDialogue: { path: '/ws/notes/other.json', sha256: sha('other') } }, caller));
  await rejected(h.assertGenerationDialogue({ ...request, lockedDialogue: { ...request.lockedDialogue, path: '/ws/notes/other.json' } }, caller));
  await rejected(h.assertGenerationDialogue({ ...request, source: { path: '/ws/out/other.mp4', sha256: sha('video') } }, caller));
  await rejected(h.assertGenerationDialogue({ ...request, task: { sessionId: 's1', taskId: 'generation-2' } }, caller));
});

test('another job, another member and a revoked binding are refused', async () => {
  const h = hostFixture(), request = h.prepare(original), caller = { sessionId: 's1' };
  await rejected(h.assertGenerationDialogue({ ...request, operationId: 'generation-postprocess-' + sha('job-2') }, caller));
  h.state.owner = { platformOrigin: 'https://p.test', memberId: 'B' };
  await rejected(h.assertGenerationDialogue(request, caller));
  h.state.owner = { platformOrigin: 'https://p.test', memberId: 'A' };
  await h.assertGenerationDialogue(request, caller);
  h.state.leaseCurrent = false;
  await assert.rejects(h.assertGenerationDialogue(request, caller), { code: 'EXECUTION_BINDING_CHANGED' });
});

test('restart: nothing is accepted until the binding re-derives the pin; the -recovery-1 operation shares it', async () => {
  const h = hostFixture(), request = h.prepare(original), caller = { sessionId: 's1' };
  h.restart();
  await rejected(h.assertGenerationDialogue(request, caller));
  h.prepare(original);
  await h.assertGenerationDialogue(request, caller);
  await h.assertGenerationDialogue({ ...request, operationId: request.operationId + '-recovery-1', selectionPlan: {} }, caller);
  await rejected(h.assertGenerationDialogue({ ...request, operationId: request.operationId + '-recovery-2' }, caller));
});

test('lifetime: an issue ends with its render or its lease, and only its own', async () => {
  const h = hostFixture(), caller = { sessionId: 's1' }, other = { ...original, durableJobId: 'job-2', jobDigest: sha('job-2'),
    task: { sessionId: 's1', taskId: 'generation-2' }, dialogue: { path: '/ws/ark/job-2/locked-dialogue.v2.json', sha256: sha('dialogue-2') } };
  const request = h.prepare(original), inFlight = h.prepare(other);
  assert.equal(h.issued(), 2);
  const release = await h.assertGenerationDialogue(request, caller);
  const otherRelease = await h.assertGenerationDialogue(inFlight, caller);
  release();
  assert.equal(h.issued(), 1, 'the settled render released its own issue only');
  await rejected(h.assertGenerationDialogue(request, caller));
  // The original operation is prepared again (a replay) while the first release is called once more.
  h.prepare(original); release();
  assert.equal(h.issued(), 2, 'a stale release never removes the newer issue');
  await (await h.assertGenerationDialogue(request, caller))();
  otherRelease();
  assert.equal(h.issued(), 0);
  // A lapsed lease ends the issue without a render.
  h.prepare(original); h.state.leaseCurrent = false;
  await assert.rejects(h.assertGenerationDialogue(request, caller), { code: 'EXECUTION_BINDING_CHANGED' });
  assert.equal(h.issued(), 0);
  // A refused replay leaves the genuine issue in place.
  h.state.leaseCurrent = true; h.prepare(original);
  await rejected(h.assertGenerationDialogue({ ...request, lockedDialogue: { path: '/ws/notes/other.json', sha256: sha('other') } }, caller));
  await rejected(h.assertGenerationDialogue(request, tool(request)));
  assert.equal(h.issued(), 1);
});

test('wiring: the engine asks the binding and validates the rest against the unchanged public schema', async () => {
  const engine = read('packages/settings/video-settings/src/engine.ts');
  const at = engine.indexOf('await this.bindings.assertGenerationDialogue(');
  assert.notEqual(at, -1);
  // Private pins are removed only after the check. Ordinary requests must still validate in full.
  const branch = engine.slice(at, engine.indexOf('const expected:', at));
  assert.match(branch, /const \{ lockedDialogue: _issued, \.\.\.rest \} = request\s+validateRequest\(rest, caller\?\.tool\)\s+\} else \{\s+validateRequest\(request, caller\?\.tool\)\s+\}/u);
  assert.equal(branch.slice(0, branch.indexOf('} else {')).includes('validateRequest(request, caller?.tool)'), false);
  assert.match(engine, /releaseDialogue = await this\.bindings\.assertGenerationDialogue\([\s\S]*\} finally \{\n      releaseDialogue\?\.\(\)\n    \}\n  \}\n  private async dispatch\(/u);
  const { videoSettingsRenderParameters } = await import(new URL('packages/settings/video-settings/lib/types/tool-schema.js', root));
  assert.equal(Object.hasOwn(videoSettingsRenderParameters.properties.request.properties, 'lockedDialogue'), false);
  assert.match(read('app/input/packages/dsh-delivery-results/lib/index.js'), /completion\.selectionRequest&&!completion\.selectionRequest\.lockedDialogue\?null/u);
});

test('a local revision cannot issue a generation dialogue pin',async()=>{
  const h = hostFixture(), request = h.prepare({ ...original, localRevision: true });
  assert.equal(h.issued(), 0);
  await rejected(h.assertGenerationDialogue(request, { sessionId: 's1' }));
});
