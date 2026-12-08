import { Context } from "@deepseek-ai/cordis";
import { ToolExecution } from "@deepseek-ai/dsh-tools";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { ImageAttachmentRef } from "@deepseek-ai/dsh-attachment/types";

//#region lib/types/types.d.ts
/** Aspect ratios with a selectable subtitle layout. */
declare const SUBTITLE_RATIOS: readonly ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
/** Aspect ratio used to look up a saved subtitle style. */
type SubtitleRatio = typeof SUBTITLE_RATIOS[number];
/** Ratio with its own subtitle override alongside the main 9:16 style. */
type AdditionalSubtitleRatio = Exclude<SubtitleRatio, '9:16'>;
/** Portrait or landscape layout for a platform cover. */
type Orientation = 'vertical' | 'horizontal';
/** Selects the subtitle, platform cover, editing, or generation settings to read or change. */
type Target = {
  kind: 'subtitle';
  ratio?: SubtitleRatio;
} | {
  kind: 'cover';
  platform: string;
  orientation: Orientation;
} | {
  kind: 'editing';
} | {
  kind: 'generation';
};
/** Determines whether an edit applies to a preview, an individual task, or member defaults. */
type Scope = 'preview' | 'task' | 'defaults';
/** Coordinates of an existing task in its source session. */
interface TaskRef {
  sessionId: string;
  taskId: string;
}
/** Draft identity and version used to detect changes between reads and writes. */
interface DraftRef {
  draftId: string;
  version: number;
}
/** Width and height of the layout in pixels. */
interface Canvas {
  width: number;
  height: number;
}
/** Horizontal text alignment inside the available box. */
type Align = 'left' | 'center' | 'right';
/** Policy for text that exceeds the available space. */
type Overflow = 'warn' | 'wrap' | 'fit-font';
/** Enabled state, color, and pixel width of a text outline. */
interface Stroke {
  enabled: boolean;
  color: string;
  widthPx: number;
}
/** Font catalog entry and face index within that font. */
interface FontFace {
  fontId: string;
  faceIndex: number;
}
/** Subtitle placement, font, line limits, and colors on the reference canvas. */
interface SubtitleStyle {
  fontId: string;
  enabled: boolean;
  referenceCanvas: Canvas;
  fontSizePx: number;
  color: string;
  stroke: Stroke;
  x: number;
  y: number;
  align: Align;
  maxLines: number;
  maxCharsPerLine: number;
  lineSpacingPx: number;
  safeLeft: number;
  safeRight: number;
  overflow: Overflow;
}
/** Layout and typography for a text layer on a cover. */
interface CoverText {
  fontId: string;
  sizeMode: 'classic-fit' | 'manual';
  fontSizePx: number;
  color: string;
  stroke: Stroke;
  align: Align;
  x: number;
  y: number;
  maxLines: number;
  lineSpacingPx: number;
}
/** Optional secondary cover text positioned independently or below the title. */
interface CoverSubtitle extends CoverText {
  enabled: boolean;
  positionMode: 'after-title' | 'absolute';
  gapEm: number;
}
/** Source cropping, focus, brightness, and gradient settings for the cover image. */
interface CoverBackground {
  fit: 'cover' | 'contain';
  cropPolicy: 'classic' | 'full-source';
  zoom: number;
  focusX: number;
  focusY: number;
  autoBrightness: boolean;
  brightness: number;
  gradient: {
    enabled: boolean;
    start: number;
    strength: number;
  };
}
/** Canvas, background, text layers, and safe area for one cover layout. */
interface CoverStyle {
  canvas: Canvas;
  background: CoverBackground;
  title: CoverText;
  subtitle: CoverSubtitle;
  titleAnchor: 'classic-reference' | 'visible-center';
  textMaxWidth: number;
  safeInset: number;
  overflow: Overflow;
}
/** Settings value for one supported editing target. */
type Style = SubtitleStyle | CoverStyle | EditingPreferences | GenerationPlan;
/** Versioned member settings for editing, generation, subtitles, and platform covers. */
interface Styles {
  schemaVersion: 1;
  editing?: EditingPreferences;
  generation?: GenerationPlan;
  /** The original 9:16 value stays authoritative; the other ratios have independent values. */
  subtitle: SubtitleStyle;
  subtitleRatios?: Partial<Record<AdditionalSubtitleRatio, SubtitleStyle>>;
  covers: Record<string, {
    vertical: CoverStyle;
    horizontal: CoverStyle;
  }>;
}
/** Partial subtitle edits with independently editable canvas and stroke fields. */
type SubtitlePatch = Partial<Omit<SubtitleStyle, 'referenceCanvas' | 'stroke'>> & {
  referenceCanvas?: Partial<Canvas>;
  stroke?: Partial<Stroke>;
};
/** Changes to one cover text layer, including partial outline settings. */
type CoverTextPatch = Partial<Omit<CoverText, 'stroke'>> & {
  stroke?: Partial<Stroke>;
};
/** Edits to a cover layout or its nested background and text layers. */
type CoverPatch = Partial<Omit<CoverStyle, 'canvas' | 'background' | 'title' | 'subtitle'>> & {
  canvas?: Partial<Canvas>;
  background?: Partial<Omit<CoverBackground, 'gradient'>> & {
    gradient?: Partial<CoverBackground['gradient']>;
  };
  title?: CoverTextPatch;
  subtitle?: CoverTextPatch & Partial<Pick<CoverSubtitle, 'enabled' | 'positionMode' | 'gapEm'>>;
};
/** One wire shape: optional-only union branches would strip another target's fields during decode. */
type StylePatch = Omit<SubtitlePatch, 'color'> & CoverPatch & Omit<EditingPatch, 'color'> & GenerationPatch & {
  color?: SubtitleStyle['color'] | EditingPatch['color'];
};
/** Value that can be represented in a JSON settings document. */
type JsonValue = null | boolean | number | string | JsonValue[] | {
  [key: string]: JsonValue;
};
/** Settings path and the values recorded before and after an edit. */
interface Change {
  path: string;
  before: JsonValue;
  after: JsonValue;
}
/** Font catalog description including availability and sampled glyph coverage. */
interface FontInfo extends FontFace {
  family: string;
  style: string;
  available: boolean;
  label?: string;
  chineseRecommended?: boolean;
  glyphSample?: string;
  glyphCheck?: 'SUPPORTED' | 'MISSING' | 'UNVERIFIED';
  missingGlyphs?: string[];
  reason?: string;
}
/** Resolved, pinned renderer input; never substitute an unavailable face. */
interface FontPin extends FontFace {
  path: string;
  sha256: string;
  family: string;
  style: string;
}
/** Files and receipt policy used to identify the local renderer. */
interface RendererIdentity {
  /** Current pinned producer receipt semantics; legacy snapshots omit this. */
  receiptPolicy?: 'codec-peak-v1';
  schemaVersion: 1;
  files: {
    path: string;
    sha256: string;
    bytes: number;
  }[];
}
/** Publishing platform and the cover layouts available for it. */
interface PlatformInfo {
  id: string;
  label: string;
  covers: Record<Orientation, {
    production: boolean;
    upload: boolean;
    note?: string;
    source?: string;
  }>;
}
/** File path paired with the expected SHA-256 digest of its contents. */
interface SourceFile {
  path: string;
  sha256: string;
}
/** File, sample, or registered source selected for use as media input. */
type SourceRef = (SourceFile | {
  sampleId: string;
} | {
  sourceId: string;
}) & {
  frameSeconds?: number;
};
/** Media input reference accepted by the settings interface. */
type Source = SourceRef;
/** Resolved source identity and content digest retained for later verification. */
interface BoundSource {
  sourceId: string;
  sha256: string;
  kind: 'image' | 'video' | 'audio';
  frameSeconds?: number;
}
/** Final visible text removes only sentence-final Chinese/English periods, commas and question marks.
 * Preserve internal punctuation, percentages, decimals, units and other symbols; original human exceptions remain scoped.
 * Derive equivalent text before the applicable request is frozen; preserve raw evidence, timing and layout.
 * Existing pinned inputs and frozen content are not rewritten. No model-provided policy flag is authority. */
interface Content {
  platformCopy?: Partial<Record<'douyin' | 'wechat_channels' | 'kuaishou', {
    title: string;
    description: string;
    lead?: string;
  }>>;
  title?: string;
  subtitle?: string;
  subtitleText?: string;
  /** Explicit authored timing in source seconds; not ASR evidence. */
  subtitleCues?: {
    text: string;
    start: number;
    end: number;
    layers?: {
      trackId: string;
      text: string;
      layout: {
        x?: number;
        y?: number;
        fontSizePx?: number;
        color?: string;
        maxLines?: number;
        maxCharsPerLine?: number;
        lineSpacingPx?: number;
        align?: 'left' | 'center' | 'right';
      };
    }[];
  }[];
  /** Pinned SRT/VTT input, parsed once into authored cues. */
  subtitleFile?: SourceFile;
  /** The Host records how the subtitles were supplied, independently of transcript coverage. */
  subtitleProvenance?: 'ASR' | 'SUBTITLE_FILE' | 'USER_EDITED';
  transcriptRefs?: SourceFile[];
  wav?: SourceFile;
}
/** Readiness of a sample and its diagnostic code. */
interface SampleAvailability {
  status: 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN';
  code: string | null;
}
/** Sample catalog metadata supplied by a renderer before the Host resolves a missing source. */
interface StyleSampleDescriptor {
  sampleId: string;
  label: string;
  provenance?: string;
}
/** Selectable sample with a Host-resolved material source and media kind. */
interface SampleInfo extends Required<StyleSampleDescriptor> {
  kind: 'image' | 'video';
}
/** Location and content identity of a renderer output with optional parent media evidence. */
interface ArtifactFile {
  /** Existing single-final renderer contract. */
  renderGraphVersion?: 1;
  /** Relative to the Host-owned output root; not a browser URL. */
  path: string;
  sha256: string;
  platform?: string;
  orientation?: Orientation;
  role?: string;
  parentSha256?: string;
  startSeconds?: number;
  endSeconds?: number;
  bytes?: number;
  /** An authenticated Host projection, when the carrier supplies one. */
  displayUrl?: string;
}
/** Nonvisual evidence retains its real type and never invents image dimensions. */
type Artifact = ArtifactFile & ({
  kind: 'video' | 'cover' | 'preview' | 'master';
  width: number;
  height: number;
} | {
  kind: 'audio' | 'transcript' | 'receipt';
  width?: never;
  height?: never;
});
/** Digests and clip information linking a preview artifact to its source. */
interface PreviewArtifactRef {
  artifactPath: string;
  sha256: string;
  sourceSha256: string;
  parentSha256?: string;
  clip?: Clip;
}
/** Result of a preview request bound to its draft, source, settings, and font inputs. */
interface Preview {
  editing?: EditingEvidence;
  comparison?: {
    before: PreviewArtifactRef | null;
    after: PreviewArtifactRef | null;
    unavailableReason?: string;
  };
  previewId: string;
  requestId: string;
  inputSha256: string;
  draftId: string;
  draftVersion: number;
  target: Target;
  settingsSha256: string;
  sourceSha256: string;
  fontPins: FontPin[];
  artifacts: Artifact[];
  measurements: RendererResult['measurements'];
  warnings: string[];
  status: 'RENDERED_LOCAL';
}
/** Editable settings for one target, with its base revision and most recent preview. */
interface Draft extends DraftRef {
  baseRevision: string;
  target: Target;
  scope: Scope;
  task: TaskRef | null;
  style: Style;
  preview: Preview | null;
  previewRequestId?: string;
  dirty: boolean;
  updatedAt: number;
}
/** Draft, task, and ownership coordinates associated with a settings operation. */
interface VideoSettingsContext {
  kind: 'video-settings-context.v1';
  draftId: string;
  draftVersion: number;
  target: Target;
  scope: Scope;
  task: TaskRef | null;
  previewId: string | null;
  ownerEpoch: string;
}
/** Host-probed original source. Absence on old snapshots is preserved. */
/** Internal normalized media; the Host validates its exact receipt before use. */
interface SourcePlan {
  mode: 'concat' | 'broll';
  clips: {
    source: SourceFile;
    startSeconds: number;
    endSeconds: number;
    atSeconds?: number;
    sourceTracks?: {
      video?: number;
      audio?: number;
    };
  }[];
}
/** Versioned record connecting a composition plan and its input to the output receipt. */
interface MediaComposition {
  schemaVersion: 1;
  source: MediaIngest['originalSource'];
  input: {
    mode: 'concat' | 'broll';
    primary: {
      source: MediaIngest['originalSource'];
      ingest: MediaIngest;
    };
    clips: {
      source: MediaIngest['originalSource'];
      ingest: MediaIngest;
      startSeconds: number;
      endSeconds: number;
      atSeconds?: number;
    }[];
  };
  plan: {
    frameCount: number;
    durationSeconds: number;
    [key: string]: unknown;
  };
  output: MediaIngest['originalSource'];
  receipt: SourceFile & {
    bytes: number;
  };
}
/** Relationship between original and working media, including normalization and their time bases. */
interface MediaIngest {
  schemaVersion: 1;
  originalSource: SourceFile & {
    kind: 'video';
  };
  workingSource: SourceFile & {
    kind: 'video';
  };
  clock: {
    id: string;
    videoStreamIndex: number;
    audioStreamIndex: number;
    frameRate: {
      numerator: number;
      denominator: number;
    };
    videoOriginSeconds: 0;
    audioOriginSamples: 0;
    nativeAudioRate: number;
    analysisSampleRate: 16000;
    frameCount: number;
    durationSeconds: number;
  };
  normalization: {
    mode: 'none' | 'vfr-cfr' | 'hdr-sdr-cfr' | 'timeline-cfr';
    parameters: JsonValue;
    implementationSha256: string;
    cacheKey: string | null;
    receipt: JsonValue;
  };
}
/** Stream duration, frame rate, and color metadata measured for a specific source digest. */
interface SourceInspection {
  schemaVersion: 1;
  sourceSha256: string;
  ffprobeSha256: string;
  streamIndex: number;
  durationSeconds: number;
  colorPrimaries: string | null;
  colorTransfer: string | null;
  colorSpace: string | null;
  colorRange: string | null;
  avgFrameRate: string | null;
  rFrameRate: string | null;
  timeBase: string | null;
}
/** A member-edited subtitle line on the completed, edited word timeline. */
interface SubtitleCueEdit {
  wordIndex: number;
  endWordIndex: number;
  text: string;
}
/** Frozen settings and inputs used by one task version and render operation. */
interface RenderSnapshot {
  cueEdits?: SubtitleCueEdit[];
  dialoguePlan?: SemanticSelectionPlan;
  composition?: MediaComposition;
  ingest?: MediaIngest;
  sourceInspection?: SourceInspection;
  /** Explicit user-selected run parent; absent in legacy/default snapshots. */
  outputDirectory?: string;
  /** Exact authority used for this source; the Host rechecks it before reuse. */
  sourceBinding?: {
    sourceId: string;
  } | {
    sampleId: string;
  } | {
    sessionId: string;
  };
  workId?: string;
  displayId?: string;
  operationId?: string;
  reservationId?: string;
  id: string;
  sha256: string;
  ownerKey: string;
  sessionId: string;
  taskId: string;
  version: number;
  defaultsRevision: string;
  draftRefs: DraftRef[];
  styles: Styles;
  targets: Target[];
  fonts: FontPin[];
  rendererIdentity: RendererIdentity;
}
/** Host-private display copy; never a model argument or a transcript/word revision.
 * Bind the complete pre-clip semantic source stream, then apply only after original cue grouping.
 * Source/hash encoding, exact coverage and empty/layer rules: T3 SUBTITLE-DISPLAY-CONTRACT-R10.json. */
interface SubtitleDisplayProjection {
  schemaVersion: 1;
  basis: 'TRANSCRIPT_WORDS' | 'AUTHORED_CUES';
  /** SHA-256 of the v1 source/owner/task/operation binding tuple; not display text or authority. */
  bindingSha256: string;
  /** Complete original source order, at most 20,000 units; no sparse or duplicate indices. */
  units: {
    sourceIndex: number; /** SHA-256 of this effective semantic unit before clip/remap/display, including timing/layers. */
    sourceSha256: string; /** May be empty for a verified empty display; the source unit and its cue remain. */
    text: string; /** Exact original layer order/IDs; text only, no timing or layout overrides. */
    layers?: {
      trackId: string;
      text: string;
    }[];
  }[];
}
/** Identity of the member, work version, source, and target canvas for an edited cover. */
interface EditedCoverBinding {
  ownerEpoch: string;
  sessionId: string;
  taskId: string;
  workId: string;
  workVersion: number;
  draftId: string;
  draftVersion: number;
  sourceSha256: string;
  target: {
    platform: string;
    orientation: Orientation;
  };
  canvas: {
    width: number;
    height: number;
  };
}
/** Edited image and project files bound to a particular cover revision. */
interface EditedCover {
  image: SourceFile;
  project: SourceFile;
  binding: EditedCoverBinding;
}
/** Request passed to the local renderer with the selected settings and source evidence. */
interface RendererInput {
  /** Frozen private inputs for a cover revision. A clean master uses the completed video clock. */
  coverSource?: {
    image?: SourceFile;
    editing?: SourceFile;
    master?: SourceFile;
    originalRequest?: SourceFile;
  };
  /** Existing image declarations owned by an earlier version in a copy-only revision. */
  reusedCovers?: (SourceFile & {
    platform: string;
    orientation: Orientation;
    snapshotSha256: string;
  })[];
  /** Host-only execution budget; excluded from stable operation intent. */
  execution?: {
    schemaVersion: 1;
    scratchRoot: 'tmp';
    budgetMs: number;
    remainingTimeoutMs: number; /** Native advancing frames/time or completed stages renew this bounded stall window. */
    progressTimeoutMs?: number;
  };
  editing?: RendererEditing;
  clip?: Clip;
  subtitleRevision?: SubtitleRevision;
  /** Frozen with the existing intent/request; absent legacy inputs keep their original behavior. */
  subtitleDisplay?: SubtitleDisplayProjection;
  /** Host-pinned locked-dialogue.v2 evidence used only for inferred subtitle recovery. */
  lockedDialogue?: SourceFile;
  /** Adopted local word timing for pause removal when the generation script supplies display cues. */
  pauseAsr?: {
    transcripts: SourceFile[];
    wav: SourceFile;
  };
  schemaVersion: 1;
  mode: 'preview' | 'final';
  snapshot: RenderSnapshot;
  source: SourceFile & {
    kind: 'image' | 'video';
    frameSeconds?: number;
  };
  content: Omit<Content, 'transcriptRefs'> & {
    /** Preserve the original local draft as a publication artifact. It still needs publisher validation. */wechatTitleDraft?: true;
    transcripts?: SourceFile[];
    wav?: SourceFile; /** Host-resolved original-session uploads for one explicit cover revision. */
    editedCover?: EditedCover;
  };
  /** Newly allocated absolute output directory; only the Host sets it. */
  outputRoot: string;
  runtime: {
    ffmpeg: SourceFile;
    ffprobe: SourceFile;
  };
}
/** Renderer outcome, registered artifacts, and measurements associated with the frozen request. */
interface RendererResult {
  /** Adapter-added pin; excluded from the renderer's on-disk result body. */
  evidence?: SourceFile & {
    bytes: number;
  };
  editing?: EditingEvidence;
  schemaVersion: 1;
  status: 'RENDERED_LOCAL';
  snapshotId: string;
  snapshotSha256: string;
  sourceSha256: string;
  requestSha256: string;
  requestFileSha256: string;
  artifacts: Artifact[];
  measurements: {
    [key: string]: JsonValue;
  };
  warnings: string[];
}
/** Fonts, samples, limits, and renderer identity available to local preparation. */
interface RendererCapabilities {
  fonts: (FontPin & Partial<FontInfo> & {
    available: boolean;
    reason?: string;
  })[];
  rendererIdentity: RendererIdentity;
  limits: Record<string, number>;
  sampleAvailability?: SampleAvailability;
  samples: (StyleSampleDescriptor & {
    source: RendererInput['source'];
    wav?: SourceFile;
    transcripts?: SourceFile[];
  })[];
}
/** Recorded result connecting a render to its task version, snapshot, and execution evidence. */
interface RenderReceipt {
  work_id?: string;
  display_id?: string;
  operation_id?: string;
  reservation_id?: string;
  editing?: EditingEvidence;
  /** Scoped facts recorded only after the Host's existing file checks complete. */
  facts?: RenderFacts;
  schema_version: 'baishang-video-settings-render.v1';
  task_id: string;
  session_id: string;
  version: number;
  redo_of_version: number | null;
  snapshot: {
    id: string;
    sha256: string;
    path: string;
    file_sha256: string;
  };
  request_sha256: string;
  output_root: string;
  artifacts: Artifact[];
  manifest_path: string;
  manifest_sha256: string;
}
/** Identity and file integrity checks recorded for a render. */
type RenderFactCheck = 'RENDER_BINDING_VERIFIED' | 'INPUT_FILES_VERIFIED' | 'RENDER_REQUEST_FILE_VERIFIED' | 'ARTIFACT_FILES_VERIFIED' | 'PREVIEW_PARENTS_VERIFIED' | 'SNAPSHOT_FILE_VERIFIED';
/** Media quality or source-evidence warning associated with a render or a particular target. */
interface RenderWarning {
  code: 'ASR_ACCURACY_UNVERIFIED' | 'BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16' | 'PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED' | 'SYNTHETIC_PREVIEW_NOT_ASR' | 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD' | 'LOW_OR_MISSING_WORD_CONFIDENCE' | 'BLACK_SPAN' | 'FIRST_FRAME_BLACK' | 'SILENCE_SPAN' | 'CLIPPED_PCM_SAMPLES' | 'LOUDNESS_TARGET_MISSED';
  message?: string;
  target?: Target;
}
/** Measured outputs, completed checks, and warnings from a local render. */
interface RenderFacts {
  /** Original recognition remains review-required after editing or text correction. */
  asr?: AsrReviewEvidence;
  /** Present together on new receipts; absent on historical receipts. Path is output-root relative. */
  rendererResult?: SourceFile & {
    bytes: number;
  };
  rendererWarnings?: string[];
  schemaVersion: 1;
  stage: 'LOCAL_RENDER_COMPLETED';
  /** Reservation intent digest, distinct from the renderer request digest. */
  requestDigest: string;
  requestFileSha256: string;
  checks: RenderFactCheck[];
  /** Bounded renderer measurements, not an ASR or visual-quality assessment. */
  measurements: {
    renderer?: RendererResult['measurements'];
    targets?: {
      target: Target;
      canvas: Canvas;
    }[];
    editing?: {
      beforeDurationSeconds: number;
      afterDurationSeconds: number;
      pauseReducedSeconds?: number;
    };
  };
  warnings: RenderWarning[];
}
/** Requested and achievable duration ranges together with frame precision. */
interface DurationFailureDetails {
  achievableMinSeconds: number;
  achievableMaxSeconds: number;
  requestedMinSeconds: number;
  requestedMaxSeconds: number;
  frameDurationSeconds: number;
}
/** Member preference only; never a paid-generation grant. Amounts are exact micro-CNY. */
/** Read-only setup evidence from the existing Host; never execution permission. */
type MediaReadinessPlatformCheck = {
  state: 'READY';
  code: null;
} | {
  state: 'UNAVAILABLE';
  code: string;
};
/** Result of checking the pinned local media dependencies. */
type MediaReadinessDependencies = {
  state: 'READY';
  code: null;
  verification: 'PINNED_FILES_ONLY_INFERENCE_NOT_RUN';
} | {
  state: 'UNAVAILABLE';
  code: string;
  verification: 'NOT_RUN' | 'FAILED';
};
/** Availability and identity of a configured materials, output, or storage directory. */
type MediaReadinessDirectory = {
  role: 'materials' | 'output' | 'storage';
} & ({
  path: null;
  state: 'NOT_CONFIGURED';
  code: 'MEDIA_DIRECTORY_NOT_CONFIGURED';
} | {
  path: string;
  state: 'UNAVAILABLE';
  code: 'MEDIA_DIRECTORY_CHANGED' | 'MEDIA_DIRECTORY_UNAVAILABLE' | 'MEDIA_DIRECTORY_PERMISSION_DENIED' | 'SOURCE_NOT_FOUND';
} | {
  path: string;
  state: 'READY';
  code: null;
  device: string;
  inode: string;
  permissionCheck: 'ACCESS_AND_DIRECTORY_READ';
});
/** Decimal byte strings preserve filesystem values beyond Number.MAX_SAFE_INTEGER. */
interface MediaReadinessVolume {
  device: string;
  estimatedBytes: string;
  freeBytes: string;
  requiredFreeBytes: string;
  paths: {
    path: string;
    inode: string;
    role: 'output' | 'storage';
    estimatedBytes: string;
  }[];
}
/** Free-space observations for the target and the volumes involved in media work. */
type MediaReadinessDisk = {
  targetFreeBytes: 100000000000;
  volumes: MediaReadinessVolume[];
} & ({
  state: 'READY';
  targetMet: boolean;
  code: null;
  scope: 'SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE';
} | {
  state: 'UNAVAILABLE';
  code: string;
});
/** Combined view of platform, dependency, directory, and disk checks before media work. */
type MediaReadiness = {
  schemaVersion: 1; /** READY describes this inspection; targetMet:false is still allowed. Task writes recheck estimates. */
  state: 'READY' | 'UNAVAILABLE';
  platform: {
    installation: MediaReadinessPlatformCheck & {
      minimumMacOS: 15;
    };
    asr: MediaReadinessPlatformCheck & {
      minimumMacOS: 15;
    };
  };
  dependencies: MediaReadinessDependencies; /** Host emits the three roles once each; the wire also checks this invariant. */
  directories: MediaReadinessDirectory[];
  disk: MediaReadinessDisk;
} | {
  /** No Host binding: retain minimal unknown evidence without inventing checked fields. */schemaVersion: 1;
  state: 'UNAVAILABLE';
  platform: {
    installation: {
      state: 'UNKNOWN';
    };
    asr: {
      state: 'UNKNOWN';
    };
  };
  dependencies: {
    state: 'UNAVAILABLE';
    code: 'MEDIA_READINESS_UNAVAILABLE';
  };
  directories: [];
  disk: {
    state: 'UNKNOWN';
    code: 'MEDIA_READINESS_UNAVAILABLE';
  };
};
/** Saved original run from the existing Host journal; never a new execution grant. */
interface TaskRunRecord {
  schema: 'huizuo-task-run.v1';
  /** Stable original execution.key, retained even when stopBinding is null. */
  id: string;
  sentence: {
    text: string;
    humanMessageId: string;
    contentSha256: string;
    capturedAt: string;
  };
  /** Actual bound Host pipeline plan; distinct from the planner-only acceptance fixtures. */
  plan: {
    source: 'HOST_PIPELINES';
    items: {
      id: string;
      kind: 'produce' | 'seedance' | 'publish';
      settingsSha256: string;
      dependsOn: string[];
      title: string | null;
      roles: string[];
      generation: {
        duration: number | null;
        ratio: string | null;
      } | null;
      publication: {
        platforms: string[];
        unsupported: string[];
      } | null;
    }[];
  };
  steps: {
    pipelineId: string;
    callId: string;
    operationId: string | null;
    stage: string;
    tool: string;
    state: string;
    startedAt: string | null;
    endedAt: string | null;
    reasonCode: string | null;
  }[];
  result: {
    status: TaskExecutionReport['status'];
    items: TaskExecutionReport['items'];
    stop: TaskExecutionReport['stop'];
  };
  time: {
    startedAt: string;
    updatedAt: string;
    finishedAt: string | null;
    elapsedMs: number | null;
  };
  cost: TaskExecutionReport['items'][number]['cost'];
  failureReasons: {
    pipelineId: string;
    callId: string | null;
    code: string;
    message: string | null;
    at: string | null;
  }[];
}
/** Projection of existing Host records, not a model assertion or a second task store. */
interface TaskExecutionReport {
  /** Missing or null on legacy records; saved original run, never a stop permission. */
  run?: TaskRunRecord | null;
  schema: 'huizuo-task-report.v1';
  task: TaskRef;
  /** Exact active execution locator, never authority. Missing on legacy reports means stopping is unavailable. */
  stopBinding: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'STOPPED' | 'FAILED';
  defaultsRevision: string | null;
  items: {
    id: string;
    kind: 'edit' | 'generate' | 'publish';
    dependsOn: string[];
    state: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'UNKNOWN' | 'STOPPED';
    reasonCode: string | null;
    workId: string | null;
    version: number | null;
    sourceRef: string | null;
    originalRequestId: string | null;
    platform: string | null;
    url: string | null;
    cost: {
      amountUnits: string | null;
      currency: 'CNY';
      amountScale: 1000000;
      evidence: 'UNKNOWN' | 'LOCAL_LEDGER' | 'PROVIDER';
    };
    adaptations: string[];
  }[];
  stop: {
    requestedAt: string;
    localBarrierAt: string | null;
    remoteAccepted: boolean;
  } | null;
}
/** Cost policy with currency and integer units for the spending limit. */
interface GenerationCostPolicyInput {
  mode: 'always' | 'threshold';
  currency: 'CNY';
  amount_scale: 1000000;
  max_amount_units: string | null;
}
/** State and diagnostic code for one generation prerequisite. */
interface GenerationReadinessCheck {
  state: 'ready' | 'blocked' | 'unknown';
  code: string | null;
}
/** Local prerequisite checks and provider verification state for a generation plan. */
interface GenerationReadiness {
  schemaVersion: 1;
  localState: 'ready' | 'blocked';
  provider: GenerationReadinessCheck;
  credential: GenerationReadinessCheck;
  /** Account directory advice; zero roles is valid. Only selected roles gate preparation. */
  roles: GenerationReadinessCheck & {
    readyCount: number;
    totalCount: number;
  };
  policy: GenerationReadinessCheck;
  catalog: GenerationReadinessCheck;
  ffmpeg: GenerationReadinessCheck;
  providerVerification: 'NOT_RUN';
}
/** Requested and effective concurrency limits at a specific member configuration revision. */
interface GenerationConcurrency {
  ownerEpoch: string;
  revision: string;
  maxConcurrent: number;
  effectiveMaxConcurrent: number;
  verifiedProviderLimit: null;
}
/** Action-specific requests accepted by the video settings service. */
type VideoSettingsRequest = {
  action: 'readIdentity';
  traceId?: string;
} | {
  action: 'readGenerationConcurrency';
  ownerEpoch: string;
} | {
  action: 'saveGenerationConcurrency';
  ownerEpoch: string;
  expectedRevision: string;
  maxConcurrent: number;
} | {
  action: 'prepareSelectionFrames';
  ownerEpoch: string;
  task: TaskRef;
  operationId: string;
  expectedAttemptId: string;
  timestamps: number[];
} | {
  action: 'readPreparation';
  selectionOffset?: number;
  ownerEpoch: string;
  task: TaskRef;
  operationId: string;
} | {
  action: 'retryPreparation' | 'cancelPreparation';
  ownerEpoch: string;
  task: TaskRef;
  operationId: string;
  expectedAttemptId: string;
} | {
  action: 'read';
  traceId?: string;
  projection?: 'metadata' | 'fonts' | 'capabilities' | 'generation' | 'preparations';
  draftId?: string;
  sessionId?: string;
  includePersistenceBinding?: true;
} | {
  action: 'ensureTask';
  ownerEpoch: string;
} | {
  action: 'openDraft';
  ownerEpoch: string;
  target: Target;
  scope?: Scope;
  task?: TaskRef;
  contextSessionId?: string;
} | {
  action: 'patchDraft';
  ownerEpoch: string;
  ref: DraftRef;
  patch: StylePatch;
} | {
  action: 'resetDraft';
  ownerEpoch: string;
  ref: DraftRef;
} | {
  action: 'copyStyle';
  ownerEpoch: string;
  ref: DraftRef;
  targets: Target[];
} | {
  action: 'preview';
  ownerEpoch: string;
  ref: DraftRef;
  content: Content;
  source?: Source;
  clip?: Clip;
} | {
  action: 'saveDefault';
  ownerEpoch: string;
  ref: DraftRef;
  expectedRevision: string;
  previewId?: string;
} | {
  action: 'applyTask';
  ownerEpoch: string;
  ref: DraftRef;
  task: TaskRef;
  previewId?: string;
} | {
  action: 'render';
  ownerEpoch: string; /** Recover the existing operation only; a missing reservation must never allocate or render. */
  recoveryOnly?: true; /** Preserve the complete original video/audio while materializing only publication copy. */
  sourceCopy?: true; /** A stored pre-media rejection permits at most one explicitly bound successor. */
  continuation?: {
    expectedRevision: number;
    originalInputDigest: string;
    inputRevision: string;
    successorInputDigest: string;
  }; /** Select an original writer record; never supplies retry authority or private paths. */
  writerContinuation?: {
    recordId: string;
    preparedSha256: string;
  };
  operationId?: string;
  task: TaskRef;
  draftRefs?: DraftRef[];
  targets: Target[];
  content: Content;
  source: Source;
  asrLanguage?: string;
  selectionGoal?: string;
  dialogueReview?: true;
  selectionPlan?: SemanticSelectionPlan; /** Private Host binding from the original generation job; not a model-provided script. */
  lockedDialogue?: SourceFile;
  sourceTracks?: {
    video?: number;
    audio?: number;
  };
  sourcePlan?: SourcePlan;
  selectionSources?: Array<{
    operationId: string;
    attemptId: string;
    transcriptSha256: string;
    ranges: Array<{
      startSeconds: number;
      endSeconds: number;
    }>;
    dialogue?: NonNullable<SemanticSelectionPlan['dialogue']>;
  }>;
  clip?: Clip;
  redoOfVersion?: number;
  outputDirectory?: string;
} | {
  action: 'artifact';
  ownerEpoch: string;
  previewId: string;
  artifactPath: string;
} | {
  action: 'bindSource';
  ownerEpoch: string;
  sessionId: string;
  receiptId: string;
  frameSeconds?: number;
} | {
  action: 'bindAudioSource';
  ownerEpoch: string;
  sessionId: string;
  receiptId?: string;
  source?: SourceFile;
} | {
  action: 'inspectPlan';
  ownerEpoch: string;
  ref: DraftRef;
  sessionId?: string;
} | {
  action: 'bindContext';
  ownerEpoch: string;
  ref: DraftRef | null;
  sessionId: string;
};
/** Member context and defaults revision associated with a settings response. */
interface ResponseIdentity {
  ownerKey: string;
  ownerEpoch: string;
  defaultsRevision: string;
}
/** Recognition evidence is independent of successful local media rendering. */
interface AsrReviewEvidence {
  operationId: string;
  attemptId: string;
  status: 'TRANSCRIBED_NOT_QC';
  semanticQC: 'UNVERIFIED';
  warnings: JsonValue[];
  emptyResult: false;
}
/** Text-free, original ASR input coordinates from a typed producer validation failure. */
interface AsrDiagnostic {
  schemaVersion: 1;
  reason: string;
  stage: 'TRANSCRIPT_VALIDATING' | 'TIMESTAMP_NORMALIZATION';
  segmentIndex: number | null;
  wordIndex: number | null;
  indexSpace: 'ORIGINAL_ASR_SEGMENT_WORDS';
  field: 'result' | 'text' | 'segments' | 'segment' | 'words' | 'word' | 'start' | 'end' | 'probability' | 'timing_groups';
  actual: null | boolean | number | {
    type: 'number';
    finite: boolean;
  } | {
    type: 'string' | 'array' | 'object';
    length: number;
  } | {
    type: 'unsupported';
  };
  constraint: string;
}
/** Safe current-operation read; filesystem and runtime bindings stay on the Host. */
interface DialoguePlan {
  task: TaskRef;
  operationId: string;
  sourceSha256: string;
  wavSha256: string;
  coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS';
  /** Omission retains full-source review; selected-ranges binds to this selection plan's ranges. */
  coverage?: 'all-words' | 'selected-ranges';
  /** Retain the original proposal budget when a later explicit revision replaces a proposal. */
  contextProposalCount?: number;
  corrections: {
    wordIndex: number;
    originalText: string;
    text: string;
    evidence: {
      kind: 'AUDIO_REVIEW' | 'USER_CONFIRMED' | 'CONTEXT_ONLY' | 'EXPLICIT_REVISION';
      note: string;
      context?: 'COMMON_WORD' | 'PROTECTED_ENTITY' | 'AMOUNT' | 'UNCERTAIN';
    };
  }[];
  sentences: {
    firstWordIndex: number;
    lastWordIndex: number;
  }[];
}
/** A Host-issued frame reference in the original preparation attempt; never a path or source hash. */
interface SelectionCoverFrameRef {
  operationId: string;
  attemptId: string;
  frameId: string;
}
/** Same visible-text rule as Content; explicit human wording remains the semantic source. */
interface SelectionCover {
  title?: string;
  subtitle?: string;
  frame?: SelectionCoverFrameRef;
}
/** Host-owned evidence on the existing preparation attempt, never accepted as model arguments. */
interface SelectionFrameEvidence {
  /** Must match the immutable selected.ingest.clock.id on this preparation. */
  clockId: string;
  /** Frozen before analysis from the original instruction and task; job.topic is not explicit user copy. */
  coverRequirements: {
    title: boolean;
    subtitle: boolean;
    frame: boolean;
  };
  /** At most six distinct actual frames. Existing frame pins cannot be replaced. */
  frames: {
    frameId: string;
    requestedSeconds: number;
    observedFrameIndex: number;
    observedSeconds: number;
    png: SourceFile & {
      bytes: number;
      width: number;
      height: number;
    }; /** Captured only from successful settled read_image content, not its value or presentationMeta. */
    readImage?: {
      callId: string;
      parentCallId: string;
      attachment: ImageAttachmentRef;
    }; /** Added only after the actual parent tool/result is committed and the exact image is found. */
    presentation?: {
      parentResultSeq: number; /** Counts image occurrences, as the existing image/offload event does, not all content blocks. */
      imageIndex: number;
    };
    /** Additional real parent calls only; keep the original readImage/presentation unchanged.
         * Host limits this append-only list to two attempts, including failed/pending ones.
         * Persist the actual parent call before one native read_image on the same verified PNG. */
    additionalPresentations?: {
      parentCallId: string; /** Same native receipt type; parentCallId must match this entry's actual parent. */
      readImage?: NonNullable<SelectionFrameEvidence['frames'][number]['readImage']>; /** Filled once, only from this parent's durable final image occurrence. */
      presentation?: NonNullable<SelectionFrameEvidence['frames'][number]['presentation']>;
    }[];
  }[];
  /** First accepted plan call; verify its retained original/additional image occurrences, then freeze all frame evidence. */
  planUse?: {
    callId: string;
    assistantMessageSeq: number;
  };
}
/** Host-internal result; the employee projection omits PNG paths and carries native image blocks. */
type SelectionFrameContext = {
  task: TaskRef;
  operationId: string;
  attemptId: string; /** Exact existing original/working pins, clock and normalization receipt; no guessed identity mapping. */
  ingest: MediaIngest;
  coordinateSystem: 'WORKING_SOURCE_SECONDS';
  frames: SelectionFrameEvidence['frames'];
} & ({
  speechEvidence: 'TRANSCRIBED';
  wavSha256: string;
  transcriptSha256: string;
} | {
  speechEvidence: Exclude<AsrPreparationView['speechEvidence'], 'TRANSCRIBED'>; /** Present only for actual verified artifacts; never manufacture hashes or ASR success for visual evidence. */
  wavSha256?: string;
  transcriptSha256?: string;
});
/** Selected time ranges and associated cover and platform copy for a selection attempt. */
type SemanticSelectionPlan = {
  cover?: SelectionCover;
  platformCopy?: Content['platformCopy'];
  attemptId: string;
  ranges: {
    startSeconds: number;
    endSeconds: number;
  }[];
  reason: string;
} & ({
  transcriptSha256: string;
  dialogue?: DialoguePlan;
  basis?: never;
  evidenceFrames?: never;
} | {
  basis: 'VISUAL_FRAMES';
  evidenceFrames: SelectionCoverFrameRef[];
  transcriptSha256?: never;
  dialogue?: never;
});
/** Source, transcript, instructions, and cover requirements available for selecting segments. */
interface SemanticSelectionContext {
  operationId: string;
  task: TaskRef;
  attemptId: string;
  goal: string;
  transcriptSha256: string;
  sourceSha256: string;
  wavSha256: string;
  durationSeconds: number;
  fps: number;
  speed: number;
  targetDuration: JsonValue;
  words: WorkWord[];
  offset: number;
  nextOffset: number | null;
  totalWords: number;
  request: JsonValue;
  semanticQC: 'UNVERIFIED';
  coverRequirements?: {
    title: boolean;
    subtitle: boolean;
    frame: boolean;
  };
}
/** Same original preparation; visual evidence does not assert speech, ASR success or permission to render. */
type VisualSelectionContext = Pick<SemanticSelectionContext, 'operationId' | 'task' | 'attemptId' | 'goal' | 'sourceSha256' | 'durationSeconds' | 'fps' | 'speed' | 'targetDuration' | 'request' | 'semanticQC' | 'coverRequirements'> & {
  basis: 'VISUAL_FRAMES';
  coordinateSystem: 'WORKING_SOURCE_SECONDS';
  clockId: string;
  speechEvidence: AsrPreparationView['speechEvidence'];
};
/** Persisted task, reservation and work-version identity for a local render operation. */
interface OriginalRenderOperation {
  task: TaskRef;
  operationId: string;
  workId: string;
  version: number;
  reservationId: string;
  kind: 'make' | 'repair';
  status: 'RESERVED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  /** Failure code recorded on this final version, when available. */
  failureCode?: string;
}
/** State of transcript preparation, including the original attempt and available selection evidence. */
interface AsrPreparationView {
  /** Digital silence describes the analyzed window, including when the source has an audio track. */
  speechEvidence: 'NO_AUDIO_STREAM' | 'DIGITAL_SILENCE' | 'EMPTY_TRANSCRIPTION_UNEXPLAINED' | 'TRANSCRIBED' | 'UNKNOWN';
  operationId: string;
  requestedOperationId?: string;
  processSettled: boolean;
  attempts: {
    attemptId: string;
    operationId: string;
    status: AsrPreparationView['status'];
    stage: AsrPreparationView['stage'];
    errorCode: string | null;
    processSettled: boolean;
  }[];
  task: TaskRef;
  attemptId: string;
  status: 'PREPARING' | 'TRANSCRIBED_NOT_QC' | 'FAILED' | 'UNKNOWN';
  stage: 'ANALYZING' | 'MODEL_LOADING' | 'TRANSCRIBING' | 'TRANSCRIPT_VALIDATING' | 'ADOPTED' | 'STOPPED' | null;
  errorCode: string | null;
  diagnostic: AsrDiagnostic | null;
  normalizationRevision: 'WHISPER_SHARED_BOUNDARY_V2' | null;
  semanticQC: 'UNVERIFIED';
  warnings: JsonValue[];
  emptyResult: boolean | null;
  automaticRetry: false;
  /** Generic retry middleware must never replay a media operation. */
  retryable: false;
  recovery: {
    action: 'query' | 'reprocessRaw' | 'retryInference' | 'none';
    reason: string;
    willRunInference: boolean | null;
  };
  canRetry: boolean;
  parentAttemptId: string | null;
  processingRevision: string | null;
  reusedInference: boolean;
  hostAdopted: boolean;
  cancelled: boolean;
  render: {
    workId: string;
    version: number;
  } | null;
}
/** Successful settings response with the payload for the requested action. */
type VideoSettingsSuccess = ResponseIdentity & {
  ok: true;
} & ({
  action: 'readGenerationConcurrency' | 'saveGenerationConcurrency';
  generationConcurrency: GenerationConcurrency;
} | {
  action: 'ensureTask';
  currentTask: TaskRef;
  created: boolean;
} | {
  action: 'selectionFramesPrepared';
  selectionFrames: SelectionFrameContext;
} | {
  action: 'readPreparation' | 'cancelPreparation' | 'retryPreparation';
  preparation: AsrPreparationView | null;
  operation?: OriginalRenderOperation;
  selection?: SemanticSelectionContext | VisualSelectionContext;
  render?: RenderReceipt;
} | {
  action: 'read';
  features?: {
    perSourceSelection: 1;
  };
  preparations?: AsrPreparationView[];
  generationReadiness?: GenerationReadiness;
  styles: Styles;
  fonts: FontInfo[];
  platforms: PlatformInfo[];
  samples: SampleInfo[];
  sampleAvailability: SampleAvailability;
  limits: Record<string, number>;
  draft?: Draft;
  currentTask: TaskRef | null;
  taskBaseline?: {
    status: 'creation' | 'execution' | 'adoption' | 'migration-required';
    revision?: string;
  };
  persistenceBinding?: {
    root: string;
  };
} | {
  action: 'openDraft';
  draft: Draft;
} | {
  action: 'patchDraft';
  draft: Draft;
  changes: Change[];
} | {
  action: 'resetDraft';
  draft: Draft;
  changes: Change[];
} | {
  action: 'copyStyle';
  drafts: Draft[];
} | {
  action: 'preview';
  draft: Draft;
  preview: Preview;
} | {
  action: 'saveDefault';
  draft: Draft;
  styles: Styles;
  changes: Change[];
} | {
  action: 'applyTask';
  draft: Draft;
} | {
  action: 'selectionPrepared';
  selection: SemanticSelectionContext | VisualSelectionContext;
} | {
  action: 'render';
  render: RenderReceipt;
} /** Verified preview images are capped at 8 MiB; rendered MP4 clips at 32 MiB. */ | {
  action: 'artifact';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4';
  base64: string;
} | {
  action: 'bindSource';
  source: BoundSource;
} | {
  action: 'bindAudioSource';
  source: BoundSource;
} | ({
  action: 'inspectPlan';
  draft: Draft;
} & PlanInspection) | {
  action: 'bindContext';
  context: VideoSettingsContext | null;
  draft?: Draft;
});
/** Failure code and action-specific diagnostic details returned by the settings service. */
interface VideoSettingsError {
  stage?: string;
  operationId?: string;
  received_type?: 'missing' | 'null' | 'boolean' | 'integer' | 'number' | 'string' | 'array' | 'object';
  details?: {
    requiredBytes?: number;
    availableBytes?: number;
    stage?: string;
    conflictWordIndex?: number;
    wordStart?: number;
    wordEnd?: number;
    frameRate?: string;
    speed?: number;
    coordinateSystem?: 'SOURCE_WAV_ABSOLUTE_SECONDS';
    sourceSha256?: string;
    wavSha256?: string;
    requestedRanges?: {
      startSeconds: number;
      endSeconds: number;
    }[];
    alignedRanges?: [number, number][];
    rangesTruncated?: boolean;
    automaticSnap?: 'NOT_APPLIED';
  };
  /** Dispatch facts only. UNKNOWN requires original-operation readback. */
  execution?: {
    state: 'NOT_STARTED' | 'UNKNOWN';
  };
  preMediaRejection?: {
    revision: number;
    inputDigest: string;
    inputRevision: string;
  };
  code: string;
  message: string;
  retryable: boolean;
  field?: string;
  expected?: string;
  hint?: string;
  diagnostics?: {
    failureField?: string;
    resourceFacts?: {
      actualBytes?: number;
      maxBytes?: number;
      durationMilliseconds?: number;
      maxDurationMilliseconds?: number;
      frameCount?: number;
      maxFrames?: number;
      decodedAudioBytes?: number;
      maxDecodedAudioBytes?: number;
    };
    clockFacts?: {
      containerStartTime?: string | number | null;
      videoStartTime?: string | number | null;
      videoStartPts?: string | number | null;
      videoTimeBase?: string | number | null;
      audioStartTime?: string | number | null;
      audioStartPts?: string | number | null;
      audioTimeBase?: string | number | null;
    };
  };
}
/** Failed settings operation with its error and available ownership or revision context. */
interface VideoSettingsFailure {
  ok: false;
  action: VideoSettingsRequest['action'];
  error: VideoSettingsError;
  ownerKey?: string;
  ownerEpoch?: string;
  defaultsRevision?: string;
  current?: Styles;
  draft?: Draft;
}
/** Settings operation result or the minimal identity response. */
type VideoSettingsResponse = VideoSettingsSuccess | VideoSettingsFailure | {
  ok: true;
  action: 'readIdentity';
  ownerKey: string;
  ownerEpoch: string;
};
/** Editing preferences keep uploaded music opaque until Host snapshot compilation. */
interface EditingPreferences {
  /** Delivery encoding, with existing H264 8-bit default. Bitrate is a target, not a final file-size guarantee. */
  /** Whole kept timeline speed, preserving pitch; source cut/cue coordinates stay unchanged. */
  speed?: number;
  outputEncoding?: {
    codec: 'h264' | 'hevc' | 'source-copy';
    bitDepth?: 8 | 10;
    videoBitrateBps?: number;
    maxFileBytes?: number;
    audioCodec?: 'aac' | 'source-pcm';
  };
  /** Ordered, non-overlapping source-time intervals; explicit content selection before pause shortening. */
  selection?: {
    mode: 'keep' | 'remove' | 'keep-words';
    ranges: {
      startSeconds: number;
      endSeconds: number;
    }[];
    frameRanges?: [number, number][];
  };
  /** Normalized rectangle in the oriented working picture; applied before output scaling. */
  crop?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Fit within this pixel box, preserving source aspect; absence preserves working dimensions. */
  outputSize?: {
    width: number;
    height: number;
  };
  /** Final display aspect ratio. If absent, retain the source aspect ratio. */
  outputAspectRatio?: '4:3' | '9:16';
  pace: 'soothing' | 'natural' | 'tight';
  pause: 'preserve' | 'moderate' | 'tight';
  targetDuration: {
    mode: 'smart';
  } | {
    mode: 'range';
    minSeconds: number;
    maxSeconds: number;
  };
  color: {
    mode: 'auto';
  } | {
    mode: 'original';
  } | {
    mode: 'custom';
    brightness: number;
    contrast: number;
    saturation: number;
  };
  audio: {
    loudness?: {
      enabled: boolean;
      integratedLufs: number;
      truePeakDbtp: number;
      lra: number;
    };
    originalEnabled: boolean;
    originalVolume: number;
    music: {
      mode: 'none';
    } | {
      mode: 'selected';
      sourceId: string;
      volume: number;
    };
  };
}
/** Partial editing preferences, including nested audio, color, and duration changes. */
type EditingPatch = Partial<Omit<EditingPreferences, 'audio' | 'color' | 'targetDuration' | 'outputAspectRatio'>> & {
  /** Set a final display aspect ratio, or pass null to follow the source again. */outputAspectRatio?: EditingPreferences['outputAspectRatio'] | null;
  color?: {
    mode: 'auto';
  } | {
    mode: 'original';
  } | {
    mode: 'custom';
    brightness?: number;
    contrast?: number;
    saturation?: number;
  };
  targetDuration?: {
    mode: 'smart';
  } | {
    mode: 'range';
    minSeconds?: number;
    maxSeconds?: number;
  };
  audio?: Partial<Omit<EditingPreferences['audio'], 'loudness'>> & {
    loudness?: Partial<NonNullable<EditingPreferences['audio']['loudness']>>;
  };
};
/** Safe selection: the Host resolves the private provider/credential binding. */
interface ProviderSelection {
  configId: string;
  revision: string;
  model: string;
  endpointId?: string | null;
}
/** Requested shot with its character, voice, duration, text, and media references. */
interface Shot {
  id: string;
  roleId: string | null;
  voice: 'video' | 'doubao' | 'none';
  text: string;
  durationSeconds: number | null;
  referenceSourceIds: string[];
}
/** Specifies which subtitles, title cards, and covers are produced by the model or locally. */
interface GenerationPresentation {
  modelSubtitles?: boolean;
  titleCards?: boolean;
  localSubtitles?: boolean;
  localCover?: boolean;
}
/** Provider, output specifications, and creative instructions for video generation. */
interface GenerationPlan {
  /** Sparse patch merges choices; an explicit empty object clears only these preferences. */
  presentation?: GenerationPresentation;
  taskType?: 'auto' | 'reference' | 'edit' | 'extend';
  watermark?: boolean;
  returnLastFrame?: boolean;
  provider: ProviderSelection | null;
  ratio: string;
  resolution: string;
  duration: {
    mode: 'fixed';
    seconds: number;
  } | {
    mode: 'auto';
  };
  generateAudio: boolean;
  count: number;
  format: 'mp4' | 'mov';
  roles: {
    roleId: string;
    roleRevision: string;
  }[];
  references: {
    sourceId: string;
    kind: 'image' | 'video' | 'audio';
    role?: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
  }[];
  shots: Shot[];
}
/** Changes to selected fields of a generation plan. */
type GenerationPatch = Partial<GenerationPlan>;
/** Completeness, local readiness, and verification of a generation plan. */
interface PlanReadiness {
  filled: {
    state: 'complete' | 'incomplete';
    reasons: string[];
  };
  local: {
    state: 'ready' | 'blocked';
    reasons: string[];
  };
  verified: {
    state: 'verified' | 'unverified';
    checkedAt: string | null;
    scope: string | null;
    evidenceId: string | null;
    reasons: string[];
  };
}
/** Read-only plan evaluation with provider capabilities and the impact of changes. */
interface PlanInspection {
  readiness: PlanReadiness;
  providerOptions: {
    configId: string;
    revision: string;
    label: string;
    model: string;
    endpointId?: string | null;
    configured: boolean;
  }[];
  capabilities: {
    ratios: string[];
    resolutions: string[];
    minDurationSeconds: number | null;
    maxDurationSeconds: number | null;
    autoDuration: boolean;
    roleMode: string;
    voices: string[];
    reasons: string[];
  };
  affectedRoles: {
    roleId: string;
    reason: string;
    name?: string | null;
    locator?: {
      section: 'character';
      roleId: string;
    };
  }[];
  affectedPlans: {
    draftId: string | null;
    reason: string;
    name?: string | null;
    locator?: {
      section: 'video-generation';
      draftId: string;
    } | null;
  }[];
  impact?: {
    scope: 'current-draft';
    roles: {
      state: 'complete' | 'unknown';
      count: number | null;
    };
    plans: {
      state: 'complete' | 'unknown';
      count: number | null;
    };
  };
  preview: {
    kind: 'storyboard-illustration';
    parameters: GenerationPlan;
    shots: Shot[];
    warnings: string[];
  };
}
/** Music is resolved and pinned only when it is selected and authorized. */
interface RendererEditing extends Omit<EditingPreferences, 'audio'> {
  audio: {
    loudness?: NonNullable<EditingPreferences['audio']['loudness']>;
    originalEnabled: boolean;
    originalVolume: number;
    music: {
      mode: 'none';
    } | {
      mode: 'selected';
      resource: SourceFile;
      volume: number;
    };
  };
}
/** Start and end of a selected media interval, in seconds. */
interface Clip {
  startSeconds: number;
  endSeconds: number;
}
/** Replacement text bound to the original master and transcript references. */
interface SubtitleRevision {
  originalMaster: SourceFile;
  baseTranscriptRefs: SourceFile[];
  replacements: {
    wordIndex: number;
    text: string;
  }[];
}
/** Source, cuts, subtitle mapping, and measurements retained from the edit. */
interface EditingEvidence {
  /** Worker evidence is checked before being projected into render facts. */
  qc?: JsonValue;
  pauseReducedSeconds?: number;
  clip?: {
    requested: Clip | null;
    actualStartSeconds: number;
    actualEndSeconds: number;
  };
  settings: RendererEditing;
  source: SourceFile;
  runtime: {
    ffmpeg: SourceFile;
    ffprobe: SourceFile;
  };
  before: {
    durationSeconds: number;
    audioSamples: number;
    waveform: JsonValue;
  };
  after: {
    durationSeconds: number;
    audioSamples: number;
    waveform: JsonValue;
  };
  cuts: {
    sourceStartSeconds: number;
    sourceEndSeconds: number;
  }[];
  segments: {
    sourceStartSeconds: number;
    sourceEndSeconds: number;
    outputStartSeconds: number;
    outputEndSeconds: number;
  }[];
  subtitleMap: JsonValue;
  color: {
    [key: string]: JsonValue;
  };
  audio: {
    [key: string]: JsonValue;
  };
  artifacts: {
    path: string;
    sha256: string;
    bytes: number;
    kind: string;
  }[];
}
/** Host internal invocation data; never accepted from a model-selected owner/root. */
interface ExecutionReservationInput {
  task: TaskRef;
  operationId: string;
  kind: 'make' | 'repair' | 'generate';
  baseVersion?: number;
  title: string;
  requestDigest: string;
  identities?: {
    [key: string]: JsonValue;
  };
  snapshot?: JsonValue;
}
/** Identity and state of a reserved work operation, including any existing preparation or receipt. */
interface ExecutionReservation {
  receipt?: RenderReceipt;
  preparation?: JsonValue;
  preparationRetryable?: boolean;
  workId: string;
  displayId: string;
  version: number;
  reservationId: string;
  operationId: string;
  replayed: boolean;
  status: string;
}
/** Host-only input from the existing generation preparation tool, not a Remote action. */
interface GenerationPreparationRequest {
  platformCopy?: Content['platformCopy'];
  cover?: {
    title?: string;
    subtitle?: string;
    frameSeconds?: number;
  };
  settingsDraft: DraftRef & {
    ownerEpoch: string;
  };
  task: TaskRef;
  operationId: string;
  topic: string;
  basePromptPath: string;
  dialoguePath?: string;
}
/** Timestamped operation event linked to its work version and request digest. */
interface ExecutionEvent {
  eventId: string;
  operationId: string;
  workId: string;
  version: number;
  kind: 'started' | 'progress' | 'media_completed' | 'failed' | 'submission_unknown' | 'publishing_observed' | 'diagnostic';
  at: string;
  requestDigest: string;
  payload: {
    [key: string]: JsonValue;
  };
}
/** State and timestamps for one version of a work. */
interface WorkVersionSummary {
  version: number | null;
  status: string;
  startedAt: string;
  completedAt: string | null;
}
/** Work list entry identifying the source conversation, version, and display metadata. */
interface WorkSummary {
  /** Recorded cover only; its HTTP fetch performs current authority and content verification. */
  thumbnail?: {
    state: 'recorded' | 'none' | 'unavailable';
    version: number | null;
    sha256?: string;
    downloadUrl?: string;
  };
  workId: string;
  displayId: string;
  title: string;
  createdAt: string;
  updatedAt: string | null;
  localDate: string | null;
  timezoneOffsetMinutes: number | null;
  sourceSessionId: string;
  sourceSessionAvailable: boolean;
  currentVersion: number | null;
  availableVersion: number | null;
  status: string;
  versions: WorkVersionSummary[];
}
/** R69 / UR-02 (C §4.2): the closed submission block of one paid request, as generation-status.js validates it. */
interface GenerationSubmission {
  schemaVersion: 1;
  requestId: string;
  attemptCount: number;
  attempts: {
    n: number;
    at: string;
    outcome: 'ACCEPTED' | 'NOT_ACCEPTED_PROVEN' | 'RATE_LIMITED' | 'REJECTED' | 'UNKNOWN';
    httpStatus: number | null;
    providerCode: string | null;
  }[];
  originalCheck: {
    verdict: 'PENDING' | 'ACCEPTED' | 'NOT_ACCEPTED' | 'UNKNOWN';
    checkedAt: string;
    reads: number;
    reason: 'SETTLING' | 'EMPTY_WINDOW' | 'SEED_MATCH' | 'CANDIDATES_PRESENT' | 'AMBIGUOUS_CANDIDATES' | 'LIST_INCOMPLETE' | 'LIST_UNTRUSTED' | 'NO_POSITIVE_CONTROL' | 'RETENTION_EXCEEDED';
  } | null;
  tasksCreated: 0 | 1 | null;
}
/** R69 (C §4.2 v1.2, R69-REPORT-CONTRACT §2): one paid job as the card and the run report show it; never an amount. */
interface GenerationCostJob {
  jobId: string;
  provider: 'volcengine-ark';
  model: string;
  spec: string;
  requestRef: string;
  providerTaskId: string | null;
  usage: {
    completionTokens: number;
    totalTokens: number | null;
  } | null;
  status: 'QUEUED' | 'SUBMITTED' | 'COMPLETED' | 'NOT_CHARGED' | 'UNKNOWN';
  originalChecked: boolean;
  resubmissions: number;
}
/** Safe T1 durable status and trusted T3 display data; no native proof crosses Remote. */
interface GenerationStatusView {
  schemaVersion: 1;
  durableJobId: string;
  revision: number;
  phase: 'PREPARING' | 'READY' | 'QUEUED' | 'SUBMITTING' | 'GENERATING' | 'DOWNLOADING' | 'QC' | 'DELIVERY_PENDING' | 'DELIVERED' | 'SUBMISSION_UNCERTAIN' | 'COLLECTION_STOPPED' | 'COLLECTION_DEADLINE_REACHED' | 'QC_FAILED' | 'FAILED' | 'CANCELLED';
  code: string | null;
  updatedAt: string;
  elapsedMs: number;
  queuePosition: number | null;
  taskIdKnown: boolean;
  canCancel: boolean;
  providerOutcome: 'UNKNOWN' | 'REJECTED' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
  /** Final provider rejection only. Retryable 429/5xx attempts remain in submission.attempts
     * and lifecycle.queue (RETRY_BACKOFF), with original-task reconciliation before another Create. */
  providerError?: {
    code: 'InvalidParameter' | 'InvalidRequest' | 'AuthenticationError' | 'PermissionDenied' | 'InvalidApiKey';
    field: 'submission' | 'model' | 'content' | 'resolution' | 'ratio' | 'duration' | 'generate_audio' | 'return_last_frame' | 'watermark' | 'output_format' | 'omni_reference_task_type';
    retryable: false;
    httpStatus: 400 | 401 | 403 | 422;
  } | null;
  usage?: {
    completionTokens: number;
    totalTokens: number | null;
  } | null;
  usageCost?: GenerationUsageCost | null;
  /** R69 (C §4.2 v1.2, D's CostJob): the no-double-charge facts of this paid job, derived from this status. No amount,
     * currency or estimate (owner O12-A). */
  /** R69 / UR-02 (C §4.2): every POST of this paid request (the last ≤ 10, numbered up to attemptCount), the last check
     * of the original task, and tasksCreated (1 once a task is held, 0 only when no attempt was accepted, null otherwise). */
  submission?: GenerationSubmission;
  cost?: GenerationCostJob;
  providerBill: 'UNKNOWN';
  memberCharge: 'UNKNOWN';
  recovery?: {
    schemaVersion: 1;
    round: number;
    roundStart: number;
    failures: {
      ordinal: number;
      round: number;
      phase: 'GENERATING' | 'DOWNLOADING' | 'QC' | 'DELIVERY_PENDING' | 'SUBMISSION_UNCERTAIN';
      code: string;
      field: 'collection';
      at: string;
      revision: number;
      reason?: 'LITERAL_NON_PUBLIC' | 'DNS_EMPTY' | 'DNS_NON_PUBLIC' | 'DNS_FAMILY_MISMATCH' | 'UNKNOWN';
      resourceId?: 'video' | 'last_frame' | 'UNKNOWN';
    }[];
    reason: 'TWO_FAILURES' | 'RECOVERY_PREREQUISITE_REQUIRED' | 'OUTCOME_UNKNOWN' | null;
    providerTaskId: string | null;
    localTaskId: string;
    workId: string;
    version: string;
    sendFact: 'NOT_SENT' | 'UNKNOWN' | 'ACCEPTED' | 'REJECTED';
  };
}
/** Host-calculated video-token reference cost at the original frozen catalog rate; not a provider bill. */
interface GenerationUsageCost {
  schema_version: 'ark-usage-cost.v1';
  catalog_revision: number;
  catalog_sha256: string;
  model: string;
  resolution: '480p' | '720p' | '1080p' | '4k';
  input_video_ms: number;
  completion_tokens: string;
  rate_micro_cny_per_million: string;
  currency: 'CNY';
  amount_scale: 1000000;
  amount_units: string;
  rounding: 'CEILING_MICRO_CNY';
  basis: 'USAGE_AT_FROZEN_RATE';
  scope: 'VIDEO_TOKENS_ONLY';
  provider_bill: 'UNKNOWN';
}
/** Provider and model estimate for a job version with its expiry and confirmation requirements. */
interface GenerationQuoteCard {
  schemaVersion: 1;
  kind: 'seedance_quote';
  jobId: string;
  jobVersion: string;
  model: string;
  provider: {
    displayName: string;
  };
  spec: {
    resolution: string;
    ratio: string;
    durationSeconds: number;
    generateAudio: boolean;
  };
  characters: {
    name: string;
    usesVoice: boolean;
  }[];
  estimate: {
    currency: 'CNY';
    scale: 1000000;
    minUnits: string | null;
    maxUnits: string | null;
    basis: 'ESTIMATE_ONLY' | 'UNKNOWN';
  };
  expiresAt: string | null;
  requiresNativePaidConfirmation: false;
  providerBill: 'UNKNOWN';
  memberCharge: 'UNKNOWN';
}
/** Generation status and optional quotation presented on a work. */
interface WorkGenerationView {
  status: GenerationStatusView;
  quoteCard?: GenerationQuoteCard;
}
/** Selected version and available production, publication, and evidence sections for a work. */
interface WorkDetail extends WorkSummary {
  coverTitles?: {
    title?: string;
    subtitle?: string;
  };
  coverEditorSources?: {
    target: {
      platform: string;
      orientation: Orientation;
    };
    canvas: {
      width: number;
      height: number;
    };
    sha256: string;
    projectSha256: string | null;
  }[];
  /** Read-only state of postprocessing for this exact selected source version. */
  postprocess?: WorkPostprocessView | null;
  taskReport?: TaskExecutionReport;
  sections?: {
    basic: 'ready';
    readiness: 'unknown' | 'loading' | 'ready';
    progress: 'unknown' | 'loading' | 'ready';
    proofreading: 'unknown' | 'loading' | 'ready';
    publishing: 'unknown' | 'loading' | 'ready';
  };
  generation?: WorkGenerationView;
  /** D7-2: true on generation works; the 视频卡片 then offers its 生成方案 tab (read with readPlan). */
  planAvailable?: boolean;
  selectedVersion: number | null;
  outcome?: WorkOutcome;
  inheritedMusicEditing?: JsonValue;
  snapshot: JsonValue;
  identities: {
    [key: string]: JsonValue;
  };
  readiness: {
    state: 'known' | 'unknown' | 'unavailable';
    checks: PlanReadiness | null;
    reason: string | null;
  };
  progress: {
    state: string;
    stage: string | null;
    providerTaskId: string | null;
    actions: WorkAction[];
  };
  proofread: {
    paging?: {
      offset: number;
      total: number;
      nextOffset: number | null;
    };
    state: 'available' | 'unavailable';
    master: WorkAsset | null;
    transcripts: WorkAsset[];
    checks: WorkCheck[];
    reason: string | null;
    sourceSha256: string | null;
    transcriptSha256s: string[];
    words: WorkWord[];
  };
  publishing: {
    state: 'known' | 'unknown';
    items: WorkPublication[];
    reason: string | null;
  };
  delivery: {
    state: 'available' | 'partial' | 'unavailable';
    artifacts: WorkAsset[];
    reason: string | null;
  };
  diagnostics: {
    state: 'recorded' | 'unavailable';
    items: WorkDiagnostic[];
    reason: string | null;
  };
  record: JsonValue;
}
/** Postprocessing operation bound to its input version and any resulting version. */
interface WorkPostprocessView {
  workId: string;
  sourceVersion: number;
  operationId: string;
  durableJobId: string | null;
  state: 'FAILED' | 'WAITING_SELECTION' | 'RUNNING' | 'UNKNOWN' | 'COMPLETED';
  code: string | null;
  resultVersion: number | null;
  retryAvailable: boolean;
  coverFrame?: {
    sha256: string;
    seconds: number;
  };
}
/** Artifacts, verification results, and retained evidence shown for a work outcome. */
interface WorkOutcome {
  asr?: AsrReviewEvidence;
  partialMedia?: {
    status: 'FAILED_NOT_ACCEPTED';
    failedStage: string;
    completedTargets: Target[];
    files?: {
      relativePath: string;
      sha256: string;
    }[];
  };
  artifacts: (WorkAsset & {
    platform?: string;
    orientation?: Orientation;
    artifactRole?: string;
  })[];
  verification: {
    state: 'verified_scoped' | 'unknown';
    stage: 'LOCAL_RENDER_COMPLETED' | null;
    checks: {
      code: RenderFactCheck;
      state: 'passed';
      reason: null;
    }[];
    reason: 'FACTS_NOT_RECORDED' | 'FACTS_INVALID' | 'RESULT_NOT_COMPLETED' | null;
  };
  measurements: RenderFacts['measurements'] | null;
  warnings: RenderWarning[] | null;
  retainedRecords: {
    versions: number[];
    fileBytes: 'NOT_RECHECKED';
  };
  advice: {
    code: 'REVIEW_DURATION_RANGE';
    details: DurationFailureDetails;
  } | null;
}
/** Safe card metadata; download grants are only issued by the files operation. */
interface WorkAsset {
  relativePath: string;
  kind: string;
  sha256: string;
  bytes: number | null;
  role: 'video' | 'master' | 'cover' | 'subtitle' | 'transcript' | 'audio' | 'receipt' | 'other';
}
/** State and reason for an individual work verification. */
interface WorkCheck {
  code: string;
  state: 'passed' | 'failed' | 'unknown';
  reason: string | null;
}
/** Index is the exact flat word order consumed by this version's subtitle revision. */
interface WorkWord {
  wordIndex: number;
  text: string;
  startSeconds: number;
  endSeconds: number;
}
/** Availability of an action on a work and the reason for that state. */
interface WorkAction {
  missingBinding?: 'task' | 'version' | 'writer' | 'preparation' | 'source' | 'member';
  action: 'files' | 'openSourceSession' | 'resumeGeneration' | 'readPublication' | 'reviseSubtitle' | 'repair';
  enabled: boolean;
  reason: string | null;
}
/** Version-bound media and copy available for a specific platform and account. */
interface WorkPublicationPreview {
  state: 'available' | 'partial' | 'unavailable';
  workId: string;
  version: number | null;
  platform: string | null;
  account: string | null;
  manifestSha256: string | null;
  video: WorkPublicationMedia | null;
  portraitCover: WorkPublicationMedia | null;
  landscapeCover: WorkPublicationMedia | null;
  copy: {
    title: string | null;
    text: string;
    sha256: string;
    source: 'package-manifest';
  } | null;
  adoption: {
    state: 'unknown';
    items: JsonValue[];
    reason: string;
  };
  reason: string | null;
  source?: 'package-manifest';
}
/** File identity, size, and download location for a publication asset. */
interface WorkPublicationMedia {
  relativePath: string;
  kind: string;
  sha256: string;
  bytes: number;
  downloadUrl: string | null;
}
/** Observed publication state and available evidence for one platform account. */
interface WorkPublication {
  preview?: WorkPublicationPreview;
  platform: string | null;
  account: string | null;
  status: string;
  at: string | null;
  evidenceId: string | null;
  reason: string | null;
}
/** Timestamped diagnostic entry associated with an execution event. */
interface WorkDiagnostic {
  eventId: string | null;
  at: string | null;
  kind: string;
  category?: 'environment' | 'regression' | 'execution' | 'unknown';
  code: string;
  message: string | null;
}
/** File metadata, digest, and access information exposed by the work file listing. */
interface WorkFile {
  name: string;
  kind: string;
  relativePath: string;
  /** Verified artifact path; older file projections may omit it. */
  absolutePath?: string;
  sha256: string;
  bytes: number;
  mime: string;
  token: string;
  downloadUrl: string;
}
/** Recorded file that failed verification and has no file-action token. */
interface RejectedWorkFile {
  relativePath: string;
  kind: string;
  sha256: string;
  code: string;
}
/** Mutations select a stored version, never a caller-chosen filesystem or provider binding. */
type VideoWorkActionRequest = {
  action: 'resumeGeneration';
  coverFrame?: {
    sha256: string;
    seconds: number;
  };
  ownerEpoch: string;
  workId: string;
  version: number;
} | {
  action: 'readPublication';
  ownerEpoch: string;
  workId: string;
  version: number;
  platform: string;
  account: string;
} | {
  action: 'reviseSubtitle';
  ownerEpoch: string;
  workId: string;
  version: number;
  operationId: string; /** Reconcile an already reserved operation; never reserve or render if it is absent. */
  recoveryOnly?: true;
  outputDirectory?: string; /** The same local version can remake its existing covers and apply a task music draft. */
  coverTitles?: {
    title?: string;
    subtitle?: string;
  };
  draftRefs?: DraftRef[];
  replacements: {
    wordIndex: number;
    endWordIndex?: number;
    text: string;
  }[];
} | {
  action: 'repair';
  ownerEpoch: string;
  workId: string;
  version: number;
  operationId: string; /** Reconcile an already reserved operation; never reserve or render if it is absent. */
  recoveryOnly?: true;
  outputDirectory?: string;
  draftRefs?: DraftRef[];
  targets?: Target[];
  musicOnly?: true; /** New cover files and explicitly replaced existing platform copy; the completed base supplies the unchanged video. */
  coverRevision?: {
    title?: string;
    subtitle?: string;
    frameSeconds?: number;
    platformCopy?: Content['platformCopy'];
    editedCover?: {
      imageReceiptId: string;
      projectReceiptId: string;
    };
  };
};
/** UI control uses only the original work locator and revision; native proof stays in Host. */
type VideoWorkGenerationRequest = {
  action: 'readGeneration';
  ownerEpoch: string;
  workId: string;
  version: number;
  durableJobId: string;
} | {
  action: 'cancelGeneration';
  ownerEpoch: string;
  workId: string;
  version: number;
  durableJobId: string;
  expectedRevision: number;
};
/** Generation response linked to the work version and durable job. */
interface VideoWorkGenerationResult {
  workId: string;
  version: number;
  durableJobId: string;
  generation: WorkGenerationView;
}
/** Original-session discovery does not submit or resume media work. */
type OriginalRecoveryReadRequest = {
  action: 'listOriginalRecovery';
  ownerEpoch: string;
  sessionId: string;
} | {
  action: 'inspectOriginalRecovery';
  ownerEpoch: string;
  sessionId: string;
  taskId: string;
  operationId: string;
};
/** Availability of the original recovery source and the reason for that assessment. */
type OriginalRecoverySource = {
  status: 'available' | 'archived' | 'missing' | 'unknown' | 'forbidden' | 'unbound';
  reason: string | null;
};
/** Original recovery list or inspection result returned to the work card. */
type OriginalRecoveryReadResult = {
  action: 'listOriginalRecovery';
  sessionId: string;
  source: OriginalRecoverySource;
  items: {
    task: TaskRef;
    operationId: string;
    sourceSha256: string | null;
    status: string;
    attemptId: string;
    workId: string | null;
    canRecover: false;
  }[];
  works: {
    workId: string;
    displayId: string;
    task: TaskRef;
    versions: {
      version: number;
      status: string;
      operationId: string;
    }[];
  }[];
  reason: string | null;
} | {
  action: 'inspectOriginalRecovery' | 'recoverOriginalRecovery' | 'retryPostprocess';
  source: OriginalRecoverySource;
  recovery: {
    postprocess: {
      workId: string;
      version: number;
      durableJobId: string;
    } | null;
    task: TaskRef;
    operationId: string;
    sourceSha256: string | null;
    attemptId: string;
    canRecover: boolean;
    reason: string | null;
    state: string;
    delivered: boolean;
    workId: string | null;
    resultVersion: number | null;
    observation: string;
    history: {
      attemptId: string;
      status: string;
      code: string | null;
    }[];
    previousRecovery: {
      revision: 'original-card-r65';
      observation: string;
      attemptId: string;
      state: 'STARTED' | 'UNKNOWN' | 'COMPLETED' | 'PREPARED';
      startedAt: string;
      resultVersion: number | null;
      code?: string | null;
    } | null;
  };
};
/** Work library operations for listing, inspecting, and acting on a member's works. */
type VideoWorksRequest = OriginalRecoveryReadRequest | OriginalRecoveryWriteRequest | VideoWorkGenerationRequest | VideoWorkActionRequest | {
  /** UI-only exact task stop; the Host verifies all identities against its original journal. */action: 'stopTask';
  ownerEpoch: string;
  workId: string;
  version: number;
  task: TaskRef;
  stopBinding: string;
} | {
  action: 'sourceConversation';
  ownerEpoch: string;
  workId: string;
  version: number;
} | {
  action: 'list';
  ownerEpoch: string;
  traceId?: string;
  sort?: 'newest' | 'oldest';
  query?: string;
  status?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
} | {
  action: 'detail';
  ownerEpoch: string;
  traceId?: string;
  projection?: 'basic' | 'readiness' | 'progress' | 'proofreading' | 'proofreadingIdentity' | 'publishing';
  proofreadOffset?: number;
  proofreadLimit?: number;
  workId: string;
  version?: number;
} | {
  action: 'files';
  ownerEpoch: string;
  traceId?: string; /** Preview scope: only the chosen parent final film and its registered full-length derivative. */
  preview?: true;
  workId: string;
  version: number;
} | {
  /**
   * The member's own note of the card this member really opened. It records a location only:
   * the Host re-checks the member, the session's own work and the completed version.
   */
  action: 'rememberTarget';
  ownerEpoch: string;
  workId: string;
  version: number;
  sessionId: string;
} | {
  action: 'bindContext';
  ownerEpoch: string;
  sessionId: string;
  workId: string | null;
  version?: number;
} | {
  action: 'revokeGrant';
  ownerEpoch: string;
  workId: string;
  sessionId: string;
} | VideoWorkPlanRequest | VideoWorkPostprocessRequest | VideoDeliveryCheckRequest;
/**
 * One generation work's plan (生成方案 / 台词与分镜 / 视频模型), edited only in its 视频卡片 (owner decision D1).
 * `savePlan` is UI-only and optimistic: `expectedRevision` must equal the stored revision (0 before the first edit).
 * The result is a `WorkPlanView` (dsh-delivery-results lib/work-plan.js) carried as JsonValue.
 * Saving never starts a generation and never changes a version.
 */
type VideoWorkPlanRequest = {
  action: 'readPlan';
  ownerEpoch: string;
  workId: string;
} | {
  action: 'savePlan';
  ownerEpoch: string;
  workId: string;
  expectedRevision: number;
  plan: JsonValue;
};
/**
 * UI-only original-operation continuation. The Host re-inspects the exact observation
 * and consumes its durable claim once; neither an attempt counter nor display state grants authority.
 */
type OriginalRecoveryWriteRequest = {
  action: 'recoverOriginalRecovery';
  ownerEpoch: string;
  sessionId: string;
  taskId: string;
  operationId: string;
  expectedObservation: string;
};
/** Postprocessing request bound to an existing work version and operation. */
type VideoWorkPostprocessRequest = {
  action: 'retryPostprocess';
  ownerEpoch: string;
  workId: string;
  version: number;
  durableJobId: string;
  sessionId: string;
  taskId: string;
  operationId: string;
  expectedObservation: string;
};
/** Controls whether delivery checks are disabled, observational, or automatic. */
type DeliveryCheckMode = 'off' | 'observe' | 'auto';
/** Recorded delivery check with task and work version, action, and timestamps. */
interface DeliveryCheckItem {
  schema_version: 'huizuo-needs-action.v1';
  itemId: string;
  kind: 'NEEDS_REVIEW' | 'PARTIAL' | 'OUTSIDE_PENDING' | 'CHOOSE_ONE';
  taskId: string | null;
  workId: string | null;
  version: number | null;
  title: string;
  reason: {
    reasonId: string;
    text: string;
    nextAction: string;
    nextActionKind?: string;
  };
  action: {
    kind: 'OPEN_CARD' | 'RECHECK_ORDER' | 'CHOOSE_TASK' | 'SHOW_FILE';
    label: string;
    args: JsonValue;
  };
  createdAt: string;
  updatedAt: string;
}
/** Evidence and result of a delivery recovery check at a particular stage. */
interface DeliveryRecoveryLog {
  at: string;
  taskId: string;
  stage: 'render' | 'generate' | 'subtitle' | 'cover' | 'card';
  version: number | null;
  trigger: 'RENDER_WRITTEN' | 'RENDER_ENDED' | 'ORDER_RECEIPT' | 'CARD_WRITE_FAILED' | 'SWEEP';
  evidence: JsonValue[];
  result: string;
  reasonId: string | null;
  mode: DeliveryCheckMode;
}
/** Requests to inspect or change delivery checking for the current member. */
type VideoDeliveryCheckRequest = {
  action: 'deliveryCheck.getMode' | 'deliveryCheck.list' | 'deliveryCheck.sweep';
  ownerEpoch: string;
} | {
  action: 'deliveryCheck.setMode';
  ownerEpoch: string;
  mode: DeliveryCheckMode;
} | {
  action: 'deliveryCheck.logs';
  ownerEpoch: string;
  taskId?: string;
};
/** Action-specific result returned from the member's work library. */
type VideoWorksResponse = ({
  ok: true;
  ownerKey: string;
  ownerEpoch: string;
} & (OriginalRecoveryReadResult | {
  action: 'list';
  items: WorkSummary[];
  nextCursor: string | null;
  history?: {
    state: 'indexing' | 'limited' | 'complete';
    indexedSessions: number;
    totalSessions: number;
  };
  needsAction?: DeliveryCheckItem[];
  deliveryMode?: DeliveryCheckMode;
} | {
  action: 'detail';
  work: WorkDetail;
} | {
  action: 'stopTask';
  result: {
    workId: string;
    version: number; /** Echo of the verified request key; the stopped report itself has stopBinding:null. */
    stopBinding: string; /** Success requires the original journal and local barrier confirmed; never remote cancellation. */
    taskReport: TaskExecutionReport;
  };
} | {
  action: 'files'; /** True only for a preview-scope read; the full delivery set never carries it. */
  preview?: true;
  files: WorkFile[];
  rejected?: RejectedWorkFile[];
} | {
  action: 'rememberTarget';
  workId: string;
  version: number;
  sessionId: string;
} | {
  action: 'sourceConversation';
  workId: string;
  version: number;
  sourceConversation: SourceConversation;
} | {
  action: 'bindContext';
  workId: string | null;
  version: number | null;
} | {
  action: 'revokeGrant';
  revoked: boolean;
} | {
  action: VideoWorkActionRequest['action'] | VideoWorkPlanRequest['action'];
  result: JsonValue;
} | {
  action: VideoWorkGenerationRequest['action'];
  result: VideoWorkGenerationResult;
} | {
  action: 'deliveryCheck.getMode' | 'deliveryCheck.setMode';
  mode: DeliveryCheckMode;
} | {
  action: 'deliveryCheck.list' | 'deliveryCheck.sweep';
  mode: DeliveryCheckMode;
  items: DeliveryCheckItem[];
} | {
  action: 'deliveryCheck.logs';
  items: DeliveryRecoveryLog[];
})) | {
  ok: false;
  action: VideoWorksRequest['action'];
  error: VideoSettingsError;
};
/** A current observation, not a grant to navigate after the selected owner or version changes. */
type SourceConversation = {
  status: 'available';
  reason: null;
  sessionId: string;
  workspace: {
    workspaceId: string;
    path: string;
  };
} | {
  status: 'archived' | 'missing' | 'unbound' | 'unknown' | 'forbidden';
  reason: string;
};
/** Identifies a run report by run ID or turn within the member's session. */
type RunReportSelector = {
  sessionId: string;
  ownerEpoch: string;
} & ({
  runId: string;
  turn?: never;
} | {
  turn: number;
  runId?: never;
});
/** Run-report data with session ownership and the original turn evidence. */
interface RunReportEnvelope {
  sessionId: string;
  ownerKey: string;
  ownerEpoch: string;
  origin: {
    turn: number;
    turnStartSeq: number;
    humanMessageId: string;
    callId: string;
  };
  report: JsonValue;
}
/** Identifies the original run and the stop request within its member session. */
interface RunReportStopRequest {
  sessionId: string;
  ownerEpoch: string;
  runId: string;
  requestId: string;
}
/** Acknowledged stop request, current stop state, and revision. */
interface RunReportStopResult {
  runId: string;
  requestId: string;
  state: 'STOPPING' | 'STOPPED';
  revision: number;
}
/** Explicit account list read, never a price or billing API request. */
type RunReportAccountRequest = RunReportStopRequest;
/** Request to regenerate a named step from its work version. */
interface RunReportRegenerateRequest extends RunReportStopRequest {
  stepId: string;
  workId: string;
  version: number;
}
/** Result of requesting a new run, linked to the original run and request. */
interface RunReportRegenerateResult {
  runId: string;
  requestId: string;
  newRunId: string;
  state: 'ACCEPTED' | 'FAILED';
}
//#endregion
//#region lib/types/store.d.ts
interface TaskVersion {
  operationId?: string;
  reservationId?: string;
  workId?: string;
  requestDigest?: string;
  inputAuthorityRevision?: number;
  inputUploadBindings?: JsonValue;
  inputAuthorityDependencies?: JsonValue;
  version: number;
  snapshotId: string;
  snapshotSha256: string;
  requestSha256: string;
  outputRoot: string;
  status: 'FROZEN' | 'RENDERED' | 'FAILED';
  receipt?: RenderReceipt;
}
interface RenderAttempt {
  inputDigest: string;
  inputRevision: string;
  sourceDigest: string;
  phase: 'CLAIMED' | 'REJECTED_BEFORE_MEDIA' | 'EFFECTS_POSSIBLE';
}
interface TaskState {
  renderOperations?: Record<string, {
    revision: number;
    attempts: RenderAttempt[];
    completedIngestResumed?: true;
  }>;
  task: TaskRef;
  overrides: Record<string, Style>;
  versions: TaskVersion[];
  createdDefaults?: {
    revision: string;
    styles: Styles;
    unselectedFontTargets?: string[];
  };
  /** Prospective defaults adopted for a verified unexecuted or completed local legacy task; never historical creation settings. */
  adoptedDefaults?: {
    revision: string;
    styles: Styles;
    adoptedAt: number;
  };
  /** Only a Host tool execution can register the session's initial local task. */
  issued?: {
    callId: string;
    cwd: string;
  };
}
interface StoredSource {
  sessionId: string;
  path: string;
  sha256: string;
  kind: 'image' | 'video' | 'audio';
  receiptId?: string;
  scope?: 'session' | 'member-default-audio';
}
interface GenerationGovernance {
  schema_version: 'ark-generation-governance.v1';
  migration_complete: true;
  external_paid_generation_enabled: boolean;
  require_explicit_paid_generation_approval: boolean;
  allow_automatic_paid_retry: boolean;
}
interface VideoSettingsState {
  schemaVersion: 1;
  /** Absent in legacy documents; an execution must retain its original revision. */
  authorityRevision?: number;
  /** Per-dependency stamps survive deletion, so an old execution cannot regain authority through ABA. */
  authorityGenerations?: Record<string, number>;
  /** R69 / UR-12: retained historical data only; no reader, no budget and no confirmation. */
  costPolicy?: GenerationCostPolicyInput & {
    revision: string;
  };
  /** Retained historical data only; no reader, authority projection or execution consumer. */
  taskDefaults?: unknown;
  /** R69 / UR-12: retained historical data only (an old private migration); no reader and no paid gate. */
  generationGovernance?: GenerationGovernance;
  /** Member queue preference; unknown provider capacity still limits execution to one. */
  generationConcurrency?: {
    maxConcurrent: number;
    revision: string;
  };
  defaultsRevision: string;
  styles: Styles;
  /** Present only when this store created the defaults; saved targets are removed, never inferred from font IDs. */
  unselectedFontTargets?: string[];
  drafts: Record<string, Draft>;
  draftBindings: Record<string, string>;
  /** Session authorization outlives the current selection; absent only in older v1 documents. */
  draftGrants?: Record<string, string[]>;
  tasks: Record<string, TaskState>;
  sources: Record<string, StoredSource>;
}
type AssertCurrent = () => void;
type DependencyScope = {
  expected?: JsonValue;
};
/** Storage errors expose only the stage and known errno, never local paths or underlying messages. */
/** One file per verified member; callers never supply a path or a credential. */
declare class VideoSettingsStore {
  private readonly historyShardBytes;
  readonly root: string;
  private lastRead;
  /** @param historyShardBytes - split target for task history; a task larger than the target is stored whole in its own shard. */
  constructor(root: string, historyShardBytes?: number);
  /** Host-only path for owned preview runs and immutable snapshots. */
  memberRoot(ownerKey: string): string;
  /** Host-only capture; its returned check is synchronous for atomic-write's final callback. */
  captureAuthority(ownerKey: string, assertCurrent: AssertCurrent, expectedRevision?: number, dependencyScope?: DependencyScope): Promise<{
    revision: number;
    check: AssertCurrent;
    retainDependency(key: string): void;
    readonly dependencies: JsonValue;
  }>;
  private directory;
  private prepare;
  private readBytes;
  private historyDigests;
  /** Verify every referenced shard on every read. Decode only when building a new view. */
  private readHistory;
  /** Fill shards in key order, so an unchanged run of tasks keeps its bytes and its file. */
  private splitHistory;
  /** Persist task history separately; the main state carries only its immutable content hashes. */
  private writeHistory;
  /** A committed state owns only its current shards; older shards are reclaimable. */
  private pruneHistory;
  private load;
  private bytes;
  private locked;
  private commit;
  read(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState>;
  /** Read-only authority view; every call still validates and reads the complete physical document. */
  readAuthority(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState>;
  update<T>(ownerKey: string, assertCurrent: AssertCurrent, change: (state: VideoSettingsState) => T | Promise<T>): Promise<T>;
  /** Read an existing immutable member snapshot; missing evidence is never replaced with defaults. */
  readSnapshot(ownerKey: string, assertCurrent: AssertCurrent, entry: Pick<TaskVersion, 'version' | 'snapshotId' | 'snapshotSha256'>, task: TaskRef): Promise<RenderSnapshot | undefined>;
  /** Same snapshot id is idempotent only for identical bytes; the result hash is the file hash. */
  writeSnapshot(ownerKey: string, assertCurrent: AssertCurrent, id: string, snapshot: RenderSnapshot): Promise<{
    path: string;
    sha256: string;
  }>;
}
//#endregion
//#region lib/types/engine.d.ts
interface CapturedOwner {
  accountOwner: {
    platformOrigin: string;
    memberId: string;
  };
  generation: string;
  ownerEpoch?: string;
  assertCurrent(): void;
}
interface OwnedSession {
  id: string;
  cwd: string;
  accountOwner: CapturedOwner['accountOwner'];
  currentTask: TaskRef | null;
  /** Host-only alternative when the newest delivery is a proven default-session failure. */
  currentTaskFallback?: TaskRef | null;
}
type RenderRequest = Extract<VideoSettingsRequest, {
  action: 'render';
}>;
interface RenderSelection {
  styles: Styles;
  fonts: FontPin[];
  composition?: MediaComposition;
  ingest?: MediaIngest;
  source: RendererInput['source'];
  content: RendererInput['content'];
  editing?: RendererEditing;
  defaultsRevision: string;
  fontFallbacks?: {
    originalFontId: string;
    replacementFontId: string;
    reason: 'MISSING_GLYPHS';
    sha256: string;
  }[];
}
/** Host configuration pins, never accepted from a tool or Remote request. */
interface AsrRuntime {
  runtimeManifest: SourceFile;
  worker: SourceFile;
  producer: SourceFile;
}
/** Verified old attempt pins. Recovery never executes the old producer. */
interface AsrReprocessParent {
  attemptId: string;
  request: SourceFile;
  process: SourceFile;
  failure: SourceFile;
  rawResult: SourceFile;
  runtimeManifest: SourceFile;
  worker: SourceFile;
  producer: SourceFile;
  model: JsonValue;
}
interface AsrProcessing {
  kind: 'raw-reprocess';
  parentAttemptId: string;
  processingRevision: string;
  runtime: AsrRuntime;
  parent: AsrReprocessParent;
}
/** Immutable inputs claimed before analysis; retry uses these same inputs. */
interface AsrSelection {
  request: Omit<RenderRequest, 'ownerEpoch'>;
  selected: RenderSelection;
  sourceBinding: RenderSnapshot['sourceBinding'];
  cwd: string;
  rendererIdentity: RendererCapabilities['rendererIdentity'];
  runtime: RendererInput['runtime'];
  asrRuntime: AsrRuntime;
}
/** Controlled adapter result, with original on-disk evidence retained by the ledger. */
interface AsrResult {
  processSettled?: boolean;
  binding?: {
    ownerKey: string;
    sessionId: string;
    taskId: string;
    operationId: string;
  };
  inference?: boolean;
  status: 'TRANSCRIBED_NOT_QC' | 'FAILED' | 'UNKNOWN';
  code?: string;
  semanticQC?: 'UNVERIFIED';
  warnings?: JsonValue[];
  emptyResult?: boolean;
  content?: {
    transcriptRefs: SourceFile[];
    wav: SourceFile;
  };
  request?: SourceFile;
  analysisFailure?: SourceFile;
  recognition?: JsonValue;
  reprocess?: AsrReprocessParent;
  reusedInference?: boolean;
  parentAttemptId?: string;
  processingRevision?: string;
  recoveryReason?: string;
  diagnostic?: AsrDiagnostic;
  normalizationRevision?: string;
}
interface AsrAttempt {
  writer?: {
    pid: number;
    instanceId: string;
  };
  processing?: AsrProcessing;
  attemptId: string;
  status: AsrPreparationView['status'];
  stage: AsrPreparationView['stage'];
  errorCode: string | null;
  analysisRun?: JsonValue;
  analysis?: JsonValue;
  parameters?: JsonValue;
  result?: AsrResult;
  evidence?: AsrReviewEvidence;
  hostAdopted: boolean;
  frameEvidence?: SelectionFrameEvidence;
}
/** Internal member-ledger record; read projections omit its private file bindings. */
interface AsrPreparationRecord {
  ownerKey: string;
  task: TaskRef;
  cwd: string;
  operationId: string;
  intentDigest: string;
  selection: AsrSelection;
  selectionPlan?: SemanticSelectionPlan;
  /** Read-only projection of verified predecessor records; never persisted as a new attempt. */
  recoveryHistory?: AsrPreparationView['attempts'];
  migrationFrom?: {
    operationId: string;
    attemptId: string;
    intentDigest: string;
    failureObservation: AsrFailureObservation;
  };
  migratedTo?: string;
  currentAttemptId: string;
  attempts: AsrAttempt[];
  cancelled: boolean;
  render: {
    workId: string;
    version: number;
    reservationId: string;
  } | null;
}
type AsrControl = {
  captured: CapturedOwner;
  caller?: Caller | undefined;
  signal: AbortSignal;
  assertCurrent(): Promise<void>;
};
interface AsrFailureObservation {
  result: AsrResult;
  writer: {
    pid: number;
    instanceId: string;
  };
  writerQuiescent: true;
}
/** Host-verified adoption for the exact files supplied to an explicit version redo. */
interface InheritedAsr {
  composition?: MediaComposition;
  ingest?: MediaIngest;
  pauseAsr?: RendererInput['pauseAsr'];
  evidence: AsrReviewEvidence;
  source: RendererInput['source'];
  content: RendererInput['content'];
  sourceBinding: RenderSnapshot['sourceBinding'];
}
/** Private Host adapter envelope. Never returned by a tool or Remote method. */
interface GenerationPreparationResult {
  preparation: JsonValue;
  preparationBinding: {
    providerBinding: JsonValue;
    roleBindings: JsonValue[];
  };
}
type NamedGenerationPreparation = Omit<GenerationPreparationRequest, 'settingsDraft'> & {
  selection: {
    characterNames?: string[];
    durationSeconds?: number;
    count?: number;
    model?: string;
    resolution?: string;
    ratio?: string;
    generateAudio?: boolean;
    presentation?: GenerationPlan['presentation'];
    taskType?: GenerationPlan['taskType'];
    format?: GenerationPlan['format'];
    watermark?: boolean;
    returnLastFrame?: boolean;
    references?: GenerationPlan['references'];
  };
};
/** App-owned adapters use the existing membership, upload, renderer and Host-run owners. */
interface VideoSettingsBindings {
  /**
  * Host adapter for stopRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportStopResult>
  */
  stopRunReport?(this: void, request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>;
  /**
  * Host adapter for regenerateRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportRegenerateResult>
  */
  regenerateRunReport?(this: void, request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>;
  /**
  * Host adapter for readRunReportAccount.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<JsonValue>
  */
  readRunReportAccount?(this: void, request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>;
  /**
  * Host adapter for readRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportEnvelope[]>
  */
  readRunReport?(this: void, request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>;
  root: string;
  asrRuntime?: AsrRuntime;
  /**
  * Host adapter for asrPreparation.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>
  */
  asrPreparation?(input: JsonValue, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>;
  /**
  * Host adapter for prepareSelectionFrames.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<SelectionFrameEvidence>
  */
  prepareSelectionFrames?(input: {
    task: TaskRef;
    operationId: string;
    attemptId: string;
    selection: AsrSelection;
    timestamps: number[];
  }, options: AsrControl & {
    assertFrameCommit(record: AsrPreparationRecord): Promise<void>;
  }): Promise<SelectionFrameEvidence>;
  /**
  * Host adapter for prepareAsr.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<AsrResult>
  */
  prepareAsr?(input: {
    task: TaskRef;
    operationId: string;
    attemptId: string;
    selection: AsrSelection;
    processing?: AsrProcessing;
  }, options: AsrControl): Promise<AsrResult>;
  /**
  * Host adapter for recoverAsr.
  * @param record - exact operation input
  * @param options - operation options
  * @returns - Promise<AsrResult>
  */
  recoverAsr?(record: AsrPreparationRecord, options: AsrControl & {
    failureOnly?: boolean;
    sealedSelectionRead?: boolean;
  }): Promise<AsrResult>;
  /**
   * Check the frozen ASR producer against the installed desktop media roles for a read.
   * @param selection - The original operation's input and runtime pins.
   * @returns Whether the input normalization and signed runtime pins match the recorded producer.
   */
  canReadSealedSelection?(selection: AsrSelection): boolean;
  /**
  * Host adapter for cancelAsr.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @returns - completion after this operation settles
  */
  cancelAsr?(input: {
    task: TaskRef;
    operationId: string;
    attemptId: string;
  }, captured: CapturedOwner): Promise<void>;
  /**
  * Host adapter for works.
  * @param request - exact operation request
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Promise<VideoWorksResponse>
  */
  works?(this: void, request: VideoWorksRequest, caller?: {
    sessionId: string;
  }, signal?: AbortSignal): Promise<VideoWorksResponse>;
  /**
  * Host adapter for generationReadiness.
  * @param captured - captured owner and current authority
  * @param control - cancellation and current-owner checks
  * @returns - Promise<GenerationReadiness>
  */
  generationReadiness?(captured: CapturedOwner, control: {
    signal: AbortSignal;
  }): Promise<GenerationReadiness>;
  /**
  * Explicit setup refresh; the Host owns dependency pins and the attachment storage root.
  Host adapter operation with explicit owner and input authority.
  * @param captured - captured owner and current authority
  * @param control - cancellation and current-owner checks
  * @returns - Promise<MediaReadiness>
  */
  mediaReadiness?(captured: CapturedOwner, control: {
    signal: AbortSignal;
    assertCurrent(): void;
    directories: {
      materials: string | null;
      output: string | null;
    };
  }): Promise<MediaReadiness>;
  /**
  * Host adapter for captureOwner.
  * @returns - CapturedOwner
  */
  captureOwner(): CapturedOwner;
  /**
  * Host adapter for captureGenerationOwner.
  * @returns - CapturedOwner
  */
  captureGenerationOwner?(): CapturedOwner;
  /**
  * Host policy for transcript/WAV bytes, separate from trusted runtime/font pins.
  Host adapter operation with explicit owner and input authority.
  * @param path - allowed content-read path
  * @returns - completion after this operation settles
   * @param options - Set directory when validating a directory instead of a content file.
   */
  assertContentReadPath(path: string, options?: {
    directory?: boolean;
  }): void;
  /**
  * Accept a render dialogue pin only when the Host generation binding issued it for this request.
  * @param request - render request carrying lockedDialogue
  * @param caller - originating session or call identity
  * @returns - release for the accepted issue, called when the render settles
  */
  assertGenerationDialogue(request: Extract<VideoSettingsRequest, {
    action: 'render';
  }>, caller?: Caller): Promise<() => void>;
  /**
  * Host adapter for session.
  * @param id - requested detail identity
  * @param includeTaskContext - exact operation input
  * @returns - OwnedSession | undefined
  */
  session(id: string, includeTaskContext?: boolean): OwnedSession | undefined;
  /**
  * Host adapter for resolveUpload.
  * @param sessionId - owning Session identity
  * @param receiptId - exact operation input
  * @param verifyBytes - exact operation input
  * @returns - Promise<{ path: string; sha256: string; kind: 'image' | 'video' | 'audio' }>
  */
  resolveUpload(sessionId: string, receiptId: string, verifyBytes?: boolean): Promise<{
    path: string;
    sha256: string;
    kind: 'image' | 'video' | 'audio';
  }>;
  /**
  * Host adapter for resolveEditedCover.
  * @param sessionId - owning Session identity
  * @param receipts - exact edited-cover receipts
  * @param expected - exact operation input
  * @returns - Promise<import('./types.ts').EditedCover>
  */
  resolveEditedCover?(sessionId: string, receipts: {
    imageReceiptId: string;
    projectReceiptId: string;
  }, expected: EditedCoverBinding): Promise<EditedCover>;
  /**
  * Host adapter for captureUploadAuthority.
  * @param sessionId - owning Session identity
  * @param receiptId - exact operation input
  * @param expected - exact operation input
  * @returns - { binding: JsonValue; check(): void }
  */
  captureUploadAuthority?(sessionId: string, receiptId: string, expected?: JsonValue): {
    binding: JsonValue;
    check(): void;
  };
  /**
  * Host adapter for prepareGeneration.
  * @param plan - exact operation input
  * @param input - exact adapter input
  * @param reservation - exact operation input
  * @param options - operation options
  * @returns - Promise<GenerationPreparationResult>
  */
  prepareGeneration?(plan: GenerationPlan, input: GenerationPreparationRequest, reservation: ExecutionReservation, options: {
    captured: CapturedOwner;
    signal?: AbortSignal;
    readHuman: () => unknown;
    sourceFiles: {
      basePrompt: SourceFile;
      dialogue?: SourceFile;
      rights?: SourceFile;
    };
    referenceBindings?: {
      sourceId: string;
      kind: string;
      path: string;
      sha256?: string;
      role?: string;
    }[];
  }): Promise<GenerationPreparationResult>;
  /**
  * Host adapter for resolveGenerationSelection.
  * @param selection - exact operation input
  * @param options - operation options
  * @returns - Promise<{ plan: GenerationPlan; check(): void; assertCurrent(): Promise<void> }>
  */
  resolveGenerationSelection?(selection: NamedGenerationPreparation['selection'], options: {
    captured: CapturedOwner;
    sessionId: string;
    signal: AbortSignal;
    defaults: GenerationPlan;
    readHuman: () => unknown;
  }): Promise<{
    plan: GenerationPlan;
    check(): void;
    assertCurrent(): Promise<void>;
  }>;
  /**
  * Host adapter for readTaskDisplayInputs.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param options - operation options
  * @returns - Promise<null | {
  content: RendererInput['content']; subtitleDisplay?: RendererInput['subtitleDisplay']; check(): void; assertCurrent(): Promise<void>
  }>
  */
  readTaskDisplayInputs?: (this: VideoSettingsBindings, input: {
    ingest?: MediaIngest;
    sentenceEnds?: number[];
    mode: 'final' | 'preview';
    targets?: Target[];
    task: TaskRef;
    operationId: string;
    source: RendererInput['source'];
    content: RendererInput['content'];
    subtitleRevision?: RendererInput['subtitleRevision'];
  }, captured: CapturedOwner, options: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>;
  }) => Promise<null | {
    content: RendererInput['content'];
    subtitleDisplay?: RendererInput['subtitleDisplay'];
    check(): void;
    assertCurrent(): Promise<void>;
  }>;
  /**
  * Host adapter for reserveExecution.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @param authoredCueRevision - Host-only proof of a checked authored cue revision
  * @returns - Promise<ExecutionReservation>
  */
  reserveExecution?(input: ExecutionReservationInput, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal, authoredCueRevision?: AuthoredCueRevisionProof): Promise<ExecutionReservation>;
  /**
  * Host adapter for lookupExecution.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Matching reservation, request and authority to recheck it, or undefined if it was not reserved.
  */
  lookupExecution?(input: {
    task: TaskRef;
    operationId: string;
    renderRequestDigest: string;
  }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<{
    reservation: ExecutionReservation;
    requestDigest: string;
    snapshot: JsonValue;
    inputAuthorityRevision?: number;
    inputUploadBindings?: JsonValue;
    inputAuthorityDependencies?: JsonValue;
    assertCurrent(): Promise<void>;
  } | undefined>;
  /**
   * Resolve the existing member work operation for a read-only status response.
   * @param input - Task and existing operation to look up.
   * @param captured - Member who issued the request.
   * @param caller - Originating Session when available.
   * @param signal - Optional cancellation of this read.
   * @returns The original operation or null when no matching operation is available.
   */
  readRenderOperation?(input: {
    task: TaskRef;
    operationId: string;
  }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<OriginalRenderOperation | null>;
  /**
  * Host adapter for ingestExecution.
  * @param event - Remote event name
  * @param captured - captured owner and current authority
  * @param signal - caller cancellation for this operation
  * @param caller - originating session or call identity
  * @param commitAuthority - exact operation input
  * @returns - the exact owner’s result after settlement
  */
  ingestExecution?(event: ExecutionEvent, captured: CapturedOwner, signal?: AbortSignal, caller?: Caller, commitAuthority?: {
    revision: number;
    uploadBindings: JsonValue;
    dependencies: JsonValue;
    check(): void;
  }): Promise<unknown>;
  /**
  * Host adapter for inspectPlan.
  * @param plan - exact operation input
  * @param options - operation options
  * @returns - Promise<PlanInspection>
  */
  inspectPlan?(plan: GenerationPlan, options: {
    captured: CapturedOwner;
    draftId: string;
    sessionId?: string;
    signal?: AbortSignal;
  }): Promise<PlanInspection>;
  /**
  * Host adapter for taskHistory.
  * @param task - exact task identity
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param version - exact operation input
  * @param signal - caller cancellation for this operation
  * @param inputs - exact operation input
  * @returns - Recorded task history, including any generated source or frozen settings for this version.
  */
  taskHistory?(task: TaskRef, captured: CapturedOwner, caller?: Caller, version?: number, signal?: AbortSignal, inputs?: Pick<RendererInput, 'source' | 'content'> & {
    composition?: MediaComposition;
    ingest?: MediaIngest;
  }): Promise<{
    exists: boolean;
    canInitializeDefaults?: boolean;
    canAdoptDefaults?: boolean;
    generatedSource?: {
      version: number;
      sha256: string;
    };
    frozen?: {
      styles: Styles;
      revision: string;
      version: number;
      asr?: InheritedAsr;
    };
  }>;
  /**
  * Host adapter for prepareComposition.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<MediaComposition>
  */
  prepareComposition(input: MediaComposition['input'], options: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    assertTick?(): Promise<void>;
    operationId: string;
  }): Promise<MediaComposition>;
  /**
  * Host adapter for verifyComposition.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - completion after this operation settles
  */
  verifyComposition(input: MediaComposition, options: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    assertTick?(): Promise<void>;
  }): Promise<void>;
  /**
   * Read the verified ingest from a completed generation for this render.
   * @param request - Render request carrying the original source.
   * @param options - Member, Session, cancellation and current-authority checks.
   * @returns The recorded media ingest for the original source.
   */
  readCompletedGenerationIngest?(request: RenderRequest, options: {
    captured: CapturedOwner;
    caller?: Caller;
    signal: AbortSignal;
    assertCurrent(): void | Promise<void>;
  }): Promise<MediaIngest>;
  /**
   * Check whether the local render writer can accept this operation.
   * @param request - Render operation and its frozen inputs.
   * @param options - Member, Session, cancellation and current-authority checks.
   * @returns Resolves after the Host admits the writer.
   */
  checkRenderAdmission?(request: RenderRequest, options: {
    captured: CapturedOwner;
    caller?: Caller;
    signal: AbortSignal;
    assertCurrent(): void | Promise<void>;
  }): Promise<void>;
  /**
  * Host adapter for prepareIngest.
  * @param source - original source or admission owner
  * @param options - operation options
  * @returns - Promise<MediaIngest>
  */
  prepareIngest(source: MediaIngest['originalSource'], options: {
    renderRequest?: RenderRequest;
    captured?: CapturedOwner;
    caller?: Caller;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    assertTick?(): Promise<void>;
    durationSeconds: number;
    operationId: string;
    sourceTracks?: {
      video?: number;
      audio?: number;
    };
  }): Promise<MediaIngest>;
  /**
  * Host adapter for verifyIngest.
  * @param ingest - exact operation input
  * @param options - operation options
  * @returns - completion after this operation settles
  */
  verifyIngest(ingest: MediaIngest, options: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    assertTick?(): Promise<void>;
    confirmedImplementation?: ConfirmedWriter['implementation'];
    historicalProducer?: {
      rendererIdentity: RendererCapabilities['rendererIdentity'];
      runtime: RendererInput['runtime'];
    };
  }): Promise<void>;
  /**
  * Host adapter for inspectSource.
  * @param source - original source or admission owner
  * @param options - operation options
  * @returns - Promise<RenderSnapshot['sourceInspection']>
  */
  inspectSource(source: RendererInput['source'], options: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    sourceTracks?: {
      video?: number;
      audio?: number;
    };
  }): Promise<RenderSnapshot['sourceInspection']>;
  /**
  * Host adapter for capabilities.
  * @param options - operation options
  * @returns - Promise<RendererCapabilities>
  */
  capabilities(options?: {
    signal?: AbortSignal;
  }): Promise<RendererCapabilities>;
  /**
  * Host adapter for fontCatalog.
  * @param options - operation options
  * @returns - Promise<Pick<RendererCapabilities,'fonts'|'limits'>>
  */
  fontCatalog?(options: {
    signal: AbortSignal;
  }): Promise<Pick<RendererCapabilities, 'fonts' | 'limits'>>;
  /**
  * Host adapter for fontCoverage.
  * @param fonts - exact operation input
  * @param text - exact operation input
  * @param control - cancellation and current-owner checks
  * @returns - Promise<{fontId:string;sha256:string;faceIndex:number;state:'SUPPORTED'|'MISSING'|'UNAVAILABLE'}[]>
  */
  fontCoverage?(fonts: FontPin[], text: string, control: {
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
  }): Promise<{
    fontId: string;
    sha256: string;
    faceIndex: number;
    state: 'SUPPORTED' | 'MISSING' | 'UNAVAILABLE';
  }[]>;
  /**
  * Host adapter for prepareExecution.
  * @param input - exact adapter input
  * @param control - cancellation and current-owner checks
  * @returns - completion after this operation settles
  */
  prepareExecution(input: RendererInput, control: {
    signal: AbortSignal;
  }): Promise<void>;
  /**
  * Host adapter for releaseExecution.
  * @param input - exact adapter input
  * @returns - completion after this operation settles
  */
  releaseExecution(input: RendererInput): void;
  /**
  * Read the retained evidence of a stopped renderer under its original owner.
  * @param input - The original renderer input and execution binding.
  * @param captured - The captured owner of the stopped operation.
  * @returns Evidence for inspection without accepting any partial output.
  */
  retainStoppedRender?(input: RendererInput, captured: CapturedOwner): Promise<unknown>;
  /**
  * Host adapter for render.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<RendererResult>
  */
  render(input: RendererInput, options: {
    signal: AbortSignal;
    beforeFreeze(): Promise<void>;
    freeze(): Promise<void>;
    requestDigest?: string;
    onWriterResult?(): void;
    assertCurrent?(): Promise<void>;
  }): Promise<RendererResult>;
  /**
  * Host adapter for finalizeArtifactPublication.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<JsonValue>
  */
  finalizeArtifactPublication?(input: RendererInput, options: {
    receipt: RenderReceipt;
    manifest: string;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
  }): Promise<JsonValue>;
  /**
  * Host adapter for recoverArtifactPublication.
  * @param reservation - exact operation input
  * @param options - operation options
  * @returns - Promise<{receipt: RenderReceipt; artifactPublication: JsonValue}>
  */
  recoverArtifactPublication?(reservation: ExecutionReservation, options: {
    recoveryOnly?: boolean;
    reconcileCancellation?: boolean;
    task: TaskRef;
    cwd: string;
    requestDigest: string;
    captured: CapturedOwner;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
    prepare(input: RendererInput, result: RendererResult, confirmedWriter?: ConfirmedWriter): Promise<{
      receipt: RenderReceipt;
      manifest: string;
    }>;
  }): Promise<{
    receipt: RenderReceipt;
    artifactPublication: JsonValue;
  } | {
    failureCode: 'RENDER_CANCELLED';
  }>;
  /**
  * Host adapter for injectContext.
  * @param sessionId - owning Session identity
  * @param context - exact operation input
  * @returns - completion after this operation settles
  */
  injectContext(sessionId: string, context: VideoSettingsContext | null): Promise<void>;
  /**
  * Host adapter for requestSha256.
  * @param input - exact adapter input
  * @returns - string
  */
  requestSha256(input: RendererInput): string;
  runtime: RendererInput['runtime'];
  /**
  * Host adapter for allocateRun.
  * @param cwd - working directory
  * @param outputDirectory - output directory
  * @returns - Promise<string>
  */
  allocateRun(cwd: string, outputDirectory?: string): Promise<string>;
  /**
  * Host adapter for finishRun.
  * @param cwd - working directory
  * @param outputRoot - exact operation input
  * @returns - completion after this operation settles
  */
  finishRun(cwd: string, outputRoot: string): Promise<void>;
}
type ConfirmedWriter = {
  rendererSha256: string;
  implementation: {
    sha256: string;
    files: Array<SourceFile & {
      bytes: number;
      role: string;
    }>;
  };
};
type Caller = {
  sessionId: string;
  callId?: string;
  tool?: {
    name: string;
    args: unknown;
  };
};
interface BoundVideoExecution {
  ingestMemoTimedOut?: true;
  subtitleSourceVersion?: number;
  coverSourceVersion?: number;
  inheritedEditorCovers?: Artifact[];
  task: TaskRef;
  cwd: string;
  receipt: RenderReceipt | null;
  reservation: ExecutionReservation;
  artifacts: {
    path: string;
    sha256: string;
    kind: string;
  }[];
  requestDigest: string;
  snapshot?: unknown;
  preparationBinding?: JsonValue | null;
}
interface AuthoredCueRevisionProof {
  baseReservationId: string;
  baseRequestDigest: string;
  actionSha256: string;
  cuesSha256: string;
}
type WorkControl = {
  assertWriterNotPrepared?(): Promise<void>;
  readBase?(version: number): Promise<BoundVideoExecution>;
  signal?: AbortSignal;
  assertCurrent(): Promise<void>;
  assertFailedWriter?(input: RendererInput): Promise<void>;
};
type WorkReadControl = WorkControl & {
  readSourceSession?(this: void): OwnedSession;
};
type WorkProofread = {
  sourceSha256: string;
  transcriptSha256s: string[];
  words: WorkWord[];
  playbackSha256?: string;
};
/** Re-hash the opened canonical regular file; a swapped FIFO must never block. */
/** The same engine serves Remote and model tools; callers cannot select an owner or store path. */
declare class VideoSettingsEngine {
  readonly bindings: VideoSettingsBindings;
  readonly store: VideoSettingsStore;
  private readonly bootId;
  private readonly operations;
  private readonly controller;
  private readonly selectionInputRejections;
  private readonly preMediaRejections;
  private readonly asrOperations;
  constructor(bindings: VideoSettingsBindings);
  close(): Promise<void>;
  private identity;
  /** Capture one trusted queue-policy revision through the existing scoped member authority. */
  captureGenerationQueuePolicy(scope: {
    ownerKey: string;
  }, control: {
    signal?: AbortSignal;
    assertCurrent(): void;
  }): Promise<{
    configured: number;
    verifiedLimit: null;
    check(): void;
    assertCurrent(): Promise<void>;
  }>;
  private captureGenerationQueuePolicyInternal;
  /** Fresh private Host read; a member preference is not a verified provider quota. */
  readGenerationConcurrency(): Promise<{
    configured: number;
    verifiedLimit: null;
  }>;
  private readGenerationConcurrencyInternal;
  private owned;
  private draft;
  private grant;
  private currentTask;
  private task;
  /** Resolve proven task inputs without backfilling a historical creation baseline. */
  private taskStyles;
  /** Host-only read of existing member drafts; never an invocation or snapshot rewrite. */
  readGenerationPlanImpact(configId: string, captured: {
    accountOwner: unknown;
    assertCurrent(): void;
  }): Promise<{
    state: 'complete';
    count: number;
    items: {
      draftId: string;
      name: string;
      reason: string;
      locator: {
        section: string;
        draftId: string;
      };
    }[];
    scope: string;
  }>;
  private fontSelection;
  private verifyDraftFonts;
  private fonts;
  private resolveDefaultFontFallback;
  /** Validate JSON at both wire and tool boundaries, then preserve one captured member across every await. */
  call(request: VideoSettingsRequest | null | undefined, caller?: Caller, signal?: AbortSignal, restoreCoverFrameAdmission?: boolean): Promise<VideoSettingsResponse>;
  /**
  * Host-only Ark preparation reads the selected text and material bytes. No provider task is created.
  * Host adapter operation with explicit owner and input authority.
  * @param input - exact adapter input
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<JsonValue>
  */
  prepareGeneration(input: GenerationPreparationRequest | NamedGenerationPreparation, caller: Caller, control: {
    readHuman: () => unknown;
    signal?: AbortSignal;
    rightsRoot?: string;
  }): Promise<JsonValue>;
  private captureGenerationSource;
  private prepareNamedGeneration;
  private prepareGenerationInternal;
  /** Re-render an exact granted work version through the same version allocator. */
  repairWork(request: Extract<VideoWorkActionRequest, {
    action: 'repair' | 'reviseSubtitle';
  }>, bound: BoundVideoExecution, caller: Caller | undefined, control: WorkControl): Promise<RenderReceipt>;
  private repairWorkInternal;
  /** Safe word indices for exactly the transcript sequence consumed by reviseSubtitle. */
  proofreadWork(bound: BoundVideoExecution, caller: Caller | undefined, control: WorkReadControl): Promise<WorkProofread>;
  /**
   * Sealed transcript words of this work's own version chain root, or an explicit reason.
   * The root must belong to the same work and the same source; a pure text edit never calls this.
   */
  private authoredSourceWords;
  /**
   * Word-level read projection for a delivered version sealed as authored whole sentences.
   * The renderer's final subtitle document carries one synthetic word per sealed sentence, so a
   * card that reads it can never offer an intra-sentence cut. An unavailable evidence chain is
   * reported as an explicit reason; text editing stays available either way.
   */
  authoredCueTimeline(bound: BoundVideoExecution, caller: Caller | undefined, control: WorkReadControl): Promise<{
    ok: true;
    evidence: {
      available: boolean;
      reason: string | null;
    };
    words: unknown[];
    cues: unknown[];
  } | {
    ok: false;
    code: string;
  }>;
  /** Host report authority only: recheck source grants without another ingest/probe. */
  assertReportSource(input: RendererInput, caller: Caller | undefined, control: WorkReadControl & {
    verifyBytes?: boolean;
  }): Promise<void>;
  private prepareEditedCover;
  /** A delivered provider video needs no render receipt or original ASR to receive its first cover. */
  private repairGeneratedCover;
  /** Recover a failed local input for a different version. The original render claim remains terminal. */
  private readPreFreezeWork;
  private readWork;
  private perform;
  private dispatch;
  private readTranscriptWords;
  private clip;
  private authorizedSource;
  private editingPreferences;
  private editing;
  /** Every result/read uses the current grant document, not the grant captured at start. */
  private inputAccess;
  private comparison;
  private frame;
  private source;
  private pinnedContentFile;
  private content;
  /** Read the original producer from this operation's owned preparation. */
  /** The sealed producer of this version's ingest: the redo ancestor whose own sealed request carries that exact ingest. */
  private archivedIngestProducer;
  private ingestVerificationContext;
  private verifyInput;
  private verifyParents;
  private verifyResult;
  private verifyEditedCoverResult;
  private verifyRequest;
  private evidence;
  private evidenceJson;
  /** A sealed render request must at least be an object with a request digest; the producer is narrowed when adopted. */
  private sealedRenderRequest;
  private verifyArtifacts;
  private singleFinalSettings;
  /** Verify the new producer graph through its declared, hashed receipt; legacy graphs keep their old path. */
  private singleFinalEvidence;
  private verifySubtitleFacts;
  private mediaFailure;
  private preview;
  private checkPreview;
  private artifact;
  private asrKey;
  private preparationView;
  private asrRecord;
  private checkAsrSelection;
  private asrMigrationRequired;
  private writerQuiescent;
  private observePreparation;
  private selectionEvidence;
  private preparedSelectionContext;
  private checkedSelectionSources;
  private rejectSelectionInput;
  private completeSelection;
  private preparationAction;
  private prepareRenderAsr;
  private claimRender;
  private settleRenderAdmission;
  /**
  * Host adapter for render.
  * @param request - exact operation request
  * @param id - requested detail identity
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @param trusted - exact operation input
  * @param retry - exact operation input
  * @param failureObservation - exact operation input
  * @returns - Promise<Payload>
  */
  private render;
  private publicationReceipt;
  /** Keep the original upload grants alongside the Store epoch; never replace them after selection. */
  private captureCommitAuthority;
  private recoverPublication;
  private renderInternal;
}
//#endregion
//#region lib/types/performance.d.ts
/**
 * Check whether a value is a supported version-four UUID trace ID.
 * @param value - Candidate correlation identifier.
 * @returns Whether the supplied value is a valid trace ID.
 */
declare const validVideoTrace: (value: unknown) => value is string;
/**
 * Fixed phase names and numeric observations only; no input text, identity or paths.
 * @param phase - Name of the measured video processing phase.
 * @param elapsedMs - Elapsed time in milliseconds to accumulate for the phase.
 * @param count - Number of observations to add for the phase.
 */
declare function recordPerformance(phase: string, elapsedMs?: number, count?: number): void;
/**
 * Read the correlation ID of the active video performance measurement.
 * @returns Active trace ID when the call is inside a video measurement.
 */
declare function videoCorrelationId(): string | undefined;
/**
 * Measure a video operation and emit its timing record when it settles.
 * @param operation - Name of the video operation being measured.
 * @param run - Operation to execute in the measurement context.
 * @param correlationId - Optional trace ID to propagate for this operation.
 * @returns The measured operation's result.
 */
declare function profileVideoRequest<T>(operation: string, run: () => Promise<T>, correlationId?: string): Promise<T>;
//#endregion
//#region lib/types/index.d.ts
declare module '@deepseek-ai/cordis' {
  interface Context {
    videoSettings: VideoSettingsService;
    videoSettingsBindings: VideoSettingsBindings;
  }
}
/** A single member-bound implementation backs settings UI and existing conversations. */
declare class VideoSettingsService extends TypertRemoteService {
  static inject: string[];
  private readonly engine;
  constructor(ctx: Context);
  /**
  * Queue capture retains the current member and settings revision; never Remote-configurable.
  Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>
  */
  captureGenerationQueuePolicy(...args: Parameters<VideoSettingsEngine['captureGenerationQueuePolicy']>): ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>;
  /**
  * Fresh current-member queue preference; private Host method, never a Remote endpoint.
  Execute this operation through the member-owned video settings engine.
  * @returns - ReturnType<VideoSettingsEngine['readGenerationConcurrency']>
  */
  readGenerationConcurrency(): ReturnType<VideoSettingsEngine['readGenerationConcurrency']>;
  /**
  * Host-only current-member draft impact; no Remote method.
  Execute this operation through the member-owned video settings engine.
  * @param configId - generation-plan configuration identity
  * @param captured - captured owner and current authority
  * @returns - ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>
  */
  readGenerationPlanImpact(configId: string, captured: {
    accountOwner: unknown;
    assertCurrent(): void;
  }): ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>;
  /**
  * Execute one current-member operation through the generated Remote namespace.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<VideoSettingsResponse>
  * @typertProjectResult
  */
  call(request: VideoSettingsRequest, signal: AbortSignal): Promise<VideoSettingsResponse>;
  /**
  * Exact owned journal projection; no model-tool registration or task activation.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportEnvelope[]>
  */
  readRunReport(request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>;
  /**
  * Trusted UI endpoint; intentionally absent from model tools.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportStopResult>
  */
  stopRunReport(request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>;
  /**
  * Fixed UI action; never a model tool.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportRegenerateResult>
  */
  regenerateRunReport(request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>;
  /**
  * Explicit UI-only account read; no model tool and no automatic subscription.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<JsonValue>
  */
  readRunReportAccount(request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>;
  /**
  * Private Host completion retains the original session and live work authority.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<VideoSettingsResponse>
  */
  renderGenerationPostprocess(request: Extract<VideoSettingsRequest, {
    action: 'render';
  }>, caller: {
    sessionId: string;
  }, control: {
    signal?: AbortSignal;
    assertCurrent(): Promise<void>;
    restoreCoverFrameAdmission?: true;
  }): Promise<VideoSettingsResponse>;
  /**
  * Existing Ark tool only: its real execution supplies the human source and call identity.
  Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @param exec - actual tool execution context
  * @param control - cancellation and current-owner checks
  * @returns - Promise<JsonValue>
  */
  prepareGeneration(args: Omit<GenerationPreparationRequest, 'task' | 'operationId'> | Omit<NamedGenerationPreparation, 'task' | 'operationId'>, exec: ToolExecution, control: {
    readHuman: () => unknown;
    rightsRoot?: string;
  }): Promise<JsonValue>;
  /**
  * Work service supplies the stored version and its live grant lease.
  Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param bound - exact work and execution binding
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<RenderReceipt>
  */
  repairWork(request: Extract<VideoWorkActionRequest, {
    action: 'repair' | 'reviseSubtitle';
  }>, bound: BoundVideoExecution, caller: {
    sessionId: string;
  } | undefined, control: {
    signal?: AbortSignal;
    assertCurrent(): Promise<void>;
    readBase?(version: number): Promise<BoundVideoExecution>;
  }): Promise<RenderReceipt>;
  /**
  * Safe word indices are read from the same stored inputs used by subtitle revision.
  Execute this operation through the member-owned video settings engine.
  * @param bound - exact work and execution binding
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<{ sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[] }>
  */
  proofreadWork(bound: BoundVideoExecution, caller: {
    sessionId: string;
  } | undefined, control: {
    signal?: AbortSignal;
    assertCurrent(): Promise<void>;
  }): Promise<{
    sourceSha256: string;
    transcriptSha256s: string[];
    words: WorkWord[];
  }>;
  /**
  * Host-only word-level read projection for a version sealed as authored whole sentences; deliberately
  * not a Remote method and never a model tool. The engine keeps the caller, assertCurrent,
  * readBase/readSourceSession and current-member checks, so this forwards the exact call shape the
  * Host adapter uses without widening any authority.
  Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['authoredCueTimeline']>
  */
  authoredCueTimeline(...args: Parameters<VideoSettingsEngine['authoredCueTimeline']>): ReturnType<VideoSettingsEngine['authoredCueTimeline']>;
  /**
  * Host-only exact working-source authority; deliberately not a Remote method.
  Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['assertReportSource']>
  */
  assertReportSource(...args: Parameters<VideoSettingsEngine['assertReportSource']>): ReturnType<VideoSettingsEngine['assertReportSource']>;
  private workCall;
  /**
   * Library and conversation consumers share the same ledger and authority checks.
   * Execute this operation through the member-owned video settings engine.
   * @param request - exact operation request
   * @param signal - caller cancellation for this operation
   * @returns - Promise<VideoWorksResponse>
   * @typertCodec request ./remote-codecs#videoWorksRequest
   * @typertCodec result ./remote-codecs#videoWorksResult
   */
  works(request: VideoWorksRequest, signal: AbortSignal): Promise<VideoWorksResponse>;
}
//#endregion
export { type AdditionalSubtitleRatio, type Align, type Artifact, type ArtifactFile, type AsrDiagnostic, type AsrPreparationView, type AsrReviewEvidence, type BoundSource, type Canvas, type Change, type Clip, type Content, type CoverBackground, type CoverPatch, type CoverStyle, type CoverSubtitle, type CoverText, type CoverTextPatch, type DeliveryCheckItem, type DeliveryCheckMode, type DeliveryRecoveryLog, type DialoguePlan, type Draft, type DraftRef, type DurationFailureDetails, type EditedCover, type EditedCoverBinding, type EditingEvidence, type EditingPatch, type EditingPreferences, type ExecutionEvent, type ExecutionReservation, type ExecutionReservationInput, type FontFace, type FontInfo, type FontPin, type GenerationConcurrency, type GenerationCostJob, type GenerationCostPolicyInput, type GenerationPatch, type GenerationPlan, type GenerationPreparationRequest, type GenerationPresentation, type GenerationQuoteCard, type GenerationReadiness, type GenerationReadinessCheck, type GenerationStatusView, type GenerationSubmission, type GenerationUsageCost, type JsonValue, type MediaComposition, type MediaIngest, type MediaReadiness, type MediaReadinessDependencies, type MediaReadinessDirectory, type MediaReadinessDisk, type MediaReadinessPlatformCheck, type MediaReadinessVolume, type Orientation, type OriginalRecoveryReadRequest, type OriginalRecoveryReadResult, type OriginalRecoverySource, type OriginalRecoveryWriteRequest, type OriginalRenderOperation, type Overflow, type PlanInspection, type PlanReadiness, type PlatformInfo, type Preview, type PreviewArtifactRef, type ProviderSelection, type RejectedWorkFile, type RenderFactCheck, type RenderFacts, type RenderReceipt, type RenderSnapshot, type RenderWarning, type RendererCapabilities, type RendererEditing, type RendererIdentity, type RendererInput, type RendererResult, type ResponseIdentity, type RunReportAccountRequest, type RunReportEnvelope, type RunReportRegenerateRequest, type RunReportRegenerateResult, type RunReportSelector, type RunReportStopRequest, type RunReportStopResult, type SUBTITLE_RATIOS, type SampleAvailability, type SampleInfo, type Scope, type SelectionCover, type SelectionCoverFrameRef, type SelectionFrameContext, type SelectionFrameEvidence, type SemanticSelectionContext, type SemanticSelectionPlan, type Shot, type Source, type SourceConversation, type SourceFile, type SourceInspection, type SourcePlan, type SourceRef, type Stroke, type Style, type StylePatch, type StyleSampleDescriptor, type Styles, type SubtitleCueEdit, type SubtitleDisplayProjection, type SubtitlePatch, type SubtitleRatio, type SubtitleRevision, type SubtitleStyle, type Target, type TaskExecutionReport, type TaskRef, type TaskRunRecord, type VideoDeliveryCheckRequest, type VideoSettingsBindings, type VideoSettingsContext, type VideoSettingsError, type VideoSettingsFailure, type VideoSettingsRequest, type VideoSettingsResponse, VideoSettingsService, VideoSettingsService as default, type VideoSettingsSuccess, type VideoWorkActionRequest, type VideoWorkGenerationRequest, type VideoWorkGenerationResult, type VideoWorkPlanRequest, type VideoWorkPostprocessRequest, type VideoWorksRequest, type VideoWorksResponse, type VisualSelectionContext, type WorkAction, type WorkAsset, type WorkCheck, type WorkDetail, type WorkDiagnostic, type WorkFile, type WorkGenerationView, type WorkOutcome, type WorkPostprocessView, type WorkPublication, type WorkPublicationMedia, type WorkPublicationPreview, type WorkSummary, type WorkVersionSummary, type WorkWord, profileVideoRequest, recordPerformance, validVideoTrace, videoCorrelationId };
//# sourceMappingURL=index.d.mts.map