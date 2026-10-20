#!/usr/bin/env node
/** Normalize only audited Rolldown CSS region comments, not JS, maps, or sourceMappingURL. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { CLIENT_BUILD_RECORD_PATH, readClientBuildRecord, writeClientBuildRecord } from '../core/scripts/client-build-environment.ts';

const cssRegion = /^([\t ]*\/\/#region \\0dsh-(?:global-|inline-)?css:)(\/[^\r\n]+)(\.mjs)(\r?)$/gm;

export function normalizeGeneratedPaths(source) {
  // Native syntax checking (never execution) makes this fail closed for lookalikes
  // inside template strings: ${@} is valid only while ignored as comment text.
  const commentsOnly = source.replace(cssRegion, (_line, prefix, absolute, suffix, cr) =>
    prefix + absolute + suffix + ' ${@}' + cr);
  if (commentsOnly === source) return source;
  try { new vm.Script(commentsOnly); }
  catch { throw new Error('Generated CSS region is not a syntactic comment in a valid browser bundle'); }
  return source.replace(cssRegion, (_line, prefix, absolute, suffix, cr) => {
    const relative = absolute.match(/\/core\/((?:packages|node_modules|vendor)\/.+)$/)?.[1]
      ?? absolute.match(/\/((?:packages|node_modules|vendor)\/.+)$/)?.[1];
    if (!relative || relative.split('/').some(part => part === '.' || part === '..' || part === '')) {
      throw new Error('Unrecognized generated CSS source path; explicit source mapping is required');
    }
    return prefix + relative + suffix + cr;
  });
}

/** Scope remains emitted browser clients; no runtime or source-file traversal. */
export function generatedClientFiles(root) {
  const files = [];
  function visit(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      const file = path.join(directory, item.name);
      if (item.isDirectory()) {
        if (!['node_modules', '.git', 'src', 'types', 'test', 'tests'].includes(item.name)) visit(file);
      } else if (item.isFile() && path.basename(directory) === 'lib' && /^client[^/]*\.js$/.test(item.name)) {
        files.push(file);
      }
    }
  }
  visit(path.join(root, 'core/packages'));
  return files.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = process.argv.slice(2);
  const check = options.includes('--check');
  const requireRecord = options.includes('--build-record');
  const args = options.filter(arg => arg !== '--check' && arg !== '--build-record');
  if (args.length > 1 || args[0]?.startsWith('--')) throw new Error('Usage: node tools/normalize-generated-paths.mjs [--check] [--build-record] [repository-root]');
  const root = path.resolve(args[0] ?? fileURLToPath(new URL('../', import.meta.url)));
  const core = path.join(root, 'core');
  // Verify the producer's original bytes before normalizing. An existing stale
  // record must never fall back to the unrecorded, imported-seed mode.
  const record = requireRecord || fs.existsSync(path.join(core, CLIENT_BUILD_RECORD_PATH))
    ? readClientBuildRecord(core) : null;
  const changes = [];
  for (const file of generatedClientFiles(root)) {
    const original = fs.readFileSync(file, 'utf8');
    const normalized = normalizeGeneratedPaths(original);
    if (original === normalized) continue;
    new vm.Script(original, { filename: file });
    new vm.Script(normalized, { filename: file });
    changes.push({ file, normalized });
  }
  // CI owns this checkout as a single writer. Recheck after preparing all
  // changes; on any failure the build stops before resource assembly.
  if (!check && changes.length) {
    if (record && JSON.stringify(readClientBuildRecord(core, record.environment)) !== JSON.stringify(record)) {
      throw new Error('Client build changed while preparing CSS normalization; rebuild before retrying');
    }
    for (const { file, normalized } of changes) fs.writeFileSync(file, normalized);
    if (record) {
      writeClientBuildRecord(core, record.environment);
      readClientBuildRecord(core, record.environment);
    }
  }
  console.log(JSON.stringify({
    mode: check ? 'check' : 'normalize', changedFiles: changes.length,
    buildRecordVerified: record !== null, buildRecordResealed: record !== null && !check && changes.length > 0,
  }));
  if (check && changes.length) process.exitCode = 1;
}
