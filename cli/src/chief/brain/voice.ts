/**
 * What Chief says, clip by clip. A clip has a number, one step for whoever watches, and may come in pieces: it begins with its
 * first sentence while the rest is still being written. From their last word to its first sound it took 3 to 7 s when each
 * answer was waited for whole (the owner's first half hour, 2026-12-29).
 */
import { randomInt } from 'node:crypto'
import type { ChiefLine, Devices, Trace } from '../types.js'
import type { Feeling, Feelings } from './feeling.js'
import { asHeard } from './pronouns.js'
import { hiddenSaid, withoutAnswer, withYes, type Fronted } from './speech.js'

export interface Clip {
  readonly id: number
  readonly step: string
  /** All that was said in it so far. */
  text: string
  /** Nothing more of it is heard: cut off, not taken, or it ran dry. */
  isOver: boolean
  /** Its last piece is there. Until then the Pro waits for the rest of it, and takes no other. */
  isWhole: boolean
  /** Its first sound is with the Pro: before that nobody heard any of it. */
  hasSound?: true
  /** It tells something that nobody had asked for just then. */
  readonly isNews?: true
  /** The voice note it answers. */
  readonly answers?: string
  /** Its first words had their voice made before they were to be said. */
  isAhead?: true
  /** Resolves once it was heard to its end, or is over. */
  readonly ended: Promise<void>
}
export interface Piece {
  text: string
  /** The yes or no that may be heard in front of it, where no other Chief can take it for its own person's. */
  front?: Fronted
  /** The voice note this answers. */
  answers?: string
  from: string[]
  decision?: string
  code?: string[]
  /** The talk is over with it. After anything else they are listened to. */
  ends?: true
  /** The clip goes on after this. */
  more?: boolean
  /** They told Chief to be quiet until then: at every computer of theirs once this is said. */
  quiet?: string
  /** Said only where nobody speaks. */
  isNews?: true
}
export interface Voice {
  /** What Chief is saying now, or was about to. */
  under(): Clip | undefined
  /** Says a clip, or what comes next in [on]. `taken`: whether the Pro has it. */
  say(piece: Piece, on?: Clip): { clip: Clip; taken: Promise<boolean> }
  /** [text] may be said next, in [on] or as a clip: its sound is made meanwhile. Nobody hears of it, and nothing is written. Without [text] that sound is thrown away. */
  make(text?: string, on?: Clip, front?: Fronted): void
  /** Of a clip that is over: how many of its letters they may have heard, none where no sound of it was made, and Infinity where it came to its end. */
  line(line: Extract<ChiefLine, { said: unknown } | { speaks: unknown }>): { clip: Clip; heard: number } | undefined
}

/** As check.ts counts what is spoken. */
const LETTERS_A_SECOND = 15
const NOT_TAKEN = 'the Pro did not take it: it is away, quiet, speaking, or they had gone on'

export function openVoice({ devices, trace, feelings }: { devices: Devices; trace: Trace; feelings: Feelings }): Voice {
  // Anywhere: a Pro still holds the clips of a Chief that ended a moment ago, and refuses another by one of their numbers.
  let number = randomInt(2_000_000_000)
  /** Those that are not over: what code did for each, and whether all of it so far is with the Pro. */
  const going = new Map<number, { clip: Clip; at: number; code: string[]; answers?: string; taken: Promise<boolean>; end: () => void; soundsSince?: number; feeling?: Feeling; /** [clip]'s text as the voice gets it. */ felt: string }>()

  /** What its voice makes ahead, and when the devices know. */
  let ahead: { text?: string; isAsked: Promise<void> } | undefined
  const asSpoken = (text: string, on?: Clip, front?: Fronted): { words: string; felt: ReturnType<Feelings['aloud']> } => {
    const words = withYes(feelings.words(withoutAnswer(hiddenSaid(text))), front)
    return { words, felt: feelings.aloud(asHeard(words), on && going.get(on.id)?.feeling) }
  }

  return {
    make(text, on, front) {
      const its = text && asSpoken(text, on, front).felt.text
      ahead = { text: its, isAsked: devices.makes(its) }
    },
    under: () => [...going.values()].findLast(({ clip }) => !clip.isOver)?.clip,
    say({ text, front, answers, from, decision, code = [], ends, more, quiet, isNews }, on) {
      const lines = [...code, ...(ends ? ['the talk is over with it'] : [])]
      let one = on && going.get(on.id)
      if (on && !one) return { clip: on, taken: Promise.resolve(false) }
      const { words, felt } = asSpoken(text, on, front)
      if (!one) {
        number = (number % 2_147_483_647) + 1
        const step = trace({ kind: 'said', title: `Said: ${felt.text}`, in: felt.text, from, ...(decision && { decision }), ...(lines.length && { code: lines }) })
        let end = (): void => {}
        const ended = new Promise<void>((done) => { end = done })
        one = { clip: { id: number, step, text: words, isOver: false, isWhole: false, ...(isNews && { isNews }), ...(answers !== undefined && { answers }), ended }, at: Date.now(), code: lines, answers, taken: Promise.resolve(true), end, felt: felt.text }
        going.set(number, one)
      } else {
        one.clip.text = [one.clip.text, words].filter(Boolean).join(' ')
        one.felt = [one.felt, felt.text].filter(Boolean).join(' ')
        one.code.push(...lines)
        trace({ id: one.clip.step, title: `Said: ${one.felt}`, in: one.felt, ...(one.code.length && { code: one.code }) })
      }
      one.feeling = felt.feeling
      one.clip.isWhole = !more
      const { clip } = one, its = one
      const give = async (): Promise<boolean> => {
        // They are two requests: a clip that came first would have its voice made twice.
        if (ahead?.text && `${felt.text} `.startsWith(`${ahead.text} `)) {
          if (!on) clip.isAhead = true
          await ahead.isAsked
        }
        if (clip.isOver) return false
        const took = await devices.say({ id: clip.id, text: felt.text, ...(its.answers !== undefined && { answers: its.answers }), ...(decision && { about: decision }), ...(ends && { ends }), ...(more && { more }), ...(quiet !== undefined && { quiet }), ...(isNews && { news: true }) })
        if (took) return true
        clip.isOver = true
        its.end()
        going.delete(clip.id)
        trace({ id: clip.step, ...(on ? {} : { title: `Not said: ${words}` }), code: [...its.code, on ? 'what came after was not taken: the clip was over' : NOT_TAKEN] })
        return false
      }
      // In the order they come: each waits until the one before it is there.
      its.taken = on ? its.taken.then((ok) => ok && give()) : give()
      return { clip, taken: its.taken }
    },
    line(line) {
      const one = going.get('said' in line ? line.said.id : line.speaks.id)
      if (!one) return undefined
      if ('speaks' in line) {
        const { voice, began } = line.speaks
        one.soundsSince = Date.now()
        one.clip.hasSound = true
        return void trace({ id: one.clip.step, spent: [{ what: 'Its voice made', ms: voice }, { what: 'Sent to the Pro', ms: Math.max(0, began - voice) }] })
      }
      one.clip.isOver = true
      one.end()
      going.delete(one.clip.id)
      trace({ id: one.clip.step, ms: Date.now() - one.at, code: [...one.code, line.said.ok ? 'they heard it to its end' : 'it did not come to its end: they cut it off, or the voice failed'] })
      return { clip: one.clip, heard: line.said.ok ? Infinity : one.soundsSince === undefined ? 0 : (Date.now() - one.soundsSince) / 1_000 * LETTERS_A_SECOND }
    },
  }
}
