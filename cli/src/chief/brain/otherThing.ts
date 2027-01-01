import { afterYes, isNo, plain, type Tongue } from './heard.js'
import { A_NUMBER, ARTICLE, PART, SMALL, STANDS_FOR, WHOM } from './withChange.js'

/** What was read back and cannot be taken back, and another thing that they named with their yes: which of the two is asked, and only that goes. */
export interface TwoThings { agents: string[]; decision?: string; /** As they stand in the question. */ names: [string, string]; /** The order with the first, the second, or both. */ orders: [string, string, string]; /** The first is to do nothing, and so are both. */ isNone?: true }

/** All of it, however they say it: "the whole lot", "cả lũ". */
export const ALL_OF_IT = /(?:^| )(?:lot|everything|every|each|both|works|gang|bunch|crew|set|batch|pile|heap|collection|shebang|caboodle|things?|same|usual|rest|cả|hết|tất|toàn bộ|nguyên|luôn)(?= |$)/u
/** It says something of it, and is no name of a thing: "the bus is here". */
const SAYS = /(?:^| )(?:too|also|as well|cũng|nữa|thêm|is|are|was|were|s|has|have|will|can|looks?|and|or|of|not|only|just|but|please|guys|folks|kids|boss|thanks|chỉ|không|đừng|thôi|nhưng|và|là)(?= |$)/u
const PEOPLE = /(?:^| )(?:staff|team|guests?|customers?|clients?|members?|subscribers?|people|parents|teachers?|students?|neighbou?rs?|khách(?: hàng)?|nhân viên|phụ huynh|học sinh|hội viên|hàng xóm)$/u
const THING_VI = /^(?:(?:mấy|những|các|cái|tấm|bức|bộ|tờ) )*(?:ảnh|hình|video|phim|thư|tệp|file|bản|bảng|trang|thực đơn|menu|báo cáo|hoá đơn|hóa đơn|tin|bài|lịch|áp phích|danh sách|sách|vé|quà|bánh|hoa|nhạc|nháp|tài liệu)(?: \S+){0,3}$/u
/** "Ảnh đó" and "the whole letter" are the same thing. */
const POINTS = /^(?:this|that|those|these|whole|entire|full|đó|này|kia|ấy)$/u
const TAIL = /(?:\s+(?:please|then|nhé|nha|đi|ạ))+$/iu

/** The other thing that [limit] names, beside the order [was]. Undefined where it is a limit, all of it, or no thing. */
export function otherThing(was: string, limit: string, tongue: Tongue): Pick<TwoThings, 'names' | 'orders'> | undefined {
  const own = limit.replace(/[\s.!…]+$/u, '').replace(TAIL, ''), said = plain(own), its = said.split(' ').filter((word) => !ARTICLE.test(word) && !POINTS.test(word)), words = was.split(/\s+/), had = words.map(plain)
  if (!its.length || its.length > 4 || /[,;:?]/u.test(own) || ALL_OF_IT.test(said) || SAYS.test(said) || /\d/u.test(said) || its.some((word) => STANDS_FOR.test(word) || PART.test(word) || SMALL.test(word))) return undefined
  if (tongue === 'vi' ? !THING_VI.test(said) && !PEOPLE.test(said) : !/^(?:the|those|these|my|our) /u.test(said) && !(its.length === 1 && /[^s]s$/u.test(said))) return undefined
  // "Thirteen customers" is how many, and the same thing.
  if (its.filter((word) => !A_NUMBER.test(word)).every((word) => had.includes(word)) && its.some((word) => A_NUMBER.test(word))) return undefined
  // Whom it goes to, or what it is done to.
  const to = had.findIndex((word) => WHOM.test(word)), isWhom = PEOPLE.test(said)
  if (isWhom && to < 0) return undefined
  const from = isWhom ? to + 1 : 1, stop = had.findIndex((word, at) => at >= from && (PART.test(word) || WHOM.test(word) || (SMALL.test(word) && !ARTICLE.test(word))) && !/^(?:and|và)$/u.test(word)), end = stop < 0 ? words.length : stop
  const old = had.slice(from, end).filter((word) => !ARTICLE.test(word))
  // "The May photos", of "the photos", is less of the same.
  if (!old.length || its.every((word) => old.includes(word)) || old.every((word) => its.includes(word)) || old.some((word) => /^(?:it|them|that|those|these|this|nó|chúng)$/u.test(word))) return undefined
  const first = words.slice(from, end).join(' '), put = (one: string): string => [...words.slice(0, from), one, ...words.slice(end)].join(' ')
  return { names: [first, own], orders: [was, put(own), put(`${first} ${tongue === 'vi' ? 'và' : 'and'} ${own}`)] }
}
/** "The photos, or the videos?" */
export const twoSaid = ([first, second]: [string, string], tongue: Tongue): string => (tongue === 'vi' ? `${first} hay ${second}?` : `${first}, or ${second}?`).replace(/^\p{Ll}/u, (one) => one.toUpperCase())
/** All of it is to stay, or a part: read as the one, and said as the other. */
export const noneOr = (words: string, tongue: Tongue): Pick<TwoThings, 'names' | 'orders' | 'isNone'> => ({ names: [tongue === 'vi' ? 'không làm gì cả' : 'none of it', words.replace(/^\p{Lu}(?=\p{Ll})/u, (one) => one.toLowerCase())], orders: ['', words, ''], isNone: true })
/** The order they chose by their answer to that. Undefined where it says neither, or more than that. */
export function thingChosen({ names, orders }: TwoThings, heard: string): string | undefined {
  const words = afterYes(heard).replace(/[\s.!…]+$/u, '').replace(TAIL, ''), said = plain(words), its = said.split(' ').filter((word) => !ARTICLE.test(word) && !/^(?:just|only|i|mean|meant|both|cả|hai|và|and|chỉ|thôi)$/u.test(word))
  if (/^(?:both(?: (?:of (?:them|those)|please))?|the two(?: of them)?|cả hai(?: cái| thứ)?|hết|tất cả)$/u.test(said)) return orders[2]
  const [first, second] = names.map((name) => plain(name).split(' ').filter((word) => !ARTICLE.test(word))) as [string[], string[]]
  if (/^(?:(?:the )?(?:first|former)(?: one)?|(?:cái )?(?:đầu|đầu tiên|thứ nhất))$/u.test(said)) return orders[0]
  if (/^(?:(?:the )?(?:second|latter|last|other)(?: one)?|(?:cái )?(?:sau|thứ hai|kia))$/u.test(said)) return orders[1]
  if (!its.length || isNo(words)) return undefined
  if (its.some((word) => !first.includes(word) && !second.includes(word))) return undefined
  const isFirst = its.some((word) => first.includes(word) && !second.includes(word)), isSecond = its.some((word) => second.includes(word) && !first.includes(word))
  return isFirst && isSecond ? orders[2] : isFirst ? orders[0] : isSecond ? orders[1] : undefined
}
