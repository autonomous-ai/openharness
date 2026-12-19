/**
 * A rate-limit read is never ended by Harness: it ends by itself once its input is closed. The real Codex is never run: most
 * cases hold both ends of a fake one's pipes, and the last ones run a Node script in a throwaway folder that ends by itself.
 * The clock is faked: 10 s, a minute and 3 minutes are moved past.
 */
import { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerSleeps } from '../testing/computerSleep.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import type { CodexRateLimits } from './codexRateLimits.js'
import { startEngine, type EngineProcess, type EngineStart } from './engineProcess.js'
import { WindowsProgramRefused } from './windows/program.js'

type Message = { id?: number; method?: string; params?: unknown }

const T0 = Date.parse('2026-11-30T01:00:00Z')
const SECOND = 1_000, MINUTE = 60_000, HOUR = 60 * MINUTE
/** No program is there, and none may be: a read here starts what its `start` gives it. */
const CODEX = '/fixture/codex'
const LIMITS = {
  rateLimits: {
    limitId: 'codex', limitName: null,
    primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_762_500_000 },
    secondary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 1_763_000_000 },
    credits: null, planType: 'pro',
  },
  accountId: 'acct-codex',
}
const ANSWER: CodexRateLimits = {
  ok: true, at: expect.any(Number) as number, account: 'a@example.invalid:acct-codex',
  primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_762_500_000 },
  secondary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 1_763_000_000 },
}
const FAILED: CodexRateLimits = { ok: false, reason: 'failed' }
const SIGNED_OUT: CodexRateLimits = { ok: false, reason: 'signedOut' }
const busy = (since: number): CodexRateLimits => ({ ok: false, reason: 'busy', since })

const INITIALIZED = { id: 1, result: { userAgent: 'codex/0.166.0' } }
const ANSWERED = { id: 2, result: LIMITS }
const WHO = { id: 3, result: { account: { type: 'chatgpt', email: 'A@example.invalid', planType: 'team' }, requiresOpenaiAuth: true } }
const NEEDS_LOGIN = { id: 2, error: { code: -32600, message: 'codex account authentication required to read rate limits' } }
const UNSUPPORTED = { id: 1, error: { code: -32600, message: 'unsupported client' } }
/** A server that answers `initialize`, then [reply] to the read. */
const answering = (reply: unknown = ANSWERED) => ({ method }: Message): unknown =>
  method === 'initialize' ? INITIALIZED : method === 'account/rateLimits/read' ? reply : undefined
const refusing = (): unknown => UNSUPPORTED

/** A `codex app-server` over stdio, one JSON object a line each way, for one start. [answer] replies to each request; with none
 *  the case says what it says. It says [who] is signed in by itself, unless that is null. It ends only when the case ends it. */
function fakeStart(answer: (message: Message) => unknown = () => undefined, pid = 4242, who: unknown = WHO) {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: null })
  const writes = vi.spyOn(stdin, 'write')
  const starts: EngineStart[] = []
  const requests: Message[] = []
  let exited: (code: number | null) => void = () => {}
  const ended = new Promise<number | null>((resolve) => { exited = resolve })
  const say = (message: unknown): void => { stdout.write(`${JSON.stringify(message)}\n`) }
  stdin.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      const message = JSON.parse(line) as Message
      requests.push(message)
      const reply = message.method === 'account/read' ? who ?? undefined : answer(message)
      if (reply !== undefined) say(reply)
    }
  })
  const exit = (code: number | null): void => {
    child.emit('exit', code, null)
    exited(code)
  }
  /** Node gives it after the exit, once what the process wrote has been read. */
  const close = async (): Promise<void> => {
    stdout.once('end', () => child.emit('close')).end()
    await advance(0)
  }
  return {
    child, starts, requests, writes, stdin, stdout, say, exit, close,
    start: (options: EngineStart): EngineProcess => {
      starts.push(options)
      return { child: child as unknown as ChildProcess, pid, ended }
    },
    inputEnded: () => stdin.writableEnded,
    end(code: number | null = 0): Promise<void> {
      exit(code)
      return close()
    },
  }
}

let readCodexRateLimits: typeof import('./codexRateLimits.js').readCodexRateLimits
let log: string[]
const read = (codex: { start: (options: EngineStart) => EngineProcess }, codexHome = '/fixture/one') =>
  readCodexRateLimits({ codexHome, start: codex.start, codexPath: CODEX })
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What [promise] has come to so far. */
function outcome<T>(promise: Promise<T>): { value?: T } {
  const come: { value?: T } = {}
  void promise.then((value) => { come.value = value })
  return come
}
/** What a late read comes to. */
function settledOf(read: CodexRateLimits | undefined): Promise<CodexRateLimits> {
  expect(read).toMatchObject({ ok: false, reason: 'late' })
  return (read as Extract<CodexRateLimits, { reason: 'late' }>).settled
}

beforeEach(async () => {
  // Which readers run is the module's own state, so each case has a module of its own.
  vi.resetModules()
  ;({ readCodexRateLimits } = await import('./codexRateLimits.js'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'], now: T0 })
  log = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('what a read asks, and what it makes of the answer', () => {
  it('asks codex app-server for its own rate limits: initialize, initialized, then who is signed in and account/rateLimits/read', async () => {
    const codex = fakeStart(answering())
    expect(await read(codex)).toEqual(ANSWER)
    expect(codex.requests).toEqual([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'harness', title: 'Harness', version: expect.any(String) }, capabilities: null } },
      { method: 'initialized' },
      { id: 3, method: 'account/read', params: {} },
      { id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } },
    ])
  })

  it('runs under the owner\'s own environment, with CODEX_HOME only when a home is named', async () => {
    vi.stubEnv('CODEX_HOME', '/fixture/own')
    vi.stubEnv('VARIABLE', 'its own')
    const started = { file: CODEX, args: ['app-server'], stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' }
    const plain = fakeStart(answering())
    await readCodexRateLimits({ start: plain.start, codexPath: CODEX })
    expect(plain.starts).toEqual([{ ...started, env: expect.objectContaining({ CODEX_HOME: '/fixture/own', VARIABLE: 'its own' }) }])
    const profile = fakeStart(answering())
    await read(profile, '/fixture/codex-work')
    expect(profile.starts).toEqual([{ ...started, env: expect.objectContaining({ CODEX_HOME: '/fixture/codex-work', VARIABLE: 'its own' }) }])
  })

  it.each<[string, unknown, CodexRateLimits]>([
    ['a window it does not report as null, and an account it does not name as null',
      { rateLimits: { primary: null, secondary: { usedPercent: 3, windowDurationMins: null, resetsAt: null } }, accountId: null },
      { ok: true, at: expect.any(Number) as number, account: null, primary: null, secondary: { usedPercent: 3, windowDurationMins: null, resetsAt: null } }],
    ['a window that is not a measured percentage as none',
      { rateLimits: { primary: { usedPercent: 'lots' }, secondary: { usedPercent: 150 } }, accountId: 7 },
      { ok: true, at: expect.any(Number) as number, account: null, primary: null, secondary: null }],
    ['a reply with no rate limits as a failure', { accountId: 'a' }, FAILED],
  ])('reads %s', async (_, result, expected) => {
    expect(await read(fakeStart(answering({ id: 2, result })))).toEqual(expected)
  })

  // Codex's id is the workspace's, and each of its users has limits of their own.
  it('two users of one workspace are two accounts, and one is the same however Codex writes the email', async () => {
    const as = (account: unknown, home: string) => read(fakeStart(answering(), 4242, { id: 3, result: { account } }), home)
    expect(await as({ type: 'chatgpt', email: 'b@example.invalid' }, '/fixture/b')).toEqual({ ...ANSWER, account: 'b@example.invalid:acct-codex' })
    expect(await as({ type: 'chatgpt', email: 'a@EXAMPLE.invalid' }, '/fixture/a')).toEqual(ANSWER)
  })

  it.each<[string, unknown]>([
    ['refuses to say who', { id: 3, error: { code: -32601, message: 'method not found' } }],
    ['names no user', { id: 3, result: { account: { type: 'chatgpt', email: null } } }],
    ['is signed in with a key', { id: 3, result: { account: { type: 'apiKey' } } }],
  ])('a Codex that %s: its limits all the same, and no account', async (_, who) => {
    expect(await read(fakeStart(answering(), 4242, who))).toEqual({ ...ANSWER, account: null })
  })

  it('who is signed in is waited for 2 s after the limits, and no longer', async () => {
    const codex = fakeStart(answering(), 4242, null), first = outcome(read(codex))
    await advance(1_900)
    expect(first.value).toBeUndefined()
    await advance(100)
    expect(first.value).toEqual({ ...ANSWER, account: null })
    expect(codex.inputEnded()).toBe(true)
    const late = fakeStart(answering(), 4242, null), second = outcome(read(late, '/fixture/two'))
    await advance(SECOND)
    late.say(WHO)
    await advance(0)
    expect(second.value).toEqual(ANSWER)
  })

  it('one that ends after its limits and before it said who: the limits, and no account', async () => {
    const codex = fakeStart(answering(), 4242, null), first = outcome(read(codex))
    await advance(0)
    await codex.end()
    expect(first.value).toEqual({ ...ANSWER, account: null })
  })

  it.each(['codex account authentication required to read rate limits', 'Not logged in: run codex login'])('says signed out when codex answers that it needs a login: %s', async (message) => {
    expect(await read(fakeStart(answering({ id: 2, error: { code: -32603, message } })))).toEqual(SIGNED_OUT)
  })

  it('reads any other error reply as a failure, at initialize too', async () => {
    expect(await read(fakeStart(answering({ id: 2, error: { code: -32601, message: 'method not found' } })))).toEqual(FAILED)
    const refused = fakeStart(refusing)
    expect(await read(refused, '/fixture/two')).toEqual(FAILED)
    expect(refused.requests).toHaveLength(1)
    // Whatever its words: the login is not asked for there.
    const worded = fakeStart(() => ({ id: 1, error: { code: -32600, message: 'client not authorized: log in' } }))
    expect(await read(worded, '/fixture/three')).toEqual(FAILED)
  })

  it.each<[string, () => Error, CodexRateLimits]>([
    ['missing when there is no codex to start', () => Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }), { ok: false, reason: 'missing' }],
    ['failed when it is not one Harness starts', () => new WindowsProgramRefused('codex.cmd'), FAILED],
    ['failed when it may not be started', () => Object.assign(new Error('spawn codex EACCES'), { code: 'EACCES' }), FAILED],
  ])('says %s', async (_, error, expected) => {
    expect(await read({ start: () => { throw error() } })).toEqual(expected)
    // And nothing of it is in the way of the next ask.
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
  })

  it('says failed when nothing started and there are no pipes (out of fds), and nothing of it is left', async () => {
    const nothing = { start: () => ({ child: new ChildProcess(), pid: null, ended: Promise.resolve(null) }) }
    expect(await read(nothing)).toEqual(FAILED)
    expect(vi.getTimerCount()).toBe(0)
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
  })

  it('reads a server that ends before it answers as a failure, skipping lines that are no message', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.stdout.write('starting up\nnull\n')
    // Its pipe broke under the request: its close says so.
    codex.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    await advance(0)
    expect(first.value).toBeUndefined()
    await codex.end(1)
    expect(first.value).toEqual(FAILED)
    expect(vi.getTimerCount()).toBe(0)
    // That was no answer: the next ask reads again.
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
  })

  it.each<[string, unknown[], number, string[]]>([
    ['initialize', [], 1, ['initialize']],
    ['the read', [INITIALIZED], 2, ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']],
  ])('takes no message of codex\'s own for its answer to %s, whatever its id', async (_, before, id, requests) => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    for (const message of before) codex.say(message)
    codex.say({ id, method: 'x' })
    await advance(0)
    expect(codex.requests.map(({ method }) => method)).toEqual(requests)
    expect(codex.inputEnded()).toBe(false)
    expect(first.value).toBeUndefined()
  })

  it('takes an answer written just before the exit, and read after it', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.say(INITIALIZED)
    await advance(0)
    codex.exit(0)
    await advance(0)
    const second = fakeStart(answering()), joined = outcome(read(second))
    codex.say(ANSWERED)
    await codex.close()
    expect([first.value, joined.value]).toEqual([ANSWER, ANSWER])
    expect(second.starts).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('how a read ends', () => {
  it.each<[string, unknown[], unknown]>([
    ['its answer', [INITIALIZED], ANSWERED],
    ['its refusal', [INITIALIZED], NEEDS_LOGIN],
    ['an initialize error', [], UNSUPPORTED],
  ])('its input stays open until it answers, and is closed then (%s)', async (_, before, last) => {
    const codex = fakeStart()
    void read(codex)
    for (const message of before) codex.say(message)
    await advance(2 * MINUTE)
    expect(codex.inputEnded()).toBe(false)
    codex.say(last)
    await advance(0)
    expect(codex.inputEnded()).toBe(true)
  })

  it('is late at 10 s, and delivers its answer', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    await advance(10 * SECOND - 1)
    expect(first.value).toBeUndefined()
    await advance(1)
    const settled = settledOf(first.value)
    codex.say(INITIALIZED)
    await advance(10 * SECOND)
    expect(codex.inputEnded()).toBe(false)
    codex.say(ANSWERED)
    expect(await settled).toEqual(ANSWER)
    expect(codex.inputEnded()).toBe(true)
    // It serves from when it came, not from when it was asked.
    await advance(MINUTE - 1)
    expect(await read(codex)).toEqual(ANSWER)
    expect(codex.starts).toHaveLength(1)
  })

  it('two callers share one process', async () => {
    const codex = fakeStart(answering()), second = fakeStart(answering())
    expect(await Promise.all([read(codex), read(second)])).toEqual([ANSWER, ANSWER])
    expect([codex.starts.length, second.starts.length]).toEqual([1, 0])
  })

  it.each<[string, number, CodexRateLimits | undefined]>([['gets the answer', 500, ANSWER], ['is late at 10 s from the start', 1_000, undefined]])('one that comes at 9 s %s', async (_, ms, expected) => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.say(INITIALIZED)
    await advance(9 * SECOND)
    const second = outcome(read(codex))
    await advance(ms)
    codex.say(ANSWERED)
    await advance(0)
    if (expected) expect([first.value, second.value]).toEqual([expected, expected])
    else expect(await Promise.all([settledOf(first.value), settledOf(second.value)])).toEqual([ANSWER, ANSWER])
    expect(codex.starts).toHaveLength(1)
  })

  it('one that joins an overdue reader is late at once', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.say(INITIALIZED)
    await advance(20 * SECOND)
    const timers = vi.getTimerCount()
    const joined = settledOf(await read(codex))
    expect(vi.getTimerCount()).toBe(timers)
    codex.say(ANSWERED)
    expect(await joined).toEqual(ANSWER)
    expect(await settledOf(first.value)).toBe(await joined)
    expect(codex.starts).toHaveLength(1)
  })

  it('a read that ends late with no answer has failed, and the next ask reads again', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    await advance(20 * SECOND)
    const settled = settledOf(first.value)
    await codex.end(1)
    expect(await settled).toEqual(FAILED)
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
  })

  it('at 3 minutes unanswered its input is closed and the read has failed', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    await advance(3 * MINUTE - 1)
    const settled = outcome(settledOf(first.value))
    await advance(0)
    expect(codex.inputEnded()).toBe(false)
    expect(settled.value).toBeUndefined()
    await advance(1)
    expect(codex.inputEnded()).toBe(true)
    expect(settled.value).toEqual(FAILED)
    // It may still be saving the login: nothing starts beside it, however long it runs.
    const second = fakeStart(answering())
    expect(await read(second)).toEqual(busy(T0))
    await advance(HOUR)
    expect(await read(second)).toEqual(busy(T0))
    expect(second.starts).toEqual([])
    await codex.end()
    expect(await read(second)).toEqual(ANSWER)
  })

  it('one that ended, its output held open by what it started, is late at 10 s and has failed by 3 minutes', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.exit(0)
    await advance(10 * SECOND)
    const settled = outcome(settledOf(first.value))
    await advance(3 * MINUTE - 10 * SECOND)
    expect(settled.value).toEqual(FAILED)
    expect(vi.getTimerCount()).toBe(0)
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
    expect(log).toEqual([])
  })

  it('one unanswered at 3 minutes beside an older one that lingers: busy since the older one, and its own start after that', async () => {
    const older = fakeStart(answering()), unanswered = fakeStart()
    await read(older)
    await advance(MINUTE)
    void read(unanswered)
    await advance(3 * MINUTE)
    const third = fakeStart(answering())
    expect(await read(third)).toEqual(busy(T0))
    await older.end()
    expect(await read(third)).toEqual(busy(T0 + MINUTE))
    expect(third.starts).toEqual([])
  })

  it('nothing is written to one whose input is closed', async () => {
    const unanswered = fakeStart()
    void read(unanswered)
    await advance(3 * MINUTE)
    unanswered.say(INITIALIZED)
    await advance(0)
    expect(unanswered.writes).toHaveBeenCalledOnce()
    const refused = fakeStart()
    void read(refused, '/fixture/two')
    // In one read of its pipe.
    refused.stdout.write([UNSUPPORTED, INITIALIZED].map((message) => `${JSON.stringify(message)}\n`).join(''))
    await advance(0)
    expect(refused.inputEnded()).toBe(true)
    expect(refused.writes).toHaveBeenCalledOnce()
  })

  it('nothing is written after its end', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    codex.exit(0)
    await advance(0)
    codex.say(INITIALIZED)
    await advance(0)
    expect(codex.writes).toHaveBeenCalledOnce()
    await codex.close()
    expect(first.value).toEqual(FAILED)
  })

  it('what it writes on after its answer is read and dropped', async () => {
    const codex = fakeStart(answering())
    await read(codex)
    // One line without end: nothing may collect it, from its first byte.
    expect(codex.stdout.listenerCount('data')).toBe(0)
    codex.stdout.write('x'.repeat(1024 * 1024))
    await advance(0)
    expect(codex.stdout.readableLength + codex.stdout.writableLength).toBe(0)
  })

  /** It answers `initialize`, then writes on until that is [bytes] together, in two parts that each end in [end]. */
  const writes = async (codex: ReturnType<typeof fakeStart>, bytes: number, end = '\n'): Promise<void> => {
    const half = 512 * 1024
    codex.say(INITIALIZED)
    for (const part of [half - JSON.stringify(INITIALIZED).length - 1, bytes - half]) {
      codex.stdout.write('x'.repeat(part - end.length) + end)
    }
    await advance(0)
  }

  it('more than 1 MiB with no answer is collected no more, and its input stays open until 3 minutes', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    // One line without end.
    await writes(codex, 1024 * 1024 + 1, '')
    expect(codex.stdout.listenerCount('data')).toBe(0)
    codex.stdout.write(`${'x'.repeat(1024 * 1024)}\n`)
    codex.say(ANSWERED)
    await advance(10 * SECOND)
    expect(codex.stdout.readableLength + codex.stdout.writableLength).toBe(0)
    const settled = outcome(settledOf(first.value))
    await advance(3 * MINUTE - 10 * SECOND - 1)
    expect(codex.inputEnded()).toBe(false)
    expect(settled.value).toBeUndefined()
    await advance(1)
    expect(codex.inputEnded()).toBe(true)
    expect(settled.value).toEqual(FAILED)
  })

  it('one that wrote more than 1 MiB with no answer has failed at its end', async () => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    await writes(codex, 1024 * 1024 + 1)
    codex.say(ANSWERED)
    await codex.end()
    expect(first.value).toEqual(FAILED)
    expect(await read(fakeStart(answering()))).toEqual(ANSWER)
  })

  it('an answer after 1 MiB, no more, is still taken', async () => {
    const codex = fakeStart(undefined, 4242, null)
    const first = outcome(read(codex))
    await writes(codex, 1024 * 1024)
    codex.stdout.write(`${JSON.stringify(WHO)}\n${JSON.stringify(ANSWERED)}\n`)
    await advance(0)
    expect(first.value).toEqual(ANSWER)
  })

  it.each<[string, (message: Message) => unknown, CodexRateLimits | undefined]>([
    ['before its answer', () => undefined, undefined],
    ['after its answer', answering(), ANSWER],
  ])('an output that breaks %s is heard, and its end says the rest', async (_, answer, sofar) => {
    const codex = fakeStart(answer)
    const first = outcome(read(codex))
    await advance(0)
    expect(() => codex.stdout.emit('error', Object.assign(new Error('read EIO'), { code: 'EIO' }))).not.toThrow()
    await advance(0)
    expect(first.value).toEqual(sofar)
    await codex.end(1)
    expect(first.value).toEqual(sofar ?? FAILED)
  })

  it('its timers go once they no longer matter, and none keeps this process', async () => {
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    const codex = fakeStart(answering())
    await read(codex)
    // Until it ends, whether it is left.
    expect(vi.getTimerCount()).toBe(1)
    // As Node gives them when its output was closed before: both in one tick.
    codex.exit(0)
    codex.child.emit('close')
    await advance(0)
    expect(vi.getTimerCount()).toBe(0)
    const unanswered = fakeStart()
    void read(unanswered, '/fixture/two')
    await advance(3 * MINUTE)
    expect(vi.getTimerCount()).toBe(1)
    await unanswered.end()
    expect(vi.getTimerCount()).toBe(0)
    const started = timers.flatMap(({ mock }) => mock.results).map(({ value }) => (value as NodeJS.Timeout).hasRef())
    expect(new Set(started)).toEqual(new Set([false]))
  })
})

describe('a computer asleep', () => {
  it.each<[string, number]>([
    ['an hour', HOUR],
    ['90 s', 90 * SECOND],
    ['30 s, less than is left', 30 * SECOND],
  ])('its 3 minutes are awake time (%s)', async (_, ms) => {
    const codex = fakeStart()
    const first = outcome(read(codex))
    await advance(2 * MINUTE)
    computerSleeps(ms)
    await advance(0)
    expect(codex.inputEnded()).toBe(false)
    const settled = outcome(settledOf(first.value))
    // The tick that comes at the wake counts 1 s.
    await advance(59 * SECOND - 1)
    expect(codex.inputEnded()).toBe(false)
    expect(settled.value).toBeUndefined()
    await advance(1)
    expect(codex.inputEnded()).toBe(true)
    expect(settled.value).toEqual(FAILED)
  })

  // So the cases above cannot pass by a sleep that runs nothing.
  it('a timer that is plain is spent by it', () => {
    const ran = vi.fn()
    setTimeout(ran, 3 * MINUTE)
    computerSleeps(HOUR)
    expect(ran).toHaveBeenCalledOnce()
  })
})

describe('how many readers there are', () => {
  it.each<[string, (message: Message) => unknown, CodexRateLimits, boolean]>([
    ['its process still there', answering(), ANSWER, false],
    ['its process gone', answering(), ANSWER, true],
    ['a refusal, its process still there', answering(NEEDS_LOGIN), SIGNED_OUT, false],
    ['an initialize error, its process gone', refusing, FAILED, true],
  ])('after its answer a second call within 60 s starts nothing (%s)', async (_, answer, expected, ends) => {
    const first = fakeStart(answer), second = fakeStart(answering())
    expect(await read(first)).toEqual(expected)
    if (ends) await first.end()
    expect(await read(second)).toEqual(expected)
    await advance(MINUTE - 1)
    expect(await read(second)).toEqual(expected)
    expect(second.starts).toEqual([])
    await advance(1)
    expect(await read(second)).toEqual(ANSWER)
    expect(second.starts).toHaveLength(1)
  })

  it('an answer says when Codex gave it, however late it is asked for', async () => {
    const first = fakeStart(answering()), second = fakeStart(answering())
    expect(await read(first)).toMatchObject({ at: T0 })
    await first.end()
    await advance(30 * SECOND)
    expect(await read(second)).toMatchObject({ at: T0 })
    expect(second.starts).toEqual([])
  })

  it('an answer is as old as it is, the clock set back', async () => {
    const first = fakeStart(answering()), second = fakeStart(answering())
    await read(first)
    await first.end()
    vi.setSystemTime(Date.now() - HOUR)
    await advance(30 * MINUTE)
    await read(second)
    expect(second.starts).toHaveLength(1)
  })

  // Linux's performance.now() stands still meanwhile; the clock of the day does not.
  it('an answer is as old as it is, the computer asleep since', async () => {
    const first = fakeStart(answering()), second = fakeStart(answering())
    await read(first)
    await first.end()
    vi.setSystemTime(Date.now() + HOUR)
    await read(second)
    expect(second.starts).toHaveLength(1)
  })

  it('a home may start one more while one lingers, never a third', async () => {
    const [first, second, third, fourth] = [fakeStart(answering()), fakeStart(answering()), fakeStart(answering()), fakeStart(answering())]
    await read(first)
    await advance(MINUTE)
    expect(await read(second)).toEqual(ANSWER)
    await advance(MINUTE)
    expect(await read(third)).toEqual(busy(T0))
    expect(third.starts).toEqual([])
    await first.end()
    expect(await read(third)).toEqual(ANSWER)
    await advance(MINUTE)
    expect(await read(fourth)).toEqual(busy(T0 + MINUTE))
    expect(fourth.starts).toEqual([])
  })

  describe('asked afresh, after a sign-in', () => {
    const OTHER = { ...ANSWER, account: 'a@example.invalid:acct-other' }
    const asOther = { id: 2, result: { ...LIMITS, accountId: 'acct-other' } }
    const fresh = (codex: { start: (options: EngineStart) => EngineProcess }) =>
      readCodexRateLimits({ codexHome: '/fixture/one', start: codex.start, codexPath: CODEX, fresh: true })

    it('an answer kept from before is not given, and the new one is kept', async () => {
      const first = fakeStart(answering()), second = fakeStart(answering(asOther)), third = fakeStart(answering())
      await read(first)
      await first.end()
      expect(await fresh(second)).toEqual(OTHER)
      expect(await read(third)).toEqual(OTHER)
      expect(third.starts).toEqual([])
    })

    it('a read already under way may be the old account\'s: another starts, and the old one\'s late answer is not kept', async () => {
      const first = fakeStart(), second = fakeStart(answering(asOther)), third = fakeStart(answering())
      const old = read(first)
      await advance(SECOND)
      expect(await fresh(second)).toEqual(OTHER)
      first.say(INITIALIZED)
      first.say(ANSWERED)
      expect(await old).toEqual(ANSWER)
      expect(await read(third)).toEqual(OTHER)
      expect(third.starts).toEqual([])
    })

    it('with two in the home already, it is busy and starts none', async () => {
      const first = fakeStart(answering()), second = fakeStart(), third = fakeStart(answering(asOther))
      await read(first)
      await advance(MINUTE)
      void read(second)
      expect(await fresh(third)).toEqual(busy(T0))
      expect(third.starts).toEqual([])
    })
  })

  it('at most 8 are left, and each is said', async () => {
    const left = (pid: number) => `[usage] codex read left running 60 s after its input closed · pid ${pid}`
    const [first, ...others] = Array.from({ length: 8 }, (_, n) => fakeStart(n === 0 ? undefined : answering(), 101 + n))
    void read(first!, '/fixture/1')
    for (const [n, codex] of others.entries()) {
      await advance(SECOND)
      void read(codex, `/fixture/${n + 2}`)
    }
    await advance(2 * MINUTE - 7 * SECOND)
    first!.say(INITIALIZED)
    first!.say(ANSWERED)
    await advance(MINUTE - 1)
    // Seven, so a home may still start one. Ended in time, it is no line.
    const eighth = fakeStart(answering(), 200)
    expect(await read(eighth, '/fixture/8th')).toEqual(ANSWER)
    await eighth.end()
    expect(log).toEqual([102, 103, 104, 105, 106, 107, 108].map(left))
    await advance(1)
    // The first to start is the last to be left.
    expect(log).toEqual([102, 103, 104, 105, 106, 107, 108, 101].map(left))
    const ninth = fakeStart(answering(), 109)
    expect(await read(ninth, '/fixture/9')).toEqual(busy(T0))
    expect(ninth.starts).toEqual([])
    log.length = 0
    await first!.end()
    expect(log).toEqual(['[usage] codex read ended · pid 101'])
    expect(await read(ninth, '/fixture/9')).toEqual(ANSWER)
    // Nothing more is said of one that ended, nor of one that has been left.
    await ninth.end()
    await advance(HOUR)
    expect(log).toEqual(['[usage] codex read ended · pid 101'])
  })

  it('with 8 left, what a home is told comes first, and where none may start the oldest left one says since when', async () => {
    const lingering = (): ReturnType<typeof fakeStart> => fakeStart(answering())
    // Seven left: the oldest at T0, one alone in its home, and one with a second beside it.
    for (const home of ['1', '2', '3', '4']) await read(lingering(), home)
    await advance(SECOND)
    await read(lingering(), 'alone')
    await read(lingering(), 'two')
    await advance(SECOND)
    void read(fakeStart(), 'unanswered')
    await advance(98 * SECOND)
    await read(lingering(), 'two')
    // The eighth is the unanswered one, 60 s after the 3 minutes. Just before it, two more homes start.
    await advance(141 * SECOND)
    expect(log).toHaveLength(7)
    const ended = fakeStart(answering()), asked = fakeStart()
    await read(ended, 'fresh')
    await ended.end()
    const first = outcome(read(asked, 'asked'))
    await advance(SECOND)
    expect(log).toHaveLength(8)

    const none = fakeStart(answering())
    expect(await read(none, 'fresh')).toEqual(ANSWER)
    const joined = outcome(read(none, 'asked'))
    asked.say(INITIALIZED)
    asked.say(ANSWERED)
    await advance(0)
    expect([first.value, joined.value]).toEqual([ANSWER, ANSWER])
    expect(await read(none, 'two')).toEqual(busy(T0 + SECOND))
    expect(await read(none, 'unanswered')).toEqual(busy(T0 + 2 * SECOND))
    expect(await read(none, 'alone')).toEqual(busy(T0))
    expect(await read(none, 'new')).toEqual(busy(T0))
    expect(none.starts).toEqual([])
  })

  it('two homes are read apart', async () => {
    const unanswered = fakeStart(), codex = fakeStart(answering())
    void read(unanswered)
    expect(await read(codex, '/fixture/two')).toEqual(ANSWER)
    await advance(3 * MINUTE)
    const again = fakeStart(answering())
    expect(await read(again)).toEqual(busy(T0))
    expect(await read(again, '/fixture/two')).toEqual(ANSWER)
    expect(again.starts).toHaveLength(1)
  })
})

/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** A real app-server that notes what it is given and ends by itself after 60 s. [answers]: it answers, writes 1 MiB on, waiting
 *  while its pipe is full, and ends at the end of its input. Else it does none of it. */
const server = (dir: string, answers: boolean): string => `#!${process.execPath}
const { appendFileSync, writeFileSync, writeSync } = require('node:fs')
const at = (name) => ${JSON.stringify(dir)} + '/' + name
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
process.on('exit', (code) => writeFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
appendFileSync(at('pid'), process.pid + '\\n')
const say = (message) => writeSync(1, JSON.stringify(message) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { method } = JSON.parse(line)
  if (!${answers}) return
  if (method === 'initialize') say(${JSON.stringify(INITIALIZED)})
  if (method === 'account/read') say(${JSON.stringify(WHO)})
  if (method !== 'account/rateLimits/read') return
  say(${JSON.stringify(ANSWERED)})
  for (let line = 0; line < 1024; line++) writeSync(1, 'x'.repeat(1023) + '\\n')
})
process.stdin.on('end', () => {
  writeFileSync(at('eof'), 'eof')
  if (${answers}) process.exit(0)
})
`

// Windows has its own (windows/codexRateLimits.windows.real.spec.ts).
describe.skipIf(process.platform === 'win32')('on real processes', () => {
  let dir = ''
  let engine: EngineProcess | undefined
  const noted = (name: string): string | null => {
    try { return readFileSync(join(dir, name), 'utf8') } catch { return null }
  }
  const soon = async (check: () => void): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { return check() } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  /** Its pid, once it notes the signals it gets. */
  const started = async (): Promise<number> => {
    await soon(() => expect(noted('pid')).toMatch(/^\d+\n$/))
    return Number(noted('pid'))
  }
  const readReal = (answers: boolean): Promise<CodexRateLimits> => {
    const codexPath = join(dir, 'codex')
    writeExecutable(codexPath, server(dir, answers))
    return readCodexRateLimits({ codexHome: dir, codexPath, start: (options) => (engine = startEngine(options)) })
  }
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-rate-limits-')))
    engine = undefined
  })
  afterEach(async () => {
    const pid = Number(noted('pid'))
    // Never one that noted its end: its pid may be another process's by now.
    if (pid && noted('exited') === null) {
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('a completed read is given no signal, and what it writes on after its answer does not hold it', async () => {
    expect(await readReal(true)).toEqual(ANSWER)
    await soon(() => expect(noted('exited')).toBe('code 0'))
    expect(await engine!.ended).toBe(0)
    expect(noted('eof')).toBe('eof')
    expect(noted('signals')).toBeNull()
  })

  it('leaves one that never ends, and says so', async () => {
    const first = outcome(readReal(false))
    const pid = await started()
    await advance(10 * SECOND)
    const settled = settledOf(first.value)
    expect(noted('eof')).toBeNull()
    await advance(3 * MINUTE - 10 * SECOND)
    expect(await settled).toEqual(FAILED)
    await soon(() => expect(noted('eof')).toBe('eof'))
    expect(log).toEqual([])
    await advance(MINUTE)
    expect(log).toEqual([`[usage] codex read left running 60 s after its input closed · pid ${pid}`])
    expect(alive(pid)).toBe(true)
    expect(noted('signals')).toBeNull()
    process.kill(pid, 'SIGKILL')
    await soon(() => expect(log.slice(1)).toEqual([`[usage] codex read ended · pid ${pid}`]))
    // Killed, it noted no end: its pid may be another process's by the cleanup.
    rmSync(join(dir, 'pid'))
  })
})
