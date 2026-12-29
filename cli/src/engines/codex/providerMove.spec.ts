import { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import gridInstructions from './gridInstructions.json' with { type: 'json' }
import { appServerArgs, GRID_SHELL_INSTRUCTION, moveCodexConversation } from './providerMove.js'
import { writeExecutable } from '../../testing/executableFixture.js'
import type { EngineProcess, EngineStart } from '../../lib/engineProcess.js'
import { PROVIDER_MOVE_WAIT_MS } from '../worker/providerMoveProtocol.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

// The search path has the `node` a stand-in is run with, and nothing else: no engine of the person's is on it.
let searchPath = ''
beforeAll(() => {
  searchPath = mkdtempSync(join(tmpdir(), 'provider-move-path-'))
  if (process.platform !== 'win32') symlinkSync(process.execPath, join(searchPath, 'node'))
  vi.stubEnv('PATH', searchPath)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(searchPath, { recursive: true, force: true })
})

/** A stand-in `codex` that speaks app-server's JSONL, records what it is asked, and refuses the fork when told to. */
function fakeCodex(fork: 'works' | 'refused' = 'works') {
  const dir = mkdtempSync(join(tmpdir(), 'fake-codex-'))
  const seen = join(dir, 'seen.jsonl')
  const command = join(dir, 'codex')
  writeExecutable(command, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2) }) + '\\n')
if (process.argv[2] === 'debug') { console.log(JSON.stringify({ models: [{ slug: 'own-model', base_instructions: 'OWN' }] })); process.exit(0) }
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  appendFileSync(${JSON.stringify(seen)}, line + '\\n')
  if (m.id === undefined) return
  const say = (x) => console.log(JSON.stringify(x))
  if (m.method === 'thread/fork') return say(${fork === 'works'} ? { id: m.id, result: { thread: { id: 'new-thread' } } } : { id: m.id, error: { message: 'no such thread' } })
  if (m.method === 'model/list') return say({ id: m.id, result: { data: [{ model: 'own-model', isDefault: true }] } })
  say({ id: m.id, result: {} })
})
`)
  const requests = () => readFileSync(seen, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  return { command, requests }
}
const moveWith = (command: string, toGrid: boolean, args: string[]) =>
  moveCodexConversation({ sessionId: 'source', toGrid, args, argv: (codexArgs) => [command, ...codexArgs], env: process.env, cwd: '/work' })

describe.skipIf(process.platform === 'win32')('moveCodexConversation', () => {
  it('forks onto the grid on the launch model, with the instructions of a new conversation and no other change', async () => {
    const codex = fakeCodex()
    expect(await moveWith(codex.command, true, ['-c', 'model_provider="grid"', '-m', 'grid/model'])).toBe('new-thread')
    const asked = codex.requests()
    expect(asked[0].argv).toEqual(['app-server', '-c', 'model_provider="grid"'])
    expect(asked.find((r) => r.method === 'thread/fork').params).toEqual({
      threadId: 'source', model: 'grid/model', cwd: '/work', baseInstructions: gridInstructions.instructions + GRID_SHELL_INSTRUCTION,
    })
    expect(asked.filter((r) => r.method).map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/fork'])
  })

  it('reports a refused fork', async () => {
    const codex = fakeCodex('refused')
    await expect(moveWith(codex.command, true, ['-m', 'grid/model'])).rejects.toThrow('no such thread')
  })

  it('restores the own model\'s instructions on the way home', async () => {
    const codex = fakeCodex()
    expect(await moveWith(codex.command, false, ['-c', 'model_provider="openai"'])).toBe('new-thread')
    expect(codex.requests().find((r) => r.method === 'thread/fork').params).toEqual({ threadId: 'source', cwd: '/work', baseInstructions: 'OWN' })
  })

  it('leaves the conversation\'s instructions alone on the way home when the catalog does not list the model', async () => {
    const codex = fakeCodex()
    await moveWith(codex.command, false, ['-m', 'unlisted'])
    expect(codex.requests().find((r) => r.method === 'thread/fork').params).toEqual({ threadId: 'source', model: 'unlisted', cwd: '/work' })
  })
})

describe('appServerArgs', () => {
  it('keeps every -c pair and takes the model out, because app-server refuses -m', () => {
    expect(appServerArgs(['-c', 'model_provider="grid"', '-m', 'some/model', '--flag', '-c', 'x=1'])).toEqual({
      config: ['-c', 'model_provider="grid"', '-c', 'x=1'], model: 'some/model',
    })
  })

  it('finds no model where the launch names none', () => {
    expect(appServerArgs(['-c', 'model_provider="openai"'])).toEqual({ config: ['-c', 'model_provider="openai"'], model: null })
  })
})

describe('the instructions a move to a grid starts with', () => {
  it('never name the tool a grid model does not have', () => {
    expect(gridInstructions.instructions.length).toBeGreaterThan(1000)
    expect(gridInstructions.instructions).not.toContain('functions.exec')
  })

  it('names exec_command and warns off the exec the resumed conversation used', () => {
    expect(GRID_SHELL_INSTRUCTION).toContain('exec_command')
    expect(GRID_SHELL_INSTRUCTION).toContain('Do not call `exec`')
    expect(GRID_SHELL_INSTRUCTION).not.toContain('functions.exec')
  })
})

type Message = { id?: number; method?: string; params?: Record<string, unknown> }
type Start = (options: EngineStart) => EngineProcess

/** No program is there, and none may be: a move here starts what its `start` gives it. */
const CODEX = '/fixture/codex'
const ENV = { PATH: '/fixture', VARIABLE: 'its own' }
const MODELS = { data: [{ model: 'own-model', isDefault: true }] }
const FORKED = { thread: { id: 'new-thread' } }
const ANSWERS: Record<string, unknown> = { initialize: {}, 'model/list': MODELS, 'thread/fork': FORKED }
const CATALOG = JSON.stringify({ models: [{ slug: 'own-model', base_instructions: 'OWN' }] })

// A move never ends its Codex: it ends by itself once its input is closed. Both ends of a fake one's pipes are held here, and
// the clock is faked; providerMove.real.spec.ts has real processes.
describe('how its Codex ends', () => {
  let moveConversation: typeof moveCodexConversation
  let log: string[]
  let signals: Array<{ mock: { calls: unknown[][] } }>
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  /** One `codex`, for one start. As app-server it answers the methods of [answers] by itself, and the case says the rest. It
   *  ends only when the case ends it. */
  function fakeStart(answers: Record<string, unknown> = {}, pid = 4242) {
    const stdin = new PassThrough(), stdout = new PassThrough()
    const kill = vi.fn()
    signals.push(kill)
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: null, kill })
    // As startEngine does.
    for (const pipe of [stdin, stdout]) pipe.on('error', () => {})
    const starts: EngineStart[] = []
    const requests: Message[] = []
    let exited: (code: number | null) => void = () => {}
    const ended = new Promise<number | null>((resolve) => { exited = resolve })
    const say = (message: unknown): void => { stdout.write(`${JSON.stringify(message)}\n`) }
    const last = () => requests.at(-1)?.id
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        const message = JSON.parse(line) as Message
        requests.push(message)
        if (message.id !== undefined && message.method! in answers) say({ id: message.id, result: answers[message.method!] })
      }
    })
    const exit = (code: number | null): void => {
      child.emit('exit', code, null)
      exited(code)
    }
    const start: Start = (options) => {
      starts.push(options)
      return { child: child as unknown as ChildProcess, pid, ended }
    }
    return {
      start, starts, stdin, stdout, exit,
      methods: () => requests.map(({ method }) => method),
      fork: () => requests.find(({ method }) => method === 'thread/fork')?.params,
      inputEnded: () => stdin.writableEnded,
      reply: (result: unknown) => say({ id: last(), result }),
      refuse: (message: string) => say({ id: last(), error: { message } }),
      /** Its output's close comes once what it wrote has been read. */
      async end(code: number | null): Promise<void> {
        exit(code)
        stdout.once('end', () => child.emit('close', code, null)).end()
        await advance(0)
      },
    }
  }
  /** What a move has come to so far: the fork's id, or why it failed. */
  interface Outcome { id?: string; error?: string }
  /** A move to a grid, or home when [catalog] is there to give the own model's instructions. */
  function move(server: { start: Start }, { catalog, args = [], command = [CODEX] }: { catalog?: { start: Start }; args?: string[]; command?: string[] } = {}): Outcome {
    const come: Outcome = {}
    moveConversation({
      sessionId: 'source', toGrid: !catalog, args, argv: (codexArgs) => [...command, ...codexArgs], env: ENV,
      start: (options) => (options.args.includes('debug') ? catalog! : server).start(options),
    }).then((id) => { come.id = id }, (error: Error) => { come.error = error.message })
    return come
  }
  /** A move that works, of a server that ends once its input is closed. */
  async function works(): Promise<void> {
    const server = fakeStart(ANSWERS)
    const moved = move(server)
    await advance(0)
    expect(server.inputEnded()).toBe(true)
    await server.end(0)
    expect(moved).toEqual({ id: 'new-thread' })
  }

  beforeEach(async () => {
    // Which are left is the module's own state, so each case has a module of its own.
    vi.resetModules()
    ;({ moveCodexConversation: moveConversation } = await import('./providerMove.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
    // Stood in for, as a fake's pid can be a real process's.
    signals = [vi.spyOn(process, 'kill').mockReturnValue(true)]
  })
  afterEach(() => {
    const sent = signals.flatMap(({ mock }) => mock.calls)
    vi.useRealTimers()
    vi.restoreAllMocks()
    expect(sent).toEqual([])
  })

  it('starts both with startEngine', async () => {
    const server = fakeStart(ANSWERS), catalog = fakeStart()
    move(server, { catalog, args: ['-c', 'x=1'] })
    await advance(0)
    expect(server.starts).toEqual([{ file: CODEX, args: ['app-server', '-c', 'x=1'], env: ENV, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' }])
    expect(catalog.starts).toEqual([{ file: CODEX, args: ['debug', 'models', '-c', 'x=1'], env: ENV, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }])
  })

  it('uses the whole of what argv answers', async () => {
    const server = fakeStart(ANSWERS), catalog = fakeStart()
    move(server, { catalog, command: ['/fixture/node', '/fixture/codex.js'] })
    await advance(0)
    expect(server.starts).toMatchObject([{ file: '/fixture/node', args: ['/fixture/codex.js', 'app-server'] }])
    expect(catalog.starts).toMatchObject([{ file: '/fixture/node', args: ['/fixture/codex.js', 'debug', 'models'] }])
  })

  it.each([0, 1, null])('answers once the server has ended (exit code %s)', async (code) => {
    const server = fakeStart({ initialize: {} })
    const moved = move(server)
    await advance(0)
    expect(server.inputEnded()).toBe(false)
    server.reply(FORKED)
    await advance(9_999)
    expect(server.inputEnded()).toBe(true)
    expect(moved).toEqual({})
    // Its output is not closed: something it started may hold that.
    server.exit(code)
    await advance(0)
    expect(moved).toEqual({ id: 'new-thread' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fails when the server is still there at 10 s, and the next move starts', async () => {
    const moved = move(fakeStart(ANSWERS))
    await advance(9_999)
    expect(moved).toEqual({})
    await advance(1)
    expect(moved).toEqual({ error: 'Codex did not end after the fork' })
    await works()
  })

  it.each<[string, (server: ReturnType<typeof fakeStart>) => void, string]>([
    ['a refused fork', (server) => server.refuse('no such thread'), 'no such thread'],
    ['no id in its answer', (server) => server.reply({}), 'Codex returned no conversation id for the fork'],
    ['an exit before its answer', (server) => server.exit(1), 'Codex exited during the move'],
  ])('throws a failure at once, its input closed: %s', async (_, happens, error) => {
    const server = fakeStart({ initialize: {} })
    const moved = move(server)
    await advance(0)
    expect(server.methods()).toEqual(['initialize', 'initialized', 'thread/fork'])
    happens(server)
    await advance(0)
    expect(moved).toEqual({ error })
    expect(server.inputEnded()).toBe(true)
  })

  it.each(['initialize', 'model/list', 'thread/fork'])('fails at 30 s without an answer to %s', async (method) => {
    const { [method]: _, ...answers } = ANSWERS
    const server = fakeStart(answers), catalog = fakeStart()
    const moved = move(server, { catalog })
    await advance(0)
    // The fork is asked after the catalog's read.
    if (method === 'thread/fork') await catalog.end(0)
    expect(server.methods().at(-1)).toBe(method)
    await advance(29_999)
    expect(moved).toEqual({})
    expect(server.inputEnded()).toBe(false)
    await advance(1)
    expect(moved).toEqual({ error: `Codex did not answer ${method}` })
    expect(server.inputEnded()).toBe(true)
  })

  describe.each<[string, Start]>([
    ['there is no codex', () => { throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }) }],
    ['nothing started and there are no pipes (out of fds)', () => ({ child: new ChildProcess(), pid: null, ended: Promise.resolve(null) })],
  ])('cannot start: %s', (_, start) => {
    it('rejects, and the next move starts', async () => {
      const moved = move({ start })
      await advance(0)
      expect(moved).toEqual({ error: expect.any(String) })
      expect(vi.getTimerCount()).toBe(0)
      await works()
    })

    it('the catalog\'s read leaves the conversation\'s instructions alone', async () => {
      const server = fakeStart({ initialize: {}, 'model/list': MODELS })
      move(server, { catalog: { start } })
      await advance(0)
      expect(server.fork()).toEqual({ threadId: 'source' })
    })
  })

  it.each<[string, string, Record<string, unknown>]>([
    ['nothing', '', {}],
    ['its catalog', CATALOG, { baseInstructions: 'OWN' }],
  ])('the catalog\'s read gives up at 30 s, having printed %s', async (_, printed, instructions) => {
    const server = fakeStart({ initialize: {}, 'model/list': MODELS }), catalog = fakeStart()
    move(server, { catalog })
    await advance(0)
    catalog.stdout.write(printed)
    await advance(29_999)
    expect(server.methods().at(-1)).toBe('model/list')
    await advance(1)
    expect(server.fork()).toEqual({ threadId: 'source', ...instructions })
    // What it prints after is dropped.
    catalog.stdout.write('x'.repeat(1024 * 1024))
    await advance(0)
    expect(catalog.stdout.readableLength + catalog.stdout.writableLength).toBe(0)
  })

  it('a character of the catalog cut between two reads of it is whole', async () => {
    const server = fakeStart({ initialize: {}, 'model/list': MODELS }), catalog = fakeStart()
    move(server, { catalog })
    await advance(0)
    const printed = Buffer.from(JSON.stringify({ models: [{ slug: 'own-model', base_instructions: 'é' }] }))
    const within = printed.indexOf('é') + 1
    for (const part of [printed.subarray(0, within), printed.subarray(within)]) {
      catalog.stdout.write(part)
      await advance(0)
    }
    await catalog.end(0)
    expect(server.fork()).toEqual({ threadId: 'source', baseInstructions: 'é' })
  })

  it('fails as soon as the catalog is read when the server ended meanwhile', async () => {
    const server = fakeStart({ initialize: {}, 'model/list': MODELS }), catalog = fakeStart()
    const moved = move(server, { catalog })
    await advance(0)
    server.exit(1)
    await catalog.end(0)
    expect(moved).toEqual({ error: 'Codex exited during the move' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('takes the catalog as soon as its read has ended', async () => {
    const server = fakeStart({ initialize: {}, 'model/list': MODELS }), catalog = fakeStart()
    move(server, { catalog })
    await advance(0)
    catalog.stdout.write(CATALOG)
    await catalog.end(0)
    expect(server.fork()).toEqual({ threadId: 'source', baseInstructions: 'OWN' })
  })

  describe.each<[string, () => Promise<ReturnType<typeof fakeStart>>]>([
    ['the server, 60 s after its input was closed', async () => {
      const server = fakeStart({ initialize: {} }, 77)
      move(server)
      await advance(5_000)
      server.reply(FORKED)
      await advance(0)
      expect(server.inputEnded()).toBe(true)
      return server
    }],
    ['the catalog\'s read, 60 s after its start', async () => {
      const server = fakeStart(ANSWERS), catalog = fakeStart({}, 77)
      // Only the read stays.
      server.stdin.once('finish', () => { void server.end(0) })
      move(server, { catalog })
      await advance(0)
      expect(catalog.starts).toHaveLength(1)
      return catalog
    }],
  ])('one that stays: %s', (_, stays) => {
    it('is left, and a move is refused until it has ended', async () => {
      const codex = await stays()
      await advance(59_999)
      expect(log).toEqual([])
      await advance(1)
      expect(log).toEqual(['[retarget] codex left running · pid 77'])
      const none = fakeStart(ANSWERS), refused = move(none)
      await advance(0)
      expect(refused).toEqual({ error: expect.any(String) })
      expect(none.starts).toEqual([])
      await codex.end(0)
      expect(log.slice(1)).toEqual(['[retarget] codex ended · pid 77'])
      await works()
      await advance(60 * 60_000)
      expect(log).toHaveLength(2)
    })

    it('says nothing when it ends 1 ms before', async () => {
      const codex = await stays()
      await advance(59_999)
      await codex.end(0)
      await advance(60 * 60_000)
      expect(log).toEqual([])
    })
  })

  it('every bound together is inside core\'s wait', async () => {
    const since = performance.now()
    const server = fakeStart(), catalog = fakeStart()
    const moved = move(server, { catalog })
    for (const result of [{}, MODELS, FORKED]) {
      if (result === FORKED) await advance(30_000)
      await advance(29_999)
      server.reply(result)
      await advance(0)
    }
    expect(catalog.starts).toHaveLength(1)
    await advance(9_999)
    expect(moved).toEqual({})
    server.exit(0)
    await advance(0)
    expect(moved).toEqual({ id: 'new-thread' })
    expect(performance.now() - since).toBeLessThan(PROVIDER_MOVE_WAIT_MS)
  })

  it('what it writes after the fork is dropped', async () => {
    const server = fakeStart(ANSWERS)
    move(server)
    await advance(0)
    expect(server.inputEnded()).toBe(true)
    server.stdout.write('x'.repeat(1024 * 1024))
    await advance(0)
    expect(server.stdout.readableLength + server.stdout.writableLength).toBe(0)
  })

  it('an output that breaks is heard', async () => {
    const server = fakeStart()
    const moved = move(server)
    await advance(0)
    server.stdout.destroy(new Error('read EIO'))
    await advance(30_000)
    expect(moved).toEqual({ error: 'Codex did not answer initialize' })
  })
})
