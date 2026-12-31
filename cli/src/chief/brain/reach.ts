/**
 * Whether the model takes our key. Our server refused every call from one minute to the next (2026-12-29): the looks asked 246
 * times in a quarter of an hour, and a touch got no word and no sign. At the first refusal, of whatever call, one plain word is
 * asked. Where that is refused too all of Chief knows it: no look begins, Think waits, and nothing is asked for the person. It
 * is tried again after 5, 10 and 20 s, then every 30 s, and at each touch. Where the word is answered it was that one text: what
 * stands before a server may refuse what an agent wrote ("drop table"), and that call has failed as any other.
 * A day that is used up says until when: it is not asked before that but at a touch, once a minute at most: the day may be made longer meanwhile.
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
  /** What became of a call: it took our key, or refused it. */
  took(is: boolean): void
  /** After a refusal: whether it is out, known once the plain word is answered or refused. */
  check(): Promise<boolean>
  /** Asks now, in one word. Whether it answers us. */
  tryNow(): Promise<boolean>
  close(): void
}

/** [probe]: one call of a plain word. 'none': nobody knows, it was not reached. [changed]: it went out, or is back. */
export function openReach({ probe, changed, log, trace, now = Date.now }: { probe: () => Promise<Taken>; changed: (isOut: boolean) => void; log: Log; trace: Trace; now?: () => number }): Reach {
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
    const at = until !== undefined && new Date(until).toISOString()
    log(at ? `the model's day is used up: nothing is asked of it until ${at}` : 'the model server refuses our key: nothing is asked of it until it answers')
    step = trace({ kind: 'fault', title: at ? 'The day of the model is used up' : 'The model server refuses us', code: ['no look begins and Think waits', at ? `it is not asked before ${at} but at a touch, once a minute at most` : 'it is tried again after 5, 10 and 20 s, then every 30 s, and at each touch'] })
    release = holdLooks()
    changed(true)
  }
  const tryNow = (): Promise<boolean> => asking ?? (isUsedUp() && now() - askedAt < TOUCH_MS ? Promise.resolve(false) : asks())
  const asks = (): Promise<boolean> => (askedAt = now(), asking = probe().then((said) => {
    asking = undefined
    if (isClosed) return true
    if (typeof said === 'object') { until = said.until; if (since === undefined) out() }
    else if (said === 'refused') { until = undefined; if (since === undefined) out() }
    else if (said === 'took' && since !== undefined) back()
    if (since !== undefined) next()
    return since === undefined
  }))
  return {
    isOut: () => since !== undefined,
    until: () => since === undefined ? undefined : until,
    took(is) {
      if (isClosed || is === (since === undefined)) return
      if (is) back()
      else void tryNow()
    },
    async check() { await asking; return since !== undefined },
    tryNow,
    close() { isClosed = true; clearTimeout(timer); release?.() },
  }
}
