/** Execute one nested Host tool through the current Core batch API without losing its parent authority. */
function jsonOutput(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error('HOST_NESTED_RESULT_INVALID')
    return value
  }
  if (typeof value !== 'object') throw new Error('HOST_NESTED_RESULT_INVALID')
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error('HOST_NESTED_RESULT_INVALID')
    return value.map(jsonOutput)
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error('HOST_NESTED_RESULT_INVALID')
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key))) {
    throw new Error('HOST_NESTED_RESULT_INVALID')
  }
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, jsonOutput(item)]))
}

export async function executeNestedTool(ctx, { name, arguments: args, callId, rootCallId, agent, signal, parent, toolSet }) {
  const result = await ctx.tools.execute({
    name, arguments: args, callId,
    calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
    agent, signal,
    ...rootCallId === undefined ? {} : { rootCallId },
    ...parent === undefined ? {} : { parent },
    ...toolSet === undefined ? {} : { toolSet },
  })
  if (result.results.length !== 1) {
    const error = new Error('HOST_NESTED_RESULT_INVALID')
    error.code = 'HOST_NESTED_RESULT_INVALID'
    throw error
  }
  const settled = result.results[0].result
  if (settled.isError) return settled
  return { ...settled, value: jsonOutput(settled.value) }
}
