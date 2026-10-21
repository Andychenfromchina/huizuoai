import { fileURLToPath } from 'node:url';
import { manifestSha256 } from './binding.mjs';
import { resolveFixedRuntime } from './lib/resolve.mjs';

const packageRoot = fileURLToPath(new URL('.', import.meta.url));
// Import/mount is lazy. There is no environment, PATH, caller path or fallback.
export function resolveMediaRuntime() {
  return resolveFixedRuntime(packageRoot, manifestSha256);
}
