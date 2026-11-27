import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHost, createWorld, createHost, SESSION } from './helpers/pipeline-fake-host.mjs';

const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const workspace = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/subtitle-prd-r1/host-gate';
const videoSource = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/subtitle-prd-r1/incident-rendered-r6/editing/edited-final.mp4';
const videoSha = createHash('sha256').update(readFileSync(videoSource)).digest('hex');

function fixture(t, { missing = false, insufficient = false } = {}) {
  const root = join(workspace, crypto.randomUUID());
  const rendered = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/subtitle-prd-r1/incident-rendered-r6';
  cpSync(rendered, root, { recursive: true });
  copyFileSync('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/incoming/prd-subtitle-burnin/incident/render-request.json', join(root, 'snapshot.json'));
  if (missing) rmSync(join(root, 'editing/subtitle-coverage-report.v1.json'), { force: true });
  const report = missing ? null : JSON.parse(readFileSync(join(root, 'editing/subtitle-coverage-report.v1.json'), 'utf8'));
  if (insufficient) Object.assign(report, { coverageRatio: .27, uncoveredRegions: [0, 1], verdict: 'INSUFFICIENT' });
  if (!missing) writeFileSync(join(root, 'editing/subtitle-coverage-report.v1.json'), JSON.stringify(report, null, 2));
  const manifest = JSON.parse(readFileSync('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/incoming/prd-subtitle-burnin/incident/manifest.json', 'utf8'));
  manifest.session_id = SESSION;
  manifest.video.sha256 = videoSha;
  for (const artifact of manifest.artifacts) {
    if (artifact.role === 'final-video') artifact.sha256 = videoSha;
    if (artifact.role === 'final-subtitle') artifact.sha256 = createHash('sha256').update(readFileSync(join(root, 'editing/final-subtitles.json'))).digest('hex');
    if (artifact.role === 'mapped-transcript') artifact.sha256 = createHash('sha256').update(readFileSync(join(root, 'editing/mapped-transcript.json'))).digest('hex');
    if (artifact.role === 'content-qc') artifact.sha256 = createHash('sha256').update(readFileSync(join(root, 'editing/content-qc.json'))).digest('hex');
    if (artifact.role === 'editing') artifact.sha256 = createHash('sha256').update(readFileSync(join(root, 'editing/editing-receipt.json'))).digest('hex');
    if (artifact.role === 'edited-analysis') artifact.sha256 = createHash('sha256').update(readFileSync(join(root, 'editing/edited-analysis.wav'))).digest('hex');
  }
  if (!missing) manifest.artifacts.push({ kind: 'receipt', role: 'subtitle-coverage', path: 'editing/subtitle-coverage-report.v1.json',
    sha256: createHash('sha256').update(readFileSync(join(root, 'editing/subtitle-coverage-report.v1.json'))).digest('hex') });
  const manifestPath = join(root, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const world = createWorld();
  world.readFile = path => readFileSync(path, 'utf8');
  const host = createHost(mod, world, { workspace: root, text: '发布这个作品' });
  const execute = host.ctx.tools.execute;
  host.ctx.tools.execute = async input => {
    if (input.name === 'platform_publish_status_read') {
      const value = { state: 'NOT_SUBMITTED' };
      return { results: [{ callId: input.callId, result: { content: [{ type: 'text', text: JSON.stringify(value) }], value } }], additionalContexts: [], concluded: false };
    }
    return execute(input);
  };
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { world, host, manifestPath };
}

test('missing coverage report is not treated as publishable', async t => {
  const { world, host, manifestPath } = fixture(t, { missing: true });
  const result = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(result.error?.code ?? result.code, 'SUBTITLE_COVERAGE_INSUFFICIENT');
  assert.equal(world.published ?? 0, 0);
});

test('insufficient coverage stops before any platform call', async t => {
  const { world, host, manifestPath } = fixture(t, { insufficient: true });
  const result = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(result.error?.code ?? result.code, 'SUBTITLE_COVERAGE_INSUFFICIENT');
  assert.equal(world.published ?? 0, 0);
});

test('inferred subtitles require a new natural confirmation and preserve the notice', async t => {
  const { world, host, manifestPath } = fixture(t);
  const first = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(first.reviewRequired, true, JSON.stringify(first));
  assert.match(first.subtitleCoverage.scriptInferred.notice, /未经听辨核验/);
  assert.equal(world.published ?? 0, 0);
  host.human('我确认按剧本推定字幕发布这个版本');
  const second = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.notEqual(second.error?.code ?? second.code, 'SUBTITLE_COVERAGE_INSUFFICIENT', JSON.stringify(second));
  assert.equal(world.published, 1, JSON.stringify(second));
  assert.match(second.subtitleCoverage.scriptInferred.notice, /未经听辨核验/);
});
