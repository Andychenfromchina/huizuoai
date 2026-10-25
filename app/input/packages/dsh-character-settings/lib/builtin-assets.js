import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CharacterStoreError, builtinAssetSelection } from './role-store.js';

const ROOT = fileURLToPath(new URL('../assets/builtin/', import.meta.url));
const SOURCE = 'BUNDLED_ARK_PUBLIC';
// Immutable original-200 catalogue. Index growth must not invalidate existing saved selections.
export const LEGACY_BUILTIN_CATALOG_SHA256 = 'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const FILTERS = ['gender', 'age', 'country'];
export const MAX_BUILTIN_PREVIEW_BYTES = 8 * 1024 * 1024;
const fail = (code, message, status = 422) => { throw new CharacterStoreError(code, message, status); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = value => typeof value === 'string' && ID.test(value);
function fields(value, allowed) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('INVALID_INPUT', '内置素材请求格式无效');
}
function owner(captured) {
  if (typeof captured?.assertCurrent !== 'function') fail('MEMBERSHIP_LOGIN_REQUIRED', '请先登录当前会员', 401);
  captured.assertCurrent();
}
function validPin(ref, image) {
  return record(ref) && typeof ref.path === 'string'
    && /^(avatars|audio|audio-images)\/[A-Za-z0-9_-]+\.(png|mp3|wav)$/.test(ref.path)
    && HASH.test(ref.sha256) && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= MAX_BUILTIN_PREVIEW_BYTES
    && (image ? ref.mimeType === 'image/png' && ref.path.endsWith('.png')
      && Number.isInteger(ref.width) && ref.width > 0 && Number.isInteger(ref.height) && ref.height > 0
      : (ref.mimeType === 'audio/mpeg' && ref.path.endsWith('.mp3') || ref.mimeType === 'audio/wav' && ref.path.endsWith('.wav')));
}
async function readLocal(relativePath, limit) {
  const root = resolve(ROOT), filename = resolve(root, relativePath);
  if (!filename.startsWith(root + '/') || await realpath(root) !== root || await realpath(filename) !== filename)
    fail('BUILTIN_RESOURCE_UNAVAILABLE', '内置素材文件不可用', 503);
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > limit) fail('BUILTIN_RESOURCE_UNAVAILABLE', '内置素材文件不可用', 503);
    const bytes = Buffer.alloc(stat.size + 1); let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== stat.size) fail('BUILTIN_RESOURCE_UNAVAILABLE', '内置素材文件不可用', 503);
    return bytes.subarray(0, length);
  } finally { await handle.close(); }
}

const catalogues = new Map();
async function loadCatalogue(requestedVersion) {
  const key = 'current';
  if (requestedVersion !== undefined && !HASH.test(requestedVersion)) fail('INVALID_INPUT', '内置素材目录标识无效');
  // One immutable, bounded bundle; no provider, credential, network or user-state cache.
  if (!catalogues.has(key)) catalogues.set(key, (async () => {
    const bytes = await readLocal('catalog.json', 1024 * 1024), data = JSON.parse(bytes);
    const invalid = () => fail('BUILTIN_CATALOG_INVALID', '内置素材目录不可用', 503);
    if (data.schemaVersion !== 1 || data.source !== SOURCE || !Array.isArray(data.avatars) || data.avatars.length !== 600
      || !Array.isArray(data.audio) || data.audio.length !== 80) invalid();
    const paths = new Set();
    const groups = new Set();
    for (const [kind, items] of [['avatar', data.avatars], ['audio', data.audio]]) {
      const ids = new Set();
      for (const item of items) {
        if (!record(item) || !validId(item.assetId) || ids.has(item.assetId) || typeof item.name !== 'string' || !item.name
          || !Number.isSafeInteger(item.order) || !validPin(item.image, true)) invalid();
        ids.add(item.assetId);
        if (kind === 'avatar') {
          if (groups.has(item.groupId)) invalid();
          groups.add(item.groupId);
        }
        if (kind === 'avatar' ? !validId(item.groupId) || !record(item.tags)
          || !['gender', 'country', 'occupation'].every(key => typeof item.tags[key] === 'string')
          || !(item.tags.temperament === null || typeof item.tags.temperament === 'string')
          || !Number.isInteger(item.tags.age) || item.tags.age < 0 || item.tags.age > 150
          : !validPin(item.audio, false) || !Number.isFinite(item.durationSeconds) || item.durationSeconds <= 0 || item.durationSeconds > 600
          || !['OFFICIAL_AUDIO_PORTRAIT', 'OFFICIAL_DEFAULT_ICON'].includes(item.imageKind)) invalid();
        for (const ref of [item.image, ...(kind === 'audio' ? [item.audio] : [])]) {
          if (paths.has(ref.path)) invalid();
          paths.add(ref.path);
        }
      }
    }
    // The required physical original catalogue is the authority for saved selections.
    const legacyBytes = await readLocal('history/' + LEGACY_BUILTIN_CATALOG_SHA256 + '.json', 1024 * 1024);
    if (digest(legacyBytes) !== LEGACY_BUILTIN_CATALOG_SHA256) invalid();
    const legacy = JSON.parse(legacyBytes);
    // Preserve every ordered field and pin, including the 30 same-ID/different-byte images and all voices.
    if (JSON.stringify({ avatars: data.avatars.slice(0, 200), audio: data.audio })
      !== JSON.stringify({ avatars: legacy.avatars, audio: legacy.audio })) invalid();
    return { data, legacy, version: digest(bytes) };
  })().catch(error => { catalogues.delete(key); throw error; }));
  const result = await catalogues.get(key);
  // Return the exact verified historical data, never label the current catalogue with its old SHA.
  if (requestedVersion === LEGACY_BUILTIN_CATALOG_SHA256) return {
    data: result.legacy, version: LEGACY_BUILTIN_CATALOG_SHA256,
  };
  if (requestedVersion !== undefined && result.version !== requestedVersion) fail('CATALOG_CURSOR_INVALID', '内置素材目录已更新，请重新读取', 409);
  return result;
}
async function withOwner(captured, work) {
  owner(captured);
  try { const result = await work(); owner(captured); return result; }
  catch (error) {
    owner(captured);
    if (error instanceof CharacterStoreError) throw error;
    fail('BUILTIN_RESOURCE_UNAVAILABLE', '内置素材文件不可用', 503);
  }
}
const previewRef = (kind, assetId, usage) => ({ kind, assetId, usage });
function project(kind, item) {
  if (kind === 'avatar') return {
    kind, groupId: item.groupId, name: item.name, status: 'AVAILABLE',
    tags: { ...item.tags, age: String(item.tags.age) },
    images: [{ assetId: item.assetId, name: item.name, status: 'AVAILABLE', previewRef: previewRef(kind, item.assetId, 'image') }],
  };
  return { kind, assetId: item.assetId, groupId: null, name: item.name, tags: {}, status: 'AVAILABLE',
    officialImage: previewRef(kind, item.assetId, 'image'), imageKind: item.imageKind,
    durationSeconds: item.durationSeconds, durationSource: 'MEDIA_METADATA', previewRef: previewRef(kind, item.assetId, 'audio') };
}

export async function listBuiltinAssets(input, captured) {
  return withOwner(captured, async () => {
    fields(input, ['kind', 'query', 'filters', 'cursor', 'pageSize']);
    if (!['avatar', 'audio'].includes(input.kind) || (input.query !== undefined && typeof input.query !== 'string')) fail('INVALID_INPUT', '内置素材请求格式无效');
    const query = (input.query ?? '').normalize('NFKC').trim();
    const pageSize = input.pageSize ?? 24;
    if (query.length > 200 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail('INVALID_INPUT', '内置素材请求格式无效');
    const rawFilters = input.filters ?? {}; fields(rawFilters, FILTERS);
    const filters = Object.fromEntries(FILTERS.map(key => [key, rawFilters[key] ?? null]));
    if (Object.values(filters).some(value => value !== null && (typeof value !== 'string' || !value || value.length > 100))
      || (input.kind === 'audio' && Object.values(filters).some(value => value !== null))) fail('INVALID_INPUT', '该素材不支持所选筛选条件');
    const { data, version } = await loadCatalogue();
    const all = input.kind === 'avatar' ? data.avatars : data.audio;
    const queryKey = digest(JSON.stringify([version, input.kind, query, filters, pageSize]));
    let offset = 0;
    if (input.cursor != null) {
      if (typeof input.cursor !== 'string' || !/^(0|[1-9]\d{0,3}):[a-f0-9]{64}$/.test(input.cursor)) fail('CATALOG_CURSOR_INVALID', '内置素材分页已失效', 409);
      const [position, key] = input.cursor.split(':'); offset = Number(position);
      if (key !== queryKey || offset % pageSize !== 0) fail('CATALOG_CURSOR_INVALID', '内置素材分页已失效', 409);
    }
    const rows = all.filter(item => (!query || [item.name, item.groupId, item.assetId, ...Object.values(item.tags ?? {})].join(' ').normalize('NFKC').toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      && FILTERS.every(key => filters[key] === null || String(item.tags?.[key]) === filters[key]));
    if (offset > rows.length || (offset > 0 && offset === rows.length)) fail('CATALOG_CURSOR_INVALID', '内置素材分页已失效', 409);
    const items = rows.slice(offset, offset + pageSize).map(item => project(input.kind, item));
    const hasMore = offset + items.length < rows.length;
    const facets = Object.fromEntries(FILTERS.map(key => [key, [...new Set(all.map(item => item.tags?.[key]).filter(value => value !== undefined).map(String))]
      .sort((a, b) => key === 'age' ? Number(a) - Number(b) : a.localeCompare(b, 'zh-CN'))]));
    return { status: 'AVAILABLE', source: SOURCE, catalogVersion: version, kind: input.kind, query, filters, items,
      pageSize, nextCursor: hasMore ? `${offset + items.length}:${queryKey}` : null, hasMore, total: rows.length, facets,
      coverage: { state: 'BUNDLED_SUBSET', total: all.length }, verification: { generation: 'UNVERIFIED' } };
  });
}

export async function readBuiltinPreview(input, captured) {
  return withOwner(captured, async () => {
    fields(input, ['kind', 'assetId', 'usage', 'catalogVersion']);
    if (!['avatar', 'audio'].includes(input.kind) || !validId(input.assetId) || !['image', 'audio'].includes(input.usage)
      || (input.kind === 'avatar' && input.usage !== 'image') || !HASH.test(input.catalogVersion)) fail('INVALID_INPUT', '内置素材请求格式无效');
    const { data, version } = await loadCatalogue(input.catalogVersion);
    const item = (input.kind === 'avatar' ? data.avatars : data.audio).find(item => item.assetId === input.assetId);
    if (!item) fail('BUILTIN_ASSET_NOT_FOUND', '内置素材不存在', 404);
    const ref = input.usage === 'audio' ? item.audio : item.image;
    const bytes = await readLocal(ref.path, MAX_BUILTIN_PREVIEW_BYTES);
    if (bytes.length !== ref.bytes || digest(bytes) !== ref.sha256) fail('BUILTIN_RESOURCE_CHANGED', '内置素材校验失败', 409);
    const mimeValid = ref.mimeType === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : ref.mimeType === 'audio/wav' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
      : bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    if (!mimeValid) fail('BUILTIN_RESOURCE_CHANGED', '内置素材格式校验失败', 409);
    return { status: 'AVAILABLE', source: SOURCE, catalogVersion: version, kind: input.kind, assetId: input.assetId,
      usage: input.usage, mimeType: ref.mimeType, bytes: ref.bytes, sha256: ref.sha256, base64: bytes.toString('base64'),
      ...(input.usage === 'audio' ? { durationSeconds: item.durationSeconds } : {}) };
  });
}

/** Validate only the original bundled references; never grants remote generation readiness. */
export async function validateBuiltinSelection(input, captured) {
  return withOwner(captured, async () => {
    const selected = builtinAssetSelection(input), { data } = await loadCatalogue(selected.catalogVersion);
    const avatar = data.avatars.find(item => item.assetId === selected.avatar.assetId && item.groupId === selected.avatar.groupId);
    const voice = data.audio.find(item => item.assetId === selected.voice.assetId);
    if (!avatar || !voice) fail('BUILTIN_ASSET_NOT_FOUND', '内置素材不存在', 404);
    return { ...selected, avatar: { ...selected.avatar, name: avatar.name }, voice: { ...selected.voice, name: voice.name } };
  });
}
