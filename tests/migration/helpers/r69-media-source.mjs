import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export const SOURCE_SKIP=false;
export const src=path=>new URL('../../../'+path,import.meta.url).href;
export const lib=path=>src('app/input/packages/dsh-ark-generation/lib/'+path);
export const FIXTURES=fileURLToPath(new URL('../fixtures/r69-media/',import.meta.url));
export const loadFitter=()=>import(lib('media-fit.mjs'));
export const ffmpegPin=()=>({path:fileURLToPath(new URL('../../../build-inputs/signed-media/ffmpeg',import.meta.url)),
 sha256:JSON.parse(readFileSync(new URL('../../../app/input/packages/dsh-media-runtime-darwin-arm64/runtime-manifest.json',import.meta.url))).binaries.ffmpeg.sha256});
