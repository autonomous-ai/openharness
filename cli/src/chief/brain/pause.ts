/**
 * They pause, and may be through or not: no length of silence tells which, and their words do. So the model is asked how likely it is (through.ts), and the
 * devices keep the microphone open for as long as that (cable/chiefPro.ts). Whatever else is begun at a pause (talk/early.ts) goes on beside it.
 */
import type { Devices } from '../types.js'
import { plain } from './heard.js'
import type { Overheard } from './toWhom.js'

/** What they have said until then, and what was before it in the talk. [isOnLine]: they say it to one of their agents, on its line of LIVE, and not to Chief. */
export interface Paused { said: string; talk: Pick<Overheard, 'past' | 'before'>; isOnLine?: true }

export interface Pause {
  /** They paused in what `perhaps` [id] told. The same words are read once. */
  at(id: string, asked: Paused): void
  /** They said more, or that was it: what is read of it is of no use any more. */
  over(): void
  /** What they said last was more likely the half of something than all of it, as far as it was read. */
  isHalf(said: string): boolean
}

/** As likely as not. Of 101 things said to a real Pro the 18 that stopped in the middle were all far under this, and the 83 whole ones far over it (through.ts). */
const EVEN = 0.5

export function openPause(read: (asked: Paused, signal: AbortSignal) => Promise<number | undefined>, devices: Pick<Devices, 'through'>): Pause {
  let now: { said: string; stop: AbortController; chance: Promise<number | undefined> } | undefined, last: { said: string; chance: number } | undefined
  const over = (): void => {
    now?.stop.abort()
    now = undefined
  }
  return {
    over,
    at(id, asked) {
      if (now?.said !== asked.said) {
        over()
        const stop = new AbortController()
        now = { said: asked.said, stop, chance: read(asked, stop.signal).catch(() => undefined) }
      }
      const { chance, stop } = now!
      void chance.then((is) => {
        if (is === undefined || stop.signal.aborted) return
        last = { said: asked.said, chance: is }
        void devices.through(id, is)
      })
    },
    isHalf: (said) => last !== undefined && last.chance < EVEN && plain(last.said) === plain(said),
  }
}
