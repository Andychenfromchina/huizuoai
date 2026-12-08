/**
 * Mount the generated video API while the HuiZuo desktop video service is active.
 * @module @deepseek-ai/dsh-video-settings/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import videoSettingsRemote from '@deepseek-ai/dsh-video-settings/remote'

/** The gateway owns the Remote namespace and its lifetime. */
export const inject = ['remote']

/**
 * Register the video service's browser codecs with the active gateway.
 * @param ctx - Desktop plugin context with the scoped Remote gateway.
 * @returns Disposer for this instance of the video namespace.
 */
export function apply(ctx: Context): Promise<() => Promise<void>> {
  return ctx.remote.$mount(videoSettingsRemote)
}
