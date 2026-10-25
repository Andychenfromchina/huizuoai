import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const root=new URL('../../',import.meta.url);
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'core/packages/util/atomic-write/lib/index.js','@deepseek-ai/dsh-tools':'core/packages/core/tools/lib/types/json-schema.js'};
 if(aliases[s])return {url:new URL(aliases[s],root).href,shortCircuit:true};return n(s,c);
},load(u,c,n){const r=n(u,c);if(u.includes('/video-settings/src/')&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const {VideoSettingsStore}=await import('../../core/packages/settings/video-settings/src/store.ts');
const {createDefaultStyles,styleSha256,validateStyle}=await import('../../core/packages/settings/video-settings/src/style.ts');
const owner='a'.repeat(64),task={sessionId:'original-session',taskId:'original-task'};
async function fixture(t,maxLines){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'legacy-subtitle-')));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new VideoSettingsStore(dir),state=await store.read(owner,()=>{}),styles=createDefaultStyles();styles.subtitle.maxLines=maxLines;
 const revision=styleSha256(styles),snapshot={id:'original-snapshot',ownerKey:owner,...task,version:1,styles,defaultsRevision:revision};snapshot.sha256=styleSha256(snapshot);
 const entry={version:1,snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,requestSha256:'b'.repeat(64),outputRoot:join(dir,'original-output'),status:'FROZEN'};
 state.styles=styles;state.defaultsRevision=revision;state.tasks[JSON.stringify([task.sessionId,task.taskId])]={task,overrides:{subtitle:styles.subtitle},createdDefaults:{revision,styles},versions:[entry]};
 const member=store.memberRoot(owner),snapshots=join(member,'snapshots');await mkdir(snapshots,{recursive:true,mode:0o700});
 const files=[join(member,'state.json'),join(snapshots,snapshot.id+'.json')],bytes=[JSON.stringify(state),JSON.stringify(snapshot)];
 for(let i=0;i<files.length;i++)await writeFile(files[i],bytes[i],{mode:0o600});
 return {store,files,bytes,entry,snapshot,state};
}
test('legacy member/default/task and immutable snapshots retain maxLines3 and8 without a write or new hash',async t=>{
 for(const maxLines of [3,8])await t.test(String(maxLines),async t=>{
  const f=await fixture(t,maxLines),before=await Promise.all(f.files.map(p=>stat(p,{bigint:true})));let checks=0;
  const state=await f.store.read(owner,()=>checks++),snapshot=await f.store.readSnapshot(owner,()=>checks++,f.entry,task);
  assert.equal(state.styles.subtitle.maxLines,maxLines);assert.equal(state.tasks[JSON.stringify([task.sessionId,task.taskId])].createdDefaults.styles.subtitle.maxLines,maxLines);
  assert.equal(snapshot.styles.subtitle.maxLines,maxLines);assert.equal(snapshot.sha256,f.snapshot.sha256);assert.equal(state.defaultsRevision,f.state.defaultsRevision);assert.ok(checks>=4);
  for(let i=0;i<f.files.length;i++){assert.equal(await readFile(f.files[i],'utf8'),f.bytes[i]);const after=await stat(f.files[i],{bigint:true});for(const k of ['ino','size','mtimeNs','ctimeNs'])assert.equal(after[k],before[i][k]);}
 });
});
test('legacy compatibility keeps invalid values, hash/owner mismatches and revoked reads refused',async t=>{
 for(const maxLines of [9,0,2.5,'3']){
  const f=await fixture(t,maxLines);await assert.rejects(f.store.read(owner,()=>{}));await assert.rejects(f.store.readSnapshot(owner,()=>{},f.entry,task));
  for(let i=0;i<f.files.length;i++)assert.equal(await readFile(f.files[i],'utf8'),f.bytes[i]);
 }
 const f=await fixture(t,3);
 await assert.rejects(f.store.readSnapshot(owner,()=>{throw Error('MEMBER_CHANGED')},f.entry,task),/MEMBER_CHANGED/);
 await assert.rejects(f.store.readSnapshot(owner,()=>{},{...f.entry,snapshotSha256:'f'.repeat(64)},task));
 await assert.rejects(f.store.readSnapshot(owner,()=>{},f.entry,{...task,taskId:'foreign'}));
});
test('new ordinary defaults remain unchanged at one line while renderer-valid explicit legacy values stay intact',()=>{
 const styles=createDefaultStyles();assert.equal(styles.subtitle.maxLines,1);
 for(const maxLines of [3,8]){const value={...styles.subtitle,maxLines},before=JSON.stringify(value);validateStyle({kind:'subtitle'},value);assert.equal(JSON.stringify(value),before);}
 for(const maxLines of [Infinity,NaN,null,9])assert.throws(()=>validateStyle({kind:'subtitle'},{...styles.subtitle,maxLines}));
});
