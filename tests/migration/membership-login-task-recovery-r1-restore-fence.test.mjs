import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,readFile,lstat,rm,writeFile,symlink,link,chmod,mkdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createMembershipRestoreFence} from '../../app/membership-session.mjs';
// Direct canonical factory entry. Requires its original SDK dependency binding.
const origin='https://bot8.ssslemon.com';
const digest=value=>createHash('sha256').update(value).digest('hex');
const password=name=>'inert-password-'+name;

async function diskFence(t) {
 // A one-file ordinary fixture, never an instantiated/registered Host profile.
 const base=await realpath(await mkdtemp(join(dirname(fileURLToPath(import.meta.url)),'membership-login-task-recovery-r1-fence-')));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const ctx={get:name=>name==='dshHomePath'?()=>base:undefined},fence=createMembershipRestoreFence(ctx,origin,base);
 return {base,ctx,fence,path:join(base,'membership-restore-state.json')};
}

test('M26 real fence factory writes only private nonsecret markers and reads exact digests',async t=>{
 const f=await diskFence(t);assert.equal(await f.fence.read(),null);await f.fence.write('blocked');
 assert.deepEqual(JSON.parse(await readFile(f.path,'utf8')),{schemaVersion:1,origin,restore:'blocked'});
 const info=await lstat(f.path);assert.equal(info.mode&0o777,0o600);assert.equal(info.nlink,1);assert.equal(info.uid,process.getuid());
 const value=digest('inert-native-record');await f.fence.write(value);assert.equal(await f.fence.read(),value);
 await assert.rejects(f.fence.write({password:password('B')}));assert.equal(await f.fence.read(),value);
});

test('M26 real fence factory rejects mismatched home and isolates another origin',async t=>{
 const f=await diskFence(t);await f.fence.write('blocked');const before=await readFile(f.path);
 await assert.rejects(createMembershipRestoreFence(f.ctx,origin,f.base+'-other').write('blocked'));
 const other=createMembershipRestoreFence(f.ctx,'http://127.0.0.1:3101',f.base);
 assert.equal(await other.read(),null);await other.write('blocked');assert.equal(await other.read(),'blocked');
 assert.deepEqual(await readFile(f.path),before);
});

for(const kind of ['symlink','hardlink','mode','parent'])test('M26 real fence factory rejects unsafe '+kind+' without replacing it',async t=>{
 const f=await diskFence(t),bytes=Buffer.from(JSON.stringify({schemaVersion:1,origin,restore:'blocked'}));
 if(kind==='parent'){
  const child=join(f.base,'writable');await mkdir(child,{mode:0o700});await chmod(child,0o777);
  const fence=createMembershipRestoreFence({get:()=>undefined},origin,child);await assert.rejects(fence.write('blocked'));return;
 }
 const target=join(f.base,'retained');await writeFile(target,bytes,{mode:0o600});
 if(kind==='symlink')await symlink(target,f.path);
 else if(kind==='hardlink')await link(target,f.path);
 else await writeFile(f.path,bytes,{mode:0o644});
 await assert.rejects(f.fence.read());await assert.rejects(f.fence.write(digest('replacement')));
 assert.deepEqual(await readFile(target),bytes);assert.deepEqual(await readFile(f.path),bytes);
});
