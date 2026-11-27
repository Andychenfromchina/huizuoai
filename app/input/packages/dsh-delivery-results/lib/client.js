window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-delivery-results",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const responseTraces=new WeakMap();
    function usePagePerformance(page,value){
      const mounted=React.useRef(null);if(!mounted.current)mounted.current={id:crypto.randomUUID(),start:performance.now()};
      const emit=(event,fields={})=>console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:mounted.current.id,page,event,elapsedMs:performance.now()-mounted.current.start,...fields}));
      React.useEffect(()=>{
        emit('page-mounted');let observer;
        if(globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')){
          observer=new PerformanceObserver(list=>{for(const entry of list.getEntries())emit('page-long-task',{durationMs:entry.duration})});
          observer.observe({type:'longtask'});
        }
        return()=>{observer?.disconnect();emit('page-unmounted')};
      },[]);
      React.useLayoutEffect(()=>{if(value)emit('page-committed',{rpcCorrelationId:responseTraces.get(value)??null})},[value]);
    }

    const { defineStore } = require("@deepseek-ai/dsh-client-store");
    const { MenuSurface, Tag, IconSearchOutlineRegular, IconRightUpOutlineRegular, IconChevronDownOutlineRegular,
      IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular } = require("@deepseek-ai/dsh-client-ui-primitives");
    const presentWorkError = reason => {
      const error = reason?.videoSettingsError ?? { code: reason?.message };
      const code = rejectionCode(error.code);
      return VideoErrorPresentation.videoErrorText(error) + (code ? ' (' + code + ')' : '');
    };
    const workError = (error, fallback) => Object.assign(new Error(typeof error?.code === "string" ? error.code : fallback), { videoSettingsError: error });
    // BEGIN GENERATED ED12 ERROR PRESENTATION
"use strict";
var VideoErrorPresentation = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // core/packages/client/ui-settings-video/src/client/video-error-messages.ts
  var video_error_messages_exports = {};
  __export(video_error_messages_exports, {
    mediaUploadErrorMessage: () => mediaUploadErrorMessage,
    videoErrorDetails: () => videoErrorDetails,
    videoErrorMessage: () => videoErrorMessage,
    videoErrorMessages: () => videoErrorMessages,
    videoErrorText: () => videoErrorText
  });

  // core/packages/client/ui-settings-video/src/client/video-error-contract.ts
  var errorFieldPaths = [
    "source.frameSeconds",
    "request.coverRevision",
    "request.coverRevision.title",
    "request.coverRevision.subtitle",
    "request.coverRevision.frameSeconds",
    "request.sourceTracks",
    "request.sourceTracks.video",
    "request.sourceTracks.audio",
    "request",
    "request.action",
    "request.artifactPath",
    "request.clip",
    "request.clip.endSeconds",
    "request.clip.startSeconds",
    "request.content",
    "request.content.subtitle",
    "request.content.subtitleText",
    "request.content.title",
    "request.content.transcriptRefs",
    "request.content.transcriptRefs[]",
    "request.content.transcriptRefs[].path",
    "request.content.transcriptRefs[].sha256",
    "request.content.wav",
    "request.content.wav.path",
    "request.content.wav.sha256",
    "request.contextSessionId",
    "request.draftId",
    "request.draftRefs",
    "request.draftRefs[]",
    "request.draftRefs[].draftId",
    "request.draftRefs[].version",
    "request.expectedAttemptId",
    "request.expectedRevision",
    "request.frameSeconds",
    "request.includePersistenceBinding",
    "request.operationId",
    "request.outputDirectory",
    "request.ownerEpoch",
    "request.patch",
    "request.patch.align",
    "request.patch.audio",
    "request.patch.audio.music",
    "request.patch.audio.music.mode",
    "request.patch.audio.music.sourceId",
    "request.patch.audio.music.volume",
    "request.patch.audio.originalEnabled",
    "request.patch.audio.originalVolume",
    "request.patch.background",
    "request.patch.background.autoBrightness",
    "request.patch.background.brightness",
    "request.patch.background.cropPolicy",
    "request.patch.background.fit",
    "request.patch.background.focusX",
    "request.patch.background.focusY",
    "request.patch.background.gradient",
    "request.patch.background.gradient.enabled",
    "request.patch.background.gradient.start",
    "request.patch.background.gradient.strength",
    "request.patch.background.zoom",
    "request.patch.canvas",
    "request.patch.canvas.height",
    "request.patch.canvas.width",
    "request.patch.color",
    "request.patch.color.brightness",
    "request.patch.color.contrast",
    "request.patch.color.mode",
    "request.patch.color.saturation",
    "request.patch.count",
    "request.patch.duration",
    "request.patch.duration.mode",
    "request.patch.duration.seconds",
    "request.patch.enabled",
    "request.patch.fontId",
    "request.patch.fontSizePx",
    "request.patch.format",
    "request.patch.generateAudio",
    "request.patch.lineSpacingPx",
    "request.patch.maxCharsPerLine",
    "request.patch.maxLines",
    "request.patch.overflow",
    "request.patch.pace",
    "request.patch.pause",
    "request.patch.provider",
    "request.patch.provider.configId",
    "request.patch.provider.endpointId",
    "request.patch.provider.model",
    "request.patch.provider.revision",
    "request.patch.ratio",
    "request.patch.referenceCanvas",
    "request.patch.referenceCanvas.height",
    "request.patch.referenceCanvas.width",
    "request.patch.references",
    "request.patch.references[]",
    "request.patch.references[].kind",
    "request.patch.references[].sourceId",
    "request.patch.resolution",
    "request.patch.roles",
    "request.patch.roles[]",
    "request.patch.roles[].roleId",
    "request.patch.roles[].roleRevision",
    "request.patch.safeInset",
    "request.patch.safeLeft",
    "request.patch.safeRight",
    "request.patch.shots",
    "request.patch.shots[]",
    "request.patch.shots[].durationSeconds",
    "request.patch.shots[].id",
    "request.patch.shots[].referenceSourceIds",
    "request.patch.shots[].referenceSourceIds[]",
    "request.patch.shots[].roleId",
    "request.patch.shots[].text",
    "request.patch.shots[].voice",
    "request.patch.stroke",
    "request.patch.stroke.color",
    "request.patch.stroke.enabled",
    "request.patch.stroke.widthPx",
    "request.patch.subtitle",
    "request.patch.subtitle.align",
    "request.patch.subtitle.color",
    "request.patch.subtitle.enabled",
    "request.patch.subtitle.fontId",
    "request.patch.subtitle.fontSizePx",
    "request.patch.subtitle.gapEm",
    "request.patch.subtitle.lineSpacingPx",
    "request.patch.subtitle.maxLines",
    "request.patch.subtitle.positionMode",
    "request.patch.subtitle.sizeMode",
    "request.patch.subtitle.stroke",
    "request.patch.subtitle.stroke.color",
    "request.patch.subtitle.stroke.enabled",
    "request.patch.subtitle.stroke.widthPx",
    "request.patch.subtitle.x",
    "request.patch.subtitle.y",
    "request.patch.targetDuration",
    "request.patch.targetDuration.maxSeconds",
    "request.patch.targetDuration.minSeconds",
    "request.patch.targetDuration.mode",
    "request.patch.textMaxWidth",
    "request.patch.title",
    "request.patch.title.align",
    "request.patch.title.color",
    "request.patch.title.fontId",
    "request.patch.title.fontSizePx",
    "request.patch.title.lineSpacingPx",
    "request.patch.title.maxLines",
    "request.patch.title.sizeMode",
    "request.patch.title.stroke",
    "request.patch.title.stroke.color",
    "request.patch.title.stroke.enabled",
    "request.patch.title.stroke.widthPx",
    "request.patch.title.x",
    "request.patch.title.y",
    "request.patch.titleAnchor",
    "request.patch.x",
    "request.patch.y",
    "request.previewId",
    "request.receiptId",
    "request.redoOfVersion",
    "request.ref",
    "request.ref.draftId",
    "request.ref.version",
    "request.scope",
    "request.sessionId",
    "request.source",
    "request.source.frameSeconds",
    "request.source.path",
    "request.source.sampleId",
    "request.source.sha256",
    "request.source.sourceId",
    "request.target",
    "request.target.kind",
    "request.target.orientation",
    "request.target.platform",
    "request.target.ratio",
    "request.targets",
    "request.targets[]",
    "request.targets[].kind",
    "request.targets[].orientation",
    "request.targets[].platform",
    "request.targets[].ratio",
    "request.task",
    "request.task.sessionId",
    "request.task.taskId"
  ];
  var schemaExpectations = [
    'must be "applyTask"',
    'must be "artifact"',
    'must be "auto"',
    'must be "bindAudioSource"',
    'must be "bindContext"',
    'must be "bindSource"',
    'must be "cancelPreparation"',
    'must be "copyStyle"',
    'must be "cover"',
    'must be "editing"',
    'must be "ensureTask"',
    'must be "fixed"',
    'must be "generation"',
    'must be "inspectPlan"',
    'must be "mp4"',
    'must be "none"',
    'must be "openDraft"',
    'must be "patchDraft"',
    'must be "preview"',
    'must be "read"',
    'must be "readPreparation"',
    'must be "render"',
    'must be "resetDraft"',
    'must be "retryPreparation"',
    'must be "saveDefault"',
    'must be "selected"',
    'must be "subtitle"',
    "must be 1",
    'must be one of ["21:9","16:9","4:3","1:1","3:4","9:16"]',
    'must be one of ["after-title","absolute"]',
    'must be one of ["auto","original","custom"]',
    'must be one of ["classic","full-source"]',
    'must be one of ["classic-fit","manual"]',
    'must be one of ["classic-reference","visible-center"]',
    'must be one of ["cover","contain"]',
    'must be one of ["image","video","audio"]',
    'must be one of ["left","center","right"]',
    'must be one of ["preserve","moderate","tight"]',
    'must be one of ["preview","task","defaults"]',
    'must be one of ["smart","range"]',
    'must be one of ["soothing","natural","tight"]',
    'must be one of ["vertical","horizontal"]',
    'must be one of ["video","doubao","none"]',
    'must be one of ["warn","wrap","fit-font"]',
    "must be one of [1,2]",
    "must be true",
    "read | ensureTask | openDraft | patchDraft | resetDraft | copyStyle | preview | inspectPlan | saveDefault | applyTask | readPreparation | retryPreparation | cancelPreparation | artifact | render | bindSource | bindAudioSource | bindContext"
  ];

  // core/packages/client/ui-settings-video/src/client/video-error-messages.ts
  var videoErrorMessages = {
    METADATA_LIST_TIMEOUT: "\u89C6\u9891\u5361\u7247\u5217\u8868\u8BFB\u53D6\u8D85\u8FC7120\u79D2\uFF0C\u5DF2\u7ED3\u675F\u672C\u6B21\u7B49\u5F85\u3002\u53EF\u70B9\u51FB\u201C\u91CD\u65B0\u8BFB\u53D6\u201D\u7EE7\u7EED\u53EA\u8BFB\u52A0\u8F7D\uFF1B\u539F\u4EFB\u52A1\u3001\u7248\u672C\u548C\u6587\u4EF6\u5747\u4FDD\u7559\u3002",
    METADATA_DETAIL_BASIC_TIMEOUT: "\u89C6\u9891\u5361\u7247\u8BE6\u60C5\u8BFB\u53D6\u8D85\u65F6\uFF0C\u53EF\u91CD\u65B0\u8BFB\u53D6\uFF1B\u539F\u4EFB\u52A1\u3001\u7248\u672C\u548C\u6587\u4EF6\u5747\u4FDD\u7559\u3002",
    METADATA_IDENTITY_TIMEOUT: "\u8D26\u53F7\u8EAB\u4EFD\u6838\u9A8C\u8D85\u65F6\uFF0C\u5DF2\u7ED3\u675F\u672C\u6B21\u7B49\u5F85\u3002\u53EF\u91CD\u65B0\u8BFB\u53D6\u8D26\u53F7\u72B6\u6001\u540E\u7EE7\u7EED\uFF1B\u539F\u4EFB\u52A1\u3001\u7248\u672C\u548C\u6587\u4EF6\u5747\u4FDD\u7559\u3002",
    COVER_FRAME_REQUIRED: "\u5C01\u9762\u5C1A\u672A\u9009\u62E9\u753B\u9762\uFF0C\u8BF7\u6309\u5F53\u524D\u7D20\u6750\u7684\u65F6\u95F4\u8F74\u660E\u786E\u9009\u5E27\uFF1B\u539F\u89C6\u9891\u5DF2\u4FDD\u7559\u3002",
    COVER_FRAME_MAPPING_UNAVAILABLE: "\u539F\u9009\u5E27\u7F3A\u5C11\u4E0E\u6210\u7247\u7ED1\u5B9A\u7684\u526A\u8F91\u6620\u5C04\uFF0C\u8BF7\u4FDD\u7559\u539F\u7247\u5E76\u660E\u786E\u9009\u62E9\u5DF2\u6709\u6210\u7247\u4E2D\u7684\u65F6\u95F4\u3002",
    COVER_FRAME_NOT_RETAINED: "\u539F\u9009\u5E27\u5DF2\u88AB\u526A\u6389\u6216\u5B58\u5728\u91CD\u590D\u6620\u5C04\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u5DF2\u6709\u6210\u7247\u4E2D\u7684\u65F6\u95F4\u3002",
    COVER_FRAME_MAPPING_INVALID: "\u5C01\u9762\u9009\u5E27\u4E0E\u526A\u8F91\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u4FDD\u7559\u539F\u8BB0\u5F55\u6838\u5BF9\u3002",
    COVER_TARGET_REQUIRED: "\u672A\u542F\u7528\u5C01\u9762\uFF0C\u8BF7\u5728\u539F\u5165\u53E3\u6838\u5BF9\u5C01\u9762\u76EE\u6807\u3001\u526F\u6807\u9898\u548C\u53D6\u5E27\u8981\u6C42\u3002",
    COVER_TITLE_REQUIRED: "\u8BF7\u4F9D\u636E\u672C\u7247\u5185\u5BB9\u63D0\u4F9B\u5C01\u9762\u4E3B\u6807\u9898\uFF0C\u4E0D\u80FD\u4F7F\u7528\u901A\u7528\u5360\u4F4D\u6807\u9898\u3002",
    SUBTITLE_FIXES_TITLE_UNSUPPORTED: "\u5F53\u524D\u5B57\u5E55\u9519\u5B57\u4FEE\u8BA2\u4E0D\u652F\u6301\u540C\u65F6\u4FEE\u6539\u6807\u9898\uFF0C\u8BF7\u4FDD\u7559\u539F\u8981\u6C42\u5E76\u6838\u5BF9\u539F\u64CD\u4F5C\u3002",
    SUBTITLE_FIXES_COVER_UNSUPPORTED: "\u5F53\u524D\u5B57\u5E55\u9519\u5B57\u4FEE\u8BA2\u4E0D\u652F\u6301\u540C\u65F6\u4FEE\u6539\u5C01\u9762\u526F\u6807\u9898\u6216\u53D6\u5E27\uFF0C\u8BF7\u4FDD\u7559\u539F\u8981\u6C42\u5E76\u6838\u5BF9\u539F\u64CD\u4F5C\u3002",
    SETTINGS_METADATA_TIMEOUT: "\u8BBE\u7F6E\u8BFB\u53D6\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u8BFB\u53D6\uFF1B\u5DF2\u6709\u8349\u7A3F\u4FDD\u7559\u3002",
    DRAFT_METADATA_TIMEOUT: "\u8349\u7A3F\u8BFB\u53D6\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u8BFB\u53D6\uFF1B\u5DF2\u6709\u4FEE\u6539\u4FDD\u7559\u3002",
    SETTINGS_RESOURCE_TIMEOUT: "\u8BBE\u7F6E\u8D44\u6E90\u8BFB\u53D6\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u8BFB\u53D6\u3002",
    RENDER_CANCELLED: "\u672C\u5730\u5A92\u4F53\u5904\u7406\u5DF2\u6536\u5230\u53D6\u6D88\u8BF7\u6C42\uFF0C\u8BF7\u67E5\u770B\u539F\u64CD\u4F5C\u72B6\u6001\u3002",
    EDIT_AUDIO_RESOURCE_LIMIT: "\u97F3\u8F68\u89E3\u7801\u6570\u636E\u8D85\u51FA\u5F53\u524D\u8D44\u6E90\u9650\u5236\uFF0C\u5DF2\u505C\u6B62\u5904\u7406\u3002",
    EDIT_DURATION_OR_FRAME_LIMIT: "\u89C6\u9891\u65F6\u957F\u3001\u5E27\u7387\u6216\u5E27\u6570\u8D85\u51FA\u5F53\u524D\u652F\u6301\u8303\u56F4\u3002",
    EDIT_INGEST_WORKER_FAILED: "\u7D20\u6750\u5BFC\u5165\u8FDB\u7A0B\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C\uFF0C\u8BF7\u67E5\u770B\u539F\u64CD\u4F5C\u8BB0\u5F55\u3002",
    EDIT_INGEST_CACHE_INVALID: "\u7D20\u6750\u7F13\u5B58\u6821\u9A8C\u672A\u901A\u8FC7\uFF0C\u5DF2\u505C\u6B62\u91C7\u7528\u8BE5\u7F13\u5B58\u3002",
    EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: "\u5DE5\u4F5C\u526F\u672C\u97F3\u8F68\u65E0\u6CD5\u901A\u8FC7\u539F\u6837\u590D\u5236\u6821\u9A8C\uFF0C\u5DF2\u505C\u6B62\u91C7\u7528\u3002",
    EDIT_INGEST_CLOCK_INVALID: "\u7D20\u6750\u65F6\u95F4\u8F74\u6821\u9A8C\u672A\u901A\u8FC7\uFF0C\u5DE5\u4F5C\u526F\u672C\u5C1A\u672A\u83B7\u786E\u8BA4\u3002",
    EDIT_INGEST_FRAME_RATE_INVALID: "\u65E0\u6CD5\u786E\u8BA4\u89C6\u9891\u5E27\u7387\u548C\u5E27\u65F6\u95F4\u6233\uFF0C\u5DF2\u505C\u6B62\u5BFC\u5165\u3002",
    EDIT_INGEST_AUDIO_REQUIRED: "\u89C6\u9891\u7F3A\u5C11\u53EF\u8BFB\u53D6\u97F3\u8F68\uFF0C\u65E0\u6CD5\u5B8C\u6210\u5F53\u524D\u5BFC\u5165\u6821\u9A8C\u3002",
    EDIT_INGEST_CONTRACT_INVALID: "\u7D20\u6750\u5BFC\u5165\u8BF7\u6C42\u6216\u6821\u9A8C\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u505C\u6B62\u91C7\u7528\u3002",
    EDIT_INGEST_LEGACY_RETRY_UNSUPPORTED: "\u539F\u64CD\u4F5C\u7F3A\u5C11\u5F53\u524D\u526A\u8F91\u51C6\u5907\u7ED1\u5B9A\uFF0C\u65E0\u6CD5\u5B89\u5168\u91CD\u8BD5\uFF1B\u8BF7\u4FDD\u7559\u539F\u8BB0\u5F55\u5E76\u8054\u7CFB\u7EF4\u62A4\u3002",
    INVALID_RENDER_EXECUTION: "\u672C\u6B21\u5236\u4F5C\u6267\u884C\u7ED3\u679C\u65E0\u6CD5\u6821\u9A8C\uFF0C\u8BF7\u4FDD\u7559\u539F\u64CD\u4F5C\u548C\u9636\u6BB5\u4EA7\u7269\uFF0C\u4E0D\u8981\u91CD\u590D\u5236\u4F5C\u3002",
    OUTPUT_DIRECTORY_INVALID: "\u8F93\u51FA\u76EE\u5F55\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u4F7F\u7528\u7528\u6237\u6307\u5B9A\u7684\u89C4\u8303\u7EDD\u5BF9\u7236\u76EE\u5F55\u3002",
    PREPARATION_BINDING_INVALID: "\u5236\u4F5C\u51C6\u5907\u4E0E\u539F\u4EFB\u52A1\u6216\u7D20\u6750\u7ED1\u5B9A\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u505C\u6B62\u91C7\u7528\uFF1B\u8BF7\u6838\u5BF9\u539F\u64CD\u4F5C\u8BB0\u5F55\u3002",
    REVISION_ORIGINAL_MASTER_REQUIRED: "\u5B57\u5E55\u8FD4\u4FEE\u7F3A\u5C11\u539F\u7248\u5E72\u51C0\u6BCD\u7248\uFF0C\u8BF7\u4FDD\u7559\u65E7\u7248\u5E76\u6838\u5BF9\u539F\u6BCD\u7248\uFF0C\u4E0D\u80FD\u4ECE\u5E26\u5B57\u5E55\u6210\u54C1\u8986\u76D6\u91CD\u505A\u3002",
    TRANSCRIPT_REVISION_MISMATCH: "\u5B57\u5E55\u8FD4\u4FEE\u7ED3\u679C\u4E0E\u539F\u8F6C\u5199\u53CA\u6307\u5B9A\u4FEE\u6539\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u505C\u6B62\u91C7\u7528\uFF1B\u8BF7\u4FDD\u7559\u539F\u7248\u672C\u548C\u8FD4\u4FEE\u8BB0\u5F55\u3002",
    ARTIFACT_PARENT_MISMATCH: "\u4EA7\u7269\u4E0E\u672C\u6B21\u6765\u6E90\u4E0D\u5339\u914D\uFF0C\u8BF7\u4FDD\u7559\u539F\u6587\u4EF6\u548C\u8BB0\u5F55\uFF0C\u6838\u5BF9\u5BF9\u5E94\u7248\u672C\u3002",
    ASR_ADOPTION_COMMIT_UNKNOWN: "\u8F6C\u5F55\u7ED3\u679C\u662F\u5426\u5DF2\u91C7\u7528\u5C1A\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u5148\u67E5\u8BE2\u539F\u64CD\u4F5C\uFF0C\u4E0D\u8981\u91CD\u65B0\u8F6C\u5F55\u3002",
    ASR_ATTEMPT_CHANGED: "\u539F\u64CD\u4F5C\u7684\u5904\u7406\u6279\u6B21\u5DF2\u53D8\u5316\uFF0C\u8BF7\u8BFB\u53D6\u6700\u65B0\u72B6\u6001\u540E\u518D\u7EE7\u7EED\u3002",
    ASR_CANCELLATION_COMMIT_UNKNOWN: "\u53D6\u6D88\u662F\u5426\u5B8C\u6210\u5C1A\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u67E5\u8BE2\u539F\u64CD\u4F5C\u5E76\u4FDD\u7559\u5DF2\u6709\u7ED3\u679C\u3002",
    ASR_EVIDENCE_CONFLICT: "\u8F6C\u5F55\u5F15\u7528\u4E0E\u5DF2\u6709\u8BB0\u5F55\u51B2\u7A81\uFF0C\u8BF7\u4F7F\u7528\u540C\u4E00\u97F3\u8F68\u5BF9\u5E94\u7684\u539F\u59CB\u7ED3\u679C\u3002",
    ASR_PREPARATION_CORRUPT: "\u8F6C\u5F55\u51C6\u5907\u8BB0\u5F55\u65E0\u6CD5\u6821\u9A8C\uFF0C\u8BF7\u4FDD\u7559\u539F\u8BB0\u5F55\u5E76\u8054\u7CFB\u7EF4\u62A4\u3002",
    ASR_PREPARATION_NOT_FOUND: "\u672A\u627E\u5230\u6307\u5B9A\u7684\u8F6C\u5F55\u51C6\u5907\u8BB0\u5F55\uFF0C\u8BF7\u6838\u5BF9\u539F\u4EFB\u52A1\u548C\u64CD\u4F5C\u3002",
    ASR_PREPARATION_QUERY_REQUIRED: "\u8BF7\u5148\u8BFB\u53D6\u539F\u64CD\u4F5C\u7684\u51C6\u5907\u72B6\u6001\uFF0C\u518D\u51B3\u5B9A\u662F\u5426\u7EE7\u7EED\u3002",
    ASR_PREPARATION_UNAVAILABLE: "\u5F53\u524D\u65E0\u6CD5\u8BFB\u53D6\u8F6C\u5F55\u51C6\u5907\u72B6\u6001\uFF0C\u8BF7\u4FDD\u7559\u4EFB\u52A1\u548C\u5DF2\u6709\u6587\u4EF6\u3002",
    ASR_PREPARATION_UNKNOWN: "\u8F6C\u5F55\u51C6\u5907\u7ED3\u679C\u5C1A\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u67E5\u8BE2\u539F\u64CD\u4F5C\uFF0C\u4E0D\u8981\u91CD\u590D\u53D1\u8D77\u3002",
    ASR_RESULT_BINDING_MISMATCH: "\u8F6C\u5F55\u7ED3\u679C\u4E0E\u672C\u6B21\u7D20\u6750\u6216\u64CD\u4F5C\u4E0D\u5339\u914D\uFF0C\u8BF7\u6838\u5BF9\u539F\u59CB\u5F15\u7528\u3002",
    ASR_RETRY_NOT_ALLOWED: "\u5F53\u524D\u72B6\u6001\u4E0D\u5141\u8BB8\u91CD\u8BD5\uFF0C\u8BF7\u4FDD\u7559\u7ED3\u679C\u5E76\u8BFB\u53D6\u539F\u64CD\u4F5C\u72B6\u6001\u3002",
    ASR_RUNTIME_CHANGED: "\u8F6C\u5F55\u8FD0\u884C\u7EC4\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u7531\u7EF4\u62A4\u6838\u5BF9\u539F\u64CD\u4F5C\u7684\u8FD0\u884C\u7ED1\u5B9A\u3002",
    CONTEXT_UI_ONLY: "\u6B64\u64CD\u4F5C\u9700\u8981\u4ECE\u5F53\u524D\u754C\u9762\u7684\u4EFB\u52A1\u5165\u53E3\u5B8C\u6210\u3002",
    DEFAULTS_CONFLICT: "\u9ED8\u8BA4\u8BBE\u7F6E\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8BF7\u8BFB\u53D6\u6700\u65B0\u8BBE\u7F6E\u540E\u6838\u5BF9\u4F60\u7684\u4FEE\u6539\u3002",
    DRAFT_CONFLICT: "\u8349\u7A3F\u7248\u672C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u8BFB\u53D6\u6700\u65B0\u8349\u7A3F\u540E\u6838\u5BF9\u4F60\u7684\u4FEE\u6539\u3002",
    DRAFT_NOT_FOUND: "\u672A\u627E\u5230\u6307\u5B9A\u8349\u7A3F\uFF0C\u8BF7\u8BFB\u53D6\u5F53\u524D\u4EFB\u52A1\u7684\u8349\u7A3F\u5217\u8868\u3002",
    DRAFT_NOT_OWNED: "\u6B64\u8349\u7A3F\u4E0D\u5C5E\u4E8E\u5F53\u524D\u8D26\u53F7\u6216\u4EFB\u52A1\uFF0C\u8BF7\u9009\u62E9\u5F53\u524D\u4EFB\u52A1\u7684\u8349\u7A3F\u3002",
    EDIT_VIDEO_REQUIRED: "\u526A\u8F91\u9700\u8981\u89C6\u9891\u7D20\u6750\uFF0C\u8BF7\u9009\u62E9\u5F53\u524D\u4EFB\u52A1\u53EF\u7528\u7684\u89C6\u9891\u3002",
    EDIT_WORD_TIMELINE_REQUIRED: "\u526A\u8F91\u7F3A\u5C11\u6709\u6548\u8BCD\u7EA7\u65F6\u95F4\u8F74\uFF0C\u8BF7\u6838\u5BF9\u5DF2\u6709\u8F6C\u5F55\u548C\u5BF9\u5E94\u97F3\u8F68\u3002",
    EXECUTION_ALREADY_RESERVED: "\u6B64\u64CD\u4F5C\u5DF2\u6709\u5236\u4F5C\u8BB0\u5F55\uFF0C\u8BF7\u67E5\u8BE2\u539F\u7ED3\u679C\uFF0C\u4E0D\u8981\u91CD\u590D\u63D0\u4EA4\u3002",
    EXECUTION_BINDING_UNAVAILABLE: "\u5236\u4F5C\u8BB0\u5F55\u7ED1\u5B9A\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u4FDD\u7559\u5F53\u524D\u4EFB\u52A1\u5E76\u8054\u7CFB\u7EF4\u62A4\u3002",
    EXECUTION_RESERVATION_UNAVAILABLE: "\u5F53\u524D\u65E0\u6CD5\u9884\u7559\u5236\u4F5C\u64CD\u4F5C\uFF0C\u8BF7\u4FDD\u7559\u4EFB\u52A1\u548C\u8BBE\u7F6E\u3002",
    FONT_CHANGED: "\u6240\u9009\u5B57\u4F53\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u5B57\u4F53\u548C\u9884\u89C8\u3002",
    FONT_UNAVAILABLE: "\u6240\u9009\u5B57\u4F53\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u9009\u62E9\u53EF\u7528\u5B57\u4F53\u3002",
    GENERATION_INSPECT_ONLY: "\u6B64\u5165\u53E3\u4EC5\u68C0\u67E5\u751F\u6210\u65B9\u6848\uFF0C\u4E0D\u80FD\u76F4\u63A5\u6267\u884C\u751F\u6210\u3002",
    GENERATION_PREPARATION_UNAVAILABLE: "\u751F\u6210\u51C6\u5907\u5165\u53E3\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u4FDD\u7559\u5F53\u524D\u65B9\u6848\u3002",
    HUMAN_SOURCE_CHANGED: "\u6307\u5B9A\u7684\u4EBA\u50CF\u7D20\u6750\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u5F53\u524D\u9009\u62E9\u7684\u7D20\u6750\u3002",
    INSTALLED_ASR_DEPENDENCY_UNBOUND: "\u8F6C\u5F55\u8FD0\u884C\u4F9D\u8D56\u672A\u7ED1\u5B9A\uFF0C\u8BF7\u7531\u7EF4\u62A4\u68C0\u67E5\u968F\u5E94\u7528\u63D0\u4F9B\u7684\u7EC4\u4EF6\u3002",
    INVALID_CONTENT: "\u5185\u5BB9\u53C2\u6570\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u6309\u5F53\u524D\u5DE5\u5177\u8BF4\u660E\u4FEE\u6B63\u5BF9\u5E94\u5185\u5BB9\u3002",
    INVALID_RENDER_EVIDENCE: "\u5236\u4F5C\u8BC1\u636E\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u4FDD\u7559\u539F\u4EA7\u7269\u548C\u56DE\u6267\u4F9B\u7EF4\u62A4\u6838\u5BF9\u3002",
    INVALID_RENDER_FACTS: "\u5236\u4F5C\u6D4B\u91CF\u7ED3\u679C\u65E0\u6CD5\u6821\u9A8C\uFF0C\u8BF7\u4FDD\u7559\u539F\u4EA7\u7269\u548C\u6D4B\u91CF\u8BB0\u5F55\u3002",
    INVALID_REQUEST: "\u8BF7\u6C42\u53C2\u6570\u4E0D\u7B26\u5408\u5F53\u524D\u63A5\u53E3\uFF0C\u8BF7\u68C0\u67E5\u5B57\u6BB5\u540D\u79F0\u3001\u7C7B\u578B\u548C\u5141\u8BB8\u503C\u3002",
    INVALID_RESERVATION: "\u5236\u4F5C\u9884\u7559\u8BB0\u5F55\u4E0D\u5339\u914D\uFF0C\u8BF7\u4FDD\u7559\u539F\u4EFB\u52A1\u5E76\u8054\u7CFB\u7EF4\u62A4\u3002",
    INVALID_SOURCE: "\u7D20\u6750\u53C2\u6570\u4E0D\u6B63\u786E\uFF0C\u8BF7\u9009\u62E9\u53EF\u7528\u7D20\u6750\u5E76\u6838\u5BF9\u5176\u6765\u6E90\u3002",
    INVALID_STYLE: "\u6837\u5F0F\u53C2\u6570\u4E0D\u7B26\u5408\u8981\u6C42\uFF0C\u8BF7\u68C0\u67E5\u8BBE\u7F6E\u4E2D\u7684\u7C7B\u578B\u3001\u8303\u56F4\u548C\u9009\u9879\u3002",
    MASTER_NOT_AVAILABLE: "\u5F53\u524D\u7248\u672C\u7684\u6BCD\u7248\u4E0D\u53EF\u7528\uFF0C\u8BF7\u6838\u5BF9\u539F\u5236\u4F5C\u7ED3\u679C\u3002",
    MEMBER_CHANGED: "\u8D26\u53F7\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5728\u5F53\u524D\u8D26\u53F7\u4E0B\u91CD\u65B0\u8BFB\u53D6\u4EFB\u52A1\u3002",
    OPERATION_ID_REQUIRED: "\u7F3A\u5C11\u64CD\u4F5C\u6807\u8BC6\uFF0C\u8BF7\u4ECE\u539F\u4EFB\u52A1\u7684\u53D7\u63A7\u5165\u53E3\u7EE7\u7EED\uFF0C\u4E0D\u8981\u7F16\u9020\u6807\u8BC6\u3002",
    PERSISTENCE_BINDING_UI_ONLY: "\u6B64\u8BBE\u7F6E\u7ED1\u5B9A\u53EA\u80FD\u7531\u5F53\u524D\u754C\u9762\u8BFB\u53D6\u3002",
    PLAN_IMPACT_UNAVAILABLE: "\u6682\u65F6\u65E0\u6CD5\u6838\u5BF9\u65B9\u6848\u5F71\u54CD\u8303\u56F4\uFF0C\u8BF7\u4FDD\u7559\u8349\u7A3F\u3002",
    PLAN_INSPECTION_UNAVAILABLE: "\u65B9\u6848\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u4FDD\u7559\u8349\u7A3F\u3002",
    PREVIEW_NOT_FOUND: "\u672A\u627E\u5230\u6307\u5B9A\u9884\u89C8\uFF0C\u8BF7\u6838\u5BF9\u8349\u7A3F\u53CA\u5176\u9884\u89C8\u8BB0\u5F55\u3002",
    PREVIEW_STALE: "\u8BBE\u7F6E\u5DF2\u53D8\u5316\uFF0C\u539F\u9884\u89C8\u4E0D\u518D\u5BF9\u5E94\u5F53\u524D\u8349\u7A3F\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002",
    PREVIEW_TOO_LARGE: "\u9884\u89C8\u5185\u5BB9\u8D85\u8FC7\u5F53\u524D\u9650\u5236\uFF0C\u8BF7\u7F29\u5C0F\u672C\u6B21\u9884\u89C8\u8303\u56F4\u3002",
    RENDERER_CHANGED: "\u5236\u4F5C\u7EC4\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u7531\u7EF4\u62A4\u6838\u5BF9\u8FD0\u884C\u7ED1\u5B9A\u3002",
    RENDER_COMMIT_UNKNOWN: "\u5236\u4F5C\u7ED3\u679C\u662F\u5426\u5DF2\u767B\u8BB0\u5C1A\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u67E5\u8BE2\u539F\u64CD\u4F5C\uFF0C\u4E0D\u8981\u91CD\u590D\u5236\u4F5C\u3002",
    RENDER_EVIDENCE_CHANGED: "\u5236\u4F5C\u8BC1\u636E\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u4FDD\u7559\u539F\u6587\u4EF6\u5E76\u6838\u5BF9\u6765\u6E90\u3002",
    RENDER_EVIDENCE_REQUIRED: "\u7F3A\u5C11\u5236\u4F5C\u8BC1\u636E\uFF0C\u8BF7\u6838\u5BF9\u539F\u64CD\u4F5C\u7684\u4EA7\u7269\u4E0E\u56DE\u6267\u3002",
    RENDER_EVIDENCE_TOO_LARGE: "\u5236\u4F5C\u8BC1\u636E\u8D85\u8FC7\u5F53\u524D\u5927\u5C0F\u9650\u5236\uFF0C\u8BF7\u4EA4\u7EF4\u62A4\u68C0\u67E5\u539F\u8BB0\u5F55\u3002",
    RENDER_FAILED: "\u5236\u4F5C\u672A\u5B8C\u6210\uFF0C\u8BF7\u67E5\u770B\u5931\u8D25\u9636\u6BB5\u5E76\u4FDD\u7559\u539F\u64CD\u4F5C\u53CA\u5DF2\u6709\u4EA7\u7269\u3002",
    RENDER_REQUEST_CHANGED: "\u5236\u4F5C\u8BF7\u6C42\u4E0E\u51BB\u7ED3\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u4FDD\u7559\u539F\u64CD\u4F5C\u5E76\u6838\u5BF9\u8BBE\u7F6E\u3002",
    RENDER_TARGET_INCOMPLETE: "\u90E8\u5206\u5236\u4F5C\u76EE\u6807\u7F3A\u5C11\u7ED3\u679C\uFF0C\u8BF7\u4FDD\u7559\u5DF2\u5B8C\u6210\u4EA7\u7269\u5E76\u68C0\u67E5\u672A\u5B8C\u6210\u9879\u3002",
    SAMPLE_PREVIEW_ONLY: "\u6B64\u6837\u672C\u4EC5\u53EF\u7528\u4E8E\u9884\u89C8\uFF0C\u6B63\u5F0F\u5236\u4F5C\u8BF7\u9009\u62E9\u771F\u5B9E\u7D20\u6750\u3002",
    SNAPSHOT_CHANGED: "\u51BB\u7ED3\u8BBE\u7F6E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u539F\u4EFB\u52A1\u548C\u7248\u672C\uFF0C\u4E0D\u8981\u8986\u76D6\u65E7\u5FEB\u7167\u3002",
    SOURCE_CHANGED: "\u7D20\u6750\u6587\u4EF6\u6216\u6821\u9A8C\u503C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u5F53\u524D\u5B9E\u9645\u7D20\u6750\u3002",
    SOURCE_NOT_AUTHORIZED: "\u5F53\u524D\u4EFB\u52A1\u65E0\u6743\u8BFB\u53D6\u8BE5\u7D20\u6750\uFF0C\u8BF7\u901A\u8FC7\u73B0\u6709\u7D20\u6750\u5165\u53E3\u9009\u62E9\u53EF\u7528\u6587\u4EF6\u3002",
    SOURCE_UPLOAD_UI_ONLY: "\u8BF7\u901A\u8FC7\u5F53\u524D\u754C\u9762\u7684\u7D20\u6750\u5165\u53E3\u9009\u62E9\u6216\u4E0A\u4F20\u6587\u4EF6\u3002",
    SUBTITLE_RATIO_DIMENSIONS_MISMATCH: "\u5B57\u5E55\u6BD4\u4F8B\u4E0E\u753B\u5E03\u5C3A\u5BF8\u4E0D\u5339\u914D\uFF0C\u8BF7\u6838\u5BF9\u76EE\u6807\u6BD4\u4F8B\u548C\u5C3A\u5BF8\u3002",
    SUBTITLE_SAMPLE_RATIO_MISMATCH: "\u5B57\u5E55\u9884\u89C8\u6837\u672C\u4E0E\u6240\u9009\u6BD4\u4F8B\u4E0D\u5339\u914D\uFF0C\u8BF7\u9009\u62E9\u5BF9\u5E94\u6BD4\u4F8B\u7684\u6837\u672C\u3002",
    TASK_BASELINE_MIGRATION_REQUIRED: "\u65E7\u4EFB\u52A1\u7F3A\u5C11\u5F53\u524D\u6240\u9700\u57FA\u7EBF\uFF0C\u8BF7\u4EA4\u7EF4\u62A4\u5904\u7406\u5E76\u4FDD\u7559\u5386\u53F2\u3002",
    TASK_BINDING_CONFLICT: "\u4EFB\u52A1\u7ED1\u5B9A\u4E0E\u5F53\u524D\u4E0A\u4E0B\u6587\u51B2\u7A81\uFF0C\u8BF7\u6838\u5BF9\u539F\u4EFB\u52A1\u3002",
    TASK_CREATION_TOOL_REQUIRED: "\u8BF7\u901A\u8FC7\u73B0\u6709\u4EFB\u52A1\u521B\u5EFA\u5165\u53E3\u53D6\u5F97\u771F\u5B9E\u4EFB\u52A1\uFF0C\u518D\u7EE7\u7EED\u5236\u4F5C\u3002",
    TASK_HISTORY_UNAVAILABLE: "\u4EFB\u52A1\u5386\u53F2\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u4FDD\u7559\u5F53\u524D\u8BB0\u5F55\uFF0C\u4E0D\u8981\u65B0\u5EFA\u66FF\u4EE3\u4EFB\u52A1\u3002",
    TASK_NOT_OWNED: "\u6B64\u4EFB\u52A1\u4E0D\u5C5E\u4E8E\u5F53\u524D\u8D26\u53F7\u6216\u4F1A\u8BDD\uFF0C\u8BF7\u6253\u5F00\u5BF9\u5E94\u7684\u4EFB\u52A1\u3002",
    TASK_VERSION_NOT_FOUND: "\u672A\u627E\u5230\u6307\u5B9A\u7248\u672C\uFF0C\u8BF7\u8BFB\u53D6\u539F\u4EFB\u52A1\u7684\u6709\u6548\u7248\u672C\u3002",
    TASK_WORKSPACE_CHANGED: "\u4EFB\u52A1\u5DE5\u4F5C\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u539F\u4EFB\u52A1\u4E0E\u7D20\u6750\u6240\u5728\u4F4D\u7F6E\u3002",
    TRANSCRIPT_INVALID: "\u8F6C\u5F55\u5185\u5BB9\u6216\u65F6\u95F4\u8F74\u4E0D\u7B26\u5408\u8981\u6C42\uFF0C\u8BF7\u6838\u5BF9\u539F\u8F6C\u5F55\u7ED3\u679C\u3002",
    TRANSCRIPT_NOT_AVAILABLE: "\u6307\u5B9A\u8F6C\u5F55\u7ED3\u679C\u4E0D\u53EF\u7528\uFF0C\u8BF7\u6838\u5BF9\u5DF2\u6709\u8F6C\u5F55\u5F15\u7528\u3002",
    TRANSCRIPT_TOO_LARGE: "\u8F6C\u5F55\u6570\u636E\u8D85\u8FC7\u5F53\u524D\u9650\u5236\uFF0C\u8BF7\u4EA4\u7EF4\u62A4\u68C0\u67E5\uFF0C\u4E0D\u8981\u622A\u65AD\u8BCD\u65F6\u95F4\u8F74\u3002",
    VIDEO_SETTINGS_FAILED: "\u89C6\u9891\u8BBE\u7F6E\u64CD\u4F5C\u672A\u5B8C\u6210\uFF0C\u8BF7\u4FDD\u7559\u5F53\u524D\u8349\u7A3F\u5E76\u67E5\u770B\u539F\u64CD\u4F5C\u8BE6\u60C5\u3002",
    ASR_RESULT_QUERY_REQUIRED: "\u8BF7\u5148\u67E5\u8BE2\u539F\u8F6C\u5F55\u7ED3\u679C\uFF0C\u786E\u8BA4\u72B6\u6001\u540E\u518D\u7EE7\u7EED\u3002",
    ASR_CANCELLED: "\u8F6C\u5F55\u5DF2\u53D6\u6D88\uFF0C\u5DF2\u6709\u8BB0\u5F55\u4FDD\u7559\uFF1B\u53D6\u6D88\u4E0D\u4EE3\u8868\u8F6C\u5F55\u5B8C\u6210\u3002",
    ASR_WRITER_EXIT_UNCONFIRMED: "\u5C1A\u672A\u786E\u8BA4\u8F6C\u5F55\u5199\u5165\u5DF2\u505C\u6B62\uFF0C\u8BF7\u67E5\u8BE2\u539F\u64CD\u4F5C\uFF0C\u4E0D\u8981\u91CD\u8BD5\u3002",
    ASR_EMPTY_RESULT: "\u8F6C\u5F55\u672A\u53D6\u5F97\u6709\u6548\u6587\u5B57\uFF0C\u8BF7\u6838\u5BF9\u97F3\u8F68\u53CA\u539F\u5904\u7406\u8BB0\u5F55\u3002",
    ASR_RESULT_NOT_COMMITTED: "\u8F6C\u5F55\u7ED3\u679C\u5C1A\u672A\u786E\u8BA4\u767B\u8BB0\uFF0C\u8BF7\u67E5\u8BE2\u539F\u64CD\u4F5C\u3002",
    DURATION_UNACHIEVABLE: "\u5F53\u524D\u5B89\u5168\u526A\u5207\u8303\u56F4\u65E0\u6CD5\u8FBE\u5230\u76EE\u6807\u65F6\u957F\uFF0C\u8BF7\u6838\u5BF9\u53EF\u8FBE\u8303\u56F4\u5E76\u8C03\u6574\u76EE\u6807\u3002",
    READ_FAILED: "\u8BFB\u53D6\u5931\u8D25\uFF0C\u5F53\u524D\u8349\u7A3F\u4FDD\u7559\uFF0C\u8BF7\u68C0\u67E5\u8FDE\u63A5\u72B6\u6001\u3002",
    WRITE_UNCERTAIN: "\u5199\u5165\u7ED3\u679C\u5C1A\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u8BFB\u53D6\u539F\u72B6\u6001\uFF0C\u4E0D\u8981\u518D\u6B21\u4FDD\u5B58\u6216\u91CD\u65B0\u5236\u4F5C\u3002",
    CONTEXT_BIND_FAILED: "\u65E0\u6CD5\u7ED1\u5B9A\u5F53\u524D\u4EFB\u52A1\u4E0A\u4E0B\u6587\uFF0C\u8BF7\u6838\u5BF9\u6240\u9009\u4EFB\u52A1\u3002",
    CLIP_EDGE_CROSSES_WORD: "\u526A\u5207\u8FB9\u754C\u843D\u5728\u8BCD\u5185\uFF0C\u8BF7\u5C06\u8FB9\u754C\u8C03\u6574\u5230\u5B8C\u6574\u8BCD\u4E4B\u95F4\u3002",
    // PRD-defined messages only; presence here does not enable a renderer capability.
    EDIT_HDR_SOURCE_UNSUPPORTED: "\u8BE5\u89C6\u9891\u4E3A HDR \u683C\u5F0F\uFF0C\u8BF7\u5728\u76F8\u673A\u4E2D\u5173\u95ED HDR \u540E\u91CD\u65B0\u62CD\u6444\uFF0C\u6216\u5BFC\u51FA SDR \u7248\u672C",
    EDIT_COLOR_ORIGINAL_ONLY: "\u672C\u7248\u672C\u4EC5\u652F\u6301\u539F\u8272\u8F93\u51FA\uFF0C\u8C03\u8272\u529F\u80FD\u5C06\u5728\u540E\u7EED\u7248\u672C\u63D0\u4F9B\u3002",
    EDIT_SOURCE_PROBE_FAILED: "\u65E0\u6CD5\u786E\u8BA4\u89C6\u9891\u6D41\u548C\u65F6\u95F4\u4FE1\u606F\uFF0C\u8BF7\u68C0\u67E5\u6E90\u89C6\u9891\u3002",
    EDIT_DISK_SPACE_LOW: "\u53EF\u7528\u78C1\u76D8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8BF7\u91CA\u653E\u7A7A\u95F4\u6216\u9009\u62E9\u5176\u4ED6\u8F93\u51FA\u76EE\u5F55\u3002",
    MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE: "\u5A92\u4F53\u4E0A\u4F20\u524D\u7684\u73AF\u5883\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u4FDD\u7559\u539F\u7D20\u6750\u3002",
    MEDIA_UPLOAD_SIZE_INVALID: "\u65E0\u6CD5\u786E\u8BA4\u7D20\u6750\u5927\u5C0F\uFF0C\u5C1A\u672A\u5F00\u59CB\u4E0A\u4F20\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u539F\u7D20\u6750\u3002",
    MEDIA_UPLOAD_SIZE_MISMATCH: "\u7D20\u6750\u5927\u5C0F\u5728\u8BFB\u53D6\u4E2D\u53D1\u751F\u53D8\u5316\uFF0C\u4E0A\u4F20\u5DF2\u505C\u6B62\uFF0C\u8BF7\u6838\u5BF9\u539F\u7D20\u6750\u3002",
    MEDIA_UPLOAD_SESSION_CHANGED: "\u4E0A\u4F20\u671F\u95F4\u8D26\u53F7\u6216\u5BF9\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5728\u539F\u8D26\u53F7\u4E0B\u6838\u5BF9\u7D20\u6750\u3002",
    EDIT_DISK_SPACE_CHECK_FAILED: "\u65E0\u6CD5\u8BFB\u53D6\u78C1\u76D8\u7A7A\u95F4\uFF0C\u4E0A\u4F20\u524D\u68C0\u67E5\u672A\u901A\u8FC7\uFF0C\u8BF7\u68C0\u67E5\u76EE\u5F55\u6743\u9650\u3002",
    RENDER_TIMEOUT: "\u672C\u5730\u5A92\u4F53\u5904\u7406\u8D85\u65F6\uFF0C\u8BF7\u67E5\u770B\u539F\u4EFB\u52A1\u72B6\u6001\u3002"
  };
  function videoErrorMessage(code) {
    return typeof code === "string" && Object.hasOwn(videoErrorMessages, code) ? videoErrorMessages[code] : "\u64CD\u4F5C\u672A\u5B8C\u6210\uFF0C\u6682\u672A\u8BC6\u522B\u5177\u4F53\u539F\u56E0\uFF1B\u8BF7\u4FDD\u7559\u539F\u4EFB\u52A1\u548C\u7ED3\u679C\u5E76\u8054\u7CFB\u7EF4\u62A4\u3002";
  }
  var mediaExpectedValues = {
    COVER_FRAME_REQUIRED: "\u5F53\u524D\u7D20\u6750\u5185\u660E\u786E\u9009\u5E27\uFF1A\u666E\u901A\u5236\u4F5C\u6309\u539F\u7D20\u6750\uFF0C\u62FC\u63A5\u6309\u7EC4\u5408\u6E90\uFF0C\u7EAF\u5C01\u9762\u4FEE\u8BA2\u6309\u5DF2\u6709\u6210\u7247",
    EDIT_INGEST_CONTRACT_INVALID: "\u8BF7\u6C42\u3001\u5A92\u4F53\u8FD0\u884C\u7EC4\u4EF6\u3001\u7B56\u7565\u4E0E\u6821\u9A8C\u8BB0\u5F55\u4E00\u81F4",
    EDIT_INGEST_AUDIO_REQUIRED: "\u542B\u53EF\u8BFB\u53D6\u97F3\u8F68\u7684\u89C6\u9891\u7D20\u6750",
    EDIT_INGEST_FRAME_RATE_INVALID: "\u53EF\u9A8C\u8BC1\u7684\u5E27\u7387\u4E0E\u5E27\u65F6\u95F4\u6233",
    EDIT_INGEST_CLOCK_INVALID: "\u6E90\u89C6\u9891\u4E0E\u5DE5\u4F5C\u526F\u672C\u5177\u6709\u4E00\u81F4\u3001\u53EF\u9A8C\u8BC1\u7684\u97F3\u89C6\u9891\u65F6\u95F4\u8F74",
    EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: "\u5DE5\u4F5C\u526F\u672C\u97F3\u8F68\u53EF\u539F\u6837\u590D\u5236\uFF0C\u89E3\u7801\u5185\u5BB9\u4E0E\u65F6\u957F\u6821\u9A8C\u901A\u8FC7",
    EDIT_INGEST_CACHE_INVALID: "\u7F13\u5B58\u6587\u4EF6\u8EAB\u4EFD\u3001\u5185\u5BB9\u54C8\u5E0C\u53CA\u5F53\u524D\u5BFC\u5165\u8BF7\u6C42\u5B8C\u5168\u5339\u914D",
    EDIT_INGEST_WORKER_FAILED: "\u5BFC\u5165\u8FDB\u7A0B\u5B8C\u6210\u5E76\u8FD4\u56DE\u4E0E\u539F\u8BF7\u6C42\u7ED1\u5B9A\u7684\u6709\u6548\u7ED3\u679C",
    EDIT_HDR_SOURCE_UNSUPPORTED: "\u5F53\u524D\u5A92\u4F53\u8FD0\u884C\u7EC4\u4EF6\u652F\u6301\u7684 SDR \u89C6\u9891\u7D20\u6750",
    EDIT_COLOR_ORIGINAL_ONLY: "color.mode = original\uFF08\u539F\u8272\uFF09",
    EDIT_DURATION_OR_FRAME_LIMIT: "\u89C6\u9891\u4E0D\u8D85\u8FC7 600 \u79D2\u300160 \u5E27\u6BCF\u79D2\u548C 36000 \u5E27",
    EDIT_AUDIO_RESOURCE_LIMIT: "\u539F\u751F\u97F3\u8F68\u89E3\u7801\u540E\u7684\u6570\u636E\u4E0D\u8D85\u8FC7 256 MiB",
    EDIT_DISK_SPACE_LOW: "\u7D20\u6750\u5BFC\u5165\u4E0E\u5236\u4F5C\u6240\u9700\u7684\u4E34\u65F6\u7A7A\u95F4\u53CA\u8F93\u51FA\u7A7A\u95F4\u5145\u8DB3",
    RENDER_TIMEOUT: "\u5728\u539F\u64CD\u4F5C\u7684\u603B\u65F6\u95F4\u9884\u7B97\u5185\u5B8C\u6210\u672C\u5730\u5A92\u4F53\u5904\u7406",
    RENDER_CANCELLED: "\u6838\u9A8C\u539F\u64CD\u4F5C\u53D6\u6D88\u53CA\u4E34\u65F6\u6587\u4EF6\u4FDD\u7559\u72B6\u6001\u540E\uFF0C\u518D\u51B3\u5B9A\u540E\u7EED\u64CD\u4F5C"
  };
  var fields = new Set(errorFieldPaths);
  var produceFields = /* @__PURE__ */ new Set([
    "title",
    "coverSubtitle",
    "coverFrameSeconds",
    "covers",
    "selectionPlan.ranges[].startSeconds",
    "selectionPlan.ranges[].endSeconds"
  ]);
  var expectedValues = /* @__PURE__ */ new Set([
    ...schemaExpectations,
    "\u4EC5\u5305\u542B request \u5BF9\u8C61\u7684\u5DE5\u5177\u53C2\u6570",
    "\u5FC5\u586B\u5B57\u6BB5",
    "\u53EA\u5305\u542B\u8BE5 action \u58F0\u660E\u7684\u5B57\u6BB5",
    "\u6240\u9009\u7F16\u8F91\u5206\u652F\u4E0D\u5141\u8BB8\u8BE5\u5B57\u6BB5",
    "\u6240\u9009\u7F16\u8F91\u5206\u652F\u7684\u5FC5\u586B\u5B57\u6BB5",
    "\u6070\u597D\u4E00\u79CD\u58F0\u660E\u7684\u7ED3\u6784\uFF0C\u4E0D\u80FD\u6DF7\u7528\u4E0D\u540C\u5206\u652F",
    "\u7B26\u5408\u8BE5 action \u7684\u53C2\u6570\u7ED3\u6784",
    "render",
    "\u4F7F\u7528 video_settings_render \u6267\u884C render",
    "\u6B63\u7684\u5B89\u5168\u6574\u6570",
    "\u89C4\u8303\u7684\u7EDD\u5BF9\u6587\u4EF6\u8DEF\u5F84",
    "\u89C4\u8303\u7684\u7EDD\u5BF9\u76EE\u5F55\u8DEF\u5F84",
    "\u5B9E\u9645\u6587\u4EF6\u7684 64 \u4F4D\u5C0F\u5199 SHA-256",
    "1 \u81F3 10 \u4E2A\u76EE\u6807",
    "\u6709\u6548\u7684\u5B57\u5E55\u6BD4\u4F8B\u3001\u526A\u8F91\u3001\u751F\u6210\u6216\u5E73\u53F0\u5C01\u9762\u76EE\u6807",
    "\u4E00\u6B21\u5236\u4F5C\u6700\u591A\u4E00\u4E2A\u5B57\u5E55\u6BD4\u4F8B",
    "\u672C\u5730\u5B57\u5E55\u3001\u526A\u8F91\u6216\u5C01\u9762\uFF1B\u751F\u6210\u65B9\u6848\u4F7F\u7528 inspectPlan",
    "\u5927\u4E8E\u6216\u7B49\u4E8E 0 \u7684\u6709\u9650\u79D2\u6570",
    "0 <= startSeconds < endSeconds\uFF0C\u5747\u4E3A\u6709\u9650\u79D2\u6570\u4E14\u7247\u6BB5\u4E0D\u8D85\u8FC7 600 \u79D2",
    "0 <= startSeconds < endSeconds\uFF0C\u5747\u4E3A\u6709\u9650\u79D2\u6570\u4E14\u8303\u56F4\u4F4D\u4E8E\u5B9E\u9645\u7D20\u6750\u5185",
    "\u6700\u591A 10000 \u5B57\u7B26",
    "\u975E\u7A7A\u5B57\u7B26\u4E32\uFF0C\u6700\u591A 512 \u5B57\u7B26\u4E14\u4E0D\u542B\u63A7\u5236\u5B57\u7B26",
    "\u6700\u591A 4096 \u4E2A Unicode \u5B57\u7B26\uFF1B\u53EA\u5141\u8BB8\u6362\u884C\u7B26 LF\uFF0C\u4E0D\u542B\u5176\u4ED6\u63A7\u5236\u5B57\u7B26\u6216\u672A\u914D\u5BF9\u4EE3\u7406\u5B57\u7B26",
    "\u975E\u7A7A\u6587\u672C\uFF0C\u6700\u591A4096\u4E2AUnicode\u5B57\u7B26\uFF0C\u53EA\u5141\u8BB8LF\u6362\u884C",
    "video \u6216 audio \u4E3A\u4ECE1\u5F00\u59CB\u7684\u8F68\u9053\u5E8F\u53F7"
  ]);
  var basicExpectations = {
    "must be an object": "\u5BF9\u8C61",
    "must be an array": "\u6570\u7EC4",
    "must be a string": "\u5B57\u7B26\u4E32",
    "must be a number": "\u6570\u5B57",
    "must be a finite JSON number": "\u6709\u9650\u6570\u5B57",
    "must be an integer": "\u6574\u6570",
    "must be a boolean": "\u5E03\u5C14\u503C",
    "must be null": "null",
    "must be a lossless JSON value": "\u6709\u6548\u7684 JSON \u503C",
    "must be a lossless JSON object": "\u6709\u6548\u7684 JSON \u5BF9\u8C61",
    "must be a dense lossless JSON array": "\u4E0D\u542B\u7A7A\u9879\u7684\u6709\u6548 JSON \u6570\u7EC4"
  };
  var validationHint = "\u6309 expected \u4FEE\u6B63\u8BE5\u5B57\u6BB5\u540E\uFF0C\u4F7F\u7528\u539F\u64CD\u4F5C\u6807\u8BC6\u91CD\u8BD5\u3002";
  var queryHint = "\u5148\u67E5\u8BE2\u539F\u64CD\u4F5C\u72B6\u6001\uFF1B\u4E0D\u8981\u66F4\u6362\u64CD\u4F5C\u6807\u8BC6\u6216\u81EA\u52A8\u91CD\u8BD5\u3002";
  var preserveHint = "\u6838\u5BF9\u5F53\u524D\u4EFB\u52A1\u548C\u7D20\u6750\uFF1B\u4FDD\u7559\u539F\u64CD\u4F5C\u6807\u8BC6\u53CA\u9519\u8BEF\u8BB0\u5F55\u3002";
  function videoErrorDetails(value) {
    let error = {};
    try {
      if (value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        const descriptors = Object.getOwnPropertyDescriptors(value);
        if (Reflect.ownKeys(descriptors).every((key) => typeof key === "string" && descriptors[key].enumerable && Object.hasOwn(descriptors[key], "value"))) {
          error = Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
        }
      }
    } catch {
    }
    const known = typeof error.code === "string" && Object.hasOwn(videoErrorMessages, error.code);
    const geometryExpected = "\u6709\u6548\u753B\u9762\u5BBD\u9AD8\u3001\u6B63\u50CF\u7D20\u6BD4\u4F8B\u6216\u76F8\u7B26\u663E\u793A\u6BD4\u4F8B\u3001\u6700\u591A\u4E00\u4E2A\u4E14\u89D2\u5EA6\u4E00\u81F4\u7684\u6B63\u4EA4\u65CB\u8F6C\u77E9\u9635";
    if (error.code === "EDIT_INGEST_CLOCK_INVALID" && error.field === "video.geometry" && error.expected === geometryExpected && typeof error.message === "string" && /^素材画面几何校验未通过：(画面宽高|像素比例|显示比例|旋转矩阵数量|旋转矩阵格式|旋转角度与矩阵一致性)；实际 width=(-?[0-9]{1,10}|未知)，height=(-?[0-9]{1,10}|未知)，matrixCount=(-?[0-9]{1,10}|未知)，rotation=(-?[0-9]{1,10}|未知)，sar=([0-9]{1,10}:[0-9]{1,10}|未知)，dar=([0-9]{1,10}:[0-9]{1,10}|未知)。$/.test(error.message)) {
      return {
        message: error.message,
        field: "video.geometry",
        expected: geometryExpected,
        received_type: void 0,
        stage: void 0,
        operationId: void 0,
        hint: preserveHint,
        correctable: false
      };
    }
    const validation = known && error.code === "INVALID_REQUEST";
    let execution;
    try {
      if (error.execution !== null && typeof error.execution === "object")
        execution = Object.getOwnPropertyDescriptor(error.execution, "state")?.value;
    } catch {
    }
    const correctable = validation && error.retryable === true && execution === "NOT_STARTED";
    let field;
    if (known && typeof error.field === "string" && error.field.length <= 240 && /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,63}|\[(?:0|[1-9][0-9]{0,3})\])*$/u.test(error.field) && !/secret|token|password|credential|authorization|api_?key/iu.test(error.field)) {
      const normalized = error.field.replace(/\[\d+\]/gu, "[]");
      if (fields.has(normalized) || produceFields.has(normalized)) field = error.field;
      else {
        const parent = error.field.slice(0, error.field.lastIndexOf("."));
        if (fields.has(parent.replace(/\[\d+\]/gu, "[]"))) field = parent + "\uFF08\u672A\u58F0\u660E\u5B57\u6BB5\uFF09";
      }
    }
    const expected = typeof error.code === "string" && Object.hasOwn(mediaExpectedValues, error.code) ? mediaExpectedValues[error.code] : field !== void 0 && typeof error.expected === "string" ? Object.hasOwn(basicExpectations, error.expected) ? basicExpectations[error.expected] : expectedValues.has(error.expected) ? error.expected : void 0 : void 0;
    const received_type = validation && typeof error.received_type === "string" && ["missing", "null", "boolean", "integer", "number", "string", "array", "object"].includes(error.received_type) ? error.received_type : void 0;
    const stage = known && typeof error.stage === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(error.stage) && !/secret|token|password|credential|authorization|api_?key/iu.test(error.stage) ? error.stage : void 0;
    const operationId = known && typeof error.operationId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(error.operationId) ? error.operationId : void 0;
    const hint = execution !== "NOT_STARTED" && validation ? queryHint : known && (error.hint === queryHint || error.hint === preserveHint) ? error.hint : correctable && field !== void 0 && error.hint === validationHint ? "\u53EF\u4FEE\u6B63\u8BE5\u5B57\u6BB5\uFF1B\u518D\u6B21\u63D0\u4EA4\u4ECD\u987B\u4FDD\u7559\u539F\u64CD\u4F5C\u6807\u8BC6\u5E76\u901A\u8FC7\u539F\u5165\u53E3\u6821\u9A8C\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5\u3002" : void 0;
    return {
      message: videoErrorMessage(error.code),
      field,
      expected,
      received_type,
      stage,
      operationId,
      hint,
      correctable: correctable && field !== void 0
    };
  }
  function videoErrorText(value) {
    const result = videoErrorDetails(value);
    return [
      result.message,
      result.field === void 0 ? void 0 : "\u5B57\u6BB5\uFF1A" + result.field,
      result.expected === void 0 ? void 0 : "\u8981\u6C42\uFF1A" + result.expected,
      result.received_type === void 0 ? void 0 : "\u6536\u5230\u7C7B\u578B\uFF1A" + result.received_type,
      result.stage === void 0 ? void 0 : "\u9636\u6BB5\uFF1A" + result.stage,
      result.operationId === void 0 ? void 0 : "\u539F\u64CD\u4F5C\uFF1A" + result.operationId,
      result.hint
    ].filter(Boolean).join("\uFF1B");
  }
  function mediaUploadErrorMessage(code, details) {
    const message = videoErrorMessage(code);
    if (code !== "EDIT_DISK_SPACE_LOW" || details === null || typeof details !== "object") return message;
    const required = Object.getOwnPropertyDescriptor(details, "requiredBytes")?.value;
    const available = Object.getOwnPropertyDescriptor(details, "availableBytes")?.value;
    if (typeof required !== "number" || !Number.isSafeInteger(required) || required < 0 || typeof available !== "number" || !Number.isSafeInteger(available) || available < 0) return message;
    return `${message}\u6240\u9700 ${(required / 1e9).toFixed(2)} GB\uFF0C\u5F53\u524D\u53EF\u7528 ${(available / 1e9).toFixed(2)} GB\u3002`;
  }
  return __toCommonJS(video_error_messages_exports);
})();
// END GENERATED ED12 ERROR PRESENTATION
    const META_KIND = "baishang.delivery-result.v1";
    const TURN_DATA_KEY = "baishang-delivery-results";
    const PROJECTION_KEY = "baishangDeliveryResults";
    const MAX_PROJECTED_TURNS = 64;
    const ACTION_ROUTE = "/api/baishang/delivery-results/action";
    const DOWNLOAD_ROUTE = "/api/baishang/delivery-results/download";
    const NS = "baishangDeliveryResults";

// Production is independent of content QC and publication. Historical v1
// reports retain their original contract; these records describe Host outcomes.
// BEGIN GENERATED SHARED PRODUCTION RECORD
var DeliveryProduction = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // lib/production-record.js
  var production_record_exports = {};
  __export(production_record_exports, {
    PRODUCTION_META: () => PRODUCTION_META,
    PRODUCTION_SCHEMA: () => PRODUCTION_SCHEMA,
    PRODUCTION_TEXT: () => PRODUCTION_TEXT,
    isSingleFinalArtifact: () => isSingleFinalArtifact,
    productionRecordFromEvent: () => productionRecordFromEvent,
    validArtifactGraph: () => validArtifactGraph,
    validProductionRecord: () => validProductionRecord
  });
  var PRODUCTION_SCHEMA = "baishang-delivery-tool-payload.v2";
  var PRODUCTION_META = "baishang.delivery-production.v1";
  var PRODUCTION_TEXT = Object.freeze({
    PRODUCED_LOCAL_ASSETS: ["\u672C\u5730\u7D20\u6750\u5DF2\u4EA7\u51FA\u3002", "\u672C\u6B21\u7248\u672C\u7684\u672C\u5730\u7D20\u6750\u53EF\u76F4\u63A5\u6253\u5F00\uFF1B\u5C1A\u672A\u53D1\u5E03\uFF0C\u65E7\u7248\u672C\u6587\u4EF6\u4ECD\u4FDD\u7559\u3002"],
    PRODUCED_LOCAL: ["\u89C6\u9891\u5DF2\u4EA7\u51FA\u3002", "\u5DF2\u5B8C\u6210\u7684\u6587\u4EF6\u53EF\u76F4\u63A5\u6253\u5F00\uFF1B\u8D28\u68C0\u3001\u5B57\u5E55\u3001\u5C01\u9762\u548C\u53D1\u5E03\u72B6\u6001\u5206\u522B\u5217\u51FA\u3002"],
    PRODUCTION_FAILED: ["\u672C\u6B21\u5904\u7406\u5931\u8D25\uFF0C\u5DF2\u6709\u6210\u679C\u4ECD\u4FDD\u7559\u3002", "\u5931\u8D25\u4E0D\u6539\u53D8\u539F\u6587\u4EF6\u6216\u65E2\u6709\u53D1\u5E03\u7ED3\u679C\uFF1B\u6309\u5206\u9879\u72B6\u6001\u7EE7\u7EED\u539F\u4EFB\u52A1\u3002"],
    PROCESSING: ["\u4EFB\u52A1\u5904\u7406\u4E2D\uFF0C\u5DF2\u6709\u6210\u679C\u53EF\u67E5\u770B\u3002", "\u540E\u7EED\u5904\u7406\u7ED3\u679C\u5C06\u66F4\u65B0\u540C\u4E00\u4EFB\u52A1\u4EA4\u4ED8\u5361\u3002"]
  });
  var productionObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  var productionText = (v, n = 512) => typeof v === "string" && v.trim().length > 0 && v.length <= n;
  var productionSha = (v) => /^[a-f0-9]{64}$/u.test(v ?? "");
  var states = /* @__PURE__ */ new Set(["PASS", "FAIL", "BLOCKED", "NEEDS_REVIEW", "NOT_RUN", "NOT_VERIFIED", "NOT_APPLICABLE", "AVAILABLE"]);
  var publication = /* @__PURE__ */ new Set(["NOT_REQUESTED", "NOT_SUBMITTED", "SUBMITTED", "UNDER_REVIEW", "PUBLISHED_VERIFIED", "REJECTED", "REMOVED", "UNKNOWN", "VERIFICATION_BLOCKED"]);
  var productionEvidence = (value) => value === null || productionObject(value) && (productionText(value.path) && productionSha(value.sha256) || productionText(value.tool) && productionText(value.call_id));
  var isSingleFinalArtifact = (value) => value?.kind === "video" && value.role === "final-video" && value.renderGraphVersion === 1;
  function validArtifactGraph(artifacts, sourceSha256) {
    if (!Array.isArray(artifacts)) return false;
    const marked = artifacts.filter((a) => a && Object.hasOwn(a, "renderGraphVersion"));
    if (!marked.length) return true;
    return marked.length === 1 && isSingleFinalArtifact(marked[0]) && productionSha(sourceSha256) && marked[0].parentSha256 === sourceSha256 && marked[0].sha256 !== sourceSha256 && artifacts.filter((a) => ["video", "master"].includes(a?.kind)).length === 1 && artifacts.filter((a) => a?.kind === "receipt" && a.role === "editing").length === 1 && new Set(artifacts.map((a) => a?.path)).size === artifacts.length;
  }
  function validRenderBinding(render, record) {
    if (!productionObject(render) || !productionText(render.session_id) || !productionSha(render.request_sha256) || !Number.isSafeInteger(render.version) || render.version < 1 || !(render.redo_of_version === null || Number.isSafeInteger(render.redo_of_version) && render.redo_of_version > 0 && render.redo_of_version < render.version) || !productionObject(render.snapshot) || !productionText(render.snapshot.id) || !productionText(render.snapshot.path, 1024) || !productionSha(render.snapshot.sha256) || !productionSha(render.snapshot.file_sha256) || !productionObject(render.manifest) || !productionText(render.manifest.path, 1024) || !productionSha(render.manifest.sha256) || !Array.isArray(render.artifacts) || !render.artifacts.length || new Set(render.artifacts.map((a) => a?.path)).size !== render.artifacts.length || !validArtifactGraph(render.artifacts, render.source_sha256)) return false;
    return render.artifacts.every((a) => productionObject(a) && ["video", "master", "cover", "preview", "audio", "transcript", "subtitle", "receipt"].includes(a.kind) && productionText(a.path, 1024) && productionSha(a.sha256) && (["video", "master", "cover", "preview"].includes(a.kind) ? Number.isSafeInteger(a.width) && a.width > 0 && Number.isSafeInteger(a.height) && a.height > 0 : Number.isSafeInteger(a.bytes) && a.bytes >= 0) && record.files.some((f) => f.path === a.path && f.sha256 === a.sha256 && f.kind === (a.kind === "cover" ? "image" : a.kind)) && (a.kind !== "cover" || /^[a-z][a-z0-9_]{0,63}$/u.test(a.platform ?? "") && ["vertical", "horizontal"].includes(a.orientation)) && (a.kind !== "preview" || productionSha(a.parentSha256) && (["before-editing", "before-editing-video"].includes(a.role) ? productionSha(render.source_sha256) && a.parentSha256 === render.source_sha256 : ["after-editing", "after-editing-video"].includes(a.role) ? render.artifacts.some((p) => (p.kind === "master" && p.role === "edited-master" || isSingleFinalArtifact(p)) && p.sha256 === a.parentSha256) : a.role === "clean-cover-frame" ? productionSha(render.source_sha256) && a.parentSha256 === render.source_sha256 && /\.png$/iu.test(a.path) && render.artifacts.some(isSingleFinalArtifact) && render.artifacts.some((p) => p.kind === "cover") : render.artifacts.some((p) => ["video", "cover"].includes(p.kind) && p.sha256 === a.parentSha256))) && (a.kind !== "video" || a.role !== "final-video" || isSingleFinalArtifact(a) || render.artifacts.some((p) => p.kind === "master" && p.role === "edited-master" && p.sha256 === a.parentSha256)));
  }
  function validProductionRecord(record) {
    if (record?.work_ref !== void 0) {
      const ref = record.work_ref;
      if (!productionObject(ref) || Object.keys(ref).sort().join(",") !== "displayId,operationId,version,workId" || !["workId", "displayId", "operationId"].every((k) => productionText(ref[k])) || !Number.isSafeInteger(ref.version) || ref.version < 1) return false;
    }
    if (!productionObject(record) || record.schema_version !== PRODUCTION_SCHEMA || !productionText(record.task_id) || record.source_input_path !== null || !productionSha(record.source_input_sha256) || !PRODUCTION_TEXT[record.status] || record.headline !== PRODUCTION_TEXT[record.status][0] || record.summary !== PRODUCTION_TEXT[record.status][1]) return false;
    const p = record.production;
    if (!productionObject(p) || !productionText(p.tool) || !productionText(p.call_id) || !productionText(p.observed_at, 64) || !Number.isFinite(Date.parse(p.observed_at)) || !(p.error_code === null || productionText(p.error_code, 160)) || !Array.isArray(p.checks) || p.checks.length > 24 || p.checks.some((c) => !productionObject(c) || !productionText(c.name, 80) || !states.has(c.status) || (!productionEvidence(c.evidence) || ["PASS", "FAIL", "AVAILABLE"].includes(c.status) && c.evidence === null))) return false;
    if (!(p.specs === null || productionObject(p.specs) && Number.isFinite(p.specs.duration) && p.specs.duration > 0 && Number.isSafeInteger(p.specs.width) && p.specs.width > 0 && Number.isSafeInteger(p.specs.height) && p.specs.height > 0 && productionText(p.specs.video_codec, 64))) return false;
    if (!Array.isArray(record.files) || record.files.some((f) => !productionObject(f) || !["label", "path", "name", "kind", "mime", "icon", "token"].every((k) => productionText(f[k], 1024)) || !productionSha(f.sha256) || !Number.isSafeInteger(f.size) || f.size < 0 || !Number.isSafeInteger(f.mtimeMs) || f.mtimeMs < 0)) return false;
    if (!(p.video_sha256 === null || productionSha(p.video_sha256) && record.files.some((f) => f.kind === "video" && f.sha256 === p.video_sha256))) return false;
    if (p.render !== void 0 && (!validRenderBinding(p.render, record) || p.video_sha256 !== (p.render.artifacts.find((a) => a.kind === "video")?.sha256 ?? null))) return false;
    if (record.status === "PRODUCED_LOCAL_ASSETS" && (!p.render || !p.render.artifacts.some((a) => a.kind === "cover") || !record.files.length || p.video_sha256 !== null || record.files.some((f) => f.kind === "video"))) return false;
    if (record.status === "PRODUCED_LOCAL" && !record.files.some((f) => f.kind === "video")) return false;
    if (!Array.isArray(record.platforms) || record.platforms.length > 128 || new Set(record.platforms.map((p2) => p2?.platform)).size !== record.platforms.length) return false;
    return record.platforms.every((p2) => productionObject(p2) && /^[a-z][a-z0-9_]{0,63}$/u.test(p2.platform ?? "") && typeof p2.selected === "boolean" && publication.has(p2.status) && (p2.submitted === void 0 || typeof p2.submitted === "boolean") && (p2.video_sha256 === void 0 || p2.video_sha256 === null || productionSha(p2.video_sha256)) && (p2.selected ? p2.status !== "NOT_REQUESTED" : p2.status === "NOT_REQUESTED") && productionObject(p2.cover) && states.has(p2.cover.status) && productionEvidence(p2.cover.evidence) && (!["PASS", "FAIL", "AVAILABLE"].includes(p2.cover.status) || p2.cover.evidence !== null) && productionEvidence(p2.evidence) && (!["PUBLISHED_VERIFIED", "SUBMITTED", "UNDER_REVIEW"].includes(p2.status) || p2.evidence !== null));
  }
  function productionRecordFromEvent(event) {
    const d = event?.data;
    if (event?.type !== "deliverables/presented" || d?.kind !== PRODUCTION_META || !Number.isSafeInteger(event.seq) || event.seq < 0 || !Number.isSafeInteger(d.turn) || d.turn < 0 || !productionText(d.callId) || d.record?.production?.call_id !== d.callId || !validProductionRecord(d.record)) return null;
    return { ...d.record, seq: event.seq };
  }
  return __toCommonJS(production_record_exports);
})();
const {PRODUCTION_SCHEMA,PRODUCTION_META,PRODUCTION_TEXT,validProductionRecord,productionRecordFromEvent}=DeliveryProduction;
// END GENERATED SHARED PRODUCTION RECORD
const productionObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const productionText = (v, n = 512) => typeof v === 'string' && v.trim().length > 0 && v.length <= n;
const productionSha = v => /^[a-f0-9]{64}$/u.test(v ?? '');
// Match the current Host action limit (500) and renderer text contract (120
// Unicode code points). Native maxlength counts UTF-16 units, not characters.
const validSubtitleText = value => productionText(value, 240) && [...value].length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value);
const SUBTITLE_LINE_LIMIT = 12;
const validSubtitleReplacements = (rows, lineLimit = SUBTITLE_LINE_LIMIT) => {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) return false;
  const ranges = Object.hasOwn(rows[0] ?? {}, 'endWordIndex');
  const seen = new Set();
  let lastEnd = -1;
  for (const row of rows) {
    if (!productionObject(row) || !Object.hasOwn(row,'wordIndex') || !Number.isSafeInteger(row.wordIndex) || row.wordIndex < 0 ||
        seen.has(row.wordIndex) || Object.keys(row).length !== (ranges ? 3 : 2) || !Object.hasOwn(row, 'text')) return false;
    if (ranges) {
      if (!Number.isSafeInteger(row.endWordIndex) || row.endWordIndex < row.wordIndex || row.wordIndex <= lastEnd ||
          !(row.text === '' || validSubtitleText(row.text) && [...row.text].length <= lineLimit)) return false;
      lastEnd = row.endWordIndex;
    } else if (!validSubtitleText(row.text)) return false;
    seen.add(row.wordIndex);
  }
  return true;
};
// Pick a real word boundary for a caret in the edited sentence. Ignore punctuation
// for alignment only. Inserted or corrected characters stay in the user's text.
function splitSubtitleAtCaret(words, left, right) {
  const chars = value => Array.from(value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,''));
  const tokens = words.map(word => chars(word.text)), source = tokens.flat();
  const distances = (query, reference) => {
    let row = reference.map((_, i) => i + 1);
    row.unshift(0);
    for (const char of query) {
      const next = [row[0] + 1];
      for (let i = 0; i < reference.length; i++)
        next.push(Math.min(row[i + 1] + 1, next[i] + 1, row[i] + Number(char !== reference[i])));
      row = next;
    }
    return row;
  };
  const before = chars(left), after = chars(right);
  const prefix = distances(before, source), suffix = distances(after.reverse(), [...source].reverse());
  const preferred = source.length * before.length / Math.max(1, before.length + after.length);
  let offset = 0, best = 1, score = Infinity, displacement = Infinity;
  for (let i = 1; i < words.length; i++) {
    offset += tokens[i - 1].length;
    const cost = prefix[offset] + suffix[source.length - offset], delta = Math.abs(offset - preferred);
    if (cost < score || cost === score && delta < displacement) { best = i; score = cost; displacement = delta; }
  }
  return best;
}
const states = new Set(['PASS', 'FAIL', 'BLOCKED', 'NEEDS_REVIEW', 'NOT_RUN', 'NOT_VERIFIED', 'NOT_APPLICABLE', 'AVAILABLE']);
const publication = new Set(['NOT_REQUESTED', 'NOT_SUBMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'PUBLISHED_VERIFIED', 'REJECTED', 'REMOVED', 'UNKNOWN', 'VERIFICATION_BLOCKED']);

const productionEvidence = value => value === null || (productionObject(value) && (
  (productionText(value.path) && productionSha(value.sha256)) ||
  (productionText(value.tool) && productionText(value.call_id))));

    const TOOL_SCHEMA = "baishang-delivery-tool-payload.v1";
    const HEX64 = /^[0-9a-f]{64}$/;
    const TRUSTED_HEADLINES = {
  PRODUCED_LOCAL: "视频已产出。",
      SOURCE_MECHANICAL_QC_PASSED: "源视频机械检查已通过，内容质检尚未完成。",
      COMPLETED_LOCAL: "已完成本地内容交付，尚未发布。",
      WAITING_HUMAN_APPROVAL: "内容包已准备完成，等待人工审批。",
      NEEDS_REVISION: "本版需要返修，已停止进入发布。",
      BLOCKED: "当前任务已停在阻断状态。",
      MIXED: "任务已处理，三平台状态不一致。",
      PUBLISHED_VERIFIED: "已完成生成与三平台发布核验。"
    };
    const TRUSTED_SUMMARIES = {
  PRODUCED_LOCAL: "本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。",
      SOURCE_MECHANICAL_QC_PASSED: "仅记录源视频机械检查通过；不代表无字幕母版、口播一致性、包装、内容质检或发布核验通过。",
      COMPLETED_LOCAL: "本地交付文件和质检状态已通过报告校验；未形成三平台最终公开发布结论。",
      WAITING_HUMAN_APPROVAL: "本地内容包已验证，发布仍等待人工审批。",
      NEEDS_REVISION: "质检或任务状态要求返修，未进入最终发布结论。",
      BLOCKED: "任务处于阻断状态；不得据此认定任何平台已最终公开。",
      MIXED: "各平台结构化状态不一致，按平台逐项展示；不得外推为三平台已发布。",
      PUBLISHED_VERIFIED: "抖音、视频号和快手均已通过固定证据验证器的最终公开核验。"
    };
    const SELECTED_PLATFORM_TEXT = {
      MIXED: ["任务已处理，所选平台状态不一致。", "所选平台结构化状态不一致，按平台逐项展示；不得外推到未请求平台。"],
      PUBLISHED_VERIFIED: ["已完成所选平台发布核验。", "所有且仅有本次请求的平台已通过固定证据验证器的最终公开核验。"]
    };
    const TRUSTED_PLATFORM_DETAILS = {
      "未要求发布": "本报告不包含发布动作。",
      "未提交": "未发现已提交或已公开证据。",
      "等待人工审批": "尚待人工审批。",
      "已提交，非最终公开状态": "仅确认提交，不等于公开发布。",
      "审核中，非最终公开状态": "仍在审核，未形成最终公开证据。",
      "已发布并完成最终公开核验": "最终公开状态已经固定证据验证器核验。",
      "平台已拒绝": "平台拒绝，未形成公开发布。",
      "最终状态核验受阻": "最终公开状态无法完成核验。",
      "状态未知": "没有足够证据判断最终公开状态。"
    };
    // Matches the installed adapter projection; 小红书 remains metadata-only below.
    // An ASCII-shaped name is not proof of an installed publication adapter.
    const TRUSTED_PLATFORM_NAMES = new Set(["抖音", "视频号", "快手", "小红书"]);
    const PLATFORM_KEYS = new Set(["name", "status", "account", "observed_at", "detail", "account_id", "account_nickname", "published_at", "submitted_video_sha256", "cover"]);

    const zh = {
      RESERVED: "待处理", PROCESSING: "处理中", COMPLETED: "已完成", FAILED: "失败", search: "搜索编号或标题", allStates: "全部状态", fromDate: "起始日期", toDate: "截止日期", searchApply: "查询",
      invalidDateFilter: "请输入有效日期（0001–9999 年），截止日期不能早于起始日期。",
      loadingWorks: "正在读取视频卡片…", listFailed: "视频卡片读取失败", emptyWorks: "没有符合条件的视频卡片。",
      previousPage: "上一页", nextPage: "下一页", reload: "重新读取", backToConversation: "返回对话", backToWorkspace: "返回工作区",
      sourceUnavailable: "原对话当前不可用，仍可查看已授权的作品。", version: "版本", createdAt: "创建时间",
      completedAt: "版本完成时间", notCompleted: "尚未完成", availableVersion: "最新完成版本", noAvailableVersion: "尚无已完成版本",
      selectWork: "选择作品查看详情", memberUnavailable: "请登录后查看当前会员的视频卡片。",
      detailFailed: "视频卡片详情读取失败", filesUnavailable: "本版本暂无可用文件", previewUnavailable: "本版本暂无可播放成片",
      openDetail: "打开完整视频卡片", openDetailFailed: "完整视频卡片打开失败", unknownSection: "本记录尚未提供此项证据", recordTitle: "视频作品",
      word: "字幕词", sourceAudio: "校对母版", wordEdits: "字幕修正", noWords: "没有可用的原始逐词时间轴",
      aiEdit: "回到原对话用 AI 修改", resumeGeneration: "继续原任务收集", readPublication: "核验原发布状态",
      repair: "从原母版重新制作", reviseSubtitle: "保存字幕修正并重新制作", actionRunning: "正在执行所选操作…",
      postprocessActionFailed: "本次恢复未完成，正在重新读取作品状态。原素材和失败记录已保留，请勿重复启动恢复。",
      actionRecorded: "操作已返回，正在读取作品记录", actionUncertain: "操作未确认，请先核对记录；再次点击将使用同一操作编号",
      actionNotAvailable: "此操作当前不可用",
      filled: "资料填写", local: "本地预检", verified: "实际验证", complete: "已填写完整", incomplete: "未填写完整",
      ready: "本地预检通过", blocked: "受阻", passed: "通过", failed: "失败", unknown: "未知", unavailable: "不可用",
      stage: "当前阶段", providerTask: "服务商任务", evidenceId: "证据编号", account: "账号",
      originalMaster: "无字幕母版", transcripts: "逐词字幕", checkedAt: "核验时间", evidenceScope: "核验范围",
      sourceSession: "来源对话", noResult: "尚无结果", download: "导出文件",
      videoCards: "视频卡片", overview: "总览", plan: "生成方案", readiness: "就绪", progress: "进度", proofreading: "校对",
      publishing: "发布", delivery: "交付", diagnostics: "诊断", environment: "环境检查", regression: "故障与回归", execution: "执行", uncategorized: "未分类", publicationPreview: "本次发布预览", previewPartial: "预览资料不完整", publicationPreviewUnavailable: "本作品此版本的发布预览不可用", portraitCover: "竖版封面", landscapeCover: "横版封面", publicationVideo: "发布成片", publicationCopy: "标题与文案", platformAdoption: "平台实际采用", adoptionUnknown: "平台实际采用情况未确认",
      noReadiness: "本记录未提供方案、角色和模型的就绪证据。",
      noProgress: "本记录未提供执行进度，不推断任务已完成。",
      noProofreading: "本记录未提供字幕校对结果。",
      noEnvironment: "本记录未提供当前任务的环境检查结果。",
      noRegression: "本记录未提供修复版本或回归验证结果。",
      errorCode: "错误类别", observedAt: "记录时间", taskId: "原任务",
      filesPreserved: "已有成果仍保留，可在交付中查看。", unverified: "未核验",
      productionChecks: "执行检查", subtitleSync: "字幕同步", contentVersion: "产物版本",
      notPublished: "本记录未核验平台发布状态。", fileHash: "文件 SHA-256",
      processed: "已处理",
      files: "文件",
      open: "打开文件",
      quicktime: "在 QuickTime Player 中打开",
      saveAs: "另存为…",
      copyPath: "复制路径",
      finder: "在 Finder 中显示",
      copied: "路径已复制",
      copyFailed: "浏览器未授权复制路径",
      actionFailed: "文件操作失败",
      menu: "文件操作",
      validating: "正在核验交付文件…",
      working: "正在处理文件…",
      cancel: "取消",
      cancelling: "正在取消…",
      cancelled: "已取消文件操作",
      opened: "已交给系统打开",
      revealed: "已交给 Finder 显示",
      downloadStarted: "下载已交给浏览器，请查看下载列表",
      savePending: "请选择保存位置；可在保存面板取消"
    };
    const en = {
      RESERVED: "Reserved", PROCESSING: "Processing", COMPLETED: "Completed", FAILED: "Failed", search: "Search ID or title", allStates: "All statuses", fromDate: "From date", toDate: "To date", searchApply: "Search",
      invalidDateFilter: "Enter valid dates (years 0001–9999); the end date must not precede the start date.",
      loadingWorks: "Loading video cards…", listFailed: "Video cards could not be loaded", emptyWorks: "No video cards match these filters.",
      previousPage: "Previous page", nextPage: "Next page", reload: "Reload", backToConversation: "Back to conversation", backToWorkspace: "Back to workspace",
      sourceUnavailable: "The original conversation is unavailable. Authorized work remains accessible.", version: "Version", createdAt: "Created",
      completedAt: "Version completed", notCompleted: "Not completed", availableVersion: "Latest completed version", noAvailableVersion: "No completed version yet",
      selectWork: "Select a work to view details", memberUnavailable: "Sign in to view this member's video cards.",
      detailFailed: "Video card details could not be loaded", filesUnavailable: "No files are available for this version", previewUnavailable: "No playable video is available for this version",
      openDetail: "Open full video card", openDetailFailed: "The full video card could not be opened", unknownSection: "This record has no evidence for this section", recordTitle: "Video work",
      word: "Word", sourceAudio: "Proofreading master", wordEdits: "Subtitle corrections", noWords: "No original word timeline is available",
      aiEdit: "Edit with AI in the original conversation", resumeGeneration: "Resume collection of the original task", readPublication: "Check original publication",
      repair: "Rebuild from original master", reviseSubtitle: "Save corrections and rebuild", actionRunning: "Performing the selected action…",
      postprocessActionFailed: "Recovery did not complete. Refreshing the work record; preserve the source and failure, and do not start recovery again.",
      actionRecorded: "Action returned; refreshing the work record", actionUncertain: "The outcome is unconfirmed. Check the record; retrying uses the same operation ID",
      actionNotAvailable: "This action is unavailable",
      filled: "Fields", local: "Local preflight", verified: "Actual verification", complete: "Complete", incomplete: "Incomplete",
      ready: "Local preflight passed", blocked: "Blocked", passed: "Passed", failed: "Failed", unknown: "Unknown", unavailable: "Unavailable",
      stage: "Current stage", providerTask: "Provider task", evidenceId: "Evidence ID", account: "Account",
      originalMaster: "Subtitle-free master", transcripts: "Word transcripts", checkedAt: "Verified at", evidenceScope: "Verification scope",
      sourceSession: "Source conversation", noResult: "No result yet", download: "Export file",
      videoCards: "Video cards", overview: "Overview", plan: "Generation plan", readiness: "Readiness", progress: "Progress", proofreading: "Proofreading",
      publishing: "Publishing", delivery: "Delivery", diagnostics: "Diagnostics", environment: "Environment", regression: "Failures and regression", execution: "Execution", uncategorized: "Uncategorized", publicationPreview: "Publication preview", previewPartial: "Preview evidence is incomplete", publicationPreviewUnavailable: "Publication preview is unavailable for this work version", portraitCover: "Portrait cover", landscapeCover: "Landscape cover", publicationVideo: "Publication video", publicationCopy: "Title and copy", platformAdoption: "Platform-adopted assets", adoptionUnknown: "Platform adoption is unconfirmed",
      noReadiness: "This record has no readiness evidence for the plan, characters or model.",
      noProgress: "This record has no execution progress; completion is not inferred.",
      noProofreading: "This record has no subtitle proofreading result.",
      noEnvironment: "This record has no environment check for this task.",
      noRegression: "This record has no repair version or regression verification.",
      errorCode: "Error category", observedAt: "Observed at", taskId: "Original task",
      filesPreserved: "Existing outputs are preserved and available in Delivery.", unverified: "Unverified",
      productionChecks: "Execution checks", subtitleSync: "Subtitle sync", contentVersion: "Artifact version",
      notPublished: "This record does not verify platform publication.", fileHash: "File SHA-256",
      processed: "Processed",
      files: "Files",
      open: "Open file",
      quicktime: "Open in QuickTime Player",
      saveAs: "Save as…",
      copyPath: "Copy path",
      finder: "Show in Finder",
      copied: "Path copied",
      copyFailed: "Clipboard permission unavailable",
      actionFailed: "File action failed",
      menu: "File actions",
      validating: "Verifying delivery files…",
      working: "Processing file…",
      cancel: "Cancel",
      cancelling: "Cancelling…",
      cancelled: "File action cancelled",
      opened: "Sent to the system to open",
      revealed: "Sent to Finder",
      downloadStarted: "Download handed to the browser; check its downloads",
      savePending: "Choose a save location, or cancel in the save panel"
    };

    Object.assign(zh, {"actualOutcome": "本版本实际结果", "outcomeUnknown": "完成时检查未验证", "completionVerified": "完成时文件与绑定检查已记录", "actualArtifacts": "实际提交产物", "artifactsUnknown": "实际产物范围未记录或无法识别", "noCommittedArtifacts": "未记录已提交产物", "renderMeasurements": "渲染器测量值（非独立质量核验）", "noMeasurements": "未记录测量值", "renderWarnings": "已记录警示", "noRenderWarnings": "未记录警示", "retainedRecords": "保留的历史版本记录", "recordsNotRechecked": "历史文件未复验", "noRetainedRecords": "未记录更早版本", "recentRecords": "仅列出最近50条记录", "durationAdvice": "检查目标时长区间及帧步长。仅解释本次失败，不自动改参数或重试。", "achievableDuration": "可达到时长区间", "requestedDuration": "请求时长区间", "frameDuration": "帧步长", "beforeDuration": "处理前时长", "afterDuration": "处理后时长", "pauseReduced": "减少的停顿时长", "RENDER_BINDING_VERIFIED": "渲染结果绑定检查", "INPUT_FILES_VERIFIED": "输入文件检查", "RENDER_REQUEST_FILE_VERIFIED": "渲染请求文件检查", "ARTIFACT_FILES_VERIFIED": "产物文件检查", "PREVIEW_PARENTS_VERIFIED": "预览与原产物关联检查", "SNAPSHOT_FILE_VERIFIED": "设置快照文件检查", "ASR_ACCURACY_UNVERIFIED": "ASR准确率未验证", "BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16": "浏览器预览音频为AAC，正式母版为PCM16", "PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED": "预览音频转为AAC，正式音频沿用原结果", "SYNTHETIC_PREVIEW_NOT_ASR": "合成预览，不是ASR结果", "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD": "该横版封面可产出，但当前上传未使用", "FACTS_NOT_RECORDED": "未记录完成时检查", "FACTS_INVALID": "完成时检查记录无法验证", "RESULT_NOT_COMPLETED": "本版本尚未完成", "outcome_video": "视频", "outcome_master": "母版", "outcome_cover": "封面", "outcome_subtitle": "字幕文件", "outcome_transcript": "转写文件", "outcome_audio": "音频", "outcome_receipt": "回执", "outcome_other": "其他产物"});
    Object.assign(en, {"actualOutcome": "Actual outcome for this version", "outcomeUnknown": "Completion checks unverified", "completionVerified": "File and binding checks recorded at completion", "actualArtifacts": "Committed artifacts", "artifactsUnknown": "Actual artifact scope missing or unrecognized", "noCommittedArtifacts": "No committed artifacts recorded", "renderMeasurements": "Renderer measurements (not independent quality checks)", "noMeasurements": "No measurements recorded", "renderWarnings": "Recorded warnings", "noRenderWarnings": "No warnings recorded", "retainedRecords": "Retained historical version records", "recordsNotRechecked": "Historical files not rechecked", "noRetainedRecords": "No earlier versions recorded", "recentRecords": "Only the latest 50 records are listed", "durationAdvice": "Review the target duration range and frame step. This explains the failure only; parameters are not changed and no retry is started.", "achievableDuration": "Achievable duration range", "requestedDuration": "Requested duration range", "frameDuration": "Frame step", "beforeDuration": "Duration before processing", "afterDuration": "Duration after processing", "pauseReduced": "Pause duration reduced", "RENDER_BINDING_VERIFIED": "Render binding check", "INPUT_FILES_VERIFIED": "Input file check", "RENDER_REQUEST_FILE_VERIFIED": "Render request file check", "ARTIFACT_FILES_VERIFIED": "Artifact file check", "PREVIEW_PARENTS_VERIFIED": "Preview parent check", "SNAPSHOT_FILE_VERIFIED": "Settings snapshot file check", "ASR_ACCURACY_UNVERIFIED": "ASR accuracy unverified", "BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16": "AAC browser preview audio; PCM16 formal master", "PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED": "Preview audio re-encoded as AAC; formal audio retained", "SYNTHETIC_PREVIEW_NOT_ASR": "Synthetic preview, not an ASR result", "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD": "This landscape cover is producible but unused by the current upload", "FACTS_NOT_RECORDED": "Completion checks not recorded", "FACTS_INVALID": "Completion check record could not be verified", "RESULT_NOT_COMPLETED": "This version is not completed", "outcome_video": "Video", "outcome_master": "Master", "outcome_cover": "Cover", "outcome_subtitle": "Subtitle file", "outcome_transcript": "Transcript", "outcome_audio": "Audio", "outcome_receipt": "Receipt", "outcome_other": "Other artifact"});
    Object.assign(zh, { requestScope: '请求范围', requestedAction: '请求动作', requestOperation: '操作记录', requestedTargets: '请求处理目标', requestedDrafts: '请求使用的草稿版本', requestedWords: '请求改词数', originalWordNumber: '原文词序号', notRecorded: '未记录', requestScopeUnknown: '请求范围未知：记录结构不完整或无法识别', vertical: '竖版', horizontal: '横版' });
    Object.assign(en, { requestScope: 'Requested scope', requestedAction: 'Requested action', requestOperation: 'Operation record', requestedTargets: 'Requested targets', requestedDrafts: 'Requested draft versions', requestedWords: 'Requested word changes', originalWordNumber: 'Original word number', notRecorded: 'Not recorded', requestScopeUnknown: 'Requested scope unknown: incomplete or unrecognized record', vertical: 'Vertical', horizontal: 'Horizontal' });
    Object.assign(zh, { historyPaused:'历史记录加载进度暂未推进，已暂停自动读取。可手动重新读取；当前搜索仍不完整。', metadataSlow:'读取较慢，其他区域仍可操作；本次等待最多5秒。', historyLimited:'旧会话记录较多，当前搜索尚不完整。可重新加载全部记录，耗时可能较长。',loadedDialogue:'已加载台词',loadMoreDialogue:'加载更多台词',historyIndexing:'正在补充旧会话记录，当前搜索尚不完整：', coverReadUnavailable:'封面读取不可用', loadingSection:'正在加载当前区域…', lastSevenDays: '最近7天', today: '今天', allDates: '不限日期', workColumn: '作品', statusColumn: '状态', createdColumn: '创建时间（本地）', versionsColumn: '版本', coverColumn: '封面', workCoverMissing: '本版本封面不可用', selectedState: '当前查看版本', latestState: '最新版本', specs: '视频规格', styles: '样式', subtitleStyle: '字幕', coverStyle: '封面', editingStyle: '剪辑', localTextPreview: '本地文字预览（未重新渲染）', subtitleDiff: '字幕修改前后', beforeText: '修改前', afterText: '修改后', changedWords: '修改词数', affectedInterval: '对应原时间轴', repairHistory: '已记录返修版本', suggestedAction: '可用操作与限制', preservedVersion: '仍可查看的已完成版本', currentChecks: '当前版本已记录检查', verificationUnknown: '修复验证范围尚未提供', roleThumbnail: '作品封面', recordedStyles: '已记录样式', NOT_REQUESTED: '未要求发布', NOT_SUBMITTED: '尚未提交', SUBMITTED: '已提交，待公开核验', UNDER_REVIEW: '审核中', PUBLISHED_VERIFIED: '已发布并核验', REJECTED: '未通过', UNKNOWN: '未知', VERIFICATION_BLOCKED: '核验受阻' });
    Object.assign(en, { historyPaused:'History loading has not advanced, so automatic reads are paused. Reload manually; search is still incomplete.', metadataSlow:'This read is taking longer. Other areas remain usable; this wait ends after 5 seconds.', historyLimited:'Historical records exceed the incremental cache. Reload all records to complete search; this may take longer.',loadedDialogue:'Loaded dialogue',loadMoreDialogue:'Load more dialogue',historyIndexing:'Loading historical records; search is not yet complete:', coverReadUnavailable:'Cover read unavailable', loadingSection:'Loading this section…', lastSevenDays: 'Last 7 days', today: 'Today', allDates: 'All dates', workColumn: 'Work', statusColumn: 'Status', createdColumn: 'Created (local)', versionsColumn: 'Versions', coverColumn: 'Cover', workCoverMissing: 'Cover unavailable for this version', selectedState: 'Selected version', latestState: 'Latest version', specs: 'Video specifications', styles: 'Styles', subtitleStyle: 'Subtitles', coverStyle: 'Covers', editingStyle: 'Editing', localTextPreview: 'Local text preview (not re-rendered)', subtitleDiff: 'Subtitle changes', beforeText: 'Before', afterText: 'After', changedWords: 'Changed words', affectedInterval: 'Original timeline interval', repairHistory: 'Recorded repair versions', suggestedAction: 'Available actions and limits', preservedVersion: 'Completed version still available', currentChecks: 'Recorded checks for this version', verificationUnknown: 'Repair verification scope unavailable', roleThumbnail: 'Work cover', recordedStyles: 'Recorded styles', NOT_REQUESTED: 'Not requested', NOT_SUBMITTED: 'Not submitted', SUBMITTED: 'Submitted; public verification pending', UNDER_REVIEW: 'Under review', PUBLISHED_VERIFIED: 'Published and verified', REJECTED: 'Rejected', UNKNOWN: 'Unknown', VERIFICATION_BLOCKED: 'Verification blocked' });
    Object.assign(zh, { historyContinue: '继续恢复历史', historyComplete: '历史记录已恢复', historyFailed: '历史记录恢复失败，已恢复内容仍可使用；请手动重试。', lastReadSuccess: '最近成功读取：', historyRecovered: '上次历史恢复失败已恢复：', historyFailureFormat: '格式', historyFailurePermission: '权限', historyFailureOwner: '归属', historyFailureMissing: '缺件', historyFailureRuntime: '运行时' });
    Object.assign(en, { historyContinue: 'Resume history recovery', historyComplete: 'History recovered', historyFailed: 'History recovery failed. Recovered content remains available; retry manually.', lastReadSuccess: 'Last successful read: ', historyRecovered: 'The previous history failure has recovered: ', historyFailureFormat: 'format', historyFailurePermission: 'permission', historyFailureOwner: 'owner', historyFailureMissing: 'missing', historyFailureRuntime: 'runtime' });
    Object.assign(zh, { workMusic: '背景音乐', chooseWorkMusic: '选择本地音乐', removeWorkMusic: '移除音乐', workMusicSet: '已设置音乐', workMusicVolume: '音乐音量', applyWorkMusic: '应用音乐并重新制作', continueWorkMusic: '继续原请求', workMusicUnavailable: '当前版本无法返修。', workMusicSessionUnavailable: '原对话不可用。', workMusicEditingUnavailable: '此版本没有可用的剪辑设置。', workMusicPreparing: '正在提交音乐修改…', workMusicFailed: '音乐修改未提交，请检查后重试。', workMusicUncertain: '提交结果未确认。继续时沿用原请求，不重新上传。', workMusicInvalidFile: '请选择非空的本地音频文件。' });
    Object.assign(en, { workMusic: 'Background music', chooseWorkMusic: 'Choose local music', removeWorkMusic: 'Remove music', workMusicSet: 'Music selected', workMusicVolume: 'Music volume', applyWorkMusic: 'Apply music and remake', continueWorkMusic: 'Continue original request', workMusicUnavailable: 'This version cannot be revised.', workMusicSessionUnavailable: 'The original conversation is unavailable.', workMusicEditingUnavailable: 'This version has no available editing settings.', workMusicPreparing: 'Submitting music changes…', workMusicFailed: 'Music changes were not submitted. Check and retry.', workMusicUncertain: 'Submission result is unconfirmed. Continuing reuses the original request without uploading again.', workMusicInvalidFile: 'Choose a nonempty local audio file.' });
    Object.assign(zh, { workMusicDiscard: '放弃音乐草稿', workMusicLeaveBlocked: '音乐操作尚未完成或结果未确认，请留在当前作品处理原请求。' });
    Object.assign(en, { workMusicDiscard: 'Discard music draft', workMusicLeaveBlocked: 'The music operation is unfinished or unconfirmed. Stay with this work and continue the original request.' });
    Object.assign(zh, { pageSort: '本页排序', newestFirst: '创建时间：从新到旧', oldestFirst: '创建时间：从旧到新', legacyUnavailable: '当前无法读取这条历史交付记录，请返回原对话查看。' });
    Object.assign(en, { pageSort: 'Sort this page', newestFirst: 'Created: newest first', oldestFirst: 'Created: oldest first', legacyUnavailable: 'This historical delivery record is unavailable. Return to its original conversation.' });
    Object.assign(zh, {
      editPublicationConversation: '在原对话修改发布内容', publicationRecordsReadAt: '发布记录最近读取', publicationDetails: '发布详情', fileDetails: '文件详情', verifiedFile: '已核验',
      publishDraftHeading: '请修改以下作品的发布内容，只生成发布预览，暂不发布。',
      shortTitle: '短标题', publishTitle: '标题', publishDescription: '正文', publishTopics: '话题',
      publishLead: '首句', publishVisibility: '可见范围', publishIntent: '原发布意图', managementVerification: '管理页核验',
      lastCompletedVersion: '最新完成版本', usableVersion: '当前可用版本', timelineVersion: '查看字幕来源版本', discardSubtitleEdits: '放弃字幕草稿', timelineUnavailable: '未能核验原始时间轴，请从原对话核对制作记录。',
      noRecordedDiagnostics: '本任务没有已记录诊断。', noDiagnosticsInCategory: '此分类没有记录。',
      noPublicationRecord:'暂无发布记录', verifiedCovers:'已核验封面', effects:'操作记录', effectModel:'模型调用',
      effectEncode:'成片编码', effectUpload:'上传尝试', effectSubmit:'提交尝试', effectRecorded:'已发生', effectNone:'未发生', pictureQuality:'画面质量',
      diagnosticRedacted:'脱敏摘要', diagnosticFact:'已记录此事件', inspectOriginal:'在原对话核对这条记录', notVerified:'未核验', unknownStage:'未记录阶段', localFinal:'本版本成片', manualApproval:'等待人工审批',
      resumeAvailable:'可恢复', resumeUnavailable:'未提供恢复入口', operationAvailability:'操作可用性',
      LOCAL_FILES_ONLY_NO_CALL_EVIDENCE:'已核验本地文件，尚无外部调用回执', NO_TRUSTED_SUCCESS_EVIDENCE:'尚无可核验的成功回执',
      NO_BOUND_READINESS_INPUT:'此版本缺少就绪检查依据', SOURCE_SESSION_UNAVAILABLE:'原对话暂不可用', CONSUMER_NOT_CONNECTED:'此操作暂不可用',
      EXECUTION_BINDING_UNAVAILABLE:'未找到此版本的原执行记录', LOCAL_COMPLETION_NOT_RECORDED:'尚无本地完成记录',
      NO_RECORDED_ARTIFACTS:'尚无交付文件记录', ACCOUNT_BINDING_UNAVAILABLE:'未记录平台账号', NO_VERIFIED_READINESS:'尚未核验就绪状态',
      sourceTask: '原任务', deliveryVerified: '文件一致性已核验', preview: '预览图', video: '成片',
      subtitle: '字幕', transcript: '字幕数据', receipt: '回执或质检文件', image: '图像',
    });
    Object.assign(en, {
      editPublicationConversation: 'Edit publication in the original conversation', publicationRecordsReadAt: 'Publication records last read', publicationDetails: 'Publication details', fileDetails: 'File details', verifiedFile: 'Verified',
      publishDraftHeading: 'Please update the publication details for this work. Only prepare a preview. Do not publish yet.',
      shortTitle: 'Short title', publishTitle: 'Title', publishDescription: 'Description', publishTopics: 'Topics',
      publishLead: 'Lead', publishVisibility: 'Visibility', publishIntent: 'Original publication intent', managementVerification: 'Management-page verification',
      lastCompletedVersion: 'Latest completed version', usableVersion: 'Current usable version', timelineVersion: 'View the subtitle source version', discardSubtitleEdits: 'Discard subtitle draft',
      timelineUnavailable: 'The original timeline could not be verified. Check the production record in the original conversation.',
      noRecordedDiagnostics: 'This task has no recorded diagnostics.', noDiagnosticsInCategory: 'No records in this category.',
      noPublicationRecord:'No publication record', verifiedCovers:'Verified covers', effects:'Recorded operations', effectModel:'Model call',
      effectEncode:'Final video encoding', effectUpload:'Upload attempt', effectSubmit:'Submission attempt', effectRecorded:'Occurred', effectNone:'Did not occur', pictureQuality:'Picture quality',
      diagnosticRedacted:'Redacted summary', diagnosticFact:'Event recorded', inspectOriginal:'Review this entry in the original conversation', notVerified:'Unverified', unknownStage:'Stage not recorded', localFinal:'Local final video', manualApproval:'Awaiting approval',
      resumeAvailable:'Recovery available', resumeUnavailable:'No recovery action available', operationAvailability:'Available actions',
      LOCAL_FILES_ONLY_NO_CALL_EVIDENCE:'Local files were checked. No external call receipt is available.', NO_TRUSTED_SUCCESS_EVIDENCE:'No verified success receipt is available',
      NO_BOUND_READINESS_INPUT:'This version has no recorded readiness inputs', SOURCE_SESSION_UNAVAILABLE:'The original conversation is unavailable', CONSUMER_NOT_CONNECTED:'This action is unavailable',
      EXECUTION_BINDING_UNAVAILABLE:'No original execution is recorded for this version', LOCAL_COMPLETION_NOT_RECORDED:'No local completion is recorded',
      NO_RECORDED_ARTIFACTS:'No delivery files recorded', ACCOUNT_BINDING_UNAVAILABLE:'No platform account recorded', NO_VERIFIED_READINESS:'Readiness is unverified',
      sourceTask: 'Original task', deliveryVerified: 'File identity verified', preview: 'Preview', video: 'Final video',
      subtitle: 'Subtitle', transcript: 'Subtitle data', receipt: 'Receipt or QC file', image: 'Image',
    });
    Object.assign(zh, { editSentence:'编辑整句', wordDetails:'逐词校对', mergeNext:'与下行合并', splitSentence:'在光标处分行', deleteSentence:'删除此行', undoSentence:'撤销修改', deletedSentence:'已删行',wholeSentenceRequired:'这行已整句改写。请放弃本次逐词草稿，再点字幕行编辑整句。',emptyTrack:'当前草稿已删除全部字幕。', sentenceLength:'每行最多{limit}字，请缩短或在光标处分行。', sentenceRejected:'这行超过当前字幕样式的字数上限，请缩短或分行。', emptySentence:'可输入字幕，或选择“删除此行”。' });
    Object.assign(en, { editSentence:'Edit sentence', wordDetails:'Edit individual words', mergeNext:'Merge with next', splitSentence:'Split at cursor', deleteSentence:'Delete row', undoSentence:'Undo edit', deletedSentence:'Row deleted',wholeSentenceRequired:'This sentence was rewritten. Discard the word draft, then click the row to edit the sentence.',emptyTrack:'All captions have been removed from this draft.', sentenceLength:'Each row allows up to {limit} characters. Shorten it or split at the cursor.', sentenceRejected:'This row exceeds the current subtitle style limit. Shorten or split it.', emptySentence:'Enter a caption or choose Delete row.' });
    Object.assign(zh, { subtitleTimeline:'字幕时间轴', segmentPreview:'当前片段预览', playSegment:'播放此片段', selectedWords:'选中片段的字幕词', proofEvidence:'校对依据', historyTools:'历史与恢复', searchIncomplete:'搜索尚不完整', latestShort:'最新', availableShort:'可用', viewedShort:'查看中' });
    Object.assign(en, { subtitleTimeline:'Subtitle timeline', segmentPreview:'Segment preview', playSegment:'Play segment', selectedWords:'Words in selected segment', proofEvidence:'Proofreading evidence', historyTools:'History and recovery', searchIncomplete:'Partial search', latestShort:'Latest', availableShort:'Available', viewedShort:'Viewing' });
    Object.assign(zh, { dateFilter: '日期范围', customDates: '自定义范围', updatedColumn: '更新时间', operationColumn: '操作', unnamedWork: '未命名作品', versionMissing: '正式版本未提供', currentVersionLabel: '当前', oldAvailableVersion: '旧版可用', loadedWorks: '本页作品数', pageNumber: '页码', opensInRightPane: '打开后在右侧查看', searchPlaceholder: '搜索作品编号或标题' });
    Object.assign(en, { dateFilter: 'Date range', customDates: 'Custom range', updatedColumn: 'Updated', operationColumn: 'Action', unnamedWork: 'Untitled work', versionMissing: 'Formal version not provided', currentVersionLabel: 'Current', oldAvailableVersion: 'Earlier version available', loadedWorks: 'Works on this page', pageNumber: 'Page', opensInRightPane: 'Opens in the right pane', searchPlaceholder: 'Search work ID or title' });
    Object.assign(zh, { returnSource: '返回关联对话', sourceArchived: '对话已归档，暂时无法打开原对话框', sourceMissing: '原对话已删除或不存在', sourceUnbound: '未提供原对话绑定', sourceUnknown: '暂时无法确认原对话状态', sourceForbidden: '原对话无访问权限或绑定不符', sourceLoading: '正在核实原对话…', sourceRefresh: '重新核实原对话状态', newestFirst: '本页 · 创建时间从新到旧', oldestFirst: '本页 · 创建时间从旧到新' });
    Object.assign(en, { returnSource: 'Return to conversation', sourceArchived: 'The conversation is archived. Its original view cannot be opened.', sourceMissing: 'The original conversation was deleted or does not exist', sourceUnbound: 'No original conversation binding was provided', sourceUnknown: 'The original conversation status cannot be confirmed', sourceForbidden: 'Access to the original conversation is denied or its binding does not match', sourceLoading: 'Checking original conversation…', sourceRefresh: 'Recheck original conversation status', newestFirst: 'This page · Created newest first', oldestFirst: 'This page · Created oldest first' });
    Object.assign(zh, { renderLeaveBlocked: '制作提交结果未确认，请留在当前作品核对原请求。', continueRender: '继续核对原制作请求', renderCommitUnknown: '制作提交回执未确认，原操作已保留；请核对原请求，不要重新制作。' });
    Object.assign(en, { renderLeaveBlocked: 'The render commit is unconfirmed. Stay with this work and check the original request.', continueRender: 'Check original render request', renderCommitUnknown: 'The render commit receipt is unconfirmed. The original operation is retained; check that request without starting a new render.' });
    Object.assign(zh, { localRenderCompleted: '本地制作完成', localAttemptFailed: '本次处理未完成', partialMedia: '已保留局部产物，当前版本尚未完成', failedStage: '未完成阶段', completedTargets: '已有阶段产物', measurementDetails: '实际测量记录', LOW_OR_MISSING_WORD_CONFIDENCE: '部分字幕词置信度偏低或未提供，需人工校对', deliveryState: '交付登记状态', partial: '局部产物保留' });
    Object.assign(en, { localRenderCompleted: 'Local production completed', localAttemptFailed: 'This attempt is incomplete', partialMedia: 'Partial artifacts retained; this version is incomplete', failedStage: 'Incomplete stage', completedTargets: 'Targets with retained stage artifacts', measurementDetails: 'Actual measurement record', LOW_OR_MISSING_WORD_CONFIDENCE: 'Some words have low or missing confidence and need manual proofreading.', deliveryState: 'Delivery registration state', partial: 'Partial artifacts retained' });
    Object.assign(zh, { generationStage: '视频生成' });
    Object.assign(en, { generationStage: 'Video generation' });
    // D1-VC (chat D): publication REMOVED label and delivery re-verification wording.
    Object.assign(zh, { REMOVED: '已删除或下架', deliveryRecorded: '已登记交付文件',
      deliveryRejected: '交付文件核验未通过，文件操作已停用', deliveryVerifiedAt: '文件核验时间',
      reverifyFiles: '重新核验文件', deliveryFileChanged: '文件已被修改或替换', deliveryFileMissing: '文件缺失或不是普通文件',
      deliveryFileOutOfScope: '文件位置超出授权范围或不安全', deliveryFileNoAccess: '当前会员无权访问该文件',
      deliveryPartial: '{verified} 个文件已核验，{rejected} 个未通过', deliveryFileRejected: '未通过核验',
      deliveryCauseNotReturned: '原因未返回，请重新核验或查看诊断',
      // D2-VC (chat D, FOLLOWUP-D-1): the two copy hints live here together so the owner can edit the wording.
      publishCopyHint: '在原对话中修改文案',
      publishCopyHintSubmitted: '已提交或结果待核实，当前文案只读。' });
    // D3-VC (chat D, D-2): bounded reads and honest cover-only versions.
    Object.assign(zh, { readTimeout: '未能读取：在限定时间内没有收到主程序的回复', retryRead: '重试',
      assetsOnlyVersion: '这个版本只有封面或预览素材，没有可播放的成片视频。',
      deliveryRunUnverifiable: '这个版本的制作记录尚未确认完成或归属，文件暂时无法核验，不能打开或导出' });
    // D4-VC (chat D, FOLLOWUP-D-3): editing messages, technical QC and honest unknown/failed states.
    // One place for the wording; ED-12 engine messages are reused from the generated catalog above.
    Object.assign(zh, {
      colorOriginalOnly: '本版本仅支持原色输出，调色功能将在后续版本提供。',
      editAudioMissing: '视频缺少可读取音轨，无法完成当前导入校验。',
      diskNeedFree: '本次约需 {need} GB，当前可用 {free} GB', diskNumbersMissing: '所需和可用空间未提供',
      timeoutStage: '超时阶段：{stage}', timeoutStageMissing: '超时阶段未记录',
      stage_probe: '素材检查', stage_asr: '语音识别', stage_editing: '剪辑', stage_subtitle: '字幕', stage_cover: '封面', stage_final: '最终编码', stage_publication: '登记成片',
      failureReason: '失败原因', commitUnknownState: '结果未知：这一版的制作结果尚未确认登记',
      commitUnknownNote: '请联系维护人员核对原操作。',
      technicalQc: '技术质检', technicalQcNotRun: '未执行技术质检',
      technicalQcInvalid: '技术质检未核验', technicalQcClean: '未发现技术警示',
      qcLoudness: '综合响度 {value} LUFS（目标 {target} ±1 LU）', qcTruePeak: '真峰值 {value} dBTP（上限 −1.5）',
      qcLoudnessMissing: '综合响度未测量', qcTruePeakMissing: '真峰值未测量',
      qcBlackFirstFrame: '首帧黑场 {start}–{end}', qcBlackSpan: '黑场超过 0.5 秒 {start}–{end}（{duration} 秒）',
      qcSilenceSpan: '静音超过 2 秒 {start}–{end}（{duration} 秒）',
      qcLoudnessMiss: '综合响度 {value} LUFS 偏离目标 {target} LUFS 超过 1 LU', qcTruePeakMiss: '真峰值 {value} dBTP 高于上限 −1.5 dBTP',
      diagnosticKind_failed: '失败', diagnosticKind_submission_unknown: '提交结果未知', diagnosticKind_environment: '环境', diagnosticKind_diagnostic: '诊断' });
    Object.assign(en, {
      colorOriginalOnly: 'This release supports original colors only; color adjustment comes in a later release.',
      editAudioMissing: 'The video has no readable audio track, so the import check cannot complete.',
      diskNeedFree: 'about {need} GB needed, {free} GB free', diskNumbersMissing: 'needed and free space not provided',
      timeoutStage: 'timed-out stage: {stage}', timeoutStageMissing: 'timed-out stage not recorded',
      stage_probe: 'source check', stage_asr: 'speech recognition', stage_editing: 'editing', stage_subtitle: 'subtitles', stage_cover: 'covers', stage_final: 'final encode', stage_publication: 'registering the output',
      failureReason: 'Failure reason', commitUnknownState: 'Unknown: this version\u2019s production result has not been confirmed',
      commitUnknownNote: 'Contact support to check the original operation.',
      technicalQc: 'Technical QC', technicalQcNotRun: 'Technical QC not run',
      technicalQcInvalid: 'Technical QC unverified', technicalQcClean: 'No technical warnings',
      qcLoudness: 'Integrated loudness {value} LUFS (target {target} ±1 LU)', qcTruePeak: 'True peak {value} dBTP (limit −1.5)',
      qcLoudnessMissing: 'Integrated loudness not measured', qcTruePeakMissing: 'True peak not measured',
      qcBlackFirstFrame: 'Black first frame {start}–{end}', qcBlackSpan: 'Black over 0.5 s {start}–{end} ({duration} s)',
      qcSilenceSpan: 'Silence over 2 s {start}–{end} ({duration} s)',
      qcLoudnessMiss: 'Integrated loudness {value} LUFS is more than 1 LU from the {target} LUFS target', qcTruePeakMiss: 'True peak {value} dBTP is above the −1.5 dBTP limit',
      diagnosticKind_failed: 'Failed', diagnosticKind_submission_unknown: 'Submission unknown', diagnosticKind_environment: 'Environment', diagnosticKind_diagnostic: 'Diagnostic' });
    Object.assign(en, { readTimeout: 'Could not read: the Host did not answer in time', retryRead: 'Retry',
      assetsOnlyVersion: 'This version has only cover or preview assets and no playable video.',
      deliveryRunUnverifiable: 'This version\u2019s production run is not confirmed finished or owned, so its files cannot be verified, opened or exported now' });
    Object.assign(en, { REMOVED: 'Removed or taken down', deliveryRecorded: 'Delivery files recorded',
      deliveryRejected: 'Delivery file verification failed; file actions are disabled', deliveryVerifiedAt: 'Files verified at',
      reverifyFiles: 'Verify files again', deliveryFileChanged: 'The file was modified or replaced', deliveryFileMissing: 'The file is missing or not a regular file',
      deliveryFileOutOfScope: 'The file location is outside the authorized scope or unsafe', deliveryFileNoAccess: 'The current member cannot access this file',
      deliveryPartial: '{verified} files verified, {rejected} failed', deliveryFileRejected: 'Failed verification',
      deliveryCauseNotReturned: 'Cause not returned; verify again or check Diagnostics',
      publishCopyHint: 'Edit copy in the original conversation',
      publishCopyHintSubmitted: 'Copy is read-only after submission or while its outcome is unknown.' });
    Object.assign(zh, { viewFinalVideo: '查看成片', versionHistory: '版本记录', viewPublishingResults: '查看发布结果', previewSpecs: '预览规格',
      readinessSummary: '就绪摘要', publicationNeedsReview: '发布结果待核验' });
    Object.assign(en, { viewFinalVideo: 'View final video', versionHistory: 'Version history', viewPublishingResults: 'View publishing results', previewSpecs: 'Preview specifications',
      readinessSummary: 'Readiness summary', publicationNeedsReview: 'Publication result needs verification' });
    const css = `
      .bsdr-main{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;padding:24px;padding-inline-start:max(24px,var(--dsh-frame-leading-clearance,0px));font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
      .bsdr-main-header{display:flex;align-items:center;gap:12px;flex:none;justify-content:space-between;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2)}.bsdr-main-header h2{margin:0}.bsdr-main-header button{margin-left:auto;flex-shrink:0}.bsdr-main-header button{font:inherit;color:var(--dsw-alias-link);background:transparent;border:0;padding:8px;cursor:pointer}
      .bsdr-main h2,.bsdr-main h3,.bsdr-main h4,.bsdr-main h5,.bsdr-main .bsdr-headline{font-size:14px;line-height:22px}
      .bsdr-library{color:var(--dsw-alias-label-primary);min-width:0;min-height:0;flex:1;display:flex;flex-direction:column;overflow:hidden}
      .bsdr-library{container-type:inline-size;container-name:video-library}
      .bsdr-filter{display:flex;gap:10px;flex-wrap:wrap;align-items:start}.bsdr-filter>label,.bsdr-filter>.bsdr-date-filter{flex:1 1 140px;min-width:0}.bsdr-filter>.bsdr-search{flex:2 1 220px}.bsdr-filter>label:last-child{flex:1.3 1 210px}
      .bsdr-filter input,.bsdr-filter select,.bsdr-library button,.bsdr-date-filter>summary{font:inherit;color:inherit;background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;box-sizing:border-box}
      .bsdr-filter select{width:100%;height:38px}.bsdr-search{display:flex;align-items:center;position:relative}.bsdr-search>svg{position:absolute;left:12px;pointer-events:none;color:var(--dsw-alias-label-secondary)}.bsdr-search input{width:100%;min-width:0;height:38px;padding-inline:36px 38px}.bsdr-search button{position:absolute;right:2px;display:grid;place-items:center;border:0;background:transparent;padding:8px;color:var(--dsw-alias-link)}
      .bsdr-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
      .bsdr-date-filter>summary{height:38px;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;list-style:none}.bsdr-date-filter>summary::-webkit-details-marker{display:none}.bsdr-date-options{margin-top:6px;padding:8px;display:flex;flex-direction:column;gap:6px}.bsdr-date-options>button{text-align:start;background:transparent}.bsdr-date-options>button[aria-pressed=true]{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link)}.bsdr-date-options label{display:flex;flex-direction:column;gap:4px;font-size:12px}.bsdr-date-options input{width:100%;min-width:0}.bsdr-date-options p{margin:0;font-size:12px}.bsdr-date-error{flex-basis:100%;margin:0;color:var(--dsw-alias-state-error-primary)}
      .bsdr-library button:disabled{opacity:.5}.bsdr-library button:not(:disabled){cursor:pointer}
      .bsdr-table-scroll{overflow:auto;min-width:0;min-height:0;flex:1}.bsdr-work-table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:13px}.bsdr-work-table th,.bsdr-work-table td{text-align:start;padding:14px 12px;vertical-align:middle;border-bottom:1px solid var(--dsw-alias-border-l2);overflow-wrap:anywhere}.bsdr-work-table th{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}.bsdr-work-table th:nth-child(1){width:29%}.bsdr-work-table th:nth-child(2){width:25%}.bsdr-work-table th:nth-child(3){width:13%}.bsdr-work-table th:nth-child(4){width:15%}.bsdr-work-table th:nth-child(5){width:18%}.bsdr-work-table tbody tr:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .bsdr-work-table small{display:block}.bsdr-work-cell{display:flex;align-items:center;gap:12px;min-width:0}.bsdr-work-copy{min-width:0}.bsdr-work-copy strong{font-weight:600;display:block;overflow-wrap:anywhere}.bsdr-work-copy small{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:6px}.bsdr-work-copy small:focus-visible{white-space:normal;overflow-wrap:anywhere}.bsdr-thumbnail,.bsdr-thumbnail-missing{display:flex;align-items:center;justify-content:center;flex:none;width:64px;height:80px;box-sizing:border-box;border-radius:6px;background:var(--dsw-alias-bg-module-platform)}.bsdr-thumbnail{object-fit:contain}.bsdr-thumbnail-missing{padding:5px;text-align:center;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
      .bsdr-version-cell,.bsdr-version-tags{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.bsdr-version-tags>span{white-space:normal}.bsdr-library .bsdr-open-card{display:inline-flex;align-items:center;justify-content:center;gap:6px;max-width:100%;color:var(--dsw-alias-link);border-color:var(--dsw-alias-link);background:transparent;padding:7px 10px;font-size:12px;line-height:18px}.bsdr-open-card svg{flex:none}.bsdr-library :is(button,input,select,summary,[tabindex]):focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:2px}.bsdr-work-table tr[aria-selected=true]{background:color-mix(in srgb,var(--dsw-alias-link) 10%,transparent);box-shadow:inset 3px 0 var(--dsw-alias-link)}.bsdr-work-table tr[aria-selected=true]:hover{background:color-mix(in srgb,var(--dsw-alias-link) 15%,transparent)}
      .bsdr-source{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;max-width:100%;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.bsdr-library .bsdr-source button,.bsdr-right-pane .bsdr-source button{color:var(--dsw-alias-link);background:transparent;border:0;padding:3px 0;font-size:12px;line-height:18px;text-align:start;white-space:normal}.bsdr-source button:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:2px}.bsdr-source-message{white-space:normal;overflow:visible}
      .bsdr-compact{max-width:640px;display:flex;align-items:center;gap:12px}.bsdr-compact-copy{flex:1;min-width:0}.bsdr-compact h3,.bsdr-compact p{margin:0;overflow-wrap:anywhere}.bsdr-compact h3{font-size:14px}.bsdr-compact p{font-size:12px}.bsdr-compact button{flex:none;max-width:40%;font:inherit;color:var(--dsw-alias-link);background:transparent;border:0;cursor:pointer}
      .bsdr-right-pane{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;font-size:14px;line-height:22px}.bsdr-right-pane>.bsdr-card{flex:1;border:0;border-radius:0}.bsdr-right-pane>.bsdr-card:not(.bsdr-work-detail){overflow:auto;margin:0}.bsdr-legacy-pane{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden}.bsdr-legacy-pane>.bsdr-card{flex:1;min-height:0;overflow:auto;margin:8px 0 0}.bsdr-right-pane h3,.bsdr-right-pane h4{font-size:14px}.bsdr-right-pane button{font:inherit;color:inherit;background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:8px}.bsdr-right-pane button:not(:disabled){cursor:pointer}.bsdr-right-pane button:disabled{opacity:.5}.bsdr-right-pane .bsdr-work-preview{max-height:240px}.bsdr-right-pane .bsdr-words{max-height:none;overflow:visible}.bsdr-library>.bsdr-list-pane{flex:1;margin-top:12px}.bsdr-specs{display:flex;gap:8px 18px;flex-wrap:wrap}.bsdr-diff{overflow-wrap:anywhere}.bsdr-diff del{color:var(--dsw-alias-state-error-primary);margin-right:8px}.bsdr-diff ins{text-decoration:underline}.bsdr-text-preview{white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;border:1px solid var(--dsw-alias-border-l2)}
      .bsdr-cover-playback{position:relative;display:inline-flex;flex:none}.bsdr-cover-button{position:relative;display:flex;padding:0!important;border:0!important;border-radius:6px;overflow:hidden;background:transparent;cursor:pointer}.bsdr-cover-button:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:3px}.bsdr-play-mark{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:white;background:#0004;opacity:0;pointer-events:none}.bsdr-cover-button:hover .bsdr-play-mark,.bsdr-cover-button:focus-visible .bsdr-play-mark{opacity:1}.bsdr-play-feedback{position:absolute;z-index:2;top:100%;left:0;min-width:180px;max-width:280px;padding:4px 6px;background:var(--dsw-alias-bg-module-platform);font-size:12px;line-height:18px;overflow-wrap:anywhere}
      .bsdr-work-list{list-style:none;padding:0;margin:0}.bsdr-work-list button{width:100%;text-align:start;margin-bottom:6px}
      .bsdr-work-list button[aria-pressed=true]{border-color:var(--dsw-alias-label-primary)}
      .bsdr-work-list small{display:block;margin-top:6px;color:var(--dsw-alias-label-tertiary)}
      .bsdr-work-preview{width:100%;max-height:420px}.bsdr-library-footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px;flex:none}.bsdr-library-count{margin-inline-end:auto;font-size:12px;color:var(--dsw-alias-label-secondary)}.bsdr-library-count small{display:block}.bsdr-library-footer button{padding:6px 10px}.bsdr-library-footer output{font-variant-numeric:tabular-nums;font-size:12px}
      .bsdr-music{margin-top:20px;padding-top:16px;border-top:1px solid var(--bsdr-border);min-width:0}.bsdr-music h4{margin:0 0 12px;font:inherit;font-weight:600}.bsdr-music fieldset{min-width:0;margin:0;padding:0;border:0}.bsdr-music-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}.bsdr-music-row input[type=file]{max-width:100%;font:inherit}.bsdr-music-name{overflow-wrap:anywhere}.bsdr-music-volume{display:flex;align-items:center;gap:12px;width:100%;margin-bottom:16px}.bsdr-music-volume input{flex:1;min-width:60px;accent-color:var(--bsdr-blue)}.bsdr-music-volume output{min-width:4ch;text-align:end;font-variant-numeric:tabular-nums}.bsdr-music p{font-size:12px;line-height:1.6;color:var(--bsdr-muted)}.bsdr-music button:focus-visible,.bsdr-music input:focus-visible{outline:2px solid var(--bsdr-blue);outline-offset:2px}
      .bsdr-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2);margin:16px 0}
      .bsdr-plan-field{display:flex;flex-direction:column;gap:4px;margin:6px 0}.bsdr-plan textarea{width:100%;box-sizing:border-box;font:inherit}.bsdr-plan fieldset{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;margin:10px 0;padding:8px 12px}.bsdr-plan-shot{border-top:1px solid var(--dsw-alias-border-l2);padding:8px 0}.bsdr-plan-actions{display:flex;gap:8px;flex-wrap:wrap}.bsdr-postprocess{margin:8px 0}
      .bsdr-tabs button{font:inherit;padding:10px 12px;border:0;border-bottom:2px solid transparent;background:transparent;color:inherit;cursor:pointer}
      .bsdr-words{display:flex;flex-direction:column;gap:8px;max-height:300px;overflow:auto;border:1px solid var(--dsw-alias-border-l2)}
      .bsdr-words>div{display:flex;gap:8px;align-items:center}
      .bsdr-words input{flex:1;min-width:0;color:inherit;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);padding:8px;font:inherit}
      .bsdr-tabs button[aria-selected=true]{border-bottom-color:var(--dsw-alias-label-primary);font-weight:500}
      .bsdr-tabs button:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
      .bsdr-detail{min-width:0;overflow-wrap:anywhere}.bsdr-detail dl{display:grid;grid-template-columns:minmax(80px,auto) minmax(0,1fr);gap:8px 16px}
      .bsdr-detail dd{margin:0}.bsdr-hash{font-size:11px;overflow-wrap:anywhere;color:var(--dsw-alias-label-tertiary)}
      .bsdr-measurements{white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;font:inherit;color:var(--dsw-alias-label-secondary)}
      .bsdr-card{--bsdr-blue:#1677ff;--bsdr-text:var(--dsw-alias-label-primary,#17191d);--bsdr-muted:var(--dsw-alias-label-tertiary,#7b818b);--bsdr-border:var(--dsw-alias-border-l2,#e7e9ed);--bsdr-surface:var(--dsw-alias-bg-module-platform,#fff);color:var(--bsdr-text);box-sizing:border-box;width:100%;min-width:0;margin:16px 0 4px;padding:18px 20px;border:1px solid var(--bsdr-border);border-radius:14px;background:var(--bsdr-surface);box-shadow:0 1px 2px color-mix(in srgb,var(--bsdr-text) 4%,transparent)}
      .bsdr-meta{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 12px;padding:0 0 12px;margin:0 0 16px;border-bottom:1px solid var(--bsdr-border);color:var(--bsdr-muted);font-size:12px;line-height:18px}
      .bsdr-state{display:inline-flex;align-items:center;min-width:0;gap:7px}.bsdr-state:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--bsdr-blue);box-shadow:0 0 0 3px color-mix(in srgb,var(--bsdr-blue) 12%,transparent)}
      .bsdr-meta-right{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px 12px;min-width:0;max-width:100%;margin-left:auto}
      .bsdr-video-id{flex-shrink:0;white-space:nowrap}
      .bsdr-status{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .bsdr-headline{margin:0;font-size:17px;line-height:26px;font-weight:650;letter-spacing:-.01em;overflow-wrap:anywhere}
      .bsdr-summary{margin:10px 0 0;color:var(--dsw-alias-label-secondary,#4e545d);font-size:14px;line-height:23px;white-space:pre-wrap;overflow-wrap:anywhere}
      .bsdr-platforms{list-style:none;margin:15px 0 0;padding:0;display:grid;gap:8px}
      .bsdr-platform{display:grid;grid-template-columns:8px minmax(0,1fr);gap:8px;font-size:13px;line-height:21px}
      .bsdr-platform:before{content:"";width:4px;height:4px;margin-top:8px;border-radius:50%;background:var(--dsw-alias-label-secondary,#5c626b)}
      .bsdr-platform-primary{min-width:0}.bsdr-platform-name{font-weight:620}.bsdr-platform-status{margin-left:6px}.bsdr-platform-meta{margin-top:1px;color:var(--bsdr-muted);font-size:12px;line-height:19px;overflow-wrap:anywhere}.bsdr-platform-detail{margin-left:8px}.bsdr-platform-info{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 12px}.bsdr-platform-cover{white-space:nowrap;color:var(--dsw-alias-label-secondary,#4e545d)}
      .bsdr-files-title{margin:17px 0 7px;font-size:13px;line-height:20px;font-weight:620}
      .bsdr-files{list-style:none;margin:0;padding:0;display:grid;gap:2px;min-width:0}
      .bsdr-file{width:100%;min-width:0;display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:center;gap:8px;padding:8px 8px;border:0;border-radius:8px;color:var(--bsdr-blue);background:transparent;text-align:left;font:inherit;cursor:pointer;transition:background .14s,color .14s}
      .bsdr-file:hover{background:color-mix(in srgb,var(--bsdr-blue) 7%,transparent)}.bsdr-file:focus-visible{outline:2px solid color-mix(in srgb,var(--bsdr-blue) 66%,transparent);outline-offset:1px}
      .bsdr-file-icon{display:grid;place-items:center;width:24px;height:24px;border-radius:6px;background:color-mix(in srgb,var(--bsdr-blue) 9%,transparent)}
      .bsdr-file-icon svg{width:15px;height:15px;display:block;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
      .bsdr-file-copy{display:flex;align-items:baseline;gap:7px;min-width:0}.bsdr-file-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px;font-weight:560}.bsdr-file-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bsdr-muted);font-size:11px;line-height:18px}
      .bsdr-file-size{color:var(--bsdr-muted);font-size:11px;line-height:18px;white-space:nowrap}
      .bsdr-feedback{min-height:18px;margin:8px 0 0;color:var(--bsdr-muted);font-size:11px;line-height:18px}.bsdr-feedback.is-error{color:#d34a4a}
      .bsdr-menu{position:fixed;z-index:10000;width:min(250px,calc(100vw - 16px));box-sizing:border-box;padding:6px;border:1px solid var(--bsdr-border);border-radius:12px;background:var(--bsdr-surface);box-shadow:0 14px 40px color-mix(in srgb,#000 18%,transparent)}
      .bsdr-menu button,.bsdr-menu a{display:flex;align-items:center;width:100%;box-sizing:border-box;min-height:36px;padding:7px 10px;border:0;border-radius:7px;background:transparent;color:var(--bsdr-text);font:inherit;font-size:13px;line-height:20px;text-decoration:none;cursor:pointer}
      .bsdr-menu button:hover,.bsdr-menu a:hover,.bsdr-menu button:focus-visible,.bsdr-menu a:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#f2f4f7);outline:none}
      .bsdr-menu-separator{height:1px;margin:5px 4px;background:var(--bsdr-border)}
      @media(max-width:480px){.bsdr-card{padding:14px 12px;border-radius:12px}.bsdr-meta{align-items:flex-start}.bsdr-headline{font-size:16px;line-height:24px}.bsdr-file{grid-template-columns:22px minmax(0,1fr);padding:9px 6px}.bsdr-file-size{display:none}.bsdr-file-copy{display:block}.bsdr-file-name{display:block}.bsdr-platform-detail{display:block;margin-left:0}}
      .bsdr-main .bsdr-filter{flex:none;max-height:50%;overflow:auto;align-items:start;padding:3px}.bsdr-main .bsdr-filter input{min-width:0;max-width:100%;box-sizing:border-box}
      .bsdr-list-pane{display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
      .bsdr-work-table thead{background:var(--dsw-alias-bg-module-platform)}
      .bsdr-work-table .bsdr-work-cell .bsdr-thumbnail,.bsdr-work-table .bsdr-work-cell .bsdr-thumbnail-missing{width:76px;height:90px}
      .bsdr-library-footer button{display:grid;place-items:center}.bsdr-library-footer output{padding:5px 10px;border:1px solid var(--dsw-alias-link);border-radius:7px;color:var(--dsw-alias-link)}
      .bsdr-library-readback{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
      .bsdr-history-tools,.bsdr-proof-evidence{font-size:12px;color:var(--dsw-alias-label-secondary)}
      .bsdr-history-tools{align-self:flex-start;max-width:100%;flex:none;max-height:25%;overflow:auto;margin:4px 3px}
      .bsdr-history-tools summary,.bsdr-proof-evidence summary{cursor:pointer}
      .bsdr-history-tools[open]{align-self:stretch;padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px}
      .bsdr-library-footer{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:6px;padding:6px}
      .bsdr-library-readback{gap:4px}
      @container video-library (max-width:850px){
        .bsdr-library>.bsdr-list-pane{border:0;margin-top:3px}.bsdr-work-table,.bsdr-work-table tbody{display:block}
        .bsdr-work-table thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
        .bsdr-work-table tbody tr{display:grid;grid-template-columns:60px minmax(0,1fr) auto;align-items:center;gap:2px 8px;padding:9px;margin:0 3px 5px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-module-platform)}
        .bsdr-work-table td{display:block;min-width:0;padding:0;border:0}
        .bsdr-work-table td:first-child,.bsdr-work-table .bsdr-work-cell{display:contents}
        .bsdr-work-cell>:first-child{grid-area:1/1/4/2;align-self:start}
        .bsdr-work-table .bsdr-work-cell :is(.bsdr-thumbnail,.bsdr-thumbnail-missing){width:60px;height:76px}
        .bsdr-work-copy{grid-area:1/2}.bsdr-work-copy small{margin-top:1px;font-size:11px}
        .bsdr-work-table td:nth-child(2){grid-area:3/2/4/-1}
        .bsdr-work-table td:nth-child(3){grid-area:1/3;justify-self:end}
        .bsdr-work-table td:nth-child(4){grid-area:2/2;font-size:11px;color:var(--dsw-alias-label-secondary)}
        .bsdr-work-table td:nth-child(5){grid-area:2/3;justify-self:end}
        .bsdr-work-table tbody tr[aria-selected=true]{border-color:var(--dsw-alias-link);background:color-mix(in srgb,var(--dsw-alias-link) 10%,transparent)}
        .bsdr-library .bsdr-open-card{border:0;padding:2px 0}.bsdr-filter>.bsdr-search{flex-basis:100%}
        .bsdr-filter>label:not(.bsdr-search),.bsdr-filter>.bsdr-date-filter{flex:1 1 75px}
      }
      @container video-library (max-width:355px){
        .bsdr-work-table tbody tr{grid-template-columns:46px minmax(0,1fr);gap:3px 6px}
        .bsdr-work-table .bsdr-work-cell :is(.bsdr-thumbnail,.bsdr-thumbnail-missing){width:46px;height:64px}
        .bsdr-work-table td:nth-child(3){grid-area:4/1/5/3;justify-self:start}
        .bsdr-work-table td:nth-child(5){grid-area:5/1/6/3}
      }
      .bsdr-right-pane{container:video-card / inline-size}
      .bsdr-compact .bsdr-open-card{display:inline-flex;align-items:center;gap:4px;max-width:46%;text-align:start;font-size:12px}
      .bsdr-compact .bsdr-open-card svg{flex:none}
      .bsdr-right-pane>.bsdr-work-detail{--bsdr-surface:var(--dsw-alias-bg-base);box-shadow:none}
      .bsdr-work-detail{display:flex;flex-direction:column;min-height:0;overflow:hidden;margin:0;padding:12px}
      .bsdr-work-heading{display:flex;align-items:start;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;flex:none}
      .bsdr-work-identity{min-width:0;flex:1 1 200px;overflow-wrap:anywhere}.bsdr-work-heading h3,.bsdr-work-heading p{margin:0}.bsdr-work-meta{font-size:12px;color:var(--bsdr-muted)}
      .bsdr-work-heading .bsdr-source>button{padding:4px 8px;border:1px solid var(--bsdr-border);border-radius:6px}
      .bsdr-versions{display:flex;justify-content:flex-end;flex:none;gap:6px;flex-wrap:wrap;max-height:88px;overflow:auto;padding:4px;margin:4px 0}
      .bsdr-right-pane .bsdr-versions button{padding:3px 8px;font-size:12px}.bsdr-versions button[data-state=failed]{color:var(--dsw-alias-state-error-primary)}
      .bsdr-right-pane .bsdr-versions button[aria-pressed=true],.bsdr-right-pane .bsdr-primary-action{border-color:var(--bsdr-blue);background:var(--bsdr-blue);color:#fff}
      .bsdr-versions:focus-visible,.bsdr-work-preview:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:-2px}
      .bsdr-work-detail>.bsdr-tabs{margin:6px 0;flex:none;flex-wrap:nowrap;overflow:auto}.bsdr-work-detail>.bsdr-tabs button{flex:1 0 auto;padding:6px 8px;white-space:nowrap;background:transparent;border:0;border-radius:0;border-bottom:2px solid transparent}.bsdr-work-detail>.bsdr-tabs button[aria-selected=true]{color:var(--dsw-alias-link);border-bottom-color:var(--dsw-alias-link)}.bsdr-work-detail>p{flex:none;margin:6px 0;max-height:80px;overflow:auto;font-size:12px}
      .bsdr-work-panel,.bsdr-overview,.bsdr-work-detail .bsdr-music{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}
      .bsdr-work-detail .bsdr-music{margin:0;padding:0;border:0}.bsdr-work-detail .bsdr-music h4{margin-top:16px}
      .bsdr-overview-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start;gap:16px}
      .bsdr-overview-media{min-width:0;overflow-wrap:anywhere}
      .bsdr-right-pane .bsdr-overview-media .bsdr-work-preview{display:block;max-height:min(58vh,500px);object-fit:contain;border-radius:8px;background:#000}
      .bsdr-overview-grid .bsdr-specs{display:block;min-width:0;overflow-wrap:anywhere}.bsdr-overview-grid .bsdr-specs p{margin:0 0 6px}
      .bsdr-overview-grid .bsdr-specs section{border-top:1px solid var(--bsdr-border);padding:8px 0}.bsdr-overview-grid .bsdr-specs h4{margin:0 0 4px}
      .bsdr-overview-facts{margin:0}.bsdr-overview-facts div{display:flex;justify-content:space-between;align-items:baseline;gap:4px 12px;flex-wrap:wrap;margin:4px 0}.bsdr-overview-facts dd{margin:0;color:var(--dsw-alias-label-secondary)}
      .bsdr-publication-warning{border:1px solid currentColor;border-radius:6px;padding:8px;color:var(--dsw-alias-state-warning-primary)}
      @container video-card (max-width:460px){.bsdr-overview-grid{grid-template-columns:minmax(0,1fr)}}
      .bsdr-work-scroll{flex:1;min-height:0;overflow:auto;scroll-padding-block:12px;padding:4px 4px 12px}.bsdr-work-scroll :is(input,button,a){scroll-margin-block:12px}
      .bsdr-overview[hidden],.bsdr-work-scroll[hidden]{display:none}
      .bsdr-work-detail .bsdr-cover-gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr));gap:10px}
      .bsdr-cover-gallery figure,.bsdr-diagnostic-list li{margin:0;padding:8px;border:1px solid var(--bsdr-border);border-radius:8px}
      .bsdr-cover-gallery img{display:block;width:100%;height:106px;object-fit:contain}.bsdr-cover-gallery figcaption{font-size:.82em;text-align:center;margin-top:4px}
      .bsdr-diagnostic-list{display:grid;gap:8px;padding:0;list-style:none}
      .bsdr-delivery-facts,.bsdr-readiness-checks{display:grid;gap:8px}.bsdr-readiness-checks>div{border-bottom:1px solid var(--bsdr-border);padding:.45em 0}
      .bsdr-publication-rows{list-style:none;padding:0}.bsdr-publication-rows>li{border-top:1px solid var(--bsdr-border);padding:12px 0;overflow-wrap:anywhere}
      .bsdr-publication-rows dd{white-space:pre-wrap;min-width:0}
      .bsdr-publication-covers{display:flex;flex-wrap:wrap;gap:12px}.bsdr-publication-covers figure{margin:0;min-width:0}.bsdr-publication-covers img{display:block;max-width:140px;max-height:120px;object-fit:contain}
      .bsdr-actions{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:10px 0 0;border-top:1px solid var(--bsdr-border);background:var(--bsdr-surface);max-height:40%;overflow:auto}
      .bsdr-actions button{max-width:100%;white-space:normal}.bsdr-publication-action{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.bsdr-publication-action small{overflow-wrap:anywhere}
      .bsdr-main .bsdr-words{max-height:none;overflow:visible}
      .bsdr-proof:has(>.bsdr-proof-grid){display:flex;flex-direction:column;height:100%}
      .bsdr-proof-grid{display:grid;flex:1 0 128px;min-height:0;grid-template-columns:minmax(0,1.25fr) minmax(142px,.9fr);grid-template-rows:minmax(0,1fr);gap:12px}
      .bsdr-proof-grid h4{margin:0;font-size:13px}.bsdr-timeline,.bsdr-segment-preview{min-width:0}
      .bsdr-timeline{display:flex;flex-direction:column;overflow:auto}.bsdr-timeline>:not(.bsdr-segments){flex:none}
      .bsdr-timeline>header,.bsdr-preview-controls{display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap}
      .bsdr-timeline>header small,.bsdr-segments time,.bsdr-preview-controls time,.bsdr-diff small{color:var(--bsdr-muted);font-variant-numeric:tabular-nums;font-size:11px}
      .bsdr-segments{flex:1 0 3em;overflow:auto;margin:6px 0;overscroll-behavior:contain}
      .bsdr-right-pane .bsdr-segments button{display:grid;grid-template-columns:2ch minmax(0,1fr) auto;align-items:center;gap:1px 5px;text-align:start;width:100%;padding:5px 6px;background:transparent;border:1px solid transparent;border-bottom-color:var(--bsdr-border);border-radius:4px;font-size:13px}
      .bsdr-sentence-editor{display:grid;grid-template-columns:2ch minmax(0,1fr);gap:2px 5px;padding:5px 6px;border:1px solid var(--bsdr-blue);border-radius:4px;background:color-mix(in srgb,var(--bsdr-blue) 6%,transparent)}
      .bsdr-sentence-editor small{grid-area:1/1/3/2;align-self:center;color:var(--bsdr-muted)}
      .bsdr-sentence-editor input{grid-column:2;width:100%;min-width:0;box-sizing:border-box;padding:3px 4px;color:inherit;background:var(--bsdr-bg,transparent);font:inherit;border:1px solid var(--bsdr-blue);border-radius:3px}
      .bsdr-words>summary{width:100%;cursor:pointer;color:var(--bsdr-muted);font-size:12px}details.bsdr-words:not([open])>summary~*{display:none}.bsdr-sentence-tools{display:flex;gap:4px;flex-wrap:wrap;margin:4px 0}.bsdr-sentence-tools button{font:inherit;font-size:12px}
      .bsdr-segments button small{grid-area:1/1/3/2;color:var(--bsdr-muted)}.bsdr-segments button span{grid-area:2/2;overflow-wrap:anywhere}
      .bsdr-right-pane .bsdr-segments button[aria-pressed=true]{border-color:var(--bsdr-blue);background:color-mix(in srgb,var(--bsdr-blue) 9%,transparent)}
      .bsdr-right-pane .bsdr-timeline .bsdr-words{display:flex;flex-flow:row wrap;gap:4px;padding:6px;border-radius:5px;margin:8px 0 0;min-width:0}
      .bsdr-words legend{font-size:12px}.bsdr-timeline .bsdr-words label{max-width:100%}.bsdr-timeline .bsdr-words input{field-sizing:content;min-width:3em;max-width:100%;width:auto;box-sizing:border-box;padding:3px 5px;font:inherit;border-radius:3px}
      .bsdr-segment-preview{overflow:auto}.bsdr-right-pane .bsdr-segment-preview video{display:block;width:100%;height:clamp(140px,36vh,380px);max-height:none;object-fit:contain;background:#111;margin:6px 0;border-radius:6px}
      .bsdr-right-pane .bsdr-preview-controls button{padding:3px 8px;font-size:12px}.bsdr-selected-text{font-weight:550;margin:6px 0}
      .bsdr-diff ul{padding:0;list-style:none}.bsdr-diff small{display:block}.bsdr-proof-evidence{margin:12px 0 0}
      @container video-card (max-width:420px){.bsdr-proof-grid{grid-template-columns:minmax(0,1fr);grid-template-rows:fit-content(45%) minmax(0,1fr)}.bsdr-segment-preview{grid-row:1}.bsdr-right-pane .bsdr-segment-preview video{height:clamp(100px,22vh,180px)}}
      .bsdr-file-actions{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 12px}.bsdr-rejected-files li{color:var(--dsw-alias-state-error-primary)}.bsdr-file-actions button{max-width:100%;white-space:normal}
      @media(max-width:760px){.bsdr-main{padding:12px}.bsdr-work-detail{padding:8px}.bsdr-main .bsdr-filter{gap:6px}.bsdr-work-heading{gap:4px 8px}}
      @media(prefers-reduced-motion:reduce){.bsdr-file{transition:none}}
      @media(prefers-color-scheme:dark){.bsdr-card{--bsdr-text:var(--dsw-alias-label-primary,#f2f4f7);--bsdr-muted:var(--dsw-alias-label-tertiary,#9299a3);--bsdr-border:var(--dsw-alias-border-l2,#343942);--bsdr-surface:var(--dsw-alias-bg-module-platform,#1b1e23);box-shadow:0 1px 2px color-mix(in srgb,#000 24%,transparent)}}
    `;
    const styleId = "@baishang-ai/dsh-delivery-results/styles";
    if (typeof document !== "undefined" && document.querySelector(`style[data-plugin-css="${styleId}"]`) === null) {
      const tag = document.createElement("style");
      tag.dataset.plugin = "@baishang-ai/dsh-delivery-results";
      tag.dataset.pluginCss = styleId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    function object(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function validIsoTimestamp(value) {
      if (typeof value !== "string" || value.length > 64) return false;
      const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/u.exec(value);
      if (!parts || !Number.isFinite(Date.parse(value))) return false;
      const [, year, month, day, hour, minute, second] = parts.map((part) => part === undefined ? 0 : Number(part));
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && hour <= 23 && minute <= 59 && second <= 59;
    }

    function validAccount(value) {
      return typeof value === "string" && value.length <= 300 && value.trim().length > 0;
    }

    function validVideoIdentity(value) {
      if (!object(value)) return false;
      const current = Object.hasOwn(value, "video_sha256") || Object.hasOwn(value, "sequence");
      const keys = ["id", "source_sha256", "date", "duration_seconds", ...(current ? ["video_sha256", "sequence"] : [])];
      if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return false;
      if (typeof value.source_sha256 !== "string" || value.source_sha256.length !== 64 || !HEX64.test(value.source_sha256)) return false;
      if (typeof value.date !== "string" || value.date.length !== 8 || !/^\d{8}$/u.test(value.date)) return false;
      if (!Number.isSafeInteger(value.duration_seconds) || value.duration_seconds < 1 || value.duration_seconds > 604800) return false;
      if (current && (
        typeof value.video_sha256 !== "string" || value.video_sha256.length !== 64 || !HEX64.test(value.video_sha256)
        || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || value.sequence > 999999
      )) return false;
      const year = Number(value.date.slice(0, 4));
      const month = Number(value.date.slice(4, 6));
      const day = Number(value.date.slice(6, 8));
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
        && value.id === `${value.date}-${value.duration_seconds}${current && value.sequence > 1 ? `-${value.sequence}` : ""}`;
    }

    function validPlatform(item) {
      if (!object(item) || typeof item.name !== "string" || typeof item.status !== "string" || !validAccount(item.account) || typeof item.observed_at !== "string") return false;
      if (Object.keys(item).some((key) => !PLATFORM_KEYS.has(key))) return false;
      if (item.name === "小红书" && !["未要求发布", "未提交", "等待人工审批"].includes(item.status)) return false;
      if (!TRUSTED_PLATFORM_NAMES.has(item.name)) return false;
      if (TRUSTED_PLATFORM_DETAILS[item.status] !== item.detail) return false;
      for (const key of ["account_id", "account_nickname"]) {
        if (Object.hasOwn(item, key) && item[key] !== null && !validAccount(item[key])) return false;
      }
      if (Object.hasOwn(item, "published_at") && item.published_at !== null && !validIsoTimestamp(item.published_at)) return false;
      const observed = item.observed_at === "未核验" || validIsoTimestamp(item.observed_at);
      if (!observed) return false;
      return item.status === "已发布并完成最终公开核验"
        ? item.account !== "UNKNOWN" && item.observed_at !== "未核验"
        : true;
    }

    function formatPlatform(platform) {
      const published = platform.status === "已发布并完成最终公开核验";
      const submitted = published || ["已提交，非最终公开状态", "审核中，非最终公开状态"].includes(platform.status);
      const concreteAccount = (value) => validAccount(value) && !["UNKNOWN", "CURRENT_AUTHENTICATED_SESSION"].includes(value.trim().toUpperCase());
      const account = [platform.account_id, platform.account, ...(platform.name === "快手" ? [platform.account_nickname] : [])].find(concreteAccount)?.trim() ?? "未获取";
      const publishedAt = published ? (validIsoTimestamp(platform.published_at) ? platform.published_at : "未获取") : "—";
      return {
        primary: `${platform.name}：${platform.submitted_video_sha256 && !submitted ? "已提交；" : ""}${platform.status === "未提交" ? "本报告未登记提交证据" : platform.status}`,
        metadata: `账号：${account} 时间：${publishedAt}`,
        versions: `已提交视频版本：${platform.submitted_video_sha256?.slice(0, 12) ?? "未核验"}；平台当前版本：未核验`,
        cover: "封面：未核验",
        coverReason: "尚无当前作品保存后最终封面与目标一致的证据。",
        title: `${platform.status}；${platform.detail}`
      };
    }

    function isUnverifiedCover(cover) {
      // The current publisher has no trusted final-cover comparison receipt.
      return object(cover) && Object.keys(cover).length === 3 &&
        ["status", "reason", "evidence_ref"].every(key => Object.hasOwn(cover, key)) &&
        cover.status === "NOT_VERIFIED" && cover.reason === "FINAL_COVER_EVIDENCE_UNAVAILABLE" && cover.evidence_ref === null;
    }

    function validContentBinding(record) {
      if (!Array.isArray(record.platforms) || record.platforms.some(p => !p || typeof p !== "object" || Array.isArray(p) ||
        (Object.hasOwn(p, "cover") && !isUnverifiedCover(p.cover)) || (Object.hasOwn(p, "submitted_video_sha256") && (
        !/^[0-9a-f]{64}$/u.test(p.submitted_video_sha256 ?? "") ||
        !["已提交，非最终公开状态", "审核中，非最终公开状态", "状态未知", "最终状态核验受阻"].includes(p.status) ||
        !Array.isArray(record.files) || !record.files.some(f => f?.kind === "video" && f?.sha256 === p.submitted_video_sha256)
      )))) return false;
      if (!Object.hasOwn(record, "content")) return true; // Historical records remain readable.
      const c = record.content;
      const keys = ["version", "video_sha256", "subtitle_sha256", "qc_status", "technical_status", "subtitle_sync_status"];
      if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== keys.length ||
          !keys.every(key => Object.hasOwn(c, key)) || typeof c.version !== "string" || !c.version.trim() || c.version.length > 80) return false;
      if (!/^[0-9a-f]{64}$/u.test(c.video_sha256 ?? "") ||
          (c.subtitle_sha256 !== null && !/^[0-9a-f]{64}$/u.test(c.subtitle_sha256 ?? ""))) return false;
      if (!["PASS", "FAIL", "BLOCKED", "NOT_RUN", "NOT_APPLICABLE"].includes(c.qc_status) ||
          !["PASS", "FAIL", "NOT_RUN"].includes(c.technical_status) ||
          !["PASS", "FAIL", "NOT_VERIFIED", "NEEDS_REVIEW", "NOT_APPLICABLE"].includes(c.subtitle_sync_status)) return false;
      if (["COMPLETED_LOCAL", "WAITING_HUMAN_APPROVAL", "PUBLISHED_VERIFIED"].includes(record.status) && c.qc_status !== "PASS") return false;
      if (["FAIL", "BLOCKED"].includes(c.qc_status) && !["PRODUCED_LOCAL", "NEEDS_REVISION", "BLOCKED"].includes(record.status)) return false;
      if (record.status === "SOURCE_MECHANICAL_QC_PASSED" && !["NOT_RUN", "NOT_APPLICABLE"].includes(c.qc_status)) return false;
      if (record.video_identity?.video_sha256 !== undefined && record.video_identity.video_sha256 !== c.video_sha256) return false;
      if (c.qc_status === "PASS" && (c.technical_status !== "PASS" ||
          c.subtitle_sync_status !== (c.subtitle_sha256 === null ? "NOT_APPLICABLE" : "PASS"))) return false;
      return Array.isArray(record.files) && record.files.some(f => f?.kind === "video" && f?.sha256 === c.video_sha256) &&
        (c.subtitle_sha256 === null || record.files.some(f => f?.kind !== "video" && f?.sha256 === c.subtitle_sha256));
    }

    function validRecord(record) {
      if (validProductionRecord(record)) return true;
      if (!object(record) || record.schema_version !== TOOL_SCHEMA || !validContentBinding(record)) return false;
  if (record.status === "PRODUCED_LOCAL" && !record.files?.some(f=>f.kind==="video")) return false;
      if (Object.hasOwn(record, "video_identity") && record.video_identity !== null && !validVideoIdentity(record.video_identity)) return false;
      if (typeof record.source_input_path !== "string" || !HEX64.test(record.source_input_sha256)) return false;
      if (typeof record.headline !== "string" || typeof record.summary !== "string" || typeof record.status !== "string") return false;
      const selectedText = SELECTED_PLATFORM_TEXT[record.status];
      const selectedScope = selectedText?.[0] === record.headline;
      if ((record.content && record.status === "COMPLETED_LOCAL" ? "已完成本地内容交付。" : selectedScope ? selectedText[0] : TRUSTED_HEADLINES[record.status]) !== record.headline) return false;
      if ((selectedScope ? selectedText[1] : TRUSTED_SUMMARIES[record.status]) !== record.summary &&
          !(record.status === "BLOCKED" && record.summary.length <= 1300 &&
            record.summary.startsWith(TRUSTED_SUMMARIES.BLOCKED + "\n任务说明："))) return false;
      if (!Array.isArray(record.platforms) || record.platforms.length > 128 || !Array.isArray(record.files) || record.files.length === 0 || record.files.length > 24) return false;
      const platformNames = new Set(record.platforms.map((item) => item?.name));
      if (platformNames.size !== record.platforms.length) return false;
      if (platformNames.has("小红书") && (["MIXED", "PUBLISHED_VERIFIED"].includes(record.status) ||
          record.platforms.some((item) => !["未要求发布", "未提交", "等待人工审批"].includes(item?.status)))) return false;
      const requested = record.platforms.filter((item) => item?.status !== "未要求发布");
      const allRequestedPublished = requested.length > 0 && requested.every((item) => item?.status === "已发布并完成最终公开核验");
      if (record.status !== "PRODUCED_LOCAL" && (record.status === "PUBLISHED_VERIFIED") !== allRequestedPublished) return false;
      if (record.status === "SOURCE_MECHANICAL_QC_PASSED" && record.platforms.some((item) => !["未要求发布", "未提交"].includes(item?.status))) return false;
      return record.platforms.every(validPlatform) && record.files.every((file) => (
        object(file) &&
        typeof file.label === "string" &&
        typeof file.path === "string" &&
        typeof file.name === "string" &&
        typeof file.kind === "string" &&
        HEX64.test(file.sha256) &&
        typeof file.mime === "string" &&
        typeof file.icon === "string" &&
        Number.isSafeInteger(file.size) && file.size >= 0 &&
        typeof file.token === "string"
      ));
    }

    function deliveryRecordFromEvent(event) {
      const production = productionRecordFromEvent(event);
      if (production) return production;
      const data = event?.data;
      const message = data?.message;
      const source = message?.source;
      const content = message?.content;
      const block = content?.[0];
      if (
        !object(event) ||
        event.type !== "tool/result" ||
        !Number.isSafeInteger(event.seq) ||
        event.seq < 0 ||
        !Number.isSafeInteger(data?.turn) ||
        data.turn < 0 ||
        !Number.isSafeInteger(data?.step) ||
        data.step < 0 ||
        !object(message) ||
        typeof message.id !== "string" ||
        message.id.length === 0 ||
        message.role !== "user" ||
        !object(source) ||
        source.kind !== "tool" ||
        typeof source.callId !== "string" ||
        source.callId.length === 0 ||
        !Array.isArray(content) ||
        content.length !== 1 ||
        !object(block) ||
        block.type !== "tool-result" ||
        block.toolCallId !== source.callId ||
        !Array.isArray(block.content) ||
        (block.isError !== undefined && typeof block.isError !== "boolean") ||
        block.isError === true ||
        data.error !== undefined
      ) return null;
      const meta = data.meta;
      if (!object(meta) || meta.kind !== META_KIND || !validRecord(meta.record)) return null;
      return { ...meta.record, seq: event.seq };
    }

    function buildDeliveryLocationData(context, scope) {
      const state = context.state;
      if (
        scope !== "turn" ||
        state?.record == null ||
        !Number.isSafeInteger(state.turn) ||
        state.turn < 0
      ) return null;
      return {
        kind: "turn",
        turn: state.turn,
        key: TURN_DATA_KEY,
        value: state.record
      };
    }

    const deliveryDefinition = {
      kind: "baishang-delivery-results",
      match: (event) => {
        if (event.type === "turn/start") return { id: String(event.data.turn), role: "start" };
        const record = deliveryRecordFromEvent(event);
        return record === null ? null : { id: String(event.data.turn), role: "update" };
      },
      start: (_context, match) => ({
        turn: match.event.data.turn,
        record: null
      }),
      update: (context, match) => {
        const record = deliveryRecordFromEvent(match.event);
        return record === null ? context.state : { ...context.state, record };
      },
      buildLocationData: buildDeliveryLocationData
    };

    function selectDelivery(owner) {
      const turn = owner?.turn;
      if (!Number.isSafeInteger(turn?.turn) || turn.turn < 0 || !Number.isSafeInteger(owner?.seq) || owner.seq < 0) return null;
      const data = turn.data;
      const candidate = typeof data?.get === "function" ? data.get(TURN_DATA_KEY) : null;
      const record = candidate && Number.isSafeInteger(candidate.seq) && candidate.seq <= owner.seq ? candidate : null;
      const runMs = turn.start && turn.end ? Math.max(0, turn.end.time - turn.start.time) : null;
      return { turn: turn.turn, closingSeq: owner.seq, record, runMs };
    }

    function deliveryRecordsFromProjection(projection, turn, closingSeq) {
      if (
        !object(projection) ||
        !Array.isArray(projection.turns) ||
        projection.turns.length > MAX_PROJECTED_TURNS ||
        !Number.isSafeInteger(turn) ||
        !Number.isSafeInteger(closingSeq)
      ) return null;
      const seen = new Set();
      const matched = [];
      for (const entry of projection.turns) {
        if (
          !object(entry) ||
          !Number.isSafeInteger(entry.turn) ||
          entry.turn < 0 ||
          seen.has(entry.record?.task_id ? `task:${entry.record.task_id}` : `turn:${entry.turn}`) ||
          !validRecord(entry.record) ||
          !Number.isSafeInteger(entry.record.seq) ||
          entry.record.seq < 0
        ) return null;
        seen.add(entry.record.task_id ? `task:${entry.record.task_id}` : `turn:${entry.turn}`);
        if (entry.turn === turn && (entry.record.task_id || entry.record.seq <= closingSeq)) matched.push(entry.record);
      }
      return matched;
    }

    function deliveryRecordFromProjection(projection, turn, closingSeq, taskId) {
      const records = deliveryRecordsFromProjection(projection, turn, closingSeq);
      return records?.findLast(record => taskId === undefined || record.task_id === taskId) ?? null;
    }

    function reconcileDelivery(matched, projection) {
      if (!object(matched)) return null;
      const current = deliveryRecordFromProjection(projection, matched.turn, matched.closingSeq, matched.record?.task_id);
      if (current) return current;
      // A newer result for this task updates its original card rather than
      // creating another card at each autonomous continuation turn.
      if (matched.record?.task_id && projection?.turns?.some(entry =>
          entry.record?.task_id === matched.record.task_id && entry.turn !== matched.turn)) return null;
      return matched.record ?? null;
    }

    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return null;
      const seconds = Math.floor(ms / 1000);
      const minutes = Math.floor(seconds / 60);
      const hours = Math.floor(minutes / 60);
      const parts = [];
      if (hours) parts.push(`${hours}h`);
      if (minutes % 60) parts.push(`${minutes % 60}m`);
      parts.push(`${seconds % 60}s`);
      return parts.join(" ");
    }

    function formatBytes(value) {
      if (!Number.isFinite(value) || value < 0) return "";
      if (value < 1024) return `${value} B`;
      const units = ["KB", "MB", "GB", "TB"];
      let amount = value / 1024;
      let unit = 0;
      while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024;
        unit += 1;
      }
      return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
    }

    function menuActionsFor(file) {
      const actions = [{ id: "open", labelKey: "open" }];
      if (file?.mime === "video/mp4" && String(file?.name ?? "").toLowerCase().endsWith(".mp4")
        || file?.mime === "video/quicktime" && String(file?.name ?? "").toLowerCase().endsWith(".mov")) {
        actions.push({ id: "quicktime", labelKey: "quicktime" });
      }
      actions.push(
        { id: "separator" },
        { id: "save", labelKey: "saveAs" },
        { id: "copy", labelKey: "copyPath" },
        { id: "finder", labelKey: "finder" }
      );
      return actions;
    }

    function FileIcon({ kind }) {
      if (kind === "video") return h("svg", { viewBox: "0 0 20 20", "aria-hidden": true },
        h("rect", { x: 3, y: 3.5, width: 14, height: 13, rx: 2 }), h("path", { d: "m8 7 5 3-5 3Z" }));
      if (kind === "image") return h("svg", { viewBox: "0 0 20 20", "aria-hidden": true },
        h("rect", { x: 3, y: 3.5, width: 14, height: 13, rx: 2 }), h("circle", { cx: 7, cy: 7.5, r: 1.2 }), h("path", { d: "m5 14 3.2-3.2 2.2 2 2.2-2.4L15 14" }));
      if (kind === "data") return h("svg", { viewBox: "0 0 20 20", "aria-hidden": true },
        h("path", { d: "M6.5 3.5h7l2.5 2.5v10.5h-12v-13Z" }), h("path", { d: "M13.5 3.5V6H16M7 10h6M7 13h6" }));
      return h("svg", { viewBox: "0 0 20 20", "aria-hidden": true },
        h("path", { d: "M6.5 3.5h7l2.5 2.5v10.5h-12v-13Z" }), h("path", { d: "M13.5 3.5V6H16M7 10h6M7 13h4" }));
    }

    async function requestAction(body, signal) {
      const response = await fetch(ACTION_ROUTE, {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) throw Object.assign(new Error(payload?.error?.message || `HTTP ${response.status}`), { code: payload?.error?.code });
      return payload;
    }

    async function refreshFile(record, file, sessionId, signal) {
      if (typeof sessionId !== "string" || !sessionId || !Number.isSafeInteger(record.seq)) {
        throw Object.assign(new Error("当前会话无法定位原始交付报告，原卡和文件保留。"), { code: "LEGACY_RECORD_UNAVAILABLE" });
      }
      const payload = await requestAction({ action: "refresh", sessionId, seq: record.seq }, signal);
      signal.throwIfAborted();
      const refreshed = payload.record;
      if (!validRecord(refreshed) || refreshed.seq !== record.seq ||
          refreshed.source_input_path !== record.source_input_path || refreshed.source_input_sha256 !== record.source_input_sha256
          || (refreshed.task_id ?? null) !== (record.task_id ?? null)) {
        throw Object.assign(new Error("交付报告身份发生变化，原卡和文件保留。"), { code: "DELIVERY_RECORD_CHANGED" });
      }
      const current = refreshed.files.find((item) => item.path === file.path && item.sha256 === file.sha256 && item.name === file.name && item.size === file.size);
      if (!current) throw Object.assign(new Error("原交付文件已发生变化，原卡和文件保留。"), { code: "DELIVERY_RECORD_CHANGED" });
      return current;
    }

    function saveFile(file, signal) {
      signal.throwIfAborted();
      const bridge = window.webkit?.messageHandlers?.baishangDeliverySave;
      if (!bridge) {
        const link = document.createElement("a");
        link.href = `${DOWNLOAD_ROUTE}/${encodeURIComponent(file.token)}`;
        link.download = file.name; link.rel = "noopener";
        document.body.appendChild(link); link.click(); link.remove();
        return Promise.resolve({ status: "handed-off" });
      }
      return new Promise((resolve, reject) => {
        const requestId = crypto.randomUUID();
        const cleanup = () => {
          window.removeEventListener("baishang-delivery-save", complete);
          signal.removeEventListener("abort", cancel);
        };
        const cancel = () => bridge.postMessage({ action: "cancel", requestId });
        const complete = (event) => {
          const result = event.detail;
          if (result?.requestId !== requestId || !["saved", "cancelled", "failed"].includes(result.status) || typeof result.message !== "string") return;
          cleanup(); resolve(result);
        };
        window.addEventListener("baishang-delivery-save", complete);
        signal.addEventListener("abort", cancel, { once: true });
        try { bridge.postMessage({ action: "save", requestId, token: file.token }); }
        catch (error) { cleanup(); reject(error); }
      });
    }

    Object.assign(zh, {"legacyReadOnly":"历史记录（只读）","legacyFileMissing":"原文件已不存在或所在目录不可用。历史卡保留，不会重新生成。","legacyFileForbidden":"当前账号或目录权限不允许读取这个原文件。历史卡与文件均保留。","legacyRecordMissing":"原会话或交付记录暂不可读。历史卡与文件均保留。","legacyFileChanged":"原文件或记录已变化，暂不播放。历史卡与文件均保留。","legacyFileReadTimeout":"原文件读取超时。可重新读取，历史卡与文件均保留。","legacyFileUnavailable":"暂时无法验证这个原文件。历史卡与文件均保留。","legacyPlaybackUnavailable":"浏览器暂时无法播放这个原文件。原卡和文件保留，可重新读取。"});
    Object.assign(en, {"legacyReadOnly":"Historical record (read only)","legacyFileMissing":"The original file or its directory is unavailable. The card is retained; no regeneration is started.","legacyFileForbidden":"The current account or directory permissions do not allow this file to be read. The original card and files are retained.","legacyRecordMissing":"The original conversation or delivery record is unavailable. The card and files are retained.","legacyFileChanged":"The original file or record has changed. Playback is unavailable; the card and files are retained.","legacyFileReadTimeout":"Reading the original file timed out. You can read it again; the card and files are retained.","legacyFileUnavailable":"The original file could not be verified. The card and files are retained.","legacyPlaybackUnavailable":"The browser could not play the original file. The card and files are retained; you can read it again."});
    function legacyFileError(reason, t) {
      const code = reason?.code ?? reason?.videoSettingsError?.code ?? reason?.message;
      const key = ['FILE_MISSING', 'SESSION_CWD_UNAVAILABLE'].includes(code) ? 'legacyFileMissing'
        : ['MEMBER_CHANGED', 'DELIVERY_RECORD_NOT_OWNED', 'AUTHORITY_REQUIRED', 'DELIVERY_PATH_PROTECTED',
          'DELIVERY_WORKSPACE_MISMATCH', 'FORBIDDEN', 'READ_ACCESS_REVOKED'].includes(code) ? 'legacyFileForbidden'
        : ['DELIVERY_RECORD_NOT_FOUND', 'LEGACY_RECORD_UNAVAILABLE'].includes(code) ? 'legacyRecordMissing'
        : ['DELIVERY_RECORD_CHANGED', 'WORK_IDENTITY_CHANGED'].includes(code) ? 'legacyFileChanged'
        : ['READ_TIMEOUT', 'LEGACY_FILE_READ_TIMEOUT'].includes(code) ? 'legacyFileReadTimeout'
        : 'legacyFileUnavailable';
      return t(key);
    }

    // Reuse the existing read-only record refresh and range route. Never migrate
    // a historical record or create a new task to make its files available.
    function LegacyFilePreview({ record, file, sessionId, t }) {
      const [state, setState] = React.useState(null);
      const [retry, setRetry] = React.useState(0);
      const player = React.useRef(null);
      const identity = JSON.stringify([sessionId, record.seq, record.task_id ?? null, record.source_input_sha256,
        file.path, file.sha256, file.name, file.size, file.mime]);
      React.useEffect(() => {
        const control = new AbortController();
        const read = boundedRead(control.signal, FILES_READ_TIMEOUT_MS, 'LEGACY_FILE_READ_TIMEOUT');
        setState({ identity, pending: true });
        void read.run(refreshFile(record, file, sessionId, AbortSignal.any([control.signal, read.signal]))).then(fresh => {
          if (control.signal.aborted) return;
          if (!['video/mp4', 'video/quicktime'].includes(fresh.mime)
            || fresh.mime !== file.mime || !/^[A-Za-z0-9_-]{1,256}$/.test(fresh.token))
            throw Object.assign(new Error('INVALID_DOWNLOAD_TOKEN'), { code: 'INVALID_DOWNLOAD_TOKEN' });
          setState({ identity, src: DOWNLOAD_ROUTE + '/' + fresh.token });
        }).catch(reason => {
          if (!control.signal.aborted) setState({ identity, error: legacyFileError(reason, t) });
        });
        return () => { control.abort(); player.current?.pause(); };
      }, [identity, retry]);
      if (state?.identity !== identity || state.pending) return h('p', { role: 'status' }, t('validating'));
      return h('div', null, state.src
        ? h(WorkVideo, { playerRef: player, className: 'bsdr-work-preview', controls: true, preload: 'metadata',
          src: state.src, 'aria-label': file.label,
          onError: () => { player.current?.pause(); setState(current => current?.identity === identity ? { identity, error: t('legacyPlaybackUnavailable') } : current); } })
        : h('p', { role: 'status' }, state.error),
        !state.src ? h('button', { type: 'button', onClick: () => setRetry(value => value + 1) }, t('retryRead')) : null);
    }

    function DeliveryCard({ matched, t, useProjection, sessionId, registerCardGuard, resolvedRecord, legacyReadOnly = false }) {
      const projection = typeof useProjection === "function" ? useProjection(PROJECTION_KEY) : undefined;
      const record = resolvedRecord ?? reconcileDelivery(matched, projection);
      const { runMs } = matched;
      const [menu, setMenu] = React.useState(null);
      const [feedback, setFeedback] = React.useState(null);
      const menuRef = React.useRef(null);
      const operation = React.useRef(null);
      const [busy, setBusy] = React.useState(null);
      const [tab, setTab] = React.useState("overview");
      const [diagnosticTab, setDiagnosticTab] = React.useState("environment");
      React.useLayoutEffect(() => {
        if (!registerCardGuard) return;
        const guard = () => {
          if (!operation.current) return true;
          window.alert(t('actionRunning')); return false;
        };
        return registerCardGuard(guard);
      }, [registerCardGuard, t]);
      const tabId = React.useId();
      const identity = `${sessionId}:${matched.turn}:${record?.seq}:${record?.source_input_sha256}`;
      React.useEffect(() => {
        setMenu(null); setFeedback(null); setBusy(null); setTab("overview"); setDiagnosticTab("environment");
        return () => {
          const pending = operation.current;
          operation.current = null;
          pending?.abort();
        };
      }, [identity]);

      React.useEffect(() => {
        if (!menu) return undefined;
        const close = (event) => {
          if (!menuRef.current?.contains(event.target)) setMenu(null);
        };
        const key = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setMenu(null);
          }
        };
        document.addEventListener("pointerdown", close);
        document.addEventListener("keydown", key);
        menuRef.current?.querySelector("button,a")?.focus();
        return () => {
          document.removeEventListener("pointerdown", close);
          document.removeEventListener("keydown", key);
        };
      }, [menu]);

      const showMenu = (event, file) => {
        event.preventDefault();
        if (operation.current) return;
        const x = Math.max(8, Math.min(event.clientX || 8, window.innerWidth - 258));
        const y = Math.max(8, Math.min(event.clientY || 8, window.innerHeight - 250));
        setMenu({ x, y, file });
      };

      const act = async (file, action) => {
        if (operation.current) return;
        const controller = new AbortController();
        operation.current = controller;
        const current = () => operation.current === controller;
        setMenu(null); setFeedback(null);
        setBusy({ text: t("validating"), cancellable: true });
        try {
          if (action === "copy") {
            if (!navigator.clipboard?.writeText) throw new Error(t("copyFailed"));
            setBusy({ text: t("working"), cancellable: false });
            await navigator.clipboard.writeText(file.path);
            if (current()) setFeedback({ text: t("copied"), error: false });
            return;
          }
          const fresh = await refreshFile(record, file, sessionId, controller.signal);
          if (!current()) return;
          controller.signal.throwIfAborted();
          if (action === "save") {
            setBusy({ text: t("savePending"), cancellable: true });
            const result = await saveFile(fresh, controller.signal);
            if (current()) setFeedback({ text: result.status === "handed-off" ? t("downloadStarted") : result.message, error: result.status === "failed" });
          } else {
            setBusy({ text: t("working"), cancellable: false });
            await requestAction({ token: fresh.token, action }, controller.signal);
            if (current()) setFeedback({ text: t(action === "finder" ? "revealed" : "opened"), error: false });
          }
        } catch (error) {
          if (current()) setFeedback({
            text: controller.signal.aborted ? t("cancelled") : `${t("actionFailed")}：${legacyReadOnly ? legacyFileError(error, t) : error instanceof Error ? error.message : String(error)}`,
            error: !controller.signal.aborted
          });
        } finally {
          if (current()) { operation.current = null; setBusy(null); }
        }
      };

      if (record === null) return null;
      const duration = formatDuration(runMs);
      // D7-VC (D7-1): a delivered paid source video is never presented as PRODUCTION_FAILED.
      const sourceText = deliveredSourceRecord(record) ? recordText(record) : null;
      const headline = sourceText?.[0] ?? SELECTED_PLATFORM_TEXT[record.status]?.[0] ?? record.headline;
      const summary = sourceText?.[1] ?? SELECTED_PLATFORM_TEXT[record.status]?.[1] ?? record.summary;
      return h("section", { className: "bsdr-card", "aria-label": headline },
        h("div", { className: "bsdr-meta" },
          h("span", { className: "bsdr-state" }, duration ? `${t("processed")} ${duration}` : t("processed")),
          h("div", { className: "bsdr-meta-right" },
            record.video_identity ? h("span", { className: "bsdr-video-id" }, `编号：${record.video_identity.id}`) : null,
            h("span", { className: "bsdr-status", title: legacyReadOnly ? undefined : record.status }, legacyReadOnly ? t("legacyReadOnly") : record.status)
          )
        ),
        h("h3", { className: "bsdr-headline" }, headline),
        summary ? h("p", { className: "bsdr-summary" }, summary) : null,
        h("div", { className: "bsdr-tabs", role: "tablist", "aria-label": t("videoCards") },
          ["overview", "readiness", "progress", "proofreading", "publishing", "delivery", "diagnostics"].map(key =>
            h("button", { key, type: "button", role: "tab", id: tabId + "-" + key,
              "aria-selected": tab === key, "aria-controls": tabId + "-panel", tabIndex: tab === key ? 0 : -1,
              onClick: () => setTab(key), onKeyDown: event => {
                const keys = ["overview", "readiness", "progress", "proofreading", "publishing", "delivery", "diagnostics"];
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? 0 : event.key === "End" ? keys.length - 1 :
                  (keys.indexOf(key) + (event.key === "ArrowRight" ? 1 : -1) + keys.length) % keys.length;
                setTab(keys[next]); document.getElementById(tabId + "-" + keys[next])?.focus();
              }
            }, t(key)))),
        h("div", { className: "bsdr-detail", role: "tabpanel", id: tabId + "-panel", "aria-labelledby": tabId + "-" + tab },
        tab === "readiness" ? h("p", null, t("noReadiness")) : null,
        tab === "progress" && !record.production ? h("p", null, t("noProgress")) : null,
        tab === "proofreading" && !record.content ? h("p", null, t("noProofreading")) : null,
        tab === "diagnostics" ? h(React.Fragment, null,
          h("div", { className: "bsdr-tabs", role: "tablist", "aria-label": t("diagnostics") },
            ["environment", "regression", "execution", "unknown"].map(key => h("button", { key, type: "button", role: "tab",
              id: tabId + "-" + key, "aria-selected": diagnosticTab === key, "aria-controls": tabId + "-diagnostic",
              onClick: () => setDiagnosticTab(key) }, t(key)))),
          h("div", { role: "tabpanel", id: tabId + "-diagnostic", "aria-labelledby": tabId + "-" + diagnosticTab },
            h("p", null, t(diagnosticTab === "environment" ? "noEnvironment" : "noRegression")),
            diagnosticTab === "regression" && record.production ? h("dl", null,
              h("dt", null, t("taskId")), h("dd", null, record.task_id),
              h("dt", null, t("errorCode")), h("dd", null, legacyReadOnly && record.production.error_code ? legacyFileError({ code: record.production.error_code }, t) : record.production.error_code ?? t("unverified")),
              h("dt", null, t("observedAt")), h("dd", null, record.production.observed_at)) : null,
            record.files.length ? h("p", null, t("filesPreserved")) : null)) : null,
        ["overview", "progress"].includes(tab) && record.production ? h("p", { className: "bsdr-summary" },
          (record.production.render ? `本地版本：${record.production.render.version}\n` : '') +
          (record.status === 'PRODUCED_LOCAL_ASSETS' ? '本版本仅包含素材，未产出新视频' : record.production.specs ? `时长：${record.production.specs.duration.toFixed(2)} 秒；规格：${record.production.specs.width}×${record.production.specs.height} ${record.production.specs.video_codec}` : '时长与规格：未核验') +
          '\n' + record.production.checks.map(c => `${c.name}：${({PASS:'通过',FAIL:'不通过',BLOCKED:'受阻',NEEDS_REVIEW:'待复核',NOT_RUN:'未执行',NOT_VERIFIED:'未核验',NOT_APPLICABLE:'不适用',AVAILABLE:'文件已提供'})[c.status]}`).join('；') +
          (record.production.error_code ? `\n本次处理：${legacyReadOnly ? legacyFileError({ code: record.production.error_code }, t) : record.production.error_code}` : '')) : null,
        ["overview", "proofreading"].includes(tab) && record.content ? h("p", { className: "bsdr-summary" },
          `本地版本：${record.content.version}（视频 ${record.content.video_sha256.slice(0, 12)}）\n字幕版本：${record.content.subtitle_sha256?.slice(0, 12) ?? "未提供"}；同步：${({ PASS: "通过", FAIL: "不通过", NOT_VERIFIED: "未核验", NEEDS_REVIEW: "待复核", NOT_APPLICABLE: "不适用" })[record.content.subtitle_sync_status]}`) : null,
        ["overview", "publishing"].includes(tab) && !record.platforms.length ? h("p", { className: "bsdr-summary" }, t("notPublished")) : null,
        ["overview", "publishing"].includes(tab) && record.production && record.platforms.length ? h("ul", {className:'bsdr-platforms'}, record.platforms.map(platform => h('li', {key:platform.platform,className:'bsdr-platform'},
          h('span',null,`${({douyin:'抖音',wechat_channels:'视频号',kuaishou:'快手'})[platform.platform] ?? platform.platform}：${({NOT_REQUESTED:'未选择／未要求',NOT_SUBMITTED:'未提交',SUBMITTED:'已提交',UNDER_REVIEW:'审核中',PUBLISHED_VERIFIED:'已发布并核验',REJECTED:'平台已拒绝',REMOVED:'稿件已删除或下架',UNKNOWN:'状态未知',VERIFICATION_BLOCKED:'核验受阻'})[platform.status]}${platform.submitted && ['UNKNOWN','VERIFICATION_BLOCKED'].includes(platform.status)?'（保留原已提交记录）':''}；封面：${({PASS:'通过',FAIL:'不通过',BLOCKED:'受阻',NEEDS_REVIEW:'待复核',NOT_RUN:'未执行',NOT_VERIFIED:'未核验',NOT_APPLICABLE:'不适用',AVAILABLE:'文件已提供'})[platform.cover.status]}`)))) : null,
        ["overview", "publishing"].includes(tab) && !record.production && record.platforms.length ? h("ul", { className: "bsdr-platforms" }, record.platforms.map((platform, index) => {
          const display = formatPlatform(platform);
          return h("li", { className: "bsdr-platform", key: `${platform.name}-${index}`, title: display.title },
            h("span", null,
              h("div", { className: "bsdr-platform-primary bsdr-platform-name" }, display.primary),
              h("div", { className: "bsdr-platform-meta bsdr-platform-info" },
                h("span", null, display.metadata),
                h("span", { className: "bsdr-platform-cover", "aria-label": `${platform.name}封面验收：未核验`, title: display.coverReason }, display.cover)
              ),
              h("div", { className: "bsdr-platform-meta" }, display.versions)
            )
          );
        })) : null,
        ["overview", "delivery"].includes(tab) ? h(React.Fragment, null,
        h("h4", { className: "bsdr-files-title" }, `${t("files")}：`),
        h("ul", { className: "bsdr-files" }, record.files.map((file) =>
          h("li", { key: file.token },
            h("button", {
              type: "button",
              className: "bsdr-file",
              disabled: Boolean(busy),
              title: file.path,
              "aria-label": `${t("open")}：${file.label}`,
              "aria-haspopup": "menu",
              onClick: () => act(file, "open"),
              onContextMenu: (event) => showMenu(event, file),
              onKeyDown: (event) => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  const box = event.currentTarget.getBoundingClientRect();
                  showMenu({ preventDefault: () => event.preventDefault(), clientX: box.left + 20, clientY: box.bottom }, file);
                }
              }
            },
              h("span", { className: "bsdr-file-icon" }, h(FileIcon, { kind: file.icon })),
              h("span", { className: "bsdr-file-copy" },
                h("span", { className: "bsdr-file-label" }, file.label),
                h("span", { className: "bsdr-file-name" }, file.name)
              ),
              h("span", { className: "bsdr-file-size" }, formatBytes(file.size))
            ),
            legacyReadOnly && file.kind === "video" && ["video/mp4", "video/quicktime"].includes(file.mime)
              ? h(LegacyFilePreview, { key: file.path + ":" + file.sha256, record, file, sessionId, t }) : null,
            tab === "delivery" ? h(FileDetails, {sha256:file.sha256, t}) : null
          )))) : null),
        h("div", { className: `bsdr-feedback${feedback?.error ? " is-error" : ""}`, role: feedback?.error ? "alert" : "status", "aria-live": "polite" }, busy?.text || feedback?.text || "",
          busy?.cancellable ? h("button", { type: "button", onClick: () => {
            setBusy({ text: t("cancelling"), cancellable: false });
            operation.current?.abort();
          } }, t("cancel")) : null),
        menu ? h("div", {
          ref: menuRef,
          className: "bsdr-menu",
          role: "menu",
          "aria-label": t("menu"),
          style: { left: `${menu.x}px`, top: `${menu.y}px` }
        }, menuActionsFor(menu.file).map((item, index) => item.id === "separator"
          ? h("div", { className: "bsdr-menu-separator", role: "separator", key: `separator-${index}` })
          : h("button", { type: "button", role: "menuitem", key: item.id, onClick: () => act(menu.file, item.id) }, t(item.labelKey)))) : null
      );
    }

    // Alpha2 turnTail is a list: its entries receive owner props, not chain matched props.
    function DeliveryCardSlot(props) {
      const matched = selectDelivery(props);
      const projection = typeof props.useProjection === "function" ? props.useProjection(PROJECTION_KEY) : undefined;
      if (matched === null) return null;
      const records = deliveryRecordsFromProjection(projection, matched.turn, matched.closingSeq);
      const renderRecord = record => {
        if (record == null) return null;
        const ref = record?.work_ref;
        if (productionObject(ref) && productionText(ref.workId) && Number.isSafeInteger(ref.version) && ref.version > 0)
          return h(ConversationWorkCard, { ...props, key: ref.workId, workId: ref.workId, version: ref.version });
        return h(ConversationLegacyCard, { ...props, key: record.task_id ?? record.seq, matched: { ...matched, record } });
      };
      return records?.length ? h(React.Fragment, null, records.map(renderRecord)) : renderRecord(matched.record);
    }

    function readableTime(value, t) {
      return typeof value === 'string' && Number.isFinite(Date.parse(value))
        ? new Date(value).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : t('unknown');
    }
    Object.assign(zh,{COLLECTION_STOPPED:'本地收集已停止',COLLECTION_DEADLINE_REACHED:'本地收集已到期',QC_FAILED:'本地质检未通过',QC:'本地质检中',DELIVERY_PENDING:'交付登记待确认'});
    Object.assign(en,{COLLECTION_STOPPED:'Local collection stopped',COLLECTION_DEADLINE_REACHED:'Local collection deadline reached',QC_FAILED:'Local QC did not pass',QC:'Local QC in progress',DELIVERY_PENDING:'Delivery registration pending'});
    Object.assign(zh,{POSTPROCESS_FAILED:'源视频已保留，字幕封面制作失败',POSTPROCESS_RECOVERY_UNKNOWN:'字幕封面恢复已受理，结果待核验',retryPostprocess:'重新制作字幕封面'});
    Object.assign(en,{POSTPROCESS_FAILED:'Source retained; subtitles and cover failed',POSTPROCESS_RECOVERY_UNKNOWN:'Post-processing recovery accepted; result unconfirmed',retryPostprocess:'Recreate subtitles and cover'});
    function workState(value, t) {
      if (value === 'COMPLETED') return t('localRenderCompleted');
      if (value === 'FAILED') return t('localAttemptFailed');
      return Object.hasOwn(zh, value) ? t(value) : value || t('unknown');
    }
    const validWorkVersion = value => Number.isSafeInteger(value) && value > 0;
    function workTitle(work, t) {
      const title = typeof work?.title === 'string' ? work.title.trim() : '';
      return title && ![work.workId, work.displayId, work.sourceSessionId].includes(title) ? title : t('unnamedWork');
    }
    // D1-VC (chat D): latest and available versions are labelled separately, and a
    // latest version that is not completed always shows its own state.
    function versionTagText(work, item, t) {
      const parts = ['V' + item.version];
      if (item.version === work.currentVersion) parts.push(t('latestState'));
      if (item.version === work.availableVersion) parts.push(t('availableVersion'));
      if (item.status !== 'COMPLETED') parts.push(workState(item.status, t));
      return parts.join(' · ');
    }
    function WorkVersionTags({ work, t, viewedVersion }) {
      const versions = (work.versions ?? []).filter(item => validWorkVersion(item.version));
      const shown = versions.filter(item => item.version === work.currentVersion || item.version === work.availableVersion || item.version === viewedVersion);
      return h('span', { className: 'bsdr-version-tags' }, shown.length ? shown.map(item => {
        const current = item.version === work.currentVersion;
        const viewed = item.version === viewedVersion;
        const label = ['V' + item.version, viewed && t('viewedShort'), current && t('latestShort'),
          !current && item.version === work.availableVersion && t('availableShort'),
          item.status !== 'COMPLETED' && workState(item.status,t)].filter(Boolean).join(' · ');
        return h('span', { key:item.version, title:versionTagText(work,item,t) },
          h(Tag, { tone:item.status === 'FAILED' ? 'danger' : viewed || current ? 'info' : 'outline' },label));
      }) : t('versionMissing'));
    }
    // D1-VC (chat D): publication states stay distinct. A missing or unrecognized
    // value is shown as unknown, never as a raw code or blank that could read as a pass.
    function publicationStatusText(value, t) {
      if (value === 'NO_PUBLICATION_EVIDENCE') return t('noPublicationRecord');
      if (value === '等待人工审批') return t('manualApproval');
      value = ({ SUBMITTED_PRESENT: 'SUBMITTED', SUBMITTED_PROCESSING: 'SUBMITTED', SUBMITTED_UNDER_REVIEW: 'UNDER_REVIEW', PLATFORM_REJECTED: 'REJECTED' })[value] ?? value;
      if (publication.has(value)) return t(value);
      return t('UNKNOWN') + (typeof value === 'string' && value.trim() ? ' (' + value.slice(0, 64) + ')' : '');
    }
    // D2-VC (chat D, FOLLOWUP-D-1): PB-09 answers ALREADY_SUBMITTED (no new card) for a
    // platform that was submitted or may have been. Only a platform with a known
    // not-submitted state gets the "new read-only preview" hint; anything else, including
    // a missing or unknown state, gets the submitted hint, which promises nothing.
    const COPY_CHANGE_PREVIEW_STATES = Object.freeze(['NOT_REQUESTED', 'NOT_SUBMITTED']);
    function copyChangeAllowed(item, history) {
      return item.status === 'NO_PUBLICATION_EVIDENCE' ||
        COPY_CHANGE_PREVIEW_STATES.includes(item.status) && !history.some(prior => prior !== item &&
          prior.platform === item.platform && (!prior.account || !item.account || prior.account === item.account) &&
          !COPY_CHANGE_PREVIEW_STATES.includes(prior.status));
    }
    function publishCopyHintKey(status) {
      return COPY_CHANGE_PREVIEW_STATES.includes(status) ? 'publishCopyHint' : 'publishCopyHintSubmitted';
    }
    // D1-VC (chat D): the Host's delivery.state 'available' means files are recorded,
    // not that they were re-verified now.
    function deliveryStateText(value, t) {
      if (value === 'available') return t('deliveryRecorded');
      if (value === 'partial' || value === 'unavailable') return t(value);
      return t('unknown');
    }
    // D1-VC (chat D): file actions come only from a fresh Host re-verification of this
    // exact work version (the Host recomputes SHA-256 for every recorded artifact).
    // D4-VC (chat D, D4-1): editing failure messages. Codes are agreed with chat E (engine) and
    // chat C (C8-2 catalog); the colour and missing-audio lists below are the only card-side code lists.
    // D5-VC (chat D, D5-1): only codes a real producer emits. EDIT_COLOR_ORIGINAL_ONLY: chat E's media
    // engine (render_settings.validate_request, media-disk.mjs). EDIT_INGEST_AUDIO_REQUIRED: media engine
    // ingest (ingest-media.mjs:47, render_ingest.py:414). ASR_NO_AUDIO_TRACK is only an ASR recoveryReason
    // and stays with the ASR panel. The missing-audio sentence is the one the settings panel
    // (ui-settings-video video-error-messages.ts) and the Host catalog already use for this code.
    const EDIT_COLOR_REFUSAL_CODES = Object.freeze(['EDIT_COLOR_ORIGINAL_ONLY']);
    const EDIT_AUDIO_MISSING_CODES = Object.freeze(['EDIT_INGEST_AUDIO_REQUIRED']);
    const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.split('{' + key + '}').join(String(value)), text);
    const safeStage = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : null;
    function stageText(value, t) {
      const stage = safeStage(value);
      if (!stage) return null;
      if(stage==='LOCAL_RENDER_COMPLETED')return t('localRenderCompleted');
      const label = t('stage_' + stage);
      return label !== 'stage_' + stage ? label : t(stage)!==stage ? t(stage) : t('recordedStage');
    }
    Object.assign(zh,{recordedStage:'已记录阶段',recordedCheck:'检查项',NOT_VERIFIED:'未核验',NOT_APPLICABLE:'不适用',NOT_RUN:'未执行',NEEDS_REVIEW:'待复核',AVAILABLE:'已提供',BLOCKED:'受阻'});
    Object.assign(en,{recordedStage:'Stage recorded',recordedCheck:'Check',NOT_VERIFIED:'Unverified',NOT_APPLICABLE:'Not applicable',NOT_RUN:'Not run',NEEDS_REVIEW:'Needs review',AVAILABLE:'Available',BLOCKED:'Blocked','字幕同步':'Subtitle sync','画面质量':'Picture quality'});
    function StageEvidence({value,t}) {
      const code=safeStage(value);
      return code ? h(EvidenceReason,{code,t,label:t('stage')+': '+stageText(code,t)})
        : h('p',null,t('stage')+': '+t('unknownStage'));
    }
    const gb = bytes => (bytes / 1024 ** 3).toFixed(1);
    // D5-VC (chat D, D5-1; chat E's code reply): the Host ASR path reports a video without audio as
    // SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED with recoveryReason ASR_NO_AUDIO_TRACK (app/video-settings.mjs:472).
    // Only that pair reads as missing audio, with the card's existing ASR sentence; the code alone stays generic.
    const asrNoAudioTrack = (code, context) => code === 'SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED' && context?.recoveryReason === 'ASR_NO_AUDIO_TRACK';
    /** Chinese text for an editing failure code, with the safe code once; never a raw code alone. */
    function editingFailureText(code, context, t) {
      const known = rejectionCode(code);
      let text = known && EDIT_COLOR_REFUSAL_CODES.includes(known) ? t('colorOriginalOnly')
        : known && EDIT_AUDIO_MISSING_CODES.includes(known) ? t('editAudioMissing')
        : asrNoAudioTrack(known, context) ? t('ASR_NO_AUDIO_TRACK')
        : VideoErrorPresentation.videoErrorMessage(known ?? '');
      if (known === 'EDIT_DISK_SPACE_LOW') {
        const need = context?.requiredBytes, free = context?.availableBytes;
        text += '（' + (Number.isSafeInteger(need) && need > 0 && Number.isSafeInteger(free) && free >= 0
          ? fill(t('diskNeedFree'), { need: gb(need), free: gb(free) }) : t('diskNumbersMissing')) + '）';
      }
      if (known === 'RENDER_TIMEOUT') {
        const stage = stageText(context?.stage, t);
        text += '（' + (stage ? fill(t('timeoutStage'), { stage }) : t('timeoutStageMissing')) + '）';
      }
      return text + (known ? ' (' + known + ')' : '');
    }
    const EDITING_FAILURE_CODES = Object.freeze(['EDIT_HDR_SOURCE_UNSUPPORTED', 'EDIT_DISK_SPACE_LOW', 'RENDER_TIMEOUT', 'EDIT_SOURCE_PROBE_FAILED']);
    const isEditingFailure = (code, context) => EDITING_FAILURE_CODES.includes(code) || EDIT_COLOR_REFUSAL_CODES.includes(code) || EDIT_AUDIO_MISSING_CODES.includes(code)
      || asrNoAudioTrack(code, context);
    // Action errors: editing codes get the editing text (with details); everything else keeps RF02's presentation.
    function actionErrorText(reason, t) {
      const error = reason?.videoSettingsError ?? { code: reason?.message };
      const code = rejectionCode(error?.code);
      // D5-VC: the stage token is details.stage (chat E); error.stage may be the raw worker label.
      const context = { ...(productionObject(error?.details) ? error.details : {}), stage: error?.details?.stage ?? error?.stage,
        recoveryReason: error?.recoveryReason ?? error?.details?.recoveryReason };
      return code && isEditingFailure(code, context) ? editingFailureText(code, context, t)
        : presentWorkError(reason);
    }

    // D4-VC (chat D, D4-2, ED-07): technical QC findings from the engine's measurements.technicalQc.
    // Absent or unverifiable measurements are NOT_RUN / NOT_VERIFIED, never a silent pass.
    const QC_LIMITS = Object.freeze({ blackSeconds: 0.5, silenceSeconds: 2, loudnessLu: 1, truePeakDbtp: -1.5, firstFrameSeconds: 0.05 });
    const qcTime = seconds => { const ms = Math.round(seconds * 1000); const m = Math.floor(ms / 60000), r = ms - m * 60000;
      return m + ':' + String(Math.floor(r / 1000)).padStart(2, '0') + '.' + String(r % 1000).padStart(3, '0'); };
    const qcSpans = (rows, duration) => Array.isArray(rows) && rows.length <= 500 && rows.every(row => productionObject(row)
      && Number.isFinite(row.startSeconds) && Number.isFinite(row.endSeconds) && row.startSeconds >= 0 && row.endSeconds >= row.startSeconds
      && row.endSeconds <= duration + 0.5);
    function technicalQcFindings(qc, videoSha256) {
      if (qc === undefined || qc === null) return { state: 'NOT_RUN', warnings: [] };
      const loud = qc?.loudness;
      const valid = productionObject(qc) && qc.schemaVersion === 1 && qc.state === 'MEASURED' && productionSha(qc.videoSha256)
        && (videoSha256 === undefined || qc.videoSha256 === videoSha256) && Number.isFinite(qc.durationSeconds) && qc.durationSeconds > 0
        && qcSpans(qc.blackSpans, qc.durationSeconds) && qcSpans(qc.silenceSpans, qc.durationSeconds) && productionObject(loud)
        && Number.isFinite(loud.targetLufs) && (loud.integratedLufs === null || Number.isFinite(loud.integratedLufs))
        && (loud.truePeakDbtp === null || Number.isFinite(loud.truePeakDbtp));
      if (!valid) return { state: productionObject(qc) && qc.state === 'NOT_RUN' ? 'NOT_RUN' : 'NOT_VERIFIED', warnings: [] };
      const warnings = [];
      for (const span of qc.blackSpans) {
        const duration = span.endSeconds - span.startSeconds;
        if (span.startSeconds <= QC_LIMITS.firstFrameSeconds) warnings.push({ code: 'qcBlackFirstFrame', ...span, duration });
        else if (duration > QC_LIMITS.blackSeconds) warnings.push({ code: 'qcBlackSpan', ...span, duration });
      }
      for (const span of qc.silenceSpans) {
        const duration = span.endSeconds - span.startSeconds;
        if (duration > QC_LIMITS.silenceSeconds) warnings.push({ code: 'qcSilenceSpan', ...span, duration });
      }
      if (loud.integratedLufs !== null && Math.abs(loud.integratedLufs - loud.targetLufs) > QC_LIMITS.loudnessLu)
        warnings.push({ code: 'qcLoudnessMiss', value: loud.integratedLufs, target: loud.targetLufs });
      if (loud.truePeakDbtp !== null && loud.truePeakDbtp > QC_LIMITS.truePeakDbtp) warnings.push({ code: 'qcTruePeakMiss', value: loud.truePeakDbtp });
      return { state: 'MEASURED', warnings, loudness: loud };
    }
    function technicalQcWarningText(row, t) {
      return fill(t(row.code), { start: qcTime(row.startSeconds ?? 0), end: qcTime(row.endSeconds ?? 0), duration: (row.duration ?? 0).toFixed(2),
        value: Number.isFinite(row.value) ? row.value.toFixed(1) : '', target: Number.isFinite(row.target) ? row.target.toFixed(1) : '' });
    }
    function TechnicalQc({ work, t }) {
      const video = (work.delivery?.artifacts ?? []).find(item => item?.role === 'video');
      const findings = technicalQcFindings(work.inheritedTechnicalQc ?? work.outcome?.measurements?.renderer?.technicalQc, video?.sha256);
      const loud = findings.loudness;
      return h('section', { className: 'bsdr-technical-qc', 'aria-label': t('technicalQc') }, h('h5', null, t('technicalQc')),
        findings.state === 'NOT_RUN' ? h('p', { role: 'status' }, t('technicalQcNotRun'))
        : findings.state !== 'MEASURED' ? h('p', { role: 'status' }, t('technicalQcInvalid'))
        : h(React.Fragment, null,
          h('p', null, (loud.integratedLufs === null ? t('qcLoudnessMissing') : fill(t('qcLoudness'), { value: loud.integratedLufs.toFixed(1), target: loud.targetLufs.toFixed(1) }))
            + ' · ' + (loud.truePeakDbtp === null ? t('qcTruePeakMissing') : fill(t('qcTruePeak'), { value: loud.truePeakDbtp.toFixed(1) }))),
          findings.warnings.length ? h('ul', { className: 'bsdr-qc-warnings' }, findings.warnings.map((row, index) =>
            h('li', { key: index, role: 'alert' }, technicalQcWarningText(row, t)))) : h('p', null, t('technicalQcClean'))));
    }

    // D4-VC (chat D, D4-3): a version whose commit outcome is unknown (e.g. the protected V2).
    // It is never shown as done, and every mutation control on it is disabled; reads stay available.
    const CARD_MUTATIONS = Object.freeze(['resumeGeneration', 'reviseSubtitle', 'repair']);
    function commitUnknownVersion(work, status) {
      if (status === 'COMPLETED' || status === 'FAILED') return false;
      const unknownCode = value => typeof value === 'string' && /COMMIT_UNKNOWN$/.test(value);
      return (work.diagnostics?.items ?? []).some(item => item?.kind === 'submission_unknown' || unknownCode(item?.code))
        || unknownCode(work.progress?.stage) || work.outcome?.verification?.reason === 'COMMIT_UNKNOWN';
    }
    function failureCodeOf(work) {
      const rows = (work.diagnostics?.items ?? []).filter(item => item?.kind === 'failed' && rejectionCode(item.code));
      return rows.at(-1)?.code ?? rejectionCode(work.record?.production?.error_code) ?? null;
    }

    // D3-VC (chat D, D-2): bounded reads. A read that gets no answer within the limit is
    // abandoned (its signal aborted, the wait raced so a call that ignores the signal cannot
    // hang the view). No automatic retries. The exact task stop also uses this bounded
    // wait, but a lost acknowledgement allows only original-report readback, not resend.
    const DETAIL_READ_TIMEOUT_MS = 45000, FILES_READ_TIMEOUT_MS = 120000, PROOFREAD_READ_TIMEOUT_MS = 180000;
    function boundedRead(signal, ms, code, onSlow) {
      const controller = new AbortController();
      const follow = () => controller.abort(signal.reason);
      if (signal?.aborted) follow(); else signal?.addEventListener('abort', follow, { once: true });
      let stop, slow;
      const ended = new Promise((_, reject) => {
        stop = () => reject(controller.signal.reason);
        if (controller.signal.aborted) stop(); else controller.signal.addEventListener('abort', stop, { once: true });
      });
      ended.catch(() => {});
      const timer = ms === undefined ? undefined : setTimeout(() => controller.abort(Object.assign(new Error(typeof code === 'function' ? code() : code), { code: 'READ_TIMEOUT' })), ms);
      if (onSlow) slow = setTimeout(() => { if (!controller.signal.aborted) onSlow(); }, 2000);
      return { signal: controller.signal,
        run: promise => Promise.race([promise, ended]).finally(() => {
          clearTimeout(timer); clearTimeout(slow); signal?.removeEventListener('abort', follow);
          controller.signal.removeEventListener('abort', stop);
        }) };
    }
    // These projections only read ordinary metadata. Other detail projections validate media
    // or provider/plan state and keep their independent deadlines and verification UI.
    const ordinaryMetadata = request => request.action === 'list' || request.action === 'detail' && request.projection === 'basic';
    const detailErrorText = (reason, t) => reason?.message === 'DETAIL_READ_TIMEOUT' ? t('readTimeout') + ' (DETAIL_READ_TIMEOUT)' : presentWorkError(reason);
    async function verifyWorkFiles(readWorks, workId, version, signal, { now = () => new Date().toISOString(), declared = [], generation = false, ownerEpoch } = {}) {
      const result = await readWorks({ action: 'files', workId, version }, signal, ownerEpoch, generation);
      signal.throwIfAborted();
      if (!validWorkFiles(result)) throw new Error('FILES_UNAVAILABLE');
      return { key: workId + ':' + version, state: 'verified', files: result.files,
        rejected: deliveryFileResults(declared, result.files, result.rejected), checkedAt: now(), reason: null };
    }
    // D1-VC (chat D, FIX-5): per-file results. Every recorded artifact of this version
    // (detail.delivery.artifacts) that is not in the Host's verified list is shown as
    // rejected, with the Host's cause when one is returned. Nothing is silently omitted.
    const rejectionCode = value => typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null;
    function deliveryFileResults(declared, files, hostRejected) {
      const reported = (Array.isArray(hostRejected) ? hostRejected : []).filter(row => productionObject(row)
        && typeof row.relativePath === 'string' && row.relativePath.length <= 1024 && productionSha(row.sha256));
      const recorded = (Array.isArray(declared) ? declared : []).filter(item => productionObject(item)
        && typeof item.relativePath === 'string' && item.relativePath.length <= 1024 && productionSha(item.sha256));
      if (!recorded.length) return reported.map(row => ({ relativePath: row.relativePath, kind: String(row.kind ?? ''), sha256: row.sha256, code: rejectionCode(row.code) }));
      const pool = [...files], rejected = [];
      for (const item of recorded) {
        const cause = reported.find(row => row.relativePath === item.relativePath && row.sha256 === item.sha256);
        if (cause) { rejected.push({ relativePath: item.relativePath, kind: item.kind, sha256: item.sha256, code: rejectionCode(cause.code) }); continue; }
        let index = pool.findIndex(file => file.sha256 === item.sha256 && file.relativePath === item.relativePath);
        if (index < 0) index = pool.findIndex(file => file.sha256 === item.sha256);
        if (index >= 0) { pool.splice(index, 1); continue; }
        rejected.push({ relativePath: item.relativePath, kind: item.kind, sha256: item.sha256, code: rejectionCode(cause?.code) });
      }
      return rejected;
    }
    // Name the actual file rejection; the generic work-error text loses the cause.
    const DELIVERY_REJECTIONS = Object.freeze({
      deliveryFileChanged: ['ARTIFACT_CHANGED', 'FILE_CONTENT_CHANGED', 'FILE_IDENTITY_CHANGED', 'FILE_TARGET_CHANGED'],
      deliveryFileMissing: ['FILE_MISSING', 'NOT_A_FILE', 'ARTIFACTS_REQUIRED'],
      deliveryFileOutOfScope: ['SYMLINK_REJECTED', 'SYMLINK_ESCAPE', 'NON_CANONICAL_PATH', 'INVALID_PATH_COMPONENT', 'DELIVERY_PATH_PROTECTED', 'PATH_POLICY_INVALID'],
      deliveryFileNoAccess: ['ACCESS_REVOKED', 'MEMBER_CHANGED', 'MEMBER_REQUIRED', 'WORK_NOT_GRANTED'],
      // D3-VC (chat D, D-2): whole-request run-guard refusals and the bounded file read.
      deliveryRunUnverifiable: ['EMPLOYEE_HOST_RUN_NOT_OWNED', 'EMPLOYEE_HOST_RUN_NOT_FINISHED', 'EMPLOYEE_HOST_RUN_IDENTITY_DRIFT'],
      readTimeout: ['FILES_READ_TIMEOUT']
    });
    function deliveryRejectionText(reason, t) {
      const code = reason?.videoSettingsError?.code ?? reason?.message;
      const known = rejectionCode(code);
      const group = known && Object.keys(DELIVERY_REJECTIONS).find(key => DELIVERY_REJECTIONS[key].includes(known));
      return group ? t(group) + ' (' + known + ')' : presentWorkError(reason);
    }
    // D3-VC: a version whose recorded artifacts include no video (e.g. covers/previews only).
    const assetsOnlyVersion = work => Array.isArray(work?.delivery?.artifacts) && work.delivery.artifacts.length > 0
      && !work.delivery.artifacts.some(item => item?.role === 'video');
    function deliveryFileActions(file, verification, key) {
      if (verification?.state !== 'verified' || verification.key !== key || !verification.files.includes(file)) return [];
      return menuActionsFor(file).map(item => item.id).filter(id => ['open', 'quicktime', 'save', 'finder'].includes(id));
    }
    function FileDetails({path, sha256, t}) {
      return h('details', null, h('summary', null, t('fileDetails')),
        path ? h('p', {className:'bsdr-hash'}, path) : null, h('p', {className:'bsdr-hash'}, t('fileHash'), ' ', h('code',null,sha256)));
    }
    function deliveryStatusText(verification, key, t) {
      if (!verification || verification.key !== key) return t('unknown');
      if (verification.state === 'verifying') return t('validating');
      if (verification.state === 'rejected') return t('deliveryRejected') + ': ' + verification.reason;
      const rejected = verification.rejected?.length ?? 0;
      return t('deliveryVerifiedAt') + ': ' + readableTime(verification.checkedAt, t) +
        (rejected ? ' · ' + t('deliveryPartial').replace('{verified}', String(verification.files.length)).replace('{rejected}', String(rejected)) : '');
    }
    function deliveryRejectedFileText(row, t) {
      return t('deliveryFileRejected') + ': ' + (row.code ? deliveryRejectionText({ message: row.code }, t) : t('deliveryCauseNotReturned'));
    }
    function WorkVideoPreview({video,work,delivery,deliveryKey,reverifyFiles,playerRef,onLoadedMetadata,t}) {
      if(!delivery||delivery.key!==deliveryKey||delivery.state==='verifying')return h('p',{role:'status'},t('validating'));
      if(video&&delivery.state==='verified'&&delivery.files.includes(video))return h(WorkVideo,{className:'bsdr-work-preview',controls:true,preload:'metadata',tabIndex:0,src:video.downloadUrl,playerRef,onLoadedMetadata});
      const rejected=delivery.state==='rejected'||delivery.rejected?.some(file=>['video','preview'].includes(file.kind));
      return h('div',null,rejected?h('p',{role:'status'},delivery.state==='rejected'?delivery.reason:
        delivery.rejected.filter(file=>['video','preview'].includes(file.kind)).map(row=>deliveryRejectedFileText(row,t)).join(' · ')):
        h('p',null,t(assetsOnlyVersion(work)?'assetsOnlyVersion':'previewUnavailable')),
        h('button',{type:'button',onClick:reverifyFiles,disabled:!validWorkVersion(work.selectedVersion)},t('retryRead')));
    }
    function sourceFailure(error) {
      return { sourceConversation: { status: ['MEMBER_CHANGED', 'MEMBER_REQUIRED', 'MEMBERSHIP_LOGIN_REQUIRED', 'WORK_NOT_GRANTED', 'SOURCE_BINDING_INVALID'].includes(error?.message)
        ? 'forbidden' : ['WORK_NOT_FOUND', 'VERSION_NOT_FOUND'].includes(error?.message) ? 'missing' : 'unknown' } };
    }
    /** Source observations never grant navigation; the click rechecks the exact tuple. */
    function SourceConversationLink({ workId, version, readSourceConversation, returnSource, t, prompt }) {
      const [result, setResult] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [retry, setRetry] = React.useState(0);
      const operation = React.useRef(null);
      React.useEffect(() => {
        const controller = new AbortController(); operation.current = controller;
        setResult(null); setLoading(true);
        if (!validWorkVersion(version)) { setLoading(false); return () => controller.abort(); }
        if(retry===0){setLoading(false);return()=>controller.abort();}
        readSourceConversation({ workId, version }, controller.signal).then(value => {
          if (!controller.signal.aborted) setResult(value);
        }).catch(error => { if (!controller.signal.aborted) setResult(sourceFailure(error)); })
          .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
      }, [workId, version, readSourceConversation, retry]);
      const status = result?.sourceConversation?.status ?? 'unknown';
      const navigate = async () => {
        const controller = operation.current;
        if (!controller || controller.signal.aborted || loading) return;
        setLoading(true);
        try {
          const value = await returnSource({ workId, version, prompt }, controller.signal);
          if (!controller.signal.aborted && value) setResult(value);
        } catch (error) { if (!controller.signal.aborted) setResult(sourceFailure(error)); }
        finally { if (!controller.signal.aborted) setLoading(false); }
      };
      return h('span', { className: 'bsdr-source', 'aria-busy': loading },
        loading ? h('span', { role: 'status' }, t('sourceLoading'))
          : !validWorkVersion(version) ? h('span', null, t('versionMissing'))
          : result===null||status === 'available' ? h('button', { type: 'button', onClick: () => { void navigate(); } }, t(prompt === undefined ? 'returnSource' : 'editPublicationConversation'))
          : h(React.Fragment, null,
            h('span', { className: 'bsdr-source-message' }, t({ archived: 'sourceArchived', missing: 'sourceMissing', unbound: 'sourceUnbound', forbidden: 'sourceForbidden' }[status] ?? 'sourceUnknown')),
            h('button', { type: 'button', onClick: () => setRetry(value => value + 1), 'aria-label': t('sourceRefresh') }, t('reload'))));
    }
    function localDateRange(days, now = new Date()) {
      const format = date => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
      const start = new Date(now); start.setDate(start.getDate() - (days - 1));
      return { from: format(start), to: format(now) };
    }
    // Validate the calendar day using the existing parser; requests still use
    // local day boundaries, not UTC midnight.
    const validFilterDate = value => value === '' || (typeof value === 'string' && validIsoTimestamp(value + 'T00:00:00Z'));
    function validWorkFiles(result) {
      return result.action === 'files' && Array.isArray(result.files) && result.files.every(file =>
        typeof file.token === 'string' && /^[A-Za-z0-9_-]+$/.test(file.token)
        && file.downloadUrl === DOWNLOAD_ROUTE + '/' + file.token)
        && (result.rejected === undefined || (Array.isArray(result.rejected) && result.rejected.length <= 48 && result.rejected.every(productionObject)));
    }
    function coverFile(files) {
      return files.find(file => ['cover', 'image'].includes(file.kind) && ['image/png', 'image/jpeg', 'image/webp'].includes(file.mime) && productionSha(file.sha256));
    }
    /** Read the same authorized version as the row; no portrait or sample fallback. */
    function WorkThumbnail({ work, t }) {
      const version=work.thumbnail?.version??work.availableVersion??work.currentVersion;
      const thumbnail=work.thumbnail,key=work.workId+':'+version+':'+(thumbnail?.sha256??'');
      const [failed,setFailed]=React.useState(null);
      const url=thumbnail?.downloadUrl;
      const allowed=thumbnail?.state==='recorded'&&productionSha(thumbnail.sha256)&&typeof url==='string'
        &&url.startsWith(DOWNLOAD_ROUTE+'/')&&/^[A-Za-z0-9_-]+$/.test(url.slice(DOWNLOAD_ROUTE.length+1));
      return allowed&&failed!==key?h('img',{className:'bsdr-thumbnail',src:url,alt:t('roleThumbnail')+' · V'+version,
        loading:'lazy',decoding:'async',onError:()=>setFailed(key)})
        :h('span',{className:'bsdr-thumbnail-missing'},t(thumbnail?.state==='none'?'workCoverMissing':'coverReadUnavailable'));
    }
    const PLAYBACK_TEXT={UNAVAILABLE:'无法打开 QuickTime Player',UNSUPPORTED:'QuickTime无法播放此视频格式',OPENING:'正在打开 QuickTime Player…',SLOW:'正在核验本版本视频并等待 QuickTime Player…',UNKNOWN:'打开结果待确认，点击核对原操作',PLAYING:'已在 QuickTime Player 播放',OPENED_NOT_PLAYING:'视频已打开，尚未确认播放',OPEN_REQUESTED_NO_AUTOMATION:'已请求打开，但未获自动播放权限；可在QuickTime手动播放，或前往系统设置→隐私与安全性→自动化',NOT_OPEN:'未发现原目标文档，可选择重新播放此版本'};
    function CoverPlayback({work,playWork,t}){
      const version=work.currentVersion,key=work.workId+':'+version;
      const [state,setState]=React.useState(null),[message,setMessage]=React.useState(null),[lastSuccessfulRead,setLastSuccessfulRead]=React.useState(null);
      const operation=React.useRef(null),lifetime=React.useRef(null),receipt=React.useRef(null),queries=React.useRef(0);
      React.useEffect(()=>{const controller=new AbortController();lifetime.current=controller;receipt.current=null;queries.current=0;setState(null);setMessage(null);setLastSuccessfulRead(null);
        return()=>{controller.abort();operation.current=null;};},[key]);
      const start=async(event,reconcile=false,newPlayback=false)=>{
        event?.preventDefault();event?.stopPropagation();
        if(operation.current||!validWorkVersion(version))return;
        const parent=lifetime.current;if(!parent||parent.signal.aborted)return;
        const status=!newPlayback&&(reconcile||state==='UNKNOWN');
        if(!status){receipt.current=crypto.randomUUID();queries.current=0;}
        if(!receipt.current)return;
        const controller=new AbortController(),cancel=()=>controller.abort();parent.signal.addEventListener('abort',cancel,{once:true});
        const id={};operation.current=id;setState('OPENING');setMessage(null);
        const slow=setTimeout(()=>{if(operation.current===id)setState('SLOW');},2000);
        // Verification and native startup share this request, so five seconds
        // is only feedback. Keep a separate overall bound and cancel on leaving.
        const waiting=setTimeout(()=>{if(operation.current===id){setState('UNKNOWN');controller.abort();}},60000);
        try{const value=await playWork({workId:work.workId,version,operationId:receipt.current,status,newPlayback},controller.signal);
          if(!controller.signal.aborted&&operation.current===id){receipt.current=value.operationId??receipt.current;setState(value.state);setLastSuccessfulRead(new Date().toISOString());setMessage(value.state==='OPENED_NOT_PLAYING'&&Number.isFinite(value.duration)&&value.duration>0&&value.currentTime>=value.duration-.05
            ?'视频已打开，当前位于片尾；尚未核验完整播放或画质。':null);}}
        catch(error){if(!controller.signal.aborted&&operation.current===id){setState('UNKNOWN');setMessage('打开结果尚未确认，点击核对原操作。');}}
        finally{parent.signal.removeEventListener('abort',cancel);clearTimeout(slow);clearTimeout(waiting);if(operation.current===id)operation.current=null;}
      };
      const label=workTitle(work,t)+' · V'+version+' · 用 QuickTime Player 播放此版本';
      return h('span',{className:'bsdr-cover-playback'},h('button',{type:'button',className:'bsdr-cover-button',onClick:start,
        disabled:!validWorkVersion(version),'aria-label':label,title:label,'aria-busy':['OPENING','SLOW'].includes(state)},
        h(WorkThumbnail,{work,t}),h('span',{className:'bsdr-play-mark','aria-hidden':true},'▶')),
        state?h('span',{className:'bsdr-play-feedback',role:'status'},message??PLAYBACK_TEXT[state]??PLAYBACK_TEXT.UNKNOWN):null,
        lastSuccessfulRead?h('small',null,t('lastReadSuccess')+' '+readableTime(lastSuccessfulRead,t)):null,
        ['PLAYING','OPENED_NOT_PLAYING','NOT_OPEN'].includes(state)?h('button',{type:'button',onClick:event=>start(event,false,true)},'重新播放此版本'):null);
    }
    function VersionEvidence({work, publicationItems, t}) {
      const checks=work.record?.production?.checks;
      const sync=checks?.find(check => check.name === '字幕同步')?.status ?? work.record?.content?.subtitle_sync_status;
      const picture=checks?.find(check=>check.name==='画面质量')?.status;
      return h(React.Fragment,null,
        h('section', { 'aria-label': t('publishing') }, h('h4', null, t('publishing')),
          publicationItems.length ? h('dl', { className: 'bsdr-overview-facts' }, publicationItems.map(item =>
            h('div', { key:canonical([item.platform,item.account]) }, h('dt', null, [PUBLISH_PLATFORM_NAMES[item.platform] ?? item.platform,item.account].filter(Boolean).join(' · ')),
              h('dd', null, publicationStatusText(item.status, t))))) : h('p', null, publicationStatusText(work.publishing?.reason,t))),
        h('p', null, t('pictureQuality') + ' · ' + (picture && picture!=='NOT_VERIFIED' ? picture : t('notVerified'))),
        h('p', null, t('subtitleSync') + ' · ' + (sync && sync!=='NOT_VERIFIED' ? sync : t('notVerified'))));
    }
    function EvidenceReason({code, t, context, informational=false, label}) {
      if (!code) return null;
      const text=t(code);
      const message=label ?? (text!==code ? text : informational ? t('diagnosticFact') : editingFailureText(code,context,t).replace(' ('+code+')',''));
      return h('details',null,h('summary',null,message),h('code',null,code));
    }
    function WorkSummary({ work, previewSpecs, publicationItems, verification, t }) {
      const recordedSpecs = work.record?.production?.specs;
      const specs = recordedSpecs ?? previewSpecs;
      const styles = work.snapshot?.styles;
      const known = productionObject(specs) && Number.isSafeInteger(specs.width) && specs.width > 0 && Number.isSafeInteger(specs.height) && specs.height > 0;
      const current = work.versions.find(item => item.version === work.currentVersion);
      const completed = work.versions.reduce((latest, item) => item.status === 'COMPLETED' && validWorkVersion(item.version)
        ? Math.max(latest ?? 0, item.version) : latest, null);
      const checks = work.readiness?.checks;
      return h('div', { className: 'bsdr-specs' },
        h('p', null, t(!recordedSpecs && previewSpecs ? 'previewSpecs' : 'specs') + ': ' + (known ? specs.width + ' × ' + specs.height + (Number.isFinite(specs.duration) ? ' · ' + specs.duration + ' s' : '') : t('unknown'))),
        h('p', null, t('styles') + ': ' + (productionObject(styles) ? ['subtitle','covers','editing'].filter(key => productionObject(styles[key])).map(key => t(key === 'subtitle' ? 'subtitleStyle' : key === 'covers' ? 'coverStyle' : 'editingStyle')).join(' · ') || t('unknown') : t('unknown'))),
        h('p', null, t('deliveryState') + ': ' + deliveryStateText(work.delivery?.state, t),
          verification?.state==='verified' ? ' · '+(verification.rejected?.length ? t('deliveryPartial').replace('{verified}',String(verification.files.length)).replace('{rejected}',String(verification.rejected.length)) :
            verification.files.length?t('deliveryVerified'):t('NO_RECORDED_ARTIFACTS')) : ''),
        h('section', { 'aria-label': t('version') }, h('dl', { className: 'bsdr-overview-facts' },
          completed !== work.availableVersion ? h('div', null, h('dt', null, t('lastCompletedVersion')), h('dd', null, completed === null ? t('unknown') : 'V' + completed)) : null,
          h('div', null, h('dt', null, t('usableVersion')), h('dd', null, validWorkVersion(work.availableVersion) ? 'V' + work.availableVersion :
            validWorkVersion(work.currentVersion) ? t('noAvailableVersion') : t('unknown'))),
          current && current.version !== work.selectedVersion ? h('div', null, h('dt', null, t('latestState')),
            h('dd', null, 'V' + current.version + ' · ' + workState(current.status, t))) : null)),
        h(VersionEvidence,{work,publicationItems,t}),
        h('section', { 'aria-label': t('readinessSummary') }, h('h4', null, t('readinessSummary')),
          h('dl', { className: 'bsdr-overview-facts' }, ['filled', 'local', 'verified'].map(key =>
            h('div', { key }, h('dt', null, t(key)), h('dd', null, t(checks?.[key]?.state ?? 'unknown')))))));
    }
    /** A conversation entry reads the exact work version, without mounting editors. */
    function ConversationWorkCard(props) {
      const access = props.useMemberAccess(value => value);
      return access.allowed ? h(WorkCardSummary, { ...props, key: access.ownerKey + ':' + access.generation + ':' + props.workId + ':' + props.version }) : null;
    }
    function WorkCardSummary({ workId, version, readWorks, openList, t }) {
      const [work, setWork] = React.useState(null);
      usePagePerformance('video-detail',work);
      const [error, setError] = React.useState(null), [slow, setSlow] = React.useState(null), [retry, setRetry] = React.useState(0);
      React.useEffect(() => {
        const controller = new AbortController(); setError(null); setSlow(null);
        setWork(current=>current?.workId===workId&&current.selectedVersion===version?current:null);
        readWorks({ action: 'detail', projection:'basic', workId, version }, controller.signal, undefined, false, setSlow).then(result => {
          if (controller.signal.aborted) return;
          if (result.action !== 'detail' || result.work?.workId !== workId || result.work.selectedVersion !== version)
            throw new Error('WORK_IDENTITY_CHANGED');
          setWork(result.work);
        }).catch(reason => { if (!controller.signal.aborted) setError(presentWorkError(reason)); })
          .finally(()=>{if(!controller.signal.aborted)setSlow(null)});
        return () => controller.abort();
      }, [workId, version, readWorks, retry]);
      return h('article', { className: 'bsdr-card bsdr-compact' },
        work ? h(WorkThumbnail, { work: { ...work, availableVersion: version }, readWorks, t }) : null,
        h('div', { className: 'bsdr-compact-copy' }, h('h3', null, workTitle(work, t)),
          h('p', null, (work?.displayId || workId) + (validWorkVersion(version) ? ' · V' + version : ' · ' + t('versionMissing'))),
          work ? h('p', null, workState(work.versions.find(item => item.version === version)?.status, t)) : null,
          slow ? h('p',{role:'status'},t('metadataSlow')+' ('+slow+')') : null,
          error ? h('div', { role: 'alert' }, t('detailFailed') + ': ' + error, h('button',{type:'button',onClick:()=>setRetry(value=>value+1)},t('retryRead'))) : null),
        h('button', { type: 'button', className: 'bsdr-open-card',
          onClick: () => { if (!openList(workId, version)) setError(t('openDetailFailed')); } }, t('openDetail'), h(IconRightUpOutlineRegular)));
    }
    function ConversationLegacyCard({ matched, sessionId, openLegacy, t, useMemberAccess }) {
      const access = useMemberAccess(value => value);
      const record = matched.record;
      if (!access.allowed || !record) return null;
      return h('article', { className: 'bsdr-card bsdr-compact' },
        h('div', { className: 'bsdr-compact-copy' }, h('h3', null, record.headline || t('recordTitle')),
          h('p', null, record.video_identity?.id || record.task_id || t('recordTitle')),
          h('p', null, record.status)),
        h('button', { type: 'button', onClick: () => openLegacy({ sessionId, turn: matched.turn,
          closingSeq: matched.closingSeq, recordSeq: record.seq, taskId: record.task_id ?? null }) }, t('openDetail')));
    }

    const emptyVideoList = () => ({ filters: { query: '', status: '', from: '', to: '' },
      request: { query: '', status: '', from: '', to: '' }, cursor: null, history: [], sort: 'newest' });
    function createVideoCardViewStore() {
      return defineStore({ init: () => ({ selection: null, selectionRevision: 0, revision: 0,
        list: emptyVideoList(), scroll: { top: 0, left: 0 }, navigationError: null, tabBindings: {} }), actions: {
        select: (draft, selection) => { draft.selection = selection; draft.selectionRevision += 1; },
        version: (draft, value) => {
          if (draft.selection?.kind === 'work' && draft.selection.workId === value.workId) draft.selection.version = value.version;
        },
        changed: (draft, value) => {
          if (draft.selection?.kind === 'work' && draft.selection.workId === value.workId) draft.selection.version = value.version;
          draft.revision += 1;
        },
        list: (draft, patch) => { Object.assign(draft.list, patch); },
        scroll: (draft, value) => { draft.scroll = value; },
        navigationError: (draft, value) => { draft.navigationError = value; },
        bindTab: (draft, tab, selection) => { draft.tabBindings[tab.id + ':' + tab.kind + ':' + tab.contentId] = { revision: tab.revision, selection }; },
        clear: draft => { draft.selection = null; draft.selectionRevision += 1; draft.revision += 1;
          draft.list = emptyVideoList(); draft.scroll = { top: 0, left: 0 }; draft.navigationError = null; draft.tabBindings = {}; },
      } });
    }

    function VideoCardPanel(props) {
      const access = props.useMemberAccess(value => value);
      const storedSelection = props.useStore(value => value.selection);
      const bindings = props.useStore(value => value.tabBindings);
      const { tab } = props.useTabInfo();
      const bindingKey = tab.id + ':' + tab.kind + ':' + tab.contentId;
      const binding = bindings[bindingKey];
      const { params, revision } = tab.navigation;
      const selection = binding?.revision === revision ? binding.selection : params ?? storedSelection ?? binding?.selection;
      const leave = React.useRef(() => true);
      const registerCardGuard = React.useCallback(guard => {
        leave.current = guard;
        return () => { if (leave.current === guard) leave.current = () => true; };
      }, []);
      React.useLayoutEffect(() => props.registerLeaveGuard(() => leave.current()), [props.registerLeaveGuard, access.generation]);
      React.useEffect(() => {
        if (selection && binding?.revision !== revision)
          props.actions.bindTab({ id: tab.id, kind: tab.kind, contentId: tab.contentId, revision }, selection);
      }, [props.actions, tab.id, tab.kind, tab.contentId, selection, binding?.revision, revision]);
      if (!access.allowed) return h('p', { role: 'status' }, props.t('memberUnavailable'));
      if (!selection) return h('p', { role: 'status' }, props.t('selectWork'));
      const changeVersion = (workId, version, changed = false) => {
        props.actions.bindTab({ id: tab.id, kind: tab.kind, contentId: tab.contentId, revision }, { ...selection, version });
        (changed ? props.markWorkChanged : props.selectWorkVersion)({ workId, version });
      };
      return h('section', { className: 'bsdr-right-pane', 'aria-label': props.t('videoCards') },
        selection.kind === 'work' ? h(WorkCard, { ...props, key: access.generation + ':' + revision,
          leaveMusic: leave, workId: selection.workId, initialVersion: selection.version,
          onVersionChange: changeVersion,
          onChanged: (workId, version) => changeVersion(workId, version, true) })
        : h(LegacyCardPanel, { ...props, key: access.generation + ':' + revision, selection, registerCardGuard }));
    }

    function VideoCardTabTitle({ t }) {
      return t('videoCards');
    }
    function LegacyCardPanel({ selection, retainLegacy, SessionProvider, renderSlot, registerCardGuard, t }) {
      const [reference, setReference] = React.useState(null);
      const [error, setError] = React.useState(null);
      React.useEffect(() => {
        const controller = new AbortController();
        setReference(null); setError(null);
        let retained;
        try {
          retained = retainLegacy(selection.sessionId, controller.signal);
          retained.ready.then(() => {
            if (!controller.signal.aborted) setReference({ sessionId: selection.sessionId, value: retained });
          }).catch(reason => { if (!controller.signal.aborted) setError({ sessionId: selection.sessionId, message: legacyFileError(reason, t) }); });
        } catch (reason) { setError({ sessionId: selection.sessionId, message: legacyFileError(reason, t) }); }
        return () => { controller.abort(); retained?.release(); };
      }, [retainLegacy, selection.sessionId]);
      const currentReference = reference?.sessionId === selection.sessionId ? reference.value : null;
      const currentError = error?.sessionId === selection.sessionId ? error.message : null;
      return h('section', { className: 'bsdr-legacy-pane' },
        h('p', { className: 'bsdr-source-message' }, t('sourceUnbound')),
        currentReference ? h(SessionProvider, { session: currentReference },
          renderSlot('video.card.legacy', { selection, registerCardGuard }))
          : h('p', { role: currentError ? 'alert' : 'status' }, currentError ? t('detailFailed') + ': ' + currentError : t('loadingWorks')));
    }
    function LegacySessionCard(props) {
      const { selection, t, useProjection, useChat } = props;
      const projection = useProjection(PROJECTION_KEY);
      const turn = useChat(snapshot => snapshot.timeline.turns.get(selection.turn));
      const exact = record => validRecord(record) && record.seq === selection.recordSeq
        && (record.task_id ?? null) === selection.taskId;
      const projected = deliveryRecordsFromProjection(projection, selection.turn, selection.closingSeq);
      const fallback = turn?.data.get(TURN_DATA_KEY);
      // A selected task follows its validated projection even after a later Turn owns it.
      const taskRecord = projected !== null && selection.taskId !== null
        ? projection.turns.find(entry => entry.record.task_id === selection.taskId)?.record
        : projected?.find(exact);
      const record = taskRecord ?? (exact(fallback) ? fallback : null);
      if (!record) return h('p', { role: 'status' }, t('legacyUnavailable'));
      const runMs = turn?.start && turn?.end ? Math.max(0, turn.end.time - turn.start.time) : null;
      // This explicit selection must not run the conversation's duplicate-card suppression.
      return h(DeliveryCard, { ...props, resolvedRecord: record, legacyReadOnly: true,
        matched: { turn: selection.turn, closingSeq: selection.closingSeq, record, runMs } });
    }

    function VideoCardsPage(props) {
      const access = props.useMemberAccess(value => value);
      return h('section', { className: 'bsdr-main' },
        h('header', { className: 'bsdr-main-header' }, h('h2', null, props.t('videoCards')),
          h('button', { type: 'button', onClick: props.returnWorkspace }, props.t('backToWorkspace'))),
        access.allowed ? h(React.Fragment, { key: access.ownerKey + ':' + access.generation },
          h(VideoCardsLibrary, props))
          : h('p', { role: 'status' }, props.t('memberUnavailable')));
    }

// BEGIN GENERATED R65 ORIGINAL RECOVERY PANEL
// Normal UI recovery for an exact original task; Host owns every execution guard.
function createOriginalRecoveryPanel({ React, readError }) {
  const h=React.createElement;
  const same=(a,b)=>a?.sessionId===b?.sessionId&&a?.taskId===b?.taskId;
  const text=value=>typeof value==='string'&&value.trim().length>0&&value.length<=512;
  const hash=value=>/^[a-f0-9]{64}$/.test(value??'');
  return function OriginalRecoveryPanel({ readWorks, openList, sessionId:fixedSession, disabled=false }) {
    const [session,setSession]=React.useState(fixedSession??''),[listed,setListed]=React.useState(null);
    const [view,setView]=React.useState(null),[message,setMessage]=React.useState(null),[busy,setBusy]=React.useState(false);
    const pending=React.useRef(null),sent=React.useRef(new Set());
    const recoverable=view?.canRecover===true&&view.state==='FAILED'&&view.delivered===false&&hash(view.observation);
    React.useEffect(()=>()=>pending.current?.abort(),[readWorks,fixedSession]);
    const change=value=>{pending.current?.abort();pending.current=null;setSession(value);setListed(null);setView(null);setMessage(null);setBusy(false);};
    const run=async(event,action,item)=>{
      if(event?.nativeEvent?.isTrusted!==true||pending.current)return;
      const id=(fixedSession??session).trim(),mutation=action==='recover';
      if(!text(id)||mutation&&(disabled||!recoverable||sent.current.has(view.observation)))return;
      if(action!=='list'&&(!listed||listed.sessionId!==id||!item||item.task.sessionId!==id))return;
      const controller=new AbortController();pending.current=controller;setBusy(true);setMessage(null);
      const prior=view;
      if(mutation)sent.current.add(prior.observation);
      setView(null);
      try {
        const command=action==='list'?'listOriginalRecovery':mutation?(prior.postprocess?'retryPostprocess':'recoverOriginalRecovery'):'inspectOriginalRecovery';
        const payload={action:command,sessionId:id,...(action==='list'?{}:{taskId:item.task.taskId,operationId:item.operationId}),
          ...(mutation?{expectedObservation:prior.observation,...(prior.postprocess??{})}:{})};
        const result=await readWorks(payload,controller.signal,action==='list'?undefined:listed.ownerEpoch);
        if(controller.signal.aborted||pending.current!==controller)return;
        if(result?.ok!==true||result.action!==command||!text(result.ownerEpoch)||action!=='list'&&result.ownerEpoch!==listed.ownerEpoch)throw Error('ORIGINAL_RESPONSE_UNVERIFIED');
        if(action==='list') {
          if(result.sessionId!==id||!Array.isArray(result.items)||!result.items.every(row=>row.task?.sessionId===id&&text(row.task.taskId)&&text(row.operationId))
            ||result.works!==undefined&&(!Array.isArray(result.works)||!result.works.every(w=>text(w.workId)&&w.task?.sessionId===id&&Array.isArray(w.versions)&&w.versions.every(v=>Number.isSafeInteger(v.version)&&v.version>0&&text(v.operationId)))))throw Error('ORIGINAL_RESPONSE_UNVERIFIED');
          setListed(result);return;
        }
        const current=result.recovery;
        if(!current||!same(current.task,item.task)||current.operationId!==item.operationId||!hash(current.observation)
          ||typeof current.canRecover!=='boolean'||typeof current.delivered!=='boolean')throw Error('ORIGINAL_RESPONSE_UNVERIFIED');
        if(current.delivered&&(!text(current.workId)||!Number.isSafeInteger(current.resultVersion)||current.resultVersion<1))throw Error('ORIGINAL_RESPONSE_UNVERIFIED');
        setView(current);
        if(mutation)setMessage(current.delivered?'原操作结果已登记，可打开对应版本核验。':current.state==='PREPARED'?'识别准备已恢复，尚待原选段审查，未交付视频。':'原操作状态仍待核实，未确认视频交付。');
      } catch(error) {
        if(!controller.signal.aborted&&pending.current===controller)setMessage((mutation?'恢复结果尚未确认，请先核对原任务，勿重复提交。':'核对未完成。')+' '+readError(error));
      } finally {if(pending.current===controller){pending.current=null;setBusy(false);}}
    };
    const selected=view&&listed?.items.find(row=>same(row.task,view.task)&&row.operationId===view.operationId);
    return h('details',{className:'bsdr-original-recovery'},h('summary',null,'原任务核对与恢复'),
      h('label',null,'原会话 ID',h('input',{value:fixedSession??session,readOnly:Boolean(fixedSession),maxLength:512,disabled:busy,onChange:event=>change(event.target.value)})),
      h('button',{type:'button',disabled:busy||!text(fixedSession??session),onClick:event=>run(event,'list')},'只读查找原任务'),
      listed?h('p',null,'原会话：'+listed.sessionId+' · '+listed.source.status+(listed.source.reason?' · '+listed.source.reason:'')):null,
      listed?.source.status==='archived'?h('p',null,'原会话已归档。按此 ID 找到归档会话，取消归档并打开后重查。'):null,
      listed?.source.status==='available'&&view?.reason==='SOURCE_SESSION_NOT_LOADED'?h('p',null,'请先打开这个原会话，再重新核对。'):null,
      listed?.items.map(item=>h('section',{key:item.operationId},h('p',null,'任务：'+item.task.taskId),h('p',null,'原操作：'+item.operationId),
        h('p',null,'已记录状态：'+item.status+(item.sourceSha256?' · 源 SHA-256：'+item.sourceSha256:'')),
        h('button',{type:'button',disabled:busy,onClick:event=>run(event,'inspect',item)},'只读核对原结果'))),
      listed?.works?.map(work=>h('section',{key:work.workId},h('p',null,'原作品：'+(work.displayId??work.workId)+' · '+work.task.taskId),work.versions.map(version=>h('p',{key:version.version},'原操作：'+version.operationId+' · '+version.status+' ',h('button',{type:'button',disabled:busy,onClick:()=>openList(work.workId,version.version)},'查看原作品 V'+version.version))))),
      listed&&!listed.items.length?h('p',null,'未找到原处理记录。'):null,
      view?h('section',{'aria-live':'polite'},h('p',null,'当前核对：'+view.state+(view.reason?' · '+view.reason:'')),
        view.history?.map(item=>h('p',{key:item.attemptId},'历史：'+item.attemptId+' · '+item.status+(item.code?' · '+item.code:''))),
        recoverable&&selected?h('button',{type:'button',disabled:disabled||busy||sent.current.has(view.observation),onClick:event=>run(event,'recover',selected)},'恢复一次原本地处理'):null,
        view.delivered?h('button',{type:'button',disabled:busy,onClick:()=>openList(view.workId,view.resultVersion)},'打开已登记原结果 V'+view.resultVersion):null):null,
      message?h('p',{role:'status'},message):null,busy?h('p',{role:'status'},'正在处理原任务…'):null);
  };
}

    const OriginalRecoveryPanel=createOriginalRecoveryPanel({React,readError:presentWorkError});
// END GENERATED R65 ORIGINAL RECOVERY PANEL
    function VideoCardsLibrary({ t, readWorks, playWork, readSourceConversation, returnSource, useStore, actions, openList }) {
      const { filters, request, cursor, history, sort } = useStore(value => value.list);
      const selected = useStore(value => value.selection);
      const revision = useStore(value => value.revision);
      const navigationError = useStore(value => value.navigationError);
      const savedScroll = useStore(value => value.scroll);
      const scroll = React.useRef(savedScroll), scroller = React.useRef(null);
      scroll.current = savedScroll;
      const dateErrorId = React.useId();
      const dateMenu = React.useRef(null);
      const [customDates, setCustomDates] = React.useState(false);
      const datesReversed = Boolean(filters.from && filters.to && filters.from > filters.to);
      const invalidDates = !validFilterDate(filters.from) || !validFilterDate(filters.to) || datesReversed;
      const [page, setPage] = React.useState({ items: [], nextCursor: null });
      const [loading, setLoading] = React.useState(true), [slow, setSlow] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [retry, setRetry] = React.useState(0);
      const historyProgress=React.useRef(null),[historyPaused,setHistoryPaused]=React.useState(false);
      const [lastSuccessfulRead,setLastSuccessfulRead]=React.useState(null);
      // Continue from the Host's retained projection. Filters and pagination never reset it.
      const resumeHistory=()=>{setHistoryPaused(false);setRetry(value=>value+1);};
      React.useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(null); setSlow(null);
        const fields = Object.fromEntries(Object.entries(request).filter(([, value]) => value !== ''));
        if (fields.from) fields.from = new Date(fields.from + 'T00:00:00').toISOString();
        if (fields.to) fields.to = new Date(fields.to + 'T23:59:59.999').toISOString();
        readWorks({ action: 'list', ...fields, sort, ...(cursor === null ? {} : { cursor }), limit: 20 }, controller.signal, undefined, false, setSlow)
          .then(result => {
            if (controller.signal.aborted) return;
            if (result.action !== 'list' || !Array.isArray(result.items) ||
              new Set(result.items.map(item => item.workId)).size !== result.items.length) throw new Error('INVALID_LIST_RESPONSE');
            if(result.history?.state==='indexing'){
              setHistoryPaused(historyProgress.current!==null&&result.history.indexedSessions<=historyProgress.current);
              historyProgress.current=result.history.indexedSessions;
            }else{historyProgress.current=null;setHistoryPaused(false);}
            setLastSuccessfulRead(new Date().toISOString());
            setPage({ items: result.items, nextCursor: result.nextCursor, history:result.history });
          })
          .catch(reason => { if (!controller.signal.aborted) setError(presentWorkError(reason)); })
          .finally(() => { if (!controller.signal.aborted) {setLoading(false);setSlow(null);} });
        return () => controller.abort();
      }, [request, cursor, revision, retry, readWorks,sort]);
      React.useLayoutEffect(() => {
        if (!loading && scroller.current) {
          scroller.current.scrollTop = scroll.current.top;
          scroller.current.scrollLeft = scroll.current.left;
        }
      }, [loading, page]);
      const changePage = patch => { actions.scroll({ top: 0, left: 0 }); actions.list(patch); };
      usePagePerformance('video-library',page.items);
      const rows = page.items;
      const dateChoice = !filters.from && !filters.to ? 'allDates'
        : [['today', 1], ['lastSevenDays', 7]].find(([, days]) => {
          const range = localDateRange(days);
          return filters.from === range.from && filters.to === range.to;
        })?.[0] ?? 'customDates';
      const applyFilters = () => {
        if (invalidDates) return;
        changePage({ cursor: null, history: [], request: { ...filters } });
        if (dateMenu.current) dateMenu.current.open = false;
      };
      return h('section', { className: 'bsdr-library', 'aria-busy': loading },
        h('form', { className: 'bsdr-filter', onSubmit: event => {
          event.preventDefault();
          applyFilters();
        } },
          h('label', { className: 'bsdr-search' }, h('span', { className: 'bsdr-sr-only' }, t('search')),
            h(IconSearchOutlineRegular, { size: 18 }),
            h('input', { type: 'search', value: filters.query, maxLength: 200, placeholder: t('searchPlaceholder'),
              onChange: event => actions.list({ filters: { ...filters, query: event.target.value } }) }),
            h('button', { type: 'submit', disabled: invalidDates, 'aria-label': t('searchApply'), title: t('searchApply') }, h(IconRightUpOutlineRegular))),
          h('label', null, h('span', { className: 'bsdr-sr-only' }, t('allStates')), h('select', { value: filters.status,
            onChange: event => actions.list({ filters: { ...filters, status: event.target.value } }) },
            h('option', { value: '' }, t('allStates')),
            ['RESERVED', 'PROCESSING', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED', 'QC', 'QC_FAILED', 'DELIVERY_PENDING', 'COMPLETED', 'FAILED', 'UNKNOWN'].map(value => h('option', { key: value, value }, t(value))))),
          h('details', { className: 'bsdr-date-filter', ref: dateMenu, onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
          } },
            h('summary', { 'aria-label': t('dateFilter') + ': ' + t(customDates ? 'customDates' : dateChoice) }, t(customDates ? 'customDates' : dateChoice), h(IconChevronDownOutlineRegular)),
            h(MenuSurface, { className: 'bsdr-date-options', compact: true },
              ...[['lastSevenDays', 7], ['today', 1], ['allDates', 0], ['customDates', null]].map(([key, days]) =>
                h('button', { key, type: 'button', 'aria-pressed': (customDates ? 'customDates' : dateChoice) === key, onClick: () => {
                  if (days === null) { setCustomDates(true); return; }
                  setCustomDates(false);
                  const next = { ...filters, ...(days ? localDateRange(days) : { from: '', to: '' }) };
                  changePage({ filters: next, request: next, cursor: null, history: [] });
                  if (dateMenu.current) dateMenu.current.open = false;
                } }, t(key))),
              customDates || dateChoice === 'customDates' ? h(React.Fragment, null,
                ...['from', 'to'].map(key => h('label', { key }, t(key === 'from' ? 'fromDate' : 'toDate'),
                  h('input', { type: 'date', value: filters[key], min: key === 'to' && filters.from && validFilterDate(filters.from) ? filters.from : '0001-01-01', max: '9999-12-31',
                    'aria-invalid': !validFilterDate(filters[key]) || datesReversed,
                    'aria-describedby': invalidDates ? dateErrorId : undefined,
                    onChange: event => actions.list({ filters: { ...filters, [key]: event.target.value } }) }))),
                h('button', { type: 'submit', disabled: invalidDates }, t('searchApply'))) : null)),
          h('label', null, h('span', { className: 'bsdr-sr-only' }, t('pageSort')), h('select', { value: sort, onChange: event => changePage({ sort: event.target.value,cursor:null,history:[] }), 'aria-label': t('pageSort') },
            h('option', { value: 'newest' }, t('newestFirst')), h('option', { value: 'oldest' }, t('oldestFirst')))),
          invalidDates ? h('p', { className: 'bsdr-date-error', id: dateErrorId, role: 'alert' }, t('invalidDateFilter')) : null),
        h('details', { className:'bsdr-history-tools' },
          h('summary', null, t('historyTools'),
            page.history?.state === 'failed' ? ' · ' + t('listFailed') :
            (page.history && page.history.state !== 'complete' ? ' · ' + t('searchIncomplete') : '')),
          h(OriginalRecoveryPanel,{readWorks,openList}),
        page.history?.state==='indexing'?h('div',{role:'status'},t('historyIndexing')+' '+page.history.indexedSessions+' / '+page.history.totalSessions,
          h('button',{type:'button',disabled:loading,onClick:resumeHistory},t('historyContinue'))):null,
        historyPaused?h('div',{role:'status'},t('historyPaused'),h('button',{type:'button',disabled:loading,onClick:resumeHistory},t('historyContinue'))):null,
        page.history?.state==='limited'?h('div',{role:'status'},t('historyLimited')):null,
        page.history?.state==='complete'?h('p',{role:'status'},page.history.failure?.recovered
          ? t('historyRecovered')+' '+page.history.failure.code : t('historyComplete')+' '+page.history.indexedSessions+' / '+page.history.totalSessions):null,
        page.history?.state==='failed'?h('div',{role:'alert'},t('historyFailed')+(page.history.failure
          ? ' · '+t('historyFailure'+({format:'Format',permission:'Permission',owner:'Owner',missing:'Missing',runtime:'Runtime'}[page.history.failure.category]??'Runtime'))+' · '+page.history.failure.code : '')):null),
        navigationError ? h('div', { role: 'alert' }, t('openDetailFailed') + ' (' + navigationError + ')') : null,
        error ? h('div', { role: 'alert' }, t('listFailed') + ': ' + error) : null,
        loading ? h('p', { role: 'status' }, slow?t('metadataSlow')+' ('+slow+')':t('loadingWorks')) : null,
        !loading && !error && page.items.length === 0 ? h('p', { role: 'status' }, t('emptyWorks')) : null,
        h('div', { className: 'bsdr-list-pane' }, h('div', { className: 'bsdr-table-scroll', ref: scroller,
          onScroll: event => { actions.scroll({ top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft }); } },
          (rows.length>0||!loading&&!error) ? h('table', { className: 'bsdr-work-table' },
            h('thead', null, h('tr', null, ['workColumn', 'versionsColumn', 'statusColumn', 'updatedColumn', 'operationColumn'].map(key => h('th', { key, scope: 'col' }, t(key))))),
            h('tbody', null, rows.map(work => {
              const viewed = selected?.kind === 'work' && selected.workId === work.workId;
              const version = (viewed ? selected.version : undefined) ?? work.availableVersion ?? work.currentVersion ?? undefined;
              return h('tr', { key: work.workId, 'aria-selected': viewed },
              h('td', null, h('div', { className: 'bsdr-work-cell' }, h(CoverPlayback, { work, playWork, t }),
                h('div', { className: 'bsdr-work-copy' }, h('strong', null, workTitle(work, t)),
                  h('small', { title: work.displayId || work.workId, tabIndex: 0 }, work.displayId || work.workId)))),
              h('td', null, h('div', { className: 'bsdr-version-cell' }, h(WorkVersionTags, { work, t, viewedVersion:viewed ? selected.version : undefined }),
                h(SourceConversationLink, { workId: work.workId, version, readSourceConversation, returnSource, t }))),
              h('td', null, h(Tag, { tone: work.status === 'FAILED' ? 'danger' : work.status === 'PROCESSING' ? 'info' : 'outline' }, workState(work.status, t))),
              h('td', null, h('time', { dateTime: work.updatedAt || undefined }, readableTime(work.updatedAt, t))),
              h('td', null, h('button', { type: 'button', className: 'bsdr-open-card',
                onClick: () => openList(work.workId, version) }, t('openDetail'), h(IconRightUpOutlineRegular))));
            }))) : null),
          h('div', { className: 'bsdr-library-footer' },
            h('div', { className: 'bsdr-library-count' }, t('loadedWorks') + ': ' + (error || loading && !page.items.length ? t('unknown') : page.items.length),
              h('div', { className: 'bsdr-library-readback' },
                lastSuccessfulRead ? h('small', null, t('lastReadSuccess') + ' ' + readableTime(lastSuccessfulRead, t)) : null,
                h('button', { type: 'button', disabled: loading, onClick: resumeHistory }, t('reload')))),
            h('button', { type: 'button', disabled: loading || history.length === 0, 'aria-label': t('previousPage'), title: t('previousPage'), onClick: () => {
              changePage({ cursor: history.at(-1), history: history.slice(0, -1) });
            } }, h(IconChevronLeftOutlineRegular)),
            h('output', { 'aria-label': t('pageNumber') }, history.length + 1),
            h('button', { type: 'button', disabled: loading || error !== null || page.nextCursor === null, 'aria-label': t('nextPage'), title: t('nextPage'), onClick: () => {
              changePage({ history: [...history, cursor], cursor: page.nextCursor });
            } }, h(IconChevronRightOutlineRegular)))));
    }

    /** Render only this publication's exact version-bound, locally pinned preview. */
    function PublicationPreview({ work, item, t }) {
      const preview = item.preview;
      if (!preview || !['available','partial'].includes(preview.state) || preview.workId !== work.workId
        || preview.version !== work.selectedVersion || !item.platform || !item.account
        || preview.source !== 'package-manifest' || preview.platform !== item.platform || preview.account !== item.account || !productionSha(preview.manifestSha256))
        return h('p', { role: 'status' }, t('publicationPreviewUnavailable'));
      const asset = (value, kind) => value && value.kind === kind && productionSha(value.sha256) && Number.isSafeInteger(value.bytes) && value.bytes > 0
        && typeof value.relativePath === 'string' && !value.relativePath.startsWith('/') && !value.relativePath.includes('\\')
        && value.relativePath.split('/').every(part => part && part !== '.' && part !== '..')
        && typeof value.downloadUrl === 'string' && value.downloadUrl.startsWith(DOWNLOAD_ROUTE + '/')
        && /^[A-Za-z0-9_-]+$/.test(value.downloadUrl.slice(DOWNLOAD_ROUTE.length + 1)) ? value : null;
      const video = asset(preview.video, 'video'), portrait = asset(preview.portraitCover, 'image'), landscape = asset(preview.landscapeCover, 'image');
      const copy = productionObject(preview.copy) && productionSha(preview.copy.sha256)
        && preview.copy.source === 'package-manifest' && (preview.copy.title === null || typeof preview.copy.title === 'string') && typeof preview.copy.text === 'string' ? preview.copy : null;
      return h('section', { 'aria-label': t('publicationPreview') },
        h('h4', null, t('publicationPreview')),
        preview.state === 'partial' ? h('p', { role: 'status' }, t('previewPartial')) : null,
        h('h5', null, t('publicationVideo')),
        video ? h('video', { controls: true, preload: 'none', className: 'bsdr-work-preview', src: video.downloadUrl }) : h('p', null, t('unavailable')),
        [['portraitCover',portrait],['landscapeCover',landscape]].map(([key,file]) => h('figure', { key },
          file ? h('img', { src: file.downloadUrl, alt: t(key), className: 'bsdr-work-preview', loading: 'lazy' }) : h('p', null, t('unavailable')),
          h('figcaption', null, t(key)))),
        h('h5', null, t('publicationCopy')),
        copy ? h('div', null, h('strong', null, copy.title), h('p', { style: { whiteSpace: 'pre-wrap' } }, copy.text)) : h('p', null, t('unavailable')),
        h('h5', null, t('platformAdoption')),
        h('p', { role: 'status' }, t('adoptionUnknown')));
    }

    // Display only the known Host request shape; it describes intent, not rebuilt artifacts.
    function RequestScope({ item, t }) {
      const request = item.request;
      const text = (value, max = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
      const shape = (value, required, optional = []) => productionObject(value) && required.every(key => Object.hasOwn(value, key))
        && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
      const required = ['action', 'workId', 'version', 'operationId'];
      let valid = shape(request, [...required, ...(request.action === 'reviseSubtitle' ? ['replacements'] : [])], request.action === 'repair' ? ['draftRefs', 'targets', 'musicOnly','coverRevision','outputDirectory'] : ['outputDirectory'])
        && text(request.workId) && text(request.operationId) && Number.isSafeInteger(request.version) && request.version > 0;
      if (request.action === 'repair') {
        if(request.coverRevision!==undefined)valid=valid&&shape(request.coverRevision,[],['title','subtitle','frameSeconds','editedCover','platformCopy']);
        valid = valid && (request.draftRefs === undefined || (Array.isArray(request.draftRefs) && request.draftRefs.length <= 20
          && request.draftRefs.every(ref => shape(ref, ['draftId', 'version']) && text(ref.draftId) && Number.isSafeInteger(ref.version) && ref.version > 0)))
          && (request.targets === undefined || (Array.isArray(request.targets) && request.targets.length > 0 && request.targets.length <= 10
          && request.targets.every(target => productionObject(target) && shape(target, ['kind'], target.kind === 'cover' ? ['platform', 'orientation'] : target.kind === 'subtitle' ? ['ratio'] : [])
            && ['editing', 'subtitle', 'cover'].includes(target.kind)
            && (target.kind !== 'subtitle' || !Object.hasOwn(target, 'ratio') || ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(target.ratio))
            && (target.kind !== 'cover' || (text(target.platform, 64) && ['vertical', 'horizontal'].includes(target.orientation))))));
      } else if (request.action === 'reviseSubtitle') {
        valid = valid && (Array.isArray(request.replacements) && request.replacements.some(row=>row?.endWordIndex!==undefined)
          ? validSubtitleReplacements(request.replacements)
          : Array.isArray(request.replacements) && request.replacements.length>0 && request.replacements.length<=1000
            && request.replacements.every(word=>shape(word,['wordIndex','text']) && Number.isSafeInteger(word.wordIndex) && word.wordIndex>=0 && text(word.text,1000))
            && new Set(request.replacements.map(word=>word.wordIndex)).size===request.replacements.length);
      } else valid = false;
      return h('section', { 'aria-label': t('requestScope') },
        h('h5', null, t('requestScope')),
        valid ? h(React.Fragment, null,
          h('p', null, t('requestedAction') + ': ' + t(request.action)),
          h('p', null, t('requestOperation') + ': ' + item.operationId),
          request.action === 'repair' ? h(React.Fragment, null,
            h('p', null, t('requestedTargets') + ': ' + (request.targets ? request.targets.map(target =>
              t(target.kind === 'editing' ? 'editingStyle' : target.kind === 'subtitle' ? 'subtitleStyle' : 'coverStyle')
                + (target.kind === 'subtitle' && target.ratio !== undefined ? ' · ' + target.ratio : '')
                + (target.kind === 'cover' ? ' · ' + target.platform + ' · ' + t(target.orientation) : '')).join('、') : t('notRecorded'))),
            request.coverRevision ? h('p',null,[
              typeof request.coverRevision.title==='string' && request.coverRevision.title,
              typeof request.coverRevision.subtitle==='string' && request.coverRevision.subtitle,
              Number.isFinite(request.coverRevision.frameSeconds) && qcTime(request.coverRevision.frameSeconds),
              request.coverRevision.editedCover && t('coverStyle'),
              ...Object.keys(request.coverRevision.platformCopy??{}).filter(platform=>Object.hasOwn(PUBLISH_PLATFORM_NAMES,platform)).map(formatPlatform),
            ].filter(Boolean).join(' · ')) : null,
            request.draftRefs?.length ? h(React.Fragment,null,h('p', null, t('requestedDrafts')),
              h('ul', null, request.draftRefs.map((ref, index) => h('li', { key: index }, ref.draftId + ' · V' + ref.version)))) : null)
          : h(React.Fragment, null,
            h('p', null, t('requestedWords') + ': ' + request.replacements.length),
            h('ul', null, request.replacements.map(word => h('li', { key: word.wordIndex }, t('originalWordNumber') + ' ' + (word.wordIndex + 1) + (word.endWordIndex===undefined?'':'–'+(word.endWordIndex+1)) + ': ' + (word.text||t('deletedSentence')))))))
          : h('p', null, t('requestScopeUnknown')));
    }

    Object.assign(zh, { asrReview: '原语音识别复核', asrSemanticUnverified: '识别准确率和语义待人工复核',
      asrReviewUnknown: '原识别复核记录无法验证，请保留待复核状态。', asrNoWarnings: '未记录识别警告',
      TRANSCRIBED_NOT_QC: '已转写，尚未通过语义质检', WINDOW_EDGE_WORD_REQUIRES_REVIEW: '识别窗口边缘词需人工复核' });
    Object.assign(en, { asrReview: 'Original speech recognition review', asrSemanticUnverified: 'Recognition accuracy and meaning await review',
      asrReviewUnknown: 'The original recognition review record could not be verified; human review is still required.', asrNoWarnings: 'No recognition warnings recorded',
      TRANSCRIBED_NOT_QC: 'Transcribed; semantic review pending', WINDOW_EDGE_WORD_REQUIRES_REVIEW: 'Words at the recognition window edge need human review' });

    const canonical = value => JSON.stringify(value, (_key, item) => productionObject(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

    // Bound observations before displaying them, without inventing or filtering warning codes.
    const observedJsonValue = (item, depth = 0, warning = false) => depth <= 8 && (item === null || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item)) || (typeof item === 'string' && item.length <= 4096)
      || (Array.isArray(item) ? item.length <= 128 && item.every(child => observedJsonValue(child, depth + 1, warning))
        : productionObject(item) && Object.keys(item).length <= 128 && Object.entries(item).every(([key, child]) =>
          (warning ? key.length <= 4096 : productionText(key, 128) && !/[\u0000-\u001f\u007f]/u.test(key)) && observedJsonValue(child, depth + 1, warning))));
    const validAsrWarnings = value => Array.isArray(value) && observedJsonValue(value, 0, true) && JSON.stringify(value).length <= 65536;
    function AsrWarnings({ warnings, t }) {
      const labels = new Set(warnings.map(warning => {
        const code = typeof warning === 'string' ? warning : warning?.code;
        return ['WINDOW_EDGE_WORD_REQUIRES_REVIEW','LOW_OR_MISSING_WORD_CONFIDENCE','ASR_ACCURACY_UNVERIFIED'].includes(code) ? t(code) : t('asrWarningUnknown');
      }));
      return labels.size ? h('ul', null, [...labels].map(label => h('li', { key: label }, label))) : h('p', null, t('asrNoWarnings'));
    }
    function validAsrReview(value) {
      const fields = ['operationId','attemptId','status','semanticQC','warnings','emptyResult'];
      return productionObject(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
        && ['operationId','attemptId'].every(key => productionText(value[key]) && !/[\u0000-\u001f\u007f]/u.test(value[key]))
        && value.status === 'TRANSCRIBED_NOT_QC' && value.semanticQC === 'UNVERIFIED' && value.emptyResult === false
        && validAsrWarnings(value.warnings);
    }
    function AsrReview({ value, t, shownCodes = [] }) {
      if (value === undefined) return null;
      const valid = validAsrReview(value);
      const warnings = valid ? value.warnings.filter(item => !shownCodes.includes(typeof item==='string' ? item : item?.code)) : [];
      return h('details', { 'aria-label': t('asrReview') }, h('summary', null, t('asrReview')),
        h('p', null, t(valid ? 'TRANSCRIBED_NOT_QC' : 'asrReviewUnknown')),
        warnings.length ? h(AsrWarnings, { warnings, t }) : null);
    }

    Object.assign(zh, { asrPreparations: '当前会话语音识别准备', asrPreparation: '原识别操作 ', asrRefresh: '刷新识别准备',
      asrNoPreparations: '最近记录中没有识别准备；这不代表识别通过。', asrPreparationUnavailable: '识别准备记录尚不可用',
      asrPreparing: '正在准备语音识别', asrFailed: '本次识别失败', asrUnknown: '结果未知，请查询原识别',
      asrRetryNeedsQuery: '先查询原识别，确认当前允许重试后，再点击重试。', asrCancelled: '原识别操作已取消', asrActionUncertain: '操作结果未确认，保留原记录；请查询原识别。',
      readPreparation: '查询原识别', retryPreparation: '重试原识别', cancelPreparation: '取消原识别',
      asrStage_ANALYZING: '分析原视频音频', asrStage_MODEL_LOADING: '加载识别模型', asrStage_TRANSCRIBING: '识别音频',
      asrStage_TRANSCRIPT_VALIDATING: '校验识别时间轴', asrStage_ADOPTED: '识别结果已采纳，语义仍待复核', asrStage_STOPPED: '识别已停止',
      ASR_SESSION_REQUIRED: '请先打开原任务会话，再刷新识别准备。', ASR_MACOS_14_REQUIRED: '此语音识别能力需要 macOS 14 或以上，当前不可用。',
      INSTALLED_ASR_DEPENDENCY_UNBOUND: '本地语音识别运行环境未配置。', ASR_RUNTIME_PLATFORM_MISMATCH: '语音识别运行环境与当前平台不匹配。',
      ASR_RUNTIME_CHANGED: '原识别运行环境已变化，请核对原记录；不能替换运行环境重试。' });
    Object.assign(en, { asrPreparations: 'Speech recognition preparation for this session', asrPreparation: 'Original recognition operation ', asrRefresh: 'Refresh recognition preparation',
      asrNoPreparations: 'No recognition preparation in the recent records; this does not establish recognition success.', asrPreparationUnavailable: 'Recognition preparation records are unavailable',
      asrPreparing: 'Preparing speech recognition', asrFailed: 'This recognition attempt failed', asrUnknown: 'Result unknown; query the original recognition attempt',
      asrRetryNeedsQuery: 'Query the original recognition first, then click retry if the current observation permits it.', asrCancelled: 'The original recognition operation was cancelled', asrActionUncertain: 'The action outcome is unconfirmed. Retain the original record and query it.',
      readPreparation: 'Query original recognition', retryPreparation: 'Retry original recognition', cancelPreparation: 'Cancel original recognition',
      asrStage_ANALYZING: 'Analyzing original video audio', asrStage_MODEL_LOADING: 'Loading recognition model', asrStage_TRANSCRIBING: 'Transcribing audio',
      asrStage_TRANSCRIPT_VALIDATING: 'Validating recognition timestamps', asrStage_ADOPTED: 'Recognition adopted; semantic review still pending', asrStage_STOPPED: 'Recognition stopped',
      ASR_SESSION_REQUIRED: 'Open the original task conversation, then refresh recognition preparation.', ASR_MACOS_14_REQUIRED: 'This speech recognition capability requires macOS 14 or later and is unavailable here.',
      INSTALLED_ASR_DEPENDENCY_UNBOUND: 'The local speech recognition runtime is not configured.', ASR_RUNTIME_PLATFORM_MISMATCH: 'The speech recognition runtime does not match this platform.',
      ASR_RUNTIME_CHANGED: 'The saved recognition runtime has changed. Check the original record; do not substitute a runtime and retry.' });
    const sameAsrTask = (a, b) => a?.sessionId === b?.sessionId && a?.taskId === b?.taskId;
    Object.assign(zh, { reprocessRaw: '复用已有识别结果继续处理', retryInference: '重新识别',
      asrWarningUnknown: '另有识别警告待复核。',
      asrRecoveryUnknown: '恢复权限尚未确认，请查询原识别。', asrRecoveryReason: '恢复条件',
      asrOriginalFailure: '保留的原失败', asrAttempt: '本次尝试', asrParentAttempt: '父尝试', asrProcessingRevision: '处理版本',
      asrReusedInference: '本次结果已确认复用已有识别结果', asrEmptyUnknown: '是否为空结果尚未确认',
      asrEmpty: '识别结果为空；不能据此判断没有音轨', asrNonEmpty: '已记录非空识别结果，准确性仍待复核',
      asrDetails: '识别详情', asrDiagnosticUnknown: '具体诊断未记录或不可安全展示',
      asrSegmentIndex: '原始片段索引（从 0 开始）', asrWordIndex: '原始词索引（从 0 开始）',
      asrField: '校验字段', asrActual: '观测值摘要', asrConstraint: '校验约束', asrNormalization: '时间轴归一化版本',
      ASR_NO_AUDIO_TRACK: '原素材没有音轨，字幕识别未完成。', ASR_INPUT_DIGITAL_SILENCE: '输入为数字静音，字幕识别未完成。',
      ASR_TIMESTAMPS_INVALID: '识别片段时间轴无效，字幕处理尚未完成。', ASR_WORD_TIMESTAMPS_INVALID: '识别词时间轴无效，字幕处理尚未完成。',
      ASR_NORMALIZATION_REVISION_REQUIRED: '需要更新处理版本，当前不能继续处理。',
      ASR_RAW_REPROCESS_AVAILABLE: '可复用原识别结果处理；语义准确性仍待人工复核。',
      asrErrorUnknown: '识别操作未确认，请查询原识别。' });
    Object.assign(en, { reprocessRaw: 'Continue using existing recognition results', retryInference: 'Recognize again',
      asrWarningUnknown: 'An additional recognition warning needs review.',
      asrRecoveryUnknown: 'Recovery permission is unconfirmed. Query the original recognition.', asrRecoveryReason: 'Recovery condition',
      asrOriginalFailure: 'Retained original failure', asrAttempt: 'Current attempt', asrParentAttempt: 'Parent attempt', asrProcessingRevision: 'Processing revision',
      asrReusedInference: 'This result confirms reuse of the existing inference', asrEmptyUnknown: 'Whether the result is empty is unknown',
      asrEmpty: 'Recognition result is empty; this does not establish a missing audio track', asrNonEmpty: 'A nonempty result is recorded; accuracy still needs review',
      asrDetails: 'Recognition details', asrDiagnosticUnknown: 'Specific diagnostic is not recorded or cannot be safely displayed',
      asrSegmentIndex: 'Original segment index (zero-based)', asrWordIndex: 'Original word index (zero-based)',
      asrField: 'Validated field', asrActual: 'Observed value summary', asrConstraint: 'Validation constraint', asrNormalization: 'Timestamp normalization revision',
      ASR_NO_AUDIO_TRACK: 'The original media has no audio track. Subtitle recognition is incomplete.', ASR_INPUT_DIGITAL_SILENCE: 'The input is digital silence. Subtitle recognition is incomplete.',
      ASR_TIMESTAMPS_INVALID: 'Recognition segment timestamps are invalid. Subtitle processing is incomplete.', ASR_WORD_TIMESTAMPS_INVALID: 'Recognition word timestamps are invalid. Subtitle processing is incomplete.',
      ASR_NORMALIZATION_REVISION_REQUIRED: 'An updated processing revision is required before continuing.',
      ASR_RAW_REPROCESS_AVAILABLE: 'Existing recognition results can be processed; semantic accuracy still requires human review.',
      asrErrorUnknown: 'The recognition operation is unconfirmed. Query the original recognition.' });
    const asrCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,159}$/u.test(value);
    const asrId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,512}$/u.test(value);
    const asrErrorText = (code, t) => asrCode(code) ? (code === 'ASR_NO_AUDIO_TRACK' || t(code) === code ? code : t(code) + ' (' + code + ')') : t('asrErrorUnknown');
    const recoveryAction = value => {
      const r = value?.recovery;
      return productionObject(r) && Object.keys(r).sort().join(',') === 'action,reason,willRunInference'
        && asrCode(r.reason) && ['query','none','reprocessRaw','retryInference'].includes(r.action)
        && r.willRunInference === (r.action === 'query' ? null : r.action === 'retryInference') ? r.action : null;
    };
    // Fixed public diagnostic fields only; never serialize arbitrary receipt objects.
    function safePreparationDiagnostic(value) {
      const d = value.diagnostic;
      if (!productionObject(d) || Object.keys(d).sort().join(',') !== 'actual,constraint,field,indexSpace,reason,schemaVersion,segmentIndex,stage,wordIndex'
          || d.schemaVersion !== 1 || d.reason !== value.errorCode || !['ASR_RESULT_INVALID','ASR_RESULT_TEXT_INVALID','ASR_WORD_TIMESTAMPS_MISSING',
            'ASR_TIMESTAMPS_INVALID','ASR_WORD_TIMESTAMPS_INVALID','ASR_WORD_PROBABILITY_INVALID','ASR_TIMING_GROUPS_CONFLICT','ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE'].includes(d.reason)
          || !['TRANSCRIPT_VALIDATING','TIMESTAMP_NORMALIZATION'].includes(d.stage) || d.indexSpace !== 'ORIGINAL_ASR_SEGMENT_WORDS'
          || ![d.segmentIndex,d.wordIndex].every(i => i === null || Number.isSafeInteger(i) && i >= 0)
          || !['result','text','segments','segment','words','word','start','end','probability','timing_groups'].includes(d.field)) return null;
      const a = d.actual;
      const safeActual = a === null || typeof a === 'boolean' || typeof a === 'number' && Number.isFinite(a) && Math.abs(a) <= 1e100
        || productionObject(a) && (a.type === 'unsupported' && Object.keys(a).join(',') === 'type'
          || a.type === 'number' && Object.keys(a).sort().join(',') === 'finite,type' && typeof a.finite === 'boolean'
          || ['string','array','object'].includes(a.type) && Object.keys(a).sort().join(',') === 'length,type' && Number.isSafeInteger(a.length) && a.length >= 0);
      const constraints = ['object required','str required','list required','no control characters','nonempty text requires timed words',
        'finite number required; boolean excluded','start >= 0','end >= start','end > start',
        'segment start >= previous segment end minus 1e-8','nonblank string, at most 4096 characters, no control characters',
        'word start >= previous word end minus 1e-8','finite number in [0, 1]; boolean excluded',
        'zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment',
        'grouped word at most 4096 characters','existing timing_groups must not be overwritten'];
      const window = typeof d.constraint === 'string' && d.constraint.length <= 100
        ? /^end <= sampled window duration ([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?) seconds$/u.exec(d.constraint) : null;
      return safeActual && (constraints.includes(d.constraint) || window && Number.isFinite(Number(window[1])) && Number(window[1]) >= 0 && Number(window[1]) <= 1e100) ? d : null;
    }
    function PreparationDetails({ item, t }) {
      const d = safePreparationDiagnostic(item);
      const fields = [['asrAttempt', asrId(item.attemptId) ? item.attemptId : null], ['asrParentAttempt', asrId(item.parentAttemptId) ? item.parentAttemptId : null],
        ['asrProcessingRevision', productionSha(item.processingRevision) ? item.processingRevision : null],
        ['asrNormalization', item.normalizationRevision === 'WHISPER_SHARED_BOUNDARY_V2' ? item.normalizationRevision : null]];
      if (d) fields.push(['stage', d.stage], ['asrSegmentIndex', d.segmentIndex], ['asrWordIndex', d.wordIndex], ['asrField', d.field],
        ['asrActual', productionObject(d.actual) ? d.actual.type + (Object.hasOwn(d.actual, 'length') ? ': ' + d.actual.length
          : Object.hasOwn(d.actual, 'finite') ? ': finite=' + d.actual.finite : '') : String(d.actual)], ['asrConstraint', d.constraint]);
      return h('details', null, h('summary', null, t('asrDetails')),
        h('dl', null, fields.filter(([, value]) => value !== null).map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, value)))),
        !d && item.errorCode ? h('p', null, t('asrDiagnosticUnknown')) : null);
    }
    function validPreparation(value) {
      const fields = ['operationId','task','attemptId','status','stage','errorCode','semanticQC','warnings','emptyResult','automaticRetry','canRetry','hostAdopted','cancelled','render'];
      const optional = ['diagnostic','normalizationRevision','retryable','recovery','parentAttemptId','processingRevision','reusedInference','requestedOperationId','processSettled','attempts','speechEvidence'];
      return productionObject(value) && fields.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => fields.includes(key) || optional.includes(key))
        && ['operationId','attemptId'].every(key => productionText(value[key])) && productionObject(value.task)
        && Object.keys(value.task).sort().join(',') === 'sessionId,taskId' && productionText(value.task.sessionId) && productionText(value.task.taskId)
        && ['PREPARING','TRANSCRIBED_NOT_QC','FAILED','UNKNOWN'].includes(value.status)
        && [null,'ANALYZING','MODEL_LOADING','TRANSCRIBING','TRANSCRIPT_VALIDATING','ADOPTED','STOPPED'].includes(value.stage)
        && (value.errorCode === null || productionText(value.errorCode, 160)) && value.semanticQC === 'UNVERIFIED'
        && validAsrWarnings(value.warnings) && [null,true,false].includes(value.emptyResult) && value.automaticRetry === false
        && ['canRetry','hostAdopted','cancelled'].every(key => typeof value[key] === 'boolean')
        && (value.requestedOperationId===undefined||productionText(value.requestedOperationId))
        && (value.processSettled===undefined||typeof value.processSettled==='boolean')
        && (value.speechEvidence===undefined||['NO_AUDIO_STREAM','EMPTY_TRANSCRIPTION_UNEXPLAINED','TRANSCRIBED','UNKNOWN'].includes(value.speechEvidence))
        && (value.attempts===undefined||Array.isArray(value.attempts)&&value.attempts.length<=10000&&value.attempts.every(a=>productionObject(a)
          && Object.keys(a).sort().join(',')==='attemptId,errorCode,operationId,processSettled,stage,status'
          && productionText(a.attemptId)&&productionText(a.operationId)&&typeof a.processSettled==='boolean'
          && ['PREPARING','TRANSCRIBED_NOT_QC','FAILED','UNKNOWN'].includes(a.status)
          && [null,'ANALYZING','MODEL_LOADING','TRANSCRIBING','TRANSCRIPT_VALIDATING','ADOPTED','STOPPED'].includes(a.stage)
          && (a.errorCode===null||productionText(a.errorCode,160))))
        && (value.render === null || (productionObject(value.render) && Object.keys(value.render).sort().join(',') === 'version,workId'
          && productionText(value.render.workId) && validWorkVersion(value.render.version)))
        && (!value.canRetry || (value.status === 'FAILED' && !value.cancelled && !value.hostAdopted && value.render === null));
    }
    const preparationCan = (value, action) => validPreparation(value) && (action === 'readPreparation'
      || (action === 'retryPreparation' && value.status === 'FAILED' && value.canRetry === true && value.retryable === false
        && ['reprocessRaw','retryInference'].includes(recoveryAction(value)) && !value.cancelled && !value.hostAdopted && value.render === null)
      || (action === 'cancelPreparation' && ['PREPARING','TRANSCRIBED_NOT_QC'].includes(value.status) && !value.cancelled && value.render === null));
    function AsrPreparations({ t, readPreparations, callPreparation, openList, registerLeaveGuard }) {
      const [data, setData] = React.useState(null), [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false), [uncertain, setUncertain] = React.useState({});
      const [, renderPending] = React.useState(0);
      const [renderReviews, setRenderReviews] = React.useState(new Map());
      const [originalFailures, setOriginalFailures] = React.useState(new Map());
      const operation = React.useRef(null), pending = React.useRef(new Map()), sequence = React.useRef(new Map()), mutationUnknown = React.useRef(new Set()), observed = React.useRef(new Map()), retryObserved = React.useRef(new Map());
      const hasUncertain = item => Object.hasOwn(uncertain, item.operationId);
      const pendingKey = (item, action) => action + ':' + item.operationId;
      const mutating = () => mutationUnknown.current.size > 0 || Array.from(pending.current.values()).some(row => row.action !== 'readPreparation');
      React.useLayoutEffect(() => {
        const guard = () => { if (!mutating()) return true; window.alert(t('asrActionUncertain')); return false; };
        const release = registerLeaveGuard(guard, true);
        const unload = event => { if (mutating()) { event.preventDefault(); event.returnValue = ''; } };
        window.addEventListener('beforeunload', unload);
        return () => { release(); window.removeEventListener('beforeunload', unload); };
      }, [registerLeaveGuard, t]);
      const refresh = async controller => {
        operation.current = controller; retryObserved.current.clear(); setBusy(true); setError(null);
        try {
          const result = await readPreparations(controller.signal);
          if (!controller.signal.aborted && operation.current === controller) {
            if (data && mutationUnknown.current.size && data.sessionId !== result.sessionId) throw new Error('ASR_SESSION_CHANGED');
            const retained = data?.sessionId === result.sessionId ? (data.preparations ?? []).filter(hasUncertain) : [];
            const rows = result.preparations;
            const preparations = retained.length ? [...(rows ?? []).map(row => retained.find(old => old.operationId === row.operationId) ?? row),
              ...retained.filter(old => !rows?.some(row => row.operationId === old.operationId))] : rows;
            setData({ ...result, preparations });
          }
        } catch (reason) {
          if (!controller.signal.aborted) {
            setError(reason.videoSettingsError ?? reason.message);
            setUncertain(current => ({ ...current, ...Object.fromEntries((data?.preparations ?? []).map(item => [item.operationId, true])) }));
          }
        } finally { if (!controller.signal.aborted && operation.current === controller) { operation.current = null; setBusy(false); } }
      };
      React.useEffect(() => {
        const controller = new AbortController(); void refresh(controller);
        return () => {
          operation.current?.abort(); operation.current = null;
          for (const row of pending.current.values()) row.controller.abort();
          pending.current.clear();
        };
      }, [readPreparations]);
      const disabled = (item, action) => busy || !preparationCan(item, action) || Array.from(pending.current.values()).some(row => row.operationId === item.operationId)
        || (hasUncertain(item) && action !== 'readPreparation')
        || (action === 'retryPreparation' && (pending.current.size > 0 || retryObserved.current.get(item.operationId) !== item));
      const invoke = async (item, action) => {
        if (!data || disabled(item, action)) return;
        const controller = new AbortController(), key = pendingKey(item, action);
        const serial = (sequence.current.get(item.operationId) ?? 0) + 1;
        sequence.current.set(item.operationId, serial);
        retryObserved.current.delete(item.operationId);
        pending.current.set(key, { controller, action, operationId: item.operationId }); renderPending(value => value + 1); setError(null);
        const latest = () => !controller.signal.aborted && sequence.current.get(item.operationId) === serial;
        const selection = { ownerEpoch: data.ownerEpoch, task: { ...item.task }, operationId: item.operationId, attemptId: item.attemptId };
        try {
          const result = await callPreparation(selection, action, controller.signal);
          if (!latest()) return;
          if (item.status === 'FAILED' && result.preparation.attemptId !== item.attemptId)
            setOriginalFailures(current => current.has(item.operationId) ? current : new Map(current).set(item.operationId, item));
          if (result.render?.facts?.asr !== undefined) {
            const receipt = result.render, review = receipt.facts.asr, linked = result.preparation.render;
            if (!linked || receipt.work_id !== linked.workId || receipt.version !== linked.version
                || receipt.operation_id !== item.operationId || receipt.session_id !== item.task.sessionId || receipt.task_id !== item.task.taskId
                || !validAsrReview(review) || review.operationId !== item.operationId || review.attemptId !== result.preparation.attemptId
                || canonical(review.warnings) !== canonical(result.preparation.warnings))
              throw Object.assign(new Error('ASR_RENDER_REVIEW_BINDING_INVALID'), { asrMutationSent: action !== 'readPreparation' });
            setRenderReviews(current => new Map(current).set(item.operationId, review));
          }
          setData(current => current?.ownerEpoch === data.ownerEpoch && current.sessionId === data.sessionId
            ? { ...current, preparations: current.preparations.map(row => row.operationId === item.operationId ? result.preparation : row) } : current);
          observed.current.set(item.operationId, result.preparation);
          if (action === 'readPreparation' && preparationCan(result.preparation, 'retryPreparation')) retryObserved.current.set(item.operationId, result.preparation);
          mutationUnknown.current.delete(item.operationId);
          setUncertain(current => { const next = { ...current }; delete next[item.operationId]; return next; });
        } catch (reason) {
          const settled = observed.current.get(item.operationId);
          if (latest() || (!controller.signal.aborted && action !== 'readPreparation' && !settled?.cancelled && !settled?.render)) {
            retryObserved.current.delete(item.operationId);
            if (reason.asrMutationSent === true) mutationUnknown.current.add(item.operationId);
            setError(reason.videoSettingsError ?? reason.message); setUncertain(current => ({ ...current, [item.operationId]: true }));
          }
        } finally {
          if (pending.current.get(key)?.controller === controller) pending.current.delete(key);
          if (!controller.signal.aborted) renderPending(value => value + 1);
        }
      };
      const errorText = code => productionObject(code) ? VideoErrorPresentation.videoErrorText(code) : asrErrorText(code, t);
      return h('section', { 'aria-label': t('asrPreparations'), style: { maxHeight: '40vh', minHeight: 0, overflow: 'auto', flexShrink: 0 } },
        h('h3', null, t('asrPreparations')),
        h('button', { type: 'button', disabled: busy || pending.current.size > 0,
          onClick: () => { if (!operation.current && !pending.current.size) void refresh(new AbortController()); } }, t('asrRefresh')),
        data ? h('p', null, t('sourceSession') + ': ' + (asrId(data.sessionId) ? data.sessionId : t('unknown'))) : null,
        error ? h('p', { role: 'alert' }, errorText(error)) : null,
        busy || pending.current.size > 0 ? h('p', { role: 'status' }, t('actionRunning')) : null,
        data?.preparations === undefined ? h('p', null, t('asrPreparationUnavailable')) : !data.preparations.length ? h('p', null, t('asrNoPreparations')) :
          data.preparations.map(item => h('section', { key: item.operationId, 'aria-label': t('asrPreparation') + (asrId(item.operationId) ? item.operationId : t('unknown')) },
            h('p', null, t('taskId') + ': ' + (asrId(item.task.taskId) ? item.task.taskId : t('unknown'))),
            h('p', { role: 'status' }, t(hasUncertain(item) ? 'asrActionUncertain' : item.cancelled ? 'asrCancelled'
              : ({ PREPARING: 'asrPreparing', FAILED: 'asrFailed', UNKNOWN: 'asrUnknown', TRANSCRIBED_NOT_QC: 'TRANSCRIBED_NOT_QC' })[item.status])),
            h('p', null, t('stage') + ': ' + (item.stage === null ? t('unknown') : t('asrStage_' + item.stage))),
            item.errorCode ? h('p', null, item.errorCode === 'SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED'
              && recoveryAction(item) !== null && item.recovery.reason === 'ASR_NO_AUDIO_TRACK'
              ? t('ASR_NO_AUDIO_TRACK') + ' (' + item.errorCode + ')' : errorText(item.errorCode)) : null,
            h('p', null, t(item.emptyResult === null ? 'asrEmptyUnknown' : item.emptyResult ? 'asrEmpty' : 'asrNonEmpty')),
            item.emptyResult===true?h('p',null,item.speechEvidence==='NO_AUDIO_STREAM'
              ?'已核对原素材没有音轨；仍须保留原请求的对白、字幕与选段要求，不能据此擅自改成静音剪辑。'
              :'空转写不能证明素材没有语音。原对白、字幕与选段要求保留；当前语音原因尚未核实。'):null,
            h('p', null, recoveryAction(item) === null ? t('asrRecoveryUnknown') : t('asrRecoveryReason') + ': ' + errorText(item.recovery.reason)),
            item.reusedInference === true && item.status !== 'PREPARING' && item.status !== 'UNKNOWN' ? h('p', null, t('asrReusedInference')) : null,
            h(PreparationDetails, { item, t }),
            originalFailures.has(item.operationId) ? h('section', { 'aria-label': t('asrOriginalFailure') },
              h('h5', null, t('asrOriginalFailure')), h('p', null, errorText(originalFailures.get(item.operationId).errorCode)),
              h(PreparationDetails, { item: originalFailures.get(item.operationId), t })) : null,
            renderReviews.get(item.operationId)?.attemptId === item.attemptId
              ? h(AsrReview, { value: renderReviews.get(item.operationId), t })
              : h(React.Fragment, null, h('p', null, t('asrSemanticUnverified')), h(AsrWarnings, { warnings: item.warnings, t })),
            item.status === 'FAILED' && !item.cancelled && retryObserved.current.get(item.operationId) !== item ? h('p', null, t('asrRetryNeedsQuery')) : null,
            ['readPreparation', ...(preparationCan(item, 'retryPreparation') ? ['retryPreparation'] : []), 'cancelPreparation'].map(action => h('button', { key: action, type: 'button',
              disabled: disabled(item, action), onClick: () => { void invoke(item, action); } }, t(action === 'retryPreparation' ? recoveryAction(item) : action))),
            item.render ? h('button', { type: 'button', disabled: busy || hasUncertain(item),
              onClick: () => openList(item.render.workId, item.render.version) }, t('openDetail')) : null)));
    }

    /** Read-only projection of the Host outcome; never infer actual output from a request. */
    function WorkOutcome({ value, status, version, t, showVersionStatus = false, unknownKey = 'outcomeUnknown' }) {
      const text = (v, max = 1024) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/u.test(v);
      const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
      const shape = (v, required, optional = []) => productionObject(v) && required.every(k => Object.hasOwn(v, k))
        && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
      const outcome = shape(value, ['artifacts','verification','measurements','warnings','retainedRecords','advice'], ['partialMedia','asr','subtitleNotice']) ? value : null;
      const roles = ['video','master','cover','subtitle','transcript','audio','receipt','other'];
      const validPath = v => text(v) && !v.startsWith('/') && !v.includes('\\') && v.split('/').every(p => p && p !== '.' && p !== '..');
      const artifacts = Array.isArray(outcome?.artifacts) && outcome.artifacts.length <= 48 && outcome.artifacts.every(a =>
        shape(a, ['relativePath','kind','sha256','bytes','role'], ['platform','orientation','artifactRole','parentSha256'])
        && validPath(a.relativePath) && text(a.kind,64) && productionSha(a.sha256) && roles.includes(a.role)
        && (a.parentSha256===undefined || a.kind==='preview'&&a.artifactRole==='after-editing-video'&&productionSha(a.parentSha256))
        && (a.bytes === null || (Number.isSafeInteger(a.bytes) && a.bytes >= 0))
        && (a.platform === undefined || /^[a-z][a-z0-9_-]{0,63}$/.test(a.platform))
        && (a.orientation === undefined || ['vertical','horizontal'].includes(a.orientation))
        && (a.artifactRole === undefined || /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(a.artifactRole)))
        && new Set(outcome.artifacts.map(a => a.relativePath)).size === outcome.artifacts.length ? outcome.artifacts : null;
      const targetValid = v => shape(v, ['kind'], v?.kind === 'cover' ? ['platform','orientation'] : v?.kind === 'subtitle' ? ['ratio'] : [])
        && ['subtitle','editing','cover'].includes(v.kind)
        && (v.kind !== 'subtitle' || v.ratio === undefined || ['21:9','16:9','4:3','1:1','3:4','9:16'].includes(v.ratio))
        && (v.kind !== 'cover' || (text(v.platform,64) && ['vertical','horizontal'].includes(v.orientation)));
      const partialTargetValid = v => targetValid(v) || (shape(v, ['kind']) && v.kind === 'generation');
      const targetText = v => t(v.kind === 'generation' ? 'generationStage' : v.kind === 'cover' ? 'coverStyle' : v.kind === 'editing' ? 'editingStyle' : 'subtitleStyle')
        + (v.kind === 'cover' ? ' · ' + v.platform + ' · ' + t(v.orientation) : v.ratio ? ' · ' + v.ratio : '');
      const targetHasArtifact = v => artifacts?.some(a => v.kind === 'cover' ? a.role === 'cover' && a.platform === v.platform && a.orientation === v.orientation
        : v.kind === 'editing' ? ['master','video'].includes(a.role) && a.artifactRole === 'edited-master' : a.role === 'video' && a.artifactRole !== 'edited-master');
      const measurements = outcome?.measurements;
      const targets = measurements?.targets;
      const editing = measurements?.editing;
      // Only display bounded Host observations. Request/default values never fill gaps.
      const renderer = measurements?.renderer;
      const validRenderer = renderer === undefined || (productionObject(renderer) && observedJsonValue(renderer) && JSON.stringify(renderer).length <= 65536);
      const validMeasurements = shape(measurements, [], ['targets','editing','renderer']) && validRenderer
        && (targets === undefined || (Array.isArray(targets) && targets.length <= 10 && targets.every(row =>
          shape(row, ['target','canvas']) && targetValid(row.target) && targetHasArtifact(row.target)
          && shape(row.canvas, ['width','height']) && Number.isSafeInteger(row.canvas.width) && finite(row.canvas.width,160,4096)
          && Number.isSafeInteger(row.canvas.height) && finite(row.canvas.height,120,4096) && row.canvas.width * row.canvas.height <= 16777216)
          && new Set(targets.map(row => targetText(row.target))).size === targets.length))
        && (editing === undefined || (shape(editing, ['beforeDurationSeconds','afterDurationSeconds'], ['pauseReducedSeconds'])
          && finite(editing.beforeDurationSeconds,Number.MIN_VALUE,Number.MAX_SAFE_INTEGER) && finite(editing.afterDurationSeconds,Number.MIN_VALUE,Number.MAX_SAFE_INTEGER)
          && (editing.pauseReducedSeconds === undefined || finite(editing.pauseReducedSeconds,0,editing.beforeDurationSeconds))
          && targetHasArtifact({ kind: 'editing' })));
      const warningCodes = ['ASR_ACCURACY_UNVERIFIED','BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16',
        'PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED','SYNTHETIC_PREVIEW_NOT_ASR','PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD','LOW_OR_MISSING_WORD_CONFIDENCE'];
      const warnings = outcome?.warnings;
      const validWarnings = Array.isArray(warnings) && warnings.length <= 14 && warnings.every(row =>
        shape(row, ['code'], ['target']) && warningCodes.includes(row.code)
        && (row.code === 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD' ? targetValid(row.target) && row.target.kind === 'cover'
          && row.target.orientation === 'horizontal' && ['wechat_channels','kuaishou'].includes(row.target.platform) && targetHasArtifact(row.target)
          : row.target === undefined || (row.code === 'LOW_OR_MISSING_WORD_CONFIDENCE' && partialTargetValid(row.target))))
        && new Set(warnings.map(row => row.code + (row.target ? targetText(row.target) : ''))).size === warnings.length;
      const checks = ['RENDER_BINDING_VERIFIED','INPUT_FILES_VERIFIED','RENDER_REQUEST_FILE_VERIFIED','ARTIFACT_FILES_VERIFIED',
        ...(artifacts?.some(a => a.kind === 'preview') ? ['PREVIEW_PARENTS_VERIFIED'] : []),'SNAPSHOT_FILE_VERIFIED'];
      const v = outcome?.verification;
      const partial = outcome?.partialMedia;
      const validPartial = status === 'FAILED' && shape(partial, ['status','failedStage','completedTargets'])
        && partial.status === 'FAILED_NOT_ACCEPTED' && text(partial.failedStage,128)
        && Array.isArray(partial.completedTargets) && partial.completedTargets.length <= 128 && partial.completedTargets.every(partialTargetValid)
        && new Set(partial.completedTargets.map(targetText)).size === partial.completedTargets.length
        && v?.state === 'unknown' && v.stage === null;
      const verified = status === 'COMPLETED' && partial === undefined && artifacts !== null && artifacts.length > 0 && validMeasurements && validWarnings
        && shape(v, ['state','stage','checks','reason']) && v.state === 'verified_scoped' && v.stage === 'LOCAL_RENDER_COMPLETED' && v.reason === null
        && Array.isArray(v.checks) && v.checks.length === checks.length && v.checks.every((row,index) =>
          shape(row, ['code','state','reason']) && row.code === checks[index] && row.state === 'passed' && row.reason === null);
      const retained = outcome?.retainedRecords;
      const retainedValid = shape(retained, ['versions','fileBytes']) && retained.fileBytes === 'NOT_RECHECKED'
        && Array.isArray(retained.versions) && retained.versions.every(v => Number.isSafeInteger(v) && v > 0 && v < version)
        && new Set(retained.versions).size === retained.versions.length;
      const advice = outcome?.advice, d = advice?.details;
      const adviceValid = status === 'FAILED' && shape(advice, ['code','details']) && advice.code === 'REVIEW_DURATION_RANGE'
        && shape(d, ['achievableMinSeconds','achievableMaxSeconds','requestedMinSeconds','requestedMaxSeconds','frameDurationSeconds'])
        && finite(d.achievableMinSeconds,0,Number.MAX_SAFE_INTEGER) && finite(d.achievableMaxSeconds,d.achievableMinSeconds,Number.MAX_SAFE_INTEGER)
        && finite(d.requestedMinSeconds,.05,Number.MAX_SAFE_INTEGER) && finite(d.requestedMaxSeconds,d.requestedMinSeconds,Number.MAX_SAFE_INTEGER) && finite(d.frameDurationSeconds,1/480,4);
      return h(React.Fragment, null,
        validPartial ? h('p', {role:'alert'}, t('failedStage') + ': ' + partial.failedStage) : null,
        adviceValid ? h('p', {role:'alert'}, t('durationAdvice') + ' · ' + t('achievableDuration') + ': ' + d.achievableMinSeconds + '–' + d.achievableMaxSeconds + ' s') : null,
        h('details', { 'aria-label': t('actualOutcome') },
        h('summary', null, t('actualOutcome') + (showVersionStatus ? ' · ' + workState(status, t) : '')),
        h('p', null, t(verified ? 'completionVerified' : unknownKey)),
        text(outcome?.subtitleNotice) ? h('p', null, outcome.subtitleNotice) : null,
        !verified && ['FACTS_NOT_RECORDED','FACTS_INVALID','RESULT_NOT_COMPLETED'].includes(v?.reason) ? h('p', null, t(v.reason)) : null,
        verified ? h('ul', null, checks.map(code => h('li', { key: code }, t(code)))) : null,
        validPartial ? h('section', { 'aria-label': t('partialMedia') }, h('p', null, t('partialMedia')),
          h('p', null, t('completedTargets') + ': ' + (partial.completedTargets.map(targetText).join(' / ') || t('notRecorded')))) : null,
        h('h5', null, t('actualArtifacts')),
        artifacts === null ? h('p', null, t('artifactsUnknown')) : artifacts.length ? h('ul', null, artifacts.map(a =>
          h('li', { key: a.relativePath }, t('outcome_' + a.role) + (a.platform ? ' · ' + a.platform : '') + (a.orientation ? ' · ' + t(a.orientation) : ''),
            h('p', { className: 'bsdr-hash' }, a.relativePath), h('p', { className: 'bsdr-hash' }, a.sha256),
            a.bytes === null ? null : h('small', null, formatBytes(a.bytes))))) : h('p', null, t('noCommittedArtifacts')),
        validMeasurements ? h(React.Fragment, null, h('h5', null, t('renderMeasurements')),
          targets?.map((row,index) => h('p', { key: index }, targetText(row.target) + ': ' + row.canvas.width + ' × ' + row.canvas.height)),
          editing ? h('dl', null, ['beforeDurationSeconds','afterDurationSeconds','pauseReducedSeconds'].filter(k => editing[k] !== undefined)
            .map((k,index) => h('div', { key: k }, h('dt', null, t(['beforeDuration','afterDuration','pauseReduced'][index])), h('dd', null, editing[k] + ' s')))) : null,
          renderer ? h('details', null, h('summary', null, t('measurementDetails')),
            h('pre', { className: 'bsdr-measurements' }, JSON.stringify(renderer, null, 2))) : null,
          !targets?.length && !editing && !renderer ? h('p', null, t('noMeasurements')) : null) : null,
        validWarnings && warnings.length ? h(React.Fragment, null, h('h5', null, t('renderWarnings')), h('ul', null, warnings.map((row,index) => h('li', { key: index },
          t(row.code) + (row.target ? ' · ' + targetText(row.target) : ''))))) : null,
        h(AsrReview, { value: value?.asr, t, shownCodes:validWarnings ? warnings.map(row=>row.code) : [] }),
        h('details', { 'aria-label': t('retainedRecords') }, h('summary', null, t('retainedRecords')), h('p', null, t('recordsNotRechecked')),
        h('p', null, retainedValid ? retained.versions.length ? retained.versions.slice(-50).map(v => 'V' + v).join(' / ') : t('noRetainedRecords') : t('notRecorded')),
        retainedValid && retained.versions.length > 50 ? h('p', null, t('recentRecords')) : null),
        adviceValid ? h('section', { 'aria-label': t('suggestedAction') },
          h('p', null, t('requestedDuration') + ': ' + d.requestedMinSeconds + '–' + d.requestedMaxSeconds + ' s'),
          h('p', null, t('frameDuration') + ': ' + d.frameDurationSeconds + ' s')) : null));
    }

    Object.assign(zh, { subtitleLeaveBlocked: '字幕操作结果未确认，请留在当前作品继续原请求。', continueSubtitle: '继续原字幕请求' });
    Object.assign(en, { subtitleLeaveBlocked: 'The subtitle result is unconfirmed. Stay with this work and continue the original request.', continueSubtitle: 'Continue original subtitle request' });

    Object.assign(zh, { subtitleInputInvalid: '每处字幕须为 1–120 个字符，不能包含控制字符；一次最多修改 500 处。' });
    Object.assign(en, { subtitleInputInvalid: 'Each change must contain 1–120 characters with no control characters; at most 500 changes per request.' });

    async function openWorkCoverEditor(ctx,readWorks,selection,target,signal) {
      const access=ctx.uiWorkspace.directoryAccess.getSnapshot();
      const current=()=>{signal.throwIfAborted();const next=ctx.uiWorkspace.directoryAccess.getSnapshot();
        if(!access.allowed||!next.allowed||next.generation!==access.generation||next.ownerKey!==access.ownerKey)throw Error('MEMBER_CHANGED');};
      const selected=JSON.parse(JSON.stringify(selection));current();
      const detail=await readWorks({action:'detail',projection:'basic',workId:selected.workId,version:selected.version},signal,selected.ownerEpoch);current();
      const work=detail.work,task=work?.snapshot?.task;
      if(work?.workId!==selected.workId||work.selectedVersion!==selected.version||work.sourceSessionId!==selected.sourceSessionId
        ||(detail.localMediaOwnerEpoch??detail.ownerEpoch)!==selected.ownerEpoch||!work.sourceSessionAvailable
        ||task?.sessionId!==selected.sourceSessionId||!productionText(task?.taskId)
        ||!work.progress.actions.some(a=>a.action==='repair'&&a.enabled))throw Error('COVER_BASELINE_REQUIRED');
      const candidates=(work.coverEditorSources??[]).filter(item=>canonical(item.target)===canonical(target));
      if(candidates.length!==1)throw Error('COVER_BASELINE_REQUIRED');
      const source=candidates[0],files=await verifyWorkFiles(readWorks,selected.workId,selected.version,signal,{ownerEpoch:selected.ownerEpoch});current();
      const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      const read=async(sha,limit,projectFile)=>{
        const declared=work.delivery.artifacts.filter(item=>item.platform===target.platform&&item.orientation===target.orientation
          &&item.sha256===sha&&(projectFile?item.artifactRole==='cover-project':item.declarationKind==='cover'));
        const matches=files.files.filter(file=>declared.length===1&&file.relativePath===declared[0].relativePath&&file.sha256===sha);
        if(matches.length!==1||matches[0].bytes>limit)throw Error('COVER_FILE_UNAVAILABLE');
        const response=await fetch(matches[0].downloadUrl,{credentials:'same-origin',signal});current();
        if(!response.ok)throw Error('COVER_FILE_UNAVAILABLE');
        const bytes=await response.arrayBuffer();current();
        if(bytes.byteLength>limit||await digest(bytes)!==sha)throw Error('COVER_FILE_CHANGED');current();return bytes;
      };
      const bytes=await read(source.sha256,8*1024*1024,false);
      let project;
      if(source.projectSha256){
        const document=JSON.parse(new TextDecoder().decode(await read(source.projectSha256,16*1024*1024,true)));
        const prior=document.binding;
        if(document.schemaVersion!==1||document.imageSha256!==source.sha256||prior?.workId!==selected.workId
          ||prior.sessionId!==task.sessionId||prior.taskId!==task.taskId||!Number.isSafeInteger(prior.workVersion)
          ||prior.workVersion<1||prior.workVersion>=selected.version
          ||canonical(prior.target)!==canonical(target)||canonical(prior.canvas)!==canonical(source.canvas))throw Error('COVER_PROJECT_BINDING_INVALID');
        project=document.project;
      }
      const call=async payload=>{current();const response=await ctx.remote.videoSettings.call({...payload,ownerEpoch:selected.ownerEpoch},signal);current();
        if(!response.ok||!response.value?.ok||response.value.ownerEpoch!==selected.ownerEpoch||response.value.ownerKey!==detail.ownerKey)
          throw Error(response.value?.error?.code??response.error?.code??'COVER_DRAFT_UNAVAILABLE');
        if(response.value.action!==payload.action)throw Error('ACTION_RESPONSE_MISMATCH');return response.value;};
      const coverTarget={kind:'cover',...target};
      let {draft}=await call({action:'openDraft',scope:'task',task,contextSessionId:task.sessionId,target:coverTarget});
      const valid=d=>d?.scope==='task'&&canonical(d.task)===canonical(task)&&canonical(d.target)===canonical(coverTarget)
        &&productionText(d.draftId)&&Number.isSafeInteger(d.version)&&d.version>0;
      if(!valid(draft))throw Error('COVER_DRAFT_UNAVAILABLE');
      if(canonical(draft.style.canvas)!==canonical(source.canvas)){
        const previous=draft;
        ({draft}=await call({action:'patchDraft',ref:{draftId:previous.draftId,version:previous.version},patch:{...previous.style,canvas:source.canvas}}));
        if(!valid(draft)||draft.draftId!==previous.draftId||draft.version!==previous.version+1)throw Error('COVER_DRAFT_UNAVAILABLE');
      }
      const binding={ownerEpoch:selected.ownerEpoch,sessionId:task.sessionId,taskId:task.taskId,workId:selected.workId,workVersion:selected.version,
        draftId:draft.draftId,draftVersion:draft.version,sourceSha256:source.sha256,target:{...target},canvas:{...source.canvas}};
      const image=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('COVER_FILE_UNAVAILABLE'));
        reader.onload=()=>resolve(reader.result);reader.readAsDataURL(new Blob([bytes],{type:'image/png'}));});current();
      let prepared;
      return {binding,image,project,current,async prepare(exported){
        current();if(prepared)return prepared;
        if(canonical(exported.binding)!==canonical(binding)||exported.image?.type!=='image/png'
          ||exported.image.size<1||exported.image.size>8*1024*1024||exported.project.size>16*1024*1024)throw Error('COVER_BINDING_INVALID');
        const imageBytes=await exported.image.arrayBuffer();current();const imageSha256=await digest(imageBytes);
        const envelope={schemaVersion:1,binding,imageSha256,project:JSON.parse(await exported.project.text())};
        const imageFile=new File([imageBytes],'cover.png',{type:'image/png'});
        const projectFile=new File([JSON.stringify(envelope)],'cover.huizuo-cover.json',{type:'application/json'});
        if(projectFile.size>16*1024*1024||typeof ctx.fileUpload?.upload!=='function')throw Error('COVER_UPLOAD_UNAVAILABLE');
        const upload=async file=>{current();const result=await ctx.fileUpload.upload(task.sessionId,file,file.name,signal);current();
          if(!result?.ok||!productionText(result.value?.receiptId))throw Error(result?.error?.code??'COVER_UPLOAD_FAILED');return result.value.receiptId;};
        const imageReceiptId=await upload(imageFile),projectReceiptId=await upload(projectFile);
        const request={action:'repair',workId:selected.workId,version:selected.version,draftRefs:[{draftId:binding.draftId,version:binding.draftVersion}],
          targets:[coverTarget],coverRevision:{editedCover:{imageReceiptId,projectReceiptId}}};
        prepared={request,submit:()=>{current();return readWorks(request,signal,selected.ownerEpoch);}};
        return prepared;
      }};
    }

    function WorkCoverEditor({work,ownerEpoch,openWorkCover,disabled,operation,onBusy,onPending,onOpen,onChanged}) {
      const [selected,setSelected]=React.useState(null),[busy,setBusy]=React.useState(false),[ready,setReady]=React.useState(false);
      const [message,setMessage]=React.useState(null),[uncertain,setUncertain]=React.useState(false);
      const frame=React.useRef(null),controller=React.useRef(null),opened=React.useRef(null),prepared=React.useRef(null);
      React.useEffect(()=>()=>{controller.current?.abort();frame.current?.contentWindow?.HuizuoCoverEditor?.dispose();
        if(operation.current===controller.current)operation.current=null;},[operation]);
      const close=()=>{if(busy||uncertain)return;controller.current?.abort();frame.current?.contentWindow?.HuizuoCoverEditor?.dispose();
        opened.current=null;prepared.current=null;setSelected(null);setReady(false);onOpen(false);};
      const start=async source=>{
        if(disabled||operation.current||selected)return;
        const active=new AbortController();controller.current=active;operation.current=active;setBusy(true);onBusy(true);setMessage(null);onOpen(true);
        try{opened.current=await openWorkCover({workId:work.workId,version:work.selectedVersion,sourceSessionId:work.sourceSessionId,ownerEpoch},source.target,active.signal);
          if(!active.signal.aborted)setSelected(source);
        }catch(error){if(!active.signal.aborted){setMessage(presentWorkError(error));onOpen(false);}}
        finally{if(operation.current===active)operation.current=null;if(!active.signal.aborted){setBusy(false);onBusy(false);}}
      };
      const loaded=async()=>{
        const active=controller.current,context=opened.current;if(!active||!context)return;
        try{const api=frame.current?.contentWindow?.HuizuoCoverEditor;if(!api)throw Error('COVER_EDITOR_UNAVAILABLE');
          context.current();await api.ready;context.current();await api.open({binding:context.binding,...(context.project?{project:context.project}:{image:context.image})});
          context.current();setReady(true);
        }catch(error){if(!active.signal.aborted)setMessage(presentWorkError(error));}
      };
      const save=async()=>{
        if(!ready||busy||operation.current||!opened.current)return;
        const active=controller.current;operation.current=active;setBusy(true);onBusy(true);setMessage(null);
        try{if(!prepared.current)prepared.current=await opened.current.prepare(await frame.current.contentWindow.HuizuoCoverEditor.exportDraft());
          const response=await prepared.current.submit();opened.current.current();
          if(response.action!=='repair'||response.result?.work_id!==work.workId||!Number.isSafeInteger(response.result.version)||response.result.version<=work.selectedVersion)
            throw Error('COVER_RESULT_UNCONFIRMED');
          onPending(false);onOpen(false);onChanged(response.result.version);
        }catch(error){if(!active.signal.aborted){const pending=prepared.current!==null;setUncertain(pending);onPending(pending);setMessage((pending?'保存结果未确认，请核对原操作；不会另建返修请求。':'封面尚未保存。')+' '+presentWorkError(error));}}
        finally{if(operation.current===active)operation.current=null;if(!active.signal.aborted){setBusy(false);onBusy(false);}}
      };
      const available=work.sourceSessionAvailable&&work.progress.actions.some(a=>a.action==='repair'&&a.enabled)&&typeof openWorkCover==='function';
      if(!work.coverEditorSources?.length && !message)return null;
      return h('section',{className:'bsdr-cover-editor','aria-busy':busy,'aria-label':'编辑封面'},!selected?h('h4',null,'编辑封面'):null,
        !selected?(work.coverEditorSources??[]).map(source=>h('button',{key:canonical(source.target),type:'button',disabled:disabled||busy||!available,onClick:()=>void start(source)},(PUBLISH_PLATFORM_NAMES[source.target.platform]??source.target.platform)+' · '+(source.target.orientation==='vertical'?'竖版':'横版'))):null,
        selected?h(React.Fragment,null,h('iframe',{ref:frame,title:'本作品封面编辑器',src:'/api/baishang/delivery-results/editor/index.html',
          sandbox:'allow-scripts allow-same-origin allow-downloads',style:{width:'100%',height:'620px',border:0},onLoad:()=>void loaded()}),
          h('button',{type:'button',disabled:!ready||busy,onClick:()=>void save()},uncertain?'核对原保存操作':'保存为新封面版本'),
          h('button',{type:'button',disabled:busy||uncertain,onClick:close},'关闭编辑器')):null,
        message?h('p',{role:'alert'},message):null);
    }

    function WorkMusic({ t, work, ownerEpoch, prepareWorkMusic, musicDrafts, disabled, operation, leaveMusic, coverOpen, subtitleDirty, subtitleUncertain, renderUncertain, onBusy, onPending, onChanged, actions, children }) {
      const editing = work.inheritedMusicEditing ?? (work.snapshot?.targets?.some(t=>t.kind==='editing') ? work.snapshot.styles?.editing : undefined);
      const original = editing?.audio?.music;
      const originalMusic = original?.mode === 'selected' ? original : { mode: 'none' };
      const originalVolume = original?.mode === 'selected' && Number.isFinite(original.volume) ? original.volume : 1;
      const draftKey = canonical([ownerEpoch, work.workId, work.selectedVersion]);
      const savedDraft = musicDrafts.get(draftKey);
      const [music, setMusic] = React.useState(() => savedDraft?.music ?? originalMusic);
      const [file, setFile] = React.useState(() => savedDraft?.file);
      const [volume, setVolume] = React.useState(() => savedDraft?.volume ?? originalVolume);
      const [busy, setBusy] = React.useState(false);
      const [uncertain, setUncertain] = React.useState(false);
      const [message, setMessage] = React.useState(null);
      const prepared = React.useRef(null), controller = React.useRef(null), fileInput = React.useRef(null);
      const id = React.useId();
      React.useEffect(() => () => {
        controller.current?.abort();
        if (operation.current === controller.current) operation.current = null;
      }, [operation]);
      const validOriginal = original?.mode === 'none' || (original?.mode === 'selected' &&
        productionText(original.sourceId, 128) && Number.isFinite(original.volume) && original.volume >= 0 && original.volume <= 2);
      const task = work.snapshot?.task;
      const available = typeof prepareWorkMusic === 'function' && productionText(ownerEpoch) && validOriginal && validWorkVersion(work.selectedVersion) &&
        work.sourceSessionAvailable === true && productionText(work.sourceSessionId) &&
        task?.sessionId === work.sourceSessionId && productionText(task?.taskId) &&
        work.progress.actions.some(item => item.action === 'repair' && item.enabled === true);
      const dirty = validOriginal && (file !== undefined || music.mode !== original?.mode ||
        (music.mode === 'selected' && volume !== original?.volume));
      React.useLayoutEffect(() => {
        if (!validOriginal) return;
        if (dirty) musicDrafts.set(draftKey, { music, file, volume });
        else musicDrafts.delete(draftKey);
      }, [musicDrafts, draftKey, validOriginal, dirty, music, file, volume]);
      // Reuse this guard for card controls, the library navigation boundary and unload.
      // Identity loss bypasses the registered guard and clears the old owner view.
      React.useLayoutEffect(() => {
        const guard = (preserveSubtitle = false, preserveRender = false) => {
          if(coverOpen){window.alert("请先保存或关闭封面编辑器。");return false;}
          if (operation.current || busy || uncertain) { window.alert(t('workMusicLeaveBlocked')); return false; }
          if (renderUncertain) {
            if (preserveRender) return true;
            window.alert(t('renderLeaveBlocked')); return false;
          }
          if (subtitleUncertain) {
            if (preserveSubtitle) return true;
            window.alert(t('subtitleLeaveBlocked')); return false;
          }
          return true;
        };
        leaveMusic.current = guard;
        const unload = event => { event.preventDefault(); event.returnValue = ''; };
        if (coverOpen || dirty || busy || uncertain || subtitleDirty || subtitleUncertain || renderUncertain) window.addEventListener('beforeunload', unload);
        return () => {
          if (leaveMusic.current === guard) leaveMusic.current = () => true;
          window.removeEventListener('beforeunload', unload);
        };
      }, [coverOpen, dirty, busy, uncertain, subtitleDirty, subtitleUncertain, renderUncertain, operation, leaveMusic, t]);
      const apply = async () => {
        if (!available || disabled || operation.current || (!dirty && !prepared.current)) return;
        if (!controller.current) controller.current = new AbortController();
        const active = controller.current;
        operation.current = active; setBusy(true); onBusy(true); setMessage(null);
        try {
          if (!prepared.current) prepared.current = await prepareWorkMusic({ workId: work.workId, version: work.selectedVersion,
            sourceSessionId: work.sourceSessionId, ownerEpoch }, music.mode === 'none' ? { mode: 'none' } :
            { mode: 'selected', ...(file ? {} : { sourceId: music.sourceId }), volume }, active.signal, file);
          active.signal.throwIfAborted();
          const response = await prepared.current.submit();
          active.signal.throwIfAborted();
          if (response?.action !== 'repair' || response.result?.work_id !== work.workId ||
              !Number.isSafeInteger(response.result.version) || response.result.version <= work.selectedVersion)
            throw new Error('MUSIC_RESULT_UNCONFIRMED');
          musicDrafts.delete(draftKey);
          onPending(false);
          onChanged(response.result.version);
        } catch (_reason) {
          if (!active.signal.aborted) {
            setUncertain(prepared.current !== null);
            onPending(prepared.current !== null);
            setMessage(t(prepared.current ? 'workMusicUncertain' : 'workMusicFailed') + '：' + presentWorkError(_reason));
          }
        } finally {
          if (operation.current === active) operation.current = null;
          if (!active.signal.aborted) { setBusy(false); onBusy(false); }
        }
      };
      return h('section', { className: 'bsdr-music', 'aria-labelledby': id + '-title', 'aria-busy': busy },
        h('div', { className: 'bsdr-work-scroll' }, children,
        h('h4', { id: id + '-title' }, t('workMusic')),
        h('fieldset', { disabled: coverOpen || disabled || busy || uncertain || !available },
          h('div', { className: 'bsdr-music-row' },
            h('label', { htmlFor: id + '-file' }, t('chooseWorkMusic')),
            h('input', { id: id + '-file', ref: fileInput, type: 'file', accept: 'audio/*', onChange: event => {
              const chosen = event.target.files?.[0];
              if (!chosen) return;
              if (chosen.size <= 0 || !chosen.name.trim() || (chosen.type && !chosen.type.startsWith('audio/'))) {
                event.target.value = ''; setMessage(t('workMusicInvalidFile')); return;
              }
              setFile(chosen); setMusic({ mode: 'selected' }); setMessage(null);
            } })),
          h('div', { className: 'bsdr-music-row' },
            music.mode==='selected' && !file ? h('span', { className: 'bsdr-music-name' }, t('workMusicSet')) : null,
            h('button', { type: 'button', disabled: music.mode === 'none', onClick: () => {
              setFile(undefined); setMusic({ mode: 'none' }); setMessage(null);
              if (fileInput.current) fileInput.current.value = '';
            } }, t('removeWorkMusic'))),
          h('div', { className: 'bsdr-music-volume' }, h('label', { htmlFor: id + '-volume' }, t('workMusicVolume')),
            h('input', { id: id + '-volume', type: 'range', min: 0, max: 2, step: 0.01, disabled: music.mode !== 'selected',
              value: volume, 'aria-valuetext': Math.round(volume * 100) + '%', onChange: event => setVolume(Number(event.target.value)) }),
            h('output', { htmlFor: id + '-volume' }, Math.round(volume * 100) + '%'))),
        !available ? h('p', { role: 'status' }, t(!work.sourceSessionAvailable ? 'workMusicSessionUnavailable' : !validOriginal ? 'workMusicEditingUnavailable' : 'workMusicUnavailable')) : null,
        busy ? h('p', { role: 'status' }, t('workMusicPreparing')) : null,
        message ? h('p', { role: 'alert' }, message) : null,
        h('div', { className: 'bsdr-actions' },
          dirty && !uncertain ? h('button', { type: 'button', disabled: coverOpen || disabled || busy, onClick: () => {
            setMusic(originalMusic); setFile(undefined); setVolume(originalVolume); setMessage(null);
            if (fileInput.current) fileInput.current.value = '';
          } }, t('workMusicDiscard')) : null,
          h('button', { type: 'button', disabled: coverOpen || disabled || busy || !available || (!dirty && !uncertain),
            onClick: () => { void apply(); } }, t(uncertain ? 'continueWorkMusic' : 'applyWorkMusic')))),
        actions ? h('footer', { className: 'bsdr-actions' }, actions) : null);
    }

    Object.assign(zh, { checkRecordedOperation: '核对原操作', checkRecordedHint: '沿用已记录请求核对回执，不发起新制作。', recordedUnavailable: '当前无法核对：请检查记录、会员、返修权限或未保存字幕。', recordedNoReceipt: '原操作尚无完成回执；未重新制作。', recordedUncertain: '原操作结果未确认；可再次核对同一条记录。' });
    Object.assign(en, { checkRecordedOperation: 'Check original operation', checkRecordedHint: 'Check the receipt with the recorded request; do not start a new render.', recordedUnavailable: 'Cannot check now. Review the record, membership, repair permission or unsaved subtitles.', recordedNoReceipt: 'The original operation has no completion receipt; no new render was started.', recordedUncertain: 'Original result is unconfirmed. You can check the same record again.' });

    // Owner O12-A (26 Oct): the card formats no money. A quote card (C keeps the R67 shape until R70) is only checked
    // for its shape, so its model and specification can be shown; its estimate is never displayed.
    function generationQuoteView(card) {
      const estimate = card?.estimate;
      const amountValid = estimate?.basis === 'UNKNOWN'
        ? estimate.minUnits === null && estimate.maxUnits === null
        : estimate?.basis === 'ESTIMATE_ONLY' && ['minUnits', 'maxUnits'].every(key => typeof estimate[key] === 'string' && /^(0|[1-9][0-9]*)$/.test(estimate[key]))
          && BigInt(estimate.minUnits) <= BigInt(estimate.maxUnits);
      if (card?.schemaVersion !== 1 || card.kind !== 'seedance_quote'
        || !productionText(card.jobId) || typeof card.jobVersion !== 'string' || !/^V[1-9][0-9]{0,3}$/.test(card.jobVersion) || !productionText(card.model)
        || !productionText(card.provider?.displayName, 64) || !productionText(card.spec?.resolution) || !productionText(card.spec?.ratio)
        || !(Number.isSafeInteger(card.spec?.durationSeconds) && (card.spec.durationSeconds >= 1 || card.spec.durationSeconds === -1))
        || typeof card.spec?.generateAudio !== 'boolean' || !Array.isArray(card.characters)
        || card.characters.some(row => !productionText(row?.name, 64) || typeof row.usesVoice !== 'boolean')
        || estimate?.currency !== 'CNY' || estimate.scale !== 1000000 || !amountValid
        || !(card.expiresAt === null || typeof card.expiresAt === 'string' && Number.isFinite(Date.parse(card.expiresAt)))
        || card.requiresNativePaidConfirmation !== false
        || card.providerBill !== 'UNKNOWN' || card.memberCharge !== 'UNKNOWN')
        return { state: 'UNKNOWN' };
      return { state: 'CURRENT', expiresAt: card.expiresAt };
    }
    // R69 (UR-12, UR-16; R69-REPORT-CONTRACT §6): no phase waits for a payment confirmation or for rights. A legacy status
    // naming such a phase is unreadable here and shows the fallback; chat C projects legacy rows as CANCELLED.
    const GENERATION_PHASE_TEXT = {
      PREPARING: '准备中', READY: '准备就绪',
      QUEUED: '排队中', SUBMITTING: '正在提交',
      GENERATING: '生成中', DOWNLOADING: '下载中', QC: '质量检查中',
      DELIVERY_PENDING: '作品登记待确认', DELIVERED: '已交付', FAILED: '生成失败', QC_FAILED: '质量检查未通过',
      SUBMISSION_UNCERTAIN: '提交结果未知', COLLECTION_DEADLINE_REACHED: '本地收集期限已到',
      CANCELLED: '已取消', COLLECTION_STOPPED: '已停止本地收集',
    };
    function acceptGenerationStatus(previous, next) {
      if (next?.schemaVersion !== 1 || (typeof next.durableJobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(next.durableJobId)) || !Number.isSafeInteger(next.revision) || next.revision < 1
        || typeof next.phase !== 'string' || !Object.hasOwn(GENERATION_PHASE_TEXT, next.phase)
        || (next.code !== null && (typeof next.code !== 'string' || !/^[A-Z][A-Z0-9_]{0,99}$/.test(next.code)))
        || typeof next.updatedAt !== 'string' || !Number.isFinite(Date.parse(next.updatedAt))
        || !Number.isSafeInteger(next.elapsedMs) || next.elapsedMs < 0
        || (next.queuePosition !== null && (!Number.isSafeInteger(next.queuePosition) || next.queuePosition < 1))
        || typeof next.taskIdKnown !== 'boolean' || typeof next.canCancel !== 'boolean'
        || !['UNKNOWN', 'REJECTED', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(next.providerOutcome)
        || next.providerBill !== 'UNKNOWN' || next.memberCharge !== 'UNKNOWN'
        || (previous && (next.durableJobId !== previous.durableJobId || next.revision <= previous.revision))) return previous;
      return next;
    }
    // Optional usage (tokens) is display-only. Owner O12-A: no amount is computed or shown. Invalid or absent usage
    // never blocks task controls.
    function generationUsageView(status) {
      const empty = { completionTokens: null, totalTokens: null };
      if (!acceptGenerationStatus(null, status)) return empty;
      const usage = status.usage;
      if (!productionObject(usage) || Object.keys(usage).length !== 2 || !Object.hasOwn(usage, 'completionTokens') || !Object.hasOwn(usage, 'totalTokens')
        || !Number.isSafeInteger(usage.completionTokens) || usage.completionTokens < 0
        || !(usage.totalTokens === null || Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= usage.completionTokens)) return empty;
      return { completionTokens: String(usage.completionTokens), totalTokens: usage.totalTokens === null ? null : String(usage.totalTokens) };
    }
    // R69 (C §4.2, D §6): the job's CostJob on the generation status. The card shows its state and, once held, the
    // provider task number, so the member can find it in Volcengine's bill; never an amount.
    function generationCostJob(status) {
      // The status block carries no stepId (C §4.2); the run report adds it. The card checks the same closed shape.
      const job = status?.cost;
      return runCostJobShape(job !== null && typeof job === 'object' && !Object.hasOwn(job, 'stepId') ? { ...job, stepId: 'status' } : job) ? job : null;
    }
    // Owner O12-A: a quote card that still carries an estimate shows the model and specification only, never an amount.
    function GenerationCostCard({ card }) {
      const display = generationQuoteView(card).state === 'CURRENT' ? card : undefined;
      return h('section', { 'aria-label': '生成规格' },
        h('h4', null, '生成规格'),
        h('dl', null,
          h('dt', null, '模型'), h('dd', null, display?.model ?? '未知'),
          h('dt', null, '供应商'), h('dd', null, display?.provider?.displayName ?? '未知'),
          h('dt', null, '规格'), h('dd', null, display?.spec ? display.spec.resolution + ' · ' + (display.spec.ratio === 'adaptive' ? '自适应画幅' : display.spec.ratio) + ' · ' + (display.spec.durationSeconds === -1 ? '自适应时长' : display.spec.durationSeconds + ' 秒') : '未知'),
          h('dt', null, '角色'), h('dd', null, display?.characters.map(row => row.name + (row.usesVoice ? '（有声）' : '（无声）')).join('、') || '未指定')));
    }

    function GenerationReadiness({ value, t }) {
      const labels = { complete: '已填齐', incomplete: '尚未填齐', ready: '本地检查通过', blocked: '本地检查未通过',
        verified: '供应商已验证', unverified: '供应商未验证' };
      return h('section', { 'aria-label': '生成准备状态' }, h('dl', null,
        ['filled', 'local', 'verified'].map(key => {
          const allowed = key === 'filled' ? ['complete', 'incomplete'] : key === 'local' ? ['ready', 'blocked'] : ['verified', 'unverified'];
          const state = value?.state === 'known' ? value.checks?.[key]?.state : undefined;
          return h('div', { key }, h('dt', null, t(key)), h('dd', null, allowed.includes(state) ? labels[state] : 'UNKNOWN'));
        })));
    }

    // This projection extends the existing work card. Host/codec adoption is owned by T5.
    function generationDestinationDiagnostic(failure) {
      if(failure?.code!=='UNTRUSTED_MEDIA_DESTINATION')return '';
      const reason=['LITERAL_NON_PUBLIC','DNS_EMPTY','DNS_NON_PUBLIC','DNS_FAMILY_MISMATCH'].includes(failure.reason)?failure.reason:'UNKNOWN';
      const resource=['video','last_frame'].includes(failure.resourceId)?failure.resourceId:'UNKNOWN';
      return ' · 目标检查：'+reason+' · 资源：'+resource;
    }
    function GenerationWorkProgress({ initial, workId, version, ownerEpoch, readWorks, actions, onStateChange }) {
      const [generation, setGeneration] = React.useState(initial), [error, setError] = React.useState(null), [stopping, setStopping] = React.useState(false);
      const [lastSuccessfulRead,setLastSuccessfulRead]=React.useState(null);
      const current = React.useRef(initial), pending = React.useRef(null);
      const stopped = React.useRef(false), actionOperation = React.useRef(null);
      const lifetime = React.useRef(null);
      const clearQuote = () => {
        if (current.current?.quoteCard) {
          current.current = { status: current.current.status }; setGeneration(current.current);
        }
      };
      const clearUnconfirmed = () => {
        const value = current.current, status = value?.status;
        if (status && (value.quoteCard || Object.hasOwn(status, 'usage') || Object.hasOwn(status, 'usageCost'))) {
          const { usage, usageCost, ...confirmedBase } = status;
          current.current = { status: confirmedBase }; setGeneration(current.current);
        }
      };
      const readCurrent = async signal => {
        const observed = acceptGenerationStatus(null, current.current?.status);
        if (!observed) throw new Error('GENERATION_CONFIRMATION_CHANGED');
        let next;
        if (typeof actions?.read === 'function') {
          next = await actions.read({ workId, version, ownerEpoch, durableJobId: observed.durableJobId, signal });
        } else {
          const result = await readWorks({ action: 'detail', projection:'progress', workId, version }, signal, ownerEpoch, true);
          if (result.action !== 'detail' || result.work?.workId !== workId || result.work.selectedVersion !== version)
            throw new Error('GENERATION_CONFIRMATION_CHANGED');
          next = result.work.generation;
        }
        signal.throwIfAborted();
        if (!acceptGenerationStatus(null, next?.status) || next.status.durableJobId !== observed.durableJobId)
          throw new Error('GENERATION_CONFIRMATION_CHANGED');
        return next;
      };
      const refresh = async (afterPending = false) => {
        if (pending.current) {
          if (!afterPending) return;
          await pending.current.catch(() => {});
        }
        if (!lifetime.current || lifetime.current.signal.aborted) return;
        const signal = lifetime.current.signal;
        const read = readCurrent(signal); pending.current = read;
        try {
          const next = await read; signal.throwIfAborted();
          if (next.status.revision < (current.current?.status?.revision ?? 0)) throw new Error('GENERATION_STATUS_STALE');
          const stateChanged=next.status.phase!==current.current?.status?.phase;
          // Replace the complete view even at the same revision; never merge a previous card.
          current.current = generationQuoteView(next.quoteCard).state === 'CURRENT'
            ? { status: next.status, quoteCard: next.quoteCard } : { status: next.status };
          setGeneration(current.current); setError(null); setLastSuccessfulRead(new Date().toISOString());
          if(stateChanged)onStateChange?.();
        } catch {
          if (!signal.aborted) { clearUnconfirmed(); setError('当前进度暂未确认，请查询原任务。'); }
        } finally { if (pending.current === read) pending.current = null; }
      };
      React.useEffect(() => {
        const control = new AbortController(); lifetime.current = control;
        // One initial read; later reads require the explicit original-task query.
        void refresh();
        return () => { control.abort(); actionOperation.current?.abort(); };
      }, [workId, version, ownerEpoch, readWorks, actions]);
      React.useEffect(() => {
        const signal = actions?.signal;
        if (!signal) return;
        if (signal.aborted) clearUnconfirmed();
        signal.addEventListener('abort', clearUnconfirmed);
        return () => signal.removeEventListener('abort', clearUnconfirmed);
      }, [actions, actions?.signal]);
      const status = acceptGenerationStatus(null, generation?.status);
      if (!status) return h('p', { role: 'status' }, '生成进度 UNKNOWN');
      const usage = generationUsageView(status);
      const job = generationCostJob(status);
      const checkedCancel = typeof actions?.cancel !== 'function' ? undefined : async request => {
        request.signal.throwIfAborted();
        try {
          const fresh = await readCurrent(request.signal);
          request.signal.throwIfAborted();
          const freshStatus = acceptGenerationStatus(null, fresh.status);
          if (!lifetime.current || lifetime.current.signal.aborted || !freshStatus
            || freshStatus.durableJobId !== status.durableJobId
            || freshStatus.revision < Math.max(status.revision, current.current?.status?.revision ?? 0)
            || freshStatus.canCancel !== true)
            throw new Error('GENERATION_CONFIRMATION_CHANGED');
          const result = await actions.cancel({ ...request, workId, version, ownerEpoch, durableJobId: status.durableJobId, statusRevision: freshStatus.revision });
          request.signal.throwIfAborted(); clearQuote(); await refresh(true);
          return result;
        } catch (error) {
          if (lifetime.current && !lifetime.current.signal.aborted) clearQuote();
          if (error?.message === 'DURABLE_STATE_CONFLICT' && !request.signal.aborted) await refresh(true);
          throw error; // Read the original task after a conflict; never repeat cancellation automatically.
        }
      };
      const stop = async event => {
        const action = checkedCancel;
        if (event?.nativeEvent?.isTrusted !== true || !action || !status.canCancel || stopped.current || actionOperation.current) return;
        const control = new AbortController(); actionOperation.current = control; stopped.current = true; setStopping(true);
        try {
          await action({ signal: control.signal, nativeEvent: event.nativeEvent });
          control.signal.throwIfAborted();
        } catch (error) { if (!control.signal.aborted) setError(error?.message === 'DURABLE_STATE_CONFLICT'
          ? '任务状态已变化，已请求刷新；本次不会自动重试停止操作。' : '停止操作结果尚未确认，请查询原任务。'); }
      };
      return h('section', { 'aria-label': '生成进度' },
        h('p', { role: 'status', 'aria-live': 'polite' }, GENERATION_PHASE_TEXT[status.phase] ?? '生成状态 UNKNOWN'),
        h('p', null, '供应商已记录结果：' + ({ SUCCEEDED: '生成成功', REJECTED: '拒绝请求', FAILED: '生成失败', EXPIRED: '任务过期', CANCELLED: '已取消' }[status.providerOutcome] ?? '未知') + '。此处读取原任务的本地记录。'),
        status.providerOutcome === 'SUCCEEDED' && status.phase !== 'DELIVERED'
          ? h('p', null, '供应商生成成功；本地文件收集和正式视频卡交付尚未完成。') : null,
        h('p', null, '已用时：' + Math.floor(status.elapsedMs / 1000) + ' 秒'),
        !['DELIVERED', 'FAILED', 'QC_FAILED', 'CANCELLED', 'COLLECTION_STOPPED'].includes(status.phase)
          ? h('p', null, '退出应用后不会继续收集；重新打开后由系统核对原任务状态。') : null,
        status.phase === 'QUEUED' ? h('p', null, '排队位置：' + (status.queuePosition ?? 'UNKNOWN')) : null,
        // C-9: time in queue, what it waits for, and a visible block reason; no completion promise without evidence.
        status.phase === 'QUEUED' && Number.isSafeInteger(status.lifecycle?.queue?.queuedMs)
          ? h('p', null, '已排队：' + Math.floor(status.lifecycle.queue.queuedMs / 1000) + ' 秒') : null,
        status.phase === 'QUEUED' && status.lifecycle?.queue?.reason === 'CAPACITY_FULL'
          // D7-3 (chat D): the same M as the settings' 生成调度容量 (the dispatcher's own value; SNAPSHOT-CONTRACT §2).
          ? h('p', null, '等待生成容量 ' + (status.lifecycle.queue.active ?? '未知') + ' / ' + (status.lifecycle.queue.capacity ?? '未知')
            + '：生成调度容量已占满，本任务尚未提交给供应商。') : null,
        status.phase === 'QUEUED' && typeof status.lifecycle?.queue?.blocked === 'string'
          ? h('p', { role: 'alert' }, '排队超过 2 分钟仍未提交（' + status.lifecycle.queue.blocked + '）。任务仍保留在原队列，尚未发送给供应商，也未产生供应商任务。') : null,
        // C §4.2 / D §6: the provider task number once held (from the CostJob, else the lifecycle record).
        (job?.providerTaskId || typeof status.lifecycle?.providerTaskId === 'string') && !status.recovery
          ? h('p', null, '任务编号 ' + (job?.providerTaskId ?? status.lifecycle.providerTaskId)) : null,
        job?.status === 'UNKNOWN' ? h('p', { role: 'status' }, '结果待核对') : null,
        ['COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED', 'SUBMISSION_UNCERTAIN'].includes(status.phase)
          ? h('p', null, '已提交或发送结果不明的任务可能继续计费；停止本地等待不代表撤销供应商任务或退款。') : null,
        status.recovery?.reason ? h('section', { 'aria-label':'原任务问题回执' },
          h('p', null, status.recovery.reason==='TWO_FAILURES'?'同一卡点已实际失败两次，自动收集已停止。':
            status.recovery.reason==='OUTCOME_UNKNOWN'?'本地操作结果尚未核实，自动收集已停止。':'原任务恢复条件尚不满足，自动收集已停止。'),
          h('p', null, '原任务 '+status.recovery.localTaskId+' · '+status.recovery.version+' · 供应商任务 '+(status.recovery.providerTaskId??'未知')),
          h('ol',null,...(status.recovery.failures??[]).slice(status.recovery.roundStart).map(f=>h('li',{key:f.ordinal},
            f.at+' · '+f.phase+' · '+f.code+generationDestinationDiagnostic(f)))),
          h('p',null,'原任务、已收集文件和失败记录均保留。核实并修复所列卡点后，可选择“继续原任务收集”开启下一轮；不会重新创建生成任务。当前未确认修复时，无法继续交付。')) : null,
        status.phase === 'DELIVERY_PENDING' && status.code === 'SESSION_NOT_OWNED'
          ? h('p', null, '当前作品信息尚未确认，请查询原任务。') : null,
        // Owner O12-A (26 Oct): no estimate and no cost in any state; usage is in tokens and the bill is Volcengine's.
        h('dl', null,
          h('dt', null, '视频生成用量（token）'), h('dd', null, usage.completionTokens ?? '未知'),
          h('dt', null, '总用量（token）'), h('dd', null, usage.totalTokens ?? '未知')),
        generation.quoteCard && status.phase === 'READY'
          ? h(GenerationCostCard, { card: generation.quoteCard }) : null,
        status.canCancel ? h('button', { type: 'button',
          disabled: stopping || typeof actions?.cancel !== 'function', onClick: event => { void stop(event); } },
          !status.taskIdKnown && ['PREPARING', 'READY', 'QUEUED'].includes(status.phase)
            ? '取消未提交任务' : '停止本地收集') : null,
        h('button', { type: 'button', onClick: () => { void refresh(); } }, '查询原任务'),
        lastSuccessfulRead ? h('small', null, '最近成功读取：' + readableTime(lastSuccessfulRead, key => zh[key] ?? key)) : null,
        error ? h('p', { role: 'status' }, error) : null);
    }

    // R69 / UR-30 (chat D, R69-REPORT-CONTRACT.md v1.1 §4–§5a): the run report card. The Host builds the report
    // (app/agent-host/lib/run-report.mjs); this card checks the same closed shape, derives only the display and sends
    // the actions. Owner O12-A: no amount, estimate, price or balance anywhere on it. UR-12/UR-16: no wording about
    // confirming, approving, limits, budgets, rights or consent. UR-24: a step shows chat A's reason, never a code.
    const RUN_REPORT_SCHEMA = 'huizuo-run-report.v1';
    const RUN_REPORT_ACCOUNT_SCHEMA = 'huizuo-seedance-account-view.v1';
    const RUN_REPORT_KEY = 'baishang-run-report';
    const RUN_REPORT_ID = /^[A-Za-z0-9._:-]{1,200}$/;
    const RUN_REPORT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
    const RUN_STATE_TEXT = Object.freeze({ RUNNING: '进行中', STOPPING: '正在停止', DONE: '已完成', PARTIAL: '部分完成', FAILED: '未完成', STOPPED: '已停止' });
    const RUN_FINAL_STATES = Object.freeze(['DONE', 'PARTIAL', 'FAILED', 'STOPPED']);
    const RUN_STEP_KINDS = Object.freeze(['ingest', 'asr', 'edit', 'generate', 'postprocess', 'publish', 'other']);
    const RUN_STEP_TEXT = Object.freeze({ PENDING: '等待中', RUNNING: '进行中', DONE: '已完成', FAILED: '未完成', SKIPPED: '已跳过', STOPPED: '已停止', UNKNOWN: '结果待核对' });
    const RUN_STEP_REASON_STATES = Object.freeze(['FAILED', 'SKIPPED', 'STOPPED', 'UNKNOWN']);
    const RUN_JOB_TEXT = Object.freeze({ QUEUED: '未提交', SUBMITTED: '生成中', COMPLETED: '已完成', NOT_CHARGED: '未提交成功（未产生费用）', UNKNOWN: '结果待核对' });
    const RUN_PLATFORM_TEXT = Object.freeze({ douyin: '抖音', kuaishou: '快手', wechat_channels: '视频号' });
    const RUN_POST_TEXT = Object.freeze({ PUBLISHING: '发布中', PUBLISHED: '已发布', PUBLISHED_VERIFIED: '已发布', FAILED: '发布未完成', UNKNOWN: '结果待核对' });
    const RUN_NEXT_ACTION_KINDS = Object.freeze(['NONE', 'AUTO', 'CONTINUE', 'REGENERATE', 'OPEN_SETTINGS', 'RECHARGE', 'LOGIN', 'CONTACT_SUPPORT']);
    const RUN_REQUEST_REF_REASONS = Object.freeze(['RESULT_UNCERTAIN', 'SERVICE_BUSY']);
    const RUN_ACCOUNT_TASK_TEXT = Object.freeze({ succeeded: '已完成', failed: '失败', running: '生成中', queued: '排队中', cancelled: '已取消', expired: '已过期' });
    const runExact = (value, required, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).every(key => required.includes(key) || optional.includes(key)) && required.every(key => Object.hasOwn(value, key));
    const runText = (value, max, min = 1) => typeof value === 'string' && value.length >= min && value.length <= max
      && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
    const runId = value => typeof value === 'string' && RUN_REPORT_ID.test(value);
    const runTimeValue = (value, nullable = false) => nullable && value === null
      || typeof value === 'string' && RUN_REPORT_TIME.test(value) && Number.isFinite(Date.parse(value));
    const runInt = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
    const runList = (value, min, max, each) => Array.isArray(value) && value.length >= min && value.length <= max && value.every(each);
    const runHttps = value => typeof value === 'string' && value.length <= 2048 && /^https:\/\/[^\s<>"'`]+$/.test(value);
    function runReasonShape(value) {
      return runExact(value, ['reasonId', 'text', 'nextAction', 'nextActionKind'], ['requestRef'])
        && /^[A-Z][A-Z0-9_]{0,63}$/.test(value.reasonId) && runText(value.text, 1000) && runText(value.nextAction, 500, 0)
        && RUN_NEXT_ACTION_KINDS.includes(value.nextActionKind)
        && (!Object.hasOwn(value, 'requestRef') || RUN_REQUEST_REF_REASONS.includes(value.reasonId) && runId(value.requestRef));
    }
    function runResultShape(value) {
      if (value?.kind === 'work_version') return runExact(value, ['kind', 'workId', 'displayId', 'version', 'title', 'regenerable'])
        && runId(value.workId) && runText(value.displayId, 100) && runInt(value.version, 1) && runText(value.title, 500)
        && typeof value.regenerable === 'boolean';
      return value?.kind === 'post' && runExact(value, ['kind', 'platform', 'state', 'url', 'undo'])
        && Object.hasOwn(RUN_PLATFORM_TEXT, value.platform) && Object.hasOwn(RUN_POST_TEXT, value.state)
        && (value.url === null || runHttps(value.url))
        && runExact(value.undo, ['available', 'release']) && value.undo.available === false && value.undo.release === 'R70';
    }
    function runCostJobShape(value) {
      return runExact(value, ['jobId', 'stepId', 'provider', 'model', 'spec', 'requestRef', 'providerTaskId', 'usage', 'status', 'originalChecked', 'resubmissions'])
        && runId(value.jobId) && runId(value.stepId) && runId(value.provider) && runText(value.model, 200) && runText(value.spec, 200)
        && runId(value.requestRef) && Object.hasOwn(RUN_JOB_TEXT, value.status)
        && (['SUBMITTED', 'COMPLETED'].includes(value.status) ? runId(value.providerTaskId) : value.providerTaskId === null)
        && (value.usage === null || value.status === 'COMPLETED' && runExact(value.usage, ['completionTokens', 'totalTokens'])
          && runInt(value.usage.completionTokens, 0) && runInt(value.usage.totalTokens, 0))
        && typeof value.originalChecked === 'boolean' && runInt(value.resubmissions, 0, 2);
    }
    /** The closed shape of §2–§3 (rules 1, 2, 5–8). The Host also checks the derived fields; the card never derives facts. */
    function runReportShape(value) {
      if (!runExact(value, ['schema_version', 'runId', 'parentRunId', 'revision', 'state', 'startedAt', 'updatedAt', 'finishedAt',
        'request', 'steps', 'cost', 'filled', 'actions']) || value.schema_version !== RUN_REPORT_SCHEMA
        || !runId(value.runId) || !(value.parentRunId === null || runId(value.parentRunId)) || !runInt(value.revision, 1)
        || !Object.hasOwn(RUN_STATE_TEXT, value.state) || !runTimeValue(value.startedAt) || !runTimeValue(value.updatedAt)
        || !runTimeValue(value.finishedAt, true)) return false;
      const request = value.request;
      if (!runExact(request, ['sentence', 'plan']) || !runText(request.sentence, 2000)
        || !runList(request.plan, 1, 64, row => runExact(row, ['stepId', 'kind', 'title']) && runId(row.stepId)
          && RUN_STEP_KINDS.includes(row.kind) && runText(row.title, 500))
        || new Set(request.plan.map(row => row.stepId)).size !== request.plan.length) return false;
      if (!runExact(value.cost, ['jobs', 'total']) || !runList(value.cost.jobs, 0, 32, runCostJobShape)
        || !runExact(value.cost.total, ['jobs', 'openJobs']) || !runInt(value.cost.total.jobs, 0, 32) || !runInt(value.cost.total.openJobs, 0, 32)) return false;
      const jobs = new Map(value.cost.jobs.map(job => [job.jobId, job]));
      if (jobs.size !== value.cost.jobs.length) return false;
      if (!Array.isArray(value.steps) || value.steps.length !== request.plan.length || !value.steps.every((step, index) =>
        runExact(step, ['stepId', 'kind', 'title', 'state', 'startedAt', 'finishedAt', 'autoRetries', 'paidJobIds', 'results', 'reason'])
        && step.stepId === request.plan[index].stepId && step.kind === request.plan[index].kind && step.title === request.plan[index].title
        && Object.hasOwn(RUN_STEP_TEXT, step.state) && runTimeValue(step.startedAt, true) && runTimeValue(step.finishedAt, true)
        && runInt(step.autoRetries, 0, 100)
        && runList(step.paidJobIds, 0, 32, id => jobs.get(id)?.stepId === step.stepId) && new Set(step.paidJobIds).size === step.paidJobIds.length
        && runList(step.results, 0, 16, runResultShape)
        && (RUN_STEP_REASON_STATES.includes(step.state) ? runReasonShape(step.reason) : step.reason === null))) return false;
      if (value.cost.jobs.some(job => !value.steps.some(step => step.stepId === job.stepId && step.paidJobIds.includes(job.jobId)))) return false;
      const filled = value.filled;
      if (!runExact(filled, ['defaults', 'adaptations'])
        || !runList(filled.defaults, 0, 64, row => runExact(row, ['field', 'label', 'value', 'source']) && runId(row.field)
          && runText(row.label, 100) && runText(row.value, 500) && ['SETUP', 'BUILT_IN'].includes(row.source))
        || !runList(filled.adaptations, 0, 64, row => runExact(row, ['field', 'label', 'from', 'to', 'rule', 'why'], ['omitted'])
          && runId(row.field) && runText(row.label, 100) && runText(row.from, 500) && ['UR-15', 'UR-10'].includes(row.rule) && runText(row.why, 500)
          && (Object.hasOwn(row, 'omitted') ? row.omitted === true && row.to === null : runText(row.to, 500)))) return false;
      return runExact(value.actions, ['stop', 'account']) && runExact(value.actions.stop, ['available']) && typeof value.actions.stop.available === 'boolean'
        && runExact(value.actions.account, ['available']) && typeof value.actions.account.available === 'boolean';
    }
    /** §4a: the next revision replaces the shown one only when it passes the closed shape, is the same run and is newer. */
    function runReportView(previousAccepted, next) {
      if (!runReportShape(next)) return previousAccepted ?? null;
      if (previousAccepted && (next.runId !== previousAccepted.runId || next.revision <= previousAccepted.revision)) return previousAccepted;
      return next;
    }
    function runAccountViewShape(value) {
      return runExact(value, ['schema_version', 'readAt', 'window', 'complete', 'tasks', 'billingCentre', 'reason'])
        && value.schema_version === RUN_REPORT_ACCOUNT_SCHEMA && runTimeValue(value.readAt)
        && runExact(value.window, ['from', 'to']) && runTimeValue(value.window.from) && runTimeValue(value.window.to)
        && typeof value.complete === 'boolean'
        && runList(value.tasks, 0, 100, task => runExact(task, ['providerTaskId', 'createdAt', 'status', 'model', 'usage', 'jobId', 'runId'])
          && runId(task.providerTaskId) && runTimeValue(task.createdAt) && runText(task.status, 40) && runText(task.model, 200)
          && (task.usage === null || runExact(task.usage, ['completionTokens', 'totalTokens']) && runInt(task.usage.completionTokens, 0) && runInt(task.usage.totalTokens, 0))
          && (task.jobId === null || runId(task.jobId)) && (task.runId === null || runId(task.runId)))
        && runExact(value.billingCentre, ['label', 'url']) && runText(value.billingCentre.label, 100) && runHttps(value.billingCentre.url)
        && (value.reason === null || runReasonShape(value.reason));
    }
    const runTrusted = event => event?.nativeEvent?.isTrusted === true;
    const runReasonOf = value => runReasonShape(value) ? value : null;
    function runClock(value) {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return '未记录';
      const pad = number => String(number).padStart(2, '0');
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    }
    function runDuration(from, to) {
      const ms = Date.parse(to) - Date.parse(from);
      if (!Number.isFinite(ms) || ms < 0) return null;
      const seconds = Math.round(ms / 1000), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), rest = seconds % 60;
      return hours ? hours + ' 小时 ' + minutes + ' 分' : minutes ? minutes + ' 分 ' + rest + ' 秒' : rest + ' 秒';
    }
    function RunReason({ reason, role }) {
      if (!reason) return null;
      return h('p', { className: 'bsdr-run-reason', role },
        h('span', null, reason.text), h('span', null, reason.nextAction),
        reason.requestRef ? h('span', null, '原请求编号 ' + reason.requestRef) : null);
    }
    function RunAccountView({ view, runId: currentRunId }) {
      return h('div', { className: 'bsdr-run-account', role: 'status' },
        view.reason ? h(RunReason, { reason: view.reason }) : null,
        view.tasks.length ? h('ul', null, view.tasks.map(task => h('li', { key: task.providerTaskId },
          ['任务编号 ' + task.providerTaskId, runClock(task.createdAt), RUN_ACCOUNT_TASK_TEXT[task.status] ?? '其他',
            task.usage ? '用量 ' + task.usage.totalTokens + ' tokens' : null,
            task.runId !== null && task.runId === currentRunId ? '本次运行' : null].filter(Boolean).join(' · '))))
          : view.reason ? null : h('p', null, '最近 7 天没有读到生成任务。'),
        view.complete ? null : h('p', null, '列表可能不完整。'),
        h('p', null, '费用以火山引擎账单为准。'),
        h('a', { href: view.billingCentre.url, target: '_blank', rel: 'noreferrer noopener' }, '打开' + view.billingCentre.label));
    }
    /**
     * RunReportCard({ report, failed, actions: { openCard, regenerate, stop, reload, openRun, account } }).
     * `report` null: loading; `failed` true: unavailable. Every action needs a trusted click and is sent once per click;
     * nothing asks the member a question and nothing is re-sent automatically (§5).
     */
    function RunReportCard({ report, failed = false, actions = {} }) {
      const [regenerations, setRegenerations] = React.useState({});
      const [stopState, setStopState] = React.useState(null);
      const [account, setAccount] = React.useState(null);
      const busy = React.useRef(null);
      if (!busy.current) busy.current = { regenerate: new Set(), stop: false, account: false };
      // A requestId is made once per request; an uncertain answer keeps it, so the member's next click is the same request.
      const requestIds = React.useRef(null);
      if (!requestIds.current) requestIds.current = new Map();
      if (!report) return h('section', { className: 'bsdr-card bsdr-run-report', 'aria-label': '运行报告' },
        failed ? h(React.Fragment, null, h('p', { role: 'status' }, '运行报告暂时无法读取'),
          h('button', { type: 'button', onClick: event => { if (runTrusted(event)) actions.reload?.(); } }, '重新读取'))
          : h('p', { role: 'status' }, '正在读取运行报告…'));
      const final = RUN_FINAL_STATES.includes(report.state);
      const jobs = report.cost?.jobs ?? [], total = report.cost?.total ?? { jobs: jobs.length, openJobs: 0 };
      const requestId = key => { if (!requestIds.current.has(key)) requestIds.current.set(key, actions.requestId?.(key) ?? crypto.randomUUID()); return requestIds.current.get(key); };
      const regenerate = async (event, step, item) => {
        const key = 'regenerate:' + step.stepId + ':' + item.workId + ':' + item.version;
        if (!runTrusted(event) || typeof actions.regenerate !== 'function' || busy.current.regenerate.has(key) || ['started','rejected'].includes(regenerations[key]?.state)) return;
        busy.current.regenerate.add(key);
        setRegenerations(current => ({ ...current, [key]: { state: 'pending' } }));
        try {
          const answer = await actions.regenerate({ runId: report.runId, stepId: step.stepId, workId: item.workId, version: item.version, requestId: requestId(key) });
          if (!runExact(answer, ['runId','requestId','newRunId','state']) || !['ACCEPTED','FAILED'].includes(answer.state) || answer.runId !== report.runId
            || answer.requestId !== requestId(key) || !/^[a-f0-9]{64}$/.test(answer.newRunId) || answer.newRunId === report.runId)
            throw Error('RUN_REPORT_BINDING_INVALID');
          setRegenerations(current => ({ ...current, [key]: { state: answer.state === 'ACCEPTED' ? 'started' : 'rejected', newRunId: answer.newRunId } }));
        } catch (error) {
          const reason = runReasonOf(error?.reason);
          setRegenerations(current => ({ ...current, [key]: { state: 'failed', reason } }));
        } finally { busy.current.regenerate.delete(key); }
      };
      const stop = async event => {
        if (!runTrusted(event) || typeof actions.stop !== 'function' || busy.current.stop || stopState?.state === 'sent') return;
        busy.current.stop = true; setStopState({ state: 'pending' });
        // Stop is idempotent at the Host: a failed send keeps its requestId for the member's next click.
        try {
          const answer = await actions.stop({ runId: report.runId, requestId: requestId('stop') });
          if (!runExact(answer, ['runId','requestId','state','revision']) || answer.runId !== report.runId
            || answer.requestId !== requestId('stop') || !['STOPPING','STOPPED'].includes(answer.state) || !runInt(answer.revision, report.revision))
            throw Error('RUN_REPORT_BINDING_INVALID');
          setStopState({ state: 'sent' });
        }
        catch (error) { setStopState({ state: 'failed', reason: runReasonOf(error?.reason) }); busy.current.stop = false; }
      };
      const readAccount = async event => {
        if (!runTrusted(event) || typeof actions.account !== 'function' || busy.current.account) return;
        busy.current.account = true; setAccount({ state: 'reading' });
        try {
          const view = await actions.account({ runId: report.runId, requestId: crypto.randomUUID() });
          setAccount(runAccountViewShape(view) ? { state: 'shown', view } : { state: 'failed', reason: null });
        } catch (error) { setAccount({ state: 'failed', reason: runReasonOf(error?.reason) }); }
        finally { busy.current.account = false; }
      };
      const stopAvailable = report.state === 'RUNNING' && report.actions?.stop?.available === true;
      const held = jobs.some(job => ['SUBMITTED', 'COMPLETED'].includes(job.status));
      const duration = final && report.finishedAt ? runDuration(report.startedAt, report.finishedAt) : null;
      const filled = report.filled ?? { defaults: [], adaptations: [] };
      return h('section', { className: 'bsdr-card bsdr-run-report', 'aria-label': '运行报告', 'data-run-id': report.runId },
        h('header', null,
          h('h4', null, '运行报告 · ' + RUN_STATE_TEXT[report.state]),
          report.parentRunId ? h('button', { type: 'button', onClick: event => { if (runTrusted(event)) actions.openRun?.({ runId: report.parentRunId }); } }, '查看原运行') : null,
          h('p', null, '开始：' + runClock(report.startedAt) + (duration ? ' · 用时 ' + duration : '')),
          stopAvailable ? h('button', { type: 'button', disabled: stopState?.state === 'pending' || stopState?.state === 'sent',
            onClick: event => { void stop(event); } }, '停止') : null,
          stopState?.state === 'sent' && report.state === 'RUNNING' ? h('p', { role: 'status' }, '正在停止…') : null,
          stopState?.state === 'failed' ? (stopState.reason ? h(RunReason, { reason: stopState.reason, role: 'alert' })
            : h('p', { role: 'alert' }, '停止请求的结果暂时无法确认，可以再点一次「停止」，不会重复操作。')) : null,
          ['STOPPING', 'STOPPED'].includes(report.state) && held
            ? h('p', null, (report.state === 'STOPPED' ? '已停止' : '正在停止') + '；已提交的生成任务无法撤回，费用以火山引擎账单为准') : null),
        h('section', { 'aria-label': '请求' }, h('h5', null, '请求'),
          h('p', { style: { whiteSpace: 'pre-wrap' } }, report.request.sentence),
          h('ol', null, report.request.plan.map(row => h('li', { key: row.stepId, 'data-plan-step': row.stepId }, row.title)))),
        h('section', { 'aria-label': '每一步' }, h('h5', null, '每一步'),
          h('ol', null, report.steps.map(step => h('li', { key: step.stepId, 'data-step': step.stepId },
            h('p', null, h('strong', null, step.title), ' · ' + RUN_STEP_TEXT[step.state]),
            step.autoRetries > 0 ? h('p', null, '已自动重试 ' + step.autoRetries + ' 次') : null,
            step.results.map((item, index) => {
              if (item.kind === 'post') return h('div', { key: 'post:' + index, className: 'bsdr-run-result' },
                h('span', null, RUN_PLATFORM_TEXT[item.platform] + ' · ' + RUN_POST_TEXT[item.state]),
                item.url ? h('a', { href: item.url, target: '_blank', rel: 'noreferrer noopener' }, '查看发布') : null,
                h('span', { 'data-slot': 'post-undo' }));
              const key = 'regenerate:' + step.stepId + ':' + item.workId + ':' + item.version, state = regenerations[key];
              return h('div', { key: item.workId + ':' + item.version, className: 'bsdr-run-result' },
                h('span', null, item.displayId + ' · V' + item.version + ' · ' + item.title),
                h('button', { type: 'button', onClick: event => { if (runTrusted(event)) actions.openCard?.({ workId: item.workId, version: item.version }); } }, '打开卡片'),
                item.regenerable && final ? h('button', { type: 'button', disabled: ['pending','started','rejected'].includes(state?.state),
                  onClick: event => { void regenerate(event, step, item); } }, '重新生成') : null,
                state?.state === 'started' ? h('p', { role: 'status' }, '已开始重新生成') : null,
                state?.newRunId ? h('button', { type: 'button',
                  onClick: event => { if (runTrusted(event)) actions.openRun?.({ runId: state.newRunId }); } }, '查看新的运行') : null,
                state?.state === 'rejected' ? h('p', { role: 'alert' }, '重新生成未能启动，请查看新的运行记录。') : null,
                state?.state === 'failed' ? (state.reason ? h(RunReason, { reason: state.reason, role: 'alert' })
                  : h('p', { role: 'alert' }, '重新生成的结果暂时无法确认；再点「重新生成」会沿用同一个请求，不会重复生成。')) : null);
            }),
            RUN_STEP_REASON_STATES.includes(step.state) ? h(RunReason, { reason: step.reason }) : null)))),
        h('section', { 'aria-label': '付费生成' }, h('h5', null, '付费生成'),
          jobs.length ? h('ul', null, jobs.map(job => h('li', { key: job.jobId },
            [job.model, job.spec, RUN_JOB_TEXT[job.status], job.providerTaskId ? '任务编号 ' + job.providerTaskId : null,
              job.resubmissions > 0 ? '核对原任务后重新提交 ' + job.resubmissions + ' 次' : null].filter(Boolean).join(' · ')))) : null,
          h('p', null, total.jobs === 0 ? '本次没有付费项目'
            : '本次有 ' + total.jobs + ' 项付费生成' + (total.openJobs > 0 ? '，其中 ' + total.openJobs + ' 项结果待核对' : '')),
          report.actions?.account?.available === true ? h('button', { type: 'button', disabled: account?.state === 'reading',
            onClick: event => { void readAccount(event); } }, '查看费用/账户') : null,
          account?.state === 'reading' ? h('p', { role: 'status' }, '正在读取最近的生成任务…') : null,
          account?.state === 'failed' ? (account.reason ? h(RunReason, { reason: account.reason, role: 'alert' })
            : h('p', { role: 'alert' }, '最近的生成任务暂时无法读取。')) : null,
          account?.state === 'shown' ? h(RunAccountView, { view: account.view, runId: report.runId }) : null),
        filled.defaults.length || filled.adaptations.length ? h('section', { 'aria-label': '自动补全与调整' }, h('h5', null, '自动补全与调整'),
          h('ul', null,
            filled.defaults.map(row => h('li', { key: 'default:' + row.field },
              (row.source === 'SETUP' ? '使用设置中的默认值：' : '使用内置默认值：') + row.label + ' ' + row.value)),
            filled.adaptations.map(row => h('li', { key: 'adaptation:' + row.field },
              row.omitted ? row.label + '：' + row.from + ' 未使用（' + row.why + '）'
                : row.label + '：' + row.from + ' → ' + row.to + '（' + row.why + '）'))))
          : null);
    }
    // A native tool result may also contain images. Only its single explicit JSON reference is accepted.
    function runReportRefFromEvent(event) {
      const data = event?.data, message = data?.message, block = message?.content?.[0];
      if (event?.type !== 'tool/result' || !runInt(event.seq, 0) || !runInt(data?.turn, 0)
        || message?.source?.kind !== 'tool' || !runId(message.source.callId) || data.error !== undefined
        || message.isError === true || block?.isError === true) return null;
      const content = message.role === 'tool' && message.toolCallId === message.source.callId ? message.content
        : message.role === 'user' && block?.type === 'tool-result' && block.toolCallId === message.source.callId ? block.content : null;
      if (!Array.isArray(content) || content.length > 64) return null;
      const candidates = content.filter(row => row?.type === 'text' && typeof row.text === 'string' && row.text.includes('"runReport"'));
      if (candidates.length !== 1 || candidates[0].text.length > 200_000) return null;
      let value; try { value = JSON.parse(candidates[0].text); } catch { return null; }
      return runExact(value?.runReport, ['runId']) && runId(value.runReport.runId)
        ? { seq: event.seq, turn: data.turn, runId: value.runReport.runId } : null;
    }
    const runReportDefinition = {
      kind: RUN_REPORT_KEY, target: 'chat',
      match: event => {
        if (!runInt(event.data?.turn, 0)) return null;
        if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' };
        if (event.type === 'turn/end') return { id: String(event.data.turn), role: 'end' };
        return runReportRefFromEvent(event) ? { id: String(event.data.turn), role: 'update' } : null;
      },
      start: (_context, match) => ({ turn: match.event.data.turn, seq: match.event.seq, ended: false, runs: [] }),
      update: ({ state }, { event }) => {
        if (event.type === 'turn/end' && event.data?.turn === state.turn) return { ...state, ended: true };
        const ref = runReportRefFromEvent(event);
        if (!ref || ref.turn !== state.turn || state.runs.some(row => row.runId === ref.runId) || state.runs.length >= 16) return state;
        return { ...state, runs: [...state.runs, { runId: ref.runId, seq: ref.seq }] };
      },
      buildViewNode: context => !context.state ? null : {
        key: context.key, kind: 'run-report-live', id: context.id, target: 'chat',
        anchorSeq: context.state.seq + 0.1, location: context.start?.location ?? { kind: 'unresolved' },
        visibility: context.state.ended ? 'hidden' : 'visible', data: { turn: context.state.turn },
      },
      buildLocationData: ({ state }, scope) => scope === 'turn'
        ? { kind: 'turn', turn: state.turn, key: RUN_REPORT_KEY, value: { turn: state.turn, runs: state.runs } } : null,
    };
    const RUN_REPORT_UNAVAILABLE_MS = 5000;
    // Subscribe before the initial read; one in-flight read coalesces committed revisions, including terminal ones.
    function RunReportLive({ runId: id, turn, runReports, openWork, onOpenRun }) {
      const [shown, setShown] = React.useState(null), [failed, setFailed] = React.useState(false), [attempt, setAttempt] = React.useState(0);
      const accepted = React.useRef(null);
      const selector = id === undefined ? { turn } : { runId: id }, key = id ?? 'turn:' + turn;
      const current = accepted.current?.api === runReports && accepted.current.key === key;
      const rows = current && shown?.scope === accepted.current ? shown.rows : [];
      React.useEffect(() => {
        const control = new AbortController();
        const scope = { api: runReports, key, rows: new Map() };
        accepted.current = scope; setShown({ scope, rows: [] }); setFailed(false);
        let reading = false, dirty = false;
        const notified = new Map();
        const read = async () => {
          if (control.signal.aborted || typeof runReports?.read !== 'function') return;
          if (reading) { dirty = true; return; }
          reading = true;
          do {
            dirty = false;
            const flight = new AbortController();
            let timeout;
            const cancel = () => { clearTimeout(timeout); flight.abort(control.signal.reason); };
            control.signal.addEventListener('abort', cancel, { once: true });
            timeout = setTimeout(() => {
              if (!scope.rows.size) setFailed(true);
              flight.abort(new Error('RUN_REPORT_READ_TIMEOUT'));
            }, RUN_REPORT_UNAVAILABLE_MS);
            try {
              const value = await runReports.read(selector, flight.signal);
              if (control.signal.aborted || flight.signal.aborted || accepted.current !== scope) return;
              const next = Array.isArray(value) ? value : value ? [value] : [];
              if (next.length > 16) throw new Error('RUN_REPORT_BINDING_INVALID');
              for (const row of next) {
                if (id !== undefined && row?.runId !== id) continue;
                const view = runReportView(scope.rows.get(row?.runId), row);
                if (view && (scope.rows.has(view.runId) || scope.rows.size < 16)) scope.rows.set(view.runId, view);
              }
              setShown({ scope, rows: [...scope.rows.values()] }); setFailed(false);
            } catch { if (!control.signal.aborted && !scope.rows.size) setFailed(true); }
            finally { clearTimeout(timeout); control.signal.removeEventListener('abort', cancel); flight.abort(); }
          } while (dirty && !control.signal.aborted);
          reading = false;
        };
        const off = runReports?.subscribe?.(event => {
          if (!runId(event?.runId) || !runInt(event.revision, 1) || (id !== undefined && event.runId !== id)) return;
          if (event.revision <= Math.max(scope.rows.get(event.runId)?.revision ?? 0, notified.get(event.runId) ?? 0)) return;
          notified.set(event.runId, event.revision); void read();
        });
        void read();
        return () => { control.abort(); off?.(); };
      }, [id, turn, runReports, attempt]);
      const card = report => h(RunReportCard, { key: report?.runId ?? key, report, failed: failed && !report, actions: {
        reload: () => { setFailed(false); setAttempt(value => value + 1); },
        requestId: action => runReports.requestId?.((report?.runId ?? key) + ':' + action),
        openCard: target => openWork?.(target.workId, target.version),
        openRun: target => onOpenRun?.(target.runId),
        stop: request => runReports.stop(request),
        regenerate: request => runReports.regenerate(request),
        account: request => runReports.account(request),
      } });
      return id === undefined ? h(React.Fragment, null, rows.map(card)) : card(rows[0] ?? null);
    }
    /** Both live native nodes and settled tails use the exact Host origin turn, never "latest". */
    function RunReportSlot(props) {
      const owner = props.useMemberAccess(value => value);
      const [selection, selectRun] = React.useState(null);
      const [, refresh] = React.useState(0);
      React.useEffect(() => props.subscribeRunReportScope?.(() => refresh(value => value + 1)), [props.subscribeRunReportScope]);
      const data = props.node?.data ?? props.turn?.data?.get?.(RUN_REPORT_KEY);
      const turn = data?.turn;
      const api = owner?.allowed && runInt(turn, 0) ? props.getRunReports?.(props.sessionId, owner) : null;
      if (!api) return null;
      const scope = api.scopeKey + ':' + turn, selected = selection?.scope === scope ? selection.runId : undefined;
      return h(RunReportLive, { key: scope + ':' + (selected ?? 'turn'), ...(selected ? { runId: selected } : { turn }),
        runReports: api, openWork: props.openList, onOpenRun: runId => { if (/^[a-f0-9]{64}$/.test(runId)) selectRun({ scope, runId }); } });
    }

    function WorkVideo({playerRef,...props}){
      const trace=React.useMemo(()=>({id:crypto.randomUUID(),started:performance.now()}),[props.src]);
      const handlers={};
      for(const [name,event]of Object.entries({onLoadedMetadata:'metadata',onCanPlay:'canplay',onPlaying:'playing',onSeeking:'seeking',onSeeked:'seeked',onStalled:'stalled',onError:'error'}))
        handlers[name]=value=>{
          console.info('[HUIZUO_VIDEO_PLAYER]',JSON.stringify({schemaVersion:1,correlationId:trace.id,event,elapsedMs:performance.now()-trace.started,
            readyState:value.currentTarget.readyState,networkState:value.currentTarget.networkState}));
          props[name]?.(value);
        };
      return h('video',{...props,...handlers,ref:playerRef,src:props.src+(props.src.includes('?')?'&':'?')+'trace='+trace.id});
    }
    // D7-VC (chat D, FOLLOWUP-D-7 D7-1, SR-03 / D2): the post-process (subtitles + cover) is its own line under the
    // playable source video, from chat C's huizuo-postprocess-status.v1 (SNAPSHOT-CONTRACT §3). Its failure never
    // turns the delivered paid video into a failure, and its one action re-runs only the post-process.
    const POSTPROCESS_STATES = Object.freeze(['SOURCE_DELIVERED', 'POSTPROCESSING', 'POSTPROCESSED', 'POSTPROCESS_FAILED', 'POSTPROCESS_SKIPPED']);
    function postprocessView(value, durableJobId) {
      if(productionObject(durableJobId)) {
        const work=durableJobId;
        if(!productionObject(value)||Object.keys(value).sort().join(',')!=='code,durableJobId,operationId,resultVersion,retryAvailable,sourceVersion,state,workId'
          ||value.workId!==work.workId||!validWorkVersion(value.sourceVersion)||value.sourceVersion!==work.selectedVersion
          ||!productionText(value.operationId)||!(value.durableJobId===null||productionText(value.durableJobId))
          ||!['FAILED','WAITING_SELECTION','RUNNING','UNKNOWN','COMPLETED'].includes(value.state)
          ||!(value.code===null||typeof value.code==='string'&&/^[A-Z][A-Z0-9_:-]{0,99}$/.test(value.code))
          ||typeof value.retryAvailable!=='boolean'||(value.state==='COMPLETED')!==(value.resultVersion!==null)
          ||value.resultVersion!==null&&(!validWorkVersion(value.resultVersion)||value.resultVersion<=value.sourceVersion))return null;
        return {workId:value.workId,state:value.state,sourceVersion:'V'+value.sourceVersion,sourceNumber:value.sourceVersion,
          version:value.resultVersion===null?null:'V'+value.resultVersion,resultNumber:value.resultVersion,
          code:value.code,canRetry:false};
      }
      const versionText = item => typeof item === 'string' && /^V[1-9][0-9]{0,3}$/.test(item);
      if (!productionObject(value) || Object.keys(value).sort().join(',') !== 'attempt,canRetry,durableJobId,error,operationId,schemaVersion,sourceVersion,state,version'
        || value.schemaVersion !== 1 || (durableJobId !== undefined && value.durableJobId !== durableJobId)
        || typeof value.durableJobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value.durableJobId)
        || !POSTPROCESS_STATES.includes(value.state) || !versionText(value.sourceVersion) || !(value.version === null || versionText(value.version))
        || !Number.isSafeInteger(value.attempt) || value.attempt < 0 || typeof value.canRetry !== 'boolean'
        || !(value.error === null || productionObject(value.error) && Object.keys(value.error).length === 1 && /^[A-Z][A-Z0-9_]{0,99}$/.test(value.error.code ?? ''))
        || (value.state === 'POSTPROCESSED') !== (value.version !== null) || (value.state === 'POSTPROCESS_FAILED') !== (value.error !== null)
        || (value.canRetry && value.state !== 'POSTPROCESS_FAILED')
        || (value.version !== null && Number(value.version.slice(1)) <= Number(value.sourceVersion.slice(1)))) return null;
      return { durableJobId: value.durableJobId, state: value.state, sourceVersion: value.sourceVersion, version: value.version,
        sourceNumber: Number(value.sourceVersion.slice(1)), resultNumber: value.version === null ? null : Number(value.version.slice(1)),
        attempt: value.attempt, code: value.error?.code ?? null, canRetry: value.canRetry };
    }
    function postprocessText(view) {
      const source = view.sourceVersion;
      return view.state === 'WAITING_SELECTION' ? '源视频 '+source+' 已保留；字幕封面等待原任务选段审查。'
        : ['RUNNING','UNKNOWN'].includes(view.state) ? '源视频 '+source+' 已保留；字幕封面处理结果待核验，请核对原任务。'
        : view.state === 'COMPLETED' ? '字幕封面已登记：'+view.version+'（源视频 '+source+' 保留在历史版本中）。'
        : view.state === 'SOURCE_DELIVERED' ? '源视频 ' + source + ' 已可播放；字幕和封面还没有开始制作。'
        : view.state === 'POSTPROCESSING' ? '源视频 ' + source + ' 已可播放。正在制作字幕封面…'
        : view.state === 'POSTPROCESSED' ? '字幕封面已完成：' + view.version + '（' + source + ' 保留在历史版本中）。'
        : view.state === 'POSTPROCESS_SKIPPED' ? '源视频 ' + source + ' 已可播放。本任务没有开启字幕和封面（在「短剧角色」的生成设置中）。'
        : '源视频 ' + source + ' 可以正常播放；字幕封面制作失败。已生成的视频仍保留；费用以原任务账单为准。';
    }
    function PostprocessLine({ value, disabled, onShowVersion }) {
      if(!value)return null;
      return h('section',{className:'bsdr-postprocess','aria-label':'字幕封面'},
        h('p',{'aria-live':'polite'},postprocessText(value)),
        ['POSTPROCESSED','COMPLETED'].includes(value.state)&&onShowVersion?h('button',{type:'button',disabled,onClick:()=>onShowVersion(value.resultNumber)},'查看 '+value.version):null,
        ['POSTPROCESS_FAILED','FAILED','WAITING_SELECTION','RUNNING','UNKNOWN'].includes(value.state)?h('p',null,'请在“原任务核对与恢复”中先核对原操作；是否可恢复以当前结果为准。'):null);
    }

    // A paid generation whose source video was delivered is never shown as PRODUCTION_FAILED: on build ≤ 80 a
    // post-process failure was recorded that way (host_generation_delivery with an error and the source video kept).
    const PAID_SOURCE_TOOLS = Object.freeze(['host_generation_delivery', 'host_generation_postprocess']);
    function deliveredSourceRecord(record) {
      const production = record?.production;
      return record?.status === 'PRODUCTION_FAILED' && PAID_SOURCE_TOOLS.includes(production?.tool) && productionSha(production?.video_sha256)
        && Array.isArray(record.files) && record.files.some(file => file?.kind === 'video' && file.sha256 === production.video_sha256);
    }
    function recordText(record) {
      if (!deliveredSourceRecord(record)) return PRODUCTION_TEXT[record?.status];
      return ['视频已生成，可以播放。', '字幕和封面没有制作成功；已生成的视频仍保留；费用以原任务账单为准。'];
    }

    // D7-VC (chat D, FOLLOWUP-D-7 D7-2, SR-04, owner decision D1): one work's 生成方案 / 台词与分镜 / 视频模型,
    // edited only here. It reads and saves the work's own plan record (works readPlan / savePlan, revisioned).
    // Saving never generates, never charges and never changes a version: it is what this work's next generation uses.
    const PLAN_VOICES = Object.freeze(['video', 'doubao', 'none']);
    const PLAN_SOURCES = Object.freeze(['video-card', 'version-snapshot', 'none']);
    const PLAN_READINESS = Object.freeze({ complete: '已填齐', incomplete: '尚未填齐', ready: '本地检查通过', blocked: '本地检查未通过' });
    const planCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_:.-]{0,159}$/.test(value);
    function workPlanView(value, workId) {
      if (!productionObject(value) || value.workId !== workId || !PLAN_SOURCES.includes(value.source)
        || !Number.isSafeInteger(value.revision) || value.revision < 0 || (value.source === 'video-card') !== (value.revision > 0)
        || !(value.plan === null || productionObject(value.plan)) || (value.source === 'none') !== (value.plan === null)
        || !(value.baseVersion === null || validWorkVersion(value.baseVersion))) return null;
      const inspection = productionObject(value.inspection) ? value.inspection : null;
      const known = inspection?.state === 'known';
      const strings = list => Array.isArray(list) ? list.filter(item => productionText(item, 64)) : [];
      const options = known && Array.isArray(inspection.providerOptions) ? inspection.providerOptions.filter(option => productionObject(option)
        && ['configId', 'revision', 'label', 'model'].every(key => productionText(option[key])) && typeof option.configured === 'boolean') : [];
      const c = known && productionObject(inspection.capabilities) ? inspection.capabilities : {};
      const seconds = item => typeof item === 'number' && Number.isFinite(item) && item > 0 && item <= 600 ? item : null;
      const check = entry => productionObject(entry) && Object.hasOwn(PLAN_READINESS, entry.state) && Array.isArray(entry.reasons)
        ? { state: entry.state, reasons: entry.reasons.filter(planCode) } : null;
      // D8 (owner decisions 19 Oct): an unsubmitted generate version this plan can still replace, and the default plan
      // for a work with no recorded plan.
      const pending = productionObject(value.pending) && validWorkVersion(value.pending.version) && typeof value.pending.stale === 'boolean'
        ? { version: value.pending.version, stale: value.pending.stale, guarded: value.pending.guarded === true } : null;
      const initialPlan = value.plan === null && productionObject(value.initialPlan) ? value.initialPlan : null;
      return { workId, source: value.source, revision: value.revision, baseVersion: value.baseVersion, pending, initialPlan,
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null, plan: value.plan, changed: value.changed === true,
        inspection: known ? { options, ratios: strings(c.ratios), resolutions: strings(c.resolutions), voices: strings(c.voices).filter(v => PLAN_VOICES.includes(v)),
          minSeconds: seconds(c.minDurationSeconds), maxSeconds: seconds(c.maxDurationSeconds), autoDuration: c.autoDuration === true,
          filled: check(inspection.readiness?.filled), local: check(inspection.readiness?.local) }
          : { unavailable: planCode(inspection?.reason) ? inspection.reason : 'PLAN_INSPECTION_UNAVAILABLE' } };
    }
    const planKey = provider => provider ? provider.configId + '\u0000' + provider.revision : '';
    const planChoices = (values, current) => [...new Set([...(current === undefined || current === null ? [] : [current]), ...values])];
    const planShotValid = shot => typeof shot.text === 'string' && shot.text.length <= 10000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(shot.text)
      && (shot.durationSeconds === null || Number.isFinite(shot.durationSeconds) && shot.durationSeconds > 0 && shot.durationSeconds <= 600);
    const planDraftValid = plan => productionObject(plan) && plan.shots.every(planShotValid)
      && (plan.duration.mode === 'auto' || Number.isFinite(plan.duration.seconds) && plan.duration.seconds > 0);
    const planErrorCode = reason => {
      const raw = reason?.videoSettingsError?.code ?? reason?.message;
      return typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,63}(?::[A-Za-z0-9_.[\]]{1,120})?$/.test(raw) ? raw : null;
    };
    function workPlanErrorText(reason) {
      const code = planErrorCode(reason) ?? 'PLAN_UNAVAILABLE';
      if (code === 'PLAN_CONFLICT') return '这个方案刚在别处保存过。正在核对最新方案；你的未保存修改保留，核对后可再次明确保存。（CODE：PLAN_CONFLICT）';
      if (code.startsWith('PLAN_INVALID:')) return '方案有一项不符合要求：' + code.slice('PLAN_INVALID:'.length) + '。请修改后再保存。（CODE：PLAN_INVALID）';
      if (code === 'PLAN_NOT_APPLICABLE') return '这个作品不是视频生成作品，没有生成方案。（CODE：PLAN_NOT_APPLICABLE）';
      if (code === 'PLAN_READ_TIMEOUT') return '读取生成方案超时，请重试。（CODE：PLAN_READ_TIMEOUT）';
      return presentWorkError(Object.assign(new Error(code), { videoSettingsError: { code } }));
    }
    // The member's default model (模型与凭据), the same public read the settings page uses; never a credential value.
    async function defaultVideoProvider(signal) {
      if (typeof fetch !== 'function') return null;
      const response = await fetch('/api/baishang/video-providers', { credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      const config = await response.json();
      const text = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
      const profile = response.ok && productionObject(config) && config.ok === true && Array.isArray(config.providers)
        ? config.providers.find(item => productionObject(item) && item.id === config.defaultConfigId) : null;
      return productionObject(profile) && profile.kind === 'volcengine-ark' && productionObject(profile.credential) && profile.credential.configured === true
        && text(profile.id) && text(profile.revision) && text(profile.model) && (profile.endpointId == null || text(profile.endpointId))
        ? { configId: profile.id, revision: profile.revision, model: profile.model, endpointId: profile.endpointId ?? null } : null;
    }
    function WorkPlanEditor({ t, workId, ownerEpoch, readWorks, onSaved }) {
      const [view, setView] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [message, setMessage] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [reload, setReload] = React.useState(0);
      const operation = React.useRef(null);
      const retainedDraft = React.useRef(null);
      const id = React.useId();
      React.useEffect(() => () => { operation.current?.abort(); operation.current = null; }, [workId, ownerEpoch]);
      React.useEffect(() => {
        const controller = new AbortController();
        setError(null); setView(null);
        const read = boundedRead(controller.signal, DETAIL_READ_TIMEOUT_MS, 'PLAN_READ_TIMEOUT');
        read.run(readWorks({ action: 'readPlan', workId }, read.signal)).then(response => {
          if (controller.signal.aborted) return;
          const next = response?.action === 'readPlan' ? workPlanView(response.result, workId) : null;
          if (!next) throw new Error('PLAN_RESULT_UNCONFIRMED');
          setView(next);
          const retained = retainedDraft.current;
          setDraft(retained?.workId === workId && retained.ownerEpoch === ownerEpoch ? retained.plan
            : next.plan === null ? null : JSON.parse(JSON.stringify(next.plan)));
          retainedDraft.current = null;
        }).catch(reason => { if (!controller.signal.aborted) { setView(null); setError(workPlanErrorText(reason)); } });
        return () => controller.abort();
      }, [workId, ownerEpoch, readWorks, reload]);
      if (error && !view) return h('section', { className: 'bsdr-plan', role: 'alert' }, h('p', null, error),
        h('button', { type: 'button', onClick: () => setReload(value => value + 1) }, t('retryRead')));
      if (!view) return h('p', { role: 'status' }, '正在读取生成方案…');
      const sourceText = view.source === 'video-card'
        ? '本作品的生成方案：已在视频卡片中修改 ' + view.revision + ' 次' + (view.updatedAt ? '（最近保存 ' + readableTime(view.updatedAt, t) + '）' : '') + '。'
        : view.source === 'version-snapshot' ? '来自 V' + view.baseVersion + ' 生成时实际使用的方案；还没有在视频卡片中修改过。'
          : '未记录生成方案。';
      if (!draft) return h('section', { className: 'bsdr-plan', 'aria-label': '生成方案' }, h('p', null, sourceText),
        view.initialPlan ? h(React.Fragment, null,
          h('button', { type: 'button', disabled: busy, onClick: () => {
            if (busy || operation.current) return;
            const controller = new AbortController(); operation.current = controller; setBusy(true);
            const start = provider => { if (operation.current !== controller || controller.signal.aborted) return; operation.current = null; setBusy(false);
              setDraft({ ...JSON.parse(JSON.stringify(view.initialPlan)), ...(provider ? { provider } : {}) });
              if (!provider) setMessage({ error: false, text: '没有读到「模型与凭据」中可用的默认模型；请在下面选择视频模型，或先去「模型与凭据」配置。' }); };
            void defaultVideoProvider(controller.signal).then(start, () => start(null));
          } }, '从默认方案开始')) : null);
      const plan = draft, inspection = view.inspection;
      const dirty = canonical(plan) !== canonical(view.plan);
      const valid = planDraftValid(plan);
      const patch = change => { setMessage(null); setDraft(current => ({ ...current, ...change })); };
      const patchShot = (index, change) => patch({ shots: plan.shots.map((shot, at) => at === index ? { ...shot, ...change } : shot) });
      const roleIds = plan.roles.map(role => role.roleId);
      const save = async event => {
        if (event?.nativeEvent?.isTrusted !== true || busy || operation.current || !dirty || !valid) return;
        const controller = new AbortController(); operation.current = controller;
        setBusy(true); setMessage(null);
        try {
          const response = await readWorks({ action: 'savePlan', workId, expectedRevision: view.revision, plan: JSON.parse(JSON.stringify(plan)) },
            controller.signal, ownerEpoch);
          if (controller.signal.aborted) return;
          const next = response?.action === 'savePlan' ? workPlanView(response.result, workId) : null;
          if (!next || next.source !== 'video-card' || next.revision < view.revision || canonical(next.plan) !== canonical(plan))
            throw new Error('PLAN_RESULT_UNCONFIRMED');
          setView(next); setDraft(JSON.parse(JSON.stringify(next.plan)));
          setMessage({ error: false, text: !next.changed ? '方案没有变化，无需保存。'
            : '已保存为本作品的生成方案（第 ' + next.revision + ' 次修改）。本次保存只更新方案，不触发生成；原任务费用以账单为准。'
              + (next.pending?.stale ? (next.pending.guarded
                ? 'V' + next.pending.version + ' 原来的准备不会再提交；在原对话中说「按新方案生成」，会按这个方案重新准备并重新报价。'
                : 'V' + next.pending.version + ' 已有的准备不受这次修改影响；这个方案用于本作品之后的生成。') : '') });
          onSaved?.(next);
        } catch (reason) {
          if (controller.signal.aborted) return;
          const code = planErrorCode(reason);
          setMessage({ error: true, text: workPlanErrorText(reason) });
          // A failed acknowledgement permits a readback only. Keep local text while refreshing the CAS revision.
          retainedDraft.current = { workId, ownerEpoch, plan: JSON.parse(JSON.stringify(plan)) };
          setReload(value => value + 1);
        } finally { if (operation.current === controller) { operation.current = null; setBusy(false); } }
      };
      const field = (label, control) => h('label', { className: 'bsdr-plan-field' }, h('span', null, label), control);
      const select = (value, values, onChange, labels = {}, disabled = false) => h('select', { value, disabled: busy || disabled,
        onChange: event => onChange(event.target.value) }, values.map(item => h('option', { key: item, value: item }, labels[item] ?? item)));
      const options = inspection.options ?? [];
      const providerValues = planChoices(options.filter(option => option.configured).map(planKey), plan.provider ? planKey(plan.provider) : '');
      const providerLabels = Object.fromEntries([['', '未选择模型'], ...options.map(option => [planKey(option), option.label + (option.configured ? '' : '（未配置）')]),
        ...(plan.provider && !options.some(option => planKey(option) === planKey(plan.provider)) ? [[planKey(plan.provider), plan.provider.model + '（当前方案，模型配置中未找到）']] : [])]);
      const voiceLabels = { video: '视频模型配音', doubao: '豆包语音', none: '无配音' };
      const readiness = [inspection.filled, inspection.local].filter(Boolean);
      return h('section', { className: 'bsdr-plan', 'aria-label': '生成方案', 'aria-busy': busy },
        h('p', null, sourceText),
        // D8 (owner decision 19 Oct): the plan can still change before the first paid confirmation.
        // Review fix: "will not be submitted" only while the Host has a registered pre-submit check (pending.guarded),
        // and only for versions the Host sees before the paid step (no execution binding yet).
        view.pending && !view.pending.stale ? h('p', { className: 'bsdr-plan-pending' }, view.pending.guarded
          ? 'V' + view.pending.version + ' 还没有提交生成。在这里保存修改后，V' + view.pending.version + ' 原来的准备不会再提交，会按新方案重新准备。原任务费用以账单为准。'
          : 'V' + view.pending.version + ' 还没有提交生成。这里保存的修改用于本作品之后的生成；V' + view.pending.version + ' 已有的准备不受影响。') : null,
        view.pending?.stale ? h('p', { className: 'bsdr-plan-pending', role: 'status' }, view.pending.guarded
          ? 'V' + view.pending.version + ' 的原准备早于方案修改，不会再提交；原任务费用以账单为准。在原对话中说「按新方案生成」，会按当前方案重新准备。'
          : 'V' + view.pending.version + ' 的原准备早于方案修改，不受这次修改影响；当前方案用于本作品之后的生成。') : null,
        inspection.unavailable ? h('p', { role: 'status' }, '暂时无法读取模型和规格选项（CODE：' + inspection.unavailable + '）。已有方案仍可查看和修改台词。') : null,
        h('fieldset', { className: 'bsdr-plan-spec', disabled: busy },
          h('legend', null, '视频模型与规格'),
          field('视频模型', select(plan.provider ? planKey(plan.provider) : '', providerValues, value => {
            const option = options.find(item => planKey(item) === value);
            if (option) patch({ provider: { configId: option.configId, revision: option.revision, model: option.model, endpointId: option.endpointId ?? null } });
          }, providerLabels, !options.length)),
          field('画幅', select(plan.ratio, planChoices(inspection.ratios ?? [], plan.ratio), ratio => patch({ ratio }))),
          field('清晰度', select(plan.resolution, planChoices(inspection.resolutions ?? [], plan.resolution), resolution => patch({ resolution }))),
          field('时长', select(plan.duration.mode, plan.duration.mode === 'auto' || inspection.autoDuration ? ['fixed', 'auto'] : ['fixed'],
            mode => patch({ duration: mode === 'auto' ? { mode } : { mode, seconds: plan.duration.seconds ?? inspection.minSeconds ?? 5 } }),
            { fixed: '固定时长', auto: '智能时长' })),
          plan.duration.mode === 'fixed' ? field('总时长（秒）', h('input', { type: 'number', min: inspection.minSeconds ?? 1, max: inspection.maxSeconds ?? 600, step: 'any',
            value: plan.duration.seconds, 'aria-invalid': !(plan.duration.seconds > 0),
            onChange: event => patch({ duration: { mode: 'fixed', seconds: Number(event.target.value) } }) })) : null,
          h('label', null, h('input', { type: 'checkbox', checked: plan.generateAudio, onChange: event => patch({ generateAudio: event.target.checked }) }), '生成声音')),
        h('fieldset', { className: 'bsdr-plan-shots', disabled: busy },
          h('legend', null, '台词与分镜'),
          plan.shots.length === 0 ? h('p', null, '还没有分镜。') : null,
          plan.shots.map((shot, index) => h('div', { key: shot.id, className: 'bsdr-plan-shot', role: 'group', 'aria-label': '分镜 ' + (index + 1) },
            h('strong', null, '分镜 ' + (index + 1)),
            field('角色', select(shot.roleId ?? '', planChoices(['', ...roleIds], shot.roleId ?? ''), value => patchShot(index, { roleId: value || null }),
              { '': '无角色' })),
            field('配音', select(shot.voice, planChoices(inspection.voices?.length ? inspection.voices : PLAN_VOICES, shot.voice), voice => patchShot(index, { voice }), voiceLabels)),
            field('台词', h('textarea', { value: shot.text, maxLength: 10000, rows: 3, 'aria-invalid': !planShotValid(shot),
              onChange: event => patchShot(index, { text: event.target.value }) })),
            h('label', null, h('input', { type: 'checkbox', checked: shot.durationSeconds === null,
              onChange: event => patchShot(index, { durationSeconds: event.target.checked ? null : 5 }) }), '智能分镜时长'),
            shot.durationSeconds === null ? null : field('分镜时长（秒）', h('input', { type: 'number', min: 0.1, max: 600, step: 'any', value: shot.durationSeconds,
              onChange: event => patchShot(index, { durationSeconds: Number(event.target.value) }) })),
            h('button', { type: 'button', onClick: () => patch({ shots: plan.shots.filter((_, at) => at !== index) }) }, '删除分镜'))),
          h('button', { type: 'button', onClick: () => {
            const ids = new Set(plan.shots.map(shot => shot.id));
            let n = plan.shots.length + 1; while (ids.has('shot-' + n)) n++;
            patch({ shots: [...plan.shots, { id: 'shot-' + n, roleId: roleIds[0] ?? null, voice: plan.shots.at(-1)?.voice ?? 'video', text: '', durationSeconds: null, referenceSourceIds: [] }] });
          } }, '添加分镜')),
        readiness.length ? h('p', null, '方案检查（已保存的方案）：' + readiness.map(item => PLAN_READINESS[item.state]
          + (item.reasons.length ? '（' + item.reasons.join('、') + '）' : '')).join('；')) : null,
        h('div', { className: 'bsdr-plan-actions' },
          h('button', { type: 'button', disabled: busy || !dirty || !valid, 'aria-describedby': id + '-plan-note', onClick: event => { void save(event); } },
            busy ? '正在保存…' : '保存生成方案'),
          h('button', { type: 'button', disabled: busy || !dirty, onClick: () => { setMessage(null); setDraft(JSON.parse(JSON.stringify(view.plan))); } }, '放弃修改')),
        h('p', { id: id + '-plan-note' }, dirty ? (valid ? '有未保存的修改。' : '有一项填写不完整，请检查标红的内容。') : '没有未保存的修改。'),
        message ? h('p', { role: message.error ? 'alert' : 'status' }, message.text) : null);
    }


    const TASK_REPORT_STATES = { RUNNING: '进行中', COMPLETED: '已完成', PARTIAL: '部分完成', STOPPED: '已停止', FAILED: '失败',
      PENDING: '待执行', SUCCEEDED: '已完成', SKIPPED: '已跳过', UNKNOWN: '结果未知' };
    const TASK_REPORT_REASONS = { TASK_DEPENDENCY_FAILED: '依赖步骤未完成，已停止后续处理。', TASK_STOPPED: '任务已请求停止。',
      TASK_DEFAULTS_CHANGED: '默认设置已变化，后续操作已停止。', TASK_DEFAULTS_REVOKED: '默认授权已撤销。',
      PLATFORM_UNAVAILABLE: '此平台当前不可用。' };
    function validTaskReport(report, sourceSessionId) {
      return object(report) && report.schema === 'huizuo-task-report.v1'
        && object(report.task) && report.task.sessionId === sourceSessionId && productionText(report.task.taskId, 256)
        && ['RUNNING', 'COMPLETED', 'PARTIAL', 'STOPPED', 'FAILED'].includes(report.status)
        && (report.defaultsRevision === null || productionSha(report.defaultsRevision))
        && Array.isArray(report.items) && report.items.length <= 1000
        && new Set(report.items.map(row => row?.id)).size === report.items.length
        && report.items.every(row => object(row) && productionText(row.id, 512) && ['edit', 'generate', 'publish'].includes(row.kind)
          && ['PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED','UNKNOWN','STOPPED'].includes(row.state)
          && Array.isArray(row.dependsOn) && row.dependsOn.every(id => productionText(id, 512))
          && Array.isArray(row.adaptations) && row.adaptations.every(item => productionText(item, 1024))
          && [row.reasonCode, row.workId, row.sourceRef, row.originalRequestId, row.platform, row.url]
            .every(value => value === null || productionText(value, 4096))
          && (row.version === null || validWorkVersion(row.version))
          && validTaskCost(row.cost))
        && (report.stop === null || object(report.stop) && Number.isFinite(Date.parse(report.stop.requestedAt))
          && (report.stop.localBarrierAt === null || Number.isFinite(Date.parse(report.stop.localBarrierAt)))
          && typeof report.stop.remoteAccepted === 'boolean');
    }
    function validTaskCost(cost) {
      return object(cost) && cost.currency === 'CNY' && cost.amountScale === 1000000
        && ['UNKNOWN', 'LOCAL_LEDGER', 'PROVIDER'].includes(cost.evidence)
        && (cost.amountUnits === null || typeof cost.amountUnits === 'string' && /^[0-9]{1,30}$/.test(cost.amountUnits));
    }
    // A saved run is evidence. It never supplies an active stop binding.
    function taskRunRecord(report) {
      const r = report?.run, nullableText = value => value === null || productionText(value, 4096);
      const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
      const strings = values => Array.isArray(values) && values.every(value => productionText(value, 4096));
      if (!object(r) || r.schema !== 'huizuo-task-run.v1' || !productionSha(r.id)
        || report.stopBinding != null && report.stopBinding !== r.id
        || !object(r.sentence) || !productionText(r.sentence.text, 1048576) || !productionText(r.sentence.humanMessageId, 4096)
        || !productionSha(r.sentence.contentSha256) || !date(r.sentence.capturedAt)
        || !object(r.plan) || r.plan.source !== 'HOST_PIPELINES' || !Array.isArray(r.plan.items)
        || !r.plan.items.every(row => object(row) && productionText(row.id, 512) && ['produce','seedance','publish'].includes(row.kind)
          && productionSha(row.settingsSha256) && strings(row.dependsOn) && nullableText(row.title) && strings(row.roles)
          && (row.generation === null || object(row.generation)
            && (row.generation.duration === null || Number.isFinite(row.generation.duration) && row.generation.duration >= 0)
            && nullableText(row.generation.ratio))
          && (row.publication === null || object(row.publication) && strings(row.publication.platforms) && strings(row.publication.unsupported)))
        || !Array.isArray(r.steps) || !r.steps.every(row => object(row)
          && [row.pipelineId,row.callId,row.stage,row.tool,row.state].every(value => productionText(value, 4096))
          && nullableText(row.operationId) && nullableText(row.reasonCode)
          && (row.startedAt === null || date(row.startedAt)) && (row.endedAt === null || date(row.endedAt)))
        || !object(r.result) || !validTaskReport({schema: report.schema, task: report.task, defaultsRevision: report.defaultsRevision,
          status: r.result.status, items: r.result.items, stop: r.result.stop}, report.task?.sessionId)
        || canonical(r.result) !== canonical({status: report.status, items: report.items, stop: report.stop})
        || !object(r.time) || !date(r.time.startedAt) || !date(r.time.updatedAt)
        || !(r.time.finishedAt === null || date(r.time.finishedAt))
        || !(r.time.elapsedMs === null || Number.isFinite(r.time.elapsedMs) && r.time.elapsedMs >= 0)
        || !validTaskCost(r.cost) || !Array.isArray(r.failureReasons) || !r.failureReasons.every(row => object(row)
          && productionText(row.pipelineId, 512) && nullableText(row.callId) && productionText(row.code, 4096)
          && nullableText(row.message) && (row.at === null || date(row.at)))) return null;
      return r;
    }
    function taskRunContinues(before, after) {
      if (before.run == null) return after.run == null || taskRunRecord(after) !== null;
      const original = taskRunRecord(before), next = taskRunRecord(after);
      return original !== null && next !== null && original.id === next.id
        && canonical(original.sentence) === canonical(next.sentence);
    }
    function taskRunDetails(run) {
      if (!run) return h('p', { role: 'status' }, '原运行记录暂不可用，已有任务报告保留。');
      const category = (label, ...children) => h('section', { 'aria-label': label }, h('h5', null, label), ...children);
      return h('div', { className: 'bsdr-task-run' },
        h('p', null, '原运行：' + run.id),
        category('原始句子', h('p', { style: { whiteSpace: 'pre-wrap' } }, run.sentence.text),
          h('p', null, '原消息：' + run.sentence.humanMessageId), h('p', null, '记录时间：' + run.sentence.capturedAt)),
        category('运行方案', h('p', null, '已保存的任务分支'),
          run.plan.items.length ? h('ol', null, run.plan.items.map(row => h('li', { key: row.id },
            h('strong', null, ({produce:'剪辑',seedance:'生成',publish:'发布'})[row.kind] + (row.title ? ' · ' + row.title : '')),
            h('p', null, '分支：' + row.id + (row.dependsOn.length ? '；依赖：' + row.dependsOn.join('、') : '')),
            h('p', null, row.roles.length ? '角色：' + row.roles.join('、') : '未选择角色'),
            row.generation ? h('p', null, '时长：' + (row.generation.duration === null ? '未记录' : row.generation.duration + ' 秒')
              + '；比例：' + (row.generation.ratio ?? '未记录')) : null,
            row.publication ? h('p', null, row.publication.platforms.length ? '发布平台：' + row.publication.platforms.join('、') : '未选择发布平台') : null,
            row.publication?.unsupported.length ? h('p', null, '不支持的平台：' + row.publication.unsupported.join('、')) : null)))
            : h('p', null, '尚无方案分支记录')),
        category('执行步骤', run.steps.length ? h('ol', null, run.steps.map(row => h('li', { key: JSON.stringify([row.pipelineId,row.callId]) },
          h('p', null, row.stage + ' · ' + row.state), h('p', null, '分支：' + row.pipelineId + '；调用：' + row.callId),
          h('p', null, '工具：' + row.tool + (row.operationId === null ? '' : '；操作：' + row.operationId)),
          h('p', null, '开始：' + (row.startedAt ?? '未记录') + '；结束：' + (row.endedAt ?? '未记录')),
          row.reasonCode ? h('p', null, VideoErrorPresentation.videoErrorMessage(row.reasonCode)) : null)))
          : h('p', null, '尚无执行步骤记录')),
        category('运行时间', h('p', null, '开始时间：' + run.time.startedAt), h('p', null, '更新时间：' + run.time.updatedAt),
          h('p', null, '结束时间：' + (run.time.finishedAt ?? '未完成')),
          h('p', null, '记录耗时：' + (run.time.elapsedMs === null ? '未记录' : run.time.elapsedMs + ' 毫秒')),
          h('p', null, '耗时按保存记录计算，包含暂停时间。')),
        category('运行费用', h('p', null, taskReportCost(run.cost))),
        category('失败原因', run.failureReasons.length ? h('ol', null, run.failureReasons.map((row, index) => h('li', { key: index },
          h('p', null, TASK_REPORT_REASONS[row.code] ?? VideoErrorPresentation.videoErrorMessage(row.code)),
          h('p', null, '分支：' + row.pipelineId + (row.callId === null ? '' : '；调用：' + row.callId)),
          /^[A-Z][A-Z0-9_]{0,95}$/.test(row.code) ? h('p', null, '记录代码：' + row.code) : null,
          h('p', null, '记录时间：' + (row.at ?? '未记录')))))
          : h('p', null, '未记录失败原因')));
    }
    // Owner O12-A (26 Oct): the card shows no amount. A known cost points to Volcengine's bill; an unknown one says so.
    function taskReportCost(cost) {
      return cost.evidence === 'UNKNOWN' || cost.amountUnits === null ? '费用未知' : '费用以火山引擎账单为准';
    }
    function taskResultUrl(value) {
      try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
      catch { return null; }
    }
    /** Verified original report and exact active-task stop through the existing works route. */
    function WorkTaskReport({ report, sourceSessionId, workId, version, ownerEpoch, readWorks, onReport, onRefresh, stopAttempts, stopReady = true }) {
      const pending = React.useRef(null), localAttempts = React.useRef(new Set());
      const [stopState, setStopState] = React.useState(null);
      const valid = validTaskReport(report, sourceSessionId), run = valid ? taskRunRecord(report) : null;
      const runIdentity = run ? canonical({id: run.id, sentence: run.sentence}) : null;
      const available = valid && (report.run == null || run !== null) && stopReady && ['RUNNING', 'PARTIAL'].includes(report.status) && report.stop === null
        && productionSha(report.stopBinding) && productionText(workId) && validWorkVersion(version) && productionText(ownerEpoch)
        && report.items.some(row => row.workId === workId && row.version === version);
      const key = available ? JSON.stringify([ownerEpoch, workId, version, report.task.sessionId, report.task.taskId, report.stopBinding]) : null;
      const current = React.useRef(null); current.current = { key, readWorks, runIdentity };
      const attempts = stopAttempts ?? localAttempts.current;
      React.useEffect(() => {
        setStopState(null);
        return () => { pending.current?.abort(); pending.current = null; };
      }, [key, readWorks, runIdentity]);
      const stopTask = async () => {
        if (!key || current.current.key !== key || current.current.readWorks !== readWorks || current.current.runIdentity !== runIdentity
          || pending.current || attempts.has(key) || typeof readWorks !== 'function') return;
        const controller = new AbortController();
        pending.current = controller; attempts.add(key); setStopState({ key, state: 'pending' });
        const target = { action: 'stopTask', workId, version, task: { ...report.task }, stopBinding: report.stopBinding };
        const isCurrent = () => !controller.signal.aborted && pending.current === controller
          && current.current.key === key && current.current.readWorks === readWorks && current.current.runIdentity === runIdentity;
        try {
          // A bounded wait is not a retry: a missing acknowledgement remains uncertain.
          const wait = boundedRead(controller.signal, 45000, 'TASK_STOP_UNCONFIRMED');
          const response = await wait.run(readWorks(target, wait.signal, ownerEpoch));
          if (!isCurrent()) return;
          const result = response?.result, next = result?.taskReport;
          if (response?.ok !== true || response.action !== 'stopTask' || response.ownerEpoch !== ownerEpoch || !productionText(response.ownerKey)
            || result?.workId !== workId || result.version !== version || result.stopBinding !== target.stopBinding
            || !validTaskReport(next, sourceSessionId) || next.task.taskId !== target.task.taskId || !taskRunContinues(report, next)
            || !next.items.some(row => row.workId === workId && row.version === version)
            || next.status !== 'STOPPED' || next.stopBinding !== null || !next.stop?.localBarrierAt)
            throw Error('TASK_STOP_UNCONFIRMED');
          setStopState({ key, state: 'confirmed' }); onReport?.(next, target.stopBinding);
        } catch {
          if (isCurrent()) setStopState({ key, state: 'uncertain' });
        } finally { if (pending.current === controller) pending.current = null; }
      };
      const stopping = stopState?.key === key && stopState.state === 'pending';
      if (!valid) return h('section', { 'aria-label': '任务报告' },
        h('h4', null, '任务报告'), h('p', { role: 'status' }, '任务报告暂不可用，原任务与结果保留。'),
        typeof onRefresh === 'function' ? h('button', { type: 'button', onClick: onRefresh }, '刷新原任务报告') : null);
      const stop = report.stop;
      return h('section', { className: 'bsdr-task-report', 'aria-label': '任务报告' },
        h('h4', null, '任务报告 · ' + (stop && !stop.localBarrierAt ? '正在停止' : TASK_REPORT_STATES[report.status])),
        h('p', null, '原任务：' + report.task.taskId),
        h('p', null, report.defaultsRevision ? '默认设置来源：' + report.defaultsRevision : '默认设置来源：未记录'),
        stop ? h('div', { role: 'status' },
          h('p', null, stop.localBarrierAt ? '本地后续写入已停止。' : '正在停止，尚未确认本地后续写入已被阻止。'),
          h('p', null, stop.remoteAccepted ? '远端原请求已受理；停止后的远端结果与费用仍需按原请求核验。' : '远端结果与费用未确认，请保留原请求查询。')) : null,
        typeof readWorks === 'function' ? h('button', { type: 'button', disabled: !key || stopping || attempts.has(key), onClick: stopTask }, '停止当前任务') : null,
        stopping ? h('p', { role: 'status' }, '正在请求停止当前任务的本地后续处理…')
          : stopState?.key === key && stopState.state === 'uncertain' ? h('p', { role: 'status' }, '停止结果未确认，请刷新原任务报告核对；不会自动再次发送。')
          : key && attempts.has(key) && stopState?.state !== 'confirmed' ? h('p', { role: 'status' }, '此任务已有停止请求，请刷新原任务报告核对。') : null,
        taskRunDetails(run),
        h('section', { 'aria-label': '运行结果' }, h('h5', null, '运行结果'),
        h('ol', null, report.items.map(row => h('li', { key: row.id },
          h('strong', null, ({ edit: '剪辑', generate: '生成', publish: '发布' })[row.kind] + ' · ' + TASK_REPORT_STATES[row.state]),
          h('p', null, '步骤：' + row.id + (row.dependsOn.length ? '；依赖：' + row.dependsOn.join('、') : '')),
          row.reasonCode ? h('p', null, TASK_REPORT_REASONS[row.reasonCode] ?? VideoErrorPresentation.videoErrorMessage(row.reasonCode)) : null,
          row.workId ? h('p', null, '作品：' + row.workId + (row.version === null ? ' · 版本未确认' : ' · V' + row.version)) : null,
          row.sourceRef ? h('p', null, '关联文件：' + row.sourceRef) : null,
          row.originalRequestId ? h('p', null, '原请求：' + row.originalRequestId) : null,
          row.platform ? h('p', null, '平台：' + row.platform) : null,
          h('p', null, taskReportCost(row.cost)),
          row.adaptations.length ? h('p', null, '适配：' + row.adaptations.join('；')) : null,
          taskResultUrl(row.url) ? h('a', { href: taskResultUrl(row.url), target: '_blank', rel: 'noreferrer noopener' }, '查看结果') : null)))),
        typeof onRefresh === 'function' ? h('button', { type: 'button', disabled: stopping, onClick: onRefresh }, '刷新原任务报告') : null);
    }


    function WorkCard({ t, readWorks, readSourceConversation, returnSource, prepareWorkMusic, openWorkCover, generationActions, leaveMusic, subtitleDrafts, musicDrafts, workId, initialVersion, onChanged, onVersionChange }) {
      const localLeaveMusic = React.useRef(() => true);
      const musicGuard = leaveMusic ?? localLeaveMusic;
      const [version, setVersion] = React.useState(initialVersion);
      const [work, setWork] = React.useState(null), [lastSuccessfulRead,setLastSuccessfulRead]=React.useState(null);
      usePagePerformance('video-detail',work);
      const [ownerEpoch, setOwnerEpoch] = React.useState(null);
      const [files, setFiles] = React.useState([]);
      const [error, setError] = React.useState(null), [slow, setSlow] = React.useState(null);
      const [tab, setTab] = React.useState("overview");
      const [sectionError,setSectionError]=React.useState(null),[sectionRetry,setSectionRetry]=React.useState(0);
      const section = tab === 'overview' ? 'readiness' : tab === 'diagnostics' ? 'progress' : tab;
      const [diagnosticTab, setDiagnosticTab] = React.useState("environment");
      const [revision, setRevision] = React.useState(0);
      const [planVisited, setPlanVisited] = React.useState(false);
      // Post-process attempts this card already retried; the card survives its own detail re-reads.
      const sentPostprocess = React.useRef(new Set());
      const sentTaskStops = React.useRef(new Set());
      React.useEffect(() => { if (tab === "plan") setPlanVisited(true); }, [tab]);
      React.useEffect(() => { setPlanVisited(false); }, [workId]);
      const [subtitleDraft, setSubtitleDraft] = React.useState({});
      const subtitleDraftKey = work?.proofread.state === 'available' && ownerEpoch !== null
        ? canonical([ownerEpoch, workId, work.selectedVersion, work.proofread.sourceSha256, work.proofread.transcriptSha256s]) : null;
      const wordEdits = subtitleDraftKey === null ? {} : (subtitleDrafts ? subtitleDrafts.get(subtitleDraftKey) ?? {} : subtitleDraft);
      const saveWordEdits = edits => {
        if (subtitleDraftKey !== null && subtitleDrafts) {
          if (Object.keys(edits).length) subtitleDrafts.set(subtitleDraftKey, edits);
          else subtitleDrafts.delete(subtitleDraftKey);
        }
        setSubtitleDraft(edits);
      };
      const [editingSentence,setEditingSentence] = React.useState(null);
      const sentenceInput = React.useRef(null), sentenceUndo = React.useRef(null);
      const [proofreadOffset,setProofreadOffset]=React.useState(0);
      const pendingSubtitle = React.useRef(null);
      const pendingRender = React.useRef(null);
      const [subtitleUncertain, setSubtitleUncertain] = React.useState(false);
      const [renderUncertain, setRenderUncertain] = React.useState(false);
      const masterPlayer = React.useRef(null), segmentEnd = React.useRef(null);
      const [selectedSegment, setSelectedSegment] = React.useState(null);
      const [showOriginal, setShowOriginal] = React.useState(false);
      const [playFailed, setPlayFailed] = React.useState(false);
      const overviewPlayer = React.useRef(null), versionPicker = React.useRef(null);
      const [previewSpecs, setPreviewSpecs] = React.useState(null);
      React.useEffect(() => { setSubtitleDraft({});setProofreadOffset(0);setSelectedSegment(null);setEditingSentence(null);sentenceUndo.current=null;segmentEnd.current=null; }, [workId, version]);
      const [actionBusy, setActionBusy] = React.useState(false);
      const [coverOpen,setCoverOpen]=React.useState(false);
      const [musicBusy, setMusicBusy] = React.useState(false);
      const [musicPending, setMusicPending] = React.useState(false);
      const [actionMessage, setActionMessage] = React.useState(null);
      const actionOperation = React.useRef(null);
      React.useEffect(() => () => actionOperation.current?.abort(), []);
      // D1-VC (chat D): delivery re-verification and file actions. A late response is
      // dropped by abort plus the exact work:version key; nothing here opens a card.
      const [delivery, setDelivery] = React.useState(null);
      const [fileBusy, setFileBusy] = React.useState(false);
      const [fileMessage, setFileMessage] = React.useState(null);
      const deliveryOperation = React.useRef(null), fileOperation = React.useRef(null), generationFiles = React.useRef(false);
      React.useEffect(() => () => { deliveryOperation.current?.abort(); fileOperation.current?.abort(); }, []);
      const id = React.useId();
      React.useEffect(() => {
        const controller = new AbortController();
        deliveryOperation.current?.abort(); deliveryOperation.current = null;
        fileOperation.current?.abort(); fileOperation.current = null;
        setWork(current=>current?.workId===workId&&(version===undefined||current.selectedVersion===version)?current:null);
        setOwnerEpoch(null); setMusicBusy(false); setMusicPending(false); setFiles([]); setError(null); setSlow(null); setLastSuccessfulRead(null);
        generationFiles.current = false;
        setDelivery(null); setFileBusy(false); setFileMessage(null);
        readWorks({ action: "detail", projection:'basic', workId, ...(version === undefined ? {} : { version }) }, controller.signal, undefined, false, setSlow)
          .then(async result => {
            if (controller.signal.aborted) return;
            setSlow(null);
            if (result.action !== "detail" || result.work?.workId !== workId ||
              (version !== undefined && result.work.selectedVersion !== version)) throw new Error("WORK_IDENTITY_CHANGED");
            setWork(result.work); setOwnerEpoch(result.localMediaOwnerEpoch ?? result.ownerEpoch); setLastSuccessfulRead(new Date().toISOString());
            generationFiles.current = result.ownerEpoch === result.ownerKey;
            if (!validWorkVersion(result.work.selectedVersion)) return;
            const key = workId + ':' + result.work.selectedVersion;
            const verification = new AbortController(); deliveryOperation.current = verification;
            setDelivery({ key, state: 'verifying' });
            try {
              // D3-VC: bounded files read; T5's generation/ownerEpoch arguments unchanged.
              const filesRead = boundedRead(verification.signal, FILES_READ_TIMEOUT_MS, 'FILES_READ_TIMEOUT');
              const verified = await filesRead.run(verifyWorkFiles(readWorks, workId, result.work.selectedVersion, filesRead.signal, {
                declared: result.work.delivery?.artifacts, generation: generationFiles.current,
                ownerEpoch: result.localMediaOwnerEpoch ?? result.ownerEpoch }));
              if (controller.signal.aborted || verification.signal.aborted || deliveryOperation.current !== verification) return;
              setFiles(verified.files); setDelivery(verified);
            } catch (reason) {
              if (!controller.signal.aborted && !verification.signal.aborted && deliveryOperation.current === verification)
                setDelivery({ key, state: 'rejected', files: [], checkedAt: new Date().toISOString(), reason: deliveryRejectionText(reason, t) });
            } finally { if (deliveryOperation.current === verification) deliveryOperation.current = null; }
          }).catch(reason => { if (!controller.signal.aborted) {setSlow(null);setError(detailErrorText(reason, t));} });
        return () => controller.abort();
      }, [workId, version, readWorks, revision]);
      React.useEffect(()=>{
        if(!work||ownerEpoch===null||!['readiness','progress','proofreading','publishing'].includes(section)||work.sections?.[section]==='ready'
          &&(section!=='proofreading'||work.proofread.paging?.offset===proofreadOffset))return;
        const controller=new AbortController(),targetVersion=work.selectedVersion;
        setSectionError(null);
        setWork(current=>current?.workId===workId&&current.selectedVersion===targetVersion?
          {...current,sections:{...current.sections,[section]:'loading'}}:current);
        const read=boundedRead(controller.signal,section==='proofreading'?PROOFREAD_READ_TIMEOUT_MS:DETAIL_READ_TIMEOUT_MS,'DETAIL_READ_TIMEOUT');
        read.run(readWorks({action:'detail',projection:section,workId,version:targetVersion,
          ...(section==='proofreading'?{proofreadOffset,proofreadLimit:200}:{})},read.signal,ownerEpoch,generationFiles.current)).then(result=>{
          if(controller.signal.aborted)return;
          if(result.action!=='detail'||result.work?.workId!==workId||result.work.selectedVersion!==targetVersion||
            (result.localMediaOwnerEpoch??result.ownerEpoch)!==ownerEpoch)throw Error('WORK_IDENTITY_CHANGED');
          if(section==='proofreading'&&proofreadOffset>0&&(result.work.proofread?.sourceSha256!==work.proofread.sourceSha256||
            canonical(result.work.proofread.transcriptSha256s)!==canonical(work.proofread.transcriptSha256s)))throw Error('TRANSCRIPT_REVISION_MISMATCH');
          const fields=section==='proofreading'?['proofread']:section==='progress'?['progress','generation','taskReport','diagnostics']:
            section==='readiness'?['readiness','generation']:['publishing'];
          const publicationReadAt = section === 'publishing' && result.work.publishing ? new Date().toISOString() : null;
          setWork(current=>{
            if(current?.workId!==workId||current.selectedVersion!==targetVersion)return current;
            const next={...current,sections:{...current.sections,[section]:'ready'}};
            if (publicationReadAt) next.publicationReadAt = publicationReadAt;
            for(const key of fields)if(Object.hasOwn(result.work,key))next[key]=key==='proofread'&&proofreadOffset>0?
              {...result.work.proofread,cues:[...new Map([...(current.proofread.cues ?? []),...(result.work.proofread.cues ?? [])].map(cue=>[cue.index,cue])).values()],words:[...new Map([...current.proofread.words,...result.work.proofread.words].map(word=>[word.wordIndex,word])).values()].sort((a,b)=>a.wordIndex-b.wordIndex)}:result.work[key];
            const trace=responseTraces.get(result.work);if(trace)responseTraces.set(next,trace);
            return next;
          });
        }).catch(error=>{
          if(!controller.signal.aborted){setSectionError({section,message:detailErrorText(error,t)});
            setWork(current=>current?.workId===workId&&current.selectedVersion===targetVersion?
              {...current,sections:{...current.sections,[section]:'error'}}:current);}
        });
        return()=>controller.abort();
      },[work?.workId,work?.selectedVersion,section,ownerEpoch,revision,sectionRetry,proofreadOffset,readWorks]);
      // D3-VC: every detail failure, including a timeout, offers a manual re-read (a read, never a mutation).
      if (!work) return error ? h("div", { role: "alert", className: "bsdr-detail-error" }, h("p", null, t("detailFailed") + ": " + error),
          h("button", { type: "button", onClick: () => setRevision(value => value + 1) }, t("retryRead")))
        : h("p", { role: "status" }, slow?t("metadataSlow")+" ("+slow+")":t("loadingWorks"));
      const deliveryKey = work.workId + ':' + work.selectedVersion;
      const reverifyFiles = () => {
        if (!validWorkVersion(work.selectedVersion) || fileOperation.current || deliveryOperation.current) return;
        const controller = new AbortController(); deliveryOperation.current = controller;
        const key = deliveryKey;
        setFiles([]); setDelivery({ key, state: 'verifying' });
        const filesRead = boundedRead(controller.signal, FILES_READ_TIMEOUT_MS, 'FILES_READ_TIMEOUT');
        filesRead.run(verifyWorkFiles(readWorks, work.workId, work.selectedVersion, filesRead.signal, {
          declared: work.delivery?.artifacts, generation: generationFiles.current, ownerEpoch })).then(verified => {
          if (controller.signal.aborted || deliveryOperation.current !== controller) return;
          setFiles(verified.files); setDelivery(verified);
        }).catch(reason => {
          if (controller.signal.aborted || deliveryOperation.current !== controller) return;
          setFiles([]); setDelivery({ key, state: 'rejected', files: [], checkedAt: new Date().toISOString(), reason: deliveryRejectionText(reason, t) });
        }).finally(() => { if (deliveryOperation.current === controller) deliveryOperation.current = null; });
      };
      const fileAction = async (file, action) => {
        if (fileOperation.current || !deliveryFileActions(file, delivery, deliveryKey).includes(action)) return;
        const controller = new AbortController(); fileOperation.current = controller;
        setFileBusy(true); setFileMessage({ error: false, text: t(action === 'save' ? 'savePending' : 'working') });
        try {
          // Rebind the selected file before handing it to the OS. Native open can
          // update macOS last-used metadata after returning its launch receipt.
          const read = boundedRead(controller.signal, FILES_READ_TIMEOUT_MS, 'FILES_READ_TIMEOUT');
          const verified = await read.run(verifyWorkFiles(readWorks, work.workId, work.selectedVersion, read.signal, {
            declared: work.delivery?.artifacts, generation: generationFiles.current, ownerEpoch }));
          controller.signal.throwIfAborted();
          setFiles(verified.files); setDelivery(verified);
          const current = verified.files.find(item => item.relativePath === file.relativePath && item.sha256 === file.sha256);
          if (!current) throw new Error(deliveryRejectionText({ message: 'FILE_IDENTITY_CHANGED' }, t));
          if (action === 'save') {
            const result = await saveFile(current, controller.signal);
            if (!controller.signal.aborted) setFileMessage({ error: result.status === 'failed', text: result.status === 'handed-off' ? t('downloadStarted') : result.message });
          } else {
            await requestAction({ token: current.token, action }, controller.signal);
            if (!controller.signal.aborted) setFileMessage({ error: false, text: t(action === 'finder' ? 'revealed' : 'opened') });
          }
        } catch (reason) {
          if (!controller.signal.aborted) setFileMessage({ error: true, text: t('actionFailed') + '：' + (reason instanceof Error ? reason.message : String(reason)) });
        } finally {
          if (fileOperation.current === controller) fileOperation.current = null;
          if (!controller.signal.aborted) setFileBusy(false);
        }
      };
      const selectTab = key => {
        setTab(key);
        if (key === 'delivery' && key !== tab) { setFileMessage(null); reverifyFiles(); }
      };
      const versionStatus = work.versions.find(item => item.version === work.selectedVersion)?.status;
      const versionCommitUnknown = commitUnknownVersion(work, versionStatus);
      const invoke = async (action, fields = {}, recorded) => {
        if (actionOperation.current || musicBusy || musicPending || !work || !validWorkVersion(work.selectedVersion)) return;
        // D4-VC: no mutation, replay or re-send of any kind on a commit-unknown version.
        if (versionCommitUnknown && (CARD_MUTATIONS.includes(action) || recorded)) return;
        const submittingSubtitle = action === 'reviseSubtitle' && !recorded;
        if (subtitleUncertain && !submittingSubtitle) return;
        if (renderUncertain && action !== 'repair') return;
        if (submittingSubtitle && !productionText(ownerEpoch)) return;
        if (submittingSubtitle && !validSubtitleReplacements(pendingSubtitle.current?.request.replacements ?? fields.replacements)) return;
        if (recorded && !canCheckRecorded(recorded)) return;
        if (work.progress.actions.find(item => item.action === action)?.enabled !== true) return;
        if (!musicGuard.current(submittingSubtitle, action === 'repair' && renderUncertain)) return;
        const controller = new AbortController(); actionOperation.current = controller;
        setActionBusy(true); setActionMessage(null);
        let payload = recorded ? { ...recorded.request } : { action, workId, version: work.selectedVersion, ...fields };
        if (action === 'repair') {
          if (!renderUncertain) pendingRender.current = { request: JSON.parse(JSON.stringify(payload)), ownerEpoch, recorded };
          if (!pendingRender.current) { actionOperation.current = null; setActionBusy(false); return; }
          payload = pendingRender.current.request;
          recorded = pendingRender.current.recorded;
        }
        if (submittingSubtitle) {
          if (!pendingSubtitle.current) pendingSubtitle.current = { request: JSON.parse(JSON.stringify(payload)), ownerEpoch };
          payload = pendingSubtitle.current.request;
        }
        try {
          const response = await readWorks(payload, controller.signal, submittingSubtitle ? pendingSubtitle.current.ownerEpoch
            : action === 'repair' ? pendingRender.current.ownerEpoch : recorded ? ownerEpoch : undefined);
          if (controller.signal.aborted) return;
          if (response.action !== action) throw new Error("ACTION_RESPONSE_MISMATCH");
          if (recorded && (response.result?.work_id !== workId || response.result?.version !== recorded.resultVersion))
            throw new Error("RECORDED_RESULT_MISMATCH");
          if (submittingSubtitle && (response.result?.work_id !== payload.workId || !Number.isSafeInteger(response.result?.version)
              || response.result.version <= payload.version)) throw new Error('SUBTITLE_RESULT_UNCONFIRMED');
          const nextVersion = Number.isSafeInteger(response.result?.version) && response.result.version > 0
            ? response.result.version : work.selectedVersion;
          if (submittingSubtitle) { sentenceUndo.current=null;setEditingSentence(null);saveWordEdits({}); pendingSubtitle.current = null; setSubtitleUncertain(false); }
          if (action === 'repair') { pendingRender.current = null; setRenderUncertain(false); }
          setVersion(nextVersion); setRevision(value => value + 1);
          onChanged?.(workId, nextVersion);
          setActionMessage({ error: false, text: t("actionRecorded") });
        } catch (reason) {
          if (!controller.signal.aborted && action === 'resumeGeneration') { setWork(null); setRevision(value => value + 1); }
          const code = reason.videoSettingsError?.code ?? reason.message;
          const subtitleRefusal = submittingSubtitle && (code==='SUBTITLE_SENTENCE_REVISION_REQUIRED' ? 'wholeSentenceRequired' : code==='SUBTITLE_CUE_TEXT_TOO_LONG' ? 'sentenceRejected' : null);
          if (!controller.signal.aborted && submittingSubtitle) {
            if(subtitleRefusal)pendingSubtitle.current=null;
            setSubtitleUncertain(!subtitleRefusal);
          }
          if (!controller.signal.aborted && action === 'repair' && reason.message === 'RENDER_COMMIT_UNKNOWN') setRenderUncertain(true);
          if (!controller.signal.aborted) setActionMessage({ error: true, text: subtitleRefusal ? t(subtitleRefusal) : recorded
            ? (reason.message === 'EXECUTION_ALREADY_RESERVED' ? t('recordedNoReceipt') : t('recordedUncertain') + ': ' + presentWorkError(reason))
            : action === 'resumeGeneration' ? t('postprocessActionFailed') + ': ' + actionErrorText(reason, t)
            : reason.message === 'RENDER_COMMIT_UNKNOWN' ? t('renderCommitUnknown') : t("actionUncertain") + ": " + actionErrorText(reason, t) });
        } finally {
          if (!controller.signal.aborted && actionOperation.current === controller) { actionOperation.current = null; setActionBusy(false); }
        }
      };
      const actionButton = (action, fields, invalid = false) => {
        const permission = work.progress.actions.find(item => item.action === action);
        return h("button", { type: "button", disabled: !validWorkVersion(work.selectedVersion) || actionBusy || musicBusy || musicPending || invalid || permission?.enabled !== true
          || (versionCommitUnknown && CARD_MUTATIONS.includes(action))
          || (subtitleUncertain && action !== 'reviseSubtitle') || (renderUncertain && action !== 'repair') || (action === 'reviseSubtitle' && !productionText(ownerEpoch)),
          title: permission?.reason ? (t(permission.reason)!==permission.reason ? t(permission.reason) : t('actionNotAvailable')) : undefined, onClick: event => {
            if(action==='resumeGeneration'&&event?.nativeEvent?.isTrusted!==true)return;
            void invoke(action, fields);
          } }, t(action === 'resumeGeneration' && work.postprocess ? 'retryPostprocess' : action === 'repair' && renderUncertain ? 'continueRender' : action === 'reviseSubtitle' && subtitleUncertain ? 'continueSubtitle' : action));
      };
      // D7-VC: generation works get the 生成方案 tab (D1: the plan is edited only here).
      const tabs = ["overview", ...(work.planAvailable === true ? ["plan"] : []), "readiness", "progress", "proofreading", "publishing", "delivery", "diagnostics"];
      const record = productionObject(work.record) ? work.record : null;
      const postprocess = postprocessView(work.postprocess, work);
      const artifacts = [
        ...(record?.production?.render?.artifacts ?? []),
        ...[...(work.delivery?.artifacts ?? []), ...(work.outcome?.verification?.state === 'verified_scoped' ? work.outcome.artifacts ?? [] : [])]
          .filter(item => item.kind === 'preview' && item.artifactRole === 'after-editing-video' && productionSha(item.parentSha256))
          .map(item => ({ kind: item.kind, role: item.artifactRole, path: item.relativePath, sha256: item.sha256,
            parentSha256: item.parentSha256, startSeconds: item.startSeconds, endSeconds: item.endSeconds })),
      ];
      // A formal MP4 may contain HEVC too. Prefer its unique exact full-length
      // browser derivative; a clip or an intermediate master is not the result.
      const playable = file => {
        if (!file || !productionSha(file.sha256)) return undefined;
        const previews = files.filter(candidate => candidate.kind === "preview" && candidate.mime === "video/mp4" &&
          artifacts.some(item => item.kind === "preview" && item.sha256 === candidate.sha256 &&
            item.path === candidate.relativePath && item.parentSha256 === file.sha256 &&
            item.startSeconds === undefined && item.endSeconds === undefined && item.role === "after-editing-video"));
        if (previews.length > 1) return undefined;
        return previews[0] ?? (file.mime === "video/mp4" ? file : undefined);
      };
      const videos = files.filter(file => file.kind === "video");
      const video = videos.length === 1 ? playable(videos[0]) : undefined;
      const canViewVideo = video && delivery?.key === deliveryKey && delivery.state === 'verified' && delivery.files.includes(video);
      const masters = files.filter(file => ["master", "video"].includes(file.kind) &&
        file.sha256 === work.proofread.master?.sha256 &&
        (!work.proofread.sourceSha256 || file.sha256 === work.proofread.sourceSha256));
      const masterFile = work.proofread.playbackSha256 && videos[0]?.sha256 === work.proofread.playbackSha256 && videos.length === 1
        ? video : masters.length === 1 ? playable(masters[0]) : undefined;
      const words = Array.isArray(work.proofread.words) ? work.proofread.words : [];
      const wordsByIndex = new Map(words.map(word => [word.wordIndex,word]));
      const baseSegments = [], cueWords = new Set();
      for (const cue of work.proofread.cues ?? []) {
        const loaded = cue.wordIndices.map(index => wordsByIndex.get(index)).filter(Boolean);
        if (!loaded.length) continue;
        for (const word of loaded) cueWords.add(word.wordIndex);
        baseSegments.push({ id:'cue-' + cue.wordIndices[0], text:cue.text, start:cue.start, end:cue.end,
          first:cue.wordIndices[0], last:cue.wordIndices.at(-1), complete:loaded.length === cue.wordIndices.length, words:loaded });
      }
      for (const word of words) if (!cueWords.has(word.wordIndex))
        baseSegments.push({ id:'word-' + word.wordIndex, text:word.text, start:word.startSeconds, end:word.endSeconds, words:[word],
          first:word.wordIndex, last:word.wordIndex, complete:false });
      const editedWords = Object.values(wordEdits).sort((a,b)=>a.wordIndex-b.wordIndex);
      const editedRanges = editedWords.filter(row=>row.endWordIndex!==undefined);
      const replacedWords = new Set();
      const segments = [];
      for (const edit of editedRanges) {
        for (let i=edit.wordIndex; i<=edit.endWordIndex; i++) replacedWords.add(i);
        const span = words.slice(edit.wordIndex,edit.endWordIndex+1);
        if (!span.length || span[0].wordIndex!==edit.wordIndex || edit.deleted) continue;
        segments.push({id:'cue-'+edit.wordIndex, first:edit.wordIndex, last:edit.endWordIndex, text:edit.replacement, original:edit.text,
          start:edit.startSeconds,end:edit.endSeconds,words:span,complete:span.at(-1).wordIndex===edit.endWordIndex, changed:true});
      }
      for(const segment of baseSegments)
        if (segment.text && !replacedWords.has(segment.first)) segments.push(segment);
      segments.sort((a,b)=>a.first-b.first);
      const activeSegment = segments.find(segment=>segment.id===selectedSegment) ?? segments[0];
      const editingLocked = work.proofread.revisionTarget!==undefined || !validWorkVersion(work.selectedVersion) ||
        actionBusy || musicBusy || musicPending || subtitleUncertain || renderUncertain || versionCommitUnknown;
      const sentenceMode = Boolean(work.proofread.cues?.length);
      const lineLimit = work.proofread.maxCharsPerLine ?? SUBTITLE_LINE_LIMIT;
      const legacyDraft = editedWords.length>0 && !editedRanges.length;
      const editing = sentenceMode && !legacyDraft && activeSegment?.complete && activeSegment.id===editingSentence;
      const nextSegment = activeSegment && segments[segments.indexOf(activeSegment)+1];
      const canMerge = editing && nextSegment?.complete && nextSegment.first===activeSegment.last+1;
      const selectSegment = segment => {
        if(sentenceUndo.current)sentenceUndo.current.typing=null;
        setSelectedSegment(segment.id); setEditingSentence(sentenceMode && !legacyDraft && !editingLocked ? segment.id : null);
        if(sentenceMode && !segment.complete && work.proofread.paging?.nextOffset!=null)
          setProofreadOffset(work.proofread.paging.nextOffset);
        setShowOriginal(false);setPlayFailed(false);segmentEnd.current=null;
        if(masterPlayer.current){masterPlayer.current.pause();masterPlayer.current.currentTime=segment.start;}
      };
      const updateSentences = (first,last,rows,focus) => {
        if (editingLocked || !activeSegment?.complete) return;
        const typing=rows.length===1 && !rows[0].deleted && first===activeSegment.first && last===activeSegment.last ? activeSegment.id : null;
        if(sentenceUndo.current?.key!==subtitleDraftKey) sentenceUndo.current={key:subtitleDraftKey,steps:[],typing:null};
        const history=sentenceUndo.current;
        if(!typing || history.typing!==typing) history.steps.push({edits:wordEdits,focus:activeSegment.id});
        history.typing=typing;
        const next={...wordEdits};
        for(const change of editedRanges)
          if(change.wordIndex<=last && change.endWordIndex>=first) delete next[change.wordIndex];
        for(const row of rows) {
          const original=baseSegments.find(seg=>seg.first===row.first && seg.last===row.last);
          if(original?.text===row.text && !row.deleted) continue;
          const originalText=original?.text ?? words.slice(row.first,row.last+1).map(word=>word.text).join('');
          next[row.first]={wordIndex:row.first,endWordIndex:row.last,text:originalText,replacement:row.text,deleted:row.deleted===true,
            startSeconds:wordsByIndex.get(row.first).startSeconds,endSeconds:wordsByIndex.get(row.last).endSeconds};
        }
        saveWordEdits(next);setShowOriginal(false);setSelectedSegment(focus);setEditingSentence(focus);
        if(focus && focus!==activeSegment.id && masterPlayer.current){
          segmentEnd.current=null;masterPlayer.current.pause();
          masterPlayer.current.currentTime=wordsByIndex.get(rows.at(-1).first).startSeconds;
        }
      };
      const splitSentence = () => {
        const input=sentenceInput.current;
        if(!editing || !input || activeSegment.words.length<2 || input.selectionStart!==input.selectionEnd) return;
        const left=input.value.slice(0,input.selectionStart), right=input.value.slice(input.selectionStart);
        if(!left.trim()||!right.trim())return;
        const cut=activeSegment.words[splitSubtitleAtCaret(activeSegment.words,left,right)].wordIndex;
        updateSentences(activeSegment.first,activeSegment.last,[{first:activeSegment.first,last:cut-1,text:left},
          {first:cut,last:activeSegment.last,text:right}],'cue-'+cut);
      };
      const selectedChanges = activeSegment?.words.filter(word=>Object.hasOwn(wordEdits,word.wordIndex)) ?? [];
      const separator = ['', ' '].find(sep => activeSegment?.words.map(word => word.text).join(sep) === activeSegment?.text);
      const draftText = activeSegment && separator !== undefined
        ? activeSegment.words.map(word => wordEdits[word.wordIndex]?.replacement ?? word.text).join(separator) : null;
      const replacements = editedWords.map(word => ({wordIndex:word.wordIndex,text:word.replacement,
        ...(word.endWordIndex===undefined?{}:{endWordIndex:word.endWordIndex})}));
      const subtitleInputValid = validSubtitleReplacements(replacements,lineLimit) && editedRanges.every(row=>row.deleted || !!row.replacement.trim());
      const completed = work.versions.find(item => item.version === work.selectedVersion)?.completedAt;
      const status = value => ["complete", "incomplete", "ready", "blocked", "passed", "failed", "unknown", "unavailable", "unverified"].includes(value)
        ? t(value) : value === "verified" ? t("verified") : value;
      const asset = item => h("li", { key: item.relativePath }, item.relativePath,
        h("p", { className: "bsdr-hash" }, item.sha256),
        item.bytes === null ? null : h("small", null, formatBytes(item.bytes)));
      // Categories are explicit Host evidence; historic unclassified rows stay unknown.
      const diagnosticItems = (work.diagnostics?.items ?? []).filter(item =>
        (["environment", "regression", "execution"].includes(item.category) ? item.category : "unknown") === diagnosticTab);
      const selectedStatus = work.versions.find(item => item.version === work.selectedVersion)?.status;
      const recordedPublications = work.publishing?.items ?? [];
      const publicationRows = new Map();
      for (const item of recordedPublications) publicationRows.set(canonical([item.platform, item.account]), item);
      // Older delivery cards can hold a version-bound platform report without a native intent row.
      for(const row of work.record?.platforms??[]){
        const platform=row.platform??Object.keys(PUBLISH_PLATFORM_NAMES).find(key=>PUBLISH_PLATFORM_NAMES[key]===row.name);
        if(!platform||recordedPublications.some(item=>item.platform===platform))continue;
        const status=({'未要求发布':'NOT_REQUESTED','未提交':'NO_PUBLICATION_EVIDENCE','已提交，非最终公开状态':'SUBMITTED',
          '审核中，非最终公开状态':'UNDER_REVIEW','已发布并完成最终公开核验':'PUBLISHED_VERIFIED','平台已拒绝':'REJECTED',
          '最终状态核验受阻':'VERIFICATION_BLOCKED','状态未知':'UNKNOWN'})[row.status]??row.status;
        const item={platform,account:row.account_id??row.account,status,at:validIsoTimestamp(row.observed_at)?row.observed_at:null,
          videoSha256:row.submitted_video_sha256??row.video_sha256,managementVerification:status==='PUBLISHED_VERIFIED'?status:null,
          evidenceId:row.evidence?.call_id??row.evidence?.sha256};
        publicationRows.set(canonical([platform,item.account]),item);
      }
      const localPlatforms = new Set([...Object.keys(work.publishing?.plannedCopy ?? {}),
        ...(work.delivery?.artifacts ?? []).flatMap(item => item.platform && Object.hasOwn(PUBLISH_PLATFORM_NAMES, item.platform) ? [item.platform] : [])]);
      for (const platform of localPlatforms) {
        if (![...publicationRows.values()].some(item => item.platform === platform))
          publicationRows.set(canonical([platform, null]), { platform, status: 'NO_PUBLICATION_EVIDENCE' });
      }
      const publicationItems = [...publicationRows.values()];
      const verifiedCovers = tab==='delivery' && delivery?.state==='verified' && delivery.key===deliveryKey ?
        (work.delivery?.artifacts ?? []).filter(asset=>asset.role==='cover' && (asset.declarationKind??'cover')==='cover' && Object.hasOwn(PUBLISH_PLATFORM_NAMES,asset.platform) &&
          ['vertical','horizontal'].includes(asset.orientation)).flatMap(asset=>{
          const file=delivery.files.find(row=>row.relativePath===asset.relativePath && row.sha256===asset.sha256 &&
            ['image/png','image/jpeg','image/webp'].includes(row.mime));
          return file && !delivery.rejected?.some(row=>row.relativePath===asset.relativePath&&row.sha256===asset.sha256) ? [{asset,file}]:[];
        }) : [];
      const publicationFacts = entries => h('dl', {className:'bsdr-overview-facts'},
        entries.filter(([, value]) => value).map(([label, value]) =>
          h('div', {key:label}, h('dt', null, t(label)), h('dd', null, value))));
      const publicationDraft = item => {
        const copy = item?.preview?.copy ?? work.publishing?.plannedCopy?.[item?.platform] ?? {};
        return [t('publishDraftHeading'), t('recordTitle') + ' ' + (work.displayId || work.workId) + ' (' + work.workId + ') · V' + work.selectedVersion,
          t('publishing') + '：' + (PUBLISH_PLATFORM_NAMES[item?.platform] ?? item?.platform ?? ''),
          t(item?.platform === 'wechat_channels' ? 'shortTitle' : 'publishTitle') + '：' + (copy.shortTitle ?? copy.title ?? ''),
          ...(item?.platform === 'douyin' ? [t('publishLead') + '：' + (copy.lead ?? '')] : []),
          t('publishDescription') + '：' + (copy.description ?? ''),
          t('account') + '：' + (item?.account ?? ''),
          t('publishVisibility') + '：' + (item?.preview?.visibility ?? item?.visibility ?? '')].join('\n');
      };
      const editPublication = item => h(SourceConversationLink, { workId: work.workId, version: work.selectedVersion,
        readSourceConversation, returnSource, t, prompt: publicationDraft(item) });
      const operationHistory = Array.isArray(work.identities?.workOperations) ? work.identities.workOperations : [];
      const operations = operationHistory.filter(item =>
        productionObject(item) && ['repair', 'reviseSubtitle'].includes(item.request?.action) && item.request?.workId === work.workId
        && item.request?.operationId === item.operationId && item.request?.version === item.baseVersion
        && productionText(item.operationId) && productionSha(item.requestDigest) && Number.isSafeInteger(item.baseVersion)
        && Number.isSafeInteger(item.resultVersion) && item.resultVersion > item.baseVersion
        && work.versions.some(v => v.version === item.baseVersion) && work.versions.some(v => v.version === item.resultVersion && v.status === item.status));
      const canCheckRecorded = item => operations.includes(item) && productionText(ownerEpoch) && work.sourceSessionAvailable
        && (item.request.action !== 'reviseSubtitle' || validSubtitleReplacements(item.request.replacements))
        && !subtitleUncertain && !renderUncertain && !Object.keys(wordEdits).length && ['RESERVED', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(item.status)
        && operationHistory.filter(entry => entry?.operationId === item.operationId).length === 1
        && work.progress.actions.find(entry => entry.action === item.request.action)?.enabled === true;
      return h("article", { className: "bsdr-card bsdr-work-detail" },
        h("header", { className: "bsdr-work-heading" },
          h('div', { className: 'bsdr-work-identity' },
            h("h3", null, workTitle(work, t)),
            h("p", { className: "bsdr-work-meta" }, (work.displayId || work.workId) +
              (validWorkVersion(work.selectedVersion) ? "-V" + work.selectedVersion : ' · ' + t('versionMissing')),
              ' · ', t("createdAt") + ": " + readableTime(work.createdAt, t))),
          h(SourceConversationLink, { workId: work.workId, version: work.selectedVersion, readSourceConversation, returnSource, t })),
        h("div", { className: "bsdr-versions", role: "group", "aria-label": t("version"), tabIndex: -1, ref: versionPicker }, work.versions.map((item, index) =>
          h("button", { key: item.version ?? 'unknown-' + index, type: "button", "aria-pressed": item.version === work.selectedVersion,
            'aria-label': 'V' + item.version + ' · ' + (item.version === work.selectedVersion ? t('currentVersionLabel') + ' · ' : '')
              + (item.version === work.selectedVersion && versionCommitUnknown ? t('commitUnknownState') : workState(item.status,t)),
            title: workState(item.status,t),
            "data-state": item.status === "FAILED" ? "failed" : undefined,
            disabled: !validWorkVersion(item.version) || actionBusy || musicBusy || musicPending || subtitleUncertain || renderUncertain, onClick: () => {
              if (item.version !== work.selectedVersion && musicGuard.current()) {
                setVersion(item.version); onVersionChange?.(workId, item.version);
              }
            } }, [validWorkVersion(item.version) ? 'V' + item.version : t('versionMissing'),
              item.version === work.selectedVersion && t('viewedShort'),
              item.version === work.selectedVersion && versionCommitUnknown ? t('commitUnknownState') :
                item.status !== 'COMPLETED' && workState(item.status,t)].filter(Boolean).join(' · ')))),
        h("div", { className: "bsdr-tabs", role: "tablist", "aria-label": t("videoCards") }, tabs.map(key =>
          h("button", { key, type: "button", role: "tab", id: id + "-" + key, "aria-selected": key === tab,
            "aria-controls": id + "-panel", tabIndex: key === tab ? 0 : -1, onClick: () => selectTab(key),
            onKeyDown: event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
                (tabs.indexOf(key) + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
              selectTab(tabs[next]); document.getElementById(id + "-" + tabs[next])?.focus();
            } }, t(key)))),
        h("div", { className: "bsdr-work-panel", role: "tabpanel", id: id + "-panel", "aria-labelledby": id + "-" + tab },
          work.sections?.[section]==='loading'?h('p',{role:'status'},t('validating')+' · '+t(tab)):null,
          slow?h('p',{role:'status'},t('metadataSlow')+' ('+slow+')'):null,
          error?h('div',{role:'alert'},t('detailFailed')+': '+error,h('button',{type:'button',onClick:()=>setRevision(value=>value+1)},t('retryRead'))):null,
          sectionError?.section===section&&work.sections?.[section]==='error'?h('div',{role:'alert'},sectionError.message,
            h('button',{type:'button',onClick:()=>setSectionRetry(value=>value+1)},t('retryRead'))):null,
          h('div', { className: 'bsdr-overview', hidden: tab !== 'overview' }, h(WorkMusic, {
            key: work.workId + ':' + work.selectedVersion + ':' + ownerEpoch, t, work, ownerEpoch, prepareWorkMusic, musicDrafts, coverOpen,
            disabled: actionBusy || subtitleUncertain || renderUncertain || versionCommitUnknown, subtitleDirty: Object.keys(wordEdits).length > 0, subtitleUncertain, renderUncertain,
            operation: actionOperation, leaveMusic: musicGuard, onBusy: setMusicBusy, onPending: setMusicPending,
            actions: tab === 'overview' ? [
              h('button', { key: 'video', type: 'button', disabled: !canViewVideo, onClick: () => overviewPlayer.current?.focus() }, t('viewFinalVideo')),
              h('button', { key: 'versions', type: 'button', onClick: () => versionPicker.current?.focus() }, t('versionHistory')),
              h('button', { key: 'publication', type: 'button', className: 'bsdr-primary-action', onClick: event => {
                selectTab('publishing'); event.currentTarget.ownerDocument.getElementById(id + '-publishing')?.focus();
              } }, t('viewPublishingResults')),
            ] : null,
            onChanged: nextVersion => { setVersion(nextVersion); setRevision(value => value + 1); onChanged?.(workId, nextVersion); }
          }, tab === "overview" ? h(React.Fragment, null,
            h('div', { className: 'bsdr-overview-grid' },
              h('div', { className: 'bsdr-overview-media' }, h(WorkVideoPreview, { video, work, delivery, deliveryKey, reverifyFiles, playerRef: overviewPlayer, t,
                onLoadedMetadata: event => { const { videoWidth, videoHeight, duration } = event.currentTarget;
                  if (videoWidth > 0 && videoHeight > 0)
                    setPreviewSpecs({ key: deliveryKey, sha256: video.sha256, width: videoWidth, height: videoHeight,
                      duration: Number.isFinite(duration) ? Math.round(duration * 10) / 10 : null }); } })),
              h(WorkSummary, { work, publicationItems, verification:delivery?.key===deliveryKey?delivery:null, t, previewSpecs: previewSpecs?.key === deliveryKey && previewSpecs.sha256 === video?.sha256 ? previewSpecs : null })),
            publicationItems.some(item => ['UNKNOWN', 'VERIFICATION_BLOCKED'].includes(item.status)) ?
              h('p', { className: 'bsdr-publication-warning', role: 'status' }, t('publicationNeedsReview')) : null,
            h('p', { className: 'bsdr-work-meta' }, t('completedAt') + ': ' + (completed ? readableTime(completed, t) : t('notCompleted')),
              lastSuccessfulRead ? ' · ' + t('lastReadSuccess') + ' ' + readableTime(lastSuccessfulRead, t) : null),
            h(WorkCoverEditor,{key:work.workId+':'+work.selectedVersion+':'+ownerEpoch,work,ownerEpoch,openWorkCover,
              disabled:actionBusy||musicBusy||musicPending||subtitleUncertain||renderUncertain||versionCommitUnknown,
              operation:actionOperation,onBusy:setMusicBusy,onPending:setMusicPending,onOpen:setCoverOpen,
              onChanged:next=>{setCoverOpen(false);setVersion(next);setRevision(v=>v+1);onChanged?.(workId,next);}}),
            h(OriginalRecoveryPanel,{key:work.workId+':'+ownerEpoch,sessionId:work.sourceSessionId,disabled:versionCommitUnknown||actionBusy||musicBusy||musicPending||subtitleUncertain||renderUncertain,readWorks,openList:(id,number)=>{if(musicGuard.current()){setVersion(number);setRevision(v=>v+1);onVersionChange?.(id,number);}}}),
            // D7-VC (D7-1): the post-process is its own line under the playable source (SNAPSHOT-CONTRACT §3).
            h(PostprocessLine, { key: work.workId + ':' + work.selectedVersion, value: postprocess, workId: work.workId, ownerEpoch, readWorks,
              disabled: versionCommitUnknown || actionBusy || musicBusy || musicPending || subtitleUncertain || renderUncertain,
              legacyRecovery: productionObject(work.postprocess), sentAttempts: sentPostprocess.current,
              // Never while a later version of this work is unsettled (in flight or commit unknown).
              laterUnsettled: Boolean(postprocess) && work.versions.some(item => validWorkVersion(item.version) && item.version > postprocess.sourceNumber
                && !['COMPLETED', 'FAILED'].includes(item.status)),
              onShowVersion: number => { if (validWorkVersion(number) && number !== work.selectedVersion && musicGuard.current()) { setVersion(number); onVersionChange?.(workId, number); } },
              onChanged: () => { setRevision(value => value + 1); onChanged?.(workId, work.selectedVersion); } }),
            // D4-VC: an unknown commit is shown as unknown, never as processing or done; a failure shows its safe code.
            versionCommitUnknown ? h('section', { className: 'bsdr-commit-unknown', role: 'status' },
              h('p', null, t('commitUnknownState') + ' · ' + t('commitUnknownNote'))) : null,
            ['FAILED','POSTPROCESS_FAILED'].includes(selectedStatus) && failureCodeOf(work) ? h('p', { role: 'alert' }, t('failureReason') + ': '
              + editingFailureText(failureCodeOf(work), { stage: work.outcome?.partialMedia?.failedStage ?? work.progress?.stage }, t)) : null,
            h(WorkOutcome, { value: work.outcome, status: selectedStatus, version: work.selectedVersion, t, showVersionStatus: !versionCommitUnknown }),
            selectedStatus === 'COMPLETED' ? h(TechnicalQc, { work, t }) : null,
            record && work.outcome === undefined ? h("p", null, (deliveredSourceRecord(record) ? recordText(record)[1] : null) ?? SELECTED_PLATFORM_TEXT[record.status]?.[1] ?? record.summary) : null) : null)),
          h('div', { className: 'bsdr-work-scroll', hidden: tab === 'overview' },
          tab === "diagnostics" ? h("div", { className: "bsdr-tabs" }, ["environment", "regression", "execution", "unknown"].map(key =>
            h("button", { key, type: "button", "aria-pressed": diagnosticTab === key, onClick: () => setDiagnosticTab(key) }, t(key === "unknown" ? "uncategorized" : key)))) : null,
          // Kept mounted once opened, so a tab switch never drops unsaved plan edits.
          work.planAvailable === true && (tab === "plan" || planVisited) ? h('div', { hidden: tab !== "plan" },
            h(WorkPlanEditor, { key: work.workId + ':' + ownerEpoch, t, workId: work.workId, ownerEpoch, readWorks })) : null,
          tab === "readiness" ? work.generation ? h(GenerationReadiness, { value: work.readiness, t })
            : work.readiness?.state === "known" && work.readiness.checks ? h("dl", {className:'bsdr-readiness-checks'},
            ["filled", "local", "verified"].map(key => {
              const check = work.readiness.checks[key];
              return h("div", { key }, h("dt", null, t(key)), h("dd", null, status(check.state),
                check.reasons.map((value, index) => h(EvidenceReason, { key: index, code:value,t })),
                key === "verified" && check.state === "verified" ? h("p", null,
                  t("checkedAt") + ": " + (check.checkedAt ?? t("unknown")), " · ",
                  t("evidenceScope") + ": " + (check.scope ?? t("unknown")), " · ",
                  t("evidenceId") + ": " + (check.evidenceId ?? t("unknown"))) : null));
            })) : h(EvidenceReason,{code:work.readiness?.reason??'NO_VERIFIED_READINESS',t}) : null,
          tab === 'progress' && work.sections?.progress==='ready' ? h('details',null,h('summary',null,t('sourceTask')),
            !work.taskReport && work.sourceTaskId ? h('p',null,work.sourceTaskId) : null,
            h(WorkTaskReport, { report: work.taskReport, sourceSessionId: work.sourceSessionId,
            workId: work.workId, version: work.selectedVersion, ownerEpoch, readWorks, stopAttempts: sentTaskStops.current,
            stopReady: work.sections?.progress === 'ready',
            onReport: (report, binding) => setWork(current => current?.workId === work.workId && current.selectedVersion === work.selectedVersion
              && current.taskReport?.task?.sessionId === report.task.sessionId && current.taskReport.task.taskId === report.task.taskId
              && current.taskReport.stopBinding === binding && taskRunContinues(current.taskReport, report)
              ? { ...current, taskReport: report } : current),
            onRefresh: () => { setWork(current => current && ({ ...current,
              ...(current.taskReport ? { taskReport: { ...current.taskReport, stopBinding: null } } : {}),
              sections: { ...current.sections, progress: 'unknown' } })); setSectionRetry(value => value + 1); } })) : null,
          tab==='progress' ? h('section',{'aria-label':t('effects')},h('h4',null,t('effects')),
            h('dl',{className:'bsdr-overview-facts'},[['model','effectModel'],['encoding','effectEncode'],['upload','effectUpload'],['submit','effectSubmit']].map(([key,label])=>{
              const state=work.progress.effects?.[key];
              return h('div',{key},h('dt',null,t(label)),h('dd',null,t(state===true?'effectRecorded':state===false?'effectNone':'unknown')));
            }))) : null,
          tab === "progress" ? work.generation
            ? h(GenerationWorkProgress, { key: work.workId + ':' + work.selectedVersion + ':' + ownerEpoch,
              initial: work.generation, workId: work.workId, version: work.selectedVersion, ownerEpoch, readWorks, actions: generationActions,
              onStateChange: () => {setRevision(value=>value+1);onChanged?.(workId,work.selectedVersion);} })
            : h("div", null, work.progress.state==='COMPLETED' && work.progress.stage==='LOCAL_RENDER_COMPLETED' ? null : h("p", null, workState(work.progress.state,t)),
            h(StageEvidence,{value:work.progress.stage,t}),
            failureCodeOf(work) ? h(EvidenceReason,{code:failureCodeOf(work),context:{stage:work.progress.stage},t}) : null,
            !work.generation && work.progress.providerTaskId ? h("p", null, t("providerTask") + ": " + work.progress.providerTaskId) : null,
            work.sections?.progress==='ready' ? h('p',null,t(work.progress.actions.some(item=>item.action==='resumeGeneration'&&item.enabled)?'resumeAvailable':'resumeUnavailable')):null,
            h('details',null,h('summary',null,t('operationAvailability')),work.progress.actions.filter(action => !action.enabled && action.reason).map(action =>
              h('div',{key:action.action},h('strong',null,t(action.action)),h(EvidenceReason,{code:action.reason,t}))))) : null,
          tab === "proofreading" ? h("section", {className:'bsdr-proof'},
            activeSegment ? h('div',{className:'bsdr-proof-grid'},
              h('section',{className:'bsdr-timeline'},
                h('header',null,h('h4',null,t('subtitleTimeline')),work.proofread.paging ?
                  h('small',null,t('loadedDialogue')+' '+words.length+'/'+work.proofread.paging.total):null),
                h('div',{className:'bsdr-segments',role:'group','aria-label':t('subtitleTimeline')},
                  segments.map((segment,index)=>editing && segment===activeSegment
                    ? h('div',{className:'bsdr-sentence-editor',key:segment.id},
                      h('small',null,index+1),h('time',null,qcTime(segment.start)+'–'+qcTime(segment.end)),
                      h('input',{type:'text',ref:sentenceInput,autoFocus:true,'aria-label':t('editSentence')+' '+(index+1),
                        value:segment.text,disabled:editingLocked,
                        'aria-invalid':!segment.text.trim() || [...segment.text].length>lineLimit,
                        onChange:event=>updateSentences(segment.first,segment.last,[{...segment,text:event.target.value}],segment.id),
                        onKeyDown:event=>{
                          if(event.nativeEvent?.isComposing || event.nativeEvent?.keyCode===229)return;
                          if(event.key==='Enter'){event.preventDefault();splitSentence();}
                          if(event.key==='Escape'){event.preventDefault();setEditingSentence(null);}
                        }}))
                    : h('button',{key:segment.id,type:'button','aria-pressed':segment===activeSegment,
                        onClick:()=>selectSegment(segment)},
                      h('small',null,index+1),h('time',null,qcTime(segment.start)+'–'+qcTime(segment.end)),
                      h('span',null,segment.text),segment.changed || segment.words.some(word=>Object.hasOwn(wordEdits,word.wordIndex)) ? h('b',null,'✎'):null))),
                editing ? h('div',{className:'bsdr-sentence-tools'},
                  h('small',null,[...activeSegment.text].length+' / '+lineLimit),
                  h('button',{type:'button',disabled:editingLocked||!canMerge,onClick:()=>updateSentences(activeSegment.first,nextSegment.last,
                    [{first:activeSegment.first,last:nextSegment.last,text:activeSegment.text+nextSegment.text}],activeSegment.id)},t('mergeNext')),
                  h('button',{type:'button',disabled:editingLocked||activeSegment.words.length<2,
                    onMouseDown:e=>e.preventDefault(),onClick:splitSentence},t('splitSentence')),
                  h('button',{type:'button',disabled:editingLocked,onClick:()=>updateSentences(activeSegment.first,activeSegment.last,
                    [{...activeSegment,text:'',deleted:true}],null)},t('deleteSentence'))) : null,
                work.proofread.paging?.nextOffset != null ? h('button',{type:'button',disabled:work.sections?.proofreading==='loading',
                  onClick:()=>setProofreadOffset(work.proofread.paging.nextOffset)},t('loadMoreDialogue')):null,
                !editedRanges.length ? h(sentenceMode?'details':'fieldset',{className:'bsdr-words'},
                  h(sentenceMode?'summary':'legend',null,t(sentenceMode?'wordDetails':'selectedWords')),
                  activeSegment.words.map(word=>h('label',{key:word.wordIndex,title:qcTime(word.startSeconds)+'–'+qcTime(word.endSeconds)},
                    h("input", { type: "text", "aria-label": t("word") + " " + (word.wordIndex + 1), maxLength: 240, readOnly: work.proofread.revisionTarget !== undefined,
                  disabled: !validWorkVersion(work.selectedVersion) || actionBusy || musicBusy || musicPending || subtitleUncertain || renderUncertain,
                  'aria-invalid': Object.hasOwn(wordEdits, word.wordIndex) && !validSubtitleText(wordEdits[word.wordIndex].replacement),
                  'aria-describedby': replacements.length && !subtitleInputValid ? id + '-subtitle-error' : undefined,
                  value: wordEdits[word.wordIndex]?.replacement ?? word.text, onChange: event => {
                    const value = event.target.value, next = { ...wordEdits };
                    if (value === word.text) delete next[word.wordIndex];
                    else next[word.wordIndex] = { ...word, replacement: value };
                    saveWordEdits(next);
                  } })))) : null),
              h('section',{className:'bsdr-segment-preview','aria-label':t('segmentPreview')},
                h('h4',null,t('segmentPreview')),
                masterFile ? h(WorkVideo,{playerRef:masterPlayer,controls:true,preload:'metadata',className:'bsdr-work-preview',
                  'aria-label':t('sourceAudio'),src:masterFile.downloadUrl,
                  onTimeUpdate:event=>{if(segmentEnd.current!==null && event.currentTarget.currentTime>=segmentEnd.current){
                    const end=segmentEnd.current;segmentEnd.current=null;event.currentTarget.pause();event.currentTarget.currentTime=end;}}}):h('p',null,t('previewUnavailable')),
                h('div',{className:'bsdr-preview-controls'},h('time',null,qcTime(activeSegment.start)+'–'+qcTime(activeSegment.end)),
                  h('button',{type:'button',disabled:!masterFile,onClick:()=>{
                    const player=masterPlayer.current;
                    if(player){setPlayFailed(false);player.currentTime=activeSegment.start;segmentEnd.current=activeSegment.end;
                      player.play().catch(()=>{segmentEnd.current=null;setPlayFailed(true);});}
                  }},t('playSegment'))),
                playFailed ? h('p',{role:'status'},t('previewUnavailable')) : null,
                selectedChanges.length ? h('div',{className:'bsdr-preview-controls'},
                  h('button',{type:'button','aria-pressed':showOriginal,onClick:()=>setShowOriginal(true)},t('beforeText')),
                  h('button',{type:'button','aria-pressed':!showOriginal,onClick:()=>setShowOriginal(false)},t('afterText'))) : null,
                sentenceMode && !legacyDraft ? h('p',{className:'bsdr-selected-text'},showOriginal && activeSegment.changed ? activeSegment.original : activeSegment.text)
                  : selectedChanges.length && !showOriginal && draftText === null
                  ? h('div',{className:'bsdr-selected-text'},selectedChanges.map(word=>h('div',{key:word.wordIndex},
                      h('del',null,word.text),' → ',h('ins',null,wordEdits[word.wordIndex].replacement))))
                  : h('p',{className:'bsdr-selected-text'},selectedChanges.length && !showOriginal ? draftText : activeSegment.text),
                replacements.length ? h('section',{className:'bsdr-diff','aria-label':t('subtitleDiff')},
                  h('h4',null,t('subtitleDiff')+' · '+replacements.length),
                  h('ul',null,editedWords.map(word=>h('li',{key:word.wordIndex},
                    h('small',null,qcTime(word.startSeconds)+'–'+qcTime(word.endSeconds)),
                    h('del',{'aria-label':t('beforeText')},word.text),h('ins',{'aria-label':t('afterText')},word.deleted?t('deletedSentence'):word.replacement))))):null)) : editedRanges.length ? h('p',{role:'status'},t('emptyTrack')) : null,
            replacements.length && !subtitleInputValid
              ? h('p', { id: id + '-subtitle-error', role: 'alert' }, sentenceMode ? t(editedRanges.some(row=>!row.deleted && !row.replacement.trim())?'emptySentence':'sentenceLength').replace('{limit}',String(lineLimit)) : t('subtitleInputInvalid')) : null,
            work.proofread.state !== 'available' && work.sections?.proofreading === 'ready'
              ? h('p', { role: 'status' }, t('timelineUnavailable'), ' ', h('code', null, work.proofread.reason)) : null,
            h('details',{className:'bsdr-proof-evidence'},h('summary',null,t('proofEvidence')),
            work.proofread.master ? h(React.Fragment, null, h("h4", null, t("originalMaster")), h("ul", null, asset(work.proofread.master))) : null,
            work.proofread.transcripts.length ? h(React.Fragment, null, h("h4", null, t("transcripts")),
              h("ul", null, work.proofread.transcripts.map(asset))) : null,
            h("ul", null, work.proofread.checks.map(check => h("li", { key: check.code },
              check.code + ": " + status(check.state), check.reason ? h("p", null, check.reason) : null))))) : null,
          tab === 'publishing' && work.sections?.publishing === 'ready' ? h(React.Fragment, null,
            h('p', {className:'bsdr-work-meta'}, 'V' + work.selectedVersion,
              work.publicationReadAt ? h(React.Fragment, null, ' · ', t('publicationRecordsReadAt'), ' ',
                h('time', {dateTime:work.publicationReadAt,'aria-label':t('publicationRecordsReadAt')}, readableTime(work.publicationReadAt,t))) : null),
            publicationItems.length ? h('ul', { className: 'bsdr-publication-rows' }, publicationItems.map(item => {
              const copy = item.preview?.copy ?? work.publishing?.plannedCopy?.[item.platform];
              const publishedVideo = item.videoSha256 ?? item.preview?.video?.sha256;
              return h('li', { key: canonical([item.platform, item.account]) },
                h('h4', null, PUBLISH_PLATFORM_NAMES[item.platform] ?? item.platform ?? t('unknown')),
                h('p', null, publicationStatusText(item.status, t)),
                publicationFacts([['account', item.account], ['publishVisibility', item.preview?.visibility ?? item.visibility],
                  [item.platform === 'wechat_channels' ? 'shortTitle' : 'publishTitle', copy?.shortTitle ?? copy?.title],
                  ['publishDescription', copy?.description ?? copy?.text], ['publishTopics', copy?.topics?.join(' ')]]),
                item.reason && item.reason!==item.status ? h(EvidenceReason,{code:item.reason,t}) : null,
                h('details', null, h('summary',null,t('publicationDetails')),
                  publicationFacts([['managementVerification', item.managementVerification ? publicationStatusText(item.managementVerification,t) : t('notVerified')],
                    ['publishIntent',item.intentId], ['observedAt',item.at ? readableTime(item.at,t) : null], ['evidenceId', item.evidenceId],
                    [publishedVideo ? 'publicationVideo' : 'localFinal', publishedVideo || video?.sha256]]),
                item.preview?.state === 'available' || item.preview?.state === 'partial'
                  ? h(PublicationPreview, { work, item, t })
                  : h('div', { className: 'bsdr-publication-covers' }, (work.delivery?.artifacts ?? []).filter(asset =>
                    asset.platform === item.platform && asset.role === 'cover' && (asset.declarationKind??'cover')==='cover').map(asset => {
                      const file = files.find(candidate => candidate.sha256 === asset.sha256 && candidate.relativePath === asset.relativePath);
                      return h('figure', { key: asset.relativePath },
                        file ? h('img', { src: file.downloadUrl, alt: t(asset.orientation), loading: 'lazy' }) : null,
                        h('figcaption', null, t(asset.orientation), ' · ', h('code', null, asset.sha256.slice(0, 12))));
                    }))),
                copyChangeAllowed(item, recordedPublications) ? editPublication(item) :
                  h('p', { className: 'bsdr-publish-copy-hint' }, t(publishCopyHintKey(item.status))));
            })) : h(React.Fragment, null, h('p', null, publicationStatusText(work.publishing?.reason,t)), editPublication(null))) : null,
          tab === "diagnostics" && work.sections?.progress==='ready' ? h("div", null,
            !diagnosticItems.length ? h('p', null, t(work.diagnostics?.items?.length ? 'noDiagnosticsInCategory' : 'noRecordedDiagnostics')) : null,
            diagnosticTab === "regression" ? h(React.Fragment, null,
              h(StageEvidence,{value:work.progress.stage,t}),
              work.availableVersion!==work.selectedVersion && validWorkVersion(work.availableVersion)
                ? h('p', null, t('preservedVersion') + ': V' + work.availableVersion) : null,
              operations.length ? h('section', null, h('h4',null,t('repairHistory')),operations.map((item, index) => h('details', { key: item.operationId + ':' + index },
                h('summary', null,'V' + item.baseVersion + ' → V' + item.resultVersion + ' · ' + (versionCommitUnknown && item.resultVersion === work.selectedVersion ? t('commitUnknownState') : workState(item.status, t))),
                h(RequestScope, { item, t }), h(WorkOutcome, { value: item.outcome, status: item.status, version: item.resultVersion, t }),
                h('button', { type: 'button', disabled: actionBusy || musicBusy || musicPending || versionCommitUnknown || !canCheckRecorded(item),
                  title: t(canCheckRecorded(item) ? 'checkRecordedHint' : 'recordedUnavailable'),
                  onClick: () => { void invoke(item.request.action, {}, item); } }, t('checkRecordedOperation'))))) : null,
              h('details', null, h('summary', null, t('currentChecks')),
              work.proofread.checks.length ? h('ul', null, work.proofread.checks.map(check => h('li', { key: check.code },
                rejectionCode(check.code) && t(check.code)===check.code ? h(EvidenceReason,{code:check.code,t,label:t('recordedCheck')+': '+status(check.state)})
                  : t(check.code) + ': ' + status(check.state),
                check.reason ? h(EvidenceReason,{code:check.reason,t,informational:true}) : null))) : h('p', null, t('unknownSection')),
              h(WorkOutcome, { value: work.outcome, status: selectedStatus, version: work.selectedVersion, t, unknownKey: 'verificationUnknown' })),
              work.progress.actions.some(item=>item.reason) ? h('details',null,h('summary',null,t('suggestedAction')),
                work.progress.actions.filter(item => item.reason).map(item => h('div', { key: item.action }, t(item.action), h(EvidenceReason,{code:item.reason,t})))) : null) : null,
            diagnosticItems.length ? h("ul", {className:'bsdr-diagnostic-list'}, diagnosticItems.map((item, index) => h("li", { key: item.eventId ?? index },
              // D4-VC: failures read as Chinese text with the safe code, never the raw code alone.
              h('strong',null,t('diagnosticKind_' + item.kind) === 'diagnosticKind_' + item.kind ? item.kind : t('diagnosticKind_' + item.kind)),
              h(EvidenceReason,{code:item.code,context:item.details,informational:!['failed','submission_unknown'].includes(item.kind),t}),
              h("p", null, readableTime(item.at, t)),
              work.sourceTaskId ? h('p', null, t('sourceTask') + ' ' + work.sourceTaskId) : null,
              h(StageEvidence,{value:item.details?.stage,t}),
              item.eventId ? h('small', null, t('evidenceId') + ' ' + item.eventId) : null,
              item.message ? h('p', null, item.message) : null,
              h('p',null,t('diagnosticRedacted')),
              work.sourceSessionAvailable ? h(SourceConversationLink,{workId:work.workId,version:work.selectedVersion,readSourceConversation,returnSource,t}):
                h('p',null,t('SOURCE_SESSION_UNAVAILABLE'))))) : null) : null,
          tab === "delivery" ? h(React.Fragment, null,
            h("p", { role: delivery?.state === 'rejected' || delivery?.rejected?.length ? "alert" : "status" }, deliveryStatusText(delivery, deliveryKey, t)),
            verifiedCovers.length ? h('section',{'aria-label':t('verifiedCovers')},h('h4',null,t('verifiedCovers')),
              h('div',{className:'bsdr-cover-gallery'},verifiedCovers.map(({asset,file})=>{
                const label=PUBLISH_PLATFORM_NAMES[asset.platform]+' · '+t(asset.orientation);
                return h('figure',{key:file.token},h('img',{src:file.downloadUrl,alt:label,loading:'lazy',decoding:'async'}),h('figcaption',null,label));
              }))) : null,
            h('div',{className:'bsdr-delivery-facts'},h(TechnicalQc,{work,t}),h(VersionEvidence,{work,publicationItems,t})),
            delivery?.state === 'verified' && delivery.key === deliveryKey && delivery.files.length ? h("ul", null, delivery.files.map(file => {
              const declared = work.delivery?.artifacts?.find(item => item.sha256 === file.sha256 && item.relativePath === file.relativePath);
              return h('li', { key: file.token },
              h('strong', null, file.name),
              h('p', null, [t(declared?.declarationKind ?? declared?.kind ?? file.kind), declared?.platform && (PUBLISH_PLATFORM_NAMES[declared.platform] ?? declared.platform),
                declared?.orientation && t(declared.orientation), Number.isSafeInteger(file.bytes) ? formatBytes(file.bytes) : null,
                t('verifiedFile')].filter(Boolean).join(' · ')),
              h(FileDetails, {path:file.relativePath, sha256:file.sha256, t}),
              h("div", { className: "bsdr-file-actions" }, deliveryFileActions(file, delivery, deliveryKey).map(action =>
                h("button", { key: action, type: "button", disabled: fileBusy, onClick: () => { void fileAction(file, action); } },
                  t({ open: 'open', quicktime: 'quicktime', save: 'download', finder: 'finder' }[action])))));
            })) : delivery?.state === 'verified' ? h("p", null, t("filesUnavailable")) : null,
            delivery?.state === 'verified' && delivery.key === deliveryKey && delivery.rejected?.length ? h("ul", { className: "bsdr-rejected-files", "aria-label": t('deliveryFileRejected') },
              delivery.rejected.map(row => h("li", { key: row.relativePath + ':' + row.sha256 },
                h("strong", null, row.relativePath.split('/').at(-1) || row.relativePath),
                h(FileDetails, {path:row.relativePath, sha256:row.sha256, t}),
                h("p", { role: "note" }, deliveryRejectedFileText(row, t))))) : null,
            fileMessage ? h("p", { role: fileMessage.error ? "alert" : "status" }, fileMessage.text) : null) : null,
          null),
          tab === "progress" || tab === "proofreading" || tab === "delivery" || (tab === "diagnostics" && diagnosticTab === "regression")
            || (tab === "publishing" && publicationItems.some(item => item.platform && item.account))
            ? h('footer', { className: 'bsdr-actions' },
              tab === "delivery" ? h("button", { type: "button", disabled: fileBusy || delivery?.state === 'verifying' || !validWorkVersion(work.selectedVersion),
                onClick: reverifyFiles }, t('reverifyFiles')) : null,
              tab === "progress" && (work.postprocess||!work.generation||['COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(work.generation.status?.phase)) ? actionButton("resumeGeneration") : null,
              tab === "proofreading" ? h(React.Fragment, null,
                sentenceUndo.current?.steps.length>0 && sentenceUndo.current.key===subtitleDraftKey && !editingLocked ? h('button',{type:'button',onClick:()=>{
                  const history=sentenceUndo.current, previous=history.steps.pop();history.typing=null;saveWordEdits(previous.edits);
                  setSelectedSegment(previous.focus);setEditingSentence(previous.focus);
                }},t('undoSentence')):null,
                replacements.length && !subtitleUncertain ? h('button', { type: 'button', disabled: actionBusy, onClick: () => {sentenceUndo.current=null;saveWordEdits({});} }, t('discardSubtitleEdits')) : null,
                work.proofread.revisionTarget !== undefined ? h('button', { type: 'button', disabled: actionBusy || subtitleUncertain,
                  onClick: () => {
                    if (musicGuard.current()) {
                      setVersion(work.proofread.revisionTarget); onVersionChange?.(workId, work.proofread.revisionTarget);
                    }
                  } }, t('timelineVersion') + ' V' + work.proofread.revisionTarget)
                  : actionButton("reviseSubtitle", { replacements }, !subtitleInputValid)) : null,
              tab === "diagnostics" ? actionButton("repair") : null,
              tab === "publishing" ? publicationItems.filter(item => item.platform && item.account).map((item, index) =>
                h('div', { key: index, className: 'bsdr-publication-action' }, h('small', null, item.platform + " · " + item.account),
                  actionButton("readPublication", { platform: item.platform, account: item.account }))) : null) : null),
        error ? h("p", { role: "alert" }, t("detailFailed") + ": " + error) : null,
        tab !== "delivery" && (delivery?.state === 'rejected' || delivery?.rejected?.length) && delivery.key === deliveryKey ? h("p", { role: "alert" }, deliveryStatusText(delivery, deliveryKey, t)) : null,
        actionBusy ? h("p", { role: "status" }, t("actionRunning")) : null,
        actionMessage ? h("p", { role: actionMessage.error ? "alert" : "status" }, actionMessage.text) : null);
    }

    const inject = ["slots", "locale", "uiConversation", "remote", "remote.videoSettings", "remote.commands", "uiWorkspace", "fileUpload", "layout", "sidebarRight", "sidebarRightTabs", "sessions"];
    // BEGIN PB-01 PUBLISH CONFIRM CARD
    // Publishing previews are read-only. Native human dialogue is the only
    // confirmation path; this renderer never creates or revokes authorization.
    const PUBLISH_CARD_DATA_KEY = "baishang-publish-confirmation";
    const PUBLISH_CARD_SCHEMA = "publish-confirmation-card.v1";
    const PUBLISH_LOGIN_SCHEMA = "publish-preflight-result.v1";
    // R9A C3: a platform PB-09 stopped after the same error twice (publish_task next NEEDS_SUPPORT).
    const PUBLISH_TASK_SCHEMA = "huizuo-publish-task.v1";
    const PUBLISH_SUPPORT_ROUTE = "/api/baishang/platform-publish/support";
    const PUBLISH_SUPPORT_LIFT_CONFIRM = "LIFT_STOP_CONFIRMED";
    const PUBLISH_PLATFORM_NAMES = { douyin: "抖音", wechat_channels: "视频号", kuaishou: "快手" };
    const HEX32 = /^[0-9a-f]{32}$/;
    Object.assign(zh, { publishAuthorization: '发布授权', publishCardTitle: '发布详情（只读）', publishCardPlan: '计划发布详情',
      publishCardAccount: '账号', publishCardTitleField: '标题', publishCardShortTitle: '短标题', publishCardLead: '首句', publishCardDescription: '描述',
      publishCardTopics: '话题', publishCardCovers: '封面', publishCardVisibility: '可见范围', publishCardVideo: '视频',
      publishCardNothingYet: '在对话中回复“确认发布”或“取消本次发布”。',
      publishCardConversationNote: '当前会员记住的授权在新对话和重启后仍有效。回复“撤销发布授权”可恢复逐次确认。',
      publishCardHistorical: '这是历史发布卡，不能用于确认。请让员工在对话中重新核对当前作品和授权状态。',
      publishCardPrior: '这条作品已有发布记录，再次发布可能重复。要接着原任务，请让员工续接原任务。',
      publishLoginTitle: '发布前需要登录', publishLoginChromeTitle: '发布浏览器未打开',
      publishLoginNothingYet: '在所有选中的平台都登录之前，不会上传到任何平台；登录后会自动继续，不需要再说一遍。',
      publishLoginNotAutomatic: '在所有选中的平台都登录之前，不会上传到任何平台。登录后，计划下次运行时会继续；也可以登录后告诉员工继续。' });
    Object.assign(en, { publishAuthorization: 'Publishing consent', publishCardTitle: 'Publishing details (read-only)', publishCardPlan: 'Scheduled publishing details',
      publishCardAccount: 'Account', publishCardTitleField: 'Title', publishCardShortTitle: 'Short title', publishCardLead: 'Lead', publishCardDescription: 'Description',
      publishCardTopics: 'Topics', publishCardCovers: 'Covers', publishCardVisibility: 'Visibility', publishCardVideo: 'Video',
      publishCardNothingYet: 'Confirm or cancel this publication in the conversation.',
      publishCardConversationNote: 'Saved consent applies to this member across conversations and restarts. Reply “撤销发布授权” to confirm each publication again.',
      publishCardHistorical: 'This is a historical card and cannot confirm a publish. Ask the employee to check the current work and authorization in the chat.',
      publishCardPrior: 'This work has previous publishing records. Publishing again may create a duplicate. Ask the employee to resume the original task when appropriate.',
      publishLoginTitle: 'Log in before publishing', publishLoginChromeTitle: 'The publishing browser is not open',
      publishLoginNothingYet: 'Nothing is uploaded to any platform until every selected platform is logged in; publishing continues by itself after you log in.',
      publishLoginNotAutomatic: 'Nothing is uploaded to any platform until every selected platform is logged in. After you log in, the next scheduled run continues, or tell the employee to continue.' });

    function publishConfirmationFromEvent(event) {
      const data = event?.data, message = data?.message;
      if (!object(event) || event.type !== "tool/result" || !Number.isSafeInteger(event.seq) || !object(message) ||
          message.isError === true || data?.error !== undefined || !Array.isArray(message.content)) return null;
      // Current sessions use a tool message; older sessions wrap one tool-result block.
      const block = message.content[0];
      const content = object(block) && block.type === "tool-result"
        ? block.isError === true ? null : block.content
        : message.role === "tool" ? message.content : null;
      if (!Array.isArray(content)) return null;
      const text = content.find(part => part?.type === "text")?.text;
      if (typeof text !== "string" || text.length > 200_000 || !(text.includes(PUBLISH_CARD_SCHEMA) || text.includes(PUBLISH_LOGIN_SCHEMA) || text.includes("CONFIRMATION_REQUIRED") || text.includes(PUBLISH_TASK_SCHEMA))) return null;
      let value;
      try { value = JSON.parse(text); } catch { return null; }
      const stops = publishSupportStops(value);
      if (stops.length && value?.status !== "CONFIRMATION_REQUIRED") return { kind: "support", stop_id: `stop-${event.seq}`, stops, seq: event.seq };
      // A new dialogue preview is display data only. Ignore any caller-supplied
      // authorization or decision flags; only the Host consumes human messages.
      if (value?.status === "CONFIRMATION_REQUIRED" && HEX32.test(value.confirmationId ?? "") &&
          object(value.preview) && Array.isArray(value.preview.items) && value.preview.items.every(object) &&
          typeof value.message === "string") {
        return { kind: "dialogue", card_id: value.confirmationId, preview: value.preview,
          message: value.message.slice(0, 2000), seq: event.seq, stops };
      }
      const card = value?.card;
      // PB-08 login card: information only (it grants nothing), so its text may come from the tool result.
      if ((value?.status === "LOGIN_REQUIRED" || value?.status === "CHROME_REQUIRED") && value.schema_version === PUBLISH_LOGIN_SCHEMA) {
        const platforms = object(value.preflight?.platforms) ? Object.entries(value.preflight.platforms)
          .filter(([platform, row]) => Object.hasOwn(PUBLISH_PLATFORM_NAMES, platform) && object(row))
          .map(([platform, row]) => ({ platform, status: String(row.status ?? "UNKNOWN").slice(0, 40),
            account_name: typeof row.account_name === "string" ? row.account_name.slice(0, 120) : null,
            login_page_opened: value.login?.opened_login_pages?.[platform] === true })) : [];
        return { login_id: typeof value.login?.login_id === "string" ? value.login.login_id.slice(0, 64) : `seq-${event.seq}`,
          kind: "login", status: value.status, message: typeof value.message === "string" ? value.message.slice(0, 400) : "", platforms, seq: event.seq,
          resumes_automatically: value.login?.resumes_automatically === true };
      }
      if (value?.status !== "CONFIRMATION_REQUIRED" || !object(card) || card.schema_version !== PUBLISH_CARD_SCHEMA ||
          !HEX32.test(card.card_id ?? "")) return null;
      // Historical pointer retained for event compatibility. It is rendered only
      // as a migration notice; no HTTP action or authorization is available.
      return { card_id: card.card_id, seq: event.seq, ...(stops.length ? { stops } : {}) };
    }

    // R9A C3: pointers only (task id, platform). Whether the platform is really stopped, the
    // words to show and the actions come from the Host, never from conversation text.
    function publishSupportStops(value) {
      const task = value?.schema_version === PUBLISH_TASK_SCHEMA ? value : value?.publish_task;
      if (!object(task) || task.schema_version !== PUBLISH_TASK_SCHEMA || !object(task.platforms)) return [];
      // The task whose stop holds this platform: a prior task marked needs_support first (a second task is
      // held by it), else this answer's task. The Host also resolves a held task to the stopped record.
      const priorTask = platform => (Array.isArray(value.prior_tasks) ? value.prior_tasks : [])
        .find(row => row?.platform === platform && row?.needs_support === true && HEX64.test(row?.task_id ?? ""))?.task_id;
      return Object.entries(task.platforms)
        .filter(([platform, row]) => Object.hasOwn(PUBLISH_PLATFORM_NAMES, platform) && object(row) && row.next === "NEEDS_SUPPORT" && row.may_have_submitted !== true)
        .map(([platform]) => ({ platform, task_id: priorTask(platform) ?? (HEX64.test(task.task_id ?? "") ? task.task_id : null) }))
        .filter(row => HEX64.test(row.task_id ?? ""));
    }

    async function postPublishSupport(body) {
      const response = await fetch(PUBLISH_SUPPORT_ROUTE, { method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) throw Object.assign(new Error(payload?.error?.message || `HTTP ${response.status}`), { code: payload?.error?.code });
      return payload.result;
    }

    // The lift is sent only after the confirm dialog's own button; nothing else builds this request.
    function publishSupportLiftRequest({ taskId, platform, confirmed }) {
      return confirmed === true ? { action: "lift", taskId, platform, confirm: PUBLISH_SUPPORT_LIFT_CONFIRM } : null;
    }

    function PublishSupportCard({ stop, sessionId, initialView = null }) {
      const [view, setView] = React.useState(initialView);
      const [state, setState] = React.useState({ summary: null, confirming: false, busy: false, message: null, error: null });
      React.useEffect(() => {
        let live = true;
        postPublishSupport({ sessionId, action: "view", taskId: stop.task_id, platform: stop.platform })
          .then(result => { if (live) setView(result); }).catch(error => { if (live) setState(s => ({ ...s, error: error.message })); });
        return () => { live = false; };
      }, [stop.task_id, stop.platform, sessionId]);
      if (!view?.stopped) return state.message ? h("p", { role: "status" }, state.message) : null;
      const words = view.text ?? {};
      const run = (body, then) => { setState(s => ({ ...s, busy: true, error: null }));
        postPublishSupport({ ...body, sessionId }).then(result => setState(s => ({ ...s, busy: false, ...then(result) }))).catch(error => setState(s => ({ ...s, busy: false, error: error.message }))); };
      const save = text => { try { const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
        const a = document.createElement("a"); a.href = url; a.download = `support-${stop.platform}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } catch { /* the text stays on screen to copy */ } };
      return h("section", { className: "bsdr-card bsdr-publish-support", "aria-label": words.title },
        h("h3", null, words.title),
        h("p", { role: "status", className: "bsdr-warn" }, words.message),
        h("div", { className: "bsdr-actions" },
          h("button", { type: "button", disabled: state.busy, onClick: () => run({ action: "summary", taskId: stop.task_id, platform: stop.platform }, result => ({ summary: result.text })) }, words.getHelp),
          view.can_lift ? h("button", { type: "button", disabled: state.busy, onClick: () => setState(s => ({ ...s, confirming: true })) }, words.lift) : h("small", null, words.liftDisabled)),
        state.summary ? h("div", { className: "bsdr-support-summary" }, h("p", null, words.helpIntro),
          h("textarea", { readOnly: true, value: state.summary, rows: 8, style: { width: "100%" } }),
          h("button", { type: "button", onClick: () => navigator.clipboard?.writeText(state.summary) }, words.copy),
          h("button", { type: "button", onClick: () => save(state.summary) }, words.save)) : null,
        state.confirming ? h("div", { role: "dialog", "aria-modal": "true", className: "bsdr-confirm" },
          h("h4", null, words.liftConfirmTitle), h("p", null, words.liftConfirmBody),
          h("button", { type: "button", disabled: state.busy, onClick: () => run(publishSupportLiftRequest({ taskId: stop.task_id, platform: stop.platform, confirmed: true }),
            result => { setView({ stopped: false }); return { confirming: false, message: result.message }; }) }, words.liftConfirm),
          h("button", { type: "button", onClick: () => setState(s => ({ ...s, confirming: false })) }, words.liftCancel)) : null,
        state.error ? h("p", { role: "alert" }, state.error) : null);
    }

    const publishConfirmDefinition = {
      kind: "baishang-publish-confirmation",
      match: (event) => {
        if (event.type === "turn/start") return { id: String(event.data.turn), role: "start" };
        return publishConfirmationFromEvent(event) === null ? null : { id: String(event.data.turn), role: "update" };
      },
      start: (_context, match) => ({ turn: match.event.data.turn, cards: [] }),
      update: (context, match) => {
        const card = publishConfirmationFromEvent(match.event);
        const key = c => c.card_id ?? c.stop_id ?? `login:${c.login_id}`;
        return card === null || context.state.cards.some(c => key(c) === key(card)) ? context.state : { ...context.state, cards: [...context.state.cards, card] };
      },
      buildLocationData: (context, scope) => scope === "turn" && Array.isArray(context.state?.cards) && context.state.cards.length
        ? { kind: "turn", turn: context.state.turn, key: PUBLISH_CARD_DATA_KEY, value: context.state.cards } : null,
    };

    const PUBLISH_COPY_FIELD_NAMES = { short_title: "短标题", title: "标题", lead: "首句", description: "描述", topic_count: "话题数", topic_length: "话题" };

    function publishCopyUnit(issue) {
      return issue.field === "topic_count" ? "个" : issue.unit === "cjk_double" ? "字符（中文按2计）" : issue.unit === 'grapheme' ? '个可见字符' : "字";
    }

    // Round 5 (A3): the exact scheduled time the click binds, to the minute, in Beijing time.
    const PUBLISH_SCHEDULE_POLICY_NAMES = { TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI: "24 小时后", ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI: "一个月后" };
    function publishScheduleText(mode) {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\+08:00$/.exec(String(mode?.schedule ?? ""));
      const when = match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}${match[6] === "00" ? "" : `:${match[6]}`}（北京时间）` : String(mode?.schedule ?? "");
      const policy = PUBLISH_SCHEDULE_POLICY_NAMES[mode?.schedule_policy];
      return `定时 ${when}${policy ? `，${policy}` : ""}`;
    }
    // Round 5 (A1): the account ID the platform shows (Kuaishou shows none); bound at the click with the name.
    const PUBLISH_ACCOUNT_ID_LABELS = { douyin: "抖音号", wechat_channels: "视频号ID" };
    function publishAccountIdText(item) {
      const id = item.preflight?.account_id;
      return typeof id === "string" && /^[A-Za-z0-9_.-]{2,64}$/.test(id) && PUBLISH_ACCOUNT_ID_LABELS[item.platform] ? `${PUBLISH_ACCOUNT_ID_LABELS[item.platform]} ${id}，` : "";
    }
    function publishCardRows(card) {
      return (Array.isArray(card.items) ? card.items : []).filter(object).map(item => ({
        platform: item.platform,
        name: PUBLISH_PLATFORM_NAMES[item.platform] ?? item.platform,
        // PB-08: the account the Host saw logged in, read just before the card was made.
        account: item.preflight?.status === "READY" && typeof item.preflight.account_name === "string" && item.preflight.account_name ? `${item.preflight.account_name}（${publishAccountIdText(item)}已登录）`
          : item.preflight?.status === "READY" ? `已登录（${publishAccountIdText(item)}未读到账号名）`
          : item.account?.status === "MATCHED" ? `${item.account.expected}（已核对）`
          : item.account?.status === "MISMATCH" ? `${item.account.expected}（与登录账号不一致）`
          : item.account?.status === "NOT_LOGGED_IN" ? "未登录"
          : item.account?.status === "CURRENT_SESSION_NAME_NOT_READ" ? "当前登录账号（未读取账号名）"
          : "未能读取",
        warn: ["MISMATCH", "NOT_LOGGED_IN", "UNKNOWN"].includes(item.account?.status),
        fields: [
          ["publishCardTitleField", item.title], ["publishCardShortTitle", item.short_title], ["publishCardLead", item.lead],
          ["publishCardDescription", item.description], ["publishCardTopics", Array.isArray(item.topics) ? item.topics.join(" ") : undefined],
        ].filter(([label, value]) => typeof value === "string" && value.length > 0 &&
          !(label === "publishCardTitleField" && Array.isArray(item.not_sent) && item.not_sent.includes("title"))),
        visibility: (item.publication_mode?.visibility === "ONLY_SELF" ? "仅自己可见" : "公开")
          + (item.publication_mode?.schedule && item.publication_mode.schedule !== "IMMEDIATE" ? `，${publishScheduleText(item.publication_mode)}` : "，立即发布"),
        copyWarnings: (Array.isArray(item.copy_warnings) ? item.copy_warnings : []).filter(object).map(w =>
          `${PUBLISH_COPY_FIELD_NAMES[w.field] ?? w.field} ${w.length} ${publishCopyUnit(w)}，${w.bound === "min" ? "建议至少" : "建议不超过"} ${w.limit} ${publishCopyUnit(w)}（仅提示，不影响发布）`),
        covers: (Array.isArray(item.covers) ? item.covers : []).filter(cover => object(cover) && typeof cover.role === "string").map(cover => ({ role: cover.role, sha256: typeof cover.sha256 === "string" ? cover.sha256 : "" })),
      }));
    }

    function PublishConfirmCard({ t, preview = null, message = "" }) {
      const rows = preview ? publishCardRows(preview) : [];
      const minutes = Number.isFinite(preview?.video?.duration_seconds) ? `${preview.video.duration_seconds.toFixed(1)} 秒` : "时长未读取";
      return h("section", { className: "bsdr-card bsdr-publish-confirm", "aria-label": t("publishCardTitle") },
        h("h3", null, t(preview?.plan_objective ? "publishCardPlan" : "publishCardTitle")),
        preview ? h("p", { className: "bsdr-meta" }, `${t("publishCardVideo")}：${minutes}`) : null,
        typeof preview?.video?.sha256 === "string" ? h("p", { className: "bsdr-meta", style: { overflowWrap: "anywhere", userSelect: "all" } }, `SHA-256 ${preview.video.sha256}`) : null,
        typeof preview?.plan_objective === "string" ? h("p", null, preview.plan_objective) : null,
        Array.isArray(preview?.cleanup?.facts) ? preview.cleanup.facts.filter(object).map((fact, index) => h("p", { key: `cleanup-${index}`, className: "bsdr-warn" },
          `${PUBLISH_PLATFORM_NAMES[fact.platform] ?? fact.platform}：${fact.kind === "DRAFT_ABSENT" ? "旧草稿已删除" : "已发布作品已删除"}`)) : null,
        Array.isArray(preview?.cleanup?.repost_deleted_platforms) && preview.cleanup.repost_deleted_platforms.length ? h("p", { className: "bsdr-warn" },
          `删除后重发：${preview.cleanup.repost_deleted_platforms.map(p => PUBLISH_PLATFORM_NAMES[p] ?? p).join("、")}`) : null,
        rows.map((row, index) => h("div", { key: `${row.platform}-${index}`, className: "bsdr-publish-platform" },
          h("h4", null, String(row.name ?? "")),
          h("p", { className: row.warn ? "bsdr-warn" : undefined }, `${t("publishCardAccount")}：${row.account}`),
          row.fields.map(([label, value]) => h("p", { key: label, className: "bsdr-text-preview" }, `${t(label)}：${value}`)),
          row.copyWarnings.map(text => h("p", { key: text, role: "note", className: "bsdr-warn" }, text)),
          h("p", null, `${t("publishCardVisibility")}：${row.visibility}`),
          row.covers.length ? h("p", { className: "bsdr-meta" }, `${t("publishCardCovers")}：${row.covers.map(cover => `${cover.role}${cover.sha256 ? ` (SHA-256 ${cover.sha256})` : ""}`).join("；")}`) : null)),
        Array.isArray(preview?.prior_attempts) && preview.prior_attempts.length ? h("p", { role: "note", className: "bsdr-warn" }, t("publishCardPrior")) : null,
        h("p", { role: "status" }, preview ? message : t("publishCardHistorical")),
        h("details", null, h("summary", null, t("publishAuthorization")),
          h("p", null, t("publishCardNothingYet")), h("p", null, t("publishCardConversationNote"))));
    }

    function PublishConfirmCardSlot(props) {
      const turn = props?.turn;
      const cards = typeof turn?.data?.get === "function" ? turn.data.get(PUBLISH_CARD_DATA_KEY) : null;
      if (!Array.isArray(cards) || !cards.length || typeof props.sessionId !== "string") return null;
      return h(React.Fragment, null, cards.filter(card => !Number.isSafeInteger(props.seq) || card.seq <= props.seq)
        .flatMap(card => {
          const support = (card.stops ?? []).map(stop => h(PublishSupportCard,
            { key: `${card.card_id ?? card.stop_id}-${stop.platform}`, stop, sessionId: props.sessionId }));
          if (card.kind === "support") return support;
          return [card.kind === "login" ? h(PublishLoginCard, { key: `login-${card.login_id}`, card, t: props.t })
            : h(PublishConfirmCard, { key: card.card_id, preview: card.kind === "dialogue" ? card.preview : null,
              message: card.kind === "dialogue" ? card.message : "", t: props.t }), ...support];
        }));
    }

    // PB-08: which platform needs a login (or that Chrome must be opened). Nothing is
    // uploaded until every selected platform passes; the Host continues by itself.
    const PUBLISH_LOGIN_STATUS_TEXT = { READY: "已登录", LOGIN_REQUIRED: "需要扫码登录", CANNOT_PUBLISH: "账号没有发布权限",
      UNKNOWN: "登录状态没能读到", CHROME_UNREACHABLE: "发布浏览器未打开", NOT_SUPPORTED: "暂不支持检查" };
    function PublishLoginCard({ card, t }) {
      return h("section", { className: "bsdr-card bsdr-publish-login", "aria-label": t("publishLoginTitle") },
        h("h3", null, card.status === "CHROME_REQUIRED" ? t("publishLoginChromeTitle") : t("publishLoginTitle")),
        h("p", { role: "status", className: "bsdr-warn" }, card.message),
        card.platforms.length ? h("ul", null, card.platforms.map(row => h("li", { key: row.platform },
          `${PUBLISH_PLATFORM_NAMES[row.platform]}：${PUBLISH_LOGIN_STATUS_TEXT[row.status] ?? row.status}` +
          `${row.status === "LOGIN_REQUIRED" && row.login_page_opened ? "（已在发布浏览器中打开登录页）" : ""}${row.account_name ? `（${row.account_name}）` : ""}`))) : null,
        h("p", { className: "bsdr-meta" }, t(card.resumes_automatically ? "publishLoginNothingYet" : "publishLoginNotAutomatic")));
    }
    // END PB-01 PUBLISH CONFIRM CARD

    // A concluded technical failure has no following model message. Project the
    // saved tool receipt at the turn tail without granting any recovery action.
    const TECHNICAL_FAILURE_KEY = "baishang-technical-failure";
    // D7-VC (chat D, D7-4): the pre-task refusal card. Items come from chat B's huizuo-readiness.v1 (READINESS-CONTRACT),
    // re-checked here; every failed item links to the page that fixes it; unverified items are never shown as passed.
    const READINESS_PAGES = Object.freeze({ 'video-settings': '视频剪辑', characters: '短剧角色', 'video-card': '视频卡片', models: '模型与凭据', account: '账户与登录' });
    const READINESS_ITEMS = Object.freeze({ model_reachable: '模型连通', materials_folder: '素材文件夹', role_persona: '角色人设', renderer: '本地渲染器',
      fonts: '字幕与封面字体', role_avatar_voice: '角色形象与音色', ark_credential: '方舟凭据', catalog: '生成模型目录',
      provider: '模型供应商', credential: '方舟凭据', policy: '生成策略' });
    function readinessRefusal(value) {
      const line = (text, max) => typeof text === 'string' && text.length > 0 && text.length <= max && !/[\u0000-\u001f\u007f]/u.test(text);
      if (!productionObject(value) || value.schema_version !== 'huizuo-readiness.v1' || !['edit', 'generation', 'unknown'].includes(value.pipeline)
        || !Array.isArray(value.items) || value.items.length === 0 || value.items.length > 64) return null;
      const items = [];
      for (const item of value.items) {
        if (!productionObject(item) || Object.keys(item).some(key => !['id', 'state', 'code', 'page', 'detail', 'subject'].includes(key)) || typeof item.id !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(item.id) || !['ready', 'blocked', 'unknown'].includes(item.state)
          || typeof item.code !== 'string' || !/^[A-Z][A-Z0-9_]{0,99}$/.test(item.code) || !Object.hasOwn(READINESS_PAGES, item.page)) return null;
        items.push({ id: item.id, state: item.state, code: item.code, page: item.page, detail: line(item.detail, 200) ? item.detail : '',
          subject: line(item.subject, 64) ? item.subject : null });
      }
      // A refusal card needs at least one item that did not pass (blocked, or unverified when chat C's rule blocks on it).
      return items.some(item => item.state !== 'ready') ? { pipeline: value.pipeline, items } : null;
    }
    function ReadinessRefusal({ value, name, openPage }) {
      const { readiness } = value;
      // The tool decides the title (produce_video = 剪辑, seedance_generate = 生成); the pipeline field is only a fallback.
      const edit = name === 'produce_video' || name !== 'seedance_generate' && readiness.pipeline === 'edit';
      return h('section', { className: 'bsdr-card', role: 'alert', 'aria-label': '就绪检查未通过' },
        h('h3', null, edit ? '剪辑就绪检查未通过' : '生成就绪检查未通过'),
        h('p', null, '就绪检查有未通过或未核验的项目。请先核对原任务的执行状态和费用；已有请求或结果未知时，只查询原操作，按原入口的当前状态继续。'),
        h('ul', null, readiness.items.filter(item => item.state !== 'ready').map((item, index) => h('li', { key: item.id + ':' + index, 'data-state': item.state },
          h('strong', null, (READINESS_ITEMS[item.id] ?? '其他检查项') + (item.subject ? ' · ' + item.subject : '')),
          '：' + (item.state === 'blocked' ? '未通过' : '未核验') + (item.detail ? ' · ' + item.detail : '') + '（CODE：' + item.code + '）',
          item.state === 'blocked' && typeof openPage === 'function'
            ? h('button', { type: 'button', onClick: () => openPage(item.page) }, '去修复：' + READINESS_PAGES[item.page]) : null))));
    }
    Object.assign(zh,{technicalEditFailed:"剪辑未完成",technicalGenerationFailed:"生成未完成",
      technicalProviderRejected:"供应商拒绝了本次请求，具体原因尚未确认。",
      technicalRenderTimeout:"本次剪辑处理超时，未完成交付。",
      technicalAsrInvalid:"语音识别时间戳校验失败，未完成交付。",
      technicalSpecRejected:"当前模型规格校验未通过，尚未交付成片。",
      technicalPreserved:"原任务和原始要求已保留，需技术核对已有证据。",
      technicalNoGeneration:"未取得成片；供应商和会员费用尚未确认。",
      technicalNoEdit:"未取得正式成片；请保留原任务与已有素材。"});
    Object.assign(en,{technicalEditFailed:"Editing did not complete",technicalGenerationFailed:"Generation did not complete",
      technicalProviderRejected:"The provider rejected this request. The specific reason is not confirmed.",
      technicalRenderTimeout:"Editing timed out before delivery completed.",
      technicalAsrInvalid:"Speech timestamp validation failed before delivery completed.",
      technicalSpecRejected:"The requested model specification was not accepted. No finished video was delivered.",
      technicalPreserved:"The original task and requirements are preserved for technical review.",
      technicalNoGeneration:"No finished video was received. Provider and membership charges are unconfirmed.",
      technicalNoEdit:"No finished video was delivered. Preserve the original task and materials."});
    function technicalFailureFromEvent(event) {
      const data=event?.data, message=data?.message;
      if(event?.type!=="tool/result"||!Number.isSafeInteger(event.seq)||event.seq<0||
          !Number.isSafeInteger(data?.turn)||message?.source?.kind!=="tool"||
          typeof message.source.callId!=="string"||message.isError===true||data.error!==undefined) return null;
      const block=message.content?.[0];
      const content=message.role==="tool"&&message.toolCallId===message.source.callId ? message.content
        :message.role==="user"&&block?.type==="tool-result"&&block.toolCallId===message.source.callId&&block.isError!==true ? block.content:null;
      if(!Array.isArray(content)||content.length!==1||content[0]?.type!=="text"||
          typeof content[0].text!=="string"||content[0].text.length>200_000) return null;
      let value;try{value=JSON.parse(content[0].text);}catch{return null;}
      const code=value?.error?.code;
      if (['NEEDS_INPUT','NEEDS_ATTENTION'].includes(value?.status)
        && ['INVALID_REQUEST','COVER_TARGET_REQUIRED','COVER_TITLE_REQUIRED','SUBTITLE_FIXES_TITLE_UNSUPPORTED','SUBTITLE_FIXES_COVER_UNSUPPORTED'].includes(code)) {
        const diagnostic = VideoErrorPresentation.videoErrorText({ ...value.error,
          operationId: value.error.operationId ?? value.operationId });
        return {seq:event.seq,turn:data.turn,callId:message.source.callId,code,provider:null,diagnostic};
      }
      // D7-VC (chat D, D7-4, SR-08): chat C's pre-task refusal; nothing was started. Two shapes are read:
      // C-11's (readiness {status:'BLOCKED', source, blocked:[items]}, error.code = the first item's code) and the
      // proposed READINESS_BLOCKED + full huizuo-readiness.v1 (CONTRACT-NOTE-D-SNAPSHOT-CONTRACT §5).
      if(value?.status==="NEEDS_ATTENTION"&&productionObject(value.readiness)&&(code==="READINESS_BLOCKED"||value.readiness.status==="BLOCKED")){
        const readiness=value.readiness.status==="BLOCKED"?readinessRefusal({schema_version:'huizuo-readiness.v1',pipeline:'unknown',
          items:Array.isArray(value.readiness.blocked)?value.readiness.blocked.map(item=>productionObject(item)?{...item,state:'blocked'}:item):null})
          :value.error?.retryable===false?readinessRefusal(value.readiness):null;
        return readiness?{seq:event.seq,turn:data.turn,callId:message.source.callId,code:"READINESS_BLOCKED",provider:null,readiness}:null;
      }
      if(value?.status!=="NEEDS_ATTENTION"||value.error?.retryable!==false||
          !(["CREATE_REJECTED","RENDER_TIMEOUT","ASR_TIMESTAMPS_INVALID"].includes(code)||code==="GENERATION_PLAN_NOT_READY"&&
            Array.isArray(value.diagnostics?.reasons)&&value.diagnostics.reasons.some(reason=>["VIDEO_SPEC_UNSUPPORTED","MODEL_UNSUPPORTED","DURATION_UNSUPPORTED"].includes(reason))))return null;
      const error=value.generationStatus?.providerError;
      const provider=code==="CREATE_REJECTED"&&value.generationStatus?.phase==="FAILED"&&
        error?.retryable===false&&[400,401,403,422].includes(error.httpStatus)&&
        /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(error.code??"")&&
        /^[A-Za-z][A-Za-z0-9._[\]-]{0,79}$/.test(error.field??"")
        ? {code:error.code,field:error.field,httpStatus:error.httpStatus}:null;
      return {seq:event.seq,turn:data.turn,callId:message.source.callId,code,provider};
    }
    const technicalFailureDefinition = {
      kind:TECHNICAL_FAILURE_KEY,
      match:event=>{
        if(event.type==="turn/start"&&Number.isSafeInteger(event.data?.turn))return {id:String(event.data.turn),role:"start"};
        if(event.type==="tool/call"&&Number.isSafeInteger(event.seq)&&event.seq>=0&&
            Number.isSafeInteger(event.data?.turn)&&["produce_video","seedance_generate"].includes(event.data?.name)||
            technicalFailureFromEvent(event))return {id:String(event.data.turn),role:"update"};
        return null;
      },
      start:(_context,match)=>({turn:match.event.data.turn,calls:{},failures:[]}),
      update:({state},{event})=>{
        if(event.data.turn!==state.turn)return state;
        if(event.type==="tool/call"){
          const id=event.data.callId;
          if(typeof id!=="string"||!id||id.length>256||Object.hasOwn(state.calls,id)||Object.keys(state.calls).length>=64)return state;
          return {...state,calls:{...state.calls,[id]:{name:event.data.name,seq:event.seq}}};
        }
        const failure=technicalFailureFromEvent(event),call=failure&&Object.hasOwn(state.calls,failure.callId)&&state.calls[failure.callId];
        if(!call||failure.seq<=call.seq||event.sourceEventSeqs?.length!==1||event.sourceEventSeqs[0]!==call.seq||
            state.failures.some(f=>f.callId===failure.callId))return state;
        if(failure.code==="CREATE_REJECTED"&&call.name!=="seedance_generate"||
            ["RENDER_TIMEOUT","ASR_TIMESTAMPS_INVALID"].includes(failure.code)&&call.name!=="produce_video")return state;
        return {...state,failures:[...state.failures,{...failure,name:call.name}]};
      },
      buildLocationData:({state},scope)=>scope==="turn"&&state.failures.length
        ?{kind:"turn",turn:state.turn,key:TECHNICAL_FAILURE_KEY,value:state.failures}:null,
    };
    // Diagnostics export (owner, 28 Oct): one click runs the Host's /diagnostics command for this session. The file
    // holds build, task steps and error codes only (no keys, message text or media); the Host returns where it went.
    function DiagnosticsExportButton({ sessionId, exportDiagnostics }) {
      const [state, setState] = React.useState({ kind: "idle", text: "" });
      if (typeof exportDiagnostics !== "function" || typeof sessionId !== "string" || !sessionId) return null;
      const run = async () => {
        setState({ kind: "busy", text: "" });
        try { setState({ kind: "done", text: await exportDiagnostics(sessionId) }); }
        catch { setState({ kind: "error", text: "诊断信息导出失败，原任务和记录未受影响。也可以在对话框输入 /diagnostics 再试。" }); }
      };
      return h("div", { className: "bsdr-diagnostics" },
        h("button", { type: "button", disabled: state.kind === "busy", onClick: run }, state.kind === "busy" ? "正在导出诊断信息…" : "导出诊断信息"),
        state.text ? h("p", { role: state.kind === "error" ? "alert" : "status" }, state.text) : null);
    }
    function TechnicalFailureSlot(props) {
      const t=props.t??(key=>zh[key]);
      const failures=props.turn?.data?.get?.(TECHNICAL_FAILURE_KEY);
      if(!Array.isArray(failures)||!Number.isSafeInteger(props.seq))return null;
      // The native footer seq may be earlier assistant prose. Its location
      // data carries the actual turn/end boundary, including the tool result.
      const tail=props.turn.data.get("turn-tail");
      const endSeq=tail?.turn===props.turn.turn&&Number.isSafeInteger(tail.seq)&&tail.seq>=props.seq
        ?tail.seq:props.seq;
      const visible=failures.filter(f=>f.turn===props.turn.turn&&f.seq<=endSeq);
      if(!visible.length)return null;
      return h(React.Fragment,null,visible.map(f=>f.code==="READINESS_BLOCKED"?h(ReadinessRefusal,{key:f.callId,value:f,name:f.name,openPage:props.openPage}):h("section",{key:f.callId,className:"bsdr-card",role:"status"},
        h("h3",null,f.diagnostic ? "制作请求需要核对" : t(f.name==="produce_video"?"technicalEditFailed":"technicalGenerationFailed")),
        h("p",null,f.diagnostic ?? t(f.code==="CREATE_REJECTED"?"technicalProviderRejected":
          f.code==="RENDER_TIMEOUT"?"technicalRenderTimeout":f.code==="ASR_TIMESTAMPS_INVALID"?"technicalAsrInvalid":"technicalSpecRejected")),
        f.provider?h("p",null,f.provider.code+" · "+f.provider.field+" · HTTP "+f.provider.httpStatus):null,
        h("p",null,t("technicalPreserved")),
        h("p",null,t(f.name==="seedance_generate"?"technicalNoGeneration":"technicalNoEdit")),
        h(DiagnosticsExportButton,{sessionId:props.sessionId,exportDiagnostics:props.exportDiagnostics}))));
    }
    function apply(ctx) {
      ctx.uiConversation.events.register(runReportDefinition);
      ctx.uiConversation.events.register(deliveryDefinition);
      ctx.uiConversation.events.register(publishConfirmDefinition);
      ctx.uiConversation.events.register(technicalFailureDefinition);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "baishang-delivery-results: dictionaries");
      const pendingOperations = new Map();
      const sharedReads = new Map();
      const runReportScopes = new Map(), runReportScopeListeners = new Set(), runReportRequests = new Map();
      const subscribeRunReportScope = listener => { runReportScopeListeners.add(listener); return () => runReportScopeListeners.delete(listener); };
      let serviceEpoch = 0, disposed = false, worksLifetime = new AbortController(), generationLifetime = new AbortController();
      const invalidateWorks = reason => { serviceEpoch++; worksLifetime.abort(new Error(reason)); worksLifetime = new AbortController();
        runReportScopes.clear(); for (const listener of runReportScopeListeners) listener();
        for(const [key,job] of sharedReads)if(!job.generation){job.controller.abort(new Error(reason));sharedReads.delete(key);} };
      const invalidateGeneration = reason => { generationLifetime.abort(new Error(reason)); generationLifetime = new AbortController();
        for(const [key,job] of sharedReads)if(job.generation){job.controller.abort(new Error(reason));sharedReads.delete(key);} };
      const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;
      ctx.effect(() => {
        const off = ctx.on?.('connection/reset', () => invalidateWorks('GENERATION_SERVICE_CHANGED'));
        const offAdapters = ctx.on?.('llm/adapters-updated', () => invalidateWorks('GENERATION_SERVICE_CHANGED'));
        return () => { disposed = true; invalidateWorks('GENERATION_SERVICE_CHANGED'); invalidateGeneration('GENERATION_SERVICE_CHANGED'); off?.(); offAdapters?.(); };
      }, 'video cards lifetime');
      const readHostIdentity = async (request, signal, current, expectedEpoch) => {
        current();
        const identity = await ctx.remote.videoSettings.call(request, signal);
        current();
        if (!identity.ok || !identity.value?.ok) throw workError(identity.value?.error ?? identity.error, 'IDENTITY_READ_FAILED');
        if (identity.value.action !== request.action || !['read','readIdentity'].includes(request.action)) throw new Error('IDENTITY_READ_FAILED');
        if (!productionText(identity.value.ownerKey) || !productionText(identity.value.ownerEpoch)
            || (expectedEpoch !== undefined && identity.value.ownerEpoch !== expectedEpoch)) throw new Error('MEMBER_CHANGED');
        return identity;
      };
      const performWorks = async (request, signal, expectedEpoch, knownGeneration = false,traceId,onStage) => {
        request = { ...request };
        // Generation operations survive a same-account service refresh.
        // The local detail/files hint is never sent to Host and cannot relax a media mutation.
        const generation = ['readGeneration', 'cancelGeneration', 'resumeGeneration'].includes(request.action)
          || ['detail', 'files'].includes(request.action) && knownGeneration === true;
        signal = AbortSignal.any([signal, generation ? generationLifetime.signal : worksLifetime.signal].filter(Boolean));
        const repair = ['repair', 'reviseSubtitle'].includes(request.action);
        const restoring = repair && Object.hasOwn(request, 'operationId');
        const requestedOperationId = restoring ? request.operationId : undefined;
        if (restoring && !productionText(requestedOperationId)) throw new Error('OPERATION_HISTORY_UNCERTAIN');
        if (request.action === 'reviseSubtitle' && !validSubtitleReplacements(request.replacements))
          throw new Error('INVALID_SUBTITLE_REPLACEMENTS');
        if (repair) {
          // Pin the payload before any await. An explicit ID means restore an
          // existing Host request, never permission to mint a replacement ID.
          request = JSON.parse(JSON.stringify(request));
          delete request.operationId;
        }
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const epoch = serviceEpoch, service = serviceIdentity(ctx.remote.videoSettings);
        if (!access.allowed) throw new Error("MEMBER_REQUIRED");
        const current = () => {
          signal.throwIfAborted();
          if (disposed || !generation && (epoch !== serviceEpoch || serviceIdentity(ctx.remote.videoSettings) !== service))
            throw new Error('GENERATION_SERVICE_CHANGED');
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!next.allowed || next.ownerKey !== access.ownerKey || !generation && next.generation !== access.generation)
            throw new Error("MEMBER_CHANGED");
        };
        const identity = await readHostIdentity({ action: 'readIdentity',traceId }, signal, current, generation ? undefined : expectedEpoch);
        const send = async payload => {
          current(); onStage?.('METADATA_' + payload.action.toUpperCase() + (payload.projection ? '_' + payload.projection.toUpperCase() : ''));
          const started=performance.now();
          console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:traceId,event:'works-rpc-send',action:payload.action}));
          const response = await ctx.remote.videoSettings.works({ ...payload, ownerEpoch: identity.value.ownerEpoch,
            ...(['list','detail','files'].includes(payload.action)?{traceId}:{}) }, signal);
          console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:traceId,event:'works-rpc-received',elapsedMs:performance.now()-started}));
          current();
          if (payload.action==='reviseSubtitle' && pendingKey && ['SUBTITLE_SENTENCE_REVISION_REQUIRED','SUBTITLE_CUE_TEXT_TOO_LONG'].includes(response.ok ? response.value?.error?.code : response.error?.code))
            pendingOperations.delete(pendingKey);
          if (!response.ok) throw new Error(response.error?.code ?? "WORKS_UNAVAILABLE");
          const result = response.value;
          if (!result?.ok) throw workError(result?.error, "WORKS_UNAVAILABLE");
          const generationResult = generation || request.action === 'detail' && payload.action === 'detail' && result.action === 'detail'
            && result.work?.workId === payload.workId && (payload.version === undefined || result.work.selectedVersion === payload.version)
            && (result.ownerEpoch === identity.value.ownerKey || Boolean(acceptGenerationStatus(null, result.work?.generation?.status)));
          if (result.ownerKey !== identity.value.ownerKey
            || result.ownerEpoch !== (generationResult ? identity.value.ownerKey : identity.value.ownerEpoch)) throw new Error("MEMBER_CHANGED");
          // Local renderer metadata preserves the ordinary media identity. It is never sent over Remote.
          return result.action === 'detail' ? { ...result, localMediaOwnerEpoch: identity.value.ownerEpoch } : result;
        };
        let operationId, pendingKey;
        if (["repair", "reviseSubtitle"].includes(request.action)) {
          const detail = await send({ action: "detail", projection: 'basic', workId: request.workId, version: request.version });
          const work = detail.work, operations = work?.identities?.workOperations;
          if (detail.action !== "detail" || work?.workId !== request.workId || work.selectedVersion !== request.version ||
            !Array.isArray(operations)) throw new Error("OPERATION_HISTORY_UNAVAILABLE");
          if (!work.versions.some(version => version.version === request.version && ["COMPLETED", "FAILED"].includes(version.status)))
            throw new Error("OPERATION_HISTORY_UNCERTAIN");
          // The Host ledger is authoritative across remounts/restarts. Only an
          // exact stored request can restore an operation; missing history stays unknown.
          const identical = operations.filter(item => {
            if (item.baseVersion !== request.version || !productionObject(item.request)) return false;
            const { operationId: _operation, ownerEpoch: _epoch, ...original } = item.request;
            return canonical(original) === canonical(request);
          });
          if (identical.some(item => !productionText(item.operationId) ||
            item.request.operationId !== item.operationId || !Number.isSafeInteger(item.resultVersion) ||
            item.resultVersion <= request.version || !productionSha(item.requestDigest))) throw new Error("OPERATION_HISTORY_UNCERTAIN");
          const cancelled = identical.filter(item => item.status === 'FAILED' && item.failureCode === 'RENDER_CANCELLED'
            && work.versions.some(version => version.version === item.resultVersion && version.status === 'FAILED'));
          const checkingCancelled = restoring && cancelled.some(item => item.operationId === requestedOperationId);
          const matching = identical.filter(item => checkingCancelled ? item.operationId === requestedOperationId : !cancelled.includes(item));
          if (matching.length > 1) throw new Error("OPERATION_HISTORY_UNCERTAIN");
          if (restoring) {
            const recorded = operations.filter(item => item.operationId === requestedOperationId);
            const item = recorded[0];
            if (recorded.length !== 1 || matching.length !== 1 || matching[0] !== item ||
                !['RESERVED', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(item.status) ||
                !work.versions.some(version => version.version === item.resultVersion && version.status === item.status))
              throw new Error('OPERATION_HISTORY_UNCERTAIN');
          }
          if (work.versions.some(version => version.version > request.version && !["COMPLETED", "FAILED"].includes(version.status) &&
            !operations.some(item => item.resultVersion === version.version))) throw new Error("OPERATION_HISTORY_UNCERTAIN");
          if (operations.some(item => item.baseVersion === request.version && !["COMPLETED", "FAILED"].includes(item.status) &&
            !matching.includes(item))) throw new Error("OPERATION_HISTORY_UNCERTAIN");
          pendingKey = canonical([identity.value.ownerKey, request]);
          const pendingScope = canonical([identity.value.ownerKey, request.workId, request.version]);
          if (Array.from(pendingOperations).some(([key, item]) => key !== pendingKey && item.scope === pendingScope))
            throw new Error("OPERATION_HISTORY_UNCERTAIN");
          let pendingId = pendingOperations.get(pendingKey)?.operationId;
          if (cancelled.some(item => item.operationId === pendingId) && pendingId !== requestedOperationId) pendingId = undefined;
          if (pendingId && matching.length && matching[0].operationId !== pendingId) throw new Error("OPERATION_HISTORY_UNCERTAIN");
          operationId = pendingId ?? matching[0]?.operationId ?? crypto.randomUUID();
          pendingOperations.set(pendingKey, { operationId, scope: pendingScope });
        }
        const result = await send({ ...request, ...(operationId === undefined ? {} : { operationId }), ...(restoring ? {recoveryOnly:true} : {}) });
        // A malformed receipt remains uncertain: retain the same pending ID.
        if (repair && (result.action !== request.action || result.result?.work_id !== request.workId ||
          !Number.isSafeInteger(result.result?.version) || result.result.version <= request.version))
          throw new Error('WORK_RESULT_UNCONFIRMED');
        if (pendingKey !== undefined) pendingOperations.delete(pendingKey);
        for(const value of [result,result.work,result.items])if(value&&typeof value==='object')responseTraces.set(value,traceId);
        return result;
      };
      const readFailureCode = error => {
        const carrierCodes = ['gateway/bad-request', 'gateway/cancelled', 'gateway/internal'];
        for (const value of [error?.code, error?.message]) {
          if (typeof value !== 'string') continue;
          if (carrierCodes.includes(value) || rejectionCode(value) !== null) return value;
        }
        return 'UNKNOWN';
      };
      const readWorks = (request,signal,expectedEpoch,knownGeneration=false,onSlow) => {
        signal?.throwIfAborted();
        const access=ctx.uiWorkspace.directoryAccess.getSnapshot();
        const shared=['list','detail'].includes(request.action);
        const key=shared?canonical([access.ownerKey??null,access.generation??null,serviceEpoch,expectedEpoch??null,knownGeneration,request]):null;
        let job=sharedReads.get(key);
        if(!job){
          const controller=new AbortController(),traceId=crypto.randomUUID(),started=performance.now();
          job={controller,traceId,users:0,settled:false,generation:knownGeneration,stage:'METADATA_IDENTITY'};
          if(shared)sharedReads.set(key,job);
          const captured=job;
          const active=shared?boundedRead(controller.signal):null;
          const work=performWorks(request,shared?active.signal:signal,expectedEpoch,knownGeneration,traceId,stage=>{captured.stage=stage});
          job.promise=shared?active.run(work):work;
          void job.promise.finally(()=>{
            captured.settled=true;if(sharedReads.get(key)===captured)sharedReads.delete(key);
            console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:traceId,event:controller.signal.aborted||signal?.aborted?'page-read-cancelled':'page-read-settled',elapsedMs:performance.now()-started}));
          }).catch(error=>{
            if(captured.firstFailure!==undefined)return;
            captured.firstFailure=error;
            // Preserve the first diagnostic without message text, stacks, request data or secrets.
            console.error('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:traceId,event:'read-subscriber-failed',channel:'videoSettings.works',action:request.action,
              code:readFailureCode(error),firstFailure:true,automaticRetry:false,elapsedMs:performance.now()-started}));
          });
        }
        if(!shared)return job.promise;
        job.users++; const current=job;
        console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:current.traceId,event:'read-subscriber',subscribers:current.users}));
        // History lists may read cold logs and revalidate retained rows; keep the existing
        // slow feedback but allow the same bounded wait used by file reads.
        // A timeout belongs to one subscriber. Other mounted consumers keep their shared
        // read; only the last subscriber aborts the actual Remote/Host request.
        const wait=boundedRead(signal,request.action==='list'?120000:ordinaryMetadata(request)?5000:undefined,
          ()=>current.stage+'_TIMEOUT',ordinaryMetadata(request)?()=>onSlow?.(current.stage):undefined);
        return wait.run(current.promise).finally(()=>{
          if(--current.users===0&&!current.settled){current.controller.abort();if(sharedReads.get(key)===current)sharedReads.delete(key);}
        });
      };
      // Read and cancel the original request; generation starts from the user's task intent.
      const callGeneration = async (action, request) => {
        const { workId, version, ownerEpoch, durableJobId, statusRevision, signal } = request;
        if (!productionText(workId) || !productionText(ownerEpoch) || !Number.isSafeInteger(version) || version < 1 || version > 9999
          || typeof durableJobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(durableJobId)
          || (action !== 'readGeneration' && (request.nativeEvent?.isTrusted !== true
            || !Number.isSafeInteger(statusRevision) || statusRevision < 0)))
          throw new Error('GENERATION_LOCATOR_INVALID');
        const payload = { action, workId, version, durableJobId,
          ...(action === 'readGeneration' ? {} : { expectedRevision: statusRevision }) };
        const reply = await readWorks(payload, signal, ownerEpoch);
        signal.throwIfAborted();
        const result = reply.result, status = acceptGenerationStatus(null, result?.generation?.status);
        if (reply.action !== action || result?.workId !== workId || result.version !== version || result.durableJobId !== durableJobId
          || !status || status.durableJobId !== durableJobId || (action !== 'readGeneration' && status.revision < statusRevision))
          throw new Error('GENERATION_RESULT_UNCONFIRMED');
        const card = result.generation.quoteCard, view = generationQuoteView(card);
        return view.state === 'CURRENT' && card.jobVersion === 'V' + version
          ? { status, quoteCard: JSON.parse(JSON.stringify(card)) } : { status };
      };
      const generationActions = {
        get signal() { return generationLifetime.signal; },
        read: request => callGeneration('readGeneration', request),
        cancel: request => callGeneration('cancelGeneration', request),
      };
      // Same visible-session source as the existing video settings page; never create a session.
      const currentAsrSession = () => {
        const ids = ctx.sessions.list?.getSnapshot().ids?.filter(id => (ctx.sessions.retainInfo(id).getSnapshot().retainedBy.mainView ?? 0) > 0) ?? [];
        return ids.length === 1 ? ids[0] : undefined;
      };
      const withAsrSession = async (sessionId, run) => {
        let changed = currentAsrSession() !== sessionId;
        const observe = () => { if (currentAsrSession() !== sessionId) changed = true; };
        const subscriptions = [ctx.sessions.list.subscribe(observe), ...(sessionId === undefined ? [] : [ctx.sessions.retainInfo(sessionId).subscribe(observe)])];
        const check = () => { if (changed || currentAsrSession() !== sessionId) throw new Error('ASR_SESSION_CHANGED'); };
        try { check(); return await run(check); }
        finally { subscriptions.forEach(off => off()); }
      };
      const preparationCaller = (signal, checkSession) => {
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        let identity;
        const current = () => {
          signal.throwIfAborted();
          checkSession();
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!access.allowed || !next.allowed || next.ownerKey !== access.ownerKey || next.generation !== access.generation) throw new Error('MEMBER_CHANGED');
        };
        return async (request, expectedEpoch, onSend) => {
          current();
          // UI ownerKey is a memberId; Host keys are account-owner digests.
          // Bind one Host identity for this call sequence, including every mutation.
          if (!identity) {
            identity = await readHostIdentity(request.action === 'read' ? request : { action: 'readIdentity' }, signal, current, expectedEpoch);
            if (request.action === 'read') return identity.value;
          }
          current();
          if (expectedEpoch !== undefined && identity.value.ownerEpoch !== expectedEpoch) throw new Error('MEMBER_CHANGED');
          onSend?.();
          const response = await ctx.remote.videoSettings.call(request, signal);
          current();
          if (!response.ok || !response.value?.ok) throw workError(response.value?.error ?? response.error, 'ASR_PREPARATION_UNAVAILABLE');
          const value = response.value;
          if (value.ownerKey !== identity.value.ownerKey || value.ownerEpoch !== identity.value.ownerEpoch) throw new Error('MEMBER_CHANGED');
          if (value.action !== request.action) throw new Error('ACTION_RESPONSE_MISMATCH');
          return value;
        };
      };
      // Ephemeral query capabilities only; the Host retains all operation history.
      const asrRetryObservations = new Map();
      const asrActionsInFlight = new Set();
      const readPreparations = async signal => {
        asrRetryObservations.clear();
        const sessionId = currentAsrSession();
        if (!productionText(sessionId)) throw new Error('ASR_SESSION_REQUIRED');
        return withAsrSession(sessionId, async check => {
          const result = await preparationCaller(signal, check)({ action: 'read', projection: 'preparations', sessionId }); check();
          const rows = result.preparations;
          if (rows !== undefined && (!Array.isArray(rows) || rows.length > 50 || !rows.every(row => validPreparation(row) && row.task.sessionId === sessionId)
              || new Set(rows.map(row => row.operationId)).size !== rows.length)) throw new Error('ASR_PREPARATION_RESPONSE_INVALID');
          return { sessionId, ownerEpoch: result.ownerEpoch, preparations: rows };
        });
      };
      const callPreparation = async (selection, action, signal) => {
        if (!['readPreparation','retryPreparation','cancelPreparation'].includes(action) || !productionObject(selection)
            || !['ownerEpoch','operationId','attemptId'].every(key => productionText(selection[key]))
            || !productionObject(selection.task) || !productionText(selection.task.sessionId) || !productionText(selection.task.taskId))
          throw new Error('ASR_PREPARATION_IDENTITY_INVALID');
        const original = { ownerEpoch: selection.ownerEpoch, task: { sessionId: selection.task.sessionId, taskId: selection.task.taskId }, operationId: selection.operationId };
        const attemptId = selection.attemptId, visibleSession = currentAsrSession();
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const key = canonical([access.ownerKey, access.generation, original]);
        if (asrActionsInFlight.has(key)) throw new Error('ASR_PREPARATION_ACTION_IN_FLIGHT');
        const prior = asrRetryObservations.get(key), observation = {};
        asrRetryObservations.set(key, observation); // Every query or action revokes the previous capability immediately.
        if (action === 'retryPreparation' && prior?.attemptId !== attemptId) throw new Error('ASR_PREPARATION_QUERY_REQUIRED');
        if (visibleSession !== original.task.sessionId) throw new Error('ASR_SESSION_CHANGED');
        asrActionsInFlight.add(key);
        try { return await withAsrSession(visibleSession, async check => {
          const call = preparationCaller(signal, check);
          let mutationSent = false;
          const checked = async (command, mutation = false) => {
            check();
            const result = await call({ action: command, ...original, ...(mutation ? { expectedAttemptId: attemptId } : {}) }, original.ownerEpoch,
              mutation ? () => { mutationSent = true; } : undefined);
            check();
            const value = result.preparation;
            if (!validPreparation(value) || value.operationId !== original.operationId && value.requestedOperationId !== original.operationId || !sameAsrTask(value.task, original.task)
                || (command === 'cancelPreparation' && value.attemptId !== attemptId)
                || (command === 'retryPreparation' && (value.attemptId === attemptId
                  || prior.action === 'reprocessRaw' && (value.parentAttemptId !== attemptId || !productionSha(value.processingRevision)))))
              throw new Error('ASR_PREPARATION_RESPONSE_INVALID');
            return result;
          };
          try {
            if (action === 'retryPreparation') return await checked(action, true);
            const current = await checked('readPreparation');
            if (action === 'readPreparation') {
              if (asrRetryObservations.get(key) === observation && preparationCan(current.preparation, 'retryPreparation')) {
                observation.attemptId = current.preparation.attemptId; observation.action = recoveryAction(current.preparation);
              }
              return current;
            }
            if (current.preparation.attemptId !== attemptId || !preparationCan(current.preparation, action)) throw new Error('ASR_PREPARATION_ACTION_UNAVAILABLE');
            return await checked(action, true);
          } catch (reason) {
            const error = reason instanceof Error ? reason : new Error(typeof reason === 'string' ? reason : 'ASR_PREPARATION_UNAVAILABLE');
            error.asrMutationSent = mutationSent; throw error;
          }
        }); } finally { asrActionsInFlight.delete(key); }
      };
      // Prepare only. The card must abort this signal when its selection changes,
      // and retain this same prepared request after an uncertain submission.
      const openWorkCover=(selection,target,signal)=>openWorkCoverEditor(ctx,readWorks,selection,target,signal);
      const prepareWorkMusic = async (selection, music, signal, file) => {
        signal.throwIfAborted();
        const uploading = file !== undefined;
        if (!productionObject(selection) || !['workId', 'sourceSessionId', 'ownerEpoch'].every(key => productionText(selection[key])) ||
            !Number.isSafeInteger(selection.version) || selection.version < 1 || !productionObject(music) ||
            !(music.mode === 'none' ? !uploading && Object.keys(music).length === 1 : music.mode === 'selected' &&
              Object.keys(music).sort().join(',') === (uploading ? 'mode,volume' : 'mode,sourceId,volume') &&
              (uploading || productionText(music.sourceId, 128)) && Number.isFinite(music.volume) && music.volume >= 0 && music.volume <= 2) ||
            (uploading && (typeof File === 'undefined' || !(file instanceof File) || file.size <= 0 || !productionText(file.name))))
          throw new Error('INVALID_MUSIC_SELECTION');
        const selected = { ...selection }, change = JSON.parse(JSON.stringify(music));
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const current = () => {
          signal.throwIfAborted();
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!access.allowed || !next.allowed || next.generation !== access.generation || next.ownerKey !== access.ownerKey)
            throw new Error('MEMBER_CHANGED');
        };
        current();
        const detail = await readWorks({ action: 'detail', projection:'basic', workId: selected.workId, version: selected.version }, signal, selected.ownerEpoch);
        current();
        const work = detail.work, snapshot = work?.snapshot, task = snapshot?.task;
        const editing = work?.inheritedMusicEditing ?? (snapshot?.targets?.some(t=>t.kind==='editing') ? snapshot.styles?.editing : undefined);
        if (detail.action !== 'detail' || work?.workId !== selected.workId || work.selectedVersion !== selected.version ||
            work.sourceSessionId !== selected.sourceSessionId || work.sourceSessionAvailable !== true ||
            !work.progress?.actions?.some(item => item.action === 'repair' && item.enabled === true) ||
            !productionObject(task) || task.sessionId !== selected.sourceSessionId || !productionText(task.taskId) ||
            !productionObject(editing) || !productionObject(editing.audio))
          throw new Error('WORK_MUSIC_BASELINE_UNAVAILABLE');
        const boundTask = { sessionId: task.sessionId, taskId: task.taskId };
        const style = JSON.parse(JSON.stringify(editing));
        style.audio.music = change;
        const call = async payload => {
          current();
          const response = await ctx.remote.videoSettings.call({ ...payload, ownerEpoch: selected.ownerEpoch }, signal);
          current();
          if (!response.ok || !response.value?.ok) throw workError(response.value?.error ?? response.error, 'MUSIC_DRAFT_UNAVAILABLE');
          const result = response.value;
          if (result.ownerEpoch !== selected.ownerEpoch || result.ownerKey !== detail.ownerKey) throw new Error('MEMBER_CHANGED');
          if (result.action !== payload.action) throw new Error('ACTION_RESPONSE_MISMATCH');
          return result;
        };
        if (uploading) {
          if (typeof ctx.fileUpload?.upload !== 'function') throw new Error('UPLOAD_UNAVAILABLE');
          current();
          const receipt = await ctx.fileUpload.upload(boundTask.sessionId, file, file.name, signal);
          current();
          if (!receipt?.ok || !productionText(receipt.value?.receiptId)) throw new Error(receipt?.error?.code ?? 'UPLOAD_FAILED');
          const bound = await call({ action: 'bindAudioSource', sessionId: boundTask.sessionId, receiptId: receipt.value.receiptId });
          if (bound.source?.kind !== 'audio' || !productionText(bound.source.sourceId, 128) || !productionSha(bound.source.sha256))
            throw new Error('SOURCE_BIND_FAILED');
          style.audio.music = { mode: 'selected', sourceId: bound.source.sourceId, volume: change.volume };
        }
        const validDraft = draft => productionObject(draft) && productionText(draft.draftId) && Number.isSafeInteger(draft.version) && draft.version > 0 &&
          canonical(draft.target) === canonical({ kind: 'editing' }) && draft.scope === 'task' && canonical(draft.task) === canonical(boundTask);
        const { draft: opened } = await call({ action: 'openDraft', target: { kind: 'editing' }, scope: 'task', task: boundTask, contextSessionId: boundTask.sessionId });
        if (!validDraft(opened)) throw new Error('MUSIC_DRAFT_MISMATCH');
        const { draft: patched } = await call({ action: 'patchDraft', ref: { draftId: opened.draftId, version: opened.version }, patch: style });
        if (!validDraft(patched) || patched.draftId !== opened.draftId || patched.version !== opened.version + 1 || canonical(patched.style) !== canonical(style))
          throw new Error('MUSIC_DRAFT_MISMATCH');
        const request = { action: 'repair', workId: selected.workId, version: selected.version, musicOnly:true,
          draftRefs: [{ draftId: patched.draftId, version: patched.version }] };
        return { request: JSON.parse(JSON.stringify(request)), submit: () => {
          current();
          return readWorks(request, signal, selected.ownerEpoch);
        } };
      };
      // Share only navigation/list UI state; root and Session mounts require distinct handles.
      const handle = createVideoCardViewStore();
      const view = handle.create();
      const viewStore = { ...handle, create: () => view };
      const tabStore = createVideoCardViewStore();
      const panelKey = 'videoCard';
      const libraryPanel = 'video-cards';
      const videoCardTabId = '@baishang-ai/dsh-delivery-results/video-card';
      const openSelection = selection => {
        const fail = (code, error) => {
          view.actions.navigationError(code);
          if (error) console.error('[HUIZUO_VIDEO_UI]', JSON.stringify({ schemaVersion: 1, event: 'open-detail-failed', code, message: error instanceof Error ? error.message : String(error) }));
          return false;
        };
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        if (!access.allowed) return fail('MEMBER_REQUIRED');
        const navigationSelection = { ...selection, ownerKey: access.ownerKey, generation: access.generation };
        const active = ctx.sidebarRight.active();
        const previous = view.getSnapshot().selection;
        const sameWork = previous?.kind === 'work' && navigationSelection.kind === 'work' &&
          previous.workId === navigationSelection.workId && previous.ownerKey === access.ownerKey &&
          previous.generation === access.generation && (navigationSelection.version === undefined || previous.version === navigationSelection.version);
        if ((sameWork || canonical(previous) === canonical(navigationSelection)) && active?.kind === panelKey) {
          if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
          ctx.sidebarRight.focus(active.id);
          view.actions.navigationError(null);
          return true;
        }
        const navigation = beginNavigation();
        if (!navigation) return fail('NAVIGATION_REJECTED');
        try {
          if (ctx.layout.panelInfo.getSnapshot().activePanelId !== libraryPanel
            && !ctx.layout.selectPanel(null, navigation)) return fail('NAVIGATION_REJECTED');
          ctx.sidebarRight.openTab(panelKey, { params: navigationSelection });
          view.actions.select(navigationSelection);
          view.actions.navigationError(null);
          return true;
        } catch (error) {
          return fail(ctx.sidebarRight.mounted.getSnapshot() === undefined ? 'SESSION_REQUIRED' : 'OPEN_DETAIL_FAILED', error);
        }
      };
      const openList = (workId, version) => productionText(workId) && (version === undefined || validWorkVersion(version))
        ? openSelection({ kind: 'work', workId, ...(version === undefined ? {} : { version }) }) : false;
      const openLegacy = target => productionText(target?.sessionId) && Number.isSafeInteger(target.turn) && target.turn >= 0
        && Number.isSafeInteger(target.closingSeq) && target.closingSeq >= 0 && Number.isSafeInteger(target.recordSeq) && target.recordSeq >= 0
        && (target.taskId === null || productionText(target.taskId)) ? openSelection({ kind: 'legacy', ...target }) : false;
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: videoCardTabId, kind: panelKey, priority: 'builtin', mainPanel: libraryPanel,
        title: () => ctx.locale.bind(NS)('videoCards'),
      }), 'video card tab type');
      // D7-VC (D7-2, D7-4): settings pages and the readiness panel open the 视频卡片 by section id 'video-card'
      // (optionally one work). Navigation only; nothing is read or changed until the card itself reads.
      ctx.effect(() => ctx.on?.('settings/open-section', (id, target, onAccepted) => {
        if (id !== 'video-card' || !ctx.uiWorkspace.directoryAccess.getSnapshot().allowed) return;
        if (!ctx.layout.selectPanel(libraryPanel)) return;
        if (productionText(target?.workId)) openList(target.workId, validWorkVersion(target?.version) ? target.version : undefined);
        onAccepted?.();
      }), 'video card section navigation');
      let leaving = false;
      const registerLeaveGuard = (guard, mainOnly = false) => {
        const owner = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const check = () => {
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          return !next.allowed || next.generation !== owner.generation || next.ownerKey !== owner.ownerKey || leaving || guard();
        };
        const main = ctx.layout.registerNavigationGuard(check);
        const right = mainOnly ? () => {} : ctx.sidebarRight.registerCloseHandler(panelKey, () => {
          if (!check()) throw new Error('VIDEO_CARD_LEAVE_REJECTED');
        });
        return () => { right(); main(); };
      };
      const beginNavigation = () => ctx.uiWorkspace.directoryAccess.getSnapshot().allowed ? ctx.layout.beginNavigation() : null;
      const readSourceConversation = async (target, signal, expectedEpoch) => {
        if (!productionText(target.workId) || !validWorkVersion(target.version)) throw new Error('SOURCE_BINDING_INVALID');
        const result = await readWorks({ action: 'sourceConversation', workId: target.workId, version: target.version }, signal, expectedEpoch);
        const source = result.sourceConversation;
        if (result.action !== 'sourceConversation' || result.workId !== target.workId || result.version !== target.version
            || !productionText(result.ownerKey) || !productionText(result.ownerEpoch) || !productionObject(source)
            || !['available', 'archived', 'missing', 'unbound', 'unknown', 'forbidden'].includes(source.status))
          throw new Error('SOURCE_BINDING_INVALID');
        if (source.status === 'available' && (!productionText(source.sessionId) || !productionObject(source.workspace)
            || !productionText(source.workspace.workspaceId) || !productionText(source.workspace.path, 8192)))
          throw new Error('SOURCE_BINDING_INVALID');
        return { ownerKey: result.ownerKey, ownerEpoch: result.ownerEpoch, workId: result.workId, version: result.version,
          sourceConversation: { status: source.status, ...(source.status === 'available'
            ? { sessionId: source.sessionId, workspace: { workspaceId: source.workspace.workspaceId, path: source.workspace.path } } : {}) } };
      };
      const returnSource = async (target, signal) => {
        const owner = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const selected = view.getSnapshot().selection;
        const selectionRevision = view.getSnapshot().selectionRevision;
        const current = () => {
          signal.throwIfAborted();
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!next.allowed || next.generation !== owner.generation || next.ownerKey !== owner.ownerKey) throw new Error('MEMBER_CHANGED');
          if (selectionRevision !== view.getSnapshot().selectionRevision || selected !== view.getSnapshot().selection)
            throw new Error('WORK_IDENTITY_CHANGED');
        };
        current();
        const first = await readSourceConversation(target, signal);
        current();
        if (first.sourceConversation.status !== 'available') return first;
        const navigation = beginNavigation();
        if (!navigation) return first;
        current();
        const pending = AbortSignal.any([signal, navigation]);
        const latest = await readSourceConversation(target, pending, first.ownerEpoch);
        current(); pending.throwIfAborted();
        if (latest.sourceConversation.status !== 'available') return latest;
        if (latest.ownerKey !== first.ownerKey || canonical(latest.sourceConversation) !== canonical(first.sourceConversation))
          throw new Error('SOURCE_BINDING_INVALID');
        // The workspace owner consumes this exact accepted signal; it must not
        // ask a second leave question after the fresh source observation.
        ctx.uiWorkspace.openSession(latest.sourceConversation.sessionId, navigation, target.prompt === undefined
          ? undefined : { prompt: target.prompt, whenDraftExists: 'append' });
        return latest;
      };
      // Service lifetime survives list pagination/filtering and row remounts.
      // Pending IDs remain scoped to the exact account, Host owner epoch and target.
      const playbackOperations=new Map();
      const playWork=async({workId,version,status=false,newPlayback=false},signal)=>{
        const before=ctx.uiWorkspace.directoryAccess.getSnapshot(),epoch=serviceEpoch;
        signal=AbortSignal.any([signal,worksLifetime.signal].filter(Boolean));
        const current=()=>{const next=ctx.uiWorkspace.directoryAccess.getSnapshot();signal.throwIfAborted();
          if(disposed||epoch!==serviceEpoch||!before.allowed||!next.allowed||next.ownerKey!==before.ownerKey||next.generation!==before.generation)throw new Error('当前账号无权打开该视频');};
        const identity=await readHostIdentity({action:'readIdentity'},signal,current);current();
        const key=JSON.stringify([before.ownerKey,identity.value.ownerEpoch,workId,version]);
        const previous=playbackOperations.get(key);
        if(newPlayback&&previous&&!['PLAYING','OPENED_NOT_PLAYING','NOT_OPEN'].includes(previous.state))
          throw new Error('请先核对原播放操作');
        const receipt=previous&&!newPlayback?previous:{operationId:crypto.randomUUID(),state:'UNKNOWN'};
        playbackOperations.set(key,receipt);receipt.state='UNKNOWN';
        const operationId=receipt.operationId,action=status||previous&&!newPlayback?'play-status':'play';
        const response=await requestAction({action,ownerEpoch:identity.value.ownerEpoch,workId,version,operationId},signal);current();
        const value=response.result;
        if(response.action!==action||value?.workId!==workId||value.version!==version||value.operationId!==operationId||!Object.hasOwn(PLAYBACK_TEXT,value.state))throw new Error('打开结果待确认');
        receipt.state=value.state;
        return value;
      };
      const getRunReports = (sessionId, access) => {
        if (!productionText(sessionId, 200) || !access.allowed) return null;
        const scopeKey = JSON.stringify([sessionId, access.ownerKey, access.generation, serviceEpoch]);
        if (runReportScopes.has(scopeKey)) return runReportScopes.get(scopeKey);
        const epoch = serviceEpoch, service = serviceIdentity(ctx.remote.videoSettings), lifetime = worksLifetime.signal;
        const perform = async (name, request, callerSignal) => {
          const signal = AbortSignal.any([lifetime, callerSignal].filter(Boolean));
          const current = () => {
            signal.throwIfAborted();
            const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
            if (disposed || epoch !== serviceEpoch || serviceIdentity(ctx.remote.videoSettings) !== service)
              throw new Error('GENERATION_SERVICE_CHANGED');
            if (!next.allowed || next.ownerKey !== access.ownerKey || next.generation !== access.generation) throw new Error('MEMBER_CHANGED');
          };
          current();
          const identity = (await readHostIdentity({ action: 'readIdentity' }, signal, current)).value;
          current();
          const response = await ctx.remote.videoSettings[name]({ ...request, sessionId, ownerEpoch: identity.ownerEpoch }, signal);
          current();
          if (!response?.ok) throw workError(response?.error, 'RUN_REPORT_UNAVAILABLE');
          const value = response.value;
          if (name !== 'readRunReport') return value;
          if (!Array.isArray(value) || value.length > 16) throw new Error('RUN_REPORT_BINDING_INVALID');
          const seen = new Set();
          for (const row of value) {
            if (!runExact(row, ['sessionId','ownerKey','ownerEpoch','origin','report'])
              || row.sessionId !== sessionId || row.ownerKey !== identity.ownerKey || row.ownerEpoch !== identity.ownerEpoch
              || !runExact(row.origin, ['turn','turnStartSeq','humanMessageId','callId'])
              || !runInt(row.origin.turn, 0) || !runInt(row.origin.turnStartSeq, 0)
              || !runId(row.origin.humanMessageId) || !runId(row.origin.callId) || !runReportShape(row.report)
              || (request.runId !== undefined ? row.report.runId !== request.runId : row.origin.turn !== request.turn)
              || seen.has(row.report.runId)) throw new Error('RUN_REPORT_BINDING_INVALID');
            seen.add(row.report.runId);
          }
          return request.runId !== undefined ? value[0]?.report ?? null : value.map(row => row.report);
        };
        const api = { scopeKey, read: (request, signal) => perform('readRunReport', request, signal),
          subscribe: listener => ctx.remote.$on('runReport/updated', event => {
            if (!lifetime.aborted) listener(event);
          }),
          requestId: action => {
            const key = JSON.stringify([access.ownerKey, sessionId, action]);
            if (!runReportRequests.has(key)) runReportRequests.set(key, crypto.randomUUID());
            return runReportRequests.get(key);
          },
          stop: request => perform('stopRunReport', request),
          regenerate: request => perform('regenerateRunReport', request),
          account: request => perform('readRunReportAccount', request),
        };
        runReportScopes.set(scopeKey, api); return api;
      };
      const subtitleDrafts = new Map();
      const musicDrafts = new Map();
      const injected = () => ({ subtitleDrafts, musicDrafts, getRunReports, subscribeRunReportScope, readWorks, playWork, readSourceConversation, returnSource, prepareWorkMusic, openWorkCover, generationActions, readPreparations, callPreparation, openList, openLegacy, registerLeaveGuard, beginNavigation,
        retainLegacy: (sessionId, signal) => ctx.sessions.retain(sessionId, { source: 'videoCard', signal }),
        returnWorkspace: () => ctx.layout.selectPanel(null),
        selectWorkVersion: view.actions.version, markWorkChanged: view.actions.changed,
        hooks: { memberAccess: ctx.uiWorkspace.directoryAccess } });
      const closeVideoCardTabs = () => {
        for (const tab of ctx.sidebarRight.openTabs.getSnapshot()) {
          if (tab.kind === panelKey) ctx.sidebarRight.closeIn(tab.sessionId, tab.tabId);
        }
      };
      ctx.effect(() => {
        let access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const off = ctx.uiWorkspace.directoryAccess.subscribe(() => {
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          const changed = next.ownerKey !== access.ownerKey || next.allowed !== access.allowed;
          const mediaChanged = changed || next.generation !== access.generation;
          access = next;
          if (mediaChanged) { invalidateWorks('MEMBER_CHANGED'); pendingOperations.clear(); asrRetryObservations.clear(); }
          if (changed) { runReportRequests.clear(); invalidateGeneration('MEMBER_CHANGED'); closeVideoCardTabs(); subtitleDrafts.clear(); musicDrafts.clear(); view.actions.clear(); }
        });
        return () => { off(); leaving = true; closeVideoCardTabs(); subtitleDrafts.clear(); musicDrafts.clear(); view.actions.clear(); pendingOperations.clear(); asrRetryObservations.clear(); };
      }, "video cards member selection");
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main", key: libraryPanel, locale: NS,
        store: viewStore, inject: injected,
      }, VideoCardsPage));
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: videoCardTabId, locale: NS, store: tabStore, inject: injected,
        children: { 'video.card.legacy': { kind: 'single', scope: 'session' } },
      }, VideoCardPanel));
      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title', key: videoCardTabId, locale: NS, store: tabStore,
      }, VideoCardTabTitle));
      ctx.slots.inject('video.card.legacy', () => ctx.slots.register({
        name: 'video.card.legacy', locale: NS,
      }, LegacySessionCard));
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node', key: 'run-report-live', locale: NS, inject: injected,
      }, RunReportSlot));
      ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
        name: 'conversation.chat.turnTail', id: '@baishang-ai/dsh-delivery-results/run-report', order: -120, locale: NS, inject: injected,
      }, RunReportSlot));
      ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
        name: "conversation.chat.turnTail",
        id: "@baishang-ai/dsh-delivery-results",
        order: -100,
        locale: NS,
        inject: injected
      }, DeliveryCardSlot));
      ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
        name: "conversation.chat.turnTail",
        id: "@baishang-ai/dsh-delivery-results/publish-confirmation",
        order: -110,
        locale: NS,
      }, PublishConfirmCardSlot));
      ctx.slots.inject("conversation.chat.turnTail",()=>ctx.slots.register({
        name:"conversation.chat.turnTail",id:"@baishang-ai/dsh-delivery-results/technical-failure",order:-105,locale:NS,
        // D7-VC (D7-4): a refusal item opens the page that fixes it (navigation only).
        inject:()=>({openPage:page=>{if(Object.hasOwn(READINESS_PAGES,page))ctx.emit?.('settings/open-section',page);},
          exportDiagnostics:async sessionId=>{
            const result=await ctx.remote.commands.execute(sessionId,'/diagnostics',[]);
            const output=result?.ok?result.value?.result:null;
            if(!output||output.kind!=='success'||typeof output.text!=='string')throw new Error(output?.text??'DIAGNOSTICS_FAILED');
            return output.text;
          }}),
      },TechnicalFailureSlot));
    }

    exports.apply = apply;
    exports.technicalFailureUi = Object.freeze({Slot:TechnicalFailureSlot,technicalFailureFromEvent,readinessRefusal,ReadinessRefusal});
    exports.generationUiContracts = Object.freeze({ generationQuoteView, generationCostJob,
      acceptGenerationStatus, generationUsageView, GenerationCostCard, GenerationReadiness, GenerationWorkProgress });
    exports.runReportUi = Object.freeze({ RunReportCard, runReportView, RunReportSlot, runReportRefFromEvent, runReportDefinition });
    exports.publishConfirmationFromEvent = publishConfirmationFromEvent;
    exports.publishCardRows = publishCardRows;
    exports.publishScheduleText = publishScheduleText;
    exports.PublishConfirmCard = PublishConfirmCard;
    exports.PublishLoginCard = PublishLoginCard;
    exports.PublishSupportCard = PublishSupportCard;
    exports.publishSupportStops = publishSupportStops;
    exports.publishSupportLiftRequest = publishSupportLiftRequest;
    exports.refreshFile = refreshFile;
    exports.saveFile = saveFile;
    exports.DeliveryCard = DeliveryCard;
    exports.DeliveryCardSlot = DeliveryCardSlot;
    exports.deliveryRecordsFromProjection = deliveryRecordsFromProjection;
    exports.buildDeliveryLocationData = buildDeliveryLocationData;
    exports.deliveryRecordFromProjection = deliveryRecordFromProjection;
    exports.deliveryRecordFromEvent = deliveryRecordFromEvent;
    exports.formatDuration = formatDuration;
    exports.formatPlatform = formatPlatform;
    exports.inject = inject;
    exports.menuActionsFor = menuActionsFor;
    exports.reconcileDelivery = reconcileDelivery;
    exports.selectDelivery = selectDelivery;
    // D1-VC (chat D): read-only view contracts for unit tests; no new behaviour.
    exports.workCardContracts = Object.freeze({ WorkVideoPreview, OriginalRecoveryPanel, PostprocessLine, postprocessView, postprocessText, deliveredSourceRecord, recordText, workPlanView, versionTagText, publicationStatusText, deliveryStateText, verifyWorkFiles,
      deliveryFileActions, deliveryStatusText, deliveryRejectionText, deliveryFileResults, deliveryRejectedFileText, publishCopyHintKey, boundedRead, assetsOnlyVersion, editingFailureText, actionErrorText, technicalQcFindings, technicalQcWarningText, commitUnknownVersion, EDIT_COLOR_REFUSAL_CODES, EDIT_AUDIO_MISSING_CODES, WorkVersionTags, WorkSummary, WorkThumbnail, CoverPlayback, WorkCard, WorkCardSummary, VideoCardsLibrary, dictionaries: Object.freeze({ zh, en }) });
    return module.exports;
  }
});
