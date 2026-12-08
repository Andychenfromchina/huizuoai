/** Establish the product's private data paths before other main-process modules initialize. */
import { lstatSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { app } from 'electron'

const acceptanceFlag = '--baishang-local-acceptance'
const acceptanceArguments = process.argv.filter(argument => argument === acceptanceFlag || argument.startsWith(`${acceptanceFlag}=`))
if (acceptanceArguments.length > 1 || acceptanceArguments.some(argument => argument !== `${acceptanceFlag}=strict-local`)) {
  throw new Error('desktop data root: local acceptance requires exactly --baishang-local-acceptance=strict-local')
}
export const strictLocalAcceptance: boolean = acceptanceArguments.length === 1

if (app.isReady()) throw new Error('desktop data root: initialization must precede ready')

const appData = app.getPath('appData')
if (!isAbsolute(appData) || normalize(appData) !== appData) {
  throw new Error('desktop data root: native appData must be an absolute normalized path')
}
const uid = process.getuid?.()

/** Create only missing directories, rejecting aliases and existing unsafe private directories. */
function ensureDirectory(path: string, privateDirectory = false): void {
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) {
    try { mkdirSync(path, { mode: 0o700 }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`desktop data root: directory must not be a link or other file: ${path}`)
  }
  if (privateDirectory && (stat.uid !== uid || (stat.mode & 0o7777) !== 0o700)) {
    throw new Error(`desktop data root: private directory must belong to the current uid with mode 0700: ${path}`)
  }
}

// Workspace launches keep the Electron user-data directory selected by the development launcher.
if (app.isPackaged || strictLocalAcceptance) {
  if (uid === undefined) throw new Error('desktop data root: current uid is unavailable')
  // Check every existing ancestor without resolving through a symlink first.
  const ancestors: string[] = []
  for (let path = appData; ; path = dirname(path)) {
    ancestors.unshift(path)
    if (dirname(path) === path) break
  }
  for (const path of ancestors) ensureDirectory(path)
  const brandRoot = join(appData, 'BaishangAI')
  ensureDirectory(brandRoot)
  const productRoot = join(brandRoot, 'official-electron')
  ensureDirectory(productRoot)
  const userData = join(productRoot, strictLocalAcceptance ? 'local-acceptance-v1' : 'profile-v1')
  ensureDirectory(userData, true)
  const sessionData = join(userData, 'session-data')
  const logs = join(userData, 'logs')
  const crashDumps = join(userData, 'crash-dumps')
  for (const path of [sessionData, logs, crashDumps]) ensureDirectory(path, true)

  if (strictLocalAcceptance) {
    // Validate each physical parent before main can mkdir or take the profile lock.
    const dataRoot = join(userData, 'baishang-electron-v1')
    const harness = join(dataRoot, 'harness')
    const profiles = join(harness, 'profiles')
    for (const path of [dataRoot, harness, join(dataRoot, 'workspace'), profiles, join(profiles, 'desktop')]) {
      ensureDirectory(path, true)
    }
  }

  app.setPath('userData', userData)
  app.setPath('sessionData', sessionData)
  app.setPath('crashDumps', crashDumps)
  app.setAppLogsPath(logs)
}
