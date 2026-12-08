import { accessSync, constants, lstatSync, realpathSync, readdirSync, readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, dirname, basename, resolve } from 'node:path';

// One module instance is shared by the employee guard, localExec and Ark Host owner.
const activeOutputsByRoot = new Map();
const identitiesByRoot = new Map();
export function activeOutputsFor(root) {
  if (!activeOutputsByRoot.has(root)) activeOutputsByRoot.set(root, new Set());
  return activeOutputsByRoot.get(root);
}
export const FINISHED_RUN = '{"schema_version":"baishang-local-exec-finished.v1","cleanup_status":"OWNED_GROUP_STOPPED"}\n';
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;
function directory(path, userSelectedRoot = false, accessMode = constants.X_OK) {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== path) {
    throw Error('EMPLOYEE_HOST_RUN_DIRECTORY_INVALID');
  }
  if (userSelectedRoot) accessSync(path, accessMode);
  else if (info.uid !== process.getuid() || (info.mode & 0o077) !== 0) throw Error('EMPLOYEE_HOST_RUN_DIRECTORY_INVALID');
  return info;
}
function runIdentity(root, path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path !== resolve(path) || dirname(path) !== root || !/^run-[A-Za-z0-9]+$/.test(basename(path))) {
    throw Error('EMPLOYEE_HOST_RUN_PATH_INVALID');
  }
  return directory(path);
}
const markerPath = (root, path) => join(root, '.finished-' + basename(path) + '.json');
function isFinished(root, path) {
  try {
    const marker = markerPath(root, path), st = lstatSync(marker);
    return st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.uid === process.getuid()
      && st.size === Buffer.byteLength(FINISHED_RUN) && readFileSync(marker, 'utf8') === FINISHED_RUN;
  } catch { return false; }
}

// Existing Host runs remain immutable inputs; an explicit parent never reopens them.
export function isHostRunPath(path) {
  for (let at = path; at !== dirname(at); at = dirname(at)) {
    const parent = dirname(at);
    if (activeOutputsByRoot.get(parent)?.has(at) || (/^run-[A-Za-z0-9]+$/.test(basename(at)) && isFinished(parent, at))) return true;
  }
  return false;
}

// Host-selected root only. No worker/model controls this factory or its lease map.
// A marker proves stopped writers, never exit0, preparation success or provider success.
export function createHostRuns(outputRoot, { userSelectedRoot = false } = {}) {
  if (typeof userSelectedRoot !== 'boolean') throw Error('EMPLOYEE_HOST_RUN_ROOT_INVALID');
  if (typeof outputRoot !== 'string' || !isAbsolute(outputRoot) || outputRoot !== resolve(outputRoot)) throw Error('EMPLOYEE_HOST_RUN_ROOT_INVALID');
  if (userSelectedRoot && isHostRunPath(outputRoot)) throw Error('EMPLOYEE_HOST_RUN_PARENT_IS_PRIOR_RUN');
  const rootIdentity = directory(outputRoot, userSelectedRoot);
  const active = activeOutputsFor(outputRoot);
  if (!identitiesByRoot.has(outputRoot)) identitiesByRoot.set(outputRoot, new Map());
  const identities = identitiesByRoot.get(outputRoot);
  const checkRoot = (accessMode) => {
    if (!sameIdentity(directory(outputRoot, userSelectedRoot, accessMode), rootIdentity)) throw Error('EMPLOYEE_HOST_RUN_ROOT_DRIFT');
  };
  const assertOwned = (path, { finished = false, allowFinished = false } = {}) => {
    if (typeof finished !== 'boolean' || typeof allowFinished !== 'boolean') throw Error('EMPLOYEE_HOST_RUN_STATE_INVALID');
    checkRoot();
    const info = runIdentity(outputRoot, path), expected = identities.get(path);
    if (expected && !sameIdentity(info, expected)) throw Error('EMPLOYEE_HOST_RUN_IDENTITY_DRIFT');
    if (active.has(path)) {
      if (!expected || finished || isFinished(outputRoot, path)) throw Error('EMPLOYEE_HOST_RUN_NOT_FINISHED');
    } else if (!(finished || allowFinished) || !isFinished(outputRoot, path)) {
      throw Error('EMPLOYEE_HOST_RUN_NOT_OWNED');
    }
    return path;
  };
  return Object.freeze({
    allocate() {
      checkRoot(constants.X_OK | constants.W_OK);
      const path = mkdtempSync(join(outputRoot, 'run-'));
      identities.set(path, runIdentity(outputRoot, path));
      active.add(path);
      return path;
    },
    assertOwned,
    finish(path) {
      // Host callers must first stop all writers, including provider downloads.
      assertOwned(path, { allowFinished: true });
      if (!active.has(path)) return path; // Valid completed run: no rewrite.
      checkRoot(constants.X_OK | constants.W_OK);
      writeFileSync(markerPath(outputRoot, path), FINISHED_RUN, { flag: 'wx', mode: 0o600 });
      active.delete(path);
      return path;
    },
  });
}

export function completedOutputs(policy) {
  if (!policy.outputRoot) return [];
  const runs = createHostRuns(policy.outputRoot);
  return readdirSync(policy.outputRoot).filter(name => /^run-[A-Za-z0-9]+$/.test(name))
    .map(name => join(policy.outputRoot, name)).filter(path => {
      try { runs.assertOwned(path, { finished: true }); return true; } catch { return false; }
    });
}
