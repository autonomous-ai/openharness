import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CoreApi, TurnLifecycle } from '../core/api.js'
import { tellDevices } from '../devices/listenerClient.js'
import { DONE_QUIET_MS } from '../lib/agentNotifications.js'
import type { LiveEvent } from '../lib/normalize.js'
import { directorySyncSupported } from '../lib/secureState.js'
import type { CoreConnection, ServiceProcessOptions } from './process.js'
import { createRecaps } from './recaps.js'
import { recapsCoreApi, runRecapsService } from './recapsProcess.js'

// The real default reaches a real socket and this process's own channel: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))
vi.mock('../devices/listenerClient.js', () => ({ tellDevices: vi.fn(async () => true) }))
// What the recaps' files went through, in order: each flush, a file or a folder (lib/secureState.ts writes through node:fs).
const disk = vi.hoisted(() => ({ said: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, fsyncSync: (fd: number) => { disk.said.push(actual.fstatSync(fd).isDirectory() ? 'folder' : 'file'); return actual.fsyncSync(fd) } }
})

const dirs: string[] = []
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'recaps-process-')); dirs.push(dir); return dir }
const watching = { device: true, active: true }
const s1 = { sessionId: 's1', agentId: 'a1', subagent: false }
const started = { type: 'turn_started', payload: { userMessage: 'what is the fix?' } } as LiveEvent
const ended = { type: 'turn_ended', payload: {} } as LiveEvent
const lifecycle = (event: TurnLifecycle) => ({ kind: 'lifecycle', event, watchers: watching })

/** A connection to the core that records what it is told and answers `lastTurn` with `turn`. */
function connection(turn: unknown = { assistantText: 'The fix is in.', userMessage: 'what is the fix?' }) {
  const notice = vi.fn()
  const query = vi.fn(async (_name: string, _payload?: Record<string, unknown>) => ({ turn }) as Record<string, unknown>)
  const said = (kind: string) => notice.mock.calls.filter(([k]) => k === kind).map(([, payload]) => payload)
  return { core: { query, notice } satisfies CoreConnection, notice, query, said }
}

describe('the recaps in their own process', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    disk.said = []
  })

  const setup = (over: Partial<Parameters<typeof runRecapsService>[0]> = {}) => {
    let options: ServiceProcessOptions | null = null
    let api: CoreApi | null = null
    const service = { stop: vi.fn(() => { disk.said.push('stop') }) }
    const dataDir = temp()
    const handle = runRecapsService({
      dataDir, socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return service },
      // Never Jev: a test reaches no network, and a key on this computer must not change what it sees.
      create: (core, opts) => { api = core; return createRecaps(core, { recapForce: false, recapWithoutDevice: () => true,
        decideTier: async () => ({ tier: 'list', by: 'test', detail: '', ms: 0 }), ...opts }) },
      ...over,
    })
    return { options: options!, api: api!, service, handle, dataDir }
  }

  it('reaches the core as `recaps`, through the socket and token it was given, and answers the apps nothing', () => {
    const { options } = setup()
    expect(options).toMatchObject({ name: 'recaps', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    expect(Object.keys(options.requests)).toEqual(['liveCards'])
  })

  it('reports live work to this machine with no display, even if the listener fails, and releases it on disconnect and stop', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.useFakeTimers()
    const { options, handle, dataDir } = setup()
    const core = connection()
    options.onConnected!(core.core)
    const live = (events: LiveEvent[], replay = false) => options.onEvent!({
      kind: 'lifecycle', event: { kind: 'events', session: { ...s1, engine: 'codex' }, events, replay },
      watchers: { active: false, device: false },
    })
    const delta = { type: 'text_delta', payload: { content: 'Work underway' } } as const
    live([started, delta, ended], true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(tellDevices).not.toHaveBeenCalled()
    vi.mocked(tellDevices).mockRejectedValueOnce(Error('listener unavailable'))
    live([started, delta])
    expect(core.said('recaps').at(-1)).toMatchObject({ recaps: { busy: true } })
    await vi.advanceTimersByTimeAsync(20)
    expect(tellDevices).toHaveBeenCalledTimes(1)
    expect(vi.mocked(tellDevices).mock.calls[0].slice(0, 2)).toEqual([dataDir, {
      type: 'chiefSignal', events: [expect.objectContaining({ kind: 'request', agent: 'a1', session: 's1', text: 'what is the fix?' })],
    }])
    options.onDisconnected!()
    await vi.advanceTimersByTimeAsync(5000)
    expect(tellDevices).toHaveBeenCalledTimes(1)
    options.onConnected!(connection().core)
    live([delta, ended])
    await vi.advanceTimersByTimeAsync(20)
    expect(vi.mocked(tellDevices).mock.calls[1][1].events).toMatchObject([
      { kind: 'progress', text: 'Work underway' }, { kind: 'end' },
    ])
    live([delta])
    await handle.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(tellDevices).toHaveBeenCalledTimes(2)
  })

  // Its saves are renamed whole, never flushed (a cache write, lib/secureState.ts). The one as the process stops cleanly
  // (a stop, an update, a handover: every one ends in `hostServices`' leave, services/process.ts) is, so a restart loses
  // no recap.
  it('saves what it holds, flushed, as its process stops, then lets go of the core', async () => {
    const { options, handle, dataDir } = setup()
    options.onEvent!(lifecycle({ kind: 'events', session: s1, events: [started], replay: false }))
    expect(disk.said).toEqual([])
    await handle.stop()
    const files = ['summaries.json', 'summaries-history.json', 'summaries-fulltext.json', 'summaries-asks.json']
    expect(disk.said).toEqual([...files.flatMap(() => directorySyncSupported() ? ['file', 'folder'] : ['file']), 'stop'])
    expect(JSON.parse(readFileSync(join(dataDir, 'summaries-asks.json'), 'utf8'))).toEqual({ s1: ['what is the fix?'] })
  })

  it('cuts a turn\'s recap, sends its cards and recap as notices, and says what it now holds of the session', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.useFakeTimers()
    const { options } = setup()
    const core = connection()
    options.onConnected!(core.core)
    options.onEvent!(lifecycle({ kind: 'events', session: s1, events: [started], replay: false }))
    expect(core.said('recaps').at(-1)).toMatchObject({ sessionId: 's1', recaps: { asks: ['what is the fix?'], busy: true } })
    options.onEvent!(lifecycle({ kind: 'events', session: s1, events: [ended], replay: false }))
    // The recap is told once the turn's end stays quiet for DONE_QUIET_MS (lib/agentNotifications.ts).
    await vi.advanceTimersByTimeAsync(DONE_QUIET_MS)
    await vi.waitFor(() => expect(core.said('summary')).toHaveLength(1))
    expect(core.query).toHaveBeenCalledWith('lastTurn', { sessionId: 's1' })
    expect(core.said('summary')[0]).toMatchObject({ frame: { type: 'turn_summary', agentId: 'a1', dbSessionId: 's1', payload: { tier: 'list' } } })
    expect(core.said('card').map(({ frame }) => frame.payload.kind)).toEqual(['turn_started', 'processing', 'done', 'summary'])
    expect(core.said('recaps').at(-1)).toMatchObject({ sessionId: 's1', recaps: { busy: false, history: [expect.any(String)] } })
    // A change is said once: a beat that changes nothing says nothing more.
    const before = core.said('recaps').length
    options.onEvent!(lifecycle({ kind: 'beat', session: s1, working: false }))
    expect(core.said('recaps')).toHaveLength(before)
  })

  it('tells a core that connects everything it holds, and a new connection everything again', () => {
    const { options } = setup()
    options.onEvent!(lifecycle({ kind: 'events', session: s1, events: [started], replay: false }))
    const first = connection()
    options.onConnected!(first.core)
    expect(first.said('recaps')).toMatchObject([{ sessionId: 's1', recaps: { busy: true } }])
    options.onDisconnected!()
    // While no core listens, nothing is said, and the change waits for the next connection.
    options.onEvent!(lifecycle({ kind: 'cancelled', session: s1 }))
    expect(first.said('recaps')).toHaveLength(1)
    const second = connection()
    options.onConnected!(second.core)
    expect(second.said('recaps')).toMatchObject([{ sessionId: 's1', recaps: { busy: false } }])
  })

  it('cuts no recap when the core is not there to read the turn, or reads none', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { api } = setup()
    expect(await api.transcripts.lastTurn('s1')).toBeNull()
    const { options, api: connected } = setup()
    options.onConnected!(connection('not a turn').core)
    expect(await connected.transcripts.lastTurn('s1')).toBeNull()
  })

  it('answers the core\'s one question: the cards of every turn still at work', async () => {
    const { options } = setup()
    options.onEvent!(lifecycle({ kind: 'events', session: s1, events: [started], replay: false }))
    options.onEvent!(lifecycle({ kind: 'beat', session: s1, working: true }))
    expect(await options.requests.liveCards({}, { local: true, owner: true })).toMatchObject({ cards: [{ dbSessionId: 's1', payload: { kind: 'processing' } }] })
  })

  it('takes only what reads as a lifecycle event', () => {
    const { options } = setup()
    const core = connection()
    options.onConnected!(core.core)
    for (const payload of [{ kind: 'lifecycle' }, { kind: 'lifecycle', event: { kind: 'stopped', sessionId: 's1' } }, { kind: 'other', event: { kind: 'rejoined', working: [] }, watchers: watching }, { kind: 'lifecycle', event: 'x', watchers: watching }, { kind: 'lifecycle', event: {}, watchers: watching }]) {
      options.onEvent!(payload as Record<string, unknown>)
    }
    expect(core.notice).not.toHaveBeenCalled()
  })

  it('drops a card or a recap said while no core is connected', () => {
    const { api } = setup()
    expect(() => api.clients.turnCard({ type: 'commander_event', agentId: 'a', dbSessionId: 's', payload: {} })).not.toThrow()
    expect(() => api.clients.turnSummary({ type: 'turn_summary' })).not.toThrow()
  })

  it('runs on a core API that reaches the core only through these three ways, and holds no credential', async () => {
    const ways = { turnCard: vi.fn(), turnSummary: vi.fn(), lastTurn: vi.fn(async () => null) }
    const api = recapsCoreApi('/data', ways)
    expect(api.dataDir).toBe('/data')
    expect(api.transcripts.lastTurn).toBe(ways.lastTurn)
    expect(api.clients.turnCard).toBe(ways.turnCard)
    expect(api.clients.turnSummary).toBe(ways.turnSummary)
    await expect(api.account.accessToken()).rejects.toThrow('recaps holds no credential')
    // None of the account's backend, Jev's old route included (#2540's review): each answers as no core to ask.
    expect(await api.account.backend('POST', '/api/route/jev', { state: {} })).toMatchObject({ status: 503 })
    expect(await api.account.backend('POST', '/api/machines', {})).toMatchObject({ status: 503 })
  })

  it('never asks the core for Jev', async () => {
    const { options, api } = setup()
    const core = connection()
    options.onConnected!(core.core)
    expect(await api.account.backend('POST', '/api/route/jev', { state: 1 })).toMatchObject({ status: 503 })
    expect(core.query).not.toHaveBeenCalled()
  })

  it('runs on the real service process unless told otherwise', async () => {
    const { runServiceProcess } = await import('./process.js')
    runRecapsService({ dataDir: temp(), socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    expect(runServiceProcess).toHaveBeenCalledWith(expect.objectContaining({ name: 'recaps' }))
  })
})
