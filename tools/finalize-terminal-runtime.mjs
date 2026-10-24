/** Reapply the sealed R8.1 cumulative producer to newly compiled inputs. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const source = readFileSync(new URL('provenance/terminal-retry-producer.json', root));
if (sha(source) !== '7b73865e4344ef9d913d44a9a8f18ea51638b22c75d6c5f1f81880c5edfc7bbf') throw new Error('terminal retry producer drift');
const producer = JSON.parse(source);
const phase = process.argv[2];
if (process.argv.length !== 3 || !['commands', 'host'].includes(phase)) throw new Error('expected commands or host phase');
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
  transform('core/packages/api/session-controller/lib/types/commands.js', producer.commandBaseSha256, producer.commandFinalSha256,
    text => replaceOnce(replaceOnce(text, 'function hasPromptContent(', producer.helper + 'function hasPromptContent('),
      '    async prompt(request) {', producer.methods + '\n    async prompt(request) {'));
} else {
  transform('core/packages/core/agent-loop/lib/index.js', producer.agent.baseSha256, producer.agent.finalSha256,
    text => producer.agent.operations.reduce((value, row) => replaceOnce(value, row.find, row.replace), text));
  for (const face of ['host', 'remote-client']) {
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
for (const row of changes) writeFileSync(row.file, row.after);
console.log(JSON.stringify({ phase, files: changes.map(row => ({ path: fileURLToPath(row.file).slice(fileURLToPath(root).length), sha256: row.sha256 })) }));
