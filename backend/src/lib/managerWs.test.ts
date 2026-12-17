import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  subscribeDown: vi.fn(),
  setAgentPresence: vi.fn(async () => undefined),
  clearAgentPresence: vi.fn(async () => undefined),
  publishUp: vi.fn(async () => 1),
  publishAppUp: vi.fn(async () => 1),
  deliverUpLocal: vi.fn(),
  recomputeAndSendClients: vi.fn(async () => undefined),
  agentsByManager: new Map<string, Set<string>>(),
  controlSockets: new Map<string, unknown>(),
}))

vi.mock('./prisma.js', () => ({ prisma: { manager: { findUnique: vi.fn() } } }))
vi.mock('./bus.js', () => ({
  publishUp: state.publishUp,
  subscribeDown: state.subscribeDown,
  setAgentPresence: state.setAgentPresence,
  clearAgentPresence: state.clearAgentPresence,
  subscribeMgr: vi.fn(async () => vi.fn()),
  publishReply: vi.fn(async () => 1),
  subscribeAppDown: vi.fn(async () => vi.fn()),
  publishAppUp: state.publishAppUp,
  setAppInstance: vi.fn(async () => undefined),
  clearAppInstance: vi.fn(async () => undefined),
}))
vi.mock('../config/env.js', () => ({ env: { MESH_ENABLED: false, APP_PROXY_MAX_RELAY_FRAME_BYTES: 1024 } }))
vi.mock('./instance.js', () => ({ INSTANCE_ID: 'backend-test' }))
vi.mock('./registry.js', () => ({
  PROCESS_ID: 'backend-test',
  addManager: (key: string) => { state.agentsByManager.set(key, new Set()) },
  removeManager: (key: string) => {
    const agents = [...(state.agentsByManager.get(key) ?? [])]
    state.agentsByManager.delete(key)
    return agents
  },
  bindAgentManager: (machineId: string, key: string) => { state.agentsByManager.get(key)?.add(machineId) },
  unbindAgent: (machineId: string, key: string) => { state.agentsByManager.get(key)?.delete(machineId) },
  agentsForManager: (key: string) => [...(state.agentsByManager.get(key) ?? [])],
  bindControlSocket: (machineId: string, ws: unknown) => { state.controlSockets.set(machineId, ws) },
  unbindControlSocket: (machineId: string, ws: unknown) => {
    if (state.controlSockets.get(machineId) === ws) state.controlSockets.delete(machineId)
  },
  controlSocketFor: (machineId: string) => state.controlSockets.get(machineId),
  bindAppSocket: vi.fn(),
  unbindAppSocket: vi.fn(),
}))
vi.mock('./appTunnel.js', () => ({ deliverAppUpLocal: vi.fn(() => false) }))
vi.mock('./hub.js', () => ({
  CLIENTS_DIRTY: '__clients_dirty',
  deliverUpLocal: state.deliverUpLocal,
  recomputeAndSendClients: state.recomputeAndSendClients,
}))
vi.mock('./agentTracker.js', () => ({ recordCreatedAgent: vi.fn(), recordDeletedAgent: vi.fn() }))
vi.mock('./machineLifecycle.js', () => ({
  getMachineLifecycleState: vi.fn(async () => ({ status: 'stopped', stopReason: 'idle_timeout' })),
}))
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { attachManager } from './managerWs.js'
import { droppedFrames } from './wsFrame.test-support.js'

class FakeManagerSocket extends EventEmitter {
  readyState = 1
  send = vi.fn()
  terminate = vi.fn()
}

describe('manager node readiness', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.agentsByManager.clear()
    state.controlSockets.clear()
  })

  it('does not advertise presence until the cross-instance down route is subscribed', async () => {
    let finishSubscribe: ((unsub: () => void) => void) | undefined
    let deliverDown: ((msg: { connId: string; frame: unknown }) => void) | undefined
    state.subscribeDown.mockImplementation((_machineId, callback) => {
      deliverDown = callback
      return new Promise<() => void>((resolve) => { finishSubscribe = resolve })
    })
    const ws = new FakeManagerSocket()
    attachManager(ws as never, 'manager-1', 'control')

    ws.emit('message', Buffer.from(JSON.stringify({ t: 'register', machineId: 'machine-1' })))
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'ping' })))
    await Promise.resolve()

    expect(state.subscribeDown).toHaveBeenCalledWith('machine-1', expect.any(Function))
    expect(state.setAgentPresence).not.toHaveBeenCalled()
    expect(state.publishUp).not.toHaveBeenCalledWith('machine-1', expect.objectContaining({
      frame: { type: 'node_status', payload: { online: true, status: 'running' } },
    }))

    finishSubscribe?.(vi.fn())
    await vi.waitFor(() => expect(state.setAgentPresence).toHaveBeenCalledWith('machine-1', 'manager-1', 30))
    await vi.waitFor(() => expect(state.publishUp).toHaveBeenCalledWith('machine-1', expect.objectContaining({
      frame: { type: 'node_status', payload: { online: true, status: 'running' } },
    })))
    deliverDown?.({ connId: 'device-1', frame: { type: 'message', payload: { content: 'voice transcript' } } })
    expect(ws.send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
      t: 'down',
      machineId: 'machine-1',
      connId: 'device-1',
      frame: { type: 'message', payload: { content: 'voice transcript' } },
    })

    ws.emit('close')
  })

  it('aborts instead of relaying an app frame too large for cross-instance pub/sub', () => {
    const ws = new FakeManagerSocket()
    attachManager(ws as never, 'manager-2', 'app')

    const small = { t: 'app_res_body', streamId: 'stream-small', chunk: 'AAAA' }
    ws.emit('message', Buffer.from(JSON.stringify(small)))
    expect(state.publishAppUp).toHaveBeenCalledWith('stream-small', small)

    const big = { t: 'app_res_body', streamId: 'stream-big', chunk: 'A'.repeat(4096) }
    ws.emit('message', Buffer.from(JSON.stringify(big)))
    expect(state.publishAppUp).not.toHaveBeenCalledWith('stream-big', big)
    expect(state.publishAppUp).toHaveBeenCalledWith('stream-big', { t: 'app_abort', streamId: 'stream-big', reason: 'frame_too_large' })

    ws.emit('close')
  })

  it('drops a frame that parses to something other than a plain object, like one that does not parse, and handles the next', async () => {
    const ws = new FakeManagerSocket()
    attachManager(ws as never, 'manager-3', 'app')
    const before = await droppedFrames('manager')

    for (const text of ['null', '1', '"x"', '[]']) ws.emit('message', Buffer.from(text))
    const next = { t: 'app_res_body', streamId: 'stream-next', chunk: 'AAAA' }
    ws.emit('message', Buffer.from(JSON.stringify(next)))
    expect(state.publishAppUp.mock.calls).toEqual([['stream-next', next]])
    expect(ws.terminate).not.toHaveBeenCalled()
    expect(await droppedFrames('manager')).toBe(before + 4)

    ws.emit('close')
  })

  // Fan-out reads the inner frame's type outside any catch (hub.ts deliverUpLocal).
  it('drops an up frame that carries no inner frame, as the machine socket does, and relays the next', () => {
    const ws = new FakeManagerSocket()
    attachManager(ws as never, 'manager-4', 'control')

    ws.emit('message', Buffer.from(JSON.stringify({ t: 'up', machineId: 'machine-4' })))
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'up', machineId: 'machine-4', frame: null })))
    const next = { type: 'node_status', payload: { online: true } }
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'up', machineId: 'machine-4', frame: next })))
    for (const fanOut of [state.deliverUpLocal, state.publishUp]) {
      expect(fanOut).toHaveBeenCalledTimes(1)
      expect(fanOut).toHaveBeenCalledWith('machine-4', expect.objectContaining({ frame: next }))
    }

    ws.emit('close')
  })
})
