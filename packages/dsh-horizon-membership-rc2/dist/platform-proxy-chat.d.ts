import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions } from '@deepseek-ai/dsh-llm-deepseek'
import { type MembershipMessagesBinding } from './index.js'
/** Preserve direct-key Messages while selecting the server-owned Chat proxy for a platform-only Host. */
export declare function createPlatformMembershipAdapter<C extends DeepSeekConnectionOptions>(
  direct: LlmAdapter,
  native: DeepSeekAdapterOptions<C>,
  binding: MembershipMessagesBinding,
): LlmAdapter
