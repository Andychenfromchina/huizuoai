import { AsyncLocalStorage } from 'node:async_hooks';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { PlatformBridgeError, bytesDigest, canonicalDigest } from './contracts.js';

// A durable reference to an existing work version, never an encoded arbitrary
// filesystem root. Only the native Host handoff (or original read-only receipt
// reader) may resolve it. No second publisher, file copy or publication ID.
export const HOST_MANIFEST_PREFIX = '__huizuo_work_manifest__/';
const identity = value => value?.[Symbol.for('cordis.original')] ?? value;
const reject = () => { throw new PlatformBridgeError('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', '清单未绑定当前任务的已授权作品版本', 400); };
const hash = value => /^[a-f0-9]{64}$/.test(value ?? '');
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 300 && !/[\x00-\x1f\x7f]/.test(value);
export const encodeHostManifestReference = row => HOST_MANIFEST_PREFIX + Buffer.from(JSON.stringify(row)).toString('base64url') + '.json';

async function bytesAt(path) {
  if (!isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) reject();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > 1048576) reject();
    const bytes = await file.readFile(), after = await file.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) reject();
    return bytes;
  } finally { await file.close(); }
}

export function contentWithoutModes(value) {
  const copy = structuredClone(value);
  delete copy.publication_modes;
  for (const plan of Object.values(copy.platforms ?? {}))
    for (const key of ['schedule','visibility','schedule_policy','schedule_frozen_at']) delete plan[key];
  return copy;
}

export function createHostManifestAccess(ctx, sessionAuthority, isClosed) {
  const scope = new AsyncLocalStorage();
  async function resolveReference(reference, frozenBytes = null) {
    if (!reference.startsWith(HOST_MANIFEST_PREFIX)) return null;
    const active = scope.getStore();
    if (!active || isClosed() || !active.readOnly && active.reference !== reference) reject();
    let row;
    try { row = JSON.parse(Buffer.from(reference.slice(HOST_MANIFEST_PREFIX.length, -5), 'base64url').toString()); } catch { reject(); }
    if (!Array.isArray(row) || row.length !== 6 || encodeHostManifestReference(row) !== reference) reject();
    const [sessionId, taskId, workId, version, fileName, sha256] = row;
    if (![sessionId, taskId, workId, fileName].every(text) || !Number.isSafeInteger(version) || version < 1
      || fileName !== basename(fileName) || /[\\/]/.test(fileName) || !hash(sha256)) reject();
    const works = ctx.get('videoWorks'), paths = ctx.get('videoSettingsBindings');
    if (typeof works?.getBoundExecution !== 'function' || typeof paths?.assertContentReadPath !== 'function') reject();
    const read = works.getBoundExecution, allowPath = paths.assertContentReadPath;
    const check = () => {
      if (isClosed() || identity(ctx.get('videoWorks')) !== identity(works) || identity(ctx.get('videoSettingsBindings')) !== identity(paths)
        || works.getBoundExecution !== read || paths.assertContentReadPath !== allowPath) reject();
      active.signal?.throwIfAborted(); active.member?.assertCurrent();
    };
    check();
    const task = { sessionId, taskId }, bound = await read.call(works, task, version, { sessionId }, active.signal);
    check();
    const receipt = bound?.receipt, reservation = bound?.reservation;
    if (bound?.status !== 'COMPLETED' || canonicalDigest(bound.task) !== canonicalDigest(task)
      || typeof bound.authority?.check !== 'function' || typeof bound.authority?.assertCurrent !== 'function'
      || receipt?.schema_version !== 'baishang-video-settings-render.v1'
      || receipt.session_id !== sessionId || receipt.task_id !== taskId || receipt.work_id !== workId || receipt.version !== version
      || reservation?.workId !== workId || reservation.version !== version || reservation.operationId !== receipt.operation_id
      || !text(receipt.operation_id) || !text(receipt.reservation_id) || reservation.reservationId !== receipt.reservation_id
      || !hash(receipt.manifest_sha256) || !isAbsolute(receipt.output_root ?? '') || resolve(receipt.output_root) !== receipt.output_root
      || !text(receipt.manifest_path) || basename(receipt.manifest_path) !== receipt.manifest_path) reject();
    const original = join(receipt.output_root, receipt.manifest_path), path = join(receipt.output_root, fileName);
    const assertCurrent = async () => { check(); await bound.authority.assertCurrent(); check(); bound.authority.check(); };
    await assertCurrent();
    const sealedRead = active.readOnly && frozenBytes !== null;
    paths.assertContentReadPath(original, {allowMissing:sealedRead}); paths.assertContentReadPath(path, {allowMissing:sealedRead});
    const bytes = frozenBytes ?? await bytesAt(path);
    if (bytesDigest(bytes) !== sha256) reject();
    if (path === original) {
      if (sha256 !== receipt.manifest_sha256) reject();
    } else {
      // Host visibility/schedule choices are a new sibling manifest with the
      // original content unchanged. The original render receipt stays intact.
      if (fileName !== basename(original).replace(/\.json$/i, '') + '.modes-' + sha256.slice(0,12) + '.json') reject();
      if (!sealedRead) {
        const base = await bytesAt(original);
        if (bytesDigest(base) !== receipt.manifest_sha256
          || canonicalDigest(contentWithoutModes(JSON.parse(base))) !== canonicalDigest(contentWithoutModes(JSON.parse(bytes)))) reject();
      }
    }
    await assertCurrent();
    return { path, bytes, assertCurrent, assertAssetPath: path => paths.assertContentReadPath(path),
      workRevision: structuredClone({task,workId,version,baseVersion:receipt.redo_of_version??null,request:bound.identities?.workActionRequest??null,
        ...(hash(bound.snapshot?.ingest?.originalSource?.sha256)?{sourceSha256:bound.snapshot.ingest.originalSource.sha256}:{})}) };
  }
  return Object.freeze({
    resolve: resolveReference,
    assertCurrent: () => scope.getStore()?.current?.(),
    readOnly: run => scope.run({ readOnly:true }, run),
    async withManifest(path, exec, binding, run) {
      if (!binding || !isAbsolute(path) || resolve(path) !== path) reject();
      const agent = ctx.agents?.get(exec.agent?.session?.id);
      if (!agent || identity(agent.session) !== identity(exec.agent.session)) reject();
      const member = sessionAuthority.captureMember({ ...exec, agent });
      if (binding.sessionId !== agent.session.id || !hash(binding.sha256)) reject();
      const reference = encodeHostManifestReference([binding.sessionId,binding.taskId,binding.workId,binding.version,basename(path),binding.sha256]);
      const active = { reference, member, signal:exec.signal };
      return scope.run(active, async () => {
        const loaded = await resolveReference(reference);
        if (loaded.path !== path) reject();
        await loaded.assertCurrent();
        active.current = loaded.assertCurrent;
        return run(reference);
      });
    },
  });
}
