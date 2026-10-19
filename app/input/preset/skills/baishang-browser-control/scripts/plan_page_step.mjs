// Advisory deterministic consumer plan. No browser, network, filesystem or authorization writes.
export function planPageStep(s){
  const keep=reason=>({action:'KEEP_PAGE',reason});
  const listFresh=s.listFresh===true&&Number.isFinite(s.listAgeMs)&&s.listAgeMs>=0&&s.listAgeMs<=60000;
 const diagnosis=reason=>({action:'HOST_DIAGNOSIS',reason,reupload:false,new_task:false});
  if(s.cancelled)return {action:'STOP',reason:'USER_CANCELLED'};
  if(s.purpose==='resume'||s.purpose==='verify'){
   // This advisory planner consumes observed Host results, never creates authority.
   // A followup has already read the original submission; a reused manifest is not its identity.
   if(s.followup){
     const f=s.followup.source;
     if(f?.kind!=='publish-followup'||! /^[0-9a-f]{64}$/.test(f.followupId??'')||! /^[0-9a-f]{64}$/.test(f.rootIntentId??'')||
       (f.childIntentId!==null&&! /^[0-9a-f]{64}$/.test(f.childIntentId??''))||
       (f.receiptSha256!==null&&! /^[0-9a-f]{64}$/.test(f.receiptSha256??''))||
       !['douyin','wechat_channels','kuaishou'].includes(f.platform)||!['PUBLISHED','REJECTED','REMOVED','UNDER_REVIEW','NOT_FOUND_YET','READ_UNCERTAIN','SCHEDULED'].includes(f.outcome)||
       !['FINAL','ENDED'].includes(f.state))return diagnosis('ORIGINAL_FOLLOWUP_BINDING_MISSING');
     return {action:'USE_ORIGINAL_FOLLOWUP_RESULT',source:Object.fromEntries(['kind','followupId','rootIntentId','childIntentId','receiptSha256','platform','outcome','state'].map(k=>[k,f[k]])),requery:false,reupload:false,new_task:false};
   }
   const r=s.publishResult;
   if(r?.schema_version!=='huizuo-publish-task.v1'||r.publishBinding?.status!=='VERIFIED'||! /^[0-9a-f]{64}$/.test(r.publishBinding.revision??'')||
     typeof r.manifestPath!=='string'||!r.manifestPath||!r.platforms||typeof r.platforms!=='object')return diagnosis('ORIGINAL_PUBLISH_BINDING_MISSING');
   const current=s.currentStatus;
   const matches=current?.schema_version==='huizuo-task-status.v1'&&Array.isArray(current.pipelines)
     ? current.pipelines.filter(p=>p.kind==='publish'&&p.manifestPath===r.manifestPath) : [];
   if(matches.length!==1||matches[0].publishBinding?.status!=='VERIFIED'||matches[0].publishBinding.revision!==r.publishBinding.revision)
     return diagnosis('ORIGINAL_PUBLISH_BINDING_CHANGED');
   const platforms=Object.keys(r.platforms);
   if(!platforms.length||platforms.some(p=>!['douyin','wechat_channels','kuaishou'].includes(p)||!r.platforms[p]))return diagnosis('ORIGINAL_PLATFORM_BINDING_MISSING');
   const rows=Object.values(r.platforms),args={manifestPath:r.manifestPath,platforms,expectedPublishBinding:r.publishBinding.revision};
   const read=()=>({action:'task_status',args:{refresh:true,...args},preserve_original_intent:true,preserve_submit_budget:true,reupload:false});
   if(s.purpose==='verify'||rows.some(p=>p.may_have_submitted!==false||!['NOT_SUBMITTED'].includes(p.publication)))return read();
   if(rows.some(p=>p.next==='NEEDS_SUPPORT'))return diagnosis('NEEDS_SUPPORT');
   if(r.overall==='NEEDS_CONFIRMATION')return {action:'WAIT_FOR_NATIVE_CONFIRMATION',reupload:false,new_task:false};
   if(rows.some(p=>!['RESUME','CONTINUE'].includes(p.next)))return diagnosis('ORIGINAL_RESULT_NOT_RESUMABLE');
   return {action:'publish',args,preserve_original_intent:true,preserve_submit_budget:true,reupload:false};
  }
  if(s.purpose==='cleanup'){
    // Model flags are not disposal evidence; session grants never authorize automatic close.
    return keep('AUTOMATIC_CLOSE_NOT_IMPLEMENTED');
  }
  if(s.purpose==='close'){
    if(s.explicitCloseRequest!==true)return keep('NO_EXPLICIT_CLOSE_REQUEST');
    if(!listFresh)return {action:'browser_list_tabs',args:{}};
    if(!s.candidates?.some(c=>c.tabId===s.targetTabId&&c.matches===true))return keep('TARGET_NOT_IN_FRESH_LIST');
    return {action:'TOOL_CONFIRMATION_REQUIRED',tool:'browser_close_tab',args:{tabId:s.targetTabId},automatic:false};
  }
  if(s.purpose!=='ordinary')return {action:'HOST_DIAGNOSIS',reason:'UNKNOWN_PURPOSE'};
  if(s.bindingValid===true&&s.currentTargetMatches===true){
    return s.snapshotFresh===true?{action:'REUSE_BOUND_PAGE'}:{action:'browser_snapshot',args:{}};
  }
  if(!listFresh)return {action:'browser_list_tabs',args:{}};
  const candidates=(s.candidates??[]).filter(c=>c.matches===true&&Number.isSafeInteger(c.tabId));
  if(candidates.length!==1)return {action:'TARGET_DIAGNOSIS',reason:candidates.length?'AMBIGUOUS_TARGET':'NO_TARGET',open_new_page:false};
  return {action:'browser_follow_tab',args:{tabId:candidates[0].tabId},next:'browser_snapshot',publisher_binding_updated:false,approval:'EXTENSION_SESSION_ONLY_NO_MODEL_GRANT'};
}
