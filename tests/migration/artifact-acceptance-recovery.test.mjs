import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source=readFileSync(new URL('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs',import.meta.url),'utf8');
function recovery(change=()=>{}) {
  const start=source.indexOf(' async function recoverArtifactConfirmation(');
  assert.notEqual(start,-1,'confirmed artifacts must be recoverable without another worker');
  const fn=source.slice(start,source.indexOf('\n async function confirmArtifacts(',start));
  const context={recordPath:'/records/original',controlPath:'/run/.writer-control',current:async()=>{}};
  const config={runtime:{bundledPython:{path:'/python'}},implementation:{files:[{role:'draw-python',path:'/draw.py'}]}};
  const request={pin:{path:'/records/original/artifacts-request.json',sha256:'request-sha'}};
  const proof={value:{status:'ARTIFACTS_CONFIRMED',binding:'original'}};
  const run={argv:['/python','-I','-B','/draw.py','writer-control','--request',request.pin.path,'--request-sha256','request-sha'],
    pid:123,exitCode:0,signal:null,stdout:JSON.stringify(proof.value),processControl:{processGroup:123,closed:true}};
  let accepted=false,writes=0,checks=0;const files={request,proof,run};change(files);
  const execute=vm.runInNewContext(fn+'\nrecoverArtifactConfirmation;',{
    config,join,UNKNOWN:'EDIT_WRITER_UNKNOWN',ARTIFACT_LIMIT:16777216,
    publicationContext:async()=>context,readdir:async()=>accepted?['artifacts-accepted.json']:[],
    artifactPin:async path=>path.endsWith('artifacts-request.json')?files.request:files.proof,
    read:async()=>({value:files.run}),knownClosure:value=>value?.closed===true,
    equal:(a,b)=>JSON.stringify(a)===JSON.stringify(b),parseProtocol:JSON.parse,
    need:(condition,code)=>{if(!condition)throw Error(code);},
    verifiedConfirmation:async(ctx,accept)=>{assert.equal(ctx,context);checks++;if(accept){writes++;accepted=true;}return {status:'verified'};}
  });
  return {execute:()=>execute('original',{}),get writes(){return writes;},get checks(){return checks;}};
}

test('confirmed original process resumes acceptance once, without launching another worker',async()=>{
  const r=recovery();await r.execute();await r.execute();assert.equal(r.writes,1);assert.equal(r.checks,2);
});
for(const [name,change] of [
  ['failed process',f=>{f.run.exitCode=1;}],
  ['unsettled process',f=>{f.run.processControl.closed=false;}],
  ['wrong child identity',f=>{f.run.processControl.processGroup=124;}],
  ['wrong original command',f=>{f.run.argv[8]='different-request';}],
  ['mismatched output proof',f=>{f.run.stdout='{"status":"other"}';}],
  ['cancelled process',f=>{f.run.signal='SIGTERM';}],
  ['recorded process error',f=>{f.run.error='TIMEOUT';}]
]) test('recovery rejects '+name+' before acceptance',async()=>{
  const r=recovery(change);await assert.rejects(r.execute(),/EDIT_WRITER_UNKNOWN/);assert.equal(r.writes,0);
});
