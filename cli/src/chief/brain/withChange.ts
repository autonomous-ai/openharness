import { content, plain, type Tongue } from './heard.js'

const N = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười(?: một| hai)?)'
const HOUR = `(?:(?:half|quarter) (?:past|to) ${N}|${N}(?: (?:\\d\\d|o clock|[ap] ?m|thirty|fifteen|forty five|giờ|rưỡi))*|noon|midnight)`
const DAY = '(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hôm nay|tối nay|(?:sáng |chiều |tối |ngày )?mai|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)'
const LEADS = '(?:(?:make it|on|at|by|before|after|until|around|để|lúc|vào|trước|sau|khoảng|tầm) )*'
const ONLY_HOUR = new RegExp(`^${LEADS}${HOUR}$`, 'u'), ONLY_DAY = new RegExp(`^${LEADS}${DAY}$`, 'u')
const HAS_HOUR = new RegExp(`(?:^| )(?:(?:at|by|before|after|until|around|lúc|trước|sau) ${HOUR}|${N} (?:giờ|o clock|[ap] ?m)|noon|midnight)(?= |$)`, 'u'), HAS_DAY = new RegExp(`(?:^| )${DAY}(?= |$)`, 'u')
/** Before what they put in its place: "sorry, I meant", "à nhầm, ý mình là". */
const LED = /^(?:(?:but|sorry|actually|no|oh|uh|um|wait|well|nhưng|mà|xin lỗi|à|ơ)(?:[\s,.;]+))*/iu
const MEANT = /^(?:i (?:just |really )?mean(?:t)?(?: to say)?|(?:à )?nhầm|(?:ý|ý của) (?:mình|tôi|tui|em|anh|chị|con|cô|chú|bác) là)[\s,:]+(?=\S)/iu
const INSTEAD = /[\s,]+instead$/iu, REPLACES = /^(?:đổi (?:sang|thành|qua)|chuyển sang|thay (?:bằng|vào đó))(?= )|(?:^| )(?:làm thay|thay vào đó)$/u
/** It is one more thing, or how they come one after the other, and the first stays as it was. */
const ADDS = /(?:^| )(?:too|also|as well|first|then|later|rest|cũng|nữa|thêm|trước|sau|rồi)(?= |$)/u, JOINS = /(?:^| )(?:too|also|as well|and|both|first|then|before|after|later|rest|cũng|cả|nữa|thêm|và|lẫn|trước|sau|rồi)(?= |$)/u
const IS_NOT = [/^(?<own>.+?)[\s,]+(?<joint>(?:and |chứ )?(?:not|không phải(?: là)?)) (?<old>[^,;.]+)$/iu, /^(?<joint>not|không phải(?: là)?) (?<old>[^,;.]+?)(?:,\s*(?:but |mà )?(?:là )?| (?:but|mà là) )(?<own>[^,;.]+)$/iu]
export const SMALL = /^(?:to|for|in|at|on|by|with|from|the|a|an|cho|với|ở|vào|lúc|của)$/u

/** "to Mina, not Maya" in "send the invoice to Maya": "send the invoice to Mina, not Maya". Undefined where code can't put it so for sure. */
function swapped(was: string, limit: string): string | undefined {
  const { own, joint, old } = IS_NOT.map((one) => one.exec(limit)?.groups).find(Boolean) ?? {}
  if (!own || !joint || !old || /(?:^| )(?:only|just|chỉ|thôi)(?= |$)/u.test(plain(own))) return undefined
  const words = was.split(/\s+/), said = words.map(plain), its = old.split(/\s+/), mine = own.split(/\s+/), looks = plain(old)
  const found = said.flatMap((_, at) => (said.slice(at, at + its.length).join(' ') === looks ? [at] : []))
  if (found.length !== 1 || plain(own).split(' ').every((word) => said.includes(word))) return undefined
  const [at] = found as [number], end = at + its.length
  // "Cho chị" of "cho chị Loan" stands there already.
  let shared = Math.min(mine.length - 1, at)
  while (shared > 0 && mine.slice(0, shared).map(plain).join(' ') !== said.slice(at - shared, at).join(' ')) shared--
  const put = mine.slice(shared), first = plain(put[0]!)
  // "Five seconds, not two", of "within two seconds": the seconds stand there already.
  while (put.length > its.length && plain(put.at(-1)!) === said[end + put.length - its.length - 1]) put.pop()
  if (SMALL.test(first) && first !== said[at]) return undefined
  // In the middle it has to be the like of it: "the green" for "the blue", and no "the green one" before "poster".
  if (end < words.length && put.length !== its.length) return undefined
  return `${[...words.slice(0, at), ...put, ...words.slice(end)].join(' ')}${/^chứ /iu.test(joint) ? '' : ','} ${joint} ${old}`
}
/** "Make it", "send it", "gửi", before what they put in its place. */
const TURNS = /^(?:(?:and|và|just|only|chỉ) )?(?:(?:make|change|turn|set) (?:it|that|them)(?: (?:to|into))?|đổi (?:sang|thành|qua)|chuyển sang|thay bằng|để)\s+(?=\S)/iu
const ONLY_NUMBER = new RegExp(`^(?:${N}|\\d+)$`, 'u')
const PRONOUN = /^(?:it|them|that|those|these|this|nó|chúng)$/u
export const STANDS_FOR = /^(?:one|ones)$/u, ARTICLE = /^(?:the|a|an|all|my|our|their|cái|mấy|những|các)$/u
export const WHOM = /^(?:to|for|from|cho)$/u
export const A_NUMBER = new RegExp(`^(?:\\d+|${N}|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|hundred|mươi|trăm)$`, 'u')
/** What follows it is no more of whom it goes to. */
export const PART = new RegExp(`^(?:with|without|on|at|by|before|after|until|if|when|and|but|in|except|kèm|vào|lúc|trước|sau|khi|nếu|và|nhưng|trừ|${DAY})$`, 'u')

const PUT_RIGHT = /[\p{L}\p{N}][,.;–—-]?\s*[,.;–—-]\s*(?:(?:oh|no|wait|uh|um|à|ơ)[\s,]+)*(?:sorry|i mean|i meant|no wait|actually no|không|nhầm|ý (?:anh|chị|em|tôi|mình|tui|con|cô|chú|bác) là)(?=[\s,.;–—-])[\s,.;–—-]+(?!(?:and|but|for|that|we|i|to|về|vì|và|nhưng)(?=\s))[\p{L}\p{N}]/iu
/** With no comma, as the ear often writes it: two numbers or two days, one in place of the other. */
const ONE_OF = "(?:\\d[\\d:.]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|half|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)(?: (?:giờ|am|pm|o'clock|cái|lớp|ngày))?"
const TWO_OF = new RegExp(`(?<![\\p{L}\\p{N}])${ONE_OF} (?:(?:oh|no|wait|uh|um|à|ơ) )*(?:sorry|i mean|i meant|no wait|wait no|actually|à không|à nhầm|không phải|nhầm) (?:(?:at|for|on|lúc|thứ) )?${ONE_OF}(?![\\p{L}\\p{N}])`, 'iu')
/** "Ten. Sorry. Eleven in the morning.": what they said first stands in it beside what they put in its place. */
export const holdsBoth = (message: string): boolean => PUT_RIGHT.test(message) || TWO_OF.test(message)

const COUNT = "(?:\\d(?:[\\d:.,]*\\d)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|half|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|trăm|nghìn)", COUNTS = `${COUNT}(?:[ -]${COUNT})*`
const DAY_NAME = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật|hôm nay|ngày mai)'
/** "No" and "wait" put it right only where they stop behind it: "take one, no two are alike", "do one, wait two minutes". "Không" is a number too. */
const NOW = '(?:(?:oh|uh|um|à|ơ|no|wait|khoan|sorry|xin lỗi)[\\s,.;–—-]+)*(?:(?:no|wait|(?:à|ơ) không|khoan)\\s*[,.;–—-]|(?:sorry|actually|rather|i meant?|scratch that|nhầm)(?=[\\s,.;–—-]))(?:[\\s,.;–—-]+(?:sorry|actually|rather|wait|i meant?|make (?:it|that)|nhầm|ý (?:anh|chị|em|tôi|mình) là))*[\\s,.;–—-]+'
const RIGHTED = [COUNTS, DAY_NAME].map((one) => new RegExp(`(?<![\\p{L}\\p{N}]|(?:the|this|that|other|first|last|next)(?: \\p{L}+)? )(${one})[\\s,.;–—-]+${NOW}(?:(?:at|for|on|lúc) )?(?=(${one})(?![\\p{L}\\p{N}]))`, 'giu'))
/** "Not on Monday, sorry, Tuesday.": which of the two they do not want nobody can tell. */
const RULES_OUT = /(?:^|[\s,])(?:not|never|don['’]?t|đừng|không)(?=\s)[^.;!?]*$/iu
/** "Send it today, no, tomorrow is a holiday.": that says something of its own. */
const OWN_WORD = /^\s+(?:is|are|was|were|isn['’]?t|aren['’]?t|will|would|has|have|too|as well|là|cũng|thì)(?![\p{L}])/iu
const UNIT = /^(?:\d|one|two|three|four|five|six|seven|eight|nine|một|hai|ba|bốn|năm|sáu|bảy|tám|chín)$/iu
/** "Make twelve, actually, eighteen muffins" as they want it now: "make eighteen muffins". A number in place of a number, or a day of a day, and nothing else: it was asked back, as if a word of theirs were left out. */
export const righted = (words: string): string => RIGHTED.reduce((all, one) => all.replace(one, (found: string, first: string, then: string, at: number) => {
  // "Twenty five, no, six": twenty-six, or six.
  const isPart = /[ -]/u.test(first) && UNIT.test(then)
  // "Delete three. Wait, one of them is mine." goes on; "Actually, make it four." does not.
  const isNext = /[.;]\s/u.test(found.slice(first.length)) && !/ make (?:it|that) $/iu.test(found)
  return isPart || isNext || RULES_OUT.test(all.slice(0, at)) || OWN_WORD.test(all.slice(at + found.length + then.length)) ? found : ''
}), words)

const CHANGES = /^(?:(?:change|turn|switch|set) (?:it|that|them)|đổi|chuyển|thay) /iu
/** It says the same thing to do once more: what stands behind that. "To Jo", of "send it to Jo". */
function behindAct(was: string, own: string): string | undefined {
  const words = own.replace(/^(?:chỉ|just|only) (?=\S+ )/iu, '').split(/\s+/)
  return words.length > 1 && plain(words[0]!) === plain(was).split(' ')[0] ? words.slice(PRONOUN.test(plain(words[1]!)) ? 2 : 1).join(' ') : undefined
}
/** "Under five seconds is fine" wants under five seconds. */
const IS_FINE = /[\s,]+(?:(?:is|are|will be|would be) (?:fine|enough|ok|okay|good|plenty)|(?:là|thì) (?:được|ổn|đủ|tốt)(?: rồi)?)$/iu
const bareOf = (limit: string): string => limit.replace(LED, '').replace(MEANT, '').replace(/[\s,]+(?:nhé|nha|ạ)$/iu, '').replace(INSTEAD, '').replace(IS_FINE, '')
/** What they say changes a part of [was], and is no limit to it: "send it to forty instead", "I mean the February photos", "at five" to "at noon".
 *  Undefined where it does not. [isSure]: by what they say, and not only where there is a place for it. */
function changes(was: string, limit: string): { what: string; isSure: boolean } | undefined {
  const own = bareOf(limit), turned = own.replace(TURNS, ''), behind = behindAct(was, own), had = plain(was), has = had.split(' ')
  const not = IS_NOT.map((one) => one.exec(behind ?? turned)?.groups).find(Boolean), isOther = not !== undefined && !/^(?:just|only|chỉ) /u.test(plain(not['own']!)) && plain(not['own']!).split(' ').some((word) => !has.includes(word) && !SMALL.test(word))
  const what = isOther ? not['own']! : behind ?? turned, said = plain(what), sure = { what, isSure: true }
  // "I mean it."
  if (!said.split(' ').some((word) => !PRONOUN.test(word) && !SMALL.test(word) && !/^(?:instead|now|really|bây giờ)$/u.test(word))) return undefined
  if (MEANT.test(limit.replace(LED, '')) || INSTEAD.test(limit) || REPLACES.test(plain(own)) || CHANGES.test(own)) return sure
  if (isOther && plain(not['old']!).split(' ').some((word) => has.includes(word) && !SMALL.test(word))) return { what: limit.replace(LED, ''), isSure: true }
  if ((ONLY_HOUR.test(said) && HAS_HOUR.test(had) && (!ONLY_NUMBER.test(said) || turned !== own)) || (ONLY_DAY.test(said) && HAS_DAY.test(had) && !had.includes(HAS_DAY.exec(said)![0].trim()))) return sure
  if (ADDS.test(said)) return undefined
  // "Not the blue ones" is less of it.
  if (/^(?:not|no|never|except|without|không|đừng|trừ|khỏi)(?= )/u.test(said)) return undefined
  const its = said.split(' ').filter((word) => !ARTICLE.test(word)), fresh = its.filter((word) => !has.includes(word) && !STANDS_FOR.test(word) && !SMALL.test(word))
  if (WHOM.test(its[0]!) && has.includes(its[0]!) && (fresh.length || behind !== undefined)) return sure
  if (JOINS.test(said) || (/^(?:chỉ|only|just) /iu.test(own) && fresh.every((word) => word === 'thôi'))) return undefined
  const many = fresh.filter((word) => !HOW_MUCH.test(word) && word !== 'thôi')
  // "Tháng tư với tháng năm thôi" is a part of the months, and no other number of them.
  const isPart = fresh.includes('thôi') && its.some((word) => word === 'tháng' || JOINS.test(word) || /^(?:với|từ|đến)$/u.test(word))
  if (!isPart && many.length && many.every((word) => A_NUMBER.test(word)) && has.some((word) => A_NUMBER.test(word))) return { what: what.replace(/ thôi$/iu, ''), isSure: true }
  // "Three price lists", of "two price lists at three".
  if (A_NUMBER.test(its[0]!) && its.length > 1 && !had.includes(its.join(' ')) && its.slice(1).every((word) => has.includes(word)) && has.some((word, at) => A_NUMBER.test(word) && has[at + 1] === its[1])) return sure
  // "Delete the videos", to "delete the photos": the two would both be done.
  const end = its.findIndex((word) => SMALL.test(word) || PART.test(word)), named = its.slice(0, end < 0 ? undefined : end)
  if (behind !== undefined && named.some((word) => fresh.includes(word) || STANDS_FOR.test(word))) return sure
  if (STANDS_FOR.test(its.at(-1)!)) return { what, isSure: behind !== undefined }
  // "Delete the May videos" is less of "the videos from May and June". "Send it with a picture" is something beside it.
  return behind !== undefined && !fresh.length ? sure : undefined
}
const once = <T>(all: T[]): T | undefined => (all.length === 1 ? all[0] : undefined)
const HOW_MUCH = /^(?:within|under|over|below|above|trong|dưới|trên)$/u
/** [what] in the place of what it changes in [was], where there is just one such place. */
function inPlace(was: string, what: string): string | undefined {
  const words = was.split(/\s+/), had = words.map(plain), mine = what.split(/\s+/), said = mine.map(plain), spoken = said.join(' ')
  const put = (from: number, to: number, own: string[]): string => [...words.slice(0, from), ...own, ...words.slice(to)].join(' ')
  // One hour for the other, and one day for the other. Their own "at" goes with it, or the old one stays.
  for (const [is, one] of [[ONLY_HOUR, HOUR], [ONLY_DAY, DAY]] as const) {
    if (!is.test(spoken) || (one === HOUR && ONLY_NUMBER.test(spoken) && !HAS_HOUR.test(had.join(' ')))) continue
    // "Make it three": three o'clock, or three stores.
    if (one === HOUR && ONLY_NUMBER.test(spoken) && had.filter((word) => A_NUMBER.test(word)).length > (/(?:^| )(?:noon|midnight)(?= |$)/u.test(had.join(' ')) ? 0 : 1)) return undefined
    const whole = new RegExp(`^${one}$`, 'u'), found = had.flatMap((_, at) => [4, 3, 2, 1].filter((n) => at + n <= had.length && whole.test(had.slice(at, at + n).join(' '))).slice(0, 1).map((n) => ({ at, n }))).filter(({ at }, n, all) => n === 0 || at >= all[n - 1]!.at + all[n - 1]!.n)
    const isLed = (at: number): boolean => at > 0 && new RegExp(`^${LEADS}$`, 'u').test(`${had[at - 1]} `), place = once(one === HOUR ? found.filter(({ at }) => isLed(at) || /^(?:noon|midnight)$/u.test(had[at]!) || had[at + 1] === 'giờ') : found)
    return place && put(place.at - (isLed(place.at) && (new RegExp(`^${LEADS}`, 'u').exec(spoken)![0] !== '' || one === DAY) ? 1 : 0), place.at + place.n, mine)
  }
  // Whom it goes to, as far as that is said.
  const to = WHOM.test(said[0]!) ? once(had.flatMap((word, at) => (word === said[0] ? [at] : []))) : undefined, part = to === undefined ? -1 : had.findIndex((word, at) => at > to && (WHOM.test(word) || PART.test(word)) && !/^(?:and|và)$/u.test(word)), end = part < 0 ? had.length : part
  const isWhom = to !== undefined
  if (isWhom && end === to + 1) return undefined
  const bare = isWhom ? said.slice(1) : said
  if (bare.every((word) => A_NUMBER.test(word))) {
    const from = isWhom ? to! + 1 : 0, places = had.flatMap((word, at) => (at >= from && (!isWhom || at < end) && A_NUMBER.test(word) && !A_NUMBER.test(had[at - 1] ?? '') ? [at] : [])), at = once(places)
    if (at === undefined) return undefined
    let to_ = at + 1
    while (A_NUMBER.test(had[to_] ?? '')) to_++
    return put(at, to_, mine.slice(isWhom ? 1 : 0))
  }
  // "Under five seconds", for "within two seconds", and for "trong vòng hai giây".
  if (HOW_MUCH.test(said[0]!)) {
    const at = once(had.flatMap((word, at) => (HOW_MUCH.test(word) && [1, 2].some((n) => A_NUMBER.test(had[at + n] ?? '')) ? [at] : [])))
    if (at === undefined) return undefined
    const n = A_NUMBER.test(had[at + 1]!) ? 1 : 2, rest = inPlace(put(at, at + n, [words[at]!]), mine.slice(1).filter((_, n_) => n_ > 0 || said[1] !== 'vòng').join(' '))
    return rest?.split(/\s+/).map((word, n_) => (n_ === at ? said[1] === 'vòng' ? `${mine[0]!} ${mine[1]!}` : mine[0]! : word)).join(' ')
  }
  // "Three stores", for "the two stores": how many, and the thing stays as it was called.
  const thing = said.filter((word) => !SMALL.test(word) && !ARTICLE.test(word)), many = thing.findIndex((word) => !A_NUMBER.test(word))
  if (many > 0 && thing.slice(many).every((word) => had.includes(word))) {
    const at = once(had.flatMap((word, at) => (A_NUMBER.test(word) && had[at + 1] === thing[many] ? [at] : [])))
    if (at === undefined) return undefined
    let from = at
    while (A_NUMBER.test(had[from - 1] ?? '')) from--
    const first = said.indexOf(thing[0]!)
    return put(from, at + 1, mine.slice(first, first + many))
  }
  if (isWhom) return put(to!, end, mine)
  // "The February photos" for "the January photos", "the green one" for "the blue poster".
  const its = said[0] === 'cái' ? said.slice(1) : said, own = said[0] === 'cái' ? mine.slice(1) : mine
  const at = once(its.length < 2 ? [] : had.flatMap((_, from) => {
    const old = had.slice(from, from + its.length), next = had[from + its.length]
    if (old.length < its.length) return []
    const stood = old.filter((word, n) => STANDS_FOR.test(its[n]!) && word.endsWith('s') === (its[n] === 'ones') && !SMALL.test(word) && !A_NUMBER.test(word)).length, same = old.filter((word, n) => word === its[n]), other = old.flatMap((word, n) => (word !== its[n] && !STANDS_FOR.test(its[n]!) ? [n] : []))
    const isEnd = next === undefined || SMALL.test(next) || PART.test(next), isNoun = stood === 1 || same.some((word) => !SMALL.test(word) && !ARTICLE.test(word))
    return other.length === 1 && isEnd && isNoun && !had.includes(its[other[0]!]!) && !SMALL.test(old[other[0]!]!) && !SMALL.test(its[other[0]!]!) && same.length + stood + 1 === its.length ? [{ from, other: other[0]! }] : []
  }))
  return at && put(at.from + at.other, at.from + at.other + 1, [own[at.other]!])
}
/** Their words by themselves are a whole order: "delete the May videos", of "delete the old videos from May and June". When it is to be done, and what
 *  holds it back, would be lost. */
function byItself(was: string, limit: string, what: string): string | undefined {
  const had = plain(was).split(' '), said = plain(what).split(' '), first = had.slice(1).findIndex((word) => SMALL.test(word) && !ARTICLE.test(word)), thing = had.slice(1, first < 0 ? undefined : first + 1).filter((word) => !ARTICLE.test(word) && !A_NUMBER.test(word))
  if (!thing.some((word) => said.includes(word)) || said.some((word) => STANDS_FOR.test(word))) return undefined
  if (/[,;]/u.test(was) || (HAS_DAY.test(had.join(' ')) && !HAS_DAY.test(said.join(' '))) || (HAS_HOUR.test(had.join(' ')) && !HAS_HOUR.test(said.join(' ')))) return undefined
  return bareOf(limit)
}
/** "Yes, all of it, the map too.", to "delete the drafts, but keep the map": what was to stay goes as well, and the order says so no more. "Keep the plan too" takes nothing back. */
export function withoutTaken(was: string, limit: string): string {
  if (!/(?:^| )(?:too|as well|also|luôn|cũng|cả|nữa)(?= |$)/u.test(plain(limit)) || STAYING.test(plain(limit))) return was
  const [order = '', ...more] = was.split(/((?<!\s(?:but|and|nhưng|và)),?\s+(?=(?:(?:but|and|nhưng|và)\s+)?(?:keep|leave|spare|save|not|except|without|giữ|chừa|trừ|đừng|không)\s))/iu), its = new Set(content(limit))
  return order + more.reduce((all, gap, at) => (at % 2 || content(more[at + 1]!).some((word) => its.has(word)) ? all : `${all}${gap}${more[at + 1]}`), '')
}
const STAYING = /^(?:(?:but|and|nhưng|và) )*(?:keep|leave|spare|save|not|except|without|don t|giữ|chừa|trừ|đừng|không)(?= |$)/u
/** An order, and what they say to it as it is read back. A limit stands beside it. Where they change a part of it only the order they have now is left, for
 *  the two could be done one after the other: "send it to four, send it to forty instead" (2026-12-30). Undefined: what it is now is not clear from it. */
export function withChange(was_: string, limit: string): string | undefined {
  const was = withoutTaken(was_, limit)
  // What was to stay goes too: it is added, and is no change of the rest.
  if (was !== was_) return `${was}${/^(?:and|và) /iu.test(limit) ? ' ' : ', '}${limit}`
  const bare = limit.replace(LED, ''), behind = behindAct(was, bare)
  // "Send it.", "gửi đi"
  if (behind !== undefined && /^(?:(?:it|them|that|this|now|please|then|nó|đi|luôn|nhé|nha)(?: |$))*$/u.test(plain(behind))) return was
  const own = swapped(was, behind ?? bare)
  if (own !== undefined) return own
  const change = changes(was, limit), order = change && (inPlace(was, change.what) ?? (/^(?:change|switch) \S+ to \p{Lu}/iu.test(bareOf(limit)) && /^\p{Lu}/u.test(change.what) ? inPlace(was, `to ${change.what}`) : undefined) ?? (behindAct(was, bareOf(limit)) !== undefined ? byItself(was, limit, change.what) : undefined))
  // "Chỉ gửi cho nhân viên thôi": their "chỉ" stands before what is done.
  if (order !== undefined) return /^chỉ /iu.test(bareOf(limit)) && !/^chỉ /iu.test(order) ? `Chỉ ${order.replace(/^\p{Lu}/u, (one) => one.toLowerCase()).replace(/ thôi(?= |$)/iu, '')}` : order
  if (change?.isSure) return undefined
  if (/^(?:and|và) /iu.test(limit)) return `${was} ${limit}`
  // "Publish it in Asia too", "send the letter on Monday": what to do stands there already.
  const words = behind?.split(/\s+/) ?? [], had = plain(was).split(' ').slice(1)
  let same = 0
  while (same < words.length && plain(words[same]!) === had[same]) same++
  const more = words.slice(same)
  return `${was}, ${behind !== undefined && more.length > 1 && (SMALL.test(plain(more[0]!)) || PART.test(plain(more[0]!))) && !ADDS.test(plain(more[0]!)) && (same > 0 || PRONOUN.test(plain(bare.split(/\s+/)[1]!))) ? more.join(' ') : limit}`
}
/** The same for an idea of Chief's own: its order as it is now, and what stands beside it. Undefined: what it has become is not clear. */
export function ideaWith(order: string, limit: string | undefined): { order: string; beside?: string } | undefined {
  const was = order.replace(/[.!…]+$/u, ''), now = limit === undefined ? was : withChange(was, limit)
  return now === undefined ? undefined : now === was ? { order } : now.startsWith(`${was}, `) || now.startsWith(`${was} `) ? { order, beside: limit } : { order: `${now}.` }
}
