import path from 'node:path';
import { realpathSync, promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/** Resolve only physical files within the packaged cover skill. */
export function mediaResource(relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
    || relative.includes('\\') || relative.includes('\0')
    || relative.split('/').some(part => !part || part === '.' || part === '..')) {
    const error = new Error('MEDIA_RESOURCE_PATH_INVALID');
    error.code = 'MEDIA_RESOURCE_PATH_INVALID';
    throw error;
  }
  const root = path.resolve(ROOT, '../../preset/skills/video-ip-cover-packaging');
  const filename = path.resolve(root, relative);
  if (!filename.startsWith(root + path.sep) || realpathSync(filename) !== filename) {
    const error = new Error('MEDIA_RESOURCE_PATH_INVALID');
    error.code = 'MEDIA_RESOURCE_PATH_INVALID';
    throw error;
  }
  return filename;
}

export const MEDIA_MANIFEST_PATH = mediaResource('references/portable-dependencies.json');
export const MEDIA_COVER_SCRIPT_PATH = mediaResource('scripts/render_default_covers.py');
export const MEDIA_FONT_ROOT = mediaResource('assets/fonts');

/** Reject aliases and require one physical file even when APFS path casing varies. */
export async function assertMediaPhysicalFile(filename) {
  const parts = [];
  for (let current = filename; current !== path.dirname(current); current = path.dirname(current)) parts.push(current);
  for (const item of parts) {
    if ((await fs.lstat(item)).isSymbolicLink()) {
      const error = new Error('MEDIA_RESOURCE_PATH_INVALID');
      error.code = 'MEDIA_RESOURCE_PATH_INVALID';
      throw error;
    }
  }
  const [before, actualPath] = await Promise.all([fs.lstat(filename), fs.realpath(filename)]);
  const actual = await fs.stat(actualPath);
  if (!before.isFile() || before.isSymbolicLink() || before.dev !== actual.dev || before.ino !== actual.ino) {
    const error = new Error('MEDIA_RESOURCE_PATH_INVALID');
    error.code = 'MEDIA_RESOURCE_PATH_INVALID';
    throw error;
  }
  return before;
}
