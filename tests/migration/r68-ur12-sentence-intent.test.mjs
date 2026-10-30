// R68 UR-12/UR-27 (owner Option A, 27 Oct): a member's one sentence starts paid generation with no confirmation.
// Proposed regression test for T5 (tests/migration/). Offline; no provider, network or app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const { readArkTaskIntent, readArkTaskSource } = await import(join(ROOT, 'app/input/packages/dsh-ark-generation/lib/tools.js'));

const exec = text => ({ agent: { session: { header: { id: 'session-1' }, events: [
  { seq: 1, type: 'turn/start', time: 1, data: { turn: 1 } },
  { seq: 2, type: 'user/message', time: 2, data: { id: 'm-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } },
] } } });
const intent = text => { try { return readArkTaskIntent(exec(text)).mode; } catch (error) { return error.code; } };

const GENERATE = [
  '用张三和李四生成一段15秒的办公室吵架短剧', '帮我做一个张三介绍新品的视频', '张三的视频生成一下', '把这张图做成视频',
  'Make a 10 second video of Zhang San dancing', '生成张三和李四的视频，别生成字幕', '做个张三的短视频，先别发布',
  // Added by the R68 widening (UNCLEAR on bd32a22a):
  '拍一条张三和李四在咖啡馆聊天的短片', '帮我拍一个张三开箱的视频', '来一段张三跳舞的视频', '出一条张三讲解新品的视频，15秒',
  '做一个我们产品的宣传片，张三出镜', '用张三做一条30秒的广告片', '给张三做个片子，主题是早起', '帮我拍摄一条张三的短片', '来个张三的短视频',
];
const NOT_GENERATE = [
  '张三和李四，15秒，办公室吵架', '把我拍的视频剪一下', '剪辑文件夹20260808里的视频，加字幕和封面', '把昨天的视频加上字幕',
  '帮我看看这个视频拍得怎么样', '来看看张三的角色设定', '，来剪一下这个视频', '整个视频加上字幕', '拍摄的视频剪一下',
  '，拍的视频不错，加个封面', '出一下这个视频的字幕', '来看看昨天拍的短片', '帮我给片子做字幕',
  '取消本次生成', '先不要生成视频', '我想取消生成视频', '先报个价，别生成',
];

test('a plain generation sentence is the authorization (mode generate, nothing else asked)', () => {
  for (const text of GENERATE) assert.equal(intent(text), 'generate', text);
});
test('edits, questions, cancel and quote never start a paid generation', () => {
  for (const text of NOT_GENERATE) assert.notEqual(intent(text), 'generate', text);
});
test('no app code consumes the dormant native paid-confirmation service', () => {
  const hits = [];
  const walk = dir => { for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'tests' || name === 'test') continue;
    const path = join(dir, name), st = statSync(path);
    if (st.isDirectory()) walk(path);
    else if (/\.(?:m?js|ts)$/.test(name) && /get\(\s*['"]arkNativePaidConfirmation['"]/.test(readFileSync(path, 'utf8'))) hits.push(path);
  } };
  walk(join(ROOT, 'app'));
  assert.deepEqual(hits, []);
});
test('the v7 ordinary quote card never asks for native paid confirmation', () => {
  const src = readFileSync(join(ROOT, 'app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js'), 'utf8');
  const v7 = src.slice(src.indexOf('function ordinaryQuoteCard'));
  assert.match(v7.slice(0, 1200), /requiresNativePaidConfirmation:false/);
});

for (const text of [
 '不要 拍一条宣传片','不要，拍一条宣传片','别：拍摄一部广告片','解释一下 拍一条广告片 是什么意思',
 '解释一下“拍一条广告片”是什么意思','拍一条广告片是什么意思？','拍一条广告片多少钱？',
 '做一下这个宣传片的字幕','出一条视频的字幕','出一条视频，的字幕','制作这个视频的封面',
 '给昨天拍的宣传片做字幕','先 报价，再拍一条宣传片','只询价：拍一条广告片',
 '请剪辑：拍一条广告片','拍摄的视频加字幕','把这个微电影剪短一点',
 '不要\n拍一条宣传片','Explain "make a video"','Make subtitles for this video',
]) test('UR12 adversarial no paid generation: '+text,()=>assert.notEqual(intent(text),'generate'));
for (const text of ['拍摄一部微电影','来一支MV','出一部广告片','请，拍一条宣传片','帮我拍一段15秒视频，加字幕和封面'])
 test('UR12 requested generation: '+text,()=>assert.equal(intent(text),'generate'));
test('UR12 regeneration binds the original human requirements',()=>{
 const input=exec('拍一条15秒宣传片'),events=input.agent.session.events;
 events.push({seq:3,type:'turn/start',time:3,data:{turn:2}},{seq:4,type:'user/message',time:4,data:{id:'m-2',role:'user',source:{kind:'user'},content:[{type:'text',text:'重新生成'}]}});
 const result=readArkTaskIntent(input);assert.equal(result.mode,'generate');
 assert.equal(result.source.humanMessageId,'m-2');assert.equal(readArkTaskSource(input).requirements.text,'拍一条15秒宣传片');
 assert.match(result.source.requirementsSha256,/^[a-f0-9]{64}$/);
 events[1].data.content[0].text='拍一条30秒广告片';assert.notEqual(readArkTaskIntent(input).source.requirementsSha256,result.source.requirementsSha256);
});
test('UR12 pending cards say not submitted, without suggesting a paid confirmation',()=>{
 const src=readFileSync(join(ROOT,'app/input/packages/dsh-delivery-results/lib/client.js'),'utf8');
 assert.equal(src.includes('还没有确认付费'),false);assert.equal((src.match(/还没有提交生成/g)??[]).length,2);
});

for(const text of ['请问 拍一条广告片需要什么','帮我看看 拍一条视频是否合适','做一下这个宣传片字幕','不要，make a video'])
 test('UR12 further question or edit: '+text,()=>assert.notEqual(intent(text),'generate'));

for(const text of ["Please don't make a video","Do not produce a movie"])
 test('UR12 English cancellation: '+text,()=>assert.notEqual(intent(text),'generate'));

// Owner CHECK-RESULT matrix, 28 Oct. No actual provider or product submission.
for(const text of ['不要帮我拍一条宣传片','请不要给我拍一条宣传片','别帮我来一支MV','先不要帮我出一部广告片',
 '请介绍一下：拍一条宣传片的流程','请告诉我：拍一条广告片的流程是什么'])
 test('Owner P1 no generation: '+text,()=>assert.notEqual(intent(text),'generate'));
for(const text of ['拍一条15秒宣传片','帮我拍一段15秒视频，加字幕和封面'])
 test('Owner P1 positive admission: '+text,()=>assert.equal(intent(text),'generate'));


test('Build89 Owner decision admits all original paid census requests while retaining historical deferrals',t=>{
 const cases=JSON.parse(readFileSync(new URL('./fixtures/build88-intent-cases.json',import.meta.url),'utf8'));
 const observed=[],failures=[];
 for(const [group,texts] of Object.entries(cases.supplied72))for(const text of texts){
  const actual=intent(text),expected=['must_generate','t6_positive_generate'].includes(group)?'generate':'refuse';
  const deferred=cases.deferredR69.includes(text),matches=expected==='generate'?actual==='generate':actual!=='generate';
  observed.push({group,text,expected,actual,deferredR69:deferred,matches});
  if(!matches)failures.push(text);
 }
 t.diagnostic(JSON.stringify({supplied72:observed,scopedRows:72,historicalDeferredR69:observed.filter(r=>r.deferredR69)}));
 assert.equal(observed.length,72);assert.deepEqual(failures,[]);
 for(const text of cases.deferredR69)assert.equal(intent(text),'generate','Owner semantic-generation decision supersedes this historical refusal');
 for(const group of [cases.candidate39,cases.supplement])for(const [mode,texts] of Object.entries(group))for(const text of texts)
  if(mode==='GENERATE')assert.equal(intent(text),'generate',text);else assert.notEqual(intent(text),'generate',text);
});


test('Build89 semantic paid intent: actual shared classifier uses complete human requests',t=>{
 const rows=JSON.parse(readFileSync(new URL('./fixtures/paid-semantic-admission-cases.json',import.meta.url),'utf8')).rows;
 const results=rows.map(row=>({...row,actual:intent(row.text)}));
 t.diagnostic(JSON.stringify({schema:'paid-semantic-direction.v1',layer:'readArkTaskIntent',results:results.map(r=>({id:r.id,expected:r.admit,actual:r.actual,pass:(r.actual==='generate')===r.admit}))}));
 assert.deepEqual(results.filter(r=>(r.actual==='generate')!==r.admit).map(r=>({text:r.text,expected:r.admit,actual:r.actual})),[]);
});
