/** Replay the source-reviewed cumulative B84 wire delta (rebased for R69, see r69PaidPathRebase) after normal Typert generation. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const sha = value => createHash('sha256').update(value).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const delta = JSON.parse(readFileSync(new URL('../provenance/video-wire-delta.json', import.meta.url), 'utf8'));
const names = ['typert.host.js', 'typert.remote-client.js'];
if (delta.schemaVersion !== 1 || JSON.stringify(Object.keys(delta.files)) !== JSON.stringify(names)) throw new Error('invalid video wire delta');
if (delta.finalBodySha256 !== 'ad4c3c6f13b6583264950b7707b525cca1b466efc7c4116336fce94acfdba8e7') throw new Error('unreviewed cumulative video wire contract');
const marker = "import { z } from 'zod'\n";
const outputs = names.map(name => {
  const path = resolve(root, 'core/packages/settings/video-settings/lib', name);
  if (!lstatSync(path).isFile()) throw new Error('video wire output is not a regular file');
  const generated = readFileSync(path, 'utf8');
  if (generated.split(marker).length !== 2) throw new Error('video wire import marker changed');
  const start = generated.indexOf(marker) + marker.length;
  const end = /^export /m.exec(generated)?.index;
  if (end === undefined || end <= start) throw new Error('video wire export boundary changed');
  const body = generated.slice(start, end);
  if (sha(body) !== delta.baseBodySha256) throw new Error(`fresh generated video wire base required: ${name}`);
  let cursor = 0, patched = '';
  for (const edit of delta.edits) {
    if (!Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end) || edit.start < cursor
      || edit.end < edit.start || edit.end > body.length || typeof edit.replacement !== 'string'
      || sha(body.slice(edit.start, edit.end)) !== edit.beforeSha256) throw new Error('video wire delta range mismatch');
    patched += body.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  patched += body.slice(cursor);
  if (sha(patched) !== delta.finalBodySha256) throw new Error('video wire final digest mismatch');
  return { path, name, contents: generated.slice(0, start) + patched + generated.slice(end) };
});
// Verify both faces before replacing either; unknown generator output stays blocked.
for (const row of outputs) writeFileSync(row.path, row.contents);
console.log(JSON.stringify({ status: 'FINALIZED_CUMULATIVE_VIDEO_WIRE', bodySha256: delta.finalBodySha256,
  outputs: outputs.map(row => ({ name: row.name, sha256: sha(row.contents) })) }));
