import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { b64e, newEphemeral, newIdentity } from '../lib/e2ee/core.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { TerminalBackendCoordinator } from '../lib/terminalBackendCoordinator.js'
import type { TerminalStreamSink } from '../lib/terminalTypes.js'
import { decodeTerminalLocal, encodeTerminalLocal, TerminalBinaryKind } from '../lib/terminalBinary.js'
import { HarnessGrantStore } from './grants.js'
import { HarnessCollaborationStore } from './collaboration.js'
import { ControlHistoryStore, type ControlEnd } from './controlHistory.js'
import { GuestStreams } from './guestStreams.js'
import { INPUT_PIECE_BYTES } from './input.js'
import { HarnessShareOwner, type ShareOwnerDeps } from './owner.js'
import { CHAT_EVENTS, CHAT_PAGE, CHAT_READ, CHAT_SEND, CHAT_SEND_RESULT } from './protocol.js'
import { recipientHandshake, type ObserverCipher } from './crypto.js'
import type { ToolLinkHandlers } from './toolLink.js'
import type { Roster } from '../messages/roster.js'

/** A backend's own words, long and odd, as a refusal may carry them: never saved, shown or logged (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
const REFUSED = 'This invitation could not be shared. Remove it or add the email again to retry.'

describe('owner authority and read-only observation', () => {
  let root: string, store: HarnessGrantStore, owner: HarnessShareOwner
  const identity = newIdentity()
  let frames: Array<{ id: string; type: string; payload: any }>
  let agents: Map<string, RegisteredSession>
  let publish: Mock<ShareOwnerDeps['publish']>, send: Mock<ShareOwnerDeps['send']>, watchViewer: Mock<NonNullable<ShareOwnerDeps['watchViewer']>>
  let opened: Array<{ sink: TerminalStreamSink; handle: any }>
  let machineId: string
  let rosters: Mock<NonNullable<ShareOwnerDeps['rosters']>>
  let deps: ShareOwnerDeps
  beforeEach(() => {
    vi.useFakeTimers()
    root = mkdtempSync(join(tmpdir(), 'share-owner-test-'))
    store = new HarnessGrantStore(join(root, 'grants.json'))
    frames = []; opened = []; machineId = 'machine'
    agents = new Map([['agent', { agentId: 'agent', sessionId: 's', engine: 'codex',
      active: true, projectPath: '/tmp/project', runtimes: [{ backend: 'tmux', paneId: '%1' }],
      primaryRuntimeKey: 'tmux:default:%1' } as unknown as RegisteredSession]])
    publish = vi.fn(async () => ({ status: 200, body: {} }))
    rosters = vi.fn(async () => ({ accountId: 'bob', rosters: [] as Roster[], consent: new Set<string>() }))
    send = vi.fn((id, type, payload) => { frames.push({ id, type, payload }); return true })
    watchViewer = vi.fn((_id, callback) => { callback({ state: 'live', data: 'jpeg' }); return vi.fn() })
    deps = { machineId: () => machineId, identity, grants: store, rosters,
      resolveAgent: id => agents.get(id), send, publish, watchViewer,
      terminals: { openStream: async (_agent: RegisteredSession, _size: unknown, sink: TerminalStreamSink, readOnly: boolean) => {
        expect(readOnly).toBe(true)
        const handle = { runtime: { backend: 'tmux', paneId: '%1' },
          snapshot: vi.fn(async () => ({ state: 'succeeded', value: { bytes: Buffer.from('hello'), cols: 120, rows: 40 } })),
          beginSnapshot: vi.fn(), endSnapshot: vi.fn(), close: vi.fn(async () => {}),
          writeRaw: vi.fn(), pasteRaw: vi.fn(), resize: vi.fn(), scroll: vi.fn(),
          pauseOutput: vi.fn(async () => ({ state: 'succeeded' })), resumeOutput: vi.fn(async () => ({ state: 'succeeded' })) }
        opened.push({ sink, handle })
        return { state: 'succeeded', value: handle }
      } } as unknown as TerminalBackendCoordinator,
    }
    owner = new HarnessShareOwner(deps)
  })
  afterEach(async () => { await owner.stop(); vi.useRealTimers(); rmSync(root, { recursive: true, force: true }) })
  async function invite(emails = ['ken@example.com']) {
    return owner.manage('harness_share_invite', { agentId: 'agent', emails })
  }
  /** The first invitation's error as the owner's list shows it. */
  async function listedError() {
    return ((await owner.manage('harness_share_list', { agentId: 'agent' })).shares as Array<{ error: string | null }>)[0].error
  }
  async function connect(email = 'ken@example.com', id = 'observer:ken', extra: Record<string, unknown> = {}) {
    const grant = store.list('machine', 'agent').find(g => g.recipientEmail === email)!
    return { ...await handshake(id, grant.id, { shareId: grant.id, email, ...extra }), grant }
  }
  /** An observer opened as the relay opens one (`open`), its welcome checked for the invitation or link `shareId`. */
  async function handshake(id: string, shareId: string, open: Record<string, unknown>) {
    const ephemeral = newEphemeral()
    await owner.receive(id, 'observer_open', { ...open, ephemeral: b64e(ephemeral.pub) })
    const welcome = frames.findLast(f => f.id === id && f.type === 'observer_welcome')!
    return { id, cipher: recipientHandshake(ephemeral, 'machine', shareId, b64e(identity.pub), welcome.payload) }
  }
  async function request(client: { id: string; cipher: ObserverCipher }, type: string, payload: Record<string, unknown> = {}) {
    await owner.receive(client.id, 'observer_frame', client.cipher.seal({ type, payload }) as any)
  }
  function read(client: { id: string; cipher: ObserverCipher }) {
    const list = frames.filter(f => f.id === client.id && f.type === 'observer_frame')
    frames = frames.filter(f => f.id !== client.id || f.type !== 'observer_frame')
    return list.map(f => client.cipher.open(f.payload) as any)
  }
  it('validates management, normalizes duplicate emails and preserves invitation IDs on renewal', async () => {
    expect(await owner.manage('harness_share_list', {})).toMatchObject({ error: 'HARNESS_NOT_FOUND' })
    expect(await owner.manage('wrong', { agentId: 'agent' })).toMatchObject({ error: 'UNSUPPORTED' })
    expect(await invite(['bad'])).toMatchObject({ error: 'INVALID_INVITATION' })
    const result = await invite([' Ken@Example.com ', 'ken@example.com', 'diego@example.com'])
    expect(result.shares).toHaveLength(2)
    expect(publish).toHaveBeenCalledTimes(2)
    const first = store.all()[0]
    expect(first.pending).toBe(false)
    expect(first.recipientEmail).toBe('ken@example.com')
    await invite()
    expect(store.all().find(g => g.recipientEmail === first.recipientEmail)?.id).toBe(first.id)
    expect(await owner.manage('harness_share_remove', { agentId: 'agent', id: 'missing' })).toMatchObject({ error: 'INVITATION_NOT_FOUND' })
  })
  it('gives two observers independent streams and only read capabilities, with no control or resizing', async () => {
    await invite(['ken@example.com', 'diego@example.com'])
    const ken = await connect(), diego = await connect('diego@example.com', 'observer:diego')
    for (const client of [ken, diego]) {
      await request(client, 'terminal_capabilities', { requestId: 'cap' })
      const capabilities = read(client)[0].payload
      expect(capabilities.engines.every((e: any) => !e.input && !e.resize && !e.mouse && !e.paste)).toBe(true)
      await request(client, 'terminal_open', { requestId: 'open', protocolVersion: 3, agentId: 'agent', cols: 200, rows: 100 })
      const received = read(client)
      expect(received[0]).toMatchObject({ type: 'terminal_ready', payload: { readOnly: true } })
      const keyframe = decodeTerminalLocal(Buffer.from(received[1].payload.bytes, 'base64'))
      expect(keyframe?.kind).toBe(TerminalBinaryKind.keyframe)
      expect(Buffer.from(keyframe!.bytes).toString()).toBe('hello')
    }
    expect(opened).toHaveLength(2)
    opened[0].sink.onData(Buffer.from('live update'))
    await vi.advanceTimersByTimeAsync(8)
    expect(read(ken)).toHaveLength(1)
    expect(read(diego)).toHaveLength(0)
    // A resize or a scroll is input, which comes only inside `observer_input` ('write guests').
    for (const type of ['terminal_input', 'terminal_paste', 'terminal_takeover',
      'send', 'answer', 'read_file', 'list_agents', 'delete_agent', 'harness_share_invite']) {
      await request(ken, type, { agentId: 'agent', requestId: type })
      expect(read(ken)[0]).toMatchObject({ type: 'terminal_error', payload: { code: 'VIEW_ONLY', requestId: type } })
    }
    for (const payload of [{ agentId: 'unshared' }, {}]) {
      await request(ken, 'terminal_open', payload)
      expect(read(ken)[0].payload.code).toBe('VIEW_ONLY')
    }
    for (const { handle } of opened) {
      expect(handle.writeRaw).not.toHaveBeenCalled(); expect(handle.pasteRaw).not.toHaveBeenCalled()
      expect(handle.resize).not.toHaveBeenCalled(); expect(handle.scroll).not.toHaveBeenCalled()
    }
    expect((await owner.manage('harness_share_list', { agentId: 'agent' })).shares).toEqual(
      expect.arrayContaining([expect.objectContaining({ email: 'ken@example.com', watching: 1 })]))
  })
  it('streams viewer pixels once per observer and immediately closes a revoked viewer', async () => {
    await invite()
    const client = await connect()
    await request(client, 'observer_viewer')
    await request(client, 'observer_viewer')
    expect(watchViewer).toHaveBeenCalledTimes(1)
    expect(read(client)[0]).toMatchObject({ type: 'observer_viewer', payload: { data: 'jpeg' } })
    publish.mockRejectedValue(new Error('offline'))
    expect((await owner.manage('harness_share_remove', { agentId: 'agent', id: client.grant.id })).shares).toEqual([])
    expect(watchViewer.mock.results[0].value).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toMatchObject({ type: 'observer_closed', payload: { reason: 'Access removed', retry: false } })
    expect(new HarnessGrantStore(join(root, 'grants.json')).active(client.grant.id, 'ken@example.com', 'machine')).toBeNull()
    watchViewer.mock.calls[0][1]({ data: 'late pixels' })
    expect(read(client)).toEqual([])
    await owner.receive(client.id, 'observer_open', { shareId: client.grant.id, email: 'ken@example.com' })
    expect(frames.at(-1)?.type).toBe('observer_closed')
  })
  it('fails closed for forged, replayed, wrong-email and malformed observer frames', async () => {
    await invite()
    const client = await connect()
    await owner.receive('ordinary-client', 'observer_open', {})
    await owner.receive('observer:unknown', 'observer_frame', {})
    const before = frames.length
    await owner.receive('observer:bad', 'observer_open', { shareId: client.grant.id, email: 'wrong@example.com' })
    await owner.receive('observer:bad', 'observer_open', { shareId: client.grant.id, email: 'ken@example.com', ephemeral: 'bad' })
    expect(frames.slice(before).every(f => f.type === 'observer_closed')).toBe(true)
    const packet = client.cipher.seal({ type: 'terminal_capabilities', payload: {} })
    await owner.receive(client.id, 'observer_frame', packet as any)
    await owner.receive(client.id, 'observer_frame', packet as any)
    expect(frames.at(-1)?.payload.reason).toBe('Invalid observer message')
    for (const value of [{}, { type: 4, payload: {} }, { type: 'terminal_open' }]) {
      const c = await connect('ken@example.com', `observer:${JSON.stringify(value)}`)
      await owner.receive(c.id, 'observer_frame', c.cipher.seal(value) as any)
      expect(frames.at(-1)?.payload.reason).toBe('Invalid observer message')
    }
    const c = await connect('ken@example.com', 'observer:repeated')
    await owner.receive(c.id, 'observer_open', {})
    expect(frames.at(-1)?.payload.reason).toBe('Invalid observer handshake')
    const d = await connect('ken@example.com', 'observer:other-type')
    await owner.receive(d.id, 'shell', {})
    expect(frames.at(-1)?.payload.reason).toBe('Invalid observer message')
  })
  it('closes on expiry, deleted harness, changed machine, and failed transport', async () => {
    await invite()
    const c = await connect()
    agents.clear()
    await request(c, 'observer_viewer')
    expect(frames.at(-1)?.type).toBe('observer_closed')
    agents.set('agent', { agentId: 'agent', engine: 'codex' } as RegisteredSession)
    const d = await connect('ken@example.com', 'observer:expired')
    vi.setSystemTime(Date.now() + 31 * 86400_000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(frames.findLast(f => f.id === d.id)?.type).toBe('observer_closed')
    await invite()
    const e = await connect('ken@example.com', 'observer:machine')
    machineId = 'another-machine'
    await vi.advanceTimersByTimeAsync(1000)
    expect(frames.findLast(f => f.id === e.id)?.type).toBe('observer_closed')
    machineId = 'machine'
    send.mockReturnValue(false)
    const grant = store.all()[0]
    await owner.receive('observer:failed', 'observer_open', { shareId: grant.id, email: grant.recipientEmail, ephemeral: b64e(newEphemeral().pub) })
    expect((await owner.manage('harness_share_list', { agentId: 'agent' })).shares).toEqual([expect.objectContaining({ watching: 0 })])
  })
  it('retains pending changes through outages, reports permanent failures and retries durable revocation', async () => {
    publish.mockResolvedValue({ status: 503, body: {} })
    expect((await invite()).shares).toEqual([expect.objectContaining({ pending: true })])
    publish.mockResolvedValue({ status: 400, body: { error: { code: 'SELF_INVITE', message: 'You already own this harness.' } } })
    await owner.sync()
    const failed = store.all()[0]
    expect(failed.publicationError).toBe('You already own this harness.')
    expect(store.active(failed.id, failed.recipientEmail, 'machine')).toBeNull()
    publish.mockResolvedValue({ status: 400, body: {} })
    await invite()
    expect(store.all()[0].publicationError).toContain('could not be shared')
    publish.mockResolvedValue({ status: 200, body: {} })
    await invite()
    expect(store.all()[0].publicationError).toBeNull()
    publish.mockResolvedValue({ status: 404, body: {} })
    await owner.manage('harness_share_remove', { agentId: 'agent', id: failed.id })
    expect(store.all()[0]).toMatchObject({ revoked: true, pending: false })
  })
  it.each([
    { status: 400, body: { error: { code: 'SELF_INVITE', message: OUTSIDE } }, line: 'You already own this harness.', logged: 'SELF_INVITE' },
    { status: 409, body: { error: { code: 'SHARE_EXISTS', message: OUTSIDE } }, line: 'This harness is already shared with that person.', logged: 'SHARE_EXISTS' },
    { status: 409, body: { message: OUTSIDE }, line: 'This harness is already shared with that person.', logged: 'undefined' },
    { status: 403, body: { error: { code: 'FORBIDDEN', message: OUTSIDE } }, line: 'This machine is not available to share.', logged: 'FORBIDDEN' },
    { status: 422, body: { error: { code: OUTSIDE, message: OUTSIDE } }, line: REFUSED, logged: 'text(2000)' },
    { status: 400, body: { message: OUTSIDE }, line: REFUSED, logged: 'undefined' },
  ])('a refused invitation is saved and shown in a fixed line, never the backend\'s words: $status $logged (#5366)', async ({ status, body, line, logged }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      publish.mockResolvedValue({ status, body })
      const { shares } = await invite()
      expect(store.all()[0].publicationError).toBe(line)
      expect(shares).toEqual([expect.objectContaining({ pending: false, error: line })])
      expect(await listedError()).toBe(line)
      expect(readFileSync(join(root, 'grants.json'), 'utf8')).not.toContain('OUTSIDE-WORDS-5366')
      const lines = log.mock.calls.map(call => call.join(' '))
      expect(lines).toContain(`[sharing] invitation refused · ${status} ${logged}`)
      expect(lines.join('\n')).not.toContain('OUTSIDE-WORDS-5366')
    } finally { log.mockRestore() }
  })
  it('an error saved before is shown only as a known line, and the file is not rewritten (#5366)', async () => {
    publish.mockResolvedValue({ status: 503, body: {} })
    await invite()
    const id = store.all()[0].id
    // As a daemon from before #5366 saved it: the backend's words, as they came.
    store.failed(id, OUTSIDE)
    const file = join(root, 'grants.json')
    const before = readFileSync(file)
    expect(await listedError()).toBe(REFUSED)
    expect(readFileSync(file).equals(before)).toBe(true)
    store.failed(id, 'This machine is not available to share.')
    expect(await listedError()).toBe('This machine is not available to share.')
  })
  it('serializes invitation changes, and a removal during a pending publication cannot be lost', async () => {
    await invite()
    const grant = store.all()[0]
    store.invite(grant)
    let finish!: (value: { status: number; body: {} }) => void
    publish.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const syncing = owner.sync()
    expect(owner.sync()).toBe(syncing)
    const remove = owner.manage('harness_share_remove', { agentId: 'agent', id: grant.id })
    await Promise.resolve()
    expect(store.all()[0].revoked).toBe(true)
    finish({ status: 200, body: {} })
    await remove
    expect(publish.mock.calls.at(-1)?.[0]).toBe('DELETE')
    expect(store.all()[0]).toMatchObject({ revoked: true, pending: false })
  })
  it('marks owner disconnects as recoverable and releases explicit departures', async () => {
    await invite()
    const c = await connect()
    await owner.receive(c.id, 'observer_close', {})
    expect(frames.at(-1)?.payload.retry).toBe(false)
    await connect('ken@example.com', 'observer:again')
    owner.closeAll()
    expect(frames.at(-1)?.payload).toMatchObject({ reason: 'Owner disconnected', retry: true })
    owner.close('observer:already-gone')
  })
  it('keeps valid observers alive, retries on its clock and recovers from a local persistence error', async () => {
    await invite(['ken@example.com', 'diego@example.com'])
    const ken = await connect(); await connect('diego@example.com', 'observer:diego')
    await vi.advanceTimersByTimeAsync(30000)
    expect(frames.filter(f => f.type === 'observer_closed')).toHaveLength(0)
    await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
    expect((await owner.manage('harness_share_list', { agentId: 'agent' })).shares).toEqual([expect.objectContaining({ watching: 1 })])
    vi.spyOn(store, 'invite').mockImplementationOnce(() => { throw new Error('Disk full') })
    await expect(invite()).rejects.toThrow('Disk full')
    expect((await owner.manage('harness_share_list', { agentId: 'agent' })).shares).toHaveLength(1)
    const other = store.all().find(g => g.recipientEmail === 'diego@example.com')!
    store.failed(other.id, 'not published')
    expect(store.all().find(g => g.id === ken.grant.id)?.publicationError).toBeNull()
    store.invite(other)
    let finish!: (result: { status: number; body: {} }) => void
    publish.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const sync = owner.sync()
    store.revoke(other.id, 'machine', 'agent'); finish({ status: 403, body: {} }); await sync
    expect(store.all().find(g => g.id === other.id)).toMatchObject({ revoked: true, publicationError: null, pending: true })
  })

  describe('permission', () => {
    const DAY = 86400_000
    const share = (payload: Record<string, unknown>) => owner.manage('harness_share_invite', { agentId: 'agent', ...payload })
    const rows = async () => (await owner.manage('harness_share_list', { agentId: 'agent' })).shares as Array<Record<string, unknown>>
    const row = async (email: string) => (await rows()).find(r => r.email === email)!

    it('keeps a live invitation\'s expiry when days is absent', async () => {
      await share({ emails: ['ken@example.com'], days: 7 })
      const given = (await row('ken@example.com')).expiresAt
      vi.setSystemTime(Date.now() + DAY)
      // The row's switch to Can control is the same invitation given again, with no expiry.
      await share({ emails: ['ken@example.com'], permission: 'write' })
      expect(await row('ken@example.com')).toMatchObject({ expiresAt: given, permission: 'write' })
      await share({ emails: ['diego@example.com'] })
      expect((await row('diego@example.com')).expiresAt).toBe(new Date(Date.now() + 30 * DAY).toISOString())
      vi.setSystemTime(Date.now() + 7 * DAY)
      await share({ emails: ['ken@example.com'] })
      expect(await row('ken@example.com')).toMatchObject({ expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), permission: 'read' })
      await share({ emails: ['ken@example.com'], days: 90 })
      expect((await row('ken@example.com')).expiresAt).toBe(new Date(Date.now() + 90 * DAY).toISOString())
    })

    it('publishes permission only for write', async () => {
      await share({ emails: ['ken@example.com'] })
      await share({ emails: ['diego@example.com'], permission: 'write' })
      const today = { machineId: 'machine', agentId: 'agent', recipientEmail: 'ken@example.com', name: expect.any(String),
        engine: 'codex', ownerPublicKey: b64e(identity.pub), expiresAt: expect.any(String) }
      expect(publish.mock.calls.map(call => call[2])).toStrictEqual([today,
        { ...today, recipientEmail: 'diego@example.com', permission: 'write' }])
    })

    // Taken or refused, the answer was to the read invitation the backend was sent: the switch still has to go out.
    it('publishes again a permission changed during a publication', async () => {
      await share({ emails: ['ken@example.com'] })
      const grant = store.all()[0]
      for (const answer of [{ status: 200, body: {} }, { status: 400, body: {} }]) {
        store.invite({ ...grant, permission: 'read' })
        let finish!: (result: { status: number; body: {} }) => void
        publish.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        const syncing = owner.sync()
        store.invite({ ...grant, permission: 'write' })
        finish(answer)
        await syncing
        expect(store.all()[0]).toMatchObject({ permission: 'write', pending: true, publicationError: null })
        await owner.sync()
        expect(publish).toHaveBeenLastCalledWith('PUT', `/api/harness-shares/${grant.id}`, expect.objectContaining({ permission: 'write' }))
        expect(store.all()[0]).toMatchObject({ pending: false, publicationError: null })
      }
    })

    it('shows a write invite an older backend refused', async () => {
      // An older backend's body is strict: it refuses the key it does not know.
      publish.mockResolvedValue({ status: 400, body: {} })
      expect((await share({ emails: ['ken@example.com'], permission: 'write' })).shares).toEqual([expect.objectContaining({
        permission: 'write', pending: false, error: expect.stringContaining('could not be shared') })])
    })

    it('lists each row\'s permission', async () => {
      await share({ emails: ['ken@example.com'] })
      await share({ emails: ['diego@example.com'], permission: 'write' })
      expect(await rows()).toEqual([expect.objectContaining({ email: 'ken@example.com', permission: 'read' }),
        expect.objectContaining({ email: 'diego@example.com', permission: 'write' })])
    })

    // A Share handed no history store keeps none: no row has one, and a live invitation's is empty.
    it('lists no history without a history store', async () => {
      await share({ emails: ['ken@example.com'], permission: 'write' })
      const [grant] = store.all()
      expect(await owner.manage('harness_share_list', { agentId: 'agent', history: grant.id })).toMatchObject({
        shares: [expect.objectContaining({ hasHistory: false })], history: { id: grant.id, spans: [] } })
    })

    // A Share handed no tool connection has nothing to type over: a Can control guest watches, as a Can view one does.
    it('treats a write invitation as read without a tool connection', async () => {
      await share({ emails: ['ken@example.com'], permission: 'write' })
      const ken = await connect()
      await owner.receive(ken.id, 'observer_input', ken.cipher.seal({ type: 'terminal_resize',
        payload: { requestId: 'resize', streamId: 'stream', cols: 100, rows: 30 } }) as any)
      expect(read(ken)).toEqual([{ type: 'terminal_error', payload: { requestId: 'resize', code: 'VIEW_ONLY' } }])
      await request(ken, 'terminal_open', { requestId: 'watch', protocolVersion: 3, agentId: 'agent', cols: 80, rows: 24, takeover: false })
      expect(read(ken)[0]).toMatchObject({ type: 'terminal_ready', payload: { requestId: 'watch', readOnly: true } })
      expect(opened).toHaveLength(1)
    })

    // A guest's relay sends input only to an owner that says it reads it: an owner from before #5035 closes the guest at
    // its first observer_input.
    it('says in its welcome that it reads input, whatever the invitation', async () => {
      await share({ emails: ['ken@example.com'] })
      await share({ emails: ['diego@example.com'], permission: 'write' })
      await connect(); await connect('diego@example.com', 'observer:diego')
      expect(frames.filter(f => f.type === 'observer_welcome').map(f => f.payload.input)).toEqual([true, true])
    })
  })

  describe('write guests', () => {
    const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222'
    const OPEN = { protocolVersion: 3, agentId: 'agent', cols: 80, rows: 24 }
    type Client = { id: string; cipher: ObserverCipher }
    /** A turn of the agent's transcript: `session_get {limit: 1}` pages one turn at a time, newest first
     *  (lib/transcriptPages.ts), named by its cursor. */
    type Turn = { cursor: string; events: Array<{ type: string; payload: Record<string, unknown> }> }
    /** A tool connection Share opened, as the daemon's side has it. A chat line (chatLinks.ts) is answered here, and
     *  what it carries is kept apart from the write guests' frames. */
    type FakeLink = { daemon: ToolLinkHandlers; send: Mock; sendBinary: Mock; close: Mock; chat: boolean; watching: string[] }
    /** What a chat line carries: a read, a watch, and a guest's message, which the daemon answers nothing. */
    const CHAT_LINE = new Set(['session_get', 'agents_watch', 'message'])
    /** Every tool connection Share opened; `link` is the write guests' own, the last to carry a terminal frame. */
    let links: FakeLink[], link: FakeLink
    /** The daemon's transcript of each session, oldest turn first; the `session_get`s asked of it; and those held
     *  until `release`. */
    let sessions: Record<string, Turn[]>, asked: Array<Record<string, unknown>>, held: Array<() => void> | null
    /** Whether the daemon answers each read with its error. */
    let failing: boolean
    let toolLink: Mock<NonNullable<ShareOwnerDeps['toolLink']>>, measure: Mock<NonNullable<ShareOwnerDeps['measure']>>
    let closeGuest: MockInstance<GuestStreams['closeGuest']>
    let history: ControlHistoryStore
    /** The page the core answers (lib/transcriptPages.ts): the turn before `before`, else the newest. */
    function pageOf(payload: Record<string, unknown>): Record<string, unknown> {
      const turns = sessions[payload.sessionId as string] ?? []
      const before = payload.before as string | undefined
      const end = before === undefined ? turns.length : turns.findIndex(turn => turn.cursor === before)
      if (end < 0) return { events: [], hasMore: false, oldestCursor: null, staleCursor: true }
      if (end === 0) return { events: [], hasMore: false, oldestCursor: before ?? null }
      const newest = turns[end - 1]
      return { events: [...newest.events], hasMore: end > 1, oldestCursor: newest.cursor }
    }
    function answerChat(conn: FakeLink, type: string, { requestId, ...payload }: Record<string, unknown>) {
      const answer = (result: Record<string, unknown>) => conn.daemon.frame(`${type}_result`, { ...result, requestId })
      if (type === 'message') return
      if (type === 'agents_watch') {
        conn.watching = payload.agentIds as string[]
        queueMicrotask(() => answer({ ok: true }))
        return
      }
      asked.push(payload)
      const go = () => answer(failing ? { error: 'ENGINE_UNAVAILABLE' } : pageOf(payload))
      if (held) held.push(go)
      else queueMicrotask(go)
    }
    const release = () => { const waiting = held ?? []; held = null; for (const go of waiting) go() }
    /** The connections write guests' streams went over: chat lines aside. */
    const guestLinks = () => links.filter(l => !l.chat)
    beforeEach(async () => {
      await owner.stop()
      links = []; sessions = { s: [] }; asked = []; held = null; failing = false
      toolLink = vi.fn(async (daemon: ToolLinkHandlers) => {
        const conn: FakeLink = { daemon, close: vi.fn(), chat: false, watching: [],
          send: vi.fn((type: string, payload: Record<string, unknown>) => {
            if (CHAT_LINE.has(type)) { conn.chat = true; answerChat(conn, type, payload); return true }
            link = conn
            frames.push({ id: 'link', type, payload }); return true
          }),
          sendBinary: vi.fn((bytes: Uint8Array) => { link = conn; frames.push({ id: 'link', type: 'binary', payload: bytes }); return true }) }
        links.push(conn)
        return conn
      })
      measure = vi.fn()
      closeGuest = vi.spyOn(GuestStreams.prototype, 'closeGuest')
      history = new ControlHistoryStore(join(root, 'harness-share-control.json'))
      owner = new HarnessShareOwner({ ...deps, toolLink, measure, history,
        collaboration: new HarnessCollaborationStore(join(root, 'collaboration.json')) })
    })
    afterEach(() => { closeGuest.mockRestore() })

    const write = (emails = ['ken@example.com']) =>
      owner.manage('harness_share_invite', { agentId: 'agent', emails, permission: 'write' })
    const input = (client: Client, type: string, payload: Record<string, unknown> = {}) =>
      owner.receive(client.id, 'observer_input', client.cipher.seal({ type, payload }) as any)
    const keys = (streamId: string) => Buffer.from(encodeTerminalLocal({ kind: TerminalBinaryKind.input, streamId, seq: 0,
      bytes: Buffer.from('ls\r'), compressed: false })!)
    /** `bytes` as the guest's relay cuts a frame (relay.ts): pieces of `INPUT_PIECE_BYTES` of the local API's binary
     *  frame, in base64, in order. */
    const piecesOf = (bytes: Buffer) => [...Array(Math.ceil(bytes.length / INPUT_PIECE_BYTES)).keys()].map((piece, _, all) =>
      ({ bytes: bytes.subarray(piece * INPUT_PIECE_BYTES, (piece + 1) * INPUT_PIECE_BYTES).toString('base64'), piece, pieces: all.length }))
    /** A keystroke as the guest's relay seals it: one piece. */
    const keystroke = (client: Client, streamId: string) => input(client, 'binary', piecesOf(keys(streamId))[0])
    const pasteOf = (streamId: string, length: number) => Buffer.from(encodeTerminalLocal({ kind: TerminalBinaryKind.paste,
      streamId, seq: 0, bytes: Buffer.alloc(length, 'p'), compressed: false })!)
    /** The guest takes control, and the daemon gives it `streamId`. */
    async function take(client: Client, streamId = S1) {
      await input(client, 'terminal_open', { ...OPEN, requestId: 'take', takeover: true })
      const [, open] = link.send.mock.calls.findLast(([type]) => type === 'terminal_open')!
      link.daemon.frame('terminal_ready', { requestId: open.requestId, protocolVersion: 3, streamId, agentId: 'agent', readOnly: false })
    }
    /** Everything sent since the last look, in order: on the tool connection by type, and to `client` as it reads it. */
    function timeline(client: Client): string[] {
      return frames.splice(0).flatMap(f => {
        if (f.id === 'link') return [`link ${f.type}`]
        if (f.id !== client.id) return []
        if (f.type !== 'observer_frame') return [f.type]
        const { type, payload } = client.cipher.open(f.payload) as { type: string; payload: { code?: string } }
        return [payload.code ? `${type} ${payload.code}` : type]
      })
    }

    it('opens a write guest\'s pane on the tool connection, as a watcher unless it takes control', async () => {
      await write()
      const ken = await connect('ken@example.com', 'observer:ken', { authorId: 'user-dana', authorName: 'Dana' })
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'watch', takeover: false })
      await input(ken, 'terminal_open', { ...OPEN, requestId: 'take', takeover: true })
      const guest = { agentId: 'agent', viewId: 'observer:ken', client: { kind: 'guest', name: 'Dana' } }
      expect(link.send.mock.calls).toEqual([
        ['terminal_open', expect.objectContaining({ ...guest, takeover: false })],
        ['terminal_open', expect.objectContaining({ ...guest, takeover: true })]])
      expect(guestLinks()).toHaveLength(1)
      expect(measure.mock.calls).toEqual([['guest_takeover']])
      // The daemon's answer reaches the guest under the guest's own request id; the read path opened nothing.
      link.daemon.frame('terminal_ready', { requestId: link.send.mock.calls[0][1].requestId, streamId: S1, readOnly: true })
      expect(read(ken)).toEqual([{ type: 'terminal_ready', payload: { requestId: 'watch', streamId: S1, readOnly: true } }])
      expect(opened).toEqual([])
    })

    // An older Desktop opens with no takeover key: it is read, as it always was, whatever the invitation (#5035, answer 3).
    it('sends a write guest\'s keyless open to the read path', async () => {
      await write()
      const ken = await connect()
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'old' })
      const [ready] = read(ken)
      expect(ready).toMatchObject({ type: 'terminal_ready', payload: { requestId: 'old', readOnly: true } })
      timeline(ken)
      await keystroke(ken, ready.payload.streamId)
      expect(timeline(ken)).toEqual([])
      expect(guestLinks()).toEqual([])
      expect(opened[0].handle.writeRaw).not.toHaveBeenCalled()
    })

    // An open goes by its key alone: one naming a stream the guest drives is still a keyless open.
    it('sends a keyless open to the read path whatever stream it names', async () => {
      await write()
      const ken = await connect()
      await take(ken)
      read(ken)
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'old', streamId: S1 })
      expect(read(ken)[0]).toMatchObject({ type: 'terminal_ready', payload: { requestId: 'old', readOnly: true } })
      expect(link.send.mock.calls.map(([type]) => type)).toEqual(['terminal_open'])
      expect(opened).toHaveLength(1)
    })

    it('keeps a read guest\'s explicit watcher open on the read path', async () => {
      await invite()
      const ken = await connect()
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'watch', takeover: false })
      expect(read(ken)[0]).toMatchObject({ type: 'terminal_ready', payload: { requestId: 'watch', readOnly: true } })
      expect(opened).toHaveLength(1)
      expect(guestLinks()).toEqual([])
    })

    it('routes a write guest\'s keys to its stream', async () => {
      await write()
      const ken = await connect()
      await take(ken)
      // The tick finds it still Can control, and leaves its control alone.
      await vi.advanceTimersByTimeAsync(1000)
      await keystroke(ken, S1)
      expect(link.sendBinary).toHaveBeenCalledTimes(1)
      expect(Buffer.from(link.sendBinary.mock.calls[0][0]).equals(keys(S1))).toBe(true)
    })

    // A write guest pastes and drops files as the owner does (#5035): its relay cuts each binary frame into pieces to
    // cross the guest path, and an upload's start, chunks and cancel go as the owner's own remote pane sends them.
    it('joins a write guest\'s pieces and forwards its upload, answered by its stream', async () => {
      await write()
      const ken = await connect()
      await take(ken)
      read(ken)
      const begin = { streamId: S1, uploadKind: 'file', totalBytes: 100 * 1024, filename: 'notes.txt' }
      await input(ken, 'terminal_chunked_upload_begin', { ...begin, requestId: 'forged', path: '/etc/passwd' })
      const chunk = Buffer.from(encodeTerminalLocal({ kind: TerminalBinaryKind.pasteFile, streamId: S1, seq: 0,
        bytes: Buffer.alloc(100 * 1024, 'f'), compressed: false })!)
      const paste = pasteOf(S1, 200 * 1024)
      for (const piece of [...piecesOf(chunk), ...piecesOf(paste)]) await input(ken, 'binary', piece)
      await input(ken, 'terminal_chunked_upload_cancel', { streamId: S1 })
      expect(link.send.mock.calls.slice(1)).toEqual([['terminal_chunked_upload_begin', begin],
        ['terminal_chunked_upload_cancel', { streamId: S1 }]])
      expect(link.sendBinary.mock.calls.map(([bytes]) => Buffer.from(bytes))).toEqual([chunk, paste])
      const answers = [
        { type: 'terminal_chunked_upload_begin_result', payload: { streamId: S1, accepted: true } },
        { type: 'terminal_chunked_upload_progress', payload: { streamId: S1, bytesWritten: 102400, totalBytes: 102400 } },
        { type: 'terminal_paste_file_result', payload: { streamId: S1, path: '/data/paste-drops/a1b2c3d4-notes.txt' } },
      ]
      for (const { type, payload } of answers) link.daemon.frame(type, payload)
      expect(read(ken)).toEqual(answers)
    })

    it('drops a write guest\'s half-joined frame at a revoke, and sends only terminal_close', async () => {
      await write()
      const ken = await connect()
      await take(ken)
      timeline(ken)
      const pieces = piecesOf(pasteOf(S1, 100 * 1024))
      for (const piece of pieces.slice(0, 2)) await input(ken, 'binary', piece)
      await owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'read' })
      for (const piece of pieces.slice(2)) await input(ken, 'binary', piece)
      expect(timeline(ken)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED', 'terminal_error VIEW_ONLY',
        'terminal_error VIEW_ONLY'])
      // Given write again, its next frame starts afresh.
      await write()
      await take(ken, S2)
      const next = pasteOf(S2, 100 * 1024)
      for (const piece of piecesOf(next)) await input(ken, 'binary', piece)
      expect(link.sendBinary.mock.calls.map(([bytes]) => Buffer.from(bytes))).toEqual([next])
    })

    // Input travels only in `observer_input`, which the server passes for a live write share alone: input outside it, or
    // anything else inside it, is a forged or a broken guest.
    it('closes on input in the wrong outer frame', async () => {
      await write()
      const wrong: Array<[typeof request, string, Record<string, unknown>]> = [
        [request, 'terminal_resize', { streamId: S1, cols: 100, rows: 30 }],
        [request, 'terminal_scroll', { streamId: S1, lines: 3 }],
        [request, 'binary', { bytes: keys(S1).toString('base64') }],
        [request, 'terminal_open', { ...OPEN, requestId: 'take', takeover: true }],
        [input, 'terminal_ack', { streamId: S1, seq: 0 }],
        [input, 'terminal_open', { ...OPEN, requestId: 'watch', takeover: false }],
        [input, 'terminal_open', { ...OPEN, requestId: 'old' }],
        [input, 'observer_comment_post', { body: 'hello' }],
      ]
      for (const [n, [sealIn, type, payload]] of wrong.entries()) {
        const client = await connect('ken@example.com', `observer:${n}`)
        await sealIn(client, type, payload)
        expect(frames.at(-1)).toEqual({ id: client.id, type: 'observer_closed', payload: { reason: 'Invalid observer message', retry: false } })
      }
      expect(measure.mock.calls).toEqual(wrong.map(() => ['input_refused_outer']))
      expect(guestLinks()).toEqual([])
    })

    it('refuses input from read, link and derived grants', async () => {
      await invite()
      const { link: shared } = await owner.manage('harness_share_link', { agentId: 'agent', visibility: 'public' }) as { link: { id: string } }
      // A shared tab's grant is never Can control, whatever its file says.
      const derived = store.invite({ machineId: 'machine', agentId: 'agent', recipientEmail: 'carol@example.com', name: 'api',
        engine: 'codex', ownerPublicKey: b64e(identity.pub), expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        permission: 'write', tab: 'tab-1' } as Parameters<HarnessGrantStore['invite']>[0])
      for (const client of [await connect(), await handshake('observer:link', shared.id, { linkId: shared.id, email: '' }),
        await handshake('observer:carol', derived.id, { shareId: derived.id, email: 'carol@example.com' })]) {
        await keystroke(client, S1)
        await input(client, 'terminal_resize', { requestId: 'resize', streamId: S1, cols: 100, rows: 30 })
        await input(client, 'terminal_open', { ...OPEN, requestId: 'take', takeover: true })
        expect(read(client).map(f => f.payload)).toEqual([{ code: 'VIEW_ONLY' },
          { requestId: 'resize', code: 'VIEW_ONLY' }, { requestId: 'take', code: 'VIEW_ONLY' }])
      }
      await write(['diego@example.com'])
      const diego = await connect('diego@example.com', 'observer:diego')
      await input(diego, 'terminal_open', { ...OPEN, agentId: 'other', requestId: 'other', takeover: true })
      expect(read(diego)).toEqual([{ type: 'terminal_error', payload: { requestId: 'other', code: 'VIEW_ONLY' } }])
      expect(measure.mock.calls).toEqual([...Array(9).fill(['input_refused_read']), ['input_refused_agent']])
      expect(guestLinks()).toEqual([])
    })

    // Review Focus 3: a keystroke behind the owner's switch to Can view is refused, and control is taken back before the
    // guest is told, so nothing it sends after lands in the owner's pane.
    it('refuses input that arrives after a switch to read', async () => {
      await write()
      const ken = await connect()
      await take(ken)
      expect(timeline(ken)).toEqual(['observer_welcome', 'link terminal_open', 'terminal_ready'])
      let answer!: (result: { status: number; body: {} }) => void
      const publishing = new Promise<void>(started => publish.mockImplementationOnce(() => new Promise(resolve => {
        answer = resolve; started()
      })))
      const switching = owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'read' })
      // The switch is in the store, and its publication has not answered.
      await publishing
      await keystroke(ken, S1)
      expect(timeline(ken)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED', 'terminal_error VIEW_ONLY'])
      expect(link.sendBinary).not.toHaveBeenCalled()
      expect(measure.mock.calls.slice(-2)).toEqual([['revoke_closed_control'], ['input_refused_read']])
      answer({ status: 200, body: {} })
      expect((await switching).shares).toEqual([expect.objectContaining({ permission: 'read', watching: 1 })])
      // It watches on: its next open, with no key, is read.
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'old' })
      expect(read(ken)[0]).toMatchObject({ type: 'terminal_ready', payload: { requestId: 'old', readOnly: true } })
      expect(opened).toHaveLength(1)
    })

    /** Dana holds control while an earlier change of the owner's is still publishing, which holds the controls' queue
     *  until `release`. */
    async function danaBehindAPublish() {
      await write(['dana@example.com'])
      const dana = await connect('dana@example.com', 'observer:dana', { authorId: 'user-dana', authorName: 'Dana' })
      await take(dana)
      timeline(dana)
      let answer!: () => void
      const publishing = new Promise<void>(started => publish.mockImplementationOnce(() => new Promise(resolve => {
        answer = () => resolve({ status: 200, body: {} }); started()
      })))
      const earlier = write(['eli@example.com'])
      await publishing
      return { dana, release: async () => { answer(); await earlier } }
    }
    const revokes: Array<{ name: string; control: (grantId: string) => Promise<unknown>; after: string[] }> = [
      { name: 'a switch to read', after: [],
        control: () => owner.manage('harness_share_invite', { agentId: 'agent', emails: ['dana@example.com'], permission: 'read' }) },
      { name: 'a removal', after: ['observer_closed'],
        control: (id) => owner.manage('harness_share_remove', { agentId: 'agent', id }) },
      { name: 'the link turned off', after: ['observer_closed'],
        control: () => owner.manage('harness_share_link', { agentId: 'agent', visibility: 'off' }) },
    ]
    // The PM's condition: a revoke applies at once, even mid-keystroke. The store changes only in the revoke's turn
    // behind the owner's earlier changes, which may wait on a publish; the guest's input stops before that.
    for (const { name, control, after } of revokes) {
      it(`takes write away at once on ${name}, while an earlier change still publishes`, async () => {
        const { dana, release } = await danaBehindAPublish()
        const revoking = control(dana.grant.id)
        await keystroke(dana, S1)
        await input(dana, 'terminal_open', { ...OPEN, requestId: 'again', takeover: true })
        expect(timeline(dana)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED',
          'terminal_error VIEW_ONLY', 'terminal_error VIEW_ONLY'])
        // Dana's write invitation, and Eli's, still held.
        expect(publish).toHaveBeenCalledTimes(2)
        await release()
        await revoking
        expect(timeline(dana)).toEqual(after)
      })
    }

    // A failed switch gives write back, as the store still says Can control, but never while another revoke of the same
    // invitation waits its turn.
    it('holds write back until the last revoke waiting for an invitation has run', async () => {
      const { dana, release } = await danaBehindAPublish()
      vi.spyOn(store, 'invite').mockImplementationOnce(() => { throw new Error('Disk full') })
      const failed = expect(owner.manage('harness_share_invite', { agentId: 'agent', emails: ['dana@example.com'],
        permission: 'read' })).rejects.toThrow('Disk full')
      const revoke = store.revoke.bind(store)
      vi.spyOn(store, 'revoke').mockImplementationOnce((...args) => {
        // The failed switch has ended, and the removal has not reached the store: Dana's Take control is still refused.
        void input(dana, 'terminal_open', { ...OPEN, requestId: 'between', takeover: true })
        return revoke(...args)
      })
      const removing = owner.manage('harness_share_remove', { agentId: 'agent', id: dana.grant.id })
      await release()
      await failed
      await removing
      expect(timeline(dana)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED', 'terminal_error VIEW_ONLY',
        'observer_closed'])
      expect(guestLinks()).toHaveLength(1)
    })

    it('gives write back when a switch to read fails', async () => {
      await write(['dana@example.com'])
      const dana = await connect('dana@example.com', 'observer:dana')
      vi.spyOn(store, 'invite').mockImplementationOnce(() => { throw new Error('Disk full') })
      await expect(owner.manage('harness_share_invite', { agentId: 'agent', emails: ['dana@example.com'], permission: 'read' }))
        .rejects.toThrow('Disk full')
      await take(dana)
      expect(read(dana)).toEqual([{ type: 'terminal_ready', payload: expect.objectContaining({ requestId: 'take', readOnly: false }) }])
    })

    // The store is the truth at every frame and every tick, whatever changed it.
    it('takes control back at the next frame or tick once the store says read', async () => {
      await write(['ken@example.com', 'diego@example.com'])
      const ken = await connect(), diego = await connect('diego@example.com', 'observer:diego')
      await take(ken, S1)
      await take(diego, S2)
      for (const client of [ken, diego]) store.invite({ ...client.grant, permission: 'read' })
      timeline(ken)
      // Taken back before the frame is looked at; the frame then goes to the read path, which holds no such stream.
      await request(ken, 'terminal_alive', { streamId: S1 })
      expect(timeline(ken)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED'])
      expect(closeGuest).toHaveBeenLastCalledWith(ken.id, 'removed')
      await vi.advanceTimersByTimeAsync(1000)
      expect(timeline(diego)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED'])
      expect(closeGuest).toHaveBeenLastCalledWith(diego.id, 'removed')
      expect(frames.filter(f => f.type === 'observer_closed')).toEqual([])
    })

    it('closes a removed or expired write guest\'s control first', async () => {
      await write(['ken@example.com', 'diego@example.com'])
      const ken = await connect(), diego = await connect('diego@example.com', 'observer:diego')
      await take(ken)
      timeline(ken)
      await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
      expect(timeline(ken)).toEqual(['link terminal_close', 'terminal_closed WRITE_REMOVED', 'observer_closed'])
      expect(closeGuest).toHaveBeenCalledWith(ken.id, 'removed')
      await take(diego, S2)
      timeline(diego)
      vi.setSystemTime(Date.now() + 31 * 86400_000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(timeline(diego)).toEqual(['link terminal_close', 'observer_closed'])
      expect(closeGuest).toHaveBeenCalledWith(diego.id, 'expired')
    })

    it('ends a write guest\'s control as it leaves, and as the owner goes', async () => {
      await write(['ken@example.com', 'diego@example.com'])
      const ken = await connect(), diego = await connect('diego@example.com', 'observer:diego')
      await take(ken, S1)
      await take(diego, S2)
      await owner.receive(ken.id, 'observer_close', {})
      expect(closeGuest).toHaveBeenLastCalledWith(ken.id, 'disconnected')
      owner.closeAll()
      expect(closeGuest).toHaveBeenLastCalledWith(diego.id, 'owner offline')
      expect(link.send.mock.calls.filter(([type]) => type === 'terminal_close'))
        .toEqual([['terminal_close', { streamId: S1 }], ['terminal_close', { streamId: S2 }]])
      const stop = vi.spyOn(GuestStreams.prototype, 'stop')
      try {
        await owner.stop()
        expect(stop).toHaveBeenCalledTimes(1)
      } finally { stop.mockRestore() }
    })

    // A switch to Can view reaches a write guest at once (`WRITE_REMOVED`). A switch to Can control reached the guest's
    // windows only through the account's notice, which the guest's daemon spreads over 10 s: 7 to 12 s by hand (#5035).
    it('tells a guest\'s open windows once its switch to Can control is published, and nobody else', async () => {
      await invite(['ken@example.com', 'diego@example.com'])
      const ken = await connect(), kenAgain = await connect('ken@example.com', 'observer:ken-2'),
        diego = await connect('diego@example.com', 'observer:diego')
      let answer!: () => void
      const publishing = new Promise<void>(started => publish.mockImplementationOnce(() => new Promise(resolve => {
        answer = () => resolve({ status: 200, body: {} }); started()
      })))
      const switching = write()
      await publishing
      // Not before the backend lists it: the guest's relay reads the share again on this word.
      expect(read(ken)).toEqual([])
      answer()
      await switching
      for (const client of [ken, kenAgain]) expect(read(client)).toEqual([{ type: 'observer_share_changed', payload: {} }])
      expect(read(diego)).toEqual([])
      expect(measure.mock.calls).toEqual([['write_granted_told'], ['write_granted_told']])
    })

    it('tells nothing of a switch to Can control the backend does not list, or a switch back to read overtook', async () => {
      await invite()
      const ken = await connect()
      // Not published: retried later.
      publish.mockResolvedValueOnce({ status: 503, body: {} })
      await write()
      // Refused, as by a backend from before #5035.
      publish.mockResolvedValueOnce({ status: 400, body: { error: { message: 'Unrecognized key: permission' } } })
      await write()
      let answer!: () => void
      const publishing = new Promise<void>(started => publish.mockImplementationOnce(() => new Promise(resolve => {
        answer = () => resolve({ status: 200, body: {} }); started()
      })))
      const switching = write()
      await publishing
      const back = owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'read' })
      answer()
      await switching
      await back
      expect(read(ken)).toEqual([])
      expect(measure.mock.calls).not.toContainEqual(['write_granted_told'])
    })

    it('keeps read guests off the tool connection', async () => {
      await invite()
      const ken = await connect()
      await request(ken, 'terminal_capabilities', { requestId: 'cap' })
      await request(ken, 'terminal_open', { ...OPEN, requestId: 'open', takeover: false })
      const streamId = read(ken)[1].payload.streamId
      for (const type of ['terminal_alive', 'terminal_ack', 'terminal_resync', 'terminal_close']) await request(ken, type, { streamId })
      await keystroke(ken, streamId)
      await owner.receive(ken.id, 'observer_close', {})
      expect(guestLinks()).toEqual([])
    })

    describe('control history', () => {
      const DAY = 86400_000
      type Answer = { shares: Array<Record<string, unknown>>; history?: { id: string; spans: Array<Record<string, unknown>> } | null }
      const list = async (extra: Record<string, unknown> = {}) =>
        await owner.manage('harness_share_list', { agentId: 'agent', ...extra }) as Answer

      it('records who held control and how it ended', async () => {
        await write(['ken@example.com', 'diego@example.com'])
        const ken = await connect()
        const took = Date.now()
        await take(ken)
        expect(history.spans(ken.grant.id)).toEqual([{ at: took, until: null, end: null }])
        vi.setSystemTime(took + 28 * 60_000)
        // The owner's MacBook takes the pane back.
        link.daemon.frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER',
          takenBy: { kind: 'desktop', name: 'MacBook Pro' } })
        const answer = await list({ history: ken.grant.id })
        expect(answer.history).toEqual({ id: ken.grant.id,
          spans: [{ at: took, until: took + 28 * 60_000, end: 'taken', by: 'MacBook Pro' }] })
        expect(answer.shares).toEqual([expect.objectContaining({ email: 'ken@example.com', hasHistory: true }),
          expect.objectContaining({ email: 'diego@example.com', hasHistory: false })])
        // Only a list that asks for one carries a history.
        expect(await list()).not.toHaveProperty('history')
      })

      describe('ends spans for each way control can end', () => {
        const ways: Array<{ end: ControlEnd; act: (client: Client) => unknown }> = [
          { end: 'released', act: (ken) => request(ken, 'terminal_close', { streamId: S1 }) },
          { end: 'disconnected', act: (ken) => owner.receive(ken.id, 'observer_close', {}) },
          { end: 'removed', act: () => owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'],
            permission: 'read' }) },
          { end: 'expired', act: async () => {
            vi.setSystemTime(Date.now() + 31 * DAY)
            await vi.advanceTimersByTimeAsync(1000)
          } },
          { end: 'owner offline', act: () => owner.closeAll() },
        ]
        for (const { end, act } of ways) {
          it(end, async () => {
            await write()
            const ken = await connect()
            const took = Date.now()
            await take(ken)
            await act(ken)
            expect(history.spans(ken.grant.id)).toEqual([{ at: took, until: expect.any(Number), end }])
          })
        }
      })

      // Review Focus 4: the daemon's core restarts while a guest holds control.
      it('ends an open span when the tool connection is lost', async () => {
        await write()
        const ken = await connect()
        await take(ken)
        timeline(ken)
        link.daemon.closed('The connection to Harness closed.')
        expect(history.spans(ken.grant.id)).toEqual([expect.objectContaining({ until: Date.now(), end: 'disconnected' })])
        expect(timeline(ken)).toEqual(['terminal_closed'])
        // The guest's next frame opens a new connection, and its next hold is a span of its own.
        await take(ken, S2)
        expect(guestLinks()).toHaveLength(2)
        expect(history.spans(ken.grant.id).map(span => span.end)).toEqual([null, 'disconnected'])
      })

      it('answers no history for another harness\'s invitation', async () => {
        agents.set('other', { ...agents.get('agent')!, agentId: 'other' })
        await write()
        await owner.manage('harness_share_invite', { agentId: 'other', emails: ['ken@example.com'], permission: 'write' })
        const [ken] = store.list('machine', 'agent'), [other] = store.list('machine', 'other')
        history.began(other.id)
        expect((await list({ history: other.id })).history).toBeNull()
        expect((await list({ history: 'missing' })).history).toBeNull()
        // A live invitation of this harness with no hold yet has an empty history.
        expect((await list({ history: ken.id })).history).toEqual({ id: ken.id, spans: [] })
        expect((await owner.manage('harness_share_list', { agentId: 'other', history: other.id }) as Answer).history)
          .toEqual({ id: other.id, spans: [expect.objectContaining({ until: null })] })
      })

      it('lists a removed invitation while its history is kept', async () => {
        // Its expiry is long after the 30 days, which then run from the removal.
        await owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'write', days: 90 })
        const ken = await connect()
        await take(ken)
        await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
        const removed = { id: ken.grant.id, email: 'ken@example.com', expiresAt: ken.grant.expiresAt, expired: false,
          pending: false, error: null, watching: 0, permission: 'write', hasHistory: true, removed: true }
        const answer = await list({ history: ken.grant.id })
        expect(answer.shares).toEqual([removed])
        expect(answer.history).toEqual({ id: ken.grant.id, spans: [expect.objectContaining({ end: 'removed' })] })
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await list()).shares).toEqual([removed])
        vi.setSystemTime(Date.now() + 30 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        const later = await list({ history: ken.grant.id })
        expect(later.shares).toEqual([])
        expect(later.history).toBeNull()
      })

      it('lists a removed invitation whose link was turned off', async () => {
        await owner.manage('harness_share_link', { agentId: 'agent', visibility: 'public' })
        await owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'write', days: 90 })
        const ken = await connect()
        await take(ken)
        await owner.manage('harness_share_link', { agentId: 'agent', visibility: 'off' })
        expect((await list()).shares).toEqual([expect.objectContaining({ id: ken.grant.id, removed: true })])
        vi.setSystemTime(Date.now() + 30 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await list()).shares).toEqual([])
      })

      it('continues a history when the invitation is given again', async () => {
        await write()
        const ken = await connect()
        await take(ken)
        await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
        vi.setSystemTime(Date.now() + 29 * DAY)
        await write()
        const answer = await list({ history: ken.grant.id })
        expect(answer.shares).toEqual([expect.objectContaining({ id: ken.grant.id, hasHistory: true })])
        expect(answer.shares[0]).not.toHaveProperty('removed')
        expect(answer.history?.spans).toEqual([expect.objectContaining({ end: 'removed' })])
        // Its 30 days no longer run from the removal.
        vi.setSystemTime(Date.now() + 2 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await list({ history: ken.grant.id })).history?.spans).toHaveLength(1)
      })

      it('starts the 30 days at an invitation\'s expiry', async () => {
        await write()
        const ken = await connect()
        await take(ken)
        const expiry = Date.parse(ken.grant.expiresAt)
        // The clock finds it days after it expired (Share was stopped meanwhile): the 30 days still run from the expiry.
        vi.setSystemTime(expiry + 10 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await list({ history: ken.grant.id })).history?.spans).toEqual([expect.objectContaining({ end: 'expired' })])
        vi.setSystemTime(expiry + 30 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        expect((await list({ history: ken.grant.id })).history?.spans).toEqual([])
      })

      // Share stopped between the revoke's write and the history's: the clock ends that history when it finds the revoke.
      it('ends the history of a revoke the clock finds', async () => {
        await owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'write', days: 90 })
        const ken = await connect()
        await take(ken)
        expect(history.has(ken.grant.id)).toBe(true)
        store.revoke(ken.grant.id, 'machine', 'agent')
        await vi.advanceTimersByTimeAsync(30_000)
        vi.setSystemTime(Date.now() + 30 * DAY)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(history.has(ken.grant.id)).toBe(false)
      })

      // The grants file was lost or replaced: a history whose invitation it does not hold at all must still leave.
      it('ends the history of an invitation the grants file does not have', async () => {
        history.began('lost'); history.ended('lost', 'released')
        // The clock's 30th tick, the first that keeps the history, comes 30 s after Share started.
        await vi.advanceTimersByTimeAsync(30_000)
        const ended = Date.now()
        vi.setSystemTime(ended + 30 * DAY - 30_000)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(history.has('lost')).toBe(true)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(history.has('lost')).toBe(false)
      })
    })

    describe('a shared agent\'s chat (#5676)', () => {
      type Event = { type: string; payload: Record<string, unknown> }
      const turn = (cursor: string): Turn => ({ cursor, events: [{ type: 'user_message', payload: { content: `ask ${cursor}` } },
        { type: 'text_delta', payload: { content: `answer ${cursor}` } }] })
      /** The agent's session `s` gains [cursors]' turns. */
      const add = (...cursors: string[]) => { sessions.s.push(...cursors.map(turn)) }
      /** [cursors]' turns as a guest's Chat holds them. */
      const of = (...cursors: string[]) => cursors.flatMap(cursor => [`ask ${cursor}`, `answer ${cursor}`])
      const words = (events: Event[]) => events.map(event => event.type.startsWith('turn_') ? event.type : event.payload.content)
      const WORKING = { agentId: 'agent', state: 'working' }
      const EMPTY = { type: CHAT_PAGE, payload: { requestId: 'read', events: [], more: false } }
      const UNAVAILABLE = { type: CHAT_PAGE, payload: { requestId: 'read', error: 'UNAVAILABLE' } }
      const STARTED = { type: 'turn_started', payload: {} }
      /** A Chat read, sealed as the guest's relay seals it, and every frame the guest got once Share answered it. */
      async function chatRead(client: Client, payload: Record<string, unknown> = {}) {
        await request(client, CHAT_READ, { requestId: 'read', agentId: 'agent', ...payload })
        await vi.advanceTimersByTimeAsync(0)
        return read(client)
      }
      const markOf = (email = 'ken@example.com') => store.all().find(g => g.recipientEmail === email)!.mark
      /** The chat lines Share holds open. */
      const openLines = () => links.filter(l => l.chat && !l.close.mock.calls.length)
      /** The open chat line that watches the agent: the daemon tells the agent's turns on it. */
      const watcher = () => openLines().find(l => l.watching.includes('agent'))!
      /** An invitation as the store holds it before Share has marked it. */
      const unmarked = (agentId = 'agent') => store.invite({ machineId: 'machine', agentId, recipientEmail: 'ken@example.com',
        name: 'api', engine: 'codex', ownerPublicKey: b64e(identity.pub), expiresAt: new Date(Date.now() + 86400_000).toISOString() })

      it('says chat in its welcome only with a tool connection; without one, a read is unavailable', async () => {
        await invite()
        await connect()
        expect(frames.findLast(f => f.type === 'observer_welcome')!.payload).toMatchObject({ input: true, chat: true })
        await owner.stop()
        owner = new HarnessShareOwner({ ...deps, measure })
        const ken = await connect('ken@example.com', 'observer:plain')
        expect(frames.findLast(f => f.type === 'observer_welcome')!.payload).not.toHaveProperty('chat')
        expect(await chatRead(ken)).toEqual([{ type: CHAT_PAGE, payload: { requestId: 'read', error: 'UNAVAILABLE' } }])
        expect(measure.mock.calls).toEqual([['share_chat_refused']])
      })

      it('reads only the turns after the grant\'s mark, the one it was taken at left out', async () => {
        add('c1', 'c2', 'c3')
        await invite()
        add('c4', 'c5')
        const ken = await connect()
        const [answer, ...rest] = await chatRead(ken)
        expect(rest).toEqual([])
        expect(answer).toEqual({ type: CHAT_PAGE, payload: { requestId: 'read', events: expect.any(Array), before: 'c4', more: false } })
        expect(words(answer.payload.events)).toEqual(of('c4', 'c5'))
        expect(measure.mock.calls).toEqual([['share_chat_read']])
      })

      it('refuses a link\'s viewer and another agent, in fixed words', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        // As services/sharing.ts logs a measure.
        measure.mockImplementation(name => { console.log(`[share] ${name}`) })
        try {
          await invite()
          const { link: shared } = await owner.manage('harness_share_link', { agentId: 'agent', visibility: 'public' }) as { link: { id: string } }
          const viewer = await handshake('observer:link', shared.id, { linkId: shared.id, email: '' })
          const ken = await connect()
          expect(await chatRead(viewer)).toEqual([{ type: CHAT_PAGE, payload: { requestId: 'read', error: 'NOT_ALLOWED' } }])
          expect(await chatRead(ken, { requestId: 'typed-request', agentId: 'typed-agent' }))
            .toEqual([{ type: CHAT_PAGE, payload: { requestId: 'typed-request', error: 'NOT_ALLOWED' } }])
          const lines = log.mock.calls.map(call => call.join(' '))
          expect(lines).toEqual(['[share] share_chat_refused', '[share] chat NOT_ALLOWED', '[share] share_chat_refused',
            '[share] chat NOT_ALLOWED'])
          for (const line of lines) expect(line).toMatch(/^\[share\] (share_chat_(read|send|refused)|chat [A-Z_]+)$/)
          expect(asked).toHaveLength(1)
        } finally { log.mockRestore() }
      })

      // Review Focus 2: what a read finds is the guest's only while its grant is, as it was read under.
      it('answers nothing to a read whose grant was removed while it waited', async () => {
        add('c1')
        await invite()
        add('c2')
        const ken = await connect()
        held = []
        await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
        await vi.advanceTimersByTimeAsync(0)
        expect(held).toHaveLength(1)
        await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
        release()
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([])
        expect(openLines()).toEqual([])
      })

      it('drops a read that waited while its grant was removed and given again', async () => {
        add('c1')
        await invite()
        add('c2')
        const ken = await connect()
        held = []
        await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
        await vi.advanceTimersByTimeAsync(0)
        await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
        vi.setSystemTime(Date.now() + 1000)
        const again = invite()
        await vi.advanceTimersByTimeAsync(0)
        release()
        await again
        await vi.advanceTimersByTimeAsync(0)
        // The same invitation, marked afresh.
        expect(store.all()).toEqual([expect.objectContaining({ id: ken.grant.id, mark: { sessionId: 's', cursor: 'c2' } })])
        expect(read(ken)).toEqual([])
        expect(openLines()).toEqual([])
      })

      // The store is the truth: a window whose grant ended and was given again before the clock saw it has a fresh mark,
      // so it is answered unavailable and pushed nothing under the one it read by, and follows nothing until it reads again.
      it('answers unavailable to a read, and pushes nothing, under a mark the grant no longer has', async () => {
        const renew = () => {
          store.revoke(ken.grant.id, 'machine', 'agent')
          vi.setSystemTime(Date.now() + 1000)
          return store.invite({ ...ken.grant, expiresAt: new Date(Date.now() + 86400_000).toISOString() })
        }
        add('c1')
        await invite()
        add('c2')
        const ken = await connect()
        held = []
        await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
        await vi.advanceTimersByTimeAsync(0)
        renew()
        release()
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([UNAVAILABLE])
        expect(openLines()).toEqual([])
        // Read again, it reads by the grant's new mark, and is followed.
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c2' })
        add('c3')
        watcher().daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([{ type: CHAT_EVENTS, payload: { agentId: 'agent',
          events: [{ type: 'turn_started', payload: {} }, ...turn('c3').events] } }])
        const line = watcher()
        const again = renew()
        store.marked(again.id, again.expiresAt, { sessionId: 's', cursor: 'c3' })
        add('c4')
        line.daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(1000)
        expect(read(ken)).toEqual([])
        expect(openLines()).toEqual([])
        const [page] = await chatRead(ken)
        expect(words(page.payload.events)).toEqual(of('c4'))
      })

      // A mark that names a session is never another's: given afresh with the same expiry, the grant still lets it go.
      it('pushes nothing under a mark that names a session once the grant has another, whatever its expiry', async () => {
        add('c1')
        await invite()
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([EMPTY])
        store.revoke(ken.grant.id, 'machine', 'agent')
        const again = store.invite({ ...ken.grant })
        add('c2')
        store.marked(again.id, again.expiresAt, { sessionId: 's', cursor: 'c2' })
        add('c3')
        watcher().daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([])
        expect(openLines()).toEqual([])
      })

      it('takes a fresh grant\'s mark with one read as it is given, keeps it while it lives, and never publishes it', async () => {
        add('c1', 'c2', 'c3')
        await invite()
        expect(asked).toEqual([{ sessionId: 's', limit: 1 }])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c3' })
        add('c4')
        await invite()
        await write()
        expect(asked).toHaveLength(1)
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c3' })
        // Removed and given again, the guest gets access afresh.
        await owner.manage('harness_share_remove', { agentId: 'agent', id: store.all()[0].id })
        vi.setSystemTime(Date.now() + 1000)
        await invite()
        expect(asked).toHaveLength(2)
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c4' })
        const bodies = publish.mock.calls.filter(([method]) => method === 'PUT').map(([, , body]) => body)
        expect(bodies).toHaveLength(4)
        for (const body of bodies) expect(body).not.toHaveProperty('mark')
      })

      it('marks the grants a shared tab\'s roster gives with one read of their agent', async () => {
        const KEY = 'A'.repeat(43) + '=', TAB = 'a'.repeat(24)
        add('c1')
        rosters.mockResolvedValue({ accountId: 'bob', consent: new Set([`${TAB}\nmachine\nagent`]), rosters: [{ sharedTabId: TAB,
          version: 2, name: 'Launch', owner: { accountId: 'alice', email: 'alice@example.com', machineId: 'alice-mac', machinePublicKey: KEY },
          leader: null, members: ['bob', 'carol'].map(id => ({ accountId: id, email: `${id}@example.com`, name: id, acceptedAt: '2026-10-15T00:00:00.000Z' })),
          harnesses: [{ accountId: 'bob', machineId: 'machine', machinePublicKey: KEY, agentId: 'agent', name: 'api', engine: 'codex' }],
          invites: [] }] })
        expect(await owner.manage('harness_share_rosters', {})).toEqual({ invited: 2, revoked: 0 })
        expect(store.all().map(g => g.mark)).toEqual([{ sessionId: 's', cursor: 'c1' }, { sessionId: 's', cursor: 'c1' }])
        expect(asked).toHaveLength(1)
      })

      it('marks a grant saved before Chat as Share starts', async () => {
        add('c1', 'c2')
        unmarked()
        const file = join(root, 'grants.json')
        writeFileSync(file, JSON.stringify(store.all().map(({ mark: _mark, ...old }) => old)))
        await owner.stop()
        store = new HarnessGrantStore(file)
        owner = new HarnessShareOwner({ ...deps, grants: store, toolLink, measure })
        await vi.advanceTimersByTimeAsync(0)
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c2' })
      })

      it('leaves unmarked a grant whose agent it cannot resolve, and marks it on its 30 s clock once it can', async () => {
        add('c1')
        unmarked('later')
        await vi.advanceTimersByTimeAsync(30_000)
        expect(asked).toEqual([])
        expect(markOf()).toBeNull()
        agents.set('later', { ...agents.get('agent')!, agentId: 'later' })
        await vi.advanceTimersByTimeAsync(30_000)
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
      })

      // Marks share the four reads Share has at the daemon at once (chatLive.ts `CHAT_READS_AT_ONCE`), and one read of
      // an agent serves every grant and window that waits on its mark meanwhile.
      it('marks many agents\' grants four reads at once, one read for each agent whoever asks', async () => {
        add('c1')
        const ids = ['agent', 'a2', 'a3', 'a4', 'a5', 'a6']
        for (const id of ids.slice(1)) agents.set(id, { ...agents.get('agent')!, agentId: id })
        for (const id of ids) unmarked(id)
        const ken = await connect()
        held = []
        await vi.advanceTimersByTimeAsync(30_000)
        expect(asked).toHaveLength(4)
        // A window's read of an agent the 30 s pass is marking waits on that same read.
        await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
        await vi.advanceTimersByTimeAsync(0)
        expect(asked).toHaveLength(4)
        release()
        await vi.advanceTimersByTimeAsync(0)
        expect(store.all().map(g => g.mark)).toEqual(ids.map(() => ({ sessionId: 's', cursor: 'c1' })))
        expect(read(ken)).toEqual([EMPTY])
        // The six marks, and the window's page.
        expect(asked).toHaveLength(7)
      })

      it('marks a grant read with no mark yet, then pages it', async () => {
        add('c1', 'c2')
        unmarked()
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c2' })
        add('c3')
        const [page] = await chatRead(ken)
        expect(words(page.payload.events)).toEqual(of('c3'))
      })

      it('reads every turn of a session that was empty as the agent was shared (A5)', async () => {
        await invite()
        expect(markOf()).toEqual({ sessionId: 's', cursor: null })
        add('c1', 'c2')
        const ken = await connect()
        const [page] = await chatRead(ken)
        expect(page.payload).toEqual({ requestId: 'read', events: expect.any(Array), before: 'c1', more: false })
        expect(words(page.payload.events)).toEqual(of('c1', 'c2'))
      })

      // A Codex agent binds its thread only once its first turn has started: a grant given in that moment finds no
      // session, and that first turn may have begun before the grant (leader, 2026-12-18).
      it('marks the session a grant that found none meets next at its newest turn, never at its start', async () => {
        agents.get('agent')!.sessionId = ''
        await invite()
        expect(markOf()).toEqual({ sessionId: null, cursor: null })
        expect(asked).toEqual([])
        // Bound, and empty: no turn to mark by yet.
        agents.get('agent')!.sessionId = 's'
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: null, cursor: null })
        // Its first turn: the mark from then on, for this window and the guest's next.
        add('c1')
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
        add('c2')
        const [page] = await chatRead(await connect('ken@example.com', 'observer:again'))
        expect(words(page.payload.events)).toEqual(of('c2'))
      })

      describe('a mark that found no session, marked meanwhile', () => {
        /** A grant given while the agent had no session, and a window that read it once the agent bound an empty one. */
        async function readWithNoSession() {
          agents.get('agent')!.sessionId = ''
          await invite()
          agents.get('agent')!.sessionId = 's'
          return connect()
        }
        /** The agent's turn [cursor] starts, a second after the last push read. */
        async function starts(cursor: string) {
          add(cursor)
          watcher().daemon.frame('agent_activity', WORKING)
          await vi.advanceTimersByTimeAsync(1000)
        }
        const pushed = (cursor: string) => ({ type: CHAT_EVENTS, payload: { agentId: 'agent', events: [STARTED, ...turn(cursor).events] } })

        it('is marked on Share\'s 30 s clock at the session its agent met, with no read, and the window goes on', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          await starts('c1')
          read(ken)
          await vi.advanceTimersByTimeAsync(30_000)
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
        })

        // Where a window's Chat began is the grant's mark from then on: the guest's next window begins there too.
        it('saves where a push first meets the session on the grant at once, and the window goes on', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          await starts('c1')
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
          read(ken)
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
          const [page] = await chatRead(await connect('ken@example.com', 'observer:again'))
          expect(words(page.payload.events)).toEqual(of('c2'))
        })

        it('saves where a read first meets the session on the grant, and answers that read', async () => {
          const ken = await readWithNoSession()
          held = []
          await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
          await vi.advanceTimersByTimeAsync(0)
          // The read's mark, taken first, finds the session empty; its page finds the agent's first turn.
          held.shift()!()
          await vi.advanceTimersByTimeAsync(0)
          add('c1')
          release()
          await vi.advanceTimersByTimeAsync(0)
          expect(read(ken)).toEqual([EMPTY])
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
        })

        it('saves nothing where the read of a window closed meanwhile first meets the session', async () => {
          const ken = await readWithNoSession()
          held = []
          await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
          await vi.advanceTimersByTimeAsync(0)
          held.shift()!()
          await vi.advanceTimersByTimeAsync(0)
          await owner.receive(ken.id, 'observer_close', {})
          add('c1')
          release()
          await vi.advanceTimersByTimeAsync(0)
          expect(markOf()).toEqual({ sessionId: null, cursor: null })
        })

        // A window under a grant since removed and given again read under another grant: its mark is not the new one's.
        it('saves nothing on a grant given afresh where a window of the old one began', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          store.revoke(ken.grant.id, 'machine', 'agent')
          vi.setSystemTime(Date.now() + 1000)
          const again = store.invite({ ...ken.grant, expiresAt: new Date(Date.now() + 86400_000).toISOString() })
          // Given while the agent had no session again.
          store.marked(again.id, again.expiresAt, { sessionId: null, cursor: null })
          await starts('c1')
          expect(markOf()).toEqual({ sessionId: null, cursor: null })
        })

        // A renewal keeps the grant's mark and gives it another expiry: the window goes on under it, as under the one before.
        it('goes on pushing a window whose grant was renewed, once the 30 s clock marks it', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          vi.setSystemTime(Date.now() + 1000)
          store.invite({ ...ken.grant, expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() })
          await starts('c1')
          read(ken)
          await vi.advanceTimersByTimeAsync(30_000)
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
        })

        it('goes on pushing the window that read first, once another window marks it', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          await starts('c1')
          read(ken)
          const again = await connect('ken@example.com', 'observer:again')
          expect(await chatRead(again)).toEqual([EMPTY])
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
          expect(read(again)).toEqual([pushed('c2')])
        })

        it('answers a read under way as another window marks it', async () => {
          const ken = await readWithNoSession()
          held = []
          await request(ken, CHAT_READ, { requestId: 'read', agentId: 'agent' })
          await vi.advanceTimersByTimeAsync(0)
          // The read's mark, taken first, finds the session empty; its page waits.
          held.shift()!()
          await vi.advanceTimersByTimeAsync(0)
          expect(held).toHaveLength(1)
          add('c1')
          // As another window's read saves it.
          expect(store.sessionMarked(ken.grant.id, ken.grant.expiresAt, { sessionId: 's', cursor: 'c1' })).toBe(true)
          release()
          await vi.advanceTimersByTimeAsync(0)
          expect(read(ken)).toEqual([EMPTY])
          await starts('c2')
          expect(read(ken)).toEqual([pushed('c2')])
        })

        // A grant removed and given again has another expiry: its mark is not one this window's grant took.
        // Its new mark may lie before where the window's Chat began: the window, which met no turn under the old grant,
        // never takes it. (A window whose own grant took its mark goes on under a grant given afresh at that very mark, as
        // any window does: no turn came between.)
        it('lets the window go once its grant is given afresh, whatever its new mark', async () => {
          const ken = await readWithNoSession()
          expect(await chatRead(ken)).toEqual([EMPTY])
          store.revoke(ken.grant.id, 'machine', 'agent')
          vi.setSystemTime(Date.now() + 1000)
          const again = store.invite({ ...ken.grant, expiresAt: new Date(Date.now() + 86400_000).toISOString() })
          add('c1')
          store.marked(again.id, again.expiresAt, { sessionId: 's', cursor: 'c1' })
          await starts('c2')
          expect(read(ken)).toEqual([])
          expect(openLines()).toEqual([])
          expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
        })
      })

      it('pushes a window what comes after its read, and nothing once its grant is removed', async () => {
        add('c1')
        await invite()
        const ken = await connect()
        await chatRead(ken)
        const line = watcher()
        add('c2')
        line.daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([{ type: CHAT_EVENTS, payload: { agentId: 'agent',
          events: [{ type: 'turn_started', payload: {} }, ...turn('c2').events] } }])
        await owner.manage('harness_share_remove', { agentId: 'agent', id: ken.grant.id })
        asked.length = 0
        add('c3')
        line.daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(1000)
        expect(read(ken)).toEqual([])
        expect(asked).toEqual([])
        expect(openLines()).toEqual([])
      })

      it('lets go of a window as it closes, and as the clock closes it expired', async () => {
        await invite(['ken@example.com', 'diego@example.com'])
        const ken = await connect(), diego = await connect('diego@example.com', 'observer:diego')
        await chatRead(ken)
        expect(openLines()).toHaveLength(1)
        await owner.receive(ken.id, 'observer_close', {})
        await vi.advanceTimersByTimeAsync(0)
        expect(openLines()).toEqual([])
        await chatRead(diego)
        expect(openLines()).toHaveLength(1)
        vi.setSystemTime(Date.now() + 31 * 86400_000)
        await vi.advanceTimersByTimeAsync(1000)
        await vi.advanceTimersByTimeAsync(0)
        expect(frames.findLast(f => f.id === diego.id)?.type).toBe('observer_closed')
        expect(openLines()).toEqual([])
      })

      it('answers a read unavailable when the mark it takes first cannot be read, and marks nothing', async () => {
        add('c1')
        unmarked()
        const ken = await connect()
        failing = true
        expect(await chatRead(ken)).toEqual([UNAVAILABLE])
        expect(markOf()).toBeNull()
        failing = false
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
      })

      // Chat is Claude Code's and Codex's alone (leader, D2a): another engine's agent is read for no mark and no page.
      it('refuses a read for an agent of another engine as unsupported, and asks the daemon nothing', async () => {
        add('c1')
        agents.get('agent')!.engine = 'opencode'
        await invite()
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([{ type: CHAT_PAGE, payload: { requestId: 'read', error: 'UNSUPPORTED' } }])
        expect(asked).toEqual([])
        expect(markOf()).toBeNull()
        expect(openLines()).toEqual([])
      })

      // A newest turn with no cursor (A6) gives no mark yet: nothing is shown, which is no failure of Harness's. The phone
      // says unavailable as "Update Harness on the owner's computer".
      it('answers a read an empty page while its mark finds no cursor, and marks it once one comes', async () => {
        sessions.s = [{ cursor: '', events: [{ type: 'user_message', payload: { content: 'ask' } }] }]
        unmarked()
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toBeNull()
        add('c1')
        expect(await chatRead(ken)).toEqual([EMPTY])
        expect(markOf()).toEqual({ sessionId: 's', cursor: 'c1' })
      })

      it('answers a page the daemon could not read as unavailable: a newest page lets go of the window, a page back keeps its live', async () => {
        add('c1')
        await invite()
        add('c2', 'c3')
        const ken = await connect()
        const [page] = await chatRead(ken)
        expect(page.payload.before).toBe('c2')
        failing = true
        expect(await chatRead(ken, { before: 'c2' })).toEqual([UNAVAILABLE])
        failing = false
        add('c4')
        watcher().daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([{ type: CHAT_EVENTS, payload: { agentId: 'agent', events: [STARTED, ...turn('c4').events] } }])
        failing = true
        expect(await chatRead(ken)).toEqual([UNAVAILABLE])
        expect(openLines()).toEqual([])
      })

      // Each read waits on the daemon behind every other guest's: one window sending many would hold them all.
      it('reads one page at a time for each window, refusing at once and reading nothing for any it sends meanwhile', async () => {
        add('c1')
        await invite()
        add('c2')
        const ken = await connect()
        asked.length = 0
        held = []
        for (let n = 0; n < 10; n++) await request(ken, CHAT_READ, { requestId: `read ${n}`, agentId: 'agent' })
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([...Array(9).keys()].map(n =>
          ({ type: CHAT_PAGE, payload: { requestId: `read ${n + 1}`, error: 'UNAVAILABLE' } })))
        expect(asked).toHaveLength(1)
        release()
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken).map(frame => [frame.type, frame.payload.requestId, words(frame.payload.events)]))
          .toEqual([[CHAT_PAGE, 'read 0', of('c2')]])
        // The page answered, the window reads again.
        const [page] = await chatRead(ken)
        expect(words(page.payload.events)).toEqual(of('c2'))
      })

      // Share hands a guest only cursors of 1-256 characters (chat.ts): any other is none it handed.
      it('answers a read whose before is no cursor an empty page, and asks the daemon nothing', async () => {
        add('c1')
        await invite()
        add('c2', 'c3')
        const ken = await connect()
        asked.length = 0
        for (const before of [5, '', 'x'.repeat(257), null]) expect(await chatRead(ken, { before })).toEqual([EMPTY])
        expect(asked).toEqual([])
      })

      // A later session than the mark's is live-only (A4), whatever it began as: the agent's row cannot tell one that began
      // empty from a resume holding older turns.
      it('reads a session the agent moved to after the mark live-only: none of the turns it held as the window opened', async () => {
        add('c1')
        await invite()
        sessions.s2 = [turn('d1'), turn('d2')]
        Object.assign(agents.get('agent')!, { sessionId: 's2', earlierSessionIds: ['s'] })
        const ken = await connect()
        expect(await chatRead(ken)).toEqual([EMPTY])
        sessions.s2.push(turn('d3'))
        watcher().daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([{ type: CHAT_EVENTS, payload: { agentId: 'agent', events: [STARTED, ...turn('d3').events] } }])
      })

      it('pushes nothing when the agent goes while a push reads a session it moved to', async () => {
        add('c1')
        await invite()
        const ken = await connect()
        await chatRead(ken)
        sessions.s2 = [turn('d1')]
        agents.get('agent')!.sessionId = 's2'
        held = []
        watcher().daemon.frame('agent_activity', WORKING)
        await vi.advanceTimersByTimeAsync(0)
        expect(held).toHaveLength(1)
        agents.delete('agent')
        release()
        await vi.advanceTimersByTimeAsync(0)
        expect(read(ken)).toEqual([])
      })

      describe('a guest\'s message', () => {
        const SAID = 'run the tests'
        /** A Chat message sealed in `observer_input`, as the guest's relay seals it, and every frame the guest got once
         *  Share answered it. */
        async function chatSend(client: Client, payload: Record<string, unknown> = {}) {
          await input(client, CHAT_SEND, { requestId: 'send', agentId: 'agent', content: SAID, ...payload })
          await vi.advanceTimersByTimeAsync(0)
          return read(client)
        }
        const answered = (outcome: Record<string, unknown>, requestId = 'send') =>
          ({ type: CHAT_SEND_RESULT, payload: { requestId, ...outcome } })
        /** Every message Share sent the daemon, on any tool connection. */
        const messages = () => links.flatMap(l => l.send.mock.calls.filter(([type]) => type === 'message').map(([, payload]) => payload))
        const chatMeasures = () => measure.mock.calls.filter(([name]) => name.startsWith('share_chat'))

        // A forged or late relay passes a view-only guest's message: the owner's daemon refuses it itself.
        it('refuses a view-only guest\'s message on the owner\'s daemon, in fixed words', async () => {
          const log = vi.spyOn(console, 'log').mockImplementation(() => {})
          try {
            await invite()
            const ken = await connect()
            expect(await chatSend(ken)).toEqual([answered({ error: 'VIEW_ONLY' })])
            expect(messages()).toEqual([])
            const lines = log.mock.calls.map(call => call.join(' '))
            expect(lines.filter(line => line === '[share] chat VIEW_ONLY')).toHaveLength(1)
            for (const line of lines) expect(line).not.toContain(SAID)
            expect(chatMeasures()).toEqual([['share_chat_refused']])
          } finally { log.mockRestore() }
        })

        it('refuses a link\'s viewer\'s message', async () => {
          const { link: shared } = await owner.manage('harness_share_link', { agentId: 'agent', visibility: 'public' }) as { link: { id: string } }
          const viewer = await handshake('observer:link', shared.id, { linkId: shared.id, email: '' })
          expect(await chatSend(viewer)).toEqual([answered({ error: 'NOT_ALLOWED' })])
          expect(messages()).toEqual([])
        })

        it('sends a write guest\'s message to the agent only while it holds control', async () => {
          await write()
          const ken = await connect()
          expect(await chatSend(ken)).toEqual([answered({ error: 'NOT_HELD' })])
          await take(ken)
          read(ken)
          expect(await chatSend(ken)).toEqual([answered({ ok: true })])
          expect(messages()).toEqual([{ agentId: 'agent', content: SAID }])
          // On a chat line, never on the write guests' own.
          expect(link.send.mock.calls.map(([type]) => type)).not.toContain('message')
          // The owner takes control back.
          link.daemon.frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } })
          read(ken)
          expect(await chatSend(ken, { requestId: 'again' })).toEqual([answered({ error: 'NOT_HELD' }, 'again')])
          expect(messages()).toHaveLength(1)
          expect(chatMeasures()).toEqual([['share_chat_refused'], ['share_chat_send'], ['share_chat_refused']])
        })

        it('refuses a message to an agent of another engine as unsupported', async () => {
          agents.get('agent')!.engine = 'opencode'
          await write()
          const ken = await connect()
          await take(ken)
          read(ken)
          expect(await chatSend(ken)).toEqual([answered({ error: 'UNSUPPORTED' })])
          expect(messages()).toEqual([])
          expect(asked).toEqual([])
        })

        it('answers a message Share could not hand the daemon as unavailable', async () => {
          await write()
          const ken = await connect()
          await take(ken)
          read(ken)
          // The chat line the message would open is refused.
          toolLink.mockRejectedValueOnce(new Error('Harness is not running.'))
          expect(await chatSend(ken)).toEqual([answered({ error: 'UNAVAILABLE' })])
          expect(messages()).toEqual([])
          expect(chatMeasures()).toEqual([['share_chat_refused']])
        })

        // The line a message goes on may still be opening as the owner takes the guest's control away: the message is
        // asked again as it opens, and goes only if the guest may still send.
        const takenAway: Array<{ name: string; change: (grantId: string) => Promise<unknown>; answer: unknown[] }> = [
          { name: 'its invitation is removed', answer: [],
            change: (id) => owner.manage('harness_share_remove', { agentId: 'agent', id }) },
          { name: 'its invitation is switched to Can view', answer: [answered({ error: 'VIEW_ONLY' })],
            change: () => owner.manage('harness_share_invite', { agentId: 'agent', emails: ['ken@example.com'], permission: 'read' }) },
          { name: 'the owner takes control back', answer: [answered({ error: 'NOT_HELD' })],
            change: async () => { link.daemon.frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } }) } },
        ]
        for (const { name, change, answer } of takenAway) {
          it(`sends no message once ${name} while its line opens`, async () => {
            await write()
            const ken = await connect()
            await take(ken)
            read(ken)
            const opens = toolLink.getMockImplementation()!
            let open!: () => void
            toolLink.mockImplementationOnce((daemon) => new Promise(resolve => { open = () => resolve(opens(daemon)) }))
            const sending = input(ken, CHAT_SEND, { requestId: 'send', agentId: 'agent', content: SAID })
            await vi.advanceTimersByTimeAsync(0)
            await change(ken.grant.id)
            read(ken)
            open()
            await sending
            await vi.advanceTimersByTimeAsync(0)
            expect(read(ken)).toEqual(answer)
            expect(messages()).toEqual([])
          })
        }

        // A revoke applies at once, though its turn waits on an earlier change's publish (#5035).
        it('refuses a message once its invitation is being removed, while an earlier change still publishes', async () => {
          const { dana, release } = await danaBehindAPublish()
          const removing = owner.manage('harness_share_remove', { agentId: 'agent', id: dana.grant.id })
          read(dana)
          expect(await chatSend(dana)).toEqual([answered({ error: 'VIEW_ONLY' })])
          expect(messages()).toEqual([])
          await release()
          await removing
        })

        it('closes a window whose message comes outside observer_input', async () => {
          await write()
          const ken = await connect()
          await take(ken)
          await request(ken, CHAT_SEND, { requestId: 'send', agentId: 'agent', content: SAID })
          expect(frames.at(-1)).toEqual({ id: ken.id, type: 'observer_closed', payload: { reason: 'Invalid observer message', retry: false } })
          expect(measure).toHaveBeenCalledWith('input_refused_outer')
          expect(messages()).toEqual([])
        })

        it('refuses a message that is blank, no words, too large or for another agent', async () => {
          await write()
          const ken = await connect()
          await take(ken)
          read(ken)
          const refused: Array<[Record<string, unknown>, string]> = [
            [{ content: '' }, 'INVALID'], [{ content: '   ' }, 'INVALID'], [{ content: 5 }, 'INVALID'],
            // Its JSON is 32 KiB and one byte, sealed past the guest's relay, which refuses it first (A2).
            [{ content: 'x'.repeat(32 * 1024 - 1) }, 'TOO_LARGE'],
            [{ agentId: 'other' }, 'NOT_ALLOWED'],
          ]
          for (const [payload, error] of refused) expect(await chatSend(ken, payload)).toEqual([answered({ error })])
          expect(messages()).toEqual([])
          // The longest that fits goes.
          expect(await chatSend(ken, { content: 'x'.repeat(32 * 1024 - 2) })).toEqual([answered({ ok: true })])
          expect(messages()).toHaveLength(1)
        })
      })
    })
  })

  describe('observers derived from the shared tabs\' rosters', () => {
    const KEY = 'A'.repeat(43) + '=', TAB = 'a'.repeat(24), DAY = 86400_000
    /** Bob (this account) asked for his harness `agent` on this machine in Alice's tab. */
    const ASKED = new Set([`${TAB}\nmachine\nagent`])
    /** A tab Alice owns, with Bob (this account) and Carol as members, and Bob's harness `agent` on this machine. */
    function tab(members = ['carol']): Roster {
      return { sharedTabId: TAB, version: 2, name: 'Launch',
        owner: { accountId: 'alice', email: 'alice@example.com', machineId: 'alice-mac', machinePublicKey: KEY }, leader: null,
        members: ['bob', ...members].map(id => ({ accountId: id, email: `${id}@example.com`, name: id, acceptedAt: '2026-10-15T00:00:00.000Z' })),
        harnesses: [{ accountId: 'bob', machineId: 'machine', machinePublicKey: KEY, agentId: 'agent', name: 'api', engine: 'codex' }],
        invites: [] }
    }
    /** Derive, and let what it published settle. */
    const derive = async () => { const result = await owner.manage('harness_share_rosters', {}); await owner.sync(); return result }
    const holding = (roster: Roster | null, consent: ReadonlySet<string> = ASKED) => { rosters.mockResolvedValue(roster && { accountId: 'bob', rosters: [roster], consent }) }
    const open = (grant: { id: string; recipientEmail: string }, id = 'observer:carol') =>
      owner.receive(id, 'observer_open', { shareId: grant.id, email: grant.recipientEmail, ephemeral: b64e(newEphemeral().pub) })
    const carolOf = () => store.all().find(g => g.recipientEmail === 'carol@example.com')!

    // The Swarm was deleted on 2026-11-14: what its rosters granted on this machine (`tab: super:<id>`) is wanted by no roster
    // now, and goes at the next derive, published as withdrawn; the shared tabs' grants and a person's own invitations stay.
    it('revokes what a Swarm\'s roster granted before it was deleted, and keeps every other grant', async () => {
      const grant = (email: string, tab: string) => ({ agentId: 'agent', email, tab, name: 'api', engine: 'codex', ownerPublicKey: KEY })
      const expiry = new Date(Date.now() + 10 * DAY).toISOString()
      store.derive('machine', [grant('old@example.com', 'super:old')], expiry, 0)
      store.invite({ machineId: 'machine', agentId: 'agent', recipientEmail: 'manual@example.com', name: 'Manual', engine: 'codex', ownerPublicKey: KEY, expiresAt: expiry })
      await owner.sync()
      publish.mockClear()
      holding(tab())
      expect(await derive()).toEqual({ invited: 2, revoked: 1 })
      const active = () => store.all().filter(g => !g.revoked).map(g => g.recipientEmail).sort()
      expect(active()).toEqual(['alice@example.com', 'carol@example.com', 'manual@example.com'])
      expect(publish.mock.calls.filter(call => call[0] === 'DELETE')).toHaveLength(1)
      expect(publish.mock.calls.every(call => !('superTabId' in ((call[2] ?? {}) as object)))).toBe(true)
      // Nothing to read the rosters from (signed out): nothing is revoked or sent.
      holding(null)
      publish.mockClear()
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
      expect(publish).not.toHaveBeenCalled()
    })

    // Revoking one waits on the rosters, which may be unreadable (signed out, a broken file) for as long as it lasts: until
    // then it lets nobody watch, at the open or after it.
    it('lets nobody watch on what a Swarm\'s roster granted, while it cannot be revoked yet', async () => {
      const expiry = new Date(Date.now() + 10 * DAY).toISOString()
      store.derive('machine', [{ agentId: 'agent', email: 'old@example.com', tab: 'super:old', name: 'api', engine: 'codex', ownerPublicKey: KEY }], expiry, 0)
      holding(null)
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
      const old = store.all().find(g => g.recipientEmail === 'old@example.com')!
      expect(old.revoked).toBe(false)
      await open(old, 'observer:old')
      expect(frames.at(-1)).toMatchObject({ id: 'observer:old', type: 'observer_closed', payload: { retry: false } })
    })

    it('derives a grant for every other account in the tab, publishes it, and lets that observer watch', async () => {
      holding(tab())
      expect(await derive()).toEqual({ invited: 2, revoked: 0 })
      expect(publish.mock.calls.map(c => [c[0], (c[2] as any).recipientEmail, (c[2] as any).name])).toEqual([
        ['PUT', 'alice@example.com', 'api'], ['PUT', 'carol@example.com', 'api']])
      expect(store.all().every(g => g.tab === TAB && !g.pending && g.ownerPublicKey === b64e(identity.pub))).toBe(true)
      await open(carolOf())
      expect(frames.at(-1)).toMatchObject({ id: 'observer:carol', type: 'observer_welcome' })
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
    })

    it('grants nothing for a member harness this machine never asked for, nor one listed again after it was taken out', async () => {
      holding(tab(), new Set())
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
      expect(store.all()).toEqual([])
      holding(tab())
      expect(await derive()).toEqual({ invited: 2, revoked: 0 })
      // Taken out by the member (the consent goes, messages/consentStore.ts), the owner listing it again grants nothing.
      holding(tab(), new Set())
      expect(await derive()).toEqual({ invited: 0, revoked: 2 })
    })

    it('closes a removed member\'s observer as soon as the roster changes, and unpublishes its grant', async () => {
      holding(tab())
      await derive()
      const grant = carolOf()
      await open(grant)
      holding(tab([]))
      void owner.manage('harness_share_rosters', {})
      await vi.advanceTimersByTimeAsync(1000)
      expect(frames.findLast(f => f.id === 'observer:carol')).toMatchObject({ type: 'observer_closed', payload: { reason: 'Access removed' } })
      expect(publish).toHaveBeenLastCalledWith('DELETE', `/api/harness-shares/${grant.id}`, undefined)
      expect(store.active(grant.id, 'carol@example.com', 'machine')).toBeNull()
      // Added back, the member gets the same grant again.
      holding(tab())
      expect(await derive()).toEqual({ invited: 1, revoked: 0 })
      expect(carolOf()).toMatchObject({ id: grant.id, revoked: false })
    })

    it('closes it at once even while a slow publish holds the owner\'s controls', async () => {
      holding(tab())
      await derive()
      await open(carolOf())
      let finish!: (result: { status: number; body: {} }) => void
      publish.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const inviting = invite(['dave@example.com'])
      await Promise.resolve()
      holding(tab([]))
      expect(await owner.manage('harness_share_rosters', {})).toEqual({ invited: 0, revoked: 1 })
      expect(frames.findLast(f => f.id === 'observer:carol')).toMatchObject({ type: 'observer_closed', payload: { reason: 'Access removed' } })
      finish({ status: 200, body: {} })
      await inviting
      await owner.sync()
      expect(publish).toHaveBeenCalledWith('DELETE', `/api/harness-shares/${carolOf().id}`, undefined)
    })

    it('derives once as Share starts, so a member removed while it was off loses the view without a nudge', async () => {
      holding(tab())
      const started = new HarnessShareOwner({ machineId: () => machineId, identity, grants: store, rosters,
        resolveAgent: id => agents.get(id), send, publish, terminals: {} as TerminalBackendCoordinator })
      try {
        await vi.advanceTimersByTimeAsync(0)
        expect(store.all().filter(g => g.tab === TAB && !g.revoked)).toHaveLength(2)
        expect(rosters).toHaveBeenCalled()
      } finally { await started.stop() }
    })

    it('revokes nothing when the rosters or the account cannot be read', async () => {
      holding(tab())
      await derive()
      await open(carolOf())
      holding(null)
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
      rosters.mockRejectedValueOnce(new Error('EIO'))
      expect(await derive()).toEqual({ invited: 0, revoked: 0 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(frames.findLast(f => f.id === 'observer:carol')?.type).toBe('observer_welcome')
      expect(store.all().filter(g => !g.revoked)).toHaveLength(2)
    })

    it('hides derived grants from the Share list, refuses to remove one, and ignores them for a private link', async () => {
      holding(tab())
      await derive()
      expect((await owner.manage('harness_share_list', { agentId: 'agent' })).shares).toEqual([])
      const grant = store.all()[0]
      expect(await owner.manage('harness_share_remove', { agentId: 'agent', id: grant.id })).toMatchObject({ error: 'INVITATION_NOT_FOUND' })
      expect(store.active(grant.id, grant.recipientEmail, 'machine')).not.toBeNull()
      const linked = new HarnessShareOwner({ machineId: () => machineId, identity, grants: store, rosters,
        collaboration: new HarnessCollaborationStore(join(root, 'collaboration.json')),
        resolveAgent: id => agents.get(id), send, publish, terminals: {} as TerminalBackendCoordinator })
      try {
        const { link } = await linked.manage('harness_share_link', { agentId: 'agent', visibility: 'private' }) as { link: { id: string } }
        // Watching the tab's harness is not an invitation to its private link.
        await linked.receive('observer:link', 'observer_open', { linkId: link.id, email: grant.recipientEmail, ephemeral: b64e(newEphemeral().pub) })
        expect(frames.at(-1)).toMatchObject({ id: 'observer:link', type: 'observer_closed' })
        // Turning the link off takes back the person's invitations, never the tab's.
        await linked.manage('harness_share_link', { agentId: 'agent', visibility: 'off' })
        expect(store.all().filter(g => !g.revoked)).toHaveLength(2)
      } finally { await linked.stop() }
    })

    it('derives again and renews on its 30 s clock, and closes a removed member there at the latest', async () => {
      holding(tab())
      await derive()
      await open(carolOf())
      vi.setSystemTime(Date.now() + 24 * DAY)
      publish.mockClear()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(publish.mock.calls.map(c => c[0])).toEqual(['PUT', 'PUT'])
      expect(Date.parse(store.all()[0].expiresAt)).toBeGreaterThan(Date.now() + 29 * DAY)
      expect(frames.findLast(f => f.id === 'observer:carol')?.type).toBe('observer_welcome')
      holding(tab([]))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(frames.findLast(f => f.id === 'observer:carol')?.type).toBe('observer_closed')
      // A derivation that fails outright still publishes what waits.
      vi.spyOn(store, 'derive').mockImplementationOnce(() => { throw new Error('Disk full') })
      store.invite({ machineId: 'machine', agentId: 'agent', recipientEmail: 'dave@example.com', name: 'api', engine: 'codex',
        ownerPublicKey: carolOf().ownerPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString() })
      publish.mockClear()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(publish).toHaveBeenCalledWith('PUT', expect.any(String), expect.objectContaining({ recipientEmail: 'dave@example.com' }))
    })

    it('runs one tick derivation at a time: a tick finding one still waiting starts no other', async () => {
      holding(tab())
      await derive()
      let release!: () => void
      rosters.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ accountId: 'bob', rosters: [tab()], consent: ASKED }) }))
      rosters.mockClear()
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(rosters).toHaveBeenCalledTimes(1)
      release()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(rosters).toHaveBeenCalledTimes(2)
    })

    it('tries a refused grant again on a roster change, and from the clock at most hourly', async () => {
      publish.mockResolvedValue({ status: 403, body: { error: { message: 'This machine is not available to share.' } } })
      holding(tab())
      await derive()
      expect(carolOf()).toMatchObject({ publicationError: 'This machine is not available to share.', failedAt: Date.now() })
      publish.mockClear()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(publish).not.toHaveBeenCalled()
      // A nudge tries every refused grant again.
      await derive()
      expect(publish).toHaveBeenCalledTimes(2)
      publish.mockClear()
      publish.mockResolvedValue({ status: 200, body: {} })
      // The clock does, once the refusal is an hour old.
      await vi.advanceTimersByTimeAsync(3600_000)
      expect(publish).toHaveBeenCalledTimes(2)
      expect(carolOf()).toMatchObject({ publicationError: null, pending: false })
    })

    it('still takes access away when this machine\'s key cannot be read, and derives nothing without rosters', async () => {
      let keyed = false
      const key = { publicKey: vi.fn(async () => { if (!keyed) throw new Error('no gateway'); return identity.pub }), signWelcome: vi.fn() }
      const keyless = new HarnessShareOwner({ machineId: () => machineId, key, grants: store, rosters,
        resolveAgent: id => agents.get(id), send, publish, terminals: {} as TerminalBackendCoordinator })
      try {
        holding(tab())
        expect(await keyless.manage('harness_share_rosters', {})).toEqual({ invited: 0, revoked: 0 })
        keyed = true
        expect(await keyless.manage('harness_share_rosters', {})).toEqual({ invited: 2, revoked: 0 })
        keyed = false
        holding(tab([]))
        expect(await keyless.manage('harness_share_rosters', {})).toEqual({ invited: 0, revoked: 1 })
        expect(store.all().find(g => g.recipientEmail === 'alice@example.com')).toMatchObject({ revoked: false })
      } finally { await keyless.stop() }
      const plain = new HarnessShareOwner({ machineId: () => machineId, identity, grants: store,
        resolveAgent: id => agents.get(id), send, publish, terminals: {} as TerminalBackendCoordinator })
      try { expect(await plain.manage('harness_share_rosters', {})).toEqual({ invited: 0, revoked: 0 }) } finally { await plain.stop() }
    })
  })
})
