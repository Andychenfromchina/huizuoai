// Current-member preference metadata only. Native approval and the submission
// ledger remain the only paid-admission path.
const HASH=/^[a-f0-9]{64}$/;
const UNITS=/^(0|[1-9][0-9]{0,38})$/;
const QUOTE_UNITS=/^(0|[1-9][0-9]{0,79})$/;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const identity=value=>typeof value==='string'&&value.length>0&&value.length<=256&&!/[\u0000-\u001f\u007f]/.test(value);

export async function captureGenerationCostPolicy({service,ownerKey,ownerEpoch,assertCurrent,signal}) {
  if(typeof service?.call!=='function'||!HASH.test(ownerKey)||typeof assertCurrent!=='function')fail('COST_POLICY_UNAVAILABLE');
  let invalid=false;
  const check=()=>{
    if(invalid)fail('COST_POLICY_CHANGED');
    signal?.throwIfAborted();
    const result=assertCurrent();
    if(result===false||result?.then){result?.catch?.(()=>{});fail('COST_POLICY_AUTHORITY_INVALID');}
    signal?.throwIfAborted();
  };
  const read=async request=>{
    check();const response=await service.call(request,signal);check();
    if(response?.ok!==true||response.action!==request.action)fail(response?.error?.code==='MEMBER_CHANGED'?'MEMBER_CHANGED':'COST_POLICY_UNAVAILABLE');
    if(response.ownerKey!==ownerKey||!identity(response.ownerEpoch)||ownerEpoch!==undefined&&response.ownerEpoch!==ownerEpoch)fail('MEMBER_CHANGED');
    return response;
  };
  if(ownerEpoch===undefined){ownerEpoch=(await read({action:'read'})).ownerEpoch;check();}
  if(!identity(ownerEpoch))fail('MEMBER_CHANGED');
  const policyFrom=response=>{
    const p=response.costPolicy;
    if(!p||Object.keys(p).sort().join(',')!=='amount_scale,currency,max_amount_units,mode,ownerEpoch,revision'||
      p.ownerEpoch!==ownerEpoch||!HASH.test(p.revision)||p.currency!=='CNY'||p.amount_scale!==1000000||
      (p.mode==='always'?p.max_amount_units!==null:p.mode!=='threshold'||typeof p.max_amount_units!=='string'||!UNITS.test(p.max_amount_units)))fail('COST_POLICY_INVALID');
    return Object.freeze({ownerEpoch:p.ownerEpoch,revision:p.revision,mode:p.mode,currency:p.currency,
      amount_scale:p.amount_scale,max_amount_units:p.max_amount_units});
  };
  const policy=policyFrom(await read({action:'readCostPolicy',ownerEpoch}));check();
  return Object.freeze({
    policy,
    check,
    async assertCurrent(){
      try{
        check();const latest=policyFrom(await read({action:'readCostPolicy',ownerEpoch}));check();
        if(JSON.stringify(latest)!==JSON.stringify(policy))fail('COST_POLICY_CHANGED');
      }catch(error){invalid=true;throw error;}
    },
    // Call only with the trusted canonical quote's upper bound. This comparison
    // never verifies a quote, stores a grant or waives a native human event.
    assessUpperBound(maxUnits){
      check();
      if(maxUnits!==null&&(typeof maxUnits!=='string'||!QUOTE_UNITS.test(maxUnits)))fail('COST_QUOTE_INVALID');
      return Object.freeze({memberCostPolicyRevision:policy.revision,ownerEpoch,
        upperBoundKnown:maxUnits!==null,
        exceedsThreshold:policy.mode==='threshold'&&maxUnits!==null?BigInt(maxUnits)>BigInt(policy.max_amount_units):null,
        requiresNativeConfirmation:true});
    }
  });
}

