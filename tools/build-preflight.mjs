import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Inputs consumed by the upstream build and the product resource assembler.
// A copied existing application is not an alternative to these inputs.
const required = [
  'core/package.json', 'core/pnpm-lock.yaml', 'core/pnpm-workspace.yaml',
  'core/scripts/build.ts', 'core/tsconfig.base.json', 'core/tsconfig.host.json',
  'core/tsconfig.client.json', 'core/tsdown.config.ts',
  'core/packages/client/tsdown.client.ts', 'core/native/system/scripts/build.ts',
  'core/apps/desktop/src/main.ts',
  'profile-templates/profile-cordis.patch.yml', 'tools/assemble-resources.mjs',
];
const releaseOnly = ['core/apps/desktop/scripts/package-target.ts'];
const runtimeIds = ['node-runtime', 'core-dependencies', 'asr-runtime', 'ffmpeg-ffprobe', 'runtime-dependencies'];
const sha = body => createHash('sha256').update(body).digest('hex');
const regular = name => { try { return lstatSync(name).isFile() && !lstatSync(name).isSymbolicLink(); } catch { return false; } };
const relativeName = name => typeof name === 'string' && name.length > 0 && !isAbsolute(name)
  && !name.includes('\\') && !name.split('/').some(p => ['', '.', '..'].includes(p));

export function auditBuildInputs(root) {
  const issues = [];
  const read = name => {
    try { return JSON.parse(readFileSync(resolve(root, name), 'utf8')); }
    catch { issues.push({ code: 'MISSING_OR_INVALID_INPUT_MANIFEST', path: name }); return {}; }
  };
  const sources = read('provenance/core-source-origins.json') ?? {};
  const artifacts = read('artifacts.lock.json') ?? {};
  const files = Array.isArray(sources.files) ? sources.files : [];
  const overlays = Array.isArray(sources.unresolvedLocalOverlays) ? sources.unresolvedLocalOverlays : [];
  const conflicts = Array.isArray(sources.sourceRuntimeConflicts) ? sources.sourceRuntimeConflicts : [];
  const deferredInputGaps = [];
  const dependencies = Array.isArray(sources.dependencyAudit?.unresolvedRelativeImports)
    ? sources.dependencyAudit.unresolvedRelativeImports : [];
  const pins = Array.isArray(artifacts.artifacts) ? artifacts.artifacts : [];
  if (sources.schemaVersion !== 1 || files.length === 0
    || !Array.isArray(sources.unresolvedLocalOverlays) || !Array.isArray(sources.remaining)
    || !Array.isArray(sources.sourceRuntimeConflicts)
    || !Array.isArray(sources.dependencyAudit?.unresolvedRelativeImports)
    || new Set(files.map(row => row?.path)).size !== files.length) {
    issues.push({ code: 'INVALID_SOURCE_MANIFEST', path: 'provenance/core-source-origins.json' });
  }
  if (artifacts.schemaVersion !== 1 || !Array.isArray(artifacts.artifacts) || !Array.isArray(artifacts.unresolved)) {
    issues.push({ code: 'INVALID_ARTIFACT_MANIFEST', path: 'artifacts.lock.json' });
  }
  for (const path of required) if (!regular(resolve(root, path))) issues.push({ code: 'MISSING_BUILD_INPUT', path });
  // core/scripts/build.ts first runs build:native-system --host-addon-only.
  // Inspect the actual host target, not an already built addon or a foreign binary.
  if (process.platform === 'linux' || process.platform === 'darwin') {
    const source = 'core/native/system/packages/entry/src/flock.c';
    if (!regular(resolve(root, source))) issues.push({ code: 'MISSING_BUILD_INPUT', path: source });
    const packages = 'core/native/system/packages';
    const host = `${process.platform}-${process.arch}`;
    const libc = process.platform === 'linux'
      ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined;
    let entries = [];
    try { entries = readdirSync(resolve(root, packages), { withFileTypes: true }); } catch {}
    let matched = false;
    for (const entry of entries.filter(entry => entry.isDirectory())) {
      const path = `${packages}/${entry.name}/prebuilds.json`;
      if (!regular(resolve(root, path))) continue;
      try {
        const spec = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
        if (typeof spec?.platform !== 'string' || !Array.isArray(spec.binaries)) throw new Error('invalid metadata');
        matched ||= spec.platform === host && spec.binaries.some(binary => binary?.tool === 'flock'
          && binary.kind === 'node-api' && binary.napi === 8 && binary.libc === libc
          && relativeName(binary.path));
      } catch { issues.push({ code: 'INVALID_NATIVE_BUILD_METADATA', path }); }
    }
    if (!matched) issues.push({ code: 'MISSING_NATIVE_BUILD_METADATA', path: packages, host, libc });
  }
  for (const row of files) {
    if (!relativeName(row?.path)) { issues.push({ code: 'INVALID_SOURCE_PATH' }); continue; }
    const full = resolve(root, row.path);
    if (!regular(full)) { issues.push({ code: 'MISSING_RECOVERED_SOURCE', path: row.path }); continue; }
    const bytes = readFileSync(full), expected = row.migrationRevision ?? row;
    if (bytes.length !== expected.bytes || sha(bytes) !== expected.sha256) {
      issues.push({ code: 'SOURCE_DIGEST_MISMATCH', path: row.path });
    }
  }
  for (const row of overlays) {
    if (['TEST_SUPPORT_ONLY', 'RELEASE_UPLOAD_ONLY', 'RELEASE_PACKAGING_ONLY', 'GENERATED_SOURCE_REQUIRES_SELECTION_CONTRACT'].includes(row?.buildRole)) {
      deferredInputGaps.push(row);
      continue;
    }
    issues.push({ code: 'UNRESOLVED_LOCAL_SOURCE', path: row?.path });
  }
  // A stale bundled source map is not evidence that its source matches the
  // final cumulative runtime. Remove a conflict only with reconciled evidence.
  for (const row of conflicts) issues.push({ code: 'SOURCE_RUNTIME_CONFLICT', path: row?.path, runtimePath: row?.runtimePath });
  for (const row of dependencies) {
    if (!relativeName(row?.target)) { issues.push({ code: 'INVALID_DEPENDENCY_PATH' }); continue; }
    if (['BUILD_INPUT_MISSING', 'UPSTREAM_STATIC_UI_ASSET_NOT_IMPORTED'].includes(row.classification)
      && !regular(resolve(root, row.target))) {
      issues.push({ code: 'MISSING_DEPENDENCY_INPUT', path: row.target });
    }
  }
  // This is an input check. Prior build acceptance (and files generated by that
  // build) cannot be prerequisites for starting the same build.
  for (const detail of Array.isArray(artifacts.unresolved) ? artifacts.unresolved : []) {
    issues.push({ code: 'ARTIFACT_MAPPING_INCOMPLETE', detail });
  }
  for (const id of runtimeIds) {
    const matches = pins.filter(a => a?.id === id);
    const a = matches[0];
    if (matches.length !== 1 || !relativeName(a.resourcePath)
      || !/^[a-f0-9]{64}$/.test(a.archiveSha256 ?? '') || !/^[a-f0-9]{64}$/.test(a.treeSha256 ?? '')
      || !Number.isSafeInteger(a.archiveBytes) || a.archiveBytes <= 0
      || !Number.isSafeInteger(a.bytes) || a.bytes <= 0
      || !Number.isSafeInteger(a.entries) || a.entries <= 0) {
      issues.push({ code: 'ARTIFACT_PIN_INCOMPLETE', artifact: id });
    }
  }
  return {
    kind: 'build-input-preflight-not-build-result', ready: issues.length === 0,
    recoveredSourcesChecked: files.length,
    remainingVerification: Array.isArray(sources.remaining) ? sources.remaining : [],
    deferredInputGaps,
    releasePackagingGaps: releaseOnly.filter(path => !regular(resolve(root, path)))
      .map(path => ({ path, buildRole: 'RELEASE_PACKAGING_ONLY' })),
    note: 'Unresolved local overlays are a known subset, not a complete missing-file census. No compiler, model, application, or platform was launched.',
    issues,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
  const result = auditBuildInputs(root);
  const args = process.argv.slice(2);
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--report' || !relativeName(args[1]) || !args[1].startsWith('build/')) {
      throw new Error('usage: node tools/build-preflight.mjs [--report build/report.json]');
    }
    const report = resolve(root, args[1]);
    mkdirSync(dirname(report), { recursive: true });
    writeFileSync(report, JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify(result, null, 2));
  if (!result.ready) process.exitCode = 2;
}
