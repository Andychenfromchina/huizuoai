import {resolve} from 'node:path';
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
      ||!snapshot?.targets?.length||snapshot.targets.some(t=>t.kind!=='cover')
      ||['editing','clip','composition','subtitleRevision','dialoguePlan','asr'].some(k=>snapshot[k]!=null)
      ||Object.keys(snapshot.content??{}).some(k=>!['title','subtitle','editedCover'].includes(k))
      ||current.artifacts?.some(a=>a.kind==='video'))reject();
    chain.push(current);
    const base=work.versions.find(v=>v.version===current.baseVersion);
    if(!base||base.status!=='COMPLETED')reject();
    for(const key of ['title','subtitle']){
      const expected=request.coverRevision[key]??base.snapshot?.content?.[key]??base.snapshot?.cover?.[key]??(key==='title'?base.snapshot?.topic:undefined);
      if(expected!==undefined&&snapshot.content?.[key]!==expected)reject();
    }
    const edited=snapshot.content?.editedCover;
    if(edited!==undefined){
      const binding=edited.binding,refs=request.draftRefs,target=snapshot.targets[0];
      if(!request.coverRevision.editedCover||Object.keys(request.coverRevision).join()!=='editedCover'||snapshot.targets.length!==1
        ||refs?.length!==1||binding?.workId!==work.workId||binding.workVersion!==current.baseVersion
        ||binding.draftId!==refs[0].draftId||binding.draftVersion!==refs[0].version
        ||binding.target?.platform!==target.platform||binding.target?.orientation!==target.orientation
        ||!base.artifacts?.some(a=>a.sha256===binding.sourceSha256&&['image','cover'].includes(a.kind))
        ||!current.artifacts?.some(a=>a.sha256===edited.image?.sha256&&['image','cover'].includes(a.kind))
        ||!current.artifacts?.some(a=>a.sha256===edited.project?.sha256))reject();
    }else if(request.coverRevision.editedCover!==undefined)reject();
    if(request.coverRevision.frameSeconds!==undefined&&snapshot.source?.frameSeconds!==request.coverRevision.frameSeconds)reject();
    current=base;
  }
  let artifact;
  try{artifact=selectPlaybackArtifact(current);}catch{reject();}
  for(const entry of chain){
    const source=entry.snapshot.source;
    if(source?.kind!=='video'||source.sha256!==artifact.sha256||source.path!==resolve(work.cwd,artifact.path))reject();
  }
  return {version:current,artifact};
}
