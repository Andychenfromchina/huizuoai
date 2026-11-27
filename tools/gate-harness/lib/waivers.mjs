// Owner waivers (GATE-VERDICT-RULES rule 9). Pure functions, so the rule is unit-tested.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The build number of a tree, from `baishang-entry/desktop-runtime.json` `buildId` (…-build85-…); null if unknown. */
export function buildNumberOf(buildId) {
  const m = /build(\d+)/.exec(String(buildId ?? ''));
  return m ? Number(m[1]) : null;
}

/** Every waiver in `<dir>/waivers-*.json`. */
export function loadWaivers(dir) {
  return readdirSync(dir).filter((n) => /^waivers-.*\.json$/.test(n))
    .flatMap((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')).waivers.map((w) => ({ ...w, file: `manifests/${n}` })));
}

/** The waivers in force for a tree: only those whose `builds` list holds the tree's build number. */
export function waiversFor(waivers, buildNumber) {
  return waivers.filter((w) => Array.isArray(w.builds) && buildNumber !== null && w.builds.includes(buildNumber));
}

/**
 * "No retry offered" for a billing failure, and nothing else: inspect answered, well formed, `available: false`.
 * An inspect that threw, a malformed answer, no failed turn, or an offered retry are never waivable.
 */
export function retryNotOffered(res) {
  const o = res?.offer;
  return !!o && typeof o === 'object' && !('error' in o) && o.available === false && typeof o.consumed === 'boolean';
}

/** Mark the waivable checks of a gate result WAIVED and recompute its status. Returns the waiver ids applied. */
export function applyWaivers(result, inForce) {
  const applied = [];
  for (const c of result.checks ?? []) {
    const w = inForce.find((x) => x.id === c.waivable && x.gates.includes(result.id));
    if (!w || c.ok === true || c.ok === 'NA') continue;
    c.ok = 'WAIVED'; c.waivedBy = { id: w.id, by: w.by, at: w.at, decision: w.decision, file: w.file };
    c.detail = `WAIVED by the ${w.by} (${w.at}: "${w.decision}"): ${c.detail ?? ''}`.slice(0, 1200);
    applied.push(w.id);
  }
  if (!applied.length || !['PASS', 'FAIL'].includes(result.status)) return applied;
  const failed = result.checks.filter((c) => c.ok === false), unknown = result.checks.filter((c) => ![true, false, 'NA', 'WAIVED'].includes(c.ok));
  result.status = failed.length || unknown.length ? 'FAIL' : 'PASS';
  result.reason = failed.length ? failed.map((c) => `${c.name}: ${c.detail}`).join('; ') : unknown.length ? `not proven: ${unknown.map((c) => c.name).join(', ')}` : `all checks passed, ${[...new Set(applied)].join(', ')} waived`;
  result.waived = [...new Set(applied)];
  return applied;
}
