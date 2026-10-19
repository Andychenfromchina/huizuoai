// The environment of every baishang_local_exec command (chat C, guard). No dependencies, so tests can import it.
// AG-04: the persona names no paths; commands get the App's own tools and roots from here, resolved from where
// this guard is installed (…/Resources/baishang-entry/app/input/guard/lib -> …/Resources/baishang-entry).
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENTRY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const APP_RESOURCES = resolve(ENTRY_ROOT, '..');
const MEDIA_BIN = join(ENTRY_ROOT, 'app/input/packages/dsh-media-runtime-darwin-arm64/bin');
/** Phase 3 (owner decision 14 Oct): the App's own Node, the same binary the App ships in Resources/runtime/node. */
export const BUNDLED_NODE = join(APP_RESOURCES, 'runtime/node/bin/node');
/** The existing bundled Python is advertised only while its executable is present. */
export const BUNDLED_PYTHON_RELATIVE = 'baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9';

export function commandEnvironment(tempRoot, workspace, { appResources = APP_RESOURCES, pythonRelative = BUNDLED_PYTHON_RELATIVE, exists = existsSync } = {}) {
  const node = join(appResources, 'runtime/node/bin/node');
  const python = pythonRelative ? join(appResources, pythonRelative) : null;
  const entry = join(appResources, 'baishang-entry');
  const mediaBin = join(entry, 'app/input/packages/dsh-media-runtime-darwin-arm64/bin');
  return {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TMPDIR: tempRoot,
    PYTHONDONTWRITEBYTECODE: '1',
    BAISHANG_OUTPUT_DIR: tempRoot,
    BAISHANG_FFMPEG: join(mediaBin, 'ffmpeg'),
    BAISHANG_FFPROBE: join(mediaBin, 'ffprobe'),
    BAISHANG_NODE: node,
    ...(python && exists(python) ? { BAISHANG_PYTHON: python } : {}),
    BAISHANG_SKILLS_ROOT: join(entry, 'app/input/preset/skills'),
    ...(typeof workspace === 'string' ? { BAISHANG_WORKSPACE: workspace } : {}),
  };
}
export { MEDIA_BIN };
