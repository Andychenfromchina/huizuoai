import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store';
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client';
import type { GenerationConcurrency, GenerationPlan, GenerationPresentation, PlanInspection } from '@deepseek-ai/dsh-video-settings/types';
import type { VideoSettingsInjected } from './VideoSettings.tsx';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface SlotMap {
        /** The character settings page owns plan/storyboard placement. */
        'settings.characters.plan': {
            kind: 'single';
            scope: 'root';
            owner: {
                view: 'plan' | 'storyboard';
                active: boolean;
                openSection: SettingsSectionOwnerProps['openSection'];
                navigation?: SettingsSectionOwnerProps['navigation'] | undefined;
            };
        };
        /** Existing conversation factory bound to the active plan draft. */
        'settings.generation.conversation': {
            kind: 'single';
            scope: 'session';
        };
    }
}
/** UI catalog projection of the existing character service, with its CAS revision. */
export interface RolePreviewInput {
    kind: 'avatar' | 'audio';
    assetId: string;
    usage: 'image' | 'audio';
    binding: {
        configId: string;
        revision: string;
        credentialRef: string;
    };
    scope: {
        region: string;
        project: string;
        identityRef: string;
        managementCredentialVersionRef: string;
    };
}
export interface RoleChoices {
    revision: string;
    accessKey: string;
    defaultProvider?: NonNullable<GenerationPlan['provider']>;
    roles: {
        id: string;
        name: string;
        description?: string;
        imageUrl?: string;
        voiceName?: string;
        imagePreview?: RolePreviewInput;
        audioPreview?: RolePreviewInput;
    }[];
}
export interface RolePreview {
    url: string;
    expiresAt: number | null;
    signal: AbortSignal;
}
/** UI view of the fixed generation-concurrency contract; account capacity is still unverified. */
export type GenerationConcurrencyView = GenerationConcurrency;
export declare function isGenerationConcurrencyView(value: unknown, ownerEpoch: string): value is GenerationConcurrencyView;
export declare function generationConcurrencyInput(value: string): number | null;
/** Callbacks keep transport and services outside the component. */
export interface GenerationInjected extends VideoSettingsInjected {
    hooks: VideoSettingsInjected['hooks'] & {
        roleMediaRevision: ObservableSnapshot<number>;
    };
    loadRolePreview: (catalog: RoleChoices, roleId: string, usage: 'image' | 'audio', signal: AbortSignal) => Promise<RolePreview>;
    activate: (draftId?: string) => Promise<void>;
    inspectPlan: () => Promise<void>;
    loadRoles: (signal: AbortSignal) => Promise<RoleChoices>;
    uploadReference: (file: File, signal: AbortSignal) => Promise<void>;
    updatePlan: (change: (plan: GenerationPlan) => Partial<GenerationPlan>) => Promise<void>;
    readGenerationReadiness: (signal: AbortSignal) => Promise<GenerationEnvironmentView>;
    readGenerationConcurrency: (signal: AbortSignal) => Promise<GenerationConcurrencyView>;
    saveGenerationConcurrency?: (request: {
        ownerEpoch: string;
        expectedRevision: string;
        maxConcurrent: number;
        signal: AbortSignal;
    }) => Promise<GenerationConcurrencyView>;
}
type Props = PropsRuntime<'settings.characters.plan'> & PropsLocale<'settings.video'> & PropsRenderSlots<'settings.generation.conversation'> & InjectFace<GenerationInjected>;
/** Fixed documented model support, available only for the actual configured selection. */
export declare function generationPlanOptions(plan: GenerationPlan, inspection?: PlanInspection): {
    formats: never[] | readonly ["mp4", "mov"] | readonly ["mp4"];
    taskTypes: never[] | readonly ["auto", "reference", "edit", "extend"];
    omni: boolean;
};
export declare function generationPresentationValues(value?: GenerationPresentation): {
    modelSubtitles: boolean;
    titleCards: boolean;
    localSubtitles: boolean;
    localCover: boolean;
};
/** Explicit choices only: rendering defaults must not materialize them into saved preferences. */
export declare function GenerationPresentationPreferences({ value, disabled, onChange, t }: {
    value?: GenerationPresentation | undefined;
    disabled: boolean;
    onChange: (value: GenerationPresentation) => void;
    t: Props['t'];
}): import("react").JSX.Element;
/** Keep saved plans intact; only an unselected plan may inherit the current default.
 * @param options - Current Host-inspected provider choices.
 * @param selected - Provider already saved in the plan, including unavailable selections.
 * @param defaultProvider - Current member default from the public provider catalog.
 * @returns Initial choice for an empty plan and the supported models for one configuration.
 */
export declare function generationModelChoices(options: PlanInspection['providerOptions'], selected: GenerationPlan['provider'], defaultProvider?: RoleChoices['defaultProvider']): {
    initial: {
        configId: string;
        revision: string;
        label: string;
        model: string;
        endpointId?: string | null;
        configured: boolean;
    } | undefined;
    options: {
        configId: string;
        revision: string;
        label: string;
        model: string;
        endpointId?: string | null;
        configured: boolean;
    }[];
};
/** Preserve an unavailable saved value; selecting a different specification is explicit. */
export declare function generationSpecChoices(values: readonly string[] | undefined, selected: string, unavailable: string): ({
    value: string;
    label: string;
} | {
    value: string;
    label: string;
    disabled: boolean;
})[];
/** Only the public readiness enum is displayable; arbitrary Host text is not UI copy. */
export declare function generationReadinessReason(value: unknown): "readinessProviderRequired" | "readinessRoleRequired" | "readinessDialogueRequired" | "readinessCredentialMissing" | "readinessProviderChanged" | "readinessProviderUnavailable" | "readinessModelUnsupported" | "readinessSpecUnsupported" | "readinessDurationUnsupported" | "readinessRolesUnsupported" | "readinessReferencesUnsupported" | "readinessShotRoleUnavailable" | "readinessVoiceUnsupported" | "readinessReferenceUnavailable" | "readinessShotDurationRequired" | "readinessStoryboardTooLong" | "readinessProviderUnverified" | "storyboardUnsupported" | "readinessDetailsUnavailable";
export declare function generationReadinessRows(value: PlanInspection['readiness'] | undefined): {
    key: "verified" | "local" | "filled";
    state: "complete" | "incomplete" | "ready" | "blocked" | "verified" | "unverified" | "planUnchecked";
    reasons: ("readinessProviderRequired" | "readinessRoleRequired" | "readinessDialogueRequired" | "readinessCredentialMissing" | "readinessProviderChanged" | "readinessProviderUnavailable" | "readinessModelUnsupported" | "readinessSpecUnsupported" | "readinessDurationUnsupported" | "readinessRolesUnsupported" | "readinessReferencesUnsupported" | "readinessShotRoleUnavailable" | "readinessVoiceUnsupported" | "readinessReferenceUnavailable" | "readinessShotDurationRequired" | "readinessStoryboardTooLong" | "readinessProviderUnverified" | "storyboardUnsupported" | "readinessDetailsUnavailable")[];
}[];
/** Display projection of the fixed optional read field; it never grants access or generation. */
export declare function generationEnvironmentView(value: unknown): {
    localState: "ready" | "blocked" | "unknown";
    providerVerification: "UNKNOWN" | "NOT_RUN";
    rows: {
        key: "roles" | "provider" | "credential" | "ffmpeg";
        state: "ready" | "blocked" | "unknown";
        reason: "environmentProviderUnavailable" | "environmentCredentialUnknown" | "environmentRoleRequired" | "environmentRoleIncomplete" | "environmentRoleUnavailable" | "environmentPolicyUnavailable" | "environmentCatalogUnavailable" | "environmentCatalogExpired" | "environmentCatalogUntrusted" | "environmentClockSkew" | "environmentFFmpegUnavailable" | "readinessProviderRequired" | "readinessCredentialMissing" | "readinessProviderUnavailable" | undefined;
        counts: {
            ready: number;
            total: number;
        } | undefined;
    }[];
};
export type GenerationEnvironmentView = ReturnType<typeof generationEnvironmentView>;
export declare function GenerationEnvironmentReadiness({ ownerEpoch, read, enabled, openSection, t }: {
    ownerEpoch?: string | undefined;
    read?: GenerationInjected['readGenerationReadiness'] | undefined;
    enabled: boolean;
    openSection: SettingsSectionOwnerProps['openSection'];
    t: Props['t'];
}): import("react").JSX.Element;
/** A saved preference and the effective account capacity are separate facts. */
export declare function GenerationConcurrencyPreferences({ view, ownerEpoch, read, save, enabled, t }: {
    view?: GenerationConcurrencyView | undefined;
    ownerEpoch?: string | undefined;
    read?: GenerationInjected['readGenerationConcurrency'] | undefined;
    save?: GenerationInjected['saveGenerationConcurrency'];
    enabled?: boolean | undefined;
    t: Props['t'];
}): import("react").JSX.Element;
/** Global settings expose preferences; each video's plan remains on its own card. */
export type GenerationPlanLocationInjected = Pick<GenerationInjected, 'activate' | 'deactivate' | 'readGenerationReadiness' | 'readGenerationConcurrency' | 'saveGenerationConcurrency'> & {
    hooks: Pick<GenerationInjected['hooks'], 'videoSettings'>;
};
export declare function GenerationPlanLocation(props: PropsRuntime<'settings.characters.plan'> & PropsLocale<'settings.video'> & InjectFace<GenerationPlanLocationInjected>): import("react").JSX.Element;
/** Explicit plan inspection produces an illustration, never a generation submission. */
export declare function GenerationSettings(props: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=GenerationSettings.d.ts.map