import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Execute the shipped plugin's private implementation, not the reference UI.
// All reads/images below are controlled fakes: no Host, accounts or network.
const client = readFileSync(new URL('../../../app/input/packages/dsh-character-settings/lib/client.js', import.meta.url), 'utf8');
const slice = (start, end) => client.slice(client.indexOf(start), client.indexOf(end));
const bindings = slice('    const publicBinding =', '    const normalizeRoleText =');
const preview = slice('    function safePreview(', '    const builtinReference =');
const paging = slice('    function usePublicPage(', '    Object.assign(zh, { filledPending:');
const HASH = 'a'.repeat(64), PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVx8AAAAASUVORK5CYII=', 'base64');
const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { for (let i = 0; i < 6; i++) await tick(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const ref = assetId => ({ kind: 'avatar', assetId, usage: 'image', catalogVersion: HASH });
// Dimension mutations are parser fixtures, never represented as real decoded media.
function builtin(input, width = 1, height = 1) {
  const bytes = Buffer.from(PNG); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return { ...input, status: 'AVAILABLE', source: 'BUNDLED_ARK_PUBLIC', mimeType: 'image/png', bytes: bytes.length, sha256: HASH, base64: bytes.toString('base64') };
}
function hooks() {
  const slots = []; let cursor = 0, effects = [];
  const effect = (fn, deps) => {
    const at = cursor++, old = slots[at];
    if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) effects.push(() => { old?.cleanup?.(); slots[at] = { deps, cleanup: fn() }; });
  };
  const React = {
    createContext(value) { return { value }; }, useContext(context) { return context.value; },
    useState(initial) { const at = cursor++; slots[at] ??= { value: typeof initial === 'function' ? initial() : initial }; return [slots[at].value, next => { slots[at].value = typeof next === 'function' ? next(slots[at].value) : next; }]; },
    useRef(value) { const at = cursor++; return slots[at] ??= { current: value }; },
    useLayoutEffect: effect, useEffect: effect
  };
  return { React, render(fn) { cursor = 0; effects = []; return fn(); }, commit() { const pending = effects; effects = []; pending.forEach(fn => fn()); }, cleanup() { slots.forEach(slot => slot.cleanup?.()); } };
}
function fixture({ read = async (_view, input) => builtin(input), autoDecode = true } = {}) {
  const state = { reads: [], images: [], urls: new Map(), revoked: [], observers: [], maxUrls: 0, decoding: 0, maxDecoding: 0 };
  const hook = hooks();
  const url = {
    createObjectURL(blob) { const key = `blob:test-${state.images.length}-${state.revoked.length}-${state.urls.size}`; state.urls.set(key, blob); state.maxUrls = Math.max(state.maxUrls, state.urls.size); return key; },
    revokeObjectURL(key) { state.revoked.push(key); state.urls.delete(key); }
  };
  class FakeImage {
    constructor() { this.gate = deferred(); state.images.push(this); }
    set src(value) {
      this.value = value;
      Promise.resolve().then(async () => {
        if (state.urls.has(value)) { const bytes = new DataView(await state.urls.get(value).arrayBuffer()); this.naturalWidth = bytes.getUint32(16); this.naturalHeight = bytes.getUint32(20); }
        else { this.naturalWidth = 192; this.naturalHeight = 256; }
        this.onload?.();
      });
    }
    decode() { state.decoding++; state.maxDecoding = Math.max(state.maxDecoding, state.decoding); if (autoDecode) this.gate.resolve(); return this.gate.promise.finally(() => state.decoding--); }
    removeAttribute() { this.value = ''; }
  }
  class Observer {
    constructor(callback, options) { this.callback = callback; this.options = options; this.disconnected = false; state.observers.push(this); }
    observe(node) { this.node = node; }
    disconnect() { this.disconnected = true; }
    enter(inside) { this.callback([{ isIntersecting: inside }]); }
  }
  const trackedRead = async (view, input) => { state.reads.push({ view, input }); return read(view, input); };
  const constructorURL = function(value, base) { return new URL(value, base); }; Object.assign(constructorURL, url);
  const api = new Function('React', 'h', 'publicRead', 'Image', 'URL', 'window', 'IntersectionObserver',
    `${bindings}\nconst normalizeRoleText = value => value.normalize('NFKC').trim();\n${preview}\n${paging}\nreturn { createPublicPreviewPool, publicPreviewPool, PublicImage, usePublicPage, previewPngBudget };`)(
    hook.React, (type, props, ...children) => ({ type, props: props ?? {}, children }), trackedRead, FakeImage,
    constructorURL, { location: { href: 'https://local.invalid/', origin: 'https://local.invalid' } }, Observer);
  return { ...api, hook, state };
}

test('one physical pool holds old-owner reads and slow decode until settlement, always at most four', async () => {
  const gates = new Map();
  const f = fixture({ autoDecode: false, read: async (_view, input) => { const gate = deferred(); gates.set(input.assetId, gate); await gate.promise; return builtin(input); } });
  const pool = f.createPublicPreviewPool(), handles = [];
  const request = (owner, id) => { const handle = pool.request(`${owner}:${id}`, 'builtin-preview', ref(id), 1, () => {}); handles.push(handle); return handle; };
  const old = [0,1,2,3].map(i => request('A', `old${i}`));
  old.forEach(handle => handle.release());
  [0,1,2,3].forEach(i => request('B', `new${i}`));
  await flush(); assert.equal(pool.stats().active, 4); assert.equal(f.state.reads.length, 4); assert.equal(pool.stats().queued, 4);
  [0,1,2,3].forEach(i => gates.get(`old${i}`).resolve()); await flush();
  assert.equal(pool.stats().active, 4); assert.equal(f.state.reads.length, 8);
  [0,1,2,3].forEach(i => gates.get(`new${i}`).resolve()); await flush();
  assert.equal(f.state.decoding, 4); assert.equal(pool.stats().active, 4);
  request('B', 'fifth'); await flush(); assert.equal(f.state.reads.length, 8, 'URL delivery cannot free the decode slot');
  handles.slice(4).forEach(handle => handle.release()); await flush();
  assert.equal(pool.stats().active, 4, 'abandoned decoder remains physically active');
  f.state.images.forEach(image => image.gate.resolve()); await flush();
  assert.deepEqual(pool.stats(), { active: 0, entries: 0, bytes: 0, queued: 0 }); assert.equal(f.state.urls.size, 0);
});

test('queued same identity deduplicates and detail promotes above other visible work', async () => {
  const gates = [], order = [];
  const f = fixture({ read: async (_view, input) => { if (input.assetId.startsWith('block')) { const gate = deferred(); gates.push(gate); await gate.promise; } else order.push(input.assetId); return builtin(input); } });
  const pool = f.createPublicPreviewPool(), handles = [0,1,2,3].map(i => pool.request(`block${i}`, 'builtin-preview', ref(`block${i}`), 1, () => {}));
  handles.push(pool.request('selected', 'builtin-preview', ref('selected'), 1, () => {}));
  handles.push(pool.request('other', 'builtin-preview', ref('other'), 2, () => {}));
  handles.push(pool.request('selected', 'builtin-preview', ref('selected'), 3, () => {}));
  handles[0].release(); gates[0].resolve(); await flush();
  assert.equal(order[0], 'selected'); assert.equal(f.state.reads.filter(row => row.input.assetId === 'selected').length, 1);
  handles.forEach(handle => handle.release()); gates.forEach(gate => gate.resolve()); await flush(); assert.equal(pool.stats().active, 0);
});

test('64 cache entries includes mounted users, release admits waiting work and every Blob is reclaimed', async () => {
  const f = fixture(), pool = f.createPublicPreviewPool(), handles = [];
  for (let i = 0; i < 65; i++) { handles.push(pool.request(`image${i}`, 'builtin-preview', ref(`image${i}`), 1, () => {})); await flush(); assert.ok(pool.stats().entries <= 64); assert.ok(pool.stats().bytes <= 32 * 1024 * 1024); }
  assert.equal(pool.stats().entries, 64); assert.equal(pool.stats().queued, 1); assert.equal(f.state.urls.size, 64);
  handles[0].release(); await flush(); assert.equal(pool.stats().queued, 0); assert.equal(pool.stats().entries, 64);
  handles.forEach(handle => handle.release()); await flush(); assert.equal(f.state.urls.size, 0); assert.equal(pool.stats().bytes, 0); assert.equal(f.state.maxUrls, 64);
});

test('encoded plus RGBA bytes are bounded before decoding; growing reads defer without deadlock', async () => {
  const f = fixture({ read: async (_view, input) => builtin(input, 1536, 1536) }), pool = f.createPublicPreviewPool();
  const ready = [], handles = [0,1,2,3].map(i => pool.request(`large${i}`, 'builtin-preview', ref(`large${i}`), 1, url => { if (url) ready.push(i); }));
  await flush(); assert.ok(ready.length > 0); assert.ok(pool.stats().bytes <= 32 * 1024 * 1024); assert.ok(pool.stats().queued > 0);
  for (let round = 0; round < 4; round++) { ready.splice(0).forEach(i => handles[i].release()); await flush(); assert.ok(pool.stats().bytes <= 32 * 1024 * 1024); }
  assert.equal(f.state.urls.size, 0); assert.equal(pool.stats().active, 0); assert.equal(pool.stats().queued, 0);
  const oversized = fixture({ read: async (_view, input) => builtin(input, 4096, 4096) }), second = oversized.createPublicPreviewPool();
  second.request('oversized', 'builtin-preview', ref('oversized'), 3, () => {}); await flush();
  assert.equal(oversized.state.images.length, 0, 'oversized dimensions rejected before browser decode'); assert.equal(oversized.state.urls.size, 0);
});

test('invalid builtin or resource responses never become URLs; valid local previews remain pin-bound', async () => {
  const f = fixture({ read: async (_view, input) => ({ ...builtin(input), catalogVersion: 'b'.repeat(64) }) }), pool = f.createPublicPreviewPool();
  pool.request('wrong-version', 'builtin-preview', ref('wrong-version'), 1, () => {}); await flush(); assert.equal(f.state.urls.size, 0); assert.equal(f.state.images.length, 0);
  const input = { rootId: 'root', revision: HASH, assetId: 'local', contentSha256: HASH };
  const local = fixture({ read: async (_view, value) => ({ ...builtin(value), source: 'LOCAL_RESOURCE_ROOT', contentSha256: HASH, width: 1, height: 1 }) });
  const localPool = local.createPublicPreviewPool(), handle = localPool.request('local', 'resource-preview', input, 1, () => {});
  await flush(); assert.equal(local.state.urls.size, 1); assert.equal(local.state.reads[0].view, 'resource-preview'); handle.release();
  const unsafe = fixture({ read: async (_view, value) => ({ ...builtin(value), source: 'LOCAL_RESOURCE_ROOT', contentSha256: HASH, url: 'https://outside.invalid/image.png' }) });
  unsafe.createPublicPreviewPool().request('unsafe', 'resource-preview', input, 1, () => {}); await flush(); assert.equal(unsafe.state.images.length, 0);
});

test('legacy controlled remote URLs remain usable and decode sequentially within remaining budget', async () => {
  const binding = { configId: 'test', revision: '1', credentialRef: 'TEST_ONLY' }, scope = { owner: 'test' };
  const f = fixture({ autoDecode: false, read: async (_view, input) => ({ ...input, status: 'AVAILABLE', url: `https://controlled.invalid/${input.assetId}.png` }) });
  const pool = f.createPublicPreviewPool(), input = assetId => ({ kind: 'avatar', assetId, usage: 'image', binding, scope });
  const first = pool.request('remote1', 'public-preview', input('remote1'), 1, () => {}), second = pool.request('remote2', 'public-preview', input('remote2'), 1, () => {});
  await flush(); assert.equal(f.state.images.length, 1); assert.equal(pool.stats().bytes, 32 * 1024 * 1024);
  f.state.images[0].gate.resolve(); await flush(); assert.equal(f.state.images.length, 2); assert.equal(pool.stats().bytes, 32 * 1024 * 1024);
  f.state.images[1].gate.resolve(); await flush(); assert.equal(pool.stats().entries, 2); assert.equal(pool.stats().bytes, 2 * 192 * 256 * 4);
  first.release(); second.release(); assert.equal(pool.stats().bytes, 0);
});

test('identity render is blank before effects; new intersection is required and exiting prefetch releases', async () => {
  const f = fixture(), props = { reference: ref('old'), source: 'BUNDLED_ARK_PUBLIC', catalogVersion: HASH, active: true, previewScope: 'A', t: value => value };
  const render = value => { const node = f.hook.render(() => f.PublicImage(value)); node.props.ref.current = { closest() { return null; } }; return node; };
  let node = render(props); f.hook.commit(); assert.equal(f.state.reads.length, 0);
  f.state.observers[0].enter(true); f.state.observers[1].enter(true); await flush(); node = render(props); f.hook.commit(); assert.equal(node.children[0].type, 'img');
  const next = { ...props, reference: ref('new'), previewScope: 'B' };
  node = render(next); assert.equal(node.children[0].type, 'span', 'first new identity render must not hold old URL'); f.hook.commit(); await flush();
  assert.equal(f.state.reads.length, 1, 'old visible=true cannot request the new identity'); assert.equal(f.state.urls.size, 0);
  f.state.observers[2].enter(true); f.state.observers[3].enter(true); await flush(); node = render(next); f.hook.commit(); assert.equal(node.children[0].type, 'img');
  f.state.observers[2].enter(false); f.state.observers[3].enter(false); await flush(); node = render(next); f.hook.commit(); assert.equal(node.children[0].type, 'span'); assert.equal(f.state.urls.size, 0);
  f.hook.cleanup(); assert.deepEqual(f.publicPreviewPool.stats(), { active: 0, entries: 0, bytes: 0, queued: 0 });
});

test('page owner switch immediately hides old results and rejects late old-owner completion', async () => {
  const gates = [], selection = { configId: 'test', revision: '1', credentialRef: 'TEST_ONLY', scope: { owner: 'test' } };
  const f = fixture({ read: async (_view, input) => { const gate = deferred(); gates.push({ gate, input }); await gate.promise; return { ...input, status: 'AVAILABLE', items: [{ groupId: `group-${gates.indexOf(gates.find(row => row.input === input))}`, images: [] }], nextCursor: null, hasMore: false }; } });
  const render = owner => f.hook.render(() => f.usePublicPage('avatar', selection, true, 'REMOTE', owner));
  render('A'); f.hook.commit(); gates[0].gate.resolve(); await flush(); let page = render('A'); f.hook.commit(); assert.equal(page.page.items.length, 1);
  page = render('B'); assert.deepEqual(page.page.items, []); f.hook.commit(); await flush(); assert.equal(gates.length, 2);
  page = render('C'); assert.deepEqual(page.page.items, []); f.hook.commit(); await flush(); assert.equal(gates.length, 3);
  gates[2].gate.resolve(); await flush(); page = render('C'); f.hook.commit(); assert.equal(page.page.items[0].groupId, 'group-2');
  gates[1].gate.resolve(); await flush(); page = render('C'); f.hook.commit(); assert.equal(page.page.items[0].groupId, 'group-2'); f.hook.cleanup();
});

test('read and decode failures release their slots and Blob reservations', async () => {
  const failedRead = fixture({ read: async () => { throw new Error('TEST_READ_FAILED'); } }), readPool = failedRead.createPublicPreviewPool();
  readPool.request('read-failure', 'builtin-preview', ref('read-failure'), 1, () => {}); await flush();
  assert.deepEqual(readPool.stats(), { active: 0, entries: 0, bytes: 0, queued: 0 }); assert.equal(failedRead.state.images.length, 0);
  const failedDecode = fixture({ autoDecode: false }), decodePool = failedDecode.createPublicPreviewPool();
  [0,1,2,3].forEach(i => decodePool.request(`decode-failure${i}`, 'builtin-preview', ref(`decode-failure${i}`), 1, () => {}));
  await flush(); assert.equal(decodePool.stats().active, 4); assert.equal(failedDecode.state.urls.size, 4);
  failedDecode.state.images.forEach(image => image.gate.reject(new Error('TEST_DECODE_FAILED'))); await flush();
  assert.deepEqual(decodePool.stats(), { active: 0, entries: 0, bytes: 0, queued: 0 }); assert.equal(failedDecode.state.urls.size, 0);
});

test('ten logical browsing rounds release every controlled Blob, including unvisited queued work', async () => {
  const f = fixture(), pool = f.createPublicPreviewPool(), trajectory = [];
  for (let round = 0; round < 10; round++) {
    const handles = Array.from({ length: 24 }, (_, i) => pool.request(`round${round}-${i}`, 'builtin-preview', ref(`round${round}-${i}`), 1, () => {}));
    await flush();
    const loaded = pool.stats(); assert.equal(loaded.entries, 24); assert.equal(loaded.active, 0); assert.ok(loaded.bytes <= 32 * 1024 * 1024);
    handles.forEach(handle => handle.release()); await flush();
    trajectory.push({ round: round + 1, loadedEntries: loaded.entries, loadedBytes: loaded.bytes, released: pool.stats() });
    assert.equal(f.state.urls.size, 0); assert.deepEqual(pool.stats(), { active: 0, entries: 0, bytes: 0, queued: 0 });
  }
  assert.equal(f.state.revoked.length, 240); assert.equal(f.state.maxUrls, 24);
  console.log('PREVIEW_LOGIC_10_ROUNDS ' + JSON.stringify(trajectory));
});
