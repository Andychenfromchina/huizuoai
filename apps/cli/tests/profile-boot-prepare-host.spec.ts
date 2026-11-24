/** Focused behavior tests for the runProfile prepareHost seam (R71 desktop startup port). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { boot, type Profile } from '@deepseek-ai/dsh-app-boot'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProfile } from '../src/profile-boot.ts'

vi.mock('@deepseek-ai/dsh-app-boot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-app-boot')>()
  return {
    ...actual,
    boot: vi.fn(),
    createRuntimeResolution: vi.fn(actual.createRuntimeResolution),
    installFailLoud: vi.fn(),
  }
})
vi.mock('@deepseek-ai/dsh-http-proxy', () => ({ installProxyFromEnvironment: vi.fn() }))

const homes: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

/** Minimal fake home and profile sufficient for the real runtime resolution. */
function fakeHome(): { home: string; profile: Profile } {
  const home = mkdtempSync(join(tmpdir(), 'dsh-prepare-host-'))
  homes.push(home)
  mkdirSync(join(home, 'runtime'))
  writeFileSync(join(home, 'runtime/package.json'), '{"name":"test-runtime","version":"1.0.0"}')
  writeFileSync(join(home, 'package.json'), '{"name":"test-bundle","version":"1.0.0"}')
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_TELEMETRY_DISABLED', '1')
  const profile: Profile = { skippedBundles: [],
    name: 'desktop', dir: home, patchPath: join(home, 'cordis.patch.yml'),
    patches: [], layers: [],
  }
  return { home, profile }
}

/** Process signal registrations captured instead of installed. */
function captureSignals(): Map<string, () => void> {
  const handlers = new Map<string, () => void>()
  vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
    handlers.set(event, listener)
    return process
  }) as typeof process.on)
  return handlers
}

describe('runProfile prepareHost seam', () => {
  it('runs prepareHost after plugin packages and before the command line is provided', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    const events: string[] = []
    const pluginFiber = ctx.plugin(() => {})
    vi.spyOn(ctx, 'plugin').mockImplementation(() => {
      events.push('plugin-packages')
      return pluginFiber
    })
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    try {
      const prepared = { dispose: vi.fn(), assertReady: vi.fn() }
      await runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: ['--no-open'], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost(hostCtx) {
          events.push('prepareHost')
          expect(hostCtx).toBe(ctx)
          expect(hostCtx.get('cmdlineArgs')).toBeUndefined()
          return prepared
        },
      })
      expect(events).toEqual(['plugin-packages', 'prepareHost'])
      expect(prepared.assertReady).toHaveBeenCalledOnce()
      expect(ctx.cmdlineArgs!.get()).toEqual(['--no-open'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('commits readiness only after assertReady passes', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const events: string[] = []
    try {
      await runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: () => ({
          dispose: vi.fn(),
          assertReady: () => {
            events.push('assertReady')
            ctx.appReady!.onReady(() => { events.push('ready') })
          },
        }),
      })
      expect(events).toEqual(['assertReady', 'ready'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('releases host resources between the tree and the proxy on shutdown', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const oldExitCode = process.exitCode
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    const events: string[] = []
    const disposeFiber = ctx.fiber.dispose.bind(ctx.fiber)
    vi.spyOn(ctx.fiber, 'dispose').mockImplementation(async () => { events.push('tree'); await disposeFiber() })
    const disposeProxy = vi.fn().mockImplementation(async () => { events.push('proxy') })
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(disposeProxy)
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    try {
      const { shutdown } = await runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: () => ({
          assertReady: vi.fn(),
          dispose: vi.fn().mockImplementation(async () => { events.push('host') }),
        }),
      })
      await shutdown.shutdown(0)
      expect(events).toEqual(['tree', 'host', 'proxy'])
    } finally {
      process.exitCode = oldExitCode
      await ctx.fiber.dispose()
    }
  })

  it('accepts a bare disposer returned from prepareHost', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const oldExitCode = process.exitCode
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const releaseHost = vi.fn()
    try {
      const ready = vi.fn()
      const { shutdown } = await runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: () => releaseHost,
      })
      ctx.appReady!.onReady(ready)
      expect(ready).toHaveBeenCalledOnce()
      expect(releaseHost).not.toHaveBeenCalled()
      await shutdown.shutdown(0)
      expect(releaseHost).toHaveBeenCalledOnce()
    } finally {
      process.exitCode = oldExitCode
      await ctx.fiber.dispose()
    }
  })

  it('fails startup when prepareHost throws and still disposes the tree and the proxy', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    const dispose = vi.spyOn(ctx.fiber, 'dispose')
    const disposeProxy = vi.fn().mockResolvedValue(undefined)
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(disposeProxy)
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const failure = new Error('membership setup failed')
    const hostDispose = vi.fn()
    try {
      await expect(runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: async () => {
          await Promise.resolve()
          throw failure
        },
      })).rejects.toBe(failure)
      expect(dispose).toHaveBeenCalledOnce()
      expect(disposeProxy).toHaveBeenCalledOnce()
      expect(hostDispose).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails startup without committing readiness when assertReady throws', async () => {
    const { home, profile } = fakeHome()
    captureSignals()
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    const dispose = vi.spyOn(ctx.fiber, 'dispose')
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const failure = new Error('host services missing')
    const hostDispose = vi.fn()
    const ready = vi.fn()
    try {
      await expect(runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: () => ({
          dispose: hostDispose,
          assertReady: () => {
            // Registered pre-commit: fires only if readiness was committed despite the failure.
            ctx.appReady!.onReady(ready)
            throw failure
          },
        }),
      })).rejects.toBe(failure)
      expect(ready).not.toHaveBeenCalled()
      expect(dispose).toHaveBeenCalledOnce()
      expect(hostDispose).toHaveBeenCalledOnce()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('still releases a settled host setup when a signal interrupts during prepareHost', async () => {
    const { home, profile } = fakeHome()
    const signals = captureSignals()
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: string | number | null) => undefined as never)
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    vi.spyOn(ctx, 'plugin').mockResolvedValue(ctx.fiber)
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const prepared = { dispose: vi.fn(), assertReady: vi.fn() }
    let settleSetup: (() => void) | undefined
    try {
      const application = runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost: () => new Promise<typeof prepared>((resolveSetup) => {
          settleSetup = () => { resolveSetup(prepared) }
        }),
      })
      await vi.waitFor(() => { expect(settleSetup).toBeDefined() })
      signals.get('SIGINT')!()
      settleSetup!()
      await expect(application).rejects.toMatchObject({ name: 'AbortError' })
      // Teardown waited for setup: the prepared host was released during disposal.
      expect(prepared.dispose).toHaveBeenCalledOnce()
      expect(prepared.assertReady).not.toHaveBeenCalled()
      await vi.waitFor(() => { expect(exitSpy).toHaveBeenCalledWith(130) })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('never calls prepareHost when a signal interrupts during package mounting', async () => {
    const { home, profile } = fakeHome()
    const signals = captureSignals()
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: string | number | null) => undefined as never)
    const ctx = new Context()
    ctx.provide('loader', { create: vi.fn() })
    ctx.provide('hmr', {})
    const pluginFiber = ctx.plugin(() => {})
    vi.spyOn(ctx, 'plugin').mockImplementation(() => {
      signals.get('SIGINT')!()
      return pluginFiber
    })
    vi.mocked(installProxyFromEnvironment).mockResolvedValue(vi.fn())
    vi.mocked(boot).mockImplementation(async (_name, _root, _patches, setup) => {
      await setup?.(ctx)
      return ctx
    })
    const prepareHost = vi.fn()
    try {
      await expect(runProfile({
        environment: createLaunchEnvironmentSnapshot([]), profile: 'desktop', patchFiles: [],
        args: [], resolvedProfile: { profile, installAnchor: join(home, 'runtime/package.json') },
        prepareHost,
      })).rejects.toMatchObject({ name: 'AbortError' })
      expect(prepareHost).not.toHaveBeenCalled()
      await vi.waitFor(() => { expect(exitSpy).toHaveBeenCalledWith(130) })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
