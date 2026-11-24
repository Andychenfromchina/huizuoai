/** Check payloads and Host boot with private native-cache and Harness directories. */
import { execFile } from 'node:child_process'
import { cp, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { runtimeArchivePath } from '../../desktop-host/src/office-engine.ts'
import { desktopNodeEnvironment } from '../src/node-environment.ts'
import type { DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { smokeDesktopRuntime } from './smoke-runtime.ts'
import { verifyRuntimeArchive } from './verify-runtime-archive.ts'

const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'))
const { extractAll } = builderRequire('@electron/asar') as { extractAll: (archive: string, destination: string) => void }

async function executeRuntimePayload(
  root: string, node: string, resourcesRuntime: string, environment: NodeJS.ProcessEnv,
): Promise<void> {
  const { stdout } = await promisify(execFile)(node, [
    '--expose-internals', resolve(import.meta.dirname, '../tests/fixtures/runtime-payload-smoke.mjs'), root, resourcesRuntime,
  ], { timeout: 120_000, windowsHide: true,
    env: desktopNodeEnvironment(node, join(resourcesRuntime, 'bin'), environment) }).catch((error: unknown) => {
    if (error instanceof Error) {
      if ('stdout' in error && typeof error.stdout === 'string') process.stdout.write(error.stdout)
      if ('stderr' in error && typeof error.stderr === 'string') process.stderr.write(error.stderr)
      if ('killed' in error && 'signal' in error) {
        process.stderr.write(`runtime payload: killed=${String(error.killed)}, signal=${String(error.signal)}\n`)
      }
    }
    throw error
  })
  process.stdout.write(stdout)
}

function smokeEnvironment(environment: NodeJS.ProcessEnv, cache: string, standaloneNode = false): NodeJS.ProcessEnv {
  return { ...scrubWindowsSigningEnvironment(environment), NODE_OPTIONS: '',
    NARB_NATIVE_CACHE_DIR: cache, NARB_DISABLE_NATIVE_CACHE: '0',
    ...standaloneNode ? { DSH_DESKTOP_STANDALONE_NODE: '1' } : {} }
}

/**
 * Exercise real runtime files and Host composition, including an ASAR root when packaged.
 * @param root Prepared or archived dsh directory.
 * @param node Target Electron executable.
 * @param resourcesRuntime External runtime directory beside the archive.
 * @param descriptor Runtime descriptor already verified against the selected target, which may differ from the build host.
 * @returns Resolves after archive integrity, payload checks, Host startup, Office conversion and teardown.
 */
export async function smokePreparedRuntime(
  root: string, node: string, resourcesRuntime: string, descriptor: DesktopRuntimeDescriptor,
): Promise<void> {
  const cache = await mkdtemp(join(tmpdir(), 'desktop-native-smoke-'))
  const environment = smokeEnvironment(process.env, cache)
  try {
    const archive = runtimeArchivePath(root)
    if (archive !== undefined) await verifyRuntimeArchive(archive, descriptor)
    await executeRuntimePayload(root, node, resourcesRuntime, environment)
    await smokeDesktopRuntime(root, node, descriptor, environment, resourcesRuntime)
  } finally {
    await rm(cache, { recursive: true, force: true })
  }
}

export interface HuizuoRuntimeSmoke {
  readonly archiveRoot: string
  readonly entryRoot: string
  readonly node: string
  readonly resourcesRuntime: string
  readonly archiveDescriptor: DesktopRuntimeDescriptor
  readonly productDescriptor: DesktopRuntimeDescriptor
}

/**
 * Verify the product ASAR, then use the physical product tree and separate Node without Electron fuses.
 * @param request Actual packaged paths and the two independently verified runtime descriptors.
 * @returns Resolves after static payload and product Host/Office checks, without member or billing calls.
 */
export async function smokeHuizuoPackagedRuntime(request: HuizuoRuntimeSmoke): Promise<void> {
  const cache = await mkdtemp(join(tmpdir(), 'huizuo-native-smoke-'))
  const environment = smokeEnvironment(process.env, cache, true)
  try {
    const archive = runtimeArchivePath(request.archiveRoot)
    if (archive === undefined) throw new Error('desktop product: packaged smoke requires the actual app.asar')
    await verifyRuntimeArchive(archive, request.archiveDescriptor)
    const extracted = join(cache, 'payload')
    await mkdir(extracted, { recursive: true })
    extractAll(archive, extracted)
    // Plain Node cannot resolve native payloads from ASAR; merge their verified physical counterparts only in this temporary payload.
    await cp(join(`${archive}.unpacked`, 'dsh'), join(extracted, 'dsh'), { recursive: true, force: true, preserveTimestamps: true })
    await executeRuntimePayload(join(extracted, 'dsh'), request.node, request.resourcesRuntime, environment)
    await smokeDesktopRuntime(join(request.entryRoot, 'core'), request.node, request.productDescriptor, environment, request.resourcesRuntime)
  } finally {
    await rm(cache, { recursive: true, force: true })
  }
}
