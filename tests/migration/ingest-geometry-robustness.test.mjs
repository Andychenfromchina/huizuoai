import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,appendFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {measuredGeometry,sanitizeIngestDiagnostics} from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';

const worker=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_ingest.py',import.meta.url));
const base={width:1920,height:1080};
const matrix=rotation=>({side_data_type:'Display Matrix',rotation,displaymatrix:'00000000: 0 -65536 0\n00000001: 65536 0 0\n00000002: 0 0 1073741824'});
const valid=[base,{...base,sample_aspect_ratio:'1:1'}, {...base,display_aspect_ratio:'16:9'},
 {...base,sample_aspect_ratio:'4:3'}, {...base,side_data_list:[matrix(90)]}, {...base,side_data_list:[matrix(-270)]},
 {...base,width:8192,height:4096}, {...base,side_data_list:[{side_data_type:'Other',private:'/private/ignored'}]}];
const invalid=[{side_data_list:{}},{side_data_list:null},{side_data_list:[null]},{side_data_list:[7]},{side_data_list:[[]]},
 {display_aspect_ratio:{}},{display_aspect_ratio:'0:1:2'},{display_aspect_ratio:'16:0'},{display_aspect_ratio:'4:3'},
 {display_aspect_ratio:'1'.repeat(12000)+':1'}, {sample_aspect_ratio:'/private/secret'}, {width:0},{height:2**31},
 {side_data_list:[matrix(90),matrix(90)]},{side_data_list:[matrix(45)]},{side_data_list:[matrix(true)]},
 {side_data_list:[{...matrix(90),displaymatrix:'0'.repeat(12000)}]},
 {side_data_list:[{...matrix(90),rotation:2**54}]}, {sample_aspect_ratio:'9999999999:1'}].map(x=>({...base,...x}));

function python(values){
 const code=`import importlib.util,json,sys,ast\np=sys.argv[1]\ns=importlib.util.spec_from_file_location('bound_ingest',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\n# Execute the original worker exception projection without invoking worker main or native media.\ntree=ast.parse(open(p).read());main=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='main');handler=next(n for n in main.body if isinstance(n,ast.Try)).handlers[0]\nprojection=compile(ast.fix_missing_locations(ast.Module(body=handler.body,type_ignores=[])),p,'exec')\nrows=[]\nfor value in json.loads(sys.stdin.read()):\n try: rows.append({'value':m.measured_geometry(value)})\n except Exception as error:\n  env=dict(m.__dict__,error=error,request_sha=None,diagnostics={});exec(projection,env);rows.append(env['response'])\nprint(json.dumps(rows))`;
 const argv=['-B','-c',code,worker],startedAt=new Date().toISOString(),start=performance.now();
 const env={...process.env,PYTHONDONTWRITEBYTECODE:'1',verify_deps_before_run:''};
 const event={argv,cwd:process.cwd(),startedAt,controllerPid:process.pid,source:{path:worker,sha256:createHash('sha256').update(readFileSync(worker)).digest('hex')},env:{PYTHONDONTWRITEBYTECODE:env.PYTHONDONTWRITEBYTECODE,verify_deps_before_run:env.verify_deps_before_run}};
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({phase:'STARTED',...event})+'\n');
 const r=spawnSync(process.env.HUIZUO_TEST_PYTHON??'python3',['-B','-c',code,worker],{input:JSON.stringify(values),encoding:'utf8',env,timeout:10000,maxBuffer:1024*1024});
 if(process.env.G4_PROCESS_LOG)appendFileSync(process.env.G4_PROCESS_LOG,JSON.stringify({...event,pid:r.pid,exitCode:r.status,signal:r.signal,durationMs:performance.now()-start,stdout:r.stdout,stderr:r.stderr,error:r.error?.message})+'\n');
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('original JS and Python geometry retain valid SAR, DAR, orthogonal turns and normalized size',()=>{
 const expected=valid.map(measuredGeometry);assert.deepEqual(python(valid).map(x=>x.value),expected);
 assert.deepEqual(expected[0],{width:1920,height:1080});assert.equal(expected[4].width,1080);assert.equal(expected[4].height,1920);
});
test('malformed geometry produces stable bounded diagnostics through both original error projections',()=>{
 const py=python(invalid);
 for(const [index,v] of invalid.entries()){
  let error;try{measuredGeometry(v)}catch(e){error=e}
  assert.equal(error?.code,'EDIT_INGEST_CLOCK_INVALID','JS case '+index);
  assert.equal(error.field,'video.geometry');assert.equal(typeof error.expected,'string');
  const safe=sanitizeIngestDiagnostics(error.diagnostics);
  assert.equal(safe.failureField,'video.geometry');assert.ok(safe.geometryFacts?.reason);
  assert.equal(py[index].error.code,error.code,'Python case '+index);assert.equal(py[index].error.field,error.field);
  assert.deepEqual(py[index].diagnostics.geometryFacts,safe.geometryFacts);
  assert.ok(JSON.stringify(safe).length<500);assert.doesNotMatch(JSON.stringify(safe),/private|secret|displaymatrix|stderr/);
 }
 const safe=sanitizeIngestDiagnostics({failureField:'video.geometry',geometryFacts:{reason:'/private/secret',width:Infinity,sar:'/private/path',rotation:2**54,raw:'secret'}});
 assert.deepEqual(safe,{failureField:'video.geometry'});
});
test('all orthogonal turns agree while explicit null ratios and Unicode matrix numerals refuse',()=>{
 const turns=[[65536,0,0,0,65536,0,0,0,1073741824],[0,-65536,0,65536,0,0,0,0,1073741824],[-65536,0,0,0,-65536,0,0,0,1073741824],[0,65536,0,-65536,0,0,0,0,1073741824]];
 const cases=turns.map((values,index)=>({...base,side_data_list:[{side_data_type:'Display Matrix',rotation:index*90,displaymatrix:[0,1,2].map(row=>String(row).padStart(8,'0')+': '+values.slice(row*3,row*3+3).join(' ')).join('\n')}]}));
 assert.deepEqual(python(cases).map(x=>x.value),cases.map(measuredGeometry));
 const bad=[{...base,sample_aspect_ratio:null},{...base,display_aspect_ratio:null},{...base,side_data_list:[{...matrix(90),displaymatrix:matrix(90).displaymatrix.replaceAll('65536','٦٥٥٣٦')}]}];
 for(const value of bad)assert.throws(()=>measuredGeometry(value),{code:'EDIT_INGEST_CLOCK_INVALID'});
 for(const result of python(bad))assert.equal(result.error?.code,'EDIT_INGEST_CLOCK_INVALID');
});
