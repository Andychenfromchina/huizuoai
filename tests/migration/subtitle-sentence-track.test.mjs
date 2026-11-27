import test from 'node:test';
import assert from 'node:assert/strict';
import {videoWorksRequest} from '../../packages/settings/video-settings/src/remote-codecs.ts';
import * as dialogue from '../../packages/settings/video-settings/src/dialogue.ts';

const req={action:'reviseSubtitle',ownerEpoch:'epoch',workId:'work',version:5,operationId:'edit-cues'};
const edits=[{wordIndex:0,endWordIndex:3,text:'剪辑视频、发布视频'},{wordIndex:4,endWordIndex:5,text:'运营视频号跟抖音号'}];
test('the works wire accepts sentence edits and deleting a row without accepting ambiguous mixed edits',()=>{
  for(const replacements of [edits,[{...edits[0],text:''}],[{wordIndex:0,text:'剪辑'}]])
    assert.equal(videoWorksRequest.safeParse({...req,replacements}).success,true);
  for(const replacements of [[{...edits[0],endWordIndex:-1}],[edits[0],{wordIndex:1,text:'词'}],[edits[0],{...edits[1],wordIndex:2}]])
    assert.equal(videoWorksRequest.safeParse({...req,replacements}).success,false);
});

test('rebalance three original sentences, retain word times and untouched punctuation, then allow deletion',()=>{
  const cuts=[6.853,7.3,7.9,8.833,9.2,9.633,10.893,12.233];
  const words=['剪辑','视频','发布','视频','运营','视频号跟抖音号','下一句'].map((word,i)=>({word,start:cuts[i],end:cuts[i+1]}));
  const indices=[3,4,5,6,7,11,12];
  const cues=[[0,2,'剪辑、视频、发布'],[3,4,'视频、运营'],[5,5,'视频号跟抖音号'],[6,6,'下一句！']].map(([a,b,text])=>({
    text:words.slice(a,b+1).map(w=>w.word).join(''),start:cuts[a],end:cuts[b+1],display:{text,sourceIndices:indices.slice(a,b+1)}}));
  const revised=dialogue.projectSubtitleCueEdits(cues,words,indices,edits,12);
  assert.deepEqual(revised.map(c=>[c.start,c.end,c.display.text]),[[6.853,9.2,edits[0].text],[9.2,10.893,edits[1].text],[10.893,12.233,'下一句！']]);
  assert.deepEqual(revised.flatMap(c=>c.display.sourceIndices),indices);
  const dropped=dialogue.projectSubtitleCueEdits(revised,words,indices,[{wordIndex:4,endWordIndex:5,text:''}],12);
  assert.deepEqual(dropped.map(c=>c.display.text),[edits[0].text,'','下一句！']);
  assert.throws(()=>dialogue.projectSubtitleCueEdits(cues,words,indices,[{wordIndex:1,endWordIndex:1,text:'破坏旧行'}],12));
  assert.throws(()=>dialogue.projectSubtitleCueEdits(cues,words,indices,[{...edits[0],text:'长'.repeat(13)},edits[1]],12));
  assert.deepEqual(cues.map(c=>c.display.text),['剪辑、视频、发布','视频、运营','视频号跟抖音号','下一句！']);
});

test('legacy word correction preserves a hand-edited line when word positions still agree',async()=>{
 const {reconcileSubtitleCueWords}=await import('../../packages/settings/video-settings/src/selection-plan-contract.js');
 const words=['剪','辑、视','频、发','布','视','频、','运','营'];
 const lines=[{wordIndex:0,endWordIndex:5,text:'剪辑视频、发布视频'},{wordIndex:6,endWordIndex:7,text:'原句重写'}];
 const corrections=[{wordIndex:0,text:'编'},{wordIndex:6,text:'经'},{wordIndex:7,text:'营'}];
 assert.deepEqual(reconcileSubtitleCueWords(lines,corrections,words).map(c=>c.text),['编辑视频、发布视频','经营']);
 assert.throws(()=>reconcileSubtitleCueWords(lines,[{wordIndex:6,text:'经'}],words),{code:'SUBTITLE_SENTENCE_REVISION_REQUIRED'});
});
