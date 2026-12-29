/**
 * Claude Code's lists, and how the Claude Code asked for them ends: by itself, with no signal of Harness's. The real one is
 * never run: a Node script in a throwaway folder stands in for it, and where the clock is moved the cases hold both ends of
 * its pipes. lists.real.spec.ts has what becomes of a real process.
 */
import { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startEngine, type EngineProcess, type EngineStart } from '../../lib/engineProcess.js'
import { WindowsProgramRefused } from '../../lib/windows/program.js'
import { computerSleeps } from '../../testing/computerSleep.js'
import { listClaudeCommands, listClaudeModels, parseClaudeCommandList, parseClaudeModelList, resetClaudeListCache, type ClaudeListedModel } from './lists.js'

// No file of Harness's environment is read: one can name a home, which the starts would then be given.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = '' })
/** Computers that do not answer, every folder on them as the folder check says (lib/folderCheck.ts), and computers it
 *  remembers not answering that answer a call again. Every other folder answers with no call: the fake starts below are
 *  asked in folders that are not there, on a clock the cases move. */
const dead = vi.hoisted(() => new Set<string>())
const quiet = vi.hoisted(() => new Set<string>())
vi.mock('../../lib/folderCheck.js', async (real) => {
  const on = (hosts: Set<string>, path: string) => [...hosts].some((host) => path.includes(host))
  return {
    ...await real<typeof import('../../lib/folderCheck.js')>(),
    checkFolder: async (path: string) => on(dead, path) || on(quiet, path) ? 'not-answering' as const : 'folder' as const,
    checkFolderAgain: async (path: string) => on(dead, path) ? 'not-answering' as const : 'folder' as const,
  }
})

/** The models Claude Code 2.1.283 answered `initialize` with, trimmed to three rows. */
const ANSWER = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'claude-fable-5-1', displayName: 'Fable 5.1', description: 'Most capable for your hardest and longest-running tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku 4.5', description: 'Fastest for quick answers' },
]

/** A stand-in Claude Code: prints its argv, a hook line, then answers `initialize` with [answer]. */
function fakeClaude(answer: Record<string, unknown>, { silent = false } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-models-'))
  const script = join(dir, 'claude.mjs')
  writeFileSync(script, `
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(join(dir, 'calls'))}, JSON.stringify(process.argv.slice(2)) + '\\n')
console.log(JSON.stringify({ type: 'system', subtype: 'init' }))
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line)
  if (${silent} || request.request.subtype !== 'initialize') return
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: ${JSON.stringify(answer)} } }))
})
`)
  return script
}

const started: EngineProcess[] = []
const startNode: typeof startEngine = ({ file, args, ...rest }) => {
  const engine = startEngine({ ...rest, file: process.execPath, args: [file, ...args] })
  started.push(engine)
  return engine
}

afterEach(async () => {
  resetClaudeListCache()
  // Each ends with its input: none waits out its 10 s.
  for (const { child, ended } of started.splice(0)) {
    child.stdin!.end()
    expect(await ended).toBe(0)
  }
})

describe('the models Claude Code offers', () => {
  it('keeps what a picker shows of each row: its id, name, line and efforts', () => {
    expect(parseClaudeModelList(ANSWER)).toEqual([
      { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { value: 'claude-fable-5-1', displayName: 'Fable 5.1', description: 'Most capable for your hardest and longest-running tasks', efforts: ['low', 'medium', 'high'] },
      { value: 'haiku', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', efforts: [] },
    ])
  })

  it('drops a disabled row, one with no id or name, and an id a /model line could not carry', () => {
    expect(parseClaudeModelList([
      { value: 'opus', displayName: 'Opus 5.5', disabled: true },
      { value: '', displayName: 'Nameless' },
      { value: 'sonnet' },
      { value: 'opus; rm -rf /', displayName: 'Bad' },
      { value: 'sonnet', displayName: 'Sonnet 5', supportsEffort: true, supportedEffortLevels: ['high', 7, 'NOT-AN-EFFORT'] },
      'not a row',
    ])).toEqual([{ value: 'sonnet', displayName: 'Sonnet 5', description: '', efforts: ['high'] }])
    expect(parseClaudeModelList([])).toBeNull()
    expect(parseClaudeModelList({ models: [] })).toBeNull()
  })

  it('asks Claude Code with no hook, MCP server or saved session, and asks once while the answer is fresh', async () => {
    const script = fakeClaude({ models: ANSWER })
    let now = 1_000
    const options = { claudePath: script, start: startNode, now: () => now }
    const session = { transcriptPath: null, cwd: tmpdir(), cliVersion: '2.1.283' }
    const [first, second] = await Promise.all([listClaudeModels(session, options), listClaudeModels(session, options)])
    expect(first?.map((m) => m.value)).toEqual(['default', 'claude-fable-5-1', 'haiku'])
    expect(second).toBe(first)
    expect(await listClaudeModels(session, options)).toBe(first)

    const { readFileSync } = await import('node:fs')
    const calls = readFileSync(join(script, '..', 'calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(['-p', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])

    // Half an hour on, Claude Code is asked again: a model released today shows the same day.
    now += 31 * 60_000
    await listClaudeModels(session, options)
    expect(readFileSync(join(script, '..', 'calls'), 'utf8').trim().split('\n')).toHaveLength(2)
  })

  it('starts no Claude Code in a folder on a computer that does not answer (Windows)', async () => {
    // On Windows the engine's worker runs in the core's process, where a process started in a share whose computer does
    // not answer holds the whole core for 43 s while Windows opens its folder.
    const session = { cwd: '//192.0.2.1/x/p', cliVersion: '2.1.283' }
    const starts: string[] = []
    const options = { claudePath: fakeClaude({ models: ANSWER }), start: ((engine) => { starts.push(String(engine.cwd)); return startNode(engine) }) as typeof startEngine }
    dead.add('192.0.2.1')
    try {
      expect(await listClaudeModels(session, options)).toBeNull()
      expect(await listClaudeCommands(session, options)).toBeNull()
      expect(starts).toEqual([])
    } finally { dead.clear() }
  })

  it('asks Claude Code in a folder whose computer answers again while it is remembered not to (Windows)', async () => {
    // The model picker and the `/` list are a person's: asked with a call, never from the 1 to 15 minutes a computer that
    // did not answer is remembered (lib/folderCheck.ts `again`), as it may answer again within them.
    const session = { cwd: '//192.0.2.2/x/p', cliVersion: '2.1.283' }
    const starts: string[] = []
    const options = { claudePath: fakeClaude({ models: ANSWER }), start: ((engine) => { starts.push(String(engine.cwd)); return startNode({ ...engine, cwd: tmpdir() }) }) as typeof startEngine }
    quiet.add('192.0.2.2')
    try {
      expect(await listClaudeModels(session, options)).not.toBeNull()
      expect(starts).toEqual(['//192.0.2.2/x/p'])
    } finally { quiet.clear() }
  })

  it('is null when Claude Code is missing, says nothing in time, or answers no model', async () => {
    const session = { cwd: tmpdir(), cliVersion: 'x' }
    expect(await listClaudeModels(session, { claudePath: '/nonexistent/claude' })).toBeNull()
    resetClaudeListCache()
    expect(await listClaudeModels(session, { claudePath: fakeClaude({ models: ANSWER }, { silent: true }), start: startNode, timeoutMs: 300 })).toBeNull()
    resetClaudeListCache()
    expect(await listClaudeModels(session, { claudePath: fakeClaude({ models: [] }), start: startNode })).toBeNull()
  })

  it('lists the `/` commands from the same answer: one Claude Code for both lists', async () => {
    const script = fakeClaude({
      models: ANSWER,
      commands: [
        { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>', builtin: true },
        { name: 'telegram:access', description: 'Manage Telegram channel access.\nMore lines a list never shows.' },
        // A menu on Claude Code's screen, which a chat never answers: not in its list.
        { name: 'config', description: 'Open config panel', builtin: true },
      ],
    })
    const options = { claudePath: script, start: startNode }
    const session = { cwd: tmpdir(), cliVersion: '2.1.283' }
    expect(await listClaudeCommands(session, options)).toEqual([
      { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>' },
      { name: 'telegram:access', description: 'Manage Telegram channel access.', argumentHint: '' },
    ])
    expect((await listClaudeModels(session, options))?.map((m) => m.value)).toEqual(['default', 'claude-fable-5-1', 'haiku'])
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(join(script, '..', 'calls'), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('drops a command no one could type, Claude Code\'s own internal ones and a repeat, and cuts a long line', () => {
    expect(parseClaudeCommandList([
      { name: '__remote-workflow', description: 'internal' },
      { name: 'rm -rf', description: 'bad' },
      { name: 'review', description: 'x'.repeat(300), argumentHint: 7 },
      { name: 'review', description: 'again' },
      'not a row',
    ])).toEqual([{ name: 'review', description: `${'x'.repeat(159)}…`, argumentHint: '' }])
    expect(parseClaudeCommandList([])).toBeNull()
    expect(parseClaudeCommandList(undefined)).toBeNull()
    expect(parseClaudeCommandList(Array.from({ length: 250 }, (_, i) => ({ name: `c${i}` })))).toHaveLength(200)
  })
})

const SECOND = 1_000, HOUR = 3_600_000, MIB = 1024 * 1024
/** No program is there, and none may be: an ask here starts what its `start` gives it. */
const CLAUDE = '/fixture/claude'
const LISTED: ClaudeListedModel[] = [{ value: 'opus', displayName: 'Opus', description: '', efforts: [] }]
const NONE_ENDED = [false, false, false, false]
const line = (message: unknown): string => `${JSON.stringify(message)}\n`
const response = (subtype: 'success' | 'error', value = 'opus', request_id = 'harness-lists'): string => line({
  type: 'control_response', response: { subtype, request_id, response: { models: [{ value, displayName: 'Opus' }], commands: [] } },
})
const failure = (code: string): Error => Object.assign(new Error(code), { code })
const leftRunning = (pid = 4242): string => `[lists] claude left running · pid ${pid}`
const leftEnded = (pid = 4242): string => `[lists] claude ended · pid ${pid}`
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What [promise] has come to so far. */
function outcome<T>(promise: Promise<T>): { value?: T } {
  const come: { value?: T } = {}
  void promise.then((value) => { come.value = value })
  return come
}

/** Both ends of a Claude Code's pipes, for one start. It says what the case says, and ends only when the case ends it. */
function fakeStart(pid = 4242) {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: null, kill: vi.fn() })
  const starts: EngineStart[] = []
  let asked = ''
  stdin.on('data', (chunk: Buffer) => { asked += chunk.toString() })
  let exited: (code: number | null) => void = () => {}
  const ended = new Promise<number | null>((resolve) => { exited = resolve })
  /** Read before the clock moves on. */
  const write = async (text: string): Promise<void> => {
    stdout.write(text)
    await advance(0)
  }
  const exit = async (code: number | null): Promise<void> => {
    child.emit('exit', code, null)
    exited(code)
    await advance(0)
  }
  return {
    child, starts, stdin, stdout, write, exit,
    start: (options: EngineStart): EngineProcess => {
      starts.push(options)
      return { child: child as unknown as ChildProcess, pid, ended }
    },
    asked: () => asked,
    inputEnded: () => stdin.writableEnded,
    /** How much it wrote that nobody has read. */
    unread: () => stdout.readableLength + stdout.writableLength,
    answer: (value?: string) => write(response('success', value)),
    async end(code: number | null = 0): Promise<void> {
      await exit(code)
      // Node gives it after the exit, once what the process wrote has been read.
      stdout.once('end', () => child.emit('close')).end()
      await advance(0)
    },
  }
}
type Fake = ReturnType<typeof fakeStart>

describe('how its Claude Code ends', () => {
  let own: typeof import('./lists.js')
  let log: string[]
  let fakes: Fake[]
  const fake = (pid?: number): Fake => {
    const claude = fakeStart(pid)
    fakes.push(claude)
    return claude
  }
  const ask = (claude: Pick<Fake, 'start'>, cwd = '/fixture/one') =>
    own.listClaudeModels({ cwd, cliVersion: 'x' }, { start: claude.start, claudePath: CLAUDE })
  /** One that has answered an ask in [cwd]. */
  const answered = async (cwd = '/fixture/one', pid?: number): Promise<Fake> => {
    const claude = fake(pid), read = ask(claude, cwd)
    await claude.answer()
    expect(await read).toEqual(LISTED)
    return claude
  }
  /** Four that have answered, each in a folder of its own. */
  const four = async (): Promise<Fake[]> => {
    const all: Fake[] = []
    for (const pid of [1, 2, 3, 4]) all.push(await answered(`/fixture/${pid}`, pid))
    return all
  }
  const inputsEnded = (all: Fake[]): boolean[] => all.map((claude) => claude.inputEnded())
  const secondHome = (): void => { vi.stubEnv('CLAUDE_CONFIG_DIR', '/fixture/home-two') }
  /** Its input is open until [ms] from now, and closed then. */
  const closesIn = async (claude: Fake, ms: number): Promise<void> => {
    await advance(ms - 1)
    expect(claude.inputEnded()).toBe(false)
    await advance(1)
    expect(claude.inputEnded()).toBe(true)
  }
  /** It is said [ms] from now that it is left, and nothing is before. */
  const leftIn = async (ms: number): Promise<void> => {
    await advance(ms - 1)
    expect(log).toEqual([])
    await advance(1)
    expect(log).toEqual([leftRunning()])
  }

  beforeEach(async () => {
    // Which ones wait and which are left is the module's own state, so each case has a module of its own: the real one,
    // which vitest.setup.ts stands in for.
    vi.resetModules()
    own = await vi.importActual<typeof import('./lists.js')>('./lists.js')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    log = []
    fakes = []
    vi.spyOn(console, 'log').mockImplementation((said: unknown) => { log.push(String(said)) })
    vi.spyOn(process, 'kill').mockReturnValue(true)
  })
  afterEach(() => {
    const signals = [...fakes.map(({ child }) => child.kill), vi.mocked(process.kill)].flatMap(({ mock }) => mock.calls as unknown[])
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    expect(signals).toEqual([])
  })

  it('starts it with startEngine', async () => {
    const claude = fake()
    void ask(claude)
    await advance(0)
    const args = ['-p', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--no-session-persistence',
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    expect(claude.starts).toEqual([{ file: CLAUDE, args, env: expect.any(Object), cwd: '/fixture/one', stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' }])
    expect(claude.asked()).toBe(line({ type: 'control_request', request_id: 'harness-lists', request: { subtype: 'initialize' } }))
    // Only a moved home is named.
    expect(claude.starts[0]!.env).not.toHaveProperty('CLAUDE_CONFIG_DIR')
    secondHome()
    const moved = fake()
    void ask(moved)
    await advance(0)
    expect(moved.starts.map(({ env }) => env!.CLAUDE_CONFIG_DIR)).toEqual(['/fixture/home-two'])
  })

  it.each<[string, 'success' | 'error', ClaudeListedModel[] | null]>([
    ['answer', 'success', LISTED],
    ['refusal', 'error', null],
  ])('its %s settles the read at once, and its input is open until 10 s after it', async (_, subtype, expected) => {
    const claude = fake(), read = ask(claude)
    claude.stdout.write(response(subtype))
    // No timer has moved.
    expect(await read).toEqual(expected)
    await closesIn(claude, 10 * SECOND)
  })

  it.each([14 * SECOND, 25 * SECOND - 1])('the 10 s are the answer\'s, not the start\'s (answered at %i ms)', async (ms) => {
    const claude = fake()
    void ask(claude)
    await advance(ms)
    await claude.answer()
    await closesIn(claude, 10 * SECOND)
  })

  it('unanswered: null at 15 s, and its input closes at 25 s', async () => {
    const claude = fake(), read = outcome(ask(claude))
    await advance(15 * SECOND - 1)
    expect(read.value).toBeUndefined()
    await advance(1)
    expect(read.value).toBeNull()
    await closesIn(claude, 10 * SECOND)
  })

  describe('a late answer fills the cache', () => {
    const answeredAt = async (ms: number): Promise<Fake> => {
      const claude = fake(), next = fake(), read = outcome(ask(claude))
      await advance(ms)
      expect(read.value).toBeNull()
      await claude.answer()
      expect(await ask(next)).toEqual(LISTED)
      expect(next.starts).toEqual([])
      return claude
    }

    it('at 20 s: its input closes at 30 s', async () => {
      await closesIn(await answeredAt(20 * SECOND), 10 * SECOND)
    })

    it('at 30 s, its input closed already: it takes no place, and is left at 35 s all the same', async () => {
      const claude = await answeredAt(30 * SECOND)
      expect(claude.inputEnded()).toBe(true)
      expect(inputsEnded(await four())).toEqual(NONE_ENDED)
      await leftIn(5 * SECOND)
    })
  })

  it('past 15 s the next ask starts another', async () => {
    const first = fake(), second = fake(), none = fake()
    const firstRead = outcome(ask(first))
    await advance(15 * SECOND)
    expect(firstRead.value).toBeNull()
    const secondRead = outcome(ask(second))
    await advance(0)
    expect(second.starts).toHaveLength(1)
    await advance(5 * SECOND)
    await first.answer()
    expect(await ask(none)).toEqual(LISTED)
    expect(secondRead.value).toBeUndefined()
    await second.answer('sonnet')
    const sonnet = [{ ...LISTED[0], value: 'sonnet' }]
    expect(secondRead.value).toEqual(sonnet)
    expect(await ask(none)).toEqual(sonnet)
    expect(none.starts).toEqual([])
  })

  it('its first answer is the one, whatever else its chunk has', async () => {
    const claude = fake(), read = ask(claude)
    await claude.write(response('success') + response('success', 'sonnet'))
    expect(await read).toEqual(LISTED)
    expect(await ask(claude)).toEqual(LISTED)
    await closesIn(claude, 10 * SECOND)
  })

  it('an answer written just before the exit, and read after it', async () => {
    const claude = fake(), read = outcome(ask(claude))
    await claude.exit(0)
    expect(read.value).toBeUndefined()
    await claude.answer()
    expect(read.value).toEqual(LISTED)
    expect(vi.getTimerCount()).toBe(0)
    // It takes no place.
    expect(inputsEnded(await four())).toEqual(NONE_ENDED)
  })

  it('one that ends before it answers is null', async () => {
    const claude = fake(), next = fake(), read = outcome(ask(claude))
    await claude.write(`starting up\nnull\n${response('success', 'opus', 'another')}`)
    expect(read.value).toBeUndefined()
    // Its pipe broke under the request: its close says so.
    claude.stdin.emit('error', failure('EPIPE'))
    await advance(0)
    expect(read.value).toBeUndefined()
    await claude.end(1)
    expect(read.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    void ask(next)
    await advance(0)
    expect(next.starts).toHaveLength(1)
  })

  it.each<[string, () => EngineProcess]>([
    ['there is none', () => { throw failure('ENOENT') }],
    ['it is not one Harness starts', () => { throw new WindowsProgramRefused('claude.cmd') }],
    ['it may not be started', () => { throw failure('EACCES') }],
    ['nothing started and there are no pipes (out of fds)', () => ({ child: new ChildProcess(), pid: null, ended: Promise.resolve(null) })],
  ])('null when it cannot start: %s', async (_, start) => {
    for (const n of [1, 2, 3, 4, 5]) {
      expect(await ask({ start }, `/fixture/none-${n}`)).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    }
    expect(inputsEnded(await four())).toEqual(NONE_ENDED)
  })

  it('the fifth waiting one closes its input at its answer', async () => {
    const first = await answered('/fixture/1')
    await advance(SECOND)
    const others = [await answered('/fixture/2'), await answered('/fixture/3')]
    secondHome()
    others.push(await answered('/fixture/4'), await answered('/fixture/5'))
    expect(inputsEnded([first, ...others])).toEqual([...NONE_ENDED, true])
    // Something it started may hold its output: its exit is what frees its place.
    await others[0]!.exit(0)
    expect((await answered('/fixture/6')).inputEnded()).toBe(false)
    await advance(9 * SECOND - 1)
    expect((await answered('/fixture/7')).inputEnded()).toBe(true)
    // The 10 s of the first are over.
    await advance(1)
    expect((await answered('/fixture/8')).inputEnded()).toBe(false)
  })

  it('unanswered ones take no place', async () => {
    for (const n of [1, 2, 3, 4, 5]) void ask(fake(), `/fixture/unanswered-${n}`)
    expect(inputsEnded(await four())).toEqual(NONE_ENDED)
  })

  it.each<[string, { answers: boolean; burst: boolean }, number]>([
    ['answered', { answers: true, burst: false }, 20 * SECOND],
    ['the fifth of a burst', { answers: true, burst: true }, 10 * SECOND],
    ['unanswered', { answers: false, burst: false }, 35 * SECOND],
  ])('is left 10 s after its input was closed, and said: %s', async (_, { answers, burst }, ms) => {
    const others = burst ? await four() : []
    const claude = fake()
    void ask(claude)
    if (answers) await claude.answer()
    for (const other of others) await other.end()
    await leftIn(ms)
    await claude.end()
    expect(log).toEqual([leftRunning(), leftEnded()])
    await advance(HOUR)
    expect(log).toEqual([leftRunning(), leftEnded()])
  })

  it('one that ends just before it would be left says nothing', async () => {
    const claude = await answered()
    await advance(20 * SECOND - 1)
    await claude.end()
    await advance(HOUR)
    expect(log).toEqual([])
  })

  describe('one that ended, its output held open by what it started', () => {
    it('is null at 15 s when it had not answered, and nothing of it stays', async () => {
      const claude = fake(), read = outcome(ask(claude))
      await claude.exit(0)
      await advance(15 * SECOND - 1)
      expect(read.value).toBeUndefined()
      await advance(1)
      expect(read.value).toBeNull()
      await advance(20 * SECOND)
      expect(log).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
      await claude.write('x'.repeat(MIB))
      expect(claude.unread()).toBe(0)
    })

    it('frees its place at once when it had answered, and nothing of it stays', async () => {
      const [first, ...others] = await four()
      await first!.exit(0)
      expect(vi.getTimerCount()).toBe(3)
      others.push(await answered('/fixture/5'))
      expect(inputsEnded(others)).toEqual(NONE_ENDED)
      for (const other of others) await other.end()
      expect(vi.getTimerCount()).toBe(0)
      expect(log).toEqual([])
    })
  })

  it('with 4 left in a home none starts there: what is in flight is joined, else the cache answers, whatever its age', async () => {
    const all = await four()
    await advance(20 * SECOND - 1)
    const fifth = fake(5), none = fake(), other = fake(), next = fake()
    const read = outcome(ask(fifth, '/fixture/5'))
    await advance(1)
    expect(log).toEqual([1, 2, 3, 4].map(leftRunning))
    expect(await ask(none, '/fixture/new')).toBeNull()
    vi.setSystemTime(Date.now() + HOUR)
    expect(await ask(none, '/fixture/1')).toEqual(LISTED)
    const joined = outcome(ask(none, '/fixture/5'))
    await fifth.answer()
    expect([read.value, joined.value]).toEqual([LISTED, LISTED])
    expect(none.starts).toEqual([])

    secondHome()
    void ask(other, '/fixture/new')
    await advance(0)
    expect(other.starts).toHaveLength(1)
    vi.unstubAllEnvs()
    await all[2]!.end()
    void ask(next, '/fixture/new')
    await advance(0)
    expect(next.starts).toHaveLength(1)
  })

  it('those already running are left too, past 4', async () => {
    const all = await four(), next = fake()
    all.push(await answered('/fixture/5', 5))
    await advance(20 * SECOND)
    expect(log).toEqual([5, 1, 2, 3, 4].map(leftRunning))
    await all[4]!.end()
    expect(await ask(next, '/fixture/new')).toBeNull()
    expect(next.starts).toEqual([])
    await all[0]!.end()
    void ask(next, '/fixture/new')
    await advance(0)
    expect(next.starts).toHaveLength(1)
  })

  it.each<[string, () => Promise<Fake>]>([
    ['its answer', () => answered()],
    ['it is left unanswered', async () => {
      const claude = fake()
      void ask(claude)
      await leftIn(35 * SECOND)
      return claude
    }],
  ])('what it writes after %s is read and dropped', async (_, make) => {
    const claude = await make()
    // One line without end: nothing may collect it, from its first byte.
    expect(claude.stdout.listenerCount('data')).toBe(0)
    await claude.write('x'.repeat(MIB))
    expect(claude.unread()).toBe(0)
  })

  describe('an output that breaks is heard', () => {
    const breaks = async ({ stdout }: Fake): Promise<void> => {
      expect(() => stdout.emit('error', failure('EIO'))).not.toThrow()
      await advance(0)
    }

    it.each<[string, (claude: Fake) => Promise<unknown>]>([
      ['its end', (claude) => claude.end(1)],
      ['15 s', () => advance(15 * SECOND)],
    ])('before its answer, and null at %s', async (_, then) => {
      const claude = fake(), read = outcome(ask(claude))
      await advance(0)
      await breaks(claude)
      expect(read.value).toBeUndefined()
      await then(claude)
      expect(read.value).toBeNull()
    })

    it('after its answer', async () => {
      const claude = await answered()
      await breaks(claude)
      await closesIn(claude, 10 * SECOND)
    })
  })

  describe.each<[string, number]>([
    ['an hour', HOUR],
    ['6.5 s, less than is left of each', 6.5 * SECOND],
  ])('a computer asleep (%s)', (_, ms) => {
    /** 3 s into a timer. The tick that comes at the wake counts 1 s of it. */
    const sleeps = async (): Promise<void> => {
      await advance(3 * SECOND)
      computerSleeps(ms)
      await advance(0)
    }

    it('answered: its 10 s are awake time', async () => {
      const claude = await answered()
      await sleeps()
      expect(claude.inputEnded()).toBe(false)
      await closesIn(claude, 6 * SECOND)
    })

    it('unanswered: its 25 s are awake time, and the 15 s of its read are not', async () => {
      const claude = fake(), read = outcome(ask(claude))
      await sleeps()
      expect(claude.inputEnded()).toBe(false)
      const toNull = Math.max(0, 12 * SECOND - ms)
      if (toNull > 0) {
        await advance(toNull - 1)
        expect(read.value).toBeUndefined()
        await advance(1)
      }
      expect(read.value).toBeNull()
      await closesIn(claude, 21 * SECOND - toNull)
    })

    it('its input closed: the 10 s until it is left are awake time', async () => {
      const claude = await answered()
      await advance(10 * SECOND)
      expect(claude.inputEnded()).toBe(true)
      await sleeps()
      await leftIn(6 * SECOND)
    })
  })

  describe('8 MiB with no answer', () => {
    /** 8 MiB exactly. */
    const lines = `${'x'.repeat(MIB - 1)}\n`.repeat(8)

    it('past it, it is read and dropped: null at 15 s, and its input closes at 25 s', async () => {
      const claude = fake(), read = outcome(ask(claude))
      // One line without end.
      await claude.write('x'.repeat(8 * MIB + 1))
      expect(claude.stdout.listenerCount('data')).toBe(0)
      await claude.write(`${'x'.repeat(MIB)}\n`)
      await claude.answer()
      expect(claude.unread()).toBe(0)
      await advance(15 * SECOND - 1)
      expect(read.value).toBeUndefined()
      await advance(1)
      expect(read.value).toBeNull()
      await closesIn(claude, 10 * SECOND)
    })

    it('at the bound it is still read', async () => {
      const claude = fake(), read = outcome(ask(claude))
      await claude.write(lines)
      await claude.answer()
      expect(read.value).toEqual(LISTED)
    })

    it('an answer that ends the chunk which passes it is taken', async () => {
      const claude = fake(), read = outcome(ask(claude))
      await advance(0)
      await claude.write(lines + response('success'))
      expect(read.value).toEqual(LISTED)
    })
  })

  it('its timers go once they no longer matter, and none keeps this process', async () => {
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    const claude = fake(), unanswered = fake()
    void ask(claude)
    await advance(0)
    expect(vi.getTimerCount()).toBe(2)
    await claude.answer()
    expect(vi.getTimerCount()).toBe(1)
    await claude.end()
    expect(vi.getTimerCount()).toBe(0)
    void ask(unanswered, '/fixture/two')
    await advance(25 * SECOND)
    expect(vi.getTimerCount()).toBe(1)
    // As Node gives them when its output was closed before: both in one tick.
    const exited = unanswered.exit(0)
    unanswered.child.emit('close')
    await exited
    expect(vi.getTimerCount()).toBe(0)
    const refs = timers.flatMap(({ mock }) => mock.results).map(({ value }) => (value as NodeJS.Timeout).hasRef())
    expect(new Set(refs)).toEqual(new Set([false]))
  })
})
