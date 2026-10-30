/** Exact K3 native-input admission. This tool verifies signatures; it never signs. */
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync,writeFileSync,renameSync,mkdtempSync,rmSync,existsSync,chmodSync} from 'node:fs';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readBound} from '../app/input/packages/dsh-media-runtime-darwin-arm64/lib/resolve.mjs';
import {inspectMachO} from '../app/input/packages/dsh-media-runtime-darwin-arm64/lib/macho.mjs';
import {parseStrict,need} from '../app/input/packages/dsh-media-runtime-darwin-arm64/lib/strict-json.mjs';
export const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url)));
export const SOURCE='app/input/packages/dsh-media-runtime-darwin-arm64/build/image-decode.c';
export const TOOLS=Object.freeze({
 'auto-editor':'app/input/packages/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor',
 imagemagick:'app/input/packages/dsh-imagemagick-runtime-darwin-arm64/bin/magick',
 decoder:'app/input/packages/dsh-media-runtime-darwin-arm64/bin/huizuo-image-decode',
});
export const PROVENANCE='provenance/signed-native-inputs.json';
const SHA=/^[a-f0-9]{64}$/;
const signer={teamId:'2U769JZG33',name:'Developer ID Application: yongjun chen (2U769JZG33)',thumbprintSha1:'4B73C106B6E98E47E8EA2DA383BE8D0F7ADC9D18'};
export const digest=body=>createHash('sha256').update(body).digest('hex');
const identity=path=>{const s=lstatSync(path,{bigint:true});return ['dev','ino','size','mode','mtimeNs','ctimeNs','nlink'].map(k=>s[k].toString()).join(':');};
const samePin=(a,b)=>a?.bytes===b?.bytes&&a?.sha256===b?.sha256&&a?.mode===b?.mode;
const fixedKeys=(value,names)=>need(value&&Object.keys(value).sort().join('\0')===[...names].sort().join('\0'),'SIGNED_NATIVE_FIELDS');
function binding(ref,limit,held){
 need(ref&&isAbsolute(ref.path)&&resolve(ref.path)===ref.path&&realpathSync(ref.path)===ref.path,'SIGNED_NATIVE_ALIAS');
 need(Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=limit&&SHA.test(ref.sha256)&&/^(0444|0644|0755)$/.test(ref.mode),'SIGNED_NATIVE_PIN');
 const before=identity(ref.path),body=readBound(ref.path,limit,ref.mode==='0755');
 need((lstatSync(ref.path).mode&0o7777)===parseInt(ref.mode,8)&&body.length===ref.bytes&&digest(body)===ref.sha256&&identity(ref.path)===before,'SIGNED_NATIVE_CHANGED');
 held.push({path:ref.path,identity:before});return body;
}
function stable(held){for(const r of held)need(realpathSync(r.path)===r.path&&identity(r.path)===r.identity,'SIGNED_NATIVE_CHANGED');}
function json(ref,limit,held){return parseStrict(binding(ref,limit,held),limit);}
function receiptIdentity(value){
 need(value.schemaVersion===1&&/^R69-K3-B89-NATIVE-INPUTS-[A-Z0-9-]+$/.test(value.requestId)&&/^[a-f0-9]{40}$/.test(value.sourceCommit),'SIGNED_NATIVE_ORIGIN');
 fixedKeys(value.signer,Object.keys(signer));
 need(Object.entries(signer).every(([k,v])=>value.signer[k]===v)&&value.minimumMacOS==='13.0','SIGNED_NATIVE_SIGNER');
 fixedKeys(value.files,Object.keys(TOOLS));
}
function signature(path){
 const run=args=>{const r=childProcess.spawnSync('/usr/bin/codesign',args,{encoding:'utf8',maxBuffer:1024*1024});
  need(!r.error&&r.status===0&&r.signal===null,'SIGNED_NATIVE_SIGNATURE');return r.stdout+r.stderr;};
 run(['--verify','--all-architectures','--strict',path]);
 for(const args of [['--display','--verbose=4',path],['--display','--verbose=4','--arch','arm64',path]]){
  const text=run(args),lines=text.split(/\r?\n/),fields=key=>lines.filter(l=>l.startsWith(key+'=')).map(l=>l.slice(key.length+1));
  need(fields('TeamIdentifier').join('\0')===signer.teamId&&fields('Authority')[0]===signer.name&&fields('Timestamp').length===1&&fields('Timestamp')[0].length>0,'SIGNED_NATIVE_DEVELOPER_ID');
  const directories=lines.filter(l=>l.startsWith('CodeDirectory '));
  need(directories.length===1,'SIGNED_NATIVE_CODE_DIRECTORY');
  const flags=directories[0].match(/(?:^|\s)flags=(0x[0-9a-fA-F]+)(?=\(|\s|$)/);
  need(flags&&(Number(flags[1])&0x10002)===0x10000,'SIGNED_NATIVE_HARDENED_RUNTIME');
 }
}
function native(ref,held){
 need(ref.mode==='0755','SIGNED_NATIVE_MODE');
 const body=binding(ref,64*1024*1024,held),m=inspectMachO(body);
 need(m.arch==='arm64'&&m.platform==='darwin'&&m.filetype===2&&m.minimumMacOS==='13.0.0'&&m.rpaths.length===0
  &&m.loads.every(p=>p.startsWith('/usr/lib/')||p.startsWith('/System/Library/Frameworks/')),'SIGNED_NATIVE_TARGET13');
 signature(ref.path);stable(held);return body;
}
/** A ROOT-pinned actual K3 receipt, its completed process and exact source inputs. */
export function admitSignedInputs(path,expectedSha,root=ROOT,head,sourceStage='before'){
 need(['before','rebound'].includes(sourceStage),'SIGNED_NATIVE_SOURCE_STAGE');
 need(SHA.test(expectedSha),'SIGNED_NATIVE_ADMISSION_SHA');
 const held=[],raw=readBound(path,1024*1024);
 need(digest(raw)===expectedSha&&(lstatSync(path).mode&0o7777)===0o444,'SIGNED_NATIVE_ADMISSION_SHA');
 const admission=parseStrict(raw,1024*1024);
 binding({path,bytes:raw.length,sha256:expectedSha,mode:'0444'},1024*1024,held);
 need(admission.schemaVersion===1&&admission.sourceRoot===root&&admission.sourceCommit===head,'SIGNED_NATIVE_SOURCE');
 for(const key of ['receipt','process','method','inputs'])need(admission[key]?.mode==='0444','SIGNED_NATIVE_RECEIPT_REQUIRED');
 const proof=json(admission.receipt,1024*1024,held),process=json(admission.process,1024*1024,held),inputs=json(admission.inputs,1024*1024,held);
 binding(admission.method,256*1024,held);receiptIdentity(proof);
 need(proof.status==='K3_SIGNED_NATIVE_INPUTS_VERIFIED'&&proof.requestId===admission.requestId&&proof.sourceCommit===head
  &&proof.sourceRoot===root&&proof.method?.path===admission.method.path&&proof.inputs?.path===admission.inputs.path
  &&samePin(proof.method,admission.method)&&samePin(proof.inputs,admission.inputs),'SIGNED_NATIVE_RECEIPT_REQUIRED');
 need(process.exitCode===0&&Number.isSafeInteger(process.pid)&&process.pid>0&&process.requestId===proof.requestId
  &&process.result?.path===admission.receipt.path&&samePin(process.result,admission.receipt)
  &&Number.isFinite(Date.parse(process.startedAt))&&Date.parse(process.endedAt)>=Date.parse(process.startedAt),'SIGNED_NATIVE_PROCESS');
 need(inputs.requestId===proof.requestId&&inputs.sourceCommit===head&&inputs.sourceRoot===root&&inputs.output===proof.output,'SIGNED_NATIVE_INPUT_ORIGIN');
 need(isAbsolute(proof.output)&&resolve(proof.output)===proof.output&&realpathSync(proof.output)===proof.output
  &&proof.output!==root&&!proof.output.startsWith(root+'/'),'SIGNED_NATIVE_OUTPUT');
 fixedKeys(inputs.files,Object.keys(TOOLS));
 need(proof.decoderSource?.path===SOURCE&&samePin(proof.decoderSource,inputs.decoderSource),'SIGNED_NATIVE_DECODER_SOURCE');
 binding({...proof.decoderSource,path:join(root,SOURCE)},1024*1024,held);
 const files={};
 for(const [name,relative]of Object.entries(TOOLS)){
  const row=proof.files[name],input=inputs.files?.[name];
  need(row?.before?.path===relative&&input?.path===relative&&samePin(row.before,input)&&row.before.sha256!==row.after?.sha256,'SIGNED_NATIVE_ORIGIN');
  binding({...row[sourceStage==='before'?'before':'after'],path:join(root,relative)},64*1024*1024,held);
  need(row.after.path===join(proof.output,name)&&row.after.mode==='0755','SIGNED_NATIVE_OUTPUT');
  native(row.after,held);files[name]={before:row.before,after:row.after};
 }
 stable(held);
 return {schemaVersion:1,requestId:proof.requestId,sourceCommit:head,sourceRoot:root,signer,minimumMacOS:'13.0',
  decoderSource:proof.decoderSource,files,held,k3:Object.fromEntries(['receipt','process','method','inputs'].map(k=>[k,{bytes:admission[k].bytes,sha256:admission[k].sha256}]))};
}
/** Portable source pins are created only after the above author-time admission. */
export function readPortableInputs(root=ROOT,required=true){
 const held=[],lockPath=join(root,'artifacts.lock.json'),lockBytes=readBound(lockPath,8*1024*1024),lock=parseStrict(lockBytes);
 const ref=lock.signedNativeInputs;
 if(!ref){need(!required,'SIGNED_NATIVE_INPUT_REQUIRED');return null;}
 binding({path:lockPath,bytes:lockBytes.length,sha256:digest(lockBytes),mode:'0644'},8*1024*1024,held);
 need(ref.path===PROVENANCE&&ref.mode==='0644','SIGNED_NATIVE_PROVENANCE');
 const proof=json({...ref,path:join(root,PROVENANCE)},1024*1024,held);receiptIdentity(proof);
 need(proof.status==='SIGNED_NATIVE_INPUTS_REBOUND_NOT_RELEASE','SIGNED_NATIVE_PROVENANCE');
 fixedKeys(proof.k3,['receipt','process','method','inputs']);
 for(const value of Object.values(proof.k3))need(Number.isSafeInteger(value.bytes)&&value.bytes>0&&SHA.test(value.sha256),'SIGNED_NATIVE_RECEIPT_REQUIRED');
 need(proof.decoderSource.path===SOURCE,'SIGNED_NATIVE_DECODER_SOURCE');
 binding({...proof.decoderSource,path:join(root,SOURCE)},1024*1024,held);
 for(const [name,relative]of Object.entries(TOOLS)){
  const row=proof.files[name],expected=name==='decoder'?'build-inputs/signed-native/huizuo-image-decode-'+row?.sha256:relative;
  need(row?.path===expected&&row.mode==='0755','SIGNED_NATIVE_PROVENANCE');
  native({...row,path:join(root,row.path)},held);
 }
 stable(held);return {proof,held};
}
export function adoptSignedDecoder(root=ROOT){
 const {proof,held}=readPortableInputs(root),input=proof.files.decoder;
 const body=binding({...input,path:join(root,input.path)},4*1024*1024,held),target=join(root,TOOLS.decoder),pkg=dirname(dirname(target)),bindingPath=join(pkg,'image-decoder-binding.mjs');
 const value={schemaVersion:1,path:'bin/huizuo-image-decode',bytes:input.bytes,sha256:input.sha256,source:'build/image-decode.c',sourceSha256:proof.decoderSource.sha256,minimumMacOS:'13.0',decoder:'Apple ImageIO full primary image',
  signing:{requestId:proof.requestId,sourceCommit:proof.sourceCommit,receiptSha256:proof.k3.receipt.sha256}};
 const text=Buffer.from('// Generated by tools/build-image-decoder.mjs.\nexport const imageDecoderBinding = Object.freeze('+JSON.stringify(value,null,2)+');\n');
 const inputHolds=held.slice();
 let unchanged=true;
 for(const [p,bytes,mode]of [[target,body,'0755'],[bindingPath,text,'0644']]){
  if(!existsSync(p)){unchanged=false;continue;}
  const old=readBound(p,4*1024*1024),before={path:p,bytes:old.length,sha256:digest(old),mode};
  binding(before,4*1024*1024,held);unchanged&&=old.equals(bytes);
 }
 stable(held);
 if(!unchanged){
  // All inputs and existing destinations are checked before creating output.
  need(realpathSync(dirname(target))===dirname(target)&&realpathSync(pkg)===pkg,'SIGNED_NATIVE_ALIAS');
  const dir=mkdtempSync(join(dirname(target),'.signed-image-decode-'));
  try{
   writeFileSync(join(dir,'binary'),body,{flag:'wx',mode:0o755});writeFileSync(join(dir,'binding'),text,{flag:'wx',mode:0o644});
   chmodSync(join(dir,'binary'),0o755);chmodSync(join(dir,'binding'),0o644);
   stable(held);renameSync(join(dir,'binary'),target);renameSync(join(dir,'binding'),bindingPath);
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
 // The adopted input is never the build output and is never overwritten.
 stable(inputHolds);
 need(digest(readBound(join(root,input.path),4*1024*1024,true))===input.sha256
  &&digest(readBound(target,4*1024*1024,true))===input.sha256&&readBound(bindingPath,4*1024*1024).equals(text),'SIGNED_NATIVE_CHANGED');
 return {...value,writes:unchanged?0:2};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 need(process.argv.length===5&&['--admit','--admit-rebound'].includes(process.argv[2]),'SIGNED_NATIVE_ARGUMENTS');
 const git=childProcess.spawnSync('/usr/bin/git',['--no-optional-locks','rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'});
 need(git.status===0,'SIGNED_NATIVE_SOURCE');
 console.log(JSON.stringify(admitSignedInputs(process.argv[3],process.argv[4],ROOT,git.stdout.trim(),process.argv[2]==='--admit'?'before':'rebound')));
}
