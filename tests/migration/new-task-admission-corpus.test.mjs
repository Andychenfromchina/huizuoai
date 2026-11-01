// Build89: new-task admission measured in both directions on one labeled corpus (owner rule 28 Oct: one member sentence
// is the authority; strict refusals stay for money, posting and ownership). Offline original paid-gate/session fixture.
// A T6 or live finding adds sentences to fixtures/new-task-admission-corpus.json (admit and refuse) before its fix lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// Reuse the original UR-12 offline session shape and its existing atomic-write resolution.
// Production supplies its actual current exec/session; no synthetic text or authorization is passed there.
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 if(specifier==='@deepseek-ai/dsh-session-query')return {url:new URL('../../core/packages/session-query/session-query/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const { readArkTaskIntent } = await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const { newTaskIntent: admission } = await import(new URL('../../app/agent-host/lib/same-task.mjs', import.meta.url));
const exec = text => ({agent:{session:{header:{id:'session-1'},events:[
 {seq:1,type:'turn/start',time:1,data:{turn:1}},
 {seq:2,type:'user/message',time:2,data:{id:'m-1',role:'user',source:{kind:'user'},content:[{type:'text',text}]}}
]}}});
const paidObservations=new Map();
const newTaskIntent = (text, {tool}={}) => admission(text,{tool,readGenerationIntent:()=>{
 try{const result=readArkTaskIntent(exec(text));paidObservations.set(text,result.mode);return result;}catch(error){paidObservations.set(text,error.code);throw error;}
}});

test('one sentence keeps production and its connected publishing clauses', async()=>{
 const {isHumanPublishTask}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
 for(const connector of ['并','并且','然后','随后','同时','接着','之后','最后']){
  for(const [tool,action] of [['seedance_generate','生成15秒竖屏视频'],['produce_video','把这个视频剪好']]){
   const text=action+'，'+connector+'发到抖音和快手';
   assert.equal(newTaskIntent(text,{tool}),true,text);
   assert.equal(isHumanPublishTask(text),true,text);
  }
 }
 for(const text of ['只剪辑，不发布','生成视频，先不要发布','把文案改成“发布到抖音”','解释如何生成视频然后发布到抖音','如果效果好，然后发布到抖音'])
  assert.equal(isHumanPublishTask(text),false,text);
});

const corpus = JSON.parse(readFileSync(new URL('./fixtures/new-task-admission-corpus.json', import.meta.url), 'utf8'));
const census = JSON.parse(readFileSync(new URL('./fixtures/build88-intent-cases.json', import.meta.url), 'utf8'));

for (const group of corpus.groups) test(`admission corpus: ${group.id} (${group.expected})`, () => {
  const wrong = [];
  for (const text of group.texts) for (const tool of group.tools)
    if (newTaskIntent(text, { tool }) !== (group.expected === 'admit')) wrong.push(`${tool} | ${text}`);
  for(const tool of group.tools)console.log(JSON.stringify({schema:'admission-direction.v1',group:group.id,tool,expected:group.expected,total:group.texts.length,passed:group.texts.length-wrong.filter(s=>s.startsWith(tool+' | ')).length}));
  if(wrong.length)console.log(JSON.stringify({schema:'admission-failures.v1',group:group.id,wrong,paidGate:[...paidObservations].filter(([text])=>group.texts.includes(text))}));
  assert.deepEqual(wrong, [], group.source);
});

// The Owner semantic-generation decision now includes the three historically deferred requests.
test('admission corpus: generation agrees with the Build88 paid-gate census', () => {
  const wrong = [];
  const rows = [...Object.entries(census.supplied72).flatMap(([g, texts]) => texts.map(t => [t, ['must_generate', 't6_positive_generate'].includes(g)])),
    ...['candidate39', 'supplement'].flatMap(k => Object.entries(census[k]).flatMap(([m, texts]) => texts.map(t => [t, m === 'GENERATE'])))];
  for (const [text, admit] of rows) if (newTaskIntent(text, { tool: 'seedance_generate' }) !== admit) wrong.push(text);
  if(wrong.length)console.log(JSON.stringify({schema:'admission-census-failures.v1',wrong,paidGate:wrong.map(text=>{try{return [text,readArkTaskIntent(exec(text)).mode];}catch(error){return [text,error.code];}})}));
  assert.deepEqual(wrong, []);
});

test('admission corpus: member-supplied title text never grants or revokes authority (T6 RR04)', () => {
  for (const title of ['只有热爱', '客户说', '如果你愿意', '先别走'])
    for (const quoted of [false, true])
      assert.equal(newTaskIntent('把 /materials/b.mp4 剪短一点，标题用' + (quoted ? '《' + title + '》' : title), { tool: 'produce_video' }), true, title);
});
