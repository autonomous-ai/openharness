/**
 * What the order of an idea of Chief's own holds beside what the person heard. Their yes is to what was said aloud, and the order may say more: another
 * job, a command, a name, a number. No list of dangerous words is looked for, as any word may be one. What is there and was not heard is said back, and
 * goes with their next yes.
 */
import { COMMON, tongueOf } from './heard.js'
import type { Decision } from '../types.js'

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
/** Common words that say how far it goes. */
const FAR = set('all any anyone anybody every everyone everybody everything not no without tất cả mọi hết không')
const COUNTED = set('two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million half hai ba bốn năm sáu bảy tám chín mười trăm nghìn ngàn triệu')
/** They only say yes, to what was asked. */
const AGREES = set('yes yep yeah sure ok okay go ahead proceed continue approve approved proposed recommended option please now có ừ vâng được đồng ý duyệt làm luôn đi nhé tiếp tục ừa ờ ha nha nghen')
const isQuiet = (word: string): boolean => AGREES.has(word) || (COMMON.has(word) && !FAR.has(word))

/** A command, an address, a path: what is no word. */
const MARKED = /[`$|<>=*~\\/@#_{}[\]]|\p{L}\.\p{L}|\p{L}:\p{L}|--/u
const clean = (token: string): string => token.normalize('NFC').toLowerCase().replace(/^[^\p{L}\p{N}/$~@#*.-]+|[^\p{L}\p{N}/*$]+$/gu, '').replace(/^[.-](?=\p{L})/u, '')
interface Word { word: string; /** A number, a name or what no person says: it is the same in every language. */ isExact: boolean; isMark: boolean }
function wordsOf(text: string): Word[] {
  return text.split(/\s+/).flatMap((token, at, all): Word[] => {
    const word = clean(token)
    if (MARKED.test(token.replace(/^`|`$/g, '')) && (word.length > 1 || /[|<>$*/~]/.test(token))) return [{ word: word || token, isExact: true, isMark: true }]
    const isFirst = at === 0 || /[.!?:;"“(–—]$/u.test(all[at - 1]!), isName = !isFirst && /^\p{Lu}/u.test(token.replace(/^[^\p{L}\p{N}]+/u, ''))
    return (word.replace(/['’]/gu, ' ').match(/\p{N}+(?:[.,:]\p{N}+)*|[\p{L}\p{M}]+/gu) ?? []).map((one) => ({ word: one, isExact: isName || /\p{N}/u.test(one) || COUNTED.has(one), isMark: false }))
  })
}
/** "Opens", "opening" and "opened" are "open". "Public" is not "publish". */
const root = (word: string): string => (/^[a-z]{3,}$/.test(word) ? word.replace(/(?<=[a-z]{3})(?:ing|ed|es|s|e)$/, '').replace(/([b-df-hj-np-tv-z])\1$/, '$1') : word)
const left = (words: Word[], told: string): Word[] => {
  const heard = new Set(wordsOf(told).flatMap(({ word }) => [word, root(word)]))
  return words.filter(({ word, isMark }) => !heard.has(word) && !heard.has(root(word)) && (isMark || COUNTED.has(word) || !isQuiet(word)))
}

/** A job of its own: "one order, paid once" is none. */
const JOBS = /[.;:!?]\s+|,?\s+(?:and then|and|then|và|rồi)\s+/iu
const partsOf = (text: string): string[] => text.split(JOBS).map((one) => one.trim().replace(/[.;:!?,]+$/, '')).filter(Boolean)
const said = (parts: string[]): string => parts.join(', ').replace(/^\p{Ll}/u, (first) => first.toUpperCase())

/**
 * What [order] asks an agent for beside the job that they heard of, in its own words. It says more of how that is done than one sentence can, and its
 * agent reads what they heard and that no more was agreed (`ideaText`). But a number, a name, an address or a command, and a part that has less than
 * half of its words from what they heard, may be another job.
 */
export function unsaidOfIdea({ order = '', spoken }: Pick<Decision, 'order' | 'spoken'>, told: string): string | undefined {
  const isOther = tongueOf(order) !== tongueOf(spoken), parts = partsOf(order).filter((part, at) => {
    if (isOther) return left(wordsOf(part), told).some(({ isExact }) => isExact)
    const words = wordsOf(part).filter(({ word, isMark }) => isMark || !isQuiet(word)), more = left(words, told)
    return more.some(({ isExact }) => isExact) || (at === 0 ? words.length > 1 && more.length === words.length : more.length * 2 > words.length)
  })
  return parts.length ? said(parts) : undefined
}
