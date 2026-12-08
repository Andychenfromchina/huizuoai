import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { types as utilTypes } from 'node:util';
import {
  CREATOR_IDENTITY_CHECK_MODES, PLATFORM_ORIGINS, PlatformBridgeError,
} from './contracts.js';
import { COMPOSE_PAGE_BINDING_SCHEMA, COMPOSE_PAGE_BINDING_STATE_SCHEMA } from './compose-page-bindings.js';
import { readResolvedCleanupIntent, hasAuthorityRepost, hasAuthorityRepublish } from './deleted-draft-facts.js';

const HEX64 = /^[0-9a-f]{64}$/u;
const BINDING_KEYS = ['intent_id', 'package_id', 'source_video_sha256', 'platform',
  'target_id', 'origin', 'path', 'upload_idempotency_key'];
const COMPOSE_PATHS = { wechat_channels: '/platform/post/create', kuaishou: '/article/publish/video' };
const MAX_OBSERVATION_MS = 120_000;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (code, message) => { throw new PlatformBridgeError(code, message, 409); };

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || utilTypes.isProxy(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.values(descriptors).some(item => !Object.hasOwn(item, 'value'))) return null;
  return Object.fromEntries(Object.entries(descriptors).map(([key, item]) => [key, item.value]));
}

function currentPublishAuthority(authority, platform) {
  const auth = record(authority);
  const resolved=readResolvedCleanupIntent(authority);
  if(resolved) {
    if(!auth || typeof auth.humanMessageId!=='string' || !auth.humanMessageId || !Number.isSafeInteger(auth.turn) || auth.turn<0 ||
        !hasAuthorityRepost(authority,platform))
      fail('DELETED_PUBLISHED_PUBLISH_AUTHORITY_REQUIRED','删除事实与选中平台的重发授权必须同时存在');
    return {...auth,cleanupFact:resolved.cleanup_facts.find(f=>f.platform===platform&&f.kind==='PUBLISHED_WORK_DELETED')};
  }
  // PB-01: no structured deletion fact means no repost. The message wording is
  // never split or re-parsed for a deletion fact or a publish command.
  fail('DELETED_PUBLISHED_FACT_REQUIRED', '缺少本平台作品已删除的结构化事实；删除事实需由员工引用实际用户消息提交');
}

export function isPublishedRepostReceipt(value, {intentId,platform,packageId,sourceVideoSha256,manifestSha256}) {
  const receipt=record(value);
  if(!receipt || receipt.intent_id!==intentId || receipt.package_id!==packageId ||
      receipt.source_video_sha256!==sourceVideoSha256 || receipt.manifest_sha256!==manifestSha256)return false;
  if(receipt.schema_version==='baishang-direct-human-publish-receipt.v3') {
    const result=record(receipt.results?.[platform]);
    return receipt.requested_platforms?.includes(platform)===true && result?.submit_attempted===true &&
      result.external_effect==='PLATFORM_ACCEPTED' && result.final_publication_verified===true && result.management_status==='PUBLISHED';
  }
  return ['baishang-management-status-read.v1','baishang-publish-status-read-receipt.v1'].includes(receipt.schema_version) &&
    receipt.platform===platform && receipt.status==='PUBLISHED_VERIFIED' && receipt.inspection?.final_publication_verified===true &&
    receipt.inspection?.management_visible_evidence?.management_status==='PUBLISHED';
}

function completeAbsence(observed, platform) {
  const result = record(observed), e = record(result?.evidence);
  const count = e?.management_row_count;
  if (!result || !e || result.origin !== PLATFORM_ORIGINS[platform] || result.sessionVerified !== true ||
      result.operatorVerified !== true || result.duplicateFound !== false ||
      !Number.isSafeInteger(count) || count < 0 || e.raw_visible_row_count !== count || e.rows_truncated !== false ||
      e.list_root_verified !== true || e.management_duplicate_proof !== null ||
      !Number.isSafeInteger(e.management_proof_samples) || e.management_proof_samples < 3 ||
      !Number.isFinite(e.management_proof_span_ms) || e.management_proof_span_ms < 2000 ||
      e.management_proof_span_ms > MAX_OBSERVATION_MS || e.operator_blocked !== false ||
      (e.management_negative_proof === 'EXPLICIT_EMPTY_STABLE'
        ? count !== 0 || e.empty_scoped_to_list !== true
        : e.management_negative_proof !== 'NON_TARGET_ROWS_STABLE' || count === 0 || e.rows_scoped_to_list !== true)) {
    fail('DELETED_PUBLISHED_ABSENCE_UNVERIFIED', '当前管理页目标不存在、会话或运营权限证据不完整');
  }
  if (platform === 'kuaishou') {
    if (e.kind !== 'kuaishou-management-row-v1' || e.page_path !== '/article/manage/video' ||
        e.login_marker_present !== false || e.result_set_complete !== true ||
        e.duplicate_match_count !== 0 || !Array.isArray(e.duplicate_rows) || e.duplicate_rows.length !== 0 ||
        (e.total_result_count !== null && e.total_result_count !== count) ||
        (e.filter_query_bound !== true && e.filter_query_bound !== false)) {
      fail('DELETED_PUBLISHED_ABSENCE_UNVERIFIED', '快手管理页不是完整列表或明确绑定筛选条件的稳定空态');
    }
  } else if (e.kind !== 'wechat-channels-cdp-dom-v1' || e.iframe_name !== 'content' ||
      e.default_execution_context !== true || e.login_blocked !== false ||
      !Array.isArray(e.duplicate_row_digests) || e.duplicate_row_digests.length !== 0) {
    fail('DELETED_PUBLISHED_ABSENCE_UNVERIFIED', '视频号管理列表上下文或完整目标行普查未验证');
  }
  // Only persist the fixed absence projection, not account/header/row text.
  return {
    kind: e.kind, origin: result.origin,
    page_path: platform === 'kuaishou' ? '/article/manage/video' : '/platform/post/list',
    session_verified: true, operator_verified: true, duplicate_found: false,
    management_negative_proof: e.management_negative_proof,
    management_row_count: count, raw_visible_row_count: count, rows_truncated: false,
    list_root_verified: true, rows_scoped_to_list: e.rows_scoped_to_list === true,
    empty_scoped_to_list: e.empty_scoped_to_list === true,
    management_proof_samples: e.management_proof_samples, management_proof_span_ms: e.management_proof_span_ms,
    completeness_basis: platform === 'kuaishou' ? 'RESULT_SET_COMPLETE' : 'STABLE_NONTRUNCATED_SCOPED_ROW_CENSUS',
    ...(platform === 'kuaishou' ? { result_set_complete: true, total_result_count: e.total_result_count,
      filter_query_bound: e.filter_query_bound } : { iframe_name: 'content', default_execution_context: true }),
  };
}

/**
 * Internal Host-only reconciliation, after validation of the current publish
 * authority. persistProof(id, proof) must durably create (fsync file + directory)
 * JSON.stringify(proof, null, 2) + '\n', returning {persisted:true,path,sha256}.
 * No adapter mutation, account lookup, submit reset, or retry grant occurs here.
 */
export async function reconcileDeletedPublishedWork({ stored, authority, packageId, sourceVideoSha256,
  manifestSha256, platform, identityCheckMode, workMatch, adapter, composeBindings, persistProof, originalReceipt, clock = Date.now }) {
  if (!Object.hasOwn(COMPOSE_PATHS, platform) || !HEX64.test(sourceVideoSha256 ?? '') || !HEX64.test(manifestSha256 ?? '') ||
      typeof packageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(packageId) ||
      !Object.values(CREATOR_IDENTITY_CHECK_MODES).includes(identityCheckMode) ||
      typeof adapter?.readCreator !== 'function' || typeof composeBindings?.markTerminal !== 'function' ||
      typeof persistProof !== 'function' || typeof clock !== 'function') {
    fail('DELETED_PUBLISHED_INPUT_INVALID', '删除后重发对账缺少固定Host绑定或只读能力');
  }
  const auth = currentPublishAuthority(authority, platform);
  const match = record(workMatch);
  if (!match || Object.keys(match).length !== 2 || match.mode !== 'description_contains' ||
      typeof match.text !== 'string' || match.text.length > 12_000 || !match.text.trim() ||
      match.text !== match.text.replace(/\s+/gu, ' ').trim()) {
    fail('DELETED_PUBLISHED_WORK_MATCH_INVALID', '需要当前密封文案的规范唯一作品匹配条件');
  }
  const normalizedMatch = Object.freeze({ mode: match.mode, text: match.text });
  const matchSha256 = hash(JSON.stringify({ mode: match.mode, text_sha256: hash(match.text) }));
  const old = record(stored), owner = record(old?.owner), state = record(old?.state), prepared = record(old?.prepared_state);
  if (!old || !owner || !state || !prepared || owner.schema_version !== COMPOSE_PAGE_BINDING_SCHEMA ||
      state.schema_version !== COMPOSE_PAGE_BINDING_STATE_SCHEMA || state.binding_id !== owner.binding_id ||
      owner.package_id !== packageId || owner.source_video_sha256 !== sourceVideoSha256 || owner.platform !== platform ||
      owner.origin !== PLATFORM_ORIGINS[platform] || owner.path !== COMPOSE_PATHS[platform] ||
      typeof owner.intent_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/u.test(owner.intent_id) ||
      typeof owner.target_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/u.test(owner.target_id) ||
      owner.upload_idempotency_key !== `${owner.intent_id}:${platform}:upload` ||
      state.state !== 'PREPARED' || state.submit_attempt_count !== 1 ||
      !Number.isSafeInteger(state.revision) || state.revision < 3 ||
      ![owner.binding_id, old.owner_sha256, old.state_sha256, state.video_file_binding_sha256, state.resume_state_sha256].every(v => HEX64.test(v ?? '')) ||
      old.prepared_state_sha256 !== state.resume_state_sha256 || prepared.package_digest !== manifestSha256 ||
      prepared.video_sha256 !== sourceVideoSha256 || prepared.work_match_sha256 !== matchSha256 ||
      prepared.video_file_binding_sha256 !== state.video_file_binding_sha256 || prepared.direct_human_execution !== true ||
      BINDING_KEYS.filter(key => key !== 'source_video_sha256').some(key => prepared[key] !== owner[key])) {
    fail('DELETED_PUBLISHED_PRIOR_BINDING_MISMATCH', '旧记录不是本包本素材本作品精确绑定的一次已提交PREPARED记录');
  }
  if(!isPublishedRepostReceipt(originalReceipt,{intentId:owner.intent_id,platform,packageId,sourceVideoSha256,manifestSha256}))
    fail('DELETED_PUBLISHED_PRIOR_OUTCOME_UNKNOWN','原提交没有持久的已发布证据，只能读取原对象，不能重开预算');
  const reported=Date.parse(auth.cleanupFact?.reported_at),published=Date.parse(originalReceipt.finished_at??originalReceipt.observed_at);
  const created=Date.parse(owner.created_at),current=Number(clock());
  if(![reported,published,created,current].every(Number.isFinite)||reported<=created||reported<=published||reported>current)
    fail('DELETED_PUBLISHED_FACT_TIME_INVALID','删除事实必须晚于原作品记录且不晚于当前可信时间');
  const binding = Object.freeze(Object.fromEntries(BINDING_KEYS.map(key => [key, owner[key]])));
  const started = Number(clock());
  if (!Number.isFinite(started)) fail('DELETED_PUBLISHED_CLOCK_INVALID', '当前检查时钟不可用');
  const freshTime = () => {
    const now = Number(clock());
    if (!Number.isFinite(now) || now < started || now - started > MAX_OBSERVATION_MS) {
      fail('DELETED_PUBLISHED_OBSERVATION_STALE', '删除对账未在新鲜证据窗口内完成');
    }
    return new Date(now).toISOString();
  };
  const absence = completeAbsence(await adapter.readCreator({
    platform, origin: PLATFORM_ORIGINS[platform],
    identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT,
    candidate: { assetSha256: sourceVideoSha256, workMatch: normalizedMatch },
  }), platform);
  const proof = Object.freeze({
    schema_version: 'baishang-deleted-published-reconciliation-proof.v1',
    platform, old_intent_id: owner.intent_id, package_id: packageId,
    manifest_sha256: manifestSha256, source_video_sha256: sourceVideoSha256,
    binding_id: owner.binding_id, owner_sha256: old.owner_sha256, prior_state_sha256: old.state_sha256,
    prior_state_revision: state.revision, prior_state: 'PREPARED', prior_submit_attempt_count: 1,
    video_file_binding_sha256: state.video_file_binding_sha256, resume_state_sha256: state.resume_state_sha256,
    human_message_id: auth.humanMessageId, turn: auth.turn, authorization_text_sha256: hash(auth.authorizationText),
    work_match: normalizedMatch, work_match_sha256: matchSha256, deletion_fact: 'PUBLISHED_WORK_DELETED',
    ...(auth.cleanupFact?{cleanup_fact_source:auth.cleanupFact,prior_publication_receipt_content_sha256:hash(JSON.stringify(originalReceipt))}:{}),
    identity_check_mode: identityCheckMode, inspection_identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT,
    management_absence: Object.freeze(absence), observed_at: freshTime(),
    historical_outcome_unchanged: true, external_writes_performed: false,
    upload_attempted: false, submit_attempted: false, publication_or_retry_permission: false,
  });
  const proofSha256 = hash(`${JSON.stringify(proof, null, 2)}\n`);
  const id = `deleted-published-${proofSha256}`;
  const receipt = record(await persistProof(id, proof));
  if (!receipt || receipt.persisted !== true || receipt.sha256 !== proofSha256 ||
      typeof receipt.path !== 'string' || !isAbsolute(receipt.path)) {
    fail('DELETED_PUBLISHED_PROOF_NOT_PERSISTED', '删除对账证据未先持久化或摘要不一致，保留原未决记录');
  }
  freshTime();
  const terminal = await composeBindings.markTerminal(binding, {
    expected_revision: state.revision, video_file_binding_sha256: state.video_file_binding_sha256,
  });
  if (terminal?.state?.state !== 'TERMINAL' || terminal.state.submit_attempt_count !== 1 ||
      terminal.state.revision !== state.revision + 1 || terminal.state.video_file_binding_sha256 !== state.video_file_binding_sha256 ||
      terminal.state.resume_state_sha256 !== state.resume_state_sha256) {
    fail('DELETED_PUBLISHED_TERMINAL_UNVERIFIED', '旧归属终态回执未保持原提交历史');
  }
  return {
    status: 'DELETED_PUBLISHED_WORK_RECONCILED', platform, intent_id: owner.intent_id,
    state: 'TERMINAL', revision: terminal.state.revision, submit_attempt_count: 1,
    proof: { id, persisted: true, path: receipt.path, sha256: receipt.sha256 },
    historical_outcome_unchanged: true, external_writes_performed: false,
    upload_attempted: false, submit_attempted: false, publication_or_retry_permission: false,
  };
}

/**
 * Releases the compose page of an earlier submission whose outcome is still unknown, so that one intentional
 * republication requested by the current human message can open its own page. The earlier submission stays recorded
 * as attempted once with an unknown outcome: nothing here reads, disproves or changes it, and no platform is touched.
 * @param {object} input
 * @param {object} input.stored The earlier page binding, as loaded from the binding store.
 * @param {object} input.authority Current publication authority; it must carry the republication for this platform.
 * @param {string} input.newIntentId Intent that the current human message created.
 * @param {string} input.packageId Package of the current manifest.
 * @param {string} input.sourceVideoSha256 Source video of the current manifest.
 * @param {string} input.manifestSha256 Digest of the current manifest.
 * @param {string} input.platform Platform id.
 * @param {object} input.composeBindings Binding store.
 * @param {(id: string, proof: object) => Promise<object>} input.persistProof Durable writer, as for a deletion proof.
 * @param {() => number} [input.clock] Millisecond clock.
 * @returns {Promise<object>} The release, with the persisted proof and the terminal revision of the earlier page.
 */
export async function releaseSubmittedPageForRepublish({ stored, authority, newIntentId, packageId, sourceVideoSha256,
  manifestSha256, platform, composeBindings, persistProof, clock = Date.now }) {
  if (!Object.hasOwn(PLATFORM_ORIGINS, platform) || !HEX64.test(sourceVideoSha256 ?? '') || !HEX64.test(manifestSha256 ?? '') ||
      !HEX64.test(newIntentId ?? '') || typeof packageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(packageId) ||
      typeof composeBindings?.markTerminal !== 'function' || typeof persistProof !== 'function' || typeof clock !== 'function') {
    fail('INTENTIONAL_REPUBLISH_INPUT_INVALID', '再次发布缺少固定Host绑定');
  }
  const auth = record(authority);
  if (!auth || !hasAuthorityRepublish(authority, platform) || typeof auth.humanMessageId !== 'string' || !auth.humanMessageId ||
      !Number.isSafeInteger(auth.turn) || typeof auth.authorizationText !== 'string' || !auth.authorizationText) {
    fail('INTENTIONAL_REPUBLISH_AUTHORITY_REQUIRED', '当前人工消息没有要求在该平台再次发布');
  }
  const old = record(stored), owner = record(old?.owner), state = record(old?.state);
  if (!old || !owner || !state || owner.schema_version !== COMPOSE_PAGE_BINDING_SCHEMA ||
      state.schema_version !== COMPOSE_PAGE_BINDING_STATE_SCHEMA || state.binding_id !== owner.binding_id ||
      owner.platform !== platform || owner.origin !== PLATFORM_ORIGINS[platform] ||
      (owner.package_id !== packageId && owner.source_video_sha256 !== sourceVideoSha256) ||
      typeof owner.intent_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/u.test(owner.intent_id) || owner.intent_id === newIntentId ||
      state.state !== 'PREPARED' || state.submit_attempt_count !== 1 || !Number.isSafeInteger(state.revision) ||
      ![owner.binding_id, old.owner_sha256, old.state_sha256, state.video_file_binding_sha256].every(v => HEX64.test(v ?? ''))) {
    fail('INTENTIONAL_REPUBLISH_PRIOR_BINDING_MISMATCH', '原页面记录不是该平台本作品的一次已提交记录');
  }
  const now = Number(clock());
  if (!Number.isFinite(now)) fail('INTENTIONAL_REPUBLISH_CLOCK_INVALID', '当前检查时钟不可用');
  const binding = Object.freeze(Object.fromEntries(BINDING_KEYS.map(key => [key, owner[key]])));
  const proof = Object.freeze({
    schema_version: 'baishang-intentional-republish-release-proof.v1',
    platform, old_intent_id: owner.intent_id, new_intent_id: newIntentId, package_id: packageId,
    manifest_sha256: manifestSha256, source_video_sha256: sourceVideoSha256,
    binding_id: owner.binding_id, owner_sha256: old.owner_sha256, prior_state_sha256: old.state_sha256,
    prior_state_revision: state.revision, prior_state: 'PREPARED', prior_submit_attempt_count: 1,
    video_file_binding_sha256: state.video_file_binding_sha256, resume_state_sha256: state.resume_state_sha256 ?? null,
    human_message_id: auth.humanMessageId, turn: auth.turn, authorization_text_sha256: hash(auth.authorizationText),
    original_publication: 'UNKNOWN', original_submission_disproved: false, observed_at: new Date(now).toISOString(),
    historical_outcome_unchanged: true, external_writes_performed: false, upload_attempted: false, submit_attempted: false,
  });
  const proofSha256 = hash(`${JSON.stringify(proof, null, 2)}\n`);
  const id = `intentional-republish-${proofSha256}`;
  const receipt = record(await persistProof(id, proof));
  if (!receipt || receipt.persisted !== true || receipt.sha256 !== proofSha256 ||
      typeof receipt.path !== 'string' || !isAbsolute(receipt.path)) {
    fail('INTENTIONAL_REPUBLISH_PROOF_NOT_PERSISTED', '再次发布的释放记录未先持久化，保留原未决页面');
  }
  const terminal = await composeBindings.markTerminal(binding, {
    expected_revision: state.revision, video_file_binding_sha256: state.video_file_binding_sha256,
  });
  if (terminal?.state?.state !== 'TERMINAL' || terminal.state.submit_attempt_count !== 1 ||
      terminal.state.revision !== state.revision + 1) {
    fail('INTENTIONAL_REPUBLISH_TERMINAL_UNVERIFIED', '原页面终态回执未保持原提交历史');
  }
  return {
    status: 'ORIGINAL_PAGE_RELEASED_FOR_REPUBLISH', platform, intent_id: owner.intent_id, new_intent_id: newIntentId,
    state: 'TERMINAL', revision: terminal.state.revision, submit_attempt_count: 1, original_publication: 'UNKNOWN',
    proof: { id, persisted: true, path: receipt.path, sha256: receipt.sha256 },
    historical_outcome_unchanged: true, external_writes_performed: false, upload_attempted: false, submit_attempted: false,
  };
}
