/** Shared Host wiring for the DeepSeek protocol adapter. */
import type { Context } from '@deepseek-ai/cordis';
import { type LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions } from './types.ts';
/** Construct an adapter after the shared Host dependencies have been attached. */
export type DeepSeekAdapterFactory<C extends DeepSeekConnectionOptions> = (options: DeepSeekAdapterOptions<C>) => LlmAdapter;
/**
 * Register one provider with request-local transport services and live retry policy.
 * @param ctx - provider plugin lifetime with the LLM registry injected.
 * @param provider - exact route owned by this plugin.
 * @param dependencies - provider-owned discovery, credential, and configuration callbacks.
 * @param adapterFactory - optional final composition around the shared Host wiring.
 */
export declare function registerDeepSeekProvider<C extends DeepSeekConnectionOptions>(ctx: Context, provider: string, dependencies: Pick<DeepSeekAdapterOptions<C>, 'options' | 'resolveAuth' | 'providerName' | 'discoverModels'>, adapterFactory?: DeepSeekAdapterFactory<C>): void;
//# sourceMappingURL=host.d.ts.map