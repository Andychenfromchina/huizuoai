import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions } from '@deepseek-ai/dsh-llm-deepseek'

/** Host-provided credentials and transport for the server-owned Chat route. */
export interface DeepSeekChatAdapterOptions extends Omit<DeepSeekAdapterOptions,
  'resolveAuth' | 'messagesFetch' | 'requireCompleteUsage' | 'onMessagesUsageEvidence' | 'imageTransport'> {
  resolveApiKey(connection: DeepSeekConnectionOptions): Promise<string>
  fetch?: typeof globalThis.fetch
}

/** DSH 0.1.2 Chat adapter carried as an internal RC2 transport resource. */
export declare class DeepSeekAdapter extends LlmAdapter {
  constructor(options: DeepSeekChatAdapterOptions)
}
