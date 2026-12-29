import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendSocket } from './backendSocket.js'
import type { RemoteClient, RemoteRole } from './core/api.js'
import { dispatchDown, gatewayOf, relaySocket } from './testing/relaySocket.js'

// `agent_keys`: keys pressed in one agent's pane (core/input.ts `createKeyRequest`), for the machine's owner only:
// a process on this computer, or the owner's own paired app (#4886).
describe('agent_keys', () => {
  const sockets: BackendSocket[] = []
  afterEach(async () => { await Promise.all(sockets.splice(0).map((socket) => socket.stop())); vi.restoreAllMocks() })

  function local() {
    const socket = new BackendSocket('fixture'), frames: Record<string, unknown>[] = []
    sockets.push(socket)
    socket.registerLocalClient('local:keys', { sendFrame: (frame) => { frames.push(frame); return true }, sendBinary: () => true })
    const send = (payload: Record<string, unknown>) => socket.handleLocalFrame('local:keys', { type: 'agent_keys', payload })
    return { socket, frames, send }
  }

  /** A relayed session of `role`: the owner's own, or a guest's when `guest` is given. */
  function relayed(role: RemoteRole, guest?: string) {
    const socket = relaySocket('fixture')
    sockets.push(socket)
    const gw = gatewayOf(socket)
    vi.spyOn(gw.e2ee, 'hasSession').mockReturnValue(true)
    vi.spyOn(gw.e2ee, 'sessionRole').mockReturnValue(role)
    vi.spyOn(gw.e2ee, 'sessionIdentity').mockReturnValue('identity')
    vi.spyOn(gw.e2ee, 'pairedPeers').mockReturnValue([{ identityPub: 'identity', label: 'Mac', pairedAt: 1, role,
      ...(guest !== undefined ? { shared: true as const, sharedWith: guest } : {}) }])
    const client: RemoteClient = { role, label: null, identity: 'identity', direct: false, accountOwner: guest === undefined,
      ...(guest !== undefined ? { guest } : {}) }
    ;(socket as unknown as { remoteClients: Map<string, RemoteClient> }).remoteClients.set('remote', client)
    const replies = vi.spyOn(gw, 'reply').mockImplementation(() => {})
    const ask = async (payload: Record<string, unknown>) => {
      const clear = { type: 'agent_keys', payload: { requestId: 'one', ...payload } }
      vi.spyOn(gw.e2ee, 'unwrapDown').mockReturnValue(clear)
      await dispatchDown(socket, { type: 'agent_keys', payload: { __e2e: { v: 1, k: 'p', n: 1, ct: 'fixture' } } }, 'remote')
    }
    const answered = () => replies.mock.calls.map(([, type, , payload]) => ({ type, payload: payload as Record<string, unknown> }))
    return { socket, ask, answered }
  }

  it('a local client\'s agent_keys reaches the provider and gets its answer', async () => {
    const { socket, frames, send } = local()
    const asked: unknown[] = []
    socket.keysProvider = (payload, answer) => { asked.push(payload); answer({ ok: true }) }
    send({ requestId: 'k1', agentId: 'h1', keys: ['Down', 'Enter'] })
    await vi.waitFor(() => expect(frames).toEqual([{ type: 'agent_keys_result', payload: { requestId: 'k1', ok: true } }]))
    expect(asked).toEqual([expect.objectContaining({ agentId: 'h1', keys: ['Down', 'Enter'] })])
  })

  it('the owner\'s paired app may press keys; a device may not', async () => {
    const owner = relayed('web')
    const pressed = vi.fn((_payload: Record<string, unknown>, answer: (result: Record<string, unknown>) => void) => answer({ ok: true }))
    owner.socket.keysProvider = pressed
    await owner.ask({ agentId: 'h1', keys: ['Enter'] })
    expect(pressed).toHaveBeenCalledOnce()
    expect(owner.answered()).toEqual([{ type: 'agent_keys', payload: { ok: true } }])

    const device = relayed('device')
    const refused = vi.fn()
    device.socket.keysProvider = refused
    await device.ask({ agentId: 'h1', keys: ['Enter'] })
    expect(refused).not.toHaveBeenCalled()
    expect(device.answered()).toEqual([{ type: 'agent_keys', payload: { error: 'OWNER_REQUIRED' } }])
  })

  it('a guest is refused before anything answers', async () => {
    const { socket, ask, answered } = relayed('web', 'kim@acme.io')
    const pressed = vi.fn()
    socket.keysProvider = pressed
    await ask({ agentId: 'h1', keys: ['Enter'] })
    expect(pressed).not.toHaveBeenCalled()
    expect(answered()).toEqual([{ type: 'agent_keys', payload: expect.objectContaining({ error: 'GUEST_NOT_ALLOWED' }) }])
  })

  it('no provider: UNSUPPORTED', async () => {
    const { frames, send } = local()
    send({ requestId: 'k2', agentId: 'h1', keys: ['Enter'] })
    await vi.waitFor(() => expect(frames).toEqual([{ type: 'agent_keys_result', payload: { requestId: 'k2', error: 'UNSUPPORTED' } }]))
  })
})
