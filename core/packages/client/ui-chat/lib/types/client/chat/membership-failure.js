const operations = ['account_state', 'verify_session', 'authorize', 'key', 'sending', 'proxy_dispatch', 'unknown', 'usage_received', 'usage', 'cancel', 'request_recovery', 'ledger_list', 'ledger_detail', 'wallet', 'notifications', 'notification_ack', 'password_login', 'logout', 'sms_request', 'sms_verify', 'other'];
const accountFields = ['account', 'access', 'account.availableCny', 'account.reservedCny', 'account.status', 'account.frozen', 'account.rechargeRequired', 'account.freezeKind', 'account.effectiveStatus', 'account.state', 'account.canLogin', 'account.canTopup', 'account.reason', 'account.stateLabel', 'account.nextAction', 'account.supportReferenceNo', 'account.freezeReason', 'account.frozenCny', 'access.code', 'access.canAuthorize', 'access.officialKeyStatus', 'access.rechargeRequired', 'access.nextAction', 'access.topupReason', 'contractVersion', 'key', 'key.status', 'key.origin'];
const accountRules = ['object', 'signed_decimal_9', 'unsigned_decimal_9', 'nonempty_string', 'boolean', 'freeze_kind_enum', 'effective_status_enum', 'account_state_enum', 'string', 'nullable_string', 'access_code_enum', 'access_action_enum', 'topup_reason_enum', 'authorize_requires_active_login', 'login_requires_allowed_status', 'login_forbids_restricted_effective_status', 'topup_requires_login_reason_and_effective_status', 'contract_version', 'key_origin_enum'];
const rateCodes = ['RATE_LIMITED', 'RATE_LIMIT_EXCEEDED', 'TOO_MANY_REQUESTS'];
const providerRateCode = 'PROXY_UPSTREAM_RATE_LIMITED';
const balanceCodes = ['INSUFFICIENT_MEMBER_BALANCE', 'MEMBER_RECHARGE_REQUIRED', 'RECHARGE_REQUIRED'];
const historicalLimitCodes = ['MEMBER_IN_FLIGHT_LIMIT_EXCEEDED', 'MEMBER_PROVIDER_RISK_LIMIT_EXCEEDED'];
const policyCodes = ['BILLING_POLICY_NOT_SUPPORTED', 'BILLING_POLICY_NOT_ENABLED', 'BILLING_POLICY_MISMATCH', 'BILLING_POLICY_STATE_INVALID', 'MEMBERSHIP_AUTHORIZATION_CONTRACT_INVALID', 'RC2_CONTRACT_NOT_ENABLED'];
/** Interpret only T3's fixed suffix; this is presentation, never retry authorization. */
export function membershipFailureMessage(message, t) {
    const code = /^([A-Z][A-Z0-9_]+)(?: |$)/.exec(message)?.[1];
    const keyNotExportable = /^IMPORTED_OFFICIAL_KEY_NOT_EXPORTABLE(?:\s|$)/.test(message);
    const keyOpening = /^OFFICIAL_KEY_REBIND_REQUIRED(?:\s|$)/.test(message);
    if (message.length > 1024)
        return keyOpening || keyNotExportable || code?.startsWith('MEMBERSHIP_') || message.includes('[sdk.local_') ? t('message.membership.unknown') : undefined;
    const account = /\[sdk\.local_account_contract;site=(account_state|verify_session);field=([A-Za-z.]+);type=(undefined|null|array|object|string|number|boolean|bigint|symbol|function);rule=([a-z0-9_]+)\]/.exec(message);
    const validAccount = code === 'MEMBERSHIP_ACCOUNT_CONTRACT_INVALID' && account && accountFields.includes(account[2]) && accountRules.includes(account[4]);
    const api = /\[sdk\.local_api;operation=([a-z_]+);kind=(http|transport|parse);http=(none|[1-5][0-9]{2});media=(json|other|unknown)(?:;stage=(before_provider|after_provider|read);code=([A-Z][A-Z0-9_]+)(?:;retryAfterSeconds=(0|[1-9][0-9]{0,5}))?)?\]$/.exec(message);
    const operation = operations.find(value => value === api?.[1]);
    // A transport failure has no observed HTTP response. Do not expose synthetic 502.
    const prefix = api ? message.slice(0, api.index) : '';
    const stage = operation && (['authorize', 'key', 'sending'].includes(operation) ? 'before_provider'
        : ['proxy_dispatch', 'usage', 'unknown', 'usage_received'].includes(operation) ? 'after_provider' : 'read');
    const validApi = api && operation && code && (!api[5] || (api[5] === stage && api[6] === code))
        && (prefix === code + ' ' || (validAccount && prefix === code + ' ' + account[0] + ' '))
        && (api[2] === 'transport' ? api[3] === 'none' && api[4] === 'unknown' : api[3] !== 'none');
    if (keyNotExportable) {
        if (message !== code && !(validApi && operation === 'key' && api[2] === 'http' && api[3] === '409'))
            return t('message.membership.unknown');
        return t('message.membership.keyNotExportable') + (validApi ? ' · HTTP 409' : '') + ' ' + t('message.membership.keySupport');
    }
    if (keyOpening) {
        if (message !== code && !(validApi && ['account_state', 'authorize', 'key', 'sending'].includes(operation) && api[2] === 'http' && ['403', '409'].includes(api[3])))
            return t('message.membership.unknown');
        let reason = t('message.membership.keyOpening');
        if (validApi) {
            reason += ' · ' + t(`message.membership.operation.${operation}`) + ' · HTTP ' + api[3];
            if (api[5])
                reason += ' · ' + t(`message.membership.stage.${api[5]}`);
        }
        return reason + ' ' + t('message.membership.keySupport');
    }
    let reason;
    if (validApi) {
        reason = api[2] === 'transport' ? t('message.membership.transport')
            : api[2] === 'parse' ? t('message.membership.parse')
                : api[3] === '401' ? t('message.membership.login')
                    : api[3] === '403' ? t('message.membership.denied')
                        : balanceCodes.includes(code) ? t('message.membership.balance')
                            : historicalLimitCodes.includes(code) ? t('message.membership.historicalLimit')
                                : policyCodes.includes(code) ? t('message.membership.policy')
                                    : code === providerRateCode ? t('message.membership.providerRateLimited')
                                        : api[3] === '429' ? t(rateCodes.includes(code) ? 'message.membership.rateLimited' : 'message.membership.rateUnknown')
                                            : t('message.membership.http');
        reason += ' · ' + t(`message.membership.operation.${operation}`);
        if (api[3] !== 'none')
            reason += ' · HTTP ' + api[3];
        if (api[5])
            reason += ' · ' + t(`message.membership.stage.${api[5]}`);
        if (rateCodes.includes(code) || code === providerRateCode || balanceCodes.includes(code) || historicalLimitCodes.includes(code))
            reason += ' · ' + code;
        if (api[7])
            reason += ' · ' + t('message.membership.retryAfter', { seconds: api[7] });
    }
    else {
        if (rateCodes.includes(code ?? ''))
            reason = t('message.membership.rateLimited') + ' · ' + code;
        else if (code === providerRateCode)
            reason = t('message.membership.providerRateLimited') + ' · ' + code;
        else if (balanceCodes.includes(code ?? ''))
            reason = t('message.membership.balance');
        else if (historicalLimitCodes.includes(code ?? ''))
            reason = t('message.membership.historicalLimit') + ' · ' + code;
        else if (policyCodes.includes(code ?? ''))
            reason = t('message.membership.policy');
        else {
            switch (code) {
                case 'MEMBERSHIP_API_FAILED':
                    reason = t('message.membership.unavailable');
                    break;
                case 'MEMBERSHIP_ACCOUNT_CONTRACT_INVALID':
                    reason = t('message.membership.contract');
                    break;
                case 'MEMBERSHIP_LOGIN_REQUIRED':
                case 'MEMBERSHIP_SESSION_REQUIRED':
                case 'MEMBERSHIP_SESSION_EXPIRED':
                    reason = t('message.membership.login');
                    break;
                case 'MEMBERSHIP_READ_ABORTED':
                case 'MEMBERSHIP_REQUEST_ABORTED':
                    reason = t('message.membership.cancelled');
                    break;
                case 'MEMBERSHIP_SESSION_CHANGED':
                case 'MEMBERSHIP_ACCOUNT_MISMATCH':
                case 'MEMBERSHIP_READ_SESSION_CHANGED':
                    reason = t('message.membership.changed');
                    break;
                case 'MEMBERSHIP_DIRECT_STREAM_FAILED':
                    reason = t('message.membership.unknown');
                    break;
                default: return code?.startsWith('MEMBERSHIP_') || message.includes('[sdk.local_') ? t('message.membership.unknown') : undefined;
            }
        }
    }
    // Retain R11's bounded field diagnosis, never an arbitrary response or value.
    if (validAccount && (validApi || message === code + ' ' + account[0])) {
        reason += ' · ' + t('message.membership.field', { field: account[2], rule: account[4] });
    }
    return reason + ' ' + t('message.membership.checkHint');
}
//# sourceMappingURL=membership-failure.js.map