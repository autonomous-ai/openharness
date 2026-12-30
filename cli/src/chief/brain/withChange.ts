import { plain, type Tongue } from './heard.js'
import { withLimit } from './second.js'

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
const JOINS = /(?:^| )(?:too|also|as well|and|both|first|then|before|after|later|rest|cũng|cả|nữa|thêm|và|lẫn|trước|sau|rồi)(?= |$)/u
const IS_NOT = [/^(?<own>.+?)[\s,]+(?<joint>(?:and |chứ )?(?:not|không phải(?: là)?)) (?<old>[^,;.]+)$/iu, /^(?<joint>not|không phải(?: là)?) (?<old>[^,;.]+?)(?:,\s*(?:but |mà )?(?:là )?| (?:but|mà là) )(?<own>[^,;.]+)$/iu]
const SMALL = /^(?:to|for|in|at|on|by|with|from|the|a|an|cho|với|ở|vào|lúc|của)$/u

const IT = /^(?:it|them|that|those|these|this|one|ones|nó|chúng)$/u, A_NUMBER = new RegExp(`^(?:\\d+|${N}|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|hundred|mươi|trăm)$`, 'u')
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
  if (SMALL.test(first) && first !== said[at]) return undefined
  // In the middle it has to be the like of it: "the green" for "the blue", and no "the green one" before "poster".
  if (end < words.length && put.length !== its.length) return undefined
  return `${[...words.slice(0, at), ...put, ...words.slice(end)].join(' ')}${/^chứ /iu.test(joint) ? '' : ','} ${joint} ${old}`
}
/** What they say changes a part of [was], and is no limit to it: "send it to forty instead", "I mean the February photos", "at five" to "at noon". */
function instead(was: string, limit: string): string | undefined {
  const bare = limit.replace(LED, ''), own = bare.replace(MEANT, ''), said = plain(own), had = plain(was), has = new Set(had.split(' '))
  // "I mean it."
  const isSome = said.split(' ').some((word) => !IT.test(word) && !SMALL.test(word) && !/^(?:instead|now|really|bây giờ)$/u.test(word))
  if (isSome && (own !== bare || INSTEAD.test(own) || REPLACES.test(said))) return own.replace(INSTEAD, '')
  const not = IS_NOT.map((one) => one.exec(own)?.groups).find(Boolean)
  if (not && plain(not['old']!).split(' ').some((word) => has.has(word) && !SMALL.test(word)) && plain(not['own']!).split(' ').some((word) => !has.has(word) && !SMALL.test(word)) && !/^(?:just|only|chỉ) /u.test(plain(not['own']!))) return own
  if (JOINS.test(said)) return undefined
  if ((ONLY_HOUR.test(said) && HAS_HOUR.test(had)) || (ONLY_DAY.test(said) && HAS_DAY.test(had) && !had.includes(HAS_DAY.exec(said)![0].trim()))) return own
  return changesIt(had, said) ? own : undefined
}
/** The same thing to do, for less of it, for another number, or for somebody else: "send it to Jo", of "send the invoice to Mia and Jo". "Send it with a
 *  picture" is something beside it. */
function changesIt(had: string, said: string): boolean {
  const [act, ...rest] = said.split(' '), was = had.split(' '), what = rest.filter((word) => !IT.test(word) && !SMALL.test(word)), fresh = what.filter((word) => !was.includes(word))
  if (act !== was[0] || !what.length) return false
  if (!fresh.length) return true
  const before = rest.slice(0, rest.indexOf(fresh[0]!)).filter((word) => !/^(?:the|a|an|all|my|our)$/u.test(word)).at(-1) ?? ''
  return fresh.every((word) => A_NUMBER.test(word)) ? was.some((word) => A_NUMBER.test(word)) : /^(?:to|for|from|cho)$/u.test(before) && was.includes(before)
}
/** An order, and what they say to it as it is read back. The two beside each other could be done one after the other, so where the one changes the other it
 *  says which one stands: "send it to four, send it to forty instead" (2026-12-30). */
export function withChange(order: string, limit: string, tongue: Tongue): string {
  const was = order.replace(/[.!…]+$/u, '')
  if (/^(?:and|và) /iu.test(limit)) return withLimit(was, limit)
  const own = swapped(was, limit.replace(LED, ''))
  if (own !== undefined) return own
  const other = instead(was, limit)
  return other === undefined ? withLimit(was, limit) : `${was}; ${tongue === 'vi' ? 'thay vào đó' : 'instead of that'}: ${other}`
}
