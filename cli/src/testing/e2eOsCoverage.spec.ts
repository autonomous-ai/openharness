/**
 * Every e2e file kept off Linux runs in its OS's job, or names why not (#5514). PR CI and the nightly suite run the e2e
 * files on Linux, so a file whose platform gate keeps its tests off Linux runs only where a job of its OS names it: the
 * macOS files in cli-e2e.yml's macOS job (vitest.e2e.macos.config.ts), the Windows files in windows.yml
 * (vitest.e2e.windows.config.ts). A file in neither names why in REASONS. sandbox.e2e.ts went red unseen for a month
 * because no job ran it.
 *
 * `offLinuxPlatforms` reads a file's gates with TypeScript's parser: each `.skipIf(cond)` or `.runIf(cond)` on a
 * `describe`, `it` or `test` chain, its condition evaluated three-valued for each platform. It knows
 * `process.platform === 'x'` and `!== 'x'`, `!`, `&&`, `||`, parentheses and a top-level `const` of the same file;
 * anything else (an environment value, a binary found) is unknown, and an unknown gate keeps no test off Linux. Its
 * limits: a platform read another way (`os.platform()`, a constant imported from another file, an early `return`) is
 * not seen.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type Platform = 'darwin' | 'win32'

const CLI = join(__dirname, '..', '..')

/** The e2e files kept off Linux that no OS job runs, each with why. */
const REASONS: Record<string, string> = {}

function offLinuxPlatforms(_source: string): Set<Platform> {
  throw new Error('not written')
}

function uncovered(_files: ReadonlyMap<string, string>, _lists: { macos: readonly string[]; windows: readonly string[]; reasons: Readonly<Record<string, string>> }): string[] {
  throw new Error('not written')
}

describe('the e2e files kept off Linux', () => {
  it('a describe kept to macOS is reported until a list names it', () => {
    const files = new Map([['e2e/a.e2e.ts', "describe.skipIf(process.platform !== 'darwin')('x', () => {})"]])
    expect(uncovered(files, { macos: [], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: darwin'])
    expect(uncovered(files, { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual([])
    expect(uncovered(files, { macos: [], windows: [], reasons: { 'e2e/a.e2e.ts': 'why' } })).toEqual([])
  })

  it('reads a gate through a constant', () => {
    expect(offLinuxPlatforms("const MAC = process.platform === 'darwin'\ndescribe.skipIf(!MAC)('x', () => {})")).toEqual(new Set(['darwin']))
    expect(offLinuxPlatforms("const ON = process.env.DISKFULL === '1' && process.platform === 'darwin'\ndescribe.skipIf(!ON)('x', () => {})")).toEqual(new Set(['darwin']))
  })

  it('reads a gate with another condition and a chained each', () => {
    expect(offLinuxPlatforms("it.skipIf(process.platform !== 'darwin' || !existsSync(X)).each([1])('x', () => {})")).toEqual(new Set(['darwin']))
  })

  it('a Windows-only test is covered by the Windows config, not the macOS one', () => {
    const files = new Map([['e2e/a.e2e.ts', "it.runIf(process.platform === 'win32')('x', () => {})"]])
    expect(uncovered(files, { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: win32'])
    expect(uncovered(files, { macos: [], windows: ['e2e/a.e2e.ts'], reasons: {} })).toEqual([])
  })

  it('a gate that runs on Linux is not flagged', () => {
    for (const source of [
      "it.skipIf(process.platform === 'win32')('x', () => {})",
      "it.runIf(['darwin', 'linux'].includes(process.platform))('x', () => {})",
      "describe.runIf(process.env.PERF === '1')('x', () => {})",
      "it.runIf(process.platform !== 'win32')('x', () => {})",
    ]) expect(offLinuxPlatforms(source), source).toEqual(new Set())
  })

  describe('in this tree', () => {
    const files = new Map(readdirSync(join(CLI, 'e2e')).filter((name) => name.endsWith('.e2e.ts')).sort()
      .map((name) => [`e2e/${name}`, readFileSync(join(CLI, 'e2e', name), 'utf8')]))
    // The configurations are outside tsconfig's rootDir (src), so they are loaded untyped, as testNode.spec.ts does.
    type Config = { default: { test: { include: string[] } } }
    const lists = async () => ({
      macos: (await import('../../vitest.e2e.macos.config.js' as string) as Config).default.test.include,
      windows: (await import('../../vitest.e2e.windows.config.js' as string) as Config).default.test.include,
    })

    it('every e2e file kept off Linux runs in its OS job or names why', async () => {
      expect(uncovered(files, { ...await lists(), reasons: REASONS })).toEqual([])
    })

    it('each listed file exists and is kept off Linux on its platform', async () => {
      const { macos, windows } = await lists()
      for (const file of macos) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('darwin')
      for (const file of windows) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('win32')
      for (const file of Object.keys(REASONS)) expect(offLinuxPlatforms(files.get(file) ?? '').size, file).toBeGreaterThan(0)
    })
  })
})
