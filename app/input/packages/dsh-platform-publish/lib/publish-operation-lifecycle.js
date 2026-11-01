import { AsyncLocalStorage } from "node:async_hooks";

function cancelled() {
  return Object.assign(new Error("平台操作已取消或发布器正在卸载"), {
    code: "PLATFORM_PUBLISH_CANCELLED",
    // Never turn cancellation into proof that an external write did not occur.
    outcome: "UNCERTAIN",
  });
}

/** Own accepted publisher calls until their receipts and cleanup have settled. */
export function createPublishOperationLifecycle() {
  const scope = new AsyncLocalStorage();
  const stop = new AbortController();
  const pending = new Set();
  let closing;

  function check() {
    if (stop.signal.aborted || scope.getStore()?.signal.aborted) throw cancelled();
  }

  async function checkActive(platform) {
    check();
    await scope.getStore()?.assertActivePlan?.(platform);
    check();
  }

  function run(signal, operation, assertActivePlan) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      return Promise.reject(new TypeError("publisher signal must be an AbortSignal"));
    }
    if (assertActivePlan !== undefined && typeof assertActivePlan !== "function") {
      return Promise.reject(new TypeError("publisher assertActivePlan must be a function"));
    }
    if (stop.signal.aborted || signal?.aborted) return Promise.reject(cancelled());
    const combined = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal;
    const task = scope.run({ signal: combined, assertActivePlan }, async () => {
      await checkActive();
      const result = await operation();
      // Persist the real operation result first; cancellation must not erase receipts.
      check();
      return result;
    });
    pending.add(task);
    task.then(() => pending.delete(task), () => pending.delete(task));
    return task;
  }

  function bindAdapter(adapter) {
    if (adapter == null || typeof adapter !== "object") return adapter;
    return Object.fromEntries(Object.entries(adapter).map(([name, value]) => [name,
      typeof value !== "function" || name === "close" ? value : async function (input, ...args) {
        const active=()=>checkActive(input?.platform);
        await active();
        const signal = scope.getStore()?.signal;
        // Admitted adapter work is awaited, never raced away. Existing drivers
        // may finish their bounded transaction; no subsequent operation starts.
        let request = input;
        if (input && typeof input === "object") {
          request = { ...input, signal };
          // Drivers recheck after awaited UI guards and at transport dispatch.
          if (["submit", "upload", "completeBoundCompose"].includes(name)) request.assertActive = active;
          if (name === "completeBoundCompose" || typeof input.beforeBoundComposeMutation === "function") {
            request.beforeBoundComposeMutation = async (...mutationArgs) => {
              await active();
              const result = await input.beforeBoundComposeMutation?.(...mutationArgs);
              await active();
              return result;
            };
          }
        }
        return value.call(adapter, request, ...args);
      },
    ]));
  }

  function close() {
    if (!closing) {
      stop.abort(cancelled());
      closing = Promise.allSettled([...pending]).then(() => {});
    }
    return closing;
  }

  return Object.freeze({ run, check, checkActive, bindAdapter, close });
}
