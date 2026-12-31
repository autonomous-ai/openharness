// The fleet service: the machine list kept fresh, the lane to the other machines, the router every
// turn goes through, and ⌘K's two requests answered from it — with the dial nowhere in sight.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../config/env.js'
import type { DeviceLinkOpts } from '../device/deviceLink.js'
import { MachineListCache } from '../device/machineList.js'
import type { RegisteredSession } from '../lib/registry.js'
import { routeVoiceTask, type RouteDecision, type RouterAgent } from '../lib/voiceRouter.js'
import { fakeCore } from '../testing/fakeCore.js'
import { FAIL, ServiceUnavailableError, type BackendNotice, type CoreApi } from '../core/api.js'
import { createPartGuard } from './devicesGuard.js'
import { FLEET_FALLBACKS, FLEET_UNAVAILABLE, startFleet, type Fleet, type FleetDeps } from './fleet.js'

// The lane is a cloud socket and the pinned keys a file under the data folder: neither in a test.
const lane = vi.hoisted(() => ({
  opts: null as DeviceLinkOpts | null,
  frames: null as ((frame: Record<string, unknown>) => void) | null,
  stop: vi.fn(),
  rpc: vi.fn(async (_type: string, ..._rest: unknown[]): Promise<Record<string, unknown>> => ({})),
  sendSealed: vi.fn(async () => {}),
  online: vi.fn(async () => {}),
  attach: vi.fn(async (_machineId: string) => {}),
  release: vi.fn(),
  holdForSend: vi.fn(async (_hold: boolean) => {}),
  establish: vi.fn(async (_machineId: string) => {}),
  dialsChanged: vi.fn(),
  gone: new Set<(machineId: string) => void>(),
  alive: new Set<(machineId: string) => void>(),
  opened: new Set<() => void>(),
  peers: new Map<string, { pub: string }>(),
}))
vi.mock('../device/deviceLink.js', () => ({
  SESSION_GONE: 'E2EE_SESSION_GONE',
  DeviceLink: class {
    selectedMachine = ''
    constructor(opts: DeviceLinkOpts) { lane.opts = opts }
    onFrame(cb: (frame: Record<string, unknown>) => void) { lane.frames = cb; return () => {} }
    onUndelivered() { return () => {} }
    onAlive(cb: (machineId: string) => void) { lane.alive.add(cb); return () => { lane.alive.delete(cb) } }
    onGone(cb: (machineId: string) => void) { lane.gone.add(cb); return () => { lane.gone.delete(cb) } }
    onOpen(cb: () => void) { lane.opened.add(cb); return () => { lane.opened.delete(cb) } }
    stop() { lane.stop() }
    rpc(...args: [string, ...unknown[]]) { return lane.rpc(...args) }
    holdForSend(hold: boolean) { return lane.holdForSend(hold) }
    establish(machineId: string) { return lane.establish(machineId) }
    dialsChanged() { lane.dialsChanged() }
    sendSealed(...args: unknown[]) { return lane.sendSealed(...(args as [])) }
    online() { return lane.online() }
    attach(machineId: string) { return lane.attach(machineId) }
    release() { lane.release() }
    resetSession() { return false }
  },
}))
vi.mock('../lib/e2ee/machinePeers.js', () => ({
  MachinePeerStore: class { get(machineId: string) { return lane.peers.get(machineId) ?? null } },
}))
vi.mock('../lib/voiceRouter.js', () => ({ routeVoiceTask: vi.fn() }))

const route = vi.mocked(routeVoiceTask)

const session = (agentId: string, registeredAt = 1, engine = 'claude') =>
  ({ agentId, registeredAt, engine, sessionId: `s-${agentId}` }) as unknown as RegisteredSession

type Row = { machineId: string; name: string; state: 'ready' | 'offline' | 'unknown' | 'needs-link'; authMode: 'remote'; local: boolean }
const THIS: Row = { machineId: 'mine', name: 'This one', state: 'ready', authMode: 'remote', local: true }
const OTHER: Row = { machineId: 'other', name: 'office-imac', state: 'ready', authMode: 'remote', local: false }

function machinesOf(rows: Row[] = [THIS, OTHER]) {
  return {
    list: vi.fn(() => ({ machines: rows, source: 'backend' as const })),
    find: vi.fn((machineId: string) => rows.find((row) => row.machineId === machineId)),
    adopt: vi.fn(() => true),
    refresh: vi.fn(async () => {}),
    applyLive: vi.fn(() => false),
    onOnline: vi.fn(() => () => {}),
  }
}

/** This computer as the core names it: its ids, its name and its account's environment. */
function coreOf(over: { machineId?: () => string } = {}, core: CoreApi = fakeCore()): CoreApi {
  return {
    ...core,
    machine: { id: over.machineId ?? (() => 'mine'), computerId: () => 'computer-1', name: () => 'MacbookPro.local' },
    account: { ...core.account, environment: () => 'test-env' },
  }
}

function setup(over: Partial<FleetDeps> & { machineId?: () => string } = {}, base = fakeCore()) {
  const machines = machinesOf()
  const { machineId, ...rest } = over
  const core = coreOf({ machineId }, base)
  const deps: FleetDeps = {
    machines: machines as unknown as MachineListCache,
    desk: () => [],
    dials: () => 0,
    ...rest,
  }
  const { fleet, router } = startFleet(core, deps)
  return { router, fleet: fleet as Fleet, deps, machines, core }
}

const decision = (over: Partial<RouteDecision> = {}): RouteDecision =>
  ({ agentId: 'a1', confidence: 1, reason: 'only agent in machine', needNewAgent: false, via: 'only-agent', ...over })

let log: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  lane.peers = new Map([['other', { pub: 'pinned' }]])
  lane.gone.clear()
  lane.alive.clear()
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  route.mockReset()
  lane.stop.mockReset()
  lane.rpc.mockReset().mockResolvedValue({})
  lane.sendSealed.mockReset()
  lane.holdForSend.mockReset().mockResolvedValue(undefined)
  lane.establish.mockReset().mockResolvedValue(undefined)
  lane.dialsChanged.mockReset()
})

describe('the machine list', () => {
  // Spec 2026-11-02-poll-cost Part 4.4: read every 60 s by every daemon with a dial, almost always unchanged.
  it('the fleet\'s machine list is served for 45 s and refreshed on machines_changed, every 5 minutes until the fleet stops', () => {
    vi.useFakeTimers()
    const base = fakeCore()
    let told: ((notice: BackendNotice) => void) | undefined
    const unsubscribe = vi.fn()
    vi.mocked(base.account.onNotice).mockImplementation((listener) => { told = listener; return unsubscribe })
    const { fleet, machines } = setup({ dials: () => 1 }, base)
    expect(machines.refresh.mock.calls).toEqual([[{ maxAgeMs: 45_000 }]])
    vi.advanceTimersByTime(299_999)
    expect(machines.refresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(machines.refresh.mock.calls).toEqual([[{ maxAgeMs: 45_000 }], [{ maxAgeMs: 45_000 }]])
    // A machine added, renamed or removed: read now, whatever the list's age. Who uses a harness here is not the list.
    told!({ type: 'machines_changed', reason: 'renamed' })
    told!({ type: 'machines_changed', reason: 'harness_shares' })
    told!({ type: 'desk_changed', revision: 0 })
    expect(machines.refresh.mock.calls.slice(2)).toEqual([[{ maxAgeMs: 0 }]])
    fleet.stop()
    expect(lane.stop).toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(600_000)
    expect(machines.refresh).toHaveBeenCalledTimes(3)
  })

  // #5597 (Q6): a devices process woken with no dial here reads machines.json at its start, then the list comes live on
  // its lane. Read from the backend only while a dial is greeted here, or once when the list is shown stale.
  it('reads the list at its start and every 5 minutes only with a dial here', () => {
    vi.useFakeTimers()
    const none = setup()
    vi.advanceTimersByTime(600_000)
    expect(none.machines.refresh).not.toHaveBeenCalled()
    none.fleet.stop()
    const one = setup({ dials: () => 1 })
    expect(one.machines.refresh.mock.calls).toEqual([[{ maxAgeMs: 45_000 }]])
    vi.advanceTimersByTime(300_000)
    expect(one.machines.refresh.mock.calls).toEqual([[{ maxAgeMs: 45_000 }], [{ maxAgeMs: 45_000 }]])
    one.fleet.stop()
  })

  it('reads the list once when a first dial is greeted', () => {
    vi.useFakeTimers()
    let dials = 0
    const { fleet, machines } = setup({ dials: () => dials })
    // Still none: the hello is told, and nothing is read.
    fleet.dialsChanged()
    expect(lane.dialsChanged).toHaveBeenCalledOnce()
    expect(machines.refresh).not.toHaveBeenCalled()
    dials = 1
    fleet.dialsChanged()
    expect(machines.refresh.mock.calls).toEqual([[{ maxAgeMs: 45_000 }]])
    // A second dial is no first one.
    dials = 2
    fleet.dialsChanged()
    expect(machines.refresh).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(300_000)
    expect(machines.refresh).toHaveBeenCalledTimes(2)
    // The last dial goes: the timer reads nothing more.
    dials = 0
    fleet.dialsChanged()
    vi.advanceTimersByTime(600_000)
    expect(machines.refresh).toHaveBeenCalledTimes(2)
    expect(lane.dialsChanged).toHaveBeenCalledTimes(4)
    // A list shown stale (a sync or a host's answer that contradicts it) is read once, within 45 s.
    fleet.readList()
    expect(machines.refresh.mock.calls[2]).toEqual([{ maxAgeMs: 45_000 }])
    fleet.stop()
  })
})

// #6094: the relay answers for a machine the list shows offline without a dial, and only a list that shows it back ends that.
describe('a machine that comes online on the lane', () => {
  const status = (online: boolean, machineId = 'other') => lane.frames!({ type: 'machines_status', payload: { statuses: [{ machineId, online }] } })

  /** The fleet on a list its devices process loaded from machines.json, as at its start: no live state known, and the
   *  last list the gateway read saying [filed] of both machines. */
  function woken(filed: 'running' | 'stopped') {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-machines-'))
    writeFileSync(join(dir, 'machines.json'), JSON.stringify({
      machines: [THIS, OTHER], body: { machines: [{ machineId: 'mine', status: filed }, { machineId: 'other', status: filed }] }, bodyOwner: 'mine',
    }))
    const read = vi.fn(async () => ({ status: 200, body: { machines: [{ machineId: 'other', status: 'running' }] } }))
    const machines = new MachineListCache(read, () => 'computer-1', () => {}, dir, () => null, false)
    return { read, fleet: setup({ machines }).fleet }
  }

  it('has the list read once, and not for the same status again', async () => {
    const { read, fleet } = woken('running')
    status(false)
    expect(read).not.toHaveBeenCalled()
    status(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    status(true)
    expect(read).toHaveBeenCalledOnce()
    fleet.stop()
  })

  // Both computers restarted: the devices are woken after the late one is back, so the lane never says it was away.
  it('has the list read once when the list on file says offline and the lane\'s first says online', async () => {
    const { read, fleet } = woken('stopped')
    status(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    status(true)
    expect(read).toHaveBeenCalledOnce()
    fleet.stop()
  })

  // #5597 (Q6): a devices process woken with no dial here reads no list, and its lane's first word is every machine's.
  it('has nothing read when the list on file says it was up', () => {
    const { read, fleet } = woken('running')
    status(true)
    expect(read).not.toHaveBeenCalled()
    fleet.stop()
  })

  // The gateway often read the list before this computer's own link was up, and the relay never dials this computer.
  it('has nothing read for this computer itself', () => {
    const { read, fleet } = woken('stopped')
    status(true, 'mine')
    status(false, 'mine')
    status(true, 'mine')
    expect(read).not.toHaveBeenCalled()
    fleet.stop()
  })

  it('has nothing read once the fleet stopped', () => {
    const { read, fleet } = woken('running')
    status(false)
    fleet.stop()
    status(true)
    expect(read).not.toHaveBeenCalled()
  })
})

describe('the notice lane (#5597)', () => {
  it('passes the greeted dials to the hello', () => {
    let dials = 0
    setup({ dials: () => dials })
    expect(lane.opts!.dials!()).toBe(0)
    dials = 2
    expect(lane.opts!.dials!()).toBe(2)
  })

  it('holds the lane for sending and asks sealed only', async () => {
    const { fleet } = setup()
    fleet.laneForSend(true)
    fleet.laneForSend(false)
    expect(lane.holdForSend.mock.calls).toEqual([[true], [false]])
    fleet.laneEstablish('other')
    expect(lane.establish).toHaveBeenCalledWith('other')
    // A failure is logged by its kind, never its words or the machine, and goes no further.
    lane.holdForSend.mockRejectedValueOnce(new Error('Unexpected server response: 429'))
    lane.establish.mockRejectedValueOnce(Object.assign(new Error('the machine did not answer the E2EE hello'), { code: 'HELLO_TIMEOUT' }))
    fleet.laneForSend(true)
    fleet.laneEstablish('other')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(log).toHaveBeenCalledWith('[device] lane · hold · Error')
    expect(log).toHaveBeenCalledWith('[device] lane · establish · HELLO_TIMEOUT')
    lane.rpc.mockResolvedValueOnce({ requestId: 'r1', taken: ['c1'] })
    expect(await fleet.laneAsk('other', 'notice_post', { kind: 'post' }, 15_000)).toEqual({ ok: true, answer: { requestId: 'r1', taken: ['c1'] } })
    expect(lane.rpc).toHaveBeenLastCalledWith('notice_post', { kind: 'post' }, 'other', { sealedOnly: true, timeoutMs: 15_000 })
    // The machine's refusal, an older CLI's or a timeout is an answer, asked once.
    lane.rpc.mockRejectedValueOnce(new Error('UNSUPPORTED'))
    expect(await fleet.laneAsk('other', 'notice_close', { ids: ['c1'] }, 15_000)).toEqual({ ok: false, error: 'UNSUPPORTED' })
    expect(lane.rpc).toHaveBeenCalledTimes(2)
    lane.rpc.mockRejectedValueOnce(Object.assign(new Error('notice_close timed out'), { code: 'REQUEST_TIMEOUT' }))
    expect(await fleet.laneAsk('other', 'notice_close', { ids: ['c1'] }, 15_000)).toEqual({ ok: false, error: 'REQUEST_TIMEOUT' })
  })

  // The backend holds at most 16 machines on a lane and lets the one used longest ago go: the far machine then knows no
  // session for what comes next, and says so. The request is asked once more under a new session, within its own time.
  it('asks once more when its machine no longer knows the session, and fails by name the second time', async () => {
    vi.useFakeTimers()
    const { fleet } = setup()
    lane.rpc.mockRejectedValueOnce(new Error('E2EE_SESSION_GONE')).mockResolvedValueOnce({ taken: [] })
    expect(await fleet.laneAsk('other', 'notice_post', { kind: 'post' }, 25_000)).toEqual({ ok: true, answer: { taken: [] } })
    expect(lane.rpc).toHaveBeenCalledTimes(2)
    lane.rpc.mockReset()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('E2EE_SESSION_GONE')), 10_000) }))
      .mockRejectedValueOnce(new Error('E2EE_SESSION_GONE'))
    const asked = fleet.laneAsk('other', 'notice_answer', { id: 'c1' }, 25_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await asked).toEqual({ ok: false, error: 'E2EE_SESSION_GONE' })
    expect(lane.rpc.mock.calls.map((call) => call[3])).toEqual([{ sealedOnly: true, timeoutMs: 25_000 }, { sealedOnly: true, timeoutMs: 15_000 }])
    // Refused when its time is up: not asked again.
    lane.rpc.mockReset()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('E2EE_SESSION_GONE')), 25_000) }))
    const late = fleet.laneAsk('other', 'notice_post', { kind: 'sync' }, 25_000)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await late).toEqual({ ok: false, error: 'E2EE_SESSION_GONE' })
    expect(lane.rpc).toHaveBeenCalledOnce()
  })

  it('tells a gone and an alive machine, and the lane\'s socket opened', () => {
    const { fleet } = setup()
    const heard: unknown[] = []
    const stop = fleet.onLane((event) => heard.push(event))
    for (const cb of [...lane.gone]) cb('other')
    for (const cb of [...lane.alive]) cb('other')
    for (const cb of [...lane.opened]) cb()
    stop()
    for (const cb of [...lane.gone]) cb('other')
    for (const cb of [...lane.alive]) cb('other')
    for (const cb of [...lane.opened]) cb()
    expect(heard).toEqual([{ kind: 'gone', machineId: 'other' }, { kind: 'alive', machineId: 'other' }, { kind: 'open' }])
  })

  // Through the devices' guard a rejection is a failure of the fleet, and five in a minute switch it off: sixteen hosts on
  // an older CLI, or offline, would take ⌘K and the dial's routing with them.
  it('counts no refusal on the lane as a failure of the fleet', async () => {
    const guard = createPartGuard({ log: vi.fn() })
    const guarded = guard.start('fleet', () => setup().fleet, FLEET_FALLBACKS)!
    lane.rpc.mockRejectedValue(new Error('notice_post timed out'))
    for (let i = 0; i < 6; i++) {
      expect(await guarded.laneAsk('other', 'notice_post', { kind: 'post' }, 15_000)).toEqual({ ok: false, error: 'notice_post timed out' })
    }
    expect(guard.isOff('fleet')).toBe(false)
  })
})

describe('the lane to the other machines', () => {
  it('signs in and seals through the core, holding no credential, reading the pinned keys and this machine’s id fresh', async () => {
    let machineId = ''
    const { router, core } = setup({ machineId: () => machineId })
    const opts = lane.opts!
    expect(opts).toMatchObject({ backendWsBase: env.BACKEND_WS_URL, computerId: 'computer-1', autonomousEnv: 'test-env' })
    // Its tokens are the core's session's, a forced refresh included; its sessions the gateway's.
    expect(await opts.auth.accessToken({ force: true, failedToken: 'old' })).toBe('token')
    expect(core.account.accessToken).toHaveBeenCalledWith({ force: true, failedToken: 'old' })
    expect(opts.seal).toBe(core.account.lane)
    expect(Object.keys(opts)).not.toContain('identity')
    expect(opts.peer('other')).toEqual({ pub: 'pinned' })
    expect(opts.peer('third')).toBeNull()
    lane.peers.set('third', { pub: 'later' })
    expect(opts.peer('third')).toEqual({ pub: 'later' })
    expect(opts.localMachineId()).toBe('')
    // Before this computer has a machine id, its row is named by its computer id.
    expect(router.localId()).toBe('cable:computer-1')
    machineId = 'mine'
    expect(opts.localMachineId()).toBe('mine')
    opts.log('device: connecting')
    expect(log).toHaveBeenCalledWith('[device] device: connecting')
    // A machine with no pinned key is reachable but unreadable, and the wheel says so.
    lane.peers.delete('other')
    expect((await router.listMachines()).machines.find((m) => m.id === 'other')?.state).toBe('needs-link')
    lane.peers.set('other', { pub: 'pinned' })
    expect((await router.listMachines()).machines.find((m) => m.id === 'other')?.state).toBe('ready')
  })

  it('notes which machine a card came from, so a question from an agent never listed is named and routed home', () => {
    const { router } = setup()
    lane.frames!({ type: 'node_status', machineId: 'other', payload: { online: true } })
    expect(router.machineOf('other')).toBe('')
    lane.frames!({ type: 'commander_question', machineId: 'other', agentId: 'r9', payload: { requestId: 'q1', questions: [] } })
    expect(router.machineOf('r9')).toBe('other')
    expect(router.describe('r9')).toEqual({ name: '', engine: '', machine: '' })
  })

  it('reaches another machine’s agents over the lane, and says when it could not', async () => {
    lane.rpc.mockImplementation(async (type: string) => {
      if (type === 'agents_list') return { agents: [{ id: 'r1', name: 'api', engine: 'claude' }] }
      throw new Error('timed out')
    })
    const { router, fleet } = setup()
    await router.listAgentsFlat()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await router.listAgentsFlat()).map((a) => a.id)).toEqual(['r1'])
    // The machine by its id: its name (office-imac) is a person's, or the computer's.
    expect(log).toHaveBeenCalledWith('[cable] cable: other → 1 agents')
    expect(fleet.sendTurn('r1', 'ship it')).toEqual({ ok: true })
    expect(lane.sendSealed).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', machineId: 'other' }))
    expect(await router.recentSummaries('r1')).toEqual([])
    expect(log).toHaveBeenCalledWith('[device] device: agent_recent r1 failed (Error)')
  })
})

describe('this computer’s side of every route', () => {
  it('goes through the core’s own doors', async () => {
    const core = fakeCore({
      agents: {
        advertised: vi.fn(() => [session('a1')]),
        displayName: vi.fn(() => 'api'),
        runtimeProfile: vi.fn(() => 'runtime-v1:s-a1:claude:opus@high'),
        fork: vi.fn(async () => ({ ok: true as const, agentId: 'a1-fork' })),
        runtimeModels: vi.fn(async () => [{ id: 'opus', displayName: 'Opus' }]),
      },
      turns: { recent: vi.fn(async () => [{ recap: 'Done', text: 'Done' }]), asks: vi.fn(async () => ['what next?']) },
      questions: { answerReviewed: vi.fn(async () => true) },
    })
    // Asked as the dial asks it: through the port, the router's own answers.
    const { fleet } = setup({ desk: () => ['a1'] }, core)
    expect(await fleet.listAgentsFlat()).toEqual([
      { id: 'a1', name: 'api', engine: 'claude', machineId: 'mine', machine: 'MacbookPro.local', model: 'opus', effort: 'high' },
    ])
    expect(await fleet.activityTimes()).toBeInstanceOf(Map)
    expect(fleet.sendTurn('a1', 'hello')).toEqual({ ok: true })
    expect(core.turns.send).toHaveBeenCalledWith('a1', 'hello')
    expect(fleet.routeSend('a1', 'from cmd-k')).toEqual({ ok: true })
    expect(core.turns.send).toHaveBeenLastCalledWith('a1', 'from cmd-k')
    // The router takes a dial's presses, here or from another computer: the person's own (#6252).
    fleet.stopTurn('a1')
    expect(core.turns.stop).toHaveBeenCalledWith('a1', 'device')
    fleet.answer('a1', 'q', { scope: 'File' })
    expect(core.questions.answer).toHaveBeenCalledWith('a1', 'q', { scope: 'File' })
    const reviewed = { agentId: 'a1', requestId: 'q', questions: [], answers: {}, selections: {} }
    expect(await fleet.answerReviewed(reviewed)).toEqual({ ok: true })
    expect(core.questions.answerReviewed).toHaveBeenCalledWith(reviewed)
    expect(await fleet.recentSummaries('a1')).toEqual([{ recap: 'Done', text: 'Done', ask: '' }])
    expect(core.turns.recent).toHaveBeenCalledWith('a1', 3)
    expect(await fleet.recentAsks('a1')).toEqual(['what next?'])
    fleet.updateAgent('a1', 'sonnet', 'low')
    expect(core.agents.setRuntime).toHaveBeenCalledWith('a1', 'sonnet', 'low')
    expect(await fleet.listModels('a1')).toEqual(['opus'])
    expect(await fleet.forkAgent('a1')).toEqual({ result: { ok: true, agentId: 'a1-fork' }, machineId: 'mine', asked: true })
    expect(core.agents.fork).toHaveBeenCalledWith('a1')
  })
})

describe('what the dial asks through the port', () => {
  it('is the router\'s: its machines, what it knows of an agent, the person\'s last turn, and the lane', async () => {
    const core = fakeCore({ agents: { advertised: vi.fn(() => [session('a1')]), displayName: vi.fn(() => 'api') } })
    const { fleet } = setup({}, core)
    const { machines, source } = await fleet.listMachines()
    expect(source).toBe('backend')
    expect(machines.map((m) => m.id)).toEqual(['mine', 'other'])
    await fleet.listAgentsFlat()
    expect(fleet.agentTotal()).toBe(1)
    expect(fleet.describe('a1')).toEqual({ name: 'api', engine: 'claude', machine: 'MacbookPro.local' })
    fleet.noteAgent('other', 'r9')
    expect(fleet.machineOf('r9')).toBe('other')
    expect(fleet.knows('a1')).toBe(true)
    expect(fleet.isLocalAgent('r9')).toBe(false)
    expect(fleet.canSpeakQuestion('a1')).toBe(true)
    expect(fleet.lastRouted()).toBeUndefined()
    fleet.sendTurn('a1', 'hello')
    expect(fleet.lastRouted()).toMatchObject({ agentId: 'a1' })
    fleet.spokeTo('r9')
    expect(fleet.lastRouted()).toMatchObject({ agentId: 'r9' })
    // The lane: there while signed in, held for a dial, and let go of.
    expect(fleet.hasLane()).toBe(true)
    expect(await fleet.online()).toEqual({ ok: true })
    expect(await fleet.select('other')).toEqual({ ok: true })
    fleet.release(true)
    expect(lane.release).toHaveBeenCalled()
  })

  it('carries the other machines\' cards to whoever listens, until they stop', () => {
    const { fleet } = setup()
    const heard: unknown[] = []
    const stop = fleet.onEvent((event) => heard.push(event))
    lane.frames!({ type: 'commander_event', machineId: 'other', agentId: 'r1', payload: { kind: 'done' } })
    stop()
    lane.frames!({ type: 'commander_event', machineId: 'other', agentId: 'r1', payload: { kind: 'done' } })
    expect(heard).toEqual([{ machineId: 'other', kind: 'done', agentId: 'r1', text: '', recap: '' }])
  })
})

describe('⌘K: which agent a typed task belongs to', () => {
  it('weighs every agent it knows with the person’s own questions, and remembers who they were just talking to', async () => {
    const core = fakeCore({
      agents: { advertised: vi.fn(() => [session('a1'), session('a2', 2, 'codex')]), displayName: vi.fn((s: RegisteredSession) => `name-${s.agentId}`) },
      turns: { asks: vi.fn(async (agentId: string) => (agentId === 'a1' ? ['  fix the\nparser '] : [])) },
    })
    const { fleet } = setup({}, core)
    route.mockResolvedValue(decision({ agentId: 'a2', confidence: 0.8, reason: 'parser work', via: 'claude' }))
    expect(await fleet.routeTask('fix the lexer')).toEqual({
      agentId: 'a2', machineId: 'mine', name: 'name-a2', confidence: 0.8, reason: 'parser work', weighed: 2, machines: 1, via: 'model',
      candidates: [
        { agentId: 'a2', name: 'name-a2', machineId: 'mine', machine: 'MacbookPro.local', engine: 'codex', recent: '', confidence: 0.8 },
        { agentId: 'a1', name: 'name-a1', machineId: 'mine', machine: 'MacbookPro.local', engine: 'claude', recent: '', confidence: 0 },
      ],
    })
    const [text, candidates, signal, timeoutMs, continuity] = route.mock.calls[0]!
    expect(text).toBe('fix the lexer')
    expect(candidates.map((c: RouterAgent) => [c.id, c.prompts])).toEqual([['a1', ['fix the parser']], ['a2', []]])
    expect([signal, timeoutMs, continuity]).toEqual([undefined, 20_000, undefined])
    // A turn ⌘K sent is who the person is talking to, for the next route.
    fleet.sendTurn('a2', 'and the lexer')
    await fleet.routeTask('one more')
    expect(route.mock.calls[1]![4]).toMatchObject({ agentId: 'a2' })
  })

  it('weighs the cloud harnesses too, where the core offers them', async () => {
    const core = fakeCore({
      agents: {
        advertised: vi.fn(() => [session('a1')]),
        cloud: vi.fn(() => [{ ...session('cloud_1', 2, 'fo'), defaultName: 'haircut' } as RegisteredSession]),
        displayName: vi.fn((s: RegisteredSession) => s.agentId),
      },
    })
    const { fleet } = setup({}, core)
    route.mockResolvedValue(decision({ agentId: 'cloud_1', confidence: 0.9, reason: 'errands', via: 'claude' }))
    expect((await fleet.routeTask('book a haircut')).candidates.map((candidate) => [candidate.agentId, candidate.engine])).toEqual([['cloud_1', 'fo'], ['a1', 'claude']])
  })

  it('weighs the first fifteen in rail order and says so; ranks the router’s runners-up first', async () => {
    const sessions = Array.from({ length: 17 }, (_, i) => session(`a${String(i).padStart(2, '0')}`, i))
    const { fleet } = setup({}, fakeCore({ agents: { advertised: vi.fn(() => sessions), displayName: vi.fn((s: RegisteredSession) => s.agentId) } }))
    route.mockResolvedValue(decision({
      agentId: 'a05', confidence: 0.3, reason: 'names', via: 'heuristic-names',
      scores: [{ agentId: 'a09', confidence: 0.2 }, { agentId: 'a05', confidence: 0.3 }, { agentId: 'gone', confidence: 0.1 }],
    }))
    const answer = await fleet.routeTask('something')
    expect(log).toHaveBeenCalledWith('[route] 17 agents · weighing the first 15 (open tiles first)')
    expect(answer.weighed).toBe(15)
    expect(answer.via).toBe('heuristic')
    expect(answer.candidates.map((c) => c.agentId).slice(0, 4)).toEqual(['a05', 'a09', 'a00', 'a01'])
    expect(answer.candidates).toHaveLength(15)
    expect(answer.candidates.map((c) => c.confidence).slice(0, 3)).toEqual([0.3, 0.2, 0])
  })

  it('picks nobody when the router does, and still shows what it weighed', async () => {
    const { fleet, router } = setup()
    // An agent listed with nothing to say about where it lives or what it runs, and a router that wrote
    // its own summary onto the candidate it read.
    vi.spyOn(router, 'listAgentsFlat').mockResolvedValue([{ id: 'x1', name: 'orphan' }])
    route.mockImplementation(async (_text, agents) => {
      agents[0]!.recentSummary = 'y'.repeat(200)
      return { agentId: '', confidence: 0, reason: 'no agents in machine', needNewAgent: true }
    })
    expect(await fleet.routeTask('anything')).toEqual({
      agentId: '', machineId: '', name: '', confidence: 0, reason: 'no agents in machine', weighed: 1, machines: 0, via: 'model',
      candidates: [{ agentId: 'x1', name: 'orphan', machineId: '', machine: '', engine: '', recent: 'y'.repeat(120), confidence: 0 }],
    })
  })
})

describe('the fleet failing', () => {
  it('answers ⌘K with no agent picked and nothing sent, saying why', () => {
    expect(FLEET_FALLBACKS.routeSend).toEqual({ ok: false, machine: '', reason: 'the fleet service is unavailable' })
    expect(FLEET_FALLBACKS.stop).toBeUndefined()
    // No cards, and nothing to stop hearing.
    expect((FLEET_FALLBACKS.onEvent as () => void)()).toBeUndefined()
  })

  it('fails the dial\'s routing rather than making an answer up', () => {
    // The dial routes this computer by itself then (cable/cableHost.ts): a made-up answer read as the
    // fleet's would send a turn nowhere and say it went.
    for (const member of ['agentTotal', 'describe', 'machineOf', 'knows', 'isLocalAgent', 'sendTurn', 'hasLane', 'release'] as const) {
      expect(FLEET_FALLBACKS[member], member).toBe(FAIL)
    }
  })

  // #5598 review: these answer at once, or later when the router asks the core again whose agent it is. One that failed
  // later went past the guard: never counted toward switching the fleet off, and never unavailable, so the dial did not
  // route by itself and ⌘K was not told the fleet was down.
  it('answers a delivery that fails after the router asked the core again as one that fails at once', async () => {
    const log = vi.fn()
    const late = () => Promise.reject(new Error('the core went away'))
    const fleet = { sendTurn: late, stopTurn: late, answer: late, routeSend: late } as unknown as Fleet
    const guarded = createPartGuard({ log }).start('fleet', () => fleet, FLEET_FALLBACKS)!
    for (const failing of [() => guarded.sendTurn('r1', 'hi'), () => guarded.stopTurn('r1'), () => guarded.answer('r1', 'q', {})]) {
      await expect(failing()).rejects.toBeInstanceOf(ServiceUnavailableError)
    }
    expect(await guarded.routeSend('r1', 'hi')).toEqual(FLEET_FALLBACKS.routeSend)
    expect(log.mock.calls.map(([line]) => line)).toEqual(['sendTurn', 'stopTurn', 'answer', 'routeSend']
      .map((member) => `[devices] fleet.${member} failed · Error`))
  })

  it('lets the notice lane go quiet: nothing held, nothing heard, and an ask refused as unavailable', async () => {
    const down = (): never => { throw new Error('the fleet is down') }
    const fleet = { laneForSend: down, laneEstablish: down, dialsChanged: down, readList: down, onLane: down, laneAsk: down } as unknown as Fleet
    const guarded = createPartGuard({ log: vi.fn() }).start('fleet', () => fleet, FLEET_FALLBACKS)!
    expect(guarded.laneForSend(true)).toBeUndefined()
    expect(guarded.laneEstablish('other')).toBeUndefined()
    expect(guarded.dialsChanged()).toBeUndefined()
    expect(guarded.readList()).toBeUndefined()
    expect(guarded.onLane(() => {})()).toBeUndefined()
    await expect(guarded.laneAsk('other', 'notice_post', {}, 15_000)).rejects.toThrow(FLEET_UNAVAILABLE)
  })
})
