/** Read-only readiness on the existing settings bindings; no provider dispatch. */
import {symbols} from '@deepseek-ai/cordis';
import {matchCharacterSelector} from './input/packages/dsh-character-settings/lib/role-store.js';
const identity=value=>value?.[symbols.original]??value;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const item=(id,state,code,page='video-settings',subject)=>({id,state,code,page,...(subject?{subject}:{})});
const codeOf=(value,fallback)=>/^[A-Z][A-Z0-9_]{2,63}$/.test(value??'')?value:fallback;

export function mountReadiness(ctx,bindings){
  const names=['videoSettingsBindings','videoSettings','membershipSession','characterSettings','arkProviderConfigs','arkGenerationSettings','sessions','attachments','baishangLocalMaterials'];
  let epoch=0,closed=false;
  ctx.on('internal/service',name=>{if(names.includes(name))epoch++;});
  ctx.on('dispose',()=>{closed=true;epoch++;});
  ctx.provide('baishangReadiness',Object.freeze({async check(request,options={}){
    if(!['edit','generation'].includes(request?.pipeline)||request.roles!==undefined&&(!Array.isArray(request.roles)||request.roles.length>8||request.roles.some(x=>typeof x!=='string'||!x.trim()||x.length>128)))fail('READINESS_INVALID');
    request={pipeline:request.pipeline,materials:request.materials,roles:request.roles?.slice()};options={...options};
    const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
    const services=Object.fromEntries(names.map(name=>[name,ctx.get(name)])),registration=epoch;
    const methods=Object.values(services).filter(Boolean).flatMap(service=>['call','read','readDirectory','readReadiness','resolveActiveSelection','captureBusinessSession','get'].map(name=>[identity(service),name,identity(service)[name]]));
    const captured=bindings.captureGenerationOwner();
    // Retain the original business session too: an A->B->A change is not a new grant.
    const business=services.membershipSession?.captureBusinessSession?.();
    if(typeof business?.assertCurrent!=='function')fail('MEMBERSHIP_LOGIN_REQUIRED');
    const session=options.sessionId?services.sessions?.get(options.sessionId):undefined;
    const check=()=>{
      signal.throwIfAborted();captured.assertCurrent();business.assertCurrent();options.assertCurrent?.();
      if(closed||epoch!==registration||names.some(name=>identity(ctx.get(name))!==identity(services[name]))||identity(services.videoSettingsBindings)!==identity(bindings))fail('READINESS_SERVICE_CHANGED');
      if(methods.some(([service,name,method])=>service[name]!==method))fail('READINESS_SERVICE_CHANGED');
      if(options.sessionId&&(!session||services.sessions?.get(options.sessionId)!==session||session.header?.accountOwner?.memberId!==captured.accountOwner.memberId||session.header?.accountOwner?.platformOrigin!==captured.accountOwner.platformOrigin))fail('TASK_NOT_OWNED');
    };
    const wait=async fn=>{
      check();let abort;
      try{const result=await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});})]);check();return result;}
      finally{signal.removeEventListener('abort',abort);}
    };
    check();const items=[];let settings;
    try{settings=await wait(()=>services.videoSettings?.call?.({action:'read',projection:'fonts',...(options.sessionId?{sessionId:options.sessionId}:{})},signal));}
    catch{check();}
    if(settings?.ok!==true){items.push(item('fonts','unknown','FONTS_UNCHECKED'),item('materials_folder','unknown','MATERIALS_UNCHECKED'));}
    else{
      const wanted=new Set(),add=id=>{if(typeof id==='string'&&id)wanted.add(id);};
      for(const sub of [settings.styles?.subtitle,...Object.values(settings.styles?.subtitleRatios??{})])if(sub?.enabled)add(sub.fontId);
      for(const platform of Object.values(settings.styles?.covers??{}))for(const cover of [platform?.vertical,platform?.horizontal]){add(cover?.title?.fontId);if(cover?.subtitle?.enabled)add(cover.subtitle.fontId);}
      const fonts=settings.fonts,available=new Set((fonts??[]).filter(x=>x.available!==false).map(x=>x.fontId));
      items.push(!Array.isArray(fonts)?item('fonts','unknown','FONTS_UNCHECKED'):[...wanted].some(id=>!available.has(id))?item('fonts','blocked','FONT_UNAVAILABLE'):
        !fonts.some(x=>x.available!==false&&x.chineseRecommended===true)?item('fonts','blocked','FONT_NO_CHINESE'):item('fonts','ready','FONTS_AVAILABLE'));
      let media;
      try{media=await wait(()=>bindings.mediaReadiness(captured,{signal,assertCurrent:check,directories:{
        materials:options.materialsDirectory??settings.taskDefaults?.materials?.directory??services.baishangLocalMaterials?.get?.('baishang-local-materials')?.root??null,
        output:settings.taskDefaults?.output?.directory??null}}));}catch{check();}
      for(const [role,id] of [['materials','materials_folder'],['output','output_folder'],['storage','storage']]){
        if(role==='materials'&&(request.materials==='file'||request.pipeline==='generation')){items.push(item(id,'unknown','MATERIALS_FOLDER_NOT_USED'));continue;}
        const row=media?.directories?.find(x=>x.role===role);
        items.push(item(id,row?.state==='READY'?'ready':row?'blocked':'unknown',codeOf(row?.code,row?.state==='READY'?'DIRECTORY_READY':'MEDIA_DIRECTORY_UNAVAILABLE')));
      }
    }
    let generation;
    try{generation=await wait(()=>bindings.generationReadiness(captured,{signal,roles:request.pipeline==='generation'?(request.roles??[]):[]}));}catch{check();}
    const ffmpeg=generation?.ffmpeg;
    items.push(item('renderer',ffmpeg?.state==='ready'?'ready':ffmpeg?.state==='blocked'?'blocked':'unknown',codeOf(ffmpeg?.code,ffmpeg?.state==='ready'?'RENDERER_READY':'FFMPEG_UNAVAILABLE')));
    if(request.pipeline==='generation')for(const key of ['provider','credential','policy','catalog']){
      const value=generation?.[key];items.push(item(key,value?.state==='ready'?'ready':value?.state==='blocked'?'blocked':'unknown',codeOf(value?.code,value?.state==='ready'?'GENERATION_READY':'GENERATION_UNCHECKED'),'models'));
    }
    if(request.roles?.length){
      let characters;
      try{const directory=await wait(()=>services.characterSettings?.readDirectory?.(captured));characters=directory?.config?.characters;}catch{check();}
      for(const name of request.roles){
        let role;try{if(Array.isArray(characters))role=matchCharacterSelector(characters,name);}catch{check();}
        items.push(item('role_persona',role?'ready':Array.isArray(characters)?'blocked':'unknown',role?'ROLE_READY':Array.isArray(characters)?'ROLE_NOT_FOUND':'ROLE_SERVICE_UNAVAILABLE','characters',name));
        if(request.pipeline==='generation'){
          const selected=generation?.roles?.selected?.find(value=>value.subject===name);
          items.push(item('role_avatar_voice',selected?.state??'unknown',codeOf(selected?.code,selected?.state==='ready'?'ROLE_READY':'ROLE_SERVICE_UNAVAILABLE'),'characters',name));
        }
      }
    }
    check();return {schema_version:'huizuo-readiness.v1',pipeline:request.pipeline,checked_at:new Date().toISOString(),state:items.some(x=>x.state==='blocked')?'blocked':items.some(x=>x.state==='unknown')?'unknown':'ready',items};
  }}));
}
