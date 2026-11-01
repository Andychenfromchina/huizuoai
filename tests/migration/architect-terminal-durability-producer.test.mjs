import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const agentPath = 'core/packages/core/agent-loop/lib/index.js';
const original = JSON.parse(readFileSync(join(root, 'provenance/terminal-retry-producer.json')));
const revision = JSON.parse(readFileSync(join(root, 'provenance/terminal-retry-producer-r2.json')));
const finalAgent = readFileSync(join(root, agentPath), 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'huizuo-terminal-durability-'));
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  for (const path of ['tools/finalize-terminal-runtime.mjs', 'provenance/terminal-retry-producer.json',
    'provenance/terminal-retry-producer-r2.json', revision.maintainedSource.path]) {
    write(path, readFileSync(join(root, path)));
  }
  assert.equal(sha(finalAgent), revision.agent.finalSha256);
  let base = finalAgent;
  for (const row of original.agent.operations.toReversed()) {
    assert.equal(base.split(row.replace).length, 2);
    base = base.replace(row.replace, () => row.find);
  }
  assert.equal(sha(base), revision.agent.baseSha256);
  write(agentPath, base);
  return { dir, write, base, run: phase => spawnSync(process.execPath,
    [join(dir, 'tools/finalize-terminal-runtime.mjs'), phase], { encoding: 'utf8' }) };
}

test('normal AgentLoop successor preserves the complete original producer and exact final bytes', () => {
  assert.deepEqual(revision.previousRevision.value, original);
  const f = fixture();
  const result = f.run('agent');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(f.dir, agentPath), 'utf8'), finalAgent);
});

test('terminal producer rejects changed compiled input without writing it', () => {
  const f = fixture();
  f.write(agentPath, f.base + '\n');
  const result = f.run('agent');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires fresh compiled input/);
  assert.equal(readFileSync(join(f.dir, agentPath), 'utf8'), f.base + '\n');
});

test('terminal producer rejects changed maintained source without adopting output', () => {
  const f = fixture();
  f.write(revision.maintainedSource.path, 'changed source');
  const result = f.run('agent');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /maintained source drift/);
  assert.equal(readFileSync(join(f.dir, agentPath), 'utf8'), f.base);
});

test('full host phase still rejects previously finalized wires before any agent write', () => {
  const f = fixture();
  f.write('core/packages/api/session-controller/lib/typert.host.js', 'const terminalRetryRequestSchema = {};');
  const result = f.run('host');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /terminal wire requires fresh generation/);
  assert.equal(readFileSync(join(f.dir, agentPath), 'utf8'), f.base);
});
