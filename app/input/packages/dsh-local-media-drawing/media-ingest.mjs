import { physicalPath, verifyIngestPin } from './media-files.mjs';
export { physicalPath, verifyIngestPin } from './media-files.mjs';
import { estimateIngestDisk, checkMediaDisk } from './media-disk.mjs';
import { mkdir, writeFile, open, lstat } from 'node:fs/promises';
import { constants, openSync, fstatSync, readFileSync, closeSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { runMediaProcess } from './media-process.mjs';
import { POLICY, ORIGINAL_DESKTOP_INGEST, isOriginalR18Ingest, validateOriginalDesktopReport, requireValue as require, exact, absolute, sourcePin, sha256, canonical, stableJson, equal, validateRequest, validateResponse, validateIngest, sanitizeIngestDiagnostics, resourceLimit, implementationIdentity } from './ingest-contract.mjs';
import { inspectIngestMedia, verifyMeasuredIngest } from './ingest-media.mjs';
import { videoCorrelationId } from '../dsh-delivery-results/lib/performance.js';

// Host-only proof on the original error object. Codes or serialized copies cannot release a writer budget.
const initialPreflightRejections=new WeakMap();
export function isIngestInitialPreflightRejection(error,options){return initialPreflightRejections.has(error)&&initialPreflightRejections.get(error)===options;}
const diskSettlementChecks = new WeakMap();
export async function proveIngestDiskSettlement(options, authority) {
  return await diskSettlementChecks.get(options)?.(authority) === true;
}

async function ownedDirectory(path,create=false,shared=false){if(create){try{await mkdir(path,{mode:0o700});}catch(error){if(!shared||error.code!=='EEXIST')throw error;}}const info=await physicalPath(path,true);require((info.mode&0o777)===0o700&&(process.getuid===undefined||info.uid===process.getuid()));}

// Read a recorded producer as data. Its executable paths never select the current worker.
const drawSuffix='/app/input/packages/dsh-local-media-drawing/draw.py';
function producerRoot(implementation) {
 if(!Array.isArray(implementation?.files))return undefined;
 const path=implementation.files.find(file=>file?.role==='draw-python')?.path;
 if(typeof path!=='string'||!path.endsWith(drawSuffix))return undefined;
 return path.slice(0,-drawSuffix.length);
}
function producerTemplateDigest(implementation,root) {
 if(!root||!Array.isArray(implementation?.files)||!implementation.files.every(file=>typeof file?.path==='string'&&file.path.startsWith(root+'/')))return undefined;
 const files=implementation.files.map(file=>({...file,path:'{{appResources}}/baishang-entry'+file.path.slice(root.length)}));
 return sha256(stableJson({...implementation,files}));
}
export function archivedWriterRenderer(implementation,current,readCompleted=false) {
 const root=producerRoot(current);
 if(readCompleted){
  // R8 Build 112. Both complete role tables must identify the same signed bytes.
  // Resolve only the bundle prefix; the digest also fixes every relative path and size.
  const originalRoot=producerRoot(implementation);
  const r8='e2631e4b027eb91bc398b35f2636c884922c31df93257102c64431a66a7e980a';
  const bundleRoot=value=>typeof value==='string'&&isAbsolute(value)&&normalize(value)===value&&value.endsWith('.app/Contents/Resources/baishang-entry');
  if(bundleRoot(originalRoot)&&bundleRoot(root)
    &&producerTemplateDigest(implementation,originalRoot)===r8&&producerTemplateDigest(current,root)===r8){
   return 'ceff8d2aff2a359e9b9b7da28377eca0ddce12665d368a7a9567731dab562414';
  }
 }
 return ({
  // Signed Build 110 R18 (89e4be31943d) and previously reviewed producers.
  '4131171412e17004db9164480ca61a01c9ed1479c031994635bf7793ea3a2c11':'f243416471afc8e91481884fff04b4027221168e758838736a985c2914e54c98',
  // R18 (1ea9fa294093) and the preceding installed 4154babdaa6c.
  '9cc67157b8acc53cf2c0778eb22fb0fdce9f18c303c3833d40c399b6088398e7':'e0403903507f218ca6a96ee757aa3b5a5747f0c27d73e23d1ca4fa6c4533f4b9',
  '8fc2176e20002b96fcb74325a47c3e661bf38f0338df55caab55f7102dd46a68':'9f12d6f2aa3aa639c06802b6393632501dc52e6c273b799fdfbfc8d32210211e',
 })[producerTemplateDigest(implementation,root)];
}

// External roles in the signed Build 109 e420 passthrough producer. The capture itself records the other 131 roles.
// Historical pins are only used to validate an existing receipt, never to choose an executable.
const originalDesktopRoles = {
  "bundled-python": ["packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9", 68816, "9dc2566e636d2045153fcd456a745c2d1318ce94a0b3c6a0bb26884abb25cf9c"],
  "cover-profile-json": ["preset/skills/video-ip-cover-packaging/references/default-cover-style.json", 2536, "1b5d73b3dcaa27344e40edb2b56c1b666ac5a33d46afae36fd4da2a1a4942c38"],
  "cover-renderer-python": ["preset/skills/video-ip-cover-packaging/assets/render_covers.py", 28317, "94dc8e2f40c911e1fc9a593523c20e787003c80be6852f2659c8ca2266742196"],
  "cover-wrapper-python": ["preset/skills/video-ip-cover-packaging/scripts/render_default_covers.py", 19243, "528130e029f82fd69a12df643f4028c6c4579b378a1ccb6ee1bcf5df3d955d64"],
  "dependencies-json": ["preset/skills/video-ip-cover-packaging/references/portable-dependencies.json", 6611, "22ae1e6593db3fcbd8c92213d969a65b7d29e5b44412b2dbe93394690b6487f5"],
  "ffmpeg": ["packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg", 11727536, "00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04"],
  "ffprobe": ["packages/dsh-media-runtime-darwin-arm64/bin/ffprobe", 11519328, "61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8"]
};

// Signed Build 111 (65f4) passthrough producer: normalization.mode='none' receipts whose complete
// 138-role identity replays exactly. Only these seven external roles differ from the current closure;
// every internal role still comes from the receipt's own rendererIdentity.files.
const SIGNED_PASSTHROUGH_INGEST_SHA = '97d0d14064aac750940b80214268ab2764920ef0e800dc590a0513145472d91a';
const signedPassthroughRoles = {
  "bundled-python": ["packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9", 68912, "c6ee00b308c56ba43f196568ecf665e07687beeb6c24cd26e6f68b65f9f57577"],
  "cover-profile-json": ["preset/skills/video-ip-cover-packaging/references/default-cover-style.json", 2536, "da352060e42d734699b7b4b3cfed46044f976f4806363247b3aef2dfc5d18fb0"],
  "cover-renderer-python": ["preset/skills/video-ip-cover-packaging/assets/render_covers.py", 35800, "de17adb62c039b0947d5bc51ee1e8eebbb5d6c3d6a8679f5afc4696cdfcaf8eb"],
  "cover-wrapper-python": ["preset/skills/video-ip-cover-packaging/scripts/render_default_covers.py", 19243, "528130e029f82fd69a12df643f4028c6c4579b378a1ccb6ee1bcf5df3d955d64"],
  "dependencies-json": ["preset/skills/video-ip-cover-packaging/references/portable-dependencies.json", 6611, "6f2013e8b3906d4be32a69be12b2f63bcd6f7e02b66ebf5f581047a710e8040d"],
  "ffmpeg": ["packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg", 11728096, "365a70c35bc58407715211bc453b47a5a2c4985200ce9e5e5daa3c50de4c10f5"],
  "ffprobe": ["packages/dsh-media-runtime-darwin-arm64/bin/ffprobe", 11519888, "94a44b3c13555a6d16dbbedafa033b011965e7d9d33908cb92dacb1bff86673f"]
};

// Signed Build 112 R11 passthrough receipts. These four external roles complete the exact
// 138-role identity; every internal role still comes from the receipt's own rendererIdentity.files.
const SIGNED_R11_PASSTHROUGH_INGEST_SHA = 'edcdb841674d438bd4a3221d675627acae1131351323d49d252fa8021546d044';
const signedR11PassthroughRoles = {
  "bundled-python": ["packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9", 68912, "82e4f827d24dee34848a928b5c7cb15f7400b2ca3f85538ddd13067e24955b21"],
  "dependencies-json": ["preset/skills/video-ip-cover-packaging/references/portable-dependencies.json", 6611, "07311499cb2845adc10b873e4aef7e2aa613f2f1675eadb25b6881eebefa83fb"],
  "ffmpeg": ["packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg", 11728096, "7b7980e021244118cd76d21c7f6f58749ff6071888d742673561d09df375d9f4"],
  "ffprobe": ["packages/dsh-media-runtime-darwin-arm64/bin/ffprobe", 11519888, "4ae043c1f2ba8dc8396d575fd017c863c7e9da2c4088e13600e5cbd474609a38"]
};

function desktopIngestRoot(ownerKey) {
  return join(userInfo().homedir,'Library/Application Support/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/baishang-ai/video-settings/members',ownerKey,'media-ingest');
}

// A completed report keeps its original cache location. Verify the private
// member copy and original against its writer receipt before granting file reads.
export async function verifyArchivedReportCache(ingest,memberRoot,ownerKey,verifyPin,check,tick) {
  const n=ingest.normalization,r=n.receipt,key=n.cacheKey;
  require(process.platform==='darwin' && /^[a-f0-9]{64}$/u.test(ownerKey) && basename(memberRoot)===ownerKey &&
    n.mode==='timeline-cfr' && /^[a-f0-9]{64}$/u.test(key),'SOURCE_NOT_AUTHORIZED');
  const cacheRoot=desktopIngestRoot(ownerKey);
  const origin=join(cacheRoot,'entries',key),replica=join(memberRoot,'media-ingest','entries',key);
  require(origin!==replica && ingest.workingSource.path===join(origin,'working.mov'),'SOURCE_NOT_AUTHORIZED');
  validateOriginalDesktopReport(ingest,cacheRoot);
  const receipt=Buffer.from(canonical(r));
  for(const entry of [origin,replica]){
    await ownedDirectory(entry);
    await verifyPin({path:join(entry,'working.mov'),bytes:r.workingBytes,sha256:r.workingSha256},check,tick);
    await verifyPin({path:join(entry,'receipt.json'),bytes:receipt.length,sha256:sha256(receipt)},check,tick);
  }
}

function isOriginalDesktopProducer(ingest,producer) {
  return ingest?.normalization?.implementationSha256===ORIGINAL_DESKTOP_INGEST
    && !!producer?.rendererIdentity && sha256(stableJson(producer.rendererIdentity))==='97ca329d7d7f241f811b4e9e647bc63a5721dfcb2abd9ec090c13df03326b29a';
}

// Identifies the archived producer only. The full role table, receipt, source,
// decoded working media and timing still go through the standard verifier.
export function originalDesktopTranscode(ingest,producer) {
  const n=ingest?.normalization;
  return n?.mode==='timeline-cfr' && n.receipt?.mode===n.mode && n.receipt.implementationSha256===n.implementationSha256
    && n.receipt.sourceSha256===ingest.originalSource?.sha256 && n.receipt.workingSha256===ingest.workingSource?.sha256
    && ingest.originalSource?.path!==ingest.workingSource?.path && isOriginalDesktopProducer(ingest,producer);
}

// Signed Build 110 R19 (9333fc231562). Every role pin that differs from the current closure is
// restored for its receipts; the recorded identity must still match exactly.
const R19_INGEST_SHA = '88fc809884c6aee62a881aa38e45448636329959d321b55b3b67d01ebbd47940';
const originalR19RolePins = {
  'bundled-python': [68912, 'ba3628528895de3da48e64b649fa51aebf8aaae92586ad77ad0749fcc45d0a26'],
  'dependencies-json': [6611, '12e66e22c491c197de1d01dd99dfde61a3306313b7b0e99b1c733775d4bbbb05'],
  'editing-python': [109810, '98f5cca4405241850903dd954605470ae9db6a106ac27f1ea23759416bbe3fdb'],
  'ffmpeg': [11727712, 'de8993b506855848eb2fe6fec8cd44171aa7adf89fd0276eec2bbc80b326f244'],
  'ffprobe': [11519504, '16b887dfa47e1a6e68fdfc82a338620ee4b96c500ffe24cc5571bb01bc9b241a'],
  'ingest-python': [71731, '6b69ce65b9db9a0403e19b7239a3b80858ebf15aa4a9d3774ddcb117d3efa366'],
  'pillow-1046d42a9b1a59ef1a43c32a06f4fc79fe6d92fdb34a0bc788c432f697d40ff6': [69952, 'b0739573231057b069f92255c546348eefbf076dddb102efd40b5daadfaee9d5'],
  'pillow-22de656bb98e8d9fc1ee904a47aede6917b10dec7ac119cf885bc8b779d47cdf': [70096, '2ab688d06bb9ad0c108c91f8f2d91c343d5d204036ac65c4142cd60d180466b8'],
  'pillow-2473347d8510787bbf3382fd1c02156b9a3f1740c69c536c1afa7bcfefcf6ec6': [86208, '932e83d1d8756d2b10b4e8176de799d39e7f71e1802c8354974508b176d85b49'],
  'pillow-2b65682383d612273a551d8b477c93fbb83a361ddee3efc47a19dba27780b905': [633840, '30aa5878ced4dc9729cd3e85aabb40449629ac3ee5a675183e1a4bf882c27307'],
  'pillow-32535045f125f2a7ff77543f0a446c1f3a7dccacccec54e1741074c1e5b03cab': [815216, '2275c4a0486de8954a2fbd70d85ddee8f05bc6d7bfa9d3ee80861c1ebf518423'],
  'pillow-357b543698fbc071315dfdf6a0b9ad76409067f9af03175b62b9e81b9be6d393': [340128, 'c980a79150dbf3f27a10c881f504ebd5d56a65a41fa0b142ef5d5fadc915db69'],
  'pillow-388e438a0bc0aeff515e230d032201f19401bb4edd93770c5ed9988565200ba0': [2982720, 'bd9b256a1f8ce9275f812aca92a329fdc3e3ae8ccfcda255e671dee0e601a44c'],
  'pillow-3e7f504011bfb19fd136d85db0aa9516bdf4ce082d5e52a28edb2eb7167c20c1': [1763088, '328364466d42e02bb0704a3a3ea49d5dfb27dc638c3160b0326df33125cce98f'],
  'pillow-3fecca69dd43c2b898807ae38d81678693196847994fb6f4b0283c188b090b75': [570528, 'bbf4e70d298d7cc63f89c8140178de72f2ae798d03289f2813c877be842df79e'],
  'pillow-6515046539274f6a8e1e1ec173fc26df1a6fd7ab5931578f794b87c8dffdcaf8': [1201760, 'ffddea8353001493583ae8ed692580fc9618f67a066ab72d240cdcb7abb548a5'],
  'pillow-6b13350ba8c12e374d9f869576456489b09ff32b3c6079b77e59ca4613858bc5': [554928, '42c8f44354868e097baf19872cfd8858d6102ad60eacc6d68b38e1e614046a92'],
  'pillow-6d7c55c0f34852b6510e2b86f78af11abd848acbab306773fb4d6854b007c0a6': [90240, '1e42e81fe8bbed749fe8d76e3b389d68c9c48e685213e2f7b586713c2a9309af'],
  'pillow-860064e7f6a6d0ebb6bf41e154571f335e7bbe7b4c2b19fff07f826110a69f2b': [80944, '987489a72e88e6ea9925d4fc3eea975952374e1610980e7fe5400578c0dfb85f'],
  'pillow-a1a8fb620e31d49bb4992dcb78086010f06bc1f0080b8f31cd09aca4afc223ca': [106224, 'e8457a238e78c3d3ee447612419252eb9fa3429a99ca341b41ddbd9c9af8da9e'],
  'pillow-be642c1ea9450ce282148be926b64d711f1d35544e9a792b3af74f64e85fa78c': [496400, 'bdaac2a6a68b82a17da28b0ab47cb4ee8d1df0c6321758698f0bc1dd634e5f5d'],
  'pillow-bf1b53b6f0b85989e83fcd070e85aebc2c4f3813fde61a08e28ff4231a1d6e4c': [73984, '1dfb9906b36772e14f392a0419533abe7657ddb7929d9ebf851bde69d342dc28'],
  'pillow-c8adbb86efae341ff98f33378bae8e3be591fdf206df807f1c0835a5414b1fd3': [276528, '6bc19678ee4211b815cbd1741a82bd6c00fb54287cad7b0752b25b6695baf1aa'],
  'pillow-d30591a3866a85a3f471794dc3442263de9141b524c3b809bd93e3f40f0b2ae6': [359248, '1f2b082e155fbfb68c1f1e692f3de4c655bae4867b97f971d5c61af73b4c85c8'],
  'pillow-d3f84090b5839e7678d6b62713b03ac16eb0bce5aacd80e174d0bc40c5032a08': [200464, '7aac647cb0c78cf3e254f0b2d58eb8c1ad49cfd07c1b494fda90c5ab95419b81'],
  'pillow-e40083efe96b3f85e897560412ee7046e70448b932e78d3fce2fe738447f84fa': [70896, 'bf4355a4540dddff499353f820e1b1a10fb3189dea388908d9e28e268876fec4'],
  'pillow-ea668216e05744b7033558ca6e32504cde8ac149dae0c26a2254189a9789f8fb': [69584, '5f50269b279b112ca08bd9d9bb2a6f8cec15fd64322b8e056807b1221e5e764c'],
  'pillow-eb73aa6a2ec0e4f5601a55609c3630ad023798faf22a74a63f311bc3012c7152': [104432, '389716fafcecec0feb8885885f42471e48a0142eb614c8b731cc4936fa629089'],
  'pillow-ee4e1d1c7e39677adf67ef0232cb3c3dd3bd50091745d6cdc7e0af8ed157ffd4': [159616, '9899b73404053b10a3509e43f04e49fab533cac8e76a394d29c8e9c473e59f49'],
  'pillow-eff1aa7b26852d3b4389766444976bc87fc0f39c7254fc8f813f1a0ab20043ea': [75264, 'bf5e96cb287c3e2934bde4b751446fc2f07c2ebab8f93f01928dbce07d91260f'],
  'pillow-f26257348b380000aac8b94c12e9bdc89debc21b9657db293479301bc4d38742': [116400, 'a55ec4936abbfc07300d17772f41dae3d4b6c133acf7c4a004394379ae78f308'],
  'pillow-f461ee487f93cdbd52522bd1ea466d8c1907f7a62713c1985ea67074cafb9035': [712320, '0d7cf0df2aa1057807a4ebe72b6537432b271d3cb8a83e99397e55f35bebf0f7'],
  'settings-python': [42831, 'f70032d88d4f5737c8bcccf7de4983cce1987d5d24de32513f4ed6212d462031'],
  'subtitle-python': [109815, 'ea987711e2cbe058127f7508aaac6b5d60a09728d124de0e5f403fc24963d53a'],
  'writer-control-python': [55046, '7ae047fa7c696614dc7e3bce8c0ed16b7780cd6c34539619c276f5af5b15acf7'],
};

/** Read the implementation hash recorded by the original ingest. Current runtime pins and full media measurements remain mandatory. */
export function ingestVerificationRequest(ingest,request,producer) {
  const recordedSha = ingest.normalization.implementationSha256;
  if(recordedSha === request.implementation.sha256) return request;
  // Read old R18 receipts against the same role table with only the old ingest worker restored.
  // Signed R19 receipts restore every role pin that differs from the current closure.
  // The caller still pins today's runtime and measures both original and working media.
  if(isOriginalR18Ingest(recordedSha)) {
    const pins = recordedSha === R19_INGEST_SHA ? originalR19RolePins
      : { 'ingest-python': [71731, '6b69ce65b9db9a0403e19b7239a3b80858ebf15aa4a9d3774ddcb117d3efa366'] };
    const files = request.implementation.files.map(file => pins[file.role]
      ? { ...file, bytes: pins[file.role][0], sha256: pins[file.role][1] } : file);
    if(implementationIdentity(files).sha256 === recordedSha) {
      return {...request, implementation: {sha256: recordedSha, files}};
    }
  }
  if(!producer) return request;
  if(ingest.normalization.mode!=='none'&&!originalDesktopTranscode(ingest,producer)) {
    const field='ingest.normalization.implementationSha256';
    throw Object.assign(new Error('EDIT_INGEST_CONTRACT_INVALID'),{code:'EDIT_INGEST_CONTRACT_INVALID',field,
      retryable:false,diagnostics:sanitizeIngestDiagnostics({failureField:field})});
  }
  if(ingest.normalization.mode==='none')require(equal(ingest.originalSource,ingest.workingSource));
  exact(producer,['rendererIdentity','runtime']);
  exact(producer.rendererIdentity,['schemaVersion','receiptPolicy','files']);
  require(producer.rendererIdentity.schemaVersion===1&&producer.rendererIdentity.receiptPolicy==='codec-peak-v1');
  exact(producer.runtime,['ffmpeg','ffprobe']);
  const rows=producer.rendererIdentity.files;
  require(Array.isArray(rows)&&rows.length>0&&rows.length<=1024);
  const recorded=new Map();
  for(const row of rows){
    exact(row,['path','bytes','sha256']);
    require(typeof row.path==='string'&&!row.path.includes('\\')&&row.path.split('/').every(p=>p&&p!=='.'&&p!=='..')
      &&!recorded.has(row.path)&&Number.isSafeInteger(row.bytes)&&row.bytes>=0&&typeof row.sha256==='string'&&/^[a-f0-9]{64}$/.test(row.sha256)
      &&(row.bytes!==0||row.sha256==='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'));
    recorded.set(row.path,row);
  }
  const draw=request.implementation.files.find(file=>file.role==='draw-python');require(draw);
  const prefix=dirname(draw.path)+'/';
  const originalDesktop=isOriginalDesktopProducer(ingest,producer);
  const desktopInput='/汇作AI.app/Contents/Resources/baishang-entry/app/input/';
  const drawSuffix='packages/dsh-local-media-drawing/draw.py';
  if(originalDesktop)require(draw.path.endsWith(desktopInput+drawSuffix));
  // Signed replays keep the application layout and their complete recorded identity.
  const signedR11Passthrough=recordedSha===SIGNED_R11_PASSTHROUGH_INGEST_SHA;
  const signedPassthrough=recordedSha===SIGNED_PASSTHROUGH_INGEST_SHA||signedR11Passthrough;
  const passthroughRoles=signedR11Passthrough?{...signedPassthroughRoles,...signedR11PassthroughRoles}:signedPassthroughRoles;
  if(signedPassthrough)require(draw.path.endsWith(desktopInput+drawSuffix));
  const files=[];
  for(const file of request.implementation.files){
    if(file.path.startsWith(prefix)){
      const old=recorded.get(file.path.slice(prefix.length));
      if(old)files.push({...file,bytes:old.bytes,sha256:old.sha256});
    }else{
      require(['bundled-python','ffmpeg','ffprobe','cover-profile-json','cover-renderer-python','cover-wrapper-python','dependencies-json'].includes(file.role));
      if(originalDesktop){
        const [relative,bytes,sha256]=originalDesktopRoles[file.role];
        require(file.path===draw.path.slice(0,-drawSuffix.length)+relative);
        if(['ffmpeg','ffprobe'].includes(file.role))
          require(equal(producer.runtime[file.role],{path:'/Applications'+desktopInput+relative,sha256}));
        files.push({...file,bytes,sha256});
        continue;
      }
      if(signedPassthrough){
        const [relative,bytes,digest]=passthroughRoles[file.role];
        require(file.path===draw.path.slice(0,-drawSuffix.length)+relative);
        if(['ffmpeg','ffprobe'].includes(file.role)){
          const old=producer.runtime[file.role];
          if(signedR11Passthrough) require(typeof old.path==='string'&&old.path.endsWith(desktopInput+relative)&&old.sha256===digest);
          else require(equal(old,{path:'/Applications'+desktopInput+relative,sha256:digest}));
        }
        files.push({...file,bytes,sha256:digest});
        continue;
      }
      if(['ffmpeg','ffprobe'].includes(file.role)){
        const old=producer.runtime[file.role];
        if(!equal(old,{path:file.path,sha256:file.sha256})){
          // The desktop launcher expands appResources at its actual location. Only the historical
          // standard installation and the same shipped role in the current app can match here.
          const packages='/汇作AI.app/Contents/Resources/baishang-entry/app/input/packages';
          const relative=join('dsh-media-runtime-darwin-arm64','bin',file.role);
          require(draw.path.endsWith(packages+'/dsh-local-media-drawing/draw.py')&&
            file.path===join(dirname(dirname(draw.path)),relative)&&
            equal(old,{path:join('/Applications'+packages,relative),sha256:file.sha256}));
        }
      }
      const relative={'cover-renderer-python':'video-ip-cover-packaging/assets/render_covers.py',
        'cover-wrapper-python':'video-ip-cover-packaging/scripts/render_default_covers.py'}[file.role];
      const old=relative&&recorded.get(relative);
      files.push(old?{...file,bytes:old.bytes,sha256:old.sha256}:{...file});
    }
  }
  // Unknown/changed old roles, including a different Python build, cannot match this digest.
  let identity=implementationIdentity(files);
  // This signed replay is complete or it is nothing: its declarations are never repaired.
  if(signedPassthrough)require(identity.sha256===recordedSha);
  if(identity.sha256!==ingest.normalization.implementationSha256){
    // Older renderer identities omitted these external declarations. Replay only
    // their declared renderer pin; the original complete digest must still match.
    const oldRenderer=recorded.get('video-ip-cover-packaging/assets/render_covers.py');
    const currentRenderer=request.implementation.files.find(file=>file.role==='cover-renderer-python');
    require(oldRenderer&&currentRenderer&&oldRenderer.sha256!==currentRenderer.sha256);
    for(const role of ['cover-profile-json','dependencies-json']){
      const file=files.find(file=>file.role===role);require(file&&realpathSync(file.path)===file.path);
      const fd=openSync(file.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      let bytes;
      try{const info=fstatSync(fd);require(info.isFile()&&info.size===file.bytes&&info.size<=1024*1024);bytes=readFileSync(fd);}finally{closeSync(fd);}
      require(bytes.length===file.bytes&&sha256(bytes)===file.sha256);
      const text=bytes.toString('utf8'),declaration=JSON.parse(text);
      if(role==='cover-profile-json')require(declaration.schema==='baishang-default-cover-style.v1'
        &&declaration.renderer?.path==='../assets/render_covers.py'&&declaration.renderer.sha256===currentRenderer.sha256);
      else{
        const renderers=Array.isArray(declaration.dependencies)?declaration.dependencies.filter(item=>item.id==='canonical_renderer'):[];
        require(declaration.schema==='baishang-portable-cover-dependencies.v1'&&renderers.length===1
          &&renderers[0].installed_path==='assets/render_covers.py'&&renderers[0].sha256===currentRenderer.sha256);
      }
      require(Buffer.from(text).equals(bytes)&&text.split(currentRenderer.sha256).length===2);
      const historical=Buffer.from(text.replace(currentRenderer.sha256,oldRenderer.sha256));
      Object.assign(file,{bytes:historical.length,sha256:sha256(historical)});
    }
    identity=implementationIdentity(files);
  }
  require(identity.sha256===ingest.normalization.implementationSha256);
  return {...request,implementation:{sha256:identity.sha256,files}};
}

async function ingestPinState(path,tick) {
  await tick();await physicalPath(path);
  const fields=['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs'];
  const stamp=info=>fields.map(key=>String(info[key]));
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const first=await fd.stat({bigint:true});require(first.isFile());const state=stamp(first);
    require(equal(state,stamp(await lstat(path,{bigint:true}))));await physicalPath(path);
    require(equal(state,stamp(await fd.stat({bigint:true}))));return state;
  }finally{await fd.close();}
}
// Private byte evidence only. Create within one operation or frozen build binding;
// every hit still checks its caller's live authority and physical file identity.
export function createVerifiedIngestPins() {
  const verified=new Map();
  return async(pin,check,tick=check)=>{
    try{
      await check();const state=await ingestPinState(pin.path,tick);
      const key=stableJson([pin.path,pin.sha256,pin.bytes??null]),previous=verified.get(key);
      const hit=previous&&equal(previous.state,state);
      const bytes=hit?previous.bytes:await verifyIngestPin(pin,tick,tick);
      await check();require(equal(state,await ingestPinState(pin.path,tick)),'EDIT_INGEST_INPUT_CHANGED');
      verified.set(key,{state,bytes});return {bytes,hit:Boolean(hit)};
    }catch(error){verified.clear();throw error;}
  };
}

/** Trusted binding comes only from the Host's frozen complete runtime/code configuration. */
export function createMediaIngest(binding,{runProcess=runMediaProcess,writerControl}={}) {
  const frozen=binding===undefined?undefined:structuredClone(binding);
  if(frozen){exact(frozen,['runtime','implementation']);require(frozen.implementation&&frozen.runtime);}
  // Keep only the last completed measurement in this binding instance. A restart
  // or a different input performs the full verification again; no persisted flag is trusted.
  let verified;
  async function verificationState(ingest,check,tick=check,replicaPins=[]) {
    await check();
    const pins=[ingest.originalSource,ingest.workingSource,...frozen.implementation.files,...replicaPins];
    if(ingest.normalization.mode!=='none'){
      const entry=dirname(ingest.workingSource.path);await ownedDirectory(entry);await physicalPath(dirname(entry),true);
      pins.push({path:join(entry,'receipt.json')});
    }
    const states=[];
    for(const path of new Set(pins.map(pin=>pin.path))){
      states.push([path,...await ingestPinState(path,tick)]);
    }
    await check();return stableJson(states);
  }
  async function execute(source,options,existing,willDispatch=()=>{}) {
    const correlationId=videoCorrelationId()??randomUUID();
    require(frozen,'EDIT_INGEST_CONTRACT_INVALID');sourcePin(source);
    const {signal,assertCurrent,memberRoot,durationSeconds}=options;
    resourceLimit(Number.isFinite(durationSeconds)&&durationSeconds>0&&durationSeconds<=POLICY.maxSourceDurationSeconds,'EDIT_DURATION_OR_FRAME_LIMIT','video.duration',{durationMilliseconds:Math.ceil(durationSeconds*1000),maxDurationMilliseconds:POLICY.maxSourceDurationSeconds*1000});
    const started=performance.now(),budgetMs=Math.min(2700000,Math.ceil((60+3*durationSeconds)*1000)),deadline=started+budgetMs;
    // Fixed-size counters contain no paths, input text, configuration or credentials.
    // Pin time includes nested authority checks; those totals must not be added together.
    const phaseRecords = [];
    let phase, phaseStarted,workerWaitMs=0;
    const nextPhase = name => {
      const now=performance.now();if(phase)phase.elapsedMs+=now-phaseStarted;
      phase={stage:'ingest.'+name,elapsedMs:0,checkCount:0,tickCount:0,authorityMs:0,pinChecks:0,pinElapsedMs:0,pinBytesVerified:0,pinMemoHits:0,processWaitMs:0};
      phaseRecords.push(phase);phaseStarted=now;
    };
    nextPhase('initial');
    const timeout=()=>Object.assign(new Error('RENDER_TIMEOUT'),{code:'RENDER_TIMEOUT',details:{stage:phase.stage,workerStage:'ingest'}});
    const check=async()=>{
      phase.checkCount++;require(!signal.aborted,'RENDER_CANCELLED');if(performance.now()>=deadline)throw timeout();
      const at=performance.now();try{await assertCurrent();}finally{phase.authorityMs+=performance.now()-at;}
      require(!signal.aborted,'RENDER_CANCELLED');if(performance.now()>=deadline)throw timeout();
    };
    // Per-MiB callback (SR-02): cancellation, the ingest deadline and the Host's cheap tick (the bindings add the
    // SR-01 task-snapshot pin); never the full authority check, which still runs at the start and end of every pass.
    const tick=options.assertTick?async()=>{phase.tickCount++;require(!signal.aborted,'RENDER_CANCELLED');if(performance.now()>=deadline)throw timeout();await options.assertTick();}:check;
    const verifiedPins=createVerifiedIngestPins();
    const verifyPin=async (pin,pinCheck=check)=>{
      phase.pinChecks++;const at=performance.now();
      try{const {bytes,hit}=await verifiedPins(pin,pinCheck,tick);if(hit)phase.pinMemoHits++;else phase.pinBytesVerified+=bytes;return bytes;}
      finally{phase.pinElapsedMs+=performance.now()-at;}
    };
    const remaining=()=>{require(!signal.aborted,'RENDER_CANCELLED');const left=Math.floor(deadline-performance.now());if(left<=0)throw timeout();return left;};
    await check();await physicalPath(memberRoot,true);const cacheRoot=join(memberRoot,'media-ingest');
    if(!existing) {
      const sourceInfo=await physicalPath(source.path);await check();
      const diskPlan=estimateIngestDisk({sourceBytes:sourceInfo.size,durationSeconds,cacheParent:memberRoot,decodedAudioBytes:options.decodedAudioBytes});
      // Host owns cross-stage in-flight plans; no new cache/reservation store here.
      await checkMediaDisk([...(options.inFlightDiskPlans??[]),diskPlan],check);
      await check();
    }
    try{await ownedDirectory(cacheRoot);}catch(error){if(error.code!=='ENOENT')throw error;await ownedDirectory(cacheRoot,true,true);}
    const expected={...frozen,cacheRoot};
    const request={schemaVersion:1,action:'ingest',originalSource:structuredClone(source),...(!existing&&options.sourceTracks?{sourceTracks:structuredClone(options.sourceTracks)}:{}),...structuredClone(frozen),cacheRoot,policy:structuredClone(POLICY),execution:{schemaVersion:1,budgetMs,remainingTimeoutMs:remaining(),stage:'ingest'}};
    validateRequest(request,expected);
    const confirmed=options.confirmedImplementation;
    if(confirmed)require(existing&&archivedWriterRenderer(confirmed,request.implementation,true));
    const verificationRequest=existing&&confirmed&&existing.normalization.implementationSha256===confirmed.sha256
      ? {...request,implementation:confirmed} : existing?ingestVerificationRequest(existing,request,options.historicalProducer):request;
    const replicaPins=[];
    let receiptRequest=verificationRequest;
    if(process.platform==='darwin' && originalDesktopTranscode(existing,options.historicalProducer)){
      const key=existing.normalization.cacheKey,member=basename(memberRoot);
      require(/^[a-f0-9]{64}$/u.test(key));
      const relative=join('entries',key,'working.mov'),local=join(cacheRoot,relative);
      if(existing.workingSource.path!==local){
        require(/^[a-f0-9]{64}$/u.test(member)&&options.ownerKey===member);
        const origin=desktopIngestRoot(member);
        require(existing.workingSource.path===join(origin,relative));
        // Validate both recorded locations against their own cache roots. All
        // current writes and worker invocations remain bound to the active root.
        receiptRequest={...verificationRequest,cacheRoot:origin};
        validateIngest(existing,receiptRequest);
        validateIngest({...existing,workingSource:{...existing.workingSource,path:local}},verificationRequest);
        await ownedDirectory(dirname(local));
        const bytes=Buffer.from(canonical(existing.normalization.receipt));
        replicaPins.push({path:local,sha256:existing.workingSource.sha256,bytes:existing.normalization.receipt.workingBytes},
          {path:join(dirname(local),'receipt.json'),bytes:bytes.length,sha256:sha256(bytes)});
      }
    }
    // This private memo includes Unicode paths and fractional seconds, unlike
    // the ASCII/integer protocol identities checked by validateIngest.
    const verificationKey=(value,durationSeconds)=>({memberRoot,durationSeconds,ingest:value,producerSha256:verificationRequest.implementation.sha256});
    const previous=verified;nextPhase('memo');
    const memoObservation={existing:Boolean(existing),previous:Boolean(previous),hit:false,
      memberRootEqual:previous?previous.key.memberRoot===memberRoot:null,
      durationEqual:previous?previous.key.durationSeconds===durationSeconds:null,
      durationDeltaMs:previous?(durationSeconds-previous.key.durationSeconds)*1000:null,
      ingestEqual:previous&&existing?isDeepStrictEqual(previous.key.ingest,existing):null};
    if(existing&&previous&&isDeepStrictEqual(previous.key,verificationKey(existing,durationSeconds))){
      if(await verificationState(existing,check,tick,replicaPins)===previous.state
        &&await verificationState(existing,check,tick,replicaPins)===previous.state){
        await check();memoObservation.hit=true;
        console.info('[HUIZUO_INGEST_PERF]',JSON.stringify({schemaVersion:1,correlationId,memo:memoObservation,elapsedMs:performance.now()-started,authorityMs:phase.authorityMs,checkCount:phase.checkCount}));
        return structuredClone(existing);
      }
      if(verified===previous)verified=undefined;
    }
    console.info('[HUIZUO_INGEST_PERF]',JSON.stringify({schemaVersion:1,correlationId,memo:memoObservation,elapsedMs:performance.now()-started}));
    const verifyInputs=async()=>{await verifyPin(source);for(const file of [...request.implementation.files,...replicaPins])await verifyPin(file,tick);await check();};
    nextPhase('input-pins');await verifyInputs();
    const requestRoot=join(memberRoot,'ingest-runs');try{await ownedDirectory(requestRoot);}catch(error){if(error.code!=='ENOENT')throw error;await ownedDirectory(requestRoot,true,true);}
    const continuation=options.writerContinuation;
    require(!continuation||!existing,'EDIT_WRITER_UNKNOWN');
    let selected;
    if(continuation){
      require(writerControl,'EDIT_WRITER_CONTROL_INVALID');
      selected=await writerControl.inspectContinuation({recordRoot:join(memberRoot,'writer-records'),ownerKey:options.ownerKey,operationId:options.operationId,check,tick});
      require(equal(selected.previous,continuation)&&equal(selected.worker.originalSource,source),'EDIT_WRITER_UNKNOWN');
    }
    const runRoot=selected?.binding.runRoot??join(requestRoot,randomUUID());
    if(!selected)await ownedDirectory(runRoot,true);else await ownedDirectory(runRoot);
    const evidenceName=name=>continuation?'continuation-'+name:name;
    await check();
    const processRecords=[];
    let ingest, failure, measuredState;
    const run=async(executable,args,extra={})=>{
      await check();const executablePin=Object.values(request.runtime).find(pin=>pin.path===executable);require(executablePin);
      const mediaPins=[source,...(ingest&&ingest.workingSource.path!==source.path?[ingest.workingSource]:[])].filter(pin=>args.includes(pin.path));
      await verifyPin(executablePin);for(const pin of mediaPins)await verifyPin(pin);
      // Metadata is bounded separately; decoding a complete source consumes the
      // existing ingest deadline, including all earlier hashing and worker time.
      const {wholeSource=false,...processOptions}=extra;
      const timeoutMs=wholeSource?remaining():Math.min(120000,remaining()),record={executable,args:[...args],timeoutMs,startedAt:new Date().toISOString()};processRecords.push(record);
      let result;const processStarted=performance.now();
      try{result=await runProcess(executable,args,{signal,cwd:memberRoot,timeoutMs,...processOptions});Object.assign(record,{exitCode:result.exitCode,signal:result.signal,error:result.error??null,stdoutBytes:result.stdoutBytes??null,processControl:result.processControl??null});}
      catch(error){record.error=error.code??'EDIT_INGEST_WORKER_FAILED';throw error;}
      finally{record.endedAt=new Date().toISOString();record.elapsedMs=performance.now()-processStarted;phase.processWaitMs+=record.elapsedMs;}
      await check();require(!result.error&&!result.signal&&result.exitCode===0,result.error??'EDIT_INGEST_WORKER_FAILED');
      await verifyPin(executablePin);for(const pin of mediaPins)await verifyPin(pin);return result;
    };
    try {
    nextPhase('worker');
    if(existing){ingest=validateIngest(existing,receiptRequest);require(equal(ingest.originalSource,source));}
    else{
      // The outer deadline already includes initial authorization and every input hash.
      request.execution.remainingTimeoutMs=remaining();const bytes=Buffer.from(stableJson(request));const requestSha=sha256(bytes),requestPath=join(runRoot,continuation?'ingest-continuation-request.json':'ingest-request.json');
      await writeFile(requestPath,bytes,{flag:'wx',mode:0o600});await check();
      const chunks=[],stderr=[];
      require(writerControl,'EDIT_WRITER_CONTROL_INVALID');
      if(!continuation)await mkdir(join(runRoot,'tmp'),{mode:0o700});await check();
      const workerStarted=performance.now();
      const result=await (continuation?writerControl.continuePrepared:writerControl.launch)({...(continuation?{previous:continuation}:{}),runRoot,kind:'ingest',request:{path:requestPath,bytes:bytes.length,sha256:requestSha},workerExecution:request.execution,
        ownerKey:options.ownerKey,operationId:options.operationId,recordRoot:join(memberRoot,'writer-records'),signal,check,tick,remaining,
        onDispatch:willDispatch,onDiskSettlement:proof=>diskSettlementChecks.set(options,proof),
        stdoutLimit:1048576,stdoutSink:chunk=>chunks.push(Buffer.from(chunk)),stderrSink:chunk=>stderr.push(Buffer.from(chunk))}).finally(()=>{workerWaitMs+=performance.now()-workerStarted;});
      // Preserve bounded raw evidence even for malformed, cancelled or late output.
      const secondary=[];
      for(const [name,bytes] of [['stdout.bin',Buffer.concat(chunks)],['stderr.bin',Buffer.concat(stderr)],['process.json',Buffer.from(JSON.stringify({...result,stdout:undefined,requestSha256:requestSha},null,2)+'\n')]]){
        try{await writeFile(join(runRoot,evidenceName(name)),bytes,{flag:'wx',mode:0o600});}
        catch(error){secondary.push({stage:name,code:error.code??'WRITE_FAILED'});}
      }
      try {await check();}
      catch(error){if(secondary.length)error.secondary=secondary;throw error;}
      if(result.error)throw Object.assign(new Error(result.error),{code:result.error==='RENDER_CANCELLED'||result.error==='RENDER_TIMEOUT'?result.error:'EDIT_INGEST_WORKER_FAILED',secondary});
      nextPhase('response');
      let stdout;
      try{try{stdout=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}catch{require(false,'EDIT_INGEST_WORKER_FAILED');}ingest=validateResponse(stdout,result,request,requestSha,expected);}
      catch(error){if(secondary.length)error.secondary=[...(error.secondary??[]),...secondary];throw error;}
      if(secondary.length)throw Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED',secondary});
      try{await writeFile(join(runRoot,evidenceName('ingest-response.json')),stdout,{flag:'wx',mode:0o600});}
      catch(error){secondary.push({stage:'ingest-response.json',code:error.code??'WRITE_FAILED'});try{await check();}catch(primary){primary.secondary=secondary;throw primary;}throw Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED',secondary});}
    }
    nextPhase('media-pins');
    const receipt=ingest.normalization.receipt;
    require(await verifyPin(source)===receipt.sourceBytes);
    require(await verifyPin(ingest.workingSource)===receipt.workingBytes);
    let receiptPin;
    if(ingest.normalization.mode!=='none'){
      const entry=dirname(ingest.workingSource.path);await ownedDirectory(entry);await physicalPath(join(cacheRoot,'entries'),true);
      const receiptPath=join(entry,'receipt.json'),saved=Buffer.from(canonical(receipt));
      receiptPin={path:receiptPath,bytes:saved.length,sha256:sha256(saved)};
      await verifyPin(receiptPin);
    }
    nextPhase('identity-before');measuredState=await verificationState(ingest,check,tick,replicaPins);
    nextPhase('inspect-original');
    const originalMedia=await inspectIngestMedia(source,request.runtime,run,check,request.sourceTracks,existing?ingest.normalization.parameters:undefined,true);
    nextPhase('inspect-working');
    const workingMedia=ingest.normalization.mode==='none'?originalMedia:await inspectIngestMedia(ingest.workingSource,request.runtime,run,check);
    nextPhase('compare-media');verifyMeasuredIngest(ingest,originalMedia,workingMedia);
    nextPhase('final-pins');await verifyInputs();await verifyPin(ingest.workingSource);if(receiptPin)await verifyPin(receiptPin);await check();
    nextPhase('identity-after');require(measuredState===await verificationState(ingest,check,tick,replicaPins),'EDIT_INGEST_INPUT_CHANGED');await check();
    } catch(error){
      failure=error;
      if(error instanceof Error){
        error.diagnostics={...sanitizeIngestDiagnostics(error.diagnostics),stage:phase.stage};
        if(error.code==='RENDER_TIMEOUT')error.details={stage:phase.stage,workerStage:'ingest'};
      }
    }
    phase.elapsedMs+=performance.now()-phaseStarted;
    // A private observation receipt stays outside the stable ingest identity.
    // It proves only these Host checks, never whole-tree quiescence or adoption.
    const diagnostics={schemaVersion:1,operationId:options.operationId??null,runId:runRoot.slice(runRoot.lastIndexOf('/')+1),action:existing?'verify':'prepare',originalSource:source,workingSource:ingest?.workingSource??null,clockId:ingest?.clock.id??null,budgetMs,elapsedMs:Math.ceil(performance.now()-started),memoObservation,workerWaitMs,
      outsideProcessWaitMs:Math.max(0,performance.now()-started-workerWaitMs-phaseRecords.reduce((sum,row)=>sum+row.processWaitMs,0)),
      validationCompleted:!failure,error:failure?.code??null,processRecords,phaseRecords:phaseRecords.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,typeof value==='number'?Math.ceil(value):value]))),writerTree:'NOT_PROVEN',
      ...(failure?{failureDetails:sanitizeIngestDiagnostics(failure.diagnostics)}:{})};
    try{await writeFile(join(runRoot,evidenceName('host-validation.json')),JSON.stringify(diagnostics,null,2)+'\n',{flag:'wx',mode:0o600});}
    catch(error){const secondary={stage:'host-validation.json',code:error.code??'WRITE_FAILED'};if(!failure)failure=Object.assign(new Error('EDIT_INGEST_WORKER_FAILED'),{code:'EDIT_INGEST_WORKER_FAILED'});failure.secondary=[...(failure.secondary??[]),secondary];}
    try{await check();}catch(primary){if(failure)primary.secondary=[...(primary.secondary??[]),{stage:'validation',code:failure.code??'VALIDATION_FAILED'},...(failure.secondary??[])];failure=primary;}
    if(failure)throw failure;
    // Preparation budgets use the source video duration. Later verification uses the measured working clock, including any audio padding.
    verified={key:structuredClone(verificationKey(ingest,ingest.clock.durationSeconds)),state:measuredState};
    // No age/PID-based deletion: all request/cache/scratch evidence is retained.
    return ingest;
  }
  return {
    async prepare(source,options) {
      // A continuation already owns an earlier writer. A rejection in this
      // call alone cannot prove that earlier writer settled.
      let beforeDispatch = !options.writerContinuation;
      try { return await execute(source,options,undefined,()=>{beforeDispatch=false;}); }
      catch (error) {
        if (beforeDispatch && error!==null && (typeof error==='object'||typeof error==='function'))
          initialPreflightRejections.set(error,options);
        throw error;
      }
    },
    verify:(ingest,options)=>execute(ingest.originalSource,options,ingest),
  };
}
