// Adapted from the R71 validation context suite (bcbc41d9…).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {errorContext,normalizeToolResult,INGEST_HINTS} from '../../app/agent-host/lib/tool-errors.mjs';

const failure={code:'INVALID_REQUEST',field:'subtitleFixes[0].text',expected:'nonblank string',received_type:'null',stage:'patchDraft',operationId:'original-operation-123',execution:{state:'UNKNOWN'}};
test('returned validation errors preserve typed context without claiming safe retry',()=>{
 const value={ok:false,error:{...failure,retryable:false}};
 const result=normalizeToolResult({tool:'video_settings',args:{},result:{isError:false,value,text:JSON.stringify(value)}});
 const error=JSON.parse(result.text).error;
 for(const key of ['field','expected','received_type','stage','operationId','execution'])assert.deepEqual(error[key],failure[key]);
 assert.equal(error.retryable,false);assert.match(error.hint,/只读核对原操作/);
});
test('native thrown validation errors retain the same owner context',()=>{
 const result=normalizeToolResult({tool:'video_settings',args:{},result:{isError:true,text:'Error: INVALID_REQUEST',error:{info:failure}}});
 const error=JSON.parse(result.text).error;
 for(const key of ['field','expected','received_type','stage','operationId','execution'])assert.deepEqual(error[key],failure[key]);
 assert.equal(error.retryable,false);assert.match(error.hint,/只读核对原操作/);assert.doesNotMatch(error.hint,/重新调用/);
});
test('pre-execution schema corrections and successful results retain their existing behavior',()=>{
 const result=normalizeToolResult({tool:'video_settings',args:{},parameters:{type:'object',required:['action'],properties:{action:{type:'string'}}},result:{isError:false,value:{ok:false,error:{code:'INVALID_REQUEST',execution:{state:'NOT_STARTED'}}}}});
 const error=JSON.parse(result.text).error;
 assert.equal(error.field,'action');assert.equal(error.received_type,'missing');assert.equal(error.retryable,true);assert.equal(error.execution.state,'NOT_STARTED');
 const success={isError:false,value:{ok:true}};assert.equal(normalizeToolResult({tool:'video_settings',result:success}),success);
});
test('context rejects paths, control text, unbounded strings and raw values',()=>{
 const error={...failure,field:'/private/file',expected:'https://private.invalid/token',received_type:'secret',stage:'x'.repeat(100),raw:{token:'private'},hint:'rerun immediately'};
 const context=errorContext(error);
 assert.deepEqual(context.execution,{state:'UNKNOWN'});assert.equal(context.field,undefined);assert.equal(context.expected,undefined);assert.equal(context.received_type,undefined);assert.equal(context.stage,undefined);
 for(const value of ['x\nsecret','x'.repeat(401)])assert.equal(errorContext({...failure,expected:value}).expected,undefined);
 assert.equal(errorContext({...failure,code:'OUTCOME_UNKNOWN'}).field,undefined);
 const result=normalizeToolResult({tool:'video_settings',args:{},result:{isError:false,value:{ok:false,error}}});
 const normalized=JSON.parse(result.text).error;
 assert.equal(normalized.field,null);assert.equal(normalized.expected,null);assert.equal(normalized.stage,undefined);
});
test('schema diagnostics cannot turn an unknown execution into a retryable validation failure',()=>{
 const result=normalizeToolResult({tool:'video_settings',args:{},parameters:{type:'object',required:['action'],properties:{action:{type:'string'}}},result:{isError:false,value:{ok:false,error:{...failure,retryable:true}}}});
 const error=JSON.parse(result.text).error;
 assert.equal(error.execution.state,'UNKNOWN');assert.equal(error.retryable,false);
 assert.match(error.hint,/只读核对原操作/);assert.doesNotMatch(error.hint,/重新调用/);
});
test('pipeline attention persists validation context and remains NEEDS_ATTENTION',()=>{
 const source=readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url),'utf8');
 const start=source.indexOf('  function attention(sid,');
 const end=source.indexOf('  function attentionUnknown(',start);
 let saved;
 const planStart=source.indexOf('  const PLAN_INPUT_CODES =');
 assert.ok(planStart>=0&&planStart<start,'the actual plan-field guard must be included with attention');
 const commitStart=source.indexOf('  const UNKNOWN_RETRY =');
 const commitEnd=source.indexOf('  const commitRecoveryAttempted =',commitStart);
 assert.ok(commitStart>=0&&commitEnd>commitStart&&commitEnd<planStart);
 const attention=vm.runInNewContext(source.slice(commitStart,commitEnd)+source.slice(planStart,start)+'\n('+source.slice(start,end).trim()+')',{errorContext,INGEST_HINTS,SEEDANCE_ERROR_FIELDS:{},structuredClone,unfinished:()=>[],finish:(sid,rec,p,status,data)=>{saved={status,data};}});
 const result=attention('session',{}, {id:'original',kind:'produce',stage:'render',steps:[],data:{}},failure);
 assert.equal(result.pipeline,'original');assert.equal(result.status,'NEEDS_ATTENTION');assert.equal(result.error.retryable,false);
 for(const key of ['field','expected','received_type','stage'])assert.equal(result.error[key],failure[key]);
 assert.equal(saved.status,'NEEDS_ATTENTION');assert.equal(saved.data.lastError.received_type,'null');
 assert.equal(saved.data.lastError.execution.state,'UNKNOWN');
});

test('shared runtime projection retains diagnostics and UNKNOWN without granting a retry',()=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/validation.ts',import.meta.url),'utf8');
 const start=source.indexOf('export function safeValidationContext('),end=source.indexOf('export function safeError(',start);
 assert.ok(start>=0);
 const project=vm.runInNewContext('('+stripTypeScriptTypes(source.slice(start,end).replace('export ',''))+')');
 const safe=JSON.parse(JSON.stringify(project(failure)));
 for(const key of ['field','expected','received_type','stage','operationId','execution'])assert.deepEqual(safe[key],failure[key]);
 assert.equal(safe.retryable,false);
 assert.equal(project({...failure,operationId:'/private/path'}).operationId,undefined);
 assert.equal(project({...failure,code:'OUTCOME_UNKNOWN'}).field,undefined);
});

test('the actual dispatch boundary attaches the original operation and suppresses UNKNOWN retry',async()=>{
 const validation=readFileSync(new URL('../../packages/settings/video-settings/src/validation.ts',import.meta.url),'utf8');
 const v=validation.indexOf('export function safeValidationContext('),ve=validation.indexOf('export function safeError(',v);
 const project=vm.runInNewContext('('+stripTypeScriptTypes(validation.slice(v,ve).replace('export ',''))+')');
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('  private async perform('),end=source.indexOf('  private async dispatch(',start);
 class Rejected extends Error {}
 const C=vm.runInNewContext(stripTypeScriptTypes('class C {'+source.slice(start,end)+'};C'),{performance,recordPerformance(){},object:v=>v!==null&&typeof v==='object',
  validateRequest(){},exact(){},requestActions:['render'],Rejected,AbortSignal,
  safeError:()=>({code:'INVALID_REQUEST',field:'content.title',retryable:true}),safeValidationContext:project});
 const instance=new C();instance.identity=()=>({ownerEpoch:'epoch',check(){}});instance.controller=new AbortController();
 instance.dispatch=async()=>{throw Error('original failed')};
 const result=await instance.perform({action:'render',ownerEpoch:'epoch',operationId:'original-123'});
 assert.equal(result.error.operationId,'original-123');assert.equal(result.error.stage,'render');assert.equal(result.error.retryable,false);assert.equal(result.error.execution.state,'UNKNOWN');
 assert.equal(result.error.field,'content.title');assert.doesNotMatch(result.error.hint,/重新调用/);
 const exposed=normalizeToolResult({tool:'video_settings_render',args:{},result:{isError:false,value:result}});
 const error=JSON.parse(exposed.text).error;
 assert.equal(error.retryable,false);assert.equal(error.operationId,'original-123');assert.equal(error.execution.state,'UNKNOWN');
 assert.match(error.hint,/只读核对原操作/);
});
