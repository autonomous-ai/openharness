/**
 * What their words do to a question where they sound like its end: whether they state that it is gone, or take their answer back. The reader of their answers (reads.ts) takes who only
 * wonders for the first: "I thought it was at the top already." and "Ủa, đổi rồi mà nhỉ?" closed the question for good, and its agent was told that it is not needed. "Có rồi, khỏi
 * cần." it takes for the yes, and "Sure. Hmm, scrap that." for a no, or for the end of it (2026-12-31).
 *
 * It is asked for one word, and only where that may be: nobody waits for it else. Of made-up sentences, a hundred times each (testing/goneScore.ts): 0 that wonder closed the question and
 * 100 that state it did, 99 that take their answer back were heard as nothing, and 0 of 40 that change it for another were. 0.4 s in the middle.
 */
import { redact } from '../listen/redact.js'
import type { Decision } from '../types.js'
import { afterYes, isYes, plain } from './heard.js'
import { yesOrNoIn } from './other.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

export interface MaybeGone { d: Pick<Decision, 'question' | 'options' | 'spoken'>; heard: string }

const HERE = '(?:^| )', END = '(?= |$)'
/** What sounds as if it was not needed, or done. */
const UNNEEDED = new RegExp(`${HERE}(?:khỏi|(?:không|chẳng|chả|đâu)(?: có)? cần|không dùng|rồi|no need|(?:not|no longer|isn t|aren t) (?:needed|necessary|required)|(?:don t|do not|doesn t|no longer|nobody|no one) needs?|already)${END}`, 'u')
/** And as if they took back what they had said. */
const UNSAID = new RegExp(`${HERE}(?:never ?mind|forget|scrap|scratch|cancel|undo|ignore|take (?:that|it) back|wait|hold on|oops|sorry|(?:i|have) said|say(?:ing)? (?:nothing|anything)|not say|mà thôi|à thôi|thôi (?:khỏi|bỏ|đừng|quên)|khoan|coi như|chưa nói|không nói|lỡ|rút lại|bỏ (?:đi|qua|câu)|quên)${END}`, 'u')
/** Whether what was read out of these words may be the opposite of what they mean. */
export const soundsGone = (words: string): boolean => UNNEEDED.test(plain(words)) || UNSAID.test(plain(words))

/** To take something away: "forget it" and "never mind" are said of the question alone. */
const DROPS = new RegExp(`${HERE}(drop|remove|delete|skip|scrap|disable|take (?:\\S+ ){0,3}(?:out|off)|turn (?:\\S+ ){0,3}off|(?:leave|switch) (?:\\S+ ){0,3}(?:out|off)|get rid|bỏ|xoá|xóa|gỡ|tắt|dẹp)${END}`, 'gu')
const dropsIn = (words: string): string[] => [...plain(words).matchAll(DROPS)].map(([, verb]) => verb!.split(' ')[0]!)
/** That it is done or not needed, whatever stands before it: "Yes, they came already." */
const isStated = (words: string): boolean => UNNEEDED.test(plain(words))
const MANNERS = new Set(['it', 'that', 'this', 'please', 'now', 'then', 'nó', 'đi', 'luôn', 'nhé', 'nha', 'em', 'giúp', 'cái', 'đó'])
/** "Ừ, bỏ đi.", to "Mail: bỏ nó đi nhé?": a yes, and beside it only the question's own words. Nobody can doubt it, though a reader takes it for the end of the matter. */
export function repeatsDrop(words: string, question: string): boolean {
  const own = new Set(plain(question).split(' ')), rest = plain(afterYes(words)).split(' ')
  return isYes(yesOrNoIn(words) ?? '') && yesToDrop(words, question) === 'yes' && dropsIn(words).length > 0 && rest.every((word) => own.has(word) || MANNERS.has(word))
}
/**
 * Whether [words] that sound like the end of the question are its yes. "Ừ, bỏ đi.", to "Tôi bỏ nó đi nhé?", told the agent that it is not needed: the opposite of what they said (2026-12-31).
 * 'yes': they begin with one, or say the question's own word, to a question that asks to drop something. 'maybe': they are asked once. Undefined: they are no yes.
 */
export function yesToDrop(words: string, question: string): 'yes' | 'maybe' | undefined {
  if (isStated(words)) return undefined
  const own = dropsIn(question.split(/(?<=[.!?…])\s+/u).filter((one) => one.endsWith('?')).at(-1) ?? question), said = dropsIn(words), isHeaded = isYes(yesOrNoIn(words) ?? '')
  if (isHeaded) return own.length ? 'yes' : 'maybe'
  if (!own.length || !said.length || /^(?:no|nope|nah|not|don t|do not|never|không|đừng|khoan|chưa)(?= |$)/u.test(plain(words))) return undefined
  return said.some((verb) => own.includes(verb)) && !/^thôi(?= )/u.test(plain(words)) ? 'yes' : 'maybe'
}

/** How likely each is, from 0 to 1. */
export interface Ends { gone: number; back: number }

const GONE_MS = 2_500

/** Undefined: nobody could say. */
export async function endsOf({ d, heard }: MaybeGone, access: LookAccess, signal: AbortSignal): Promise<Ends | undefined> {
  const text = redact(`The question: "${d.spoken || d.question}"\nThe ways to answer it: ${d.options.join(' / ')}\nThey said: "${heard}"`)
  return await chancesOf({ system: prompt('gone'), text, access, words: ['gone', 'back', 'open'], timeoutMs: GONE_MS, signal }).then(([gone, back]) => ({ gone: gone!, back: back! }), () => undefined)
}
