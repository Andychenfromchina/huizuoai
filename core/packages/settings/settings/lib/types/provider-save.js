/** Ordinary model saves over the existing profile editor; this journal stores no credential values. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
const OP = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REF = /^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_BYTES = 1024 * 1024;
const forbidden = /^(?:__proto__|prototype|constructor|apiKeyEnv|apiKey|key|token|secret|password|authorization|headers|env)$/i;
const identity = (value) => value?.[Symbol.for('cordis.original')] ?? value;
function fail(code) { throw Object.assign(new Error(code), { code }); }
function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function canonical(value) {
    if (Array.isArray(value))
        return '[' + value.map(canonical).join(',') + ']';
    if (object(value))
        return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    return JSON.stringify(value);
}
function digest(value) { return createHash('sha256').update(canonical(value)).digest('hex'); }
function owner(value) {
    return object(value) && Object.keys(value).sort().join() === 'memberId,platformOrigin'
        && [value.memberId, value.platformOrigin].every(v => typeof v === 'string' && v.length > 0 && v.length <= 2048);
}
function same(a, b) { return a.platformOrigin === b.platformOrigin && a.memberId === b.memberId; }
function validId(value) { if (typeof value !== 'string' || !OP.test(value))
    fail('INVALID_OPERATION'); }
function safeData(value, depth = 0) {
    if (depth > 24)
        fail('INVALID_PROVIDER_EDIT');
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))
        return;
    if (Array.isArray(value)) {
        for (const item of value)
            safeData(item, depth + 1);
        return;
    }
    if (!object(value))
        fail('INVALID_PROVIDER_EDIT');
    for (const [key, child] of Object.entries(value)) {
        if (forbidden.test(key))
            fail('CREDENTIAL_FIELD_NOT_ALLOWED');
        safeData(child, depth + 1);
    }
}
function request(value) {
    if (!object(value) || Object.keys(value).sort().join() !== 'expectedRevision,ns,operationId,ops,rotateCredential,settingsPath'
        || typeof value.ns !== 'string' || !OP.test(value.ns)
        || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0 || typeof value.rotateCredential !== 'boolean'
        || !Array.isArray(value.settingsPath) || ![0, 2].includes(value.settingsPath.length)
        || value.settingsPath.some(part => typeof part !== 'string' || !OP.test(part) || forbidden.test(part))
        || value.settingsPath.length === 2 && value.settingsPath[0] !== 'providers'
        || !Array.isArray(value.ops) || value.ops.length > 128)
        fail('INVALID_PROVIDER_EDIT');
    validId(value.operationId);
    for (const op of value.ops) {
        if (!object(op) || !['op,path', 'op,path,value'].includes(Object.keys(op).sort().join())
            || !['set', 'unset'].includes(op.op) || (op.op === 'set') !== Object.hasOwn(op, 'value')
            || !Array.isArray(op.path) || op.path.length > 12 || op.path.length < value.settingsPath.length
            || op.path.some(part => typeof part !== 'string' || part.length === 0 || part.length > 128 || forbidden.test(part))
            || !value.settingsPath.every((part, index) => op.path[index] === part)
            || op.path.length === value.settingsPath.length && op.op === 'unset')
            fail('INVALID_PROVIDER_EDIT');
        // Only this profile's credential-bearing ancestor is constrained; adjacent parameter expressions remain valid.
        if (op.path[value.settingsPath.length] === '__jsExpr'
            || op.op === 'set' && op.path.length === value.settingsPath.length && object(op.value) && Object.hasOwn(op.value, '__jsExpr'))
            fail('CREDENTIAL_FIELD_NOT_ALLOWED');
        if (op.op === 'set')
            safeData(op.value);
    }
    if (Buffer.byteLength(JSON.stringify(value)) > 65536)
        fail('PROVIDER_EDIT_LIMIT');
    return structuredClone(value);
}
function view(op) {
    return { operationId: op.request.operationId, ns: op.request.ns, settingsPath: [...op.request.settingsPath],
        expectedRevision: op.request.expectedRevision, credentialRef: op.credentialRef, requiresWrite: op.request.rotateCredential,
        status: op.status, parameters: op.status === 'active' ? 'saved' : op.status === 'prepared' ? 'pending' : 'unknown',
        credential: !op.request.rotateCredential ? 'not-requested' : op.credentialConfirmed ? 'confirmed' : 'unconfirmed', verification: 'not-run' };
}
/** Owns only non-secret pending/history metadata; active values remain in the existing profile. */
export class ProviderSaves {
    ctx;
    settings;
    validateMutation;
    closed = false;
    constructor(ctx, settings, validateMutation) {
        this.ctx = ctx;
        this.settings = settings;
        this.validateMutation = validateMutation;
        ctx.effect(() => () => { this.closed = true; });
    }
    capture(supplied) {
        const host = this.ctx;
        const names = ['membershipSession', 'settings', 'configEditor', 'profileContext', 'credentials'];
        const dependencies = names.map(name => ({ name, value: host.get(name), registration: host.reflect._getImpl(name) }));
        const membership = dependencies[0].value;
        const captured = membership?.captureBusinessSession?.();
        if (!dependencies.slice(0, 4).every(v => v.registration) || !owner(captured?.accountOwner) || typeof captured?.assertCurrent !== 'function')
            fail('MEMBER_AUTHORITY_UNAVAILABLE');
        if (identity(dependencies[1].value) !== identity(this.settings))
            fail('MEMBER_CHANGED');
        const accountOwner = Object.freeze({ ...captured.accountOwner });
        const assertCurrent = () => {
            if (this.closed || dependencies.some(d => identity(host.get(d.name)) !== identity(d.value) || host.reflect._getImpl(d.name) !== d.registration))
                fail('MEMBER_CHANGED');
            captured.assertCurrent();
            if (supplied) {
                if (!owner(supplied.accountOwner) || !same(accountOwner, supplied.accountOwner))
                    fail('MEMBER_CHANGED');
                supplied.assertCurrent();
            }
        };
        assertCurrent();
        const path = join(dirname(this.ctx.configEditor.documentPath), '.model-provider-saves.json');
        return { accountOwner, assertCurrent, path, credentials: dependencies[4].value };
    }
    async load(path) {
        const parent = await lstat(dirname(path));
        if (!parent.isDirectory() || parent.isSymbolicLink())
            fail('PROVIDER_STORAGE_UNSAFE');
        let handle;
        try {
            const before = await lstat(path);
            if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || (before.mode & 0o077))
                fail('PROVIDER_STORAGE_UNSAFE');
            handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
            const stat = await handle.stat();
            if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > MAX_BYTES)
                fail('PROVIDER_STORAGE_UNSAFE');
            const buffer = Buffer.alloc(MAX_BYTES + 1);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            if (bytesRead > MAX_BYTES)
                fail('PROVIDER_STORAGE_LIMIT');
            const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)));
            if (!object(data) || Object.keys(data).sort().join() !== 'operations,schemaVersion' || data.schemaVersion !== 1 || !Array.isArray(data.operations) || data.operations.length > 256)
                fail('PROVIDER_STORAGE_INVALID');
            const ids = new Set(), refs = new Set();
            for (const candidate of data.operations) {
                const op = candidate;
                if (!object(op) || Object.keys(op).sort().join() !== 'accountOwner,baseDigest,credentialConfirmed,credentialRef,request,requestDigest,status'
                    || !owner(op.accountOwner) || !HASH.test(op.baseDigest) || !HASH.test(op.requestDigest)
                    || !['prepared', 'activation-unknown', 'active'].includes(op.status) || typeof op.credentialConfirmed !== 'boolean'
                    || op.credentialRef !== null && (typeof op.credentialRef !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(op.credentialRef)))
                    fail('PROVIDER_STORAGE_INVALID');
                const parsed = request(op.request), key = canonical([op.accountOwner, parsed.operationId]);
                if (digest(parsed) !== op.requestDigest || ids.has(key) || op.request.rotateCredential && (!op.credentialRef || !REF.test(op.credentialRef) || refs.has(op.credentialRef))
                    || op.status === 'active' && op.request.rotateCredential && !op.credentialConfirmed)
                    fail('PROVIDER_STORAGE_INVALID');
                ids.add(key);
                if (op.request.rotateCredential)
                    refs.add(op.credentialRef);
            }
            return data;
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return { schemaVersion: 1, operations: [] };
            if (typeof error?.code === 'string' && /^PROVIDER_|^INVALID_|^CREDENTIAL_FIELD/.test(String(error.code)))
                throw error;
            return fail('PROVIDER_STORAGE_INVALID');
        }
        finally {
            await handle?.close();
        }
    }
    async save(path, data, auth, checkAfter = true) {
        const text = JSON.stringify(data);
        if (Buffer.byteLength(text) > MAX_BYTES)
            fail('PROVIDER_STORAGE_LIMIT');
        auth.assertCurrent();
        await writeFileAtomic(path, text + '\n', { mode: 0o600, assertCurrent: auth.assertCurrent });
        if (checkAfter)
            auth.assertCurrent();
    }
    find(data, operationId, auth) {
        const op = data.operations.find(v => v.request.operationId === operationId && same(v.accountOwner, auth.accountOwner));
        if (!op)
            fail('PROVIDER_OPERATION_NOT_FOUND');
        return op;
    }
    snapshot(input, checkRevision = true) {
        const row = this.ctx.configEditor.configuration().find(v => v.entry.options.id === input.ns);
        const name = row?.entry.options.name;
        if (!row || (name === '@deepseek-ai/dsh-llm-deepseek-api-key' ? input.settingsPath.length !== 0
            : name === '@deepseek-ai/dsh-llm-pi-ai' ? input.settingsPath.length !== 2 : true))
            fail('PROVIDER_TARGET_INVALID');
        const descriptor = this.settings.describe().find(v => v.ns === input.ns);
        if (!descriptor)
            fail('PROVIDER_TARGET_INVALID');
        if (checkRevision && descriptor.revision !== input.expectedRevision) {
            throw Object.assign(new Error('SETTINGS_CONFLICT'), { code: 'SETTINGS_CONFLICT', expected: input.expectedRevision, actual: descriptor.revision });
        }
        const raw = row.entry.options.config ?? {};
        const effective = descriptor.value;
        const target = input.settingsPath.reduce((v, key) => object(v) ? v[key] : undefined, effective);
        const ref = object(target) ? target.apiKeyEnv : undefined;
        if (ref !== undefined && (typeof ref !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)))
            fail('CREDENTIAL_REF_INVALID');
        return { baseDigest: digest([name, raw, row.inherited]), ref: typeof ref === 'string' ? ref : null };
    }
    /** Prepare is idempotent by owner/op/digest; it does not touch credentials or active profile values. */
    async prepare(value) {
        const input = request(value), auth = this.capture(), requestDigest = digest(input);
        const parent = await lstat(dirname(auth.path));
        auth.assertCurrent();
        if (!parent.isDirectory() || parent.isSymbolicLink())
            fail('PROVIDER_STORAGE_UNSAFE');
        const result = await withFileLock(auth.path, async () => {
            auth.assertCurrent();
            const data = await this.load(auth.path);
            auth.assertCurrent();
            const existing = data.operations.find(v => same(v.accountOwner, auth.accountOwner) && v.request.operationId === input.operationId);
            if (existing) {
                if (existing.requestDigest !== requestDigest)
                    fail('PROVIDER_OPERATION_CONFLICT');
                return view(existing);
            }
            if (data.operations.some(v => v.status !== 'active' && v.request.ns === input.ns && canonical(v.request.settingsPath) === canonical(input.settingsPath)))
                fail('PROVIDER_OPERATION_PENDING_USE_ORIGINAL');
            if (data.operations.length >= 256)
                fail('PROVIDER_OPERATION_LIMIT');
            const prior = data.operations.filter(v => v.status === 'active' && v.request.ns === input.ns && canonical(v.request.settingsPath) === canonical(input.settingsPath)).at(-1);
            if (prior && !same(prior.accountOwner, auth.accountOwner))
                fail('PROVIDER_NOT_OWNED');
            const snapshot = this.snapshot(input);
            const op = { request: input, accountOwner: auth.accountOwner, requestDigest, baseDigest: snapshot.baseDigest,
                credentialRef: input.rotateCredential ? 'BAISHANG_MODEL_' + randomUUID().replaceAll('-', '').toUpperCase() + '_API_KEY' : snapshot.ref,
                status: 'prepared', credentialConfirmed: false };
            if (!input.rotateCredential && op.credentialRef?.startsWith('BAISHANG_MODEL_')
                && !data.operations.some(v => v.status === 'active' && v.credentialRef === op.credentialRef && same(v.accountOwner, auth.accountOwner)))
                fail('CREDENTIAL_NOT_OWNED');
            const ops = structuredClone(input.ops);
            if (op.credentialRef !== null)
                ops.push({ op: 'set', path: [...input.settingsPath, 'apiKeyEnv'], value: op.credentialRef });
            await this.validateMutation(input.ns, ops, input.expectedRevision, auth.assertCurrent);
            auth.assertCurrent();
            if (this.snapshot(input).baseDigest !== op.baseDigest)
                fail('PROVIDER_CONFIGURATION_CHANGED');
            data.operations.push(op);
            await this.save(auth.path, data, auth);
            auth.assertCurrent();
            return view(op);
        });
        auth.assertCurrent();
        return result;
    }
    /** Read-only recovery of the exact original operation, including uncertain activation. */
    async read(operationId) {
        validId(operationId);
        const auth = this.capture(), data = await this.load(auth.path);
        auth.assertCurrent();
        return view(this.find(data, operationId, auth));
    }
    /** Confirm the original native write, fence the original revision, then edit through the existing profile transaction. */
    async activate(operationId) {
        validId(operationId);
        const auth = this.capture();
        const parent = await lstat(dirname(auth.path));
        auth.assertCurrent();
        if (!parent.isDirectory() || parent.isSymbolicLink())
            fail('PROVIDER_STORAGE_UNSAFE');
        const result = await withFileLock(auth.path, async () => {
            auth.assertCurrent();
            const data = await this.load(auth.path);
            auth.assertCurrent();
            const op = this.find(data, operationId, auth);
            if (op.status !== 'prepared')
                return view(op);
            const prior = data.operations.filter(v => v.status === 'active' && v.request.ns === op.request.ns && canonical(v.request.settingsPath) === canonical(op.request.settingsPath)).at(-1);
            if (prior && !same(prior.accountOwner, auth.accountOwner))
                fail('PROVIDER_NOT_OWNED');
            if (this.snapshot(op.request, false).baseDigest !== op.baseDigest)
                fail('PROVIDER_CONFIGURATION_CHANGED');
            if (op.request.rotateCredential) {
                if (!auth.credentials?.queryWrite)
                    fail('SECURE_STORAGE_UNAVAILABLE');
                const receipt = await auth.credentials.queryWrite(op.credentialRef, operationId, auth);
                auth.assertCurrent();
                if (!receipt || !owner(receipt.accountOwner) || !same(receipt.accountOwner, auth.accountOwner)
                    || receipt.ref !== op.credentialRef || receipt.operationId !== operationId || receipt.status !== 'confirmed')
                    fail('CREDENTIAL_WRITE_UNCONFIRMED');
                op.credentialConfirmed = true;
            }
            // Recheck after native await; a stale writer must not mark or alter active configuration.
            if (this.snapshot(op.request, false).baseDigest !== op.baseDigest)
                fail('PROVIDER_CONFIGURATION_CHANGED');
            op.status = 'activation-unknown';
            await this.save(auth.path, data, auth);
            const ops = structuredClone(op.request.ops);
            if (op.credentialRef !== null)
                ops.push({ op: 'set', path: [...op.request.settingsPath, 'apiKeyEnv'], value: op.credentialRef });
            // No automatic retry after this point, even when a return or receipt write is lost.
            // Runtime revisions reset at restart. The durable identity below replaces that number only for this trusted original operation.
            await this.settings.mutate(op.request.ns, ops, undefined, auth.assertCurrent, async () => {
                op.status = 'active';
                // This receipt rename is the commit point; a later lifetime change suppresses the reply, not the completed original transaction.
                await this.save(auth.path, data, auth, false);
            }, (name, raw, inherited) => {
                auth.assertCurrent();
                if (digest([name, raw, inherited]) !== op.baseDigest)
                    fail('PROVIDER_CONFIGURATION_CHANGED');
            });
            auth.assertCurrent();
            return view(op);
        });
        auth.assertCurrent();
        return result;
    }
    /** Authorize immutable pending writes and confirmed historical reads for the original member/ref. */
    async authorize(ref, mode, supplied, operationId) {
        if (!REF.test(ref))
            fail('CREDENTIAL_REF_INVALID');
        const auth = this.capture(supplied), data = await this.load(auth.path);
        auth.assertCurrent();
        if (mode === 'write' || mode === 'query') {
            validId(operationId);
            const op = this.find(data, operationId, auth);
            if (op.credentialRef !== ref || !op.request.rotateCredential || mode === 'write' && op.status !== 'prepared')
                fail('CREDENTIAL_NOT_OWNED');
        }
        else if (!['read', 'describe'].includes(mode) || !data.operations.some(v => same(v.accountOwner, auth.accountOwner) && v.credentialRef === ref
            && (v.status === 'active' || mode === 'describe' && v.status === 'prepared')))
            fail('CREDENTIAL_NOT_OWNED');
        auth.assertCurrent();
    }
}
//# sourceMappingURL=provider-save.js.map