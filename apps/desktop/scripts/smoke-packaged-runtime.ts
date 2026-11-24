/** Validate the assembled application, including native Office conversion outside ASAR. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokeHuizuoPackagedRuntime, smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { readPrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { resolveDesktopPackageTarget } from './package-target.ts'
import { productApplicationName, verifyHuizuoProductInput } from './huizuo-product-adapter.ts'
import { verifyHuizuoNestedHelper } from '../src/huizuo-signed-helper.ts'
import { resolveMacOSSigningEnvironment } from './desktop-release-environment.mjs'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const selected = resolveDesktopPackageTarget(target)
const windows = target === 'win-x64'
const productName = productApplicationName(process.env)
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const application = windows ? join(artifacts, 'win-unpacked')
  : join(artifacts, target === 'mac-arm64' ? 'mac-arm64' : 'mac', `${productName}.app`, 'Contents')
const resources = join(application, windows ? 'resources' : 'Resources')
const executable = join(application, windows ? `${productName}.exe` : join('MacOS', productName))
const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version, selected)
if (windows && !values.unsigned) await verifyWindowsCode(application)
if (process.env.HUIZUO_PRODUCT_INPUT !== undefined) {
  const audit = await verifyHuizuoProductInput(process.env.HUIZUO_PRODUCT_INPUT, selected)
  const entryRoot = join(resources, 'baishang-entry')
  const productDescriptor = await verifyDesktopRuntime(entryRoot, readDesktopRuntime(entryRoot, true).release.version, selected)
  const membershipRuntime = await import(pathToFileURL(join(entryRoot, 'app', 'membership-runtime.mjs')).href) as {
    readonly createDesktopDeepSeekEntry?: unknown
  }
  if (typeof membershipRuntime.createDesktopDeepSeekEntry !== 'function') {
    throw new Error('desktop package: membership runtime entry is not importable from the packaged dependency tree')
  }
  const membershipStartup = await import(pathToFileURL(join(entryRoot, 'app', 'electron-membership-startup.mjs')).href) as {
    readonly createElectronMembershipStartup?: unknown
  }
  if (typeof membershipStartup.createElectronMembershipStartup !== 'function') {
    throw new Error('desktop package: membership startup is not importable from the packaged dependency tree')
  }
  process.stdout.write('desktop product: membership runtime and startup imports passed without creating a Host or calling a service\n')
  const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
  if (hash(join(resources, 'icon.icns')) !== audit.files.productIconIcns!.sha256) {
    throw new Error('desktop package: packaged product icon differs from the sealed product input')
  }
  const templateRoot = join(resources, 'profile-templates')
  if (JSON.stringify(readdirSync(templateRoot).sort()) !== JSON.stringify(Object.keys(audit.profileTemplates).sort())) {
    throw new Error('desktop package: packaged profile template set differs from the sealed product input')
  }
  for (const [name, expected] of Object.entries(audit.profileTemplates)) {
    const path = join(templateRoot, name)
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expected.bytes
      || (stat.mode & 0o777) !== expected.mode || hash(path) !== expected.sha256) {
      throw new Error(`desktop package: packaged profile template changed: ${name}`)
    }
  }
  const helperApp = join(application, 'Helpers', 'BaishangMembershipStore.app')
  if (!windows && !values.unsigned) {
    const receiptPath = process.env.HUIZUO_SIGNED_HELPER_RECEIPT
    if (receiptPath === undefined) throw new Error('desktop package: signed helper receipt is required for signed smoke')
    await verifyHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: resolveMacOSSigningEnvironment(process.env) })
  } else {
    const helperRoot = join(helperApp, 'Contents')
    if (hash(join(helperRoot, 'MacOS', 'BaishangMembershipStore')) !== audit.files.nativeHelper!.sha256
      || hash(join(helperRoot, 'Info.plist')) !== audit.files.nativeHelperPlist!.sha256) {
      throw new Error('desktop package: unsigned helper differs from the sealed compiler input')
    }
  }
  if (hash(join(resources, 'release-info.json')) !== audit.files.releaseInfo!.sha256) {
    throw new Error('desktop package: packaged release-info differs from the sealed product input')
  }
  if (!windows) {
    const plistValue = (key: string): string => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(application, 'Info.plist')], { encoding: 'utf8' }).trim()
    const expected = {
      CFBundleIdentifier: audit.environment.appId, CFBundleName: audit.environment.productName,
      CFBundleExecutable: audit.environment.productName, CFBundleShortVersionString: audit.environment.displayVersion,
      CFBundleVersion: audit.environment.buildNumber, LSMinimumSystemVersion: audit.environment.minimumMacOS,
      CFBundleIconFile: 'icon.icns',
    }
    for (const [key, value] of Object.entries(expected)) {
      if (plistValue(key) !== value) throw new Error(`desktop package: packaged ${key} differs from the product input`)
    }
  }
  const primaryRoot = join(resources, 'runtime', 'primary-runtime')
  const dependencies = workspaceDependencyPaths(primaryRoot, await readPrimaryRuntime(primaryRoot))
  if (dependencies.node === undefined) throw new Error('desktop product: packaged primary runtime has no independent Node')
  await smokeHuizuoPackagedRuntime({ archiveRoot: join(resources, 'app.asar', 'dsh'), entryRoot,
    node: dependencies.node, resourcesRuntime: join(resources, 'runtime'), archiveDescriptor: descriptor, productDescriptor })
} else {
  await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor)
}
