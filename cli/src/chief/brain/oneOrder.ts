/**
 * An order that was read back, and their "Yes, no videos." or "Yes. Garden stays.": the two read one behind the other spoke against each other ("publish the story with the videos, no videos?"),
 * and they called it off (2027-01-01). The model writes the one order that is left, and code lets it through only where it holds what both said, and nothing else. What goes is that very sentence.
 */
import { redact } from '../listen/redact.js'
import { content, plain, tongueOf } from './heard.js'
import { lastingOf } from './lasting.js'
import { prompt } from './prompts.js'
import { reason, twice, type LookAccess } from './reason.js'
import { limitOf, limitsNot, saysWhatStays } from './second.js'
import { asSaid } from './sound.js'

/** [order], as it was read back, and what they [said] to that. */
export interface TwoInOne { order: string; said: string }
/** They wait for it: behind that they are asked in one short question. */
const WRITE_MS = 2_000
const TOKENS = 80, MOST_LETTERS = 200
/** What says that a thing is left as it is, or left out. */
const LEAVES = /(?:^| )(?:without|except|not|no|keep|keeps|keeping|leave|leaving|spare|skip|stays?|remains?|minus|không|trừ|giữ|chừa|đừng|khỏi|để lại)(?= |$)/u
const LEAVING = new Set(['without', 'except', 'not', 'no', 'keep', 'leave', 'spare', 'skip', 'stay', 'stays', 'remain', 'minus', 'only', 'just', 'but', 'and', 'one', 'ones', 'all', 'both', 'không', 'trừ', 'giữ', 'chừa', 'đừng', 'khỏi', 'lại', 'để', 'chỉ', 'thôi', 'nhưng', 'cả', 'kèm', 'yes', 'ừ'].flatMap((word) => [word, ...content(word)]))
/** What a text is about. "May" is a month here, and no small word. */
const own = (text: string): string[] => content(text.replace(/\bMay\b/gu, 'maymonth')).filter((word) => !LEAVING.has(word))

const partsOf = (one: string): Array<{ isLeft: boolean; words: string[] }> => one.split(/[,;]|\s(?=(?:and|but|without|except|và|nhưng|trừ|không|minus)\s)/iu).map((part) => ({ isLeft: LEAVES.test(plain(part)), words: own(part) }))
const isOnlyLeft = (parts: ReturnType<typeof partsOf>, word: string): boolean => parts.every((part) => part.isLeft || !part.words.includes(word))

/** What they leave out stands in [order], and is to be done there: only then do the two speak against each other. */
export function isAgainst({ order, said }: TwoInOne): boolean {
  const out = own(limitOf(said) ?? ''), had = own(order), parts = partsOf(order)
  return out.length > 0 && (limitsNot(said) || saysWhatStays(said, order)) && out.every((word) => had.includes(word)) && !out.some((word) => isOnlyLeft(parts, word))
}

/** The sentence it wrote, where it is their order and no other. */
export function readOneOrder(text: string, { order, said }: TwoInOne): string | undefined {
  const one = asSaid(text.trim().replace(/^["“]+|["”]+$/gu, '').trim()), words = own(one), had = own(order), out = own(limitOf(said) ?? '')
  if (!one || one.length > MOST_LETTERS || /[?:\n]/u.test(one) || /[.!…]\s+\S/u.test(one) || redact(one) !== one) return undefined
  // Nothing that neither said, and nothing of the order lost: what they leave out is in it too, by name.
  if (!words.every((word) => had.includes(word)) || !had.every((word) => words.includes(word))) return undefined
  // Something is left to be done, and it is what was to be done.
  if (plain(one).split(' ')[0] !== plain(order).split(' ')[0] || lastingOf(one) !== lastingOf(order) || had.filter((word) => !out.includes(word)).length < 2) return undefined
  // What they leave out is named, and only as what is left. "The Garden draft stays": of the drafts another one goes, so what kind of thing it is may stand in both. In English that is its last word, in Vietnamese all but that.
  const parts = partsOf(one), kind = out.length < 2 ? [] : tongueOf(said) === 'vi' ? out.slice(0, -1) : out.slice(-1)
  return out.every((word) => words.includes(word) && (kind.includes(word) || isOnlyLeft(parts, word))) ? `${one.replace(/[.!…]+$/u, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase())}.` : undefined
}
/** Undefined: it wrote none that holds, or not in time. */
export async function writeOneOrder(asked: TwoInOne, access: LookAccess, signal: AbortSignal): Promise<string | undefined> {
  const text = redact(`The order: "${asked.order}"\nThey said: "${asked.said}"`)
  const wrote = await twice((timeoutMs, until) => reason({ system: prompt('one-order'), text, access, thinking: 0, maxTokens: TOKENS, timeoutMs, signal: until, theirs: true }), access, signal, WRITE_MS)
  return wrote && readOneOrder(wrote.text, asked)
}
