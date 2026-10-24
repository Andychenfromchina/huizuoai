import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { workspaceFilePolicy, guardReason } from '../../app/input/guard/lib/policy.js';

const require = createRequire(new URL('../../core/apps/desktop/package.json', import.meta.url));
const profile = require('js-yaml').load(readFileSync(new URL('../../profile-templates/profile-cordis.patch.yml', import.meta.url), 'utf8'));
const tools = ['employee_artifact', 'media_evidence', 'architecture_audit'];
const main = profile.flatMap(row => row.insert ?? []).find(row => row.id === 'preset-new-media');
const guard = main.config.plugins.find(row => row.id === 'baishang-employee-runtime-guard');

test('normal employee profile admits existing artifact, media and architecture tools', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'r67-business-tools-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  for (const name of tools) assert(guard.config.businessTools.includes(name), `${name} absent from normal profile`);
  const policy = workspaceFilePolicy({ workspaceFilesOnly: true, workspaceRoot: workspace,
    businessTools: guard.config.businessTools });
  for (const name of tools) {
    assert(policy.businessTools.has(name));
    assert.equal(guardReason({ name }, policy), undefined);
  }
  assert.match(guardReason({ name: 'unknown_fixture_tool' }, policy), /MAINTENANCE_REQUIRED/);
});
