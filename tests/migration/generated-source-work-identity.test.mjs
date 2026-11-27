/**
 * A render of a generated video must be reserved under that generation's own task.
 * Runs the actual reserveExecution from work-service.js against an in-memory owner store.
 * Run: node --test tests/migration/generated-source-work-identity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const begin=source.indexOf('  async function reserveExecution('),end=source.indexOf('  async function readFactFile(',begin);
assert.ok(begin>=0&&end>begin);
const factory=new Function('capture','shape','text','HASH','fail','json','digest','sameTask','isAbsolute','selectedRenderInputs','asrReview','authorize','reservation','object','stamp','now','randomUUID','grant',
 source.slice(begin,end)+'\nreturn reserveExecution;');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(code,status)=>{throw Object.assign(new Error(code),{code,status});};
const SESSION='session-a',NEW_VIDEO='f'.repeat(64),OLD_VIDEO='3'.repeat(64),LOCAL='c'.repeat(64);
const oldTask={sessionId:SESSION,taskId:'generation-old'},newTask={sessionId:SESSION,taskId:'generation-new'};

function fixture() {
 let ids=0;
 const generated=(workId,displayId,task,sha256)=>({workId,displayId,title:displayId,task,cwd:'/cwd',grants:{},versions:[{version:1,kind:'generate',status:'COMPLETED',
  operationId:'generate-'+workId,requestDigest:digest(workId),artifacts:[{kind:'video',role:'generated',sha256}],publishing:[],diagnostics:[]}]});
 const state={works:{old:generated('old','202611220002',oldTask,OLD_VIDEO),fresh:generated('fresh','202611220003',newTask,NEW_VIDEO)},operations:{},preparations:{},days:{}};
 const auth={bindings:{readTaskDisplayInputs:async()=>null},captured:{},ownerKey:'owner',check(){},session:()=>({cwd:'/cwd'}),
  store:{async read(){return structuredClone(state);},async update(owner,check,change){check();return change(state);}}};
 const reserve=factory(()=>auth,()=>{},value=>typeof value==='string'&&!!value,/^[a-f0-9]{64}$/,fail,structuredClone,digest,
  (a,b)=>a.sessionId===b.sessionId&&a.taskId===b.taskId,path=>path.startsWith('/'),()=>{},()=>{},()=>{},
  (work,version)=>({workId:work.workId,displayId:work.displayId,version:version.version}),value=>!!value&&typeof value==='object'&&!Array.isArray(value),
  ()=>({localDate:'20261122'}),()=>0,()=>'id-'+(++ids),()=>{});
 const make=(task,snapshot,operationId)=>{const intent={task,...snapshot};
  return reserve({task,operationId,kind:'make',title:'edit',requestDigest:digest(intent),snapshot:intent});};
 return {state,make};
}
const before=state=>JSON.stringify(state);

test('a new generated video is refused under the previous work of the same conversation',async()=>{
 const f=fixture(),committed=before(f.state);
 await assert.rejects(f.make(oldTask,{source:{path:'media/new.mp4',sha256:NEW_VIDEO}},'produce-1'),{code:'SOURCE_WORK_MISMATCH',status:409});
 assert.equal(before(f.state),committed);
 assert.equal(f.state.works.old.versions.length,1);
});
test('the refusal also follows the original source behind a normalized working copy',async()=>{
 const f=fixture(),committed=before(f.state);
 await assert.rejects(f.make(oldTask,{source:{path:'media/normalized.mp4',sha256:'9'.repeat(64)},ingest:{originalSource:{sha256:NEW_VIDEO}}},'produce-2'),{code:'SOURCE_WORK_MISMATCH'});
 assert.equal(before(f.state),committed);
});
test('the same video is accepted as the next version of its own generation work',async()=>{
 const f=fixture();
 const reserved=await f.make(newTask,{source:{path:'media/new.mp4',sha256:NEW_VIDEO}},'produce-3');
 assert.deepEqual({workId:reserved.workId,displayId:reserved.displayId,version:reserved.version},{workId:'fresh',displayId:'202611220003',version:2});
 assert.equal(f.state.works.old.versions.length,1);
});
test('a work keeps editing its own generated video and unrelated local material',async()=>{
 const f=fixture();
 assert.equal((await f.make(oldTask,{source:{path:'media/old.mp4',sha256:OLD_VIDEO}},'produce-4')).version,2);
 const local=await f.make({sessionId:SESSION,taskId:'local-1'},{source:{path:'clip.mp4',sha256:LOCAL}},'produce-5');
 assert.equal(local.version,1);
 assert.notEqual(local.workId,'old');assert.notEqual(local.workId,'fresh');
});
test('a generated video of another conversation does not bind this one',async()=>{
 const f=fixture();
 f.state.works.fresh.task={sessionId:'session-b',taskId:'generation-new'};
 assert.equal((await f.make(oldTask,{source:{path:'media/new.mp4',sha256:NEW_VIDEO}},'produce-6')).version,2);
});
