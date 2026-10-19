#!/usr/bin/env node
// The PRD candidate assembler (FOLLOWUP-R12B B12-2).
//
//   node bin/assemble-candidate.mjs --base <…/汇作AI.app/Contents/Resources> --out <new folder>
//        --manifest <reviewed manifest.json> --outputs <explicit patch root>
//        [--until <step id>] [--skip <id,id>] [--repin]
//
// It copies the base Resources (an APFS clone on macOS, else a full copy; never symlinks: Node would run the base's modules
// through them), then applies the manifest's patches in order with `patch` and NO fuzz. Each step is
// dry-run first and applied only if every hunk applies; the first failure stops the run and names the
// chat, the patch and each failed file. The base is only read.
//
// It writes <out>.ASSEMBLY-REPORT.json and .md NEXT TO the tree: base and result tree sha256, each patch's
// sha256 (and whether it still matches the sha256 the manifest pins) and outcome (offsets are listed), and the profile pins (files the profile pins by sha256) whose content
// changed: those need T5's re-pin before the App will load them. --repin rewrites those pins in the
// assembled copy (harness-only; the report says so). --until / --skip make a PARTIAL tree for
// development; a partial tree is never a gate candidate and the report says so.
//
// Exit code: 0 when the tree is complete (or PARTIAL, as asked); 1 when a step stopped it; 2 on a usage error.
// The base is never written: --out may not lie inside the base or its .app, and nothing is created before
// that check.
import { constants as fsConstants, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, rmSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { treeSha256 } from '../lib/report.mjs';
import yaml from '../vendor/js-yaml.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const usage = (msg) => { console.error(`${msg}\nusage: assemble-candidate.mjs --base <…/Contents/Resources> --out <dir> [--manifest <json>] [--outputs <dir>] [--until <id>] [--skip <ids>] [--repin]`); process.exit(2); };

const base = opt('base') && resolve(String(opt('base')));
const out = opt('out') && resolve(String(opt('out')));
if (!base || !out) usage('missing --base or --out');
if (!existsSync(join(base, 'baishang-entry', 'desktop-runtime.json'))) usage(`not a Resources tree: ${base}`);
if (existsSync(out)) usage(`--out must not exist yet: ${out}`);
// Never write into the base (or its .app): the copy, and the reports next to it, must land outside.
const appOf = (p) => { const m = /^(.*?\.app)(?:\/|$)/.exec(p); return m ? m[1] : null; };
const inside = (child, parent) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !r.startsWith('/')); };
for (const guard of [base, appOf(base)].filter(Boolean)) if (inside(out, guard)) usage(`--out must be outside the base tree (${guard}): ${out}`);
if (inside(base, out)) usage(`--out must not contain the base: ${out}`);
if (!opt('manifest') || opt('manifest') === true) usage('missing --manifest; repository migration does not import historical patch manifests');
if (!opt('outputs') || opt('outputs') === true) usage('missing --outputs; the patch root must be explicit');
const manifestPath = resolve(String(opt('manifest')));
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const outputs = resolve(String(opt('outputs')));
const until = opt('until') && opt('until') !== true ? String(opt('until')) : null;
const skip = new Set(opt('skip') && opt('skip') !== true ? String(opt('skip')).split(',').filter(Boolean) : []);
const stepIds = new Set(manifest.steps.map((s) => s.id));
for (const id of [...skip, ...(until ? [until] : [])]) if (!stepIds.has(id)) usage(`no step "${id}" in ${manifestPath} (steps: ${[...stepIds].join(', ')})`);
if (until && skip.has(until)) usage(`--until ${until} names a skipped step`);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// `patch`: GNU (Linux; also older macOS) or BSD (macOS). Both take -p, -d, -i, -E, -F, -N and --dry-run.
const version = spawnSync('patch', ['--version'], { encoding: 'utf8' });
if (version.error) usage('no `patch` on PATH');
const versionText = `${version.stdout ?? ''}${version.stderr ?? ''}`;
const gnu = /GNU patch/.test(versionText) || (/^patch 2\.[5-9]/m.test(versionText) && !/Apple|BSD/i.test(versionText));
const dryFlag = '--dry-run';
const extra = gnu ? ['--no-backup-if-mismatch', '-r', '-'] : [];

/** The diff's sections for the listed files only (an `only` step applies part of a diff). A section starts at a
 *  `diff ` line, or at a `--- ` line directly followed by `+++ `; a removed line inside a hunk never starts one. */
function filterDiff(text, only, strip) {
  const lines = text.split(/(?<=\n)/);
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    const isHeader = lines[i].startsWith('--- ') && lines[i + 1]?.startsWith('+++ ');
    if (!isHeader) continue;
    let k = i; while (k > 0 && /^(diff |index |Only in |new file mode|deleted file mode)/.test(lines[k - 1])) k--;
    starts.push(k);
  }
  const keep = [];
  for (let n = 0; n < starts.length; n++) {
    const section = lines.slice(starts[n], starts[n + 1] ?? lines.length).join('');
    const plus = /^\+\+\+ (\S+)/m.exec(section)?.[1];
    if (plus && only.includes(plus.split('/').slice(strip).join('/'))) keep.push(section);
  }
  return keep.join('');
}
/** Files a diff touches, after strip. */
const touched = (text, strip) => [...text.matchAll(/^\+\+\+ (\S+)/gm)].map((m) => m[1].split('/').slice(strip).join('/')).filter((p) => p && p !== 'dev/null');

function runPatch(dir, file, step, dry) {
  const args = [`-p${step.strip}`, '-F', '0', '-N', ...(step.flags ?? []), ...extra, '-d', dir, '-i', file, ...(dry ? [dryFlag] : [])];
  const r = spawnSync('patch', args, { encoding: 'utf8' });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = [...text.matchAll(/(?:FAILED|failed)[^\n]*?(?:--|) *(?:saving rejects to file|to file)? *([^\s]+\.rej)?/g)].length;
  // Each file line and its hunk results.
  const files = [];
  let current = null;
  for (const line of text.split('\n')) {
    // GNU: "checking file X" / "patching file X"; BSD: "Patching file X using Plan A...".
    const f = /^(?:checking|patching) file '?([^']+?)'?$/.exec(line.trim()) ?? /^\|?\s*Patching file\s+'?([^' ]+?)'?(?:\s+using Plan.*)?$/.exec(line.trim());
    if (f && f[1]) { current = { file: f[1], failedHunks: 0, offsets: 0, fuzz: 0, notes: [] }; files.push(current); continue; }
    if (!current) continue;
    if (/^Hunk #\d+ (FAILED|failed)/.test(line.trim())) current.failedHunks++;
    if (/succeeded at \d+ .*offset/i.test(line)) current.offsets++;
    if (/with fuzz/i.test(line)) current.fuzz++;
    if (/Reversed|previously applied|already exists|No such file|can't find file/i.test(line)) current.notes.push(line.trim());
  }
  return { status: r.status, ok: r.status === 0 && files.every((f) => f.failedHunks === 0 && f.fuzz === 0), files, output: text.trim(), failedMarkers: failed };
}

/** Files the profile template pins (path + sha256), resolved in the tree. */
function profilePins(tree) {
  const text = readFileSync(join(tree, 'profile-templates', 'profile-cordis.patch.yml'), 'utf8');
  const doc = yaml.load(text);
  const pins = new Map();
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      if (typeof v.path === 'string' && typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256)) pins.set(v.path, { sha256: v.sha256, bytes: v.bytes ?? null });
      Object.values(v).forEach(walk);
    }
  };
  walk(doc);
  // Absolute placeholders, or a path relative to baishang-entry (the catalog / policy pins).
  const resolvePin = (p) => (p.startsWith('{{') ? p.replace('{{appResources}}', tree).replace('{{skillsRoot}}', join(tree, 'baishang-entry/app/input/preset/skills'))
    : p.startsWith('/') ? p : join(tree, 'baishang-entry', p));
  return { text, pins: [...pins.entries()].map(([path, pin]) => ({ path, ...pin, file: resolvePin(path) })).filter((p) => !p.file.includes('{{')) };
}

const report = {
  schema_version: 'huizuo-assembly-report.v1', manifest: { path: relative(outputs, manifestPath), name: manifest.name, sha256: sha256(readFileSync(manifestPath)) },
  base: { path: base, sha256: null }, out, patchTool: gnu ? 'GNU patch' : 'BSD patch', startedAt: new Date().toISOString(),
  partial: Boolean(until || skip.size), steps: [], stoppedAt: null, pins: null, result: { sha256: null }, notApplied: manifest.notApplied ?? [],
};
process.stderr.write('hashing base …\n');
report.base.sha256 = (await treeSha256(base)).sha256;
console.log(`BASE ${base}\nBASE_SHA256 ${report.base.sha256}`);
mkdirSync(dirname(out), { recursive: true });
// On APFS the copy is a clone (instant, no extra disk; a real copy where cloning is not supported).
cpSync(base, out, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: fsConstants.COPYFILE_FICLONE });

let stopped = false;
for (const step of manifest.steps) {
  const entry = { id: step.id, chat: step.chat, kind: step.kind, file: step.file, why: step.why, status: null };
  report.steps.push(entry);
  if (stopped) { entry.status = 'NOT_REACHED'; continue; }
  if (skip.has(step.id)) { entry.status = 'SKIPPED'; console.log(`STEP ${step.id} SKIPPED (--skip)`); continue; }
  const src = join(outputs, step.file);
  if (!existsSync(src)) { entry.status = 'MISSING'; entry.reason = `patch file not found: ${step.file}`; console.log(`STEP ${step.id} MISSING ${step.file}`); report.stoppedAt = step.id; stopped = true; continue; }
  const raw = readFileSync(src);
  entry.sha256 = sha256(raw);
  // A changed patch still applies (chats deliver new versions), but the report names it: the reviewer pins the sha256.
  entry.pinned = step.sha256 ? step.sha256 === entry.sha256 : null;
  if (step.sha256 && !entry.pinned) entry.warning = `patch changed since the manifest was written (manifest ${step.sha256.slice(0, 12)}…)`;
  let text = raw.toString('utf8');
  if (step.only) { text = filterDiff(text, step.only, step.strip); entry.only = step.only; }
  if (/\/Users\//.test(text)) entry.usersPaths = true;
  entry.files = touched(text, step.strip);
  // An `only` step must touch exactly its files: a renamed path must stop the run, not apply nothing.
  if (step.only && (!text.trim() || [...new Set(entry.files)].sort().join('\n') !== [...new Set(step.only)].sort().join('\n'))) {
    entry.status = 'FAILED'; entry.reason = `\`only\` matched ${entry.files.length ? entry.files.join(', ') : 'nothing'} in ${step.file}, not ${step.only.join(', ')}`;
    console.log(`STEP ${step.id} (chat ${step.chat}) FAILED: ${entry.reason}`); report.stoppedAt = step.id; stopped = true; continue;
  }
  if (!entry.files.length) { entry.status = 'FAILED'; entry.reason = `no file in ${step.file}`; console.log(`STEP ${step.id} (chat ${step.chat}) FAILED: ${entry.reason}`); report.stoppedAt = step.id; stopped = true; continue; }
  const tmp = mkdtempSync(join(tmpdir(), 'assemble-'));
  const file = join(tmp, 'step.diff');
  writeFileSync(file, text);
  const dir = join(out, step.dir === '.' ? '' : step.dir);
  const dry = runPatch(dir, file, step, true);
  entry.dryRun = dry.files;
  if (!dry.ok) {
    entry.status = 'FAILED';
    entry.failedFiles = dry.files.filter((f) => f.failedHunks || f.fuzz || f.notes.length).map((f) => ({ file: f.file, failedHunks: f.failedHunks, fuzz: f.fuzz, notes: f.notes }));
    entry.output = dry.output.split('\n').slice(0, 60).join('\n');
    report.stoppedAt = step.id; stopped = true;
    console.log(`STEP ${step.id} (chat ${step.chat}) FAILED: ${entry.failedFiles.map((f) => `${f.file}${f.failedHunks ? ` ${f.failedHunks} hunk(s)` : ''}${f.fuzz ? ' fuzz' : ''}${f.notes.length ? ` ${f.notes[0]}` : ''}`).join('; ') || dry.output.split('\n').slice(-3).join(' ')}`);
  } else {
    const applied = runPatch(dir, file, step, false);
    if (!applied.ok) { entry.status = 'FAILED'; entry.output = applied.output.split('\n').slice(0, 60).join('\n'); report.stoppedAt = step.id; stopped = true; console.log(`STEP ${step.id} FAILED on apply after a clean dry run`); }
    else {
      entry.status = 'APPLIED';
      entry.offsets = applied.files.filter((f) => f.offsets).map((f) => `${f.file} (${f.offsets})`);
      if (step.needsRebuild) entry.needsRebuild = step.needsRebuild;
      console.log(`STEP ${step.id} (chat ${step.chat}) APPLIED ${entry.files.length} file(s)${entry.offsets.length ? `, offsets: ${entry.offsets.join(', ')}` : ''}${step.needsRebuild ? ` — needs rebuild: ${step.needsRebuild}` : ''}`);
    }
  }
  rmSync(tmp, { recursive: true, force: true });
  if (until && step.id === until) { stopped = true; report.stoppedAt = report.stoppedAt ?? `--until ${until}`; }
}
// Leftovers a patch tool may write (rejects, backups) must not ship.
const stray = [];
const scan = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory() && !n.isSymbolicLink()) scan(p); else if (/\.(orig|rej)$/.test(n.name) && !existsSync(join(base, relative(out, p)))) stray.push(relative(out, p)); } };
scan(out);
for (const s of stray) rmSync(join(out, s), { force: true });
report.strayFilesRemoved = stray;

// Profile pins whose file changed (the App refuses them until T5 re-pins).
const after = profilePins(out);
const changed = [];
for (const pin of after.pins) {
  if (!existsSync(pin.file)) { changed.push({ path: pin.path, pinned: pin.sha256, actual: 'MISSING' }); continue; }
  const buf = readFileSync(pin.file);
  const actual = sha256(buf);
  if (actual !== pin.sha256) changed.push({ path: pin.path, pinned: pin.sha256, actual, bytes: buf.length, pinnedBytes: pin.bytes });
}
report.pins = { checked: after.pins.length, stale: changed, repinned: false };
if (changed.length && opt('repin', false)) {
  let text = after.text;
  for (const c of changed.filter((x) => x.actual !== 'MISSING')) {
    text = text.split(c.pinned).join(c.actual);
    if (c.pinnedBytes !== null && c.pinnedBytes !== c.bytes) {
      // the bytes line next to that pin
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) if (lines[i].includes(c.actual)) for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) lines[j] = lines[j].replace(new RegExp(`(bytes:\\s*)${c.pinnedBytes}\\b`), `$1${c.bytes}`);
      text = lines.join('\n');
    }
  }
  writeFileSync(join(out, 'profile-templates', 'profile-cordis.patch.yml'), text);
  report.pins.repinned = true;
  report.pins.note = 'Re-pinned by the assembler for harness runs only. T5 re-pins in the real build.';
}
process.stderr.write('hashing result …\n');
report.result.sha256 = (await treeSha256(out)).sha256;
report.finishedAt = new Date().toISOString();
report.complete = !report.stoppedAt && !report.partial;
report.changedPatches = report.steps.filter((s) => s.pinned === false).map((s) => s.id);
report.unpinnedPatches = report.steps.filter((s) => s.pinned === null && s.status === 'APPLIED').map((s) => s.id);
writeFileSync(join(out, '..', `${out.split('/').pop()}.ASSEMBLY-REPORT.json`), JSON.stringify(report, null, 2));
const md = [
  `# Assembly report: ${manifest.name}`, '',
  `- **Base:** \`${base}\` (sha256 \`${report.base.sha256}\`)`,
  `- **Result:** \`${out}\` (sha256 \`${report.result.sha256}\`)`,
  `- **Status:** ${report.complete ? '**complete**: every step applied with no fuzz' : report.partial ? `**PARTIAL** (${until ? `--until ${until}` : ''}${skip.size ? ` --skip ${[...skip].join(',')}` : ''}): not a gate candidate` : `**stopped at step ${report.stoppedAt}**`}`,
  `- **Patch tool:** ${report.patchTool}, no fuzz (\`-F 0\`), dry run before each step`,
  `- **Patches as pinned by the manifest:** ${report.changedPatches.length ? `**changed: ${report.changedPatches.join(', ')}** (a newer patch than the manifest pins)` : 'all pinned ones match'}${report.unpinnedPatches.length ? `; not pinned: ${report.unpinnedPatches.join(', ')}` : ''}`,
  '', '| Step | Chat | Patch (sha256) | Result | Files / failures |', '|---|---|---|---|---|',
  ...report.steps.map((s) => `| ${s.id} | ${s.chat} | \`${s.file}\` ${s.sha256 ? `(\`${s.sha256.slice(0, 12)}…\`)` : ''}${s.only ? ` — only ${s.only.join(', ')}` : ''} | **${s.status}**${s.warning ? ` (${s.warning})` : ''} | ${s.status === 'FAILED' ? (s.failedFiles ?? []).map((f) => `${f.file}: ${f.failedHunks} failed hunk(s)${f.fuzz ? ', fuzz' : ''}${f.notes.length ? `, ${f.notes[0]}` : ''}`).join('<br>') || s.reason || 'see JSON' : s.status === 'APPLIED' ? `${s.files.length} file(s)${s.offsets?.length ? `; offsets ${s.offsets.join(', ')}` : ''}${s.needsRebuild ? `; **needs rebuild:** ${s.needsRebuild}` : ''}` : s.reason ?? ''} |`),
  '', `**Profile pins:** ${report.pins.checked} checked; ${report.pins.stale.length ? `**${report.pins.stale.length} stale** (the file changed; T5 must re-pin)${report.pins.repinned ? ' — re-pinned here for harness runs only' : ''}:` : 'none stale.'}`,
  ...report.pins.stale.map((c) => `- \`${c.path}\`: pinned \`${c.pinned.slice(0, 12)}…\`, now \`${String(c.actual).slice(0, 12)}…\``),
  '', '**Not applied (per the manifest):**', ...report.notApplied.map((n) => `- ${n.what}: ${n.why}`),
  ...(stray.length ? ['', `**Stray patch files removed:** ${stray.join(', ')}`] : []),
];
writeFileSync(join(out, '..', `${out.split('/').pop()}.ASSEMBLY-REPORT.md`), md.join('\n') + '\n');
console.log(`RESULT_SHA256 ${report.result.sha256}`);
console.log(`REPORT ${join(out, '..', `${out.split('/').pop()}.ASSEMBLY-REPORT.md`)}`);
console.log(report.complete ? 'ASSEMBLY COMPLETE' : report.stoppedAt ? `ASSEMBLY STOPPED AT ${report.stoppedAt}` : 'ASSEMBLY PARTIAL');
process.exit(report.stoppedAt && !String(report.stoppedAt).startsWith('--until') ? 1 : 0);
