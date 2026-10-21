/** A synchronous expression check: return undefined to approve, or throw to reject. */
export type ExpressionAdmission = (expression: string) => void;
/**
 * Install expression admission once in this realm, before loading entries.
 * There is no replacement or disposer; another realm needs its own installation.
 * @param assertExpression - synchronous check returning undefined on approval.
 */
export declare function installExpressionAdmission(assertExpression: ExpressionAdmission): void;
/**
 * Evaluate against a loader context, applying installed admission before scope access.
 * Without admission, preserve upstream behavior, including non-string eval inputs.
 * @param ctx - loader scope; admission does not sandbox its accessors or methods.
 * @param expr - source text, required to be a primitive string when admission is installed.
 * @returns The expression's unrestricted JavaScript result.
 */
export declare function evaluate(this: unknown, ctx: object, expr: string): any;
/** Recursively replace YAML `!!js` expression nodes with evaluated values. */
export declare function interpolate(ctx: object, value: any): any;
/** Return true when a value is a serialized loader JavaScript expression. */
export declare function isJsExpr(value: any): value is JsExpr;
/** Serialized JavaScript expression produced by the include YAML tag. */
export interface JsExpr {
    __jsExpr: string;
}
//# sourceMappingURL=utils.d.ts.map