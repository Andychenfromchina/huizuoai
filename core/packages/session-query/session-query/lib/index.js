import { currentSessionMessageProjections } from "@deepseek-ai/dsh-session-format-catalog/message-projections";
import { Service } from "@deepseek-ai/cordis";
import { Session, SessionLogOffset, SessionSeq, foldSurface, interruptedTurnClosers, isSurfaceEvent, snapshotSessionEvent } from "@deepseek-ai/dsh-session";
import { foldSessionTitle } from "@deepseek-ai/dsh-session-title";
import { HarnessError } from "@deepseek-ai/dsh-llm";
//#region lib/types/config.js
/** Public configuration and typed failures for the combined session-query service. */
/** Default maximum `before`/`after` raw-event window. */
const SESSION_QUERY_READ_WINDOW_MAX = 50;
/** Default maximum number of concurrent persisted-log reads in one batch read. */
const SESSION_QUERY_DEFAULT_PERSISTED_INSPECT_CONCURRENCY = 4;
/** Default maximum number of cold prepared-Session observations retained for reuse. */
const SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE = 5;
/** Typed session-query failure whose `code` is one closed taxonomy member. */
var SessionQueryError = class extends HarnessError {
	constructor(message, code, options) {
		super(message, code, options);
	}
};
//#endregion
//#region lib/types/cold-read.js
/** One-shot cold session read through the handle-based persistence seam. */
/**
* Read one complete stored session log without taking ownership or mutating
* storage: open a read handle, read the validated contiguous log, close the
* handle, and append `interruptedTurnClosers` so a log whose writer crashed
* mid-turn folds as a balanced transcript. Backend failures propagate
* unmapped — each caller owns its error taxonomy.
* @param persistence - the mounted persistence service.
* @param sessionId - the stored session to read.
* @param signal - optional cancellation for the open and read work.
* @param captured - original access from an enclosing read, captured before its first await.
* @returns an adoptable seed in a caller-owned outer array, ready for in-place Session restoration.
*/
async function readColdSessionLog(persistence, sessionId, signal, captured) {
	const options = signal === void 0 ? void 0 : { signal };
	const admission = captured === void 0 ? persistence.captureAdmission() : captured.admission;
	const access = captured ?? {
		admission,
		assertCurrent(header, failure) {
			signal?.throwIfAborted();
			persistence.assertAdmission(admission, header, failure);
		}
	};
	access.assertCurrent();
	let handle;
	try {
		handle = await persistence.open(sessionId, "read", {
			...options,
			...admission === void 0 ? {} : { admission }
		});
	} catch (error) {
		access.assertCurrent(void 0, error);
		throw error;
	}
	let header;
	let result;
	try {
		access.assertCurrent();
		header = handle.header;
		access.assertCurrent(header);
		const read = await handle.read(0, void 0, options);
		access.assertCurrent(header);
		const events = [...read.events, ...interruptedTurnClosers(read.events)];
		const eventState = read.eventState;
		const inheritedEventCount = handle.inheritedEventCount;
		const storedHeader = header;
		access.assertCurrent(header);
		result = {
			get eventState() {
				access.assertCurrent(storedHeader);
				return eventState;
			},
			get header() {
				access.assertCurrent(storedHeader);
				return storedHeader;
			},
			get inheritedEventCount() {
				access.assertCurrent(storedHeader);
				return inheritedEventCount;
			},
			get events() {
				access.assertCurrent(storedHeader);
				return events;
			}
		};
	} catch (error) {
		try {
			await handle.close();
		} catch {}
		access.assertCurrent(header, error);
		throw error;
	}
	try {
		await handle.close();
	} catch (error) {
		access.assertCurrent(header, error);
		throw error;
	}
	access.assertCurrent(header);
	return result;
}
//#endregion
//#region lib/types/access.js
/** Shares registration invalidation across corpus, point reads, and control streams. */
var SessionAccessScope = class {
	ctx;
	epoch = 0;
	membershipRequired = false;
	closed = false;
	/** @param ctx - Host owning the optional persistence and membership services. */
	constructor(ctx) {
		this.ctx = ctx;
		ctx.on("internal/service", (name) => {
			if (name === "sessionPersistence" || name === "membershipSession") this.epoch += 1;
		});
		ctx.effect(() => () => {
			this.closed = true;
		}, "sessionQuery.readAccess");
	}
	/**
	* @param signal - cancellation shared by all awaits and retained leases.
	* @param options - control drain and caller-owned cancellation behavior; identity and registration checks remain mandatory.
	* @returns original read access; disposal always prevents new captures.
	*/
	capture(signal, { drainOnDispose = false, preserveAbortReason = false } = {}) {
		throwIfAborted(signal, preserveAbortReason);
		const epoch = this.epoch;
		const persistence = this.ctx.get("sessionPersistence");
		const persistenceIdentity = persistence?.identity;
		const serviceName = "membershipSession";
		const owner = this.ctx.get(serviceName);
		if (owner !== void 0) this.membershipRequired = true;
		if (this.closed || this.membershipRequired && owner === void 0) throw changed();
		const member = owner?.captureBusinessSession();
		const admission = persistence?.captureAdmission();
		const accountOwner = member?.accountOwner ?? admission?.accountOwner;
		if (member !== void 0 && admission !== void 0 && !sameOwner(member.accountOwner, admission.accountOwner)) throw changed();
		const access = {
			persistence,
			admission,
			restricted: accountOwner !== void 0,
			assertCurrent: (header, failure) => {
				throwIfAborted(signal, preserveAbortReason);
				if (this.closed && !drainOnDispose || this.epoch !== epoch || this.ctx.get(serviceName) !== owner || this.ctx.get("sessionPersistence")?.identity !== persistenceIdentity) throw changed(failure);
				try {
					member?.assertCurrent();
					persistence?.assertAdmission(admission, header, failure);
				} catch (error) {
					throw changed(failure ?? error);
				}
				if (header !== void 0 && !sameOwner(header.accountOwner, accountOwner)) throw changed(failure);
			},
			belongsTo(header) {
				access.assertCurrent();
				return sameOwner(header.accountOwner, accountOwner);
			}
		};
		access.assertCurrent();
		return access;
	}
};
function sameOwner(a, b) {
	return a === void 0 ? b === void 0 : b !== void 0 && a.platformOrigin === b.platformOrigin && a.memberId === b.memberId;
}
function changed(cause) {
	return new SessionQueryError("session read identity or service changed", "SESSION_QUERY_PERSISTENCE_FAILED", cause === void 0 ? void 0 : { cause });
}
function throwIfAborted(signal, preserveAbortReason) {
	if (preserveAbortReason) signal?.throwIfAborted();
	if (signal?.aborted) throw new SessionQueryError("session observation was aborted", "SESSION_QUERY_ABORTED", { cause: signal.reason });
}
//#endregion
//#region lib/types/sources.js
/** Shared immutable-header checks for logical session source observers. */
/**
* Reject incompatible observations of one logical session source.
* @param a - first live, listed, or loaded header observation.
* @param b - second header observation expected to identify the same source.
*/
function assertSessionHeadersCompatible(a, b) {
	if (a.accountOwner?.platformOrigin !== b.accountOwner?.platformOrigin || a.accountOwner?.memberId !== b.accountOwner?.memberId || a.id !== b.id || a.createdAt !== b.createdAt || a.cwd !== b.cwd || a.parentSession !== b.parentSession || a.isSeeded !== b.isSeeded || (a.delegationDepth ?? 0) !== (b.delegationDepth ?? 0)) throw new SessionQueryError(`session source headers conflict for session "${a.id}"`, "SESSION_QUERY_SOURCE_CONFLICT");
}
//#endregion
//#region lib/types/corpus.js
/** Live/persisted logical-corpus resolution for session-query. */
/** Resolves a live-preferred corpus against the persistence service mounted now. */
var SessionCorpus = class {
	_ctx;
	_persistedReadConcurrency;
	accessScope;
	constructor(_ctx, _persistedReadConcurrency) {
		this._ctx = _ctx;
		this._persistedReadConcurrency = _persistedReadConcurrency;
		this.accessScope = new SessionAccessScope(_ctx);
	}
	/** Capture once at an outer query boundary and retain through its awaited work. */
	captureAccess(signal) {
		return this.accessScope.capture(signal, { preserveAbortReason: true });
	}
	/**
	* List the complete logical corpus with live precedence and cloned headers.
	* @param signal - optional cancellation for persistence listing.
	* @returns records in deterministic newest-first order.
	*/
	async listSessions(signal) {
		const access = this.captureAccess(signal);
		const { persistence } = access;
		const persisted = persistence === void 0 ? [] : await listPersisted(persistence, access, signal);
		access.assertCurrent();
		const records = /* @__PURE__ */ new Map();
		for (const header of persisted) records.set(header.id, recordFor(header, false, true, access));
		for (const session of this._ctx.sessions.list()) {
			if (!access.belongsTo(session.header)) {
				records.delete(session.id);
				continue;
			}
			const durable = records.get(session.id);
			if (durable !== void 0) assertSessionHeadersCompatible(session.header, durable.header);
			records.set(session.id, recordFor(session.header, true, durable !== void 0, access));
		}
		return [...records.values()].sort(compareSessions);
	}
	/**
	* Load one logical source, preferring a detached live snapshot.
	*
	* A known live target never consults persistence, so an optional backend's
	* failure cannot make current in-memory history unreadable.
	* @param sessionId - session to resolve.
	* @param signal - optional cancellation for persisted source resolution.
	* @returns detached live-preferred header and events.
	*/
	async load(sessionId, signal) {
		const access = this.captureAccess(signal);
		const live = this._ctx.sessions.get(sessionId);
		if (live !== void 0) {
			const snapshot = snapshotLive(live, access);
			access.assertCurrent();
			return snapshot;
		}
		const { persistence } = access;
		if (persistence === void 0) throw notFound$1(sessionId);
		const listed = (await listPersisted(persistence, access, signal)).find((header) => header.id === sessionId);
		access.assertCurrent();
		if (listed === void 0) throw notFound$1(sessionId);
		const loaded = await inspectPersisted(persistence, sessionId, access, signal);
		access.assertCurrent();
		const attached = this._ctx.sessions.get(sessionId);
		if (attached !== void 0) {
			const snapshot = snapshotLive(attached, access);
			access.assertCurrent();
			return snapshot;
		}
		assertSessionHeadersCompatible(loaded.header, listed);
		const snapshot = guardedLogical({
			header: structuredClone(loaded.header),
			inheritedEventCount: loaded.inheritedEventCount,
			events: loaded.events.map((event) => structuredClone(event))
		}, access);
		access.assertCurrent();
		return snapshot;
	}
	/**
	* Project unique logical sources immediately from one persistence listing.
	*
	* The synchronous projector runs before a persisted worker claims its next id.
	* Full logs are borrowed only for that call and never retained by the batch.
	* @param sessionIds - sessions to resolve in first-occurrence order.
	* @param project - synchronous fold that owns/clones every retained value.
	* @param signal - cancellation shared by listing and every persisted inspection.
	* @returns one fulfilled or rejected projected result per unique requested id.
	*/
	async projectMany(sessionIds, project, signal, access = this.captureAccess(signal)) {
		const ids = [...new Set(sessionIds)];
		access.assertCurrent();
		const resolved = /* @__PURE__ */ new Map();
		const unresolved = [];
		for (const id of ids) {
			const session = this._ctx.sessions.get(id);
			if (session === void 0) unresolved.push(id);
			else resolved.set(id, projectSource(id, sourceLive(session, access), project, access, signal));
		}
		if (unresolved.length === 0) return orderedResults(ids, resolved);
		const { persistence } = access;
		if (persistence === void 0) {
			for (const sessionId of unresolved) resolved.set(sessionId, {
				sessionId,
				status: "rejected",
				reason: notFound$1(sessionId)
			});
			return orderedResults(ids, resolved);
		}
		let persisted;
		try {
			persisted = await listPersisted(persistence, access, signal);
			access.assertCurrent();
		} catch (error) {
			access.assertCurrent(void 0, error);
			for (const sessionId of unresolved) resolved.set(sessionId, {
				sessionId,
				status: "rejected",
				reason: error
			});
			return orderedResults(ids, resolved);
		}
		const persistedById = new Map(persisted.map((header) => [header.id, header]));
		const resolvePersisted = async (sessionId) => {
			const listed = persistedById.get(sessionId);
			if (listed === void 0) {
				const attached = this._ctx.sessions.get(sessionId);
				resolved.set(sessionId, attached === void 0 ? {
					sessionId,
					status: "rejected",
					reason: notFound$1(sessionId)
				} : projectSource(sessionId, sourceLive(attached, access), project, access, signal));
				return;
			}
			try {
				access.assertCurrent();
				const loaded = await inspectPersisted(persistence, sessionId, access, signal);
				access.assertCurrent();
				const attached = this._ctx.sessions.get(sessionId);
				if (attached !== void 0) {
					resolved.set(sessionId, projectSource(sessionId, sourceLive(attached, access), project, access, signal));
					return;
				}
				assertSessionHeadersCompatible(loaded.header, listed);
				resolved.set(sessionId, projectSource(sessionId, {
					header: loaded.header,
					events: loaded.events
				}, project, access, signal));
			} catch (error) {
				access.assertCurrent(void 0, error);
				resolved.set(sessionId, {
					sessionId,
					status: "rejected",
					reason: error
				});
			}
		};
		let cursor = 0;
		const worker = async () => {
			for (;;) {
				access.assertCurrent();
				const index = cursor;
				if (index >= unresolved.length) return;
				cursor += 1;
				await resolvePersisted(unresolved[index]);
			}
		};
		const workerCount = Math.min(this._persistedReadConcurrency, unresolved.length);
		const settlements = await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
		access.assertCurrent();
		/* v8 ignore start -- per-id failures settle inside resolvePersisted; workers reject only on abort above */
		for (const settlement of settlements) if (settlement.status === "rejected") throw settlement.reason;
		/* v8 ignore stop */
		access.assertCurrent();
		return orderedResults(ids, resolved);
	}
};
function projectSource(sessionId, source, project, access, signal) {
	try {
		access.assertCurrent(source.header);
		const value = project(source);
		access.assertCurrent(source.header);
		return {
			sessionId,
			status: "fulfilled",
			value
		};
	} catch (reason) {
		access.assertCurrent(void 0, reason);
		/* v8 ignore next -- the synchronous projector has no external cancellation yield */
		if (signal?.aborted) signal.throwIfAborted();
		return {
			sessionId,
			status: "rejected",
			reason
		};
	}
}
function sourceLive(session, access) {
	access.assertCurrent(session.header);
	return {
		header: session.header,
		events: session.snapshotEvents()
	};
}
function orderedResults(ids, resolved) {
	return ids.map((sessionId) => resolved.get(sessionId));
}
async function listPersisted(persistence, access, signal) {
	try {
		const snapshots = await persistence.list(signal === void 0 ? void 0 : { signal });
		access.assertCurrent();
		return snapshots.map((snapshot) => snapshot.header).filter((header) => access.belongsTo(header));
	} catch (error) {
		access.assertCurrent(void 0, error);
		if (signal?.aborted) signal.throwIfAborted();
		throw new SessionQueryError(`session persistence listing failed: ${errorMessage$1(error)}`, "SESSION_QUERY_PERSISTENCE_FAILED", { cause: error });
	}
}
async function inspectPersisted(persistence, sessionId, access, signal) {
	try {
		return await readColdSessionLog(persistence, sessionId, signal, access);
	} catch (error) {
		access.assertCurrent(void 0, error);
		if (signal?.aborted) signal.throwIfAborted();
		if (error instanceof Error && error.name === "SessionPersistenceCorruptionError") throw new SessionQueryError(`stored session "${sessionId}" is corrupt: ${errorMessage$1(error)}`, "SESSION_QUERY_CORRUPT_SESSION", { cause: error });
		throw new SessionQueryError(`failed to read stored session "${sessionId}": ${errorMessage$1(error)}`, "SESSION_QUERY_PERSISTENCE_FAILED", { cause: error });
	}
}
function snapshotLive(session, access) {
	access.assertCurrent(session.header);
	return guardedLogical({
		header: structuredClone(session.header),
		inheritedEventCount: session.inheritedEventCount,
		events: session.snapshotEvents().map((event) => structuredClone(event))
	}, access);
}
function guardedLogical(value, access) {
	return {
		get header() {
			access.assertCurrent(value.header);
			return value.header;
		},
		get inheritedEventCount() {
			access.assertCurrent(value.header);
			return value.inheritedEventCount;
		},
		get events() {
			access.assertCurrent(value.header);
			return value.events;
		}
	};
}
function recordFor(header, live, persisted, access) {
	const copy = structuredClone(header);
	return {
		get header() {
			access.assertCurrent(copy);
			return copy;
		},
		live,
		persisted
	};
}
function compareSessions(a, b) {
	return b.header.createdAt - a.header.createdAt || a.header.id.localeCompare(b.header.id);
}
function notFound$1(sessionId) {
	return new SessionQueryError(`session "${sessionId}" not found`, "SESSION_QUERY_SESSION_NOT_FOUND");
}
function errorMessage$1(error) {
	return error instanceof Error ? error.message : "unknown error";
}
//#endregion
//#region lib/types/observation.js
/** Shared live/prepared observations for Session page and lifecycle consumers. */
/**
* Builds point observations without a corpus listing preflight.
*
* Cold reads are cached per session id, keyed by the persistence instance and
* the `stat` revision observed before the log read: an unchanged revision
* reuses the restored Session without re-reading the log. The cache is bounded
* (least-recently-used unpinned entries are evicted past the capacity), and
* entries pinned by active leases survive eviction and replacement — a lease's
* cut stays valid for the lease lifetime even after a newer revision lands.
*/
var SessionObservationReader = class {
	ctx;
	cacheCapacity;
	cache = /* @__PURE__ */ new Map();
	accessScope;
	sourceVersions = /* @__PURE__ */ new WeakMap();
	/**
	* @param ctx - context carrying Session and optional persistence/projection services.
	* @param cacheCapacity - maximum unpinned cold observations retained for reuse.
	*/
	constructor(ctx, cacheCapacity = 5) {
		this.ctx = ctx;
		this.cacheCapacity = cacheCapacity;
		this.accessScope = new SessionAccessScope(ctx);
	}
	/**
	* Check source identity/revision through the normal admission/stat boundary, without
	* preparing a cold Session or copying events. Prior tokens never grant new access.
	*/
	async version(sessionId, previous, signal) {
		signal?.throwIfAborted();
		const access = this.accessScope.capture();
		let live = this.ctx.sessions.get(sessionId);
		let snapshot;
		if (live === void 0) {
			if (access.persistence === void 0) throw notFound(sessionId);
			snapshot = await this.statSource(access.persistence, sessionId, signal, access);
			live = this.ctx.sessions.get(sessionId);
		}
		signal?.throwIfAborted();
		const header = live?.header ?? snapshot.header;
		access.assertCurrent(header);
		const cursor = live === void 0 ? void 0 : live.seq === 0 ? -1 : SessionSeq(live.seq - 1);
		const current = {
			access,
			sessionId,
			identity: live ?? access.persistence.identity,
			header,
			headerValue: JSON.stringify(header),
			revision: live === void 0 ? snapshot.revision : void 0,
			cursor,
			inherited: live?.inheritedEventCount
		};
		const old = previous === void 0 ? void 0 : this.sourceVersions.get(previous);
		let unchanged = false;
		if (old !== void 0) try {
			old.access.assertCurrent(old.header);
			unchanged = old.sessionId === sessionId && old.identity === current.identity && old.headerValue === current.headerValue && old.revision === current.revision && old.cursor === current.cursor && old.inherited === current.inherited;
		} catch {}
		const check = () => {
			signal?.throwIfAborted();
			access.assertCurrent(header);
		};
		check();
		const result = {
			get source() {
				check();
				return live === void 0 ? "prepared" : "live";
			},
			get header() {
				check();
				return header;
			},
			get revision() {
				check();
				return current.revision;
			},
			get cursor() {
				check();
				return cursor;
			},
			get unchanged() {
				check();
				return unchanged;
			}
		};
		this.sourceVersions.set(result, current);
		return Object.freeze(result);
	}
	/**
	* Observe one live-preferred Session and retain a cold preparation until disposal.
	* @param sessionId - logical Session identity.
	* @param options - cancellation and all-or-none projection computation for this read.
	* @returns one exact immutable observation.
	*/
	async read(sessionId, options = {}) {
		const { signal, projectionMode = "all" } = options;
		const access = this.accessScope.capture(signal);
		const { persistence } = access;
		for (;;) {
			access.assertCurrent();
			const live = this.ctx.sessions.get(sessionId);
			if (live !== void 0) return this.live(live, projectionMode, access);
			if (persistence === void 0) throw notFound(sessionId);
			const snapshot = await this.statSource(persistence, sessionId, signal, access);
			access.assertCurrent(snapshot.header);
			const attachedDuringStat = this.ctx.sessions.get(sessionId);
			if (attachedDuringStat !== void 0) return this.live(attachedDuringStat, projectionMode, access);
			let entry = !access.restricted ? this.cachedEntry(persistence.identity, sessionId, snapshot.revision) : void 0;
			if (entry === void 0) {
				const loaded = await this.loadSource(persistence, sessionId, signal, access);
				access.assertCurrent(loaded.header);
				const attached = this.ctx.sessions.get(sessionId);
				if (attached !== void 0) return this.live(attached, projectionMode, access);
				const seed = loaded.events;
				const meta = structuredClone(loaded.header);
				const inheritedEventCount = loaded.inheritedEventCount;
				const eventState = loaded.eventState;
				access.assertCurrent(meta);
				let session;
				try {
					session = this.ctx.sessions.prepare(sessionId, {
						seed,
						meta,
						inheritedEventCount,
						eventState
					});
				} catch (error) {
					access.assertCurrent(meta, error);
					if (this.ctx.sessions.get(sessionId) !== void 0) continue;
					throw new SessionQueryError(`stored session "${sessionId}" is corrupt: ${errorMessage(error)}`, "SESSION_QUERY_CORRUPT_SESSION", { cause: error });
				}
				access.assertCurrent(session.header);
				entry = {
					persistenceIdentity: persistence.identity,
					revision: snapshot.revision,
					session,
					events: Object.freeze(seed),
					refs: 0
				};
				if (!access.restricted) this.store(sessionId, entry);
			}
			access.assertCurrent(entry.session.header);
			let projections;
			try {
				projections = projectionMode === "none" ? void 0 : this.preparedProjections(entry);
			} catch (error) {
				access.assertCurrent(entry.session.header, error);
				throw new SessionQueryError(`failed to project session "${sessionId}": ${errorMessage(error)}`, "SESSION_QUERY_CORRUPT_SESSION", { cause: error });
			}
			access.assertCurrent(entry.session.header);
			return this.preparedLease(sessionId, entry, projections, access);
		}
	}
	/** Observe the stored snapshot, mapping absence and backend failures to the query taxonomy. */
	async statSource(persistence, sessionId, signal, access) {
		let snapshot;
		access.assertCurrent();
		try {
			snapshot = await persistence.stat(sessionId, signal === void 0 ? void 0 : { signal });
		} catch (error) {
			access.assertCurrent(void 0, error);
			throw mapPersistenceFailure(sessionId, error);
		}
		access.assertCurrent(snapshot?.header);
		if (snapshot === void 0) throw notFound(sessionId);
		if (snapshot.header.id !== sessionId) throw new SessionQueryError(`session persistence returned "${snapshot.header.id}" for "${sessionId}"`, "SESSION_QUERY_SOURCE_CONFLICT");
		return snapshot;
	}
	/** Read the complete balanced cold log, mapping backend failures to the query taxonomy. */
	async loadSource(persistence, sessionId, signal, access) {
		try {
			const loaded = await readColdSessionLog(persistence, sessionId, signal, access);
			access.assertCurrent(loaded.header);
			return loaded;
		} catch (error) {
			access.assertCurrent(void 0, error);
			throw mapPersistenceFailure(sessionId, error);
		}
	}
	/** Return a still-valid cached entry and mark it most recently used. */
	cachedEntry(persistenceIdentity, sessionId, revision) {
		const cached = this.cache.get(sessionId);
		if (cached === void 0 || cached.persistenceIdentity !== persistenceIdentity || cached.revision !== revision) return;
		this.cache.delete(sessionId);
		this.cache.set(sessionId, cached);
		return cached;
	}
	/** Insert or replace the entry for one id, then evict past the capacity. */
	store(sessionId, entry) {
		this.cache.delete(sessionId);
		this.cache.set(sessionId, entry);
		this.evictPastCapacity(entry);
	}
	/**
	* Evict oldest unpinned entries until the cache fits its capacity again.
	* Runs on store and whenever a lease release unpins an entry, so leases
	* that pinned every candidate cannot leave the cache over budget for good.
	* @param keep - the entry being stored, about to be leased; never evicted.
	*/
	evictPastCapacity(keep) {
		if (this.cache.size <= this.cacheCapacity) return;
		for (const [id, candidate] of this.cache) {
			if (candidate === keep || candidate.refs > 0) continue;
			this.cache.delete(id);
			if (this.cache.size <= this.cacheCapacity) return;
		}
	}
	/** Build one disposable lease over a cached entry, pinning it until every lease releases. */
	preparedLease(sessionId, entry, projections, access) {
		entry.refs += 1;
		const lease = () => {
			let disposed = false;
			const observation = {
				get source() {
					access.assertCurrent(entry.session.header);
					return "prepared";
				},
				get header() {
					access.assertCurrent(entry.session.header);
					return entry.session.header;
				},
				get inheritedEventCount() {
					access.assertCurrent(entry.session.header);
					return entry.session.inheritedEventCount;
				},
				get events() {
					access.assertCurrent(entry.session.header);
					return entry.events;
				},
				get cursor() {
					access.assertCurrent(entry.session.header);
					return entry.events.at(-1)?.seq ?? -1;
				},
				get revision() {
					access.assertCurrent(entry.session.header);
					return entry.revision;
				},
				retain: () => {
					if (disposed) throw new Error(`session observation "${sessionId}" is disposed`);
					access.assertCurrent(entry.session.header);
					entry.refs += 1;
					return lease();
				},
				[Symbol.dispose]: () => {
					if (disposed) return;
					disposed = true;
					entry.refs -= 1;
					if (entry.refs === 0) this.evictPastCapacity();
				}
			};
			if (projections !== void 0) Object.defineProperty(observation, "projections", {
				enumerable: true,
				get() {
					access.assertCurrent(entry.session.header);
					return projections;
				}
			});
			return observation;
		};
		return lease();
	}
	live(session, projectionMode, access) {
		const header = session.header;
		access.assertCurrent(header);
		const seq = session.seq;
		let materialized;
		let projections;
		try {
			projections = projectionMode === "none" ? void 0 : this.ctx.get("sessionProjections")?.snapshot(session);
		} catch (error) {
			access.assertCurrent(header, error);
			throw new SessionQueryError(`failed to project session "${session.id}": ${errorMessage(error)}`, "SESSION_QUERY_CORRUPT_SESSION", { cause: error });
		}
		access.assertCurrent(header);
		const lease = () => {
			let disposed = false;
			const observation = {
				get source() {
					access.assertCurrent(header);
					return "live";
				},
				get header() {
					access.assertCurrent(header);
					return header;
				},
				get inheritedEventCount() {
					access.assertCurrent(header);
					return session.inheritedEventCount;
				},
				get events() {
					access.assertCurrent(header);
					materialized ??= session.snapshotEvents(SessionLogOffset(0), seq);
					access.assertCurrent(header);
					return materialized;
				},
				get cursor() {
					access.assertCurrent(header);
					return seq === 0 ? -1 : SessionSeq(seq - 1);
				},
				retain: () => {
					if (disposed) throw new Error(`session observation "${session.id}" is disposed`);
					access.assertCurrent(header);
					return lease();
				},
				[Symbol.dispose]: () => {
					disposed = true;
				}
			};
			if (projections !== void 0) Object.defineProperty(observation, "projections", {
				enumerable: true,
				get() {
					access.assertCurrent(header);
					return projections;
				}
			});
			return observation;
		};
		return lease();
	}
	preparedProjections(entry) {
		const registry = this.ctx.get("sessionProjections");
		if (registry === void 0) return void 0;
		const cache = this.ctx.get("sessionProjectionCache");
		return cache === void 0 ? registry.hydrate(entry.session, {}, entry.events, SessionLogOffset(0)) : cache.hydratePrepared(entry.session, entry.events);
	}
};
function mapPersistenceFailure(sessionId, error) {
	if (error instanceof SessionQueryError) return error;
	if (hasErrorName(error, "SessionPersistenceNotFoundError")) return notFound(sessionId, error);
	if (hasErrorName(error, "SessionPersistenceCorruptionError")) return new SessionQueryError(`stored session "${sessionId}" is corrupt: ${error.message}`, "SESSION_QUERY_CORRUPT_SESSION", { cause: error });
	return new SessionQueryError(`failed to observe session "${sessionId}": ${errorMessage(error)}`, "SESSION_QUERY_PERSISTENCE_FAILED", { cause: error });
}
function notFound(sessionId, cause) {
	return new SessionQueryError(`session "${sessionId}" not found`, "SESSION_QUERY_SESSION_NOT_FOUND", cause === void 0 ? void 0 : { cause });
}
function errorMessage(error) {
	return error instanceof Error ? error.message : "unknown error";
}
function hasErrorName(error, name) {
	return error instanceof Error && error.name === name;
}
//#endregion
//#region lib/types/extraction.js
/** First-party semantic text extraction for session-query consumers. */
/**
* Extract searchable semantic text from one first-party session event.
*
* Structural boundaries, embedded raw streams, request envelopes, and unknown
* declaration-merged events contribute no text.
* @param event - event to inspect.
* @returns newline-joined semantic text, or an empty string when non-searchable.
*/
function extractSessionEventText(event) {
	switch (event.type) {
		case "user/message": return contentText(event.data.content);
		case "assistant/message": return contentText(event.data.message.content);
		case "tool/call": return joinText([event.data.name, event.data.arguments]);
		case "tool/result": return joinText([
			contentText(event.data.message.content),
			event.data.error?.name ?? "",
			event.data.error?.code ?? ""
		]);
		case "todo/write": return joinText(event.data.todos.flatMap((todo) => [todo.status, todo.content]));
		case "turn/end": return turnEndText(event.data.reason);
		case "turn/start":
		case "step/start":
		case "step/end":
		case "assistant/attempt":
		case "request/header": return "";
		default: return "";
	}
}
function turnEndText(reason) {
	switch (reason.kind) {
		case "error": return joinText(["error", reason.error.message]);
		case "aborted": return "aborted";
		case "max-tokens":
		case "interrupted": return reason.kind;
		case "completed": return "";
		default: return "";
	}
}
function contentText(content) {
	return joinText(content.flatMap(blockText));
}
function blockText(block) {
	switch (block.type) {
		case "text": return [block.text];
		case "reasoning": return [];
		case "tool-call": return [block.name, block.arguments];
		default: return [];
	}
}
function joinText(parts) {
	return parts.map((part) => part.trim()).filter(Boolean).join("\n");
}
//#endregion
//#region lib/types/documents.js
/** Shared event metadata and semantic-document projection. */
/**
* Project a raw log into lightweight surface-aware event records.
* @param sessionId - session that owns the log.
* @param events - complete contiguous raw event log.
* @returns one record per event in ascending seq order.
*/
function buildSessionEventRecords(sessionId, events) {
	const surfaceBySeq = classifySurface(events);
	return events.map((event) => ({
		sessionId,
		seq: event.seq,
		type: event.type,
		time: event.time,
		surface: surfaceBySeq.get(event.seq) ?? "log-only"
	}));
}
/**
* Build first-party semantic documents for one complete raw event log.
* @param sessionId - session that owns the log.
* @param events - complete contiguous raw event log.
* @returns searchable documents in ascending seq order; structural events are omitted.
*/
function buildSessionEventSearchDocuments(sessionId, events) {
	const surfaceBySeq = classifySurface(events);
	const documents = [];
	for (const event of events) {
		const text = extractSessionEventText(event);
		if (text.length === 0) continue;
		documents.push({
			sessionId,
			seq: event.seq,
			type: event.type,
			time: event.time,
			surface: surfaceBySeq.get(event.seq) ?? "log-only",
			text
		});
	}
	return documents;
}
function classifySurface(events) {
	let folded;
	try {
		folded = foldSurface(events, currentSessionMessageProjections);
	} catch (error) {
		throw new SessionQueryError(
			/* v8 ignore next -- foldSurface throws Error instances */
			`invalid session surface: ${error instanceof Error ? error.message : "unknown error"}`,
			"SESSION_QUERY_INVALID_SURFACE",
			{ cause: error }
		);
	}
	const result = /* @__PURE__ */ new Map();
	for (const seq of folded.nodes) result.set(seq, "current");
	for (const replacement of folded.replacements) for (const seq of replacement.shadowedSeqs) result.set(seq, "shadowed");
	return result;
}
//#endregion
//#region lib/types/filters.js
/** Pure provider-independent predicates for logical sessions and event text. */
/**
* Apply ANDed logical-session filters while preserving input order.
* @param records - detached logical-session records to inspect.
* @param filters - clauses whose list values are ORed within each clause.
* @returns records accepted by every clause.
*/
function filterSessionResults(records, filters = []) {
	const predicates = filters.map(sessionPredicate);
	return records.filter((record) => predicates.every((predicate) => predicate(record)));
}
/**
* Apply ANDed event filters to extracted semantic documents.
* @param documents - semantic documents produced by {@link buildSessionEventSearchDocuments}.
* @param filters - metadata and literal-text predicates.
* @returns documents accepted by every clause, in input order.
*/
function filterSessionEventDocuments(documents, filters = []) {
	const predicates = filters.map(eventPredicate);
	return documents.filter((document) => predicates.every((predicate) => predicate(document)));
}
/**
* Copy and validate logical-session filters before an asynchronous boundary.
* @param filters - caller-owned clauses to materialize.
* @returns detached validated clauses.
*/
function materializeSessionResultFilters(filters) {
	assertArray(filters);
	return filters.map((filter) => {
		switch (filter.kind) {
			case "id": return {
				kind: filter.kind,
				values: copyStrings(filter.kind, filter.values)
			};
			case "cwd": return {
				kind: filter.kind,
				values: copyNullableStrings(filter.kind, filter.values)
			};
			case "created-at": return copyRange(filter.kind, filter);
			case "parent": return {
				kind: filter.kind,
				values: copyNullableStrings(filter.kind, filter.values)
			};
			case "availability": {
				const values = copyStrings(filter.kind, filter.values);
				assertAllowedValues(filter.kind, values, ["live", "persisted"]);
				return {
					kind: filter.kind,
					values
				};
			}
			default: return unknownFilter(filter);
		}
	});
}
/**
* Copy and validate event filters before an asynchronous boundary.
* @param filters - caller-owned clauses to materialize.
* @returns detached validated clauses.
*/
function materializeSessionEventResultFilters(filters) {
	assertArray(filters);
	return filters.map((filter) => {
		switch (filter.kind) {
			case "seq":
			case "time": return copyRange(filter.kind, filter);
			case "type": return {
				kind: filter.kind,
				values: copyStrings(filter.kind, filter.values)
			};
			case "surface": {
				const values = copyStrings(filter.kind, filter.values);
				assertAllowedValues(filter.kind, values, [
					"current",
					"shadowed",
					"log-only"
				]);
				return {
					kind: filter.kind,
					values
				};
			}
			case "text":
				if (typeof filter.text !== "string") throw invalidFilter("text filter text must be a string");
				return {
					kind: filter.kind,
					text: filter.text
				};
			default: return unknownFilter(filter);
		}
	});
}
/**
* Compile a literal case-insensitive, whitespace-flexible semantic-text match.
* @param text - caller-provided literal text.
* @returns Unicode-aware regular expression safe from regex injection.
*/
function compileSessionTextFilter(text) {
	const trimmed = text.trim();
	if (trimmed.length === 0) throw new SessionQueryError("session text filter must contain non-whitespace text", "SESSION_QUERY_INVALID_FILTER");
	const pattern = trimmed.split(/\s+/u).map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s+");
	return new RegExp(pattern, "iu");
}
function sessionPredicate(filter) {
	switch (filter.kind) {
		case "id": return (record) => filter.values.includes(record.header.id);
		case "cwd": return (record) => filter.values.includes(record.header.cwd ?? null);
		case "created-at": {
			const range = validateRange(filter.kind, filter);
			return (record) => matchesRange(record.header.createdAt, range);
		}
		case "parent": return (record) => filter.values.includes(record.header.parentSession ?? null);
		case "availability":
			assertAllowedValues(filter.kind, filter.values, ["live", "persisted"]);
			return (record) => filter.values.some((value) => value === "live" ? record.live : record.persisted);
		default: return unknownFilter(filter);
	}
}
function eventPredicate(filter) {
	switch (filter.kind) {
		case "seq": {
			const range = validateRange(filter.kind, filter);
			return (document) => matchesRange(document.seq, range);
		}
		case "time": {
			const range = validateRange(filter.kind, filter);
			return (document) => matchesRange(document.time, range);
		}
		case "type": return (document) => filter.values.includes(document.type);
		case "surface":
			assertAllowedValues(filter.kind, filter.values, [
				"current",
				"shadowed",
				"log-only"
			]);
			return (document) => filter.values.includes(document.surface);
		case "text": {
			const pattern = compileSessionTextFilter(filter.text);
			return (document) => pattern.test(document.text);
		}
		default: return unknownFilter(filter);
	}
}
function copyStrings(name, values) {
	if (!isRuntimeArray(values) || values.some((value) => typeof value !== "string")) throw invalidFilter(`${name} filter values must be an array of strings`);
	return [...values];
}
function assertArray(value) {
	if (!Array.isArray(value)) throw invalidFilter("filters must be an array");
}
function copyNullableStrings(name, values) {
	if (!isRuntimeArray(values) || values.some((value) => value !== null && typeof value !== "string")) throw invalidFilter(`${name} filter values must be an array of strings or null`);
	return [...values];
}
function copyRange(kind, range) {
	const copy = {
		kind,
		...range.from === void 0 ? {} : { from: range.from },
		...range.to === void 0 ? {} : { to: range.to }
	};
	validateRange(kind, copy);
	return copy;
}
function unknownFilter(filter) {
	const kind = filter.kind;
	throw invalidFilter(`unknown filter kind ${typeof kind === "string" ? `"${kind}"` : "(missing)"}`);
}
function assertAllowedValues(name, values, allowed) {
	for (const value of values) if (!allowed.includes(value)) throw new SessionQueryError(`session ${name} filter contains unknown value "${value}"`, "SESSION_QUERY_INVALID_FILTER");
}
function validateRange(name, range) {
	if (range.from !== void 0 && !Number.isFinite(range.from)) throw invalidRange(name, "from must be finite");
	if (range.to !== void 0 && !Number.isFinite(range.to)) throw invalidRange(name, "to must be finite");
	if (range.from !== void 0 && range.to !== void 0 && range.from > range.to) throw invalidRange(name, "from must be less than or equal to to");
	return range;
}
function matchesRange(value, range) {
	return (range.from === void 0 || value >= range.from) && (range.to === void 0 || value <= range.to);
}
function invalidRange(name, detail) {
	return invalidFilter(`${name} filter ${detail}`);
}
function invalidFilter(detail) {
	return new SessionQueryError(`session ${detail}`, "SESSION_QUERY_INVALID_FILTER");
}
function isRuntimeArray(value) {
	return Array.isArray(value);
}
//#endregion
//#region lib/types/tracing.js
/** One-shot session-lineage and event-relationship tracing helpers. */
/**
* Classify a raw event log with one canonical surface fold.
* @param sessionId - owner of the event log.
* @param events - detached raw event log.
* @returns lightweight records in ascending log order.
*/
function eventRecords(sessionId, events) {
	return analyzeEventLog(sessionId, events).records;
}
/**
* Fold and return the current model surface after validating the whole log.
* @param sessionId - owner used in query diagnostics.
* @param events - detached raw event log from one corpus observation.
* @returns detached current surface events in folded order.
*/
function currentSurfaceEvents(sessionId, events) {
	return analyzeEventLog(sessionId, events).currentSeqs.map((seq) => {
		const event = events[seq];
		/* v8 ignore next 6 -- analyzeEventLog validated contiguous seqs and foldSurface returned only surface-event seqs. */
		if (event === void 0 || event.seq !== seq || !isSurfaceEvent(event)) throw new SessionQueryError(`invalid session surface: current node ${seq} is not a surface event`, "SESSION_QUERY_INVALID_SURFACE");
		return snapshotSessionEvent(event);
	});
}
/**
* Trace one target after one canonical surface fold and whole-log validation.
* @param sessionId - owner of the event log.
* @param events - detached raw event log.
* @param seq - target event seq.
* @returns direct surface replacements and relationships to cited source events.
*/
function traceEvent(sessionId, events, seq) {
	const target = events[seq];
	if (target === void 0 || target.seq !== seq) throw new SessionQueryError(`session "${sessionId}" has no event at seq ${seq}`, "SESSION_QUERY_EVENT_NOT_FOUND");
	const analysis = analyzeEventLog(sessionId, events);
	const replacementChain = [];
	let replacement = analysis.replacedBy.get(seq);
	while (replacement !== void 0) {
		replacementChain.push(replacement);
		replacement = analysis.replacedBy.get(replacement);
	}
	const derivedEventSeqs = [];
	for (const event of events) {
		if (event.seq <= seq) continue;
		if (eventSources(event).includes(seq)) derivedEventSeqs.push(event.seq);
	}
	const targetRecord = analysis.records[seq];
	const replacedBy = analysis.replacedBy.get(seq);
	return {
		target: targetRecord,
		...replacedBy === void 0 ? {} : { replacedBy },
		replacementChain,
		replacedEventSeqs: analysis.replacedEventSeqs.get(seq) ?? [],
		sourceEventSeqs: [...eventSources(target)],
		derivedEventSeqs
	};
}
/**
* Trace one target's known ancestry and recursively known descendants.
* @param records - complete logical corpus from one observation.
* @param sessionId - target session id.
* @returns complete or explicitly partial lineage.
*/
function traceSession(records, sessionId) {
	const byId = new Map(records.map((record) => [record.header.id, record]));
	const target = byId.get(sessionId);
	if (target === void 0) throw new SessionQueryError(`session "${sessionId}" not found`, "SESSION_QUERY_SESSION_NOT_FOUND");
	const ancestors = [];
	const ancestrySeen = new Set([sessionId]);
	let unresolvedParentId;
	let parentId = target.header.parentSession;
	while (parentId !== void 0) {
		if (ancestrySeen.has(parentId)) throw new SessionQueryError(`session lineage contains a cycle at "${parentId}"`, "SESSION_QUERY_INVALID_LINEAGE");
		ancestrySeen.add(parentId);
		const parent = byId.get(parentId);
		if (parent === void 0) {
			unresolvedParentId = parentId;
			break;
		}
		ancestors.push(parent);
		parentId = parent.header.parentSession;
	}
	const childrenByParent = /* @__PURE__ */ new Map();
	for (const record of records) {
		const parent = record.header.parentSession;
		if (parent === void 0) continue;
		const children = childrenByParent.get(parent) ?? [];
		children.push(record);
		childrenByParent.set(parent, children);
	}
	for (const children of childrenByParent.values()) children.sort((a, b) => a.header.createdAt - b.header.createdAt || a.header.id.localeCompare(b.header.id));
	const descendants = buildDescendants(childrenByParent, sessionId);
	const common = {
		target: cloneRecord(target),
		ancestors: ancestors.map(cloneRecord),
		descendants
	};
	if (unresolvedParentId !== void 0) return {
		...common,
		complete: false,
		unresolvedParentId
	};
	return {
		...common,
		complete: true,
		root: cloneRecord(ancestors.at(-1) ?? target)
	};
}
function analyzeEventLog(sessionId, events) {
	let folded;
	try {
		folded = foldSurface(events, currentSessionMessageProjections);
	} catch (error) {
		throw new SessionQueryError(
			/* v8 ignore next -- foldSurface throws Error instances */
			`invalid session surface: ${error instanceof Error ? error.message : "unknown error"}`,
			"SESSION_QUERY_INVALID_SURFACE",
			{ cause: error }
		);
	}
	const current = new Set(folded.nodes);
	const replacedBy = /* @__PURE__ */ new Map();
	const replacedEventSeqs = /* @__PURE__ */ new Map();
	for (const replacement of folded.replacements) {
		const removed = replacement.shadowedSeqs;
		replacedEventSeqs.set(replacement.seq, removed);
		for (const removedSeq of removed) replacedBy.set(removedSeq, replacement.seq);
	}
	return {
		records: events.map((event) => ({
			sessionId,
			seq: event.seq,
			type: event.type,
			time: event.time,
			surface: current.has(event.seq) ? "current" : replacedBy.has(event.seq) ? "shadowed" : "log-only"
		})),
		replacedBy,
		replacedEventSeqs,
		currentSeqs: [...folded.nodes]
	};
}
function eventSources(event) {
	return event.sourceEventSeqs ?? [];
}
function buildDescendants(childrenByParent, sessionId) {
	const descendants = [];
	const stack = [{
		sessionId,
		descendants
	}];
	while (stack.length > 0) {
		const frame = stack.pop();
		const nodes = [];
		for (const child of childrenByParent.get(frame.sessionId) ?? []) {
			const node = {
				session: cloneRecord(child),
				descendants: []
			};
			nodes.push(node);
			frame.descendants.push(node);
		}
		for (let index = nodes.length - 1; index >= 0; index -= 1) {
			const node = nodes[index];
			stack.push({
				sessionId: node.session.header.id,
				descendants: node.descendants
			});
		}
	}
	return descendants;
}
function cloneRecord(record) {
	return {
		...record,
		header: structuredClone(record.header)
	};
}
//#endregion
//#region lib/types/cursor.js
/** Opaque cursor identity for session-search pagination. */
/**
* Brand an encoded provider cursor for the public search contract.
* @param value - opaque encoded cursor value.
* @returns the same runtime string with session-search cursor identity.
*/
function SessionSearchCursor(value) {
	return value;
}
//#endregion
//#region lib/types/index.js
/**
* Service Definition for combined session-history reads, traces, filters, and full-text search.
*
* @module @deepseek-ai/dsh-session-query
*/
/**
* Unified live-preferred session query service.
*
* Exact reads, filters, and traces are backend-independent concrete behavior.
* A backend implements full-text observation, reconciliation, ranking, cursor
* generations, and query execution on the same `ctx.sessionQuery` service.
*/
var SessionQueryEngine = class extends Service {
	static inject = ["sessions"];
	_readWindowMax;
	_corpus;
	_observations;
	constructor(ctx, config = {}) {
		super(ctx, "sessionQuery");
		this._readWindowMax = config.readWindowMax ?? 50;
		if (!Number.isInteger(this._readWindowMax) || this._readWindowMax < 0) throw new SessionQueryError("session-query: readWindowMax must be a non-negative integer", "SESSION_QUERY_INVALID_CONFIG");
		const persistedReadConcurrency = config.persistedReadConcurrency ?? 4;
		if (!Number.isSafeInteger(persistedReadConcurrency) || persistedReadConcurrency < 1) throw new SessionQueryError("session-query: persistedReadConcurrency must be a positive safe integer", "SESSION_QUERY_INVALID_CONFIG");
		const preparedSessionCacheSize = config.preparedSessionCacheSize ?? 5;
		if (!Number.isSafeInteger(preparedSessionCacheSize) || preparedSessionCacheSize < 1) throw new SessionQueryError("session-query: preparedSessionCacheSize must be a positive safe integer", "SESSION_QUERY_INVALID_CONFIG");
		this._corpus = new SessionCorpus(ctx, persistedReadConcurrency);
		this._observations = new SessionObservationReader(ctx, preparedSessionCacheSize);
	}
	/**
	* Observe one exact live or prepared Session without a persistence listing preflight.
	* @param sessionId - logical Session identity.
	* @param options - cancellation and projection selection for this read.
	* @returns a caller-owned observation lease.
	*/
	observeSession(sessionId, options = {}) {
		return this._observations.read(sessionId, options);
	}
	/** Read only the guarded source revision; never prepares or reads a cold event log. */
	observeSessionVersion(sessionId, previous, signal) {
		return this._observations.version(sessionId, previous, signal);
	}
	/**
	* List the complete logical corpus using live-preferred records.
	* @param signal - optional cancellation for persistence listing.
	* @returns deterministic newest-first cloned session records.
	*/
	listSessions(signal) {
		return this._corpus.listSessions(signal);
	}
	/**
	* Read and replay-validate one complete logical session log without making it live.
	* @param sessionId - live or persisted session id to read.
	* @returns cloned header and complete raw event log from one observation.
	* @throws when persistence, header compatibility, or replay validation fails.
	*/
	async readSession(sessionId) {
		const loaded = await this._corpus.load(sessionId);
		Session.create(sessionId, loaded.events, loaded.header, loaded.inheritedEventCount, currentSessionMessageProjections);
		return {
			session: structuredClone(loaded.header),
			inheritedEventCount: loaded.inheritedEventCount,
			events: loaded.events.map(snapshotSessionEvent)
		};
	}
	/**
	* Filter the complete logical corpus with provider-independent predicates.
	* @param filters - ANDed session metadata and availability clauses.
	* @param signal - optional cancellation for persistence listing.
	* @returns matching cloned records in deterministic newest-first order.
	*/
	async filterSessions(filters, signal) {
		const ownedFilters = materializeSessionResultFilters(filters);
		return this._filterSessions(ownedFilters, signal);
	}
	/**
	* Fold the latest log-backed title from one live-preferred logical session.
	* @param sessionId - live or persisted session id to read.
	* @param signal - optional cancellation for source resolution and title folding.
	* @returns latest title snapshot, or `undefined` when the log has no title event.
	*/
	async readTitle(sessionId, signal) {
		const access = this._corpus.captureAccess(signal);
		try {
			const result = (await this._readTitleSnapshots([sessionId], signal, access))[0];
			if (result.status === "rejected") throw result.reason;
			return result.value.title;
		} finally {
			access.assertCurrent();
		}
	}
	/**
	* Fold the latest title and return its source header from one corpus observation.
	* @param sessionId - live or persisted session id to read.
	* @param signal - optional cancellation for source resolution and title folding.
	* @returns cloned source header and optional latest title snapshot.
	*/
	async readTitleSnapshot(sessionId, signal) {
		const access = this._corpus.captureAccess(signal);
		try {
			const result = (await this._readTitleSnapshots([sessionId], signal, access))[0];
			if (result.status === "rejected") throw result.reason;
			return result.value;
		} finally {
			access.assertCurrent();
		}
	}
	/**
	* Fold titles for unique sessions from one cancellable corpus observation.
	*
	* Results preserve first-occurrence input order. Operational failures stay
	* isolated per session, while cancellation rejects the complete operation.
	* @param sessionIds - live or persisted session ids to observe.
	* @param signal - optional cancellation shared by all source reads.
	* @returns one fulfilled or rejected result per unique requested id.
	*/
	async readTitleSnapshots(sessionIds, signal) {
		const access = this._corpus.captureAccess(signal);
		try {
			return await this._readTitleSnapshots(sessionIds, signal, access);
		} finally {
			access.assertCurrent();
		}
	}
	_readTitleSnapshots(sessionIds, signal, access) {
		return this._corpus.projectMany(sessionIds, (source) => {
			const title = foldSessionTitle(source.events);
			return {
				session: structuredClone(source.header),
				...title === void 0 ? {} : { title }
			};
		}, signal, access);
	}
	/**
	* List lightweight raw-log event records for one logical session.
	* @param sessionId - live-preferred session id to read.
	* @returns event records in ascending seq order.
	*/
	async listEvents(sessionId) {
		return eventRecords(sessionId, (await this._corpus.load(sessionId)).events);
	}
	/**
	* Scan first-party semantic event documents with provider-independent filters.
	* @param sessionId - live-preferred session id to scan.
	* @param filters - ANDed metadata and literal-text predicates.
	* @returns matching semantic documents in ascending seq order.
	*/
	async filterEvents(sessionId, filters) {
		const ownedFilters = materializeSessionEventResultFilters(filters);
		return this._filterEvents(sessionId, ownedFilters);
	}
	async _filterSessions(filters, signal) {
		return filterSessionResults(await this._corpus.listSessions(signal), filters);
	}
	async _filterEvents(sessionId, filters) {
		return filterSessionEventDocuments(buildSessionEventSearchDocuments(sessionId, (await this._corpus.load(sessionId)).events), filters);
	}
	/**
	* Read one session's complete current model surface from one corpus observation.
	* @param sessionId - live-preferred session id to read.
	* @returns cloned header, current surface, and the last sequence number included in the raw-log capture.
	* @throws when source resolution fails or the session surface is invalid.
	*/
	async readSurface(sessionId) {
		const loaded = await this._corpus.load(sessionId);
		return {
			session: structuredClone(loaded.header),
			inheritedEventCount: loaded.inheritedEventCount,
			capturedThroughSeq: loaded.events.at(-1)?.seq ?? null,
			events: currentSurfaceEvents(sessionId, loaded.events)
		};
	}
	/**
	* Trace known ancestry and descendants from one corpus observation.
	* @param sessionId - logical session id to trace.
	* @param signal - optional cancellation for persistence listing.
	* @returns a complete lineage or the first parent that could not be resolved.
	* @throws when corpus resolution fails, the target is absent, or its known ancestry cycles.
	*/
	async traceSession(sessionId, signal) {
		const records = await this._corpus.listSessions(signal);
		signal?.throwIfAborted();
		return traceSession(records, sessionId);
	}
	/**
	* Trace one event's direct positional replacements and cited source events.
	* @param request - target session id and event seq.
	* @param signal - optional cancellation for persisted source resolution.
	* @returns source header, direct links, and the target's positional replacement chain.
	* @throws when source resolution fails, the target is absent, or surface/source-event validation fails.
	*/
	async traceEvent(request, signal) {
		const loaded = await this._corpus.load(request.sessionId, signal);
		signal?.throwIfAborted();
		return {
			session: loaded.header,
			...traceEvent(request.sessionId, loaded.events, request.seq)
		};
	}
	/**
	* Read one full event plus a bounded raw-log context window.
	* @param request - target session/seq and context sizes.
	* @param signal - optional cancellation for persisted source resolution.
	* @returns cloned target and neighboring events.
	*/
	async readEvent(request, signal) {
		const before = this._readWindow("before", request.before);
		const after = this._readWindow("after", request.after);
		const sessionId = request.sessionId;
		const seq = request.seq;
		return this._readEvent(sessionId, seq, before, after, signal);
	}
	async _readEvent(sessionId, seq, before, after, signal) {
		const loaded = await this._corpus.load(sessionId, signal);
		signal?.throwIfAborted();
		const target = loaded.events[seq];
		if (target === void 0 || target.seq !== seq) throw new SessionQueryError(`session "${sessionId}" has no event at seq ${seq}`, "SESSION_QUERY_EVENT_NOT_FOUND");
		const startSeq = SessionSeq(Math.max(0, seq - before));
		const endSeq = SessionSeq(Math.min(loaded.events.length - 1, seq + after));
		const targetSnapshot = snapshotSessionEvent(target);
		const events = loaded.events.slice(startSeq, endSeq + 1).map((event) => event === target ? targetSnapshot : snapshotSessionEvent(event));
		return {
			session: structuredClone(loaded.header),
			inheritedEventCount: loaded.inheritedEventCount,
			target: targetSnapshot,
			events,
			startSeq,
			endSeq
		};
	}
	_readWindow(name, value) {
		if (value === void 0) return 0;
		if (!Number.isInteger(value) || value < 0 || value > this._readWindowMax) throw new SessionQueryError(`${name} must be an integer between 0 and ${this._readWindowMax}`, "SESSION_QUERY_INVALID_WINDOW");
		return value;
	}
};
//#endregion
export { SESSION_QUERY_DEFAULT_PERSISTED_INSPECT_CONCURRENCY, SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE, SESSION_QUERY_READ_WINDOW_MAX, SessionAccessScope, SessionQueryEngine, SessionQueryEngine as default, SessionQueryError, SessionSearchCursor, assertSessionHeadersCompatible, buildSessionEventRecords, buildSessionEventSearchDocuments, compileSessionTextFilter, extractSessionEventText, filterSessionEventDocuments, filterSessionResults, materializeSessionEventResultFilters, materializeSessionResultFilters, readColdSessionLog };
