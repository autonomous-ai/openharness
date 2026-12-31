// The agents outside Harness that Chief is told of (outsideList.ts): the real hooks' source and the real file, over processes, verdicts
// and terminals that are made up. Every id, name and word is made up.
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { givenDigest, OUTSIDE_FILE, type OutsideRow } from '../../chief/shared/outsideFile.js'
import type { ObservedAsked, ObservedHookEvent } from '../../core/observedHook.js'
import type { OutsideAgent, Verdict } from './conversation.js'
import { observedAgentId, ObservedSource, type ObservedDeps } from './observed.js'
import type { Before, PersonsTerminalDeps } from './personsTerminal.js'
import { openOutsideList, type OutsideList } from './outsideList.js'
import { HostRegistry } from './registry.js'
import type { HostAgent, HostSource } from './types.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'

const world = vi.hoisted(() => ({
  ask: (async () => ({ told: null })) as (agent: OutsideAgent) => Promise<Verdict>,
  ttys: new Map<number, string | null>(),
  isPsDown: false,
  /** How long a look at a terminal takes. */
  slow: 0,
  gone: new Set<number>(),
  /** Whose processes have their screen, whose were looked at, and whose terminal `ps` was asked for. */
  screens: new Set<number>(),
  looked: [] as number[],
  /** What is said of whose terminal it has, where that isn't an app's: null, nobody has it before them; undefined, not known. */
  before: new Map<number, Before | null | undefined>(),
  /** What made a terminal there and isn't known. */
  unknown: [] as number[],
  /** The TUIs that may have a Codex that its daemon runs, by its conversation's id on this list. */
  served: new Map<string, number[]>(),
  /** What a row's own id says of its conversation, where that has another id. */
  joined: new Map<string, { path: string; nth: number }>(),
  asked: [] as number[],
  told: [] as OutsideRow[][],
}))
vi.mock('./conversation.js', () => ({ conversations: () => (agent: OutsideAgent) => world.ask(agent) }))
vi.mock('../../lib/sessionSearch/externals/support.js', async (real) => ({
  ...await real<typeof import('../../lib/sessionSearch/externals/support.js')>(),
  processAlive: (pid: number) => !world.gone.has(pid),
  processTtys: async (pids: number[]) => world.asked.push(...pids) && new Map(world.isPsDown ? [] : pids.map((pid) => [pid, world.ttys.get(pid) ?? null] as const)),
}))
vi.mock('./personsRun.js', async (real) => ({
  ...await real<typeof import('./personsRun.js')>(),
  atTheirScreen: async (all: ReadonlyMap<number, string>) => { world.looked.push(...all.keys()); return new Set([...all.keys()].filter((pid) => world.screens.has(pid))) },
}))
vi.mock('./personsTerminal.js', () => ({
  inPersonsTerminal: async (pids: number[], _table: unknown, deps: PersonsTerminalDeps) => (world.slow && await new Promise((done) => setTimeout(done, world.slow)), world.unknown.forEach((pid) => deps.unknown?.(pid)), new Map(pids.flatMap((pid) => {
    const before = world.before.has(pid) ? world.before.get(pid) : { from: 0, came: 0, canLeave: false, isInFront: true }
    return before === undefined ? [] : [[pid, before] as const]
  }))),
}))
// The real file, with what it was told noted down.
vi.mock('../../chief/shared/outsideFile.js', async (real) => {
  const actual = await real<typeof import('../../chief/shared/outsideFile.js')>()
  return { ...actual, keepOutside: (deps: Parameters<typeof actual.keepOutside>[0]) => {
    const keeper = actual.keepOutside(deps)
    return { ...keeper, tell: (rows: readonly OutsideRow[]) => { world.told.push([...rows]); keeper.tell(rows) } }
  } }
})

const iso = (ms: number): string => new Date(ms).toISOString()
const MINUTE = 60_000, DAY = 86_400_000
const COMMAND = 'rm -rf ./made-up'
const STARTED = Date.parse('2026-12-30T08:00:00.000Z')
const runs = (pid: number, args: string, over: Partial<RunningProcess> = {}): RunningProcess =>
  ({ pid, ppid: 90, executable: args.split(' ')[0], args, tty: `ttys00${pid}`, started: STARTED + pid * 1_000, generation: `ps:${pid}`, ...over })
const APP: RunningProcess = { pid: 80, ppid: 1, executable: '/Applications/Garden.app/Contents/MacOS/Garden', args: '/Applications/Garden.app/Contents/MacOS/Garden', tty: null }
/** An app's own agent. */
const inApp = (pid: number): RunningProcess => runs(pid, 'claude', { ppid: 80, tty: undefined })
const SHELL: RunningProcess = { pid: 90, ppid: 1, executable: 'zsh', args: '-zsh', tty: null }
let folder: string, logged: string[], lists: OutsideList[], asked: OutsideAgent[], observed: ObservedSource, listed: HostAgent[], harness: HostAgent[]
let own: Array<{ engine: string; sessionId?: string }>, homes: string[], processes: RunningProcess[] | null
/** What is running by now, where that is not what the last scan read; and how often it was read for an ask. */
let running: RunningProcess[] | null, reads: number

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
/** As conversation.ts says of a person's own whose words may be read, begun in an app. */
const words = async (one: OutsideAgent): Promise<Verdict> => ({ told: { folder: one.folder ?? '', ...(one.path && { path: one.path }) }, isInApp: true })
const later = async (one: OutsideAgent): Promise<Verdict> => ({ told: { folder: one.folder ?? '' }, again: true })

function open(): OutsideList {
  const registry = new HostRegistry([source('harness', () => harness), observed, source('herdr', () => listed)])
  const list = openOutsideList({
    folder, log: (line) => { logged.push(line) }, entries: () => registry.entries(), own: () => own,
    observed: {
      transcriptOf: (id) => world.joined.get(id)?.path ?? observed.transcriptOf(id),
      waitsFor: (id) => { const one = world.joined.get(id); return one ? { kind: 'leave', nth: one.nth } : observed.waitsFor(id) },
      servedIn: (id) => world.served.get(id)?.map((pid) => ({ pid })),
    },
    processes: async () => { if (!processes) throw new RangeError('talk-1'); return processes },
    readProcesses: async () => { reads++; const now = running ?? processes; if (!now) throw new RangeError('talk-1'); return now },
    tmux: async () => ({ state: 'absent', reason: 'made up' }),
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
  logged = []; lists = []; asked = []; listed = []; harness = []; own = []; homes = ['/homes']; processes = [APP, ...[1, 2, 3, 4, 5].map(inApp)]; running = null; reads = 0
  world.ttys.clear(); world.isPsDown = false; world.slow = 0; world.gone.clear(); world.screens.clear(); world.before.clear(); world.unknown.length = 0; world.joined.clear(); world.served.clear(); world.told.length = 0; world.looked.length = 0; world.asked.length = 0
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

  it('what Harness put into its queue, by a digest and not in words, and not what it would not take', async () => {
    const list = await begun()
    hook('session-start', 1, { engine: 'codex' })
    list.given('codex', 'talk-1', 'Paint the shed')
    const refused = list.given('codex', 'talk-1', 'Look at the door')
    list.given('codex', 'talk-9', 'Nobody knows that one')
    refused()
    await soon()
    const mine = rows().find(({ engine }) => engine === 'codex')!
    expect(mine.given).toEqual([{ at: expect.any(String), words: givenDigest('Paint the shed') }])
    expect(JSON.stringify(mine)).not.toContain('Paint')
  })

  it('a process that no terminal holds says so', async () => {
    processes = [SHELL, runs(1, 'claude', { tty: undefined })]
    world.ttys.set(1, '/dev/ttys001').set(2, null)
    await begun()
    for (const n of [1, 2, 3]) hook('session-start', n)
    await soon()
    expect([1, 2, 3].map((n) => row(n)!.hasTerminal)).toEqual([true, false, false])
    expect(asked.map((one) => one.hasTerminal)).toEqual([true, false, false])
  })
})

describe('whether a person is at it, where only its process tells', () => {
  const pi = (n: number, over: Partial<HostAgent> = {}): HostAgent => agent(n, { engine: 'pi', ...over })
  const of = (n: number): OutsideRow | undefined => rows().find(({ conversation }) => conversation === `talk-${n}`)
  const shown = (n = 1): unknown => { const one = of(n); return one && { hasTerminal: one.hasTerminal, path: one.path, from: one.from } }
  const from = (pid: number): string => new Date(STARTED + pid * 1_000).toISOString()
  /** A hook tells of a prompt a moment after it was written. */
  const LATE = 2_000
  const WORDS = { hasTerminal: true, path: '/homes/talk.jsonl' }, ALONE = { hasTerminal: false, path: undefined }
  beforeEach(() => {
    // As conversation.ts: with no person at it, its state alone.
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', ...(one.hasTerminal && { path: '/homes/talk.jsonl' }) } } }
    processes = [SHELL, runs(1, 'pi'), runs(2, 'pi')]
    world.screens.add(1).add(2)
    listed = [pi(1)]
  })

  it('at its screen: yes; `-p`, an agent\'s child, one not at its screen and one with no terminal: no', async () => {
    processes = [SHELL, runs(1, 'pi'), runs(2, `node /made/bin/pi -p ${COMMAND}`), runs(3, 'pi', { ppid: 31 }), runs(31, 'claude'), runs(4, 'pi'), runs(5, 'pi', { tty: null })]
    for (const pid of [3, 5]) world.screens.add(pid)
    listed = [1, 2, 3, 4, 5].map((n) => pi(n))
    const list = await begun()
    expect([1, 2, 3, 4, 5].map((n) => of(n)?.hasTerminal)).toEqual([true, false, false, false, false])
    // Its command line and its parents settle it with no look at its terminal.
    expect(new Set(world.looked)).toEqual(new Set([1, 4]))
    await list.close()
    expect(text()).not.toMatch(/rm -rf|made/)
  })

  it('one that no process runs has its state alone, whatever its engine\'s store says of it: anybody may have written it', async () => {
    world.ask = async (one) => ({ told: { folder: 'garden', store: '/homes/talk.db' }, ...(one.engine === 'claude' && { isInApp: true as const }) })
    listed = [pi(1, { engine: 'kilo', resting: true, callerPid: undefined }), agent(2, { resting: true, callerPid: undefined })]
    await begun()
    expect(of(1)).toMatchObject({ state: 'idle', folder: 'garden', hasTerminal: false })
    expect([of(1)!.store, of(2)!.store]).toEqual([undefined, '/homes/talk.db'])
  })

  it('once its process is gone its words stay theirs until then, after a start too; a script\'s stay untold', async () => {
    world.ask = async (one) => ({ told: { folder: 'garden', ...(one.hasTerminal && { store: '/homes/talk.db' }) } })
    listed = [pi(1), pi(2)]
    world.before.set(2, null)
    let list = await begun()
    const seen = Date.now()
    await soon(MINUTE)
    listed = [1, 2].map((n) => pi(n, { resting: true, callerPid: undefined }))
    list.changed()
    await soon()
    const theirs = { store: '/homes/talk.db', from: from(1), until: expect.any(String), hasTerminal: false }
    const { until } = of(1)!
    expect(of(1)).toMatchObject(theirs)
    expect(Date.parse(until!)).toBeLessThanOrEqual(seen)
    expect(of(2)!.store).toBeUndefined()
    for (let n = 0; n < 2; n++) {
      await list.close()
      await soon(MINUTE)
      list = await begun()
      expect(of(1)).toMatchObject({ ...theirs, until })
      expect(of(2)!.store).toBeUndefined()
    }
    // A script goes on with it, and is gone again: nothing of it is known to be theirs any more.
    processes = [...processes!, runs(3, 'pi')]
    world.before.set(3, null)
    listed = [pi(1, { callerPid: 3 })]
    list.changed()
    await soon()
    expect(of(1)!.store).toBeUndefined()
    listed = [pi(1, { resting: true, callerPid: undefined })]
    list.changed()
    await soon()
    expect(of(1)!.store).toBeUndefined()
  })

  it('first seen as we run, in a process of before: its words from the look before on', async () => {
    world.ask = async () => ({ told: { folder: 'garden', store: '/homes/talk.db' } })
    const list = await begun()
    await soon(MINUTE)
    list.scanned()
    await soon()
    const looked = Date.now()
    await soon(MINUTE)
    listed = [pi(1), pi(2)]
    list.changed()
    await soon()
    expect(of(1)!.from).toBe(from(1))
    expect(Date.parse(of(2)!.from!)).toBeGreaterThanOrEqual(looked - LATE - 1_000)
  })

  it('where they can leave it, its words until they were last seen there', async () => {
    world.ask = async (one) => ({ told: { folder: 'garden', ...(one.hasTerminal && { store: '/homes/talk.db' }) } })
    world.before.set(1, { from: 0, came: STARTED, canLeave: true, isInFront: true })
    listed = [pi(1, { state: 'working' })]
    const list = await begun(), there = Date.now()
    await soon(20_000)
    // Still at work, and over, before the next scan.
    listed = [pi(1, { state: 'working', lastActivityAt: Date.now() })]
    world.before.set(1, null)
    list.changed()
    await soon(20_000)
    listed = [pi(1, { resting: true, callerPid: undefined })]
    list.changed()
    await soon()
    expect(of(1)!.store).toBe('/homes/talk.db')
    expect(Date.parse(of(1)!.until!)).toBeLessThanOrEqual(there)
  })

  it('at rest and off the list of the newest: with their words it stays, without it goes', async () => {
    world.ask = async (one) => ({ told: { folder: 'garden', ...(one.hasTerminal && { store: '/homes/talk.db' }) } })
    listed = [pi(1), pi(2, { resting: true, callerPid: undefined })]
    const list = await begun()
    listed = [1, 2].map((n) => pi(n, { resting: true, callerPid: undefined }))
    list.changed()
    await soon()
    listed = []
    list.changed()
    await soon()
    expect(rows().map(({ conversation, store }) => [conversation, store])).toEqual([['talk-1', '/homes/talk.db']])
  })

  it('at rest until a process has it: its words from when it was last written to', async () => {
    // One that rested for a day is not listed.
    vi.setSystemTime(STARTED + DAY / 2)
    world.ask = async () => ({ told: { folder: 'garden', store: '/homes/talk.db' } })
    const last = STARTED - MINUTE
    listed = [pi(1, { resting: true, callerPid: undefined, lastActivityAt: last })]
    const list = await begun()
    listed = [pi(1)]
    list.changed()
    await soon()
    expect(of(1)).toMatchObject({ store: '/homes/talk.db', from: from(1) })
  })

  it('one whose process no longer has it has its words again with one that has it', async () => {
    world.ask = async () => ({ told: { folder: 'garden', store: '/homes/talk.db' } })
    const list = await begun(), stands = async (over: Partial<HostAgent>): Promise<unknown> => {
      listed = [pi(1, over)]
      list.changed()
      await soon()
      return [of(1)!.state, of(1)!.hasTerminal, of(1)!.store]
    }
    expect(await stands({})).toEqual(['idle', true, '/homes/talk.db'])
    expect(await stands({ resting: true, callerPid: undefined })).toEqual(['idle', false, '/homes/talk.db'])
    expect(await stands({})).toEqual(['idle', true, '/homes/talk.db'])
  })

  it('once it is a person\'s it stays so, with an editor of its own at the screen too, and is not looked at again', async () => {
    const list = await begun()
    expect(shown()).toEqual({ ...WORDS, from: from(1) })
    world.screens.clear(); world.looked.length = 0
    listed[0].state = 'working'
    list.scanned()
    await soon()
    expect(shown()).toEqual({ ...WORDS, from: from(1) })
    expect(world.looked).toEqual([])
  })

  it('not yet: looked at again as a turn starts and at the next scan, and on no clock of its own', async () => {
    world.screens.clear()
    const list = await begun(), { length } = world.looked
    for (let i = 0; i < 20; i++) { listed[0].lastActivityAt = Date.now(); list.changed(); await soon(MINUTE) }
    expect(world.looked).toHaveLength(length)
    world.screens.add(1)
    listed[0].state = 'working'
    list.changed()
    await soon()
    expect(shown()).toEqual({ ...WORDS, from: from(1) })
    const began = Date.now()
    processes = [SHELL, runs(1, 'pi'), runs(2, 'pi', { started: began })]
    listed = [listed[0], pi(2)]
    world.screens.delete(2)
    list.changed()
    await soon()
    expect(of(2)!.hasTerminal).toBe(false)
    world.screens.add(2)
    list.scanned()
    await soon()
    expect(shown(2)).toEqual({ ...WORDS, from: new Date(began).toISOString() })
  })

  describe('in a multiplexer', () => {
    const shows = (from: number, isInFront = true, came = from): Before => ({ from, came, canLeave: true, isInFront })
    const times = (n = 1): unknown => { const one = of(n); return one && { path: one.path, from: one.from, until: one.until } }
    const scan = async (list: OutsideList): Promise<void> => { list.scanned(); await soon() }

    it('nobody there: its state alone, and from when a person comes its words', async () => {
      world.before.set(1, null)
      const list = await begun()
      expect(shown()).toEqual({ ...ALONE, from: expect.any(String) })
      await soon(2 * MINUTE)
      const came = Date.now() - 1_000
      world.before.set(1, shows(came))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: iso(came), until: undefined })
    })

    it('a window that was behind counts from when it was last seen so, not from when they came to the others', async () => {
      const came = STARTED + 5_000
      world.before.set(1, shows(came, false))
      const list = await begun(), behind = Date.now()
      expect(shown()).toMatchObject(ALONE)
      await soon(MINUTE)
      world.before.set(1, shows(came))
      await scan(list)
      expect(times()).toMatchObject({ path: WORDS.path })
      expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(behind - 1_000)
    })

    it('they left it to run: what it says is still told of, and until when what is typed was theirs', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      const { from: first } = of(1)!
      expect(times()).toEqual({ path: WORDS.path, from: first, until: undefined })
      await soon(MINUTE)
      await scan(list)
      const seen = Date.now()
      await soon(30_000)
      world.before.set(1, null)
      await scan(list)
      // By when they were last seen there: a script may have typed ever since.
      const { until } = of(1)!
      expect(times()).toEqual({ path: WORDS.path, from: first, until: expect.any(String) })
      expect(Date.parse(until!)).toBeGreaterThanOrEqual(seen - LATE)
      expect(Date.parse(until!)).toBeLessThanOrEqual(seen)
      await soon(MINUTE)
      // Not known, once: as it was.
      world.before.set(1, undefined)
      await scan(list)
      expect(of(1)!.until).toBe(until)
      expect(of(1)!.awaySince).toBeUndefined()
      const again = Date.now()
      world.before.set(1, shows(again))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: iso(again), until: undefined })
      // Since when they were away stays there, after a start too.
      expect(of(1)!.awaySince).toBe(until)
      await list.close()
      await begun()
      expect(of(1)).toMatchObject({ from: iso(again), awaySince: until })
    })

    it('Harness takes it: until when they were last seen there is told once more, and then it is gone', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun(), seen = Date.now(), { from: began } = of(1)!
      await soon(30_000)
      own = [{ engine: 'pi', sessionId: 'talk-1' }]
      list.changed()
      await soon(1_000)
      const [last] = rows()
      expect(last).toMatchObject({ conversation: 'talk-1', state: 'stopped', hasTerminal: false, from: began })
      expect(Date.parse(last.until!)).toBeLessThanOrEqual(seen)
      // However often the list is told meanwhile.
      list.changed()
      await soon(1_000)
      expect(rows()).toEqual([last])
      await soon(5_000)
      expect(rows()).toEqual([])
    })

    it('Harness takes it and lets go again at once: it is there once', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      own = [{ engine: 'pi', sessionId: 'talk-1' }]
      list.changed()
      await soon()
      own = []
      list.changed()
      await soon()
      expect(rows()).toHaveLength(1)
      expect(of(1)!.state).toBe('idle')
      await soon(6_000)
      expect(of(1)!.state).toBe('idle')
    })

    it('after a start: words told of before stay theirs until they left, and what was typed since is not', async () => {
      world.before.set(1, shows(STARTED))
      const before = await begun()
      await soon(MINUTE)
      world.before.set(1, null)
      await scan(before)
      const { from: first, until } = of(1)!
      await before.close()
      await soon(MINUTE)
      await begun()
      expect(times()).toEqual({ path: WORDS.path, from: first, until })
      const back = Date.now()
      world.before.set(1, shows(back))
      await scan(lists.at(-1)!)
      expect(times()).toEqual({ path: WORDS.path, from: iso(back), until: undefined })
      expect(until! < iso(back)).toBe(true)
    })

    it('they left and came back between two looks: a script may have typed meanwhile', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun(), seen = Date.now()
      await soon(MINUTE)
      const back = Date.now() - 1_000
      world.before.set(1, shows(back))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: iso(back), until: undefined })
      expect(Date.parse(of(1)!.awaySince!)).toBeLessThanOrEqual(seen)
      expect(Date.parse(of(1)!.awaySince!)).toBeGreaterThanOrEqual(seen - LATE)
    })

    it('another of their terminals shows it too: nobody left, and what they typed is theirs', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun(), { from: first } = of(1)!
      await soon(MINUTE)
      world.before.set(1, shows(Date.now(), true, STARTED))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: first, until: undefined })
    })

    it('at another window of theirs: a script may type into this one, until they are back at it', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun(), { from: first } = of(1)!
      const seen = Date.now()
      await soon(MINUTE)
      world.before.set(1, shows(STARTED, false))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: first, until: expect.any(String) })
      expect(Date.parse(of(1)!.until!)).toBeLessThanOrEqual(seen)
      const behind = Date.now()
      await soon(MINUTE)
      world.before.set(1, shows(STARTED))
      await scan(list)
      expect(times()).toEqual({ path: WORDS.path, from: expect.any(String), until: undefined })
      expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(behind - LATE)
      expect(Date.parse(of(1)!.from!)).toBeLessThanOrEqual(behind)
    })

    it('first seen in front as we begin: what was typed before may be a script\'s, as it may have been behind', async () => {
      world.before.set(1, shows(STARTED))
      const typed = Date.now()
      await soon(MINUTE)
      const list = await begun()
      expect(times()).toMatchObject({ path: WORDS.path, until: undefined })
      expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed)
      const { from: first } = of(1)!
      await soon(MINUTE)
      await scan(list)
      expect(of(1)!.from).toBe(first)
    })

    it('and so after a start, of one that stood as a script\'s', async () => {
      world.before.set(1, null)
      const list = await begun()
      await soon(MINUTE)
      const typed = Date.now()
      await soon(MINUTE)
      await list.close()
      world.before.set(1, shows(STARTED))
      await begun()
      expect(times()).toMatchObject({ path: WORDS.path })
      expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed)
    })

    it('one that began since we run: all of its words, before it was looked at too', async () => {
      const list = await begun()
      await soon(MINUTE)
      const began = Date.now()
      processes = [SHELL, runs(1, 'pi'), runs(2, 'pi', { started: began })]
      world.before.set(2, shows(began - MINUTE))
      listed = [listed[0], pi(2)]
      list.changed()
      await soon()
      expect(times(2)).toEqual({ path: WORDS.path, from: iso(began), until: undefined })
    })

    it('a look that takes long: the prompt it was begun for is theirs', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      vi.setSystemTime(Date.now() + 60 * MINUTE)
      const typed = Date.now()
      world.slow = 5_000
      listed = [pi(1, { state: 'working', lastActivityAt: typed })]
      list.changed()
      await soon(10_000)
      world.slow = 0
      expect(Date.parse(of(1)!.from!)).toBeLessThanOrEqual(typed)
      expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed - MINUTE)
    })

    it('the clock set back: until no later than now', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      world.before.set(1, null)
      await scan(list)
      expect(of(1)!.until).toBeDefined()
      vi.setSystemTime(Date.now() - 60 * MINUTE)
      await scan(list)
      expect(Date.parse(of(1)!.until!)).toBeLessThanOrEqual(Date.now())
    })

    it('the first prompt after the computer slept is theirs', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      vi.setSystemTime(Date.now() + 60 * MINUTE)
      const typed = Date.now()
      listed = [pi(1, { state: 'working', lastActivityAt: typed })]
      list.changed()
      await soon()
      expect(times()).toMatchObject({ path: WORDS.path, until: undefined })
      expect(Date.parse(of(1)!.from!)).toBeLessThanOrEqual(typed)
      expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed - MINUTE)
    })

    describe('after a start, in the process that a person had', () => {
      /** Told of, and closed. */
      let first: string | undefined
      async function stopped(): Promise<void> {
        world.before.set(1, shows(STARTED))
        const before = await begun()
        first = of(1)!.from
        await before.close()
        await soon(MINUTE)
      }

      it('its words are theirs as before, and where nothing answers yet; in a window that is behind by now until it was last told of', async () => {
        await stopped()
        for (const said of [undefined, shows(STARTED), shows(STARTED, false)]) {
          world.before.set(1, said)
          const list = await begun()
          expect(times()).toEqual({ path: WORDS.path, from: first, until: said?.isInFront === false ? expect.any(String) : undefined })
          expect(of(1)!.hasTerminal).toBe(true)
          await list.close()
        }
      })

      it('no list of processes at first: its state alone, and its words once there is one', async () => {
        await stopped()
        const all = processes
        processes = null
        world.isPsDown = true
        const list = await begun()
        expect(shown()).toMatchObject(ALONE)
        processes = all
        world.isPsDown = false
        await scan(list)
        expect(times()).toEqual({ path: WORDS.path, from: first, until: undefined })
      })

      it('they left meanwhile: theirs until it was last told of, and no later', async () => {
        await stopped()
        world.before.set(1, null)
        await begun()
        expect(times()).toEqual({ path: WORDS.path, from: first, until: expect.any(String) })
        expect(Date.parse(of(1)!.until!)).toBeLessThan(Date.now() - MINUTE / 2)
      })

      it('started twice before a scan: theirs until it was known, and not until the first start', async () => {
        await stopped()
        const first = open()
        await soon(MINUTE)
        await first.close()
        // The disk's clock is not this one's.
        utimesSync(join(folder, OUTSIDE_FILE), new Date(), new Date())
        await soon(MINUTE)
        world.before.set(1, null)
        await begun()
        expect(Date.parse(of(1)!.until!)).toBeLessThan(Date.now() - 2 * MINUTE)
      })

      it('away as we stopped, and back at it since: theirs from now on, as nobody saw who typed until they came', async () => {
        world.before.set(1, shows(STARTED))
        const first = await begun()
        await soon(MINUTE)
        world.before.set(1, shows(STARTED, false))
        await scan(first)
        expect(of(1)!.until).toBeDefined()
        await first.close()
        await soon(MINUTE)
        const typed = Date.now()
        await soon(MINUTE)
        world.before.set(1, shows(STARTED))
        await begun()
        expect(times()).toMatchObject({ path: WORDS.path, until: undefined })
        expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed)
      })

      it('nobody looked for long, and they can leave it: theirs from now on', async () => {
        await stopped()
        await soon(10 * MINUTE)
        const typed = Date.now()
        await soon(MINUTE)
        await begun()
        expect(times()).toMatchObject({ path: WORDS.path, until: undefined })
        expect(Date.parse(of(1)!.from!)).toBeGreaterThan(typed)
      })

      it('a script had it first and went before anybody looked: not as before', async () => {
        await stopped()
        let release = (): void => {}
        world.ask = async () => { await new Promise<void>((done) => { release = done }); return { told: { folder: 'garden' } } }
        processes = null
        listed = [pi(1, { callerPid: 3 })]
        const began = Date.now(), list = await begun()
        await soon(1_000)
        world.ask = async () => ({ told: { folder: 'garden', path: WORDS.path } })
        processes = [SHELL, runs(1, 'pi')]
        listed = [pi(1, { lastActivityAt: Date.now() })]
        list.changed()
        release()
        await scan(list)
        expect(shown()).toMatchObject({ path: WORDS.path })
        expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(began)
      })

      it('another one that ran by then has it now: from when we stopped, not from its start', async () => {
        await stopped()
        const seen = Date.now() - MINUTE
        world.before.set(2, { ...shows(STARTED), canLeave: false })
        listed = [pi(1, { callerPid: 2, lastActivityAt: STARTED })]
        await begun()
        expect(times()).toMatchObject({ path: WORDS.path })
        expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(seen - 1_000)
      })

      it('nothing changed for long before we stopped: it was known until then', async () => {
        world.before.set(1, shows(STARTED))
        const first = await begun()
        const told = of(1)!.from
        for (let n = 0; n < 10; n++) { await soon(MINUTE); await scan(first) }
        await first.close()
        await soon(1_000)
        await begun()
        expect(times()).toEqual({ path: WORDS.path, from: told, until: undefined })
      })

      it('they came again meanwhile: theirs from then on', async () => {
        await stopped()
        const back = Date.now() - 1_000
        world.before.set(1, shows(back))
        await begun()
        expect(times()).toEqual({ path: WORDS.path, from: iso(back), until: undefined })
      })

      it('another process on the same number is nobody\'s until somebody is seen there', async () => {
        await stopped()
        processes = [SHELL, runs(1, 'pi', { generation: 'ps:new' })]
        world.before.set(1, null)
        await begun()
        expect(shown()).toMatchObject(ALONE)
        expect(Date.parse(of(1)!.awaySince!)).toBeLessThan(Date.now() - MINUTE / 2)
      })

      it('since when they were away is not told while it isn\'t known whether it is that one', async () => {
        world.before.set(1, shows(STARTED))
        const first = await begun()
        await soon(MINUTE)
        world.before.set(1, shows(Date.now()))
        await scan(first)
        const { from: back, awaySince } = of(1)!
        expect(awaySince).toBeDefined()
        await first.close()
        const all = processes
        processes = null
        world.isPsDown = true
        const list = await begun()
        expect(of(1)!.awaySince).toBeUndefined()
        processes = all
        world.isPsDown = false
        await scan(list)
        expect(of(1)).toMatchObject({ from: back, awaySince })
      })
    })

    it('a turn that begins with nobody there was not begun by them, and one that they began and left at once was', async () => {
      world.before.set(1, shows(STARTED))
      const list = await begun()
      await soon(MINUTE)
      const turn = async (): Promise<void> => { listed[0].state = 'working'; list.changed(); await soon(); listed[0].state = 'idle'; list.changed(); await soon() }
      const typed = Date.now()
      await turn()
      world.before.set(1, null)
      await scan(list)
      expect(Date.parse(of(1)!.until!)).toBeGreaterThanOrEqual(typed)
      world.before.set(1, shows(Date.now()))
      await scan(list)
      await soon(MINUTE)
      world.before.set(1, null)
      const scripts = Date.now()
      await turn()
      expect(Date.parse(of(1)!.until!)).toBeLessThan(scripts)
    })
  })

  it('with no terminal, as in the desktop app: no time from which its words are the person\'s, in a second process of it too', async () => {
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/talk.jsonl' }, isInApp: true } }
    processes = [SHELL, APP, inApp(1), inApp(2), runs(3, 'claude')]
    listed = [{ ...agent(1) }]
    const list = await begun()
    listed = [{ ...agent(1, { callerPid: 2 }) }]
    list.changed()
    await soon()
    expect(of(1)).toMatchObject({ path: '/homes/talk.jsonl' })
    expect(of(1)!.from).toBeUndefined()
    // In a terminal that somebody has, and in the app again: what was typed there is of its time alone.
    listed = [{ ...agent(1, { callerPid: 3 }) }]
    list.changed()
    await soon()
    expect(of(1)!.from).toBeDefined()
    listed = [{ ...agent(1, { callerPid: 1 }) }]
    list.changed()
    await soon()
    expect(of(1)!.from).toBeDefined()
  })

  /** Codex runs them all in one process, which lives on as a window of it goes. Measured with 0.180.0 (2027-01-01): it lets go of a
   *  conversation a minute after the last window that shows it, and has it at once as one is opened with it again, with no word typed. */
  describe('the window of a Codex is closed, and the process that runs it lives on', () => {
    const DAEMON = 50, ids = [1, 2, 3].map((n) => observedAgentId('codex', `talk-${n}`)), its = (n: number): string => ids[n - 1]
    const codex = (n: number, over: Partial<HostAgent> = {}): HostAgent => agent(n, { engine: 'codex', callerPid: DAEMON, ...over })
    const states = (): Array<OutsideRow['state'] | undefined> => ids.slice(0, listed.length).map((id) => rows().find((one) => one.id === id)?.state)
    const look = async (list: OutsideList): Promise<void> => { list.changed(); await soon() }
    /** They write to it: its turn, and what is running in its folder then. */
    const writes = async (list: OutsideList, n: number, windows: number[]): Promise<void> => {
      const set = (state: HostAgent['state']): void => { listed = [...listed.filter(({ sessionId }) => sessionId !== `talk-${n}`), codex(n, { state })].sort((a, b) => (a.id < b.id ? -1 : 1)) }
      set('working')
      world.served.set(its(n), windows)
      await look(list)
      set('idle')
      await look(list)
    }
    const closes = (window: number): void => { world.gone.add(window) }
    const scan = async (list: OutsideList, ...open: number[]): Promise<void> => { await soon(MINUTE); list.scanned(new Set(open.map((n) => `talk-${n}`))); await soon() }
    beforeEach(() => {
      world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/rollout.jsonl' } } }
      processes = [SHELL, runs(DAEMON, 'codex app-server --listen unix:///made --managed-daemon', { ppid: 1, tty: null }), ...[1, 2, 3].map((n) => runs(n, 'codex'))]
    })

    it('it is over with it, at the next look, and a new one in that folder is another', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      expect(states()).toEqual(['idle'])
      closes(1)
      await look(list)
      expect(states()).toEqual(['stopped'])
      // As its next look at who runs there has it (observed.ts), the new window stands beside it, with no word in it yet.
      world.served.set(its(1), [2])
      await look(list)
      expect(states()).toEqual(['stopped'])
      await writes(list, 2, [2])
      expect(states()).toEqual(['stopped', 'idle'])
      await scan(list, 2)
      await scan(list, 2)
      expect(states()).toEqual(['stopped', 'idle'])
    })

    it('closed in the middle of its turn: over too, whatever its process still does', async () => {
      const list = await begun()
      listed = [codex(1, { state: 'working' })]
      world.served.set(its(1), [1])
      await look(list)
      closes(1)
      await look(list)
      expect(states()).toEqual(['stopped'])
    })

    it('two side by side: the one whose window goes, and not the other', async () => {
      for (const [gone, left] of [[1, ['stopped', 'idle']], [2, ['idle', 'stopped']]] as const) {
        world.gone.clear(); world.served.clear(); listed = []
        const list = await begun()
        await writes(list, 1, [1])
        await writes(list, 2, [1, 2])
        closes(gone)
        await look(list)
        expect(states()).toEqual(left)
        await list.close()
        rmSync(join(folder, 'outside.json'), { force: true })
      }
    })

    it('another is begun in the same window: the one before is over', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      await writes(list, 2, [1])
      expect(states()).toEqual(['stopped', 'idle'])
      // And back to the first one there.
      await writes(list, 1, [1])
      expect(states()).toEqual(['idle', 'stopped'])
    })

    it('which of two windows had it is not known: the one they wrote to last, until its process lets go of one', async () => {
      const list = await begun()
      await writes(list, 1, [1, 2])
      await writes(list, 2, [1, 2])
      await scan(list, 1, 2)
      expect(states()).toEqual(['idle', 'idle'])
      closes(2)
      await look(list)
      expect(states()).toEqual(['stopped', 'idle'])
      // It was the other one.
      await scan(list, 1)
      await scan(list, 1)
      expect(states()).toEqual(['idle', 'stopped'])
      await scan(list, 1)
      expect(states()).toEqual(['idle', 'stopped'])
    })

    it('a third is begun in one of two windows: the one that they wrote to longest ago is over', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      await writes(list, 2, [1, 2])
      await soon(MINUTE)
      await writes(list, 1, [1])
      await writes(list, 3, [1, 2])
      expect(states()).toEqual(['idle', 'stopped', 'idle'])
    })

    it('one whose windows are not known goes by that alone, and only where its file was seen to be held', async () => {
      const list = await begun()
      await writes(list, 1, [])
      await writes(list, 2, [])
      for (let n = 0; n < 3; n++) await scan(list, 2)
      expect(states()).toEqual(['idle', 'idle'])
      for (let n = 0; n < 2; n++) await scan(list)
      expect(states()).toEqual(['idle', 'stopped'])
    })

    it('opened again: there with their next word, and with none once its process has it again', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      closes(1)
      await look(list)
      await writes(list, 1, [2])
      expect(states()).toEqual(['idle'])
      closes(2)
      await scan(list)
      expect(states()).toEqual(['stopped'])
      world.served.set(its(1), [3])
      await scan(list, 1)
      expect(states()).toEqual(['idle'])
    })

    it('opened again at once, with no word: its process never let go of it, and it is there after two looks', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      closes(1)
      await look(list)
      world.served.set(its(1), [])
      await scan(list, 1)
      expect(states()).toEqual(['stopped'])
      await scan(list, 1)
      expect(states()).toEqual(['idle'])
    })

    it('it is told of for a day, as any that ended, and not anew after that', async () => {
      const list = await begun()
      await writes(list, 1, [1])
      closes(1)
      await look(list)
      await soon(DAY + MINUTE)
      await look(list)
      await look(list)
      expect(states()).toEqual([undefined])
    })
  })

  describe('a Codex that its daemon runs, which has no terminal', () => {
    const DAEMON = 50, LATE = 2_000, id = observedAgentId('codex', 'talk-1'), there: Before = { from: 0, came: 0, canLeave: false, isInFront: true }
    const codex = (over: Partial<HostAgent> = {}): HostAgent => agent(1, { engine: 'codex', callerPid: DAEMON, ...over })
    const told = (): OutsideRow | undefined => rows().find((one) => one.id === id)
    const scan = async (list: OutsideList): Promise<void> => { list.scanned(); await soon() }
    beforeEach(() => {
      world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/rollout.jsonl' } } }
      processes = [SHELL, runs(DAEMON, 'codex app-server --listen unix:///made --managed-daemon', { ppid: 1, tty: null }), runs(1, 'codex'), runs(2, 'codex'), runs(3, 'codex')]
      listed = [codex()]
    })

    it('its state alone while the one that shows it isn\'t known, or is before nobody', async () => {
      world.served.set(id, [])
      const list = await begun()
      expect(told()).toMatchObject({ state: 'idle', hasTerminal: false })
      expect(told()!.path).toBeUndefined()
      world.served.set(id, [1])
      world.before.set(1, null)
      await scan(list)
      expect(told()).toMatchObject({ hasTerminal: false })
      expect(told()!.path).toBeUndefined()
    })

    it('which one shows it is told a moment later: its first prompt is theirs', async () => {
      world.served.set(id, [])
      const typed = Date.now() - 30
      listed = [codex({ state: 'working', lastActivityAt: Date.now() })]
      const list = await begun()
      world.served.set(id, [1])
      list.changed()
      await soon()
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(Date.parse(told()!.from!)).toBeLessThanOrEqual(typed)
      expect(Date.parse(told()!.from!)).toBeGreaterThanOrEqual(typed - 2 * LATE)
    })

    it('which one shows it is told long after: what was typed until then is nobody\'s', async () => {
      world.served.set(id, [])
      const list = await begun()
      await soon(10 * MINUTE)
      const typed = Date.now()
      listed = [codex({ lastActivityAt: typed })]
      list.changed()
      await soon(MINUTE)
      listed = [codex({ lastActivityAt: Date.now() })]
      world.served.set(id, [1])
      list.changed()
      await soon()
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(Date.parse(told()!.from!)).toBeGreaterThanOrEqual(typed)
    })

    it('one of a terminal of its own is closed, and is listed at rest: its words until then', async () => {
      listed = [codex({ callerPid: 1 })]
      const list = await begun(), seen = Date.now()
      await soon(MINUTE)
      world.gone.add(1)
      processes = [SHELL]
      listed = [codex({ resting: true, callerPid: undefined })]
      for (let n = 0; n < 5; n++) { await soon(MINUTE); await scan(list) }
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(1), until: expect.any(String) })
      expect(Date.parse(told()!.until!)).toBeLessThanOrEqual(seen + 1_000)
    })

    it('begun in an app, and a script goes on with it for long: what is typed counts from when the app has it again', async () => {
      world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/rollout.jsonl' }, isInApp: true } }
      world.served.set(id, [])
      const list = await begun()
      await soon(MINUTE)
      const typed = Date.now()
      listed = [codex({ lastActivityAt: typed })]
      await scan(list)
      world.served.delete(id)
      listed = [codex({ callerPid: 60, lastActivityAt: typed })]
      processes = [...processes!, APP, runs(60, 'codex app-server', { ppid: 80, tty: null })]
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(Date.parse(told()!.from!)).toBeGreaterThanOrEqual(typed)
    })

    it('after a start, one of several is the one of before: they are judged anew', async () => {
      world.served.set(id, [1])
      const list = await begun()
      await list.close()
      world.served.set(id, [1, 2])
      world.before.set(2, null)
      await begun()
      expect(told()!.path).toBeUndefined()
    })

    it('one of several, before nobody, is gone: what is typed is theirs from then on alone', async () => {
      world.served.set(id, [1, 2])
      world.before.set(2, null)
      const list = await begun(), seen = Date.now()
      await soon(MINUTE)
      world.served.set(id, [1])
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(Date.parse(told()!.from!)).toBeGreaterThan(seen)
    })

    it('after a start with none of them there: its words of before, until it was last told of', async () => {
      world.served.set(id, [1])
      const list = await begun()
      await list.close()
      await soon(MINUTE)
      world.served.set(id, [])
      const next = await begun()
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(1), until: expect.any(String) })
      // It is only not known yet, and that one has it still.
      world.served.set(id, [1])
      await scan(next)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(1) })
      expect(told()!.until).toBeUndefined()
    })

    it('begun in an app: its state alone too, as an app has a server of its own; its words once that is the one', async () => {
      world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/rollout.jsonl' }, isInApp: true } }
      world.served.set(id, [])
      const list = await begun()
      expect(told()!.path).toBeUndefined()
      world.served.delete(id)
      listed = [codex({ callerPid: 60 })]
      processes = [...processes!, APP, runs(60, 'codex app-server', { ppid: 80, tty: null })]
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(told()!.from).toBeUndefined()
    })

    it('its words, from when that one started, where a person has it before them', async () => {
      world.served.set(id, [1])
      await begun()
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', hasTerminal: true, from: from(1) })
    })

    it('one of several shows it: its words where a person has them all before them, from when the last of them started', async () => {
      world.served.set(id, [1, 2])
      await begun()
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(2) })
    })

    it.each<[string, Before | null | undefined]>([['before nobody', null], ['not known', undefined], ['behind another window', { ...there, canLeave: true, isInFront: false }]])(
      'one of several is %s: its state alone', async (_, before) => {
        world.served.set(id, [1, 2])
        world.before.set(2, before)
        await begun()
        expect(told()).toBeDefined()
        expect(told()!.path).toBeUndefined()
      })

    it('a script\'s run beside it in that folder is not it, and no word is told while it can\'t be told apart', async () => {
      world.served.set(id, [1, 2])
      const all = processes!
      processes = [...all.map((row) => row.pid === 2 ? { ...row, ppid: 9 } : row), runs(9, 'claude')]
      const list = await begun(), seen = Date.now()
      expect(told()!.path).toBeUndefined()
      await soon(MINUTE)
      world.served.set(id, [1])
      processes = all
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl' })
      expect(Date.parse(told()!.from!)).toBeGreaterThan(seen)
    })

    it('one of several goes: it is theirs as before; another one comes: it is asked anew', async () => {
      world.served.set(id, [1, 2])
      const list = await begun()
      world.served.set(id, [2])
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(2) })
      world.before.set(3, null)
      world.served.set(id, [3])
      await scan(list)
      expect(told()!.path).toBeUndefined()
    })

    it('that one goes and none comes, and it works on: what was said stays theirs, and what is typed from then on is not', async () => {
      world.served.set(id, [1])
      const list = await begun(), seen = Date.now()
      await soon(MINUTE)
      listed = [codex({ state: 'working', lastActivityAt: Date.now() })]
      world.gone.add(1)
      world.served.set(id, [])
      await scan(list)
      expect(told()).toMatchObject({ path: '/homes/rollout.jsonl', from: from(1), until: expect.any(String), hasTerminal: false })
      expect(Date.parse(told()!.until!)).toBeLessThanOrEqual(seen)
    })
  })

  it('in no terminal: its words only where it was begun in an app or an editor', async () => {
    processes = [APP, inApp(1), inApp(2)]
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/talk.jsonl' }, ...(one.session === 'talk-1' && { isInApp: true as const }) } }
    listed = [agent(1), agent(2), agent(3, { callerPid: undefined })]
    await begun()
    expect([1, 2, 3].map((n) => row(n)!.path)).toEqual(['/homes/talk.jsonl', undefined, undefined])
  })

  it.runIf(process.platform === 'darwin')('begun in an app, and a script has it in a terminal that isn\'t told: its state alone', async () => {
    processes = [SHELL, APP, runs(1, 'claude', { tty: null }), inApp(2)]
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/talk.jsonl' }, isInApp: true } }
    listed = [agent(1), agent(2), agent(6)]
    await begun()
    expect([1, 2, 6].map((n) => row(n)!.path)).toEqual([undefined, '/homes/talk.jsonl', undefined])
  })

  it.runIf(process.platform === 'darwin')('begun in an app, and a script in no terminal goes on with it: what is typed counts from when the app has it again', async () => {
    processes = [SHELL, APP, inApp(1), runs(5, 'claude', { tty: null }), inApp(6)]
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/talk.jsonl' }, isInApp: true } }
    listed = [agent(1)]
    const list = await begun()
    expect(row(1)).toMatchObject({ path: '/homes/talk.jsonl' })
    expect(row(1)!.from).toBeUndefined()
    await soon(MINUTE)
    listed = [agent(1, { callerPid: 5, lastActivityAt: Date.now() })]
    list.scanned(); await soon()
    await soon(MINUTE)
    expect(row(1)!.path).toBeUndefined()
    const typed = Date.now()
    listed = [agent(1, { callerPid: 5, lastActivityAt: typed })]
    list.scanned(); await soon()
    await soon(MINUTE)
    listed = [agent(1, { callerPid: 6, lastActivityAt: typed })]
    list.scanned(); await soon()
    await soon(MINUTE)
    expect(row(1)).toMatchObject({ path: '/homes/talk.jsonl' })
    expect(Date.parse(row(1)!.from!)).toBeGreaterThanOrEqual(typed)
  })

  it('a terminal that nothing here knows is counted in the log, once, and named nowhere', async () => {
    world.unknown.push(77, 77, 78)
    const list = await begun()
    list.scanned()
    await soon()
    expect(logged).toEqual(['[device] outside list · terminal not known · 1', '[device] outside list · terminal not known · 2'])
  })

  it('an engine that marks a script\'s run too: in a terminal that nobody has, its state alone; with none, as an app\'s', async () => {
    const claude = (n: number, over: Partial<HostAgent> = {}): HostAgent => ({ ...agent(n), ...over })
    world.ask = async (one) => { asked.push(one); return { told: { folder: 'garden', path: '/homes/talk.jsonl' }, isInApp: true } }
    processes = [SHELL, runs(1, 'claude'), APP, runs(2, 'claude'), inApp(3), runs(4, 'claude', { ppid: 41 }), runs(41, 'codex')]
    world.before.set(1, null)
    // Its screen is not asked about, whatever of its own it has there.
    world.screens.clear(); world.looked.length = 0
    listed = [claude(1), claude(2), claude(3), claude(4), claude(5, { callerPid: undefined })]
    const list = await begun()
    expect(world.looked).toEqual([])
    expect([1, 2, 3, 4, 5].map((n) => [of(n)!.hasTerminal, of(n)!.path !== undefined])).toEqual([[false, false], [true, true], [false, true], [false, false], [false, true]])
    expect([of(2)!.from, of(3)!.from]).toEqual([from(2), undefined])
    // Over before anybody could look, or since.
    world.gone.add(1).add(6)
    listed = [...listed, claude(6)]
    await soon(10_000)
    list.changed()
    await soon()
    expect([1, 6].map((n) => of(n)?.path)).toEqual([undefined, undefined])
  })

  it('one that begins after a scan and is over before the next has its words', async () => {
    processes = [SHELL, runs(1, 'pi')]
    const list = await begun()
    await soon(10_000)
    const began = Date.now()
    running = [SHELL, runs(1, 'pi'), runs(2, 'pi', { started: began })]
    world.ttys.set(2, '/dev/ttys002')
    listed.push(pi(2))
    list.changed()
    await soon()
    expect(shown(2)).toEqual({ ...WORDS, from: new Date(began).toISOString() })
    world.gone.add(2)
    listed = [listed[0]]
    list.changed()
    await soon()
    expect(of(2)).toMatchObject({ state: 'stopped', path: WORDS.path })
    expect(reads).toBe(1)
  })

  it('one that the last scan saw as the shell it was too', async () => {
    processes = [SHELL, runs(1, '-zsh')]
    const list = await begun()
    expect(shown()).toMatchObject(ALONE)
    running = [SHELL, runs(1, 'pi')]
    listed[0].state = 'working'
    await soon(10_000)
    list.changed()
    await soon()
    expect(shown()).toEqual({ ...WORDS, from: from(1) })
  })

  it('the list of processes is read for those at most once in five seconds, a scan\'s own read counted, and for nobody else', async () => {
    const list = await begun()
    listed.push(...[3, 4, 5].map((n) => pi(n)), agent(6), pi(7), pi(8))
    for (const n of [3, 4, 5, 6, 8]) world.ttys.set(n, `/dev/ttys00${n}`)
    for (const n of [3, 4, 5]) world.screens.add(n)
    // The seventh has no terminal, and the eighth is no Pi anywhere.
    world.ttys.set(7, null)
    running = [SHELL, runs(1, 'pi'), ...[3, 4, 5].map((n) => runs(n, 'pi')), runs(8, 'vim')]
    list.changed()
    await soon(1_000)
    expect(reads).toBe(0)
    await soon(5_000)
    expect(reads).toBe(1)
    expect([3, 4, 5, 7, 8].map((n) => of(n)!.hasTerminal)).toEqual([true, true, true, false, false])
    // A turn each second of the one that is never found.
    for (let i = 0; i < 20; i++) { listed.at(-1)!.state = i % 2 ? 'idle' : 'working'; list.changed(); await soon(1_000) }
    expect(reads).toBeLessThanOrEqual(5)
    const { length } = asked
    await soon(50_000)
    expect(asked.length - length).toBeLessThanOrEqual(1)
  })

  it('none is read for one with no terminal, and what was read is kept for five seconds, and not past the close', async () => {
    const list = await begun()
    await soon(10_000)
    listed.push(pi(7))
    world.ttys.set(7, null)
    list.changed()
    await soon()
    expect(reads).toBe(0)
    listed.push(pi(8))
    world.ttys.set(8, '/dev/ttys008')
    list.changed()
    await soon()
    expect(reads).toBe(1)
    await list.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a conversation opened in a process that had another: from when it was seen there', async () => {
    const list = await begun()
    expect(of(1)!.from).toBe(from(1))
    await soon(MINUTE)
    const now = Date.now()
    listed = [pi(2, { callerPid: 1 })]
    list.changed()
    await soon()
    expect(shown(2)).toEqual({ ...WORDS, from: expect.any(String) })
    expect(Date.parse(of(2)!.from!)).toBeGreaterThanOrEqual(now - LATE)
    // Another process on that number had none before.
    processes = [SHELL, runs(1, 'pi', { started: now, generation: 'ps:again' })]
    listed = [pi(3, { callerPid: 1, lastActivityAt: now })]
    list.scanned()
    await soon()
    expect(shown(3)).toEqual({ ...WORDS, from: new Date(now).toISOString() })
  })

  it('another process on the same number is another', async () => {
    const list = await begun()
    world.screens.clear()
    processes = [SHELL, runs(1, 'pi', { generation: 'ps:again' })]
    list.scanned()
    await soon()
    expect(shown()).toMatchObject(ALONE)
  })

  describe('as another process takes its conversation up', () => {
    let release = (): void => {}
    /** From now on a verdict comes once it is released. */
    const hold = (): void => { world.ask = async (one) => { await new Promise<void>((done) => { release = done }); return { told: { folder: 'garden', ...(one.hasTerminal && { path: '/homes/talk.jsonl' }) } } } }

    it('its state alone until it is known whose that one is, and its words from when the other last had it, as that one ran by then', async () => {
      listed[0].lastActivityAt = STARTED
      const list = await begun(), seen = Date.now()
      hold()
      listed = [pi(1, { callerPid: 2, state: 'working' })]
      list.changed()
      await soon()
      expect(shown()).toMatchObject(ALONE)
      expect(of(1)!.state).toBe('working')
      expect(Date.parse(of(1)!.awaySince!)).toBeLessThanOrEqual(seen)
      release()
      await soon()
      expect(shown()).toEqual({ ...WORDS, from: expect.any(String) })
      expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(seen - LATE)
      expect(Date.parse(of(1)!.awaySince!)).toBeGreaterThanOrEqual(seen - LATE)
    })

    it('an answer that was asked for the one before is no answer for it', async () => {
      hold()
      const list = await begun(), first = release
      listed = [pi(1, { callerPid: 9 })]
      list.changed()
      await soon()
      first()
      await soon()
      release()
      await soon()
      expect(world.told.flat().filter(({ path }) => path)).toEqual([])
      expect(shown()).toMatchObject(ALONE)
    })

    it('a script\'s turn between two of one person\'s process is before its words', async () => {
      const list = await begun()
      const at = Date.now() + 1_000
      listed = [pi(1, { callerPid: 9, state: 'working', lastActivityAt: at })]
      list.changed()
      await soon()
      expect(shown()).toMatchObject(ALONE)
      listed = [pi(1, { lastActivityAt: at + 5_000 })]
      list.changed()
      await soon()
      expect(shown()).toEqual({ ...WORDS, from: new Date(at).toISOString() })
    })

    it('one that ended and is listed again has its words from then on, by the same process too', async () => {
      const list = await begun()
      listed = []
      world.gone.add(1)
      list.changed()
      await soon()
      expect(of(1)).toMatchObject({ state: 'stopped', hasTerminal: false, path: '/homes/talk.jsonl', from: from(1) })
      world.gone.clear()
      await soon(MINUTE)
      const now = Date.now()
      listed = [pi(1)]
      list.changed()
      await soon()
      expect(Date.parse(of(1)!.from!)).toBeGreaterThanOrEqual(now - LATE)
    })

    it('one that ended has no process until its source names one, and nothing that is typed until then is theirs', async () => {
      const list = await begun(), seen = Date.now()
      await soon(MINUTE)
      listed = []
      world.gone.add(1)
      list.changed()
      await soon()
      // Its number is another program's by now.
      world.gone.clear()
      listed = [pi(1, { callerPid: undefined, state: 'working' })]
      list.changed()
      await soon()
      list.scanned()
      await soon()
      expect(shown()).toEqual({ ...WORDS, hasTerminal: false, from: from(1) })
      expect(Date.parse(of(1)!.until!)).toBeLessThanOrEqual(seen)
    })

    it('after a start: a row of before is told of by its state alone until then, and what ran meanwhile is not between its times', async () => {
      listed = [pi(1), pi(2)]
      const before = await begun()
      const [, second] = rows()
      await before.close()
      expect(saved().map((one) => [one.path, one.from])).toEqual([1, 2].map((n) => ['/homes/talk.jsonl', from(n)]))
      await soon(MINUTE)
      hold()
      const began = Date.now()
      processes = [SHELL, runs(1, 'pi', { started: began, generation: 'ps:new' })]
      world.gone.add(2)
      listed = [pi(1)]
      const { length } = world.told
      await begun()
      expect(world.told.slice(length).flat().filter(({ conversation, path }) => conversation === 'talk-1' && path)).toEqual([])
      expect(shown()).toMatchObject(ALONE)
      expect(of(2)).toEqual({ ...second, state: 'stopped', hasTerminal: false, until: expect.any(String) })
      release()
      await soon()
      expect(shown()).toEqual({ ...WORDS, from: iso(began) })
    })

    it('after a start: no words of a script\'s that had it as we stopped', async () => {
      processes = [SHELL, runs(1, 'pi'), runs(2, 'pi -p tidy')]
      listed = [pi(1, { callerPid: 2, state: 'working' })]
      const before = await begun()
      await soon(2_000)
      await before.close()
      const [{ since, path, from: at }] = saved()
      expect([path, at]).toEqual([undefined, from(2)])
      listed = [pi(1)]
      await begun()
      expect(shown()).toEqual({ ...WORDS, from: since })
    })

    it('after a start: one that was not there, or over, is told from when it is seen in a process that ran then, and from the start of one that did not', async () => {
      listed = [pi(1), pi(4)]
      processes = [SHELL, runs(1, 'pi'), runs(4, 'pi')]
      const before = await begun()
      listed = [pi(1)]
      world.gone.add(4)
      before.changed()
      await soon()
      await before.close()
      await soon(MINUTE)
      const now = Date.now()
      for (const n of [1, 2, 5, 6]) world.screens.add(n)
      processes = [SHELL, runs(1, 'pi'), runs(2, 'pi'), runs(5, 'pi'), runs(6, 'pi', { started: now - 1_000 })]
      listed = [pi(1), pi(2), pi(4, { callerPid: 5 }), pi(6)]
      await begun()
      expect(of(1)!.from).toBe(from(1))
      for (const n of [2, 4]) expect(Date.parse(of(n)!.from!)).toBeGreaterThanOrEqual(now - LATE)
      expect(of(6)!.from).toBe(new Date(now - 1_000).toISOString())
    })

    it('with two homes that never answer', async () => {
      const list = await begun()
      world.ask = () => new Promise(() => {})
      listed.push(pi(2), pi(3))
      list.changed()
      await soon(21_000)
      listed[0] = pi(1, { callerPid: 9, state: 'working' })
      list.changed()
      await soon()
      expect(shown()).toMatchObject(ALONE)
      expect(of(1)!.state).toBe('working')
    })
  })

  it('one that isn\'t alive has no terminal, whatever the last scan\'s list has', async () => {
    const list = await begun()
    world.gone.add(1)
    listed[0].state = 'working'
    list.changed()
    await soon()
    expect(of(1)!.hasTerminal).toBe(false)
  })

  it('a `ps` that fails: nothing is known of one not judged yet, and one that is a person\'s stays so', async () => {
    processes = [SHELL, runs(1, 'pi', { tty: undefined }), runs(2, 'pi', { tty: undefined })]
    world.ttys.set(1, '/dev/ttys001')
    const list = await begun()
    world.isPsDown = true
    listed.push(pi(2))
    list.scanned()
    await soon()
    expect([shown(1), shown(2)]).toEqual([{ ...WORDS, from: from(1) }, { ...ALONE, from: expect.any(String) }])
  })

  it('a list of processes that can\'t be read: not known, and the rest of it is told', async () => {
    processes = null
    await begun()
    expect(of(1)).toMatchObject({ state: 'idle', hasTerminal: false })
  })
})

describe('who is on it', () => {
  it('a Muse Code nobody has prompted is not told of, and one row under its conversation once somebody has', async () => {
    const muse = (over: Partial<HostAgent>): HostAgent => agent(1, { engine: 'muse', ...over })
    listed = [muse({ sessionId: 'process:1:1767081600000' })]
    const list = await begun()
    expect(rows()).toEqual([])
    world.joined.set('listed-1', { path: '/homes/session.jsonl', nth: 1 })
    listed = [muse({ sessionId: 'talk-1', state: 'needs-you' })]
    list.changed()
    await soon()
    expect(rows()).toMatchObject([{ id: observedAgentId('muse', 'talk-1'), conversation: 'talk-1', state: 'asking', question: { kind: 'leave' } }])
    expect(asked.at(-1)!.path).toBe('/homes/session.jsonl')
  })

  it('one that herdr lists and a hook told of is one row; one that only herdr lists is one too', async () => {
    await begun()
    listed = [agent(1), agent(2, { state: 'working' }), agent(3, { app: 'terminal' })]
    hook('turn-start')
    await soon()
    expect(rows().map(({ id, state, app }) => [id, state, app])).toEqual([[idOf(1), 'working', 'Terminal'], [idOf(2), 'working', 'iTerm2'], [idOf(3), 'idle', 'herdr']])
  })

  it('one in tmux or Zellij is in the app they are in, and in none that has a name while nobody knows it', async () => {
    const list = await begun()
    listed = [agent(1, { host: 'tmux', app: 'ghostty', nest: 'tmux' }), agent(2, { host: 'tmux', app: 'terminal', nest: 'tmux' }), agent(3, { host: 'tmux', app: 'tmux' }), agent(4, { host: 'zellij', app: 'zellij' })]
    list.changed()
    await soon()
    expect(rows().map(({ app }) => app)).toEqual(['Ghostty', '', '', ''])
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

  it('over 200: one that is open before all that are over', async () => {
    listed = [agent(0, { lastActivityAt: Date.now() - DAY / 2 })]
    const list = await begun()
    for (const from of [1, 101]) {
      listed = [listed[0], ...Array.from({ length: 100 }, (_, n) => agent(from + n))]
      list.changed()
      await soon(1_000)
      for (let n = from; n < from + 100; n++) world.gone.add(n)
    }
    listed = [listed[0]]
    list.changed()
    await soon()
    expect(rows()).toHaveLength(200)
    expect(rows().filter(({ state }) => state === 'stopped')).toHaveLength(199)
    expect(row(0)).toMatchObject({ state: 'idle' })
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
    // The third waits for one of them, and is told of so too.
    expect(rows().map(({ id }) => id)).toEqual([idOf(1), idOf(2), idOf(3)])
    expect(rows().filter(({ path }) => path)).toEqual([])
    listed.push(agent(4))
    list.changed()
    await soon(9_000)
    expect(rows()).toHaveLength(3)
    // However often the list changes meanwhile.
    for (let i = 0; i < 20; i++) { list.changed(); await soon(100) }
    expect(rows()).toHaveLength(4)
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
    processes = [SHELL, runs(1, 'claude', { tty: undefined })]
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

describe('what it costs', () => {
  it('no `ps` for a terminal the scan\'s list has, and one for all it doesn\'t have', async () => {
    processes = [SHELL, APP, runs(1, 'claude'), { ...inApp(2), tty: null }]
    listed = [agent(1), agent(2)]
    const list = await begun()
    expect([row(1)!.hasTerminal, row(2)!.hasTerminal, world.asked]).toEqual([true, false, []])
    listed.push(agent(3))
    list.changed()
    await soon()
    expect(world.asked).toEqual([3])
  })

  it('nothing waits once it is closed, for a home that never answers either', async () => {
    world.ask = () => new Promise(() => {})
    listed = [agent(1)]
    const list = await begun()
    await list.close()
    expect(vi.getTimerCount()).toBe(0)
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
