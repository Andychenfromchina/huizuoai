// The harness client already unwraps the transport result.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export function postprocessArtifacts(receipt) {
  if (!isAbsolute(receipt?.output_root ?? '') || !Array.isArray(receipt.artifacts)) throw new Error('POSTPROCESS_ARTIFACTS_UNVERIFIED');
  const artifacts = receipt.artifacts;
  // Current render receipts use kind=transcript for subtitle sidecars; metadata
  // or a filename mentioned in free text is not a produced subtitle/cover.
  const selected = {
    video: artifacts.find((a) => a.kind === 'video' && a.role === 'final-video') ?? artifacts.find((a) => a.kind === 'video'),
    subtitle: artifacts.find((a) => ['transcript', 'subtitle'].includes(a.kind) && /\.(srt|vtt|ass)$/i.test(a.path ?? '')),
    cover: artifacts.find((a) => a.kind === 'cover'),
  };
  return Object.fromEntries(Object.entries(selected).map(([kind, artifact]) => {
    if (!artifact?.path || !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')) throw new Error(`POSTPROCESS_ARTIFACTS_UNVERIFIED ${kind}`);
    const path = resolve(receipt.output_root, artifact.path);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size === 0 || (artifact.bytes !== undefined && artifact.bytes !== stat.size)
      || createHash('sha256').update(readFileSync(path)).digest('hex') !== artifact.sha256) throw new Error(`POSTPROCESS_ARTIFACTS_UNVERIFIED ${kind}`);
    return [kind, path];
  }));
}

export async function retryPostprocess(client, endpoint, source) {
  const fail = (code) => { throw Object.assign(new Error(code), { code }); };
  if (endpoint !== 'videoSettings/works' || !source?.workId || !source.sessionId
    || !Number.isSafeInteger(source.version) || source.version < 1) fail('POSTPROCESS_RETRY_INPUT');
  const identity = await client.call('videoSettings/call', { action: 'readIdentity' });
  if (identity?.ok !== true || identity.action !== 'readIdentity' || !identity.ownerKey || !identity.ownerEpoch) fail('POSTPROCESS_IDENTITY_UNAVAILABLE');
  const bound = { ownerEpoch: identity.ownerEpoch, workId: source.workId, version: source.version };
  // Basic projection reads the selected card without collecting another provider result.
  const detail = await client.call(endpoint, { action: 'detail', ...bound, projection: 'basic' });
  const work = detail?.work;
  if (detail?.ok !== true || detail.action !== 'detail' || detail.ownerKey !== identity.ownerKey
    || work?.workId !== source.workId || work.sourceSessionId !== source.sessionId || work.selectedVersion !== source.version
    || work.postprocess?.state !== 'FAILED' || work.postprocess.retryAvailable !== true
    || !work.progress?.actions?.some((action) => action.action === 'resumeGeneration' && action.enabled === true)) fail('POSTPROCESS_RETRY_UNAVAILABLE');
  // Exactly one explicit action. A timeout or consumed recovery is not automatically retried.
  const response = await client.call(endpoint, { action: 'resumeGeneration', ...bound }, { timeoutMs: 5 * 60_000 });
  const result = response?.result;
  if (response?.ok !== true || response.action !== 'resumeGeneration' || response.ownerKey !== identity.ownerKey
    || result?.schema_version !== 'baishang-video-settings-render.v1' || result.work_id !== source.workId
    || result.session_id !== source.sessionId || !Number.isSafeInteger(result.version) || result.version <= source.version) fail('POSTPROCESS_RESULT_UNVERIFIED');
  return result;
}
