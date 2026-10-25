import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
registerHooks({ resolve(s, c, next) {
  const paths = {
    '@deepseek-ai/dsh-atomic-write': '../../core/packages/util/atomic-write/lib/index.js',
    '@baishang-ai/dsh-media-runtime-darwin-arm64': '../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',
  };
  return paths[s] ? { url: new URL(paths[s], import.meta.url).href, shortCircuit: true } : next(s, c);
} });
const { VideoWorkStore, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const { ArkBridgeError, canonicalDigest } = await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
const { readPreparationFile } = await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const { validateProviderBinding } = await import('../../app/input/packages/dsh-ark-generation/lib/provider-config.js');

// Invoke the complete current private function, with its original store/service
// and file readers. This exposes no product API and does not start the daemon.
const source = readFileSync(new URL('../../app/input/packages/dsh-ark-generation/lib/index.js', import.meta.url), 'utf8');
const start = source.indexOf('  async function runDurableCollection(');
const end = source.indexOf('  async function assertDurablePlanCurrent(', start);
assert(start >= 0 && end > start);
const collectionFactory = new Function('captureCharacterScope', 'captureWorks', 'canonicalDigest', 'ArkBridgeError',
  'readPreparationFile', 'workspaceRoot', 'validateProviderBinding', 'generationContracts', 'withPreparationScope',
  'characterOperations', source.slice(start, end) + '\nreturn runDurableCollection;');

async function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'g2-collection-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const owner = { platformOrigin: 'https://collection.invalid', memberId: 'member' }, ownerKey = digest(owner);
  assert.equal(canonicalDigest(owner), ownerKey);
  let revoked = false, liveSessionReads = 0, operations = 0;
  const check = () => { if (revoked) throw new ArkBridgeError('MEMBER_CHANGED', 'fixture owner changed', 409); };
  const provider = { schemaVersion: 1, configId: 'legacy-ark', revision: 'legacy', kind: 'volcengine-ark',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', endpointId: null, credentialRef: 'ARK_API_KEY' };
  // Inert stored request facts: no credential lookup, submission or media read.
  writeFileSync(join(cwd, 'job.json'), JSON.stringify({ settings: { model: provider.model }, provider_binding: provider }));
  const jobSha256 = readPreparationFile(cwd, 'job.json').sha256;
  const executionBinding = { schemaVersion: 2, jobPath: 'job.json', jobSha256, jobDigest: 'a'.repeat(64),
    jobId: 'original-job', version: 'V1', requestId: 'original-request', taskId: 'original-provider-task', providerBinding: provider };
  const bindings = { root: join(cwd, 'private'), captureOwner: () => ({ accountOwner: owner, ownerEpoch: 'epoch', assertCurrent: check }),
    session() { liveSessionReads++; throw Error('no live session is required for original collection'); } };
  const store = new VideoWorkStore(join(bindings.root, 'video-works'));
  await store.update(ownerKey, check, state => {
    state.works.work = { workId: 'work', displayId: 'work-1', task: { sessionId: 'original-session', taskId: 'original-task' }, cwd,
      grants: {}, versions: [{ version: 1, kind: 'generate', status: 'PROCESSING', operationId: 'original-operation',
        reservationId: 'original-reservation', requestDigest: 'b'.repeat(64), artifacts: [], executionBinding }] };
    state.operations[digest('original-operation')] = { workId: 'work', version: 1, digest: 'b'.repeat(64) };
  });
  const service = createVideoWorks({ getBindings: () => bindings, workspaceRoot: cwd });
  t.after(() => service.close());
  const parent = { captured: { accountOwner: owner }, assertCurrent: check };
  const run = collectionFactory(() => parent, () => ({ works: service, check }), canonicalDigest, ArkBridgeError,
    readPreparationFile, cwd, validateProviderBinding, undefined, () => { throw Error('unexpected preparation branch'); }, new AsyncLocalStorage());
  const record = { ownerKey, taskId: executionBinding.taskId, jobId: executionBinding.jobId, jobDigest: executionBinding.jobDigest,
    requestId: executionBinding.requestId, requestIntent: { original: true }, binding: { workId: 'work', version: 'V1',
      sessionId: 'original-session', taskId: 'original-task', sourceRoot: cwd, operationId: 'original-operation',
      reservationId: 'original-reservation', jobPath: 'job.json', jobSha256 } };
  const controller = new AbortController(), control = { signal: controller.signal, assertCurrent: check };
  const ledger = await store.path(ownerKey, false), before = readFileSync(ledger);
  return { record, control, controller, cwd, revoke: () => { revoked = true; },
    run: () => run(record, control, async () => { operations++; return { taskId: record.taskId, status: 'UNKNOWN' }; }),
    unchanged(expectedOperations) { assert.equal(operations, expectedOperations); assert.equal(liveSessionReads, 0); assert.deepEqual(readFileSync(ledger), before); } };
}

test('F16 original collection refuses only-session and only-source-root mismatches before collection', async t => {
  for (const field of ['sessionId', 'sourceRoot']) await t.test(field, async t => {
    const f = await fixture(t);
    f.record.binding[field] = field === 'sessionId' ? 'other-session' : join(f.cwd, 'other-source');
    await assert.rejects(f.run(), { code: 'PREPARATION_BINDING_DRIFT' });
    f.unchanged(0);
  });
});

test('F16 exact stored identity collects without a live session and preserves owner, request, file and abort guards', async t => {
  for (const mode of ['exact', 'owner', 'request', 'job-bytes', 'abort']) await t.test(mode, async t => {
    const f = await fixture(t);
    if (mode === 'owner') f.revoke();
    if (mode === 'request') f.record.requestId = 'other-request';
    if (mode === 'job-bytes') writeFileSync(join(f.cwd, 'job.json'), readFileSync(join(f.cwd, 'job.json'), 'utf8') + '\n');
    if (mode === 'abort') f.controller.abort(new Error('original cancellation'));
    if (mode === 'exact') assert.deepEqual(await f.run(), { taskId: 'original-provider-task', status: 'UNKNOWN' });
    else await assert.rejects(f.run(), mode === 'abort' ? /original cancellation/ : { code: mode === 'owner' ? 'MEMBER_CHANGED' : 'PREPARATION_BINDING_DRIFT' });
    f.unchanged(mode === 'exact' ? 1 : 0);
  });
});
