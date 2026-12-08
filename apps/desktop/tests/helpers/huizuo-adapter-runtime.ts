import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function put(path: string, contents: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, contents, { mode: 0o600 })
}

export function makeRuntime(root: string): string {
  const runtime = join(root, 'runtime')
  for (const name of ['dsh', 'dsh-desktop-host']) {
    put(join(runtime, 'node_modules/@deepseek-ai', name, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, version: '0.2.2-rc.1' }))
  }
  put(join(runtime, 'node_modules/@deepseek-ai/dsh/lib/typert.host.js'), 'export const schema = true\n')
  put(join(runtime, 'node_modules/@deepseek-ai/dsh/lib/typert.host.d.ts'), 'export declare const schema: boolean\n')
  put(join(runtime, 'node_modules/playwright-core/package.json'), JSON.stringify({ name: 'playwright-core', version: '1.61.1', main: 'index.js' }))
  put(join(runtime, 'node_modules/playwright-core/index.js'), 'exports.chromium = {}\n')
  put(join(runtime, 'node_modules/playwright-core/index.mjs'), 'export const chromium = {}\n')
  put(join(runtime, 'desktop-runtime.json'), JSON.stringify({
    schemaVersion: 1, release: { schemaVersion: 1, version: '0.2.2-rc.1', hostProtocolVersion: 4, nodeVersion: '24.19.0', pnpmVersion: '11.7.0' },
    platform: 'darwin', arch: 'arm64',
    sharedPackages: ['dsh', 'dsh-desktop-host'].map(name => ({ name: `@deepseek-ai/${name}`, version: '0.2.2-rc.1', path: `node_modules/@deepseek-ai/${name}` })), files: [],
  }))
  return runtime
}

export function makePublishingConsumer(root: string): void {
  put(join(root, 'app/input/packages/dsh-platform-publish/package.json'), JSON.stringify({ name: '@baishang-ai/dsh-platform-publish', dependencies: { 'playwright-core': '1.61.1' } }))
  put(join(root, 'app/input/packages/dsh-platform-publish/lib/dependency-probe.mjs'), "export async function load() { return import('playwright-core') }\n")
}
