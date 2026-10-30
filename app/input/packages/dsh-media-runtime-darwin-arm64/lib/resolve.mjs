import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { release } from 'node:os';
import { dirname, join, resolve, parse } from 'node:path';
import { inspectMachO } from './macho.mjs';
import { parseStrict, keys, need } from './strict-json.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const binaries = Object.freeze({ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', helper: 'baishang-media-helper'});
function assertDirectoryChain(path) {
  for (let at = path;; at = dirname(at)) {
    const s = lstatSync(at);
    need(s.isDirectory() && !s.isSymbolicLink(), 'MEDIA_RUNTIME_DIRECTORY_INVALID');
    if (at === parse(at).root) break;
  }
}
export function readBound(path, maxBytes, executable = false) {
  let fd;
  try {
    assertDirectoryChain(dirname(path));
    const first = lstatSync(path);
    need(first.isFile() && !first.isSymbolicLink() && first.nlink === 1, 'MEDIA_RUNTIME_FILE_INVALID');
    need(first.size > 0 && first.size <= maxBytes, 'MEDIA_RUNTIME_SIZE_INVALID');
    if (executable) need((first.mode & 0o111) !== 0 && (first.mode & 0o022) === 0, 'MEDIA_RUNTIME_MODE_INVALID');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const held = fstatSync(fd);
    for (const key of ['dev','ino','mode','uid','gid','nlink','size','mtimeMs','ctimeMs']) need(held[key] === first[key], 'MEDIA_RUNTIME_CHANGED');
    need(held.isFile() && held.nlink === 1 && held.size > 0 && held.size <= maxBytes, 'MEDIA_RUNTIME_SIZE_INVALID');
    // Allocation and reads remain bounded even if the same inode grows concurrently.
    const bytes = Buffer.alloc(held.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, Math.min(1024 * 1024, bytes.length - offset), offset);
      need(count > 0, 'MEDIA_RUNTIME_CHANGED'); offset += count;
    }
    need(readSync(fd, Buffer.alloc(1), 0, 1, held.size) === 0, 'MEDIA_RUNTIME_CHANGED');
    const end = fstatSync(fd), pathEnd = lstatSync(path);
    for (const now of [end, pathEnd]) need(now.dev === held.dev && now.ino === held.ino && now.size === held.size && now.mtimeMs === held.mtimeMs && now.ctimeMs === held.ctimeMs && now.nlink === 1, 'MEDIA_RUNTIME_CHANGED');
    need(bytes.length === held.size, 'MEDIA_RUNTIME_CHANGED');
    return bytes;
  } finally { if (fd !== undefined) closeSync(fd); }
}

// Internal, unexported package implementation. Public callers cannot select a root.
export function resolveFixedRuntime(root, expectedManifestSha) {
  try {
    need(process.platform === 'darwin' && process.arch === 'arm64', 'MEDIA_RUNTIME_TARGET_UNSUPPORTED');
    root = resolve(root);
    assertDirectoryChain(root);
    need(realpathSync(root) === root, 'MEDIA_RUNTIME_DIRECTORY_INVALID');
    const manifestBytes = readBound(join(root, 'runtime-manifest.json'), 128 * 1024);
    need(sha(manifestBytes) === expectedManifestSha, 'MEDIA_RUNTIME_MANIFEST_HASH_MISMATCH');
    const manifest = parseStrict(manifestBytes, 128 * 1024);
    need(manifest.schema_version === 'baishang-media-runtime.v1' && manifest.target === 'darwin-arm64' && manifest.distribution === 'LGPL_ONLY_NO_NONFREE', 'MEDIA_RUNTIME_MANIFEST_INVALID');
    // Only whole macOS major floors are supported by this runtime manifest.
    need(/^(13|14|15)\.0$/.test(manifest.minimum_macos), 'MEDIA_RUNTIME_MANIFEST_INVALID');
    if (Number(release().split('.')[0]) < Number(manifest.minimum_macos.split('.')[0]) + 9) {
      const error = new Error(`此媒体运行时需要 macOS ${manifest.minimum_macos} 或更新版本。`);
      error.code = 'MEDIA_RUNTIME_OS_UNSUPPORTED'; error.minimumMacOS = manifest.minimum_macos;
      throw error;
    }
    keys(manifest.binaries, Object.keys(binaries));
    const result = {};
    for (const [name, basename] of Object.entries(binaries)) {
      const pin = manifest.binaries[name];
      keys(pin, ['path', 'sha256', 'size']);
      need(pin.path === 'bin/' + basename && /^[a-f0-9]{64}$/.test(pin.sha256) && Number.isSafeInteger(pin.size), 'MEDIA_RUNTIME_MANIFEST_INVALID');
      const path = join(root, pin.path), bytes = readBound(path, 32 * 1024 * 1024, true);
      need(bytes.length === pin.size && sha(bytes) === pin.sha256, 'MEDIA_RUNTIME_BINARY_HASH_MISMATCH');
      const m = inspectMachO(bytes);
      need(m.arch === 'arm64' && m.platform === 'darwin' && m.filetype === 2 && m.rpaths.length === 0, 'MEDIA_RUNTIME_MACHO_INVALID');
      need(m.minimumMacOS !== null && Number(m.minimumMacOS.split('.')[0]) <= Number(manifest.minimum_macos.split('.')[0])
        && (Number(m.minimumMacOS.split('.')[0]) < Number(manifest.minimum_macos.split('.')[0]) || m.minimumMacOS.endsWith('.0.0')),
        'MEDIA_RUNTIME_MINIMUM_OS_MISMATCH');
      need(m.loads.every(p => p.startsWith('/usr/lib/') || p.startsWith('/System/Library/Frameworks/')), 'MEDIA_RUNTIME_EXTERNAL_LIBRARY');
      result[name] = Object.freeze({path, sha256: pin.sha256});
    }
    return Object.freeze({...result, manifestSha256: expectedManifestSha, version: manifest.version, dependencyStatus: 'EMBEDDED_FIXED_RUNTIME'});
  } catch (error) {
    if (error.code?.startsWith('MEDIA_RUNTIME_')) throw error;
    const safe = new Error('MEDIA_RUNTIME_UNAVAILABLE'); safe.code = 'MEDIA_RUNTIME_UNAVAILABLE'; throw safe;
  }
}
