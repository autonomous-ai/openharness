// The agents outside Harness that Chief is told of (outsideList.ts): the real hooks' source and the real file, over processes, verdicts
// and terminals that are made up. Every id, name and word is made up.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutsideRow } from '../../chief/shared/outsideFile.js'
import type { ObservedAsked, ObservedHookEvent } from '../../core/observedHook.js'
import type { OutsideAgent, Verdict } from './conversation.js'
import { observedAgentId, ObservedSource, type ObservedDeps } from './observed.js'
import { openOutsideList, type OutsideList } from './outsideList.js'
import { HostRegistry } from './registry.js'
import type { HostAgent, HostSource } from './types.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'

const world = vi.hoisted(() => ({
  ask: (async () => ({ told: null })) as (agent: OutsideAgent) => Promise<Verdict>,
  ttys: new Map<number, string | null>(),
  gone: new Set<number>(),
  told: [] as OutsideRow[][],
}))
vi.mock('./conversation.js', () => ({ conversations: () => (agent: OutsideAgent) => world.ask(agent) }))
vi.mock('../../lib/sessionSearch/externals/support.js', async (real) => ({
  ...await real<typeof import('../../lib/sessionSearch/externals/support.js')>(),
  processAlive: (pid: number) => !world.gone.has(pid),
  processTtys: async (pids: number[]) => new Map(pids.flatMap((pid) => world.ttys.has(pid) ? [[pid, world.ttys.get(pid)!] as const] : [])),
}))
// The real file, with what it was told noted down.
vi.mock('../../chief/shared/outsideFile.js', async (real) => {
  const actual = await real<typeof import('../../chief/shared/outsideFile.js')>()
  return { ...actual, keepOutside: (deps: Parameters<typeof actual.keepOutside>[0]) => {
    const keeper = actual.keepOutside(deps)
    return { ...keeper, tell: (rows: readonly OutsideRow[]) => { world.told.push([...rows]); keeper.tell(rows) } }
  } }
})

const MINUTE = 60_000, DAY = 86_400_000
const COMMAND = 'rm -rf ./made-up'
let folder: string, logged: string[], lists: OutsideList[], asked: OutsideAgent[], observed: ObservedSource, listed: HostAgent[], harness: HostAgent[]
let own: Array<{ engine: string; sessionId?: string }>, homes: string[], processes: RunningProcess[] | null

const source = (id: string, list: () => HostAgent[]): HostSource =>
  ({ id, list, capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) })
const agent = (n: number, over: Partial<HostAgent> = {}): HostAgent => ({
  id: `listed-${n}`, engine: 'claude', sessionId: `talk-${n}`, name: 'shed', host: 'herdr', app: 'iterm', cwd: '/work/garden', callerPid: n,
  state: 'idle', lastActivityAt: Date.now(), unseenDone: false, ...over,
})
const hook = (event: ObservedHookEvent['event'], n = 1, over: Partial<ObservedHookEvent> = {}): void => {
  observed.ingest({ engine: 'claude', sessionId: `talk-${n}`, event, cwd: '/work/garden', callerPid: n, transcriptPath: `/homes/talk-${n}.jsonl`, hostHints: {}, ...over })
}
const ask = (over: Partial<ObservedAsked> = {}): void => {
  observed.ingest({ engine: 'claude', sessionId: 'talk-1', event: 'asked', tool: 'Bash', summary: COMMAND, cwd: '/work/garden', ...over })
}
const idOf = (n: number): string => observedAgentId('claude', `talk-${n}`)
/** As conversation.ts says of a person's own whose words may be read. */
const words = async (one: OutsideAgent): Promise<Verdict> => ({ told: { folder: one.folder ?? '', ...(one.path && { path: one.path }) } })
const later = async (one: OutsideAgent): Promise<Verdict> => ({ told: { folder: one.folder ?? '' }, again: true })

function open(): OutsideList {
  const registry = new HostRegistry([source('harness', () => harness), observed, source('herdr', () => listed)])
  const list = openOutsideList({
    folder, log: (line) => { logged.push(line) }, entries: () => registry.entries(), own: () => own, observed, 
    processes: async () => { if (!processes) throw new RangeError('talk-1'); return processes },
    conversations: { places: { claude: { roots: () => homes }, codex: { roots: () => [] } }, dataDir: '/data' } as unknown as Parameters<typeof openOutsideList>[0]['conversations'],
  })
  observed.onChange(() => list.changed())
  lists.push(list)
  return list
}
/** Open, with its first scan in. */
async function begun(): Promise<OutsideList> {
  const list = open()
  list.scanned()
  await soon()
  return list
}
const soon = (ms = 200): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const rows = (): OutsideRow[] => world.told.at(-1) ?? []
const row = (n = 1): OutsideRow | undefined => rows().find(({ id }) => id === idOf(n))
const text = (): string => readFileSync(join(folder, 'outside.json'), 'utf8')
const saved = (): OutsideRow[] => (JSON.parse(text()) as { rows: OutsideRow[] }).rows

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  folder = mkdtempSync(join(tmpdir(), 'outside-list-'))
  logged = []; lists = []; asked = []; listed = []; harness = []; own = []; homes = ['/homes']; processes = []
  world.ttys.clear(); world.gone.clear(); world.told.length = 0
  world.ask = async (one) => { asked.push(one); return words(one) }
  observed = new ObservedSource({
    now: () => Date.now(), platform: 'darwin', processes: async () => [], alive: (pid: number) => !world.gone.has(pid),
    openSessions: { known: () => new Map(), owners: async () => new Map(), busy: async () => true }, sessionRows: { find: async () => new Map() },
    lastAnswer: async () => undefined, fileStamp: async () => null, excluded: ['/data'], log: () => {},
  } as unknown as ObservedDeps)
})
afterEach(async () => {
  await Promise.all(lists.map((one) => one.close()))
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logged.filter((line) => /shed|garden|talk-|homes|made-up|[0-9a-f]{8}-|[\\/]/.test(line))).toEqual([])
})

describe('how each one stands', () => {
  it('as its hooks say: started, at work, asking, done, failed, ended', async () => {
    await begun()
    hook('session-start')
    await soon()
    expect(rows()).toEqual([{
      id: idOf(1), engine: 'claude', conversation: 'talk-1', path: '/homes/talk-1.jsonl', name: 'garden', folder: '/work/garden', app: 'Terminal',
      state: 'idle', since: expect.any(String), hasTerminal: false,
    }])
    const stands = async (event: ObservedHookEvent['event'], ms?: number) => { hook(event); await soon(ms); return row()!.state }
    expect(await stands('turn-start')).toBe('working')
    ask()
    await soon()
    expect(row()!.state).toBe('asking')
    expect(await stands('turn-start')).toBe('working')
    // A stop waits for the word of a turn that goes on.
    expect(await stands('turn-stop')).toBe('working')
    await soon(1_500)
    expect(row()!.state).toBe('idle')
    expect(await stands('turn-error')).toBe('failed')
    const since = row()!.since
    await soon(MINUTE)
    expect(row()!.since).toBe(since)
    expect(await stands('session-end')).toBe('stopped')
    expect(Date.parse(row()!.since)).toBeGreaterThan(Date.parse(since) + MINUTE - 1)
  })

  it('what its hook asks is told by its kind, and its words are nowhere in the file', async () => {
    const list = await begun()
    hook('turn-start')
    ask()
    await soon()
    const first = row()!.question!
    expect(first.kind).toBe('leave')
    hook('needs-input')
    list.changed()
    await soon()
    expect(row()!.question).toEqual(first)
    ask({ tool: 'AskUserQuestion', summary: 'Paint the fence?' })
    await soon()
    expect(row()!.question).toMatchObject({ kind: 'question' })
    expect(row()!.question!.id).not.toBe(first.id)
    await list.close()
    expect(saved()[0].question).toEqual({ kind: 'question', id: expect.stringMatching(/^[0-9a-f]{32}$/) })
    expect(JSON.stringify(world.told) + text()).not.toMatch(/rm -rf|made-up|fence|Bash/)
  })

  it('a notice that names no tool: it asks, and not for what', async () => {
    await begun()
    hook('needs-input')
    await soon()
    expect(row()).toMatchObject({ state: 'asking' })
    expect(row()!.question).toBeUndefined()
  })

  it('the time of the last Clarify it was sent', async () => {
    const list = await begun()
    listed = [agent(2)]
    hook('session-start')
    await soon()
    expect(row()!.clarifiedAt).toBeUndefined()
    const at = new Date().toISOString()
    list.clarified(idOf(1))
    // By the id its own source gave it, which is not always Chief's.
    list.clarified('listed-2')
    list.clarified('nobody')
    await soon()
    expect([row(1)!.clarifiedAt, row(2)!.clarifiedAt]).toEqual([at, at])
  })

  it('a process that no terminal holds says so', async () => {
    world.ttys.set(1, '/dev/ttys001').set(2, null)
    await begun()
    for (const n of [1, 2, 3]) hook('session-start', n)
    await soon()
    expect([1, 2, 3].map((n) => row(n)!.hasTerminal)).toEqual([true, false, false])
    expect(asked.map((one) => one.hasTerminal)).toEqual([true, false, false])
  })
})

describe('whether a person is at it, where its engine marks nothing', () => {
  const pi = (n: number): HostAgent => agent(n, { engine: 'pi' })
  const runs = (pid: number, args: string, ppid = 1): RunningProcess => ({ pid, ppid, executable: args.split(' ')[0], args })
  const held = (): unknown[] => [1, 2, 3, 4].map((n) => rows().find(({ conversation }) => conversation === `talk-${n}`)?.hasTerminal)

  it('plain Pi in a terminal: yes; `pi -p` in one, an agent\'s child, and one whose command line can\'t be read: no', async () => {
    for (const n of [1, 2, 3, 4]) world.ttys.set(n, `/dev/ttys00${n}`)
    processes = [runs(1, 'node /made/bin/pi'), runs(2, `node /made/bin/pi -p ${COMMAND}`), runs(3, 'node /made/bin/pi', 30), runs(30, 'zsh -c tidy', 31), runs(31, 'claude'), runs(4, 'pi')]
    listed = [1, 2, 3, 4].map(pi)
    const list = await begun()
    expect(held()).toEqual([true, false, false, false])
    expect(asked.map((one) => one.hasTerminal)).toEqual([true, false, false, false])
    await list.close()
    expect(text()).not.toMatch(/rm -rf|made/)
  })

  it('one a hook told of before a scan saw its process: not until that scan, and then asked for again', async () => {
    world.ttys.set(1, '/dev/ttys001')
    const list = await begun()
    listed = [pi(1)]
    list.changed()
    await soon()
    expect(held()[0]).toBe(false)
    processes = [runs(1, 'node /made/bin/pi')]
    list.scanned()
    await soon()
    expect(held()[0]).toBe(true)
    expect(asked.map((one) => one.hasTerminal)).toEqual([false, true])
  })

  it('is judged once a process: neither a name it gives itself later nor a parent that went changes it, another process does', async () => {
    for (const n of [1, 2, 9]) world.ttys.set(n, `/dev/ttys00${n}`)
    processes = [runs(1, 'node /made/bin/pi'), runs(2, 'node /made/bin/pi', 31), runs(31, 'claude')]
    listed = [pi(1), pi(2)]
    const list = await begun()
    processes = [runs(1, 'pi'), runs(2, 'node /made/bin/pi'), runs(9, 'node /made/bin/pi --print tidy')]
    list.scanned()
    await soon()
    expect(held().slice(0, 2)).toEqual([true, false])
    listed[0].callerPid = 9
    list.changed()
    await soon()
    expect(held()[0]).toBe(false)
  })

  it('a list of processes that can\'t be read: no, and the rest of it is told', async () => {
    world.ttys.set(1, '/dev/ttys001')
    const list = open()
    listed = [pi(1)]
    processes = null
    list.scanned()
    await soon()
    expect(held()[0]).toBe(false)
    expect(rows()[0].path).toBeUndefined()
    expect(rows()[0].state).toBe('idle')
  })
})

describe('who is on it', () => {
  it('one that herdr lists and a hook told of is one row; one that only herdr lists is one too', async () => {
    await begun()
    listed = [agent(1), agent(2, { state: 'working' }), agent(3, { app: 'terminal' })]
    hook('turn-start')
    await soon()
    expect(rows().map(({ id, state, app }) => [id, state, app])).toEqual([[idOf(1), 'working', 'Terminal'], [idOf(2), 'working', 'iTerm2'], [idOf(3), 'idle', 'herdr']])
  })

  it('none of Harness\'s own, whoever lists it, and not one it takes over', async () => {
    harness = [agent(1, { id: 'h1' }), agent(4, { id: 'h4' })]
    own = [{ engine: 'claude', sessionId: 'talk-2' }, { engine: 'claude' }]
    const list = await begun()
    for (const n of [1, 2, 3]) hook('session-start', n)
    await soon()
    expect(rows().map(({ id }) => id)).toEqual([idOf(3)])
    own = [{ engine: 'claude', sessionId: 'talk-3' }]
    harness = [agent(2, { id: 'h2' })]
    list.changed()
    await soon()
    expect(rows().map(({ id }) => id)).toEqual([idOf(1)])
  })

  it('none that an engine with no process of its own, or no conversation, is told of', async () => {
    listed = [agent(1, { engine: 'terminal' }), agent(2, { sessionId: undefined })]
    await begun()
    expect(rows()).toEqual([])
  })

  it('one with no process is there while it was used in the last day, and goes with its app', async () => {
    listed = [agent(1, { resting: true, callerPid: undefined }), agent(2, { resting: true, lastActivityAt: Date.now() - DAY - 1 })]
    const list = await begun()
    expect(rows().map(({ id, state }) => [id, state])).toEqual([[idOf(1), 'idle']])
    listed = []
    list.changed()
    await soon()
    expect(rows()).toEqual([])
  })

  it('one that ended is kept for a day', async () => {
    const list = await begun()
    hook('session-start')
    await soon()
    hook('session-end')
    await soon()
    const { since } = row()!
    await observed.tick()
    await soon(DAY - MINUTE)
    await observed.tick()
    list.scanned()
    await soon()
    expect(observed.list()).toEqual([])
    expect(row()).toMatchObject({ state: 'stopped', since, hasTerminal: false })
    await soon(2 * MINUTE)
    list.scanned()
    await soon()
    expect(rows()).toEqual([])
  })

  it('the 51st session pushes one out of the devices\' list and none out of this one, while its process runs', async () => {
    const list = await begun()
    for (let n = 1; n <= 51; n++) { hook('session-start', n); await soon(100) }
    expect(observed.list()).toHaveLength(50)
    expect(rows()).toHaveLength(51)
    expect(row(1)).toMatchObject({ state: 'idle' })
    world.gone.add(1)
    list.scanned()
    await soon()
    expect(row(1)).toMatchObject({ state: 'stopped' })
  })

  it('one pushed out whose process went on to another conversation is over', async () => {
    const list = await begun()
    listed = [agent(1)]
    list.changed()
    await soon()
    listed = [agent(2, { callerPid: 1 })]
    list.changed()
    await soon()
    expect(rows().map(({ id, state }) => [id, state])).toEqual([[idOf(1), 'stopped'], [idOf(2), 'idle']])
  })

  it('over 200: those that ask, then those at work, then the newest', async () => {
    const at = Date.now()
    listed = Array.from({ length: 230 }, (_, n) => agent(n, {
      state: n < 3 ? 'needs-you' : n < 6 ? 'working' : 'idle', lastActivityAt: at - (n < 6 ? DAY : n * 1_000) }))
    // The dial's list has them in its own order, and this one keeps it.
    listed.reverse()
    await begun()
    await soon(1_000)
    expect(asked).toHaveLength(230)
    expect(rows().map(({ id }) => id)).toEqual(Array.from({ length: 200 }, (_, n) => idOf(199 - n)))
  })
})

describe('after a start', () => {
  it('Chief\'s folder is made where Chief was never here, for this user alone', async () => {
    const above = folder
    folder = join(above, 'chief', 'one')
    const list = await begun()
    hook('session-start')
    await soon()
    await list.close()
    expect(saved()).toHaveLength(1)
    if (process.platform !== 'win32') expect(statSync(folder).mode & 0o777).toBe(0o700)
    folder = above
  })

  it('the same ids and times, and nothing is told before the first scan is in', async () => {
    const before = await begun()
    hook('turn-start')
    hook('session-start', 2)
    await soon()
    const [first, second] = rows()
    await before.close()
    world.told.length = 0
    for (const n of [1, 2]) hook('session-end', n)
    vi.setSystemTime(Date.now() + 20_000)
    await observed.tick()
    expect(observed.list()).toEqual([])

    const list = open()
    hook('turn-start')
    list.changed()
    await soon(MINUTE)
    // What is in the file stays as it was found: of nobody is it known yet whether they run.
    expect(world.told).toEqual([])
    list.scanned()
    await soon()
    expect(row(1)).toEqual(first)
    expect(row(2)).toEqual({ ...second, folder: 'garden', state: 'stopped', since: expect.any(String) })
    expect(asked.filter(({ session }) => session === 'talk-2')).toHaveLength(1)
  })

  it('close writes down what was told last', async () => {
    const list = await begun()
    hook('session-start')
    await soon()
    hook('turn-start')
    await soon(60)
    await list.close()
    expect(saved()).toMatchObject([{ id: idOf(1), state: 'working' }])
    const { length } = world.told
    list.changed(); list.scanned(); list.clarified(idOf(1))
    hook('turn-error')
    await soon()
    expect(world.told).toHaveLength(length)
  })
})

describe('whose it is', () => {
  it('is asked for one at a time', async () => {
    let now = 0, most = 0
    world.ask = async (one) => { most = Math.max(most, ++now); await new Promise((done) => setTimeout(done, 20)); now--; return words(one) }
    listed = Array.from({ length: 10 }, (_, n) => agent(n + 1))
    const list = open()
    list.scanned()
    for (let i = 0; i < 20; i++) { list.changed(); await soon(30) }
    expect([rows().length, most]).toEqual([10, 1])
  })

  it('a home that never answers holds up the others for ten seconds, is told of by its state, and no more than two are waited for', async () => {
    world.ask = async (one) => { asked.push(one); return Number(one.session.slice(5)) <= 2 ? new Promise(() => {}) : words(one) }
    listed = [1, 2, 3].map((n) => agent(n))
    const list = await begun()
    expect(rows()).toEqual([])
    await soon(20_000)
    expect(rows().map(({ id }) => id)).toEqual([idOf(1), idOf(2)])
    expect(rows()[0].path).toBeUndefined()
    listed[0].state = 'working'
    list.changed()
    await soon(MINUTE)
    // Two that hang are all there may be: the third waits for one of them.
    expect(asked.map(({ session }) => session)).toEqual(['talk-1', 'talk-2'])
    expect(row(1)!.state).toBe('working')
  })

  it('nobody at it: never on the list, and asked for once', async () => {
    world.ask = async (one) => { asked.push(one); return { told: null } }
    const list = await begun()
    hook('session-start')
    for (let i = 0; i < 20; i++) { list.changed(); await soon(MINUTE) }
    expect(world.told.flat()).toEqual([])
    expect(asked).toHaveLength(1)
    hook('session-end')
    await soon()
    expect(world.told.flat()).toEqual([])
  })

  it('its head is not written yet: not on the list for five seconds, then by its state alone, and by its words once it is', async () => {
    world.ask = async (one) => { asked.push(one); return later(one) }
    await begun()
    hook('session-start')
    await soon(4_900)
    expect(world.told.flat()).toEqual([])
    await soon(300)
    expect(row()).toMatchObject({ state: 'idle' })
    expect(row()!.path).toBeUndefined()
    world.ask = words
    hook('turn-start')
    await soon()
    expect(row()!.path).toBe('/homes/talk-1.jsonl')
  })

  it('a script\'s run that ends before its head is written is never on the list', async () => {
    world.ask = later
    await begun()
    hook('session-start')
    hook('turn-start')
    await soon(2_000)
    hook('session-end')
    await soon(MINUTE)
    expect(world.told.flat()).toEqual([])
  })

  it('a person\'s that ends so is asked for once more', async () => {
    world.ask = later
    await begun()
    hook('session-start')
    await soon(2_000)
    world.ask = words
    hook('session-end')
    await soon()
    expect(row()).toMatchObject({ state: 'stopped', path: '/homes/talk-1.jsonl' })
  })

  it('while it may be told otherwise it is asked for ever more seldom, at once with a turn or another home, and never for what is only written', async () => {
    world.ask = async (one) => { asked.push(one); return later(one) }
    listed = [agent(1)]
    const list = await begun()
    const during = async (ms: number) => { const { length } = asked; await soon(ms); return asked.length - length }
    await soon(MINUTE)
    expect(asked.length).toBeLessThan(12)
    await soon(60 * MINUTE)
    expect(await during(60 * MINUTE)).toBeLessThanOrEqual(6)
    // It writes on, and is scanned each minute.
    const { length } = asked
    for (let i = 0; i < 100; i++) { listed[0].lastActivityAt = Date.now(); list.changed(); list.scanned(); await soon(100) }
    expect(asked.length - length).toBeLessThanOrEqual(1)
    listed = [agent(1, { state: 'working' })]
    list.changed()
    expect(await during(100)).toBe(1)
    await soon(60 * MINUTE)
    homes = ['/homes', '/others']
    list.scanned()
    expect(await during(100)).toBe(1)
  })

  it('is asked for again as a turn begins, as another process takes it up, and as its terminal closes', async () => {
    world.ttys.set(1, '/dev/ttys001').set(9, null)
    const list = await begun()
    hook('session-start')
    await soon(MINUTE)
    expect(asked).toHaveLength(1)
    world.ask = async (one) => { asked.push(one); return one.hasTerminal ? words(one) : { told: null } }
    hook('turn-start')
    await soon()
    expect(asked).toHaveLength(2)
    expect(row()).toMatchObject({ state: 'working', hasTerminal: true })
    world.ttys.set(1, null)
    list.scanned()
    await soon()
    expect(rows()).toEqual([])
    world.ttys.set(1, '/dev/ttys001')
    list.scanned()
    await soon()
    expect(row()).toBeDefined()
    hook('session-start', 1, { callerPid: 9 })
    await soon()
    expect(rows()).toEqual([])
  })

  it('what changes while it is asked for is asked for after it', async () => {
    let answer = (_: Verdict): void => {}
    world.ask = (one) => { asked.push(one); return new Promise((done) => { answer = done }) }
    await begun()
    hook('session-start', 1, { transcriptPath: undefined, cwd: undefined })
    await soon()
    hook('turn-start')
    await soon()
    expect(asked).toHaveLength(1)
    answer({ told: { folder: '' }, again: true })
    await soon()
    expect(asked.map(({ path, folder: at }) => [path, at])).toEqual([[undefined, undefined], ['/homes/talk-1.jsonl', '/work/garden']])
  })

  it('one that leaves while it is asked for is not put back', async () => {
    let answer = (_: Verdict): void => {}
    world.ask = () => new Promise((done) => { answer = done })
    const list = await begun()
    listed = [agent(1)]
    list.changed()
    await soon()
    own = [{ engine: 'claude', sessionId: 'talk-1' }]
    list.changed()
    await soon()
    answer({ told: { folder: 'garden' } })
    await soon()
    expect(rows()).toEqual([])
  })
})

describe('what fails', () => {
  it('a verdict that throws leaves its state alone, and is counted by its kind', async () => {
    world.ask = async () => { throw new TypeError(`no ${COMMAND}`) }
    await begun()
    hook('session-start')
    await soon(6_000)
    expect(row()).toMatchObject({ state: 'idle', name: 'garden' })
    expect(new Set(logged)).toEqual(new Set(['[device] outside list · whose · TypeError']))
  })

  it('a list that can\'t be read throws at nobody, and is read again at the next change', async () => {
    const list = await begun()
    const read = vi.spyOn(observed, 'list').mockImplementation(() => { throw new RangeError('talk-1') })
    list.changed()
    list.scanned()
    await soon()
    expect(logged).toEqual(['[device] outside list · read · RangeError'])
    read.mockRestore()
    hook('session-start')
    await soon()
    expect(row()).toMatchObject({ state: 'idle' })
  })
})
