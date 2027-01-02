/**
 * They pause, and may be through or not: no length of silence tells which, and their words do. So the model is asked how likely it is (through.ts), and is asked again as the
 * silence grows, told how long it lasts: who looks for a word is left alone for as long as that takes, and nobody waits for ever. The devices keep the microphone open by what it
 * said last (cable/chiefPro.ts). Whatever else is begun at a pause (talk/early.ts) goes on beside it.
 */
import type { Decision, Devices } from '../types.js'
import { endsInCount, endsInThat, isHum, isNoise, plain } from './heard.js'
import { type HeardThere, isTheirs } from './line/whose.js'
import { withoutMachines } from './room.js'
import type { Overheard } from './toWhom.js'

/** What they have said until then, and what was before it in the talk. [silentMs]: for so long nobody has said more. */
export interface Paused { said: string; silentMs: number; talk: Pick<Overheard, 'past' | 'before'> & { /** What waits for their answer, where Chief has said something else since: "The other one." is all of it. */ open?: Pick<Decision, 'question' | 'options'> } }

/** How likely it is that they are through, and that they only tell something, with more to come. The rest is that they stopped in the middle. */
export interface Chances { through: number; telling: number; /** Asks how likely what they only tell is small talk, with nothing to come. */ small?: () => Promise<number> }

/** Whether what they had said at a pause stood whole, once that is read. */
export interface Stood { isWhole?: true }

export interface Pause {
  /** They paused in what `perhaps` [id] told, [silentMs] ago. The same words at another pause are the same silence still. */
  at(id: string, asked: Omit<Paused, 'silentMs'>, silentMs?: number): Stood
  /** In that pause [text] was heard, softer than they mostly are, or before they had begun ([isBefore]): whether it is theirs is told for [n]. */
  aside(aside: { id: string; n: number; text: string; isBefore?: true }): void
  /** They said more, or that was it: what is read of it is of no use any more. */
  over(): void
  /** They tapped to send: that was all of it, and nobody is asked any more. */
  sent(): void
  /** What they said last was more likely the half of something than all of it, as it read after up to five seconds: at the first look one whole sentence in ten
   *  reads as half, and after twelve seconds the model lets go of "Tell the cook to" too, which is half a sentence all the same. What only tells something is whole. */
  isHalf(said: string): boolean
}

/** As likely as not. Of 101 things said to a real Pro the 18 that stopped in the middle were all far under this, and the 83 whole ones far over it (through.ts). */
const EVEN = 0.5
/** The silences at which it is read, as long as it reads as half. Of 101 half sentences two were let go within three seconds, and six within eight. */
export const SILENCES = [500, 1_500, 3_000, 5_000, 8_000, 12_000] as const
const EARLY_MS = 5_000
/** So long whoever only tells something is waited for as in the middle, and then they are through: what they want comes behind it, or it was all. */
const TELLS_MS = 5_000
/** So long silent behind what surely only tells something, they will hardly go on: Chief thinks about it from then on, and the look at five seconds would say the same.
 *  At three seconds this held for 36 of 40 that only tell, and for none of 104 that stopped in the middle (2026-12-31). */
const TOLD = { ms: 3_000, sure: 0.95 }
/** Small talk is answered as a friend would: thought about from the look that is sure of it, and over after so long. It had waited for five seconds as well (2027-01-01). */
const SMALL = { ms: 2_500, sure: 0.9 }
/** "Mm." alone: nothing comes behind it, and they had waited 12 s (2027-01-01). "Hmm" and "um" are thinking. */
const MM = /^\W*m{2,}\s*[.!]?\s*$/iu
/** A pause is told so long after their last sound. */
const TOLD_MS = 450

export function openPause(read: (asked: Paused, signal: AbortSignal) => Promise<Chances | undefined>, devices: Pick<Devices, 'through' | 'aside'>, whose: (asked: HeardThere, signal: AbortSignal) => Promise<number | undefined> = async () => undefined, /** Softer than theirs it is never taken for theirs, whoever says so: it would send what cannot be taken back. */ isNever: (words: string) => boolean = () => false, /** What [id] told surely only tells something, and nothing came behind it. */ onlyTells: (id: string) => void = () => {}, /** Code knows that it is all of it, where it stands: the reader took "No. The muffin menu." for a half. */ isAll: (words: string, silentMs: number) => boolean = () => false): Pause {
  let now: { stood: Stood; said: string; before: string | undefined; id: string; stop: AbortController; since: number; next?: NodeJS.Timeout; /** They only tell something, as the last look read it. */ tells?: boolean; /** Whether it is small talk is asked once. */ isAsked?: true; /** Ends what is. */ small?: NodeJS.Timeout; /** What the longest silence read until now says. */ last?: { at: number; chance: number } } | undefined
  /** How their words read at the longest silence of up to five seconds. At half a second one whole sentence in ten reads as half, and from ten on the model lets go of
   *  everything, as its prompt says: what it read until then tells which it was. */
  let early: { said: string; at: number; chance: number } | undefined
  const over = (): void => {
    clearTimeout(now?.next)
    clearTimeout(now?.small)
    now?.stop.abort()
    now = undefined
  }
  const reads = (its: NonNullable<typeof now>, asked: Omit<Paused, 'silentMs'>, n: number): void => {
    const next = SILENCES[n + 1]
    if (next !== undefined) its.next = setTimeout(() => reads(its, asked, n + 1), Math.max(0, its.since + next - performance.now())).unref()
    read({ ...asked, silentMs: SILENCES[n]! }, its.stop.signal).then((is) => {
      // One that comes behind a later one says less than that.
      if (is === undefined || now !== its || n < (its.last?.at ?? 0)) return
      // The reader took "My boss has to say that." for a half: they waited 12 s, and were asked "… what?" (2027-01-01). So it did with a number put
      // right, "…, no, wait, two.", and the order never went.
      const least = endsInThat(its.said) || endsInCount(its.said) || MM.test(its.said) || isAll(its.said, SILENCES[n]!) ? EVEN : 0
      const whole = Math.max(least, is.through + is.telling), chance = SILENCES[n]! < TELLS_MS ? Math.max(least, is.through) : whole
      its.last = { at: n, chance }
      if (SILENCES[n]! <= EARLY_MS && chance >= EVEN) its.stood.isWhole = true
      if (SILENCES[n]! <= EARLY_MS && (early?.said !== its.said || n >= early.at)) early = { said: its.said, at: n, chance: whole }
      const isTold = chance < EVEN && SILENCES[n] === TOLD.ms && whole >= TOLD.sure, left = its.since + TELLS_MS - performance.now()
      if (chance >= EVEN || (isTold && left > 0)) clearTimeout(its.next)
      if (isTold && left > 0) its.next = setTimeout(() => { its.last = { at: n + 1, chance: whole }; void devices.through(its.id, whole) }, left).unref()
      void devices.through(its.id, chance)
      if (isTold) onlyTells(its.id)
      its.tells = chance < EVEN && is.telling >= TOLD.sure
      // With a question of Chief's open the answer may come behind it.
      const { open, before } = asked.talk
      if (!its.tells || its.isAsked || open || before?.text.includes('?') || performance.now() >= its.since + SMALL.ms) return
      its.isAsked = true
      is.small?.().then((small) => {
        if (now !== its || !its.tells || small < SMALL.sure) return
        its.small = setTimeout(() => {
          // A later look said that they stopped in the middle.
          if (!its.tells) return
          clearTimeout(its.next)
          its.last = { at: SILENCES.findIndex((ms) => ms === TOLD.ms), chance: whole }
          void devices.through(its.id, whole)
        }, its.since + SMALL.ms - performance.now()).unref()
        onlyTells(its.id)
      }, () => { /* it waits as all that only tells */ })
    }, () => { /* the next one comes at its time */ })
  }
  return {
    over,
    sent() { over(); early = undefined },
    at(id, asked, silentMs = TOLD_MS) {
      if (now?.said === asked.said) {
        now.id = id
        if (now.last) void devices.through(id, now.last.chance)
        return now.stood
      }
      over()
      early = undefined
      now = { stood: {}, said: asked.said, before: asked.talk.before?.text, id, stop: new AbortController(), since: performance.now() - silentMs }
      reads(now, asked, 0)
      return now.stood
    },
    aside({ id, n, text, isBefore }) {
      const its = now, words = withoutMachines(text.trim())
      if (!its) return
      // A lamp that answers, or a hum of somebody's.
      if (words && isBefore && (isHum(words) || isNoise(words))) return
      if (!words || isHum(words) || isNoise(words) || isNever(words)) return void devices.aside(id, n, false)
      whose({ heard: words, [isBefore ? 'ahead' : 'behind']: its.said, before: [], ...(its.before !== undefined && { last: its.before }) }, its.stop.signal).then((odds) => {
        if (odds !== undefined && now === its) void devices.aside(id, n, isTheirs(odds))
      }, () => { /* the devices know what to do where nobody tells */ })
    },
    isHalf: (said) => early !== undefined && early.chance < EVEN && plain(early.said) === plain(said),
  }
}
