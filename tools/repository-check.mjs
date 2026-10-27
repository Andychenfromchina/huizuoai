import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, lstatSync, realpathSync, constants, openSync, closeSync, fstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const patterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g],
  ['supplier-key', /\bsk-[A-Za-z0-9_-]{24,}\b/g],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['password-url', /[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:[^\s/@]+@/gi],
  ['developer-home', /\/Users\/[\w.-]+\//g],
];
// These six approved copies are the entire large-font exception, not an OTF allowlist.
const fontRoots = [
  'app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/fonts/',
  'app/input/preset/skills/video-ip-cover-packaging/assets/fonts/',
];
const fontPins = {
  Black: [17797908, '2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4'],
  Bold: [17002248, 'b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a'],
  Medium: [16523632, 'ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7'],
};
const licenseSha256 = 'dc004e97997fa13fb565c04b5fd883054ebf8973d16b39fe818cac55304aa8d2';
function fontApproval(name) {
  for (const root of fontRoots) for (const [weight, [bytes, sha256]] of Object.entries(fontPins)) {
    const file = `NotoSansCJKsc-${weight}.otf`;
    if (name === root + file) return { bytes, sha256, source: fontRoots[0] + file,
      license: root + 'LICENSE-NotoSansCJK-OFL-1.1.txt' };
  }
}
// Exact previously signed source inputs only; this is not a Mach-O allowlist.
const signedMediaPins = {
  'build-inputs/signed-media/ffmpeg': [9457200, '99758c68e4631f60aaf8feb8ae5d753e070b4934a445023440dc9dc9f1970334'],
  'build-inputs/signed-media/ffprobe': [9249040, 'd0090b80109e12b429e68394bfa48e7dc627d65e8479e1e82887a32f3ec428b3'],
};
const signedMediaSource = { path: 'provenance/signed-media-inputs.json', bytes: 9548,
  sha256: 'f916c0e8003bfac177bf5c5cf2d1c1b1e7dc0cbd25f82cbfa2f702472a1706fd' };
export function inspectFile(name, bytes, asset, licenseBytes, physical) {
  const findings = [];
  if (/(^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|cookies\.txt)$|\.(?:p12|pfx|key|pem|db(?:-wal|-shm)?|sqlite(?:3|-wal|-shm)?|jsonl)$/i.test(name))
    findings.push({path:name,rule:'forbidden-file'});
  const identityMatches = asset?.path === name && asset.bytes === bytes.length
    && asset.sha256 === createHash('sha256').update(bytes).digest('hex');
  const approved = fontApproval(name);
  const approvedFont = identityMatches && approved && asset.format === 'otf'
    && asset.bytes === approved.bytes && asset.sha256 === approved.sha256
    && bytes.subarray(0, 4).toString() === 'OTTO'
    && asset.source?.kind === 'approved-bundled-noto-cjk' && asset.source.path === approved.source
    && asset.source.license === approved.license && asset.source.licenseBytes === 4501
    && asset.source.licenseSha256 === licenseSha256
    && Buffer.isBuffer(licenseBytes) && licenseBytes.length === 4501
    && createHash('sha256').update(licenseBytes).digest('hex') === licenseSha256;
  const media = signedMediaPins[name];
  const approvedMedia = identityMatches && media && asset.format === 'macho' && asset.mode === '0755'
    && asset.bytes === media[0] && asset.sha256 === media[1]
    && bytes.subarray(0,4).equals(Buffer.from([207,250,237,254]))
    && physical?.regular === true && physical.canonical === true && physical.nlink === 1 && physical.mode === 0o755
    && asset.source?.kind === 'approved-k3-signed-media'
    && ['path','bytes','sha256'].every(key => asset.source[key] === signedMediaSource[key])
    && Buffer.isBuffer(licenseBytes) && licenseBytes.length === signedMediaSource.bytes
    && createHash('sha256').update(licenseBytes).digest('hex') === signedMediaSource.sha256;
  if (bytes.length > 8 * 1024 * 1024 && !approvedFont && !approvedMedia) findings.push({path:name,rule:'large-file'});
  const classified = approvedFont || approvedMedia || identityMatches
    && ((asset.format === 'png' && name.endsWith('.png') && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
      || (asset.format === 'icns' && name.endsWith('.icns') && bytes.subarray(0, 4).toString() === 'icns')
      || (asset.format === 'ico' && name.endsWith('.ico') && bytes.length >= 6
        && bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) && bytes.readUInt16LE(4) > 0)
      || (asset.format === 'woff2' && name.endsWith('.woff2') && bytes.subarray(0, 4).toString() === 'wOF2'));
  if ((bytes.includes(0) || /\.otf$/i.test(name)) && !classified) findings.push({path:name,rule:'unclassified-binary'});
  const text=bytes.toString('utf8');
  for (const [rule, pattern] of patterns) {
    pattern.lastIndex=0;
    for (const m of text.matchAll(pattern)) findings.push({path:name,rule,line:text.slice(0,m.index).split('\n').length});
  }
  return findings;
}
export function inspectPath(name, asset, root = process.cwd()) {
  const path = resolve(root, name), before = lstatSync(path);
  if (before.isSymbolicLink()) return [{path:name,rule:'symlink-requires-review'}];
  const approved = fontApproval(name);
  let evidence;
  const evidenceName = approved?.license ?? (signedMediaPins[name] ? signedMediaSource.path : undefined);
  if (evidenceName) {
    const p = resolve(root, evidenceName);
    try {
      if (lstatSync(p).isFile() && realpathSync(p) === p && (!signedMediaPins[name] || lstatSync(p).nlink === 1))
        evidence = readFileSync(p, {flag:constants.O_RDONLY | constants.O_NOFOLLOW});
    } catch { /* Missing or aliased evidence cannot grant an exception. */ }
  }
  if (!signedMediaPins[name]) return inspectFile(name,readFileSync(path),asset,evidence);
  if (!before.isFile() || realpathSync(path) !== path) return [{path:name,rule:'signed-media-path-identity'}];
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = s => ['dev','ino','mode','nlink','size','mtimeMs','ctimeMs'].every(k=>s[k]===before[k]);
    const body = readFileSync(fd);
    if (!same(fstatSync(fd)) || !same(lstatSync(path)) || realpathSync(path)!==path)
      return [{path:name,rule:'signed-media-path-identity'}];
    return inspectFile(name,body,asset,evidence,{regular:true,canonical:true,nlink:before.nlink,mode:before.mode & 0o7777});
  } finally { closeSync(fd); }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const names=[...new Set(execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean))].sort();
  const { assets } = JSON.parse(readFileSync(new URL('../provenance/static-assets.json', import.meta.url), 'utf8'));
  if (!Array.isArray(assets) || new Set(assets.map(row => row.path)).size !== assets.length) throw new Error('Invalid static asset inventory');
  const assetsByPath = new Map(assets.map(row => [row.path, row]));
  const findings=[];
  for(const name of names) findings.push(...inspectPath(name,assetsByPath.get(name)));
  const relevant=process.argv.includes('--secrets-only')?findings.filter(x=>x.rule!=='developer-home'):findings;
  console.log(JSON.stringify({files:names.length,findings:relevant},null,2));
  if(relevant.length) process.exitCode=1;
  if(process.argv.includes('--syntax') && !relevant.some(x=>x.rule!=='developer-home')) {
    let checked=0,failed=0;
    for(const name of names.filter(x=>/\.(mjs|cjs|js)$/.test(x))) {
      const r=spawnSync(process.execPath,['--check',name],{encoding:'utf8',timeout:10000});
      checked++;if(r.status!==0){failed++;console.error(JSON.stringify({path:name,rule:'syntax',exit:r.status,error:r.error?.code??null}));}
    }
    console.log(JSON.stringify({syntaxChecked:checked,syntaxFailed:failed}));
    if(failed) process.exitCode=1;
  }
}
