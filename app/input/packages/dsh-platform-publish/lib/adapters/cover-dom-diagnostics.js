// Round 6 (B2): the platform CSS of these in-page reads comes from the selector
// maps, read in the page as __sel.css(target) (bound with the platform's map).
// The functions are bound when this module loads, to the maps shipped with the
// app: this module is shared and never carried in an adapter bundle.
import { selectorRuntimeFor } from './selector-map.js';

// Read-only, bounded structure inventory. Never serializes content, URLs or file names.
// Runs on Douyin and Kuaishou: both maps hold compose.cover_dom_controls with the same CSS.
function readCoverDomDiagnosticsInPage() {
  const controlsCss=__sel.css('cover_dom_controls').join(','); // eslint-disable-line no-undef -- Round 6 (B2): from the map
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const shape=n=>({tag:n.tagName,classes:String(n.className||'').split(/\s+/).filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8),
    image_count:n.querySelectorAll('img').length,video_count:n.querySelectorAll('video').length,file_input_count:n.querySelectorAll('input[type="file"]').length});
  const ancestors=n=>{const a=[];for(let p=n.parentElement;p&&a.length<4;p=p.parentElement)a.push(shape(p));return a;};
  const labels=['重选封面','完成','确认','去编辑','上传封面','上传图片','封面截取','本地上传','封面设置','竖封面3:4','横封面4:3','发布','发表','发布作品','立即发布'];
  const controls=Array.from(document.querySelectorAll(controlsCss)).filter(n=>visible(n)&&labels.includes(String(n.innerText||n.textContent||n.value||'').replace(/\s+/g,'')));
  const inputs=Array.from(document.querySelectorAll('input[type="file"]'));
  return {controls_count:controls.length,inputs_count:inputs.length,truncated:controls.length>20||inputs.length>12,
    controls:controls.slice(0,20).map(n=>({...shape(n),label:String(n.innerText||n.textContent||n.value||'').replace(/\s+/g,''),ancestors:ancestors(n)})),
    inputs:inputs.slice(0,12).map(n=>({...shape(n),accept:String(n.getAttribute('accept')||''),visible:visible(n),disabled:n.disabled===true,
      selected_count:n.files?.length??0,ancestors:ancestors(n)}))};
}
const COVER_DOM_DIAGNOSTICS = Object.freeze({
  douyin: selectorRuntimeFor('douyin').bind('compose', readCoverDomDiagnosticsInPage),
  kuaishou: selectorRuntimeFor('kuaishou').bind('compose', readCoverDomDiagnosticsInPage),
});
/** The cover DOM inventory bound to one platform's map: page.evaluate(readCoverDomDiagnosticsFor('douyin')). */
export function readCoverDomDiagnosticsFor(platform) {
  if (!Object.hasOwn(COVER_DOM_DIAGNOSTICS, platform)) throw new Error(`no cover DOM diagnostics for ${platform}`);
  return COVER_DOM_DIAGNOSTICS[platform];
}

// Review fix: signed adapter bundles built from earlier sources import this name from the
// installed (shared) module. Douyin and Kuaishou map this target to the same CSS.
export const readCoverDomDiagnostics = readCoverDomDiagnosticsFor('douyin');

export function sanitizeCoverDomDiagnostics(raw) {
  const num=v=>Number.isSafeInteger(v)&&v>=0&&v<=100000?v:null;
  const shape=x=>({tag:/^[A-Z]{1,20}$/.test(x?.tag??'')?x.tag:null,
    classes:Array.isArray(x?.classes)?x.classes.filter(v=>typeof v==='string'&&/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8):[],
    ...Object.fromEntries(['image_count','video_count','file_input_count'].map(k=>[k,num(x?.[k])]))});
  const ancestors=x=>Array.isArray(x?.ancestors)?x.ancestors.slice(0,4).map(shape):[];
  const labels=['重选封面','完成','确认','去编辑','上传封面','上传图片','封面截取','本地上传','封面设置','竖封面3:4','横封面4:3','发布','发表','发布作品','立即发布'];
  return {controls_count:num(raw?.controls_count),inputs_count:num(raw?.inputs_count),truncated:raw?.truncated===true,
    controls:Array.isArray(raw?.controls)?raw.controls.slice(0,20).map(x=>({...shape(x),label:labels.includes(x.label)?x.label:null,ancestors:ancestors(x)})):[],
    inputs:Array.isArray(raw?.inputs)?raw.inputs.slice(0,12).map(x=>({...shape(x),
      accept:typeof x.accept==='string'&&x.accept.length<=240&&/^(?:(?:image|video)\/(?:\*|[a-z0-9.+-]+)|\.[a-z0-9]+|[\s,])*$/i.test(x.accept)?x.accept:null,
      visible:x.visible===true,disabled:x.disabled===true,selected_count:num(x.selected_count),ancestors:ancestors(x)})):[]};
}

// Diagnostics only: recover evidence from an already displayed local image (Kuaishou cover cutter).
async function readUploadedCoverPixelsInPage({expectedSize,expectedSha256,referenceDataUrl,candidateIndex=null,rawCanvasOnly=false}={}) {
  const out={status:'UNAVAILABLE',main_count:0,image_count:0,width:null,height:null,source_kind:null,checked:false,exact:false,candidates:[],publication_or_retry_permission:false};
  if(location.origin!=='https://cp.kuaishou.com'||location.pathname!=='/article/publish/video')return out;
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const css=name=>__sel.css(name).join(','); // eslint-disable-line no-undef -- Round 6 (B2): from the map
  const mains=Array.from(document.querySelectorAll(css('cover_cutter_main'))).filter(n=>visible(n)&&['确认','去编辑'].every(label=>
    Array.from(n.querySelectorAll('button')).filter(b=>visible(b)&&String(b.innerText||'').trim()===label).length===1));
  out.main_count=mains.length;if(mains.length!==1){out.status='MAIN_NOT_UNIQUE';return out;}
  const main=mains[0],images=Array.from(main.querySelectorAll(rawCanvasOnly?css('cover_cutter_raw_canvas'):'img,canvas')).filter(n=>visible(n)&&
    (n.tagName==='CANVAS'?n.width:n.naturalWidth)>=64&&(n.tagName==='CANVAS'?n.height:n.naturalHeight)>=64);
  if(rawCanvasOnly&&(candidateIndex!==null||images.length!==1||images[0].className.includes('_cutter-masks_'))){out.status='RAW_CANVAS_NOT_UNIQUE';out.image_count=images.length;return out;}
  out.image_count=images.length;
  if(images.length!==1&&candidateIndex===null){
    out.status='IMAGE_NOT_UNIQUE';
    out.candidates=images.slice(0,4).map(n=>({tag:n.tagName,width:n.tagName==='CANVAS'?n.width:n.naturalWidth,height:n.tagName==='CANVAS'?n.height:n.naturalHeight,
      classes:String(n.className||'').split(/\s+/).filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8),
      parent_classes:String(n.parentElement?.className||'').split(/\s+/).filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8)}));
    if(images.length<=4)for(let i=0;i<images.length;i++){
      const proof=await readUploadedCoverPixelsInPage({expectedSize,expectedSha256,referenceDataUrl,candidateIndex:i});
      Object.assign(out.candidates[i],{status:proof.status,source_kind:proof.source_kind,checked:proof.checked,exact:proof.exact});
    }
    return out;
  }
  if(candidateIndex!==null&&(!Number.isSafeInteger(candidateIndex)||candidateIndex<0||candidateIndex>=images.length||images.length>4))return out;
  const image=images[candidateIndex??0],canvas=image.tagName==='CANVAS',src=String(image.currentSrc||image.src||''),width=canvas?image.width:image.naturalWidth,height=canvas?image.height:image.naturalHeight;
  out.width=width;out.height=height;out.source_kind=canvas?'CANVAS':src.startsWith('data:')?'DATA':src.startsWith('blob:')?'BLOB':src.startsWith('https:')?'REMOTE':'OTHER';
  if((!canvas&&!image.complete)||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width*height>16777216)return out;
  if(!Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>8388608||!/^[a-f0-9]{64}$/.test(expectedSha256??'')||
    typeof referenceDataUrl!=='string'||referenceDataUrl.length>12000000||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(referenceDataUrl))return out;
  try{
    const raw=atob(referenceDataUrl.split(',')[1]),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    if(bytes.length!==expectedSize||hash!==expectedSha256){out.status='REFERENCE_DRIFT';return out;}
    const reference=new Image();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('timeout')),2000);reference.onload=()=>{clearTimeout(timer);resolve();};reference.onerror=()=>{clearTimeout(timer);reject(Error('decode'));};reference.src=referenceDataUrl;});
    if(reference.naturalWidth*reference.naturalHeight>16777216||reference.naturalWidth*height!==reference.naturalHeight*width){out.status='ASPECT_MISMATCH';return out;}
    const pixels=(img,quality)=>{const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d');ctx.imageSmoothingEnabled=quality!=='nearest';if(quality!=='nearest')ctx.imageSmoothingQuality=quality;ctx.drawImage(img,0,0,width,height);return ctx.getImageData(0,0,width,height).data;};
    // Read only pixels already decoded in this page. Never fetch/reload src or
    // change crossOrigin to evade a tainted-canvas restriction.
    const actual=pixels(image,'high');out.checked=true;
    for(const quality of ['low','medium','high','nearest']){const expected=pixels(reference,quality);if(actual.length===expected.length&&actual.every((v,i)=>v===expected[i])){out.exact=true;break;}}
    if(!visible(main)||!visible(image)||!main.contains(image)||String(image.currentSrc||image.src||'')!==src||
      (canvas&&(image.width!==width||image.height!==height))){out.status='IMAGE_DRIFT';out.exact=false;}
    else out.status=out.exact?'EXACT_PIXELS':'PIXELS_DIFFER';
  }catch{out.status='PIXEL_READ_FAILED';out.exact=false;}
  return out;
}
export const readUploadedCoverPixels = selectorRuntimeFor('kuaishou').bind('cover_editor', readUploadedCoverPixelsInPage);

// Remote URLs are inventoried but never fetched, and no image pixels leave the page (Kuaishou cover editor).
async function readLocalCoverByteDiagnosticsInPage({expectedSize,expectedSha256,referenceDataUrl=null}={}) {
  const result={candidate_count:0,local_candidate_count:0,matched_count:0,read_count:0,pixel_checked_count:0,pixel_exact_count:0,pixel_reasons:[],reasons:[],publication_or_retry_permission:false};
  if(!Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>8388608||!/^[a-f0-9]{64}$/.test(expectedSha256??''))return result;
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const regions=Array.from(document.querySelectorAll(__sel.css('cover_local_image_regions').join(','))).filter(visible); // eslint-disable-line no-undef -- Round 6 (B2): from the map
  const images=[...new Set(regions.flatMap(n=>Array.from(n.querySelectorAll('img'))))].filter(visible);
  const unique=new Map();for(const image of images){const src=String(image.currentSrc||image.src||'');if(!unique.has(src))unique.set(src,image);}
  result.candidate_count=unique.size;
  const locals=[...unique].filter(([src])=>{try{const u=new URL(src);return u.protocol==='blob:'&&u.origin===location.origin||/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(src);}catch{return false;}});
  result.local_candidate_count=locals.length;
  if(locals.length>4){result.reasons.push('TOO_MANY_LOCAL_IMAGES');return result;}
  let reference=null;
  if(typeof referenceDataUrl==='string'&&referenceDataUrl.length<=12000000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(referenceDataUrl)) {
    try{
      const binary=atob(referenceDataUrl.slice(referenceDataUrl.indexOf(',')+1)),refBytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
      const refSha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',refBytes)),n=>n.toString(16).padStart(2,'0')).join('');
      if(refBytes.length===expectedSize&&refSha===expectedSha256){
        const candidate=new Image();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('timeout')),2000);
          candidate.onload=()=>{clearTimeout(timer);resolve();};candidate.onerror=()=>{clearTimeout(timer);reject(Error('decode'));};candidate.src=referenceDataUrl;});
        if(candidate.naturalWidth*candidate.naturalHeight<=16777216)reference=candidate;
      }
    }catch{}
  }
  for(const [src,image]of locals){
    if(reference) {
      try{
        const width=image.naturalWidth,height=image.naturalHeight;
        if(width>0&&height>0&&width*height<=2097152&&reference.naturalWidth*height===reference.naturalHeight*width){
          const pixels=(img,quality)=>{const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
            const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=quality!=='nearest';if(quality!=='nearest')ctx.imageSmoothingQuality=quality;
            ctx.drawImage(img,0,0,width,height);return ctx.getImageData(0,0,width,height).data;};
          const actual=pixels(image,'high');let exact=false;result.pixel_checked_count++;
          for(const quality of ['low','medium','high','nearest']){const expected=pixels(reference,quality);
            if(actual.length===expected.length&&actual.every((v,i)=>v===expected[i])){exact=true;break;}}
          if(!image.isConnected||String(image.currentSrc||image.src||'')!==src)result.pixel_reasons.push('IMAGE_DRIFT');
          else if(exact){result.pixel_exact_count++;result.pixel_reasons.push('EXACT_RESAMPLED_PIXELS');}
          else result.pixel_reasons.push('PIXELS_DIFFER');
        }else result.pixel_reasons.push('ASPECT_OR_SIZE_MISMATCH');
      }catch{result.pixel_reasons.push('PIXEL_READ_FAILED');}
    }
    let bytes;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),2000);
    try{
      if(src.startsWith('data:')){
        const b64=src.slice(src.indexOf(',')+1),size=b64.length*3/4-(b64.endsWith('==')?2:b64.endsWith('=')?1:0);
        if(size!==expectedSize){result.reasons.push('SIZE_MISMATCH');continue;}
        bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
      }else{
        const response=await fetch(src,{signal:controller.signal,credentials:'omit',redirect:'error'});
        if(!response.ok||!response.body){result.reasons.push('READ_FAILED');continue;}
        const reader=response.body.getReader(),chunks=[];let size=0;
        for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>expectedSize){await reader.cancel();break;}chunks.push(part.value);}
        if(size!==expectedSize){result.reasons.push('SIZE_MISMATCH');continue;}
        bytes=new Uint8Array(size);let at=0;for(const part of chunks){bytes.set(part,at);at+=part.byteLength;}
      }
      result.read_count++;
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      if(!image.isConnected||String(image.currentSrc||image.src||'')!==src||!regions.some(n=>n.contains(image))){result.reasons.push('IMAGE_DRIFT');continue;}
      if(digest===expectedSha256){result.matched_count++;result.reasons.push('SOURCE_BYTES_MATCHED');}else result.reasons.push('SHA_MISMATCH');
    }catch{result.reasons.push('READ_FAILED');}finally{clearTimeout(timer);}
  }
  return result;
}
export const readLocalCoverByteDiagnostics = selectorRuntimeFor('kuaishou').bind('cover_editor', readLocalCoverByteDiagnosticsInPage);
