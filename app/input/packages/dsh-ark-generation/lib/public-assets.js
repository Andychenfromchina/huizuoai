import { randomUUID } from 'node:crypto';

const BINDING = ['configId', 'revision', 'credentialRef'];
const SCOPE = ['region', 'project', 'identityRef', 'managementCredentialVersionRef'];
const KINDS = new Set(['avatar', 'audio']);
const STATES = new Set(['ACTIVE', 'PROCESSING', 'FAILED', 'REMOVED', 'UNKNOWN']);
const EMPTY_SCOPE = Object.freeze(Object.fromEntries(SCOPE.map(key => [key, null])));
const MANAGED_REF = /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/;
const TTL_MS = 5 * 60 * 1000, MAX_SESSIONS = 16, MAX_PAGES = 256, MAX_ASSETS = 10000;

export class PublicAssetError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.name = 'PublicAssetError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => { throw new PublicAssetError(code, status); };
const clone = value => structuredClone(value);
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function exact(value, keys, required = keys) {
  if (!plain(value)) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).every(key => typeof key === 'string' && keys.includes(key)
    && descriptors[key].enumerable && 'value' in descriptors[key])
    && required.every(key => Object.hasOwn(descriptors, key));
}
const same = (left, right, keys) => keys.every(key => left?.[key] === right?.[key]);
function text(value, maximum, nullable = false) {
  if (nullable && value == null) return null;
  if (typeof value !== 'string' || value.length > maximum || value !== value.normalize('NFKC').trim()
    || /[\u0000-\u001f\u007f]/u.test(value)) fail('CATALOG_PAGE_INVALID', 502);
  return value;
}
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) fail('INVALID_INPUT', 422);
  return value;
}
function tags(value) {
  if (value == null) value = {};
  if (!exact(value, ['gender', 'age', 'nationality', 'styles'], [])) fail('CATALOG_PAGE_INVALID', 502);
  const styles = value.styles ?? [];
  if (!Array.isArray(styles) || styles.length > 8) fail('CATALOG_PAGE_INVALID', 502);
  const result = styles.map(item => text(item, 24));
  if (new Set(result).size !== result.length) fail('CATALOG_PAGE_INVALID', 502);
  return { gender: text(value.gender, 48, true), age: text(value.age, 48, true),
    nationality: text(value.nationality, 48, true), styles: result };
}
function state(value) { return STATES.has(value) ? value : 'UNKNOWN'; }
const ref = (kind, assetId, usage) => ({ kind, assetId, usage });
function checkRef(value, kind, assetId, usage) {
  if (value == null) return null;
  if (!exact(value, ['kind', 'assetId', 'usage']) || value.kind !== kind || value.assetId !== assetId
    || value.usage !== usage) fail('CATALOG_PAGE_INVALID', 502);
  return ref(kind, assetId, usage);
}
function projectItem(item, kind) {
  if (!plain(item) || item.kind !== kind) fail('CATALOG_PAGE_INVALID', 502);
  if (kind === 'avatar') {
    const groupId = id(item.groupId);
    if (!Array.isArray(item.images) || !item.images.length || item.images.length > 100) fail('CATALOG_PAGE_INVALID', 502);
    return { kind, groupId, name: text(item.name, 120), tags: tags(item.tags), status: state(item.status),
      images: item.images.map(image => {
        if (!plain(image)) fail('CATALOG_PAGE_INVALID', 502);
        const assetId = id(image.assetId);
        return { assetId, name: text(image.name ?? '', 120), status: state(image.status),
          previewRef: checkRef(image.previewRef, kind, assetId, 'image') };
      }) };
  }
  const assetId = id(item.assetId), durationSeconds = item.durationSeconds ?? null;
  if (durationSeconds !== null && (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 86400))
    fail('CATALOG_PAGE_INVALID', 502);
  if (durationSeconds !== null && !['OFFICIAL', 'MEDIA_METADATA'].includes(item.durationSource))
    fail('CATALOG_PAGE_INVALID', 502);
  return { kind, assetId, groupId: item.groupId == null ? null : id(item.groupId), name: text(item.name, 120),
    tags: tags(item.tags), status: state(item.status),
    officialImage: checkRef(item.officialImage, kind, assetId, 'image'), durationSeconds,
    durationSource: durationSeconds === null ? 'UNKNOWN' : item.durationSource,
    previewRef: checkRef(item.previewRef, kind, assetId, 'audio') };
}
function inputBinding(input) {
  if (!exact(input, BINDING) || BINDING.some(key => typeof input[key] !== 'string' || !input[key].length || input[key].length > 160))
    fail('INVALID_INPUT', 422);
  return Object.fromEntries(BINDING.map(key => [key, input[key]]));
}
function inputScope(input) {
  if (!exact(input, SCOPE) || SCOPE.some(key => input[key] !== null
    && (typeof input[key] !== 'string' || input[key].length > 160 || !input[key].length)))
    fail('INVALID_INPUT', 422);
  return Object.fromEntries(SCOPE.map(key => [key, input[key]]));
}
function control(captured, options = {}) {
  let originalOwner;
  const check = () => {
    try {
      if (typeof captured?.assertCurrent !== 'function' || !exact(captured.accountOwner, ['platformOrigin', 'memberId'])
        || Object.values(captured.accountOwner).some(value => typeof value !== 'string' || !value || value.length > 2048))
        fail('MEMBER_CHANGED');
      captured.assertCurrent();
      const owner = JSON.stringify([captured.accountOwner.platformOrigin, captured.accountOwner.memberId]);
      if (originalOwner !== undefined && owner !== originalOwner) fail('MEMBER_CHANGED');
      originalOwner = owner;
    } catch { fail('MEMBER_CHANGED'); }
    if (options.signal?.aborted) fail('CATALOG_REQUEST_ABORTED');
  };
  check();
  return { check, captured, owner: JSON.stringify([captured.accountOwner.platformOrigin, captured.accountOwner.memberId]),
    signal: options.signal };
}

/**
 * The mount supplies no source until an official public-catalog contract exists.
 * An injected runtime source translates a verified catalog into the internal DTO;
 * it is never configured via HTTP, environment, provider JSON, or test fixtures.
 */
export function createPublicAssetService({ providerStore, source = null, timeoutMs = 5000, now = Date.now } = {}) {
  if (typeof providerStore?.read !== 'function' || typeof now !== 'function'
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new TypeError('Invalid public asset service');
  const sessions = new Map(), cursors = new Map(), inFlight = new Map();
  let closed = false, observation = 0;
  const sourceReady = !!source && source.publicCatalog === true && typeof source.id === 'string'
    && /^[A-Za-z0-9_-]{1,128}$/u.test(source.id) && typeof source.list === 'function'
    && exact(source.scope, SCOPE) && SCOPE.every(key => typeof source.scope[key] === 'string'
      && source.scope[key].length > 0 && source.scope[key].length <= 160);
  const scope = sourceReady ? clone(source.scope) : { ...EMPTY_SCOPE };
  function check(ctrl) { if (closed) fail('MEMBER_CHANGED'); ctrl.check(); }
  async function readSummary(ctrl) {
    check(ctrl);
    let catalog;
    try {
      const read = providerStore.readCurrent ?? providerStore.read;
      catalog = await read.call(providerStore, ctrl.captured);
    }
    catch { check(ctrl); fail('CATALOG_SOURCE_UNAVAILABLE', 503); }
    check(ctrl);
    if (!plain(catalog) || !Array.isArray(catalog.providers) || catalog.providers.length > 65
      || typeof catalog.revision !== 'string') fail('CATALOG_SOURCE_UNAVAILABLE', 503);
    const providers = catalog.providers.map(profile => {
      if (!plain(profile) || !plain(profile.credential) || typeof profile.credential.configured !== 'boolean')
        fail('CATALOG_SOURCE_UNAVAILABLE', 503);
      const version = MANAGED_REF.test(profile.credentialRef) ? profile.credentialRef : null;
      return { configId: profile.id, revision: profile.revision, name: profile.name,
        model: profile.model, endpointId: profile.endpointId, credentialRef: profile.credentialRef,
        credentialVersionRef: version, configured: profile.credential.configured, verificationRequired: version === null,
        scope: clone(scope), managementAuthentication: sourceReady ? 'CONFIGURED' : 'UNCONFIGURED',
        catalogAvailability: sourceReady ? 'AVAILABLE' : 'UNAVAILABLE',
        catalogCode: sourceReady ? null : 'PUBLIC_CATALOG_API_UNVERIFIED' };
    });
    return { schemaVersion: 1, revision: catalog.revision, defaultConfigId: catalog.defaultConfigId, providers };
  }
  async function admission(input, ctrl) {
    const binding = inputBinding(input.binding), expectedScope = inputScope(input.scope);
    const summary = await readSummary(ctrl), profile = summary.providers.find(item => item.configId === binding.configId);
    if (!profile || !same(binding, profile, BINDING)) fail('PROVIDER_BINDING_CHANGED');
    if (!profile.configured) fail('CREDENTIAL_NOT_CONFIGURED');
    if (!same(scope, expectedScope, SCOPE)) fail('PUBLIC_SCOPE_CHANGED');
    return { binding, scope: clone(scope), version: profile.credentialVersionRef,
      key: JSON.stringify([ctrl.owner, binding, scope]), profile };
  }
  async function recheck(bound, ctrl) {
    const fresh = await admission(bound, ctrl);
    if (fresh.key !== bound.key || fresh.version !== bound.version) fail('PROVIDER_BINDING_CHANGED');
    check(ctrl);
  }
  async function callSource(method, request, bound, ctrl, lifetimeSignal) {
    check(ctrl);
    const signals = [ctrl.signal, lifetimeSignal].filter(Boolean);
    if (signals.some(signal => signal.aborted)) fail('CATALOG_REQUEST_ABORTED');
    const abort = new AbortController();
    let timer, listener;
    const cancellation = new Promise((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new PublicAssetError('CATALOG_TIMEOUT', 504)); }, timeoutMs);
      listener = () => { abort.abort(); reject(new PublicAssetError('CATALOG_REQUEST_ABORTED')); };
      for (const signal of signals) signal.addEventListener('abort', listener, { once: true });
    });
    try {
      const result = await Promise.race([Promise.resolve().then(async () => {
        check(ctrl);
        try {
          return await source[method](clone(request), { binding: clone(bound.binding), scope: clone(bound.scope),
            owner: clone(JSON.parse(ctrl.owner)), signal: abort.signal });
        } catch { fail('CATALOG_SOURCE_UNAVAILABLE', 503); }
      }), cancellation]);
      check(ctrl);
      await recheck(bound, ctrl);
      return result;
    } catch (error) {
      check(ctrl);
      if (error instanceof PublicAssetError) throw error;
      fail('CATALOG_SOURCE_UNAVAILABLE', 503);
    } finally {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener('abort', listener);
    }
  }
  function discard(session) {
    sessions.delete(session.id);
    for (const token of session.clientCursors) cursors.delete(token);
    for (const [key, pending] of inFlight) {
      if (pending.session === session) { inFlight.delete(key); pending.abort.abort(); }
    }
  }
  function expire() {
    for (const session of sessions.values()) if (session.expiresAt <= now()) discard(session);
  }
  function newSession(key, authorityKey) {
    expire();
    if (sessions.size >= MAX_SESSIONS) {
      discard(sessions.values().next().value);
    }
    const session = { id: randomUUID(), key, authorityKey, expiresAt: now() + TTL_MS, clientCursors: new Set(),
      sourceCursors: new Set(), groups: new Map(), images: new Map(), audios: new Map(),
      assetOrder: new Map(), groupOrder: new Map(),
      pageCount: 0, duplicateAssets: 0, snapshotAt: null, total: null };
    sessions.set(session.id, session);
    return session;
  }
  async function waitForPage(pending, bound, ctrl) {
    check(ctrl);
    let listener;
    const cancelled = new Promise((_, reject) => {
      listener = () => reject(new PublicAssetError('CATALOG_REQUEST_ABORTED'));
      ctrl.signal?.addEventListener('abort', listener, { once: true });
    });
    try {
      const result = await Promise.race([pending.promise, cancelled]);
      // Sharing work never shares the caller's authority or cancellation state.
      await recheck(bound, ctrl);
      expire();
      if (!sessions.has(pending.session.id)) fail('CATALOG_CURSOR_INVALID');
      check(ctrl);
      return clone(result);
    } catch (error) {
      check(ctrl);
      if (!sessions.has(pending.session.id)) fail('CATALOG_CURSOR_INVALID');
      throw error;
    } finally { ctrl.signal?.removeEventListener('abort', listener); }
  }
  function latestAsset(bound, kind, assetId) {
    expire();
    const eligible = [...sessions.values()].filter(item => item.authorityKey === bound.key + '\n' + kind)
      .sort((left, right) => (right.assetOrder.get(assetId) ?? -1) - (left.assetOrder.get(assetId) ?? -1));
    const session = eligible.find(item => item.assetOrder.has(assetId)
      && (kind === 'avatar' ? item.images.has(assetId) : item.audios.has(assetId)));
    const asset = kind === 'avatar' ? session?.images.get(assetId) : session?.audios.get(assetId);
    if (!asset || asset.status !== 'ACTIVE') fail('PUBLIC_SELECTION_UNAVAILABLE');
    if (kind === 'audio') return { asset };
    const groupSession = eligible.filter(item => item.groupOrder.has(asset.groupId))
      .sort((left, right) => right.groupOrder.get(asset.groupId) - left.groupOrder.get(asset.groupId))[0];
    const group = groupSession?.groups.get(asset.groupId);
    if (!group || group.status !== 'ACTIVE') fail('PUBLIC_SELECTION_UNAVAILABLE');
    return { asset, group };
  }
  function availableSelection(bound, kind, assetId, groupId) {
    const { asset, group } = latestAsset(bound, kind, assetId);
    if (kind === 'avatar') {
      if (asset.groupId !== groupId) fail('PUBLIC_SELECTION_UNAVAILABLE');
      return { groupId, assetId, name: group.name, tags: clone(group.tags), status: asset.status, previewRef: clone(asset.previewRef) };
    }
    return clone(asset);
  }
  const unavailable = (base, extra = {}) => ({ status: 'UNAVAILABLE', code: 'PUBLIC_CATALOG_API_UNVERIFIED', ...base, ...extra });
  return Object.freeze({
    async readConfigSummary(captured, options) { return readSummary(control(captured, options)); },
    async list(input, captured, options) {
      const ctrl = control(captured, options);
      if (!exact(input, ['kind', 'binding', 'scope', 'query', 'filters', 'cursor']) || !KINDS.has(input.kind)
        || typeof input.query !== 'string' || input.query.length > 200 || /[\u0000-\u001f\u007f]/u.test(input.query)
        || !exact(input.filters, ['gender', 'age', 'nationality'])
        || Object.values(input.filters).some(value => value !== null && (typeof value !== 'string' || value.length > 48
          || /[\u0000-\u001f\u007f]/u.test(value)))
        || (input.cursor !== null && (typeof input.cursor !== 'string' || input.cursor.length > 128))) fail('INVALID_INPUT', 422);
      const query = input.query.normalize('NFKC').trim();
      if (query.length > 200) fail('INVALID_INPUT', 422);
      const bound = await admission(input, ctrl);
      const filters = Object.fromEntries(['gender', 'age', 'nationality'].map(key => [key, input.filters[key]]));
      const base = { kind: input.kind, binding: bound.binding, scope: bound.scope, query, filters };
      if (!sourceReady) return unavailable(base, { items: null, nextCursor: null, hasMore: null,
        coverage: { state: 'UNKNOWN', source: 'UNVERIFIED', total: null, counts: null } });
      if (bound.version === null) fail('PUBLIC_SELECTION_UNAVAILABLE');
      const key = bound.key + '\n' + JSON.stringify([input.kind, query, filters]);
      expire();
      const continuation = input.cursor === null ? null : cursors.get(input.cursor);
      if (input.cursor !== null && (!continuation || continuation.session.key !== key
        || !sessions.has(continuation.session.id))) fail('CATALOG_CURSOR_INVALID');
      if (continuation?.result) { check(ctrl); return clone(continuation.result); }
      const pendingKey = key + '\n' + JSON.stringify(input.cursor);
      const existing = inFlight.get(pendingKey);
      if (existing) return waitForPage(existing, bound, ctrl);
      const session = continuation?.session ?? newSession(key, bound.key + '\n' + input.kind);
      if (session.pageCount >= MAX_PAGES) fail('CATALOG_LIMIT_REACHED');
      const pending = { session, abort: new AbortController(), promise: null };
      inFlight.set(pendingKey, pending);
      pending.promise = (async () => {
        const page = await callSource('list', { kind: input.kind, query, filters: clone(filters),
          cursor: continuation?.sourceCursor ?? null }, bound, ctrl, pending.abort.signal);
        expire();
        if (!sessions.has(session.id)) fail('CATALOG_CURSOR_INVALID');
        if (!plain(page) || page.kind !== input.kind || page.source !== source.id || !same(page.scope, scope, SCOPE)
          || !Array.isArray(page.items) || page.items.length > 100 || typeof page.snapshotAt !== 'string'
          || !Number.isFinite(Date.parse(page.snapshotAt)) || page.snapshotAt.length > 40
          || (session.snapshotAt !== null && session.snapshotAt !== page.snapshotAt)
          || (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor.length || page.nextCursor.length > 4096))
          || (page.total !== null && (!Number.isSafeInteger(page.total) || page.total < 0))
          || (session.pageCount > 0 && session.total !== page.total)) fail('CATALOG_PAGE_INVALID', 502);
        if (page.nextCursor !== null && (page.nextCursor === continuation?.sourceCursor
          || session.sourceCursors.has(page.nextCursor))) fail('CATALOG_CURSOR_INVALID');
        const projected = page.items.map(item => projectItem(item, input.kind));
        // Stage the page; a rejected page must not partially populate selection authority.
        const groups = new Map(session.groups), images = new Map(session.images), audios = new Map(session.audios);
        const assetOrder = new Map(session.assetOrder), groupOrder = new Map(session.groupOrder), sequence = observation + 1;
        let duplicates = session.duplicateAssets;
        const changed = new Set();
        for (const item of projected) {
          if (input.kind === 'avatar') {
            const previous = groups.get(item.groupId), combined = new Map(previous?.images.map(image => [image.assetId, image]) ?? []);
            for (const image of item.images) {
              const known = images.get(image.assetId);
              if (known && known.groupId !== item.groupId) fail('CATALOG_PAGE_INVALID', 502);
              if (known) duplicates++;
              images.set(image.assetId, { ...image, groupId: item.groupId }); combined.set(image.assetId, image);
              assetOrder.set(image.assetId, sequence);
            }
            groups.set(item.groupId, { ...item, images: [...combined.values()] }); changed.add(item.groupId);
            groupOrder.set(item.groupId, sequence);
          } else {
            if (audios.has(item.assetId)) duplicates++;
            audios.set(item.assetId, item); changed.add(item.assetId);
            assetOrder.set(item.assetId, sequence);
          }
        }
        if (images.size + audios.size > MAX_ASSETS) fail('CATALOG_LIMIT_REACHED');
        check(ctrl);
        observation = sequence;
        Object.assign(session, { groups, images, audios, assetOrder, groupOrder, duplicateAssets: duplicates,
          pageCount: session.pageCount + 1, snapshotAt: page.snapshotAt, total: page.total });
        // Keep pagination data, but superseded observations must never regain selection authority.
        for (const cached of sessions.values()) {
          if (cached === session || cached.authorityKey !== session.authorityKey) continue;
          for (const item of projected) {
            if (input.kind === 'avatar') {
              cached.groupOrder.delete(item.groupId);
              for (const image of item.images) cached.assetOrder.delete(image.assetId);
            } else cached.assetOrder.delete(item.assetId);
          }
        }
        const terminal = page.nextCursor === null, count = input.kind === 'avatar' ? groups.size : audios.size;
        const complete = terminal && (page.total === null || page.total === count);
        const nextCursor = terminal ? null : randomUUID();
        if (nextCursor) {
          session.sourceCursors.add(page.nextCursor); session.clientCursors.add(nextCursor);
          cursors.set(nextCursor, { session, sourceCursor: page.nextCursor });
        }
        const result = { status: 'AVAILABLE', ...base, items: [...changed].map(key => clone(input.kind === 'avatar' ? groups.get(key) : audios.get(key))),
          nextCursor, hasMore: !terminal, coverage: { state: complete ? 'COMPLETE' : 'PARTIAL', source: source.id,
            snapshotAt: page.snapshotAt, total: page.total,
            counts: { avatarGroups: groups.size, imageAssets: images.size, audioAssets: audios.size,
              duplicateAssets: duplicates, missingOfficialImages: [...audios.values()].filter(item => !item.officialImage).length },
            evidence: complete ? 'PUBLIC_PAGE_CHAIN_TERMINAL' : terminal ? 'COUNT_MISMATCH' : 'PAGE_CHAIN_INCOMPLETE' } };
        if (continuation) continuation.result = clone(result);
        check(ctrl);
        return result;
      })().finally(() => {
        if (inFlight.get(pendingKey) === pending) inFlight.delete(pendingKey);
      });
      return waitForPage(pending, bound, ctrl);
    },
    async resolvePreview(input, captured, options) {
      const ctrl = control(captured, options);
      if (!exact(input, ['kind', 'binding', 'scope', 'assetId', 'usage']) || !KINDS.has(input.kind)
        || !['image', 'audio'].includes(input.usage) || (input.kind === 'avatar' && input.usage !== 'image'))
        fail('INVALID_INPUT', 422);
      const assetId = id(input.assetId), bound = await admission(input, ctrl);
      const base = { kind: input.kind, binding: bound.binding, scope: bound.scope, assetId, usage: input.usage };
      if (!sourceReady) return unavailable(base, { url: null });
      if (typeof source.resolvePreview !== 'function') return unavailable(base, { url: null });
      // Only catalogued assets can acquire a preview; never accept a URL from the caller.
      function checkAsset() {
        const { asset } = latestAsset(bound, input.kind, assetId);
        if (!(input.kind === 'audio' && input.usage === 'image' ? asset.officialImage : asset.previewRef))
          fail('PUBLIC_SELECTION_UNAVAILABLE');
      }
      checkAsset();
      const result = await callSource('resolvePreview', { kind: input.kind, assetId, usage: input.usage }, bound, ctrl);
      checkAsset();
      if (!plain(result)) fail('PREVIEW_UNTRUSTED', 502);
      if (['EXPIRED', 'REMOVED', 'FORBIDDEN', 'UNKNOWN'].includes(result.status))
        return { status: result.status, code: 'PREVIEW_' + result.status, ...base, url: null };
      let url;
      try { url = new URL(result.url); } catch { fail('PREVIEW_UNTRUSTED', 502); }
      if (result.status !== 'AVAILABLE' || url.protocol !== 'https:' || url.username || url.password || url.hash
        || !Array.isArray(source.allowedMediaOrigins) || !source.allowedMediaOrigins.includes(url.origin)
        || (result.expiresAt !== null && (typeof result.expiresAt !== 'string' || !Number.isFinite(Date.parse(result.expiresAt)))))
        fail('PREVIEW_UNTRUSTED', 502);
      if (result.expiresAt !== null && Date.parse(result.expiresAt) <= now())
        return { status: 'EXPIRED', code: 'PREVIEW_EXPIRED', ...base, url: null };
      return { status: 'AVAILABLE', ...base, url: url.href, expiresAt: result.expiresAt,
        verificationScope: 'PREVIEW_REFERENCE_ONLY' };
    },
    async validateSelection(input, captured, options) {
      const ctrl = control(captured, options);
      if (!exact(input, ['binding', 'scope', 'avatar', 'voice'], ['binding', 'scope'])) fail('INVALID_INPUT', 422);
      const bound = await admission(input, ctrl), selections = {};
      if (input.avatar !== undefined || input.voice !== undefined) {
        if (!sourceReady) fail('PUBLIC_CATALOG_API_UNVERIFIED', 503);
        if (bound.version === null) fail('PUBLIC_SELECTION_UNAVAILABLE');
        if (input.avatar !== undefined) {
          if (!exact(input.avatar, ['groupId', 'assetId'])) fail('INVALID_INPUT', 422);
          selections.avatar = availableSelection(bound, 'avatar', id(input.avatar.assetId), id(input.avatar.groupId));
        }
        if (input.voice !== undefined) {
          if (!exact(input.voice, ['assetId'])) fail('INVALID_INPUT', 422);
          selections.voice = availableSelection(bound, 'audio', id(input.voice.assetId));
        }
      }
      check(ctrl);
      return { binding: bound.binding, scope: bound.scope, ...selections, checkedAt: new Date(now()).toISOString(),
        verification: { assetQuery: Object.keys(selections).length ? 'VERIFIED' : 'UNVERIFIED',
          imagePreview: 'UNVERIFIED', audioPlayback: 'UNVERIFIED', generation: 'UNVERIFIED' } };
    },
    close() { closed = true; for (const session of sessions.values()) discard(session); }
  });
}
