import { registerMembershipSlots } from "./register-membership.js";
import { zh, en } from "./locales.js";
/** Services consumed by the plugin. */
export const inject = ['slots', 'locale', 'layout', 'remote', 'remote.membership', 'connection'];
/** Register locale-owned member surfaces and the completed-turn entry.
 * @param ctx - Client plugin context.
 */
export function apply(ctx) {
    ctx.effect(() => ctx.locale.register('membership', { zh, en }), 'ui-membership: dictionaries');
    registerMembershipSlots(ctx);
}
//# sourceMappingURL=index.js.map