/**
 * How soon a link to the backend that went silent is seen gone, and how long a dial may go unanswered (#6501). For the main
 * link (gateway/upstream.ts) and the lane to the account's other computers (device/deviceLink.ts).
 *
 * A network that drops leaves a socket open with nobody behind it: the main link's silence deadline (wsLiveness.ts) took
 * 60 to 80 s to say so, and the lane had none. Here an answer that is overdue is asked for once more, by one ping, and
 * the link is given up when that brings nothing either. Any frame counts as life, and nothing is sent while answers come.
 *
 * A link that is slow and well is kept:
 *   - one that answers slowly: its dial, and then each pong, says how long the next answer may take;
 *   - one with much on its way: bytes that still come in are life, and what just went out has the time it needs, down to an
 *     uplink of 32 KB a second;
 *   - one this process could not listen to, as it slept or was held.
 * One that was quick, has nothing on its way and then says nothing at all for that long is not told from a dead one. Nor is
 * a server that stalls: so that its links do not all dial it while it is at its weakest, the main link waits longer, and
 * each link gives up at a moment of its own.
 */
import type { Socket } from 'node:net'
import type { WebSocket } from 'ws'

/** How long an answer may take before it is asked for. A round trip is well under one second, a loaded server's under two. */
export const ANSWER_OVERDUE_MS = 3_000
/** The ping's own answer has the time the link's owner gives it, and up to this much more, at random. */
export const GIVEN_UP_WITHIN_MS = 6_000
/** On a link that answers slowly each wait is twice its slowest round trip of late, and no more than this. */
const MOST_OVERDUE_MS = 15_000
/** What marks the ping sent here among the owner's own. */
const AGAIN = 'again'
/** A timer of ours later than this says that this process slept or was held, and nothing of the far end. By `Date`, the one
 *  clock that counts a sleep on every platform. */
const LATE_MS = 1_000
/** And for this long after it nothing is judged: a computer that wakes is a few seconds without its network. */
export const AFTER_LATE_MS = 10_000
/** This long after a slow answer the next one is asked after as on a quick link again: the lane has pongs only for the pings
 *  sent here. */
const KNOWN_FOR_MS = 60_000
/** But that ping is waited for as the slowest answer says for this long: one that is slow now and then is kept. */
const SLOW_FOR_MS = 600_000
/** A ping leaves after what was sent before it: a slow uplink gets the time for that, at 32 KB a second. */
const SLOWEST_BYTES_PER_MS = 32
/** The largest frames, pages of history, are about 5.4 MB: an hour's work on a quick link is not still on its way. */
const MOST_SENDING_BYTES = 6_000_000
/** But no more: whatever goes out, a link that is well is heard within this, as the backend pings it every 15 or 25 s. */
const MOST_SENDING_MS = 30_000

export interface AnswerWatch {
  /** Something was sent that the far end answers: whatever comes next from it is the answer. */
  asked(): void
  /**
   * The owner's own timer came round, as it does every [everyMs], having sent a ping or after [quietMs] with nothing heard:
   * as `asked`, unless it came late.
   */
  ticked(everyMs: number, quietMs?: number): void
  /** Stop waiting. The socket itself is left alone. */
  stop(): void
}

/** Watch a socket from its dial on. The ping's own answer may take [pingOverdueMs]. `onSilent` is told right before a socket
 *  that answers nothing is terminated, with when it was last heard (a `Date.now()`). */
export function watchAnswers(ws: WebSocket, pingOverdueMs: number, onSilent: (lastHeardAt: number) => void): AnswerWatch {
  let socket: Pick<Socket, 'bytesRead' | 'bytesWritten'> = { bytesRead: 0, bytesWritten: 0 }
  const dialledAt = performance.now()
  let heardAt = dialledAt
  /** The same moment by `Date`, which counts a sleep. */
  let heardOn = Date.now()
  let waiting: NodeJS.Timeout | null = null
  /** When the owner's question and this watch's ping went out, until their pong: what says how slow the link is. */
  let askedAt: number | null = null
  let pingedAt = 0
  let overdueMs = ANSWER_OVERDUE_MS
  let tookAt = dialledAt
  let tickedAt = Date.now()
  let lateAt = -Infinity
  /** The most that may still be on its way out, and what it was worked out from. */
  let sending = { bytes: 0, at: dialledAt, sent: 0 }

  const stillSending = (): number => {
    const at = performance.now(), sent = socket.bytesWritten
    const left = Math.max(0, sending.bytes - (at - sending.at) * SLOWEST_BYTES_PER_MS)
    sending = { bytes: Math.min(MOST_SENDING_BYTES, left + sent - sending.sent), at, sent }
    return sending.bytes
  }
  const stop = (): void => {
    if (waiting) clearTimeout(waiting)
    waiting = null
  }
  const late = (): void => {
    lateAt = performance.now()
    askedAt = null
    stop()
  }
  const heard = (): void => {
    heardAt = performance.now()
    heardOn = Date.now()
    stop()
  }
  const took = (ms: number): void => {
    const overdue = Math.min(MOST_OVERDUE_MS, Math.max(ANSWER_OVERDUE_MS, 2 * ms))
    if (overdue < overdueMs && performance.now() - tookAt < SLOW_FOR_MS) return
    overdueMs = overdue
    tookAt = performance.now()
  }
  // A pong is timed, and nothing else: any other frame may have been on its way before the question.
  const ponged = (data: Buffer): void => {
    if (data.toString() === AGAIN) took(performance.now() - pingedAt)
    else if (askedAt !== null) {
      took(performance.now() - askedAt)
      askedAt = null
    }
    heard()
  }
  const wait = (ms: number, pinged: boolean): void => {
    const due = Date.now() + ms
    const read = socket.bytesRead
    const timer = setTimeout(() => {
      const isLate = Date.now() - due > LATE_MS
      // An answer already here is read before this is judged: a held process runs its timers first.
      setImmediate(() => {
        if (waiting !== timer) return
        if (isLate) { late(); return }
        // A long frame on its way in: nothing is heard until it is whole, and a pong waits behind it.
        if (socket.bytesRead > read) { wait(overdueMs, false); return }
        if (pinged) {
          stop()
          onSilent(heardOn)
          ws.terminate()
          return
        }
        pingedAt = performance.now()
        ws.ping(AGAIN)
        const sendingMs = Math.min(MOST_SENDING_MS, stillSending() / SLOWEST_BYTES_PER_MS)
        wait(Math.max(pingOverdueMs, overdueMs) + Math.random() * GIVEN_UP_WITHIN_MS + sendingMs, true)
      })
    }, ms)
    timer.unref()
    waiting = timer
  }

  ws.once('upgrade', (response) => { socket = response.socket })
  ws.on('message', heard)
  ws.on('ping', heard)
  ws.on('pong', ponged)
  ws.once('open', () => {
    heardAt = performance.now()
    heardOn = tickedAt = Date.now()
    // A dial is three or four round trips.
    took((heardAt - dialledAt) / 2)
  })
  ws.once('close', stop)
  const asked = (): void => {
    if (waiting || ws.readyState !== ws.OPEN || performance.now() - lateAt < AFTER_LATE_MS) return
    askedAt = performance.now()
    wait(askedAt - tookAt < KNOWN_FOR_MS ? overdueMs : ANSWER_OVERDUE_MS, false)
  }
  return {
    asked,
    ticked: (everyMs, quietMs = 0) => {
      stillSending()
      if (Date.now() - tickedAt > everyMs + LATE_MS) late()
      tickedAt = Date.now()
      if (performance.now() - heardAt >= quietMs) asked()
    },
    stop,
  }
}

const DIAL_MS = 15_000
/** The slowest dial that worked in two days of three computers' logs took under 3.5 s. */
const QUICK_DIAL_MS = 5_000

/**
 * How long each dial may go without a word. A network just back often leaves the first dial hanging while the next one gets
 * through, so the first after a link that held is short. Later ones have the full time: a slow server is not dialled harder.
 */
export class DialTime {
  private quick = false
  /** A link that had held was lost. */
  lost(): void { this.quick = true }
  next(): number {
    const ms = this.quick ? QUICK_DIAL_MS : DIAL_MS
    this.quick = false
    return ms
  }
}
