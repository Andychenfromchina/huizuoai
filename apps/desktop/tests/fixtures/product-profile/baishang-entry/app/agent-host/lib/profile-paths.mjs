// AG-04 — the shipped agent profile carries no machine paths.
//
// The template (profile-templates/profile-cordis.patch.yml) uses four placeholders, filled once at
// startup from Electron's real locations (CR-T5-AG04: called from prepareDesktopProductProfile):
//
//   {{appResources}}  app.getAppPath() resources root, e.g. /Applications/汇作AI.app/Contents/Resources
//   {{userData}}      app.getPath('userData'), e.g. ~/Library/Application Support/BaishangAI/official-electron/profile-v1/baishang-electron-v1
//   {{workspace}}     <userData>/workspace (the Host's managed workspace)
//   {{skillsRoot}}    <appResources>/baishang-entry/app/input/preset/skills
//
// `{{model}}` and `{{cwd}}` belong to the persona templater and are left alone.
// Pure module: no Electron or Host import, so the desktop main process, the eval and CI share it.
import { isAbsolute, resolve } from 'node:path';

export const PATH_PLACEHOLDERS = Object.freeze(['appResources', 'userData', 'workspace', 'skillsRoot']);
const TOKEN = /\{\{(appResources|userData|workspace|skillsRoot)\}\}/g;
const ANY_PATH_TOKEN = /\{\{(?:appResources|userData|workspace|skillsRoot)\}\}/;

/** Values a profile must never contain after filling (another machine, the retired bundle or data root). */
export const FORBIDDEN_AFTER_FILL = Object.freeze([
  { id: 'retired-bundle', rx: /百商AI\.app/u },
  { id: 'retired-data-root', rx: /BaishangAI\/rc2-[0-9a-f]{12}/u },
  { id: 'unfilled-placeholder', rx: ANY_PATH_TOKEN },
]);

function checkRoots(roots) {
  for (const k of PATH_PLACEHOLDERS) {
    const v = roots?.[k];
    if (typeof v !== 'string' || !isAbsolute(v) || resolve(v) !== v || /[\0\r\n]/u.test(v) || v === '/') throw new Error(`AG04_PATH_ROOT_INVALID: ${k}`);
  }
}

/**
 * Return a deep copy of `profile` with every placeholder replaced, inside any string (whole value,
 * embedded path or persona text). Throws if a placeholder survives or a forbidden value appears,
 * so a broken template fails startup loudly instead of handing the model a wrong path.
 */
export function fillProfilePlaceholders(profile, roots, { homeDir } = {}) {
  checkRoots(roots);
  const fill = s => s.replace(TOKEN, (_, k) => roots[k]);
  const walk = v => typeof v === 'string' ? fill(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  const out = walk(profile);
  const problems = findPathProblems(out, { homeDir });
  if (problems.length) throw new Error('AG04_PROFILE_PATH_CHECK_FAILED: ' + problems.slice(0, 5).map(p => `${p.rule} at ${p.at}`).join('; '));
  return out;
}

/** List path problems in a filled profile: forbidden values, and /Users/<x> homes that are not this user's. */
export function findPathProblems(value, { homeDir } = {}) {
  const problems = [];
  const visit = (v, at) => {
    if (typeof v === 'string') {
      for (const f of FORBIDDEN_AFTER_FILL) if (f.rx.test(v)) problems.push({ rule: f.id, at });
      for (const m of v.matchAll(/\/Users\/([^/\s'"]+)/gu)) if (!homeDir || !(`/Users/${m[1]}` === homeDir || homeDir.startsWith(`/Users/${m[1]}/`))) problems.push({ rule: 'foreign-home', at });
    } else if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${at}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, at ? `${at}.${k}` : k);
  };
  visit(value, '');
  return problems;
}

/** Roots derived the way the desktop Host derives them (dataRoot = dirname(dshHome)). */
export function rootsFromHostPaths({ resourcesRoot, dataRoot, workspaceRoot }) {
  return { appResources: resourcesRoot, userData: dataRoot, workspace: workspaceRoot, skillsRoot: `${resourcesRoot}/baishang-entry/app/input/preset/skills` };
}
