import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

// The send-only lane (#5597, spec 2026-12-17-notify-across-machines-design.md §1). A computer with no dial opens
// `/api/device-ws?…&lane=send` only to send the account's notices to the machines that have one. It is no device: no
// row (so no ceiling), no presence, dials or device day, no app state seeded and no machine restored. It sends only the
// e2e handshake and sealed notices, each to a machine of its owner, on which it is then a commander that no node counts
// and that hears only what is addressed to it, and it still hears the machine list with its dial flag. A revoke of its
// computer ends it, and refuses it until that computer pairs again. The real hub and registry, so what it is attached to
// and what it hears are real.
const m = vi.hoisted(() => {
  // Before hub.ts is imported: its liveness sweep is a module-level interval.
  vi.useFakeTimers()
  const row = (machineId: string) => ({ machineId, name: machineId, authMode: 'remote', remote: true, computerDeviceId: `cmp-${machineId}` })
  // u1 owns m1 and m2; u2 owns m3.
  // u3 owns one machine more than a lane holds at once.
  const machines: Record<string, unknown[]> = {
    u1: [row('m1'), row('m2')], u2: [row('m3')], u3: Array.from({ length: 17 }, (_, i) => row(`n${i + 1}`)),
  }
  return {
    auth: vi.fn(async () => ({ sub: 'u1', email: 'u1@example.com', role: 'user', autonomousEnv: 'prod' })),
    upgrade: vi.fn(),
    resolve: vi.fn(async (..._args: [string, 'prod' | 'stag', string, string]): Promise<{ userId: string; deviceId: string }> =>
      ({ userId: 'u1', deviceId: 'dial-1' })),
    machinesForUser: vi.fn(),
    machineForUser: vi.fn(),
    // What the two return by default: each user's machines above, the list whole and a machine by its id.
    list: async (userId: string) => machines[userId] ?? [],
    machine: async (userId: string, machineId: string) =>
      (machines[userId] as Array<{ machineId: string }> | undefined)?.find((r) => r.machineId === machineId) ?? null,
    listChanged: null as null | ((msg: { reason?: string }) => void),
    // Each device id's control channel listener, and the device ids a revoke marked.
    control: new Map<string, (msg: { action: string; by?: string }) => void>(),
    revoked: new Set<string>(),
  }
})
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('../services/index.js', async () => ({
  deviceService: {
    resolveOrCreateForComputer: m.resolve, machinesForUser: m.machinesForUser, machineForUser: m.machineForUser,
    setActiveMachine: vi.fn(async () => {}), recordHello: vi.fn(async () => {}),
  },
  // The real one: a device row made again (DeviceService) must name the id the lane is refused by.
  computerDeviceId: (await vi.importActual<typeof import('../services/DeviceService.js')>('../services/DeviceService.js')).computerDeviceId,
}))
vi.mock('./prisma.js', () => ({
  prisma: {
    machine: {
      findUnique: vi.fn(async () => ({ machineId: 'm1', userId: 'u1', autonomousEnv: 'prod', billingStatus: 'not_required', authMode: 'remote', deletedAt: null })),
      findMany: vi.fn(), findFirst: vi.fn(),
    },
    deviceBinding: {
      update: vi.fn(async () => ({})), findUnique: vi.fn(async () => null), count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
  },
  machineAlive: {},
}))
vi.mock('./machineLifecycle.js', () => ({ ensureMachineReady: vi.fn(async () => {}), getMachineLifecycleStatus: vi.fn(async () => 'stopped') }))
vi.mock('./providerLink.js', () => ({ routeDown: async (_m: string, _d: unknown, fallback: () => Promise<number>) => fallback() }))
vi.mock('./bus.js', () => ({
  // deviceWs
  getAgentPresence: vi.fn(async () => null), getAgentPresenceMany: vi.fn(async () => new Map([['m1', true]])),
  getMachineAppStateMany: vi.fn(async () => new Map([['m1', { engine: 'cursor', state: 'open' }]])),
  subscribeStatus: vi.fn(async () => () => {}), setDevicePresence: vi.fn(async () => {}), clearDevicePresence: vi.fn(async () => 'cleared'),
  setDeviceDials: vi.fn(async () => {}), refreshDeviceDials: vi.fn(async () => {}), clearDeviceDials: vi.fn(async () => {}),
  readDeviceDials: vi.fn(async () => new Map([['cmp-m1', 1], ['cmp-m2', 0]])),
  publishDeviceStatus: vi.fn(async () => {}), publishDeviceControl: vi.fn(async () => {}),
  subscribeDeviceControl: vi.fn(async (deviceId: string, listener: (msg: { action: string; by?: string }) => void) => {
    m.control.set(deviceId, listener)
    return () => { if (m.control.get(deviceId) === listener) m.control.delete(deviceId) }
  }),
  isDeviceRevoked: vi.fn(async (deviceId: string) => m.revoked.has(deviceId)),
  clearDeviceRevoked: vi.fn(async (deviceId: string) => { m.revoked.delete(deviceId) }),
  consumeNewIdQuota: vi.fn(async () => true),
  subscribeDeviceMachineListChanged: vi.fn(async (_userId: string, listener: (msg: { reason?: string }) => void) => { m.listChanged = listener; return () => {} }),
  setDeviceLastMachine: vi.fn(async () => {}), getDeviceLastMachine: vi.fn(async () => 'm1'),
  parkVoiceUpload: vi.fn(async () => {}), resumeVoiceUpload: vi.fn(async () => null), evictVoiceUpload: vi.fn(async () => {}),
  // hub
  bumpCommanderJoinGeneration: vi.fn(async () => 1), forgetConnOwner: vi.fn(async () => {}),
  getAgentClientState: vi.fn(async () => ({ totals: { ui: 0, commander: 0, commanderActive: 0 }, commanderJoinGeneration: undefined })),
  publishDown: vi.fn(async () => 1), publishTerminalDown: vi.fn(async () => 1), publishUp: vi.fn(async () => 1),
  setAgentClientCount: vi.fn(async () => {}), setAgentClientCountsBatch: vi.fn(async () => {}), recordConnOwners: vi.fn(async () => {}),
  subscribePod: vi.fn(async () => () => {}), subscribeUp: vi.fn(async () => () => {}), subscribeTerminalUp: vi.fn(async () => () => {}),
}))
vi.mock('./dailyTracking.js', async original => ({ ...await original<typeof import('./dailyTracking.js')>(), touchDeviceOnlineDay: vi.fn(async () => {}) }))

import { Prisma } from '@prisma/client'
import { handleDeviceUpgrade } from './deviceWs.js'
import { SsoAuthError } from './ssoAuth.js'
import { attachHubClient, deliverUpLocal } from './hub.js'
import * as registry from './registry.js'
import * as bus from './bus.js'
import { touchDeviceOnlineDay } from './dailyTracking.js'
import { computerDeviceId, deviceService } from '../services/index.js'
import { AppError } from '../errors/index.js'
import { env } from '../config/env.js'
import { ensureMachineReady } from './machineLifecycle.js'
import { prisma } from './prisma.js'
import { voiceInflightBytes } from './voiceBudget.js'

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  ping = vi.fn()
  close = vi.fn(() => { if (this.readyState === 3) return; this.readyState = 3; this.emit('close') })
  terminate = vi.fn(() => this.close())
  frame(body: unknown) { this.emit('message', Buffer.from(JSON.stringify(body)), false) }
  sent(): Array<{ type: string; machineId?: string; payload?: Record<string, unknown> }> {
    return this.send.mock.calls.map(([data]) => JSON.parse(String(data)))
  }
  /** The `statuses` of every full `machines_status` frame sent to this socket. */
  fullLists(): Array<Array<Record<string, unknown>>> {
    return this.sent().filter((f) => f.type === 'machines_status' && f.payload?.full === true)
      .map((f) => f.payload!.statuses as Array<Record<string, unknown>>)
  }
}
const flush = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }
const raw = () => ({ write: vi.fn(), destroy: vi.fn(), destroyed: false, on: vi.fn(), once: vi.fn() })
// Two computers of one user, and the device id a revoke of each names.
const [A, B] = ['a'.repeat(32), 'b'.repeat(32)]
const deviceOf = (computer: string) => computerDeviceId('u1', 'prod', computer)
const request = (query: string, computer = A) =>
  ({ url: `/api/device-ws?computer=${computer}${query}`, headers: { 'sec-websocket-protocol': 'access-token' } }) as never
// What the CLI's gateway makes of a notice (relayClient.ts wrapOutgoing): its payload, opaque to the backend.
const SEALED = { __e2e: { v: 1, k: 'p', n: 0, ct: 'c2VhbGVk' } }
/** The frames published down to [machineId], as the machine receives them. */
const downTo = (machineId: string) => vi.mocked(bus.publishDown).mock.calls
  .filter(([id, msg]) => id === machineId && (msg.frame as { type?: string }).type !== '__client_disconnected')
  .map(([, msg]) => msg.frame)

// The hello a CLI really sends: its spec pins the CLI's frame to this same file. Its lane says it holds no dial.
const CLI_HELLO = JSON.parse(readFileSync(new URL('../../../tests/fixtures/cli-device-hello.json', import.meta.url), 'utf8'))

const opened: Socket[] = []
/** One device socket at [query], open and past its connect-time machine list, that said the CLI's hello. */
async function open(query: string, hello: Record<string, unknown> = { ...CLI_HELLO.payload, dials: 0 }, computer = A) {
  const device = new Socket()
  opened.push(device)
  m.upgrade.mockImplementationOnce((_r, _s, _h, done) => done(device))
  handleDeviceUpgrade(request(query, computer), raw() as never, Buffer.alloc(0))
  await flush()
  device.frame({ type: 'device_hello', payload: hello })
  await flush()
  return device
}
/** This socket's connection on [machineId], or undefined when it holds none there. */
const connOn = (machineId: string, device: Socket) => registry.clientsFor(machineId).find((c) => c.socket === (device as never))

beforeEach(() => {
  vi.clearAllMocks()
  // An upgrade a test refused never takes its socket, so none is left queued for the next test.
  m.upgrade.mockReset()
  m.resolve.mockResolvedValue({ userId: 'u1', deviceId: 'dial-1' })
  m.machinesForUser.mockImplementation(m.list)
  m.machineForUser.mockImplementation(m.machine)
  m.revoked.clear()
})
afterEach(async () => {
  for (const device of opened.splice(0)) device.close()
  await vi.advanceTimersByTimeAsync(0)
})
afterAll(() => { vi.useRealTimers() })

it('creates no device binding, presence, dials or device day', async () => {
  // Even a hello that names a device and its dials, as a legacy firmware's would, gives it none.
  const device = await open('&lane=send', { ...CLI_HELLO.payload, dials: 1, deviceId: 'dial-9' })
  // Past the 15 s presence tick, then closed.
  await vi.advanceTimersByTimeAsync(16_000)
  device.close()
  await flush()
  expect(m.resolve).not.toHaveBeenCalled()
  expect(bus.setDevicePresence).not.toHaveBeenCalled()
  expect(bus.setDeviceDials).not.toHaveBeenCalled()
  expect(touchDeviceOnlineDay).not.toHaveBeenCalled()
  expect(bus.publishDeviceStatus).not.toHaveBeenCalled()
  expect(deviceService.recordHello).not.toHaveBeenCalled()
})

it('counts against no device ceiling', async () => {
  m.resolve.mockRejectedValue(new AppError('Too many devices on this account', 409, 'TOO_MANY_DEVICES'))
  // The same computer's ordinary socket is refused at the ceiling.
  const refused = raw()
  handleDeviceUpgrade(request(''), refused as never, Buffer.alloc(0))
  await flush()
  expect(String(refused.write.mock.calls[0]?.[0])).toMatch(/^HTTP\/1\.1 409 /)
  expect(m.upgrade).not.toHaveBeenCalled()
  // The send-only lane opens.
  const device = await open('&lane=send')
  expect(m.upgrade).toHaveBeenCalledTimes(1)
  expect(device.fullLists()).toHaveLength(1)
})

it('holds a machine of its owner only once it sends it something, and never another\'s', async () => {
  const device = await open('&lane=send')
  expect(connOn('m1', device)).toBeUndefined()
  expect(connOn('m2', device)).toBeUndefined()
  device.send.mockClear()
  // Its down frames route as a commander's: to the machine they are tagged with, only when it is the owner's.
  device.frame({ type: 'notice_post', machineId: 'm3', payload: SEALED })
  device.frame({ type: 'notice_post', machineId: 'm1', payload: SEALED })
  await flush()
  expect(registry.clientsFor('m3')).toEqual([])
  expect(device.sent()).toEqual([{ type: 'error', message: 'NOT_YOUR_MACHINE' }])
  expect(connOn('m1', device)).toMatchObject({ kind: 'commander', sendOnly: true })
  expect(connOn('m2', device)).toBeUndefined()
  expect(vi.mocked(bus.publishDown).mock.calls.filter(([, msg]) => (msg.frame as { type?: string }).type === 'notice_post'))
    .toEqual([['m1', { connId: connOn('m1', device)!.connId, frame: { type: 'notice_post', machineId: 'm1', payload: SEALED } }]])
})

it('takes a frame sent before its machine list is read, without waiting for it', async () => {
  // The list read never returns: a frame needs only its own machine (deviceService.machineForUser).
  m.machinesForUser.mockImplementationOnce(() => new Promise(() => {}))
  const device = new Socket()
  opened.push(device)
  m.upgrade.mockImplementationOnce((_r, _s, _h, done) => done(device))
  handleDeviceUpgrade(request('&lane=send'), raw() as never, Buffer.alloc(0))
  await flush()
  // The CLI starts its handshake as the socket opens.
  device.frame({ type: 'e2e_hello', machineId: 'm1', payload: { pub: 'k' } })
  await flush()
  expect(downTo('m1')).toEqual([{ type: 'e2e_hello', machineId: 'm1', payload: { pub: 'k' } }])
})

// Security recheck: a lane has no device row, so nothing else bounds what it reads. It reads the 16 machines it may send
// to, and each machine it sends to alone, by its id: never its owner's whole list.
it('reads at most 16 of its owner\'s machines from the database, and a machine it sends to by its id alone', async () => {
  const { deviceService: devices } = await vi.importActual<typeof import('../services/DeviceService.js')>('../services/DeviceService.js')
  // Its owner has more machines than a lane holds; another user has one.
  const row = (machineId: string, userId: string) => ({ machineId, userId, autonomousEnv: 'prod', authMode: 'remote',
    billingStatus: 'not_required', sessionKind: 'computer', name: null, computerId: null, deletedAt: null })
  const db = [...Array.from({ length: 20 }, (_, i) => row(`n${i + 1}`, 'u3')), row('m3', 'u2')]
  const matches = (where: Record<string, unknown>, r: Record<string, unknown>) => Object.entries(where).every(([k, v]) => r[k] === v)
  vi.mocked(prisma.machine.findMany).mockImplementation((async (args: { where: Record<string, unknown>; take?: number }) =>
    db.filter((r) => matches(args.where, r)).slice(0, args.take)) as never)
  vi.mocked(prisma.machine.findFirst).mockImplementation((async (args: { where: Record<string, unknown> }) =>
    db.find((r) => matches(args.where, r)) ?? null) as never)
  m.machinesForUser.mockImplementation(devices.machinesForUser)
  m.machineForUser.mockImplementation(devices.machineForUser)
  m.auth.mockResolvedValueOnce({ sub: 'u3', email: 'u3@example.com', role: 'user', autonomousEnv: 'prod' })
  const device = await open('&lane=send')
  // At connect and on a list change.
  m.listChanged!({ reason: 'renamed' })
  await vi.advanceTimersByTimeAsync(250)
  await flush()
  expect(vi.mocked(prisma.machine.findMany).mock.calls.map(([args]) => (args as { take?: number }).take)).toEqual([16, 16])
  device.send.mockClear()
  for (let i = 1; i <= 20; i++) device.frame({ type: 'e2e_hello', machineId: `n${i}`, payload: {} })
  device.frame({ type: 'e2e_hello', machineId: 'm3', payload: {} })
  await flush()
  const ids = [...Array.from({ length: 20 }, (_, i) => `n${i + 1}`), 'm3']
  expect(vi.mocked(prisma.machine.findFirst).mock.calls.map(([args]) => (args as { where: unknown }).where))
    .toEqual(ids.map((machineId) => ({ machineId, userId: 'u3', autonomousEnv: 'prod' })))
  expect(downTo('n20')).toEqual([{ type: 'e2e_hello', machineId: 'n20', payload: {} }])
  expect(registry.clientsFor('m3')).toEqual([])
  expect(device.sent()).toEqual([{ type: 'error', message: 'NOT_YOUR_MACHINE' }])
})

it('holds at most 16 machines, letting go of the one it used longest ago', async () => {
  m.auth.mockResolvedValueOnce({ sub: 'u3', email: 'u3@example.com', role: 'user', autonomousEnv: 'prod' })
  const device = await open('&lane=send')
  for (let i = 1; i <= 16; i++) device.frame({ type: 'e2e_hello', machineId: `n${i}`, payload: {} })
  // n1 again: n2 is now the one used longest ago.
  device.frame({ type: 'notice_close', machineId: 'n1', payload: SEALED })
  device.frame({ type: 'e2e_hello', machineId: 'n17', payload: {} })
  await flush()
  const held = Array.from({ length: 17 }, (_, i) => `n${i + 1}`).filter((id) => connOn(id, device))
  expect(held).toEqual(['n1', ...Array.from({ length: 14 }, (_, i) => `n${i + 3}`), 'n17'])
  // Let go as any commander is: the machine hears it left.
  expect(vi.mocked(bus.publishDown).mock.calls.filter(([id]) => id === 'n2').map(([, msg]) => msg.frame))
    .toEqual([{ type: 'e2e_hello', machineId: 'n2', payload: {} }, { type: '__client_disconnected', payload: {} }])
  expect(downTo('n17')).toEqual([{ type: 'e2e_hello', machineId: 'n17', payload: {} }])
})

// Security recheck: a machine that leaves its owner's list (deleted, given to another account) is let go, and the lane's
// next frame to it is checked again, never sent on the hold it had.
it('lets go of a held machine that leaves its list, and reads it again on its next frame', async () => {
  const device = await open('&lane=send')
  device.frame({ type: 'e2e_hello', machineId: 'm1', payload: {} })
  await flush()
  expect(connOn('m1', device)).toBeDefined()
  // m1 is no longer u1's.
  m.machinesForUser.mockImplementation(async (userId: string) =>
    (await m.list(userId)).filter((r) => (r as { machineId: string }).machineId !== 'm1'))
  m.machineForUser.mockImplementation(async (userId: string, machineId: string) => machineId === 'm1' ? null : m.machine(userId, machineId))
  m.listChanged!({ reason: 'deleted' })
  await vi.advanceTimersByTimeAsync(250)
  await flush()
  expect(connOn('m1', device)).toBeUndefined()
  m.machineForUser.mockClear()
  device.send.mockClear()
  device.frame({ type: 'notice_post', machineId: 'm1', payload: SEALED })
  await flush()
  expect(m.machineForUser).toHaveBeenCalledWith('u1', 'm1', 'prod')
  expect(device.sent()).toEqual([{ type: 'error', message: 'NOT_YOUR_MACHINE' }])
  expect(downTo('m1')).toEqual([{ type: 'e2e_hello', machineId: 'm1', payload: {} }])
})

// Security recheck: a frame whose machine the database cannot read is answered at once, so the CLI never waits out its
// timeout for it.
it('answers at once a frame whose machine cannot be read, and holds no machine for it', async () => {
  const device = await open('&lane=send')
  device.send.mockClear()
  m.machineForUser.mockRejectedValueOnce(new Error('ECONNREFUSED'))
  device.frame({ type: 'notice_post', machineId: 'm1', payload: SEALED })
  await flush()
  expect(device.sent()).toEqual([{ type: 'error', message: 'UNAVAILABLE' }])
  expect(connOn('m1', device)).toBeUndefined()
  expect(downTo('m1')).toEqual([])
  // Once the database answers again, the next frame goes through.
  device.frame({ type: 'notice_post', machineId: 'm1', payload: SEALED })
  await flush()
  expect(downTo('m1')).toEqual([{ type: 'notice_post', machineId: 'm1', payload: SEALED }])
})

it('sends a machine the e2e handshake and the sealed notices', async () => {
  const device = await open('&lane=send')
  const frames = [
    { type: 'e2e_hello', machineId: 'm1', payload: { pub: 'k' } },
    ...['notice_post', 'notice_answer', 'notice_close'].map((type) => ({ type, machineId: 'm1', payload: SEALED })),
  ]
  device.send.mockClear()
  for (const frame of frames) device.frame(frame)
  await flush()
  expect(downTo('m1')).toEqual(frames)
  expect(device.sent()).toEqual([])
})

it('refuses every other frame, and starts no voice', async () => {
  const device = await open('&lane=send')
  device.send.mockClear()
  // A voice start, and the audio after it: nothing is held for it.
  device.frame({ type: 'voice_start', sr: 16000, uploadId: 'u-1' })
  device.emit('message', Buffer.alloc(3200), true)
  await flush()
  expect(voiceInflightBytes()).toBe(0)
  device.frame({ type: 'voice_resume', uploadId: 'u-1' })
  device.frame({ type: 'voice_end' })
  // An ordinary commander's frames: a turn, an RPC, a watch, a select, a notice in the clear.
  device.frame({ type: 'message', machineId: 'm1', payload: { content: 'hi', agentId: 'a1' } })
  device.frame({ type: 'agents_list', machineId: 'm1', payload: { requestId: 'r1' } })
  device.frame({ type: 'machines_watch' })
  device.frame({ type: 'machine_select', payload: { machineId: 'm1' } })
  device.frame({ type: 'notice_post', machineId: 'm1', payload: { requestId: 'r2', text: 'in the clear' } })
  await flush()
  expect(device.sent()).toEqual([
    { type: 'error', message: 'SEND_ONLY_LANE' },
    { type: 'error', message: 'SEND_ONLY_LANE' },
    { type: 'error', message: 'SEND_ONLY_LANE' },
    { type: 'error', message: 'SEND_ONLY_LANE' },
    { type: 'agents_list_result', payload: { requestId: 'r1', error: 'SEND_ONLY_LANE' } },
    { type: 'error', message: 'SEND_ONLY_LANE' },
    { type: 'machine_select_error', payload: { machineId: 'm1', error: 'SEND_ONLY_LANE' } },
    { type: 'notice_post_result', payload: { requestId: 'r2', error: 'SEND_ONLY_LANE' } },
  ])
  expect(downTo('m1')).toEqual([])
  expect(device.fullLists()).toEqual([])
  expect(prisma.machine.findUnique).not.toHaveBeenCalled()
  expect(ensureMachineReady).not.toHaveBeenCalled()
})

it('is closed by a revoke of its computer, never of another computer, and never says it superseded one', async () => {
  const lane = await open('&lane=send')
  const other = await open('&lane=send', undefined, B)
  expect(m.control.has(deviceOf(A))).toBe(true)
  m.control.get(deviceOf(A))!({ action: 'revoked' })
  await vi.advanceTimersByTimeAsync(250)
  expect(lane.sent()).toContainEqual({ type: 'device_revoked' })
  expect(lane.readyState).toBe(3)
  expect(other.sent()).not.toContainEqual({ type: 'device_revoked' })
  expect(other.readyState).toBe(1)
  // Its computer's own device socket connecting is no reason to close it, and it closes no socket of that computer.
  m.control.get(deviceOf(B))!({ action: 'superseded', by: 'another-socket' })
  await vi.advanceTimersByTimeAsync(250)
  expect(other.readyState).toBe(1)
  expect(bus.publishDeviceControl).not.toHaveBeenCalled()
})

it('is refused to a computer whose device was revoked, never to another computer or to its device socket', async () => {
  m.revoked.add(deviceOf(A))
  const refused = raw()
  handleDeviceUpgrade(request('&lane=send'), refused as never, Buffer.alloc(0))
  await flush()
  expect(String(refused.write.mock.calls[0]?.[0])).toMatch(/^HTTP\/1\.1 403 /)
  expect(m.upgrade).not.toHaveBeenCalled()
  expect((await open('&lane=send', undefined, B)).fullLists()).toHaveLength(1)
  // A device row deleted is forgotten, never refused: its daemon pairs again on its next connect, as before.
  await open('')
  expect(m.resolve).toHaveBeenCalledWith('u1', 'prod', A, 'computer')
  expect(m.upgrade).toHaveBeenCalledTimes(2)
})

it('is refused while its computer stands revoked, and opens once that computer pairs again, never another', async () => {
  const { deviceService: devices } = await vi.importActual<typeof import('../services/DeviceService.js')>('../services/DeviceService.js')
  m.resolve.mockImplementation(devices.resolveOrCreateForComputer)
  // The revoke deleted each computer's row: its device socket's next connect makes it again.
  const noRow = () => new Prisma.PrismaClientKnownRequestError('No row', { code: 'P2025', clientVersion: 'test' })
  const laneAnswer = async () => {
    const answer = raw()
    handleDeviceUpgrade(request('&lane=send'), answer as never, Buffer.alloc(0))
    await flush()
    return String(answer.write.mock.calls[0]?.[0])
  }
  m.revoked.add(deviceOf(A))
  m.revoked.add(deviceOf(B))
  expect(await laneAnswer()).toMatch(/^HTTP\/1\.1 403 /)
  // Another computer pairs again.
  vi.mocked(prisma.deviceBinding.update).mockRejectedValueOnce(noRow())
  await open('', undefined, B)
  expect(prisma.deviceBinding.create).toHaveBeenCalledOnce()
  expect(await laneAnswer()).toMatch(/^HTTP\/1\.1 403 /)
  // This one pairs again.
  vi.mocked(prisma.deviceBinding.update).mockRejectedValueOnce(noRow())
  await open('')
  expect(prisma.deviceBinding.create).toHaveBeenCalledTimes(2)
  expect((await open('&lane=send')).fullLists()).toHaveLength(1)
})

it('is closed by a revoke that lands while it subscribes to its computer', async () => {
  // Not revoked at the upgrade; revoked by the time its subscription is up, so its publish reached nobody here.
  vi.mocked(bus.isDeviceRevoked).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const lane = await open('&lane=send')
  await vi.advanceTimersByTimeAsync(250)
  expect(lane.sent()).toContainEqual({ type: 'device_revoked' })
  expect(lane.readyState).toBe(3)
})

// Security recheck: a revoke Redis cannot read is no answer. The lane is refused as a dependency down, so its CLI dials
// again, never as revoked or signed out.
it('is refused as a dependency down when its computer\'s revoke cannot be read, and an open one is closed', async () => {
  vi.mocked(bus.isDeviceRevoked).mockRejectedValueOnce(new Error('ECONNREFUSED'))
  const refused = raw()
  handleDeviceUpgrade(request('&lane=send'), refused as never, Buffer.alloc(0))
  await flush()
  expect(String(refused.write.mock.calls[0]?.[0])).toMatch(/^HTTP\/1\.1 503 /)
  expect(m.upgrade).not.toHaveBeenCalled()
  // Read at the upgrade, then not once it is subscribed to its computer.
  vi.mocked(bus.isDeviceRevoked).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('ECONNREFUSED'))
  const lane = await open('&lane=send')
  expect(lane.readyState).toBe(3)
  expect(lane.sent()).not.toContainEqual({ type: 'device_revoked' })
})

it('is closed when it cannot hear a revoke of its computer', async () => {
  vi.mocked(bus.subscribeDeviceControl).mockRejectedValueOnce(new Error('ECONNREFUSED'))
  const lane = await open('&lane=send')
  expect(lane.readyState).toBe(3)
  expect(lane.sent()).not.toContainEqual({ type: 'device_revoked' })
})

// A computer cut off for good is signed out (#5597, security recheck): its lane's token is then refused as any bad token
// is, 401, which its CLI stops on (harnessSession.test.ts, 'a computer signed out').
it('is refused to a computer that is signed out', async () => {
  m.auth.mockRejectedValueOnce(new SsoAuthError('Invalid token', 'INVALID_TOKEN'))
  const refused = raw()
  handleDeviceUpgrade(request('&lane=send'), refused as never, Buffer.alloc(0))
  await flush()
  expect(String(refused.write.mock.calls[0]?.[0])).toMatch(/^HTTP\/1\.1 401 /)
  expect(m.upgrade).not.toHaveBeenCalled()
  expect(bus.isDeviceRevoked).not.toHaveBeenCalled()
})

it('is not a commander any node counts', async () => {
  const before = registry.clientCounts('m1')
  const device = await open('&lane=send')
  device.frame({ type: 'e2e_hello', machineId: 'm1', payload: {} })
  await flush()
  await vi.advanceTimersByTimeAsync(0)
  expect(connOn('m1', device)).toBeDefined()
  expect(registry.clientCounts('m1')).toEqual(before)
  // No node is told a commander joined, so none replays its live state for it.
  expect(bus.bumpCommanderJoinGeneration).not.toHaveBeenCalled()
})

it('hears only what is addressed to it', async () => {
  const device = await open('&lane=send')
  device.frame({ type: 'e2e_hello', machineId: 'm1', payload: {} })
  await flush()
  // A dial's ordinary commander on the same machine, for contrast.
  const dial = new Socket()
  const dialClient = attachHubClient(dial as never, 'm1', 'commander')
  device.send.mockClear()
  // An untargeted turn card reaches the dial, not the lane.
  deliverUpLocal('m1', { webEligible: false, commanderEligible: true, frame: { type: 'commander_event', payload: { kind: 'done' } } })
  expect(dial.sent().map((f) => f.type)).toEqual(['commander_event'])
  expect(device.sent()).toEqual([])
  // Its own answer reaches it, tagged with the machine it came from.
  const connId = connOn('m1', device)!.connId
  deliverUpLocal('m1', { webEligible: false, commanderEligible: false, targetConnId: connId, frame: { type: 'notice_post_result', payload: { requestId: 'r1' } } })
  expect(device.sent()).toEqual([{ type: 'notice_post_result', payload: { requestId: 'r1' }, machineId: 'm1' }])
  dialClient.detach()
})

it('still hears the machine list, with its dial flag', async () => {
  const device = await open('&lane=send')
  m.listChanged!({ reason: 'renamed' })
  await vi.advanceTimersByTimeAsync(250)
  await flush()
  const dials = device.fullLists().map((rows) => Object.fromEntries(rows.map((r) => [r.machineId, r.dial])))
  // At connect and on machines_changed.
  expect(dials).toEqual([{ m1: true, m2: false }, { m1: true, m2: false }])
})

it('seeds no app state and restores no machine', async () => {
  const device = await open('&lane=send')
  const [rows] = device.fullLists()
  expect(rows.find((r) => r.machineId === 'm1')).not.toHaveProperty('appEngine')
  expect(bus.getMachineAppStateMany).not.toHaveBeenCalled()
  expect(bus.getDeviceLastMachine).not.toHaveBeenCalled()
  expect(deviceService.setActiveMachine).not.toHaveBeenCalled()
})

it.each(['SEND', 'sends', '', 'send%20'])('reads lane=%j as the ordinary socket', async (lane) => {
  const device = await open(`&lane=${lane}`)
  expect(m.resolve).toHaveBeenCalledWith('u1', 'prod', 'a'.repeat(32), 'computer')
  expect(bus.setDevicePresence).toHaveBeenCalledWith('dial-1', expect.any(String))
  expect(connOn('m1', device)).not.toHaveProperty('sendOnly')
})

it('is refused past the device limit of live lanes for one user, never another user, and a closed one frees its place', async () => {
  const limit = env.HARNESS_DEVICE_LIMIT
  env.HARNESS_DEVICE_LIMIT = 2
  try {
    const first = await open('&lane=send')
    await open('&lane=send')
    const refused = raw()
    handleDeviceUpgrade(request('&lane=send'), refused as never, Buffer.alloc(0))
    await flush()
    expect(String(refused.write.mock.calls[0]?.[0])).toMatch(/^HTTP\/1\.1 429 /)
    expect(m.upgrade).toHaveBeenCalledTimes(2)
    // Another user's lane opens.
    m.auth.mockResolvedValueOnce({ sub: 'u2', email: 'u2@example.com', role: 'user', autonomousEnv: 'prod' })
    expect((await open('&lane=send')).fullLists()).toHaveLength(1)
    // A closed lane frees its place.
    first.close()
    await flush()
    expect((await open('&lane=send')).fullLists()).toHaveLength(1)
    expect(m.upgrade).toHaveBeenCalledTimes(4)
  } finally {
    env.HARNESS_DEVICE_LIMIT = limit
  }
})

it('refuses a machine select: it selects no machine, and a select could wake one', async () => {
  const device = await open('&lane=send')
  device.send.mockClear()
  device.frame({ type: 'machine_select', payload: { machineId: 'm1' } })
  await flush()
  expect(device.sent()).toEqual([{ type: 'machine_select_error', payload: { machineId: 'm1', error: 'SEND_ONLY_LANE' } }])
  expect(prisma.machine.findUnique).not.toHaveBeenCalled()
  expect(ensureMachineReady).not.toHaveBeenCalled()
})

it('is reaped from a socket that closed unseen without a count to the node', async () => {
  const dead = new Socket()
  dead.readyState = 3
  attachHubClient(dead as never, 'm-reap', 'commander', { sendOnly: true })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(registry.clientsFor('m-reap')).toEqual([])
  expect(bus.setAgentClientCount).not.toHaveBeenCalled()
})

it('a dial socket writes no dials from a hello that arrives after it closed', async () => {
  const device = await open('')
  expect(bus.setDeviceDials).toHaveBeenCalledWith('dial-1', expect.any(String), 0)
  device.close()
  await flush()
  vi.mocked(bus.setDeviceDials).mockClear()
  device.frame({ type: 'device_hello', payload: { ...CLI_HELLO.payload, dials: 2 } })
  await flush()
  expect(bus.setDeviceDials).not.toHaveBeenCalled()
})
