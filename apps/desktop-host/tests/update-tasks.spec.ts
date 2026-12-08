import { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { captureDesktopArkActivity, hasDesktopActiveTasks, installDesktopUpdateTaskControl } from '../src/update-tasks.ts'
import type { DesktopUpdateTaskControl, OriginalResumeCause } from '../src/update-tasks.ts'

/** Flush the microtask queue and the macrotask turn so fire-and-forget observations settle. */
async function flush(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve))
}

interface ResumeCall { cause: OriginalResumeCause }

/** Typed HTTP boundary doubles; no listener is invoked and no socket is opened. */
function httpExchange() {
  const request = Object.create(IncomingMessage.prototype) as IncomingMessage
  const response = Object.create(ServerResponse.prototype) as ServerResponse
  const state = { status: 0, ended: false }
  response.writeHead = ((code: number) => { state.status = code; return response })
  response.end = (() => { state.ended = true; return response }) as ServerResponse['end']
  return { request, response, state }
}

let ctx: Context

beforeEach(() => { ctx = new Context() })
afterEach(async () => { await ctx.fiber.dispose() })

function provideIdleTaskServices(): void {
  ctx.provide('agents', { list: () => [] } as never)
  ctx.provide('jobs', { list: () => [] } as never)
}

function provideArkActivity(active: () => boolean): void {
  ctx.provide('arkGenerationResume', { hasActiveWork: active })
}

/** A resumable service double recording the causes it is asked to restore. */
function provideResumeService(calls: ResumeCall[], impl?: (call: ResumeCall) => Promise<void>): void {
  ctx.provide('videoSettingsBindings', {
    async resumeOriginalRuns(options: { cause: OriginalResumeCause }) {
      calls.push({ cause: options.cause })
      await impl?.({ cause: options.cause })
    },
  })
}

function installIdleControl(): DesktopUpdateTaskControl {
  provideIdleTaskServices()
  provideArkActivity(() => false)
  return installDesktopUpdateTaskControl(ctx)
}

describe('captureDesktopArkActivity', () => {
  it('cannot prove idle while the activity service is missing', () => {
    const activity = captureDesktopArkActivity(ctx)
    expect(() => activity()).toThrow('desktop: generation activity unavailable')
  })

  it('reports the captured service answer each time it is asked', () => {
    let active = false
    provideArkActivity(() => active)
    const activity = captureDesktopArkActivity(ctx)
    expect(activity()).toBe(false)
    active = true
    expect(activity()).toBe(true)
  })

  it('rejects a non-boolean answer as a changed observation channel', () => {
    const service = { hasActiveWork: () => false }
    ctx.provide('arkGenerationResume', service)
    Object.defineProperty(service, 'hasActiveWork', { value: () => 'busy' })
    const activity = captureDesktopArkActivity(ctx)
    expect(() => activity()).toThrow('desktop: generation activity changed')
  })

  it('rejects a service value replaced after capture', () => {
    provideArkActivity(() => false)
    const activity = captureDesktopArkActivity(ctx)
    expect(activity()).toBe(false)
    ctx.set('arkGenerationResume', { hasActiveWork: () => false })
    expect(() => activity()).toThrow('desktop: generation activity changed')
  })
})

describe('hasDesktopActiveTasks', () => {
  const jobs = { list: () => [] }
  it('stays false for idle agents and no jobs', () => {
    expect(hasDesktopActiveTasks([], jobs as never)).toBe(false)
    expect(hasDesktopActiveTasks([{ status: 'idle', inbox: { nextTurn: [], nextStep: [] } }] as never, jobs as never)).toBe(false)
  })
  it('counts a running agent', () => {
    expect(hasDesktopActiveTasks([{ status: 'running', inbox: { nextTurn: [], nextStep: [] } }] as never, jobs as never)).toBe(true)
  })
})

describe('installDesktopUpdateTaskControl admission', () => {
  it('passes an unlocked request through to the next listener', async () => {
    installIdleControl()
    let reached = false
    const { request, response } = httpExchange()
    await ctx.waterfall('connection/request', request, response, async () => { reached = true })
    expect(reached).toBe(true)
  })

  it('refuses a new request with 503 while locked', async () => {
    const control = installIdleControl()
    expect(await control('lock')).toBe(false)
    let reached = false
    const { request, response, state } = httpExchange()
    await ctx.waterfall('connection/request', request, response, async () => { reached = true })
    expect({ status: state.status, ended: state.ended, reached }).toEqual({ status: 503, ended: true, reached: false })
  })

  it('removes the admission listener once the owning Host context is disposed', async () => {
    const own = new Context()
    own.provide('agents', { list: () => [] } as never)
    own.provide('jobs', { list: () => [] } as never)
    own.provide('arkGenerationResume', { hasActiveWork: () => false })
    installDesktopUpdateTaskControl(own)
    await own.fiber.dispose()
    // Disposal removes the request listener; nothing left to refuse the request.
    let reached = false
    const { request, response, state } = httpExchange()
    await own.waterfall('connection/request', request, response, async () => { reached = true })
    expect({ status: state.status, reached }).toEqual({ status: 0, reached: true })
  })
})

describe('installDesktopUpdateTaskControl resumeOriginalRuns validation', () => {
  it('rejects a cause outside the trusted desktop lifecycle set', async () => {
    const control = installIdleControl()
    await expect(control.resumeOriginalRuns('cron' as never)).rejects.toThrow('desktop resume: invalid cause')
  })

  it('rejects restoration when the profile disabled it', async () => {
    provideIdleTaskServices()
    provideArkActivity(() => false)
    const control = installDesktopUpdateTaskControl(ctx, { resumeEnabled: false })
    await expect(control.resumeOriginalRuns('wake')).rejects.toThrow('desktop resume: lifecycle restoration disabled')
  })

  it('rejects restoration and inspection after disposal', async () => {
    const own = new Context()
    own.provide('agents', { list: () => [] } as never)
    own.provide('jobs', { list: () => [] } as never)
    own.provide('arkGenerationResume', { hasActiveWork: () => false })
    const control = installDesktopUpdateTaskControl(own)
    await own.fiber.dispose()
    await expect(control.resumeOriginalRuns('wake')).rejects.toThrow('desktop resume: Host is stopping')
    await expect(control('inspect')).rejects.toThrow('desktop update: Host is stopping')
  })
})

describe('installDesktopUpdateTaskControl original-run observation', () => {
  it('resolves silently without the service, then consumes the retained wake when it appears', async () => {
    const control = installIdleControl()
    await control.resumeOriginalRuns('wake')
    const calls: ResumeCall[] = []
    provideResumeService(calls)
    await flush()
    expect(calls).toEqual([{ cause: 'wake' }])
  })

  it('coalesces a burst into one admission observing only the latest cause', async () => {
    const calls: ResumeCall[] = []
    provideResumeService(calls)
    const control = installIdleControl()
    const first = control.resumeOriginalRuns('wake')
    const second = control.resumeOriginalRuns('normal-ready')
    expect(second).toBe(first)
    await first
    expect(calls).toEqual([{ cause: 'normal-ready' }])
  })

  it('retains a wake requested while locked and dispatches it on unlock', async () => {
    const calls: ResumeCall[] = []
    provideResumeService(calls)
    const control = installIdleControl()
    await control('lock')
    await control.resumeOriginalRuns('wake')
    expect(calls).toEqual([])
    await control('unlock')
    await flush()
    expect(calls).toEqual([{ cause: 'wake' }])
  })

  it('rejects when the resume service is replaced mid-flight', async () => {
    const own = ctx
    own.provide('videoSettingsBindings', {
      async resumeOriginalRuns() {
        own.set('videoSettingsBindings', { async resumeOriginalRuns() {} })
      },
    })
    const control = installIdleControl()
    await expect(control.resumeOriginalRuns('wake')).rejects.toThrow('desktop resume: service changed')
  })

  it('drains an admitted observation before completing an update lock, retaining its wake', async () => {
    let release!: () => void
    const calls: ResumeCall[] = []
    provideResumeService(calls, () => new Promise<void>((resolve) => {
      // Only the first observation is held; the re-dispatched one settles at once.
      if (calls.length === 1) release = resolve
      else resolve()
    }))
    const control = installIdleControl()
    const resumed = control.resumeOriginalRuns('wake')
    const interrupted = expect(resumed).rejects.toThrow('desktop resume: admission changed')
    await flush(2)
    expect(calls).toEqual([{ cause: 'wake' }])
    let locked = false
    const locking = control('lock').then((active) => { locked = true; return active })
    await flush(2)
    expect(locked).toBe(false)
    release()
    expect(await locking).toBe(false)
    // The interrupted observation rejects and retains its wake instead of being lost.
    await interrupted
    await control('unlock')
    await flush()
    expect(calls).toEqual([{ cause: 'wake' }, { cause: 'wake' }])
  })

  it('observes a membership display update as a membership-ready restoration', async () => {
    const calls: ResumeCall[] = []
    provideResumeService(calls)
    installIdleControl()
    ctx.emit('membership-session/display-updated', { revision: 2 })
    await flush()
    expect(calls).toEqual([{ cause: 'membership-ready' }])
  })
})

describe('installDesktopUpdateTaskControl inspection', () => {
  it('reports ark activity as active work even with idle task services', async () => {
    let active = false
    provideIdleTaskServices()
    provideArkActivity(() => active)
    const control = installDesktopUpdateTaskControl(ctx)
    expect(await control('inspect')).toBe(false)
    active = true
    expect(await control('inspect')).toBe(true)
  })

  it('does not classify missing task services as idle', async () => {
    provideArkActivity(() => false)
    const control = installDesktopUpdateTaskControl(ctx)
    await expect(control('inspect')).rejects.toThrow('desktop update: task services are unavailable')
  })

  it('does not classify a missing activity service as idle', async () => {
    provideIdleTaskServices()
    const control = installDesktopUpdateTaskControl(ctx)
    await expect(control('inspect')).rejects.toThrow('desktop: generation activity unavailable')
  })
})
