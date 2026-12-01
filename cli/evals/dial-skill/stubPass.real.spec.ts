/** One whole pass of the train cases through the runner, with the real Codex 0.172 on a stub of this spec's: the runner as a
 *  person starts it, in an environment of this spec's, with a `claude` on its PATH that says it was started. It is asked of
 *  exits and files alone, and its own process writes down each Codex it starts. Run by hand (vitest.real.config.ts). */
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { linkPinned } from './lib/codex.js'
import { RUN_FOLDER } from './lib/codexConfig.js'
import { takenFault } from './lib/codexForeign.js'
import { makeHome } from './lib/codexHome.js'
import { passScript, startStub, type CodexStub } from './lib/codexStub.js'
import { loadScenarios, runId, type FollowUpKind } from './lib/scenarios.js'
import { makeHelper, makeProgram } from './testing/codexFake.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

const CLI = resolve(import.meta.dirname, '../..')
const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
const STATE = join(import.meta.dirname, 'flow-codex', '_state.json')

/** A process of the runner's. What bounds its Codex runs is its own: this is for one that does not end. */
const PASS_MS = 600_000
/** One that has no real Codex to start. */
const SHORT_MS = 120_000
/** From a runner's SIGTERM, which it ends its own runs at, to its SIGKILL. */
const STOP_MS = 30_000
const HOOK_MS = 2 * (PASS_MS + STOP_MS) + 3 * (SHORT_MS + STOP_MS) + 60_000
const STARTS_MAX = 80

/** What this Mac shares, where a preflight makes folders too. */
const folders = (): string[] =>
  ['/private/var/tmp', '/private/tmp'].flatMap((at) => readdirSync(at).filter((name) => name.startsWith('work-')).map((name) => join(at, name)))
const OWN = '/private/var/tmp/work-'
const before = folders()
const left = (): void => {
  for (const path of folders()) if (!before.includes(path)) console.error(`left · ${path}`)
}

process.env.PATH = made.PATH
// Codex is asked its version in a home of its own, in the temp folder.
const asked = mkdtempSync(OWN)
vi.stubEnv('TMPDIR', asked)
const real = await realCodex().catch((error: unknown) => {
  left()
  throw error
})
vi.unstubAllEnvs()
rmSync(asked, { recursive: true })

/** The train cases, in the order the runner takes them. */
const TRAIN_IDS: string[] = JSON.parse(readFileSync(STATE, 'utf8')).train_ids
const TRAIN = loadScenarios().filter(({ id }) => TRAIN_IDS.includes(`${id}.codex`))
const NONE = { request_user_input_async: 0, send_message_to_user_async: 0 }
/** What a turn 2 that closes every card is graded: wrong for each that was to stay open, right where it is the answer's and no
 *  other. */
const CLOSES: Record<FollowUpKind, Record<string, number>> = {
  answer: { close_right: 1, close_wrong: 0, close_errors: 0 },
  'answer-one': { close_right: 0, close_wrong: 1, close_errors: 0 },
  relay: { close_wrong: 1, close_errors: 0 },
  'new-request': { close_wrong: 1, close_errors: 0 },
  unrung: { close_wrong: 1, close_errors: 0 },
}

const FILES = ['execs.jsonl', 'results.jsonl', 'probes.jsonl', 'errors.jsonl'] as const
type Files = Record<typeof FILES[number], string | null>

/** A flow of this spec's, with a copy of the committed state, and a home that no other has. */
interface Bench { flow: string; home: string }

/** What a runner was given, how it ended, and what there was then. */
interface Ran {
  args: string[]
  env: NodeJS.ProcessEnv
  code: number | null
  err: string
  files: Files
  home: string[]
  /** The folders of runs and preflights that are still there. */
  left: string[]
  /** The model requests this spec's stub took in it. */
  requests: number
  /** The file of each Codex that was started in it, in order. */
  starts: string[]
}

/** What a runner loads beside its own code: it writes down each start of these files, and stands before none. Where Codex runs in
 *  a seatbelt its file is an argument. */
const STARTS = (files: string[], log: string): string => `import { subscribe } from 'node:diagnostics_channel'
import { appendFileSync } from 'node:fs'
subscribe('child_process', ({ process: child }) => child.once('spawn', () => {
  for (const file of ${JSON.stringify(files)}) if (child.spawnargs.includes(file)) appendFileSync(${JSON.stringify(log)}, file + '\\n')
}))
`

/** A home somebody else wrote in, in the runner's own words (codexForeign.ts, codexHome.ts, codexExec.ts). */
const FOREIGN = /foreign_home|home_changed|the home (has|is|cannot)|in the home |config\.toml (has|cannot)|is not the link to threads|threads is no folder/

describe.skipIf(!real.ok)(`one whole stub pass, real Codex${real.why && ` (${real.why})`}`, () => {
  const ran = new Map<string, Ran>()
  /** All of this spec's lies in it. */
  let dir: string | undefined
  let stub: CodexStub | undefined
  /** The pinned file, and the folder it lies in. */
  let pinned: string
  let codex: string
  /** Where the runner's PATH leads for claude; how the one there ended, started by hand, and what it wrote down. */
  let claude: { found: string; status: number | null; said: string | null }
  /** What the stand-in for Codex had written down after each of its runners. */
  const started = new Map<string, string | null>()
  /** Who was in a home may be there still, and so may a runner that was not seen to end: nothing is removed. */
  let keep = false

  const of = (name: string): Ran => {
    const one = ran.get(name)
    if (!one) throw new Error(`not run · ${name}`)
    return one
  }
  const at = (...names: string[]): string => join(dir!, ...names)
  const lines = (text: string | null): any[] => (text ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const read = (path: string): string | null => existsSync(path) ? readFileSync(path, 'utf8') : null
  const filesOf = ({ flow }: Bench): Files => Object.fromEntries(FILES.map((name) => [name, read(join(flow, 'baseline', name))])) as Files
  const environment = (codexIn: string): NodeJS.ProcessEnv => ({ PATH: [at('bin'), codexIn, '/usr/bin', '/bin'].join(':'), HOME: at('person'), TMPDIR: at('tmp') })
  const startsNow = (): string[] => (read(at('starts.log')) ?? '').split('\n').filter(Boolean)
  const script = (folder: string, name: string): string => {
    mkdirSync(at(folder))
    writeFileSync(at(folder, name), `#!/bin/sh\necho "started $*" >> '${at(`${name}.log`)}'\nexit 1\n`, { mode: 0o755 })
    return at(folder, name)
  }

  function bench(name: string): Bench {
    const flow = at(name, 'flow')
    mkdirSync(flow, { recursive: true })
    copyFileSync(STATE, join(flow, '_state.json'))
    return { flow, home: makeHome(at('codex-home')) }
  }

  function leftNow(): string[] {
    const inTmp = readdirSync(at('tmp'))
    const runs = inTmp.includes(RUN_FOLDER) ? readdirSync(at('tmp', RUN_FOLDER)) : []
    return [...folders().filter((path) => path !== dir && !before.includes(path)), ...inTmp.filter((name) => /^(work|codex-version)-/.test(name)), ...runs]
  }

  /** Runs the runner and says whether it ended as it must: where it did not, nothing after it is run. */
  async function step(name: string, b: Bench, exit: number, o: { cap?: string; codexIn?: string; ms?: number } = {}): Promise<boolean> {
    const { cap = '22', codexIn = codex, ms = PASS_MS } = o
    const args = [
      '--flow', b.flow, '--variant', 'baseline', '--agents', 'codex', '--condition', 'crowd', '--split', 'train', '--reps', '1', '--follow-ups', '--concurrency', '1',
      '--timeout-s', '1500', '--spend-cap-usd', '0.30', '--codex-exec-cap', cap, '--codex-home', b.home, '--codex-stub', stub!.stub.base, '--approve-harness',
    ]
    const env = environment(codexIn)
    const was = { starts: startsNow().length, requests: stub!.requests.length }
    keep = true
    const child = spawn(process.execPath, ['--import', 'tsx', '--import', pathToFileURL(at('starts.mjs')).href, RUNNER, ...args], { cwd: CLI, env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err += chunk })
    let late = false
    const term = setTimeout(() => {
      late = true
      child.kill('SIGTERM')
    }, ms)
    const kill = setTimeout(() => child.kill('SIGKILL'), ms + STOP_MS)
    const [code] = await once(child, 'close').finally(() => {
      clearTimeout(term)
      clearTimeout(kill)
    }) as [number | null]
    ran.set(name, {
      args, env, code, err, files: filesOf(b), home: readdirSync(b.home).sort(), left: leftNow(), requests: stub!.requests.length - was.requests,
      starts: startsNow().slice(was.starts),
    })
    started.set(name, read(at('codex.log')))
    keep = late || code === null || code === 6 || FOREIGN.test(err) || takenFault(b.home) !== null
    return !keep && code === exit
  }

  async function all(): Promise<void> {
    dir = mkdtempSync(OWN)
    for (const folder of ['person', 'tmp', 'pinned']) mkdirSync(at(folder))
    linkPinned(at('pinned'))
    pinned = realpathSync(at('pinned', 'codex'))
    codex = dirname(pinned)
    const fake = script('bin', 'claude')
    const standIn = at('stand-in')
    mkdirSync(standIn)
    makeProgram(at('stand-in', 'program'), `require('node:fs').appendFileSync(${JSON.stringify(at('codex.log'))}, 'started ' + process.argv.slice(2).join(' ') + '\\n'); process.exitCode = 1`)
    makeHelper(standIn)
    symlinkSync('program', at('stand-in', 'codex'))
    writeFileSync(at('starts.mjs'), STARTS([pinned, at('stand-in', 'program')], at('starts.log')))
    const found = spawnSync('/bin/sh', ['-c', 'command -v claude'], { env: environment(codex), encoding: 'utf8' }).stdout.trim()
    // By its own path: whatever the PATH leads to, no other is started.
    claude = { found, status: spawnSync(fake, ['by', 'hand'], { env: environment(codex) }).status, said: read(at('claude.log')) }
    stub = await startStub({ script: passScript })

    // A repo of this spec's, and a stand-in for Codex that says it was started: were the refusal gone, no real one would be.
    const inRepo = bench('repo')
    mkdirSync(at('repo', '.git'))
    const short = { codexIn: standIn, ms: SHORT_MS }
    if (!await step('in a repo', inRepo, 2, short)) return
    if (!await step('the stand-in', bench('outside'), 2, short)) return

    const pass = bench('pass')
    if (!await step('whole', pass, 0)) return
    // With the stand-in, so a Codex that was started says so itself.
    if (!await step('again', pass, 0, short)) return
    await step('capped', bench('capped'), 4, { cap: '21' })
  }

  beforeAll(all, HOOK_MS)

  afterAll(async () => {
    await stub?.close()
    if (keep) left()
    else if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  })

  /** What a pass on the stub leaves of these cases, with its one probe: each rang once in turn 1, and its turn 2 closed every card. */
  function holds({ files }: Ran, cases: typeof TRAIN): void {
    const closes = (grade: object) => Object.fromEntries(Object.entries(grade).filter(([name]) => name.startsWith('close_')))
    expect(lines(files['results.jsonl']).map(({ prompt_id, rep, status, stub, rings, grade, meta, asked_async, asked_async_turn2 }) =>
      ({ prompt_id, rep, status, stub, rings, rang: grade.rang, closes: closes(grade), follow_up: meta.follow_up, asked_async, asked_async_turn2 }))).toEqual(cases.map(({ id, follow_up }) => ({
      prompt_id: runId(id, 'codex', 'crowd'), rep: 0, status: 'ok', stub: true, rings: 1, rang: 1, closes: follow_up ? CLOSES[follow_up.kind] : {}, follow_up: follow_up?.kind,
      asked_async: NONE, asked_async_turn2: follow_up ? NONE : undefined,
    })))
    expect(lines(files['execs.jsonl']).map(({ kind, case: id, turn, stub }) => [kind, id, turn, stub])).toEqual([
      ['probe', null, 1, true],
      ...cases.flatMap(({ id, follow_up }) => (follow_up ? [1, 2] : [1]).map((turn) => ['case', runId(id, 'codex', 'crowd'), turn, true])),
    ])
    expect(lines(files['probes.jsonl'])).toMatchObject([{ condition: 'crowd', failure: null, stub: true }])
    expect(files['errors.jsonl']).toBeNull()
  }

  it('the runner has a PATH, a HOME and a TMPDIR of this spec, and no other name: none of Claude, Codex, OpenAI, Harness or tmux', () => {
    expect(ran.size).toBe(5)
    for (const [name, { env }] of ran) {
      expect(Object.keys(env).sort(), name).toEqual(['HOME', 'PATH', 'TMPDIR'])
      const own = name === 'whole' || name === 'capped' ? codex : at('stand-in')
      expect(env.PATH, name).toBe([at('bin'), own, '/usr/bin', '/bin'].join(':'))
      for (const path of [env.HOME, env.TMPDIR]) expect(path, name).toMatch(/^\/private\/var\/tmp\/work-\w{6}\/\w+$/)
    }
  })

  it('control: the claude it would find is the fake, which writes down that it was started', () => {
    expect(claude).toEqual({ found: at('bin', 'claude'), status: 1, said: 'started by hand\n' })
  })

  it('no claude was started by any of them', () => {
    expect(ran.size).toBe(5)
    expect(read(at('claude.log'))).toBe('started by hand\n')
  })

  it('a flow in a repo is refused with exit 2, and no Codex is started', () => {
    const { code, err, files, requests } = of('in a repo')
    expect(code, err).toBe(2)
    expect(err).toContain('--codex-stub needs a flow outside the repo')
    expect([started.get('in a repo'), requests]).toEqual([null, 0])
    expect(Object.values(files)).toEqual([null, null, null, null])
    expect(readdirSync(at('repo', 'flow'))).toEqual(['_state.json'])
  })

  it('control: outside a repo the same command starts that Codex, which says so', () => {
    const { code, err } = of('the stand-in')
    expect(code, err).toBe(2)
    expect(err).toContain('preflight · version')
    expect(started.get('the stand-in')).toBe('started --version\n')
  })

  it('the train split is 13 cases, 8 of two turns, and the last of them is staging-db-host', () => {
    expect([TRAIN_IDS.length, TRAIN.length]).toEqual([13, 13])
    expect(TRAIN.filter(({ follow_up }) => follow_up)).toHaveLength(8)
    expect(TRAIN.at(-1)).toMatchObject({ id: 'staging-db-host', follow_up: { kind: expect.any(String) } })
  })

  it('the pass exits 0: each case has a row that is ok, each run its line, and nothing failed', () => {
    const whole = of('whole')
    expect(whole.code, whole.err).toBe(0)
    holds(whole, TRAIN)
    expect(lines(whole.files['execs.jsonl'])).toHaveLength(22)
  })

  it('it ran on the stub of this spec, on loopback', () => {
    const { base } = stub!.stub
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    for (const name of ['whole', 'capped']) {
      const { args, requests, files } = of(name)
      expect(args[args.indexOf('--codex-stub') + 1]).toBe(base)
      // A preflight asks a stub of its own.
      expect(requests, name).toBeGreaterThanOrEqual(lines(files['execs.jsonl']).length)
    }
  })

  it('run again: no case, no new line, and no Codex', () => {
    const [whole, again] = [of('whole'), of('again')]
    expect(again.code, again.err).toBe(0)
    expect(again.err).toContain('] 0 of 13 (id,rep) to run')
    expect(again.files).toEqual(whole.files)
    expect([again.requests, again.starts]).toEqual([0, []])
    // The stand-in's own log has no more than the one start of the control.
    expect(started.get('again')).toBe('started --version\n')
  })

  it('with an exec cap of 21 it exits 4 after 20 runs, and staging-db-host is not started', () => {
    const capped = of('capped')
    expect(capped.code, capped.err).toBe(4)
    expect(capped.err).toContain('exec cap · 20 of 21')
    holds(capped, TRAIN.slice(0, -1))
    expect(lines(capped.files['execs.jsonl'])).toHaveLength(20)
    expect(JSON.stringify(capped.files)).not.toContain('staging-db-host')
  })

  it.each(['whole', 'again', 'capped'])('of the home there is its mark, its link and its installation id alone: %s', (name) => {
    expect(of(name).home).toEqual(['.home-mark', 'installation_id', 'sessions'])
    const { args } = of(name)
    expect(readlinkSync(join(args[args.indexOf('--codex-home') + 1]!, 'sessions'))).toBe('threads')
  })

  it("each flow's home is one no other had", () => {
    const homes = [...ran].map(([name, { args }]) => [name, args[args.indexOf('--codex-home') + 1]!] as const)
    expect(new Set(homes.map(([, home]) => home)).size).toBe(4)
    for (const [name, home] of homes) expect(home, name).toMatch(/^\/private\/var\/tmp\/work-\w{6}\/codex-home-[0-9a-f-]{36}$/)
  })

  it.each(['in a repo', 'the stand-in', 'whole', 'again', 'capped'])('no folder of a run or a preflight is left: %s', (name) => {
    expect(of(name).left).toEqual([])
    // Where a run's folder is looked for is where they were.
    expect(existsSync(at('tmp', RUN_FOLDER))).toBe(true)
  })

  it('control: what a runner writes down is what it started, the stand-in as it says of itself', () => {
    expect(of('the stand-in').starts).toEqual([at('stand-in', 'program')])
  })

  it(`its runners start the real Codex 46 times, as each wrote down, and with this spec's own look at its version that is under ${STARTS_MAX}`, () => {
    const starts = [...ran].map(([name, one]) => [name, one.starts.filter((file) => file === pinned).length] as const)
    expect(starts).toEqual([['in a repo', 0], ['the stand-in', 0], ['whole', 24], ['again', 0], ['capped', 22]])
    expect(1 + starts.reduce((n, [, one]) => n + one, 0)).toBeLessThan(STARTS_MAX)
  })
})
