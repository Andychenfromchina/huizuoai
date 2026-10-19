/** Search remains visible but cannot bypass membership through a provider credential. */
import { WebError } from '@deepseek-ai/dsh-web';

export const name = 'membership-web-search-admission';
export const inject = ['web'];

export function apply(ctx) {
  ctx.effect(() => ctx.web.registerSearchAdmission(() => {
    throw new WebError(
      '会员联网搜索尚未接通授权与用量结算，本次未发起搜索。请勿声称已搜索或据此编造来源。',
      'MEMBERSHIP_WEB_SEARCH_NOT_WIRED',
    );
  }));
}
