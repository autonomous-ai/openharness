import { join } from 'node:path'
import type { Reporter } from 'vitest/node'
import { CORE_BASELINE, METRICS, type Gap } from './coreGate.js'

/** The part of istanbul's coverage map that vitest hands `onCoverage`. */
type CoverageMap = {
  files(): string[]
  fileCoverageFor(file: string): { toSummary(): { data: Record<keyof Gap, { total: number; covered: number }> } }
}

/**
 * Holds each file of coverage-baseline.core.json to its uncovered counts in test:core (#4903). vitest's thresholds
 * are percentages, and a percentage lets a file take in more uncovered code while it holds or rises (more covered code
 * beside it); a count does not. This run's coverage exists only here, so the reporter, not a later step, fails it.
 */
export class CoreGateReporter implements Reporter {
  constructor(
    private readonly baseline: Record<string, Gap>,
    private readonly cliDir: string,
  ) {}

  onCoverage(coverage: unknown): void {
    const map = coverage as CoverageMap
    // vitest keys the map by its own absolute paths, with forward slashes on every platform.
    const measured = new Map(map.files().map((file) => [file.replaceAll('\\', '/'), file]))
    const problems: string[] = []
    for (const [key, entry] of Object.entries(this.baseline)) {
      const file = measured.get(join(this.cliDir, 'src', key).replaceAll('\\', '/'))
      if (file === undefined) {
        problems.push(`${key} was not measured: it must stay in the coverage include.`)
        continue
      }
      const data = map.fileCoverageFor(file).toSummary().data
      const uncovered = METRICS.map((metric) => [metric, data[metric].total - data[metric].covered] as const)
      if (uncovered.every(([, count]) => count === 0)) {
        problems.push(`${key} has full coverage now: delete its entry from ${CORE_BASELINE}.`)
        continue
      }
      for (const [metric, count] of uncovered) {
        if (count > entry[metric]) {
          problems.push(
            `${key} has ${count} uncovered ${metric}, its entry allows ${entry[metric]}: cover the new code; the baseline never grows.`,
          )
        }
      }
    }
    if (problems.length === 0) return
    for (const problem of problems) process.stderr.write(`ERROR: ${problem}\n`)
    process.exitCode = 1
  }
}
