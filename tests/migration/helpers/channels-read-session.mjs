import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as wechat from '../../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
export const ACCOUNT = 'sphFixtureAccount01', NAME = '智者大陈';
const row = (key, text, at) => ({ rowKey: key, text: `${text} ${at}`, publishedAtText: at, thumbnailPresent: true });
const ROWS = [row('export-a1', '第一条作品 已发布', '2026年11月30日 18:02'), row('export-b2', '第二条作品 审核中', '2026年11月29日 09:15')];

// The browser session the driver talks to. It offers reads only: any other request from the driver fails the test.
export function browser({ rows = ROWS, signedInAs = ACCOUNT, login = false, listFails = false, now = Date.parse('2026-11-30T10:00:02.000Z'), clock } = {}) {
  const used = { inspectionOpened: [], inspectionClosed: 0, listSnapshots: 0, other: [] };
  const snapshot = { listRootVerified: true, rowsScopedToList: rows.length > 0, emptyScopedToList: rows.length === 0,
    rowDomMounted: rows.length > 0, emptyStateVisible: rows.length === 0, loadingOrErrorVisible: false, listReady: true,
    publishEntryVisible: true, publishEntryCandidateCount: 1, publishEntryDisabled: false,
    publishEntryScope: 'SAME_ORIGIN_EXACT_CREATE_PATH', publishEntryPath: '/platform/post/create',
    raw_visible_row_count: rows.length, rows_truncated: false, rows };
  const reads = {
    async newInspectionPage(request) { used.inspectionOpened.push(new URL(request.url).pathname); return { page: { url: login ? 'https://channels.weixin.qq.com/login.html' : request.url }, createdForInspection: true }; },
    async closeInspectionPage() { used.inspectionClosed++; },
    async origin() { return wechat.WECHAT_CHANNELS_ORIGIN; },
    async currentUrl(page) { return page.url; },
    async visibleText() { return login ? '请使用微信扫码登录' : `${NAME} 视频号ID: ${signedInAs} 关注 12`; },
    async getDefaultFrameContext() { return { isDefault: true, name: 'content', url: 'https://channels.weixin.qq.com/micro/content/post/list' }; },
    async evaluateDefaultFrame({ label }) {
      assert.equal(label, 'wechat.list.snapshot');
      used.listSnapshots++;
      if (listFails) throw Object.assign(new Error('frame detached'), { code: 'WECHAT_CONTENT_FRAME_MISSING' });
      return snapshot;
    },
  };
  const session = new Proxy(reads, { get(target, key) {
    if (key in target || typeof key !== 'string' || key === 'then') return target[key];
    used.other.push(key);
    return undefined;
  } });
  const driver = wechat.createWechatChannelsDriver({ session, clock: clock ?? { now: () => now, sleep: async ms => { now += ms; }, pollMs: 1000 } });
  return { driver, used };
}

export function registerChannelsReadTool(ctx, root, adapter) {
  const require = createRequire(import.meta.url);
  const { createDirectHumanPublisher } = require('../../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js');
  const { createPublishSessionAuthority } = require('../../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js');
  const { createPublishStatusReadTool } = require('../../../app/input/packages/dsh-platform-publish/lib/tools.js');
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot: root, adapter });
  ctx.effect(() => () => publisher.close?.());
  ctx.tools.register(createPublishStatusReadTool(publisher, root, createPublishSessionAuthority(ctx)));
}
