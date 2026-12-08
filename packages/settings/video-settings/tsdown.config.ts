import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { clientBundle } from '../../client/tsdown.client.ts'

// The Host entry and its dist companion are built in parallel, and both read the prepared
// `lib/types` helpers this hook writes. A plain copy can be observed half written, so every write
// here lands through a temporary file and one rename: a reader sees the old or the new file, never
// a truncated one.
const atomicCopy = async (from: URL, to: URL): Promise<void> => {
  const temporary = new URL(to.href + '.' + process.pid + '.tmp')
  await copyFile(from, temporary)
  await rename(temporary, to)
}
const atomicWrite = async (to: URL, contents: string): Promise<void> => {
  const temporary = new URL(to.href + '.' + process.pid + '.tmp')
  await writeFile(temporary, contents)
  await rename(temporary, to)
}

// Preserve the authored JavaScript helpers before building the Host entry.
export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  hostPhase: true,
  distCompanion: true,
  lib: {
    hooks: {
      'build:before': async () => {
        await mkdir(new URL('./lib/types/', import.meta.url), { recursive: true })
        const titleModule = new URL('./lib/types/wechat-short-title.js', import.meta.url)
        const titleMap = JSON.parse(await readFile(new URL(titleModule.href + '.map'), 'utf8'))
        titleMap.sources = ['../../../../../core/packages/settings/video-settings/src/wechat-short-title.ts']
        for (const pkg of ['dsh-platform-publish', 'dsh-ark-generation']) {
          const target = new URL(`../../../app/input/packages/${pkg}/lib/wechat-short-title.js`, import.meta.url)
          await atomicCopy(titleModule, target)
          await atomicWrite(new URL(target.href + '.map'), JSON.stringify(titleMap))
        }
        // The package also ships its source helpers under core/, beside the app resource tree.
        const spelling = new URL('../../../app/input/packages/dsh-delivery-results/lib/simplified-display.js', import.meta.url)
        for (const path of ['src/authored-word-spelling.js', 'lib/types/authored-word-spelling.js']) {
          await atomicCopy(spelling, new URL(path, import.meta.url))
        }
        for (const name of ['authored-cue-revision', 'authored-cue-timeline', 'editing', 'selection-plan-contract', 'tool-schema']) {
          for (const extension of ['.js', '.d.ts']) {
            await atomicCopy(new URL(`./src/${name}${extension}`, import.meta.url), new URL(`./lib/types/${name}${extension}`, import.meta.url))
          }
        }
        // The dist half ships a bundled declaration beside its bundle; the builder emits none for the
        // JavaScript entry, so the package builds it here from the prepared lib/types types.
        await import('./scripts/build-dist-dts.mjs')
      },
    },
  },
})
