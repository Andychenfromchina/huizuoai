import { constants, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve, join, parse, dirname, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { assertUserPath, fileProtection } from '../../../guard/lib/policy.js';
import { fail } from './contracts.js';
export const digest=b=>createHash('sha256').update(b).digest('hex');
export const jsonBytes=v=>Buffer.from(JSON.stringify(v));
const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.nlink].join(':');
function chain(path){const root=parse(path).root;let current=root;for(const part of dirname(path).slice(root.length).split('/').filter(Boolean)){current=join(current,part);const s=lstatSync(current);if(s.isSymbolicLink()||!s.isDirectory()||realpathSync(current)!==current)fail('MEDIA_PATH_INVALID');}}
export async function bindFile(root,path,sha,{metadata=false,wav=false,trustedAttachment=null,protection=null}={}) {
  try{if(typeof root!=='string'||resolve(root)!==root||realpathSync(root)!==root||!lstatSync(root).isDirectory())fail('MEDIA_ROOT_INVALID');}catch{fail('MEDIA_ROOT_INVALID');}
  if(typeof path!=='string'||path.length>512||(isAbsolute(path)?path.slice(1):path).split('/').some(p=>!p||p==='.'||p==='..')||/[\\:\u0000-\u001f]/.test(path)||!(metadata?/\.json$/i:wav?/\.wav$/i:/\.(mp4|mov)$/i).test(path))fail('MEDIA_PATH_INVALID');
  if(!/^[a-f0-9]{64}$/.test(sha??''))fail('MEDIA_HASH_REQUIRED');
  const full=isAbsolute(path)?path:join(root,path);let handle;
  if(!trustedAttachment)try{assertUserPath(protection??{workspace:root,...fileProtection({},root)},full);}catch{fail('MEDIA_PATH_INVALID');}
  try {
    chain(full);const before=lstatSync(full);if(!before.isFile()||before.isSymbolicLink()||(!trustedAttachment&&before.nlink!==1))fail('MEDIA_PATH_INVALID');
    if(before.size<1||before.size>(metadata?1024*1024:wav?20*1024*1024:512*1024*1024))fail('MEDIA_SIZE_LIMIT');
    handle=await open(full,constants.O_RDONLY|constants.O_NOFOLLOW);const held=await handle.stat();
    if(identity(held)!==identity(before))fail('MEDIA_INPUT_DRIFT');
    const checkAttachment=()=>{if(trustedAttachment){const {objectPath,dev,ino}=trustedAttachment;chain(objectPath);const object=lstatSync(objectPath);if(realpathSync(objectPath)!==objectPath||!object.isFile()||object.isSymbolicLink()||object.dev!==dev||object.ino!==ino||held.dev!==dev||held.ino!==ino||identity(object)!==identity(held)||(object.mode&0o222)!==0)fail('MEDIA_INPUT_DRIFT');}};
    const hash=async()=>{const h=createHash('sha256'),b=Buffer.alloc(1024*1024);let offset=0;while(offset<held.size){const r=await handle.read(b,0,Math.min(b.length,held.size-offset),offset);if(!r.bytesRead)fail('MEDIA_INPUT_DRIFT');h.update(b.subarray(0,r.bytesRead));offset+=r.bytesRead;}return h.digest('hex');};
    const check=async()=>{try{chain(full);checkAttachment();if(identity(lstatSync(full))!==identity(held)||identity(await handle.stat())!==identity(held)||await hash()!==sha)fail('MEDIA_INPUT_DRIFT');}catch(e){if(e.code?.startsWith('MEDIA_'))throw e;fail('MEDIA_INPUT_DRIFT');}};
    const bytes=async()=>{const b=Buffer.alloc(held.size);let offset=0;while(offset<b.length){const {bytesRead}=await handle.read(b,offset,b.length-offset,offset);if(!bytesRead)fail('MEDIA_INPUT_DRIFT');offset+=bytesRead;}await check();return b;};
    await check();return {bytes,fd:handle.fd,sha256:sha,check,close:()=>handle.close(),async json(){const b=Buffer.alloc(held.size);const {bytesRead}=await handle.read(b,0,b.length,0);if(bytesRead!==b.length)fail('MEDIA_INPUT_DRIFT');let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}catch{fail('MEDIA_JSON_INVALID');}await check();return v;}};
  }catch(e){await handle?.close();if(e.code?.startsWith('MEDIA_'))throw e;fail(e.code==='ENOENT'?'MEDIA_INPUT_MISSING':'MEDIA_INPUT_UNREADABLE');}
}
