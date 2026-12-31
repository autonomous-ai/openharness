/**
 * What is said of a project aloud. Its points are in the agents' words, which the person has never read ("row 6 red, bar 1"). So beside
 * them stands the one thing that matters most to them now, for "how is everything going" (going.ts), and a sentence or two more for when
 * they ask for this one.
 *
 * The model writes it when the points change, in calls of its own beside Think's session. Three at once, and none of them thinks: with
 * room to think one in four counted its words and argued with itself until its time was up (2026-12-29). A sentence is kept where code
 * finds nothing wrong with it and the model, asked for one word, is sure that the points bear it out. In two languages it is one sentence:
 * the second has to be borne out by the first, and where one of them falls both do, or they would hear another thing by the language they
 * ask in. Where there is none, code takes the point that matters most.
 */
import { errorKind } from '../../lib/log.js'
import type { Log, Trace } from '../types.js'
import { invented } from './check.js'
import { buildersWords, plain, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { PASSING_PROMPT, type Asking } from './look.js'
import type { Notes } from './notes.js'
import { bare, hasFailed, isBroken, lineTime, sectionsOf, stamp, waitsForThem, withPassing, type Aloud, type Passing, type Section } from './page.js'
export { hasFailed, isBroken, waitsForThem } from './page.js'
import { failureOf, LookFailed } from './reason.js'
import { asDigits, asSaid, COMPUTERS, IN, smallIn, timesIn, toYou } from './sound.js'
import { sayable, sentences } from './speech.js'

/** Words and letters at most: of the one that is told among other projects, and of one that comes after it. */
const FIRST: Record<Tongue, [words: number, letters: number]> = { en: [14, 90], vi: [20, 90] }
const MORE: Record<Tongue, [words: number, letters: number]> = { en: [20, 110], vi: [28, 110] }
/** All that is said of one: under 14 seconds, at 15 letters a second. */
const ALOUD_LETTERS = 210
const ALOUD = 3
const VERSIONS = 3
/** So often it is asked for with the same points. */
const TRIES = 2
/** The log of the odds that its points bear a sentence out, from which on it is said. 6 is the most there is (reason.ts). */
const SURE = 2

const DAY_MS = 24 * 60 * 60_000
/** It has a mark, a path or an id in it: the voice would read that out, or leave it out (speech.ts). */
export const isForComputers = (text: string): boolean => COMPUTERS.test(text) || sayable(text, 1_000) !== text.replace(/\s+/g, ' ').trim()
const IS_GREEN = /\bgreen(?= *(?:[,.;!]|$)| (?:but|and|now|yet|again|since|so|on|in|for|by)\b)/i
const VERSION = /\bv\d|\bversions? \d|\b\d+\.\d+\.\d+|\b(?:build|release|bản) \d/iu
const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length
/** "Sure in 103 of 186, in time 9 of 47": nobody follows that by ear. */
const isFigures = (text: string): boolean => (text.match(/\d[\d.,:]*/g) ?? []).length > 2
/** A line of the page that can be said as it stands. */
export const isForEar = (text: string, tongue: Tongue): boolean => wordsIn(text) <= MORE[tongue][0] && text.length <= MORE[tongue][1] && !isFigures(text)


/** Trouble in any words: "the city hasn't sent the stops" tells of what is stuck as well. */
const LACKS = /\b(?:not|no|never|nobody|none|wait(?:s|ing)?|lacks?|missing|without|stops?|stopped|cuts? out|trouble|problems?|still)\b|n['’]t\b|(?:^|[^\p{L}])(?:chưa|không|chờ|thiếu|dừng|mất|chậm)(?=$|[^\p{L}])/iu
const tellsTrouble = (text: string): boolean => hasFailed(text) || LACKS.test(text)
/** What is said of a project in which something is stuck, where nobody has words for what. */
export const STUCK: Record<Tongue, string> = { en: 'Something is stuck there.', vi: 'Có chỗ đang kẹt.' }

/** What a sentence hangs on. Without it "it launches on Friday" is a promise that nobody made. */
export const HANGS = /\b(?:if|unless|only|once|until|except|provided|depend(?:s|ing)|as long as|as soon as)\b|(?:^|[^\p{L}])(?:nếu|trừ|chỉ khi|miễn|cho (?:đến|tới) khi|một khi|sau khi|tùy|còn tùy)(?=$|[^\p{L}])/iu
/** It speaks of what was said right before it, and of something else after any other: "It is fixed on Thursday." */
const LEANS = /^(?:it|its|they|their|them|this|that|these|those|both|he|she|then|so|also|but|and)\b|^(?:nó|chúng|họ|cả hai|(?:cái|việc|điều) (?:này|đó|ấy)|sau đó|còn|và|nhưng)(?=$|[^\p{L}])/iu

const IS_NEXT = /^(?:next|then|later|planned|still to (?:do|come)|to do|tiếp theo|sắp tới|kế tiếp)(?=$|[^\p{L}])/iu
/** Said of a day that comes, and not of one that something was done on. */
const COMES = /\b(?:by|before|until|due|deadline|opens?|launch(?:es)?|starts?|begins?|ends?|goes?|expires?|closes?|has to|have to|must|will|next|at the latest)\b|(?:^|[^\p{L}])(?:trước|hạn|phải|sẽ|mở|ra mắt|bắt đầu|kết thúc|hết hạn|chậm nhất|tiếp theo)(?=$|[^\p{L}])/iu

const CLOCK = /\b\d{1,2}[:h]\d{2}\b|\b\d{1,2} ?(?:am|pm|giờ)\b/iu
const DAYS = 'sunday monday tuesday wednesday thursday friday saturday'.split(' ')
/** "Thứ hai" is Monday and "the second": a day has its capital, or stands where a time does. */
const NGAY = ['chủ nhật', ...['Hai', 'Ba', 'Tư', 'Năm', 'Sáu', 'Bảy'].map((name) => `thứ ${name}|(?:vào|trước|sau|từ|đến|tới|hôm|sáng|trưa|chiều|tối) thứ ${name.toLowerCase()}`)].map((name) => new RegExp(`(?:^|[^\\p{L}])(?:${name})(?=$|[^\\p{L}])`, 'u'))
const TODAY = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b|hôm nay|(?:sáng|trưa|chiều|tối|đêm) nay/iu
const TOMORROW = /\btomorrow\b|(?:ngày|sáng|trưa|chiều|tối) mai/iu
const YESTERDAY = /\b(?:yesterday|last night)\b|hôm qua|(?:sáng|trưa|chiều|tối|đêm) qua/iu
/** The days of the week that a text of [at] names, by their numbers. */
export function daysIn(text: string, at: number): Set<number> {
  const said = text.normalize('NFC').replace(/^(?:Thứ|Chủ)/u, (first) => first.toLowerCase()), day = new Date(at).getDay()
  return new Set([
    ...DAYS.flatMap((name, i) => (new RegExp(`\\b${name}`, 'i').test(said) ? [i] : [])), ...NGAY.flatMap((name, i) => (name.test(said) ? [i] : [])),
    ...(TODAY.test(said) ? [day] : []), ...(TOMORROW.test(said) ? [(day + 1) % 7] : []), ...(YESTERDAY.test(said) ? [(day + 6) % 7] : []),
  ])
}
/** The parts of a day in either language, from hour to hour: they overlap, as people's do, and a night goes on past midnight. */
const PARTS: Array<[said: RegExp, any: RegExp, ...hours: Array<[from: number, to: number]>]> = [
  [/\bthis morning\b|sáng nay/iu, /\bmorning\b|sáng/iu, [4, 12]], [/trưa nay/iu, /\bnoon\b|\bmidday\b|trưa/iu, [11, 14]], [/\bthis afternoon\b|chiều nay/iu, /\bafternoon\b|chiều/iu, [12, 19]],
  [/\b(?:this evening|tonight)\b|(?:tối|đêm) nay/iu, /\b(?:evening|tonight|(?:mid|over)?night|nightly)\b|tối|đêm/iu, [17, 24], [0, 5]],
]
/** "Lúc 15 giờ", "15h". */
const VI_HOUR = /(?<![\d:.])(1[3-9]|2[0-3]) ?(?:giờ|h)(?![\p{L}\d])/giu
/** The part of today that [said] names, where no point of [points] has it: "since this morning" of what is there since 13:40. A point is of when it was written too, where it has no
 *  time, or one that is still to come: "live, photos are due by 16:00". */
function wrongPart(said: string, points: string[], now: number): string | undefined {
  return PARTS.flatMap(([is, any, ...hours]) => {
    const name = is.exec(said)?.[0], isIn = (minutes: number): boolean => hours.some(([from, to]) => minutes >= from * 60 && minutes < to * 60)
    return name && !points.some((point) => {
      const at = lineTime(point, now) ?? now, fact = asOf(bare(point), at, now)
      if (fact === undefined) return false
      const clocks = [...timesIn(fact), ...[...fact.matchAll(VI_HOUR)].map(([, hour]) => [Number(hour) * 60])], written = new Date(at).getHours() * 60 + new Date(at).getMinutes()
      const isWritten = daysBetween(at, now) === 0 && clocks.every((ways) => Math.min(...ways) > written || (COMES.test(fact) && Math.max(...ways) > written))
      return any.test(fact) || clocks.flat().some(isIn) || (isWritten && isIn(written))
    }) ? [name] : []
  })[0]
}
const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0)
/** Whole days from [from] to [to], by the calendar. */
export const daysBetween = (from: number, to: number): number => Math.round((midnight(to) - midnight(from)) / DAY_MS)
/** [text], of [at], names a time that was still to come then and has passed since: "the next build comes at twelve forty". */
function isTimeOver(text: string, at: number, now: number): boolean {
  if (!COMES.test(text)) return false
  const day = new Date(at).getDay(), days = [...daysIn(text, at)], from = days.length === 1 ? (days[0]! - day + 7) % 7 : 0
  return days.length < 2 && timesIn(text).some((ways) => { const comes = ways.map((minutes) => new Date(at).setHours(24 * from, minutes, 0, 0)).find((one) => one > at); return comes !== undefined && comes <= now })
}
/** What was said at [at], as it is so now: yesterday's "tomorrow" is today. Undefined when its day has passed, or its time. */
export function asOf(text: string, at: number, now: number): string | undefined {
  if (isTimeOver(text, at, now)) return undefined
  const passed = daysBetween(at, now)
  if (passed <= 0) return text
  if (TODAY.test(text) || YESTERDAY.test(text)) return undefined
  if (TOMORROW.test(text)) return passed === 1 ? text.replace(/\btomorrow\b/gi, 'today').replace(/ngày mai/giu, 'hôm nay').replace(/(sáng|trưa|chiều|tối) mai/giu, '$1 nay') : undefined
  const day = new Date(at).getDay()
  return [...daysIn(text, at)].some((name) => (name - day + 7) % 7 < passed) ? undefined : text
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
/** "It may open" and "they march" are no months. */
const MONTH = /\b(?:January|February|April|June|July|August|September|October|November|December|(?<=(?:in|by|until|since|before|from|of|on|\d) )(?:March|May))\b/gu
/** A week, a month or a year that is named by where it lies. */
const SPAN = /\b(?:the )?(?:(?:next|this|last|coming) (?:week(?:end)?|month|quarter|year)|end of (?:the|this|next) (?:week|month|quarter|year)|weekend)\b|(?:cuối |đầu |giữa )?(?:tuần|tháng|quý|năm) (?:sau|tới|này|trước|qua|nay)|cuối (?:tuần|tháng|quý|năm)/giu
const SPANS: Array<[RegExp, RegExp]> = [[/week|tuần/iu, /\bweeks?|tuần/iu], [/month|tháng/iu, /\bmonths?\b|tháng/iu], [/quarter|quý/iu, /\bquarter|quý/iu], [/year|năm/iu, /\byears?\b|năm (?:sau|tới|nay|này|trước)/iu]]
/** The numbers of a Vietnamese sentence as English points have them: "1.240 người" is 1,240, "tháng 1" is January. */
const inEnglish = (said: string, facts: string[]): string => said.replace(/(?<=\d)\.(?=\d{3}(?!\d))/g, ',')
  .replace(/(tháng) (\d{1,2})(?!\d)/giu, (all, name: string, n: string) => (facts.some((fact) => new RegExp(`\\b${MONTHS[Number(n) - 1] ?? '-'}`, 'i').test(fact)) ? name : all))

/** That it goes well is said of anything. */
const EMPTY = /\b(?:is|are|goes?|going|doing|looks?|looking|coming|progressing|moving) (?:very |really |all )?(?:well|good|great|fine|okay|ok|nicely|smoothly|on track|as planned|along)\b|(?:mọi (?:thứ|việc)|tiến triển|đang|vẫn) (?:đều )?(?:ổn|tốt|suôn sẻ)/iu
/** That there is no more to say is no news, and it is of what Think has before it, not of their work: "That's all the notes say." */
const NO_MORE = /^(?:(?:so far|for now),? )?(?:(?:that(?:'s|’s| is) (?:all|it)(?: there is)?|(?:there(?:'s|’s| is) )?(?:nothing (?:else|more|new|further)|no (?:other|more|further|new) news)(?: (?:is|was|has been))?)(?: (?:the notes (?:say|show|have)|(?:noted|reported|known|said|written)|to (?:report|say|tell|add|note)))?(?: (?:yet|now|so far|for now|right now|at the moment))?|the notes (?:say|show|have) nothing (?:else|more|new|further)|(?:(?:hiện|ghi chú|vẫn|ngoài ra) )*(?:(?:chỉ (?:có )?|có )(?:vậy|thế)(?: thôi)?|(?:chưa|không) (?:có|còn|nói|ghi) (?:tin )?gì (?:khác|thêm|mới|nữa)(?: (?:để|cần) (?:báo(?: cáo)?|nói|kể|ghi))?(?: (?:cả|nữa|lúc này|hiện giờ))?))[.!…]*$/iu
/** "Nothing else has happened yet" was said of a project with one line: only where a point says that itself is it one (2026-12-31). */
const NOTHING_ELSE = /^(?:(?:so far|for now),? )?(?:nothing (?:else|more|new|further) (?:has been|has|is|was) (?:happened|changed|ready|done|finished|started|planned|new)|(?:(?:hiện|vẫn|ngoài ra) )*(?:chưa|không) có gì (?:khác|thêm|mới|nữa) (?:xảy ra|thay đổi|xong|sẵn sàng|bắt đầu))(?: (?:yet|now|since|so far|for now|cả|nữa))?[.!…]*$/iu
const SAYS_NOTHING = /\b(?:nothing|none|no other|no more|only)\b|(?:^|[^\p{L}])(?:(?:không|chưa) (?:có|còn) gì|chỉ)(?=$|[^\p{L}])/iu
interface Known { project: string; points: string[]; tongue: Tongue; now: number }
/** All that code finds wrong with [said] of a project: how it is said, and what it says where code can tell. */
export function faultsOf(said: string, { project, points, tongue, now }: Known, [most, letters] = FIRST[tongue]): string[] {
  const count = wordsIn(said), facts = points.map(bare), all: string[] = [], unnamed = said.toLowerCase().replace(project.toLowerCase(), '')
  if (count < 2) return ['it says nothing']
  if (wrongTongue(said, tongue)) return [`it is not in ${IN[tongue]}`]
  if (count > most) all.push(`it has ${count} words, ${most} at most`)
  if (said.length > letters) all.push(`it is ${said.length} letters long, ${letters} at most`)
  if (said.includes('?')) all.push('it is a question')
  if (/:(?!\d)/.test(said)) all.push('it reads like a list')
  if (isForComputers(said)) all.push('it has a mark, a path or an id that only a computer uses')
  if (VERSION.test(unnamed)) all.push('it has a version number')
  const [built] = [said, unnamed].flatMap((text) => buildersWords(text, project))
  if (built) all.push(`"${built}" is a word for those who build it`)
  // Of work, not of a thing's colour: "the fix is green".
  else if (IS_GREEN.test(said)) all.push('"green" is a word for those who build it')
  if (tongue === 'vi' && DAYS.some((name) => new RegExp(`\\b${name}`, 'i').test(said))) all.push('its day is in English')
  if (EMPTY.test(said)) all.push('it only says that all is well')
  if (NO_MORE.test(said.trim()) || (NOTHING_ELSE.test(said.trim()) && !facts.some((fact) => SAYS_NOTHING.test(fact)))) all.push('it only says that there is no more to say')
  if (waitsForThem(said)) all.push('it says that something waits for them, which is told apart from this')
  const number = invented(tongue === 'vi' ? inEnglish(said, facts) : said, [project, ...facts, ...facts.map((fact) => fact.toLowerCase().split(/[^\p{L}\p{N}]+/u).map(asDigits).join(' '))])
  if (number) all.push(`it says ${number}, which its points do not`)
  // "Five times an hour" where they say 7. A time has its hour in it as well: "at seven" of 19:00.
  const known = facts.join(' '), numbers = new Set([...`${project} ${known}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).map(asDigits), ...timesIn(known).flatMap(([first]) => [String(Math.floor(first! / 60) % 12 || 12)])])
  const small = smallIn(unnamed).find((word) => !numbers.has(asDigits(word.toLowerCase())))
  if (small) all.push(`it says ${small.toLowerCase()}, which its points do not`)
  const month = (said.match(MONTH) ?? []).find((name) => !new RegExp(`\\b${name.slice(0, 3)}`, 'i').test(known)), span = (said.match(SPAN) ?? []).find((name) => SPANS.some(([is, has]) => is.test(name) && !has.test(known)))
  if (month ?? span) all.push(`it says ${month ?? span}, which its points do not`)
  // What was done on the day it was written of may be said of that day. One that comes has to be there.
  // "By 19:30" is of the day it was written on.
  const named = new Set(points.flatMap((point) => { const at = lineTime(point, now) ?? now; return [...daysIn(point, at), ...(CLOCK.test(bare(point)) ? [new Date(at).getDay()] : [])] })), written = new Set(points.map((point) => new Date(lineTime(point, now) ?? now).getDay()))
  if ([...daysIn(said, now)].some((day) => !named.has(day) && (COMES.test(said) || !written.has(day)))) all.push('it names a day that its points do not')
  const part = wrongPart(said, points, now)
  if (part) all.push(`it says ${part.toLowerCase()}, and no point is of that part of the day`)
  return all
}

/** [text] as a sentence: with a stop, to "you", and as people say it. */
export const sentence = (text: string): string => { const said = asSaid(toYou(text)).replace(/^\s*\[\w+\]\s*/, ''); return said && `${said[0]!.toUpperCase()}${said.slice(1)}${/[.!?…]$/u.test(said) ? '' : '.'}` }

/** What [text] begins with that stands by itself, short enough to be said among others, the longest first. What it hangs on is not cut off. */
function beginnings(text: string, tongue: Tongue): string[] {
  const ends = [...text.matchAll(/[;–—(]|[,:.](?!\d)|\s(?:because|which|so that|after|but|while|and|vì|nên|nhưng|và)\s|$/gu)].map((m) => m.index), [most, letters] = FIRST[tongue]
  return ends.filter((end) => !HANGS.test(text.slice(end).split(/(?<=\S)(?:[;–—]|\.(?!\d))/u, 1)[0]!)).map((end) => text.slice(0, end).replace(/[\s,;:–—(-]+$/u, '')).filter((one) => wordsIn(one) >= (one.length + 1 >= text.length ? 2 : 3) && wordsIn(one) <= most && one.length <= letters).reverse()
}

/** What code says of a project that nothing was written of: the first of its points that can be said, and what comes
 *  next only where that is all there is. Where something is stuck, or failed, it is that or nothing. */
export function fromPoints({ project, lines }: Pick<Section, 'project' | 'lines'>, tongue: Tongue, now: number): string | undefined {
  const stuck = lines.filter(hasFailed), isNext = (line: string): boolean => IS_NEXT.test(bare(line))
  for (const point of stuck.length ? stuck : [...lines.filter((line) => !isNext(line)), ...lines.filter(isNext)]) {
    const fact = asOf(bare(point), lineTime(point, now) ?? now, now)?.replace(/^(?:stuck|kẹt)\s*[:,–-]\s*/iu, '').replace(/^(next|tiếp theo)\s*[:–-]\s*/iu, '$1, ')
    if (!fact || isFigures(fact) || waitsForThem(fact) || tongueOf(fact, tongue) !== tongue) continue
    // Of a point that tells of trouble, never its good beginning alone.
    const said = beginnings(fact, tongue).find((one) => (one.length + 1 >= fact.length || !hasFailed(fact) || tellsTrouble(one)) && !faultsOf(one, { project, points: [point], tongue, now }).length)
    if (said) return sentence(said)
  }
  return undefined
}

/** What is said of a project now, in [tongue], as it was written: the one thing first. What names a day or a time that is over is left
 *  out, and with the first of them all of it; and so is what leans on that. What is broken now is always said: where none of them tells of
 *  it, code does, right after the first. */
export function saidOf({ project, lines, passing }: Section, tongue: Tongue, now: number): Aloud[] {
  const all: Aloud[] = []
  let isThere = true
  for (const { text, at } of passing[tongue] ?? []) {
    const is = asOf(text, at, now)
    isThere = is !== undefined && (isThere || !LEANS.test(is))
    if (isThere) all.push({ text: is!, at })
    else if (!all.length) return []
  }
  const broken = lines.filter(isBroken)
  if (all.length && broken.length && !all.some(({ text }) => tellsTrouble(text))) all.splice(1, 0, { text: fromPoints({ project, lines: broken }, tongue, now) ?? STUCK[tongue], at: Math.max(...broken.map((line) => lineTime(line, now) ?? 0)) })
  return all
}
export const aloudOf = (section: Section, tongue: Tongue, now: number): string[] => saidOf(section, tongue, now).map(({ text }) => text)
/** The sentence that tells of what is broken now, where that is not the first. */
export const troubleOf = (section: Section, tongue: Tongue, now: number): string | undefined => { const [first, ...rest] = aloudOf(section, tongue, now); return first === undefined || tellsTrouble(first) || !section.lines.some(isBroken) ? undefined : rest.find(tellsTrouble) ?? rest[0] }
/** What is said of it in passing: as it was written, or by code. */
export const passingOf = (section: Section, tongue: Tongue, now: number): string | undefined => aloudOf(section, tongue, now)[0] ?? fromPoints(section, tongue, now)

/** The sentences of one version, by the language. */
function read(text: string): Partial<Record<Tongue, string[]>> {
  try {
    const said = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>
    return Object.fromEntries((['en', 'vi'] as const).map((tongue) => [tongue, [said[tongue] ?? []].flat().flatMap((one) => (typeof one === 'string' ? sentences(one).map(sentence) : []))]))
  } catch { return {} }
}

export interface PassingOptions {
  notes: Notes
  ask: Pick<Asking, 'passing' | 'borne'>
  /** The languages they speak with Chief. English is always written. */
  tongues?: () => Tongue[]
  trace: Trace
  log: Log
  signal: AbortSignal
  now?: () => number
}

/** Writes what is missing on the page, one project after another. */
export function openPassing({ notes, ask, tongues = () => [], trace, log, signal, now = Date.now }: PassingOptions): { look(cause?: string): void; done(): Promise<void> } {
  /** How often each was asked for on a day, by its points and the language. */
  const tried = new Map<string, number>()
  const keyOf = (s: Section, tongue: Tongue): string => `${tongue}\n${new Date(now()).toDateString()}\n${plain(s.project)}\n${s.lines.join('\n')}`
  const nameOf = (s: Section, tongue: Tongue): string => `${tongue} ${plain(s.project)}`
  /** What was said last of each project: the same words again are as old as they were, and no news. */
  const onPage = (): Map<string, Aloud[]> => new Map(sectionsOf(notes.page(), now()).flatMap((s) => (['en', 'vi'] as const).flatMap((tongue) => { const its = s.passing[tongue]; return its ? [[nameOf(s, tongue), its] as const] : [] })))
  let last = onPage()
  const times = (s: Section, tongue: Tongue): number => tried.get(keyOf(s, tongue)) ?? 0
  let running: Promise<void> | undefined
  /** All of them where one is missing: the others would say what was written apart from it. */
  const missing = (s: Section): Tongue[] => {
    const all = [...new Set<Tongue>(['en', ...tongues()])], none = all.filter((tongue) => !aloudOf(s, tongue, now()).length)
    return none.some((tongue) => times(s, tongue) < TRIES) ? all : []
  }

  /** False when the model gave no answer: that is no fault of the words, and it is asked for again another time. */
  const write = async (section: Section, wants: Tongue[], cause: string | undefined): Promise<boolean> => {
    const { project, lines } = section, at = now(), kept: Passing = {}, code: string[] = []
    const told = [`It is ${new Date(at).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(at)}.`, `The project: ${project}`, `The notes:\n${lines.join('\n')}`].join('\n')
    // Where nothing came of that once, it holds the model to words that are over.
    const before = wants.flatMap((tongue) => { const its = last.get(nameOf(section, tongue)); return its && !times(section, tongue) ? [`What you said of it at ${stamp(Math.max(...its.map((one) => one.at)))}${wants.length > 1 ? `, in ${IN[tongue]}` : ''}: ${JSON.stringify(its.map((one) => one.text))}`] : [] })
    const step = trace({ kind: 'check', title: `What to say of ${project}`, ...(cause && { from: [cause] }), in: told, prompt: PASSING_PROMPT })
    const runs = await Promise.all(Array.from({ length: VERSIONS }, async (): Promise<{ out: string; ms: number; failed?: string }> => {
      const began = Date.now()
      try { const { text: out, ...run } = await ask.passing([told, ...before, `In ${wants.map((tongue) => IN[tongue]).join(' and ')}.`].join('\n'), signal); return { ...run, out } } catch (error) { return { out: '', ms: Date.now() - began, failed: failureOf(error) } }
    }))
    let isMute = runs.every((run) => run.failed !== undefined)
    /** The sentences of each version, each in every language that was asked for. One that another language has no words for is none. */
    const wrote = runs.map(({ out }) => read(out)), versions = wrote.map((its) => {
      const many = Math.min(...wants.map((tongue) => its[tongue]?.length ?? 0))
      code.push(...wants.flatMap((tongue) => its[tongue]?.slice(many) ?? []).map((one) => `Not kept: "${one}": it came in one language alone.`))
      return Array.from({ length: many }, (_, n) => wants.map((tongue) => its[tongue]![n]!))
    })
    const day = told.split('\n').slice(0, 2).join('\n')
    const borne = (notes_: string, one: string): Promise<number> => ask.borne(`${notes_}\n\nThe sentence: "${one}"`, signal), by = (one: string): string => `${day}\nThe notes:\n- ${one}`
    /** How sure it is that the notes bear out the first of [each], and that the others say that, no less and no more: as sure as of the least. */
    const sureOf = async ([first, ...others]: string[]): Promise<number> => Math.min(...await Promise.all([borne(told, first!), ...others.flatMap((one) => [borne(by(first!), one), borne(by(one), first!)])]))
    // That of one sentence there is no answer is no fault of the others.
    const orNot = (error: unknown): number => { if (error instanceof LookFailed) return -Infinity; throw error }
    const fits = (each: string[], sizes: typeof FIRST): boolean => {
      const why = each.map((one, n) => faultsOf(one, { project, points: lines, tongue: wants[n]!, now: at }, sizes[wants[n]!]))
      each.forEach((one, n) => { if (why[n]!.length) code.push(`Not kept: "${one}": ${why[n]!.join('; ')}.`) })
      return why.every((all) => !all.length)
    }
    const NOT_BORNE = `the notes do not bear that out${wants.length > 1 ? ', or they do not say the same' : ''}`
    const both = (each: string[]): string => each.map((one) => `"${one}"`).join(' and ')
    try {
      if (!isMute) {
        const all = versions.filter(([first]) => first && fits(first, FIRST)), sure = await Promise.all(all.map(([first]) => sureOf(first!))), best = sure.indexOf(Math.max(...sure))
        for (const tongue of wants) tried.set(keyOf(section, tongue), times(section, tongue) + 1)
        if (!(sure[best]! >= SURE)) {
          code.push(...all.map(([first], i) => `Not kept: ${both(first!)}: ${NOT_BORNE} (${sure[i]!.toFixed(1)}).`))
          // Nobody asks again before the points change: the one they speak is said alone then, and the other says nothing that is not so.
          const theirs = tongues().at(-1) ?? 'en', alone = wants.length > 1 && !missing(section).length ? wrote.flatMap((its) => its[theirs]?.slice(0, 1) ?? []).filter((one) => !faultsOf(one, { project, points: lines, tongue: theirs, now: at }, FIRST[theirs]).length) : []
          const odds = await Promise.all(alone.map((one) => borne(told, one))), most = Math.max(...odds)
          if (most >= SURE) kept[theirs] = [{ text: alone[odds.indexOf(most)]!, at }]
        } else {
          // One that leans on the sentence before it is judged with that, and goes with it: after another it would say something else.
          const said = all[best]!, some = said.slice(1).map((each, i) => { const leans = each.some((one) => LEANS.test(one)); return { each, leans, whole: leans ? each.map((one, n) => `${said[i]![n]!} ${one}`) : each, does: fits(each, MORE) } })
          const stands = await Promise.all(some.filter(({ does }) => does).map(({ whole }) => sureOf(whole).catch(orNot))), its = [said[0]!]
          let isThere = true
          for (const { each, leans, does } of some) {
            const sure = does ? stands.shift()! : 0, isAlone: boolean = leans && !isThere
            if (does && sure < SURE) code.push(`Not kept: ${both(each)}: ${NOT_BORNE} (${sure.toFixed(1)}).`)
            else if (does && isAlone) code.push(`Not kept: ${both(each)}: it leans on a sentence that is not said.`)
            isThere = does && sure >= SURE && !isAlone && its.length < ALOUD && wants.every((_, n) => [...its, each].map((one) => one[n]!).join(' ').length <= ALOUD_LETTERS)
            if (isThere) its.push(each)
          }
          wants.forEach((tongue, n) => {
            const had = last.get(nameOf(section, tongue)) ?? []
            kept[tongue] = its.map((each) => { const text = each[n]!, before = had.find((one) => one.text === text); return { text, at: before && daysBetween(before.at, at) === 0 ? before.at : at } })
          })
        }
      }
    } catch (error) {
      if (!(error instanceof LookFailed)) throw error
      isMute = true
    }
    if (signal.aborted) return false
    const page = Object.keys(kept).length ? withPassing(notes.page(), section, kept, now()) : undefined
    if (page !== undefined) notes.writePage(page)
    trace({
      id: step, title: kept.en ? `Of ${project} aloud: ${kept.en.map(({ text }) => text).join(' ')}` : `Of ${project} code says a line of the page`, runs,
      code: [...code, ...(Object.keys(kept) as Tongue[]).map((tongue) => `They hear: "${aloudOf({ ...section, passing: kept }, tongue, at).join(' ')}"`), ...(Object.keys(kept).length && page === undefined ? ['Its lines were others by then, so it is asked for again.'] : [])],
    })
    return !isMute
  }

  const all = async (cause: string | undefined): Promise<void> => {
    for (;;) {
      const next = sectionsOf(notes.page(), now()).find((s) => missing(s).length)
      if (!next || signal.aborted || !await write(next, missing(next), cause)) break
      if (tried.size > 1_000) tried.clear()
    }
    last = onPage()
  }
  return {
    /** Something on the page may have changed, in the step [cause]. */
    look(cause) {
      running ??= all(cause).catch((error: unknown) => { if (!signal.aborted) log(`[chief] think: what is said of a project could not be written (${errorKind(error)})`) }).finally(() => { running = undefined })
    },
    done: async () => { await running },
  }
}
