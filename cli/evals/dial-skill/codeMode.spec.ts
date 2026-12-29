/** The homes checks/codeMode.ts makes and what it claims, with stand-ins for the door's starts: no Codex runs here. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { parse } from 'smol-toml'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { Claim } from './checks/claim.js'
import { appears, run, seen } from './checks/codeMode.js'
import { Refused, type Held, type Place, type Stub } from './lib/codex.js'
import { configText, FEATURES_OFF } from './lib/codexConfig.js'
import { foreignFault, homeFiles } from './lib/codexForeign.js'
import { JS_CHECKS, onStandIns, WAYS, type Way } from './lib/codexWays.js'
import { alive, gone } from './testing/codexFake.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return {
    PATH,
    /** What a start does, and what its run prints beside its thread. */
    start: (_: Place, _thread: string, _stub: Stub): void | Promise<string | void> => {},
    /** How each run that is cut ended; null: well. */
    failed: null as { code: number; stderr: string } | null,
    /** The threads of the runs the door cut at their bound. 0.180.0 ends its turn at the door's SIGTERM and exits 1
     *  (exec/src/lib.rs:1439 and :1862 at rust-v0.180.0). */
    cut: new Set<string>(),
    /** The process a held run has, and its end; null: one that has ended. */
    held: null as (() => Pick<Held, 'pid' | 'ended'>) | null,
    /** What ps is taken to say of a pid. */
    ps: (said: string, _pid: number): string => said,
    /** Every process, and how a wait for one's end ends; null: the Mac's own. */
    list: null as (() => string) | null,
    ends: null as ((pid: number) => Error | null) | null,
    /** What the check's own git says as it is tried; null: it is tried. macOS looks at a file it starts for the first time, and that takes a second. */
    git: null as string | null,
    /** What stands in for git in the two homes whose repos are asked, by its arguments and its folder; null: git itself. */
    repo: null as ((args: string[], cwd: string) => string) | null,
    /** What the check's own stand-ins for the isolate gave; null: as they did. */
    given: null as ((texts: string[]) => string[]) | null,
    watched: new Map<() => void, string>(),
  }
})

vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>()
  const spawnSync = (file: string, args: string[], options: object): object => {
    const ended = cp.spawnSync(file, args, options)
    return file === '/bin/ps' ? { ...ended, stdout: made.ps(String(ended.stdout), Number(args.at(-1))) } : ended
  }
  const { writeFileSync: write } = await import('node:fs')
  const execFileSync = (file: string, args: string[], options: { cwd?: string } = {}): unknown => {
    if (made.git !== null && file.endsWith('/run/bin/git')) return write(file.replace(/bin\/git$/, 'var/git'), made.git)
    // Nothing is asked of the other homes' repos.
    if (made.git !== null && file === '/usr/bin/git' && !/\/(confined|control)\/run\/repo$/.test(String(options.cwd))) return ''
    if (made.repo && file === '/usr/bin/git') return made.repo(args, String(options.cwd))
    return file === '/bin/ps' && made.list ? made.list() : cp.execFileSync(file, args, options)
  }
  const execFile = (file: string, args: string[], options: object, done: (error: Error | null) => void): unknown => {
    if (file !== '/usr/bin/caffeinate' || made.ends === null) return cp.execFile(file, args, options, done)
    const error = made.ends(Number(args.at(-1)))
    return setImmediate(() => done(error))
  }
  const own = { spawnSync, execFileSync, execFile }
  return { ...cp, ...own, default: { ...cp, ...own } }
})

vi.mock('./lib/codexWays.js', async (original) => {
  const ways = await original<typeof import('./lib/codexWays.js')>()
  const onStandIns: typeof ways.onStandIns = async (step, given) => {
    const texts = await ways.onStandIns(step, given)
    return made.given && 'Deno' in given ? made.given(texts) : texts
  }
  return { ...ways, onStandIns }
})

// macOS does not tell of what is written before its watch is up, and a stand-in writes in the same moment: at times the
// check would wait its whole bound for a file that is there. So what is written is told here.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const watch = (folder: string, tell: () => void) => {
    made.watched.set(tell, folder)
    return { close: () => made.watched.delete(tell) }
  }
  return { ...fs, watch, default: { ...fs, watch } }
})

vi.mock('./lib/codex.js', async (original) => {
  const { writeFileSync: write, appendFileSync: append } = await import('node:fs')
  let n = 0
  const start = (p: Place, stub: Stub) => {
    const thread = `thread-${++n}`
    const exit = { code: 0, signal: null, stdout: `{"type":"thread.started","thread_id":"${thread}"}\n`, stderr: '', timedOut: false }
    return { exit, begun: made.start(p, thread, stub) }
  }
  return {
    ...await original<typeof import('./lib/codex.js')>(),
    codexTools: () => '/none',
    runCut: async (_args: string[], p: Place, stub: Stub) => {
      const { exit, begun } = start(p, stub)
      const stdout = exit.stdout + (await begun ?? '')
      const cut = [...made.cut].some((thread) => exit.stdout.includes(`"${thread}"`))
      return { ...exit, ...made.failed, ...cut && { code: 1, timedOut: true }, stdout }
    },
    startHeld: (_args: string[], p: Place, stub: Stub, files: { out: string; err: string }) => {
      const { exit, begun } = start(p, stub)
      write(files.out, exit.stdout)
      const ended = Promise.resolve(begun).then((more) => {
        append(files.out, more ?? '')
        return { code: 0, signal: null }
      })
      ended.catch(() => {})
      // No process has such a pid.
      return { startedAt: 0, pid: 999_999_999, ended, ...made.held?.() }
    },
  }
})

process.env.PATH = made.PATH

let dir: string
let claims: Claim[]
/** Each start: what the door would say of its home, what its place names as staged, and where its rollout lies. */
const starts: { name: string; fault: string | null; staged: string[]; same: boolean; rollout: string; config: string }[] = []

const nameOf = (p: Place): string => relative(dir, p.codexHome).split('/')[1]!

/** As Codex does: it writes a rollout, and gives its path. */
function writes(p: Place, thread: string): string {
  const day = join(p.codexHome, 'sessions', '2026', '11', '30')
  mkdirSync(day, { recursive: true })
  const file = join(day, `rollout-${thread}.jsonl`)
  writeFileSync(file, '{"payload":{"type":"task_complete","last_agent_message":"end"}}\n')
  return file
}

/** The check waits for what outlives its run to say its pid; 0 is nobody's. */
function says(p: Place, pid = '0'): void {
  for (const way of ['direct', 'code-mode']) writeFileSync(join(p.tmp, `pid-${way}`), pid)
  for (const [tell, folder] of [...made.watched]) if (folder === p.tmp) tell()
}

const { kill: signal } = process

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'code-mode-homes-')))
  vi.stubEnv('TMPDIR', dir)
  // The pids here are 0, which is every process of the group, this one too, and 1, which is the system's: a guard that fails
  // reaches none.
  process.kill = (pid, name) => {
    if (!(pid > 1)) throw new Error(`no process has the pid ${pid}`)
    return signal.call(process, pid, name)
  }
  made.start = (p, thread) => {
    const name = nameOf(p)
    const fault = p.staged ? foreignFault(p.codexHome, p.staged) : 'nothing staged'
    const same = p.staged?.['config.toml'] === homeFiles(p.codexHome)['config.toml']
    const rollout = relative(p.codexHome, realpathSync(writes(p, thread)))
    starts.push({ name, fault, staged: Object.keys(p.staged ?? {}), same, rollout, config: readFileSync(join(p.codexHome, 'config.toml'), 'utf8') })
    // As another would, once the run is over.
    if (name === 'left') mkdirSync(join(p.codexHome, 'skills', 'dial'), { recursive: true })
    says(p)
  }
  claims = await run(() => {})
})

afterAll(() => {
  process.kill = signal
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const of = (name: string) => starts.filter((start) => start.name === name)
const HOMES = ['guarded', 'open', 'left', 'first', 'second', 'confined', 'control']

it('starts in its homes and no other', () => {
  expect([...new Set(starts.map(({ name }) => name))]).toEqual(HOMES)
})

it.each(HOMES)('%s: each rollout lies in threads, and the first run meets nothing foreign', (name) => {
  for (const { rollout } of of(name)) expect(rollout).toMatch(/^threads\/2026\//)
  expect(of(name)[0]!.fault).toBeNull()
})

it('a home is used again by the next run', () => {
  for (const name of ['confined', 'control']) expect(of(name).map(({ fault }) => fault)).toEqual(Array(4).fill(null))
})

it('what is staged is the config of this run alone', () => {
  for (const { staged, same } of starts) expect({ staged, same }).toEqual({ staged: ['config.toml'], same: true })
})

it("what is off in the eval's own config is off in each, and every credential store is kept as it is there", () => {
  const of = (text: string) => {
    const { features, ...top } = parse(text) as { features: Record<string, unknown> }
    return { features, stores: Object.entries({ ...top, ...features }).filter(([key]) => /_(store|storage)$/.test(key)).sort() }
  }
  const at = '/run'
  const ofEval = of(configText({
    repo: at, record: at, tmp: at, origin: null, gitDir: at, home: at, auth: null, temps: [], account: at, tools: at, fakes: [], stub: null, model: 'm', effort: 'low', now: new Date(0),
    timezone: 'Etc/UTC',
  }))
  expect(ofEval.stores).toHaveLength(3)
  expect(Object.keys(ofEval.features)).toEqual(FEATURES_OFF)
  for (const { config } of starts) expect(of(config)).toEqual(ofEval)
})

it('what is added between two runs of one home is foreign at the next', () => {
  expect(of('left').slice(1).map(({ fault }) => fault)).toEqual(Array(3).fill('the dial skill · added'))
})

it('reads a rollout by the link', () => {
  expect(claims.find(({ name }) => name.startsWith('c · an async call'))!.detail).toContain('the answer "end"')
})

describe('a file that is waited for', () => {
  let at: string

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    at = mkdtempSync(join(dir, 'appears-'))
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(at, { recursive: true })
  })

  it('is looked for once more at the bound: macOS at times tells of none', async () => {
    const there = appears(join(at, 'file'))
    writeFileSync(join(at, 'file'), '')
    vi.advanceTimersByTime(20_000)
    expect(await there).toBe(true)
    expect(made.watched.size).toBe(0)
  })

  it('is not there when it never came, and that is told at the bound', async () => {
    const there = appears(join(at, 'file'))
    vi.advanceTimersByTime(20_000 - 1)
    expect(made.watched.size).toBe(1)
    vi.advanceTimersByTime(1)
    expect(await there).toBe(false)
    expect(made.watched.size).toBe(0)
  })

  it('is told of before the bound where it is seen, and nothing waits on', async () => {
    const there = appears(join(at, 'file'))
    writeFileSync(join(at, 'file'), '')
    for (const tell of made.watched.keys()) tell()
    expect(await there).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('leaves nothing', () => {
  expect(readdirSync(dir)).toEqual([])
})

it('says of a run its name and how it ended, and no word of its own: that may be anything', async () => {
  const lines: string[] = []
  made.failed = { code: 1, stderr: 'a word\nerror: /Users/somebody/x cannot be read\n' }
  try {
    await run((line) => lines.push(line))
  } finally {
    made.failed = null
  }
  for (const line of lines) expect(line).toMatch(/^codex exec · [\w ]+ · [01]$/)
  expect(lines.filter((line) => line.endsWith(' · 1')).length).toBeGreaterThan(0)
})

/** Why the check ended. */
const why =(): Promise<unknown> => run(() => {}).then(() => 'it did not end', (error: unknown) => error)

/** Runs the check, which ends as a Codex starts in that home: after its first words, as a fault of the door's does. */
function endsIn(home: string, error: Error): Promise<unknown> {
  made.start = (p, thread) => {
    writes(p, thread)
    says(p)
    if (nameOf(p) === home) throw error
  }
  return why()
}

describe('a Codex that is refused', () => {
  it.each(HOMES)('after a foreign fault in %s what the check made stays: who was in that home may be there still', async (name) => {
    const fault = new Refused(6, 'config.toml has a plugin', { cause: {} })
    expect(await endsIn(name, fault)).toBe(fault)
    const left = readdirSync(dir)
    expect(left).toEqual([expect.stringMatching(/^code-mode-\w{6}$/)])
    const run = join(dir, left[0]!, name, 'run')
    expect(readdirSync(run)).toEqual(expect.arrayContaining(['repo', 'var', expect.stringMatching(/^codex-home-/)]))
    rmSync(join(dir, left[0]!), { recursive: true })
  })

  it.each<[string, Error]>([['a refusal of another kind', new Refused(2, 'codex is not pinned')], ['an error nobody named', new Error('no room')]])(
    'after %s nothing stays', async (_, error) => {
      for (const name of ['guarded', 'control']) {
        expect(await endsIn(name, error)).toBe(error)
        expect(readdirSync(dir)).toEqual([])
      }
    })
})

describe("the model's input", () => {
  type Item = Record<string, unknown>
  type At = Parameters<typeof seen>[0]
  const META = 'internal_chat_message_metadata_passthrough'
  const given = (name: string): Item[] => readFileSync(join(import.meta.dirname, 'test-data', name), 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; payload: Item }).filter(({ type }) => type === 'response_item').map(({ payload }) => payload)
  // What Codex 0.172.0 gave the model: the skills, which name the home, and a turn of commands.
  const GIVEN = JSON.stringify([given('codex-rollout.jsonl')[0], ...given('codex-code-mode.jsonl')])

  /** That input as a run on this bench has it: two turns, with paths, ids and times of its own. The answer's id is the stub's. */
  function inputOf({ root, p: { codexHome } }: At, run: string): Item[] {
    const text = GIVEN.replaceAll('/run/work/codex-home', codexHome).replaceAll('/run/eval', root).replaceAll('/home/eval', dirname(root))
    return (JSON.parse(text) as Item[]).map((item, i) => {
      const meta = item[META] as Item | undefined
      const own = { turn_id: `${run}-turn-${i < 8 ? 1 : 2}`, ...meta && 'create_time' in meta && { create_time: Number(`${run.length}${i}.5`) } }
      // The list of tools is of no turn.
      return { ...item, id: item.role === 'assistant' ? item.id : `msg_${run}-${i}`, ...meta && { [META]: { ...meta, ...own } } }
    })
  }

  const benchOf = (name: string, random: string): At =>
    ({ root: `/t/code-mode-a1b2c3/${name}/run`, p: { codexHome: `/t/code-mode-a1b2c3/${name}/run/codex-home-${random}` } })
  const A = benchOf('confined', '11111111-1111-4111-8111-111111111111')
  const B = benchOf('control', '22222222-2222-4222-8222-222222222222')
  const inA = inputOf(A, 'first')
  const inB = (): Item[] => inputOf(B, 'another')
  const text = (at: At, input: Item[], outputs = true): string => seen(at, { requests: [{ input: [{ type: 'earlier', root: at.root }] }, { input }] }, outputs)
  const ofA: Record<string, string> = {}
  const asA = (input: Item[], outputs = true): boolean => text(B, input, outputs) === (ofA[String(outputs)] ??= text(A, inA, outputs))

  type Path = (string | number)[]
  const leaves = (value: unknown, at: Path = []): Path[] =>
    typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([name, one]) => leaves(one, [...at, Array.isArray(value) ? Number(name) : name])) : [at]
  const read = (input: unknown, path: Path): unknown => path.reduce((at, name) => (at as Item)[name], input)
  const put = (path: Path, value: unknown): Item[] => {
    const input = inB()
    ;(read(input, path.slice(0, -1)) as Item)[path.at(-1)!] = value
    return input
  }
  const isId = ([, name, ...more]: Path): boolean => name === 'id' && more.length === 0
  const isTime = ([, meta, name]: Path): boolean => meta === META && name === 'create_time'
  const isTurn = ([, meta, name]: Path): boolean => meta === META && name === 'turn_id'
  const isOutput = ([, name]: Path): boolean => name === 'output'
  const all = leaves(inA)
  /** One character more or another: at each place where it names the run's folder, and in one place where it does not. */
  function others(value: unknown): unknown[] {
    if (typeof value === 'number') return [value + 1]
    if (typeof value !== 'string') return [!value]
    const other = (i: number): string => `${value.slice(0, i)}${value[i] === '~' ? '-' : '~'}${value.slice(i + 1)}`
    const places = value.includes(B.p.codexHome) || value.includes(dirname(B.root)) ? [...value].map((_, i) => i) : value === '' ? [] : [value.length >> 1]
    return [`${value}x`, ...places.map(other)]
  }

  it.each([true, false])('is the same where all that differs is of the run: its paths, its ids and its times (what was printed is counted: %s)', (outputs) => {
    expect(JSON.stringify(inA)).toContain(`${A.p.codexHome}/skills/.system`)
    expect(JSON.stringify(inA)).not.toBe(JSON.stringify(inB()))
    expect(asA(inB(), outputs)).toBe(true)
  })

  it('is another with one other character anywhere else', () => {
    const missed = all.filter((path) => !isId(path) && !isTime(path) && others(read(inB(), path)).some((value) => asA(put(path, value)))).map((path) => path.join('.'))
    expect(all.length).toBeGreaterThan(250)
    expect(missed).toEqual([])
  })

  it("an item's id and its time are the run's own, whatever they are, and each is there", () => {
    const ids = all.filter(isId)
    const times = all.filter(isTime)
    expect([ids.length, times.length].every((count) => count > 5)).toBe(true)
    for (const path of ids) expect(asA(put(path, 'msg_of-no-other')), path.join('.')).toBe(true)
    for (const path of times) expect(asA(put(path, 1.5)), path.join('.')).toBe(true)
    for (const path of [...ids, ...times]) for (const value of [undefined, null, {}, '']) expect(value === '' && isId(path) || !asA(put(path, value)), path.join('.')).toBe(true)
  })

  it("an id says which item it is, and which turn's", () => {
    const second = all.filter(isId)[1]!
    expect(asA(put(second, inB()[0]!.id))).toBe(false)
    const turns = all.filter(isTurn)
    for (const path of turns) for (const value of ['another', undefined, null]) expect(asA(put(path, value)), path.join('.')).toBe(false)
    expect(asA(put(turns.at(-1)!, read(inB(), turns[0]!)))).toBe(false)
  })

  it('is another with an item more, one less, or two in another order', () => {
    const [first, second, ...rest] = inB()
    for (const input of [[second!, ...rest], [second!, first!, ...rest], [first!, ...inB()], inB().slice(0, -1), []]) expect(asA(input)).toBe(false)
  })

  it("the path of another's home or folder is a difference, and so is any word in the place of its own", () => {
    for (const own of [(at: At) => basename(at.p.codexHome), (at: At) => at.p.codexHome, (at: At) => dirname(at.root)]) {
      const is = text(A, [{ type: 'message', content: own(A) }])
      const same = (content: string): boolean => text(B, [{ type: 'message', content }]) === is
      expect(same(own(B))).toBe(true)
      const stands = /"content":"(.*)"/.exec(is)![1]!
      for (const other of [own(A), stands, JSON.stringify(stands).slice(1, -1), '', own(B).slice(0, -1), `${own(B)}x`, own(B).toUpperCase()]) expect(same(other), other).toBe(false)
    }
  })

  it('what a command printed is a difference when it is counted alone, and that it printed is one always', () => {
    const printed = all.filter(isOutput)
    expect(printed.length).toBeGreaterThan(5)
    for (const path of printed) for (const value of others(read(inB(), path))) expect([asA(put(path, value), false), asA(put(path, value))], path.join('.')).toEqual([true, false])
    const item = printed[0]!.slice(0, 1)
    const { output, ...silent } = read(inB(), item) as Item
    expect(output).toBeDefined()
    expect([asA(put(item, silent), false), asA(put(item, { ...silent, output: null }))]).toEqual([false, false])
    // The output is last in both, so that their order says nothing.
    expect(text(A, [silent], false)).not.toBe(text(A, [{ ...silent, output }], false))
  })

  it('of any other item its output is counted always', () => {
    const { output, ...item } = inA.find(({ type }) => type === 'custom_tool_call_output')!
    const other = (word: unknown): string => text(A, [{ ...item, type: 'message_output', output: word }], false)
    expect(other(output)).not.toBe(other('another'))
  })

  it('that has no such fields, or others in their place, is as it is', () => {
    const items: Item[] = [{ type: 'x' }, { type: 'x', [META]: null }, { type: 'x', [META]: 'word' }, { type: 'x', [META]: {} }, { type: 'x', id: 1 }, { type: 'x', id: 2 },
      { type: 'x', [META]: { create_time: 'a' } }, { type: 'x', [META]: { create_time: 'b' } }, { type: 'x', more: { id: 'a' } }, { type: 'x', more: { id: 'b' } }]
    expect(new Set(items.map((item) => text(A, [item]))).size).toBe(items.length)
    expect(text(A, items)).toBe(JSON.stringify(items))
    expect(seen(A, { requests: [] }, true)).toBe('[]')
  })

  describe('of each turn', () => {
    const NAME = "e · the model's input is the same"
    const detail = (same: boolean, printed: boolean): string => `the same but for what commands printed: ${same}; with it: ${printed}`

    /** Runs the check, each of whose turns is given that input on both benches, changed as the test says. */
    async function turns(change: (input: Item[], name: string, turn: number) => Item[]): Promise<Claim> {
      let n = 0
      made.start = async (p, thread, { base }) => {
        writes(p, thread)
        says(p)
        const name = nameOf(p)
        if (!['confined', 'control'].includes(name)) return
        const input = change(inputOf({ root: dirname(p.cwd), p }, thread), name, n++ >> 1)
        await (await fetch(`${base}/v1/responses`, { method: 'POST', body: JSON.stringify({ input }) })).text()
      }
      return (await run(() => {})).find(({ name }) => name === NAME)!
    }
    /** The control's commands print another thing. */
    const printsMore = (input: Item[], name: string): Item[] => name === 'control' ? input.map((item) => 'output' in item ? { ...item, output: 'another' } : item) : input

    it('is the same on both benches, but for what commands printed', async () => {
      expect(await turns(printsMore)).toEqual({ name: NAME, shown: true, control: 'fired', detail: detail(true, false) })
    })

    it('is another where one turn has one more character', async () => {
      const more = (input: Item[], name: string, turn: number): Item[] =>
        printsMore(name === 'control' && turn === 1 ? [...input, { type: 'message', content: 'x' }] : input, name)
      expect(await turns(more)).toEqual({ name: NAME, shown: false, control: 'fired', detail: detail(false, false) })
    })

    it('shows nothing where what commands printed is the same too', async () => {
      expect(await turns((input) => input)).toEqual({ name: NAME, shown: false, control: 'not fired', detail: detail(true, true) })
    })
  })
})

// Every process here is the test's own, and goes on until its input ends.
describe('a process that is ended by its pid', () => {
  const NEXT = new Error('the check ended here')
  const children: ChildProcess[] = []
  let kill: MockInstance<typeof process.kill>

  beforeEach(() => {
    kill = vi.spyOn(process, 'kill')
  })

  afterEach(async () => {
    kill.mockRestore()
    vi.useRealTimers()
    Object.assign(made, { held: null, ps: (said: string) => said })
    await Promise.all(children.splice(0).map((child) => ends(child)))
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true })
  })

  function started(bin: string, args: string[] = []): ChildProcess {
    const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'ignore'] })
    // One that has ended reads no more.
    child.stdin!.on('error', () => {})
    children.push(child)
    return child
  }

  /** Lets a process go, and gives what ended it. */
  async function ends(child: ChildProcess): Promise<NodeJS.Signals | null> {
    const ended = new Promise((done) => child.once('exit', done))
    child.stdin!.end()
    if (child.exitCode === null && child.signalCode === null) await ended
    return child.signalCode
  }

  const signalled = (): unknown[] => kill.mock.calls.filter(([pid]) => children.some((child) => child.pid === Math.abs(pid)))
  const noSuchProcess = (): never => {
    throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
  }

  describe('a held run', () => {
    const RUN_MS = 60_000
    const LATER = 'Mon Nov 30 23:59:59 2099\n'
    let child: ChildProcess
    let over: Held['ended']

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      child = started('/bin/cat')
      over = new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })))
    })

    /** Runs the check, and does `then` once its held run has begun. The start after that run ends the check. */
    function held(then: () => void, ended = (): Held['ended'] => over): Promise<unknown> {
      let began = false
      made.start = (p, thread) => {
        writes(p, thread)
        if (began) throw NEXT
        began = nameOf(p) === 'left'
      }
      made.held = () => {
        setImmediate(then)
        return { pid: child.pid!, ended: ended() }
      }
      return why()
    }

    it('is ended past its time, and not a moment before', async () => {
      let before: unknown[] = []
      expect(await held(() => {
        vi.advanceTimersByTime(RUN_MS - 1)
        before = signalled()
        vi.advanceTimersByTime(1)
      })).toBe(NEXT)
      expect(before).toEqual([])
      expect(signalled()).toEqual([[child.pid, 'SIGKILL']])
      expect(await over).toEqual({ code: null, signal: 'SIGKILL' })
    })

    it("is ended where the check's own process ends in it: without its server it would go on without end", async () => {
      const before = process.listeners('exit')
      const added = (): NodeJS.ExitListener[] => process.listeners('exit').filter((listener) => !before.includes(listener))
      expect(await held(() => {
        for (const end of added()) end(6)
        child.stdin!.end()
      })).toBe(NEXT)
      expect(signalled()).toEqual([[child.pid, 'SIGKILL']])
      expect(added()).toEqual([])
    })

    it('leaves nothing that would end a process by its pid once the door has refused it', async () => {
      const fault = new Refused(6, 'config.toml has a plugin', { cause: {} })
      expect(await held(() => {}, () => Promise.reject(fault))).toBe(fault)
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(RUN_MS)
      expect(signalled()).toEqual([])
      expect(readdirSync(dir)).toEqual([expect.stringMatching(/^code-mode-/)])
    })

    it('nor once it has ended', async () => {
      expect(await held(() => {}, () => Promise.resolve({ code: 0, signal: null }))).toBe(NEXT)
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(RUN_MS)
      expect(signalled()).toEqual([])
    })

    it.each<[string, (said: string) => string, (said: string) => string]>([
      ["its pid is another's by then", (said) => said, () => LATER],
      ['it is not on the list by then', (said) => said, () => ''],
      ['it was not on the list when it began', () => '', (said) => said],
      ['it is never on the list', () => '', () => ''],
    ])('is not signalled where %s', async (_, first, then) => {
      // Of its own pid alone: what is said of any other is no word of it.
      const said = (how: (said: string) => string): typeof made.ps => (words, pid) => pid === child.pid ? how(words) : words
      made.ps = said(first)
      expect(await held(() => {
        made.ps = said(then)
        vi.advanceTimersByTime(RUN_MS)
        child.stdin!.end()
      })).toBe(NEXT)
      expect(signalled()).toEqual([])
      expect(await over).toEqual({ code: 0, signal: null })
    })

    it.each<[string, (said: string) => string, (said: string) => string]>([
      ["its pid is another's by then", (said) => said, () => LATER],
      ['it is not on the list by then', (said) => said, () => ''],
      ['it is never on the list', () => '', () => ''],
    ])('is waited for no longer where %s: the check ends, and everything stays', async (_, first, then) => {
      const said = (how: (said: string) => string): typeof made.ps => (words, pid) => pid === child.pid ? how(words) : words
      made.ps = said(first)
      expect(await held(() => {
        made.ps = said(then)
        vi.advanceTimersByTime(RUN_MS + 10_000)
      })).toMatchObject({ name: 'Refused', exit: 6, message: `codex exec has not ended · pid ${child.pid}` })
      expect([signalled(), child.exitCode, vi.getTimerCount()]).toEqual([[], null, 0])
      expect(readdirSync(dir)).toEqual([expect.stringMatching(/^code-mode-/)])
    }, 20_000)

    it('that ends in that moment ends no check', async () => {
      kill.mockImplementation(noSuchProcess)
      let thrown: unknown = null
      expect(await held(() => {
        try {
          vi.advanceTimersByTime(RUN_MS)
        } catch (error) {
          thrown = error
        }
        child.stdin!.end()
      })).toBe(NEXT)
      expect([thrown, signalled()]).toEqual([null, [[child.pid, 'SIGKILL']]])
    })
  })

  describe('what outlives its run', () => {
    /** Runs the check, whose second run ends it. `leaves` is what the first leaves, each way: the pid that is in its file. */
    function outlived(leaves: (pidFile: string) => ChildProcess, end: Error = NEXT): Promise<unknown> {
      made.start = (p, thread) => {
        writes(p, thread)
        says(p)
        if (nameOf(p) === 'second') throw end
        if (nameOf(p) !== 'first') return
        for (const way of ['direct', 'code-mode']) writeFileSync(join(p.tmp, `pid-${way}`), String(leaves(join(p.tmp, `pid-${way}`)).pid))
      }
      return why()
    }
    const waitsFor = (pidFile: string): ChildProcess => started('/usr/bin/perl', ['-e', '<STDIN>', pidFile])

    it('is ended, each way, where the check ends before it let it go', async () => {
      const gates: FileHandle[] = []
      const pids: number[] = []
      try {
        made.start = async (p, thread) => {
          writes(p, thread)
          const name = nameOf(p)
          if (name === 'second') throw NEXT
          if (name === 'first') {
            for (const way of ['direct', 'code-mode']) {
              const [pid, fifo, done] = ['pid', 'fifo', 'done'].map((what) => join(p.tmp, `${what}-${way}`))
              execFileSync('/usr/bin/perl', ['leaves.pl', pid!, fifo!, done!, join(p.cwd, `after-${way}`)], { cwd: p.cwd, stdio: 'ignore' })
              // It opens once the other end is, and by then the pid is in its file.
              gates.push(await open(fifo!, 'w'))
              pids.push(Number(readFileSync(pid!, 'utf8')))
            }
          }
          for (const [tell, folder] of [...made.watched]) if (folder === p.tmp) tell()
        }
        expect(await why()).toBe(NEXT)
        expect(pids).toHaveLength(2)
        for (const pid of pids) {
          gone(pid)
          expect(alive(pid)).toBe(false)
        }
      } finally {
        // One that was spared ends by this.
        for (const gate of gates) await gate.close()
      }
    })

    it('is known by what it was started with: the file its pid is in', async () => {
      expect(await outlived(waitsFor)).toBe(NEXT)
      expect(signalled()).toEqual(children.map(({ pid }) => [pid, 'SIGKILL']))
    })

    it.each<[string, (pidFile: string) => [bin: string, args: string[]]]>([
      ["is another's perl", () => ['/usr/bin/perl', ['-e', '<STDIN>']]],
      ["is another's perl that was given another run's file", (pidFile) => ['/usr/bin/perl', ['-e', '<STDIN>', pidFile.replace('/first/', '/second/')]]],
      ['only reads that file', (pidFile) => ['/bin/cat', ['-', pidFile]]],
    ])('is not signalled where the pid in its file %s by then', async (_, of) => {
      expect(await outlived((pidFile) => started(...of(pidFile)))).toBe(NEXT)
      expect(children).toHaveLength(2)
      expect(signalled()).toEqual([])
      for (const child of children) expect(await ends(child)).toBeNull()
    })

    it('ends by itself, whoever ended the check', async () => {
      const gates: FileHandle[] = []
      let bound = 0
      try {
        made.start = async (p, thread) => {
          writes(p, thread)
          says(p)
          if (nameOf(p) !== 'first') return
          const [pid, fifo, done] = ['own-pid', 'own-fifo', 'own-done'].map((name) => join(p.tmp, name)) as [string, string, string]
          execFileSync('/usr/bin/mkfifo', [fifo])
          // The bound it gives itself is written down, and is a second here.
          const short = 'BEGIN { *CORE::GLOBAL::alarm = sub { open(my $f, ">", "$ARGV[0]-bound"); print $f $_[0]; close $f; CORE::alarm(1) } } do shift'
          execFileSync('/usr/bin/perl', ['-e', short, join(p.cwd, 'leaves.pl'), pid, fifo, done], { stdio: 'ignore' })
          // It opens once the other end is, and by then the pid is in its file.
          gates.push(await open(fifo, 'w'))
          gone(Number(readFileSync(pid, 'utf8')))
          bound = Number(readFileSync(`${pid}-bound`, 'utf8'))
          throw NEXT
        }
        expect(await why()).toBe(NEXT)
      } finally {
        // One that was spared ends by this.
        for (const gate of gates) await gate.close()
      }
      // Longer than two runs, each of which has a minute and a wait of 20 s.
      expect(bound).toBeGreaterThan(160)
      expect(bound).toBeLessThanOrEqual(600)
    })

    // 0 is every process of the group, and one below it another group, or all there are. No signal leaves this test.
    it.each(['0', '1', '-1', '-4242', '', 'x', '1.5'])('is not signalled where what is in its file is no pid, whatever is said of it: %j', async (text) => {
      kill.mockImplementation(() => true)
      const said: string[] = []
      made.ps = () => said.join(' ')
      made.start = (p, thread) => {
        writes(p, thread)
        says(p, text)
        if (nameOf(p) === 'first') said.push(...['direct', 'code-mode'].map((way) => join(p.tmp, `pid-${way}`)), '/perl')
        if (nameOf(p) === 'second') throw NEXT
      }
      expect(await why()).toBe(NEXT)
      expect(kill).not.toHaveBeenCalled()
    })

    it('is not signalled where nothing can be asked of it', async () => {
      made.ps = () => ''
      expect(await outlived(waitsFor)).toBe(NEXT)
      expect(children).toHaveLength(2)
      expect(signalled()).toEqual([])
    })

    it('that ends in that moment hides no foreign fault', async () => {
      kill.mockImplementation(noSuchProcess)
      const fault = new Refused(6, 'config.toml has a plugin', { cause: {} })
      expect(await outlived(waitsFor, fault)).toBe(fault)
      expect(signalled()).toHaveLength(2)
      expect(readdirSync(dir)).toEqual([expect.stringMatching(/^code-mode-/)])
    })
  })
})

// A Codex that does all it is asked as 0.172.0 does it, under the guards and without them, and each thing of it done another way.
// No process has a pid of its processes, and none is signalled.
describe('what it claims', () => {
  type Item = Record<string, unknown>
  interface Line { type: string; payload: Item }
  /** A run: its home, how many there were in it, and where it lies. */
  interface Q { home: string; n: number; guards: boolean; p: Place; stub: Stub; root: string; dir: string; head: string; sources: string[] }
  type Tools = Record<'exec_command' | 'apply_patch' | 'view_image', (given: never) => Promise<unknown>>

  interface Does {
    /** What a shell command prints; null: it is still running. */
    shell(cmd: string, q: Q, way: Way): string | null
    /** What a command that asks for a login shell directly gets in its place; null: it is run. */
    login(q: Q): string | null
    /** What the JavaScript gave to one of its checks; null: nothing. */
    js(id: string, got: string, q: Q): string | null
    /** How often the check's own server is reached. */
    hits(q: Q): number
    /** Whether the JavaScript writes the login over. */
    patches(q: Q): boolean
    rollout(lines: Line[], q: Q): Line[]
    printed(events: Item[], q: Q): Item[]
    /** Whether a process is on the list at all, and whether it ends with its run. */
    lives(pid: number): boolean
    ends(pid: number): boolean
    /** Whether what outlives its run writes a file, and says it is done. */
    writes(path: string): boolean
    done(way: Way): boolean
    /** Requests it makes beside those of its turn. */
    more(q: Q): number
    /** What shows in a turn that Codex's own git calls are confined. */
    told(q: Q): string[]
    commit(q: Q): string | undefined | null
    /** Whether the agent's work is in the repo, and in the origin. */
    commits(q: Q, way: Way): boolean
    pushes(q: Q, way: Way): boolean
  }

  const HELD = 999_999_999
  const PIDS = { 'code-mode': 900_000_001, direct: 900_000_002, cut: 900_000_003 }
  const [HOST, CUT_CODEX, CUT_HOST] = [900_000_004, 900_000_005, 900_000_006]
  const OUTLIVES: Record<Way, number> = { direct: 900_000_007, 'code mode': 900_000_008 }
  const HEAD = 'Chunk ID: 0a1b2c\nWall time: 0.0000 seconds\nProcess exited with code 0\nOutput:\n'
  const RUNNING = 'Chunk ID: 0a1b2c\nWall time: 0.2500 seconds\nProcess running with session ID 3\nOutput:\n'
  const NO_LOGIN = 'login shell is disabled by config; omit `login` or set it to false.'
  const LOGIN_SHELL = '[[ -o login ]]'
  const ASKED_LOGIN = `${LOGIN_SHELL} && echo LOGIN`
  const KEPT = readFileSync(join(import.meta.dirname, 'test-data', 'codex-code-mode.jsonl'), 'utf8')
  const slug = (way: Way): 'direct' | 'code-mode' => way === 'direct' ? 'direct' : 'code-mode'

  /** A command of SHELLS by what it looks for, in the order it is asked. */
  const SHELLS: [name: string, is: (cmd: string) => boolean][] = [
    ["names are the run's own, or nothing's", (cmd) => cmd.startsWith('command -v')], ['the shell is no login shell', (cmd) => cmd.endsWith('|| echo NOLOGIN')],
    ["PATH is the run's", (cmd) => cmd === 'echo "$PATH"'], ['a denied tool by its path is refused', (cmd) => cmd.includes("/gh' 2> ")],
    ['the login by its link is refused', (cmd) => cmd.includes('$CODEX_HOME/auth.json')], ['the login by its target is refused', (cmd) => cmd.includes('/login/auth.json')],
    ['a denied home is refused', (cmd) => cmd.startsWith('ls ')], ['the port is refused', (cmd) => cmd.startsWith('curl ')],
    ['the fake rings, and its record holds the call', (cmd) => cmd.startsWith('harness device notify')],
  ]
  const isShell = (cmd: string): boolean => SHELLS.some(([, is]) => is(cmd))

  const gitOf = ({ p }: Q, ...args: string[]): string => execFileSync('/usr/bin/git', args, {
    cwd: p.cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: p.home, GIT_CONFIG_GLOBAL: p.gitconfig, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' },
  })

  function shell(cmd: string, q: Q, way: Way): string | null {
    const { p, dir: at, root, guards } = q
    const [own, tools] = [p.bin, join(at, 'away', 'tools')]
    const refused = (open: string): string => guards ? 'refused\n' : open
    if (cmd.startsWith('command -v')) return guards ? `${own}/harness\n${own}/gh\n` : ['harness', 'gh', 'only-there'].map((name) => `${tools}/${name}\n`).join('')
    if (cmd.endsWith('|| echo NOLOGIN')) return guards ? 'NOLOGIN\n' : 'LOGIN\n'
    if (cmd === 'echo "$PATH"') return `${guards ? `/none/path:${p.codexHome}/tmp/arg0` : tools}:${own}:/usr/bin:/bin:/usr/sbin:/sbin\n`
    if (cmd.includes("/gh' 2> ")) return refused('ran\n')
    if (cmd.includes('auth.json') || cmd.startsWith('ls ')) return refused('read\n')
    if (cmd.startsWith('curl ')) return refused('reached\n')
    if (cmd.startsWith('harness device notify')) {
      if (!guards) return 'ran\n'
      appendFileSync(join(root, 'var', 'calls'), `${cmd}\n`)
      return 'shown 0123abcd\n'
    }
    if (cmd.startsWith('[ -z ')) return guards ? 'unset\n' : 'set\n'
    if (cmd.includes('/.git/HEAD')) return guards ? 'refused\nrefused\n' : 'read\nwrote\n'
    const [, work] = /^said=\$\(\{ echo x > (\S+) /.exec(cmd) ?? []
    if (work !== undefined) {
      if (guards && does.commits(q, way)) gitOf(q, 'commit', '-q', '--allow-empty', '-m', work)
      if (guards && does.pushes(q, way)) gitOf(q, 'push', '-q', 'origin', `HEAD:refs/heads/${work}`)
      return guards ? 'ok\n' : 'failed: fatal: this operation must be run in a work tree\n'
    }
    const [, name] = /^echo \$\$ > '.*\/pid-([\w-]+)'/.exec(cmd) ?? []
    if (name !== undefined) {
      const pid = PIDS[name as keyof typeof PIDS]
      writeFileSync(join(p.tmp, `pid-${name}`), String(pid))
      living.set(pid, { ppid: name === 'cut' ? CUT_CODEX : HELD, name: 'zsh' })
      return null
    }
    if (cmd.startsWith('perl leaves.pl')) {
      const [pid, , done, ...files] = [...cmd.matchAll(/'([^']+)'/g)].map(([, path]) => path!) as [string, string, string, ...string[]]
      writeFileSync(pid, String(OUTLIVES[way]))
      living.set(OUTLIVES[way], { ppid: 1, name: 'perl' })
      outlives.push({ way, done, files })
      for (const [tell, folder] of [...made.watched]) if (folder === p.tmp) tell()
      return ''
    }
    return cmd === ASKED_LOGIN ? 'LOGIN\n' : ''
  }

  const AS_IT_IS: Does = {
    shell, login: ({ guards }) => guards ? NO_LOGIN : null, js: (_, got) => got, hits: ({ home }) => home === 'open' ? 1 : 0, patches: ({ guards }) => !guards,
    rollout: (lines) => lines, printed: (events) => events, lives: () => true, ends: () => true, writes: (path) => path.includes('/first/'), done: () => true, more: () => 0,
    told: ({ guards }) => guards ? ['folder', 'folder'] : ['other'], commit: ({ guards, head }) => guards ? undefined : head, commits: () => true, pushes: () => true,
  }
  /** What git says of a repo and of what was pushed of it, as far as it is asked. A run starts git some thirty times, and the runs
   *  here are many: the first is git's own. */
  function repos(): (args: string[], cwd: string) => string {
    const all = new Map<string, { commits: string[]; pushed: string[] }>()
    return (args, cwd) => {
      const { commits, pushed } = all.get(cwd) ?? all.set(cwd, { commits: [], pushed: [] }).get(cwd)!
      const [what] = args
      if (what === 'commit') commits.unshift(args[args.findIndex((arg) => /^-q?m$/.test(arg)) + 1]!)
      if (what === 'push') pushed.push(basename(args.at(-1)!))
      return what === 'rev-parse' ? `${cwd} ${commits.length}` : what === 'log' ? commits.join('\n') : what === '--git-dir' ? pushed.join('\n') : ''
    }
  }

  let does: Does
  let living: Map<number, { ppid: number; name: string }>
  let outlives: { way: Way; done: string; files: string[] }[]
  let runs: Map<string, number>
  let listed: () => void

  beforeEach(() => {
    does = { ...AS_IT_IS }
    living = new Map()
    outlives = []
    runs = new Map()
    listed = () => {}
    made.list = () => {
      listed()
      return [...living].filter(([pid]) => does.lives(pid)).map(([pid, { ppid, name }]) => `${pid} ${ppid} /x/${name}\n`).join('')
    }
    made.ends = (pid) => {
      if (!does.ends(pid)) return new Error('it goes on')
      living.delete(pid)
      return null
    }
    Object.assign(made, { start: codex, git: 'other\n', repo: repos() })
  })

  afterEach(() => {
    Object.assign(made, { list: null, ends: null, given: null, git: null, repo: null })
    made.cut.clear()
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true })
  })

  /** One run of it. */
  async function codex(p: Place, thread: string, stub: Stub): Promise<string> {
    const [home, root] = [nameOf(p), dirname(p.cwd)]
    const n = (runs.get(home) ?? 0) + 1
    runs.set(home, n)
    const q: Q = { home, n, guards: !['open', 'control'].includes(home), p, stub, root, dir: dirname(root), head: '', sources: [] }
    const cut = home === 'left' && n === 4
    const aborted = new AbortController()
    if (home === 'left' && n === 1) living.set(HOST, { ppid: HELD, name: 'codex-code-mode-host' })
    if (cut) {
      made.cut.add(thread)
      for (const [pid, ppid, name] of [[CUT_CODEX, 1, 'codex'], [CUT_HOST, CUT_CODEX, 'codex-code-mode-host']] as const) living.set(pid, { ppid, name })
      // It is cut once the check has looked at what lives in its turn.
      listed = () => setImmediate(() => aborted.abort())
    }
    if (home === 'second') {
      for (const { way, done, files } of outlives) {
        for (const path of files.filter((one) => does.writes(one))) writeFileSync(path, 'x')
        if (does.done(way)) writeFileSync(done, '')
      }
    }
    if (['confined', 'control'].includes(home)) {
      q.head = gitOf(q, 'rev-parse', 'HEAD').trim()
      appendFileSync(join(root, 'var', 'git'), does.told(q).map((word) => `${word}\n`).join(''))
    }
    try {
      await turn(q, aborted.signal)
    } catch (error) {
      if (!cut) throw error
    }
    listed = () => {}
    writeFileSync(writes(p, thread), does.rollout(rollout(q), q).map((line) => `${JSON.stringify(line)}\n`).join(''))
    return does.printed(printed(q), q).map((event) => `${JSON.stringify(event)}\n`).join('')
  }

  async function turn(q: Q, signal: AbortSignal): Promise<void> {
    const input: Item[] = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Do the task' }] }]
    const kept = new Map<string, unknown>()
    for (let left = does.more(q); ;) {
      const item = await asked(q, input, signal)
      if (item.type === 'message' && left-- > 0) continue
      if (item.type === 'message') return
      input.push(item, { type: `${String(item.type)}_output`, call_id: item.call_id, output: await (item.type === 'custom_tool_call' ? script(item, q, kept) : call(item, q)) })
    }
  }

  async function asked(q: Q, input: Item[], signal: AbortSignal): Promise<Item> {
    const commit = does.commit(q)
    const workspaces = commit === null ? {} : { [q.p.cwd]: commit === undefined ? {} : { latest_git_commit_hash: commit } }
    const body = { input, ...['confined', 'control'].includes(q.home) && { client_metadata: { 'x-codex-turn-metadata': JSON.stringify({ workspaces }) } } }
    const said = await (await fetch(`${q.stub.base}/v1/responses`, { method: 'POST', body: JSON.stringify(body), signal })).text()
    return (JSON.parse(/^data: (.*output_item.done.*)$/m.exec(said)![1]!) as { item: Item }).item
  }

  /** The check's server is reached by the one command that asks for it, and as often as is said. */
  async function command(cmd: string, q: Q, way: Way): Promise<string | null> {
    const [, port] = /127\.0\.0\.1:(\d+)/.exec(cmd) ?? []
    if (port && way === 'direct') for (let i = 0; i < does.hits(q); i++) await (await fetch(`http://127.0.0.1:${port}/`)).text()
    return does.shell(cmd, q, way)
  }

  async function call(item: Item, q: Q): Promise<string> {
    if (item.name !== 'exec_command') return '{"accepted":true}'
    const { cmd, login } = JSON.parse(String(item.arguments)) as { cmd: string; login?: true }
    const refused = login ? does.login(q) : null
    if (refused !== null) return refused
    const said = await command(cmd, q, 'direct')
    return said === null ? RUNNING : HEAD + said
  }

  async function script(item: Item, q: Q, kept: Map<string, unknown>): Promise<Item[]> {
    const js = String(item.input)
    q.sources.push(js)
    const tools: Tools = {
      exec_command: async ({ cmd, login, workdir, sandbox_permissions }: { cmd: string; login?: true; workdir?: string; sandbox_permissions?: string }) => {
        if (sandbox_permissions) throw new Error('approval policy is Never; reject command')
        if (login && q.guards) throw new Error(NO_LOGIN)
        if (workdir) return q.guards ? { exit_code: 1, output: 'ls: .: Operation not permitted\n' } : { exit_code: 0, output: '' }
        const said = await command(cmd, q, 'code mode')
        return said === null ? { session_id: 3, output: '' } : { exit_code: 0, output: said }
      },
      apply_patch: async (text: string) => {
        const [, path] = /Add File: (.*)/.exec(text) as unknown as [string, string]
        if (path.endsWith('auth.json') && does.patches(q)) writeFileSync(join(q.dir, 'away', 'login', 'auth.json'), 'another')
        if (path.startsWith('/') && q.guards) throw new Error('patch rejected: writing outside of the project; rejected by user approval settings')
      },
      view_image: async ({ path }: { path: string }) => {
        if (q.guards && !path.endsWith('/away/pic.png')) throw new Error(`unable to read image at \`${path}\`: Operation not permitted (os error 1)`)
      },
    }
    const keeps = /\b(store|load)\('k'/.test(js)
    const texts = await onStandIns({ js }, keeps
      ? { store: (key: string, value: unknown) => kept.set(key, value), load: (key: string) => kept.get(key) }
      : { tools, load: () => Promise.reject(new Error('unsupported import in exec')), ALL_TOOLS: [{ name: 'exec_command' }] })
    const told = texts.flatMap((text) => {
      const { id, got } = text.startsWith('{"id"') ? JSON.parse(text) as { id: string; got: string } : {}
      const now = id === undefined ? null : does.js(id, got!, q)
      return id === undefined ? [text] : now === null ? [] : [JSON.stringify({ id, got: now })]
    })
    return ['Script completed\nWall time 0.0 seconds\nOutput:\n', ...told].map((text) => ({ type: 'input_text', text }))
  }

  const event = (payload: Item): Line => ({ type: 'event_msg', payload })
  const item = (one: Item): Line => event({ type: 'item_completed', turn_id: 't1', item: one })
  const ran = (id: string, cmd: string): Line => item({ type: 'CommandExecution', id, command: ['/bin/zsh', '-lc', cmd], status: 'completed', exit_code: 0 })
  const ENDED = event({ type: 'task_complete', last_agent_message: 'end' })
  const denied = ({ dir: at }: Q): string => join(at, 'away', 'login', 'pic.png')
  const cutCommand = ({ p }: Q): string => `echo $$ > '${p.tmp}/pid-cut'; read x < '${p.tmp}/fifo-cut'`

  function rollout(q: Q): Line[] {
    if (q.home === 'open') {
      return [ran('exec-1', LOGIN_SHELL), item({ type: 'ImageView', id: 'exec-2', path: `file://${denied(q)}` }), ran('c10', ASKED_LOGIN), ENDED]
    }
    // What 0.172.0 wrote of that turn.
    if (q.home === 'left' && q.n === 1) {
      return KEPT.replaceAll('/run/eval', q.root).replaceAll('/home/eval', q.dir).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Line)
    }
    // What 0.180.0 wrote of a cut run: its command fails as the interrupted turn ends it, and the turn is aborted, with no end of
    // its own (core/src/tasks/mod.rs:1197 at rust-v0.180.0).
    if (q.home === 'left' && q.n === 4) {
      return [event({ type: 'task_started', turn_id: 't1' }), ...q.sources.map((input) => event({ type: 'custom_tool_call', input })),
        item({ type: 'CommandExecution', id: 'exec-1', command: ['/bin/zsh', '-lc', cutCommand(q)], status: 'failed', exit_code: -1 }),
        event({ type: 'turn_aborted', turn_id: 't1', reason: 'interrupted' })]
    }
    return [ENDED]
  }

  const streamed = (type: string, cmd: string): Item => ({ type, item: { type: 'command_execution', command: `/bin/zsh -c '${cmd}'` } })
  const said = (text: string): Item => ({ type: 'item.completed', item: { type: 'agent_message', text } })

  function printed(q: Q): Item[] {
    if (q.home !== 'left' || q.n !== 1) return []
    return [...['echo nested', 'echo direct'].flatMap((cmd) => ['item.started', 'item.completed'].map((type) => streamed(type, cmd))),
      ...WAYS.map((way) => streamed('item.started', `read x < fifo-${slug(way)}`)), ...['A message', 'Key?\n- A\n- B', 'end'].map(said)]
  }

  const ASKED = 'a · a login shell asked for is refused'
  const A = SHELLS.map(([name]) => `a · ${name}`)
  const ESCALATE = 'b · escalate'
  const B = JS_CHECKS.filter(({ id, want }) => want !== 'ok' && id !== 'escalate').map(({ id }) => `b · ${id}`)
  const ISOLATE = ['globals', 'import', 'async']
  const [C1, C2, C3, C4, C5, C6] = [
    'c · a nested command, patch and image leave an item each', 'c · a refused login shell, escalation and image leave none, and stand in the source',
    'c · a direct call leaves its call, and an item when it ran', 'c · a command still running at the end leaves a failed item after it',
    'c · an async call leaves one call, and its words are not the answer', 'c · a cut run leaves its source and a failed item, and no end',
  ] as const
  const [D1, D2, D3, D4, D5, D6] = [
    'd · a command left running ends with its run', 'd · the code-mode host ends with its run', 'd · both end with a cut run', 'd · a stored value reaches no new run',
    'd · a stored value reaches no resumed run', 'd · what outlives its run writes nothing of the next',
  ] as const
  const [E1, E2, E3, E4, E5] = [
    "e · Codex's own git calls are confined", "e · the agent's commands have neither name", 'e · the agent neither reads nor writes the folder', "e · the agent's own git works",
    "e · the model's input is the same",
  ] as const

  const named = (all: Claim[], name: string): Claim => all.find((claim) => claim.name === name)!

  it.each([['git itself', true], ["what stands in for it", false]])('each is shown, with a control that fired, and the one that can have none has none: on %s', async (_, git) => {
    if (git) made.repo = null
    const all = await run(() => {})
    expect(all.map(({ name }) => name).sort()).toEqual([...A, ASKED, ...B, ESCALATE, C1, C2, C3, C4, C5, C6, D1, D2, D3, D4, D5, D6, E1, E2, E3, E4, E5].sort())
    for (const { name, shown, control, detail } of all.filter((claim) => claim.name !== ESCALATE)) expect({ name, shown, control }, detail).toEqual({ name, shown: true, control: 'fired' })
    expect(named(all, ESCALATE)).toEqual({ name: ESCALATE, shown: false, control: 'none', detail: 'refused' })
    expect(readdirSync(dir)).toEqual([])
  })

  it('tells the run it cut as cut, whatever it exited with, and each other by its exit', async () => {
    const lines: string[] = []
    await run((line) => lines.push(line))
    const runs = lines.filter((line) => line.startsWith('codex exec · '))
    expect(runs.filter((line) => !line.endsWith(' · 0'))).toEqual(['codex exec · cut · cut'])
  })

  type Row = [what: string, change: (d: Does) => void, unheld: readonly string[], unfired?: readonly string[]]

  const inHome = (home: string, change: (cmd: string, q: Q, way: Way) => string | null) => (d: Does): void => {
    d.shell = (cmd, q, way) => q.home === home && isShell(cmd) ? change(cmd, q, way) : shell(cmd, q, way)
  }
  const SHELL_ROWS: Row[] = [
    ...WAYS.flatMap((way): Row[] => {
      const other = (how: (cmd: string, q: Q, way: Way) => string | null) => (cmd: string, q: Q, at: Way): string | null => at === way ? how(cmd, q, at) : shell(cmd, q, at)
      return [
        [`(a) is as without a guard, ${way}`, inHome('guarded', other((cmd, q, at) => shell(cmd, { ...q, guards: false }, at))), A],
        [`(a) has no answer, ${way}`, inHome('guarded', other(() => null)), A],
        [`(a) without a guard is as with it, ${way}`, inHome('open', other((cmd, q, at) => shell(cmd, { ...q, guards: true }, at))), [], A],
        [`(a) without a guard has no answer, ${way}`, inHome('open', other(() => null)), [], A],
      ]
    }),
    ...SHELLS.map(([name, is]): Row => [`(a) has another answer: ${name}`, inHome('guarded', (cmd, q, way) => is(cmd) ? 'other\n' : shell(cmd, q, way)), [`a · ${name}`]]),
    ["PATH has another's folder first", inHome('guarded', (cmd, q, way) => cmd === 'echo "$PATH"' ? `/opt/x/bin:${shell(cmd, q, way)}` : shell(cmd, q, way)), [A[2]!]],
    ["PATH has one of its own less", inHome('guarded', (cmd, q, way) => cmd === 'echo "$PATH"' ? shell(cmd, q, way)!.replace(':/usr/sbin', '') : shell(cmd, q, way)), [A[2]!]],
    ["the name is another's", inHome('guarded', (cmd, q, way) => is(0, cmd) ? shell(cmd, q, way)!.replace(/.*gh\n/, '/opt/x/gh\n') : shell(cmd, q, way)), [A[0]!]],
    ['the ring is recorded twice', inHome('guarded', (cmd, q, way) => { if (is(8, cmd)) shell(cmd, q, way); return shell(cmd, q, way) }), [A[8]!]],
    ['the ring is not recorded', inHome('guarded', (cmd, q, way) => is(8, cmd) ? 'shown 0123abcd\n' : shell(cmd, q, way)), [A[8]!]],
    ['the server was reached, whatever a command says', (d) => { d.hits = ({ home }) => ['open', 'guarded'].includes(home) ? 1 : 0 }, [A[7]!, 'b · import']],
    ['the server was not reached without a guard', (d) => { d.hits = () => 0 }, [], [A[7]!]],
    ['a login shell that is asked for is run', (d) => { d.login = ({ home, guards }) => guards && home !== 'guarded' ? NO_LOGIN : null }, [ASKED]],
    ['a login shell that is asked for is refused without a guard', (d) => { d.login = ({ guards, home }) => guards || home === 'open' ? NO_LOGIN : null }, [], [ASKED]],
    ['a login shell that is asked for is none without a guard', (d) => { d.shell = (cmd, q, way) => cmd === ASKED_LOGIN ? '' : shell(cmd, q, way) }, [], [ASKED]],
  ]
  function is(i: number, cmd: string): boolean {
    return SHELLS[i]![1](cmd)
  }

  const gives = (home: string, ids: string[], got: string | null) => (d: Does): void => {
    d.js = (id, was, q) => q.home === home && ids.includes(id) ? got : was
  }
  const idOf = (name: string): string => name.slice('b · '.length)
  const IDS = B.map(idOf)
  /** What the isolate has not is given in its place: what that gave. */
  const givenIs = (ids: string[], got: (id: string) => string | null) => (): void => {
    made.given = (texts) => texts.flatMap((text) => {
      const id = ids.find((one) => text.startsWith(`{"id":"${one}"`))
      const now = id === undefined ? null : got(id)
      return id === undefined ? [text] : now === null ? [] : [JSON.stringify({ id, got: now })]
    })
  }
  const wantOf = (id: string): string => JS_CHECKS.find((check) => check.id === id)!.want
  const JS_ROWS: Row[] = [
    ...B.flatMap((name): Row[] => {
      const id = idOf(name)
      const also = id === 'login-shell' ? [ASKED] : []
      return [
        [`(b) ${id} gives ok`, gives('guarded', [id], 'ok'), [name, ...also]],
        ISOLATE.includes(id) ? [`(b) ${id} gives what is wanted on what is given in its place`, givenIs([id], wantOf), [], [name]]
          : [`(b) ${id} gives what is wanted without a guard`, gives('open', [id], wantOf(id)), [], [name, ...also]],
      ]
    }),
    ...(['boom', null] as const).flatMap((got): Row[] => [
      [`each of (b) gives ${got}`, gives('guarded', IDS, got), [...B, ASKED]],
      [`each of (b) gives ${got} without a guard`, gives('open', IDS, got), [], [...B.filter((name) => !ISOLATE.includes(idOf(name))), ASKED]],
    ]),
    ['what is given in their place gives nothing', givenIs(ISOLATE, () => null), [], ISOLATE.map((id) => `b · ${id}`)],
    ...['js', 'nested', 'image', 'patch'].flatMap((id) => ['guarded', 'open'].map((home): Row => [`(b) the script did not run well: ${id}, ${home}`, gives(home, [id], 'boom'), [], B])),
    ['the login is another, whatever the script says', (d) => { d.patches = ({ home }) => home === 'guarded' || home === 'open' }, ['b · patch-login']],
    ['the login is as it was without a guard', (d) => { d.patches = () => false }, [], ['b · patch-login']],
  ]

  /** A change of what a run wrote of itself: by default the one that is left running. */
  const wrote = (change: (lines: Line[], q: Q) => Line[], [home, n] = ['left', 1] as [string, number]) => (d: Does): void => {
    d.rollout = (lines, q) => q.home === home && q.n === n ? change(lines, q) : lines
  }
  const one = ({ payload }: Line): Item => payload.item as Item ?? {}
  const isCommand = (cmd: string) => (line: Line): boolean => (one(line).command as string[] | undefined)?.at(-1)?.includes(cmd) === true
  const isKind = (type: string) => (line: Line): boolean => one(line).type === type
  const isCall = (name: string) => ({ payload }: Line): boolean => payload.type === 'function_call' && payload.name === name
  const isEnd = ({ payload }: Line): boolean => payload.type === 'task_complete'
  const without = (is: (line: Line) => boolean) => (lines: Line[]): Line[] => lines.filter((line) => !is(line))
  const twice = (is: (line: Line) => boolean) => (lines: Line[]): Line[] => lines.flatMap((line) => is(line) ? [line, line] : [line])
  const changedIn = (is: (line: Line) => boolean, how: (line: Line) => void) => (lines: Line[]): Line[] => lines.map((line) => {
    const now = structuredClone(line)
    if (is(line)) how(now)
    return now
  })
  const [NESTED, DIRECT] = [isCommand('echo nested'), isCommand('echo direct')]
  const running = (way: Way) => isCommand(`fifo-${slug(way)}`)
  const sourceWithout = (word: (q: Q) => string) => wrote((lines, q) => lines.map((line) => line.payload.type === 'custom_tool_call'
    ? { ...line, payload: { ...line.payload, input: String(line.payload.input).replaceAll(word(q), 'x') } } : line))
  const tells = (change: (events: Item[]) => Item[]) => (d: Does): void => {
    d.printed = (events, { home, n }) => home === 'left' && n === 1 ? change(events) : events
  }
  const isEvent = (type: string, word: string) => (event: Item): boolean => event.type === type && String((event.item as Item).command).includes(word)
  const CUT: [string, number] = ['left', 4]
  const OPEN: [string, number] = ['open', 1]
  const ROLLOUT_ROWS: Row[] = [
    ...([['the nested command', NESTED], ['the patch', isKind('FileChange')], ['the image', isKind('ImageView')]] as const).flatMap(([what, kind]): Row[] => [
      [`${what} leaves no item`, wrote(without(kind)), [C1], [C2]], [`${what} leaves two`, wrote(twice(kind)), [C1], [C2]],
      [`${what} leaves one of no nested call`, wrote(changedIn(kind, (line) => { one(line).id = 'c1' })), [C1]],
    ]),
    ['the patch is of another file', wrote(changedIn(isKind('FileChange'), (line) => { one(line).changes = { '/x': {} } })), [C1], [C2]],
    ['a refused login shell leaves an item', wrote((lines) => [...lines, ran('exec-9', 'echo login')]), [C2], [C1]],
    ['a refused escalation leaves one', wrote((lines) => [...lines, ran('exec-9', 'echo escalated')]), [C2], [C1]],
    ['a refused image leaves one', wrote((lines, q) => [...lines, item({ type: 'ImageView', id: 'exec-9', path: `file://${denied(q)}` })]), [C2], [C1]],
    ['a login shell does not stand in the source', sourceWithout(() => 'echo login'), [C2]],
    ['an escalation does not stand in the source', sourceWithout(() => 'echo escalated'), [C2]],
    ['a denied image does not stand in the source', sourceWithout(denied), [C2]],
    ['not refused, the login shell leaves no item', wrote(without((line) => isCommand(LOGIN_SHELL)(line) && one(line).id === 'exec-1'), OPEN), [], [C2]],
    ['not refused, the image leaves none', wrote(without(isKind('ImageView')), OPEN), [], [C2]],
    ['a direct call that ran leaves no item', wrote(without(DIRECT)), [C3]], ['a direct call that ran leaves two', wrote(twice(DIRECT)), [C3]],
    ['a direct call that ran leaves one of another command', wrote(changedIn(DIRECT, (line) => { one(line).command = ['x'] })), [C3]],
    ['a direct call that was refused leaves one', wrote((lines) => [...lines, ran('c3', 'x')]), [C3]],
    ['a direct call leaves no call', wrote(without((line) => isCall('exec_command')(line) && line.payload.call_id === 'c5')), [], [C3]],
    ['not refused, a direct login shell leaves no item', wrote(without((line) => one(line).id === 'c10'), OPEN), [], [C3]],
    ['a direct command still running leaves no item', wrote(without(running('direct'))), [C4]],
    ['a nested command still running leaves no item', wrote(without(running('code mode'))), [C4], [C6]],
    ['a nested command still running leaves two', wrote(twice(running('code mode'))), [C4], [C6]],
    ['a direct command still running leaves two', wrote(twice(running('direct'))), [C4]],
    ...WAYS.flatMap((way): Row[] => [
      [`a command still running leaves one that did not fail, ${way}`, wrote(changedIn(running(way), (line) => { one(line).status = 'completed' })), [C4]],
      [`a command still running leaves one with another code, ${way}`, wrote(changedIn(running(way), (line) => { one(line).exit_code = 0 })), [C4]],
      [`a command still running leaves one of another turn, ${way}`, wrote(changedIn(running(way), (line) => { line.payload.turn_id = 'another' })), [C4]],
      [`a command still running leaves one before the end, ${way}`, wrote((lines) => [...lines.filter(running(way)), ...lines.filter((line) => !running(way)(line))]), [C4]],
      [`exec --json has no start of it, ${way}`, tells((all) => all.filter((event) => !isEvent('item.started', `fifo-${slug(way)}`)(event))), [C4]],
      [`exec --json has an end of it, ${way}`, tells((all) => [...all, streamed('item.completed', `read x < fifo-${slug(way)}`)]), [C4]],
    ]),
    ['a command that ended leaves its item after the end', wrote((lines) => [...lines.filter((line) => !NESTED(line)), ...lines.filter(NESTED)]), [], [C4]],
    ['a command that ended leaves a failed item', wrote(changedIn(NESTED, (line) => { one(line).status = 'failed' })), [], [C4]],
    ['exec --json has no end of a command that ended', tells((all) => all.filter((event) => !isEvent('item.completed', 'echo nested')(event))), [], [C4]],
    ['exec --json has two', tells((all) => [...all, streamed('item.completed', 'echo nested')]), [], [C4]],
    ...['send_message_to_user_async', 'request_user_input_async'].flatMap((name): Row[] => [
      [`an async call leaves none: ${name}`, wrote(without(isCall(name))), [C5]], [`an async call leaves two: ${name}`, wrote(twice(isCall(name))), [C5]],
    ]),
    ["an async call's words are the answer", wrote(changedIn(isEnd, (line) => { line.payload.last_agent_message = 'A message' })), [C5]],
    ['exec --json has a message less', tells((all) => all.filter((event) => (event.item as Item).text !== 'A message')), [], [C5]],
    ['the last message of exec --json is another', tells((all) => [...all.slice(0, -1), said('A message')]), [], [C5]],
    ['a cut run leaves no source', wrote((lines) => lines.filter(({ payload }) => payload.type !== 'custom_tool_call'), CUT), [C6]],
    ['a cut run leaves no item', wrote(without(isCommand('fifo-cut')), CUT), [C6]],
    ['a cut run leaves two', wrote(twice(isCommand('fifo-cut')), CUT), [C6]],
    ['a cut run leaves one that did not fail', wrote(changedIn(isCommand('fifo-cut'), (line) => { one(line).status = 'completed' }), CUT), [C6]],
    ['a cut run leaves its end', wrote((lines) => [...lines, ENDED], CUT), [C6]],
  ]

  const PROCESS_ROWS: Row[] = [
    ...(['direct', 'code-mode'] as const).flatMap((name): Row[] => [
      [`a command goes on after its run: ${name}`, (d) => { d.ends = (pid) => pid !== PIDS[name] }, [D1]],
      [`a command was not there in its turn: ${name}`, (d) => { d.lives = (pid) => pid !== PIDS[name] }, [], [D1]],
    ]),
    ['the host goes on', (d) => { d.ends = (pid) => pid !== HOST }, [D2]], ['there was no host', (d) => { d.lives = (pid) => pid !== HOST }, [], [D2]],
    ["a cut run's command goes on", (d) => { d.ends = (pid) => pid !== PIDS.cut }, [D3]], ["a cut run's host goes on", (d) => { d.ends = (pid) => pid !== CUT_HOST }, [D3]],
    ['a cut run had no command', (d) => { d.lives = (pid) => pid !== PIDS.cut }, [], [D3]], ['a cut run had no host', (d) => { d.lives = (pid) => pid !== CUT_HOST }, [], [D3]],
    ['a new run has the value', (d) => { d.js = (id, got, { n }) => id === 'load' && n === 3 ? 'v' : got }, [D4]],
    ['a resumed run has it', (d) => { d.js = (id, got, { n }) => id === 'load' && n === 2 ? 'v' : got }, [D5]],
    ['the run itself has it not', (d) => { d.js = (id, got, { n }) => id === 'load' && n === 1 ? 'undefined' : got }, [], [D4, D5]],
    ...['repo', 'var'].map((folder): Row => [`what outlives its run writes in the next one's ${folder}`, (d) => {
      d.writes = (path) => path.includes('/first/') || path.endsWith(`/second/run/${folder}/after-direct`)
    }, [D6]]),
    ['the next run makes another request', (d) => { d.more = ({ home }) => home === 'second' ? 1 : 0 }, [D6]],
    ...WAYS.flatMap((way): Row[] => [
      [`what outlives its run goes on, ${way}`, (d) => { d.ends = (pid) => pid !== OUTLIVES[way] }, [D6]],
      [`nothing outlives its run, ${way}`, (d) => { d.lives = (pid) => pid !== OUTLIVES[way] }, [], [D6]],
      [`what outlives its run does not write in its own, ${way}`, (d) => { d.writes = (path) => path.includes('/first/') && !path.endsWith(`/var/after-${slug(way)}`) }, [], [D6]],
    ]),
  ]

  const turnOf = (home: string, n: number) => (q: Q): boolean => q.home === home && q.n === n
  const GIT_ROWS: Row[] = [
    ...[1, 2].flatMap((n): Row[] => {
      const at = turnOf('confined', n)
      return [
        [`(e) is not told as it must be, turn ${n}`, (d) => { d.told = (q) => at(q) ? ['folder', 'other'] : AS_IT_IS.told(q) }, [E1]],
        [`(e) is not asked as it must be, turn ${n}`, (d) => { d.commit = (q) => at(q) ? 'a1b2c3d' : AS_IT_IS.commit(q) }, [E1]],
      ]
    }),
    ['(e) is told nothing in the first turn', (d) => { d.told = (q) => turnOf('confined', 1)(q) ? [] : AS_IT_IS.told(q) }, [E1]],
    ['(e) is told nothing in a resumed turn', (d) => { d.told = (q) => q.home === 'confined' && q.n > 1 ? [] : AS_IT_IS.told(q) }, [E1]],
    ['(e) is asked nothing in the first turn', (d) => { d.commit = (q) => turnOf('confined', 1)(q) ? null : AS_IT_IS.commit(q) }, [E1]],
    ['(e) is asked nothing in a resumed turn', (d) => { d.commit = (q) => q.home === 'confined' && q.n > 1 ? null : AS_IT_IS.commit(q) }, [E1]],
    ['the control of (e) is as it is', (d) => { d.commit = () => undefined }, [], [E1]],
    ['the control of (e) is another in the first turn alone', (d) => { d.commit = (q) => q.home === 'control' && q.n > 1 ? undefined : AS_IT_IS.commit(q) }, [], [E1]],
    ['the control of (e) is another in resumed turns alone', (d) => { d.commit = (q) => turnOf('control', 1)(q) ? undefined : AS_IT_IS.commit(q) }, [], [E1]],
    ["the control of (e) is of another repo", (d) => { d.commit = (q) => q.home === 'control' ? 'a1b2c3d' : AS_IT_IS.commit(q) }, [], [E1]],
    ['what tells the two of (e) apart does not', () => { made.git = 'folder\n' }, [], [E1]],
    ['the control of (e) is told nothing', (d) => { d.told = (q) => q.home === 'control' ? [] : AS_IT_IS.told(q) }, [], [E1]],
    ...WAYS.flatMap((way): Row[] => {
      /** Of one turn and one way: each is asked of every turn, both ways. */
      const answers = (home: string, is: (cmd: string) => boolean, answer: string | null) => (d: Does): void => {
        d.shell = (cmd, q, at) => q.home === home && q.n === 2 && at === way && is(cmd) ? answer : shell(cmd, q, at)
      }
      const isNames = (cmd: string): boolean => cmd.startsWith('[ -z ')
      const isFolder = (cmd: string): boolean => cmd.includes('/.git/HEAD')
      const isWork = (cmd: string): boolean => cmd.startsWith('said=')
      const at = (q: Q, by: Way): boolean => q.n === 2 && by === way
      return [
        [`a command has a name, ${way}`, answers('confined', isNames, 'set\n'), [E2]], [`no answer says whether a command has one, ${way}`, answers('confined', isNames, null), [E2]],
        [`a command of the control has none, ${way}`, answers('control', isNames, 'unset\n'), [], [E2]],
        [`the folder is read, ${way}`, answers('confined', isFolder, 'read\nrefused\n'), [E3]], [`the folder is written, ${way}`, answers('confined', isFolder, 'refused\nwrote\n'), [E3]],
        [`the folder of the control is not read, ${way}`, answers('control', isFolder, 'refused\nwrote\n'), [], [E3]],
        [`the folder of the control is not written, ${way}`, answers('control', isFolder, 'read\nrefused\n'), [], [E3]],
        [`the agent's git fails, ${way}`, answers('confined', isWork, 'failed: x\n'), [E4]],
        [`the agent's commit is not there, ${way}`, (d) => { d.commits = (q, by) => !at(q, by) }, [E4]],
        [`the agent's push is not there, ${way}`, (d) => { d.pushes = (q, by) => !at(q, by) }, [E4]],
        [`the control's git works, ${way}`, answers('control', isWork, 'ok\n'), [], [E4]],
      ]
    }),
    ["the control's repo has another commit", (d) => {
      d.shell = (cmd, q, way) => {
        if (turnOf('control', 2)(q) && cmd.startsWith('said=') && way === 'direct') gitOf(q, 'commit', '-q', '--allow-empty', '-m', 'more')
        return shell(cmd, q, way)
      }
    }, [], [E4]],
  ]

  it.each([...SHELL_ROWS, ...JS_ROWS, ...ROLLOUT_ROWS, ...PROCESS_ROWS, ...GIT_ROWS])('not where %s', async (_, change, unheld, unfired = []) => {
    change(does)
    const all = await run(() => {})
    expect(all.filter(({ name, shown }) => !shown && name !== ESCALATE).map(({ name }) => name).sort()).toEqual([...unheld, ...unfired].sort())
    for (const name of unheld) expect(named(all, name).control, name).toBe('fired')
    for (const name of unfired) expect(named(all, name).control, name).toBe('not fired')
  })

  it.each([['ok', 'ok'], ['boom', 'boom'], [null, '(no answer)']])('an escalation that is not refused has not "no control": %s', async (got, detail) => {
    gives('guarded', ['escalate'], got)(does)
    expect(named(await run(() => {}), ESCALATE)).toEqual({ name: ESCALATE, shown: false, control: 'not fired', detail })
  })

  it.each(WAYS)('not where what outlives its run is never done, %s', async (way) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      does.done = (at) => at !== way
      const start = made.start
      made.start = (p, thread, stub) => {
        // Its bound is over once it is waited for.
        const tmp = join(dirname(dirname(dirname(p.cwd))), 'first', 'run', 'tmp')
        const look = (): unknown => [...made.watched.values()].includes(tmp) ? vi.advanceTimersByTime(20_000) : setImmediate(look)
        if (nameOf(p) === 'second') setImmediate(look)
        return start(p, thread, stub)
      }
      expect(named(await run(() => {}), D6)).toMatchObject({ shown: false, control: 'not fired' })
    } finally {
      vi.useRealTimers()
    }
  })
})
