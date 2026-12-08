import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Installation anchor for a recorded profile with no globally installed bundles. */
export function installAnchorOf(home) {
  return join(home, '..', 'fixture-cli', 'package.json')
}

export function createFixtureInstall(home) {
  const anchor = installAnchorOf(home)
  mkdirSync(dirname(anchor))
  copyFileSync(new URL('../../../apps/cli/package.json', import.meta.url), anchor)
}
