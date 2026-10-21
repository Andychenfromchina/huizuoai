// Reused V5 migration cases; all runtime imports resolve only to this checkout.
import assert from 'node:assert/strict'
import test, {after} from 'node:test'
import {tmpdir} from 'node:os'
import {readFile,writeFile,mkdtemp,mkdir,stat,readdir,rm} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import net from 'node:net'
const {Context}=await import('../../core/vendor/cordis/lib/index.js')
const {Session,SessionId,SessionLogOffset,SessionSeq,default:SessionStore}=await import('../../core/packages/core/session/lib/index.js')
const {sessionFormatCatalog:catalog,createSessionFormatCatalogWithChildren}=await import('../../core/packages/session/session-format-catalog/lib/index.js')
const {releasedV4SessionFormatCodec:oldCodec}=await import('../../core/packages/session/session-format-v3-to-v4/lib/index.js')
const {default:Jsonl}=await import('../../core/packages/session/session-persistence-jsonl/lib/index.js')
const {generationLogPath}=await import('../../core/packages/session/session-persistence-jsonl/lib/types/format.js')
const original=JSON.parse(await readFile(new URL('./fixtures/v4-full-sequence.json',import.meta.url),'utf8'))
const root=await mkdtemp(join(tmpdir(),'huizuo-v5-migration-'))
after(()=>rm(root,{recursive:true,force:true}))
let network=0
net.Socket.prototype.connect=()=>{network++;throw Error('REAL_NETWORK_FORBIDDEN')}
globalThis.fetch=()=>{network++;throw Error('REAL_NETWORK_FORBIDDEN')}
process.on('exit',()=>assert.equal(network,0))
function strict(fixture,version=4){
 const header={...fixture.header,delegationDepth:fixture.header.delegationDepth??0}
 const head=version===4?oldCodec.encodeHeader(header,fixture.inheritedEventCount):catalog.encodeCurrentHeader(header,fixture.inheritedEventCount)
 const restore=catalog.createRestore(head,{recovery:'strict',validation:'current'})
 for(const event of fixture.events)restore.decodeRow(event)
 return restore.finish()
}
async function storage(t,fixture=original){
 const directory=await mkdtemp(join(root,'case-')),path=generationLogPath(directory,fixture.header.cwd,fixture.header.id,fixture.header.version,'none')
 await mkdir(dirname(path),{recursive:true})
 const bytes=Buffer.from([oldCodec.encodeHeader({...fixture.header,delegationDepth:fixture.header.delegationDepth??0},fixture.inheritedEventCount),...fixture.events].map(x=>JSON.stringify(x)).join('\n')+'\n')
 await writeFile(path,bytes);const inode=(await stat(path)).ino
 const ctx=new Context();await ctx.plugin(Jsonl,{root:directory,compression:'none'})
 t.after(()=>ctx.fiber.dispose())
 return {ctx,path,directory,bytes,inode,newPath:generationLogPath(directory,fixture.header.cwd,fixture.header.id,5,'none')}
}
test('strict old-to-new preserves owner, full trace facts, event bytes and absent-owner semantics',()=>{
 assert.equal(catalog.currentVersion,5)
 const result=strict(original)
 assert.equal(result.header.version,5);assert.deepEqual(result.header.accountOwner,original.header.accountOwner)
 assert.deepEqual(result.events,original.events);assert.equal(result.inheritedEventCount,original.inheritedEventCount)
 const missing=structuredClone(original);delete missing.header.accountOwner
 assert.equal(strict(missing).header.accountOwner,undefined)
 assert.deepEqual(strict(original),strict(original))
})
test('actual JSONL read migrates in memory; write publishes verified generation before append with immutable source',async t=>{
 const h=await storage(t)
 let handle=await h.ctx.sessionPersistence.open(original.header.id,'read')
 assert.equal(handle.header.version,5)
 assert.deepEqual((await handle.read(0,Number.MAX_SAFE_INTEGER)).events,original.events)
 await handle.close()
 await assert.rejects(stat(h.newPath),/ENOENT/)
 assert.deepEqual(await readFile(h.path),h.bytes);assert.equal((await stat(h.path)).ino,h.inode)
 handle=await h.ctx.sessionPersistence.open(original.header.id,'write')
 const successor=await readFile(h.newPath,'utf8')
 assert.equal(JSON.parse(successor.split('\n')[0]).version,5)
 assert.deepEqual((await handle.read(0,Number.MAX_SAFE_INTEGER)).events,original.events)
 const n=original.events.length
 await handle.append([{type:'turn/start',seq:n,time:1,data:{turn:2}},{type:'turn/end',seq:n+1,time:2,data:{turn:2,reason:{kind:'completed'}}}])
 await handle.close()
 assert.deepEqual(await readFile(h.path),h.bytes);assert.equal((await stat(h.path)).ino,h.inode)
 // The released V4 decoder must reject the V5 physical header; no old App is launched.
 assert.throws(()=>oldCodec.decodeHeader(JSON.parse(successor.split('\n')[0])),/expected format v4 physical header/)
 assert.deepEqual(await readFile(h.path),h.bytes)
})
test('strict malformed headers, wrong native references and unknown required records refuse',()=>{
 for(const mutate of [
 f=>f.header.accountOwner.accessToken='secret',
 f=>f.events.find(e=>e.type==='request/phases').data.attemptId='wrong',
 f=>f.events.push({type:'future/required',seq:f.events.length,time:1,data:{}}),
 f=>f.events.find(e=>e.type==='assistant/attempt').data.requestTrace.raw='secret',
 ]){
  const fixture=structuredClone(original);mutate(fixture);assert.throws(()=>strict(fixture))
 }
})
test('failed migration publishes no partial successor and leaves source inode and bytes unchanged',async t=>{
 const fixture=structuredClone(original);fixture.events.find(e=>e.type==='request/phases').data.attemptSeq=999
 const h=await storage(t,fixture)
 await assert.rejects(h.ctx.sessionPersistence.open(fixture.header.id,'write'))
 await assert.rejects(stat(h.newPath),/ENOENT/)
 assert.deepEqual(await readFile(h.path),h.bytes);assert.equal((await stat(h.path)).ino,h.inode)
})
test('independent artifacts migrate concurrently; generation selection refuses unsupported newest without fallback',async t=>{
 const h1=await storage(t),h2=await storage(t)
 const handles=await Promise.all([h1,h2].map(h=>h.ctx.sessionPersistence.open(original.header.id,'write')))
 for(const handle of handles){assert.equal(handle.header.version,5);await handle.close()}
 const higher=generationLogPath(h1.directory,original.header.cwd,original.header.id,6,'none')
 await writeFile(higher,JSON.stringify({...original.header,version:6})+'\n')
 await assert.rejects(h1.ctx.sessionPersistence.open(original.header.id,'read'))
 await assert.rejects(h1.ctx.sessionPersistence.open(original.header.id,'write'))
 assert.deepEqual(await readFile(h1.path),h1.bytes)
})
test('actual Session fork and all exclusive prefix cuts preserve original phase references',async t=>{
 const artifact=strict(original),session=Session.fromRestore(SessionId(artifact.header.id),artifact.events,artifact.header,SessionLogOffset(0),'detached')
 const ctx=new Context();await ctx.plugin(SessionStore);t.after(()=>ctx.fiber.dispose())
 const parent=ctx.sessions.create(session.id,{seed:artifact.events,meta:artifact.header})
 const boundary=artifact.events.find(e=>e.type==='request/phases').seq
 const child=ctx.sessions.fork(parent,SessionSeq(boundary),SessionId('v5-child'))
 const fork={header:{...child.header,version:4},inheritedEventCount:child.inheritedEventCount,events:child.snapshotEvents()}
 const migrated=strict(fork)
 assert.deepEqual(migrated.events,fork.events);assert.equal(migrated.inheritedEventCount,boundary+1)
 for(const diag of migrated.events.filter(e=>e.type==='request/phases')){
  const source=migrated.events[diag.data.attemptSeq]
  assert.equal(diag.data.sessionId,source.data.requestTrace.sessionId);assert.notEqual(diag.data.sessionId,child.id)
 }
 const h=await storage(t);const handle=await h.ctx.sessionPersistence.open(original.header.id,'read')
 for(let n=0;n<=original.events.length;n++){
  const {events}=await handle.read(0,n);assert.deepEqual(events,original.events.slice(0,n))
 }
 await handle.close()
})
test('every historical adjacent chain preserves empty and nonempty inherited cuts through V5',async()=>{
 for(const version of [0,1,2,3])for(const cut of [0,1]){
  const header={type:'session',version,id:'seed-chain-'+version+'-'+cut,createdAt:1,parentSession:'parent',delegationDepth:0,...version<2?{seedLength:cut}:{isSeeded:true}}
  const restore=createSessionFormatCatalogWithChildren([]).createRestore(header,{recovery:'strict',validation:'current'})
  if(cut)restore.decodeRow({type:'feedback/record',seq:0,time:1,data:{text:'inherited'}})
  if(version>=2)restore.decodeRow({type:'session/end-seed',seq:cut,time:1,data:{inherited:true}})
  const artifact=restore.finish()
  assert.equal(artifact.header.version,5);assert.equal(artifact.inheritedEventCount,cut)
  assert.deepEqual(artifact.events.at(-1),{type:'session/end-seed',seq:cut,time:1,data:{inherited:true}})
 }
})
test('V5 scopes delivery watermarks to their generation and retains unknown ignorable payloads',()=>{
 const make=(version,changes={})=>{
  const f=structuredClone(original);f.header.version=5
  f.events.push({type:'session-log-deepseek/delivery-accepted',seq:f.events.length,time:1,ignorable:true,data:{sessionId:f.header.id,sessionFormatVersion:version,throughSeq:f.events.length-1,...changes}})
  return f
 }
 for(const version of [0,4,5]){const f=make(version);assert.deepEqual(strict(f,5).events,f.events)}
 for(const changes of [{throughSeq:999},{sessionId:'other'},{sessionFormatVersion:-1},{sessionFormatVersion:null}])assert.throws(()=>strict(make(5,changes),5))
 const old=make(4,{throughSeq:999,sessionId:'old-parent'});assert.deepEqual(strict(old,5).events,old.events)
 const extra=structuredClone(original);extra.events.push({type:'future/optional',ignorable:true,seq:extra.events.length,time:1,data:{opaque:{value:3}}})
 assert.deepEqual(strict(extra).events,extra.events)
})
test('same artifact admits only one concurrent writer and rejects aborted publication without source mutation',async t=>{
 const h=await storage(t)
 const results=await Promise.allSettled([h.ctx.sessionPersistence.open(original.header.id,'write'),h.ctx.sessionPersistence.open(original.header.id,'write')])
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1)
 for(const r of results)if(r.status==='fulfilled')await r.value.close()
 assert.deepEqual(await readFile(h.path),h.bytes);assert.equal((await stat(h.path)).ino,h.inode)
 const failed=await storage(t),abort=new AbortController();abort.abort()
 await assert.rejects(failed.ctx.sessionPersistence.open(original.header.id,'write',{signal:abort.signal}))
 await assert.rejects(stat(failed.newPath),/ENOENT/)
 assert.deepEqual(await readFile(failed.path),failed.bytes);assert.equal((await stat(failed.path)).ino,failed.inode)
 for(const f of [h,failed])assert.equal((await readdir(dirname(f.path))).filter(n=>n.includes('tmp')||n.includes('partial')).length,0)
})
test('source-active V4 watermarks are validated before becoming V5 history, including inherited foreign markers',async t=>{
 const make=changes=>{
  const f=structuredClone(original)
  f.events.push({type:'session-log-deepseek/delivery-accepted',seq:f.events.length,time:1,ignorable:true,data:{sessionId:f.header.id,sessionFormatVersion:4,throughSeq:f.events.length-1,...changes}})
  return f
 }
 const good=make({});assert.deepEqual(strict(good).events,good.events)
 for(const change of [{throughSeq:999},{sessionId:'foreign'},{sessionId:''},{sessionFormatVersion:null},{sessionFormatVersion:5}]){
  const bad=make(change);assert.throws(()=>strict(bad))
  const h=await storage(t,bad);await assert.rejects(h.ctx.sessionPersistence.open(bad.header.id,'write'))
  await assert.rejects(stat(h.newPath),/ENOENT/);assert.deepEqual(await readFile(h.path),h.bytes);assert.equal((await stat(h.path)).ino,h.inode)
 }
 const ctx=new Context();await ctx.plugin(SessionStore);t.after(()=>ctx.fiber.dispose())
 const parent=ctx.sessions.create(SessionId(good.header.id),{seed:good.events,meta:{...good.header,version:5}})
 const child=ctx.sessions.fork(parent,SessionSeq(good.events.length-1),SessionId('delivery-child'))
 const inherited={header:{...child.header,version:4},inheritedEventCount:child.inheritedEventCount,events:child.snapshotEvents()}
 assert.deepEqual(strict(inherited).events,inherited.events)
 const own=structuredClone(inherited);own.events.push({...good.events.at(-1),seq:own.events.length})
 assert.throws(()=>strict(own),/wrong Session/)
})

