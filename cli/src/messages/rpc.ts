/**
 * `agent_messages` requests to a machine's daemon, through this daemon's own local socket: to another of the
 * owner's machines the daemon carries them over the paired E2EE relay (localWsServer `machine_select`). `harness
 * send` reaches its own daemon the same way.
 */
import { randomBytes } from 'node:crypto'
import { env } from '../config/env.js'
import { WebSocket } from 'ws'
import { localWsTarget } from '../lib/localTransport.js'
import type { LocalDaemonOptions } from '../lib/windows/daemonPipe.js'
import { clientDaemonPipe } from '../lib/windows/installedHost.js'
import { pipeWebSocket } from '../lib/windows/pipeClient.js'
import { codeOf, type Fill, fillOf, lineOf } from '../lib/knownLine.js'
import { pidIn, type UnreachableKind, unreachableKind } from '../lib/unreachable.js'
import { kindOfCode, MESSAGE_LINES, type MessageLineKind } from './messageLines.js'
import { MessageError } from './model.js'

/** The machine answered, and its answer was a refusal: told apart from a machine that could not be asked, so that a
 *  forwarded request's refusal (sharedTabs.ts `addHarness`) reaches the person by that machine's code rather than as a
 *  machine away. */
export class RefusedError extends MessageError {
  /** Its daemon was trusted as this computer's own (`refusalOf`'s honoured [own]): its line is that daemon's, never a
   *  command's line by code (`lineByCode`). */
  readonly own: boolean
  constructor(kind: MessageLineKind, options: Fill & { code?: string } = {}, own = false) {
    super(kind, options)
    this.own = own
  }
}

/** The request never left this computer: the machine could not be asked (no daemon here, not paired, away), so nothing
 *  it asked was done. Told apart from a line that failed after the request went, whose work may be done (keySend.ts). */
export class NotSentError extends MessageError {}

export interface RpcTarget {
  port: number
  machineId: string
  dataDir?: string
  signal?: AbortSignal
  /** The machine asked is this computer's own: its daemon is our code, so its refusal's kind and parts are its line.
   *  Honoured only on its local link (`createMessagesLines`). */
  own?: boolean
}
export type Rpc = (target: RpcTarget, payload: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>

/** A line to one machine's daemon, open once that machine is selected. */
export interface MessagesLine {
  /** One request, told from the others on the line by its own id; its timeout fails it alone (`UNCONFIRMED`). Asked
   *  after the line ended, it fails at once with the line's error, as a `NotSentError`. */
  request(payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  /** Ends the line: what still waits on it fails `CANCELLED`. */
  close(): void
}

const TIMEOUT_MS = 20_000

/**
 * Lines to a daemon, each carrying many requests: a file's chunks go over one line, not a connection each (#4995). The
 * Unix socket on macOS/Linux; on Windows the daemon's proven pipe (agentClient/daemon.ts `connectSocket` does the same).
 * Never the port when those are gone: it may be another OS user's, and this user's credential and messages must never
 * reach it (lib/localTransport.ts). The target's signal ends the line as `close` does.
 */
export function createMessagesLines(options: LocalDaemonOptions = {}): (target: RpcTarget, timeoutMs?: number) => Promise<MessagesLine> {
  const windows = (options.platform ?? process.platform) === 'win32'
  return (target, timeoutMs = TIMEOUT_MS) => new Promise((resolve, reject) => {
    let ws: WebSocket | null = null
    if (!windows) {
      const local = localWsTarget(target.dataDir ?? env.ADAPTER_DATA_DIR, target.port)
      ws = new WebSocket(local.url, { headers: local.headers })
    }
    const waiting = new Map<string, { answered: (reply: Record<string, unknown>) => void; failed: (error: MessageError) => void; timer: NodeJS.Timeout }>()
    let line: MessagesLine | null = null
    // The line's own error, kept as its kind and parts: a request asked later fails with the same line, unsent.
    let ended: { kind: MessageLineKind; options: Fill & { code?: string } } | null = null
    // Requests go only once the machine is selected: a failure before that is a line that never carried one.
    const failed = (kind: MessageLineKind, options: Fill & { code?: string } = {}): MessageError => (line ? new MessageError(kind, options) : new NotSentError(kind, options))
    const end = (kind: MessageLineKind, options: Fill & { code?: string } = {}): void => {
      if (ended) return
      ended = { kind, options }
      const error = failed(kind, options)
      clearTimeout(opening)
      target.signal?.removeEventListener('abort', abort)
      if (ws) { if (ws.readyState === WebSocket.CONNECTING) ws.terminate(); else ws.close() }
      for (const request of waiting.values()) { clearTimeout(request.timer); request.failed(error) }
      waiting.clear()
      if (!line) reject(error)
    }
    // Whether this line reaches this computer's own daemon: the target says so, and the daemon's `connected` says it is
    // its own select of this machine (localWsServer.ts answers only that one with `transport: 'local'`). A `connected`
    // a relay passed on says neither, so a target marked own but reached another way is told by its code (#5378).
    let own = false
    const opening = setTimeout(() => end('UNCONFIRMED'), timeoutMs)
    const abort = () => end('CANCELLED')
    const unreachable = (error?: unknown): UnreachableKind => (target.dataDir ? unreachableKind({ error, pid: pidIn(target.dataDir) }) : 'daemon_not_running')
    const opened = (socket: WebSocket): MessagesLine => ({
      request: (payload, requestTimeoutMs = TIMEOUT_MS) => new Promise((answered, rejected) => {
        // Asked after the line ended, it never left this computer.
        if (ended) { rejected(new NotSentError(ended.kind, ended.options)); return }
        const requestId = randomBytes(16).toString('hex')
        const text = JSON.stringify({ type: 'agent_messages', payload: { ...payload, requestId } })
        const timer = setTimeout(() => {
          waiting.delete(requestId)
          rejected(new MessageError('UNCONFIRMED'))
        }, requestTimeoutMs)
        waiting.set(requestId, { answered, failed: rejected, timer })
        socket.send(text)
      }),
      close: abort,
    })
    const attach = (socket: WebSocket): void => {
      socket.on('error', (error) => end(unreachable(error)))
      socket.on('close', (code) => end(code === 1009 ? 'REQUEST_TOO_LARGE' : code === 4404 ? 'NO_PEER_LINK' : 'DISCONNECTED'))
      socket.on('open', () => socket.send(JSON.stringify({ type: 'machine_select', payload: { machineId: target.machineId, localProtocolVersion: 1 } })))
      socket.on('message', (raw, binary) => {
        if (binary || ended) return
        try {
          const frame = JSON.parse(raw.toString())
          // The daemon refused a request as too large and closes the line: no request is named, so every one waiting
          // hears it. Its numbers are another program's, so the line names none (#5378).
          if (frame.type === 'frame_too_large') { end('REQUEST_TOO_LARGE'); return }
          // The relay's reason is kept only as a code (NOT_PAIRED), never as words.
          if (frame.type === 'machine_select_error') { end('MACHINE_UNAVAILABLE', { code: frame.payload?.error }); return }
          if (frame.type === 'connected' && !line) {
            own = target.own === true && frame.payload?.transport === 'local' && frame.payload?.machineId === target.machineId
            clearTimeout(opening)
            line = opened(socket)
            resolve(line)
          }
          const request = frame.type === 'agent_messages_result' ? waiting.get(frame.payload?.requestId) : undefined
          if (request) {
            waiting.delete(frame.payload.requestId)
            clearTimeout(request.timer)
            if (frame.payload.error) request.failed(refusalOf(frame.payload, own))
            else request.answered(frame.payload)
          }
        } catch { end('INVALID_RESPONSE') }
      })
    }
    if (ws) attach(ws)
    else {
      // The pipe is found by the daemon's record, checked against its process by the installed host's table
      // (lib/windows/installedHost.ts): an ask that ended meanwhile (timeout, cancel) opens nothing.
      (options.pipe ?? clientDaemonPipe)(target.dataDir ?? env.ADAPTER_DATA_DIR, target.port).then((pipe) => {
        if (ended) return
        if (!pipe) { end(unreachable()); return }
        ws = pipeWebSocket(pipe)
        attach(ws)
      }, (error: unknown) => end(unreachable(error)))
    }
    target.signal?.addEventListener('abort', abort, { once: true })
    if (target.signal?.aborted) abort()
  })
}

/** A daemon's refusal, in this computer's words: its `detail` is never shown, and a code that could be words is
 *  `REFUSED`. This computer's own daemon ([own]) is our code, so a kind it names that this table holds is its line, each
 *  part made again; any other daemon's, or a kind this build lacks (a newer daemon's), is told by its code alone. A code
 *  this table does not hold is another computer's general line, or this computer's own: the core's codes and an older
 *  or newer daemon's come with no kind this build knows, and "That computer refused it." would name another (#5378). */
export function refusalOf(payload: Record<string, unknown>, own: boolean): RefusedError {
  const code = codeOf(payload.error, 'REFUSED')
  const { kind } = payload
  if (own && typeof kind === 'string' && Object.hasOwn(MESSAGE_LINES, kind)) return new RefusedError(kind as MessageLineKind, { code, ...fillOf(payload.fill) }, true)
  const byCode = kindOfCode(code)
  return new RefusedError(own && byCode === 'REFUSED' ? 'own_refused' : byCode, { code }, own)
}

/** A command's own lines for the codes another computer sends alone, as `KEYS_KIND` is `harness keys`'s: `harness tell`'s
 *  (tell.ts) and `harness reply`'s (replyLocal.ts). */
export type CodeLines = Readonly<Record<string, { kind: MessageLineKind; count?: number }>>

/** [error]'s line. Another computer's refusal says only its code, so [lines] word it when they hold it: the code's own
 *  line would be another command's ("That request did not come from the computer it names." for a tell its harness's
 *  starter may not give). The trust is the line's, not the target's claim: a target marked own but reached by relay is
 *  another computer's refusal (`RefusedError.own`). Anything else keeps its line (#5378). */
export function lineByCode(error: MessageError, lines: CodeLines): string {
  const said = error instanceof RefusedError && !error.own && Object.hasOwn(lines, error.code) ? lines[error.code] : undefined
  return said ? lineOf(MESSAGE_LINES, said.kind, said.count === undefined ? {} : { count: said.count }) : error.message
}

export const openMessagesLine = createMessagesLines()

/** One request on a line of its own, opened and closed for it, within one timeout over both. */
export function createMessagesRpc(options: LocalDaemonOptions = {}): Rpc {
  const open = createMessagesLines(options)
  return async (target, payload, timeoutMs = TIMEOUT_MS) => {
    const deadline = performance.now() + timeoutMs
    const line = await open(target, timeoutMs)
    try { return await line.request(payload, deadline - performance.now()) } finally { line.close() }
  }
}

export const messagesRpc: Rpc = createMessagesRpc()
