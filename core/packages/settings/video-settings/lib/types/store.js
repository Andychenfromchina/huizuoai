import { createHash } from 'node:crypto';
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { TASK_DEFAULTS_SCHEMA } from "./types.js";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { recordPerformance } from "./performance.js";
import { canonicalJson, createDefaultStyles, styleSha256, validateStyle, validateStyles, targetFromKey } from "./style.js";
const HASH = /^[a-f0-9]{64}$/;
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// ponytail: one bounded document per member; split task history only if it reaches this limit.
const MAX_BYTES = 8 * 1024 * 1024;
/** Storage errors contain no local paths or underlying filesystem messages. */
export class VideoSettingsStoreError extends Error {
    field;
    code;
    constructor(code, field) {
        super(code);
        this.field = field;
        this.name = 'VideoSettingsStoreError';
        this.code = code;
    }
}
function fail(code, field) { throw new VideoSettingsStoreError(code, field); }
function record(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function text(value) { return typeof value === 'string' && value.length > 0; }
function revision(value) { return typeof value === 'string' && HASH.test(value); }
function version(value) { return Number.isSafeInteger(value) && Number(value) > 0; }
function authorityRevision(value) { return Number.isSafeInteger(value) && Number(value) >= 0; }
function taskRef(value) {
    return record(value) && text(value.sessionId) && text(value.taskId);
}
function map(value) {
    return record(value) && Object.keys(value).every(key => !['__proto__', 'prototype', 'constructor'].includes(key));
}
export function validGenerationCostPolicy(value) {
    return record(value) && Object.keys(value).sort().join(',') === 'amount_scale,currency,max_amount_units,mode'
        && value.currency === 'CNY' && value.amount_scale === 1000000
        && (value.mode === 'always' ? value.max_amount_units === null : value.mode === 'threshold'
            && typeof value.max_amount_units === 'string' && /^(0|[1-9][0-9]{0,38})$/.test(value.max_amount_units));
}
export function memberGenerationCostPolicy(state) {
    if (state.costPolicy)
        return structuredClone(state.costPolicy);
    const policy = { mode: 'always', currency: 'CNY', amount_scale: 1000000, max_amount_units: null };
    return { ...policy, revision: styleSha256(policy) };
}
export function validGenerationConcurrency(value) {
    return Number.isSafeInteger(value) && Number(value) >= 1;
}
export function memberGenerationConcurrency(state) {
    return state.generationConcurrency ? structuredClone(state.generationConcurrency)
        : { maxConcurrent: 2, revision: styleSha256({ maxConcurrent: 2 }) };
}
export function validGenerationGovernance(value) {
    return record(value) && Object.keys(value).sort().join(',') === 'allow_automatic_paid_retry,external_paid_generation_enabled,migration_complete,require_explicit_paid_generation_approval,schema_version'
        && value.schema_version === 'ark-generation-governance.v1' && value.migration_complete === true
        && typeof value.external_paid_generation_enabled === 'boolean'
        && value.require_explicit_paid_generation_approval === true && value.allow_automatic_paid_retry === false;
}
/** No automatic amounts, selected platforms, public visibility or permission grants. Reading legacy state is not a migration write. */
export function memberTaskDefaults(state) {
    if (state.taskDefaults)
        return structuredClone(state.taskDefaults);
    const settings = { enabled: false, materials: { directory: null, permissionRef: null },
        output: { directory: null, permissionRef: null }, accounts: [],
        budget: { currency: 'CNY', amountScale: 1000000, perTaskUnits: null, perDayUnits: null, perMonthUnits: null, timeZone: null },
        publication: { platforms: [], visibility: [] }, roleRights: [], aiDisclosureAcknowledged: false };
    return { ...settings, revision: styleSha256(settings), revocationRevision: 0 };
}
export function validTaskDefaultsInput(value) {
    if (validateJsonSchemaValue(TASK_DEFAULTS_SCHEMA, value).length)
        return false;
    const v = value;
    const safe = (s, max = 256) => typeof s === 'string' && s.trim().length > 0 && s.length <= max
        && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(s);
    const platform = (s) => /^[a-z][a-z0-9_]{0,63}$/.test(s) && !['constructor', 'prototype'].includes(s);
    const unique = (values) => new Set(values).size === values.length;
    for (const d of [v.materials, v.output]) {
        if (d.directory !== null && (!safe(d.directory, 4096) || !isAbsolute(d.directory) || resolve(d.directory) !== d.directory))
            return false;
        if (d.permissionRef !== null && (!safe(d.permissionRef, 512) || d.directory === null))
            return false;
    }
    if (v.accounts.length > 100 || !unique(v.accounts.map(x => x.platform))
        || v.accounts.some(x => !platform(x.platform) || !safe(x.accountId)))
        return false;
    for (const units of [v.budget.perTaskUnits, v.budget.perDayUnits, v.budget.perMonthUnits])
        if (units !== null && !/^(0|[1-9][0-9]{0,38})$/.test(units))
            return false;
    if (v.budget.timeZone !== null) {
        if (!safe(v.budget.timeZone, 128))
            return false;
        try {
            new Intl.DateTimeFormat('en', { timeZone: v.budget.timeZone });
        }
        catch {
            return false;
        }
    }
    if ((v.budget.perDayUnits !== null || v.budget.perMonthUnits !== null) && v.budget.timeZone === null)
        return false;
    if (v.publication.platforms.length > 100 || !unique(v.publication.platforms) || v.publication.platforms.some(x => !platform(x))
        || v.publication.visibility.length > 100 || !unique(v.publication.visibility.map(x => x.platform))
        || v.publication.visibility.some(x => !v.publication.platforms.includes(x.platform)))
        return false;
    return v.roleRights.length <= 100 && unique(v.roleRights.map(x => x.roleId))
        && v.roleRights.every(x => safe(x.roleId, 128) && revision(x.roleRevision));
}
/** Called only inside the existing store.update member lock after the engine's UI/owner checks. */
export function updateTaskDefaults(state, settings, expectedRevision) {
    const previous = memberTaskDefaults(state);
    if (!revision(expectedRevision) || previous.revision !== expectedRevision)
        fail('TASK_DEFAULTS_CONFLICT');
    if (!validTaskDefaultsInput(settings))
        fail('TASK_DEFAULTS_INVALID');
    const { revision: oldRevision, revocationRevision, ...old } = previous;
    if (canonicalJson(old) === canonicalJson(settings))
        return previous;
    if (revocationRevision >= Number.MAX_SAFE_INTEGER)
        fail('STORAGE_LIMIT');
    state.taskDefaults = { ...structuredClone(settings), revocationRevision: revocationRevision + 1,
        revision: styleSha256({ previous: oldRevision, settings, revocationRevision: revocationRevision + 1 }) };
    return structuredClone(state.taskDefaults);
}
export function revokeTaskDefaults(state, expectedRevision) {
    const current = memberTaskDefaults(state);
    if (!revision(expectedRevision) || current.revision !== expectedRevision)
        fail('TASK_DEFAULTS_CONFLICT');
    if (current.revocationRevision >= Number.MAX_SAFE_INTEGER)
        fail('STORAGE_LIMIT');
    state.taskDefaults = { ...current, enabled: false, revocationRevision: current.revocationRevision + 1,
        revision: styleSha256({ previous: current.revision, revoked: true, revocationRevision: current.revocationRevision + 1 }) };
    return structuredClone(state.taskDefaults);
}
function initialState() {
    const styles = createDefaultStyles();
    return { schemaVersion: 1, defaultsRevision: styleSha256(styles), styles, unselectedFontTargets: fontTargets(styles), drafts: {}, draftBindings: {}, draftGrants: {}, tasks: {}, sources: {} };
}
function fontTargets(styles) {
    return ['subtitle', ...Object.keys(styles.subtitleRatios ?? {}).map(ratio => 'subtitle:' + ratio),
        ...Object.keys(styles.covers).flatMap(platform => ['cover:' + platform + ':vertical', 'cover:' + platform + ':horizontal'])];
}
function validUnselectedFontTargets(value, styles) {
    return value === undefined || Array.isArray(value) && new Set(value).size === value.length
        && value.every(key => typeof key === 'string' && fontTargets(styles).includes(key));
}
/** The shared style validator remains the authority; this checks the persisted envelope. */
function validateState(value) {
    let field = 'storage.state.envelope';
    try {
        if (!record(value) || value.schemaVersion !== 1
            || !['defaultsRevision,draftBindings,drafts,schemaVersion,sources,styles,tasks',
                'defaultsRevision,draftBindings,draftGrants,drafts,schemaVersion,sources,styles,tasks'].includes(Object.keys(value).filter(key => key !== 'authorityRevision' && key !== 'authorityGenerations' && key !== 'costPolicy' && key !== 'taskDefaults' && key !== 'generationGovernance' && key !== 'generationConcurrency' && key !== 'unselectedFontTargets').sort().join(','))
            || value.authorityRevision !== undefined && !authorityRevision(value.authorityRevision)
            || value.authorityGenerations !== undefined && (!map(value.authorityGenerations)
                || Object.entries(value.authorityGenerations).some(([key, stamp]) => !dependencyKey(key) || !authorityRevision(stamp)
                    || stamp > Number(value.authorityRevision ?? 0)))
            || !revision(value.defaultsRevision) || !map(value.drafts) || !map(value.draftBindings)
            || !map(value.tasks) || !map(value.sources))
            fail('STORAGE_INVALID');
        field = 'storage.state.taskDefaults';
        if (value.taskDefaults !== undefined) {
            if (!record(value.taskDefaults))
                fail('STORAGE_INVALID');
            const { revision: stamp, revocationRevision: epoch, ...settings } = value.taskDefaults;
            if (!revision(stamp) || !authorityRevision(epoch) || !validTaskDefaultsInput(settings))
                fail('STORAGE_INVALID');
        }
        field = 'storage.state.costPolicy';
        if (value.costPolicy !== undefined) {
            if (!record(value.costPolicy))
                fail('STORAGE_INVALID');
            const { revision: stamp, ...policy } = value.costPolicy;
            if (!revision(stamp) || !validGenerationCostPolicy(policy))
                fail('STORAGE_INVALID');
        }
        field = 'storage.state.generationConcurrency';
        if (value.generationConcurrency !== undefined && (!record(value.generationConcurrency)
            || Object.keys(value.generationConcurrency).sort().join(',') !== 'maxConcurrent,revision'
            || !revision(value.generationConcurrency.revision)
            || !validGenerationConcurrency(value.generationConcurrency.maxConcurrent)))
            fail('STORAGE_INVALID');
        field = 'storage.state.generationGovernance';
        if (value.generationGovernance !== undefined && !validGenerationGovernance(value.generationGovernance))
            fail('STORAGE_INVALID');
        field = 'storage.state.styles';
        const styles = validateStyles(value.styles);
        if (styleSha256(styles) !== value.defaultsRevision)
            fail('STORAGE_INVALID');
        field = 'storage.state.unselectedFontTargets';
        if (!validUnselectedFontTargets(value.unselectedFontTargets, styles))
            fail('STORAGE_INVALID');
        field = 'storage.state.drafts';
        for (const [id, draft] of Object.entries(value.drafts)) {
            if (!record(draft) || draft.draftId !== id || !version(draft.version) || !revision(draft.baseRevision)
                || !record(draft.target) || !['preview', 'task', 'defaults'].includes(String(draft.scope))
                || !(draft.task === null || taskRef(draft.task)) || typeof draft.dirty !== 'boolean'
                || typeof draft.updatedAt !== 'number' || !Number.isFinite(draft.updatedAt)
                || !(draft.preview === null || record(draft.preview)))
                fail('STORAGE_INVALID');
            validateStyle(draft.target, draft.style);
        }
        field = 'storage.state.draftBindings';
        for (const id of Object.values(value.draftBindings)) {
            if (!text(id) || !Object.hasOwn(value.drafts, id))
                fail('STORAGE_INVALID');
        }
        field = 'storage.state.draftGrants';
        if (Object.hasOwn(value, 'draftGrants')) {
            if (!map(value.draftGrants))
                fail('STORAGE_INVALID');
            const drafts = value.drafts;
            for (const ids of Object.values(value.draftGrants)) {
                if (!Array.isArray(ids) || new Set(ids).size !== ids.length
                    || ids.some(id => !text(id) || !Object.hasOwn(drafts, id)))
                    fail('STORAGE_INVALID');
            }
        }
        else
            value.draftGrants = {};
        // A persisted current binding already authorized this draft in v1. Retain that
        // grant when reading old documents and when committing an existing store caller.
        const grants = value.draftGrants;
        for (const [sessionId, id] of Object.entries(value.draftBindings)) {
            const ids = grants[sessionId] ??= [];
            if (!ids.includes(id))
                ids.push(id);
        }
        field = 'storage.state.tasks';
        for (const [key, task] of Object.entries(value.tasks)) {
            if (!record(task) || !taskRef(task.task) || key !== JSON.stringify([task.task.sessionId, task.task.taskId])
                || !map(task.overrides) || !Array.isArray(task.versions))
                fail('STORAGE_INVALID');
            if (task.issued !== undefined && (!record(task.issued) || Object.keys(task.issued).sort().join(',') !== 'callId,cwd'
                || !text(task.issued.callId) || !text(task.issued.cwd) || !isAbsolute(task.issued.cwd)
                || resolve(task.issued.cwd) !== task.issued.cwd))
                fail('STORAGE_INVALID');
            if (task.renderOperations !== undefined) {
                if (!map(task.renderOperations))
                    fail('STORAGE_INVALID');
                for (const [operationId, operation] of Object.entries(task.renderOperations)) {
                    if (!text(operationId) || !record(operation) || Object.keys(operation).sort().join(',') !== 'attempts,revision'
                        || !Number.isSafeInteger(operation.revision) || Number(operation.revision) < 1 || Number(operation.revision) > 4
                        || !Array.isArray(operation.attempts) || operation.attempts.length < 1 || operation.attempts.length > 2)
                        fail('STORAGE_INVALID');
                    for (const attempt of operation.attempts) {
                        if (!record(attempt) || Object.keys(attempt).sort().join(',') !== 'inputDigest,inputRevision,phase,sourceDigest'
                            || !revision(attempt.inputDigest) || !revision(attempt.inputRevision) || !revision(attempt.sourceDigest)
                            || !['CLAIMED', 'REJECTED_BEFORE_MEDIA', 'EFFECTS_POSSIBLE'].includes(String(attempt.phase)))
                            fail('STORAGE_INVALID');
                    }
                    const last = operation.attempts.at(-1);
                    if (operation.attempts.length === 2 && operation.attempts[0].phase !== 'REJECTED_BEFORE_MEDIA'
                        || operation.revision !== (operation.attempts.length - 1) * 2 + (last.phase === 'CLAIMED' ? 1 : 2))
                        fail('STORAGE_INVALID');
                }
            }
            if (task.createdDefaults !== undefined) {
                if (!record(task.createdDefaults) || Object.keys(task.createdDefaults).filter(key => key !== 'unselectedFontTargets').sort().join(',') !== 'revision,styles'
                    || !revision(task.createdDefaults.revision) || styleSha256(validateStyles(task.createdDefaults.styles)) !== task.createdDefaults.revision
                    || !validUnselectedFontTargets(task.createdDefaults.unselectedFontTargets, validateStyles(task.createdDefaults.styles)))
                    fail('STORAGE_INVALID');
            }
            if (task.adoptedDefaults !== undefined) {
                const adopted = task.adoptedDefaults;
                if (task.createdDefaults !== undefined || !record(adopted) || Object.keys(adopted).sort().join(',') !== 'adoptedAt,revision,styles'
                    || !Number.isSafeInteger(adopted.adoptedAt) || Number(adopted.adoptedAt) < 0
                    || !revision(adopted.revision) || styleSha256(validateStyles(adopted.styles)) !== adopted.revision)
                    fail('STORAGE_INVALID');
            }
            for (const [key, style] of Object.entries(task.overrides)) {
                if (!record(style))
                    fail('STORAGE_INVALID');
                validateStyle(targetFromKey(key), style);
            }
            let previous = 0;
            for (const entry of task.versions) {
                if (!record(entry) || !version(entry.version) || entry.version <= previous
                    || !text(entry.snapshotId) || !revision(entry.snapshotSha256) || !revision(entry.requestSha256)
                    || !text(entry.outputRoot) || !isAbsolute(entry.outputRoot)
                    || !['FROZEN', 'RENDERED', 'FAILED'].includes(String(entry.status))
                    || entry.operationId !== undefined && !text(entry.operationId)
                    || entry.reservationId !== undefined && !text(entry.reservationId)
                    || entry.workId !== undefined && !text(entry.workId)
                    || entry.requestDigest !== undefined && !revision(entry.requestDigest)
                    || entry.inputAuthorityRevision !== undefined && !authorityRevision(entry.inputAuthorityRevision)
                    || entry.inputUploadBindings !== undefined && (!Array.isArray(entry.inputUploadBindings) || entry.inputUploadBindings.length > 16)
                    || entry.inputAuthorityDependencies !== undefined && (!Array.isArray(entry.inputAuthorityDependencies) || entry.inputAuthorityDependencies.length > 128))
                    fail('STORAGE_INVALID');
                previous = entry.version;
            }
        }
        field = 'storage.state.sources';
        for (const source of Object.values(value.sources)) {
            if (!record(source) || !text(source.sessionId) || !text(source.path) || !isAbsolute(source.path)
                || !revision(source.sha256) || !['image', 'video', 'audio'].includes(String(source.kind))
                || source.receiptId !== undefined && !text(source.receiptId)
                || source.scope !== undefined && !['session', 'member-default-audio'].includes(String(source.scope))
                || source.scope === 'member-default-audio' && source.kind !== 'audio')
                fail('STORAGE_INVALID');
        }
        return value;
    }
    catch {
        fail('STORAGE_INVALID', field);
    }
}
function draftAuthority(draft) {
    return { version: draft.version, target: draft.target, style: draft.style, scope: draft.scope,
        task: draft.task, baseRevision: draft.baseRevision };
}
function authorityProjection(state) {
    return styleSha256({ taskDefaults: memberTaskDefaults(state), generationConcurrency: memberGenerationConcurrency(state), sources: state.sources, draftBindings: state.draftBindings, draftGrants: state.draftGrants ?? {},
        drafts: Object.fromEntries(Object.entries(state.drafts).map(([id, draft]) => [id, draftAuthority(draft)])) });
}
function dependencyKey(key) {
    try {
        const parts = JSON.parse(key);
        return Array.isArray(parts) && parts.every(part => text(part) && !['__proto__', 'prototype', 'constructor'].includes(part))
            && ((parts.length === 1 && ['generationConcurrency', 'taskDefaults'].includes(parts[0])) || (parts.length === 2 && ['source', 'draft'].includes(parts[0])) || (parts.length === 3 && parts[0] === 'draftGrant'))
            && canonicalJson(parts) === key;
    }
    catch {
        return false;
    }
}
function dependencyProjections(state) {
    const values = new Map([[canonicalJson(['generationConcurrency']), styleSha256(memberGenerationConcurrency(state))],
        [canonicalJson(['taskDefaults']), styleSha256(memberTaskDefaults(state))]]);
    for (const [id, source] of Object.entries(state.sources))
        values.set(canonicalJson(['source', id]), styleSha256(source));
    for (const [id, draft] of Object.entries(state.drafts))
        values.set(canonicalJson(['draft', id]), styleSha256(draftAuthority(draft)));
    for (const [sessionId, ids] of Object.entries(state.draftGrants ?? {}))
        for (const id of ids)
            values.set(canonicalJson(['draftGrant', sessionId, id]), styleSha256(true));
    return values;
}
function physical(info) {
    return [info.dev, info.ino, info.mode, info.uid, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':');
}
/** One file per verified member; callers never supply a path or a credential. */
export class VideoSettingsStore {
    root;
    lastRead;
    constructor(root) {
        if (!isAbsolute(root) || root.includes('\0'))
            fail('STORAGE_INVALID');
        this.root = resolve(root);
    }
    /** Host-only path for owned preview runs and immutable snapshots. */
    memberRoot(ownerKey) {
        if (!revision(ownerKey))
            fail('MEMBER_CHANGED');
        return join(this.root, 'members', ownerKey);
    }
    /** Host-only capture; its returned check is synchronous for atomic-write's final callback. */
    async captureAuthority(ownerKey, assertCurrent, expectedRevision, dependencyScope) {
        const member = this.memberRoot(ownerKey), path = join(member, 'state.json');
        if (expectedRevision !== undefined && !authorityRevision(expectedRevision))
            fail('SOURCE_NOT_AUTHORIZED');
        const scoped = dependencyScope !== undefined;
        if (scoped && (!record(dependencyScope) || Object.keys(dependencyScope).some(key => key !== 'expected')
            || (expectedRevision !== undefined) !== Object.hasOwn(dependencyScope, 'expected')))
            fail('SOURCE_NOT_AUTHORIZED');
        const expected = dependencyScope?.expected;
        if (scoped && expectedRevision !== undefined && (!Array.isArray(expected) || expected.length > 128))
            fail('SOURCE_NOT_AUTHORIZED');
        const dependencies = new Map();
        if (Array.isArray(expected))
            for (const item of expected) {
                if (!record(item) || Object.keys(item).sort().join(',') !== 'key,projection,revision'
                    || typeof item.key !== 'string' || !dependencyKey(item.key) || !authorityRevision(item.revision)
                    || item.revision > Number(expectedRevision) || !revision(item.projection) || dependencies.has(item.key))
                    fail('SOURCE_NOT_AUTHORIZED');
                dependencies.set(item.key, { key: item.key, revision: item.revision, projection: item.projection });
            }
        const parents = (allowMissing = false) => {
            let path = '/';
            const identities = [];
            for (const part of ['', ...member.split('/').filter(Boolean)]) {
                if (part)
                    path = join(path, part);
                let info;
                try {
                    info = lstatSync(path, { bigint: true });
                }
                catch (error) {
                    if (allowMissing && error.code === 'ENOENT')
                        break;
                    throw error;
                }
                if (!info.isDirectory() || info.isSymbolicLink()
                    || (path === this.root || path.startsWith(`${this.root}/`))
                        && (info.uid !== BigInt(process.getuid()) || (info.mode & 63n) !== 0n))
                    fail('SOURCE_NOT_AUTHORIZED');
                identities.push([path, info.dev, info.ino, info.mode, info.uid].join(':'));
            }
            return identities.join('\n');
        };
        assertCurrent();
        try {
            parents(true);
            lstatSync(path);
        }
        catch (error) {
            if (error.code !== 'ENOENT' || expectedRevision !== undefined) {
                assertCurrent();
                fail('SOURCE_NOT_AUTHORIZED');
            }
            // Only a genuinely absent first-use document is initialized; recovery never invents an epoch.
            await this.update(ownerKey, assertCurrent, () => { });
        }
        let cached;
        const load = () => {
            assertCurrent();
            const beforeParents = parents(), before = lstatSync(path, { bigint: true });
            if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n
                || before.uid !== BigInt(process.getuid()) || (before.mode & 63n) !== 0n
                || before.size > BigInt(MAX_BYTES))
                fail('SOURCE_NOT_AUTHORIZED');
            const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                if (physical(fstatSync(fd, { bigint: true })) !== physical(before))
                    fail('SOURCE_NOT_AUTHORIZED');
                const read = () => {
                    const bytes = Buffer.alloc(Number(before.size) + 1);
                    let length = 0;
                    while (length < bytes.length) {
                        const count = readSync(fd, bytes, length, bytes.length - length, length);
                        if (!count)
                            break;
                        length += count;
                    }
                    if (BigInt(length) !== before.size)
                        fail('SOURCE_NOT_AUTHORIZED');
                    return bytes.subarray(0, length);
                };
                const bytes = read(), hash = createHash('sha256').update(bytes).digest('hex');
                if (hash !== createHash('sha256').update(read()).digest('hex')
                    || physical(fstatSync(fd, { bigint: true })) !== physical(before)
                    || physical(lstatSync(path, { bigint: true })) !== physical(before)
                    || parents() !== beforeParents)
                    fail('SOURCE_NOT_AUTHORIZED');
                // Reuse only private derived data after fresh full reads and physical checks.
                const state = cached?.hash === hash ? undefined : validateState(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
                assertCurrent();
                if (state)
                    cached = { hash, derived: { revision: state.authorityRevision ?? 0, projection: scoped ? undefined : authorityProjection(state),
                            generations: state.authorityGenerations ?? {}, dependencies: scoped ? dependencyProjections(state) : new Map() } };
                return { ...cached.derived, parents: beforeParents };
            }
            finally {
                closeSync(fd);
            }
        };
        let captured;
        try {
            captured = load();
        }
        catch (error) {
            assertCurrent();
            fail('SOURCE_NOT_AUTHORIZED');
        }
        if (!scoped && expectedRevision !== undefined && captured.revision !== expectedRevision)
            fail('SOURCE_NOT_AUTHORIZED');
        let failed = false, failure;
        const check = () => {
            if (failed)
                throw failure;
            try {
                const current = load();
                if (current.parents !== captured.parents || !scoped
                    && (current.revision !== captured.revision || current.projection !== captured.projection))
                    fail('SOURCE_NOT_AUTHORIZED');
                if (scoped)
                    for (const dependency of dependencies.values())
                        if ((current.generations[dependency.key] ?? 0) !== dependency.revision
                            || current.dependencies.get(dependency.key) !== dependency.projection)
                            fail('SOURCE_NOT_AUTHORIZED');
            }
            catch (error) {
                failed = true;
                try {
                    assertCurrent();
                    failure = new VideoSettingsStoreError('SOURCE_NOT_AUTHORIZED');
                }
                catch (currentError) {
                    failure = currentError;
                }
                throw failure;
            }
        };
        const retainDependency = (key) => {
            check();
            if (!scoped || typeof key !== 'string' || !dependencyKey(key))
                fail('SOURCE_NOT_AUTHORIZED');
            if (dependencies.has(key))
                return;
            // Cold recovery is sealed to its persisted dependencies; never adopt a newly current grant.
            if (expectedRevision !== undefined || dependencies.size >= 128)
                fail('SOURCE_NOT_AUTHORIZED');
            const projection = captured.dependencies.get(key);
            if (projection === undefined)
                fail('SOURCE_NOT_AUTHORIZED');
            dependencies.set(key, { key, revision: captured.generations[key] ?? 0, projection });
            check();
        };
        if (scoped)
            check();
        return Object.freeze({ revision: scoped ? expectedRevision ?? captured.revision : captured.revision, check, retainDependency,
            get dependencies() { return [...dependencies.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).map(item => ({ ...item })); } });
    }
    async directory(path, create) {
        try {
            if (create)
                await mkdir(path, { recursive: true, mode: 0o700 });
            const info = await lstat(path);
            if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
                fail('STORAGE_UNSAFE');
            return true;
        }
        catch (error) {
            if (!create && error?.code === 'ENOENT')
                return false;
            if (error instanceof VideoSettingsStoreError)
                throw error;
            fail(create ? 'WRITE_FAILED' : 'STORAGE_INVALID');
        }
    }
    async prepare(ownerKey, create) {
        const member = this.memberRoot(ownerKey);
        for (const path of [this.root, join(this.root, 'members'), member]) {
            if (!await this.directory(path, create))
                break;
        }
        return member;
    }
    async readBytes(path, replacements = 0) {
        let handle, observed = false;
        const metadataField = 'storage.read.metadata.' + (path.endsWith('/state.json') ? 'state.' : 'snapshot.');
        try {
            const before = await lstat(path);
            observed = true;
            if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || (before.mode & 0o077) !== 0)
                fail('STORAGE_UNSAFE', 'storage.read.metadata');
            handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            const info = await handle.stat();
            if (!info.isFile())
                fail('STORAGE_INVALID', metadataField + 'type');
            if (info.nlink !== 1 && info.nlink !== 0)
                fail('STORAGE_INVALID', metadataField + 'links');
            if (info.uid !== process.getuid())
                fail('STORAGE_INVALID', metadataField + 'owner');
            if ((info.mode & 0o077) !== 0)
                fail('STORAGE_INVALID', metadataField + 'mode');
            if (info.size > MAX_BYTES)
                fail('STORAGE_INVALID', metadataField + 'size');
            if (info.nlink === 0 || info.ino !== before.ino || info.dev !== before.dev) {
                // Atomic replacement can unlink the opened inode before fstat; discard it and recheck the live path.
                await handle.close();
                handle = undefined;
                if (replacements >= 2)
                    fail('STORAGE_INVALID', 'storage.read.changed');
                return this.readBytes(path, replacements + 1);
            }
            const bytes = Buffer.alloc(MAX_BYTES + 1);
            let length = 0;
            while (length < bytes.length) {
                const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
                if (!bytesRead)
                    break;
                length += bytesRead;
            }
            if (length > MAX_BYTES)
                fail('STORAGE_INVALID', metadataField + 'size');
            return bytes.subarray(0, length);
        }
        catch (error) {
            if (!observed && replacements === 0 && error?.code === 'ENOENT')
                return undefined;
            if (error instanceof VideoSettingsStoreError)
                throw error;
            fail('STORAGE_INVALID', 'storage.read.io');
        }
        finally {
            await handle?.close().catch(() => { });
        }
    }
    async load(path) {
        let started = performance.now();
        const bytes = await this.readBytes(path);
        recordPerformance('settings.read', performance.now() - started);
        recordPerformance('settings.bytes', 0, bytes?.length ?? 0);
        if (bytes === undefined) {
            this.lastRead = undefined;
            return initialState();
        }
        try {
            // Reuse one private parse only after a fresh complete physical read; never reuse authorization.
            if (this.lastRead?.path !== path || !bytes.equals(this.lastRead.bytes)) {
                started = performance.now();
                const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
                recordPerformance('settings.parse', performance.now() - started);
                started = performance.now();
                const state = validateState(parsed);
                recordPerformance('settings.validate', performance.now() - started);
                this.lastRead = { path, bytes: Buffer.from(bytes), state };
            }
            else
                recordPerformance('settings.cache-hit');
            started = performance.now();
            const copy = structuredClone(this.lastRead.state);
            recordPerformance('settings.clone', performance.now() - started);
            return copy;
        }
        catch (error) {
            if (error instanceof VideoSettingsStoreError)
                throw error;
            fail('STORAGE_INVALID', 'storage.decode');
        }
    }
    bytes(value) {
        let bytes;
        try {
            bytes = Buffer.from(`${canonicalJson(value)}\n`);
        }
        catch {
            fail('STORAGE_INVALID', 'storage.serialize');
        }
        if (bytes.length > MAX_BYTES)
            fail('STORAGE_LIMIT');
        return bytes;
    }
    async locked(path, operation) {
        let operationError;
        const started = performance.now();
        try {
            return await withFileLock(path, async () => {
                recordPerformance('settings.queue', performance.now() - started);
                try {
                    return await operation();
                }
                catch (error) {
                    operationError = error;
                    throw error;
                }
            });
        }
        catch (error) {
            if (error === operationError)
                throw error;
            fail('WRITE_FAILED');
        }
    }
    async commit(path, bytes, assertCurrent) {
        await this.readBytes(path); // Refuse a changed, linked, or non-regular target before commit.
        assertCurrent();
        try {
            await writeFileAtomic(path, bytes.toString('utf8'), { mode: 0o600, dirMode: 0o700, assertCurrent });
            // The state lock remains held until both the new inode and its directory
            // entry are durable. A lost acknowledgement never releases an operation.
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
            try {
                const stat = await file.stat(), current = await lstat(path);
                if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== current.ino || stat.dev !== current.dev
                    || !(await file.readFile()).equals(bytes))
                    fail('WRITE_FAILED');
                await file.sync();
            }
            finally {
                await file.close();
            }
            const directory = await open(dirname(path), constants.O_RDONLY | constants.O_NOFOLLOW);
            try {
                await directory.sync();
            }
            finally {
                await directory.close();
            }
            assertCurrent();
        }
        catch {
            assertCurrent();
            fail('WRITE_FAILED');
        }
    }
    async read(ownerKey, assertCurrent) {
        assertCurrent();
        const member = await this.prepare(ownerKey, false);
        const state = await this.load(join(member, 'state.json'));
        assertCurrent();
        return state;
    }
    async update(ownerKey, assertCurrent, change) {
        assertCurrent();
        const member = await this.prepare(ownerKey, true);
        const path = join(member, 'state.json');
        return this.locked(path, async () => {
            assertCurrent();
            const state = await this.load(path);
            assertCurrent();
            const hadRevision = state.authorityRevision !== undefined;
            const previousRevision = state.authorityRevision ?? 0, previousAuthority = authorityProjection(state);
            const previousDependencies = dependencyProjections(state), previousGenerations = { ...state.authorityGenerations };
            const result = await change(state);
            assertCurrent();
            state.defaultsRevision = styleSha256(state.styles);
            // These stamps belong to the Store, not to a caller mutating its domain data.
            if (hadRevision)
                state.authorityRevision = previousRevision;
            else
                delete state.authorityRevision;
            state.authorityGenerations = previousGenerations;
            validateState(state);
            // The member counter still serves legacy captures and allocates stamps; scoped checks ignore unrelated edits.
            const changed = authorityProjection(state) !== previousAuthority;
            if (changed && previousRevision === Number.MAX_SAFE_INTEGER)
                fail('STORAGE_LIMIT');
            if (changed || hadRevision)
                state.authorityRevision = previousRevision + Number(changed);
            else
                delete state.authorityRevision;
            const currentDependencies = dependencyProjections(state);
            state.authorityGenerations = previousGenerations;
            for (const key of new Set([...previousDependencies.keys(), ...currentDependencies.keys()]))
                if (previousDependencies.get(key) !== currentDependencies.get(key))
                    state.authorityGenerations[key] = previousRevision + 1;
            await this.commit(path, this.bytes(state), assertCurrent);
            assertCurrent();
            return result;
        });
    }
    /** Read an existing immutable member snapshot; missing evidence is never replaced with defaults. */
    async readSnapshot(ownerKey, assertCurrent, entry, task) {
        assertCurrent();
        if (!FILE_ID.test(entry.snapshotId))
            fail('STORAGE_INVALID');
        const member = await this.prepare(ownerKey, false), directory = join(member, 'snapshots');
        if (!await this.directory(directory, false))
            return undefined;
        const bytes = await this.readBytes(join(directory, `${entry.snapshotId}.json`));
        assertCurrent();
        if (!bytes)
            return undefined;
        try {
            const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            const { sha256, ...unsigned } = snapshot;
            if (snapshot.id !== entry.snapshotId || snapshot.ownerKey !== ownerKey || snapshot.sessionId !== task.sessionId
                || snapshot.taskId !== task.taskId || snapshot.version !== entry.version || sha256 !== entry.snapshotSha256
                || sha256 !== styleSha256(unsigned) || !revision(snapshot.defaultsRevision))
                fail('SNAPSHOT_CHANGED');
            validateStyles(snapshot.styles);
            return snapshot;
        }
        catch {
            fail('SNAPSHOT_CHANGED');
        }
    }
    /** Same snapshot id is idempotent only for identical bytes; the result hash is the file hash. */
    async writeSnapshot(ownerKey, assertCurrent, id, snapshot) {
        assertCurrent();
        if (typeof id !== 'string' || !FILE_ID.test(id) || !record(snapshot)
            || snapshot.id !== id || snapshot.ownerKey !== ownerKey)
            fail('STORAGE_INVALID');
        const { sha256, ...unsigned } = snapshot;
        if (!revision(sha256) || sha256 !== styleSha256(unsigned))
            fail('STORAGE_INVALID');
        validateStyles(snapshot.styles);
        const bytes = this.bytes(snapshot);
        const member = await this.prepare(ownerKey, true);
        const directory = join(member, 'snapshots');
        await this.directory(directory, true);
        const path = join(directory, `${id}.json`);
        return this.locked(path, async () => {
            assertCurrent();
            const previous = await this.readBytes(path);
            assertCurrent();
            if (previous && !previous.equals(bytes))
                fail('SNAPSHOT_CONFLICT');
            if (!previous)
                await this.commit(path, bytes, assertCurrent);
            assertCurrent();
            return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
        });
    }
}
//# sourceMappingURL=store.js.map