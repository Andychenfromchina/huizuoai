// The app's bundled media runtime is the only source of ffmpeg/ffprobe for this
// package (product decision, 12 Oct 2026): no developer folders, no PATH, no
// caller-chosen binary. `@baishang-ai/dsh-media-runtime-darwin-arm64` verifies
// its own manifest hash, every binary's SHA-256 and Mach-O shape; this module
// additionally pins the binaries this package was built against and checks that
// the runtime build contains every component a caller needs.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { PlatformBridgeError } from './contracts.js';

export const MEDIA_RUNTIME_PACKAGE = '@baishang-ai/dsh-media-runtime-darwin-arm64';

// The runtime shipped in 汇作AI.app (runtime-manifest.json, version
// 0.1.4-ffmpeg8.0.3.publishing-candidate.1). A different runtime build fails
// closed until these pins are updated on purpose.
export const BUNDLED_MEDIA_RUNTIME_PINS = Object.freeze({
  ffmpeg: Object.freeze({ sha256: '06b7d793c16814b834df46eb481b66e24e8c96a1481f1641239854fd1b3c1c64', version: '8.0.3' }),
  ffprobe: Object.freeze({ sha256: 'a1f30e8cd21e08413fe5ec33dc9575c4eaf285f3d5379fb9a4be1e142486920c', version: '8.0.3' }),
});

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
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (typeof runtime?.[name]?.path !== 'string' || runtime[name].sha256 !== BUNDLED_MEDIA_RUNTIME_PINS[name].sha256)
      throw unavailable('MEDIA_RUNTIME_PIN_MISMATCH', `应用内置的 ${name} 与本插件固定的版本不一致`);
  }
  // The runtime verified this manifest's hash before returning; re-read it only for the capability lists.
  const manifestBytes = await readFile(join(dirname(dirname(runtime.ffmpeg.path)), 'runtime-manifest.json')).catch(() => null);
  if (!manifestBytes || (typeof runtime.manifestSha256 === 'string' &&
      createHash('sha256').update(manifestBytes).digest('hex') !== runtime.manifestSha256))
    throw unavailable('MEDIA_RUNTIME_MANIFEST_UNREADABLE', '应用内置媒体运行时的清单无法读取');
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw unavailable('MEDIA_RUNTIME_MANIFEST_UNREADABLE', '应用内置媒体运行时的清单无法读取'); }
  const missing = missingMediaCapabilities(manifest, needs);
  if (missing.length) throw unavailable('MEDIA_RUNTIME_CAPABILITY_MISSING',
    `应用内置的 ffmpeg 缺少本功能需要的组件：${missing.join(', ')}`, { missing });
  return Object.freeze({
    ffmpeg: Object.freeze({ path: runtime.ffmpeg.path, sha256: runtime.ffmpeg.sha256 }),
    ffprobe: Object.freeze({ path: runtime.ffprobe.path, sha256: runtime.ffprobe.sha256 }),
    version: typeof runtime.version === 'string' ? runtime.version : null,
  });
}
