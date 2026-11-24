/** Source-only evaluator for generated Remote and Host invocation artifacts. */

import { readFileSync } from 'node:fs'
import ts from 'typescript'

/**
 * Load generated JavaScript with the current protocol factory, not built workspace libraries.
 * @param source - generated JavaScript containing only Zod and pure Remote-info imports.
 * @param sources - source-owned modules to transpile and bind by package specifier.
 * @returns the evaluated generated module.
 */
export async function executableRemoteModule<Module>(
  source: string,
  sources: Readonly<Record<string, string>> = {},
): Promise<Module> {
  const zodImport = `from ${JSON.stringify(import.meta.resolve('zod'))}`
  const factory = ts.transpileModule(
    readFileSync(new URL('../../protocol/src/remote-info.ts', import.meta.url), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } },
  ).outputText
  const factoryUrl = `data:text/javascript,${encodeURIComponent(factory)}`
  let executable = source
    .replace(/from (['"])zod\1/g, zodImport)
    .replace(/from (['"])@deepseek-ai\/dsh-typert-protocol\/remote-info\1/g, `from ${JSON.stringify(factoryUrl)}`)
  for (const [specifier, contents] of Object.entries(sources)) {
    const module = ts.transpileModule(contents, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    }).outputText.replace(/from (['"])zod\1/g, zodImport)
    const url = `data:text/javascript,${encodeURIComponent(module)}`
    executable = executable.replaceAll(`from '${specifier}'`, `from ${JSON.stringify(url)}`)
  }
  return await import(`data:text/javascript,${encodeURIComponent(executable)}`) as Module
}
