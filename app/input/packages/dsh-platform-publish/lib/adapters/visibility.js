// PB-12: "only me" (仅自己可见) on Douyin and Kuaishou.
//
// The selection is made on the compose page through the selector map
// (compose.visibility_*), read back before it is relied on, and read back
// again before the submit click. The read-backs produce the publisher's
// `baishang-publication-mode-readback.v1` evidence; without it the publisher
// never reports a private post as verified.
import { publicationModeDigest, normalizePublicationMode } from '../publication-mode.js';

export const VISIBILITY_TARGETS = Object.freeze({ PUBLIC: 'visibility_public', FRIENDS: 'visibility_friends', ONLY_SELF: 'visibility_only_self' });
// What a management row shows for a private post. Read from the platform's own
// row text; never inferred from what was requested.
export const PRIVATE_ROW_MARKER = /仅自己可见|私密|仅自己/;

export function requestedVisibility(platform, plan) {
  return normalizePublicationMode(platform, plan).visibility ?? 'PUBLIC';
}

// In-page: state of the three options (bound with the map's compose step).
export function readVisibilityInPage() {
  const sel = __sel; // eslint-disable-line no-undef
  const checked = node => {
    if (!node) return false;
    if (node.getAttribute && node.getAttribute('data-checked') === 'true') return true;
    if (node.getAttribute && node.getAttribute('aria-checked') === 'true') return true;
    if (/(^|\s)[\w-]*-checked(\s|$)/.test(String(node.className && node.className.baseVal != null ? node.className.baseVal : node.className || ''))) return true;
    const input = node.tagName === 'INPUT' ? node : (node.querySelector && node.querySelector('input[type="radio"],input[type="checkbox"]'));
    return Boolean(input && input.checked);
  };
  const out = {};
  for (const [key, target] of [['PUBLIC', 'visibility_public'], ['FRIENDS', 'visibility_friends'], ['ONLY_SELF', 'visibility_only_self']]) {
    const nodes = sel(target);
    // A role/label strategy may return the input; report on its label when there is one.
    const owners = nodes.map(n => (n.tagName === 'INPUT' && n.closest ? (n.closest('label') || n) : n));
    out[key] = { count: owners.length, checked: owners.length === 1 ? checked(owners[0]) : null };
  }
  out.url = location.origin + location.pathname;
  return out;
}

export function selectedVisibility(state) {
  if (!state) return null;
  const keys = ['PUBLIC', 'FRIENDS', 'ONLY_SELF'];
  if (keys.some(key => state[key]?.count !== 1)) return null;
  const on = keys.filter(key => state[key].checked === true);
  return on.length === 1 ? on[0] : null;
}

function visibilityError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  Object.assign(error, extra);
  return error;
}

/**
 * Select `visibility` on the compose page and read it back.
 * One click at most. Throws (DEFINITIVE_NOT_APPLIED before the click,
 * UNCERTAIN after it) unless the read-back shows exactly the requested option.
 */
export async function selectVisibility(page, { platform, runtime, visibility, onBeforeMutation = async () => {}, settleMs = 600 }) {
  if (!Object.hasOwn(VISIBILITY_TARGETS, visibility)) throw visibilityError('PUBLICATION_MODE_INVALID', `${platform}: unknown visibility ${visibility}`);
  await runtime.checkLandmarks(page, 'compose', { timeoutMs: 10_000 });
  const read = async () => page.evaluate(runtime.bind('compose', readVisibilityInPage));
  const before = await read();
  const current = selectedVisibility(before);
  if (current === null && ['PUBLIC', 'FRIENDS', 'ONLY_SELF'].some(key => before[key]?.count !== 1)) {
    throw visibilityError('PLATFORM_UI_CHANGED', `${platform}页面结构已变化：可见范围选项不唯一（选择器版本 ${runtime.version}）；未点击任何控件`, {
      platform, step: 'compose', selector_map_version: runtime.version,
      selector_strategy: { map_version: runtime.version, map_sha256: runtime.sha256, step: 'compose', target: VISIBILITY_TARGETS[visibility], state: before },
    });
  }
  if (current === visibility) return { changed: false, before: current, after: current, click_attempted: false };
  const located = await runtime.locator(page, 'compose', VISIBILITY_TARGETS[visibility]);
  if (located.count !== 1) {
    throw visibilityError('PLATFORM_UI_CHANGED', `${platform}页面结构已变化：未唯一找到「${visibility}」可见范围（选择器版本 ${runtime.version}）；未点击任何控件`, {
      platform, step: 'compose', selector_map_version: runtime.version,
      selector_strategy: { map_version: runtime.version, map_sha256: runtime.sha256, step: 'compose', target: VISIBILITY_TARGETS[visibility], tried: located.tried },
    });
  }
  // A role strategy may resolve the (visually hidden) radio input; click its label.
  const clickTarget = (await located.locator.evaluate(node => node.tagName)) === 'INPUT'
    ? located.locator.locator('xpath=ancestor::label[1]') : located.locator;
  await onBeforeMutation();
  try {
    await clickTarget.click({ timeout: 8_000 });
  } catch (error) {
    error.outcome = 'UNCERTAIN';
    error.code ??= 'PUBLICATION_MODE_SELECTION_UNCERTAIN';
    throw error;
  }
  if (typeof page.waitForTimeout === 'function') await page.waitForTimeout(settleMs);
  const after = selectedVisibility(await read());
  if (after !== visibility) {
    const error = new Error(`${platform}: 可见范围选择后回读为 ${after ?? '未知'}，不是 ${visibility}`);
    error.code = 'PUBLICATION_MODE_READBACK_MISMATCH';
    error.outcome = 'UNCERTAIN';
    throw error;
  }
  return { changed: true, before: current, after, click_attempted: true, strategy: located.strategy };
}

/** Read the selection without changing it (pre-submit, final re-check). */
export async function readSelectedVisibility(page, runtime) {
  return selectedVisibility(await page.evaluate(runtime.bind('compose', readVisibilityInPage)));
}

/** The publisher's read-back evidence (see direct-human-publisher validatePublicationModeReadback). */
export function publicationModeEvidence({ platform, plan, phase, intentId, packageDigest, sourceVideoSha256, targetId, uploadRef, visibility, observedAt, scheduleVerified = false }) {
  const mode = normalizePublicationMode(platform, plan);
  return {
    schema_version: 'baishang-publication-mode-readback.v1',
    platform,
    phase,
    intent_id: intentId,
    manifest_sha256: packageDigest,
    source_video_sha256: sourceVideoSha256,
    target_id: targetId,
    upload_ref: uploadRef,
    mode_sha256: publicationModeDigest(platform, mode),
    visibility: mode.visibility ?? null,
    schedule: mode.schedule,
    observed_at: new Date(observedAt).toISOString(),
    // A 定时 mode also needs its exact time read back (scheduleVerified).
    selection_verified: visibility === (mode.visibility ?? 'PUBLIC') && (mode.schedule === 'IMMEDIATE' || scheduleVerified === true),
    readback_count: 1,
  };
}
