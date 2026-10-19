import {createHash,randomUUID} from 'node:crypto';

const DOMAIN='HUIZUO_SEEDANCE_PAID_GENERATION',HASH=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9-]{36}$/;
const text=(v,max=128)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');
const error=code=>Object.assign(new Error(code),{code,status:409});
const demand=(yes,code='PAID_CONFIRMATION_INVALID')=>{if(!yes)throw error(code);};
const units=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,29})$/.test(v);
const snapshot=v=>JSON.parse(JSON.stringify(v));
function money(v) {const n=BigInt(v),f=(n%1000000n).toString().padStart(6,'0').replace(/0+$/,'');return (n/1000000n).toString()+(f?'.'+f:'');}

// One shared codec for both ends of the private child IPC; no public route.
export function validatePaidConfirmation(binding,card,now=Date.now()) {
  demand(exact(binding,['schema_version','domain','owner_id','owner_generation','job_id','job_version','job_digest',
    'preparation_sha256','quote_sha256','rights_sha256','max_amount_units','currency','amount_scale','expires_at','scope','consumption']));
  demand(binding.schema_version==='ark-native-paid-confirmation.v1'&&binding.domain===DOMAIN&&
    HASH.test(binding.owner_id)&&Number.isSafeInteger(binding.owner_generation)&&binding.owner_generation>=0&&
    text(binding.job_id)&&/^V[1-9][0-9]{0,3}$/.test(binding.job_version)&&
    ['job_digest','preparation_sha256','quote_sha256','rights_sha256'].every(k=>HASH.test(binding[k]))&&
    units(binding.max_amount_units)&&BigInt(binding.max_amount_units)>0n&&binding.currency==='CNY'&&binding.amount_scale===1000000&&
    binding.scope==='PAID_VIDEO_GENERATION_ONLY'&&binding.consumption==='SINGLE_USE');
  demand(typeof binding.expires_at==='string'&&Number.isFinite(Date.parse(binding.expires_at))&&Date.parse(binding.expires_at)>now,'QUOTE_EXPIRED');
  demand(exact(card,['schemaVersion','kind','jobId','jobVersion','model','provider','spec','characters','catalogRevision','estimate',
    'quoteSha256','confirmationBindingSha256','expiresAt','requiresNativePaidConfirmation','providerBill','memberCharge']));
  demand(card.schemaVersion===1&&card.kind==='seedance_quote'&&card.jobId===binding.job_id&&card.jobVersion===binding.job_version&&text(card.model)&&
    exact(card.provider,['displayName'])&&text(card.provider.displayName,64)&&exact(card.spec,['resolution','ratio','durationSeconds','generateAudio'])&&
    /^(?:\d{3,4}p|4k)$/.test(card.spec.resolution)&&/^(?:\d{1,2}:\d{1,2}|adaptive)$/.test(card.spec.ratio)&&
    Number.isSafeInteger(card.spec.durationSeconds)&&(card.spec.durationSeconds===-1||card.spec.durationSeconds>0&&card.spec.durationSeconds<=600)&&typeof card.spec.generateAudio==='boolean'&&
    Array.isArray(card.characters)&&[1,2].includes(card.characters.length)&&card.characters.every(c=>exact(c,['name','usesVoice'])&&text(c.name,64)&&typeof c.usesVoice==='boolean')&&
    Number.isSafeInteger(card.catalogRevision)&&card.catalogRevision>0&&exact(card.estimate,['currency','scale','minUnits','maxUnits','basis'])&&
    card.estimate.currency==='CNY'&&card.estimate.scale===1000000&&card.estimate.basis==='ESTIMATE_ONLY'&&units(card.estimate.minUnits)&&
    card.estimate.maxUnits===binding.max_amount_units&&BigInt(card.estimate.minUnits)<=BigInt(card.estimate.maxUnits)&&
    card.quoteSha256===binding.quote_sha256&&card.confirmationBindingSha256===digest(binding)&&card.expiresAt===binding.expires_at&&
    card.requiresNativePaidConfirmation===true&&card.providerBill==='UNKNOWN'&&card.memberCharge==='UNKNOWN');
  return {bindingSha256:digest(binding),cardSha256:digest(card)};
}

export function createNativePaidConfirmationMain({show,getWindow,send,assertCurrent,now=Date.now}) {
  let closed=false,active;
  const current=()=>{demand(!closed,'PAID_CONFIRMATION_CLOSED');demand(assertCurrent()===undefined,'PAID_CONFIRMATION_STALE');};
  const reply=async value=>{current();await send(value);current();};
  async function present(message) {
    let binding,card,hashes,controller,window,timer;
    try {
      current();demand(UUID.test(message.requestId)&&exact(message,['type','requestId','binding','card']));
      binding=snapshot(message.binding);card=snapshot(message.card);hashes=validatePaidConfirmation(binding,card,now());
      demand(!active,'PAID_CONFIRMATION_BUSY');
      window=getWindow();demand(window&&!window.isDestroyed(),'PAID_CONFIRMATION_WINDOW_UNAVAILABLE');
      controller=new AbortController();active={requestId:message.requestId,controller};
      timer=setTimeout(()=>controller.abort(),Math.min(2147483647,Date.parse(binding.expires_at)-now()));
      const onClose=()=>controller.abort();window.once('closed',onClose);
      let result;
      try {
        current();
        result=await show(window,{type:'question',title:'确认付费生成视频',message:'是否按以下费用上限生成一次视频？',
          detail:[card.provider.displayName+' · '+card.model,card.jobVersion+' · '+card.spec.resolution+' · '+(card.spec.ratio==='adaptive'?'自适应画幅':card.spec.ratio)+' · '+(card.spec.durationSeconds===-1?'自适应时长':card.spec.durationSeconds+' 秒'),
            card.characters.map(c=>c.name+(c.usesVoice?'（使用声音）':'（无台词）')).join('、'),
            '预计费用：¥'+money(card.estimate.minUnits)+' 至 ¥'+money(card.estimate.maxUnits),
            '本次费用上限：¥'+money(binding.max_amount_units),
            '这是一次付费生成。实际费用以供应商账单为准；停止本地收集不等于供应商取消或退款。'].join('\n'),
          buttons:['取消','付费生成一次'],defaultId:0,cancelId:0,noLink:true,signal:controller.signal});
        current();
      } finally {window.removeListener('closed',onClose);}
      demand(!controller.signal.aborted&&!window.isDestroyed(),'PAID_CONFIRMATION_CANCELLED');
      validatePaidConfirmation(binding,card,now());
      if(result?.response!==1)throw error('PAID_CONFIRMATION_CANCELLED');
      const event={schema_version:'ark-native-paid-event.v1',domain:DOMAIN,kind:'NATIVE_GENERATE',
        request_id:message.requestId,binding_sha256:hashes.bindingSha256,card_sha256:hashes.cardSha256,nonce:randomUUID(),approved_at:new Date(now()).toISOString()};
      await reply({type:'seedance-paid-confirmation-result',requestId:message.requestId,ok:true,event});
    } catch(e) {
      if(UUID.test(message?.requestId))await reply({type:'seedance-paid-confirmation-result',requestId:message.requestId,ok:false,
        code:['QUOTE_EXPIRED','PAID_CONFIRMATION_CANCELLED','PAID_CONFIRMATION_BUSY','PAID_CONFIRMATION_WINDOW_UNAVAILABLE'].includes(e?.code)?e.code:'PAID_CONFIRMATION_INVALID'}).catch(()=>{});
    } finally {clearTimeout(timer);if(active?.controller===controller)active=undefined;}
  }
  return {
    handle(message) {
      if(message?.type==='seedance-paid-confirmation-cancel') {
        if(exact(message,['type','requestId'])&&message.requestId===active?.requestId)active.controller.abort();
        return true;
      }
      if(message?.type!=='seedance-paid-confirmation-request')return false;
      void present(message);return true;
    },
    close(){closed=true;active?.controller.abort();active=undefined;}
  };
}

export function createNativePaidConfirmationHost({send,assertCurrent,now=Date.now}) {
  let closed=false;const pending=new Map(),proofs=new WeakMap();
  const current=()=>{demand(!closed,'PAID_CONFIRMATION_CLOSED');demand(assertCurrent()===undefined,'PAID_CONFIRMATION_STALE');};
  function settle(id,e,value) {
    const item=pending.get(id);if(!item)return;
    pending.delete(id);clearTimeout(item.timer);item.signal?.removeEventListener('abort',item.abort);
    if(e)item.reject(e);else item.resolve(value);
  }
  const service=Object.freeze({
    async confirm(bindingInput,cardInput,{signal,assertCurrent:checkOwner}={}) {
      current();demand(typeof checkOwner==='function');signal?.throwIfAborted();demand(checkOwner()===undefined);
      const binding=snapshot(bindingInput),card=snapshot(cardInput),hashes=validatePaidConfirmation(binding,card,now()),requestId=randomUUID();
      const check=()=>{current();signal?.throwIfAborted();demand(checkOwner()===undefined,'PAID_CONFIRMATION_STALE');validatePaidConfirmation(binding,card,now());};
      const event=await new Promise((resolve,reject)=>{
        const abort=()=>{settle(requestId,error('PAID_CONFIRMATION_CANCELLED'));void send({type:'seedance-paid-confirmation-cancel',requestId}).catch(()=>{});};
        const timer=setTimeout(abort,Math.min(2147483647,Date.parse(binding.expires_at)-now()));
        pending.set(requestId,{binding,card,hashes,check,resolve,reject,signal,abort,timer});signal?.addEventListener('abort',abort,{once:true});
        if(signal?.aborted){abort();return;}
        Promise.resolve().then(()=>{check();return send({type:'seedance-paid-confirmation-request',requestId,binding,card});})
          .catch(e=>settle(requestId,e));
      });
      check();
      const proof=Object.freeze({humanEventSha256:digest(event),nonce:event.nonce,approvedAt:event.approved_at,bindingSha256:hashes.bindingSha256});
      proofs.set(proof,{check,bindingSha256:hashes.bindingSha256});return proof;
    },
    verify(proof,binding) {
      const original=proof&&proofs.get(proof);if(!original)return false;
      try{original.check();return original.bindingSha256===digest(binding);}catch{return false;}
    }
  });
  return {service,
    handle(message) {
      if(message?.type!=='seedance-paid-confirmation-result')return false;
      const item=pending.get(message.requestId);if(!item)return true;
      try {
        item.check();
        if(message.ok!==true)throw error(['QUOTE_EXPIRED','PAID_CONFIRMATION_CANCELLED','PAID_CONFIRMATION_BUSY','PAID_CONFIRMATION_WINDOW_UNAVAILABLE'].includes(message.code)?message.code:'PAID_CONFIRMATION_INVALID');
        demand(exact(message,['type','requestId','ok','event']));
        const event=message.event;
        demand(exact(event,['schema_version','domain','kind','request_id','binding_sha256','card_sha256','nonce','approved_at'])&&
          event.schema_version==='ark-native-paid-event.v1'&&event.domain===DOMAIN&&event.kind==='NATIVE_GENERATE'&&
          event.request_id===message.requestId&&event.binding_sha256===item.hashes.bindingSha256&&event.card_sha256===item.hashes.cardSha256&&
          UUID.test(event.nonce)&&typeof event.approved_at==='string'&&Number.isFinite(Date.parse(event.approved_at))&&
          Date.parse(event.approved_at)<=now()&&Date.parse(event.approved_at)<Date.parse(item.binding.expires_at));
        settle(message.requestId,null,snapshot(event));
      } catch(e){settle(message.requestId,e);}
      return true;
    },
    close(){closed=true;for(const id of pending.keys()){settle(id,error('PAID_CONFIRMATION_CLOSED'));void send({type:'seedance-paid-confirmation-cancel',requestId:id}).catch(()=>{});}}
  };
}

