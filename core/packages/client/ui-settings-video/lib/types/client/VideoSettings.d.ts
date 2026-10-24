import type { DirectoryAccess } from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { Clip, Content, CoverStyle, Preview, Source, Style, StylePatch, Target, TaskDefaults, TaskDefaultsInput, TaskSetupOptions } from '@deepseek-ai/dsh-video-settings/types';
import type { VideoSettingsController } from './controller.ts';
import { type PreviewMedia } from './MediaPreview.tsx';
import { type SubtitleRatioWorkspace } from './SubtitleRatios.tsx';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface SlotMap {
        /** The existing local-material form retains its Host/profile scope. */
        'settings.video.localMaterials': {
            kind: 'single';
            scope: 'root';
        };
    }
}
/** Plain actions and an observable bound by the framework into useVideoSettings. */
export interface VideoSettingsInjected extends TaskDefaultsActions {
    hooks: {
        videoSettings: VideoSettingsController['state'];
    };
    activate: () => Promise<void>;
    deactivate: () => void;
    refresh: () => Promise<void>;
    loadFonts: () => Promise<void>;
    select: (target: Target) => Promise<void>;
    patch: (patch: StylePatch | ((style: Style) => StylePatch)) => Promise<void>;
    reset: () => Promise<void>;
    copy: (targets: Target[]) => Promise<void>;
    preview: () => Promise<void>;
    saveDefault: () => Promise<void>;
    applyTask: () => Promise<void>;
    setContent: (content: Content) => void;
    setSource: (source: Source) => void;
    setClip: (clip: Clip | undefined) => void;
    loadMedia: (preview: Preview, side?: 'before' | 'after') => Promise<PreviewMedia>;
    openAI: (signal: AbortSignal) => Promise<SessionReference>;
    closeAI: () => Promise<void>;
    upload: (file: File, signal: AbortSignal) => Promise<void>;
    registerLeaveGuard?: (guard: () => boolean) => () => void;
    hasUnsavedChanges?: () => boolean;
    readSubtitleWorkspace?: () => SubtitleRatioWorkspace | undefined;
    readCoverStyle?: (target: Extract<Target, {
        kind: 'cover';
    }>) => CoverStyle | undefined;
}
/** Props are derived from the settings slot, locale and existing shared actions. */
export type VideoSettingsProps = PropsRuntime<'main'> & PropsLocale<'settings.video'> & PropsRenderSlots<'settings.video.localMaterials'> & InjectFace<VideoSettingsInjected> & {
    subtitleWorkspace?: SubtitleRatioWorkspace;
    close?: () => boolean;
};
/** Native main lifetime also owns all local-material buffers and leave guards. */
export declare function VideoSettingsPage(props: VideoSettingsProps & InjectFace<{
    hooks: {
        memberAccess: HostObservable<DirectoryAccess>;
    };
}>): import("react").JSX.Element;
/** @param props - framework-bound settings data and Host actions. @returns the feature page. */
export declare function VideoSettings(props: VideoSettingsProps): import("react").JSX.Element;
type TaskDefaultsView = {
    taskDefaults: TaskDefaults;
    taskSetupOptions?: TaskSetupOptions;
    mediaReadiness?: unknown;
};
export interface TaskDefaultsActions {
    readTaskDefaults?: ((options: {
        includeMediaReadiness?: true;
    }, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined;
    saveTaskDefaults?: ((settings: TaskDefaultsInput, expectedRevision: string, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined;
    revokeTaskDefaults?: ((expectedRevision: string, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined;
    pickTaskDirectory?: ((signal: AbortSignal) => Promise<string | null>) | undefined;
    subscribeTaskSetupOptions?: ((listener: () => void) => () => void) | undefined;
}
/** Read-only setup evidence; installation, inference and per-task disk checks stay distinct. */
export declare function MediaReadinessDetails({ value }: {
    value: unknown;
}): import("react").JSX.Element;
/** One saved member setting, CAS writes, explicit readback after uncertain outcomes. */
export declare function TaskDefaultsSettings(props: TaskDefaultsActions & {
    ownerEpoch: string;
    onStatusChange?: (status: {
        dirty: boolean;
        busy: boolean;
        uncertain: boolean;
    }) => void;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=VideoSettings.d.ts.map