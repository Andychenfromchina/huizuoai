import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopHostProcess, DesktopHostUncleanExitError, type DesktopMembershipResources } from '../src/host-process.ts'
import type { RootAcceptanceIntent } from '../src/membership-root-attempt.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

/** Product-layout Host: answers resume/ROOT controls, echoes argv in the ready payload, exits on request. */
const PRODUCT_HOST = `
let fixtureIntent
process.on('message', message => {
  if (message.type === 'original-runs-resume') {
    process.send({ type: 'original-runs-resume', requestId: message.requestId, state: process.env.FIXTURE_RESUME_STATE ?? 'queued' })
    return
  }
  if (message.type === 'root-acceptance-bind') {
    fixtureIntent = message.intent
    process.send({ type: 'root-acceptance', requestId: message.requestId, state: 'bound' })
    return
  }
  if (message.type === 'root-acceptance-trigger') {
    process.send({ type: 'root-acceptance', requestId: message.requestId, state: 'armed',
      controlId: fixtureIntent.controlId, platformOrigin: fixtureIntent.platformOrigin,
      memberId: process.env.FIXTURE_ARMED_MEMBER ?? fixtureIntent.memberId,
      sessionId: fixtureIntent.sessionId, releaseRef: fixtureIntent.releaseRef })
    return
  }
  if (message.type !== 'shutdown') return
  process.send({ type: 'shutdown-complete' }, () => process.disconnect())
})
process.send({ type: 'ready', url: 'http://127.0.0.1:1/', injections: process.argv })
`

/** Never becomes ready; only shutdown is answered so teardown stays deterministic. */
const SILENT_HOST = `
process.on('message', message => {
  if (message.type !== 'shutdown') return
  process.send({ type: 'shutdown-complete' }, () => process.disconnect())
})
`

/** Packaged relay seam: the signed module owns the channel; this fixture only proves the wiring points. */
const RELAY_MODULE = `export function relayNativeMembershipChannel() { return { close() {} } }
`

function tracked(host: DesktopHostProcess): DesktopHostProcess {
  hosts.push(host)
  return host
}

function root(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-host-membership-test-'))
  roots.push(directory)
  return directory
}

/** Runtime carrying the node_modules entry used when no membership resources are supplied. */
function upstreamRuntime(source = PRODUCT_HOST): { runtime: string; project: string } {
  const directory = root()
  const runtime = join(directory, 'runtime')
  const project = join(directory, 'profile')
  mkdirSync(join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib'), { recursive: true })
  mkdirSync(project, { recursive: true })
  writeFileSync(join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'), source)
  return { runtime, project }
}

/** Product runtime (apps/desktop-host entry) plus bundle-owned membership endpoints and a signed-helper stand-in. */
function productRuntime(options: { helperSource?: string; missingHelper?: boolean; silent?: boolean } = {}):
{ runtime: string; project: string; membership: DesktopMembershipResources } {
  const directory = root()
  const runtime = join(directory, 'runtime')
  const project = join(directory, 'profile')
  mkdirSync(join(runtime, 'apps', 'desktop-host', 'lib'), { recursive: true })
  mkdirSync(project, { recursive: true })
  writeFileSync(join(runtime, 'apps', 'desktop-host', 'lib', 'index.js'), options.silent === true ? SILENT_HOST : PRODUCT_HOST)
  const entryRoot = join(directory, 'entry')
  mkdirSync(join(entryRoot, 'app'), { recursive: true })
  writeFileSync(join(entryRoot, 'app', 'membership-native-channel.mjs'), RELAY_MODULE)
  const helper = join(directory, 'membership-helper')
  if (options.missingHelper !== true) {
    // The product helper is spawned with an empty environment; the shebang must name Node absolutely.
    writeFileSync(helper, `#!${process.execPath}
${options.helperSource ?? 'process.exit(0)'}
`)
    chmodSync(helper, 0o755)
  }
  return { runtime, project, membership: {
    helper, entryRoot,
    resourcesRoot: join(directory, 'resources'), workspaceRoot: join(directory, 'workspace'),
  } }
}

function intent(directory: string): RootAcceptanceIntent {
  return {
    controlId: 'control-1', platformOrigin: 'https://platform.example.com', route: 'direct_key:messages',
    memberId: 'member-1', sessionId: 'session-1',
    releaseRef: { path: join(directory, 'release.tgz'), bytes: 128, sha256: 'a'.repeat(64) },
  }
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('desktop host membership lifecycle', () => {
  it('refuses strict-local acceptance without product membership resources', async () => {
    const directory = root()
    const host = tracked(new DesktopHostProcess(process.execPath, directory, directory, undefined, process.env,
      undefined, undefined, undefined, undefined, undefined, undefined, true))
    await expect(host.start()).rejects.toThrow('desktop strict-local acceptance requires product membership resources')
    await host.stop()
  })

  it('rejects a non-callable packaged relay before starting the Host or helper', async () => {
    const { runtime, project, membership } = productRuntime({ missingHelper: true })
    writeFileSync(join(membership.entryRoot, 'app/membership-native-channel.mjs'), 'export const relayNativeMembershipChannel = null')
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
      undefined, undefined, undefined, undefined, undefined, membership))
    await expect(host.start()).rejects.toThrow('packaged relay export is unavailable')
  })

  it('strict-local launch uses the product entry, membership roots and acceptance flag without spawning the helper', async () => {
    const { runtime, project, membership } = productRuntime({ missingHelper: true })
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
        undefined, undefined, undefined, undefined, undefined, membership, true))
      const ready = await host.start()
      const argv = ready.injections as string[]
      expect(argv[1]).toBe(join(runtime, 'apps', 'desktop-host', 'lib', 'index.js'))
      expect(argv.slice(2)).toEqual([runtime, project, '', '', '',
        membership.entryRoot, membership.resourcesRoot, membership.workspaceRoot, '--baishang-local-acceptance=strict-local'])
      await host.stop()
      expect(info).toHaveBeenCalledWith('desktop strict-local host exit:', expect.objectContaining({ shutdownCompleted: true }))
    } finally { info.mockRestore() }
  })

  it('queues a trusted wake observation only on the original ready Host', async () => {
    const { runtime, project } = upstreamRuntime()
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project))
    await expect(host.resumeOriginalRuns()).rejects.toThrow('desktop resume: original ready Host unavailable')
    await host.start()
    await host.resumeOriginalRuns()
    await host.resumeOriginalRuns()
    await host.stop()
    await expect(host.resumeOriginalRuns()).rejects.toThrow('desktop resume: original ready Host unavailable')
  })

  it('surfaces resume admission rejection without claiming a wake result', async () => {
    const { runtime, project } = upstreamRuntime()
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined,
      { ...process.env, FIXTURE_RESUME_STATE: 'rejected' }))
    await host.start()
    await expect(host.resumeOriginalRuns()).rejects.toThrow('desktop resume: admission rejected')
  })

  it('never queues a wake observation on a strict-local acceptance Host', async () => {
    const { runtime, project, membership } = productRuntime({ missingHelper: true })
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
        undefined, undefined, undefined, undefined, undefined, membership, true))
      await host.start()
      await expect(host.resumeOriginalRuns()).rejects.toThrow('desktop resume: original ready Host unavailable')
    } finally { info.mockRestore() }
  })

  it('refuses ROOT binding before the original Host is ready', async () => {
    const { runtime, project } = upstreamRuntime()
    const directory = root()
    mkdirSync(join(directory, 'attempt'))
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project))
    await expect(host.bindRootAcceptanceOnce(intent(directory), join(directory, 'attempt', 'dispatch.json')))
      .rejects.toThrow('desktop ROOT: original ready Host unavailable')
  })

  it('binds the ROOT intent once, spends the attempt once and verifies the armed receipt', async () => {
    const { runtime, project } = upstreamRuntime()
    const directory = root()
    mkdirSync(join(directory, 'attempt'))
    const attemptPath = join(directory, 'attempt', 'dispatch.json')
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project))
    await host.start()
    const execute = await host.bindRootAcceptanceOnce(intent(directory), attemptPath)
    await expect(host.bindRootAcceptanceOnce(intent(directory), join(directory, 'attempt', 'other.json')))
      .rejects.toThrow('desktop ROOT: delegation already bound')
    const receipt = await execute()
    expect(receipt).toEqual({ state: 'armed', controlId: 'control-1', platformOrigin: 'https://platform.example.com',
      memberId: 'member-1', sessionId: 'session-1',
      releaseRef: { path: join(directory, 'release.tgz'), bytes: 128, sha256: 'a'.repeat(64) } })
    const marker: unknown = JSON.parse(readFileSync(attemptPath, 'utf8'))
    expect(marker).toMatchObject({ schemaVersion: 1, recordKind: 'root.g4.controlled_question.dispatch_attempt',
      state: 'ATTEMPTED', retryAllowed: false, intent: intent(directory) })
    expect(statSync(attemptPath).mode & 0o777).toBe(0o600)
    await expect(execute()).rejects.toThrow('desktop ROOT: trigger already spent')
  })

  it('refuses an armed receipt that does not match the bound intent', async () => {
    const { runtime, project } = upstreamRuntime()
    const directory = root()
    mkdirSync(join(directory, 'attempt'))
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined,
      { ...process.env, FIXTURE_ARMED_MEMBER: 'member-2' }))
    await host.start()
    const execute = await host.bindRootAcceptanceOnce(intent(directory), join(directory, 'attempt', 'dispatch.json'))
    await expect(execute()).rejects.toThrow('desktop ROOT: activation binding mismatch')
  })

  it('never binds ROOT delegation on a strict-local acceptance Host', async () => {
    const { runtime, project, membership } = productRuntime({ missingHelper: true })
    const directory = root()
    mkdirSync(join(directory, 'attempt'))
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
        undefined, undefined, undefined, undefined, undefined, membership, true))
      await host.start()
      await expect(host.bindRootAcceptanceOnce(intent(directory), join(directory, 'attempt', 'dispatch.json')))
        .rejects.toThrow('desktop ROOT: original ready Host unavailable')
    } finally { info.mockRestore() }
  })

  it('finishes an interrupted read on a new helper while keeping the original Host process', async () => {
    const { runtime, project, membership } = productRuntime({
      helperSource: `const fs = require('node:fs');
const marker = process.argv[1] + '.started';
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id } = JSON.parse(line);
  if (!fs.existsSync(marker)) { fs.writeFileSync(marker, 'first'); process.exit(0); }
  process.stdout.write(JSON.stringify({ id, reply: { exitCode: 0, stdout: 'reconnected' } }) + '\\n');
});`,
    })
    const channel = new URL('../../../app/membership-native-channel.mjs', import.meta.url).href
    writeFileSync(join(membership.entryRoot, 'app', 'membership-native-channel.mjs'),
      `export { relayNativeMembershipChannel } from ${JSON.stringify(channel)}`)
    writeFileSync(join(runtime, 'apps', 'desktop-host', 'lib', 'index.js'), `
(async () => {
  const { createNativeMembershipExchange } = await import(${JSON.stringify(channel)});
  const pipe = new (require('node:net').Socket)({ fd: 4, readable: true, writable: true });
  const exchange = createNativeMembershipExchange(pipe);
  const first = await exchange.exchange({ op: 'read' }).then(() => 'unexpected', e => e.message);
  const second = await exchange.exchange({ op: 'read' });
  process.send({ type: 'ready', url: 'http://127.0.0.1:1/', injections: [first, second.stdout] });
  process.on('message', msg => {
    if (msg.type === 'shutdown') {
      exchange.close(); process.send({ type: 'shutdown-complete' }, () => process.disconnect());
    }
  });
})().catch(e => { process.stderr.write(e.message); process.exit(1); });`)
    const failed = vi.fn()
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
      failed, undefined, undefined, undefined, undefined, membership))
    expect((await host.start()).injections).toEqual(['MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE', 'reconnected'])
    expect(failed).not.toHaveBeenCalled()
    await host.stop()
  })

  it('fails startup when the membership helper cannot be spawned', async () => {
    const { runtime, project, membership } = productRuntime({ missingHelper: true, silent: true })
    const failure = vi.fn()
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
      failure, undefined, undefined, undefined, undefined, membership))
    await expect(host.start()).rejects.toThrow('desktop membership: secure storage channel was lost')
    expect(failure).toHaveBeenCalledTimes(1)
    await host.stop()
  })

  it('reports unsuccessful helper teardown when installation requires a graceful stop', async () => {
    const { runtime, project, membership } = productRuntime({
      helperSource: `process.stdin.on('end', () => process.exit(3))
process.stdin.resume()`,
    })
    const host = tracked(new DesktopHostProcess(process.execPath, runtime, project, undefined, process.env,
      undefined, undefined, undefined, undefined, undefined, membership))
    await host.start()
    const error = await host.stop(true).then(() => undefined, (caught: unknown) => caught)
    expect(error).toBeInstanceOf(DesktopHostUncleanExitError)
    expect(String(error)).toContain('membership helper did not complete graceful teardown (exit 3')
    await expect(host.stop()).resolves.toBeUndefined()
  })
})
