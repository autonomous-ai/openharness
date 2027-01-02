/**
 * A time in their words: "tomorrow at nine", "in an hour", "after lunch", "mai 9 giờ". Read here and not by a model, which gave
 * the tool times that were no times (2026-12-29): "ask me again tomorrow at nine" was refused, and nothing was put off.
 */
import { has, plain, type Tongue } from './heard.js'
import { led } from './words.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const NUMBERS = new Map(['zero không', 'one a an một', 'two hai', 'three ba', 'four bốn', 'five năm', 'six sáu', 'seven bảy', 'eight tám', 'nine chín', 'ten mười', 'eleven', 'twelve'].flatMap((words, n) => words.split(' ').map((word): [string, number] => [word, n])))
const number = (word: string): number | undefined => (/^\d+$/.test(word) ? Number(word) : NUMBERS.get(word))
const TEENS = ['thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'], TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const ONES = 'one two three four five six seven eight nine'.split(' '), ONES_VI = 'một hai ba bốn năm sáu bảy tám chín'.split(' ')
const unit = (word: string): number => (word === 'mốt' ? 1 : word === 'tư' ? 4 : word === 'lăm' ? 5 : Math.max(ONES.indexOf(word), ONES_VI.indexOf(word)) + 1)
/** Numbers past twelve as figures: a transcriber writes "twenty minutes" in words. */
const counted = (said: string): string => said
  .replace(new RegExp(`(?<=^| )(?:${TEENS.join('|')})(?= |$)`, 'g'), (word) => String(13 + TEENS.indexOf(word)))
  .replace(new RegExp(`(?<=^| )(${TENS.join('|')})(?: (${ONES.join('|')}))?(?= |$)`, 'g'), (_, tens: string, one?: string) => String(20 + 10 * TENS.indexOf(tens) + (one ? unit(one) : 0)))
  // "Nine zero five", "nine oh five", "chín giờ không năm": the minutes under ten.
  .replace(new RegExp(`(?<=(?:^| )(?:\\d{1,2}|${ONES.join('|')}|ten|eleven|twelve) )(?:zero|oh?) (${ONES.join('|')}|[1-9])(?= |$)`, 'g'), (_, one: string) => `0${/\d/.test(one) ? one : unit(one)}`)
  // "6 giờ 5", "sáu giờ năm chiều": five past six.
  .replace(new RegExp(`(?<= giờ )(${ONES_VI.join('|')}|[1-9])(?= (?:phút|sáng|trưa|chiều|tối|nhé|nha|nay|mai)(?: |$)|$)`, 'gu'), (_, one: string) => `0${/\d/.test(one) ? one : unit(one)}`)
  .replace(new RegExp(`(?<= giờ )không (${ONES_VI.join('|')}|[1-9])(?= |$)`, 'gu'), (_, one: string) => `0${/\d/.test(one) ? one : unit(one)}`)
  .replace(new RegExp(`(?<=^| )(?:(${ONES_VI.slice(1).join('|')}) mươi|mười)(?: (mốt|tư|lăm|${ONES_VI.join('|')}))?(?= |$)`, 'gu'), (_, tens?: string, one?: string) => String((tens ? unit(tens) * 10 : 10) + (one ? unit(one) : 0)))
/** The words of [text], with what is a number in figures: "twenty minutes" and "20 minutes" are one. [is]: what a word is as a number, though it may be none ("năm", "a"). */
export const figures = (text: string): Array<{ word: string; is?: number }> => counted(plain(text)).split(' ').filter(Boolean).map((word) => ({ word, is: number(word) }))
const N = '(\\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)'
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAYS_VI = ['chủ nhật', 'thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy']

const at = (day: Date, hour: number, minute = 0): number => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
const plus = (now: number, days: number): Date => { const day = new Date(now); day.setDate(day.getDate() + days); return day }
/** [text] holds one of [words] whole. */
const says = (text: string, words: string): RegExpExecArray | null => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').exec(text)

/** One named weekday, in either language. Two days leave it unclear which is meant. */
export function weekdayOf(text: string): number | undefined {
  const said = plain(text)
  const days = DAYS.flatMap((day, i) => says(said, `${day}|${DAYS_VI[i]}`) ? [i] : [])
  return days.length === 1 ? days[0] : undefined
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'], SO_MANY = `(?:about )?(${N.slice(1, -1)}|a couple(?: of)?|a few|several|half a|vài)`
const NTHS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'], NTH = `(\\d{1,2}(?:st|nd|rd|th)|${NTHS.join('|')})`
const nthOf = (word: string): number => (/^\d/.test(word) ? parseInt(word) : NTHS.indexOf(word) + 1)
const OF_YEAR = MONTHS.join('|'), BY = '(?:in|until|till|for|before|by|after|next|this|early|late|mid|of)'
/** What may stand behind a day they name. "The March prices" and "on the first page" name none. */
const BEHIND = 'please|then|at|around|about|in|on|but|and|or|if|instead|maybe|sometime|some|again|when|because|so|thanks|thank|morning|noon|afternoon|evening|this|next|nhé|nha|đi|em|ạ|thì|mới|hẵng|hãy|làm|rồi|nhưng|lúc|sáng|trưa|chiều|tối|này|giúp|luôn'
const saysDay = (said: string, words: string, from = '(?:^| )'): RegExpExecArray | null => new RegExp(`${from}(?:${words})(?= (?:${BEHIND})(?: |$)|$)`, 'u').exec(said)
const ALONE = '^(?:(?:yes|yeah|sure|ok|okay|no|maybe|perhaps|better|do it|then|say|let s say) )*'
/** The day they name that is weeks or months away: "next month", "in March", "on the 5th", "in two months", "sang năm". It had been taken for "in an hour" (2026-12-30). */
export function dateIn(text: string, now: number): { day: Date; words: string } | undefined {
  const said = plain(text), today = new Date(now), year = today.getFullYear(), month = today.getMonth(), on = (found: RegExpExecArray | null, day: (found: RegExpExecArray) => Date): { day: Date; words: string } | undefined => (found ? { day: day(found), words: found[0].trim() } : undefined)
  /** That month's [date], this year or the next. Of this very month a week from now, or its last day. */
  const ofMonth = (of: number, date?: number): Date => {
    if (date === undefined && of === month) return new Date(year, month, Math.max(today.getDate() + 1, Math.min(today.getDate() + 7, new Date(year, month + 1, 0).getDate())))
    const day = new Date(year, of, date ?? 1)
    return at(day, 23) > now ? day : new Date(year + 1, of, date ?? 1)
  }
  const ofDate = (date: number): Date => (date > today.getDate() ? new Date(year, month, date) : new Date(year, month + 1, date)), quarter = new Date(year, 3 * Math.floor(month / 3) + 3, 1)
  const inMonths = (n: number): Date => (n < 1 ? plus(now, 15) : new Date(year, month + n, Math.min(today.getDate(), new Date(year, month + n + 1, 0).getDate())))
  const after = (many: string, unit: string): Date => {
    const n = many === 'half a' ? 0.5 : /^a couple/.test(many) ? 2 : /few|several|vài/.test(many) ? 3 : number(many) ?? 1
    return /^(?:week|tuần)/.test(unit) ? plus(now, Math.round(7 * n)) : inMonths(/^(?:month|tháng)/.test(unit) ? n : 12 * n)
  }
  return on(says(said, `(?:in|after) ${SO_MANY} (weeks?|months?|years?)`) ?? says(said, `${SO_MANY} (?:more )?(weeks?|months?|years?) from now`) ?? says(said, `${SO_MANY} (tuần|tháng|năm) nữa`), (found) => after(found[1], found[2]))
    ?? on(saysDay(said, `(?:on )?(?:the )?${NTH} (?:of )?(${OF_YEAR})`), (found) => ofMonth(MONTHS.indexOf(found[2]), nthOf(found[1])))
    ?? on(saysDay(said, `(?:on )?(${OF_YEAR}) (?:the )?(\\d{1,2}|\\d{1,2}(?:st|nd|rd|th)|${NTHS.join('|')})`), (found) => ofMonth(MONTHS.indexOf(found[1]), nthOf(found[2])))
    ?? on(saysDay(said, 'ngày (?:mùng |mồng )?(\\d{1,2})(?: tháng (\\d{1,2}))?'), (found) => (found[2] ? ofMonth(Number(found[2]) - 1, Number(found[1])) : ofDate(Number(found[1]))))
    ?? on(saysDay(said, 'tháng (\\d{1,2})'), (found) => ofMonth(Number(found[1]) - 1))
    ?? on(saysDay(said, `(?:on|until|till|before|by|after) the ${NTH}`), (found) => ofDate(nthOf(found[1])))
    ?? on(saysDay(said, `${BY} (?:the )?(?:new year(?: s(?: (?:day|eve))?)?|christmas|holidays)`), () => new Date(month > 6 ? year + 1 : year, 0, 2))
    ?? on(saysDay(said, '(?:the )?end of (?:the|this) month|cuối tháng(?: này)?'), () => { const last = new Date(year, month + 1, 0); return last.getDate() > today.getDate() ? last : new Date(year, month + 2, 0) })
    ?? on(saysDay(said, '(?:next|not this) month|tháng (?:sau|tới)'), () => new Date(year, month + 1, 1))
    ?? on(saysDay(said, '(?:next|not this) quarter|quý (?:sau|tới)'), () => quarter)
    ?? on(saysDay(said, '(?:next|not this) year|sang năm|năm (?:sau|tới)'), () => new Date(year + 1, 0, 1))
    ?? on(saysDay(said, 'next weekend|cuối tuần (?:sau|tới)'), () => plus(now, ((8 - today.getDay()) % 7 || 7) + 5))
    ?? on(saysDay(said, '(?:(?:at|on|over|this) )*(?:the )?weekend|cuối tuần(?: này)?'), () => plus(now, (6 - today.getDay() + 7) % 7 || 7))
    ?? on(saysDay(said, `${BY} (?:early |late |mid )?(${OF_YEAR})`) ?? saysDay(said, `(${OF_YEAR})`, ALONE), (found) => ofMonth(MONTHS.indexOf(found[1])))
}
const ROUND_DATE = has('do|make|start|begin|run|try|it|that|this|one|yes|yeah|sure|ok|okay|no|not|maybe|perhaps|please|then|only|just|better|rather|before|until|till|at|in|on|by|for|after|early|late|again|ask|me|about|let s|sometime|some|time|but|wait|think|i|thôi|để|đợi|chờ|qua|vào|tới|đến|làm|nhé|nha|đi|em|ạ|hãy|ừ')
/** [text] says such a day and nothing else. */
export function onlyDate(text: string, now: number): boolean {
  const found = dateIn(text, now)
  return found !== undefined && plain(text).replace(found.words, ' ').split(' ').filter(Boolean).every((word) => ROUND_DATE.test(word))
}

/** What an agent writes and nobody says: "Fri", "1 Jan", "1/1", "17h". [now] settles which of "1/3" is the day: the next there is. */
function written(text: string, now: number): string {
  const nextOf = (month: number, date: number): number => { const year = new Date(now).getFullYear(), [here, then] = [year, year + 1].map((one) => new Date(one, month - 1, date, 23, 59).getTime()); return here! > now ? here! : then! }
  const slashed = (a: number, b: number, isVi: boolean): string => { const [date, month] = isVi || a > 12 || (b <= 12 && nextOf(b, a) < nextOf(a, b)) ? [a, b] : [b, a]; return month >= 1 && month <= 12 ? ` ${MONTHS[month - 1]} ${date} ` : ` ${a}/${b} ` }
  return text.normalize('NFC').toLowerCase()
    .replace(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?:t(?=\d))?/gu, (all, year: string, month: string, date: string) => { const day = new Date(Number(year), Number(month) - 1, Number(date)); return day.getFullYear() === (nextOf(Number(month), Number(date)) > now ? new Date(nextOf(Number(month), Number(date))).getFullYear() : 0) ? ` ${MONTHS[day.getMonth()]} ${day.getDate()} ` : all })
    .replace(/(ngày )?(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/gu, (_, vi: string | undefined, a: string, b: string) => slashed(Number(a), Number(b), vi !== undefined))
    .replace(new RegExp(`(?<![\\p{L}])(${MONTHS.map((one) => one.slice(0, 3)).join('|')}|sept)\\.?(?= \\d)|(?<=\\d(?:st|nd|rd|th)? )(${MONTHS.map((one) => one.slice(0, 3)).join('|')}|sept)(?!\\p{L})`, 'gu'), (_, a?: string, b?: string) => MONTHS.find((one) => one.startsWith((a ?? b)!.slice(0, 3)))!)
    .replace(/(?<!\p{L})(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)(?![\p{L}'’])/gu, (one) => DAYS.find((day) => day.startsWith(one.slice(0, 3)))!)
    .replace(/(?<![\d:])(\d{1,2})[:h](\d{2})(?![\d])/gu, '$1 giờ $2').replace(/(?<!\p{L})(\d{1,2})h(?![\p{L}\d])/gu, '$1 giờ').replace(/(?<=\d)\s?([ap])\.?\s?m(?!\p{L})\.?/gu, ' $1m')
    // "Version 2.10" is none, and "5.30 pm" and "by 5.30" are.
    .replace(/(?<![\d.])(\d{1,2})\.(\d{2})(?![\d.])(?!\s?(?:[ap]\.?m|giờ|o['’]clock))/gu, (all, _a, _b, at: number, whole: string) => (/(?:^|\s)(?:at|by|before|until|lúc|trước)\s$/u.test(whole.slice(0, at)) ? all : ' '))
}
/** The days that [text] names, as a deadline does: "Friday, January 1", "ngày mai". A weekday is the next there is, today among them. Undefined where one is no day: "next week". */
function daysOf(text: string, now: number): Date[] | undefined {
  const said = ` ${plain(text)} `, today = new Date(now), all: Date[] = []
  if (new RegExp(` (?:next|last) (?:week|month|year|${DAYS.join('|')}) | (?:tuần|tháng|năm) (?:sau|tới) `, 'u').test(said)) return undefined
  const ofMonth = (month: number, date: number): Date => { const day = new Date(today.getFullYear(), month, date); return at(day, 23, 59) > now ? day : new Date(today.getFullYear() + 1, month, date) }
  for (const [, date, month] of said.matchAll(new RegExp(`(?<= )(?<! giờ )(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${OF_YEAR})(?= )`, 'gu'))) all.push(ofMonth(MONTHS.indexOf(month!), Number(date)))
  for (const [, month, date] of said.matchAll(new RegExp(`(?<= )(${OF_YEAR}) (?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?= )(?! giờ)`, 'gu'))) all.push(ofMonth(MONTHS.indexOf(month!), Number(date)))
  for (const [, date, month] of said.matchAll(/ ngày (?:mùng |mồng )?(\d{1,2})(?: tháng (\d{1,2}))?(?= )/gu)) all.push(month ? ofMonth(Number(month) - 1, Number(date)) : new Date(today.getFullYear(), today.getMonth() + (Number(date) < today.getDate() ? 1 : 0), Number(date)))
  if (/ (?:the day after tomorrow|ngày (?:mốt|kia)) /u.test(said)) all.push(plus(now, 2))
  else if (/ tomorrow | (?:ngày|sáng|trưa|chiều|tối|đêm|giờ|rưỡi|\d{2}) mai /u.test(said)) all.push(plus(now, 1))
  DAYS.forEach((day, i) => { if (new RegExp(` (?:${day}|${DAYS_VI[i]}) `, 'u').test(said)) all.push(plus(now, (i - today.getDay() + 7) % 7)) })
  if (/ (?:today|tonight|this (?:morning|afternoon|evening)|hôm nay|(?:sáng|trưa|chiều|tối|đêm) nay) /u.test(said)) all.push(today)
  return all
}
type Part = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night'
/** The hours of the day that a clock may stand for, midnight as 0 and that of the day's end as 24. "Twelve at night" is midnight, and "one at night" just after it. */
function hoursOf(hour: number, half: string | undefined, part: Part | undefined): number[] {
  if (hour > 12 || (hour === 0 && !part)) return [hour]
  if (half) { const h = (hour % 12) + (half === 'pm' ? 12 : 0); return part === 'night' && h < 5 ? [h, h + 24] : [h] }
  const h = hour % 12
  switch (part) {
    case 'morning': return [h]
    case 'noon': return [h === 0 || h < 4 ? h + 12 : h]
    case 'afternoon': return [h + 12]
    // "Four this evening" is in the afternoon still.
    case 'evening': return h < 4 ? [h, h + 24] : [h + 12]
    case 'night': return h < 5 ? [h, h + 24] : [h + 12]
    default: return [h, h + 12, h + 24].filter((one) => one > 0)
  }
}
/** Later than this after it was written nobody can tell a coming time from one that is over, and one of another day is no deadline that presses. */
const PAST_MIDNIGHT_MS = 12 * HOUR
/** But the night belongs to the day before it: "by 12:30 am", written in the morning, is that of the coming midnight. */
const NIGHT_HOURS = 3
/** Behind a bare number: "about 12 shops tonight" counts something, and "at 12 tonight" does not. */
const COUNTS = /^ ?(?!tonight|this|on|at|or|and|sharp|latest|unless|tối|đêm|khuya|nay|$)\p{L}/u
/** What stands behind a clock where other days are named beside it, and not with it: "On Saturday we are shut. I take oak at 9 pm." See [clocksIn]. */
export const BESIDE = ' (?) '
/**
 * The time by which something is to be done, as [said] names it, ISO: "before 17:00", "by 12:41 am on January 1", "trước 5 giờ chiều". It is read from [wrote], when that was written: the next such
 * time there is, never one before it. Of the day it was written, the night behind it, or the 12 hours after it; undefined for any later one, for none, and as it is over by [now] on another day.
 */
export function dueBy(said: string, wrote: string, now = Date.parse(wrote)): string | undefined {
  const from = Date.parse(wrote), [its = '', beside] = said.split(BESIDE)
  if (beside !== undefined && !daysOf(written(beside, from), from)?.every((day) => day.toDateString() === new Date(from).toDateString())) return undefined
  const time = timeIn(its, from, true)
  if (time === undefined || time <= from || time >= Math.max(at(plus(from, 1), NIGHT_HOURS), from + PAST_MIDNIGHT_MS)) return undefined
  return time <= now && new Date(time).toDateString() !== new Date(now).toDateString() ? undefined : new Date(time).toISOString()
}

/** The time of its own day that had only just passed as [said] was written, where nothing nearer is to come: "at 5 pm", written half past five. Undefined where [dueBy] knows one. */
export function justPassed(said: string, wrote: string): number | undefined {
  const from = Date.parse(wrote), [its = ''] = said.split(BESIDE)
  if (dueBy(said, wrote) !== undefined) return undefined
  const passed = timeIn(its, at(new Date(from), 0), true), next = timeIn(its, from, true)
  return passed !== undefined && passed <= from && (next === undefined || next - passed > PAST_MIDNIGHT_MS) && isOfClock(its) ? passed : undefined
}
/** A length of time has no hour that could be over. */
const isOfClock = (said: string): boolean => !/(?<!\p{L})(?:in|within|trong|sau)(?: \p{L}+)* (?:\d+|\p{L}+) (?:min(?:ute)?s?|hours?|days?|phút|giờ|tiếng|ngày)|nữa/iu.test(said)
/** Whether [said] names the very day of [now]. */
export const namesToday = (said: string, now: number): boolean => !!daysOf(written(said, now), now)?.some((day) => day.toDateString() === new Date(now).toDateString())

/** The time that [text] names, or undefined. [isDue]: an agent wrote it, of a deadline ([dueBy]). Only a time said as one counts then, "tonight" ends with the day, and a day beside it is never left out. */
export function timeIn(all: string, now: number, isDue = false): number | undefined {
  const text = isDue ? written(all, now) : all
  const iso = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/.exec(text)
  if (iso) { const time = new Date(iso[0].length === 10 ? `${iso[0]}T09:00` : iso[0].replace(' ', 'T')).getTime(); return Number.isNaN(time) ? undefined : time }
  // "9:30" and "9.30" keep their minutes when the marks go.
  const said = counted(plain(text.replace(/(\d{1,2})[:.h](\d{2})\b/g, '$1 giờ $2')))

  if (says(said, 'in half a minute|nửa phút nữa')) return now + MINUTE / 2
  const soon = says(said, 'in (?:about )?(\\d{1,3}) (?:seconds?|secs?)') ?? says(said, '(\\d{1,3}) giây nữa')
  if (soon) return now + Number(soon[1]) * 1_000
  const half = says(said, `in (?:about )?${N}(?: hours?)? and a half(?: hours?)?`) ?? says(said, `${N} (?:tiếng|giờ) rưỡi nữa`)
  if (half) return now + ((number(half[1]) ?? 1) + 0.5) * HOUR
  if (says(said, 'in (?:a|about a) quarter of an hour')) return now + 15 * MINUTE
  if (says(said, 'in three quarters of an hour')) return now + 45 * MINUTE
  if (!isDue && says(said, 'in a couple of hours|vài tiếng nữa|một hai tiếng nữa')) return now + 2 * HOUR
  if (!isDue && says(said, 'in a few hours')) return now + 3 * HOUR
  if (!isDue && says(said, 'in a couple of (?:days)|vài (?:ngày|hôm) nữa')) return now + 48 * HOUR
  // "Finish it within two days" is what an agent is to do, and no time to come back.
  const IN = isDue ? '(?:in|within)(?: the next)?' : 'in'
  const span = says(said, `${IN}(?: about)? ${N} (minutes?|mins?|hours?|days?|weeks?)`) ?? says(said, `${N} (phút|tiếng|giờ|ngày|tuần) (?:nữa|sau(?! (?:bữa|khi|giờ)))`) ?? says(said, `(?:sau|trong|chờ|đợi|thêm|cho|cho (?:anh|chị|em|tôi|mình|tui)) ${N} (phút|tiếng|giờ(?! (?:\\d|rưỡi|sáng|trưa|chiều|tối|đêm)))`)
  if (span) return now + (number(span[1]) ?? 1) * (/^(?:min|phút)/.test(span[2]) ? MINUTE : /^(?:hour|tiếng|giờ)/.test(span[2]) ? HOUR : /^(?:day|ngày)/.test(span[2]) ? 24 * HOUR : 7 * 24 * HOUR)
  if (says(said, `${IN} half an hour|nửa tiếng nữa|(?:sau|trong) nửa tiếng`)) return now + 30 * MINUTE
  if (!isDue && says(said, 'in a (?:few minutes|moment|minute)|vài phút nữa')) return now + 10 * MINUTE
  if (!isDue && says(said, 'in a (?:bit|while|little)|a bit later|later today|lát nữa|chút nữa|tí nữa')) return now + HOUR

  const dayOf = (): { day: Date; isToday: boolean; isNamed: boolean } => {
    const far = dateIn(text, now)
    if (far) return { day: far.day, isToday: false, isNamed: true }
    if (says(said, 'the day after tomorrow|ngày kia|ngày mốt|mốt')) return { day: plus(now, 2), isToday: false, isNamed: true }
    if (says(said, 'tomorrow|ngày mai|sáng mai|trưa mai|chiều mai|tối mai|mai')) return { day: plus(now, 1), isToday: false, isNamed: true }
    if (says(said, 'next week|tuần sau|tuần tới')) return { day: plus(now, ((8 - new Date(now).getDay()) % 7) || 7), isToday: false, isNamed: true }
    const nth = DAYS.findIndex((day, i) => says(said, `${day}|${DAYS_VI[i]}`))
    if (nth >= 0) return { day: plus(now, (nth - new Date(now).getDay() + 7) % 7 || 7), isToday: false, isNamed: true }
    return { day: new Date(now), isToday: true, isNamed: says(said, 'today|tonight|this (?:morning|noon|afternoon|evening)|hôm nay|sáng nay|trưa nay|chiều nay|tối nay|đêm nay') !== null }
  }
  const named = isDue ? daysOf(text, now) : undefined
  if (isDue && (!named || new Set(named.map((one) => one.toDateString())).size > 1)) return undefined
  const { day, isToday, isNamed } = named ? { day: named[0] ?? new Date(now), isToday: !named.length || named[0]!.toDateString() === new Date(now).toDateString(), isNamed: named.length > 0 } : dayOf()
  // "About a page at six" is no one o'clock.
  let said_ = said.replace(/(?<=^| )about (?=(?:an?|one) (?!(?:am|pm|a m|p m|o clock|oclock|\d{2}|today|tonight|tomorrow|this|in the)(?: |$)))/gu, '')
  const part: Part | undefined = says(said, 'morning|sáng') ? 'morning' : says(said, 'noon|midday|trưa') ? 'noon' : says(said, 'afternoon|chiều') ? 'afternoon' : says(said, 'evening|tối') ? 'evening' : says(said, 'tonight|night|đêm|khuya') ? 'night' : undefined
  // "Half past five", "quarter to six". "At ten past six", "until ten to six": "from ten minutes to five" is no time, and "page two past three" none.
  const past = says(said, `(half|quarter) (past|to) ${N}`) ?? says(said, `(?:at|until|till|by|around|about|before|after) (${N}(?: minutes)?) (past|to) ${N}`)
    ?? says(said, `(?:remind me|today|tonight|tomorrow|morning|afternoon|evening|${DAYS.join('|')}) (${N}(?: minutes)?) (past) ${N}`)
    ?? new RegExp(`remind me(?: (?:today|tonight|tomorrow|${DAYS.join('|')}))? (${N}(?: minutes)?) (to) ${N}$`, 'u').exec(said)
    ?? new RegExp(`^(${N}(?: minutes)?) (past) ${N}(?= (?:today|tonight|tomorrow|this|in the|on)(?: |$)|$)`, 'u').exec(said)
  if (past) {
    const isTo = past.includes('to'), by = past[1] === 'half' ? 30 : past[1] === 'quarter' ? 15 : number(past[1]!.replace(/ minutes$/u, '')) ?? 0
    said_ = said.replace(past[0], ` at ${(number(past.at(-1)!) ?? 1) - (isTo ? 1 : 0)} ${String(isTo ? 60 - by : by).padStart(2, '0')}`)
  }
  const clock = says(said_, `(?:at|around|about|by|lúc|khoảng) ${N}(?: (?:giờ|oclock|o clock))?(?: (rưỡi|\\d{2}))?(?: (am|pm|a m|p m))?`) ?? says(said_, `${N} (?:giờ|h|oclock|o clock)(?: (rưỡi|\\d{2}))?(?: (am|pm|a m|p m))?`) ?? says(said_, '(\\d{1,2})()(?: )?(am|pm|a m|p m)')
  // Of a deadline "by 2 people" is no time, and "tonight at 12" is.
  if (clock && (!isDue || clock[2] || clock[3] || / (?:giờ|o ?clock)(?: |$)/u.test(clock[0]) || ((part === 'night' || part === 'evening') && !COUNTS.test(said.slice(said.indexOf(clock[0]) + clock[0].length))))) {
    const hour = number(clock[1])!, minute = { rưỡi: 30 }[clock[2] ?? ''] ?? (clock[2] ? Number(clock[2]) : 0), half = clock[3]?.replace(' ', '')
    // "It is about 24 files" names none, and "24h" does.
    if (hour > (isDue || / (?:giờ|h)(?: |$)/u.test(clock[0]) ? 24 : 23) || minute > 59) return undefined
    // "At three" is in the afternoon, and "05:30" in the morning.
    const isEarly = isDue && /^0\d/.test(clock[1]!), hours = isEarly && !half && !part ? [hour] : hoursOf(hour, half, part), theirs = !isDue && !half && !part
    const may = theirs && hour >= 1 && hour < 7 ? [hour + 12] : theirs && hour === 12 ? [12] : hours, isAtNight = part === 'night' || part === 'evening'
    // "Today at nine" is over once it is, and "tonight at one" is of the night.
    const on = (one: Date): number[] => may.filter((of) => of < 24 || hour === 24 || isAtNight || !isNamed).map((of) => at(one, of, minute))
    // Of a day to come: "Friday at 5:30" is in the afternoon there too.
    if (!isToday) return at(day, !isDue && !half && isAtNight && hours[1] !== undefined ? hours[1] : (half || part || isEarly || hour > 6 || hour === 0 ? hours : [hour + 12])[0]!, minute)
    return on(day).find((time) => time > now) ?? (isNamed ? undefined : on(plus(now, 1))[0])
  }
  if (isDue) {
    const rough: Array<[string, number]> = [['noon|midday|lunch|trưa nay', 12], ['this morning|sáng nay', 12], ['this afternoon|chiều nay|(?:the )?end of (?:the )?(?:business )?day|eod|cob|close of business|cuối ngày', 18], ['tonight|this evening|tối nay|đêm nay', 21], ['today|midnight|hôm nay|nửa đêm', 24]]
    // Once their hour is over they are until the day ends.
    const isMidnight = says(said, 'midnight|nửa đêm') !== null, hour = isMidnight ? 24 : rough.find(([words]) => says(said, words))?.[1], end = at(day, 23, 59)
    if (hour === undefined) return undefined
    const time = Math.min(end, at(day, hour))
    return time > now ? time : hour === 18 || hour === 21 ? end : undefined
  }
  const after = says(said, 'after lunch|sau (?:bữa trưa|khi ăn trưa|ăn trưa)|ăn trưa xong') ? 13.5 : says(said, 'after (?:dinner|supper)|sau (?:bữa tối|ăn tối)|ăn tối xong') ? 20 : says(said, 'after work|(?:the )?end of (?:the )?day|cuối ngày|sau giờ làm') ? 18 : undefined
  const hour = after ?? (part && { morning: 9, noon: 12, afternoon: 15, evening: 20, night: 20 }[part])
  if (hour === undefined && !(isNamed && !isToday)) return undefined
  const time = at(day, Math.floor(hour ?? 9), hour === 13.5 ? 30 : 0)
  // Tonight, and it is night already: in an hour. After lunch, and that is over: tomorrow's.
  return !isToday || time > now ? time : isNamed ? now + HOUR : time + 24 * HOUR
}

const ASKED_LATER = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops', 'thinks', 'doubts'], 'not now')}(?:ask (?:me |us )?(?:again|about (?:it|this|that)|later|this|that)|ask me(?= )|remind me|bring (?:it|this|that) (?:back|up)|come back (?:to|with) (?:it|this|that|me)|get back to me|(?:let s )?(?:talk about|discuss|decide|look at) (?:it|this|that)|(?:put|push) (?:it|this|that) off|(?:i ll )?(?:decide|think about it|answer|tell you)(?= (?:later|tomorrow|tonight|in |after |at |on |next ))|later|not now|another time|hỏi lại|hỏi (?:anh|em|chị|tôi|mình|lại)|nhắc(?: lại)?(?: (?:anh|em|chị|tôi|mình))?|để sau|lát nữa|chút nữa|khi khác|hoãn)(?= |$)`, 'u')
type End = { until: number; said: Record<Tongue, string> }
type Day = { day: string; vi: string; start: End; end: End }

/** A rule has no default hour. Keep the two instants as they stood when the person spoke. */
export function ruleEnd(text: string, now: number): End | Day | 'unclear' | undefined {
  const said = plain(text)
  const limited = says(said, 'until|till|through|đến|tới|cho đến|cho tới')
  const today = says(said, 'today|tonight|hôm nay|tối nay|đêm nay|midnight|nửa đêm')
  const tomorrow = says(said, 'tomorrow|ngày mai|mai')
  const weekday = DAYS.findIndex((day, i) => says(said, `${day}|${DAYS_VI[i]}`))
  // "No deploys after 6 pm today" begins there, and ends with the day.
  const begins = !limited && says(said, '(?:after|from|sau|từ) (?:about |around |khoảng |lúc )?(?:\\d{1,2}|noon|midday)')
  const clock = !begins && (says(said, '\\d{1,2} ?(?:am|pm|giờ|h)|noon|midday|\\d{1,2} giờ \\d{2}') || /\d{1,2}[:h]\d{2}\b/.test(text) || says(said, '(?:until|till|through) after (?:lunch|dinner|supper)|(?:đến|tới) sau (?:bữa|khi ăn|ăn) (?:trưa|tối)'))
  if (clock && (limited || today || tomorrow)) {
    const until = timeIn(text, now)
    if (until === undefined || until <= now) return 'unclear'
    return { until, said: { en: clockSaid(until, now, 'en'), vi: clockSaid(until, now, 'vi') } }
  }
  if (today && !tomorrow && weekday < 0) return { until: at(plus(now, 1), 0), said: { en: 'midnight', vi: 'nửa đêm' } }
  if (tomorrow && !today && weekday < 0) {
    const through = !limited || says(said, 'through|end of|ends|hết')
    return { until: at(plus(now, through ? 2 : 1), 0), said: through ? { en: 'tomorrow ends', vi: 'hết ngày mai' } : { en: 'tomorrow starts', vi: 'đầu ngày mai' } }
  }
  if (weekday >= 0 && limited && !today && !tomorrow) {
    const day = DAYS[weekday][0].toUpperCase() + DAYS[weekday].slice(1)
    const days = (weekday - new Date(now).getDay() + 7) % 7
    const start = { until: at(plus(now, days), 0), said: { en: `${day} starts`, vi: `đầu ${DAYS_VI[weekday]}` } }
    const end = { until: at(plus(now, days + 1), 0), said: { en: `${day} ends`, vi: `hết ${DAYS_VI[weekday]}` } }
    if (says(said, 'through|end of|ends|hết|cuối')) return end
    if (says(said, 'start of|begins|starts|đầu|bắt đầu')) return start
    return { day, vi: DAYS_VI[weekday], start, end }
  }
  if (clock || today || tomorrow || limited || says(said, 'for now|for a while|for (?:the next )?\\S+ (?:hours?|minutes?|days?|weeks?)|temporarily|this week|this month|tạm thời|tạm|tuần này|tháng này|trong \\S+ (?:giờ|tiếng|phút|ngày|tuần)')) return 'unclear'
  return undefined
}

/** A reminder relative to the agent's own deadline. An unspecified deadline or interval supplies no time. */
export function beforeDeadline(text: string, due: string | undefined, now: number): number | undefined {
  const said = counted(plain(text))
  const ahead = says(said, `${N} (minutes?|hours?) before (?:the )?deadline`)
    ?? says(said, `trước (?:hạn|hạn chót) ${N} (phút|giờ)`)
    ?? says(said, `${N} (phút|giờ) trước (?:hạn|hạn chót)`)
  if (!ahead || !due) return undefined
  const span = number(ahead[1]!)! * (/^(?:hour|giờ)/u.test(ahead[2]!) ? HOUR : MINUTE)
  const when = Date.parse(due) - span
  return span > 0 && when > now ? when : undefined
}

/** They ask for it again some time, or say later. */
export const asksLater = (text: string): boolean => ASKED_LATER.test(plain(text)) || (THEN_AGAIN.test(plain(text)) && timeIn(text, 0) !== undefined)
const ONLY_LATER = /^(?:(?:no|nope|nah|oh|sorry|well|okay|ok|maybe) )*(?:not (?:just )?(?:yet|now|today|tonight)|not right now|later|(?:another|some other) (?:time|day)|để sau|lát nữa|khi khác)(?: (?:please|thanks|though|nhé|nha|đi))*$/u
/** "No, not yet.", "Later.": not now and nothing beside it, to a question of [options] none of which is a later itself. */
export const onlyLater = (text: string, options: string[]): boolean => ONLY_LATER.test(plain(text)) && !options.some((one) => /(?:^| )(?:later|yet|now|today|tonight|wait|time|day|sau|chờ|đợi)(?= |$)/u.test(plain(one)))
/** And until when that is: tomorrow where they spoke of the day, else in a while. */
export const onlyLaterAt = (text: string, now: number, aWhile: number): number => (/(?:^| )(?:today|tonight|day)(?= |$)/u.test(plain(text)) ? timeIn('tomorrow', now) : undefined) ?? now + aWhile
/** They want it brought to them again, at a time of theirs or in a while; undefined: they do not. [isOffered]: Chief had just
 *  offered to wait, so that a time alone says when. */
export function laterAt(text: string, now: number, aWhile: number, isOffered = false): number | undefined {
  // "No later than Monday" is a last day for it, and puts nothing off.
  if (/(?:^| )(?:no|not) later than /.test(plain(text))) return undefined
  if (!asksLater(text) && !(isOffered && timeIn(text, now) !== undefined)) return undefined
  const time = timeIn(text, now)
  return time !== undefined && time > now ? time : now + aWhile
}

const PUTS_OFF = /(?:^| )(?:later|not (?:now|today|yet|tonight|right now)|another (?:time|day)|some other (?:time|day)|busy|skip|postpone|delay|put (?:\p{L}+ ){1,5}off|hold (?:(?:it|that|this) )?off|remind|come back|when i (?:m|am|get|have)|after (?:lunch|dinner|work|the)|để sau|để đó|lát|hoãn|dời|khi khác|bận|chưa rảnh|nhắc|chút nữa|từ từ)(?= |$)/u
/** They said something of putting it off, or when. Without that no model puts anything off. */
export const putsOff = (text: string, now: number): boolean => PUTS_OFF.test(plain(text)) || timeIn(text, now) !== undefined

/** What is said to one who wants it brought back at [time]: when, as it was understood, and [what] by name, so that one heard wrong is heard. */
export const thenSaid = (time: number, now: number, tongue: Tongue, what = ''): string => { const when = whenSaid(time, now, tongue); return tongue === 'vi' ? `[cheerful] ${when.charAt(0).toUpperCase()}${when.slice(1)} sẽ hỏi lại${what && ` về ${what}`} nhé.` : `[cheerful] I will ask you ${what && `about ${what} `}${when}.` }

/** "Today at 2:05", "yesterday at 9", "on Monday at 9": when something was. */
export function wasSaid(time: number, now: number, tongue: Tongue): string {
  const then = new Date(time), days = Math.round((at(new Date(now), 0) - at(then, 0)) / (24 * HOUR)), hour = then.getHours(), minute = then.getMinutes()
  if (tongue === 'vi') {
    const clock = `${hour > 12 ? hour - 12 : hour} giờ${minute ? ` ${minute}` : ''} ${hour < 11 ? 'sáng' : hour < 14 ? 'trưa' : hour < 18 ? 'chiều' : 'tối'}`
    return days === 0 ? `lúc ${clock} nay` : days === 1 ? `lúc ${clock} qua` : days < 7 ? `lúc ${clock} ${DAYS_VI[then.getDay()]}` : `ngày ${then.getDate()} tháng ${then.getMonth() + 1}`
  }
  const clock = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''}${hour < 7 ? ' am' : ''}`, day = DAYS[then.getDay()], isLate = hour >= 18
  return days === 0 ? `${isLate ? 'tonight' : 'today'} at ${clock}` : days === 1 ? `${isLate ? 'last night' : 'yesterday'} at ${clock}` : days < 7 ? `on ${day[0].toUpperCase()}${day.slice(1)}${isLate ? ' night' : ''} at ${clock}` : `on ${then.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
}

/** "Tomorrow at 9", "tonight at 8", "in an hour": as a person says when. */
export function whenSaid(time: number, now: number, tongue: Tongue): string {
  const then = new Date(time), minutes = Math.round((time - now) / MINUTE), seconds = Math.round((time - now) / 1_000)
  if (seconds < 55) return tongue === 'vi' ? `${seconds} giây nữa` : `in ${seconds} seconds`
  if (minutes === 1 && tongue === 'en') return 'in a minute'
  // Of 47 minutes "in an hour" was said, and what had to be settled by then was not (2026-12-31).
  if (minutes <= 65) return tongue === 'vi' ? (minutes >= 55 ? 'một tiếng nữa' : `${Math.max(1, minutes)} phút nữa`) : minutes >= 55 ? 'in an hour' : `in ${minutes} minutes`
  return dateSaid(time, now, tongue)
}
/** The same by the clock alone, however near it is: "today at 4:14". */
export function dateSaid(time: number, now: number, tongue: Tongue): string {
  const then = new Date(time)
  const days = Math.round((at(then, 0) - at(new Date(now), 0)) / (24 * HOUR)), hour = then.getHours(), minute = then.getMinutes()
  if (tongue === 'vi') {
    const of = hour < 11 ? 'sáng' : hour < 14 ? 'trưa' : hour < 18 ? 'chiều' : 'tối', clock = `${hour > 12 ? hour - 12 : hour} giờ${minute ? ` ${minute}` : ''}`
    return days === 0 ? `${clock} ${of} nay` : days === 1 ? `${clock} ${of} mai` : days < 7 ? `${clock} ${of} ${DAYS_VI[then.getDay()]}` : `ngày ${then.getDate()} tháng ${then.getMonth() + 1}${days > 180 ? ` năm ${then.getFullYear()}` : ''}`
  }
  // "Tomorrow at 5" is said of the afternoon.
  const clock = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''}${hour < 7 ? ' am' : ''}`
  if (days === 0) return hour >= 18 ? `tonight at ${clock}` : `today at ${clock}`
  if (days === 1) return hour >= 18 ? `tomorrow night at ${clock}` : `tomorrow at ${clock}`
  const day = DAYS[then.getDay()]
  // "On Saturday at 9" was said of the evening too.
  return days < 7 ? `on ${day[0].toUpperCase()}${day.slice(1)}${hour >= 18 ? ' night' : ''} at ${clock}` : `on ${then.toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(days > 180 && { year: 'numeric' }) })}`
}

/** "4:14 pm", "9 am tomorrow", "Friday at 9 am": with its half of the day, as one says a time that counts. No dots: a sentence would end there. */
export const clockSaid = (time: number, now: number, tongue: Tongue): string => {
  const said = dateSaid(time, now, tongue), half = new Date(time).getHours() < 12 ? 'am' : 'pm'
  if (tongue === 'vi') return said.replace(/ nay$/u, '')
  return said.replace(/(?<=at )(\d{1,2}(?::\d{2})?)$/u, `$1 ${half}`).replace(/^(?:today|tonight) at |^on /u, '').replace(/ night(?= at )/u, '').replace(/^(tomorrow) at (.+)$/u, '$2 $1')
}
/** "At 4:14 pm", "on Friday at 9 am". */
export const atSaid = (clock: string, tongue: Tongue): string => (tongue === 'vi' ? `${/^\d/u.test(clock) ? 'lúc ' : ''}${clock}` : `${/^\d/u.test(clock) ? 'at' : 'on'} ${clock}`)

/** What may stand around a wish to be reminded: a time, and small words. */
const AROUND = '(?:after (?:breakfast|lunch|dinner|work)|sau (?:khi ăn|bữa|giờ)(?: (?:sáng|trưa|tối|làm))?|please|chief|ok|okay|hey|and|also|just|can|could|will|would|you|i|need|want|to|at|in|on|by|for|around|about|half|past|quarter|an?|the|this|next|later|minutes?|hours?|days?|weeks?|morning|afternoon|evening|noon|midnight|night|today|tonight|tomorrow|am|pm|o|clock|(?:sun|mon|tues|wednes|thurs|fri|satur)days?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|\\d+'
  + '|nhớ|nhé|nha|nhá|đi|với|giúp|giùm|dùm|cái|ơi|em|dạ|à|ờ|ừ|nửa|phút|giờ|tiếng|ngày|tuần|nữa|sau|sáng|trưa|chiều|tối|đêm|khuya|mai|mốt|hôm|nay|kia|thứ|chủ|nhật|lát|tí|chút|xíu|đến|tới|khi|lúc|vào|tầm|khoảng|đúng|rưỡi|kém|một|hai|ba|bốn|tư|năm|sáu|bảy|tám|chín|mười|mươi|lăm)'
/** "Một tiếng nữa nhắc anh nhé", "at two ask me again": the time first, and nothing named that it is of. */
const THEN_AGAIN = new RegExp(`^(?:${AROUND} )+(?:remind (?:me|us)(?: again)?|ask (?:me )?again|(?:nhắc|hỏi)(?: lại)?(?: (?:anh|chị|mình|tôi|em|tui))?(?: lại)?)(?: ${AROUND})*$`, 'u')
const REMINDS = new RegExp(`^(?<before>(?:${AROUND} )*)(?:(?:remind|wake) (?:me|us)(?: up)?|(?:set|start|give|need|want) (?:me |up )*(?:an?|another) (?:${AROUND} )*(?<clock>reminder|alarm|timer)|(?:nhắc|nhắc nhở) (?:lại )?(?:cho )?(?:anh|chị|mình|tôi|em|tui)|(?<wakes>gọi (?:anh|chị|mình|tôi|em|tui) dậy|đánh thức (?:anh|chị|mình|tôi|em|tui)|(?:đặt|hẹn) (?:cái )?(?:báo thức|nhắc hẹn|hẹn giờ)))(?= |$)(?<rest>.*)$`, 'u')
const ONLY_AROUND = new RegExp(`^(?:${AROUND}(?: |$))*$`, 'u')
/** "Remind me about the lamp at six", "remind me to answer Docs at six", "sáu giờ nhắc anh vụ cái đèn": of what, in their words, with the time in them. Not what somebody did or said, nor an
 *  order beside it. */
const IS_BUSY = /^(?:(?:i m|i am) (?:\S+ )?busy(?: (?:now|right now|so))?|not now|(?:(?:anh|chị|em|tôi|mình|tui) )?(?:đang )?bận(?: rồi| quá| lắm)?) /u
const REMIND_OF = new RegExp(`^(?<before>(?:${AROUND} )*)(?:remind me|ask me|bring (?:me )?back|nhắc(?: lại)?(?: (?:anh|chị|mình|tôi|em|tui))?|hỏi lại(?: (?:anh|chị|mình|tôi|em|tui))?) (?:(?!about |of |to |về |vụ |chuyện |câu |trả )${AROUND} )*(?:(?:again )?(?:about|of)|to (?:answer|reply to|get back to|respond to|decide(?: on| about)?)|về|(?:về )?(?:vụ|chuyện|câu hỏi)|(?:để )?trả lời)(?= ) (?!what |how |why |who |when |whether |if |cái gì|việc gì)(?<of>.+)$`, 'u')
export function remindsAbout(text: string): string | undefined {
  // What is said in another sentence is no part of it: an answer or an order there is not lost.
  const whole = text.replace(/(?<=\d\s?)([ap])\.\s?m\b\.?/giu, '$1m'), parts = whole.split(/[.!?;…]+\s+/u).map(plain).filter((one) => !ONLY_AROUND.test(one))
  return parts.length > 1 ? undefined : REMIND_OF.exec(plain(whole).replace(IS_BUSY, ''))?.groups?.of
}
const OF_IT = new Set('again question questions decision choice answer pick thing one ones matter issue s waits waiting is câu hỏi chuyện việc vụ của cái quyết định trả lời mới'.split(' '))
/** Whether [of] names nothing but [its] things, a time and small words: "the meeting with Tower", "Tower at six and stop the build" and "what Tower wrote" say more. */
export const isOnlyOf = (of: string, its: string): boolean => {
  const known = new Set(plain(its).split(' ').flatMap((word) => [word, `${word}s`]))
  return of.replace(new RegExp(`(?<= |^)${AROUND}(?= |$)`, 'gu'), ' ').split(' ').every((word) => word === '' || /^\d+$/u.test(word) || /^(?:zero|oh?|không|[ap]m?|m)$/u.test(word) || OF_IT.has(word) || known.has(word))
}

/** They want to be reminded of something: of what, and '' where they say only when. "Remind me what Docs did", "remind me about the lamp" and "remind me when
 *  Docs is done" want to be told. */
export function remindsOf(text: string): string | undefined {
  // "Remind me at two. I have a client here.": the second is why, and not of what.
  const parts = text.split(/[.!?;…]+\s+/u).map(plain), said = parts.find((one) => !ONLY_AROUND.test(one)) ?? parts.join(' '), { before = '', clock, wakes, rest = '' } = REMINDS.exec(said)?.groups ?? {}
  if (!REMINDS.test(said) || /^ (?:what|who|whose|how|why|where|which|whether|when|if|of|xem|nghe|biết|về việc gì|khi (?!nào))(?= |$)/u.test(rest)) return undefined
  // A timer on a page is work of an agent's.
  if ((clock || wakes) && /^ (?:on|onto|into|of|from|with|trên|ở|trong|của|vào|cho (?!anh|chị|mình|tôi|em))/u.test(rest)) return undefined
  if (clock || wakes || /(?:^| )wake (?:me|us)(?= |$)/u.test(said)) return clock ?? wakes ?? 'wake'
  const left = rest.replace(new RegExp(`(?<= |^)${AROUND}(?= |$)`, 'gu'), ' ').replace(/(?:^| )(?:again|it|this|that|lại|nó|việc đó|việc này)(?= |$)/gu, ' ').replace(/\s+/gu, ' ').trim()
  // "Remind me about the lamp", with no time, is a wish to hear of it.
  if (left && !before.trim() && /^ (?:about|về|vụ|chuyện|cái|lại)(?= )/u.test(rest) && !new RegExp(` (?:at|in|on|tomorrow|tonight|lúc|sau|mai|nữa)(?= |$)`, 'u').test(rest)) return undefined
  return left
}
