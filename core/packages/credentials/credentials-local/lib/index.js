import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { watch } from "chokidar";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { canonicalizeWatchPath, resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { CredentialProvider, credentialRef, parseCredentialKey } from "@deepseek-ai/dsh-credentials";
//#region lib/types/secure-references.js
const identity = (value) => value?.[Symbol.for("cordis.original")] ?? value;
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const owner = (v) => object(v) && typeof v.platformOrigin === "string" && v.platformOrigin.length > 0 && typeof v.memberId === "string" && v.memberId.length > 0;
const same = (a, b) => a.platformOrigin === b.platformOrigin && a.memberId === b.memberId;
const failure = (code, commit = "not_attempted") => Object.assign(new Error(code), {
	code,
	commit
});
const managedVideo = (ref) => /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/.test(ref);
const managedModel = (ref) => /^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/.test(ref);
const operation = (id) => {
	if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw failure("CREDENTIAL_OPERATION_REQUIRED");
	return id;
};
/** Uses current Host authority even when a trusted in-process consumer supplies its original capture. */
function createSecureReferenceAccess(ctx, legacyPresent, closed) {
	function capture(supplied) {
		const service = ctx.get("membershipSession");
		const registration = ctx.reflect?._getImpl("membershipSession");
		const captured = service?.captureBusinessSession?.();
		if (!registration || !owner(captured?.accountOwner) || typeof captured.assertCurrent !== "function") throw failure("MEMBER_AUTHORITY_UNAVAILABLE");
		const accountOwner = Object.freeze({ ...captured.accountOwner });
		const assertCurrent = () => {
			if (closed() || identity(ctx.get("membershipSession")) !== identity(service) || ctx.reflect?._getImpl("membershipSession") !== registration) throw failure("MEMBER_CHANGED");
			captured.assertCurrent();
			if (supplied) {
				if (!owner(supplied.accountOwner) || !same(accountOwner, supplied.accountOwner) || typeof supplied.assertCurrent !== "function") throw failure("MEMBER_CHANGED");
				supplied.assertCurrent();
			}
		};
		assertCurrent();
		return {
			accountOwner,
			assertCurrent
		};
	}
	async function access(ref, mode, supplied, operationId) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw failure("INVALID_CREDENTIAL_REF");
		const auth = capture(supplied);
		const authorityName = managedModel(ref) ? "settings" : "arkProviderConfigs";
		const provider = ctx.get(authorityName);
		const registration = ctx.reflect?._getImpl(authorityName);
		if (ref === "ARK_API_KEY") throw failure("CREDENTIAL_OWNERSHIP_UNCONFIRMED");
		if (managedVideo(ref) || managedModel(ref)) {
			if (!registration || typeof provider?.authorizeCredentialRef !== "function") throw failure("CREDENTIAL_AUTHORITY_UNAVAILABLE");
			await provider.authorizeCredentialRef(ref, mode, auth, operationId);
			auth.assertCurrent();
			if (identity(ctx.get(authorityName)) !== identity(provider) || ctx.reflect?._getImpl(authorityName) !== registration) throw failure("CREDENTIAL_AUTHORITY_CHANGED");
		}
		const native = ctx.get("credentialSecureStorage");
		const nativeRegistration = ctx.reflect?._getImpl("credentialSecureStorage");
		if (!nativeRegistration || native?.storageKind !== "os-secure" || ![
			"read",
			"writeOnce",
			"queryWrite"
		].every((k) => typeof native[k] === "function")) throw failure("SECURE_STORAGE_UNAVAILABLE");
		const check = () => {
			auth.assertCurrent();
			if (identity(ctx.get("credentialSecureStorage")) !== identity(native) || ctx.reflect?._getImpl("credentialSecureStorage") !== nativeRegistration) throw failure("SECURE_STORAGE_CHANGED");
			if ((managedVideo(ref) || managedModel(ref)) && (identity(ctx.get(authorityName)) !== identity(provider) || ctx.reflect?._getImpl(authorityName) !== registration)) throw failure("CREDENTIAL_AUTHORITY_CHANGED");
		};
		check();
		return {
			auth,
			native,
			check,
			request: {
				...auth,
				ref,
				...operationId ? { operationId } : {},
				assertCurrent: check
			}
		};
	}
	async function read(ref, supplied, mode = "read") {
		const a = await access(ref, mode, supplied);
		const result = await nativeCall(() => a.native.read(a.request), false);
		a.check();
		if (result.status === "legacy-unowned" || result.status === "missing" && legacyPresent(ref)) throw failure("CREDENTIAL_OWNERSHIP_UNCONFIRMED");
		if (result.status === "missing") return void 0;
		if (result.status !== "found" || !owner(result.accountOwner) || !same(result.accountOwner, a.auth.accountOwner) || result.ref !== ref || typeof result.value !== "string" || result.value.length === 0 || result.value.length > 65536) throw failure("SECURE_STORAGE_PROTOCOL");
		return result.value;
	}
	function receipt(value, request) {
		if (!value || !owner(value.accountOwner) || !same(value.accountOwner, request.accountOwner) || value.ref !== request.ref || value.operationId !== request.operationId || ![
			"confirmed",
			"not-attempted",
			"unknown",
			"denied",
			"locked",
			"cancelled"
		].includes(value.status)) throw failure("SECURE_STORAGE_PROTOCOL", "unknown");
		return {
			accountOwner: request.accountOwner,
			ref: request.ref,
			operationId: request.operationId,
			status: value.status
		};
	}
	async function nativeCall(run, writing) {
		try {
			return await run();
		} catch (error) {
			throw failure(object(error) && [
				"SECURE_STORAGE_LOCKED",
				"SECURE_STORAGE_DENIED",
				"SECURE_STORAGE_CANCELLED"
			].includes(String(error.code)) ? String(error.code) : "SECURE_STORAGE_UNCONFIRMED", writing ? "unknown" : "not_attempted");
		}
	}
	return {
		capture,
		async resolve(ref, supplied) {
			const value = await read(ref, supplied);
			return value === void 0 ? void 0 : {
				value,
				source: "os-secure"
			};
		},
		async describe(ref, supplied) {
			const value = await read(ref, supplied, "describe");
			return {
				configured: value !== void 0,
				writable: value === void 0,
				...value === void 0 ? {} : { source: "os-secure" }
			};
		},
		async set(ref, value, supplied, operationId) {
			if (typeof value !== "string" || value.length === 0 || value.length > 65536) throw failure("INVALID_CREDENTIAL_VALUE");
			const id = operation(operationId), a = await access(ref, "write", supplied, id);
			const request = {
				...a.request,
				operationId: id
			};
			const prior = receipt(await nativeCall(() => a.native.queryWrite(request), false), request);
			a.check();
			if (prior.status !== "not-attempted") throw failure("CREDENTIAL_WRITE_ALREADY_ATTEMPTED_USE_QUERY", prior.status === "confirmed" ? "confirmed" : "unknown");
			const current = await nativeCall(() => a.native.read(request), false);
			a.check();
			if (current.status !== "missing" || legacyPresent(ref)) throw failure(current.status === "legacy-unowned" || legacyPresent(ref) ? "CREDENTIAL_OWNERSHIP_UNCONFIRMED" : "CREDENTIAL_IMMUTABLE");
			const result = receipt(await nativeCall(() => a.native.writeOnce({
				...request,
				value
			}), true), request);
			a.check();
			if (result.status !== "confirmed") throw failure("CREDENTIAL_WRITE_" + result.status.toUpperCase(), result.status === "unknown" ? "unknown" : "not_attempted");
		},
		async queryWrite(ref, operationId, supplied) {
			const id = operation(operationId), a = await access(ref, "query", supplied, id), request = {
				...a.request,
				operationId: id
			};
			const result = receipt(await nativeCall(() => a.native.queryWrite(request), false), request);
			a.check();
			return result;
		},
		async unset(ref, supplied) {
			capture(supplied);
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw failure("INVALID_CREDENTIAL_REF");
			throw failure("CREDENTIAL_IMMUTABLE");
		}
	};
}
//#endregion
//#region lib/types/index.js
/**
* Existing credential service: model references use trusted member-bound OS storage.
* Environment and plaintext reference fallbacks are disabled. Legacy reference bytes
* remain in place; explicit migration and native adapter acceptance are separate.
* Grant records retain their existing record store, locks and login identifiers.
* @module @deepseek-ai/dsh-credentials-local
*/
/** Basename of the credentials document inside the harness home. */
const CREDENTIALS_FILENAME = ".credentials.yaml";
/**
* Resolve the runtime spec from plugin config: an explicit `path` wins,
* otherwise the document lives at `<harness home>/.credentials.yaml`.
* @param config - raw plugin config.
* @returns the resolved file location and watch behavior.
*/
function resolveSpec(config) {
	return {
		filename: resolve(config.path ?? join(resolveDshHome(config.dshHome), ".credentials.yaml")),
		watch: config.watch ?? true,
		debounceMs: config.debounceMs ?? 100
	};
}
/** Permission bits outside the owner; a credentials document must have none of them. */
const GROUP_OTHER_BITS = 63;
/**
* How long a record write waits for the cross-process writer lock. A record
* mutation runs its caller's decision while holding the lock, and for the
* operation this half exists to serve — an owner refreshing an expired token —
* that decision includes a network round trip. The file-work default would
* fail every other writer of this document for its duration. A contender's
* wait is sized by the longest holder it can meet, and refs and records share
* one file and one lock, so every writer of this document — reference writes
* and record deletes included — waits this long, not only the mutation that
* holds it. Like the retry cadence in `dsh-atomic-write`, this is a
* robustness bound of the write protocol rather than a deployment choice: it
* is sized by what a provider request costs, which no deployment varies.
*/
const DOCUMENT_LOCK_WAIT_MS = 3e4;
/**
* Reject a credentials document other OS users can read, before its contents
* are read at all. The provider creates and replaces the file at `0600`, but a
* hand-written or externally generated one carries whatever umask produced it,
* and silently serving secrets out of a world-readable file would make the
* mode the provider promises meaningless.
*
* POSIX only: Windows has no mode to inspect — its ACLs are not expressible
* here — so the check is skipped rather than faked, and the file's protection
* there is whatever the create and replace APIs express.
* @param filename - absolute path of the document.
* @throws when the path hierarchy is invalid or the file exists with group or other permission bits set.
*/
async function assertOwnerOnly(filename) {
	let mode;
	try {
		mode = (await stat(filename)).mode;
	} catch (error) {
		if (!isENOENT(error)) throw error;
		await canonicalizeWatchPath(filename);
		return;
	}
	/* v8 ignore next -- POSIX coverage cannot take the Windows peer; native Windows coverage does. */
	if (process.platform === "win32") return;
	if ((mode & GROUP_OTHER_BITS) === 0) return;
	throw new Error(`credentials-local: ${filename} is readable beyond its owner (mode ${(mode & 511).toString(8)}); run "chmod 600 ${filename}" before starting again`);
	/* v8 ignore stop */
}
/** Whether a filesystem error means absence; every non-ENOENT failure must surface. */
function isENOENT(error) {
	return error?.code === "ENOENT";
}
/**
* Describe one YAML parse failure without quoting the source. The parser's own
* message embeds the offending line, which here holds a secret.
* @param error - the parser's error.
* @returns the error code with its line and column.
*/
function describeYamlError(error) {
	const at = error.linePos?.[0];
	/* v8 ignore next -- `prettyErrors` populates linePos on every error; the guard answers its optional type */
	const where = at === void 0 ? "" : ` at line ${String(at.line)}, column ${String(at.col)}`;
	return `${error.code}${where}`;
}
/** The document layout this build reads and writes. */
const DOCUMENT_VERSION = 1;
/**
* Parse one credentials document. Everything is rejected rather than skipped —
* an unversioned root, an unknown top-level key, a key that is not addressable,
* a wrong-typed value, an unknown record tag or field — because this file holds
* nothing but credentials and a silently ignored entry reads as "the credential
* I stored has no effect". Duplicate keys surface as parser errors. An empty
* document is an empty store and needs no version.
* @param text - the document's text.
* @param filename - absolute path, quoted in errors.
* @returns the parsed references and records.
*/
function parseCredentialsDocument(text, filename) {
	const document = parseDocument(text, {
		prettyErrors: true,
		uniqueKeys: true
	});
	if (document.errors.length > 0) throw new Error(`credentials-local: invalid document at ${filename}: ${document.errors.map(describeYamlError).join("; ")}`);
	const root = document.toJS() ?? {};
	if (typeof root !== "object" || root === null || Array.isArray(root)) throw new TypeError(`credentials-local: ${filename} must be a mapping`);
	const fields = root;
	const keys = Object.keys(fields);
	if (keys.length === 0) return {
		refs: /* @__PURE__ */ new Map(),
		records: /* @__PURE__ */ new Map()
	};
	if (!("version" in fields)) throw new Error(`credentials-local: ${filename} uses the pre-release flat layout. Add \`version: 1\` and nest the existing ${keys.length} ${keys.length === 1 ? "entry" : "entries"} under \`refs:\`. No values need to change.`);
	if (fields["version"] !== 1) throw new Error(`credentials-local: ${filename} declares version ${JSON.stringify(fields["version"])}; this build reads version 1`);
	for (const key of keys) if (key !== "version" && key !== "refs" && key !== "records") throw new Error(`credentials-local: unknown top-level key "${key}" in ${filename}`);
	return {
		refs: parseRefs(fields["refs"], filename),
		records: parseRecords(fields["records"], filename)
	};
}
/**
* Render the version-1 layout for a pre-release flat document, or `undefined`
* for anything else. The flat layout is recognized exactly — a non-empty
* top-level mapping of addressable reference names to non-empty string
* scalars, with no `version` key and no document directives — and the rewrite
* nests the original lines verbatim under `refs:` at two spaces' indent, so
* comments, blank lines, and each value's spelling survive byte for byte.
* Anything the recognizer declines keeps {@link parseCredentialsDocument}'s
* loud rejection: a document this build cannot prove it understands is never
* rewritten. Remove with the pre-release stance at the first tagged release.
* @param text - the document's text.
* @returns the migrated text, or `undefined` when the text is not the recognized flat layout.
*/
function renderFlatLayoutMigration(text) {
	const document = parseDocument(text, {
		prettyErrors: true,
		uniqueKeys: true
	});
	if (document.errors.length > 0) return void 0;
	const flat = document.contents;
	if (!isMap(flat) || flat.items.length === 0) return void 0;
	for (const line of text.split("\n")) if (/^(%|---|\.\.\.)/.test(line)) return void 0;
	for (const pair of flat.items) {
		if (!isScalar(pair.key) || typeof pair.key.value !== "string" || pair.key.value === "version") return void 0;
		try {
			credentialRef(pair.key.value);
		} catch {
			return;
		}
		if (!isScalar(pair.value) || typeof pair.value.value !== "string" || pair.value.value.length === 0) return void 0;
	}
	return `version: 1\nrefs:\n${text.split("\n").map((line) => line.length === 0 ? line : `  ${line}`).join("\n")}${text.endsWith("\n") ? "" : "\n"}`;
}
/** Admit a `refs` section: POSIX-identifier keys over non-empty string values. */
function parseRefs(section, filename) {
	const entries = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(asSection(section, "refs", filename))) {
		credentialRef(key);
		if (typeof value !== "string") throw new TypeError(`credentials-local: the value for "${key}" in ${filename} must be a string`);
		if (value.length === 0) throw new Error(`credentials-local: the value for "${key}" in ${filename} is empty; remove the key instead`);
		entries.set(key, value);
	}
	return entries;
}
/** Admit a `records` section: `<scope>/<id>` keys over tagged record mappings. */
function parseRecords(section, filename) {
	const entries = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(asSection(section, "records", filename))) {
		parseCredentialKey(key);
		entries.set(key, parseRecord(key, value, filename));
	}
	return entries;
}
/** One section of the document as a plain mapping; absent and null both mean empty. */
function asSection(section, name, filename) {
	if (section === void 0 || section === null) return {};
	if (typeof section !== "object" || Array.isArray(section)) throw new TypeError(`credentials-local: "${name}" in ${filename} must be a mapping`);
	return section;
}
/** Admit one record entry, rejecting an unknown tag or field rather than dropping it. */
function parseRecord(key, value, filename) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`credentials-local: record "${key}" in ${filename} must be a mapping`);
	const fields = value;
	const kind = fields["kind"];
	if (kind === "api-key") {
		assertFields(key, fields, [
			"kind",
			"key",
			"env"
		], filename);
		const apiKey = fields["key"];
		if (apiKey !== void 0 && (typeof apiKey !== "string" || apiKey.length === 0)) throw new TypeError(`credentials-local: record "${key}" in ${filename} has a non-string or empty key`);
		const env = parseRecordEnv(key, fields["env"], filename);
		return {
			kind: "api-key",
			...apiKey === void 0 ? {} : { key: apiKey },
			...env === void 0 ? {} : { env }
		};
	}
	if (kind === "grant") {
		assertFields(key, fields, ["kind", "payload"], filename);
		if (!("payload" in fields)) throw new Error(`credentials-local: record "${key}" in ${filename} has no payload`);
		assertJsonValue(`record "${key}" payload in ${filename}`, fields["payload"], /* @__PURE__ */ new Set());
		return {
			kind: "grant",
			payload: fields["payload"]
		};
	}
	if (kind === void 0) throw new Error(`credentials-local: record "${key}" in ${filename} has no kind`);
	throw new Error(`credentials-local: record "${key}" in ${filename} has unknown kind ${JSON.stringify(kind)}`);
}
/** Reject a field the tag does not define, so a typo is not silently dropped. */
function assertFields(key, fields, allowed, filename) {
	for (const field of Object.keys(fields)) if (!allowed.includes(field)) throw new Error(`credentials-local: record "${key}" in ${filename} has unknown field "${field}"`);
}
/** Admit an api-key record's provider environment: POSIX names over non-empty strings. */
function parseRecordEnv(key, env, filename) {
	if (env === void 0) return void 0;
	if (typeof env !== "object" || env === null || Array.isArray(env)) throw new TypeError(`credentials-local: record "${key}" in ${filename} has a non-mapping env`);
	const parsed = {};
	for (const [name, value] of Object.entries(env)) {
		credentialRef(name);
		if (typeof value !== "string" || value.length === 0) throw new TypeError(`credentials-local: record "${key}" env "${name}" in ${filename} must be a non-empty string`);
		parsed[name] = value;
	}
	return parsed;
}
/**
* Reject a payload that cannot survive a JSON round trip, on the way in and on
* the way out. The seam promises owners their payload comes back exactly as
* written, and both directions can break that: a document may spell `.inf` or
* an alias cycle, and an owner may hand over a `Date`, a class instance, or a
* `bigint` that this document has no faithful spelling for. Neither the value
* nor any nested value is quoted in a diagnostic.
* @param where - the subject named in a diagnostic, already free of any value.
* @param value - the payload or nested value to admit.
* @param seen - objects on the current path, for cycle detection.
* @throws TypeError naming `where` when the value cannot round-trip.
*/
function assertJsonValue(where, value, seen) {
	if (value === null || typeof value === "string" || typeof value === "boolean") return;
	if (typeof value === "number") {
		if (Number.isFinite(value)) return;
		throw new TypeError(`credentials-local: ${where} holds a non-finite number`);
	}
	if (typeof value === "object") {
		if (seen.has(value)) throw new TypeError(`credentials-local: ${where} is cyclic`);
		if (Object.getPrototypeOf(value) === Object.prototype || Array.isArray(value)) {
			seen.add(value);
			for (const nested of Object.values(value)) assertJsonValue(where, nested, seen);
			seen.delete(value);
			return;
		}
	}
	throw new TypeError(`credentials-local: ${where} holds a value JSON cannot represent`);
}
/**
* The comment-preserving mutable tree one edit renders from. Editing the
* parsed document rather than rebuilding it keeps comments and the formatting
* of every untouched entry; an absent document starts a fresh one.
* @param text - the current document text, `undefined` while the file is absent.
* @returns the tree to edit, carrying this build's version stamp.
*/
function mutableDocument(text) {
	const document = text === void 0 ? new Document({}) : parseDocument(text);
	document.setIn(["version"], 1);
	return document;
}
/**
* Render the next document text with one record written or deleted. The record
* node is replaced wholesale rather than edited field by field: records are
* machine-written, so there is no hand formatting inside one to preserve.
* @param text - the current document text, `undefined` while the file is absent.
* @param key - the record to write.
* @param record - the new record, or `undefined` to delete it.
* @returns the text to persist.
*/
function renderRecord(text, key, record) {
	const document = mutableDocument(text);
	if (record === void 0) deleteSectionEntry(document, "records", key);
	else document.setIn(["records", key], record);
	return document.toString();
}
/**
* Remove one entry from a section, taking its annotation with it. A comment
* block written above a section's first entry annotates that entry, but the
* parser attaches it to the section's map rather than to the pair — leaving it
* behind would move it onto whichever entry became first, which reads as an
* annotation of a credential nobody wrote it for.
* @param document - the mutable tree being edited.
* @param section - the section holding the entry.
* @param key - the entry to remove.
*/
function deleteSectionEntry(document, section, key) {
	const map = document.get(section, true);
	/* v8 ignore next -- both callers render a delete only for an entry they just
	found in the parsed snapshot, so the section it lives in is always a map;
	the guard is what narrows `get`'s `unknown`. */
	if (isMap(map)) {
		const first = map.items[0];
		/* v8 ignore next -- a map that holds the entry has a first item, and the
		parser admits only scalar keys, so only the identity test can be false. */
		if (first !== void 0 && isScalar(first.key) && first.key.value === key) map.commentBefore = null;
	}
	document.deleteIn([section, key]);
}
/**
* Structural equality over two admitted JSON values. Records reach this after
* {@link assertJsonValue}, so the walk meets only JSON shapes; key order is
* ignored because an external editor may reorder a record's fields without
* changing what it stores.
* @param left - one value.
* @param right - the other value.
* @returns whether the two carry the same JSON content.
*/
function sameJsonValue(left, right) {
	if (left === right) return true;
	if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
	if (Array.isArray(left) !== Array.isArray(right)) return false;
	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	return leftKeys.every((key) => key in right && sameJsonValue(left[key], right[key]));
}
/** File-backed credentials provider (`$DSH_HOME/.credentials.yaml`). */
var LocalCredentialProvider = class extends CredentialProvider {
	config;
	static Config = z.object({
		path: z.string(),
		dshHome: z.string(),
		watch: z.boolean().default(true),
		debounceMs: z.number().min(0).default(100)
	});
	spec;
	/**
	* Raw text of the last read or persisted document; `undefined` while the
	* file is absent. Watcher events whose content equals this cache are no-ops,
	* which is also the self-write suppression.
	*/
	text;
	/** Parsed reference snapshot; replaced wholesale on every reload. */
	values = /* @__PURE__ */ new Map();
	/** Parsed record snapshot; replaced wholesale on every reload. */
	records = /* @__PURE__ */ new Map();
	/**
	* Single exclusive operation chain: watcher reloads and line edits run one
	* at a time in queue order (settled tail), so an edit can never render from
	* text a concurrent reload is busy replacing.
	*/
	operations = Promise.resolve();
	/** Set at dispose: refuse new writes and let in-flight work no-op. */
	closed = false;
	/** Opaque read of {@link closed}: control flow cannot narrow it across awaits. */
	isClosed() {
		return this.closed;
	}
	secureReferences;
	constructor(ctx, config) {
		super(ctx);
		this.config = config;
		this.spec = resolveSpec(config);
		this.secureReferences = createSecureReferenceAccess(ctx, (ref) => this.values.has(ref), () => this.isClosed());
	}
	async *[Service.init]() {
		yield async () => {
			this.closed = true;
			await this.operations;
		};
		await this.loadInitial();
		if (!this.spec.watch) return;
		const watcher = watch(await canonicalizeWatchPath(this.spec.filename), {
			ignoreInitial: true,
			awaitWriteFinish: {
				stabilityThreshold: this.spec.debounceMs,
				pollInterval: Math.max(1, Math.min(this.spec.debounceMs, 10))
			}
		});
		watcher.on("all", () => {
			if (this.closed) return;
			this.queueRefresh();
		});
		watcher.on("ready", () => {
			if (this.closed) return;
			this.queueRefresh();
		});
		watcher.on("error", (error) => {
			this.ctx.logger.warn("credentials-local: watcher error on %s", this.spec.filename);
			this.ctx.logger.warn(error);
		});
		yield async () => {
			this.closed = true;
			await watcher.close();
			await this.operations;
		};
	}
	/** Resolve exclusively through the current member and trusted OS storage. */
	async resolve(ref, captured) {
		const auth = this.secureReferences.capture(captured);
		const result = await this.secureReferences.resolve(ref, auth);
		auth.assertCurrent();
		return result;
	}
	async describe(ref, captured) {
		const auth = this.secureReferences.capture(captured);
		const result = await this.secureReferences.describe(ref, auth);
		auth.assertCurrent();
		return result;
	}
	async set(ref, value, captured, operationId) {
		const auth = this.secureReferences.capture(captured);
		await this.secureReferences.set(ref, value, auth, operationId);
		auth.assertCurrent();
		this.notifyUpdated(ref);
	}
	unset(ref, captured) {
		return this.secureReferences.unset(ref, captured);
	}
	async queryWrite(ref, operationId, captured) {
		const auth = this.secureReferences.capture(captured);
		const result = await this.secureReferences.queryWrite(ref, operationId, auth);
		auth.assertCurrent();
		return result;
	}
	readRecord(key) {
		const record = this.records.get(key);
		if (record?.kind === "api-key") return Promise.reject(/* @__PURE__ */ new Error("SECURE_RECORD_MIGRATION_REQUIRED"));
		return Promise.resolve(record);
	}
	describeRecord(key) {
		const stored = this.records.get(key);
		if (stored?.kind === "api-key") return Promise.reject(/* @__PURE__ */ new Error("SECURE_RECORD_MIGRATION_REQUIRED"));
		if (stored === void 0) return Promise.resolve({
			configured: false,
			writable: true
		});
		return Promise.resolve({
			configured: true,
			kind: stored.kind,
			writable: true
		});
	}
	listRecords() {
		return Promise.resolve([...this.records].filter(([, record]) => record.kind !== "api-key").map(([key, record]) => ({
			key: parseCredentialKey(key),
			kind: record.kind
		})));
	}
	async modifyRecord(key, mutate) {
		if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot modify "${key}"`);
		return this.enqueue(async () => {
			if (this.isClosed()) throw new Error(`credentials-local was disposed before the queued "${key}" modify ran`);
			await mkdir(dirname(this.spec.filename), {
				recursive: true,
				mode: 448
			});
			return withFileLock(this.spec.filename, async () => {
				await this.reconcileFromDisk();
				const current = this.records.get(key);
				if (current?.kind === "api-key") throw new Error("SECURE_RECORD_MIGRATION_REQUIRED");
				const next = await mutate(current);
				if (next === void 0) return current;
				if (next.kind === "api-key") throw new Error("SECURE_RECORD_STORAGE_UNAVAILABLE");
				if (next.kind === "grant") assertJsonValue(`record "${key}" payload`, next.payload, /* @__PURE__ */ new Set());
				const nextText = renderRecord(this.text, key, next);
				await writeFileAtomic(this.spec.filename, nextText, {
					mode: 384,
					dirMode: 448
				});
				this.text = nextText;
				this.records.set(key, next);
				this.notifyRecordUpdated(key);
				return next;
			}, { waitMs: DOCUMENT_LOCK_WAIT_MS });
		});
	}
	async deleteRecord(key) {
		if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot delete "${key}"`);
		await this.enqueue(async () => {
			if (this.isClosed()) throw new Error(`credentials-local was disposed before the queued "${key}" delete ran`);
			await mkdir(dirname(this.spec.filename), {
				recursive: true,
				mode: 448
			});
			await withFileLock(this.spec.filename, async () => {
				await this.reconcileFromDisk();
				if (!this.records.has(key)) return;
				if (this.records.get(key)?.kind === "api-key") throw new Error("SECURE_RECORD_MIGRATION_REQUIRED");
				const nextText = renderRecord(this.text, key, void 0);
				await writeFileAtomic(this.spec.filename, nextText, {
					mode: 384,
					dirMode: 448
				});
				this.text = nextText;
				this.records.delete(key);
				this.notifyRecordUpdated(key);
			}, { waitMs: DOCUMENT_LOCK_WAIT_MS });
		});
	}
	/** Queue one exclusive document operation behind every earlier one. */
	enqueue(operation) {
		const task = this.operations.then(operation);
		this.operations = task.then(() => void 0, () => void 0);
		return task;
	}
	/** Queue a reload; only an invariant violation escaping the fan-out can reject it. */
	queueRefresh() {
		this.enqueue(() => this.refresh()).catch((error) => {
			this.ctx.logger.error("credentials-local: reload commit failed at %s", this.spec.filename);
			this.ctx.logger.error(error);
		});
	}
	/**
	* Boot read: an absent file is an empty store; an invalid one fails the
	* plugin's activation, because a credentials document that exists but
	* cannot be trusted must never be treated as "no credentials stored". The
	* legacy flat layout is refused in place; migration requires separate authority.
	*/
	async loadInitial() {
		await assertOwnerOnly(this.spec.filename);
		let text;
		try {
			text = await readFile(this.spec.filename, "utf8");
		} catch (error) {
			if (!isENOENT(error)) throw error;
			return;
		}
		if (renderFlatLayoutMigration(text) !== void 0) throw Object.assign(/* @__PURE__ */ new Error("CREDENTIAL_LEGACY_MIGRATION_REQUIRED"), { code: "CREDENTIAL_LEGACY_MIGRATION_REQUIRED" });
		const document = parseCredentialsDocument(text, this.spec.filename);
		this.values = document.refs;
		this.records = document.records;
		this.text = text;
	}
	/**
	* Re-read the document after a watcher event. Unchanged content (including
	* this provider's own writes) is a no-op; an unreadable document keeps the
	* last good snapshot and warns — a live hot-reload must never take the
	* process down. An invariant violation escaping the fan-out is not a reload
	* failure and propagates to the queue's error surface.
	*/
	async refresh() {
		if (this.closed) return;
		try {
			await this.reconcileFromDisk();
		} catch (error) {
			if (error?.code === "INVARIANT") throw error;
			this.ctx.logger.warn("credentials-local: reload failed at %s; keeping the last good document", this.spec.filename);
			this.ctx.logger.warn(error);
		}
	}
	/**
	* Compare the on-disk text against the cache and publish any difference
	* into the seam. Absence publishes the empty store; an unreadable or
	* invalid document throws, so each caller picks its policy — a reload warns
	* and keeps the last good snapshot, a write fails loud rather than
	* overwriting a document it could not understand.
	*/
	async reconcileFromDisk() {
		await assertOwnerOnly(this.spec.filename);
		let text;
		try {
			text = await readFile(this.spec.filename, "utf8");
		} catch (error) {
			if (!isENOENT(error)) throw error;
			text = void 0;
		}
		if (text === this.text || this.isClosed()) return;
		const next = text === void 0 ? {
			refs: /* @__PURE__ */ new Map(),
			records: /* @__PURE__ */ new Map()
		} : parseCredentialsDocument(text, this.spec.filename);
		const changedRefs = this.changedRefs(this.values, next.refs);
		const changedRecords = this.changedRecords(this.records, next.records);
		this.text = text;
		this.values = next.refs;
		this.records = next.records;
		for (const ref of changedRefs) this.notifyUpdated(ref);
		for (const key of changedRecords) this.notifyRecordUpdated(key);
	}
	/** Entries whose stored value changed; the parser has already proven every key addressable. */
	changedRefs(prev, next) {
		const changed = [];
		for (const key of new Set([...prev.keys(), ...next.keys()])) {
			if (prev.get(key) === next.get(key)) continue;
			changed.push(credentialRef(key));
		}
		return changed;
	}
	/** Records whose stored value changed; the parser has already proven every key addressable. */
	changedRecords(prev, next) {
		const changed = [];
		for (const key of new Set([...prev.keys(), ...next.keys()])) {
			if (sameJsonValue(prev.get(key), next.get(key))) continue;
			changed.push(parseCredentialKey(key));
		}
		return changed;
	}
};
//#endregion
export { CREDENTIALS_FILENAME, DOCUMENT_VERSION, LocalCredentialProvider, LocalCredentialProvider as default, parseCredentialsDocument, renderFlatLayoutMigration, resolveSpec };
