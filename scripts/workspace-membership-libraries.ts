/** Membership SDK directory identity shared by desktop package layout and document classification checks. */
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { load as loadYaml } from 'js-yaml'

/**
 * Read the validated positive and negative workspace declarations.
 * @param repositoryRoot - Directory containing pnpm-workspace.yaml.
 * @returns Workspace patterns in declaration order, including exclusions.
 * @throws When the workspace configuration cannot be read or has an invalid packages list.
 */
export function workspacePatterns(repositoryRoot: string): string[] {
  const config = loadYaml(readFileSync(join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8'))
  if (typeof config !== 'object' || config === null || !('packages' in config)
    || !Array.isArray(config.packages) || config.packages.length === 0
    || !config.packages.every((member: unknown): member is string => typeof member === 'string' && member.length > 0)) {
    throw new Error('pnpm-workspace.yaml: packages must be a non-empty list of workspace patterns')
  }
  return config.packages
}

/** Private package identities compiled by the product build and pinned by the desktop artifact verifier. */
const productLibraries = {
  'packages/harness-membership': '@horizon/harness-membership',
  'packages/dsh-horizon-membership-rc2': '@baishang-ai/dsh-horizon-membership-rc2',
}

/**
 * Locate the explicitly selected private libraries that ship with the desktop product.
 * @param repositoryRoot - Source root whose pnpm configuration and package manifests are checked.
 * @returns Repo-relative directories whose declaration, package name and private status agree.
 * @throws When the workspace configuration or an existing candidate manifest cannot be read or parsed.
 */
export function productMembershipLibraryDirs(repositoryRoot: string): Set<string> {
  const patterns = workspacePatterns(repositoryRoot)
  const dirs = new Set<string>()
  for (const [dir, name] of Object.entries(productLibraries)) {
    if (!patterns.includes(dir) || patterns.some(pattern => pattern.startsWith('!') && posix.matchesGlob(dir, pattern.slice(1)))) continue
    const path = join(repositoryRoot, dir, 'package.json')
    if (!existsSync(path)) continue
    const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof manifest === 'object' && manifest !== null && 'name' in manifest && manifest.name === name
      && 'private' in manifest && manifest.private === true) dirs.add(dir)
  }
  return dirs
}
