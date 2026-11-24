// stage2-r68 migration note: adapted from the R71 source tree
// (tests/migration/character-resources/runtime-resolution.mjs, sha256 d9da2336…).
// The only change is the createRequire anchor below: the R71 tree resolves test-time
// bare specifiers from core/package.json (its core/ subproject); the candidate has no
// core/ layer, so the repository-root package.json is the resolution anchor instead.
import { registerHooks, createRequire } from 'node:module';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
export const canonicalRoot = fileURLToPath(new URL('../../../', import.meta.url));
const base = pathToFileURL(canonicalRoot).href, roots = new Set(), seen = new Map();
const require = createRequire(canonicalRoot + 'package.json'), sha = b => createHash('sha256').update(b).digest('hex');
export function registerFixtureRoot(root) { roots.add(pathToFileURL(root + '/').href); }
if (process.env.HUIZUO_CHARACTER_FIXTURE_ROOT) registerFixtureRoot(process.env.HUIZUO_CHARACTER_FIXTURE_ROOT);
registerHooks({
  resolve(id, context, next) {
    try { return next(id, context); } catch (error) {
      if (!['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code)) throw error;
      for (const fixture of roots) {
        const absolute = id.startsWith('file:') ? id : context.parentURL && id.startsWith('.') ? new URL(id, context.parentURL).href : null;
        if (absolute?.startsWith(fixture)) {
          // A missing current character module is a failure, never a legacy-source fallback.
          if (absolute.includes('/dsh-character-settings/')) throw error;
          return next(absolute.replace(fixture, base), context);
        }
        if (context.parentURL?.startsWith(fixture) && !id.startsWith('.') && !id.startsWith('/') && !id.includes(':'))
          return next(id, { ...context, parentURL: context.parentURL.replace(fixture, base) });
      }
      if (!id.startsWith('.') && !id.startsWith('/') && !id.includes(':')) return next(require.resolve(id), context);
      throw error;
    }
  },
  load(url, context, next) {
    if (url.startsWith('file:')) { const path = fileURLToPath(url), b = fs.readFileSync(path); seen.set(path, { path, bytes: b.length, sha256: sha(b) }); }
    return next(url, context);
  }
});
process.on('exit', () => {
  if (process.env.INPUT_AUDIT_LOG) fs.appendFileSync(process.env.INPUT_AUDIT_LOG, JSON.stringify({ pid: process.pid,
    inputs: [...seen.values()].map(row => ({ ...row, unchangedAtExit: fs.existsSync(row.path) && sha(fs.readFileSync(row.path)) === row.sha256 })),
    scope: 'Ordinary test dependency resolution only; fixture files may already be removed by test teardown; not an App Host' }) + '\n');
});
