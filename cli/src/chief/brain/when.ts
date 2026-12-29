/**
 * A time in their words: "tomorrow at nine", "in an hour", "after lunch", "mai 9 giờ". Read here and not by a model, which gave
 * the tool times that were no times (2026-12-29): "ask me again tomorrow at nine" was refused, and nothing was put off.
 */
import { plain, type Tongue } from './heard.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const NUMBERS = new Map(['zero không', 'one a an một', 'two hai', 'three ba', 'four bốn', 'five năm', 'six sáu', 'seven bảy', 'eight tám', 'nine chín', 'ten mười', 'eleven', 'twelve'].flatMap((words, n) => words.split(' ').map((word): [string, number] => [word, n])))
const number = (word: string): number | undefined => (/^\d+$/.test(word) ? Number(word) : NUMBERS.get(word))
const N = '(\\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)'
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAYS_VI = ['chủ nhật', 'thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy']

const at = (day: Date, hour: number, minute = 0): number => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
const plus = (now: number, days: number): Date => { const day = new Date(now); day.setDate(day.getDate() + days); return day }
/** [text] holds one of [words] whole. */
const says = (text: string, words: string): RegExpExecArray | null => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').exec(text)

/** The time that [text] names, or undefined. */
export function timeIn(text: string, now: number): number | undefined {
  const iso = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/.exec(text)
  if (iso) { const time = new Date(iso[0].length === 10 ? `${iso[0]}T09:00` : iso[0].replace(' ', 'T')).getTime(); return Number.isNaN(time) ? undefined : time }
  // "9:30" and "9.30" keep their minutes when the marks go.
  const said = plain(text.replace(/(\d{1,2})[:.h](\d{2})\b/g, '$1 giờ $2'))

  const span = says(said, `in (?:about )?${N} (minutes?|mins?|hours?|days?|weeks?)`) ?? says(said, `${N} (phút|tiếng|giờ|ngày|tuần) nữa`)
  if (span) return now + (number(span[1]) ?? 1) * (/^(?:min|phút)/.test(span[2]) ? MINUTE : /^(?:hour|tiếng|giờ)/.test(span[2]) ? HOUR : /^(?:day|ngày)/.test(span[2]) ? 24 * HOUR : 7 * 24 * HOUR)
  if (says(said, 'in half an hour|nửa tiếng nữa')) return now + 30 * MINUTE
  if (says(said, 'in a (?:few minutes|moment|minute)|vài phút nữa')) return now + 10 * MINUTE
  if (says(said, 'in a (?:bit|while|little)|a bit later|later today|lát nữa|chút nữa|tí nữa')) return now + HOUR

  const dayOf = (): { day: Date; isToday: boolean; isNamed: boolean } => {
    if (says(said, 'the day after tomorrow|ngày kia|ngày mốt|mốt')) return { day: plus(now, 2), isToday: false, isNamed: true }
    if (says(said, 'tomorrow|ngày mai|sáng mai|trưa mai|chiều mai|tối mai|mai')) return { day: plus(now, 1), isToday: false, isNamed: true }
    if (says(said, 'next week|tuần sau|tuần tới')) return { day: plus(now, ((8 - new Date(now).getDay()) % 7) || 7), isToday: false, isNamed: true }
    const nth = DAYS.findIndex((day, i) => says(said, `${day}|${DAYS_VI[i]}`))
    if (nth >= 0) return { day: plus(now, (nth - new Date(now).getDay() + 7) % 7 || 7), isToday: false, isNamed: true }
    return { day: new Date(now), isToday: true, isNamed: says(said, 'today|tonight|this (?:morning|noon|afternoon|evening)|hôm nay|sáng nay|trưa nay|chiều nay|tối nay|đêm nay') !== null }
  }
  const { day, isToday, isNamed } = dayOf()
  const part = says(said, 'morning|sáng') ? 9 : says(said, 'noon|midday|trưa') ? 12 : says(said, 'afternoon|chiều') ? 15 : says(said, 'evening|tonight|night|tối|đêm') ? 20 : undefined
  const clock = says(said, `(?:at|around|about|by|lúc|khoảng) ${N}(?: (?:giờ|oclock|o clock))?(?: (thirty|fifteen|forty five|rưỡi|\\d{2}))?(?: (am|pm|a m|p m))?`) ?? says(said, `${N} (?:giờ|h|oclock|o clock)(?: (rưỡi|\\d{2}))?(?: (am|pm))?`) ?? says(said, '(\\d{1,2})()(?: )?(am|pm)')
  if (clock) {
    const hour = number(clock[1])!, minute = { thirty: 30, rưỡi: 30, fifteen: 15, 'forty five': 45 }[clock[2] ?? ''] ?? (clock[2] ? Number(clock[2]) : 0)
    if (hour > 23 || minute > 59) return undefined
    const half = clock[3]?.replace(' ', '')
    // "At nine" is in the morning, "at three" in the afternoon, and tonight's nine is in the evening.
    const isLate = half === 'pm' || (half !== 'am' && part !== undefined && part >= 12) || (half === undefined && part === undefined && hour >= 1 && hour < 7)
    const time = at(day, isLate && hour < 12 ? hour + 12 : half === 'am' && hour === 12 ? 0 : hour, minute)
    if (!isToday || time > now) return time
    // Of today and over: the other half of the day, else tomorrow.
    return hour <= 12 && !half && time + 12 * HOUR > now && time + 12 * HOUR < at(plus(now, 1), 0) ? time + 12 * HOUR : isNamed ? undefined : time + 24 * HOUR
  }
  const after = says(said, 'after lunch|sau (?:bữa trưa|khi ăn trưa|ăn trưa)|ăn trưa xong') ? 13.5 : says(said, 'after (?:dinner|supper)|sau (?:bữa tối|ăn tối)|ăn tối xong') ? 20 : says(said, 'after work|(?:the )?end of (?:the )?day|cuối ngày|sau giờ làm') ? 18 : undefined
  const hour = after ?? part
  if (hour === undefined && !(isNamed && !isToday)) return undefined
  const time = at(day, Math.floor(hour ?? 9), hour === 13.5 ? 30 : 0)
  // Tonight, and it is night already: in an hour. After lunch, and that is over: tomorrow's.
  return !isToday || time > now ? time : isNamed ? now + HOUR : time + 24 * HOUR
}

const ASKED_LATER = /^(?:(?:ok|okay|no|nope|not now|hmm|well|please|yeah|just|maybe|can you|could you|chief|ừ|thôi|không) )*(?:ask (?:me |us )?(?:again|about (?:it|this|that)|later|this|that)|ask me(?= )|remind me|bring (?:it|this|that) (?:back|up)|come back (?:to|with) (?:it|this|that|me)|get back to me|(?:let s )?(?:talk about|discuss|decide|look at) (?:it|this|that)|(?:put|push) (?:it|this|that) off|(?:i ll )?(?:decide|think about it|answer|tell you)(?= (?:later|tomorrow|tonight|in |after |at |on |next ))|later|not now|another time|hỏi lại|hỏi (?:anh|em|chị|tôi|mình|lại)|nhắc(?: lại)?(?: (?:anh|em|chị|tôi|mình))?|để sau|lát nữa|chút nữa|khi khác|hoãn)(?= |$)/u
/** They want it brought to them again, at a time of theirs or in a while; undefined: they do not. [isOffered]: Chief had just
 *  offered to wait, so that a time alone says when. */
export function laterAt(text: string, now: number, aWhile: number, isOffered = false): number | undefined {
  if (!ASKED_LATER.test(plain(text)) && !(isOffered && timeIn(text, now) !== undefined)) return undefined
  const time = timeIn(text, now)
  return time !== undefined && time > now ? time : now + aWhile
}

const PUTS_OFF = /(?:^| )(?:later|not (?:now|today|yet|tonight|right now)|another (?:time|day)|some other (?:time|day)|busy|skip|postpone|delay|put (?:\p{L}+ ){1,5}off|hold (?:(?:it|that|this) )?off|remind|come back|when i (?:m|am|get|have)|after (?:lunch|dinner|work|the)|để sau|để đó|lát|hoãn|dời|khi khác|bận|chưa rảnh|nhắc|chút nữa|từ từ)(?= |$)/u
/** They said something of putting it off, or when. Without that no model puts anything off. */
export const putsOff = (text: string, now: number): boolean => PUTS_OFF.test(plain(text)) || timeIn(text, now) !== undefined

/** "Tomorrow at 9", "tonight at 8", "in an hour": as a person says when. */
export function whenSaid(time: number, now: number, tongue: Tongue): string {
  const then = new Date(time), minutes = Math.round((time - now) / MINUTE)
  if (minutes < 90) return tongue === 'vi' ? (minutes >= 45 ? 'một tiếng nữa' : `${Math.max(1, minutes)} phút nữa`) : minutes >= 45 ? 'in an hour' : `in ${Math.max(1, minutes)} minutes`
  const days = Math.round((at(then, 0) - at(new Date(now), 0)) / (24 * HOUR)), hour = then.getHours(), minute = then.getMinutes()
  if (tongue === 'vi') {
    const of = hour < 11 ? 'sáng' : hour < 14 ? 'trưa' : hour < 18 ? 'chiều' : 'tối', clock = `${hour > 12 ? hour - 12 : hour} giờ${minute ? ` ${minute}` : ''}`
    return days === 0 ? `${clock} ${of} nay` : days === 1 ? `${clock} ${of} mai` : days < 7 ? `${clock} ${of} ${DAYS_VI[then.getDay()]}` : `ngày ${then.getDate()} tháng ${then.getMonth() + 1}`
  }
  const clock = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''}`
  if (days === 0) return hour >= 18 ? `tonight at ${clock}` : `today at ${clock}`
  if (days === 1) return hour >= 18 ? `tomorrow night at ${clock}` : `tomorrow at ${clock}`
  const day = DAYS[then.getDay()]
  return days < 7 ? `on ${day[0].toUpperCase()}${day.slice(1)} at ${clock}` : `on ${then.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
}
