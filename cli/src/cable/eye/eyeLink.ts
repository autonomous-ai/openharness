// One Eye's link: which of the fleet's Eye ports to open, the greeting, the rhythm, and the bytes in and out.
//
// The Eye greets every 2 s with no session and every 15 s with one, mid-ask too, each hello carrying a `boot` drawn
// once per boot (#5153). A `welcome` clears any ask on the Eye's screen, so only a hello with a new `boot` gets one:
// that hello is the Eye restarted, which ends whatever was asked of it before.
import { errorKind } from '../../lib/log.js'
import { CableDecoder, CableType } from '../cableFrame.js'
import type { CablePort } from '../cableSession.js'
import type { DialVerdicts } from '../dialPortVerdicts.js'
import { EYE_INTERFACE, type DialPort } from '../serial.js'
import { EYE_PRODUCT, encodeEyeMessage, readEyeMessage, type EyeHostMessage, type EyeMessage } from './eyeWire.js'

export interface EyeLinkDeps {
  log(line: string): void
  /** After welcome; never hello or pong. */
  heard(message: EyeMessage): void
  /** Img and Pcm frames, after welcome. */
  data(kind: 'img' | 'pcm', bytes: Uint8Array): void
  /** `eye:<SERIAL>:2` once greeted; undefined when it goes or restarts. */
  up(id: string | undefined): void
  /** The fleet's store (dial-ports.json), where a board that is not an Eye is kept across restarts: each open resets
   *  the board. None keeps the verdicts in memory only. */
  verdicts?: Pick<DialVerdicts, 'markNotEye' | 'isNotEye' | 'markEye'>
}

type OpenEyePort = (port: DialPort, onData: (chunk: Buffer) => void, onClosed: (why: string) => void) => Promise<CablePort | null>

export interface EyeLink {
  seen(ports: DialPort[], open: OpenEyePort): void
  /** Found not to be an Eye, by this run's memory or the store: the fleet then watches for a flash on its port. */
  judged(port: DialPort): boolean
  /** A program held the port and let go, a flash: this run's verdict ends, so the next scan opens the board again. */
  forget(port: DialPort): void
  /** False, and nothing written, unless greeted on the open port. */
  send(message: EyeHostMessage): boolean
  stop(): Promise<void>
}

/** A hello must come this soon after the open, and once greeted no byte may be missing this long. */
const SILENCE_MS = 20_000
const PING_MS = 5_000
/** The wait after an open that threw, doubling to the most while opens of the attachment keep failing, as the fleet
 *  waits on a dropped dial (`DROP_BACKOFF_MS`, cableFleet.ts): an account Linux keeps off the port was tried and logged
 *  every 5 s forever. The fleet's null waits the least alone. */
const RETRY_MS = 5_000
const RETRY_MAX_MS = 60_000
/** One ESP_LOG line, its line end taken off: printable ASCII alone, so a device's bytes cannot shape the log's lines. */
const FW_LINE = /^[\x20-\x7e]{1,200}$/
const FW_LINE_END = /\r?\n$/
/** The Eye's lines the log takes in a minute: a firmware looping at 921600 baud sends about 440 a second, which would
 *  push every other line of the 10 MiB log every process shares out of it in about a minute. */
const FW_LINES_A_MINUTE = 60
const FW_MINUTE_MS = 60_000

/** Half an emoji in any string: JSON writes it as an escape the Eye's parser refuses whole, so it goes as `?`, as the
 *  dial's sender writes it (`dialJson`, cableSession.ts). A name cut at 64 characters can end in one. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

function eyeReads<T>(value: T): T {
  if (typeof value === 'string') return value.replace(LONE_SURROGATE, '?') as T
  if (Array.isArray(value)) return value.map(eyeReads) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, eyeReads(field)])) as T
  }
  return value
}

/** Whether a Json payload `readEyeMessage` refused is a hello naming the Eye. */
function namesEye(payload: Uint8Array): boolean {
  try {
    const value = JSON.parse(Buffer.from(payload).toString('utf8')) as { t?: unknown; product?: unknown } | null
    return typeof value === 'object' && value !== null && value.t === 'hello' && value.product === EYE_PRODUCT
  } catch {
    return false
  }
}

interface Open {
  port: DialPort
  cable: CablePort | null
  decoder: CableDecoder
  /** The greeted boot; undefined until the first eye hello of this open is welcomed. */
  boot: number | undefined
  openedAt: number
  lastByte: number
  watchdog: ReturnType<typeof setTimeout> | null
  pinger: ReturnType<typeof setInterval> | null
  ended: boolean
}

const samePort = (a: DialPort, b: DialPort) => a.path === b.path && a.session === b.session
const eyeId = (port: DialPort) => `eye:${port.serialNumber?.toUpperCase() ?? port.path}:${EYE_INTERFACE}`

export function createEyeLink(deps: EyeLinkDeps): EyeLink {
  let current: Open | null = null
  let opening: Promise<void> | null = null
  let lastOpen: OpenEyePort | null = null
  /** The attachment whose open last came to nothing, and when it is asked again: another is asked at once. */
  let retry: { port: DialPort; at: number } | null = null
  /** The last wait after an open that threw; 0 once an open succeeds or another attachment is tried. */
  let retryMs = 0
  /** The error kinds said since an open last succeeded or another attachment was tried: a failure that repeats is said
   *  once. */
  const openFailuresSaid = new Set<string>()
  let stopped = false
  let aloneSaid = false
  let fwMinuteAt = -Infinity
  let fwSaid = 0
  /** Lines not logged, bad or past the minute's budget, since the link began: said, with the total, as a minute with
   *  any rolls over. */
  let fwDropped = 0
  let fwDroppedTimer: ReturnType<typeof setTimeout> | null = null
  /** Ports that did not greet as an Eye this run and that the store does not hold (a bad hello, no store, a port with
   *  no attachment id, or a board that once greeted as an Eye), by path, each with the attachment it was judged on. */
  const notEye = new Map<string, string | undefined>()

  const judged = (port: DialPort) =>
    (notEye.has(port.path) && notEye.get(port.path) === port.session) || deps.verdicts?.isNotEye(port) === true

  function start(port: DialPort, open: OpenEyePort): void {
    const o: Open = {
      port, cable: null, decoder: new CableDecoder(), boot: undefined, openedAt: 0, lastByte: 0,
      watchdog: null, pinger: null, ended: false,
    }
    current = o
    const run = (async () => {
      let cable: CablePort | null = null
      let threw = false
      try {
        cable = await open(port, (chunk) => onData(o, chunk), () => onClosed(o))
      } catch (error) {
        threw = true
        const kind = errorKind(error)
        if (!openFailuresSaid.has(kind)) deps.log(`[eye] link · open failed (${kind})`)
        openFailuresSaid.add(kind)
      }
      if (o.ended) {
        await cable?.close('eye gone').catch(() => {})
        return
      }
      if (!cable) {
        // Null is the fleet's answer (stopped, USB not this account's, the port held): no failure of the open, and said
        // by the fleet once, so it is asked again in 5 s, as a flash or monitor that lets go gets the Eye back soon. No
        // timer: the next scan asks.
        current = null
        if (threw) retryMs = Math.min(retryMs * 2 || RETRY_MS, RETRY_MAX_MS)
        retry = { port, at: Date.now() + (threw ? retryMs : RETRY_MS) }
        return
      }
      retry = null
      retryMs = 0
      openFailuresSaid.clear()
      o.cable = cable
      o.openedAt = o.lastByte = Date.now()
      arm(o, o.openedAt + SILENCE_MS)
    })()
    opening = run
    void run.finally(() => { if (opening === run) opening = null })
  }

  /** One timer for both 20 s rules, moved on lazily rather than reset at every byte of a photo. */
  function arm(o: Open, at: number): void {
    o.watchdog = setTimeout(() => watch(o), Math.max(0, at - Date.now()))
  }

  function watch(o: Open): void {
    o.watchdog = null
    if (o.boot === undefined) {
      notAnEye(o)
      return
    }
    const due = o.lastByte + SILENCE_MS
    if (Date.now() < due) {
      arm(o, due)
      return
    }
    deps.log('[eye] link · silent 20 s')
    void drop(o)
    // An open reboots the Eye, so the reopened port greets with a new boot.
    if (lastOpen && !stopped) start(o.port, lastOpen)
  }

  /** A port that did not greet as an Eye; `bad hello` when its hello named the Eye but failed the checks: a firmware
   *  fault, not another device. */
  function notAnEye(o: Open, verdict: 'not an eye' | 'bad hello' = 'not an eye'): void {
    deps.log(`[eye] link · ${verdict}`)
    // Another device is kept across restarts; a bad hello is not: a fixed firmware greets on the next start. What the
    // store holds it alone judges, so the fleet's clear after a flash (workedOn) opens the board this run too.
    // What it does not store (a port with no attachment id, a board marked as an Eye or a dial) this run's memory
    // judges, until the port is unplugged.
    if (!(verdict === 'not an eye' && deps.verdicts?.markNotEye(o.port) === true)) notEye.set(o.port.path, o.port.session)
    void drop(o)
  }

  /** Detach `o` and close its port. Its own onClosed then finds it is no longer current and says nothing. */
  function drop(o: Open): Promise<void> {
    if (current === o) current = null
    if (o.ended) return Promise.resolve()
    o.ended = true
    if (o.watchdog) clearTimeout(o.watchdog)
    if (o.pinger) clearInterval(o.pinger)
    o.watchdog = o.pinger = null
    if (o.boot !== undefined) deps.up(undefined)
    return o.cable?.close('eye link closed').catch(() => {}) ?? Promise.resolve()
  }

  function onClosed(o: Open): void {
    if (current !== o) return
    deps.log('[eye] link · closed')
    void drop(o)
  }

  function onData(o: Open, chunk: Buffer): void {
    if (o.ended) return
    o.lastByte = Date.now()
    o.decoder.feed(chunk, (frame) => {
      if (o.ended) return
      if (frame.type === CableType.Json) {
        const message = readEyeMessage(frame.payload)
        if (message?.t === 'hello') hello(o, message)
        else if (message && message.t !== 'pong' && o.boot !== undefined) deps.heard(message)
        else if (!message && o.boot === undefined && o.cable && namesEye(frame.payload)) notAnEye(o, 'bad hello')
      } else if (frame.type === CableType.Log) {
        // Before the hello too, as the dial's: a boot's first lines say why it restarted.
        fwLine(Buffer.from(frame.payload).toString('utf8').replace(FW_LINE_END, ''))
      } else if (o.boot !== undefined) {
        if (frame.type === CableType.Img) deps.data('img', frame.payload)
        else if (frame.type === CableType.Pcm) deps.data('pcm', frame.payload)
      }
    })
  }

  function fwLine(line: string): void {
    const now = Date.now()
    if (now - fwMinuteAt >= FW_MINUTE_MS) {
      fwMinuteAt = now
      fwSaid = 0
    }
    if (FW_LINE.test(line) && fwSaid < FW_LINES_A_MINUTE) {
      fwSaid++
      return deps.log(`[eye] fw · ${line}`)
    }
    fwDropped++
    fwDroppedTimer ??= setTimeout(sayDropped, fwMinuteAt + FW_MINUTE_MS - now)
  }

  function sayDropped(): void {
    fwDroppedTimer = null
    deps.log(`[eye] fw · dropped ${fwDropped}`)
  }

  function hello(o: Open, message: Extract<EyeMessage, { t: 'hello' }>): void {
    // Before the open resolves there is nothing to answer on; the next hello comes in 2 s.
    if (!o.cable) return
    if (message.product !== EYE_PRODUCT) {
      notAnEye(o)
      return
    }
    if (message.boot === o.boot) return
    if (o.boot !== undefined) {
      deps.log('[eye] link · restarted')
      deps.up(undefined)
    }
    // Its first welcome: a silent reopen later (a boot loop, download mode, a stall) is not stored as another device.
    if (o.boot === undefined) deps.verdicts?.markEye(o.port)
    o.boot = message.boot
    write(o, { t: 'welcome', proto: 1 })
    o.pinger ??= setInterval(() => write(o, { t: 'ping' }), PING_MS)
    deps.up(eyeId(o.port))
  }

  function write(o: Open, message: EyeHostMessage): boolean {
    let frame: Uint8Array
    try {
      frame = encodeEyeMessage(eyeReads(message))
    } catch (error) {
      deps.log(`[eye] link · dropped a frame (${errorKind(error)})`)
      return false
    }
    o.cable!.write(frame).catch((error: unknown) => {
      if (current !== o) return
      deps.log(`[eye] link · write failed (${errorKind(error)})`)
      void drop(o)
    })
    return true
  }

  return {
    seen(ports, open) {
      if (stopped) return
      lastOpen = open
      // This run's verdict lasts while its port is listed: unplugged, it is forgotten. The stored one ends with the
      // attachment, or when the fleet sees it flashed (DialVerdicts).
      for (const path of [...notEye.keys()]) if (!ports.some((port) => port.path === path)) notEye.delete(path)
      const candidates = ports.filter((port) => !judged(port))
      if (current && !candidates.some((port) => samePort(port, current!.port))) void drop(current)
      const inUse = current?.port ?? candidates[0]
      if (candidates.some((port) => !samePort(port, inUse))) {
        if (!aloneSaid) deps.log('[eye] link · second eye left alone')
        aloneSaid = true
      } else {
        aloneSaid = false
      }
      const next = candidates[0]
      if (current || !next) return
      if (retry && !samePort(retry.port, next)) {
        // Plugged in again (its group fixed, say): the last attachment's backoff and words are not this one's.
        retry = null
        retryMs = 0
        openFailuresSaid.clear()
      }
      if (!retry || Date.now() >= retry.at) start(next, open)
    },
    judged,
    forget(port) {
      notEye.delete(port.path)
    },
    send(message) {
      const o = current
      if (!o || o.ended || o.boot === undefined || !o.cable) return false
      return write(o, message)
    },
    async stop() {
      stopped = true
      if (fwDroppedTimer) {
        clearTimeout(fwDroppedTimer)
        sayDropped()
      }
      if (current) await drop(current)
      await opening
    },
  }
}
