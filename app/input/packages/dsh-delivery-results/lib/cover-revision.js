import {relative,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {selectPlaybackArtifact} from './quicktime.js';

const reject=()=>{throw Object.assign(new Error('COVER_VERSION_BINDING_INVALID'),{code:'COVER_VERSION_BINDING_INVALID',status:409,retryable:false});};
/** A cover receipt declares only its new files. The ledger links playback to the unchanged parent video. */
export function inheritedCoverVideo(work,version,{pending=false}={}) {
  if(version.identities?.workActionRequest?.coverRevision===undefined)return null;
  const chain=[];let current=version;
  while(current.identities?.workActionRequest?.coverRevision!==undefined){
    const request=current.identities.workActionRequest,snapshot=current.snapshot;
    if(current.kind!=='repair'||(current.status!=='COMPLETED'&&!(pending&&current===version))
      ||request.action!=='repair'||request.workId!==work.workId||request.version!==current.baseVersion
      ||request.operationId!==current.operationId||!Number.isSafeInteger(current.baseVersion)||current.baseVersion<1||current.baseVersion>=current.version
      ||!Array.isArray(snapshot?.targets)||(!snapshot.targets.length&&snapshot.reusedCovers===undefined)||snapshot.targets.some(t=>t.kind!=='cover')
      ||['editing','clip','composition','subtitleRevision','dialoguePlan','asr'].some(k=>snapshot[k]!=null)
      ||Object.keys(snapshot.content??{}).some(k=>!['title','subtitle','editedCover','platformCopy','wechatTitleDraft'].includes(k))
      ||current.artifacts?.some(a=>a.kind==='video'))reject();
    chain.push(current);
    const base=work.versions.find(v=>v.version===current.baseVersion);
    if(!base||base.status!=='COMPLETED')reject();
    const previousCopy=base.snapshot?.content?.platformCopy,copyRevision=request.coverRevision.platformCopy;
    const copyOnly=copyRevision!==undefined && Object.keys(request.coverRevision).length===1
      && request.targets===undefined && !request.draftRefs?.length;
    if(copyRevision!==undefined&&(!copyRevision||typeof copyRevision!=='object'||Array.isArray(copyRevision)
      ||!Object.keys(copyRevision).length||Object.keys(copyRevision).some(platform=>
        !['douyin','wechat_channels','kuaishou'].includes(platform) || !copyOnly && (!previousCopy || !Object.hasOwn(previousCopy, platform)))))reject();
    if(snapshot.content?.wechatTitleDraft!==undefined
      && (snapshot.content.wechatTitleDraft!==true || base.snapshot?.content?.wechatTitleDraft!==true
        || !previousCopy?.wechat_channels || !isDeepStrictEqual(snapshot.content.platformCopy?.wechat_channels,previousCopy.wechat_channels)
        || copyRevision?.wechat_channels!==undefined))reject();
    const expectedCopy=copyRevision===undefined?previousCopy:{...previousCopy,...copyRevision};
    if((copyRevision!==undefined||snapshot.content?.platformCopy!==undefined)&&!isDeepStrictEqual(snapshot.content?.platformCopy,expectedCopy))reject();
    for(const key of ['title','subtitle']){
      const expected=request.coverRevision[key]??base.snapshot?.content?.[key]??base.snapshot?.cover?.[key]??(key==='title'?base.snapshot?.topic:undefined);
      if(expected!==undefined&&snapshot.content?.[key]!==expected)reject();
    }
    const edited=snapshot.content?.editedCover;
    if(edited!==undefined){
      const binding=edited.binding,refs=request.draftRefs,target=snapshot.targets[0];
      const owner=inheritedCopyCovers(work,base).find(({pin})=>pin.platform===target?.platform&&pin.orientation===target?.orientation)?.version??base;
      const sources=owner.receipt?.artifacts?.filter(a=>a.kind==='cover'&&a.platform===target?.platform&&a.orientation===target?.orientation)??[];
      const source=sources[0],awaitingOutput=pending&&current===version&&current.status==='RESERVED'&&current.artifacts.length===0;
      if(!request.coverRevision.editedCover||Object.keys(request.coverRevision).join()!=='editedCover'||snapshot.targets.length!==1
        ||refs?.length!==1||binding?.workId!==work.workId||binding.workVersion!==current.baseVersion
        ||binding.draftId!==refs[0].draftId||binding.draftVersion!==refs[0].version
        ||binding.target?.platform!==target.platform||binding.target?.orientation!==target.orientation
        ||sources.length!==1||source.sha256!==binding.sourceSha256||!owner.artifacts?.some(a=>a.sha256===source.sha256
          &&['image','cover'].includes(a.kind)&&resolve(work.cwd,a.path)===resolve(owner.receipt.output_root,source.path))
        ||!awaitingOutput&&(!current.artifacts?.some(a=>a.sha256===edited.image?.sha256&&['image','cover'].includes(a.kind))
          ||!current.artifacts?.some(a=>a.sha256===edited.project?.sha256)))reject();
    }else if(request.coverRevision.editedCover!==undefined)reject();
    if(request.coverRevision.frameSeconds!==undefined&&snapshot.source?.frameSeconds!==request.coverRevision.frameSeconds)reject();
    current=base;
  }
  const receipt=current.receipt;
  const receiptBacked=current.status==='COMPLETED'&&receipt?.schema_version==='baishang-video-settings-render.v1'
    &&receipt.operation_id===current.operationId&&receipt.version===current.version&&receipt.work_id===work.workId
    &&receipt.task_id===work.task.taskId&&receipt.session_id===work.task.sessionId
    &&current.artifacts?.some(a=>a.kind==='video'&&receipt.artifacts?.some(b=>b.kind==='video'&&b.sha256===a.sha256));
  let artifact;
  // A stale delivery projection cannot supersede the completed version's own receipt and unique video.
  try{artifact=selectPlaybackArtifact(receiptBacked?{...current,record:null}:current);}catch{reject();}
  for(const entry of chain){
    const source=entry.snapshot.source;
    if(source?.kind!=='video'||source.sha256!==artifact.sha256||source.path!==resolve(work.cwd,artifact.path))reject();
  }
  return {version:current,artifact};
}

/** Resolve own and inherited covers against their producing version's receipt and artifact list. */
function declaredCovers(work,base) {
  const receipt=base.receipt;
  return (receipt?.artifacts??[]).filter(a=>a.kind==='cover').map(declared=>{
    const {platform,orientation,sha256}=declared,path=resolve(receipt.output_root,declared.path);
    const pin={platform,orientation,sha256,path,snapshotSha256:receipt.snapshot?.sha256};
    const artifact=base.artifacts.find(a=>['image','cover'].includes(a.kind)&&a.sha256===sha256&&resolve(work.cwd,a.path)===path);
    const projects=receipt.artifacts.filter(a=>a.kind==='receipt'&&a.role==='cover-project'&&a.platform===platform&&a.orientation===orientation);
    const project=projects[0];
    const projectArtifact=project&&base.artifacts.find(a=>a.sha256===project.sha256&&resolve(work.cwd,a.path)===resolve(receipt.output_root,project.path));
    if(!artifact||projects.length>1||project&&!projectArtifact)reject();
    return {version:base,artifact,pin,declared,projectArtifact};
  });
}

export function inheritedCopyCovers(work,version) {
  const snapshot=version.snapshot,pins=snapshot?.subtitleCoverPins??snapshot?.reusedCovers;
  if(pins===undefined)return [];
  const request=version.identities?.workActionRequest;
  const parent=work.versions.find(v=>v.version===version.baseVersion&&v.version<version.version);
  if(!Array.isArray(pins)||!parent||parent.status!=='COMPLETED'||request?.workId!==work.workId||
    request.version!==parent.version||request.operationId!==version.operationId)reject();
  const ancestors=[...declaredCovers(work,parent),...inheritedCopyCovers(work,parent)];
  const supplement=request.action==='repair'&&request.coverRevision&&Object.keys(request.coverRevision).length===0&&
    !request.draftRefs?.length&&request.targets?.length&&request.targets.every(t=>t.kind==='cover')&&isDeepStrictEqual(request.targets,snapshot.targets);
  if(snapshot.subtitleCoverPins!==undefined){
    const target=request.action==='reviseSubtitle'?'subtitle':request.action==='repair'&&request.musicOnly===true&&request.draftRefs?.length===1&&!request.targets&&!request.coverRevision?'editing':null;
    const repeated=request.action==='repair'&&!request.musicOnly&&!request.coverRevision&&request.targets===undefined&&!request.draftRefs?.length&&
      Array.isArray(parent.snapshot?.subtitleCoverPins)&&isDeepStrictEqual(snapshot.targets,parent.snapshot.targets);
    if(snapshot.reusedCovers!==undefined||!Array.isArray(snapshot.targets))reject();
    if(supplement){
      inheritedCoverVideo(work,version,{pending:true});
      if(!ancestors.length||snapshot.targets.some(t=>ancestors.some(({pin})=>pin.platform===t.platform&&pin.orientation===t.orientation)))reject();
    }else if((!target&&!repeated)||target&&!snapshot.targets.some(t=>t.kind===target)||snapshot.targets.some(t=>t.kind==='cover')||
      version.artifacts?.some(f=>f.kind==='cover'))reject();
  }else if(Object.keys(request.coverRevision??{}).join()!=='platformCopy'||request.targets!==undefined||
    request.draftRefs?.length||version.artifacts?.some(f=>['cover','image'].includes(f.kind)))reject();
  if(ancestors.length!==pins.length)reject();
  const seen=new Set();
  return pins.map(pin=>{
    const row=ancestors.find(cover=>isDeepStrictEqual(cover.pin,pin));
    if(!row||seen.has(row))reject();
    seen.add(row);
    return row;
  });
}

export function matchesReusedCoverMappings(platforms,run,pins,artifacts=[],snapshotSha256) {
  const created=artifacts.filter(a=>a.kind==='cover').map(a=>({...a,path:resolve(run,a.path),snapshotSha256}));
  const covers=[...pins,...created];
  const entries=Object.entries(platforms??{}).flatMap(([platform,value])=>Object.entries(value?.covers??{}).map(([role,cover])=>({platform,role,cover})));
  return entries.length===covers.length&&new Set(covers.map(p=>p.platform+'/'+p.orientation)).size===covers.length&&covers.every(pin=>entries.some(({platform,role,cover})=>platform===pin.platform
    &&role===(pin.orientation==='vertical'?'portrait_3_4':'landscape_4_3')
    &&cover?.path===relative(run,pin.path)&&cover.sha256===pin.sha256
    &&cover.orientation===pin.orientation&&cover.snapshot_sha256===pin.snapshotSha256));
}
