import {constants} from 'node:fs';
import {open,lstat,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {validateBinding,validateProject} from './input/packages/dsh-delivery-results/editor/miniPaint-bridge.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const identity=s=>[s.dev,s.ino,s.size,s.mode,s.mtimeMs,s.ctimeMs].join(':');
/** Upload receipts are resolved in their original live session; no caller file path is accepted. */
export async function resolveEditedCover(sessionId,receipts,expected,capture) {
  validateBinding(expected);
  if(Object.keys(receipts??{}).sort().join()!=='imageReceiptId,projectReceiptId'
    ||!Object.values(receipts).every(v=>typeof v==='string'&&v.length>0&&v.length<=256)
    ||receipts.imageReceiptId===receipts.projectReceiptId)fail('COVER_UPLOAD_REQUIRED');
  const authorities=[capture(sessionId,receipts.imageReceiptId),capture(sessionId,receipts.projectReceiptId)];
  const check=()=>authorities.forEach(a=>a.check());
  async function read(authority,limit) {
    check();const {path,bytes,attachmentId}=authority.binding;
    if(!Number.isSafeInteger(bytes)||bytes<1||bytes>limit||!/^sha256:[a-f0-9]{64}$/.test(attachmentId))fail('COVER_UPLOAD_INVALID');
    const digest=attachmentId.slice(7),before=await lstat(path);check();
    if(!before.isFile()||before.isSymbolicLink()||before.size!==bytes||await realpath(path)!==path)fail('SOURCE_CHANGED');
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const opened=await handle.stat();check();if(identity(opened)!==identity(before))fail('SOURCE_CHANGED');
      const buffer=await handle.readFile();check();const after=await handle.stat(),named=await lstat(path);check();
      if(identity(after)!==identity(before)||identity(named)!==identity(before)||buffer.length!==bytes
        ||createHash('sha256').update(buffer).digest('hex')!==digest)fail('SOURCE_CHANGED');
      return {pin:{path,bytes,sha256:digest},buffer};
    } finally {await handle.close();}
  }
  const image=await read(authorities[0],8*1024*1024),project=await read(authorities[1],16*1024*1024);
  let envelope;try{envelope=JSON.parse(project.buffer.toString('utf8'));}catch{fail('COVER_PROJECT_INVALID');}
  if(!envelope||Object.keys(envelope).sort().join()!=='binding,imageSha256,project,schemaVersion'||envelope.schemaVersion!==1)fail('COVER_PROJECT_INVALID');
  const binding=validateBinding(envelope.binding);
  if(canonical(binding)!==canonical(expected))fail('COVER_BINDING_CHANGED');
  if(envelope.imageSha256!==image.pin.sha256||image.buffer.length<33
    ||image.buffer.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||image.buffer.subarray(12,16).toString()!=='IHDR'
    ||image.buffer.readUInt32BE(16)!==binding.canvas.width||image.buffer.readUInt32BE(20)!==binding.canvas.height)fail('COVER_IMAGE_BINDING_INVALID');
  validateProject(envelope.project,binding.canvas);check();
  return {image:image.pin,project:project.pin,binding};
}
