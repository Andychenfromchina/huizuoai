#!/usr/bin/env node
// R71 gates: run every gate file and print one row per gate (PASS, FAIL or NOT_RUN), then write r71-gates.json.
// A gate passes only when all its tests pass; a skipped or todo test makes it NOT_RUN, never PASS.
// usage: node tests/gates/r71/run.mjs [--out r71-gates.json] [gate-file …]
import {run} from 'node:test';
import {readdirSync,writeFileSync} from 'node:fs';
import {join,dirname,basename,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const args=process.argv.slice(2),outAt=args.indexOf('--out'),out=outAt>=0?args.splice(outAt,2)[1]:'r71-gates.json';
const files=(args.length?args.map(f=>resolve(f)):readdirSync(here).filter(f=>/^g-.*\.test\.mjs$/.test(f)).sort().map(f=>join(here,f)));
const ID=f=>'G-'+basename(f).replace(/^g-/,'').replace(/\.test\.mjs$/,'').split('-')[0].toUpperCase();
const rows=new Map(files.map(f=>[f,{gate:ID(f),file:basename(f),pass:0,fail:0,skip:0,failures:[]}]));
const stream=run({files,concurrency:4,timeout:120000});
stream.on('test:pass',e=>{const r=rows.get(e.file);if(!r||e.details?.type==='suite')return;if(e.skip||e.todo)r.skip++;else if(e.nesting===0)r.pass++;});
stream.on('test:fail',e=>{const r=rows.get(e.file);if(!r||e.nesting!==0)return;r.fail++;r.failures.push({test:e.name,error:String(e.details?.error?.cause?.message??e.details?.error?.message??'').split('\n')[0].slice(0,300)});});
stream.on('test:diagnostic',()=>{});
for await(const _ of stream);
const verdict=r=>r.fail?'FAIL':r.skip||!r.pass?'NOT_RUN':'PASS';
const table=[...rows.values()].map(r=>({...r,verdict:verdict(r)}));
for(const r of table){
  console.log(`${r.verdict.padEnd(8)} ${r.gate.padEnd(8)} ${r.file.padEnd(36)} pass ${r.pass}  fail ${r.fail}  skip ${r.skip}`);
  for(const f of r.failures)console.log(`         - ${f.test}: ${f.error}`);
}
writeFileSync(out,JSON.stringify({schema:'huizuo-r71-gates.v1',ranAt:new Date().toISOString(),node:process.version,gates:table},null,2));
process.exitCode=table.every(r=>r.verdict==='PASS')?0:1;
