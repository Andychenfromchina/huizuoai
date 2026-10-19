import {canonicalDigest,ArkBridgeError} from './executor.js';
import {readBundledGenerationContracts} from './prepare.js';

// Current account/provider configuration comes from Host, never model/tool URL
// input. Catalog/price/host snapshots are not an extra media-download approval.
export function captureGenerationProfile(config,assertProfile) {
  const fail=()=>{throw new ArkBridgeError('GENERATION_PROFILE_UNTRUSTED','当前生成配置不可用',409);};
  if(!config||typeof assertProfile!=='function')fail();
  const check=()=>{
    const result=assertProfile();
    if(result?.then){Promise.resolve(result).catch(()=>{});fail();}
    if(result===false)fail();
  };
  check();
  return Object.freeze({check,
    async readContracts(){check();const value=await readBundledGenerationContracts(config.generationContracts);check();return value;},
    async resolveMediaHosts(job,provider){
      check();
      // Rebuilt config objects/revision metadata do not change the actual route.
      const fields=['configId','kind','baseUrl','model','endpointId','credentialRef'];
      const binding=value=>Object.fromEntries(fields.map(key=>[key,value?.[key]??null]));
      if(!job?.provider_binding||!provider||canonicalDigest(binding(job.provider_binding))!==canonicalDigest(binding(provider)))fail();
      return Object.freeze(Array.isArray(config.generationMediaHosts)?[...config.generationMediaHosts]:[]);
    }
  });
}
