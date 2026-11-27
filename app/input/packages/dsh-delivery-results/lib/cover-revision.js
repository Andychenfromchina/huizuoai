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
      ||Object.keys(snapshot.content??{}).some(k=>!['title','subtitle','editedCover','platformCopy'].includes(k))
      ||current.artifacts?.some(a=>a.kind==='video'))reject();
    chain.push(current);
    const base=work.versions.find(v=>v.version===current.baseVersion);
    if(!base||base.status!=='COMPLETED')reject();
    const previousCopy=base.snapshot?.content?.platformCopy,copyRevision=request.coverRevision.platformCopy;
    if(copyRevision!==undefined&&(!copyRevision||typeof copyRevision!=='object'||Array.isArray(copyRevision)
      ||!Object.keys(copyRevision).length||!previousCopy||Object.keys(copyRevision).some(platform=>!Object.hasOwn(previousCopy,platform))))reject();
    const expectedCopy=copyRevision===undefined?previousCopy:{...previousCopy,...copyRevision};
    if((copyRevision!==undefined||snapshot.content?.platformCopy!==undefined)&&!isDeepStrictEqual(snapshot.content?.platformCopy,expectedCopy))reject();
    for(const key of ['title','subtitle']){
      const expected=request.coverRevision[key]??base.snapshot?.content?.[key]??base.snapshot?.cover?.[key]??(key==='title'?base.snapshot?.topic:undefined);
      if(expected!==undefined&&snapshot.content?.[key]!==expected)reject();
    }
    const edited=snapshot.content?.editedCover;
    if(edited!==undefined){
      const binding=edited.binding,refs=request.draftRefs,target=snapshot.targets[0];
      const owner=inheritedCopyCovers(work,base)[0]?.version??base;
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

/** Copy-only revisions inherit the exact covers declared by their owning completed version. */
export function inheritedCopyCovers(work,version) {
  const pins=version.snapshot?.subtitleCoverPins??version.snapshot?.reusedCovers;
  if(pins===undefined)return [];
  if(!Array.isArray(pins))reject();
  let base=version;
  while(base.snapshot?.reusedCovers!==undefined||base.snapshot?.subtitleCoverPins!==undefined){
    const request=base.identities?.workActionRequest;
    const parent=work.versions.find(v=>v.version===base.baseVersion&&v.version<base.version);
    if(!parent||parent.status!=='COMPLETED')reject();
    if(base.snapshot.subtitleCoverPins!==undefined){
      const target=request?.action==='reviseSubtitle'?'subtitle':request?.action==='repair'&&request.musicOnly===true&&request.draftRefs?.length===1&&!request.targets&&!request.coverRevision?'editing':null;
      const repeated=request?.action==='repair'&&!request.musicOnly&&!request.coverRevision&&request.targets===undefined&&!request.draftRefs?.length
        && Array.isArray(parent.snapshot?.subtitleCoverPins)&&isDeepStrictEqual(base.snapshot.targets,parent.snapshot.targets);
      if((!target&&!repeated)||request.workId!==work.workId||request.version!==base.baseVersion
        ||request.operationId!==base.operationId||base.snapshot.reusedCovers!==undefined
        ||(target&&!base.snapshot.targets?.some(t=>t.kind===target))||!Array.isArray(base.snapshot.targets)||base.snapshot.targets.some(t=>t.kind==='cover')
        ||!isDeepStrictEqual(base.snapshot.subtitleCoverPins,pins)||base.artifacts?.some(f=>f.kind==='cover'))reject();
    }else if(Object.keys(request?.coverRevision??{}).join()!=='platformCopy'||request.targets!==undefined
      ||request.draftRefs?.length||!isDeepStrictEqual(base.snapshot.reusedCovers,pins)
      ||base.artifacts?.some(file=>['cover','image'].includes(file.kind)))reject();
    base=parent;
  }
  const receipt=base.receipt;
  const covers=receipt?.artifacts?.filter(file=>file.kind==='cover')??[];
  if(covers.length!==pins.length)reject();
  const matched=new Set();
  return pins.map(pin=>{
    if(!pin)reject();
    const declared=covers.find(file=>file.platform===pin.platform&&file.orientation===pin.orientation
      &&file.sha256===pin.sha256&&resolve(receipt.output_root,file.path)===pin.path);
    const artifact=base.artifacts.find(file=>['cover','image'].includes(file.kind)
      &&resolve(work.cwd,file.path)===pin.path&&file.sha256===pin.sha256);
    if(!declared||!artifact||matched.has(declared)||pin.snapshotSha256!==receipt.snapshot?.sha256)reject();
    matched.add(declared);
    const projects=receipt.artifacts.filter(file=>file.kind==='receipt'&&file.role==='cover-project'
      &&file.platform===pin.platform&&file.orientation===pin.orientation);
    const project=projects[0];
    const projectArtifact=project&&base.artifacts.find(file=>file.sha256===project.sha256&&resolve(work.cwd,file.path)===resolve(receipt.output_root,project.path));
    if(projects.length>1||project&&!projectArtifact)reject();
    return {version:base,artifact,pin,declared,projectArtifact};
  });
}

export function matchesReusedCoverMappings(platforms,run,pins) {
  const entries=Object.entries(platforms??{}).flatMap(([platform,value])=>Object.entries(value?.covers??{}).map(([role,cover])=>({platform,role,cover})));
  return entries.length===pins.length&&pins.every(pin=>entries.some(({platform,role,cover})=>platform===pin.platform
    &&role===(pin.orientation==='vertical'?'portrait_3_4':'landscape_4_3')
    &&cover?.path===relative(run,pin.path)&&cover.sha256===pin.sha256
    &&cover.orientation===pin.orientation&&cover.snapshot_sha256===pin.snapshotSha256));
}
