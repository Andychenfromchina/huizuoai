import { createHash } from 'node:crypto';
import { CharacterStoreError } from './role-store.js';

export const RESOURCE_LIMITS = Object.freeze({ jsonBytes: 64 * 1024 * 1024, groups: 25000, images: 50000, previewBytes: 8 * 1024 * 1024, pageSize: 24, maxPageSize: 100 });
const TAGS = ['gender', 'age', 'country', 'occupation', 'temperament'];
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const validId = value => typeof value === 'string' && ID.test(value);
const SHA = /^[a-f0-9]{64}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const normalized = value => String(value ?? '').normalize('NFKC').toLowerCase();
const fail = (code = 'RESOURCE_MANIFEST_INVALID', status = 422) => { throw new CharacterStoreError(code, '角色资源目录或查询无效，请重新读取', status); };
const exact = (value, keys) => { if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) fail('INVALID_INPUT'); };
const text = (value, max = 256) => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const verified = new WeakSet();
function freeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const key in value) if (Object.hasOwn(value, key)) freeze(value[key]); Object.freeze(value); } return value; }
// Parse the large top-level row array one row at a time. JSON.parse still
// validates every row and the remaining document; only historical metadata
// is discarded before the next row allocates. No full UTF-16 document copy.
function projectedRows(bytes, field, project) {
  const stringEnd = start => {
    for (let i = start + 1; i < bytes.length; i++) {
      if (bytes[i] === 92) i++;
      else if (bytes[i] === 34) return i + 1;
    }
    throw new SyntaxError('Unterminated JSON string');
  };
  const parts = []; let copied = 0, depth = 0, key, keyExpected = false, projected;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 34) {
      const end = stringEnd(i);
      if (depth === 1 && keyExpected) { key = JSON.parse(bytes.subarray(i, end).toString()); keyExpected = false; }
      i = end - 1; continue;
    }
    if (c === 91 && depth === 1 && key === field) {
      const rows = []; let start = i + 1, nested = 1, end;
      for (let j = start; j < bytes.length; j++) {
        const v = bytes[j];
        if (v === 34) { j = stringEnd(j) - 1; continue; }
        if (v === 91 || v === 123) nested++;
        if (v === 93 || v === 125) nested--;
        if ((v === 44 && nested === 1) || nested === 0) {
          const text = bytes.subarray(start, j).toString();
          if (text.trim() || rows.length || v === 44) rows.push(project(JSON.parse(text)));
          start = j + 1;
          if (nested === 0) { if (v !== 93) throw new SyntaxError('Invalid JSON array'); end = j + 1; break; }
        }
      }
      if (end === undefined) throw new SyntaxError('Unterminated JSON array');
      parts.push(bytes.subarray(copied, i), Buffer.from('[]')); copied = end; projected = rows; i = end - 1; continue;
    }
    if (c === 123 || c === 91) { depth++; if (depth === 1 && c === 123) keyExpected = true; }
    else if (c === 125 || c === 93) depth--;
    else if (c === 44 && depth === 1) { keyExpected = true; key = undefined; }
  }
  parts.push(bytes.subarray(copied));
  const parsed = JSON.parse(Buffer.concat(parts).toString());
  if (record(parsed) && Array.isArray(parsed[field]) && projected !== undefined) parsed[field] = projected;
  return parsed;
}
// Invalid schema values are retained for buildResourceIndex's validation.
export function parseResourceJson(bytes, relativePath) {
  if (relativePath === 'catalog/public-avatar-catalog.json') {
    const parsed = projectedRows(bytes, 'groups', row => {
        if (!record(row)) return row;
        return { group_id: row.group_id, name: row.name,
          metadata: record(row.metadata) ? { Gender: row.metadata.Gender, Age: row.metadata.Age,
            Country: row.metadata.Country, Occupation: row.metadata.Occupation, Temperament: row.metadata.Temperament } : row.metadata,
          images: Array.isArray(row.images) ? row.images.map(image => record(image) ? { asset_id: image.asset_id } : image) : row.images };
    });
    return record(parsed) ? { groups_not_returned_by_source: parsed.groups_not_returned_by_source, groups: parsed.groups } : parsed;
  }
  if (relativePath === 'download-manifest.json') {
    const parsed = projectedRows(bytes, 'assets', row => {
      if (!record(row)) return row;
      return { asset_id: row.asset_id, group_id: row.group_id, image_file: row.image_file,
        image_metadata: record(row.image_metadata) ? { sha256: row.image_metadata.sha256, bytes: row.image_metadata.bytes,
          mime_type: row.image_metadata.mime_type, width: row.image_metadata.width, height: row.image_metadata.height } : row.image_metadata };
    });
    return record(parsed) ? { assets: parsed.assets } : parsed;
  }
  return JSON.parse(bytes.toString());
}
// Same JSON bytes/revision as before, without allocating a full UTF-16 snapshot and its encoded copy.
function snapshotHash(value, limit = RESOURCE_LIMITS.jsonBytes) {
  const digest = createHash('sha256');
  let bytes = 0;
  const add = part => { bytes += Buffer.byteLength(part); if (bytes > limit) fail('RESOURCE_MANIFEST_TOO_LARGE', 413); digest.update(part); };
  add('{');
  let first = true;
  for (const key of Object.keys(value)) {
    if (!first) add(','); first = false;
    add(JSON.stringify(key) + ':');
    if ((key === 'groups' || key === 'assets') && Array.isArray(value[key])) {
      add('[');
      for (let i = 0; i < value[key].length; i++) { if (i) add(','); add(JSON.stringify(value[key][i])); }
      add(']');
    } else add(JSON.stringify(value[key]));
  }
  add('}'); return digest.digest('hex');
}

/** Pure import: never follows historical URLs/source_path, performs I/O or grants generation. */
export function buildResourceIndex({ catalog, manifest }) {
  if (!record(catalog) || !record(manifest) || !Array.isArray(catalog.groups) || !Array.isArray(manifest.assets)) fail();
  if (catalog.groups.length > RESOURCE_LIMITS.groups || manifest.assets.length > RESOURCE_LIMITS.images) fail('RESOURCE_LIMIT_REACHED', 413);
  const assets = [], assetMap = new Map(), groupIds = new Set(), usedAssets = new Set();
  for (const row of manifest.assets) {
    const pin = row?.image_metadata, relativePath = row?.image_file;
    if (!validId(row?.asset_id) || !validId(row?.group_id) || assetMap.has(row.asset_id)
      || !text(relativePath, 1024) || !relativePath || relativePath.startsWith('/') || relativePath.includes('\\')
      || relativePath.split('/').some(part => !part || part === '.' || part === '..')
      || !SHA.test(pin?.sha256 ?? '') || !Number.isSafeInteger(pin?.bytes) || pin.bytes <= 0 || pin.bytes > RESOURCE_LIMITS.previewBytes
      || pin.mime_type !== 'image/png' || !Number.isSafeInteger(pin.width) || pin.width <= 0 || pin.width > 8192
      || !Number.isSafeInteger(pin.height) || pin.height <= 0 || pin.height > 8192 || pin.width * pin.height > 40000000) fail();
    const asset = { assetId: row.asset_id, groupId: row.group_id, relativePath, sha256: pin.sha256,
      bytes: pin.bytes, mimeType: pin.mime_type, width: pin.width, height: pin.height, variant: 'thumbnail' };
    assets.push(asset); assetMap.set(asset.assetId, asset);
  }
  let references = 0;
  const groups = catalog.groups.map((row, order) => {
    if (!validId(row?.group_id) || groupIds.has(row.group_id) || !text(row.name) || !Array.isArray(row.images) || !record(row.metadata)) fail();
    groupIds.add(row.group_id);
    const tags = {};
    for (const key of TAGS) {
      const value = row.metadata[key[0].toUpperCase() + key.slice(1)];
      if (value == null) tags[key] = null;
      else if (key === 'age') {
        if (!Number.isInteger(value) || value < 0 || value > 150) fail();
        tags[key] = String(value);
      } else { if (!text(value)) fail(); tags[key] = value; }
    }
    const images = [], seen = new Set();
    for (const image of row.images) {
      if (++references > RESOURCE_LIMITS.images) fail('RESOURCE_LIMIT_REACHED', 413);
      if (image?.asset_id == null || image.asset_id === '') continue;
      if (!validId(image.asset_id) || seen.has(image.asset_id) || usedAssets.has(image.asset_id)) fail();
      seen.add(image.asset_id); usedAssets.add(image.asset_id);
      const asset = assetMap.get(image.asset_id);
      if (asset && asset.groupId !== row.group_id) fail();
      images.push({ assetId: image.asset_id, available: !!asset, contentSha256: asset?.sha256 ?? null });
    }
    return { groupId: row.group_id, name: row.name, order, tags, images,
      previewAvailability: images.some(item => item.available) ? 'INDEXED_NOT_READ' : 'MISSING',
      framingReview: 'PENDING', generationCapability: 'UNVERIFIED', distributionRights: 'NOT_CLEARED' };
  });
  if (assets.some(asset => !usedAssets.has(asset.assetId))) fail();
  const payload = { schemaVersion: 1, sourceNamespace: 'ARK_PUBLIC_DIRECTORY', region: 'cn-beijing', groups, assets,
    missing: { groupsWithoutAssetId: groups.filter(group => !group.images.length).length,
      files: groups.reduce((n, group) => n + group.images.filter(image => !image.available).length, 0),
      upstreamGroups: Number.isSafeInteger(catalog.groups_not_returned_by_source) ? catalog.groups_not_returned_by_source : null } };
  // The final ,"revision":"<64 hex digits>" field adds 78 UTF-8 bytes.
  const result = freeze({ ...payload, revision: snapshotHash(payload, RESOURCE_LIMITS.jsonBytes - 78) }); verified.add(result); return result;
}

/** Disk snapshots are data, not authority. Rebuild their restricted projection before caching. */
export function validateResourceIndex(snapshot) {
  if (verified.has(snapshot)) return snapshot;
  try {
    if (snapshot?.schemaVersion !== 1 || !SHA.test(snapshot.revision ?? '') || !Array.isArray(snapshot.groups)
      || snapshot.groups.length > RESOURCE_LIMITS.groups || !Array.isArray(snapshot.assets) || snapshot.assets.length > RESOURCE_LIMITS.images) fail();
    const rebuilt = buildResourceIndex({ catalog: { groups_not_returned_by_source: snapshot.missing?.upstreamGroups,
      groups: snapshot.groups.map(group => ({ group_id: group.groupId, name: group.name,
        metadata: Object.fromEntries(TAGS.map(key => [key[0].toUpperCase() + key.slice(1), key === 'age' && group.tags[key] !== null ? Number(group.tags[key]) : group.tags[key]])),
        images: group.images.map(image => ({ asset_id: image.assetId })) })) },
      manifest: { assets: snapshot.assets.map(asset => ({ asset_id: asset.assetId, group_id: asset.groupId, image_file: asset.relativePath,
        image_metadata: { sha256: asset.sha256, bytes: asset.bytes, mime_type: asset.mimeType, width: asset.width, height: asset.height } })) } });
    if (snapshotHash(snapshot) !== snapshotHash(rebuilt)) fail();
    freeze(snapshot); verified.add(snapshot); return snapshot;
  } catch { fail(); }
}

// ponytail: one compiled Map per immutable snapshot; no database or per-image watcher.
const compiled = new WeakMap();
function compile(snapshot) {
  if (compiled.has(snapshot)) return compiled.get(snapshot);
  validateResourceIndex(snapshot);
  const groups = new Map(snapshot.groups.map(group => [group.groupId, group]));
  const facets = Object.fromEntries(TAGS.map(key => [key, [...new Set(snapshot.groups.map(group => group.tags[key]).filter(value => value != null))]
    .sort((a, b) => key === 'age' ? Number(a) - Number(b) : a.localeCompare(b, 'zh-CN'))]));
  const search = new Map(snapshot.groups.map(group => [group.groupId, normalized([group.name, group.groupId, ...Object.values(group.tags), ...group.images.map(image => image.assetId)].join(' '))]));
  const result = { groups, facets, search }; compiled.set(snapshot, result); return result;
}
function project(group, query = '') {
  return { ...group, tags: { ...group.tags }, images: group.images.map(image => ({ ...image })),
    matchedAssetIds: query ? group.images.filter(image => normalized(image.assetId).includes(query)).map(image => image.assetId) : [] };
}
export function resourceGroup(snapshot, groupId) {
  if (!validId(groupId)) fail('INVALID_INPUT');
  const group = compile(snapshot).groups.get(groupId);
  if (!group) fail('RESOURCE_GROUP_NOT_FOUND', 404);
  return { revision: snapshot.revision, item: project(group) };
}
export function queryResourceIndex(snapshot, input = {}) {
  exact(input, ['query', 'filters', 'sort', 'pageSize', 'cursor']);
  if (input.query !== undefined && (!text(input.query, 200))) fail('INVALID_INPUT');
  const query = normalized(input.query).trim(), pageSize = input.pageSize ?? RESOURCE_LIMITS.pageSize, sort = input.sort ?? 'source';
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > RESOURCE_LIMITS.maxPageSize || !['source', 'name'].includes(sort)) fail('INVALID_INPUT');
  const raw = input.filters ?? {}; exact(raw, TAGS);
  const filters = Object.fromEntries(TAGS.map(key => [key, raw[key] ?? null]));
  if (Object.values(filters).some(value => value !== null && (!text(value, 256) || !value))) fail('INVALID_INPUT');
  const index = compile(snapshot), queryKey = hash(JSON.stringify([snapshot.revision, query, filters, sort, pageSize]));
  let offset = 0;
  if (input.cursor != null) {
    try {
      if (typeof input.cursor !== 'string' || input.cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(input.cursor)) throw Error();
      const decoded = Buffer.from(input.cursor, 'base64url').toString();
      const cursor = JSON.parse(decoded);
      if (!Array.isArray(cursor) || cursor.length !== 2 || cursor[1] !== queryKey || !Number.isSafeInteger(cursor[0]) || cursor[0] < 0 || cursor[0] % pageSize !== 0) throw Error();
      offset = cursor[0];
    } catch { fail('CATALOG_CURSOR_INVALID', 409); }
  }
  const rows = snapshot.groups.filter(group => (!query || index.search.get(group.groupId).includes(query)) && TAGS.every(key => filters[key] === null || group.tags[key] === filters[key]));
  if (sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.groupId.localeCompare(b.groupId));
  if (offset > rows.length || offset > 0 && offset === rows.length) fail('CATALOG_CURSOR_INVALID', 409);
  const items = rows.slice(offset, offset + pageSize).map(group => project(group, query)), next = offset + items.length;
  return { schemaVersion: 1, revision: snapshot.revision, sourceNamespace: snapshot.sourceNamespace, region: snapshot.region,
    items, total: rows.length, pageSize, hasMore: next < rows.length,
    nextCursor: next < rows.length ? Buffer.from(JSON.stringify([next, queryKey])).toString('base64url') : null,
    facetsScope: 'FULL_INDEX', facets: structuredClone(index.facets), missing: { ...snapshot.missing } };
}
