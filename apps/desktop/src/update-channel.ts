/** Resolve the update channel sealed into the installed application manifest. */

/** Installer-owned channel, independent of release version and upload environment. */
export type DesktopUpdateChannel = 'nightly' | 'latest'

/**
 * Read the packaged channel; older manifests retain their existing nightly behavior.
 * @param manifest Parsed application manifest.
 * @returns Validated channel. Invalid explicit values reject instead of changing feeds.
 */
export function desktopUpdateChannel(manifest: unknown): DesktopUpdateChannel {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  if (!('dshDesktopUpdateChannel' in manifest)) return 'nightly'
  const channel = manifest.dshDesktopUpdateChannel
  if (channel !== 'nightly' && channel !== 'latest') throw new Error('desktop update: invalid packaged channel')
  return channel
}

/** Product-owned update behavior sealed by the builder; absent metadata retains environment-owned updates. */
export type DesktopProductUpdateMode = 'environment' | 'unconfigured'

/**
 * Read the packaged product update mode without assuming an upstream feed exists.
 * @param manifest Parsed application manifest.
 * @returns Environment-owned updates or an explicitly unconfigured product.
 */
export function desktopProductUpdateMode(manifest: unknown): DesktopProductUpdateMode {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  if (!('huizuoUpdateMode' in manifest)) return 'environment'
  const mode = manifest.huizuoUpdateMode
  if (mode !== 'environment' && mode !== 'unconfigured') throw new Error('desktop update: invalid packaged product update mode')
  return mode
}
