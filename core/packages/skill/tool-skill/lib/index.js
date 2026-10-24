import { createHash } from "node:crypto";
import z from "@deepseek-ai/schemastery";
import { z as z$1 } from "zod";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import "@deepseek-ai/cordis";
import { escapeText, isModelInvocable, isSkillName, isSkillRevision, isUserInvocable, renderSkillContent } from "@deepseek-ai/dsh-skill";
//#region ../../util/brand/src/index.ts
/**
* Apply a compile-time number brand without changing the value.
* @param value - number admitted by the domain that owns the target brand.
* @returns the same number with the requested compile-time brand.
*/
function brandNumber(value) {
	return value;
}
//#endregion
//#region ../../core/session/src/types.ts
/**
* Admit a numeric value as an existing Session event position.
* @param value - non-negative safe integer admitted by the owning log operation.
* @returns the same number with the Session-sequence brand.
*/
function SessionSeq(value) {
	if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) throw new TypeError(`SessionSeq must be a non-negative safe integer, got ${String(value)}`);
	return brandNumber(value);
}
//#endregion
//#region lib/types/index.js
/**
* Durable session skill catalog and model-facing `skill` loader tool.
*
* @module @deepseek-ai/dsh-tool-skill
*/
const name = "tool-skill";
const inject = [
	"agents",
	"tools",
	"skills",
	"sessionProjections"
];
const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500;
/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(skills, descriptionMaxLength) {
	return skills.map((skill) => ({
		name: skill.name,
		description: catalogDescription(skill.description, descriptionMaxLength),
		...skill.revision === void 0 ? {} : {
			revision: skill.revision,
			provider: skill.provider,
			source: skill.source,
			...skill.path === void 0 ? {} : { path: skill.path }
		}
	}));
}
/** Minimal resume state; message bodies remain owned by the Session surface. */
const skillSnapshotStateSchema = z$1.object({
	latest: z$1.record(z$1.string(), z$1.object({
		seq: z$1.number().int().nonnegative(),
		source: z$1.custom(invocationSource)
	})),
	messageSeqs: z$1.record(z$1.string(), z$1.number().int().nonnegative()),
	catalogPublished: z$1.boolean()
});
/** Validate and default the model-facing skill catalog configuration. */
const Config = z.object({ catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH) });
/**
* Register the model-facing skill loader and its visibility-matched
* durable session catalog. The catalog is emitted only when the calling agent
* resolves this plugin's exact tool registration; a restriction or scoped
* same-name shadow therefore removes both the schema and its call guidance.
*/
function apply(ctx, config = {}) {
	const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH;
	assertPositiveInteger("catalogDescriptionMaxLength", catalogDescriptionMaxLength, 3);
	ctx.sessionProjections.register({
		key: "skillSnapshots",
		stateVersion: 1,
		stateSchema: skillSnapshotStateSchema,
		init: () => ({
			latest: {},
			messageSeqs: {},
			catalogPublished: false
		}),
		apply: (state, event) => {
			if (event.type !== "user/message") return state;
			const source = event.data.source;
			const catalog = source.kind === "skill-catalog" && readCatalogEntries(source) !== void 0;
			const invocation = invocationSource(source);
			if (!catalog && !invocation) return state;
			return {
				latest: invocation ? {
					...state.latest,
					[source.name]: {
						seq: event.seq,
						source
					}
				} : state.latest,
				messageSeqs: {
					...state.messageSeqs,
					[event.data.id]: event.seq
				},
				catalogPublished: state.catalogPublished || catalog
			};
		}
	});
	const pending = /* @__PURE__ */ new WeakMap();
	ctx.on("agent/pre-step", async ({ agent, turn, step }, next) => {
		const decision = await next();
		pending.delete(agent);
		if (decision.kind === "enter") pending.set(agent, {
			turn,
			step,
			messages: decision.messages.filter((message) => message.source.kind === "skill-catalog" || invocationSource(message.source))
		});
		return decision;
	});
	const skillTool = defineTool({
		name: "skill",
		description: "Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.",
		parameters: { name: {
			type: "string",
			required: true,
			description: "The exact skill name from the available skills list."
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					name: {
						type: "string",
						required: true
					},
					provider: {
						type: "string",
						required: true
					},
					resourceBase: { oneOf: [
						{
							type: "object",
							additionalProperties: false,
							properties: {
								kind: {
									type: "string",
									required: true,
									const: "directory"
								},
								path: {
									type: "string",
									required: true
								}
							}
						},
						{
							type: "object",
							additionalProperties: false,
							properties: {
								kind: {
									type: "string",
									required: true,
									const: "url"
								},
								url: {
									type: "string",
									required: true
								}
							}
						},
						{
							type: "object",
							additionalProperties: false,
							properties: {
								kind: {
									type: "string",
									required: true,
									const: "opaque"
								},
								description: {
									type: "string",
									required: true
								}
							}
						}
					] },
					content: {
						type: "string",
						required: true
					},
					revision: {
						type: "object",
						additionalProperties: false,
						properties: {
							bodySha256: {
								type: "string",
								required: true
							},
							referenceSetSha256: {
								type: "string",
								required: true
							},
							buildId: {
								type: "string",
								required: true
							},
							interfaceVersion: {
								type: "string",
								required: true
							}
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: value.revision === void 0 ? renderSkillContent(value) : `Loaded product skill "${value.name}" (${revisionLabel(value.revision)}). Its instructions follow in a separate skill snapshot; this result records the load, not a new authorization.`
			}]
		},
		async execute(args, exec) {
			if (!isSkillName(args.name)) throw new Error(`invalid skill name "${args.name}"`);
			const lookup = {
				cwd: exec.agent?.session.header.cwd,
				signal: exec.signal,
				scope: exec.agent
			};
			const summary = (await ctx.skills.list(lookup)).find((skill) => skill.name === args.name);
			if (!summary) throw new Error(`skill "${args.name}" is unknown or no longer available`);
			if (!isModelInvocable(summary)) throw new Error(`skill "${args.name}" is not available for model invocation`);
			const skill = await ctx.skills.get(args.name, lookup);
			if (!skill) throw new Error(`skill "${args.name}" is unknown or no longer available`);
			if (!isModelInvocable(skill)) throw new Error(`skill "${args.name}" is not available for model invocation`);
			if (skill.revision !== void 0) exec.deferContext(skillContext(skill, "tool"));
			return {
				name: skill.name,
				...skill.revision === void 0 ? {} : { revision: skill.revision },
				provider: skill.provider,
				...skill.resourceBase !== void 0 ? { resourceBase: { ...skill.resourceBase } } : {},
				content: skill.content
			};
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `Load skill ${args.name}`,
				kind: "read",
				rawInput: args.name
			};
		}
	});
	ctx.tools.register(skillTool);
	ctx.on("agent/pre-step", async ({ agent, messages, signal }, next) => {
		const decision = await next();
		if (decision.kind === "reject") return decision;
		const names = invokedSkillNames(messages);
		if (names.length === 0) return decision;
		signal.throwIfAborted();
		const lookup = {
			cwd: agent.session.header.cwd,
			signal,
			scope: agent
		};
		const injections = [];
		for (const name of names) {
			const skill = await ctx.skills.get(name, lookup);
			signal.throwIfAborted();
			if (skill === void 0 || !isUserInvocable(skill)) continue;
			injections.push(skillContext(skill, "user"));
		}
		if (injections.length === 0) return decision;
		return {
			...decision,
			messages: [...decision.messages, ...injections]
		};
	});
	ctx.on("agent/request", async ({ agent, turn, step, signal }, next) => {
		const request = await next();
		signal.throwIfAborted();
		const admitted = pending.get(agent);
		if (admitted !== void 0 && (admitted.turn !== turn || admitted.step !== step)) pending.delete(agent);
		const state = ctx.sessionProjections.stateOf(agent.session, "skillSnapshots");
		const uncommitted = admitted?.turn === turn && admitted.step === step ? admitted.messages.filter((message) => state.messageSeqs[message.id] === void 0) : [];
		if (uncommitted.length === 0) pending.delete(agent);
		await reconcileSkills(ctx, agent, signal, uncommitted, ctx.tools.get(skillTool.name, agent) === skillTool);
		const history = catalogHistory(ctx, agent);
		if (history.published && catalogMessage(uncommitted) === void 0) {
			const snapshot = ctx.tools.get(skillTool.name, agent) === skillTool ? await ctx.skills.snapshot({
				cwd: agent.session.header.cwd,
				signal,
				scope: agent
			}) : {
				skills: [],
				complete: true
			};
			signal.throwIfAborted();
			if (snapshot.complete) {
				const entries = catalogSourceEntries(snapshot.skills.filter(isModelInvocable), catalogDescriptionMaxLength);
				if (history.visibleDigest !== digestCatalogEntries(entries)) agent.session.append("user/message", renderCatalogUpdate(entries), { surfaceOp: "append" });
			}
		}
		return request;
	});
	ctx.on("agent/pre-step", async ({ agent, signal }, next) => {
		const decision = await next();
		if (decision.kind === "reject") return decision;
		signal.throwIfAborted();
		const snapshot = ctx.tools.get(skillTool.name, agent) === skillTool ? await ctx.skills.snapshot({
			cwd: agent.session.header.cwd,
			signal,
			scope: agent
		}) : {
			skills: [],
			complete: true
		};
		signal.throwIfAborted();
		if (!snapshot.complete) return decision;
		const skills = snapshot.skills.filter(isModelInvocable);
		const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength);
		const digest = digestCatalogEntries(entries);
		const history = catalogHistory(ctx, agent);
		const existing = catalogMessage(decision.messages);
		if (history.visibleDigest === digest) return existing === void 0 ? decision : {
			...decision,
			messages: decision.messages.filter((message) => message.id !== existing.message.id)
		};
		if (existing !== void 0 && digestCatalogEntries(existing.entries) === digest) return decision;
		if (!history.published && skills.length === 0) return existing === void 0 ? decision : {
			...decision,
			messages: decision.messages.filter((message) => message.id !== existing.message.id)
		};
		const catalog = history.published ? renderCatalogUpdate(entries) : renderCatalogMessage(entries);
		return {
			...decision,
			messages: existing === void 0 ? [...decision.messages, catalog] : decision.messages.map((message) => message.id === existing.message.id ? catalog : message)
		};
	});
}
function isSkillSource(value) {
	return typeof value === "string" && value.length > 0;
}
/** Shape checks accept old records; only a current provider can attest revision. */
function invocationSource(source) {
	if (typeof source !== "object" || source === null) return false;
	const value = source;
	if (value.kind !== "skill-invocation" || value.form !== "instructions" || typeof value.name !== "string" || !isSkillName(value.name)) return false;
	if (value.snapshot === void 0) return true;
	if (typeof value.snapshot !== "object" || value.snapshot === null) return false;
	const snapshot = value.snapshot;
	return isSkillRevision(snapshot.revision) && typeof snapshot.provider === "string" && isSkillSource(snapshot.source) && (snapshot.path === void 0 || typeof snapshot.path === "string") && (snapshot.trigger === "user" || snapshot.trigger === "tool");
}
function revisionLabel(revision) {
	return `body ${revision.bodySha256}, refs ${revision.referenceSetSha256}, build ${revision.buildId}, interface ${revision.interfaceVersion}`;
}
function skillContext(skill, trigger) {
	const source = {
		kind: "skill-invocation",
		name: skill.name,
		form: "instructions",
		...skill.revision === void 0 ? {} : { snapshot: {
			revision: skill.revision,
			provider: skill.provider,
			source: skill.source,
			trigger,
			...skill.path === void 0 ? {} : { path: skill.path },
			...skill.resourceBase === void 0 ? {} : { resourceBase: skill.resourceBase }
		} }
	};
	return createUserMessage({
		content: [{
			type: "text",
			text: skill.revision === void 0 ? renderSkillContent(skill) : [`Current product skill snapshot (${revisionLabel(skill.revision)}). Earlier tool results and summaries are historical context, not the current skill contract. This snapshot grants no task authorization.`, renderSkillContent(skill)].join("\n")
		}],
		source
	});
}
function retiredContext(message, available) {
	return createUserMessage({
		content: [{
			type: "text",
			text: available ? "Historical product skill snapshot; use the current skill snapshot. Original messages and authorization remain in the session history." : "Historical product skill snapshot; no trusted current product skill is available in this agent scope. This historical body is not an active skill contract. Original messages and authorization remain in the session history."
		}],
		source: message.source
	});
}
function sameContext(left, right) {
	return JSON.stringify([left.source, left.content]) === JSON.stringify([right.source, right.content]);
}
async function reconcileSkills(ctx, agent, signal, uncommitted, toolVisible) {
	const state = ctx.sessionProjections.stateOf(agent.session, "skillSnapshots");
	const groups = new Map(Object.entries(state.latest).map(([name, latest]) => [name, {
		latest,
		visible: []
	}]));
	for (const message of agent.session.deriveMessages()) {
		if (message.role !== "user" || !invocationSource(message.source)) continue;
		const group = groups.get(message.source.name);
		const seq = state.messageSeqs[message.id];
		if (group !== void 0 && seq !== void 0) group.visible.push({
			seq: SessionSeq(seq),
			data: message
		});
	}
	const incoming = uncommitted.filter((message) => invocationSource(message.source));
	const names = new Set([...groups.keys(), ...incoming.map((message) => message.source.name)]);
	const replacements = [];
	const additions = [];
	for (const name of names) {
		const group = groups.get(name);
		const pending = incoming.findLast((message) => message.source.name === name);
		const source = pending?.source ?? group?.latest.source;
		const skill = await ctx.skills.get(name, {
			cwd: agent.session.header.cwd,
			signal,
			scope: agent
		});
		signal.throwIfAborted();
		const current = skill?.revision !== void 0 && (source.snapshot?.trigger === "tool" ? toolVisible && isModelInvocable(skill) : isUserInvocable(skill)) ? skillContext(skill, source.snapshot?.trigger ?? "user") : void 0;
		if (pending !== void 0 && pending.source.snapshot !== void 0 && (current === void 0 || !sameContext(pending, current))) throw new Error(`product skill "${name}" changed after step admission; start a new step to reload its current snapshot`);
		if (group === void 0) continue;
		const proven = group.visible.filter((event) => event.data.source.snapshot !== void 0);
		const anchor = pending === void 0 ? proven.at(-1) : void 0;
		for (const event of proven) {
			const message = event === anchor && current !== void 0 ? current : retiredContext(event.data, current !== void 0);
			if (!sameContext(event.data, message)) replacements.push({
				event,
				message
			});
		}
		if (current !== void 0 && pending === void 0 && anchor === void 0) additions.push({
			message: current,
			source: SessionSeq(group.latest.seq)
		});
	}
	signal.throwIfAborted();
	for (const { event, message } of replacements) agent.session.append("user/message", message, {
		surfaceOp: {
			op: "replace",
			startSeq: event.seq,
			endSeq: event.seq
		},
		sourceEventSeqs: [event.seq]
	});
	for (const { message, source } of additions) agent.session.append("user/message", message, {
		surfaceOp: "append",
		sourceEventSeqs: [source]
	});
}
function renderCatalogMessage(entries) {
	return createUserMessage({
		content: [{
			type: "text",
			text: [
				"<system-reminder>",
				"A skill is a reusable set of task-specific instructions. The following skills are available in this session:",
				"",
				"<available_skills>",
				...renderCatalogEntries(entries),
				"</available_skills>",
				"",
				"If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
				"A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.",
				"</system-reminder>"
			].join("\n")
		}],
		source: {
			kind: "skill-catalog",
			form: "catalog",
			entries
		}
	});
}
function renderCatalogUpdate(entries) {
	const availability = entries.length === 0 ? ["No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.", "A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it."] : ["Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.", "A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill."];
	return createUserMessage({
		content: [{
			type: "text",
			text: [
				"<system-reminder>",
				"The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:",
				"",
				"<available_skills>",
				...renderCatalogEntries(entries),
				"</available_skills>",
				"",
				...availability,
				"</system-reminder>"
			].join("\n")
		}],
		source: {
			kind: "skill-catalog",
			form: "catalog",
			update: true,
			entries
		}
	});
}
/**
* Model-facing catalog lines, projected from the same entries the source records.
* The pseudo-XML escaping belongs to this frame, not to the published fact, so it
* is applied here and never stored. Names are `isSkillName`-validated and carry
* no escapable character.
*/
function renderCatalogEntries(entries) {
	return entries.map((entry) => `- \`${entry.name}\`: ${escapeText(entry.description)}${entry.revision === void 0 ? "" : ` [${escapeText(revisionLabel(entry.revision))}]`}`);
}
/**
* Catalog identity over the durable entry list rather than the rendered prose.
* The entries are what changes; the surrounding `<system-reminder>` framing is
* written for the model and must not decide whether a republish is needed.
*/
function digestCatalogEntries(entries) {
	const canonical = entries.map((entry) => JSON.stringify([
		entry.name,
		entry.description,
		...entry.revision === void 0 ? [] : [
			entry.provider,
			entry.source,
			entry.path,
			entry.revision
		]
	])).join("\n");
	return createHash("sha256").update(canonical).digest("hex");
}
/**
* Entries of one durable catalog message, or undefined when the record is not a
* usable catalog.
*
* `agent.session.snapshotEvents()` may contain a resumed, forked, or externally written seed,
* and seed validation only guarantees a source object with a non-empty `kind`;
* no per-kind field is checked there. An unreadable record is therefore treated
* as "not this plugin's catalog" — the posture the replaced content digest had —
* rather than throwing inside the step listener, which would fail every
* subsequent turn of that session.
*/
function readCatalogEntries(source) {
	const entries = source.entries;
	if (!Array.isArray(entries)) return void 0;
	const readable = [];
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) return void 0;
		const { name, description } = entry;
		if (typeof name !== "string" || name === "" || typeof description !== "string") return void 0;
		const identity = entry;
		if (identity.revision !== void 0) {
			if (!isSkillRevision(identity.revision) || typeof identity.provider !== "string" || !isSkillSource(identity.source) || identity.path !== void 0 && typeof identity.path !== "string") return void 0;
			readable.push({
				name,
				description,
				revision: identity.revision,
				provider: identity.provider,
				source: identity.source,
				...identity.path === void 0 ? {} : { path: identity.path }
			});
		} else readable.push({
			name,
			description
		});
	}
	return readable;
}
function catalogHistory(ctx, agent) {
	const state = ctx.sessionProjections.stateOf(agent.session, "skillSnapshots");
	for (const message of agent.session.deriveMessages().toReversed()) {
		if (message.role !== "user" || message.source.kind !== "skill-catalog") continue;
		const entries = readCatalogEntries(message.source);
		if (entries !== void 0) return {
			visibleDigest: digestCatalogEntries(entries),
			published: state.catalogPublished
		};
	}
	return { published: state.catalogPublished };
}
function catalogMessage(messages) {
	for (const message of messages) {
		if (message.source.kind !== "skill-catalog") continue;
		const entries = readCatalogEntries(message.source);
		if (entries !== void 0) return {
			message,
			entries
		};
	}
}
function catalogDescription(value, maxLength) {
	const normalized = value.replaceAll(/\s+/g, " ").trim();
	return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`;
}
function assertPositiveInteger(name, value, minimum = 1) {
	if (!Number.isInteger(value) || value < minimum) throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`);
}
/**
* A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
* in the text — the same word-boundary shape the transcript chip decoration
* uses, so a gesture reads as one wherever it sits in the sentence. A second
* `/` or any non-boundary character breaks the match, which keeps file paths
* (`/usr/bin`) and fractions (`5/8`) out.
*/
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g;
/**
* `/name` gesture tokens from the claimed user messages, deduplicated in
* first-seen order. Every text block of direct user input is scanned; no
* other source can forge a gesture.
* @param messages - the step's claimed batch.
* @returns candidate skill names, unvalidated against the registry.
*/
function invokedSkillNames(messages) {
	const names = [];
	for (const message of messages) {
		if (message.source.kind !== "user") continue;
		for (const block of message.content) {
			if (block.type !== "text") continue;
			for (const match of block.text.matchAll(SKILL_GESTURE)) {
				const name = match[2];
				if (name !== void 0 && !names.includes(name)) names.push(name);
			}
		}
	}
	return names;
}
//#endregion
export { Config, apply, inject, name };
