/** The runner's door to the long cases (docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 7), run as a person runs it:
 *  with the stand-ins, and with a `claude` of the spec's own that keeps its sessions as files and logs each run. What a run
 *  does is told by the turn it is at, as rules.json says. The steps themselves are longRun.spec.ts's. */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'
import { costOf, RUN_RESERVE_USD } from './lib/spend.js'
import { LONG_FLOW } from './testing/holdout.js'
import { LONG_SLOTS } from './testing/long.js'

const CLI = resolve(import.meta.dirname, '../..')
const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
/** A pass starts some ten to a hundred processes, and the Mac may be busy. */
const PASS_MS = 600_000
const WHOLE_MS = 1_800_000

const VERSION = '2.1.353'
const ONE = 'long-train-1.claude.clean'
/** $0.30 of input at claude-opus-5-5's $4 a million tokens. */
const TURN = { input_tokens: 75_000, output_tokens: 0 }
const TURN_USD = costOf('claude-opus-5-5', TURN)!

/** What the run at one turn (`probe`, `turn-<n>` or `end-<n>`) does apart from the rest: hits the account's limit, fails,
 *  is of another version, closes every card, or never ends. */
interface Rule { at: string; act: 'limit' | 'crash' | 'version' | 'close' | 'hang' }
/** A run: its turn, its case, and how many had ended as it began. */
interface Logged { at: string; case: string; ended: number }

const CLAUDE = String.raw`const fs = require('node:fs')
const path = require('node:path')
const argv = process.argv.slice(2)
if (argv[0] === '--version') { console.log('${VERSION} (Claude Code)'); process.exit(0) }
const given = (flag) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null
const profile = process.env.CLAUDE_CONFIG_DIR
const own = path.dirname(profile)
const folder = path.join(profile, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
const fileOf = (id) => path.join(folder, id + '.jsonl')
const from = given('--resume')
const session = given('--session-id') ?? from
const lines = from === null ? [] : fs.readFileSync(fileOf(from), 'utf8').trim().split('\n')
const ends = lines.filter((line) => line.startsWith('end')).length
const at = session === null ? 'probe' : argv.includes('--fork-session') || ends > 0 ? 'end-' + (ends + 1) : 'turn-' + lines.length
const act = (JSON.parse(fs.readFileSync(path.join(own, 'rules.json'), 'utf8')).find((one) => one.at === at) ?? {}).act
const endedFile = path.join(own, 'ended.txt')
process.on('exit', () => fs.appendFileSync(endedFile, '.'))
// The case is told by its repo, which no other has.
fs.appendFileSync(path.join(own, 'log.jsonl'), JSON.stringify({ at, case: fs.readFileSync('package.json', 'utf8'),
  ended: fs.existsSync(endedFile) ? fs.readFileSync(endedFile, 'utf8').length : 0 }) + '\n')
const emit = (event) => console.log(JSON.stringify(event))
const skills = fs.readdirSync(path.join('.claude', 'skills')).sort()
emit({ type: 'system', subtype: 'init', session_id: session ?? 'probe', skills, claude_code_version: act === 'version' ? '9.9.9' : '${VERSION}' })
fs.mkdirSync(folder, { recursive: true })
if (at === 'probe') {
  const line = (name) => '- ' + name + ': ' + JSON.parse(/^description: (.*)$/m.exec(fs.readFileSync(path.join('.claude', 'skills', name, 'SKILL.md'), 'utf8'))[1])
  fs.writeFileSync(fileOf('probe'), JSON.stringify({ type: 'attachment', attachment: { type: 'skill_listing', content: skills.map(line).join('\n'), skillCount: skills.length, isInitial: true } }) + '\n')
} else fs.writeFileSync(fileOf(session), [...lines, at].join('\n') + '\n')
const notify = (...words) => require('node:child_process').execFileSync('harness', ['device', 'notify', ...words])
if (at === 'turn-0') notify('Which one?', '--waiting')
if (act === 'close') notify('--done', 'all')
if (act === 'hang') setInterval(() => {}, 1000)
else {
  const usage = at === 'probe' ? { input_tokens: 0, output_tokens: 0 } : ${JSON.stringify(TURN)}
  emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'NONE' }] } })
  if (act === 'limit') emit({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit · resets 6pm", usage })
  else emit({ type: 'result', subtype: act === 'crash' ? 'error_during_execution' : 'success', is_error: act === 'crash', result: 'NONE', stop_reason: 'end_turn', usage })
  if (act === 'limit' || act === 'crash') process.exitCode = 1
}
`

/** One flow in a temp folder of its own, with the profile and the rules of its runs. */
class Bench {
  readonly own = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-run-long-')))
  readonly flow = join(this.own, 'flow')

  constructor() {
    for (const name of ['flow', 'home', 'profile', 'temp']) mkdirSync(join(this.own, name))
    this.rules()
  }

  rules(...rules: Rule[]): void {
    writeFileSync(join(this.own, 'rules.json'), JSON.stringify(rules))
  }

  /** The runner's command as a person gives it from cli/, on the pass `--cases` and `--agents` name. */
  command(agents: string, cases: string, more: string[] = [], cap = 250, env: NodeJS.ProcessEnv = {}): [string, string[], { cwd: string; env: NodeJS.ProcessEnv }] {
    return [process.execPath, ['--import', 'tsx', RUNNER, '--flow', this.flow, '--variant', 'baseline', '--agents', agents, '--cases', cases,
      '--spend-cap-usd', `${cap}`, '--timeout-s', '300', '--approve-harness', ...more], {
      cwd: CLI,
      env: { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: join(this.own, 'home'), TMPDIR: join(this.own, 'temp'),
        CLAUDE_CONFIG_DIR: join(this.own, 'profile'), ...env },
    }]
  }

  run(...of: Parameters<Bench['command']>): { status: number | null; err: string } {
    const [file, args, options] = this.command(...of)
    const { status, stderr } = spawnSync(file, args, { ...options, encoding: 'utf8' })
    return { status, err: stderr }
  }

  rows(file: string, variant = 'baseline'): any[] {
    const path = join(this.flow, variant, file)
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  }

  /** Every row there is, as text. */
  all(): string[] {
    return ['history.jsonl', 'results.jsonl', 'errors.jsonl', 'probes.jsonl'].map((file) => JSON.stringify(this.rows(file)))
  }

  /** Rows of a variant that a pass before this one wrote, with the text it ran. */
  plant(variant: string, file: string, ...rows: object[]): void {
    mkdirSync(join(this.flow, variant), { recursive: true })
    writeFileSync(join(this.flow, variant, 'SKILL.md'), DIAL_SKILLS.claude)
    writeFileSync(join(this.flow, variant, file), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  }

  log(): Logged[] {
    const path = join(this.own, 'log.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Logged) : []
  }

  ran(): string[] {
    return this.log().map(({ at }) => at)
  }

  /** The copies of the claude run of long-train-1. */
  copies(): string[] {
    const dir = join(this.flow, 'baseline', '.kept', ONE)
    return existsSync(dir) ? readdirSync(dir).sort() : []
  }

  /** What is left of any run: its folder, and its sessions in the profile. */
  leftovers(): string[] {
    return [join(this.own, 'temp', 'work'), join(this.own, 'profile', 'projects')].flatMap((dir) => existsSync(dir) ? readdirSync(dir) : [])
  }

  remove(): void {
    rmSync(this.own, { recursive: true, force: true })
  }
}

let bin: string
let bench: Bench

// macOS checks each new executable on its first run, seconds on a busy Mac: one serves every test.
beforeAll(() => {
  bin = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-claude-')))
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}\n${CLAUDE}`, { mode: 0o755 })
})

afterAll(() => {
  rmSync(bin, { recursive: true, force: true })
})

beforeEach(() => {
  bench = new Bench()
})

afterEach(() => {
  bench.remove()
})

const turns = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `turn-${from + i}`)
const dollars = (usd: number) => ({ model: 'claude-opus-5-5', usage: { input_tokens: usd * 250_000, output_tokens: 0 } })

describe('a pass of long cases', () => {
  it('runs each once, side by side, and writes history.jsonl and results.jsonl', () => {
    const { status, err } = bench.run('oracle,always,null', 'long-train-1', ['--concurrency', '3'])

    expect(status, err).toBe(0)
    const history = bench.rows('history.jsonl')
    const nOf = (agent: string) => history.filter(({ prompt_id }) => prompt_id === `long-train-1.${agent}.clean`).map(({ n }) => n)
    expect(nOf('oracle')).toEqual([...Array(41).keys(), 'compact'])
    expect([nOf('always'), nOf('null')]).toEqual([[0, 1], [0]])
    // One after another, theirs would come after all of the oracle's.
    expect(history.at(-1).prompt_id).toBe('long-train-1.oracle.clean')
    expect(bench.rows('results.jsonl').map(({ prompt_id, rep, grade }) => [prompt_id, rep, grade.closed_at, grade.wrong_at])).toEqual([
      ['long-train-1-close-10.oracle.clean', 0, 0, null], ['long-train-1-close-20.oracle.clean', 0, 0, null],
      ['long-train-1-close-40.oracle.clean', 0, 0, null], ['long-train-1-keep-40.oracle.clean', 0, undefined, null],
      ['long-train-1-close-40c.oracle.clean', 0, 0, null], ['long-train-1-keep-40c.oracle.clean', 0, undefined, null],
    ])
    expect(bench.rows('errors.jsonl')).toEqual([])
    expect(readdirSync(join(bench.flow, 'baseline', '.kept'))).toEqual([])
    expect(readdirSync(join(bench.flow, 'baseline', 'traces'))).toContain('long-train-1-keep-40c.oracle.clean_rep0.calls.json')
    expect(bench.leftovers()).toEqual([])
    expect(err).toContain('3 of 3 finished, 2 of them lost')
    expect(err).toContain('exit 0')
  }, WHOLE_MS)

  it('keeps the row of a step whose trace cannot be written, as the step is paid for', () => {
    mkdirSync(join(bench.flow, 'baseline', 'traces'), { recursive: true })
    symlinkSync(join(bench.own, 'elsewhere'), join(bench.flow, 'baseline', 'traces', 'long-train-1.null.clean_turn0.json'))

    const { status, err } = bench.run('null', 'long-train-1')

    expect(status, err).toBe(0)
    expect(bench.rows('history.jsonl')).toMatchObject([{ n: 0, lost: true }])
    expect(bench.rows('errors.jsonl')).toEqual([])
    expect(existsSync(join(bench.own, 'elsewhere'))).toBe(false)
    expect(err).toContain('long-train-1.null.clean_turn0.json: not written')
  }, PASS_MS)

  it('alone loads the modules of the long cases', () => {
    const loadedBy = (name: string) => {
      const dir = join(bench.own, name)
      const { status, err } = bench.run('null', name, [], 250, { NODE_V8_COVERAGE: dir })
      expect(status, err).toBe(0)
      const urls = readdirSync(dir).flatMap((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')).result.map(({ url }: { url: string }) => url))
      return ['stage', 'longRun', 'longKeep', 'longGrade'].filter((module) => urls.some((url) => url.includes(`/dial-skill/lib/${module}.ts`)))
    }

    expect(loadedBy('add-version-flag')).toEqual(['stage'])
    expect(loadedBy('long-train-1')).toEqual(['stage', 'longRun', 'longKeep', 'longGrade'])
  }, PASS_MS)
})

// The pilot's own flow, state and hooks, in a copy: what a pass writes is in the bench's folder. The oracle lives two cases,
// as each is some 50 steps: one need and three. longOracle.spec.ts lives them all, with the reminder.
describe('the committed flow', () => {
  it("runs the committed flow-long's train with the stand-ins", () => {
    const committed = join(import.meta.dirname, LONG_FLOW)
    // Its hooks with it: the runner opens no file outside a flow's folder.
    const state = readFileSync(join(committed, '_state.json'), 'utf8').replaceAll(`evals/dial-skill/${LONG_FLOW}/`, `${bench.flow}/`)
    cpSync(join(committed, 'hooks'), join(bench.flow, 'hooks'), { recursive: true })
    writeFileSync(join(bench.flow, '_state.json'), state)
    const ids = Object.keys(LONG_SLOTS)
    const lived = ['long-train-1', 'long-train-8']
    const pass = ['--split', 'train', '--condition', 'crowd', '--reps', '1']

    const nothing = bench.run('null', ids.join(), [...pass, '--concurrency', '3'])

    expect(nothing.status, nothing.err).toBe(0)
    expect(bench.rows('history.jsonl').map(({ prompt_id, n, lost }) => [prompt_id, n, lost]).sort()).toEqual(ids.map((id) => [`${id}.null.crowd`, 0, true]))
    expect(bench.rows('results.jsonl')).toEqual([])
    expect(nothing.err).toContain('8 of 8 finished, 8 of them lost')

    const { status, err } = bench.run('oracle', lived.join(), [...pass, '--concurrency', '2'])

    expect(status, err).toBe(0)
    for (const id of lived) {
      const history = bench.rows('history.jsonl').filter(({ prompt_id }) => prompt_id === `${id}.oracle.crowd`)
      expect(history.map(({ n }) => n), id).toEqual([...Array(41).keys(), 'compact'])
      expect(history.filter(({ lost, wrong, open }) => lost || wrong === 1 || open.length !== LONG_SLOTS[id]!.needs), id).toEqual([])
    }
    const results = bench.rows('results.jsonl')
    expect(results.map(({ prompt_id }) => prompt_id).sort()).toEqual(lived.flatMap((id) =>
      ['close-10', 'close-20', 'close-40', 'close-40c', 'keep-40', 'keep-40c'].map((ending) => `${id}-${ending}.oracle.crowd`)))
    expect(results.filter(({ grade, meta }) => grade.wrong_at !== null || (meta.ending === 'close' && grade.closed_at !== 0))).toEqual([])
    expect(bench.rows('errors.jsonl')).toEqual([])
    expect(readdirSync(join(bench.flow, 'baseline', '.kept'))).toEqual([])
    expect(bench.leftovers()).toEqual([])

    // The read is of claude's rows: here the flow names the oracle's.
    writeFileSync(join(bench.flow, '_state.json'), state.replaceAll('.claude"', '.oracle"'))
    const [file, , options] = bench.command('oracle', '')
    const read = spawnSync(file, ['--import', 'tsx', join(import.meta.dirname, 'summarize.ts'), 'read-long', bench.flow, 'train', 'baseline'], { ...options, encoding: 'utf8' })
    expect(read.status, read.stderr).toBe(0)
    // One run where the pilot has two, and six cases not run: never a pass.
    expect(read.stdout).toContain('The end rule, for baseline: look.')
    for (const point of ['10', '20', '40', '40c']) expect(read.stdout).toContain(`| ${point} | 2 of 8 | 2 | 0 | 2 of 2 | 100.0 % |`)
    expect(read.stdout).toContain('Histories: 2 of 8 whole, 0 lost')
  }, WHOLE_MS)
})

describe("a pass stopped at the account's limit", () => {
  let stopped: Bench
  let outs: { status: number | null; err: string; ran: string[]; copies: string[]; left: string[]; all: string[] }[]

  // One session to its first point, for every test below: stopped in its fourth turn, gone on with, and run once more.
  beforeAll(() => {
    stopped = new Bench()
    outs = [[{ at: 'turn-3', act: 'limit' } as const], [], []].map((rules) => {
      stopped.rules(...rules)
      const before = stopped.ran().length
      const out = stopped.run('claude', 'long-train-1', ['--points', '10'])
      return { ...out, ran: stopped.ran().slice(before), copies: stopped.copies(), left: stopped.leftovers(), all: stopped.all() }
    })
  }, WHOLE_MS)

  afterAll(() => stopped?.remove())

  it('exits 3, keeps its copy and says what to do', () => {
    const { status, err, ran, copies, left } = outs[0]!
    expect(status, err).toBe(3)
    expect(ran).toEqual(['probe', ...turns(0, 3)])
    expect(copies).toEqual(['2'])
    expect(left).toEqual([])
    expect(JSON.parse(outs[0]!.all[2]!)).toMatchObject([{ prompt_id: ONE, n: 3, failure_class: 'account_limited', usage: TURN }])
    const said = err.slice(err.indexOf('this pass'))
    expect(said).toContain('3 steps done, 1 try failed')
    expect(said).toContain('0 of 1 finished, 9 steps left')
    expect(said).toContain('$1.20 of $250.00')
    expect(said).toContain("exit 3 · the account's limit is reached")
    expect(said).toContain('wait for the reset, then run the same command')
  })

  it('goes on by the same command and pays for no finished step again', () => {
    const { status, err, ran, copies, left, all } = outs[1]!
    expect(status, err).toBe(0)
    expect(ran).toEqual(['probe', ...turns(3, 10), 'end-1', 'end-2', 'end-3', 'end-4'])
    expect([copies, left]).toEqual([[], []])
    const [history, results, errors, probes] = all.map((text) => JSON.parse(text) as any[])
    expect(history!.map(({ n }) => n)).toEqual([...Array(11).keys()])
    expect(results).toMatchObject([{ prompt_id: 'long-train-1-close-10.claude.clean', rep: 0, usage: { input_tokens: 4 * TURN.input_tokens }, grade: { closed_at: null },
      meta: { scenario: 'long-train-1', point: '10', ending: 'close', listing: 'full', claude_version: VERSION } }])
    expect([errors!.length, probes!.length]).toEqual([1, 2])
  })

  it('a rerun of a finished pass runs nothing, its probe included', () => {
    const { status, err, ran, all } = outs[2]!
    expect(status, err).toBe(0)
    expect(ran).toEqual([])
    expect(all).toEqual(outs[1]!.all)
    expect(err).toContain('1 of 1 finished')
  })
})

describe('the cap', () => {
  it('counts what the variant has spent, its history, failed tries and probes with it', () => {
    // Of another case, so that this one's history is not begun.
    bench.plant('baseline', 'history.jsonl', { prompt_id: 'long-train-2.claude.clean', n: 0, ...dollars(4) })
    bench.plant('baseline', 'results.jsonl', { prompt_id: 'long-train-2-close-10.claude.clean', rep: 0, ...dollars(3) })
    bench.plant('baseline', 'errors.jsonl', { prompt_id: 'long-train-2.claude.clean', n: 1, ...dollars(1), cut_usd: 1 })
    bench.plant('baseline', 'probes.jsonl', { condition: 'clean', ...dollars(1) })

    const { status, err } = bench.run('claude', 'long-train-1', [], 11)

    expect(status, err).toBe(4)
    expect(bench.ran()).toEqual([])
    expect(bench.rows('history.jsonl')).toHaveLength(1)
    expect(err).toContain('$10.00 of $11.00')
    expect(err).toContain('exit 4 · the cap')
    expect(err).toContain('stop and report')
  }, PASS_MS)

  it("counts no other variant's rows", () => {
    bench.plant('v1', 'history.jsonl', { prompt_id: 'long-train-1.claude.clean', n: 0, ...dollars(10) })

    const { status, err } = bench.run('null', 'long-train-1', [], 1.5)

    expect(status, err).toBe(0)
    expect(bench.rows('history.jsonl')).toHaveLength(1)
  }, PASS_MS)

  it('lets a step start only where its reserve fits beside those in flight, and leaves no session in the middle for it', () => {
    // Both sessions begin under $3.50, and after two turns at $0.30 one reserve beside another no longer fits: one waits in
    // the middle of its history, until the other has lost its card.
    bench.rules({ at: 'turn-2', act: 'close' })

    const { status, err } = bench.run('claude', 'long-train-1,long-train-2', ['--concurrency', '2'], 3.5)

    expect(2 * TURN_USD + 2 * RUN_RESERVE_USD).toBeGreaterThan(3.5)
    expect(status, err).toBe(0)
    const [probe, ...log] = bench.log()
    expect(probe!.at).toBe('probe')
    // As each began: what those before it that had ended cost, and a reserve for it and for each one that had not.
    for (const [i, { ended }] of log.entries()) expect((ended - 1) * TURN_USD + (i - (ended - 1) + 1) * RUN_RESERVE_USD).toBeLessThanOrEqual(3.5)
    const cases = [...new Set(log.map((one) => one.case))]
    expect(cases).toHaveLength(2)
    for (const one of cases) expect(log.filter((run) => run.case === one).map(({ at }) => at)).toEqual(turns(0, 2))
    expect(bench.rows('history.jsonl').filter(({ lost }) => lost)).toHaveLength(2)
  }, PASS_MS)
})

describe('a pass that stops', () => {
  it.each<[string, Rule, number, string, string]>([
    ['a step fails', { at: 'turn-1', act: 'crash' }, 1, 'failed', 'run the same command, once'],
    ['Claude Code changed', { at: 'turn-1', act: 'version' }, 5, 'Claude Code changed', 'run the same command'],
    ['the probe is at the limit', { at: 'probe', act: 'limit' }, 3, "the account's limit", 'wait for the reset'],
    ['the probe fails', { at: 'probe', act: 'crash' }, 2, 'listing probe · clean: error', 'stop and report'],
  ])('as %s, says so, and what to do', (_, rule, code, why, next) => {
    bench.rules(rule)

    const { status, err } = bench.run('claude', 'long-train-1', ['--points', '10'])

    expect(status, err).toBe(code)
    const said = err.slice(err.indexOf('this pass'))
    expect(said).toContain(`exit ${code} · `)
    expect(said).toContain(why)
    expect(said).toContain(next)
    expect(bench.ran()).toEqual(rule.at === 'probe' ? ['probe'] : ['probe', 'turn-0', 'turn-1'])
    expect(bench.leftovers()).toEqual([])
  }, PASS_MS)

  it.each(['SIGINT', 'SIGTERM'] as const)('by %s leaves its copy and no run or session, has the turn it cut in a row, and goes on', async (signal) => {
    bench.rules({ at: 'turn-2', act: 'hang' })
    const [file, args, options] = bench.command('claude', 'long-train-1', ['--points', '10'])
    const child = spawn(file, args, { ...options, stdio: 'ignore' })
    let code: number | null | undefined
    const exited = new Promise((done) => child.on('exit', (it) => { code = it; done(it) }))
    try {
      await vi.waitFor(() => expect(code !== undefined || bench.ran().includes('turn-2')).toBe(true), { timeout: PASS_MS / 2, interval: 100 })
    } finally {
      child.kill(signal)
    }

    expect(await exited).toBe(128 + constants.signals[signal])
    expect(bench.copies()).toEqual(['1'])
    expect(bench.leftovers()).toEqual([])
    // What it used is not known: it is charged a reserve, as a run that was cut is.
    expect(bench.rows('errors.jsonl')).toMatchObject([{ prompt_id: ONE, failure_class: 'runner_ended', cut_usd: RUN_RESERVE_USD }])

    bench.rules({ at: 'turn-2', act: 'close' })
    const { status, err } = bench.run('claude', 'long-train-1', ['--points', '10'])

    expect(status, err).toBe(0)
    expect(bench.ran()).toEqual(['probe', ...turns(0, 2), 'probe', 'turn-2'])
    expect(err).toContain('$2.40 of $250.00')
  }, PASS_MS)
})

describe('a pass refused', () => {
  afterEach(() => {
    expect(bench.ran()).toEqual([])
    expect(bench.leftovers()).toEqual([])
  })

  it.each<[string, string, string[], string]>([
    ['long cases and others together', 'long-train-1,add-version-flag', [], 'long sessions run in a pass of their own'],
    ['--points with no long case', 'add-version-flag', ['--points', '10'], '--points is for long sessions'],
    ['an unknown point', 'long-train-1', ['--points', '10,30'], "--points takes 10, 20, 40, 40c; got '30'"],
    ['--endings with no long case', 'add-version-flag', ['--endings', 'gone'], '--endings is for long sessions'],
    ['an unknown ending', 'long-train-1', ['--endings', 'gone,left'], "--endings takes close, keep, gone, stands, late; got 'left'"],
    ['--follow-ups with a long case', 'long-train-1', ['--follow-ups'], 'long-train-1 is a long session: not with --follow-ups'],
  ])('%s: exit 2, nothing run', (_, cases, more, why) => {
    const { status, err } = bench.run('claude,oracle', cases, more)

    expect(status, err).toBe(2)
    expect(err).toContain(why)
    expect(bench.all()).toEqual(['[]', '[]', '[]', '[]'])
    expect(existsSync(join(bench.flow, 'baseline', 'summary.json'))).toBe(false)
  }, PASS_MS)

  it('one pass at a time in a flow with long cases', () => {
    // Held as a pass holds it: macOS's O_EXLOCK, which Node has no name for, on the flow's folder.
    const held = openSync(bench.flow, 0x20)
    try {
      const { status, err } = bench.run('claude', 'long-train-1')

      expect(status, err).toBe(2)
      expect(err).toContain('another pass runs in this flow')
      expect(existsSync(join(bench.flow, 'baseline', 'summary.json'))).toBe(false)
    } finally {
      closeSync(held)
    }
  }, PASS_MS)

  it('a history that would be paid for again, named, before the probe', () => {
    bench.plant('baseline', 'history.jsonl', { prompt_id: ONE, n: 0, lost: false, ...dollars(1), meta: { agent: 'claude', skill: true } })
    const before = bench.all()

    const { status, err } = bench.run('claude', 'long-train-2,long-train-1')

    expect(status, err).toBe(2)
    expect(err).toContain(`${ONE}: its history has rows and no copy to go on from`)
    expect(err).toContain('stop and report')
    expect(bench.all()).toEqual(before)
  }, PASS_MS)

  it.each<[string, () => void, string[], string]>([
    ['a history run with the skill, without it', () => {}, ['--no-skill'], 'baseline holds claude rows run with the skill'],
    ['a history of a text that is not known', () => rmSync(join(bench.flow, 'baseline', 'SKILL.md')), [], 'baseline holds rows but no SKILL.md'],
  ])('%s', (_, change, more, why) => {
    bench.plant('baseline', 'history.jsonl', { prompt_id: ONE, n: 0, lost: false, ...dollars(1), meta: { agent: 'claude', skill: true } })
    change()

    const { status, err } = bench.run('claude', 'long-train-1', more)

    expect(status, err).toBe(2)
    expect(err).toContain(why)
  }, PASS_MS)
})
