import type { Context } from '@deepseek-ai/cordis'

export const ACCOUNT: string
export const NAME: string

type ManagementRead = (input: object) => Promise<unknown>

export function browser(options?: {
  rows?: { rowKey: string; text: string; publishedAtText: string; thumbnailPresent: boolean }[]
  signedInAs?: string
  login?: boolean
  listFails?: boolean
  now?: number
  clock?: { now(): number; sleep(ms: number): Promise<void>; pollMs: number }
}): {
  driver: { readAccountManagement: ManagementRead }
  used: { inspectionOpened: string[]; inspectionClosed: number; listSnapshots: number; other: string[] }
}

export function registerChannelsReadTool(ctx: Context, root: string, adapter: {
  platforms: ['wechat_channels']
  readAccountManagement: ManagementRead
  upload(): Promise<never>
  submit(): Promise<never>
}): void
