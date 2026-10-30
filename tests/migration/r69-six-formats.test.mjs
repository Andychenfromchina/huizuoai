import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,copyFileSync,writeFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createMediaFitter} from '../../app/input/packages/dsh-ark-generation/lib/media-fit.mjs';
import {FIXTURES,ffmpegPin} from './helpers/r69-media-source.mjs';
import {imageInfo,sha,withinImageLimits,png} from './helpers/r69-media-images.mjs';
import {makePreparer,providerBinding,bindingsFor} from './helpers/r69-media-preparer.mjs';
import {buildArkPayloadV6} from '../../app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
const cases=[
 ['WebP','role-7000x2000.webp',6000,2400],
 ['AVIF','reference-800x600.avif',800,600],
 ['GIF','reference-640x480.gif',640,480],
 ['BMP','reference-480x360.bmp',480,360],
 ['TIFF','reference-1200x900.tiff',1200,900],
 ['HEIC','reference-1280x960.heic',1280,960],
 ['HEIC grid','reference-1536x1152-grid.heic',1536,1152],
 ['HEIC irot','reference-800x600-irot90.heic',600,800],
 ['WebP alpha','role-800x600-alpha.webp',800,600],
];
const dir=t=>{const p=mkdtempSync(join(tmpdir(),'r69-six-format-'));t.after(()=>rmSync(p,{recursive:true,force:true}));return p;};
function pixels(file){return execFileSync(ffmpegPin().path,['-v','error','-i',file,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{maxBuffer:128*1024*1024});}
for(const [format,file,w,h] of cases)test('R69 six formats actual decode fit prepare: '+format,async t=>{
 const input=readFileSync(join(FIXTURES,file)),before=sha(input),f=createMediaFitter({ffmpeg:ffmpegPin()});
 const fit=await f.fitImage({bytes:input,purpose:format.startsWith('WebP')?'role':'reference',subject:'image',outDir:dir(t),name:'result'});
 assert.ok(fit.fitted,format+' must be fitted, never omitted');
 const output=readFileSync(fit.fitted.path),info=imageInfo(output);
 assert.deepEqual([info.mime,info.width,info.height],['image/png',w,h]);assert.ok(withinImageLimits(info,output.length));
 assert.equal(sha(output),fit.fitted.sha256);assert.equal(fit.source.sha256,before);assert.equal(sha(input),before);
 const prep=await makePreparer();t.after(()=>rmSync(prep.root,{recursive:true,force:true}));
 const result=await prep.prepare({references:[{kind:'image',path:prep.write(file,input)}]});
 assert.equal(result.job.references.length,1,'valid image must survive normal preparation');
 const ref=result.job.references[0];assert.equal(ref.sha256,fit.fitted.sha256);
 assert.equal(result.job.media_fit.items[0].source.sha256,before);assert.equal(sha(readFileSync(join(prep.root,file))),before);
 assert.ok(Buffer.byteLength(JSON.stringify(buildArkPayloadV6({job:result.job,providerBinding:providerBinding(),
  prompt:result.prompt,lockedDialogueBytes:result.locked,bindings:bindingsFor()})))<64*1024*1024);
 if(format==='WebP alpha'){
  const b=pixels(fit.fitted.path),at=(x,y)=>[...b.subarray((y*w+x)*3,(y*w+x)*3+3)];
  assert.deepEqual(at(100,300),[255,255,255]);assert.deepEqual(at(600,300),[255,0,0]);
 }
 if(format==='HEIC irot'){
  const b=pixels(fit.fitted.path),at=(x,y)=>[...b.subarray((y*w+x)*3,(y*w+x)*3+3)];
  const red=([r,g,b])=>r>200&&g<60&&b<60,green=([r,g,b])=>g>120&&r<60&&b<60,blue=([r,g,b])=>b>200&&r<60&&g<60;
  assert.ok(red(at(590,10))&&green(at(10,10))&&blue(at(10,790)),'rotation must be clockwise');
 }
 t.diagnostic(JSON.stringify({format,entry:'createMediaFitter -> createGenerationPreparer -> buildArkPayloadV6',
  sourceSha256:before,outputSha256:fit.fitted.sha256,width:w,height:h,bytes:output.length,omitted:false,providerCalls:0}));
});
test('R69 fitter cancellation and changed ffmpeg pin stop before another native execution',async t=>{
 const out=dir(t),native=join(out,'ffmpeg'),pin=ffmpegPin();copyFileSync(pin.path,native);
 const f=createMediaFitter({ffmpeg:{...pin,path:native}}),bytes=readFileSync(join(FIXTURES,'reference-jpeg-named.png'));
 await f.fitImage({bytes,purpose:'reference',outDir:out,name:'first'});
 writeFileSync(native,Buffer.from('replaced'));
 await assert.rejects(f.fitImage({bytes,purpose:'reference',outDir:out,name:'second'}),e=>e.code==='MEDIA_FITTER_UNAVAILABLE');
 const abort=new AbortController();abort.abort(Error('cancelled'));
 await assert.rejects(createMediaFitter({ffmpeg:pin}).fitImage({bytes,purpose:'reference',outDir:out,name:'cancelled',signal:abort.signal}),/cancelled/);
});

test('R69 grid HEIC retains primary detail and rejects a same-size upscaled tile or thumbnail',async t=>{
 const file=join(FIXTURES,'reference-1536x1152-grid.heic'),input=readFileSync(file),out=dir(t);
 const fit=await createMediaFitter({ffmpeg:ffmpegPin()}).fitImage({bytes:input,purpose:'reference',outDir:out,name:'grid'});
 const full=pixels(fit.fitted.path);
 const thumbnail=execFileSync(ffmpegPin().path,['-v','error','-i',fit.fitted.path,
  '-vf','scale=96:72,scale=1536:1152','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{maxBuffer:16*1024*1024});
 const firstTile=execFileSync(ffmpegPin().path,['-v','error','-i',file,
  '-vf','scale=1536:1152','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{maxBuffer:16*1024*1024});
 assert.equal(full.length,1536*1152*3);
 for(const counterfeit of [thumbnail,firstTile]){
  assert.equal(counterfeit.length,full.length);
  let differing=0;for(let i=0;i<full.length;i++)if(Math.abs(full[i]-counterfeit[i])>20)differing++;
  assert.ok(differing/full.length>0.05,'a same-size upscaled thumbnail/tile is not the full primary image');
 }

});
test('R69 WebP role survives real preparation with its own non-null image binding',async t=>{
 const bytes=readFileSync(join(FIXTURES,'role-7000x2000.webp'));
 const prep=await makePreparer({roleImage:{bytes,mimeType:'image/webp'}});t.after(()=>rmSync(prep.root,{recursive:true,force:true}));
 const result=await prep.prepare(),role=result.job.characters[0],item=result.job.media_fit.items.find(x=>x.subject==='character:role-dachen');
 assert.equal(role.image.kind,'local_reference_image');assert.equal(role.image.source_sha256,sha(bytes));
 assert.equal(role.image.reference_sha256,item.fitted.sha256);assert.equal(item.omitted,undefined);
 assert.ok(withinImageLimits(imageInfo(readFileSync(join(result.freeze,item.fitted.path))),item.fitted.bytes));
});
test('R69 normal assembler carries the exact generated ImageIO decoder and rejects collisions',async t=>{
 const {copyImageDecoder}=await import('../../tools/assemble-resources.mjs');
 const {imageDecoderBinding:pin}=await import('../../app/input/packages/dsh-media-runtime-darwin-arm64/image-decoder-binding.mjs');
 const entry=realpathSync(dir(t)),row=copyImageDecoder(entry),file=join(entry,row.path);
 assert.equal(row.sha256,pin.sha256);assert.equal(sha(readFileSync(file)),pin.sha256);
 const input=join(FIXTURES,'reference-1536x1152-grid.heic'),output=join(dir(t),'decoded.png');
 const facts=JSON.parse(execFileSync(file,[input,output],{encoding:'utf8'}));
 assert.deepEqual([facts.width,facts.height],[1536,1152]);
 writeFileSync(file,Buffer.from('changed'));
 assert.throws(()=>copyImageDecoder(entry),/collision/);
});

test('R69 complex 7000px PNG keeps the original pixels until fitting and records byte-budget shrinking',async t=>{
 const out=dir(t),bytes=png(7000,7000),sourceSha=sha(bytes);
 const result=await createMediaFitter({ffmpeg:ffmpegPin()}).fitImage({bytes,purpose:'reference',outDir:out,name:'budget'});
 assert.deepEqual([result.source.width,result.source.height],[7000,7000]);
 assert.equal(sha(bytes),sourceSha);assert.equal(result.source.sha256,sourceSha);
 assert.ok(result.actions.includes('scale:6000x6000'));
 assert.ok(result.actions.some(x=>x.startsWith('shrink:')));
 assert.ok(result.fitted.bytes<=29_000_000&&Math.max(result.fitted.width,result.fitted.height)<=6000);
 assert.equal(sha(readFileSync(result.fitted.path)),result.fitted.sha256);
});


test('R69 ImageIO decoder matches the existing macOS 13 deployment target',async()=>{
 const {imageDecoderBinding:binding}=await import('../../app/input/packages/dsh-media-runtime-darwin-arm64/image-decoder-binding.mjs');
 const body=readFileSync(new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/bin/huizuo-image-decode',import.meta.url));
 assert.equal(body.readUInt32LE(0),0xfeedfacf);assert.equal(body.readUInt32LE(4),0x0100000c);
 let offset=32,minOS;
 for(let i=0;i<body.readUInt32LE(16);i++){
  const command=body.readUInt32LE(offset),size=body.readUInt32LE(offset+4);
  assert.ok(size>=8&&offset+size<=body.length);
  if(command===0x32){assert.equal(body.readUInt32LE(offset+8),1);minOS=body.readUInt32LE(offset+12);}
  offset+=size;
 }
 assert.equal(minOS,0x000d0000,'actual LC_BUILD_VERSION must target macOS 13.0');
 assert.equal(binding.minimumMacOS,'13.0');
 assert.equal(binding.bytes,body.length);assert.equal(binding.sha256,sha(body));
});
