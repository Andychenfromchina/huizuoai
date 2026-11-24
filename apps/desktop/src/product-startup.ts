/** Product-specific native entry selection recorded in the packaged manifest. */

/**
 * Select the existing React membership workspace instead of the retired upstream account welcome.
 * @param manifest Parsed packaged application manifest.
 * @returns True only for the explicitly marked Huizuo membership product.
 */
export function desktopMembershipWorkspace(manifest: unknown): boolean {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop product: invalid application manifest')
  if (!('huizuoMembership' in manifest)) return false
  if (manifest.huizuoMembership !== true) throw new Error('desktop product: invalid membership entry marker')
  return true
}
