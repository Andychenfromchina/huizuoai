#!/usr/bin/env node
// Generate the shipped member catalog from the current canonical source and membership outputs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from './gen-member-catalog.mjs';

const args = process.argv.slice(2); const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--reasons' && args[i - 1] !== '--catalog');
const catFlag = args.indexOf('--catalog'); const catalogFile = catFlag >= 0 ? resolve(args[catFlag + 1]) : null;
const [root, outDir] = catalogFile ? [null, pos[0]] : pos;
if ((!catalogFile && !root) || !outDir) { console.error('usage: gen-member-reasons.mjs (<ROOT> | --catalog <catalog.json>) <OUT_DIR> [--reasons <member-reasons.mjs>]'); process.exit(2); }
const here = dirname(fileURLToPath(import.meta.url));
const flag = args.indexOf('--reasons');
const reasonsPath = flag >= 0 ? resolve(args[flag + 1])
  : existsSync(join(resolve(outDir), 'member-reasons.mjs')) ? join(resolve(outDir), 'member-reasons.mjs')
  : join(here, '..', 'app', 'agent-host', 'lib', 'member-reasons.mjs');
const { computeReasonTable, MEMBER_REASONS_CONTRACT, REASONS } = await import(pathToFileURL(reasonsPath).href);
const catalogText = catalogFile ? readFileSync(catalogFile, 'utf8') : JSON.stringify(generate(root));
const catalog = JSON.parse(catalogText);
const byCode = computeReasonTable(catalog);
const counts = Object.fromEntries(Object.keys(REASONS).map(r => [r, 0]));
for (const r of Object.values(byCode)) counts[r]++;
if (!catalogFile) writeFileSync(join(outDir, 'error-catalog.generated.json'), catalogText);
writeFileSync(join(outDir, 'member-reasons.generated.json'), JSON.stringify({ contract: MEMBER_REASONS_CONTRACT,
  catalogGeneratedAt: catalog.generatedAt, catalogSha256: createHash('sha256').update(catalogText).digest('hex'), counts, byCode }));
console.log(`codes ${Object.keys(byCode).length}`, JSON.stringify(counts));
