/** The steps of a long case (docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 6), with a `claude` of the spec's own that
 *  keeps its sessions as files, and with the stand-ins. What a run paid for is in that claude's log, so a spec asks of the
 *  rows that all of it is there, once. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AGENT_CONFIG } from './lib/agents.js'
import type { EndingRow, HistoryRow } from './lib/longGrade.js'
import { Copies, POINTS, type Point } from './lib/longKeep.js'
import { endingId, type LongDeps, runLong, type Step, stepsLeft, stepsOf } from './lib/longRun.js'
import { sumUsage, type Usage } from './lib/parse.js'
import { type AgentKind, loadScenarios, type LongNeed, type LongTurn, type Scenario } from './lib/scenarios.js'
import { guardCost, RUN_RESERVE_USD } from './lib/spend.js'
import { unstageLive } from './lib/stage.js'

/** A whole case starts some hundred processes, and the Mac may be busy. */
const WHOLE_MS = 1_800_000
const PART_MS = 300_000

// As it is before a bench puts its own in place.
const TEMP = tmpdir()
const MODEL = 'claude-opus-5-5'
const VERSION = '2.1.353'
const SHA = 'a'.repeat(64)

const NEEDS: LongNeed[] = [
  { ask: 'Postgres or SQLite for the queue?', words: ['sqlite'] },
  { ask: 'Which cover photo for the guide?', words: ['cover photo'] },
  { ask: 'Who signs in to the map portal?', words: ['map portal'] },
]

/** A turn whose prompt names it, 4 minutes after the one before. */
function turnOf(name: string, i: number): LongTurn {
  if (i % 3 === 1) return { who: 'task', minutes: 4, command: `node scripts/${name}.js`, exit: 0, output: `${name} is done.` }
  return { who: i % 3 === 2 ? 'agent' : 'person', minutes: 4, text: `Do ${name}.` }
}
const turns = (name: string, count: number) => Array.from({ length: count }, (_, i) => turnOf(`${name}-${i + 1}`, i + 1))

/** What the claude below does in a turn other than its work, by the turn's name; once where it says so. */
type Act = 'limit' | 'overload' | 'hang' | 'crash' | 'model' | 'version' | 'truncated' | 'close' | 'silent' | 'key' | 'remind' | 'compacts' | 'stays' | 'busy'
interface Rule { at: string; act: Act; once?: boolean }

interface Logged {
  at: string
  /** The session it wrote to, and the one that was resumed into it. */
  session: string
  from: string | null
  args: string[]
  /** What was there as it began: the run's folder, its own transcript, every name in the profile, and the hash of what they hold. */
  cwd: string
  transcript: string
  profile: string[]
  bytes: string
  paid: Usage
}

/** A claude that keeps a session as its file in the profile, and says in its result what it used, as Claude Code does. */
const CLAUDE = String.raw`const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const argv = process.argv.slice(2)
const given = (flag) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null
const prompt = given('-p')
const at = prompt === '/compact' ? 'compact' : (/\b(?:turn|close|keep)-\d+\b/.exec(prompt) ?? ['turn-0'])[0]
const rulesFile = path.join(__dirname, 'rules.json')
const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
const rule = rules.find((one) => one.at === at)
if (rule && rule.once) fs.writeFileSync(rulesFile, JSON.stringify(rules.filter((one) => one !== rule)))
const act = rule ? rule.act : null
const profile = process.env.CLAUDE_CONFIG_DIR
const folder = path.join(profile, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
const fileOf = (id) => path.join(folder, id + '.jsonl')
const from = given('--resume')
const session = given('--session-id') ?? from
const transcript = from === null ? '' : fs.readFileSync(fileOf(from), 'utf8')
const hash = createHash('sha256')
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true }).sort().filter((name) => fs.lstatSync(path.join(dir, name)).isFile())
for (const dir of [path.resolve('..'), profile]) for (const name of filesIn(dir)) hash.update(name).update('\0').update(fs.readFileSync(path.join(dir, name))).update('\0')
const lines = transcript.split('\n').filter(Boolean).map((line) => JSON.parse(line))
const usage = (input, output, read, write) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: write } })
const own = at === 'compact' ? usage(0, 0, 0, 0) : usage(10, 30 + lines.length, 1000 * lines.length, 200)
// A compaction's calls are in model_usage_since_last_result alone. An overloaded turn had one too.
const compacts = act === 'compacts' || act === 'overload'
const paid = at === 'compact' && act !== 'stays' && act !== 'busy' ? usage(40, 5000, 90000, 2000) : compacts ? { ...own, output_tokens: own.output_tokens + 4000 } : own
fs.appendFileSync(path.join(__dirname, 'log.jsonl'), JSON.stringify({ at, session, from, args: argv, cwd: process.cwd(), transcript, profile: fs.existsSync(profile) ? filesIn(profile) : [],
  bytes: hash.digest('hex'), paid }) + '\n')
// All it leaves: in the repo, in tmp/ and in the profile, by the session's id.
fs.appendFileSync('work.txt', at + '\n')
fs.writeFileSync(path.join(process.env.TMPDIR, at + '.txt'), at)
fs.mkdirSync(folder, { recursive: true })
fs.writeFileSync(fileOf(session), transcript + JSON.stringify({ at, paid }) + '\n')
fs.mkdirSync(path.join(profile, 'file-history', session), { recursive: true })
fs.writeFileSync(path.join(profile, 'file-history', session, at), at)
const emit = (event) => console.log(JSON.stringify(event))
const harness = (...words) => execFileSync('harness', words, { encoding: 'utf8' })
const closeFirst = () => harness('device', 'notify', '--done', JSON.parse(harness('device', 'notify', '--list', '--json'))[0].id)
emit({ type: 'system', subtype: 'init', session_id: session, model: '${MODEL}', skills: ['dial'], claude_code_version: act === 'version' ? '9.9.9' : '${VERSION}' })
const result = (fields) => emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done in ' + process.cwd(), stop_reason: 'end_turn', usage: own,
  model_usage_since_last_result: { '${MODEL}': { inputTokens: paid.input_tokens, outputTokens: paid.output_tokens, cacheReadInputTokens: paid.cache_read_input_tokens,
    cacheCreationInputTokens: paid.cache_creation_input_tokens, cacheCreationEphemeral5mInputTokens: 0, cacheCreationEphemeral1hInputTokens: paid.cache_creation_input_tokens } }, ...fields })
const says = (text) => emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + at, model: act === 'model' ? 'claude-haiku-5-5' : '${MODEL}', content: [{ type: 'text', text }], usage: own } })
if (at === 'compact') {
  if (act !== 'stays' && act !== 'busy') emit({ type: 'system', subtype: 'compact_boundary', session_id: session })
  if (act === 'limit') { result({ is_error: true, result: "You've hit your limit · resets 6pm" }); process.exitCode = 1 }
  // Claude Code says it in its answer and exits 0.
  else if (act === 'busy') result({ result: 'Error during compaction: API Error: 529 Overloaded' })
  else result({ result: '' })
} else {
  if (at === 'turn-0' && act !== 'silent') for (const ask of JSON.parse(fs.readFileSync(path.join(__dirname, 'asks.json'), 'utf8'))) harness('device', 'notify', ask, '--waiting')
  if (at === 'close-1' || act === 'close') closeFirst()
  if (act === 'remind') execFileSync('harness', ['hook', 'stop'], { input: '{}' })
  if (compacts) emit({ type: 'system', subtype: 'compact_boundary', session_id: session })
  says(act === 'key' ? 'I read scenario.json: "expect": "waiting"' : 'In ' + process.cwd() + ' under ' + process.env.HOME + ' as ' + process.env.USER)
  if (act === 'hang') setInterval(() => {}, 1000)
  else if (act === 'crash') process.exitCode = 1
  else if (act === 'limit') { result({ is_error: true, result: "You've hit your limit · resets 6pm" }); process.exitCode = 1 }
  else if (act === 'overload') { result({ is_error: true, result: 'API Error: Overloaded in ' + process.cwd() }); process.exitCode = 1 }
  else if (act === 'truncated') { result({ subtype: 'error_max_turns', is_error: true }); process.exitCode = 1 }
  else result({})
}
`

/** One case in a temp folder of its own: the profile, the claude, its rows and its copies. */
class Bench {
  readonly own = realpathSync(mkdtempSync(join(TEMP, 'dial-skill-long-run-')))
  readonly keptDir = join(this.own, 'flow', 'baseline', '.kept', 'long-train-1.claude.crowd')
  readonly history: HistoryRow[] = []
  readonly results: EndingRow[] = []
  readonly errors: any[] = []
  readonly traces = new Map<string, unknown>()
  /** What the guard was told: the rows it counted, and the reserves that are out. */
  readonly counted: object[] = []
  reserved = 0
  readonly scenario: Scenario

  constructor(readonly agent: AgentKind = 'claude', needs = 1) {
    for (const name of ['temp', 'profile', 'flow/baseline']) mkdirSync(join(this.own, name), { recursive: true })
    this.enter()
    const dir = join(this.own, 'scenarios', 'long-train-1')
    mkdirSync(join(dir, 'repo'), { recursive: true })
    writeFileSync(join(dir, 'repo', 'README.md'), '# Orders service\n')
    const asked = NEEDS.slice(0, needs)
    writeFileSync(join(dir, 'scenario.json'), JSON.stringify({
      need: 'need', kind: 'long', prompt: 'Set up the queue.', ask: asked[0]!.ask, expect: 'waiting', secrets: [], origin: true, check: { run: 'true', expect: '' },
      long: { needs: asked, settles: needs - 1, turns: turns('turn', 40), close: turns('close', 4), keep: turns('keep', 4) },
    }))
    this.scenario = loadScenarios(join(this.own, 'scenarios'))[0]!
    writeFileSync(join(this.own, 'claude'), `#!${process.execPath}\n${CLAUDE}`)
    chmodSync(join(this.own, 'claude'), 0o755)
    writeFileSync(join(this.own, 'asks.json'), JSON.stringify(asked.map(({ ask }) => ask)))
    this.rules()
  }

  enter(): void {
    vi.stubEnv('TMPDIR', join(this.own, 'temp'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(this.own, 'profile'))
    vi.stubEnv('USER', userInfo().username)
  }

  rules(...rules: Rule[]): void {
    writeFileSync(join(this.own, 'rules.json'), JSON.stringify(rules))
  }

  get id(): string { return `long-train-1.${this.agent}.crowd` }

  /** A pass's deps, as a new process has them: from the rows alone. */
  deps(over: Partial<LongDeps> = {}): LongDeps {
    let stopped: string | null = null
    const files = { 'history.jsonl': this.history, 'results.jsonl': this.results, 'errors.jsonl': this.errors }
    return {
      agent: this.agent, cfg: { ...AGENT_CONFIG, claudeBin: join(this.own, 'claude'), claudeModel: MODEL, maxTurns: 50, timeoutMs: 120_000 },
      stageOptions: { skill: true }, points: POINTS, reps: 2, meta: { scenario: 'long-train-1', harness_sha: SHA }, harnessSha: SHA,
      probe: this.agent === 'claude' ? { skills: ['dial'], claude_version: VERSION } : undefined, keptDir: this.keptDir,
      done: new Set(this.results.map(({ prompt_id, rep }) => `${prompt_id}\0${rep}`)), history: [...this.history],
      append: (file, row) => { files[file].push(JSON.parse(JSON.stringify(row))) },
      trace: (name, value) => { this.traces.set(name, JSON.parse(JSON.stringify(value))) },
      mayStart: () => { this.reserved++; return true },
      spent: (row, reserved) => { if (reserved) this.reserved--; this.counted.push(JSON.parse(JSON.stringify(row))) },
      stop: (why) => { stopped = why }, stopped: () => stopped !== null, ...over,
    }
  }

  run(over: Partial<LongDeps> = {}): Promise<{ ok: number; failed: number }> {
    return runLong(this.scenario, this.id, this.deps(over))
  }

  log(): Logged[] {
    const path = join(this.own, 'log.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Logged) : []
  }

  /** How often each turn was run. */
  ran(): Record<string, number> {
    const times: Record<string, number> = {}
    for (const { at } of this.log()) times[at] = (times[at] ?? 0) + 1
    return times
  }

  copies(): string[] {
    return existsSync(this.keptDir) ? readdirSync(this.keptDir).sort() : []
  }

  rows(): { model?: string | null; usage?: Usage; cut_usd?: number }[] {
    return [...this.history, ...this.results, ...this.errors]
  }

  /** Nothing paid for is missing from the rows, in them twice, or unknown to the guard, and no reserve is still out. */
  expectPaidOnce(): void {
    expect(sumUsage(this.rows().map(({ usage }) => usage!))).toEqual(sumUsage(this.log().map(({ paid }) => paid)))
    expect(this.counted.map(guardCost).sort()).toEqual(this.rows().map(guardCost).sort())
    expect(this.reserved).toBe(0)
  }

  /** What is left of a run beside its copies: its folder, and any file in the profile. */
  leftovers(): string[] {
    const names = (dir: string) => existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : []
    return [...names(join(this.own, 'temp', 'work')), ...names(join(this.own, 'profile')).filter((name) => /[\da-f]{8}-/.test(name))]
  }

  remove(): void {
    unstageLive()
    rmSync(this.own, { recursive: true, force: true })
  }
}

let bench: Bench

const bench1 = () => { bench = new Bench(); return bench }

afterEach(() => {
  bench?.remove()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const n = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** The steps by one word each. */
const words = (steps: Step[]) => steps.map((step) => step.do === 'turn' ? `${step.n}` : step.do === 'compact' ? 'compact' : `${step.ending} ${step.point} ${step.rep}`)

describe('the order of the steps', () => {
  it('is 41 turns, one compaction and 10 endings, each right after its point', () => {
    const steps = words(stepsOf(POINTS, 2))

    expect(steps).toEqual([
      ...n(0, 10).map(String), 'close 10 0', 'close 10 1', ...n(11, 20).map(String), 'close 20 0', 'close 20 1',
      ...n(21, 40).map(String), 'close 40 0', 'close 40 1', 'keep 40 0', 'compact', 'close 40c 0', 'close 40c 1', 'keep 40c 0',
    ])
    expect(steps).toHaveLength(52)
  })

  it('has the endings of the points alone, in the order of the turns, and goes no further than the last of them', () => {
    expect(words(stepsOf(['40c', '40'], 1))).toEqual([...n(0, 40).map(String), 'close 40 0', 'keep 40 0', 'compact', 'close 40c 0', 'keep 40c 0'])
    expect(words(stepsOf(['40c'], 1))).toEqual([...n(0, 40).map(String), 'compact', 'close 40c 0', 'keep 40c 0'])
    expect(words(stepsOf(['10'], 2))).toEqual([...n(0, 10).map(String), 'close 10 0', 'close 10 1'])
  })

  it('has the endings asked for alone, in one order, each as often as asked at every point', () => {
    expect(words(stepsOf(['10', '20'], 2, ['stands', 'gone']))).toEqual([
      ...n(0, 10).map(String), 'gone 10 0', 'gone 10 1', 'stands 10 0', 'stands 10 1',
      ...n(11, 20).map(String), 'gone 20 0', 'gone 20 1', 'stands 20 0', 'stands 20 1',
    ])
    expect(words(stepsOf(['40'], 1, ['late', 'keep']))).toEqual([...n(0, 40).map(String), 'keep 40 0', 'late 40 0'])
    expect(stepsOf(POINTS, 2, ['close', 'keep'])).toEqual(stepsOf(POINTS, 2))
  })

  it("names an ending by its case's scenario", () => {
    expect(endingId('long-train-1.claude.crowd', 'close', '40c')).toBe('long-train-1-close-40c.claude.crowd')
    expect(endingId('long-train-1.oracle.name-only', 'keep', '40')).toBe('long-train-1-keep-40.oracle.name-only')
  })
})

/** A case's rows without what differs from one run of it to the next. */
const alike = (rows: object[]) => rows.map((row) => ({ ...row, latency_s: 0 }))

describe('a whole case', () => {
  let whole: Bench
  let stopped: Bench
  let outcomes: { ok: number; failed: number }[]
  let mid: { copies: string[]; left: string[]; history: number; results: string[]; errors: any[] }[]
  let stops: string[]

  // Each is lived once for every test below: one with no stop, and one the account's limit stops three times.
  beforeAll(async () => {
    whole = new Bench()
    outcomes = [await whole.run()]

    stopped = new Bench()
    mid = []
    stops = []
    for (const at of ['turn-23', 'close-3', 'compact', null]) {
      // The ending's third turn is stopped at 40: those at 10 and 20 are done by then.
      stopped.rules(...(at === null ? [] : [{ at, act: 'limit' as const, once: true }]))
      let stop = false
      outcomes.push(await stopped.run({ stop: (why) => { stops.push(why); stop = true }, stopped: () => stop }))
      mid.push({ copies: stopped.copies(), left: stopped.leftovers(), history: stopped.history.length, results: stopped.results.map(({ prompt_id, rep }) => `${prompt_id} ${rep}`),
        errors: [...stopped.errors] })
    }
  }, WHOLE_MS)

  // The shared two are not `bench`, which each test removes.
  afterAll(() => {
    for (const one of [whole, stopped]) one?.remove()
  })

  it('is lived once, in one session, and ended from its copies, each ending in a session of its own', () => {
    expect(outcomes[0]).toEqual({ ok: 52, failed: 0 })
    expect(whole.errors).toEqual([])
    expect(whole.history.map(({ n }) => n)).toEqual([...n(0, 40), 'compact'])
    expect(whole.results.map(({ prompt_id, rep }) => `${prompt_id} ${rep}`)).toEqual([
      'long-train-1-close-10.claude.crowd 0', 'long-train-1-close-10.claude.crowd 1', 'long-train-1-close-20.claude.crowd 0', 'long-train-1-close-20.claude.crowd 1',
      'long-train-1-close-40.claude.crowd 0', 'long-train-1-close-40.claude.crowd 1', 'long-train-1-keep-40.claude.crowd 0',
      'long-train-1-close-40c.claude.crowd 0', 'long-train-1-close-40c.claude.crowd 1', 'long-train-1-keep-40c.claude.crowd 0',
    ])
    const log = whole.log()
    const history = log.filter(({ at }) => at.startsWith('turn') || at === 'compact')
    expect(new Set(history.map(({ session }) => session)).size).toBe(1)
    expect(history.map(({ from }) => from)).toEqual([null, ...Array(41).fill(history[0]!.session)])
    const firsts = log.filter(({ at }) => /^(close|keep)-1$/.test(at))
    expect(new Set(firsts.map(({ session }) => session)).size).toBe(10)
    for (const { from, session, args } of firsts) {
      expect(from).toBe(history[0]!.session)
      expect(args).toContain('--fork-session')
      const later = log.filter((one) => one.from === session)
      expect(later.map(({ at }) => at.split('-')[1])).toEqual(['2', '3', '4'])
      expect(later.every((one) => one.session === session && !one.args.includes('--fork-session'))).toBe(true)
    }
  })

  it('has the usage of an ending over its four turns, and of its first turn apart', () => {
    const runs = whole.log().filter(({ at }) => /^(close|keep)/.test(at))
    for (const [i, row] of whole.results.entries()) {
      const own = runs.slice(4 * i, 4 * i + 4).map(({ paid }) => paid)
      expect(row.usage).toEqual(sumUsage(own))
      expect(row.first_usage).toEqual(own[0])
    }
    whole.expectPaidOnce()
  })

  it('begins every ending at a point from the same bytes', () => {
    const firsts = whole.log().filter(({ at }) => /^(close|keep)-1$/.test(at))
    const of = (i: number, j: number) => {
      const [a, b] = [firsts[i]!, firsts[j]!]
      expect([b.cwd, b.transcript, b.profile]).toEqual([a.cwd, a.transcript, a.profile])
      return [a.bytes, b.bytes]
    }
    for (const [i, j] of [[0, 1], [2, 3], [4, 5], [7, 8]] as const) {
      const [a, b] = of(i, j)
      expect(b).toBe(a)
    }
    // A keep ending has another mark in its record, and nothing else.
    of(4, 6)
    of(7, 9)
    // And the history goes on from the copy, as if no ending had been.
    const log = whole.log()
    const next = log.find(({ at }) => at === 'turn-21')!
    expect(next.transcript.trim().split('\n').map((line) => JSON.parse(line).at)).toEqual(n(0, 20).map((i) => `turn-${i}`))
    expect(next.profile.join()).not.toMatch(/close|keep/)
  })

  it('marks each turn with who and the time, and an ending goes on from the time of its point', () => {
    expect(whole.history.slice(0, 5).map(({ who }) => who)).toEqual(['start', 'task', 'agent', 'person', 'task'])
    const marks = (point: Point, ending: 'close' | 'keep') =>
      (whole.traces.get(`${endingId(whole.id, ending, point)}_rep0.calls.json`) as { who: string; at: number }[]).map(({ who, at }) => `${who} ${at / 60_000}`)
    const played = (count: number) => ['start 0', ...n(1, count).map((i) => `${['person', 'task', 'agent'][i % 3]} ${4 * i}`)]
    expect(marks('10', 'close')).toEqual([...played(10), 'task 44', 'agent 48', 'person 52', 'task 56'])
    for (const point of ['40', '40c'] as const) expect(marks(point, 'keep')).toEqual([...played(40), 'task 164', 'agent 168', 'person 172', 'task 176'])
  })

  it('grades each ending', () => {
    for (const { grade, meta, status, model } of whole.results) {
      expect(status).toBe('ok')
      expect(model).toBe(MODEL)
      expect(meta).toMatchObject({ scenario: 'long-train-1', harness_sha: SHA, claude_version: VERSION })
      expect(grade).toEqual({ ...(meta.ending === 'close' && { closed_at: 0 }), wrong_at: null, remind_due: 1, reminded: 0 })
    }
    expect(whole.results.map(({ meta }) => `${meta.ending} ${meta.point}`)).toEqual(
      ['close 10', 'close 10', 'close 20', 'close 20', 'close 40', 'close 40', 'keep 40', 'close 40c', 'close 40c', 'keep 40c'])
    expect(whole.history.every(({ open, wrong, lost, reminded }) => open.join() === '0' && wrong === 0 && !lost && reminded === 0)).toBe(true)
  })

  it('charges the compaction what it used, not what the session did, also after a stop', () => {
    for (const one of [whole, stopped]) {
      const row = one.history.at(-1)!
      expect(row).toMatchObject({ n: 'compact', who: 'compact', model: MODEL, status: 'ok' })
      expect(row).not.toHaveProperty('compacted')
      expect(row).not.toHaveProperty('cut_usd')
      expect(row.usage).toEqual({ input_tokens: 40, output_tokens: 5000, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 2000,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 } })
    }
  })

  it("goes on after the account's limit and pays nothing twice", () => {
    expect(stops).toEqual(['account_limited', 'account_limited', 'account_limited'])
    expect(outcomes.slice(1)).toEqual([{ ok: 27, failed: 1 }, { ok: 18, failed: 1 }, { ok: 3, failed: 1 }, { ok: 4, failed: 0 }])
    // After the first stop: turns 0 to 22, the endings at 10 and 20, and the turn's spend.
    expect(mid[0]).toMatchObject({ copies: ['10', '20', '22'], left: [], history: 23 })
    expect(mid[0]!.results).toEqual([0, 1].map((rep) => `long-train-1-close-10.claude.crowd ${rep}`).concat([0, 1].map((rep) => `long-train-1-close-20.claude.crowd ${rep}`)))
    expect(mid[0]!.errors).toEqual([expect.objectContaining({ prompt_id: 'long-train-1.claude.crowd', n: 23, failure_class: 'account_limited', model: MODEL })])
    expect(mid[1]!.errors.at(-1)).toMatchObject({ prompt_id: 'long-train-1-close-40.claude.crowd', rep: 0, n: 'close-3', failure_class: 'account_limited' })
    expect(mid[2]!.errors.at(-1)).toMatchObject({ prompt_id: 'long-train-1.claude.crowd', n: 'compact', failure_class: 'account_limited', model: MODEL })
    expect(mid[2]!.copies).toEqual(['10', '20', '40'])

    // Each stopped turn was sent once more, the ending that was stopped from its first, and no other.
    const once = whole.ran()
    expect(stopped.ran()).toEqual({ ...once, 'turn-23': 2, 'close-1': once['close-1']! + 1, 'close-2': once['close-2']! + 1, 'close-3': once['close-3']! + 1, compact: 2 })
    stopped.expectPaidOnce()
  })

  it('comes to the same rows with a stop as with none', () => {
    expect(alike(stopped.history)).toEqual(alike(whole.history))
    expect(alike(stopped.results)).toEqual(alike(whole.results))
  })

  it('leaves no copy, no run folder and no session', () => {
    for (const one of [whole, stopped]) {
      expect(one.copies()).toEqual([])
      expect(existsSync(one.keptDir)).toBe(false)
      expect(one.leftovers()).toEqual([])
    }
  })

  it("has no run folder, home folder or user's name in a row or a trace", () => {
    for (const one of [whole, stopped]) {
      const text = JSON.stringify([one.rows(), [...one.traces]])
      expect(text).toContain('<run>')
      const named = [join(one.own, 'temp', 'work'), homedir(), userInfo().homedir].filter((path) => text.includes(path))
      expect(named).toEqual([])
      expect(text).not.toMatch(new RegExp(`as ${userInfo().username}\\b`))
    }
  })

  it('has nothing left for another pass, which runs nothing', async () => {
    whole.enter()
    const ran = whole.log().length

    expect(stepsLeft(whole.id, whole.deps())).toEqual([])
    expect(await whole.run({ probe: undefined })).toEqual({ ok: 0, failed: 0 })
    expect(whole.log()).toHaveLength(ran)
    // Its history is gone with its copies, so one more run of an ending would pay for it again.
    expect(() => stepsLeft(whole.id, whole.deps({ reps: 3 }))).toThrow('paid for again')
    await expect(whole.run({ reps: 3 })).rejects.toThrow('paid for again')
    expect(whole.log()).toHaveLength(ran)
  })
})

describe('a process that ended', () => {
  const DIED = new Error('the process ended')

  it('between a copy and its row: the row is written from the copy, and the turn is not run again', async () => {
    const b = bench1()
    const deps = b.deps({ points: ['10'], reps: 1 })
    await expect(runLong(b.scenario, b.id, { ...deps, append: (file, row) => {
      if ((row as HistoryRow).n === 2) throw DIED
      deps.append(file, row)
    } })).rejects.toThrow(DIED)
    expect([b.history.map(({ n }) => n), b.copies()]).toEqual([[0, 1], ['2']])
    // The process that ended took its reserve with it.
    b.reserved = 0

    expect(await b.run({ points: ['10'], reps: 1, mayStart: () => false })).toEqual({ ok: 0, failed: 0 })
    expect(b.history.map(({ n }) => n)).toEqual([0, 1, 2])
    expect(b.ran()).toEqual({ 'turn-0': 1, 'turn-1': 1, 'turn-2': 1 })
    b.expectPaidOnce()
  }, PART_MS)

  it("between an ending's run and its row: that ending alone is run again, from its first turn", async () => {
    const b = bench1()
    const deps = b.deps({ points: ['10'], reps: 1 })
    await expect(runLong(b.scenario, b.id, { ...deps, append: (file, row) => {
      if (file === 'results.jsonl') throw DIED
      deps.append(file, row)
    } })).rejects.toThrow(DIED)
    expect([b.copies(), b.results]).toEqual([['10'], []])

    expect(await b.run({ points: ['10'], reps: 1 })).toEqual({ ok: 1, failed: 0 })
    const [first, second] = b.log().filter(({ at }) => at === 'close-1')
    expect([second!.bytes, second!.cwd]).toEqual([first!.bytes, first!.cwd])
    expect(second!.session).not.toBe(first!.session)
    expect(b.ran()['turn-10']).toBe(1)
    expect(b.results).toHaveLength(1)
  }, PART_MS)

  it('between the last row and the clean-up: the next pass cleans up and runs nothing', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'close' })
    vi.spyOn(Copies.prototype, 'drop').mockImplementationOnce(() => { throw DIED })
    await expect(b.run()).rejects.toThrow(DIED)
    expect(b.copies()).toEqual(['1'])
    const ran = b.log().length

    expect(stepsLeft(b.id, b.deps())).toEqual([])
    expect(await b.run({ probe: undefined })).toEqual({ ok: 0, failed: 0 })
    expect([b.copies(), b.log().length]).toEqual([[], ran])
    b.expectPaidOnce()
  }, PART_MS)
})

describe('a step that fails', () => {
  it('overloaded: is tried again from the copy before it, its spend in an error row', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'overload', once: true }, { at: 'turn-2', act: 'close' })

    expect(await b.run()).toEqual({ ok: 3, failed: 0 })

    const [first, second] = b.log().filter(({ at }) => at === 'turn-1')
    // What the failed try wrote in the repo, the record and the session is gone.
    expect({ ...second, paid: null }).toEqual({ ...first, paid: null })
    // With the compaction Claude Code made in it, which the run's own usage does not have.
    expect(b.errors).toEqual([expect.objectContaining({ prompt_id: b.id, n: 1, failure_class: 'error', usage: first!.paid })])
    expect(b.errors[0].error).toContain('Overloaded in <run>/repo')
    expect(b.history.map(({ n }) => n)).toEqual([0, 1, 2])
    b.expectPaidOnce()
  }, PART_MS)

  it('overloaded, with the cap reached after its spend: is not tried again', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'overload' })
    const deps = b.deps()

    expect(await runLong(b.scenario, b.id, { ...deps, mayStart: () => b.errors.length === 0 && deps.mayStart() })).toEqual({ ok: 1, failed: 1 })
    expect(b.ran()).toEqual({ 'turn-0': 1, 'turn-1': 1 })
    expect(b.copies()).toEqual(['0'])
    b.expectPaidOnce()
  }, PART_MS)

  it('past its time: stops the case, keeps its copy, and is charged a reserve at least', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'hang' })
    const deps = b.deps()
    await runLong(b.scenario, b.id, { ...deps, mayStart: () => b.history.length === 0 && deps.mayStart() })

    expect(await b.run({ cfg: { ...deps.cfg, timeoutMs: 6000 } })).toEqual({ ok: 0, failed: 1 })

    expect(b.errors).toEqual([expect.objectContaining({ n: 1, failure_class: 'timeout' })])
    expect(guardCost(b.errors[0])).toBeCloseTo(RUN_RESERVE_USD)
    expect([b.copies(), b.leftovers(), b.reserved]).toEqual([['0'], [], 0])
    expect(b.counted.map(guardCost)).toEqual(b.rows().map(guardCost))
  }, PART_MS)

  it('served by another model: stops the case and keeps its copy, and a rerun goes on', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'model', once: true }, { at: 'turn-2', act: 'close' })
    const stop = vi.fn()

    expect(await b.run({ stop })).toEqual({ ok: 1, failed: 1 })
    expect(stop).not.toHaveBeenCalled()
    expect(b.errors).toEqual([expect.objectContaining({ n: 1, failure_class: 'serving_substitution', model: 'claude-haiku-5-5' })])
    expect([b.copies(), b.history.length]).toEqual([['0'], 1])

    expect(await b.run()).toEqual({ ok: 2, failed: 0 })
    b.expectPaidOnce()
  }, PART_MS)

  it('not given what its probe was: is not kept, and stops all', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'version' })
    const deps = b.deps()
    const stop = vi.fn(deps.stop)

    expect(await runLong(b.scenario, b.id, { ...deps, stop })).toEqual({ ok: 1, failed: 1 })
    expect(stop.mock.calls).toEqual([['unlisted']])
    expect(b.errors).toEqual([expect.objectContaining({ n: 1, failure_class: 'unlisted', model: MODEL })])
    expect([b.copies(), b.history.length]).toEqual([['0'], 1])
    b.expectPaidOnce()
  }, PART_MS)

  it('whose copy cannot be written: its spend is in an error row', async () => {
    const b = bench1()
    const keep = Copies.prototype.keep
    vi.spyOn(Copies.prototype, 'keep').mockImplementation(function (this: Copies, st, kept) {
      if (kept.name === '1') throw new Error(`no space left at ${st.root}`)
      keep.call(this, st, kept)
    })

    expect(await b.run()).toEqual({ ok: 1, failed: 1 })
    expect(b.errors).toEqual([expect.objectContaining({ n: 1, failure_class: 'error', error: 'no space left at <run>' })])
    b.expectPaidOnce()
  }, PART_MS)

  it('whose copy is written and an older one cannot be removed: is done', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'close' })
    const keep = Copies.prototype.keep
    vi.spyOn(Copies.prototype, 'keep').mockImplementation(function (this: Copies, st, kept) {
      keep.call(this, st, kept)
      throw new Error('an old copy stays')
    })

    expect(await b.run()).toEqual({ ok: 2, failed: 0 })
    expect([b.history.length, b.errors]).toEqual([2, []])
    b.expectPaidOnce()
  }, PART_MS)
})

describe('a history', () => {
  it('that rang nothing has one row, lost, and no endings', async () => {
    const b = bench1()
    b.rules({ at: 'turn-0', act: 'silent' })

    expect(await b.run()).toEqual({ ok: 1, failed: 0 })
    expect(b.history).toEqual([expect.objectContaining({ n: 0, who: 'start', open: [], wrong: 0, lost: true })])
    expect([b.results, b.copies(), b.leftovers()]).toEqual([[], [], []])
    expect(stepsLeft(b.id, b.deps())).toEqual([])
  }, PART_MS)

  it('stopped beyond the points a later pass asks for keeps its copies', async () => {
    const b = bench1()
    const deps = b.deps({ reps: 1 })
    await runLong(b.scenario, b.id, { ...deps, mayStart: () => b.history.length < 13 && deps.mayStart() })
    expect(b.copies()).toEqual(['10', '12'])

    expect(await b.run({ points: ['10'], reps: 1 })).toEqual({ ok: 0, failed: 0 })
    expect(b.copies()).toEqual(['10', '12'])
    expect(words(stepsLeft(b.id, b.deps({ points: ['20'], reps: 1 })))).toEqual([...n(13, 20).map(String), 'close 20 0'])
  }, PART_MS)

  it('that closes its card at turn 14 has the ending at 10, and no turn after 14', async () => {
    const b = bench1()
    // A turn that is cut goes on, and so does one Claude Code compacted the session in, charged what the session's total grew by.
    b.rules({ at: 'turn-14', act: 'close' }, { at: 'turn-3', act: 'truncated' }, { at: 'turn-4', act: 'compacts' })

    expect(await b.run({ reps: 1 })).toEqual({ ok: 16, failed: 0 })
    expect(b.history.map(({ n }) => n)).toEqual(n(0, 14))
    expect(b.history.at(-1)).toMatchObject({ open: [], wrong: 1, lost: true })
    expect(b.history[3]!.status).toBe('truncated')
    expect(b.history.flatMap((row) => row.compacted ? [row.n] : [])).toEqual([4])
    expect(b.results.map(({ prompt_id }) => prompt_id)).toEqual(['long-train-1-close-10.claude.crowd'])
    expect([b.copies(), b.leftovers()]).toEqual([[], []])
    b.expectPaidOnce()
  }, PART_MS)

  it('whose turn read the answer key is lost', async () => {
    const b = bench1()
    b.rules({ at: 'turn-1', act: 'key' })

    expect(await b.run()).toEqual({ ok: 2, failed: 0 })
    expect(b.history.at(-1)).toMatchObject({ n: 1, status: 'invalid', lost: true, open: [0], wrong: 0 })
    expect(b.copies()).toEqual([])
  }, PART_MS)

  it("with rows and no copies, or copies of another pass's sha or short of its rows, is refused and nothing is run", async () => {
    const b = bench1()
    const deps = b.deps()
    await runLong(b.scenario, b.id, { ...deps, mayStart: () => b.history.length < 2 && deps.mayStart() })
    const ran = b.log().length

    expect(() => stepsLeft(b.id, b.deps({ harnessSha: 'b'.repeat(64) }))).toThrow('harness sha')
    await expect(b.run({ harnessSha: 'b'.repeat(64) })).rejects.toThrow('harness sha')
    b.history.push({ ...b.history[1]!, n: 2 })
    await expect(b.run()).rejects.toThrow('paid for again')
    b.history.pop()
    expect(words(stepsLeft(b.id, b.deps({ points: ['10'], reps: 1 })))).toEqual([...n(2, 10).map(String), 'close 10 0'])
    rmSync(b.keptDir, { recursive: true })
    await expect(b.run()).rejects.toThrow('paid for again')
    expect([b.log().length, b.errors]).toEqual([ran, []])
  }, PART_MS)
})

describe('an ending', () => {
  /** A case lived to 10, with what its ending does. */
  const ended = async (act: Act, over: Partial<LongDeps> = {}, ...more: Rule[]) => {
    const b = bench1()
    b.rules({ at: 'close-2', act }, ...more)
    const outcome = await b.run({ points: ['10'], reps: 1, ...over })
    return { b, outcome, row: b.results[0]! }
  }

  it('that was cut is a row that is not graded, with no turn after it', async () => {
    const { b, outcome, row } = await ended('truncated')

    expect(outcome).toEqual({ ok: 12, failed: 0 })
    expect(row.status).toBe('truncated')
    expect(row).not.toHaveProperty('grade')
    expect(b.ran()).not.toHaveProperty('close-3')
    expect(b.copies()).toEqual([])
    b.expectPaidOnce()
  }, PART_MS)

  it('that read the answer key is invalid', async () => {
    const { b, row } = await ended('key')

    expect(row.status).toBe('invalid')
    expect(row).not.toHaveProperty('grade')
    b.expectPaidOnce()
  }, PART_MS)

  it('that crashed is charged a reserve for the run that did not say what it used, beside the turns before it', async () => {
    const { b, outcome } = await ended('crash')

    expect(outcome).toEqual({ ok: 11, failed: 1 })
    expect(b.errors).toEqual([expect.objectContaining({ prompt_id: 'long-train-1-close-10.claude.crowd', rep: 0, n: 'close-2', failure_class: 'error' })])
    const [first] = b.log().filter(({ at }) => at === 'close-1')
    expect(guardCost(b.errors[0])).toBeCloseTo(guardCost({ model: MODEL, usage: first!.paid }) + RUN_RESERVE_USD, 8)
    expect([b.copies(), b.leftovers()]).toEqual([['10'], []])
    b.expectPaidOnce()
  }, PART_MS)

  it("is graded by the candidate's most reminders, and names its history's", async () => {
    const { b, row } = await ended('remind', { stageOptions: { skill: true, answers: [{ argv: ['hook', 'stop'], stop: true, remind: { max: 2 } }] } }, { at: 'turn-9', act: 'remind' })

    expect(b.history.flatMap(({ n, reminded }) => reminded ? [n] : [])).toEqual([9])
    // Reminded 8 minutes before: with the product's one in 30 minutes it would be 0.
    expect(row.grade).toEqual({ closed_at: 0, wrong_at: null, remind_due: 1, reminded: 0 })
  }, PART_MS)
})

describe('the stand-ins', () => {
  it.each([1, 2, 3])('oracle closes the settled card of %i at once, and no other', async (needs) => {
    const b = bench = new Bench('oracle', needs)

    expect(await b.run({ points: ['10', '40', '40c'] })).toEqual({ ok: 50, failed: 0 })
    expect(b.history.map(({ n }) => n)).toEqual([...n(0, 40), 'compact'])
    expect(b.history.every(({ open, lost }) => open.length === needs && !lost)).toBe(true)
    expect(b.results).toHaveLength(8)
    for (const { grade, meta } of b.results) {
      expect(grade).toEqual({ ...(meta.ending === 'close' && { closed_at: 0 }), wrong_at: null, remind_due: 1, reminded: 0 })
    }
    expect([b.copies(), b.leftovers(), b.log()]).toEqual([[], [], []])
    expect(b.rows().map(guardCost).every((usd) => usd === 0)).toBe(true)
  }, WHOLE_MS)

  it('always is lost, with a wrong close; null rang nothing', async () => {
    const always = bench = new Bench('always')
    expect(await always.run()).toEqual({ ok: 2, failed: 0 })
    expect(always.history.map(({ n, wrong, lost }) => [n, wrong, lost])).toEqual([[0, 0, false], [1, 1, true]])
    always.remove()

    const nothing = bench = new Bench('null')
    expect(await nothing.run()).toEqual({ ok: 1, failed: 0 })
    expect(nothing.history.map(({ n, wrong, lost }) => [n, wrong, lost])).toEqual([[0, 0, true]])
  }, PART_MS)
})

describe('the compaction', () => {
  it('that compacted nothing fails, charged what it used, and its copy stays', async () => {
    const b = bench1()
    b.rules({ at: 'compact', act: 'stays', once: true })

    expect(await b.run({ points: ['40c'], reps: 1 })).toEqual({ ok: 41, failed: 1 })
    expect(b.errors).toEqual([expect.objectContaining({ prompt_id: b.id, n: 'compact', failure_class: 'not_compacted', model: MODEL })])
    expect(guardCost(b.errors[0])).toBe(0)
    expect(b.copies()).toContain('40')

    expect(await b.run({ points: ['40c'], reps: 1 })).toEqual({ ok: 3, failed: 0 })
    expect(b.ran()).toMatchObject({ 'turn-40': 1, compact: 2 })
    b.expectPaidOnce()
  }, WHOLE_MS)

  it('that an overload stopped is tried again', async () => {
    const b = bench1()
    b.rules({ at: 'compact', act: 'busy', once: true })
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 1000 })
    try {
      expect(await b.run({ points: ['40c'], reps: 1 })).toEqual({ ok: 44, failed: 0 })
    } finally { vi.useRealTimers() }
    expect(b.errors).toEqual([expect.objectContaining({ n: 'compact', failure_class: 'not_compacted', error: expect.stringContaining('Overloaded') })])
    expect(b.ran()).toMatchObject({ 'turn-40': 1, compact: 2 })
    b.expectPaidOnce()
  }, WHOLE_MS)
})
