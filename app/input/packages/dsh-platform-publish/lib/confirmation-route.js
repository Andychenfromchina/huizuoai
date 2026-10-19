// Historical button writes are retired. Keep the read-only cover helper for
// compatibility; production confirmation comes only from native dialogue.
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileDigest } from './contracts.js';

export const CONFIRMATION_ROUTE = '/api/baishang/platform-publish/confirmation';
export const CARD_COVER_ROUTE = '/api/baishang/platform-publish/card-cover';

function headers(extra = {}) {
  return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'same-origin', ...extra };
}

function sendJson(res, status, body) {
  res.writeHead(status, headers({ 'content-type': 'application/json; charset=utf-8' }));
  res.end(JSON.stringify(body));
}

function loopback(req) {
  const address = req.socket?.remoteAddress;
  const peer = typeof address === 'string' && (address === '::1' || /^127(?:\.\d{1,3}){3}$/u.test(address) || /^::ffff:127(?:\.\d{1,3}){3}$/iu.test(address));
  let host = false;
  try { host = ['127.0.0.1', 'localhost'].includes(new URL(`http://${req.headers.host}`).hostname); } catch { host = false; }
  return peer && host;
}

/** Old UI actions never mint or revoke dialogue authority. */
export function createConfirmationHandler() {
  return async function handle(req, res) {
    return sendJson(res, 410, { ok: false, error: { code: 'PUBLISH_CONFIRMATION_DIALOGUE_REQUIRED',
      message: '发布确认已移到对话中，请直接回复员工。' } });
  };
}

/** Serves a cover thumbnail recorded on a card, only after its SHA-256 still matches. */
export function createCardCoverHandler({ intentAuthority, workspaceRoot }) {
  return async function handle(req, res) {
    if (req.method !== 'GET' || !loopback(req)) return sendJson(res, 403, { ok: false });
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return sendJson(res, 400, { ok: false }); }
    const cardId = url.searchParams.get('cardId'), platform = url.searchParams.get('platform'), role = url.searchParams.get('role');
    try {
      const { card } = intentAuthority.loadCard(cardId);
      const cover = card.items?.find(item => item.platform === platform)?.covers?.find(item => item.role === role);
      if (!cover) return sendJson(res, 404, { ok: false });
      const manifestDir = dirname(resolve(workspaceRoot, card.manifest_path));
      const path = await realpath(resolve(manifestDir, cover.workspace_path));
      const root = await realpath(workspaceRoot);
      const rel = relative(root, path);
      if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) return sendJson(res, 403, { ok: false });
      const info = await lstat(path);
      if (!info.isFile() || await fileDigest(path) !== cover.sha256) return sendJson(res, 409, { ok: false, error: { code: 'COVER_CHANGED' } });
      const type = /\.jpe?g$/iu.test(path) ? 'image/jpeg' : /\.webp$/iu.test(path) ? 'image/webp' : 'image/png';
      res.writeHead(200, headers({ 'content-type': type, 'content-length': String(info.size) }));
      createReadStream(path).pipe(res);
    } catch {
      return sendJson(res, 404, { ok: false });
    }
  };
}
