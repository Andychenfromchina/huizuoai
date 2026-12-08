/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { formatFatalDiagnostic } from './fatal-diagnostic.ts'
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { localDragResource } from './file-drag.ts'

import { installDesktopUpdateTaskControl } from './update-tasks.ts'
import { desktopHostPort } from './launch-port.ts'
import { hostRuntimeIdentity } from './runtime-identity.ts'
import { createRootAcceptanceControl } from './root-acceptance.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installPlatformSessionPublisher } from './platform-session.ts'
import { installOfficeEngineResolution } from './office-engine.ts'
import { installOperationDiagnostics } from './operation-diagnostics.ts'
import { assertLocalAcceptancePaths, desktopAcceptanceRoot, parseLocalAcceptanceMode } from './local-acceptance.ts'
import type { MembershipStartupModule } from './startup-contract.ts'

function isMembershipStartup(value: unknown): value is MembershipStartupModule {
  return typeof value === 'object' && value !== null && 'createElectronMembershipStartup' in value
    && typeof value.createElectronMembershipStartup === 'function'
}

function launchPath(value: string | undefined): string {
  if (value === undefined || !isAbsolute(value) || resolve(value) !== value || value.includes('\0')) {
    throw new Error('desktop membership: trusted launch path is required')
  }
  return value
}

export interface DesktopMembershipLaunchPaths {
  readonly entryRoot: string
  readonly resourcesRoot: string
  readonly workspaceRoot: string
}

/**
 * Resolve product resources only for a product launch; an upstream Host has no membership startup.
 * @param argv - Host process arguments.
 * @returns Three validated product roots, or undefined only when all are absent for an upstream launch.
 */
export function resolveMembershipLaunchPaths(argv: readonly string[]): DesktopMembershipLaunchPaths | undefined {
  if (argv[7] === undefined && argv[8] === undefined && argv[9] === undefined) return undefined
  return { entryRoot: launchPath(argv[7]), resourcesRoot: launchPath(argv[8]), workspaceRoot: launchPath(argv[9]) }
}

async function main(): Promise<void> {
  const runId = randomUUID() as PluginOperationRunId
  if (process.connected) process.send?.({ type: 'starting', runId }, (error) => { if (error !== null) console.error(error) })
  const startedAt = new Date().toISOString()
  const localAcceptanceMode = parseLocalAcceptanceMode(process.argv)
  const runtimeDir = process.argv[2] as string
  const projectDir = process.argv[3] as string
  const dshHome = resolveDshHome()
  const acceptanceRoot = desktopAcceptanceRoot(localAcceptanceMode)
  assertLocalAcceptancePaths(localAcceptanceMode, {
    projectDir, workspaceRoot: process.argv[9], dshHome,
  }, acceptanceRoot)
  installOfficeEngineResolution(runtimeDir)
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const profile = loadProfileDirectory('dsh', projectDir, installAnchor)
  reportSkippedBundles('dsh', profile)
  const product = resolveMembershipLaunchPaths(process.argv)
  let stopping: Promise<void> | undefined
  const prepareHost = product === undefined ? undefined : await (async () => {
    const membership: unknown = await import(
      pathToFileURL(join(product.entryRoot, 'app', 'electron-membership-startup.mjs')).href,
    )
    if (!isMembershipStartup(membership)) throw new Error('desktop membership: packaged startup export is unavailable')
    return membership.createElectronMembershipStartup(product.resourcesRoot, dshHome, product.workspaceRoot,
      localAcceptanceMode === 'strict-local' ? { localAcceptanceMode } : {})
  })()
  const application = runProfile({
    environment: localAcceptanceMode === 'strict-local' ? createLaunchEnvironmentSnapshot([]) : loadLayeredEnv('dsh'),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: product === undefined ? [] : [join(projectDir, 'baishang-product.patch.yml')],
    defaultPatchFiles: product === undefined ? [] : [join(projectDir, 'baishang-product-defaults.patch.yml')],
    ...prepareHost === undefined ? {} : { prepareHost },
    args: ['--no-open', '--host', '127.0.0.1', '--port', desktopHostPort()],
    ...(process.argv[5] === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', process.argv[5]],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${process.argv[6] ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  })
  let rootAcceptanceReady = false
  const rootAcceptance = createRootAcceptanceControl(prepareHost?.activateRootAcceptanceOnce
    ?? (() => Promise.reject(new Error('desktop ROOT: product launch is required'))),
  () => prepareHost !== undefined && rootAcceptanceReady && stopping === undefined && process.connected)
  const dragReads = new Map<number, AbortController>()
  const dragTasks = new Set<Promise<void>>()
  const control: {
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  const stop = (): Promise<void> => stopping ??= (async () => {
    for (const abort of dragReads.values()) abort.abort()
    await Promise.allSettled(dragTasks)
    // Startup failure is reported by main; shutdown only owns a tree that booted.
    const running = await application.catch(() => undefined)
    await running?.shutdown.shutdown(0)
    await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
    // A handle a disposed plugin left open would otherwise keep the Host alive past the shell's graceful
    // deadline; a startup failure keeps its own diagnostic exit.
    if (running !== undefined) process.exit()
  })()
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { void stop(); return }
    if (message.type === 'root-acceptance-bind' || message.type === 'root-acceptance-trigger') {
      // Invoke immediately: the private handler spends its latch before its first await.
      const result = rootAcceptance(message)
      void result.then(
        receipt => send({ type: 'root-acceptance', requestId: 'requestId' in message ? message.requestId : null, ...receipt }),
        () => send({ type: 'root-acceptance', requestId: 'requestId' in message ? message.requestId : null,
          state: 'rejected', error: 'desktop ROOT: control rejected or outcome unknown' }),
      ).catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type === 'file-drag-cancel') {
      if ('requestId' in message && typeof message.requestId === 'number') dragReads.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'file-drag-resource') {
      if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
        || !('address' in message) || typeof message.address !== 'string') return
      const { requestId, address } = message
      const abort = new AbortController()
      dragReads.set(requestId, abort)
      const task = (async () => {
        try {
          if (stopping !== undefined) throw new Error('Host stopping')
          const { ctx } = await application
          const resource = await localDragResource(ctx, address, abort.signal)
          await send({ type: 'file-drag-resource', requestId, resource })
        } catch (error) {
          if (!abort.signal.aborted) console.error(error)
          await send({ type: 'file-drag-resource', requestId, resource: null, error: 'File drag resource unavailable' })
        } finally { dragReads.delete(requestId) }
      })().catch((error: unknown) => { console.error(error) })
      dragTasks.add(task)
      void task.finally(() => { dragTasks.delete(task) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type === 'original-runs-resume') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      if (!('cause' in message) || message.cause !== 'wake' || Object.keys(message).some(key => !['type', 'cause', 'requestId'].includes(key))
        || stopping !== undefined || !rootAcceptanceReady || localAcceptanceMode === 'strict-local' || control.updateTasks === undefined) {
        void send({ type: 'original-runs-resume', requestId, state: 'rejected', error: 'desktop resume: Host admission unavailable' }).catch(console.error)
        return
      }
      // Acknowledge only queuing; selection and original jobs retain their own durable outcomes.
      void control.updateTasks.resumeOriginalRuns('wake').catch((error: unknown) => { console.error(error) })
      void send({ type: 'original-runs-resume', requestId, state: 'queued' }).catch(console.error)
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
      || !('action' in message) || !['inspect', 'lock', 'unlock'].includes(String(message.action))) return
    void (async () => {
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        const active = await control.updateTasks(message.action as 'inspect' | 'lock' | 'unlock')
        await send({ type: 'update-tasks', requestId: message.requestId, active })
      } catch (error) {
        await send({ type: 'update-tasks', requestId: message.requestId, active: true,
          error: error instanceof Error ? error.message : String(error) })
      }
    })().catch((error: unknown) => { console.error(error) })
  })
  process.once('disconnect', () => { void stop() })
  const { ctx } = await application
  installOperationDiagnostics(ctx, record => send({ type: 'plugin-operation', record }), 32, runId)
  control.updateTasks = installDesktopUpdateTaskControl(ctx, {
    resumeEnabled: localAcceptanceMode !== 'strict-local',
    assertCurrent: () => { if (stopping !== undefined || !process.connected) throw new Error('desktop resume: Host is stopping') },
  })
  control.quitInspection = installDesktopQuitInspection(ctx)
  const primaryRuntime = process.argv[4]
  if (primaryRuntime !== undefined && primaryRuntime !== '') {
    const desktopOffice = await import('./office.ts')
    await ctx.plugin(desktopOffice, {
      runtimeDir,
      source: primaryRuntime,
      root: join(resolveDshHome(), 'dsh-runtimes', 'dsh-primary-runtime'),
    })
  }
  installPlatformSessionPublisher(ctx, (session) => {
    if (process.connected) process.send?.({ type: 'platform-session', session })
  })
  rootAcceptanceReady = true
  if (localAcceptanceMode !== 'strict-local' && stopping === undefined) {
    void control.updateTasks.resumeOriginalRuns('normal-ready').catch((error: unknown) => { console.error(error) })
  }
  const runtime = hostRuntimeIdentity(process.argv[1], [
    ...profile.layers.flatMap(layer => layer.patchPaths.map(path => ({ kind: 'bundle', path }))),
    { kind: 'profile', path: profile.patchPath },
    { kind: 'home', path: join(dshHome, 'cordis.patch.yml') },
    { kind: 'product-overlay', path: join(projectDir, 'baishang-product.patch.yml') },
  ], startedAt)
  try {
    process.stdout.write(`${JSON.stringify(runtime)}\n`)
  } catch (_diagnosticError) {
    // Ignore the diagnostic error so ready IPC and subsequent startup errors keep their semantics.
  }
  const url = ctx.connection.authenticatedUrl(`${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`)
  if (process.connected) process.send?.({ type: 'ready', url, runtime, injections: ctx.webServer.collectIndexInjections(ctx.connection.browserPeer) }, (error) => { if (error !== null) console.error(error) })
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    // The shell receives the complete inspected error here, not through stderr:
    // stderr bytes and this IPC message race, and the shell reports the first
    // failure it sees.
    const diagnostic = formatFatalDiagnostic(error)
    if (process.connected) process.send?.({ type: 'fatal', message, diagnostic }, (error) => { if (error !== null) console.error(error) })
    console.error(error)
    process.exitCode = 1
    if (process.connected) process.disconnect()
  })
}
