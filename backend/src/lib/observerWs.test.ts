import { EventEmitter } from 'node:events'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({
  auth: vi.fn(), grant: vi.fn(), up: vi.fn(), changed: vi.fn(), down: vi.fn(), live: vi.fn(),
  upgrade: vi.fn(), link: vi.fn(), profile: vi.fn(), info: vi.fn(),
}))
vi.mock('../utils/logger.js', () => ({ logger: { info: m.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./ssoAuth.js', () => ({ authenticateAccessToken: m.auth }))
vi.mock('./prisma.js', () => ({ prisma: { user: { findUnique: m.profile } } }))
vi.mock('../routes/harnessLinks.js', () => ({ recipientLink: m.link }))
vi.mock('../routes/harnessShares.js', () => ({ recipientShare: m.grant }))
vi.mock('./bus.js', () => ({ publishDown: m.down, subscribeUp: m.up, subscribeShareChanged: m.changed }))
vi.mock('./hub.js', () => ({ trackSocketLiveness: m.live }))
vi.mock('./wsServer.js', () => ({ WS_LIMITS: { web: 1 }, createWss: () => ({ handleUpgrade: m.upgrade }) }))
import { attachObserver, handleObserverUpgrade } from './observerWs.js'
import { droppedFrames } from './wsFrame.test-support.js'
const user = { sub: 'ken', email: ' Ken@Example.com ', autonomousEnv: 'prod' as const, role: 'user' }
// As recipientShare and recipientLink return them: an invitation ends; a link does not.
const share = { id: '11111111-1111-4111-8111-111111111111', machineId: 'm', agentId: 'a', ownerId: 'owner', expiresAt: new Date(Date.UTC(2099, 0)) }
const link = { id: share.id, machineId: 'm', agentId: 'a', ownerId: 'owner', visibility: 'public' }
class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn()
  close = vi.fn((_code?: number, _reason?: string) => { this.readyState = 3; this.emit('close') })
  terminate = vi.fn(() => this.close())
  message(type: string, payload: unknown = {}) { this.emit('message', Buffer.from(JSON.stringify({ type, payload })), false) }
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
describe('isolated observer WebSocket boundary', () => {
  let ws: Socket, upward: (message: any) => void, changed: () => void, disposeUp: ReturnType<typeof vi.fn<() => void>>, disposeShare: ReturnType<typeof vi.fn<() => void>>, disposeLive: ReturnType<typeof vi.fn<() => void>>
  beforeEach(() => {
    vi.useFakeTimers(); vi.resetAllMocks(); ws = new Socket()
    disposeUp = vi.fn(); disposeShare = vi.fn(); disposeLive = vi.fn()
    m.auth.mockResolvedValue(user); m.grant.mockResolvedValue(share); m.link.mockResolvedValue(link); m.profile.mockResolvedValue({ name: 'Ken' })
    m.down.mockResolvedValue(1); m.live.mockReturnValue(disposeLive)
    m.up.mockImplementation(async (_id, callback) => { upward = callback; return disposeUp })
    m.changed.mockImplementation(async (_id, callback) => { changed = callback; return disposeShare })
    m.upgrade.mockImplementation((_req, _socket, _head, done) => done(ws))
  })
  afterEach(() => { ws.close(); vi.useRealTimers() })
  const attach = () => attachObserver(ws as never, user, share as never)
  const hello = () => ws.message('observer_hello', { ephemeral: Buffer.alloc(32, 1).toString('base64') })
  // WebSocket roadmap Phase 0: which client watched, how its socket ended and after how long. Never the share or link
  // id, which for a link is the address that opens it.
  it('logs the client it declared, and how and when its socket closed, without the share id', async () => {
    const socket = { destroyed: false, destroy: vi.fn() }
    handleObserverUpgrade({ url: `/api/observer-ws?share=${share.id}&client=relay&v=0.9.1`, headers: { 'sec-websocket-protocol': 'tok' } } as never,
      socket as never, Buffer.alloc(0))
    await flush()
    vi.advanceTimersByTime(700)
    ws.emit('close', 1012, Buffer.from('Owner is offline'))
    const lines = m.info.mock.calls.filter(c => c[0] === 'observer disconnected').map(c => c[1])
    expect(lines).toEqual([expect.objectContaining({ endpoint: 'observer', client: 'relay', version: '0.9.1', userId: 'ken', machineId: 'm',
      code: 1012, reason: 'Owner is offline', aliveMs: 700 })])
    expect(JSON.stringify(m.info.mock.calls)).not.toContain(share.id)
  })

  it('admits anonymous public links, passes only authenticated comment identity and rechecks link access', async () => {
    const socket = { destroyed: false, destroy: vi.fn() }
    const req = (token?: string) => ({ url: `/api/observer-ws?link=${share.id}`, headers: token ? { 'sec-websocket-protocol': token } : {} })
    handleObserverUpgrade(req() as never, socket as never, Buffer.alloc(0)); await flush()
    expect(m.auth).not.toHaveBeenCalled()
    expect(m.link).toHaveBeenCalledWith(share.id, null, 'prod')
    hello(); await flush()
    expect(m.down.mock.calls[0][1].frame.payload).toEqual({ linkId: share.id, email: '', ephemeral: Buffer.alloc(32, 1).toString('base64') })
    m.link.mockResolvedValueOnce(null); changed(); await flush()
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
    ws = new Socket(); m.auth.mockResolvedValue({ ...user, sub: 'owner' }); m.profile.mockResolvedValue(null)
    handleObserverUpgrade(req('owner-token') as never, socket as never, Buffer.alloc(0)); await flush(); hello(); await flush()
    expect(m.down.mock.calls.at(-1)?.[1].frame.payload).toMatchObject({ linkId: share.id,
      authorId: 'owner', authorName: 'Ken', owner: true })
    ws.close(); ws = new Socket(); m.link.mockResolvedValueOnce(null)
    handleObserverUpgrade(req() as never, socket as never, Buffer.alloc(0)); await flush()
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
    handleObserverUpgrade({ url: '/api/observer-ws?link', headers: {} } as never, socket as never, Buffer.alloc(0)); await flush()
    expect(socket.destroy).toHaveBeenCalled()
  })
  it('does not admit a connection that closed while resolving the commenter name', async () => {
    let release!: (profile: unknown) => void
    m.profile.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = attach(); await flush(); ws.close(); release({ name: 'Ken' }); await pending
    expect(ws.send).not.toHaveBeenCalled()
  })
  it('routes only invitation-scoped traffic and only targeted observer output', async () => {
    await attach()
    expect(JSON.parse(ws.send.mock.calls[0][0] as string)).toEqual({ type: 'observer_connected' })
    hello(); await flush()
    expect(m.down).toHaveBeenCalledWith('m', { connId: expect.stringMatching(/^observer:/), frame: {
      type: 'observer_open', payload: { shareId: share.id, email: 'ken@example.com', authorId: 'ken', authorName: 'Ken', owner: false, ephemeral: Buffer.alloc(32, 1).toString('base64') },
    } })
    const connId = m.down.mock.calls[0][1].connId
    for (const type of ['agents', 'message', 'e2e_welcome', 'terminal_ready']) upward({ targetConnId: connId, frame: { type } })
    upward({ targetConnId: 'someone-else', frame: { type: 'observer_frame' } })
    expect(ws.send).toHaveBeenCalledTimes(1)
    for (const type of ['observer_welcome', 'observer_frame', 'observer_closed']) upward({ targetConnId: connId, frame: { type } })
    expect(ws.send).toHaveBeenCalledTimes(4)
    ws.message('observer_frame', { __e2e: { encrypted: true } }); await flush()
    expect(m.down.mock.calls[1][1]).toEqual({ connId, frame: { type: 'observer_frame', payload: { __e2e: { encrypted: true } } } })
    ws.close(); ws.emit('close')
    expect(disposeLive).toHaveBeenCalledTimes(1); expect(disposeUp).toHaveBeenCalledTimes(1); expect(disposeShare).toHaveBeenCalledTimes(1)
    upward({ targetConnId: connId, frame: { type: 'observer_frame' } })
    expect(ws.send).toHaveBeenCalledTimes(4)
    expect(m.down.mock.calls.at(-1)?.[1].frame.type).toBe('observer_close')
  })
  it('revocation notifications and periodic checks close active viewers', async () => {
    await attach(); m.grant.mockResolvedValue(null); changed(); await flush()
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
    ws = new Socket(); m.grant.mockResolvedValue(share); await attach()
    const checks = m.grant.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(m.grant.mock.calls.length).toBe(checks + 1)
    m.grant.mockResolvedValue(null); await vi.advanceTimersByTimeAsync(59_999)
    expect(ws.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
  })
  it('closes at the invitation’s expiry, read again from each check', async () => {
    let expiresAt = new Date(Date.now() + 10_000)
    m.grant.mockImplementation(async () => Date.now() < expiresAt.getTime() ? { ...share, expiresAt } : null)
    await attach()
    // Renewed before it ended: the check at the old expiry keeps the socket and waits for the new one.
    expiresAt = new Date(Date.now() + 20_000)
    await vi.advanceTimersByTimeAsync(10_000); expect(ws.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
    // A closed socket keeps no expiry timer.
    ws = new Socket(); expiresAt = new Date(Date.now() + 10_000); await attach(); ws.close()
    const checks = m.grant.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(m.grant.mock.calls.length).toBe(checks)
  })
  it('database and owner outages are recoverable; admission rechecks race-safe authority', async () => {
    m.grant.mockResolvedValue(null); await attach()
    expect(ws.send).not.toHaveBeenCalled()
    ws = new Socket(); m.grant.mockResolvedValue(share); await attach()
    upward({ frame: { type: 'node_status', payload: { online: false } } })
    expect(ws.close).toHaveBeenCalledWith(1012, 'Owner is offline')
    ws = new Socket(); m.grant.mockRejectedValue(new Error('db down')); await attach()
    expect(ws.close).toHaveBeenCalledWith(1013, 'Sharing temporarily unavailable')
  })
  it('bounds and validates messages, rejecting control APIs and repeated handshakes', async () => {
    for (const send of [
      () => ws.message('agent_delete'), () => ws.message('observer_frame', { __e2e: {} }),
      () => ws.message('observer_hello', { ephemeral: 'bad' }),
      () => ws.emit('message', Buffer.from('garbage'), false),
      () => ws.emit('message', Buffer.from('{}'), true),
      () => ws.emit('message', Buffer.alloc(65 * 1024), false),
      () => ws.emit('message', [Buffer.alloc(65 * 1024)], false),
    ]) {
      ws = new Socket(); await attach(); send(); await flush()
      expect(ws.close).toHaveBeenCalledWith(1008, expect.any(String))
    }
    ws = new Socket(); await attach(); hello(); await flush(); hello(); await flush()
    expect(ws.close).toHaveBeenCalledWith(1008, expect.any(String))
  })
  it('closes 1008 on a message that parses to something other than a plain object, as on one that does not parse', async () => {
    for (const text of ['null', '1', '"x"', '[]']) {
      ws = new Socket(); await attach()
      const before = await droppedFrames('observer')
      ws.emit('message', Buffer.from(text), false); await flush()
      expect(ws.close.mock.calls).toEqual([[1008, 'Invalid observer message']])
      expect(await droppedFrames('observer')).toBe(before + 1)
    }
    // Each socket's own close is all that went down.
    expect(m.down.mock.calls.map(([, message]) => message.frame.type)).toEqual(Array(4).fill('observer_close'))
  })
  it('bounds rate, resets the window and preserves message order across async publication', async () => {
    await attach(); hello(); await flush()
    await vi.advanceTimersByTimeAsync(1000)
    for (let i = 0; i < 121; i++) { ws.message('observer_frame', { __e2e: {} }); await flush() }
    expect(ws.close).toHaveBeenCalledWith(1008, 'Invalid observer message')
    ws = new Socket(); await attach();
    let release!: () => void
    m.down.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(1) }))
    hello(); await flush(); ws.message('observer_frame', { __e2e: {} }); await flush()
    const before = m.down.mock.calls.length; release(); await flush()
    expect(m.down.mock.calls.length).toBe(before + 1)
  })
  it('handles publication errors and subscriptions completing after a disconnect', async () => {
    await attach(); m.down.mockRejectedValueOnce(new Error('relay down')); hello(); await flush()
    expect(ws.close).toHaveBeenCalledWith(1013, 'Owner unavailable')
    ws = new Socket(); await attach(); hello(); await flush()
    m.down.mockRejectedValueOnce(new Error('relay down')); ws.message('observer_frame', { __e2e: {} }); await flush()
    expect(ws.close).toHaveBeenCalledWith(1013, 'Owner unavailable')
    ws = new Socket()
    let release!: (value: () => void) => void
    m.changed.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const attaching = attach(); ws.close(); release(() => disposeShare()); await attaching
    expect(disposeShare).toHaveBeenCalled(); expect(ws.send).not.toHaveBeenCalled()
  })
  it('authenticates upgrades before admission and rejects absent/invalid grants', async () => {
    const socket = { destroyed: false, destroy: vi.fn() }
    const req = (url: string, token = 'fixture') => ({ url, headers: { 'sec-websocket-protocol': token } })
    for (const request of [req('/api/observer-ws?share=bad'), req(`/api/observer-ws?share=${share.id}`, '')]) {
      handleObserverUpgrade(request as never, socket as never, Buffer.alloc(0)); await flush()
    }
    expect(socket.destroy).toHaveBeenCalledTimes(2); expect(m.auth).not.toHaveBeenCalled()
    handleObserverUpgrade(req(`/api/observer-ws?share=${share.id}&autonomousEnv=prod`) as never, socket as never, Buffer.alloc(0)); await flush()
    expect(m.auth).toHaveBeenCalledWith('fixture', 'prod'); expect(m.upgrade).toHaveBeenCalledTimes(1)
    ws.close(); ws = new Socket(); m.grant.mockResolvedValueOnce(null)
    handleObserverUpgrade(req(`/api/observer-ws?share=${share.id}`) as never, socket as never, Buffer.alloc(0)); await flush()
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String))
    m.auth.mockRejectedValueOnce(new Error('invalid'))
    handleObserverUpgrade(req(`/api/observer-ws?share=${share.id}`) as never, socket as never, Buffer.alloc(0)); await flush()
    expect(socket.destroy).toHaveBeenCalledTimes(3)
    socket.destroyed = true
    handleObserverUpgrade(req(`/api/observer-ws?share=${share.id}`) as never, socket as never, Buffer.alloc(0)); await flush()
    expect(m.upgrade).toHaveBeenCalledTimes(2)
  })
  it('cleans up upgrade failures, synchronous relay faults, closed inboxes and excessive queued messages', async () => {
    const socket = { destroyed: false, destroy: vi.fn() }
    handleObserverUpgrade({ headers: { 'sec-websocket-protocol': 'fixture' } } as never, socket as never, Buffer.alloc(0))
    await flush(); expect(socket.destroy).toHaveBeenCalledTimes(1)
    const req = { url: `/api/observer-ws?share=${share.id}`, headers: { 'sec-websocket-protocol': 'fixture' } }
    m.changed.mockRejectedValueOnce(new Error('subscription down'))
    handleObserverUpgrade(req as never, socket as never, Buffer.alloc(0)); await flush()
    expect(ws.close).toHaveBeenCalledWith(1013, 'Sharing temporarily unavailable')
    socket.destroyed = true; m.auth.mockRejectedValueOnce(new Error('auth down'))
    handleObserverUpgrade(req as never, socket as never, Buffer.alloc(0)); await flush()
    expect(socket.destroy).toHaveBeenCalledTimes(1)
    ws = new Socket(); await attach()
    m.down.mockImplementationOnce(() => { throw new Error('relay not initialized') })
    hello(); await flush()
    expect(ws.close).toHaveBeenCalledWith(1013, 'Sharing temporarily unavailable')
    ws = new Socket(); await attach()
    let release!: () => void
    m.down.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(1) }))
    hello(); await flush()
    m.down.mockRejectedValueOnce(new Error('cleanup relay down'))
    for (let i = 0; i < 257; i++) ws.message('observer_frame', { __e2e: {} })
    expect(ws.close).toHaveBeenCalledWith(1008, 'Too many observer messages')
    release(); await flush(); await vi.advanceTimersByTimeAsync(1)
  })

  // Share with write (#5035): input is its own sealed frame, passed only while the share's newest answer is an email
  // invitation that says write. Refused input is dropped, not closed: the guest keeps watching.
  const input = () => ws.message('observer_input', { __e2e: { encrypted: true } })
  const passed = (type: string) => m.down.mock.calls.filter(call => call[1].frame.type === type).length
  const writeShare = { ...share, permission: 'write' }, readShare = { ...share, permission: null }
  it('passes observer_input down for a live write share', async () => {
    m.grant.mockResolvedValue(writeShare)
    await attach(); hello(); await flush(); input(); await flush()
    expect(m.down).toHaveBeenLastCalledWith('m', { connId: m.down.mock.calls[0][1].connId,
      frame: { type: 'observer_input', payload: { __e2e: { encrypted: true } } } })
    expect(ws.close).not.toHaveBeenCalled()
  })
  it('drops observer_input for a read share and keeps the socket', async () => {
    m.grant.mockResolvedValue(readShare)
    await attach(); hello(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(0); expect(ws.close).not.toHaveBeenCalled()
    ws.message('observer_frame', { __e2e: { encrypted: true } }); await flush()
    expect(passed('observer_frame')).toBe(1)
  })
  it('never passes observer_input for a link, whatever its record says', async () => {
    m.link.mockResolvedValue({ ...link, permission: 'write' })
    await attachObserver(ws as never, user, link as never, 'prod'); hello(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(0); expect(ws.close).not.toHaveBeenCalled()
    ws.message('observer_frame', { __e2e: { encrypted: true } }); await flush()
    expect(passed('observer_frame')).toBe(1)
  })
  it('stops observer_input at once when the share changes to read, and lets it through again on write', async () => {
    m.grant.mockResolvedValue(writeShare)
    await attach(); hello(); await flush()
    m.grant.mockResolvedValue(readShare); changed(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(0); expect(ws.close).not.toHaveBeenCalled()
    m.grant.mockResolvedValue(writeShare); changed(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(1)
  })
  it('keeps observer_input stopped when an older write answer lands after the switch to read', async () => {
    m.grant.mockResolvedValue(writeShare)
    await attach(); hello(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(1)
    let late!: (answer: unknown) => void
    m.grant.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    await vi.advanceTimersByTimeAsync(60_000)
    m.grant.mockResolvedValue(readShare); changed(); await flush()
    late(writeShare); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(1); expect(ws.close).not.toHaveBeenCalled()
  })
  it('counts observer_input in the bounds', async () => {
    m.grant.mockResolvedValue(writeShare)
    await attach(); hello(); await flush(); await vi.advanceTimersByTimeAsync(1000)
    for (let i = 0; i < 120; i++) { if (i % 2) input(); else ws.message('observer_frame', { __e2e: {} }); await flush() }
    expect(ws.close).not.toHaveBeenCalled(); expect(passed('observer_input')).toBe(60)
    input(); await flush()
    expect(ws.close).toHaveBeenCalledWith(1008, 'Invalid observer message')
    for (const [send, reason] of [
      [() => ws.message('observer_input', { __e2e: { sealed: 'x'.repeat(64 * 1024) } }), 'Invalid observer message'],
      [() => ws.message('observer_input', { bytes: 'aGk=' }), 'Observer connections are view only'],
    ] as const) {
      ws = new Socket(); await attach(); hello(); await flush(); send(); await flush()
      expect(ws.close).toHaveBeenCalledWith(1008, reason)
    }
    ws = new Socket(); await attach(); input(); await flush()
    expect(ws.close).toHaveBeenCalledWith(1008, 'Observer connections are view only')
  })
  // Input the server drops never reaches the owner, which would have answered it: the guest is told, in a frame that
  // carries nothing, once each time the share stops letting it type.
  it('tells a guest once that its input is refused, and once again after each switch back from write', async () => {
    const refusals = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string)).filter(f => f.type !== 'observer_connected')
    m.grant.mockResolvedValue(readShare)
    await attach(); hello(); await flush()
    input(); input(); input(); await flush()
    expect(refusals()).toEqual([{ type: 'observer_input_refused' }])
    // The same answer read again tells nothing new.
    changed(); await flush(); input(); await flush()
    expect(refusals()).toHaveLength(1)
    m.grant.mockResolvedValue(writeShare); changed(); await flush(); input(); await flush()
    expect(passed('observer_input')).toBe(1); expect(refusals()).toHaveLength(1)
    m.grant.mockResolvedValue(readShare); changed(); await flush(); input(); input(); await flush()
    expect(refusals()).toEqual([{ type: 'observer_input_refused' }, { type: 'observer_input_refused' }])
    expect(passed('observer_input')).toBe(1); expect(ws.close).not.toHaveBeenCalled()
  })
  // The ws library keeps emitting what the guest sends while its close handshake waits on the guest, up to 30 s: a
  // guest that withholds its reply kept passing input after the server ended its share.
  it.each([
    [4403, async () => { m.grant.mockResolvedValue(null); changed(); await flush() }],
    [1013, async () => { m.grant.mockRejectedValue(new Error('db down')); changed(); await flush() }],
    [1008, async () => { ws.emit('message', Buffer.from('garbage'), false); await flush() }],
  ] as const)('passes nothing a guest sends once the server closed it with %i', async (code, end) => {
    ws.close = vi.fn(() => { ws.readyState = 2 })
    m.grant.mockResolvedValue(writeShare)
    await attach(); hello(); await flush()
    await end()
    expect(ws.close).toHaveBeenCalledWith(code, expect.any(String))
    input(); ws.message('observer_frame', { __e2e: { encrypted: true } }); await flush()
    expect(passed('observer_input')).toBe(0); expect(passed('observer_frame')).toBe(0)
    ws.emit('close')
  })
})
