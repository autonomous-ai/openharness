import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A computer asking for the policy again on the socket it has (#6191): the TURN credential in `connected` ends, and
// until now a new one came only with a new socket. The answer is the warm copy: no database read, no second select.
const m = vi.hoisted(() => ({
  auth: vi.fn(), upgrade: vi.fn(), presence: vi.fn(), online: vi.fn(), attach: vi.fn(),
  machineFindUnique: vi.fn(), turn: vi.fn(), warn: vi.fn(), info: vi.fn(),
}))
vi.mock('../utils/logger.js', () => ({ logger: { warn: m.warn, info: m.info, error: vi.fn(), debug: vi.fn() } }))
vi.mock('./turnCredentials.js', () => ({ turnCredentials: m.turn }))
vi.mock('./ssoAuth.js', async original => ({ ...await original<typeof import('./ssoAuth.js')>(), authenticateAccessToken: m.auth }))
vi.mock('./wsServer.js', async original => ({ ...await original<typeof import('./wsServer.js')>(), createWss: () => ({ handleUpgrade: m.upgrade }) }))
vi.mock('./prisma.js', () => ({
  prisma: { machine: { findUnique: m.machineFindUnique, findMany: vi.fn(async () => []) }, deviceBinding: { findMany: vi.fn(async () => []) } },
  machineAlive: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
}))
vi.mock('./bus.js', () => ({
  getAgentPresence: m.presence, getAgentPresenceMany: vi.fn(async () => new Map()), subscribeStatus: vi.fn(async () => () => {}),
  getDevicePresence: vi.fn(async () => false), subscribeDeviceStatus: vi.fn(async () => () => {}),
  subscribeDeviceMachineListChanged: vi.fn(async () => () => {}), subscribeDeviceE2eePair: vi.fn(async () => () => {}),
  subscribeMachineShareChanged: vi.fn(async () => () => {}),
}))
vi.mock('./providerLink.js', () => ({ machineOnline: m.online }))
vi.mock('./machineLifecycle.js', () => ({ ensureMachineReady: vi.fn(async () => {}), getMachineLifecycleStatus: vi.fn(async () => 'running') }))
vi.mock('./webAccountPushes.js', () => ({ relayWebDocumentPushes: vi.fn(async () => () => {}) }))
vi.mock('./hub.js', () => ({ attachHubClient: m.attach, trackSocketLiveness: () => () => {} }))

import { handleWebUpgrade } from './webWs.js'
import { P2P_SIGNAL_MAX_FRAMES_PER_MINUTE } from './p2pSignaling.js'

const owner = { sub: 'owner', email: 'owner@example.com', role: 'user', autonomousEnv: 'prod' }
const mac = { machineId: 'owner-mac', userId: 'owner', autonomousEnv: 'prod', billingStatus: 'not_required', authMode: 'remote', deletedAt: null }
const flush = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }
const turn = (credential: string, expiresInMs: number) => ({ urls: ['turn:turn.example:3478?transport=udp'], username: 'name', credential, expiresInMs })

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  close = vi.fn(() => { this.readyState = 3; this.emit('close') })
  terminate = vi.fn(() => this.close())
  frame(body: unknown) { this.emit('message', Buffer.from(JSON.stringify(body)), false) }
  sent(type: string) { return this.send.mock.calls.map(c => JSON.parse(c[0] as string)).filter(f => f.type === type) }
}
const raw = () => ({ write: vi.fn(), destroy: vi.fn(), destroyed: false, on: vi.fn(), once: vi.fn() })

async function socket(select: boolean): Promise<Socket> {
  const ws = new Socket()
  m.upgrade.mockImplementation((_r, _s, _h, done) => done(ws))
  handleWebUpgrade({ url: '/api/web-ws?autonomousEnv=prod', headers: { 'sec-websocket-protocol': 'access-token' } } as never, raw() as never, Buffer.alloc(0))
  await flush()
  if (select) { ws.frame({ type: 'machine_select', payload: { machineId: 'owner-mac' } }); await flush() }
  return ws
}

beforeEach(() => {
  vi.clearAllMocks()
  m.auth.mockResolvedValue(owner)
  m.machineFindUnique.mockResolvedValue(mac)
  m.attach.mockReturnValue({ connId: 'conn', detach: vi.fn() })
  m.presence.mockResolvedValue('manager')
  m.online.mockResolvedValue(true)
  m.turn.mockReturnValue(turn('first', 1_800_000))
})

describe('asking for the p2p policy again', () => {
  it('connected says how long the credential has left', async () => {
    const ws = await socket(true)
    expect(ws.sent('connected').at(-1).payload.p2p.turn).toEqual(turn('first', 1_800_000))
  })

  it('is answered for the selected machine with the credential of that moment, with no database read', async () => {
    const ws = await socket(true)
    const reads = m.machineFindUnique.mock.calls.length
    const selected = ws.sent('connected').length
    m.turn.mockReturnValue(turn('second', 7_200_000))
    ws.frame({ type: 'p2p_policy' })
    await flush()
    expect(ws.sent('p2p_policy')).toEqual([{ type: 'p2p_policy',
      payload: { machineId: 'owner-mac', p2p: expect.objectContaining({ protocolVersion: 1, turn: turn('second', 7_200_000) }) } }])
    // The same policy as the select's own answer, but for the credential.
    expect(ws.sent('p2p_policy')[0].payload.p2p).toEqual({ ...ws.sent('connected').at(-1).payload.p2p, turn: turn('second', 7_200_000) })
    expect(m.machineFindUnique).toHaveBeenCalledTimes(reads)
    expect(ws.sent('p2p_transport_error')).toEqual([])
    expect(ws.sent('connected')).toHaveLength(selected)
  })

  it('is refused with no machine selected', async () => {
    const ws = await socket(false)
    ws.frame({ type: 'p2p_policy' })
    await flush()
    expect(ws.sent('p2p_policy')).toEqual([])
    expect(ws.sent('p2p_transport_error')).toEqual([{ type: 'p2p_transport_error', payload: { code: 'P2P_SIGNAL_REJECTED' } }])
  })

  it('counts against the signaling limit', async () => {
    const ws = await socket(true)
    // Frames are taken one after another: each waits for the one before it.
    for (let i = 0; i <= P2P_SIGNAL_MAX_FRAMES_PER_MINUTE; i++) { ws.frame({ type: 'p2p_policy' }); await flush() }
    expect(ws.sent('p2p_policy')).toHaveLength(P2P_SIGNAL_MAX_FRAMES_PER_MINUTE)
    expect(ws.sent('p2p_transport_error')).toEqual([{ type: 'p2p_transport_error', payload: { code: 'P2P_SIGNAL_REJECTED' } }])
  })

  it('logs no credential', async () => {
    const ws = await socket(true)
    ws.frame({ type: 'p2p_policy' })
    await flush()
    const logged = JSON.stringify([...m.warn.mock.calls, ...m.info.mock.calls])
    expect(logged).not.toContain('first')
    expect(logged).not.toContain('"name"')
  })
})
