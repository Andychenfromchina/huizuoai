import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {compileDialoguePlan} from '../../core/packages/settings/video-settings/src/dialogue.ts';
const context={task:{sessionId:'s',taskId:'t'},operationId:'op',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64)};
const cases=[
 ['三家','商家','COMMON_WORD',true],['都在','总在','COMMON_WORD',true],
 ['乾隆','干隆','PROTECTED_ENTITY',false],['大臣','大陈','PROTECTED_ENTITY',false],
 ['管辙','东莞','PROTECTED_ENTITY',false],['五块','无块','AMOUNT',false],
 ['三家','商家','UNCERTAIN',false],['三家','商家',undefined,false],
 ['不行','可行','COMMON_WORD',false],['可行','不行','COMMON_WORD',false],
 ['五块','六块','COMMON_WORD',false],['商家','三家','COMMON_WORD',false],
 ['赚钱','赚了钱','COMMON_WORD',false],['都在','Earn','COMMON_WORD',false],
 ['今年能赚','今年能赚','COMMON_WORD',false],['A字','B字','COMMON_WORD',false],
];
function fixture(rows){
 const words=rows.map(([text],i)=>({text,startSeconds:i,endSeconds:i+1}));
 const dialogue={...structuredClone(context),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',
  sentences:[{firstWordIndex:0,lastWordIndex:words.length-1}],corrections:rows.map(([originalText,text,scope],wordIndex)=>({wordIndex,originalText,text,
   evidence:{kind:'CONTEXT_ONLY',note:'主模型根据完整原文判断；未声称听音或用户确认',...(scope?{context:scope}:{})}}))};
 return {words,dialogue};
}
test('context corrections apply only explicitly classified common words within the structural guard',()=>{
 for(const row of cases){const f=fixture([row]),before=JSON.stringify(f);
  assert.deepEqual(compileDialoguePlan(f.dialogue,context,f.words),row[3]?[{wordIndex:0,text:row[1]}]:[],row.join(' / '));
  assert.equal(JSON.stringify(f),before,'raw words, times and evidence remain unchanged');
 }
});
test('more than eight contextual proposals apply none, including valid common words',()=>{
 const f=fixture(Array.from({length:9},()=>cases[0]));
 assert.deepEqual(compileDialoguePlan(f.dialogue,context,f.words),[]);
 f.dialogue.contextProposalCount=1;
 assert.throws(()=>compileDialoguePlan(f.dialogue,context,f.words),{code:'DIALOGUE_PLAN_INVALID'});
});
test('an explicit revision retains the original rejected context budget through the actual Engine rebase and Python reader',async()=>{
 const f=fixture(Array.from({length:9},()=>cases[0]));
 const source=readFileSync(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('    let dialoguePlan = revisionPlan && input.snapshot.dialoguePlan');
 const end=source.indexOf('    if (!Array.isArray(targets)',start);
 assert.ok(start>0&&end>start);
 const body=stripTypeScriptTypes(source.slice(start,end),{mode:'strip'});
 const run=new Function('return async function(revisionPlan,input,clone,request,content,subtitleRevision,access){'+body+';return dialoguePlan;}')();
 const ranges=[{startSeconds:0,endSeconds:9}],content={transcripts:[{path:'/transcript.json',sha256:'c'.repeat(64)}],wav:{path:'/audio.wav',sha256:context.wavSha256}};
 const original={attemptId:'a',ranges,reason:'whole words',dialogue:f.dialogue};
 const revision={replacements:[{wordIndex:0,text:'商家'}]};
 const plan=await run.call({readTranscriptWords:async()=>({words:f.words})},{},{snapshot:{dialoguePlan:original}},structuredClone,{operationId:'revision-op'},content,revision,async()=>{});
 assert.deepEqual(original.dialogue,f.dialogue,'saved original audit is unchanged');
 const script=`import sys,json,hashlib
sys.path.insert(0,sys.argv[1]);from dialogue_plan import validate_dialogue_plan
v=json.load(sys.stdin);content=v['content'];plan=v['plan'];d=plan['dialogue']
plan['transcriptSha256']=hashlib.sha256(json.dumps({'transcriptRefs':content['transcripts'],'wav':content['wav']},sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
r={'mode':'final','source':{'sha256':d['sourceSha256']},'content':content,'editing':{'selection':{'mode':'keep-words','ranges':plan['ranges']}},'snapshot':{'sessionId':'s','taskId':'t','operationId':'revision-op','dialoguePlan':plan},'subtitleRevision':v['revision']}
assert validate_dialogue_plan(r,v['words'])==d
print('valid explicit revision; old context remains unapplied')`;
 const p=spawnSync('/usr/bin/python3',['-I','-B','-c',script,fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url))],{input:JSON.stringify({plan,content,revision,words:f.words.map(w=>({word:w.text,start:w.startSeconds,end:w.endSeconds}))}),encoding:'utf8'});
 assert.equal(p.status,0,p.stderr);
});
test('Python validates the same applied revision, original evidence and protected decisions as the actual TS compiler',()=>{
 const input=cases.map(row=>{
  const f=fixture([row]),replacements=compileDialoguePlan(f.dialogue,context,f.words);
  const content={transcripts:[{path:'/transcript.json',sha256:'c'.repeat(64)}],wav:{path:'/audio.wav',sha256:context.wavSha256}};
  const refs={transcriptRefs:content.transcripts,wav:content.wav};
  const transcriptSha256=createHash('sha256').update(JSON.stringify(refs)).digest('hex');
  // Python uses canonical key order for this precise content identity.
  return {dialogue:f.dialogue,words:f.words.map(w=>({word:w.text,start:w.startSeconds,end:w.endSeconds})),content,replacements,transcriptSha256};
 });
 const script=`import sys,json,hashlib
sys.path.insert(0,sys.argv[1]);from dialogue_plan import validate_dialogue_plan
out=[]
for f in json.loads(sys.stdin.read()):
 d=f['dialogue'];content=f['content'];ranges=[{'startSeconds':0,'endSeconds':1}]
 digest=hashlib.sha256(json.dumps({'transcriptRefs':content['transcripts'],'wav':content['wav']},sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
 request={'mode':'final','source':{'sha256':d['sourceSha256']},'content':content,'editing':{'selection':{'mode':'keep-words','ranges':ranges}},'snapshot':{'sessionId':'s','taskId':'t','operationId':'op','dialoguePlan':{'attemptId':'a','transcriptSha256':digest,'ranges':ranges,'reason':'whole word','dialogue':d}}}
 if f['replacements']:request['subtitleRevision']={'replacements':f['replacements']}
 before=json.dumps(f,sort_keys=True);assert validate_dialogue_plan(request,f['words'])==d;assert json.dumps(f,sort_keys=True)==before
 request['subtitleRevision']={'replacements':[{'wordIndex':0,'text':'伪造'}]}
 try:validate_dialogue_plan(request,f['words']);raise AssertionError('forged applied revision accepted')
 except ValueError as e:assert str(e)=='DIALOGUE_PLAN_INVALID'
 out.append(True)
print(json.dumps(out))`;
 const p=spawnSync('/usr/bin/python3',['-I','-B','-c',script,fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url))],{input:JSON.stringify(input),encoding:'utf8'});
 assert.equal(p.status,0,p.stderr);assert.deepEqual(JSON.parse(p.stdout),cases.map(()=>true));
});
