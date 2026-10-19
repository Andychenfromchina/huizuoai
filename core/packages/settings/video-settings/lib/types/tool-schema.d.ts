import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools';
/** Non-render model actions; bindSource and bindContext remain UI-only RPCs. */
export declare const videoSettingsParameters: ObjectJsonSchema;
/** Separate render tool keeps production intent explicit. */
export declare const videoSettingsRenderParameters: ObjectJsonSchema;
/** Card reads expose only session-granted works; UI owns grant mutations. */
export declare const videoCardsParameters: ObjectJsonSchema;
/** Internal UI request variants share the same field schemas; these are not model tool grants. */
export declare const videoSettingsUiParameters: ObjectJsonSchema[];
export declare const requestExamples: {
    readonly read: {
        readonly action: "read";
    };
    readonly ensureTask: {
        readonly action: "ensureTask";
        readonly ownerEpoch: "<read.ownerEpoch>";
    };
    readonly openDraft: {
        readonly action: "openDraft";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly target: {
            readonly kind: "subtitle";
            readonly ratio: "9:16";
        };
        readonly scope: "preview";
    };
    readonly patchDraft: {
        readonly action: "patchDraft";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
        readonly patch: {
            readonly fontSizePx: 90;
        };
    };
    readonly resetDraft: {
        readonly action: "resetDraft";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
    };
    readonly copyStyle: {
        readonly action: "copyStyle";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
        readonly targets: readonly [{
            readonly kind: "subtitle";
            readonly ratio: "16:9";
        }];
    };
    readonly preview: {
        readonly action: "preview";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
        readonly content: {
            readonly subtitleText: "汇作字幕预览";
        };
    };
    readonly inspectPlan: {
        readonly action: "inspectPlan";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
    };
    readonly saveDefault: {
        readonly action: "saveDefault";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
        readonly expectedRevision: "<draft.baseRevision>";
    };
    readonly applyTask: {
        readonly action: "applyTask";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly ref: {
            readonly draftId: "<draft.draftId>";
            readonly version: 1;
        };
        readonly task: {
            readonly sessionId: "<read.currentTask.sessionId>";
            readonly taskId: "<read.currentTask.taskId>";
        };
    };
    readonly readPreparation: {
        readonly action: "readPreparation";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly task: {
            readonly sessionId: "<read.currentTask.sessionId>";
            readonly taskId: "<read.currentTask.taskId>";
        };
        readonly operationId: "<original.operationId>";
    };
    readonly retryPreparation: {
        readonly action: "retryPreparation";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly task: {
            readonly sessionId: "<read.currentTask.sessionId>";
            readonly taskId: "<read.currentTask.taskId>";
        };
        readonly operationId: "<original.operationId>";
        readonly expectedAttemptId: "<readPreparation.attemptId>";
    };
    readonly cancelPreparation: {
        readonly action: "cancelPreparation";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly task: {
            readonly sessionId: "<read.currentTask.sessionId>";
            readonly taskId: "<read.currentTask.taskId>";
        };
        readonly operationId: "<original.operationId>";
        readonly expectedAttemptId: "<readPreparation.attemptId>";
    };
    readonly artifact: {
        readonly action: "artifact";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly previewId: "<preview.previewId>";
        readonly artifactPath: "<preview.artifacts[0].path>";
    };
    readonly render: {
        readonly action: "render";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly task: {
            readonly sessionId: "<read.currentTask.sessionId>";
            readonly taskId: "<read.currentTask.taskId>";
        };
        readonly operationId: "<stable.operationId>";
        readonly targets: readonly [{
            readonly kind: "cover";
            readonly platform: "douyin";
            readonly orientation: "vertical";
        }];
        readonly content: {
            readonly title: "汇作封面";
        };
        readonly source: {
            readonly sourceId: "<bindSource.sourceId>";
        };
    };
    readonly bindSource: {
        readonly action: "bindSource";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly sessionId: "<current.sessionId>";
        readonly receiptId: "<upload.receiptId>";
    };
    readonly bindAudioSource: {
        readonly action: "bindAudioSource";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly sessionId: "<current.sessionId>";
        readonly receiptId: "<audioUpload.receiptId>";
    };
    readonly bindContext: {
        readonly action: "bindContext";
        readonly ownerEpoch: "<read.ownerEpoch>";
        readonly sessionId: "<current.sessionId>";
        readonly ref: null;
    };
};
//# sourceMappingURL=tool-schema.d.ts.map