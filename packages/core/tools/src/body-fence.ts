/** Per-execution cancellation and owner-fence state shared by the registry and its pipelines. @module */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ToolExecution, ToolRunContext } from './contracts.ts'

/** Internal service-to-pipeline capability; deliberately absent from the package barrel. */
export const toolBodyFenceRuntime = Symbol('dsh.tools.body-fence-runtime')

interface ToolBodyFence {
  readonly check: (execution: Readonly<ToolExecution>) => unknown
  checking: boolean
  failed: boolean
}

/** Caller cancellation and dispatch state kept outside the around-wrapper view. */
export interface ToolCancellationState {
  readonly callerSignal: AbortSignal
  bodyInvoked: boolean
  fenceRegistrationOpen: boolean
  settled: boolean
  bodyFence?: ToolBodyFence
}

/** One registry-owned execution scope; independent pipelines cannot confuse its execution identities. */
export class ToolBodyFenceRuntime {
  private readonly states = new WeakMap<ToolRunContext, ToolCancellationState>()
  private readonly executionScope = new AsyncLocalStorage<ToolRunContext>()

  /**
   * Create the private state for one registry-minted execution.
   * @param exec - original execution retained outside wrapper reach.
   * @param callerSignal - cancellation supplied by the actual caller.
   */
  create(exec: ToolRunContext, callerSignal: AbortSignal): void {
    this.states.set(exec, { callerSignal, bodyInvoked: false, fenceRegistrationOpen: true, settled: false })
  }

  /**
   * Read the exact execution's state; scheduler-created executions always have one.
   * @param exec - original execution to look up.
   * @returns the live state belonging to this execution.
   */
  state(exec: ToolRunContext): ToolCancellationState {
    const state = this.states.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    return state
  }

  /**
   * Keep the original execution available only during its real pre-execute waterfall.
   * @param exec - execution whose policy is being evaluated.
   * @param operation - complete pre-execute waterfall.
   * @returns the waterfall decision after fence registration closes.
   */
  async preExecute<T>(exec: ToolRunContext, operation: () => Promise<T>): Promise<T> {
    const state = this.state(exec)
    try {
      return await this.executionScope.run(exec, operation)
    } finally {
      state.fenceRegistrationOpen = false
    }
  }

  /**
   * Bind one synchronous, deny-only fence to the current pre-execute call.
   * @param check - owner check receiving only the original execution.
   */
  bind(check: (execution: Readonly<ToolExecution>) => undefined): void {
    const exec = this.executionScope.getStore()
    const state = exec === undefined ? undefined : this.states.get(exec)
    if (exec === undefined || state === undefined) throw new Error('TOOL_BODY_FENCE_EXECUTION_REQUIRED')
    if (!state.fenceRegistrationOpen || state.settled || state.bodyInvoked || state.bodyFence !== undefined) {
      if (state.bodyFence !== undefined) state.bodyFence.failed = true
      throw new Error('TOOL_BODY_FENCE_BINDING_INVALID')
    }
    state.bodyFence = { check, checking: false, failed: false }
    this.assert(exec)
  }

  /**
   * Recheck the immutable execution association after every callback, including reentry.
   * @param exec - original execution about to enter or invoke its body.
   */
  assert(exec: ToolRunContext): void {
    const state = this.state(exec)
    const fence = state.bodyFence
    if (fence === undefined) return
    if (fence.failed || fence.checking || state.settled || state.bodyInvoked) {
      fence.failed = true
      throw new Error('TOOL_BODY_FENCE_INVALID')
    }
    fence.checking = true
    try {
      const result = this.executionScope.run(exec, () => fence.check(exec))
      if (result !== undefined) {
        fence.failed = true
        void Promise.resolve(result).catch(() => {})
        throw new Error('TOOL_BODY_FENCE_MUST_BE_SYNCHRONOUS')
      }
      if (!this.fenceStillBound(exec, state, fence)) throw new Error('TOOL_BODY_FENCE_INVALID')
    } catch (error: unknown) {
      fence.failed = true
      throw error
    } finally {
      fence.checking = false
    }
  }

  private fenceStillBound(exec: ToolRunContext, state: ToolCancellationState, fence: ToolBodyFence): boolean {
    return this.states.get(exec) === state && state.bodyFence === fence && !fence.failed && !state.settled && !state.bodyInvoked
  }

  /**
   * Close registration and make later checks fail after the execution settles.
   * @param exec - execution whose final result is being published.
   */
  settle(exec: ToolRunContext): void {
    const state = this.states.get(exec)
    if (state !== undefined) {
      state.settled = true
      state.fenceRegistrationOpen = false
    }
  }
}
