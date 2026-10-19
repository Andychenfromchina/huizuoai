import { resolve } from 'node:path';
import { treeSha256 } from './gate-harness/lib/report.mjs';
const expected='22f2b86b039010dd1e277b247d4a254746537b4542427dee61e1d82a4b342077';
if(!process.argv[2]) throw new Error('Fixed Resources directory required');
const actual=await treeSha256(resolve(process.argv[2]));
console.log(JSON.stringify({kind:'existing-baseline-verification-not-rebuild',expected,...actual,match:actual.sha256===expected},null,2));
if(actual.sha256!==expected) process.exitCode=1;
