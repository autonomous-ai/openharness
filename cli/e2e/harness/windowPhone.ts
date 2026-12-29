/**
 * The phone as a shared window's carrying computer sees it (#5592): a socket to the real backend's `/api/web-ws` with
 * the account's own token, bound to one of the account's own computers as the phone's isolated connection binds it
 * (mobile ws_conn.dart: `relayIsolation: true, offline: 'refuse'`), and an end-to-end encrypted session with that
 * computer's daemon, run as local-stack-peer.ts runs it: hello on `connected`, the welcome, every frame sealed and
 * opened by the CLI's own client crypto (relayClient.ts), and the terminal's bytes too.
 *
 * `RelayPhone` (relayPhone.ts) is bound to the fake backend, selects without isolation and drops binary frames, which
 * a window's terminal is; this keeps them.
 */
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import type { Identity } from '../../src/lib/e2ee/core.js'
import { RelaySessionCrypto } from '../../src/lib/e2ee/relayClient.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from '../../src/lib/terminalBinary.js'

export type WindowFrame = { type: string; payload?: Record<string, any> }

export interface WindowPhoneOptions {
  /** The backend's `ws://` origin (realBackend.ts `wsUrl`). */
  wsUrl: string
  /** The account's own token: the phone signs in as the account, never as a guest. */
  token: string
  /** The account's own computer that carries the window. */
  machineId: string
  /** The phone's key, paired on that computer as a `web` client. */
  identity: Identity
  /** That computer's identity key, pinned when the phone was paired: the welcome must be signed by it. */
  machinePub: Uint8Array
}

/** The relay refused the select (`machine_select_error`): its code, never a session. */
export class SelectRefused extends Error {
  constructor(readonly code: string) { super(`machine_select refused: ${code}`) }
}

/** Escape sequences out of a terminal's bytes, so a test reads the words the terminal drew. */
const plain = (text: string): string =>
  text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\x1b[()][0-9A-Za-z]|\x1b[=>78DEHMc]/g, '')

export class WindowPhone {
  /** Every frame opened, in arrival order: the relay's own in the clear (`node_status`), the computer's opened. */
  readonly frames: WindowFrame[] = []
  /** The terminal's bytes, opened, in arrival order. */
  readonly binaries: TerminalBinaryClear[] = []
  closed = false
  private waiters: Array<{ test: (frame: WindowFrame) => boolean; done: (frame: WindowFrame) => void }> = []

  private constructor(private readonly ws: WebSocket, private readonly crypto: RelaySessionCrypto) {}

  /** Dial, select and open a session. Rejects with `SelectRefused` for a refused select, or when it takes past `ms`. */
  static async dial(options: WindowPhoneOptions, ms = 30_000): Promise<WindowPhone> {
    const { wsUrl, token, machineId, identity, machinePub } = options
    const ws = new WebSocket(`${wsUrl}/api/web-ws?autonomousEnv=prod&client=mobile`, [token])
    const crypto = new RelaySessionCrypto({ machineId, selfIdentity: identity, peerPub: machinePub })
    const phone = new WindowPhone(ws, crypto)
    ws.on('error', () => { /* 'close' follows */ })
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error): void => { clearTimeout(timer); ws.terminate(); reject(error) }
      const timer = setTimeout(() => fail(new Error(`no session within ${ms}ms`)), ms)
      ws.on('open', () => ws.send(JSON.stringify({ type: 'machine_select',
        payload: { machineId, relayIsolation: true, offline: 'refuse' } })))
      ws.on('close', () => { phone.closed = true; fail(new Error('the relay closed the socket')) })
      ws.on('message', (raw, binary) => {
        if (binary) { phone.binary(raw as Buffer); return }
        let frame: WindowFrame
        try { frame = JSON.parse(raw.toString()) as WindowFrame } catch { return }
        if (crypto.ready) { phone.receive(frame); return }
        if (frame.type === 'connected' && frame.payload?.machineId === machineId) ws.send(JSON.stringify(crypto.helloFrame()))
        else if (frame.type === 'machine_select_error') fail(new SelectRefused(String(frame.payload?.error)))
        else if (frame.type === 'e2e_denied') fail(new Error(`the computer denied the phone: ${frame.payload?.reason}`))
        else if (frame.type === 'e2e_welcome') {
          if (!crypto.handleWelcome(frame.payload ?? {})) { fail(new Error('the welcome did not open')); return }
          clearTimeout(timer)
          resolve()
        }
      })
    })
    return phone
  }

  private receive(frame: WindowFrame): void {
    if (frame.type === 'e2e_rekey') { this.crypto.handleRekey(frame.payload ?? {}); return }
    // What does not open under the session is dropped, never heard, as the phone drops it.
    const opened = this.crypto.unwrapIncoming(frame) as WindowFrame | null
    if (!opened || opened.payload?.__e2e) return
    this.frames.push(opened)
    for (const waiter of [...this.waiters]) {
      if (waiter.test(opened)) { this.waiters.splice(this.waiters.indexOf(waiter), 1); waiter.done(opened) }
    }
  }

  private binary(raw: Buffer): void {
    const clear = this.crypto.decryptTerminal(new Uint8Array(raw))
    if (clear) this.binaries.push(clear)
  }

  /** A frame sealed for the computer, as the phone seals it. */
  send(type: string, payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(this.crypto.wrapOutgoing({ type, payload })))
  }

  /** Keystrokes on a stream, sealed. */
  type(streamId: string, seq: number, keys: string): void {
    const sealed = this.crypto.encryptTerminal({ kind: TerminalBinaryKind.input, streamId, seq, compressed: false,
      bytes: Buffer.from(keys, 'utf8') })
    if (!sealed) throw new Error('keystrokes that cannot be sealed')
    this.ws.send(sealed, { binary: true })
  }

  /** `type` with a fresh request id, answered by a frame `answers` takes for it (`<type>_result` by default). */
  async request(type: string, payload: Record<string, unknown> = {}, ms = 30_000,
    answers: (frame: WindowFrame) => boolean = (frame) => frame.type === `${type}_result`): Promise<Record<string, any>> {
    const requestId = randomUUID()
    const answer = this.next((frame) => answers(frame) && frame.payload?.requestId === requestId, ms, `${type}'s answer`)
    this.send(type, { ...payload, requestId })
    return (await answer).payload ?? {}
  }

  /** `terminal_open`, answered by `terminal_ready` or `terminal_error`. */
  terminalOpen(payload: Record<string, unknown>, ms = 30_000): Promise<Record<string, any>> {
    return this.request('terminal_open', { protocolVersion: 3, cols: 100, rows: 30, ...payload }, ms,
      (frame) => frame.type === 'terminal_ready' || frame.type === 'terminal_error')
  }

  /** What a stream drew since its last keyframe, its escape sequences left out. */
  screen(streamId: string): string {
    const frames = this.binaries.filter((frame) => frame.streamId === streamId && frame.kind !== TerminalBinaryKind.sync)
    const start = frames.findLastIndex((frame) => frame.kind === TerminalBinaryKind.keyframe)
    return plain(frames.slice(Math.max(start, 0)).map((frame) => Buffer.from(frame.bytes).toString('utf8')).join(''))
  }

  /** The first frame, past or future, that passes `test`. */
  waitFor(test: (frame: WindowFrame) => boolean, ms = 30_000, what = 'a frame', since = 0): Promise<WindowFrame> {
    const seen = this.frames.slice(since).find(test)
    if (seen) return Promise.resolve(seen)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.done !== done)
        reject(new Error(`the phone waited ${ms}ms for ${what}; last frames: ${JSON.stringify(this.frames.slice(-8).map((f) => f.type))}`))
      }, ms)
      const done = (frame: WindowFrame) => { clearTimeout(timer); resolve(frame) }
      this.waiters.push({ test, done })
    })
  }

  /** Only frames that arrive after this call. */
  next(test: (frame: WindowFrame) => boolean, ms = 30_000, what = 'a frame'): Promise<WindowFrame> {
    return this.waitFor(test, ms, what, this.frames.length)
  }

  close(): void {
    this.ws.terminate()
  }
}
