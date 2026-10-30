import test from 'node:test';
import assert from 'node:assert/strict';
import {lstatSync,readFileSync,existsSync,mkdtempSync,mkdirSync,writeFileSync,chmodSync,rmSync,realpathSync,symlinkSync,linkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import childProcess,{spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {TOOLS,SOURCE,PROVENANCE,digest,admitSignedInputs,adoptSignedDecoder,readPortableInputs} from '../../tools/rebind-signed-inputs.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const decoder=join(root,'app/input/packages/dsh-media-runtime-darwin-arm64/bin/huizuo-image-decode');
test('normal explicit decoder selection enforces its signed-input contract before compiling or writing',()=>{
 const before=readFileSync(decoder),identity=lstatSync(decoder,{bigint:true});
 const result=spawnSync(process.execPath,['tools/build-image-decoder.mjs','--signed-input'],{cwd:root,encoding:'utf8'});
 if(existsSync(join(root,PROVENANCE))){assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).writes,0);}
 else{assert.notEqual(result.status,0,'an absent signed input must never fall through to the compiler');assert.match(result.stderr,/SIGNED_NATIVE_INPUT_REQUIRED/);}
 assert.deepEqual(readFileSync(decoder),before);
 const after=lstatSync(decoder,{bigint:true});
 for(const key of ['dev','ino','size','mode','mtimeNs','ctimeNs'])assert.equal(after[key],identity[key],key);
});

// Small ordinary-file fixtures exercise the input contract, not K3 signing.
// Only the external signature verifier is stubbed in the positive unit cases.
function fixture(t){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'signed-native-contract-')));t.after(()=>rmSync(base,{recursive:true,force:true}));
 const dir=join(base,'source');mkdirSync(dir);
 const requestId='R69-K3-B89-NATIVE-INPUTS-FIXTURE',head='a'.repeat(40),signer={teamId:'2U769JZG33',name:'Developer ID Application: yongjun chen (2U769JZG33)',thumbprintSha1:'4B73C106B6E98E47E8EA2DA383BE8D0F7ADC9D18'};
 const put=(path,body,mode='0644')=>{body=Buffer.isBuffer(body)?body:Buffer.from(typeof body==='object'?JSON.stringify(body,null,2)+'\n':body);mkdirSync(dirname(path),{recursive:true});if(existsSync(path))chmodSync(path,0o600);writeFileSync(path,body);chmodSync(path,parseInt(mode,8));return {path,bytes:body.length,sha256:digest(body),mode};};
 const macho=variant=>{const b=Buffer.alloc(64);for(const [at,value]of [[0,0xfeedfacf],[4,0x100000c],[12,2],[16,1],[20,24],[32,0x32],[36,24],[40,1],[44,0xd0000]])b.writeUInt32LE(value,at);b[63]=variant;return b;};
 const source=put(join(dir,SOURCE),'/* fixture source only */\n');source.path=SOURCE;
 const output=join(base,'k3-output'),files={};
 for(const [name,path]of Object.entries(TOOLS)){const before=put(join(dir,path),macho(1),'0755');before.path=path;files[name]={before,after:put(join(output,name),macho(2),'0755')};}
 const method=put(join(dir,'method.py'),'# fixture only; never executed\n','0444');
 const inputs=put(join(dir,'INPUTS.json'),{requestId,sourceCommit:head,sourceRoot:dir,output,decoderSource:source,files:Object.fromEntries(Object.entries(files).map(([n,r])=>[n,r.before]))},'0444');
 const proof={schemaVersion:1,status:'K3_SIGNED_NATIVE_INPUTS_VERIFIED',requestId,sourceCommit:head,sourceRoot:dir,output,minimumMacOS:'13.0',signer,files,decoderSource:source,method,inputs};
 let receipt=put(join(dir,'SIGNED-NATIVE-INPUTS.json'),proof,'0444');
 const admission={schemaVersion:1,requestId,sourceRoot:dir,sourceCommit:head,method,inputs,receipt};
 const refresh=()=>{
  receipt=put(receipt.path,proof,'0444');admission.receipt=receipt;
  admission.process=put(join(dir,'PROCESS.json'),{requestId,pid:123,exitCode:0,startedAt:'2026-01-01T00:00:00Z',endedAt:'2026-01-01T00:00:01Z',result:receipt},'0444');
  return put(join(dir,'ADMISSION.json'),admission,'0444');
 };
 let entry=refresh();
 const verify=stage=>admitSignedInputs(entry.path,entry.sha256,dir,head,stage);
 const portable=()=>{
  const result=verify(),p={schemaVersion:1,status:'SIGNED_NATIVE_INPUTS_REBOUND_NOT_RELEASE',requestId,sourceCommit:head,minimumMacOS:'13.0',signer,k3:result.k3,decoderSource:source,files:{}};
  for(const [name,row]of Object.entries(files)){
   const relative=name==='decoder'?'build-inputs/signed-native/huizuo-image-decode-'+row.after.sha256:TOOLS[name];
   p.files[name]=put(join(dir,relative),readFileSync(row.after.path),'0755');p.files[name].path=relative;
  }
  const ref=put(join(dir,PROVENANCE),p);ref.path=PROVENANCE;put(join(dir,'artifacts.lock.json'),{signedNativeInputs:ref});
  return p;
 };
 return {dir,proof,admission,files,source,head,put,macho,refresh:()=>{entry=refresh();},verify,portable};
}
function trustedVerifier(t,alter=()=>{}){
 return t.mock.method(childProcess,'spawnSync',(command,args)=>{
  assert.equal(command,'/usr/bin/codesign','adoption must not invoke a compiler');alter(command,args);
  return {status:0,signal:null,stdout:'',stderr:args[0]==='--verify'?'':
   'Authority=Developer ID Application: yongjun chen (2U769JZG33)\nTeamIdentifier=2U769JZG33\nTimestamp=Jan 1, 2026\nCodeDirectory v=20500 size=123 flags=0x10000(runtime)\n'};
 });
}
test('fixture contract: actual receipt, source and signature boundary bind all three inputs',t=>{
 const f=fixture(t),verifier=trustedVerifier(t),r=f.verify();assert.equal(Object.keys(r.files).length,3);assert.equal(verifier.mock.callCount(),9);
 assert.equal(r.sourceCommit,f.head);assert.equal(r.files.decoder.before.sha256,f.files.decoder.before.sha256);
});
test('rebound admission requires all three exact adopted inputs and retains original receipt guards',t=>{
 const f=fixture(t);trustedVerifier(t);
 assert.throws(()=>f.verify('rebound'),'pre-adoption files cannot enter continuation');
 for(const [name,row]of Object.entries(f.files))f.put(join(f.dir,TOOLS[name]),readFileSync(row.after.path),'0755');
 assert.throws(f.verify,'normal first admission must still require original before inputs');
 const before=Object.fromEntries(Object.values(TOOLS).map(p=>[p,lstatSync(join(f.dir,p),{bigint:true})]));
 assert.equal(f.verify('rebound').sourceCommit,f.head);
 for(const [p,s]of Object.entries(before))assert.equal(lstatSync(join(f.dir,p),{bigint:true}).ctimeNs,s.ctimeNs);
 assert.throws(()=>f.verify('skip'),'unknown source stages must fail closed');
 f.put(join(f.dir,TOOLS.decoder),f.macho(3),'0755');assert.throws(()=>f.verify('rebound'));
 f.put(join(f.dir,TOOLS.decoder),readFileSync(f.files.decoder.after.path),'0755');
 f.admission.sourceCommit='b'.repeat(40);f.refresh();assert.throws(()=>f.verify('rebound'));
});
test('fixture contract: explicit decoder adoption copies signed bytes without a compile and then makes zero writes',t=>{
 const f=fixture(t);trustedVerifier(t);const p=f.portable(),input=join(f.dir,p.files.decoder.path),before=lstatSync(input,{bigint:true});
 const first=adoptSignedDecoder(f.dir);assert.equal(first.writes,2);assert.equal(first.sha256,p.files.decoder.sha256);
 assert.equal(digest(readFileSync(join(f.dir,TOOLS.decoder))),p.files.decoder.sha256);
 const targetBefore=lstatSync(join(f.dir,TOOLS.decoder),{bigint:true});assert.equal(adoptSignedDecoder(f.dir).writes,0);
 assert.equal(lstatSync(join(f.dir,TOOLS.decoder),{bigint:true}).ino,targetBefore.ino);
 assert.equal(lstatSync(input,{bigint:true}).ino,before.ino);assert.equal(lstatSync(input,{bigint:true}).ctimeNs,before.ctimeNs);
});
const invalid=[
 ['wrong source commit',f=>{f.admission.sourceCommit='b'.repeat(40);f.refresh();}],
 ['old origin',f=>{f.proof.requestId='R68-K3-B88-SIGN-NOTARY-20261029-R1';f.refresh();}],
 ['missing receipt',f=>{f.admission.receipt={};const pin=f.put(join(f.dir,'ADMISSION.json'),f.admission,'0444');return ()=>admitSignedInputs(pin.path,pin.sha256,f.dir,f.head);}],
 ['wrong source C hash',f=>{f.put(join(f.dir,SOURCE),'changed');}],
 ['wrong whole signed SHA',f=>{f.put(f.files.decoder.after.path,f.macho(3),'0755');}],
 ['wrong mode',f=>chmodSync(f.files.decoder.after.path,0o775)],
 ['hardlink',f=>linkSync(f.files.decoder.after.path,join(f.dir,'alias'))],
 ['symlink',f=>{const p=f.files.decoder.after.path;rmSync(p);symlinkSync(f.files.imagemagick.after.path,p);}],
 ['macOS 15 input',f=>{const bytes=f.macho(2);bytes.writeUInt32LE(0xf0000,44);f.proof.files.decoder.after=f.put(f.files.decoder.after.path,bytes,'0755');f.refresh();}],
 ['missing K3 process result',f=>{f.admission.process=f.put(join(f.dir,'BAD-PROCESS.json'),{exitCode:0},'0444');const pin=f.put(join(f.dir,'ADMISSION.json'),f.admission,'0444');return ()=>admitSignedInputs(pin.path,pin.sha256,f.dir,f.head);}],
];
for(const [name,mutate]of invalid)test('fixture contract rejects before writes: '+name,t=>{
 const f=fixture(t);trustedVerifier(t);const before=readFileSync(join(f.dir,TOOLS.decoder)),id=lstatSync(join(f.dir,TOOLS.decoder),{bigint:true});
 const call=mutate(f)||f.verify;assert.throws(call);
 assert.deepEqual(readFileSync(join(f.dir,TOOLS.decoder)),before);assert.equal(lstatSync(join(f.dir,TOOLS.decoder),{bigint:true}).ino,id.ino);
 assert.equal(existsSync(join(f.dir,PROVENANCE)),false);
});
test('fixture contract rejects an input changed during external verification',t=>{
 const f=fixture(t);let changed=false;trustedVerifier(t,()=>{if(!changed){changed=true;f.put(join(f.dir,SOURCE),'changed during verification');}});
 assert.throws(f.verify,/SIGNED_NATIVE_CHANGED/);assert.equal(existsSync(join(f.dir,PROVENANCE)),false);
});
test('a fabricated fixture receipt cannot substitute for an actual Developer ID signature',t=>{
 const f=fixture(t);assert.throws(f.verify,/SIGNED_NATIVE_SIGNATURE/);
});
test('portable input requires exact locked receipt provenance even before any binary writes',t=>{
 const f=fixture(t);trustedVerifier(t);f.portable();const p=join(f.dir,PROVENANCE),v=JSON.parse(readFileSync(p));delete v.k3.receipt;
 const ref=f.put(p,v);ref.path=PROVENANCE;f.put(join(f.dir,'artifacts.lock.json'),{signedNativeInputs:ref});
 assert.throws(()=>adoptSignedDecoder(f.dir));
 f.put(join(f.dir,'artifacts.lock.json'),{});assert.equal(readPortableInputs(f.dir,false),null);assert.throws(()=>readPortableInputs(f.dir),/SIGNED_NATIVE_INPUT_REQUIRED/);
});
test('normal Python rebinder ordinary-file contracts preserve history and reject before writes',()=>{
 const result=spawnSync(process.env.HUIZUO_TEST_PYTHON||'python3',['-B','tests/migration/test_signed_tool_rebind.py'],{cwd:root,encoding:'utf8',env:rebinderEnvironment()});
 assert.equal(result.status,0,result.stdout+result.stderr);
});
function rebinderEnvironment(){
 const env={...process.env};
 for(const name of Object.keys(env)){
  if(['PYTHONPATH','PYTHONHOME','NODE_OPTIONS','NODE_PATH'].includes(name)
   ||name.startsWith('DSH_CLIENT')||name.startsWith('DSH_BUILD_CLIENT_PROFILE')||name.startsWith('HUIZUO_TEST_'))delete env[name];
 }
 return env;
}
test('normal rebinder CLI rejects a missing actual K3 admission before creating a write receipt',t=>{
 const folder=realpathSync(mkdtempSync(join(tmpdir(),'missing-native-admission-')));t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const before=Object.fromEntries(Object.values(TOOLS).map(path=>[path,digest(readFileSync(join(root,path)))]));
 const result=spawnSync(process.env.HUIZUO_TEST_PYTHON||'python3',['-B','tools/rebind-signed-tools.py','--admission',join(folder,'missing.json'),'--sha256','a'.repeat(64),'--receipt-dir',join(folder,'receipt')],{cwd:root,encoding:'utf8',env:rebinderEnvironment()});
 assert.notEqual(result.status,0);assert.match(result.stderr,/ENOENT/);assert.equal(existsSync(join(folder,'receipt')),false);
 for(const [path,sha]of Object.entries(before))assert.equal(digest(readFileSync(join(root,path))),sha);
});
test('normal rebinder CLI rejects nonempty PYTHONPATH before admission or any receipt write',t=>{
 const folder=realpathSync(mkdtempSync(join(tmpdir(),'rebind-environment-negative-')));t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const paths=[...Object.values(TOOLS),'tools/rebind-signed-tools.py',
  'core/packages/settings/video-settings/src/audio-tail-clock.ts',
  'app/input/packages/dsh-local-media-drawing/auto_editor_planner.py',
  'app/input/packages/dsh-local-media-drawing/edited_cover.py'];
 const before=Object.fromEntries(paths.map(path=>[path,digest(readFileSync(join(root,path)))]));
 const result=spawnSync(process.env.HUIZUO_TEST_PYTHON||'python3',['-B','tools/rebind-signed-tools.py','--admission',join(folder,'missing.json'),'--sha256','a'.repeat(64),'--receipt-dir',join(folder,'receipt')],
  {cwd:root,encoding:'utf8',env:{...rebinderEnvironment(),PYTHONPATH:'.'}});
 assert.notEqual(result.status,0);assert.match(result.stderr,/unexpected execution environment/);assert.doesNotMatch(result.stderr,/ENOENT/);
 assert.equal(existsSync(join(folder,'receipt')),false);
 for(const [path,sha]of Object.entries(before))assert.equal(digest(readFileSync(join(root,path))),sha);
});
