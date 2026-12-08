// Trusted, installed adapters only. Adding an adapter here makes its metadata
// available to selection, persistence and transport without a second list.
const publicImmediate = Object.freeze({
  visibility: Object.freeze(['PUBLIC']),
  implementedVisibility: Object.freeze(['PUBLIC']),
  schedulePolicies: Object.freeze([]),
  implementedSchedules: Object.freeze(['IMMEDIATE']),
});
// PB-06: per-platform copy limits, checked before any upload page opens.
// Only sourced numbers are set. null = not enforced (no source yet); never
// replace null with a guessed number. Lengths count Unicode code points unless a unit is specified.
// severity 'block' (default) stops before any page opens; 'warn' is shown on the
// confirm card and does not stop publishing. Copy is never truncated.
const OPEN = null;
// Product owner, 12 Oct 2026: these values are the platforms' official limits.
const OFFICIAL = 'platform-official-limit:product-owner-confirmed-2026-10-12';
const OFFICIAL_DOUYIN = 'douyin-official-limit:product-owner-confirmed-2026-10-12-title-60-cjk-2-description-1000';
const copyLimits = fields => Object.freeze(Object.fromEntries(Object.entries(fields).map(([field, limit]) =>
  [field, limit === OPEN ? OPEN : Object.freeze({ ...limit })])));

// PB-12 (round 2): 仅自己可见 is implemented on Douyin and Kuaishou through the
// selector map (compose.visibility_only_self), read back before the submit
// opportunity and again before the click, and verified on the management row.
const privateVisibility = Object.freeze({
  ...publicImmediate,
  visibility: Object.freeze(['PUBLIC', 'ONLY_SELF']),
  implementedVisibility: Object.freeze(['PUBLIC', 'ONLY_SELF']),
});

export const PLATFORM_REGISTRY = Object.freeze({
  douyin: Object.freeze({
    origin: 'https://creator.douyin.com',
    managementPath: '/creator-micro/content/manage',
    coverRoles: Object.freeze(['portrait_3_4', 'landscape_4_3']),
    submitControlClickLimit: 1,
    publicationModes: privateVisibility,
    // Product owner, 12 Oct 2026: title (作品标题, shown under the video, used for
    // recommendation and search) max 60 characters, where a Chinese character
    // counts 2 (30 Chinese characters); description (作品描述) max 1000 characters.
    copyLimits: copyLimits({ title: { max: 60, unit: 'cjk_double', source: OFFICIAL_DOUYIN }, lead: OPEN,
      // The adapter types the lead, a newline and the description into 作品描述,
      // so that whole text is what is measured.
      description: { max: 1000, measures: 'lead_and_description', source: OFFICIAL_DOUYIN }, topic_count: OPEN, topic_length: OPEN }),
    loadDriver: async options => (await import('./adapters/douyin.js')).createDouyinDriver(options),
  }),
  wechat_channels: Object.freeze({
    origin: 'https://channels.weixin.qq.com',
    managementPath: '/platform/post/list',
    coverRoles: Object.freeze(['portrait_3_4']),
    submitControlClickLimit: 2,
    // Round 2: 定时 24 h ahead is implemented (selector map compose.schedule_*,
    // read back before the submit opportunity and before the click).
    // Round 4: the one-calendar-month policy uses the same picker (it turns to
    // the next month) and the same read-backs; owner, 13 Oct: scheduled test
    // posts on the persona go at least 7 days ahead (live check L3).
    publicationModes: Object.freeze({
      ...publicImmediate,
      schedulePolicies: Object.freeze(['ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI', 'TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI']),
      implementedSchedules: Object.freeze(['IMMEDIATE', 'TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI', 'ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI']),
    }),
    copyLimits: copyLimits({
      // Six visible characters minimum; the compose field weights the upper limit separately.
      short_title: { min: 6, max: 16, unit: 'wechat_title', source: 'wechat-compose-field-confirmed-2026-11-28' },
      description: { max: 2000, source: OFFICIAL }, topic_count: OPEN, topic_length: OPEN,
    }),
    loadDriver: async options => (await import('./adapters/wechat-channels.js')).createWechatChannelsDriver(options),
  }),
  kuaishou: Object.freeze({
    origin: 'https://cp.kuaishou.com',
    managementPath: '/article/manage/video',
    coverRoles: Object.freeze(['portrait_3_4']),
    submitControlClickLimit: 1,
    publicationModes: privateVisibility,
    // The Kuaishou adapter types only the description (作品描述); the title is
    // read from the copy but never sent, so its official limit is recorded and
    // not enforced (enforced: false). Checked on the real create page on
    // 13 Oct 2026: it has no title field (only 作品描述), so nothing to type.
    copyLimits: copyLimits({ title: { max: 50, enforced: false, source: OFFICIAL }, description: { max: 2000, source: OFFICIAL },
      topic_count: { max: 4, source: OFFICIAL }, topic_length: OPEN }),
    loadDriver: async options => (await import('./adapters/kuaishou.js')).createKuaishouDriver({
      ...options, clock: typeof options.clock === 'function' ? options.clock : undefined,
    }),
  }),
});

export const PLATFORMS = Object.freeze(Object.keys(PLATFORM_REGISTRY));
export const PLATFORM_ORIGINS = Object.freeze(Object.fromEntries(
  Object.entries(PLATFORM_REGISTRY).map(([id, entry]) => [id, entry.origin]),
));

export function getPlatformRegistration(id) {
  return typeof id === 'string' && Object.hasOwn(PLATFORM_REGISTRY, id)
    ? PLATFORM_REGISTRY[id] : undefined;
}
