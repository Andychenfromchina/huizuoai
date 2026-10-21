import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const text=readFileSync(new URL('../../core/packages/client/ui-chat/lib/client.js',import.meta.url),'utf8');
const start=text.indexOf('//#region lib/types/client/chat/membership-failure.js');
const end=text.indexOf('//#endregion',start);assert(start>0&&end>start);
const format=vm.runInNewContext(text.slice(start,end)+'\n;membershipFailureMessage');
const t=key=>key;
const api=(code,operation,kind='transport',http='none',media='unknown',stage='before_provider')=>`${code} [sdk.local_api;operation=${operation};kind=${kind};http=${http};media=${media};stage=${stage};code=${code}]`;
test('raw first-chat rebind denial has actionable account guidance',()=>{const r=format('OFFICIAL_KEY_REBIND_REQUIRED',t);assert.match(r,/keyOpening/);assert.doesNotMatch(r,/login|transport|retry/);});
test('HTTP rebind denial preserves the original operation and stage',()=>{const r=format(api('OFFICIAL_KEY_REBIND_REQUIRED','authorize','http','409','json'),t);assert.match(r,/keyOpening/);assert.match(r,/operation.authorize/);assert.match(r,/stage.before_provider/);assert.match(r,/409/);});
test('forged suffixes and oversized binding errors never expose arbitrary text',()=>{for(const s of ['OFFICIAL_KEY_REBIND_REQUIRED secret='+ 'x'.repeat(1500),'OFFICIAL_KEY_REBIND_REQUIRED unexpected private value',api('OFFICIAL_KEY_REBIND_REQUIRED','usage','http','409','json')]){const r=format(s,t);assert.equal(r,'message.membership.unknown');}});
for(const operation of ['authorize','key','account_state']) test('transport presentation keeps '+operation+' and never claims a provider result',()=>{
 const stage=operation==='account_state'?'read':'before_provider';
 const r=format(api('MEMBERSHIP_API_FAILED',operation,'transport','none','unknown',stage),t);
 assert.match(r,/membership.transport/);assert(r.includes('operation.'+operation));assert(r.includes('stage.'+stage));assert.doesNotMatch(r,/HTTP|providerRate|keyOpening/);
});
test('session changes and cancellation remain distinct from transport',()=>{
 assert.match(format('MEMBERSHIP_SESSION_CHANGED',t),/membership.changed/);
 assert.match(format('MEMBERSHIP_REQUEST_ABORTED',t),/membership.cancelled/);
});
test('zero-hold balance, policy, imported-key and provider rate limits remain distinct',()=>{
 for(const [code,key] of [['INSUFFICIENT_MEMBER_BALANCE','balance'],['BILLING_POLICY_MISMATCH','policy'],['IMPORTED_OFFICIAL_KEY_NOT_EXPORTABLE','keyNotExportable'],['PROXY_UPSTREAM_RATE_LIMITED','providerRateLimited']]) assert(format(code,t).includes('membership.'+key));
});
