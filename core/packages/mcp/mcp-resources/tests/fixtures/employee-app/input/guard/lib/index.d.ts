import type { Context } from '@deepseek-ai/cordis'
export const name: 'baishang-employee-runtime-guard'
export const inject: ['tools', 'systemPrompt']
export const EMPLOYEE_BOUNDARY: string
export function apply(ctx: Context, config?: {
  workspaceFilesOnly?: boolean
  workspaceRoot?: string
  businessTools?: readonly string[]
  mcpTools?: readonly { serverName: string; toolName: string }[]
}): void
