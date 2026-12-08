/**
 * One `agent_messages` request to a machine's daemon, through this daemon's own local socket: to another of the
 * owner's machines the daemon carries it over the paired E2EE relay (localWsServer `machine_select`). `harness
 * send` reaches its own daemon the same way.
 */
import { refusedLineText } from '../lib/localJsonLimit.js'
import { randomBytes } from 'node:crypto'
import { env } from '../config/env.js'
import { WebSocket } from 'ws'
import { localWsTarget } from '../lib/localTransport.js'
import { daemonPipe, type LocalDaemonOptions } from '../lib/windows/daemonPipe.js'
import { pipeWebSocket } from '../lib/windows/pipeClient.js'
import { NOT_RUNNING, pidIn, unreachableText } from '../lib/unreachable.js'
import { MessageError } from './model.js'

/** The machine answered, and its answer was a refusal: told apart from a machine that could not be asked, so that a
 *  forwarded request's refusal (sharedTabs.ts `addHarness`) reaches the person as that machine said it rather than as
 *  a machine away. */
export class RefusedError extends MessageError {}

/** The request never left this computer: the machine could not be asked (no daemon here, not paired, away), so nothing
 *  it asked was done. Told apart from a line that failed after the request went, whose work may be done (keySend.ts). */
export class NotSentError extends MessageError {}

export interface RpcTarget { port: number; machineId: string; dataDir?: string; signal?: AbortSignal }
export type Rpc = (target: RpcTarget, payload: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>

/**
 * The Unix socket on macOS/Linux; on Windows the daemon's proven pipe (agentClient/daemon.ts `connectSocket` does the
 * same). Never the port when those are gone: it may be another OS user's, and this user's credential and messages must
 * never reach it (lib/localTransport.ts).
 */
export function createMessagesRpc(options: LocalDaemonOptions = {}): Rpc {
  const windows = (options.platform ?? process.platform) === 'win32'
  return (target, payload, timeoutMs = 20_000) => new Promise((resolve, reject) => {
    let ws: WebSocket | null = null
    if (!windows) {
      const line = localWsTarget(target.dataDir ?? env.ADAPTER_DATA_DIR, target.port)
      ws = new WebSocket(line.url, { headers: line.headers })
    }
    const requestId = randomBytes(16).toString('hex')
    let finished = false, selected = false
    // Sent once the machine is selected: a failure before that is a request that never left.
    const failed = (code: string, text: string): MessageError => (selected ? new MessageError(code, text) : new NotSentError(code, text))
    const finish = (error: Error | null, value?: Record<string, unknown>): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      target.signal?.removeEventListener('abort', abort)
      if (ws) { if (ws.readyState === WebSocket.CONNECTING) ws.terminate(); else ws.close() }
      if (error) reject(error); else resolve(value!)
    }
    const timer = setTimeout(() => finish(failed('UNCONFIRMED', 'The daemon did not answer in time.')), timeoutMs)
    const abort = () => finish(failed('CANCELLED', 'Cancelled.'))
    const unreachable = (error?: unknown) => failed('DAEMON_UNREACHABLE', target.dataDir ? unreachableText({ error, pid: pidIn(target.dataDir) }) : NOT_RUNNING)
    const attach = (socket: WebSocket): void => {
      socket.on('error', (error) => finish(unreachable(error)))
      socket.on('close', (code) => finish(code === 1009 ? failed('REQUEST_TOO_LARGE', refusedLineText(undefined))
        : failed(code === 4404 ? 'NO_PEER_LINK' : 'DISCONNECTED', code === 4404
          ? 'That machine is not paired with this one.' : 'The daemon connection closed.')))
      socket.on('open', () => socket.send(JSON.stringify({ type: 'machine_select', payload: { machineId: target.machineId, localProtocolVersion: 1 } })))
      socket.on('message', (raw, binary) => {
        if (binary || finished) return
        try {
          const frame = JSON.parse(raw.toString())
          // The daemon refused the message as too large and closes the line, with its numbers.
          if (frame.type === 'frame_too_large') { finish(failed('REQUEST_TOO_LARGE', refusedLineText(frame.payload))); return }
          if (frame.type === 'machine_select_error') { finish(failed(String(frame.payload?.error ?? 'MACHINE_UNAVAILABLE'), 'That machine is unavailable.')); return }
          if (frame.type === 'connected' && !selected) {
            selected = true
            socket.send(JSON.stringify({ type: 'agent_messages', payload: { ...payload, requestId } }))
          }
          if (frame.type === 'agent_messages_result' && frame.payload?.requestId === requestId) {
            if (frame.payload.error) finish(new RefusedError(String(frame.payload.error), String(frame.payload.detail ?? frame.payload.error)))
            else finish(null, frame.payload)
          }
        } catch { finish(failed('INVALID_RESPONSE', 'The daemon answered something that is not a message reply.')) }
      })
    }
    if (ws) attach(ws)
    else {
      // The pipe is found by the daemon's record, checked against its process (lib/windows/daemonPipe.ts): an ask that
      // ended meanwhile (timeout, cancel) opens nothing.
      (options.pipe ?? daemonPipe)(target.dataDir ?? env.ADAPTER_DATA_DIR, target.port).then((pipe) => {
        if (finished) return
        if (!pipe) { finish(unreachable()); return }
        ws = pipeWebSocket(pipe)
        attach(ws)
      }, (error: unknown) => finish(unreachable(error)))
    }
    target.signal?.addEventListener('abort', abort, { once: true })
    if (target.signal?.aborted) abort()
  })
}

export const messagesRpc: Rpc = createMessagesRpc()
