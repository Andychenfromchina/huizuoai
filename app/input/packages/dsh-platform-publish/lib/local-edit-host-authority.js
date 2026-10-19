import { createHash } from "node:crypto";
import { types as nodeTypes } from "node:util";

import {
  LOCAL_EDIT_PLATFORMS,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import {
  LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA,
  LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA,
} from "./local-edit-authority.js";

export const LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_SCHEMA =
  "baishang-local-edit-host-event-candidate.v1";
export const LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_STATUS =
  "UNVERIFIED_SOURCE_ONLY_HOST_EVENT_CANDIDATE_NO_HOST_ORIGIN";
export const LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_CONTRACT =
  "SOURCE_ONLY_CALLER_SUPPLIED_SESSION_CANDIDATE_PARSER_NO_HOST_PROMOTION_NO_PERSISTENCE_NO_REGISTRATION_NO_UPLOAD_NO_PUBLISH";
export const LOCAL_EDIT_HOST_AUTHORITY_SCOPE = "READY_AUTHORITY_CAPTURE_CANDIDATE_ONLY";
export const LOCAL_EDIT_AUTHORITY_CANDIDATE_SCHEMA =
  "baishang-local-edit-direct-human-authority-candidate.v1";

export const LOCAL_EDIT_RIGHTS_AUTHORITY_COMMAND_TEMPLATE =
  "确认本地真人剪辑READY权利凭证|package_id={package_id}|manifest_semantic_sha256={manifest_semantic_sha256}|source_sha256={source_sha256}|final_sha256={final_sha256}|rights_attestation_sha256={rights_attestation_sha256}|requested_platforms=[douyin,wechat_channels]|portrait=true|voice=true|public_distribution=true|third_party_background=true|scope=READY_AUTHORITY_CAPTURE_ONLY|upload_authorized=false|publish_authorized=false";
export const LOCAL_EDIT_HUMAN_FINAL_REVIEW_COMMAND_TEMPLATE =
  "确认本地真人剪辑READY人工终审凭证|package_id={package_id}|manifest_semantic_sha256={manifest_semantic_sha256}|source_sha256={source_sha256}|final_sha256={final_sha256}|human_final_review_sha256={human_final_review_sha256}|reviewed_final_sha256={final_sha256}|requested_platforms=[douyin,wechat_channels]|scope=READY_AUTHORITY_CAPTURE_ONLY|upload_authorized=false|publish_authorized=false";

export const LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS = 15 * 60 * 1000;
export const LOCAL_EDIT_RIGHTS_AUTHORITY_TTL_MS = 24 * 60 * 60 * 1000;
export const LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_TTL_MS = 4 * 60 * 60 * 1000;

const DIRECT_HUMAN_SOURCE_KEYS = new Set(["kind", "rpcId", "clientTimeZone"]);
const EXTRACTION_OPTION_KEYS = new Set(["clock"]);

export class LocalEditHostAuthorityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditHostAuthorityError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditHostAuthorityError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (nodeTypes.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function failPlainData(label, detail) {
  fail("LOCAL_EDIT_HOST_AUTHORITY_PLAIN_DATA_REQUIRED", `${label} ${detail}`);
}

function assertPlainDataTree(value, label = "value", state = {
  seen: new WeakSet(),
  nodes: 0,
}, depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      failPlainData(label, "must contain only canonical finite JSON numbers");
    }
    return value;
  }
  if (typeof value !== "object" || nodeTypes.isProxy(value)) {
    failPlainData(label, "must be a non-proxy JSON data tree");
  }
  if (depth > 64 || state.nodes >= 10_000) {
    failPlainData(label, "exceeds the fixed data-tree complexity limit");
  }
  state.nodes += 1;
  if (state.seen.has(value)) {
    failPlainData(label, "must not contain cycles or repeated object aliases");
  }
  state.seen.add(value);

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      failPlainData(label, "must use the exact Array prototype");
    }
    const expectedKeys = Array.from({ length: value.length }, (_unused, index) => String(index));
    const actualKeys = Reflect.ownKeys(value);
    if (
      actualKeys.length !== expectedKeys.length + 1
      || actualKeys.at(-1) !== "length"
      || !expectedKeys.every((key, index) => actualKeys[index] === key)
    ) {
      failPlainData(label, "must be dense and contain no extra or symbolic keys");
    }
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
        failPlainData(`${label}[${index}]`, "must be an own enumerable data property");
      }
      assertPlainDataTree(descriptor.value, `${label}[${index}]`, state, depth + 1);
    }
    return value;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    failPlainData(label, "must use the plain Object or null prototype");
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      failPlainData(label, "must not contain symbolic keys");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
      failPlainData(`${label}.${key}`, "must be an own enumerable data property");
    }
    assertPlainDataTree(descriptor.value, `${label}.${key}`, state, depth + 1);
  }
  return value;
}

function plainArraySnapshot(value, label) {
  if (!Array.isArray(value) || nodeTypes.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    failPlainData(label, "must be a non-proxy plain array");
  }
  const expectedKeys = Array.from({ length: value.length }, (_unused, index) => String(index));
  const actualKeys = Reflect.ownKeys(value);
  if (
    actualKeys.length !== expectedKeys.length + 1
    || actualKeys.at(-1) !== "length"
    || !expectedKeys.every((key, index) => actualKeys[index] === key)
  ) {
    failPlainData(label, "must be dense and contain no extra or symbolic keys");
  }
  return expectedKeys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
      failPlainData(`${label}[${key}]`, "must be an own enumerable data property");
    }
    return descriptor.value;
  });
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label} must be an object`);
  const actual = Reflect.ownKeys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label} keys must be exact`);
  }
  for (const key of actual) {
    if (typeof key !== "string") {
      fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label} keys must be strings`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
      fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label}.${key} must be an enumerable data property`);
    }
  }
  return value;
}

function ownDataProperty(value, key, label) {
  if (!isRecord(value)) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label} must be a plain non-proxy object`);
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `${label}.${key} must be an own enumerable data property`);
  }
  return descriptor.value;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalJson(value, label = "value") {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      fail("LOCAL_EDIT_HOST_AUTHORITY_CANONICAL_EVENT_INVALID", `${label} contains a non-finite number`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => canonicalJson(item, `${label}[${index}]`)).join(",")}]`;
  }
  if (!isRecord(value)) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_CANONICAL_EVENT_INVALID", `${label} is not canonical JSON`);
  }
  return `{${Object.keys(value).sort().map((key) => {
    const child = value[key];
    if (child === undefined) {
      fail("LOCAL_EDIT_HOST_AUTHORITY_CANONICAL_EVENT_INVALID", `${label}.${key} is undefined`);
    }
    return `${JSON.stringify(key)}:${canonicalJson(child, `${label}.${key}`)}`;
  }).join(",")}}`;
}

function canonicalBytes(value, label) {
  assertPlainDataTree(value, label);
  return Buffer.from(canonicalJson(value, label), "utf8");
}

// This is a stable semantic contract digest, not a module self-read.  A static
// import must remain free of business-file I/O so plugin mount can register a
// private around gate without touching the filesystem.  Release closure binds
// the module bytes separately.
export const LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256 = sha256(Buffer.from(
  "baishang-local-edit-host-event-candidate-parser.v2|source-only|direct-human-current-open-turn|optional-canonical-client-time-zone|no-host-promotion",
  "utf8",
));

function canonicalIso(epochMs, label) {
  if (!Number.isSafeInteger(epochMs) || epochMs < 0) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_TIME_INVALID", `${label} must be non-negative safe integer epoch-ms`);
  }
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_TIME_INVALID", `${label} is outside the supported clock range`);
  }
  return date.toISOString();
}

function assertExactPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || !value.every((platform, index) => platform === LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_SCOPE_INVALID",
      `${label} must be exactly ordered douyin,wechat_channels`,
    );
  }
}

function manifestBinding(manifest) {
  assertPlainDataTree(manifest, "manifest");
  assertLocalEditPublishManifest(manifest);
  assertExactPlatforms(manifest.requested_platforms, "manifest.requested_platforms");
  return {
    manifest_semantic_sha256: sha256(canonicalBytes(manifest, "manifest")),
    manifest_raw_file_binding_verified: false,
    asset_closure_binding_verified: false,
    package_id: manifest.package_id,
    source_sha256: manifest.source_video.sha256,
    final_sha256: manifest.final_video.sha256,
    rights_attestation_sha256: manifest.rights_attestation.sha256,
    human_final_review_sha256: manifest.human_final_review.sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
  };
}

function fillTemplate(template, binding) {
  return template.replace(/\{([a-z0-9_]+)\}/gu, (_match, key) => {
    const value = binding[key];
    if (typeof value !== "string") {
      fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", `command template binding ${key} is unavailable`);
    }
    return value;
  });
}

export function localEditRightsAuthorityCommand(manifest) {
  if (arguments.length !== 1) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "rights command accepts only manifest");
  }
  return fillTemplate(LOCAL_EDIT_RIGHTS_AUTHORITY_COMMAND_TEMPLATE, manifestBinding(manifest));
}

export function localEditHumanFinalReviewCommand(manifest) {
  if (arguments.length !== 1) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "human-final-review command accepts only manifest");
  }
  return fillTemplate(LOCAL_EDIT_HUMAN_FINAL_REVIEW_COMMAND_TEMPLATE, manifestBinding(manifest));
}

function assertDirectHumanSource(source) {
  if (!isRecord(source)) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED", "direct-human source must be an object");
  }
  const sourceKeys = Object.keys(source);
  if (
    !sourceKeys.includes("kind")
    || !sourceKeys.includes("rpcId")
    || sourceKeys.some((key) => !DIRECT_HUMAN_SOURCE_KEYS.has(key))
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "direct-human source keys drifted");
  }
  if (source.kind !== "user") {
    fail("LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED", "authority source must be direct human");
  }
  if (
    typeof source.rpcId !== "string" || source.rpcId.length < 1 || source.rpcId.length > 256
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED", "direct-human rpcId is invalid");
  }
  if (
    source.clientTimeZone !== undefined
      && (typeof source.clientTimeZone !== "string"
      || source.clientTimeZone.length < 1
      || source.clientTimeZone.length > 128
      || !/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/u.test(source.clientTimeZone)
      || source.clientTimeZone.split("/").some((part) => part === "." || part === ".."))
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED", "direct-human clientTimeZone is invalid");
  }
  if (source.clientTimeZone !== undefined) {
    let canonicalTimeZone;
    try {
      canonicalTimeZone = new Intl.DateTimeFormat("en-US", {
        timeZone: source.clientTimeZone,
      }).resolvedOptions().timeZone;
    } catch {
      fail("LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED", "direct-human clientTimeZone is unknown");
    }
    if (canonicalTimeZone !== source.clientTimeZone) {
      fail(
        "LOCAL_EDIT_HOST_AUTHORITY_DIRECT_HUMAN_REQUIRED",
        "direct-human clientTimeZone must use its canonical IANA spelling",
      );
    }
  }
}

function topLevelSession(exec) {
  const agent = ownDataProperty(exec, "agent", "exec");
  const session = ownDataProperty(agent, "session", "exec.agent");
  const header = ownDataProperty(session, "header", "exec.agent.session");
  const events = ownDataProperty(session, "events", "exec.agent.session");
  const sessionId = ownDataProperty(session, "id", "exec.agent.session");
  if (
    !isRecord(session)
    || !isRecord(header)
    || !Array.isArray(events)
  ) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_SESSION_REQUIRED",
      "authority extraction requires exec.agent.session.events from the current Host session",
    );
  }
  assertPlainDataTree(header, "session.header");
  if (
    header.origin !== undefined
    || header.parentSession !== undefined
    || header.version !== 0
    || (header.delegationDepth !== undefined && header.delegationDepth !== 0)
    || header.agentPreset !== "new-media"
  ) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_TOP_LEVEL_SESSION_REQUIRED",
      "subagent, forked, workflow and delegated sessions cannot capture local-edit authority",
    );
  }
  if (
    typeof sessionId !== "string"
    || sessionId.length === 0
    || typeof header.id !== "string"
    || header.id.length === 0
    || sessionId !== header.id
  ) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_SESSION_ID_REQUIRED",
      "session.id and session.header.id must be the same stable identifier",
    );
  }
  canonicalIso(header.createdAt, "session.header.createdAt");
  return { id: sessionId, header, events };
}

function currentOpenTurnAuthorityEvent(exec) {
  const session = topLevelSession(exec);
  const events = plainArraySnapshot(session.events, "session.events");
  for (let index = 0; index < events.length; index += 1) {
    assertPlainDataTree(events[index], `session.events[${index}]`);
  }
  let turnStartIndex = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === "turn/start") {
      turnStartIndex = index;
      break;
    }
  }
  if (turnStartIndex < 0) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_CURRENT_TURN_REQUIRED", "current turn/start is unavailable");
  }
  const turnStart = events[turnStartIndex];
  assertPlainDataTree(turnStart, "turn/start event");
  exactKeys(turnStart, ["type", "seq", "time", "data"], "turn/start event");
  exactKeys(turnStart.data, ["turn"], "turn/start data");
  const turn = turnStart?.data?.turn;
  if (
    !Number.isSafeInteger(turn)
    || turn < 0
    || !Number.isSafeInteger(turnStart.seq)
    || turnStart.seq < 0
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_CURRENT_TURN_REQUIRED", "current turn/start is malformed");
  }
  const turnStartTime = canonicalIso(turnStart.time, "turn/start.time");
  const tail = events.slice(turnStartIndex + 1);
  if (tail.some((event) => event?.type === "turn/end")) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_CLOSED_TURN_REJECTED", "closed or historical turn authority cannot be replayed");
  }

  const directHumanCandidates = tail.filter((event) => (
    event?.type === "user/message" && event?.data?.source?.kind === "user"
  ));
  if (directHumanCandidates.length !== 1) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_UNIQUE_DIRECT_HUMAN_REQUIRED",
      "current open turn must contain exactly one direct-human message",
    );
  }
  const event = directHumanCandidates[0];
  exactKeys(event, ["type", "seq", "time", "data", "surfaceOp"], "direct-human event");
  const message = event.data;
  assertDirectHumanSource(message.source);
  exactKeys(message, ["id", "role", "content", "source"], "direct-human message");
  if (
    message.role !== "user"
    || typeof message.id !== "string"
    || message.id.length < 1
    || message.id.length > 512
    || !Array.isArray(message.content)
    || message.content.length !== 1
  ) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_TEXT_ONLY_REQUIRED",
      "authority must be one direct-human pure-text message without attachments",
    );
  }
  const textBlock = message.content[0];
  exactKeys(textBlock, ["type", "text"], "direct-human text block");
  if (textBlock.type !== "text" || typeof textBlock.text !== "string") {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_TEXT_ONLY_REQUIRED",
      "authority must be one direct-human pure-text message without attachments",
    );
  }
  if (
    event.surfaceOp !== "append"
    || !Number.isSafeInteger(event.seq)
    || event.seq <= turnStart.seq
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_EVENT_INVALID", "direct-human source event is not a current append event");
  }
  const eventTime = canonicalIso(event.time, "direct-human event.time");
  if (session.header.createdAt > turnStart.time || turnStart.time > event.time) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_TIME_INVALID", "session, turn and event times are not monotonic");
  }
  const sourceEventSha256 = sha256(canonicalBytes(event, "direct-human event"));
  return {
    session,
    turn,
    turnStart,
    turnStartTime,
    event,
    eventTime,
    message,
    authorizationText: textBlock.text,
    sourceEventSha256,
  };
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function buildCandidateId(type, fixtureEventBinding, binding) {
  const immutableFixtureBinding = {
    session_id_candidate: fixtureEventBinding.session_id_candidate,
    session_created_at_ms_candidate: fixtureEventBinding.session_created_at_ms_candidate,
    human_message_id_candidate: fixtureEventBinding.human_message_id_candidate,
    turn_candidate: fixtureEventBinding.turn_candidate,
    turn_start_seq_candidate: fixtureEventBinding.turn_start_seq_candidate,
    turn_start_time_ms_candidate: fixtureEventBinding.turn_start_time_ms_candidate,
    source_event_seq_candidate: fixtureEventBinding.source_event_seq_candidate,
    source_event_time_ms_candidate: fixtureEventBinding.source_event_time_ms_candidate,
    source_event_candidate_sha256: fixtureEventBinding.source_event_candidate_sha256,
  };
  const digest = sha256(canonicalBytes({
    schema_version: "baishang-local-edit-host-event-candidate-id.v1",
    candidate_type: type,
    candidate_scope: LOCAL_EDIT_HOST_AUTHORITY_SCOPE,
    exporter_candidate_sha256: LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
    fixture_event_binding: immutableFixtureBinding,
    manifest_binding: binding,
  }, "candidate id binding"));
  return type === "RIGHTS"
    ? `local-edit-rights-candidate-${digest}`
    : `local-edit-human-review-candidate-${digest}`;
}

function parseEventCandidate(exec, manifest, type, clock) {
  const binding = manifestBinding(manifest);
  const source = currentOpenTurnAuthorityEvent(exec);
  const nowMs = clock();
  const extractedAt = canonicalIso(nowMs, "Host clock");
  if (source.event.time > nowMs || nowMs - source.event.time > LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_EVENT_STALE",
      "direct-human authority event must be no more than 15 minutes old and not in the future",
    );
  }

  const expectedCommand = type === "RIGHTS"
    ? fillTemplate(LOCAL_EDIT_RIGHTS_AUTHORITY_COMMAND_TEMPLATE, binding)
    : fillTemplate(LOCAL_EDIT_HUMAN_FINAL_REVIEW_COMMAND_TEMPLATE, binding);
  if (source.authorizationText !== expectedCommand) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_EXACT_COMMAND_REQUIRED",
      "direct-human authority text must exactly equal the manifest-bound command template",
    );
  }

  const sessionCreatedAt = canonicalIso(source.session.header.createdAt, "session.header.createdAt");
  const fixtureEventBinding = {
    session_id_candidate: source.session.id,
    session_created_at_ms_candidate: source.session.header.createdAt,
    session_created_at_candidate: sessionCreatedAt,
    human_message_id_candidate: source.message.id,
    turn_candidate: source.turn,
    turn_start_seq_candidate: source.turnStart.seq,
    turn_start_time_ms_candidate: source.turnStart.time,
    turn_start_time_candidate: source.turnStartTime,
    source_event_seq_candidate: source.event.seq,
    source_event_time_ms_candidate: source.event.time,
    source_event_time_candidate: source.eventTime,
    extracted_at_ms: nowMs,
    extracted_at: extractedAt,
    source_event_candidate_sha256: source.sourceEventSha256,
  };
  const ttlMs = type === "RIGHTS"
    ? LOCAL_EDIT_RIGHTS_AUTHORITY_TTL_MS
    : LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_TTL_MS;
  const proposedExpiresAt = canonicalIso(source.event.time + ttlMs, "candidate proposed_expires_at");
  const registrationDeadline = canonicalIso(
    source.event.time + LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS,
    "candidate registration_deadline",
  );
  const candidateId = buildCandidateId(type, fixtureEventBinding, binding);
  const commonCandidate = {
    schema_version: LOCAL_EDIT_AUTHORITY_CANDIDATE_SCHEMA,
    status: "UNVERIFIED_SOURCE_ONLY_CANDIDATE",
    candidate_id: candidateId,
    intended_authority_schema: type === "RIGHTS"
      ? LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA
      : LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA,
    manifest_semantic_sha256: binding.manifest_semantic_sha256,
    package_id: binding.package_id,
    source_sha256: binding.source_sha256,
    final_sha256: binding.final_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    observed_at_candidate: source.eventTime,
    registration_deadline_candidate: registrationDeadline,
    proposed_expires_at_candidate: proposedExpiresAt,
    source_event_candidate_sha256: source.sourceEventSha256,
    exporter_candidate_sha256: LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
    intended_authority_kind: "DIRECT_HUMAN_HOST_ATTESTATION",
    host_origin_verified: false,
    promotable_by_this_module: false,
  };
  const authorityCandidate = type === "RIGHTS"
    ? {
        ...commonCandidate,
        attestation_artifact_sha256: binding.rights_attestation_sha256,
        rights: {
          portrait: true,
          voice: true,
          public_distribution: true,
          third_party_background: true,
        },
      }
    : {
        ...commonCandidate,
        review_artifact_sha256: binding.human_final_review_sha256,
      };

  return deepFreeze({
    schema_version: LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_SCHEMA,
    status: LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_STATUS,
    contract: LOCAL_EDIT_HOST_AUTHORITY_EXTRACTION_CONTRACT,
    candidate_type: type,
    candidate_scope: LOCAL_EDIT_HOST_AUTHORITY_SCOPE,
    source_only: true,
    fixture_exec_authoritative: false,
    handwritten_authority_authoritative: false,
    host_event_observed: false,
    host_event_origin_verified: false,
    host_event_sha256: null,
    authority_ids: [],
    rights_authority_captured: false,
    human_review_authority_captured: false,
    production_host_integration_verified: false,
    persistence_performed: false,
    ready_registration_performed: false,
    upload_authorized: false,
    publish_authorized: false,
    fixture_event_binding: fixtureEventBinding,
    manifest_binding: binding,
    authority_candidate: authorityCandidate,
  });
}

/**
 * Factory seam for deterministic source-only fixtures. The returned parser
 * never promotes its caller-supplied session object into Host authority.
 */
export function createLocalEditHostEventCandidateParser(options = {}) {
  if (
    !isRecord(options)
    || Reflect.ownKeys(options).some((key) => typeof key !== "string" || !EXTRACTION_OPTION_KEYS.has(key))
    || Reflect.ownKeys(options).some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(options, key);
      return !descriptor || !("value" in descriptor) || descriptor.enumerable !== true;
    })
  ) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "extractor options allow only clock");
  }
  const clock = options.clock ?? Date.now;
  if (typeof clock !== "function") {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "extractor clock must be a function");
  }
  return Object.freeze({
    parseRightsCandidate(exec, manifest) {
      if (arguments.length !== 2) {
        fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "rights capture accepts only exec and manifest");
      }
      return parseEventCandidate(exec, manifest, "RIGHTS", clock);
    },
    parseHumanFinalReviewCandidate(exec, manifest) {
      if (arguments.length !== 2) {
        fail(
          "LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID",
          "human-final-review capture accepts only exec and manifest",
        );
      }
      return parseEventCandidate(exec, manifest, "HUMAN_FINAL_REVIEW", clock);
    },
  });
}

const sourceOnlyParser = createLocalEditHostEventCandidateParser();

export function parseLocalEditRightsHostEventCandidate(exec, manifest) {
  if (arguments.length !== 2) {
    fail("LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID", "rights capture accepts only exec and manifest");
  }
  return sourceOnlyParser.parseRightsCandidate(exec, manifest);
}

export function parseLocalEditHumanFinalReviewHostEventCandidate(exec, manifest) {
  if (arguments.length !== 2) {
    fail(
      "LOCAL_EDIT_HOST_AUTHORITY_INPUT_INVALID",
      "human-final-review capture accepts only exec and manifest",
    );
  }
  return sourceOnlyParser.parseHumanFinalReviewCandidate(exec, manifest);
}
