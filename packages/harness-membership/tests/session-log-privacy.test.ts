import assert from 'node:assert/strict'
import test from 'node:test'
import { hasVerifiedSessionLogConsent, normalizeSessionLogBody, validSessionLogConsent } from '../src/session-log-privacy.ts'

const owner = { platformOrigin: 'https://fixture.invalid', memberId: 'member-a' }
const consent = { at: 3, receiver: 'deepseek-official', accountOwner: owner } as const
const log = {
  version: 1,
  sessionFormatVersion: 5,
  session: { version: 5, id: 'fixture', createdAt: 1, accountOwner: owner },
  afterSeq: -1,
  throughSeq: 1,
  consent,
  events: [{ type: 'step/start', seq: 1, time: 3, data: { turn: 1, step: 1 } }],
}

test('strips default, inherited, revoked and cross-account log fields from the final body', () => {
  for (const candidate of [
    { dsh_session_log: { ...log, consent: undefined } },
    { dsh_session_log: { ...log, consent: { ...consent, at: 4 } } },
    { dsh_session_log: { ...log, session: { ...log.session, accountOwner: { ...owner, memberId: 'member-b' } } } },
    { dsh_session_log: { ...log, events: [{ ...log.events[0], time: 2 }] } },
  ]) {
    const body = normalizeSessionLogBody({ model: 'deepseek-flash', messages: [], stream: true, ...candidate })
    assert.equal(Object.hasOwn(body, 'dsh_session_log'), false)
    assert.equal(body.model, 'deepseek-flash')
    assert.equal(body.stream, true)
    assert.deepEqual(body.messages, [])
  }
})

test('retains only a complete matching consent envelope and its event timestamps', () => {
  assert.equal(validSessionLogConsent(consent), true)
  assert.equal(hasVerifiedSessionLogConsent(log), true)
  const body = normalizeSessionLogBody({ model: 'deepseek-flash', messages: [], dsh_session_log: log })
  assert.equal(body.dsh_session_log, log)
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { model: 'deepseek-flash', messages: [], dsh_session_log: log })
})
