/** Local readiness on existing settings bindings; only last results are saved, never provider dispatch. */
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join,resolve,dirname} from 'node:path';
import {isIP} from 'node:net';
import {symbols} from '@deepseek-ai/cordis';
import {matchCharacterSelector} from './input/packages/dsh-character-settings/lib/role-store.js';
const identity=value=>value?.[symbols.original]??value;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const DIRECTORY_NAMES = { materials_folder: '素材目录', output_folder: '成片输出目录', storage: '附件存储目录' };
const DIRECTORY_ERRORS = {
  SOURCE_NOT_FOUND: '不存在或路径中包含非目录项。',
  MEDIA_DIRECTORY_NOT_CONFIGURED: '尚未设置。',
  MEDIA_DIRECTORY_PERMISSION_DENIED: '没有访问权限。',
  MEDIA_DIRECTORY_CHANGED: '已变更，请重新选择。',
  MEDIA_DIRECTORY_UNAVAILABLE: '暂时无法访问。',
};
const ROLE_DETAILS = {
  ROLE_NOT_FOUND: name => `未找到已保存的角色「${name}」，请到「短剧角色」核对名称。`,
  ROLE_ASSETS_INCOMPLETE: name => `角色「${name}」尚未同时配置真人形象与声音，请到「短剧角色」补齐。`,
};
const item=(id,state,code,page='video-settings',subject)=>{
  const detail=state!=='blocked' ? undefined
    : Object.hasOwn(DIRECTORY_NAMES,id) && DIRECTORY_ERRORS[code] ? DIRECTORY_NAMES[id]+DIRECTORY_ERRORS[code]
    : subject!==undefined && ROLE_DETAILS[code] ? ROLE_DETAILS[code](subject) : undefined;
  return {id,state,code,page,...(subject!==undefined?{subject}:{}),...(detail?{detail}:{})};
};
const codeOf=(value,fallback)=>/^[A-Z][A-Z0-9_]{2,63}$/.test(value??'')?value:fallback;
// R71 / PRD R1.3 + R8 (chat B): the readiness budget stays 10 s (F05). A check that fails or runs out of time carries
// where its time went: the stage it was in, when each stage began, and how many caller checks each stage made. This is
// a diagnostic for logs and the diagnostics bundle only; it is never member text and never part of a route answer.
export const READINESS_BUDGET_MS=10000,READINESS_DIAGNOSTIC_SCHEMA='huizuo-readiness-diagnostic.v1';
const MAX_FAILURES=8;
function stageClock(onProgress){
  const t0=performance.now(),rows=[],at=()=>Math.round(performance.now()-t0);
  return {
    enter(stage){rows.push({stage,component:stage,atMs:at(),checks:0});onProgress?.(stage,stage);},
    component(name){const row=rows.at(-1);row.component=name;onProgress?.(row.stage,name);},
    // A caller check inside a stage (mediaReadiness calls it while it works): proof the stage was still moving.
    tick(){const row=rows.at(-1);if(row){row.checks++;row.lastCheckMs=at();}},
    diagnostic(error,request,required){
      const code=codeOf(error?.code,error?.name==='TimeoutError'?'READINESS_TIMEOUT':error?.name==='AbortError'?'READINESS_ABORTED':'READINESS_FAILED');
      return {schema:READINESS_DIAGNOSTIC_SCHEMA,code,elapsedMs:at(),budgetMs:READINESS_BUDGET_MS,stage:rows.at(-1)?.stage??'start',component:rows.at(-1)?.component??'start',
        stages:rows.map(row=>({...row})),pipeline:request?.pipeline??null,
        requirements:required?{fontIds:required.fontIds.length,asr:required.asr,autoEditor:required.autoEditor}:null};
    },
  };
}
// The compact form older diagnostics (HF4) printed: `fonts@0,media@548`.
export const stagesText=diagnostic=>(diagnostic?.stages??[]).map(row=>row.stage+'@'+row.atMs).join(',').slice(0,240);

export function mountReadiness(ctx,bindings,{root}={}){
  const store=createLastResults(root),lifetime=new AbortController(),failures=new Map();
  const logger=(()=>{try{return ctx.logger;}catch{return undefined;}})();
  const noteFailure=(owner,diagnostic)=>{
    try{const key=ownerKey(owner),list=[...(failures.get(key)??[]),{...diagnostic,at:new Date().toISOString()}].slice(-MAX_FAILURES);failures.set(key,list);}catch{}
    try{logger?.warn?.('readiness check failed: %s after %dms in %s (%s)',diagnostic.code,diagnostic.elapsedMs,diagnostic.stage,stagesText(diagnostic));}catch{}
  };
  const names=['videoSettingsBindings','videoSettings','membershipSession','characterSettings','arkProviderConfigs','arkGenerationSettings','sessions','attachments','baishangLocalMaterials'];
  let epoch=0,closed=false;
  ctx.on('internal/service',name=>{if(names.includes(name))epoch++;});
  ctx.effect(()=>()=>{closed=true;epoch++;lifetime.abort();});
  const capture=options=>{
    options={...options};
    const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(READINESS_BUDGET_MS),...(options.signal?[options.signal]:[])]);
    const services=Object.fromEntries(names.map(name=>[name,ctx.get(name)])),registration=epoch;
    const methods=Object.values(services).filter(Boolean).flatMap(service=>['call','read','readDirectory','readReadiness','resolveActiveSelection','captureBusinessSession','captureGenerationOwner','mediaReadiness','generationReadiness','get'].map(name=>[identity(service),name,identity(service)[name]]));
    const captured=bindings.captureGenerationOwner();
    // Retain the original business session too: an A->B->A change is not a new grant.
    const business=services.membershipSession?.captureBusinessSession?.();
    if(typeof business?.assertCurrent!=='function')fail('MEMBERSHIP_LOGIN_REQUIRED');
    const session=options.sessionId?services.sessions?.get(options.sessionId):undefined;
    const header=session?.header,cwd=header?.cwd;
    const check=()=>{
      signal.throwIfAborted();captured.assertCurrent();business.assertCurrent();options.assertCurrent?.();
      if(closed||epoch!==registration||names.some(name=>identity(ctx.get(name))!==identity(services[name]))||identity(services.videoSettingsBindings)!==identity(bindings))fail('READINESS_SERVICE_CHANGED');
      if(methods.some(([service,name,method])=>service[name]!==method))fail('READINESS_SERVICE_CHANGED');
      if(options.sessionId&&(!session||services.sessions?.get(options.sessionId)!==session||session.header?.accountOwner?.memberId!==captured.accountOwner.memberId||session.header?.accountOwner?.platformOrigin!==captured.accountOwner.platformOrigin))fail('TASK_NOT_OWNED');
      if(session&&(session.header!==header||session.header.cwd!==cwd))fail('TASK_NOT_OWNED');
    };
    const wait=async fn=>{
      check();let abort;
      try{const result=await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});})]);check();return result;}
      finally{signal.removeEventListener('abort',abort);}
    };
    check();return {signal,check,wait,captured};
  };
  const service=Object.freeze({requirementsVersion:1,async check(request,options={}){
    request=parseRequest(request);options={...options};
    const required=options.requirements;
    if(required!==undefined&&(!required||Object.keys(required).some(key=>!['fontIds','asr','autoEditor'].includes(key))
      ||!Array.isArray(required.fontIds)||required.fontIds.length>128||required.fontIds.some(id=>typeof id!=='string'||!id||id.length>256)
      ||typeof required.asr!=='boolean'||typeof required.autoEditor!=='boolean'))fail('READINESS_INVALID');
    const clock=stageClock(options.onProgress);let owner;
    try{
    const {signal,check,wait,captured}=capture(options);owner=captured.accountOwner;
    const ticked=()=>{clock.tick();check();};
    check();const services=Object.fromEntries(names.map(name=>[name,ctx.get(name)])),items=[];let settings;
    clock.enter('fonts');try{settings=await wait(()=>services.videoSettings?.call?.({action:'read',projection:'fonts',...(options.sessionId?{sessionId:options.sessionId}:{})},signal));}
    catch{check();}
    if(settings?.ok!==true){
      items.push(item('fonts','unknown','FONTS_UNCHECKED'),item('materials_folder','unknown','MATERIALS_UNCHECKED'));
      if(required&&(required.fontIds.length||required.asr||required.autoEditor))items.push(item('task_capabilities','blocked','TASK_READINESS_UNVERIFIED'));
    }
    else{
      const wanted=new Set(),add=id=>{if(typeof id==='string'&&id)wanted.add(id);};
      if(required)required.fontIds.forEach(add);
      else{
      for(const sub of [settings.styles?.subtitle,...Object.values(settings.styles?.subtitleRatios??{})])if(sub?.enabled)add(sub.fontId);
      for(const platform of Object.values(settings.styles?.covers??{}))for(const cover of [platform?.vertical,platform?.horizontal]){add(cover?.title?.fontId);if(cover?.subtitle?.enabled)add(cover.subtitle.fontId);}
      }
      const fonts=settings.fonts,available=new Set((fonts??[]).filter(x=>x.available!==false).map(x=>x.fontId));
      items.push(required&&!wanted.size?item('fonts','ready','FONTS_NOT_REQUIRED'):!Array.isArray(fonts)?item('fonts','unknown','FONTS_UNCHECKED'):[...wanted].some(id=>!available.has(id))?item('fonts','blocked','FONT_UNAVAILABLE'):
        !required&&!fonts.some(x=>x.available!==false&&x.chineseRecommended===true)?item('fonts','blocked','FONT_NO_CHINESE'):item('fonts','ready','FONTS_AVAILABLE'));
      clock.enter('media');let media;
      try{media=await wait(()=>bindings.mediaReadiness(captured,{signal,assertCurrent:ticked,onComponent:name=>clock.component(name),cwd:services.sessions?.get(options.sessionId)?.header?.cwd,...(required?{requirements:required}:{}),directories:{
        materials:options.materialsDirectory??services.baishangLocalMaterials?.get?.('baishang-local-materials')?.root??null,
        output:options.outputDirectory??null}}));}catch{check();}
      for(const [needed,id,row] of [[required?.asr,'asr',media?.dependencies],[required?.autoEditor,'auto_editor',media?.autoEditor]])if(needed)
        items.push(item(id,row?.state==='READY'?'ready':'blocked',codeOf(row?.code,row?.state==='READY'?'DEPENDENCY_READY':'MEDIA_DEPENDENCY_UNAVAILABLE')));
      for(const [role,id] of [['materials','materials_folder'],['output','output_folder'],['storage','storage']]){
        if(role==='materials'&&(request.materials==='file'||request.pipeline==='generation')){items.push(item(id,'unknown','MATERIALS_FOLDER_NOT_USED'));continue;}
        const row=media?.directories?.find(x=>x.role===role);
        items.push(item(id,row?.state==='READY'?'ready':row?'blocked':'unknown',codeOf(row?.code,row?.state==='READY'?'DIRECTORY_READY':'MEDIA_DIRECTORY_UNAVAILABLE')));
      }
    }
    clock.enter('generation');let generation;
    try{generation=await wait(()=>bindings.generationReadiness(captured,{signal,rendererOnly:request.pipeline==='edit',onComponent:name=>clock.component(name),roles:request.pipeline==='generation'?(request.roles??[]):[]}));}catch{check();}
    const ffmpeg=generation?.ffmpeg;
    items.push(item('renderer',ffmpeg?.state==='ready'?'ready':ffmpeg?.state==='blocked'?'blocked':'unknown',codeOf(ffmpeg?.code,ffmpeg?.state==='ready'?'RENDERER_READY':'FFMPEG_UNAVAILABLE')));
    if(request.pipeline==='generation')for(const key of ['provider','credential','policy','catalog']){
      const value=generation?.[key];items.push(item(key,value?.state==='ready'?'ready':value?.state==='blocked'?'blocked':'unknown',codeOf(value?.code,value?.state==='ready'?'GENERATION_READY':'GENERATION_UNCHECKED'),'models'));
    }
    if(request.roles?.length){
      clock.enter('roles');let characters;
      try{const directory=await wait(()=>services.characterSettings?.readDirectory?.(captured));characters=directory?.config?.characters;}catch{check();}
      for(const name of request.roles){
        let role;try{if(Array.isArray(characters))role=matchCharacterSelector(characters,name);}catch{check();}
        items.push(item('role_persona',role?'ready':Array.isArray(characters)?'blocked':'unknown',role?'ROLE_READY':Array.isArray(characters)?'ROLE_NOT_FOUND':'ROLE_SERVICE_UNAVAILABLE','characters',name));
        if(request.pipeline==='generation'){
          const selected=generation?.roles?.selected?.find(value=>value.subject===name);
          items.push(item('role_avatar_voice',selected?.state??'unknown',codeOf(selected?.code,selected?.state==='ready'?'ROLE_READY':'ROLE_SERVICE_UNAVAILABLE'),selected?.code==='PROVIDER_BINDING_UNAVAILABLE'?'models':'characters',name));
        }
      }
    }
    clock.enter('result');check();const result={schema_version:'huizuo-readiness.v1',pipeline:request.pipeline,checked_at:new Date().toISOString(),state:items.some(x=>x.state==='blocked')?'blocked':items.some(x=>x.state==='unknown')?'unknown':'ready',items};
    store.remember(captured.accountOwner,request,result,check);check();return result;
    }catch(error){
      // The same error is rethrown (F05: a timeout is still the TimeoutError); the diagnostic rides on it, not enumerable.
      const diagnostic=clock.diagnostic(error,request,required);
      if(owner)noteFailure(owner,diagnostic);
      try{if(error&&typeof error==='object'){Object.defineProperty(error,'readinessDiagnostic',{value:diagnostic,configurable:true});
        Object.defineProperty(error,'readinessStages',{value:stagesText(diagnostic),configurable:true});}}catch{}
      throw error;
    }
  },async last(request,options={}){
    request=parseRequest(request);
    const {check,captured}=capture(options),result=store.last(captured.accountOwner,request,check);
    // Diagnostics only (the diagnostics bundle reads last()): this account's recent failed checks, newest last. The
    // route never returns them (it answers only the saved result's own fields).
    const recent=structuredClone(failures.get(ownerKey(captured.accountOwner))??[]),diagnostics=recent.length?{recentFailures:recent}:{};
    check();return result?{...result,cached:true,found:true,...diagnostics}:{schema_version:'huizuo-readiness.v1',pipeline:request.pipeline,cached:true,found:false,...diagnostics};
  }});
  ctx.provide('baishangReadiness',service);
  ctx.inject(['webServer'],web=>{
    const controller=new AbortController();web.effect(()=>()=>controller.abort());
    for(const action of ['check','last'])web.effect(()=>web.webServer.register({kind:'exact',path:'/api/baishang/readiness/'+action,
      handler:readinessRoute(service[action],AbortSignal.any([lifetime.signal,controller.signal]),signal=>capture({signal}).check)}),'readiness: '+action);
  });
}


// Preserve the original request equivalence: role order, case and NFKC do not
// change the last-result key; workId is validated but does not select a cache.
const nameKey=value=>value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
// R69 / UR-10 (C §3.4): exported so the Host's role batches can be checked against chat B's request contract
// (still at most 8 roles per request).
export function parseRequest(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['pipeline','materials','roles','workId'].includes(key))||
    !['edit','generation'].includes(value.pipeline)||value.materials!==undefined&&!['file','folder'].includes(value.materials)||
    value.roles!==undefined&&(!Array.isArray(value.roles)||value.roles.length>8||value.roles.some(x=>typeof x!=='string'||!x.trim()||x.length>128))||
    value.workId!==undefined&&(typeof value.workId!=='string'||!value.workId||value.workId.length>256))fail('READINESS_INVALID');
  const seen=new Set(),roles=(value.roles??[]).map(x=>x.trim()).filter(x=>{const key=nameKey(x);if(seen.has(key))return false;seen.add(key);return true;});
  return {pipeline:value.pipeline,materials:value.materials??'folder',roles};
}
const requestKey=request=>JSON.stringify([request.pipeline,request.materials,request.roles.map(nameKey).sort()]);
const ownerKey=owner=>createHash('sha256').update(JSON.stringify([owner.platformOrigin,owner.memberId])).digest('hex');
const LAST_SCHEMA='huizuo-readiness-last.v1',MAX_BYTES=256*1024,MAX_RESULTS=16;
const sameFile=(a,b)=>['dev','ino','mode','nlink','size','mtimeMs','ctimeMs'].every(key=>a?.[key]===b?.[key]);
const optionalStat=path=>{try{return fs.lstatSync(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const privateFile=s=>s?.isFile()&&s.nlink===1&&(s.mode&0o777)===0o600&&s.uid===process.getuid();
function safeResult(result,cached=false){
  if(result?.schema_version!=='huizuo-readiness.v1'||!['edit','generation'].includes(result.pipeline)||
    !['ready','blocked','unknown'].includes(result.state)||typeof result.checked_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result.checked_at)||!Number.isFinite(Date.parse(result.checked_at))||
    !Array.isArray(result.items)||!result.items.length||result.items.length>32||
    result.state!==(result.items.some(row=>row?.state==='blocked')?'blocked':result.items.some(row=>row?.state==='unknown')?'unknown':'ready'))fail('READINESS_HISTORY_INVALID');
  return {schema_version:result.schema_version,pipeline:result.pipeline,checked_at:result.checked_at,state:result.state,items:result.items.map(row=>{
    // Older v1 caches included this account item; it is historical, never a live probe.
    const legacyAccount=cached&&row?.id==='model_reachable'&&row.page==='account';
    if(!/^[a-z_]{1,32}$/.test(row?.id)||!['ready','blocked','unknown'].includes(row.state)||!codeOf(row.code)||
      !legacyAccount&&!['video-settings','models','characters'].includes(row.page)||row.subject!==undefined&&(typeof row.subject!=='string'||row.subject.length>128))fail('READINESS_HISTORY_INVALID');
    return item(row.id,row.state,row.code,row.page,row.subject);
  })};
}
function createLastResults(root){
  const memory=new Map(),directory=root&&join(root,'readiness-last');
  const directoryStat=create=>{
    if(!root||root!==resolve(root))fail('READINESS_HISTORY_UNAVAILABLE');
    if(!optionalStat(root)){
      if(!create)return null;
      let parent=dirname(root);while(!optionalStat(parent))parent=dirname(parent);
      if(fs.realpathSync(parent)!==parent)fail('READINESS_HISTORY_UNAVAILABLE');
      fs.mkdirSync(root,{recursive:true,mode:0o700});
    }
    if(fs.realpathSync(root)!==root)fail('READINESS_HISTORY_UNAVAILABLE');
    if(create&&!optionalStat(directory))fs.mkdirSync(directory,{mode:0o700});
    const s=optionalStat(directory);
    if(s&&(!s.isDirectory()||(s.mode&0o777)!==0o700||s.uid!==process.getuid()))fail('READINESS_HISTORY_UNAVAILABLE');
    return s;
  };
  const read=key=>{
    const dir=directoryStat(false),file=join(directory,key+'.json'),before=dir?optionalStat(file):null;
    if(!before)return {file,dir,before,map:new Map(memory.get(key))};
    if(!privateFile(before)||before.size>MAX_BYTES)fail('READINESS_HISTORY_UNAVAILABLE');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    let raw;
    try{
      if(!sameFile(before,fs.fstatSync(fd)))fail('READINESS_HISTORY_UNAVAILABLE');
      const bytes=Buffer.alloc(before.size+1);let size=0,n;
      while(size<bytes.length&&(n=fs.readSync(fd,bytes,size,bytes.length-size,null)))size+=n;
      if(size!==before.size||!sameFile(before,fs.fstatSync(fd))||!sameFile(before,optionalStat(file)))fail('READINESS_HISTORY_UNAVAILABLE');
      raw=JSON.parse(bytes.subarray(0,size).toString('utf8'));
    }finally{fs.closeSync(fd);}
    if(raw?.schema!==LAST_SCHEMA||raw.ownerKey!==key||!raw.results||typeof raw.results!=='object'||Array.isArray(raw.results)||Object.keys(raw.results).length>MAX_RESULTS)fail('READINESS_HISTORY_INVALID');
    const map=new Map();
    for(const [k,v] of Object.entries(raw.results)){
      const tuple=JSON.parse(k);if(!Array.isArray(tuple)||tuple.length!==3)fail('READINESS_HISTORY_INVALID');
      const request=parseRequest({pipeline:tuple[0],materials:tuple[1],roles:tuple[2]});
      if(requestKey(request)!==k||v?.pipeline!==request.pipeline)fail('READINESS_HISTORY_INVALID');
      map.set(k,safeResult(v,true));
    }
    memory.set(key,map);return {file,dir,before,map};
  };
  return {
    last(owner,request,check){
      check();const key=ownerKey(owner);let map;
      try{map=read(key).map;}catch{map=memory.get(key);}
      check();const result=map?.get(requestKey(request));return result?structuredClone(result):null;
    },
    remember(owner,request,result,check){
      check();const key=ownerKey(owner);let temp;
      try{
        const current=read(key),map=new Map(current.map),k=requestKey(request);
        map.delete(k);map.set(k,safeResult(result));while(map.size>MAX_RESULTS)map.delete(map.keys().next().value);
        const bytes=Buffer.from(JSON.stringify({schema:LAST_SCHEMA,ownerKey:key,results:Object.fromEntries(map)}));
        if(bytes.length>MAX_BYTES)fail('READINESS_HISTORY_UNAVAILABLE');
        const dir=directoryStat(true),sameDirectory=()=>{const current=directoryStat(false);return ['dev','ino','mode','uid'].every(key=>dir[key]===current?.[key]);};temp=current.file+'.'+randomUUID()+'.tmp';
        const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
        try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        // This bounded (256 KiB) local commit does not yield between the owner /
        // cancellation check and rename. Invalid old files are never replaced.
        check();if(!sameDirectory()||!sameFile(current.before,optionalStat(current.file)))fail('READINESS_HISTORY_UNAVAILABLE');
        fs.renameSync(temp,current.file);temp=null;memory.set(key,map);
      }catch{check();}finally{if(temp)try{fs.unlinkSync(temp);}catch{}}
    }
  };
}
function readinessRoute(operation,lifetime,pin){
  return async(req,res)=>{
    const send=(status,body)=>{if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body));};
    const deny=(status,code)=>send(status,{ok:false,error:{code}});
    const host=req.headers.host,peer=req.socket?.remoteAddress;
    if(typeof host!=='string'||!/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host)||
      typeof peer!=='string'||!(peer==='::1'||isIP(peer)===4&&peer.startsWith('127.')||peer.startsWith('::ffff:')&&isIP(peer.slice(7))===4&&peer.slice(7).startsWith('127.')))return deny(403,'LOOPBACK_ONLY');
    try{new URL('http://'+host);}catch{return deny(403,'LOOPBACK_ONLY');}
    if(req.method!=='POST')return deny(405,'METHOD_NOT_ALLOWED');
    if(req.headers.origin!=='http://'+host||String(req.headers['sec-fetch-site']??'').toLowerCase()==='cross-site')return deny(403,'SAME_ORIGIN_REQUIRED');
    if(typeof req.headers['content-type']!=='string'||!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(req.headers['content-type']))return deny(415,'CONTENT_TYPE');
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,lifetime,AbortSignal.timeout(READINESS_BUDGET_MS)]);
    const abort=()=>controller.abort(),requestClose=()=>{if(!req.complete&&!req.readableEnded)abort();},responseClose=()=>{if(!res.writableEnded)abort();};
    const stopBody=()=>{if(!req.readableEnded)req.destroy?.();};
    req.on('aborted',abort);req.on('close',requestClose);res.on('close',responseClose);signal.addEventListener('abort',stopBody,{once:true});
    try{
      signal.throwIfAborted();const check=pin(signal);check();const chunks=[];let size=0;
      for await(const chunk of req){check();const bytes=Buffer.from(chunk);size+=bytes.length;if(size>4096)return deny(413,'BODY_TOO_LARGE');chunks.push(bytes);}
      check();let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return deny(400,'INVALID_JSON');}
      const result=await operation(body,{signal,assertCurrent:check});check();
      const value=result.found===false?{schema_version:result.schema_version,pipeline:result.pipeline}:safeResult(result,result.cached===true);
      send(200,{ok:true,...value,...(result.cached?{cached:true,found:result.found}:{})});
    }catch(error){if(!controller.signal.aborted)deny(error.code==='READINESS_INVALID'?400:503,error.code==='READINESS_INVALID'?'READINESS_INVALID':'READINESS_UNAVAILABLE');}
    finally{req.off('aborted',abort);req.off('close',requestClose);res.off('close',responseClose);signal.removeEventListener('abort',stopBody);}
  };
}
