import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { PlatformBridgeError } from './contracts.js';

export const MEDIA_RUNTIME_PACKAGE = '@baishang-ai/dsh-media-runtime-darwin-arm64';

// BEGIN release proof binding: generated from the verified media runtime.
const proofManifestSha256 = '596dc3919e6ad3c96c500894d62e0f3f9019a54fe8c67ef488cb41fe85791622';
export const BUNDLED_MEDIA_RUNTIME_PINS = Object.freeze({
  ffmpeg: Object.freeze({ sha256: '00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04', version: '8.0.3-huizuo.11-subtitle-silence' }),
  ffprobe: Object.freeze({ sha256: '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8', version: '8.0.3-huizuo.11-subtitle-silence' }),
});
// END release proof binding.

const CAPABILITY_KINDS = ['filters', 'decoders', 'encoders', 'demuxers', 'muxers'];

function unavailable(code, message, extra = {}) {
  return Object.assign(new PlatformBridgeError(code, message, 503), extra);
}

/** Components a runtime manifest lacks, as `kind:name` strings. */
export function missingMediaCapabilities(manifest, needs = {}) {
  const missing = [];
  for (const kind of CAPABILITY_KINDS) {
    const have = new Set(Array.isArray(manifest?.capabilities?.[kind]) ? manifest.capabilities[kind] : []);
    // Demuxer names are listed as ffmpeg prints them, e.g. "mov,mp4,m4a,3gp,3g2,mj2".
    const names = kind === 'demuxers' ? new Set([...have].flatMap(entry => String(entry).split(','))) : have;
    for (const name of needs[kind] ?? []) if (!names.has(name)) missing.push(`${kind}:${name}`);
  }
  return missing;
}

/**
 * Resolve the bundled runtime's ffmpeg/ffprobe, pinned and capability-checked.
 * @param {{needs?: Record<string, string[]>, importRuntime?: () => Promise<any>}} [options]
 * `importRuntime` exists for tests; production always imports the bundled package.
 */
export async function resolveBundledMediaRuntime({ needs = {}, importRuntime = () => import(MEDIA_RUNTIME_PACKAGE) } = {}) {
  let runtime;
  try {
    const module = await importRuntime();
    runtime = await module.resolveMediaRuntime();
  } catch (error) {
    const code = typeof error?.code === 'string' && /^MEDIA_RUNTIME_[A-Z_]+$/u.test(error.code) ? error.code : 'MEDIA_RUNTIME_UNAVAILABLE';
    throw unavailable(code, '应用内置的媒体运行时不可用（需要 macOS arm64 上的汇作AI 内置 ffmpeg）');
  }
  if (runtime?.manifestSha256 !== proofManifestSha256 || typeof runtime.ffmpeg?.path !== 'string')
    throw unavailable('MEDIA_RUNTIME_PIN_MISMATCH', '内置媒体运行时的清单与本次发行不一致');
  // The runtime verified this manifest's hash before returning; re-read it only for the capability lists.
  const root = dirname(dirname(runtime.ffmpeg.path));
  const manifestBytes = await readFile(join(root, 'runtime-manifest.json')).catch(() => null);
  if (!manifestBytes || createHash('sha256').update(manifestBytes).digest('hex') !== runtime.manifestSha256)
    throw unavailable('MEDIA_RUNTIME_MANIFEST_UNREADABLE', '应用内置媒体运行时的清单无法读取');
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw unavailable('MEDIA_RUNTIME_MANIFEST_UNREADABLE', '应用内置媒体运行时的清单无法读取'); }
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (runtime[name]?.path !== join(root, manifest.binaries[name].path)
        || runtime[name].sha256 !== manifest.binaries[name].sha256
        || runtime[name].sha256 !== BUNDLED_MEDIA_RUNTIME_PINS[name].sha256)
      throw unavailable('MEDIA_RUNTIME_PIN_MISMATCH', `内置 ${name} 与已验证清单不一致`);
  }
  const missing = missingMediaCapabilities(manifest, needs);
  if (missing.length) throw unavailable('MEDIA_RUNTIME_CAPABILITY_MISSING',
    `应用内置的 ffmpeg 缺少本功能需要的组件：${missing.join(', ')}`, { missing });
  return Object.freeze({
    ffmpeg: Object.freeze({ path: runtime.ffmpeg.path, sha256: runtime.ffmpeg.sha256 }),
    ffprobe: Object.freeze({ path: runtime.ffprobe.path, sha256: runtime.ffprobe.sha256 }),
    version: runtime.version,
    manifestSha256: runtime.manifestSha256,
  });
}
