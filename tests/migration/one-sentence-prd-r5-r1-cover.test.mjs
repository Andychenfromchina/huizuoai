import test from 'node:test';
import assert from 'node:assert/strict';
import {coverFixture} from './one-sentence-prd-r5-r1-cover-fixture.mjs';
const request={coverOnly:true,title:'新标题',coverFrameSeconds:0};
function consumed(f,result,fontId,orientation){
 assert.equal(f.repairs.length,1,JSON.stringify(result));assert.equal(f.reservations.length,1,JSON.stringify(result));
 const actual=f.reservations[0];assert.deepEqual(actual.task,f.task);assert.equal(actual.baseVersion,f.version);
 assert.deepEqual(actual.snapshot.targets,[f.target(orientation)]);assert.deepEqual(actual.snapshot.fonts.map(x=>x.fontId),[fontId]);
 assert.equal(actual.snapshot.styles.covers.douyin[orientation].title.fontId,fontId);
 assert.equal(actual.snapshot.editing,null);assert.equal(actual.snapshot.styles.editing,undefined);assert.equal(actual.snapshot.asr,undefined);
 assert.deepEqual(actual.snapshot.source,f.source);assert.equal(actual.snapshot.content.title,'新标题');
 assert.equal(actual.identities.workActionRequest.workId,f.workId);assert.equal(actual.identities.workActionRequest.version,f.version);
 assert.deepEqual(f.bound,f.before);assert.equal(f.world.lastRender,undefined);
 assert.ok(f.observed.some(x=>x.requirements?.fontIds?.includes(fontId)&&x.requirements.asr===false&&x.requirements.autoEditor===false),JSON.stringify(f.observed));
 assert.ok(f.observed.every(x=>!x.requirements?.fontIds?.includes('current-B')));
}
test('R5-02 existing vertical A continues when unrelated current B is missing',async t=>{
 const f=await coverFixture(t);consumed(f,await f.host.produce(request),'original-A','vertical');
});
test('R5-02 omitted covers preserves original horizontal target and H font',async t=>{
 const f=await coverFixture(t,{orientation:'horizontal',available:['original-H']});
 consumed(f,await f.host.produce(request),'original-H','horizontal');
});
test('R5-02 genuinely missing original A blocks before repair despite current B',async t=>{
 const f=await coverFixture(t,{available:['current-B']}),result=await f.host.produce(request);
 assert.equal(f.repairs.length,0,JSON.stringify(result));assert.equal(f.reservations.length,0);
 assert.ok(f.observed.some(x=>x.requirements?.fontIds?.includes('original-A')));assert.deepEqual(f.bound,f.before);
});
test('R5-02 explicit horizontal covers select original H, not current defaults',async t=>{
 const f=await coverFixture(t,{available:['original-H']});
 consumed(f,await f.host.produce({...request,covers:[{platform:'douyin',orientation:'horizontal'}]}),'original-H','horizontal');
});
test('R5-02 owned task draft override consumes C without requiring replaced A/B',async t=>{
 const f=await coverFixture(t,{available:['draft-C']}),ref=await f.draft();
 consumed(f,await f.host.produce({...request,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:[ref]}),'draft-C','vertical');
 assert.deepEqual(f.reservations[0].snapshot.draftRefs,[ref]);
});
test('R5-02 draft without explicit covers retains the original input guard',async t=>{
 const f=await coverFixture(t,{available:['draft-C']}),ref=await f.draft();
 const result=await f.host.produce({...request,coverDraftRefs:[ref]});
 assert.equal(result.error?.code,'INVALID_REQUEST');assert.equal(result.error?.field,'coverDraftRefs');
 assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
});
for(const [name,options,code] of [['stale version',{},'DRAFT_CONFLICT'],['defaults scope',{scope:'defaults'},'INVALID_REQUEST'],
 ['other target',{side:'horizontal'},'INVALID_REQUEST']])
test('R5-02 original draft guard: '+name,async t=>{
 const f=await coverFixture(t),ref=await f.draft(options);if(name==='stale version')ref.version++;
 const result=await f.host.produce({...request,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:[ref]});
 assert.equal(result.error?.code,code,JSON.stringify(result));assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
 assert.deepEqual(f.bound,f.before);
});
