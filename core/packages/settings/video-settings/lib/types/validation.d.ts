import type { VideoSettingsError, VideoSettingsRequest } from './types.ts';
export declare class RequestValidationError extends Error {
    readonly field: string;
    readonly expected: string;
    readonly hint: string;
    readonly code = "INVALID_REQUEST";
    received_type?: VideoSettingsError['received_type'];
    constructor(field: string, expected: string, hint?: string);
}
export declare function invalidField(field: string, expected: string, ...received: unknown[]): never;
/** Same 4096 Unicode-scalar/LF contract as the worker; no raw value is returned. */
export declare function validateContentText(value: unknown, field: string, nonempty?: boolean): void;
export declare const requestActions: string[];
export declare function validationField(action: unknown, field: string): string;
export declare function validateRequest(request: VideoSettingsRequest, tool?: {
    name: string;
    args: unknown;
}): void;
type IngestDiagnostics = {
    failureField?: string;
    clockFacts?: Record<string, string | number | null>;
    resourceFacts?: Record<string, number>;
};
export declare function safeValidationContext(error: unknown): Partial<VideoSettingsError>;
export declare function safeError(error: unknown, allowValidation?: boolean): VideoSettingsError & {
    diagnostics?: IngestDiagnostics;
};
export declare const errorMessages: Record<string, string>;
export {};
//# sourceMappingURL=validation.d.ts.map