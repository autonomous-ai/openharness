/**
 * The order a remote client's terminal frames are handled in. Its keystrokes used to wait in its
 * connection's line behind every request it made — an `agents_list`, a `session_get`, its own pane's
 * resize keyframe on each keyboard show or hide — and a phone typed into a pane that answered seconds
 * late. These hold the rules that replaced it: a stream's bytes keep their own order and nothing else's,
 * an upload's control frames stay in line with its chunks, and a stream's bookkeeping is never queued.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackendSocket } from './backendSocket.js'
import type { Asker, RemoteClient, RemoteRole } from './core/api.js'
import * as C from './lib/e2ee/core.js'
import type { TerminalStreamManager } from './lib/terminalStreamManager.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from './lib/terminalBinary.js'
import { env } from './config/env.js'
import { announce, dispatchDown, gatewayOf, pairedClient, relaySocket } from './testing/relaySocket.js'

afterEach(() => vi.restoreAllMocks())

const STREAM_A = '00000000-0000-4000-8000-00000000000a'
const STREAM_B = '00000000-0000-4000-8000-00000000000b'

const kindName = (kind: TerminalBinaryKind): string =>
  kind === TerminalBinaryKind.input ? 'input' : kind === TerminalBinaryKind.paste ? 'paste' : kind === TerminalBinaryKind.imagePaste ? 'imagePaste' : String(kind)

const input = (streamId: string, seq: number, kind = TerminalBinaryKind.input): TerminalBinaryClear =>
  ({ kind, streamId, seq, bytes: new TextEncoder().encode(String(seq)), compressed: false })

/** A promise the test settles, and whether anything has waited on it. */
function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => { open = resolve })
  return { opened, open }
}

/** A socket whose terminal streams record what reached them, and hold whatever the test tells them to. */
function streamsOn() {
  const socket = relaySocket('fixture')
  announce(socket, 'phone-1', { role: 'web' })
  const seen: string[] = []
  const holds = new Map<string, Promise<void>>()
  const hold = (what: string) => { const g = gate(); holds.set(what, g.opened); return g.open }
  const handleFrame = vi.fn(async (_connId: string, type: string, payload: Record<string, unknown>) => {
    const what = `${type}:${String(payload.streamId ?? '')}`
    seen.push(what)
    await holds.get(what)
    return true
  })
  const handleBinary = vi.fn(async (_connId: string, frame: TerminalBinaryClear) => {
    const what = `${kindName(frame.kind)}:${frame.streamId}:${frame.seq}`
    seen.push(what)
    await holds.get(what)
  })
  socket.setTerminalStreamManager({
    handleFrame, handleBinary,
    closeConnection: vi.fn(async () => {}), closeConnectionsWhere: vi.fn(async () => {}), stop: vi.fn(async () => {}),
  } as unknown as TerminalStreamManager)
  const frame = (type: string, payload: Record<string, unknown>) =>
    socket.fromGateway.frame('phone-1', { type, payload }, 'relay', 'web')
  const binary = (clear: TerminalBinaryClear) => socket.fromGateway.binary('phone-1', clear)
  return { socket, seen, hold, frame, binary }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('a remote client\'s keystrokes', () => {
  it('reach their pane while its resize keyframe is still being taken', async () => {
    const { socket, seen, hold, frame, binary } = streamsOn()
    const keyframeDone = hold(`terminal_resize:${STREAM_A}`)
    void frame('terminal_resize', { streamId: STREAM_A, resizeSeq: 1, cols: 42, rows: 24 })
    await settle()
    void binary(input(STREAM_A, 1))
    await settle()
    expect(seen).toEqual([`terminal_resize:${STREAM_A}`, `input:${STREAM_A}:1`])
    keyframeDone()
    await socket.stop()
  })

  it('reach their pane while a slow request on the same connection is still being answered', async () => {
    const { socket, seen, frame, binary } = streamsOn()
    const history = gate()
    ;(socket as unknown as { historyProvider: () => Promise<Record<string, unknown>> }).historyProvider = async () => { await history.opened; return {} }
    void frame('session_get', { requestId: 'h-1', agentId: 'a1' })
    void binary(input(STREAM_A, 1))
    await settle()
    expect(seen).toEqual([`input:${STREAM_A}:1`])
    history.open()
    await socket.stop()
  })

  it('keep their own stream\'s order: a key typed after a paste waits for the paste, another pane\'s does not', async () => {
    const { socket, seen, hold, binary } = streamsOn()
    const pasted = hold(`paste:${STREAM_A}:0`)
    void binary(input(STREAM_A, 0, TerminalBinaryKind.paste))
    void binary(input(STREAM_A, 1))
    void binary(input(STREAM_B, 1))
    await settle()
    expect(seen).toEqual([`paste:${STREAM_A}:0`, `input:${STREAM_B}:1`])
    pasted()
    await vi.waitFor(() => expect(seen).toEqual([`paste:${STREAM_A}:0`, `input:${STREAM_B}:1`, `input:${STREAM_A}:1`]))
    await socket.stop()
  })

  it('go on after one of them fails', async () => {
    const { socket, seen, binary } = streamsOn()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const streams = (socket as unknown as { terminalStreams: { handleBinary: ReturnType<typeof vi.fn> } }).terminalStreams
    streams.handleBinary.mockImplementationOnce(async () => { throw new Error('tmux went away') })
    void binary(input(STREAM_A, 1))
    await binary(input(STREAM_A, 2))
    expect(seen).toEqual([`input:${STREAM_A}:2`])
    expect(error).toHaveBeenCalledWith('[backend] binary terminal dispatch failed:', 'Error')
    await socket.stop()
  })
})

describe('a remote client\'s keystrokes, traced', () => {
  it('say how long each waited in its stream\'s line while tracing is on, and nothing while it is off', async () => {
    const { socket, hold, binary } = streamsOn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const traced = () => log.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[typing]'))
    await binary(input(STREAM_A, 0))
    expect(traced()).toEqual([])
    const was = env.TYPING_TRACE
    ;(env as { TYPING_TRACE: boolean }).TYPING_TRACE = true
    try {
      const pasted = hold(`paste:${STREAM_A}:0`)
      void binary(input(STREAM_A, 0, TerminalBinaryKind.paste))
      const typed = binary(input(STREAM_A, 1))
      await new Promise((resolve) => setTimeout(resolve, 20))
      pasted()
      await typed
      expect(traced()).toEqual([expect.stringMatching(new RegExp(`^\\[typing\\] lane conn=phone-1 stream=${STREAM_A.slice(0, 8)} seq=1 waited (1\\d|[2-9]\\d|\\d{3,})ms$`))])
    } finally {
      ;(env as { TYPING_TRACE: boolean }).TYPING_TRACE = was
      await socket.stop()
    }
  })
})

describe('a stream\'s acknowledgements and heartbeats', () => {
  it('are handled while the connection waits on a request', async () => {
    // An ack stuck behind a slow request let unacknowledged output reach the pause mark: the screen stopped.
    const { socket, seen, hold, frame } = streamsOn()
    const keyframeDone = hold(`terminal_resize:${STREAM_A}`)
    void frame('terminal_resize', { streamId: STREAM_A, resizeSeq: 1, cols: 42, rows: 24 })
    await settle()
    void frame('terminal_ack', { streamId: STREAM_A, lastSeq: 3 })
    void frame('terminal_alive', { streamId: STREAM_A })
    await settle()
    expect(seen).toEqual([`terminal_resize:${STREAM_A}`, `terminal_ack:${STREAM_A}`, `terminal_alive:${STREAM_A}`])
    keyframeDone()
    await socket.stop()
  })

  it('wait at the gate like everything else while the daemon is starting', async () => {
    const { socket, seen, frame } = streamsOn()
    socket.holdRequests()
    void frame('terminal_ack', { streamId: STREAM_A, lastSeq: 3 })
    await settle()
    expect(seen).toEqual([])
    socket.openRequests()
    await vi.waitFor(() => expect(seen).toEqual([`terminal_ack:${STREAM_A}`]))
    await socket.stop()
  })
})

describe('an upload\'s begin and cancel', () => {
  it('stay in line with the chunks already waiting in their stream', async () => {
    // A cancel and a new begin let past the old upload's chunks took those chunks into the new upload.
    const { socket, seen, hold, frame, binary } = streamsOn()
    const chunkDone = hold(`imagePaste:${STREAM_A}:0`)
    void binary(input(STREAM_A, 0, TerminalBinaryKind.imagePaste))
    void binary(input(STREAM_A, 1, TerminalBinaryKind.imagePaste))
    void frame('terminal_chunked_upload_cancel', { streamId: STREAM_A })
    void frame('terminal_chunked_upload_begin', { streamId: STREAM_A, requestId: 'u-2' })
    await settle()
    expect(seen).toEqual([`imagePaste:${STREAM_A}:0`])
    chunkDone()
    await vi.waitFor(() => expect(seen).toEqual([
      `imagePaste:${STREAM_A}:0`,
      `imagePaste:${STREAM_A}:1`,
      `terminal_chunked_upload_cancel:${STREAM_A}`,
      `terminal_chunked_upload_begin:${STREAM_A}`,
    ]))
    await socket.stop()
  })

  it('from a window on this computer keep the window\'s own line, which its bytes never waited in', async () => {
    const { socket, seen } = streamsOn()
    socket.registerLocalClient('local:window', { sendFrame: () => true, sendBinary: () => true })
    socket.handleLocalFrame('local:window', { type: 'terminal_chunked_upload_begin', payload: { streamId: STREAM_A, requestId: 'u-1' } })
    await vi.waitFor(() => expect(seen).toEqual([`terminal_chunked_upload_begin:${STREAM_A}`]))
    await socket.unregisterLocalClient('local:window')
    await socket.stop()
  })
})

/**
 * A request keeps who sent it. A frame waits in its connection's line behind the ones before it, and its connection can
 * end, be given a new session or lose its pairing meanwhile. What it may do is decided by who sent it, as that was when
 * it came: never by who is on the connection at its turn, and never as the owner because nobody is.
 */
const sockets: BackendSocket[] = []
afterEach(async () => { for (const socket of sockets.splice(0)) await socket.stop() })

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
    // One that asks for no answer is given none.
    await on.socket.fromGateway.frame('nobody', { type: 'message', payload: { agentId: OWNERS, content: 'x' } }, 'relay', role)
    expect(on.ran).toEqual([])
    expect(on.browser.open).not.toHaveBeenCalled()
  })
})

describe('the client that asked', () => {
  const ASKER: RemoteClient = { role: 'web', label: null, identity: 'asker-key', direct: false, accountOwner: true }
  const OTHER: RemoteClient = { role: 'web', label: null, identity: 'other-key', direct: false, guest: GUEST.sharedWith }
  const others: Array<[string, RemoteClient]> = [
    ['client A', OTHER], ['client B', { ...ASKER, role: 'device' }], ['client C', { ...ASKER, accountOwner: false, guest: GUEST.sharedWith }],
  ]
  /** An app on `c1`, its answers and what became of its terminals. */
  function asker() {
    const on = line()
    const answers: string[] = []
    vi.spyOn(on.socket.gateway!, 'reply').mockImplementation((_connId, type) => { answers.push(type) })
    const closed = vi.fn(async () => {})
    const opened = vi.fn(async () => true)
    on.socket.setTerminalStreamManager({ handleFrame: opened, handleBinary: vi.fn(async () => {}), closeConnection: closed,
      closeConnectionsWhere: vi.fn(async () => {}), stop: vi.fn(async () => {}) } as unknown as TerminalStreamManager)
    const { fromGateway } = on.socket
    fromGateway.client('c1', ASKER)
    const asked = (type: string) => fromGateway.frame('c1', { type, payload: { requestId: type, agentId: OWNERS } }, 'relay', 'web')
    /** As the gateway tells of a new hello: the last session has gone, then the next is there. */
    const becomes = (client: RemoteClient) => { fromGateway.client('c1', null); fromGateway.client('c1', client) }
    return { ...on, answers, closed, opened, asked, becomes }
  }

  it.each(others)('a late answer is dropped: %s', async (_whose, client) => {
    const on = asker()
    const asked = on.asked('agents_list')
    on.becomes(client)
    on.release()
    await asked
    expect(on.ran).toEqual(['agents_list:owner'])
    expect(on.answers).toEqual([])
  })

  it('the same app\'s new session gets it', async () => {
    const on = asker()
    const asked = on.asked('agents_list')
    on.becomes({ ...ASKER, label: 'Phone' })
    on.release()
    await asked
    expect(on.answers).toEqual(['agents_list'])
    expect(on.closed).not.toHaveBeenCalled()
  })

  it.each(others)('its terminals close: %s', async (_whose, client) => {
    const on = asker()
    on.socket.fromGateway.client('c1', null)
    expect(on.closed).not.toHaveBeenCalled()
    on.socket.fromGateway.client('c1', client)
    expect(on.closed).toHaveBeenCalledExactlyOnceWith('c1', expect.any(String), false)
  })

  const leaves: Array<[string, (on: ReturnType<typeof asker>) => unknown]> = [
    ['another client', (on) => on.becomes(OTHER)],
    ['disconnected', (on) => on.socket.fromGateway.disconnected('c1')],
    ['the link down', (on) => { on.socket.fromGateway.client('c1', null); on.socket.fromGateway.linkDown() }],
  ]
  it.each(leaves)('a terminal asked for in line is not opened once it has gone: %s', async (_how, leave) => {
    const on = asker()
    const asked = [on.asked('agents_list'), on.asked('terminal_open')]
    await leave(on)
    on.release()
    await Promise.all(asked)
    expect(on.opened).not.toHaveBeenCalled()
  })

  it('a window here that has gone opens nothing, and one still here does', async () => {
    const on = asker()
    for (const id of ['local:gone', 'local:here']) {
      on.socket.registerLocalClient(id, { sendFrame: () => true, sendBinary: () => true })
      // The first request of all is the one held: this window's terminal waits behind it.
      if (id === 'local:gone') on.socket.handleLocalFrame(id, { type: 'agents_list', payload: { requestId: 'r0' } })
      on.socket.handleLocalFrame(id, { type: 'terminal_open', payload: { requestId: 'r1', agentId: OWNERS } })
    }
    await vi.waitFor(() => expect(on.opened).toHaveBeenCalledTimes(1))
    const line = on.socket.unregisterLocalClient('local:gone')
    on.release()
    await line
    await vi.waitFor(() => expect(on.ran).toEqual(['agents_list:owner']))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(on.opened).toHaveBeenCalledExactlyOnceWith('local:here', 'terminal_open', expect.anything())
  })

  it('the same app\'s new session gets its terminal', async () => {
    const on = asker()
    const asked = [on.asked('agents_list'), on.asked('terminal_open')]
    on.becomes({ ...ASKER })
    on.release()
    await Promise.all(asked)
    expect(on.opened).toHaveBeenCalledExactlyOnceWith('c1', 'terminal_open', expect.anything())
  })
})
