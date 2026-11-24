// G-R7 (PRD R7 「同一份请求只有一套校验规则」): the selection plan has one rule set. Four places must agree:
//   1. the produce_video tool schema the model sees   (app/agent-host/lib/pipelines.mjs TOOL_DEFS)
//   2. the video_settings_render tool schema          (core video-settings src/tool-schema.js)
//   3. the Engine's validator                          (core video-settings src: completeSelection, compileDialoguePlan)
//   4. the Host's frame check / the work ledger        (dsh-delivery-results lib/work-store.js validateSelectionPlan)
// The gate builds every optional field the render schema allows on a plan that is otherwise valid, and asks each
// validator. A field one place accepts and another refuses is the Build90 failure (HF6: platformCopy; HF8:
// evidence.context and contextProposalCount), where a valid plan could never render.
//
// Owners: chat E (one shared plan validator; the Engine side), chat D (work-store.js, the lasting fix), chat C (the
//   Host's produce_video schema and its call of the shared validator).
// RED on 801b1202: work-store.js refuses platformCopy, evidence.context and contextProposalCount, which the render
//   schema and the Engine accept; produce_video's schema lacks dialogue.contextProposalCount; no shared validator exists.
// GREEN: the two schemas have the same plan fields (apart from the declared Host-only ones); work-store.js and the shared
//   validator accept every schema-valid variant and refuse every invalid one, with the Engine's verdict.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mod,root} from './lib/env.mjs';
import {contract} from './lib/contracts.mjs';
const {videoSettingsRenderParameters}=await import('../../../packages/settings/video-settings/src/tool-schema.js');
const {compileDialoguePlan}=await import('../../../packages/settings/video-settings/src/dialogue.ts');
const {validateSelectionPlan,digest}=await import('../../../app/input/packages/dsh-delivery-results/lib/work-store.js');

// ---------------------------------------------------------------- 1 ⇔ 2: the two tool schemas name the same plan fields
const HOST_ONLY=new Set(['operationId','parts']); // produce_video addresses the original preparation; render does not
function paths(schema,prefix='',out=new Set()){
  if(!schema||typeof schema!=='object')return out;
  for(const branch of schema.oneOf??schema.anyOf??[])paths(branch,prefix,out);
  if(schema.type==='array'&&schema.items)paths(schema.items,prefix+'[]',out);
  for(const [key,value] of Object.entries(schema.properties??{})){const p=prefix?prefix+'.'+key:key;out.add(p);paths(value,p,out);}
  return out;
}
test('G-R7 the produce_video and video_settings_render schemas allow the same selection-plan fields',()=>{
  const produce=[...paths(mod.pipelines.TOOL_DEFS.produce_video.parameters.properties.selectionPlan)].filter(p=>!HOST_ONLY.has(p.split(/[.[]/)[0]));
  const render=[...paths(videoSettingsRenderParameters.properties.request.properties.selectionPlan)];
  const onlyRender=render.filter(p=>!produce.includes(p)),onlyProduce=produce.filter(p=>!render.includes(p));
  assert.deepEqual({onlyRender,onlyProduce},{onlyRender:[],onlyProduce:[]},
    'a field one tool schema allows and the other does not cannot reach the validator that needs it');
});

// ---------------------------------------------------------------- 3 ⇔ 4: the validators accept the same plans
const TASK={sessionId:'session-r7',taskId:'task-r7'},OP='op-r7',ATTEMPT='attempt-r7',SOURCE='a'.repeat(64),WAV='b'.repeat(64);
const WORDS=[{wordIndex:0,text:'大家',startSeconds:0,endSeconds:0.4},{wordIndex:1,text:'好',startSeconds:0.4,endSeconds:0.6},{wordIndex:2,text:'欢迎',startSeconds:0.6,endSeconds:1.0}];
const content={text:'大家好欢迎',words:WORDS,wav:{sha256:WAV}};
// A speech preparation as the ledger keeps it, settled and non-empty, with a 12 s source.
const record=()=>({task:TASK,operationId:OP,currentAttemptId:ATTEMPT,
  attempts:[{attemptId:ATTEMPT,result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}}],
  selection:{request:{selectionGoal:'保留开场问候'},selected:{source:{sha256:SOURCE},ingest:{clock:{durationSeconds:12,frameRate:{numerator:30,denominator:1}}}}}});
const dialogue=(extra={})=>({task:TASK,operationId:OP,sourceSha256:SOURCE,wavSha256:WAV,coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',
  corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:1},{firstWordIndex:2,lastWordIndex:2}],...extra});
const plan=(extra={})=>({attemptId:ATTEMPT,transcriptSha256:digest(content),ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场问候',...extra});
const contextFix={wordIndex:1,originalText:'好',text:'好',evidence:{kind:'CONTEXT_ONLY',note:'语境判断',context:'COMMON_WORD'}};
// Every optional plan field the render schema allows (cover needs presented frames: A6 covers it on the Host).
const VALID={
  'dialogue':plan({dialogue:dialogue()}),
  'dialogue.coverage':plan({dialogue:dialogue({coverage:'all-words'})}),
  'dialogue.contextProposalCount':plan({dialogue:dialogue({contextProposalCount:0})}),
  'dialogue.corrections[].evidence.context':plan({dialogue:dialogue({corrections:[contextFix]})}),
  'platformCopy':plan({platformCopy:{douyin:{title:'开场问候',description:'门店开场问候的完整片段。',lead:'大家好'}}}),
};
const INVALID={
  'an unknown plan field':plan({extra:true}),
  'an unknown dialogue field':plan({dialogue:dialogue({extra:true})}),
  'evidence.context on a non-CONTEXT_ONLY correction':plan({dialogue:dialogue({corrections:[{...contextFix,evidence:{kind:'AUDIO_REVIEW',note:'听辨',context:'COMMON_WORD'}}]})}),
  'a range past the source':plan({ranges:[{startSeconds:0,endSeconds:13}]}),
};
const verdict=fn=>{try{fn();return 'accept';}catch(error){return 'refuse:'+(error?.code??error?.message);}};
const engineDialogue=p=>p.dialogue?verdict(()=>compileDialoguePlan(p.dialogue,{task:TASK,operationId:OP,sourceSha256:SOURCE,wavSha256:WAV},WORDS,p.ranges)):'accept';

test('G-R7 fixture sanity: the minimal plan is accepted by the work ledger and the Engine dialogue compiler',()=>{
  assert.equal(verdict(()=>validateSelectionPlan(record(),plan())),'accept');
  assert.equal(engineDialogue(plan({dialogue:dialogue()})),'accept');
});
for(const [field,p] of Object.entries(VALID))test(`G-R7 a plan with ${field} (allowed by the render schema) is accepted by the Engine and by work-store.js`,()=>{
  assert.equal(engineDialogue(p),'accept','the Engine is the reference: it accepts this plan');
  assert.equal(verdict(()=>validateSelectionPlan(record(),p)),'accept',`work-store.js refuses ${field}, which the schema and the Engine accept`);
});
for(const [name,p] of Object.entries(INVALID))test(`G-R7 a plan with ${name} is refused by both`,()=>{
  const ledger=verdict(()=>validateSelectionPlan(record(),p));
  assert.notEqual(ledger,'accept','work-store.js accepts it');
  if(p.dialogue)assert.notEqual(engineDialogue(p),'accept','the Engine accepts it');
});

// ---------------------------------------------------------------- one shared validator (E r71-e4.1), used by both sides
const SHARED=contract('plan.module');
const loadShared=async()=>{
  assert.ok(existsSync(new URL(SHARED,root)),`${SHARED} is absent (chat E's plan validator contract r71-e4.1 §2; R71_CONTRACT_PLAN_MODULE overrides)`);
  const m=await import(new URL(SHARED,root).href);
  for(const name of ['checkSelectionPlan','checkDialoguePlan','planSchemaDrift'])assert.equal(typeof m[name],'function',`${SHARED} does not export ${name}`);
  return m;
};
// The consumer call of E §7 (the store's use): plan rules with the preparation's binding, then the word-free dialogue rules.
const sharedVerdict=(m,rec,p)=>verdict(()=>{const attempt=rec.attempts.at(-1);
  m.checkSelectionPlan(p,{attemptId:rec.currentAttemptId,durationSeconds:rec.selection.selected.ingest.clock.durationSeconds,
    transcriptSha256:digest(attempt.result.content),dialogueReview:rec.selection.request.dialogueReview===true});
  if(p.dialogue!==undefined)m.checkDialoguePlan(p.dialogue,{task:rec.task,operationId:rec.operationId,sourceSha256:rec.selection.selected.source.sha256,wavSha256:attempt.result.content.wav.sha256},null,p.ranges);});
test('G-R7 one shared plan validator exists and gives the same verdict as work-store.js and the Engine on every variant',async()=>{
  const m=await loadShared();
  for(const [name,p] of [...Object.entries(VALID),...Object.entries(INVALID)]){
    const a=sharedVerdict(m,record(),p),b=verdict(()=>validateSelectionPlan(record(),p));
    assert.equal(a==='accept',name in VALID,`${name}: shared validator says ${a}`);
    assert.equal(a==='accept',b==='accept',`${name}: shared ${a}, work-store.js ${b}`);
  }
});
test('G-R7 the shared module finds no drift in either tool schema',async()=>{
  const m=await loadShared();
  assert.deepEqual(m.planSchemaDrift(videoSettingsRenderParameters.properties.request.properties.selectionPlan),[],'video_settings_render');
  assert.deepEqual(m.planSchemaDrift(mod.pipelines.TOOL_DEFS.produce_video.parameters.properties.selectionPlan,{host:true}),[],'produce_video');
});
// G-R7-WORDS (grouped zero-duration words, 「三」 vs 「主、三」) is chat E's e3-grouped-words.test.mjs; the gate runner
// lists it with its own command (R71-GATES.md §3.8).
