import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendSocket } from './backendSocket.js'
import type { RemoteClient } from './core/api.js'
import { dispatchDown, gatewayOf, relaySocket } from './testing/relaySocket.js'

// `agent_saved_home`: a stopped agent's record onto System default as its account is taken off (core/agents/lifecycle.ts
// `createSavedHomeRequest`, #5895). The accounts service asks it as a tool on this computer does (accounts/coreDoor.ts): from
// anywhere else it is refused, the owner's own paired app too.
describe('agent_saved_home', () => {
  const sockets: BackendSocket[] = []
  afterEach(async () => { await Promise.all(sockets.splice(0).map((socket) => socket.stop())); vi.restoreAllMocks() })
  const ASK = { agentId: 'h1', home: '/home/ada/.harness/claude-profiles/1', transcriptPath: '/home/ada/.claude/projects/p/s.jsonl' }

  function local() {
    const socket = new BackendSocket('fixture'), frames: Record<string, unknown>[] = []
    sockets.push(socket)
    socket.registerLocalClient('local:accounts', { sendFrame: (frame) => { frames.push(frame); return true }, sendBinary: () => true })
    const send = (payload: Record<string, unknown>) => socket.handleLocalFrame('local:accounts', { type: 'agent_saved_home', payload })
    return { socket, frames, send }
  }

  it("a local client's request reaches the provider and gets its answer", async () => {
    const { socket, frames, send } = local()
    const asked: unknown[] = []
    socket.savedHomeProvider = (payload) => { asked.push(payload); return { ok: true } }
    send({ requestId: 'r1', ...ASK })
    await vi.waitFor(() => expect(frames).toEqual([{ type: 'agent_saved_home_result', payload: { requestId: 'r1', ok: true } }]))
    expect(asked).toEqual([expect.objectContaining(ASK)])
  })

  it('no provider: UNSUPPORTED', async () => {
    const { frames, send } = local()
    send({ requestId: 'r2', ...ASK })
    await vi.waitFor(() => expect(frames).toEqual([{ type: 'agent_saved_home_result', payload: { requestId: 'r2', error: 'UNSUPPORTED' } }]))
  })

  it("the owner's own paired app is refused: only this computer moves a record", async () => {
    const socket = relaySocket('fixture')
    sockets.push(socket)
    const gw = gatewayOf(socket)
    vi.spyOn(gw.e2ee, 'hasSession').mockReturnValue(true)
    vi.spyOn(gw.e2ee, 'sessionRole').mockReturnValue('web')
    vi.spyOn(gw.e2ee, 'sessionIdentity').mockReturnValue('identity')
    vi.spyOn(gw.e2ee, 'pairedPeers').mockReturnValue([{ identityPub: 'identity', label: 'Mac', pairedAt: 1, role: 'web' }])
    const client: RemoteClient = { role: 'web', label: null, identity: 'identity', direct: false, accountOwner: true }
    ;(socket as unknown as { remoteClients: Map<string, RemoteClient> }).remoteClients.set('remote', client)
    const replies = vi.spyOn(gw, 'reply').mockImplementation(() => {})
    const moved = vi.fn(() => ({ ok: true }))
    socket.savedHomeProvider = moved
    vi.spyOn(gw.e2ee, 'unwrapDown').mockReturnValue({ type: 'agent_saved_home', payload: { requestId: 'one', ...ASK } })
    await dispatchDown(socket, { type: 'agent_saved_home', payload: { __e2e: { v: 1, k: 'p', n: 1, ct: 'fixture' } } }, 'remote')
    expect(moved).not.toHaveBeenCalled()
    expect(replies.mock.calls.map(([, type, , payload]) => ({ type, payload }))).toEqual([{ type: 'agent_saved_home', payload: { error: 'LOCAL_ONLY' } }])
  })

  it('a record being purged is not moved', async () => {
    const { socket, frames, send } = local()
    const moved = vi.fn(() => ({ ok: true }))
    socket.savedHomeProvider = moved
    socket.purgeAgentService = { busy: (agentId: string) => agentId === 'h1' } as unknown as BackendSocket['purgeAgentService']
    send({ requestId: 'r3', ...ASK })
    await vi.waitFor(() => expect(frames).toEqual([{ type: 'agent_saved_home_result', payload: { requestId: 'r3', error: 'DELETE_IN_PROGRESS' } }]))
    expect(moved).not.toHaveBeenCalled()
  })
})
