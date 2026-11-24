/** Product display metadata kept separate from the updater's package SemVer. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface DesktopProductRelease {
  readonly productName: string
  readonly displayVersion: string
  readonly buildNumber: string
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read the sealed product release-info when one is installed.
 * @param resourcesRoot - Packaged resources directory.
 * @returns Product display fields, or undefined for an upstream shell without product metadata.
 */
export function readDesktopProductRelease(resourcesRoot: string): DesktopProductRelease | undefined {
  let value: unknown
  try { value = JSON.parse(readFileSync(join(resourcesRoot, 'release-info.json'), 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (!record(value) || value.appId !== 'ai.baishang.desktop' || value.productName !== '汇作AI'
    || typeof value.employee_version !== 'string' || !/^\d+\.\d+\.\d+\.\d+\.\d+$/u.test(value.employee_version)
    || typeof value.buildNumber !== 'string' || !/^[1-9][0-9]*$/u.test(value.buildNumber)
    || value.buildNumber !== value.employee_version.split('.').at(-1)) {
    throw new Error('desktop product: invalid release-info display identity')
  }
  return { productName: value.productName, displayVersion: value.employee_version, buildNumber: value.buildNumber }
}

/**
 * Apply product branding only to About copy, retaining the shell's existing locale grammar.
 * @param messages - Locale dictionary selected by the shell.
 * @param release - Optional packaged product identity.
 * @returns About labels for the selected product.
 */
export function desktopAboutMessages<T extends { aboutMenu: string, aboutProduct: string }>(
  messages: T, release: DesktopProductRelease | undefined,
): T {
  const productName = release?.productName ?? 'Huizuo Harness'
  return { ...messages,
    aboutMenu: messages.aboutMenu.replaceAll('Huizuo Harness', productName).replaceAll('汇作AI', productName),
    aboutProduct: productName }
}
