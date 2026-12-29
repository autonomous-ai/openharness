import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Gap } from './coreGate.js'
import { CoreGateReporter } from './coreGateReporter.js'

const cliDir = '/repo/cli'
const file = join(cliDir, 'src', 'lib/a.ts')
// Measured at 20 lines, 18 covered (90%), with 2 statements, 2 branches and a function uncovered.
const entry: Gap = { statements: 2, branches: 2, functions: 1, lines: 2 }
type Totals = { total: number; covered: number }
const atEntry: Record<keyof Gap, Totals> = {
  statements: { total: 30, covered: 28 },
  branches: { total: 10, covered: 8 },
  functions: { total: 5, covered: 4 },
  lines: { total: 20, covered: 18 },
}

/** The part of istanbul's coverage map vitest hands a reporter's onCoverage. */
function coverageMap(files: Record<string, Record<keyof Gap, Totals>>) {
  return {
    files: () => Object.keys(files),
    fileCoverageFor: (name: string) => ({ toSummary: () => ({ data: files[name]! }) }),
  }
}

describe('CoreGateReporter', () => {
  let exitCode: typeof process.exitCode
  let errors: string[]

  beforeEach(() => {
    exitCode = process.exitCode
    process.exitCode = undefined
    errors = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      errors.push(String(chunk))
      return true
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = exitCode
  })

  function report(data: Record<string, Record<keyof Gap, Totals>>): void {
    new CoreGateReporter({ 'lib/a.ts': entry }, cliDir).onCoverage(coverageMap(data))
  }

  // A percentage holds or rises here; the count shows the new uncovered line.
  it.each([
    ['at the same percentage', { total: 30, covered: 27 }],
    ['at a higher percentage', { total: 40, covered: 37 }],
  ])('fails a file that took in more uncovered lines %s', (_, lines) => {
    report({ [file]: { ...atEntry, lines } })
    expect(errors).toEqual([
      'ERROR: lib/a.ts has 3 uncovered lines, its entry allows 2: cover the new code; the baseline never grows.\n',
    ])
    expect(process.exitCode).toBe(1)
  })

  it.each([
    ['as many uncovered as its entry', atEntry],
    ['fewer uncovered than its entry', { ...atEntry, lines: { total: 20, covered: 19 }, branches: { total: 10, covered: 9 } }],
  ])('passes a file with %s', (_, data) => {
    report({ [file]: data })
    expect(errors).toEqual([])
    expect(process.exitCode).toBeUndefined()
  })

  it('fails an entry whose file has full coverage now', () => {
    report({
      [file]: {
        statements: { total: 30, covered: 30 },
        branches: { total: 10, covered: 10 },
        functions: { total: 5, covered: 5 },
        lines: { total: 20, covered: 20 },
      },
    })
    expect(errors).toEqual(['ERROR: lib/a.ts has full coverage now: delete its entry from coverage-baseline.core.json.\n'])
    expect(process.exitCode).toBe(1)
  })

  it('fails an entry the run did not measure', () => {
    report({ [join(cliDir, 'src', 'lib/b.ts')]: atEntry })
    expect(errors).toEqual(['ERROR: lib/a.ts was not measured: it must stay in the coverage include.\n'])
    expect(process.exitCode).toBe(1)
  })
})

it('runs in test:core beside the default reporter, whose summary a receipt reads', async () => {
  type CoreConfig = { test: { reporters: unknown[] } }
  const config = (await import('../../vitest.core.config.js' as string) as { default: CoreConfig }).default
  expect(config.test.reporters).toHaveLength(3)
  expect(config.test.reporters).toContain('default')
  expect(config.test.reporters.filter((reporter) => reporter instanceof CoreGateReporter)).toHaveLength(1)
})
