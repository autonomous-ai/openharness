import type { Decision } from '../../types.js'
import { plain, saysNot, shares, type Tongue } from '../heard.js'
import { stamp } from '../page.js'
import type { Lasts } from '../effect.js'
import { lastingOfAct } from '../lasting.js'
import type { Stands } from '../brief.js'
import { holdsLimit } from '../second.js'
import { sentences } from '../speech.js'
import { atSaid, clockSaid, wasSaid } from '../when.js'
import { holdsBack } from '../words.js'

/** A look can copy a whole prompt. Keep only the person's own restriction where one sentence carries it. */
export function restriction(quote: string): string {
  const lines = sentences(quote)
  if (lines.length < 2) return quote
  const held = lines.filter((line) => saysNot(line) || holdsLimit(line) || holdsBack(plain(line)))
  return held.length === 1 ? held[0]! : quote
}

const times = (words: string): string[] => words.match(/\b\d{1,2}:\d{2}\b/g) ?? []

/** The clock of the confirmed act, never the time that had been promised. */
export function reportTime(d: Decision): string {
  const named = times(d.warning?.did ?? '')
  if (named.length === 1) return named[0]!
  return d.saw?.text && Number.isFinite(Date.parse(d.saw.at)) ? stamp(d.saw.at).slice(-5) : ''
}

/** Only the first two sentences come from the look. A question, or a different actor, cannot change what a yes does. */
function checked(name: string, warning: NonNullable<Decision['warning']>, when: string, tongue: Tongue): string | undefined {
  const { action, against, did, plan } = warning
  const first = warning.instruction?.split(/[;；\n]/u, 1)[0]
  const instruction = first && sentences(first)[0]?.replace(/\.?$/u, '.')
  if (!action || !instruction || !action.startsWith(name + ' ')) return
  const act = action.slice(name.length + 1)
  if (![act, instruction].every((line) => /^[^.!?\n]+\.$/u.test(line) && line.length <= 140)) return
  const vi = tongue === 'vi'
  if (vi ? !instruction.startsWith('Trước đó đã dặn ') : !instruction.startsWith('You said ')) return
  if (did ? /^(?:will|sẽ|is going to|is about to)\s/iu.test(act) : !/^(?:will|is about to|sẽ tự)\s/iu.test(act)) return
  if (/\b(?:you|your|they|them|we|must|should|won't|not|never)\b/iu.test(act) || /(?:^| )(?:anh|chị|em|tôi|bạn|mình|không|chưa)(?= )/iu.test(act)) return
  const said = did ?? plan
  const short = !did && instruction === 'You said not to.' && saysNot(against)
  if (!said || !shares(act.replace(/^is about to /u, '').replace(/\d+/g, ''), said) || (!short && !shares(instruction, against))) return
  const reported = did ? times(did) : []
  const expected = reported.length ? reported : when ? [when] : []
  if (times(instruction).length) return
  // A past-tense report can name the act without a clock. Only the confirming message can supply its time.
  if (did && expected.length === 1 && !times(act).length) {
    return action.slice(0, -1) + (vi ? ' lúc ' : ' at ') + expected[0] + '. ' + instruction
  }
  if (times(act).join() !== expected.join()) return
  return short ? action.slice(0, -1) + ', and you said not to.' : action + ' ' + instruction
}

const HALF_A_DAY = 12 * 60 * 60_000
/** The clock [when] with its day, where that is not today: what was planned for tomorrow at nine was said to be at nine. [near]: that time, or the moment it was told. */
export function onItsDay(when: string, near: string | undefined, now: number, wasDone: boolean, tongue: Tongue): string | undefined {
  if (!when || near === undefined) return undefined
  const [hour, minute] = when.split(':').map(Number) as [number, number], time = new Date(near)
  time.setHours(hour, minute, 0, 0)
  // Told of just after midnight it was the evening before. Of any other hour that is not there yet nobody knows the day.
  if (wasDone && time.getTime() > Date.parse(near)) {
    time.setDate(time.getDate() - 1)
    if (Date.parse(near) - time.getTime() > HALF_A_DAY) return undefined
  }
  if (time.toDateString() === new Date(now).toDateString()) return undefined
  return wasDone ? wasSaid(time.getTime(), now, tongue) : atSaid(clockSaid(time.getTime(), now, tongue), tongue)
}

const NAMES_DAY = /(?:^| )(?:today|tonight|tomorrow|yesterday|last night|this (?:morning|afternoon|evening)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|hôm (?:nay|qua|kia)|ngày|(?:sáng|trưa|chiều|tối|đêm) (?:nay|qua|mai)|mai|mốt|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)(?= |$)/u
const OTHER_THAN_AT = 'by|before|after|around|about|until|till|from|since|trước|sau|khoảng|tầm|tới|đến|từ|vào'
/** The act with [onDay] where its clock stands: "by 9 am tomorrow" where it was "by 09:00". One that names a day itself keeps its own words. */
function withDay(line: string, act: string, when: string, onDay: string): string {
  if (NAMES_DAY.test(plain(act))) return line
  return line.replace(new RegExp(`(?<= )(?:(at|lúc)|(${OTHER_THAN_AT})) ${when}(?!\\d)`, 'u'), (_, at: string | undefined, other: string) => at ? onDay : `${other} ${onDay.replace(/^(?:at|on|lúc) /u, '')}`)
}

export function warningSaid(d: Decision, name: string, tongue: Tongue, ask = false, now = Date.now()): string {
  const warning = d.warning!
  const { did, plan } = warning
  const against = restriction(warning.against)
  const vi = tongue === 'vi'
  const when = did ? reportTime(d) : d.due ? stamp(d.due).slice(-5) : ''
  const onDay = onItsDay(when, did ? d.saw?.at : d.due, now, did !== undefined, tongue)
  let words = checked(name, warning, when, tongue)
  if (words && onDay) words = withDay(words, warning.action ?? '', when, onDay)
  if (!words) {
    const source = did ?? plan ?? d.topic ?? d.question
    const time = !did && onDay && !NAMES_DAY.test(plain(source)) ? ` ${onDay}.` : !did && when && !source.includes(when) ? (vi ? ` lúc ${when}.` : ` at ${when}.`) : ''
    words = vi ? `${name} báo: “${source}”${time} Trước đó đã dặn: “${against}”` : `${name} says, “${source}”${time} You said, “${against}”`
  }
  if (vi) words = words.replace(/\b(\d{1,2}):(\d{2})\b/g, '$1 giờ $2')
  if (did) return words + ' ' + reportQuestion(name, tongue)
  if (!ask) return words
  return words + (vi ? ` Nhắn ${name} chờ nhé?` : ` Should I tell ${name} to wait?`)
}

/** The question and the offer must agree. Judge the agent's plan alone:
 * what they had forbidden, or a word invented by the look, cannot make a different act weighty. */
export async function warningOf(d: Decision, name: string, tongue: Tongue, lasts: Lasts | undefined, signal: AbortSignal, now = Date.now()): Promise<{ text: string; stands: Stands }> {
  const { did, plan } = d.warning!
  const named = plan !== undefined && lastingOfAct(plan) !== undefined
  const ask = !did && !!plan && (lasts ? await lasts({ chosen: plan, isNamed: named }, signal) !== false : named)
  const stands: Stands = did ? { tells: true, replyTo: d.id } : ask
    ? { offer: { agent: d.agent, words: tongue === 'vi' ? 'Chờ' : 'Wait', warning: d.id } }
    : { tells: true }
  return { text: warningSaid(d, name, tongue, ask, now), stands }
}

export const reportQuestion = (name: string, tongue: Tongue): string =>
  tongue === 'vi' ? `Giờ nhắn gì cho ${name}?` : `What should I tell ${name}?`
