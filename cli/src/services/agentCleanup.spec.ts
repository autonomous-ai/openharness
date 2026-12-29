import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentLife } from '../core/agentLife.js'
import { createAgentClosing, type ClosingDeps } from '../core/agents/close.js'
import { emptyPorts } from '../core/api.js'
import { backgroundCommands } from '../lib/backgroundCommands.js'
import type { AgentCloseResult } from '../lib/closeAgentService.js'
import type { RegisteredSession } from '../lib/registry.js'
import { fakeCore } from '../testing/fakeCore.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { Ledger, ledgerPath, type Told } from '../agentClient/ledger.js'
import { env } from '../config/env.js'
import { MessageError } from '../messages/model.js'
import { messagesRpc, NotSentError, refusalOf } from '../messages/rpc.js'
import { ACROSS_MS, ASK_AGAIN_MS, BACKGROUND_CLOSE_MS, CASCADE_RETRY_MS, CASCADE_TRIES, createAgentCleanup, FORGET_LOCK_WAIT_MS, HANDLED_MAX, IDLE_CLOSE_MS, JOINED_MAX, LOOK_EVERY_MS, SKIP_AWAY_MS, START_ASK_AGAIN_LOOKS, START_ASK_COMPUTERS_MAX, START_ASK_IDS_MAX, startAgentCleanup, TELL_CHILDREN_MAX, TELL_COMPUTERS_MAX, TELL_QUEUE_MAX, type AgentCleanupDeps } from './agentCleanup.js'
import { processLockIdentity } from '../lib/processLiveness.js'
import { KEPT_STARTER_MS, keepStarters, keptStartersPath, readKeptStarters } from '../lib/keptStarters.js'
import { joinedPath } from '../lib/startedChildren.js'
import { addStarterStop, starterStopsPath, type StarterStop } from '../lib/starterStops.js'

// Pass-through, recording each call that opens, writes or renames a file by its name; and, apart, each whole read.
const disk = vi.hoisted(() => ({ events: [] as string[][], reads: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    readFileSync: ((...args: unknown[]) => { disk.reads.push(String(args[0])); return Reflect.apply(actual.readFileSync, undefined, args) }) as typeof actual.readFileSync,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.events.push(['open', String(args[0])]); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { disk.events.push(['write', String(args[0])]); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(['rename', String(args[0]), String(args[1])]); return actual.renameSync(...args) },
  }
})
// The real default reaches this computer's daemon, and through it the person's other computers: never in a test.
vi.mock('../messages/rpc.js', async (original) => ({ ...await original<typeof import('../messages/rpc.js')>(), messagesRpc: vi.fn() }))
/** The calls that named [file] itself; a fresh temporary name beside it (`<file>.<pid>.<uuid>.tmp`) shown as `<tmp>`. */
const touching = (file: string) => disk.events.filter((event) => event.includes(file)).map((event) => event.map((name) =>
  name.startsWith(`${file}.${process.pid}.`) && /^[0-9a-f-]{36}\.tmp$/.test(name.slice(`${file}.${process.pid}.`.length)) ? '<tmp>' : name))

const NOW = Date.parse('2026-10-12T12:00:00Z')
const MIN = 60_000

const row = (agentId: string, over: Partial<RegisteredSession> = {}) =>
  ({ agentId, sessionId: `s-${agentId}`, defaultName: agentId, registeredAt: NOW - 2 * IDLE_CLOSE_MS, ...over }) as RegisteredSession
/** A harness another agent started: `lead` here, unless said. */
const kid = (agentId: string, over: Partial<RegisteredSession> = {}) => row(agentId, { startedBy: 'agent', parentAgentId: 'lead', ...over })

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-cleanup-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); vi.restoreAllMocks() })

/** The cleanup on a fake core: [sessions] are the live agents, [quietFor] how long ago each last moved. */
function setup(sessions: RegisteredSession[], quietFor: Record<string, number | null> = {}, over: AgentCleanupDeps & { refuse?: Record<string, AgentCloseResult> } = {}) {
  let clock = NOW
  const closeStarted = vi.fn(async (agentId: string, _mode: 'idle' | 'now', _pastCeiling?: boolean): Promise<AgentCloseResult> => {
    const refused = over.refuse?.[agentId]
    if (refused) return refused
    sessions.splice(sessions.findIndex((s) => s.agentId === agentId), 1)
    return { closed: true }
  })
  const lastActivity = vi.fn(async (agentId: string) => {
    const quiet = quietFor[agentId]
    return quiet === null ? null : clock - (quiet ?? 0)
  })
  // What happens to agents, as the core tells whoever follows them (core/agentLife.ts): a stop, once it is done.
  const hub = createAgentLife({ live: () => [], notify: () => true, hears: {} })
  const core = fakeCore({
    dataDir: dir,
    agents: {
      follow: hub.follow,
      live: vi.fn(() => [...sessions]),
      resolve: vi.fn((id: string) => sessions.find((s) => s.agentId === id || s.sessionId === id)),
      closeStarted, lastActivity,
    },
  })
  const log = vi.fn()
  let tick: (() => void) | null = null
  const waited: number[] = []
  // Every other computer hears a stop, and says none of the starters asked of it stopped: no spec opens a socket.
  const ask = vi.fn(async (_machineId: string, payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
    (payload.action === 'starters_live' ? { stopped: [] } : { heard: true }))
  // The starters file's watch, fired by hand: no spec holds a real one.
  let changed: (() => void) | null = null
  const watch = vi.fn((_path: string, heard: () => void) => { changed = heard; return () => { changed = null } })
  const cleanup = createAgentCleanup(core, { now: () => clock, log, every: (_ms, run) => { tick = run; return () => { tick = null } },
    wait: async (ms) => { waited.push(ms) }, ask, watch, ...over })
  return { cleanup, core, closeStarted, lastActivity, log, waited, ask, watch, fire: () => changed!(), watching: () => changed !== null, hub,
    stopped: hub.stopped, advance: (ms: number) => { clock += ms }, tick: () => tick }
}

/** Lets the closes a notice started finish. */
const settle = () => new Promise((done) => setTimeout(done, 0))

describe('closing the harnesses a closed harness started', () => {
  it('hears only a stop: a purge, a pane taken or a run closes nothing, nor a stop once it is stopped', async () => {
    const { cleanup, closeStarted, hub } = setup([kid('a')])
    hub.purged('lead', ['s-lead'])
    hub.taken('lead', row('next'))
    hub.running(row('lead'))
    await settle()
    expect(closeStarted).not.toHaveBeenCalled()
    cleanup.port.stop()
    hub.stopped('lead')
    await settle()
    expect(closeStarted).not.toHaveBeenCalled()
    // A core that lends no following: nothing to hear, nothing to stop hearing.
    expect(() => createAgentCleanup(fakeCore({ dataDir: dir }), { every: () => () => {} }).port.stop()).not.toThrow()
  })

  it('closes them now, working or not, with one line each, and only those another agent started there', async () => {
    // The starter itself is gone: it was closed.
    const sessions = [kid('a'), kid('b'), kid('other', { parentAgentId: 'someone' }), row('mine', { parentAgentId: 'lead' })]
    const { cleanup, stopped, closeStarted, log } = setup(sessions)
    stopped('lead')
    await settle()
    expect(closeStarted.mock.calls).toEqual([['a', 'now'], ['b', 'now']])
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed a: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] closed b: the harness that started it was closed. Its conversation is kept.',
    ])
    expect(sessions.map((s) => s.agentId)).toEqual(['other', 'mine'])
  })

  // `harness new --tab` gives the core no starter, so no window opens the new one beside it: only the ledger says whose it is.
  it('closes one it started in another tab too, which only the ledger says it started (#5656)', async () => {
    const ledger = new Ledger(ledgerPath(dir))
    const startedBy = (by: string, agentId: string) => ledger.append({ at: NOW, depth: 1, by: { machineId: 'm1', agentId: by, name: by, engine: 'claude' },
      child: { machineId: 'm1', agentId, name: agentId } })
    startedBy('lead', 'elsewhere')
    startedBy('someone', 'theirs')
    startedBy('lead', 'joined')
    const alone = { parentAgentId: undefined }
    const sessions = [kid('elsewhere', alone), kid('theirs', alone), kid('unknown', alone), kid('joined', alone), row('mine')]
    const { cleanup, stopped, closeStarted } = setup(sessions)
    cleanup.port.typed('joined')
    stopped('lead')
    await settle()
    expect(closeStarted.mock.calls).toEqual([['elsewhere', 'now']])
    expect(sessions.map((s) => s.agentId)).toEqual(['theirs', 'unknown', 'joined', 'mine'])
  })

  // As every other reader of the ledger takes it (`parentOf`), and as the core's row names only a starter on this machine.
  it('closes none by an older line, nor by one that names a starter on another computer (#5656)', async () => {
    const ledger = new Ledger(ledgerPath(dir))
    const startedBy = (machineId: string, by: string, agentId: string) => ledger.append({ at: NOW, depth: 1, by: { machineId, agentId: by, name: by, engine: 'claude' },
      child: { machineId: 'm1', agentId, name: agentId } })
    startedBy('m1', 'lead', 'handed')
    startedBy('m1', 'someone', 'handed')
    startedBy('m2', 'lead', 'away')
    const { stopped, closeStarted, log } = setup([kid('handed', { parentAgentId: undefined }), kid('away', { parentAgentId: undefined })])
    stopped('lead')
    await settle()
    expect(closeStarted).not.toHaveBeenCalled()
    // The line names `lead` on m2 as the starter of one on m1, so m1 is told as another computer (#5693). A starter's id
    // is unique, so a real ledger never names one starter on two computers.
    expect(log.mock.calls).toEqual([['[agent-cleanup] told 1 other computer']])
  })

  // The core says when the record a close saved holds no conversation (lib/closeAgentService.ts `withoutConversation`):
  // the line said "Its conversation is kept." of a Codex that never bound one (docs/plans/2026-11-16-codex-help-race-design.md).
  it('says none was kept of one that had not started a conversation, and that it is kept of any other', async () => {
    const sessions = [kid('unbound'), kid('bound')]
    const { cleanup, closeStarted, log } = setup(sessions)
    closeStarted.mockImplementationOnce(async () => { sessions.splice(0, 1); return { closed: true, withoutConversation: true } })
    await cleanup.closeStartedBy('lead')
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed unbound: the harness that started it was closed. It had not started a conversation, so none was kept.',
      '[agent-cleanup] closed bound: the harness that started it was closed. Its conversation is kept.',
    ])
    expect(sessions).toEqual([])
  })

  it('closes nothing once its starter is back, and once for two notices of one stop', async () => {
    // Its starter resumed while the notice was held for a process that was down: its harnesses are its again.
    const back = setup([row('lead'), kid('a')])
    back.stopped('lead')
    await settle()
    expect(back.closeStarted).not.toHaveBeenCalled()
    // Back between tries: the one left open is its again, kept for no look and said nowhere.
    const sessions = [kid('a')]
    const between = setup(sessions, {}, { refuse: { a: { error: 'CLOSE_FAILED' } }, wait: async () => { sessions.push(row('lead')) } })
    between.stopped('lead')
    await settle()
    between.tick()!()
    await settle()
    expect(between.closeStarted.mock.calls).toEqual([['a', 'now']])
    expect(between.log).not.toHaveBeenCalled()
    // Two stops of one harness tell this twice.
    const twice = setup([kid('a')])
    twice.stopped('lead')
    twice.stopped('lead')
    await settle()
    expect(twice.closeStarted.mock.calls).toEqual([['a', 'now']])
  })

  it('leaves one the person typed into: it is theirs now', async () => {
    const { cleanup, stopped, closeStarted } = setup([kid('joined'), kid('left')])
    cleanup.port.typed('s-joined')
    stopped('lead')
    await settle()
    expect(closeStarted.mock.calls).toEqual([['left', 'now']])
  })

  it('tries one that would not close again, a moment later, and says it once the tries are spent', async () => {
    const refuse: Record<string, AgentCloseResult> = { stuck: { error: 'CLOSE_FAILED', detail: 'Could not save its screen.' }, odd: { error: 'AGENT_CHANGED' },
      blip: { error: 'IDENTITY_UNAVAILABLE' } }
    const { cleanup, stopped, closeStarted, log, waited } = setup([kid('stuck', { defaultName: undefined, title: 'SECRET-TITLE-MARKER' }), kid('odd', { defaultName: undefined }), kid('blip')], {},
      { refuse, wait: async (ms) => { waited.push(ms); delete refuse.blip } })
    stopped('lead')
    await settle()
    // Its identity between two writes for a moment: closed on the second try.
    expect(closeStarted.mock.calls.filter(([id]) => id === 'blip')).toHaveLength(2)
    expect(closeStarted.mock.calls.filter(([id]) => id === 'stuck')).toHaveLength(CASCADE_TRIES)
    expect(waited).toEqual(Array(CASCADE_TRIES - 1).fill(CASCADE_RETRY_MS))
    // A harness's name or title holds the person's words: the log says it by its id.
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed blip: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] could not close stuck (the harness that started it was closed): CLOSE_FAILED',
      '[agent-cleanup] could not close odd (the harness that started it was closed): AGENT_CHANGED',
    ])
    // Stopped meanwhile: not tried again.
    const halted = setup([kid('stuck')], {}, { refuse: { stuck: { error: 'CLOSE_FAILED' } } })
    halted.cleanup.port.stop()
    await halted.cleanup.closeStartedBy('lead')
    expect(halted.closeStarted).toHaveBeenCalledTimes(1)
    const failing = setup([], {}, { refresh: async () => { throw new Error('the core is gone') } })
    failing.stopped('lead-agent-id')
    await settle()
    expect(failing.log).toHaveBeenCalledWith('[agent-cleanup] could not close what lead-age started: Error')
    // The real wait: a timer that holds nothing open.
    vi.useFakeTimers()
    const timed = setup([kid('stuck')], {}, { refuse: { stuck: { error: 'CLOSE_FAILED' } }, wait: undefined })
    const tries = timed.cleanup.closeStartedBy('lead')
    await vi.advanceTimersByTimeAsync((CASCADE_TRIES - 1) * CASCADE_RETRY_MS)
    await tries
    expect(timed.closeStarted).toHaveBeenCalledTimes(CASCADE_TRIES)
  })

  /** The cleanup on a core that cannot say at the refreshes [blind] says, which then lists none, as in the cleanup's own
   *  process (services/agentCleanupProcess.ts). */
  const blindAt = (sessions: RegisteredSession[], refuse: Record<string, AgentCloseResult>, blind: (refresh: number) => boolean) => {
    let answers = true
    let refreshes = 0
    const t = setup(sessions, {}, { refuse, refresh: async () => (answers = !blind(++refreshes)) })
    vi.mocked(t.core.agents.live).mockImplementation(() => (answers ? [...sessions] : []))
    return t
  }

  it('keeps one that would not close when the core cannot say at its retry, closes it at the next look, and else says it by count (#5693)', async () => {
    const refuse: Record<string, AgentCloseResult> = { b: { error: 'CLOSE_FAILED' } }
    const back = blindAt([kid('a'), kid('b')], refuse, (refresh) => refresh === 2)
    back.stopped('lead')
    await settle()
    expect(back.closeStarted.mock.calls).toEqual([['a', 'now'], ['b', 'now']])
    delete refuse.b
    back.tick()!()
    await settle()
    expect(back.closeStarted.mock.calls).toEqual([['a', 'now'], ['b', 'now'], ['b', 'now']])
    expect(back.log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed a: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] closed b: the harness that started it was closed. Its conversation is kept.',
    ])
    // Blind from its retry on: said once its tries are spent, and tried no more.
    const gone = blindAt([kid('a')], { a: { error: 'CLOSE_FAILED' } }, (refresh) => refresh > 1)
    gone.stopped('lead')
    await settle()
    for (let looks = 0; looks < 3; looks++) {
      gone.tick()!()
      await settle()
    }
    expect(gone.closeStarted.mock.calls).toEqual([['a', 'now']])
    expect(gone.log.mock.calls).toEqual([
      ['[agent-cleanup] could not close 1 harness (the harness that started it was closed); the core did not say which harnesses live'],
    ])
  })

  it('keeps a stop the core cannot say of at its first try for the next looks, closes there once it can, and else says it by count (#5693)', async () => {
    // The core cannot say as the stop comes, and can at the next look.
    const later = blindAt([kid('a')], {}, (refresh) => refresh === 1)
    later.stopped('lead')
    await settle()
    expect(later.closeStarted).not.toHaveBeenCalled()
    later.tick()!()
    await settle()
    expect(later.closeStarted.mock.calls).toEqual([['a', 'now']])
    // Not within its tries: said once they are spent, by its starter as no harness was known, and not tried once it can.
    let blind = true
    const never = blindAt([kid('a')], {}, () => blind)
    never.stopped('lead')
    await settle()
    for (let looks = 0; looks < 3; looks++) {
      never.tick()!()
      await settle()
    }
    blind = false
    never.tick()!()
    await settle()
    expect(never.closeStarted).not.toHaveBeenCalled()
    expect(never.log.mock.calls).toEqual([
      ['[agent-cleanup] could not close what 1 stopped starter started (the harness that started it was closed); the core did not say which harnesses live'],
    ])
  })
})

// A harness a starter started on another of the person's computers closes with it there, by that computer's own record
// of which the person typed into (docs/plans/2026-12-18-cross-computer-harness-design.md).
describe('telling the other computers a starter stopped (#5693)', () => {
  /** [by] on [byMachine] started [child] on [machineId] at [at]. */
  const started = (at: number, by: string, machineId: string, child: string, byMachine = 'm-a') =>
    new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
      child: { machineId, agentId: child, name: child } })
  const stopOf = (agentId: string, at = NOW) => ({ action: 'starter_stopped', from: { machineId: 'm-a', agentId }, at })
  const lines = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([line]) => line as string)

  it('tells each other computer once per stop, after its own harnesses, and logs by kind (#5693)', async () => {
    started(NOW - 4 * MIN, 'lead', 'm-b', 'k1')
    started(NOW - 3 * MIN, 'lead', 'm-b', 'k2')
    started(NOW - 2 * MIN, 'lead', 'm-c', 'k3')
    started(NOW - MIN, 'lead', 'm-d', 'k4')
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      if (machineId === 'm-c') throw new NotSentError('MACHINE_UNAVAILABLE')
      if (machineId === 'm-d') throw refusalOf({ error: 'UNKNOWN_ACTION' }, false)
      return { heard: true }
    })
    const t = setup([kid('kid-here')], {}, { ask })
    t.stopped('lead')
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid-here', 'now']])
    expect(t.closeStarted.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0])
    // One ask a computer, the newest child's first.
    expect(ask.mock.calls).toEqual([['m-d', stopOf('lead'), 10_000], ['m-c', stopOf('lead'), 10_000], ['m-b', stopOf('lead'), 10_000]])
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] closed kid-here: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] told 1 other computer; 1 out of reach; 1 refused UNKNOWN_ACTION',
    ])
  })

  it('tells by each child\'s latest line alone', async () => {
    started(NOW - 5 * MIN, 'lead', 'm-b', 'k1')
    started(NOW - 4 * MIN, 'lead', 'm-b', 'k2')
    started(NOW - 3 * MIN, 'lead', 'm-c', 'k3')
    // Handed on since: their latest lines name another starter.
    started(NOW - 2 * MIN, 'other', 'm-b', 'k1')
    started(NOW - MIN, 'other', 'm-c', 'k3')
    const t = setup([])
    await t.cleanup.closeStartedBy('lead')
    expect(t.ask.mock.calls).toEqual([['m-b', stopOf('lead'), ACROSS_MS]])
    // `m-b` was asked for k2's sake alone: with k2 handed on too, nobody is.
    started(NOW, 'other', 'm-b', 'k2')
    await t.cleanup.closeStartedBy('lead')
    expect(t.ask).toHaveBeenCalledTimes(1)
  })

  it('tells no one when its starter runs again, or the core cannot say, and says the second', async () => {
    started(NOW - MIN, 'lead', 'm-b', 'k1')
    // Its starter resumed while the notice was held for a process that was down.
    const back = setup([row('lead')])
    back.stopped('lead')
    await settle()
    expect(back.ask).not.toHaveBeenCalled()
    expect(back.log).not.toHaveBeenCalled()
    // What it started there then runs on: said, by kind.
    const blind = setup([], {}, { refresh: async () => false })
    blind.stopped('lead')
    await settle()
    expect(blind.ask).not.toHaveBeenCalled()
    expect(lines(blind.log)).toEqual(['[agent-cleanup] told 0 other computers; the core did not say which harnesses live'])
  })

  it('asks 16 computers at most, from the newest 128 children, one at a time', async () => {
    expect([TELL_COMPUTERS_MAX, TELL_CHILDREN_MAX]).toEqual([16, 128])
    // 130 children on 20 computers, k129 the newest.
    for (let i = 0; i < 130; i++) started(NOW - (130 - i) * MIN, 'lead', `m-${i % 20}`, `k${i}`)
    let asking = 0
    let most = 0
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      most = Math.max(most, ++asking)
      await settle()
      asking--
      return { heard: true }
    })
    const t = setup([], {}, { ask })
    await t.cleanup.closeStartedBy('lead')
    expect(ask.mock.calls.map(([machineId]) => machineId)).toEqual(Array.from({ length: 16 }, (_, n) => `m-${(129 - n) % 20}`))
    expect(most).toBe(1)
    expect(lines(t.log)).toEqual(['[agent-cleanup] told 16 other computers'])
    // A child older than the newest 128, alone on its computer: that computer is not asked.
    rmSync(dirname(ledgerPath(dir)), { recursive: true, force: true })
    started(NOW - 200 * MIN, 'lead', 'm-old', 'oldest')
    for (let i = 0; i < 128; i++) started(NOW - (128 - i) * MIN, 'lead', 'm-b', `k${i}`)
    const newest = setup([])
    await newest.cleanup.closeStartedBy('lead')
    expect(newest.ask.mock.calls.map(([machineId]) => machineId)).toEqual(['m-b'])
  })

  it('skips a computer found out of reach for a minute, across stops (#5693)', async () => {
    expect(SKIP_AWAY_MS).toBe(60_000)
    for (const lead of ['lead1', 'lead2', 'lead3']) {
      started(NOW - 2 * MIN, lead, 'm-b', `${lead}-b`)
      started(NOW - MIN, lead, 'm-c', `${lead}-c`)
    }
    started(NOW - MIN, 'lead4', 'm-d', 'lead4-d')
    started(NOW - MIN, 'lead5', 'm-d', 'lead5-d')
    let away = true
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      if (machineId === 'm-c' && away) { away = false; throw new NotSentError('MACHINE_UNAVAILABLE') }
      if (machineId === 'm-d') throw refusalOf({ error: 'UNKNOWN_ACTION' }, false)
      return { heard: true }
    })
    const t = setup([], {}, { ask })
    await t.cleanup.closeStartedBy('lead1')
    t.advance(SKIP_AWAY_MS - 1)
    await t.cleanup.closeStartedBy('lead2')
    t.advance(1)
    await t.cleanup.closeStartedBy('lead3')
    // A refusal is an answer: the computer is asked again at the next stop.
    await t.cleanup.closeStartedBy('lead4')
    await t.cleanup.closeStartedBy('lead5')
    expect(ask.mock.calls.map(([machineId, payload]) => [machineId, (payload.from as { agentId: string }).agentId])).toEqual([
      ['m-c', 'lead1'], ['m-b', 'lead1'], ['m-b', 'lead2'], ['m-c', 'lead3'], ['m-b', 'lead3'], ['m-d', 'lead4'], ['m-d', 'lead5'],
    ])
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] told 1 other computer; 1 out of reach',
      '[agent-cleanup] told 1 other computer; 1 out of reach',
      '[agent-cleanup] told 2 other computers',
      '[agent-cleanup] told 0 other computers; 1 refused UNKNOWN_ACTION',
      '[agent-cleanup] told 0 other computers; 1 refused UNKNOWN_ACTION',
    ])
  })

  it('tells a computer one stop at a time across stops, 128 waiting at most, the oldest dropped (#5693)', async () => {
    // A tab of 130 agents closing at once, each with a harness on m-b.
    for (let i = 0; i < 130; i++) started(NOW - MIN, `lead${i}`, 'm-b', `k${i}`)
    let asking = 0
    let most = 0
    let open!: () => void
    const gate = new Promise<void>((done) => { open = done })
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      most = Math.max(most, ++asking)
      await gate
      asking--
      return { heard: true }
    })
    const t = setup([], {}, { ask })
    for (let i = 0; i < 130; i++) t.stopped(`lead${i}`)
    await settle()
    // One in flight, 129 behind it: the oldest waiting is dropped, and its stop says so.
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines(t.log)).toEqual(['[agent-cleanup] told 0 other computers; 1 dropped from a full queue'])
    open()
    await settle()
    expect(most).toBe(1)
    expect(ask.mock.calls.map(([, payload]) => (payload.from as { agentId: string }).agentId))
      .toEqual(['lead0', ...Array.from({ length: 128 }, (_, n) => `lead${n + 2}`)])
    expect(lines(t.log).slice(1)).toEqual(Array(129).fill('[agent-cleanup] told 1 other computer'))
    expect(TELL_QUEUE_MAX).toBe(128)
  })

  it('drops what waits for a computer found out of reach, and queues nothing for it within the minute (#5693)', async () => {
    for (let i = 0; i < 5; i++) started(NOW - MIN, `lead${i}`, 'm-b', `k${i}`)
    const answers: Array<(heard: boolean) => void> = []
    const ask = vi.fn((_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number) => new Promise<Record<string, unknown>>((answered, failed) => {
      answers.push((heard) => (heard ? answered({ heard: true }) : failed(new NotSentError('MACHINE_UNAVAILABLE'))))
    }))
    const t = setup([], {}, { ask })
    for (let i = 0; i < 3; i++) t.stopped(`lead${i}`)
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    answers[0]!(false)
    await settle()
    // Its harnesses get the restart check: the two waiting are counted out of reach, never asked.
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines(t.log)).toEqual(Array(3).fill('[agent-cleanup] told 0 other computers; 1 out of reach'))
    t.advance(SKIP_AWAY_MS - 1)
    t.stopped('lead3')
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines(t.log).at(-1)).toBe('[agent-cleanup] told 0 other computers; 1 out of reach')
    t.advance(1)
    t.stopped('lead4')
    await settle()
    answers[1]!(true)
    await settle()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(lines(t.log).at(-1)).toBe('[agent-cleanup] told 1 other computer')
  })

  it('logs a computer of another account by its refusal, and nothing else', async () => {
    // `--machine` named a computer shared with the account: it refuses what another account's computer tells it.
    started(NOW - MIN, 'lead', 'm-shared', 'kid')
    const t = setup([], {}, { ask: async () => { throw refusalOf({ error: 'OWNER_REQUIRED' }, false) } })
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(lines(t.log)).toEqual(['[agent-cleanup] told 0 other computers; 1 refused OWNER_REQUIRED'])
  })

  it('counts an answer that is not heard as refused', async () => {
    started(NOW - 2 * MIN, 'lead', 'm-b', 'k1')
    started(NOW - MIN, 'lead', 'm-c', 'k2')
    const t = setup([], {}, { ask: async (machineId) => (machineId === 'm-b' ? {} : { heard: 'yes' }) })
    await t.cleanup.closeStartedBy('lead')
    expect(lines(t.log)).toEqual(['[agent-cleanup] told 0 other computers; 2 refused INVALID_RESPONSE'])
  })

  it('tells nothing and logs nothing when no child is on another computer', async () => {
    started(NOW - MIN, 'lead', 'm-a', 'here')
    started(NOW - MIN, 'other', 'm-b', 'far')
    const t = setup([])
    t.stopped('lead')
    await settle()
    expect(t.ask).not.toHaveBeenCalled()
    expect(t.log).not.toHaveBeenCalled()
  })

  it('reads the ledger once for stops that come together, as a tab of agents closing at once (#5693)', async () => {
    // Each read is both files whole, up to 4 MB: 13 ms, so 128 stops each reading them held this process 1.7 s.
    for (let i = 0; i < 8; i++) started(NOW - MIN, `lead${i}`, 'm-b', `k${i}`)
    const t = setup([])
    disk.reads = []
    for (let i = 0; i < 8; i++) t.stopped(`lead${i}`)
    await settle()
    expect(t.ask).toHaveBeenCalledTimes(8)
    expect(disk.reads.filter((file) => file === ledgerPath(dir))).toHaveLength(1)
    // A stop after them reads what was written since.
    started(NOW, 'late', 'm-c', 'k-late')
    t.stopped('late')
    await settle()
    expect(t.ask).toHaveBeenLastCalledWith('m-c', stopOf('late'), ACROSS_MS)
  })

  it('asks another computer through this computer\'s own daemon, by its port and data folder', async () => {
    started(NOW - MIN, 'lead', 'm-b', 'kid')
    vi.mocked(messagesRpc).mockClear().mockResolvedValueOnce({ heard: true })
    const t = setup([], {}, { ask: undefined })
    await t.cleanup.closeStartedBy('lead')
    expect(vi.mocked(messagesRpc).mock.calls).toEqual([[{ port: env.PORT, dataDir: dir, machineId: 'm-b' }, stopOf('lead'), ACROSS_MS]])
    expect(lines(t.log)).toEqual(['[agent-cleanup] told 1 other computer'])
  })
})

// The other side: this computer hears that a starter on another computer stopped (the messages service writes it in the
// starters file), and closes what that starter started here by its own record (#5693).
describe('closing what a starter on another computer started (#5693)', () => {
  /** A's time of the stop, within the 24 hours the file keeps it. */
  const STOP = NOW - 10 * MIN
  /** [by] on [byMachine] started [child] here at [at], on A's clock. */
  const started = (at: number, by: string, child: string, byMachine = 'm-a') =>
    new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
      child: { machineId: 'm-b', agentId: child, name: child } })
  /** A harness an agent on another computer started: this computer's core drops a starter it does not run. */
  const far = (agentId: string, over: Partial<RegisteredSession> = {}) => row(agentId, { startedBy: 'agent', ...over })
  const stopOf = (agentId: string, at = STOP): StarterStop => ({ machineId: 'm-a', agentId, at })
  const say = (stop: StarterStop) => addStarterStop(dir, stop, NOW)
  const lines = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([line]) => line as string)

  it('closes the harnesses a starter on another computer started before its stop, once the file says so (#5693)', async () => {
    started(STOP - 5 * MIN, 'lead', 'kid1')
    // Started after the stop, by the starter resumed since: not the stop's.
    started(STOP + 5 * MIN, 'lead', 'late')
    const t = setup([far('kid1'), far('late')])
    say(stopOf('lead'))
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    expect(lines(t.log)).toEqual(['[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.'])
  })

  it('never closes one the person typed into or started, one whose latest line names another starter, or one whose row names a starter here', async () => {
    for (const child of ['kid1', 'joined', 'mine', 'handed', 'here']) started(STOP - 5 * MIN, 'lead', child)
    started(STOP - 4 * MIN, 'other', 'handed')
    // Another computer's starter of the same id is not the stop's.
    started(STOP - 5 * MIN, 'lead', 'theirs', 'm-c')
    const t = setup([far('kid1'), far('joined'), row('mine'), far('handed'), kid('here', { parentAgentId: 'lead-here' }), far('theirs'), far('unknown')])
    t.cleanup.port.typed('joined')
    say(stopOf('lead'))
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
  })

  it('heard twice closes once, and another stop later does not close again what the person resumed', async () => {
    started(STOP - 5 * MIN, 'lead', 'kid1')
    const sessions = [far('kid1')]
    const t = setup(sessions)
    say(stopOf('lead'))
    t.fire()
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    // The person resumed it to read it: a new run. Another starter's stop rewrites the file.
    sessions.push(far('kid1', { processIdentity: { pid: 2, startMarker: 'b', executable: 'claude' } }))
    say(stopOf('other', STOP + MIN))
    t.fire()
    await settle()
    expect(t.closeStarted).toHaveBeenCalledTimes(1)
  })

  it('reads the file as it first reaches its core, and at a minute look when a watch event was lost', async () => {
    started(STOP - 5 * MIN, 'lead', 'kid1')
    started(STOP - 5 * MIN, 'lead2', 'kid2')
    say(stopOf('lead'))
    const t = setup([far('kid1'), far('kid2')])
    await t.cleanup.onCoreReady()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    // A stop the watch did not hear: a second onCoreReady reads nothing, the minute look does.
    say(stopOf('lead2'))
    await t.cleanup.onCoreReady()
    expect(t.closeStarted).toHaveBeenCalledTimes(1)
    t.tick()!()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now'], ['kid2', 'now']])
  })

  it('keeps a stop the core cannot say of for the next looks, closes by it there once it can, and else says it by count (#5693)', async () => {
    started(STOP - 5 * MIN, 'lead', 'kid1')
    let answers = false
    const t = setup([far('kid1')], {}, { refresh: async () => answers })
    say(stopOf('lead'))
    t.fire()
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    answers = true
    t.tick()!()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    // Not within its tries: said once they are spent, by its starter as no harness was known, and not closed by once it
    // can, as the file says nothing new.
    let sees = false
    const never = setup([far('kid1')], {}, { refresh: async () => sees })
    never.fire()
    await settle()
    // Another stop meanwhile: the kept one is not taken again with it.
    say(stopOf('lead2'))
    never.fire()
    await settle()
    for (let looks = 0; looks < 3; looks++) {
      never.tick()!()
      await settle()
    }
    sees = true
    never.tick()!()
    await settle()
    expect(never.closeStarted).not.toHaveBeenCalled()
    expect(lines(never.log)).toEqual([
      ...Array(2).fill(
        '[agent-cleanup] could not close what 1 stopped starter started (the harness that started it on another computer was closed); the core did not say which harnesses live',
      ),
      // The first look the core can say at passes for the start's ask, as no connection did (#5711).
      '[agent-cleanup] asked 1 other computer which starters stopped: 0 stopped',
    ])
  })

  it('tries a close three times, then says it once', async () => {
    started(STOP - 5 * MIN, 'lead', 'stuck')
    started(STOP - 5 * MIN, 'lead', 'blip')
    const refuse: Record<string, AgentCloseResult> = { stuck: { error: 'CLOSE_FAILED' }, blip: { error: 'IDENTITY_UNAVAILABLE' } }
    const t = setup([far('stuck'), far('blip')], {}, { refuse, wait: async (ms) => { t.waited.push(ms); delete refuse.blip } })
    say(stopOf('lead'))
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls.filter(([id]) => id === 'stuck')).toHaveLength(CASCADE_TRIES)
    expect(t.closeStarted.mock.calls.filter(([id]) => id === 'blip')).toHaveLength(2)
    expect(t.waited).toEqual(Array(CASCADE_TRIES - 1).fill(CASCADE_RETRY_MS))
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] closed blip: the harness that started it on another computer was closed. Its conversation is kept.',
      '[agent-cleanup] could not close stuck (the harness that started it on another computer was closed): CLOSE_FAILED',
    ])
    // Said once: the file heard again tries it no more.
    t.fire()
    await settle()
    expect(t.closeStarted).toHaveBeenCalledTimes(CASCADE_TRIES + 2)
    // One that failed otherwise is said, and the next stop is still heard.
    const failing = setup([], {}, { refresh: async () => { throw new Error('the core is gone') } })
    failing.fire()
    await settle()
    expect(failing.log).toHaveBeenCalledWith('[agent-cleanup] could not close what a starter on another computer started: Error')
  })

  it('makes the file at its start and watches it', async () => {
    const t = setup([])
    expect(JSON.parse(readFileSync(starterStopsPath(dir), 'utf8'))).toEqual({ version: 1, starters: [] })
    expect(t.watch.mock.calls).toEqual([[starterStopsPath(dir), expect.any(Function)]])
    t.cleanup.port.stop()
    expect(t.watching()).toBe(false)
    // Not made (a folder where it goes): said, and the minute look stands in for the watch.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const blocked = mkdtempSync(join(tmpdir(), 'agent-cleanup-blocked-'))
    mkdirSync(starterStopsPath(blocked))
    const sessions = [far('kid1')]
    const log = vi.fn()
    const ticks: Array<() => void> = []
    const core = fakeCore({ dataDir: blocked, agents: { live: vi.fn(() => [...sessions]), closeStarted: vi.fn(async (): Promise<AgentCloseResult> => ({ closed: true })) } })
    try {
      createAgentCleanup(core, { now: () => NOW, log, every: (_ms, run) => { ticks.push(run); return () => {} }, watch: () => () => {} })
      expect(log.mock.calls).toEqual([['[agent-cleanup] could not make the starters file: StateFileUnreadable']])
      // A folder there is not read, and nothing there is not looked at again: once the file is there, it is read.
      ticks[0]!()
      await settle()
      rmSync(starterStopsPath(blocked), { recursive: true })
      ticks[0]!()
      await settle()
      new Ledger(ledgerPath(blocked)).append({ at: STOP - MIN, depth: 1, by: { machineId: 'm-a', agentId: 'lead', name: 'lead', engine: 'claude' },
        child: { machineId: 'm-b', agentId: 'kid1', name: 'kid1' } })
      addStarterStop(blocked, stopOf('lead'), NOW)
      ticks[0]!()
      await settle()
      expect(core.agents.closeStarted).toHaveBeenCalledWith('kid1', 'now')
    } finally { rmSync(blocked, { recursive: true, force: true }) }
    expect(warn).toHaveBeenCalled()
  })

  it('closes by the file at once in the core\'s own process', async () => {
    // It reads the file by the real clock: a stop within its 24 hours.
    const at = Date.now() - MIN
    started(at - MIN, 'lead', 'kid1')
    addStarterStop(dir, stopOf('lead', at), Date.now())
    const closeStarted = vi.fn(async (): Promise<AgentCloseResult> => ({ closed: true }))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const ports = emptyPorts()
    startAgentCleanup(fakeCore({ dataDir: dir, agents: { live: vi.fn(() => [far('kid1')]), closeStarted } }), ports)
    await vi.waitFor(() => expect(closeStarted).toHaveBeenCalledWith('kid1', 'now'))
    ports.agentCleanup!.stop()
  })

  it(`forgets the oldest of the stops it handled past ${HANDLED_MAX}`, async () => {
    expect(HANDLED_MAX).toBe(1_088)
    const t = setup([])
    // Written whole, 64 at a time, as the file holds them, each heard now: the first stop is the oldest handled.
    const starters = Array.from({ length: HANDLED_MAX + 1 }, (_, i) => ({ ...stopOf(`s${i}`, STOP + i), heardAt: NOW }))
    for (let i = 0; i < starters.length; i += 64) {
      writeFileSync(starterStopsPath(dir), JSON.stringify({ version: 1, starters: starters.slice(i, i + 64) }))
      t.fire()
      await settle()
    }
    // Both said again: the oldest is forgotten and closes what it started; the second oldest is still handled.
    started(STOP - MIN, 's0', 'kid0')
    started(STOP - MIN, 's1', 'kid1')
    ;(t.core.agents.live as ReturnType<typeof vi.fn>).mockReturnValue([far('kid0'), far('kid1')])
    writeFileSync(starterStopsPath(dir), JSON.stringify({ version: 1, starters: starters.slice(0, 2) }))
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid0', 'now']])
  })
})

// This computer was off or out of reach as a starter on another computer stopped, so it heard no stop: as its cleanup
// starts, it asks each starter's computer once which of them stopped (#5693).
describe('asking the starters\' computers once, as it starts (#5693)', () => {
  /** [by] on [byMachine] started [child] here, on `m-here`, at [at] on [byMachine]'s clock. */
  const started = (at: number, by: string, child: string, byMachine = 'm-a') =>
    new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
      child: { machineId: 'm-here', agentId: child, name: child } })
  /** A harness an agent on another computer started: this computer's core drops a starter it does not run. */
  const far = (agentId: string) => row(agentId, { startedBy: 'agent' })
  const lines = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([line]) => line as string)
  /** Each ask, its ids sorted: a computer's are asked in any order. */
  const asks = (ask: { mock: { calls: Array<[string, Record<string, unknown>, number]> } }) => ask.mock.calls.map(([machineId, payload, ms]) =>
    [machineId, { ...payload, agentIds: [...payload.agentIds as string[]].sort() }, ms])

  it('asks each starter\'s computer once as it first reaches its core, and closes those stopped by the answer\'s time (#5693)', async () => {
    started(50, 'lead', 'kid1')
    started(60, 'other', 'kid2')
    started(70, 'x', 'kid3', 'm-c')
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      (machineId === 'm-a' ? { stopped: [{ agentId: 'lead', at: 100 }] } : { stopped: [] }))
    const t = setup([far('kid1'), far('kid2'), far('kid3')], {}, { ask })
    await t.cleanup.onCoreReady()
    // The computer of the newest line first.
    expect(asks(ask)).toEqual([
      ['m-c', { action: 'starters_live', agentIds: ['x'] }, 10_000],
      ['m-a', { action: 'starters_live', agentIds: ['lead', 'other'] }, 10_000],
    ])
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 2 other computers which starters stopped: 1 stopped',
      '[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.',
    ])
  })

  it('closes nothing by an id it did not ask, a time that is not a number, an older computer or one out of reach', async () => {
    const computers = ['m-a', 'm-b', 'm-c', 'm-d']
    computers.forEach((machineId, i) => started(50 + i, 'lead', `kid-${machineId}`, machineId))
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      if (machineId === 'm-a') return { stopped: [{ agentId: 'nobody', at: 100 }, { agentId: 'lead', at: '100' }, 'lead', null] }
      if (machineId === 'm-b') return { stopped: 'x' }
      // A computer on a CLI from before the ask.
      if (machineId === 'm-c') throw refusalOf({ error: 'UNKNOWN_ACTION' }, false)
      throw new NotSentError('MACHINE_UNAVAILABLE')
    })
    const t = setup(computers.map((machineId) => far(`kid-${machineId}`)), {}, { ask })
    await t.cleanup.onCoreReady()
    expect(ask.mock.calls.map(([machineId]) => machineId).sort()).toEqual(computers)
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 4 other computers which starters stopped: 0 stopped; 1 out of reach; 1 refused INVALID_RESPONSE; 1 refused UNKNOWN_ACTION',
    ])
  })

  it('asks nothing about one the person typed into or started, or one started here, and says nothing then', async () => {
    for (const child of ['joined', 'mine', 'here', 'gone']) started(50, 'lead', child)
    // Started here by a harness here: its stop is this computer's own.
    started(50, 'lead-here', 'local', 'm-here')
    const t = setup([far('joined'), row('mine'), kid('here', { parentAgentId: 'lead-here' }), far('local'), far('unknown')])
    t.cleanup.port.typed('joined')
    await t.cleanup.onCoreReady()
    expect(t.ask).not.toHaveBeenCalled()
    expect(t.log).not.toHaveBeenCalled()
  })

  it('asks 16 computers at most, 64 ids each, one at a time', async () => {
    expect([START_ASK_COMPUTERS_MAX, START_ASK_IDS_MAX]).toEqual([16, 64])
    // 20 computers, a starter on each, m-19's line the newest.
    for (let i = 0; i < 20; i++) started(50 + i, `lead${i}`, `kid${i}`, `m-${i}`)
    let asking = 0
    let most = 0
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      most = Math.max(most, ++asking)
      await settle()
      asking--
      return { stopped: [] }
    })
    const t = setup(Array.from({ length: 20 }, (_, i) => far(`kid${i}`)), {}, { ask })
    await t.cleanup.onCoreReady()
    expect(ask.mock.calls.map(([machineId]) => machineId)).toEqual(Array.from({ length: 16 }, (_, n) => `m-${19 - n}`))
    expect(most).toBe(1)
    expect(lines(t.log)).toEqual(['[agent-cleanup] asked 16 other computers which starters stopped: 0 stopped'])
    // Over the run: the look that passes again asks the other 4 nothing (#5711).
    await t.cleanup.look()
    expect(ask).toHaveBeenCalledTimes(16)
    // 70 starters on one computer, s69's line the newest: the newest 64 are asked about, the other 6 never.
    rmSync(dirname(ledgerPath(dir)), { recursive: true, force: true })
    for (let i = 0; i < 70; i++) started(50 + i, `s${i}`, `k${i}`)
    const many = setup(Array.from({ length: 70 }, (_, i) => far(`k${i}`)))
    await many.cleanup.onCoreReady()
    await many.cleanup.look()
    expect(asks(many.ask)).toEqual([['m-a', { action: 'starters_live', agentIds: Array.from({ length: 64 }, (_, n) => `s${n + 6}`).sort() }, 10_000]])
  })

  it('asks once: not at a later look, nor at a second onCoreReady', async () => {
    started(50, 'lead', 'kid1')
    const t = setup([far('kid1')])
    await t.cleanup.onCoreReady()
    await t.cleanup.onCoreReady()
    t.tick()!()
    await settle()
    expect(t.ask.mock.calls).toEqual([['m-a', { action: 'starters_live', agentIds: ['lead'] }, 10_000]])
    expect(lines(t.log)).toEqual(['[agent-cleanup] asked 1 other computer which starters stopped: 0 stopped'])
    // A core that cannot say which harnesses live as it starts: nothing is asked while it cannot.
    const blind = setup([far('kid1')], {}, { refresh: async () => false })
    await blind.cleanup.onCoreReady()
    await blind.cleanup.onCoreReady()
    expect(blind.ask).not.toHaveBeenCalled()
    expect(blind.log).not.toHaveBeenCalled()
  })

  // linux-e2e 2026-12-18: B's cleanup reached its core 1.2 s before the core had restored its harnesses, found none
  // from another computer, and asked nothing, ever; the harness whose starter A had closed meanwhile ran on (#5711).
  it('asks at the next look for a harness restored after the first ask, once, and never for one started or resumed since (#5711)', async () => {
    started(50, 'lead', 'kid1')
    started(60, 'later', 'fresh')
    started(70, 'other', 'resumed')
    const sessions: RegisteredSession[] = []
    const ask = vi.fn(async (_machineId: string, payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      ({ stopped: (payload.agentIds as string[]).map((agentId) => ({ agentId, at: 100 })) }))
    const t = setup(sessions, {}, { ask })
    await t.cleanup.onCoreReady()
    expect(ask).not.toHaveBeenCalled()
    // Restored now. `fresh` was started since this run began: its starter's stop is told to this computer as it comes.
    sessions.push(far('kid1'), row('fresh', { startedBy: 'agent', registeredAt: NOW + MIN }))
    t.tick()!()
    await settle()
    expect(asks(ask)).toEqual([['m-a', { action: 'starters_live', agentIds: ['lead'] }, 10_000]])
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    // Live only after that look: resumed since, by the person or an agent, and theirs to read.
    sessions.push(far('resumed'))
    t.tick()!()
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(t.closeStarted).toHaveBeenCalledTimes(1)
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.',
    ])
  })

  it('asks nothing for a second harness of a starter already asked, and asks at a look when the core could not say at the first ask (#5711)', async () => {
    started(50, 'lead', 'kid1')
    started(51, 'lead', 'kid2')
    const sessions = [far('kid1')]
    // The core cannot say which harnesses live as the cleanup first reaches it, and no connection comes after.
    let listed = false
    const t = setup(sessions, {}, { refresh: async () => listed })
    vi.mocked(t.core.agents.live).mockImplementation(() => (listed ? [...sessions] : []))
    await t.cleanup.onCoreReady()
    expect(t.ask).not.toHaveBeenCalled()
    listed = true
    t.tick()!()
    await settle()
    expect(t.ask.mock.calls).toEqual([['m-a', { action: 'starters_live', agentIds: ['lead'] }, 10_000]])
    // Restored later still: its starter was asked.
    sessions.push(far('kid2'))
    t.tick()!()
    await settle()
    expect(t.ask).toHaveBeenCalledTimes(1)
  })

  it('asks at the next connection when the core could not say at the first, once however many come (#5693)', async () => {
    started(50, 'lead', 'kid1')
    let answers = false
    const t = setup([far('kid1')], {}, { refresh: async () => answers })
    await t.cleanup.onCoreReady()
    expect(t.ask).not.toHaveBeenCalled()
    answers = true
    // Two connections close together (the link dropped and came back): one ask.
    await Promise.all([t.cleanup.onCoreReady(), t.cleanup.onCoreReady()])
    await t.cleanup.onCoreReady()
    expect(t.ask.mock.calls).toEqual([['m-a', { action: 'starters_live', agentIds: ['lead'] }, 10_000]])
    expect(lines(t.log)).toEqual(['[agent-cleanup] asked 1 other computer which starters stopped: 0 stopped'])
  })

  it('asks a computer it did not reach again at each of its next 5 looks until it answers, never one that refused (#5693)', async () => {
    started(50, 'lead', 'kid-a', 'm-a')
    started(51, 'b1', 'kid-b', 'm-b')
    started(52, 'c1', 'kid-c', 'm-c')
    started(53, 'd1', 'kid-d', 'm-d')
    let looks = 0
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      // Out of reach until the second look, then it says its starter stopped.
      if (machineId === 'm-a') { if (looks < 2) throw new NotSentError('MACHINE_UNAVAILABLE'); return { stopped: [{ agentId: 'lead', at: 100 }] } }
      // No answer within the 10 s, every time.
      if (machineId === 'm-b') throw new MessageError('UNCONFIRMED')
      if (machineId === 'm-c') throw refusalOf({ error: 'UNKNOWN_ACTION' }, false)
      return { stopped: [] }
    })
    const t = setup([far('kid-a'), far('kid-b'), far('kid-c'), far('kid-d')], {}, { ask })
    await t.cleanup.onCoreReady()
    for (looks = 1; looks <= 6; looks++) {
      t.tick()!()
      await settle()
    }
    // The same starters each time, one computer at a time, until it answered or 5 looks passed.
    expect(ask.mock.calls.map(([machineId, payload]) => [machineId, payload.agentIds])).toEqual([
      ['m-d', ['d1']], ['m-c', ['c1']], ['m-b', ['b1']], ['m-a', ['lead']],
      ['m-b', ['b1']], ['m-a', ['lead']],
      ['m-b', ['b1']], ['m-a', ['lead']],
      ['m-b', ['b1']], ['m-b', ['b1']], ['m-b', ['b1']],
    ])
    expect(t.closeStarted.mock.calls).toEqual([['kid-a', 'now']])
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 4 other computers which starters stopped: 0 stopped; 2 out of reach; 1 refused UNKNOWN_ACTION',
      '[agent-cleanup] asked 2 other computers again which starters stopped: 0 stopped; 2 out of reach',
      '[agent-cleanup] asked 2 other computers again which starters stopped: 1 stopped; 1 out of reach',
      '[agent-cleanup] closed kid-a: the harness that started it on another computer was closed. Its conversation is kept.',
      '[agent-cleanup] asked 1 other computer again which starters stopped: 0 stopped; 1 out of reach',
      '[agent-cleanup] asked 1 other computer again which starters stopped: 0 stopped; 1 out of reach',
      '[agent-cleanup] asked 1 other computer again which starters stopped: 0 stopped; 1 out of reach',
    ])
    expect(START_ASK_AGAIN_LOOKS).toBe(5)
  })

  it('asks again once at a time: a look while the last ask waits asks nothing (#5693)', async () => {
    started(50, 'lead', 'kid1')
    let answer!: () => void
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      if (ask.mock.calls.length === 1) throw new NotSentError('MACHINE_UNAVAILABLE')
      await new Promise<void>((done) => { answer = done })
      return { stopped: [] }
    })
    const t = setup([far('kid1')], {}, { ask })
    await t.cleanup.onCoreReady()
    t.tick()!()
    await settle()
    t.tick()!()
    await settle()
    expect(ask).toHaveBeenCalledTimes(2)
    answer()
    await settle()
    // It answered: not asked again.
    t.tick()!()
    await settle()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(lines(t.log).at(-1)).toBe('[agent-cleanup] asked 1 other computer again which starters stopped: 0 stopped')
  })

  it('keeps an answer the core could not close by for the next look, and closes by it there without asking again (#5693)', async () => {
    started(50, 'lead', 'kid1')
    // The core cannot say which harnesses live from the answer until the next look.
    let answers = true
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      answers = false
      return { stopped: [{ agentId: 'lead', at: 100 }] }
    })
    const t = setup([far('kid1')], {}, { ask, refresh: async () => answers })
    await t.cleanup.onCoreReady()
    expect(t.closeStarted).not.toHaveBeenCalled()
    answers = true
    t.tick()!()
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.',
    ])
  })

  it('says by count the stopped starters of an answer the core never could close by, once its tries are spent (#5693)', async () => {
    started(50, 'lead', 'kid1')
    started(60, 'lead2', 'kid2')
    // The core says which harnesses live for the start's ask, then no more.
    let answers = true
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> => {
      answers = false
      return { stopped: [{ agentId: 'lead', at: 100 }, { agentId: 'lead2', at: 100 }] }
    })
    const t = setup([far('kid1'), far('kid2')], {}, { ask, refresh: async () => answers })
    await t.cleanup.onCoreReady()
    for (let looks = 0; looks < 3; looks++) {
      t.tick()!()
      await settle()
    }
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 2 stopped',
      '[agent-cleanup] could not close what 2 stopped starters started (the harness that started it on another computer was closed); the core did not say which harnesses live',
    ])
  })

  it('keeps one that would not close when the core cannot say at its retry, and closes it alone at the next look (#5693)', async () => {
    started(50, 'lead', 'kid1')
    started(50, 'lead', 'kid2')
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      ({ stopped: [{ agentId: 'lead', at: 100 }] }))
    // The core says which harnesses live for the start's ask and the first try, not at the retry, and again after.
    let refreshes = 0
    const refuse: Record<string, AgentCloseResult> = { kid2: { error: 'CLOSE_FAILED' } }
    const sessions = [far('kid1'), far('kid2')]
    const t = setup(sessions, {}, { ask, refresh: async () => ++refreshes !== 3, refuse })
    await t.cleanup.onCoreReady()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now'], ['kid2', 'now']])
    // The person resumed kid1 to read it meanwhile, and kid2 would close now.
    sessions.push(far('kid1'))
    delete refuse.kid2
    t.tick()!()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now'], ['kid2', 'now'], ['kid2', 'now']])
    expect(t.waited).toEqual([CASCADE_RETRY_MS])
    // Its answer was closed by: that computer is not asked again.
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.',
      '[agent-cleanup] closed kid2: the harness that started it on another computer was closed. Its conversation is kept.',
    ])
  })

  it('says the ones it kept once their three tries are spent, by count when the core cannot say at the last, and tries them no more (#5693)', async () => {
    started(50, 'lead', 'kid1')
    started(50, 'lead', 'kid2')
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      ({ stopped: [{ agentId: 'lead', at: 100 }] }))
    const refuse: Record<string, AgentCloseResult> = { kid1: { error: 'CLOSE_FAILED' }, kid2: { error: 'CLOSE_FAILED' } }
    // The core says which harnesses live for the start's ask and the first try, then no more.
    let refreshes = 0
    const blind = setup([far('kid1'), far('kid2')], {}, { ask, refresh: async () => ++refreshes <= 2, refuse })
    await blind.cleanup.onCoreReady()
    for (let looks = 0; looks < 3; looks++) {
      blind.tick()!()
      await settle()
    }
    expect(blind.closeStarted.mock.calls).toEqual([['kid1', 'now'], ['kid2', 'now']])
    // No names, no ids: a count.
    expect(lines(blind.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] could not close 2 harnesses (the harness that started it on another computer was closed); the core did not say which harnesses live',
    ])
    // Blind at the retry alone, and refused at the look: its last try's refusal is said as any other.
    let answers = 0
    const refused = setup([far('kid1')], {}, { ask, refresh: async () => ++answers !== 3, refuse })
    await refused.cleanup.onCoreReady()
    for (let looks = 0; looks < 3; looks++) {
      refused.tick()!()
      await settle()
    }
    expect(refused.closeStarted.mock.calls).toEqual([['kid1', 'now'], ['kid1', 'now']])
    expect(lines(refused.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] could not close kid1 (the harness that started it on another computer was closed): CLOSE_FAILED',
    ])
  })

  it('a later file read of a starter the ask closed for closes nothing again', async () => {
    const STOP = NOW - 10 * MIN
    started(STOP - 5 * MIN, 'lead', 'kid1')
    const sessions = [far('kid1')]
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      ({ stopped: [{ agentId: 'lead', at: STOP }] }))
    const t = setup(sessions, {}, { ask })
    await t.cleanup.onCoreReady()
    expect(t.closeStarted.mock.calls).toEqual([['kid1', 'now']])
    // The person resumed it to read it. A stop of its starter told earlier reaches the file only now, older than the
    // answer's: it was handled.
    sessions.push(far('kid1'))
    addStarterStop(dir, { machineId: 'm-a', agentId: 'lead', at: STOP - MIN }, NOW)
    t.fire()
    await settle()
    expect(t.closeStarted).toHaveBeenCalledTimes(1)
  })

  it('says a start ask that failed, and goes on', async () => {
    started(50, 'lead', 'kid1')
    const t = setup([far('kid1')], {}, { refresh: async () => { throw new Error('the core is gone') } })
    await t.cleanup.onCoreReady()
    expect(lines(t.log)).toEqual(['[agent-cleanup] could not ask the starters\' computers which stopped: Error'])
  })
})

// "Only" (#5704): the person closed an agent and kept what it started. The messages service writes its starter in the
// kept file before the close; the cleanup reads it at each try, and what it would have closed becomes the person's.
describe('keeping what the person kept as they closed its starter (#5704)', () => {
  const LEAD = { machineId: 'm-a', agentId: 'lead' }
  /** [by] on [byMachine] started [child] on [machineId] at [at], on [byMachine]'s clock. */
  const started = (at: number, by: string, child: string, machineId: string, byMachine = 'm-a') =>
    new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
      child: { machineId, agentId: child, name: child } })
  /** A harness an agent on another computer started: this computer's core drops a starter it does not run. */
  const far = (agentId: string) => row(agentId, { startedBy: 'agent' })
  const joinedNow = () => JSON.parse(readFileSync(joinedPath(dir), 'utf8')).joined as Record<string, number>
  const lines = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([line]) => line as string)

  it('keeps a kept starter\'s harnesses here as the person\'s, and closes none (#5704)', async () => {
    keepStarters(dir, [LEAD], NOW)
    const t = setup([kid('kid')])
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(joinedNow()).toEqual({ kid: NOW })
    expect(lines(t.log)).toEqual(['[agent-cleanup] kept 1 as the person\'s'])
    // Used once: a later stop of the same agent closes as any other.
    expect(readKeptStarters(dir, NOW)).toEqual([])
  })

  it('reads the file at each try: a keep written between tries keeps', async () => {
    const t = setup([kid('kid')], {}, { refuse: { kid: { error: 'IDENTITY_UNAVAILABLE' } }, wait: async () => { keepStarters(dir, [LEAD], NOW) } })
    t.stopped('lead')
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid', 'now']])
    expect(joinedNow()).toEqual({ kid: NOW })
    expect(lines(t.log)).toEqual(['[agent-cleanup] kept 1 as the person\'s'])
  })

  it('keeps them at the look a blind first try left the close to, reading the file only there (#5693)', async () => {
    // A core that cannot say as the stop comes, and lists none then, as in the cleanup's own process.
    let answers = false
    const sessions = [kid('kid')]
    const t = setup(sessions, {}, { refresh: async () => answers })
    vi.mocked(t.core.agents.live).mockImplementation(() => (answers ? [...sessions] : []))
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(touching(keptStartersPath(dir))).toEqual([])
    // The keep lands after that try: the look's retry reads it.
    keepStarters(dir, [LEAD], NOW)
    answers = true
    t.tick()!()
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(joinedNow()).toEqual({ kid: NOW })
    expect(lines(t.log)).toEqual(['[agent-cleanup] kept 1 as the person\'s'])
    expect(readKeptStarters(dir, NOW)).toEqual([])
    // Done at that look: the next tries it no more.
    t.tick()!()
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(lines(t.log)).toEqual(['[agent-cleanup] kept 1 as the person\'s'])
  })

  it('still tells the other computers a kept starter stopped', async () => {
    started(NOW - MIN, 'lead', 'far-kid', 'm-b')
    keepStarters(dir, [LEAD], NOW)
    const t = setup([kid('kid')])
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    // Each keeps by its own entry: one that did not take the keep closes them as before (R1).
    expect(t.ask.mock.calls).toEqual([['m-b', { action: 'starter_stopped', from: LEAD, at: NOW }, ACROSS_MS]])
    expect(lines(t.log)).toEqual(['[agent-cleanup] kept 1 as the person\'s', '[agent-cleanup] told 1 other computer'])
  })

  it('keeps what a kept starter on another computer started here, when its stop is told', async () => {
    const STOP = NOW - 10 * MIN
    for (const child of ['kid1', 'kid2']) started(STOP - 5 * MIN, 'lead', child, 'm-b')
    started(STOP - 5 * MIN, 'other', 'kid3', 'm-b')
    // Written here by `keep_children { from }`. The same agent id on another computer is another starter.
    keepStarters(dir, [LEAD, { machineId: 'm-c', agentId: 'other' }], NOW)
    const t = setup([far('kid1'), far('kid2'), far('kid3')])
    addStarterStop(dir, { ...LEAD, at: STOP }, NOW)
    addStarterStop(dir, { machineId: 'm-a', agentId: 'other', at: STOP }, NOW)
    t.fire()
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['kid3', 'now']])
    expect(joinedNow()).toEqual({ kid1: NOW, kid2: NOW })
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] kept 2 as the person\'s',
      '[agent-cleanup] closed kid3: the harness that started it on another computer was closed. Its conversation is kept.',
    ])
    // The entry it used is forgotten, and the one it did not use is left.
    expect(readKeptStarters(dir, NOW)).toEqual([{ machineId: 'm-c', agentId: 'other' }])
  })

  it('keeps them when the start\'s ask finds a kept starter stopped', async () => {
    started(50, 'lead', 'kid1', 'm-here')
    keepStarters(dir, [LEAD], NOW)
    const ask = vi.fn(async (_machineId: string, _payload: Record<string, unknown>, _timeoutMs: number): Promise<Record<string, unknown>> =>
      ({ stopped: [{ agentId: 'lead', at: 100 }] }))
    const t = setup([far('kid1')], {}, { ask })
    await t.cleanup.onCoreReady()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(joinedNow()).toEqual({ kid1: NOW })
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped',
      '[agent-cleanup] kept 1 as the person\'s',
    ])
  })

  // A Stop after task the person chose "Only" for, whose turn ended more than 24 hours later.
  it('an entry past 24 hours keeps nothing', async () => {
    keepStarters(dir, [LEAD, { machineId: 'm-a', agentId: 'late' }], NOW)
    const t = setup([kid('a'), kid('b', { parentAgentId: 'late' })])
    t.advance(KEPT_STARTER_MS - 1)
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    t.advance(1)
    t.stopped('late')
    await settle()
    expect(t.closeStarted.mock.calls).toEqual([['b', 'now']])
    expect(joinedNow()).toEqual({ a: NOW + KEPT_STARTER_MS - 1 })
  })

  it('closes nothing while the file cannot be read, and says so once the tries are spent', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // A folder where the file goes: it cannot be read, and is never read as none.
    mkdirSync(keptStartersPath(dir))
    const t = setup([kid('kid')])
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(t.waited).toEqual(Array(CASCADE_TRIES - 1).fill(CASCADE_RETRY_MS))
    expect(lines(t.log)).toEqual(['[agent-cleanup] could not read which harnesses the person kept; closed none'])
    // Read again at the next try: once it can be, what it does not keep closes.
    const again = setup([kid('kid2', { parentAgentId: 'lead2' })], {}, { wait: async () => { rmSync(keptStartersPath(dir), { recursive: true }) } })
    again.stopped('lead2')
    await settle()
    expect(again.closeStarted.mock.calls).toEqual([['kid2', 'now']])
  })

  it('a kept harness is never closed by the idle rule', async () => {
    keepStarters(dir, [LEAD], NOW)
    const t = setup([kid('kid')], { kid: 10 * IDLE_CLOSE_MS })
    t.stopped('lead')
    await settle()
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    expect(t.closeStarted).not.toHaveBeenCalled()
  })

  it('keeps them all the same when the entry cannot be forgotten, and says why by kind', async () => {
    keepStarters(dir, [LEAD], NOW)
    // Another writer's lock, held: this process's own, which is alive.
    writeFileSync(`${keptStartersPath(dir)}.lock`, JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid) }))
    const t = setup([kid('kid')])
    t.stopped('lead')
    await settle()
    expect(t.closeStarted).not.toHaveBeenCalled()
    expect(joinedNow()).toEqual({ kid: NOW })
    expect(lines(t.log)).toEqual([
      '[agent-cleanup] kept 1 as the person\'s',
      '[agent-cleanup] could not forget which harnesses the person kept: FileLockBusy',
    ])
  })
})

// Hachi left the product, and its hand-over with it (#5466): what an older CLI wrote for it in the ledger is read as
// ordinary lines, and the harnesses the former Hachi harness started close as any agent's do.
describe('what the former Hachi harness started, as anything an agent started', () => {
  /** The ledger as an older CLI left it: [lines] written whole. */
  const written = (...lines: object[]) => {
    mkdirSync(dirname(ledgerPath(dir)), { recursive: true })
    writeFileSync(ledgerPath(dir), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
  }
  const HACHI = { machineId: 'machine-1', agentId: 'hachi' }
  const startedByHachi = (agentId: string, machineId = 'machine-1') =>
    ({ at: NOW - MIN, depth: 1, by: { ...HACHI, name: 'Hachi', engine: 'claude', hachi: true }, child: { machineId, agentId, name: agentId } })
  const handed = (agentId: string) => ({ at: NOW - MIN / 2, from: HACHI, handed: { machineId: 'machine-1', agentId } })

  it('closes what it started when it stops, as any starter\'s, one handed when it closed before too, and tells the other machine its stop', async () => {
    // `rev` was handed to the person when Hachi closed once; the harness (dsh `autonomous/hachi`) was resumed since.
    written(startedByHachi('api'), startedByHachi('rev'), startedByHachi('far', 'machine-2'), handed('rev'))
    const lines = readFileSync(ledgerPath(dir), 'utf8')
    const t = setup([kid('api', { parentAgentId: 'hachi' }), kid('rev', { parentAgentId: 'hachi' })])
    await t.cleanup.closeStartedBy('hachi')
    expect(t.closeStarted.mock.calls).toEqual([['api', 'now'], ['rev', 'now']])
    expect(t.log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed api: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] closed rev: the harness that started it was closed. Its conversation is kept.',
      '[agent-cleanup] told 1 other computer',
    ])
    // No hand-over written here. The machine `far` runs on hears the stop as any starter's (#5693).
    expect(readFileSync(ledgerPath(dir), 'utf8')).toBe(lines)
    expect(t.ask.mock.calls).toEqual([['machine-2', { action: 'starter_stopped', from: HACHI, at: NOW }, ACROSS_MS]])
  })

  it('closes one an older CLI handed to the person once it has sat idle, with its one line', async () => {
    written(startedByHachi('kid'), handed('kid'))
    const t = setup([kid('kid', { parentAgentId: 'hachi' })], { kid: IDLE_CLOSE_MS })
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    expect(t.closeStarted.mock.calls).toEqual([['kid', 'idle']])
    expect(t.log.mock.calls).toEqual([['[agent-cleanup] closed kid: another agent started it, and it has sat idle 30 minutes. Its conversation is kept.']])
  })
})

describe('closing a harness another agent started once it has sat idle', () => {
  it(`closes one idle ${IDLE_CLOSE_MS / MIN} minutes after its last answer, once its screen is idle, with one line`, async () => {
    const sessions = [kid('done'), kid('fresh'), row('mine'), kid('unknown')]
    const { cleanup, closeStarted, lastActivity, log, advance } = setup(sessions, { done: IDLE_CLOSE_MS, fresh: IDLE_CLOSE_MS - MIN, mine: 10 * IDLE_CLOSE_MS, unknown: null })
    // Just started, it has seen every harness just now: nothing is closed, nor asked about, for half an hour.
    await cleanup.look()
    expect(closeStarted).not.toHaveBeenCalled()
    expect(lastActivity).not.toHaveBeenCalled()
    advance(IDLE_CLOSE_MS)
    await cleanup.look()
    // The person's own harness is never asked about, and one whose last move is not known is left alone.
    expect(closeStarted.mock.calls).toEqual([['done', 'idle']])
    expect(log.mock.calls).toEqual([['[agent-cleanup] closed done: another agent started it, and it has sat idle 30 minutes. Its conversation is kept.']])
  })

  it('counts a harness starting again (resumed, restored) as moving: the person resumed it to read it', async () => {
    // A resume writes nothing a conversation's time is read from: the one resumed was closed again within a minute.
    const resumed = kid('kid', { processIdentity: { pid: 1, startMarker: 'a', executable: 'claude' } })
    const sessions = [resumed]
    const { cleanup, closeStarted, advance } = setup(sessions, { kid: 3 * IDLE_CLOSE_MS })
    await cleanup.look()
    advance(IDLE_CLOSE_MS - MIN)
    sessions[0] = { ...resumed, processIdentity: { pid: 2, startMarker: 'b', executable: 'claude' } }
    advance(MIN)
    await cleanup.look()
    expect(closeStarted).not.toHaveBeenCalled()
    advance(IDLE_CLOSE_MS)
    await cleanup.look()
    expect(closeStarted.mock.calls).toEqual([['kid', 'idle']])
  })

  it('never closes one the person typed or pasted into, even across a restart', async () => {
    const sessions = [kid('joined')]
    const first = setup(sessions, { joined: 10 * IDLE_CLOSE_MS })
    first.cleanup.port.typed('joined')
    first.cleanup.port.typed('joined')
    await first.cleanup.look()
    first.advance(IDLE_CLOSE_MS)
    await first.cleanup.look()
    expect(first.closeStarted).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(joinedPath(dir), 'utf8'))).toEqual({ version: 1, joined: { joined: NOW } })
    const restarted = setup(sessions, { joined: 10 * IDLE_CLOSE_MS })
    await restarted.cleanup.look()
    restarted.advance(IDLE_CLOSE_MS)
    await restarted.cleanup.look()
    expect(restarted.closeStarted).not.toHaveBeenCalled()
  })

  it('keeps nothing for the person\'s own harness, and an id the core named that it does not list', async () => {
    const { cleanup } = setup([row('mine')])
    cleanup.port.typed('mine')
    expect(() => readFileSync(joinedPath(dir), 'utf8')).toThrow()
    cleanup.port.typed('started-elsewhere')
    expect(JSON.parse(readFileSync(joinedPath(dir), 'utf8')).joined).toEqual({ 'started-elsewhere': NOW })
  })

  it('asks one that would not close again only after a while, quietly, and forgets it once it is gone', async () => {
    const sessions = [kid('busy')]
    const refuse: Record<string, AgentCloseResult> = { busy: { error: 'SESSION_NOT_IDLE', activity: 'working' } }
    // (A refusal for its state is quiet; one for anything else is said once: see below.)
    const { cleanup, closeStarted, log, advance } = setup(sessions, { busy: IDLE_CLOSE_MS }, { refuse })
    await cleanup.look()
    advance(IDLE_CLOSE_MS)
    await cleanup.look()
    advance(ASK_AGAIN_MS - MIN)
    await cleanup.look()
    expect(closeStarted).toHaveBeenCalledTimes(1)
    advance(MIN)
    delete refuse.busy
    await cleanup.look()
    expect(closeStarted).toHaveBeenCalledTimes(2)
    expect(log.mock.calls.map(([line]) => line)).toEqual([expect.stringMatching(/^\[agent-cleanup\] closed busy: .* idle 3\d minutes/)])
    // Refused, then gone: nothing is kept for it, and back it is a new run, seen from then.
    const gone = setup([kid('x')], { x: IDLE_CLOSE_MS }, { refuse: { x: { error: 'SESSION_NOT_IDLE' } } })
    await gone.cleanup.look()
    gone.advance(IDLE_CLOSE_MS)
    await gone.cleanup.look()
    ;(gone.core.agents.live as ReturnType<typeof vi.fn>).mockReturnValue([])
    await gone.cleanup.look()
    ;(gone.core.agents.live as ReturnType<typeof vi.fn>).mockReturnValue([kid('x')])
    await gone.cleanup.look()
    expect(gone.closeStarted).toHaveBeenCalledTimes(1)
    gone.advance(IDLE_CLOSE_MS)
    await gone.cleanup.look()
    expect(gone.closeStarted).toHaveBeenCalledTimes(2)
  })

  it('leaves one that still runs background commands open, says so once, and closes it once it has sat two hours', async () => {
    expect(BACKGROUND_CLOSE_MS).toBe(2 * 60 * 60_000)
    const sessions = [kid('kid')]
    const refuse: Record<string, AgentCloseResult> = { kid: { error: 'SESSION_NOT_IDLE', activity: 'idle', backgroundCommands: 2 } }
    // How long ago its last answer was, at each look.
    const quiet: Record<string, number | null> = { kid: IDLE_CLOSE_MS }
    const t = setup(sessions, quiet, { refuse })
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    t.advance(ASK_AGAIN_MS)
    await t.cleanup.look()
    expect(t.closeStarted.mock.calls).toEqual([['kid', 'idle'], ['kid', 'idle']])
    expect(t.log.mock.calls).toEqual([['[agent-cleanup] left kid open: 2 background commands running']])
    // Two hours after its last answer: closed whatever runs, one line with the count.
    delete refuse.kid
    quiet.kid = BACKGROUND_CLOSE_MS
    t.closeStarted.mockImplementationOnce(async () => { sessions.splice(0, 1); return { closed: true, backgroundCommands: 2 } })
    t.advance(BACKGROUND_CLOSE_MS)
    await t.cleanup.look()
    expect(t.closeStarted).toHaveBeenLastCalledWith('kid', 'idle', true)
    expect(t.log).toHaveBeenLastCalledWith(expect.stringMatching(/^\[agent-cleanup\] closed kid: another agent started it, and it has sat idle \d+ minutes, with 2 background commands running\. Its conversation is kept\.$/))
    // Gone, it is forgotten: back and refused again, it is said again.
    await t.cleanup.look()
    sessions.push(kid('kid'))
    refuse.kid = { error: 'SESSION_NOT_IDLE', activity: 'idle', backgroundCommands: 1 }
    quiet.kid = IDLE_CLOSE_MS
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    expect(t.log).toHaveBeenLastCalledWith('[agent-cleanup] left kid open: 1 background command running')
    expect(t.log).toHaveBeenCalledTimes(3)
  })

  it('past two hours closes one that answers no count with the usual line, and a starter\'s close never says the ceiling', async () => {
    const sessions = [kid('old'), kid('orphan', { parentAgentId: 'gone' })]
    const t = setup(sessions, { old: BACKGROUND_CLOSE_MS })
    await t.cleanup.look()
    t.advance(BACKGROUND_CLOSE_MS)
    await t.cleanup.look()
    await t.cleanup.closeStartedBy('gone')
    expect(t.closeStarted.mock.calls).toEqual([['old', 'idle', true], ['orphan', 'now']])
    expect(t.log.mock.calls.map(([line]) => line)).toEqual([
      '[agent-cleanup] closed old: another agent started it, and it has sat idle 120 minutes. Its conversation is kept.',
      '[agent-cleanup] closed orphan: the harness that started it was closed. Its conversation is kept.',
    ])
  })

  it('says once a close that failed for more than its state, and again only once it has come back', async () => {
    const sessions = [kid('broken')]
    const { cleanup, closeStarted, log, advance, core } = setup(sessions, { broken: IDLE_CLOSE_MS }, { refuse: { broken: { error: 'CLOSE_FAILED', detail: 'Could not save its screen.' } } })
    await cleanup.look()
    advance(IDLE_CLOSE_MS)
    await cleanup.look()
    advance(ASK_AGAIN_MS)
    await cleanup.look()
    expect(closeStarted).toHaveBeenCalledTimes(2)
    expect(log.mock.calls.map(([line]) => line)).toEqual([expect.stringMatching(/^\[agent-cleanup\] could not close broken \(another agent started it, .*\): CLOSE_FAILED$/)])
    ;(core.agents.live as ReturnType<typeof vi.fn>).mockReturnValueOnce([])
    await cleanup.look()
    await cleanup.look()
    advance(IDLE_CLOSE_MS)
    await cleanup.look()
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('looks once at a time, and not at all once stopped', async () => {
    let release!: () => void
    const held = new Promise<void>((done) => { release = done })
    const sessions = [kid('a'), kid('b')]
    const { cleanup, closeStarted, lastActivity, tick, advance } = setup(sessions, { a: IDLE_CLOSE_MS, b: IDLE_CLOSE_MS })
    await cleanup.look()
    advance(IDLE_CLOSE_MS)
    lastActivity.mockImplementationOnce(async () => { await held; return NOW })
    const first = cleanup.look()
    await cleanup.look()
    expect(lastActivity).toHaveBeenCalledTimes(1)
    // Stopped halfway: the rest is left.
    cleanup.port.stop()
    expect(tick()).toBeNull()
    release()
    await first
    expect(closeStarted.mock.calls).toEqual([['a', 'idle']])
    await cleanup.look()
    expect(closeStarted).toHaveBeenCalledTimes(1)
  })

  it('looks every minute, and says a look that failed', async () => {
    const { tick, log } = setup([], {}, { refresh: async () => { throw 'no core' } })
    tick()!()
    await settle()
    expect(log).toHaveBeenCalledWith('[agent-cleanup] a look failed: string')
    vi.useFakeTimers()
    const core = fakeCore({ dataDir: dir, agents: { live: vi.fn(() => []) } })
    const timed = createAgentCleanup(core, { log: vi.fn() })
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS)
    expect(core.agents.live).toHaveBeenCalledTimes(1)
    timed.port.stop()
    await vi.advanceTimersByTimeAsync(5 * LOOK_EVERY_MS)
    expect(core.agents.live).toHaveBeenCalledTimes(1)
  })
})

// A delete erases the opening words of what the harness was told (`harness tell`). The core asked the ledger itself
// until the audit of 2026-11-12: its lock could hold the core's loop for two seconds.
// The clean-up goes by `backgroundCommands` alone (#6127). `inspect`'s other field, `background`, is for the windows' word:
// a clean-up that read it would leave a Codex with a dev server open, and could take a waiting Antigravity for an idle one.
describe('what the clean-up closes beside a command that still runs, through the close service itself', () => {
  const capture = (engine: string, name: string) =>
    readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8')

  /** The clean-up over one harness on [screen], with the core's own close behind it. */
  function closing(session: RegisteredSession, screen: string, over: Partial<ClosingDeps> = {}) {
    const sessions = [session]
    const t = setup(sessions, { [session.agentId]: BACKGROUND_CLOSE_MS })
    const { closeAgentService } = createAgentClosing({
      readScreen: readInlineScreen, captureTerminal: async () => screen, backgroundCommands: (s) => backgroundCommands(s),
      registry: { byAgent: (id: string) => sessions.find((s) => s.agentId === id), list: () => sessions } as unknown as ClosingDeps['registry'],
      cleanupTabs: { refresh: async () => {}, isHidden: () => true, assertHidden: async () => {} },
      watcher: { pollSession: async () => {} } as unknown as ClosingDeps['watcher'],
      sessionTurnState: () => false, openQuestions: { has: () => false },
      terminals: { captureRetained: async () => ({ state: 'succeeded', value: screen }) } as unknown as ClosingDeps['terminals'],
      sessionCheckpoints: { save: async () => {} } as unknown as ClosingDeps['sessionCheckpoints'],
      stopAgent: async (_id, options) => { await options.beforeStop!(session); sessions.splice(0, 1) },
      announceSession: () => {}, engineReady: async () => {}, ...over,
    })
    // As the core asks it for the clean-up (core/api.ts `closeStarted`).
    t.closeStarted.mockImplementation((agentId, mode, pastCeiling) => closeAgentService.request({
      agentId, sessionId: session.sessionId, createdAt: new Date(session.registeredAt).toISOString(), mode, background: pastCeiling ? 'count' : 'refuse' }))
    return { ...t, sessions, dispose: () => closeAgentService.dispose() }
  }

  it('closes an idle Codex whose command still runs, with the usual line', async () => {
    const t = closing(kid('server', { engine: 'codex', runtimes: [] }), capture('codex', 'stop-interrupted-command-left-0.180.0-80x24'))
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    t.dispose()
    expect(t.closeStarted.mock.calls).toEqual([['server', 'idle']])
    expect(t.sessions).toEqual([])
    expect(t.log.mock.calls).toEqual([['[agent-cleanup] closed server: another agent started it, and it has sat idle 30 minutes. Its conversation is kept.']])
  })

  it('leaves an Antigravity whose turn only waits for its command, past two hours too, and says nothing', async () => {
    const t = closing(kid('waiting', { engine: 'agy', runtimes: [] }), capture('agy', 'idle-background-1.6.3-110x32'), {
      // What Antigravity's reader says of a tray with one command: busy by it alone.
      readScreen: async (session, screen) => ({ ...(await readInlineScreen(session, screen))!, background: 1, waits: true }),
      sessionTurnState: () => true, waits: () => true,
    })
    await t.cleanup.look()
    t.advance(IDLE_CLOSE_MS)
    await t.cleanup.look()
    t.advance(BACKGROUND_CLOSE_MS)
    await t.cleanup.look()
    t.dispose()
    expect(t.closeStarted.mock.calls).toEqual([['waiting', 'idle'], ['waiting', 'idle', true]])
    expect(await Promise.all(t.closeStarted.mock.results.map((result) => result.value))).toEqual(
      Array(2).fill({ error: 'SESSION_NOT_IDLE', activity: 'working' }))
    expect(t.sessions).toHaveLength(1)
    expect(t.log).not.toHaveBeenCalled()
  })
})

describe('erasing what a deleted harness was told', () => {
  const told = (agentId: string, probe: string): Told =>
    ({ at: NOW, by: { machineId: 'machine-1', agentId: 'lead' }, told: { machineId: 'machine-1', agentId }, probe })

  it('drops its told lines from the agent ledger, keeps every other line, and says it did', async () => {
    const ledger = new Ledger(ledgerPath(dir))
    ledger.append(told('kid', 'fix the login'))
    ledger.append(told('other', 'write the tests'))
    const { cleanup, log } = setup([])
    expect(await cleanup.port.forgetTold('kid')).toBe(true)
    const kept = readFileSync(ledgerPath(dir), 'utf8')
    expect(kept).not.toContain('fix the login')
    expect(kept).toContain('write the tests')
    // A harness nobody told anything has nothing to erase: done all the same, as every delete asks.
    expect(await cleanup.port.forgetTold('nobody')).toBe(true)
    expect(readFileSync(ledgerPath(dir), 'utf8')).toBe(kept)
    expect(log).not.toHaveBeenCalled()
  })

  // The wait blocks the edge host's process, which other services share: a quarter of a second, not the ledger's two.
  it('gives up on a ledger another writer holds within a quarter of a second, and says so', async () => {
    expect(FORGET_LOCK_WAIT_MS).toBe(250)
    const ledger = new Ledger(ledgerPath(dir))
    ledger.append(told('kid', 'fix the login'))
    // A live writer's lock: this process's own, which is alive.
    writeFileSync(`${ledgerPath(dir)}.lock`, JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid) }))
    const { cleanup, log } = setup([], {}, { forgetLockWaitMs: 30 })
    const began = Date.now()
    expect(await cleanup.port.forgetTold('kid')).toBe(false)
    expect(Date.now() - began).toBeLessThan(1_500)
    expect(readFileSync(ledgerPath(dir), 'utf8')).toContain('fix the login')
    expect(log.mock.calls).toEqual([['[agent-cleanup] could not erase what kid was told: LedgerBusyError']])
  })

  it('says it did not, and why in the log, when the ledger could not be rewritten', async () => {
    // A file where the ledger's folder goes: nothing under it can be locked or written.
    writeFileSync(join(dir, 'agent-client'), '')
    const { cleanup, log } = setup([])
    expect(await cleanup.port.forgetTold('kid-0123456789')).toBe(false)
    expect(log.mock.calls).toEqual([[expect.stringMatching(/^\[agent-cleanup\] could not erase what kid-0123 was told: E[A-Z]+$/)]])
  })
})

describe('what the cleanup keeps and how it runs', () => {
  it('remembers the newest thousand the person joined, and reads a damaged file as none', async () => {
    const full = Object.fromEntries([['old', 1], ['bad', 'x'], ...Array.from({ length: JOINED_MAX - 1 }, (_, i) => [`k${i}`, 2 + i])])
    writeFileSync(joinedPath(dir), JSON.stringify({ version: 1, joined: full }))
    const { cleanup, stopped, closeStarted } = setup([kid('old', { parentAgentId: 'p' }), kid('bad', { parentAgentId: 'p' })])
    stopped('p')
    await settle()
    expect(closeStarted.mock.calls).toEqual([['bad', 'now']])
    cleanup.port.typed('newest')
    const kept = JSON.parse(readFileSync(joinedPath(dir), 'utf8')).joined
    expect(Object.keys(kept)).toHaveLength(JOINED_MAX)
    expect(kept.old).toBeUndefined()
    expect(kept.newest).toBe(NOW)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const damaged of ['{ not json', '{}']) {
      writeFileSync(joinedPath(dir), damaged)
      const fresh = setup([kid('k0', { parentAgentId: 'p' })])
      fresh.stopped('p')
      await settle()
      expect(fresh.closeStarted).toHaveBeenCalledWith('k0', 'now')
    }
  })

  it('says it could not keep a join, and goes on', () => {
    const blocked = join(dir, 'blocked')
    writeFileSync(blocked, '')
    const core = fakeCore({ dataDir: join(blocked, 'data') })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = vi.fn()
    createAgentCleanup(core, { log, every: () => () => {}, watch: () => () => {} }).port.typed('kid')
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[agent-cleanup\] could not keep which harnesses the person joined: E[A-Z]+$/))
  })

  it('a torn agent-cleanup.json is set aside, not written over', () => {
    writeFileSync(joinedPath(dir), '{"')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setup([]).cleanup.port.typed('kid')
    expect(readFileSync(`${joinedPath(dir)}.unreadable`, 'utf8')).toBe('{"')
    expect(JSON.parse(readFileSync(joinedPath(dir), 'utf8'))).toEqual({ version: 1, joined: { kid: NOW } })
    expect(warn).toHaveBeenCalledWith('[state] agent-cleanup.json could not be read (not valid JSON); kept as agent-cleanup.json.unreadable, starting empty.')
  })

  // Read as none, the next join would forget every harness the person joined before, and cleanup could close them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an agent-cleanup.json this account cannot read is not written over', () => {
    setup([]).cleanup.port.typed('kid')
    const before = readFileSync(joinedPath(dir), 'utf8')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(joinedPath(dir), 0o000)
    try { setup([]).cleanup.port.typed('other') } finally { chmodSync(joinedPath(dir), 0o600) }
    expect(readFileSync(joinedPath(dir), 'utf8')).toBe(before)
  })

  it('the save goes through a temporary file renamed onto the target', () => {
    const { cleanup } = setup([])
    disk.events = []
    cleanup.port.typed('kid')
    expect(touching(joinedPath(dir))).toEqual([['rename', '<tmp>', joinedPath(dir)]])
  })

  it('a file at the old temporary name is left alone', () => {
    const old = `${joinedPath(dir)}.tmp`
    writeFileSync(old, 'not ours')
    setup([]).cleanup.port.typed('kid')
    expect(readFileSync(old, 'utf8')).toBe('not ours')
  })

  it('closes nothing, and knows no time, on a core that offers neither', async () => {
    const sessions = [kid('a')]
    const core = fakeCore({ dataDir: dir, agents: { live: vi.fn(() => sessions) } })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    let clock = NOW
    const cleanup = createAgentCleanup(core, { every: () => () => {}, wait: async () => {}, now: () => clock, watch: () => () => {} })
    await cleanup.look()
    clock += IDLE_CLOSE_MS
    await cleanup.look()
    expect(core.agents.live).toHaveBeenCalledTimes(2)
    await cleanup.closeStartedBy('lead')
    expect(log).toHaveBeenCalledWith('[agent-cleanup] could not close a (the harness that started it was closed): UNSUPPORTED')
  })

  it('starts as the agent cleanup\'s port', () => {
    vi.useFakeTimers()
    const ports = emptyPorts()
    startAgentCleanup(fakeCore({ dataDir: dir }), ports)
    expect(ports.agentCleanup).toMatchObject({ typed: expect.any(Function), forgetTold: expect.any(Function), stop: expect.any(Function) })
    ports.agentCleanup!.stop()
  })

  // The Swarm was deleted on 2026-11-14 (services/swarmLeftovers.ts): what it left goes as the edge host starts.
  it('deletes what the Swarm left in the data folder as it starts', async () => {
    mkdirSync(join(dir, 'super-tabs'))
    writeFileSync(join(dir, 'super-tabs', 'retained.json'), '{}')
    const ports = emptyPorts()
    startAgentCleanup(fakeCore({ dataDir: dir }), ports)
    await vi.waitFor(() => expect(existsSync(join(dir, 'super-tabs'))).toBe(false))
    ports.agentCleanup!.stop()
  })
})
