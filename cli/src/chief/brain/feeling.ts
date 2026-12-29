/**
 * How Chief says it. A feeling in brackets before the words ("[cheerful] Sent!") is played by the voice and not read. It is for
 * the voice alone: it is taken off where words are made, remembered by the sentence it stood before, and put back only as they
 * are spoken. So what is kept, checked, counted or sent to an agent never has one.
 */
import { plain } from './heard.js'
import { sentences } from './speech.js'

export const FEELINGS = ['cheerful', 'happy', 'playful', 'curious', 'calm', 'concerned', 'reassuring', 'sorry', 'excited'] as const
export type Feeling = typeof FEELINGS[number]
const isFeeling = (word: string): word is Feeling => (FEELINGS as readonly string[]).includes(word)

const LIGHT = new Set<Feeling>(['cheerful', 'happy', 'playful', 'excited'])
const BAD = /\b(?:fail(?:s|ed|ing|ure)?|stuck|blocked|broken?|crash(?:ed|es)?|lost|errors?|wrong|cannot|can['’]t|could not|couldn['’]t|did not (?:arrive|reach)|delay(?:ed)?|missing|stopped|at (?:its|the) limit|runs? out|bad news)\b|(?:^|[^\p{L}])(?:lỗi|hỏng|kẹt|mất|sai|trễ|thiếu|sắp hết|hết (?:hạn|token)|không (?:được|thể|tới|đến|gửi)|chưa gửi)(?=$|[^\p{L}])/iu
const NONE = /\b(?:no|nothing|none|never|without|nobody)\b|(?:^|[^\p{L}])(?:không có|chẳng có|chưa có)(?=$|[^\p{L}])/iu
const isBad = (sentence: string): boolean => BAD.test(sentence) && !NONE.test(sentence)

/** The feeling of a sentence that came with none. */
const ownFeeling = (sentence: string): Feeling => isBad(sentence) ? 'concerned' : sentence.endsWith('?') ? 'curious' : 'cheerful'
/** Bad news is never cheerful, whatever stood before it. */
const fit = (sentence: string, feeling: Feeling): Feeling => LIGHT.has(feeling) && isBad(sentence) ? 'concerned' : feeling

/** So many sentences are remembered: those of a turn or two. */
const KEPT = 60

export interface Feelings {
  /** The words of [text] alone. What it had in brackets is remembered, and one that is no feeling is gone. */
  words(text: string): string
  /** [text] as the voice gets it: with the feeling it begins in, and another where that turns. [now]: what it is said in so far. */
  aloud(text: string, now?: Feeling): { text: string; feeling?: Feeling }
}

export function openFeelings(): Feelings {
  const known = new Map<string, Feeling>()
  const remember = (sentence: string, feeling: Feeling): void => {
    known.delete(plain(sentence))
    known.set(plain(sentence), feeling)
    if (known.size > KEPT) known.delete(known.keys().next().value!)
  }
  return {
    words(text) {
      // "[cheerful] Site is live. [concerned] Docs is not.": every second part is what stood in brackets.
      const parts = text.split(/\[([^\][\n]{1,30})\]/)
      for (let at = 1; at < parts.length; at += 2) {
        const feeling = parts[at].trim().toLowerCase(), [first] = sentences(parts[at + 1])
        if (first && isFeeling(feeling)) remember(first, feeling)
      }
      return parts.filter((_, at) => at % 2 === 0).join(' ').replace(/\s+/g, ' ').trim()
    },
    aloud(text, now) {
      let feeling = now
      const all = sentences(text).map((sentence, at) => {
        const its = known.get(plain(sentence)) ?? (at === 0 && now === undefined ? ownFeeling(sentence) : isBad(sentence) ? 'concerned' : undefined)
        const next = its === undefined ? feeling : fit(sentence, its)
        // Each piece is a voice of its own: it is told again what it is said in.
        const isTold = next !== undefined && (at === 0 || next !== feeling)
        feeling = next
        return isTold ? `[${next}] ${sentence}` : sentence
      })
      return { text: all.join(' '), ...(feeling && { feeling }) }
    },
  }
}
