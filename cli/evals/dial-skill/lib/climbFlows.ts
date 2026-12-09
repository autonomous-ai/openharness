// The climb's flows: one per engine, each with a nested val/ flow, and their _state.json files as `climb.mjs init`
// generates them. A climb flow is a flow whose state has a `climb` object; the runner reads only that it is there and
// `climb.hooks`.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { RunWindow } from './climbClock.js'
import { CLIMB_SEED, poolOf, splitOf } from './climbSplit.js'
import { TEMPT_TASKS } from './climbTempt.js'
import type { Usage } from './parse.js'
import { caseId, type Scenario } from './scenarios.js'
import { writeSummaries } from './summarize.js'

export const CLIMB_FLOWS = [{ flow: 'flow-climb', engine: 'claude' }, { flow: 'flow-codex-climb', engine: 'codex' }] as const

export interface Round {
  round: number
  started_at: string
  best_before: string
  spend_start: { flow: number; val: number } // round 1's is taken before round 0's base pass
  proposal: { model: string; usage: Usage; cost_usd: number } | null // its cost counts in spend_usd
  candidates: {
    variant: string; hypothesis: string; fault: string | null; train_mean: number | null; screened: boolean
    val_mean: number | null; lo90: number | null; needless: number | null; harm: number | null; kept: boolean
    why: string | null // the keep rule's reason for not keeping a validated candidate
    kept_by?: 'val gain' | 'fewer harms' | null // the way the keep rule kept it; absent in a round recorded before the second way
    // Absent in a round recorded before the gate, which reads as not gated.
    harms?: Record<string, number> | null // gated part case id → harms read; null until the gate has read the candidate
    gate?: string | null // gateFault's message, or extraFault's
    // Absent in a round recorded before the turn-1 bound.
    t1_extra?: number | null // turn-1 extra rings on the train need cases; null until the gate has read the candidate
  }[]
  best_val: { mean: number; needless: number; harm: number } | null
  best_after: string | null
  spend_usd: number
  ended_at: string | null
  narrated: boolean
}

export interface ClimbRecord {
  hooks?: string
  val?: string
  seed?: string
  tempt?: string[] // the tempt tasks' case ids, run part by part in train alone; absent is none
  window?: RunWindow
  resume_hours?: number
  best?: string
  rounds?: Round[]
  stopped?: { at: string; why: string } | null
  paused_until?: string | null
}

// What a person sets, and what the climb writes as it goes; the rest of a state is generated and must stay as init made
// it.
const UNCHECKED = ['window', 'resume_hours', 'best', 'rounds', 'stopped', 'paused_until']

/** A climb's hours: its window, and how long it waits after an account limit, at least an hour. Unset, it runs at any
 *  hour and waits an hour. */
export function climbSettings(c: ClimbRecord): { window: RunWindow; resumeHours: number } {
  const { window = 'any', resume_hours: resumeHours = 1 } = c
  if (window !== 'any' && window !== 'night') throw new Error("climb.window must be 'any' or 'night'")
  if (typeof resumeHours !== 'number' || !Number.isFinite(resumeHours) || resumeHours < 1) {
    throw new Error('climb.resume_hours must be a number of hours, at least 1')
  }
  return { window, resumeHours }
}

/** The files git tracks under `evalDir`, by their path in it with /. A file git ignores is none of a case's: a
 *  .DS_Store Finder left in a scenario folder made init report drift on a Mac. One listing for every folder, as
 *  climbStates asks for some 400. */
function trackedIn(evalDir: string): (dir: string) => string[] {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: evalDir, encoding: 'utf8', stdio: 'pipe', timeout: 10_000 }).split('\0').filter(Boolean)
  return (dir) => {
    const prefix = `${relative(evalDir, dir).split(sep).join('/')}/`
    return tracked.filter((path) => path.startsWith(prefix)).map((path) => join(evalDir, path))
  }
}

export const HOOK_FILES = ['hooks.json', 'harness-answers.json']

interface Answer { stop?: true; remind?: true; reason?: string }

/** The stop answer in the form CLI ships (flow/v14's): `reason`, the line that sends the agent back on an ask, which the
 *  fake prints beside the reminder of the agent's open cards (`remind`). */
function stopAnswerOf(file: string): { answers: Answer[]; stop: Answer & { reason: string } } {
  const answers = JSON.parse(readFileSync(file, 'utf8')) as Answer[]
  const stop = answers.find((answer) => answer.stop === true)
  if (typeof stop?.reason !== 'string') throw new Error(`${file} has no stop answer with a reason`)
  return { answers, stop: stop as Answer & { reason: string } }
}

/** The Stop text a Claude variant's runs get, its stop answer's reason: its own harness-answers.json's, or the climb's
 *  hooks'. */
export function stopTextOf(variantDir: string, hooksDir: string): string {
  const own = join(variantDir, 'harness-answers.json')
  return stopAnswerOf(existsSync(own) ? own : join(hooksDir, 'harness-answers.json')).stop.reason
}

/** The climb's harness-answers.json with `text` as its stop answer's reason, the reminder kept. Written as the climb's
 *  is, so the rest stays byte for byte. */
export function stopAnswers(hooksDir: string, text: string): string {
  const { answers, stop } = stopAnswerOf(join(hooksDir, 'harness-answers.json'))
  return `${JSON.stringify(answers.map((answer) => (answer === stop ? { ...answer, reason: text } : answer)), null, 2)}\n`
}

/** The hook files of `copy` that are there and differ from those in `hooks`: val's copy must run the climb's hooks. */
export function hooksDrift(hooks: string, copy: string): string[] {
  return HOOK_FILES.filter((name) => existsSync(join(copy, name)) && !readFileSync(join(copy, name)).equals(readFileSync(join(hooks, name))))
}

const holdoutOf = (engine: string): string => (engine === 'codex' ? 'flow-codex-holdout5' : 'flow-holdout5')

export function readState(flowDir: string): Record<string, any> {
  return JSON.parse(readFileSync(join(flowDir, '_state.json'), 'utf8'))
}

export function climbStates(evalDir: string, scenarios: Scenario[]): Record<string, Record<string, unknown>> {
  // harness_paths and the climb's folders are relative to cli/, where the runner runs, with / on every platform as the
  // committed states have them.
  const cliDir = join(evalDir, '..', '..')
  const cliPath = (path: string): string => relative(cliDir, path).split(sep).join('/')
  const filesIn = trackedIn(evalDir)
  const scenarioFiles = (ids: string[]): string[] => ids.flatMap((id) => filesIn(join(evalDir, 'scenarios', id))).map(cliPath)
  const { train, val } = splitOf(poolOf(evalDir), scenarios)
  const states: Record<string, Record<string, unknown>> = {}
  for (const { flow, engine } of CLIMB_FLOWS) {
    const holdout = holdoutOf(engine)
    const { harness_sha: _sha, ...base } = readState(join(evalDir, holdout))
    // holdout5's own scenario files are replaced by the pool's, and its v10 hooks by the climb's own.
    const own = new Set([
      ...scenarioFiles((base.test_ids as string[]).map((id) => id.replace(/\.(claude|codex)$/, ''))),
      ...(existsSync(join(evalDir, holdout, 'v10')) ? filesIn(join(evalDir, holdout, 'v10')).map(cliPath) : []),
    ])
    const inherited = (base.harness_paths as string[]).filter((path) => !own.has(path))
    const ids = (of: string[]): string[] => of.map((id) => caseId(id, engine))
    // The runner opens no file outside a flow's folder, so val runs its own copy of the hooks (initFlow writes it).
    const stateOf = (name: string, trainIds: string[]): Record<string, unknown> => {
      const hooks = engine === 'claude' ? join(evalDir, name, 'hooks') : undefined
      const hookFiles = hooks ? HOOK_FILES.map((file) => cliPath(join(hooks, file))) : []
      const harnessPaths = [...new Set([...inherited, ...scenarioFiles([...train, ...val, ...TEMPT_TASKS]), ...hookFiles])].sort()
      const common = { ...base, train_ids: trainIds, val_ids: ids(val), test_ids: [], harness_paths: harnessPaths }
      return { ...common, climb: hooks ? { hooks: cliPath(hooks) } : {} }
    }
    const outer = stateOf(flow, ids(train))
    states[flow] = {
      ...outer,
      climb: {
        ...(outer.climb as ClimbRecord), val: cliPath(join(evalDir, flow, 'val')), seed: CLIMB_SEED,
        tempt: TEMPT_TASKS.map((id) => caseId(id, engine)), window: 'any', resume_hours: 1, best: 'baseline', rounds: [],
        stopped: null, paused_until: null,
      },
    }
    states[`${flow}/val`] = stateOf(`${flow}/val`, [])
  }
  return states
}

export function staticPart(state: Record<string, unknown>): Record<string, unknown> {
  const { harness_sha: _sha, ...rest } = state
  if (!rest.climb || typeof rest.climb !== 'object') return rest
  return { ...rest, climb: Object.fromEntries(Object.entries(rest.climb).filter(([key]) => !UNCHECKED.includes(key))) }
}

// The keys whose values differ, a climb key named within the climb, so a refusal says what to look at.
function differing(a: Record<string, any>, b: Record<string, any>, prefix = ''): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((key) => {
    if (isDeepStrictEqual(a[key], b[key])) return []
    const nested = key === 'climb' && !prefix && a[key] && b[key] && typeof a[key] === 'object' && typeof b[key] === 'object'
    return nested ? differing(a[key], b[key], 'climb.') : [`${prefix}${key}`]
  })
}

/** The keys in which a present state's generated part differs from what init generates. */
export function stateDrift(present: Record<string, unknown>, generated: Record<string, unknown>): string[] {
  return differing(staticPart(present), staticPart(generated))
}

// A person may approve the harness while the climb sleeps, writing harness_sha: the file is read again and only
// `climb` replaced. The rename keeps a climb killed mid-write from leaving half a state; the temp file is made new, so
// nothing already at its name, a link included, is written through.
export function writeClimb(flowDir: string, climb: ClimbRecord): void {
  const file = join(flowDir, '_state.json')
  const temp = join(flowDir, `_state.json.${process.pid}.tmp`)
  writeFileSync(temp, `${JSON.stringify({ ...readState(flowDir), climb }, null, 2)}\n`, { flag: 'wx' })
  renameSync(temp, file)
}

const titleOf = (flow: string, engine: string): string =>
  `${flow.endsWith('/val') ? 'Climb val' : 'Climb'}, ${engine === 'codex' ? 'Codex' : 'Claude Code'}`

const INTRO = {
  outer: "The climb's 74 train cases of the 98 read ones, in `crowd`: round 0 runs the shipped text, then each round\n"
    + "runs its candidates. The proposer reads these rows alone; val's 24 cases are in `val/`, kept local until the climb\n"
    + 'ends. `summarize.ts` writes the tables below from the rows.',
  val: "The climb's 24 val cases (14 need, 10 no-need), in `crowd`, which the keep rule reads. Kept local until the climb\n"
    + 'ends. `summarize.ts` writes the tables below from the rows.',
}

// holdout5's files carry the table markers summarize fills; the climb's take their body under a heading of their own.
function skeletonOf(evalDir: string, flow: string, engine: string, name: 'narrative.md' | 'metrics.md'): string {
  const text = readFileSync(join(evalDir, holdoutOf(engine), name), 'utf8')
  const title = titleOf(flow, engine)
  if (name === 'metrics.md') return `# ${title}: metrics${text.slice(text.indexOf('\n'))}`
  const intro = flow.endsWith('/val') ? INTRO.val : INTRO.outer
  return `# ${title}\n\n${intro}\n\n${text.slice(text.indexOf('## Status'))}`
}

/** `climb.mjs init` for one flow: writes its state when absent, and a val flow's copy of the outer flow's hooks; or
 *  returns the state keys and hook files in which the present ones differ from the generated ones and touches nothing;
 *  then starts any missing narrative.md or metrics.md and summarizes. */
export function initFlow(evalDir: string, flow: string, state: Record<string, unknown>): string[] {
  const dir = join(evalDir, flow)
  const hasState = existsSync(join(dir, '_state.json'))
  const copied = flow.endsWith('/val') && (state.climb as ClimbRecord | undefined)?.hooks
  const hooks = join(evalDir, dirname(flow), 'hooks')
  const drift = [
    ...(hasState ? stateDrift(readState(dir), state) : []),
    ...(copied ? hooksDrift(hooks, join(dir, 'hooks')).map((name) => `hooks/${name}`) : []),
  ]
  if (drift.length) return drift
  if (!hasState) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '_state.json'), `${JSON.stringify(state, null, 2)}\n`)
  }
  for (const name of copied ? HOOK_FILES : []) {
    if (existsSync(join(dir, 'hooks', name))) continue
    mkdirSync(join(dir, 'hooks'), { recursive: true })
    copyFileSync(join(hooks, name), join(dir, 'hooks', name))
  }
  const engine = state.engine === 'codex' ? 'codex' : 'claude'
  for (const name of ['narrative.md', 'metrics.md'] as const) {
    if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), skeletonOf(evalDir, flow, engine, name))
  }
  writeSummaries(dir)
  return []
}

const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex' }

/** The final check's stager (`climb.mjs stage`): the climb's best goes into the test flow's folder of the same name, its
 *  SKILL.md and, for Claude Code, the hooks that carry its Stop text with it. A folder already there with the same files
 *  is left as it is; one whose files differ is refused, for a person to decide. `flow` and `testFlow` are relative to
 *  `cliDir`. */
export function stageBest(cliDir: string, flow: string, testFlow: string): { variant: string; files: string[]; staged: boolean } {
  const state = readState(join(cliDir, flow))
  // A val flow has a climb object too, but no best of its own.
  if (!state.climb?.val) throw new Error(`${flow} is no climb flow: its _state.json has no climb.val`)
  const test = readState(join(cliDir, testFlow))
  // Only a climb flow's runner stages a variant's SKILL.md and hooks; any other runs the shipped text alone.
  if (!test.climb || typeof test.climb !== 'object') throw new Error(`${testFlow} is no climb flow: its _state.json has no climb object`)
  const engine = state.engine === 'codex' ? 'codex' : 'claude'
  const testEngine = test.engine === 'codex' ? 'codex' : 'claude'
  if (testEngine !== engine) throw new Error(`${testFlow} is a ${ENGINE_NAMES[testEngine]} flow, and the climb a ${ENGINE_NAMES[engine]} one`)
  const variant: string = (state.climb as ClimbRecord).best ?? 'baseline'
  // The test flow runs the shipped text as its own baseline.
  if (variant === 'baseline') throw new Error("the climb's best is the shipped base: no candidate to stage")
  // The climb names its candidates v<n>; any other name is a path the stage would copy from and write to.
  if (!/^v\d+$/.test(variant)) throw new Error(`the climb's best, '${variant}', names no candidate`)
  const from = join(cliDir, flow, variant)
  // `codex exec` runs no Stop hook, so a Codex best is its SKILL.md alone.
  const files = ['SKILL.md', ...(engine === 'claude' ? HOOK_FILES.filter((name) => existsSync(join(from, name))) : [])]
  const to = join(cliDir, testFlow, variant)
  // A test flow may hold a text of its own under a name the climb also gives (flow-climb-test's shipped v11): the best
  // cannot take that folder, and which is renamed is a person's choice.
  if (existsSync(join(to, 'SKILL.md')) && !readFileSync(join(to, 'SKILL.md')).equals(readFileSync(join(from, 'SKILL.md')))) {
    throw new Error(`${join(testFlow, variant)} holds another text than the climb's best, which has its name: a person renames one, then stages again`)
  }
  if (existsSync(to)) {
    // The test's rows sit beside the staged files, so only what would be staged, or would run beside it, is compared.
    const differ = ['SKILL.md', ...HOOK_FILES].filter((name) => {
      const want = files.includes(name) ? readFileSync(join(from, name)) : null
      const have = existsSync(join(to, name)) ? readFileSync(join(to, name)) : null
      return want && have ? !want.equals(have) : want !== have
    })
    if (differ.length) {
      throw new Error(`${join(testFlow, variant)} already holds other files than the climb's best (${differ.join(', ')}): a person decides`)
    }
    return { variant, files, staged: false }
  }
  // Written in a folder of its own, then renamed: a stage cut short leaves no variant with half its files.
  const temp = join(cliDir, testFlow, `.${variant}.${process.pid}.tmp`)
  mkdirSync(temp)
  try {
    for (const name of files) copyFileSync(join(from, name), join(temp, name))
    renameSync(temp, to)
  } catch (error) {
    // A stage that failed leaves nothing in the test flow, which is committed.
    rmSync(temp, { recursive: true, force: true })
    throw error
  }
  return { variant, files, staged: true }
}
