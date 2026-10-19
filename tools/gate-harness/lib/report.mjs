// Tree identity and the gate report (gate-report.json + GATE-REPORT.md).
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * sha256 of a candidate tree: over the sorted list of "<relative path>\0<file sha256 | link:target>\n".
 * Every file is read; symlinks are hashed by target and not followed.
 */
export async function treeSha256(root, { onProgress } = {}) {
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) entries.push({ rel: relative(root, path), link: readlinkSync(path) });
      else if (st.isDirectory()) walk(path);
      else if (st.isFile()) entries.push({ rel: relative(root, path), path, size: st.size });
    }
  };
  walk(root);
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const total = createHash('sha256');
  let bytes = 0;
  for (const [i, e] of entries.entries()) {
    let digest;
    if (e.link !== undefined) digest = `link:${e.link}`;
    else {
      const h = createHash('sha256');
      await new Promise((resolve, reject) => createReadStream(e.path).on('data', (c) => h.update(c)).on('end', resolve).on('error', reject));
      digest = h.digest('hex'); bytes += e.size;
    }
    total.update(`${e.rel}\0${digest}\n`);
    if (onProgress && i % 2000 === 0) onProgress(i, entries.length);
  }
  return { sha256: total.digest('hex'), files: entries.length, bytes };
}

export function writeReport(out, report) {
  writeFileSync(join(out, 'gate-report.json'), JSON.stringify(report, null, 2));
  const fmt = (ms) => (ms === null || ms === undefined ? '—' : ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(1)} s`);
  const lines = [
    `# Gate report: ${report.tree.label}`,
    '',
    `- **Tree:** \`${report.tree.path}\``,
    `- **Tree sha256:** \`${report.tree.sha256}\` (${report.tree.files} files); after the run: ${report.tree.unchanged ? 'unchanged' : `**changed** (\`${report.tree.sha256After}\`)`}`,
    `- **Harness:** ${report.harness.version} (code sha256 \`${report.harness.sha256 ?? '—'}\`), ${report.harness.platform}, Node ${report.harness.node}`,
    `- **Gate result:** ${report.gateRun ? '**yes**' : '**no** — ' + report.notAGateReason}`,
    `- **Media:** ${report.media.kind} (${Math.round(report.media.bytes / 1e6)} MB${report.media.speech === false ? ', no speech' : ''}; source ${report.media.source ?? '?'}; verified ${report.media.verified ?? 'no'})`,
    ...(report.waivers ? [`- **Owner waivers in force:** ${report.waivers.length ? report.waivers.map((w) => `${w.id} (${w.by}, ${w.at}: "${w.decision}")`).join('; ') : 'none (--no-waivers or none written)'}`] : []),
    ...(report.options ? [`- **Options:** gates ${report.options.gates.join(',')}; long outage ${report.options.billingLongS} s; A6 modes ${report.options.a6Modes ? report.options.a6Modes.join(',') : 'all'}; post-process retry ${report.options.postprocessRetry ?? 'not set'}; tree hash ${report.options.treeHashSkipped ? '**skipped**' : 'checked'}; fixture hash ${report.options.fixtureHash ? 'checked' : 'size only'}`] : []),
    `- **Started:** ${report.startedAt}; **finished:** ${report.finishedAt}`,
    `- **Egress:** ${report.egressViolations === 0 ? 'none (no connection left the machine)' : `**${report.egressViolations} refused connection(s): run invalid**`}`,
    '',
    '| Gate | Result | Why | Wall-clock per stage | Creates | Usage records |',
    '|---|---|---|---|---|---|',
    ...report.gates.map((g) => `| ${g.id} ${g.title} | **${g.status}** | ${String(g.reason).replace(/\|/g, '/').slice(0, 300)} | ${(g.stages ?? []).map((s) => `${s.name} ${fmt(s.ms)}`).join('; ') || '—'} | ${g.counts?.ark_create_requests ?? '—'} | ${g.counts?.usage_records ?? '—'} |`),
    '',
    '## Checks',
    '',
    ...report.gates.flatMap((g) => [`### ${g.id} ${g.title}: ${g.status}`, '', ...(g.checks ?? []).map((c) => `- ${c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : c.ok === 'NA' ? 'NOT JUDGED HERE' : c.ok === 'WAIVED' ? 'WAIVED' : 'NOT PROVEN'} — ${c.name}${c.detail ? `: ${c.detail}` : ''}`),
      ...(g.evidence?.length ? ['', `Evidence: ${g.evidence.filter(Boolean).map((e) => `\`${e}\``).join(', ')}`] : []), '']),
  ];
  writeFileSync(join(out, 'GATE-REPORT.md'), lines.join('\n') + '\n');
}
