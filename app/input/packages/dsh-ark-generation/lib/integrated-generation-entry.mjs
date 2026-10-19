import { name, inject, applyWithGenerationEntry } from './index.js';
export { name, inject };

// Provided by the existing Host bootstrap. Functions/capabilities never come
// from plugin JSON, a renderer payload, or a model tool argument.
export function apply(ctx,config) {
  return applyWithGenerationEntry(ctx,config,ctx.get('seedanceGenerationHost')??null);
}
