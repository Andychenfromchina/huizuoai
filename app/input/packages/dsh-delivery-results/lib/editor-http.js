import {createHash} from 'node:crypto';
import {open,realpath,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {editorAssets} from './editor-assets.js';
import {extname} from 'node:path';
import {DeliveryResultError} from './files.js';
import {guardLocal,securityHeaders,errorResponse} from './http.js';
export const EDITOR_ROUTE = '/api/baishang/delivery-results/editor';
const editorRoot = fileURLToPath(new URL('../editor/', import.meta.url));
const editorTypes = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8','.json':'application/json','.png':'image/png',
  '.jpg':'image/jpeg','.gif':'image/gif','.svg':'image/svg+xml','.otf':'font/otf','.txt':'text/plain; charset=utf-8'};
/** Local, fixed assets only. Projects and uploaded bytes never become editor URLs. */
export function createEditorHandler({captureAuthority}) {
  return async (req,res) => {
    if (!guardLocal(req,res)) return;
    if (!['GET','HEAD'].includes(req.method)) {res.writeHead(405,securityHeaders({allow:'GET, HEAD'}));res.end();return;}
    let handle;
    try {
      const authority=captureAuthority();authority.check();
      const name=(req.url??'').slice(EDITOR_ROUTE.length+1);
      const pin=Object.hasOwn(editorAssets,name)?editorAssets[name]:null;
      if (!req.url?.startsWith(EDITOR_ROUTE+'/') || !pin) throw new DeliveryResultError('NOT_FOUND','编辑器文件不存在',404);
      const path=pin.resource ? fileURLToPath(new URL(pin.resource,import.meta.url)) : editorRoot+name;
      if(await realpath(path)!==path)throw new DeliveryResultError('EDITOR_ASSET_CHANGED','编辑器文件已变化',409);
      const before=await lstat(path);
      if(!before.isFile()||before.isSymbolicLink()||before.size!==pin.bytes)throw new DeliveryResultError('EDITOR_ASSET_CHANGED','编辑器文件已变化',409);
      handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
      const opened=await handle.stat(),bytes=await handle.readFile(),after=await handle.stat(),named=await lstat(path);
      const identity=s=>[s.dev,s.ino,s.size,s.mode,s.mtimeMs,s.ctimeMs].join(':');
      if([opened,after,named].some(s=>identity(s)!==identity(before))||bytes.length!==pin.bytes
        ||createHash('sha256').update(bytes).digest('hex')!==pin.sha256)throw new DeliveryResultError('EDITOR_ASSET_CHANGED','编辑器文件已变化',409);
      authority.check();
      res.writeHead(200,securityHeaders({'content-type':editorTypes[extname(name)]??'application/octet-stream',
        'content-length':bytes.length,'x-frame-options':'SAMEORIGIN',
        'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self' blob:; connect-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"}));
      res.end(req.method==='HEAD'?undefined:bytes);
    }catch(error){if(!res.destroyed)errorResponse(res,error);}
    finally{await handle?.close().catch(()=>{});}
  };
}
