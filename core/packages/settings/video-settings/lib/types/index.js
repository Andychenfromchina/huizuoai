var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { createHash } from 'node:crypto';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { safeError, RequestValidationError } from "./validation.js";
import { VideoSettingsEngine } from "./engine.js";
import { videoSettingsParameters, videoSettingsRenderParameters, videoCardsParameters } from './tool-schema.js';
export { profileVideoRequest, recordPerformance, videoCorrelationId, validVideoTrace } from "./performance.js";
/** A single member-bound implementation backs settings UI and existing conversations. */
let VideoSettingsService = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _call_decorators;
    let _readRunReport_decorators;
    let _stopRunReport_decorators;
    let _regenerateRunReport_decorators;
    let _readRunReportAccount_decorators;
    let _works_decorators;
    return class VideoSettingsService extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _call_decorators = [Remote];
            _readRunReport_decorators = [Remote];
            _stopRunReport_decorators = [Remote];
            _regenerateRunReport_decorators = [Remote];
            _readRunReportAccount_decorators = [Remote];
            _works_decorators = [Remote];
            __esDecorate(this, null, _call_decorators, { kind: "method", name: "call", static: false, private: false, access: { has: obj => "call" in obj, get: obj => obj.call }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readRunReport_decorators, { kind: "method", name: "readRunReport", static: false, private: false, access: { has: obj => "readRunReport" in obj, get: obj => obj.readRunReport }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _stopRunReport_decorators, { kind: "method", name: "stopRunReport", static: false, private: false, access: { has: obj => "stopRunReport" in obj, get: obj => obj.stopRunReport }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _regenerateRunReport_decorators, { kind: "method", name: "regenerateRunReport", static: false, private: false, access: { has: obj => "regenerateRunReport" in obj, get: obj => obj.regenerateRunReport }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readRunReportAccount_decorators, { kind: "method", name: "readRunReportAccount", static: false, private: false, access: { has: obj => "readRunReportAccount" in obj, get: obj => obj.readRunReportAccount }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _works_decorators, { kind: "method", name: "works", static: false, private: false, access: { has: obj => "works" in obj, get: obj => obj.works }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static inject = ['videoSettingsBindings', 'tools'];
        engine = __runInitializers(this, _instanceExtraInitializers);
        constructor(ctx) {
            super(ctx, 'videoSettings');
            this.engine = new VideoSettingsEngine(ctx.videoSettingsBindings);
            ctx.effect(() => () => this.engine.close());
            for (const name of ['video_settings', 'video_settings_render', 'video_cards']) {
                ctx.effect(() => ctx.tools.register({
                    name,
                    description: name === 'video_cards'
                        ? '读取当前会话已授权的视频卡片列表、具体版本和文件，或按用户要求继续原生成任务、只读查询原发布状态、修改字幕、修复作品。ownerEpoch 从 video_settings.read 获取；只使用已绑定的真实 workId/version。先读 detail；字幕 replacements 使用其中 proofread.words 的 wordIndex。草稿没有作品编号，旧版本可用不代表当前版本成功。授权绑定由界面完成。'
                        : name === 'video_settings'
                            ? '调整字幕、平台封面、剪辑偏好或生成方案：read → openDraft/patchDraft → preview（生成方案用 inspectPlan）→ applyTask 或 saveDefault。先 read 获取 ownerEpoch；正式本地制作若 currentTask 为空，先 ensureTask 创建并读取真实任务，再原样用于制作。字幕明确六比例 ratio；保存传原 draft.baseRevision，每次修改使用新 ref。用户明确长期保存可直接 saveDefault，不二次确认。上传素材使用 UI 返回的 sourceId。剪辑/字幕/封面制作调用 video_settings_render。生成方案仅保存与检查，不触发付费生成或发布。'
                            : '仅 render：先按会员默认、当前任务覆盖和可选 draftRefs 固定本次设置。原视频字幕缺少明确时间字幕、转写及 WAV 时先执行真实本地识别；明确时间字幕按原时间绘制并标注非 ASR，再冻结完整请求、预留原操作与作品版本，执行本地渲染。识别结果仍待人工校对；失败或重启先用 video_settings.readPreparation 查询，仅 canRetry=true 才可按用户要求 retryPreparation；reprocessRaw 复用原 raw，retryInference 才重新识别，不重新调用 render 造卡。先 read 取得当前会员、任务及版本；currentTask 为空时先调用 video_settings.ensureTask，任务 ID 必须来自 Host 返回值；source、transcriptRefs 和 wav 使用本机可读且哈希固定的绝对路径（可在工作区外），source 也可使用 UI 已绑定 sourceId；outputDirectory 可指定本机可写的绝对目录，Host 在其中新建 run，省略时使用会话 media-output。内置样片仅供 preview。重做指定同任务 redoOfVersion，产生新版本并保留旧文件；阶段失败保留已验证产物，不表示整项制作成功；纯封面只交付本地图片。不调用付费生成，不发布。',
                    parameters: { ...(name === 'video_cards' ? videoCardsParameters : name === 'video_settings' ? videoSettingsParameters : videoSettingsRenderParameters) },
                    output: { schema: { type: 'object' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
                    execute: async (args, exec) => {
                        if (!exec.agent)
                            return { ok: false, action: 'read', error: safeError(Object.assign(new Error(), { code: 'VIDEO_SETTINGS_SESSION_REQUIRED' })) };
                        if (name === 'video_cards') {
                            if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).join() !== 'request')
                                return { ok: false, action: 'list', error: safeError(new RequestValidationError('request', '仅包含 request 对象的工具参数'), true) };
                            let request = args?.request;
                            if (!request || !['list', 'detail', 'files', 'resumeGeneration', 'readPublication', 'reviseSubtitle', 'repair'].includes(request?.action))
                                return { ok: false, action: 'list', error: safeError(Object.assign(new Error(), { code: 'VIDEO_SETTINGS_TOOL_ACTION_MISMATCH' })) };
                            if ((request.action === 'reviseSubtitle' || request.action === 'repair') && request.operationId === undefined)
                                request = { ...request, operationId: exec.callId };
                            const response = await this.workCall(request, { sessionId: exec.agent.session.id }, exec.signal);
                            // The existing delivery observer consumes the same explicit render receipt.
                            return response.ok && ['reviseSubtitle', 'repair', 'resumeGeneration'].includes(response.action) && 'result' in response ? response.result : response;
                        }
                        let request = args?.request;
                        if (request?.action === 'render' && request.operationId === undefined)
                            request = { ...request, operationId: exec.callId };
                        const response = await this.engine.call(request, { sessionId: exec.agent.session.id, tool: { name, args },
                            ...(request?.action === 'ensureTask' ? { callId: exec.callId } : {}) }, exec.signal);
                        // Existing automatic delivery consumes the explicit receipt at the tool result root.
                        return response.ok && (response.action === 'render' || response.action === 'retryPreparation' && response.render) ? response.render : response;
                    },
                }));
            }
        }
        /** Queue capture retains the current member and settings revision; never Remote-configurable. */
        captureGenerationQueuePolicy(...args) {
            return this.engine.captureGenerationQueuePolicy(...args);
        }
        /** Fresh current-member queue preference; private Host method, never a Remote endpoint. */
        readGenerationConcurrency() {
            return this.engine.readGenerationConcurrency();
        }
        /** Host-only current-member draft impact; no Remote method. */
        readGenerationPlanImpact(configId, captured) {
            return this.engine.readGenerationPlanImpact(configId, captured);
        }
        /** Execute one current-member operation through the generated Remote namespace. */
        call(request, signal) {
            return this.engine.call(request, undefined, signal);
        }
        /** Exact owned journal projection; no model-tool registration or task activation. */
        readRunReport(request, signal) {
            const handler = this.engine.bindings.readRunReport;
            if (!handler)
                throw Error('RUN_REPORT_UNAVAILABLE');
            return handler(request, signal);
        }
        /** Trusted UI endpoint; intentionally absent from model tools. */
        stopRunReport(request, signal) {
            const handler = this.engine.bindings.stopRunReport;
            if (!handler)
                throw Error('RUN_WORKER_UNAVAILABLE');
            return handler(request, signal);
        }
        /** Fixed UI action; never a model tool. */
        regenerateRunReport(request, signal) {
            const handler = this.engine.bindings.regenerateRunReport;
            if (!handler)
                throw Error('RUN_WORKER_UNAVAILABLE');
            return handler(request, signal);
        }
        /** Explicit UI-only account read; no model tool and no automatic subscription. */
        readRunReportAccount(request, signal) {
            const handler = this.engine.bindings.readRunReportAccount;
            if (!handler)
                throw Error('ACCOUNT_QUERY_UNAVAILABLE');
            return handler(request, signal);
        }
        /** Private Host completion retains the original session and live work authority. */
        async renderGenerationPostprocess(request, caller, control) {
            await control.assertCurrent();
            control.signal?.throwIfAborted();
            if (request.action !== 'render' || request.task.sessionId !== caller.sessionId)
                throw Error('SOURCE_NOT_AUTHORIZED');
            const response = await this.engine.call(request, caller, control.signal);
            await control.assertCurrent();
            control.signal?.throwIfAborted();
            return response;
        }
        /** Existing Ark tool only: its real execution supplies the human source and call identity. */
        prepareGeneration(args, exec, control) {
            if (!exec.agent || typeof exec.callId !== 'string' || !exec.callId || !args || typeof args !== 'object'
                || Object.keys(args).some(key => !['settingsDraft', 'selection', 'topic', 'cover', 'basePromptPath', 'dialoguePath'].includes(key)))
                throw Error('GENERATION_TOOL_INPUT_INVALID');
            const sessionId = exec.agent.session.id;
            // One genuine tool call identifies one production intent; retries retain the same task and operation.
            const taskId = `generation-${createHash('sha256').update(JSON.stringify([sessionId, exec.callId])).digest('hex').slice(0, 24)}`;
            return this.engine.prepareGeneration({ ...args, task: { sessionId, taskId }, operationId: exec.callId }, { sessionId }, { readHuman: control.readHuman, ...(control.rightsRoot === undefined ? {} : { rightsRoot: control.rightsRoot }), ...(exec.signal ? { signal: exec.signal } : {}) });
        }
        /** Work service supplies the stored version and its live grant lease. */
        repairWork(request, bound, caller, control) {
            return this.engine.repairWork(request, bound, caller, control);
        }
        /** Safe word indices are read from the same stored inputs used by subtitle revision. */
        proofreadWork(bound, caller, control) {
            return this.engine.proofreadWork(bound, caller, control);
        }
        /** Host-only exact working-source authority; deliberately not a Remote method. */
        assertReportSource(...args) {
            return this.engine.assertReportSource(...args);
        }
        async workCall(request, caller, signal) {
            try {
                const handler = this.engine.bindings.works;
                if (!handler)
                    throw Error('VIDEO_WORKS_UNAVAILABLE');
                const response = await handler(request, caller, signal);
                if (response.ok && response.action === 'detail')
                    return { ...response, work: { ...response.work,
                            diagnostics: { ...response.work.diagnostics, items: response.work.diagnostics.items.map(item => ({ ...item, message: safeError(Object.assign(new Error(), { code: item.code })).message })) } } };
                return response;
            }
            catch (error) {
                const raw = error instanceof Error && 'code' in error ? error.code : error instanceof Error ? error.message : null;
                const code = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(raw) ? raw : 'VIDEO_WORKS_FAILED';
                return { ok: false, action: request?.action ?? 'list', error: safeError(Object.assign(new Error(), { code, details: error instanceof Error && 'details' in error ? error.details : undefined })) };
            }
        }
        /** Library and conversation consumers share the same ledger and authority checks. */
        works(request, signal) {
            return this.workCall(request, undefined, signal);
        }
    };
})();
export { VideoSettingsService };
export default VideoSettingsService;
//# sourceMappingURL=index.js.map