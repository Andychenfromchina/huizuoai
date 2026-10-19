import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,fsyncSync,lstatSync,openSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {ArkBridgeError,canonicalDigest,createHostBudgetController,openExistingHostBudgetController,readHostBudgetSummary} from './executor.js';

export const CAMPAIGN = Object.freeze({grantId:'BS-LIVE-20260909-01',capFen:10000,authorizationSha256:'2733ad4b914be03a8b4daa732ce248a23b09badcc8e14cbcddca046afb2f59b2'});
const HEX=/^[a-f0-9]{64}$/,ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Passive references to owners that completed the existing identity-checked open.
// Summary requests never open, register, import, or manufacture an owner.
const summaryOwners = new Set();
export function readExistingCampaignBudgetSummary() {
  if (summaryOwners.size !== 1) return Object.freeze({ ...readHostBudgetSummary(undefined), reason: summaryOwners.size ? 'OWNER_AMBIGUOUS' : 'OWNER_UNAVAILABLE' });
  const summary = readHostBudgetSummary(summaryOwners.values().next().value);
  if (summary.status === 'KNOWN' && (summary.grant_id !== CAMPAIGN.grantId || summary.cap_fen !== CAMPAIGN.capFen)) {
    return Object.freeze({ ...readHostBudgetSummary(undefined), reason: 'CAMPAIGN_IDENTITY_MISMATCH' });
  }
  return summary;
}
const MOUNT_KEY=Symbol.for('baishang.ark.host-campaign.mounts.v1');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(code,message)=>{throw new ArkBridgeError(code,message,409);};
function keys(value,names,label) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join('|')!==names.slice().sort().join('|'))fail('CAMPAIGN_INPUT_INVALID',label);
}
function privateRoot(root) {
  if(typeof root!=='string'||!isAbsolute(root)||realpathSync(root)!==root)fail('CAMPAIGN_PATH_INVALID','Host stateRoot must be an existing canonical absolute directory');
  const s=lstatSync(root);
  if(!s.isDirectory()||(s.mode&0o077)!==0||s.uid!==process.getuid())fail('CAMPAIGN_PATH_INVALID','Host stateRoot must be private and owned by this Host user');
  return root;
}
function privateBytes(path,expectedSha256) {
  if(typeof expectedSha256!=='string'||!HEX.test(expectedSha256))fail('CAMPAIGN_RECORD_DRIFT','private record requires an independently bound SHA-256 string');
  if(typeof path!=='string'||!isAbsolute(path)||realpathSync(dirname(path))!==dirname(path))fail('CAMPAIGN_PATH_INVALID','private record path must be canonical');
  const s=lstatSync(path);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size>64*1024)fail('CAMPAIGN_RECORD_INVALID','record must be one bounded private regular file');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const bytes=readFileSync(fd);if(sha(bytes)!==expectedSha256)fail('CAMPAIGN_RECORD_DRIFT','record SHA does not match the independent Host input');return bytes;}finally{closeSync(fd);}
}
function parsed(bytes) {try{return JSON.parse(bytes.toString('utf8'));}catch{fail('CAMPAIGN_RECORD_INVALID','record is not JSON');}}
function syncDirectory(root) {const fd=openSync(root,constants.O_RDONLY);try{fsyncSync(fd);}finally{closeSync(fd);}}
function writeNew(path,bytes) {const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}syncDirectory(dirname(path));}
function recordProof(recordPath,expectedSha256,storagePath,operation,input) {
  const record=parsed(privateBytes(recordPath,expectedSha256));
  keys(record,['schema','recordId','source','storagePath','operation','input','inputSha256'],'operator record keys');
  keys(record.source,['kind','campaignId','authorizationSha256'],'operator source keys');
  if(record.schema!=='baishang-host-operator-record.v1'||!ID.test(record.recordId)||record.source.kind!=='codex-current-user'||record.source.campaignId!==CAMPAIGN.grantId||record.source.authorizationSha256!==CAMPAIGN.authorizationSha256||record.storagePath!==storagePath||record.operation!==operation||record.inputSha256!==canonicalDigest(input)||canonicalDigest(record.input)!==record.inputSha256)fail('CAMPAIGN_OPERATOR_UNBOUND','operator record must bind the current Codex campaign, exact operation/input and one Host storage path');
  return {operation,inputSha256:record.inputSha256,authorizationSha256:CAMPAIGN.authorizationSha256,sourceId:record.recordId,proofSha256:expectedSha256};
}
function paths(stateRoot) {return {storagePath:join(stateRoot,'campaign-budget.sqlite'),receiptPath:join(stateRoot,'campaign-import.json'),sourcePath:join(stateRoot,'campaign-source-record.json')};}
function identity(path) {const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid())fail('CAMPAIGN_LEDGER_IDENTITY_DRIFT','ledger identity is not private/regular');return {dev:s.dev,ino:s.ino};}
function operatorChannel() {
  let active;
  return {
    authorizeOperator(operation,input) {
      if(!active||active.operation!==operation||active.inputSha256!==canonicalDigest(input))fail('CAMPAIGN_OPERATOR_REQUIRED','operation requires a separately SHA-bound Host-owned receipt');
      return active;
    },
    invoke(controller,proof,input) {
      if(active)fail('CAMPAIGN_OPERATOR_REENTRANT','operator channel cannot nest');
      active=proof;try{return controller.operator[proof.operation](input);}finally{active=undefined;}
    }
  };
}

// Initial registration is an explicit operator call, never plugin startup.
// The fsynced IMPORTING identity is intentionally not auto-replayed after a crash.
export function importCampaign({stateRoot,authorizationPath,operatorRecordPath,operatorRecordSha256,now=()=>Date.now()}) {
  privateRoot(stateRoot);const p=paths(stateRoot);
  if(sha(readFileSync(authorizationPath))!==CAMPAIGN.authorizationSha256)fail('CAMPAIGN_AUTHORIZATION_DRIFT','current Codex campaign source differs');
  const input={grantId:CAMPAIGN.grantId,capFen:CAMPAIGN.capFen};
  const proof=recordProof(operatorRecordPath,operatorRecordSha256,p.storagePath,'registerGrant',input);
  for(const path of Object.values(p))try{lstatSync(path);fail('CAMPAIGN_ALREADY_INITIALIZED','existing identity or ledger must be reopened/recovered, never re-granted');}catch(error){if(error?.code!=='ENOENT')throw error;}
  const initial={schema:'baishang-host-campaign-import.v1',state:'IMPORTING',importId:randomUUID(),campaign:CAMPAIGN,storagePath:p.storagePath,operatorRecordSha256,sourceReceiptId:proof.sourceId};
  writeNew(p.receiptPath,Buffer.from(JSON.stringify(initial)+'\n'));
  writeNew(p.sourcePath,privateBytes(operatorRecordPath,operatorRecordSha256));
  const channel=operatorChannel();let controller;
  try {
    controller=createHostBudgetController({storagePath:p.storagePath,expectedGrant:CAMPAIGN,authorizeOperator:channel.authorizeOperator,now});
    const result=channel.invoke(controller,proof,input);
    if(result.status!=='REGISTERED')fail('CAMPAIGN_ALREADY_INITIALIZED','initial import may only register once');
    const receipt={...initial,state:'READY',ledgerIdentity:identity(p.storagePath)};
    const bytes=Buffer.from(JSON.stringify(receipt)+'\n'),temporary=join(stateRoot,'campaign-import-'+initial.importId+'.tmp');
    writeNew(temporary,bytes);renameSync(temporary,p.receiptPath);syncDirectory(stateRoot);
    return {status:'CAMPAIGN_IMPORTED',importId:initial.importId,registrationRecordSha256:operatorRecordSha256,importReceiptSha256:sha(bytes),storagePath:p.storagePath,capFen:CAMPAIGN.capFen};
  }finally{controller?.close();}
}

export function openCampaign(binding,{now=()=>Date.now()}={}) {
  keys(binding,['stateRoot','registrationRecordSha256','importReceiptSha256'],'frozen Host campaign binding');
  privateRoot(binding.stateRoot);const p=paths(binding.stateRoot);
  const receipt=parsed(privateBytes(p.receiptPath,binding.importReceiptSha256));
  keys(receipt,['schema','state','importId','campaign','storagePath','operatorRecordSha256','sourceReceiptId','ledgerIdentity'],'import receipt');
  if(receipt.schema!=='baishang-host-campaign-import.v1'||receipt.state!=='READY'||receipt.storagePath!==p.storagePath||receipt.operatorRecordSha256!==binding.registrationRecordSha256||canonicalDigest(receipt.campaign)!==canonicalDigest(CAMPAIGN))fail('CAMPAIGN_IMPORT_RECOVERY_REQUIRED','import is incomplete or not bound to this campaign');
  const proof=recordProof(p.sourcePath,binding.registrationRecordSha256,p.storagePath,'registerGrant',{grantId:CAMPAIGN.grantId,capFen:CAMPAIGN.capFen});
  if(proof.sourceId!==receipt.sourceReceiptId)fail('CAMPAIGN_OPERATOR_UNBOUND','registration source drift');
  let actual;try{actual=identity(p.storagePath);}catch(error){if(error?.code==='ENOENT')fail('CAMPAIGN_IMPORT_RECOVERY_REQUIRED','registered ledger missing; restoring original identity is required');throw error;}
  if(canonicalDigest(actual)!==canonicalDigest(receipt.ledgerIdentity))fail('CAMPAIGN_LEDGER_IDENTITY_DRIFT','replacement ledger cannot reset a registered allowance');
  const channel=operatorChannel();
  const controller=openExistingHostBudgetController({storagePath:p.storagePath,expectedGrant:CAMPAIGN,authorizeOperator:channel.authorizeOperator,now});
  try {
    if(canonicalDigest(identity(p.storagePath))!==canonicalDigest(receipt.ledgerIdentity))fail('CAMPAIGN_LEDGER_IDENTITY_DRIFT','ledger was replaced during open');
    let closed=false;
    summaryOwners.add(controller);
    return Object.freeze({
      controller,
      operate({operation,input,recordPath,recordSha256}) {
        if(!['registerQuote','revoke','settle'].includes(operation))fail('CAMPAIGN_OPERATOR_FORBIDDEN','normal startup cannot register or replace a grant');
        const proof=recordProof(recordPath,recordSha256,p.storagePath,operation,input);
        return channel.invoke(controller,proof,input);
      },
      close(){if(!closed){closed=true;summaryOwners.delete(controller);controller.close();}}
    });
  } catch(error) {
    try{controller.close();}catch{}
    throw error;
  }
}

// ponytail: one active campaign Ark mount per process. Legacy-only mounts keep
// existing behavior, but neither another copy nor legacy can coexist with it.
export function claimArkMount(batchMode,workspaceRoot) {
  const state=globalThis[MOUNT_KEY]??=new Set();
  if([...state].some(x=>x.batchMode)||(batchMode&&state.size))fail('CAMPAIGN_DUPLICATE_MOUNT','a second Ark mount would create an alternate paid execution path');
  const token={batchMode,workspaceRoot};state.add(token);let released=false;
  return ()=>{if(!released){released=true;state.delete(token);}};
}
