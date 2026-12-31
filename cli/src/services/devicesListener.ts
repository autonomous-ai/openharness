/**
 * The devices' own local listener: the one way a local tool tells the devices process something, so the core never
 * hears it (cli/AGENTS.md, Protect the core, rule 7). `harness hardware watch` tells it the app in front, the selected
 * tab (`tab`), the thread the ChatGPT app shows (`thread`), that the computer locked or unlocked (below), the
 * Notifications setting (`notify`) and whether Harness Device wrote a person's words to a tab (`wrote`), the
 * harness-device mod the session the Claude app shows (`attach`),
 * `harness device notify` an agent's one line for the dial (`notice`), its open cards (`noticeList`) and the close of
 * one or all of them (`noticeDone`), an agent's Stop hook whether its answer asks the person something (`nudge`),
 * answered with whether it gets a second look and the open cards to remind it of, the harness-device plugin's Stop and
 * StopFailure hook an agent's stop on its usage quota, its kind and reset alone (`quota`), the accounts service that an
 * agent's limit changed (`limits`), and `harness eye` an agent's
 * look or listen, a stream keyed by the command's own id that waits its turn in the Eye's line and ends with its answer,
 * the file's path or why there is none (`eyeAsk`), and its line on the Eye's screen (`eyeShow`), both answered by the
 * Eye's module (cable/eye/eye.ts); the Desktop, as the watch does, that the computer unlocked (`unlock`), which wakes a
 * Pro's glass, or locked (`lock`), which turns it off; Chief's process what it wrote for the person's other computers (`chiefWrote`), that
 * an answer is about to go (`chiefTake`), what a Harness Pro shows, says and sends for it (`chiefList`,
 * `chiefSay`, `chiefMakes`, `chiefThrough`, `chiefEnd`, `chiefKeys`, `chiefVolume`, `chiefSend`), what the person answered in old sessions (`chiefPast`), and
 * holds the stream it hears the person on (`chief`); and `harness
 * chief forget` that all Chief keeps is to be deleted (`chiefForget`), answered once it is;
 * later device routes register a handler of their own beside these, each with its own body and rate limit.
 *
 * Who may connect is the core's own answer (lib/localSocket.ts): a 0600 socket in a folder that is this account's
 * alone, so the kernel refuses another account's connect. Node reads no peer's uid. A client checks the socket's owner
 * and mode before it sends (lib/localTransport.ts `socketIsPrivate`).
 *
 * On Windows Node cannot set a pipe's DACL, so any account can reach the devices' pipe: who may send is whoever proves
 * `devices-token`, a file in this account's profile, on each request, as the daemon's pipe proves its own token
 * (lib/windows/pipeAuth.ts). A new pipe each start, named in `devices.json` beside the token for clients to find
 * (devices/listenerPipe.ts).
 *
 * One message is one `POST /` whose body is a JSON object with a string `type`. A dropped one is answered with a status
 * and an empty body, and counted: what a sender wrote is never echoed or logged, since a front names the app a person
 * has in front of them.
 *
 * A stream type (`tabs`, `dial`, `eyeAsk`) is answered with NDJSON lines that stay open: the way the devices process says
 * something to a watch without the watch asking each time. One of a type is open at once, across every connection, or,
 * for a keyed type, one per key up to its limit, a new key past it answered 409: a newer one ends the older with a last
 * line, `{"replaced":true}`, and one asked with `"standby":true` opens only while none is. A `tabs` stream carries a
 * person's words only when its watch said `"writes":true`, as it does once Harness Device has told it so: Harness Device
 * 0.1.x never does, and drops them.
 */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { lstatSync, type Stats } from 'node:fs'
import { dirname } from 'node:path'
import { devicesListenerPath } from '../devices/listenerPath.js'
import { CLAUDE_SESSION_ID, DEVICES_TOKEN_FILE, removeDevicesRecord, writeDevicesRecord } from '../devices/listenerPipe.js'
import { listenLocalSocket, type LocalSocketServer } from '../lib/localSocket.js'
import { errorKind } from '../lib/log.js'
import { ensureDaemonToken, newPipePath } from '../lib/windows/pipeAuth.js'
import type { DialAgent } from '../cable/cableSession.js'
import { OPTION_MAX } from '../cable/chiefQuestion.js'
import { APP_IDS } from '../cable/hosts/hostDetect.js'
import { FRONT_NONE } from '../cable/hosts/frontApp.js'
import { ORCA_HANDLE } from '../cable/hosts/orca.js'
import { REPLACED_LINE, tabOf, type Tab } from '../cable/hosts/tabs.js'
import { TYPE_ANSWER_MS, typingLine, typingOf, wroteOf, type TabsLine, type TabsTyping, type WroteAnswer } from '../cable/hosts/tabsLines.js'
import { threadTitleOf } from '../cable/hosts/threadTitle.js'
import { isNotifyMode, type NotifyMode } from '../cable/notifyMode.js'
import {
  NOTICE_CARD_ID, NOTICE_FULL_MAX_BYTES, NOTICE_FULL_MAX_CHARS, NOTICE_SESSION, noticeFolder, noticeKind, noticeLine, type NoticeAsk,
  type NoticeCard, type NoticeResult,
} from '../lib/dialNotice.js'
import type { ReminderCard } from '../lib/dialReminder.js'
import { isQuotaStop, type QuotaStop } from '../cable/quotaStop.js'
import { NOTICE_TAKE_MS } from '../cable/noticePosts.js'
import { isAbout } from '../cable/chiefSend.js'
import { isLevel } from '../cable/chiefVolume.js'
import type { PastPage } from '../chief/decide/collect.js'
import { type ChiefRead, MODES, type About, type ChiefClip, type ChiefLine, type ChiefRow, type Mode, ROW_ICONS, type RowIcon } from '../chief/types.js'
import { addressOf, isKey, isModel, MINDS, type Chosen, type Mind } from '../chief/shared/ownModel.js'

/** Connections at once for messages, beside every stream the handlers may hold open (`streamsAtMost`). Each type's rate
 *  across them is what this many could send at its rate on one, so a sender that opens one per message is held to that
 *  too. */
export const LISTENER_MAX_CONNECTIONS = 16
/** Messages dropped in a second, of every kind and connection together, past which a message is refused before its body
 *  is read: a sender that keeps to the rates is refused a few, a loop thousands. */
export const LISTENER_DROPPED_PER_SECOND = 100
/** From a connection's opening, or its last answer, to its next answer: a message is a few dozen bytes on a local
 *  socket, so a connection slower than that is holding one of the slots, not sending. */
const LISTENER_TIMEOUT_MS = 2_000

/** What a handler returns for a body that is not a message of its type. */
export const REFUSED: unique symbol = Symbol('refused')
/** What a handler returns for a message that is right and cannot be done now: answered 409, and not counted as dropped. */
export const NOT_NOW: unique symbol = Symbol('not now')

export interface ListenerHandler {
  /** The largest body of this type, in bytes. */
  maxBytes: number
  /** How many of this type one connection may send in any second; every connection together, LISTENER_MAX_CONNECTIONS
   *  times that. */
  perSecond: number
  /** The parsed body, `type` included. `REFUSED`, `NOT_NOW`, nothing (taken), or the answer, or a promise of one. `gone`
   *  aborts when the sender's connection closes before the answer, or the listener does. */
  handle(message: Record<string, unknown>, gone: AbortSignal): unknown
  /** How long its answer may take once its message is read, for a type that waits on more than this computer:
   *  LISTENER_TIMEOUT_MS when absent. Its connection has the 2 s again once it answered. */
  answerMs?: number
}

/** Why a stream ended: its client went (it closed, its socket errored, or it sent a second message), a line did not
 *  drain in 2 s, a newer stream of its type opened, `closed`: the listener closed, the handler's `onWritable` run
 *  threw, or its open was refused or threw, or `finished`: its connection took the last line `finish` wrote. */
export type StreamEnd = 'gone' | 'stalled' | 'replaced' | 'closed' | 'finished'

export interface ListenerStream {
  /** One NDJSON line. False, with nothing written, inside `open`, once the stream has ended or finished, or while an
   *  earlier line has not drained. */
  write(line: unknown): boolean
  /** Write [line] as the stream's last, once an earlier line has drained, and end it: `ended` aborts with 'finished'
   *  once its connection took the line, or 'gone'/'stalled' when the client goes first or does not read it in 2 s.
   *  Nothing after the first call; `write` is false from then on. */
  finish(line: unknown): void
  /** `run` is called each time the stream can take a line: once it has opened, and each time a written line has drained.
   *  Never once it has ended. A later call replaces the listener. */
  onWritable(run: () => void): void
  /** Aborts when the stream ends; its `reason` is a StreamEnd. */
  readonly ended: AbortSignal
}

export interface ListenerStreamHandler {
  maxBytes: number
  perSecond: number
  /** A keyed type keeps one stream per key instead of one of its type: `key` is an opening message's key, or REFUSED
   *  for a message that has none; `limit` is the most streams of the type open at once. */
  keyed?: { key(message: Record<string, unknown>): string | typeof REFUSED; limit: number }
  /** `REFUSED` for a body that is not a message of its type. Otherwise the stream is open, and the handler's to write on. */
  open(message: Record<string, unknown>, stream: ListenerStream): typeof REFUSED | void
}

export interface DevicesListenerOptions {
  /** devices/listenerPath.ts; null where there is no socket: Windows, or a data folder and a home both too long. */
  path: string | null
  /** Windows: the pipe served instead of `path` (lib/windows/pipeAuth.ts `newPipePath`), and the data folder that holds
   *  its token and record. */
  pipe?: { path: string; dataDir: string }
  handlers: Readonly<Record<string, ListenerHandler | ListenerStreamHandler>>
  log(line: string): void
  /** Monotonic milliseconds. */
  now?: () => number
}

export interface DevicesListener {
  close(): Promise<void>
}

type Dropped = 'unknown' | 'oversized' | 'rate' | 'refused' | 'failed'

const NONE_DROPPED: Readonly<Record<Dropped, number>> = { unknown: 0, oversized: 0, rate: 0, refused: 0, failed: 0 }
const SECOND_MS = 1_000
const MINUTE_MS = 60_000

/** At most `limit` in any second: the times of the last `limit` taken, so a first second holds no more than the rest. */
class PerSecond {
  private readonly times: number[] = []
  private oldest = 0
  constructor(private readonly limit: number) {}

  /** A clock that stepped back frees nothing. */
  full(at: number): boolean {
    return this.times.length === this.limit && at - this.times[this.oldest]! < SECOND_MS
  }

  take(at: number): void {
    if (this.full(at)) return
    if (this.times.length < this.limit) this.times.push(at)
    else {
      this.times[this.oldest] = at
      this.oldest = (this.oldest + 1) % this.limit
    }
  }
}

/**
 * How the devices open their listener on [dataDir]'s socket, or on Windows a pipe with a new name each start, as the
 * daemon's: the same in their own process (services/devicesProcess.ts) and in the core's (services/inline.ts).
 */
export function listenForDevices(
  dataDir: string,
  platform: NodeJS.Platform,
  open: typeof openDevicesListener = openDevicesListener,
): (handlers: DevicesListenerOptions['handlers'], log: (line: string) => void) => Promise<DevicesListener | null> {
  return (handlers, log) => open({
    path: devicesListenerPath(dataDir, platform),
    pipe: platform === 'win32' ? { path: newPipePath(), dataDir } : undefined,
    handlers,
    log,
  })
}

/**
 * Serve `handlers` on the devices' socket or pipe, or nothing: no path, a folder that is not this account's own, a token
 * that cannot be trusted, a name a live listener holds, a socket that cannot be made, or a record that cannot be
 * written. Each is one log line, and the devices run on without it.
 */
export async function openDevicesListener(
  { path, pipe, handlers, log, now = () => performance.now() }: DevicesListenerOptions,
): Promise<DevicesListener | null> {
  const where = pipe?.path ?? path
  if (where === null) {
    log('[devices] listener not opened · no path')
    return null
  }
  let token: Buffer | undefined
  if (pipe) {
    // The folder check on Windows is the daemon token's own: inside the profile, and no link (lib/secureState.ts).
    try {
      token = ensureDaemonToken(pipe.dataDir, DEVICES_TOKEN_FILE)
    } catch (error) {
      log(`[devices] listener not opened · token · ${errorKind(error)}`)
      return null
    }
  } else {
    let folder: Stats | undefined
    try { folder = lstatSync(dirname(where)) } catch { /* a short folder not made yet: listenLocalSocket makes it owner only */ }
    // What a client asks of the socket's folder before it sends (socketIsPrivate): a real folder of this account that no
    // one else can write to, where no other account can put a socket of its own in this one's place.
    if (folder && (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o022) !== 0)) {
      log('[devices] listener not opened · folder not private')
      return null
    }
  }

  const largest = Math.max(...Object.values(handlers).map(({ maxBytes }) => maxBytes))
  // A rate per type per connection, gone with the connection: no table to bound or clean. And one per type across them.
  const rates = new WeakMap<Socket, Map<string, PerSecond>>()
  const wide = new Map(Object.entries(handlers).map(([type, { perSecond }]) => [type, new PerSecond(perSecond * LISTENER_MAX_CONNECTIONS)]))
  const droppedRate = new PerSecond(LISTENER_DROPPED_PER_SECOND)
  // Each connection's deadline, gone with it.
  const deadlines = new WeakMap<Socket, NodeJS.Timeout>()
  /** [socket]'s deadline [ms] from now, in place of the one it had. */
  const deadline = (socket: Socket, ms: number): void => {
    clearTimeout(deadlines.get(socket))
    deadlines.set(socket, setTimeout(() => socket.destroy(), ms).unref())
  }
  const waiting = new Set<AbortController>()
  // The open streams of each type by key ('' for a type that has none), as how to end each; and the connections that
  // hold one.
  const streams = new Map<string, Map<string, (reason: StreamEnd) => void>>()
  const streaming = new WeakSet<Socket>()
  let dropped = { ...NONE_DROPPED }
  let minute: NodeJS.Timeout | undefined

  const count = (kind: Dropped): void => {
    dropped[kind]++
    droppedRate.take(now())
    minute ??= setTimeout(() => {
      minute = undefined
      log(`[devices] listener in the last minute: ${dropped.unknown} unknown, ${dropped.oversized} oversized, ${dropped.rate} over rate, ${dropped.refused} refused, ${dropped.failed} failed`)
      dropped = { ...NONE_DROPPED }
    }, MINUTE_MS).unref()
  }

  const drop = (res: ServerResponse, status: number, kind: Dropped, close = false): void => {
    count(kind)
    res.writeHead(status, close ? { Connection: 'close' } : undefined).end()
  }

  // A connection that holds a stream sends nothing more on it: its answer would wait behind a stream that never ends.
  const heldByStream = (socket: Socket): boolean => {
    if (!streaming.has(socket)) return false
    count('refused')
    socket.destroy()
    return true
  }

  const allowed = (socket: Socket, type: string, perSecond: number): boolean => {
    let own = rates.get(socket)
    if (!own) rates.set(socket, own = new Map())
    let rate = own.get(type)
    if (!rate) own.set(type, rate = new PerSecond(perSecond))
    const across = wide.get(type)!
    const at = now()
    if (rate.full(at) || across.full(at)) return false
    rate.take(at)
    across.take(at)
    return true
  }

  const openStream = (type: string, handler: ListenerStreamHandler, message: Record<string, unknown>, socket: Socket, res: ServerResponse): void => {
    const { standby } = message
    if (standby !== undefined && typeof standby !== 'boolean') return drop(res, 400, 'refused')
    let key: string | typeof REFUSED
    // The handler's code, as its open below: a throw would go unanswered and reject settle() with nobody to catch it.
    try {
      key = handler.keyed ? handler.keyed.key(message) : ''
    } catch {
      return drop(res, 500, 'failed')
    }
    if (key === REFUSED) return drop(res, 400, 'refused')
    let ofType = streams.get(type)
    if (!ofType) streams.set(type, ofType = new Map())
    // A watch a newer one replaced stands by: it never takes the stream from one that is open, so two watches at once do
    // not take it from each other. Not counted: it is the answer a standing watch waits on, not a message dropped. A new
    // key past its type's limit is the same answer, before its handler opens anything: a key already open is replaced.
    if ((standby && ofType.has(key)) || (handler.keyed && !ofType.has(key) && ofType.size >= handler.keyed.limit)) {
      res.writeHead(409).end()
      return
    }
    const ended = new AbortController()
    // At most one line waits to drain, and only for the 2 s a connection has to answer: a client that stops reading
    // would otherwise hold the stream and its buffered lines.
    let writable = false
    let stall: NodeJS.Timeout | undefined
    let whenWritable: (() => void) | undefined
    // The last line, once `finish` named it: sent in place of the next `ready`, so nothing is written after it.
    let last: string | undefined
    // The first reason stays: the close that follows any end reads as the client gone.
    const end = (reason: StreamEnd): void => {
      if (ended.signal.aborted) return
      writable = false
      ended.abort(reason)
      clearTimeout(stall)
      ofType.delete(key)
      // Its connection has no deadline left to free its slot. A replaced one's goes once its last line is taken, which
      // tells its watch to stand by, or 2 s on for a client that has stopped reading.
      if (reason !== 'replaced') return void socket.destroy()
      const unread = setTimeout(() => socket.destroy(), LISTENER_TIMEOUT_MS).unref()
      socket.once('close', () => clearTimeout(unread))
      res.end(`${REPLACED_LINE}\n`, () => socket.destroy())
    }
    // The handler's code, run from the socket's write callback too: a throw there would end the devices process, so it
    // ends only this stream.
    const ready = (): void => {
      if (last !== undefined) {
        stall = setTimeout(() => end('stalled'), LISTENER_TIMEOUT_MS).unref()
        // A write's callback says whether the socket took the line; `end`'s is its 'finish', which Node emits for a client
        // gone mid-write too. The end of the body then goes before the connection.
        res.write(last, (error) => {
          if (error) return end('gone')
          res.end(() => end('finished'))
        })
        return
      }
      writable = true
      try {
        whenWritable?.()
      } catch {
        count('failed')
        end('closed')
      }
    }
    let answer: typeof REFUSED | void
    try {
      answer = handler.open(message, {
        ended: ended.signal,
        onWritable: (run) => { whenWritable = run },
        finish: (line) => {
          if (last !== undefined || ended.signal.aborted) return
          last = `${JSON.stringify(line)}\n`
          // Writable: no line is draining and the stream is open, so nothing else will call `ready`.
          if (!writable) return
          writable = false
          ready()
        },
        write: (line) => {
          if (!writable) return false
          writable = false
          stall = setTimeout(() => end('stalled'), LISTENER_TIMEOUT_MS).unref()
          // Called once the socket has taken the line, or with an error as its connection goes, before the close that
          // ends the stream: it stays unwritable then.
          res.write(`${JSON.stringify(line)}\n`, (error) => {
            clearTimeout(stall)
            if (!error && !ended.signal.aborted) ready()
          })
          return true
        },
      })
    } catch {
      ended.abort('closed')
      return drop(res, 500, 'failed')
    }
    if (answer === REFUSED) {
      ended.abort('closed')
      return drop(res, 400, 'refused')
    }
    ofType.get(key)?.('replaced')
    ofType.set(key, end)
    streaming.add(socket)
    clearTimeout(deadlines.get(socket))
    res.once('close', () => end('gone'))
    // Every end destroys its connection, so a client must not keep it for another message.
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', Connection: 'close' }).flushHeaders()
    ready()
  }

  const settle = async (req: IncomingMessage, res: ServerResponse, body: Buffer): Promise<void> => {
    // Sent in the same write as the message that opened its connection's stream, it came before the stream was open.
    if (heldByStream(req.socket)) return
    const message = messageOf(body)
    if (!message) return drop(res, 400, 'refused')
    const type = message.type as string
    const handler = Object.hasOwn(handlers, type) ? handlers[type] : undefined
    if (!handler) return drop(res, 404, 'unknown')
    if (body.length > handler.maxBytes) return drop(res, 413, 'oversized')
    if (!allowed(req.socket, type, handler.perSecond)) return drop(res, 429, 'rate')
    if ('open' in handler) return openStream(type, handler, message, req.socket, res)
    if (handler.answerMs !== undefined) {
      deadline(req.socket, handler.answerMs)
      res.once('finish', () => deadline(req.socket, LISTENER_TIMEOUT_MS))
    }
    const gone = new AbortController()
    waiting.add(gone)
    res.once('close', () => { if (!res.writableFinished) gone.abort() })
    let reply: string | undefined
    try {
      const answer = await handler.handle(message, gone.signal)
      if (answer === REFUSED) return drop(res, 400, 'refused')
      if (answer === NOT_NOW) {
        res.writeHead(409).end()
        return
      }
      reply = JSON.stringify(answer)
    } catch {
      return drop(res, 500, 'failed')
    } finally {
      waiting.delete(gone)
    }
    if (reply === undefined) res.writeHead(204).end()
    else res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(reply) }).end(reply)
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    if (heldByStream(req.socket)) return
    // A next message on a connection kept alive has the same time, counted from this answer.
    res.once('finish', () => deadlines.get(req.socket)?.refresh())
    // Its body is never read, so the connection closes after the answer rather than reading through that body, of any
    // size, to a next message.
    if (req.method !== 'POST' || req.url !== '/') return drop(res, 405, 'refused', true)
    // A loop of what is dropped costs a read and a parse each: past the dropped rate, neither.
    if (droppedRate.full(now())) return drop(res, 429, 'rate', true)
    const chunks: Buffer[] = []
    let size = 0
    const take = (chunk: Buffer): void => {
      size += chunk.length
      if (size <= largest) {
        chunks.push(chunk)
        return
      }
      // Reading stops one chunk past the largest body any type takes, and the connection goes with the rest of it.
      req.off('data', take).off('end', done)
      drop(res, 413, 'oversized', true)
    }
    const done = (): void => void settle(req, res, Buffer.concat(chunks))
    req.on('data', take).on('end', done)
  }

  let listening: LocalSocketServer
  try {
    listening = await listenLocalSocket(onRequest, where, { token })
  } catch (error) {
    log(`[devices] listener not opened · ${(error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'in use' : 'failed'}`)
    return null
  }
  // Held streams never take a message's connection: a Stop hook's nudge or a notice still gets through with every one open.
  listening.server.maxConnections = LISTENER_MAX_CONNECTIONS + streamsAtMost(handlers)
  // A deadline of its own, as Node's timeouts hold a slot far longer: it checks headersTimeout and requestTimeout every
  // 30 s, and keeps a connection idle after its answer for keepAliveTimeout and a second (measured: 30 s for a sender of
  // a byte at a time, 6 s for one that sends nothing more).
  listening.server.on('connection', (socket: Socket) => {
    deadline(socket, LISTENER_TIMEOUT_MS)
    socket.once('close', () => clearTimeout(deadlines.get(socket)))
  })
  // Said in each answer (`Keep-Alive: timeout=2`): a Node client lets go of an idle connection a second before the
  // deadline, rather than send on one the listener is closing.
  listening.server.keepAliveTimeout = LISTENER_TIMEOUT_MS
  // A listener never keeps its process up.
  listening.server.unref()
  if (pipe) {
    // Clients find the pipe only by its record: a pipe nobody can find is not open.
    try {
      writeDevicesRecord(pipe.dataDir, { pipe: pipe.path, pid: process.pid })
    } catch (error) {
      await listening.close()
      log(`[devices] listener not opened · record · ${errorKind(error)}`)
      return null
    }
  }
  // No path: a path holds the account's name.
  log('[devices] listener open')

  let closed: Promise<void> | undefined
  return {
    close: () => closed ??= (async () => {
      clearTimeout(minute)
      for (const ofType of streams.values()) for (const end of ofType.values()) end('closed')
      const gone = listening.close()
      for (const each of waiting) each.abort()
      await gone
      if (pipe) removeDevicesRecord(pipe.dataDir, pipe.path)
    })(),
  }
}

/** The most streams open at once: one of each unkeyed type, a keyed type's limit of each keyed one. */
function streamsAtMost(handlers: DevicesListenerOptions['handlers']): number {
  return Object.values(handlers).reduce((sum, handler) => sum + ('open' in handler ? handler.keyed?.limit ?? 1 : 0), 0)
}

/** A JSON object with a string `type`, or null. */
function messageOf(body: Buffer): Record<string, unknown> | null {
  try {
    const message: unknown = JSON.parse(body.toString('utf8'))
    return typeof message === 'object' && message !== null && !Array.isArray(message) && typeof (message as { type?: unknown }).type === 'string'
      ? message as Record<string, unknown> : null
  } catch {
    return null
  }
}

export const FRONT_PER_SECOND = 10
/** The longest message front takes, `{"type":"front","app":"terminal-app"}`, is 37 bytes. */
export const FRONT_MAX_BYTES = 64

const FRONT_APPS: ReadonlySet<string> = new Set([...APP_IDS, FRONT_NONE])

/** The app in front, from `harness hardware watch`: an app id or `none`, handed on. It keeps nothing and logs nothing,
 *  as which app a person has in front goes nowhere but the dial. */
export function frontHandler(front: (app: string) => void): ListenerHandler {
  return {
    maxBytes: FRONT_MAX_BYTES,
    perSecond: FRONT_PER_SECOND,
    handle: ({ app }) => {
      if (typeof app !== 'string' || !FRONT_APPS.has(app)) return REFUSED
      front(app)
    },
  }
}

export const ATTACH_PER_SECOND = 10
/** The message, `{"type":"attach","sessionId":"<uuid>"}`, is 68 bytes. */
export const ATTACH_MAX_BYTES = 96

/** The session the Claude app shows, from the harness-device mod: its own session id, handed on. It keeps nothing and
 *  logs nothing, as the id names a person's session. */
export function attachHandler(attach: (sessionId: string) => void): ListenerHandler {
  return {
    maxBytes: ATTACH_MAX_BYTES,
    perSecond: ATTACH_PER_SECOND,
    handle: ({ sessionId }) => {
      if (typeof sessionId !== 'string' || !CLAUDE_SESSION_ID.test(sessionId)) return REFUSED
      attach(sessionId)
    },
  }
}

/** One a second on a connection: the notice desk's own limits are a minute an agent, so more would only be refused. */
export const NOTICE_PER_SECOND = 1
/** The longest notice, a 239-byte line, a whole text of 956 bytes escaped to at most 1,912 by quotes and backslashes, a
 *  128-character session id and a 64-letter folder, is under 3 KiB. */
export const NOTICE_MAX_BYTES = 4096

const NOTICE_ENGINES: ReadonlySet<unknown> = new Set(['claude', 'codex'])

type NoticeCaller = Pick<NoticeAsk, 'engine' | 'sessionId' | 'folder'>

/** Who sent a notice message, as `harness device notify` reads it (devices/notice.ts `noticeCaller`): typed, or
 *  REFUSED for fields the command would not send. */
function callerOf({ engine, sessionId, folder }: Record<string, unknown>): NoticeCaller | typeof REFUSED {
  if (engine !== undefined && !NOTICE_ENGINES.has(engine)) return REFUSED
  // A session id ties a notice to an agent only beside the engine that made it.
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !NOTICE_SESSION.test(sessionId) || engine === undefined)) return REFUSED
  // The command cleans the folder before it sends: one that differs did not come from it.
  if (folder !== undefined && (typeof folder !== 'string' || folder === '' || folder !== noticeFolder(folder))) return REFUSED
  const caller: NoticeCaller = {}
  if (engine !== undefined) caller.engine = engine as NoticeAsk['engine']
  if (sessionId !== undefined) caller.sessionId = sessionId
  if (folder !== undefined) caller.folder = folder
  return caller
}

/** The whole text beside [text], as `harness device notify` composes it (lib/dialNotice.ts `composeNotice`): none, or
 *  REFUSED for one the command would not send. */
function fullOf(full: unknown, text: string): Pick<NoticeAsk, 'full'> | typeof REFUSED {
  if (full === undefined) return {}
  // Cleaned and cut as the command composes it, opened with the line's state, and sent only when the line cut it, so
  // longer, which refuses '' too. Longer in UTF-16 units: a line cut by bytes whose one dropped letter was an emoji has as
  // many letters as its whole text.
  if (typeof full !== 'string' || full !== noticeLine(full, NOTICE_FULL_MAX_CHARS) || Buffer.byteLength(full) > NOTICE_FULL_MAX_BYTES
    || full.length <= text.length || noticeKind(full) !== noticeKind(text)) return REFUSED
  return { full }
}

/** An agent that names itself: its engine and session id, and its folder when the command read one. */
export interface NoticeWho { engine: 'claude' | 'codex'; sessionId: string; folder?: string }

/** The agent a message names, or REFUSED: a command typed by hand outside an agent's session sends no session id, so
 *  it names no agent's cards. */
function whoOf(message: Record<string, unknown>): NoticeWho | typeof REFUSED {
  const caller = callerOf(message)
  // callerOf takes a session id only beside its engine.
  return caller === REFUSED || caller.sessionId === undefined ? REFUSED : caller as NoticeWho
}

/** One a second on a connection: an agent lists or closes its cards a few times a turn, so more is a loop. */
export const NOTICE_CARDS_PER_SECOND = 1
/** The longest message, a `noticeDone` with a 128-character session id and a folder of 64 four-byte letters, is under
 *  512 bytes. */
export const NOTICE_CARDS_MAX_BYTES = 1024

/** An agent's open cards, for `harness device notify --list`: the caller handed on as typed fields, answered
 *  `{ cards }`. It keeps nothing and logs nothing: a card is the agent's words. */
export function noticeListHandler(list: (who: NoticeWho) => NoticeCard[]): ListenerHandler {
  return {
    maxBytes: NOTICE_CARDS_MAX_BYTES,
    perSecond: NOTICE_CARDS_PER_SECOND,
    handle: (message) => {
      const who = whoOf(message)
      return who === REFUSED ? REFUSED : { cards: list(who) }
    },
  }
}

/** The close of an agent's card, or all of them, for `harness device notify --done <id>|all`: the caller and the id
 *  handed on, answered `{ closed }`. It keeps nothing and logs nothing, as an id names a card. */
export function noticeDoneHandler(done: (who: NoticeWho, id: string) => number): ListenerHandler {
  return {
    maxBytes: NOTICE_CARDS_MAX_BYTES,
    perSecond: NOTICE_CARDS_PER_SECOND,
    handle: (message) => {
      const { id } = message
      if (typeof id !== 'string' || (id !== 'all' && !NOTICE_CARD_ID.test(id))) return REFUSED
      const who = whoOf(message)
      return who === REFUSED ? REFUSED : { closed: done(who, id) }
    },
  }
}

/** How long a notice may take to answer: a take from a dial elsewhere (NOTICE_TAKE_MS) and the second and a half its card
 *  takes to be read, made and posted, within the 5 s `harness device notify` waits (devices/notice.ts). */
export const NOTICE_ANSWER_MS = NOTICE_TAKE_MS + 1_500

/** A notice's answer: the id of the card it made, or with `no dial` the names of the account's dial hosts elsewhere that
 *  took no card (devices/notice.ts says each). */
export interface NoticeReply { result: NoticeResult; id?: string; missed?: string[] }

/** An agent's notice, from `harness device notify`: handed on as five typed fields, answered `{ result }`, with the id
 *  of the card it made so its agent can close that card without a list. It keeps nothing and logs nothing: the line and
 *  the whole text are the agent's words. A notice offered to dials on other computers is answered once they took it or
 *  not (cable/noticePosts.ts NOTICE_TAKE_MS). */
export function noticeHandler(notify: (ask: NoticeAsk) => NoticeReply | Promise<NoticeReply>): ListenerHandler {
  const answer = ({ result, id, missed }: NoticeReply): NoticeReply =>
    id !== undefined && NOTICE_CARD_ID.test(id) ? { result, id } : missed ? { result, missed } : { result }
  return {
    maxBytes: NOTICE_MAX_BYTES,
    perSecond: NOTICE_PER_SECOND,
    answerMs: NOTICE_ANSWER_MS,
    handle: (message) => {
      const { text } = message
      // The command cleans the line before it sends: one that differs did not come from it.
      if (typeof text !== 'string' || text === '' || text !== noticeLine(text)) return REFUSED
      const whole = fullOf(message.full, text)
      if (whole === REFUSED) return REFUSED
      const caller = callerOf(message)
      if (caller === REFUSED) return REFUSED
      const told = notify({ text, ...whole, ...caller })
      return told instanceof Promise ? told.then(answer) : answer(told)
    },
  }
}

/** One a second on a connection: each Stop hook opens its own and sends once. */
export const NUDGE_PER_SECOND = 1
/** The longest nudge, with a 128-character session id, is 203 bytes. */
export const NUDGE_MAX_BYTES = 256

/** [again]: the stop is the second look (`stop_hook_active`); absent from a hook older than the reminder, which reads no
 *  answer but `{ nudge }` (its `isYes` refuses another key, and its cap is 1 KiB). */
export interface NudgeAsk { engine: 'claude' | 'codex'; sessionId: string; ask: boolean; again?: boolean }

/** Whether the agent gets a second look, and, when it is reminded, its open cards (docs/plans/2026-12-08-dial-needs-list-design.md). */
export interface NudgeAnswer { nudge: boolean; cards?: ReminderCard[] }

/** A Stop hook's report, from `harness device claude stop` or `codex stop`: handed on as four typed fields, answered
 *  `{ nudge }`, or `{ nudge, cards }` when the agent is reminded of its open cards. It keeps nothing and logs nothing: the
 *  id names a person's session. A hook older than the reminder sends no `again`, handed on absent: the devices answer it
 *  `{ nudge }` alone. */
export function nudgeHandler(nudge: (ask: NudgeAsk) => NudgeAnswer): ListenerHandler {
  return {
    maxBytes: NUDGE_MAX_BYTES,
    perSecond: NUDGE_PER_SECOND,
    handle: ({ engine, sessionId, ask, again }) => {
      if (!NOTICE_ENGINES.has(engine)) return REFUSED
      if (typeof sessionId !== 'string' || !NOTICE_SESSION.test(sessionId)) return REFUSED
      if (typeof ask !== 'boolean' || (again !== undefined && typeof again !== 'boolean')) return REFUSED
      return nudge({ engine: engine as NudgeAsk['engine'], sessionId, ask, again })
    },
  }
}

/** One a second on a connection: each hook opens its own and sends once, and the devices ring a stop once however often
 *  Claude Code repeats it. */
export const QUOTA_PER_SECOND = 1
/** The longest report taken, a session id as long as NOTICE_SESSION allows (128), a 32-letter model name and the largest
 *  reset, is 261 bytes: twice that leaves room for a key renamed, never for the agent's text. */
export const QUOTA_MAX_BYTES = 512

/** An agent's stop on its usage quota, from the harness-device plugin's hook: the engine, the session and the stop handed
 *  on, answered nothing. Any other key is refused, so the agent's text never reaches the devices. It keeps nothing and
 *  logs nothing: a refusal is counted in the listener's line, and the id names a person's session. */
export function quotaHandler(report: (who: { engine: 'claude' | 'codex'; sessionId: string }, stop: QuotaStop) => void): ListenerHandler {
  return {
    maxBytes: QUOTA_MAX_BYTES,
    perSecond: QUOTA_PER_SECOND,
    handle: ({ type: _type, engine, sessionId, ...stop }) => {
      if (!NOTICE_ENGINES.has(engine)) return REFUSED
      if (typeof sessionId !== 'string' || !NOTICE_SESSION.test(sessionId)) return REFUSED
      if (!isQuotaStop(stop)) return REFUSED
      report({ engine: engine as 'claude' | 'codex', sessionId }, stop)
    },
  }
}

/** The accounts service sends one at a change of an agent's limit, all that change together in one. */
export const LIMITS_PER_SECOND = 5
/** Its message, `{"type":"limits"}`, is 17 bytes. */
export const LIMITS_MAX_BYTES = 32
/** An agent's limit has changed (services/accounts.ts): what it is now is read from that service. */
export function limitsHandler(changed: () => void): ListenerHandler {
  return bareHandler(LIMITS_MAX_BYTES, LIMITS_PER_SECOND, changed)
}

/** One a second on a connection: the Desktop and `harness hardware watch` each send one at each unlock, and the fleet
 *  drops a repeat of the state it holds. */
export const UNLOCK_PER_SECOND = 1
/** Its message, `{"type":"unlock"}`, is 17 bytes: room for no more than a key's name. */
export const UNLOCK_MAX_BYTES = 32
/** The lock's limits are the unlock's: one at each lock. Its message, `{"type":"lock"}`, is 15 bytes. */
export const LOCK_PER_SECOND = UNLOCK_PER_SECOND
export const LOCK_MAX_BYTES = UNLOCK_MAX_BYTES

/** The computer unlocked, from the Desktop or `harness hardware watch`: its bare message alone, any other key
 *  refused, handed on. It keeps nothing and logs nothing. */
export function unlockHandler(unlock: () => void): ListenerHandler {
  return bareHandler(UNLOCK_MAX_BYTES, UNLOCK_PER_SECOND, unlock)
}

/** The computer locked, from the same two: as the unlock, its bare message alone, handed on, nothing kept or logged. */
export function lockHandler(lock: () => void): ListenerHandler {
  return bareHandler(LOCK_MAX_BYTES, LOCK_PER_SECOND, lock)
}

function bareHandler(maxBytes: number, perSecond: number, act: () => void): ListenerHandler {
  return {
    maxBytes,
    perSecond,
    handle: ({ type: _type, ...rest }) => {
      if (Object.keys(rest).length) return REFUSED
      act()
    },
  }
}

export const NOTIFY_PER_SECOND = 2
/** Its message, `{"type":"notify","mode":"full"}`, is 31 bytes. */
export const NOTIFY_MAX_BYTES = 64

/** The Notifications setting, from `harness hardware watch`: handed on, answered with what `set` answers. */
export function notifyHandler(set: (mode: NotifyMode) => { mode: NotifyMode } | { error: string }): ListenerHandler {
  return {
    maxBytes: NOTIFY_MAX_BYTES,
    perSecond: NOTIFY_PER_SECOND,
    handle: ({ mode }) => isNotifyMode(mode) ? set(mode) : REFUSED,
  }
}

export const TAB_PER_SECOND = 10
/** The longest message tab takes, `{"type":"tab","app":"terminal-app","tty":"/dev/ttys9999"}`, is 57 bytes. */
export const TAB_MAX_BYTES = 96

/** The selected tab of the tab app in front, from `harness hardware watch`: its app and tty, handed on and nothing else.
 *  It keeps nothing and logs nothing, as a tty is as private as the app in front. */
export function tabHandler(report: (tab: Tab) => void): ListenerHandler {
  return {
    maxBytes: TAB_MAX_BYTES,
    perSecond: TAB_PER_SECOND,
    handle: (message) => {
      const tab = tabOf(message)
      if (!tab) return REFUSED
      report(tab)
    },
  }
}

export const THREAD_PER_SECOND = 10
/** The longest message thread takes, `{"type":"thread","title":…}` with 256 three-byte letters, is 796 bytes. */
export const THREAD_MAX_BYTES = 1024

/** The title of the ChatGPT app's window, from `harness hardware watch`: checked again by Harness Device's own rules,
 *  then handed on. The empty title is handed on too: it clears a waiting report. It keeps nothing and logs nothing, as
 *  a title is a person's words. */
export function threadHandler(report: (title: string) => void): ListenerHandler {
  return {
    maxBytes: THREAD_MAX_BYTES,
    perSecond: THREAD_PER_SECOND,
    handle: ({ title }) => {
      const checked = threadTitleOf(title)
      if (checked === null) return REFUSED
      report(checked)
    },
  }
}

/** Two a second on a connection: a watch opens it again after it ends, and a loop cannot churn it. */
export const TABS_PER_SECOND = 2
/** Its longest message, `{"type":"tabs","standby":false,"writes":false}`, is 46 bytes. */
export const TABS_MAX_BYTES = 46

/** Ten a second on a connection: Harness Device answers each typing once, and spoken words are two typings. */
export const WROTE_PER_SECOND = 10
/** Its longest message, `{"type":"wrote","id":"<16 hex>","ok":false}`, is 51 bytes. */
export const WROTE_MAX_BYTES = 64
/** Typings waiting for their `wrote` at once, past which a send is answered `unanswered` at once. Only the open stream
 *  has any: a stream's end answers every one of its own. */
export const WRITES_PENDING = 8

export interface TabsStream {
  handler: ListenerStreamHandler
  isOpen(): boolean
  /** One line for the watch to select the tab; a tap's raises its window too. False with no stream open. Written
   *  whenever the stream takes it: a person's words waiting to be written or answered never hold it back. */
  select(tab: Tab, raise: boolean): boolean
  /** The open stream's line for a person's words: the same object until its stream ends; none with no stream open, or
   *  one whose watch did not say `writes`. */
  line(): TabsLine | undefined
  /** `{ type, id, ok }`, the watch telling what Harness Device wrote: it answers the send waiting on that id. */
  wrote: ListenerHandler
}

/** A stream a watch opened, as the tabs stream writes on it. */
interface Opened {
  stream: ListenerStream
  /** None when its watch did not say `writes`: Harness Device 0.1.x drops a typing unanswered. */
  line?: TabsLine
  select(line: unknown): boolean
  /** Its sends waiting for their `wrote`, by id: each answers (unless its time did already), settles and is gone. */
  pending: Map<string, (word: WroteAnswer) => void>
}

const sentNothing = (word: WroteAnswer): ReturnType<TabsLine['send']> => ({ answer: Promise.resolve(word), settled: Promise.resolve() })

function unrefAfter(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms).unref()
  return () => clearTimeout(timer)
}

/**
 * The stream a watch holds open: the devices tell it which tab to select and, when its watch said `writes`, send a
 * person's words and their Enter on it for Harness Device to write (cable/hosts/tabsLines.ts), each answered by the
 * watch's `wrote`. Nothing waits for a stream that is not open: a select then is not sent. It logs nothing: a line holds
 * a tty and a person's words.
 */
export function tabsStream({ id = () => randomBytes(8).toString('hex'), after = unrefAfter }: {
  id?: () => string
  after?: (ms: number, run: () => void) => () => void
} = {}): TabsStream {
  let open: Opened | undefined

  const opened = (stream: ListenerStream, writes: boolean): Opened => {
    // Whether the stream can take a person's words: from its saying so to the next line written on it, a select's or a
    // send's. A select never asks: it is written whenever the stream takes it, as before words went on the stream.
    let writable = false
    const waiters = new Set<(ok: boolean) => void>()
    const pending: Opened['pending'] = new Map()
    const put = (line: unknown): boolean => {
      writable = false
      return stream.write(line)
    }
    stream.onWritable(() => {
      writable = true
      for (const wake of waiters) wake(true)
    })
    stream.ended.addEventListener('abort', () => {
      writable = false
      for (const wake of waiters) wake(false)
      // A watch answers only what was sent on its own stream: what this one had not answered, none will.
      for (const settle of pending.values()) settle('ended')
      // A newer stream is the open one by the time the older ends.
      if (open?.stream === stream) open = undefined
    })
    const line: TabsLine = {
      writable: () => writable,
      ready: (ms) => {
        if (writable || stream.ended.aborted) return Promise.resolve(writable)
        return new Promise((resolve) => {
          // Every waiter wakes at a drain, and the first words sent take it: the others find it unwritable again.
          const wake = (ok: boolean): void => {
            waiters.delete(wake)
            cancel()
            resolve(ok)
          }
          waiters.add(wake)
          const cancel = after(ms, () => wake(false))
        })
      },
      send: (typing) => {
        if (stream.ended.aborted) return sentNothing('ended')
        if (!writable || pending.size >= WRITES_PENDING) return sentNothing('unanswered')
        const key = id()
        // Made anew, the id first: the line holds these keys and nothing else the caller's object holds.
        const sent: TabsTyping = 'write' in typing
          ? { write: { id: key, app: typing.write.app, tty: typing.write.tty, text: typing.write.text } }
          : { enter: { id: key, app: typing.enter.app, tty: typing.enter.tty } }
        // One the watch would drop (typingOf, as it reads lines) gets no `wrote`: answered now, it holds no tty's lock.
        if (typingOf(sent) === null || typingLine(sent) === null || !put(sent)) return sentNothing('unanswered')
        let answer!: (word: WroteAnswer) => void
        let settle!: () => void
        const result = {
          answer: new Promise<WroteAnswer>((resolve) => { answer = resolve }),
          settled: new Promise<void>((resolve) => { settle = resolve }),
        }
        // One not answered in time has failed, but it waits on for its `wrote` or its stream's end, and the tty's lock
        // waits on `settled`: Harness Device's script thread can hold a write for minutes behind a consent prompt, and a
        // late write must never meet another send's Enter.
        const cancel = after(TYPE_ANSWER_MS, () => answer('unanswered'))
        pending.set(key, (word) => {
          pending.delete(key)
          cancel()
          answer(word)
          settle()
        })
        return result
      },
      ended: stream.ended,
    }
    return { stream, line: writes ? line : undefined, select: put, pending }
  }

  return {
    handler: {
      maxBytes: TABS_MAX_BYTES,
      perSecond: TABS_PER_SECOND,
      open: ({ writes }, stream) => {
        if (writes !== undefined && typeof writes !== 'boolean') return REFUSED
        open = opened(stream, writes === true)
      },
    },
    isOpen: () => open !== undefined,
    select: ({ app, tty }, raise) => open?.select(raise ? { app, tty, raise: true } : { app, tty }) ?? false,
    line: () => open?.line,
    wrote: {
      maxBytes: WROTE_MAX_BYTES,
      perSecond: WROTE_PER_SECOND,
      handle: ({ type: _type, ...told }) => {
        const wrote = wroteOf(told)
        if (!wrote) return REFUSED
        // Any process of this account may post one, so only a random id the open stream waits on answers anything; one
        // answered, of an ended stream or never sent is taken and changes nothing.
        open?.pending.get(wrote.id)?.(wrote.ok ? 'ok' : 'refused')
      },
    },
  }
}

/** One a second on a connection: the plugin's worker opens it again after it ends, and a loop cannot churn it. */
export const DIAL_PER_SECOND = 1
/** Its message, `{"type":"dial","standby":true}`, is 30 bytes. */
export const DIAL_MAX_BYTES = 64
/** The longest name a line holds, in code points: a line stays under 400 bytes in any script. */
export const DIAL_NAME_MAX = 64

export type DialLine = { attached: false } | { attached: true; agent: DialAgent | null }

export interface DialStream {
  handler: ListenerStreamHandler
  /** Whether a stream is open: from its open until it ends. */
  isOpen(): boolean
  /** Whether any dial is attached. */
  attached(on: boolean): void
  /** The agent the dial shows, or null for none. */
  shows(agent: DialAgent | null): void
}

/**
 * The stream Orca's Harness Device plugin holds open to show the dial's state
 * (docs/specs/2026-11-16-orca-device-plugin.md): the state as it opens, then a line each time it changes. Only the latest
 * state is written, once the stream can take a line and only when it differs from the last one written, so a swipe
 * across ten agents while a line drains is two lines, and no timer writes one. A name leaves the process here and
 * nowhere else: the log says only that the stream opened, why it ended and how many lines a minute.
 */
export function dialStream({ log, after, ended }: {
  log(line: string): void
  after(ms: number, run: () => void): () => void
  /** Run once the open stream ends, for any reason: what the plugin told the devices lives no longer than its stream. */
  ended?(): void
}): DialStream {
  let on = false
  let agent: DialAgent | null = null
  /** Writes the latest line on the open stream; none with no stream open. */
  let writer: (() => void) | undefined
  let written = 0

  const latest = (): DialLine => on ? { attached: true, agent } : { attached: false }

  return {
    handler: {
      maxBytes: DIAL_MAX_BYTES,
      perSecond: DIAL_PER_SECOND,
      open: (message, stream) => {
        // A standby open never takes the stream from another Orca that holds it, so this one is never replaced.
        if (message.standby !== true) return REFUSED
        let last: string | undefined
        const write = (): void => {
          const line = latest()
          const text = JSON.stringify(line)
          // One that answers false is not remembered: the next writable call writes the then latest line.
          if (text === last || !stream.write(line)) return
          last = text
          if (written++ === 0) after(MINUTE_MS, () => {
            log(`[devices] dial stream · lines in the last minute: ${written}`)
            written = 0
          })
        }
        writer = write
        log('[devices] dial stream · open')
        stream.ended.addEventListener('abort', () => {
          log(`[devices] dial stream · ended · ${stream.ended.reason}`)
          // A newer stream is the open one by the time the older ends: only the open stream's end closes it and runs `ended`.
          if (writer !== write) return
          writer = undefined
          ended?.()
        })
        stream.onWritable(write)
      },
    },
    isOpen: () => writer !== undefined,
    attached: (next) => {
      on = next
      writer?.()
    },
    shows: (next) => {
      // Made anew: the line's keys in its own order, and nothing else the caller holds. Cut by code point, so a pair
      // stays whole.
      agent = next && { name: [...next.name].slice(0, DIAL_NAME_MAX).join(''), app: next.app }
      writer?.()
    },
  }
}

/** Ten a second on a connection: the plugin sends one each time Orca's worktree on screen changes. */
export const ORCA_FRONT_PER_SECOND = 10
/** Its longest message is 50 handles and a workspace of 1024 three-byte letters, 5321 bytes; one of 1024 quotes and
 *  backslashes, two bytes each once escaped, is 4297. 4096 refused the letters, so the bound is past both. */
export const ORCA_FRONT_MAX_BYTES = 8192
/** The most terminals of a workspace Orca tells a plugin (its PLUGIN_WORKSPACE_TERMINAL_LIMIT). */
export const ORCA_FRONT_MAX_TERMINALS = 50
/** The longest workspace id Orca gives a plugin: its plugin API holds the id to zod's `string().min(1).max(1024)`, which
 *  counts UTF-16 units as `length` does here. */
export const ORCA_FRONT_MAX_WORKSPACE = 1024

// Every control character, C0, DEL and C1 (Unicode's Cc). No `g` flag: a test keeps no position between ids.
const CONTROL_CHAR = /\p{Cc}/u

/** None told (an older plugin), null, or an id of 1 to 1024 characters with no control character. */
const isOrcaWorkspace = (workspace: unknown): workspace is string | null | undefined =>
  workspace === undefined || workspace === null || (typeof workspace === 'string' && workspace !== ''
    && workspace.length <= ORCA_FRONT_MAX_WORKSPACE && !CONTROL_CHAR.test(workspace))

/**
 * The worktree on Orca's screen, from Orca's Harness Device plugin (docs/plans/2026-11-18-dial-orca-tab-scope-design.md,
 * docs/plans/2026-11-23-dial-orca-chats-design.md): its terminals' handles in Orca's order, or null for none, and its
 * workspace id, each handed on as given. An older plugin sends no workspace, handed on as undefined.
 *
 * The id is Orca's own, never mapped here: `identity:<key>` for a worktree with an identity, else the worktree's `id`,
 * its repo's uuid and its folder. That `id` is the `worktreeId` the devices already read from Orca's CLI, and a worktree
 * with no identity has no other name: on the owner's Mac 6 of 17 chats were in such worktrees (2026-11-23). So it is
 * taken as it is, held only to Orca's bounds. The plugin sends null for an id past them, so a workspace outside them
 * did not come from it, and the whole message is refused.
 *
 * Taken only while the plugin's dial stream is open, as the devices drop them when that stream ends: one taken with none
 * open, a late retry, would leave a scope nobody clears. It keeps nothing and logs nothing: a worktree's id holds its
 * folder.
 */
export function orcaFrontHandler(
  isOpen: () => boolean,
  front: (terminals: readonly string[] | null, workspace: string | null | undefined) => void,
): ListenerHandler {
  return {
    maxBytes: ORCA_FRONT_MAX_BYTES,
    perSecond: ORCA_FRONT_PER_SECOND,
    handle: ({ terminals, workspace }) => {
      if (!isOpen()) return REFUSED
      if (terminals !== null && !(Array.isArray(terminals) && terminals.length <= ORCA_FRONT_MAX_TERMINALS
        && terminals.every((handle): handle is string => typeof handle === 'string' && ORCA_HANDLE.test(handle)))) return REFUSED
      if (!isOrcaWorkspace(workspace)) return REFUSED
      front(terminals, workspace)
    },
  }
}

/** One a second on a connection: Chief's process opens it again after it ends, and a loop cannot churn it. */
export const CHIEF_PER_SECOND = 1
/** Its longest message, `{"type":"chief","standby":false}`, is 32 bytes. */
export const CHIEF_MAX_BYTES = 64
/** Lines waiting for one that drains, which has 2 s: a person says and touches a few in that time, so more is a Pro that
 *  loops. */
export const CHIEF_LINES_MAX = 32

export interface ChiefStream {
  handler: ListenerStreamHandler
  isOpen(): boolean
  /** Whether a Pro with Chief is there and awake, and set quiet: said as a stream opens and on each change. */
  pro(state: { pro: boolean; quiet: boolean; isMute?: true }): void
  /** Whether this computer's screen is locked, said so too once that is known. */
  locked(is: boolean): void
  /** False, with nothing kept, when nobody hears it: no stream is open, or it reads nothing. */
  tell(line: ChiefLine): boolean
}

/**
 * The stream Chief's process holds open (devices/harness-pro/docs/chief.md, "At the devices' listener"): a line for what
 * the person says to Chief, each touch, and what came of each clip, in the order they came. What a person said is told
 * to a stream that is open or to nobody: said a minute later to a Chief that started again, it would be answered out of
 * nowhere. A line leaves the process here and nowhere else: the log says only that the stream opened and why it ended.
 */
export function chiefStream({ log, opened, ended }: {
  log(line: string): void
  /** Run as a stream opens where there was none: Chief is there. */
  opened(): void
  /** Run once the open stream ends, for any reason: what waits for Chief's answer gets none. */
  ended(): void
}): ChiefStream {
  let state: { pro: boolean; quiet: boolean; isMute?: true } = { pro: false, quiet: false }
  let locked: boolean | undefined
  let open: { put(line: ChiefLine): boolean } | undefined

  return {
    handler: {
      maxBytes: CHIEF_MAX_BYTES,
      perSecond: CHIEF_PER_SECOND,
      open: (_message, stream) => {
        const lines: ChiefLine[] = [state, ...(locked === undefined ? [] : [{ locked }])]
        let writable = false
        const next = (): void => {
          if (writable && lines.length > 0 && stream.write(lines[0])) {
            writable = false
            lines.shift()
          }
        }
        const mine = {
          put: (line: ChiefLine): boolean => {
            if (lines.length >= CHIEF_LINES_MAX) return false
            lines.push(line)
            next()
            return true
          },
        }
        const first = open === undefined
        open = mine
        log('[devices] chief · open')
        stream.ended.addEventListener('abort', () => {
          log(`[devices] chief · ended · ${stream.ended.reason}`)
          // A newer stream is the open one by the time the older ends.
          if (open !== mine) return
          open = undefined
          ended()
        })
        stream.onWritable(() => {
          writable = true
          next()
        })
        if (first) opened()
      },
    },
    isOpen: () => open !== undefined,
    pro: (now) => {
      if (now.pro === state.pro && now.quiet === state.quiet && now.isMute === state.isMute) return
      state = { pro: now.pro, quiet: now.quiet, ...(now.isMute && { isMute: true }) }
      open?.put(state)
    },
    locked: (is) => {
      if (is === locked) return
      locked = is
      open?.put({ locked })
    },
    tell: (line) => open?.put(line) ?? false,
  }
}

/** The most Chief says or sends in one go, in letters. A clip holds a tenth of it; an agent's words are a person's
 *  decision, not a document. */
export const CHIEF_TEXT_MAX = 4_000
/** A text of that many letters, six bytes each at most once escaped, and its ids. */
export const CHIEF_TEXT_MAX_BYTES = 6 * CHIEF_TEXT_MAX + 512
/** With what it answers, all digests but the choice (cable/chiefSend.ts isAbout). */
export const CHIEF_SEND_MAX_BYTES = CHIEF_TEXT_MAX_BYTES + 6 * OPTION_MAX + 2_048
/** The numbers a Pro reads as a clip's: a positive 32-bit one. */
export const CHIEF_CLIP_ID_MAX = 0x7fffffff
/** A Pro holds as many agents, and refuses a longer list whole (`POD_AGENTS_MAX`). */
export const CHIEF_KEYS_MAX = 100
/** An agent's id as a Pro holds it, in bytes (`ID_MAX`, its end included). */
const PRO_AGENT_ID_BYTES = 48
/** That many ids, each quoted with a comma after it. */
export const CHIEF_KEYS_MAX_BYTES = CHIEF_KEYS_MAX * (PRO_AGENT_ID_BYTES + 3) + 64
/** How long until what Chief begins a talk with sounds, or cannot: the voice's first sound, and the Pro that takes it. */
export const CHIEF_SAY_MS = 12_000
/** How long a send may take to be answered: past its own bound (cable/chiefSend.ts SEND_MS), so its answer is the one
 *  heard. devices/chiefClient.ts waits a little longer. */
export const CHIEF_SEND_MS = 45_000
/** Forgetting: Chief's process ends (5 s at most), a gigabyte is deleted, and each other computer does the same (15 s). */
export const CHIEF_FORGET_MS = 60_000
/** A page of what they answered before: past how long it is waited for (chief/decide/pages.ts WAIT_MS, and one question more). */
export const CHIEF_PAST_MS = 80_000
export const CHIEF_PAST_LIMIT = 500
/** The decisions a Pro holds, and the longest a topic or a name may come. */
export const CHIEF_ROWS_MAX = 49
export const CHIEF_ROW_TEXT_MAX = 200
/** Of a decision's options, so many and so much of each: words to be heard by (cable/voiceTerms.ts). */
export const CHIEF_OPTIONS_MAX = 8
export const CHIEF_OPTION_MAX = 100
/** Two texts, the options and one of them again a row, six bytes a letter at most once escaped, and its id. */
const CHIEF_LIST_MAX_BYTES = CHIEF_ROWS_MAX * (6 * (2 * CHIEF_ROW_TEXT_MAX + (CHIEF_OPTIONS_MAX + 1) * CHIEF_OPTION_MAX) + 160)
/** On a connection. Chief's list changes a few times a minute; a decision several agents wait on goes to each at once. */
export const CHIEF_MESSAGES_PER_SECOND = 10

/** What the devices do for Chief (cable/chiefPro.ts, cable/chiefSend.ts). */
export interface ChiefActs {
  list(rows: ChiefRow[], mode?: Mode): void
  /** False: no Pro to say it now. Of what begins a talk that is known once it sounds. */
  say(clip: ChiefClip): boolean | Promise<boolean>
  /** It may say [text] in a moment, or, with none, does not say what it told so. */
  makes(text?: string): void
  /** What Chief knows of what `perhaps` [id] told. */
  through(id: string, read: ChiefRead): void
  /** [renews]: what was heard was for Chief, and is not answered. [answers]: the note that was. */
  end(renews: boolean, answers?: string): void
  /** The talk that is on is over, on every Pro. */
  over(): void
  keys(ids: string[]): void
  /** The agents with news for them: their tiles on LIVE are green. */
  news(ids: string[]): void
  /** How loud Chief speaks, after [level] when there is one. Undefined: no Pro. */
  volume(level?: number): number | undefined
  /** [machine]: the computer that agent is on, where Chief knows it. [decision]: the one the person answered. [rests]: Chief's own, only while
   *  that agent rests. */
  send(words: { agentId: string; text: string; machine?: string; decision?: string; about?: About; rests?: true }): Promise<{ ok: true; held: boolean; asks?: true; id?: string } | { ok: false; reason: string; unknown?: true; id?: string }>
  /** Chief wrote in its files. [to]: it has thought about everything until then. */
  wrote(to?: string): void
  wordsWritten(deskAt?: number): void
  readsApps(): void
  /** Its model is refused, or answers again. */
  model(out: boolean): void
  /** Whether the person's words for a decision may go from here, or they answered it at another computer. [forThem]: Chief's own, in Auto. */
  take(id: string, forThem?: true): Promise<boolean>
  /** What they answered in old sessions on that computer, before a time or up to now. Null: it does not answer now, or still reads. */
  past(machine: string, ask: { before?: string; limit: number }): Promise<PastPage | null>
  drop(id: string): Promise<boolean | undefined>
  forget(): Promise<{ ok: true; later: string[] } | { ok: false }>
  /** `harness chief model set|clear`: [mind] to the person's own model, or back to ours with null (chief/shared/ownModel.ts). */
  own(mind: Mind, chosen: Chosen | null): Promise<void>
}

const isAgentId = (id: unknown, maxBytes: number): id is string =>
  typeof id === 'string' && id !== '' && Buffer.byteLength(id) <= maxBytes && !CONTROL_CHAR.test(id)
const CHIEF_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
/** As a Pro takes one (cable/chiefPro.ts). */
const isDecisionId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,24}$/.test(id)
/** It only picks a picture: a row whose engine is no such word goes without. */
const isEngineId = (engine: unknown): engine is string => typeof engine === 'string' && /^[\w-]{1,24}$/.test(engine)
/** So does this. */
const isIcon = (icon: unknown): icon is RowIcon => ROW_ICONS.includes(icon as RowIcon)
/** Cut to what a row holds where it is shown. */
const isRowText = (text: unknown, max = CHIEF_ROW_TEXT_MAX): text is string => typeof text === 'string' && text.trim() !== '' && text.length <= max
/** Seconds since 1970, as a Pro holds them. */
const isSecond = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 2 ** 32
const isChiefRow = (row: unknown): row is ChiefRow => {
  const { id, topic, agent, since, urgent, options, pick } = (row ?? {}) as Record<string, unknown>
  return isDecisionId(id) && isRowText(topic) && isRowText(agent) && (since === undefined || isSecond(since)) && (urgent === undefined || isRowText(urgent))
    && (options === undefined || (Array.isArray(options) && options.length <= CHIEF_OPTIONS_MAX && options.every((one) => isRowText(one, CHIEF_OPTION_MAX))))
    && (pick === undefined || isRowText(pick, CHIEF_OPTION_MAX))
}
const isChiefText = (text: unknown): text is string => typeof text === 'string' && text.trim() !== '' && text.length <= CHIEF_TEXT_MAX

/** Chief's messages, each checked and handed on as its fields alone. They keep nothing and log nothing: a clip and what is
 *  sent are words between the person and their agents. */
export function chiefHandlers(chief: ChiefActs): Record<'chiefList' | 'chiefNews' | 'chiefSay' | 'chiefMakes' | 'chiefThrough' | 'chiefEnd' | 'chiefKeys' | 'chiefVolume' | 'chiefSend' | 'chiefWrote' | 'chiefWords' | 'chiefReadsApps' | 'chiefModel' | 'chiefTake' | 'chiefPast' | 'chiefDrop' | 'chiefForget' | 'chiefOwnModel', ListenerHandler> {
  const perSecond = CHIEF_MESSAGES_PER_SECOND
  const agents = (tell: (ids: string[]) => void): ListenerHandler => ({
    maxBytes: CHIEF_KEYS_MAX_BYTES,
    perSecond,
    handle: ({ ids }) => {
      if (!Array.isArray(ids) || ids.length > CHIEF_KEYS_MAX || !ids.every((id): id is string => isAgentId(id, PRO_AGENT_ID_BYTES - 1))) return REFUSED
      tell([...new Set(ids)])
    },
  })
  return {
    chiefList: {
      maxBytes: CHIEF_LIST_MAX_BYTES,
      perSecond,
      handle: ({ rows, mode }) => {
        if (!Array.isArray(rows) || rows.length > CHIEF_ROWS_MAX || !rows.every(isChiefRow) || (mode !== undefined && !MODES.includes(mode as Mode))) return REFUSED
        chief.list(rows.map(({ id, topic, agent, icon, engine, since, urgent, options, pick }) => ({ id, topic, agent, ...(isIcon(icon) && { icon }), ...(isEngineId(engine) && { engine }), ...(since && { since }), ...(urgent && { urgent }), ...(options && { options }), ...(pick && { pick }) })), mode as Mode | undefined)
      },
    },
    chiefSay: {
      maxBytes: CHIEF_TEXT_MAX_BYTES,
      perSecond,
      answerMs: CHIEF_SAY_MS,
      handle: ({ id, text, answers, about, to, voice, ends, more, quiet }) => {
        // The last piece of a clip may have no text.
        if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > CHIEF_CLIP_ID_MAX || (text !== '' && !isChiefText(text))
          || (answers !== undefined && (typeof answers !== 'string' || answers === '')) || (about !== undefined && !isDecisionId(about))
          || (to !== undefined && !isAgentId(to, PRO_AGENT_ID_BYTES - 1)) || (voice !== undefined && !(typeof voice === 'string' && /^[A-Za-z0-9]{1,64}$/.test(voice)))
          || (ends !== undefined && ends !== true) || (more !== undefined && more !== true) || (quiet !== undefined && (typeof quiet !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(quiet)))) return REFUSED
        const taken = chief.say({ id, text, ...(answers !== undefined && { answers }), ...(about !== undefined && { about }), ...(to !== undefined && { to }), ...(voice !== undefined && { voice }), ...(ends && { ends }), ...(more && { more }), ...(quiet !== undefined && { quiet }) })
        const answer = (is: boolean) => is ? { ok: true } : NOT_NOW
        return typeof taken === 'boolean' ? answer(taken) : taken.then(answer)
      },
    },
    chiefMakes: {
      maxBytes: CHIEF_TEXT_MAX_BYTES,
      perSecond,
      handle: ({ text }) => text === undefined || isChiefText(text) ? chief.makes(text) : REFUSED,
    },
    chiefThrough: {
      maxBytes: 256,
      perSecond,
      handle: ({ id, chance, ready, plain, room, aside, isTheirs }) => {
        if (typeof id !== 'string' || id === '' || (chance !== undefined && !(typeof chance === 'number' && chance >= 0 && chance <= 1))
          || [ready, plain, room].some((one) => one !== undefined && one !== true) || (chance === undefined && !ready && !room && aside === undefined)
          || (aside === undefined ? isTheirs !== undefined : !Number.isInteger(aside) || typeof isTheirs !== 'boolean')) return REFUSED
        chief.through(id, { ...(chance !== undefined && { chance }), ...(ready === true && { ready }), ...(plain === true && { plain }), ...(room === true && { room }), ...(typeof aside === 'number' && { aside: { n: aside, isTheirs: isTheirs === true } }) })
      },
    },
    chiefEnd: {
      maxBytes: 256,
      perSecond,
      handle: ({ renews, answers, over }) => {
        if (over !== undefined) return over === true && renews === undefined && answers === undefined ? chief.over() : REFUSED
        if ((renews !== undefined && renews !== true) || (answers !== undefined && (typeof answers !== 'string' || answers === ''))) return REFUSED
        chief.end(renews === true, answers)
      },
    },
    chiefKeys: agents((ids) => chief.keys(ids)),
    chiefNews: agents((ids) => chief.news(ids)),
    chiefVolume: { maxBytes: 64, perSecond, handle: ({ level }) => level === undefined || isLevel(level) ? { level: chief.volume(level) } : REFUSED },
    chiefSend: {
      maxBytes: CHIEF_SEND_MAX_BYTES,
      perSecond,
      answerMs: CHIEF_SEND_MS,
      handle: ({ agentId, text, machine, decision, about, rests }) => isAgentId(agentId, 128) && isChiefText(text) && (machine === undefined || isAgentId(machine, 128))
        && (decision === undefined || isDecisionId(decision)) && (about === undefined || isAbout(about)) && (rests === undefined || rests === true)
        ? chief.send({ agentId, text, ...(machine !== undefined && { machine }), ...(decision !== undefined && { decision }), ...(about !== undefined && { about }), ...(rests && { rests }) }) : REFUSED,
    },
    chiefWords: {
      maxBytes: 64, perSecond,
      handle: (message) => {
        if (!Object.keys(message).every((key) => key === 'type' || key === 'deskAt')) return REFUSED
        const { deskAt } = message
        if (deskAt === undefined) return chief.wordsWritten()
        return typeof deskAt === 'number' && Number.isSafeInteger(deskAt) && deskAt > 0 ? chief.wordsWritten(deskAt) : REFUSED
      },
    },
    chiefReadsApps: {
      maxBytes: 64, perSecond,
      handle: (message) => Object.keys(message).every((key) => key === 'type') ? chief.readsApps() : REFUSED,
    },
    chiefWrote: {
      maxBytes: 128,
      perSecond,
      handle: ({ to }) => {
        if (to !== undefined && !(typeof to === 'string' && CHIEF_TIME.test(to))) return REFUSED
        chief.wrote(to)
      },
    },
    chiefModel: { maxBytes: 64, perSecond, handle: ({ out }) => typeof out === 'boolean' ? chief.model(out) : REFUSED },
    chiefTake: { maxBytes: 128, perSecond, handle: ({ id, forThem }) => isDecisionId(id) && (forThem === undefined || forThem === true) ? chief.take(id, forThem).then((ok) => ({ ok })) : REFUSED },
    chiefPast: {
      maxBytes: 512,
      perSecond,
      answerMs: CHIEF_PAST_MS,
      handle: ({ machine, before, limit }) => {
        if (!isAgentId(machine, 128) || (before !== undefined && !(typeof before === 'string' && CHIEF_TIME.test(before)))
          || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > CHIEF_PAST_LIMIT) return REFUSED
        return chief.past(machine, { limit, ...(before !== undefined && { before }) }).then((page) => page ? { ...page } : NOT_NOW)
      },
    },
    chiefDrop: { maxBytes: 128, perSecond, handle: ({ id }) => isAgentId(id, 64) ? chief.drop(id).then((ok) => (ok === undefined ? {} : { ok })) : REFUSED },
    chiefForget: { maxBytes: 64, perSecond: 1, answerMs: CHIEF_FORGET_MS, handle: () => chief.forget() },
    // The key comes here and goes nowhere but the file: this line, like every other, logs no word of what it was given.
    chiefOwnModel: {
      maxBytes: 1024,
      perSecond: 1,
      handle: ({ mind, url, model, key, gone }) => {
        const which = MINDS.find((one) => one === mind), address = addressOf(url)
        if (!which) return REFUSED
        if (gone === true) return chief.own(which, null).then(() => ({ ok: true }), () => ({ ok: false }))
        if (!address || address !== url || !isModel(model) || (key !== undefined && !isKey(key))) return REFUSED
        return chief.own(which, { url: address, model, ...(key !== undefined && { key }) }).then(() => ({ ok: true }), () => ({ ok: false }))
      },
    },
  }
}
