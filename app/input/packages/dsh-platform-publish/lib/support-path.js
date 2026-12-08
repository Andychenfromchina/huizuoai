// R9A C3 (owner, 14 Oct ~11:55): the App's support path for a platform PB-09 stopped
// after the same error twice (NEEDS_SUPPORT).
//   1. show the stop in plain words;
//   2. 获取帮助: a local, redacted support summary the user can copy or save (no network);
//   3. lift the stop from the App, behind a confirm dialog: one new attempt; the same error
//      again stops it again. Never lifts anything else.
// A Host route for the App's own UI (loopback, same origin). It is not a tool: the agent
// cannot call it.
import { readFileSync } from 'node:fs';
import { MAY_HAVE_SUBMITTED_STATES, publishTaskResult } from './publish-task-state.js';

export const SUPPORT_ROUTE = '/api/baishang/platform-publish/support';
export const SUPPORT_SUMMARY_SCHEMA = 'huizuo-publish-support-summary.v1';
export const SUPPORT_LIFT_CONFIRM = 'LIFT_STOP_CONFIRMED';
export const SUPPORT_LIFT_REASON = 'app_user_confirmed';

/** Every user-facing word of the support path, in one place (the owner may change them here). */
export const SUPPORT_TEXT = Object.freeze({
  zh: Object.freeze({
    title: '该平台已停止发布',
    stopped: ({ platform, codeText }) => `${platform}：同一错误出现了两次（${codeText}），已停止。解除之前，不会再向${platform}发送任何内容。`,
    getHelp: '获取帮助',
    helpIntro: '下面是本机生成的支持摘要（不含登录信息、手机号和文件内容），可以复制或保存后发给技术支持。不会自动发送。',
    copy: '复制', save: '保存',
    lift: '解除停止',
    liftConfirmTitle: '解除停止？',
    liftConfirmBody: ({ platform }) => `解除后，只允许在${platform}再试一次。如果同样的错误再次出现，会再次停止。已经可能提交过的平台不受影响，仍只读核验。`,
    liftConfirm: '确认解除', liftCancel: '取消',
    lifted: ({ platform }) => `已解除：${platform}可以再试一次。`,
    liftDisabled: '解除停止需由技术支持操作。',
  }),
  en: Object.freeze({
    title: 'Publishing to this platform has stopped',
    stopped: ({ platform, codeText }) => `${platform}: the same error happened twice (${codeText}), so it stopped. Nothing more is sent to ${platform} until the stop is lifted.`,
    getHelp: 'Get help',
    helpIntro: 'A support summary made on this computer (no login data, phone numbers or file contents). Copy or save it and send it to support. Nothing is sent automatically.',
    copy: 'Copy', save: 'Save',
    lift: 'Lift the stop',
    liftConfirmTitle: 'Lift the stop?',
    liftConfirmBody: ({ platform }) => `This allows one more try on ${platform}. If the same error happens again, it stops again. Platforms that may already have been submitted are not affected and stay read only.`,
    liftConfirm: 'Lift', liftCancel: 'Cancel',
    lifted: ({ platform }) => `Lifted: ${platform} may try once more.`,
    liftDisabled: 'Only support staff can lift this stop.',
  }),
  platforms: Object.freeze({ zh: { douyin: '抖音', kuaishou: '快手', wechat_channels: '视频号' }, en: { douyin: 'Douyin', kuaishou: 'Kuaishou', wechat_channels: 'WeChat Channels' } }),
  // The error code "in words": the Chinese message the Host already has for it, else the code itself.
});

const HEX64 = /^[0-9a-f]{64}$/u;
const PLATFORMS = ['douyin', 'kuaishou', 'wechat_channels'];
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/u;

/** Remove what a support summary must never carry: login data, phone numbers, user paths. */
// Login data as `key=value`, `key: value` or JSON `"key": "value"`; the key may be part of a longer name
// (msToken, csrf_token, sessionid_ss, x-auth-token...).
const SECRET_PAIR = /(["']?)([A-Za-z0-9_-]*(?:cookie|token|sessionid|session_id|session|sid|authorization|bearer|password|passwd|secret|ticket|credential|web_st|_st|passtoken|userid)[A-Za-z0-9_-]*)\1(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Bearer\s+)?[^\s"';,&}]+)/giu;
// A lowercase hex run of 32+ (sha256, task ids) is an identifier, never a phone number: kept as is.
const HEX_RUN = /[0-9a-f]{32,}/gu;
export function redactText(value) {
  const ids = [];
  const kept = String(value).replace(HEX_RUN, hex => { ids.push(hex); return `\u0000${ids.length - 1}\u0000`; });
  return kept
    // A cookie header carries every pair to the end of its line.
    .replace(/\b(set-cookie|cookie)\s*:[^\n]*/giu, '$1: [REDACTED]')
    .replace(SECRET_PAIR, (_, q, key) => `${q}${key}${q}=[REDACTED]`)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gu, 'Bearer [REDACTED]')
    .replace(/(?<![0-9A-Za-z])(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?![0-9A-Za-z])/gu, '[PHONE]')
    // User and machine paths (POSIX home/system folders, any Windows drive path): removed whole, file name included.
    // A quoted path is removed whole (it may hold spaces); then unquoted ones up to the next space.
    .replace(/(["'])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?:Users|home|root|var|private|tmp|Volumes|mnt|opt|data|Documents)\/)[^"'\n]*\1/giu, '$1[PATH]$1')
    .replace(/(?:[A-Za-z]:)?(?:[\\/](?:Users|home|root|var|private|tmp|Volumes|mnt|opt|data|Documents)[\\/])[^\s"'<>|]*/giu, '[PATH]')
    .replace(/(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]|\\\\|~[\\/])[^\s"'<>|]*/gu, '[PATH]')
    // A path whose file name holds spaces leaves a tail like "b.mp4" after [PATH]: dropped up to a known media/file extension.
    .replace(/\[PATH\](?: [^\s"'<>|\/\\]+)+?\.(?:mp4|mov|m4v|webm|jpg|jpeg|png|webp|json|txt|md)\b/giu, '[PATH]')
    .replace(/\u0000(\d+)\u0000/gu, (_, i) => ids[Number(i)])
    .slice(0, 4000);
}
const SENSITIVE_KEY = /cookie|token|secret|password|passwd|authorization|session|phone|mobile|path|file|content|bytes/iu;
function redactValue(value, depth = 0) {
  if (depth > 6) return null;
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 20).map(v => redactValue(v, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).filter(([k]) => !SENSITIVE_KEY.test(k) || k === 'manifestPath').slice(0, 40)
      .map(([k, v]) => [k, k === 'manifestPath' ? redactText(v) : redactValue(v, depth + 1)]));
  return value;
}

function codeInWords(code, messages = {}) {
  return typeof messages[code] === 'string' ? `${code}：${messages[code].replace(/[。.]$/u, '')}` : code;
}

/** The plain stop message for one stopped platform (a `publish_task` row with next NEEDS_SUPPORT). */
export function supportStopMessage({ platform, code, locale = 'zh', messages = {} }) {
  const words = SUPPORT_TEXT[locale] ?? SUPPORT_TEXT.zh;
  const name = SUPPORT_TEXT.platforms[locale]?.[platform] ?? platform;
  return words.stopped({ platform: name, codeText: codeInWords(code, messages) });
}

/** The platforms a `publish_task` shows as stopped, with their code. Empty for any other state. */
export function stoppedPlatforms(publishTask) {
  const rows = publishTask && typeof publishTask === 'object' && publishTask.platforms && typeof publishTask.platforms === 'object' ? publishTask.platforms : {};
  return Object.entries(rows).filter(([platform, row]) => PLATFORMS.includes(platform) && row?.next === 'NEEDS_SUPPORT' && row?.may_have_submitted !== true)
    .map(([platform, row]) => ({ platform, code: CODE.test(row?.error?.code ?? '') ? row.error.code : 'UNKNOWN' }));
}

/**
 * The local support summary: work id and version, platform, the two error codes and their
 * times, the `publish_task` row, app and package versions. Redacted; never sent anywhere.
 */
export function buildSupportSummary({ record, others = [], versions = {}, locale = 'zh', messages = {}, now = new Date().toISOString() }) {
  const platform = record.platform;
  const code = record.needs_support?.code ?? null;
  const errors = [record, ...others].flatMap(r => (r.errors ?? []).map(e => ({ ...e, task_id: r.task_id })))
    .filter(e => e.code === code).sort((a, b) => (a.n ?? 0) - (b.n ?? 0)).slice(-2)
    .map(e => ({ code: e.code, at: e.at, attempt: e.attempt ?? null, ...(e.deferred_for ? { repair: e.deferred_for } : {}) }));
  const row = publishTaskResult({ taskId: record.task_id, platforms: [platform], records: { [platform]: record } }).platforms[platform];
  const summary = redactValue({
    schema_version: SUPPORT_SUMMARY_SCHEMA,
    made_at: now,
    work: { package_id: record.work?.package_id ?? null, video_sha256: record.work?.video_sha256 ?? null },
    task_id: record.task_id,
    platform,
    stopped: { code, in_words: codeInWords(code, messages), at: record.needs_support?.at ?? null },
    errors,
    publish_task_row: row,
    versions: { app: versions.app ?? null, package: versions.package ?? null },
  });
  const text = [
    `【支持摘要 / support summary】${SUPPORT_SUMMARY_SCHEMA}`,
    `平台 platform: ${platform}`,
    `作品 work: ${summary.work.package_id ?? '-'} · video ${summary.work.video_sha256 ?? '-'}`,
    `任务 task: ${summary.task_id}`,
    `停止 stopped: ${summary.stopped.in_words} @ ${summary.stopped.at ?? '-'}`,
    ...summary.errors.map((e, i) => `错误 ${i + 1}: ${e.code} @ ${e.at}${e.repair ? ` (repair ${e.repair})` : ''}`),
    `publish_task: ${JSON.stringify(summary.publish_task_row)}`,
    `versions: app ${summary.versions.app ?? '-'} · package ${summary.versions.package ?? '-'}`,
  ].join('\n');
  return { ...summary, text: text.split('\n').map(redactText).join('\n') };
}

export function packageVersion() {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? null; } catch { return null; }
}

/**
 * The Host side of the support path. `liftEnabled` is the owner's flag (default on): off,
 * only support staff (Host only, `clearSupportHold`) can lift.
 */
export function createSupportPath({ taskStates, versions = {}, liftEnabled = true, messages = {}, clock = Date.now }) {
  if (!taskStates) throw new TypeError('createSupportPath requires the PB-09 store');
  const refuse = (code, message, status = 409) => { const error = new Error(message); error.code = code; error.status = status; throw error; };
  const isStopped = record => Boolean(record?.needs_support) && !MAY_HAVE_SUBMITTED_STATES.includes(record.state);
  // The task's own record, or (review) the record of another task of the same work whose stop
  // holds this one: a second task refused by that hold shows and lifts the same stop.
  async function stoppedRecord(taskId, platform) {
    if (!HEX64.test(taskId ?? '') || !PLATFORMS.includes(platform)) refuse('SUPPORT_REQUEST_INVALID', '请求无效', 400);
    const record = await taskStates.get(taskId, platform);
    if (!record) refuse('SUPPORT_TASK_NOT_FOUND', '没有找到这个发布任务', 404);
    if (isStopped(record) || !record.work || MAY_HAVE_SUBMITTED_STATES.includes(record.state)) return record;
    const [held] = typeof taskStates.supportHoldsForWork === 'function' ? await taskStates.supportHoldsForWork(record.work, platform) : [];
    return held ?? record;
  }
  return Object.freeze({
    liftEnabled,
    async view({ taskId, platform, locale = 'zh' }) {
      const record = await stoppedRecord(taskId, platform);
      const words = SUPPORT_TEXT[locale] ?? SUPPORT_TEXT.zh;
      const name = SUPPORT_TEXT.platforms[locale]?.[platform] ?? platform;
      if (!isStopped(record)) return { stopped: false };
      return { stopped: true, platform, code: record.needs_support.code, can_lift: liftEnabled,
        text: { title: words.title, message: supportStopMessage({ platform, code: record.needs_support.code, locale, messages }),
          getHelp: words.getHelp, helpIntro: words.helpIntro, copy: words.copy, save: words.save,
          lift: words.lift, liftConfirmTitle: words.liftConfirmTitle, liftConfirmBody: words.liftConfirmBody({ platform: name }),
          liftConfirm: words.liftConfirm, liftCancel: words.liftCancel, liftDisabled: words.liftDisabled } };
    },
    async summary({ taskId, platform, locale = 'zh' }) {
      const record = await stoppedRecord(taskId, platform);
      if (!isStopped(record)) refuse('SUPPORT_NOT_STOPPED', '该平台没有因同一错误两次而停止');
      const others = record.work ? (await taskStates.recordsForWork(record.work, platform)).filter(r => r.task_id !== record.task_id && !r.unreadable) : [];
      return buildSupportSummary({ record, others, versions, locale, messages, now: new Date(clock()).toISOString() });
    },
    async lift({ taskId, platform, confirm, locale = 'zh', assertCurrent = () => {} }) {
      if (!liftEnabled) refuse('SUPPORT_LIFT_DISABLED', SUPPORT_TEXT.zh.liftDisabled, 403);
      if (confirm !== SUPPORT_LIFT_CONFIRM) refuse('SUPPORT_LIFT_CONFIRM_REQUIRED', '需要在确认对话框中确认后才能解除', 400);
      const record = await stoppedRecord(taskId, platform);
      // Only a same-error stop. Never ALREADY_SUBMITTED, STATUS_READ_ONLY or a possible submit.
      if (!isStopped(record)) refuse('SUPPORT_LIFT_NOT_STOPPED', '该平台不是因同一错误两次而停止；无法解除', 409);
      assertCurrent();
      await taskStates.clearSupportHold(record.work, platform, { reason: SUPPORT_LIFT_REASON, assertCurrent });
      const name = SUPPORT_TEXT.platforms[locale]?.[platform] ?? platform;
      return { lifted: true, platform, message: (SUPPORT_TEXT[locale] ?? SUPPORT_TEXT.zh).lifted({ platform: name }) };
    },
  });
}

/** The App route (loopback, same origin, small JSON body). Not a tool. */
export function createSupportHandler({ supportPath, readReceipts = null, browserRequest = null, verifyClick = null, authorizeRequest = null }) {
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin' });
    res.end(JSON.stringify(body));
  };
  const loopback = req => {
    const address = req.socket?.remoteAddress;
    const peer = typeof address === 'string' && (address === '::1' || /^127(?:\.\d{1,3}){3}$/u.test(address) || /^::ffff:127(?:\.\d{1,3}){3}$/iu.test(address));
    let host = false;
    try { host = ['127.0.0.1', 'localhost'].includes(new URL(`http://${req.headers.host}`).hostname); } catch { host = false; }
    return peer && host;
  };
  const sameOrigin = req => typeof req.headers.host === 'string' && req.headers.origin === `http://${req.headers.host}` &&
    String(req.headers['sec-fetch-site'] ?? 'same-origin').toLowerCase() !== 'cross-site';
  return async function handle(req, res) {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } });
    if (!loopback(req) || !sameOrigin(req)) return send(res, 403, { ok: false, error: { code: 'SAME_ORIGIN_REQUIRED', message: '仅限本机界面' } });
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return send(res, 400, { ok: false, error: { code: 'SUPPORT_REQUEST_INVALID' } });
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 2048) return send(res, 400, { ok: false, error: { code: 'SUPPORT_REQUEST_INVALID' } }); chunks.push(chunk); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
    if (body?.action === 'followupReceipts') {
      if (typeof readReceipts !== 'function' || typeof body.sessionId !== 'string' || !body.sessionId || Object.keys(body).length !== 2)
        return send(res, 400, { ok: false, error: { code: 'SUPPORT_REQUEST_INVALID' } });
      try { return send(res, 200, { ok: true, result: await readReceipts(body.sessionId) }); }
      catch (error) { return send(res, error.status ?? 500, { ok: false, error: { code: error.code ?? 'FOLLOWUP_READ_FAILED' } }); }
    }
    const browser = ['checkBrowser', 'openBrowser', 'loginBrowser', 'openDraft', 'checkManagement'].includes(body?.action);
    const allowed = browser ? ['action','sessionId','workId','version','ownerEpoch','intentId','eventSeq'] : ['action','taskId','platform','confirm','locale','sessionId'];
    if (browser && body.workId === undefined) allowed.push('platform');
    if (!body || !(browser ? typeof browserRequest === 'function' : ['view','summary','lift'].includes(body.action)) ||
        Object.keys(body).some(k => !allowed.includes(k)) || (browser && (typeof body.sessionId !== 'string' ||
          (body.workId === undefined ? !Number.isSafeInteger(body.eventSeq) : typeof body.workId !== 'string' || !Number.isSafeInteger(body.version) || body.version < 1 || typeof body.ownerEpoch !== 'string' || body.eventSeq !== undefined))))
      return send(res, 400, { ok: false, error: { code: 'SUPPORT_REQUEST_INVALID' } });
    try {
      if (browser) return send(res, 200, { ok: true, result: await browserRequest(body) });
      const assertCurrent = typeof authorizeRequest === 'function' ? await authorizeRequest(req, body) : () => {};
      assertCurrent();
      // A lift is a user click: if the desktop shell registers a click verifier (as for the confirm card),
      // a lift it does not vouch for is refused. Without one, loopback + same origin (accepted risk, as for the card).
      if (body.action === 'lift' && typeof verifyClick === 'function') {
        const user = await verifyClick(req, body);
        if (!user || typeof user.id !== 'string' || !user.id)
          return send(res, 403, { ok: false, error: { code: 'SUPPORT_LIFT_UI_CHANNEL_REQUIRED', message: '解除未来自桌面界面的按钮，未执行' } });
      }
      const args = { assertCurrent, taskId: body.taskId, platform: body.platform, locale: body.locale === 'en' ? 'en' : 'zh', ...(body.action === 'lift' ? { confirm: body.confirm } : {}) };
      const result = await supportPath[body.action](args);
      assertCurrent();
      return send(res, 200, { ok: true, result });
    } catch (error) {
      return send(res, error?.status && error.status < 500 ? error.status : 500, { ok: false, error: { code: typeof error?.code === 'string' ? error.code : 'SUPPORT_FAILED',
        message: typeof error?.message === 'string' ? error.message : '失败' } });
    }
  };
}
