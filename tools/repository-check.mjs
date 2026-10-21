import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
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
export function inspectFile(name, bytes, asset) {
  const findings = [];
  if (/(^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|cookies\.txt)$|\.(?:p12|pfx|key|pem|db(?:-wal|-shm)?|sqlite(?:3|-wal|-shm)?|jsonl)$/i.test(name))
    findings.push({path:name,rule:'forbidden-file'});
  if (bytes.length > 8 * 1024 * 1024) findings.push({path:name,rule:'large-file'});
  const classified = asset?.path === name && asset.bytes === bytes.length
    && asset.sha256 === createHash('sha256').update(bytes).digest('hex')
    && ((asset.format === 'png' && name.endsWith('.png') && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
      || (asset.format === 'icns' && name.endsWith('.icns') && bytes.subarray(0, 4).toString() === 'icns')
      || (asset.format === 'ico' && name.endsWith('.ico') && bytes.length >= 6
        && bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) && bytes.readUInt16LE(4) > 0)
      || (asset.format === 'woff2' && name.endsWith('.woff2') && bytes.subarray(0, 4).toString() === 'wOF2'));
  if (bytes.includes(0) && !classified) findings.push({path:name,rule:'unclassified-binary'});
  const text=bytes.toString('utf8');
  for (const [rule, pattern] of patterns) {
    pattern.lastIndex=0;
    for (const m of text.matchAll(pattern)) findings.push({path:name,rule,line:text.slice(0,m.index).split('\n').length});
  }
  return findings;
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const names=[...new Set(execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean))].sort();
  const { assets } = JSON.parse(readFileSync(new URL('../provenance/static-assets.json', import.meta.url), 'utf8'));
  if (!Array.isArray(assets) || new Set(assets.map(row => row.path)).size !== assets.length) throw new Error('Invalid static asset inventory');
  const assetsByPath = new Map(assets.map(row => [row.path, row]));
  const findings=[];
  for(const name of names) {
    if(lstatSync(name).isSymbolicLink()) findings.push({path:name,rule:'symlink-requires-review'});
    else findings.push(...inspectFile(name,readFileSync(name),assetsByPath.get(name)));
  }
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
