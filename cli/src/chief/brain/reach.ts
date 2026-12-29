/**
 * Whether the model takes our key. Our server refused every call from one minute to the next (2026-12-29): the looks asked 246
 * times in a quarter of an hour, and a touch got no word and no sign. At the first refusal, of whatever call, one plain word is
 * asked. Where that is refused too all of Chief knows it: no look begins, Think waits, and nothing is asked for the person. It
 * is tried again after 5, 10 and 20 s, then every 30 s, and at each touch. Where the word is answered it was that one text: what
 * stands before a server may refuse what an agent wrote ("drop table"), and that call has failed as any other.
 */
import type { Log, Trace } from '../types.js'
import { holdLooks } from './reason.js'

const TRIES = [5_000, 10_000, 20_000, 30_000]

export interface Reach {
  isOut(): boolean
  /** What became of a call: it took our key, or refused it. */
  took(is: boolean): void
  /** After a refusal: whether it is out, known once the plain word is answered or refused. */
  check(): Promise<boolean>
  /** Asks now, in one word. Whether it answers us. */
  tryNow(): Promise<boolean>
  close(): void
}

/** [probe]: one call of a plain word. 'none': nobody knows, it was not reached. [changed]: it went out, or is back. */
export function openReach({ probe, changed, log, trace, now = Date.now }: { probe: () => Promise<'took' | 'refused' | 'none'>; changed: (isOut: boolean) => void; log: Log; trace: Trace; now?: () => number }): Reach {
  let since: number | undefined, tries = 0, timer: NodeJS.Timeout | undefined, release: (() => void) | undefined, step = '', isClosed = false
  let asking: Promise<boolean> | undefined

  const next = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => { void tryNow() }, TRIES[Math.min(tries++, TRIES.length - 1)])
    timer.unref()
  }
  const back = (): void => {
    const ms = now() - since!
    log(`the model answers again, after ${Math.round(ms / 1000)} s`)
    trace({ id: step, title: 'The model server had refused us, and answers again', ms })
    since = undefined
    clearTimeout(timer)
    release?.()
    changed(false)
  }
  const out = (): void => {
    since = now()
    tries = 0
    log('the model server refuses our key: nothing is asked of it until it answers')
    step = trace({ kind: 'fault', title: 'The model server refuses us', code: ['no look begins and Think waits', 'it is tried again after 5, 10 and 20 s, then every 30 s, and at each touch'] })
    release = holdLooks()
    changed(true)
  }
  const tryNow = (): Promise<boolean> => asking ??= probe().then((said) => {
    asking = undefined
    if (isClosed) return true
    if (said === 'refused' && since === undefined) out()
    else if (said === 'took' && since !== undefined) back()
    if (since !== undefined) next()
    return since === undefined
  })
  return {
    isOut: () => since !== undefined,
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
