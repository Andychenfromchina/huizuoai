import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {hf9Fixture,hf9RecoveryFixture,produceStage,partialFailure,hash} from './build90-handoff-r1-engine-evidence-fixture.mjs';
test('HF9 maintained Engine normal result consumes the actual bound Auto-Editor command record',async t=>{
 const f=await hf9Fixture(t);
 assert.deepEqual(await f.verify(),f.result.artifacts);
});

const corruptions={
 missing:f=>{f.result.commands=[];},
 replaced:f=>{f.result.commands.find(x=>x.stage==='editing-auto-editor-plan').stdout='{}';},
 running:f=>{f.result.commands.find(x=>x.stage==='editing-auto-editor-plan').process.writerState='RUNNING';},
 foreignSource:f=>{f.result.commands.find(x=>x.stage==='editing-auto-editor-plan').argv[1]+='.old';},
 staleSource:f=>{f.data.autoEditor.sourceIdentity.sha256='0'.repeat(64);},
};
for(const [name,mutate] of Object.entries(corruptions))test('HF9 normal rejects '+name+' command evidence',async t=>{
 const f=await hf9Fixture(t);mutate(f);await f.rebind();
 await assert.rejects(f.verify(),{code:'INVALID_RENDER_FACTS'});
});

test('HF9 original Python stage output preserves commands and actual partial consumer accepts it',async t=>{
 const f=await hf9Fixture(t),stage=produceStage(f),result=await partialFailure(f,stage);
 assert.equal(result.failure.code,'PREVIEW_FAILED');assert.equal(result.stages.length,1);
 assert.deepEqual(result.stages[0].commands,f.result.commands);
});
for(const name of ['missing','running','foreignSource'])test('HF9 partial rejects '+name+' command evidence',async t=>{
 const f=await hf9Fixture(t);corruptions[name](f);await f.rebind();
 const stage=produceStage(f);await assert.rejects(partialFailure(f,stage),{code:'INVALID_RENDER_FACTS'});
});

test('HF9 original-work reader uses pinned original renderer commands without rendering again',async t=>{
 const f=await hf9RecoveryFixture(t),before=await readFile(join(f.input.outputRoot,'render-result.json'));
 const recovered=await f.readOriginal();
 assert.deepEqual(recovered.source,f.input.source);assert.deepEqual(recovered.content,f.input.content);
 assert.equal(recovered.proofread.words[0].text,'bound words');assert.deepEqual(recovered.revisionPlan.wordIndices,[0]);
 assert.deepEqual(await readFile(join(f.input.outputRoot,'render-result.json')),before);
});
for(const name of ['missingPin','wrongPath','replacedFile','foreignSource','running'])test('HF9 original-work rejects '+name+' original evidence',async t=>{
 const f=await hf9RecoveryFixture(t),pin=f.bound.receipt.facts.rendererResult;
 if(name==='missingPin')delete f.bound.receipt.facts.rendererResult;
 if(name==='wrongPath')pin.path='other-result.json';
 if(['replacedFile','foreignSource','running'].includes(name)){
  const path=join(f.input.outputRoot,'render-result.json'),body=JSON.parse(await readFile(path,'utf8'));
  if(name==='running')body.commands.find(x=>x.stage==='editing-auto-editor-plan').process.writerState='RUNNING';
  else body.sourceSha256='0'.repeat(64);
  const bytes=Buffer.from(JSON.stringify(body));await writeFile(path,bytes);
  if(name!=='replacedFile')Object.assign(pin,{bytes:bytes.length,sha256:hash(bytes)});
 }
 const code=name==='replacedFile'?'SOURCE_CHANGED':['wrongPath','foreignSource'].includes(name)?'INVALID_RENDER_EVIDENCE':'INVALID_RENDER_FACTS';
 await assert.rejects(f.readOriginal(),{code});
});
