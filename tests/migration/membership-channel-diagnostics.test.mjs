// Scoped offline stability regression; historical CPU/login symptoms and installed operation outcomes remain separate.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, Readable, Writable } from 'node:stream';
import { relayNativeMembershipChannel } from '../../app/membership-native-channel.mjs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const turn = () => new Promise(resolve => setImmediate(resolve));
const line = value => Buffer.from(JSON.stringify(value) + '\n');
const ALLOWED = /^(reason|stage|completed|sinceLastMs|op|id|elapsedMs|requestWrittenMs|nativeReplyMs|queued|timerLagMs)=[a-z0-9-]+$/;

function rig({ holdNativeWrite = false, holdHostWrite = false, reopen } = {}) {
  const toHost = [], toNative = [], reports = [], hostWrites = [];
  let clock = 1000;
  const host = new Duplex({ read() {}, write(chunk, _encoding, done) { toHost.push(String(chunk)); if (!holdHostWrite) done(); else hostWrites.push(done); } });
  const nativeInput = new Readable({ read() {} });
  const nativeOutput = new Writable({ write(chunk, _encoding, done) { toNative.push(String(chunk)); if (!holdNativeWrite) done(); } });
  const relay = relayNativeMembershipChannel({ host, nativeInput, nativeOutput, reopen, onUnavailable: details => reports.push(details), now: () => clock });
  return { host, nativeInput, nativeOutput, relay, toHost, toNative, reports, hostWrites, advance: ms => { clock += ms; } };
}
function assertSafe(details, ...secrets) {
  for (const token of details.split(' ')) assert.match(token, ALLOWED, token);
  for (const secret of secrets) assert.equal(details.includes(secret), false, 'frame content must never leave the relay');
}

test('a completed exchange reports nothing and is counted', async () => {
  const r = rig();
  r.host.push(line({ id: 1, request: { op: 'read' } })); await turn();
  assert.equal(r.toNative.length, 1);
  r.advance(40); r.nativeInput.push(line({ id: 1, reply: { exitCode: 0, stdout: 'SECRET-REPLY' } })); await turn();
  assert.equal(r.toHost.length, 1);
  assert.deepEqual(r.reports, []);
  r.host.push(Buffer.from('not json\n')); await turn();
  assert.equal(r.reports.length, 1);
  assert.match(r.reports[0], /^reason=host stage=idle completed=1 sinceLastMs=0$/);
});

test('origin-scoped membership reads and writes cross the relay unchanged', async () => {
  const r = rig();
  try {
    const requests = [
      { op: 'read', origin: 'http://127.0.0.1:3101' },
      { op: 'cas', origin: 'http://127.0.0.1:3101', expectedBase64: null, nextBase64: 'U0VDUkVULU5FVw==' },
    ];
    for (const [index, request] of requests.entries()) {
      const id = index + 1;
      r.host.push(line({ id, request })); await turn();
      assert.equal(r.toNative[index], line({ event: 'membership-store', id, request }).toString());
      r.nativeInput.push(line({ id, reply: { exitCode: 0, stdout: 'CONTROLLED-REPLY' } })); await turn();
    }
    assert.equal(r.toHost.length, 2);
    assert.deepEqual(r.reports, []);
  } finally { r.relay.close(); }
});

test('deadline while the native helper has not replied: stage native-reply', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig();
    r.host.push(line({ id: 7, request: { op: 'cas', expectedBase64: 'U0VDUkVULU9MRA==', nextBase64: 'U0VDUkVULU5FVw==' } })); await turn();
    r.advance(60000); mock.timers.tick(60000); await turn();
    assert.equal(r.reports.length, 1);
    assert.match(r.reports[0], /^reason=deadline stage=native-reply completed=0 sinceLastMs=- op=cas id=7 elapsedMs=60000 requestWrittenMs=0 nativeReplyMs=- queued=0 timerLagMs=0$/);
    assertSafe(r.reports[0], 'U0VDUkVULU9MRA==', 'U0VDUkVULU5FVw==');
    assert.equal(r.host.destroyed, true, 'the Host is still stopped');
  } finally { mock.timers.reset(); }
});

test('deadline before the Host write callback: stage host-write', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig({ holdHostWrite: true });
    r.host.push(line({ id: 3, request: { op: 'read' } })); await turn();
    r.advance(25); r.nativeInput.push(line({ id: 3, reply: { exitCode: 0, stdout: 'SECRET-REPLY' } })); await turn();
    r.advance(59975); mock.timers.tick(60000); await turn();
    assert.equal(r.reports.length, 1);
    assert.match(r.reports[0], /stage=host-write .*op=read id=3 .*nativeReplyMs=25 /);
    assertSafe(r.reports[0], 'SECRET-REPLY');
  } finally { mock.timers.reset(); }
});

test('PLAN operation diagnostics retain the dedicated class and omit owner and intent', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig(), memberId = 'private-plan-owner', intentId = 'a'.repeat(32), keySha256 = 'b'.repeat(64);
    r.host.push(line({ id: 8, request: { op: 'publish-plan', action: 'status',
      accountOwner: { platformOrigin: 'https://bot8.ssslemon.com', memberId }, intentId, keySha256 } })); await turn();
    assert.equal(r.toNative.length, 1);
    r.advance(60000); mock.timers.tick(60000); await turn();
    assert.match(r.reports[0], /op=publish-plan id=8 /);
    assertSafe(r.reports[0], memberId, intentId, keySha256);
  } finally { mock.timers.reset(); }
});

test('deadline before the request write callback: stage request-write', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig({ holdNativeWrite: true });
    r.host.push(line({ id: 2, request: { op: 'read' } })); await turn();
    r.advance(60000); mock.timers.tick(60000); await turn();
    assert.match(r.reports[0], /^reason=deadline stage=request-write .*requestWrittenMs=- nativeReplyMs=- /);
  } finally { mock.timers.reset(); }
});

test('a late callback reports observed delay without diagnosing its cause', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig();
    r.host.push(line({ id: 4, request: { op: 'read' } })); await turn();
    r.advance(95000); mock.timers.tick(60000); await turn();
    assert.match(r.reports[0], /elapsedMs=95000 .*timerLagMs=35000$/);
  } finally { mock.timers.reset(); }
});

test('native exit and explicit close keep their old behaviour', async () => {
  const r = rig();
  r.host.push(line({ id: 1, request: { op: 'read' } })); await turn();
  r.nativeInput.push(null); await turn();
  assert.equal(r.reports.length, 1);
  assert.match(r.reports[0], /^reason=native-input stage=native-reply /);
  const quiet = rig();
  quiet.relay.close(); await turn();
  assert.deepEqual(quiet.reports, [], 'an explicit close reports nothing');
  assert.equal(quiet.host.destroyed, true);
});

test('original relay protocol forwards exact bytes or closes once in eleven scenarios',async t=>{
 for(const mode of ['normal','credential','queued','wrong-id','replay','garbage','host-end','native-end','output-end','post-close','oversized'])await t.test(mode,async()=>{
  const r=rig({holdHostWrite:mode==='queued'});try{
   const request={id:1,request:mode==='credential'?{op:'credential',action:'capabilities'}:{op:'read'}};
   if(mode==='post-close'){r.relay.close();r.host.push(line(request));await turn();assert.deepEqual(r.toNative,[]);assert.deepEqual(r.reports,[]);return;}
   r.host.push(line(request));await turn();assert.deepEqual(r.toNative,[line({event:'membership-store',...request}).toString()]);
   const reply={id:1,reply:{exitCode:0,stdout:'CONTROLLED-REPLY'}};
   if(['normal','credential','queued','replay'].includes(mode)){
    r.nativeInput.push(line(reply));await turn();assert.deepEqual(r.toHost,[line(reply).toString()]);
    if(mode==='queued'){
     const next={id:2,request:{op:'read'}};r.host.push(line(next));await turn();assert.equal(r.toNative.length,1);
     r.hostWrites.shift()();await turn();assert.deepEqual(r.toNative,[line({event:'membership-store',...request}).toString(),line({event:'membership-store',...next}).toString()]);
    }else if(mode==='replay')r.host.push(line(request));
   }else if(mode==='wrong-id')r.nativeInput.push(line({...reply,id:2}));
   else if(mode==='garbage')r.host.push(Buffer.from('broken\n'));
   else if(mode==='host-end')r.host.push(null);
   else if(mode==='native-end')r.nativeInput.push(null);
   else if(mode==='output-end')r.nativeOutput.end();
   else if(mode==='oversized')r.host.push(Buffer.alloc(196609,65));
   await turn();const bad=!['normal','credential','queued'].includes(mode);
   assert.equal(r.reports.length,bad?1:0);assert.equal(r.host.destroyed,bad);
   if(bad){r.relay.close();await turn();assert.equal(r.reports.length,1);}
  }finally{r.relay.close();}
 });
});

test('source and normal main consumer log only the fixed diagnostic vocabulary',async t=>{
 // Test-only parser: pinned offline TypeScript 6.0.3 bytes, never a product runtime.
 const require=createRequire(import.meta.url),ts=require('typescript');
 for(const path of ['apps/desktop/src/host-process.ts','apps/desktop/lib/main.js'])await t.test(path,()=>{
  const source=readFileSync(new URL('../../'+path,import.meta.url),'utf8'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);let method;
  const walk=node=>{if(ts.isMethodDeclaration(node)&&node.name?.getText(tree)==='membershipUnavailable')method=node;ts.forEachChild(node,walk);};walk(tree);assert.ok(method);
  const code=ts.transpileModule('export class Consumer {'+method.getText(tree)+'}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};new Function('exports',code)(exports);
  const base='desktop membership: secure storage channel was lost',valid='reason=deadline stage=native-reply completed=0 sinceLastMs=- op=cas id=7 elapsedMs=60000 requestWrittenMs=0 nativeReplyMs=- queued=0 timerLagMs=0';
  const run=details=>{const c=new exports.Consumer(),effects=[];c.fail=e=>effects.push(e.message);c.child={kill:s=>effects.push(s)};c.membershipRelay={close:()=>effects.push('close')};c.native={stdin:{end:()=>effects.push('end')}};c.membershipUnavailable(details);assert.deepEqual(effects.slice(1),['SIGTERM','close','end']);return effects[0];};
  assert.equal(run(valid),base+' ('+valid+')');assert.equal(run('reason=host stage=idle completed=1 sinceLastMs=0'),base+' (reason=host stage=idle completed=1 sinceLastMs=0)');
  if(path.endsWith('.ts')){const plan=valid.replace('op=cas','op=publish-plan');assert.equal(run(plan),base+' ('+plan+')');assert.equal(run(plan+' intentId='+ 'a'.repeat(32)),base);}
  for(const invalid of [undefined,'','secret=YWJj',valid+' key=SECRET',valid+' reason=host',valid.replace('op=cas','op=SECRET'),valid.replace('reason=deadline','reason=SECRET'),valid.replace('stage=native-reply','stage=SECRET'),valid.replace('id=7','id=0'),valid.replace('id=7','id=9007199254740992'),valid.replace('queued=0','queued=2'),valid.replace('elapsedMs=60000','elapsedMs=-'),valid.replace('elapsedMs=60000','elapsedMs=00012'),valid.replace('elapsedMs=60000','elapsedMs=secret'),valid.replace(' timerLagMs=0',''),valid.replace('reason=deadline','reason=host'),valid+'\nSECRET','x'.repeat(401)])assert.equal(run(invalid),base,'invalid diagnostic must be entirely omitted');
 });
});

test('loss of the signed helper leaves the original Host alive and routes its next read to a new helper', async () => {
  const restored = new Readable({ read() {} });
  const sent = [];
  const output = new Writable({ write(chunk, _, done) { sent.push(JSON.parse(String(chunk))); done(); } });
  let opened = 0;
  const r = rig({ reopen: async () => { opened++; return { nativeInput: restored, nativeOutput: output }; } });
  try {
    r.host.push(line({ id: 1, request: { op: 'cas', expectedBase64: null, nextBase64: 'abc' } }));
    await turn();
    r.nativeInput.push(null);
    await turn();
    assert.equal(r.host.destroyed, false);
    assert.deepEqual(r.toHost.map(JSON.parse), [{ id: 1, error: 'MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE' }]);
    assert.equal(opened, 0);
    r.host.push(line({ id: 2, request: { op: 'read' } }));
    await turn();
    assert.equal(opened, 1);
    assert.deepEqual(sent, [{ event: 'membership-store', id: 2, request: { op: 'read' } }]);
    restored.push(line({ id: 2, reply: { exitCode: 0, stdout: 'original-record' } }));
    await turn();
    assert.equal(JSON.parse(r.toHost[1]).reply.stdout, 'original-record');
  } finally { r.relay.close(); }
});
