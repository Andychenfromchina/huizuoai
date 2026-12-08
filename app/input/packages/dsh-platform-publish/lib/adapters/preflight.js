// PB-08 (chat B part): read-only login / account / permission check per platform.
//
//   driver.preflight(page) -> { loggedIn, accountName, canPublish, evidence: { url, checkedAt, ... } }
//
// It only reads the page it is given: no click, no typing, no navigation.
// The composite adapter (adapters/index.js) opens a Host-owned inspection page
// on the platform's home, waits for the step's landmarks, calls this, and
// closes the page.
import { createSelectorRuntime } from './selector-map.js';

export const PREFLIGHT_SCHEMA = 'huizuo-platform-preflight.v1';
export const PREFLIGHT_PAGES = Object.freeze({
  douyin: Object.freeze({ origin: 'https://creator.douyin.com', url: 'https://creator.douyin.com/creator-micro/home', loginUrl: 'https://creator.douyin.com/creator-micro/home' }),
  kuaishou: Object.freeze({ origin: 'https://cp.kuaishou.com', url: 'https://cp.kuaishou.com/article/manage/video', loginUrl: 'https://cp.kuaishou.com/article/manage/video' }),
  wechat_channels: Object.freeze({ origin: 'https://channels.weixin.qq.com', url: 'https://channels.weixin.qq.com/platform', loginUrl: 'https://channels.weixin.qq.com/login.html' }),
});

// In-page read (bound with the selector map's `preflight` step).
export function readPreflightInPage() {
  const sel = __sel; // eslint-disable-line no-undef
  const clean = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const textOf = node => clean(node && (node.innerText != null ? node.innerText : node.textContent));
  const has = name => { try { return sel(name); } catch { return []; } };
  const names = sel('account_name').map(textOf).filter(value => value && value.length <= 100);
  const distinct = [...new Set(names)];
  return {
    names: distinct,
    login_prompt_count: sel('login_prompt').length,
    landing_login_count: has('landing_login').length,
    operator_block_count: sel('operator_block').length,
    publish_entry_count: sel('publish_entry').length,
    account_id_present: has('account_id').length > 0,
    // Round 4: the account ID line (抖音号：… / 视频号ID …), so a run can confirm the ID, not only the name.
    ids: [...new Set(has('account_id').map(textOf).filter(value => value && value.length <= 120))],
    url: location.origin + location.pathname,
  };
}

function safeUrl(url) {
  try { const parsed = new URL(url); return parsed.origin + parsed.pathname; } catch { return null; }
}

/** Interpret one in-page read. Pure; exported for tests. */
export function interpretPreflight(platform, raw, { checkedAt, mapVersion, strategies = null } = {}) {
  const loginShown = Number(raw?.login_prompt_count) > 0 || Number(raw?.landing_login_count) > 0;
  const names = Array.isArray(raw?.names) ? raw.names : [];
  const accountName = !loginShown && names.length === 1 ? names[0] : null;
  const ids = [...new Set((Array.isArray(raw?.ids) ? raw.ids : []).map(value => String(value).replace(/^\s*(?:抖音号|视频号ID|快手号)\s*[:：]?\s*/u, '').trim())
    .filter(value => /^[A-Za-z0-9_.-]{2,64}$/.test(value)))];
  const accountId = !loginShown && ids.length === 1 ? ids[0] : null;
  const loggedIn = !loginShown && (names.length >= 1 || raw?.account_id_present === true);
  let canPublish = null;
  if (loggedIn && Number(raw?.operator_block_count) > 0) canPublish = false;
  else if (loggedIn && Number(raw?.publish_entry_count) > 0) canPublish = true;
  return {
    loggedIn,
    accountName,
    accountId,
    canPublish,
    evidence: {
      schema_version: PREFLIGHT_SCHEMA,
      platform,
      url: safeUrl(raw?.url),
      checkedAt,
      login_marker_present: loginShown,
      account_name_candidates: names.length,
      operator_blocked: Number(raw?.operator_block_count) > 0,
      selector_map_version: mapVersion ?? null,
      selector_strategies: strategies,
      read_only: true,
    },
  };
}

/** Per-platform driver method: read-only check of an already-open platform page. */
export function createPreflightReader(platform, { clock = () => Date.now(), runtime = null } = {}) {
  const rt = runtime ?? createSelectorRuntime({ platform });
  return async function preflight(page, { signal } = {}) {
    if (!page || typeof page.evaluate !== 'function') {
      const error = new Error(`${platform} preflight needs an open page`);
      error.code = 'PLATFORM_PREFLIGHT_PAGE_REQUIRED';
      throw error;
    }
    const origin = PREFLIGHT_PAGES[platform].origin;
    if (safeUrl(page.url())?.startsWith(origin) !== true) {
      const error = new Error(`${platform} preflight page is not on ${origin}`);
      error.code = 'PLATFORM_PREFLIGHT_ORIGIN_MISMATCH';
      throw error;
    }
    const raw = await page.evaluate(rt.bind('preflight', readPreflightInPage));
    signal?.throwIfAborted();
    await rt.collect(page, signal);
    return interpretPreflight(platform, raw, {
      checkedAt: new Date(clock()).toISOString(), mapVersion: rt.version, strategies: rt.evidence().steps.preflight ?? null,
    });
  };
}
