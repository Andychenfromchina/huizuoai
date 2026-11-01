import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationInputV7,generationPostprocessSpec} from '../../app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
const platformCopy={douyin:{title:'一次现场判断',description:'根据这次创作内容编写的正文'},kuaishou:{title:'现场分享',description:'面向快手的独立说明'}};
const job={topic:'现场判断',prompt:{path:'prompt.txt',sha256:'a'.repeat(64)},output_dir:'output',
 settings:{ratio:'9:16',generate_audio:false},presentation:{modelSubtitles:false,titleCards:false,localSubtitles:false,localCover:false},platformCopy};
test('generation preparation binds authored platform copy and refuses unrecognized or missing fields',()=>{
 const before=JSON.stringify(job),input=preparationInputV7(job);
 assert.deepEqual(input.platformCopy,platformCopy);assert.equal(JSON.stringify(job),before);
 assert.notDeepEqual(input,preparationInputV7({...job,platformCopy:{...platformCopy,kuaishou:{...platformCopy.kuaishou,description:'改写'}}}));
 for(const value of [{},{other:{}},{douyin:{title:'缺正文'}},{kuaishou:{...platformCopy.kuaishou,lead:'抖音专属'}},null])
   assert.throws(()=>preparationInputV7({...job,platformCopy:value}));
 assert.equal(Object.hasOwn(preparationInputV7({...job,platformCopy:undefined}),'platformCopy'),false);
});
test('copy-only generation postprocess has an ordinary render target without inventing subtitles or covers',()=>{
 const spec=generationPostprocessSpec(job,[],{durationSeconds:15});
 assert.deepEqual(spec.targets,[{kind:'editing'}]);assert.equal(spec.subtitle,'DISABLED');assert.equal(spec.needsCoverAnalysis,false);
 assert.deepEqual(generationPostprocessSpec({...job,platformCopy:undefined},[],{durationSeconds:15}).targets,[]);
});
