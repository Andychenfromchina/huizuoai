import { valueMap } from '@deepseek-ai/cosmokit'

// eslint-disable-next-line no-new-func
const originalEvaluate = new Function('ctx', 'expr', `
  with (ctx) {
    return eval(expr)
  }
`)

const expressionHost = globalThis
const expressionAdmissionKey = Symbol.for('@deepseek-ai/cordis-plugin-loader.expression-admission')
const intrinsicEval = eval
// eslint-disable-next-line no-new-func
const admittedEvaluate = new Function('ctx', 'expr', 'eval', `
  with (ctx) {
    return eval(expr)
  }
`)

/** A synchronous expression check: return undefined to approve, or throw to reject. */
export type ExpressionAdmission = (expression: string) => void

/**
 * Install expression admission once in this realm, before loading entries.
 * There is no replacement or disposer; another realm needs its own installation.
 * @param assertExpression - synchronous check returning undefined on approval.
 */
export function installExpressionAdmission(assertExpression: ExpressionAdmission): void {
  if (Object.getOwnPropertyDescriptor(expressionHost, expressionAdmissionKey)) {
    throw new Error('Expression admission is already installed.')
  }
  if (typeof assertExpression !== 'function') {
    throw new TypeError('Expression admission requires a synchronous function.')
  }
  Object.defineProperty(expressionHost, expressionAdmissionKey, {
    // One shared closure also pins its captured eval across duplicate module URLs.
    value: function (this: unknown, ctx: object, expr: string) {
      if (typeof expr !== 'string') throw new TypeError('Expression must be a primitive string.')
      if (assertExpression(expr) !== undefined) {
        throw new TypeError('Expression admission must return undefined synchronously.')
      }
      const scope = new Proxy(ctx, {
        has: (target, key) => key === 'expr' || key === 'eval' ? false : Reflect.has(target, key),
        get: (target, key) => Reflect.get(target, key, target),
      })
      return Reflect.apply(admittedEvaluate, this, [scope, expr, intrinsicEval])
    },
  })
}

/**
 * Evaluate against a loader context, applying installed admission before scope access.
 * Without admission, preserve upstream behavior, including non-string eval inputs.
 * @param ctx - loader scope; admission does not sandbox its accessors or methods.
 * @param expr - source text, required to be a primitive string when admission is installed.
 * @returns The expression's unrestricted JavaScript result.
 */
export function evaluate(this: unknown, ctx: object, expr: string): any {
  const installed = Object.getOwnPropertyDescriptor(expressionHost, expressionAdmissionKey)
  if (!installed) return Reflect.apply(originalEvaluate, this, arguments)
  if (typeof installed.value !== 'function' || installed.writable || installed.configurable) {
    throw new TypeError('Invalid expression admission installation.')
  }
  return Reflect.apply(installed.value, this, [ctx, expr])
}

/** Recursively replace YAML `!!js` expression nodes with evaluated values. */
export function interpolate(ctx: object, value: any) {
  if (isJsExpr(value)) {
    return evaluate(ctx, value.__jsExpr)
  } else if (!value || typeof value !== 'object') {
    return value
  } else if (Array.isArray(value)) {
    return value.map(item => interpolate(ctx, item))
  } else {
    return valueMap(value, item => interpolate(ctx, item))
  }
}

/** Return true when a value is a serialized loader JavaScript expression. */
export function isJsExpr(value: any): value is JsExpr {
  return value instanceof Object && '__jsExpr' in value
}

/** Serialized JavaScript expression produced by the include YAML tag. */
export interface JsExpr {
  __jsExpr: string
}
