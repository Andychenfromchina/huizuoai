// 14:32 incident, fix 3: the portrait cover card under a clipped left strip of a narrow, sideways-scrolled compose row.
// Offline only: one local Chromium page whose single document is fulfilled from this file; every other request is aborted.
// The locator and the opener are taken from the adapter source as written and bound with the shipped selector map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { selectorRuntimeFor } from '../../app/input/packages/dsh-platform-publish/lib/adapters/selector-map.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* reported as skipped below */ }
const source = readFileSync(new URL('../../app/input/packages/dsh-platform-publish/lib/adapters/douyin.js', import.meta.url), 'utf8');
const piece = (start) => { const a = source.indexOf(start); assert.notEqual(a, -1, start); return source.slice(a, source.indexOf('\n}\n', a) + 2); };
const notApplied = (code, message) => Object.assign(new Error(message), { outcome: 'DEFINITIVE_NOT_APPLIED', code });
const openDouyinVerticalCoverCard = new Function('SEL', 'randomUUID', 'notApplied',
  piece('function locateDouyinVerticalCoverCardInPage(') +
  "const locateDouyinVerticalCoverCard = SEL.bind('compose', locateDouyinVerticalCoverCardInPage);" +
  piece('export async function openDouyinVerticalCoverCard(page) {').replace('export ', '') +
  'return openDouyinVerticalCoverCard;')(selectorRuntimeFor('douyin'), randomUUID, notApplied);

const URL_ = 'https://creator.douyin.com/creator-micro/content/post/video';
const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const card = (role, tip, width) => `<div class="coverControl-a1" data-role="${role}" style="position:relative;flex:none;width:${width}px;height:140px;margin-right:12px"
  onclick="window.clicks.push('${role}')"><img src="${pixel}" style="display:block;width:${width}px;height:110px"><div class="cover-tip-b2">${tip}</div><span>选择封面</span></div>`;
// strip: clipped/occluding left edge ending at x=88. row: the compose content. scrollLeft puts the portrait centre at x=45.
const page_ = ({ scrollable = true, portraits = 1 } = {}) => `<!doctype html><meta charset="utf-8"><body style="margin:0">
<div id="strip" style="position:fixed;left:0;top:0;width:88px;height:100vh;background:#333;z-index:10"></div>
<h3>基础信息</h3><div style="height:300px"></div>
<div id="row" style="overflow-x:${scrollable ? 'auto' : 'hidden'};width:100vw"><div style="display:flex;width:${scrollable ? 2400 : 656}px">
<div style="flex:none;width:${scrollable ? 600 : 0}px"></div>${card('portrait', '竖封面3:4', 90).repeat(portraits)}${card('landscape', '横封面4:3', 160)}</div></div>
<input id="video" type="file" onchange="window.files.push('video')"><div style="height:1200px"></div>
<script>window.clicks=[];window.files=[];window.scrolls=0;const row=document.getElementById('row');${scrollable ? 'row.scrollLeft=600;' : ''}
const native=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=function(...a){window.scrolls++;return native.apply(this,a);};</script>`;

async function withPage(html, fn) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 656, height: 1453 } }), page = await context.newPage();
    await context.route('**/*', route => route.request().url() === URL_ ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto(URL_);
    const centre = () => page.evaluate(() => { const r = document.querySelector('[data-role=portrait] img').getBoundingClientRect(); return r.x + r.width / 2; });
    return await fn(page, centre);
  } finally { await browser.close(); }
}
const facts = page => page.evaluate(() => ({ clicks: window.clicks, files: window.files, scrolls: window.scrolls }));
const skip = chromium ? false : 'playwright is not installed here';

test('narrow sideways-scrolled row: the portrait card is brought clear of the strip and opened by one normal click', { skip }, () =>
  withPage(page_(), async (page, centre) => {
    assert.equal(await centre(), 45);
    await openDouyinVerticalCoverCard(page);
    const after = await facts(page);
    assert.deepEqual(after.clicks, ['portrait']);
    assert.deepEqual(after.files, []);
    assert.ok(await centre() > 88 + 45, 'portrait centre is right of the strip');
  }));

test('covered control: a card that cannot leave the strip is never clicked', { skip }, () =>
  withPage(page_({ scrollable: false }), async (page, centre) => {
    assert.equal(await centre(), 45);
    await assert.rejects(openDouyinVerticalCoverCard(page), { code: 'DOUYIN_COVER_ENTRY_AMBIGUOUS', outcome: 'DEFINITIVE_NOT_APPLIED' });
    const after = await facts(page);
    assert.deepEqual([after.clicks, after.files, after.scrolls], [[], [], 20]);
  }));

test('ambiguous control: two portrait cards are never clicked', { skip }, () =>
  withPage(page_({ portraits: 2 }), async page => {
    await assert.rejects(openDouyinVerticalCoverCard(page), { code: 'DOUYIN_COVER_ENTRY_AMBIGUOUS' });
    assert.deepEqual((await facts(page)).clicks, []);
  }));
