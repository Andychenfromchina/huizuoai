/** Check the reviewed preview closure before packaging; never refresh pins from unchecked bytes. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { load } from 'js-yaml'

/** Expand the same shipped profile input used by the desktop, rebased to its source/assembled entry. */
export async function readHuizuoIngestBinding(entryRoot, templatePath) {
  const profile = load(await readFile(templatePath, 'utf8'))
  const entries = Array.isArray(profile) ? profile.flatMap(patch => patch?.insert ?? []) : []
  const matches = entries.filter(entry => entry?.id === 'baishang-video-settings-bindings')
  if (matches.length !== 1 || !matches[0].config?.ingest) throw new Error('desktop package: expected one preview ingest binding')
  const { fillProfilePlaceholders } = await import(pathToFileURL(join(entryRoot, 'app/agent-host/lib/profile-paths.mjs')).href)
  const binding = fillProfilePlaceholders(matches[0].config.ingest, {
    appResources: dirname(entryRoot), skillsRoot: join(entryRoot, 'app/input/preset/skills'),
    userData: entryRoot, workspace: entryRoot,
  }, { homeDir: homedir() })
  // The repository is not named baishang-entry; no profile or runtime directory is created here.
  const packagedPrefix = join(dirname(entryRoot), 'baishang-entry') + '/'
  for (const pin of [...binding.implementation.files, ...Object.values(binding.runtime)]) {
    if (pin.path.startsWith(packagedPrefix)) pin.path = join(entryRoot, pin.path.slice(packagedPrefix.length))
  }
  return binding
}

/** Use the runtime's own fixed-role validator and physical byte checks, without executing any role. */
export async function verifyHuizuoIngestClosure(entryRoot, templatePath) {
  const mediaRoot = join(entryRoot, 'app/input/packages/dsh-local-media-drawing')
  const { validateIngestBinding } = await import(pathToFileURL(join(mediaRoot, 'ingest-closure.mjs')).href)
  const { verifyIngestPin } = await import(pathToFileURL(join(mediaRoot, 'media-files.mjs')).href)
  const binding = validateIngestBinding(await readHuizuoIngestBinding(entryRoot, templatePath))
  for (const pin of binding.implementation.files) {
    try { await verifyIngestPin(pin, async () => {}) }
    catch (cause) { throw new Error(`desktop package: preview ingest byte mismatch: ${pin.role}`, { cause }) }
  }
  return { roleCount: binding.implementation.files.length, implementationSha256: binding.implementation.sha256 }
}
