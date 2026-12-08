import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHost, createWorld, createHost, SESSION } from './helpers/pipeline-fake-host.mjs';

const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const workspace = tmpdir();
const videoSource = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/subtitle-prd-r1/incident-rendered-r6/editing/edited-final.mp4';
const videoSha = createHash('sha256').update(readFileSync(videoSource)).digest('hex');

function observeDispatches(host, dispatches) {
  const execute = host.ctx.tools.execute;
  host.ctx.tools.execute = async input => {
    for (const block of input.calls ?? [input]) dispatches.push(block.name);
    if (input.name === 'platform_publish_status_read') {
      const value = { state: 'NOT_SUBMITTED' };
      return { results: [{ callId: input.callId, result: { content: [{ type: 'text', text: JSON.stringify(value) }], value } }], additionalContexts: [], concluded: false };
    }
    return execute(input);
  };
}

function fixture(t, { missing = false, insufficient = false, strict = true, otherVersion = false } = {}) {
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
  const policyVersion = otherVersion ? manifest.version + 1 : manifest.version;
  const policy = `作品 ${manifest.display_id} V${policyVersion} 发布前必须核验字幕覆盖，含推定字幕须经我确认。`;
  const host = createHost(mod, world, { workspace: root, text: strict ? policy : '发布这个作品' });
  if (strict) host.human('发布这个作品');
  const dispatches = [];
  const outcomes = [];
  observeDispatches(host, dispatches);
  const call = host.call;
  host.call = async (name, ...args) => {
    const start = dispatches.length;
    const result = await call(name, ...args);
    outcomes.push({ name, status: result.status ?? result.overall ?? null, code: result.error?.code ?? result.code ?? null,
      reviewRequired: result.reviewRequired ?? false, coverage: result.subtitleCoverage ?? null, dispatches: dispatches.slice(start) });
    return result;
  };
  t.after(() => {
    t.diagnostic(JSON.stringify({ work: manifest.display_id, version: manifest.version, videoSha, instruction: strict ? policy : null,
      outcomes, publicationAdapterCalls: world.published ?? 0, generationAdapterCalls: world.executed ?? 0,
      renderAdapterCalls: dispatches.filter(name => name === 'video_settings_render').length }));
    rmSync(root, { recursive: true, force: true });
  });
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

for (const scenario of [
  { name: 'missing', missing: true },
  { name: 'insufficient', insufficient: true },
  { name: 'inferred' },
]) {
  test(`ordinary publication forwards the ${scenario.name} subtitle notice without waiting for review`, async t => {
    const { world, host, manifestPath } = fixture(t, { ...scenario, strict: false });
    const result = await host.call('publish', { manifestPath, platforms: ['douyin'] });
    assert.equal(result.reviewRequired ?? false, false);
    assert.equal(world.published, 1);
    if (scenario.missing) assert.equal(result.subtitleCoverage.verdict, 'UNKNOWN');
    else if (scenario.insufficient) assert.equal(result.subtitleCoverage.verdict, 'INSUFFICIENT');
    else assert.match(result.subtitleCoverage.scriptInferred.notice, /未经听辨核验/);
  });
}

test('a subtitle restriction on another version does not stop this publication', async t => {
  const { world, host, manifestPath } = fixture(t, { missing: true, otherVersion: true });
  await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(world.published, 1);
});


test('a blocked publication leaves the task status reader available', async t => {
  const { world, host, manifestPath } = fixture(t, { missing: true });
  const stopped = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(stopped.error?.code ?? stopped.code, 'SUBTITLE_COVERAGE_INSUFFICIENT');
  host.human('查看当前任务状态');
  const status = await host.call('task_status', {});
  assert.ok(status && !status.error, JSON.stringify(status));
  assert.equal(world.published ?? 0, 0);
  assert.equal(world.executed ?? 0, 0);
  assert.equal(host.hostCalls('video_settings_render').length, 0);
});

test('a new subtitle requirement permits a status read for an interrupted publish step', async t => {
  const { world, host, manifestPath } = fixture(t, { missing: true, strict: false });
  let interrupted;
  const execute = host.ctx.tools.execute;
  host.ctx.tools.execute = async input => {
    for (const block of input.calls ?? [input]) {
      if (block.name === 'platform_publish_direct') interrupted = host.readRecord();
    }
    return execute(input);
  };
  const args = { manifestPath, platforms: ['douyin'] };
  await host.call('publish', args);
  assert.ok(Object.values(interrupted.pipelines).some(pipeline => pipeline.steps.some(step =>
    step.stage === 'publish' && step.state === 'STARTED')));
  host.writeRecord(interrupted);
  const reopened = createHost(mod, world, { userData: host.userData, workspace: dirname(manifestPath), text: '发布这个作品' });
  const recoveryCalls = [];
  observeDispatches(reopened, recoveryCalls);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  reopened.human('作品 ' + manifest.display_id + ' V' + manifest.version + ' 发布前必须核验字幕覆盖。');
  reopened.human('发布这个作品');
  const result = await reopened.call('publish', args);
  const pipeline = Object.values(reopened.readRecord().pipelines).find(item => item.kind === 'publish');
  const state = pipeline.data.platforms.douyin;
  t.diagnostic(JSON.stringify({ recoveryCalls, retainedState: state?.state, addedPublications: world.published - 1 }));
  assert.notEqual(result.error?.code, 'SUBTITLE_COVERAGE_INSUFFICIENT');
  assert.equal(state.state, 'UNKNOWN');
  assert.equal(state.interrupted, true);
  assert.ok(recoveryCalls.includes('platform_publish_status_read'));
  assert.deepEqual([...new Set(recoveryCalls)], ['platform_publish_status_read']);
  assert.equal(world.published, 1);
});

test('revoking this version’s explicit check restores the ordinary publishing path', async t => {
  const { world, host, manifestPath } = fixture(t, { missing: true });
  const stopped = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(stopped.error?.code ?? stopped.code, 'SUBTITLE_COVERAGE_INSUFFICIENT');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  host.human('作品 ' + manifest.display_id + ' V' + manifest.version + ' 取消字幕质量门槛。');
  host.human('发布这个作品');
  const result = await host.call('publish', { manifestPath, platforms: ['douyin'] });
  assert.equal(result.subtitleCoverage.verdict, 'UNKNOWN');
  assert.equal(world.published, 1);
});

test('explicit checks survive a version comma and a second requirement before any publish dispatch',async t=>{
  const {host,world,manifestPath}=fixture(t,{missing:true,strict:false});
  const m=JSON.parse(readFileSync(manifestPath,'utf8'));
  const say=text=>host.human('作品 '+m.display_id+' V'+m.version+'，'+text);
  const publish=async()=>{host.human('发布这个作品');return host.call('publish',{manifestPath,platforms:['douyin']});};
  say('发布前必须核验字幕覆盖。发布前必须人工确认5秒处口型匹配。');
  assert.equal((await publish()).error?.code,'SUBTITLE_COVERAGE_INSUFFICIENT');
  say('取消字幕质量门槛。');
  say('发布前必须人工确认10秒处口型匹配。');
  say('我已人工确认10秒处口型匹配，允许发布。');
  assert.equal((await publish()).error?.code,'LIP_SYNC_REVIEW_REQUIRED');
  assert.equal(world.published??0,0);
  say('我已人工确认5秒处口型匹配。');
  await publish();
  assert.equal(world.published,1);
});

test('a platform-specific subtitle condition holds only the requested platform',async t=>{
  const {host,world,manifestPath}=fixture(t,{missing:true,strict:false});
  const m=JSON.parse(readFileSync(manifestPath,'utf8'));
  host.human('作品 '+m.display_id+' V'+m.version+'，抖音发布前必须核验字幕覆盖。');
  host.human('发布这个作品');
  const result=await host.call('publish',{manifestPath,platforms:['douyin']});
  assert.equal(result.error?.code,'SUBTITLE_COVERAGE_INSUFFICIENT');
  assert.equal(world.published??0,0);
  host.human('发布这个作品');
  await host.call('publish',{manifestPath,platforms:['kuaishou']});
  assert.equal(world.published,1);
});

test('two scoped inferred-subtitle checks retain their own pending review on the same version',async t=>{
  const {host,world,manifestPath}=fixture(t,{strict:false});
  const m=JSON.parse(readFileSync(manifestPath,'utf8'));
  const platforms=['douyin','kuaishou'];
  for(const platform of ['抖音','快手'])
    host.human('作品 '+m.display_id+' V'+m.version+'，'+platform+'发布前必须核验字幕覆盖，含推定字幕须经我确认。');
  host.human('发布这个作品');
  const result=await host.call('publish',{manifestPath,platforms});
  assert.equal(result.reviewRequired,true);
  assert.equal(world.published??0,0);
  host.human('我确认按剧本推定字幕发布这个版本');
  const approved=await host.call('publish',{manifestPath,platforms});
  assert.notEqual(approved.reviewRequired,true);
  assert.equal(world.published,1);
});

test('a second named destination can omit the repeated before-publishing prefix',async t=>{
  const {host,world,manifestPath}=fixture(t,{missing:true,strict:false});
  const m=JSON.parse(readFileSync(manifestPath,'utf8'));
  host.human('作品 '+m.display_id+' V'+m.version+'，抖音发布前必须人工确认5秒处口型匹配，快手务必核验字幕覆盖。');
  for(const [platform,code] of [['douyin','LIP_SYNC_REVIEW_REQUIRED'],['kuaishou','SUBTITLE_COVERAGE_INSUFFICIENT']]){
    host.human('发布这个作品');
    const result=await host.call('publish',{manifestPath,platforms:[platform]});
    assert.equal(result.error?.code,code);
    assert.equal(world.published??0,0);
  }
  host.human('发布这个作品');
  await host.call('publish',{manifestPath,platforms:['wechat_channels']});
  assert.equal(world.published,1);
});
