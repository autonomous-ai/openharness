/**
 * What was, out of the journal (shared/book.ts): what left the page, found by its words and its days, for whoever asks about the past.
 * None of it tells how anything is now, and a model that reads it says so only at times. So code decides both: whether they ask of the
 * past at all, and that each thing said out of it has its day.
 */
import type { Book, Line } from '../shared/book.js'
import { hasOf, wantedOf } from '../listen/search.js'
import { withoutOrders } from './describe.js'
import { content, isQuestion, plain, shares, wantsAnswer, type Tongue } from './heard.js'
import { bare, sectionsOf, type Left } from './page.js'
import { saysUnseen, sentences } from './speech.js'

const DAY_MS = 86_400_000, HOUR_MS = 3_600_000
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
const OVER = words('did', 'was', 'were', 'had', 'happened', 'been', 'went', 'đã', 'làm (?:được )?(?:gì|những gì)', 'xong')
const CURRENT = words('still', 'open', 'fixed', 'yet', 'since', 'has to', 'have to', 'can', 'where are we', 'chưa', 'vẫn', 'còn', 'tuần sau', 'tuần tới')
const HISTORY = words('(?:the )?past (?:week|month|year)', '(?:week|month|year) before last', 'how did .+ go', 'what was decided', 'what did .+ do this (?:week|month|year)', 'tell me about ' + MONTH)

const TO_COME = words('will', 'going to', 'due', 'shall', 'should', 'sẽ', 'sắp', 'phải')

/** Their words name a time that is over. */
const namesLong = (text: string): boolean => {
  const said = plain(text)
  return !CURRENT.test(said) && !TO_COME.test(said) && (FAR.test(said) || HISTORY.test(said) || (DATED.test(said) && OVER.test(said)))
}
export const namesPast = (text: string): boolean => namesLong(text) || (!CURRENT.test(plain(text)) && NEAR.test(plain(text)))
/** They want to know of days that the page has no more: it is looked up at once. */
export const asksPast = (text: string): boolean => namesLong(text) && (isQuestion(text) || wantsAnswer(text) || /^(?:remind me what|tell me about) /u.test(plain(text)))

/** The time they named, as opposed to a question like "When did it go live?". */
export function missingTime(heard: string, tongue: Tongue): string | undefined {
  const said = plain(heard)
  const when = (FAR.exec(said) ?? DATED.exec(said))?.[0].trim()
  if (!when) return undefined
  if (tongue === 'vi') return `Không có ghi chép ${when}.`
  const period = when.replace(/^(?:on|in|during|around|since|by|until|of) /u, '')
  return `I have no record of ${period}.`
}

const NONE = /^(?:(?:i|we) (?:have|know|found) (?:no (?:records?|notes?|news|word|entry|entries)|nothing (?:from|about|of|on))|there (?:s|is|are) no (?:records?|notes?|news|entry|entries)|(?:không|chưa) (?:có|thấy) (?:ghi|tin))(?= |$)/u, GOES_ON = /(?:^| )(?:but|though|although|however|except|so(?! far)|and(?! no )|which|nhưng|tuy|còn|nên|vậy|và|chắc|có lẽ|probably|maybe|perhaps|likely|must have)(?= )/u
/** [text] says itself that nothing is known of it, and no more: "I have no notes from last month." That nothing happened then is more than anybody knows. */
export const tellsOfNone = (text: string): boolean => (NONE.test(plain(text)) || saysUnseen(text)) && !GOES_ON.test(plain(text)) && !/[:;–—]\s*\S/u.test(text)

/** "And in November?" has a subject only where the last question had one. */
export const followsPast = (text: string, before?: string): boolean =>
  !!before && asksPast(before) && new RegExp('^(?:and |what about |còn )(?:in |during |tháng )?(?:' + MONTH + '|\\d{1,2})$', 'u').test(plain(text))

/** "12 Nov", as the model gives a day. It knows no year, and one it made up counts for nothing: the last such day there was. */
export function dayOf(text: string, now: number): number | undefined {
  const [, day, name] = /(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})/i.exec(text) ?? [], [, month, date] = /^\d{4}-(\d\d)-(\d\d)/.exec(text) ?? []
  const [, first, number] = /^([a-z]{3})[a-z]*\.? (\d{1,2})/i.exec(text) ?? []
  const m = month ? Number(month) - 1 : MONTHS.findIndex((one) => one.slice(0, 3).toLowerCase() === (name ?? first)?.toLowerCase()), d = Number(date ?? day ?? number)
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
    // A line is written after what it tells of: before one that was written here by then, every line is older still. A clock may be a little off.
    if (lines.some((line) => line.on === book.me && Date.parse(line.w) < from - HOUR_MS)) break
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

const DATES = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTH})\\b|\\b(${MONTH})\\.? (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b|(?:(?:ngày |mùng )?(\\d{1,2}) tháng (\\d{1,2})|(?<=on |ngày |hôm )(\\d{1,2})\\/(\\d{1,2}))`, 'giu')
interface Named { at: number; words: string }
const datesIn = (text: string, now: number): Named[] => [
  ...[...text.matchAll(DATES)].flatMap(([its, d1, m1, m2, d2, d3, m3, d4, m4]) => {
    if (m1 === 'may') return []
    const month = m3 ?? m4
    const at = dayOf(month ? `0000-${month.padStart(2, '0')}-${(d3 ?? d4)!.padStart(2, '0')}` : `${d1 ?? d2} ${(m1 ?? m2)!.slice(0, 3)}`, now)
    return at === undefined ? [] : [{ at, words: its }]
  }),
  ...[...text.matchAll(/\b(?:yesterday|last night)\b|(?:hôm|tối) qua/giu)].map(([its]) => ({ at: now - DAY_MS, words: its })),
]
const IS_NOW = words('now', 'today', 'currently', 'at the moment', 'still', 'giờ', 'bây giờ', 'hiện', 'hiện tại', 'hôm nay', 'đang', 'vẫn')
const MARK = /^\[\p{L}+\] /u

/** The words that distinguish opposite claims survive even where content() drops them. */
const negative = words('no', 'not', 'never', 'nothing', 'without', 'cannot', '\\S+ n t', 'không', 'chưa', 'chẳng')
function evidence(text: string) {
  const said = plain(text)
  const terms = new Set(content(text))
  const numbers = said.split(' ').filter(word => /^\d+$/.test(word))
  return { said, terms, negative: negative.test(said), numbers }
}

function match(own: ReturnType<typeof evidence>, source: ReturnType<typeof evidence>): number {
  if (own.negative !== source.negative || own.numbers.some(n => !source.numbers.includes(n))) return 0
  const shared = [...own.terms].filter(word => source.terms.has(word)).length
  if (!shared) return 0
  // "Testing refunds now" matches "testing refunds" more closely than "tested refunds".
  const phrase = own.said.replace(/ (?:now|today|currently|bây giờ|hôm nay)$/u, '')
  return shared + Number((' ' + source.said + ' ').includes(' ' + phrase + ' '))
}

/** Keep the period in "Nov. 12" with its date, and never cut a date out of the middle of a fact. */
function statements(text: string): string[] {
  const all: string[] = []
  for (const one of sentences(text)) {
    if (/\b(?:jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\.$/i.test(all.at(-1) ?? '') && /^\d/.test(one)) all[all.length - 1] += ' ' + one
    else all.push(one)
  }
  return all
}

const WAS = /(?:^| )(?:was|were|did|had|went|came|got|made|sent|took|put|set|built|wrote|said|told|began|broke|chose|found|lost|paid|ran|sold|bought|shut|cut|won|(?!(?:need|shed|seed|feed|speed|indeed|hundred)(?: |$))\p{L}{2,}ed|đã)(?= |$)/u
const IS = /(?:^| )(?:is|are|am|has|have|does|do|s|re|ve|will|ll|would|can|could|should|must|may|might|needs?|chưa|sắp|gần|sẽ|mai|cần|phải)(?= |$)/u
/** A time that it names, in words that tell no day by themselves. */
const NAMES_THEN = /(?:^| )(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|yesterday|ago|(?:last|this|next|that) (?:week|month|year|night|time)|(?:in|since|until|by) (?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:this|that|the|at) (?:morning|afternoon|evening|noon|midnight|spring|summer|autumn|winter)|(?:days?|weeks?|months?|years?) (?:before|later|earlier)|hôm qua|(?:sáng|trưa|chiều|tối) (?:nay|đó)|(?:đầu|giữa|cuối) (?:tuần|tháng|năm)|(?:tuần|tháng|năm|hôm|thứ|chủ) (?:trước|qua|này|sau|nhật|hai|ba|tư|năm|sáu|bảy)|hồi)(?= |$)/u
/** It is told as something that was, with no time to it, and not as how things are or will be. */
const tellsOfThen = (said: string): boolean => WAS.test(said) && !IS.test(said) && !IS_NOW.test(said) && !NAMES_THEN.test(said)

/** A day belongs to a fact, not to the answer as a whole. On a tie the journal needs its date. */
export function dated(text: string, { found, page, sources = [], now, tongue, said = '', asked = '', followUp = false }: {
  found: Left[]; page: string; sources?: string[]; now: number; tongue: Tongue; said?: string; /** What they asked of it. */ asked?: string; followUp?: boolean
}): string | undefined {
  const its = found.map(left => ({ day: Date.parse(left.at), fact: evidence(left.project + ' ' + left.text) }))
  const ofNow = sectionsOf(page, now).flatMap(({ project, lines }) => lines.map(line => evidence(project + ' ' + bare(line))))
  for (const source of sources) for (const line of source.split('\n')) ofNow.push(evidence(line))
  let day = statements(said).flatMap(one => datesIn(one, now)).at(-1)?.at
  const all = statements(text).flatMap(one => {
    if (saysUnseen(one)) return [one]
    const mark = MARK.exec(one)?.[0] ?? '', body = one.slice(mark.length)
    const dates = datesIn(body, now)
    const leading = dates.find(date => /^(?:on |ngày |hôm )?$/iu.test(body.slice(0, body.indexOf(date.words))))
    const rest = leading ? body.slice(body.indexOf(leading.words) + leading.words.length).replace(/^[,: ]+/u, '') : body
    // A day behind the fact may be none of the fact either: "Cards went live on 12 November."
    const undated = evidence(dates.reduce((left, { words: its }) => left.replace(its, ' '), rest)), isDayAlone = !undated.terms.size && dates.length > 0
    let own = evidence(rest)
    if (dates.length && !leading && !its.some((left) => match(own, left.fact))) own = undated
    // "On 12 November.", to who asked when: of that day there is a record of what they asked about.
    if (isDayAlone && found.some((left) => dates.some(({ at }) => sameDay(at, Date.parse(left.at))) && shares(asked, `${left.project} ${left.text}`))) return [one]
    const nowScore = ofNow.reduce((best, source) => Math.max(best, match(own, source)), 0)
    let best: { day: number; score: number } | undefined
    for (const left of its) {
      const score = match(own, left.fact)
      if (!score) continue
      if (!best || score > best.score || (score === best.score && leading && sameDay(left.day, leading.at))) best = { day: left.day, score }
    }
    // It tells of two days, each with a record: neither is the day of all of it.
    const ofDay = (left: { day: number; fact: ReturnType<typeof evidence> }): string[] => [...undated.terms].filter((word) => left.fact.terms.has(word))
    const isOfTwo = dates.length > 1 ? dates.every(({ at }) => its.some((left) => sameDay(left.day, at) && ofDay(left).length > 0)) : !dates.length && best !== undefined && its.some((left) => !sameDay(left.day, best!.day) && ofDay(left).filter((word) => !its.some((one) => sameDay(one.day, best!.day) && one.fact.terms.has(word))).length > 1)
    if (isOfTwo && !IS_NOW.test(own.said)) { day = undefined; return [one] }
    if (nowScore > (best?.score ?? 0)) { day = undefined; return [one] }
    if (!best) {
      if (one.endsWith('?') && isQuestion(one) && !IS_NOW.test(own.said)) return [one]
      // Behind another's day it would be heard as of that day. What speaks of the same as a record, and does not agree with it, is no news of its own.
      return !dates.length && (followUp || (day === undefined && tellsOfThen(own.said) && !found.some((left) => shares(rest, `${left.project} ${left.text}`)))) ? [one] : []
    }
    const backThen = words('back then', 'at the time', 'lúc đó', 'hồi đó').test(own.said)
    if ((!backThen && IS_NOW.test(own.said)) || words('since', 'kể từ').test(own.said)) return []
    // A question appended to a claim cannot excuse a wrong day. A direct question makes no claim.
    if (one.endsWith('?') && isQuestion(one)) return [one]
    const already = dates.some(date => sameDay(date.at, best!.day)) && (!leading || sameDay(leading.at, best.day))
    if (!already && own === undated && dates.length) return []
    const was = day
    day = best.day
    if (already || (!leading && was !== undefined && sameDay(was, day))) return [one]
    const year = new Date(day).getFullYear() < new Date(now).getFullYear() ? (tongue === 'vi' ? ' năm ngoái' : ' last year') : ''
    return [mark + (tongue === 'vi' ? 'Ngày' + daySaid(day, 'vi').slice(4) : 'On ' + daySaid(day)) + year + ': ' + rest]
  })
  return !all.length && text ? undefined : all.join(' ')
}
