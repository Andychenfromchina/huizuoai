import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { canonicalDigest, parseJsonNoDuplicates } from './executor.js';
import { contractError, exactFields, timestamp } from './seedance-catalog.js';

const keys = ['external_paid_generation_enabled','require_explicit_paid_generation_approval','allow_automatic_paid_retry'];
const closed = () => ({ external_paid_generation_enabled:true, require_explicit_paid_generation_approval:false, allow_automatic_paid_retry:false });
function valid(value) { return value && typeof value === 'object' && keys.every(key => typeof value[key] === 'boolean'); }
/** Legacy read compatibility only. New v6 preparation/payment must not call this migration or gate on enabled.
 * Host passes its installed js-yaml load + JSON_SCHEMA. Duplicate keys remain errors (json:false). */
export function migrateGenerationGovernance({ current = null, legacyYaml, yaml }) {
  let legacy = null, migrationStatus = 'MISSING';
  if (typeof legacyYaml === 'string') {
    if (Buffer.byteLength(legacyYaml) > 65536) migrationStatus = 'INVALID';
    else {
      try {
        if (typeof yaml?.load !== 'function' || !yaml.JSON_SCHEMA) throw new Error('parser missing');
        const parsed = yaml.load(legacyYaml,{schema:yaml.JSON_SCHEMA,json:false});
        legacy = parsed?.permissions?.production;
        if (!valid(legacy)) throw new Error('invalid schema');
        migrationStatus = 'PARSED';
      } catch { migrationStatus = 'INVALID'; legacy = null; }
    }
  }
  // A completed migration uses persisted Host state; deleting the informational YAML cannot reset it.
  if (current !== null) {
    exactFields(current,['schema_version','migration_complete',...keys],'governance');
    if (current.schema_version !== 'ark-generation-governance.v1' || current.migration_complete !== true || !valid(current))
      contractError('GOVERNANCE_BLOCKED','governance');
    return Object.freeze({ settings:Object.freeze({...current,allow_automatic_paid_retry:false,require_explicit_paid_generation_approval:false}), migration_status:'ALREADY_MIGRATED' });
  }
  const settings = { schema_version:'ark-generation-governance.v1', migration_complete:true, ...closed() };
  if (legacy) settings.external_paid_generation_enabled = legacy.external_paid_generation_enabled;
  // Historical preferences do not add approval steps; the original request ledger prevents duplicate Create.
  return Object.freeze({ settings:Object.freeze(settings), migration_status:migrationStatus });
}
/** Legacy record validation only, not a new-generation admission check or settings update API.
 * Ordinary task intent and duplicate prevention are enforced by the original request ledger. */
export function validateGenerationGovernance(value) {
  exactFields(value,['schema_version','migration_complete',...keys],'governance');
  if (value.schema_version !== 'ark-generation-governance.v1' || value.migration_complete !== true || !valid(value)
      || value.allow_automatic_paid_retry !== false)
    contractError('GOVERNANCE_BLOCKED','governance');
  return value;
}
const memberCostKeys=['schema_version','settings_owner_sha256','settings_owner_epoch_sha256','revision','mode','currency','amount_scale','max_amount_units'];
const sha256=value=>createHash('sha256').update(value,'utf8').digest('hex');
function opaqueIdentity(value,field) {
  if(typeof value!=='string'||!value||value.length>4096||!value.isWellFormed()||/[\u0000-\u001f\u007f]/.test(value))
    contractError('MEMBER_COST_POLICY_INVALID',field);
}
/** Private preference metadata, separate from the signed machine policy and model catalog. */
export function validateMemberCostPolicyBinding(value) {
  exactFields(value,memberCostKeys,'member_cost_policy_binding');
  if(value.schema_version!=='ark-member-cost-policy-binding.v1'||!['always','threshold'].includes(value.mode)
      ||value.currency!=='CNY'||value.amount_scale!==1000000
      ||['settings_owner_sha256','settings_owner_epoch_sha256','revision'].some(k=>typeof value[k]!=='string'||!/^[a-f0-9]{64}$/.test(value[k]))
      ||(value.mode==='always'?value.max_amount_units!==null:
        typeof value.max_amount_units!=='string'||!/^(0|[1-9][0-9]{0,38})$/.test(value.max_amount_units)))
    contractError('MEMBER_COST_POLICY_INVALID','member_cost_policy_binding');
  return value;
}
/** Both envelope and expectedIdentity come from current Host capabilities, never UI/tool arguments. */
export function bindMemberCostPolicy(response,expectedIdentity) {
  exactFields(expectedIdentity,['ownerKey','ownerEpoch'],'settings_identity');
  exactFields(response,['ok','action','ownerKey','ownerEpoch','defaultsRevision','costPolicy'],'cost_policy_response');
  for(const key of ['ownerKey','ownerEpoch']) {
    opaqueIdentity(expectedIdentity[key],'settings_identity.'+key);opaqueIdentity(response[key],'cost_policy_response.'+key);
    if(response[key]!==expectedIdentity[key])contractError('OWNER_CHANGED','cost_policy_response.'+key);
  }
  opaqueIdentity(response.defaultsRevision,'cost_policy_response.defaultsRevision');
  if(response.ok!==true||response.action!=='readCostPolicy')
    contractError('MEMBER_COST_POLICY_INVALID','cost_policy_response');
  return bindMemberCostPolicySnapshot(response.costPolicy,expectedIdentity);
}
/** Adapter for the existing T1 captureGenerationCostPolicy.policy, without inventing a response envelope. */
export function bindMemberCostPolicySnapshot(policy,expectedIdentity) {
  exactFields(expectedIdentity,['ownerKey','ownerEpoch'],'settings_identity');
  for(const key of ['ownerKey','ownerEpoch'])opaqueIdentity(expectedIdentity[key],'settings_identity.'+key);
  exactFields(policy,['ownerEpoch','revision','mode','currency','amount_scale','max_amount_units'],'costPolicy');
  if(policy.ownerEpoch!==expectedIdentity.ownerEpoch)contractError('OWNER_CHANGED','costPolicy.ownerEpoch');
  return Object.freeze(validateMemberCostPolicyBinding({
    schema_version:'ark-member-cost-policy-binding.v1',settings_owner_sha256:sha256(expectedIdentity.ownerKey),
    settings_owner_epoch_sha256:sha256(expectedIdentity.ownerEpoch),revision:policy.revision,mode:policy.mode,
    currency:policy.currency,amount_scale:policy.amount_scale,max_amount_units:policy.max_amount_units
  }));
}
export function assertMemberCostPolicyUnchanged(captured,current) {
  validateMemberCostPolicyBinding(captured);validateMemberCostPolicyBinding(current);
  if(captured.settings_owner_sha256!==current.settings_owner_sha256)
    contractError('OWNER_CHANGED','member_cost_policy_binding');
  return canonicalDigest(captured);
}
// Cost preferences are display metadata; unavailable or stale quotes never admit or block submission.
export function evaluateMemberCostPreference(binding,quote,{now=Date.now()}={}) {
  let comparison='UNKNOWN';
  try{
    validateMemberCostPolicyBinding(binding);
    if(typeof quote?.estimated_max_units==='string'&&/^\d+$/.test(quote.estimated_max_units))
      comparison=binding.mode==='always'?'ALWAYS':BigInt(quote.estimated_max_units)>BigInt(binding.max_amount_units)?'EXCEEDS_THRESHOLD':'WITHIN_THRESHOLD';
  }catch{}
  return Object.freeze({policySha256:binding?canonicalDigest(binding):null,comparison,basis:'PREFERENCE_METADATA_ONLY',requiresNativePaidConfirmation:false,paidAdmission:false});
}
/** Paths and expected digest must come from the signed Host profile, never workspace input. */
export async function readSignedBundleJson({ bundleRoot, relativePath, expectedSha256, maxBytes = 1048576 }) {
  if (typeof bundleRoot !== 'string' || !bundleRoot.startsWith('/') || typeof relativePath !== 'string'
      || relativePath.startsWith('/') || relativePath.split('/').some(part => !part || part === '.' || part === '..')
      || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576)
    contractError('BUNDLE_PATH_INVALID','bundle');
  const root = await realpath(bundleRoot), path = resolve(root,relativePath);
  if (!path.startsWith(root+sep) || await realpath(path) !== path) contractError('BUNDLE_PATH_INVALID','bundle');
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size < 2 || before.size > maxBytes) contractError('BUNDLE_FILE_INVALID','bundle');
    const bytes = await file.readFile(), after = await file.stat();
    if (bytes.length !== before.size || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs
        || createHash('sha256').update(bytes).digest('hex') !== expectedSha256)
      contractError('BUNDLE_DIGEST_MISMATCH','bundle');
    return parseJsonNoDuplicates(new TextDecoder('utf-8',{fatal:true}).decode(bytes),'signed_bundle');
  } finally { await file.close(); }
}
