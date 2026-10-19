import { createHash } from "node:crypto";
import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

import {
  LOCAL_EDIT_MANIFEST_FILENAME,
  LOCAL_EDIT_PLATFORMS,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import {
  LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS,
  LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
  createLocalEditHostEventCandidateParser,
} from "./local-edit-host-authority.js";
import {
  LOCAL_EDIT_CANDIDATE_SCHEMA,
  LOCAL_EDIT_HOST_TOOL_DISPATCH_STATUS,
  isLocalEditCandidateJournal,
} from "./local-edit-candidate-journal.js";
import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";

export const LOCAL_EDIT_HOST_DISPATCH_TOOL_NAME = "platform_local_edit_host_candidate_capture";
export const LOCAL_EDIT_HOST_DISPATCH_OUTPUT_SCHEMA = "baishang-local-edit-host-dispatch-receipt.v1";
export const LOCAL_EDIT_HOST_DISPATCH_CONTRACT =
  "SOURCE_ONLY_REAL_EXEC_GETTER_CANDIDATE_JOURNAL_NO_RUNTIME_OBSERVATION_NO_AUTHORITY_PASS_NO_READY_NO_UPLOAD_NO_PUBLISH";
export const LOCAL_EDIT_MAX_MANIFEST_BYTES = 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_PATH_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const FACTORY_OPTION_KEYS = new Set(["journal", "clock"]);

export class LocalEditHostDispatchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditHostDispatchError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditHostDispatchError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_HOST_DISPATCH_INPUT_INVALID", `${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) {
    fail("LOCAL_EDIT_HOST_DISPATCH_INPUT_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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
    fail("LOCAL_EDIT_HOST_DISPATCH_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function directoryFlags() {
  if (!Number.isInteger(fsConstants.O_DIRECTORY)) {
    fail("LOCAL_EDIT_HOST_DISPATCH_UNSUPPORTED", "O_DIRECTORY is required");
  }
  return noFollowFlags(fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
}

function assertManifestPath(path) {
  if (
    typeof path !== "string"
    || path.includes("\0")
    || path.includes("\\")
    || path.length > 1024
    || isAbsolute(path)
    || posix.normalize(path) !== path
  ) {
    fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", "manifestPath must be one canonical relative POSIX path");
  }
  const parts = path.split("/");
  if (
    parts.length < 3
    || parts[0] !== "packages"
    || parts.at(-1) !== LOCAL_EDIT_MANIFEST_FILENAME
    || parts.some((part) => !SAFE_PATH_COMPONENT.test(part) || part === "." || part === "..")
  ) {
    fail(
      "LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID",
      `manifestPath must match packages/**/${LOCAL_EDIT_MANIFEST_FILENAME}`,
    );
  }
  return path;
}

function assertWorkspaceRootSyntax(path) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0") || resolve(path) !== path) {
    fail("LOCAL_EDIT_HOST_DISPATCH_WORKSPACE_INVALID", "session cwd must be a canonical absolute path");
  }
  return path;
}

async function assertWorkspaceDirectoryChain(binding, stage) {
  for (const directory of binding.directories) {
    let pathname;
    let canonical;
    try {
      pathname = lstatSync(directory.path);
      canonical = realpathSync(directory.path);
    } catch (error) {
      fail(
        "LOCAL_EDIT_HOST_DISPATCH_DIRECTORY_DRIFT",
        `${stage}: bound directory is unavailable: ${error.message}`,
      );
    }
    const held = await directory.handle.stat();
    if (
      !pathname.isDirectory()
      || pathname.isSymbolicLink()
      || !held.isDirectory()
      || canonical !== directory.path
      || !sameIdentity(directory.identity, directoryIdentity(pathname))
      || !sameIdentity(directory.identity, directoryIdentity(held))
    ) {
      fail(
        "LOCAL_EDIT_HOST_DISPATCH_DIRECTORY_DRIFT",
        `${stage}: workspace root or manifest parent identity changed`,
      );
    }
  }
}

async function openWorkspaceDirectoryChain(workspaceRoot, manifestPath) {
  const root = assertWorkspaceRootSyntax(workspaceRoot);
  const parts = manifestPath.split("/").slice(0, -1);
  const paths = [root];
  let current = root;
  for (const part of parts) {
    current = resolve(current, part);
    const rel = relative(root, current);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", "manifest parent escapes the session workspace");
    }
    paths.push(current);
  }
  const directories = [];
  try {
    for (const path of paths) {
      let before;
      let canonical;
      try {
        before = lstatSync(path);
        canonical = realpathSync(path);
      } catch (error) {
        fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", `manifest parent is unavailable: ${error.message}`);
      }
      if (!before.isDirectory() || before.isSymbolicLink() || canonical !== path) {
        fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", "workspace and manifest parents must be canonical real directories");
      }
      const handle = await open(path, directoryFlags());
      try {
        const held = await handle.stat();
        if (!held.isDirectory() || !sameIdentity(directoryIdentity(before), directoryIdentity(held))) {
          fail("LOCAL_EDIT_HOST_DISPATCH_DIRECTORY_DRIFT", "manifest parent changed while opened");
        }
        directories.push({ path, handle, identity: directoryIdentity(held) });
      } catch (error) {
        await handle.close();
        throw error;
      }
      await assertWorkspaceDirectoryChain({ directories }, "directory-chain-open");
    }
    return {
      directories,
      async assert(stage) {
        await assertWorkspaceDirectoryChain(this, stage);
      },
      async close() {
        for (const directory of [...directories].reverse()) await directory.handle.close();
      },
    };
  } catch (error) {
    for (const directory of [...directories].reverse()) await directory.handle.close();
    throw error;
  }
}

async function digestHandle(handle, size, label) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(size, 1)));
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", `${label} truncated while held`);
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

async function readHandleFully(handle, size) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest truncated while held");
    offset += bytesRead;
  }
  return bytes;
}

/** Open and bind one canonical workspace manifest; caller must close the result. */
export async function openLocalEditCanonicalManifest(workspaceRoot, manifestPath) {
  const relativePath = assertManifestPath(manifestPath);
  const root = assertWorkspaceRootSyntax(workspaceRoot);
  const absolutePath = resolve(root, relativePath);
  const directoryChain = await openWorkspaceDirectoryChain(root, relativePath);
  let before;
  try {
    await directoryChain.assert("manifest-pre-lstat");
    before = lstatSync(absolutePath);
  } catch (error) {
    await directoryChain.close();
    fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", `manifest is unavailable: ${error.message}`);
  }
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || before.size < 2
    || before.size > LOCAL_EDIT_MAX_MANIFEST_BYTES
  ) {
    await directoryChain.close();
    fail("LOCAL_EDIT_HOST_DISPATCH_PATH_INVALID", "manifest must be one bounded regular non-symlink file");
  }
  let handle;
  try {
    await directoryChain.assert("manifest-preopen");
    handle = await open(absolutePath, noFollowFlags(fsConstants.O_RDONLY));
    await directoryChain.assert("manifest-postopen");
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || !sameIdentity(identity(before), identity(opened))) {
      fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest changed while opened");
    }
    const bytes = await readHandleFully(handle, opened.size);
    const rawSha256 = sha256(bytes);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      fail("LOCAL_EDIT_HOST_DISPATCH_JSON_INVALID", "manifest must be valid UTF-8");
    }
    let manifest;
    try {
      manifest = parseDuplicateSafeJson(text);
      assertLocalEditPublishManifest(manifest);
    } catch (error) {
      fail("LOCAL_EDIT_HOST_DISPATCH_JSON_INVALID", `manifest rejected: ${error.message}`);
    }
    const semanticSha256 = localEditCanonicalSha256(manifest, "manifest");
    const openedIdentity = identity(opened);
    let closed = false;
    return Object.freeze({
      manifest,
      manifestPath: relativePath,
      absolutePath,
      rawSha256,
      semanticSha256,
      size: opened.size,
      async assertEndCas() {
        if (closed) fail("LOCAL_EDIT_HOST_DISPATCH_FILE_CLOSED", "manifest binding is already closed");
        await directoryChain.assert("manifest-END-start");
        const held = identity(await handle.stat());
        let pathname;
        try {
          pathname = identity(lstatSync(absolutePath));
        } catch (error) {
          fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", `manifest pathname disappeared: ${error.message}`);
        }
        if (!sameIdentity(openedIdentity, held) || !sameIdentity(openedIdentity, pathname)) {
          fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest identity changed before END CAS");
        }
        if (held.nlink !== 1 || pathname.nlink !== 1) {
          fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest became hardlinked before END CAS");
        }
        if (await digestHandle(handle, opened.size, "manifest") !== rawSha256) {
          fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest bytes changed before END CAS");
        }
        await directoryChain.assert("manifest-END-after-digest");
        const finalPathname = identity(lstatSync(absolutePath));
        const finalHeld = identity(await handle.stat());
        if (
          finalPathname.nlink !== 1
          || finalHeld.nlink !== 1
          || !sameIdentity(openedIdentity, finalPathname)
          || !sameIdentity(openedIdentity, finalHeld)
        ) {
          fail("LOCAL_EDIT_HOST_DISPATCH_FILE_DRIFT", "manifest identity changed at END CAS completion");
        }
        return true;
      },
      async close() {
        if (!closed) {
          closed = true;
          try {
            await handle.close();
          } finally {
            await directoryChain.close();
          }
        }
      },
    });
  } catch (error) {
    try {
      if (handle !== undefined) await handle.close();
    } finally {
      await directoryChain.close();
    }
    throw error;
  }
}

function runtimeSessionSnapshot(exec, args) {
  if (
    exec === null
    || typeof exec !== "object"
    || typeof exec.token !== "symbol"
    || typeof exec.callId !== "string"
    || exec.callId.length < 1
    || typeof exec.rootCallId !== "string"
    || exec.rootCallId.length < 1
    || exec.name !== LOCAL_EDIT_HOST_DISPATCH_TOOL_NAME
    || exec.arguments !== args
    || !Object.isFrozen(args)
    || !(exec.signal instanceof AbortSignal)
    || typeof exec.deferContext !== "function"
    || typeof exec.concludeTurn !== "function"
  ) {
    fail("LOCAL_EDIT_HOST_DISPATCH_FRAMEWORK_EXEC_REQUIRED", "DSH ToolRunContext shape is required");
  }
  const agent = exec.agent;
  if (agent === null || typeof agent !== "object" || Object.getPrototypeOf(agent) === Object.prototype) {
    fail("LOCAL_EDIT_HOST_DISPATCH_FRAMEWORK_EXEC_REQUIRED", "a runtime Agent getter is required");
  }
  const session = Reflect.get(agent, "session");
  if (session === null || typeof session !== "object" || Object.getPrototypeOf(session) === Object.prototype) {
    fail("LOCAL_EDIT_HOST_DISPATCH_FRAMEWORK_EXEC_REQUIRED", "a runtime Session getter is required");
  }
  const sessionId = Reflect.get(session, "id");
  const header = Reflect.get(session, "header");
  const events = Reflect.get(session, "events");
  const descriptorFor = (value, key) => {
    let current = value;
    while (current !== null) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor !== undefined) return descriptor;
      current = Object.getPrototypeOf(current);
    }
    return undefined;
  };
  if (
    typeof sessionId !== "string"
    || sessionId.length < 1
    || !isRecord(header)
    || !Array.isArray(events)
    || typeof descriptorFor(session, "id")?.get !== "function"
    || typeof descriptorFor(session, "events")?.get !== "function"
    || header.id !== sessionId
    || header.version !== 0
    || header.agentPreset !== "new-media"
    || typeof header.cwd !== "string"
    || header.origin !== undefined
    || header.parentSession !== undefined
    || (header.delegationDepth !== undefined && header.delegationDepth !== 0)
  ) {
    fail("LOCAL_EDIT_HOST_DISPATCH_TOP_LEVEL_SESSION_REQUIRED", "current top-level new-media session is required");
  }
  return {
    workspaceRoot: header.cwd,
    fixtureExec: { agent: { session: { id: sessionId, header, events } } },
  };
}

function validateArgs(args) {
  exactKeys(args, ["manifestPath", "candidateType", "expectedJournalHeadSha256"], "tool arguments");
  assertManifestPath(args.manifestPath);
  if (!['RIGHTS', 'HUMAN_FINAL_REVIEW'].includes(args.candidateType)) {
    fail("LOCAL_EDIT_HOST_DISPATCH_INPUT_INVALID", "candidateType is unsupported");
  }
  if (typeof args.expectedJournalHeadSha256 !== "string" || !SHA256.test(args.expectedJournalHeadSha256)) {
    fail("LOCAL_EDIT_HOST_DISPATCH_INPUT_INVALID", "expectedJournalHeadSha256 must be a lowercase SHA-256");
  }
  return args;
}

function outputSchema() {
  const string = { type: "string" };
  const boolean = { type: "boolean" };
  const integer = { type: "integer" };
  const properties = {
    schema_version: string,
    status: string,
    contract: string,
    candidate_id: string,
    candidate_type: string,
    source_only: boolean,
    candidate_exec_getter_shape_checked: boolean,
    host_tool_dispatch_runtime_observed: boolean,
    host_origin_verified: boolean,
    authority_pass: boolean,
    ready_registration_performed: boolean,
    upload_authorized: boolean,
    publish_authorized: boolean,
    requested_platforms: { type: "array", items: string },
    manifest_path: string,
    manifest_raw_sha256: string,
    manifest_semantic_sha256: string,
    manifest_end_cas_verified: boolean,
    source_event_candidate_sha256: string,
    session_id_candidate: string,
    human_message_id_candidate: string,
    journal_sequence: integer,
    journal_previous_head_sha256: string,
    journal_entry_sha256: string,
    journal_append_performed: boolean,
    journal_fsync_performed: boolean,
    journal_directory_fsync_performed: boolean,
    journal_readback_verified: boolean,
    production_host_integration_verified: boolean,
  };
  return { type: "object", additionalProperties: false, properties, required: Object.keys(properties) };
}

/** Create an unregistered source-only ToolDefinition. */
export function createLocalEditHostDispatchCandidateTool(options) {
  if (
    !isRecord(options)
    || Object.keys(options).some((key) => !FACTORY_OPTION_KEYS.has(key))
    || !isLocalEditCandidateJournal(options.journal)
  ) {
    fail("LOCAL_EDIT_HOST_DISPATCH_FACTORY_INVALID", "factory requires one branded candidate journal");
  }
  const clock = options.clock ?? Date.now;
  if (typeof clock !== "function") fail("LOCAL_EDIT_HOST_DISPATCH_FACTORY_INVALID", "clock must be a function");
  const parser = createLocalEditHostEventCandidateParser({ clock });

  return Object.freeze({
    name: LOCAL_EDIT_HOST_DISPATCH_TOOL_NAME,
    description: "Source-only local-edit Host-event candidate capture. Reads one canonical workspace manifest and the current DSH ToolRunContext session getter, then appends only an UNVERIFIED candidate. It never grants READY, upload, or publish authority.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestPath: {
          type: "string",
          description: `Canonical cwd-relative packages/**/${LOCAL_EDIT_MANIFEST_FILENAME} path.`,
        },
        candidateType: { type: "string", enum: ["RIGHTS", "HUMAN_FINAL_REVIEW"] },
        expectedJournalHeadSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      },
      required: ["manifestPath", "candidateType", "expectedJournalHeadSha256"],
    },
    output: {
      schema: outputSchema(),
      render: (_args, value) => [{
        type: "text",
        text: `Recorded source-only candidate ${value.candidate_id}; Host runtime origin, authority PASS, READY, upload and publish remain unverified/false.`,
      }],
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs, exec) {
      const args = validateArgs(rawArgs);
      if (exec?.signal?.aborted) fail("LOCAL_EDIT_HOST_DISPATCH_ABORTED", "tool call was aborted");
      const runtime = runtimeSessionSnapshot(exec, args);
      const bound = await openLocalEditCanonicalManifest(runtime.workspaceRoot, args.manifestPath);
      try {
        if (exec.signal.aborted) fail("LOCAL_EDIT_HOST_DISPATCH_ABORTED", "tool call was aborted");
        const fixtureCandidate = args.candidateType === "RIGHTS"
          ? parser.parseRightsCandidate(runtime.fixtureExec, bound.manifest)
          : parser.parseHumanFinalReviewCandidate(runtime.fixtureExec, bound.manifest);
        const immutableIdBinding = {
          schema_version: LOCAL_EDIT_CANDIDATE_SCHEMA,
          candidate_type: args.candidateType,
          manifest_path: args.manifestPath,
          manifest_raw_sha256: bound.rawSha256,
          manifest_semantic_sha256: bound.semanticSha256,
          fixture_candidate_id: fixtureCandidate.authority_candidate.candidate_id,
          source_event_candidate_sha256:
            fixtureCandidate.fixture_event_binding.source_event_candidate_sha256,
        };
        const idDigest = sha256(Buffer.from(canonicalLocalEditJson(immutableIdBinding), "utf8"));
        const candidateId = args.candidateType === "RIGHTS"
          ? `local-edit-rights-dispatch-candidate-${idDigest}`
          : `local-edit-human-review-dispatch-candidate-${idDigest}`;
        const candidate = {
          schema_version: LOCAL_EDIT_CANDIDATE_SCHEMA,
          status: LOCAL_EDIT_HOST_TOOL_DISPATCH_STATUS,
          candidate_id: candidateId,
          candidate_type: args.candidateType,
          registration_deadline_candidate:
            fixtureCandidate.authority_candidate.registration_deadline_candidate,
          source_only: true,
          candidate_exec_getter_shape_checked: true,
          host_tool_dispatch_runtime_observed: false,
          host_origin_verified: false,
          authority_pass: false,
          ready_registration_performed: false,
          upload_authorized: false,
          publish_authorized: false,
          requested_platforms: [...LOCAL_EDIT_PLATFORMS],
          manifest_binding: {
            manifest_path: args.manifestPath,
            manifest_raw_sha256: bound.rawSha256,
            manifest_semantic_sha256: bound.semanticSha256,
            manifest_size: bound.size,
            package_id: bound.manifest.package_id,
            source_sha256: bound.manifest.source_video.sha256,
            final_sha256: bound.manifest.final_video.sha256,
          },
          event_binding: {
            session_id_candidate: fixtureCandidate.fixture_event_binding.session_id_candidate,
            human_message_id_candidate: fixtureCandidate.fixture_event_binding.human_message_id_candidate,
            turn_candidate: fixtureCandidate.fixture_event_binding.turn_candidate,
            source_event_seq_candidate: fixtureCandidate.fixture_event_binding.source_event_seq_candidate,
            source_event_time_candidate: fixtureCandidate.fixture_event_binding.source_event_time_candidate,
            source_event_candidate_sha256:
              fixtureCandidate.fixture_event_binding.source_event_candidate_sha256,
          },
          fixture_parser_binding: {
            parser_schema_version: fixtureCandidate.schema_version,
            parser_status: fixtureCandidate.status,
            parser_candidate_id: fixtureCandidate.authority_candidate.candidate_id,
            parser_exporter_sha256: LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
            parser_host_origin_verified: false,
          },
        };
        const journalReceipt = await options.journal.capture(candidate, {
          expectedHeadSha256: args.expectedJournalHeadSha256,
          preAppendCheck: async () => {
            if (exec.signal.aborted) fail("LOCAL_EDIT_HOST_DISPATCH_ABORTED", "tool call was aborted");
            await bound.assertEndCas();
          },
          postAppendCheck: async () => {
            if (exec.signal.aborted) fail("LOCAL_EDIT_HOST_DISPATCH_ABORTED", "tool call was aborted");
            await bound.assertEndCas();
          },
        });
        return Object.freeze({
          schema_version: LOCAL_EDIT_HOST_DISPATCH_OUTPUT_SCHEMA,
          status: LOCAL_EDIT_HOST_TOOL_DISPATCH_STATUS,
          contract: LOCAL_EDIT_HOST_DISPATCH_CONTRACT,
          candidate_id: candidateId,
          candidate_type: args.candidateType,
          source_only: true,
          candidate_exec_getter_shape_checked: true,
          host_tool_dispatch_runtime_observed: false,
          host_origin_verified: false,
          authority_pass: false,
          ready_registration_performed: false,
          upload_authorized: false,
          publish_authorized: false,
          requested_platforms: [...LOCAL_EDIT_PLATFORMS],
          manifest_path: args.manifestPath,
          manifest_raw_sha256: bound.rawSha256,
          manifest_semantic_sha256: bound.semanticSha256,
          manifest_end_cas_verified: true,
          source_event_candidate_sha256:
            fixtureCandidate.fixture_event_binding.source_event_candidate_sha256,
          session_id_candidate: fixtureCandidate.fixture_event_binding.session_id_candidate,
          human_message_id_candidate: fixtureCandidate.fixture_event_binding.human_message_id_candidate,
          journal_sequence: journalReceipt.sequence,
          journal_previous_head_sha256: journalReceipt.previous_head_sha256,
          journal_entry_sha256: journalReceipt.entry_sha256,
          journal_append_performed: journalReceipt.append_performed,
          journal_fsync_performed: journalReceipt.fsync_performed,
          journal_directory_fsync_performed: journalReceipt.directory_fsync_performed,
          journal_readback_verified: journalReceipt.readback_verified,
          production_host_integration_verified: false,
        });
      } finally {
        await bound.close();
      }
    },
  });
}
