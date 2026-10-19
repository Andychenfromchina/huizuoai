import { CAMPAIGN, readExistingCampaignBudgetSummary } from './campaign.js';

export const name = 'baishang-host-budget-summary';
export const inject = ['connection'];
export const ROUTE = '/api/baishang/maintenance/budget-summary';

// Host-maintenance API only; no ToolRuntime, credentials, files or model access.
export function budgetResponse(value) {
  const fields = ['cap_fen', 'spent_fen', 'reserved_fen', 'uncertain_fen', 'remaining_fen', 'operation_count', 'reserved_operation_count', 'uncertain_operation_count'];
  const valid = value?.status === 'KNOWN' && value.scope === 'OWNER_LEDGER_ONLY' &&
    value.grant_id === CAMPAIGN.grantId && value.cap_fen === CAMPAIGN.capFen &&
    ['ACTIVE', 'REVOKED', 'BREACHED'].includes(value.state) &&
    fields.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0) &&
    Number.isSafeInteger(value.spent_fen + value.reserved_fen + value.uncertain_fen) &&
    value.remaining_fen === Math.max(0, value.cap_fen - value.spent_fen - value.reserved_fen - value.uncertain_fen) &&
    value.reserved_operation_count + value.uncertain_operation_count <= value.operation_count;
  return {
    schema: 'baishang-host-budget-response.v1', campaignId: CAMPAIGN.grantId,
    // Local SQLite totals alone cannot close provider reconciliation or prove no remote work.
    status: 'UNKNOWN', realModelBudgetReady: false,
    reason: valid ? 'REMOTE_RECONCILIATION_REQUIRED' : 'OWNER_OR_COMPLETE_LOCAL_DATA_UNAVAILABLE',
    localLedgerStatus: valid ? 'KNOWN' : 'UNKNOWN', state: valid ? value.state : 'UNKNOWN',
    amounts: Object.fromEntries(fields.slice(0, 5).map(key => [key, valid ? value[key] : 'UNKNOWN'])),
    pendingOperations: { status: valid ? 'KNOWN' : 'UNKNOWN',
      reservedCount: valid ? value.reserved_operation_count : 'UNKNOWN',
      uncertainCount: valid ? value.uncertain_operation_count : 'UNKNOWN',
      totalCount: valid ? value.reserved_operation_count + value.uncertain_operation_count : 'UNKNOWN' },
    remoteInflight: 'UNKNOWN', coverage: 'OWNER_LEDGER_ONLY'
  };
}

export function apply(ctx) {
  // Native /api carrier applies Host/Origin fencing and browser authentication
  // before dispatch. Do not register a parallel raw WebServer route.
  return ctx.connection.fetch.register({
    path: ROUTE, methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' };
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers });
      if (new URL(request.url).search) return new Response('parameters not accepted', { status: 400, headers });
      let snapshot;
      try { snapshot = readExistingCampaignBudgetSummary(); } catch { /* Fail closed without leaking internal errors. */ }
      return Response.json(budgetResponse(snapshot), { headers });
    }
  });
}
