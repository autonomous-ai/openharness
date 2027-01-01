/**
 * Whether now is a moment at which they would take a word of Chief's: what it says by itself waits for one (opening.ts). Who types, uses the mouse or talks with somebody is let be, and
 * Chief speaks as they pause, have just sent a prompt off, or come back.
 *
 * One small model for each person, made on their own computers: seven numbers of the moment, each with a weight, give the chance that they take it up. It begins with the weights of FIRST, and what
 * became of each time that Chief spoke up moves them, so somebody who never answers is spoken to less and less, and who does is spoken to sooner. How high that chance has to be falls while something
 * waits, to nothing after two hours, so who works without a pause misses nothing for good. Nor does who sits where it is never silent: voices that go on while they work count for less and less. Each time it was brought for nothing that takes twice as long, so nobody is asked of one thing all day.
 */

/** What the keyboard and the mouse told (listen/desk.ts). `touched`: when either was last touched, the mouse moved too. `worked`: the last key, click, scroll or drag. `keys`, `mouse`: in how many seconds
 *  since the last line there were keys, and clicks, scrolls or drags. Which keys, and where, is never looked at. */
export interface Hands { touched: number; worked: number; keys: number; mouse: number }

/** The moment in numbers, each 0 to 1 but `refused`. Kept with each time Chief speaks up (Exchange.moment) in this order: a new one goes to the end. */
export const SIGNS = [
  /** How much they typed in the last minutes, the latest counting the most. */
  'keys',
  /** The same of clicks, scrolls and drags. */
  'mouse',
  /** How long the last thing they did is ago: 1 from half a minute on. Where the keyboard is not known it stays low, as they may well be typing. */
  'pause',
  /** People talk near the Pro, or did a moment ago: less so where that goes on while they work, as in an office that is never silent. */
  'voices',
  /** They sent an agent a prompt within a minute, and have begun nothing since. */
  'sent',
  /** They came back within a minute, or what kept Chief still is over. */
  'back',
  /** How often they wanted none since they took one up last, each counting half as much after every twenty minutes, and half as much as that where nobody answered. */
  'refused',
] as const
type Sign = typeof SIGNS[number]
export type Signs = Record<Sign, number>
export type Weights = Signs & { base: number }

/** What each weighs before anything is known of a person. */
export const FIRST: Weights = { base: -0.4, keys: -3.4, mouse: -1.6, pause: 3, voices: -5, sent: 1.7, back: 2.2, refused: -2.5 }

const MINUTE = 60_000
const BUSY_HALF_MS = 2 * MINUTE, PAUSE_MS = 30_000, VOICES_HALF_MS = 20_000, USUAL_HALF_MS = 20 * MINUTE, REFUSED_HALF_MS = 20 * MINUTE, JUST_MS = MINUTE, AWAY_MS = 3 * MINUTE
/** A prompt is known a moment after the key that sent it. */
const SENT_LATE_MS = 3_000
/** The chance that something new needs, and after how long it needs none any more: twice as long for each time that it was brought and not taken up, so that nobody is asked of one thing all day. */
const NEEDS = 0.65, MOST_MS = 120 * MINUTE
/** Without a voice for so long there is nobody else near. */
export const ALONE_MS = 5 * MINUTE
/** Not within this of the last key, click, scroll or drag, however long it has waited, nor within this of a prompt or a touch of a Pro. */
const STILL_MS = 5_000, DID_MS = 2_000
/** Where nobody can tell the keyboard and the mouse, as on Windows and Linux, a pause is no more than this. Something new waits two minutes for a sign of them then, and goes without one. */
const NOT_KNOWN = 0.31
/** So far ahead a moment is looked for, if they do nothing more: then it is looked at anew. */
const AHEAD_MS = MINUTE
/** So many of the last times it learns from, how firmly FIRST holds against them, and so many steps that takes. */
const TIMES = 60, HOLD = 2, STEPS = 400
/** Nobody answered: half a no. Nobody knows whether they heard it. */
const SILENCE = 0.5

const half = (ms: number, its: number): number => 2 ** (-Math.max(0, ms) / its)
export const chance = (signs: Signs, weights: Weights): number => 1 / (1 + Math.exp(-SIGNS.reduce((sum, sign) => sum + weights[sign] * signs[sign], weights.base)))
export const needs = (things: readonly Waiting[], at: number): number => Math.min(...things.map(({ since, tries }) => NEEDS * Math.max(0, 1 - Math.max(0, at - since) / (MOST_MS * 2 ** tries)) ** 2))

export interface Time { signs: Signs; took: boolean; /** How much it says: 1, or SILENCE. */ share: number }
/** The weights that fit best what became of each time, held near FIRST: a few times move them a little. */
export function fitted(times: readonly Time[]): Weights {
  const weights = { ...FIRST }, all = ['base', ...SIGNS] as const
  const step = 1 / (HOLD + times.reduce((sum, { signs, share }) => sum + share * (1 + SIGNS.reduce((of, sign) => of + signs[sign] ** 2, 0)), 0) / 4)
  for (let i = 0; i < STEPS; i++) {
    const wrong = times.map(({ signs, took, share }) => share * (chance(signs, weights) - Number(took)))
    for (const one of all) weights[one] -= step * (HOLD * (weights[one] - FIRST[one]) + times.reduce((sum, { signs }, n) => sum + wrong[n]! * (one === 'base' ? 1 : signs[one]), 0))
  }
  return weights
}

/** One thing that waits: since when, or since it was last brought, and how often it was brought without being taken up. */
export interface Waiting { since: number; tries: number }
export interface Next {
  /** When Chief may speak, if they do nothing more until then. */
  at: number
  /** What stands in the way until then, for whoever watches. */
  why: string
}
export interface Moment {
  hands(one: Hands): void
  /** Voices near the Pro began, or ended. */
  voices(talk: boolean): void
  /** People talk near the Pro now. */
  isVoices(): boolean
  /** As far as anything tells, nobody else is near and they are not at the keyboard: no voices for some minutes, and hands that are known to rest. */
  isAlone(): boolean
  /** They sent an agent a prompt. */
  sent(at: number): void
  /** They came back, or what kept Chief still is over: quiet, or a call. */
  back(): void
  /** A line of the talk says that Chief spoke up, and at what moment: `numbers`, where it has them. */
  spoke(at: number, numbers?: readonly number[]): void
  /** What came of it: they took it up, wanted none, or nobody answered. Undefined: nothing is learnt from it. */
  ended(how?: 'took' | 'no' | 'silence'): void
  /** The moment as it is, for that line. [didAt]: the last thing Chief saw them do. */
  numbers(didAt: number): number[]
  /** For [things] together: the most pressing of them decides. [at]: now, by the clock of whoever asks. */
  next(things: readonly Waiting[], didAt: number, at?: number): Next
  /** The moment in words, for whoever watches. */
  told(things: readonly Waiting[], didAt: number): string
}

const WHY: Partial<Record<Sign, string>> = {
  keys: 'they are typing: it waits for a break', mouse: 'they are at the mouse: it waits for a break', voices: 'people talk near the Pro: it waits until they are through',
  refused: 'they wanted none a while ago: it waits for a better break',
}

export function openMoment(now: () => number = Date.now): Moment {
  let busy = { at: 0, keys: 0, mouse: 0 }, touched = 0, worked = 0, sentAt = 0, backAt = 0, isVoices = false, voicesTo = 0
  /** In how much of their work people talked near it, the latest twenty minutes of it counting the most: those are none that they talk with. */
  let usual = 0
  let times: Time[] = [], refusals: Array<{ at: number; share: number }> = [], open: { at: number; signs?: Signs } | undefined, learnt: Weights | undefined
  /** The last thing at the keyboard or the mouse. The clock may have been set back since. */
  const lastWork = (): number => (worked <= now() ? worked : 0)
  const signsAt = (at: number, didAt: number): Signs => {
    const fades = half(at - busy.at, BUSY_HALF_MS)
    return {
      keys: busy.keys * fades, mouse: busy.mouse * fades,
      pause: Math.min(touched ? 1 : NOT_KNOWN, Math.max(0, at - Math.max(lastWork(), didAt)) / PAUSE_MS),
      voices: (isVoices ? 1 : voicesTo ? half(at - voicesTo, VOICES_HALF_MS) : 0) * (1 - usual),
      sent: Number(at - sentAt < JUST_MS && worked <= sentAt + SENT_LATE_MS),
      back: Number(at - backAt < JUST_MS),
      refused: refusals.reduce((sum, one) => sum + one.share * half(at - one.at, REFUSED_HALF_MS), 0),
    }
  }
  const weights = (): Weights => learnt ??= fitted(times)
  const moment: Moment = {
    hands(one) {
      const at = now(), fades = half(at - busy.at, BUSY_HALF_MS), second = 1 - half(1_000, BUSY_HALF_MS)
      if (touched && one.touched - touched >= AWAY_MS) backAt = one.touched
      touched = one.touched
      worked = one.worked
      usual += (Number(isVoices) - usual) * (1 - half((one.keys + one.mouse) * 1_000, USUAL_HALF_MS))
      busy = { at, keys: Math.min(1, busy.keys * fades + one.keys * second), mouse: Math.min(1, busy.mouse * fades + one.mouse * second) }
    },
    voices(talk) {
      if (isVoices && !talk) voicesTo = now()
      isVoices = talk
    },
    isVoices: () => isVoices,
    isAlone: () => !isVoices && now() - voicesTo >= ALONE_MS && touched > 0 && now() - lastWork() >= STILL_MS,
    sent(at) { sentAt = Math.max(sentAt, at) },
    back() { backAt = now() },
    spoke(at, numbers) {
      if (open) moment.ended('silence')
      open = { at, ...(numbers && { signs: Object.fromEntries(SIGNS.map((sign, i) => [sign, numbers[i] ?? 0])) as Signs }) }
    },
    ended(how) {
      if (!open) return
      if (how) {
        const took = how === 'took', share = how === 'silence' ? SILENCE : 1
        refusals = took ? [] : [...refusals, { at: open.at, share }].slice(-TIMES)
        if (open.signs) { times = [...times, { signs: open.signs, took, share }].slice(-TIMES); learnt = undefined }
      }
      open = undefined
    },
    numbers: (didAt) => { const its = signsAt(now(), didAt); return SIGNS.map((sign) => Math.round(its[sign] * 100) / 100) },
    next(things, didAt, from = now()) {
      const its = weights(), last = lastWork()
      const isOne = (at: number): boolean => at - last >= STILL_MS && at - didAt >= DID_MS && chance(signsAt(at, didAt), its) >= needs(things, at)
      let at = from
      while (at < from + AHEAD_MS && !isOne(at)) at += 1_000
      const signs = signsAt(from, didAt), worst = (Object.keys(WHY) as Sign[]).reduce((a, b) => (its[b] * signs[b] < its[a] * signs[a] ? b : a))
      return { at, why: its[worst] * signs[worst] < -0.3 ? WHY[worst]! : 'it waits for a break in what they do' }
    },
    told(things, didAt) {
      const at = now(), signs = signsAt(at, didAt)
      return `the moment: ${chance(signs, weights()).toFixed(2)}, and ${needs(things, at).toFixed(2)} were enough · ${SIGNS.filter((sign) => signs[sign] >= 0.05).map((sign) => `${sign} ${signs[sign].toFixed(2)}`).join(', ')}`
    },
  }
  return moment
}
