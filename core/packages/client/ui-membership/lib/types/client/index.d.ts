/** Native membership presentation through the generated safe Remote projection. */
import type { Context } from '@deepseek-ai/cordis';
import { type MembershipKey } from './locales.ts';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface LocaleNamespaceMap {
        membership: MembershipKey;
    }
}
/** Services consumed by the plugin. */
export declare const inject: string[];
/** Register locale-owned member surfaces and the completed-turn entry.
 * @param ctx - Client plugin context.
 */
export declare function apply(ctx: Context): void;
//# sourceMappingURL=index.d.ts.map