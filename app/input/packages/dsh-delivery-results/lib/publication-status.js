import {canonicalDigest} from '../../dsh-platform-publish/lib/contracts.js';

// Each group belongs to one version of the work and one platform operation.
export function summarizePublicationRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    Object.assign(row,{submissionState:'UNKNOWN',publicVerification:'UNKNOWN',lastPublicEvidence:null,
      lastObservedAt:row.at ?? null,verificationBlockedReason:row.reason ?? null});
    delete row.laterRead;
    if (!row.rootIntentId || !row.intentId || !row.account || !row.videoSha256) continue;
    const key = JSON.stringify([row.platform,row.account,row.rootIntentId,row.intentId,row.videoSha256]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  for (const group of groups.values()) {
    // Older saved rows may not have clocks; the ledger order breaks time ties.
    const chronological = [...group].sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0));
    const reports=chronological.flatMap(row=>row.archivedReport?[row.archivedReport]:[]);
    const reads = chronological.filter(row=>row.read&&row.archivedReport?.kind!=='FOLLOWUP_STARTED');
    const last = reads.at(-1), verified = chronological.findLast(row=>row.managementVerification==='PUBLISHED_VERIFIED'&&row.evidenceId&&row.at);
    const lastPublicEvidence = verified ? {status:'PUBLISHED_VERIFIED',at:verified.at,evidenceId:verified.evidenceId,intentId:verified.intentId} : null;
    const submitted = chronological.some(row=>row.managementVerification || ['SUBMITTED','SUBMITTED_PRESENT','SUBMITTED_PROCESSING','SUBMITTED_UNDER_REVIEW','UNDER_REVIEW','PUBLISHED_VERIFIED','PLATFORM_REJECTED'].includes(row.status));
    const attempted = chronological.some(row=>['UNKNOWN_AFTER_SUBMIT','SUBMIT_CLICKED'].includes(row.status));
    const submissionState = submitted ? 'SUBMITTED' : attempted ? 'UNKNOWN_AFTER_SUBMIT' :
      chronological.some(row=>row.status==='NOT_SUBMITTED') ? 'NOT_SUBMITTED' : 'UNKNOWN';
    const publicVerification = last?.managementVerification ?? 'UNKNOWN';
    const lastObservedAt = last?.at ?? chronological.findLast(row=>!row.archivedReport)?.at ?? null;
    const verificationBlockedReason = last ? (last.read.verified ? null : last.reason) : chronological.at(-1)?.reason ?? null;
    for (const row of group) {
      if(reports.length)row.archivedReports=reports;
      else delete row.archivedReports;
      Object.assign(row,{submissionState,publicVerification,lastPublicEvidence,lastObservedAt,verificationBlockedReason});
      if (row.managementVerification && last && !last.read.verified) {
        row.laterRead={status:last.status,at:last.at,reason:last.reason,evidenceId:last.evidenceId};
      }
    }
  }
  return rows;
}

// Project the persisted aggregate only onto the card that owns its pinned manifest.
export function applyPublicationReceipt(items, receipt, binding, readReceipt) {
  if (receipt?.schema_version !== 'baishang-publish-task-result.v1' ||
      receipt.intent_id !== binding.intentId || receipt.manifest_sha256 !== binding.manifestSha256 ||
      binding.manifestPath !== undefined && receipt.manifest_path !== binding.manifestPath ||
      receipt.package_id !== binding.packageId || receipt.source_video_sha256 !== binding.videoSha256) return;
  let history;
  for (const platform of ['douyin', 'wechat_channels', 'kuaishou']) {
    const row = receipt.results?.[platform], intentId = receipt.child_intents?.[platform]?.intent_id;
    if (!intentId || row?.intent_id !== intentId ||
        row.effective_manifest_sha256 && row.effective_manifest_sha256 !== binding.manifestSha256) continue;
    let status;
    if (row.status === 'SUBMITTED' && row.submit_attempted === true && row.submission_ref) status = 'SUBMITTED';
    else if (row.submit_attempted === true) status = 'UNKNOWN_AFTER_SUBMIT';
    else if (row.submit_attempted === false) status = 'NOT_SUBMITTED';
    else continue;
    applyStatus(items,binding,platform,intentId,status,row.submission_ref??intentId,row.code??null,
      row.management_status==='UNDER_REVIEW'?'UNDER_REVIEW':null);
    const child = receipt.child_intents[platform];
    if (readReceipt && platform === 'kuaishou' && Number.isSafeInteger(child.attempt) && child.attempt > 1) {
      const current = items.findLast(item => item.platform === platform && item.intentId === intentId &&
        item.videoSha256 === binding.videoSha256 && item.account === (binding.accounts?.[platform] ?? null));
      if (current) history = readPriorNoWriteAttempts(current, child, receipt, readReceipt);
    }
  }
  return history;
}

// Keep a superseded attempt in the details of its successor. The state ledger
// alone also calls some post-selection failures FAILED_NO_WRITE.
async function readPriorNoWriteAttempts(current, child, task, readReceipt) {
  const state = await readReceipt('publish-task-state', task.intent_id + '/kuaishou');
  if (state?.schema_version !== 'huizuo-publish-task-state.v1' || state.task_id !== task.intent_id ||
      state.platform !== 'kuaishou' || state.intent_id !== child.intent_id || state.attempt !== child.attempt ||
      state.work?.package_id !== task.package_id || state.work?.video_sha256 !== task.source_video_sha256 ||
      !Array.isArray(state.prior_attempts)) return;
  current.attempt = child.attempt;
  const attempts = [];
  for (const prior of state.prior_attempts) {
    if (prior?.state !== 'FAILED_NO_WRITE' || !/^[a-f0-9]{64}$/u.test(prior.intent_id) ||
        prior.intent_id === child.intent_id || !Number.isSafeInteger(prior.attempt) ||
        prior.attempt < 1 || prior.attempt >= child.attempt) continue;
    const old = await readReceipt('direct-human-receipts', prior.intent_id);
    const link = old?.task_child, result = old?.results?.kuaishou, diagnostic = result?.diagnostic_snapshot;
    if (old?.schema_version !== 'baishang-direct-human-publish-receipt.v3' || old.intent_id !== prior.intent_id ||
        old.submit_attempted !== false || old.requested_platforms?.length !== 1 || old.requested_platforms[0] !== 'kuaishou' ||
        link?.schema_version !== 'baishang-publish-task-child.v1' || link.platform !== 'kuaishou' ||
        link.root_id !== task.intent_id || link.intent_id !== prior.intent_id || link.attempt !== prior.attempt ||
        ['package_id','manifest_path','manifest_sha256','source_video_sha256'].some(key => old[key] !== task[key] || link[key] !== task[key]) ||
        result?.phase !== 'UPLOAD' || result.status !== 'FAILED' || result.code !== 'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN' ||
        result.external_effect !== 'NOT_APPLIED' || result.automatic_external_retry_performed !== false || result.upload_attempt_count !== 1 ||
        diagnostic?.schema_version !== 'kuaishou-before-file-diagnostic.v1' || diagnostic.stage !== 'INITIAL_MANAGEMENT_READ' ||
        diagnostic.source_video_sha256 !== task.source_video_sha256 || !Number.isSafeInteger(diagnostic.source_video_byte_size) ||
        diagnostic.source_video_byte_size <= 0 || diagnostic.resuming_bound !== false || diagnostic.action_page_created !== false ||
        ['file_selection_attempted','upload_started','submit_attempted'].some(key => result[key] !== false || diagnostic[key] !== false)) continue;
    attempts.push({attempt:prior.attempt, intentId:prior.intent_id});
  }
  if (attempts.length) current.priorNoWriteAttempts = attempts;
}

// Only the platform pinned by the archived conversation is readable. The
// state ledger links an older pinned attempt to the current aggregate child.
export async function applyArchivedPublicationReceipt(items, receipt, binding, readReceipt) {
  const anchor=binding.archivedChild,platform=anchor.platform;
  const child=receipt?.child_intents?.[platform],row=receipt?.results?.[platform];
  if(receipt?.schema_version!=='baishang-publish-task-result.v1'||receipt.intent_id!==binding.intentId||
    receipt.manifest_path!==binding.manifestPath||receipt.manifest_sha256!==binding.manifestSha256||
    receipt.package_id!==binding.packageId||receipt.source_video_sha256!==binding.videoSha256||
    row?.effective_manifest_sha256&&row.effective_manifest_sha256!==binding.manifestSha256||
    !child||!Number.isSafeInteger(child.attempt)||child.attempt<anchor.attempt||row?.intent_id!==child.intent_id)return;
  const stateId=binding.intentId+'/'+platform;
  const state=await readReceipt('publish-task-state',stateId);
  if(state?.schema_version!=='huizuo-publish-task-state.v1'||state.task_id!==binding.intentId||
    state.platform!==platform||state.work?.package_id!==binding.packageId||state.work?.video_sha256!==binding.videoSha256||
    state.intent_id!==child.intent_id||state.attempt!==child.attempt||
    !(state.submit_actions===0||state.submit_actions===1))return;
  const linked=anchor.attempt===child.attempt?anchor.intentId===child.intent_id:
    Array.isArray(state.prior_attempts)&&state.prior_attempts.some(old=>old.attempt===anchor.attempt&&old.intent_id===anchor.intentId);
  if(!linked||items.some(item=>item.platform===platform&&item.intentId===child.intent_id&&
    (item.account!==binding.accounts[platform]||item.videoSha256!==binding.videoSha256)))return;
  // The same R36 active-row digest covers a submit or generation change while
  // older receipts are being read. Commit the whole display update together.
  const before=canonicalDigest(state),pending=items.map(item=>({...item}));
  if(state.submit_actions===1&&row.submit_attempted===false) {
    applyPublicationSubmitAttempt(pending,binding,{platform,intentId:child.intent_id},state);
  } else {
    const scoped={...receipt,results:{[platform]:row}};
    await applyPublicationReceipt(pending,scoped,binding,(folder,id)=>
      folder==='publish-task-state'&&id===stateId?state:readReceipt(folder,id));
  }
  const current=await readReceipt('publish-task-state',stateId);
  if(current&&canonicalDigest(current)===before)items.splice(0,items.length,...pending);
}

// The Host observed an actual submit. PB-09 must still point at that child of this work.
export function applyPublicationSubmitAttempt(items,binding,attempt,record) {
  const {platform,intentId}=attempt;
  if(record?.schema_version!=='huizuo-publish-task-state.v1'||record.task_id!==binding.intentId||
    record.platform!==platform||record.intent_id!==intentId||record.work?.package_id!==binding.packageId||
    record.work?.video_sha256!==binding.videoSha256||record.submit_actions!==1)return;
  if(items.some(row=>row.platform===platform&&row.intentId===intentId&&row.status==='UNKNOWN_AFTER_SUBMIT'))return;
  applyStatus(items,binding,platform,intentId,'UNKNOWN_AFTER_SUBMIT',intentId,null,null);
}

function applyStatus(items,binding,platform,intentId,status,evidenceId,reason,managementVerification) {
  const sameAttempt = item => item.platform === platform && item.intentId === intentId &&
    (!item.videoSha256 || item.videoSha256 === binding.videoSha256) && (!item.rootIntentId || item.rootIntentId === binding.intentId) &&
    (!binding.accounts?.[platform] || !item.account || item.account === binding.accounts[platform]);
  const existing = items.findLast(sameAttempt);
  // Management observations and confirmed submissions supersede the initial attempt.
  if (items.some(item => sameAttempt(item) && item.managementVerification)) return;
  if (existing && !['UNCERTAIN','UNKNOWN','NOT_SUBMITTED','NOT_REQUESTED','NO_PUBLICATION_EVIDENCE','UNKNOWN_AFTER_SUBMIT'].includes(existing.status)) return;
  if (existing?.status === 'UNKNOWN_AFTER_SUBMIT' && status === 'NOT_SUBMITTED') return;
  const observed = {platform, intentId, rootIntentId:binding.intentId, status, videoSha256:binding.videoSha256,
    managementVerification, evidenceId, reason};
  if (existing) Object.assign(existing,observed);
  else items.push({...observed,account:binding.accounts?.[platform] ?? null});
}
