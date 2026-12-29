/**
 * `npm run eval:dial-apps`: runs tier A's spec, then tier B's e2e files, each writing its results to DIAL_EVAL_OUT, then
 * grades them together into one report (docs/plans/2026-11-21-dial-app-eval-design.md, "One command").
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scenariosFor } from './catalog.js'
import { BASELINE_PATH, SKIP_RATCHET_ENV, droppedKeys, grade, loadBaseline, tierAVerdict, tierBVerdict, updateBaseline } from './grade.js'
import { buildProSim, PRO_SIM_BIN, PRO_SIM_GAP, type ProSimBuilt, type ProSimGap } from './proSim.js'
import { REPORT_FILES, summary, writeReport } from './report.js'
import { readResults, RESULTS_FILE, resultsName, SOURCES } from './runner.js'
import { DEVICES, scenarioKey, SIM_BUILD_GAP, type Platform, type RunResults, type Scenario, type Tier } from './types.js'

const USAGE = 'usage: npm run eval:dial-apps -- [--tier a|b] [--update-baseline]'
const CLI_DIR = fileURLToPath(new URL('../../..', import.meta.url))
// Node runs Vitest's entry itself: `npx` is a .cmd on Windows, which needs a shell to start.
const VITEST = join(CLI_DIR, 'node_modules', 'vitest', 'vitest.mjs')
const FILES: Record<Tier, string[]> = {
  a: ['src/testing/dialAppEval/dialAppEval.spec.ts'],
  b: ['--config', 'vitest.e2e.config.ts', 'e2e/dialAppEvalClaude.e2e.ts', 'e2e/dialAppEvalChatgpt.e2e.ts',
    'e2e/dialAppEvalVscode.e2e.ts', 'e2e/dialAppEvalCursor.e2e.ts', 'e2e/dialAppEvalOrca.e2e.ts', 'e2e/dialAppEvalIterm.e2e.ts',
    'e2e/dialAppEvalHeldOut.e2e.ts'],
}
const NO_TIER_B_ON_WINDOWS = 'tier B is not run on Windows: its e2e files run on macOS and Linux only'
/** The end of a failed Pro sim compile's stderr, paths redacted, beside the report. */
const SIM_BUILD_FILE = 'pro-sim-build.txt'
const WRONG_SEND ='a voice prompt reached another session: stop and ask the PM before a baseline is written'
const PLATFORMS: readonly Platform[] = ['darwin', 'win32', 'linux']
/**
 * Upper-cased, as Windows' names have no case: a proxy in this shell would take the tiers' connections to their daemons
 * and fake backend through another host, which the network guard refuses. The eval reaches nothing past this machine.
 */
const PROXY_VARS: ReadonlySet<string> = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'])
/** Set by this command alone, from its own build: one left in the shell would stand for a build this run did not do. */
const PRO_SIM_VARS: ReadonlySet<string> = new Set([PRO_SIM_BIN, PRO_SIM_GAP])

export interface EvalDeps {
  exec(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number>
  buildProSim(): Promise<ProSimBuilt | ProSimGap>
  /** Where the tiers write their results and the report goes; a new temp folder when not given. */
  out?: string
  /** For this command's tests: the committed baseline otherwise. */
  baseline?: string
  platform: NodeJS.Platform
  log(line: string): void
}

/** Null for arguments it does not know: the command prints its usage. */
export function parseArgs(argv: string[]): { tiers: Tier[]; update: boolean } | null {
  let tiers: Tier[] = ['a', 'b']
  let update = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--update-baseline') update = true
    else if (arg === '--tier' && (argv[i + 1] === 'a' || argv[i + 1] === 'b')) tiers = [argv[++i] as Tier]
    else return null
  }
  return { tiers, update }
}

const ran = (results: RunResults, tier: Tier): boolean =>
  results.results.some((r) => r.tier === tier) || results.gaps.some((g) => g.tier === tier)
/** Each tier/platform/scenario the catalog runs now on each device, by its key: a scenario taken out of it may leave the
 *  baseline. */
export const catalogRuns = (tiers: readonly Tier[]): Map<string, Scenario> => new Map(tiers.flatMap((tier) =>
  PLATFORMS.flatMap((platform) => DEVICES.flatMap((device) => scenariosFor(tier, platform, device)
    .map((s) => [`${tier}/${platform}/${scenarioKey(device, s.id)}`, s] as const)))))

export async function main(argv: string[], deps: EvalDeps): Promise<number> {
  const args = parseArgs(argv)
  if (!args) {
    deps.log(USAGE)
    return 2
  }
  const tiers = deps.platform === 'win32' ? args.tiers.filter((t) => t !== 'b') : args.tiers
  const skipped = tiers.length < args.tiers.length ? [{ tier: 'b' as const, reason: NO_TIER_B_ON_WINDOWS }] : []
  if (tiers.length === 0) {
    deps.log(NO_TIER_B_ON_WINDOWS)
    return 1
  }

  // Absolute: the tiers run in cli/, which a relative folder would name otherwise.
  const out = resolve(deps.out ?? mkdtempSync(join(tmpdir(), 'dial-eval-')))
  mkdirSync(out, { recursive: true })
  // An earlier run's results would count as this run's, and hide a tier that wrote none; its report would stand for
  // this run's should this one end before writing its own.
  const reports: readonly string[] = [...Object.values(REPORT_FILES), SIM_BUILD_FILE]
  for (const name of readdirSync(out)) if (RESULTS_FILE.test(name) || reports.includes(name)) rmSync(join(out, name))
  deps.log(`results and report: ${out}`)

  // Built once here for tier A's spec, which finds one of PRO_SIM_BIN and PRO_SIM_GAP set and builds nothing.
  const sim = tiers.includes('a') ? await deps.buildProSim() : null
  // The build's own output tail, for whoever fixes it here: the report keeps the reason alone, and a log line never
  // carries process output (architecture.failureLogs.spec.ts), so it goes to a file beside the report.
  if (sim && 'reason' in sim && 'detail' in sim && typeof sim.detail === 'string') {
    writeFileSync(join(out, SIM_BUILD_FILE), sim.detail)
    deps.log('Pro sim build output: pro-sim-build.txt in the results folder')
  }
  // The ratchet is judged here, from every tier's results at once, so a tier's vitest failing is never the ratchet.
  const env = {
    ...Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => !PROXY_VARS.has(name.toUpperCase()) && !PRO_SIM_VARS.has(name.toUpperCase()))),
    DIAL_EVAL_OUT: out, [SKIP_RATCHET_ENV]: '1',
    ...(sim === null ? {} : 'bin' in sim ? { [PRO_SIM_BIN]: sim.bin } : { [PRO_SIM_GAP]: sim.reason }),
  }
  const failed: Tier[] = []
  for (const tier of tiers) {
    const code = await deps.exec(process.execPath, [VITEST, 'run', ...FILES[tier]], env)
    if (code !== 0) {
      failed.push(tier)
      deps.log(`tier ${tier}: vitest exited ${code}`)
    }
  }
  // A file a tier did not write lost its scenarios: an update from the rest would drop their baseline entries.
  const unwritten = tiers.flatMap((tier) => SOURCES[tier].map(resultsName)).filter((name) => !existsSync(join(out, name)))

  const results = readResults(out)
  const baselinePath = deps.baseline ?? BASELINE_PATH
  const baseline = loadBaseline(baselinePath)
  // The binary's path is left out of the report: its temp folder can name the person. So is the build's output, logged
  // above: its reason says why.
  const proSim = sim === null ? null : 'bin' in sim ? { firmware: sim.firmware, commit: sim.commit }
    : { firmware: sim.firmware, commit: sim.commit, reason: sim.reason }
  const report = { ...grade(results, baseline), ...(skipped.length > 0 ? { skipped } : {}), ...(proSim ? { proSim } : {}) }
  deps.log(summary(report))
  writeReport(out, report)
  // The ratchet's verdict is printed, never fatal: the eval measures. The report above names the checks that changed.
  if (baseline) {
    const verdicts = [
      ...(tiers.includes('a') ? [['A', tierAVerdict(results, baseline)] as const] : []),
      ...(tiers.includes('b') ? [['B', tierBVerdict(results, baseline, deps.platform as Platform)] as const] : []),
    ]
    for (const [tier, verdict] of verdicts) if (!verdict.ok) deps.log(`tier ${tier} ratchet: off its baseline`)
  }

  const missing = tiers.filter((t) => !ran(results, t))
  for (const tier of missing) deps.log(`tier ${tier} wrote no results`)
  for (const name of unwritten) deps.log(`${name} was not written`)
  const code = failed.length > 0 || unwritten.length > 0 || missing.length > 0 || !report.gate.passed ? 1 : 0
  if (!args.update) return code
  if (!report.gate.passed) {
    // Each cause the gate failed on, by its own message: a sim fault is no wrong send.
    if (report.gate.wrongSends.length > 0) deps.log(WRONG_SEND)
    const faults = report.gate.simFaults?.length ?? 0
    if (faults > 0) deps.log(`no baseline written: the Pro sim faulted in ${faults} run${faults === 1 ? '' : 's'}`)
    return code
  }
  if (code !== 0) {
    deps.log('no baseline written: every tier must pass and write all its results')
    return code
  }
  // Every Pro run is then a gap, which an update would take as the Pro's run: its baseline would be erased.
  if (sim && 'reason' in sim) {
    deps.log(`no baseline written: ${SIM_BUILD_GAP}${sim.reason}`)
    return 1
  }
  // The baseline holds this checkout's firmware: one built from elsewhere would hold the Pro to that firmware's scores.
  if (sim && sim.firmware !== 'this checkout') {
    deps.log(`no baseline written: the Pro sim was built from ${sim.firmware}, not this checkout's firmware; unset it to update`)
    return 1
  }
  const dropped = droppedKeys(baseline, results, tiers, catalogRuns(tiers))
  if (dropped.length > 0) {
    deps.log(`no baseline written: these checks of scenarios still in the catalog, with no gap, are not in this run: ${dropped.join(', ')}`)
    return 1
  }
  writeFileSync(baselinePath, `${JSON.stringify(updateBaseline(baseline, results, tiers), null, 2)}\n`)
  deps.log('baseline written')
  return 0
}

const realDeps: EvalDeps = {
  exec: (cmd, args, env) => new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd: CLI_DIR, env, stdio: 'inherit' })
    child.once('error', fail)
    child.once('exit', (code) => done(code ?? 1))
  }),
  buildProSim: () => buildProSim(),
  ...(process.env.DIAL_EVAL_OUT ? { out: process.env.DIAL_EVAL_OUT } : {}),
  platform: process.platform,
  log: (line) => { console.log(line) },
}

// Node names this module by its real path: started through a symlink (a linked checkout), argv[1] is the link's.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2), realDeps)
}
