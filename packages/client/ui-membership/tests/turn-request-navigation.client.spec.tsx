// @vitest-environment jsdom
/** The original request remains selected when navigation unmounts its conversation entry. */
import { useState, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {} from '../src/client/index.ts'
import type { MemberTurnRequestsResult, MemberTurnRequestLedgerPageResult } from '../src/types.ts'
import type { MemberFeeProps } from '../src/client/membership.ts'
import { MemberFee } from '../src/client/MemberFee.tsx'
import { MemberTurnRead } from '../src/client/MemberTurnRead.tsx'
import { MemberReads } from '../src/client/member-reads.ts'
import { MembershipSessionDisplay } from '../src/client/session-display.ts'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh)
const query = { sessionId: 'session-5710aee6-b1f9-4169-8a49-9203bf5a95a9' as MemberFeeProps['sessionId'], turnStartSeq: 10 }
const requestId = 'a6059631-197c-434a-8646-1faaa7ff9b47'
const identity = { memberId: 'navigation-fixture', revision: 1 }
const result: RemoteResult<MemberTurnRequestsResult> = { ok: true, value: {
  ...identity, query, totalCny: null, coverage: 'known_main_compaction_and_auto_review_requests_only',
  attempts: [{ requestId, turn: 1, stepStartSeq: 59, callKind: 'main', compaction: null,
    directUsage: { source: 'local_request', lifecycle: 'unknown', receipt: null } }],
} }
const instances: MemberReads[] = []
afterEach(() => { cleanup(); for (const reads of instances.splice(0)) reads.dispose() })

function setup() {
  const pending = Promise.withResolvers<RemoteResult<MemberTurnRequestsResult>>()
  const turnRequests = vi.fn(() => pending.promise)
  const turnRequestLedgerPage = vi.fn(async (): Promise<RemoteResult<MemberTurnRequestLedgerPageResult>> => ({ ok: true, value: {
    ...identity, query, requestId,
    page: { contractVersion: '2026-09-23.member-ledger.1', items: [], nextCursor: null, hasMore: false },
  } }))
  const ledgerPage = vi.fn(async () => ({ok:true,value:{...identity,filters:{type:'manual_topup'},page:{items:[],hasMore:false,nextCursor:null}}}))
  const ctx = new Context()
  ctx.provide('remote', { membership: { turnRequests, turnRequestLedgerPage, ledgerPage } } as unknown as Context['remote'])
  const session = new MembershipSessionDisplay(ctx)
  session.source.update(state => { state.display = {
    schemaVersion: 1, revision: identity.revision, status: 'authenticated',
    identity: { memberId: identity.memberId, maskedPhone: '138****0000' }, availableCny: null,
  } })
  const reads = new MemberReads(ctx, session)
  instances.push(reads)
  const useMembership: MemberFeeProps['useMembership'] = selector =>
    selector(useSyncExternalStore(session.source.subscribe, session.source.getSnapshot))
  function Navigation() {
    const [opened, setOpened] = useState(false)
    const view = useSyncExternalStore(reads.source.subscribe, reads.source.getSnapshot)
    // This focused fixture supplies the seats consumed by MemberFee; the shell's
    // unrelated session/global seats are outside the navigation behavior under test.
    const feeProps: Pick<MemberFeeProps, 'sessionId' | 'seq' | 'openFile' | 'turn' | 'useMembership' | 't' | 'openTurn'> = {
      sessionId: query.sessionId, seq: query.turnStartSeq, openFile: vi.fn(),
      turn: { start: { seq: 10 } } as MemberFeeProps['turn'], useMembership, t,
      openTurn: (selected, expected) => { void reads.openTurn(selected, expected); setOpened(true) },
    }
    return opened
      ? view.turn.query ? <MemberTurnRead state={view.turn} actions={reads} t={t} /> : <p>普通账单</p>
      : <MemberFee {...feeProps as MemberFeeProps} />
  }
  render(<Navigation />)
  return { pending, turnRequests, turnRequestLedgerPage, session, reads, ledgerPage }
}

it('keeps the original UNKNOWN request through source-entry unmount and closes only explicitly', async () => {
  const { pending, turnRequests, turnRequestLedgerPage, reads } = setup()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('member.turnRequests') })) })
  expect(turnRequests).toHaveBeenCalledExactlyOnceWith(query, identity.memberId, identity.revision)
  await act(async () => { pending.resolve(result) })
  expect(screen.getByRole('button', { name: new RegExp(requestId) })).toBeTruthy()
  expect(screen.getByText(t('member.directUsage.unknown'))).toBeTruthy()
  expect(reads.source.getSnapshot().turn.query).toEqual(query)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(requestId) })) })
  expect(turnRequestLedgerPage).toHaveBeenCalledExactlyOnceWith(query, requestId, null, identity.memberId, identity.revision)
  expect(reads.source.getSnapshot().turn.attempts[0]?.directUsage).toEqual({ source: 'local_request', lifecycle: 'unknown', receipt: null })
  expect(screen.getByText(t('member.requestDebitMissing'))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: t('member.allLedger') }))
  expect(reads.source.getSnapshot().turn.query).toBeNull()
})

it.each(['revision', 'member'] as const)('invalidates selection on %s change and ignores the old reply', async kind => {
  const { pending, session, reads } = setup()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('member.turnRequests') })) })
  expect(reads.source.getSnapshot().turn.query).toEqual(query)
  await act(async () => {
    session.source.update(state => {
      state.display.revision++
      if (kind === 'member') state.display.identity = { memberId: 'next-member', maskedPhone: '139****0000' }
    })
    pending.resolve(result)
  })
  expect(reads.source.getSnapshot().turn.query).toBeNull()
  expect(screen.queryByRole('button', { name: new RegExp(requestId) })).toBeNull()
})

it.each(['matched', 'conflicting', 'duplicate', 'zero'] as const)('reads the original proxy bill on opening and handles %s charges', async scenario => {
  const { pending, turnRequestLedgerPage } = setup()
  const item = {
    id: 'original-debit', type: 'realtime_debit', kind: 'usage_charge', description: '用量扣费',
    amountCny: '-0.075588', direction: 'debit', balanceAfterCny: null, balanceAfterSource: 'unknown',
    status: 'completed', occurredAt: '2026-11-27T02:39:20Z', timezone: 'Asia/Shanghai',
    referenceNo: null, authorizationId: 'auth', requestId, usageEventId: 'usage',
    parentTaskId: null, parentTaskSource: 'not_recorded', associationStatus: 'matched',
    settlementStatus: 'finalized', chargedCny: '0.075588',
  } as const
  turnRequestLedgerPage.mockResolvedValue({ ok: true, value: {
    ...identity, query, requestId, page: { contractVersion: '2026-09-23.member-ledger.1', nextCursor: null,
      hasMore: false, items: scenario === 'matched' ? [item] : scenario === 'zero' ? [{ ...item, direction: 'zero', amountCny: '0', chargedCny: '0' }] : scenario === 'duplicate'
        ? [item, { ...item, id: 'second-debit' }] : [{ ...item, associationStatus: 'conflict' }] },
  } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: t('member.turnRequests') }))
    pending.resolve({ ok: true, value: { ...identity, query, totalCny: null,
      coverage: 'known_main_compaction_and_auto_review_requests_only',
      attempts: [{ requestId: 'earlier-attempt', turn: 1, stepStartSeq: 56, callKind: 'main', compaction: null,
        directUsage: { source: 'local_request', lifecycle: 'unknown', receipt: null } },
        { requestId, turn: 1, stepStartSeq: 59, callKind: 'main', compaction: null }] } })
  })
  expect(turnRequestLedgerPage).toHaveBeenCalledExactlyOnceWith(query, requestId, null, identity.memberId, identity.revision)
  const settled = screen.queryByText(t('member.directUsage.finalized') + ' · ¥0.075588')
  if (scenario === 'zero') expect(screen.getByText(t('member.directUsage.finalized') + ' · ¥0')).toBeTruthy()
  if (scenario === 'matched') expect(settled).toBeTruthy()
  else expect(settled).toBeNull()
})

it('requests manual credits from the signed-in member ledger on entry, including on re-entry', async () => {
  const { reads, ledgerPage } = setup()
  await act(async () => { reads.enter('topup', null) })
  expect(ledgerPage).toHaveBeenCalledWith(expect.objectContaining({type:'manual_topup'}), null, identity.memberId, identity.revision)
  await act(async () => { reads.enter('topup', null) })
  expect(ledgerPage).toHaveBeenCalledTimes(2)
})
