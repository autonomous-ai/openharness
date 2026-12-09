/**
 * Files sent with an Agent Message (`harness send --file`, docs/plans/2026-12-09-send-file-design.md): the byte budget
 * per sender and tab, the pacer that keeps chunks within their share of a link, the reasons a sender reads, and the
 * log lines that are the feature's only measures (no name, path, content or id in any of them).
 */
import { MessageError } from './model.js'

/** Chunks in flight at once, per own-account machine and per shared tab: the spec's window of 4 (call 3). */
export const FILE_IN_FLIGHT = 4
/**
 * File frames this computer gives each shared tab's relay in any `FILE_FRAME_WINDOW_MS`, its chunks and its answers to
 * other accounts' chunks from one count (service.ts `tabFrames`): half of what the gateway lets through on the tab's one
 * relay socket (gateway/tabRelay.ts `TAB_RELAY_FRAMES`, 20, in `TAB_RELAY_WINDOW_MS`, 1,100 ms), so deliveries,
 * statuses and `who` keep the other half (calls 6 and 12).
 */
export const FILE_FRAMES = 10
export const FILE_FRAME_WINDOW_MS = 1_100

/** What a sender reads when a machine could not take its file: this computer's words, never the other machine's. */
export const FILE_REASONS = {
  FILE_CORRUPT: 'the file arrived damaged twice',
  RECEIVED_FULL: 'its computer holds 500 MB of received files still waiting to be read',
  DISK_FULL: 'its computer\'s disk is full',
  FILE_BUDGET: 'its computer took 100 MB of files from this harness in 10 minutes',
  FILE_EXPIRED: 'its computer was away for 7 days: the file was not delivered',
  FILE_LOST: 'the file is no longer on this computer',
} as const
export const unsupportedReason = (machine: string): string => `its computer's Harness cannot take files: update Harness on ${machine}`

/**
 * Bytes taken per key within a sliding window (the file budget, call 7), as `RateCounter` counts messages. A take is
 * kept only while it is in the window, and every key is looked at on each call, so a sender gone quiet costs nothing
 * however long the daemon runs. Each budget is asked with one window, `LIMITS.window`.
 */
export class ByteBudget {
  private readonly taken = new Map<string, Array<{ at: number; bytes: number }>>()

  /** Null when `bytes` more fit within the last `windowMs`; else the earliest time they will (never, for more than
   *  the limit). */
  freeAt(key: string, bytes: number, limit: number, windowMs: number, now: number): number | null {
    this.forget(windowMs, now)
    // Oldest first, as made: forget keeps every take at or before now, so one made later is never earlier.
    const takes = this.taken.get(key) ?? []
    let used = takes.reduce((sum, t) => sum + t.bytes, 0)
    if (used + bytes <= limit) return null
    for (const t of takes) {
      used -= t.bytes
      if (used + bytes <= limit) return t.at + windowMs
    }
    return Infinity
  }

  /** Takes `bytes` when they fit; a refusal takes nothing, and nor does a 0-byte file. */
  take(key: string, bytes: number, limit: number, windowMs: number, now: number): boolean {
    if (this.freeAt(key, bytes, limit, windowMs, now) !== null) return false
    if (bytes > 0) this.taken.set(key, [...(this.taken.get(key) ?? []), { at: now, bytes }])
    return true
  }

  /** Drops the takes past the window. A take from the clock's future (it was set back) counts as made now: kept as it
   *  was, it would hold the budget for as long as the clock jumped, and a person read "in N min" with N that jump. */
  private forget(windowMs: number, now: number): void {
    for (const [key, takes] of this.taken) {
      const kept = takes.map((t) => (t.at > now ? { at: now, bytes: t.bytes } : t)).filter((t) => now - t.at < windowMs)
      if (kept.length) this.taken.set(key, kept)
      else this.taken.delete(key)
    }
  }
}

/** The pacer's time, passed in so that tests move it themselves. */
export interface PacerClock { now(): number; sleep(ms: number): Promise<void> }

/** Per key: at most `inFlight` turns held at once, and, on a shared tab, at most `frames` begun in any `windowMs`. */
export type PacerLimits = { inFlight: number; frames?: undefined; windowMs?: undefined }
  | { inFlight: number; frames: number; windowMs: number }

interface Waiter { give(end: () => void): void; letGo?(): void }
interface Lane { held: number; waiting: Waiter[]; begun: number[]; sleeping: boolean }

const cancelled = (): MessageError => new MessageError('CANCELLED', 'Cancelled.')

/**
 * Turns for a file's requests, per key (a machine, or a shared tab): given in the order asked, each ended by the
 * function it gives. A turn is a frame sent and waiting for its answer, so the in-flight bound is the chunk window, and
 * the frame bound keeps files to their half of a shared tab's relay socket, which closes on its 21st frame in a second.
 */
export class FilePacer {
  private readonly lanes = new Map<string, Lane>()
  private readonly inFlight: number
  private readonly rate: { frames: number; windowMs: number } | null

  constructor(limits: PacerLimits, private readonly clock: PacerClock) {
    this.inFlight = limits.inFlight
    this.rate = limits.frames === undefined ? null : { frames: limits.frames, windowMs: limits.windowMs }
  }

  /** The next turn for `key`; rejects `CANCELLED` once `signal` aborts before it is given. */
  turn(key: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(cancelled())
    const lane: Lane = this.lanes.get(key) ?? { held: 0, waiting: [], begun: [], sleeping: false }
    this.lanes.set(key, lane)
    return new Promise((give, refuse) => {
      const waiter: Waiter = { give }
      if (signal) {
        const abort = (): void => {
          lane.waiting.splice(lane.waiting.indexOf(waiter), 1)
          refuse(cancelled())
          this.pump(key, lane)
        }
        signal.addEventListener('abort', abort, { once: true })
        // The service's one stop signal goes with every push: a turn given lets go of it.
        waiter.letGo = () => signal.removeEventListener('abort', abort)
      }
      lane.waiting.push(waiter)
      this.pump(key, lane)
    })
  }

  /** The turns `key` holds and has waiting now. */
  load(key: string): { held: number; waiting: number } {
    const lane = this.lanes.get(key)
    return { held: lane?.held ?? 0, waiting: lane?.waiting.length ?? 0 }
  }

  private pump(key: string, lane: Lane): void {
    if (lane.sleeping) return
    for (;;) {
      const now = this.clock.now()
      // Frames begun in the clock's future (it was set back) count as begun now: kept as they were, they would never
      // leave the window, and the tab's files would sleep for as long as the clock jumped. Now keeps the cap safe.
      if (this.rate && lane.begun.length && lane.begun[lane.begun.length - 1] > now) lane.begun = lane.begun.map((t) => Math.min(t, now))
      if (this.rate) while (lane.begun.length && now - lane.begun[0] >= this.rate.windowMs) lane.begun.shift()
      if (!lane.waiting.length || lane.held >= this.inFlight) break
      if (this.rate) {
        if (lane.begun.length >= this.rate.frames) {
          lane.sleeping = true
          void this.clock.sleep(lane.begun[0] + this.rate.windowMs - now).then(() => {
            lane.sleeping = false
            this.pump(key, lane)
          })
          return
        }
        lane.begun.push(now)
      }
      const waiter = lane.waiting.shift()!
      waiter.letGo?.()
      lane.held++
      let ended = false
      waiter.give(() => {
        if (ended) return
        ended = true
        lane.held--
        this.pump(key, lane)
      })
    }
    // An idle key is forgotten once its begun frames have left the window; until its next turn it keeps at most those.
    if (!lane.held && !lane.waiting.length && !lane.begun.length) this.lanes.delete(key)
  }
}

/** The feature's log lines (its measures, call 15): counts, bytes, seconds and failure codes, nothing else. */
export type FileLogEvent =
  | { kind: 'spooled'; bytes: number; machines: number }
  | { kind: 'handed over'; bytes: number; way: 'relay' | 'tab'; chunks: number; resent: number; ms: number; code: string | null }
  | { kind: 'received'; bytes: number; way: 'relay' | 'tab'; ms: number; code: string | null }
  | { kind: 'refused'; code: string }
  | { kind: 'swept'; where: 'received' | 'spool'; rule: 'age' | 'part' | 'room' | 'done'; files: number; bytes: number }

/** `ok`, or the failure's code: only one that looks like a code, since a code another machine answered (a modified
 *  daemon of another account's) could carry a name or an id into this computer's log. */
const outcome = (code: string | null): string => (code === null ? 'ok' : /^[A-Z][A-Z_]{0,31}$/.test(code) ? code : 'ERROR')
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
const TAG = '[agent-files]'

export function fileLog(event: FileLogEvent): string {
  switch (event.kind) {
    case 'spooled': return `${TAG} spooled · ${event.bytes} bytes · ${event.machines} machines`
    case 'handed over': return `${TAG} handed over · ${event.bytes} bytes · ${event.way} · ${event.chunks} chunks · `
      + `${event.resent} resent · ${seconds(event.ms)} · ${outcome(event.code)}`
    case 'received': return `${TAG} received · ${event.bytes} bytes · ${event.way} · ${seconds(event.ms)} · ${outcome(event.code)}`
    case 'refused': return `${TAG} refused · ${outcome(event.code)}`
    case 'swept': return `${TAG} swept · ${event.where} · ${event.rule} · ${event.files} files · ${event.bytes} bytes`
  }
}
