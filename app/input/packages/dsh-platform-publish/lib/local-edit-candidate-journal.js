import { randomBytes } from "node:crypto";
import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

import {
  LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS,
  LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
  LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_SCHEMA,
  LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_STATUS,
} from "./local-edit-host-authority.js";

import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";

export const LOCAL_EDIT_CANDIDATE_JOURNAL_SCHEMA = "baishang-local-edit-candidate-journal-entry.v1";
export const LOCAL_EDIT_CANDIDATE_SCHEMA = "baishang-local-edit-host-tool-dispatch-candidate.v1";
export const LOCAL_EDIT_HOST_TOOL_DISPATCH_STATUS =
  "UNVERIFIED_HOST_TOOL_DISPATCH_NOT_RUNTIME_OBSERVED";
export const LOCAL_EDIT_CANDIDATE_JOURNAL_FILENAME = "local-edit-candidates.v1.jsonl";
export const LOCAL_EDIT_CANDIDATE_JOURNAL_GENESIS_SHA256 = "0".repeat(64);

const SHA256 = /^[0-9a-f]{64}$/u;
const CANDIDATE_ID = /^local-edit-(?:rights|human-review)-dispatch-candidate-[0-9a-f]{64}$/u;
const PARSER_CANDIDATE_ID = /^local-edit-(?:rights|human-review)-candidate-[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const SAFE_PATH_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
const MAX_JOURNAL_RECORDS = 10_000;
const JOURNAL_OPTION_KEYS = new Set(["storeRoot", "clock"]);
const journalInstances = new WeakSet();

export class LocalEditCandidateJournalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditCandidateJournalError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditCandidateJournalError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_JOURNAL_INVALID", `${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) {
    fail("LOCAL_EDIT_JOURNAL_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function assertSha(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_JOURNAL_INVALID", `${label} must be a lowercase SHA-256`);
  }
}

function canonicalIso(value, label) {
  const milliseconds = Date.parse(value);
  if (
    typeof value !== "string"
    || !Number.isSafeInteger(milliseconds)
    || new Date(milliseconds).toISOString() !== value
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", `${label} must be a canonical UTC ISO timestamp`);
  }
  return milliseconds;
}

function assertManifestPath(value) {
  if (
    typeof value !== "string"
    || value.includes("\0")
    || value.includes("\\")
    || isAbsolute(value)
    || posix.normalize(value) !== value
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate manifest path is not canonical");
  }
  const parts = value.split("/");
  if (
    parts.length < 3
    || parts[0] !== "packages"
    || parts.at(-1) !== "publish-manifest-local-edit.json"
    || parts.some((part) => !SAFE_PATH_COMPONENT.test(part) || part === "." || part === "..")
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate manifest path is outside packages/**");
  }
}

function identity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    nlink: info.nlink,
    uid: info.uid,
    gid: info.gid,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function directoryIdentity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    uid: info.uid,
    gid: info.gid,
  };
}

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key]);
}

function noFollowFlags(flags) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_JOURNAL_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function directoryFlags() {
  if (!Number.isInteger(fsConstants.O_DIRECTORY)) {
    fail("LOCAL_EDIT_JOURNAL_UNSUPPORTED", "O_DIRECTORY is required");
  }
  return noFollowFlags(fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
}

function assertDirectChild(root, child, label) {
  const rel = relative(root, child);
  if (rel.length === 0 || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || rel.includes(sep)) {
    fail("LOCAL_EDIT_JOURNAL_PATH_INVALID", `${label} must be a direct child of the store root`);
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function snapshotCandidate(candidate) {
  let canonical;
  let snapshot;
  try {
    canonical = canonicalLocalEditJson(candidate, "candidate input");
    snapshot = parseDuplicateSafeJson(canonical);
  } catch (error) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", `candidate cannot be snapshotted: ${error.message}`);
  }
  deepFreeze(snapshot);
  return {
    canonical,
    snapshot,
    sha256: localEditCanonicalSha256(snapshot, "candidate snapshot"),
  };
}

async function readHandleFully(handle, size, label) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_JOURNAL_DRIFT", `${label} truncated while held`);
    offset += bytesRead;
  }
  return bytes;
}

function validateCandidate(candidate, nowMs, { allowExpired = false } = {}) {
  exactKeys(candidate, [
    "schema_version",
    "status",
    "candidate_id",
    "candidate_type",
    "registration_deadline_candidate",
    "source_only",
    "candidate_exec_getter_shape_checked",
    "host_tool_dispatch_runtime_observed",
    "host_origin_verified",
    "authority_pass",
    "ready_registration_performed",
    "upload_authorized",
    "publish_authorized",
    "requested_platforms",
    "manifest_binding",
    "event_binding",
    "fixture_parser_binding",
  ], "candidate");
  if (
    candidate.schema_version !== LOCAL_EDIT_CANDIDATE_SCHEMA
    || candidate.status !== LOCAL_EDIT_HOST_TOOL_DISPATCH_STATUS
    || !CANDIDATE_ID.test(candidate.candidate_id)
    || !["RIGHTS", "HUMAN_FINAL_REVIEW"].includes(candidate.candidate_type)
    || candidate.source_only !== true
    || candidate.candidate_exec_getter_shape_checked !== true
    || candidate.host_tool_dispatch_runtime_observed !== false
    || candidate.host_origin_verified !== false
    || candidate.authority_pass !== false
    || candidate.ready_registration_performed !== false
    || candidate.upload_authorized !== false
    || candidate.publish_authorized !== false
    || !Array.isArray(candidate.requested_platforms)
    || candidate.requested_platforms.length !== 2
    || candidate.requested_platforms[0] !== "douyin"
    || candidate.requested_platforms[1] !== "wechat_channels"
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate violates the source-only non-PASS contract");
  }
  const deadline = canonicalIso(candidate.registration_deadline_candidate, "candidate registration deadline");
  if (
    (!allowExpired && deadline < nowMs)
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_EXPIRED", "candidate registration deadline has expired");
  }
  if (!isRecord(candidate.manifest_binding) || !isRecord(candidate.event_binding)) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate bindings must be objects");
  }
  exactKeys(candidate.manifest_binding, [
    "manifest_path",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "manifest_size",
    "package_id",
    "source_sha256",
    "final_sha256",
  ], "candidate.manifest_binding");
  exactKeys(candidate.event_binding, [
    "session_id_candidate",
    "human_message_id_candidate",
    "turn_candidate",
    "source_event_seq_candidate",
    "source_event_time_candidate",
    "source_event_candidate_sha256",
  ], "candidate.event_binding");
  exactKeys(candidate.fixture_parser_binding, [
    "parser_schema_version",
    "parser_status",
    "parser_candidate_id",
    "parser_exporter_sha256",
    "parser_host_origin_verified",
  ], "candidate.fixture_parser_binding");
  assertSha(candidate.manifest_binding.manifest_raw_sha256, "candidate.manifest_binding.manifest_raw_sha256");
  assertSha(
    candidate.manifest_binding.manifest_semantic_sha256,
    "candidate.manifest_binding.manifest_semantic_sha256",
  );
  assertSha(
    candidate.event_binding.source_event_candidate_sha256,
    "candidate.event_binding.source_event_candidate_sha256",
  );
  assertSha(candidate.fixture_parser_binding.parser_exporter_sha256, "candidate.fixture_parser_binding.parser_exporter_sha256");
  assertSha(candidate.manifest_binding.source_sha256, "candidate.manifest_binding.source_sha256");
  assertSha(candidate.manifest_binding.final_sha256, "candidate.manifest_binding.final_sha256");
  assertManifestPath(candidate.manifest_binding.manifest_path);
  const eventTime = canonicalIso(
    candidate.event_binding.source_event_time_candidate,
    "candidate.event_binding.source_event_time_candidate",
  );
  const parserPrefix = candidate.candidate_type === "RIGHTS"
    ? "local-edit-rights-candidate-"
    : "local-edit-human-review-candidate-";
  const dispatchPrefix = candidate.candidate_type === "RIGHTS"
    ? "local-edit-rights-dispatch-candidate-"
    : "local-edit-human-review-dispatch-candidate-";
  if (
    !Number.isSafeInteger(candidate.manifest_binding.manifest_size)
    || candidate.manifest_binding.manifest_size < 1
    || candidate.manifest_binding.manifest_size > 1024 * 1024
    || !SAFE_ID.test(candidate.manifest_binding.package_id)
    || !SAFE_ID.test(candidate.event_binding.session_id_candidate)
    || !SAFE_ID.test(candidate.event_binding.human_message_id_candidate)
    || !Number.isSafeInteger(candidate.event_binding.turn_candidate)
    || candidate.event_binding.turn_candidate < 0
    || !Number.isSafeInteger(candidate.event_binding.source_event_seq_candidate)
    || candidate.event_binding.source_event_seq_candidate < 0
    || deadline !== eventTime + LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS
    || candidate.fixture_parser_binding.parser_schema_version !== LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_SCHEMA
    || candidate.fixture_parser_binding.parser_status !== LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_STATUS
    || !PARSER_CANDIDATE_ID.test(candidate.fixture_parser_binding.parser_candidate_id)
    || !candidate.fixture_parser_binding.parser_candidate_id.startsWith(parserPrefix)
    || candidate.fixture_parser_binding.parser_exporter_sha256 !== LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256
    || candidate.fixture_parser_binding.parser_host_origin_verified !== false
  ) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate binding values are invalid");
  }
  const immutableIdBinding = {
    schema_version: LOCAL_EDIT_CANDIDATE_SCHEMA,
    candidate_type: candidate.candidate_type,
    manifest_path: candidate.manifest_binding.manifest_path,
    manifest_raw_sha256: candidate.manifest_binding.manifest_raw_sha256,
    manifest_semantic_sha256: candidate.manifest_binding.manifest_semantic_sha256,
    fixture_candidate_id: candidate.fixture_parser_binding.parser_candidate_id,
    source_event_candidate_sha256: candidate.event_binding.source_event_candidate_sha256,
  };
  const expectedCandidateId = `${dispatchPrefix}${localEditCanonicalSha256(immutableIdBinding, "candidate id binding")}`;
  if (candidate.candidate_id !== expectedCandidateId) {
    fail("LOCAL_EDIT_JOURNAL_CANDIDATE_INVALID", "candidate id does not bind its complete dispatch inputs");
  }
}

function entryHashMaterial(entry) {
  return {
    schema_version: entry.schema_version,
    sequence: entry.sequence,
    previous_entry_sha256: entry.previous_entry_sha256,
    candidate_id: entry.candidate_id,
    candidate_sha256: entry.candidate_sha256,
    appended_at: entry.appended_at,
    candidate: entry.candidate,
  };
}

function parseJournal(bytes, nowMs) {
  if (bytes.length === 0) {
    return {
      count: 0,
      headSha256: LOCAL_EDIT_CANDIDATE_JOURNAL_GENESIS_SHA256,
      candidates: new Map(),
    };
  }
  if (bytes.at(-1) !== 0x0a) fail("LOCAL_EDIT_JOURNAL_CORRUPT", "journal must end with a newline");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    fail("LOCAL_EDIT_JOURNAL_CORRUPT", `journal is not valid UTF-8: ${error.message}`);
  }
  const lines = text.slice(0, -1).split("\n");
  if (lines.length > MAX_JOURNAL_RECORDS) fail("LOCAL_EDIT_JOURNAL_LIMIT_EXCEEDED", "journal is too long");
  let headSha256 = LOCAL_EDIT_CANDIDATE_JOURNAL_GENESIS_SHA256;
  const candidates = new Map();
  for (let index = 0; index < lines.length; index += 1) {
    let entry;
    try {
      entry = parseDuplicateSafeJson(lines[index]);
    } catch (error) {
      fail("LOCAL_EDIT_JOURNAL_CORRUPT", `journal line ${index + 1} is invalid: ${error.message}`);
    }
    exactKeys(entry, [
      "schema_version",
      "sequence",
      "previous_entry_sha256",
      "candidate_id",
      "candidate_sha256",
      "appended_at",
      "candidate",
      "entry_sha256",
    ], `journal line ${index + 1}`);
    if (
      entry.schema_version !== LOCAL_EDIT_CANDIDATE_JOURNAL_SCHEMA
      || entry.sequence !== index + 1
      || entry.previous_entry_sha256 !== headSha256
      || entry.candidate_id !== entry.candidate?.candidate_id
    ) {
      fail("LOCAL_EDIT_JOURNAL_CORRUPT", `journal line ${index + 1} chain binding is invalid`);
    }
    assertSha(entry.candidate_sha256, `journal line ${index + 1}.candidate_sha256`);
    assertSha(entry.entry_sha256, `journal line ${index + 1}.entry_sha256`);
    const candidateSha256 = localEditCanonicalSha256(entry.candidate, "journal candidate");
    const entrySha256 = localEditCanonicalSha256(entryHashMaterial(entry), "journal entry");
    if (candidateSha256 !== entry.candidate_sha256 || entrySha256 !== entry.entry_sha256) {
      fail("LOCAL_EDIT_JOURNAL_CORRUPT", `journal line ${index + 1} digest is invalid`);
    }
    validateCandidate(entry.candidate, nowMs, { allowExpired: true });
    if (candidates.has(entry.candidate_id)) {
      fail("LOCAL_EDIT_JOURNAL_CORRUPT", `journal line ${index + 1} repeats a candidate id`);
    }
    candidates.set(entry.candidate_id, entry.candidate_sha256);
    headSha256 = entry.entry_sha256;
  }
  return { count: lines.length, headSha256, candidates };
}

export function isLocalEditCandidateJournal(value) {
  return journalInstances.has(value);
}

/**
 * Build a lazy append-only journal. Construction performs no filesystem call;
 * the first explicit capture owns the first open/create attempt.
 */
export function createLocalEditCandidateJournal(options) {
  if (
    !isRecord(options)
    || Object.keys(options).some((key) => !JOURNAL_OPTION_KEYS.has(key))
    || typeof options.storeRoot !== "string"
    || !isAbsolute(options.storeRoot)
    || options.storeRoot.includes("\0")
    || resolve(options.storeRoot) !== options.storeRoot
  ) {
    fail("LOCAL_EDIT_JOURNAL_OPTIONS_INVALID", "storeRoot must be one canonical absolute path string");
  }
  const clock = options.clock ?? Date.now;
  if (typeof clock !== "function") fail("LOCAL_EDIT_JOURNAL_OPTIONS_INVALID", "clock must be a function");

  const storeRoot = options.storeRoot;
  const journalPath = resolve(storeRoot, LOCAL_EDIT_CANDIDATE_JOURNAL_FILENAME);
  const lockPath = resolve(storeRoot, `${LOCAL_EDIT_CANDIDATE_JOURNAL_FILENAME}.lock`);
  assertDirectChild(storeRoot, journalPath, "journal path");
  assertDirectChild(storeRoot, lockPath, "lock path");
  const diagnostics = { capture_calls: 0, open_attempts: 0, successful_appends: 0 };

  const trackedOpen = async (...args) => {
    diagnostics.open_attempts += 1;
    return open(...args);
  };

  const readClock = (label) => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) {
      fail("LOCAL_EDIT_JOURNAL_CLOCK_INVALID", `${label} clock must return non-negative epoch-ms`);
    }
    return value;
  };

  const assertRootCas = async (binding, stage) => {
    let pathname;
    let canonical;
    try {
      pathname = lstatSync(storeRoot);
      canonical = realpathSync(storeRoot);
    } catch (error) {
      fail("LOCAL_EDIT_JOURNAL_ROOT_DRIFT", `${stage}: store root is unavailable: ${error.message}`);
    }
    const held = await binding.handle.stat();
    if (
      !pathname.isDirectory()
      || pathname.isSymbolicLink()
      || !held.isDirectory()
      || canonical !== storeRoot
      || !sameIdentity(binding.identity, directoryIdentity(pathname))
      || !sameIdentity(binding.identity, directoryIdentity(held))
    ) {
      fail("LOCAL_EDIT_JOURNAL_ROOT_DRIFT", `${stage}: store root identity or canonical path changed`);
    }
  };

  const openRootBinding = async () => {
    let before;
    let canonical;
    try {
      before = lstatSync(storeRoot);
      canonical = realpathSync(storeRoot);
    } catch (error) {
      fail("LOCAL_EDIT_JOURNAL_PATH_INVALID", `store root is unavailable: ${error.message}`);
    }
    if (!before.isDirectory() || before.isSymbolicLink() || canonical !== storeRoot) {
      fail("LOCAL_EDIT_JOURNAL_PATH_INVALID", "store root must be a canonical non-symlink directory");
    }
    const handle = await trackedOpen(storeRoot, directoryFlags());
    try {
      const held = await handle.stat();
      const binding = { handle, identity: directoryIdentity(held) };
      if (!held.isDirectory() || !sameIdentity(directoryIdentity(before), binding.identity)) {
        fail("LOCAL_EDIT_JOURNAL_ROOT_DRIFT", "START: store root changed while opened");
      }
      await assertRootCas(binding, "START");
      return binding;
    } catch (error) {
      await handle.close();
      throw error;
    }
  };

  const syncRootDirectory = async (binding, stage) => {
    await assertRootCas(binding, `${stage}:before-directory-fsync`);
    await binding.handle.sync();
    await assertRootCas(binding, `${stage}:after-directory-fsync`);
  };

  const assertOwnedLock = async (rootBinding, lockBinding, stage) => {
    await assertRootCas(rootBinding, `${stage}:root`);
    let pathname;
    try {
      pathname = lstatSync(lockPath);
    } catch (error) {
      fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", `${stage}: owned lock path is unavailable: ${error.message}`);
    }
    const held = await lockBinding.handle.stat();
    if (
      !pathname.isFile()
      || pathname.isSymbolicLink()
      || pathname.nlink !== 1
      || !held.isFile()
      || held.nlink !== 1
      || !sameIdentity(lockBinding.identity, identity(pathname))
      || !sameIdentity(lockBinding.identity, identity(held))
    ) {
      fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", `${stage}: lock identity changed`);
    }
    const claimReadback = await readHandleFully(lockBinding.handle, lockBinding.claim.length, "journal lock");
    if (!claimReadback.equals(lockBinding.claim)) {
      fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", `${stage}: lock owner claim changed`);
    }
  };

  const releaseOwnedLock = async (rootBinding, lockBinding) => {
    await assertOwnedLock(rootBinding, lockBinding, "cleanup-pre-unlink");
    const pathnameBefore = lstatSync(lockPath);
    if (pathnameBefore.nlink !== 1 || !sameIdentity(lockBinding.identity, identity(pathnameBefore))) {
      fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", "cleanup-pre-unlink: lock pathname changed");
    }
    await unlink(lockPath);
    await syncRootDirectory(rootBinding, "cleanup-unlink");
    let replacement;
    try {
      replacement = lstatSync(lockPath);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (replacement !== undefined) {
      fail(
        "LOCAL_EDIT_JOURNAL_LOCK_CLEANUP_RACE",
        "a new lock owner appeared after unlink; the replacement was preserved",
      );
    }
  };

  const journal = {
    storeRoot,
    journalPath,
    diagnostics() {
      return Object.freeze({ ...diagnostics });
    },
    async capture(candidate, optionsForCapture) {
      diagnostics.capture_calls += 1;
      if (
        !isRecord(optionsForCapture)
        || Object.keys(optionsForCapture).some((key) => ![
          "expectedHeadSha256",
          "preAppendCheck",
          "postAppendCheck",
        ].includes(key))
      ) {
        fail("LOCAL_EDIT_JOURNAL_CAPTURE_INVALID", "capture options are invalid");
      }
      const { expectedHeadSha256, preAppendCheck, postAppendCheck } = optionsForCapture;
      assertSha(expectedHeadSha256, "expectedHeadSha256");
      if (preAppendCheck !== undefined && typeof preAppendCheck !== "function") {
        fail("LOCAL_EDIT_JOURNAL_CAPTURE_INVALID", "preAppendCheck must be a function");
      }
      if (postAppendCheck !== undefined && typeof postAppendCheck !== "function") {
        fail("LOCAL_EDIT_JOURNAL_CAPTURE_INVALID", "postAppendCheck must be a function");
      }
      const candidateBinding = snapshotCandidate(candidate);
      const startNowMs = readClock("capture-start");
      validateCandidate(candidateBinding.snapshot, startNowMs);

      let rootBinding;
      let lockBinding;
      let mutationStarted = false;
      let durableReceipt;
      let result;
      let primaryError;
      try {
        rootBinding = await openRootBinding();
        let lockHandle;
        try {
          lockHandle = await trackedOpen(
            lockPath,
            noFollowFlags(fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL),
            0o600,
          );
        } catch (error) {
          fail("LOCAL_EDIT_JOURNAL_LOCKED", `exclusive journal lock unavailable: ${error.message}`);
        }
        const claim = Buffer.from(
          `baishang-local-edit-candidate-journal-lock.v1:${randomBytes(32).toString("hex")}\n`,
          "utf8",
        );
        try {
          await assertRootCas(rootBinding, "lock-postopen");
          const openedLock = await lockHandle.stat();
          const pathnameLock = lstatSync(lockPath);
          if (
            !openedLock.isFile()
            || openedLock.nlink !== 1
            || openedLock.size !== 0
            || !pathnameLock.isFile()
            || pathnameLock.isSymbolicLink()
            || pathnameLock.nlink !== 1
            || !sameIdentity(identity(openedLock), identity(pathnameLock))
          ) {
            fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", "new lock identity is invalid");
          }
          const claimWrite = await lockHandle.write(claim, 0, claim.length, 0);
          if (claimWrite.bytesWritten !== claim.length) {
            fail("LOCAL_EDIT_JOURNAL_LOCK_OWNERSHIP_LOST", "lock owner claim write was partial");
          }
          await lockHandle.sync();
          await syncRootDirectory(rootBinding, "lock-create");
          lockBinding = {
            handle: lockHandle,
            claim,
            identity: identity(await lockHandle.stat()),
          };
          await assertOwnedLock(rootBinding, lockBinding, "lock-acquired");
        } catch (error) {
          if (lockBinding === undefined) await lockHandle.close();
          throw error;
        }

        let before;
        let existingBytes = Buffer.alloc(0);
        await assertRootCas(rootBinding, "index-preopen");
        try {
          before = lstatSync(journalPath);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
          before = undefined;
        }
        if (before !== undefined) {
          if (
            !before.isFile()
            || before.isSymbolicLink()
            || before.nlink !== 1
            || before.size > MAX_JOURNAL_BYTES
          ) {
            fail("LOCAL_EDIT_JOURNAL_PATH_INVALID", "journal must be a bounded regular non-symlink file");
          }
          const readHandle = await trackedOpen(journalPath, noFollowFlags(fsConstants.O_RDONLY));
          try {
            await assertRootCas(rootBinding, "index-postopen");
            const held = await readHandle.stat();
            if (!held.isFile() || held.nlink !== 1 || !sameIdentity(identity(before), identity(held))) {
              fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal changed while opened for index scan");
            }
            existingBytes = await readHandleFully(readHandle, held.size, "journal");
            await assertRootCas(rootBinding, "index-postread");
            const pathnameAfterRead = lstatSync(journalPath);
            if (pathnameAfterRead.nlink !== 1 || !sameIdentity(identity(held), identity(pathnameAfterRead))) {
              fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal pathname changed during index scan");
            }
          } finally {
            await readHandle.close();
          }
        }

        const index = parseJournal(existingBytes, startNowMs);
        if (index.headSha256 !== expectedHeadSha256) {
          fail("LOCAL_EDIT_JOURNAL_CAS_MISMATCH", "expected journal head SHA-256 drifted");
        }
        const existingCandidateSha256 = index.candidates.get(candidateBinding.snapshot.candidate_id);
        if (existingCandidateSha256 !== undefined) {
          fail(
            existingCandidateSha256 === candidateBinding.sha256
              ? "LOCAL_EDIT_JOURNAL_REPLAY_REJECTED"
              : "LOCAL_EDIT_JOURNAL_DEDUPE_COLLISION",
            "candidate id was already captured",
          );
        }
        if (index.count >= MAX_JOURNAL_RECORDS) {
          fail("LOCAL_EDIT_JOURNAL_LIMIT_EXCEEDED", "journal record limit reached");
        }
        if (preAppendCheck !== undefined) await preAppendCheck();
        const appendNowMs = readClock("pre-append");
        if (appendNowMs < startNowMs) {
          fail("LOCAL_EDIT_JOURNAL_CLOCK_ROLLBACK", "journal clock moved backwards during capture");
        }
        validateCandidate(candidateBinding.snapshot, appendNowMs);
        const freshCanonical = canonicalLocalEditJson(candidateBinding.snapshot, "candidate fresh snapshot");
        const freshSha256 = localEditCanonicalSha256(candidateBinding.snapshot, "candidate fresh snapshot");
        if (freshCanonical !== candidateBinding.canonical || freshSha256 !== candidateBinding.sha256) {
          fail("LOCAL_EDIT_JOURNAL_CANDIDATE_DRIFT", "immutable candidate snapshot drifted before append");
        }
        await assertRootCas(rootBinding, "journal-preappend");
        await assertOwnedLock(rootBinding, lockBinding, "journal-preappend");

        const appendedAt = new Date(appendNowMs).toISOString();
        const entry = {
          schema_version: LOCAL_EDIT_CANDIDATE_JOURNAL_SCHEMA,
          sequence: index.count + 1,
          previous_entry_sha256: index.headSha256,
          candidate_id: candidateBinding.snapshot.candidate_id,
          candidate_sha256: candidateBinding.sha256,
          appended_at: appendedAt,
          candidate: candidateBinding.snapshot,
        };
        entry.entry_sha256 = localEditCanonicalSha256(entryHashMaterial(entry), "journal entry");
        const lineBytes = Buffer.from(`${canonicalLocalEditJson(entry, "journal entry")}\n`, "utf8");
        if (existingBytes.length + lineBytes.length > MAX_JOURNAL_BYTES) {
          fail("LOCAL_EDIT_JOURNAL_LIMIT_EXCEEDED", "journal byte limit reached");
        }

        if (before !== undefined) {
          const current = lstatSync(journalPath);
          if (current.nlink !== 1 || !sameIdentity(identity(before), identity(current))) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal pathname changed before append");
          }
        }
        await assertRootCas(rootBinding, "journal-preopen");
        const journalOpenFlags = before === undefined
          ? fsConstants.O_RDWR | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_EXCL
          : fsConstants.O_RDWR | fsConstants.O_APPEND;
        const journalHandle = await trackedOpen(
          journalPath,
          noFollowFlags(journalOpenFlags),
          0o600,
        );
        try {
          await assertRootCas(rootBinding, "journal-postopen");
          const opened = await journalHandle.stat();
          if (!opened.isFile() || opened.nlink !== 1 || opened.size !== existingBytes.length) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal size changed at append CAS");
          }
          if (before !== undefined && !sameIdentity(identity(before), identity(opened))) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal identity changed at append CAS");
          }
          const pathnameOpened = lstatSync(journalPath);
          if (pathnameOpened.nlink !== 1 || !sameIdentity(identity(opened), identity(pathnameOpened))) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal pathname does not bind the opened append file");
          }
          await assertOwnedLock(rootBinding, lockBinding, "journal-postopen");
          mutationStarted = true;
          const writeResult = await journalHandle.write(lineBytes, 0, lineBytes.length, null);
          if (writeResult.bytesWritten !== lineBytes.length) {
            fail("LOCAL_EDIT_JOURNAL_PARTIAL_APPEND", "journal append was partial");
          }
          await journalHandle.sync();
          await syncRootDirectory(rootBinding, before === undefined ? "journal-create" : "journal-append");
          const readback = Buffer.alloc(lineBytes.length);
          const readResult = await journalHandle.read(
            readback,
            0,
            readback.length,
            existingBytes.length,
          );
          if (readResult.bytesRead !== lineBytes.length || !readback.equals(lineBytes)) {
            fail("LOCAL_EDIT_JOURNAL_READBACK_FAILED", "journal readback did not match the single append");
          }
          const after = await journalHandle.stat();
          if (after.nlink !== 1 || after.size !== existingBytes.length + lineBytes.length) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal size is not the exact post-append size");
          }
          const pathnameAfter = lstatSync(journalPath);
          if (pathnameAfter.nlink !== 1 || !sameIdentity(identity(after), identity(pathnameAfter))) {
            fail("LOCAL_EDIT_JOURNAL_DRIFT", "journal pathname changed during append/readback");
          }
          await assertRootCas(rootBinding, "journal-postappend");
          await assertOwnedLock(rootBinding, lockBinding, "journal-postappend");
          durableReceipt = Object.freeze({
            sequence: entry.sequence,
            previous_head_sha256: entry.previous_entry_sha256,
            entry_sha256: entry.entry_sha256,
            candidate_sha256: entry.candidate_sha256,
            append_performed: true,
            fsync_performed: true,
            directory_fsync_performed: true,
            readback_verified: true,
          });
          if (postAppendCheck !== undefined) await postAppendCheck();
          await assertRootCas(rootBinding, "journal-postcheck");
          await assertOwnedLock(rootBinding, lockBinding, "journal-postcheck");
        } finally {
          await journalHandle.close();
        }
        result = durableReceipt;
      } catch (error) {
        primaryError = error;
      }
      try {
        if (
          rootBinding !== undefined
          && lockBinding !== undefined
          && (primaryError === undefined || mutationStarted === false)
        ) {
          await releaseOwnedLock(rootBinding, lockBinding);
        }
      } catch (error) {
        if (primaryError === undefined) primaryError = error;
      }
      try {
        if (lockBinding !== undefined) await lockBinding.handle.close();
      } catch (error) {
        if (primaryError === undefined) primaryError = error;
      }
      try {
        if (rootBinding !== undefined) await rootBinding.handle.close();
      } catch (error) {
        if (primaryError === undefined) primaryError = error;
      }
      if (primaryError !== undefined) {
        if (mutationStarted) {
          const terminal = new LocalEditCandidateJournalError(
            durableReceipt === undefined
              ? "LOCAL_EDIT_JOURNAL_MUTATION_UNCERTAIN_TERMINAL"
              : "LOCAL_EDIT_JOURNAL_DURABLE_APPEND_TERMINAL",
            durableReceipt === undefined
              ? "journal mutation began but durability is uncertain; retry is forbidden and the lock fence is retained"
              : "journal append is durable; post-append verification or cleanup failed and retry is forbidden",
          );
          Object.defineProperties(terminal, {
            cause: { value: primaryError, enumerable: false },
            causeCode: { value: primaryError?.code ?? "UNKNOWN", enumerable: true },
            ...(durableReceipt === undefined
              ? {}
              : { durableReceipt: { value: durableReceipt, enumerable: true } }),
            retrySafe: { value: false, enumerable: true },
          });
          throw terminal;
        }
        throw primaryError;
      }
      diagnostics.successful_appends += 1;
      return result;
    },
  };
  journalInstances.add(journal);
  return Object.freeze(journal);
}
