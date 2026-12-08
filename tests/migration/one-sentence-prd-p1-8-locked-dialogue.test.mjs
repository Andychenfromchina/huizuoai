// P1-8: a locked-dialogue contract refusal is raised while the dialogue is compiled, before any run is allocated
// and before any provider call. It must reach the agent with the site's own field/expected, a non-empty example,
// retryable=false, execution.state=NOT_STARTED and a no-provider/no-fee text, and it must allocate no run and write
// no generation_request. Driven through the real ark_generation_prepare tool, the real preparer and the real Host
// boundary; only the Host engine/adapter above the tool is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const {createPrepareTool}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const {createGenerationPreparer}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const {normalizeToolResult}=await import('../../app/agent-host/lib/tool-errors.mjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const BINDING=Object.freeze({schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',
  baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-0-260128',endpointId:null,credentialRef:'ARK_API_KEY'});
function walk(dir,out=[]){for(const entry of readdirSync(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())walk(path,out);else out.push(path);}return out;}

test('ark_generation_prepare answers a locked-dialogue contract refusal before any run or request exists',async t=>{
  const workspace=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-p1-8-')));
  t.after(()=>rmSync(workspace,{recursive:true,force:true}));
  mkdirSync(join(workspace,'ark-prompts'));
  writeFileSync(join(workspace,'ark-prompts','prompt.txt'),'山川与城市');
  // The real mistake the model made: a bare array where locked-dialogue.v2 requires {lines:[...]}.
  writeFileSync(join(workspace,'ark-prompts','locked-dialogue.v2.json'),JSON.stringify([{line_id:'l1',start_ms:0,end_ms:1000,expected_text:'你好'}]));
  const raw=readFileSync(new URL('../../app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json',import.meta.url));
  const catalog={catalog:JSON.parse(raw),sha256:hash(raw)};
  const allocated=[],finished=[],persisted=[];
  const runs={allocate(){const path=mkdtempSync(join(workspace,'run-'));allocated.push(path);return path;},finish(path){finished.push(path);}};
  const preparer=createGenerationPreparer({workspaceRoot:workspace,runs,
    selectProvider:async()=>BINDING,readContracts:async()=>({catalog}),readOwner:()=>({ownerId:'a'.repeat(64)}),
    readCharacterDirectory:async()=>({config:{characters:[]}}),
    savePreparation:async input=>{persisted.push(input);return {durableJobId:'durable-prepared',revision:1};},
    loadPreparation:async()=>null,now:()=>Date.parse('2026-12-04T12:00:00Z')});
  const text='生成一段介绍视频';
  const exec={name:'ark_generation_prepare',callId:'call-one',agent:{session:{header:{id:'session-one',cwd:workspace},
    events:[{seq:1,type:'turn/start',time:1,data:{turn:1}},
      {seq:2,type:'user/message',time:2,data:{id:'message-one',role:'user',source:{kind:'user'},content:[{type:'text',text}]}}]}}};
  const authority={checkCurrent(){},captureCheck(){return ()=>{};},sourceRoot(){return workspace;},isTaskContinuation(){return false;}};
  // The Host engine turns the tool's selection into a plan and pins its sources; the adapter then calls the ark
  // preparation service. Only that engine/adapter pair is stubbed here.
  const service={async prepareGeneration(args,execContext,control){
    return preparer.prepareSettings({generation:{roles:[],references:[],shots:[],
      provider:{configId:BINDING.configId,model:BINDING.model,endpointId:null},
      count:1,duration:{mode:'fixed',seconds:5},resolution:'720p',ratio:'9:16',format:'mp4',generateAudio:false},
      providerBinding:BINDING,roleBindings:[],taskId:'job-one',version:'V1',topic:args.topic,
      basePromptPath:args.basePromptPath,dialoguePath:args.dialoguePath},
      {readHuman:control.readHuman,signal:execContext.signal,sourceRoot:workspace});
  }};
  const tool=createPrepareTool({workspaceRoot:workspace,preparer,sessionAuthority:authority,getVideoSettings:()=>service});
  const args={selection:{count:1,durationSeconds:5},topic:'山川与城市',
    basePromptPath:'workspace:ark-prompts/prompt.txt',dialoguePath:'workspace:ark-prompts/locked-dialogue.v2.json'};
  const returned=await tool.execute(args,exec);

  // The site answered with its own contract field/expected, not an invented one.
  assert.equal(returned.ok,false);
  assert.equal(returned.error.code,'LOCKED_DIALOGUE_CONTRACT');
  assert.equal(returned.error.field,'dialogue.lines');
  assert.equal(returned.error.expected,'与当前受信任务契约匹配的 dialogue.lines');

  // Nothing was allocated, persisted or written: no run, no preparation, no generation_request.
  assert.deepEqual(allocated,[],'runs.allocate must not be called');
  assert.deepEqual(finished,[]);
  assert.deepEqual(persisted,[]);
  const written=walk(workspace).map(path=>path.slice(workspace.length+1)).sort();
  assert.deepEqual(written,['ark-prompts/locked-dialogue.v2.json','ark-prompts/prompt.txt']);
  assert.equal(written.some(path=>path.includes('generation_request')),false);

  // What the agent receives after the Host boundary.
  const out=normalizeToolResult({tool:'ark_generation_prepare',args,parameters:tool.parameters,
    result:{isError:false,text:JSON.stringify(returned),value:returned}});
  const error=JSON.parse(out.text).error;
  assert.equal(error.code,'LOCKED_DIALOGUE_CONTRACT');
  assert.equal(error.field,'dialogue.lines');
  assert.ok(typeof error.expected==='string'&&error.expected.length>0,'expected must not be empty');
  assert.ok(error.example&&typeof error.example==='object'&&Object.keys(error.example).length>0,'example must not be empty');
  assert.equal(error.retryable,false);
  assert.deepEqual(error.execution,{state:'NOT_STARTED'});
  assert.match(error.message,/未提交供应商/);
  assert.match(error.message,/未产生费用/);
  assert.match(error.hint,/用户明确继续时可重新准备/);
});
