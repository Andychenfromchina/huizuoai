/** Whitelisted local request observations, bound only to exact request objects. */
import { deepEqualJson } from '@deepseek-ai/dsh-util-values';
const collectors = new WeakMap();
const object = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
function textContent(value) {
    if (typeof value === 'string')
        return value;
    if (!Array.isArray(value))
        return '';
    return value.filter((block) => object(block) && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');
}
function sourceKind(value, kind) {
    return object(value) && value.kind === kind;
}
function selectedText(messages, kind) {
    return messages.filter(message => kind === 'system' ? message.role === 'system'
        : message.role === 'user' && sourceKind(message.source, 'runtime-context')).map(message => ({
        text: textContent(message.content), ...message.id === undefined ? {} : { messageId: message.id },
    }));
}
function systemText(options) {
    return [...options.system === undefined ? [] : [{ text: options.system }], ...selectedText(options.messages, 'system')];
}
function toolsSnapshot(tools) {
    return (tools ?? []).map(tool => ({ name: tool.name, description: tool.description,
        parameters: structuredClone(tool.parameters), ...tool.deferLoading === true ? { deferLoading: true } : {},
    }));
}
function refs(values, canonical) {
    return values.map(value => value.messageId !== undefined
        && canonical.some(original => original.messageId === value.messageId && original.text === value.text)
        ? { messageId: value.messageId } : { text: value.text });
}
function current(options) {
    const collector = collectors.get(options);
    return collector?.active ? collector : undefined;
}
/**
 * Attach an attempt collector to exactly the caller's canonical request.
 * @param options - original request; copying it does not inherit its collector.
 * @param trace - mutable attempt-owned record, persisted by the caller at settlement.
 * @returns cleanup that silences every carried object and late response callback.
 */
export function attachRequestTrace(options, trace) {
    if (current(options) !== undefined)
        throw new Error('request trace already attached');
    const collector = { active: true, trace, membershipPhases: [], canonicalSystem: systemText(options),
        canonicalRuntime: selectedText(options.messages, 'runtime'), canonicalTools: toolsSnapshot(options.tools), system: [], runtime: [] };
    collectors.set(options, collector);
    return () => { collector.active = false; };
}
/**
 * Carry identity only across an LlmRuntime-owned projection, never arbitrary middleware copies.
 * @param from - exact originating request.
 * @param to - exact projected request passed to the bound adapter.
 */
export function carryRequestTrace(from, to) {
    const collector = current(from);
    if (collector === undefined || from === to)
        return;
    if (current(to) !== undefined && current(to) !== collector)
        throw new Error('request trace projection identity conflict');
    collectors.set(to, collector);
}
/** Record an actual adapter invocation; this does not imply generator consumption or network I/O.
 * @param options - exact post-projection request being dispatched.
 */
export function recordAdapterDispatch(options) {
    const collector = current(options);
    if (collector === undefined)
        return;
    collector.trace.adapterDispatch ??= { time: Date.now(), provider: options.provider, model: options.model };
}
/** Record native adapter consumption after its initial abort guard.
 * @param options - exact request consumed by the adapter.
 */
export function recordAdapterInput(options) {
    const collector = current(options);
    if (collector === undefined || collector.trace.adapterInput !== undefined)
        return;
    const system = systemText(options);
    const runtime = selectedText(options.messages, 'runtime');
    const tools = toolsSnapshot(options.tools);
    collector.system = system.map(value => value.text);
    collector.runtime = runtime.map(value => value.text);
    collector.trace.adapterInput = { time: Date.now(), provider: options.provider, model: options.model,
        system: refs(system, collector.canonicalSystem), runtimeContext: refs(runtime, collector.canonicalRuntime),
        tools: deepEqualJson(tools, collector.canonicalTools) ? { source: 'canonical-header' } : { source: 'snapshot', value: tools },
    };
}
/**
 * Observe the final JSON payload immediately before its concrete fetch invocation.
 * @param options - exact adapter request retaining its collector.
 * @param kind - owner of this concrete transport call.
 * @param payload - final serialized payload; only whitelisted prompt facts are retained.
 * @returns a one-use response observer bound to this ordinal, inert after cleanup.
 */
export function beginRequestTransport(options, kind, payload) {
    const collector = current(options);
    if (collector === undefined)
        return () => { };
    const parsed = JSON.parse(payload);
    const body = object(parsed) ? parsed : {};
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = [
        ...body.system === undefined ? [] : [textContent(body.system)],
        ...messages.flatMap(message => object(message) && message.role === 'system' ? [textContent(message.content)] : []),
    ];
    const transport = { ordinal: collector.trace.transports.length + 1, time: Date.now(), kind,
        system: system.map((text) => {
            const inputIndex = collector.system.indexOf(text);
            return inputIndex < 0 ? { text } : { inputIndex };
        }),
        runtimeContextMatches: collector.runtime.map((text, inputIndex) => ({ inputIndex,
            messageIndexes: messages.flatMap((message, index) => object(message) && message.role === 'user' && text.length > 0
                && textContent(message.content).includes(text) ? [index] : []),
        })),
        toolNames: Array.isArray(body.tools) ? body.tools.filter(object).flatMap(tool => typeof tool.name === 'string' ? [tool.name] : []) : [],
        ...typeof body.model === 'string' ? { model: body.model } : {},
    };
    collector.trace.transports.push(transport);
    return (response) => {
        if (!collector.active || transport.response !== undefined)
            return;
        transport.response = { time: Date.now(), status: response.status, ok: response.ok };
    };
}
/**
 * Append safe SDK observations to the exact active native attempt, never copied requests.
 * @param options - exact request consumed by the adapter.
 * @param event - locally observed phase; only explicit bounded fields are retained.
 */
export function recordMembershipPhase(options, event) {
    const collector = current(options);
    if (collector === undefined)
        return;
    const phaseNames = ['provider_admission', 'verify_session', 'account_state', 'request_prepare',
        'authorize', 'key', 'mark_sending', 'provider_fetch', 'response_body', 'usage_persistence',
        'settlement', 'request_recovery', 'cancel', 'unknown'];
    const kinds = ['dns', 'connection', 'tls', 'proxy', 'timeout', 'aborted', 'io_permission',
        'io_capacity', 'io_readonly', 'io_missing', 'io_failure', 'membership_api', 'type_error', 'syntax_error', 'unknown'];
    const integer = (value) => typeof value === 'number'
        && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
    if (!phaseNames.includes(event.phase) || !['request', 'cleanup'].includes(event.scope)
        || !['start', 'finish', 'error'].includes(event.event) || !integer(event.time)
        || event.event === 'start' && (event.elapsedMs !== undefined || event.httpStatus !== undefined || event.kind !== undefined)
        || event.event !== 'start' && !integer(event.elapsedMs)
        || event.kind !== undefined && (event.event !== 'error' || !kinds.includes(event.kind))
        || event.httpStatus !== undefined && (!integer(event.httpStatus) || event.httpStatus < 100 || event.httpStatus > 599)
        || [event.requestId, event.billingAttemptId].some(value => value !== undefined
            && (typeof value !== 'string' || !/^[a-zA-Z0-9:_-]{1,128}$/u.test(value))))
        return;
    const phases = collector.membershipPhases;
    if (phases.some(prior => ['requestId', 'billingAttemptId'].some(key => {
        const field = key;
        return prior[field] !== undefined && event[field] !== undefined && prior[field] !== event[field];
    })))
        return;
    const observation = {
        phase: event.phase, scope: event.scope, event: event.event, time: event.time,
        ...event.elapsedMs === undefined ? {} : { elapsedMs: event.elapsedMs },
        ...event.httpStatus === undefined ? {} : { httpStatus: event.httpStatus },
        ...event.kind === undefined ? {} : { kind: event.kind },
        ...event.requestId === undefined ? {} : { requestId: event.requestId },
        ...event.billingAttemptId === undefined ? {} : { billingAttemptId: event.billingAttemptId },
    };
    if (phases.length >= 128) {
        const bodyIndex = phases.findIndex(value => value.phase === 'response_body');
        if (bodyIndex >= 0)
            phases.splice(bodyIndex, 1);
        else if (event.phase === 'response_body')
            return;
        else {
            const startIndex = phases.findIndex(value => value.event === 'start');
            phases.splice(startIndex < 0 ? 0 : startIndex, 1);
        }
    }
    phases.push(observation);
}
/**
 * Snapshot local phase facts separately from the closed PR09 trace.
 * @param options - exact canonical request or its runtime-owned projection.
 * @returns bounded copies; detached collectors remain readable but cannot accept late writes.
 */
export function getRequestMembershipPhases(options) {
    return collectors.get(options)?.membershipPhases.map(event => ({ ...event })) ?? [];
}
//# sourceMappingURL=request-trace.js.map