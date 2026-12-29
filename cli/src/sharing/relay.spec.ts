import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthSessionManager } from '../lib/authRefresh.js'
import { b64e, newIdentity } from '../lib/e2ee/core.js'
import { ownerHandshake } from './crypto.js'
const state = vi.hoisted(() => ({ sockets: [] as any[], stop: vi.fn(), liveness: undefined as any }))
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebSocket extends EventEmitter {
    static OPEN = 1
    readyState = 1
    send = vi.fn()
    terminate = vi.fn(() => { this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0)) })
    constructor(...args: unknown[]) { super(); state.sockets.push(this); (this as any).args = args }
  }
  return { WebSocket: FakeWebSocket }
})
vi.mock('../lib/wsLiveness.js', () => ({ BACKEND_IDLE_DEADLINE_MS: 75_000, watchSocketLiveness: (_ws: unknown, opts: unknown) => { state.liveness = opts; return { stop: state.stop } } }))
import { HarnessShareRelay, RELAY_MESSAGES_PER_SECOND, SharingEndedError } from './relay.js'
import { VERSION } from '../version.js'
import { SHARE_REQUEST_TYPES, SHARE_RESULT_TYPES } from './protocol.js'
import { decodeTerminalLocal, encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
/** Another program's words: one long, odd message with markup and a stack line (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
describe('recipient relay', () => {
  const identity = newIdentity()
  const share = { id: 'share', agentId: 'agent', name: 'Demo', engine: null,
    ownerPublicKey: b64e(identity.pub), expiresAt: new Date(Date.now() + 100000).toISOString() }
  let relay: HarnessShareRelay
  let account: string
  let tokens: ReturnType<typeof vi.fn<() => Promise<string>>>
  let discover: ReturnType<typeof vi.fn<() => Promise<any[]>>>
  let sink: { sendFrame: ReturnType<typeof vi.fn>; sendBinary: ReturnType<typeof vi.fn> }, closed: ReturnType<typeof vi.fn<(code: number, reason: string) => void>>
  beforeEach(() => {
    vi.useFakeTimers(); state.sockets = []; state.stop.mockReset()
    sink = { sendFrame: vi.fn(() => true), sendBinary: vi.fn(() => true) }; closed = vi.fn()
    discover = vi.fn(async () => [{ machineId: 'machine', shares: [share] }])
    account = 'first'
    tokens = vi.fn(async () => 'signed-in-token')
    relay = new HarnessShareRelay({ accessToken: tokens } as unknown as AuthSessionManager,
      'ws://localhost:1234/', 'prod', discover, () => account)
  })
  afterEach(() => { relay.close(); vi.useRealTimers() })
  async function begin() {
    const count = state.sockets.length
    const pending = relay.acquire('machine', 'share', sink as never, closed)
    // Its socket opens once the share is found: wait for that, however many steps it takes.
    for (let i = 0; i < 100 && state.sockets.length === count; i++) await Promise.resolve()
    const ws = state.sockets.at(-1)
    ws.emit('open')
    return { pending, ws }
  }
  function frame(ws: any, type: string, payload: unknown = {}) { ws.emit('message', Buffer.from(JSON.stringify({ type, payload }))) }
  /** A window opened on the share; `said` is what the owner's welcome adds to its handshake, as owner.ts sends it. */
  async function ready(said: Record<string, unknown> = { input: true }) {
    const { pending, ws } = await begin()
    frame(ws, 'observer_connected')
    const hello = JSON.parse(ws.send.mock.calls[0][0])
    const owner = ownerHandshake(identity, 'machine', 'share', hello.payload.ephemeral)
    frame(ws, 'observer_welcome', { ...owner.welcome, ...said })
    // What the relay sent the owner since the last look, opened as the owner opens it: in order, each once.
    let read = ws.send.mock.calls.length
    const sent = (): { outer: string; frame: any }[] => ws.send.mock.calls.slice(read).map(([raw]: [string]) => {
      read++
      const packet = JSON.parse(raw)
      return { outer: packet.type, frame: owner.cipher.open(packet.payload) as any }
    })
    return { session: await pending, ws, owner, sent }
  }
  const STREAM = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222'
  /** The account's list now says the invitation lets it type. */
  function invitedToWrite() { discover.mockResolvedValue([{ machineId: 'machine', shares: [{ ...share, permission: 'write' }] }]) }
  const key = (seq: number, streamId = STREAM): TerminalBinaryClear =>
    ({ kind: TerminalBinaryKind.input, streamId, seq, bytes: Buffer.from(`k${seq}`), compressed: false })
  /** A frame that crosses whole, as the owner's local API takes it: one piece. */
  const sealedBytes = (clear: TerminalBinaryClear) =>
    ({ type: 'binary', payload: { bytes: Buffer.from(encodeTerminalLocal(clear)!).toString('base64'), piece: 0, pieces: 1 } })
  const unsealedBytes = (frame: any) => decodeTerminalLocal(Buffer.from(frame.payload.bytes, 'base64'))!
  /** The pieces' bytes, joined in the order they left. */
  const joined = (frames: any[]) => Buffer.concat(frames.map(frame => Buffer.from(frame.payload.bytes, 'base64')))
  const paste = (length: number, extra: Partial<TerminalBinaryClear> = {}): TerminalBinaryClear =>
    ({ kind: TerminalBinaryKind.paste, streamId: STREAM, seq: 0, bytes: Buffer.alloc(length, 'x'), compressed: false, ...extra })
  it('uses the account token and exact grant, authenticates the owner, and decrypts terminal/viewer output', async () => {
    const { session, ws, owner } = await ready()
    // It says it is a daemon's relay, and which CLI (WebSocket roadmap Phase 0).
    expect(ws.args).toEqual([`ws://localhost:1234/api/observer-ws?share=share&autonomousEnv=prod&client=relay&v=${encodeURIComponent(VERSION)}`,
      ['signed-in-token'], expect.any(Object)])
    expect(sink.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: true, chat: false } })
    await session.send({ type: 'terminal_open', payload: { agentId: 'agent' } })
    const packet = JSON.parse(ws.send.mock.calls.at(-1)[0])
    expect(packet.type).toBe('observer_frame')
    expect(owner.cipher.open(packet.payload)).toEqual({ type: 'terminal_open', payload: { agentId: 'agent' } })
    frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_binary', payload: { bytes: Buffer.from('output').toString('base64') } }))
    expect(sink.sendBinary).toHaveBeenCalledWith(Buffer.from('output'))
    frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_viewer', payload: { state: 'live', data: 'pixels' } }))
    expect(sink.sendFrame).toHaveBeenCalledWith({ type: 'observer_viewer', payload: { state: 'live', data: 'pixels' } })
    frame(ws, 'unrelated_broadcast')
    ws.emit('error', new Error('socket closing'))
    frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_binary', payload: { bytes: 5 } }))
    expect(sink.sendBinary).toHaveBeenCalledTimes(1)
    await session.sendBinary({} as never)
    session.detach()
    expect(state.stop).toHaveBeenCalled(); expect(closed).not.toHaveBeenCalled()
    const count = ws.send.mock.calls.length
    await session.send({ type: 'terminal_alive' })
    expect(ws.send).toHaveBeenCalledTimes(count)
  })
  it('never forwards the daemon-local device notices a share owner sends', async () => {
    const { ws, owner } = await ready()
    sink.sendFrame.mockClear()
    for (const type of ['device_key_added', 'device_key_removed', 'device_conflict', 'device_keys_changed']) {
      frame(ws, 'observer_frame', owner.cipher.seal({ type, payload: { pub: 'x' } }))
    }
    expect(sink.sendFrame).not.toHaveBeenCalled()
    frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_viewer', payload: { state: 'live' } }))
    expect(sink.sendFrame).toHaveBeenCalledTimes(1)
  })
  it('refuses unpublished or wrong-machine grants before opening a socket', async () => {
    discover.mockResolvedValue([])
    await expect(relay.acquire('machine', 'share', sink as never, closed)).rejects.toBeInstanceOf(SharingEndedError)
    discover.mockResolvedValue([{ machineId: 'machine', shares: [] }])
    await expect(relay.acquire('machine', 'share', sink as never, closed)).rejects.toThrow('expired')
    expect(state.sockets).toHaveLength(0)
  })
  it('rejects input, resizing, generic RPCs and grant-management commands on the recipient side', async () => {
    const { session, ws } = await ready()
    const count = ws.send.mock.calls.length
    // A shared agent's Chat is the window's own pair of requests to the owner (#5676), tested on its own below.
    const managing = [...SHARE_REQUEST_TYPES].filter(type => !type.startsWith('observer_chat_'))
    for (const type of ['terminal_input', 'terminal_resize', 'terminal_paste', 'agent_delete', ...managing]) {
      await session.send({ type, payload: { requestId: type } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${type}_result`, payload: { requestId: type, error: 'VIEW_ONLY' } })
    }
    await session.send({ type: 'unknown' })
    expect(ws.send).toHaveBeenCalledTimes(count)
    expect(SHARE_RESULT_TYPES).toEqual(new Set([...SHARE_REQUEST_TYPES].map(type => `${type}_result`)))
  })
  it('distinguishes revocation from owner disconnects and ignores sends after a transport closes', async () => {
    const first = await ready()
    first.ws.emit('close', 4403, Buffer.from('Access removed'))
    expect(closed).toHaveBeenCalledWith(4403, 'SHARING_ENDED')
    first.ws.readyState = 3
    await first.session.send({ type: 'terminal_alive' })
    const second = await ready()
    second.ws.emit('close', 1006, Buffer.alloc(0))
    expect(closed).toHaveBeenLastCalledWith(1012, 'OWNER_OFFLINE')
    const third = await ready()
    frame(third.ws, 'observer_closed', { reason: 'Owner disconnected', retry: true })
    expect(closed).toHaveBeenLastCalledWith(1012, 'OWNER_OFFLINE')
    const fourth = await ready()
    frame(fourth.ws, 'observer_closed')
    expect(closed).toHaveBeenLastCalledWith(4403, 'SHARING_ENDED')
  })
  it('a close says a relay code, never the words it came with (#5366)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cases: [(ws: any) => void, [number, string]][] = [
      [ws => ws.emit('close', 4403, Buffer.from(OUTSIDE)), [4403, 'SHARING_ENDED']],
      [ws => ws.emit('close', 1006, Buffer.alloc(0)), [1012, 'OWNER_OFFLINE']],
      [ws => frame(ws, 'observer_closed', { reason: OUTSIDE, retry: true }), [1012, 'OWNER_OFFLINE']],
      // The owner's own words (owner.ts) are read only to tell which code it is.
      [ws => frame(ws, 'observer_closed', { reason: 'Access removed' }), [4403, 'ACCESS_REMOVED']],
      [ws => frame(ws, 'observer_closed', { reason: OUTSIDE }), [4403, 'SHARING_ENDED']],
    ]
    for (const [event, said] of cases) {
      const { ws } = await ready()
      event(ws)
      expect(closed).toHaveBeenLastCalledWith(...said)
    }
    const seen = JSON.stringify([closed.mock.calls, sink.sendFrame.mock.calls, log.mock.calls, warn.mock.calls, error.mock.calls])
    expect(seen).not.toContain('OUTSIDE-WORDS-5366')
  })
  it('fails closed on forged identity, malformed frames, and replayed ciphertext', async () => {
    const first = await begin()
    const rejected = expect(first.pending).rejects.toThrow('identity')
    frame(first.ws, 'observer_welcome', { ephemeral: 'forged', signature: 'forged' }); await rejected
    const second = await ready()
    frame(second.ws, 'observer_frame', { __e2e: {} })
    expect(closed).toHaveBeenLastCalledWith(1011, 'Shared harness verification failed')
    const third = await ready()
    third.ws.emit('message', Buffer.from('not JSON'))
    expect(closed).toHaveBeenLastCalledWith(1011, 'The shared harness identity could not be verified.')
    const fourth = await ready()
    const packet = fourth.owner.cipher.seal({ type: 'terminal_output', payload: {} })
    frame(fourth.ws, 'observer_frame', packet); frame(fourth.ws, 'observer_frame', packet)
    expect(closed).toHaveBeenLastCalledWith(1011, 'Shared harness verification failed')
  })
  it('bounds handshake time and releases failures before admission', async () => {
    const first = await begin()
    const timed = expect(first.pending).rejects.toThrow('not responding')
    await vi.advanceTimersByTimeAsync(15_000); await timed
    const second = await begin(); const error = expect(second.pending).rejects.toThrow('Could not connect')
    second.ws.emit('error', new Error('offline')); await error
    const third = await begin(); const revoked = expect(third.pending).rejects.toThrow('SHARING_ENDED')
    frame(third.ws, 'observer_closed'); await revoked
    const fourth = await begin(); const offline = expect(fourth.pending).rejects.toThrow('OWNER_OFFLINE')
    fourth.ws.emit('close', 1006, Buffer.alloc(0)); await offline
  })
  it('before admission, a close rejects with a code (#5366)', async () => {
    const said = async (event: (ws: any) => void) => {
      const { pending, ws } = await begin()
      const caught = pending.catch((error: unknown) => error)
      event(ws)
      return ((await caught) as Error).message
    }
    expect(await said(ws => ws.emit('close', 4403, Buffer.from(OUTSIDE)))).toBe('SHARING_ENDED')
    expect(await said(ws => ws.emit('close', 1006, Buffer.alloc(0)))).toBe('OWNER_OFFLINE')
    expect(await said(ws => frame(ws, 'observer_closed', { reason: OUTSIDE }))).toBe('SHARING_ENDED')
    // The owner's machine went away for now: a retry, not the end of the sharing.
    expect(await said(ws => frame(ws, 'observer_closed', { reason: OUTSIDE, retry: true }))).toBe('OWNER_OFFLINE')
    // Access removed rejects as the window is told: the same code for both.
    expect(await said(ws => frame(ws, 'observer_closed', { reason: 'Access removed' }))).toBe('ACCESS_REMOVED')
    expect(JSON.stringify(closed.mock.calls)).not.toContain('OUTSIDE-WORDS-5366')
  })

  it('says out loud when the liveness watcher is the one that gave up', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { pending } = await begin()
    pending.catch(() => {}) // afterEach closes the relay, which rejects this handshake
    state.liveness.onIdle(80_000)
    expect(log).toHaveBeenCalledWith('[sharing] a shared harness\'s link: no traffic for 80s — terminating')
    // A wake can end the socket too, and never reaches onIdle (wsLiveness.ts, the wake branch).
    state.liveness.onWake(90_000, true)
    expect(log).toHaveBeenCalledWith('[sharing] a shared harness\'s link woke after 90s asleep — giving up on the link')
    state.liveness.onWake(50_000, false)
    expect(log).toHaveBeenCalledWith('[sharing] a shared harness\'s link woke after 50s asleep — re-probing')
    // Fixed words: never the owner's machine, nor a part of its id (#5592 security review).
    expect(log.mock.calls.flat().join('\n')).not.toMatch(/machine/)
    log.mockRestore()
  })

  // #5035: a Can control invitation. The guest's own daemon seals the window's input as `observer_input`, the one outer
  // frame the server passes only for a live write share; the owner's Share checks the grant again on every one.
  describe('a write share', () => {
    it('tells the window it may type only when the list says write', async () => {
      invitedToWrite()
      await ready()
      expect(sink.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: false, chat: false } })
      discover.mockResolvedValue([{ machineId: 'machine', shares: [{ ...share, id: 'read', permission: 'read' }] }])
      relay.acquire('machine', 'read', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      const ws = state.sockets.at(-1)
      ws.emit('open'); frame(ws, 'observer_connected')
      frame(ws, 'observer_welcome', { ...ownerHandshake(identity, 'machine', 'read', JSON.parse(ws.send.mock.calls[0][0]).payload.ephemeral).welcome,
        input: true })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: true, chat: false } })
    })

    // An owner from before #5035 closes the guest at its first observer_input: input goes only to an owner whose welcome
    // says it reads it.
    it('stays read only on a write share whose owner does not say it reads input', async () => {
      invitedToWrite()
      const { session, ws } = await ready({})
      expect(sink.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: true, chat: false } })
      const count = ws.send.mock.calls.length
      await session.send({ type: 'terminal_open', payload: { requestId: 'take', agentId: 'agent', takeover: true } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { requestId: 'take', code: 'VIEW_ONLY' } })
      await session.send({ type: 'terminal_scroll', payload: { requestId: 'scroll', streamId: STREAM, direction: 'up', lines: 1 } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_scroll_result', payload: { requestId: 'scroll', error: 'VIEW_ONLY' } })
      await session.sendBinary(key(0))
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
    })

    it('seals resizing and scrolling as observer_input, and the rest as observer_frame', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const frames = [
        { type: 'terminal_resize', payload: { requestId: 'r', streamId: STREAM, cols: 80, rows: 24 } },
        { type: 'terminal_scroll', payload: { requestId: 's', streamId: STREAM, lines: -3 } },
        { type: 'terminal_alive', payload: { streamId: STREAM } },
        { type: 'observer_comment_post', payload: { requestId: 'c', text: 'hi' } },
      ]
      for (const frame of frames) await session.send(frame)
      // Keystrokes, pastes and an upload's chunks are binary; as JSON they are refused, as everything off the list is.
      for (const type of ['binary', 'terminal_input', 'terminal_paste', 'terminal_paste_file', 'agent_delete']) {
        await session.send({ type, payload: { requestId: type, bytes: 'aGk=' } })
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${type}_result`, payload: { requestId: type, error: 'VIEW_ONLY' } })
      }
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([
        { outer: 'observer_input', frame: frames[0] }, { outer: 'observer_input', frame: frames[1] },
        { outer: 'observer_frame', frame: frames[2] }, { outer: 'observer_frame', frame: frames[3] },
      ])
    })

    // #5035, answer 3: an open with no key is every open an older Desktop sends, and the owner reads it on the read
    // path; the relay never adds the key, so an old Desktop behind a new guest CLI stays read only.
    it('forwards the window\'s takeover key as sent', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const watching = { type: 'terminal_open', payload: { requestId: 'a', agentId: 'agent', takeover: false } }
      const keyless = { type: 'terminal_open', payload: { requestId: 'b', agentId: 'agent' } }
      const taking = { type: 'terminal_open', payload: { requestId: 'c', agentId: 'agent', takeover: true } }
      for (const frame of [watching, keyless, taking]) await session.send(frame)
      await vi.advanceTimersByTimeAsync(1000)
      const [first, second, third] = sent()
      expect(first).toEqual({ outer: 'observer_frame', frame: watching })
      expect(second).toEqual({ outer: 'observer_frame', frame: keyless })
      expect(Object.keys(second.frame.payload)).toEqual(['requestId', 'agentId'])
      expect(third).toEqual({ outer: 'observer_input', frame: taking })
    })

    it('refuses Take control, resizing, scrolling, keystrokes, pastes and uploads on a read share', async () => {
      const { session, ws } = await ready()
      const count = ws.send.mock.calls.length
      await session.send({ type: 'terminal_open', payload: { requestId: 'take', agentId: 'agent', takeover: true } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { requestId: 'take', code: 'VIEW_ONLY' } })
      for (const type of ['terminal_resize', 'terminal_scroll', 'terminal_chunked_upload_begin', 'terminal_chunked_upload_cancel']) {
        await session.send({ type, payload: { requestId: type, streamId: STREAM, uploadKind: 'file', totalBytes: 3, filename: 'a.txt' } })
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${type}_result`, payload: { requestId: type, error: 'VIEW_ONLY' } })
      }
      const told = sink.sendFrame.mock.calls.length
      await session.sendBinary(key(0))
      await session.sendBinary(paste(100 * 1024))
      await session.sendBinary({ ...key(2), kind: TerminalBinaryKind.imagePaste })
      await session.sendBinary({ ...key(3), kind: TerminalBinaryKind.pasteFile })
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      expect(sink.sendFrame).toHaveBeenCalledTimes(told)
    })

    it('seals a write guest\'s keystrokes and pastes as observer_input', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const typed = { ...key(0), tabId: 'tab-1' }
      const pasted: TerminalBinaryClear = { kind: TerminalBinaryKind.paste, streamId: STREAM, seq: 0, bytes: Buffer.from('pasted text'), compressed: false }
      await session.sendBinary(typed)
      await session.sendBinary(pasted)
      await vi.advanceTimersByTimeAsync(1000)
      const out = sent()
      expect(out).toEqual([{ outer: 'observer_input', frame: sealedBytes(typed) }, { outer: 'observer_input', frame: sealedBytes(pasted) }])
      expect(unsealedBytes(out[1].frame)).toEqual({ ...pasted, bytes: Uint8Array.from(Buffer.from('pasted text')) })
    })

    // A write guest pastes as the owner does (#5035): up to the backend's 512 KiB a binary frame, the longest paste the
    // owner's own remote panes send, and refused past it as the backend refuses theirs, though its sixteen pieces of
    // 32,832 bytes could carry 1 KiB more.
    it('refuses a paste over 512 KiB with the owner\'s answer', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready()
      // The frame's 12 + 24 bytes of header and the longest tab's 1 + 128 leave this much of 512 KiB to the paste.
      const longest = 512 * 1024 - 12 - 24 - 1 - 128, tabId = 't'.repeat(128)
      await session.sendBinary(paste(longest + 1, { tabId }))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_transport_error', payload: { code: 'TERMINAL_BINARY_REJECTED' } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([])
      const told = sink.sendFrame.mock.calls.length
      await session.sendBinary(paste(longest, { tabId }))
      await vi.advanceTimersByTimeAsync(1000)
      const out = sent()
      expect(out).toHaveLength(16)
      expect(joined(out.map(({ frame }) => frame)).equals(Buffer.from(encodeTerminalLocal(paste(longest, { tabId }))!))).toBe(true)
      // Each piece stays under the server's 64 KiB a message once sealed.
      expect(Math.max(...ws.send.mock.calls.map(([raw]: [string]) => raw.length))).toBeLessThanOrEqual(64 * 1024)
      expect(sink.sendFrame).toHaveBeenCalledTimes(told)
    })

    it('sends no kind a window does not send up, and refuses a frame it cannot frame as the backend does', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const told = sink.sendFrame.mock.calls.length
      for (const kind of [TerminalBinaryKind.output, TerminalBinaryKind.keyframe, TerminalBinaryKind.sync, TerminalBinaryKind.browser]) {
        await session.sendBinary({ ...key(0), kind, cols: 80, rows: 24 })
      }
      expect(sink.sendFrame).toHaveBeenCalledTimes(told)
      await session.sendBinary(key(0, 'not-a-stream'))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_transport_error', payload: { code: 'TERMINAL_BINARY_REJECTED' } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([])
    })

    // Across the guest path, whose messages are at most 64 KiB, a binary frame goes in pieces of at most 32 KiB and 64
    // bytes, in order and at the relay's pace; the owner's Share joins them back into the frame the window sent.
    it('cuts a long paste into pieces that join byte for byte', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready()
      const times: number[] = []
      ws.send.mockImplementation(() => { times.push(Date.now()) })
      const long = paste(200 * 1024, { tabId: 'tab-1' })
      await session.sendBinary(long)
      await vi.advanceTimersByTimeAsync(1000)
      const out = sent()
      expect(out.map(({ outer, frame }) => [outer, frame.type, frame.payload.piece, frame.payload.pieces]))
        .toEqual([0, 1, 2, 3, 4, 5, 6].map(piece => ['observer_input', 'binary', piece, 7]))
      // 200 KiB and the frame's 12 + 24 + 1 + 5 bytes of header, 204,842 bytes: six pieces of 32,832 and 7850 bytes.
      expect(out.map(({ frame }) => Buffer.from(frame.payload.bytes, 'base64').length)).toEqual([...Array(6).fill(32_832), 7850])
      expect(joined(out.map(({ frame }) => frame)).equals(Buffer.from(encodeTerminalLocal(long)!))).toBe(true)
      // One message every 17 ms, as everything else the relay sends: 60 a second.
      expect(times.slice(1).map((at, n) => at - times[n])).toEqual(Array(6).fill(17))
    })

    // An image paste and a file or image drop take the owner's own chunked upload (#5035): its start, its 256 KiB
    // chunks and its cancel go as the window sends them, each chunk in pieces.
    it('sends an upload as the owner does', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const chunk = (kind: TerminalBinaryKind, seq: number, length: number): TerminalBinaryClear =>
        ({ kind, streamId: STREAM, seq, bytes: Buffer.alloc(length, seq + 1), compressed: false })
      const file = [chunk(TerminalBinaryKind.pasteFile, 0, 256 * 1024), chunk(TerminalBinaryKind.pasteFile, 1, 256 * 1024)]
      const begin = { type: 'terminal_chunked_upload_begin',
        payload: { streamId: STREAM, uploadKind: 'file', totalBytes: 512 * 1024, filename: 'notes.txt' } }
      const cancel = { type: 'terminal_chunked_upload_cancel', payload: { streamId: STREAM } }
      const image = { type: 'terminal_chunked_upload_begin', payload: { streamId: STREAM, uploadKind: 'image', totalBytes: 1000 } }
      const png = chunk(TerminalBinaryKind.imagePaste, 0, 1000)
      await session.send(begin)
      for (const frame of file) await session.sendBinary(frame)
      await session.send(cancel)
      await session.send(image)
      await session.sendBinary(png)
      await vi.advanceTimersByTimeAsync(2000)
      const out = sent()
      expect(out.every(({ outer }) => outer === 'observer_input')).toBe(true)
      const frames = out.map(({ frame }) => frame)
      expect(frames[0]).toEqual(begin)
      // A chunk and its frame's 12 + 24 bytes of header, 262,180 bytes: eight pieces of at most 32,832, not nine of 32 KiB.
      const pieces = (from: number) => frames.slice(from, from + 8)
      expect([...pieces(1), ...pieces(9)].map(({ payload }) => [payload.piece, payload.pieces]))
        .toEqual([...[...Array(8).keys()], ...[...Array(8).keys()]].map(piece => [piece, 8]))
      expect(joined(pieces(1)).equals(Buffer.from(encodeTerminalLocal(file[0])!))).toBe(true)
      expect(joined(pieces(9)).equals(Buffer.from(encodeTerminalLocal(file[1])!))).toBe(true)
      expect(frames.slice(17)).toEqual([cancel, image, sealedBytes(png)])
    })

    it('drops a frame\'s remaining pieces when the share stops being writable', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready()
      await session.sendBinary(paste(200 * 1024))
      // Two of its seven pieces have left.
      await vi.advanceTimersByTimeAsync(17)
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_closed', payload: { streamId: STREAM, code: 'WRITE_REMOVED' } }))
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent().map(({ frame }) => frame.payload.piece)).toEqual([0, 1])
    })

    it('counts pieces against the queue, and queues a frame whole or refuses it', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      const refused = { type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_INPUT_FAILED' } }
      // One keystroke leaves at once and 241 wait: a paste in 16 pieces would make 257, one in 15 makes 256. Fifteen
      // pieces of 32,832 bytes hold a paste of 492,444 and its frame's 36 bytes of header.
      for (let seq = 0; seq <= 241; seq++) void session.sendBinary(key(seq))
      await session.sendBinary(paste(492_445))
      expect(sink.sendFrame).toHaveBeenLastCalledWith(refused)
      const told = sink.sendFrame.mock.calls.length
      await session.sendBinary(paste(492_444))
      expect(sink.sendFrame).toHaveBeenCalledTimes(told)
      await session.sendBinary(key(242))
      expect(sink.sendFrame).toHaveBeenLastCalledWith(refused)
      await vi.advanceTimersByTimeAsync(10_000)
      const out = sent()
      expect(out.slice(0, 242).map(({ frame }) => unsealedBytes(frame).seq)).toEqual([...Array(242).keys()])
      expect(out.slice(242).map(({ frame }) => [frame.payload.piece, frame.payload.pieces])).toEqual([...Array(15).keys()].map(piece => [piece, 15]))
      expect(decodeTerminalLocal(joined(out.slice(242).map(({ frame }) => frame)))!.bytes).toHaveLength(492_444)
    })

    it('reads from then on once the owner removes write, and puts the list in doubt', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready()
      // Another code closes a stream and leaves the share as it was.
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_closed', payload: { streamId: STREAM, code: 'TERMINAL_TAKEN_OVER' } }))
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_closed' }))
      for (let seq = 0; seq < 3; seq++) await session.sendBinary(key(seq))
      const removed = { type: 'terminal_closed', payload: { streamId: STREAM, code: 'WRITE_REMOVED' } }
      frame(ws, 'observer_frame', owner.cipher.seal(removed))
      expect(sink.sendFrame).toHaveBeenLastCalledWith(removed)
      await vi.advanceTimersByTimeAsync(1000)
      // The keystrokes still queued would only be refused by the owner: they are not sent.
      expect(sent().map(({ frame }) => unsealedBytes(frame).seq)).toEqual([0])
      await session.send({ type: 'terminal_resize', payload: { requestId: 'r', streamId: STREAM } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_resize_result', payload: { requestId: 'r', error: 'VIEW_ONLY' } })
      await session.sendBinary(key(3))
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([])
      session.detach();
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    // The server drops input once the share no longer lets the guest type, and tells it once (backend observerWs.ts):
    // the owner never sees that input, so nothing else would answer a Take control in it.
    it('reads from then on once the server refuses its input, and answers the Take control it never passed', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready()
      const take = (requestId: string) => session.send({ type: 'terminal_open', payload: { requestId, agentId: 'agent', takeover: true } })
      await take('answered')
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_ready', payload: { requestId: 'answered', streamId: STREAM } }))
      await take('refused')
      // An error that names no request answers none.
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_error' }))
      await vi.advanceTimersByTimeAsync(1000)
      sink.sendFrame.mockClear()
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame.mock.calls).toEqual([[{ type: 'terminal_error', payload: { requestId: 'refused', code: 'VIEW_ONLY' } }]])
      await session.send({ type: 'terminal_resize', payload: { requestId: 'r', streamId: STREAM } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_resize_result', payload: { requestId: 'r', error: 'VIEW_ONLY' } })
      await session.sendBinary(key(0))
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent().map(({ frame }) => frame.payload.requestId)).toEqual(['answered', 'refused'])
      // Told again, it has nothing more to answer.
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame).toHaveBeenCalledTimes(2)
      session.detach();
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it('answers a Take control still waiting to leave when its input is refused, and never sends it', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready()
      await session.sendBinary(key(0))
      await session.send({ type: 'terminal_open', payload: { requestId: 'take', agentId: 'agent', takeover: true } })
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { requestId: 'take', code: 'VIEW_ONLY' } })
      const told = sink.sendFrame.mock.calls.length
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent().map(({ frame }) => frame.type)).toEqual(['binary'])
      expect(sink.sendFrame).toHaveBeenCalledTimes(told)
    })

    // The same wait, from the relay's own drop: a Take control still queued when the owner took Can control back.
    it('answers a Take control still waiting to leave when the owner removes write', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready()
      await session.sendBinary(key(0))
      await session.send({ type: 'terminal_open', payload: { requestId: 'take', agentId: 'agent', takeover: true } })
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_closed', payload: { streamId: STREAM, code: 'WRITE_REMOVED' } }))
      await vi.advanceTimersByTimeAsync(1000)
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { requestId: 'take', code: 'VIEW_ONLY' } })
      expect(sent().map(({ frame }) => frame.type)).toEqual(['binary'])
    })

    // The owner's word that the invitation is Can control now (owner.ts `tellWritable`, #5035): the window hears it at
    // once, as it hears WRITE_REMOVED, and not after the account's notice, which this daemon spreads over 10 s.
    const changed = (ws: any, owner: { cipher: { seal(frame: unknown): unknown } }) =>
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_share_changed', payload: {} }))
    it('reads the share again at once when the owner says it changed, and tells the window once it says write', async () => {
      const { ws, owner } = await ready()
      invitedToWrite()
      sink.sendFrame.mockClear()
      changed(ws, owner)
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledTimes(2)
      expect(sink.sendFrame.mock.calls).toEqual([[{ type: 'observer_share_changed', payload: {} }]])
      // The window opens again on the list just read, and types.
      sink.sendFrame.mockClear();
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
      expect(sink.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: false, chat: false } })
    })

    it('tells the window nothing while the list says read, and reads it once a window', async () => {
      const { ws, owner } = await ready()
      sink.sendFrame.mockClear()
      changed(ws, owner)
      changed(ws, owner)
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledTimes(2)
      expect(sink.sendFrame).not.toHaveBeenCalled()
    })

    // Share tells every window on the invitation at once: each read the whole list again.
    it('reads the share once for windows told at once, and tells each', async () => {
      const first = await ready(), second = await ready()
      invitedToWrite()
      sink.sendFrame.mockClear()
      changed(first.ws, first.owner)
      changed(second.ws, second.owner)
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledTimes(2)
      expect(sink.sendFrame.mock.calls).toEqual([[{ type: 'observer_share_changed', payload: {} }], [{ type: 'observer_share_changed', payload: {} }]])
    })

    it('never joins a read a window began before the owner said it changed', async () => {
      const { ws, owner } = await ready()
      // A window opening on a share the list does not hold reads it again, and that read has not ended.
      discover.mockImplementationOnce(() => new Promise(() => {}))
      relay.acquire('machine', 'other', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      invitedToWrite()
      sink.sendFrame.mockClear()
      changed(ws, owner)
      await vi.advanceTimersByTimeAsync(0)
      // It may say read: the owner's word reads the list again.
      expect(discover).toHaveBeenCalledTimes(3)
      expect(sink.sendFrame.mock.calls).toEqual([[{ type: 'observer_share_changed', payload: {} }]])
    })

    it('reads nothing for a window that types, or whose owner does not say it reads input', async () => {
      invitedToWrite()
      const typing = await ready(), older = await ready({})
      sink.sendFrame.mockClear()
      for (const { ws, owner } of [typing, older]) changed(ws, owner)
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledOnce()
      expect(sink.sendFrame).not.toHaveBeenCalled()
    })

    it('tells nothing when the list cannot be read, or once the window closed', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        const first = await ready(), second = await ready()
        invitedToWrite()
        discover.mockRejectedValueOnce(new Error('Shared harnesses are temporarily unavailable.'))
        sink.sendFrame.mockClear()
        changed(first.ws, first.owner)
        await vi.advanceTimersByTimeAsync(0)
        expect(log).toHaveBeenCalledWith('[sharing] a share its owner changed could not be read again (Error)')
        changed(second.ws, second.owner)
        second.session.detach()
        await vi.advanceTimersByTimeAsync(0)
        expect(discover).toHaveBeenCalledTimes(3)
        expect(sink.sendFrame).not.toHaveBeenCalled()
      } finally { log.mockRestore() }
    })

    // Review Focus 1 of the plan: key repeat, acks (up to one per 16 ms), resizing and more together can pass the
    // server's 120 messages a second, and the server then closes the guest.
    it('paces a burst under the server\'s bound', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready()
      const times: number[] = []
      ws.send.mockImplementation(() => { times.push(Date.now()) })
      const start = Date.now()
      // 250 keystrokes at once: one leaves, and the rest wait within the 256 that may.
      for (let seq = 0; seq < 250; seq++) {
        void session.sendBinary(key(seq))
        if (seq % 5 === 4) void session.send({ type: 'terminal_ack', payload: { streamId: seq % 10 === 4 ? STREAM : OTHER, seq } })
      }
      await vi.advanceTimersByTimeAsync(999)
      expect(times.length).toBeLessThanOrEqual(RELAY_MESSAGES_PER_SECOND)
      await vi.advanceTimersByTimeAsync(10_000)
      const out = sent()
      expect(out.filter(({ outer }) => outer === 'observer_input').map(({ frame }) => unsealedBytes(frame).seq)).toEqual([...Array(250).keys()])
      // The 50 acks: the latest of each stream, as the stream manager wants it.
      expect(out.filter(({ frame }) => frame.type === 'terminal_ack').map(({ frame }) => frame.payload))
        .toEqual([{ streamId: STREAM, seq: 244 }, { streamId: OTHER, seq: 249 }])
      // The server counts its own second from the first message it takes after its last second ended
      // (backend observerWs.ts), and closes past 120. The network's delay falls from 100 ms to none over the
      // burst, so later messages catch up with earlier ones, in order: no second of the server's passes 120.
      let windowStart = -Infinity, count = 0, arrived = -Infinity, most = 0
      for (const at of times) {
        arrived = Math.max(arrived, at + Math.max(0, 100 - (at - start) / 20))
        if (arrived - windowStart >= 1000) { windowStart = arrived; count = 0 }
        most = Math.max(most, ++count)
      }
      expect(most).toBeLessThanOrEqual(120)
    })

    // Review of #5035: at 100 a second, what a network pause of 500 ms held back landed at once, and a second of the
    // server's that began with it held 150; and scrolls and resizes, which never merged, filled the queue until the
    // window's input was refused.
    it('keeps a sustained burst of acks, scrolls and resizes under the server\'s bound, through a network pause', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready()
      const times: number[] = []
      ws.send.mockImplementation(() => { times.push(Date.now()) })
      const start = Date.now()
      // Four seconds of a trackpad and a window's edge dragged at once: every 8 ms an ack, a scroll and a resize. The
      // scroll turns each second.
      const turns = ['up', 'down', 'up', 'down']
      for (let tick = 0; tick < 500; tick++) {
        void session.send({ type: 'terminal_ack', payload: { streamId: STREAM, seq: tick } })
        void session.send({ type: 'terminal_scroll', payload: { streamId: STREAM, direction: turns[Math.floor(tick / 125)], lines: 1 } })
        void session.send({ type: 'terminal_resize', payload: { streamId: STREAM, resizeSeq: tick, cols: 80 + tick, rows: 24 } })
        await vi.advanceTimersByTimeAsync(8)
      }
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sink.sendFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'terminal_error' }))
      const out = sent().map(({ frame }) => frame)
      // Every line still goes, each turn of the scroll in its place, and the last size and the last ack go.
      const runs: { direction: string; lines: number }[] = []
      for (const { payload } of out.filter(frame => frame.type === 'terminal_scroll')) {
        if (runs.at(-1)?.direction === payload.direction) runs.at(-1)!.lines += payload.lines
        else runs.push({ direction: payload.direction, lines: payload.lines })
      }
      expect(runs).toEqual(turns.map(direction => ({ direction, lines: 125 })))
      expect(out.filter(frame => frame.type === 'terminal_resize').at(-1).payload).toMatchObject({ resizeSeq: 499, cols: 579 })
      expect(out.filter(frame => frame.type === 'terminal_ack').at(-1).payload.seq).toBe(499)
      // The network holds back what leaves during a 500 ms pause and hands it over at once at its end. The server counts
      // a second from the first message it takes after its last second ended (backend observerWs.ts), so any message
      // may begin one: wherever the pause falls, no second that begins with a message holds more than 120.
      for (let pause = 0; pause < 4000; pause += 100) {
        const arrived = times.map(at => at >= start + pause && at < start + pause + 500 ? start + pause + 500 : at)
        const most = Math.max(...arrived.map(from => arrived.filter(at => at >= from && at < from + 1000).length))
        expect(most, `a pause at ${pause} ms`).toBeLessThanOrEqual(120)
      }
    })

    it('refuses input past 256 queued, and an ack still takes the place of its stream\'s', async () => {
      invitedToWrite()
      const { session, sent } = await ready()
      // One leaves at once; 256 wait.
      for (let seq = 0; seq <= 256; seq++) void session.sendBinary(key(seq))
      await session.send({ type: 'terminal_ack', payload: { streamId: STREAM, seq: 1 } })
      expect(sink.sendFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'terminal_error' }))
      await session.sendBinary(key(257))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_INPUT_FAILED' } })
      await session.send({ type: 'terminal_open', payload: { requestId: 'take', agentId: 'agent', takeover: true } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { requestId: 'take', code: 'TERMINAL_INPUT_FAILED' } })
      await session.send({ type: 'terminal_resize', payload: { streamId: STREAM, cols: 80, rows: 24 } })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_INPUT_FAILED' } })
      await session.send({ type: 'terminal_ack', payload: { streamId: STREAM, seq: 2 } })
      await session.send({ type: 'terminal_close', payload: { streamId: STREAM } })
      await vi.advanceTimersByTimeAsync(10_000)
      const out = sent()
      expect(out.filter(({ outer }) => outer === 'observer_input')).toHaveLength(257)
      expect(out.slice(257).map(({ frame }) => frame)).toEqual([
        { type: 'terminal_ack', payload: { streamId: STREAM, seq: 2 } }, { type: 'terminal_close', payload: { streamId: STREAM } }])
    })

    it('closes a window that floods frames that are not input', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const { session, ws } = await ready()
      // One leaves at once; 512 wait.
      for (let n = 0; n <= 512; n++) void session.send({ type: 'terminal_alive', payload: { streamId: STREAM } })
      expect(closed).not.toHaveBeenCalled()
      await session.send({ type: 'terminal_alive', payload: { streamId: STREAM } })
      expect(closed).toHaveBeenCalledWith(1008, 'Too many messages for the shared harness.')
      expect(closed).toHaveBeenCalledOnce()
      expect(log).toHaveBeenCalledWith('[sharing] a window sent too many messages: closed')
      expect(ws.terminate).toHaveBeenCalled()
      const count = ws.send.mock.calls.length
      await vi.advanceTimersByTimeAsync(10_000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      log.mockRestore()
    })

    it('sends nothing it queued once the socket is closing', async () => {
      const { session, ws } = await ready()
      await session.send({ type: 'terminal_alive', payload: { streamId: STREAM } })
      await session.send({ type: 'terminal_alive', payload: { streamId: STREAM } })
      const count = ws.send.mock.calls.length
      ws.readyState = 2
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
    })
  })

  // #5676: a shared agent's Chat, read and sent through the same window. Its send is input, sealed in observer_input,
  // and the relay answers locally whatever the owner would never see.
  describe('a shared agent\'s Chat', () => {
    /** An owner's welcome that serves Chat (owner.ts adds `chat: true` beside `input: true`). */
    const CHAT = { input: true, chat: true }
    const AGENT = '33333333-3333-4333-8333-333333333333', REQUEST = '44444444-4444-4444-8444-444444444444'
    const chatSend = (requestId: string, content: unknown = 'hello') =>
      ({ type: 'observer_chat_send', payload: { requestId, agentId: AGENT, content } })
    /** Every Chat send result the window was told, in order. */
    const chatResults = () => sink.sendFrame.mock.calls.map(([told]) => told)
      .filter((told: any) => told.type === 'observer_chat_send_result')

    // The window's open says whether to ask at all (remoteWindows.ts): an owner from before #5676 says nothing of Chat.
    it('tells the window whether the owner serves Chat, as its welcome says it', async () => {
      await ready(CHAT)
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: true, chat: true } })
      relay.invalidate()
      await ready({ input: true, chat: 'yes' })
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'connected', payload: { machineId: 'machine', e2ee: false, readOnly: true, chat: false } })
    })

    it('passes a read share\'s Chat read sealed in observer_frame, and answers its send View only without sending it', async () => {
      const { session, ws, sent } = await ready(CHAT)
      const read = { type: 'observer_chat_read', payload: { requestId: 'read', agentId: AGENT, before: 'cursor-1' } }
      await session.send(read)
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([{ outer: 'observer_frame', frame: read }])
      const count = ws.send.mock.calls.length
      await session.send(chatSend('send'))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'send', error: 'VIEW_ONLY' } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
    })

    // A message whose JSON is 32 KiB, the bound both ends check, still fits the server's 64 KiB a message once sealed
    // and in base64: the backend closes the whole window past it.
    it('seals a write share\'s Chat send in observer_input, under the server\'s 64 KiB at its bound', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready(CHAT)
      // Its JSON, quotes included, is exactly 32,768 bytes.
      const send = chatSend(REQUEST, 'x'.repeat(32 * 1024 - 2))
      await session.send(send)
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([{ outer: 'observer_input', frame: send }])
      expect(Buffer.byteLength(ws.send.mock.calls.at(-1)[0], 'utf8')).toBeLessThan(65_536)
      expect(chatResults()).toEqual([])
    })

    // An owner from before #5676 would close the whole window at a Chat send inside observer_input: without its
    // welcome's word, neither request leaves, on either kind of share.
    it('answers both Chat requests Unsupported, and sends nothing, when the owner\'s welcome does not say chat', async () => {
      for (const permission of ['read', 'write']) {
        discover.mockResolvedValue([{ machineId: 'machine', shares: [{ ...share, permission }] }])
        relay.invalidate()
        const { session, ws } = await ready({ input: true, chat: 'yes' })
        const count = ws.send.mock.calls.length
        await session.send({ type: 'observer_chat_read', payload: { requestId: 'read', agentId: AGENT } })
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_read_result', payload: { requestId: 'read', error: 'UNSUPPORTED' } })
        await session.send(chatSend('send'))
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'send', error: 'UNSUPPORTED' } })
        await vi.advanceTimersByTimeAsync(1000)
        expect(ws.send, permission).toHaveBeenCalledTimes(count)
        session.detach()
      }
    })

    // Review Focus 5: a 100 KB paste in the guest's composer is refused here, and the window stays open.
    it('answers a Chat send past 32 KiB Too large, never sends it, and keeps the window open', async () => {
      invitedToWrite()
      const { session, ws } = await ready(CHAT)
      const count = ws.send.mock.calls.length
      await session.send(chatSend('over', 'x'.repeat(32 * 1024 - 1)))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'over', error: 'TOO_LARGE' } })
      await session.send(chatSend('paste', 'x'.repeat(100_000)))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'paste', error: 'TOO_LARGE' } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      expect(closed).not.toHaveBeenCalled()
      expect(ws.terminate).not.toHaveBeenCalled()
    })

    // What the owner would refuse INVALID is refused here too: a content that is no text can be past the server's 64 KiB
    // a message, which closes the whole window.
    it('answers a Chat send whose content is no text Invalid, never sends it, and keeps the window open', async () => {
      invitedToWrite()
      const { session, ws } = await ready(CHAT)
      const count = ws.send.mock.calls.length
      for (const content of ['', ' \n\t', 42, null, ['x'.repeat(60_000)], { text: 'x'.repeat(60_000) }]) {
        await session.send(chatSend('bad', content))
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'bad', error: 'INVALID' } })
      }
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      expect(closed).not.toHaveBeenCalled()
    })

    it('answers a Chat request whose request or agent id is no string of at most 128 characters Invalid, and never sends it', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready(CHAT)
      const count = ws.send.mock.calls.length
      const long = 'x'.repeat(129)
      for (const type of ['observer_chat_read', 'observer_chat_send']) {
        for (const requestId of [7, long, undefined, { id: 'r' }]) {
          await session.send({ type, payload: { requestId, agentId: AGENT, content: 'hello' } })
          // An id it would not take is not carried back.
          expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${type}_result`, payload: { error: 'INVALID' } })
          expect(sink.sendFrame.mock.lastCall![0].payload).not.toHaveProperty('requestId')
        }
        for (const agentId of [undefined, 5, long, [AGENT]]) {
          await session.send({ type, payload: { requestId: 'bad', agentId, content: 'hello' } })
          expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${type}_result`, payload: { requestId: 'bad', error: 'INVALID' } })
        }
      }
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      // At the bound, both leave.
      const edge = 'x'.repeat(128)
      await session.send({ type: 'observer_chat_read', payload: { requestId: edge, agentId: edge } })
      await session.send({ type: 'observer_chat_send', payload: { requestId: edge, agentId: edge, content: 'hello' } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent().map(({ frame }) => frame.type)).toEqual(['observer_chat_read', 'observer_chat_send'])
    })

    // The server closes the whole window at a message past 64 KiB (backend observerWs.ts). A Chat message's own bound
    // leaves its other fields free, and a read's or any other frame's have none: each is measured whole before it is
    // sealed.
    it('answers any frame whose JSON is past 47 KiB Too large before sealing it, and seals one at the bound under 64 KiB', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready(CHAT)
      const BOUND = 47 * 1024
      /** `frame` with its `field` grown until its JSON is `bytes` long. */
      const sized = (frame: { type: string; payload: Record<string, unknown> }, field: string, bytes: number) => {
        const empty = { ...frame, payload: { ...frame.payload, [field]: '' } }
        return { ...frame, payload: { ...frame.payload, [field]: 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(empty))) } }
      }
      const count = ws.send.mock.calls.length
      for (const frame of [
        sized(chatSend('send'), 'note', BOUND + 1),
        sized({ type: 'observer_chat_read', payload: { requestId: 'read', agentId: AGENT } }, 'before', BOUND + 1),
        sized({ type: 'observer_comment_post', payload: { requestId: 'comment' } }, 'text', BOUND + 1),
        sized({ type: 'terminal_resize', payload: { requestId: 'resize', streamId: STREAM, cols: 80, rows: 24 } }, 'note', 100_000),
      ]) {
        await session.send(frame)
        expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: `${frame.type}_result`, payload: { requestId: frame.payload.requestId, error: 'TOO_LARGE' } })
      }
      await vi.advanceTimersByTimeAsync(1000)
      expect(ws.send).toHaveBeenCalledTimes(count)
      expect(closed).not.toHaveBeenCalled()
      const edge = sized(chatSend('edge'), 'note', BOUND)
      await session.send(edge)
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent()).toEqual([{ outer: 'observer_input', frame: edge }])
      expect(Buffer.byteLength(ws.send.mock.calls.at(-1)[0], 'utf8')).toBeLessThan(65_536)
    })

    // The server drops input once the share no longer lets the guest type, and tells it once (backend observerWs.ts):
    // the owner never sees a send in it, so nothing else would answer it.
    it('answers each Chat send out or queued View only, once, when the server refuses its input', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready(CHAT)
      await session.send(chatSend('answered'))
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'observer_chat_send_result', payload: { requestId: 'answered', ok: true } }))
      await vi.advanceTimersByTimeAsync(1000)
      // One leaves; a keystroke and another send wait behind it.
      await session.send(chatSend('out'))
      await session.sendBinary(key(0))
      await session.send(chatSend('queued'))
      sink.sendFrame.mockClear()
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame.mock.calls).toEqual([
        [{ type: 'observer_chat_send_result', payload: { requestId: 'out', error: 'VIEW_ONLY' } }],
        [{ type: 'observer_chat_send_result', payload: { requestId: 'queued', error: 'VIEW_ONLY' } }],
      ])
      await vi.advanceTimersByTimeAsync(1000)
      // Told again, or dropping what waited, it has nothing more to answer.
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame).toHaveBeenCalledTimes(2)
      expect(sent().map(({ frame }) => [frame.type, frame.payload.requestId])).toEqual([
        ['observer_chat_send', 'answered'], ['observer_chat_send', 'out']])
    })

    it('answers a Chat send still waiting to leave View only when the owner removes write, and never sends it', async () => {
      invitedToWrite()
      const { session, ws, owner, sent } = await ready(CHAT)
      await session.sendBinary(key(0))
      await session.send(chatSend('queued'))
      // Taken: it waits behind the keystroke, unanswered.
      expect(chatResults()).toEqual([])
      frame(ws, 'observer_frame', owner.cipher.seal({ type: 'terminal_closed', payload: { streamId: STREAM, code: 'WRITE_REMOVED' } }))
      await vi.advanceTimersByTimeAsync(1000)
      expect(chatResults()).toEqual([{ type: 'observer_chat_send_result', payload: { requestId: 'queued', error: 'VIEW_ONLY' } }])
      expect(sent().map(({ frame }) => frame.type)).toEqual(['binary'])
    })

    it('answers a Chat send Busy past 256 queued, keeps refusing terminal input as before, and keeps no Busy send', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready(CHAT)
      // One leaves at once; 256 wait.
      for (let seq = 0; seq <= 256; seq++) void session.sendBinary(key(seq))
      await session.send(chatSend('busy'))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'observer_chat_send_result', payload: { requestId: 'busy', error: 'BUSY' } })
      await session.sendBinary(key(257))
      expect(sink.sendFrame).toHaveBeenLastCalledWith({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_INPUT_FAILED' } })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sent().filter(({ frame }) => frame.type === 'observer_chat_send')).toEqual([])
      sink.sendFrame.mockClear()
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame).not.toHaveBeenCalled()
    })

    it('forgets the Chat sends of a window it let go', async () => {
      invitedToWrite()
      const { session, ws, sent } = await ready(CHAT)
      await session.send(chatSend('out'))
      expect(sent().map(({ outer }) => outer)).toEqual(['observer_input'])
      session.detach()
      sink.sendFrame.mockClear()
      frame(ws, 'observer_input_refused')
      expect(sink.sendFrame).not.toHaveBeenCalled()
    })

    it('passes the owner\'s Chat pages, pushes and send results to the window as they are', async () => {
      const { ws, owner } = await ready(CHAT)
      sink.sendFrame.mockClear()
      const down = [
        { type: 'observer_chat_page', payload: { requestId: 'read', events: [{ type: 'user_message', content: 'hi' }], before: 'cursor-1', more: true } },
        { type: 'observer_chat_page', payload: { requestId: 'other', error: 'NOT_ALLOWED' } },
        { type: 'observer_chat_events', payload: { agentId: AGENT, events: [{ type: 'turn_started' }] } },
        { type: 'observer_chat_send_result', payload: { requestId: 'send', ok: true } },
        { type: 'observer_chat_send_result', payload: { requestId: 'refused', error: 'NOT_HELD' } },
      ]
      for (const clear of down) frame(ws, 'observer_frame', owner.cipher.seal(clear))
      expect(sink.sendFrame.mock.calls).toEqual(down.map(clear => [clear]))
    })
  })

  // Every window opened on a shared harness asked the backend for the account's whole list of shares first
  // (WebSocket roadmap Phase 1 item 5). The list is kept now; the backend still checks the share on every connect.
  describe('the list of shares', () => {
    it('is read once for windows opened within a minute', async () => {
      (await ready()).session.detach()
      await vi.advanceTimersByTimeAsync(59_000);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledOnce()
    })

    it('is read again after a minute', async () => {
      (await ready()).session.detach()
      await vi.advanceTimersByTimeAsync(60_000);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it('is read again for a share it does not hold, so a new invitation opens at once', async () => {
      (await ready()).session.detach()
      const invited = { ...share, id: 'invited' }
      discover.mockResolvedValue([{ machineId: 'machine', shares: [share, invited] }])
      const pending = relay.acquire('machine', 'invited', sink as never, closed)
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledTimes(2)
      expect(state.sockets.at(-1).args[0]).toContain('share=invited')
      pending.catch(() => {})
    })

    it('is read again for a share it holds that has expired', async () => {
      (await ready()).session.detach()
      await vi.setSystemTime(new Date(share.expiresAt).getTime() + 1)
      discover.mockResolvedValue([])
      await expect(relay.acquire('machine', 'share', sink as never, closed)).rejects.toBeInstanceOf(SharingEndedError)
      expect(discover).toHaveBeenCalledTimes(2)
    })

    // The backend lists the shares it still honours; this computer's clock may run ahead of it.
    it('opens a share the backend has just listed, whatever this computer\'s clock says of its expiry', async () => {
      await vi.setSystemTime(new Date(share.expiresAt).getTime() + 1)
      const { pending } = await begin()
      pending.catch(() => {})
      expect(state.sockets).toHaveLength(1)
    })

    it('is read once for windows that open together', async () => {
      const first = relay.acquire('machine', 'share', sink as never, closed)
      const second = relay.acquire('machine', 'share', sink as never, closed)
      first.catch(() => {}); second.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledOnce()
      expect(state.sockets).toHaveLength(2)
    })

    it.each([
      ['the owner ended the sharing', (ws: any) => frame(ws, 'observer_closed')],
      ['the socket closed before the owner answered', (ws: any) => ws.emit('close', 4403, Buffer.from('Sharing ended or invitation expired'))],
      ['the owner could not be verified', (ws: any) => frame(ws, 'observer_welcome', { ephemeral: 'forged', signature: 'forged' })],
    ])('is read again after a window failed to open: %s', async (_why, fail) => {
      const { pending, ws } = await begin()
      const failed = expect(pending).rejects.toThrow()
      frame(ws, 'observer_connected')
      fail(ws)
      await failed;
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['told the sharing ended', (ws: any) => frame(ws, 'observer_closed')],
      ['closed as no longer shared', (ws: any) => ws.emit('close', 4403, Buffer.from('Access removed'))],
    ])('is read again after an open window was %s', async (_how, end) => {
      const { ws } = await ready()
      end(ws);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    // #5035: the gateway calls it when the backend says a share changed, so a switch to Can control or back is read at
    // the next window, not a minute later.
    it('is read again once put in doubt from outside', async () => {
      (await ready()).session.detach()
      relay.invalidate();
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it('is kept when an open window lost its owner for a while', async () => {
      const { ws } = await ready()
      ws.emit('close', 1006, Buffer.alloc(0));
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledOnce()
    })

    it('is not kept when reading it failed', async () => {
      discover.mockRejectedValueOnce(new Error('Shared harnesses are temporarily unavailable.'))
      await expect(relay.acquire('machine', 'share', sink as never, closed)).rejects.toThrow('temporarily unavailable');
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it('answers nothing once another account signs in', async () => {
      (await ready()).session.detach()
      account = 'second';
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    it('read for one account is not kept when another signed in meanwhile', async () => {
      let answer: ((machines: any[]) => void) | null = null
      discover.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      const pending = relay.acquire('machine', 'share', sink as never, closed)
      pending.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      account = 'second'
      answer!([{ machineId: 'machine', shares: [share] }])
      await vi.advanceTimersByTimeAsync(0);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    // Review of #2107, finding 1: the list read for one sign-in opened a window with the next sign-in's token.
    it('a window whose list was read for another sign-in opens nothing with the new one', async () => {
      let answer: ((machines: any[]) => void) | null = null
      discover.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
        .mockImplementationOnce(async () => [])
      const pending = relay.acquire('machine', 'share', sink as never, closed)
      await vi.advanceTimersByTimeAsync(0)
      account = 'second'
      answer!([{ machineId: 'machine', shares: [share] }])
      await expect(pending).rejects.toBeInstanceOf(SharingEndedError)
      expect(discover).toHaveBeenCalledTimes(2)
      expect(state.sockets).toHaveLength(0)
    })

    it('a window whose sign-in changed while it fetched its token opens nothing with the new one', async () => {
      let tokenAnswer: ((token: string) => void) | null = null
      const tokens = vi.fn<() => Promise<string>>(async () => `token-${account}`)
      const fenced = new HarnessShareRelay({ accessToken: tokens } as unknown as AuthSessionManager, 'ws://localhost:1234/', 'prod', discover, () => account)
      try {
        tokens.mockImplementationOnce(() => new Promise(resolve => { tokenAnswer = resolve }))
        const pending = fenced.acquire('machine', 'share', sink as never, closed)
        await vi.advanceTimersByTimeAsync(0)
        expect(tokens).toHaveBeenCalledOnce()
        discover.mockResolvedValue([])
        account = 'second'
        tokenAnswer!('token-first')
        await expect(pending).rejects.toBeInstanceOf(SharingEndedError)
        expect(state.sockets).toHaveLength(0)
      } finally { fenced.close() }
    })

    // Finding 2: a refresh that failed left the list it was replacing in use.
    it('is not used after a refresh of it failed', async () => {
      (await ready()).session.detach()
      discover.mockRejectedValueOnce(new Error('Shared harnesses are temporarily unavailable.'))
      await expect(relay.acquire('machine', 'missing', sink as never, closed)).rejects.toThrow('temporarily unavailable');
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(3)
    })

    // Re-check of #2107: a window that took its share from the kept list and was waiting for its token still opened
    // after another window's refresh failed.
    it('a window waiting for its token looks again after another window\'s refresh failed', async () => {
      (await ready()).session.detach()
      let tokenAnswer: ((token: string) => void) | null = null
      tokens.mockImplementationOnce(() => new Promise(resolve => { tokenAnswer = resolve }))
      const before = state.sockets.length
      const waiting = relay.acquire('machine', 'share', sink as never, closed)
      await vi.advanceTimersByTimeAsync(0)
      expect(tokenAnswer).not.toBeNull()
      discover.mockRejectedValueOnce(new Error('Shared harnesses are temporarily unavailable.'))
        .mockResolvedValueOnce([])
      await expect(relay.acquire('machine', 'missing', sink as never, closed)).rejects.toThrow('temporarily unavailable')
      tokenAnswer!('signed-in-token')
      await expect(waiting).rejects.toBeInstanceOf(SharingEndedError)
      expect(discover).toHaveBeenCalledTimes(3)
      expect(state.sockets).toHaveLength(before)
    })

    it('a refresh that fails for a sign-in no longer current leaves the current list alone', async () => {
      let fail: ((error: Error) => void) | null = null
      discover.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
      relay.acquire('machine', 'missing', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      account = 'second';
      (await ready()).session.detach()
      fail!(new Error('Shared harnesses are temporarily unavailable.'))
      await vi.advanceTimersByTimeAsync(0);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })

    // Finding 3: a refresh begun before a revocation brought the revoked list back, and later windows joined it.
    it('a refresh begun before a revocation does not bring the list back', async () => {
      const { ws } = await ready()
      let answer: ((machines: any[]) => void) | null = null
      discover.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      const missing = relay.acquire('machine', 'missing', sink as never, closed)
      missing.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('close', 4403, Buffer.from('Sharing ended'))
      answer!([{ machineId: 'machine', shares: [share] }])
      await vi.advanceTimersByTimeAsync(0);
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(3)
    })

    it('a window opened after a revocation does not join a refresh begun before it', async () => {
      const { ws } = await ready()
      discover.mockImplementationOnce(() => new Promise(() => {}))
      relay.acquire('machine', 'missing', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('close', 4403, Buffer.from('Sharing ended'));
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(3)
    })

    it('a window whose list was revoked while it was read reads it again', async () => {
      const { ws } = await ready()
      let answer: ((machines: any[]) => void) | null = null
      await vi.advanceTimersByTimeAsync(60_000)
      discover.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
        .mockImplementationOnce(async () => [])
      const pending = relay.acquire('machine', 'share', sink as never, closed)
      await vi.advanceTimersByTimeAsync(0)
      const before = state.sockets.length
      ws.emit('close', 4403, Buffer.from('Sharing ended'))
      answer!([{ machineId: 'machine', shares: [share] }])
      await expect(pending).rejects.toBeInstanceOf(SharingEndedError)
      expect(discover).toHaveBeenCalledTimes(3)
      expect(state.sockets).toHaveLength(before)
    })

    it('a window whose sign-in keeps changing while it looks gives up after three lookups and opens nothing', async () => {
      discover.mockImplementation(async () => { account = `${account}+`; return [{ machineId: 'machine', shares: [share] }] })
      await expect(relay.acquire('machine', 'share', sink as never, closed)).rejects.toThrow('temporarily unavailable')
      expect(discover).toHaveBeenCalledTimes(3)
      expect(state.sockets).toHaveLength(0)
    })

    it('being read for one account does not end the read of another when it finishes', async () => {
      let first: ((machines: any[]) => void) | null = null
      let second: ((machines: any[]) => void) | null = null
      discover.mockImplementationOnce(() => new Promise(resolve => { first = resolve }))
        .mockImplementationOnce(() => new Promise(resolve => { second = resolve }))
      relay.acquire('machine', 'share', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      account = 'second'
      relay.acquire('machine', 'share', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      first!([])
      await vi.advanceTimersByTimeAsync(0)
      relay.acquire('machine', 'share', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(discover).toHaveBeenCalledTimes(2)
      second!([{ machineId: 'machine', shares: [share] }])
      await vi.advanceTimersByTimeAsync(0)
      // All three open on the second sign-in's list: the first looked its share up again once the sign-in changed.
      expect(discover).toHaveBeenCalledTimes(2)
      expect(state.sockets).toHaveLength(3)
    })

    it('being read for one account is not shared with a window of another', async () => {
      discover.mockImplementationOnce(() => new Promise(() => {}))
      relay.acquire('machine', 'share', sink as never, closed).catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      account = 'second';
      (await ready()).session.detach()
      expect(discover).toHaveBeenCalledTimes(2)
    })
  })
})
