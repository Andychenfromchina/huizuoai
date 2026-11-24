import z from '@deepseek-ai/schemastery';
import {
  LOCAL_MATERIALS_NAMESPACE, DEFAULT_LOCAL_MATERIALS_ROOT,
  normalizeLocalMaterialsRoot,
} from '@baishang-ai/dsh-ui-copy/local-materials';
import { inspectLocalMaterialsRoot } from './availability.js';

export const name = 'baishang-local-materials-settings';
// RC2 forms address a Loader entry and its volatile Config field.
export const SETTINGS_ENTRY = 'baishang-local-materials-settings';
export const SETTINGS_FIELD = 'defaultRoot';
export const Config = z.object({
  memoryOnly: z.const(false).default(false),
  defaultRoot: z.string().max(4096)
    .pattern(/^(?![\s\S]*[\u0000-\u001f\u007f])(?![\s\S]*\s$)\/(?!(?:\.{1,2})(?:\/|$))[^/]+(?:\/(?!(?:\.{1,2})(?:\/|$))[^/]+)*$/u)
    .default(DEFAULT_LOCAL_MATERIALS_ROOT).volatile(),
});

// Cordis initial/update config and SettingsForms use the standard-schema entry.
// Schemastery's shared default treats null as absent; this setting only defaults
// on omission. Keep the original schema and its volatile/reflection metadata.
const standard = Config['~standard'];
Object.defineProperty(Config, '~standard', { value: {
  ...standard,
  validate(input) {
    if (input && Object.hasOwn(input, 'defaultRoot') && input.defaultRoot === null)
      return { issues: [{ message: '本地素材目录不能为空；省略时才使用 Downloads。', path: ['defaultRoot'] }] };
    return standard.validate(input);
  },
} });

export function apply(ctx, config) {
  let revision = 0;
  let closed = false;
  ctx.effect(() => () => { closed = true; revision++; });
  // The dependency helpers expose the established root DTO without retaining a stale value.
  ctx.provide('baishangLocalMaterials', Object.freeze({
    get: namespace => namespace === LOCAL_MATERIALS_NAMESPACE && !closed
      ? { root: normalizeLocalMaterialsRoot(config.defaultRoot.get()) } : undefined,
    async inspect(namespace, signal) {
      if (namespace !== LOCAL_MATERIALS_NAMESPACE || closed) return undefined;
      const captured = revision;
      const root = normalizeLocalMaterialsRoot(config.defaultRoot.get());
      const report = await inspectLocalMaterialsRoot(root, signal);
      if (closed || revision !== captured || config.defaultRoot.get() !== root) {
        return { root, status: 'CHANGED', check: 'METADATA_AND_ACCESS_ONLY', writeVerified: false };
      }
      return report;
    },
  }));
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
  ctx.on('loader/volatile-update', () => { revision++; ctx.emit('system-prompt/change'); });
}
