import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createVideoProviderStore } from '../lib/provider-config.js';
import { createVideoProviderRoute } from '../lib/provider-route.js';

const flash = 'doubao-seedance-2-5-flash-261115';
const standard = 'doubao-seedance-2-5-260628';
const kind = 'volcengine-ark';

// Settings GET/POST use the registered Host route. Only the outer HTTP transport,
// native credential store and private completion receipt source are substitutes.
async function settings(t, initialOwner = { platformOrigin: 'https://qa.invalid', memberId: 'A' }) {
  const directory = await mkdtemp(join(tmpdir(), 'a03-host-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const writes = new Map();
  let owner, receipt, store, handle;
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected provider request'); });
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  function reopen(memberId) {
    owner = { platformOrigin: initialOwner.platformOrigin, memberId };
    store = createVideoProviderStore({
      path: join(directory, 'providers.json'),
      captureOwner() {
        const current = owner;
        return { accountOwner: current, assertCurrent: () => assert.equal(current, owner) };
      },
      describeCredential: async ref => ({
        configured: writes.get(ref)?.accountOwner.memberId === owner.memberId, writable: true, source: 'os-secure',
      }),
      queryCredentialWrite: async ref => writes.get(ref),
      readVerification: async () => receipt,
    });
    handle = createVideoProviderRoute(store);
  }
  reopen(initialOwner.memberId);
  async function request(body, expectedStatus = 200) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    Object.assign(req, {
      method: body ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
    });
    let status, response;
    await handle(req, { writeHead(code) { status = code; }, end(data) { response = JSON.parse(data); } });
    assert.equal(status, expectedStatus, response?.error?.code);
    return response;
  }
  async function save(fields) {
    const operationId = randomUUID();
    const expectedRevision = (await request()).revision;
    const started = await request({ ...fields, expectedRevision, operationId });
    if (started.pending.requiresWrite) {
      const ref = started.pending.credentialRef;
      const permit = await store.authorizeCredentialRef(ref, 'write', undefined, operationId);
      writes.set(ref, { ...permit, status: 'confirmed' });
    }
    await request({ action: 'activate', operationId, expectedRevision: started.revision });
    return (await request()).providers.find(p => p.id === started.pending.configId);
  }
  async function proof(binding, overrides = {}) {
    const operationId = randomUUID();
    receipt = { accountOwner: owner, configId: binding.configId, revision: binding.revision,
      credentialRef: binding.credentialRef, modelId: binding.model, verificationKind: 'model-call',
      operationId, verifiedAt: 17, status: 'passed', ...overrides };
    return store.recordVerification({ binding, operationId, verificationKind: 'model-call' });
  }
  return { directory, reopen, request, save, proof, get store() { return store; } };
}

function currentProof(profile, model) {
  return profile.verification.filter(v => v.modelId === model && v.status === 'passed' &&
    v.connectionMatched === true && v.credentialRef === profile.credentialRef && v.endpointId === profile.endpointId);
}

test('A03 public settings bind exact Flash and reject unconfirmed, forged and mismatched model evidence', async t => {
  const h = await settings(t);
  const initial = await h.request();
  assert.ok(initial.availableModels?.includes(flash), 'Flash must be in the Host catalog');
  let profile = await h.save({ action: 'create', kind, name: 'Flash QA', model: flash });
  const id = profile.id;
  assert.equal(profile.credential.configured, true);
  assert.deepEqual(profile.verification.filter(p => p.modelId === flash), [{ modelId: flash, status: 'unverified' }]);
  const exact = await h.store.select(id, flash);
  assert.equal(exact.model, flash);
  assert.equal(exact.endpointId, null);
  await assert.rejects(h.store.recordVerification({
    binding: exact, verificationKind: 'model-call', operationId: randomUUID(),
  }), { code: 'VERIFICATION_UNCONFIRMED' });
  for (const wrong of [{ accountOwner: { platformOrigin: 'https://qa.invalid', memberId: 'B' } },
    { credentialRef: 'other' }, { revision: 'other' }, { modelId: standard }, { operationId: 'other' }]) {
    await assert.rejects(h.proof(exact, wrong), { code: 'VERIFICATION_UNCONFIRMED' });
  }
  const forged = await h.request({ action: 'recordVerification', binding: exact, status: 'passed' }, 422);
  assert.equal(forged.ok, false);
  assert.deepEqual(currentProof((await h.request()).providers[0], flash), []);
  await h.proof(exact);
  h.reopen('A');
  profile = (await h.request()).providers[0];
  assert.equal(currentProof(profile, flash).length, 1);
  assert.deepEqual(currentProof(profile, standard), []);

  const update = patch => h.save({ action: 'update', id, name: 'Changed', model: flash, rotateCredential: false, ...patch });
  profile = await update({ flashPreset: { ...profile.flashPreset, count: 2 } });
  assert.equal(currentProof(profile, flash).length, 1);
  profile = await update({ endpointId: 'ep-qa-flash' });
  assert.deepEqual(currentProof(profile, flash), []);
  const ep = await h.store.select(id, flash);
  assert.equal(ep.endpointId, 'ep-qa-flash');
  assert.equal(ep.model, flash);
  await assert.rejects(h.proof({ ...ep, endpointId: 'ep-different' }), { code: 'BINDING_NOT_FOUND' });
  await h.proof(ep);
  await assert.rejects(h.store.select(id, standard), { code: 'MODEL_MISMATCH' });
  const denial = await h.request({ action: 'update', id, name: 'Wrong', model: standard,
    endpointId: ep.endpointId, rotateCredential: false, expectedRevision: (await h.request()).revision,
    operationId: randomUUID() }, 409);
  assert.equal(denial.error.code, 'MODEL_MISMATCH');
  assert.equal((await h.request()).providers[0].model, flash);
});

test('A03 reload and key rotation keep evidence within its member, ref and connection', async t => {
  const h = await settings(t);
  const fields = { action: 'create', name: 'Same display name', kind, model: flash, endpointId: 'ep-shared-name' };
  const a = await h.save(fields);
  await h.proof(await h.store.select(a.id, flash));
  h.reopen('B');
  assert.deepEqual((await h.request()).providers, []);
  await assert.rejects(h.store.select(a.id, flash), { code: 'CONFIG_NOT_OWNED' });
  const b = await h.save(fields);
  assert.notEqual(b.credentialRef, a.credentialRef);
  assert.deepEqual(currentProof(b, flash), []);
  h.reopen('A');
  assert.deepEqual((await h.request()).providers.map(p => p.id), [a.id]);
  assert.equal(currentProof((await h.request()).providers[0], flash).length, 1);
  const rotated = await h.save({ action: 'update', id: a.id, name: a.name, model: flash,
    endpointId: a.endpointId, rotateCredential: true });
  assert.notEqual(rotated.credentialRef, a.credentialRef);
  h.reopen('A');
  const reopened = (await h.request()).providers[0];
  assert.equal(reopened.credentialRef, rotated.credentialRef);
  assert.equal(reopened.credential.configured, true);
  assert.deepEqual(currentProof(reopened, flash), []);
  assert.deepEqual(reopened.verification.filter(v => v.modelId === flash), [{ modelId: flash, status: 'unverified' }]);
});

test('Host task reservation uses the changed catalog default despite the saved generation style', async t => {
  const { VideoSettingsEngine } = await import('../../../../../packages/settings/video-settings/lib/types/engine.js');
  const { classicGeneration } = await import('../../../../../packages/settings/video-settings/src/editing.js');
  const { appBindings } = await import('../../../../../tests/migration/one-sentence-prd-r4-r1-app-fixture.mjs');
  const { readinessFixture } = await import('../../../../../tests/migration/one-sentence-prd-r4-r1-readiness-fixture.mjs');
  const { OWNER, SESSION: sessionId } = await import('../../../../../tests/migration/helpers/pipeline-fake-host.mjs');
  const { buildTaskSettingsSnapshot, sha256, taskSettingsAccessor } = await import('../../../../agent-host/lib/task-settings.mjs');
  const { createCharacterStore } = await import('../../dsh-character-settings/lib/role-store.js');
  const { generationSettingsCapabilities } = await import('../lib/prepare.js');
  const f = readinessFixture(t);
  const h = await settings(t, OWNER);
  const old = await h.save({ action: 'create', kind, name: 'Seedance 2.0', model: 'doubao-seedance-2-0-260128' });
  const next = await h.save({ action: 'create', kind, name: 'Flash', model: flash });
  const setDefault = async id => h.request({ action: 'set-default', id,
    expectedRevision: (await h.request()).revision });
  const legacyCatalog = JSON.parse(await readFile(join(h.directory, 'providers.json'), 'utf8'));
  assert.equal(legacyCatalog.schemaVersion, 1);
  assert.equal(Object.hasOwn(legacyCatalog, 'defaultsByOwner'), false);
  assert.equal((await h.request()).defaultConfigId, null);
  const captured = h.store.capture();
  const caller = { sessionId };
  const session = { id: sessionId, cwd: h.directory, accountOwner: captured.accountOwner };
  let checkedBinding;
  const services = {
    arkProviderConfigs: {
      read: h.store.read, resolveActiveSelection: h.store.resolveActiveSelection, resolveBinding: h.store.resolveSelection,
      async describeBinding(selection, owner) {
        checkedBinding = await h.store.resolveSelection(selection, owner);
        return h.store.describeBinding(checkedBinding, owner);
      },
    },
    characterSettings: createCharacterStore(join(h.directory, 'roles.json'), { requireOwner: true }),
    arkGenerationSettings: { capabilities: generationSettingsCapabilities },
  };
  for (const [name, value] of Object.entries(services)) f.host.services.set(name, value);
  const bindings = appBindings(f);
  let reservation;
  const stop = Error('stop before external generation');
  const engine = new VideoSettingsEngine({
    root: join(h.directory, 'settings'), captureOwner: () => captured,
    session: id => id === sessionId ? session : undefined,
    taskHistory: async task => {
      if (task.taskId === 'drift' || task.taskId === 'first-default') await setDefault(old.id);
      return { exists: false };
    },
    resolveGenerationSelection: bindings.resolveGenerationSelection, assertContentReadPath: () => {},
    reserveExecution: async request => { reservation = request; throw stop; },
    ingestExecution: assert.fail, prepareGeneration: assert.fail,
  });
  t.after(() => engine.close());
  const identity = engine.identity();
  await engine.store.update(identity.ownerKey, identity.check, state => {
    state.styles.generation = { ...classicGeneration(), provider: { configId: old.id, revision: old.revision, model: standard } };
  });
  const basePromptPath = join(h.directory, 'prompt.txt');
  await writeFile(basePromptPath, '春天的庭院');
  const prepare = (taskId, source, rawText = '生成庭院视频') => engine.prepareGeneration({
    ...source, task: { sessionId, taskId }, operationId: taskId, basePromptPath, topic: '庭院',
  }, caller, { readHuman: () => ({ rawText }) });
  async function reserve(...args) {
    await assert.rejects(prepare(...args), error => error === stop);
    return reservation;
  }
  const previous = await reserve('previous', { selection: {} });
  assert.deepEqual(previous.snapshot.draft.plan.provider, {
    configId: old.id, revision: old.revision, model: standard, endpointId: null,
  });
  await assert.rejects(prepare('first-default', { selection: {} }), { code: 'PROVIDER_SELECTION_CHANGED' });
  assert.equal(reservation, previous);
  assert.equal((await h.request()).defaultConfigId, old.id);
  const firstDefault = await reserve('after-first-default', { selection: {} });
  assert.deepEqual(firstDefault.snapshot.draft.plan.provider, { ...previous.snapshot.draft.plan.provider, model: old.model });
  await setDefault(next.id);
  const automatic = await reserve('automatic', { selection: {} });
  assert.deepEqual(automatic.snapshot.draft.plan.provider, {
    configId: next.id, revision: next.revision, model: flash, endpointId: null,
  });
  const explicit = await reserve('explicit', { selection: {} }, '用 Seedance 2.5 标准版生成庭院视频');
  assert.deepEqual(explicit.snapshot.draft.plan.provider, { ...automatic.snapshot.draft.plan.provider, model: standard });
  const reopened = await reserve('previous', { settingsDraft: previous.identities.settingsDraft });
  assert.deepEqual(reopened.snapshot.draft.plan.provider, previous.snapshot.draft.plan.provider);
  const styles = (await engine.store.read(identity.ownerKey, identity.check)).styles;
  const card = (taskId, provider, savedStyles = styles) => {
    const plan = { ...classicGeneration(), provider };
    const snapshot = buildTaskSettingsSnapshot({
      task: { sessionId, taskId }, capturedBy: 'seedance_generate', ownerKey: identity.ownerKey,
      read: { styles: savedStyles, defaultsRevision: sha256(savedStyles) },
      planSource: { kind: 'video-card', ref: { workId: 'qa-work', revision: sha256(plan), plan } },
    });
    return taskSettingsAccessor().run(snapshot, () => prepare(taskId, { selection: provider ? { model: provider.model } : {} }));
  };
  const selectedCard = explicit.snapshot.draft.plan.provider;
  const mismatch = { code: 'WORK_PLAN_PROVIDER_UNSUPPORTED' };
  const third = await h.save({ action: 'create', kind, name: 'Other standard', model: standard });
  await assert.rejects(card('other-config', { ...selectedCard, configId: third.id, revision: third.revision }), mismatch);
  await assert.rejects(card('other-revision', { ...selectedCard, revision: old.revision }), mismatch);
  await assert.rejects(card('other-endpoint', { ...selectedCard, endpointId: 'ep-other' }), mismatch);
  assert.equal(reservation, reopened);
  const noSavedProvider = { ...styles, generation: { ...styles.generation, provider: null } };
  await assert.rejects(card('implicit-card', null, noSavedProvider), error => error === stop);
  assert.deepEqual(reservation.snapshot.draft.plan.provider, automatic.snapshot.draft.plan.provider);
  await assert.rejects(card('matching-card', selectedCard), error => error === stop);
  assert.deepEqual(reservation.snapshot.draft.plan.provider, selectedCard);
  const originalA = await h.store.select(old.id, standard);
  assert.notEqual(checkedBinding.credentialRef, originalA.credentialRef);
  await assert.rejects(card('original-card', previous.snapshot.draft.plan.provider), error => error === stop);
  assert.deepEqual(reservation.snapshot.draft.plan.provider, previous.snapshot.draft.plan.provider);
  assert.deepEqual(checkedBinding, originalA);
  const matchingReservation = reservation;
  const rotated = await h.save({ action: 'update', id: old.id, name: old.name, model: old.model, rotateCredential: true });
  assert.notEqual(rotated.credentialRef, originalA.credentialRef);
  await assert.rejects(card('rotated-card', previous.snapshot.draft.plan.provider), { code: 'BINDING_NOT_FOUND' });
  assert.equal(reservation, matchingReservation);
  await assert.rejects(prepare('drift', { selection: {} }), { code: 'PROVIDER_SELECTION_CHANGED' });
  assert.equal(reservation, matchingReservation);
});
