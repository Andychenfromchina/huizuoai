import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

// The dist half ships one bundled declaration beside its bundle. The package builder emits no
// declaration for the JavaScript entry, so this builds it from the prepared lib/types types with the
// repository's own rolldown and rolldown-plugin-dts. Nothing is installed and no product tsconfig
// is changed; the map sources stay inside the package as lib/types/*.
const packageRoot = resolve(import.meta.dirname, '..')
const repository = resolve(packageRoot, '../../..')
const out = resolve(packageRoot, 'dist')
const rolldownEntry = resolve(repository, 'node_modules/.pnpm/rolldown@1.1.1/node_modules/rolldown/dist/index.mjs')
const dtsEntry = resolve(repository, 'node_modules/.pnpm/rolldown-plugin-dts@0.25.2_oxc-resolver@11.20.0_rolldown@1.1.1_typescript@6.0.3/node_modules/rolldown-plugin-dts/dist/index.mjs')

const { rolldown } = await import(pathToFileURL(rolldownEntry).href)
const { dts } = await import(pathToFileURL(dtsEntry).href)
const build = await rolldown({
  cwd: packageRoot,
  input: 'lib/types/index.d.ts',
  platform: 'node',
  external: id => !id.startsWith('.') && !id.startsWith('/'),
  plugins: [dts({ cwd: packageRoot, dtsInput: true, emitDtsOnly: true, sourcemap: true })],
})
try {
  await build.write({
    dir: out,
    format: 'es',
    sourcemap: true,
    entryFileNames: '[name].mts',
    sourcemapPathTransform: source => {
      const marker = '/lib/types/'
      const index = source.lastIndexOf(marker)
      return index >= 0 ? source.slice(index + 1) : source
    },
  })
} finally {
  await build.close()
}
