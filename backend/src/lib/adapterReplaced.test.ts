import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A connection that a newer one of the same computer replaced stops its own work and speaks no more for the computer. The
// socket's code, its node role and the stamps run for real; sign-in, Redis and Prisma are faked.
const m = vi.hoisted(() => ({
  upgrade: vi.fn(), row: {} as Record<string, unknown>, update: vi.fn(), listeners: 0, subscribeGate: null as Promise<void> | null,
  online: vi.fn(async (_id: string, _holder: string) => {}), refresh: vi.fn(async (_id: string, _holder: string) => {}), clear: vi.fn(async (_id: string, _holder: string) => true), release: vi.fn(async () => {}), publishUp: vi.fn(async () => 1),
}))
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(),
  authenticateAccessToken: async () => ({ sub: 'owner', email: 'owner@example.com', role: 'user', autonomousEnv: 'prod' }) }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('../services/MachineService.js', () => ({ machineService: { resolveOrCreateForComputer: async () => ({ machine: { ...m.row }, created: false }) } }))
vi.mock('./prisma.js', () => ({ prisma: { $runCommandRaw: m.update, user: { findUnique: async () => ({ gridName: null }) } } }))
vi.mock('./bus.js', () => ({
  publishUp: m.publishUp, claimMachineOwner: vi.fn(async () => true), releaseMachineOwner: m.release,
  publishDeviceE2eePair: vi.fn(), publishTerminalUp: vi.fn(), subscribeTerminalDown: vi.fn(async () => () => {}),
  setMachineAppState: vi.fn(), clearMachineAppState: vi.fn(), setAgentPresence: m.online, refreshAgentPresence: m.refresh, releaseAgentPresence: m.clear, takeWriteKey: vi.fn(async () => true), keepWriteKey: vi.fn(async () => {}),
  subscribeDown: vi.fn(async () => { await m.subscribeGate; m.listeners++; return () => { m.listeners-- } }),
}))
vi.mock('./adapterAccountPushes.js', () => ({ relayAccountPushes: vi.fn(async () => () => {}) }))
vi.mock('./deviceKeyLog.js', () => ({ appendDeviceKey: vi.fn(), touchDeviceKey: vi.fn() }))
vi.mock('./productUsage.js', () => ({ recordRelayUsage: vi.fn(async () => {}), markActivity: vi.fn(async () => {}) }))
vi.mock('./hub.js', () => ({
  CLIENTS_FRAME: '__clients', CLIENTS_DIRTY: '__clients_dirty', LIVENESS_TICK_MS: 5_000, CLIENT_IDLE_DEADLINE_MS: 75_000,
  DEVICE_IDLE_DEADLINE_MS: 35_000, CLIENT_HEARTBEAT_MS: 25_000, deliverTerminalUpLocal: vi.fn(), deliverUpLocal: vi.fn(),
  pushDeviceRevoked: vi.fn(), sendClientsControl: vi.fn(), recomputeAndSendClients: vi.fn(), attachHubClient: vi.fn(),
  trackSocketLiveness: () => () => {},
}))

import { handleAdapterUpgrade } from './adapterWs.js'
import { forgetWritesForTests } from './writeOnce.js'

const COMPUTER = 'a'.repeat(32), MIN = 60_000
const flush = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }
/** Closes as `ws` does: closing at once, and the 'close' event only after the call has returned. */
class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  close = vi.fn((code?: number) => {
    if (this.readyState !== 1) return
    this.readyState = 2
    queueMicrotask(() => this.gone(code ?? 1005))
  })
  terminate = vi.fn(() => this.gone(1006))
  gone(code: number) { if (this.readyState !== 3) { this.readyState = 3; this.emit('close', code) } }
}
const connect = async (): Promise<Socket> => {
  const ws = new Socket()
  m.upgrade.mockImplementation((_r, _s, _h, done) => done(ws))
  handleAdapterUpgrade({ url: `/api/adapter-ws?computer=${COMPUTER}&label=mac&v=1.0.0&autonomousEnv=prod`, headers: { 'sec-websocket-protocol': 'token' } } as never,
    { write: vi.fn(), destroy: vi.fn(), on: vi.fn(), once: vi.fn() } as never, Buffer.alloc(0))
  await flush()
  return ws
}
const saidOffline = () => (m.publishUp.mock.calls as unknown as Array<[string, { frame: { type: string; payload: { online?: boolean } } }]>)
  .filter(([, up]) => up.frame.type === 'node_status' && up.frame.payload.online === false).length
const lookedAway = () => ({ offline: saidOffline(), cleared: m.clear.mock.calls.length, claimFreed: m.release.mock.calls.length })
const NEVER = { offline: 0, cleared: 0, claimFreed: 0 }, ONCE = { offline: 1, cleared: 1, claimFreed: 1 }

let last: Socket | undefined
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  m.listeners = 0; m.subscribeGate = null
  m.row = { machineId: 'mac-1', userId: 'owner', name: 'mac', billingStatus: 'not_required', sessionKind: 'computer', hostname: 'mac',
    clientVersion: '1.0.0', computerId: COMPUTER, lastSeenAt: new Date() }
  m.update.mockImplementation(async () => { m.row.lastSeenAt = new Date(); return { ok: 1, value: { lastSeenAt: { $date: new Date().toISOString() } } } })
  forgetWritesForTests()
})
afterEach(async () => { last?.gone(1000); last = undefined; await flush(); vi.useRealTimers() })

it('leaves one timer, one listener and one stamp per five minutes after 40 replacements, and is never said to be offline', async () => {
  for (let i = 0; i < 41; i++) { last = await connect(); await vi.advanceTimersByTimeAsync(1_000) }
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 1, listeners: 1 })
  await vi.advanceTimersByTimeAsync(5 * MIN)
  m.update.mockClear()
  await vi.advanceTimersByTimeAsync(10 * MIN)
  expect(m.update).toHaveBeenCalledTimes(2)
  expect(lookedAway()).toEqual(NEVER)
})

it('says the computer went offline once, when its last connection closes, and marks it online no more', async () => {
  for (let i = 0; i < 3; i++) last = await connect()
  last!.gone(1006); await flush()
  expect(lookedAway()).toEqual(ONCE)
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 0, listeners: 0 })
  m.refresh.mockClear(); m.update.mockClear()
  await vi.advanceTimersByTimeAsync(10 * MIN)
  expect(m.refresh).not.toHaveBeenCalled()
  expect(m.update).not.toHaveBeenCalled()
})

it('says, frees and stamps nothing when it closes while another process holds a newer connection of the computer', async () => {
  last = await connect()
  await vi.advanceTimersByTimeAsync(2 * MIN) // past a close's floor
  m.clear.mockResolvedValueOnce(false)
  last.gone(1006); await flush()
  expect(lookedAway()).toEqual({ ...NEVER, cleared: 1 }) // it asked
  expect(m.update).not.toHaveBeenCalled()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 0, listeners: 0 })
})

it('holds the computer under a name of its own, the same from its first mark to its close', async () => {
  const old = await connect()
  await vi.advanceTimersByTimeAsync(15_000)
  last = await connect()
  await vi.advanceTimersByTimeAsync(15_000)
  last.gone(1006); await flush(); old.gone(1006); await flush()
  const [first, second] = m.online.mock.calls.map(([, holder]) => holder)
  expect(first).toMatch(/^remote:.+/)
  expect(second).not.toBe(first)
  expect(m.refresh.mock.calls.map(([, holder]) => holder)).toEqual([first, second])
  expect(m.clear.mock.calls).toEqual([['mac-1', second]])
})

it('stamps the time of the close, not of the answer about who holds the computer', async () => {
  last = await connect()
  await vi.advanceTimersByTimeAsync(2 * MIN)
  const closedAt = new Date().toISOString()
  let answer!: (last: boolean) => void
  m.clear.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  last.gone(1006)
  await vi.advanceTimersByTimeAsync(1_000)
  answer(true); await flush()
  expect(m.update.mock.calls.map(([command]) => command.update[0].$set.lastSeenAt.$cond[1].$date)).toEqual([closedAt])
})

it('frees no claim when the computer is back here before its last close has been told', async () => {
  const old = await connect()
  let answer!: (last: boolean) => void
  m.clear.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  old.gone(1006)
  last = await connect()
  answer(true); await flush()
  expect(m.release).not.toHaveBeenCalled()
})

it('writes no stamp when a replaced connection closes', async () => {
  await connect()
  await vi.advanceTimersByTimeAsync(2 * MIN) // past a close's floor
  last = await connect()
  expect(m.update).not.toHaveBeenCalled()
})

it('stops a connection that was replaced while it was still being attached, which never marks the computer as its own', async () => {
  let open!: () => void
  m.subscribeGate = new Promise(resolve => { open = resolve })
  await connect()
  m.subscribeGate = null
  last = await connect()
  expect(m.online).toHaveBeenCalledTimes(1)
  open(); await flush()
  expect(m.online).toHaveBeenCalledTimes(1)
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 1, listeners: 1 })
  expect(lookedAway()).toEqual(NEVER)
})

it('never marks the computer as its own when it closed while it was still being attached: it may be back on another process', async () => {
  let open!: () => void
  m.subscribeGate = new Promise(resolve => { open = resolve })
  const gone = await connect()
  gone.gone(1006)
  m.clear.mockResolvedValueOnce(false)
  open(); await flush()
  expect(m.online).not.toHaveBeenCalled()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners, ...lookedAway() }).toEqual({ timers: 0, listeners: 0, ...NEVER, cleared: 1 })
})

it('keeps the computer online through a newer connection that takes long to be attached', async () => {
  await connect()
  let open!: () => void
  m.subscribeGate = new Promise(resolve => { open = resolve })
  last = await connect()
  await vi.advanceTimersByTimeAsync(MIN)
  expect(m.refresh).toHaveBeenCalledTimes(4)
  open(); await flush()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 1, listeners: 1 })
})

it('keeps the computer online while a third connection attaches and the second, replaced meanwhile, finishes first', async () => {
  await connect()
  const gates: Array<() => void> = []
  const gate = () => { m.subscribeGate = new Promise(resolve => { gates.push(resolve) }) }
  gate(); await connect()
  gate(); last = await connect()
  gates[0]!(); await flush()
  m.refresh.mockClear()
  await vi.advanceTimersByTimeAsync(MIN)
  expect({ listeners: m.listeners, onlineMarks: m.refresh.mock.calls.length }).toEqual({ listeners: 1, onlineMarks: 4 })
  gates[1]!(); await flush()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners, ...lookedAway() }).toEqual({ timers: 1, listeners: 1, ...NEVER })
})

it('leaves the computer offline when a replaced connection is attached only after the last one closed', async () => {
  let open!: () => void
  m.subscribeGate = new Promise(resolve => { open = resolve })
  await connect()
  m.subscribeGate = null
  last = await connect()
  last.gone(1006); await flush()
  open(); await flush()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 0, listeners: 0 })
  const said = (m.publishUp.mock.calls as unknown as Array<[string, { frame: { payload: { online: boolean } } }]>).map(([, up]) => up.frame.payload.online)
  expect(said.at(-1)).toBe(false)
  expect(m.clear.mock.invocationCallOrder.at(-1)).toBeGreaterThan(m.online.mock.invocationCallOrder.at(-1)!)
})

it('ends once for a socket that errors and then closes, current or replaced', async () => {
  const old = await connect()
  last = await connect()
  old.emit('error', new Error('reset')); await flush()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners, ...lookedAway() }).toEqual({ timers: 1, listeners: 1, ...NEVER })
  last.emit('error', new Error('reset')); last.gone(1006); await flush()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners, ...lookedAway() }).toEqual({ timers: 0, listeners: 0, ...ONCE })
})

it('stops at once a replaced connection whose computer is gone, before its socket has closed', async () => {
  const old = await connect()
  old.close.mockImplementation(() => { old.readyState = 2 }) // no answer to the close: `ws` waits 30 s before it gives up
  last = await connect()
  expect({ timers: vi.getTimerCount(), listeners: m.listeners }).toEqual({ timers: 1, listeners: 1 })
  last.gone(1006); await flush()
  m.refresh.mockClear()
  old.emit('message', Buffer.from(JSON.stringify({ t: 'ping' })), false)
  await vi.advanceTimersByTimeAsync(30_000)
  old.gone(1006); await flush()
  expect(m.refresh).not.toHaveBeenCalled()
  expect(lookedAway()).toEqual(ONCE)
})
