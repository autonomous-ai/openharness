/**
 * How a one-shot of Claude Code and of Codex ends: by itself, with no signal of Harness's, and how many may still run. No
 * process is started: the cases hold both ends of a fake one's pipes, and the clock is faked. oneshot.real.spec.ts has what
 * becomes of real ones.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerSleeps } from '../testing/computerSleep.js'
import { writeExecutable } from '../testing/executableFixture.js'
import type { OneShotEngine } from './disposableOneShotPool.js'
import type { EngineProcess, EngineStart } from './engineProcess.js'
import type { OneShotOptions } from './oneshot.js'
import type { TiedOptions } from './tied.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const { startEngine, spawnTied } = vi.hoisted(() => ({ startEngine: vi.fn(), spawnTied: vi.fn() }))
vi.mock('./engineProcess.js', () => ({ startEngine }))
vi.mock('./tied.js', () => ({ spawnTied }))

type Engine = 'claude' | 'codex'
const BOTH: Engine[] = ['claude', 'codex']
const other = (engine: Engine): Engine => (engine === 'claude' ? 'codex' : 'claude')

const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, MIB = 1024 * 1024
const BUDGET = 12 * SECOND
/** Past any pid of macOS or Linux, beside `process.kill` stood for: a fake's is no process's. */
const PID = 5_000_000
const REFUSED = { error: { code: 'ONE_SHOT_RUNNING' } }
const failure = (code: string): Error => Object.assign(new Error(code), { code })
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A turn of the loop, with no timer moved. */
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve) })
/** Taken before the clock is faked: a file is removed in real time. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)
const soon = async (check: () => void): Promise<void> => {
  for (const until = realNow() + 10_000; ;) {
    try { return check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 5) })
  }
}

type Come = { value?: { text: string; sessionId: string | null }; error?: Error & { code?: unknown; failure?: unknown } }
/** What a start comes to: one that runs, unless it is thrown or an `error` follows it. Out of fds it has no pipes. */
interface Starts { throws?: string; error?: string; pipes?: boolean }

/** Both ends of a one-shot's pipes, for one start. It says what the case says, and ends only when the case ends it. */
function fake(start: EngineStart, pid: number, { error, pipes = true }: Starts = {}) {
  const pipe = () => Object.assign(new PassThrough(), { unref: vi.fn() })
  const stdin = pipe(), stdout = pipe()
  const its = pipes ? [stdin, start.stdout === 'pipe' ? stdout : null, null] : undefined
  const child = Object.assign(new EventEmitter(), {
    pid, exitCode: null as number | null, kill: vi.fn(), unref: vi.fn(), stdio: its, stdin: its?.[0], stdout: its?.[1], stderr: its?.[2],
  })
  let text = '', over = false, closed = false
  let exited: (code: number | null) => void = () => {}
  const ended = new Promise<number | null>((resolve) => { exited = resolve })
  stdin.on('data', (chunk: Buffer) => { text += chunk.toString() })
  queueMicrotask(() => {
    if (!error) return child.emit('spawn')
    exited(null)
    over = true
    return child.emit('error', failure(error))
  })
  /** Ended, its output still open. */
  const exit = async (code: number | null): Promise<void> => {
    if (over) return
    over = true
    child.exitCode = code
    child.emit('exit', code, null)
    exited(code)
    await turn()
  }
  return {
    child, ended, start, stdin, stdout, exit,
    /** What it has been given. */
    text: () => text,
    inputEnded: () => stdin.writableEnded,
    write: async (words: string): Promise<void> => {
      stdout.write(words)
      await turn()
    },
    /** How much it wrote that nobody has read. */
    unread: () => stdout.readableLength + stdout.writableLength,
    /** Claude Code's answer, as a line of its output. */
    answer(result: string): Promise<void> { return this.write(`${JSON.stringify({ type: 'result', result })}\n`) },
    /** Codex's answer is in this file. */
    file: () => start.args[start.args.indexOf('--output-last-message') + 1]!,
    /** Ended, and what it wrote has been read. */
    async end(code: number | null): Promise<void> {
      await exit(code)
      if (closed) return
      closed = true
      if (child.stdout) await new Promise<void>((resolve) => { stdout.once('close', resolve).end() })
      child.emit('close', code)
      await turn()
    },
  }
}
type Fake = ReturnType<typeof fake>

// Windows has real ones of its own; the last cases here stand in for it.
describe.skipIf(process.platform === 'win32')('how a one-shot ends', () => {
  let own: typeof import('./oneshot.js')
  let dir = '', began = 0
  let log: string[]
  /** What startEngine gave, and what spawnTied did, in their order. */
  let engines: Fake[], tied: Fake[]
  /** What the next starts come to. */
  let next: Starts[]
  let undo: (() => void)[]

  /** The [n]th that startEngine gave. */
  const at = (n: number, of = engines): Fake => {
    expect(of.length, 'started').toBeGreaterThan(n)
    return of[n]!
  }
  const come = (promise: Promise<NonNullable<Come['value']>>): Come => {
    const come: Come = {}
    promise.then((value) => { come.value = value }, (error: Come['error']) => { come.error = error })
    return come
  }
  const run = (engine: OneShotEngine, options: Partial<OneShotOptions> = {}) =>
    own.runRouterOneShot(engine, { prompt: 'p', cwd: dir, timeoutMs: BUDGET, ...options })
  /** What a one-shot asked has come to so far; a cold one, unless [options] are the pool's. No timer is moved. */
  const ask = async (engine: OneShotEngine, options?: Partial<OneShotOptions>): Promise<Come> => {
    const asked = come(run(engine, options))
    await turn()
    return asked
  }
  /** What an ask starts; it has been given its prompt. */
  const starts = async (engine: Engine, options?: Partial<OneShotOptions>): Promise<Fake> => {
    const before = engines.length
    const asked = await ask(engine, options)
    expect(asked).toEqual({})
    expect(engines).toHaveLength(before + 1)
    return at(before)
  }
  /** An ask that starts one, which answers and ends. */
  const works = async (engine: Engine, options?: Partial<OneShotOptions>): Promise<void> => {
    const one = await starts(engine, options)
    if (engine === 'claude') await one.answer('yes')
    await one.end(0)
  }
  /** An ask that starts nothing. */
  const refused = async (engine: Engine, options?: Partial<OneShotOptions>): Promise<void> => {
    const before = engines.length
    expect(await ask(engine, options)).toMatchObject(REFUSED)
    expect(engines).toHaveLength(before)
  }
  /** [one] past the 12 s of its ask, which was just made. */
  const missesItsBudget = async (one: Fake): Promise<Fake> => {
    await advance(BUDGET)
    expect(one.inputEnded()).toBe(true)
    return one
  }
  const abandon = async (engine: Engine, options?: Partial<OneShotOptions>): Promise<Fake> => missesItsBudget(await starts(engine, options))
  const said = (): string[] => log.filter((line) => line.startsWith('[one-shot]'))
  const failed = (): string[] => log.filter((line) => line.includes('warm spawn failed'))
  const warmFailed = (engine: Engine, n: number, then: string, code = 'ONE_SHOT_RUNNING') => `[router-pool] ${engine} warm spawn failed (${n}): ${code} · ${then}`
  const left = (engine: Engine, one: Fake) => `[one-shot] ${engine} left running · pid ${one.child.pid}`
  const gone = (engine: Engine, one: Fake) => `[one-shot] ${engine} ended · pid ${one.child.pid}`
  /** How many the pool has had ready. */
  const readied = (engine: OneShotEngine): number => log.filter((line) => line === `[router-pool] ${engine} warm ready=1/1`).length
  /** Until [ms] after the case began. */
  const until = (ms: number) => advance(ms - (performance.now() - began))

  const SMALL = { model: 'small', effort: 'low' as const }
  const configure = (engine: OneShotEngine, model = SMALL.model) => own.configureRouterOneShot({ engine, cwd: dir, ...SMALL, model })
  /** The pool's ready one. */
  const warm = async (engine: Engine): Promise<Fake> => {
    configure(engine)
    own.setRouterOneShotDeviceConnected(true)
    await turn()
    expect(engines).toHaveLength(1)
    return at(0)
  }
  /** A spoken word: the pool answers it. */
  const word = (engine: Engine = 'claude', model = SMALL.model) => ask(engine, { ...SMALL, model })
  /** A word that the ready one answers, which ends. */
  const wordAnswered = async (ready: Fake): Promise<void> => {
    const asked = await word()
    await ready.answer('yes')
    expect(asked.value?.text).toBe('yes')
    await ready.end(0)
  }
  /** Its input is open until [ms] from now, and ended then. */
  const closesIn = async (one: Fake, ms: number): Promise<void> => {
    await advance(ms - 1)
    expect(one.inputEnded()).toBe(false)
    await advance(1)
    expect(one.inputEnded()).toBe(true)
  }
  const signals = (): unknown[] => [...[...engines, ...tied].map(({ child }) => child.kill), vi.mocked(process.kill)].flatMap(({ mock }) => mock.calls as unknown[])

  // For the whole file: a fake's pid can be a real process's, and what is asked late signals it late.
  beforeAll(() => { vi.spyOn(process, 'kill').mockReturnValue(true) })
  afterAll(() => { vi.mocked(process.kill).mockRestore() })

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oneshot-ends-'))
    vi.stubEnv('PATH', dir)
    for (const engine of BOTH) writeExecutable(join(dir, engine), '#!/bin/sh\n')
    writeFileSync(join(dir, 'cursor-agent'), '', { mode: 0o755 })
    vi.stubEnv('CURSOR_PATH', join(dir, 'cursor-agent'))
    engines = []
    tied = []
    next = []
    undo = []
    vi.mocked(process.kill).mockClear()
    startEngine.mockReset().mockImplementation((start: EngineStart): EngineProcess => {
      const comes = next.shift() ?? {}
      if (comes.throws) throw failure(comes.throws)
      const one = fake(start, PID + engines.length, comes)
      engines.push(one)
      return { child: one.child as unknown as EngineProcess['child'], pid: one.child.pid, ended: one.ended }
    })
    spawnTied.mockReset().mockImplementation((file: string, args: readonly string[], { cwd, env, stdio }: TiedOptions) => {
      const one = fake({ file, args, cwd, env, stdin: stdio![0] as 'pipe', stdout: stdio![1] as 'pipe', stderr: stdio![2] as 'pipe' }, PID + 100 + tied.length)
      tied.push(one)
      return one.child
    })
    // Which run on, and the pool, are the module's own, so each case has a module of its own.
    vi.resetModules()
    own = await import('./oneshot.js')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    began = performance.now()
    log = []
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
    undo.push(() => spy.mockRestore())
  })
  afterEach(async () => {
    const had = signals()
    // Each ended, so nothing of a case is left to do in the next.
    own.shutdownRouterOneShot()
    for (const one of [...engines, ...tied]) await one.end(0)
    for (const step of undo.reverse()) step()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
    expect(had).toEqual([])
  })

  it('starts both with startEngine', async () => {
    await ask('claude', SMALL)
    await ask('codex', { ...SMALL, codexHome: '/fixture/codex-work' })
    const rest = { env: expect.any(Object), cwd: dir, stdin: 'pipe', stderr: 'ignore' }
    expect(engines.map(({ start }) => start)).toEqual([{
      ...rest, file: join(dir, 'claude'), stdout: 'pipe', args: ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
        '--no-session-persistence', '--safe-mode', '--disable-slash-commands', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--model', 'small', '--effort', 'low'],
    }, {
      ...rest, file: join(dir, 'codex'), stdout: 'ignore', args: ['exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
        '--ignore-user-config', '--ignore-rules', '--output-last-message', expect.stringMatching(/\/\.codex-recap-[0-9a-f-]{36}\.txt$/),
        '--model', 'small', '-c', 'model_reasoning_effort="low"', '-'],
    }])
    expect(at(1).start.env!.CODEX_HOME).toBe('/fixture/codex-work')
    expect(at(0).text()).toBe('{"type":"user","message":{"role":"user","content":"p"}}\n')
    expect(at(1).text()).toBe('p')
    expect(spawnTied).not.toHaveBeenCalled()
    await ask('cursor')
    expect(spawnTied).toHaveBeenCalledOnce()
    expect(engines).toHaveLength(2)
  })

  describe('its answer settles it, and its input is closed', () => {
    it('claude', async () => {
      const asked = await ask('claude')
      expect(asked).toEqual({})
      expect(at(0).inputEnded()).toBe(false)
      await at(0).answer('yes')
      expect(asked.value).toEqual({ text: 'yes', sessionId: null })
      expect(at(0).inputEnded()).toBe(true)
      expect(performance.now()).toBe(began)
    })

    it('claude, a character of it cut between two reads', async () => {
      const asked = await ask('claude')
      const said = Buffer.from(`${JSON.stringify({ type: 'result', result: 'é' })}\n`)
      const within = said.indexOf('é') + 1
      for (const part of [said.subarray(0, within), said.subarray(within)]) {
        at(0).stdout.write(part)
        await turn()
      }
      expect(asked.value).toEqual({ text: 'é', sessionId: null })
    })

    it('codex', async () => {
      const asked = run('codex'), so = come(asked)
      await turn()
      expect(at(0).inputEnded()).toBe(true)
      writeFileSync(at(0).file(), 'yes\n')
      await turn()
      expect(so).toEqual({})
      await at(0).end(0)
      expect(await asked).toEqual({ text: 'yes', sessionId: null })
      expect(performance.now()).toBe(began)
    })

    it.each(BOTH)('%s that ends without one says its exit code', async (engine) => {
      const asked = run(engine), so = come(asked)
      await turn()
      await at(0).end(3)
      await soon(() => expect(so.error).toMatchObject({ message: `${engine} one-shot exited 3`, failure: 'exited 3' }))
      expect(so.error).not.toHaveProperty('stderrBytes')
    })
  })

  it.each(BOTH)('over its budget: %s', async (engine) => {
    const asked = await ask(engine)
    const one = at(0)
    await advance(BUDGET - 1)
    expect(asked).toEqual({})
    await advance(1)
    expect(asked.error).toMatchObject({ message: `${engine} one-shot timed out after 12000ms`, failure: 'timed out after 12000ms' })
    expect(asked.error).not.toHaveProperty('stderrBytes')
    expect(one.inputEnded()).toBe(true)
    // What it says after that is read and dropped.
    if (engine === 'claude') {
      await one.answer('late')
      // One line without end: nothing may collect it, from its first byte.
      expect(one.stdout.listenerCount('data')).toBe(0)
      await one.write('x'.repeat(MIB))
      expect(one.unread()).toBe(0)
    } else {
      writeFileSync(one.file(), 'late')
    }
    await one.end(0)
    expect(asked.value).toBeUndefined()
    // Left out, it is a minute.
    const whole = await ask(engine, { timeoutMs: undefined })
    await advance(MINUTE - 1)
    expect(whole).toEqual({})
    await advance(1)
    expect(whole.error).toMatchObject({ message: `${engine} one-shot timed out after 60000ms` })
  })

  describe.each(BOTH)('aborted: %s', (engine) => {
    const ABORTED = { error: { name: 'AbortError', message: `${engine} one-shot aborted` } }

    it('before it starts', async () => {
      expect(await ask(engine, { signal: AbortSignal.abort() })).toMatchObject(ABORTED)
      expect(engines).toEqual([])
    })

    it('with its prompt', async () => {
      const stop = new AbortController()
      const asked = await ask(engine, { signal: stop.signal })
      expect(at(0).text()).not.toBe('')
      stop.abort()
      await turn()
      expect(asked).toMatchObject(ABORTED)
      expect(at(0).inputEnded()).toBe(true)
    })

    it('between its start and its prompt', async () => {
      const stop = new AbortController()
      const asked = come(run(engine, { signal: stop.signal }))
      stop.abort()
      await turn()
      expect(asked).toMatchObject(ABORTED)
      expect(at(0).text()).toBe('')
      // No prompt was given, so it may be renewing: as a Claude Code dropped warm.
      expect(at(0).inputEnded()).toBe(engine === 'codex')
      await advance(30 * SECOND)
      expect(at(0).inputEnded()).toBe(true)
    })
  })

  describe.each(BOTH)('cannot start: %s', (engine) => {
    it.each<[string, Starts, string]>([
      ['there is none', { throws: 'ENOENT' }, 'ENOENT'],
      ['it may not be started', { throws: 'EACCES' }, 'EACCES'],
      ['an error follows the start', { error: 'EAGAIN' }, 'EAGAIN'],
      ['out of fds', { error: 'EMFILE', pipes: false }, 'EMFILE'],
    ])('%s', async (_, comes, code) => {
      next.push(comes)
      expect(await ask(engine)).toMatchObject({ error: { code } })
      expect(vi.getTimerCount()).toBe(0)
      await works(engine)
    })

    it('in the pool', async () => {
      next.push({ throws: 'ENOENT' })
      configure(engine)
      own.setRouterOneShotDeviceConnected(true)
      await turn()
      expect(failed()).toEqual([warmFailed(engine, 1, 'retry in 1000ms', 'ENOENT')])
      expect(engines).toEqual([])
      await advance(SECOND)
      expect(engines).toHaveLength(1)
      // After a failure it is said to be ready once it has lived 10 s.
      await advance(10 * SECOND - 1)
      expect(readied(engine)).toBe(0)
      await advance(1)
      expect(readied(engine)).toBe(1)
    })
  })

  describe('takes no prompt', () => {
    it('a warm one that exited, its output open: the next ask starts another', async () => {
      const first = await warm('claude')
      await first.exit(0)
      const asked = await word()
      expect(first.text()).toBe('')
      const another = engines.find((one) => one.text() !== '')!
      await another.answer('yes')
      expect(asked.value?.text).toBe('yes')
    })

    it('one whose input is destroyed', async () => {
      const one = await warm('claude')
      one.stdin.destroy()
      expect(await word()).toMatchObject({ error: { message: 'claude recap worker is not writable' } })
    })

    it('one whose input broke under its prompt: the failure is the pipe\'s', async () => {
      const asked = await ask('claude')
      at(0).stdin.emit('error', failure('EPIPE'))
      await turn()
      expect(asked).toMatchObject({ error: { code: 'EPIPE' } })
      // It was given its prompt and has not answered.
      await refused('claude')
    })
  })

  describe('one abandoned an engine', () => {
    it('an answer counts 10 s later, while it runs', async () => {
      const first = await starts('claude')
      await first.answer('yes')
      await works('claude')
      await advance(10 * SECOND - 1)
      await works('claude')
      await advance(1)
      await refused('claude')
      await first.exit(0)
      await works('claude')
    })

    it('a computer asleep spends neither its 10 s nor the 60 s after which it is left', async () => {
      const first = await starts('claude')
      await first.answer('yes')
      await advance(5 * SECOND)
      computerSleeps(HOUR)
      await advance(0)
      await works('claude')
      // The tick of the sleep counts 1 s.
      await advance(4 * SECOND)
      await refused('claude')
      await advance(50 * SECOND - 1)
      expect(said()).toEqual([])
      await advance(1)
      expect(said()).toEqual([left('claude', first)])
    })

    describe.each<[string, (engine: Engine) => Promise<Fake>]>([
      ['over its budget', (engine) => abandon(engine)],
      ['aborted with its prompt', async (engine) => {
        const stop = new AbortController(), one = await starts(engine, { signal: stop.signal })
        stop.abort()
        return one
      }],
    ])('at once: %s', (_, make) => {
      it.each(BOTH)('%s', async (engine) => {
        const one = await make(engine)
        const now = performance.now()
        await refused(engine)
        expect(performance.now()).toBe(now)
        await works(other(engine))
        await ask('cursor')
        expect(tied).toHaveLength(1)
        await refused(engine)
        await one.exit(0)
        await works(engine)
      })
    })

    it('a process that ended, its output held open, takes no place and says nothing', async () => {
      const asked = await ask('claude')
      await at(0).exit(0)
      await advance(BUDGET)
      expect(asked.error).toMatchObject({ failure: 'timed out after 12000ms' })
      await works('claude')
      await advance(HOUR)
      expect(said()).toEqual([])
    })

    it.each(BOTH)('the pool\'s and a cold one share it: a cold %s refuses the pool\'s', async (engine) => {
      const one = await abandon(engine)
      configure(engine)
      own.setRouterOneShotDeviceConnected(true)
      await turn()
      expect(failed()).toEqual([warmFailed(engine, 1, 'retry in 1000ms')])
      expect(engines).toEqual([one])
    })

    it.each(BOTH)('the pool\'s and a cold one share it: the pool\'s %s refuses a cold one', async (engine) => {
      const one = await warm(engine)
      await word(engine)
      await missesItsBudget(one)
      await refused(engine)
    })
  })

  describe('the pool', () => {
    it('an answer\'s refill is not refused', async () => {
      const first = await warm('claude')
      const asked = await word()
      await first.answer('yes')
      expect(asked.value?.text).toBe('yes')
      expect(first.inputEnded()).toBe(true)
      expect(engines).toHaveLength(2)
      expect(readied('claude')).toBe(2)
      expect(failed()).toEqual([])
    })

    /** A word that missed its 12 s, and the one that was made ready meanwhile. */
    const missed = async (): Promise<[Fake, Fake]> => {
      const first = await warm('claude'), asked = await word()
      await missesItsBudget(first)
      expect(asked.error).toMatchObject({ failure: 'timed out after 12000ms' })
      return [first, at(1)]
    }

    it('a word after a missed budget has the ready one\'s answer, and the next goes by name matching at once', async () => {
      const [, ready] = await missed()
      const now = performance.now()
      const second = await word()
      await ready.answer('yes')
      expect(second.value?.text).toBe('yes')
      expect(await word()).toMatchObject(REFUSED)
      expect(performance.now()).toBe(now)
      expect(engines).toHaveLength(2)
    })

    it('two at most, one word after another', async () => {
      const [first, ready] = await missed()
      const second = await word()
      await missesItsBudget(ready)
      expect(second.error).toMatchObject({ failure: 'timed out after 12000ms' })
      const none = async () => {
        expect(await word()).toMatchObject(REFUSED)
        expect(engines).toHaveLength(2)
      }
      await none()
      await none()
      await first.end(0)
      await none()
      await ready.end(0)
      expect(await word()).toEqual({})
      expect(engines).toHaveLength(3)
    })

    it('refused, it backs off and goes quiet, and is warm again within a minute of the end', async () => {
      const one = await abandon('claude')
      configure('claude')
      own.setRouterOneShotDeviceConnected(true)
      await advance(5 * MINUTE)
      const lines = [
        ...[1, 2, 3, 4, 5, 6].map((n) => warmFailed('claude', n, `retry in ${SECOND * 2 ** (n - 1)}ms`)),
        warmFailed('claude', 7, 'backing off to 60s and staying quiet'),
      ]
      expect(failed()).toEqual(lines)
      expect(engines).toEqual([one])
      await one.end(0)
      await advance(MINUTE)
      expect(readied('claude')).toBe(1)
      expect(failed()).toEqual(lines)
    })
  })

  describe('dropped warm', () => {
    /** Each gets to the moment before the drop, its input open, and gives what drops it. [age] is what it is by then at least. */
    const DROPS: [string, (one: Fake, age: number) => Promise<() => unknown>][] = [
      ['an engine change', async (_, age) => {
        await advance(age)
        return () => configure('cursor')
      }],
      ['its device gone 5 minutes', async () => {
        own.setRouterOneShotDeviceConnected(false)
        await advance(5 * MINUTE - 1)
        return () => advance(1)
      }],
      ['10 minutes old', async () => {
        await advance(10 * MINUTE - 1)
        return () => advance(1)
      }],
      ['shutdown', async (_, age) => {
        await advance(age)
        return () => own.shutdownRouterOneShot()
      }],
    ]

    it.each(DROPS)('codex, its input ended at once: %s', async (_, make) => {
      const one = await warm('codex'), drop = await make(one, 0)
      expect(one.inputEnded()).toBe(false)
      await drop()
      expect(one.inputEnded()).toBe(true)
      expect(one.text()).toBe('')
    })

    it.each(DROPS)('claude past 30 s, its input ended at once: %s', async (_, make) => {
      const one = await warm('claude'), drop = await make(one, 30 * SECOND)
      expect(one.inputEnded()).toBe(false)
      await drop()
      expect(one.inputEnded()).toBe(true)
      expect(one.text()).toBe('')
    })

    it.each<[string, () => Promise<[Fake, number]>]>([
      ['an engine change', async () => {
        const one = await warm('claude')
        await advance(5 * SECOND)
        configure('codex')
        return [one, 25 * SECOND]
      }],
      ['its device gone 5 minutes', async () => {
        const first = await warm('claude')
        own.setRouterOneShotDeviceConnected(false)
        await advance(5 * MINUTE - 5 * SECOND)
        await wordAnswered(first)
        await advance(5 * SECOND)
        return [at(1), 25 * SECOND]
      }],
      ['10 minutes old', async () => {
        const one = await warm('claude')
        await advance(5 * SECOND)
        computerSleeps(HOUR)
        await advance(0)
        expect(log.some((line) => line.includes('claude retired an idle warm worker'))).toBe(true)
        // The tick of the sleep counts 1 s.
        return [one, 24 * SECOND]
      }],
      ['shutdown', async () => {
        const one = await warm('claude')
        await advance(5 * SECOND)
        own.shutdownRouterOneShot()
        return [one, 25 * SECOND]
      }],
    ])('claude at 5 s, its input open to 30 s: %s', async (_, make) => {
      const [one, rest] = await make()
      await closesIn(one, rest)
      expect(one.text()).toBe('')
    })

    it.each<[string, number]>([['an hour', HOUR], ['20 s', 20 * SECOND]])('claude at 5 s, and a computer asleep for %s', async (_, ms) => {
      const one = await warm('claude')
      await advance(5 * SECOND)
      configure('claude', 'other')
      computerSleeps(ms)
      await advance(0)
      expect(one.inputEnded()).toBe(false)
      // The tick of the sleep counts 1 s.
      await closesIn(one, 24 * SECOND)
    })

    it('claude before 30 s counts at once', async () => {
      const one = await warm('claude')
      await advance(5 * SECOND)
      configure('claude', 'other')
      await turn()
      expect(failed()).toEqual([warmFailed('claude', 1, 'retry in 1000ms')])
      expect(await word('claude', 'other')).toMatchObject(REFUSED)
      expect(engines).toEqual([one])
      await one.end(0)
      expect(await word('claude', 'other')).toEqual({})
      expect(engines).toHaveLength(2)
      await advance(SECOND)
      expect(engines).toHaveLength(3)
      await advance(10 * SECOND - 1)
      expect(readied('claude')).toBe(1)
      await advance(1)
      expect(readied('claude')).toBe(2)
    })

    it.each<[Engine, number]>([['claude', 31 * SECOND], ['codex', 5 * SECOND]])('%s with its input closed counts 10 s later', async (engine, age) => {
      const one = await warm(engine)
      await advance(age)
      configure(engine, 'other')
      await turn()
      expect(one.inputEnded()).toBe(true)
      expect(engines).toHaveLength(2)
      expect(failed()).toEqual([])
      await advance(10 * SECOND - 1)
      await works(engine)
      await advance(1)
      await refused(engine)
      await one.exit(0)
      await works(engine)
    })

    it.each<[string, () => void]>([
      ['a model change', () => configure('claude', 'other')],
      ['shutdown', () => own.shutdownRouterOneShot()],
    ])('claude while it starts: %s', async (_, drop) => {
      configure('claude')
      own.setRouterOneShotDeviceConnected(true)
      // In the turn it is started.
      drop()
      await turn()
      const one = at(0)
      await closesIn(one, 30 * SECOND)
      expect(one.text()).toBe('')
      expect(engines).toEqual([one])
    })

    // As Node gave it when the worker was ended: a service that goes does not wait out the 12 s.
    it.each(BOTH)('%s with a word, at shutdown: the word has failed at once', async (engine) => {
      const one = await warm(engine), asked = await word(engine)
      own.shutdownRouterOneShot()
      await turn()
      expect(asked.error).toMatchObject({ failure: 'dropped' })
      expect(one.inputEnded()).toBe(true)
      // Nor does it answer later.
      if (engine === 'claude') await one.answer('late')
      await one.end(0)
      expect(asked.value).toBeUndefined()
    })
  })

  describe('an engine change keeps the new one\'s', () => {
    it.each<[Engine, number]>([['codex', 0], ['claude', 31 * SECOND]])('from %s', async (engine, age) => {
      const one = await warm(engine)
      await advance(age)
      configure(other(engine))
      await turn()
      expect(one.inputEnded()).toBe(true)
      await one.end(0)
      await advance(40 * SECOND)
      expect(engines).toHaveLength(2)
      expect(at(1).inputEnded()).toBe(false)
      expect(readied(other(engine))).toBe(1)
      expect(failed()).toEqual([])
    })

    it('from Cursor, whose group is ended', async () => {
      configure('cursor')
      own.setRouterOneShotDeviceConnected(true)
      await turn()
      const cursor = at(0, tied)
      configure('claude')
      await turn()
      expect(vi.mocked(process.kill).mock.calls).toEqual([[-cursor.child.pid, 'SIGKILL']])
      vi.mocked(process.kill).mockClear()
      await advance(40 * SECOND)
      expect(engines).toHaveLength(1)
      expect(at(0).inputEnded()).toBe(false)
      expect(failed()).toEqual([])
    })
  })

  describe('the 10 minutes', () => {
    it('by the sweep', async () => {
      const one = await warm('claude')
      await advance(10 * MINUTE - 1)
      expect(engines).toHaveLength(1)
      await advance(1)
      expect(one.inputEnded()).toBe(true)
      expect(engines).toHaveLength(2)
      expect(readied('claude')).toBe(2)
      expect(failed()).toEqual([])
    })

    it('by a word before the sweep: it has one of its own', async () => {
      const first = await warm('claude')
      await advance(10 * SECOND)
      await wordAnswered(first)
      const stale = at(1)
      await advance(10 * MINUTE + SECOND)
      expect(stale.inputEnded()).toBe(false)
      const asked = await word()
      expect(log.some((line) => line.includes('claude dropped a stale warm worker'))).toBe(true)
      expect(stale.text()).toBe('')
      expect(stale.inputEnded()).toBe(true)
      // The word's, and one to be ready.
      expect(engines).toHaveLength(4)
      const its = engines.slice(2).filter((one) => one.text() !== '')
      expect(its).toHaveLength(1)
      await its[0]!.answer('yes')
      expect(asked.value?.text).toBe('yes')
      expect(failed()).toEqual([])
    })
  })

  describe.each<[string, Engine, number, () => Promise<Fake>]>([
    ['Claude answered', 'claude', MINUTE, async () => {
      const one = await starts('claude')
      await one.answer('yes')
      return one
    }],
    ['Claude over its budget', 'claude', 72 * SECOND, () => abandon('claude')],
    ['Claude dropped at 5 s', 'claude', 90 * SECOND, async () => {
      const one = await warm('claude')
      await advance(5 * SECOND)
      own.shutdownRouterOneShot()
      return one
    }],
    ['Codex', 'codex', MINUTE, () => starts('codex')],
  ])('is left 60 s after its input was closed: %s', (_, engine, ms, make) => {
    it('and says so, and its end', async () => {
      const one = await make()
      await until(ms - 1)
      expect(said()).toEqual([])
      await advance(1)
      expect(said()).toEqual([left(engine, one)])
      await one.end(0)
      expect(said()).toEqual([left(engine, one), gone(engine, one)])
      await advance(HOUR)
      expect(said()).toEqual([left(engine, one), gone(engine, one)])
    })

    it('one that ends just before it says nothing', async () => {
      const one = await make()
      await until(ms - 1)
      await one.end(0)
      await advance(HOUR)
      expect(said()).toEqual([])
    })
  })

  describe('Codex\'s file', () => {
    it('stays while its Codex runs, over its budget too, and goes with it', async () => {
      const one = await starts('codex')
      writeFileSync(one.file(), 'half')
      await advance(BUDGET)
      expect(existsSync(one.file())).toBe(true)
      await until(MINUTE)
      await turn()
      expect(existsSync(one.file())).toBe(true)
      await one.end(0)
      await soon(() => expect(existsSync(one.file())).toBe(false))
    })

    it('goes once it is answered', async () => {
      const asked = run('codex')
      await turn()
      writeFileSync(at(0).file(), 'yes')
      await at(0).end(0)
      expect((await asked).text).toBe('yes')
      await soon(() => expect(existsSync(at(0).file())).toBe(false))
    })

    it('one whose service went first is removed by a later one, an hour on', async () => {
      const old = (name: string, minutes: number): string => {
        const path = join(dir, name), seconds = (Date.now() - minutes * MINUTE) / 1_000
        writeFileSync(path, 'half')
        utimesSync(path, seconds, seconds)
        return path
      }
      const first = old('.codex-recap-one.txt', 61), young = old('.codex-recap-two.txt', 59), another = old('codex-recap-three.txt', 61)
      await starts('codex')
      await soon(() => expect(existsSync(first)).toBe(false))
      expect([young, another].map((path) => existsSync(path))).toEqual([true, true])
    })
  })

  it('its timers: the budget\'s alone keeps this process', async () => {
    const spies = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    undo.push(() => { for (const spy of spies) spy.mockRestore() })
    /** Whether each one set since the last look keeps this process. */
    const refs = (): boolean[] => spies.flatMap((spy) => {
      const set = spy.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())
      spy.mockClear()
      return set
    })
    const one = await starts('claude')
    expect(vi.getTimerCount()).toBe(1)
    // The budget's, and Claude Code's 30 s, gone at its prompt.
    expect(refs()).toEqual([true, false])
    await one.answer('yes')
    expect(vi.getTimerCount()).toBe(2)
    expect(refs()).toEqual([false, false])
    await one.end(0)
    expect(vi.getTimerCount()).toBe(0)
    // A pool's sweep, and the 30 s of the one it has ready.
    own.setRouterOneShotDeviceConnected(true)
    expect(vi.getTimerCount()).toBe(1)
    expect(refs()).toEqual([false])
    configure('claude')
    await turn()
    expect(engines).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(2)
    expect(refs()).toEqual([false])
  })

  describe('on Windows', () => {
    beforeEach(() => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      undo.push(() => Object.defineProperty(process, 'platform', platform))
      vi.stubEnv('LOCALAPPDATA', join(dir, 'AppData', 'Local'))
      for (const engine of BOTH) writeFileSync(join(dir, `${engine}.exe`), '')
    })
    afterEach(() => { expect(startEngine).not.toHaveBeenCalled() })

    it.each(BOTH)('%s over its budget: its input is ended, nothing is signalled, and it takes the place until its end', async (engine) => {
      const asked = await ask(engine), one = at(0, tied)
      await advance(BUDGET)
      expect(asked.error).toMatchObject({ message: `${engine} one-shot timed out after 12000ms` })
      expect(one.inputEnded()).toBe(true)
      expect(await ask(engine)).toMatchObject(REFUSED)
      expect(tied).toHaveLength(1)
      await one.exit(0)
      expect(await ask(engine)).toEqual({})
      expect(tied).toHaveLength(2)
    })

    it.each(BOTH)('%s: neither it nor a pipe of it keeps this process, and an output that breaks is heard', async (engine) => {
      const asked = await ask(engine), one = at(0, tied)
      const pipes = engine === 'claude' ? [one.stdin, one.stdout] : [one.stdin]
      for (const { unref } of [one.child, ...pipes]) expect(unref).toHaveBeenCalledOnce()
      if (engine === 'claude') expect(() => one.stdout.emit('error', failure('EIO'))).not.toThrow()
      await turn()
      expect(asked).toEqual({})
    })

    it('claude answered: its input is ended, and it counts 10 s later', async () => {
      const asked = await ask('claude'), one = at(0, tied)
      await one.answer('yes')
      expect(asked.value?.text).toBe('yes')
      expect(one.inputEnded()).toBe(true)
      await advance(10 * SECOND)
      expect(await ask('claude')).toMatchObject(REFUSED)
      await until(MINUTE)
      await one.end(0)
      expect(said()).toEqual([left('claude', one), gone('claude', one)])
      expect(await ask('claude')).toEqual({})
      expect(tied).toHaveLength(2)
    })

    it('a warm Claude Code is held to 30 s', async () => {
      configure('claude')
      own.setRouterOneShotDeviceConnected(true)
      await advance(5 * SECOND)
      own.shutdownRouterOneShot()
      await closesIn(at(0, tied), 25 * SECOND)
    })
  })
})
