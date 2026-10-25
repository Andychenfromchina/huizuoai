import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { SourceMap } from 'node:module';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha = b => createHash('sha256').update(b).digest('hex');
const MAPS = {"core/packages/api/session-controller/lib/types/commands.js.map":{"sha256":"8aef1221d3d6d14c4351b6aada2b7ab49c91ea66b6cf3428c65577dcbc5b66f2","gzip":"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"},"core/packages/core/session/lib/types/surface.js.map":{"sha256":"8b9467673b127f97f000bffb8b3d6392d468f0b7ee4abf8da807e88e104fddf8","gzip":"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"}};
const producer = JSON.parse(fs.readFileSync(path.join(root, 'provenance/terminal-retry-producer.json')));
const py = fs.readFileSync(path.join(root, 'tools/apply-terminal-retry.py'), 'utf8');
const literal = name => JSON.parse(py.match(new RegExp('^'+name+' = (".*")$', 'm'))[1]);
const validation = literal('VALIDATION'), replay = literal('REPLAY');
const commands = 'core/packages/api/session-controller/lib/types/commands.js';
const surface = 'core/packages/core/session/lib/types/surface.js';
const bundled = 'core/packages/core/session/lib/index.js';
const finals = Object.fromEntries([commands,surface,bundled].map(p=>[p,fs.readFileSync(path.join(root,p),'utf8')]));
const finalHashes = {[commands]:'67bad0da6785c141ff8ecbb3b75a06b8986baf9a11bac41e8aa01e5b75a35eab',[surface]:'f91e8263d1b168d8580ec5b7b94bdb8c5ba480cb775114787d44e90900d69845',[bundled]:'aee04b93ed89f39fa95db0eaebdb728d376bba295d67bde45e253367f4ca7b15'};
const baseHashes = {[commands]:'7ebfe7c13b60cf7074f4178c54909127ebd4f92c655a799e6ceb08d109d00fae',[surface]:'297a71f75fbc0fa4f6577a93c9a393a39c9434616ab80c19ea81fb395fc8c491',[bundled]:'99b9f058589cfcb5fa50c2267d3654acb8049a599105b75dbe18632afc2696f2'};
function recover(relative) {
  const final=finals[relative]; assert.equal(sha(final),finalHashes[relative]);
  const chunks=relative===commands?[producer.helper,producer.methods+'\n']:[validation,replay,(relative===bundled?'"terminalRetry", ':"'terminalRetry', ")];
  const spans=chunks.map(text=>{assert.equal(final.split(text).length,2);return {start:final.indexOf(text),text};}).sort((a,b)=>a.start-b.start);
  let removed=0,base=final;
  for(const span of spans){span.at=span.start-removed;removed+=span.text.length;}
  for(const span of [...spans].reverse())base=base.slice(0,span.start)+base.slice(span.start+span.text.length);
  assert.equal(sha(base),baseHashes[relative]);return {base,final,spans};
}
const recovered=Object.fromEntries([commands,surface,bundled].map(p=>[p,recover(p)]));
const originalMaps=Object.fromEntries(Object.entries(MAPS).map(([p,v])=>{const b=gunzipSync(Buffer.from(v.gzip,'base64'));assert.equal(sha(b),v.sha256);return [p,b];}));
function write(base,relative,body){const p=path.join(base,relative);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body);}
function fixture() {
  const parent=process.env.DSH_MAP_FIXTURES||os.tmpdir();fs.mkdirSync(parent,{recursive:true});
  const d=fs.mkdtempSync(path.join(parent,'terminal-maps-'));
  for(const p of ['tools/finalize-terminal-runtime.mjs','tools/apply-terminal-retry.py','tools/finalize-session.mjs','provenance/terminal-retry-producer.json']){
    write(d,p,fs.readFileSync(path.join(root,p)));
  }
  for(const p of ['tools/compose-insertion-sourcemap.py','tools/compose-insertion-sourcemap.mjs']){
    if(fs.existsSync(path.join(root,p)))write(d,p,fs.readFileSync(path.join(root,p)));
  }
  for(const p of [commands,surface,bundled])write(d,p,recovered[p].base);
  for(const [p,b] of Object.entries(originalMaps))write(d,p,b);
  return d;
}
function run(d,kind) {
  const args=kind==='commands'?['tools/finalize-terminal-runtime.mjs','commands']:kind==='session'?['tools/finalize-session.mjs']:['tools/apply-terminal-retry.py','--workspace',path.join(d,'core')];
  const r=spawnSync(kind==='apply'?'python3':process.execPath,args,{cwd:d,encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.ifError(r.error);return r;
}
function ok(r){assert.equal(r.status,0,r.stderr||r.stdout);}
function effective(map,line,column) {
  const e=map.findEntry(line,column);
  if(e.generatedLine!==line||e.originalSource===undefined)return null;
  return [e.originalSource,e.originalLine,e.originalColumn,e.name??null];
}
function position(text,offset){const prefix=text.slice(0,offset),line=prefix.split('\n').length-1;return [line,prefix.length-prefix.lastIndexOf('\n')-1];}
function checkComposition(relative,body,mapBody) {
  const {base,final,spans}=recovered[relative];
  assert.equal(body,final);assert.equal(sha(body),finalHashes[relative]);
  const before=JSON.parse(originalMaps[relative+'.map']),after=JSON.parse(mapBody);
  assert.deepEqual({...after,mappings:before.mappings},before,'only mappings changes');
  const a=new SourceMap(before),b=new SourceMap(after);let line=0,col=0,inserted=0,si=0;
  for(let offset=0;offset<base.length;offset++){
    while(si<spans.length&&spans[si].at<=offset){inserted+=spans[si++].text.length;}
    const [newLine,newCol]=position(final,offset+inserted);
    if(base[offset]!=='\n')assert.deepEqual(effective(b,newLine,newCol),effective(a,line,col),'original position '+line+':'+col);
    if(base[offset]==='\n'){line++;col=0;}else col++;
  }
  for(const span of spans)for(let at=span.start;at<span.start+span.text.length;at++){
    if(final[at]==='\n')continue;
    const [l,c]=position(final,at);assert.equal(effective(b,l,c),null,'inserted code falsely attributed at '+l+':'+c);
  }
}
function snapshot(d) {
  return Object.fromEntries([commands,commands+'.map',surface,surface+'.map',bundled,'core/session-terminal-producer.json'].map(p=>[p,fs.existsSync(path.join(d,p))?fs.readFileSync(path.join(d,p)).toString('base64'):null]));
}
test('commands real producer composes original mappings around authoritative insertions',()=>{
  const d=fixture();ok(run(d,'commands'));checkComposition(commands,fs.readFileSync(path.join(d,commands),'utf8'),fs.readFileSync(path.join(d,commands+'.map'),'utf8'));
  const before=snapshot(d);assert.notEqual(run(d,'commands').status,0);assert.deepEqual(snapshot(d),before);
});
test('Session real digest consumer composes same-line and multiline insertions',()=>{
  const d=fixture();ok(run(d,'session'));checkComposition(surface,fs.readFileSync(path.join(d,surface),'utf8'),fs.readFileSync(path.join(d,surface+'.map'),'utf8'));
  assert.equal(sha(fs.readFileSync(path.join(d,bundled))),finalHashes[bundled]);
});
test('both real producers reject missing malformed wrong-identity and tampered maps before writes',async t=>{
  for(const kind of ['commands','session'])for(const fault of ['missing','malformed','wrong-identity','tamper'])await t.test(kind+' '+fault,()=>{
    const d=fixture(),p=path.join(d,(kind==='commands'?commands:surface)+'.map');
    if(fault==='missing')fs.unlinkSync(p);
    else if(fault==='malformed')fs.writeFileSync(p,'{');
    else{const x=JSON.parse(fs.readFileSync(p));if(fault==='wrong-identity')x.file='wrong.js';else x.mappings='AAAA';fs.writeFileSync(p,JSON.stringify(x));}
    const before=snapshot(d);assert.notEqual(run(d,kind).status,0,'invalid map must fail');assert.deepEqual(snapshot(d),before,'no JS/map/marker publication');
  });
});
test('Session preserves mixed-input and second-file validation before any publication',()=>{
  for(const kind of ['mixed','bad-second']){
    const d=fixture();write(d,kind==='mixed'?bundled:surface,kind==='mixed'?finals[bundled]:'bad compiler output');
    const before=snapshot(d);assert.notEqual(run(d,'apply').status,0);assert.deepEqual(snapshot(d),before);
  }
});
test('Session ALREADY_APPLIED validates corrected map and rejects stale or missing maps',()=>{
  const d=fixture();ok(run(d,'session'));const map=fs.readFileSync(path.join(d,surface+'.map'));ok(run(d,'apply'));
  assert.equal(fs.readFileSync(path.join(d,surface+'.map'),'utf8'),map.toString());
  assert.notEqual(run(d,'session').status,0,'original consumer requires APPLIED in this compiler pass');
  for(const fault of ['old','missing','tamper']){
    if(fault==='old')write(d,surface+'.map',originalMaps[surface+'.map']);
    else if(fault==='missing')fs.unlinkSync(path.join(d,surface+'.map'));
    else write(d,surface+'.map',map.toString().replace('"mappings":"','"mappings":"A'));
    const before=snapshot(d);assert.notEqual(run(d,'apply').status,0,'ALREADY_APPLIED must not bypass map validation');assert.deepEqual(snapshot(d),before);
  }
});
test('composition helper preserves UTF-16 boundaries and rejects malformed coordinates',()=>{
  const source='a😀Z\nbC\n//# sourceMappingURL=x.js.map\n';
  const map={version:3,file:'x.js',sourceRoot:'',sources:['source.ts'],names:[],mappings:'AAAA,GAAG;AACH',sourcesContent:['a😀Z\nbC']};
  const call=(changes={})=>spawnSync('python3',[path.join(root,'tools/compose-insertion-sourcemap.py')],{encoding:'utf8',input:JSON.stringify({source,map:JSON.stringify(map),insertions:[{at:1,text:'X\n𝌆Y'},{at:3,text:'Q'}],file:'x.js',...changes}),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const r=call();ok(r);const sm=new SourceMap(JSON.parse(r.stdout));
  assert.equal(effective(sm,0,1),null);assert.equal(effective(sm,1,0),null);
  assert.deepEqual(effective(sm,1,3),['source.ts',0,0,null],'astral original suffix retains identity');
  assert.equal(effective(sm,1,5),null,'same-line insertion is unmapped');
  assert.deepEqual(effective(sm,1,6),['source.ts',0,3,null]);
  assert.deepEqual(effective(sm,2,0),['source.ts',1,0,null]);
  for(const changes of [{insertions:[{at:2,text:'x'}]},{map:JSON.stringify({...map,mappings:'!AAA'})},{map:JSON.stringify({...map,mappings:'KAAA'})},{map:JSON.stringify({...map,mappings:'AA'})},{map:JSON.stringify({...map,file:'wrong.js'})}])assert.notEqual(call(changes).status,0);
});

