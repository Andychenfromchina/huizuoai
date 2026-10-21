import type { Context } from '@deepseek-ai/cordis'
export const name: 'baishang-preset-tools'
export const inject: ['tools']
export function apply(ctx: Context, config: {
  allow: readonly string[]
  localFiles: boolean
  mcpTools?: readonly { serverName: string; toolName: string }[]
}): void
