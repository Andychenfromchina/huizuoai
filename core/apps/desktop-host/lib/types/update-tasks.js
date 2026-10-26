/** Desktop installation admission and task inspection for the shared Web Host. */
/** Capture the durable collection service; a missing or replaced service cannot prove idle. */
export function captureDesktopArkActivity(ctx) {
    const service = ctx.get('arkGenerationResume');
    const registration = ctx.reflect._getImpl('arkGenerationResume');
    const identity = (value) => value?.[Symbol.for('cordis.original')] ?? value;
    const original = identity(service);
    return () => {
        const check = () => {
            if (ctx.reflect._getImpl('arkGenerationResume') !== registration || identity(ctx.get('arkGenerationResume')) !== original
                || registration && identity(registration.value) !== original)
                throw new Error('desktop: generation activity changed');
        };
        check();
        if (!service || !registration || typeof service.hasActiveWork !== 'function')
            throw new Error('desktop: generation activity unavailable');
        const active = service.hasActiveWork();
        check();
        if (typeof active !== 'boolean')
            throw new Error('desktop: generation activity changed');
        return active;
    };
}
/**
 * Whether stopping the Host now would interrupt work: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns true when any of those conditions holds.
 */
export function hasDesktopActiveTasks(liveAgents, jobs) {
    return liveAgents.some(agent => agent.status === 'running'
        || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)
        || [undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
            .some(job => job.status === 'running' || job.status === 'stopping'));
}
/**
 * One admission fence covers API requests and original-run selection through job registration.
 * The app service must check its admission before dispatch as well as after awaited selection.
 * A lock drains admitted calls; wake requests received while locked stay pending until unlock.
 */
export function installDesktopUpdateTaskControl(ctx, options = {}) {
    let locked = false;
    let lockGeneration = 0;
    let stopped = false;
    const lifetime = new AbortController();
    const pendingRequests = new Set();
    let pendingResume;
    let resuming;
    const identity = (value) => value?.[Symbol.for('cordis.original')] ?? value;
    ctx.effect(() => async () => {
        stopped = true;
        lifetime.abort();
        pendingResume = undefined;
        await resuming?.catch(() => undefined);
    });
    ctx.on('connection/request', async (_request, response, next) => {
        if (locked || stopped) {
            response.writeHead(503);
            response.end();
            return;
        }
        const finished = Promise.withResolvers();
        pendingRequests.add(finished.promise);
        try {
            await next();
        }
        finally {
            pendingRequests.delete(finished.promise);
            finished.resolve();
        }
    });
    const resumeOriginalRuns = (cause) => {
        if (options.resumeEnabled === false)
            return Promise.reject(new Error('desktop resume: lifecycle restoration disabled'));
        if (!['normal-ready', 'membership-ready', 'wake'].includes(cause))
            return Promise.reject(new Error('desktop resume: invalid cause'));
        if (stopped)
            return Promise.reject(new Error('desktop resume: Host is stopping'));
        pendingResume = cause;
        if (locked)
            return Promise.resolve();
        if (resuming !== undefined)
            return resuming;
        const generation = lockGeneration;
        const finished = Promise.withResolvers();
        // Register admission synchronously, before either selection or an update lock can await.
        pendingRequests.add(finished.promise);
        resuming = Promise.resolve().then(async () => {
            const assertAdmission = () => {
                lifetime.signal.throwIfAborted();
                options.assertCurrent?.();
                if (stopped || locked || generation !== lockGeneration)
                    throw new Error('desktop resume: admission changed');
            };
            assertAdmission();
            // Coalesce a burst with at most one trailing observation, never a retry loop.
            for (let pass = 0; pass < 2 && pendingResume !== undefined; pass++) {
                assertAdmission();
                const service = ctx.get('videoSettingsBindings');
                const registration = ctx.reflect._getImpl('videoSettingsBindings');
                const method = service?.resumeOriginalRuns;
                if (service === undefined || registration === undefined || typeof method !== 'function')
                    return;
                const original = identity(service);
                const assertCurrent = () => {
                    assertAdmission();
                    if (ctx.reflect._getImpl('videoSettingsBindings') !== registration
                        || identity(ctx.get('videoSettingsBindings')) !== original || identity(registration.value) !== original
                        || service.resumeOriginalRuns !== method)
                        throw new Error('desktop resume: service changed');
                };
                const requested = pendingResume;
                pendingResume = undefined;
                try {
                    assertCurrent();
                    await method.call(service, { cause: requested, signal: lifetime.signal, assertCurrent });
                    assertCurrent();
                }
                catch (error) {
                    // Preserve the wake through an update interruption, without retrying while locked.
                    if (locked && !stopped)
                        pendingResume ??= requested;
                    throw error;
                }
            }
        }).finally(() => {
            pendingRequests.delete(finished.promise);
            finished.resolve();
            resuming = undefined;
        });
        return resuming;
    };
    const requestResume = (cause) => {
        if (options.resumeEnabled === false || stopped)
            return;
        void resumeOriginalRuns(cause).catch((error) => { ctx.logger.warn('desktop original-run observation stopped', error); });
    };
    ctx.on('membership-session/display-updated', () => { requestResume('membership-ready'); });
    ctx.on('internal/service', name => {
        if (name === 'membershipSession')
            requestResume('membership-ready');
        else if (name === 'videoSettingsBindings' && pendingResume !== undefined)
            requestResume(pendingResume);
    });
    const inspect = async (action) => {
        if (stopped)
            throw new Error('desktop update: Host is stopping');
        if (action === 'lock') {
            locked = true;
            const generation = ++lockGeneration;
            // Also drains automatic observations admitted before the lock, whose dispatch guard now rejects.
            await Promise.all(pendingRequests);
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can run during drainage.
            if (stopped)
                throw new Error('desktop update: Host is stopping');
            if (generation !== lockGeneration)
                throw new Error('desktop update: admission lock was superseded');
        }
        // Releasing this lock must not depend on observation services that may have vanished while locked.
        if (action === 'unlock') {
            locked = false;
            lockGeneration++;
        }
        const arkActivity = captureDesktopArkActivity(ctx);
        const agents = ctx.get('agents');
        const jobs = ctx.get('jobs');
        if (agents === undefined || jobs === undefined)
            throw new Error('desktop update: task services are unavailable');
        const arkActive = arkActivity();
        const active = hasDesktopActiveTasks(agents.list(), jobs) || arkActive;
        // Only a fully observed unlock wakes a retained request; a failed observation leaves it pending.
        if (action === 'unlock' && pendingResume !== undefined)
            requestResume(pendingResume);
        return active;
    };
    return Object.assign(inspect, { resumeOriginalRuns });
}
//# sourceMappingURL=update-tasks.js.map