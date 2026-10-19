import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
const active = new AsyncLocalStorage();
export const validVideoTrace = (value) => typeof value === 'string'
    && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
/** Fixed phase names and numeric observations only; no input text, identity or paths. */
export function recordPerformance(phase, elapsedMs = 0, count = 1) {
    const record = active.getStore();
    if (!record || !/^[a-z][a-z0-9.-]{0,63}$/u.test(phase) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(count) || count < 0)
        return;
    if (!record.phases[phase] && Object.keys(record.phases).length >= 48)
        return;
    const item = record.phases[phase] ??= { count: 0, ms: 0 };
    item.count += count;
    item.ms += elapsedMs;
}
export function videoCorrelationId() { return active.getStore()?.correlationId; }
export async function profileVideoRequest(operation, run, correlationId) {
    const record = { schemaVersion: 1, correlationId: validVideoTrace(correlationId) ? correlationId : videoCorrelationId() ?? randomUUID(),
        operation: /^[a-zA-Z0-9.-]{1,64}$/u.test(operation) ? operation : 'unknown', phases: {}, status: 'failed', totalMs: 0 };
    const started = performance.now();
    return active.run(record, async () => {
        try {
            const value = await run();
            record.status = 'completed';
            return value;
        }
        finally {
            record.totalMs = performance.now() - started;
            console.info('[HUIZUO_VIDEO_PERF]', JSON.stringify(record));
        }
    });
}
//# sourceMappingURL=performance.js.map