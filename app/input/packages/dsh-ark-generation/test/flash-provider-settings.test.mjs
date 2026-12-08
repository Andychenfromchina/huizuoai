import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVideoProviderStore } from '../lib/provider-config.js';

const flash = 'doubao-seedance-2-5-flash-261115';
const standard = 'doubao-seedance-2-5-260628';
const preset = {ratio:'adaptive',resolution:'480p',format:'mov',duration:-1,seconds:24,generateAudio:false,count:8};

test('Flash preset and real connection evidence follow the member, immutable key and endpoint across edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'video-provider-store-'));
  t.after(() => rm(directory, {recursive:true,force:true}));
  let memberId = 'test-A', evidence;
  const accountOwner = () => ({platformOrigin:'https://example.invalid',memberId});
  const options = {path:join(directory,'config.json'),captureOwner:()=>({accountOwner:accountOwner(),assertCurrent(){}}),
    describeCredential:async()=>({configured:true,writable:true,source:'os-secure'}),
    queryCredentialWrite:async(ref,operationId)=>({ref,operationId,status:'confirmed',accountOwner:accountOwner()}),
    readVerification:async()=>evidence};
  let store=createVideoProviderStore(options);
  const save = async (data) => {
    const operationId=randomUUID(), snapshot=await store.read();
    const started=await store.mutate({...data,operationId,expectedRevision:snapshot.revision});
    await store.activate({operationId,expectedRevision:started.revision});
    return (await store.read()).providers.find(item=>item.id===started.pending.configId);
  };
  let profile=await save({action:'create',kind:'volcengine-ark',name:'Example',model:flash,flashPreset:preset,endpointId:'ep-first'});
  assert.deepEqual(profile.flashPreset,preset);
  const id=profile.id, update=(patch)=>save({action:'update',id,name:'Renamed',model:flash,endpointId:'ep-first',rotateCredential:false,...patch});
  const binding=await store.select(id,flash);
  assert.deepEqual(await store.resolveFlashPreset(binding),preset);
  await assert.rejects(store.select(id,standard),{code:'MODEL_MISMATCH'});
  const operationId=randomUUID();
  evidence={accountOwner:accountOwner(),configId:id,revision:binding.revision,credentialRef:binding.credentialRef,modelId:flash,
    verificationKind:'model-call',operationId,verifiedAt:5,status:'passed'};
  await store.recordVerification({binding,verificationKind:'model-call',operationId});
  profile=await update({flashPreset:{...preset,count:1}});
  const verified = (p)=>p.verification.some(x=>x.modelId===flash && x.connectionMatched===true && x.status==='passed');
  assert.equal(verified(profile),true);
  await store.recordVerification({binding,verificationKind:'model-call',operationId});
  await assert.rejects(update({model:standard}),{code:'MODEL_MISMATCH'});
  // A subsequent owned task can report a different underlying supplier model for the same endpoint.
  evidence={...evidence,actualModel:standard,status:'failed',verifiedAt:9};
  const mismatch=await store.recordVerification({binding,verificationKind:'model-call',operationId});
  assert.equal(mismatch.actualModel,standard);
  const wrongConnection=(await store.read()).providers[0];
  assert.equal(wrongConnection.endpointModel,standard);
  await assert.rejects(store.select(id,flash),{code:'MODEL_MISMATCH'});
  await assert.rejects(update({}),{code:'MODEL_MISMATCH'});
  assert.equal((await store.resolveBinding(binding)).model,flash);
  await assert.rejects(store.assertEndpointModel(binding),{code:'MODEL_MISMATCH'});
  await assert.rejects(store.resolveActiveSelection({configId:id,revision:wrongConnection.revision,model:flash,endpointId:'ep-first'}),{code:'MODEL_MISMATCH'});
  // An unrecognized model or a contradicting status cannot change the trusted connection evidence.
  evidence={...evidence,actualModel:'ep-first',verifiedAt:10};
  await assert.rejects(store.recordVerification({binding,verificationKind:'model-call',operationId}),{code:'VERIFICATION_UNCONFIRMED'});
  evidence={...evidence,actualModel:flash,status:'failed'};
  await assert.rejects(store.recordVerification({binding,verificationKind:'model-call',operationId}),{code:'VERIFICATION_UNCONFIRMED'});
  // Correcting the actual model or changing the endpoint is still possible.
  await update({model:standard});
  assert.equal((await store.select(id,standard)).model,standard);
  store=createVideoProviderStore(options);
  assert.deepEqual(await store.resolveFlashPreset(binding),preset);
  assert.equal((await store.read()).providers[0].flashPreset.count,1);
  assert.equal(verified(await update({endpointId:'ep-next'})),false);
  assert.equal(verified(await update({rotateCredential:true})),false);
  await assert.rejects(update({flashPreset:{...preset,count:9}}),{code:'INVALID_FLASH_PRESET'});
  memberId='test-B';
  assert.deepEqual((await store.read()).providers,[]);
});
