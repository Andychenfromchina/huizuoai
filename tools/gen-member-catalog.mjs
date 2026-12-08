#!/usr/bin/env node
// Generate the shipped member catalog from the current canonical source and membership outputs.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';

export const FAMILIES = Object.freeze({
  publish:    { dirs: ['app/input/packages/dsh-platform-publish/lib'] },
  ark:        { dirs: ['app/input/packages/dsh-ark-generation/lib'] },
  delivery:   { dirs: ['app/input/packages/dsh-delivery-results/lib'] },
  media:      { dirs: ['app/input/packages/dsh-reference-media-analysis/lib'] },
  guard:      { dirs: ['app/input/guard/lib'] },
  // New in v2:
  agent:      { dirs: ['app/agent-host/lib'] },
  host:       { dirs: ['app'], shallow: true },               // app/*.mjs (membership-*, session-owner, video-settings host …)
  local:      { dirs: ['app/input/packages/dsh-local-media-drawing'], shallow: true },
  video:      { dirs: [
    ['packages/settings/video-settings/src', 'core/packages/settings/video-settings/src'],
    ['packages/client/ui-settings-video/src/client', 'core/packages/client/ui-settings-video/src/client'],
  ] },
  // Each entry may list alternatives (first that exists): repository path, then installed-package paths.
  membership: { dirs: [
    ['packages/harness-membership/dist', 'core/packages/harness-membership/dist', 'app/node_modules/@horizon/harness-membership/dist', 'node_modules/@horizon/harness-membership/dist'],
    ['packages/dsh-horizon-membership-rc2/dist', 'core/packages/dsh-horizon-membership-rc2/dist', 'app/node_modules/@baishang-ai/dsh-horizon-membership-rc2/dist', 'node_modules/@baishang-ai/dsh-horizon-membership-rc2/dist'],
  ] },
});

const CODE = String.raw`[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+`;
// v1 patterns, unchanged:
const CTOR = /new\s+(\w*Error)\(\s*(['"])([A-Z][A-Z0-9_]+)\2\s*(?:,\s*(['"`])((?:\\.|(?!\4).)*)\4)?/gs;
const BARE = /\bError\(\s*['"`]([A-Z][A-Z0-9_]{3,})(?::\s*([^'"`]*))?['"`]/g;
// v2 additions: helper throws (`fail('CODE', 'msg')`, `bindingError('CODE')`, `reject('CODE')` …)
// and code properties (`{ code: 'CODE' }`, `Object.assign(new Error(..), { code: 'CODE' })`).
const HELPER = new RegExp(String.raw`(?<!new\s+)\b(fail|failed|bindingError|reject|raise|throwCode|error|err|\w+Error)\(\s*(['"])(${CODE})\2\s*(?:,\s*(['"\x60])((?:\\.|(?!\4).)*)\4)?`, 'gs');
const PROP = new RegExp(String.raw`\bcode\s*:\s*(['"])(${CODE})\1`, 'g');
// Code allowlists and code lists the client compares against (server codes it accepts, e.g.
// harness-membership `membershipApiCodes`; rc2's LlmError codes `['AUTH','QUOTA','RATE_LIMIT',…].includes(error.code)`).
const CODESET = /\b(\w*[Cc]odes?\w*)\s*=\s*(?:Object\.freeze\()?new Set\(\[([^\]]*)\]\)/g;
const INCLUDES = /\[((?:\s*(['"])[A-Z][A-Z0-9_]+\2\s*,?)+)\]\s*\.includes\(\s*[\w.?]*code\s*\)/g;
const LLMERR = /new\s+LlmError\(\s*[^,()]+,\s*(['"])([A-Z][A-Z0-9_]+)\1/g;
const LIT = /(['"])([A-Z][A-Z0-9_]+)\1/g;
// v2.1: a code-keyed member message table (`CODE: '中文…'` or `"CODE": "中文…"`): the key is a code the UI can show.
const KEYED = new RegExp(String.raw`^\s*(['"]?)(${CODE})\1\s*:\s*(['"\x60])[^'"\x60\n]*[一-鿿]`, 'gmu');
const cjk = s => /[一-鿿]/u.test(s);

// Follow only named, relative imports of an exported string literal. A code constant must
// reach a failure call or a code property to be recorded; a declaration alone is not a site.
const NAMED_IMPORT = /^\s*import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]*\.m?js)['"]/gm;
const CODE_EXPORT = new RegExp(String.raw`^\s*export\s+const\s+(${CODE})\s*=\s*(['"])(${CODE})\2\s*;?\s*$`, 'gm');
const CODE_ARGUMENT = new RegExp(String.raw`\bfail\(\s*(${CODE})\b\s*,\s*(['"\x60])((?:\\.|(?!\2).)*)\2`, 'gs');
const CODE_PROPERTY = new RegExp(String.raw`\bcode\s*:\s*(${CODE})\b`, 'g');
const ASSIGNED_CODE = /\bconst\s+(reasonCode|errorCode)\s*=\s*([^;]+);/g;
const NEXT_CAUSE_RECORD = /^[^{}]*?\br6Cause\(\s*\{\s*cause\s*:\s*\{\s*code\s*:\s*(\w+)\b/;
const CONDITIONAL_DEFAULT = new RegExp(String.raw`\?\s*(['"])(${CODE})\1\s*:\s*(['"])(${CODE})\3\s*$`);

function importedErrorSites(src, path, familyDir, add) {
  const calls = [...src.matchAll(CODE_ARGUMENT)];
  const properties = [...src.matchAll(CODE_PROPERTY)];
  if (!calls.length && !properties.length) return;
  const requested = new Set([...calls, ...properties].map(match => match[1]));
  const bindings = new Map();
  for (const match of src.matchAll(NAMED_IMPORT)) {
    const names = match[1].split(',').map(name => name.trim().split(/\s+as\s+/))
      .filter(([name, alias = name]) => requested.has(alias));
    if (!names.length) continue;
    const resource = resolve(dirname(path), match[2]);
    if (relative(familyDir, resource).startsWith('..') || !existsSync(resource)) continue;
    const values = new Map([...readFileSync(resource, 'utf8').matchAll(CODE_EXPORT)].map(hit => [hit[1], hit[3]]));
    for (const [name, alias = name] of names) if (values.has(name)) bindings.set(alias, values.get(name));
  }
  for (const match of [...calls, ...properties]) {
    const code = bindings.get(match[1]);
    if (code) add(code, match[3], match.index + match[0].indexOf(match[1]));
  }
}

// Old Host records may contain the original display text without a structured code.
// Keep only the reviewed aliases of codes still produced by that same family.
const priorAgentLabels = [
  ['SEEDANCE_POSTPROCESS_ARGUMENTS', '重新制作字幕封面只接受原 jobId 和 expectedAttempt。'],
  ['GENERATION_DELIVERY_BINDING_INVALID', '原生成任务与源片回执不匹配'],
];

function walk(d, shallow, acc = []) {
  let es; try { es = readdirSync(d); } catch { return acc; }
  for (const e of es.sort()) {
    const p = join(d, e); let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) { if (!shallow && !/node_modules|test|vendor/.test(e)) walk(p, shallow, acc); }
    else if (/\.(m?js|ts)$/.test(e) && !/\.d\.ts$/.test(e) && !/test/.test(e)) acc.push(p);
  }
  return acc;
}

export function resolveRoot(root) {
  const R = resolve(root);
  if (existsSync(join(R, 'baishang-entry', 'app'))) return { base: join(R, 'baishang-entry'), layout: 'resources' };
  return { base: R, layout: 'repository' };
}

export function generate(root, { now = new Date() } = {}) {
  const { base, layout } = resolveRoot(root);
  const families = {}, byMessage = {}, msgCodes = {}, templates = [], source = { layout, families: {} };
  for (const [fam, spec] of Object.entries(FAMILIES)) {
    const codes = {}; const info = { dirs: [], files: 0, missing: [] };
    for (const entry of spec.dirs) {
      const alternatives = Array.isArray(entry) ? entry : [entry];
      const dir = alternatives.find(d => existsSync(join(base, d)));
      if (!dir) { info.missing.push(alternatives[0]); continue; }
      info.dirs.push(dir);
      for (const f of walk(join(base, dir), !!spec.shallow)) {
        info.files++;
        const src = readFileSync(f, 'utf8'); const seen = new Set();
        const add = (code, msg, at) => { if (seen.has(at)) return; seen.add(at);
          const e = (codes[code] ??= { messages: [], sites: 0 }); e.sites++;
          if (msg && !e.messages.includes(msg)) e.messages.push(msg); };
        importedErrorSites(src, f, join(base, dir), add);
        for (const assigned of src.matchAll(ASSIGNED_CODE)) {
          // Follow the variable into the next structured cause without crossing a block boundary.
          const next = src.slice(assigned.index + assigned[0].length);
          if (NEXT_CAUSE_RECORD.exec(next)?.[1] !== assigned[1]) continue;
          const fallback = CONDITIONAL_DEFAULT.exec(assigned[2]);
          if (!fallback) continue;
          const start = assigned.index + assigned[0].indexOf(assigned[2]) + fallback.index;
          for (const code of [fallback[2], fallback[4]]) add(code, null, start + fallback[0].indexOf(code));
        }
        for (const m of src.matchAll(CTOR)) add(m[3], m[5], m.index + m[0].indexOf(m[3]));
        for (const m of src.matchAll(BARE)) add(m[1], null, m.index + m[0].indexOf(m[1]));
        for (const m of src.matchAll(HELPER)) add(m[3], m[5], m.index + m[0].indexOf(m[3]));
        for (const m of src.matchAll(PROP)) add(m[2], null, m.index + m[0].indexOf(m[2]));
        for (const m of src.matchAll(LLMERR)) add(m[2], null, m.index + m[0].lastIndexOf(m[2]));
        for (const m of src.matchAll(KEYED)) add(m[2], null, m.index + m[0].indexOf(m[2]));
        for (const m of [...src.matchAll(CODESET), ...src.matchAll(INCLUDES)]) {
          const body = m[2] && m[0].includes('new Set') ? m[2] : m[1]; const off = m.index + m[0].indexOf(body);
          for (const l of body.matchAll(LIT)) add(l[2], null, off + l.index + 1);
        }
      }
    }
    source.families[fam] = info;
    for (const [code, e] of Object.entries(codes)) for (const msg of e.messages) {
      if (msg.includes('${')) {
        const literals = msg.split(/\$\{[^}]*\}/);
        if (literals.join('').replace(/\s/g, '').length < 6) continue;
        templates.push(['^' + literals.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.{0,200}') + '$', fam, code]);
      } else (msgCodes[msg] ??= new Set()).add(`${fam} ${code}`);
    }
    families[fam] = Object.fromEntries(Object.entries(codes).sort(([a], [b]) => a < b ? -1 : 1)
      .map(([c, e]) => [c, { message: e.messages.find(x => !x.includes('${') && cjk(x)) ?? null, sites: e.sites }]));
  }
  for (const [code, message] of priorAgentLabels) {
    if (families.agent?.[code]) (msgCodes[message] ??= new Set()).add(`agent ${code}`);
  }
  let dropped = 0;
  for (const [msg, set] of Object.entries(msgCodes)) { if (set.size === 1) { const [fam, code] = [...set][0].split(' '); byMessage[msg] = [fam, code]; } else dropped++; }
  const tplCount = {}; for (const [rx, , code] of templates) (tplCount[rx] ??= new Set()).add(code);
  const tpl = templates.filter(([rx]) => tplCount[rx].size === 1).filter((t, i, a) => a.findIndex(x => x[0] === t[0]) === i);
  const codes = [...new Set(Object.values(families).flatMap(f => Object.keys(f)))].sort();
  return { schema: 'huizuo-error-catalog.generated.v2', generatedAt: now.toISOString(), source, codes,
    families, byMessage, templates: tpl, droppedAmbiguousMessages: dropped };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2); const [root, out] = args.filter(a => !a.startsWith('--'));
  if (!root) { console.error('usage: gen-member-catalog.mjs <ROOT> [out.json] [--require-all]'); process.exit(2); }
  const cat = generate(root);
  if (out) writeFileSync(out, JSON.stringify(cat, null, 0));
  let missing = 0;
  for (const [fam, info] of Object.entries(cat.source.families)) {
    const n = Object.keys(cat.families[fam]).length; if (info.missing.length) missing++;
    console.log(`${fam.padEnd(11)} files ${String(info.files).padStart(4)}  codes ${String(n).padStart(4)}${info.missing.length ? '  MISSING ' + info.missing.join(', ') : ''}`);
  }
  console.log(`unique codes ${cat.codes.length}  messages ${Object.keys(cat.byMessage).length}  templates ${cat.templates.length}`);
  process.exit(args.includes('--require-all') && missing ? 1 : 0);
}
