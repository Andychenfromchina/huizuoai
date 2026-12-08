import { types as utilTypes } from 'node:util';
import { getPlatformRegistration } from './platform-registry.js';

// PB-01: deletion facts are structured. The employee states which platform and
// which kind of fact, referencing a real human message or question answer; the
// Host binds the originating message (publish-task-dialogue-authority.js). Message wording is
// never classified here.

const CLEANUP_KINDS = ['DRAFT_ABSENT', 'PUBLISHED_WORK_DELETED'];
const SHA256 = /^[a-f0-9]{64}$/;
const validId = value => typeof value === 'string' && !!value.trim() && value.length <= 300 && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
const validPlatform = value => validId(value) && !!getPlatformRegistration(value);
function invalidResolvedIntent() {
  throw Object.assign(new Error('发布意图解析必须是精确绑定平台的普通数据'), {
    code: 'DIRECT_PUBLISH_RESOLVED_INTENT_INVALID', status: 409,
  });
}
function plainData(value) {
  if (!value || typeof value !== 'object' || utilTypes.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalidResolvedIntent();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || !Object.hasOwn(descriptors[key], 'value'))) invalidResolvedIntent();
  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
}
function exactData(value, required, optional = []) {
  const data = plainData(value);
  if (required.some(key => !Object.hasOwn(data, key)) ||
      Object.keys(data).some(key => !required.includes(key) && !optional.includes(key))) invalidResolvedIntent();
  return data;
}
function arrayData(value) {
  if (!Array.isArray(value) || utilTypes.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) invalidResolvedIntent();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== value.length + 1) invalidResolvedIntent();
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = descriptors[index];
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalidResolvedIntent();
    return descriptor.value;
  });
}
function validReportedAt(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  return new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) === value.slice(0, 10);
}

// Presence opts into this contract, including an explicitly empty fact list.
// Host source authenticity is checked by the authority producer, not here.
export function readResolvedCleanupIntent(authority, selectedPlatforms = null) {
  const source = plainData(authority);
  if (!Object.hasOwn(source, 'resolvedIntent')) return null;
  const data = exactData(source.resolvedIntent, ['schema_version', 'cleanup_facts', 'repost_deleted_platforms']);
  if (data.schema_version !== 'publish-intent-resolution.v1') invalidResolvedIntent();
  const facts = arrayData(data.cleanup_facts).map(value => {
    const fact = exactData(value, ['platform', 'kind', 'human_message_id', 'turn', 'text_sha256', 'reported_at'], ['question']);
    if (!validPlatform(fact.platform) || !CLEANUP_KINDS.includes(fact.kind) || !validId(fact.human_message_id) ||
        !Number.isSafeInteger(fact.turn) || fact.turn < 0 || typeof fact.text_sha256 !== 'string' || !SHA256.test(fact.text_sha256) ||
        !validReportedAt(fact.reported_at)) invalidResolvedIntent();
    if (Object.hasOwn(fact, 'question')) {
      const question = exactData(fact.question, ['call_id', 'question_id', 'answer_sha256']);
      if (!validId(question.call_id) || !validId(question.question_id) ||
          typeof question.answer_sha256 !== 'string' || !SHA256.test(question.answer_sha256) ||
          question.answer_sha256 !== fact.text_sha256) invalidResolvedIntent();
      fact.question = Object.freeze(question);
    }
    return Object.freeze(fact);
  });
  if (new Set(facts.map(fact => fact.platform + ':' + fact.kind)).size !== facts.length) invalidResolvedIntent();
  const repost = arrayData(data.repost_deleted_platforms);
  if (repost.some(platform => !validPlatform(platform)) || new Set(repost).size !== repost.length) invalidResolvedIntent();
  if (selectedPlatforms !== null) {
    const selected = arrayData(selectedPlatforms);
    if (selected.some(platform => !validPlatform(platform)) || new Set(selected).size !== selected.length ||
        repost.some(platform => !selected.includes(platform))) invalidResolvedIntent();
  }
  return Object.freeze({ schema_version: data.schema_version, cleanup_facts: Object.freeze(facts),
    repost_deleted_platforms: Object.freeze(repost) });
}

function authorityIncludesPlatform(authority, platform) {
  const source = plainData(authority);
  return validPlatform(platform) && (source.useDefaultPlatforms === true ||
    Array.isArray(source.requestedPlatforms) && arrayData(source.requestedPlatforms).includes(platform));
}

export function hasAuthorityCleanupFact(authority, platform, kind) {
  const resolved = readResolvedCleanupIntent(authority);
  if (resolved === null) return false;
  return authorityIncludesPlatform(authority, platform) &&
    resolved.cleanup_facts.some(fact => fact.platform === platform && fact.kind === kind);
}

/**
 * Whether the authority's human message asked for one more intentional publication on this platform.
 * The Host derives `intentionalRepublish` from the bound human message; model arguments never supply it.
 * @param {object} authority Publication authority of the current call.
 * @param {string} platform Platform id.
 * @returns {boolean} True only for a direct human message (no plan or schedule) that covers the platform.
 */
export function hasAuthorityRepublish(authority, platform) {
  const source = plainData(authority);
  if (!Object.hasOwn(source, 'intentionalRepublish') || source.planContext) return false;
  const data = exactData(source.intentionalRepublish, ['schema_version', 'human_message_id', 'platforms']);
  if (data.schema_version !== 'publish-intentional-republish.v1' || data.human_message_id !== source.humanMessageId) invalidResolvedIntent();
  const platforms = arrayData(data.platforms);
  if (platforms.some(value => !validPlatform(value)) || new Set(platforms).size !== platforms.length) invalidResolvedIntent();
  return authorityIncludesPlatform(authority, platform) && platforms.includes(platform);
}

export function hasAuthorityRepost(authority, platform) {
  const resolved = readResolvedCleanupIntent(authority);
  if (resolved === null) return false;
  return authorityIncludesPlatform(authority, platform) && resolved.repost_deleted_platforms.includes(platform) &&
    resolved.cleanup_facts.some(fact => fact.platform === platform && fact.kind === 'PUBLISHED_WORK_DELETED');
}
