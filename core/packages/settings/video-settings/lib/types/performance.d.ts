export declare const validVideoTrace: (value: unknown) => value is string;
/** Fixed phase names and numeric observations only; no input text, identity or paths. */
export declare function recordPerformance(phase: string, elapsedMs?: number, count?: number): void;
export declare function videoCorrelationId(): string | undefined;
export declare function profileVideoRequest<T>(operation: string, run: () => Promise<T>, correlationId?: string): Promise<T>;
//# sourceMappingURL=performance.d.ts.map