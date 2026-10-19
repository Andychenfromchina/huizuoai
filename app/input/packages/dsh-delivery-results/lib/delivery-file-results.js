// D1-VC (chat D, FIX-5): per-file delivery verification results.
//
// The Host still verifies every declared artifact with its existing checks. This
// helper only changes what happens when one file fails: a file-level fault
// (missing, changed, replaced, symlink or unsafe path) becomes a per-file
// rejection, and the other files keep their verified result. Every other error
// (member or authority change, run ownership, malformed record, policy) still
// fails the whole request, exactly as before. Rejected files never get a token.

export const PER_FILE_REJECTION_CODES = Object.freeze([
  'FILE_MISSING', 'NOT_A_FILE', 'FILE_HASH_UNAVAILABLE',
  'ARTIFACT_CHANGED', 'FILE_CONTENT_CHANGED', 'FILE_TARGET_CHANGED', 'FILE_IDENTITY_CHANGED',
  'SYMLINK_REJECTED', 'SYMLINK_ESCAPE', 'NON_CANONICAL_PATH', 'INVALID_PATH_COMPONENT', 'DELIVERY_PATH_PROTECTED'
]);

const HASH = /^[a-f0-9]{64}$/u;

/**
 * Verify each declaration on its own.
 * @param {object[]} declarations recorded artifacts of one work version
 * @param {(item: object) => Promise<object[]>} verifyOne existing verification for a one-item list
 * @param {() => void} check current member/authority check; throws if no longer current
 * @param {(code: string) => never} fail the Host's own error constructor
 * @returns {Promise<{files: object[], rejected: {relativePath: string, kind: string, sha256: string, code: string}[]}>}
 */
export async function verifyEachDeclaredFile(declarations, verifyOne, check, fail) {
  const files = [], rejected = [];
  for (const item of declarations) {
    let verified;
    try {
      verified = await verifyOne(item);
    } catch (error) {
      if (!PER_FILE_REJECTION_CODES.includes(error?.code)) throw error;
      check();
      rejected.push({
        relativePath: typeof item?.path === 'string' ? item.path : '',
        kind: typeof item?.kind === 'string' ? item.kind : 'data',
        sha256: HASH.test(item?.sha256 ?? '') ? item.sha256 : '',
        code: error.code
      });
      continue;
    }
    if (!Array.isArray(verified) || verified.length !== 1) fail('ARTIFACT_INVALID');
    files.push(verified[0]);
  }
  check();
  return { files, rejected };
}
