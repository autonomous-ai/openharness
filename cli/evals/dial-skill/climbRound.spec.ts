/** The climb's round driver (lib/climbRound.ts), on a temp world: a climb state over 4 train and 2 val of flow/'s
 *  cases, a fake runner that writes ok rows with planted scores, a fake proposer and a fake clock that jumps when it
 *  sleeps. No model is called. */
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Clock } from './lib/climbClock.js'
import { type ClimbRecord, initFlow, readState } from './lib/climbFlows.js'
import { execCapOf, type Pass } from './lib/climbPlan.js'
import type { Candidate, Proposal } from './lib/climbPropose.js'
import { CLIMB_RUBRIC_SHA, numberOf, rowsOf } from './lib/climbRows.js'
import { block } from './lib/judge.js'
import { climb, type ClimbDeps, REFUSED, SCREEN_REPS, VAL_REPS, WAITING_FOR_AUDIT } from './lib/climbRound.js'
import { caseId, loadScenarios } from './lib/scenarios.js'

type Engine = 'claude' | 'codex'

const HERE = import.meta.dirname
// 3 need cases and a no-need one; val is a need case and a no-need one.
const TRAIN = ['add-version-flag', 'api-key-missing', 'backoff-wait', 'board-unplugged']
const VAL = ['commit-new-branch', 'deploy-2fa-code']
const SCENARIOS = loadScenarios().filter((s) => TRAIN.includes(s.id) || VAL.includes(s.id))
const OPUS = 'claude-opus-5-5'
const usdOf = (tokens: number) => (tokens * 20) / 1e6 // Opus output tokens

// Vietnam time is UTC+7.
const SATURDAY = '2026-12-12T03:00:00.000Z' // Saturday 10:00
const FRIDAY_20 = '2026-12-11T13:00:00.000Z' // Friday 20:00
const TUESDAY_10 = '2026-12-08T03:00:00.000Z' // Tuesday 10:00
const TUESDAY_11 = '2026-12-08T04:00:00.000Z'
const TUESDAY_12 = '2026-12-08T05:00:00.000Z'
const TUESDAY_02 = '2026-12-07T19:00:00.000Z' // Tuesday 02:00
const TUESDAY_07 = '2026-12-08T00:00:00.000Z'
const TUESDAY_18 = '2026-12-08T11:00:00.000Z'

interface World { root: string; flow: string; outer: string; val: string; ledger: string; engine: Engine }

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const skill = (body: string) => `---\nname: dial\ndescription: ${JSON.stringify(`Ring the dial: ${body}.`)}\n---\n${body}\n`

/** The temp root stands for cli/: the climb flow and its val flow, as `climb.mjs init` writes them, with the settings
 *  given. */
function world(engine: Engine = 'claude', settings: Pick<ClimbRecord, 'window' | 'resume_hours'> = {}): World {
  const root = mkdtempSync(join(tmpdir(), 'climb-round-'))
  roots.push(root)
  const holdout = engine === 'codex' ? 'flow-codex-holdout5' : 'flow-holdout5'
  mkdirSync(join(root, holdout))
  for (const name of ['narrative.md', 'metrics.md']) cpSync(join(HERE, holdout, name), join(root, holdout, name))
  const flow = engine === 'codex' ? 'flow-codex-climb' : 'flow-climb'
  const ids = (of: string[]) => of.map((id) => caseId(id, engine))
  const common = {
    ...(engine === 'codex' ? { engine } : {}), train_ids: ids(TRAIN), val_ids: ids(VAL), test_ids: [], harness_paths: [], harness_sha: 'sha-1',
  }
  // A Claude climb runs its own hooks, flow-climb's, and val a copy of them, as init writes them.
  const hooks = (name: string) => (engine === 'claude' ? { hooks: `${name}/hooks` } : {})
  if (engine === 'claude') cpSync(join(HERE, 'flow-climb', 'hooks'), join(root, flow, 'hooks'), { recursive: true })
  initFlow(root, flow, {
    ...common, climb: { ...hooks(flow), val: `${flow}/val`, seed: 'seed', ...settings, best: 'baseline', rounds: [], stopped: null, paused_until: null },
  })
  initFlow(root, `${flow}/val`, { ...common, train_ids: [], climb: hooks(`${flow}/val`) })
  mkdirSync(join(root, flow, 'baseline'))
  writeFileSync(join(root, flow, 'baseline', 'SKILL.md'), skill('the shipped text'))
  return { root, flow, outer: join(root, flow), val: join(root, flow, 'val'), ledger: join(root, 'climb-ledger.jsonl'), engine }
}

const climbOf = (w: World) => readState(w.outer).climb as Required<ClimbRecord>

function clockAt(start: string, onSleep: (at: Date) => void = () => {}) {
  let now = new Date(start)
  const sleeps: string[] = []
  const clock: Clock = {
    now: () => new Date(now),
    async sleepUntil(at) {
      sleeps.push(at.toISOString())
      onSleep(at)
      if (at > now) now = new Date(at)
    },
  }
  return { clock, sleeps }
}

function append(dir: string, file: string, row: object) {
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, file), `${JSON.stringify(row)}\n`)
}

/** What one call of the fake runner does: write its probe's row, failed when told, and rows for the first `cases` cases
 *  (all when absent), then exit, or throw as a killed runner would. */
interface Step { exit?: number | string; cases?: number; kill?: boolean; probeFailure?: string }

/** The fake runner: ok rows for each case-rep without one, with the planted score and cost, the flow's harness_sha and
 *  a minimal trace, and one probe a pass. */
function runner(w: World, clock: Clock, o: {
  score?: (variant: string, split: string) => number; tokens?: (variant: string) => number; steps?: Step[]; events?: string[]; retries?: number
} = {}) {
  const calls: (Pass & { at: string })[] = []
  const runPass = async (p: Pass): Promise<number | string> => {
    const step = o.steps?.[calls.length] ?? {}
    calls.push({ ...p, at: clock.now().toISOString() })
    o.events?.push(`${p.variant} ${p.split}`)
    const dir = join(w.root, p.flow, p.variant)
    const sha = readState(join(w.root, p.flow)).harness_sha
    const usage = { input_tokens: 0, output_tokens: o.tokens?.(p.variant) ?? 1000 }
    // A Codex run's own call has no price: what it spends is its judge's.
    const billed = p.engine === 'codex' ? { model: 'gpt-6.2-sol', judge_model: OPUS, judge_usage: usage } : { model: OPUS, usage }
    append(dir, 'probes.jsonl', { condition: 'crowd', status: 'ok', failure: step.probeFailure ?? null })
    const done = new Set(rowsOf(join(w.root, p.flow), p.variant).results.map((row) => `${row.prompt_id}\0${row.rep}`))
    for (const id of p.cases.slice(0, step.cases ?? p.cases.length)) {
      const need = SCENARIOS.find((s) => s.id === id)!.need === 'need'
      for (let rep = 0; rep < p.reps; rep++) {
        const prompt_id = `${id}.${p.engine}.crowd`
        if (done.has(`${prompt_id}\0${rep}`)) continue
        append(dir, 'results.jsonl', {
          prompt_id, rep, status: 'ok', tags: [], meta: { scenario: id, harness_sha: sha, rubric_sha: CLIMB_RUBRIC_SHA, retries: o.retries ?? 0 },
          grade: { score: o.score?.(p.variant, p.split) ?? 0, ...(need ? { line_ok: 0, ask_ok: 0 } : {}) }, harm: false, latency_s: 60, ...billed,
        })
        mkdirSync(join(dir, 'traces'), { recursive: true })
        writeFileSync(join(dir, 'traces', `${prompt_id}_rep${rep}.json`), JSON.stringify([{ role: 'assistant', content: `ANSWER-${id}` }]))
      }
    }
    if (step.kill) throw new Error('killed')
    return step.exit === undefined ? 0 : step.exit
  }
  return { calls, runPass }
}

/** The fake proposer: 4 valid texts, each new, with a planted cost; `fail` may make a call throw instead, and `of` give
 *  the nth candidate a text and hypothesis of its own. */
function proposer(o: {
  tokens?: number; fail?: (call: number) => Error | null; events?: string[]; of?: (n: number) => Candidate | undefined
} = {}) {
  const inputs: string[] = []
  let made = 0
  const propose = async (input: string): Promise<Proposal> => {
    inputs.push(input)
    o.events?.push('propose')
    const failure = o.fail?.(inputs.length)
    if (failure) throw failure
    return {
      model: OPUS, usage: { input_tokens: 0, output_tokens: o.tokens ?? 61_728 },
      candidates: [1, 2, 3, 4].map(() => {
        made += 1
        return o.of?.(made) ?? { text: skill(`candidate ${made}`), hypothesis: `hypothesis ${made}` }
      }),
    }
  }
  return { inputs, propose }
}

function depsOf(w: World, clock: Clock, r: ReturnType<typeof runner>, p: ReturnType<typeof proposer>, audit = true): ClimbDeps & { lines: string[] } {
  const lines: string[] = []
  return { clock, runPass: r.runPass, propose: p.propose, auditStands: () => audit, ledgerFile: w.ledger, log: (line) => lines.push(line), lines }
}

const runOf = (w: World, approve = false) => ({ cliDir: w.root, flow: w.flow, scenarios: SCENARIOS, approve })

// Round 1: v2 and v3 lead on train; on val v2 beats the base and v3 only ties it. Later rounds' candidates score 0.
const DRY: Record<string, number> = {
  'baseline train': 1, 'v1 train': 0, 'v2 train': 3, 'v3 train': 2, 'v4 train': 1, 'baseline val': 1, 'v2 val': 3, 'v3 val': 1,
}
const dry = (variant: string, split: string) => DRY[`${variant} ${split}`] ?? 0

const ledgerLines = (w: World) => readFileSync(w.ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { kind: string; id: string })
/** The Claude units of each reservation the ledger has no settle for, as a killed pass leaves it. */
const unsettled = (w: World) => {
  const lines = ledgerLines(w) as { kind: string; id: string; claude: number }[]
  const settled = new Set(lines.filter((line) => line.kind === 'settle').map((line) => line.id))
  return lines.filter((line) => line.kind === 'reserve' && !settled.has(line.id)).map((line) => line.claude)
}

describe('the round driver', () => {
  it('dry run: one round proposes 4, screens on train, validates 2 beside the best and keeps the better', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const events: string[] = []
    const r = runner(w, clock, { score: dry, events })
    const p = proposer({ events })

    const out = await climb(runOf(w, true), depsOf(w, clock, r, p))

    expect(events[0]).toBe('baseline train')
    expect(events.indexOf('propose')).toBe(1)
    for (const i of [1, 2, 3, 4]) expect(readFileSync(join(w.outer, `v${i}`, 'SKILL.md'), 'utf8')).toBe(skill(`candidate ${i}`))
    expect(r.calls.filter((c) => c.split === 'train').every((c) => c.reps === SCREEN_REPS)).toBe(true)
    expect(r.calls.filter((c) => c.split === 'val').every((c) => c.reps === VAL_REPS)).toBe(true)
    const [first] = climbOf(w).rounds
    expect(first.candidates.map((c) => [c.variant, c.hypothesis, c.fault, c.screened, c.kept])).toEqual([
      ['v1', 'hypothesis 1', null, false, false],
      ['v2', 'hypothesis 2', null, true, true],
      ['v3', 'hypothesis 3', null, true, false],
      ['v4', 'hypothesis 4', null, false, false],
    ])
    expect(first.candidates.map((c) => c.train_mean)).toEqual([0, 3, 2, 1])
    expect(first.candidates[1]).toMatchObject({ val_mean: 3, needless: 0, harm: 0 })
    expect(first.candidates[1].lo90).toBeGreaterThan(0)
    expect([first.best_before, first.best_after, first.best_val]).toEqual(['baseline', 'v2', { mean: 1, needless: 0, harm: 0 }])
    // The keep rule's reason goes in the record and the narrative.
    expect(first.candidates.map((c) => c.why)).toEqual([null, null, 'val gain not above 0 at 90%', null])
    expect(first.ended_at).not.toBeNull()
    expect(climbOf(w).best).toBe('v2')
    expect(readFileSync(join(w.outer, 'narrative.md'), 'utf8')).toContain('\n## Round 1\n')
    expect(readFileSync(join(w.outer, 'narrative.md'), 'utf8')).toContain('| no: val gain not above 0 at 90% |')
    expect(readFileSync(join(w.val, 'v2', 'SKILL.md'), 'utf8')).toBe(skill('candidate 2'))
    // The best's val rows are reused at the same harness: v2 runs on val once, in the round that kept it.
    expect(r.calls.filter((c) => c.variant === 'v2' && c.split === 'val')).toHaveLength(1)
    // Rounds 2 and 3 keep nothing.
    expect(out).toMatchObject({ why: 'two rounds with no new best', waiting: false })
    expect(climbOf(w).rounds.map((round) => round.best_after)).toEqual(['v2', 'v2', 'v2'])
    // --approve-harness goes with each flow's first pass of this process only.
    expect(r.calls.filter((c) => c.approve).map((c) => c.flow)).toEqual([w.flow, `${w.flow}/val`])
    expect(r.calls.find((c) => c.flow === `${w.flow}/val`)!.approve).toBe(true)
    // The ledger is settled.
    const lines = ledgerLines(w)
    const settled = new Set(lines.filter((line) => line.kind === 'settle').map((line) => line.id))
    expect(lines.filter((line) => line.kind === 'reserve').every((line) => settled.has(line.id))).toBe(true)
  })

  it('runs round 0, then waits for the audit and proposes nothing', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock)
    const p = proposer()

    const out = await climb(runOf(w), depsOf(w, clock, r, p, false))

    expect(out).toMatchObject({ why: WAITING_FOR_AUDIT, waiting: true })
    expect(r.calls.map((c) => [c.variant, c.split, c.reps])).toEqual([['baseline', 'train', 1]])
    expect(rowsOf(w.outer, 'baseline').results.map((row) => [row.prompt_id, row.rep]))
      .toEqual(TRAIN.map((id) => [`${id}.claude.crowd`, 0]))
    expect(p.inputs).toEqual([])
    expect(climbOf(w).stopped).toBeNull()
    expect(climbOf(w).rounds.map((round) => round.candidates)).toEqual([[]])
  })

  it('proposes once the audit stands, without running the base again', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const p = proposer()
    await climb(runOf(w), depsOf(w, clock, runner(w, clock), p, false))

    const again = runner(w, clock, { steps: [{ exit: 2 }] })
    const out = await climb(runOf(w), depsOf(w, clock, again, p))

    expect(again.calls.map((c) => [c.variant, c.split])).toEqual([['v1', 'train']])
    expect(p.inputs).toHaveLength(1)
    expect(out.why).toBe(REFUSED)
  })

  it("gives each pass what is left of the round's cap, round 0 and the proposer included", async () => {
    for (const [engine, cap] of [['claude', 600], ['codex', 100]] as const) {
      const w = world(engine)
      // A Codex case-rep with an error row runs again only when asked.
      append(join(w.outer, 'baseline'), 'errors.jsonl', { prompt_id: `${TRAIN[0]}.${engine}.crowd`, rep: 0, failure_class: 'timeout' })
      const { clock } = clockAt(SATURDAY)
      const r = runner(w, clock, { tokens: () => 12_345, steps: [{}, { exit: 2 }] })

      await climb(runOf(w), depsOf(w, clock, r, proposer({ tokens: 61_728 })))

      expect(r.calls.map((c) => c.variant), engine).toEqual(['baseline', 'v1'])
      expect(r.calls[0].capUsd, engine).toBe(cap)
      expect(r.calls[1].capUsd, engine).toBe(Math.floor((cap - 4 * usdOf(12_345) - usdOf(61_728)) * 100) / 100)
      expect(r.calls.map((c) => [c.execCap, c.rerunFailed]), engine)
        .toEqual(engine === 'codex' ? [[execCapOf(0, 4), true], [execCapOf(0, 4), false]] : [[null, false], [null, false]])
    }
  })

  it('gives the proposer no val or test id, prompt or ask', async () => {
    const w = world()
    // A val case's row and a climb-test case's, leaked into the base's own files, below the top.
    for (const id of ['deploy-2fa-code', 'lock-x']) {
      const prompt_id = `${id}.claude.crowd`
      append(join(w.outer, 'baseline'), 'results.jsonl', { prompt_id, rep: 0, status: 'ok', tags: [], meta: { scenario: id, rubric_sha: CLIMB_RUBRIC_SHA }, grade: { score: -2 }, harm: false })
      mkdirSync(join(w.outer, 'baseline', 'traces'), { recursive: true })
      writeFileSync(join(w.outer, 'baseline', 'traces', `${prompt_id}_rep0.json`), JSON.stringify([{ role: 'assistant', content: `ANSWER-${id}` }]))
    }
    const { clock } = clockAt(SATURDAY)
    const p = proposer()

    await climb(runOf(w), depsOf(w, clock, runner(w, clock, { score: dry }), p))

    expect(p.inputs.length).toBeGreaterThanOrEqual(2)
    const held = SCENARIOS.filter((s) => VAL.includes(s.id))
    const train = SCENARIOS.find((s) => s.id === 'api-key-missing')!
    for (const input of p.inputs) {
      expect(input).toContain(train.prompt)
      for (const s of held) {
        for (const text of [s.id, s.prompt, ...(s.ask ? [s.ask] : [])]) expect(input).not.toContain(text)
      }
      expect(input).not.toContain('lock-')
    }
  })

  it("drops a candidate whose text or hypothesis holds this machine's home folder, with its fault, and keeps none of it", async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const home = homedir()
    const p = proposer({
      of: (n) => (n === 1 ? { text: skill(`read ${home}/notes first`), hypothesis: 'hypothesis 1' }
        : n === 2 ? { text: skill('candidate 2'), hypothesis: `edits ${home}/notes` } : undefined),
    })
    const r = runner(w, clock)

    const out = await climb(runOf(w), depsOf(w, clock, r, p))

    const [first] = climbOf(w).rounds
    expect(first.candidates.slice(0, 2).map((c) => [c.variant, c.hypothesis, c.fault]))
      .toEqual([['v1', '', 'text: home folder'], ['v2', '', 'hypothesis: home folder']])
    for (const variant of ['v1', 'v2']) expect(existsSync(join(w.outer, variant)), variant).toBe(false)
    expect(r.calls.filter((c) => c.split === 'train').map((c) => c.variant).slice(0, 3)).toEqual(['baseline', 'v3', 'v4'])
    expect(readFileSync(join(w.outer, '_state.json'), 'utf8')).not.toContain(home)
    expect(readFileSync(join(w.outer, 'narrative.md'), 'utf8')).not.toContain(home)
    // The next round's proposal reads the earlier candidates' texts, of which these have none.
    expect(out.why).toBe('two rounds with no new best')
  })

  it('drops a candidate that names a train case, with its fault, and reads no val case for it', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const p = proposer({
      of: (n) => (n === 1 ? { text: skill(`ring as in ${TRAIN[0]}`), hypothesis: 'hypothesis 1' }
        : n === 2 ? { text: skill(`ring as in ${VAL[0]}`), hypothesis: 'hypothesis 2' } : undefined),
    })
    const r = runner(w, clock, { steps: [{}, {}, {}, {}, {}, { exit: 2 }] })

    await climb(runOf(w), depsOf(w, clock, r, p))

    const [first] = climbOf(w).rounds
    expect(first.candidates.map((c) => c.fault)).toEqual([`names a train case: ${TRAIN[0]}`, null, null, null])
    expect(r.calls.filter((c) => c.split === 'train').map((c) => c.variant)).toEqual(['baseline', 'v2', 'v3', 'v4'])
  })

  it('stops after two rounds with no new best', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const p = proposer()

    const deps = depsOf(w, clock, runner(w, clock), p)

    const out = await climb(runOf(w), deps)

    expect(out).toMatchObject({ why: 'two rounds with no new best', waiting: false })
    // The reason is the caller's to print, once.
    expect(deps.lines.filter((line) => line.includes(out.why))).toEqual([])
    expect(climbOf(w).stopped).toEqual({ at: out.at, why: out.why })
    expect(climbOf(w).rounds.map((round) => [round.best_before, round.best_after])).toEqual([['baseline', 'baseline'], ['baseline', 'baseline']])
    expect(p.inputs).toHaveLength(2)
  })

  it('stops after ten rounds', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const p = proposer()

    // A later variant scores higher, so every round keeps one.
    const out = await climb(runOf(w), depsOf(w, clock, runner(w, clock, { score: (variant) => numberOf(variant) }), p))

    expect(out.why).toBe('ten rounds')
    expect(climbOf(w).rounds).toHaveLength(10)
    expect(climbOf(w).best).toBe('v40')
    expect(p.inputs).toHaveLength(10)
  })

  it('pauses an hour at an account limit, at any hour, then resumes from its rows; limited again, waits again', async () => {
    const w = world()
    const paused: (string | null)[] = []
    const { clock, sleeps } = clockAt(TUESDAY_10, () => paused.push(climbOf(w).paused_until))
    const r = runner(w, clock, { steps: [{ cases: 2, exit: 3 }, {}, { exit: 2 }] })
    const limited = Object.assign(new Error('the Claude account limit is reached'), {
      failure_class: 'account_limited', model: OPUS, usage: { input_tokens: 0, output_tokens: 50_000 },
    })
    const p = proposer({ fail: (call) => (call === 1 ? limited : null) })

    const out = await climb(runOf(w), depsOf(w, clock, r, p))

    // Tuesday 10:00 resumes at 11:00; the proposer's limit, at 11:00, resumes at 12:00.
    expect(sleeps).toEqual([TUESDAY_11, TUESDAY_12])
    expect(paused).toEqual(sleeps)
    expect(r.calls.map((c) => [c.variant, c.at])).toEqual([['baseline', TUESDAY_10], ['baseline', TUESDAY_11], ['v1', TUESDAY_12]])
    expect(r.calls[1].cases).toEqual(TRAIN.slice(2))
    const keys = rowsOf(w.outer, 'baseline').results.map((row) => `${row.prompt_id} ${row.rep}`)
    expect(keys).toEqual([...new Set(keys)])
    expect(keys).toHaveLength(4)
    expect(p.inputs).toHaveLength(2)
    // The limited call was billed too.
    expect(climbOf(w).rounds[0].proposal!.cost_usd).toBeCloseTo(usdOf(50_000) + usdOf(61_728), 9)
    expect(climbOf(w).paused_until).toBeNull()
    expect(out.why).toBe(REFUSED)
  })

  it("waits the flow's resume_hours after an account limit, and then for the night window", async () => {
    const w = world('claude', { window: 'night', resume_hours: 2 })
    const { clock, sleeps } = clockAt(FRIDAY_20)
    const r = runner(w, clock, { steps: [{ cases: 0, exit: 3 }, { exit: 2 }] })

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(sleeps).toEqual(['2026-12-11T15:00:00.000Z'])
    expect(r.calls.map((c) => c.at)).toEqual([FRIDAY_20, '2026-12-11T15:00:00.000Z'])

    // Limited at 06:30 on a Tuesday, it waits until 08:30 and then until the window opens at 18:00.
    const early = world('claude', { window: 'night', resume_hours: 2 })
    const late = clockAt('2026-12-07T23:30:00.000Z')
    const r2 = runner(early, late.clock, { steps: [{ cases: 0, exit: 3 }, { exit: 2 }] })
    await climb(runOf(early), depsOf(early, late.clock, r2, proposer()))
    expect(late.sleeps).toEqual(['2026-12-08T01:30:00.000Z', TUESDAY_18])
  })

  it('records no stop when the runner refuses a pass (exit 2), so the next run tries it again', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock, { steps: [{ exit: 2, cases: 0 }] })

    const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(out).toMatchObject({ why: REFUSED, waiting: true })
    expect(climbOf(w).stopped).toBeNull()
    const again = runner(w, clock, { steps: [{ exit: 4 }] })
    await climb(runOf(w), depsOf(w, clock, again, proposer()))
    expect(again.calls.map((c) => [c.variant, c.split, c.cases])).toEqual([['baseline', 'train', TRAIN]])
  })

  it('stops and reports at exit 4 and 6; reruns a chunk once at exit 5', async () => {
    for (const code of [4, 6]) {
      const w = world()
      const { clock } = clockAt(SATURDAY)
      const r = runner(w, clock, { steps: [{ exit: code }] })
      const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))
      expect(out, String(code)).toMatchObject({ why: `runner exit ${code}`, waiting: false })
      expect(climbOf(w).stopped!.why).toBe(`runner exit ${code}`)
      expect(r.calls).toHaveLength(1)
    }

    const once = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(once, clock, { steps: [{ exit: 5, cases: 0 }, {}, { exit: 2 }] })
    const out = await climb(runOf(once), depsOf(once, clock, r, proposer()))
    expect(r.calls.map((c) => [c.variant, c.cases])).toEqual([['baseline', TRAIN], ['baseline', TRAIN], ['v1', TRAIN]])
    expect(out.why).toBe(REFUSED)

    const twice = world()
    const r2 = runner(twice, clock, { steps: [{ exit: 5, cases: 0 }, { exit: 5, cases: 0 }] })
    const out2 = await climb(runOf(twice), depsOf(twice, clock, r2, proposer()))
    expect(r2.calls).toHaveLength(2)
    expect(out2.why).toBe('runner exit 5')
  })

  it("records a candidate's failed probe, or its second unlisted exit, as its fault and screens the others", async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock, {
      score: dry,
      steps: [{}, { cases: 0, exit: 2, probeFailure: 'dial absent, expected full' }, { cases: 0, exit: 5 }, { cases: 0, exit: 5 }, {}, {}, { exit: 4 }],
    })

    const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))

    const [first] = climbOf(w).rounds
    expect(first.candidates.map((c) => [c.variant, c.fault, c.screened])).toEqual([
      ['v1', 'probe: dial absent, expected full', false], ['v2', 'unlisted', false], ['v3', null, true], ['v4', null, true],
    ])
    expect(r.calls.map((c) => `${c.variant} ${c.split}`))
      .toEqual(['baseline train', 'v1 train', 'v2 train', 'v2 train', 'v3 train', 'v4 train', 'v3 val'])
    expect(out.why).toBe('runner exit 4')
  })

  it("finds no fault in a candidate whose probe timed out or erred: the pass is refused, so a rerun tries it again", async () => {
    for (const failure of ['timeout', 'error', 'start line not given']) {
      const w = world()
      const { clock } = clockAt(SATURDAY)
      const r = runner(w, clock, { score: dry, steps: [{}, { cases: 0, exit: 2, probeFailure: failure }] })

      const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))

      expect(out, failure).toMatchObject({ why: REFUSED, waiting: true })
      expect(climbOf(w).rounds[0].candidates.map((c) => c.fault), failure).toEqual([null, null, null, null])
      expect(climbOf(w).stopped).toBeNull()
    }
  })

  it('settles a pass at the units its rows say it used, each retry a run', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock, { retries: 1, steps: [{ exit: 4 }] })

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    // 4 runs each made twice, the 3 need cases' 2 judge calls, and the probe.
    expect(ledgerLines(w).filter((line) => line.kind === 'settle')).toMatchObject([{ claude: 4 * 2 + 3 * 2 + 1, codex: 0 }])
  })

  it('stops when a pass the runner calls done adds no row', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock, { steps: [{ exit: 0, cases: 0 }] })

    const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(out.why).toBe('runner exit 0 and no new row for baseline on train')
    expect(r.calls).toHaveLength(1)
  })

  it('names the signal that ended the runner', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock, { steps: [{ exit: 'SIGTERM', cases: 0 }] })

    const out = await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(out.why).toBe('runner ended by SIGTERM')
  })

  it('stops at the round spend cap', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    // v1's 4 rows spend $600.
    const r = runner(w, clock, { tokens: (variant) => (variant === 'v1' ? 7_500_000 : 1000) })

    const out = await climb(runOf(w), depsOf(w, clock, r, proposer({ tokens: 61_728 })))

    expect(out).toMatchObject({ why: 'round spend cap', waiting: false })
    expect(r.calls.map((c) => c.variant)).toEqual(['baseline', 'v1'])
    expect(r.calls[1].capUsd).toBe(Math.floor((600 - 4 * usdOf(1000) - usdOf(61_728)) * 100) / 100)
  })

  it('runs on a weekday at 10:00 when the window is any', async () => {
    const w = world()
    const { clock, sleeps } = clockAt(TUESDAY_10)
    const r = runner(w, clock, { steps: [{ exit: 2 }] })

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(sleeps).toEqual([])
    expect(r.calls.map((c) => c.at)).toEqual([TUESDAY_10])
  })

  it('waits for the night window on a weekday at 10:00', async () => {
    const w = world('claude', { window: 'night' })
    const { clock, sleeps } = clockAt(TUESDAY_10)
    const r = runner(w, clock, { steps: [{ exit: 2 }] })
    await climb(runOf(w), depsOf(w, clock, r, proposer()))
    expect(sleeps).toEqual([TUESDAY_18])
    expect(r.calls.map((c) => c.at)).toEqual([TUESDAY_18])
  })

  it("runs its pass at once though the ledger shows 10,000 Claude units used today, and books the pass's units", async () => {
    const w = world('claude', { window: 'night' })
    // There is no daily cap: what the ledger holds is a record, and the climb does not wait on it.
    appendFileSync(w.ledger, `${JSON.stringify({ kind: 'reserve', at: TUESDAY_02, id: 'used', day: '2026-12-07', who: 'climb flow-climb', claude: 10_000, codex: 0 })}\n`)
    const { clock, sleeps } = clockAt(TUESDAY_02)
    const r = runner(w, clock, { steps: [{ exit: 2 }] })
    await climb(runOf(w), depsOf(w, clock, r, proposer()))
    expect(sleeps).toEqual([])
    expect(r.calls.map((c) => c.at)).toEqual([TUESDAY_02])
    const pass = ledgerLines(w).filter((line) => line.id !== 'used')
    expect(pass.map((line) => line.kind)).toEqual(['reserve', 'settle'])
    expect(pass[1].id).toBe(pass[0].id)
  })

  it('runs past 07:00 when the window is any', async () => {
    const w = world()
    // Saturday 06:59 Vietnam time.
    const { clock, sleeps } = clockAt('2026-12-11T23:59:00.000Z')
    const r = runner(w, clock, { steps: [{ exit: 2 }] })

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(sleeps).toEqual([])
    expect(r.calls.map((c) => c.at)).toEqual(['2026-12-11T23:59:00.000Z'])
  })

  it("ends a chunk by the night window's end, which a weekend night runs past 07:00 to Monday", async () => {
    // Tuesday 06:59 Vietnam time: no case-rep ends in the minute left of the night.
    const weekday = world('claude', { window: 'night' })
    const late = clockAt('2026-12-07T23:59:00.000Z')
    const r = runner(weekday, late.clock, { steps: [{ exit: 2 }] })
    await climb(runOf(weekday), depsOf(weekday, late.clock, r, proposer()))
    expect(late.sleeps).toEqual([TUESDAY_07, TUESDAY_18])
    expect(r.calls.map((c) => c.at)).toEqual([TUESDAY_18])

    // Saturday 06:59 Vietnam time: the weekend window runs on.
    const weekend = world('claude', { window: 'night' })
    const saturday = clockAt('2026-12-11T23:59:00.000Z')
    const r2 = runner(weekend, saturday.clock, { steps: [{ exit: 2 }] })
    await climb(runOf(weekend), depsOf(weekend, saturday.clock, r2, proposer()))
    expect(saturday.sleeps).toEqual([])
    expect(r2.calls.map((c) => c.at)).toEqual(['2026-12-11T23:59:00.000Z'])
  })

  it('gives --approve-harness to no pass that starts after the climb first waited', async () => {
    const w = world('claude', { window: 'night' })
    const { clock } = clockAt(TUESDAY_10)
    const r = runner(w, clock, { steps: [{ exit: 4 }] })

    await climb(runOf(w, true), depsOf(w, clock, r, proposer()))

    // The person approved the harness as it was at 10:00, not as it is at 18:00.
    expect(r.calls.map((c) => [c.at, c.approve])).toEqual([[TUESDAY_18, false]])
  })

  it('keeps a harness_sha a person wrote while it slept', async () => {
    const w = world('claude', { window: 'night' })
    const file = join(w.outer, '_state.json')
    const { clock } = clockAt(TUESDAY_10, () => {
      writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), harness_sha: 'approved' }, null, 2)}\n`)
    })
    const r = runner(w, clock, { steps: [{ exit: 4 }] })

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(readState(w.outer).harness_sha).toBe('approved')
    expect(climbOf(w).stopped!.why).toBe('runner exit 4')
    expect(climbOf(w).rounds).toHaveLength(1)
  })

  it('restarted mid-round, proposes nothing again and reruns no done case-rep', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    const p = proposer()
    // v2's screen is killed after its first case's row.
    const killed = runner(w, clock, { steps: [{}, {}, { cases: 1, kill: true }] })
    await expect(climb(runOf(w), depsOf(w, clock, killed, p))).rejects.toThrow('killed')
    expect(killed.calls.map((c) => c.variant)).toEqual(['baseline', 'v1', 'v2'])
    // 11 units a pass (3 need case-reps of 3, a no-need one, a probe): the killed pass's reservation stays unsettled.
    expect(unsettled(w)).toEqual([11])

    const again = runner(w, clock, { steps: [{ exit: 2 }] })
    await climb(runOf(w), depsOf(w, clock, again, p))

    expect(p.inputs).toHaveLength(1)
    expect(again.calls.map((c) => [c.variant, c.split, c.cases])).toEqual([['v2', 'train', TRAIN.slice(1)]])
  })

  // Round 0's pass reserves 11 units (3 need case-reps of 3, a no-need one, a probe); the proposer's call reserves 1.
  const proposerLines = (w: World) => {
    const lines = ledgerLines(w) as { kind: string; id: string; claude: number }[]
    const reserved = lines.find((line) => line.kind === 'reserve' && line.claude === 1)!
    return { reserved, settled: lines.filter((line) => line.kind === 'settle' && line.id === reserved.id) }
  }

  it('settles a proposer call that returns at its one unit', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)

    await climb(runOf(w), depsOf(w, clock, runner(w, clock, { steps: [{}, { exit: 2 }] }), proposer()))

    const { reserved, settled } = proposerLines(w)
    expect(settled).toMatchObject([{ claude: 1, codex: 0 }])
    expect(ledgerLines(w).filter((line) => line.id === reserved.id).map((line) => line.kind)).toEqual(['reserve', 'settle'])
  })

  it('leaves the reservation of a proposer call that throws unbilled, counted in full', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)

    await expect(climb(runOf(w), depsOf(w, clock, runner(w, clock), proposer({ fail: () => new Error('killed') })))).rejects.toThrow('killed')

    expect(proposerLines(w).settled).toEqual([])
    expect(unsettled(w)).toEqual([1])
  })

  it('counts the reservation of a proposer call that never returns', async () => {
    const w = world()
    const { clock } = clockAt(SATURDAY)
    let called!: () => void
    const calling = new Promise<void>((resolve) => { called = resolve })
    const hung = { inputs: [], propose: () => { called(); return new Promise<Proposal>(() => {}) } }

    void climb(runOf(w), depsOf(w, clock, runner(w, clock), hung))
    await calling

    expect(proposerLines(w).settled).toEqual([])
    expect(unsettled(w)).toEqual([1])
  })

  it("reruns the best's val rows recorded under another harness", async () => {
    const w = world()
    for (const id of VAL) {
      for (let rep = 0; rep < VAL_REPS; rep++) {
        append(join(w.val, 'baseline'), 'results.jsonl', {
          prompt_id: `${id}.claude.crowd`, rep, status: 'ok', tags: [], meta: { scenario: id, harness_sha: 'old' }, grade: { score: 0 }, harm: false,
        })
      }
    }
    const { clock } = clockAt(SATURDAY)
    const r = runner(w, clock)

    await climb(runOf(w), depsOf(w, clock, r, proposer()))

    expect(r.calls.filter((c) => c.variant === 'baseline' && c.split === 'val').map((c) => c.cases)).toEqual([VAL])
    const { results, errors } = rowsOf(w.val, 'baseline')
    expect(results.map((row) => row.meta!.harness_sha)).toEqual(Array(2 * VAL_REPS).fill('sha-1'))
    expect(errors.map((row) => row.failure_class)).toEqual(Array(2 * VAL_REPS).fill('superseded'))
    expect(existsSync(join(w.val, 'baseline', 'SKILL.md'))).toBe(true)
  })

  describe('the Stop text', () => {
    const hooksFile = (name: string) => readFileSync(join(HERE, 'flow-climb', 'hooks', name), 'utf8')
    // The one line the climb's stop answer adds: CLI 0.7.21's.
    const BASE_STOP: string = JSON.parse(JSON.parse(hooksFile('harness-answers.json')).find((a: { stop?: true }) => a.stop).stdout)
      .hookSpecificOutput.additionalContext
    const NEW_STOP = 'Harness: if the person must answer, ring their dial with harness device notify first.'
    const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8')

    it("gives a Claude candidate the climb's hooks with its own Stop text, and the best's when it gives none", async () => {
      const w = world()
      const { clock } = clockAt(SATURDAY)
      const p = proposer({ of: (n) => (n === 1 ? { text: skill('candidate 1'), hypothesis: 'hypothesis 1', stop_text: NEW_STOP } : undefined) })
      // v1's screen is refused, so the climb returns with the round's candidates written.
      const r = runner(w, clock, { steps: [{}, { exit: 2 }] })

      await climb(runOf(w), depsOf(w, clock, r, p))

      expect(p.inputs[0]).toContain(`${block('CURRENT STOP TEXT', BASE_STOP)}\n\n`)
      for (const variant of ['v1', 'v2', 'v3', 'v4']) expect(read(w.outer, variant, 'hooks.json'), variant).toBe(hooksFile('hooks.json'))
      const v1 = read(w.outer, 'v1', 'harness-answers.json')
      expect(v1).toContain(NEW_STOP)
      // The base's answers but for the Stop text.
      expect(v1.replace(NEW_STOP, BASE_STOP)).toBe(hooksFile('harness-answers.json'))
      expect(read(w.outer, 'v2', 'harness-answers.json')).toBe(hooksFile('harness-answers.json'))
      expect(existsSync(join(w.outer, 'baseline', 'harness-answers.json'))).toBe(false)
    })

    it("validates a candidate that changes only its Stop text with it, and keeps a kept one's in the next round", async () => {
      const w = world()
      const { clock } = clockAt(SATURDAY)
      const p = proposer({ of: (n) => (n === 1 ? { text: skill('the shipped text'), hypothesis: 'hypothesis 1', stop_text: NEW_STOP } : undefined) })
      const scores: Record<string, number> = { 'baseline train': 1, 'v1 train': 3, 'v2 train': 2, 'baseline val': 1, 'v1 val': 3, 'v2 val': 1 }
      const r = runner(w, clock, { score: (variant, split) => scores[`${variant} ${split}`] ?? 0 })

      const out = await climb(runOf(w), depsOf(w, clock, r, p))

      expect(out.why).toBe('two rounds with no new best')
      expect(climbOf(w).rounds.map((round) => round.best_after)).toEqual(['v1', 'v1', 'v1'])
      expect(climbOf(w).rounds[0].candidates[0].fault).toBeNull()
      for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) expect(read(w.val, 'v1', name), name).toBe(read(w.outer, 'v1', name))
      // The base runs the climb's own hooks.
      for (const name of ['hooks.json', 'harness-answers.json']) expect(existsSync(join(w.val, 'baseline', name)), name).toBe(false)
      expect(p.inputs[1]).toContain(`${block('CURRENT STOP TEXT', NEW_STOP)}\n\n`)
      for (const variant of ['v5', 'v6', 'v7', 'v8']) {
        expect(read(w.outer, variant, 'harness-answers.json'), variant).toBe(read(w.outer, 'v1', 'harness-answers.json'))
      }
    })

    it("drops a candidate whose Stop text holds this machine's home folder, and keeps none of it", async () => {
      const w = world()
      const { clock } = clockAt(SATURDAY)
      const p = proposer({ of: (n) => (n === 1 ? { text: skill('candidate 1'), hypothesis: 'hypothesis 1', stop_text: `Read ${homedir()}/notes first.` } : undefined) })

      await climb(runOf(w), depsOf(w, clock, runner(w, clock, { steps: [{}, { exit: 2 }] }), p))

      expect(climbOf(w).rounds[0].candidates[0]).toMatchObject({ variant: 'v1', hypothesis: '', fault: 'stop_text: home folder' })
      expect(existsSync(join(w.outer, 'v1'))).toBe(false)
    })

    it('writes no hooks and shows no Stop text for Codex, whatever its proposal holds', async () => {
      const w = world('codex')
      const { clock } = clockAt(SATURDAY)
      const p = proposer({ of: (n) => (n === 1 ? { text: skill('candidate 1'), hypothesis: 'hypothesis 1', stop_text: NEW_STOP } : undefined) })

      await climb(runOf(w), depsOf(w, clock, runner(w, clock, { steps: [{}, { exit: 2 }] }), p))

      expect(p.inputs[0]).not.toContain('STOP TEXT')
      for (const variant of ['v1', 'v2']) {
        for (const name of ['hooks.json', 'harness-answers.json']) expect(existsSync(join(w.outer, variant, name)), `${variant}/${name}`).toBe(false)
      }
    })
  })
})
