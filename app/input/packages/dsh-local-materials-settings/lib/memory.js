import {
  LOCAL_MATERIALS_CONTEXT, createLocalMaterialsMemoryTool, localMaterialsContextText,
} from '@baishang-ai/dsh-ui-copy/local-materials';

export const name = 'baishang-local-materials-memory';
export const inject = ['baishangLocalMaterials', 'systemPrompt', 'tools'];
// No Config or Client registration: this preset consumes the Host-owned source.
export function apply(ctx) {
  const source = ctx.baishangLocalMaterials;
  ctx.systemPrompt.context({
    name: LOCAL_MATERIALS_CONTEXT, order: 40,
    text: () => localMaterialsContextText(source),
  });
  ctx.tools.register(createLocalMaterialsMemoryTool(source));
}
