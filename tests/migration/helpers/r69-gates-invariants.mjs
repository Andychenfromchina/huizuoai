// Source invariants shared by the source-tier tests and check-complete's R69 classes (lib/check-complete.mjs,
// --release r69): each names files and a pattern that must NOT appear (forbidden) or MUST appear (kept).
// Paths are relative to the product source root; check-complete maps them into a Resources tree (baishang-entry/…).
//
// A forbidden pattern marks code that can still stop or question a paid run after R69 removed the gate (UR-12,
// UR-15, UR-16): a dead path that "still blocks" if anything reaches it. A kept pattern marks behaviour R69 must not
// lose (the cost ledger, check-the-original, the right-role checks).

export const R69_FORBIDDEN = [
  // UR-12: no paid confirmation, no approval file, no budget.
  { id: 'paid-confirmation-tool', ur: 'UR-12', files: ['app/input/packages/dsh-ark-generation/lib/tools.js'],
    re: /ARK_PAID_AUTHORIZE_TOOL|createPaidAuthorizeTool|requestPaidConfirmation|NATIVE_PAID_PROOF_REQUIRED|paidApprovalAuthorizationText/,
    why: 'a paid-authorization tool or native paid-confirmation hook' },
  { id: 'approval-file', ur: 'UR-12', files: ['app/input/packages/dsh-ark-generation/lib/tools.js', 'app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js', 'app/agent-host/lib/pipelines.mjs'],
    re: /approvalPath|approvedPathProperty|directHumanRuntimeAuthorization|DIRECT_HUMAN_APPROVAL|APPROVAL_V3|validateApprovalV3|paidConfirmationBinding|ark-native-paid-confirmation|ark-paid-approval/,
    why: 'a per-task approval file or a native confirmation binding' },
  { id: 'paid-tools-allowed', ur: 'UR-12/UR-16', files: ['profile-templates/profile-cordis.patch.yml', 'app/input/guard/lib/policy.js', 'app/agent-host/lib/index.mjs'],
    re: /ark_generation_paid_authorize|ark_generation_rights_confirm/,
    why: 'the paid-authorize or rights-confirm tool is still allowed or listed' },
  { id: 'governance-requires-approval', ur: 'UR-12', files: ['core/packages/settings/video-settings/lib/index.js', 'core/packages/settings/video-settings/src/store.ts'],
    re: /require_explicit_paid_generation_approval\s*===\s*true/,
    why: 'the generation governance record must require explicit paid approval' },
  { id: 'member-budget', ur: 'UR-12', files: ['core/packages/settings/video-settings/src/tool-schema.js', 'core/packages/settings/video-settings/src/engine.ts', 'app/input/packages/dsh-ark-generation/lib/tools.js', 'app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js', 'profile-templates/profile-cordis.patch.yml'],
    re: /readCostPolicy|saveCostPolicy|memberGenerationCostPolicy|captureMemberCostPolicy|validateMemberCostPolicyBinding|hardCapCny|hostBudgetRequired/,
    why: 'a member budget (cost policy, hard cap) on paid generation' },
  { id: 'confirmation-phase', ur: 'UR-12/UR-16', files: ['core/packages/settings/video-settings/src/types.ts'],
    re: /'NEEDS_CONFIRMATION'|'WAITING_FOR_RIGHTS'/,
    why: 'a generation phase that waits for a confirmation or rights' },
  { id: 'confirmation-ui', ur: 'UR-12', files: ['app/input/packages/dsh-delivery-results/lib/client.js', 'app/input/packages/dsh-delivery-results/lib/work-service.js'],
    re: /还没有确认付费|confirmGeneration/,
    why: 'card text or an action about confirming payment' },
  { id: 'skill-paid-approval', ur: 'UR-12', files: ['app/input/preset/skills/video-ip-audio-generation/SKILL.md', 'app/input/preset/skills/video-ip-editing/SKILL.md'],
    re: /READY_FOR_PAID_APPROVAL|用户批准模型、预算|未获当前具体任务授权的付费生成/,
    why: 'a skill tells the employee to get paid approval or a budget from the member' },
  // UR-15: no pre-payment check phase. C §3.6: the paid path never runs preflight_ark_job.py as a gate, and no skill
  // tells the model to. (The video-card plan check before dispatch is a correctness check C §1.3.7 keeps: not here.)
  { id: 'pre-payment-check', ur: 'UR-15', files: ['app/input/preset/skills/video-ip-audio-generation/SKILL.md', 'app/input/preset/skills/video-ip-editing/SKILL.md', 'app/input/packages/dsh-ark-generation/lib/tools.js', 'app/agent-host/lib/pipelines.mjs'],
    re: /preflight_ark_job/,
    why: 'the paid path, or a skill, runs the preflight script as a gate before payment' },
  // UR-16: no rights or consent checks in generation.
  { id: 'rights-tool', ur: 'UR-16', files: ['app/input/packages/dsh-ark-generation/lib/tools.js'],
    re: /ARK_RIGHTS_CONFIRM_TOOL|createRightsConfirmTool|rights-attestation|createRightsAuthorityStore|PAID_AUTH_RIGHTS_UNTRUSTED/,
    why: 'a rights-confirmation tool or rights authority store' },
  { id: 'rights-validation', ur: 'UR-16', files: ['app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js', 'app/input/packages/dsh-ark-generation/lib/tools.js'],
    re: /RIGHTS_V4|validateRightsV4|image_rights_confirmed|voice_sample_use_confirmed|commercial_generation_and_publish_rights_confirmed/,
    why: 'a portrait or voice consent flag that is checked' },
  { id: 'rights-input', ur: 'UR-16', files: ['core/packages/settings/video-settings/src/index.ts', 'core/packages/settings/video-settings/src/types.ts', 'core/packages/settings/video-settings/src/engine.ts', 'app/video-settings.mjs', 'profile-templates/profile-cordis.patch.yml'],
    re: /rightsPath|rightsAuthorityPath/,
    why: 'a rights file is still an input of generation' },
  { id: 'consent-gate', ur: 'UR-16', files: ['app/agent-host/lib/tool-errors.mjs', 'app/agent-host/lib/error-catalog.mjs'],
    re: /CONSENT_GATED/,
    why: 'a consent gate in the Host error handling' },
  { id: 'skill-consent', ur: 'UR-16', files: ['app/input/preset/skills/video-ip-audio-generation/SKILL.md'],
    re: /授权证明|声音所有者|voice[- ]owner consent/i,
    why: 'a skill tells the employee to obtain consent for a portrait or voice' },
  // Error codes that only a removed gate raises: a code path that still returns one can still stop a paid run.
  { id: 'gate-error-codes', ur: 'UR-12/UR-16', files: ['app/input/packages/dsh-ark-generation/lib/tools.js', 'app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js', 'app/input/packages/dsh-ark-generation/lib/prepare.js',
    'app/agent-host/lib/pipelines.mjs', 'app/agent-host/lib/tool-errors.mjs', 'app/agent-host/lib/error-catalog.mjs', 'core/packages/settings/video-settings/src/engine.ts', 'core/packages/settings/video-settings/src/validation.ts'],
    re: /['"](RIGHTS_(NOT_CONFIRMED|AUTHORITY_CONFIG|SOURCE_DRIFT|OUTPUT_PATH|OUTPUT_EXISTS|CONFIRMED_BY_HOST)|COST_POLICY_(CONFLICT|UI_ONLY)|APPROVAL_(DRIFT|SCOPE|EXPIRED)|PAID_AUTH_OUTPUT_PATH|NATIVE_PAID_PROOF_REQUIRED)['"]/,
    why: 'an error code only the removed confirmation, approval, budget or rights gate raises' },
];

export const R69_KEPT = [
  { id: 'cost-ledger', ur: 'UR-12', files: ['profile-templates/profile-cordis.patch.yml'], re: /ledgerPath:/, why: 'the generation cost ledger' },
  { id: 'check-the-original', ur: 'UR-02', files: ['app/agent-host/lib/pipelines.mjs'], re: /only ever queried|never re-executed|不会重复付费|不会重新付费提交/, why: 'an uncertain paid step is only queried, never re-executed blindly' },
  { id: 'resume-reads-original', ur: 'UR-02', files: ['app/video-settings.mjs'], re: /readOriginal/, why: 'resume reads the original provider task first' },
  { id: 'right-role', ur: 'UR-16', files: ['app/input/packages/dsh-ark-generation/lib/prepare.js'], re: /TASK_CHARACTER_MISMATCH/, why: 'the named roles must be exactly the job roles' },
  { id: 'right-references', ur: 'UR-16', files: ['app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js'], re: /CHARACTER_DRIFT/, why: 'each role reference must be the frozen file (sha256)' },
];

/** Lines (1-based) of a text that match. */
export const matchLines = (text, re) => text.split('\n').map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);

/** The text with JS comments blanked (line count kept), so a comment can neither satisfy a kept check nor trip a
 * forbidden one. Strings are respected for '…', "…" and `…` (a regex literal containing // is rare in these files and
 * would only blank the rest of that line). Non-JS files (.md, .yml, .json, .py) are returned unchanged. */
export function codeOnly(text, file = '.js') {
  if (!/\.(m?js|cjs|ts|tsx)$/.test(file)) return text;
  let out = '', i = 0, q = null;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (q) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === q || (c === '\n' && q !== '`')) q = null; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; i++; continue; }
    const lead = i === 0 || /\s/.test(text[i - 1]); // a comment starts at a line start or after white space (never in "https://")
    if (c === '/' && n === '/' && lead) { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*' && lead) { const end = text.indexOf('*/', i + 2); const body = text.slice(i, end < 0 ? text.length : end + 2); out += body.replace(/[^\n]/g, ''); i += body.length; continue; }
    out += c; i++;
  }
  return out;
}
/** Matching lines of a file's code (comments blanked). */
export const codeLines = (text, re, file) => matchLines(codeOnly(text, file), re);

/** The body of a function that must exist: a missing function fails the test (renaming it never passes it). */
export function mustBody(text, name, where = '') {
  const b = functionBody(text, name);
  if (!b) throw Object.assign(new Error(`${where ? `${where}: ` : ''}function ${name} not found (moved or renamed: update the test, it does not pass by absence)`), { code: 'R69_FUNCTION_ABSENT' });
  return b;
}

/** Declared exceptions shared with check-complete (r69/contracts/check-r69-allow.json): a line in `file` whose text
 * contains `contains` is not a finding. */
import { readFileSync as _rf } from 'node:fs';
import { dirname as _dn, join as _jn } from 'node:path';
import { fileURLToPath as _fu } from 'node:url';
export const ALLOW = (() => { try { return JSON.parse(_rf(_jn(_dn(_fu(import.meta.url)), '..', '..', 'contracts', 'check-r69-allow.json'), 'utf8')).allow ?? []; } catch { return []; } })();
export const allowedLine = (file, lineText, allow = ALLOW) => allow.some((a) => a.file && file.endsWith(a.file) && typeof a.contains === 'string' && lineText.includes(a.contains));
/** Forbidden hits in one file: code lines matching re, minus declared exceptions. */
export function forbiddenHits(file, text, re, allow = ALLOW) {
  const lines = text.split('\n');
  return codeLines(text, re, file).filter((n) => !allowedLine(file, lines[n - 1] ?? '', allow));
}

/** The text of a named function (from `function name(` to its closing brace), or '' when it is absent. Braces in
 * strings or regexes are not parsed; good enough for the r6 sources these tests read, where the bodies are balanced. */
export function functionBody(text, name) {
  const m = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(text);
  if (!m) return '';
  let i = text.indexOf('{', text.indexOf(')', m.index)), depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}' && --depth === 0) return text.slice(m.index, j + 1);
  }
  return text.slice(m.index);
}
/** 1-based line of an offset. */
export const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;
