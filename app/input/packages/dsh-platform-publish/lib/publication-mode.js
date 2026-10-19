import { PlatformBridgeError, canonicalDigest } from './contracts.js';
import { PLATFORMS, getPlatformRegistration } from './platform-registry.js';

const MODE_FIELDS = ['schedule', 'visibility', 'schedule_policy', 'schedule_frozen_at'];
const MONTH_POLICY = 'ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI';
// Round 2 (chat B, product owner 13 Oct 2026): the WeChat Channels canary posts
// with 定时 set 24 hours ahead so the test post can be deleted before it goes
// out. The platform picker has minute precision, so the time is rounded up.
export const DAY_POLICY = 'TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI';
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function fail(code, message) {
  const error = new PlatformBridgeError(code, message, 409);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  throw error;
}

function assertPlainObject(value, label) {
  if (value === null || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail('PUBLICATION_MODE_INVALID', `${label}必须是普通对象`);
  }
}

function modeFields(plan) {
  assertPlainObject(plan, '发布计划');
  const mode = {};
  for (const key of MODE_FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(plan, key);
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
      fail('PUBLICATION_MODE_INVALID', `${key}必须是可枚举数据字段`);
    }
    mode[key] = descriptor.value;
  }
  return mode;
}

// Parse before Date construction: Date.parse silently rolls an invalid Feb 30 forward.
function isoInstant(value, label) {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) fail('PUBLICATION_MODE_INVALID', `${label}必须是含秒与显式时区的ISO时间`);
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), Number((fraction ?? '').padEnd(3, '0')));
  const offsetHours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const offsetMinutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) ||
      date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 ||
      Number(second) > 59 || offsetHours > 23 || offsetMinutes > 59) {
    fail('PUBLICATION_MODE_INVALID', `${label}包含无效日期、时间或时区`);
  }
  const direction = zone[0] === '-' ? -1 : 1;
  return date.getTime() - direction * (offsetHours * 60 + offsetMinutes) * 60_000;
}

function shanghaiIso(instant) {
  const shifted = new Date(instant + SHANGHAI_OFFSET_MS);
  if (!Number.isFinite(shifted.getTime()) || shifted.getUTCFullYear() < 0 || shifted.getUTCFullYear() > 9999) {
    fail('PUBLICATION_MODE_INVALID', '定时时间超出四位ISO年份范围');
  }
  return shifted.toISOString().replace(/\.000Z$/, 'Z').replace(/Z$/, '+08:00');
}

export function freezeOneCalendarMonthSchedule(frozenAt) {
  const frozenInstant = isoInstant(frozenAt, 'schedule_frozen_at');
  const local = new Date(frozenInstant + SHANGHAI_OFFSET_MS);
  const day = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + 1);
  const monthEnd = new Date(local);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  local.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
  // Round 4 (live, 13 Oct): WeChat's 定时 takes whole minutes only.
  // Round 5 (A5, owner 13 Oct 21:22): the month target is rounded DOWN to the whole
  // minute. WeChat disables any minute later than now + one month, so rounding up
  // could fail at the picker; the time may be up to 59 s short of a full month.
  // The 24 h policy still rounds up.
  return {
    schedule: shanghaiIso(Math.floor((local.getTime() - SHANGHAI_OFFSET_MS) / 60_000) * 60_000),
    schedule_policy: MONTH_POLICY,
    schedule_frozen_at: shanghaiIso(frozenInstant),
  };
}

export function freezeTwentyFourHourSchedule(frozenAt) {
  const frozenInstant = isoInstant(frozenAt, 'schedule_frozen_at');
  const target = Math.ceil((frozenInstant + 24 * 60 * 60_000) / 60_000) * 60_000;
  return {
    schedule: shanghaiIso(target),
    schedule_policy: DAY_POLICY,
    schedule_frozen_at: shanghaiIso(frozenInstant),
  };
}

export function normalizePublicationMode(platform, plan) {
  if (!PLATFORMS.includes(platform)) fail('PUBLICATION_MODE_INVALID', '发布模式的平台不受支持');
  const capabilities = getPlatformRegistration(platform).publicationModes;
  const input = modeFields(plan);
  const mode = { schedule: Object.hasOwn(input, 'schedule') ? input.schedule : 'IMMEDIATE' };
  if (Object.hasOwn(input, 'visibility')) {
    if (!capabilities.visibility.includes(input.visibility)) {
      fail('PUBLICATION_MODE_INVALID', `${platform}.visibility无效或不受支持`);
    }
    mode.visibility = input.visibility;
  }
  if (mode.schedule === 'IMMEDIATE') {
    if (Object.hasOwn(input, 'schedule_policy') || Object.hasOwn(input, 'schedule_frozen_at')) {
      fail('PUBLICATION_MODE_INVALID', '即时发布不能携带定时策略或冻结时间');
    }
    return mode;
  }
  if (!capabilities.schedulePolicies.includes(input.schedule_policy) || ![MONTH_POLICY, DAY_POLICY].includes(input.schedule_policy)) {
    fail('PUBLICATION_MODE_INVALID', `${platform}尚未接入该定时策略`);
  }
  const frozen = input.schedule_policy === DAY_POLICY
    ? freezeTwentyFourHourSchedule(input.schedule_frozen_at) : freezeOneCalendarMonthSchedule(input.schedule_frozen_at);
  if (shanghaiIso(isoInstant(mode.schedule, 'schedule')) !== frozen.schedule) {
    fail('PUBLICATION_MODE_INVALID', input.schedule_policy === DAY_POLICY
      ? 'schedule必须等于首次冻结时间加24小时（上海时区，向上取整到分钟）'
      : 'schedule必须等于首次冻结时间在上海时区加一个日历月');
  }
  return { ...mode, ...frozen };
}

// Owner decision (14 Oct 2026, 08:24): the agent chooses visibility and 定时 from the
// conversation (not the user on the card). The agent's choice is short; the Host turns
// it into the exact manifest mode here (the time frozen now), writes it into the
// manifest, and the card shows it; the user's click binds it. Nothing the platform
// does not offer is ever substituted: a refused choice is an error, never a fallback.
const PLATFORM_NAMES = { douyin: '抖音', kuaishou: '快手', wechat_channels: '视频号' };
export const PUBLICATION_CHOICE_SCHEDULES = Object.freeze({ IMMEDIATE: null, IN_24_HOURS: DAY_POLICY, IN_ONE_MONTH: MONTH_POLICY });
export const PUBLICATION_CHOICE_VISIBILITY = Object.freeze(['PUBLIC', 'ONLY_SELF']);
export function publicationModeFromChoice(platform, choice = {}, { now = Date.now() } = {}) {
  if (!PLATFORMS.includes(platform)) fail('PUBLICATION_MODE_INVALID', '发布方式的平台不受支持');
  assertPlainObject(choice, '发布方式选择');
  if (Reflect.ownKeys(choice).some(key => !['visibility', 'schedule'].includes(key))) fail('PUBLICATION_MODE_INVALID', '发布方式选择只含 visibility 与 schedule');
  const name = PLATFORM_NAMES[platform] ?? platform;
  const capabilities = getPlatformRegistration(platform).publicationModes;
  const visibility = choice.visibility ?? 'PUBLIC';
  if (!PUBLICATION_CHOICE_VISIBILITY.includes(visibility)) fail('PUBLICATION_MODE_INVALID', 'visibility 只能是 PUBLIC 或 ONLY_SELF');
  if (!capabilities.visibility.includes(visibility) || !capabilities.implementedVisibility.includes(visibility))
    fail('PUBLICATION_MODE_INVALID', `${name}不支持仅自己可见；没有上传。请改为公开，或只在抖音、快手上仅自己可见。`);
  const scheduleChoice = choice.schedule ?? 'IMMEDIATE';
  if (!Object.hasOwn(PUBLICATION_CHOICE_SCHEDULES, scheduleChoice)) fail('PUBLICATION_MODE_INVALID', 'schedule 只能是 IMMEDIATE、IN_24_HOURS 或 IN_ONE_MONTH');
  const mode = Object.hasOwn(choice, 'visibility') ? { visibility } : {};
  if (scheduleChoice === 'IMMEDIATE') return { schedule: 'IMMEDIATE', ...mode };
  const policy = PUBLICATION_CHOICE_SCHEDULES[scheduleChoice];
  if (!capabilities.schedulePolicies.includes(policy) || !capabilities.implementedSchedules.includes(policy)) {
    const error = new PlatformBridgeError('PUBLISH_SCHEDULE_NOT_OFFERED', capabilities.schedulePolicies.length
      ? `${name}只支持 24 小时后或一个月后的定时发布；没有上传。请改成其中一种，或改为立即发布。`
      : `${name}不支持定时发布（目前只有视频号可以定时，24 小时后或一个月后）；没有上传。请改为立即发布，或只在视频号上定时。`, 409);
    error.outcome = 'DEFINITIVE_NOT_APPLIED';
    error.external_writes_performed = false;
    throw error;
  }
  if (!Number.isFinite(now)) fail('PUBLICATION_MODE_INVALID', '冻结时间无效');
  const frozenAt = shanghaiIso(Math.floor(now / 1000) * 1000);
  const out = { ...mode, ...(policy === DAY_POLICY ? freezeTwentyFourHourSchedule(frozenAt) : freezeOneCalendarMonthSchedule(frozenAt)) };
  normalizePublicationMode(platform, out); // the same check the manifest gets
  return out;
}

export function publicationModeDigest(platform, plan) {
  return canonicalDigest({ platform, ...normalizePublicationMode(platform, plan) });
}

export function assertRequestedPublicationModes(manifest, requested, modes) {
  if (modes === undefined) return;
  assertPlainObject(modes, 'publication_modes');
  if (!Array.isArray(requested) || requested.length === 0 || new Set(requested).size !== requested.length ||
      Reflect.ownKeys(modes).length !== requested.length || requested.some((platform) => !Object.hasOwn(modes, platform))) {
    fail('PUBLICATION_MODE_INVALID', 'publication_modes平台集合必须与本次请求完全一致');
  }
  for (const platform of requested) {
    const descriptor = Object.getOwnPropertyDescriptor(modes, platform);
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
      fail('PUBLICATION_MODE_INVALID', 'publication_modes必须包含可枚举平台数据字段');
    }
    const supplied = descriptor.value;
    assertPlainObject(supplied, `${platform}发布模式`);
    if (Reflect.ownKeys(supplied).some((key) => !MODE_FIELDS.includes(key))) {
      fail('PUBLICATION_MODE_INVALID', `${platform}发布模式含未知字段`);
    }
    if (publicationModeDigest(platform, supplied) !== publicationModeDigest(platform, manifest?.platforms?.[platform])) {
      fail('PUBLICATION_MODE_MISMATCH', `${platform}工具请求与manifest发布模式不一致`);
    }
  }
}

export function assertPublicationModeImplemented(platform, plan) {
  const mode = normalizePublicationMode(platform, plan);
  const capabilities = getPlatformRegistration(platform).publicationModes;
  // Never substitute a public/immediate action for an unsupported requested mode.
  const scheduleKind = mode.schedule === 'IMMEDIATE' ? 'IMMEDIATE' : mode.schedule_policy;
  if (!capabilities.implementedSchedules.includes(scheduleKind)) {
    fail('BLOCKED_SCHEDULE_UNSUPPORTED', `${platform}精确定时控件尚未通过真实页面验收，禁止即时回退`);
  }
  if (!capabilities.implementedVisibility.includes(mode.visibility ?? 'PUBLIC')) {
    fail('BLOCKED_VISIBILITY_UNSUPPORTED', `${platform}仅自己可见控件尚未通过真实页面验收，禁止公开回退`);
  }
}

/** Validate an optional manifest-side mode contract before any adapter action. Pure read. */
export function assertManifestPublicationModes(manifest) {
  assertPlainObject(manifest, 'manifest');
  const modesDescriptor = Object.getOwnPropertyDescriptor(manifest, 'publication_modes');
  if (modesDescriptor === undefined) return; // Legacy manifests have no duplicate mode contract.
  if (!Object.hasOwn(modesDescriptor, 'value') || !modesDescriptor.enumerable) {
    fail('PUBLICATION_MODE_INVALID', 'manifest.publication_modes必须是可枚举数据字段');
  }
  const modes = modesDescriptor.value;
  assertPlainObject(modes, 'manifest.publication_modes');
  const platformsDescriptor = Object.getOwnPropertyDescriptor(manifest, 'platforms');
  if (!platformsDescriptor || !Object.hasOwn(platformsDescriptor, 'value') || !platformsDescriptor.enumerable) {
    fail('PUBLICATION_MODE_INVALID', 'manifest.platforms必须是可枚举数据字段');
  }
  const platforms = platformsDescriptor.value;
  assertPlainObject(platforms, 'manifest.platforms');
  const declared = Reflect.ownKeys(platforms);
  if (!declared.length || declared.some(p => !PLATFORMS.includes(p)) ||
      Reflect.ownKeys(modes).length !== declared.length || declared.some(p => !Object.hasOwn(modes, p))) {
    fail('PUBLICATION_MODE_INVALID', 'manifest.publication_modes平台集合必须与manifest.platforms完全一致且受支持');
  }
  for (const platform of declared) {
    const digests = [];
    for (const [label, map] of [['platforms', platforms], ['publication_modes', modes]]) {
      const descriptor = Object.getOwnPropertyDescriptor(map, platform);
      if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
        fail('PUBLICATION_MODE_INVALID', `manifest.${label}.${platform}必须是可枚举数据字段`);
      }
      const plan = descriptor.value;
      assertPlainObject(plan, `manifest.${label}.${platform}`);
      if (label === 'publication_modes' && Reflect.ownKeys(plan).some(k => !MODE_FIELDS.includes(k))) {
        fail('PUBLICATION_MODE_INVALID', `manifest.${label}.${platform}含未知字段`);
      }
      try { digests.push(publicationModeDigest(platform, plan)); }
      catch (error) {
        if (error instanceof PlatformBridgeError) fail(error.code, `manifest.${label}.${platform}无效：${error.message}`);
        throw error;
      }
    }
    if (digests[0] !== digests[1]) fail('PUBLICATION_MODE_MISMATCH', `${platform}manifest.publication_modes与manifest.platforms发布模式不一致`);
  }
}
