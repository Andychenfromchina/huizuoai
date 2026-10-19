import { assertUsableApiKey, LlmError } from '@deepseek-ai/dsh-llm';
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment';
import { registerDeepSeekProvider, catalogModelInfo } from '@deepseek-ai/dsh-llm-deepseek';
import { plainOptions, resolveAdapterOptions } from "./config.js";
export { Config, plainOptions, resolveAdapterOptions } from "./config.js";
export const name = 'llm-deepseek-api-key';
export const inject = ['llm'];
const PROVIDER = 'deepseek-official';
export function apply(ctx, config) {
    const options = () => resolveAdapterOptions(plainOptions(config), launchEnvironmentOf(ctx));
    options();
    const resolveApiKey = async (connection) => {
        const ref = connection.apiKeyEnv;
        const credentials = ctx.get('credentials');
        if (credentials !== undefined) {
            const hit = await credentials.resolve(ref);
            if (hit !== undefined)
                return assertUsableApiKey(hit.value, 'llm-deepseek', ref);
        }
        throw new LlmError(`llm-deepseek: no API key for provider route "${PROVIDER}"; store ${ref} through the credentials`
            + ` service with member-authorized secure storage`, 'MISSING_CREDENTIAL');
    };
    ctx.llm.registerConfigurableProviders([
        { provider: PROVIDER, displayName: 'DeepSeek', settingsNs: ctx.fiber.entry?.options.id ?? name, settingsPath: [] },
    ]);
    registerDeepSeekProvider(ctx, PROVIDER, {
        options, providerName: 'DeepSeek',
        resolveAuth: async (connection) => ({ headers: { 'x-api-key': await resolveApiKey(connection) } }),
        discoverModels: (provider) => {
            const connection = options();
            return Promise.resolve(connection.models.map(model => catalogModelInfo(provider, model)));
        },
    });
}
//# sourceMappingURL=index.js.map