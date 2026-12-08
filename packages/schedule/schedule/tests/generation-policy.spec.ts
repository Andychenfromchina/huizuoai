import { expect,it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { harness,memberAdmission,taskTable } from './harness.ts'
import { scheduleVersion } from '../src/delivery-history.ts'
it('stores the generation policy for the owned daily definition and keeps ordinary reminders free of bindings', async ()=>{
  const admission=memberAdmission({ memberId:'test-owner',platformOrigin:'https://test.invalid' })
  const binding={ defaultId:'primary',profiles:[{ id:'primary',name:'第一配置',revision:'original-version',model:'test-model',endpoint:null }],roles:[] }
  let reads=0
  const h=await harness({ admission,beforeService:async (ctx)=>{ctx.on('schedule/generation-settings',async()=>{reads++;return binding})} })
  try{
    const make=(title:string,prompt:string)=>h.service.create({ title,prompt,timing:{ kind:'rrule',rrule:'DTSTART;TZID=Asia/Shanghai:20990101T190000\nRRULE:FREQ=DAILY' },target:{ kind:'session',sessionId:SessionId('test-root') } })
    const ordinary=await make('普通提醒','下班喝水')
    const generation=await make('制作计划','每天生成一条视频')
    const table=taskTable(h.ctx)
    const row=table.get(generation.id)!
    expect(row.generationBinding).toEqual({ ...binding,version:scheduleVersion(row) })
    expect(table.get(ordinary.id)!.generationBinding).toBeUndefined()
    binding.defaultId = 'changed-after-creation'
    await h.service.edit({ id:generation.id,action:'update',patch:{ prompt:'每天生成一条视频，修改片头说明' } })
    const edited = table.get(generation.id)!
    expect(edited.generationBinding).toEqual({ ...row.generationBinding,version:scheduleVersion(edited) })
    expect(edited.generationBinding?.defaultId).toBe('primary')
    expect(reads).toBe(1)
  }finally{await h.ctx.fiber.dispose()}
})
