import { constants } from 'node:fs';
import { lstat, realpath, open } from 'node:fs/promises';
import { dirname, parse } from 'node:path';
import { createHash } from 'node:crypto';
import { absolute, requireValue as require } from './ingest-contract.mjs';
export async function physicalPath(path,directory=false) {
  absolute(path);let current=path;
  while(true){const info=await lstat(current);require(!info.isSymbolicLink()&&(current===path&&!directory?info.isFile():info.isDirectory()));if(current===parse(current).root)break;current=dirname(current);}
  require(await realpath(path)===path);const info=await lstat(path);if(directory)require(info.isDirectory());return info;
}
const sameFile=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
export async function verifyIngestPin(pin,check) {
  await check();const before=await physicalPath(pin.path);require(before.size>0&&Number.isSafeInteger(before.size));if(pin.bytes!==undefined)require(before.size===pin.bytes);
  const handle=await open(pin.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const digest=createHash('sha256');
  try{require(sameFile(before,await handle.stat()));const buffer=Buffer.allocUnsafe(1024*1024);let offset=0;while(true){await check();const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);if(!bytesRead)break;digest.update(buffer.subarray(0,bytesRead));offset+=bytesRead;require(offset<=before.size);}require(offset===before.size&&sameFile(before,await handle.stat()));}
  finally{await handle.close();}
  require(sameFile(before,await physicalPath(pin.path))&&digest.digest('hex')===pin.sha256);await check();return before.size;
}
