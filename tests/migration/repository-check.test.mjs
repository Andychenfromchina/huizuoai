import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectFile } from '../../tools/repository-check.mjs';
test('blocks private-key material without reporting its content', () => {
  const secret = '-----BEGIN ' + 'PRIVATE KEY-----\nprivate-fixture-body';
  const findings = inspectFile('app/example.js', Buffer.from(secret));
  assert(findings.some(x => x.rule === 'private-key'));
  assert(!JSON.stringify(findings).includes('private-fixture-body'));
});
test('blocks token-shaped values', () => {
  assert(inspectFile('app/example.js', Buffer.from('ghp_' + 'A'.repeat(36))).some(x => x.rule === 'github-token'));
});
test('blocks credential and account-data filenames', () => {
  for (const name of ['.env.local', 'data/session.sqlite', 'keys/signing.p12'])
    assert(inspectFile(name, Buffer.from('{}')).some(x => x.rule === 'forbidden-file'));
});
test('reports developer-home dependencies separately from secrets', () => {
  const text = 'const source = "' + '/' + 'Users/fixture/project/input.mp4";';
  assert(inspectFile('app/example.js', Buffer.from(text)).some(x => x.rule === 'developer-home'));
});
test('ordinary runtime code remains eligible', () => {
  assert.deepEqual(inspectFile('app/credential-os-store.mjs', Buffer.from('export const value = process.env.API_KEY;')), []);
});


test('only an exact classified image can pass the binary check', () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const asset = { path: 'core/icon.png', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'png' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  for (const [name, body, pin] of [
    ['core/other.png', bytes, asset],
    [asset.path, Buffer.concat([bytes, Buffer.from([0])]), asset],
    [asset.path, bytes, { ...asset, sha256: '0'.repeat(64) }],
    [asset.path, bytes, { ...asset, format: 'exe' }],
  ]) assert.ok(inspectFile(name, body, pin).some(row => row.rule === 'unclassified-binary'));
});

test('font classification requires exact bytes, path and WOFF2 signature', () => {
  const bytes = Buffer.from([119, 79, 70, 50, 0]);
  const asset = { path: 'core/font.woff2', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'woff2' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  assert.ok(inspectFile('core/other.woff2', bytes, asset).some(row => row.rule === 'unclassified-binary'));
  const invalid = Buffer.from([0, 0, 0, 0, 0]);
  assert.ok(inspectFile(asset.path, invalid, { ...asset, sha256: createHash('sha256').update(invalid).digest('hex') }).some(row => row.rule === 'unclassified-binary'));
});

test('ICO classification requires the exact pin and an icon header with at least one image', () => {
  const bytes = Buffer.from([0, 0, 1, 0, 1, 0]);
  const asset = { path: 'core/icon.ico', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'ico' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  const empty = Buffer.from([0, 0, 1, 0, 0, 0]);
  assert.ok(inspectFile(asset.path, empty, { ...asset, sha256: createHash('sha256').update(empty).digest('hex') })
    .some(row => row.rule === 'unclassified-binary'));
  assert.ok(inspectFile('core/other.ico', bytes, asset).some(row => row.rule === 'unclassified-binary'));
});

// Gate2: independent approved-font inputs, through the original scanner boundary.
import { readFileSync, realpathSync } from 'node:fs';
const fontRoot = new URL('../../', import.meta.url);

const signedMediaPins = {
  ffmpeg: [11727536,'00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04'],
  ffprobe: [11519328,'61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8'],
};
const signedProvenance=()=>readFileSync(new URL('provenance/signed-media-inputs.json',fontRoot));
const mediaAsset=name=>({path:'build-inputs/signed-media/'+name,bytes:signedMediaPins[name][0],sha256:signedMediaPins[name][1],
  format:'macho',mode:'0755',source:{kind:'approved-signed-media-rebuild',path:'provenance/signed-media-inputs.json',
    bytes:signedProvenance().length,sha256:createHash('sha256').update(signedProvenance()).digest('hex')}});
const mediaPhysical={regular:true,canonical:true,nlink:1,mode:0o755};
test('only the two exact signed source inputs pass size and binary admission with their provenance',()=>{
  for(const name of Object.keys(signedMediaPins)){
    const asset=mediaAsset(name),body=fontBytes(asset);
    assert.deepEqual(inspectFile(asset.path,body,asset,signedProvenance(),mediaPhysical),[]);
  }
});
test('signed input approval rejects forged inventory, bytes, source, aliases and modes without weakening other rules',()=>{
  const row=mediaAsset('ffmpeg'),body=fontBytes(row),proof=signedProvenance();
  const cases=[
    [row.path,body,undefined,proof,mediaPhysical],
    ['./'+row.path,body,{...row,path:'./'+row.path},proof,mediaPhysical],
    ['build-inputs/signed-media/unknown',body,{...row,path:'build-inputs/signed-media/unknown'},proof,mediaPhysical],
    [row.path,body,{...row,format:'png'},proof,mediaPhysical],
    [row.path,body,{...row,source:{...row.source,kind:'other'}},proof,mediaPhysical],
    [row.path,body,{...row,source:{...row.source,kind:'approved-k3-signed-media'}},proof,mediaPhysical],
    [row.path,body,row,Buffer.from('{}'),mediaPhysical],
    ...['regular','canonical','nlink','mode'].map(k=>[row.path,body,row,proof,{...mediaPhysical,[k]:k==='nlink'?2:k==='mode'?0o644:false}])
  ];
  for(const bytes of [body.subarray(0,body.length-1),Buffer.from(body)]){
    if(bytes.length===body.length)bytes[bytes.length-1]^=1;
    cases.push([row.path,bytes,{...row,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},proof,mediaPhysical]);
  }
  for(const args of cases){
    const found=inspectFile(...args).map(x=>x.rule);
    assert(found.includes('large-file'));assert(found.includes('unclassified-binary'));
  }
  const fake=Buffer.from([0xcf,0xfa,0xed,0xfe,0]);
  assert(rules('unknown-native',fake,{path:'unknown-native',bytes:fake.length,sha256:createHash('sha256').update(fake).digest('hex'),format:'macho'}).includes('unclassified-binary'));
});


test('normal path inspection admits exact repository files and rejects filesystem aliases or changed evidence',async()=>{
  const {inspectPath}=await import('../../tools/repository-check.mjs');
  const {mkdtempSync,mkdirSync,writeFileSync,chmodSync,symlinkSync,linkSync,renameSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  for(const name of Object.keys(signedMediaPins)){
    const asset=mediaAsset(name);
    assert.deepEqual(inspectPath(asset.path,asset,fileURLToPath(fontRoot)),[]);
  }
  const row=mediaAsset('ffmpeg'),body=fontBytes(row);
  for(const change of ['file-link','hardlink','parent-link','mode','special-mode','provenance-link','bad-provenance']){
    const root=realpathSync(mkdtempSync(join(tmpdir(),'huizuo-admission-test-')));
    try{
      const path=join(root,row.path),proof=join(root,row.source.path);
      mkdirSync(join(root,'build-inputs/signed-media'),{recursive:true});mkdirSync(join(root,'provenance'));
      writeFileSync(path,body);chmodSync(path,0o755);writeFileSync(proof,signedProvenance());
      if(change==='file-link'){renameSync(path,join(root,'original'));symlinkSync(join(root,'original'),path);}
      if(change==='hardlink')linkSync(path,join(root,'alias'));
      if(change==='parent-link'){renameSync(join(root,'build-inputs/signed-media'),join(root,'actual'));symlinkSync(join(root,'actual'),join(root,'build-inputs/signed-media'));}
      if(change==='mode')chmodSync(path,0o644);
      if(change==='special-mode')chmodSync(path,0o4755);
      if(change==='provenance-link'){renameSync(proof,join(root,'proof'));symlinkSync(join(root,'proof'),proof);}
      if(change==='bad-provenance')writeFileSync(proof,'{}');
      assert(inspectPath(row.path,row,root).length>0,change);
    }finally{rmSync(root,{recursive:true,force:true});}
  }
});

const approvedFonts = [
  {
    "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Black.otf",
    "bytes": 17797908,
    "sha256": "2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Black.otf",
      "license": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  },
  {
    "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Bold.otf",
    "bytes": 17002248,
    "sha256": "b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Bold.otf",
      "license": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  },
  {
    "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Medium.otf",
    "bytes": 16523632,
    "sha256": "ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Medium.otf",
      "license": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  },
  {
    "path": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Black.otf",
    "bytes": 17797908,
    "sha256": "2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Black.otf",
      "license": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  },
  {
    "path": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Bold.otf",
    "bytes": 17002248,
    "sha256": "b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Bold.otf",
      "license": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  },
  {
    "path": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Medium.otf",
    "bytes": 16523632,
    "sha256": "ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7",
    "format": "otf",
    "source": {
      "kind": "approved-bundled-noto-cjk",
      "path": "app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/NotoSansCJKsc-Medium.otf",
      "license": "app/input/preset/skills/video-ip-cover-packaging/assets/fonts/LICENSE-NotoSansCJK-OFL-1.1.txt",
      "licenseBytes": 4501,
      "licenseSha256": "dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2"
    }
  }
];
const fontBytes = row => readFileSync(new URL(row.path, fontRoot));
const fontLicense = row => readFileSync(new URL(row.source.license, fontRoot));
const rules = (name, bytes, asset, license) => inspectFile(name, bytes, asset, license).map(row => row.rule);

test('Gate2 exact six approved bundled OTF and licenses pass the original binary and size gates', () => {
  for (const row of approvedFonts) assert.deepEqual(inspectFile(row.path, fontBytes(row), row, fontLicense(row)), [], row.path);
});

test('Gate2 approved OTF inventory binds exact source and OFL rather than trusting caller declarations', () => {
  const row = approvedFonts[0], bytes = fontBytes(row), license = fontLicense(row);
  for (const asset of [undefined, { ...row, path: 'other.otf' }, { ...row, bytes: row.bytes - 1 },
    { ...row, sha256: '0'.repeat(64) }, { ...row, format: 'woff2' }, { ...row, source: undefined },
    ...['kind', 'path', 'license', 'licenseBytes', 'licenseSha256'].map(key => ({ ...row, source: { ...row.source, [key]: 'forged' } }))]) {
    const found = rules(row.path, bytes, asset, license);
    assert(found.includes('large-file')); assert(found.includes('unclassified-binary'));
  }
  for (const body of [undefined, Buffer.alloc(0), Buffer.from('wrong OFL'), Buffer.concat([license, Buffer.from('!')])]) {
    const found = rules(row.path, bytes, row, body);
    assert(found.includes('large-file')); assert(found.includes('unclassified-binary'));
  }
});

test('Gate2 wrong OTF bytes and forged matching inventory never create a large-file exemption', () => {
  const row = approvedFonts[0], bytes = fontBytes(row), license = fontLicense(row);
  const invalidHeader = Buffer.from(bytes); invalidHeader.write('NOPE', 0);
  const altered = Buffer.from(bytes); altered[altered.length - 1] ^= 1;
  for (const body of [invalidHeader, altered, bytes.subarray(0, bytes.length - 1)]) {
    const forged = { ...row, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') };
    const found = rules(row.path, body, forged, license);
    assert(found.includes('large-file')); assert(found.includes('unclassified-binary'));
  }
  for (const path of ['other.otf', row.path.replace('Black', 'Regular'), row.path.replace('assets/fonts/', 'assets/fonts/extra/'), './' + row.path]) {
    const found = rules(path, bytes, { ...row, path }, license);
    assert(found.includes('large-file')); assert(found.includes('unclassified-binary'));
  }
  assert(rules('unknown.otf', Buffer.from('OTTO'), { path: 'unknown.otf', bytes: 4, sha256: createHash('sha256').update('OTTO').digest('hex'), format: 'otf' }).includes('unclassified-binary'));
});

test('Gate2 ordinary and classified non-OTF large files remain rejected and secrets are always scanned', () => {
  const large = Buffer.alloc(8 * 1024 * 1024 + 1); Buffer.from([137,80,78,71,13,10,26,10]).copy(large);
  const image = { path: 'large.png', bytes: large.length, sha256: createHash('sha256').update(large).digest('hex'), format: 'png' };
  assert(rules(image.path, large, image).includes('large-file'));
  assert(rules('ordinary.txt', Buffer.alloc(large.length, 32)).includes('large-file'));
  for (const [rule, secret] of [['private-key', '-----BEGIN ' + 'PRIVATE KEY-----'], ['supplier-key', 'sk-' + 'X'.repeat(24)],
    ['aws-access-key', 'AKIA' + 'X'.repeat(16)], ['password-url', 'https:' + '//fixture:password@example.invalid'],
    ['github-token', 'ghp_' + 'X'.repeat(36)], ['developer-home', '/' + 'Users/fixture/']]) {
    const body = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10,0]), Buffer.from(secret)]);
    const pin = { path: 'classified.png', bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), format: 'png' };
    const found = inspectFile(pin.path, body, pin);
    assert(found.some(x => x.rule === rule)); assert(!JSON.stringify(found).includes(secret));
  }
  const row = approvedFonts[0], body = Buffer.from(fontBytes(row)); Buffer.from(' ghp_' + 'X'.repeat(36) + ' ').copy(body, 100);
  const found = rules(row.path, body, { ...row, sha256: createHash('sha256').update(body).digest('hex') }, fontLicense(row));
  assert(found.includes('github-token')); assert(found.includes('large-file')); assert(found.includes('unclassified-binary'));
});


test('Build89 wire history fits the unchanged size limit with identical complete JSON semantics', async () => {
  const {inspectPath}=await import('../../tools/repository-check.mjs');
  const {fileURLToPath}=await import('node:url');
  const bytes=readFileSync(new URL('provenance/video-wire-delta.json',fontRoot));
  const current=JSON.parse(bytes), previousRef=current.build90ContinuationRebase.previousRef;
  assert.equal(previousRef.path,'provenance/build90-wire-continuation-previous.json');
  const previousBytes=readFileSync(new URL(previousRef.path,fontRoot));
  assert.equal(previousBytes.length,previousRef.bytes);
  assert.equal(createHash('sha256').update(previousBytes).digest('hex'),previousRef.sha256);
  const beforeContinuation={...current,...JSON.parse(previousBytes)};delete beforeContinuation.build90ContinuationRebase;
  const beforeBuild90={...beforeContinuation,...beforeContinuation.build90CopyRebase.previous};delete beforeBuild90.build90CopyRebase;
  const historical={...beforeBuild90,...beforeBuild90.oneSentencePRDRebase.previous};delete historical.oneSentencePRDRebase;
  assert.equal(createHash('sha256').update(JSON.stringify(historical)).digest('hex'), '136299f773c01e75e74ac60252149bc09db19c2d0fb990551198d6a6e23471e7');
  assert.deepEqual(inspectPath('provenance/video-wire-delta.json',undefined,fileURLToPath(fontRoot)),[]);
  assert.deepEqual(inspectPath(previousRef.path,undefined,fileURLToPath(fontRoot)),[]);
});


const build89Rows = JSON.parse(readFileSync(new URL('provenance/r69-input-assets.json', fontRoot))).assets;
const build89Inventory = JSON.parse(readFileSync(new URL('provenance/static-assets.json', fontRoot))).assets;
const build89Proof = () => readFileSync(new URL('provenance/r69-input-assets.json', fontRoot));
const build89Asset = row => build89Inventory.find(asset => asset.path === row.path);
const build89Physical = row => ({regular:true,canonical:true,nlink:1,mode:parseInt(row.mode,8),evidenceValid:true});
test('Build89 exact input paths close only binary and size findings without exempting content checks', async () => {
  const {inspectPath}=await import('../../tools/repository-check.mjs');
  const {fileURLToPath}=await import('node:url');
  const signedRevision=row=>row.path.startsWith('build-inputs/signed-native/')||/^build-inputs\/three-tools\/.*\+k3\.[a-f0-9]{16}\.tar\.gz$/.test(row.path);
  assert.equal(build89Rows.filter(row=>!signedRevision(row)).length,32,'all original input paths remain represented');
  const lock=JSON.parse(readFileSync(new URL('artifacts.lock.json',fontRoot)));
  assert.equal(build89Rows.length,lock.signedNativeInputs?35:32,'only the two new archives and immutable decoder input are added after actual signing');
  for (const row of build89Rows) {
    const findings=inspectPath(row.path,build89Asset(row),fileURLToPath(fontRoot));
    assert.deepEqual(findings.filter(x=>x.rule!=='developer-home'),[],row.path);
    // A currently supplied HOME-bearing input is still rejected by the content rule.
    const body=fontBytes(row), expected=[...body.toString('utf8').matchAll(/\/Users\/[\w.-]+\//g)].length;
    assert.equal(findings.filter(x=>x.rule==='developer-home').length,expected,row.path);
  }
});
test('Build89 admission rejects forged path, digest, format, source, proof and physical identity', () => {
  for (const row of build89Rows.filter(row=>['macho','otf','tar-gzip','heic','jpeg'].includes(row.format))) {
    const asset=build89Asset(row),body=fontBytes(row),proof=build89Proof(),physical=build89Physical(row);
    const attempts=[
      [row.path,body,undefined,proof,physical],
      ['./'+row.path,body,{...asset,path:'./'+row.path},proof,physical],
      [row.path,body,{...asset,format:'exe'},proof,physical],
      [row.path,body,{...asset,source:{...asset.source,sha256:'0'.repeat(64)}},proof,physical],
      [row.path,body,asset,Buffer.from('{}'),physical],
      ...['regular','canonical','nlink','mode','evidenceValid'].map(k=>[row.path,body,asset,proof,{...physical,[k]:k==='nlink'?2:k==='mode'?0o600:false}]),
    ];
    for (const b of [body.subarray(0,body.length-1),Buffer.from(body)]) {
      if(b.length===body.length)b[b.length-1]^=1;
      attempts.push([row.path,b,{...asset,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')},proof,physical]);
    }
    for (const args of attempts) assert(inspectFile(...args).some(x=>['unclassified-binary','large-file'].includes(x.rule)),row.path);
  }
});
test('Build89 real path boundary rejects aliases and missing license evidence',async()=>{
  const {inspectPath}=await import('../../tools/repository-check.mjs');
  const {mkdtempSync,mkdirSync,writeFileSync,chmodSync,symlinkSync,linkSync,renameSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');const {join,dirname}=await import('node:path');
  const row=build89Rows.find(row=>row.path.endsWith('/bin/magick')),asset=build89Asset(row);
  for(const change of ['file-link','hardlink','parent-link','mode','proof-link','missing-license']){
    const root=realpathSync(mkdtempSync(join(tmpdir(),'huizuo-build89-input-test-')));
    try{
      const path=join(root,row.path),proof=join(root,asset.source.path);
      for(const item of [{path:row.path,body:fontBytes(row)},{path:asset.source.path,body:build89Proof()},...row.source.evidenceFiles.map(x=>({path:x.path,body:readFileSync(new URL(x.path,fontRoot))}))]){
        const dest=join(root,item.path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,item.body);
      }
      chmodSync(path,parseInt(row.mode,8));
      if(change==='file-link'){renameSync(path,join(root,'original'));symlinkSync(join(root,'original'),path);}
      if(change==='hardlink')linkSync(path,join(root,'alias'));
      if(change==='parent-link'){renameSync(dirname(path),join(root,'actual'));symlinkSync(join(root,'actual'),dirname(path));}
      if(change==='mode')chmodSync(path,0o644);
      if(change==='proof-link'){renameSync(proof,join(root,'proof'));symlinkSync(join(root,'proof'),proof);}
      if(change==='missing-license')rmSync(join(root,row.source.evidenceFiles[0].path));
      assert(inspectPath(row.path,asset,root).length>0,change);
    }finally{rmSync(root,{recursive:true,force:true});}
  }
});
