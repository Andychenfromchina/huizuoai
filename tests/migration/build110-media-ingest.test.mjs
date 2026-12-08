import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { measuredGeometry } from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';
import { localPolicy } from '../../app/input/guard/lib/policy.js';
import { localExecutionFailure } from '../../app/agent-host/lib/tool-errors.mjs';
import { shapeResultText } from '../../app/agent-host/lib/result-shaper.mjs';

const drawing = fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/', import.meta.url));
const integerRatio = (numerator, denominator) => ({ numerator, denominator });
const rows = [
  ['derived pixel ratio', {width:1440,height:1080,display_aspect_ratio:'16:9'}, {width:1920,height:1080,sourceGeometry:{width:1440,height:1080,sampleAspectRatio:integerRatio(4,3),rotationDegrees:0}}],
  ['consistent explicit ratio', {width:1440,height:1080,sample_aspect_ratio:'4:3',display_aspect_ratio:'16:9'}, {width:1920,height:1080,sourceGeometry:{width:1440,height:1080,sampleAspectRatio:integerRatio(4,3),rotationDegrees:0}}],
  ['standard frame', {width:1920,height:1080,sample_aspect_ratio:'1:1',display_aspect_ratio:'16:9'}, {width:1920,height:1080}],
  ['odd frame', {width:641,height:479,sample_aspect_ratio:'1:1'}, {width:642,height:480,sourceGeometry:{width:641,height:479,sampleAspectRatio:integerRatio(1,1),rotationDegrees:0}}],
  ['contradictory ratios', {width:1440,height:1080,sample_aspect_ratio:'1:1',display_aspect_ratio:'16:9'}, {reason:'display_aspect_ratio'}],
  ['malformed display ratio', {width:1440,height:1080,sample_aspect_ratio:'1:1',display_aspect_ratio:'1:-2'}, {reason:'display_aspect_ratio'}],
  ['unresolved nonstandard SAR', {width:1440,height:1080,sample_aspect_ratio:'0:0'}, {reason:'sample_aspect_ratio'}],
  ['invalid matrix', {width:1440,height:1080,display_aspect_ratio:'16:9',side_data_list:[{side_data_type:'Display Matrix',displaymatrix:'invalid'}]}, {reason:'matrix_format'}],
];
const worker = spawnSync('python3', ['-B', '-c', `
import sys,json
sys.path.insert(0,sys.argv[1])
from render_ingest import measured_geometry
out=[]
for video in json.load(sys.stdin):
    try: out.append(measured_geometry(video))
    except ValueError as e: out.append({'reason':e.geometryFacts['reason']})
print(json.dumps(out))
`, drawing], {input:JSON.stringify(rows.map(([,video])=>video)), encoding:'utf8'});
for (const [index,[name,video,expected]] of rows.entries()) test('geometry: '+name, () => {
  assert.equal(worker.status,0,worker.stderr);
  const workerResult=JSON.parse(worker.stdout)[index];
  let host;
  try {host=measuredGeometry(video);} catch (error) {host={reason:error.diagnostics.geometryFacts.reason};}
  assert.deepEqual({host,worker:workerResult},{host:expected,worker:expected});
});

test('audio clock: Host recognizes terminal failure and retains source/derivative in long receipts', () => {
  const schema_version='baishang-local-audio-clock.v1';
  const value={schema_version,status:'FAILED',error_code:'EMPLOYEE_AUDIO_CLOCK_WRITERS_UNKNOWN'};
  assert.equal(localExecutionFailure('baishang_local_exec',value)?.retryable,false);
  const result={schema_version,status:'COMPLETED_LOCAL',output:{path:'/media/derivative.mov',sha256:'2'.repeat(64),size:500},lineage_path:'/media/lineage.json',lineage:{original:{path:'/media/input.mp4',sha256:'1'.repeat(64)},transform:{originalPacketTimelinePreserved:false},eligibility:{synchronizationAccepted:false}},extra:'x'.repeat(9000)};
  const projected=shapeResultText({tool:'baishang_local_exec',text:JSON.stringify(result),writeReceipt:()=>'/media/full.json'}).text;
  for (const reference of [result.output.path,result.output.sha256,result.lineage_path,result.lineage.original.sha256]) assert.ok(projected.includes(reference),reference);
});

test('audio clock: normalizer preserves regular media, rejects wrong SHA and requires human confirmation for an eligible discontinuity', async t => {
  const { normalize_audio_clock_clm:normalize }=await import('../../app/input/guard/lib/local-audio-clock.js');
  const dir=await mkdtemp(join(process.env.HUIZUO_TC_MEDIA_TMP||tmpdir(),'tc094-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=join(dir,'outputs');
  await mkdir(output);
  const policy=localPolicy({workspaceRoot:dir,outputRoot:output});
  const original=await readFile(join(drawing,'samples/user-portrait-static-16x9.mp4'));
  const source=join(dir,'fixture.mp4');
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const args=bytes=>({normalize_audio_clock_clm:{asset_path:source,source_sha256:sha(bytes),clock_policy:'preserve_decoded_samples',acknowledge_clock_reconstruction:true},outputDirectory:output});
  await writeFile(source,original);
  await assert.rejects(normalize(policy,{...args(original),normalize_audio_clock_clm:{...args(original).normalize_audio_clock_clm,source_sha256:'0'.repeat(64)}}),/EMPLOYEE_AUDIO_CLOCK_SOURCE_CHANGED/);
  const continuous=await normalize(policy,args(original));
  assert.equal(continuous.error_code,'EMPLOYEE_AUDIO_CLOCK_NORMALIZATION_NOT_REQUIRED');
  assert.deepEqual(await readdir(output),[]);

  // This repository MP4 has one constant-delta audio STTS run and one short final packet.
  // Shift each AAC sample delta by one native tick. Sample bytes, video and track offsets stay unchanged.
  const discontinuous=Buffer.from(original);
  const stts=discontinuous.lastIndexOf(Buffer.from('stts'));
  assert.ok(stts>0);
  assert.equal(discontinuous.readUInt32BE(stts+16),1024);
  discontinuous.writeUInt32BE(1,stts+12); // AAC encoder priming stays at its original timestamp.
  discontinuous.writeUInt32BE(32,stts+20);
  discontinuous.writeUInt32BE(1025,stts+24);
  await writeFile(source,discontinuous);
  const denied=await normalize(policy,args(discontinuous));
  assert.equal(denied.error_code,'EMPLOYEE_AUDIO_CLOCK_USER_CONFIRMATION_REQUIRED');
  assert.deepEqual(await readdir(output),[]);

  let calls=0;
  const accepted=await normalize(policy,args(discontinuous),undefined,async captured=>{
    calls++;
    assert.equal(captured.sha256,sha(discontinuous));
    return true;
  });
  assert.equal(calls,1);
  assert.equal(accepted.status,'COMPLETED_LOCAL',JSON.stringify(accepted));
  assert.equal(accepted.lineage.checks.nativePcmIdentity,true);
  assert.equal(accepted.lineage.checks.fullDecode,true);
  assert.equal(accepted.lineage.checks.videoPacketIdentity,true);
  assert.equal(accepted.lineage.eligibility.synchronizationAccepted,false);
  assert.equal(accepted.output.sha256,sha(await readFile(accepted.output.path)));
  assert.equal(sha(await readFile(source)),sha(discontinuous));
  assert.deepEqual(JSON.parse(await readFile(accepted.lineage_path,'utf8')),accepted.lineage);
});

test('audio clock: a quiet mid-sentence interval cannot absorb a whole-frame shift', async () => {
  const {create_audio_clock_evidence_clm:measure}=await import('../../app/input/guard/lib/local-audio-clock.js');
  const sample=Buffer.alloc(4);sample.writeFloatLE(0.25);
  const clock=measure([0,3,0],[1,5,6],1);
  clock.feed(sample);clock.feed(Buffer.alloc(16));clock.feed(sample);
  assert.throws(()=>clock.finish(2,0,3),/EMPLOYEE_AUDIO_CLOCK_ACTIVE_TIMING_REQUIRES_REVIEW/);
  const tail=measure([0,3],[1,5],1);
  tail.feed(sample);tail.feed(Buffer.alloc(16));
  assert.deepEqual(tail.finish(2,0,3),{maxActiveClockChangeSamples:0,trailingZeroSampleFrames:4,maxPrefixClockChangeThroughLastNonzeroSamples:0,lastNonzeroSampleExclusiveEnd:1,overFrameChangesRestrictedToActualZeroSuffix:true});
});
