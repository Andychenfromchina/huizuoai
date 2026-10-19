import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { parse } from 'node:path';
import { normalizeLocalMaterialsRoot } from '@baishang-ai/dsh-ui-copy/local-materials';

// Point-in-time metadata/access checks only. No probe file, directory creation,
// content reads or authorization to perform later file operations.
export async function inspectLocalMaterialsRoot(root, signal) {
  const result = status => ({ root, status, check: 'METADATA_AND_ACCESS_ONLY', writeVerified: false });
  try {
    if (signal?.aborted) return result('CHANGED');
    if (normalizeLocalMaterialsRoot(root) !== root) return result('UNKNOWN');
    const physical = await realpath(root);
    if (signal?.aborted) return result('CHANGED');
    if (physical === parse(physical).root) return result('PATH_TOO_BROAD');
    const before = await stat(root);
    if (signal?.aborted) return result('CHANGED');
    if (!before.isDirectory()) return result('NOT_DIRECTORY');
    await access(root, constants.R_OK | constants.X_OK);
    if (signal?.aborted) return result('CHANGED');
    let status = 'ACCESSIBLE';
    try {
      await access(root, constants.W_OK);
    } catch (error) {
      if (error?.code !== 'EACCES' && error?.code !== 'EPERM' && error?.code !== 'EROFS') throw error;
      status = 'READ_ONLY';
    }
    if (signal?.aborted) return result('CHANGED');
    const after = await stat(root);
    if (signal?.aborted || !after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) {
      return result('CHANGED');
    }
    const latest = await realpath(root);
    if (signal?.aborted || physical !== latest) return result('CHANGED');
    return result(status);
  } catch (error) {
    if (signal?.aborted) return result('CHANGED');
    return result(error?.code === 'ENOENT' ? 'MISSING'
      : error?.code === 'ENOTDIR' ? 'NOT_DIRECTORY'
      : error?.code === 'EACCES' || error?.code === 'EPERM' ? 'ACCESS_DENIED'
      : error?.code === 'LOCAL_MATERIALS_PATH_TOO_BROAD' ? 'PATH_TOO_BROAD' : 'UNKNOWN');
  }
}
