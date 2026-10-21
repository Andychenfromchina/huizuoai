/** Consume the pinned terminal-retry producer only after the current compiler pass. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../core/', import.meta.url));
const producer = fileURLToPath(new URL('./apply-terminal-retry.py', import.meta.url));
const producerDigest = createHash('sha256').update(readFileSync(producer)).digest('hex');
if (producerDigest !== '8c8549ba89dd1c92169a8d65e5de010ffda6146de6baf38b6170a5db36182858') {
  throw new Error('Session producer digest mismatch');
}
const result = spawnSync('python3', [producer, '--workspace', workspace], { encoding: 'utf8' });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`Session producer failed: ${result.stderr}`);
const rows = JSON.parse(result.stdout);
const marker = JSON.parse(readFileSync(new URL('../core/session-terminal-producer.json', import.meta.url), 'utf8'));
const outputs = {
  'packages/core/session/lib/index.js': '4cf4c1ae4fd4a5fff43a0310a608bd666392a8ac763fc999d9e5515465d5b824',
  'packages/core/session/lib/types/surface.js': '0c053cb0edd64a9ee5494dd79d76f031f716204acc072acfea3a1c7b35b028ee',
};
if (marker.status !== 'READY' || rows.length !== 2 || rows.some(row => row.status !== 'APPLIED')) {
  throw new Error('Session must be rebuilt in this compiler pass before finalization');
}
for (const [relative, expected] of Object.entries(outputs)) {
  const actual = createHash('sha256').update(readFileSync(new URL(`../core/${relative}`, import.meta.url))).digest('hex');
  if (actual !== expected) throw new Error(`Session output digest mismatch: ${relative}`);
}
console.log(JSON.stringify({ status: 'READY', outputs }));
