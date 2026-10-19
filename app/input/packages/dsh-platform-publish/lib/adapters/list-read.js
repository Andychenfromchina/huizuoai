// Round 9 (B1): list-read completeness, the same small record on all three
// platforms. It says whether a management-list read covered the whole relevant
// range ("not found" means "not there") or not ("not found" means "not loaded").
//
// It is additive evidence only: it is derived from the proofs the readers
// already verify (stable negative proofs, result-set/total counts, filtered
// exhaustion markers, truncation) and never changes a found/duplicate/negative
// decision. An adapter bundle that does not report it is to be treated as an
// incomplete read.
export const LIST_READ_SCHEMA_VERSION = 'huizuo-list-read.v1';

/** How the relevant range was covered. */
export const LIST_READ_METHODS = Object.freeze([
  'SEARCH',         // a platform search/filter bound to the work text
  'SCROLL_TO_END',  // the unfiltered list scrolled to its end marker (reserved; no reader uses it yet)
  'PAGED',          // every page of a paged list (reserved; no reader uses it yet)
  'FULL_LIST',      // the unfiltered list as mounted (complete only with a list-end / total proof)
]);

/** Why a read is incomplete (required when complete === false). */
export const LIST_READ_REASONS = Object.freeze([
  'TIMEOUT',            // no stable proof inside the read window
  'LIST_NOT_EXHAUSTED', // rows (or a loading list) seen, but the end of the list / search results is not proven
  'ROWS_TRUNCATED',     // more rows mounted than the reader inspects
  'PAGE_CHANGED',       // the read page left the management route / origin drifted
  'LOGIN_PROMPT',       // a login / QR / verification prompt is on the page
  'AMBIGUOUS_PAGE',     // the list root / rows could not be scoped to one verified list
  'BLOCKED_UI',         // operator-permission or other blocking surface
  'PAGE_ERROR',         // the list shows a network / load error
  'NO_STABLE_PROOF',    // matches latched without a stable census (e.g. several matches)
  'FILTER_NOT_APPLIED', // the search/filter could not be bound to the work text
  'ACCOUNT_UNVERIFIED', // the required account identity check did not pass; the list was not read
  'SCOPE_UNVERIFIED',   // the list's own scope (tab, date filters) was not verified for this read
  'READ_FAILED',        // any other read failure
]);

/**
 * Review fix: the time range the platform's list covers. Kuaishou's 全部作品 list and
 * its search show the last 365 days only, so "complete" there says nothing about older posts.
 */
export const LIST_READ_RANGES = Object.freeze(['ALL', 'LAST_365_DAYS']);

const METHODS = new Set(LIST_READ_METHODS);
const RANGES = new Set(LIST_READ_RANGES);
const REASONS = new Set(LIST_READ_REASONS);
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

/**
 * Build a list_read record. `complete: true` never carries a reason;
 * `complete: false` always does (READ_FAILED when none is known).
 */
export function listRead({ complete, method, itemsSeen = 0, matches = 0, reason = null, range = 'ALL' }) {
  if (!METHODS.has(method)) throw new TypeError(`list_read method is invalid: ${method}`);
  if (!RANGES.has(range)) throw new TypeError(`list_read range is invalid: ${range}`);
  if (complete === true) {
    return Object.freeze({ schema_version: LIST_READ_SCHEMA_VERSION, complete: true, method, range,
      items_seen: count(itemsSeen), matches: count(matches) });
  }
  return Object.freeze({ schema_version: LIST_READ_SCHEMA_VERSION, complete: false, method, range,
    items_seen: count(itemsSeen), matches: count(matches), reason: REASONS.has(reason) ? reason : 'READ_FAILED' });
}

export const completeListRead = (method, itemsSeen, matches, range = 'ALL') => listRead({ complete: true, method, itemsSeen, matches, range });
export const incompleteListRead = (method, reason, itemsSeen = 0, matches = 0, range = 'ALL') =>
  listRead({ complete: false, method, itemsSeen, matches, reason, range });

/**
 * A validated copy of a reported list_read, or null when it is missing or
 * malformed. A Host (and the canary) treats null as an incomplete read.
 */
export function normalizeListRead(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  const allowed = ['schema_version', 'complete', 'method', 'range', 'items_seen', 'matches', 'reason'];
  if (keys.some(key => !allowed.includes(key))) return null;
  if (value.schema_version !== LIST_READ_SCHEMA_VERSION || typeof value.complete !== 'boolean' ||
      !METHODS.has(value.method) || !RANGES.has(value.range) || !Number.isSafeInteger(value.items_seen) || value.items_seen < 0 ||
      !Number.isSafeInteger(value.matches) || value.matches < 0) return null;
  if (value.complete === true && Object.hasOwn(value, 'reason')) return null;
  if (value.complete === false && !REASONS.has(value.reason)) return null;
  return listRead({ complete: value.complete, method: value.method, itemsSeen: value.items_seen,
    matches: value.matches, reason: value.reason ?? null, range: value.range });
}

/**
 * Attach a list_read to a thrown read error (non-enumerable, so it never leaks
 * into a spread or JSON of the error). The first, most specific one wins.
 */
export function attachListRead(error, value) {
  try {
    if (error && typeof error === 'object' && Object.isExtensible(error) && !Object.hasOwn(error, 'list_read') &&
        normalizeListRead(value) !== null) {
      Object.defineProperty(error, 'list_read', { value, enumerable: false, writable: false, configurable: false });
    }
  } catch {}
  return error;
}
