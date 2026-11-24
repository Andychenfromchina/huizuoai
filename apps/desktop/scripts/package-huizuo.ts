/** Normal Huizuo packaging entry; it never grants signing, installation, member, or billing authority. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readHuizuoProductConfig, readHuizuoSourceIdentity } from './huizuo-product-adapter.ts'
import { verifyHuizuoIngestClosure } from './verify-huizuo-ingest.mjs'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')

interface VersionPolicy {
  readonly schema: string
  readonly targetProductDisplayVersion: string
  readonly officialBase: { readonly version: string; readonly commit: string; readonly sourceArchiveSha256: string }
}

/**
 * Verify the external product policy against the selected adapter config.
 * @param path - Approved external version policy.
 * @param configPath - The exact product config that assembly will consume.
 * @returns The validated path and digest.
 */
export function validateHuizuoVersionPolicy(
  path: string, configPath = resolve(APP_ROOT, 'config/huizuo-product.json'),
): { path: string; sha256: string } {
  const bytes = readFileSync(path)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const config = readHuizuoProductConfig(configPath)
  if (sha256 !== config.sourceVersionPolicySha256) throw new Error('desktop package: external version-policy hash differs from the product adapter input')
  const policy = JSON.parse(bytes.toString('utf8')) as VersionPolicy
  if (policy.schema !== 'huizuo-product-version-policy.v1' || policy.targetProductDisplayVersion !== config.employeeVersion
    || policy.officialBase.version !== `dsh-v${config.upstreamVersion}` || policy.officialBase.commit !== config.upstreamCommit
    || !/^[a-f0-9]{64}$/u.test(policy.officialBase.sourceArchiveSha256)) {
    throw new Error('desktop package: external version-policy differs from the required product and upstream base')
  }
  return { path, sha256 }
}

/**
 * Verify the public metadata compiled into the product UI without changing the updater SemVer.
 * @param repositoryRoot - Candidate repository containing the client build record.
 * @param configPath - Exact product display configuration consumed by packaging.
 * @returns The verified product display version and build number.
 */
export function verifyHuizuoClientBuildRecord(
  repositoryRoot = REPOSITORY_ROOT, configPath = resolve(APP_ROOT, 'config/huizuo-product.json'),
): { version: string; buildNumber: string } {
  const config = readHuizuoProductConfig(configPath)
  const record = JSON.parse(readFileSync(resolve(repositoryRoot, '.dsh-build/client-build-environment.json'), 'utf8')) as {
    environment?: Record<string, unknown>
  }
  if (record.environment?.DSH_CLIENT_VERSION !== config.employeeVersion
    || record.environment?.DSH_CLIENT_BUILD_NUMBER !== config.buildNumber) {
    throw new Error('desktop package: product client build version or build number differs from the required display identity')
  }
  return { version: config.employeeVersion, buildNumber: config.buildNumber }
}

/** Bind source and product display identity before packaging; check-only mode requires no built client. */
export async function runHuizuoPackage(): Promise<void> {
  const configPath = process.env.HUIZUO_PRODUCT_CONFIG ?? resolve(APP_ROOT, 'config/huizuo-product.json')
  const policyPath = process.env.HUIZUO_VERSION_POLICY
  const sourceManifest = process.env.HUIZUO_SOURCE_MANIFEST
  if (policyPath === undefined) throw new Error('desktop package: set HUIZUO_VERSION_POLICY to the approved external version-policy.json')
  if (sourceManifest === undefined) throw new Error('desktop package: set HUIZUO_SOURCE_MANIFEST to the current candidate source manifest')
  const config = readHuizuoProductConfig(configPath)
  validateHuizuoVersionPolicy(policyPath, configPath)
  const identity = readHuizuoSourceIdentity(sourceManifest, REPOSITORY_ROOT)
  if (process.env.DSH_CLIENT_COMMIT_HASH !== config.upstreamCommit) {
    throw new Error('desktop package: DSH_CLIENT_COMMIT_HASH must name the upstream base, not the current source tree')
  }
  await verifyHuizuoIngestClosure(REPOSITORY_ROOT, resolve(APP_ROOT, 'resources/profile-templates/profile-cordis.patch.yml'))
  // The root resolver selects product display metadata from these inputs, not DSH_CLIENT_VERSION.
  process.env.HUIZUO_DISPLAY_VERSION = config.employeeVersion
  process.env.DSH_CLIENT_VERSION = config.employeeVersion
  process.env.HUIZUO_BUILD_NUMBER = config.buildNumber
  process.env.HUIZUO_PRODUCT_CONFIG = configPath
  process.env.HUIZUO_SOURCE_REVISION = identity.sourceRevision
  process.env.HUIZUO_UPSTREAM_BASE_COMMIT = config.upstreamCommit
  process.env.DSH_DESKTOP_BUILD_COMMIT = config.upstreamCommit
  process.env.DSH_DESKTOP_BUILD_DIRTY = '1'
  process.env.DSH_DESKTOP_APP_ID = config.appId
  const { runDesktopPackage } = await import('./package-target.ts')
  await runDesktopPackage()
  if (!process.argv.slice(2).includes('--check')) verifyHuizuoClientBuildRecord(REPOSITORY_ROOT, configPath)
}

if (import.meta.main) await runHuizuoPackage()
