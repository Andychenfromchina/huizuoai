/** Consume the pinned terminal-retry producer only after the current compiler pass. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../core/', import.meta.url));
const producer = fileURLToPath(new URL('./apply-terminal-retry.py', import.meta.url));
const producerDigest = createHash('sha256').update(readFileSync(producer)).digest('hex');
if (producerDigest !== '321e60413315cbc3d222542d800035d11caf9d415118208de0497fa2ddf3d199') {
  throw new Error('Session producer digest mismatch');
}
const result = spawnSync('python3', [producer, '--workspace', workspace], { encoding: 'utf8' });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`Session producer failed: ${result.stderr}`);
const rows = JSON.parse(result.stdout);
const marker = JSON.parse(readFileSync(new URL('../core/session-terminal-producer.json', import.meta.url), 'utf8'));
const outputs = {
  'packages/core/session/lib/index.js': 'aee04b93ed89f39fa95db0eaebdb728d376bba295d67bde45e253367f4ca7b15',
  'packages/core/session/lib/types/surface.js': 'f91e8263d1b168d8580ec5b7b94bdb8c5ba480cb775114787d44e90900d69845',
};
if (marker.status !== 'READY' || rows.length !== 2 || rows.some(row => row.status !== 'APPLIED')) {
  throw new Error('Session must be rebuilt in this compiler pass before finalization');
}
for (const [relative, expected] of Object.entries(outputs)) {
  const actual = createHash('sha256').update(readFileSync(new URL(`../core/${relative}`, import.meta.url))).digest('hex');
  if (actual !== expected) throw new Error(`Session output digest mismatch: ${relative}`);
}
console.log(JSON.stringify({ status: 'READY', outputs }));
