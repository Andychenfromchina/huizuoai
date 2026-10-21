/** Native V4 metadata and generation-owned relationship validation. */
import { isAbsolute } from 'node:path';
import { SessionFormatError, SessionFormatUnsupportedMigrationError, isSessionFormatJsonObject, sessionFormatCount } from '@deepseek-ai/dsh-session-format';
import { assertV4DeveloperData } from "./developer.js";
import { assertV4LifecycleRelationships } from "./relationships.js";
import { assertV4MessageSources } from "./message-sources.js";
import { catalogFact } from "./facts.js";
import { assertV4RetiredSyntax } from "./retired-syntax.js";
import { assertV4SystemMessageFields } from "./system-message.js";
import { assertV4ForkResult } from "./fork-result.js";
import { assertV4ToolResultMessage } from "./tool-role.js";
/**
 * Validate the exact native V4 logical header.
 * @param header - decoded or otherwise untrusted V4 Session header candidate.
 */
export function assertReleasedV4Header(header) {
    if (!isSessionFormatJsonObject(header) || header['version'] !== 4)
        throw new SessionFormatError('expected format v4 header');
    const required = ['version', 'id', 'createdAt', 'isSeeded', 'delegationDepth'];
    const allowed = new Set([...required, 'cwd', 'parentSession', 'origin', 'agentPreset', 'accountOwner']);
    const missing = required.find(key => !Object.hasOwn(header, key));
    const unexpected = Object.keys(header).find(key => !allowed.has(key));
    if (missing !== undefined)
        throw new SessionFormatError(`format v4 header lacks required field ${missing}`);
    if (unexpected !== undefined)
        throw new SessionFormatError(`format v4 header has unexpected field ${unexpected}`);
    if (typeof header.id !== 'string')
        throw new SessionFormatError('format v4 header id must be a string');
    sessionFormatCount(header.createdAt, 'format v4 header createdAt');
    sessionFormatCount(header.delegationDepth, 'format v4 header delegationDepth');
    if (typeof header.isSeeded !== 'boolean')
        throw new SessionFormatError('format v4 header isSeeded must be boolean');
    if (header.cwd !== undefined && (typeof header.cwd !== 'string' || !isAbsolute(header.cwd))) {
        throw new SessionFormatError('format v4 header cwd must be absolute');
    }
    for (const key of ['parentSession', 'agentPreset']) {
        if (header[key] !== undefined && typeof header[key] !== 'string') {
            throw new SessionFormatError(`format v4 header ${key} must be a string`);
        }
    }
    const owner = header['accountOwner'];
    if (owner !== undefined) {
        if (!isSessionFormatJsonObject(owner) || Object.keys(owner).length !== 2
            || typeof owner['platformOrigin'] !== 'string' || typeof owner['memberId'] !== 'string'
            || !owner['memberId'] || /[\s\u0000-\u001f\u007f]/u.test(owner['memberId'])) {
            throw new SessionFormatError('format v4 accountOwner must contain only platformOrigin and a non-empty memberId');
        }
        const url = URL.parse(owner['platformOrigin']);
        if (url === null || url.origin !== owner['platformOrigin']
            || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
            throw new SessionFormatError('format v4 accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin');
        }
    }
    if (header.origin !== undefined && header.origin !== 'subagent') {
        throw new SessionFormatError('format v4 header origin must be "subagent"');
    }
}
/**
 * Validate V4 inheritance, vocabulary, native message admission, and
 * lifecycle, compaction, tool, retry, title, command, catalog, and delivery ownership.
 * Installed Session restoration owns common event envelopes and message acceptance.
 * @param artifact - complete detached V4 artifact.
 * @param knownEventTypes - event types understood by the installed Session package.
 * @returns the validated artifact, with a detached view for legacy Ark command results.
 */
export function restoreReleasedV4Artifact(artifact, knownEventTypes) {
    assertReleasedV4Header(artifact.header);
    const cut = sessionFormatCount(artifact.inheritedEventCount, 'format v4 inherited event count');
    if (cut > artifact.events.length)
        throw new SessionFormatError('format v4 inherited event count exceeds its events');
    if (!artifact.header.isSeeded && cut !== 0)
        throw new SessionFormatError('unseeded format v4 Session has inherited events');
    let lastInheritedMarker;
    for (const [index, event] of artifact.events.entries()) {
        if (!knownEventTypes.has(event.type) && event['ignorable'] !== true) {
            throw new SessionFormatUnsupportedMigrationError(`format v4 contains unknown event type ${JSON.stringify(event.type)} at seq ${index}`);
        }
        if (event.seq !== index)
            throw new SessionFormatError(`format v4 event ${index} is not dense`);
        if (!knownEventTypes.has(event.type))
            continue;
        assertV4RetiredSyntax(event);
        assertV4SystemMessageFields(event);
        assertV4ToolResultMessage(event);
        assertV4ForkResult(event);
        if (event.type === 'session/end-seed' && isSessionFormatJsonObject(event.data)
            && event.data['inherited'] === true)
            lastInheritedMarker = index;
    }
    if (artifact.header.isSeeded && lastInheritedMarker !== cut) {
        throw new SessionFormatError('format v4 seeded header disagrees with its last inherited end-seed marker');
    }
    if (!artifact.header.isSeeded && lastInheritedMarker !== undefined) {
        throw new SessionFormatError('format v4 unseeded Session contains an inherited end-seed marker');
    }
    return restoreReleasedV4Relationships(artifact, knownEventTypes);
}
/**
 * Project the legacy Ark command result before enforcing unchanged V4 relationships.
 * @param artifact - decoded artifact with its final inherited cut; never mutated.
 * @param knownEventTypes - installed event types whose relationships this reader interprets.
 * @returns the input artifact, or a detached view omitting only legacy own-run presentation pointers.
 */
export function restoreReleasedV4Relationships(artifact, knownEventTypes) {
    const restored = projectLegacyArkCommandSources(artifact, knownEventTypes);
    assertReleasedV4Relationships(restored, knownEventTypes);
    return restored;
}
/** Omit only the legacy Ark result's own-run presentation pointer; never mutate stored events. */
function projectLegacyArkCommandSources(artifact, knownEventTypes) {
    if (!knownEventTypes.has('command/run') || !knownEventTypes.has('command/done'))
        return artifact;
    const runs = new Map();
    for (const event of artifact.events) {
        if (event.type !== 'command/run' || !isSessionFormatJsonObject(event.data))
            continue;
        const id = event.data['commandId'];
        if (typeof id === 'string')
            runs.set(id, runs.has(id) ? null : event);
    }
    let events;
    for (const [index, event] of artifact.events.entries()) {
        if (event.type !== 'command/done' || !isSessionFormatJsonObject(event.data))
            continue;
        const data = event.data;
        const id = data['commandId'];
        const sourceSeq = data['sourceEventSeq'];
        if (data['kind'] !== 'success' || typeof id !== 'string'
            || typeof sourceSeq !== 'number' || !Number.isSafeInteger(sourceSeq)
            || sourceSeq < 0 || Object.is(sourceSeq, -0) || sourceSeq >= event.seq)
            continue;
        const run = runs.get(id);
        if (run == null || run.seq !== sourceSeq || !isSessionFormatJsonObject(run.data)
            || run.data['name'] !== 'generate-current'
            || typeof run.data['args'] !== 'string' || !/^start ([0-9a-f-]{36})$/u.test(run.data['args'].trim())
            || !isSessionFormatJsonObject(run.data['source']) || run.data['source']['kind'] !== 'user')
            continue;
        const projectedData = { ...data };
        delete projectedData['sourceEventSeq'];
        events ??= [...artifact.events];
        events[index] = { ...event, data: projectedData };
    }
    return events === undefined ? artifact : { ...artifact, events };
}
/**
 * Validate delivery generation and active-generation coordinates before evaluating ownership.
 * @param event - decoded event whose delivery payload may be inspected.
 * @param currentVersion - generation whose watermark coordinates are active.
 * @returns the active delivery's nonempty Session id, or undefined for other events and generations.
 */
export function validateDeliveryAccepted(event, currentVersion) {
    if (event.type !== 'session-log-deepseek/delivery-accepted')
        return undefined;
    const data = event.data;
    if (!isSessionFormatJsonObject(data))
        throw new SessionFormatError('delivery-accepted data must be an object');
    const version = sessionFormatCount(data['sessionFormatVersion'] === undefined ? 0 : data['sessionFormatVersion'], 'delivery sessionFormatVersion');
    if (version !== currentVersion)
        return undefined;
    const throughSeq = sessionFormatCount(data['throughSeq'], 'delivery throughSeq');
    if (throughSeq >= event.seq)
        throw new SessionFormatError('delivery throughSeq must precede its marker');
    const id = data['sessionId'];
    if (typeof id !== 'string' || id.length === 0)
        throw new SessionFormatError('delivery requires a nonempty Session id');
    return id;
}
/**
 * Validate native developer fields, message sources, lifecycle, catalog, and delivery
 * relationships without changing event vocabulary or tail recovery.
 * The owning admission stage rejects unknown required events;
 * unknown ignorable records retain their uninterpreted payloads.
 * @param artifact - decoded artifact with its final inherited cut.
 * @param knownEventTypes - installed event types whose payloads this reader interprets.
 */
export function assertReleasedV4Relationships(artifact, knownEventTypes) {
    const ids = new Set();
    for (const event of artifact.events) {
        if (!knownEventTypes.has(event.type))
            continue;
        assertV4DeveloperData(event);
        assertV4MessageSources(event);
        const deliveryId = validateDeliveryAccepted(event, 4);
        if (deliveryId !== undefined
            && !(artifact.header.parentSession !== undefined && event.seq < artifact.inheritedEventCount)
            && deliveryId !== artifact.header.id) {
            throw new SessionFormatError('current-generation delivery marker names the wrong Session');
        }
        if (event.type === 'subagent/catalog' && event.seq >= artifact.inheritedEventCount) {
            const fact = catalogFact(event.data);
            const id = fact['childId'];
            if (ids.has(id))
                throw new SessionFormatError(`duplicate catalog child ${id}`);
            ids.add(id);
        }
    }
    assertV4LifecycleRelationships(artifact, knownEventTypes);
}
//# sourceMappingURL=validation.js.map