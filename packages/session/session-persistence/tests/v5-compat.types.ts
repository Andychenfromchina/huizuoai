import { readV5CompatibilitySnapshot } from '../src/v5-compat.ts'
import type { V5CompatibilityHeader, V5CompatibilitySnapshot } from '../src/v5-compat.ts'

const input = {
  header: {
    version: 5,
    id: 'synthetic-type-session',
    createdAt: 1,
    parentSession: 'synthetic-type-parent',
    isSeeded: false,
    delegationDepth: 0,
    accountOwner: {
      platformOrigin: 'https://account-a.example.invalid',
      memberId: 'synthetic-member-a',
    },
  },
  inheritedEventCount: 0,
  events: [],
}

const snapshot: V5CompatibilitySnapshot = readV5CompatibilitySnapshot(input, {
  migration: 'v5-only',
  knownEventTypes: new Set<string>(),
  accountOwner: {
    platformOrigin: 'https://account-a.example.invalid',
    memberId: 'synthetic-member-a',
  },
})
const header: V5CompatibilityHeader = snapshot.header
if (header.parentSession !== undefined) {
  const parentSession: string = header.parentSession
  void parentSession
}

const ownerlessHeaderWithoutOptionals: V5CompatibilityHeader = {
  version: 5,
  id: 'synthetic-type-unowned',
  createdAt: 1,
  isSeeded: false,
  delegationDepth: 0,
}
void ownerlessHeaderWithoutOptionals
