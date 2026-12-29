import { isDeepStrictEqual } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError, openDaemon, type Daemon } from '../agentClient/daemon.js'
import type { AgentLife, AgentView, FollowOptions } from '../core/api.js'
import { TOOL_WATCH_MAX_AGENTS } from '../core/toolWatches.js'
import type { ProcessRow } from '../lib/processTable.js'
import { fakeCore } from '../testing/fakeCore.js'
import { FOLLOWED_MAX, LOOK_AFTER_MS, LOOK_EVERY_MS, LOOKS_AT_ONCE, START_GAP_MS, startBackground, WATCH_MAX } from './background.js'

// The real one reaches this computer's daemon: never in a test.
vi.mock('../agentClient/daemon.js', async (original) => ({
  ...await original<typeof import('../agentClient/daemon.js')>(),
  openDaemon: vi.fn(async () => { throw Object.assign(new Error('down'), { code: 'DAEMON_UNREACHABLE' }) }),
  whereFor: () => ({ port: 1, dataDir: '/data', machineId: 'm' }),
}))

type Watch = NonNullable<Daemon['watch']>
/** A line that was opened: whom it follows, if anyone, and how its daemon tells it. */
interface Line { ids: string[][]; options: unknown; closed: boolean; heard?: Parameters<Watch>[1]; lost?: Parameters<Watch>[2] }

/** The daemon: each agent's state in its list, and what its `inspect` says. */
let states: Map<string, string | null>, screens: Map<string, Record<string, unknown> | Error>
/** How long it takes over a list and an inspect, whether its list fails, and whether it is there at all. */
let listTakes: number, lookTakes: number, listFails: boolean, down: boolean
let table: ProcessRow[] | null, tables: number
let lines: Line[], asked: string[], requests: unknown[], starts: number[], underWay: number, most: number
let published: { row: AgentView; fields: Record<string, unknown> }[], logged: string[]
let followed: FollowOptions | undefined, heard: (event: AgentLife) => void, back: () => void

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** Past the list, which may come a gap after the look before it, and the look that follows it. */
const settled = () => after(START_GAP_MS + LOOK_AFTER_MS + 100)
const takes = (ms: number) => ms ? new Promise<void>((resolve) => { setTimeout(resolve, ms) }) : undefined

async function open(): Promise<Daemon> {
  if (down) throw new AgentClientError('DAEMON_UNREACHABLE', 'no daemon at /made/up/socket')
  const line: Line = { ids: [], options: undefined, closed: false }
  lines.push(line)
  return {
    machineId: 'm', close: () => { line.closed = true },
    async request(type, payload = {}) {
      if (line.closed) throw new AgentClientError('DISCONNECTED', 'closed')
      requests.push([type, payload])
      if (type === 'agents_list') {
        asked.push('list')
        if (listFails) throw new AgentClientError('TIMEOUT', 'not in time')
        const agents = [...states].map(([id, state]) => ({ id, activity: state && { state } }))
        await takes(listTakes)
        return { agents }
      }
      const agentId = payload.agentId as string
      asked.push(`look ${agentId}`)
      starts.push(performance.now())
      most = Math.max(most, ++underWay)
      // As its screen was when it was read.
      const screen = screens.get(agentId) ?? { error: 'AGENT_CHANGED', message: 'made-up words' }
      await takes(lookTakes)
      underWay--
      if (screen instanceof Error) throw screen
      return screen
    },
    async watch(ids, told, lost, options) {
      Object.assign(line, { heard: told, lost, options })
      line.ids.push(ids)
      return true
    },
  }
}

let pids: Map<string, number>
const pidOf = (agentId: string): number => pids.get(agentId) ?? pids.set(agentId, 1_000 * (pids.size + 1)).get(agentId)!
const agent = (agentId: string, engine = 'codex', over: Partial<AgentView> = {}) => ({
  agentId, engine, sessionId: `s-${agentId}`, registeredAt: Date.UTC(2026, 11, 24), frameEpoch: 'core:1',
  processIdentity: { pid: pidOf(agentId), executable: engine, startMarker: 'then' }, ...over,
}) as unknown as AgentView
/** The process table of these Claude Codes, each with so many commands. */
const running = (counts: Record<string, number>): ProcessRow[] => Object.entries(counts).flatMap(([agentId, count]) => [
  { pid: pidOf(agentId), parentPid: 1, executable: 'claude', startMarker: 'then', args: 'claude' },
  ...Array.from({ length: count }, (_, i) => ({ pid: pidOf(agentId) + i + 1, parentPid: pidOf(agentId), executable: '/bin/zsh', startMarker: 'later',
    args: "/bin/zsh -c source '/made/up/shell-snapshots/snapshot-zsh-1.sh' && eval 'made-up-command' && pwd -P" })),
])

const idle = (count: number) => ({ activity: 'idle', background: { count } })
const shown = (count: number) => ({ background: { count } })

function start(agents: AgentView[], platform: NodeJS.Platform = 'darwin') {
  const core = fakeCore({ agents: {
    follow: (listener, options) => {
      heard = listener
      followed = options
      for (const session of agents) listener({ kind: 'running', session })
      return () => {}
    },
    publishFrame: (row, fields) => { published.push({ row, fields }) },
  } })
  return startBackground(core, {
    open, platform, rows: async () => { tables++; return table }, reconnected: (listener) => { back = listener }, log: (line) => { logged.push(line) },
  })
}
/** Started with this agent idle, after its first look; what was asked for that is forgotten. */
async function resting(session: AgentView, screen: Record<string, unknown> = idle(0)): Promise<void> {
  states.set(session.agentId, 'idle')
  screens.set(session.agentId, screen)
  start([session])
  await settled()
  asked = []; tables = 0
}

/** What the row of [agentId] was given, the same twice in a row once: its publisher sends no field twice. */
const said = (agentId: string) => published.filter(({ row }) => row.agentId === agentId).map(({ fields }) => fields)
  .filter((fields, i, all) => !isDeepStrictEqual(fields, all[i - 1]))
const tell = (agentId: string, type: string, payload: Record<string, unknown> = {}): void => {
  for (const line of lines) if (!line.closed && line.ids.at(-1)?.includes(agentId)) line.heard!(agentId, { type, payload })
}
const works = (agentId: string) => tell(agentId, 'agent_activity', { state: 'working' })
const ends = (agentId: string) => tell(agentId, 'turn_ended')
const prompted = (agentId: string) => tell(agentId, 'user_message')
/** The lines whose agents are followed, and those the looks are asked on. */
const watches = () => lines.filter(({ ids }) => ids.length)
const asking = () => lines.filter(({ ids }) => !ids.length)

beforeEach(() => {
  vi.useFakeTimers()
  states = new Map(); screens = new Map(); pids = new Map()
  listTakes = 0; lookTakes = 0; listFails = false; down = false; table = []; tables = 0
  lines = []; asked = []; requests = []; starts = []; underWay = 0; most = 0; published = []; logged = []
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('what an agent still runs, after its turn', () => {
  it('looks once, 2 s after the turn ended, and publishes the count', async () => {
    await resting(agent('a'))
    screens.set('a', idle(1))
    works('a')
    for (let i = 0; i < 3; i++) { ends('a'); await after(600) }
    // 2 s after the last of them.
    await after(LOOK_AFTER_MS - 601)
    expect(asked).toEqual([])
    await after(1)
    expect(asked).toEqual(['look a'])
    expect(requests).toEqual([['agents_list', {}], ...Array(2).fill(
      ['agent_close', { agentId: 'a', sessionId: 's-a', createdAt: '2026-12-24T00:00:00.000Z', mode: 'inspect' }])])
    expect(said('a')).toEqual([{}, shown(1)])
    expect(followed).toEqual({ each: true, frames: true })
    expect(watches().map(({ ids, options }) => [ids, options])).toEqual([[[['a']], { turnsOnly: true }]])
  })

  it('publishes {} at 0, looks no more, and leaves no line open but the one that follows', async () => {
    await resting(agent('a'))
    expect(said('a')).toEqual([{}])
    expect(vi.getTimerCount()).toBe(0)
    expect(asking().length).toBeGreaterThan(0)
    expect(asking().every(({ closed }) => closed)).toBe(true)
    await after(10 * LOOK_EVERY_MS)
    expect(asked).toEqual([])
  })

  it('looks again each minute in Background, and says when one of two ended', async () => {
    await resting(agent('a'), idle(2))
    expect(said('a')).toEqual([shown(2)])
    screens.set('a', idle(1))
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(2), shown(1)])
    screens.set('a', idle(0))
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(2), shown(1), {}])
    expect(asked).toEqual(['look a', 'look a'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears at a kill in the engine\'s list, by the next look', async () => {
    table = running({ a: 1 })
    await resting(agent('a', 'claude'))
    expect(said('a')).toEqual([shown(1)])
    table = running({ a: 0 })
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(1), {}])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['codex', 'claude'])('clears as a turn of %s starts, and looks no more until its end', async (engine) => {
    table = running({ a: 1 })
    await resting(agent('a', engine), idle(1))
    works('a')
    expect(said('a')).toEqual([shown(1), {}])
    expect(vi.getTimerCount()).toBe(0)
    await after(10 * LOOK_EVERY_MS)
    expect([asked, tables]).toEqual([[], 0])
    ends('a')
    await after(LOOK_AFTER_MS)
    expect(said('a')).toEqual([shown(1), {}, shown(1)])
  })

  it('clears at a turn\'s end too: a short turn\'s start is never told, and a look meanwhile counted its own command', async () => {
    table = running({ a: 0 })
    await resting(agent('a', 'claude'))
    ends('a')
    await after(1_000)
    // The next turn starts, with a command in the foreground: a watch hears of it at its first beat, 5 s in.
    table = running({ a: 1 })
    await after(LOOK_AFTER_MS - 1_000)
    expect(said('a')).toEqual([{}, shown(1)])
    table = running({ a: 0 })
    ends('a')
    expect(said('a')).toEqual([{}, shown(1), {}])
    await after(LOOK_AFTER_MS)
    expect([tables, said('a')]).toEqual([2, [{}, shown(1), {}]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('looks again where a claim to work, or a question, ended with no turn: once the list says it is idle', async () => {
    await resting(agent('a'))
    screens.set('a', idle(1))
    works('a')
    tell('a', 'agent_activity', { state: 'idle' })
    await settled()
    expect(asked).toEqual(['list', 'look a'])
    expect(said('a')).toEqual([{}, shown(1)])
    // Answered in a turn, which goes on.
    works('a')
    states.set('a', 'working')
    tell('a', 'commander_question_close')
    await settled()
    expect(asked).toEqual(['list', 'look a', 'list'])
    expect(said('a')).toEqual([{}, shown(1), {}])
  })
})

describe('an answer that came too late', () => {
  it('is dropped when a turn started under it', async () => {
    await resting(agent('a'), idle(1))
    lookTakes = 500
    screens.set('a', idle(2))
    await after(LOOK_EVERY_MS)
    works('a')
    await after(LOOK_EVERY_MS)
    expect(asked).toEqual(['look a'])
    expect(said('a')).toEqual([shown(1), {}])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is dropped with the agent it was of', async () => {
    await resting(agent('a'))
    lookTakes = 500
    screens.set('a', idle(2))
    ends('a')
    await after(LOOK_AFTER_MS + 100)
    heard({ kind: 'ended', agentId: 'a' })
    await after(LOOK_EVERY_MS)
    expect(asked).toEqual(['look a'])
    expect(said('a')).toEqual([{}])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is dropped when a turn started under the list', async () => {
    listTakes = 500
    states.set('a', 'idle')
    start([agent('a')])
    await after(100)
    works('a')
    await settled()
    expect(asked).toEqual(['list'])
    expect(said('a')).toEqual([{}])
  })

  it('holds the next look of that agent back, so that it is never read twice at once', async () => {
    await resting(agent('a'))
    lookTakes = 3_000
    screens.set('a', idle(3))
    ends('a')
    await after(LOOK_AFTER_MS)
    works('a')
    ends('a')
    screens.set('a', idle(1))
    await after(2_900)
    expect(asked).toEqual(['look a'])
    await after(200)
    expect(asked).toEqual(['look a', 'look a'])
    await after(3_000)
    expect([most, said('a')]).toEqual([1, [{}, shown(1)]])
  })
})

describe('what was shown and no longer holds', () => {
  it.each<[string, Partial<AgentView>]>([
    ['conversation', { sessionId: 's-2' }],
    ['process', { processIdentity: { pid: 7, executable: 'codex', startMarker: 'now' } }],
    ['engine', { engine: 'agy' }],
  ])('clears when the pane has another %s, and looks there', async (_what, over) => {
    await resting(agent('a'), idle(1))
    heard({ kind: 'running', session: agent('a', 'codex', over) })
    expect(said('a')).toEqual([shown(1), {}])
    screens.set('a', idle(2))
    await settled()
    expect(asked).toEqual(['list', 'look a'])
    expect(said('a')).toEqual([shown(1), {}, shown(2)])
  })

  it('drops the look that was under way at the conversation before', async () => {
    await resting(agent('a'), idle(1))
    lookTakes = 500
    await after(LOOK_EVERY_MS)
    screens.set('a', idle(0))
    heard({ kind: 'running', session: agent('a', 'codex', { sessionId: 's-2' }) })
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(1), {}])
  })

  it('stays with an agent that is told of again, as with another title, and is given to its run of now', async () => {
    states.set('a', 'idle')
    screens.set('a', idle(1))
    const told = (over: Partial<AgentView>) => heard({ kind: 'running', session: agent('a', 'codex', { processIdentity: null, ...over }) })
    start([agent('a', 'codex', { processIdentity: null })])
    told({ title: 'one' })
    // Nothing is known of it yet, so nothing is said: what an earlier run left may be right.
    expect(published).toEqual([])
    await settled()
    asked = []
    told({ title: 'two', frameEpoch: 'core:2' })
    expect(published.at(-1)).toMatchObject({ row: { frameEpoch: 'core:2' }, fields: shown(1) })
    expect(said('a')).toEqual([shown(1)])
    await after(LOOK_EVERY_MS - 1_000)
    expect(asked).toEqual([])
  })

  it('goes with an engine that is not counted, whose agents are not followed', async () => {
    await resting(agent('a'), idle(1))
    heard({ kind: 'running', session: agent('b', 'opencode') })
    heard({ kind: 'running', session: agent('a', 'opencode') })
    await after(LOOK_EVERY_MS)
    expect(published.at(-1)).toMatchObject({ row: { engine: 'opencode' }, fields: {} })
    expect([asked, said('b'), vi.getTimerCount()]).toEqual([[], [], 0])
    expect(watches().map(({ ids, closed }) => [ids, closed])).toEqual([[[['a']], true]])
  })

  it('clears what an earlier run of the service left', async () => {
    states = new Map<string, string | null>([['none', 'idle'], ['works', 'working'], ['claude', 'working'], ['unread', 'unknown'], ['unbound', null]])
    screens.set('none', idle(0))
    start([agent('none'), agent('works'), agent('claude', 'claude'), agent('unread'), agent('unbound'), agent('unlisted')])
    await settled()
    for (const id of ['none', 'works', 'claude', 'unread', 'unbound', 'unlisted']) expect(said(id), id).toEqual([{}])
    expect(asked).toEqual(['list', 'look none'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('goes with an agent that ended: no look, no timer', async () => {
    await resting(agent('a'), idle(1))
    heard({ kind: 'ended', agentId: 'a' })
    heard({ kind: 'ended', agentId: 'never-told' })
    heard({ kind: 'stopped', agentId: 'a' })
    expect(vi.getTimerCount()).toBe(0)
    await after(LOOK_EVERY_MS)
    expect([asked, lines.every(({ closed }) => closed)]).toEqual([[], true])
    // Told of by a line that has not heard yet that it is gone.
    lines[0].heard!('a', { type: 'turn_ended', payload: {} })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a look that says nothing', () => {
  it.each<[string, Record<string, unknown> | Error]>([
    ['fails', new AgentClientError('TIMEOUT', 'not in time')], ['is refused', { error: 'AGENT_CHANGED' }],
    ['reads a draft', { activity: 'draft' }], ['reads nothing', { activity: 'unknown' }],
  ])('keeps what is shown when it %s, looks once more in a minute, then clears', async (_how, screen) => {
    await resting(agent('a'), idle(1))
    screens.set('a', screen)
    await after(LOOK_EVERY_MS)
    expect([asked, said('a')]).toEqual([['look a'], [shown(1)]])
    await after(LOOK_EVERY_MS)
    expect([asked, said('a')]).toEqual([['look a', 'look a'], [shown(1), {}]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('goes on once the next one says how many', async () => {
    await resting(agent('a'), idle(1))
    screens.set('a', { activity: 'unknown' })
    await after(LOOK_EVERY_MS)
    screens.set('a', idle(2))
    await after(LOOK_EVERY_MS)
    screens.set('a', { activity: 'unknown' })
    await after(LOOK_EVERY_MS)
    // The first of its own again.
    expect(said('a')).toEqual([shown(1), shown(2)])
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each(['working', 'needs_input'])('clears at once where it reads %s, and looks once more', async (activity) => {
    await resting(agent('a'), idle(1))
    screens.set('a', { activity })
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(1), {}])
    screens.set('a', idle(1))
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(1), {}, shown(1)])
  })

  it('is the same of a process table: one that is not read, and one without its engine', async () => {
    table = running({ a: 1 })
    await resting(agent('a', 'claude'))
    table = null
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([shown(1)])
    expect(logged).toEqual(['[background] look failed · TABLE_UNREAD'])
    table = []
    await after(LOOK_EVERY_MS)
    expect([tables, said('a')]).toEqual([2, [shown(1), {}]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is the same of the list: asked once more in a minute, and then what is left is cleared', async () => {
    listFails = true
    start([agent('a')])
    await settled()
    expect([asked, published]).toEqual([['list'], []])
    await after(LOOK_EVERY_MS)
    expect([asked, said('a')]).toEqual([['list', 'list'], [{}]])
    expect(vi.getTimerCount()).toBe(0)
    // Its next turn is looked at as any.
    screens.set('a', idle(1))
    ends('a')
    await settled()
    expect(said('a')).toEqual([{}, shown(1)])
  })
})

describe('many of them', () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `a${String(i).padStart(3, '0')}`)

  it.each([[0, 1], [5_000, LOOKS_AT_ONCE]])('50 idle at the start, each look %s ms: never more than %s at once, 250 ms between starts, each once', async (ms, atOnce) => {
    const ids = names(50)
    lookTakes = ms
    for (const id of ids) { states.set(id, 'idle'); screens.set(id, idle(0)) }
    start(ids.map((id) => agent(id)))
    await after(LOOK_EVERY_MS)
    expect(asked).toEqual(['list', ...ids.map((id) => `look ${id}`)])
    expect(most).toBe(atOnce)
    expect(Math.min(...starts.slice(1).map((at, i) => at - starts[i]))).toBe(START_GAP_MS)
    expect(ids.map((id) => said(id))).toEqual(ids.map(() => [{}]))
    // All on one line, which was closed after them.
    expect(asking().filter(({ closed }) => !closed)).toEqual([])
    expect(asking()).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('50 Claude Code in Background: one process table a minute, no inspect', async () => {
    const ids = names(50)
    table = running(Object.fromEntries(ids.map((id) => [id, 1])))
    for (const id of ids) states.set(id, 'idle')
    start(ids.map((id) => agent(id, 'claude')))
    await settled()
    expect(tables).toBe(1)
    expect(ids.map((id) => said(id))).toEqual(ids.map(() => [shown(1)]))
    await after(3 * LOOK_EVERY_MS)
    expect([tables, asked]).toEqual([4, ['list']])
  })

  it('Claude Codes whose turns ended apart share that table too, each after its own 2 s', async () => {
    states = new Map([['a', 'idle'], ['b', 'idle']])
    table = running({ a: 1, b: 1 })
    start([agent('a', 'claude'), agent('b', 'claude')])
    await after(1_000)
    ends('b')
    await after(1_100)
    expect([tables, said('a'), said('b')]).toEqual([1, [shown(1)], [{}]])
    await after(1_000)
    expect([tables, said('b')]).toEqual([2, [{}, shown(1)]])
    await after(3 * LOOK_EVERY_MS)
    expect(tables).toBe(5)
  })

  it('one that a table did not say waits its own minute for the next', async () => {
    states = new Map([['a', 'idle'], ['b', 'idle']])
    table = running({ a: 1, b: 0 })
    start([agent('a', 'claude'), agent('b', 'claude')])
    await settled()
    table = running({ b: 0 })
    await after(LOOK_EVERY_MS)
    ends('b')
    await settled()
    expect([tables, said('a')]).toEqual([3, [shown(1)]])
    await after(LOOK_EVERY_MS)
    expect([tables, said('a')]).toEqual([4, [shown(1), {}]])
  })

  it('follows 130 by two watches', async () => {
    const ids = names(130)
    start(ids.map((id) => agent(id)))
    await after(10)
    expect(WATCH_MAX).toBe(TOOL_WATCH_MAX_AGENTS)
    expect(watches().map(({ ids: [first] }) => first)).toEqual([ids.slice(0, WATCH_MAX), ids.slice(WATCH_MAX)])
    expect(logged).toEqual([])
  })

  it('follows the first 256 of 260, and says so once in the log', async () => {
    const ids = names(260), [first, ...rest] = ids
    start(ids.map((id) => agent(id)))
    await after(10)
    expect(watches().map(({ ids: [named] }) => named)).toEqual([ids.slice(0, WATCH_MAX), ids.slice(WATCH_MAX, FOLLOWED_MAX)])
    expect(logged).toEqual(['[background] more than 256 agents: the rest read Idle'])
    // What an earlier run may have shown of one that is now past them.
    expect(said(ids[259])).toEqual([{}])
    asked = []
    heard({ kind: 'running', session: agent(ids[259], 'codex', { sessionId: 's-2' }) })
    await settled()
    expect(asked).toEqual([])
    // One of them ends: the next takes its place, and is looked at.
    states.set(ids[256], 'idle')
    screens.set(ids[256], idle(1))
    heard({ kind: 'ended', agentId: first })
    heard({ kind: 'running', session: agent('one-more') })
    await settled()
    expect(watches().map(({ ids: named }) => named.at(-1))).toEqual([rest.slice(0, WATCH_MAX), rest.slice(WATCH_MAX, FOLLOWED_MAX)])
    expect(said(ids[256])).toEqual([{}, shown(1)])
    expect(logged).toHaveLength(1)
  })
})

describe('each engine', () => {
  it('Claude Code on Windows: by inspect, as its table can\'t tell its shells', async () => {
    states.set('a', 'idle')
    screens.set('a', idle(1))
    start([agent('a', 'claude')], 'win32')
    await settled()
    expect([asked, tables, said('a')]).toEqual([['list', 'look a'], 0, [shown(1)]])
  })

  it('Codex and Antigravity: the count and `waits` as inspect gave them', async () => {
    states = new Map([['codex', 'idle'], ['agy', 'working']])
    screens.set('codex', idle(3))
    screens.set('agy', { activity: 'working', background: { count: 2, waits: true } })
    start([agent('codex'), agent('agy', 'agy')])
    await settled()
    await after(START_GAP_MS)
    expect([said('codex'), said('agy')]).toEqual([[shown(3)], [{ background: { count: 2, waits: true } }]])
    expect(tables).toBe(0)
  })

  it('looks at a working Antigravity each minute, and at no working Claude Code or Codex', async () => {
    states = new Map([['claude', 'working'], ['codex', 'working'], ['agy', 'working']])
    screens.set('agy', { activity: 'working' })
    start([agent('claude', 'claude'), agent('codex'), agent('agy', 'agy')])
    await settled()
    expect(asked).toEqual(['list', 'look agy'])
    await after(3 * LOOK_EVERY_MS)
    expect([asked, tables]).toEqual([['list', ...Array(4).fill('look agy')], 0])
    expect(said('agy')).toEqual([{}])
  })

  it('an Antigravity seen to wait before its turn\'s first beat keeps the word then: looked at 2 s later, and each minute', async () => {
    const waits = { background: { count: 1, waits: true } }
    await resting(agent('a', 'agy'), { activity: 'working', ...waits })
    works('a')
    expect(said('a')).toEqual([waits])
    await after(LOOK_AFTER_MS - 1)
    expect(asked).toEqual([])
    await after(1)
    expect(asked).toEqual(['look a'])
    await after(LOOK_EVERY_MS - 1)
    expect(asked).toEqual(['look a'])
    await after(1)
    expect([asked, said('a')]).toEqual([['look a', 'look a'], [waits]])
  })

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['cleared', { activity: 'working' }, {}],
    ['updated', { activity: 'working', background: { count: 2, waits: true } }, { background: { count: 2, waits: true } }],
  ])('what an Antigravity\'s last turn left is %s by the look 2 s after its next one is told', async (_how, screen, then) => {
    await resting(agent('a', 'agy'), idle(1))
    screens.set('a', screen)
    works('a')
    await after(LOOK_AFTER_MS - 1)
    expect([asked, said('a')]).toEqual([[], [shown(1)]])
    await after(1)
    expect([asked, said('a')]).toEqual([['look a'], [shown(1), then]])
  })

  it('and where that look fails it stays, with no `waits`, until the one a minute later', async () => {
    await resting(agent('a', 'agy'), idle(1))
    screens.set('a', new AgentClientError('TIMEOUT', 'not in time'))
    works('a')
    await after(LOOK_AFTER_MS)
    expect([asked, said('a')]).toEqual([['look a'], [shown(1)]])
    await after(LOOK_EVERY_MS)
    expect([asked, said('a')]).toEqual([['look a', 'look a'], [shown(1), {}]])
  })

  it('a waiting Antigravity that is told working again keeps its count: it is no new turn', async () => {
    states.set('a', 'working')
    screens.set('a', { activity: 'working', background: { count: 1, waits: true } })
    start([agent('a', 'agy')])
    await settled()
    works('a')
    works('a')
    await after(LOOK_EVERY_MS - 1_000)
    expect([asked, said('a')]).toEqual([['list', 'look a'], [{ background: { count: 1, waits: true } }]])
  })

  it('a waiting Antigravity told working before the list answers is looked at, not cleared', async () => {
    listTakes = 500
    screens.set('a', { activity: 'working', background: { count: 1, waits: true } })
    start([agent('a', 'agy')])
    await after(100)
    works('a')
    await settled()
    expect([asked, said('a')]).toEqual([['list', 'look a'], [{ background: { count: 1, waits: true } }]])
  })

  it('a waiting Antigravity that woke: {} at the next look', async () => {
    states.set('a', 'working')
    screens.set('a', { activity: 'working', background: { count: 1, waits: true } })
    start([agent('a', 'agy')])
    await settled()
    screens.set('a', { activity: 'working' })
    await after(LOOK_EVERY_MS)
    expect(said('a')).toEqual([{ background: { count: 1, waits: true } }, {}])
    // Its wait of a minute later is seen as the first was, and its end is any turn's.
    screens.set('a', { activity: 'working', background: { count: 0 } })
    await after(LOOK_EVERY_MS)
    expect(vi.getTimerCount()).toBe(1)
    screens.set('a', idle(0))
    ends('a')
    await after(LOOK_AFTER_MS)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a waiting Antigravity given a prompt in its open turn is looked at 2 s later, then each minute', async () => {
    const waits = { background: { count: 1, waits: true } }
    states.set('a', 'working')
    screens.set('a', { activity: 'working', ...waits })
    start([agent('a', 'agy')])
    await settled()
    asked = []
    screens.set('a', { activity: 'working', background: { count: 0 } })
    prompted('a')
    await after(LOOK_AFTER_MS - 1)
    expect([asked, said('a')]).toEqual([[], [waits]])
    await after(1)
    expect([asked, said('a')]).toEqual([['look a'], [waits, {}]])
    await after(LOOK_EVERY_MS - 1)
    expect(asked).toEqual(['look a'])
    await after(1)
    expect(asked).toEqual(['look a', 'look a'])
  })

  it('a prompt while an Antigravity is looked at drops that answer, and it is looked at 2 s after the prompt', async () => {
    const waits = { background: { count: 1, waits: true } }
    states.set('a', 'working')
    screens.set('a', { activity: 'working', ...waits })
    start([agent('a', 'agy')])
    await settled()
    asked = []
    // Read before the prompt, and answered after it.
    screens.set('a', { activity: 'working', background: { count: 2, waits: true } })
    lookTakes = 500
    await after(LOOK_EVERY_MS)
    const [before] = starts.slice(-1)
    expect(asked).toEqual(['look a'])
    prompted('a')
    const at = performance.now()
    screens.set('a', { activity: 'working', background: { count: 0 } })
    await after(LOOK_AFTER_MS - 1)
    expect([asked, said('a')]).toEqual([['look a'], [waits]])
    await after(501)
    expect([asked, said('a')]).toEqual([['look a', 'look a'], [waits, {}]])
    expect(starts.slice(-2)).toEqual([before, at + LOOK_AFTER_MS])
  })

  it('a prompt has no working Claude Code or Codex looked at, nor an Antigravity at rest', async () => {
    states = new Map([['claude', 'working'], ['codex', 'working'], ['agy', 'idle']])
    screens.set('agy', idle(0))
    start([agent('claude', 'claude'), agent('codex'), agent('agy', 'agy')])
    await settled()
    asked = []
    for (const id of states.keys()) prompted(id)
    expect(vi.getTimerCount()).toBe(0)
    await after(2 * LOOK_EVERY_MS)
    expect([asked, tables]).toEqual([[], 0])
  })
})

describe('the daemon', () => {
  it('starts over when the core is back: the list, then looks', async () => {
    await resting(agent('a'), idle(2))
    down = true
    for (const line of lines) if (!line.closed) line.lost!(new AgentClientError('DISCONNECTED', 'gone'))
    // Past the tries of the line by itself.
    await after(LOOK_EVERY_MS - 1_000)
    expect([asked, said('a')]).toEqual([[], [shown(2)]])
    down = false
    screens.set('a', idle(0))
    back()
    await settled()
    expect([asked, said('a')]).toEqual([['list', 'look a'], [shown(2), {}]])
  })

  it('a line that failed is let go of: the next look opens another, which a late failure of the first leaves alone', async () => {
    states = new Map([['a', 'idle'], ['b', 'idle'], ['c', 'idle']])
    screens = new Map<string, Record<string, unknown> | Error>([
      ['a', new AgentClientError('TIMEOUT', 'not in time')], ['b', new AgentClientError('TIMEOUT', 'not in time')], ['c', idle(1)]])
    lookTakes = 400
    start([agent('a'), agent('b'), agent('c')])
    // The second look starts before the first fails, and fails while the third is under way.
    await after(LOOK_AFTER_MS + 2 * START_GAP_MS + 200)
    expect(asked).toEqual(['list', 'look a', 'look b', 'look c'])
    expect(asking().map(({ closed }) => closed)).toEqual([true, true, false])
    await after(400)
    expect(said('c')).toEqual([shown(1)])
    expect(asking().map(({ closed }) => closed)).toEqual([true, true, true])
  })

  it('a look for which no line opens is one that fails, and the next opens one', async () => {
    await resting(agent('a'), idle(1))
    down = true
    await after(LOOK_EVERY_MS)
    const before = asking().length
    down = false
    await after(LOOK_EVERY_MS)
    expect([asking().length, asked]).toEqual([before + 1, ['look a']])
    expect(said('a')).toEqual([shown(1)])
  })

  it('logs a code, never a command, a path or a name, and the same one once until a look went well', async () => {
    await resting(agent('a'), idle(1))
    const failing = async (screen: Record<string, unknown> | Error) => {
      screens.set('a', screen)
      ends('a')
      await after(LOOK_AFTER_MS + LOOK_EVERY_MS)
    }
    await failing(new AgentClientError('TIMEOUT', 'made-up-command in /made/up/folder'))
    await failing({ error: 'AGENT_CHANGED', message: 'made-up-command in /made/up/folder' })
    await failing({ error: 'made-up-command in /made/up/folder' })
    await failing(idle(0))
    await failing({ error: 'made-up-command in /made/up/folder' })
    expect(logged).toEqual([
      '[background] look failed · AgentClientError TIMEOUT', '[background] look failed · AGENT_CHANGED',
      '[background] look failed · Error', '[background] look failed · Error',
    ])
  })

  it('answers no request, and does nothing on a core without its doors', async () => {
    expect(startBackground(fakeCore(), { open })).toEqual({})
    states.set('a', 'working')
    const core = fakeCore({ agents: { follow: (listener) => { listener({ kind: 'running', session: agent('a') }); return () => {} } } })
    expect(startBackground(core, { open })).toEqual({})
    await settled()
    expect([asked, logged]).toEqual([['list'], []])
  })

  it('is this computer\'s own unless a test gives one', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    startBackground(fakeCore({ agents: { follow: (listener) => { listener({ kind: 'running', session: agent('a') }); return () => {} } } }))
    await after(10)
    expect(vi.mocked(openDaemon).mock.calls.at(-1)).toEqual([{ port: 1, dataDir: '/data', machineId: 'm' }])
    expect(warned.mock.calls).toEqual([['[background] turns not followed · DAEMON_UNREACHABLE']])
  })
})
