// PB-03 part 1: on every adapter failure, keep what the page looked like.
// A bundle = bounded page screenshot + DOM of the active dialog or iframe (inputs
// blanked, capped at 2 MB) + step + selector strategy + console errors + failed
// media/player requests (network_errors) + the page URL without query or fragment. The receipt stores its path and SHA-256.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const FAILURE_BUNDLE_SCHEMA = 'publish-failure-bundle.v1';
export const DOM_CAP_BYTES = 2 * 1024 * 1024;
const CONSOLE_CAP = 50;
const SCREENSHOT_TIMEOUT_MS = 5_000;
const SCREENSHOT_MAX_EDGE = 8192;
const SCREENSHOT_MAX_PIXELS = 16 * 1024 * 1024;
const DOM_TIMEOUT_MS = 3_000;
const consoleLogs = new WeakMap();
// Round 6 (B4, live canary 13 Oct): the compose preview never played because
// its media loads failed (net::ERR_TIMED_OUT, HTTP 460). Chrome's console line
// for such a failure has no URL, so failed media/player requests are recorded
// as well: origin + path only, newest NETWORK_CAP media and NETWORK_CAP other kept per page. ERR_ABORTED
// is normal (players cancel range requests) and is not recorded.
export const NETWORK_CAP = 20;
const NETWORK_RESOURCE_TYPES = new Set(['media', 'xhr', 'fetch']);
const networkLogs = new WeakMap();
const networkCounts = new WeakMap();

// Keep origin + path of any URL inside free text (console messages); drop query and fragment.
export function redactUrlsInText(text) {
  return String(text).replace(/\b((?:https?|wss?|blob):\/\/[^\s?#'"<>]+)[?#][^\s'"<>]*/giu, '$1?<redacted>');
}

/** Start remembering console errors for a page (idempotent). */
export function recordPageConsole(page) {
  if (!page || typeof page.on !== 'function' || consoleLogs.has(page)) return;
  const entries = [];
  consoleLogs.set(page, entries);
  const push = entry => { entries.push({ ...entry, text: redactUrlsInText(entry.text), at: new Date().toISOString() }); if (entries.length > CONSOLE_CAP) entries.shift(); };
  const network = [];
  networkLogs.set(page, network);
  const pushNetwork = (request, detail) => {
    try {
      const resourceType = String(request.resourceType());
      if (!NETWORK_RESOURCE_TYPES.has(resourceType)) return;
      network.push({ ...detail, resource_type: resourceType, method: String(request.method()).slice(0, 10),
        url: safeRequestUrl(request.url()), at: new Date().toISOString() });
      networkCounts.set(network, (networkCounts.get(network) ?? 0) + 1);
      // Review fix: media and other (xhr/fetch) entries have separate caps, so failing
      // telemetry/polling requests cannot push the media failures out.
      const isMedia = entry => entry.resource_type === 'media';
      const group = network.filter(entry => isMedia(entry) === (resourceType === 'media'));
      if (group.length > NETWORK_CAP) network.splice(network.indexOf(group[0]), 1);
    } catch { /* ignore */ }
  };
  try {
    page.on('console', message => { try { if (message.type() === 'error') push({ kind: 'console.error', text: String(message.text()).slice(0, 2000) }); } catch { /* ignore */ } });
    page.on('pageerror', error => push({ kind: 'pageerror', text: String(error?.message ?? error).slice(0, 2000) }));
    page.on('requestfailed', request => {
      try {
        const errorText = String(request.failure()?.errorText ?? 'unknown').slice(0, 120);
        if (errorText !== 'net::ERR_ABORTED') pushNetwork(request, { kind: 'requestfailed', error_text: errorText });
      } catch { /* ignore */ }
    });
    page.on('response', response => {
      try {
        const status = Number(response.status());
        if (status >= 400) pushNetwork(response.request(), { kind: 'response', status });
      } catch { /* ignore */ }
    });
  } catch { /* a page without events still gets a bundle */ }
}

/** Console errors seen on the page since `sinceIso` (the start of the failing step). */
export function consoleErrorsSince(page, sinceIso = null) {
  const entries = consoleLogs.get(page) ?? [];
  return sinceIso ? entries.filter(entry => entry.at >= sinceIso) : [...entries];
}

/** How many failed media/xhr/fetch requests were seen on the page in all (not capped). */
export function networkErrorTotal(page) {
  const entries = networkLogs.get(page);
  return entries ? networkCounts.get(entries) ?? 0 : 0;
}

/** Failed media/player requests (net::ERR_* or HTTP >= 400) seen on the page since `sinceIso`. */
export function networkErrorsSince(page, sinceIso = null) {
  const entries = networkLogs.get(page) ?? [];
  return (sinceIso ? entries.filter(entry => entry.at >= sinceIso) : entries).map(entry => ({ ...entry }));
}

export function stripQueryAndFragment(url) {
  try { const parsed = new URL(url); return `${parsed.origin}${parsed.pathname}`; }
  catch { return null; }
}

function safeRequestUrl(url) {
  const text = String(url);
  if (/^data:/iu.test(text)) return 'data:<omitted>';
  if (/^blob:/iu.test(text)) return 'blob:<omitted>';
  const stripped = stripQueryAndFragment(text);
  if (stripped === null) return '<unparsable>';
  // Review fix: signed media URLs (e.g. VOD hosts) carry the signature, expiry and
  // object id in the PATH. Path segments that look like tokens or ids (16+ chars of
  // [A-Za-z0-9_=.-], or 8+ hex) are replaced, keeping the URL's shape and extension.
  const parsed = new URL(stripped);
  const path = parsed.pathname.split('/').map(segment => {
    const ext = /\.[A-Za-z0-9]{1,5}$/u.exec(segment)?.[0] ?? '';
    const stem = ext ? segment.slice(0, -ext.length) : segment;
    return /^[A-Za-z0-9_=.~%-]{16,}$/u.test(stem) || /^[0-9a-f]{8,}$/iu.test(stem) ? `<id>${ext}` : segment;
  }).join('/');
  return `${parsed.origin}${path}`.slice(0, 300);
}

// Runs in the page: outerHTML of the active dialog (topmost visible
// [role=dialog]/[aria-modal]/<dialog>), else the focused iframe's document, else
// <body>. Every input/textarea value and contenteditable text is blanked.
function domSnapshotInPage(cap) {
  const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open],.semi-modal,.weui-desktop-dialog')].filter(visible);
  let root = dialogs.at(-1) ?? null, scope = 'dialog';
  if (!root) {
    const frame = document.activeElement?.tagName === 'IFRAME' ? document.activeElement : null;
    try { if (frame?.contentDocument?.body) { root = frame.contentDocument.body; scope = 'iframe'; } } catch { /* cross-origin */ }
  }
  if (!root) { root = document.body; scope = 'body'; }
  const clone = root.cloneNode(true);
  const stripUrl = value => { try { const u = new URL(value, location.href); return u.protocol === 'data:' ? 'data:<omitted>' : `${u.origin}${u.pathname}`; } catch { return ''; } };
  for (const el of clone.querySelectorAll('input,textarea,select')) {
    if (el.tagName === 'SELECT') { for (const option of el.querySelectorAll('option')) option.removeAttribute('selected'); continue; }
    el.setAttribute('value', ''); if (el.tagName === 'TEXTAREA') el.textContent = '';
  }
  // Any editable region (true, plaintext-only, empty attribute...) is user content.
  for (const el of clone.querySelectorAll('[contenteditable]:not([contenteditable="false"])')) el.textContent = '';
  for (const el of clone.querySelectorAll('script,noscript,template')) el.remove();
  for (const el of [clone, ...clone.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('data-') || name.startsWith('on') || name === 'nonce' || name === 'integrity') { el.removeAttribute(attr.name); continue; }
      if (['href', 'src', 'action', 'formaction', 'poster', 'xlink:href', 'background', 'cite', 'ping'].includes(name)) el.setAttribute(attr.name, stripUrl(attr.value));
      else if (name === 'srcset') el.setAttribute(attr.name, attr.value.split(',').map(part => stripUrl(part.trim().split(/\s+/)[0])).join(', '));
      else if (name === 'style') el.setAttribute(attr.name, attr.value.replace(/url\(([^)]*)\)/giu, (_, u) => `url(${stripUrl(u.replace(/["']/g, '').trim())})`));
    }
  }
  let html = clone.outerHTML ?? '';
  const truncated = new Blob([html]).size > cap;
  if (truncated) { const bytes = new TextEncoder().encode(html).slice(0, cap); html = new TextDecoder().decode(bytes).replace(/�$/u, ''); }
  return { html, scope, truncated, dialog_count: dialogs.length };
}

function screenshotSizeInPage() {
  const elements = [document.documentElement, document.body].filter(Boolean);
  return {
    width: Math.max(window.innerWidth, ...elements.flatMap(el => [el.scrollWidth, el.offsetWidth, el.clientWidth])),
    height: Math.max(window.innerHeight, ...elements.flatMap(el => [el.scrollHeight, el.offsetHeight, el.clientHeight])),
  };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('capture timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}

async function writePrivate(path, bytes) {
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * Capture a bundle for `page`. Never throws: a capture problem is recorded in
 * the bundle itself and the original adapter error stays the reported error.
 * Returns {path (relative to hostStateRoot), sha256, step} or null.
 */
export async function captureFailureBundle({ page, hostStateRoot, platform, step, selectorStrategy = null, error = null, stepStartedAt = null, closedPage = null, signal = null }) {
  if (typeof hostStateRoot !== 'string' || !hostStateRoot) return null;
  const id = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${randomBytes(4).toString('hex')}`;
  const dir = join(hostStateRoot, 'failure-bundles', /^[a-z_]+$/u.test(platform ?? '') ? platform : 'unknown', id);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  } catch { return null; }
  const files = {};
  const problems = [];
  const alive = page && typeof page.isClosed === 'function' ? !page.isClosed() : Boolean(page);
  if (alive && signal?.aborted) problems.push('capture:skipped-after-abort');
  else if (alive) {
    try {
      const dom = await withTimeout(page.evaluate(domSnapshotInPage, DOM_CAP_BYTES), DOM_TIMEOUT_MS);
      const bytes = Buffer.from(dom.html, 'utf8');
      await writePrivate(join(dir, 'dom.html'), bytes);
      files.dom = { name: 'dom.html', sha256: sha(bytes), byte_size: bytes.length, scope: dom.scope, truncated: dom.truncated,
        dialog_count: dom.dialog_count, input_values_blanked: true };
    } catch (failure) { problems.push(`dom:${String(failure?.message ?? failure).slice(0, 120)}`); }
    if (signal?.aborted) problems.push('capture:skipped-after-abort');
    else try {
      const size = await withTimeout(page.evaluate(screenshotSizeInPage), DOM_TIMEOUT_MS);
      if (signal?.aborted) problems.push('capture:skipped-after-abort');
      else {
        if (![size?.width, size?.height].every(value => Number.isFinite(value) && value > 0)) throw new Error('invalid page dimensions');
        const width = Math.min(Math.ceil(size.width), SCREENSHOT_MAX_EDGE);
        const height = Math.min(Math.ceil(size.height), SCREENSHOT_MAX_EDGE, Math.floor(SCREENSHOT_MAX_PIXELS / width));
        const clip = { x: 0, y: 0, width, height };
        // Always bound the requested clip: layout may grow after measurement.
        // fullPage keeps normal pages complete; CSS scale avoids DPR inflation.
        const png = await withTimeout(page.screenshot({ fullPage: true, clip, scale: 'css', type: 'png', animations: 'disabled', timeout: SCREENSHOT_TIMEOUT_MS }), SCREENSHOT_TIMEOUT_MS);
        await writePrivate(join(dir, 'screenshot.png'), png);
        files.screenshot = { name: 'screenshot.png', sha256: sha(png), byte_size: png.length,
          scope: width < size.width || height < size.height ? 'limited-top-left' : 'full-page-at-measurement',
          requested_clip: clip, measured_page_size: size };
      }
    } catch (failure) { problems.push(`screenshot:${String(failure?.message ?? failure).slice(0, 120)}`); }
  } else problems.push(closedPage ? 'page:closed-before-capture' : 'page:unavailable');
  let url = null;
  try { url = alive ? stripQueryAndFragment(page.url()) : closedPage?.url ?? null; } catch { problems.push('url:unreadable'); }
  const manifest = {
    schema_version: FAILURE_BUNDLE_SCHEMA,
    platform: platform ?? null,
    step: typeof step === 'string' ? step : 'unknown',
    selector_strategy: selectorStrategy ?? null,
    error_code: typeof error?.code === 'string' ? error.code : null,
    error_outcome: typeof error?.outcome === 'string' ? error.outcome : null,
    url,
    console_errors: alive ? consoleErrorsSince(page, stepStartedAt)
      : (closedPage?.console ?? []).filter(entry => !stepStartedAt || entry.at >= stepStartedAt),
    network_errors: alive ? networkErrorsSince(page, stepStartedAt)
      : (closedPage?.network ?? []).filter(entry => !stepStartedAt || entry.at >= stepStartedAt).slice(-2 * NETWORK_CAP),
    files,
    capture_problems: problems,
    captured_at: new Date().toISOString(),
  };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  try { await writePrivate(join(dir, 'bundle.json'), bytes); } catch { return null; }
  return { path: relative(hostStateRoot, join(dir, 'bundle.json')), sha256: sha(bytes), step: manifest.step };
}

export async function writeBundleIndex(hostStateRoot, entry) {
  // Optional append-only index for engineering triage; failures here are ignored.
  try { await writeFile(join(hostStateRoot, 'failure-bundles', 'index.jsonl'), `${JSON.stringify(entry)}\n`, { flag: 'a', mode: 0o600 }); }
  catch { /* ignore */ }
}
