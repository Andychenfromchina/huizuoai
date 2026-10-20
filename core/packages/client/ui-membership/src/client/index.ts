/** Native membership presentation through the generated safe Remote projection. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { registerMembershipSlots } from './register-membership.ts'
import { zh, en, type MembershipKey } from './locales.ts'
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { membership: MembershipKey }
}
/** Services consumed by the plugin. */
export const inject = ['slots', 'locale', 'layout', 'remote', 'remote.membership', 'connection']
/** Register locale-owned member surfaces and the completed-turn entry.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('membership', { zh, en }), 'ui-membership: dictionaries')
  registerMembershipSlots(ctx)
}
