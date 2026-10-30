import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {readBound} from './lib/resolve.mjs';
import {inspectMachO} from './lib/macho.mjs';
import {imageDecoderBinding as pin} from './image-decoder-binding.mjs';
const root=fileURLToPath(new URL('.',import.meta.url));
export function resolveImageDecoder() {
  try {
    if(process.platform!=='darwin'||process.arch!=='arm64'||pin.path!=='bin/huizuo-image-decode')throw Error();
    const path=join(root,pin.path), bytes=readBound(path,4*1024*1024,true), m=inspectMachO(bytes);
    if(bytes.length!==pin.bytes||createHash('sha256').update(bytes).digest('hex')!==pin.sha256||
      m.arch!=='arm64'||m.platform!=='darwin'||m.filetype!==2||m.rpaths.length||
      !m.minimumMacOS||Number(m.minimumMacOS.split('.')[0])>15||
      !m.loads.every(p=>p.startsWith('/usr/lib/')||p.startsWith('/System/Library/Frameworks/')))throw Error();
    return Object.freeze({path,sha256:pin.sha256});
  } catch {
    const error=new Error('MEDIA_FITTER_UNAVAILABLE: image decoder binding mismatch');
    error.code='MEDIA_FITTER_UNAVAILABLE';throw error;
  }
}
