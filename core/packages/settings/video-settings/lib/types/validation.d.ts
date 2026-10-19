import type { VideoSettingsError, VideoSettingsRequest } from './types.ts';
export declare class RequestValidationError extends Error {
    readonly field: string;
    readonly expected: string;
    readonly hint: string;
    readonly code = "INVALID_REQUEST";
    constructor(field: string, expected: string, hint?: string);
}
export declare function invalidField(field: string, expected: string): never;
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
export declare function safeError(error: unknown, allowValidation?: boolean): VideoSettingsError & {
    diagnostics?: IngestDiagnostics;
};
export declare const errorMessages: Record<string, string>;
export {};
//# sourceMappingURL=validation.d.ts.map