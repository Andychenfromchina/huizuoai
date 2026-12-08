import { fileURLToPath } from 'node:url'
import { loadConfigFromFile } from 'vite'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('projects the product name into the emitted Web manifest', async () => {
  vi.stubEnv('DSH_CLIENT_TITLE', '汇作AI')
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.ts', import.meta.url)))
  if (!loaded) throw new Error('Expected the Web build configuration')
  const plugin = (loaded.config.plugins ?? []).flat().find(entry => entry && typeof entry === 'object'
    && 'name' in entry && entry.name === 'dsh-client-manifest-identity')
  if (!plugin || typeof plugin !== 'object' || !('generateBundle' in plugin) || typeof plugin.generateBundle !== 'function') throw new Error('Expected the manifest projection')
  const emitted: { type: string; fileName: string; source: string }[] = []
  await plugin.generateBundle.call(
    { emitFile: (asset: { type: string; fileName: string; source: string }) => { emitted.push(asset) } } as never,
    {} as never,
    {} as never,
    true,
  )
  expect(emitted).toHaveLength(1)
  expect(JSON.parse(emitted[0]!.source)).toMatchObject({ name: '汇作AI', short_name: '汇作AI' })
})

it('projects the product name into the document title and Apple install metadata', async () => {
  vi.stubEnv('DSH_CLIENT_TITLE', '汇作AI')
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.ts', import.meta.url)))
  if (!loaded) throw new Error('Expected the Web build configuration')
  const plugin = (loaded.config.plugins ?? []).flat().find(entry => entry && typeof entry === 'object'
    && 'name' in entry && entry.name === 'dsh-client-document-title')
  if (!plugin || typeof plugin !== 'object' || !('transformIndexHtml' in plugin) || typeof plugin.transformIndexHtml !== 'function') throw new Error('Expected the document projection')
  const html = await plugin.transformIndexHtml.call({} as never, '<meta name="apple-mobile-web-app-title" content="DSH" /><title>DSH Local Build</title>', {} as never)
  expect(html).toBe('<meta name="apple-mobile-web-app-title" content="汇作AI" /><title>汇作AI</title>')
})
