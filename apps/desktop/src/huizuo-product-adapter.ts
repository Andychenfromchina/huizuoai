/** Bind the Huizuo product identity, resources, runtime descriptor, and native helper. */
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createRequire } from 'node:module'
import { readDesktopRuntime, runtimePath, verifyDesktopRuntime, writeDesktopRuntime } from './runtime-tree.ts'
import { readHuizuoHelperProfile } from './huizuo-helper-profile.ts'
import { verifyHuizuoBuildArtifacts } from './huizuo-build-artifacts.ts'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
const ADAPTER_ENVIRONMENT_FILE = 'adapter-environment.json'
const ADAPTER_AUDIT_FILE = 'adapter-audit.json'
const SHA256 = /^[a-f0-9]{64}$/u

export interface ProductConfig {
  readonly schema: string
  readonly adapterVersion: number
  readonly appId: string
  readonly productName: string
  readonly windowsProductName: string
  readonly artifactStem: string
  readonly employeeVersion: string
  readonly buildNumber: string
  readonly upstreamVersion: string
  readonly upstreamCommit: string
  readonly sourceVersionPolicySha256: string
  readonly namespacePolicy: string
  readonly dataNamespaceVersion: string
  readonly minimumMacOS: string
  readonly membership: {
    readonly mode: 'direct_key' | 'platform_proxy'
    readonly platformBaseUrl: string
    readonly messagesAttributionContractVersion: string
  }
  readonly updates?: {
    readonly mode: 'environment' | 'unconfigured'
  }
  readonly rulesRevision: string
  readonly patchIds: readonly string[]
  readonly toolInterfaceVersions: Readonly<Record<string, string>>
  readonly icons: {
    readonly png: 'resources/BaishangAI.png'
    readonly icns: 'resources/BaishangAI.icns'
    readonly pngSha256: string
    readonly icnsSha256: string
  }
  readonly nativeHelper: {
    readonly bundleId: string
    readonly teamId: string
    readonly signingStatus: 'COMPILED_NOT_DEVELOPER_ID_SIGNED'
    readonly executableSha256: string
    readonly infoPlistSha256: string
    readonly infoPlistSourceFile: string
    readonly compilerReceipt: string
    readonly compilerReceiptSha256: string
    readonly entitlementsFile: string
    readonly provisioningProfileFile: string
    readonly provisioningProfileSha256: string
    readonly compilerInputs: Readonly<Record<string, string>>
  }
}

/** Inputs for one normal product-resource assembly. */
export interface HuizuoProductAdapterOptions {
  readonly target: { readonly platform: NodeJS.Platform; readonly arch: string }
  readonly runtimeRoot: string
  readonly outputRoot: string
  readonly sourceManifestPath: string
  /** Required by the normal product wrapper; optional only for isolated adapter fixtures. */
  readonly buildArtifactManifestPath?: string
  readonly sourceRoot?: string
  readonly appRoot?: string
  readonly packagesRoot?: string
  readonly appsRoot?: string
  readonly vendorRoot?: string
  readonly templatesRoot?: string
  readonly helperApp?: string
  readonly configPath?: string
}

interface AdapterEnvironment {
  readonly schema: 'huizuo-product-adapter-environment.v1'
  readonly appId: string
  readonly productName: string
  readonly artifactStem: string
  readonly displayVersion: string
  readonly buildNumber: string
  readonly minimumMacOS: string
  readonly buildId: string
  readonly sourceRevision: string
  readonly inputRoot: string
  readonly entryRoot: string
  readonly releaseInfo: string
  readonly iconPng: string
  readonly iconIcns: string
  readonly helperApp: string
  readonly helperEntitlements: string
  readonly helperTeamId: string
  readonly parentIdentifier: 'ai.baishang.desktop'
  readonly nativeSigning: 'PENDING_CODEX'
  readonly updateMode: 'environment' | 'unconfigured'
}

interface AdapterAudit {
  readonly schema: 'huizuo-product-adapter-audit.v1'
  readonly environment: AdapterEnvironment
  readonly sourceManifestSha256: string
  readonly profileTemplates: Readonly<Record<string, { readonly bytes: number; readonly sha256: string; readonly mode: number }>>
  readonly files: Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>
  readonly sourceInputs: Readonly<Record<string, string>>
  readonly buildArtifacts?: { readonly path: string; readonly sha256: string; readonly sourceRoot: string }
}

function hash(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function evidence(path: string): { bytes: number; sha256: string } {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`huizuo adapter: not a regular file: ${path}`)
  return { bytes: stat.size, sha256: hash(path) }
}

function absolute(path: string, label: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0')) throw new Error(`huizuo adapter: invalid ${label}`)
  return path
}

function sourceDirectory(path: string, label: string): string {
  absolute(path, label)
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`huizuo adapter: invalid source directory ${label}`)
  return path
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function configFile(path: string): string {
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error('huizuo adapter: invalid native input path')
  }
  return join(APP_ROOT, ...path.split('/'))
}

/** Read and validate the exact product config selected by the caller. */
export function readHuizuoProductConfig(path: string): ProductConfig {
  const raw: unknown = JSON.parse(readFileSync(absolute(path, 'product config'), 'utf8'))
  const config = raw as ProductConfig
  if (!record(raw) || !record(raw.icons) || !record(raw.nativeHelper)
    || raw.icons.png !== 'resources/BaishangAI.png' || raw.icons.icns !== 'resources/BaishangAI.icns'
    || raw.nativeHelper.signingStatus !== 'COMPILED_NOT_DEVELOPER_ID_SIGNED') {
    throw new Error('huizuo adapter: product config is invalid')
  }
  if (config.schema !== 'huizuo-product-packaging.v1' || config.adapterVersion !== 1
    || config.appId !== 'ai.baishang.desktop' || config.productName !== '汇作AI'
    || config.windowsProductName.length === 0 || config.artifactStem !== 'huizuo'
    || !/^\d+\.\d+\.\d+\.\d+\.\d+$/u.test(config.employeeVersion) || config.buildNumber !== config.employeeVersion.split('.').at(-1)
    || config.upstreamVersion !== '0.2.2-rc.1' || !/^[a-f0-9]{40}$/u.test(config.upstreamCommit)
    || !SHA256.test(config.sourceVersionPolicySha256)
    || config.namespacePolicy !== 'fresh-isolated' || config.dataNamespaceVersion !== 'baishang-electron-v1'
    || !/^15\.0$/u.test(config.minimumMacOS) || config.rulesRevision.length === 0
    || !Array.isArray(config.patchIds) || config.patchIds.length === 0
    || Object.keys(config.toolInterfaceVersions).length === 0
    || config.icons.pngSha256 !== '7d3ef406eadb0ab6ff2ff543c89764a61d5f824950b2194f4e73694686347ceb'
    || config.icons.icnsSha256 !== 'd27fc563febfd53ee5bfa6de3b72cc3e48092fa4083d1b19a6256c8a9f1f5ef1'
    || config.nativeHelper.bundleId !== 'ai.baishang.desktop.membership-store'
    || config.nativeHelper.teamId !== '2U769JZG33'
    || !SHA256.test(config.nativeHelper.executableSha256) || !SHA256.test(config.nativeHelper.infoPlistSha256)
    || !SHA256.test(config.nativeHelper.compilerReceiptSha256) || !SHA256.test(config.nativeHelper.provisioningProfileSha256)
    || Object.keys(config.nativeHelper.compilerInputs).length !== 4
    || Object.values(config.nativeHelper.compilerInputs).some(sha256 => !SHA256.test(sha256))) {
    throw new Error('huizuo adapter: product config is invalid')
  }
  for (const path of [config.icons.png, config.icons.icns, config.nativeHelper.infoPlistSourceFile,
    config.nativeHelper.compilerReceipt, config.nativeHelper.entitlementsFile,
    config.nativeHelper.provisioningProfileFile, ...Object.keys(config.nativeHelper.compilerInputs)]) configFile(path)
  const membership = raw.membership
  if (!record(membership) || (membership.mode !== 'direct_key' && membership.mode !== 'platform_proxy')
    || Object.keys(membership).sort().join(',') !== 'messagesAttributionContractVersion,mode,platformBaseUrl'
    || membership.platformBaseUrl !== 'https://bot8.ssslemon.com'
    || membership.messagesAttributionContractVersion !== 'bot8-5341641a-member-prefix-v1') {
    throw new Error('huizuo adapter: public membership config is invalid')
  }
  const updates = raw.updates
  if (updates !== undefined && (!record(updates)
    || Object.keys(updates).length !== 1 || (updates.mode !== 'environment' && updates.mode !== 'unconfigured'))) {
    throw new Error('huizuo adapter: product updates.mode must be exactly "environment" or "unconfigured"')
  }
  return config
}

/** Verify every source-manifest file and raw link against the actual source-delivery tree. */
export function readHuizuoSourceIdentity(
  path: string, sourceRoot = REPOSITORY_ROOT,
): { sha256: string; buildId: string; sourceRevision: string; paths: ReadonlySet<string> } {
  sourceDirectory(sourceRoot, 'source root')
  const bytes = readFileSync(absolute(path, 'source manifest'))
  const lines = bytes.toString('utf8').split('\n').filter(line => line !== '')
  if (lines.length === 0) throw new Error('huizuo adapter: source manifest is empty')
  const paths = new Set<string>()
  for (const line of lines) {
    const [kind, digest, name, ...extra] = line.split('\t')
    if (!['file', 'link'].includes(kind ?? '') || digest === undefined || !SHA256.test(digest)
      || name === undefined || extra.length > 0) throw new Error('huizuo adapter: invalid source manifest row')
    if (paths.has(name)) throw new Error('huizuo adapter: duplicate source manifest path')
    paths.add(name)
    try {
      const source = runtimePath(sourceRoot, name)
      const stat = lstatSync(source)
      const actual = kind === 'file'
        ? stat.isFile() && !stat.isSymbolicLink() ? hash(source) : ''
        : stat.isSymbolicLink() ? createHash('sha256').update(readlinkSync(source)).digest('hex') : ''
      if (actual !== digest || (kind === 'link' && isAbsolute(readlinkSync(source)))) throw new Error('digest differs')
    } catch (error) {
      throw new Error(`huizuo adapter: source manifest entry differs: ${name}`, { cause: error })
    }
  }
  for (const required of ['package.json', 'apps/desktop/config/huizuo-product.json', 'apps/desktop/src/huizuo-product-adapter.ts']) {
    if (!paths.has(required)) throw new Error(`huizuo adapter: source manifest lacks required product input: ${required}`)
  }
  const sourceManifestSha256 = createHash('sha256').update(bytes).digest('hex')
  return { sha256: sourceManifestSha256, buildId: `huizuo-source-${sourceManifestSha256.slice(0, 12)}`, sourceRevision: `sha256:${sourceManifestSha256}`, paths }
}

function rebaseLink(path: string, sourceRoot: string, stagedEntry: string): void {
  const raw = readlinkSync(path)
  const stagedRelative = relative(stagedEntry, path)
  const sourcePath = stagedRelative === 'app' || stagedRelative.startsWith('app/')
    ? join(sourceRoot, stagedRelative)
    : join(sourceRoot, relative('core', stagedRelative))
  const candidateTarget = isAbsolute(raw) ? raw : resolve(dirname(sourcePath), raw)
  if (!candidateTarget.startsWith(sourceRoot + '/')) throw new Error(`huizuo adapter: link escapes the product tree: ${path}`)
  const sourceRelative = relative(sourceRoot, candidateTarget).split('/').join('/')
  const target = sourceRelative === 'app' || sourceRelative.startsWith('app/')
    ? join(stagedEntry, sourceRelative)
    : join(stagedEntry, 'core', sourceRelative)
  const linkTarget = relative(dirname(path), target).split('/').join('/')
  unlinkSync(path)
  symlinkSync(linkTarget, path)
}

function rebaseLinks(root: string, sourceRoot: string, stagedEntry: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isSymbolicLink()) rebaseLink(path, sourceRoot, stagedEntry)
    else if (entry.isDirectory()) rebaseLinks(path, sourceRoot, stagedEntry)
  }
}

const EXCLUDED_SOURCE_DIRECTORIES = new Set(['node_modules', '.git', '.desktop-build', '.dsh-build', '.vite', '.turbo', '.cache', 'coverage'])

const GENERATED_SOURCE_DIRECTORIES = new Set(['lib', 'dist', 'out', 'build'])

function copyDirectory(
  source: string, destination: string, outputRoot: string, sourceInput = true,
  coverage?: { readonly root: string; readonly paths: ReadonlySet<string> }, generatedArtifact = false,
): void {
  sourceDirectory(source, 'input directory')
  const copy = (input: string, output: string): void => {
    const name = relative(source, input)
    const parts = name === '' ? [] : name.split('/')
    if (name !== '') {
      const base = name.slice(name.lastIndexOf('/') + 1)
      if (input === outputRoot || input.startsWith(outputRoot + '/')
        || parts.some(part => part !== 'node_modules' && EXCLUDED_SOURCE_DIRECTORIES.has(part)
          && !(generatedArtifact && GENERATED_SOURCE_DIRECTORIES.has(part)))
        || (sourceInput && parts.includes('node_modules')) || base.startsWith('.huizuo-product-input-')
        || base === '.DS_Store' || base === '.env' || base.startsWith('.env.')
        || base.endsWith('.log') || base.endsWith('.tsbuildinfo')) return
    }
    const stat = lstatSync(input)
    // App lib/dist trees are delivered business sources; generated core libraries have separate artifact pins.
    if (coverage !== undefined && !stat.isDirectory()) {
      const sourceName = relative(coverage.root, input).split('/').join('/')
      const applicationSource = sourceName === 'app' || sourceName.startsWith('app/')
      if (generatedArtifact && !coverage.paths.has(sourceName)) {
        throw new Error(`huizuo adapter: unlisted generated artifact: ${sourceName}`)
      }
      if (!generatedArtifact && (applicationSource || !parts.some(part => GENERATED_SOURCE_DIRECTORIES.has(part)))
        && !coverage.paths.has(sourceName)) throw new Error(`huizuo adapter: unlisted source input: ${sourceName}`)
    }
    if (stat.isSymbolicLink()) {
      symlinkSync(readlinkSync(input), output)
      return
    }
    if (stat.isDirectory()) {
      mkdirSync(output, { recursive: true })
      for (const entry of readdirSync(input)) copy(join(input, entry), join(output, entry))
      return
    }
    if (!stat.isFile()) throw new Error(`huizuo adapter: unsupported source entry: ${input}`)
    copyFileSync(input, output)
    // codesign must be able to update the staged file; the source remains untouched and execute bits are preserved.
    chmodSync(output, stat.mode | 0o200)
  }
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source)) copy(join(source, entry), join(destination, entry))
}

function resetOutput(outputRoot: string): string {
  absolute(outputRoot, 'output root')
  if (existsSync(outputRoot)) {
    if (lstatSync(outputRoot).isSymbolicLink()) throw new Error('huizuo adapter: output must not be a link')
    const audit = join(outputRoot, ADAPTER_AUDIT_FILE)
    const saved: unknown = existsSync(audit) ? JSON.parse(readFileSync(audit, 'utf8')) : undefined
    if (!record(saved) || saved.schema !== 'huizuo-product-adapter-audit.v1') {
      throw new Error('huizuo adapter: refusing to replace an output not owned by this adapter')
    }
    rmSync(outputRoot, { recursive: true, force: true })
  }
  mkdirSync(dirname(outputRoot), { recursive: true })
  return mkdtempSync(join(dirname(outputRoot), '.huizuo-product-input-'))
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

const PROFILE_TEMPLATE_FILES = ['profile-cordis.patch.yml', 'profile-cordis.yml', 'profile-package.json',
  'profile-pnpm-workspace.yaml', 'profile-source-roots.json'] as const

/**
 * Hash the exact product template set for unsigned assembly or a signed-resource receipt.
 * @param root Packaged profile-template directory.
 * @returns File bytes, SHA-256 and modes without changing the templates.
 */
export function sealProfileTemplates(root: string): AdapterAudit['profileTemplates'] {
  const names = readdirSync(root).sort()
  if (JSON.stringify(names) !== JSON.stringify(PROFILE_TEMPLATE_FILES)) {
    throw new Error(`huizuo adapter: profile template set changed: ${names.join(',')}`)
  }
  return Object.fromEntries(names.map((name) => {
    const path = join(root, name)
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`huizuo adapter: profile template is not a regular file: ${name}`)
    return [name, { bytes: stat.size, sha256: hash(path), mode: stat.mode & 0o777 }]
  }))
}

function plistString(path: string, key: string): string {
  const text = readFileSync(path, 'utf8')
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`, 'u').exec(text)
  if (match?.[1] === undefined) throw new Error(`huizuo adapter: helper plist lacks ${key}`)
  return match[1]
}

function validateNativeInputs(config: ProductConfig): Readonly<Record<string, string>> {
  const native = config.nativeHelper
  const paths = {
    compilerReceipt: configFile(native.compilerReceipt),
    entitlements: configFile(native.entitlementsFile),
    helperPlistSource: configFile(native.infoPlistSourceFile),
    nativeHelperProvisioningProfileSource: configFile(native.provisioningProfileFile),
  }
  if (evidence(paths.compilerReceipt).sha256 !== native.compilerReceiptSha256
    || evidence(paths.helperPlistSource).sha256 !== native.infoPlistSha256
    || evidence(paths.nativeHelperProvisioningProfileSource).sha256 !== native.provisioningProfileSha256) {
    throw new Error('huizuo adapter: native receipt, Info.plist, or profile source differs from its pin')
  }
  readHuizuoHelperProfile(paths.nativeHelperProvisioningProfileSource, {
    bundleId: native.bundleId, teamId: native.teamId, entitlementsPath: paths.entitlements,
  })
  const receipt: unknown = JSON.parse(readFileSync(paths.compilerReceipt, 'utf8'))
  if (!record(receipt) || receipt.schemaVersion !== 1 || receipt.status !== native.signingStatus
    || receipt.desktopMacOS !== config.minimumMacOS || !record(receipt.productionHelper)
    || receipt.productionHelper.sha256 !== native.executableSha256 || !Array.isArray(receipt.inputs)
    || receipt.inputs.length !== Object.keys(native.compilerInputs).length) {
    throw new Error('huizuo adapter: native compiler receipt does not match the product policy')
  }
  const receiptSources = new Set<string>()
  for (const input of receipt.inputs) {
    if (!record(input) || typeof input.path !== 'string') throw new Error('huizuo adapter: invalid compiler receipt input')
    const name = input.path.split('/').at(-1)
    const pinned = Object.entries(native.compilerInputs).find(([path]) => path.endsWith(`/${name}`))
    if (pinned === undefined || input.sha256 !== pinned[1]) throw new Error('huizuo adapter: compiler receipt source pin differs')
    receiptSources.add(pinned[0])
  }
  if (receiptSources.size !== Object.keys(native.compilerInputs).length) throw new Error('huizuo adapter: compiler receipt sources are incomplete')
  const inputs: Record<string, string> = { ...paths }
  for (const [name, sha256] of Object.entries(native.compilerInputs)) {
    const path = configFile(name)
    if (evidence(path).sha256 !== sha256) throw new Error(`huizuo adapter: native source differs from its pin: ${name}`)
    inputs[name] = path
  }
  if (plistString(paths.helperPlistSource, 'CFBundleIdentifier') !== native.bundleId
    || plistString(paths.helperPlistSource, 'CFBundleExecutable') !== 'BaishangMembershipStore') {
    throw new Error('huizuo adapter: native helper bundle identity is invalid')
  }
  return inputs
}

/** The shipped publishing plugin has a production dependency outside the core package set. */
export function readHuizuoRuntimeDependencies(appRoot: string): Readonly<Record<string, string>> {
  const publisher: unknown = JSON.parse(readFileSync(join(appRoot, 'input/packages/dsh-platform-publish/package.json'), 'utf8'))
  const version = record(publisher) && record(publisher.dependencies) ? publisher.dependencies['playwright-core'] : undefined
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) {
    throw new Error('huizuo adapter: publishing dependency must have an exact release version')
  }
  return { 'playwright-core': version }
}

/** Assemble actual product resources and seal every final runtime file and link. */
export function prepareHuizuoProductInputs(options: HuizuoProductAdapterOptions): { environment: NodeJS.ProcessEnv; audit: AdapterAudit } {
  const configPath = options.configPath ?? join(APP_ROOT, 'config/huizuo-product.json')
  const config = readHuizuoProductConfig(configPath)
  const updateMode = config.updates?.mode ?? 'environment'
  const nativePaths = validateNativeInputs(config)
  const iconPaths = { png: configFile(config.icons.png), icns: configFile(config.icons.icns) }
  if (evidence(iconPaths.png).sha256 !== config.icons.pngSha256 || evidence(iconPaths.icns).sha256 !== config.icons.icnsSha256) {
    throw new Error('huizuo adapter: product icon differs from its approved pin')
  }
  const sourceRoot = options.sourceRoot ?? REPOSITORY_ROOT
  const identity = readHuizuoSourceIdentity(options.sourceManifestPath, sourceRoot)
  const buildArtifacts = options.buildArtifactManifestPath === undefined ? undefined
    : verifyHuizuoBuildArtifacts(options.buildArtifactManifestPath, sourceRoot)
  const runtime = readDesktopRuntime(sourceDirectory(options.runtimeRoot, 'dsh runtime'), true)
  if (runtime.release.version !== config.upstreamVersion) throw new Error('huizuo adapter: dsh runtime version does not match the upstream base')
  for (const [name, version] of Object.entries(readHuizuoRuntimeDependencies(options.appRoot ?? join(sourceRoot, 'app')))) {
    const dependency = join(options.runtimeRoot, 'node_modules', name), manifest = join(dependency, 'package.json')
    if (!existsSync(manifest)) throw new Error(`huizuo adapter: publishing dependency is missing: ${name}`)
    const actual: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
    if (!record(actual) || actual.name !== name || actual.version !== version) {
      throw new Error(`huizuo adapter: publishing dependency version differs: ${name}`)
    }
    let entry: string
    try { entry = createRequire(join(options.runtimeRoot, 'package.json')).resolve(name) }
    catch { throw new Error(`huizuo adapter: publishing dependency entry is missing: ${name}`) }
    if (!entry.startsWith(`${dependency}${sep}`) || !existsSync(join(dependency, 'index.mjs'))) {
      throw new Error(`huizuo adapter: publishing dependency import is unavailable: ${name}`)
    }
  }
  const outputRoot = options.outputRoot
  const staging = resetOutput(outputRoot)
  try {
    const resourcesRoot = join(staging, 'resources')
    const entryRoot = join(resourcesRoot, 'baishang-entry')
    const helpersRoot = join(staging, 'helpers')
    mkdirSync(join(entryRoot, 'core'), { recursive: true })
    mkdirSync(resourcesRoot, { recursive: true })
    mkdirSync(helpersRoot, { recursive: true })
    copyFileSync(iconPaths.png, join(resourcesRoot, 'icon.png'))
    copyFileSync(iconPaths.icns, join(resourcesRoot, 'icon.icns'))
    const coverage = { root: sourceRoot, paths: identity.paths }
    copyDirectory(options.appRoot ?? join(sourceRoot, 'app'), join(entryRoot, 'app'), outputRoot, true, coverage)
    copyDirectory(options.packagesRoot ?? join(sourceRoot, 'packages'), join(entryRoot, 'core', 'packages'), outputRoot, true, coverage)
    const distCoverage = buildArtifacts === undefined ? undefined : { root: sourceRoot, paths: buildArtifacts.fileSet }
    for (const name of ['harness-membership', 'dsh-horizon-membership-rc2']) {
      copyDirectory(join(options.packagesRoot ?? join(sourceRoot, 'packages'), name, 'dist'), join(entryRoot, 'core', 'packages', name, 'dist'), outputRoot, false, distCoverage, true)
    }
    if (options.appsRoot !== undefined) copyDirectory(options.appsRoot, join(entryRoot, 'core', 'apps'), outputRoot, true, coverage)
    else for (const name of ['desktop-host', 'cli']) copyDirectory(join(sourceRoot, 'apps', name), join(entryRoot, 'core', 'apps', name), outputRoot, true, coverage)
    // Electron serves the actual Web build from this physical path; the runtime descriptor seals its final bytes.
    copyDirectory(join(options.appsRoot ?? join(sourceRoot, 'apps'), 'web', 'dist'), join(entryRoot, 'core', 'apps', 'web', 'dist'), outputRoot, false, undefined, true)
    copyDirectory(options.vendorRoot ?? join(sourceRoot, 'vendor'), join(entryRoot, 'core', 'vendor'), outputRoot, true, coverage)
    copyDirectory(join(options.runtimeRoot, 'node_modules'), join(entryRoot, 'core', 'node_modules'), outputRoot, false)
    copyDirectory(options.templatesRoot ?? join(APP_ROOT, 'resources/profile-templates'), join(resourcesRoot, 'profile-templates'), outputRoot, true, coverage)
    const helperSource = options.helperApp ?? join(APP_ROOT, 'resources/BaishangMembershipStore.app')
    copyDirectory(helperSource, join(helpersRoot, 'BaishangMembershipStore.app'), outputRoot)
    cpSync(join(sourceRoot, 'package.json'), join(entryRoot, 'core', 'package.json'))
    for (const path of [join(entryRoot, 'app'), join(entryRoot, 'core', 'packages'), join(entryRoot, 'core', 'apps'), join(entryRoot, 'core', 'vendor')]) {
      rebaseLinks(path, sourceRoot, entryRoot)
    }
    const appNodeModules = join(entryRoot, 'app', 'node_modules')
    if (lstatSync(appNodeModules, { throwIfNoEntry: false }) !== undefined) {
      throw new Error('huizuo adapter: unmanaged app dependency tree is present')
    }
    symlinkSync('../core/node_modules', appNodeModules, 'dir')
    const membershipLinks = {
      'core/node_modules/@horizon/harness-membership': '../../packages/harness-membership',
      'core/node_modules/@baishang-ai/dsh-horizon-membership-rc2': '../../packages/dsh-horizon-membership-rc2',
      'core/node_modules/@baishang-ai/dsh-character-settings': '../../../app/input/packages/dsh-character-settings',
      'core/node_modules/@baishang-ai/dsh-local-materials-settings': '../../../app/input/packages/dsh-local-materials-settings',
      'core/node_modules/@baishang-ai/dsh-media-runtime-darwin-arm64': '../../../app/input/packages/dsh-media-runtime-darwin-arm64',
      'core/node_modules/@baishang-ai/dsh-ui-copy': '../../../app/input/packages/dsh-ui-copy',
      'core/node_modules/@deepseek-ai/dsh-browser-use': '../../packages/browser-use/browser-use',
    } as const
    for (const [name, target] of Object.entries(membershipLinks)) {
      const path = join(entryRoot, name)
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw new Error(`huizuo adapter: membership dependency collision: ${name}`)
      mkdirSync(dirname(path), { recursive: true })
      symlinkSync(target, path, 'dir')
    }
    for (const [name, target] of Object.entries({ packages: 'core/packages', vendor: 'core/vendor' })) {
      const path = join(entryRoot, name)
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw new Error(`huizuo adapter: flattened dependency collision: ${name}`)
      symlinkSync(target, path, 'dir')
    }
    const productName = options.target.platform === 'darwin' ? config.productName : config.windowsProductName
    const descriptor = writeDesktopRuntime(entryRoot, runtime.release, runtime.sharedPackages.map(entry => ({ ...entry, path: `core/${entry.path}` })), options.target, {
      buildId: identity.buildId, sourceRevision: identity.sourceRevision, patchIds: config.patchIds,
      rulesRevision: config.rulesRevision, toolInterfaceVersions: config.toolInterfaceVersions,
      skillRoots: ['app/input/preset/skills'],
    })
    if (descriptor.execution === undefined) throw new Error('huizuo adapter: runtime execution was not generated')
    const releaseInfoPath = join(resourcesRoot, 'release-info.json')
    writeJson(releaseInfoPath, {
      employee_version: config.employeeVersion, core_version: runtime.release.version, core_commit: config.upstreamCommit,
      namespace_policy: config.namespacePolicy, data_namespace_version: config.dataNamespaceVersion,
      arch: options.target.arch, minimum_macos: config.minimumMacOS, buildNumber: config.buildNumber,
      productName, appId: config.appId, membership: config.membership, updateMode,
      limitations: [
        'Unsigned resource assembly is not signing, notarization, installation, or live acceptance.',
        'No prior member credentials or shared provider key is included.',
      ],
      buildId: descriptor.execution.buildId, sourceRevision: descriptor.execution.sourceRevision,
    })
    const helperExecutable = join(helpersRoot, 'BaishangMembershipStore.app', 'Contents', 'MacOS', 'BaishangMembershipStore')
    const helperPlistPath = join(helpersRoot, 'BaishangMembershipStore.app', 'Contents', 'Info.plist')
    const helperProfilePath = join(helpersRoot, 'BaishangMembershipStore.app', 'Contents', 'embedded.provisionprofile')
    if (existsSync(helperProfilePath)) throw new Error('huizuo adapter: helper contains an unmanaged provisioning profile')
    copyFileSync(configFile(config.nativeHelper.provisioningProfileFile), helperProfilePath)
    chmodSync(helperProfilePath, 0o644)
    readHuizuoHelperProfile(helperProfilePath, {
      bundleId: config.nativeHelper.bundleId, teamId: config.nativeHelper.teamId,
      entitlementsPath: join(APP_ROOT, config.nativeHelper.entitlementsFile),
    })
    if (evidence(helperExecutable).sha256 !== config.nativeHelper.executableSha256
      || evidence(join(helperSource, 'Contents', 'MacOS', 'BaishangMembershipStore')).sha256 !== config.nativeHelper.executableSha256
      || (statSync(helperExecutable).mode & 0o111) === 0 || evidence(helperPlistPath).sha256 !== config.nativeHelper.infoPlistSha256
      || plistString(helperPlistPath, 'CFBundleIdentifier') !== config.nativeHelper.bundleId
      || plistString(helperPlistPath, 'CFBundleExecutable') !== 'BaishangMembershipStore') {
      throw new Error('huizuo adapter: native helper identity, plist, or executable mode changed')
    }
    const environment: AdapterEnvironment = {
      schema: 'huizuo-product-adapter-environment.v1', appId: config.appId, productName,
      artifactStem: config.artifactStem, displayVersion: config.employeeVersion, buildNumber: config.buildNumber,
      minimumMacOS: config.minimumMacOS, buildId: descriptor.execution.buildId, sourceRevision: descriptor.execution.sourceRevision,
      inputRoot: outputRoot, entryRoot: join(outputRoot, 'resources', 'baishang-entry'),
      releaseInfo: join(outputRoot, 'resources', 'release-info.json'),
      iconPng: join(outputRoot, 'resources', 'icon.png'), iconIcns: join(outputRoot, 'resources', 'icon.icns'),
      helperApp: join(outputRoot, 'helpers', 'BaishangMembershipStore.app'),
      helperEntitlements: join(APP_ROOT, config.nativeHelper.entitlementsFile), helperTeamId: config.nativeHelper.teamId,
      parentIdentifier: 'ai.baishang.desktop', nativeSigning: 'PENDING_CODEX', updateMode,
    }
    writeJson(join(staging, ADAPTER_ENVIRONMENT_FILE), environment)
    const audit: AdapterAudit = {
      schema: 'huizuo-product-adapter-audit.v1', environment, sourceManifestSha256: identity.sha256,
      profileTemplates: sealProfileTemplates(join(resourcesRoot, 'profile-templates')),
      files: {
        adapterEnvironment: evidence(join(staging, ADAPTER_ENVIRONMENT_FILE)), releaseInfo: evidence(releaseInfoPath),
        productIconPng: evidence(join(resourcesRoot, 'icon.png')), productIconIcns: evidence(join(resourcesRoot, 'icon.icns')),
        desktopRuntime: evidence(join(entryRoot, 'desktop-runtime.json')), nativeHelper: evidence(helperExecutable),
        nativeHelperSource: evidence(join(helperSource, 'Contents', 'MacOS', 'BaishangMembershipStore')),
        nativeHelperPlist: evidence(helperPlistPath), nativeHelperProvisioningProfile: evidence(helperProfilePath),
        config: evidence(configPath), sourceManifest: evidence(options.sourceManifestPath),
        ...(buildArtifacts === undefined ? {} : { buildArtifacts: evidence(buildArtifacts.path) }),
        ...Object.fromEntries(Object.entries(nativePaths).map(([name, path]) => [name, evidence(path)])),
      },
      sourceInputs: {
        config: configPath, sourceManifest: options.sourceManifestPath,
        ...(buildArtifacts === undefined ? {} : { buildArtifacts: buildArtifacts.path }),
        nativeHelperSource: join(helperSource, 'Contents', 'MacOS', 'BaishangMembershipStore'), ...nativePaths,
      },
      ...(buildArtifacts === undefined ? {} : { buildArtifacts: { path: buildArtifacts.path, sha256: buildArtifacts.sha256, sourceRoot } }),
    }
    writeJson(join(staging, ADAPTER_AUDIT_FILE), audit)
    renameSync(staging, outputRoot)
    return {
      environment: {
        HUIZUO_PRODUCT_INPUT: outputRoot, HUIZUO_PRODUCT_NAME: productName, HUIZUO_ARTIFACT_STEM: config.artifactStem,
        HUIZUO_DISPLAY_VERSION: config.employeeVersion, HUIZUO_BUILD_NUMBER: config.buildNumber,
        HUIZUO_BUILD_ID: descriptor.execution.buildId,
      },
      audit,
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

/** Validate sealed product input without reading credentials or contacting a service. */
export function readHuizuoProductInput(inputRoot: string): AdapterAudit {
  absolute(inputRoot, 'product input root')
  const raw: unknown = JSON.parse(readFileSync(join(inputRoot, ADAPTER_AUDIT_FILE), 'utf8'))
  const audit = raw as AdapterAudit
  if (!record(raw) || raw.schema !== 'huizuo-product-adapter-audit.v1') throw new Error('huizuo adapter: invalid input audit')
  if (!record(raw.environment) || raw.environment.parentIdentifier !== 'ai.baishang.desktop'
    || raw.environment.nativeSigning !== 'PENDING_CODEX') {
    throw new Error('huizuo adapter: input paths or native signing state changed after assembly')
  }
  const environment = audit.environment
  if (environment.inputRoot !== inputRoot || environment.entryRoot !== join(inputRoot, 'resources', 'baishang-entry')
    || environment.releaseInfo !== join(inputRoot, 'resources', 'release-info.json')
    || environment.iconPng !== join(inputRoot, 'resources', 'icon.png') || environment.iconIcns !== join(inputRoot, 'resources', 'icon.icns')
    || environment.helperApp !== join(inputRoot, 'helpers', 'BaishangMembershipStore.app')
    || environment.helperEntitlements.length === 0 || environment.helperTeamId !== '2U769JZG33'
    || !['environment', 'unconfigured'].includes(environment.updateMode)
    || environment.minimumMacOS !== '15.0' || environment.appId !== 'ai.baishang.desktop') {
    throw new Error('huizuo adapter: input paths or native signing state changed after assembly')
  }
  if (audit.buildArtifacts !== undefined) {
    const current = verifyHuizuoBuildArtifacts(audit.buildArtifacts.path, audit.buildArtifacts.sourceRoot)
    if (current.path !== audit.buildArtifacts.path || current.sha256 !== audit.buildArtifacts.sha256) {
      throw new Error('huizuo adapter: build artifact manifest changed after assembly')
    }
  }
  for (const [name, expected] of Object.entries(audit.files)) {
    const path = audit.sourceInputs[name] ?? (name === 'adapterEnvironment' ? join(inputRoot, ADAPTER_ENVIRONMENT_FILE)
      : name === 'releaseInfo' ? environment.releaseInfo
        : name === 'productIconPng' ? environment.iconPng
          : name === 'productIconIcns' ? environment.iconIcns
            : name === 'desktopRuntime' ? join(environment.entryRoot, 'desktop-runtime.json')
              : name === 'nativeHelper' ? join(environment.helperApp, 'Contents', 'MacOS', 'BaishangMembershipStore')
                : name === 'nativeHelperPlist' ? join(environment.helperApp, 'Contents', 'Info.plist')
                  : name === 'nativeHelperProvisioningProfile' ? join(environment.helperApp, 'Contents', 'embedded.provisionprofile') : undefined)
    if (path === undefined) throw new Error(`huizuo adapter: unknown evidence input ${name}`)
    const current = evidence(path)
    if (current.bytes !== expected.bytes || current.sha256 !== expected.sha256) throw new Error(`huizuo adapter: ${name} changed after assembly`)
  }
  if (JSON.stringify(sealProfileTemplates(join(inputRoot, 'resources', 'profile-templates'))) !== JSON.stringify(audit.profileTemplates)) {
    throw new Error('huizuo adapter: profile template bytes or mode changed after assembly')
  }
  if (plistString(join(environment.helperApp, 'Contents', 'Info.plist'), 'CFBundleIdentifier') !== 'ai.baishang.desktop.membership-store'
    || plistString(join(environment.helperApp, 'Contents', 'Info.plist'), 'CFBundleExecutable') !== 'BaishangMembershipStore') {
    throw new Error('huizuo adapter: native helper plist identity changed after assembly')
  }
  const descriptor = readDesktopRuntime(environment.entryRoot, true)
  if (descriptor.execution?.buildId !== environment.buildId || descriptor.execution.sourceRevision !== environment.sourceRevision) {
    throw new Error('huizuo adapter: runtime and adapter build identities differ')
  }
  const release = JSON.parse(readFileSync(environment.releaseInfo, 'utf8')) as { buildId?: string; sourceRevision?: string; employee_version?: string; buildNumber?: string; minimum_macos?: string; updateMode?: string }
  if (release.buildId !== environment.buildId || release.sourceRevision !== environment.sourceRevision
    || release.employee_version !== environment.displayVersion || release.buildNumber !== environment.buildNumber
    || release.minimum_macos !== environment.minimumMacOS || release.updateMode !== environment.updateMode) {
    throw new Error('huizuo adapter: release-info and adapter identities differ')
  }
  return audit
}

/** Verify all assembled runtime bytes, executable modes and links, not only the descriptor format. */
export async function verifyHuizuoProductInput(
  inputRoot: string, target?: { platform: NodeJS.Platform; arch: string },
): Promise<AdapterAudit> {
  const audit = readHuizuoProductInput(inputRoot)
  const runtime = readDesktopRuntime(audit.environment.entryRoot, true)
  if (target !== undefined && (runtime.platform !== target.platform || runtime.arch !== target.arch)) {
    throw new Error('huizuo adapter: runtime target changed after assembly')
  }
  await verifyDesktopRuntime(audit.environment.entryRoot, runtime.release.version, target ?? runtime)
  return audit
}

/** Resolve the application bundle filename while keeping upstream defaults when no adapter is active. */
export function productApplicationName(environment: NodeJS.ProcessEnv): string {
  return environment.HUIZUO_PRODUCT_NAME ?? 'DeepSeek Harness'
}

/** Resolve the artifact stem shared by DMG, ZIP, update metadata, and release records. */
export function productArtifactStem(environment: NodeJS.ProcessEnv): string {
  if (environment.HUIZUO_ARTIFACT_STEM !== undefined) return environment.HUIZUO_ARTIFACT_STEM
  if (environment.HUIZUO_PRODUCT_CONFIG !== undefined) {
    const config = JSON.parse(readFileSync(environment.HUIZUO_PRODUCT_CONFIG, 'utf8')) as { artifactStem?: string }
    if (config.artifactStem !== 'huizuo') throw new Error('huizuo adapter: invalid artifact stem')
    return config.artifactStem
  }
  return 'deepseek-harness'
}

/** Read the product display version separately from the upstream package semver. */
export function productDisplayVersion(environment: NodeJS.ProcessEnv): string | undefined {
  return environment.HUIZUO_DISPLAY_VERSION
}

/** Read the product build number separately from the upstream package semver. */
export function productBuildNumber(environment: NodeJS.ProcessEnv): string | undefined {
  return environment.HUIZUO_BUILD_NUMBER
}
