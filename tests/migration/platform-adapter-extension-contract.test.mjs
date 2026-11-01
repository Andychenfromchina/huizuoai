import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// A trusted, installed fourth entry in this isolated test worker only. The
// production registry stays unchanged. Only the external site's driver is fake;
// registry expansion, transport, persistent transitions and write guards are real.
const registryUrl = new URL('../../app/input/packages/dsh-platform-publish/lib/platform-registry.js', import.meta.url).href;
registerHooks({load(url, context, next) {
  const loaded = next(url, context);
  if (url !== registryUrl) return loaded;
  const source = Buffer.from(loaded.source).toString(), anchor = 'export const PLATFORM_REGISTRY = Object.freeze({';
  assert.equal(source.split(anchor).length, 2);
  return {...loaded, source: source.replace(anchor, anchor + `
    fixture_site: Object.freeze({origin:'https://fixture.invalid',managementPath:'/works',
      coverRoles:Object.freeze(['portrait_3_4']),submitControlClickLimit:1,
      publicationModes:publicImmediate,copyLimits:copyLimits({title:OPEN}),
      loadDriver:async options=>options.session.fixtureDriver}),`)};
}});
const {PLATFORMS} = await import('../../app/input/packages/dsh-platform-publish/lib/platform-registry.js');
const {createCdpPlatformAdapter} = await import('../../app/input/packages/dsh-platform-publish/lib/adapters/index.js');
const {createPublishTaskStateStore, guardAdapterWithTaskState, absorbPlatformResult} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js');

test('offline installed adapter sample reuses shared transport, persisted stages and no-repeat guards', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'huizuo-adapter-contract-')));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const calls = {upload:0, resume:0, submit:0, read:0};
  const driver = {
    async upload() {calls.upload++; return {status:'UPLOADED'};},
    async resumeCompose() {calls.resume++; return {status:'FORM_FILLED'};},
    async submit() {calls.submit++; throw Object.assign(new Error('lost reply'), {code:'FIXTURE_TIMEOUT'});},
    async readCreator() {calls.read++; return {status:'SUBMITTED'};},
  };
  const transport = createCdpPlatformAdapter({session:{fixtureDriver:driver, async close() {}}});
  t.after(() => transport.close());
  assert.deepEqual(transport.platforms, PLATFORMS);assert.ok(PLATFORMS.includes('fixture_site'));
  const task = {taskId:'a'.repeat(64), intentId:'a'.repeat(64), platform:'fixture_site',
    work:{package_id:'offline-work',video_sha256:'b'.repeat(64)},authorization:{kind:'TEST'},
    async composeState() {return calls.resume ? 'FORM_FILLED' : 'UPLOADED';}};
  let store = createPublishTaskStateStore({hostStateRoot:root});
  let adapter = guardAdapterWithTaskState(transport, store, async () => task);
  const request = {platform:task.platform,origin:'https://fixture.invalid'};
  await adapter.upload(request);assert.equal((await store.get(task.taskId,task.platform)).state,'UPLOADED');
  await adapter.resumeCompose(request);assert.equal((await store.get(task.taskId,task.platform)).state,'FORM_FILLED');
  await assert.rejects(adapter.submit(request), {code:'FIXTURE_TIMEOUT'});
  assert.equal((await store.get(task.taskId,task.platform)).state,'UNKNOWN_AFTER_SUBMIT');
  // Reopen the original journal as after a restart; neither upload nor submit
  // may run again. A read-only observation can settle that same original task.
  store = createPublishTaskStateStore({hostStateRoot:root});
  adapter = guardAdapterWithTaskState(transport, store, async () => task);
  await assert.rejects(adapter.upload(request));await assert.rejects(adapter.submit(request));
  const observed = await adapter.readCreator(request);
  await absorbPlatformResult(store,task.taskId,task.platform,observed);
  assert.equal((await store.get(task.taskId,task.platform)).state,'SUBMITTED');
  assert.deepEqual(calls,{upload:1,resume:1,submit:1,read:1});
  await assert.rejects(transport.upload({...request,platform:'unregistered'}),{code:'PLATFORM_ADAPTER_INVALID'});
});
