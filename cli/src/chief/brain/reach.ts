/**
 * Whether the model takes our key. Our server refused every call from one minute to the next (2026-12-29): the looks asked 246
 * times in a quarter of an hour, and a touch got no word and no sign. At the first refusal, of whatever call, one plain word is
 * asked. Where that is refused too all of Chief knows it: no look begins, Think waits, and nothing is asked for the person. It
 * is tried again after 5, 10 and 20 s, then every 30 s, and at each touch. Where the word is answered it was that one text: what
 * stands before a server may refuse what an agent wrote ("drop table"), and that call has failed as any other.
 * A day that is used up says until when, and is believed at once, with no plain word: that is so small that it may still be answered. It is not asked before that but at a touch, once a minute at most: the day may be made longer meanwhile.
 */
import type { Log, Trace } from '../types.js'
import { holdLooks, type Taken } from './reason.js'

const TRIES = [5_000, 10_000, 20_000, 30_000]
/** The clock is looked at so often: a timer does not count the time that this computer slept. */
const CLOCK_MS = 60_000
/** At a touch, where its day is used up. */
const TOUCH_MS = 60_000

export interface Reach {
  isOut(): boolean
  /** When it can answer again, where its day is used up. */
  until(): number | undefined
  /** What became of a call: it took our key, or refused it. [until]: its day is used up. */
  took(is: boolean, until?: number): void
  /** After a refusal: whether it is out, known once the plain word is answered or refused. */
  check(): Promise<boolean>
  /** Asks now, in one word. Whether it answers us. */
  tryNow(): Promise<boolean>
  close(): void
}

/** [probe]: one call of a plain word, with room for as much as a turn where a day [isUsedUp]. 'none': nobody knows, it was not reached. [changed]: it went out, or is back. */
export function openReach({ probe, changed, log, trace, now = Date.now }: { probe: (isUsedUp: boolean) => Promise<Taken>; changed: (isOut: boolean) => void; log: Log; trace: Trace; now?: () => number }): Reach {
  let since: number | undefined, until: number | undefined, tries = 0, timer: NodeJS.Timeout | undefined, release: (() => void) | undefined, step = '', isClosed = false
  let asking: Promise<boolean> | undefined

  let askedAt = -Infinity
  const isUsedUp = (): boolean => until !== undefined && now() < until
  const next = (): void => {
    clearTimeout(timer)
    timer = isUsedUp() ? setTimeout(() => { if (isUsedUp()) next(); else void tryNow() }, Math.min(until! - now(), CLOCK_MS)) : setTimeout(() => { void tryNow() }, TRIES[Math.min(tries++, TRIES.length - 1)])
    timer.unref()
  }
  const back = (): void => {
    const ms = now() - since!
    log(`the model answers again, after ${Math.round(ms / 1000)} s`)
    trace({ id: step, title: 'The model server had refused us, and answers again', ms })
    since = until = undefined
    clearTimeout(timer)
    release?.()
    changed(false)
  }
  const out = (): void => {
    since = now()
    tries = 0
    askedAt = since
    const at = until !== undefined && new Date(until).toISOString()
    log(at ? `the model's day is used up: nothing is asked of it until ${at}` : 'the model server refuses our key: nothing is asked of it until it answers')
    step = trace({ kind: 'fault', title: at ? 'The day of the model is used up' : 'The model server refuses us', code: ['no look begins and Think waits', at ? `it is not asked before ${at} but at a touch, once a minute at most` : 'it is tried again after 5, 10 and 20 s, then every 30 s, and at each touch'] })
    release = holdLooks()
    changed(true)
  }
  /** Its day is used up [till] then, or is so no more. Whoever says the hour is told of another. */
  const goesTill = (till: number | undefined): void => {
    const was = until
    until = till
    if (since === undefined) out()
    else if (till === undefined ? was !== undefined : was === undefined || Math.abs(till - was) > CLOCK_MS) changed(true)
  }
  const tryNow = (): Promise<boolean> => asking ?? (isUsedUp() && now() - askedAt < TOUCH_MS ? Promise.resolve(false) : asks())
  const asks = (): Promise<boolean> => (askedAt = now(), asking = probe(isUsedUp()).then((said) => {
    asking = undefined
    if (isClosed) return true
    if (typeof said === 'object') goesTill(said.until)
    else if (said === 'took') { if (since !== undefined) back() }
    // Refused, or not reached: an hour that is past is said no more.
    else if (said === 'refused' || (until !== undefined && !isUsedUp())) goesTill(undefined)
    if (since !== undefined) next()
    return since === undefined
  }))
  return {
    isOut: () => since !== undefined,
    until: () => since === undefined ? undefined : until,
    took(is, till) {
      if (isClosed) return
      if (till !== undefined) { goesTill(till); return next() }
      // A small one may be answered yet, or one that was asked before.
      if (is === (since === undefined) || (is && isUsedUp())) return
      if (is) back()
      else void tryNow()
    },
    async check() { await asking; return since !== undefined },
    tryNow,
    close() { isClosed = true; clearTimeout(timer); release?.() },
  }
}
