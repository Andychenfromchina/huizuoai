#!/usr/bin/env node
/** Regenerate the catalog and its bound member-reason table from one source input. */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generate } from './gen-member-catalog.mjs';
import { MEMBER_REASONS_CONTRACT, REASONS, computeReasonTable } from '../app/agent-host/lib/member-reasons.mjs';

/** Build both generated documents without writing unless --write is explicit. */
export function regenerate(root) {
  const catalog = generate(root);
  const byCode = computeReasonTable(catalog);
  const counts = Object.fromEntries([...Object.keys(REASONS).sort()].map(id => [id, 0]));
  for (const reason of Object.values(byCode)) counts[reason]++;
  const bytes = JSON.stringify(catalog);
  return {
    catalog,
    reasons: {
      contract: MEMBER_REASONS_CONTRACT,
      catalogGeneratedAt: catalog.generatedAt,
      catalogSha256: createHash('sha256').update(bytes).digest('hex'),
      counts,
      byCode,
    },
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '.');
  const { catalog, reasons } = regenerate(root);
  if (process.argv.includes('--write')) {
    writeFileSync(resolve(root, 'app/agent-host/lib/error-catalog.generated.json'), JSON.stringify(catalog));
    writeFileSync(resolve(root, 'app/agent-host/lib/member-reasons.generated.json'), JSON.stringify(reasons));
  }
  console.log(JSON.stringify({ catalogGeneratedAt: catalog.generatedAt, codes: catalog.codes.length,
    reasonMappings: Object.keys(reasons.byCode).length, catalogSha256: reasons.catalogSha256,
    written: process.argv.includes('--write') }, null, 2));
}
