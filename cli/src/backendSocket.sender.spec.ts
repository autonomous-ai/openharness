/**
 * A request keeps who sent it. A frame waits in its connection's line behind the ones before it, and its connection can
 * end, be given a new session or lose its pairing meanwhile. What it may do is decided by who sent it, as that was when
 * it came: never by who is on the connection at its turn, and never as the owner because nobody is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackendSocket } from './backendSocket.js'
import type { Asker, RemoteRole } from './core/api.js'
import * as C from './lib/e2ee/core.js'
import type { TerminalStreamManager } from './lib/terminalStreamManager.js'
import { dispatchDown, gatewayOf, pairedClient, relaySocket } from './testing/relaySocket.js'

const sockets: BackendSocket[] = []
afterEach(async () => { for (const socket of sockets.splice(0)) await socket.stop(); vi.restoreAllMocks() })

const GUEST = { shared: true, sharedWith: 'kim@acme.io' }
const OWNERS = 'owners-agent'
const HERS = 'kims-agent'

/** A socket whose handlers write down what ran and as whom, and hold the first `agents_list` until told. */
function line() {
  const socket = relaySocket('fixture')
  sockets.push(socket)
  const ran: string[] = []
  const askers: Asker[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let lists = 0
  socket.agentsProvider = async (_payload, _role, reply, guest) => {
    ran.push(`agents_list:${guest ?? 'owner'}`)
    if (++lists === 1) await held
    reply({ agents: [] })
  }
  socket.serviceRouter = (type, _payload, asker) => { if (type !== 'fs_list_dir') return false; ran.push(type); askers.push(asker); return true }
  socket.stopProvider = async () => { ran.push('agent_stop'); return {} }
  socket.messageProvider = (payload) => { ran.push(`message:${String(payload.agentId)}`) }
  socket.keysProvider = () => { ran.push('agent_keys') }
  socket.forkProvider = async () => { ran.push('agent_fork') }
  socket.restartProvider = async (type, _payload, _reply, { ownerApp }) => { ran.push(`${type}:${ownerApp ? 'app' : 'not the app'}`) }
  socket.createProvider = async (_payload, asker) => { ran.push(`agent_create:${asker.guest ?? (asker.ownerApp ? 'app' : 'not the app')}`) }
  socket.agentGuest = (agentId) => (agentId === HERS ? GUEST.sharedWith : null)
  const terminal = vi.fn(async (_connId: string, type: string) => { ran.push(type); return true })
  socket.setTerminalStreamManager({ handleFrame: terminal, handleBinary: vi.fn(async () => {}), closeConnection: vi.fn(async () => {}),
    closeConnectionsWhere: vi.fn(async () => {}), stop: vi.fn(async () => {}) } as unknown as TerminalStreamManager)
  const browser = { open: vi.fn(), ack: vi.fn(), close: vi.fn(), input: vi.fn(), closeConnection: vi.fn() }
  socket.setBrowserStreams(browser as never)
  return { socket, ran, askers, release, browser }
}
type Line = ReturnType<typeof line>

/** What a guest is refused, each by another way through the dispatch. */
const NOT_A_GUESTS: Array<[string, Record<string, unknown>]> = [
  ['fs_list_dir', { path: '/' }], ['agent_stop', { agentId: OWNERS }], ['message', { agentId: OWNERS, content: 'x' }],
  ['agent_keys', { agentId: OWNERS }], ['agent_fork', { agentId: OWNERS }], ['agent_restart', { agentId: OWNERS }],
  ['terminal_open', { agentId: OWNERS }], ['agent_browser_open', { agentId: OWNERS }],
]

type Client = Awaited<ReturnType<typeof pairedClient>>
const ask = (on: Line, client: Client, connId: string, type: string, payload: Record<string, unknown> = {}) =>
  dispatchDown(on.socket, client.seal(type, { requestId: type, ...payload }), connId, 'relay')
const hangUp = (on: Line, connId: string) => dispatchDown(on.socket, { type: '__client_disconnected', payload: {} }, connId, 'relay')

describe('a request keeps who sent it', () => {
  const ways: Array<[string, (on: Line, guest: Client) => Promise<unknown> | void]> = [
    ['its connection has gone', (on) => hangUp(on, 'c1')],
    ['its pairing was taken back', (on, guest) => { expect(gatewayOf(on.socket).e2ee.revoke(C.fingerprint(guest.identity.pub))).toMatchObject({ ok: true }) }],
    ['the owner has a session on its connection', (on) => pairedClient(on.socket, 'c1')],
  ]
  it.each(ways)('a guest\'s is a guest\'s when %s', async (_how, happens) => {
    const on = line()
    const guest = await pairedClient(on.socket, 'c1', GUEST)
    const asked = [ask(on, guest, 'c1', 'agents_list')]
    for (const [type, payload] of NOT_A_GUESTS) asked.push(ask(on, guest, 'c1', type, payload))
    asked.push(ask(on, guest, 'c1', 'agents_list'), ask(on, guest, 'c1', 'message', { agentId: HERS, content: 'x' }))
    await happens(on, guest)
    on.release()
    await Promise.all(asked)
    expect(on.ran).toEqual(['agents_list:kim@acme.io', 'agents_list:kim@acme.io', `message:${HERS}`])
    expect(on.browser.open).not.toHaveBeenCalled()
  })

  it('and one held until the daemon is ready', async () => {
    const on = line()
    const guest = await pairedClient(on.socket, 'c1', GUEST)
    const gateway = on.socket.gateway
    on.socket.holdRequests()
    // The gateway's own gate is before the core's: the core is handed these as it hands on what it has opened.
    gateway?.openRequests()
    const asked = NOT_A_GUESTS.map(([type, payload]) => ask(on, guest, 'c1', type, payload))
    await hangUp(on, 'c1')
    on.socket.openRequests()
    await Promise.all(asked)
    expect(on.ran).toEqual([])
  })

  it('a device\'s is a device\'s when the owner\'s app has a session on its connection', async () => {
    const on = line()
    const device = await pairedClient(on.socket, 'c1', { role: 'device' })
    const asked = [ask(on, device, 'c1', 'agents_list'), ask(on, device, 'c1', 'agent_browser_open', { agentId: OWNERS }),
      ask(on, device, 'c1', 'agent_keys', { agentId: OWNERS }), ask(on, device, 'c1', 'fs_list_dir')]
    await pairedClient(on.socket, 'c1')
    on.release()
    await Promise.all(asked)
    expect(on.ran).toEqual(['agents_list:owner', 'fs_list_dir'])
    expect(on.askers).toEqual([{ local: false, owner: false, accountOwner: false, connection: 'c1', requestId: 'fs_list_dir' }])
    expect(on.browser.open).not.toHaveBeenCalled()
  })

  it('a share taken back meanwhile is still taken back', async () => {
    const on = line()
    const guest = await pairedClient(on.socket, 'c1', GUEST)
    const asked = [ask(on, guest, 'c1', 'agents_list'), ask(on, guest, 'c1', 'message', { agentId: HERS, content: 'x' })]
    on.socket.agentGuest = () => null
    on.release()
    await Promise.all(asked)
    expect(on.ran).toEqual(['agents_list:kim@acme.io'])
  })

  it('the owner\'s other computer is all it was, and what it asked is done, when it has gone', async () => {
    const on = line()
    const desk = await pairedClient(on.socket, 'c1', { machineId: 'machine-2', label: 'Desk' })
    const asked = [ask(on, desk, 'c1', 'agents_list'), ask(on, desk, 'c1', 'agent_restart', { agentId: OWNERS }), ask(on, desk, 'c1', 'fs_list_dir'),
      ask(on, desk, 'c1', 'agent_browser_open', { agentId: OWNERS })]
    await hangUp(on, 'c1')
    on.release()
    await Promise.all(asked)
    expect(on.ran).toEqual(['agents_list:owner', 'agent_restart:app', 'fs_list_dir'])
    expect(on.askers).toEqual([{ local: false, owner: true, accountOwner: true, machine: { machineId: 'machine-2', label: 'Desk' }, connection: 'c1', requestId: 'fs_list_dir' }])
    // A screen is held by the connection that opens it, and there is none.
    expect(on.browser.open).not.toHaveBeenCalled()
  })

  it.each([['a tool', true, 'not the app'], ['a window', false, 'app']] as const)('%s here is what it was when it has gone', async (_who, tool, as) => {
    const on = line()
    on.socket.registerLocalClient('local:one', { sendFrame: () => true, sendBinary: () => true }, { tool })
    for (const type of ['agents_list', 'agent_restart', 'agent_create', 'agents_watch']) {
      on.socket.handleLocalFrame('local:one', { type, payload: { requestId: type, agentId: OWNERS, agentIds: [OWNERS] } })
    }
    await vi.waitFor(() => expect(on.ran).toEqual(['agents_list:owner']))
    await on.socket.unregisterLocalClient('local:one')
    on.release()
    await vi.waitFor(() => expect(on.ran).toHaveLength(3))
    expect(on.ran.slice(1)).toEqual([`agent_restart:${as}`, `agent_create:${as}`])
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Nothing is followed for a tool that is not there to be told.
    expect(on.socket.followedByTool(OWNERS)).toBe(false)
  })

  it.each(['web', 'device'] as RemoteRole[])('a remote sender the core was never told of may ask nothing (%s)', async (role) => {
    const on = line()
    on.release()
    const types = [...NOT_A_GUESTS, ['agents_list', {}], ['terminal_ack', { streamId: 's' }], ['terminal_alive', { streamId: 's' }],
      ['terminal_chunked_upload_begin', { streamId: 's' }], ['agent_create', {}]] as typeof NOT_A_GUESTS
    for (const [type, payload] of types) await on.socket.fromGateway.frame('nobody', { type, payload: { requestId: type, ...payload } }, 'relay', role)
    expect(on.ran).toEqual([])
    expect(on.browser.open).not.toHaveBeenCalled()
  })
})
