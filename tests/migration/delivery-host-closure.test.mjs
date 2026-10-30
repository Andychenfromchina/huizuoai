import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import vm from 'node:vm';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const base=new URL('../../app/input/packages/dsh-delivery-results/lib/',import.meta.url);
const read=name=>readFileSync(new URL(name,base),'utf8');

test('registered HTTP playback reaches the identity-bound work resolver',async()=>{
  const source=read('index.js').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
  const {EDITOR_ROUTE}=await import(new URL('editor-http.js',base));
  let options,worksOptions,editorOptions;const calls=[],routes=[],editorHandler=()=>{};
  const works={playbackFile:async(...args)=>{calls.push(args);return {bound:true};},captureReadAuthority:()=>({})};
  const apply=vm.runInNewContext(source+'\napply;',{
    createDeliveryPathPolicy:()=>({}),createDeliveryRegistry:()=>({}),createVideoWorks:o=>{worksOptions=o;return works;},
    createAutomaticDelivery:()=>({observe(){}}),createValidatorRunner:()=>()=>{},createDeliveryPreparationRunner:()=>()=>{},
    createDeliveryResultTool:()=>({}),createDeliveryResultRefresher:()=>()=>{},createActionHandler:(_r,o)=>{options=o;return ()=>{};},
    createDownloadHandler:()=>()=>{},ACTION_ROUTE:'/action',DOWNLOAD_ROUTE:'/download',
    createEditorHandler:o=>{editorOptions=o;return editorHandler;},EDITOR_ROUTE,
  });
  apply({provide(){},on(){},tools:{register(){}},effect:fn=>fn(),webServer:{register:route=>{routes.push(route);return()=>{};}},inject(){}});
  const editorRoutes=routes.filter(route=>route.path===EDITOR_ROUTE);
  assert.equal(editorRoutes.length,1);assert.equal(editorRoutes[0].kind,'prefix');assert.equal(editorRoutes[0].handler,editorHandler);
  assert.equal(typeof editorOptions.captureAuthority,'function');
  assert.deepEqual(editorOptions.captureAuthority(),{});
  assert.equal(typeof options.resolvePlayback,'function');
  const request={ownerEpoch:'epoch',workId:'work',version:2},signal=new AbortController().signal;
  assert.deepEqual(await options.resolvePlayback(request,signal),{bound:true});assert.deepEqual(calls,[[request,signal]]);
  assert.equal(typeof worksOptions.getPostprocessService,'function');
});

test('Host production validation accepts the exact clean-frame graph and rejects a forged parent',async()=>{
  const source=read('production-record.js').replace(/^export /gm,'');
  const valid=vm.runInNewContext(source+'\nvalidRenderBinding;');
  const hash=n=>String(n).repeat(64),sourceSha=hash(1);
  const artifacts=[{kind:'video',role:'final-video',renderGraphVersion:1,path:'final.mp4',sha256:hash(2),parentSha256:sourceSha,width:1080,height:1920},
    {kind:'receipt',role:'editing',path:'receipt.json',sha256:hash(3),bytes:100},
    {kind:'cover',path:'cover.png',sha256:hash(4),platform:'douyin',orientation:'vertical',width:1080,height:1920},
    {kind:'preview',role:'clean-cover-frame',path:'frame.png',sha256:hash(5),parentSha256:sourceSha,width:1080,height:1920}];
  const render={session_id:'session',request_sha256:hash(6),source_sha256:sourceSha,version:1,redo_of_version:null,
    snapshot:{id:'snapshot',path:'snapshot.json',sha256:hash(7),file_sha256:hash(8)},manifest:{path:'manifest.json',sha256:hash(9)},artifacts};
  const record={files:artifacts.map(a=>({...a,kind:a.kind==='cover'?'image':a.kind}))};
  assert.equal(valid(render,record),true);
  for(const change of [r=>r.artifacts[3].parentSha256=hash(9),r=>r.artifacts[3].path='frame.mp4',r=>r.artifacts[0].renderGraphVersion=2]){
    const changed=structuredClone(render);change(changed);assert.equal(valid(changed,record),false);
  }
});

test('registry keeps per-chunk revocation and full boundary checks while bounding repeated authorization',async t=>{
  const {createDeliveryRegistry}=await import(new URL('registry.js',base));
  const {resolveDeliveryFile}=await import(new URL('files.js',base));
  const root=await realpath(await mkdtemp(join(tmpdir(),'r67-delivery-proof-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const bytes=Buffer.alloc(2*1024*1024+1,19),path=join(root,'fixture.mp4');await writeFile(path,bytes);
  const file=await resolveDeliveryFile(root,'fixture.mp4','video','fixture');file.sha256=createHash('sha256').update(bytes).digest('hex');
  let full=0,ticks=0,revoked=false,clock=0;
  const check=()=>{if(revoked)throw Error('REVOKED');};const access={check,async assertCurrent(){check();full++;}};
  const registry=createDeliveryRegistry(),entry=registry.registerMany([file],access)[0];
  const opened=await registry.openFile(entry,access.assertCurrent,{accessIntervalMs:1000,now:()=>clock,quickCheck(){ticks++;check();}});
  t.after(()=>opened.close());assert.equal(typeof opened.assertCurrentNow,'function');assert.ok(ticks>=3);assert.ok(full<ticks);
  const before=full;clock=1001;await opened.assertCurrent();assert.ok(full>before);
  revoked=true;await assert.rejects(opened.assertCurrent(),/REVOKED/);
});

test('work plan save uses revision CAS and leaves all original versions untouched',async()=>{
  const {initialWorkPlan,readWorkPlan,saveWorkPlan,preparationPlanCurrent}=await import(new URL('work-plan.js',base));
  const work={workId:'work',versions:[{kind:'generate',version:1,status:'RESERVED',startedAt:'2026-10-22T00:00:00Z'}]};
  const original=structuredClone(work.versions),plan=initialWorkPlan();
  assert.equal(readWorkPlan(work).revision,0);
  const saved=saveWorkPlan(work,{expectedRevision:0,plan},'2026-10-22T00:01:00Z');assert.equal(saved.revision,1);
  assert.equal(preparationPlanCurrent(work,work.versions[0]),false);
  assert.throws(()=>saveWorkPlan(work,{expectedRevision:0,plan},'2026-10-22T00:02:00Z'),/PLAN_CONFLICT/);
  assert.equal(saveWorkPlan(work,{expectedRevision:1,plan},'2026-10-22T00:02:00Z').changed,false);
  assert.deepEqual(work.versions,original);
});

import {spawnSync, ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {writeFileSync, appendFileSync} from 'node:fs';
import {mkdir, copyFile, symlink} from 'node:fs/promises';

const reportScript=fileURLToPath(new URL('../../app/input/preset/skills/new-media-delivery-report/scripts/render_delivery_report.py',import.meta.url));
const developmentPython=process.env.HUIZUO_TEST_PYTHON||'/usr/bin/python3';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function validatorFixture(t,label){
  const parent=process.env.V01_EVIDENCE_DIR||tmpdir();await mkdir(parent,{recursive:true});
  const root=await realpath(await mkdtemp(join(parent,'v01-'+label+'-')));
  if(!process.env.V01_EVIDENCE_DIR)t.after(()=>rm(root,{recursive:true,force:true}));
  const artifact=join(root,'artifact.txt'),bytes=Buffer.from('ordinary local artifact\n');
  await writeFile(artifact,bytes);
  const report={schema_version:'baishang-delivery-report.v1',task_id:'v01-local-task',topic:'local text fixture',
    version:'1',overall_status:'COMPLETED_LOCAL',summary:'local only',qc:{status:'NOT_APPLICABLE',report_path:null,report_sha256:null},
    platforms:[],artifacts:[{label:'text',kind:'document',path:'artifact.txt',sha256:digest(bytes)}],
    next_steps:[],processing:{started_at:null,ended_at:null}};
  const input=join(root,'report.json');await writeFile(input,JSON.stringify(report));
  return {root,artifact,bytes,report,input};
}
function pythonResult(root,args){
  const result=spawnSync(developmentPython,['-I','-B',...args],{cwd:root,encoding:'utf8',maxBuffer:1024*1024,shell:false});
  assert.equal(result.error,undefined);return result;
}

test('actual report validator preserves the original artifact digest and identity through payload construction',async t=>{
  const f=await validatorFixture(t,'binding');
  const result=pythonResult(f.root,['-c',String.raw`
import hashlib,importlib.util,json,os,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location("delivery_report",sys.argv[1])
validator=importlib.util.module_from_spec(spec);spec.loader.exec_module(validator)
root=Path.cwd();original=(root/"report.json").read_bytes();base=json.loads(original)
observed=[]
for change in ("unchanged","bytes","replacement","same-bytes-replacement","symlink","hardlink"):
    case=root/change;case.mkdir()
    path=case/"artifact.txt";path.write_bytes(b"binary\x00artifact\xff\n")
    data=dict(base,artifacts=[dict(base["artifacts"][0],sha256=hashlib.sha256(path.read_bytes()).hexdigest())])
    report=case/"report.json";report.write_text(json.dumps(data));report_before=report.read_bytes()
    normalized=validator.validate_and_normalize(data,case)
    if change=="bytes":path.write_bytes(b"changed artifact")
    elif change in ("replacement","same-bytes-replacement"):
        replacement=case/"replacement.txt"
        replacement.write_bytes(path.read_bytes() if change=="same-bytes-replacement" else b"changed artifact")
        os.replace(replacement,path)
    elif change in ("symlink","hardlink"):
        saved=case/"original.txt";path.rename(saved)
        if change=="symlink":path.symlink_to(saved)
        else:os.link(saved,path)
    try:
        payload=validator.build_tool_payload(normalized,report,case)
        observed.append({"change":change,"accepted":True,"sha256":payload["files"][0]["sha256"],"expected":data["artifacts"][0]["sha256"]})
    except (validator.ValidationError,OSError) as error:
        observed.append({"change":change,"accepted":False,"error":str(error)})
    assert report.read_bytes()==report_before
assert (root/"report.json").read_bytes()==original
print(json.dumps(observed))
`,reportScript]);
  assert.equal(result.status,0,result.stderr);
  for(const row of JSON.parse(result.stdout))await t.test(row.change,()=>{
    assert.equal(row.accepted,row.change==='unchanged',JSON.stringify(row));
    if(row.accepted)assert.equal(row.sha256,row.expected);
  });
});

function observeValidatorChildren(t,onSpawn){
  const calls=[],original=ChildProcess.prototype.spawn;
  t.mock.method(ChildProcess.prototype,'spawn',function(options){
    const result=original.call(this,options);
    calls.push({pid:this.pid,file:options.file,args:[...options.args],env:Object.fromEntries(options.envPairs.map(pair=>{
      const at=pair.indexOf('=');return [pair.slice(0,at),pair.slice(at+1)];
    }))});
    onSpawn?.(this,options);return result;
  });
  return calls;
}
async function validatorConfig(path=reportScript){
  return {validatorPath:path,validatorSha256:digest(readFileSync(path)),pythonPath:await realpath(developmentPython)};
}

test('actual validator configuration rejects the retained pin and aliases before launching a child',async t=>{
  const {verifyValidatorConfig,createValidatorRunner}=await import(new URL('validator.js',base));
  const f=await validatorFixture(t,'config'),config=await validatorConfig(),calls=observeValidatorChildren(t);
  const oldPin='4cbcd5692e0dd5975f668e6ae95b2f5ffd629ea601290762505f0346554f5da9';
  await assert.rejects(createValidatorRunner({...config,validatorSha256:oldPin})(f.root,'report.json'),{code:'VALIDATOR_HASH_MISMATCH'});
  assert.equal(calls.length,0);
  assert.deepEqual(await verifyValidatorConfig(config),{validatorReal:reportScript,pythonReal:config.pythonPath});
  const copy=join(f.root,'validator.py');await copyFile(reportScript,copy);await writeFile(copy,'# wrong bytes\n');
  await assert.rejects(verifyValidatorConfig({...config,validatorPath:copy}),{code:'VALIDATOR_HASH_MISMATCH'});
  const alias=join(f.root,'alias.py');await symlink(reportScript,alias);
  await assert.rejects(verifyValidatorConfig({...config,validatorPath:alias}),{code:'VALIDATOR_CONFIG_INVALID'});
  assert.equal(calls.length,0);
  // This exact author hash is fixture configuration, not the installed template pin.
});

test('actual validator runner returns the unchanged report tuple with isolated Python and no optional authority',async t=>{
  const {createValidatorRunner}=await import(new URL('validator.js',base));
  const f=await validatorFixture(t,'runner'),before=readFileSync(f.input),calls=observeValidatorChildren(t);
  const validate=createValidatorRunner(await validatorConfig());
  const result=await validate(f.root,'report.json');
  assert.equal(result.reportAuthority,undefined);
  assert.equal(result.payload.task_id,f.report.task_id);
  assert.equal(result.payload.status,'COMPLETED_LOCAL');
  assert.deepEqual(result.payload.files,f.report.artifacts);
  assert.equal(result.payload.source_input_sha256,digest(before));
  assert.equal(result.files[0].sha256,f.report.artifacts[0].sha256);
  assert.deepEqual(readFileSync(f.input),before);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].args.slice(1,4),['-I','-B',reportScript]);
  assert.equal(calls[0].file,await realpath(developmentPython));
  assert.deepEqual(Object.keys(calls[0].env).sort(),['BAISHANG_DELIVERY_PATH_POLICY','LANG','LC_ALL','PYTHONDONTWRITEBYTECODE','PYTHONNOUSERSITE']);
  assert.equal(calls[0].env.PYTHONDONTWRITEBYTECODE,'1');assert.equal(calls[0].env.PYTHONNOUSERSITE,'1');
  assert.ok(calls[0].args.includes('--tool-payload'));
  assert.ok(!calls[0].args.includes('--output'));
  const absolute=await validate(f.root,f.input);
  assert.equal(absolute.payload.files[0].path,f.artifact);
  assert.equal(absolute.payload.files[0].sha256,f.report.artifacts[0].sha256);
});

test('actual validator runner rejects post-child report artifact and script drift',async t=>{
  const {createValidatorRunner}=await import(new URL('validator.js',base));
  for(const target of ['report','artifact','script'])await t.test(target,async t=>{
    const f=await validatorFixture(t,'drift-'+target),copy=join(f.root,'validator.py');
    await copyFile(reportScript,copy);const config=await validatorConfig(copy);
    await writeFile(join(f.root,'author-fixture-config.json'),JSON.stringify(config));
    let pid,changed=false;observeValidatorChildren(t,child=>{pid=child.pid;});
    const original=ChildProcess.prototype.emit;
    t.mock.method(ChildProcess.prototype,'emit',function(event,...args){
      if(event==='close'&&this.pid===pid&&!changed){
        assert.equal(args[0],0,'the actual script completed before this guard probe');
        changed=true;
        if(target==='report')appendFileSync(f.input,' ');
        else if(target==='artifact')writeFileSync(f.artifact,'changed artifact\n');
        else appendFileSync(copy,'\n# post-run drift\n');
      }
      return original.call(this,event,...args);
    });
    await assert.rejects(createValidatorRunner(config)(f.root,'report.json'),
      error=>target==='script'?error.code==='VALIDATOR_HASH_MISMATCH':
        target==='artifact'?error.code==='DELIVERY_FILE_HASH_MISMATCH':
        ['SOURCE_CHANGED','FILE_IDENTITY_CHANGED','FILE_CHANGED'].includes(error.code));
    assert.equal(changed,true);
  });
});

test('actual validator runner retains revocation cancellation timeout output caps and path exclusions',async t=>{
  const {createValidatorRunner}=await import(new URL('validator.js',base));
  await t.test('authority revoked at final check',async t=>{
    const f=await validatorFixture(t,'revoked');let checks=0;
    await assert.rejects(createValidatorRunner(await validatorConfig())(f.root,'report.json',{
      authorizeReport:()=>({assertCurrent(){if(++checks===2)throw Error('REVOKED_FINAL');}}),
    }),/REVOKED_FINAL/);
    assert.equal(checks,2);
  });
  await t.test('cancellation kills the actual child',async t=>{
    const f=await validatorFixture(t,'cancel'),controller=new AbortController();
    const calls=observeValidatorChildren(t,()=>queueMicrotask(()=>controller.abort()));
    await assert.rejects(createValidatorRunner(await validatorConfig())(f.root,'report.json',{signal:controller.signal}),{code:'REQUEST_CANCELLED'});
    assert.equal(calls.length,1);
  });
  await t.test('timeout kills a stopped actual child',async t=>{
    const f=await validatorFixture(t,'timeout');
    const calls=observeValidatorChildren(t,child=>process.kill(child.pid,'SIGSTOP'));
    await assert.rejects(createValidatorRunner(await validatorConfig(),{timeoutMs:100})(f.root,'report.json'),{code:'VALIDATOR_TIMEOUT'});
    assert.equal(calls.length,1);
  });
  await t.test('output limit applies to actual JSON',async t=>{
    const f=await validatorFixture(t,'output');
    f.report.topic='t'.repeat(300);
    for(let i=1;i<12;i++){
      const name='artifact-'+i+'.txt';await writeFile(join(f.root,name),f.bytes);
      f.report.artifacts.push({...f.report.artifacts[0],label:'label'.repeat(20),path:name});
    }
    await writeFile(f.input,JSON.stringify(f.report));
    await assert.rejects(createValidatorRunner(await validatorConfig(),{maxOutputBytes:1024})(f.root,'report.json'),{code:'VALIDATOR_OUTPUT_TOO_LARGE'});
  });
  await t.test('canonical protection cannot be bypassed',async t=>{
    const f=await validatorFixture(t,'protected'),calls=observeValidatorChildren(t);
    await assert.rejects(createValidatorRunner({...await validatorConfig(),pathProtection:{readProtectedPaths:[f.root]}})(f.root,'report.json'),{code:'DELIVERY_PATH_PROTECTED'});
    await assert.rejects(createValidatorRunner(await validatorConfig())(f.root,'../report.json'),{code:'NON_CANONICAL_PATH'});
    assert.equal(calls.length,0);
  });
  await t.test('submission still needs current work authority',async t=>{
    const f=await validatorFixture(t,'submission'),calls=observeValidatorChildren(t);
    f.report.platforms=[{submission:{}}];await writeFile(f.input,JSON.stringify(f.report));
    const run=createValidatorRunner(await validatorConfig());
    await assert.rejects(run(f.root,'report.json'),{code:'PUBLICATION_WORK_BINDING_REQUIRED'});
    await assert.rejects(run(f.root,'report.json',{authorizeReport:()=>({})}),{code:'PUBLICATION_WORK_BINDING_REQUIRED'});
    assert.equal(calls.length,0);
  });
  await t.test('managed run still needs original task authority',async t=>{
    const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
    const f=await validatorFixture(t,'managed'),output=join(f.root,'media-output'),session=join(f.root,'session');
    await mkdir(output,{mode:0o700});await mkdir(session);
    const runs=createHostRuns(output),run=runs.allocate();
    await writeFile(join(run,'report.json'),JSON.stringify(f.report));runs.finish(run);
    const calls=observeValidatorChildren(t);
    await assert.rejects(createValidatorRunner({...await validatorConfig(),workspaceRoot:f.root})(session,join(run,'report.json')),
      {code:'ARK_DELIVERY_BINDING_REQUIRED'});
    assert.equal(calls.length,0);
  });
});

test('actual report CLI keeps production and content QC separate without publishing or output writes',async t=>{
  const f=await validatorFixture(t,'qc-cli');
  f.report.artifacts[0].kind='video';f.report.overall_status='PRODUCED_LOCAL';f.report.qc.status='NOT_RUN';
  await writeFile(f.input,JSON.stringify(f.report));
  const args=[reportScript,'report.json','--workspace-root',f.root,'--tool-payload'];
  const produced=pythonResult(f.root,args);assert.equal(produced.status,0,produced.stderr);
  const payload=JSON.parse(produced.stdout);
  assert.equal(payload.status,'PRODUCED_LOCAL');assert.equal(payload.content,undefined);
  assert.equal(payload.files[0].sha256,f.report.artifacts[0].sha256);
  f.report.overall_status='COMPLETED_LOCAL';await writeFile(f.input,JSON.stringify(f.report));
  const unreviewed=pythonResult(f.root,args);assert.equal(unreviewed.status,2);assert.match(unreviewed.stderr,/requires PASS/);assert.equal(unreviewed.stdout,'');
  f.report.qc.status='PASS';await writeFile(f.input,JSON.stringify(f.report));
  const missing=pythonResult(f.root,args);assert.equal(missing.status,2);assert.match(missing.stderr,/requires a verified report/);
  // Inert bytes and incomplete technical objects exercise rejection, never media/QC acceptance.
  const qc={schema_version:'baishang-video-content-qc.v1',status:'NEEDS_REVIEW',video_sha256:f.report.artifacts[0].sha256,
    subtitle:null,technical_status:'PASS',subtitle_sync_status:'PASS',technical:{}};
  const qp=join(f.root,'qc.json');await writeFile(qp,JSON.stringify(qc));
  f.report.qc={status:'PASS',report_path:'qc.json',report_sha256:digest(readFileSync(qp))};await writeFile(f.input,JSON.stringify(f.report));
  const technicalPass=pythonResult(f.root,args);assert.equal(technicalPass.status,2);assert.match(technicalPass.stderr,/NEEDS_REVIEW requires declared content QC NOT_RUN/);
  f.report.overall_status='PRODUCED_LOCAL';f.report.qc.status='NOT_RUN';await writeFile(f.input,JSON.stringify(f.report));
  const subtitlePass=pythonResult(f.root,args);assert.equal(subtitlePass.status,2);assert.match(subtitlePass.stderr,/cannot grant sync PASS/);
  f.report.artifacts[0].kind='document';f.report.overall_status='COMPLETED_LOCAL';f.report.qc={status:'NOT_APPLICABLE',report_path:null,report_sha256:null};
  await writeFile(f.input,JSON.stringify(f.report));
  const traced=pythonResult(f.root,['-c',String.raw`
import importlib.util,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location("delivery_report",sys.argv[1]);v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
def forbidden(*args,**kwargs):raise AssertionError("unexpected publication or output call")
v.run_publish_verifier=forbidden;v.atomic_write=forbidden
sys.argv=[sys.argv[1],"report.json","--workspace-root",str(Path.cwd()),"--tool-payload"]
raise SystemExit(v.main())
`,reportScript]);
  assert.equal(traced.status,0,traced.stderr);assert.equal(JSON.parse(traced.stdout).task_id,f.report.task_id);
});

test('actual report CLI output keeps no-clobber parent guards and temporary cleanup',async t=>{
  const {readdir}=await import('node:fs/promises');
  const f=await validatorFixture(t,'output-cli'),output=join(f.root,'report.md');
  const args=[reportScript,'report.json','--workspace-root',f.root,'--output',output];
  const positive=pythonResult(f.root,args);assert.equal(positive.status,0,positive.stderr);
  const before=readFileSync(output);assert.ok(before.length>0);
  const duplicate=pythonResult(f.root,args);assert.equal(duplicate.status,2);assert.match(duplicate.stderr,/refusing to overwrite/);
  assert.deepEqual(readFileSync(output),before);
  const parent=join(f.root,'real-parent'),alias=join(f.root,'alias-parent');await mkdir(parent);await symlink(parent,alias);
  const linked=pythonResult(f.root,[...args.slice(0,-1),join(alias,'out.md')]);
  assert.equal(linked.status,2);assert.match(linked.stderr,/symlinked parent/);assert.deepEqual(await readdir(parent),[]);
  assert.deepEqual((await readdir(f.root)).filter(name=>name.startsWith('.report.md.')),[]);
  const failed=pythonResult(f.root,['-c',String.raw`
import importlib.util,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location("delivery_report",sys.argv[1]);v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
root=Path.cwd();target=root/"fsync-failure.md";calls=[]
def fail(fd):calls.append(fd);raise OSError("controlled fsync failure")
v.os.fsync=fail
try:v.atomic_write(target,"new",root)
except OSError:pass
else:raise AssertionError("fsync failure accepted")
assert len(calls)==1 and not target.exists() and not list(root.glob(".fsync-failure.md.*"))
`,reportScript]);
  assert.equal(failed.status,0,failed.stderr);assert.deepEqual(readFileSync(output),before);
});

test('actual artifact digest verification rejects replacement before open and drift during the FD read',async t=>{
  const f=await validatorFixture(t,'fd-read');
  const result=pythonResult(f.root,['-c',String.raw`
import hashlib,importlib.util,json,os,sys
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("delivery_report",sys.argv[1]);v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
root=Path.cwd();results=[]
for change in ("replace-before-open","mutate-during-read","replace-during-read"):
    case=root/change;case.mkdir();path=case/"artifact.txt";body=b"original binary\x00bytes\xff"
    path.write_bytes(body);sha=hashlib.sha256(body).hexdigest();calls=[]
    original_open=os.open;original_read=os.read
    def replace():
        new=case/"new.txt";new.write_bytes(body);os.replace(new,path)
    def open_file(*args,**kwargs):
        if not calls:calls.append("open");replace()
        return original_open(*args,**kwargs)
    def read_file(*args,**kwargs):
        data=original_read(*args,**kwargs)
        if data and not calls:
            calls.append("read")
            if change=="mutate-during-read":path.write_bytes(b"changed bytes")
            else:replace()
        return data
    with patch.object(v.os,"open",open_file) if change=="replace-before-open" else patch.object(v.os,"read",read_file):
        try:v.verified_file(str(path),sha,case,"artifact")
        except (v.ValidationError,OSError) as error:results.append({"change":change,"rejected":True,"error":str(error)})
        else:results.append({"change":change,"rejected":False})
    assert len(calls)==1
print(json.dumps(results))
`,reportScript]);
  assert.equal(result.status,0,result.stderr);
  for(const row of JSON.parse(result.stdout))await t.test(row.change,()=>assert.equal(row.rejected,true,JSON.stringify(row)));
});
