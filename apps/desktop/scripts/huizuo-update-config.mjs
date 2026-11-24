/** Resolve the explicitly declared Huizuo update mode without inheriting upstream test services. */
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/**
 * Read the product-owned update mode; non-Huizuo packages retain the existing environment-owned behavior.
 * @param {NodeJS.ProcessEnv} environment Packaging environment with an optional exact product config path.
 * @returns {'environment' | 'unconfigured'} Environment-owned updates or an explicitly unconfigured product.
 */
export function resolveHuizuoUpdateMode(environment) {
  const path = environment.HUIZUO_PRODUCT_CONFIG
  if (path === undefined) return 'environment'
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error('desktop package: HUIZUO_PRODUCT_CONFIG must be a normalized absolute path')
  const config = JSON.parse(readFileSync(path, 'utf8'))
  const updates = config.updates
  if (updates === undefined) return 'environment'
  if (typeof updates !== 'object' || updates === null || Array.isArray(updates)
    || Object.keys(updates).length !== 1 || !['environment', 'unconfigured'].includes(updates.mode)) {
    throw new Error('desktop package: product updates.mode must be exactly "environment" or "unconfigured"')
  }
  return updates.mode
}
