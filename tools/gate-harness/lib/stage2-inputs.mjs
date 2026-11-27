// Input checks only. This module never starts a Host, model, media process or runner.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { treeSha256 } from './report.mjs';
import { arkClip, chatESet, findFfmpeg } from './fixtures.mjs';

export function validateCandidateBinding(sourceSha, checkoutSha, resourceSha, receipt, treeBuildRecord) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha) || sourceSha !== checkoutSha) throw new Error('STAGE2_SOURCE_SHA_MISMATCH');
  if (!/^[a-f0-9]{64}$/.test(resourceSha) || receipt?.identity?.sha256 !== resourceSha
    || receipt.status !== 'ASSEMBLED_RESOURCES_NOT_INSTALLED') throw new Error('STAGE2_RESOURCES_RECEIPT_MISMATCH');
  if (!treeBuildRecord || !isDeepStrictEqual(treeBuildRecord, receipt.buildRecord)) throw new Error('STAGE2_CANDIDATE_SOURCE_UNVERIFIED');
  const env = treeBuildRecord.environment;
  const built = env?.DSH_CLIENT_COMMIT_HASH;
  // The current producer omits GIT_DIRTY for a clean checkout. A tree digest is not a Git SHA.
  if (!/^[a-f0-9]{7,40}$/.test(built ?? '') || !sourceSha.startsWith(built)
    || (env.DSH_CLIENT_GIT_DIRTY !== undefined && env.DSH_CLIENT_GIT_DIRTY !== 'false')) throw new Error('STAGE2_CANDIDATE_SOURCE_UNVERIFIED');
}

export function validateOutputDirectory(out, inputs) {
  try { lstatSync(out); throw new Error('STAGE2_FRESH_OUTPUT_REQUIRED'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Require an existing parent; realpath closes /tmp aliases and symlinked parents.
  const target = join(realpathSync(dirname(resolve(out))), basename(out));
  if (inputs.some((p) => { const root = realpathSync(p); return target === root || target.startsWith(root + '/'); })) throw new Error('STAGE2_FRESH_OUTPUT_REQUIRED');
}

export async function verifyStage2Inputs([sourceSha, tree, resourceSha, fixtures, cache, out]) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('STAGE2_REQUIRES_DARWIN_ARM64');
  if (![tree, fixtures, cache, out].every((p) => typeof p === 'string' && isAbsolute(p))) throw new Error('STAGE2_ABSOLUTE_PATHS_REQUIRED');
  validateOutputDirectory(out, [tree, fixtures, cache]);
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
  const receipt = JSON.parse(readFileSync(`${tree}.receipt.json`, 'utf8'));
  const treeBuildRecord = JSON.parse(readFileSync(join(tree, 'baishang-entry/core/.dsh-build/client-build-environment.json'), 'utf8'));
  validateCandidateBinding(sourceSha, git('rev-parse', 'HEAD'), resourceSha, receipt, treeBuildRecord);
  if (git('status', '--porcelain', '--untracked-files=normal')) throw new Error('STAGE2_SOURCE_DIRTY');
  const identity = await treeSha256(tree);
  if (identity.sha256 !== resourceSha) throw new Error('STAGE2_RESOURCES_SHA_MISMATCH');
  for (const input of ['profile-templates', 'baishang-entry', 'baishang-entry/core/packages/harness-membership/dist/index.js']) {
    if (!existsSync(join(tree, input))) throw new Error(`STAGE2_B_SUITE_INPUT_MISSING ${input}`);
  }
  const pins = {
    quick: '0e43174a4b263c68df49ca5bb04ef7bf99348509936782e3b0ba292df8263e39',
    full: '79cbc75cd8d5da4988532a5fe752bdda005c70140c2c4110f9ababdd5d47d204',
    gen15: 'de519318cc7c7731b01e10e198e9b792a2a8da1deebd9936ec529f9b8451beb8',
  };
  const media = [];
  for (const [set, sha] of Object.entries(pins)) {
    if (createHash('sha256').update(readFileSync(join(fixtures, `MANIFEST-${set}.json`))).digest('hex') !== sha) throw new Error(`STAGE2_FIXTURE_MANIFEST_MISMATCH ${set}`);
    media.push(await chatESet(fixtures, set));
  }
  // Reuse the original B local ffmpeg/say generator only for missing ratio clips.
  // It does not touch the nine pinned files and never makes a supplier Create.
  const realCache = realpathSync(cache);
  if ([tree, fixtures].some((p) => { const root = realpathSync(p); return realCache === root || realCache.startsWith(root + '/'); })) throw new Error('STAGE2_CACHE_INSIDE_INPUT');
  for (const relative of ['ark', 'ark/speech.aiff', 'ark/seedance-15s-9x16.mp4', 'ark/seedance-15s-1x1.mp4']) {
    try { if (lstatSync(join(cache, relative)).isSymbolicLink()) throw new Error('STAGE2_CACHE_SYMLINK'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const arkClips = {};
  for (const ratio of ['9:16', '1:1']) {
    const existing = existsSync(join(cache, 'ark', `seedance-15s-${ratio.replace(':', 'x')}.mp4`));
    const file = arkClip(cache, tree, { ratio });
    arkClips[ratio] = { path: file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
      source: existing ? 'REUSED_LOCAL_B_FIXTURE' : 'LOCAL_B_FFMPEG_SAY_OR_TONE', speech: 'UNVERIFIED_REQUIRES_GATE_ASR' };
  }
  const { ffmpeg } = findFfmpeg(tree);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'stage2-inputs.json'), JSON.stringify({ sourceSha, tree, identity,
    candidateBuildRecord: receipt.buildRecord, fixtureManifestPins: pins, media, arkClips,
    tools: { ffmpeg: { path: ffmpeg, sha256: createHash('sha256').update(readFileSync(ffmpeg)).digest('hex') },
      say: { path: '/usr/bin/say', available: existsSync('/usr/bin/say') }, node: { path: process.execPath, version: process.version } },
    gateRun: 'NOT_STARTED', installation: 'NOT_VERIFIED', businessAcceptance: 'NOT_RUN' }, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await verifyStage2Inputs(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
