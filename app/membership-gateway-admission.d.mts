import type { Context } from '@deepseek-ai/cordis'

/** Stable identity used by the Host profile. */
export const name: 'membership-gateway-admission'

/** Services the gateway admission plugin requires. */
export const inject: string[]

/** Register the original membership guards for gateway calls and events. */
export function apply(ctx: Context): void
