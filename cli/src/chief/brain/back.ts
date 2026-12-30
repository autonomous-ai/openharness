/**
 * What was, out of the journal (shared/book.ts): what left the page, found by its words and its days, for whoever asks about the past.
 * None of it tells how anything is now, and a model that reads it says so only at times. So code decides both: whether they ask of the
 * past at all, and that each thing said out of it has its day.
 */
import type { Book, Line } from '../shared/book.js'
import { hasOf, wantedOf } from '../listen/search.js'
import { withoutOrders } from './describe.js'
import { content, isQuestion, plain, wantsAnswer, type Tongue } from './heard.js'
import { bare, sectionsOf, type Left } from './page.js'
import { saysUnseen, sentences } from './speech.js'

const DAY_MS = 86_400_000
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTH = `(?:${MONTHS.map((name) => `${name.slice(0, 3)}(?:${name.slice(3)})?`).join('|')})`.toLowerCase().replace('(?:)?', '')
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day', MANY = '(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|few|couple(?: of)?|several|some|many)'
const words = (...some: string[]): RegExp => new RegExp(`(?:^| )(?:${some.join('|')})(?= |$)`, 'u')
/** Days that the page may still have. */
const NEAR = words('yesterday', 'last night', 'the other day', 'when (?:did|was|were)', '(?:did|have|had|has) (?:\\S+ ){1,3}ever', '(?:what|how|why|which|who) (?:\\S+ )?(?:did|have) (?:we|i)', 'before that', 'previously', 'back then', 'in the past', 'used to',
  'hôm qua', 'tối qua', 'hôm kia', 'hôm trước', 'hôm nọ', 'bữa trước', 'lần trước', 'trước đây', 'hồi đó', 'hồi nào', 'lúc đó', 'đã từng', 'từng')
/** And days it has no more, or not all of. */
const FAR = words(`last (?:week|month|year|time|spring|summer|autumn|fall|winter|${WEEKDAY}|${MONTH})`, `(?:the )?(?:past|last) ${MANY} (?:days|weeks|months)`, `${MANY} (?:days?|weeks?|months?|years?) (?:ago|back|earlier)`, '(?:a while|long|ages|some time) (?:ago|back)', 'earlier (?:this|last|in the) (?:week|month|year)', 'back in',
  '(?:tuần|tháng|năm|quý) (?:trước|rồi|vừa rồi|vừa qua|qua)', 'năm ngoái', '\\S+ (?:ngày|tuần|tháng|hôm) trước', 'hồi (?:đầu|cuối|giữa|tháng|tuần|năm|trước)', 'lâu rồi')
/** A month or a day by its name is as often one to come: it takes a word that something is over. */
const DATED = words(`(?:in|during|since|around|on|by|until|early|late|mid|end of|of) (?:the )?(?:\\d{1,2}(?:st|nd|rd|th)?(?: of)? )?(?:${MONTH}|${WEEKDAY})`, '(?:ngày \\d{1,2} )?tháng \\d{1,2}', 'ngày \\d{1,2}', 'thứ (?:hai|ba|tư|năm|sáu|bảy)')
const OVER = words('did', 'was', 'were', 'had', 'happened', 'been', 'done', 'went', 'đã', 'làm (?:được )?(?:gì|những gì)', 'xong', 'có gì')

const TO_COME = words('will', 'going to', 'due', 'shall', 'should', 'sẽ', 'sắp', 'phải')

/** Their words name a time that is over. */
const namesLong = (text: string): boolean => { const said = plain(text); return FAR.test(said) || (DATED.test(said) && OVER.test(said) && !TO_COME.test(said)) }
export const namesPast = (text: string): boolean => namesLong(text) || NEAR.test(plain(text))
/** They want to know of days that the page has no more: it is looked up at once. */
export const asksPast = (text: string): boolean => namesLong(text) && (isQuestion(text) || wantsAnswer(text))

/** "12 Nov", as the model gives a day. It knows no year, and one it made up counts for nothing: the last such day there was. */
export function dayOf(text: string, now: number): number | undefined {
  const [, day, name] = /(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})/i.exec(text) ?? [], [, month, date] = /^\d{4}-(\d\d)-(\d\d)/.exec(text) ?? []
  const m = month ? Number(month) - 1 : MONTHS.findIndex((one) => one.slice(0, 3).toLowerCase() === name?.toLowerCase()), d = Number(date ?? day)
  if (m < 0 || m > 11 || !(d >= 1 && d <= 31)) return undefined
  const year = new Date(now).getFullYear(), at = new Date(year, m, d).getTime()
  return at > now ? new Date(year - 1, m, d).getTime() : at
}

export interface Asked { words?: string; from?: number; to?: number; most: number; now: number }
/** So many are weighed, whatever the year holds. */
const POOL = 2_000
const isLeft = (line: Line): line is Line & Left => typeof line.at === 'string' && typeof line.project === 'string' && typeof line.text === 'string' && line.text !== ''

/** What the journal has of [words] in those days, the newest first. Without words, something of each project before more of one. */
export async function lookBack(book: Book, { words: said = '', from = 0, to = Infinity, most, now }: Asked): Promise<Left[]> {
  const wanted = wantedOf(content(said).join(' ') || said), seen = new Set<string>()
  let all: Array<Left & { has: number }> = []
  // What was written down before the days they mean is over is not of them; its own time tells the rest.
  for await (const lines of book.back('journal')) {
    for (const line of lines) {
      if (!isLeft(line)) continue
      const { project, text } = line, at = new Date(line.at).getTime(), key = `${line.at} ${project.toLowerCase()} ${text}`
      if (at < from || at >= to || at > now || seen.has(key)) continue
      const has = hasOf(wanted, `${project} ${text}`.normalize('NFC').toLowerCase()).toString(2).replaceAll('0', '').length
      if (wanted.length && !has) continue
      seen.add(key)
      all.push({ at: line.at, project, text, has })
    }
    if (all.length > 2 * POOL) all = best(all, POOL)
  }
  return best(all, most).sort(newest).map(({ at, project, text }) => ({ at, project, text }))
}
const newest = (a: Left, b: Left): number => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)
function best<T extends Left & { has: number }>(all: T[], most: number): T[] {
  const counts = new Map<string, number>()
  return all.sort((a, b) => b.has - a.has || newest(a, b))
    .map((one) => { const key = one.project.toLowerCase(), n = one.has ? 0 : counts.get(key) ?? 0; counts.set(key, n + 1); return { one, n } })
    .sort((a, b) => b.one.has - a.one.has || a.n - b.n || newest(a.one, b.one)).slice(0, most).map(({ one }) => one)
}

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString()
/** "12 November". */
export const daySaid = (at: number | string, tongue: Tongue = 'en'): string => { const d = new Date(at); return tongue === 'vi' ? `ngày ${d.getDate()} tháng ${d.getMonth() + 1}` : `${d.getDate()} ${MONTHS[d.getMonth()]}` }
/** What was found, as a model reads it. */
export const backSaid = (found: Left[]): string => found.map(({ at, project, text }) => `- ${daySaid(at)}, ${project}: ${withoutOrders(text).replace(/\s+/g, ' ')}`).join('\n')

const DATES = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTH})\\b|\\b(${MONTH}) (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b|(?:ngày |mùng )?(\\d{1,2})(?:\\/| tháng )(\\d{1,2})`, 'giu')
interface Named { at: number; words: string }
const datesIn = (text: string, now: number): Named[] => [
  ...[...text.matchAll(DATES)].flatMap(([its, d1, m1, m2, d2, d3, m3]) => {
    const at = dayOf(m3 ? `0000-${m3.padStart(2, '0')}-${d3!.padStart(2, '0')}` : `${d1 ?? d2} ${(m1 ?? m2)!.slice(0, 3)}`, now)
    return at === undefined ? [] : [{ at, words: its }]
  }),
  ...[...text.matchAll(/\b(?:yesterday|last night)\b|(?:hôm|tối) qua/giu)].map(([its]) => ({ at: now - DAY_MS, words: its })),
]
const IS_NOW = words('now', 'today', 'currently', 'at the moment', 'still', 'giờ', 'bây giờ', 'hiện', 'hiện tại', 'hôm nay', 'đang', 'vẫn')
const MARK = /^\[\p{L}+\] /u

/**
 * [text], said out of what was found, with its day before each thing that has none: "On 12 November: ". A day that nothing found is of is
 * taken out, and so is a sentence that tells something of then as if it were so now. What the page has at least as much of is of now, and
 * needs no day. Undefined where it tells something and nothing says of when. [said]: what they have heard of it already.
 */
export function dated(text: string, { found, page, now, tongue, said = '' }: { found: Left[]; page: string; now: number; tongue: Tongue; said?: string }): string | undefined {
  const its = found.map((left) => ({ day: new Date(left.at).getTime(), text: left.text, words: new Set(content(`${left.project} ${left.text}`)) }))
  const ofNow = sectionsOf(page, now).flatMap(({ project, lines }) => lines.map((line) => new Set(content(`${project} ${bare(line)}`))))
  const dayIn = (one: string): number | undefined => datesIn(one, now).find(({ at }) => its.some(({ day }) => sameDay(day, at)))?.at
  let day = sentences(said).map(dayIn).findLast((at) => at !== undefined), isLost = false
  const all = sentences(text).flatMap((one) => {
    if (saysUnseen(one) || one.endsWith('?')) return [one]
    const named = dayIn(one)
    if (named !== undefined) { day = named; return [one] }
    const own = content(one), shared = (of: Set<string>): number => own.filter((word) => of.has(word)).length
    const near = its.map((left) => ({ ...left, n: shared(left.words) })).reduce<{ day: number; text: string; n: number } | undefined>((top, left) =>
      (!top || left.n > top.n || (left.n === top.n && day !== undefined && sameDay(left.day, day) && !sameDay(top.day, day)) ? left : top), undefined)
    if (!near?.n) { if (day === undefined) isLost = true; return [one] }
    if (Math.max(0, ...ofNow.map(shared)) >= near.n) { day ??= now; return [one] }
    if (IS_NOW.test(plain(one))) { isLost = true; return [] }
    if (day !== undefined && sameDay(near.day, day)) return [one]
    day = near.day
    const mark = MARK.exec(one)?.[0] ?? '', wrong = datesIn(one, now).filter(({ words: date }) => !plain(near.text).includes(plain(date)))
    const rest = wrong.reduce((so, { words: date }) => so.replace(new RegExp(`(?:^|,? )?(?:(?:on|since|by|vào|hôm) )?${date.replace(/[/]/g, '\\/')},?`, 'iu'), ''), one.slice(mark.length)).trim()
    return [`${mark}${tongue === 'vi' ? `Ngày${daySaid(near.day, 'vi').slice(4)}` : `On ${daySaid(near.day)}`}: ${rest}`]
  })
  return (isLost && day === undefined) || (!all.length && text) ? undefined : all.join(' ')
}
