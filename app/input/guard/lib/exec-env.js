// The environment of every baishang_local_exec command (chat C, guard).
// Runtime entry points come from the same primary-runtime manifest used by Desktop and its smoke checks.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../../core/packages/skill/tool-workspace-dependencies/lib/index.js';

export const ENTRY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const APP_RESOURCES = resolve(ENTRY_ROOT, '..');
const MEDIA_BIN = join(ENTRY_ROOT, 'app/input/packages/dsh-media-runtime-darwin-arm64/bin');
const PRIMARY_RUNTIME = join(APP_RESOURCES, 'runtime/primary-runtime');
const RUNTIME_DEPENDENCIES = workspaceDependencyPaths(PRIMARY_RUNTIME, await readPrimaryRuntime(PRIMARY_RUNTIME));
if (RUNTIME_DEPENDENCIES.node === undefined) throw new Error('desktop product: primary runtime has no Node executable');
/** The product's separate Node, never the fused Electron executable. */
export const BUNDLED_NODE = RUNTIME_DEPENDENCIES.node;
/** The existing bundled Python is advertised only while its executable is present. */
export const BUNDLED_PYTHON_RELATIVE = 'baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9';

export function commandEnvironment(tempRoot, workspace, { appResources = APP_RESOURCES, pythonRelative = BUNDLED_PYTHON_RELATIVE, exists = existsSync } = {}) {
  const node = appResources === APP_RESOURCES ? BUNDLED_NODE
    : join(appResources, 'runtime/primary-runtime/dependencies/node/bin/node');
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
