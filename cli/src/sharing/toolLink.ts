/**
 * Share's tool connection (#5035): one line to this computer's daemon, opened as the owner's tool as the agent verbs
 * open theirs (agentClient/daemon.ts `openDaemon`), that carries write guests' terminal streams. Unlike `openDaemon`'s
 * line it keeps binary frames both ways: the core sends terminal output as bytes and takes keystrokes and pastes as bytes
 * (lib/terminalBinary.ts). What goes on it, and for whom, is guestStreams.ts's to decide; this only carries it.
 */
import { AgentClientError, connectSocket, DEFAULT_TIMEOUT_MS, type Where } from '../agentClient/daemon.js'
import { daemonUnreachableText } from '../lib/unreachable.js'

export interface ToolLinkHandlers {
  frame(type: string, payload: Record<string, unknown>): void
  binary(bytes: Uint8Array): void
  /** Once, when the line ends by the daemon's doing (closed, failed or refused a frame); never after Share's own close. */
  closed(reason: string): void
}

/** The least of a ws WebSocket this needs; a test hands in a fake. */
export interface ToolSocket {
  send(data: string | Uint8Array): void
  close(): void
  on(event: 'open', l: () => void): unknown
  on(event: 'message', l: (data: Buffer, binary: boolean) => void): unknown
  on(event: 'close', l: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', l: (error: Error) => void): unknown
}

const CLOSED = 'The connection to Harness closed.'

export class ShareToolLink {
  private ended = false

  private constructor(private readonly socket: ToolSocket) {}

  static async open(where: Where, handlers: ToolLinkHandlers,
    connect: (where: Where) => Promise<ToolSocket> = connectSocket, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<ShareToolLink> {
    const socket = await connect(where)
    const link = new ShareToolLink(socket)
    return new Promise((resolve, reject) => {
      let ready = false
      // Before the daemon says connected a failure fails the open; after it, the line's end is told once.
      const end = (error: AgentClientError): void => {
        if (link.ended) return
        link.ended = true
        clearTimeout(timer)
        socket.close()
        if (ready) handlers.closed(error.message)
        else reject(error)
      }
      const timer = setTimeout(() => end(new AgentClientError('TIMEOUT', 'Harness did not answer Share in time.')), timeoutMs)
      socket.on('error', (error) => end(ready ? new AgentClientError('DISCONNECTED', CLOSED)
        : new AgentClientError('DAEMON_UNREACHABLE', daemonUnreachableText(error, where.dataDir))))
      socket.on('close', () => end(new AgentClientError('DISCONNECTED', CLOSED)))
      socket.on('open', () => socket.send(JSON.stringify({ type: 'machine_select', payload: { machineId: where.machineId, localProtocolVersion: 1, tool: true } })))
      socket.on('message', (data, binary) => {
        if (link.ended) return
        if (binary) { if (ready) handlers.binary(data); return }
        let frame: { type?: unknown; payload?: Record<string, unknown> } | null
        try { frame = JSON.parse(data.toString()) } catch { return }
        if (typeof frame?.type !== 'string') return
        // The daemon refuses a frame past its bound and closes the line (localWsServer.ts).
        if (frame.type === 'frame_too_large') { end(new AgentClientError('REQUEST_TOO_LARGE', 'Harness refused a frame too large and closed the connection.')); return }
        if (frame.type === 'machine_select_error') { end(new AgentClientError('MACHINE_UNAVAILABLE', 'Harness did not take Share\'s connection.')); return }
        if (!ready) {
          if (frame.type === 'connected') { ready = true; clearTimeout(timer); resolve(link) }
          return
        }
        handlers.frame(frame.type, frame.payload ?? {})
      })
    })
  }

  /** False once the line has ended: nothing is sent. */
  send(type: string, payload: Record<string, unknown>): boolean {
    if (this.ended) return false
    this.socket.send(JSON.stringify({ type, payload }))
    return true
  }

  sendBinary(bytes: Uint8Array): boolean {
    if (this.ended) return false
    this.socket.send(bytes)
    return true
  }

  /** Share's own close: its handlers are not told, as Share knows. */
  close(): void {
    this.ended = true
    this.socket.close()
  }
}
