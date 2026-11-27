import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileProtection, localPolicy, selectedOutputRoot, assertUserPath } from '../../app/input/guard/lib/policy.js';

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'read-only-file-access-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'Library/Application Support/BaishangAI');
  const log = join(root, 'official-electron/profile-v1/baishang-electron-v1/agent-host/task-records/readable.json');
  const membership = join(root, 'membership-os-store-v1/account.json');
  const profile = join(root, 'official-electron/profile-v1/baishang-electron-v1/harness/profiles/desktop/cordis.yml');
  const media = join(home, 'media/original.mp4');
  for (const path of [log, membership, profile, media]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'fixture');
  }
  const workspace = join(home, 'workspace');
  const managedWorkspace = join(root, 'official-electron/profile-v1/baishang-electron-v1/workspace');
  const mediaOutput = join(managedWorkspace, 'media-output');
  const appDataRoot = join(root, 'official-electron/profile-v1');
  mkdirSync(workspace);
  mkdirSync(mediaOutput, { recursive: true });
  return { home, root, log, membership, profile, media, workspace: managedWorkspace, mediaOutput, appDataRoot,
    policy: fileProtection({}, workspace, home) };
}
import { dirname } from 'node:path';

test('non-sensitive task logs are readable without opening member or profile stores', async t => {
  const f = fixture(t);
  assert.equal(assertUserPath(f.policy, f.log), f.log);
  assert.throws(() => assertUserPath(f.policy, f.membership), /^Error: EMPLOYEE_FILE_PROTECTED$/);
  assert.throws(() => assertUserPath(f.policy, f.profile), /^Error: EMPLOYEE_FILE_PROTECTED$/);
});

test('reading a log never grants a write into application state', async t => {
  const f = fixture(t);
  assert.equal(assertUserPath(f.policy, f.log), f.log);
  assert.throws(() => assertUserPath(f.policy, f.log, { write: true }), /^Error: EMPLOYEE_FILE_PROTECTED$/);
});

test('ordinary source reading stays separate from source mutation', async t => {
  const f = fixture(t);
  assert.equal(assertUserPath(f.policy, f.media), f.media);
  assert.throws(() => assertUserPath(f.policy, f.media, { write: true }), /^Error: EMPLOYEE_ORIGINAL_READ_ONLY$/);
});

test('managed workspace output stays writable while private application state does not', async t => {
  const f = fixture(t);
  const policy = localPolicy({ workspaceRoot: f.workspace, outputRoot: f.mediaOutput, appDataRoot: f.appDataRoot }, f.home);
  assert.equal(selectedOutputRoot(policy), f.mediaOutput);
  assert.throws(() => assertUserPath(policy, f.log, { write: true }), /^Error: EMPLOYEE_FILE_PROTECTED$/);
  assert.throws(() => assertUserPath(policy, f.membership), /^Error: EMPLOYEE_FILE_PROTECTED$/);
});
