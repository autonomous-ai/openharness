/**
 * "No. The telescope.", right behind "Put the compass in the drawer.": which part of that order it takes the place of. The talk's model asked what about the telescope, or which agent that is, and nothing
 * went (2027-01-02). Code sends the order with that in it, once a small question has told the part; where it can't, their own words go with the order below them.
 */
import { plain, type Tongue } from './heard.js'
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { literal } from './literal.js'
import { isToldBy } from './thatOne.js'
import { chancesOf, type LookAccess } from './reason.js'

/** What ends one part of an order and begins the next. */
const BETWEEN = /^(?:in|into|on|onto|at|by|near|under|behind|beside|next|above|over|below|between|for|from|to|with|without|of|off|out|up|down|as|and|or|then|before|after|until|than|about|around|through|tomorrow|today|tonight|now|again|later|first|twice|once|instead|please|every|each|vào|trong|trên|dưới|ở|tại|cạnh|gần|sau|trước|cho|lên|xuống|ra|với|bằng|và|rồi|từ|đến|tới|thành|ngay|giùm|nhé|hôm|ngày)$/iu
/** What begins a thing: what stands before it in the same part is who gets it, or what is done. */
const BEGINS = /^(?:the|a|an|my|your|our|his|her|their|this|that|these|those|cái|con|chiếc|bản|quyển|cuốn|tấm|bức|cây|quả|trái|tờ|bộ|món|hộp|chai|bó|chậu)$/iu
/** One such word and the thing: of more nobody can tell where it ends ("the fence green"). */
const IS_ONE = /^(?:the|a|an|my|your|our|his|her|their|this|that|these|those) [\p{L}\p{N}'’-]+$/iu, IS_ONE_VI = /^(?:cái|con|chiếc|bản|quyển|cuốn|tấm|bức|cây|quả|trái|tờ|bộ|món|hộp|chai|bó|chậu)(?: [\p{L}\p{N}]+){1,2}$/iu
/** "Don't delete the photos.": with another in it, and "not the photos" behind it, it says two things. */
const FORBIDS = /(?:^|\s)(?:don['’]?t|do not|never|not|no|without|đừng|không|chớ)(?=\s)/iu
/** One has no more words than these. */
const MOST_WORDS = 4, MOST_PARTS = 5

/** The things and places in one order, each as it stands there: "the compass" and "the drawer". None of what is more than one sentence. */
export const partsOf = (order: string): string[] => {
  const words = order.trim().replace(/[.!…]+$/u, '').split(/\s+/)
  if (/[.!?…;]\s/u.test(order.trim()) || words.length < 2) return []
  const all: string[][] = [[]]
  for (const word of words.slice(1)) {
    if (BETWEEN.test(word.replace(/\p{P}+$/u, ''))) all.push([])
    else { all.at(-1)!.push(word.replace(/,$/u, '')); if (word.endsWith(',')) all.push([]) }
  }
  const parts = [...new Set(all.map((one) => one.slice(Math.max(0, one.findIndex((word) => BEGINS.test(word))))).filter((one) => one.length > 0 && one.length <= MOST_WORDS).map((one) => one.join(' ')))]
  return parts.length <= MOST_PARTS ? parts : []
}
/** [order] with [thing] in the place of [part]. Undefined where that part stands in it twice, or nobody can tell where it ends. */
const swapped = (order: string, part: string, thing: string, tongue: Tongue, isOne = (text: string): boolean => IS_ONE.test(text) || IS_ONE_VI.test(text)): string | undefined => {
  if (FORBIDS.test(order) || !isOne(part)) return undefined
  const [head, tail, ...more] = order.trim().replace(/[.!…]+$/u, '').split(new RegExp(`(?<![\\p{L}\\p{N}])${literal(part)}(?![\\p{L}\\p{N}])`, 'u'))
  return head === undefined || tail === undefined || more.length ? undefined : `${head}${tongue === 'en' && !/\s/u.test(thing) ? `the ${thing}` : thing}${tail}`
}
/** The same for an order that went, with what it is instead of. */
export const inPlaceOf = (order: string, part: string, thing: string, tongue: Tongue): string | undefined => {
  const its = swapped(order, part, thing, tongue)
  return its && `${its}, ${tongue === 'vi' ? 'không phải' : 'not'} ${part}.`
}
/** An order that waits for their yes, and behind it what it is instead of, where it puts right one that went. */
export const openParts = (order: string): { own: string; not: string } => { const [, own = order, not = ''] = /^([^]*?)((?:, (?:not|không phải) [^,]+?)?)[.!…]*$/iu.exec(order.trim()) ?? []; return { own, not } }
/** That one with [thing] in the place of [part]. Nobody has had it, so nothing is taken back in it, and they hear all of it before it goes: "the photo album" is one thing here. Undefined where nobody can tell how it reads then. */
export const askedWith = (order: string, part: string | undefined, thing: string, tongue: Tongue): string | undefined => {
  const { own, not } = openParts(order), its = part === undefined ? undefined : swapped(own, part, thing, tongue, (text) => BEGINS.test(text.split(' ')[0]!) && !isToldBy(text))
  return its && `${its}${not}.`
}
/** They named who should have it, and the model had nothing to say to that. */
export const whoIsSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `[curious] ${who.replace(/^\p{Ll}/u, (first) => first.toUpperCase())} là bên nào?` : `[curious] Which agent is ${who}?`
/** What goes where nobody could tell the part. The order that it is of stands below it. */
export const makeThat = (thing: string, tongue: Tongue): string => tongue === 'vi' ? `Đổi lại là ${thing}.` : `Make that ${thing}.`

export interface OtherPart { order: string; heard: string; parts: readonly string[] }
const PART_MS = 1_500, SURE = 0.8

/** Which of the parts, where it is sure of one. Null where it is sure that it is none of them, and undefined where nobody could say. */
export const otherPart = ({ order, heard, parts }: OtherPart, access: LookAccess, signal: AbortSignal): Promise<string | null | undefined> => {
  const words = ['0', ...parts.map((_, i) => `${i + 1}`)]
  return chancesOf({ system: prompt('other-part'), text: redact(`The order: "${order}"\nThen they said: "${heard}"\n${parts.map((one, i) => `${i + 1}: ${one}`).join('\n')}`), access, words, timeoutMs: PART_MS, signal })
    .then((each) => { const at = each.findIndex((one) => one >= SURE); return at > 0 ? parts[at - 1] : at === 0 ? null : undefined }, () => undefined)
}
/** Nothing but that which the order has already. */
export const isInIt = (order: string, thing: string): boolean => ` ${plain(order)} `.includes(` ${plain(thing).replace(/^(?:the|a|an) /u, '')} `)
