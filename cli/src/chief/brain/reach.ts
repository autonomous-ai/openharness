/**
 * Whether the model takes our key. Our server refused every call from one minute to the next (2026-12-29): the looks asked 246
 * times in a quarter of an hour, and a touch got no word and no sign. The first refusal, of whatever call, is known to all of
 * Chief: no look begins, Think waits, and nothing is asked for the person. It is tried in one word after 5, 10 and 20 s, then
 * every 30 s, and at each touch.
 */
import type { Log, Trace } from '../types.js'
import { holdLooks } from './reason.js'

const TRIES = [5_000, 10_000, 20_000, 30_000]

export interface Reach {
  isOut(): boolean
  /** What became of a call: it took our key, or refused it. */
  took(is: boolean): void
  /** Asks now, in one word. Whether it answers us. */
  tryNow(): Promise<boolean>
  close(): void
}

/** [probe]: one call of a word, whose end [took] is told by who makes it. [changed]: it went out, or is back. */
export function openReach({ probe, changed, log, trace, now = Date.now }: { probe: () => Promise<unknown>; changed: (isOut: boolean) => void; log: Log; trace: Trace; now?: () => number }): Reach {
  let since: number | undefined, tries = 0, timer: NodeJS.Timeout | undefined, release: (() => void) | undefined, step = '', isClosed = false
  let asking: Promise<boolean> | undefined

  const next = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => { void tryNow() }, TRIES[Math.min(tries++, TRIES.length - 1)])
    timer.unref()
  }
  const tryNow = (): Promise<boolean> => asking ??= probe().catch(() => { /* told by [took], or not reached: it stays as it is */ }).then(() => {
    asking = undefined
    if (since !== undefined && !isClosed) next()
    return since === undefined
  })
  return {
    isOut: () => since !== undefined,
    took(is) {
      if (isClosed || is === (since === undefined)) return
      if (is) {
        const ms = now() - since!
        log(`the model answers again, after ${Math.round(ms / 1000)} s`)
        trace({ id: step, title: 'The model server had refused us, and answers again', ms })
        since = undefined
        clearTimeout(timer)
        release?.()
      } else {
        since = now()
        tries = 0
        log('the model server refuses our key: nothing is asked of it until it answers')
        step = trace({ kind: 'fault', title: 'The model server refuses us', code: ['no look begins and Think waits', 'it is tried again after 5, 10 and 20 s, then every 30 s, and at each touch'] })
        release = holdLooks()
        next()
      }
      changed(!is)
    },
    tryNow,
    close() { isClosed = true; clearTimeout(timer); release?.() },
  }
}
