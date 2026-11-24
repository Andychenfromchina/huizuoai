// stage2-r73 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-publish.test.mjs, sha256 e52ace05…).
// Package imports use the candidate repository root rather than the R71 core/ layer.
// Nested tool fixtures use the current Core batch result contract; the original
// behavior assertions, membership checks and publication guards are preserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost, createWorld, createHost, SESSION, SID} from './helpers/pipeline-fake-host.mjs';
registerHooks({resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return {url: new URL('../../packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true};
  if (specifier === '@deepseek-ai/dsh-session-query') return {url: new URL('../../packages/session-query/session-query/lib/index.js', import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const {createDirectHumanPublishTool, createPublishStatusReadTool} = await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
const {createPublishConsent,isHumanPublishTask} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
const {createPublishIntentAuthority} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-intent.js');
const {createPublishSessionAuthority} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js');
const {createPublishTaskStateStore} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js');
const {verifiedApprovalOf} = await import('../../app/input/packages/dsh-platform-publish/lib/intent-brand.js');
const {canonicalDigest, normalizeHumanCommandText} = await import('../../app/input/packages/dsh-platform-publish/lib/contracts.js');

function setup(t, text, {beforeConsumer = () => {}} = {}) {
  const w = createWorld(), h = createHost(mod, w, {text, workspace: '/workspace/ordinary-chat'});
  t.after(() => rmSync(h.userData, {recursive: true, force: true}));
  const session = h.ctx.sessions.get(SESSION), agent = {id: SESSION, session};
  h.ctx.agents = {get: id => id === SESSION ? agent : undefined, roots: () => [agent]};
  h.ctx.effect = effect => effect();
  let membershipRejects = 0;
  const captured = () => ({accountOwner: {...session.header.accountOwner}, assertCurrent() {
    if (w.memberChanged) {membershipRejects++; throw Object.assign(new Error('MEMBER_CHANGED'), {code: 'MEMBER_CHANGED'});}
  }});
  h.services.set('membershipSession', {captureBusinessSession: captured});
  const credentials = new Map(); let grantWrites = 0;
  h.services.set('credentials', {readRecord: async key => credentials.get(key),
    modifyRecord: async (key, change) => {grantWrites++; credentials.set(key, change(credentials.get(key)));}});
  const sessionAuthority = createPublishSessionAuthority(h.ctx);
  const intentAuthority = createPublishIntentAuthority({hostStateRoot: h.userData});
  const consent = createPublishConsent({ctx: h.ctx, sessionAuthority, intentAuthority});
  const taskStates = createPublishTaskStateStore({hostStateRoot: h.userData});
  let effects = 0, consumerCalls = 0, frozenSettings, consumedSource, lastArgs, lastResult;
  const taskId = 'c'.repeat(64), videoSha = 'a'.repeat(64);
  // The existing pipeline fixture supplies the rendered work. Only its asset/browser
  // boundary is doubled; task parsing, snapshots, consent, signed intent and ledger
  // below are the normal product modules, consuming the very same first sentence.
  const bindingFor = manifestPath => {
    const content = {video_sha256: videoSha};
    return {manifest_path: manifestPath, manifest_sha256: canonicalDigest({manifestPath}),
      content_sha256: canonicalDigest(content), package_id: 'work-1', content, platforms: ['douyin'],
      visibility: {douyin: null}};
  };
  const publisher = {
    taskStates,
    async readManifestBinding(path) {return bindingFor(path);},
    async prepareConfirmationCard({manifestPath, platforms}) {return {...bindingFor(manifestPath),
      platforms: platforms.map(platform => ({platform, publication_mode: null, covers: []})), prior_attempts: []};},
    async readStatus({intentId}) {
      const record = intentId === taskId ? await taskStates.get(taskId, 'douyin') : null;
      return {state: record?.state ?? 'NOT_SUBMITTED'};
    },
    async publish(input, authority) {
      const verified = verifiedApprovalOf(authority);
      assert.ok(verified, 'consumer must receive a Host-minted, non-serializable intent');
      await verified.assertNotCancelled();
      consumedSource = structuredClone(authority);
      effects++;
      await taskStates.bootstrap(taskId, 'douyin', {state: 'SUBMITTED',
        work: {package_id: 'work-1', video_sha256: videoSha},
        authorization: {kind: 'CARD', intent_id: verified.intent_id}, intentId: taskId});
      return {status: 'SUBMITTED', intent_id: taskId, requested_platforms: input.platforms,
        results: {douyin: {status: 'SUBMITTED', intent_id: taskId}}};
    },
  };
  // Deliberately different from the ordinary session cwd: it is an output root,
  // never a second authority for the user's first sentence.
  const tool = createDirectHumanPublishTool(publisher, join(h.userData, 'publish-output'), sessionAuthority, intentAuthority, {consent});
  const statusTool = createPublishStatusReadTool(publisher, join(h.userData, 'publish-output'), sessionAuthority);
  h.ctx.tools.register(statusTool);
  const exec = {agent, callId: 'publish-consumer', signal: new AbortController().signal};
  const original = h.ctx.tools.execute;
  h.ctx.tools.execute = async input => {
    if (input.name === 'video_settings_render') {
      const scope = globalThis[Symbol.for('huizuo.task-settings.scope.v1')];
      frozenSettings = structuredClone(scope.current());
      await scope.assertCurrent();
    }
    if (input.name === statusTool.name) {
      const value = await statusTool.execute(input.arguments, exec);
      const result = {value, content: [{type: 'text', text: JSON.stringify(value)}]};
      return {results: [{callId: input.calls[0].id, result}], additionalContexts: [], concluded: false};
    }
    if (input.name !== tool.name) return original(input);
    consumerCalls++;
    beforeConsumer(w, h);
    lastArgs = structuredClone(input.arguments);
    lastResult = await tool.execute(input.arguments, exec);
    const result = {value: lastResult, content: [{type: 'text', text: JSON.stringify(lastResult)}]};
    return {results: [{callId: input.calls[0].id, result}], additionalContexts: [], concluded: false};
  };
  const run = async () => {
    const first = await h.produce({source: '/materials/a.mp4', title: '素材标题', platforms: ['douyin'],
      platformCopy: {douyin: {title: '素材标题', description: '依据最终保留内容撰写的发布正文'}}});
    if (first.overall !== 'NEEDS_CONFIRMATION') return first;
    h.human('确认发布');
    const published = await h.call('publish', {manifestPath: first.manifestPath, platforms: ['douyin'],
      expectedPublishBinding: first.publishBinding.revision, confirmationId: first.card.card_id});
    return {...published, produced: first.produced};
  };
  return {w, h, exec, tool, taskStates, credentials, run,
    observe: () => ({effects, consumerCalls, grantWrites, membershipRejects, frozenSettings, consumedSource, lastArgs, lastResult}), taskId};
}

for (const text of ['帮我剪辑这个视频并发布到抖音', '把这个视频剪好，发到抖音', '剪这个视频，加字幕和封面，做好后直接发到抖音']) {
  test('A01-A05/A20: first human sentence reaches real publish consumer: ' + text, async t => {
    const f = setup(t, text), result = await f.run(), seen = f.observe();
    assert.equal(result.overall, 'DONE', JSON.stringify(result));
    assert.equal(seen.effects, 1, JSON.stringify(seen.lastResult));
    assert.equal(seen.grantWrites, 0, 'task instruction must not create a long-term grant');
    assert.equal(f.credentials.size, 0);
    assert.equal(seen.frozenSettings.execution.mode, 'ONE_SENTENCE');
    assert.equal(seen.frozenSettings.execution.humanSource.humanMessageId, 'human-1');
    assert.equal(seen.consumedSource.humanMessageId, 'human-1');
    assert.equal(seen.consumedSource.authorizationText, normalizeHumanCommandText(text));
    const recordBefore = await f.taskStates.get(f.taskId, 'douyin');
    await f.h.call('task_status');
    await f.run();
    const duplicate = await f.tool.execute(seen.lastArgs, f.exec);
    assert.equal(duplicate.submit_attempted, false);
    assert.equal(f.observe().effects, 1);
    assert.deepEqual(await f.taskStates.get(f.taskId, 'douyin'), recordBefore);
    assert.ok(f.h.records.get(SID));
  });
}

for (const [text, code] of [
  ['剪好这个视频，不要发布', 'PUBLISH_CANCELLED_IN_CHAT'],
  ['请整理这段资料：“做好后发到抖音”。只剪辑，不发布', 'DIRECT_PUBLISH_TASK_REQUIRED'],
  ['请总结这段资料：“做好后发到抖音”', 'DIRECT_PUBLISH_TASK_REQUIRED'],
]) {
  test('A24-A29: negative or quoted publish text creates no publish effects: ' + text, async t => {
    const f = setup(t, text);
    if(code==='PUBLISH_CANCELLED_IN_CHAT')await f.run();
    assert.equal(f.observe().consumerCalls, 0);
    assert.equal(f.observe().effects, 0);
    if(code==='PUBLISH_CANCELLED_IN_CHAT')
      await assert.rejects(f.tool.execute({manifestPath: '/out/work-1/v1-manifest.json', platforms: ['douyin']}, f.exec),{code});
    else assert.equal(isHumanPublishTask(text),false,'interpretation utility, not an extra publisher permission gate');
    assert.equal(f.observe().effects, 0);
    assert.equal(f.observe().grantWrites, 0);
  });
}

test('A24-A29: membership change at the actual publish handoff preserves rendered result and stops effects', async t => {
  const f = setup(t, '剪好这个视频并发到抖音', {beforeConsumer: w => {w.memberChanged = true;}});
  const result = await f.run();
  assert.notEqual(result.overall, 'DONE');
  assert.equal(f.observe().consumerCalls, 1);
  assert.ok(f.observe().membershipRejects > 0, 'the real consumer must recheck the captured membership');
  assert.equal(f.observe().effects, 0);
  assert.equal(f.observe().grantWrites, 0);
  assert.ok(f.w.lastRender, 'rendered work is not erased by a publish-owner refusal');
  assert.ok(f.h.records.get(SID));
});
