import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import yaml from '../../tools/gate-harness/vendor/js-yaml.mjs';

const workflow = yaml.load(readFileSync(new URL('../../.github/workflows/stage1.yml', import.meta.url), 'utf8'));
const core = JSON.parse(readFileSync(new URL('../../core/package.json', import.meta.url), 'utf8'));
const job = workflow.jobs['migration-checks'];

test('CI installs the declared package manager before the actual build without implicit dependency installation', () => {
  const build = job.steps.findIndex(step => step.run === 'bash tools/build.sh');
  const setup = job.steps.findIndex(step => step.uses?.startsWith('pnpm/action-setup@'));
  assert.ok(setup >= 0 && setup < build, 'Fresh runners need pnpm before tools/build.sh');
  assert.match(job.steps[setup].uses, /@[a-f0-9]{40}$/);
  assert.equal(job.steps[setup].with.package_json_file, 'core/package.json');
  assert.equal(job.steps[setup].with.run_install, false, 'Input preflight must precede dependency scripts');
  assert.equal(core.packageManager, `pnpm@${core.devDependencies.pnpm}`);
});

test('migration CI remains read-only, bounded, and cannot waive failed source assembly', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(job['timeout-minutes'], 20);
  assert.equal(job['runs-on'], 'macos-15');
  assert.equal(job['continue-on-error'], undefined);
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with['persist-credentials'], false);
  const build = job.steps.find(step => step.run === 'bash tools/build.sh');
  assert.equal(build['continue-on-error'], undefined);
  assert.equal(build.if, undefined, 'failed input download must prevent assembly');
});

test('private inputs precede full build and behavior tests consume its emitted output', () => {
  const inputs = job.steps.findIndex(step => step.run?.includes('python3 tools/download-artifacts.py'));
  const build = job.steps.findIndex(step => step.run === 'bash tools/build.sh');
  const tests = job.steps.findIndex(step => step.run === 'npm test');
  assert.ok(inputs >= 0 && inputs < build && build < tests);
  assert.equal(job.steps[inputs].env.GH_TOKEN, '${{ github.token }}');
  assert.match(job.steps[inputs].run, /uname -m/);
  assert.equal(job.steps[inputs]['continue-on-error'], undefined);
  assert.match(readFileSync(new URL('../../core/scripts/build.ts', import.meta.url), 'utf8'), /build:native-system/);
});
