import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineStatus } from '../engine.js'
import { type Calls, openSession, SessionFailed, type Session, type SessionOptions } from './session.js'
import { strays } from './speech.js'
import { folder } from './testing/fakes.js'

const CLAUDE = fileURLToPath(new URL('./testing/fakeClaude.mjs', import.meta.url))
const nearby = vi.hoisted(() => vi.fn())
vi.mock('../../lib/engineBin.js', async (real) => ({ ...await real<object>(), engineNearby: nearby }))
const model = { baseUrl: 'https://models.example/qwen', model: 'qwen/qwen4', keyHelper: 'print-key', key: async () => 'k' }
let session: Session, dir: string, fresh: number, logged: string[]

const open = (more: Partial<SessionOptions> = {}): Session => session = openSession({
  name: 'talk', system: 'You are Chief.', tools: { url: 'http://127.0.0.1:1/', token: 'tools-token' }, model, folder: dir,
  log: (line) => { logged.push(line) }, onFresh: () => { fresh++ }, ...more,
})
const failure = (asked: Promise<unknown>): Promise<SessionFailed> => asked.then(() => { throw new Error('it answered') }, (error: SessionFailed) => error)

beforeEach(() => {
  dir = folder()
  fresh = 0
  logged = []
  vi.stubEnv('HARNESSD_TEST_CHIEF_CLAUDE', CLAUDE)
})
afterEach(async () => {
  await session?.close()
  vi.unstubAllEnvs()
})

// A script is started by its first line, which Windows does not read; its own start is lib/windows/program.ts's.
describe.skipIf(process.platform === 'win32')('a session', () => {
  it('waits for its own program, never looking for the person’s, and takes the next turn when ready', async () => {
    vi.stubEnv('HARNESSD_TEST_CHIEF_CLAUDE', undefined)
    nearby.mockReturnValue(CLAUDE)
    let file: string | undefined
    const engine = { file: () => file, status: () => file ? 'ready' as const : 'disk' as const }
    open({ engine })
    expect(await failure(session.ask('say before'))).toMatchObject({ kind: 'missing', setup: 'disk', given: false })
    file = CLAUDE
    expect((await session.ask('count')).text).toBe('1')
    expect(nearby).not.toHaveBeenCalled()
  })

  it.each([
    ['is there', (): string | undefined => CLAUDE, '1'],
    ['has to be fetched', (): string | undefined => undefined, 'missing: preparing'],
  ])('has a turn wait while it is looked for: the program %s', async (_, found, gives) => {
    let file: string | undefined, status: EngineStatus = 'checking', ready!: () => void, absent!: () => void
    open({ engine: { file: () => file, status: () => status, ready: new Promise((done) => { ready = done }), absent: new Promise((done) => { absent = done }) } })
    const asked = session.ask('count').then(({ text }) => text, ({ kind, setup }: SessionFailed) => `${kind}: ${setup}`)
    await Promise.resolve()
    file = found()
    status = file ? 'ready' : 'preparing'
    if (file) ready()
    else absent()
    expect(await asked).toBe(gives)
  })

  it('ends as the look for its program does, and keeps no turn', async () => {
    let ready!: () => void
    open({ engine: { file: () => undefined, status: () => 'checking', ready: new Promise((done) => { ready = done }), absent: new Promise(() => {}) } })
    const asked = [failure(session.ask('one')), failure(session.ask('two'))]
    ready()
    expect((await Promise.all(asked)).map(({ kind }) => kind)).toEqual(['missing', 'missing'])
  })

  it('uses only the supplied private program even with another on PATH', async () => {
    vi.stubEnv('HARNESSD_TEST_CHIEF_CLAUDE', undefined)
    const own = join(dir, 'own program.mjs'), bin = join(dir, 'bin'), theirs = join(bin, 'claude')
    mkdirSync(bin)
    writeFileSync(own, readFileSync(CLAUDE), { mode: 0o700 })
    writeFileSync(theirs, 'broken', { mode: 0o700 })
    nearby.mockReturnValue(theirs)
    vi.stubEnv('PATH', bin + ':' + process.env.PATH)
    open({ engine: { file: () => own, status: () => 'ready' } })
    expect((await session.ask('say mine')).text).toBe('mine')
    expect(readFileSync(theirs, 'utf8')).toBe('broken')
    expect(nearby).not.toHaveBeenCalled()
  })

  it('has a home of its own, so it leaves nothing in theirs, and only the key\'s helper is told of theirs', async () => {
    const theirs = join(dir, "the person's home")
    vi.stubEnv('HOME', theirs)
    const set = ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']
    for (const name of set) vi.stubEnv(name, join(theirs, name))
    open()
    const own = join(dir, 'claude', 'talk')
    expect((await session.ask('env HOME')).text).toBe(own)
    for (const name of set) expect((await session.ask(`env ${name}`)).text).not.toContain(theirs)
    const args = JSON.parse((await session.ask('args')).text) as string[], { apiKeyHelper } = JSON.parse(args[args.indexOf('--settings') + 1]!) as { apiKeyHelper: string }
    expect(apiKeyHelper).toMatch(/ print-key$/)
    for (const name of set) vi.stubEnv(name, undefined)
    const told = execFileSync('/bin/sh', ['-c', apiKeyHelper.replace('print-key', 'env')], { encoding: 'utf8' }).split('\n')
    expect(told).toEqual(expect.arrayContaining([`HOME=${theirs}`, ...set.map((name) => `${name}=${join(theirs, name)}`)]))
  })

  it('takes its program\'s old logs away after a week', async () => {
    const own = join(dir, 'claude', 'talk'), old = join(own, 'Library', 'Caches', 'a', 'old.txt'), now = join(own, 'Library', 'Caches', 'now.txt')
    for (const file of [old, now]) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'a line') }
    utimesSync(old, new Date(0), new Date(0))
    open()
    expect([existsSync(old), existsSync(now)]).toEqual([false, true])
  })

  it('keeps the old conversation through the talk and takes the new file between talks', async () => {
    const next = join(dir, 'updated.mjs')
    writeFileSync(next, readFileSync(CLAUDE), { mode: 0o700 })
    let file = CLAUDE, inTalk = true
    const answered = vi.fn(), using = vi.fn(() => ({ answered, close: () => {} }))
    open({ midway: () => inTalk, engine: { file: () => file, status: () => 'ready', using } })
    expect((await session.ask('count')).text).toBe('1')
    file = next
    expect((await session.ask('count')).text).toBe('2')
    inTalk = false
    session.between!()
    expect(answered).toHaveBeenCalledTimes(2)
    expect((await failure(session.ask('fail'))).kind).toBe('model')
    expect(answered).toHaveBeenCalledTimes(2)
    expect((await session.ask('count')).text).toBe('2')
    expect(answered).toHaveBeenCalledTimes(3)
    expect(using.mock.calls).toEqual([[CLAUDE], [next]])
    expect(fresh).toBe(1)
  })

  it('takes a newer program after a turn, not under one that was written for the conversation before it', async () => {
    const next = join(dir, 'updated.mjs')
    writeFileSync(next, readFileSync(CLAUDE), { mode: 0o700 })
    let file = CLAUDE
    open({ engine: { file: () => file, status: () => 'ready' } })
    expect((await session.ask('count')).text).toBe('1')
    file = next
    expect([(await session.ask('count')).text, fresh]).toEqual(['2', 1])
    expect((await session.ask('count')).text).toBe('1')
  })

  it('answers in one conversation, one at a time, and tells what it writes as it writes it', async () => {
    open()
    const parts: string[] = []
    const [first, second] = await Promise.all([session.ask('say hello there', { onText: (text) => parts.push(text) }), session.ask('count')])
    expect(first.text).toBe('hello there')
    expect(parts).toEqual(['hell', 'hello th', 'hello there'])
    expect(second.text).toBe('2')
    expect(first.tokens).toBeGreaterThan(0)
    expect(fresh).toBe(0)
  })

  describe('that thinks in writing instead of answering', () => {
    // "You want ...?" came sixteen seconds after they had spoken: a thousand tokens of its thoughts stood before it (2026-12-29).
    const begins = (other: string, told?: () => void) => ({ strays, else: other, told })
    it('is stopped after some forty tokens and answers within the same turn, a second later', async () => {
      open()
      await session.ask('say hi')
      const since = Date.now(), heard: string[] = []
      let first = 0, cut = 0
      const { text, run } = await session.ask('muse', { begins: begins('say <say>[calm] Kim decides.</say>', () => { cut++ }), onText: (soFar) => { heard.push(soFar); if (soFar.startsWith('<say>')) first ||= Date.now() - since } })
      expect([text, cut]).toEqual(['<say>[calm] Kim decides.</say>', 1])
      expect(first).toBeGreaterThan(0)
      expect(first).toBeLessThan(2_500)
      // Whoever watches sees all of it, and how long the answer took from the ask on.
      expect(run!.out).toMatch(/^They said that somebody else decides this[^]*<say>\[calm\] Kim decides\.<\/say>$/)
      expect(run!.first).toBeGreaterThan(300)
      expect((await session.ask('count')).text).toBe('4')
      expect(logged.join()).toMatch(/talk: it thought in writing, and was stopped after \d+ ms/)
      expect(logged.join()).not.toContain('somebody else')
    })
    it('is stopped too as it goes on looking after it was told to answer, and answers', async () => {
      open()
      let looks = 0, how = ''
      const since = Date.now(), { text, run } = await session.ask('seek boxes', { begins: { strays, else: 'say never', vain: (tool) => (tool === 'search' && ++looks > 2 ? 'say <say>[calm] I do not know.</say>' : undefined), told: (why) => { how = why } } })
      expect([text, how, run!.tools!.length]).toEqual(['<say>[calm] I do not know.</say>', 'vain', 2])
      expect(Date.now() - since).toBeLessThan(2_500)
      expect((await session.ask('say still here')).text).toBe('still here')
      expect(logged.join()).toMatch(/talk: it went on with a tool that was of no more use, and was stopped after \d+ ms/)
    })
    it('gives nothing when it does so again: nobody waits a third time for it', async () => {
      open()
      const since = Date.now(), { text, run } = await session.ask('muse', { begins: begins('muse') })
      expect([text, run!.strayed]).toEqual(['', true])
      expect(Date.now() - since).toBeLessThan(4_000)
      expect((await session.ask('say still here')).text).toBe('still here')
    })
    it('has its answer where the thoughts come after it', async () => {
      open()
      const since = Date.now(), { text } = await session.ask('muse <say>[calm] Kim decides.</say>', { begins: begins('say never') })
      expect(text).toMatch(/^<say>\[calm\] Kim decides\.<\/say> They said/)
      expect(Date.now() - since).toBeLessThan(2_500)
      expect((await session.ask('count')).text).toBe('2')
    })
    it('is stopped as any other when it is no longer wanted, or takes too long', async () => {
      open()
      const over = new AbortController(), asked = failure(session.ask('muse', { begins: begins('slow', () => setTimeout(() => over.abort(), 50)), signal: over.signal }))
      expect((await asked).kind).toBe('cancelled')
      expect((await failure(session.ask('muse', { begins: begins('slow'), timeoutMs: 1_500 }))).kind).toBe('timeout')
      expect((await session.ask('say still here')).text).toBe('still here')
    })
    it('writes on where nothing is said of how it begins, as Think does', async () => {
      open()
      const parts: string[] = [], cut = new AbortController()
      await failure(session.ask('muse', { signal: cut.signal, onText: (soFar) => { parts.push(soFar); if (soFar.length > 400) cut.abort() } }))
      expect(parts.at(-1)!.length).toBeGreaterThan(400)
    })
  })

  it('tells whoever watches all it has written so far, over its tools', async () => {
    open()
    const told: string[] = []
    await session.ask('use Thursday', { onWords: (soFar) => told.push(soFar) })
    expect(told.at(-1)).toBe('I should look it up.\nLooking.\nIt is Thursday.')
    expect(told.every((one, i) => i === 0 || one.startsWith(told[i - 1]!))).toBe(true)
  })

  it('ends a stuck one that hears no SIGTERM, also once another has its place', async () => {
    const pids = join(dir, 'pids'), busy = join(dir, 'busy.mjs')
    // It ends at a SIGTERM only when its loop is free, as Claude Code does.
    writeFileSync(busy, `#!${process.execPath}\nimport { appendFileSync } from 'node:fs'\nprocess.on('SIGTERM', () => process.exit(0))\nprocess.stdin.on('data', () => { const end = Date.now() + 90_000; while (Date.now() < end); })\nappendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')\n`)
    chmodSync(busy, 0o755)
    vi.stubEnv('HARNESSD_TEST_CHIEF_CLAUDE', busy)
    const started = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : [])
    open()
    await vi.waitFor(() => expect(started()).toHaveLength(1), { timeout: 25_000 })
    expect((await failure(session.ask('hang', { timeoutMs: 100 }))).kind).toBe('timeout')
    await vi.waitFor(() => expect(started()).toHaveLength(2), { timeout: 30_000 })
    await session.close()
    for (const pid of started()) expect(() => process.kill(pid, 0)).toThrow('ESRCH')
  }, 80_000)

  it('says how long a turn waited for the one before it', async () => {
    open()
    const [first, second] = await Promise.all([session.ask('say hi'), session.ask('say hi')])
    expect(first.run!.waited).toBeUndefined()
    expect(second.run!.waited).toBeGreaterThan(0)
  })

  it('gives the whole of a turn to whoever watches: its thoughts, its tools, and all it wrote', async () => {
    open()
    const { text, run } = await session.ask('use Thursday')
    expect(text).toBe('It is Thursday.')
    expect(run).toMatchObject({ thought: 'I should look it up.', tools: [{ name: 'search', in: '{"words":"Thursday"}', out: 'found Thursday', ms: expect.any(Number) }], out: 'Looking.\nIt is Thursday.', ms: expect.any(Number), first: expect.any(Number), tokens: expect.any(Number) })
    // The next turn begins with nothing of it, and one that failed says what there was.
    expect((await session.ask('say hi')).run).toMatchObject({ out: 'hi', tools: [] })
    const cut = new AbortController()
    expect((await failure(session.ask('slow', { signal: cut.signal, onText: () => cut.abort() }))).run).toMatchObject({ out: 'one', failed: 'cancelled' })
  })

  it('has nothing of the person\'s own Claude Code', async () => {
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'NODE_OPTIONS']) vi.stubEnv(name, name === 'NODE_OPTIONS' ? '--no-warnings' : 'theirs')
    // Windows reads a name in any case, and Claude Code there this one as its own.
    vi.stubEnv('Anthropic_Api_Key', 'theirs')
    vi.stubEnv('HARNESS_SOMETHING', 'ours')
    vi.stubEnv('NO_PROXY', 'example.com')
    open()
    const env = async (name: string): Promise<string> => (await session.ask(`env ${name}`)).text
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'NODE_OPTIONS', 'Anthropic_Api_Key']) expect(await env(name), name).toBe('(none)')
    expect(await env('CLAUDE_CONFIG_DIR')).toBe(join(dir, 'claude', 'talk'))
    expect(await env('ANTHROPIC_BASE_URL')).toBe(model.baseUrl)
    expect(await env('NO_PROXY')).toBe('example.com,127.0.0.1,localhost')
    // The key's helper is Harness's own command, and finds the sign-in by these.
    expect(await env('HARNESS_SOMETHING')).toBe('ours')
    const args = JSON.parse((await session.ask('args')).text) as string[]
    const after = (flag: string): string => args[args.indexOf(flag) + 1]
    expect(args).toEqual(expect.arrayContaining(['--bare', '--strict-mcp-config', '--disable-slash-commands']))
    expect(after('--setting-sources')).toBe('')
    expect(after('--tools')).toBe('')
    expect(after('--allowedTools')).toBe('mcp__chief')
    expect(JSON.parse(after('--settings'))).toEqual({ apiKeyHelper: expect.stringMatching(/^HOME='.+' print-key$/) })
    expect(after('--model')).toBe('qwen/qwen4')
    expect(readFileSync(after('--system-prompt-file'), 'utf8')).toBe('You are Chief.')
  })

  it('that cannot be started is told of and takes nothing else with it: Windows says so as it is asked for, when it blocks a program', async () => {
    // Thrown by spawn, as there: nowhere may an argument hold this letter.
    open({ model: { ...model, model: 'qwen\0' } })
    expect((await failure(session.ask('say hi'))).kind).toBe('crashed')
    expect(logged[0]).toBe('talk: Claude Code could not be started: TypeError ERR_INVALID_ARG_VALUE')
  })

  it('has the key of its way to the model in its environment alone', async () => {
    open({ model: { ...model, pass: 'of-this-way' } })
    expect((await session.ask('env ANTHROPIC_CUSTOM_HEADERS')).text).toBe('x-chief-way: of-this-way')
    expect((await session.ask('args')).text).not.toContain('of-this-way')
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => readFileSync(join(one.parentPath, one.name), 'utf8'))
    expect(files.length).toBeGreaterThan(0)
    expect(files.filter((text) => text.includes('of-this-way'))).toEqual([])
  })

  it('keeps the tools\' token out of its arguments, which every account of the computer can list', async () => {
    open()
    expect((await session.ask('args')).text).not.toContain('tools-token')
    expect((await session.ask('env CHIEF_TOOLS_TOKEN')).text).toBe('tools-token')
    expect(statSync(join(dir, 'claude', 'talk')).mode & 0o777).toBe(0o700)
  })

  // The first runs while the next is still written: of an order for two agents they heard "Sent to Site!" (2026-12-30).
  it('tells of all that it calls in one message, as that grows and once it is whole', async () => {
    open()
    const messages: Calls[] = [], reply = session.ask('calls Site Docs', { onCalls: (calls) => { if (!messages.includes(calls)) messages.push(calls) } })
    await vi.waitFor(() => { expect(messages[0]?.all).toEqual([{ name: 'tell', input: { agents: ['Site'] } }]) })
    await messages[0]!.whole
    expect(messages[0]!.all.map(({ input }) => input)).toEqual([{ agents: ['Site'] }, { agents: ['Docs'] }])
    expect((await reply).text).toBe('Both have it.')
    await messages[1]!.whole
    expect(messages.slice(1).map(({ all }) => all)).toEqual([[]])
  })

  it('tells words that stand beside a tool call from those that follow its answer', async () => {
    open()
    const heard: Array<[string, boolean]> = []
    expect((await session.ask('both Sent. Site opens it now.', { onText: (text, besideTool) => heard.push([text, besideTool]) })).text).toBe('It said no.')
    expect(heard[0]).toEqual(['Sent. Site opens it now.', true])
    expect(heard.at(-1)).toEqual(['It said no.', false])
  })

  it('waits with a turn until it may have the model', async () => {
    let free: (() => void) | undefined
    let held: Promise<void> | undefined = new Promise((go) => { free = () => { held = undefined; go() } })
    open({ waits: () => held })
    let answered = false
    const asked = session.ask('say hello').then((reply) => { answered = true; return reply.text })
    const other = session.ask('count').then((reply) => reply.text)
    await new Promise((done) => setTimeout(done, 100))
    expect(answered).toBe(false)
    free!()
    expect(await asked).toBe('hello')
    expect(await other).toBe('2')
  })

  it('stops at once when it is cut off, and goes on in the same conversation', async () => {
    open()
    const cut = new AbortController()
    const asked = session.ask('slow', { signal: cut.signal, onText: () => cut.abort() })
    expect(await failure(asked)).toMatchObject({ kind: 'cancelled', given: true })
    expect((await session.ask('count')).text).toBe('2')
    expect(fresh).toBe(0)
  })

  it('says when a question never reached it', async () => {
    open()
    const [first, second] = [new AbortController(), new AbortController()]
    const slow = failure(session.ask('slow', { signal: first.signal }))
    const queued = failure(session.ask('say never', { signal: second.signal }))
    second.abort()
    expect(await queued).toMatchObject({ kind: 'cancelled', given: false })
    first.abort()
    await slow
    expect((await session.ask('count')).text).toBe('2')
    expect(await failure(session.ask('say no', { signal: AbortSignal.abort() }))).toMatchObject({ kind: 'cancelled', given: false })
  })

  it('gives up on an answer that does not come', async () => {
    open()
    expect(await failure(session.ask('slow', { timeoutMs: 50 }))).toMatchObject({ kind: 'timeout' })
    expect((await session.ask('say still here')).text).toBe('still here')
  })

  it('starts a new one in place of one that no longer listens', async () => {
    open()
    expect(await failure(session.ask('deaf', { timeoutMs: 50 }))).toMatchObject({ kind: 'timeout' })
    expect((await session.ask('count', { timeoutMs: 20_000 })).text).toBe('1')
    expect(fresh).toBe(1)
  })

  it('starts again after it died, and says that the question was lost', async () => {
    open()
    expect(await failure(session.ask('die'))).toMatchObject({ kind: 'crashed' })
    expect(fresh).toBe(1)
    expect((await session.ask('count')).text).toBe('1')
  })

  it('is not started for ever when it keeps dying', async () => {
    open()
    for (let i = 0; i < 5; i++) expect(await failure(session.ask('die'))).toMatchObject({ kind: 'crashed' })
    expect(await failure(session.ask('say hello'))).toMatchObject({ kind: 'crashed', given: false })
    expect(fresh).toBe(5)
    expect(logged.at(-1)).toContain('not started again for now')
  })

  it('says that the model failed, and begins anew when it fails twice in a row or can read no more', async () => {
    open()
    expect(await failure(session.ask('fail'))).toMatchObject({ kind: 'model' })
    expect((await session.ask('count')).text).toBe('2')
    await failure(session.ask('fail'))
    await failure(session.ask('fail'))
    expect((await session.ask('count')).text).toBe('1')
    expect(await failure(session.ask('long'))).toMatchObject({ kind: 'model' })
    expect((await session.ask('count')).text).toBe('1')
    expect(fresh).toBe(2)
  })

  it('knows a refused key from Claude Code\'s first word about it, and goes on once the key is good', async () => {
    const took: boolean[] = []
    open({ took: (is) => took.push(is) })
    expect((await failure(session.ask('refused', { timeoutMs: 20_000 }))).kind).toBe('refused')
    expect(took).toEqual([false])
    expect((await session.ask('say hi')).text).toBe('hi')
    expect(took).toEqual([false, true])
    // What was refused would stand in the conversation for good: another took its place.
    expect(fresh).toBe(1)
  })

  it('begins anew once its conversation is long', async () => {
    open({ holds: 5_000 })
    expect((await session.ask('holds 4000')).tokens).toBe(4_005)
    expect((await session.ask('count')).text).toBe('2')
    await session.ask('holds 6000')
    expect(fresh).toBe(1)
    expect((await session.ask('count')).text).toBe('1')
  })

  it('begins each turn anew where it is to hold none', async () => {
    open({ holds: 0 })
    for (const _ of [1, 2, 3]) expect((await session.ask('count')).text).toBe('1')
    // Nor does one that was stopped or failed leave its question to the next.
    expect((await failure(session.ask('hang', { timeoutMs: 100 }))).kind).toBe('timeout')
    expect((await session.ask('count')).text).toBe('1')
    expect((await failure(session.ask('fail'))).kind).toBe('model')
    expect((await session.ask('count')).text).toBe('1')
  })

  // Part 6: a new conversation has no cache, and its first word is slow: never in the middle of a talk, but as it is over.
  it('begins anew once a long conversation is out of a talk, and never in the middle of one', async () => {
    let midway = true
    open({ holds: 5_000, midway: () => midway })
    await session.ask('holds 6000')
    expect((await session.ask('count')).text).toBe('2')
    expect(fresh).toBe(0)
    midway = false
    session.between!()
    expect(fresh).toBe(1)
    expect((await session.ask('count')).text).toBe('1')
    session.between!()
    expect(fresh).toBe(1)
  })

  // Nine in ten first words came within 1.4 s in a short conversation, and within 3.9 in the longest (2026-12-31).
  describe('a short conversation made ready beside a long one', () => {
    let taken: number
    const long = async (renews = 5_000): Promise<void> => { taken = 0; open({ renews, holds: 50_000, midway: () => true }); await session.ask('holds 6000') }
    const ahead = (text: string, isStill = (): boolean => true): void => session.ahead!(() => ({ text, taken: () => { taken++ } }), isStill)
    const over = (): Promise<void> => vi.waitFor(() => expect(session.isAhead!()).toBe(false), { timeout: 5_000 })
    it('takes its place once it has read what it is told, and the next turn is its second', async () => {
      await long()
      ahead('say Ready.')
      expect([session.isAhead!(), taken]).toEqual([true, 0])
      await over()
      expect([(await session.ask('count')).text, taken, fresh]).toEqual(['2', 1, 0])
      // It may be a long one at once, where much is known: none is made beside it for a minute.
      await session.ask('holds 6000')
      ahead('say Ready.')
      expect(session.isAhead!()).toBe(false)
      expect(logged.join('\n')).toMatch(/talk: a shorter conversation goes on, \d+ tokens held for \d+, ready after \d+ ms/)
    })
    it.each([
      ['they ask something meanwhile', 'slow', undefined], ['something waits for their word by then', 'say Ready.', (): boolean => false], ['the model fails', 'fail', undefined], ['it ends by itself', 'die', undefined], ['it calls a tool', 'calls a', undefined],
    ])('is let go where %s, and the long one goes on', async (what, text, isStill) => {
      await long()
      ahead(text, isStill)
      if (what.startsWith('they ask')) expect((await session.ask('count')).text).toBe('2')
      await over()
      expect([(await session.ask('count')).text, taken, fresh]).toEqual([what.startsWith('they ask') ? '3' : '2', 0, 0])
      // And not once more at each turn.
      ahead('say Ready.')
      expect(session.isAhead!()).toBe(false)
    })
    it('is not begun where there is nothing to tell it', async () => {
      await long()
      expect(() => session.ahead!(() => { throw new Error('no page') }, () => true)).toThrow('no page')
      expect(session.isAhead!()).toBe(false)
      expect((await session.ask('count')).text).toBe('2')
    })
    it('is not made beside one that is short, nor while a turn is asked', async () => {
      await long(7_000)
      ahead('say Ready.')
      expect(session.isAhead!()).toBe(false)
      await session.close()
      await long()
      const asked = session.ask('count')
      ahead('say Ready.')
      expect(session.isAhead!()).toBe(false)
      expect((await asked).text).toBe('2')
    })
  })

  it('begins anew at the next turn out of a talk, where nobody said it was over', async () => {
    let midway = true
    open({ holds: 5_000, midway: () => midway })
    await session.ask('holds 6000')
    midway = false
    expect((await session.ask('count')).text).toBe('1')
    expect(fresh).toBe(1)
  })

  it('keeps a week of its own past, and closes for good', async () => {
    const past = join(dir, 'claude', 'talk', 'projects', 'p')
    mkdirSync(past, { recursive: true, mode: 0o700 })
    for (const [name, days] of [['old', 8], ['new', 6]] as const) {
      writeFileSync(join(past, `${name}.jsonl`), 'x')
      const at = new Date(Date.now() - days * 24 * 3_600_000)
      utimesSync(join(past, `${name}.jsonl`), at, at)
    }
    open()
    await session.ask('say hi')
    expect([existsSync(join(past, 'old.jsonl')), existsSync(join(past, 'new.jsonl'))]).toEqual([false, true])
    const last = failure(session.ask('slow'))
    await session.close()
    expect(await last).toMatchObject({ kind: 'closed' })
    expect(await failure(session.ask('say hi'))).toMatchObject({ kind: 'closed' })
  })

  // Think begins a conversation every half minute, and a week of what those leave is thousands of files to look at.
  it('looks for what is old once a day, not at each conversation', async () => {
    const past = join(dir, 'claude', 'talk', 'projects', 'p'), old = join(past, 'old.jsonl')
    open({ holds: 0 })
    await session.ask('say hi')
    mkdirSync(past, { recursive: true, mode: 0o700 })
    writeFileSync(old, 'x')
    utimesSync(old, new Date(0), new Date(0))
    await session.ask('say hi')
    expect(existsSync(old)).toBe(true)
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 25 * 3_600_000)
    await session.ask('say hi')
    clock.mockRestore()
    expect(existsSync(old)).toBe(false)
  })

  it('keeps cache hits, misses and output separate on each turn without logging words', async () => {
    open()
    const first = await session.ask('cached A quiet plan')
    expect(first.tokens).toBe(9126)
    expect(first.run).toMatchObject({ usage: { hit: 9001, missed: 100, written: 25 } })
    expect(logged[0]).toContain('hit=9001 missed=100 written=25')
    const second = await session.ask('say A new plan')
    expect(second.run).toMatchObject({ usage: { missed: 10, written: 5 } })
    expect(second.run?.usage?.hit).toBeUndefined()
    expect(logged[1]).toContain('missed=10 written=5')
    expect(logged.join('\n')).not.toMatch(/quiet|plan|new plan/)
  })

  it('keeps a reported zero and takes counts that arrive only with the final result', async () => {
    open()
    const { run } = await session.ask('counts-at-end A quiet plan')
    expect(run?.usage).toEqual({ hit: 0, missed: 20, written: 8 })
    expect(logged[0]).toContain('hit=0 missed=20 written=8')
    expect(logged[0]).not.toContain('quiet plan')
  })

  it('counts each model answer once when a tool takes a second request', async () => {
    open()
    const { run } = await session.ask('use Thursday')
    // The tool request reports one output token, the answer five.
    expect(run?.usage).toEqual({ missed: 20, written: 6 })
  })

  it('logs how long it took and how much it holds, and nothing that was said', async () => {
    open()
    await session.ask('say my secret plan')
    await failure(session.ask('fail'))
    expect(logged.join('\n')).toMatch(/talk: answered in \d+ ms, first word \d+ ms, 0 tools, \d+ tokens held/)
    expect(logged.join('\n')).not.toMatch(/secret|Overloaded/)
  })
})
