import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';

/** Host-owned state only. Request/proof JSON cannot redirect filesystem authority. */
export function poststartPaths() {
  const root = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  if (!isAbsolute(root) || root.includes('\0') || normalize(root) !== root) {
    throw new TypeError('POSTSTART_DSH_HOME_INVALID');
  }
  return Object.freeze({
    lockPath: join(root, 'locks', 'baishang-production-cold-sync.lock'),
    authRequestRoot: join(root, 'host-state', 'poststart-auth', 'requests'),
  });
}
