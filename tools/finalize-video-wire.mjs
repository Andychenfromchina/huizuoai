/** Replay the source-reviewed cumulative B84 wire delta (rebased for R69, see r69PaidPathRebase) after normal Typert generation. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { appendR71VideoWire } from './r71-video-wire.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const history = resolve(root, 'provenance');
const delta = JSON.parse(readFileSync(resolve(history, 'video-wire-delta.json'), 'utf8'));
const names = ['typert.host.js', 'typert.remote-client.js'];
if (delta.schemaVersion !== 1 || JSON.stringify(Object.keys(delta.files)) !== JSON.stringify(names)) throw new Error('invalid video wire delta');
if (delta.finalBodySha256 !== '8b13592477183a3cf6a906926e0db4589ce26a61c9892c4e51fefdde8132ca85') throw new Error('unreviewed cumulative video wire contract');
const marker = "import { z } from 'zod'\n";
const outputs = names.map(name => {
  const path = resolve(root, 'packages/settings/video-settings/lib', name);
  if (!lstatSync(path).isFile()) throw new Error('video wire output is not a regular file');
  // The cumulative delta is reviewed against this exact source baseline. R71 is an additive post-delta
  // contract, not a reason to rewrite the historical patch ranges or drop the R71 request/result codecs.
  const baseline = resolve(history, 'r71-wire-base', name);
  if (!lstatSync(baseline).isFile() || lstatSync(baseline).isSymbolicLink()) throw new Error('R71 video wire baseline is not a regular file');
  const generated = readFileSync(baseline, 'utf8');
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
  const r71Body = appendR71VideoWire(patched);
  return { path, name, contents: generated.slice(0, start) + r71Body + generated.slice(end), bodySha256: sha(r71Body) };
});
// Verify both faces before replacing either; unknown generator output stays blocked.
for (const row of outputs) writeFileSync(row.path, row.contents);
console.log(JSON.stringify({ status: 'FINALIZED_CUMULATIVE_VIDEO_WIRE', previousBodySha256: delta.finalBodySha256,
  bodySha256: outputs[0].bodySha256, outputs: outputs.map(row => ({ name: row.name, sha256: sha(row.contents) })) }));
