import test from 'node:test';
import assert from 'node:assert/strict';
import {compileDialoguePlan} from '../../core/packages/settings/video-settings/src/dialogue.ts';
import {registerHooks} from 'node:module';
import {validate} from '../../app/agent-host/lib/schema-check.mjs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 if(specifier==='./types.js' && context.parentURL?.endsWith('/src/tool-schema.js'))return {url:new URL('./types.ts',context.parentURL).href,shortCircuit:true};
 return next(specifier,context);
}});
const {TOOL_DEFS}=await import('../../app/agent-host/lib/pipelines.mjs');
const {videoSettingsRenderParameters}=await import('../../core/packages/settings/video-settings/src/tool-schema.js');
const {validateSelectionPlan,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

const context={task:{sessionId:'session',taskId:'task'},operationId:'original',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64)};
const words=Array.from({length:6},(_,i)=>({wordIndex:i,text:`词${i}`,startSeconds:i,endSeconds:i+.5}));
const ranges=[{startSeconds:1,endSeconds:2.5},{startSeconds:4,endSeconds:4.5}];
const full=()=>({...structuredClone(context),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:5}]});
const selected=()=>({...full(),coverage:'selected-ranges',sentences:[{firstWordIndex:1,lastWordIndex:2},{firstWordIndex:4,lastWordIndex:4}]});
const correction=(i,kind='USER_CONFIRMED')=>({wordIndex:i,originalText:words[i].text,text:'修正',evidence:{kind,note:'已核对原话'}});
const rejected=(plan,r=ranges)=>assert.throws(()=>compileDialoguePlan(plan,context,words,r),{code:'DIALOGUE_PLAN_INVALID'});

test('selected coverage accepts exactly the retained words without changing source indices or timings',()=>{
 const p=selected();p.corrections=[correction(4)];const before=structuredClone({p,words,ranges});
 assert.deepEqual(compileDialoguePlan(p,context,words,ranges),[{wordIndex:4,text:'修正'}]);
 assert.deepEqual({p,words,ranges},before);
});
test('legacy and explicit all-words coverage still require every original word',()=>{
 for(const coverage of [undefined,'all-words']){
  const p=full();if(coverage)p.coverage=coverage;
  assert.deepEqual(compileDialoguePlan(p,context,words,ranges),[]);
  p.sentences=[{firstWordIndex:1,lastWordIndex:5}];rejected(p);
 }
});
test('selected coverage rejects missing ranges, empty selections and boundaries through a word',()=>{
 for(const r of [undefined,[],[{startSeconds:1.25,endSeconds:2.5}],[{startSeconds:.6,endSeconds:.9}],
  [{startSeconds:4,endSeconds:4.5},{startSeconds:1,endSeconds:2.5}],
  [{startSeconds:1,endSeconds:Infinity}], [{startSeconds:-1,endSeconds:2.5}],
  [{startSeconds:1,endSeconds:2.5,unknown:true}]]){
  assert.throws(()=>compileDialoguePlan(selected(),context,words,r),{code:'DIALOGUE_PLAN_INVALID'});
 }
});
test('selected coverage cannot omit, duplicate, reorder or bridge discarded words',()=>{
 for(const sentences of [[{firstWordIndex:1,lastWordIndex:2}],
  [{firstWordIndex:1,lastWordIndex:4}],
  [{firstWordIndex:4,lastWordIndex:4},{firstWordIndex:1,lastWordIndex:2}],
  [{firstWordIndex:1,lastWordIndex:2},{firstWordIndex:2,lastWordIndex:2},{firstWordIndex:4,lastWordIndex:4}]]){
  rejected({...selected(),sentences});
 }
});
test('corrections are confined to the retained words and preserve original evidence checks',()=>{
 for(const mutate of [p=>p.corrections.push(correction(0)),p=>p.corrections.push(correction(1),correction(1)),
  p=>{const c=correction(1);c.originalText='别的词';p.corrections.push(c)},p=>p.sourceSha256='c'.repeat(64),
  p=>p.coverage='anything',p=>p.unknown=true]){const p=selected();mutate(p);rejected(p)}
});
test('context-only suggestions stay unapplied under selected coverage',()=>{
 const p=selected();p.corrections=[correction(1,'CONTEXT_ONLY')];
 assert.deepEqual(compileDialoguePlan(p,context,words,ranges),[]);
});
test('both public render entry schemas advertise and accept the same explicit coverage',()=>{
 const schemas=[TOOL_DEFS.produce_video.parameters.properties.selectionPlan,
  videoSettingsRenderParameters.properties.request.properties.selectionPlan].map(plan=>{
   const branches=plan.oneOf??[plan];
   const speech=branches.filter(branch=>branch.properties.dialogue);
   assert.equal(speech.length,1,'exactly one speech branch carries dialogue coverage');
   if(plan.oneOf)assert.ok(branches.some(branch=>branch.properties.basis?.const==='VISUAL_FRAMES'&&!branch.properties.dialogue));
   return speech[0].properties.dialogue;
  });
 for(const schema of schemas){
  assert.deepEqual(validate(schema,selected()),[]);
  assert.notEqual(validate(schema,{...selected(),coverage:'partial'}).length,0);
  assert.deepEqual(validate(schema,full()),[]);
 }
});

test('the durable selection ledger accepts compiled selected coverage and retains its original binding',()=>{
 const content={wav:{sha256:context.wavSha256}};
 const record={task:context.task,operationId:context.operationId,currentAttemptId:'attempt-1',
  attempts:[{attemptId:'attempt-1',result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}}],
  selection:{request:{selectionGoal:'保留指定片段',dialogueReview:true},selected:{source:{sha256:context.sourceSha256},ingest:{clock:{durationSeconds:6}}}}};
 const plan={attemptId:'attempt-1',transcriptSha256:digest(content),reason:'保留已核对片段',ranges,dialogue:selected()};
 plan.dialogue.corrections=[correction(4)];
 compileDialoguePlan(plan.dialogue,context,words,ranges);
 assert.doesNotThrow(()=>validateSelectionPlan(record,plan));
 for(const mutate of [p=>delete p.dialogue.coverage,p=>p.dialogue.coverage='partial',
  p=>p.dialogue.sentences.push({firstWordIndex:4,lastWordIndex:4}),p=>p.dialogue.corrections.push(correction(3)),
  p=>p.dialogue.operationId='different',p=>p.transcriptSha256='c'.repeat(64)]){
  const invalid=structuredClone(plan);mutate(invalid);assert.throws(()=>validateSelectionPlan(record,invalid));
 }
 for(const coverage of [undefined,'all-words']){
  const legacy={...plan,dialogue:full()};if(coverage)legacy.dialogue.coverage=coverage;
  assert.doesNotThrow(()=>validateSelectionPlan(record,legacy));
 }
});
