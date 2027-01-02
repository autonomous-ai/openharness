/** An order of its own, said while another one waits for their yes: "Tell Garden twenty menus, not twelve.", to "Shall I tell Garden: wash nine towels?". It names whom it is for and speaks of
 *  something else, so it answers nothing: read as an answer in their own words, the towels went (2027-01-02). */
import type { ChiefAgent } from '../types.js'
import { namedIn, onlyOf, TELLING, wasTold } from './eachOwn.js'
import { content, isYesOrNo, plain, tongueOf } from './heard.js'
import { literalName } from './literal.js'
import { limitOf, REMOVES, saysWhatStays } from './second.js'
import { sentences, startsDoing } from './speech.js'

const ASKS_FOR_IT = /^(?:(?:can|could|would|will) you (?:please )?|please )/iu
const LEADS = /^(?:(?:oh|and|also|hey|so|now|then|chief|à|ờ|và)[\s,]+)+/iu
/** It begins with the telling: "Yes. Tell Garden …" is a yes first, and "I'll tell Garden" is theirs to do. */
const BEGINS = new RegExp(String.raw`^(?:(?:${TELLING}|have|get|let)|(?:i|we)(?:\s+(?:want|need)|(?:\s+would|['’]d)\s+like))\s+(?:the\s+|con\s+|bên\s+|cả\s+)?$`, 'iu')
/** They go back on what was asked: that is off, and this comes instead. */
const INSTEAD = /^(?:no|nope|nah|actually|wait|hold on|never ?mind|forget (?:it|that)|không|thôi|khoan)(?![\p{L}\p{M}])[\s,.!]*/iu
/** What it speaks of was named before: that is what was asked, or nobody can tell. */
const OF_IT = /(?:^| )(?:it|them|that|those|these|this|one|ones|same|nó|chúng|đó|này|ấy|vậy)(?= |$)/u
/** How or when, and nothing to do. */
const BEHIND = /^(?:only|just|but|not|with|without|by|before|after|until|till|from|when|if|as|in|at|on|for|chỉ|nhưng|với|trước|sau|khi|nếu|lúc|vào|bằng)(?= |$)/u
/** What stays of what would be gone is a part of that order. */
const SPARES = /^(?:not|don t|do not|never|keep|leave|spare|save|đừng|giữ|chừa|để|không)(?= |$)/u
/** And what is to come before it, or be spared from it, in other words than those: "skip the invoices", "make a copy first", "ask Dana first", "wait for my word". */
const LIMITS = /^(?:skip|exclude|except|omit|ignore|only|just|everything but|everything except|all but|all except|nothing but|wait|hold|check with|bỏ qua|trừ|chỉ|chờ|đợi|khoan)(?= )| (?:first|beforehand|before (?:it|that|you|they)(?: .+)?|trước(?: đã)?|trước khi .+)$/u
const NO_MATTER = new Set(content('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand dozen half '
  + 'today tonight tomorrow morning afternoon evening night noon midnight hour minute week month monday tuesday wednesday thursday friday saturday sunday until till before after since once while during next last later soon quickly fast slowly again first '
  + 'instead rather too also as well '
  + 'wait stop hold cancel forget start begin finish hurry rest continue proceed thanks thank welcome hello ready okay agree approve '
  + 'một hai ba bốn năm sáu bảy tám chín mười mươi trăm nghìn hôm nay mai sáng trưa chiều tối giờ phút tuần tháng dừng đợi chờ tiếp nhanh'))

/** [isInstead]: what was asked is off. [isLimit]: it is to the one that is to delete, and of that: both are one order. */
export interface NewOrder { to: string[]; words: string; isInstead: boolean; isLimit?: true }
/** [open]: what was asked of them, or is to go with their yes. [was]: whom it is for. */
export function newOrderIn(agents: ChiefAgent[], heard: string, open: string, was: readonly string[] = []): NewOrder | undefined {
  const all = heard.trim().replace(LEADS, ''), isInstead = INSTEAD.test(all), said = all.replace(INSTEAD, '').replace(LEADS, ''), asks = said.replace(ASKS_FOR_IT, '')
  if (/\?\s*$/u.test(said) && asks === said) return undefined
  const to = [...new Set(namedIn(agents, asks).map(({ id }) => id))], [first] = to
  if (first === undefined || wasTold(agents, asks, first)) return undefined
  const words = onlyOf(agents, asks, first)
  if (words === undefined || isYesOrNo(words)) return undefined
  // "Garden, print twenty menus.": its name, and then the doing. "Garden, the menus are ready." may be said of anything.
  const [named = '', start = ''] = /^([^,]+),\s*(\S+) \S/u.exec(asks)?.slice(1) ?? [], isCalled = namedIn(agents, named).some(({ heard }) => heard === plain(named)) && content(start).length > 0
  const name = namedIn(agents, asks)[0]!.heard, at = asks.toLowerCase().search(new RegExp(String.raw`(?<![\p{L}\p{N}])${literalName(name)}(?![\p{L}\p{N}])`, 'iu'))
  if (!isCalled && (at < 0 || !BEGINS.test(asks.slice(0, at)))) return undefined
  const names = new Set(agents.flatMap(({ name }) => content(name))), does = plain(words).replace(/^(?:that|rằng|là) (?!s |is |are |was |were )/u, '')
  if (REMOVES.test(plain(open)) && (SPARES.test(does) || LIMITS.test(does) || saysWhatStays(words, open) || limitOf(words) !== undefined)) return to.length === 1 && was.length === 1 && was[0] === first ? { to, words, isInstead: false, isLimit: true } : undefined
  if (BEHIND.test(does) || limitOf(words) !== undefined) return undefined
  // Its first word may be what both are to do: "print" the menus, and "print" the towels. What they are about tells.
  const verb = isCalled || startsDoing(does, tongueOf(heard)) ? content(does.split(' ')[0]!)[0] : undefined, known = new Set(content(open))
  const matter = (text: string): string[] => content(text).filter((word) => word !== verb && !names.has(word) && !NO_MATTER.has(word) && !/^\d+$/u.test(word))
  const its = matter(does), of = OF_IT.exec(does)
  return its.length > 0 && !its.some((word) => known.has(word)) && (!of || matter(does.slice(0, of.index)).length > 0) ? { to, words, isInstead } : undefined
}
/** What [message] would have go is what was open, and nothing of what they just ordered. */
export const isOldOne = (message: string, { words }: Pick<NewOrder, 'words'>, open: string): boolean => {
  const its = content(message).filter((word) => !NO_MATTER.has(word)), known = new Set(content(open)), now = new Set(content(words).filter((word) => !NO_MATTER.has(word)))
  return its.length > 0 && its.every((word) => known.has(word)) && !its.some((word) => now.has(word))
}
/** [message] has all of [open] in it. */
export const holdsOpen = (message: string, open: string): boolean => { const has = new Set(content(message)), its = content(open); return its.length > 0 && its.every((word) => has.has(word)) }
/** [message] without what was open, which the model wrote beside what they ordered now. */
export const withoutOpen = (message: string, open: string): string => { const known = new Set(content(open)), left = sentences(message).filter((one) => !content(one).every((word) => known.has(word))); return left.length ? left.join(' ') : message }
