import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {resolveEditedCover} from '../../app/cover-editor.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW1cAAAAASUVORK5CYII=','base64');
async function fixture(t,change=()=>{}) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'huizuo-cover-upload-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const binding={ownerEpoch:'owner',sessionId:'session',taskId:'task',workId:'work',workVersion:2,draftId:'draft',draftVersion:1,
    sourceSha256:'a'.repeat(64),target:{platform:'douyin',orientation:'vertical'},canvas:{width:1,height:1}};
  const envelope={schemaVersion:1,binding:structuredClone(binding),imageSha256:sha(png),project:{info:{width:1,height:1,version:'4.14.3'},layers:[{id:1,type:'image',render_function:null}],data:[{id:1,data:'data:image/png;base64,'+png.toString('base64')}]}};
  change(envelope);const project=Buffer.from(JSON.stringify(envelope));
  const files=new Map();for(const [id,name,bytes] of [['image','cover.png',png],['project','cover.huizuo-cover.json',project]]){
    const path=join(root,name);await writeFile(path,bytes);files.set(id,{path,name,bytes:bytes.length,attachmentId:'sha256:'+sha(bytes),sessionId:'session',receiptId:id});
  }
  let active=true,checks=0;
  const capture=(session,id)=>{assert.equal(session,'session');const row=files.get(id);assert.ok(row);return {binding:row,check(){checks++;if(!active)throw Error('MEMBER_CHANGED');}};};
  return {binding,files,revoke:()=>{active=false},get checks(){return checks;},run:()=>resolveEditedCover('session',{imageReceiptId:'image',projectReceiptId:'project'},binding,capture)};
}
test('edited cover resolves only the original session upload pair and rechecks both grants',async t=>{
 const f=await fixture(t),result=await f.run();assert.equal(result.image.sha256,sha(png));assert.deepEqual(result.binding,f.binding);assert.ok(f.checks>=6);
 f.revoke();await assert.rejects(f.run(),/MEMBER_CHANGED/);
});
for(const field of ['ownerEpoch','workId','workVersion','draftId','draftVersion','sourceSha256','sessionId','taskId'])
 test('edited cover rejects changed '+field,async t=>{const f=await fixture(t,e=>e.binding[field]=typeof e.binding[field]==='number'?99:'different');await assert.rejects(f.run(),/COVER_BINDING/);});
test('edited cover rejects unmatched PNG, external project data, and canvas mismatch',async t=>{
 for(const change of [e=>e.imageSha256='b'.repeat(64),e=>e.project.data[0].data='https://invalid/image.png',e=>e.project.info.width=2]){
  const f=await fixture(t,change);await assert.rejects(f.run(),/COVER_/);
 }
});
test('edited cover rejects changed uploaded bytes before use',async t=>{
 const f=await fixture(t);await writeFile(f.files.get('image').path,Buffer.alloc(png.length));await assert.rejects(f.run(),/SOURCE_CHANGED/);
});
