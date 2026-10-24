import {deliveryProjectionRecordFromEvent} from './projection.js';
import {digest} from './work-store.js';
import {recordPerformance} from './performance.js';
/** Disposable query projection. No credentials, grants, or execution authority are cached here. */
export function createDeliveryHistoryProjection(){
  const cache=new Map();let scope,exceeded=false;
  function reuse(sessionId,control,version,started){
    control.check();
    const old=scope===control.scope?cache.get(sessionId):undefined;
    if(!old||!version?.unchanged)return;
    const header=version.header;control.check();
    const reused={...old,header,sourceVersion:version};cache.delete(sessionId);cache.set(sessionId,reused);
    recordPerformance('history.cache-hit',performance.now()-started);return reused;
  }
  return {
    clear(){cache.clear();scope=undefined;exceeded=false;},
    capacityExceeded(identity){return scope===identity&&exceeded;},
    retain(ids,identity){if(scope===identity)for(const id of cache.keys())if(!ids.has(id))cache.delete(id);},
    has(sessionId,identity){return scope===identity&&cache.has(sessionId);},
    versions(identity){return scope===identity?new Map([...cache].map(([id,row])=>[id,row.sourceVersion])):new Map();},
    // The caller must consume a batch hit synchronously, before any subsequent await.
    readCached(sessionId,control){return reuse(sessionId,control,control.sourceVersion,performance.now());},
    async read(source,sessionId,control){
      const started=performance.now(),identity=control.scope;
      if(scope!==identity){cache.clear();scope=identity;exceeded=false;}
      if(typeof source.observeSession!=='function'){
        exceeded=true;
        const loaded=await source.readSession(sessionId);control.check();
        return {header:loaded.session,inheritedEventCount:loaded.inheritedEventCount,
          rows:loaded.events.flatMap(event=>{const record=event.seq>=loaded.inheritedEventCount&&deliveryProjectionRecordFromEvent(event);return record?[{record,seq:event.seq,turn:event.data.turn}]:[];})};
      }
      const old=cache.get(sessionId);
      const version=typeof source.observeSessionVersion==='function'?await source.observeSessionVersion(sessionId,old?.sourceVersion,control.signal):undefined;
      control.check();
      const reused=reuse(sessionId,control,version,started);
      if(reused)return reused;
      const observed=await source.observeSession(sessionId,{signal:control.signal,projectionMode:'none'});
      try{
        control.check();const header=observed.header,cursor=observed.cursor,inherited=observed.inheritedEventCount;
        const instance=observed.source==='live'?control.sessionInstance?.(sessionId):undefined;
        const same=old?.header===header&&old.inheritedEventCount===inherited&&
          (observed.source==='live'?instance!==undefined&&old.instance===instance:old.revision===observed.revision);
        if(!version&&same&&old.cursor===cursor){cache.delete(sessionId);cache.set(sessionId,old);recordPerformance('history.cache-hit',performance.now()-started);return old;}
        const incremental=same&&observed.source==='live'&&cursor>old.cursor;
        const rows=incremental?old.rows.slice():[],events=observed.events;
        const start=incremental?Math.max(inherited,old.cursor+1):inherited;
        for(let i=start;i<events.length;i++){
          const event=events[i],record=deliveryProjectionRecordFromEvent(event);
          if(record)rows.push({record,seq:event.seq,turn:event.data.turn});
        }
        control.check();
        const after=version?await source.observeSessionVersion(sessionId,version,control.signal):undefined;
        control.check();
        const stable=after?.unchanged&&after.source===observed.source&&digest(after.header)===digest(header)&&
          (observed.source==='live'?after.cursor===cursor:after.revision===observed.revision);
        const projected={header,inheritedEventCount:inherited,cursor,instance,revision:observed.revision,rows,pin:digest(rows),
          sourceVersion:stable?after:undefined};
        const bytes=Buffer.byteLength(JSON.stringify(rows));cache.delete(sessionId);
        if(bytes>32*1024*1024)exceeded=true;
        if(bytes<=32*1024*1024){cache.set(sessionId,{...projected,bytes});
          let total=0;for(const row of cache.values())total+=row.bytes;
          while(cache.size>4096||total>32*1024*1024){exceeded=true;const first=cache.keys().next().value;total-=cache.get(first).bytes;cache.delete(first);}}
        recordPerformance('history.project',performance.now()-started);recordPerformance('history.events',0,events.length-start);
        return projected;
      }finally{observed[Symbol.dispose]();}
    }
  };
}
