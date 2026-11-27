import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {visualFullSourceProjection} from '../../packages/settings/video-settings/src/selection-plan-contract.js';

const actual=JSON.parse(readFileSync(new URL('./fixtures/visual-full-source-clock-20261114.json',import.meta.url)));
test('full-source visual clock projection uses verified native end coverage and preserves immutable inputs',async t=>{
 for(const mode of ['original','partial-clip','offset-clip','partial-plan','multiple-ranges','past-working-end','different-source','missing-clock-proof','unverified-ingest','wrong-working-clock','missing-origin','offset-timeline','different-source-end'])await t.test(mode,()=>{
  const ingest=structuredClone(actual.ingest),selected={source:structuredClone(ingest.workingSource),ingest};
  const request={source:{path:ingest.originalSource.path,sha256:ingest.originalSource.sha256},clip:structuredClone(actual.clip)};
  const plan={basis:'VISUAL_FRAMES',ranges:structuredClone(actual.ranges)};
  if(mode==='partial-clip')request.clip.endSeconds=10;
  if(mode==='offset-clip')request.clip.startSeconds=1;
  if(mode==='partial-plan')plan.ranges[0].endSeconds=15;
  if(mode==='multiple-ranges')plan.ranges=[{startSeconds:0,endSeconds:4},{startSeconds:5,endSeconds:15.08}];
  if(mode==='past-working-end')plan.ranges[0].endSeconds=16;
  if(mode==='different-source')request.source.sha256='f'.repeat(64);
  if(mode==='missing-clock-proof')delete ingest.normalization.receipt.sourceClockEvidence;
  if(mode==='unverified-ingest')ingest.normalization.receipt.result.status='UNKNOWN';
  if(mode==='wrong-working-clock')ingest.clock.frameCount=363;
  if(mode==='missing-origin')delete ingest.normalization.receipt.parameters.timeline.commonOrigin;
  if(mode==='offset-timeline')ingest.normalization.receipt.parameters.timeline.audioPrefixSamples=1;
  if(mode==='different-source-end')ingest.normalization.receipt.audioEvidence.sourceSampleFrames+=1;
  const before=structuredClone({request,selected,plan}),projection=visualFullSourceProjection(request,selected,plan);
  if(mode==='original')assert.deepEqual(projection,{clip:{startSeconds:0,endSeconds:362/24},ranges:[{startSeconds:0,endSeconds:362/24}]});
  else assert.equal(projection,undefined);
  assert.deepEqual({request,selected,plan},before);
 });
});
