import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveOxlintInvocation } from './run-oxlint.ts'

describe('Oxlint invocation', () => {
  it('keeps Oxlint\'s own worker default in CI', () => {
    expect(resolveOxlintInvocation(['.'], { CI: 'true', PATH: '/bin' }, 256)).toEqual({
      args: ['.', '--format=default'],
      env: { CI: 'true', PATH: '/bin' },
    })
  })

  it('bounds local invocations by the local worker budget', () => {
    expect(resolveOxlintInvocation(['.'], { PATH: '/bin' }, 256)).toEqual({
      args: ['.', '--threads=12'],
      env: { PATH: '/bin', GOMAXPROCS: '12' },
    })
    expect(resolveOxlintInvocation(['.'], {}, 4).args).toEqual(['.', '--threads=4'])
  })

  it('passes a caller\'s own worker bound through without the environment setting', () => {
    expect(resolveOxlintInvocation(['.', '--threads=2'], { PATH: '/bin' }, 256)).toEqual({
      args: ['.', '--threads=2'],
      env: { PATH: '/bin' },
    })
  })

  it('bounds both worker pools from one setting', () => {
    expect(resolveOxlintInvocation(['.', '--fix'], { DSH_OXLINT_THREADS: '4', GOMAXPROCS: '12' })).toEqual({
      args: ['.', '--fix', '--threads=4'],
      env: { DSH_OXLINT_THREADS: '4', GOMAXPROCS: '4' },
    })
  })

  it('uses location-preserving diagnostics in CI', () => {
    expect(resolveOxlintInvocation(['.'], { CI: 'true', DSH_OXLINT_THREADS: '4' })).toEqual({
      args: ['.', '--format=default', '--threads=4'],
      env: { CI: 'true', DSH_OXLINT_THREADS: '4', GOMAXPROCS: '4' },
    })
  })

  it('preserves an explicitly selected CI formatter', () => {
    expect(resolveOxlintInvocation(['.', '--format', 'github'], { CI: 'true' }).args)
      .toEqual(['.', '--format', 'github'])
  })

  it.each(['0', '-1', '1.5', 'auto'])('rejects invalid worker bound %s', (value) => {
    expect(() => resolveOxlintInvocation(['.'], { DSH_OXLINT_THREADS: value }))
      .toThrow('DSH_OXLINT_THREADS must be a positive integer')
  })

  it('rejects a competing direct worker bound', () => {
    expect(() => resolveOxlintInvocation(['.', '--threads=2'], { DSH_OXLINT_THREADS: '4' }))
      .toThrow('use DSH_OXLINT_THREADS instead')
  })
})

it('lints a physical workspace once and retains explicit or distinct compatibility paths', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'lint-alias-'))
  const file = 'packages/example.ts'
  const alias = 'core/' + file
  const invoke = (...targets: string[]) => {
    const cli = fileURLToPath(new URL('./run-oxlint.ts', import.meta.url))
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, '--format=json', ...targets], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, NODE_PATH: undefined },
    })
    if (result.status !== 1) throw new Error(result.stderr || result.stdout)
    return Array.from(result.stdout.matchAll(/"filename"\s*:\s*"([^"]+)"/gu), match => match[1]).sort()
  }
  try {
    mkdirSync(join(cwd, 'packages'))
    mkdirSync(join(cwd, 'core'))
    writeFileSync(join(cwd, '.oxlintrc.json'), JSON.stringify({ rules: { 'no-debugger': 'error' } }))
    writeFileSync(join(cwd, file), 'debugger\n')
    symlinkSync('../packages', join(cwd, 'core/packages'))
    expect(invoke('.')).toEqual([file])
    expect(invoke(alias)).toEqual([alias])
    expect(invoke('.', alias)).toContain(alias)
    rmSync(join(cwd, 'core/packages'))
    mkdirSync(join(cwd, 'core/packages'))
    writeFileSync(join(cwd, alias), 'debugger\n')
    expect(invoke('.')).toEqual([alias, file].sort())
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 30_000)
