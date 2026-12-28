import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

// `dial` on the device socket's live machine list (#5597): every row of a full `machines_status` says whether that
// machine's computer has a dial attached now, read in one MGET beside the presence read. A single-row status frame says
// nothing about it, and nothing is pushed when a dial comes or goes: the list is read again only when it changes.
const m = vi.hoisted(() => {
  // Before hub.ts is imported: its liveness sweep is a module-level interval.
  vi.useFakeTimers()
  return {
    auth: vi.fn(async () => ({ sub: 'owner', email: 'owner@example.com', role: 'user', autonomousEnv: 'prod' })),
    upgrade: vi.fn(),
    readDials: vi.fn(async (_ids: readonly string[]) => new Map<string, number>()),
    publishListChanged: vi.fn(async () => {}),
    status: new Map<string, (frame: unknown) => void>(),
    command: vi.fn(async (_command: { findAndModify: string; query: unknown }) => ({ ok: 1, value: {} })),
  }
})
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('../services/index.js', () => ({
  deviceService: {
    resolveOrCreateForComputer: vi.fn(async () => ({ userId: 'owner', deviceId: 'dial-1' })),
    machinesForUser: vi.fn(async () => [
      { machineId: 'mac', name: 'Mac', authMode: 'remote', remote: true, computerDeviceId: 'cmp-mac' },
      { machineId: 'studio', name: 'Studio', authMode: 'remote', remote: true, computerDeviceId: 'cmp-studio' },
      { machineId: 'cloud', name: 'Cloud', authMode: 'managed', remote: false, computerDeviceId: null },
    ]),
    setActiveMachine: vi.fn(async () => {}), recordHello: vi.fn(async () => {}),
  },
}))
vi.mock('./prisma.js', () => ({ prisma: { $runCommandRaw: m.command, machine: { findUnique: vi.fn(async () => null) } }, machineAlive: {} }))
vi.mock('./machineLifecycle.js', () => ({ ensureMachineReady: vi.fn(async () => {}), getMachineLifecycleStatus: vi.fn(async () => 'stopped') }))
vi.mock('./bus.js', () => ({
  getAgentPresence: vi.fn(async () => null), getAgentPresenceMany: vi.fn(async () => new Map([['mac', true]])), getMachineAppStateMany: vi.fn(async () => new Map()),
  subscribeStatus: vi.fn(async (id: string, listener: (frame: unknown) => void) => { m.status.set(id, listener); return () => {} }),
  setDevicePresence: vi.fn(async () => {}), clearDevicePresence: vi.fn(async () => 'cleared'),
  setDeviceDials: vi.fn(async () => {}), clearDeviceDials: vi.fn(async () => {}), readDeviceDials: m.readDials,
  publishDeviceMachineListChanged: m.publishListChanged,
  publishDeviceStatus: vi.fn(async () => {}), subscribeDeviceControl: vi.fn(async () => () => {}), publishDeviceControl: vi.fn(async () => {}),
  subscribeDeviceMachineListChanged: vi.fn(async () => () => {}), setDeviceLastMachine: vi.fn(async () => {}), getDeviceLastMachine: vi.fn(async () => null),
  parkVoiceUpload: vi.fn(async () => {}), resumeVoiceUpload: vi.fn(async () => null), evictVoiceUpload: vi.fn(async () => {}),
  bumpCommanderJoinGeneration: vi.fn(), getAgentClientState: vi.fn(), publishDown: vi.fn(), publishTerminalDown: vi.fn(), publishUp: vi.fn(),
  setAgentClientCount: vi.fn(), setAgentClientCountsBatch: vi.fn(), subscribeUp: vi.fn(), subscribeTerminalUp: vi.fn(),
}))
vi.mock('./dailyTracking.js', async original => ({ ...await original<typeof import('./dailyTracking.js')>(), touchDeviceOnlineDay: vi.fn(async () => {}) }))
vi.mock('./hub.js', async original => ({
  ...await original<typeof import('./hub.js')>(),
  attachHubClient: vi.fn(() => ({ connId: 'conn-1', sendDown: vi.fn(), setActive: vi.fn(), detach: vi.fn() })),
}))

import { handleDeviceUpgrade } from './deviceWs.js'
import { forgetWritesForTests } from './writeOnce.js'

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  ping = vi.fn()
  close = vi.fn(() => { this.readyState = 3; this.emit('close') })
  terminate = vi.fn(() => this.close())
  frame(body: unknown) { this.emit('message', Buffer.from(JSON.stringify(body)), false) }
  /** The `statuses` of every `machines_status` frame sent to this socket, with whether it was the full list. */
  lists(): Array<{ full: boolean; statuses: Array<Record<string, unknown>> }> {
    return this.send.mock.calls.map(([raw]) => JSON.parse(String(raw)) as { type: string; payload: { full?: boolean; statuses: Array<Record<string, unknown>> } })
      .filter((f) => f.type === 'machines_status').map((f) => ({ full: f.payload.full === true, statuses: f.payload.statuses }))
  }
}
const flush = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }
const raw = () => ({ write: vi.fn(), destroy: vi.fn(), destroyed: false, on: vi.fn(), once: vi.fn() })

afterAll(() => { vi.useRealTimers() })

// The hello a new CLI really sends: its spec pins the CLI's frame to this same file.
const NEW_CLI_HELLO = JSON.parse(readFileSync(new URL('../../../tests/fixtures/cli-device-hello.json', import.meta.url), 'utf8'))

/** One device socket, open, past its connect-time machine list. */
async function open() {
  const device = new Socket()
  m.upgrade.mockImplementationOnce((_r, _s, _h, done) => done(device))
  handleDeviceUpgrade({ url: `/api/device-ws?computer=${'a'.repeat(32)}`, headers: { 'sec-websocket-protocol': 'access-token' } } as never,
    raw() as never, Buffer.alloc(0))
  await flush()
  return device
}

beforeEach(() => {
  m.readDials.mockClear()
  m.publishListChanged.mockClear()
  m.readDials.mockResolvedValue(new Map([['cmp-mac', 2], ['cmp-studio', 0]]))
})

it('sends dial on every row of a full machines_status', async () => {
  const device = await open()
  const [list] = device.lists()
  expect(list.full).toBe(true)
  expect(Object.fromEntries(list.statuses.map((s) => [s.machineId, s.dial]))).toEqual({ mac: true, studio: false, cloud: false })
  // One read for the whole list, of the machines that have a computer.
  expect(m.readDials.mock.calls).toEqual([[['cmp-mac', 'cmp-studio']]])
  device.close()
})

it('sends no dial on a single node_status row', async () => {
  const device = await open()
  device.send.mockClear()
  m.status.get('studio')!({ type: 'node_status', payload: { online: true } })
  m.status.get('mac')!({ type: 'machine_app_status', payload: { engine: 'cursor', state: 'open' } })
  const lists = device.lists()
  expect(lists.map((l) => l.full)).toEqual([false, false])
  for (const { statuses: [row] } of lists) expect(row).not.toHaveProperty('dial')
  device.close()
})

it('publishes nothing when a socket starts or stops saying a dial', async () => {
  const device = await open()
  // The first hello turns on multi-machine, which sends the list again; past it, only the dials change.
  device.frame({ type: 'device_hello', payload: { ...NEW_CLI_HELLO.payload, dials: 1 } })
  await flush()
  device.send.mockClear()
  m.readDials.mockClear()
  for (const dials of [0, 2]) device.frame({ type: 'device_hello', payload: { ...NEW_CLI_HELLO.payload, dials } })
  await flush()
  device.close()
  await flush()
  expect(m.publishListChanged).not.toHaveBeenCalled()
  expect(device.lists()).toEqual([])
  expect(m.readDials).not.toHaveBeenCalled()
})

it('stamps the dial once a minute at its closes, however often it comes and goes', async () => {
  forgetWritesForTests()
  m.command.mockClear()
  for (let i = 0; i < 5; i++) { (await open()).close(); await flush() }
  expect(m.command.mock.calls.map(([command]) => [command.findAndModify, command.query])).toEqual([['device_bindings', { deviceId: 'dial-1' }]])
  vi.advanceTimersByTime(60_000);
  (await open()).close(); await flush()
  expect(m.command).toHaveBeenCalledTimes(2)
})
