/** Emit maintained JS source modules after tsc and before any bundle consumes them. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../provenance/authored-video-inputs.json', import.meta.url), 'utf8'));
const base = 'core/packages/settings/video-settings/';
const names = ['tool-schema.js', 'tool-schema.d.ts', 'editing.js', 'editing.d.ts', 'selection-plan-contract.js', 'selection-plan-contract.d.ts'];
if (manifest.files.length !== names.length) throw new Error('Invalid authored video source inventory');
const outputs = names.map(name => {
  const row = manifest.files.find(item => item.source === `${base}src/${name}`);
  if (!row || row.target !== `${base}lib/types/${name}`) throw new Error('Invalid authored video source mapping');
  const source = resolve(root, row.source.replace(/^core\//, '')), target = resolve(root, row.target.replace(/^core\//, ''));
  if (!lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) throw new Error('Invalid authored video source');
  const bytes = readFileSync(source);
  if (bytes.length !== row.bytes || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
    throw new Error(`Authored video source changed: ${name}`);
  }
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('Invalid authored video output');
  return { row, target, bytes };
});
for (const { target, bytes } of outputs) {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
console.log(JSON.stringify({ status: 'EMITTED_AUTHORED_SOURCE', outputs: outputs.map(({ row }) => row) }));

// Keep the existing delivery receipt consumer on the same normally emitted helper.
const clockSource=resolve(root,'packages/settings/video-settings/lib/types/audio-tail-clock.js');
const clockTarget=resolve(root,'app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js');
if(!lstatSync(clockSource).isFile()||lstatSync(clockSource).isSymbolicLink()
  ||!lstatSync(clockTarget).isFile()||lstatSync(clockTarget).isSymbolicLink())throw new Error('Invalid receipt helper output');
writeFileSync(clockTarget,readFileSync(clockSource));
