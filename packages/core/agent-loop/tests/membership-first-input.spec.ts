import { afterEach, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import { MembershipClient, MembershipProxyClient } from '@horizon/harness-membership'
import { FileMembershipStore } from '@horizon/harness-membership/file-store'
import { createMembershipDeepSeekAdapter } from '@baishang-ai/dsh-horizon-membership-rc2'
import { createMembershipMainTurnScope } from '../../../../app/membership-main-turn.mjs'
import { createAutoRetryStep } from '../../../../app/membership-auto-retry.mjs'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

it('persists two original inputs before a refused readiness read and later sends each original request once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'two-member-sessions-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  const plugins = [LlmRuntime, SessionStore, SessionProjectionRegistry, SystemPrompt, ToolRuntime, NativeExecutor, AgentRegistry]
  for (const p of plugins) await ctx.plugin(p)
  await ctx.plugin(Persistence, { root: join(directory, 'sessions'), compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })

  const wallet = { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false }
  const account = { contractVersion:'1.0',account:{ ...wallet,freezeKind:null,effectiveStatus:'active',canLogin:true,canTopup:true,
    reason:'',state:'available',stateLabel:'',nextAction:'',supportReferenceNo:null,frozenCny:'0',freezeReason:null },
  access:{ code:'ACTIVE',canAuthorize:true,officialKeyStatus:'active',rechargeRequired:false,nextAction:'none',topupReason:null },
  key:{ status:'active',origin:'platform_proxy' },notifications:[],notification:null }
  const server = createServer((req,res) => {
    if (req.method !== 'GET' || req.url !== '/v1/harness/account-state') { res.writeHead(404).end(); return }
    res.setHeader('content-type','application/json'); res.end(JSON.stringify(account))
  })
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  const address=server.address()
  if (!address || typeof address==='string') throw Error('missing loopback port')
  const port=address.port
  const closeServer = () => new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
  await closeServer()
  cleanup.push(async () => {
    if (server.listening) {
      server.closeAllConnections()
      await closeServer()
    }
  })

  const store = new FileMembershipStore(join(directory,'membership'))
  const owner = { memberId:'synthetic-member',accessToken:'synthetic-token' }
  let refusals=0
  const posts:string[] = [], queries:string[] = [], lastFacts:{ requestId:string; origin:string; code:string | undefined }[]=[]
  const receipt = new Map<string,{ auth:string;attempt:string;event:string;adapter:string }>()
  const loopback:typeof fetch = async(input,init) => {
    const path=new URL(input instanceof Request ? input.url : input).pathname
    if(path==='/v1/harness/account-state'){
      try{return await fetch('http://127.0.0.1:' + String(port) + path,{ signal:init?.signal ?? null,redirect:'error' })}
      catch(error){if((error as Error & { cause?:{ code:string | undefined } }).cause?.code==='ECONNREFUSED')refusals++; throw error}
    }
    if(path==='/v1/harness/proxy/chat/completions'&&init?.method==='POST'){
      const id=new Headers(init.headers).get('x-deepseek-harness-session-id')!
      posts.push(id)
      const state=await store.requestStore.load(id)
      expect(state?.lifecycle).toBe('sending')
      const item={ auth:randomUUID(),attempt:randomUUID(),event:randomUUID(),adapter:randomUUID() };receipt.set(id,item)
      const content=['data: '+JSON.stringify({ choices:[{ index:0,delta:{ role:'assistant',content:'local reply' } }] }),
        'data: '+JSON.stringify({ choices:[{ index:0,delta:{},finish_reason:'stop' }] }),'data: [DONE]'].join('\n\n')+'\n\n'
      return new Response(content,{ headers:{ 'content-type':'text/event-stream','x-horizon-request-id':id,
        'x-horizon-usage-authority':'server_proxy','x-horizon-authorization-id':item.auth,'x-horizon-final-request-digest':'a'.repeat(64) } })
    }
    if(path.startsWith('/v1/harness/proxy/requests/') && (init?.method??'GET')==='GET'){
      const id=path.split('/').at(-1)!;queries.push(id)
      const state=await store.requestStore.load(id), item=receipt.get(id)
      if(!state||!item)return Response.json({ code:'REQUEST_NOT_FOUND' },{ status:404 })
      return Response.json({ contractVersion:'horizon-adapter-v1.1',memberId:owner.memberId,request_id:id,readOnly:true,
        adapter_request_id:item.adapter,authorization_id:item.auth,attempt_id:item.attempt,event_id:item.event,request_digest:state.requestDigest,final_request_digest:'a'.repeat(64),
        authorization_idempotency_key:state.authorizationIdempotencyKey,usage_idempotency_key:state.usageIdempotencyKey,status:'settled',settlement_status:'finalized',charged_minor:'0' })
    }
    throw Error('fixture denied '+path)
  }
  const options={ platformBaseUrl:'https://membership.invalid',getSession:()=>owner,getSessionGeneration:()=>1,getAccessToken:()=>owner.accessToken,
    fetch:loopback,sleep:async()=>{},requestStore:store.requestStore,usageOutbox:store.usageOutbox }
  const client=new MembershipClient({ ...options,callMode:'direct_key',directKeyProtocol:'messages' })
  const proxy=new MembershipProxyClient(new MembershipClient({ ...options,callMode:'platform_proxy' }),store.requestStore,loopback)
  const ready = Promise.withResolvers<undefined>()
  const scope = createMembershipMainTurnScope(() => owner, () => 1, undefined, undefined, {
    createStep: () => createAutoRetryStep({ client, sleep: () => ready.promise }),
  })
  ctx.effect(()=>scope.install(ctx))
  const ids=[SessionId('fixture-769af401'),SessionId('fixture-efe94b8b')]
  const provider='deepseek-official'
  const adapter=createMembershipDeepSeekAdapter({ options:()=>resolveAdapterOptions({}),resolveAuth:async()=>{throw Error('unexpected native key')},
    resolveUserId: () => getOrCreateAnonymousUserId({ env: { DSH_HOME: directory } }),
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }) }, {
    client,proxyClient:proxy,requirePlatformProxy:true,getMainTurn:scope.getMainTurn,getRequestIdentity:scope.getRequestIdentity,
    getRecoveryRequest:scope.getRecoveryRequest,onAttemptFacts(facts){
      const origin=scope.getMainTurn()?.sessionId
      if(origin && facts.requestId)lastFacts.push({ origin,requestId:facts.requestId,code:facts.code })
      scope.recordAttemptFacts(facts)
    } })
  ctx.llm.registerAdapter([provider],adapter)
  const agents=await Promise.all(ids.map(id=>ctx.agentLoop.create(id,{ provider,model:'deepseek-flash' })))
  const inputs=ids.map(id=>createUserMessage({ content:[{ type:'text',text:'original '+id }],source:{ kind:'user' } }))
  for(const [index,agent] of agents.entries())agent.followup(inputs[index]!)
  async function read(id:ReturnType<typeof SessionId>){
    const h=await ctx.sessionPersistence.open(id,'read')
    try{return (await h.read()).events}finally{await h.close()}
  }
  try{
    await expect.poll(()=>lastFacts.filter(item=>item.code==='MEMBERSHIP_API_FAILED').length,{ timeout:3500 }).toBe(2)
    expect(refusals).toBe(8);expect(posts).toEqual([])
    for(const [index,agent] of agents.entries()){
      await ctx.sessions.flush(agent.session)
      const persisted=await read(agent.session.id)
      expect(persisted.filter(e=>e.type==='user/message').map(e=>e.data.id)).toEqual([inputs[index]!.id])
      expect(persisted.some(e=>e.type==='turn/start')).toBe(true)
    }
  }finally{
    server.listen(port,'127.0.0.1');await once(server,'listening');ready.resolve(undefined)
  }
  await Promise.all(agents.map(agent=>agent.whenIdle()))
  expect(posts).toHaveLength(2);expect(new Set(posts).size).toBe(2);expect(queries.sort()).toEqual([...posts].sort())
  for(const [index,agent] of agents.entries()){
    await ctx.sessions.flush(agent.session);const events=await read(agent.session.id)
    expect(events.filter(e=>e.type==='user/message').map(e=>e.data.id)).toEqual([inputs[index]!.id])
    const same=lastFacts.filter(item=>item.origin===agent.session.id)
    expect(same).toHaveLength(2);expect(same[0]!.requestId).toBe(same[1]!.requestId);expect(posts).toContain(same[0]!.requestId)
    const id = same[0]!.requestId
    const state = await store.requestStore.load(id)
    expect(state?.proxyResult).toMatchObject({ requestId: id, attemptId: receipt.get(id)!.attempt,
      adapterRequestId: receipt.get(id)!.adapter, status: 'settled', readOnly: true })
    const phases = events.filter(e=>e.type==='request/phases')
    expect(phases).toHaveLength(2)
    expect(new Set(phases.map(e=>e.data.attemptId)).size).toBe(2)
    for (const event of phases) {
      expect(event.data.membershipPhases?.filter(row=>row.phase==='account_state').map(row=>row.requestId)).toEqual([id,id])
    }
    expect(events.filter(e=>e.type==='assistant/message')).toHaveLength(1)
    expect(events.findLast(e=>e.type==='turn/end')?.data.reason.kind).toBe('completed')
  }
},12000)
