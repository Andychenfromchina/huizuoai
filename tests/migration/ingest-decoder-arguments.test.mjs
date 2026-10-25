import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,appendFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {INPUT_OPTIONS} from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';

test('original JS frame caller forwards auto decoder threads and unchanged streaming/check contract',async()=>{
 const code=readFileSync(new URL('../../app/input/packages/dsh-local-media-drawing/ingest-media.mjs',import.meta.url),'utf8');
 const at=code.indexOf('  const probeFrames=async('),end=code.indexOf('\n  };',at)+5;assert.ok(at>=0&&end>at);
 const calls=[],order=[],clock={fields:['pts','nb_samples'],feed:b=>order.push(b),finish:()=>{order.push('finish');return 'clock';}};
 const probe=vm.runInNewContext(code.slice(at,end)+';probeFrames',{INPUT_OPTIONS,runtime:{ffprobe:{path:'/inert/ffprobe'}},source:{path:'/inert/input.mov'},
  run:async(path,argv,options)=>{calls.push({path,argv:Array.from(argv),options});options.stdoutSink('row');},check:async()=>order.push('check')});
 assert.equal(await probe(3,clock),'clock');
 assert.deepEqual(calls[0].argv,['-v','error',...INPUT_OPTIONS,'-threads','0','-select_streams','3','-show_entries','frame=pts,nb_samples','-of','compact=p=0','/inert/input.mov']);
 assert.equal(calls[0].options.wholeSource,true);assert.equal(calls[0].options.stdoutLimit,Number.MAX_SAFE_INTEGER);assert.deepEqual(order,['row','check','finish']);
});
test('original Python count and frame callers set decoder threads without changing metadata or packet probes',()=>{
 const path=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_ingest.py',import.meta.url));
 const code=`import ast,importlib.util,json,sys\np=sys.argv[1];s=importlib.util.spec_from_file_location('bound_ingest',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\ntree=ast.parse(open(p).read());f=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='inspect_media')\ncount=next(n for n in f.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='count_probe' for t in n.targets));frame=next(n for n in f.body if isinstance(n,ast.FunctionDef) and n.name=='probe_frames')\ncalls=[];order=[]\ndef run(argv,*args):\n calls.append(argv)\n if len(args)>3:args[3](b'row')\n return b'{"streams":[{"nb_read_frames":"1"}]}'\nclass Clock:\n fields=[b'pts',b'nb_samples']\n def feed(self,row):order.append(row.decode())\n def finish(self):order.append('finish');return 'clock'\nenv=dict(m.__dict__,run=run,ffprobe='/inert/ffprobe',video={'index':3},path='/inert/input.mov',label='original',budget={},diagnostics={})\nexec(compile(ast.fix_missing_locations(ast.Module(body=[count,frame],type_ignores=[])),p,'exec'),env)\nassert env['probe_frames'](3,Clock(),'original-full-timestamps')=='clock'\n# Evaluate the original metadata and packet run argument expressions as well.\nother=[]\nfor n in ast.walk(f):\n if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='run' and any(isinstance(c,ast.Constant) and c.value in ('-show_streams','-show_packets') for c in ast.walk(n.args[0])):\n  env['audio']={'index':4};other.append(eval(compile(ast.Expression(n.args[0]),p,'eval'),env))\nprint(json.dumps({'calls':calls,'other':other,'order':order}))`;
 const argv=['-B','-c',code,path],env={...process.env,PYTHONDONTWRITEBYTECODE:'1',verify_deps_before_run:''},event={argv,cwd:process.cwd(),controllerPid:process.pid,startedAt:new Date().toISOString(),source:{path,sha256:createHash('sha256').update(readFileSync(path)).digest('hex')},env:{PYTHONDONTWRITEBYTECODE:'1',verify_deps_before_run:''}},start=performance.now();
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({phase:'STARTED',...event})+'\n');
 const r=spawnSync(process.env.HUIZUO_TEST_PYTHON??'python3',argv,{encoding:'utf8',env,timeout:10000});
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({...event,pid:r.pid,exitCode:r.status,signal:r.signal,durationMs:performance.now()-start,stdout:r.stdout,stderr:r.stderr,error:r.error?.message})+'\n');
 assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout);
 assert.equal(result.calls.length,2);assert.equal(result.other.length,2);
 for(const args of result.calls){assert.deepEqual(args.slice(0,8),['/inert/ffprobe','-v','error',...INPUT_OPTIONS,'-threads','0','-select_streams']);assert.equal(args.at(-1),'/inert/input.mov');assert.equal(args.filter(x=>x==='-threads').length,1);}
 for(const args of result.other)assert.equal(args.includes('-threads'),false);
 assert.deepEqual(result.order,['row','finish']);
});
