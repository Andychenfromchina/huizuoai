import { copyFile, mkdir } from 'node:fs/promises'
import { defineConfig } from 'tsdown'

// tsc emits TypeScript; preserve these authored JavaScript modules and declarations before bundling.
export default defineConfig({
  hooks: {
    'build:before': async () => {
      await mkdir(new URL('./lib/types/', import.meta.url), { recursive: true })
      for (const name of ['editing', 'selection-plan-contract', 'tool-schema']) {
        for (const extension of ['.js', '.d.ts']) {
          await copyFile(new URL(`./src/${name}${extension}`, import.meta.url), new URL(`./lib/types/${name}${extension}`, import.meta.url))
        }
      }
    },
  },
})
