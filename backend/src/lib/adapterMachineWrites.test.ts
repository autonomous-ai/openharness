import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// How many times an adapter socket writes its machine's row (Ken's prod scan of 11-04, #2676: `Machine.update` by
// machineId in background work was slow 53 times in 32 minutes). The socket's own code and dailyTracking run for real;
// Prisma, Redis and sign-in are faked, and every command on the row is counted.
const m = vi.hoisted(() => ({
  auth: vi.fn(), upgrade: vi.fn(),
  machineService: { resolveOrCreateForComputer: vi.fn() },
  machineUpdate: vi.fn(), userFindUnique: vi.fn(), nodeRole: vi.fn(), record: vi.fn(),
  takeKey: vi.fn(), keepKey: vi.fn(), teamUpdate: vi.fn(),
}))
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('../services/MachineService.js', () => ({ machineService: m.machineService }))
vi.mock('./prisma.js', () => ({
  prisma: { $runCommandRaw: m.machineUpdate, machine: { update: m.teamUpdate }, user: { findUnique: m.userFindUnique } },
  machineAlive: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
}))
vi.mock('./bus.js', () => ({
  publishUp: vi.fn(async () => {}), claimMachineOwner: vi.fn(async () => true), releaseMachineOwner: vi.fn(async () => {}),
  publishDeviceE2eePair: vi.fn(), publishTerminalUp: vi.fn(), subscribeTerminalDown: vi.fn(async () => () => {}),
  setMachineAppState: vi.fn(), clearMachineAppState: vi.fn(), takeWriteKey: m.takeKey, keepWriteKey: m.keepKey,
}))
vi.mock('./adapterAccountPushes.js', () => ({ relayAccountPushes: vi.fn(async () => () => {}) }))
vi.mock('./deviceKeyLog.js', () => ({ appendDeviceKey: vi.fn(), touchDeviceKey: vi.fn() }))
vi.mock('./nodeRole.js', () => ({ attachNodeRole: m.nodeRole, PRESENCE_TTL_SEC: 30 }))
vi.mock('./productUsage.js', () => ({ recordRelayUsage: m.record, markActivity: vi.fn(async () => {}) }))
vi.mock('./hub.js', () => ({
  CLIENTS_FRAME: '__clients', CLIENTS_DIRTY: '__clients_dirty', LIVENESS_TICK_MS: 5_000, CLIENT_IDLE_DEADLINE_MS: 75_000,
  DEVICE_IDLE_DEADLINE_MS: 35_000, CLIENT_HEARTBEAT_MS: 25_000, deliverTerminalUpLocal: vi.fn(), deliverUpLocal: vi.fn(),
  pushDeviceRevoked: vi.fn(), sendClientsControl: vi.fn(), recomputeAndSendClients: vi.fn(), attachHubClient: vi.fn(),
  trackSocketLiveness: () => () => {},
}))

import { handleAdapterUpgrade } from './adapterWs.js'
import { forgetWritesForTests } from './writeOnce.js'
import type { AuthUser } from './ssoAuth.js'

const COMPUTER = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const MIN = 60_000
const t0 = new Date('2026-11-04T05:00:00.000Z')
const owner: AuthUser = { sub: 'owner', email: 'owner@example.com', role: 'user', autonomousEnv: 'prod' }
// The row as the upgrade reads it: every fact the CLI sends on connect already stored, stamped a minute ago.
const row = {
  machineId: 'mac-1', userId: 'owner', name: 'MacBook Pro', billingStatus: 'not_required', sessionKind: 'computer',
  hostname: 'MacBook-Pro.local', clientVersion: '0.5.13', computerId: COMPUTER, countryCode: 'VN', lastSeenAt: new Date(t0.getTime() - MIN),
}
const flush = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  close = vi.fn(() => { this.readyState = 3; this.emit('close') })
  terminate = vi.fn(() => this.close())
}

let ws: Socket
const connect = async (version = '0.5.13') => {
  ws = new Socket()
  m.upgrade.mockImplementation((_r, _s, _h, done) => done(ws))
  const req = { url: `/api/adapter-ws?computer=${COMPUTER}&label=MacBook-Pro.local&v=${version}&autonomousEnv=prod`,
    headers: { 'sec-websocket-protocol': 'access-token', 'cf-ipcountry': 'VN' } }
  handleAdapterUpgrade(req as never, { write: vi.fn(), destroy: vi.fn(), on: vi.fn(), once: vi.fn() } as never, Buffer.alloc(0))
  await flush()
}
const heartbeatAt = async (ms: number) => {
  vi.setSystemTime(t0.getTime() + ms)
  m.nodeRole.mock.calls.at(-1)![0].onHeartbeat(); await flush()
}
/** What each command sets: a fact, or the stamp it writes if it is due. */
const writes = () => m.machineUpdate.mock.calls.map(([command]) => Object.fromEntries(Object.entries(command.update[0].$set as Record<string, any>)
  .map(([field, value]) => [field, field === 'lastSeenAt' ? new Date(value.$cond[1].$date) : (value.$cond?.[1] ?? value).$literal])))
/** The database's answer to a command: the row's stamp, by default the one the command asked for. */
const answer = (command: any, lastSeenAt = command.update[0].$set.lastSeenAt?.$cond[1].$date) => ({ ok: 1, value: lastSeenAt ? { lastSeenAt: { $date: lastSeenAt } } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(t0)
  m.auth.mockResolvedValue(owner)
  m.machineUpdate.mockImplementation(async command => answer(command))
  m.takeKey.mockResolvedValue(true)
  forgetWritesForTests()
  m.record.mockResolvedValue(undefined)
  m.userFindUnique.mockResolvedValue({ gridName: null })
  m.nodeRole.mockResolvedValue({ touch: vi.fn(), release: vi.fn(), detach: vi.fn(async () => true) })
  m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: row, created: false })
})
afterEach(() => { ws?.close(); vi.useRealTimers() })

describe('an adapter socket\'s writes to its machine row', () => {
  it('writes nothing on a reconnect that changed no fact, a minute after the row\'s last stamp, and still counts the connect', async () => {
    await connect()
    expect(writes()).toEqual([])
    expect(m.record.mock.calls.map(c => c[2])).toEqual(['relay_machine_connections'])
  })

  it('stamps on heartbeats only once the row\'s stamp is 5 minutes old, then once per 5 minutes, and once at close', async () => {
    await connect()
    for (const at of [15_000, 2 * MIN, 3 * MIN + 59_000]) await heartbeatAt(at)
    expect(writes()).toEqual([])
    await heartbeatAt(4 * MIN) // 5 minutes after the row's stamp
    await heartbeatAt(8 * MIN)
    await heartbeatAt(9 * MIN)
    expect(writes()).toEqual([{ lastSeenAt: new Date(t0.getTime() + 4 * MIN) }, { lastSeenAt: new Date(t0.getTime() + 9 * MIN) }])
    vi.setSystemTime(t0.getTime() + 10 * MIN)
    ws.close(); await flush()
    expect(writes()).toHaveLength(3)
    expect(writes()[2]).toEqual({ lastSeenAt: new Date(t0.getTime() + 10 * MIN) })
  })

  it('does not stamp sooner because the UTC day turned: every connected computer would at once', async () => {
    const night = new Date('2026-11-04T23:59:00.000Z')
    vi.setSystemTime(night)
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: new Date(night.getTime() - MIN) }, created: false })
    await connect()
    await heartbeatAt(night.getTime() - t0.getTime() + 75_000)
    expect(writes()).toEqual([])
    await heartbeatAt(night.getTime() - t0.getTime() + 4 * MIN)
    expect(writes()).toHaveLength(1)
  })

  it('writes nothing when a socket closes within a minute of the row\'s last stamp, as each turn of a reconnect loop does (#3119)', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: new Date(t0.getTime() - 30_000) }, created: false })
    for (let turn = 0; turn < 3; turn++) {
      await connect()
      vi.setSystemTime(t0.getTime() + 10_000 * turn + 5_000)
      ws.close(); await flush()
    }
    expect(writes()).toEqual([])
  })

  it('stamps once at close when the row\'s last stamp is a minute old', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: new Date(t0.getTime() - 30_000) }, created: false })
    await connect()
    vi.setSystemTime(t0.getTime() + 30_000)
    ws.close(); await flush()
    expect(writes()).toEqual([{ lastSeenAt: new Date(t0.getTime() + 30_000) }])
  })

  it('writes one update on a connect after 5 minutes away, with a changed fact riding in it', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: new Date(t0.getTime() - 10 * MIN) }, created: false })
    await connect('0.5.14')
    expect(writes()).toEqual([{ clientVersion: '0.5.14', lastSeenAt: t0 }])
  })

  it('writes a changed fact at once even when the stamp is not due', async () => {
    await connect('0.5.14')
    expect(writes()).toEqual([{ clientVersion: '0.5.14' }])
  })

  it('stamps at once a row that was never stamped, and seeds an empty name', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, name: null, lastSeenAt: null }, created: false })
    await connect()
    expect(writes()).toEqual([{ name: 'MacBook-Pro.local', lastSeenAt: t0 }])
  })

  it('flips a former team row before it attaches, and does not write that again on connect', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, sessionKind: 'team' }, created: false })
    await connect()
    expect(m.teamUpdate.mock.calls).toEqual([[{ where: { machineId: 'mac-1' }, data: { sessionKind: 'computer' } }]])
    expect(writes()).toEqual([])
  })

  it('keeps a changed fact whose connect write failed, and tries it again after five to six minutes, not at each heartbeat', async () => {
    m.machineUpdate.mockRejectedValueOnce(new Error('mongo slow'))
    await connect('0.5.14')
    await heartbeatAt(15_000)
    await heartbeatAt(4 * MIN - 1_000)
    expect(writes()).toEqual([{ clientVersion: '0.5.14' }])
    m.takeKey.mockResolvedValue(false) // another connection stamps: the fact is this one's to write all the same
    await heartbeatAt(6 * MIN)
    await heartbeatAt(6 * MIN + 15_000)
    expect(writes()).toEqual([{ clientVersion: '0.5.14' }, { clientVersion: '0.5.14' }])
  })

  it('writes a changed fact whatever the row says at the connect, and on a second try only where nobody has written it since', async () => {
    m.machineUpdate.mockRejectedValueOnce(new Error('mongo slow'))
    await connect('0.5.14')
    await heartbeatAt(3 * MIN)
    await heartbeatAt(6 * MIN)
    const facts = m.machineUpdate.mock.calls.map(([command]) => command.update[0].$set.clientVersion).filter(Boolean)
    expect(facts).toEqual([{ $literal: '0.5.14' },
      { $cond: [{ $eq: [{ $ifNull: ['$clientVersion', null] }, { $literal: '0.5.13' }] }, { $literal: '0.5.14' }, '$clientVersion'] }])
  })

  it('stamps five minutes after the row\'s own stamp when that is younger than this connection knew', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: t0 }, created: false })
    await connect()
    // Another connection, on the other process, closed at 70 s and stamped the row.
    m.machineUpdate.mockImplementationOnce(async command => answer(command, new Date(t0.getTime() + 70_000).toISOString()))
    await heartbeatAt(5 * MIN)
    expect(m.keepKey.mock.calls).toEqual([['machine-seen:mac-1', 70]])
    await heartbeatAt(6 * MIN)
    expect(writes()).toHaveLength(1)
    await heartbeatAt(6 * MIN + 15_000)
    expect(writes()[1]).toEqual({ lastSeenAt: new Date(t0.getTime() + 6 * MIN + 15_000) })
    expect(m.keepKey).toHaveBeenCalledTimes(1)
  })

  it('allows for clocks half a minute apart: another connection\'s stamp a little under five minutes old is due', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: new Date(t0.getTime() - 10 * MIN) }, created: false })
    await connect()
    vi.setSystemTime(t0.getTime() + 2 * MIN)
    ws.close(); await flush()
    expect(m.machineUpdate.mock.calls.map(([command]) => command.update[0].$set.lastSeenAt.$cond[0].$lte[1].$date))
      .toEqual([new Date(t0.getTime() - 270_000).toISOString(), new Date(t0.getTime() + 70_000).toISOString()])
  })

  it.each([[0, 300], [0.999, 360]])('tries a failed stamp again only with the next key, after a wait drawn at random (%s: %s s)', async (drawn, wait) => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(drawn)
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: null }, created: false })
    m.machineUpdate.mockRejectedValueOnce(new Error('mongo slow'))
    await connect()
    await heartbeatAt(15_000)
    await heartbeatAt(wait * 1000 - 1_000)
    expect(writes()).toEqual([{ lastSeenAt: t0 }])
    expect(m.keepKey.mock.calls).toEqual([['machine-seen:mac-1', wait]])
    await heartbeatAt(wait * 1000)
    expect(writes()).toEqual([{ lastSeenAt: t0 }, { lastSeenAt: new Date(t0.getTime() + wait * 1000) }])
    random.mockRestore()
  })

  it('leaves the key of another connection as it is when only this one\'s changed fact fails', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: null }, created: false })
    m.takeKey.mockResolvedValue(false)
    m.machineUpdate.mockRejectedValueOnce(new Error('mongo slow'))
    await connect('0.5.14')
    expect(writes()).toEqual([{ clientVersion: '0.5.14' }])
    expect(m.keepKey).not.toHaveBeenCalled()
  })

  it('writes no stamp while another connection of the computer holds its key, and a changed fact all the same', async () => {
    m.machineService.resolveOrCreateForComputer.mockResolvedValue({ machine: { ...row, lastSeenAt: null }, created: false })
    m.takeKey.mockResolvedValue(false)
    await connect('0.5.14')
    await heartbeatAt(15_000)
    expect(writes()).toEqual([{ clientVersion: '0.5.14' }])
    expect(m.takeKey.mock.calls[0]).toEqual(['machine-seen:mac-1', 300])
  })
})
