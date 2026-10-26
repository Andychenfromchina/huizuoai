import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,realpathSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {refreshProfileDigests} from '../../tools/assemble-resources.mjs';

const yaml=createRequire(new URL('../../core/apps/desktop/package.json',import.meta.url))('js-yaml');
const profile=yaml.load(readFileSync(new URL('../../profile-templates/profile-cordis.patch.yml',import.meta.url),'utf8'));
const manifest=JSON.parse(readFileSync(new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/runtime-manifest.json',import.meta.url),'utf8'));
const entries=profile.flatMap(op=>op.insert??[]).filter(plugin=>plugin?.id==='baishang-ark-generation');

test('Seedance QC flat media pins bind the unique plugin to the locked runtime paths and hashes',()=>{
 assert.equal(entries.length,1);assert.equal(entries[0].name,'cordis:baishang-ark-generation');
 for(const name of ['ffmpeg','ffprobe']){
  const binary=manifest.binaries[name];assert.equal(binary.path,'bin/'+name);assert.match(binary.sha256,/^[a-f0-9]{64}$/);
  assert.equal(entries[0].config[name+'Path'],'{{appResources}}/baishang-entry/app/input/packages/dsh-media-runtime-darwin-arm64/'+binary.path);
  assert.equal(entries[0].config[name+'Sha256'],binary.sha256);
 }
});

test('real profile digest refresh preserves corrected flat QC pins and other plugin policy',t=>{
 assert.equal(entries.length,1);
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'profile-flat-pins-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const bytes='ordinary refresh fixture, not native media';writeFileSync(join(dir,'ordinary.txt'),bytes);
 // A single ordinary nested pin exercises the real export without copying any
 // runtime or invoking the assembler. Flat keys retain their template values.
 const selected={...structuredClone(entries[0]),nested:{path:'{{appResources}}/ordinary.txt',sha256:'0'.repeat(64),bytes:0}};
 for(const key of ['catalog','policy','docs']){
  const path=join(dir,'baishang-entry',selected.config.generationContracts[key].path);
  mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);
 }
 const before=structuredClone(selected),refreshed=refreshProfileDigests([selected],dir)[0];
 assert.deepEqual(selected,before);
 const expected=structuredClone(before);
 for(const key of ['catalog','policy','docs'])expected.config.generationContracts[key].sha256=createHash('sha256').update(bytes).digest('hex');
 assert.deepEqual(refreshed.config,expected.config);
 assert.deepEqual(refreshed.nested,{path:selected.nested.path,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:Buffer.byteLength(bytes)});
 const serialized=yaml.load(yaml.dump(refreshed,{noRefs:true,lineWidth:-1}));
 for(const name of ['ffmpeg','ffprobe'])assert.equal(serialized.config[name+'Sha256'],manifest.binaries[name].sha256);
 const {nested,...plugin}=refreshed,{nested:oldNested,...expectedPlugin}=expected;assert.deepEqual(plugin,expectedPlugin);
});

import {registerHooks} from 'node:module';
import {ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const validatorPlugins=profile.flatMap(op=>op.insert??[]).filter(plugin=>plugin?.id==='baishang-delivery-results');
const validatorScript=fileURLToPath(new URL('../../app/input/preset/skills/new-media-delivery-report/scripts/render_delivery_report.py',import.meta.url));
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const reviewedValidatorSha256='ed8b864e48f4463be6521491f1fdfad82155668b2a389205e262a0c331b3a320';

test('reviewed validator flat pin binds the unique parsed delivery plugin to accepted script bytes',()=>{
 assert.equal(validatorPlugins.length,1);assert.equal(validatorPlugins[0].disabled,false);
 const bytes=readFileSync(validatorScript);assert.equal(bytes.length,102729);
 assert.equal(sha256(bytes),reviewedValidatorSha256);
 assert.equal(validatorPlugins[0].config.validatorSha256,sha256(bytes));
 assert.equal(validatorPlugins[0].config.validatorPath,'{{skillsRoot}}/new-media-delivery-report/scripts/render_delivery_report.py');
});

test('real profile digest refresh preserves the reviewed validator flat pin and every other delivery setting',t=>{
 assert.equal(validatorPlugins.length,1);
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'profile-validator-pin-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const bytes='ordinary nested digest fixture';writeFileSync(join(dir,'ordinary.txt'),bytes);
 const selected={...structuredClone(validatorPlugins[0]),nested:{path:'{{appResources}}/ordinary.txt',sha256:'0'.repeat(64),bytes:0}};
 const before=structuredClone(selected),refreshed=refreshProfileDigests([selected],dir)[0];
 assert.deepEqual(selected,before);assert.deepEqual(refreshed.config,before.config);
 assert.equal(refreshed.config.validatorSha256,sha256(readFileSync(validatorScript)));
 assert.deepEqual(refreshed.nested,{path:before.nested.path,sha256:sha256(bytes),bytes:Buffer.byteLength(bytes)});
 const {nested,...plugin}=refreshed,{nested:oldNested,...original}=before;assert.deepEqual(plugin,original);
 assert.deepEqual(yaml.load(yaml.dump(refreshed,{noRefs:true,lineWidth:-1})),refreshed);
});

test('parsed delivery plugin runs the reviewed validator with unchanged local report and original path policy',async t=>{
 const {verifyValidatorConfig,createValidatorRunner}=await import('../../app/input/packages/dsh-delivery-results/lib/validator.js');
 assert.equal(validatorPlugins.length,1);
 const parent=process.env.V01_EVIDENCE_DIR||tmpdir();mkdirSync(parent,{recursive:true});
 const root=realpathSync(mkdtempSync(join(parent,'r7-parsed-plugin-')));
 if(!process.env.V01_EVIDENCE_DIR)t.after(()=>rmSync(root,{recursive:true,force:true}));
 const roots={workspace:join(root,'workspace'),userData:join(root,'user-data'),appResources:join(root,'resources'),
  skillsRoot:fileURLToPath(new URL('../../app/input/preset/skills',import.meta.url))};
 for(const key of ['workspace','userData','appResources'])mkdirSync(roots[key],{recursive:true});
 const resolveRoots=value=>typeof value==='string'?value.replace(/\{\{(workspace|userData|appResources|skillsRoot)\}\}/g,(_,name)=>roots[name]):
  Array.isArray(value)?value.map(resolveRoots):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,resolveRoots(v)])):value;
 // Config comes from the real parsed template. Only fixture roots are resolved.
 const config=resolveRoots(validatorPlugins[0].config);
 assert.equal(config.pythonPath,validatorPlugins[0].config.pythonPath);
 assert.equal(config.validatorSha256,validatorPlugins[0].config.validatorSha256);
 assert.deepEqual(config.pathProtection,resolveRoots(validatorPlugins[0].config.pathProtection));
 mkdirSync(config.publishReceiptRoot,{recursive:true});
 const bytes=Buffer.from('ordinary unpublished text artifact\n'),artifact=join(roots.workspace,'artifact.txt');
 writeFileSync(artifact,bytes);
 const report={schema_version:'baishang-delivery-report.v1',task_id:'r7-local-task',topic:'local text fixture',
  version:'1',overall_status:'COMPLETED_LOCAL',summary:'local only',qc:{status:'NOT_APPLICABLE',report_path:null,report_sha256:null},
  platforms:[],artifacts:[{label:'text',kind:'document',path:'artifact.txt',sha256:sha256(bytes)}],
  next_steps:[],processing:{started_at:null,ended_at:null}};
 const input=join(roots.workspace,'report.json');writeFileSync(input,JSON.stringify(report));
 const before=readFileSync(input),calls=[],original=ChildProcess.prototype.spawn;
 t.mock.method(ChildProcess.prototype,'spawn',function(options){
  const result=original.call(this,options);
  calls.push({pid:this.pid,file:options.file,args:[...options.args],env:Object.fromEntries(options.envPairs.map(pair=>{
   const at=pair.indexOf('=');return [pair.slice(0,at),pair.slice(at+1)];
  }))});return result;
 });
 writeFileSync(join(root,'parsed-fixture-config.json'),JSON.stringify({originalPlugin:validatorPlugins[0],roots,config},null,2));
 const verified=await verifyValidatorConfig(config);
 assert.deepEqual(verified,{validatorReal:validatorScript,pythonReal:realpathSync(config.pythonPath)});
 assert.equal(calls.length,0);
 const validate=createValidatorRunner(config),result=await validate(roots.workspace,'report.json');
 assert.equal(result.reportAuthority,undefined);assert.equal(result.payload.task_id,report.task_id);
 assert.equal(result.payload.status,'COMPLETED_LOCAL');assert.deepEqual(result.payload.files,report.artifacts);
 assert.equal(result.payload.source_input_sha256,sha256(before));assert.equal(result.files[0].sha256,report.artifacts[0].sha256);
 assert.deepEqual(readFileSync(input),before);assert.deepEqual(readFileSync(artifact),bytes);
 assert.equal(calls.length,1);assert.equal(calls[0].file,verified.pythonReal);
 assert.deepEqual(calls[0].args.slice(1,4),['-I','-B',validatorScript]);
 assert.deepEqual(Object.keys(calls[0].env).sort(),['BAISHANG_DELIVERY_PATH_POLICY','LANG','LC_ALL','PYTHONDONTWRITEBYTECODE','PYTHONNOUSERSITE']);
 assert.ok(calls[0].args.includes('--tool-payload'));assert.ok(!calls[0].args.includes('--output'));
 const absolute=await validate(roots.workspace,input);
 assert.equal(absolute.payload.files[0].path,artifact);assert.equal(absolute.payload.files[0].sha256,report.artifacts[0].sha256);
 assert.equal(calls.length,2);
 const count=calls.length;
 await assert.rejects(createValidatorRunner({...config,validatorSha256:'4cbcd5692e0dd5975f668e6ae95b2f5ffd629ea601290762505f0346554f5da9'})(roots.workspace,'report.json'),{code:'VALIDATOR_HASH_MISMATCH'});
 assert.equal(calls.length,count);
 writeFileSync(join(root,'observed-result.json'),JSON.stringify({verified,calls,payload:result.payload,absolutePayload:absolute.payload,sourceBeforeSha256:sha256(before),sourceAfterSha256:sha256(readFileSync(input)),artifactSha256:sha256(readFileSync(artifact))},null,2));
});
