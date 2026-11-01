/** Reapply the sealed R8.1 cumulative producer to newly compiled inputs. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const source = readFileSync(new URL('provenance/terminal-retry-producer.json', root));
if (sha(source) !== '30c03cf6c8298e59edeb7f077c046be359370fe5c650aceaba03e2f77171795a') throw new Error('terminal retry producer drift');
const producer = JSON.parse(source);
const phase = process.argv[2];
if (process.argv.length !== 3 || !['commands', 'host', 'agent'].includes(phase)) throw new Error('expected commands, host or agent phase');
const changes = [];
function replaceOnce(text, before, after) {
  if (text.split(before).length !== 2) throw new Error(`terminal producer requires exactly one anchor: ${before.slice(0, 80)}`);
  return text.replace(before, () => after);
}
function transform(path, baseSha, finalSha, apply) {
  const file = new URL(path, root), before = readFileSync(file, 'utf8');
  if (baseSha && sha(before) !== baseSha) throw new Error(`terminal producer requires fresh compiled input: ${path}`);
  const after = apply(before);
  if (finalSha && sha(after) !== finalSha) throw new Error(`terminal producer output mismatch: ${path}`);
  changes.push({ file, after, sha256: sha(after) });
}
if (phase === 'commands') {
  const commandFile = new URL('core/packages/api/session-controller/lib/types/commands.js', root);
  const commandBase = readFileSync(commandFile, 'utf8');
  transform('core/packages/api/session-controller/lib/types/commands.js', producer.commandBaseSha256, producer.commandFinalSha256,
    text => replaceOnce(replaceOnce(text, 'function hasPromptContent(', producer.helper + 'function hasPromptContent('),
      '    async prompt(request) {', producer.methods + '\n    async prompt(request) {'));
  const mapFile = new URL('core/packages/api/session-controller/lib/types/commands.js.map', root);
  const map = readFileSync(mapFile, 'utf8');
  if (lstatSync(mapFile).isSymbolicLink() || sha(map) !== '8aef1221d3d6d14c4351b6aada2b7ab49c91ea66b6cf3428c65577dcbc5b66f2') throw new Error('terminal producer requires fresh commands source map');
  const result = spawnSync('python3', [fileURLToPath(new URL('tools/compose-insertion-sourcemap.py', root))], {
    encoding: 'utf8', input: JSON.stringify({ source: commandBase, map, file: 'commands.js', insertions: [
      { at: commandBase.indexOf('function hasPromptContent('), text: producer.helper },
      { at: commandBase.indexOf('    async prompt(request) {'), text: producer.methods + '\n' },
    ] }),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`terminal source map composition failed: ${result.stderr}`);
  changes.push({ file: mapFile, after: result.stdout, sha256: sha(result.stdout) });
} else {
  // Narrow AgentLoop builds use the same producer; full host builds still require fresh wires.
  const revisionSource = readFileSync(new URL('provenance/terminal-retry-producer-r2.json', root));
  if (sha(revisionSource) !== 'c332ed8a63209f6f858bd336993b5cce06ba3d559ab9f50fe18c94074abb4739') throw new Error('terminal retry successor drift');
  const revision = JSON.parse(revisionSource);
  if (revision.previousRevision.sha256 !== sha(source)
    || sha(readFileSync(new URL(revision.maintainedSource.path, root))) !== revision.maintainedSource.sha256) throw new Error('terminal retry maintained source drift');
  transform('core/packages/core/agent-loop/lib/index.js', revision.agent.baseSha256, revision.agent.finalSha256,
    text => producer.agent.operations.reduce((value, row) => replaceOnce(value, row.find, row.replace), text));
  for (const face of phase === 'host' ? ['host', 'remote-client'] : []) {
    transform(`core/packages/api/session-controller/lib/typert.${face}.js`, undefined, undefined, text => {
      if (text.includes('const terminalRetryRequestSchema')) throw new Error('terminal wire requires fresh generation');
      text = replaceOnce(text, "import { z } from 'zod'", "import { z } from 'zod'\n" + producer.schema);
      for (const [part, schema] of [['parameter_0', 'terminalRetryRequestSchema'], ['result', 'terminalRetryResultSchema']]) {
        text = replaceOnce(text, `create: _deepseek_ai_dsh_api_session_controller_session_retryFailedTurn_${part}$schema,`, `create: ${schema},`);
      }
      return text;
    });
  }
}
// Validate the whole phase before changing any emitted file.
for (const row of changes) {
  if (phase === 'commands') {
    // Each leaf is replaced atomically; the phase is not a multi-file OS transaction.
    const temporary = fileURLToPath(row.file) + `.terminal-${process.pid}.tmp`;
    writeFileSync(temporary, row.after, { flag: 'wx', mode: lstatSync(row.file).mode & 0o777 });
    renameSync(temporary, row.file);
  } else writeFileSync(row.file, row.after);
}
console.log(JSON.stringify({ phase, files: changes.map(row => ({ path: fileURLToPath(row.file).slice(fileURLToPath(root).length), sha256: row.sha256 })) }));
