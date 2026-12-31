/**
 * What was read back to them with a limit of theirs, and the one they have now: "No, June." to "delete them, but only the ones from May?" takes the place of May. It had been
 * put behind it ("only the ones from May, only the ones from June"), or the whole was read back as if they had never said any of it (2027-01-01). It is always read back again.
 */
import { isNo, isQuestion, plain, saysWhen } from './heard.js'
import { narrows } from './narrows.js'

const L = '(?<![\\p{L}\\p{N}])', R = '(?![\\p{L}\\p{N}])'
const MONTH = new RegExp(`${L}(?:january|february|march|april|may|june|july|august|september|october|november|december|tháng (?:giêng|chạp|mười một|mười hai|\\p{L}+|\\d+))${R}`, 'giu')
const SUM = new RegExp(`${L}(?:\\d[\\d.,]*\\d|\\d|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|(?:a|one|two|three|four|five) hundred|ten|\\p{L}+ mươi)${R}`, 'giu')
const DAY = new RegExp(`${L}(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:ngày )?mai|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)${R}`, 'giu')
const OWNER = /(?<![\p{L}\p{N}])\p{L}+['’]s(?![\p{L}\p{N}])/giu
/** What comes before the thing itself: "No, I mean only the ones from". */
const LEAD = /^(?:(?:yes|yeah|no|nope|nah|sorry|actually|wait|well|but|and|i mean(?:t)?|make it|có|ừ|không|nhầm|à|nhưng|mà|ý (?:mình|tôi|em|anh|chị) là)(?![\p{L}\p{N}'’])[\s,.;–-]*)+/iu
const ONLY = /^(?:only|just|chỉ)(?= )/iu, FRAME = /^(?:(?:only|just|chỉ) )?(?:the ones? (?:from|of|in) |(?:from|in|on|of|của|vào) )?/iu
/** Beside what they had said, and not in its place: "Keep Dana's.", "Not the last one." */
const BESIDE = /^(?:keep|leave|skip|spare|not|except|without|don['’]?t|do not|also|giữ|chừa|trừ|đừng|không)(?= )/iu, MOST = /^(?:all|everything|tất cả|hết)(?= |$)/iu
const FRAMES = /^(?:only|just|the|a|ones?|from|of|in|on|with|without|not|except|keep|leave|skip|spare|don|t|do|s|all|but|out|chỉ|trừ|giữ|đừng|không|thôi)$/u
const SENTENCE = /^(?:i|i m|i d|we|we d|you|let s|it s|that s|the ones? \p{L}+ \p{L}+$|(?:the|those|these|\p{L}+ s) .*(?:stays?|be kept|remains?)$)(?= |$)/u
type Kind = 'when' | 'sum' | 'which'
const kindOf = (part: string): Kind => (saysWhen(part.replace(/^(?:but|nhưng) /iu, '').replace(ONLY, '').trim()) ? 'when' : part.match(SUM) && !/(?:^| )(?:first|last|of (?:them|those|these))(?= |$)/iu.test(part) ? 'sum' : 'which')
const oneOf = (text: string, of: RegExp): string | undefined => { const all = text.match(of) ?? []; return all.length === 1 ? all[0] : undefined }
/** [own] is nothing but one of these, and [part] has just one: that one is put there. */
function swapped(part: string, own: string): string | undefined {
  const bare = own.replace(FRAME, '').replace(/ (?:only|instead|then|please|thôi)$/iu, '')
  for (const kind of [MONTH, DAY, OWNER, SUM]) {
    const mine = oneOf(bare, kind), old = oneOf(part, kind)
    if (mine === undefined || old === undefined) continue
    // "60 dollars", for "50 dollars": the unit stands there already.
    const unit = bare.slice(bare.indexOf(mine) + mine.length).trim()
    if (bare !== mine && !(kind === SUM && bare.startsWith(mine) && !unit.includes(' '))) continue
    const at = part.indexOf(old), behind = part.slice(at + old.length)
    return `${part.slice(0, at)}${mine}${unit ? ` ${unit}${behind.replace(/^ \S+/u, '')}` : behind}`
  }
  return undefined
}
/**
 * The words as they are now. [was]: "Yes, but only the ones from May", or "Yes" where nothing limited it yet. [of]: what was asked. [isBack]: it stands before them as it was read
 * back. Undefined: they say nothing of how it is to be, or it is not clear.
 */
export function limitNow(was: string, heard: string, of: string, isBack = false): string | undefined {
  const all = heard.trim().replace(/[\s.!…,;]+$/u, ''), own = all.replace(LEAD, '').replace(/^(?:maybe |perhaps |(?:please )?(?:tell|ask) (?:it|them|him|her|\p{Lu}\p{L}+) (?:to )?)+(?=\S)/iu, '').replace(/^(?:Only|Just|The|Keep|Leave|Skip|Spare|Not|Except|Without|Don['’]?t|Do not|All|Everything|On|In|From|To|For|Tomorrow|Chỉ|Giữ|Chừa|Trừ|Đừng|Tất cả|Hết|Mấy|Những|Các|Riêng)(?!\p{L})/u, (one) => one.toLowerCase()), isVi = /^(?:có|ừ)(?!\p{L})/iu.test(was) || /(?:^| )(?:chỉ|nhưng)(?= )/iu.test(was)
  const old = was.replace(/[\s.!…]+$/u, ''), at = old.search(/[.!…]?, /u), head = at < 0 ? old : old.slice(0, at), rest = at < 0 ? '' : old.slice(at).replace(/^[.!…]?, /u, '')
  // "Mấy tấm mờ thôi." asks nothing: "mấy" is also how many.
  if (!own || (isQuestion(heard) && !/ thôi$/iu.test(own))) return undefined
  // "June.", by itself, is one only where a month stood.
  const parts = rest ? rest.replace(/^(?:but|nhưng) /iu, '').split(/, (?:but |nhưng )?/iu) : [], isOf = narrows(heard, of, isBack)
  if (!isOf && !(isBack && (parts.length ? parts : [head]).some((part) => swapped(part, own) !== undefined))) return undefined
  if (own.split(/\s+/u).length > 9) return undefined
  // "I only want the ones from May gone.": a sentence of its own is said as they said it, and nothing is put together with it.
  if (SENTENCE.test(plain(own))) return parts.length ? undefined : own
  const but = isVi ? 'nhưng' : 'but', put = (some: string[]): string => `${head}, ${/^(?:yes|có|ừ)$/iu.test(head) && !MOST.test(some[0]!) && !BESIDE.test(some[0]!) ? `${but} ` : ''}${some.join(', ')}`
  const kind = kindOf(own), limits = kind === 'when' || MOST.test(own) || BESIDE.test(own) || ONLY.test(own) || / (?:only|thôi)$/iu.test(own) ? own : `${isVi ? 'chỉ' : 'only'} ${own}`
  if (!parts.length) { const other = isBack && !/^(?:yes|có|ừ)$/iu.test(head) ? swapped(head, own) : undefined; return other ?? put([limits]) }
  if (parts.some((part) => plain(part) === plain(own))) return old
  // "No, with the video.", to "without the video": the two would say both.
  const its = plain(own).split(' ').filter((word) => !FRAMES.test(word)), had = new Set(plain(rest).split(' '))
  if (its.length > 0 && its.every((word) => had.has(word))) return undefined
  if (BESIDE.test(own)) return put([...parts, own])
  const same = parts.findIndex((part) => !BESIDE.test(part) && swapped(part, own) !== undefined), place = same < 0 ? parts.findIndex((part) => !BESIDE.test(part) && kindOf(part) === kind) : same
  if (place < 0) return put([...parts, limits])
  return put(parts.flatMap((part, n) => (n === place ? [swapped(part, own) ?? limits] : !BESIDE.test(part) && kindOf(part) === kind ? [] : [part])))
}
/** They only say no to it. */
export const isBareNo = (heard: string): boolean => isNo(heard) && plain(heard).split(' ').length < 4
