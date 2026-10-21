import { createHash } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { commandDirectory, seatbeltProfile, within, guardReason } from './policy.js';
import { createHostRuns } from './host-runs.js';
import { resolveMediaRuntime } from '../../packages/dsh-media-runtime-darwin-arm64/index.mjs';
import { createLocalEditFixedH264Worker, LOCAL_EDIT_FIXED_H264_PROFILE as LIMITS,
  LOCAL_EDIT_FIXED_H264_REQUEST_SCHEMA } from '../../packages/dsh-platform-publish/lib/local-edit-fixed-h264-worker.js';
import { assertNotCancelled } from '../../packages/dsh-reference-media-analysis/lib/reused/local-edit-process-lifecycle.js';

const fail = code => { const error = Error(code); error.code = code; throw error; };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const same = (a, b, keys) => keys.every(key => a[key] === b[key]);
const DIR_KEYS = ['dev', 'ino', 'mode', 'uid', 'gid'];
const FILE_KEYS = [...DIR_KEYS, 'size', 'nlink', 'mtimeMs', 'ctimeMs'];

// Host reads are bounded and FD-bound; a pathname or caller hash is not evidence.
async function boundMedia(path, maxBytes, signal, inspect) {
  assertNotCancelled(signal);
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync(path) !== path)
    fail('EMPLOYEE_H264_NONCANONICAL_PATH');
  const parents = [];
  for (let at = dirname(path);; at = dirname(at)) {
    const stat = lstatSync(at);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('EMPLOYEE_H264_DIRECTORY_INVALID');
    parents.push({path: at, stat});
    if (at === dirname(at)) break;
  }
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1
      || before.size < 1 || before.size > maxBytes) fail('EMPLOYEE_H264_FILE_INVALID');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!same(before, await handle.stat(), FILE_KEYS)) fail('EMPLOYEE_H264_FILE_DRIFT');
    const hash = createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
    for (let offset = 0; offset < before.size;) {
      assertNotCancelled(signal);
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!bytesRead) fail('EMPLOYEE_H264_FILE_DRIFT');
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
    }
    const inspection = inspect ? await inspect(handle, before.size) : undefined;
    if (!same(before, await handle.stat(), FILE_KEYS) || !same(before, lstatSync(path), FILE_KEYS)
        || parents.some(p => !same(p.stat, lstatSync(p.path), DIR_KEYS))) fail('EMPLOYEE_H264_FILE_DRIFT');
    assertNotCancelled(signal);
    return {path, size: before.size, sha256: hash.digest('hex'), inspection};
  } finally { await handle.close(); }
}

// Only top-level atom framing and moov children are needed here. Codec syntax is
// checked by the worker's pinned probe/SPS checks and full fail-closed decode.
async function frontMoov(handle, size) {
  async function atoms(start, end) {
    const result = [], header = Buffer.alloc(16);
    while (start < end) {
      if (result.length >= 4096 || end - start < 8) fail('EMPLOYEE_H264_MP4_INVALID');
      const {bytesRead} = await handle.read(header, 0, Math.min(16, end - start), start);
      if (bytesRead < 8) fail('EMPLOYEE_H264_MP4_INVALID');
      let length = header.readUInt32BE(0), headerSize = 8;
      const type = header.toString('ascii', 4, 8);
      if (length === 1) {
        if (bytesRead < 16) fail('EMPLOYEE_H264_MP4_INVALID');
        length = Number(header.readBigUInt64BE(8)); headerSize = 16;
      }
      if (length === 0) length = end - start;
      if (!Number.isSafeInteger(length) || length < headerSize || start + length > end)
        fail('EMPLOYEE_H264_MP4_INVALID');
      result.push({type, offset: start, size: length, header: headerSize}); start += length;
    }
    return result;
  }
  const top = await atoms(0, size), moovs = top.filter(a => a.type === 'moov'), mdats = top.filter(a => a.type === 'mdat');
  if (moovs.length !== 1 || mdats.length !== 1 || moovs[0].offset >= mdats[0].offset
      || top.some(a => a.type === 'moof')) fail('EMPLOYEE_H264_FRONT_MOOV_REQUIRED');
  const moov = moovs[0];
  if ((await atoms(moov.offset + moov.header, moov.offset + moov.size)).some(a => a.type === 'mvex'))
    fail('EMPLOYEE_H264_FRONT_MOOV_REQUIRED');
  return top;
}

export async function localH264(policy, args, signal) {
  if (!exact(args, ['local_edit']) || !exact(args.local_edit, ['asset_path', 'start_ms', 'duration_ms']))
    fail('EMPLOYEE_LOCAL_EDIT_INVALID_ARGUMENTS');
  const edit = args.local_edit;
  if (typeof edit.asset_path !== 'string' || /[\0\r\n]/u.test(edit.asset_path)
      || !isAbsolute(edit.asset_path) || resolve(edit.asset_path) !== edit.asset_path
      || !Number.isSafeInteger(edit.start_ms) || edit.start_ms < 0 || edit.start_ms > LIMITS.max_source_offset_ms
      || !Number.isSafeInteger(edit.duration_ms) || edit.duration_ms < 1 || edit.duration_ms > LIMITS.max_edit_duration_ms)
    fail('EMPLOYEE_LOCAL_EDIT_INVALID_ARGUMENTS');
  assertNotCancelled(signal);
  commandDirectory(policy, policy.workspace); // Existing root/dependency drift checks.
  // Only explicitly designated material grants extend the existing material roots.
  // An exact-file grant never authorizes a sibling request or a broader sandbox path.
  const sourceGrant = [...policy.roots, ...(policy.materialReadPaths ?? [])].find(path =>
    lstatSync(path).isDirectory() ? within(path, edit.asset_path) : path === edit.asset_path);
  if (!sourceGrant || guardReason({name: 'read', arguments: {file_path: edit.asset_path}}, policy)
      || policy.protectedPaths.some(root => within(root, edit.asset_path))) fail('EMPLOYEE_H264_MATERIAL_SCOPE_REQUIRED');
  const sourceRoot = lstatSync(sourceGrant).isDirectory() ? sourceGrant : dirname(sourceGrant);
  const asset = await boundMedia(edit.asset_path, LIMITS.max_input_bytes, signal);
  const runtime = resolveMediaRuntime(); // Fixed package; no caller encoder/binary/env selection.
  const runs = createHostRuns(policy.outputRoot), lease = runs.allocate();
  let result, cleanup = 'OWNED_GROUP_STOPPED';
  try {
    runs.assertOwned(lease);
    const worker = createLocalEditFixedH264Worker({ffmpeg: runtime.ffmpeg, ffprobe: runtime.ffprobe,
      sourceRoots: [sourceRoot], runRoot: lease, encoder: 'libopenh264',
      confinement: {profile: seatbeltProfile(policy, lease), assertOwned: () => runs.assertOwned(lease)}});
    const receipt = await worker.encode({schema_version: LOCAL_EDIT_FIXED_H264_REQUEST_SCHEMA,
      asset: {path: asset.path, sha256: asset.sha256, size: asset.size},
      edit: {start_ms: edit.start_ms, duration_ms: edit.duration_ms}}, {signal});
    runs.assertOwned(lease);
    if (!/^[0-9a-f-]{36}$/u.test(receipt.run.id) || receipt.run.output_file_name !== 'out.mp4')
      fail('EMPLOYEE_H264_RECEIPT_INVALID');
    const output = await boundMedia(join(lease, receipt.run.id, 'out.mp4'), LIMITS.max_output_bytes, signal, frontMoov);
    if (output.sha256 !== receipt.output.sha256 || output.size !== receipt.output.size)
      fail('EMPLOYEE_H264_OUTPUT_BINDING_MISMATCH');
    const sourceEnd = await boundMedia(asset.path, LIMITS.max_input_bytes, signal);
    if (sourceEnd.sha256 !== asset.sha256 || sourceEnd.size !== asset.size) fail('EMPLOYEE_H264_SOURCE_DRIFT');
    runs.assertOwned(lease); assertNotCancelled(signal);
    result = {status: 'COMPLETED_LOCAL', input: {path: asset.path, sha256: asset.sha256, size: asset.size},
      output, worker_receipt: receipt, runtime_manifest_sha256: runtime.manifestSha256};
    // Facts only; this is not the existing media-replay lineage proof or READY approval.
    await writeFile(join(lease, 'local-edit-receipt.json'), JSON.stringify({...result, status: 'VERIFIED_ARTIFACT_FACTS_NOT_TOOL_COMPLETION'}, null, 2) + '\n', {flag: 'wx', mode: 0o600});
    assertNotCancelled(signal);
  } catch (error) {
    const code = typeof error.code === 'string' ? error.code : 'EMPLOYEE_H264_FAILED';
    if (code.includes('KILL_FAILED')) cleanup = 'UNKNOWN_WRITERS_RETAINED';
    result = {status: cleanup !== 'OWNED_GROUP_STOPPED' ? 'FAILED'
      : signal?.aborted || code.includes('CANCELLED') ? 'CANCELLED'
      : code.includes('TIMEOUT') ? 'TIMED_OUT' : 'FAILED', error_code: code};
  }
  if (cleanup === 'OWNED_GROUP_STOPPED') {
    try { runs.assertOwned(lease); runs.finish(lease); }
    catch { cleanup = 'UNKNOWN_LEASE_STATE'; result = {status: 'FAILED', error_code: 'EMPLOYEE_H264_LEASE_FINALIZATION_FAILED'}; }
  }
  return {schema_version: 'baishang-local-h264.v1', ...result, output_root: lease, cleanup_status: cleanup,
    confinement: 'MACOS_SEATBELT_EVERY_MEDIA_STAGE', retry_unconfined: false,
    lineage_status: 'NOT_VERIFIED_FOR_PUBLISH', ready_status: 'NOT_REGISTERED',
    platform_verification: 'NOT_RUN', maintenance_authority: 'NONE'};
}
