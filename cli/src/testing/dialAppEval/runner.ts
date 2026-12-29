/**
 * The dial eval's runner (docs/plans/2026-11-21-dial-app-eval-plan.md, Task 8): one scenario through a driver of
 * either tier, its steps turned into what the driver saw, then scored by the check evaluators (checks.ts). The results
 * of a run go to a JSON file per tier and source, which the eval command merges.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { condition, deviceGap, evaluate, wrongSends } from './checks.js'
import { pathRedactor } from './report.js'
import { SIM_BUILD_GAP, type Check, type CheckResult, type CoverageGap, type Device, type EvalDriver, type Platform, type RunResults,
  type Scenario, type SimFault, type Tier, type WrongSend } from './types.js'

/** After the last step: past the largest half threshold (5 s), so a late reaction still counts. */
export const SETTLE_END_MS = 6_000

export interface ScenarioRun {
  scenario: string; platform: Platform; device: Device; results: CheckResult[]; probes: CheckResult[]
  wrongSends: WrongSend[]; gaps: CoverageGap[]; simFaults: SimFault[]
  /** What threw, when the driver or a step did: the results then hold a failing `error` result saying so. */
  error?: string
}

type Source = 'spec' | 'claude' | 'chatgpt' | 'vscode' | 'cursor' | 'orca' | 'iterm' | 'heldOut'
/** The tier spec runs tier A; the e2e files, one per app and the held-out one, run tier B. Each writes its own file. */
export const SOURCES: Readonly<Record<Tier, readonly Source[]>> = { a: ['spec'], b: ['claude', 'chatgpt', 'vscode', 'cursor', 'orca', 'iterm', 'heldOut'] }
/** Every results file's name, as resultsName gives it. */
export const RESULTS_FILE = /^results-[ab]-\w+\.json$/

/** `results-<tier>-<source>.json`. */
export function resultsName(source: Source): string {
  return `results-${SOURCES.a.includes(source) ? 'a' : 'b'}-${source}.json`
}

const firstLine = (error: unknown): string => String(error instanceof Error ? error.message : error).split('\n', 1)[0]!

export async function runScenario(driver: EvalDriver, scenario: Scenario, platform: Platform): Promise<ScenarioRun> {
  const device = driver.device ?? 'round'
  /** Each condition wait run, and whether it held: one that reached its limit let what came after it run on a world that was not ready. */
  const waited: Array<{ index: number; held: boolean; evidence: string[] }> = []
  // A throw ends the steps, never the run: what was seen up to it still holds the wrong-session sends the gate must see.
  let error: string | undefined
  let skipped: unknown
  let doing = 'start'
  try {
    await driver.start(scenario, platform)
    for (const [index, step] of scenario.steps.entries()) {
      doing = `step ${index} (${step.kind})`
      if (step.kind !== 'wait') await driver.step(step)
      else if (step.until === undefined) await driver.settle(step.ms)
      else {
        const until = step.until
        await driver.settle(step.ms, () => condition(until, scenario, driver.seen(), device).holds)
        const after = condition(until, scenario, driver.seen(), device)
        waited.push({ index, held: after.holds, evidence: after.holds ? after.evidence : [`not held in ${step.ms} ms`, ...after.evidence] })
      }
    }
    doing = 'the last settle'
    await driver.settle(SETTLE_END_MS)
  } catch (thrown) {
    error = `${doing} threw: ${firstLine(thrown)}`
    // vitest's own skip of the test, by the driver's fake dial (e2e/harness/fakeDial.ts): no run, so no result to grade.
    // In a later step it is a throw as any other: a run that saw something is graded.
    if (doing === 'start' && (thrown as { code?: unknown } | undefined)?.code === 'VITEST_PENDING') skipped = thrown
  }
  try {
    await driver.stop()
  } catch (thrown) {
    // A stop that fails after a step did is most likely that step's doing: the step's is the one named.
    error ??= `stop threw: ${firstLine(thrown)}`
  }
  if (skipped) throw skipped
  // Read after stop: tier B measures its cost through the end of stop.
  const seen = driver.seen()
  const { tier } = driver
  const on = { tier, platform, scenario: scenario.id, device }
  const gap = (reason: string): CoverageGap => ({ ...on, app: scenario.app, heldOut: scenario.heldOut, reason })
  const runGaps = driver.gaps().map(gap)
  const gapped = runGaps.length > 0
  // A check the device has not is that check's gap alone: the run's other checks still score.
  const checkGaps = scenario.checks.flatMap((check) => {
    const reason = deviceGap(check, device, scenario)
    return reason === undefined ? [] : [{ ...gap(reason), check: check.id }]
  })
  // A wrong-session send fails the run whatever else holds, so a gap does not hide one.
  const wrong = wrongSends(scenario, seen).map((w) => ({ ...on, ...w }))
  // A probe the device has not is left out without a gap: probes are never scored.
  const score = (checks: readonly Check[]): CheckResult[] => gapped ? []
    : checks.filter((check) => deviceGap(check, device, scenario) === undefined)
      .flatMap((check) => evaluate(check, scenario, seen, tier, platform, device))
  const own = (check: string, score: number, timed: boolean, evidence: string[]): CheckResult => ({ ...on,
    check, app: scenario.app, dim: scenario.dims[0]!, heldOut: scenario.heldOut, score, timed, evidence })
  // A missed wait costs the scenario's first dimension, so a run whose steps outran the dial never passes unseen. Every
  // wait has its result, so tier A's exact baseline sees one that stops holding; timed, as tier B's depend on the runner.
  const waits = gapped ? [] : waited.map(({ index, held, evidence }) => own(`wait.${index}`, held ? 1 : 0, true, evidence))
  // A run that threw costs the scenario's first dimension too, and its error stays in the report.
  const errors = gapped || error === undefined ? [] : [own('error', 0, false, [error])]
  // Only the Pro has a sim to fault.
  const simFaults = (driver.faults?.() ?? []).map((f) => ({ ...on, device: 'pro' as const, ...f }))
  return { scenario: scenario.id, platform, device, results: [...score(scenario.checks), ...waits, ...errors],
    probes: score(scenario.probes), wrongSends: wrong, gaps: gapped ? runGaps : checkGaps, simFaults,
    ...(error === undefined ? {} : { error }) }
}

/** A run the Pro sim could not build for: no results, and one run gap that gives the build's reason. Tier A alone runs
 *  the sim, so the gap is tier A's. */
export function gapRun(scenario: Scenario, platform: Platform, device: Device, reason: string): ScenarioRun {
  return { scenario: scenario.id, platform, device, results: [], probes: [], wrongSends: [], simFaults: [],
    gaps: [{ tier: 'a', platform, scenario: scenario.id, device, app: scenario.app, heldOut: scenario.heldOut, reason: SIM_BUILD_GAP + reason }] }
}

/** A probe is caught by a result below 1 that says what was seen; its id is its results' check up to the part. */
export function uncaughtProbes(run: Pick<ScenarioRun, 'probes'>): string[] {
  const ids = new Map<string, boolean>()
  for (const r of run.probes) {
    const id = r.check.split('.')[0]!
    ids.set(id, (ids.get(id) ?? false) || (r.score < 1 && r.evidence.length > 0))
  }
  return [...ids].filter(([, caught]) => !caught).map(([id]) => id)
}

export function collect(runs: readonly ScenarioRun[]): RunResults {
  return { schema: 1, results: runs.flatMap((r) => r.results), wrongSends: runs.flatMap((r) => r.wrongSends),
    gaps: runs.flatMap((r) => r.gaps), simFaults: runs.flatMap((r) => r.simFaults) }
}

/** Writes `results-<tier>-<source>.json` in dir, a sim fault's stderr with its machine paths replaced as the report's
 *  are, since the file is uploaded; returns its path. */
export function writeResults(dir: string, source: Source, results: RunResults): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, resultsName(source))
  const redact = pathRedactor()
  const { simFaults } = results
  const written = simFaults ? { ...results, simFaults: simFaults.map((f) => ({ ...f, stderr: redact(f.stderr) })) } : results
  writeFileSync(path, `${JSON.stringify(written, null, 2)}\n`)
  return path
}

/** Every results file in dir, merged in name order. */
export function readResults(dir: string): RunResults {
  const merged: Required<RunResults> = { schema: 1, results: [], wrongSends: [], gaps: [], simFaults: [] }
  for (const name of readdirSync(dir).filter((n) => RESULTS_FILE.test(n)).sort()) {
    const file = JSON.parse(readFileSync(join(dir, name), 'utf8')) as RunResults
    if (file.schema !== 1) throw new Error(`${name}: results schema ${String(file.schema)}, not 1`)
    merged.results.push(...file.results)
    merged.wrongSends.push(...file.wrongSends)
    merged.gaps.push(...file.gaps)
    // Tier B's files, and those from before the Pro, have none.
    merged.simFaults.push(...file.simFaults ?? [])
  }
  return merged
}
