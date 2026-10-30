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
// Exact signed native rebuild inputs only; this is not a Mach-O allowlist.
const signedMediaPins = {
  'build-inputs/signed-media/ffmpeg': [11727536, '00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04'],
  'build-inputs/signed-media/ffprobe': [11519328, '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8'],
};
const signedMediaSource = { path: 'provenance/signed-media-inputs.json', bytes: 31350,
  sha256: '04718ceb6d0650ae8cd93370871e5e52720c7033c0075ce03721baab59588759' };

// Only the reviewed, exact Build89 paths in this pinned source record. No extension-wide exception.
const r69InputSource = {"path":"provenance/r69-input-assets.json","bytes":215366,"sha256":"b8b25cd4ab26f72a6467de76087ab27abd730d5989aeaa6fd3e98cff1cf13867"};
const r69Proof = readFileSync(new URL('../' + r69InputSource.path, import.meta.url));
if (r69Proof.length !== r69InputSource.bytes ||
    createHash('sha256').update(r69Proof).digest('hex') !== r69InputSource.sha256)
  throw new Error('Build89 input classification provenance changed');
const r69InputRows = new Map(JSON.parse(r69Proof).assets.map(row => [row.path, row]));
function inputFormat(bytes, format) {
  const hex = (offset, value) => bytes.subarray(offset, offset + value.length / 2).equals(Buffer.from(value, 'hex'));
  switch (format) {
    case 'macho': return hex(0, 'cffaedfe');
    case 'otf': return bytes.subarray(0, 4).toString() === 'OTTO';
    case 'png': return hex(0, '89504e470d0a1a0a');
    case 'jpeg': return hex(0, 'ffd8ff');
    case 'gif': return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString());
    case 'bmp': return bytes.subarray(0, 2).toString() === 'BM';
    case 'tiff': return hex(0, '49492a00') || hex(0, '4d4d002a');
    case 'webp': return bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
    case 'heic': return bytes.subarray(4, 8).toString() === 'ftyp' && ['heic', 'heix', 'mif1'].includes(bytes.subarray(8, 12).toString());
    case 'avif': return bytes.subarray(4, 8).toString() === 'ftyp' && ['avif', 'avis'].includes(bytes.subarray(8, 12).toString());
    case 'tar-gzip': return hex(0, '1f8b08');
    default: return false;
  }
}
function checkedOrdinary(path) {
  const before = lstatSync(path);
  if (!before.isFile() || before.nlink !== 1 || realpathSync(path) !== path) throw new Error('input alias');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = s => ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'].every(k => s[k] === before[k]);
    if (!same(fstatSync(fd))) throw new Error('input changed before read');
    const bytes = readFileSync(fd);
    if (!same(fstatSync(fd)) || !same(lstatSync(path)) || realpathSync(path) !== path) throw new Error('input changed');
    return {bytes, stat: before};
  } finally { closeSync(fd); }
}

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
    && asset.source?.kind === 'approved-signed-media-rebuild'
    && ['path','bytes','sha256'].every(key => asset.source[key] === signedMediaSource[key])
    && Buffer.isBuffer(licenseBytes) && licenseBytes.length === signedMediaSource.bytes
    && createHash('sha256').update(licenseBytes).digest('hex') === signedMediaSource.sha256;
  const input = r69InputRows.get(name);
  const approvedInput = identityMatches && input && asset.format === input.format && asset.mode === input.mode
    && asset.bytes === input.bytes && asset.sha256 === input.sha256 && inputFormat(bytes, input.format)
    && asset.source?.kind === 'reviewed-build89-input'
    && ['path', 'bytes', 'sha256'].every(key => asset.source[key] === r69InputSource[key])
    && Buffer.isBuffer(licenseBytes) && licenseBytes.equals(r69Proof)
    && physical?.regular === true && physical.canonical === true && physical.nlink === 1
    && physical.mode === parseInt(input.mode, 8) && physical.evidenceValid === true;
  if (bytes.length > 8 * 1024 * 1024 && !approvedFont && !approvedMedia && !approvedInput) findings.push({path:name,rule:'large-file'});
  const classified = approvedFont || approvedMedia || approvedInput || !input && identityMatches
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
  const input = r69InputRows.get(name);
  if (input) {
    try {
      const proof = checkedOrdinary(resolve(root, r69InputSource.path)).bytes;
      const evidenceValid = proof.equals(r69Proof) && input.source.evidenceFiles.every(row => {
        const result = checkedOrdinary(resolve(root, row.path)).bytes;
        return result.length === row.bytes && createHash('sha256').update(result).digest('hex') === row.sha256;
      });
      const held = checkedOrdinary(path);
      return inspectFile(name, held.bytes, asset, proof, {regular:true, canonical:true,
        nlink:held.stat.nlink, mode:held.stat.mode & 0o7777, evidenceValid});
    } catch { return [{path:name,rule:'build89-input-path-or-evidence'}]; }
  }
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
