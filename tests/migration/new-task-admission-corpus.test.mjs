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
