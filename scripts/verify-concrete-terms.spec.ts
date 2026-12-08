import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import browserWireV1 from './fixtures/browser-wire-v1-term-sites.json' with { type: 'json' }
import retainedMedia from './fixtures/legacy-media-and-extension-term-sites.json' with { type: 'json' }
import memberLedgerV1 from './fixtures/member-ledger-v1-term-sites.json' with { type: 'json' }
import registrarV1 from './fixtures/registrar-v1-term-sites.json' with { type: 'json' }
import { findConcreteTermViolations, readTrackedSource } from './verify-concrete-terms.ts'

const blockedTerm = 'prove' + 'nance'

describe('concrete terminology policy', () => {
  it('rejects case variants in paths, prose, and identifiers', () => {
    expect(findConcreteTermViolations(`docs/${blockedTerm}-notes.md`, [
      'origin metadata',
      blockedTerm.toUpperCase(),
      `Assistant${blockedTerm[0]?.toUpperCase()}${blockedTerm.slice(1)}`,
    ].join('\n'))).toEqual([
      { file: `docs/${blockedTerm}-notes.md`, line: null },
      { file: `docs/${blockedTerm}-notes.md`, line: 2 },
      { file: `docs/${blockedTerm}-notes.md`, line: 3 },
    ])
  })

  it('allows only the original browser V1 error at its reviewed location', () => {
    const file = 'app/input/packages/dsh-bridge-browser/src/protocol.ts'
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    const lines = source.split(/\r?\n/u)
    const row = lines.findIndex(line => line.startsWith('export const BROWSER_TAB_CLAIM_MISSING =') && line.includes(blockedTerm))
    expect(row).toBeGreaterThan(0)
    const location = { file, line: row + 1 }
    expect(findConcreteTermViolations(file, source)).not.toContainEqual(location)
    const other = 'packages/example/src/protocol.ts'
    expect(findConcreteTermViolations(other, source)).toContainEqual({ file: other, line: row + 1 })
    const target = lines[row]
    if (target === undefined) throw new Error('Missing the reviewed browser V1 error declaration')
    const altered = [...lines]
    altered[row] = target + ' // ' + blockedTerm
    expect(findConcreteTermViolations(file, altered.join('\n'))).toContainEqual(location)
    const duplicate = [...lines, target]
    expect(findConcreteTermViolations(file, duplicate.join('\n'))).toContainEqual({ file, line: duplicate.length })
  })

  it('pins the shipped membership contract and registration scripts', () => {
    expect(memberLedgerV1).toHaveLength(11)
    expect(memberLedgerV1.flatMap(site => site.lines)).toHaveLength(23)
    expect(registrarV1.map(site => site.lines.length)).toEqual([13, 16])
  })

  it.each([...memberLedgerV1, ...registrarV1])('checks exact compatibility positions in $file', (site) => {
    const source = readFileSync(new URL('../' + site.file, import.meta.url), 'utf8')
    const lines = source.split(/\r?\n/u)
    const positions = lines.flatMap((line, index) => line.toLowerCase().includes(blockedTerm) ? [index + 1] : [])
    expect(site.lines).toEqual(positions)
    expect(findConcreteTermViolations(site.file, source)).toEqual([])

    const elsewhere = site.file + '.copy'
    const findings = (file: string) => positions.map(line => ({ file, line }))
    expect(findConcreteTermViolations(elsewhere, source)).toEqual(findings(elsewhere))
    const changed = source + '\n' + 'other_' + blockedTerm
    expect(findConcreteTermViolations(site.file, changed)).toEqual([
      ...findings(site.file), { file: site.file, line: lines.length + 1 },
    ])
    const moved = '\n' + source
    expect(findConcreteTermViolations(site.file, moved)).toEqual(positions.map(line => ({ file: site.file, line: line + 1 })))
    const otherField = source.replace(blockedTerm, 'other_' + blockedTerm)
    expect(findConcreteTermViolations(site.file, otherField)).toEqual(findings(site.file))
  })

  it('checks the original V1 import paths and the maps resolved from them', () => {
    const modules = browserWireV1.filter(site => site.legacyPath === true)
    expect(modules).toHaveLength(5)
    const paths = modules.map(site => site.file)
    const mapped = paths.filter(file => file.endsWith('.map'))
    expect(mapped).toHaveLength(2)
    for (const file of mapped) {
      expect(paths).toContain(file.slice(0, -4))
      const original = readFileSync(new URL('../' + file.slice(0, -4), import.meta.url), 'utf8')
      expect(original).toContain('sourceMappingURL=' + basename(file))
    }
    for (const { file } of modules) {
      const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
      const pathIssue = { file, line: null }
      expect(findConcreteTermViolations(file, source)).not.toContainEqual(pathIssue)
      expect(findConcreteTermViolations(file, source + '\n')).toContainEqual(pathIssue)
      const copy = file + '.copy'
      expect(findConcreteTermViolations(copy, source)).toContainEqual({ file: copy, line: null })
    }
  })

  it.each(retainedMedia)('restricts a retained contract to its exact positions in $file', (site) => {
    const source = readFileSync(new URL('../' + site.file, import.meta.url), 'utf8')
    const copied = site.file + '.copy'
    const findings = (file: string, text: string) => findConcreteTermViolations(file, text).map(item => item.line)
    const elsewhere = findings(copied, source)
    expect(site.lines.length).toBeGreaterThan(0)
    expect(elsewhere).toEqual(expect.arrayContaining(site.lines))
    expect(findings(site.file, source)).toEqual(elsewhere.filter(line => line === null
      ? !('legacyPath' in site && site.legacyPath)
      : !site.lines.includes(line)))
    const moved = findings(site.file, '\n' + source)
    for (const row of site.lines) expect(moved).toContain(row + 1)
    const additional = source + '\nextra_' + blockedTerm
    expect(findings(site.file, additional)).toEqual(findings(copied, additional))
    const changed = source.replace(new RegExp(blockedTerm, 'iu'), 'different_' + blockedTerm)
    expect(findings(site.file, changed)).toEqual(elsewhere)
  })

  it('scans text that contains an embedded NUL', () => {
    expect(findConcreteTermViolations('packages/example/src/source.ts', `scope\0${blockedTerm}`))
      .toEqual([{ file: 'packages/example/src/source.ts', line: 1 }])
  })

  it('normalizes compatibility characters before scanning', () => {
    const fullwidthTerm = blockedTerm.split('')
      .map(character => String.fromCodePoint(character.charCodeAt(0) + 0xfee0))
      .join('')
    expect(findConcreteTermViolations('packages/example/src/source.ts', fullwidthTerm))
      .toEqual([{ file: 'packages/example/src/source.ts', line: 1 }])
  })

  it.skipIf(process.platform === 'win32')('reads the target of a dangling tracked symlink', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'dsh-concrete-terms-'))
    try {
      symlinkSync(`../${blockedTerm}-target`, join(repoRoot, 'tracked-link'))
      expect(findConcreteTermViolations(
        'tracked-link',
        readTrackedSource(repoRoot, 'tracked-link') ?? '',
      )).toEqual([{ file: 'tracked-link', line: 1 }])
    } finally {
      rmSync(repoRoot, { recursive: true, force: true })
    }
  })

  it('accepts exact replacement terms', () => {
    expect(findConcreteTermViolations(
      'packages/example/src/origin.ts',
      'provider metadata; source-event references; artifact identity; browser-zone evidence',
    )).toEqual([])
  })

  it('excludes vendored sources and frozen Agent Notes', () => {
    expect(findConcreteTermViolations(`vendor/example/${blockedTerm}.ts`, blockedTerm)).toEqual([])
    expect(findConcreteTermViolations(
      `.agents/notes/archived/process/${blockedTerm}.md`,
      blockedTerm,
    )).toEqual([])
    expect(findConcreteTermViolations(
      '.agents/notes/implemented/process/current.md',
      blockedTerm,
    )).toEqual([{ file: '.agents/notes/implemented/process/current.md', line: 1 }])
  })

  it('preserves historical identifiers only in alpha and RC release schema snapshots', () => {
    for (const channel of ['alpha', 'rc']) {
      expect(findConcreteTermViolations(
        `docs/persistence-changes/releases/dsh-v0.1.2-${channel}.1.schema.json`,
        `{"names":["Historical${blockedTerm}"]}`,
      )).toEqual([])
    }
    for (const file of [
      'docs/persistence-changes/releases/dsh-v0.1.2-alpha.1.md',
      'docs/persistence-changes/releases/dsh-v0.1.2-alpha.1.zh.md',
      'docs/persistence-changes/releases/README.md',
      'docs/persistence-changes/releases/manifest.json',
      'docs/persistence-changes/releases/other.schema.json',
      'docs/persistence-changes/2026-09-11-initial.schema.json',
      'docs/persistence-schema.json',
      'packages/example/src/types.ts',
    ]) {
      expect(findConcreteTermViolations(file, blockedTerm)).toEqual([{ file, line: 1 }])
    }
  })

  it.each(['0', '1', '2', '10'])('preserves historical identifiers in the canonical v%s machine schema', (version) => {
    expect(findConcreteTermViolations(`docs/persistence-changes/historical-formats/v${version}.schema.json`, blockedTerm)).toEqual([])
  })

  it('preserves historical identifiers in section keys of a canonical historical-format pairing record', () => {
    expect(findConcreteTermViolations('docs/persistence-changes/historical-formats/v1.i18n.yaml', blockedTerm)).toEqual([])
  })

  it.each([
    'docs/persistence-changes/historical-formats/v00.schema.json',
    'docs/persistence-changes/historical-formats/v01.schema.json',
    'docs/persistence-changes/historical-formats/v-1.schema.json',
    'docs/persistence-changes/historical-formats/v1.zh.schema.json',
    'docs/persistence-changes/historical-formats/v1.schema.json.backup',
    'docs/persistence-changes/historical-formats/v1.zh.i18n.yaml',
    'docs/persistence-changes/historical-formats/V1.schema.json',
    'docs/persistence-changes/historical-formats/versions/v1.schema.json',
    'docs/persistence-changes/historical-formats-extra/v1.schema.json',
    'docs/other/persistence-changes/historical-formats/v1.schema.json',
    'docs/persistence-schema.json',
  ])('keeps machine content strict outside canonical historical schema path %s', (file) => {
    expect(findConcreteTermViolations(file, blockedTerm)).toEqual([{ file, line: 1 }])
  })

  it.each(['md', 'zh.md'])('exempts only generated historical schema lines in %s references', (suffix) => {
    const file = `docs/persistence-changes/historical-formats/v2.${suffix}`
    for (const newline of ['\n', '\r\n']) {
      expect(findConcreteTermViolations(file, [
        `Authored ${blockedTerm}.`,
        '<!-- persistence-format-schema:start -->',
        `Historical${blockedTerm}`,
        `Nested historical ${blockedTerm}.`,
        '<!-- persistence-format-schema:end -->',
        `Authored ${blockedTerm}.`,
      ].join(newline))).toEqual([{ file, line: 1 }, { file, line: 6 }])
    }
  })

  it.each([
    'docs/persistence-changes/historical-formats/v00.md',
    'docs/persistence-changes/historical-formats/v01.zh.md',
    'docs/persistence-changes/historical-formats/v-1.md',
    'docs/persistence-changes/historical-formats/v1.zh.zh.md',
    'docs/persistence-changes/historical-formats/v1.md.backup',
    'docs/persistence-changes/historical-formats/V1.md',
    'docs/persistence-changes/historical-formats/README.md',
    'docs/persistence-changes/historical-formats-extra/v1.md',
    'docs/other/persistence-changes/historical-formats/v1.zh.md',
    'docs/persistence-catalog.md',
    'docs/persistence-catalog.zh.md',
    'docs/persistence-schema.json',
  ])('keeps generated-looking content strict outside canonical historical reference path %s', (file) => {
    expect(findConcreteTermViolations(file, [
      '<!-- persistence-format-schema:start -->', blockedTerm, '<!-- persistence-format-schema:end -->',
    ].join('\n'))).toEqual([{ file, line: 2 }])
  })

  it.each([
    ['no markers', []],
    ['missing end', ['<!-- persistence-format-schema:start -->']],
    ['missing start', ['<!-- persistence-format-schema:end -->']],
    ['reversed', ['<!-- persistence-format-schema:end -->', '<!-- persistence-format-schema:start -->']],
    ['duplicate start', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->']],
    ['duplicate end', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->', '<!-- persistence-format-schema:end -->']],
    ['nested pair', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->', '<!-- persistence-format-schema:end -->']],
    ['second pair', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->', '<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->']],
    ['inline pair', ['<!-- persistence-format-schema:start --><!-- persistence-format-schema:end -->']],
    ['indented start', [' <!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end -->']],
    ['malformed start', ['<!-- persistence-format-schema:start', '<!-- persistence-format-schema:end -->']],
    ['malformed end', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:end']],
    ['malformed nested marker', ['<!-- persistence-format-schema:start -->', '<!--persistence-format-schema:start', '<!-- persistence-format-schema:end -->']],
    ['uppercase nested marker', ['<!-- persistence-format-schema:start -->', '<!-- PERSISTENCE-FORMAT-SCHEMA:start -->', '<!-- persistence-format-schema:end -->']],
    ['unknown nested marker', ['<!-- persistence-format-schema:start -->', '<!-- persistence-format-schema:other -->', '<!-- persistence-format-schema:end -->']],
    ['split nested marker', ['<!-- persistence-format-schema:start -->', '<!--\npersistence-format-schema:start -->', '<!-- persistence-format-schema:end -->']],
    ['other marker prefix', ['<!-- persistence-release-schema:start -->', '<!-- persistence-release-schema:end -->']],
    ['index marker', ['<!-- persistence-format-index:start -->', '<!-- persistence-format-index:end -->']],
  ])('exempts no lines with %s', (_label, markers) => {
    const file = 'docs/persistence-changes/historical-formats/v1.md'
    const lines = [blockedTerm, ...markers.flatMap(marker => [marker, blockedTerm])].join('\n').split('\n')
    const expected = lines.flatMap((line, index) => line === blockedTerm ? [{ file, line: index + 1 }] : [])
    expect(findConcreteTermViolations(file, lines.join('\n'))).toEqual(expected)
  })

  it('keeps marker lines strict when they contain authored text', () => {
    const file = 'docs/persistence-changes/historical-formats/v1.md'
    expect(findConcreteTermViolations(file, [
      `<!-- persistence-format-schema:start --> ${blockedTerm}`,
      blockedTerm,
      `<!-- persistence-format-schema:end --> ${blockedTerm}`,
    ].join('\n'))).toEqual([{ file, line: 1 }, { file, line: 2 }, { file, line: 3 }])
  })
})
