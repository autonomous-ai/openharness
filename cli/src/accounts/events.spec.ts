import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { createEvents, type LabelledAgent } from './events.js'
import { cooldownOf, type Candidate } from './rules.js'
import type { FoundStop } from './stops.js'
import { createAccountStore, type AccountStore } from './store.js'
import type { Account, AccountState, Identity, SwitchBy, UsageWindow } from './types.js'

/** The questions to the disk, and those of a folder that are held until `answer` is called. */
const disk = vi.hoisted(() => ({ asks: 0, silent: '', answer: () => {} }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const counted = <T extends (path: never, ...rest: never[]) => Promise<unknown>>(ask: T): T => (async (path: never, ...rest: never[]) => {
    disk.asks++
    if (disk.silent && String(path) === disk.silent) await new Promise<void>((resolve) => { disk.answer = resolve })
    return ask(path, ...rest)
  }) as unknown as T
  return { ...actual, stat: counted(actual.stat), lstat: counted(actual.lstat), realpath: counted(actual.realpath), open: counted(actual.open), readFile: counted(actual.readFile) }
})

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const NOW = 1_790_000_000_000, SESSION = '00000000-0000-4000-8000-000000000001'
const W = 'd'.repeat(16), X = 'b'.repeat(16), Y = 'a'.repeat(16)

let root = '', home = '', now = NOW, lines: string[] = []
let store: AccountStore, events: ReturnType<typeof createEvents>
/** The agents whose switch is shown as one that moves, and waits behind another's. */
const queued = new Set<string>()
let people: Record<string, Identity>, windows: Record<string, UsageWindow[]>, states: Map<string, { state: AccountState; by: SwitchBy }>
/** What the transcripts' look does, and whether it read them: it did where it doesn't say. */
let looked: string[][], look: () => Promise<boolean | void>
/** Accounts the candidates leave out, as labels.ts does one the switch would not take; and more they offer. */
const notOffered = new Set<string>()
let offeredToo: Candidate[] = []

const id = (name: string): string => profileId('claude', name === 'default' ? 'default' : join(home, name))
const folder = (name: string): string => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
const signedIn = (key: string): Identity => ({ state: 'in', key, email: 'planted@example.invalid', organization: 'planted', plan: 'planted' })
const read = (usedPercent: number): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt: NOW + 5 * HOUR, at: NOW })

/** The service as it starts, also once more. */
async function begin(): Promise<void> {
  store = createAccountStore(join(root, 'data'), { now: () => now, home, env: async () => ({}) })
  await store.look()
  states = new Map()
  const identity = (of: string): Identity => people[Object.keys(people).find((name) => id(name) === of) ?? ''] ?? { state: 'unknown' }
  events = createEvents({
    store, home, env: async () => ({}), now: () => now, log: (line) => { lines.push(line) }, identity,
    switcher: {
      state: (agentId) => states.get(agentId)?.state ?? null, by: (agentId) => states.get(agentId)?.by ?? null,
      waits: (agentId) => queued.has(agentId) ? 'queue' : states.get(agentId)?.state.show === 'waiting' ? 'turn' : null,
    },
    candidates: async (engine) => [...store.list(engine).filter(({ id }) => !notOffered.has(id)).map((account): Candidate =>
      ({ account, identity: identity(account.id), windows: windows[account.home === null ? 'default' : basename(account.home)] ?? null })),
    ...offeredToo.filter(({ account }) => account.engine === engine)],
    heardNow: async () => true, lookNow: async (agentIds) => { looked.push([...agentIds]); return await look() ?? true },
  })
  await ask({ agents: 'all' })
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'account-events-')))
  home = join(root, 'planted-home'); mkdirSync(home); mkdirSync(join(root, 'data'), { mode: 0o700 })
  now = NOW; lines = []; looked = []; look = async () => {}
  people = { default: signedIn(W), work: signedIn(X), spare: signedIn(Y) }
  windows = { default: [read(100)], work: [read(100)], spare: [read(10)] }
  disk.silent = ''; queued.clear(); notOffered.clear(); offeredToo = []
  for (const name of ['work', 'spare']) await linkClaudeProfile(folder(name))
  await begin()
  await store.rename(id('work'), 'Work')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  rmSync(CLAUDE_LINKED, { force: true })
})

const row = (agentId = 'one', over: Partial<AgentView> = {}): AgentView => ({
  agentId, engine: 'claude', active: true, sessionId: SESSION, model: 'claude-opus-5-5', claudeHome: join(home, 'work'),
  transcriptPath: join(home, 'work', 'projects', 'p', `${SESSION}.jsonl`), ...over,
}) as AgentView
/** The same agent on another account. */
const onto = (name: string, agentId = 'one'): AgentView =>
  row(agentId, { claudeHome: join(home, name), transcriptPath: join(home, name, 'projects', 'p', `${SESSION}.jsonl`) })
const codex = (agentId = 'cody'): AgentView =>
  row(agentId, { engine: 'codex', claudeHome: undefined, codexHome: undefined, transcriptPath: join(folder('.codex'), 'sessions', '1.jsonl') })

const limit = (over: Partial<FoundStop> = {}, stop: Partial<NonNullable<FoundStop['stop']>> = {}): FoundStop => ({
  quota: { kind: 'session' }, at: NOW, model: null,
  stop: { id: 'stop', agentId: 'one', engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + HOUR, at: over.at ?? NOW, ...stop }, ...over,
})
const credits = (at = NOW): FoundStop => ({ quota: { kind: 'credits' }, at, stop: null, model: null })
/** As choices.ts works one: its limit is kept for the account. */
const work = (found: FoundStop, key = X) => async (): Promise<void> => { if (found.stop) await events.store.cool([cooldownOf(found.stop, key)], now) }
/** A look that finds the agent stopped, as the watch tells it. */
const stops = (found = limit(), of = row(), does = work(found)): Promise<void> => {
  events.read(of, [], found)
  return events.stopped(found, of, does)
}
/** What the switcher says of an agent, and what it writes as a switch is over. */
const says = (state: AccountState | null, by: SwitchBy = 'tap', agentId = 'one'): void => {
  if (state) states.set(agentId, { state, by })
  else states.delete(agentId)
  events.changed(agentId)
}
const ends = (state: AccountState | null, by?: SwitchBy, agentId = 'one'): Promise<void> => {
  says(state, by, agentId)
  return events.store.endSwitch(agentId)
}

const ask = (payload: Json = { agents: ['one'] }, closed?: AbortSignal): Promise<Json> => events.answer({ labels: true, agents: ['one'], ...payload }, closed)
const its = async (agentId = 'one', payload: Json = {}): Promise<LabelledAgent> => (await ask({ agents: [agentId], ...payload })).agents[0]
/** All there is, at once. */
const told = async (after = 2 ** 40): Promise<Json[]> => (await ask({ agents: 'all', after })).events
const file = () => join(root, 'data', 'accounts-state.json')
/** Once what was asked for has had its turn, and what it wrote is there. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
const line = (type: string, at: number, over: object = {}): string => JSON.stringify({
  type, timestamp: new Date(at).toISOString(), message: { role: type, content: type === 'user' ? 'Go on' : [{ type: 'text', text: 'Done' }] }, ...over,
})

describe('a stop at a limit', () => {
  const said = { seq: 1, agentId: 'one', at: NOW, kind: 'limit', account: 'Work', limit: { window: '5h', resetsAt: NOW + HOUR } }

  it('is told once, with its window and its reset, in the write that keeps the limit', async () => {
    events.row(row())
    let after = 0
    await stops(limit(), row(), async () => { await work(limit())(); after = statSync(file()).ino })
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ cooldowns: [{ key: X }], events: [{ seq: 1, account: id('work') }], seq: 1 })
    expect(statSync(file()).ino).toBe(after)
    expect(await told()).toEqual([said])
    expect(await its()).toEqual({ id: 'one', account: 'Work', limit: { window: '5h', resetsAt: NOW + HOUR, next: 'Account 2' } })
  })

  it('read again is none, after a restart too', async () => {
    events.row(row())
    await stops()
    await stops()
    await begin()
    events.row(row())
    await stops()
    expect(await told()).toEqual([said])
    expect((await ask()).cursor).toBe(1)
  })

  it('of over a day ago is none, and the agent stands at it still', async () => {
    events.row(row())
    const old = limit({ at: NOW - DAY - 1 }, { window: 'seven_day', resetsAt: NOW + DAY })
    await stops(old)
    expect(await told()).toEqual([])
    expect(await its()).toMatchObject({ limit: { window: 'week', resetsAt: NOW + DAY, next: 'Account 2' } })
  })

  // Its conversations are its own still: the switch would wait for them, so the screen offers none (#5900).
  it('of a Codex agent on an account the switch would not take names no next account', async () => {
    const spare: Account = { id: 'id-spare', engine: 'codex', home: join(home, 'spare'), name: 'Spare', made: true, key: 'key-spare', number: 2 }
    offeredToo = [{ account: spare, identity: { ...signedIn('key-spare') }, windows: [read(10)] }]
    events.row(codex())
    await stops(limit({}, { agentId: 'cody', engine: 'codex' }), codex(), async () => {})
    expect(await its('cody')).toMatchObject({ limit: { next: 'Spare' } })
    notOffered.add(store.list('codex').find(({ home }) => home === null)!.id)
    expect(await its('cody')).toMatchObject({ limit: { next: null } })
  })

  it("of a Codex agent is one, though a copy of its conversation has only the second of it", async () => {
    events.row(codex())
    for (const at of [NOW + 250, NOW + 999]) await stops(limit({ at }, { agentId: 'cody', engine: 'codex' }), codex(), async () => {})
    expect(await told()).toEqual([{ ...said, agentId: 'cody', account: 'System default' }])
  })

  it.each<[string, FoundStop, object]>([
    ["a week's", limit({}, { window: 'seven_day' }), { window: 'week', resetsAt: NOW + HOUR }],
    ["a model's", limit({}, { window: 'model', model: 'Opus' }), { window: 'model', model: 'Opus', resetsAt: NOW + HOUR }],
    ["a model's that has no name", limit({}, { window: 'model' }), { window: 'model', resetsAt: NOW + HOUR }],
    ['one that says no reset', limit({}, { resetsAt: null }), { window: '5h', resetsAt: null }],
    ['credits', credits(), { window: 'other', resetsAt: null }],
    ['a spend limit with a reset', { ...credits(), quota: { kind: 'spend', resets: NOW + DAY } }, { window: 'other', resetsAt: NOW + DAY }],
  ])('%s', async (_, found, its) => {
    events.row(row())
    await stops(found)
    expect(await told()).toEqual([{ ...said, limit: its }])
    expect((await ask()).agents[0].limit).toEqual({ ...its, next: found.stop ? 'Account 2' : null })
  })

  it("of an API key's, or where no account is, is one that no switch answers", async () => {
    people.work = { state: 'apiKey' }
    events.row(row())
    events.row(onto('elsewhere', 'two'))
    await stops(limit(), row(), async () => {})
    await stops(limit(), onto('elsewhere', 'two'), async () => {})
    const other = { window: 'other', resetsAt: NOW + HOUR }
    expect(await told()).toEqual([{ ...said, limit: other }, { ...said, seq: 2, agentId: 'two', account: 'Unknown account', limit: other }])
    expect((await ask({ agents: 'all' })).agents).toEqual(['one', 'two'].map((id) => ({ id, account: null, limit: { ...other, next: null } })))
  })

  it('has the account a switch would take by the last readings, and none when none has room', async () => {
    events.row(row())
    await stops()
    windows.spare = [read(100)]
    expect((await its()).limit!.next).toBeNull()
    windows.default = [read(50)]
    expect((await its()).limit!.next).toBe('System default')
    // Its own folder is signed out since: that is no reason to be sent there.
    people.work = { state: 'out' }
    expect((await its()).limit!.next).toBe('System default')
  })

  it('has a next whose week resets soonest, later in the person\'s order (#5904)', async () => {
    events.row(row())
    await stops()
    const week = (resetsAt: number): UsageWindow => ({ window: 'seven_day', usedPercent: 10, resetsAt, at: NOW })
    windows.default = [read(10), week(NOW + DAY)]
    windows.spare = [read(10), week(NOW + 4 * DAY)]
    expect((await its()).limit!.next).toBe('System default')
  })

  it('has a next that skips a paused account (#5904)', async () => {
    events.row(row())
    await stops()
    windows.default = []
    await store.pause('claude', Y, true)
    expect((await its()).limit!.next).toBe('System default')
  })

  it.each<[string, () => string[]]>([
    ['the person wrote', () => [line('user', NOW + 1)]],
    ['the agent answered', () => ['{"type":"assi', 'null', line('assistant', NOW + 1)]],
  ])('is over once %s', async (_, gained) => {
    events.row(row())
    await stops()
    events.read(row(), gained(), null)
    expect(await its()).toEqual({ id: 'one', account: 'Work' })
    expect(await told()).toEqual([said])
  })

  it('of Codex is over once a turn begins', async () => {
    events.row(codex())
    await stops(limit({}, { agentId: 'cody', engine: 'codex' }), codex(), async () => {})
    expect(await its('cody')).toMatchObject({ limit: { window: '5h' } })
    events.read(codex(), ['{"type":"event_msg","payload":{"type":"task_started"}}'], null)
    expect(await its('cody')).toEqual({ id: 'cody', account: 'System default' })
  })

  it('is not over by its reset, nor by a line of a subagent, or of no turn', async () => {
    events.row(row())
    await stops()
    now = NOW + 2 * HOUR
    events.read(row(), [line('assistant', now, { isSidechain: true }), '{"type":"file-history-snapshot"}'], null)
    expect(await its()).toMatchObject({ limit: { window: '5h', resetsAt: NOW + HOUR } })
  })

  it('is over in another conversation, and is there again back in that one', async () => {
    events.row(row())
    await stops()
    events.row(row('one', { sessionId: 'another' }))
    expect(await its()).toEqual({ id: 'one', account: 'Work' })
    events.row(row('one', { sessionId: '' }))
    expect(await its()).toHaveProperty('limit')
  })

  it('is that of the account it was on, not of the one its conversation was copied to, after a restart too', async () => {
    events.row(row())
    await stops()
    const moved = async (): Promise<void> => {
      events.row(onto('spare'))
      events.read(onto('spare'), [], limit())
      expect(await its()).toEqual(expect.not.objectContaining({ limit: expect.anything() }))
      expect((await its()).account).toBe('Account 2')
    }
    await moved()
    await begin()
    await moved()
  })

  it('of so long ago that it was never told is that of the account that a switch took the agent from', async () => {
    const old = limit({ at: NOW - 2 * DAY }, { window: 'seven_day', resetsAt: NOW + DAY })
    events.row(row())
    says({ show: 'moving', from: id('work'), to: id('spare') })
    events.row(onto('spare'))
    await ends({ show: 'moved', from: id('work'), to: id('spare'), why: 'unsure' })
    await begin()
    events.row(onto('spare'))
    events.read(onto('spare'), [], old)
    expect(await its()).toMatchObject({ account: 'Account 2', lastSwitch: { kind: 'switched' } })
    expect(await its()).not.toHaveProperty('limit')
  })

  it('that could not be kept is a line, and the next is told', async () => {
    events.row(row())
    rmSync(file(), { force: true })
    mkdirSync(join(file(), 'full'), { recursive: true })
    await stops(credits())
    expect([lines.length, await told()]).toEqual([1, []])
    expect(lines[0]).toMatch(/^event not kept · E[A-Z]+$/)
    rmSync(file(), { recursive: true })
    await stops(credits(NOW + 1))
    expect(await told()).toMatchObject([{ seq: 1, at: NOW + 1 }])
  })

  it("whose work fails is told all the same, and the failure is the watch's to say", async () => {
    events.row(row())
    await expect(stops(limit(), row(), async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(await told()).toHaveLength(1)
  })
})

describe('a stop and what follows it', () => {
  it('are one step: the limit is not told before its switch was asked for, nor is what came after it', async () => {
    for (const each of [row(), onto('spare', 'two')]) events.row(each)
    let go = (): void => {}
    const over = stops(limit(), row(), async () => {
      await work(limit())()
      await new Promise<void>((resolve) => { go = resolve })
      says({ show: 'moving', stop: 'stop', from: id('work') }, 'auto')
    })
    const early = ask({ agents: ['one'], after: 0 })
    await vi.waitFor(() => expect(store.seq()).toBe(1))
    await stops(credits(NOW + 1), onto('spare', 'two'))
    expect(store.seq()).toBe(2)
    // By memory, there is no word of it yet, and the number is the one from before.
    expect(await ask({ agents: 'all' })).toMatchObject({ cursor: 0, agents: [{ id: 'one', account: 'Work' }, { id: 'two' }], events: [] })
    expect((await ask({ agents: 'all' })).agents[0]).not.toHaveProperty('limit')
    go()
    await over
    expect(await early).toEqual({ labels: true, cursor: 2, events: [expect.objectContaining({ seq: 1, kind: 'limit' })], agents: [{
      id: 'one', account: 'Work', limit: { window: '5h', resetsAt: NOW + HOUR, next: 'Account 2' }, switching: { to: null, by: 'auto' },
    }] })
  })

  it('an agent that is asked for by its id is never answered without its limit: it is waited for, 1.5 s at most', async () => {
    events.row(row())
    let go = (): void => {}
    const over = stops(limit(), row(), () => new Promise((resolve) => { go = () => { says({ show: 'moving', from: id('work') }, 'auto'); resolve() } }))
    const first = its()
    await settled()
    go()
    expect(await first).toMatchObject({ limit: { window: '5h' }, switching: { by: 'auto' } })
    await over
    says(null)
    void stops(limit({ at: NOW + 1 }), row(), () => new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = its()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await late).toEqual({ id: 'one', account: 'Work', limit: { window: '5h', resetsAt: NOW + HOUR, next: 'Account 2' } })
  })

  it('an agent whose transcript was not read in 1.5 s is answered with that, and not as one at no limit; read, with its limit (#6048)', async () => {
    events.row(row())
    let go = (): void => {}
    look = () => new Promise<void>((resolve) => { go = resolve })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = ask()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await late).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Work' }], events: [], unread: true })
    vi.useRealTimers()
    // The look ends, and only then the stop is told.
    await stops()
    go()
    look = async () => {}
    const next = await ask()
    expect(next.agents).toEqual([{ id: 'one', account: 'Work', limit: { window: '5h', resetsAt: NOW + HOUR, next: 'Account 2' } }])
    expect(next).not.toHaveProperty('unread')
  })

  it('nor is one whose transcript could not be read; one that was read, and all of them by memory, have no word of it (#6048)', async () => {
    events.row(row())
    look = async () => false
    expect(await ask()).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Work' }], events: [], unread: true })
    expect(await ask({ agents: 'all' })).not.toHaveProperty('unread')
    look = async () => {}
    expect(await ask()).not.toHaveProperty('unread')
  })

  it('the numbers never go back while a stop from before a restart is worked again', async () => {
    events.row(row())
    await stops()
    await stops(credits(NOW + 1))
    await begin()
    events.row(row())
    void stops(credits(NOW + 1), row(), () => new Promise(() => {}))
    const answer = await ask({ agents: 'all' })
    expect([answer.cursor, answer.agents[0].limit]).toEqual([2, { window: 'other', resetsAt: null, next: null }])
    expect(await told(1)).toMatchObject([{ seq: 2 }])
  })

  it('a switch that ends before its stop is worked is told after it, in one write', async () => {
    events.row(row())
    void stops(limit(), row(), () => new Promise(() => {}))
    says({ show: 'moving', stop: 'stop', from: id('work'), to: id('spare') })
    await events.store.saveSwitch({
      agentId: 'one', engine: 'claude', stop: 'stop', from: id('work'), to: id('spare'), by: 'tap', named: false, self: false, mayEnd: 0, step: 'saying',
      said: true, creationId: 'c', inputId: 'i', at: NOW,
    })
    events.row(onto('spare'))
    // It met that account's limit as well by then: that one comes after.
    void stops(limit({ at: NOW + 1 }), onto('spare'), () => new Promise(() => {}))
    await ends({ show: 'moved', stop: 'stop', from: id('work'), to: id('spare') })
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ switches: [], seq: 2 })
    expect((await told()).map(({ seq, kind, account }) => [seq, kind, account])).toEqual([[1, 'limit', 'Work'], [2, 'switched', 'Account 2']])
  })
})

describe('a switch', () => {
  const way = (): AccountState => ({ show: 'moving', from: id('work'), to: id('spare') })

  it.each<SwitchBy>(['tap', 'agent', 'auto'])('by %s is on its way until it is over, and then one event, in the write that ends it', async (by) => {
    events.row(row())
    says({ show: 'waiting', from: id('work') }, by)
    expect(await its()).toEqual({ id: 'one', account: 'Work', switching: { to: null, by, waits: 'turn' } })
    says(way(), by)
    expect(await its()).toEqual({ id: 'one', account: 'Work', switching: { to: 'Account 2', by } })
    // The old engine ended, and the new one isn't there yet.
    events.gone('one')
    expect(await its()).toMatchObject({ switching: { to: 'Account 2' } })
    events.row(onto('spare'))
    now += 5
    const over = ends({ ...way(), show: 'moved' }, by)
    // Not before its event is there, too.
    expect(await ask({ agents: 'all' })).toMatchObject({ cursor: 0, agents: [{ switching: { to: 'Account 2', by } }] })
    await over
    const { ino } = statSync(file())
    await settled()
    expect(statSync(file()).ino).toBe(ino)
    const event = { seq: 1, agentId: 'one', at: NOW + 5, kind: 'switched', account: 'Account 2', from: 'Work', to: 'Account 2', by }
    expect(await ask({ after: 0 })).toEqual({ labels: true, cursor: 1, agents: [{ id: 'one', account: 'Account 2', lastSwitch: event }], events: [event] })
  })

  it.each<[string, () => AccountState, object]>([
    ['went back', () => ({ ...way(), show: 'refused', why: 'went_back' }), { account: 'Work', to: 'Account 2', why: 'went_back' }],
    ['was refused', () => ({ ...way(), show: 'refused', why: 'draft' }), { account: 'Work', to: 'Account 2', why: 'draft' }],
    ['was refused before its account was known', () => ({ show: 'refused', why: 'busy' }), { account: 'Work', from: undefined, why: 'busy' }],
    ['was refused by the lab', () => ({ ...way(), show: 'refused', why: 'lab_refused' }), { account: 'Account 2', to: 'Account 2', why: 'lab_refused' }],
    ['found no account with room', () => ({ ...way(), show: 'none', resetsAt: NOW + HOUR }), { account: 'Work', why: 'no_room' }],
  ])('that %s is one `not_switched` with its reason', async (_, state, over) => {
    events.row(row())
    says({ show: 'moving' })
    await its()
    await ends(state())
    const event = { seq: 1, agentId: 'one', at: NOW, kind: 'not_switched', from: 'Work', by: 'tap', ...over }
    expect(await ask({ after: 0 })).toEqual(JSON.parse(JSON.stringify({ labels: true, cursor: 1, agents: [{ id: 'one', account: 'Work', lastSwitch: event }], events: [event] })))
  })

  it.each<SwitchBy>(['tap', 'agent', 'auto'])('by %s behind another agent\'s waits until it is its turn, though it is shown as one that moves', async (by) => {
    events.row(row())
    queued.add('one')
    says(way(), by)
    expect(await its()).toEqual({ id: 'one', account: 'Work', switching: { to: 'Account 2', by, waits: 'queue' } })
    queued.delete('one')
    says(way(), by)
    expect(await its()).toEqual({ id: 'one', account: 'Work', switching: { to: 'Account 2', by } })
  })

  it('that waits for its turn\'s end and then in the queue says which, from the moment it is told', async () => {
    events.row(row())
    const waiting: AccountState = { show: 'waiting', from: id('work'), to: id('spare') }
    says(waiting)
    expect(await its()).toMatchObject({ switching: { waits: 'turn' } })
    queued.add('one')
    says(waiting)
    expect(await its()).toMatchObject({ switching: { waits: 'queue' } })
  })

  it('that moved, and whose message may not have come, says so', async () => {
    events.row(row())
    says(way())
    await ends({ ...way(), show: 'moved', why: 'unsure' })
    expect(await told()).toMatchObject([{ kind: 'switched', why: 'unsure' }])
  })

  it('whose end nobody knows keeps its record, and is told all the same; the lab that refuses the first turn there is told then', async () => {
    events.row(onto('spare'))
    says(way())
    says({ ...way(), show: 'refused', why: 'unsure' })
    await vi.waitFor(() => expect(store.seq()).toBe(1))
    says(way())
    await ends({ ...way(), show: 'moved' })
    await settled()
    now += MINUTE
    says({ ...way(), show: 'refused', why: 'lab_refused' })
    await vi.waitFor(() => expect(store.seq()).toBe(3))
    await settled()
    // What the row said was read, or its turn ended: nothing happened.
    says(null)
    expect((await told()).map(({ kind, why }) => [kind, why])).toEqual([['not_switched', 'unsure'], ['switched', undefined], ['not_switched', 'lab_refused']])
  })

  it('of an agent that the core has not told of yet, as after a start, is told of no account', async () => {
    says({ show: 'moving' })
    await ends({ show: 'refused', why: 'busy' })
    expect(await told()).toEqual([{ seq: 1, agentId: 'one', at: NOW, kind: 'not_switched', account: 'Unknown account', by: 'tap', why: 'busy' }])
  })

  it('that was cancelled, or whose agent was closed, is no event', async () => {
    for (const agentId of ['one', 'two']) { events.row(row(agentId)); says(way(), 'tap', agentId) }
    await ends(null)
    events.gone('two')
    await ends(null, 'tap', 'two')
    expect(await ask({ agents: ['one', 'two'] })).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Work' }], events: [] })
  })

  it('that only waits is none of an agent that no longer runs, and is there again as that one is', async () => {
    events.row(row())
    says({ show: 'waiting', from: id('work'), to: id('spare') })
    events.gone('one')
    expect(await its()).toEqual({ id: 'one', account: 'Work' })
    events.row(row())
    expect(await its()).toMatchObject({ switching: { to: 'Account 2', by: 'tap', waits: 'turn' } })
  })

  it('that only waits is none of a pane where a shell or another engine runs by now', async () => {
    events.row(row())
    says({ show: 'waiting', from: id('work'), to: id('spare') })
    events.row(row('one', { engine: 'terminal', transcriptPath: null }))
    expect(await its()).toEqual({ id: 'one', account: null })
    events.row(row('one', { engine: 'opencode', transcriptPath: null }))
    expect(await its()).toEqual({ id: 'one', account: null })
  })

  it('that waits for an account that is renamed goes to it by its new name, and to one that was removed by none', async () => {
    events.row(row())
    says({ show: 'waiting', from: id('work'), to: id('spare') })
    await store.rename(id('spare'), 'Side jobs')
    expect(await its()).toMatchObject({ switching: { to: 'Side jobs', waits: 'turn' } })
    await store.remove(id('spare'))
    expect(await its()).toMatchObject({ switching: { to: 'Unknown account', waits: 'turn' } })
    await ends({ show: 'refused', why: 'signed_out', from: id('work'), to: id('spare') })
    expect(await its()).toEqual({ id: 'one', account: 'Work', lastSwitch: expect.objectContaining({ kind: 'not_switched', to: 'Unknown account', why: 'signed_out' }) })
  })

  it('that waits, and that another takes the place of, ends in time or is cancelled, is no more', async () => {
    events.row(row())
    const waits = (to: string): AccountState => ({ show: 'waiting', from: id('work'), to: id(to) })
    says(waits('spare'), 'agent')
    says(waits('default'), 'tap')
    expect(await its()).toMatchObject({ switching: { to: 'System default', by: 'tap', waits: 'turn' } })
    await ends({ ...waits('default'), show: 'refused', why: 'busy' })
    expect(await its()).toEqual({ id: 'one', account: 'Work', lastSwitch: expect.objectContaining({ why: 'busy' }) })
    says(waits('spare'))
    await ends(null)
    expect(await its()).not.toHaveProperty('switching')
  })

  it('that another takes the place of is that one, also as the first is being kept', async () => {
    events.row(row())
    says(way())
    const over = ends({ ...way(), show: 'refused', why: 'busy' })
    says({ show: 'moving', from: id('work'), to: id('default') }, 'agent')
    await over
    await settled()
    expect(await its()).toMatchObject({ switching: { to: 'System default', by: 'agent' }, lastSwitch: { why: 'busy' } })
  })

  it('is the last one until the next turn of its agent begins, after a restart too', async () => {
    events.row(row())
    says(way())
    await ends({ ...way(), show: 'moved' })
    // What its message began goes on.
    events.read(row(), [line('user', NOW - 1), line('assistant', NOW + 1)], null)
    expect(await its()).toHaveProperty('lastSwitch')
    events.read(row(), [line('user', NOW + 2)], null)
    expect(await its()).toEqual({ id: 'one', account: 'Work' })
    await begin()
    events.row(row())
    expect(await its()).toHaveProperty('lastSwitch')
    events.read(row(), [line('user', NOW + 2)], null)
    expect(await its()).not.toHaveProperty('lastSwitch')
    now += MINUTE
    says(way())
    await ends({ ...way(), show: 'refused', why: 'busy' })
    expect(await its()).toMatchObject({ lastSwitch: { seq: 2, why: 'busy' } })
  })
})

describe('an ask with the last number', () => {
  beforeEach(() => { for (const agentId of ['one', 'two']) events.row(row(agentId)) })
  const faked = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) }
  /** Lets the disk answer, with the timers held. */
  const passes = async (turns = 20): Promise<void> => { for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve)) }
  const isOver = async (asked: Promise<unknown>): Promise<boolean> => {
    let over = false
    void asked.then(() => { over = true })
    await passes()
    return over
  }

  it('is answered as something happens to one of its agents, not before, and so is each other', async () => {
    const asks = [ask({ after: 0 }), ask({ agents: 'all', after: 0 })], other = ask({ agents: ['two'], after: 0 })
    expect(await isOver(Promise.race(asks))).toBe(false)
    await stops(credits())
    for (const answer of await Promise.all(asks)) expect(answer).toMatchObject({ cursor: 1, events: [{ seq: 1, agentId: 'one' }] })
    expect(await isOver(other)).toBe(false)
    await stops(credits(), row('two'))
    expect(await other).toMatchObject({ cursor: 2, events: [{ seq: 2, agentId: 'two' }], agents: [{ id: 'two' }] })
  })

  it('is answered after 25 s with none, and the same number', async () => {
    await stops(credits())
    faked()
    const asked = ask({ after: 1 })
    await passes()
    await vi.advanceTimersByTimeAsync(24_999)
    expect(await isOver(asked)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await asked).toMatchObject({ labels: true, cursor: 1, events: [], agents: [{ id: 'one' }] })
    expect(await asked).not.toHaveProperty('held')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('whose look took longer than 1.5 s says so only where it is not over by the answer (#6048)', async () => {
    faked()
    let go = (): void => {}
    look = () => new Promise<void>((resolve) => { go = resolve })
    const late = ask({ after: 0 })
    await passes()
    const never = ask({ after: 0 }), first = go
    await passes()
    await vi.advanceTimersByTimeAsync(1_500)
    first()
    await vi.advanceTimersByTimeAsync(23_500)
    expect([await late, await never].map((answer) => answer.unread)).toEqual([undefined, true])
  })

  it('whose connection closes leaves no timer, and its place is free, also while it looks', async () => {
    faked()
    for (const looks of [async () => {}, () => new Promise<void>(() => {})]) {
      look = looks
      const gone = new AbortController(), asks = Array.from({ length: 64 }, () => ask({ after: 0 }, gone.signal))
      await passes()
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(64)
      gone.abort()
      await Promise.all(asks)
      expect(vi.getTimerCount()).toBe(0)
      look = async () => {}
      const next = ask({ after: 0 })
      expect(await isOver(next)).toBe(false)
      await stops(credits(NOW + store.seq()))
      expect(await next).toMatchObject({ events: [expect.anything()] })
      await ask({ after: 0 }, gone.signal)
      await begin()
      events.row(row())
      rmSync(file())
      await begin()
      events.row(row())
    }
  })

  it('that is the 65th is answered at once, and says that it was not held; one with something to tell is as ever', async () => {
    const gone = new AbortController(), asks = Array.from({ length: 64 }, () => ask({ agents: ['two'], after: 0 }, gone.signal))
    expect(await ask({ after: 0 })).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Work' }], events: [], held: false })
    await stops(credits())
    expect(await ask({ after: 0 })).not.toHaveProperty('held')
    expect(await ask()).not.toHaveProperty('held')
    gone.abort()
    await Promise.all(asks)
    expect(await isOver(ask({ after: 1 }))).toBe(false)
  })

  it('hears what comes between its look and its wait', async () => {
    look = async () => { look = async () => {}; await stops(credits()) }
    expect(await ask({ after: 0 })).toMatchObject({ cursor: 1, events: [{ seq: 1 }] })
  })

  it('has what came while the service was down or starting, once', async () => {
    await stops(credits())
    await stops(credits(NOW + 1))
    await begin()
    events.row(row())
    const { cursor, events: came } = await ask({ after: 1 })
    expect([cursor, came.map(({ seq }: Json) => seq)]).toEqual([2, [2]])
    faked()
    const next = ask({ after: cursor })
    await passes()
    await vi.advanceTimersByTimeAsync(25_000)
    expect((await next).events).toEqual([])
  })

  it('from before the file was lost is answered with all there is, at once', async () => {
    expect(await ask({ after: 900 })).toMatchObject({ cursor: 0, events: [] })
    await stops(credits())
    expect(await ask({ after: 900 })).toMatchObject({ cursor: 1, events: [{ seq: 1 }] })
  })

  it('gives each number once over more than is kept, and the last one always', async () => {
    for (let i = 0; i < 65; i++) await stops(credits(NOW + i))
    const answer = await ask({ after: 0 })
    expect([answer.cursor, answer.events.length, answer.events[0].seq]).toEqual([65, 64, 2])
  })

  it.each([-1, 1.5, '1', null, Number.NaN, 2 ** 53])('that is %j is none', async (after) => {
    expect(await ask({ after })).toEqual({ error: 'INVALID_REQUEST' })
  })
})

describe('the agents of an answer', () => {
  it('are those that are asked for and run here, with no word of any other', async () => {
    events.row(row())
    events.row(row('guests', { guest: 'kim' } as unknown as Partial<AgentView>))
    await stops(limit(), row('guests', { guest: 'kim' } as unknown as Partial<AgentView>), async () => {})
    events.read(row('guests'), [], limit())
    events.row(row('ended')); events.gone('ended'); events.gone('nobody')
    const agents = [{ id: 'one', account: 'Work' }]
    expect(await ask({ agents: ['one', 'one', 'guests', 'ended', 'nobody', '', 5, null, { id: 'one' }], after: 900 })).toEqual({ labels: true, cursor: 0, agents, events: [] })
    expect(await ask({ agents: 'all' })).toEqual({ labels: true, cursor: 0, agents, events: [] })
    expect(await ask({ agents: [] })).toEqual({ labels: true, cursor: 0, agents: [], events: [] })
    // One that is a guest's from then on.
    events.row(row('one', { guest: 'kim' } as unknown as Partial<AgentView>))
    expect((await ask({ agents: 'all' })).agents).toEqual([])
    expect(looked.flat()).toEqual(['one'])
  })

  it.each<unknown>([null, 'one', {}, true, Array.from({ length: 129 }, (_, i) => `agent-${i}`)])('can not be %j', async (agents) => {
    expect(await ask({ agents })).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('that are named are read first, all of them by memory', async () => {
    events.row(row())
    look = async () => { void stops(credits()) }
    expect(await its()).toMatchObject({ limit: { window: 'other' } })
    look = async () => { events.read(row(), [line('user', NOW + 1)], null) }
    expect((await ask({ agents: 'all' })).agents[0]).toHaveProperty('limit')
    expect(await its()).not.toHaveProperty('limit')
    expect(looked).toEqual([['one'], ['one']])
  })

  it('on no account of the person\'s have none, and one that has not begun says nothing of it', async () => {
    events.row(row('shell', { engine: 'terminal' }))
    events.row(row('grid', { grid: {} } as Partial<AgentView>))
    events.row(row('gateway', { gateway: {} } as Partial<AgentView>))
    events.row(onto('elsewhere', 'elsewhere'))
    events.row(row('new', { claudeHome: null, transcriptPath: null }))
    events.row(row('new codex', { engine: 'codex', codexHome: null, transcriptPath: null }))
    events.row(row('default', { claudeHome: null, transcriptPath: join(folder('.claude'), 'projects', 'p', '1.jsonl') }))
    events.read(row('shell', { engine: 'terminal' }), [line('user', NOW)], null)
    expect((await ask({ agents: 'all' })).agents).toEqual([
      { id: 'shell', account: null }, { id: 'grid', account: null }, { id: 'gateway', account: null }, { id: 'elsewhere', account: null },
      { id: 'new' }, { id: 'new codex' }, { id: 'default', account: 'System default' },
    ])
  })

  it('whose folder does not answer are there without their account, with their limit, and one line until it does', async () => {
    const home2 = folder('elsewhere')
    disk.silent = home2
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    events.row(onto('elsewhere'))
    let answer: LabelledAgent | undefined, isOver = false
    void stops(limit(), onto('elsewhere'), async () => {}).then(() => { isOver = true })
    void its().then((it) => { answer = it })
    // Every folder on the way may be asked first, and the time of the one that does not answer begins only after them.
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
      expect([!!answer, isOver]).toEqual([true, true])
    }, { timeout: 15_000, interval: 1 })
    expect(answer).toEqual({ id: 'one', limit: { window: '5h', resetsAt: NOW + HOUR, next: null } })
    await its()
    expect(lines).toEqual(["agent's account not found · ETIMEDOUT"])
    disk.silent = ''
    disk.answer()
    await vi.waitFor(async () => expect(await its()).toMatchObject({ account: null }), 15_000)
    expect(lines).toHaveLength(1)
  })

  it('have their account by its name as it is now, and one that was taken off has none to tell', async () => {
    events.row(row())
    says({ show: 'moving', from: id('work'), to: id('spare') })
    events.row(onto('spare'))
    await ends({ show: 'moved', from: id('work'), to: id('spare') })
    await store.rename(id('work'), 'Home')
    await store.rename(id('spare'), 'planted@example.invalid')
    expect(await its()).toMatchObject({ account: 'Account 2', lastSwitch: { from: 'Home', to: 'Account 2', account: 'Account 2' } })
    await store.remove(id('work'))
    expect(await its()).toMatchObject({ account: 'Account 2', lastSwitch: { from: 'Unknown account' } })
    // The folder it runs in is an account of the person's only now.
    events.row(onto('late', 'two'))
    expect(await its('two')).toEqual({ id: 'two', account: null })
    await store.add('claude', folder('late'))
    expect(await its('two')).toEqual({ id: 'two', account: 'Account 3' })
  })

  it('can not be told while the accounts cannot be read: an error, and no word of none', async () => {
    const accounts = join(root, 'data', 'accounts.json')
    rmSync(accounts)
    mkdirSync(accounts)
    store = createAccountStore(join(root, 'data'), { now: () => now, home, env: async () => ({}) })
    events = createEvents({
      store, home, env: async () => ({}), now: () => now, log: () => {}, identity: () => ({ state: 'unknown' }), switcher: { state: () => null, by: () => null, waits: () => null },
      candidates: async () => [], heardNow: async () => true, lookNow: async () => true,
    })
    events.row(row())
    await expect(ask()).rejects.toThrow('accounts.json could not be read')
    rmSync(accounts, { recursive: true })
    expect(await its()).toEqual({ id: 'one', account: 'Account 1' })
  })

  it('of 200 are under 20 KB, and no file is asked for them', async () => {
    for (let i = 0; i < 200; i++) events.row(onto(i % 2 ? 'work' : 'spare', `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`))
    await ask({ agents: 'all' })
    disk.asks = 0
    const answer = await ask({ agents: 'all' })
    expect([answer.agents.length, disk.asks, looked]).toEqual([200, 0, []])
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(20 * 1024)
  })

  it('have no email, organization, id, key or folder in them, nor has a line', async () => {
    await store.rename(id('spare'), 'planted@example.invalid')
    events.row(row())
    await stops(limit(), row(), async () => { await work(limit())(); says({ show: 'moving', stop: 'planted-stop', from: id('work'), to: id('spare') }, 'auto') })
    const answers = [await ask({ after: 0 }), await ask({ agents: 'all' }), await ask({ agents: ['planted'] }), await ask({ agents: 'planted' })]
    writeFileSync(join(root, 'data', 'planted'), '')
    await ends({ show: 'moved', stop: 'planted-stop', from: id('work'), to: id('spare') }, 'auto')
    answers.push(await ask({ after: 1 }), await ask({ agents: 'all' }))
    const text = JSON.stringify(answers) + lines.join('\n')
    expect(answers[0].agents[0]).toMatchObject({ limit: { window: '5h' }, switching: { to: 'Account 2' } })
    expect(text).not.toMatch(/planted|@|example|account-events-/i)
    for (const secret of [X, Y, W, id('work'), id('spare'), id('default')]) expect(text).not.toContain(secret)
  })
})
