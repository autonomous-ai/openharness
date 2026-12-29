import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError } from '../agentClient/daemon.js'
import { ShareToolLink, type ToolLinkHandlers, type ToolSocket } from './toolLink.js'

/** A socket the test drives: what was sent, whether it was closed, and the daemon's side as emits. */
class FakeSocket extends EventEmitter {
  sent: Array<string | Uint8Array> = []
  closed = 0
  send(data: string | Uint8Array): void { this.sent.push(data) }
  close(): void { this.closed++ }
  text(frame: unknown): void { this.emit('message', Buffer.from(typeof frame === 'string' ? frame : JSON.stringify(frame)), false) }
}

const where = { port: 1, dataDir: '/nowhere', machineId: 'm1' }
function handlers() {
  return { frame: vi.fn<ToolLinkHandlers['frame']>(), binary: vi.fn<ToolLinkHandlers['binary']>(), closed: vi.fn<ToolLinkHandlers['closed']>() }
}
/** An open in progress on a fake socket, its handshake not yet answered. */
async function opening(timeoutMs?: number) {
  const socket = new FakeSocket()
  const heard = handlers()
  const link = ShareToolLink.open(where, heard, async () => socket as unknown as ToolSocket, timeoutMs)
  await vi.waitFor(() => expect(socket.listenerCount('open')).toBe(1))
  return { socket, heard, link }
}
/** A link through its handshake. */
async function opened() {
  const { socket, heard, link } = await opening()
  socket.emit('open')
  socket.text({ type: 'connected', payload: {} })
  return { socket, heard, link: await link }
}

afterEach(() => { vi.useRealTimers() })

describe("Share's tool connection", () => {
  it("introduces itself as the owner's tool", async () => {
    const { socket, link } = await opening()
    socket.emit('open')
    expect(socket.sent).toEqual(['{"type":"machine_select","payload":{"machineId":"m1","localProtocolVersion":1,"tool":true}}'])
    socket.text({ type: 'connected', payload: {} })
    await expect(link).resolves.toBeInstanceOf(ShareToolLink)
  })

  it('fails to open on refusal, close or timeout', async () => {
    const refused = await opening()
    refused.socket.emit('open')
    refused.socket.text({ type: 'machine_select_error', payload: { error: 'MACHINE_UNAVAILABLE' } })
    await expect(refused.link).rejects.toMatchObject({ code: 'MACHINE_UNAVAILABLE' })
    await expect(refused.link).rejects.toBeInstanceOf(AgentClientError)
    expect(refused.socket.closed).toBe(1)

    const closed = await opening()
    closed.socket.emit('close', 1000, Buffer.alloc(0))
    await expect(closed.link).rejects.toMatchObject({ code: 'DISCONNECTED' })

    const failed = await opening()
    failed.socket.emit('error', Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await expect(failed.link).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })

    vi.useFakeTimers()
    const silent = await opening(50)
    silent.socket.emit('open')
    const timedOut = expect(silent.link).rejects.toMatchObject({ code: 'TIMEOUT' })
    vi.advanceTimersByTime(50)
    await timedOut
    expect(silent.socket.closed).toBe(1)
    // Nothing is told closed for a link that never opened.
    for (const { heard } of [refused, closed, failed, silent]) expect(heard.closed).not.toHaveBeenCalled()
  })

  it("says the daemon is unreachable when its own socket is not there", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'share-tool-link-'))
    try {
      await expect(ShareToolLink.open({ port: 1, dataDir, machineId: 'm1' }, handlers())).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })
    } finally { rmSync(dataDir, { recursive: true, force: true }) }
  })

  it('hands frames and bytes on', async () => {
    const early = await opening()
    early.socket.emit('open')
    // Before the daemon says connected, nothing reaches the handlers.
    early.socket.text({ type: 'terminal_ready', payload: { streamId: 's0' } })
    early.socket.emit('message', Buffer.from([1, 2]), true)
    early.socket.text({ type: 'connected', payload: {} })
    await early.link
    expect(early.heard.frame).not.toHaveBeenCalled()
    expect(early.heard.binary).not.toHaveBeenCalled()

    const { socket, heard } = await opened()
    socket.text({ type: 'terminal_ready', payload: { streamId: 's1' } })
    socket.text({ type: 'terminal_free' })
    const bytes = Buffer.from([0x01, 0xff, 0x00, 0x7f])
    socket.emit('message', bytes, true)
    socket.text('not json')
    socket.text('null')
    socket.text({ payload: { streamId: 's1' } })
    expect(heard.frame.mock.calls).toEqual([['terminal_ready', { streamId: 's1' }], ['terminal_free', {}]])
    expect(heard.binary).toHaveBeenCalledTimes(1)
    expect([...heard.binary.mock.calls[0][0]]).toEqual([0x01, 0xff, 0x00, 0x7f])
  })

  it('says closed once', async () => {
    const { socket, heard, link } = await opened()
    const bytes = new Uint8Array([1, 2, 3])
    expect(link.send('terminal_ack', { streamId: 's1', seq: 4 })).toBe(true)
    expect(link.sendBinary(bytes)).toBe(true)
    expect(socket.sent.slice(1)).toEqual(['{"type":"terminal_ack","payload":{"streamId":"s1","seq":4}}', bytes])
    expect(socket.sent[2]).toBe(bytes)

    socket.emit('close', 1006, Buffer.alloc(0))
    socket.emit('error', new Error('EPIPE'))
    socket.emit('close', 1006, Buffer.alloc(0))
    socket.text({ type: 'terminal_ready', payload: {} })
    socket.emit('message', Buffer.from([1]), true)
    expect(heard.closed).toHaveBeenCalledTimes(1)
    expect(heard.closed).toHaveBeenCalledWith('The connection to Harness closed.')
    expect(heard.frame).not.toHaveBeenCalled()
    expect(heard.binary).not.toHaveBeenCalled()
    expect(link.send('terminal_ack', {})).toBe(false)
    expect(link.sendBinary(bytes)).toBe(false)
    expect(socket.sent).toHaveLength(3)

    const tooLarge = await opened()
    tooLarge.socket.text({ type: 'frame_too_large', payload: { bytes: 600_000, limit: 524_288 } })
    tooLarge.socket.emit('close', 1009, Buffer.alloc(0))
    expect(tooLarge.heard.closed).toHaveBeenCalledTimes(1)
    expect(tooLarge.heard.closed).toHaveBeenCalledWith('Harness refused a frame too large and closed the connection.')
    expect(tooLarge.socket.closed).toBe(1)

    const failed = await opened()
    failed.socket.emit('error', new Error('ECONNRESET'))
    expect(failed.heard.closed).toHaveBeenCalledWith('The connection to Harness closed.')
  })

  it('closes quietly when Share closes it', async () => {
    const { socket, heard, link } = await opened()
    link.close()
    socket.emit('close', 1000, Buffer.alloc(0))
    expect(socket.closed).toBe(1)
    expect(heard.closed).not.toHaveBeenCalled()
    expect(link.send('terminal_close', { streamId: 's1' })).toBe(false)
  })
})
