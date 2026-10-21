/** Startup-only observations of configured plugin imports, separate from display metadata. */

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isAbsolute } from 'node:path'
import type { Entry, EntryTree } from '@deepseek-ai/cordis-plugin-loader'
import { observePluginResolutions, type PluginPackages } from './profile-resolution/service.ts'

/** Activation states captured by the existing startup audit without re-evaluating expressions. */
export type StartupPluginActivation = 'disabled' | 'active' | 'pending' | 'failed'

interface ImportObservation {
  parentURL: string | undefined
  specifier: string
  importState: 'pending' | 'returned' | 'failed'
  urls: Set<string>
}

function diagnosticSpecifier(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (isAbsolute(value)) return value.split(/[?#]/u)[0]
  try {
    const url = new URL(value)
    if (url.protocol !== 'file:' && url.protocol !== 'node:') return `${url.protocol}[redacted]`
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.href
  } catch (error) {
    // Bare packages and relative paths are not URLs; omit possible import query parameters.
    void error
    return value.split(/[?#]/u)[0]
  }
}

function key(specifier: string, parentURL: string | undefined): string {
  return JSON.stringify([specifier, parentURL])
}

/** Observations live only until the initial Loader tree settles; subsequent HMR is not captured. */
export class StartupPluginTrace {
  private readonly imports = new Map<EntryTree, Map<string, ImportObservation[]>>()
  private readonly pending = new Map<string, Set<ImportObservation>>()
  private readonly stop: () => void
  private readonly files = new Map<string, object>()
  private closed = false

  constructor(packages: PluginPackages | undefined) {
    this.stop = packages === undefined ? () => {} : observePluginResolutions(packages, (specifier, parentURL, url) => {
      for (const observation of this.pending.get(key(specifier, parentURL)) ?? []) observation.urls.add(url)
    })
  }

  /**
   * Observe a real Include import without changing its value or rejection.
   * @param tree - the importing Include tree.
   * @param name - its configured plugin name.
   * @param specifier - exact specifier supplied to Node.
   * @param parentURL - exact parent supplied to Node, if the native Loader is available.
   * @param run - original Include import operation.
   * @returns the original imported module.
   */
  async import(tree: EntryTree, name: string, specifier: string, parentURL: string | undefined, run: () => unknown): Promise<unknown> {
    if (this.closed) return await run()
    const observation: ImportObservation = { parentURL, specifier, importState: 'pending', urls: new Set() }
    let names = this.imports.get(tree)
    if (names === undefined) this.imports.set(tree, names = new Map<string, ImportObservation[]>())
    const attempts = names.get(name) ?? []
    attempts.push(observation)
    names.set(name, attempts)
    const requestKey = key(specifier, parentURL)
    const active = this.pending.get(requestKey) ?? new Set()
    active.add(observation)
    this.pending.set(requestKey, active)
    try {
      const value = await run()
      observation.importState = 'returned'
      return value
    } catch (error) {
      observation.importState = 'failed'
      throw error
    } finally {
      active.delete(observation)
      if (active.size === 0) this.pending.delete(requestKey)
    }
  }

  private file(url: string): object {
    const cached = this.files.get(url)
    if (cached !== undefined) return cached
    let result: object
    const reportedUrl = diagnosticSpecifier(url)
    try {
      if (new URL(url).protocol !== 'file:') result = { url: reportedUrl, fileState: 'non-file' }
      else {
        const path = realpathSync(fileURLToPath(url))
        const bytes = readFileSync(path)
        result = { url: reportedUrl, path, fileState: 'read', bytes: bytes.length, fileSha256AtAudit: createHash('sha256').update(bytes).digest('hex') }
      }
    } catch (error) {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'UNAVAILABLE'
      result = { url: reportedUrl, fileState: 'unavailable', code }
    }
    this.files.set(url, result)
    return result
  }

  /**
   * Write configured-entry observations after Loader settlement, including failed and disabled entries.
   * @param entries - activation results from the existing audit, retaining full nested ids.
   * @param write - existing process diagnostic output sink.
   * @returns complete when every write returned; unavailable after a sink failure, without retrying that sink.
   */
  report(entries: ReadonlyMap<Entry, StartupPluginActivation>, write: (line: string) => void): 'complete' | 'unavailable' {
    this.close()
    for (const [entry, activation] of entries) {
      // Builtins have no independently resolved plugin file.
      if (entry.options.name.startsWith('cordis:')) continue
      const observations = this.imports.get(entry.parent.tree)?.get(entry.options.name) ?? []
      const line = JSON.stringify({
        event: 'dsh:startup-plugin', id: entry.id, specifier: diagnosticSpecifier(entry.options.name), activation,
        imports: observations.map(observation => ({
          parentURL: diagnosticSpecifier(observation.parentURL), specifier: diagnosticSpecifier(observation.specifier),
          importState: observation.importState,
          resolution: observation.urls.size === 0 ? 'unobserved' : observation.urls.size === 1 ? 'observed' : 'ambiguous',
          modules: [...observation.urls].sort().map(url => this.file(url)),
        })),
        ...observations.length === 0 ? { importState: activation === 'disabled' ? 'not-attempted' : 'unobserved' } : {},
      }) + '\n'
      try {
        write(line)
      } catch (error) {
        // A diagnostic sink cannot change startup or replace its original failure. Do not log back into it.
        void error
        return 'unavailable'
      }
    }
    return 'complete'
  }

  /** End observation even when preparation or boot fails before the startup audit. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.stop()
    this.pending.clear()
  }
}
