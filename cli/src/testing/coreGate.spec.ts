import * as fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, matchesGlob } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  braceGlob,
  CORE_BASELINE,
  CORE_FILES,
  CORE_SPECS,
  checkBaseline,
  coreThresholds,
  readBaseline,
  readPathList,
  type Gap,
} from './coreGate.js'

const cliDir = fileURLToPath(new URL('../..', import.meta.url))
const srcDir = join(cliDir, 'src')
const FULL = { statements: 100, branches: 100, functions: 100, lines: 100 }
// Node 22, the CLI's floor, has fs.globSync; the @types/node the CLI builds with (20) does not name it.
const { globSync } = fs as typeof fs & { globSync(pattern: string, options: { cwd: string }): string[] }

function inTempDir<T>(run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'core-gate-'))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it('reads a path list: one path a line, without its comments, blank lines or a Windows checkout\'s \\r', () => {
  inTempDir((dir) => {
    const file = join(dir, 'list.txt')
    writeFileSync(file, '# what the list is\r\n#\r\ncore/a.ts\r\n\r\nlib/b.ts\nservices/c.ts\n')
    expect(readPathList(file)).toEqual(['core/a.ts', 'lib/b.ts', 'services/c.ts'])
  })
})

describe('braceGlob', () => {
  it('gives no glob for no path', () => {
    expect(braceGlob([])).toEqual([])
  })

  // A one-item brace (`src/{lib/a.ts}`) matches nothing in picomatch, so one path is the plain path.
  it('gives the plain path for one path', () => {
    const globs = braceGlob(['lib/a.ts'])
    expect(globs).toEqual(['src/lib/a.ts'])
    expect(matchesGlob('src/lib/a.ts', globs[0]!)).toBe(true)
    expect(matchesGlob('src/lib/ab.ts', globs[0]!)).toBe(false)
  })

  it('gives one brace for several paths', () => {
    const globs = braceGlob(['lib/a.ts', 'lib/b.ts'])
    expect(globs).toEqual(['src/{lib/a.ts,lib/b.ts}'])
    expect(matchesGlob('src/lib/a.ts', globs[0]!)).toBe(true)
    expect(matchesGlob('src/lib/b.ts', globs[0]!)).toBe(true)
    expect(matchesGlob('src/lib/ab.ts', globs[0]!)).toBe(false)
  })

  // picomatch (vitest's globs) and Node's glob throw on a pattern over 64 KiB. The spec set's one brace was 30 KB
  // (2026-12-09), and it grows with the core.
  it('splits paths a glob of at most 64 KiB cannot hold', () => {
    const paths = Array.from({ length: 3000 }, (_, i) => `lib/some/folder/file${i}.spec.ts`)
    const globs = braceGlob(paths)
    expect(globs.length).toBeGreaterThan(1)
    const held = globs.map((glob) => (glob.startsWith('src/{') ? glob.slice(5, -1).split(',') : [glob.slice(4)]))
    expect(held.flat()).toEqual(paths)
    globs.forEach((glob, i) => {
      expect(glob.length).toBeLessThanOrEqual(64 * 1024)
      expect(matchesGlob(`src/${held[i]!.at(-1)}`, glob)).toBe(true)
    })
  })

  // vitest's coverage finds the untested files of coverage.include with tinyglobby, which adds `/**` to a glob that
  // does not end in `*`: a brace of 64 KiB less 2 throws there.
  it('leaves room for the /** vitest\'s coverage adds', () => {
    const twoPaths = (glob: number) => ['lib/a.ts', `lib/${'x'.repeat(glob - 'src/{lib/a.ts,lib/.ts}'.length)}.ts`]
    const longest = braceGlob(twoPaths(64 * 1024 - 3))
    expect(longest).toHaveLength(1)
    expect(longest[0]).toHaveLength(64 * 1024 - 3)
    expect(() => matchesGlob('src/lib/a.ts', `${longest[0]}/**`)).not.toThrow()
    const over = twoPaths(64 * 1024 - 2)
    expect(braceGlob(over)).toEqual(over.map((path) => `src/${path}`))
  })
})

describe('coreThresholds', () => {
  const gap: Gap = { statements: 1, branches: 1, functions: 0, lines: 1 }
  const listed = ['core/x.ts', 'lib/a.ts', 'lib/b.ts', 'lib/c.ts']

  it('holds core/, services/ and every listed file outside the baseline at 100%', () => {
    expect(coreThresholds(listed, { 'lib/b.ts': gap })).toEqual({
      'src/core/**/*.ts': FULL,
      'src/services/**/*.ts': FULL,
      'src/{lib/a.ts,lib/c.ts}': FULL,
    })
  })

  it('names one file outside the baseline by its plain path', () => {
    expect(coreThresholds(listed, { 'lib/b.ts': gap, 'lib/c.ts': gap })).toEqual({
      'src/core/**/*.ts': FULL,
      'src/services/**/*.ts': FULL,
      'src/lib/a.ts': FULL,
    })
  })

  it('has no third key when every file outside core/ and services/ is baselined', () => {
    expect(coreThresholds(listed, { 'lib/a.ts': gap, 'lib/b.ts': gap, 'lib/c.ts': gap })).toEqual({
      'src/core/**/*.ts': FULL,
      'src/services/**/*.ts': FULL,
    })
  })
})

describe('readBaseline', () => {
  const name = 'coverage-baseline.core.json'
  function read(json: string): Record<string, Gap> {
    return inTempDir((dir) => {
      const file = join(dir, name)
      writeFileSync(file, json)
      return readBaseline(file)
    })
  }

  it('reads each file\'s uncovered counts', () => {
    expect(read('{\n"lib/a.ts": {"statements": 2, "branches": 1, "functions": 0, "lines": 2}\n}\n')).toEqual({
      'lib/a.ts': { statements: 2, branches: 1, functions: 0, lines: 2 },
    })
  })

  it.each([
    ['not an object', '[]'],
    ['not JSON', 'lib/a.ts'],
    ['a missing metric', '{"lib/a.ts": {"statements": 2, "branches": 1, "functions": 0}}'],
    ['a negative count', '{"lib/a.ts": {"statements": -1, "branches": 1, "functions": 0, "lines": 2}}'],
    ['a fraction', '{"lib/a.ts": {"statements": 1.5, "branches": 1, "functions": 0, "lines": 2}}'],
  ])('refuses %s, naming the file', (_, json) => {
    expect(() => read(json)).toThrow(name)
  })
})

describe('checkBaseline', () => {
  const gap: Gap = { statements: 1, branches: 1, functions: 0, lines: 1 }
  const listed = ['core/x.ts', 'lib/a.ts', 'lib/b.ts', 'services/y.ts']

  it('takes listed files outside core/ and services/, in order, each with something uncovered', () => {
    expect(checkBaseline(listed, { 'lib/a.ts': gap, 'lib/b.ts': gap })).toEqual([])
  })

  it('refuses a file the list does not hold', () => {
    expect(checkBaseline(listed, { 'lib/a.ts': gap, 'lib/z.ts': gap })).toEqual([
      'lib/z.ts is not in architecture.coreFiles.txt: delete its entry.',
    ])
  })

  it('refuses a file under core/ or services/', () => {
    expect(checkBaseline(listed, { 'core/x.ts': gap, 'services/y.ts': gap })).toEqual([
      'core/x.ts stays at 100%: delete its entry.',
      'services/y.ts stays at 100%: delete its entry.',
    ])
  })

  it('refuses an entry with nothing uncovered', () => {
    expect(checkBaseline(listed, { 'lib/a.ts': { statements: 0, branches: 0, functions: 0, lines: 0 } })).toEqual([
      'lib/a.ts has full coverage: delete its entry.',
    ])
  })

  it('refuses entries out of order', () => {
    expect(checkBaseline(listed, { 'lib/b.ts': gap, 'lib/a.ts': gap })).toEqual([
      'Keep coverage-baseline.core.json in order, each file once.',
    ])
  })

  it('takes the real list and baseline', () => {
    expect(checkBaseline(readPathList(join(srcDir, CORE_FILES)), readBaseline(join(cliDir, CORE_BASELINE)))).toEqual([])
  })
})

describe('the core gate\'s config', () => {
  type Thresholds = Record<string, unknown> & { perFile?: boolean }
  type CoreConfig = {
    test: { include: string[]; coverage: { include: string[]; exclude: string[]; thresholds: Thresholds } }
  }

  it('measures every listed file, runs every guarding spec, and holds at 100% each file outside the baseline', async () => {
    const config = (await import('../../vitest.core.config.js' as string) as { default: CoreConfig }).default
    const { include: specGlobs, coverage } = config.test
    const listed = readPathList(join(srcDir, CORE_FILES))
    const specs = readPathList(join(srcDir, CORE_SPECS))
    const baseline = readBaseline(join(cliDir, CORE_BASELINE))
    const percentGlobs = Object.keys(coverage.thresholds).filter((key) => key !== 'perFile')
    // The files each glob matches on disk, walked once: matchesGlob expands a brace of hundreds of paths at each call,
    // 18 s for this case. fs.globSync's matching is matchesGlob's.
    const matched = (globs: readonly string[]) =>
      new Set(globs.flatMap((glob) => globSync(glob, { cwd: cliDir })).map((file) => file.replaceAll('\\', '/')))
    const excluded = matched(coverage.exclude)
    const measured = new Set([...matched(coverage.include)].filter((file) => !excluded.has(file)))
    const atFull = matched(percentGlobs)

    const outsideCore = listed.find((path) => !path.startsWith('core/') && !path.startsWith('services/'))
    expect(outsideCore).toBeDefined()
    for (const path of listed) {
      const file = `src/${path}`
      expect(measured.has(file), `${file} is measured`).toBe(path !== 'core/main.ts')
      if (path === 'core/main.ts') continue
      expect(atFull.has(file), `${file} has a 100% threshold`).toBe(!(path in baseline))
    }
    for (const key of Object.keys(baseline)) {
      expect(measured.has(`src/${key}`), `src/${key} is measured`).toBe(true)
    }

    const run = matched(specGlobs)
    for (const path of specs) expect(run.has(`src/${path}`), `src/${path} runs`).toBe(true)
    expect(specGlobs.some((glob) => matchesGlob('src/core/x.spec.ts', glob))).toBe(true)

    expect(coverage.thresholds.perFile).toBe(true)
    for (const metric of ['statements', 'branches', 'functions', 'lines']) {
      expect(coverage.thresholds, 'no global threshold: vitest applies it to every file').not.toHaveProperty(metric)
    }
    for (const glob of percentGlobs) expect(coverage.thresholds[glob]).toEqual(FULL)
  })

  it('checks the spec list as vitest starts the gate, not as a spec imports its config', async () => {
    type Hooked = { plugins?: { config?: () => void }[] }
    const assertCoreSpecsCurrent = vi.fn()
    vi.resetModules()
    vi.doMock('./coreSpecs.js', () => ({ assertCoreSpecsCurrent }))
    try {
      const config = (await import('../../vitest.core.config.js' as string) as { default: Hooked }).default
      expect(assertCoreSpecsCurrent).not.toHaveBeenCalled()
      for (const plugin of config.plugins ?? []) plugin.config?.()
      expect(assertCoreSpecsCurrent).toHaveBeenCalledExactlyOnceWith(srcDir)
    } finally {
      vi.doUnmock('./coreSpecs.js')
      vi.resetModules()
    }
  })
})
