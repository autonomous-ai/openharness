import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

// The send-only lane (#5597, spec 2026-12-17-notify-across-machines-design.md §1). A computer with no dial opens
// `/api/device-ws?…&lane=send` only to send the account's notices to the machines that have one. It is no device: no
// row (so no ceiling), no presence, dials or device day, no app state seeded and no machine restored. It is a commander
// on every machine of its owner that no node counts and that hears only what is addressed to it, and it still hears the
// machine list with its dial flag. The real hub and registry, so what it is attached to and what it hears are real.
const m = vi.hoisted(() => {
  // Before hub.ts is imported: its liveness sweep is a module-level interval.
  vi.useFakeTimers()
  const row = (machineId: string) => ({ machineId, name: machineId, authMode: 'remote', remote: true, computerDeviceId: `cmp-${machineId}` })
  // u1 owns m1 and m2; u2 owns m3.
  const machines: Record<string, unknown[]> = { u1: [row('m1'), row('m2')], u2: [row('m3')] }
  return {
    auth: vi.fn(async () => ({ sub: 'u1', email: 'u1@example.com', role: 'user', autonomousEnv: 'prod' })),
    upgrade: vi.fn(),
    resolve: vi.fn(async (): Promise<{ userId: string; deviceId: string }> => ({ userId: 'u1', deviceId: 'dial-1' })),
    machinesForUser: vi.fn(async (userId: string) => machines[userId] ?? []),
    listChanged: null as null | ((msg: { reason?: string }) => void),
  }
})
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('../services/index.js', () => ({
  deviceService: {
    resolveOrCreateForComputer: m.resolve, machinesForUser: m.machinesForUser,
    setActiveMachine: vi.fn(async () => {}), recordHello: vi.fn(async () => {}),
  },
}))
vi.mock('./prisma.js', () => ({
  prisma: {
    machine: { findUnique: vi.fn(async () => ({ machineId: 'm1', userId: 'u1', autonomousEnv: 'prod', billingStatus: 'not_required', authMode: 'remote', deletedAt: null })) },
    deviceBinding: { update: vi.fn(async () => ({})) },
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
  setDeviceDials: vi.fn(async () => {}), clearDeviceDials: vi.fn(async () => {}),
  readDeviceDials: vi.fn(async () => new Map([['cmp-m1', 1], ['cmp-m2', 0]])),
  publishDeviceStatus: vi.fn(async () => {}), subscribeDeviceControl: vi.fn(async () => () => {}), publishDeviceControl: vi.fn(async () => {}),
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

import { handleDeviceUpgrade } from './deviceWs.js'
import { attachHubClient, deliverUpLocal } from './hub.js'
import * as registry from './registry.js'
import * as bus from './bus.js'
import { touchDeviceOnlineDay } from './dailyTracking.js'
import { deviceService } from '../services/index.js'
import { AppError } from '../errors/index.js'
import { env } from '../config/env.js'
import { ensureMachineReady } from './machineLifecycle.js'
import { prisma } from './prisma.js'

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
const request = (query: string) =>
  ({ url: `/api/device-ws?computer=${'a'.repeat(32)}${query}`, headers: { 'sec-websocket-protocol': 'access-token' } }) as never

// The hello a CLI really sends: its spec pins the CLI's frame to this same file. Its lane says it holds no dial.
const CLI_HELLO = JSON.parse(readFileSync(new URL('../../../tests/fixtures/cli-device-hello.json', import.meta.url), 'utf8'))

const opened: Socket[] = []
/** One device socket at [query], open and past its connect-time machine list, that said the CLI's hello. */
async function open(query: string, hello: Record<string, unknown> = { ...CLI_HELLO.payload, dials: 0 }) {
  const device = new Socket()
  opened.push(device)
  m.upgrade.mockImplementationOnce((_r, _s, _h, done) => done(device))
  handleDeviceUpgrade(request(query), raw() as never, Buffer.alloc(0))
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

it('is attached to every machine of its owner and no other', async () => {
  const device = await open('&lane=send')
  expect(connOn('m1', device)).toMatchObject({ kind: 'commander', sendOnly: true })
  expect(connOn('m2', device)).toMatchObject({ kind: 'commander', sendOnly: true })
  expect(registry.clientsFor('m3')).toEqual([])
  // Its down frames route as a commander's: to the machine they are tagged with, only when it is the owner's.
  device.frame({ type: 'notice_post', machineId: 'm3', payload: { requestId: 'r3' } })
  device.frame({ type: 'notice_post', machineId: 'm1', payload: { requestId: 'r1' } })
  await flush()
  const down = vi.mocked(bus.publishDown).mock.calls.filter(([, msg]) => (msg.frame as { type?: string }).type === 'notice_post')
  expect(down).toEqual([['m1', { connId: connOn('m1', device)!.connId, frame: { type: 'notice_post', machineId: 'm1', payload: { requestId: 'r1' } } }]])
})

it('is not a commander any node counts', async () => {
  const before = registry.clientCounts('m1')
  const device = await open('&lane=send')
  await vi.advanceTimersByTimeAsync(0)
  expect(connOn('m1', device)).toBeDefined()
  expect(registry.clientCounts('m1')).toEqual(before)
  // No node is told a commander joined, so none replays its live state for it.
  expect(bus.bumpCommanderJoinGeneration).not.toHaveBeenCalled()
})

it('hears only what is addressed to it', async () => {
  const device = await open('&lane=send')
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
  device.frame({ type: 'machines_watch' })
  await flush()
  m.listChanged!({ reason: 'renamed' })
  await vi.advanceTimersByTimeAsync(250)
  await flush()
  const dials = device.fullLists().map((rows) => Object.fromEntries(rows.map((r) => [r.machineId, r.dial])))
  // At connect, on machines_watch and on machines_changed.
  expect(dials).toEqual([{ m1: true, m2: false }, { m1: true, m2: false }, { m1: true, m2: false }])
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
    expect(connOn('m3', await open('&lane=send'))).toBeDefined()
    // A closed lane frees its place.
    first.close()
    await flush()
    expect(connOn('m1', await open('&lane=send'))).toBeDefined()
    expect(m.upgrade).toHaveBeenCalledTimes(4)
  } finally {
    env.HARNESS_DEVICE_LIMIT = limit
  }
})

it('refuses a machine select: it holds every machine from the start, and a select could wake one', async () => {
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
