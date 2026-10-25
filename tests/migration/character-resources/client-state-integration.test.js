import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { assetSource } from './fixture-helpers.mjs';
import { webcrypto } from 'node:crypto';

// Run the shipping ModuleLoader client, with a minimal hook runner for deterministic state races.
// This is component logic evidence; Electron, OS picker and browser layout are separate acceptance.
async function client(fetchImpl) {
  let current, api;
  const React = {
    Fragment: 'fragment',
    createElement(type, props, ...children) { return { type, props: { ...props, children: children.flat(Infinity) } }; },
    createContext(value) { return { value, Provider: 'provider' }; },
    useContext(context) { return context.value; },
    useId() { return 'test-id'; },
    useState(initial) {
      const h = current, i = h.index++;
      if (!(i in h.slots)) h.slots[i] = typeof initial === 'function' ? initial() : initial;
      return [h.slots[i], value => { if (h.unmounted) h.lateUpdates++; h.slots[i] = typeof value === 'function' ? value(h.slots[i]) : value; h.dirty = true; }];
    },
    useRef(initial) { const h = current, i = h.index++; return h.slots[i] ??= { current: initial }; },
    useMemo(factory, deps) {
      const h = current, i = h.index++, old = h.slots[i];
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) h.slots[i] = { value: factory(), deps };
      return h.slots[i].value;
    },
    useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
    useEffect(effect, deps) {
      const h = current, i = h.index++, old = h.slots[i];
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) {
        h.effects.push(() => { old?.cleanup?.(); h.slots[i] = { deps, cleanup: effect() }; });
      }
    }
  };
  React.useLayoutEffect = React.useEffect;
  const store = value => ({ getSnapshot: () => value, set: next => { value = next; }, subscribe: () => () => {} });
  const context = { fetch: fetchImpl, crypto: webcrypto, URL, URLSearchParams, TextEncoder, AbortController, AbortSignal,
    Blob, Uint8Array, setTimeout, clearTimeout, atob, btoa, Error,
    window: { addEventListener() {}, removeEventListener() {}, confirm: () => true, alert() {},
      __ModuleLoader__: { load({ factory }) { api = factory(name => name === 'react' ? React : { createSnapshotStore: store }); } } } };
  const code = await readFile(new URL('../../../app/input/packages/dsh-character-settings/lib/client.js', import.meta.url), 'utf8');
  vm.runInNewContext(code.replace('exports.apply = apply;', 'Object.assign(exports, { CharacterPage, DramaPage, PublicRoleWizard, ResourcePanel, createResourceClient, BuiltinRoleSummary, blankDraft, publicKey }); exports.apply = apply;'), context);
  function runner(component, props) {
    const h = { props, slots: [], effects: [], index: 0, dirty: true, tree: null, lateUpdates: 0, unmounted: false };
    h.render = () => {
      let turns = 0;
      do {
        h.dirty = false; h.index = 0; current = h; h.tree = component(h.props); current = null;
        h.effects.splice(0).forEach(effect => effect()); assert.ok(++turns < 30, 'hook render settles');
      } while (h.dirty);
      return h.tree;
    };
    h.flush = async () => { for (let n = 0; n < 24; n++) { await Promise.resolve(); if (h.dirty && !h.unmounted) h.render(); } };
    h.unmount = () => { h.unmounted = true; h.slots.forEach(slot => slot?.cleanup?.()); };
    h.render(); return h;
  }
  return { ...api, runner };
}
const all = node => node && typeof node === 'object' ? [node, ...(node.props?.children ?? []).flatMap(all)] : [];
const text = node => node && typeof node === 'object' ? (node.props?.children ?? []).map(text).join('') : node == null || node === false ? '' : String(node);
const node = (h, predicate) => { const value = all(h.tree).find(predicate); assert.ok(value, 'requested element exists'); return value; };
const button = (h, label) => node(h, value => value.type === 'button' && text(value) === label);
const component = (h, name) => node(h, value => value.type?.name === name);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const json = value => ({ ok: true, status: 200, json: async () => value });
const ownerA = { allowed: true, ownerKey: 'member-a', generation: 1 };
const ownerB = { allowed: true, ownerKey: 'member-b', generation: 2 };
const root = { rootId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', revision: 'a'.repeat(64), groupCount: 1, assetCount: 1 };
const capabilities = { localCatalog: true, nativePickerAvailable: true, persistentCache: true, cacheOperationReceipts: true, extensionPackSourceConnected: false };
function resourceReads(view, input, receipt) {
  return { 'resource-capabilities': capabilities, 'resource-summary': root,
    'resource-cache': { quotaMiB: 512, occupiedBytes: 128, usedBytes: 64, reclaimableBytes: 64, unknownScopeBytes: 0 },
    'resource-packs': { items: [] }, 'resource-list': { items: [], total: 0, facets: {}, nextCursor: null },
    'resource-operation': receipt?.(input) }[view];
}

test('resource transport uses only the existing route, rejects changed owner and discards a late picker response', async () => {
  const pending = deferred(), calls = []; let access = ownerA;
  const api = await client(async (url, options) => { calls.push({ url, options }); return pending.promise; });
  const bridge = api.createResourceClient(() => access);
  const operationId = webcrypto.randomUUID();
  const result = bridge.mutate(ownerA, 'root-start', { action: 'register', operationId });
  access = ownerB;
  pending.resolve(json({ ok: true, data: { operationId, state: 'RUNNING' } }));
  await assert.rejects(result, /MEMBER_CHANGED/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/baishang/characters');
  assert.deepEqual(JSON.parse(calls[0].options.body), { resourceAction: 'root-start', input: { action: 'register', operationId } });
  await assert.rejects(bridge.read(ownerA, 'resource-summary', {}), /MEMBER_CHANGED/);
  assert.equal(calls.length, 1, 'stale owner cannot start a second request');
});

test('pending scan cancellation and UNKNOWN stay locked across remount, only original operation is queried', async () => {
  const api = await client(() => { throw Error('unexpected transport'); });
  const session = {}, writes = [], queries = []; let state = 'UNKNOWN';
  const bridge = {
    read: async (_owner, view, input) => { queries.push({ view, input }); return resourceReads(view, input, data => ({ operationId: data.operationId, state })); },
    mutate: async (_owner, name, input) => { writes.push({ name, input }); return { operationId: input.operationId, state: name === 'root-cancel' ? 'CANCEL_REQUESTED' : 'RUNNING' }; }
  };
  const props = { resourceClient: bridge, owner: ownerA, roleSession: session, active: true, t: key => key };
  let h = api.runner(api.ResourcePanel, props); await h.flush();
  const staleScan = button(h, 'resourceRescan').props.onClick;
  staleScan(); await h.flush(); staleScan(); await h.flush();
  assert.equal(writes.length, 1, 'stale callback cannot repeat a pending operation');
  button(h, 'resourceCancel').props.onClick(); await h.flush();
  assert.equal(writes.length, 2); assert.equal(writes[1].input.operationId, writes[0].input.operationId);
  assert.equal(button(h, 'resourceCancelling').props.disabled, true);
  h.unmount(); h = api.runner(api.ResourcePanel, props); await h.flush();
  assert.equal(button(h, 'resourceRescan').props.disabled, true);
  button(h, 'resourceCheck').props.onClick(); await h.flush();
  assert.equal(button(h, 'resourceRescan').props.disabled, true, 'UNKNOWN cannot unlock a scan');
  assert.equal(writes.length, 2);
  assert.equal(queries.find(row => row.view === 'resource-operation').input.operationId, writes[0].input.operationId);
  state = 'COMPLETED'; button(h, 'resourceCheck').props.onClick(); await h.flush();
  assert.equal(button(h, 'resourceRescan').props.disabled, false);
  h.unmount();
});

test('cache transport error retains UUID; read failure and missing mutation method never enable write buttons', async () => {
  const api = await client(() => { throw Error('unexpected transport'); });
  let writes = 0;
  const bridge = { read: async (_owner, view, input) => {
    if (view === 'resource-cache-operation') throw Error('READ_FAILED');
    return resourceReads(view, input);
  }, mutate: async () => { writes++; throw Error('NETWORK_TIMEOUT'); } };
  const session = {}, h = api.runner(api.ResourcePanel, { resourceClient: bridge, owner: ownerA, roleSession: session, active: true, t: key => key });
  await h.flush(); const staleClear = button(h, 'resourceClear').props.onClick; staleClear(); await h.flush();
  const operationId = session.resourceOperations.cache.operationId;
  staleClear(); button(h, 'resourceCheck').props.onClick(); await h.flush();
  assert.equal(writes, 1); assert.equal(session.resourceOperations.cache.operationId, operationId);
  assert.equal(button(h, 'resourceClear').props.disabled, true); h.unmount();
  const missing = api.runner(api.ResourcePanel, { resourceClient: { read: bridge.read }, owner: ownerA, active: true, t: key => key });
  await missing.flush();
  for (const label of ['resourceConnect', 'resourceRescan', 'resourceRelocate', 'resourceDisconnect', 'resourceSetQuota', 'resourceClear', 'resourceInstall'])
    assert.equal(button(missing, label).props.disabled, true, label);
  assert.equal(button(missing, 'reload').props.disabled, false, 'missing write does not disable reads');
  missing.unmount();
});

test('native picker remains disabled independently of connected rescan and cache', async () => {
  const api = await client(() => { throw Error('unexpected transport'); });
  const h = api.runner(api.ResourcePanel, { resourceClient: { read: async (_owner, view, input) =>
    view === 'resource-capabilities' ? { ...capabilities, nativePickerAvailable: false } : resourceReads(view, input), mutate: async () => {} },
    owner: ownerA, roleSession: {}, active: true, t: key => key });
  await h.flush();
  assert.equal(button(h, 'resourceConnect').props.disabled, true);
  assert.equal(button(h, 'resourceRelocate').props.disabled, true);
  assert.equal(button(h, 'resourceRescan').props.disabled, false);
  assert.equal(button(h, 'resourceClear').props.disabled, false);
  h.unmount();
});

test('owner-keyed root immediately selects B session, while late A catalog does not update an unmounted page', async () => {
  const pending = deferred();
  const api = await client(async url => url.includes('video-providers') ? json({ ok: true, revision: 'video', providers: [] }) : pending.promise);
  const sessions = new Map([['member-a', { pendingRole: { editor: { draft: { name: 'A private' } } } }], ['member-b', {}]]);
  const treeA = api.DramaPage({ t: value => value, useMemberAccess: () => ownerA, getRoleSession: key => sessions.get(key) });
  const treeB = api.DramaPage({ t: value => value, useMemberAccess: () => ownerB, getRoleSession: key => sessions.get(key) });
  assert.notEqual(treeA.props.children[0].props.key, treeB.props.children[0].props.key);
  assert.equal(treeB.props.children[0].props.roleSession.pendingRole, undefined);
  assert.notEqual(treeA.props.value, treeB.props.value);
  const h = api.runner(api.CharacterPage, { t: value => value, active: true, openSection() {}, roleSession: {} });
  await h.flush(); h.unmount();
  pending.resolve(json({ ok: true, revision: 'late-a', config: { characters: [{ id: 'a', name: 'A private' }] } }));
  await h.flush(); assert.equal(h.lateUpdates, 0);
});

test('original role save survives UNKNOWN and panel remount without duplicate create; confirmed readback unlocks it', async () => {
  let posts = 0, reads = [], outcome = 'UNKNOWN', submitted;
  const catalog = { ok: true, revision: 'r1', config: { characters: [] } };
  const api = await client(async (url, options) => {
    if (url.includes('video-providers')) return json({ ok: true, revision: 'video', providers: [] });
    if (options.method === 'POST') { posts++; submitted = JSON.parse(options.body); throw Error('lost response'); }
    if (url.includes('operationId=')) {
      const id = new URL(url, 'http://localhost').searchParams.get('operationId'); reads.push(id);
      const { operationId, ...body } = submitted;
      const digest = Array.from(new Uint8Array(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(api.publicKey(body))))).map(value => value.toString(16).padStart(2, '0')).join('');
      return json({ ok: true, revision: 'r2', config: { characters: [{ id: 'saved', name: 'Test character', updatedAt: 'now', description: '' }] },
        operation: { operationId, state: outcome, action: 'createCharacter', changedId: 'saved', requestDigest: digest } });
    }
    return json(catalog);
  });
  const props = { t: value => value, active: true, openSection() {}, roleSession: {} };
  let h = api.runner(api.CharacterPage, props); await h.flush();
  button(h, 'createRole').props.onClick(); h.render();
  component(h, 'PublicRoleWizard').props.setDraft({ ...api.blankDraft(), name: 'Test character' }); h.render();
  const staleSave = component(h, 'PublicRoleWizard').props.onSave;
  await staleSave(); await h.flush(); await staleSave(); await h.flush();
  assert.equal(posts, 1); assert.equal(component(h, 'PublicRoleWizard').props.unknown, true);
  assert.equal(props.roleSession.pendingRole.body.operationId, submitted.operationId);
  h.unmount(); h = api.runner(api.CharacterPage, props); await h.flush();
  assert.equal(component(h, 'PublicRoleWizard').props.draft.name, 'Test character');
  assert.equal(component(h, 'PublicRoleWizard').props.unknown, true);
  await component(h, 'PublicRoleWizard').props.onSave(); await h.flush(); assert.equal(posts, 1);
  await component(h, 'PublicRoleWizard').props.onReadback(); await h.flush();
  assert.equal(reads[0], submitted.operationId); assert.equal(component(h, 'PublicRoleWizard').props.unknown, true);
  outcome = 'CONFIRMED'; await component(h, 'PublicRoleWizard').props.onReadback(); await h.flush();
  assert.equal(props.roleSession.pendingRole, null); assert.equal(posts, 1); assert.equal(reads.length, 2); h.unmount();
});

test('created role overview is bounded to 24 cards and can reach the next page', async () => {
  const characters = Array.from({ length: 80 }, (_, index) => ({ id: 'role-' + index, name: 'Role ' + index, description: '', updatedAt: '1' }));
  const api = await client(async url => json(url.includes('video-providers') ? { ok: true, revision: 'video', providers: [] }
    : { ok: true, revision: 'r1', config: { characters } }));
  const h = api.runner(api.CharacterPage, { t: value => value, active: true, openSection() {}, roleSession: {} }); await h.flush();
  assert.equal(all(h.tree).filter(value => value.props['data-role-card']).length, 24);
  button(h, 'resourceNextPage').props.onClick(); h.render();
  const cards = all(h.tree).filter(value => value.props['data-role-card']);
  assert.equal(cards.length, 24); assert.equal(cards[0].props['data-role-card'], 'role-24'); h.unmount();
});

test('all 80 bundled voice detail branches use their voice image, with separate controlled audio entry', async () => {
  const api = await client(() => { throw Error('rendering voice metadata must not fetch'); });
  const catalog = JSON.parse(await readFile(new URL('catalog.json', assetSource)));
  const voices = catalog.voices ?? catalog.audio ?? catalog.audios;
  assert.ok(Array.isArray(voices), 'catalog voice list exists'); assert.equal(voices.length, 80);
  for (const voice of voices) {
    const h = api.runner(api.BuiltinRoleSummary, { assets: { catalogVersion: catalog.catalogVersion ?? catalog.version, voice },
      active: true, compact: true, t: value => value });
    assert.ok(all(h.tree).some(value => value.props.className === 'bs-role-voice-portrait'));
    assert.equal(component(h, 'PublicImage').props.reference.assetId, voice.assetId);
    assert.ok(all(h.tree).some(value => value.type === 'audio' && value.props.preload === 'none'));
    h.unmount();
  }
});

test('original public wizard pages all 600 portraits and 80 voices with at most 24 cards, retaining selected group images and voices', async () => {
  const catalog = JSON.parse(await readFile(new URL('catalog.json', assetSource)));
  const reference = (kind, assetId, usage) => ({ kind, assetId, usage });
  const rows = {
    avatar: catalog.avatars.map((item, index) => ({ kind: 'avatar', groupId: item.groupId, name: item.name, status: 'AVAILABLE',
      images: Array.from({ length: index === 0 ? 53 : 1 }, (_, image) => {
        const assetId = image === 0 ? item.assetId : item.assetId + '-fixture-' + image;
        return { assetId, status: 'AVAILABLE', previewRef: reference('avatar', assetId, 'image') };
      }) })),
    audio: catalog.audio.map(item => ({ kind: 'audio', assetId: item.assetId, name: item.name, status: 'AVAILABLE',
      previewRef: reference('audio', item.assetId, 'audio'), officialImage: reference('audio', item.assetId, 'image') }))
  };
  const calls = [];
  const api = await client(async url => {
    const query = new URL(url, 'http://localhost').searchParams;
    assert.equal(query.get('view'), 'builtin-assets', 'component metadata test must not fetch previews or generation');
    const input = JSON.parse(query.get('input')); calls.push(input);
    const items = rows[input.kind].filter(item => !input.query || item.name === input.query);
    const offset = Number(input.cursor ?? 0), hasMore = offset + 24 < items.length;
    return json({ ok: true, data: { ...input, source: 'BUNDLED_ARK_PUBLIC', status: 'AVAILABLE', catalogVersion: 'a'.repeat(64),
      items: items.slice(offset, offset + 24), total: items.length, nextCursor: hasMore ? String(offset + 24) : null,
      hasMore, facets: { gender: [], age: [], country: [] } } });
  });
  let h;
  const props = { draft: api.blankDraft(), setDraft(update) { props.draft = typeof update === 'function' ? update(props.draft) : update; h.dirty = true; },
    active: true, busy: false, unknown: false, dirty: false, t: key => key };
  h = api.runner(api.PublicRoleWizard, props); await h.flush();
  const cards = () => all(h.tree).filter(value => value.props['data-public-card']);
  const images = () => all(cards()[0]).filter(value => value.type === 'button' && value.props.className?.startsWith('bs-public-image'));
  assert.equal(cards().length, 24); assert.equal(images().length, 24);
  button(h, 'resourceNextImages').props.onClick(); h.render(); assert.equal(images().length, 24);
  button(h, 'resourceNextImages').props.onClick(); h.render(); assert.equal(images().length, 5);
  images()[0].props.onClick(); h.render(); const selectedAvatar = props.draft.builtinAssets.avatar.assetId;
  assert.equal(selectedAvatar, rows.avatar[0].images[48].assetId);
  button(h, 'resourcePreviousImages').props.onClick(); h.render();
  assert.equal(props.draft.builtinAssets.avatar.assetId, selectedAvatar, 'changing image page retains draft selection');
  const portraitIds = cards().map(value => value.props['data-public-card']);
  for (let index = 1; index < 25; index++) {
    const next = button(h, 'resourceNextPage'); assert.equal(next.props.disabled, false);
    next.props.onClick(); h.render(); await h.flush();
    assert.equal(cards().length, 24); portraitIds.push(...cards().map(value => value.props['data-public-card']));
    assert.equal(props.draft.builtinAssets.avatar.assetId, selectedAvatar);
  }
  assert.deepEqual(portraitIds, rows.avatar.map(item => item.groupId));
  assert.equal(button(h, 'resourceNextPage').props.disabled, true);
  assert.deepEqual(calls.filter(input => input.kind === 'avatar').map(input => input.cursor),
    Array.from({ length: 25 }, (_, index) => index ? String(index * 24) : null));
  button(h, 'publicNextVoice').props.onClick(); h.render(); await h.flush();
  const voiceIds = [];
  for (let index = 0; index < 4; index++) {
    assert.equal(cards().length, index === 3 ? 8 : 24);
    voiceIds.push(...cards().map(value => value.props['data-public-card']));
    assert.ok(cards().every(card => all(card).some(value => value.props.className === 'bs-public-audio-portrait')));
    if (index < 3) { button(h, 'resourceNextPage').props.onClick(); h.render(); await h.flush(); }
  }
  assert.deepEqual(voiceIds, catalog.audio.map(item => item.assetId));
  const finalVoice = cards().at(-1);
  all(finalVoice).find(value => value.type === 'button' && text(value) === 'publicSelect').props.onClick(); h.render();
  const selectedVoice = props.draft.builtinAssets.voice.assetId;
  assert.equal(selectedVoice, catalog.audio.at(-1).assetId);
  button(h, 'publicPreviousPage').props.onClick(); h.render(); await h.flush();
  assert.equal(cards().length, 24); assert.equal(props.draft.builtinAssets.voice.assetId, selectedVoice);
  button(h, 'publicNextInfo').props.onClick(); h.render();
  assert.equal(button(h, 'saveRole').props.disabled, false, 'selected avatar and voice remain saveable');
  button(h, 'publicPrevious').props.onClick(); h.render(); await h.flush();
  assert.equal(cards()[0].props['data-public-card'], catalog.audio[48].assetId, 'step navigation retains catalog page');
  node(h, value => value.type === 'input' && value.props.type === 'search').props.onChange({ target: { value: catalog.audio.at(-1).name } });
  h.render(); await h.flush();
  assert.equal(cards()[0].props['data-public-card'], selectedVoice, 'search resets page and cursor');
  assert.equal(calls.at(-1).cursor, null); assert.equal(props.draft.builtinAssets.voice.assetId, selectedVoice);
  h.unmount();
});

test('A-B-A and same-account remount preserve only original owner pending role, editor and reference image', async () => {
  const operationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', referenceImage = new Blob(['fixture'], { type: 'image/png' });
  const draft = { name: 'A private pending', description: 'draft', aliases: '' };
  const pending = { body: { action: 'createCharacter', operationId }, referenceImage,
    editor: { draft, baseline: {}, selectedId: '__new__', editing: true, creationType: 'public', catalog: { revision: 'a', config: { characters: [] } } } };
  const sessions = new Map([['member-a', { pendingRole: pending }], ['member-b', {}]]);
  const calls = [];
  const api = await client(async (url, options) => {
    calls.push({ url, method: options.method });
    if (url.includes('video-providers')) return json({ ok: true, providers: [], revision: 'providers' });
    if (url.includes('operationId=')) return json({ ok: true, operation: { operationId, state: 'UNKNOWN' } });
    return json({ ok: true, revision: 'latest', config: { characters: [] } });
  });
  Object.assign(draft, { ...api.blankDraft(), ...draft });
  const tree = access => api.DramaPage({ t: value => value, useMemberAccess: () => access, getRoleSession: key => sessions.get(key) });
  const a1 = tree(ownerA), b = tree(ownerB), a2 = tree({ ...ownerA, generation: 3 });
  assert.notEqual(a1.props.children[0].props.key, a2.props.children[0].props.key);
  assert.equal(b.props.children[0].props.roleSession.pendingRole, undefined);
  assert.equal(a2.props.children[0].props.roleSession.pendingRole, pending);
  assert.equal(sessions.get('member-a').pendingRole.referenceImage, referenceImage);
  const h = api.runner(api.CharacterPage, { t: value => value, active: true, openSection() {}, roleSession: sessions.get('member-a') });
  await h.flush();
  const wizard = component(h, 'PublicRoleWizard');
  assert.equal(wizard.props.draft.name, draft.name); assert.equal(wizard.props.unknown, true);
  await wizard.props.onSave(); await h.flush();
  assert.equal(calls.filter(row => row.method === 'POST').length, 0);
  await component(h, 'PublicRoleWizard').props.onReadback(); await h.flush();
  assert.equal(calls.filter(row => row.url.includes('operationId=')).length, 1);
  assert.ok(calls.find(row => row.url.includes('operationId=')).url.includes(operationId));
  assert.equal(sessions.get('member-a').pendingRole.body.operationId, operationId);
  assert.equal(sessions.get('member-a').pendingRole.referenceImage, referenceImage);
  assert.equal(sessions.get('member-b').pendingRole, undefined);
  h.unmount();
});
