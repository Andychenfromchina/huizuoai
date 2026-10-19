import { SessionFormatError, SessionFormatUnsupportedMigrationError, isSessionFormatJsonObject, sessionFormatCount } from "@deepseek-ai/dsh-session-format";
import { assertReleasedV4Header, releasedV4SessionFormatCodec, releasedV4SessionFormatCodec as releasedV4SessionFormatCodec$1, restoreReleasedV4Artifact } from "@deepseek-ai/dsh-session-format-v3-to-v4";
//#region lib/types/source-event-types.js
/** Fixed V4 source vocabulary from the pinned PR09 source; future required events are refused. */
const SOURCE_V4_EVENT_TYPES = new Set([
	"agent-preset/selected",
	"agent/inbox/spliced",
	"approval/asked",
	"approval/decided",
	"approval/policy",
	"assistant/attempt",
	"assistant/message",
	"command/done",
	"command/run",
	"compaction/end",
	"compaction/prune",
	"compaction/start",
	"compaction/summary",
	"deliverables/presented",
	"developer/message",
	"feedback/message-delete",
	"feedback/message-put",
	"feedback/record",
	"goal/change",
	"hook/invoked",
	"hook/result",
	"image/offload",
	"llm/retry",
	"llm/retry-started",
	"model/selection",
	"permission/preset",
	"plan/mode",
	"request/context",
	"request/header",
	"sandbox/mode",
	"schedule/change",
	"session-log-deepseek/delivery-accepted",
	"session/end-seed",
	"session/title",
	"session/title-llm-request",
	"step/end",
	"step/start",
	"subagent/catalog",
	"subagent/descriptor",
	"subagent/model-selection-policy",
	"system/message",
	"team/member",
	"team/message/delivered",
	"team/message/queued",
	"team/task",
	"todo/write",
	"tool-workflow/agent-end",
	"tool-workflow/agent-start",
	"tool-workflow/run-end",
	"tool-workflow/run-start",
	"tool/call",
	"tool/ptc-dispatch",
	"tool/ptc-dispatch-start",
	"tool/result",
	"turn/end",
	"turn/start",
	"user/message",
	"web/deepseek-search-llm-request",
	"workspace/changes"
]);
//#endregion
//#region lib/types/index.js
/** V4→V5 owner-header successor; no event coordinate or payload rewriting. */
/** Reuse unchanged physical framing and header fields, with an explicit adjacent version. */
function asV4(header) {
	if (!isSessionFormatJsonObject(header) || header["version"] !== 5) throw new SessionFormatError("expected format v5 header");
	return {
		...header,
		version: 4
	};
}
/** Validate V5 ownership and metadata without inferring any missing account owner. */
function assertReleasedV5Header(header) {
	assertReleasedV4Header(asV4(header));
}
/** V5 uses the existing compact-row framing and immutable-generation encoder. */
const releasedV5SessionFormatCodec = Object.freeze({
	version: 5,
	decodeHeader(value) {
		return {
			...releasedV4SessionFormatCodec$1.decodeHeader(asV4(value)),
			version: 5
		};
	},
	createDecoder(value, recovery) {
		const decoder = releasedV4SessionFormatCodec$1.createDecoder(asV4(value), recovery);
		return {
			...decoder,
			header: {
				...decoder.header,
				version: 5
			}
		};
	},
	encodeHeader(header, inheritedEventCount) {
		assertReleasedV5Header(header);
		return {
			...releasedV4SessionFormatCodec$1.encodeHeader(asV4(header), inheritedEventCount),
			version: 5
		};
	},
	encodeEvent: releasedV4SessionFormatCodec$1.encodeEvent
});
const deliveryType = "session-log-deepseek/delivery-accepted";
/** Validate a generation's active watermark before it becomes historical. */
function activeDeliveryId(event, currentVersion) {
	if (event.type !== deliveryType) return void 0;
	const data = event.data;
	if (!isSessionFormatJsonObject(data)) throw new SessionFormatError("delivery-accepted data must be an object");
	if (sessionFormatCount(data["sessionFormatVersion"] === void 0 ? 0 : data["sessionFormatVersion"], "delivery sessionFormatVersion") !== currentVersion) return void 0;
	if (sessionFormatCount(data["throughSeq"], "delivery throughSeq") >= event.seq) throw new SessionFormatError("delivery throughSeq must precede its marker");
	const id = data["sessionId"];
	if (typeof id !== "string" || id.length === 0) throw new SessionFormatError("delivery requires a nonempty Session id");
	return id;
}
/**
* Restore unchanged V4 relationships; delivery watermarks remain generation-scoped.
* @param artifact - detached complete V5 artifact.
* @param knownEventTypes - installed vocabulary, including ignorable local diagnostics.
* @returns validated artifact; prior-generation delivery watermarks are never relabelled.
*/
function restoreReleasedV5Artifact(artifact, knownEventTypes) {
	assertReleasedV5Header(artifact.header);
	for (const event of artifact.events) {
		if (event.type !== deliveryType || !knownEventTypes.has(deliveryType)) continue;
		const id = activeDeliveryId(event, 5);
		if (id !== void 0 && !(artifact.header.parentSession !== void 0 && event.seq < artifact.inheritedEventCount) && id !== artifact.header.id) throw new SessionFormatError("current-generation delivery marker names the wrong Session");
	}
	const events = artifact.events.map((event) => {
		if (event.type !== deliveryType || !knownEventTypes.has(deliveryType) || !isSessionFormatJsonObject(event.data)) return event;
		return {
			...event,
			data: {
				...event.data,
				sessionFormatVersion: 0
			}
		};
	});
	const restored = restoreReleasedV4Artifact({
		...artifact,
		header: asV4(artifact.header),
		events
	}, knownEventTypes);
	return {
		...restored,
		header: artifact.header,
		events: restored.events.map((event, index) => event.type === deliveryType ? artifact.events[index] : event)
	};
}
/** Identity event conversion with per-artifact counters and exact inherited cut. */
const sessionFormatV4ToV5 = Object.freeze({
	name: "session-format-v4-to-v5",
	fromVersion: 4,
	toVersion: 5,
	migrateHeader(header) {
		assertReleasedV4Header(header);
		return {
			...header,
			version: 5
		};
	},
	validateTargetHeader: assertReleasedV5Header,
	createStage(input) {
		let count = 0;
		let lastInheritedMarker;
		let foreignDeliverySeq;
		const transformEvent = (event, context) => {
			if (event.seq !== count++) throw new SessionFormatError("v4-to-v5 requires dense source events");
			if (!SOURCE_V4_EVENT_TYPES.has(event.type) && event["ignorable"] !== true) throw new SessionFormatUnsupportedMigrationError("v4-to-v5 unknown required event: " + event.type);
			const deliveryId = activeDeliveryId(event, 4);
			if (event.type === deliveryType && isSessionFormatJsonObject(event.data) && event.data["sessionFormatVersion"] === 5) throw new SessionFormatUnsupportedMigrationError("format v4 delivery marker claims target format v5");
			if (deliveryId !== void 0 && deliveryId !== input.sourceHeader.id) foreignDeliverySeq = event.seq;
			if (event.type === "session/end-seed" && isSessionFormatJsonObject(event.data) && event.data["inherited"] === true) lastInheritedMarker = event.seq;
			context.emitEvent(event);
		};
		return {
			...input.sourceInheritedEventCount === void 0 ? {} : { headerInheritedEventCount: input.sourceInheritedEventCount },
			transformEvent,
			transformRun(run, context) {
				for (const event of run.expand()) transformEvent(event, context);
			},
			finish() {
				const cut = input.sourceInheritedEventCount ?? (input.sourceHeader.isSeeded ? lastInheritedMarker : 0);
				if (cut === void 0 || cut > count || input.sourceHeader.isSeeded && cut !== lastInheritedMarker) throw new SessionFormatError("v4-to-v5 inherited cut is missing or inconsistent");
				if (foreignDeliverySeq !== void 0 && (input.sourceHeader.parentSession === void 0 || foreignDeliverySeq >= cut)) throw new SessionFormatError("current-generation delivery marker names the wrong Session");
				return cut;
			}
		};
	}
});
//#endregion
export { assertReleasedV5Header, releasedV4SessionFormatCodec, releasedV5SessionFormatCodec, restoreReleasedV5Artifact, sessionFormatV4ToV5 };
