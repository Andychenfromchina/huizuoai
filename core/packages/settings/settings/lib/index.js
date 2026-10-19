import { constants, existsSync } from "node:fs";
import { lstat, open, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { Service, resolveConfig } from "@deepseek-ai/cordis";
import { interpolate } from "@deepseek-ai/cordis-plugin-loader";
import z from "@deepseek-ai/schemastery";
import { isVolatile } from "@deepseek-ai/cosmokit";
import { createHash, randomUUID } from "node:crypto";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
//#region lib/types/redact.js
/**
* Structural secret redaction for settings values. `role('secret')` fields are
* removed from a value before it crosses a wire boundary; a sidecar records
* each schema-declared secret position and whether it currently holds a value,
* so a configuration surface can render a write-only input without ever
* receiving the secret itself.
* @module @deepseek-ai/dsh-settings/redact
*/
/** Whether a value is a plain data object the walker may recurse into. */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function walk(node, value, path, secrets) {
	if (node === void 0) return value;
	if (node.meta?.role === "secret") {
		secrets.push({
			path,
			set: value !== void 0
		});
		return;
	}
	switch (node.type) {
		case "object": {
			const properties = node.dict ?? {};
			const source = isRecord(value) ? value : void 0;
			const rebuilt = {};
			if (source !== void 0) for (const [key, entry] of Object.entries(source)) {
				if (key in properties) continue;
				rebuilt[key] = entry;
			}
			for (const [key, child] of Object.entries(properties)) {
				const stripped = walk(child, source?.[key], [...path, key], secrets);
				if (stripped !== void 0) rebuilt[key] = stripped;
			}
			return source === void 0 && Object.keys(rebuilt).length === 0 ? value : rebuilt;
		}
		case "dict": {
			if (!isRecord(value)) return value;
			const rebuilt = {};
			for (const [key, entry] of Object.entries(value)) {
				const stripped = walk(node.inner, entry, [...path, key], secrets);
				if (stripped !== void 0) rebuilt[key] = stripped;
			}
			return rebuilt;
		}
		case "array":
			if (!Array.isArray(value)) return value;
			return value.map((entry, index) => walk(node.inner, entry, [...path, String(index)], secrets));
		case "union":
		case "intersect": return (node.list ?? []).reduce((current, child) => walk(child, current, path, secrets), value);
		case "transform": return walk(node.inner, value, path, secrets);
		default: return value;
	}
}
/**
* Remove every `role('secret')` field a schema declares from a value. The
* walker visits every union branch, conservatively removing any field declared
* secret by a branch. The input is never mutated.
* @param schema - live schemastery schema describing the value.
* @param value - the value to strip; `undefined` yields an empty record with
*   object-property secret slots still enumerated.
* @returns the stripped detached value and the ordered secret positions.
*/
function redactSecrets(schema, value) {
	const secrets = [];
	const stripped = walk(schema, value, [], secrets);
	const positions = /* @__PURE__ */ new Map();
	for (const secret of secrets) {
		const key = JSON.stringify(secret.path);
		const previous = positions.get(key);
		positions.set(key, {
			...secret,
			set: secret.set || previous?.set === true
		});
	}
	return {
		value: stripped,
		secrets: [...positions.values()]
	};
}
//#endregion
//#region lib/types/schema.js
/** Derive editable forms and plain values from plugin Config schemas. */
/** Remove runtime references from a configuration snapshot.
* @param value Parsed Config output.
* @returns Detached ordinary values suitable for redaction and forms.
*/
function plainConfig(value) {
	if (isVolatile(value)) return plainConfig(value.get());
	if (Array.isArray(value)) return value.map(plainConfig);
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plainConfig(child)]));
	return value;
}
function plainSchema(schema) {
	const result = new z(schema.toJSON());
	const walk = (node) => {
		delete node.meta.volatile;
		if (node.meta.role === "secret") {
			delete node.meta.default;
			delete node.meta.required;
		} else if (node.meta.default !== void 0) node.meta.default = redactSecrets(node, node.meta.default).value;
		for (const child of Object.values(node.dict ?? {})) walk(child);
		if (node.inner) walk(node.inner);
		for (const child of node.list ?? []) walk(child);
	};
	walk(result);
	return result;
}
/** Select fields whose nearest volatile ancestor makes them editable without remounting.
* @param schema The plugin's Config schema.
* @returns A plain form schema, or undefined when no field is live.
*/
function volatileForm(schema) {
	if (schema.meta.volatile) return plainSchema(schema);
	if (schema.type === "object") {
		const dict = Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
			const field = volatileForm(child);
			return field === void 0 ? [] : [[key, field]];
		}));
		return Object.keys(dict).length === 0 ? void 0 : z.object(dict);
	}
}
/** Whether a raw config node is an unevaluated `!!js` expression, kept whole rather than projected field by field. */
function isExpression(value) {
	return Object.keys(value).length === 1 && typeof Reflect.get(value, "__jsExpr") === "string";
}
/** Project only schema-declared fields, excluding ordinary configuration.
* @param schema The filtered form schema.
* @param value Plain raw or resolved config.
* @returns The fields visible to this form.
*/
function projectForm(schema, value) {
	if (schema.type === "object" && value !== null && typeof value === "object" && !isExpression(value)) return Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
		const field = Reflect.get(value, key);
		return field === void 0 ? [] : [[key, projectForm(child, field)]];
	}));
	return value;
}
/** Check that a field path lies beneath a declared volatile node.
* @param schema Complete plugin Config schema.
* @param path Field path addressed by a form edit.
* @returns Whether the path can be edited live.
*/
function isVolatilePath(schema, path) {
	if (schema.meta.volatile) return true;
	const [key, ...rest] = path;
	const child = key === void 0 ? void 0 : schema.dict?.[key];
	return child !== void 0 && isVolatilePath(child, rest);
}
//#endregion
//#region lib/types/provider-save.js
/** Ordinary model saves over the existing profile editor; this journal stores no credential values. */
const OP = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REF = /^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_BYTES = 1024 * 1024;
const forbidden = /^(?:__proto__|prototype|constructor|apiKeyEnv|apiKey|key|token|secret|password|authorization|headers|env)$/i;
const identity = (value) => value?.[Symbol.for("cordis.original")] ?? value;
function fail(code) {
	throw Object.assign(new Error(code), { code });
}
function object(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function canonical(value) {
	if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
	if (object(value)) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
	return JSON.stringify(value);
}
function digest(value) {
	return createHash("sha256").update(canonical(value)).digest("hex");
}
function owner(value) {
	return object(value) && Object.keys(value).sort().join() === "memberId,platformOrigin" && [value.memberId, value.platformOrigin].every((v) => typeof v === "string" && v.length > 0 && v.length <= 2048);
}
function same(a, b) {
	return a.platformOrigin === b.platformOrigin && a.memberId === b.memberId;
}
function validId(value) {
	if (typeof value !== "string" || !OP.test(value)) fail("INVALID_OPERATION");
}
function safeData(value, depth = 0) {
	if (depth > 24) fail("INVALID_PROVIDER_EDIT");
	if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return;
	if (Array.isArray(value)) {
		for (const item of value) safeData(item, depth + 1);
		return;
	}
	if (!object(value)) fail("INVALID_PROVIDER_EDIT");
	for (const [key, child] of Object.entries(value)) {
		if (forbidden.test(key)) fail("CREDENTIAL_FIELD_NOT_ALLOWED");
		safeData(child, depth + 1);
	}
}
function request(value) {
	if (!object(value) || Object.keys(value).sort().join() !== "expectedRevision,ns,operationId,ops,rotateCredential,settingsPath" || typeof value.ns !== "string" || !OP.test(value.ns) || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0 || typeof value.rotateCredential !== "boolean" || !Array.isArray(value.settingsPath) || ![0, 2].includes(value.settingsPath.length) || value.settingsPath.some((part) => typeof part !== "string" || !OP.test(part) || forbidden.test(part)) || value.settingsPath.length === 2 && value.settingsPath[0] !== "providers" || !Array.isArray(value.ops) || value.ops.length > 128) fail("INVALID_PROVIDER_EDIT");
	validId(value.operationId);
	for (const op of value.ops) {
		if (!object(op) || !["op,path", "op,path,value"].includes(Object.keys(op).sort().join()) || !["set", "unset"].includes(op.op) || op.op === "set" !== Object.hasOwn(op, "value") || !Array.isArray(op.path) || op.path.length > 12 || op.path.length < value.settingsPath.length || op.path.some((part) => typeof part !== "string" || part.length === 0 || part.length > 128 || forbidden.test(part)) || !value.settingsPath.every((part, index) => op.path[index] === part) || op.path.length === value.settingsPath.length && op.op === "unset") fail("INVALID_PROVIDER_EDIT");
		if (op.path[value.settingsPath.length] === "__jsExpr" || op.op === "set" && op.path.length === value.settingsPath.length && object(op.value) && Object.hasOwn(op.value, "__jsExpr")) fail("CREDENTIAL_FIELD_NOT_ALLOWED");
		if (op.op === "set") safeData(op.value);
	}
	if (Buffer.byteLength(JSON.stringify(value)) > 65536) fail("PROVIDER_EDIT_LIMIT");
	return structuredClone(value);
}
function view(op) {
	return {
		operationId: op.request.operationId,
		ns: op.request.ns,
		settingsPath: [...op.request.settingsPath],
		expectedRevision: op.request.expectedRevision,
		credentialRef: op.credentialRef,
		requiresWrite: op.request.rotateCredential,
		status: op.status,
		parameters: op.status === "active" ? "saved" : op.status === "prepared" ? "pending" : "unknown",
		credential: !op.request.rotateCredential ? "not-requested" : op.credentialConfirmed ? "confirmed" : "unconfirmed",
		verification: "not-run"
	};
}
/** Owns only non-secret pending/history metadata; active values remain in the existing profile. */
var ProviderSaves = class {
	ctx;
	settings;
	validateMutation;
	closed = false;
	constructor(ctx, settings, validateMutation) {
		this.ctx = ctx;
		this.settings = settings;
		this.validateMutation = validateMutation;
		ctx.effect(() => () => {
			this.closed = true;
		});
	}
	capture(supplied) {
		const host = this.ctx;
		const dependencies = [
			"membershipSession",
			"settings",
			"configEditor",
			"profileContext",
			"credentials"
		].map((name) => ({
			name,
			value: host.get(name),
			registration: host.reflect._getImpl(name)
		}));
		const captured = dependencies[0].value?.captureBusinessSession?.();
		if (!dependencies.slice(0, 4).every((v) => v.registration) || !owner(captured?.accountOwner) || typeof captured?.assertCurrent !== "function") fail("MEMBER_AUTHORITY_UNAVAILABLE");
		if (identity(dependencies[1].value) !== identity(this.settings)) fail("MEMBER_CHANGED");
		const accountOwner = Object.freeze({ ...captured.accountOwner });
		const assertCurrent = () => {
			if (this.closed || dependencies.some((d) => identity(host.get(d.name)) !== identity(d.value) || host.reflect._getImpl(d.name) !== d.registration)) fail("MEMBER_CHANGED");
			captured.assertCurrent();
			if (supplied) {
				if (!owner(supplied.accountOwner) || !same(accountOwner, supplied.accountOwner)) fail("MEMBER_CHANGED");
				supplied.assertCurrent();
			}
		};
		assertCurrent();
		return {
			accountOwner,
			assertCurrent,
			path: join(dirname(this.ctx.configEditor.documentPath), ".model-provider-saves.json"),
			credentials: dependencies[4].value
		};
	}
	async load(path) {
		const parent = await lstat(dirname(path));
		if (!parent.isDirectory() || parent.isSymbolicLink()) fail("PROVIDER_STORAGE_UNSAFE");
		let handle;
		try {
			const before = await lstat(path);
			if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.mode & 63) fail("PROVIDER_STORAGE_UNSAFE");
			handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
			const stat = await handle.stat();
			if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 63 || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > MAX_BYTES) fail("PROVIDER_STORAGE_UNSAFE");
			const buffer = Buffer.alloc(1048577);
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
			if (bytesRead > MAX_BYTES) fail("PROVIDER_STORAGE_LIMIT");
			const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead)));
			if (!object(data) || Object.keys(data).sort().join() !== "operations,schemaVersion" || data.schemaVersion !== 1 || !Array.isArray(data.operations) || data.operations.length > 256) fail("PROVIDER_STORAGE_INVALID");
			const ids = /* @__PURE__ */ new Set(), refs = /* @__PURE__ */ new Set();
			for (const candidate of data.operations) {
				const op = candidate;
				if (!object(op) || Object.keys(op).sort().join() !== "accountOwner,baseDigest,credentialConfirmed,credentialRef,request,requestDigest,status" || !owner(op.accountOwner) || !HASH.test(op.baseDigest) || !HASH.test(op.requestDigest) || ![
					"prepared",
					"activation-unknown",
					"active"
				].includes(op.status) || typeof op.credentialConfirmed !== "boolean" || op.credentialRef !== null && (typeof op.credentialRef !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(op.credentialRef))) fail("PROVIDER_STORAGE_INVALID");
				const parsed = request(op.request), key = canonical([op.accountOwner, parsed.operationId]);
				if (digest(parsed) !== op.requestDigest || ids.has(key) || op.request.rotateCredential && (!op.credentialRef || !REF.test(op.credentialRef) || refs.has(op.credentialRef)) || op.status === "active" && op.request.rotateCredential && !op.credentialConfirmed) fail("PROVIDER_STORAGE_INVALID");
				ids.add(key);
				if (op.request.rotateCredential) refs.add(op.credentialRef);
			}
			return data;
		} catch (error) {
			if (error?.code === "ENOENT") return {
				schemaVersion: 1,
				operations: []
			};
			if (typeof error?.code === "string" && /^PROVIDER_|^INVALID_|^CREDENTIAL_FIELD/.test(String(error.code))) throw error;
			return fail("PROVIDER_STORAGE_INVALID");
		} finally {
			await handle?.close();
		}
	}
	async save(path, data, auth, checkAfter = true) {
		const text = JSON.stringify(data);
		if (Buffer.byteLength(text) > MAX_BYTES) fail("PROVIDER_STORAGE_LIMIT");
		auth.assertCurrent();
		await writeFileAtomic(path, text + "\n", {
			mode: 384,
			assertCurrent: auth.assertCurrent
		});
		if (checkAfter) auth.assertCurrent();
	}
	find(data, operationId, auth) {
		const op = data.operations.find((v) => v.request.operationId === operationId && same(v.accountOwner, auth.accountOwner));
		if (!op) fail("PROVIDER_OPERATION_NOT_FOUND");
		return op;
	}
	snapshot(input, checkRevision = true) {
		const row = this.ctx.configEditor.configuration().find((v) => v.entry.options.id === input.ns);
		const name = row?.entry.options.name;
		if (!row || (name === "@deepseek-ai/dsh-llm-deepseek-api-key" ? input.settingsPath.length !== 0 : name === "@deepseek-ai/dsh-llm-pi-ai" ? input.settingsPath.length !== 2 : true)) fail("PROVIDER_TARGET_INVALID");
		const descriptor = this.settings.describe().find((v) => v.ns === input.ns);
		if (!descriptor) fail("PROVIDER_TARGET_INVALID");
		if (checkRevision && descriptor.revision !== input.expectedRevision) throw Object.assign(/* @__PURE__ */ new Error("SETTINGS_CONFLICT"), {
			code: "SETTINGS_CONFLICT",
			expected: input.expectedRevision,
			actual: descriptor.revision
		});
		const raw = row.entry.options.config ?? {};
		const effective = descriptor.value;
		const target = input.settingsPath.reduce((v, key) => object(v) ? v[key] : void 0, effective);
		const ref = object(target) ? target.apiKeyEnv : void 0;
		if (ref !== void 0 && (typeof ref !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref))) fail("CREDENTIAL_REF_INVALID");
		return {
			baseDigest: digest([
				name,
				raw,
				row.inherited
			]),
			ref: typeof ref === "string" ? ref : null
		};
	}
	/** Prepare is idempotent by owner/op/digest; it does not touch credentials or active profile values. */
	async prepare(value) {
		const input = request(value), auth = this.capture(), requestDigest = digest(input);
		const parent = await lstat(dirname(auth.path));
		auth.assertCurrent();
		if (!parent.isDirectory() || parent.isSymbolicLink()) fail("PROVIDER_STORAGE_UNSAFE");
		const result = await withFileLock(auth.path, async () => {
			auth.assertCurrent();
			const data = await this.load(auth.path);
			auth.assertCurrent();
			const existing = data.operations.find((v) => same(v.accountOwner, auth.accountOwner) && v.request.operationId === input.operationId);
			if (existing) {
				if (existing.requestDigest !== requestDigest) fail("PROVIDER_OPERATION_CONFLICT");
				return view(existing);
			}
			if (data.operations.some((v) => v.status !== "active" && v.request.ns === input.ns && canonical(v.request.settingsPath) === canonical(input.settingsPath))) fail("PROVIDER_OPERATION_PENDING_USE_ORIGINAL");
			if (data.operations.length >= 256) fail("PROVIDER_OPERATION_LIMIT");
			const prior = data.operations.filter((v) => v.status === "active" && v.request.ns === input.ns && canonical(v.request.settingsPath) === canonical(input.settingsPath)).at(-1);
			if (prior && !same(prior.accountOwner, auth.accountOwner)) fail("PROVIDER_NOT_OWNED");
			const snapshot = this.snapshot(input);
			const op = {
				request: input,
				accountOwner: auth.accountOwner,
				requestDigest,
				baseDigest: snapshot.baseDigest,
				credentialRef: input.rotateCredential ? "BAISHANG_MODEL_" + randomUUID().replaceAll("-", "").toUpperCase() + "_API_KEY" : snapshot.ref,
				status: "prepared",
				credentialConfirmed: false
			};
			if (!input.rotateCredential && op.credentialRef?.startsWith("BAISHANG_MODEL_") && !data.operations.some((v) => v.status === "active" && v.credentialRef === op.credentialRef && same(v.accountOwner, auth.accountOwner))) fail("CREDENTIAL_NOT_OWNED");
			const ops = structuredClone(input.ops);
			if (op.credentialRef !== null) ops.push({
				op: "set",
				path: [...input.settingsPath, "apiKeyEnv"],
				value: op.credentialRef
			});
			await this.validateMutation(input.ns, ops, input.expectedRevision, auth.assertCurrent);
			auth.assertCurrent();
			if (this.snapshot(input).baseDigest !== op.baseDigest) fail("PROVIDER_CONFIGURATION_CHANGED");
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
		if (!parent.isDirectory() || parent.isSymbolicLink()) fail("PROVIDER_STORAGE_UNSAFE");
		const result = await withFileLock(auth.path, async () => {
			auth.assertCurrent();
			const data = await this.load(auth.path);
			auth.assertCurrent();
			const op = this.find(data, operationId, auth);
			if (op.status !== "prepared") return view(op);
			const prior = data.operations.filter((v) => v.status === "active" && v.request.ns === op.request.ns && canonical(v.request.settingsPath) === canonical(op.request.settingsPath)).at(-1);
			if (prior && !same(prior.accountOwner, auth.accountOwner)) fail("PROVIDER_NOT_OWNED");
			if (this.snapshot(op.request, false).baseDigest !== op.baseDigest) fail("PROVIDER_CONFIGURATION_CHANGED");
			if (op.request.rotateCredential) {
				if (!auth.credentials?.queryWrite) fail("SECURE_STORAGE_UNAVAILABLE");
				const receipt = await auth.credentials.queryWrite(op.credentialRef, operationId, auth);
				auth.assertCurrent();
				if (!receipt || !owner(receipt.accountOwner) || !same(receipt.accountOwner, auth.accountOwner) || receipt.ref !== op.credentialRef || receipt.operationId !== operationId || receipt.status !== "confirmed") fail("CREDENTIAL_WRITE_UNCONFIRMED");
				op.credentialConfirmed = true;
			}
			if (this.snapshot(op.request, false).baseDigest !== op.baseDigest) fail("PROVIDER_CONFIGURATION_CHANGED");
			op.status = "activation-unknown";
			await this.save(auth.path, data, auth);
			const ops = structuredClone(op.request.ops);
			if (op.credentialRef !== null) ops.push({
				op: "set",
				path: [...op.request.settingsPath, "apiKeyEnv"],
				value: op.credentialRef
			});
			await this.settings.mutate(op.request.ns, ops, void 0, auth.assertCurrent, async () => {
				op.status = "active";
				await this.save(auth.path, data, auth, false);
			}, (name, raw, inherited) => {
				auth.assertCurrent();
				if (digest([
					name,
					raw,
					inherited
				]) !== op.baseDigest) fail("PROVIDER_CONFIGURATION_CHANGED");
			});
			auth.assertCurrent();
			return view(op);
		});
		auth.assertCurrent();
		return result;
	}
	/** Authorize immutable pending writes and confirmed historical reads for the original member/ref. */
	async authorize(ref, mode, supplied, operationId) {
		if (!REF.test(ref)) fail("CREDENTIAL_REF_INVALID");
		const auth = this.capture(supplied), data = await this.load(auth.path);
		auth.assertCurrent();
		if (mode === "write" || mode === "query") {
			validId(operationId);
			const op = this.find(data, operationId, auth);
			if (op.credentialRef !== ref || !op.request.rotateCredential || mode === "write" && op.status !== "prepared") fail("CREDENTIAL_NOT_OWNED");
		} else if (!["read", "describe"].includes(mode) || !data.operations.some((v) => same(v.accountOwner, auth.accountOwner) && v.credentialRef === ref && (v.status === "active" || mode === "describe" && v.status === "prepared"))) fail("CREDENTIAL_NOT_OWNED");
		auth.assertCurrent();
	}
};
//#endregion
//#region lib/types/index.js
/** Config-schema projection and form edits over Cordis profile patches. */
/** Refusal to overwrite configuration changed since the form was read. */
var SettingsConflictError = class extends Error {
	/** Stable machine code for wire layers mapping this to their own taxonomy. */
	code = "SETTINGS_CONFLICT";
	/** The revision the write expected. */
	expected;
	/** The revision the namespace actually stands at. */
	actual;
	/**
	* @param ns - the namespace whose write was refused.
	* @param expected - the revision the caller sent.
	* @param actual - the revision now stored.
	*/
	constructor(ns, expected, actual) {
		super(`settings namespace "${ns}" changed since it was read (expected revision ${String(expected)}, now ${String(actual)})`);
		this.name = "SettingsConflictError";
		this.expected = expected;
		this.actual = actual;
	}
};
/** Whether a value is a plain data object (not an array, null, or class instance). */
function isPlainObject(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}
/** A plain settings edit cannot install a managed pending or historical ref as the active credential. */
function refuseManagedRefChange(current, next) {
	if (!isPlainObject(next)) return;
	for (const [key, value] of Object.entries(next)) {
		const prior = isPlainObject(current) ? current[key] : void 0;
		if (key === "apiKeyEnv" && typeof value === "string" && value.startsWith("BAISHANG_MODEL_") && value !== prior) throw Object.assign(/* @__PURE__ */ new Error("PROVIDER_SAVE_REQUIRED"), { code: "PROVIDER_SAVE_REQUIRED" });
		refuseManagedRefChange(prior, value);
	}
}
/** A newly supplied expression at a credential or its ancestor must use the provider-save path.
* Ordinary fields and unchanged existing credential expressions keep their existing Loader semantics.
*/
function refuseCredentialExpressions(name, current, next) {
	const check = (before, after) => {
		if (isPlainObject(after) && Object.hasOwn(after, "__jsExpr") && !isDeepStrictEqual(before, after)) throw Object.assign(/* @__PURE__ */ new Error("PROVIDER_SAVE_REQUIRED"), { code: "PROVIDER_SAVE_REQUIRED" });
	};
	const field = (value, key) => isPlainObject(value) ? value[key] : void 0;
	if (name === "@deepseek-ai/dsh-llm-deepseek-api-key") {
		check(current, next);
		check(field(current, "apiKeyEnv"), field(next, "apiKeyEnv"));
	} else if (name === "@deepseek-ai/dsh-llm-pi-ai") {
		check(current, next);
		const before = field(current, "providers"), after = field(next, "providers");
		check(before, after);
		if (isPlainObject(after)) for (const key of Object.keys(after)) {
			const oldProfile = field(before, key), profile = after[key];
			check(oldProfile, profile);
			check(field(oldProfile, "apiKeyEnv"), field(profile, "apiKeyEnv"));
		}
	}
}
/** Apply one path op to a detached section, returning the next section. */
function applyPathOp(section, op, schema) {
	const edit = (input, path, node) => {
		const [head, ...rest] = path;
		if (head === void 0) return op.op === "set" ? op.value : void 0;
		const value = input === void 0 ? node?.meta.default : input;
		if (Array.isArray(value)) {
			if (!/^(0|[1-9][0-9]*)$/.test(head) || Number(head) > value.length || Number(head) === value.length && (rest.length > 0 || op.op === "unset")) throw new TypeError(`Config array index "${head}" is out of range`);
			const result = [...value];
			const index = Number(head);
			if (rest.length === 0 && op.op === "unset") result.splice(index, 1);
			else result[index] = edit(value[index], rest, node?.inner);
			return result;
		}
		const result = isPlainObject(value) ? { ...value } : {};
		const child = edit(Object.hasOwn(result, head) ? result[head] : void 0, rest, node?.dict?.[head] ?? node?.inner);
		if (child === void 0) Reflect.deleteProperty(result, head);
		else Object.defineProperty(result, head, {
			value: child,
			enumerable: true,
			writable: true,
			configurable: true
		});
		return result;
	};
	const result = edit(section, op.path, schema);
	if (!isPlainObject(result)) throw new TypeError("Config root must be a plain object");
	return result;
}
/** Human label for a value that lossless JSON cannot represent (numbers reject inline). */
function describeRejected(value) {
	if (value === void 0) return "undefined";
	if (typeof value === "object" && value !== null) {
		const name = Object.getPrototypeOf(value)?.constructor?.name;
		return name === void 0 || name === "Object" ? "a non-plain object" : `a ${name}`;
	}
	return `a ${typeof value}`;
}
/**
* Detach and validate one write input in a single walk before persistence:
* only JSON data (plain objects, arrays, strings, finite numbers,
* booleans, `null`) may reach a provider document. `structuredClone` alone
* would admit Dates, Maps, BigInts, and cycles that YAML/JSON storage then
* silently distorts on the reload round-trip. `undefined` entries in objects
* are skipped — the same sparse-patch semantics as {@link mergeLayers} — while
* an `undefined` array entry is rejected rather than coerced.
* @param root - write input to validate before merging.
* @returns the detached JSON-compatible clone.
*/
function cloneJsonShaped(root) {
	const reject = (label, path) => /* @__PURE__ */ new TypeError(`Config ${path} contains ${label}`);
	if (!isPlainObject(root)) throw reject("a non-plain root", "$");
	const visiting = /* @__PURE__ */ new WeakSet();
	const clone = (value, path) => {
		if (value === null || typeof value === "string" || typeof value === "boolean") return value;
		if (typeof value === "number") {
			if (!Number.isFinite(value)) throw reject("a non-finite number", path);
			return value;
		}
		if (Array.isArray(value)) {
			if (visiting.has(value)) throw reject("a circular reference", path);
			visiting.add(value);
			const entries = value.map((entry, index) => clone(entry, `${path}[${index}]`));
			visiting.delete(value);
			return entries;
		}
		if (isPlainObject(value)) {
			if (visiting.has(value)) throw reject("a circular reference", path);
			visiting.add(value);
			const out = {};
			for (const [key, entry] of Object.entries(value)) {
				if (entry === void 0) continue;
				Object.defineProperty(out, key, {
					value: clone(entry, `${path}.${key}`),
					enumerable: true,
					configurable: true,
					writable: true
				});
			}
			visiting.delete(value);
			return out;
		}
		throw reject(describeRejected(value), path);
	};
	return clone(root, "$");
}
/**
* Layer `over` onto `under`: plain objects merge recursively, every other
* value (arrays included) replaces the lower layer wholesale. `over` never
* carries `undefined` entries — sections come from parsed documents and write
* snapshots pass {@link cloneJsonShaped}, which strips them so a sparse patch
* cannot erase lower keys.
*/
function mergeLayers(under, over) {
	if (!isPlainObject(under) || !isPlainObject(over)) return over;
	const merged = { ...under };
	for (const [key, value] of Object.entries(over)) Object.defineProperty(merged, key, {
		value: Object.hasOwn(merged, key) ? mergeLayers(merged[key], value) : value,
		enumerable: true,
		configurable: true,
		writable: true
	});
	return merged;
}
/** Read one member of a plain object or array; `own` limits the read to own properties.
* @param node Candidate container.
* @param key Member name.
* @param own Whether inherited members count as absent.
* @returns The member, or undefined when the node is not a container or lacks the member.
*/
function member(node, key, own = false) {
	if (!(isPlainObject(node) || Array.isArray(node)) || own && !Object.hasOwn(node, key)) return void 0;
	return Reflect.get(node, key);
}
/** Entry ids of the removed `settings.yaml` sections whose owning entry carries another id. */
const LEGACY_SECTION_ENTRIES = {
	"ui-developer-tools": "ui-settings",
	"ui-onboarding": "ui-settings-general",
	/* v8 ignore next -- the base bundle composes one shell executor per platform */
	shell: process.platform === "win32" ? "pwsh-sandbox" : "bash-sandbox"
};
/** Resolve the inherited layers alone, or keep their raw values when required fields arrive only through the profile.
* @param runtime Plugin runtime owning the Config schema.
* @param inherited Interpolated config beneath the profile override.
* @returns Values the profile override sits on.
*/
function inheritedConfig(runtime, inherited) {
	try {
		return resolveConfig(runtime, inherited);
	} catch (_error) {
		return inherited;
	}
}
/** Project Config schemas into forms and own optional instance-level UI policy. */
var SettingsForms = class extends Service {
	ownerContext;
	static inject = ["configEditor", "profileContext"];
	revisions = /* @__PURE__ */ new Map();
	closed = false;
	scheduled = false;
	presentations = /* @__PURE__ */ new Map();
	providerSaves;
	constructor(ownerContext) {
		super(ownerContext, "settings");
		this.ownerContext = ownerContext;
		const ctx = ownerContext;
		this.providerSaves = new ProviderSaves(ctx, this, (ns, ops, revision, guard) => this.mutateConfig(ns, ops, revision, guard, true));
		ctx.effect(() => () => {
			this.closed = true;
		});
		ctx.on("app-boot/config-reload", () => {
			this.invalidate();
		});
		ctx.root.loader.await().then(() => this.importLegacyDocument()).catch((error) => {
			ctx.logger.error(error);
		});
	}
	/** Move the sections of the removed `settings.yaml` into the active profile once the Loader has settled every entry.
	* The document is renamed before the first write, so a partial import never repeats; a section the running
	* composition rejects is logged and remains only in the renamed file. */
	async importLegacyDocument() {
		const profile = this.ownerContext.profileContext;
		const path = join(profile.home, "settings.yaml");
		if (!existsSync(path)) return;
		const imported = `${path}.imported`;
		await rename(path, imported);
		const sections = parse(await readFile(imported, "utf8"));
		for (const [section, values] of Object.entries(sections ?? {})) {
			const ns = LEGACY_SECTION_ENTRIES[section] ?? section;
			try {
				await this.update(ns, values);
			} catch (error) {
				this.ownerContext.logger.warn("settings: section %s of %s was not imported into entry %s", section, imported, ns);
				this.ownerContext.logger.warn(error);
			}
		}
		this.ownerContext.logger.info("settings: imported %s into profile %s", imported, profile.name);
	}
	/** Register the calling plugin instance's page policy without changing its Config.
	* @param presentation Automatic-page policy for this instance; `auto` defaults to true.
	* @param owner Plugin instance the policy belongs to; defaults to the calling fiber.
	* @returns Disposer; register it with the calling plugin's effects.
	* @throws If this instance already has a registered policy.
	*/
	configure(presentation, owner = this.ctx.fiber) {
		const fiber = owner;
		if (this.presentations.has(fiber)) throw new Error("Settings presentation is already configured for this plugin instance");
		const policy = { ...presentation };
		this.presentations.set(fiber, policy);
		this.invalidate();
		return () => {
			if (this.presentations.get(fiber) !== policy) return;
			this.presentations.delete(fiber);
			this.invalidate();
		};
	}
	invalidate() {
		if (this.scheduled || this.closed) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			if (this.closed || this.ownerContext.fiber.state !== 2) return;
			try {
				this.describe();
			} catch (error) {
				this.ownerContext.logger.error(error);
			}
		});
	}
	/** Whether the active profile accepts form edits. */
	get writable() {
		return true;
	}
	/** Current profile patch shown by the native configuration editor. */
	get documentPath() {
		return this.ownerContext.configEditor.documentPath;
	}
	/** Locate the profile patch for native editing.
	* @returns The existing profile patch path.
	*/
	prepareDocument() {
		return Promise.resolve(this.documentPath);
	}
	/** Read active plugin schemas and their live values.
	* @param options Redaction required for remote callers.
	* @returns Forms keyed by unique profile entry ids.
	*/
	describe(options) {
		const active = /* @__PURE__ */ new Set();
		const descriptors = this.ownerContext.configEditor.configuration().flatMap(({ entry, inherited, override }) => {
			const schema = this.schema(entry);
			if (schema === void 0 || entry.fiber === void 0 || entry.fiber.runtime === null || entry.fiber.state !== 2) return [];
			const form = volatileForm(schema);
			if (form === void 0) return [];
			active.add(entry.id);
			const raw = JSON.stringify([
				entry.fiber.uid,
				schema.toJSON(),
				entry.options.config ?? {}
			]);
			const autoGenerate = this.presentations.get(entry.fiber)?.auto ?? true;
			const previous = this.revisions.get(entry.id);
			const revision = previous === void 0 ? 0 : previous.revision + Number(previous.raw !== raw);
			this.revisions.set(entry.id, {
				raw,
				revision,
				ns: entry.options.id,
				autoGenerate
			});
			if (previous?.raw !== raw || previous.autoGenerate !== autoGenerate) this.ownerContext.emit("settings/document-updated", entry.options.id, revision);
			const value = projectForm(form, plainConfig(entry.fiber.config));
			const resolved = interpolate(entry.fiber.ctx, inherited);
			const base = projectForm(form, plainConfig(inheritedConfig(entry.fiber.runtime, resolved)));
			const user = projectForm(form, override);
			const redacted = redactSecrets(form, value);
			return [{
				autoGenerate,
				ns: entry.options.id,
				schema: form.toJSON(),
				revision,
				applies: "live",
				value: options?.redactSecrets ? redacted.value : value,
				base: options?.redactSecrets ? redactSecrets(form, base).value : base,
				user: options?.redactSecrets ? redactSecrets(form, user).value : user,
				...options?.redactSecrets ? { secrets: redacted.secrets } : {}
			}];
		});
		for (const [id, previous] of this.revisions) {
			if (active.has(id) || previous.raw === void 0) continue;
			const revision = previous.revision + 1;
			this.revisions.set(id, {
				...previous,
				raw: void 0,
				revision
			});
			this.ownerContext.emit("settings/document-updated", previous.ns, revision);
		}
		return descriptors;
	}
	/** Merge editable fields into an entry's config.
	* @param ns Profile entry id.
	* @param patch Fields to merge.
	* @param expectedRevision Revision returned by describe.
	*/
	async update(ns, patch, expectedRevision) {
		const input = cloneJsonShaped(patch);
		await this.write(ns, (current) => mergeLayers(current, input), expectedRevision);
	}
	/** Reset all live fields, then set the supplied fields; ordinary config is preserved.
	* @param ns Profile entry id.
	* @param section Complete form values.
	* @param expectedRevision Revision returned by describe.
	*/
	async replace(ns, section, expectedRevision) {
		const input = cloneJsonShaped(section);
		await this.write(ns, (_current, base) => mergeLayers(base, input), expectedRevision);
	}
	/** Apply field edits without restating redacted secrets; unsetting an array index removes its element.
	* @param ns Profile entry id.
	* @param ops Ordered form edits.
	* @param expectedRevision Revision returned by describe.
	* @param assertCurrent Trusted Host operation lifetime checked through the profile commit; never a wire argument.
	* @param commitReceipt Trusted original operation receipt; profile rollback contains receipt failure.
	* @param assertBaseline Trusted persistent CAS, checked with locked post-reload name/raw/inherited before deriving any edit; never a wire argument.
	*/
	async mutate(ns, ops, expectedRevision, assertCurrent, commitReceipt, assertBaseline) {
		return this.mutateConfig(ns, ops, expectedRevision, assertCurrent, false, commitReceipt, assertBaseline);
	}
	async mutateConfig(ns, ops, expectedRevision, assertCurrent, validateOnly, commitReceipt, assertBaseline) {
		await this.write(ns, (current, base, schema) => ops.reduce((value, op) => {
			if (op.op === "set") return applyPathOp(value, op, schema);
			const parent = op.path.slice(0, -1).reduce((node, key) => member(node, key), value);
			if (Array.isArray(parent)) return applyPathOp(value, op, schema);
			const inherited = op.path.reduce((node, key) => member(node, key, true), base);
			return applyPathOp(value, inherited === void 0 ? op : {
				op: "set",
				path: op.path,
				value: inherited
			}, schema);
		}, current), expectedRevision, ops.map((op) => op.path), assertCurrent, validateOnly, commitReceipt, assertBaseline);
	}
	/** Prepare non-secret model edits under the current Host member; never changes active config or writes a Key. */
	prepareProviderSave(request) {
		return this.providerSaves.prepare(request);
	}
	/** Read the original operation only; never retries an uncertain write or activation. */
	readProviderSave(operationId) {
		return this.providerSaves.read(operationId);
	}
	/** Activate the original prepared edit only after trusted write confirmation and original config CAS. */
	activateProviderSave(operationId) {
		return this.providerSaves.activate(operationId);
	}
	/** LocalCredentialProvider uses this in-process authority for managed model references. */
	authorizeCredentialRef(ref, mode, supplied, operationId) {
		return this.providerSaves.authorize(ref, mode, supplied, operationId);
	}
	async write(ns, change, expected, paths = [], assertCurrent, validateOnly = false, commitReceipt, assertBaseline) {
		assertCurrent?.();
		const entry = this.ownerContext.configEditor.entries().find((row) => row.options.id === ns);
		const schema = entry === void 0 ? void 0 : this.schema(entry);
		if (entry === void 0 || schema === void 0) throw new Error(`No configurable plugin entry "${ns}"`);
		const form = volatileForm(schema);
		if (form === void 0) throw new Error(`Plugin entry "${ns}" has no volatile fields`);
		for (const path of paths) if (path.length && !isVolatilePath(schema, path)) throw new Error(`Config field "${path.join(".")}" is not volatile`);
		await (validateOnly ? this.ownerContext.configEditor.validate.bind(this.ownerContext.configEditor) : this.ownerContext.configEditor.edit.bind(this.ownerContext.configEditor))(entry, (raw, inherited) => {
			assertCurrent?.();
			assertBaseline?.(entry.options.name, raw, inherited);
			const descriptor = this.describe().find((row) => row.ns === ns);
			if (descriptor === void 0) throw new Error(`Plugin entry "${ns}" is no longer configurable`);
			if (expected !== void 0 && descriptor.revision !== expected) throw new SettingsConflictError(ns, expected, descriptor.revision);
			const current = projectForm(form, raw);
			const next = cloneJsonShaped(change(current, projectForm(form, inherited), schema));
			refuseCredentialExpressions(entry.options.name, current, next);
			if (!assertCurrent) refuseManagedRefChange(current, next);
			const validatePaths = (value, node, path = []) => {
				for (const [key, child] of Object.entries(value)) {
					const target = [...path, key];
					if (isVolatilePath(schema, target)) continue;
					const fields = node.dict;
					const field = Object.hasOwn(fields, key) ? fields[key] : void 0;
					if (isPlainObject(child) && field !== void 0) validatePaths(child, field, target);
					else throw new Error(`Config field "${target.join(".")}" is not volatile`);
				}
			};
			validatePaths(next, form);
			const strip = (value, node, path = []) => {
				if (isVolatilePath(schema, path)) return {};
				const result = { ...value };
				for (const [key, field] of Object.entries(node.dict)) {
					const target = [...path, key];
					if (isVolatilePath(schema, target)) Reflect.deleteProperty(result, key);
					else if (isPlainObject(result[key])) result[key] = strip(result[key], field, target);
				}
				return result;
			};
			return mergeLayers(strip(raw, form), next);
		}, assertCurrent ?? (() => {}), commitReceipt);
		assertCurrent?.();
		this.describe();
	}
	schema(entry) {
		const schema = entry.fiber?.runtime?.Config;
		return schema !== void 0 && "toJSON" in schema ? schema : void 0;
	}
};
//#endregion
export { SettingsConflictError, SettingsForms, SettingsForms as default, redactSecrets };
