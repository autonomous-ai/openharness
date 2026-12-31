/**
 * How long they have for a question, and when Chief asks it again, are two times. The first is the agent's, and nobody here moves it; the second is Chief's own reminder. "How long do I have to
 * decide?" was taken for a wish to wait: it was put off past the agent's time, that new hour was told as the agent's, and at "Who changed it?" they heard that they had (2026-12-31).
 */
import type { Decision } from '../types.js'
import { plain, saysWhen, type Tongue } from './heard.js'
import { wantsTime } from './time.js'
import { clocksIn, namesDay } from './sound.js'
import { defaultIn, promised } from './still.js'
import { asksLater, atSaid, clockSaid, dueBy, namesToday, timeIn, whenSaid } from './when.js'
import { led } from './words.js'

const LED = `^${led(['sounds', 'joins', 'calls', 'okays'])}`
/** They ask why, how long or whether, whatever word of time is in it. "What about later?" and "is it okay if we wait?" want it. */
const ASKS = new RegExp(`${LED}(?:how (?!about)|what (?!about |if we )|what$|why(?! don t (?:we|you))(?= |$)|who |whose |which |where |when (?=(?:do|does|did|is|are|s|will|must|should|can|would) )|(?:do|am|have) (?=(?:i|we|you|they) )(?!you mind)|(?:does|did|is|are|was|were|has|had|must|should) (?!.*(?:ok|okay|fine|all right|alright|work|works|mind)(?: |$)))`, 'u')
const ASKS_VI = /(?:^| )(?:bao lâu|bao nhiêu|mấy giờ|mấy phút|mấy tiếng|tại sao|vì sao|sao (?:phải|không|lại|cần)|có sao)(?= |$)|^sao |^(?:(?:bộ|vậy|thế|mà) )*(?:có|phải|còn|đã) (?!.*được (?:không|chưa)$).*(?:không|chưa)$/u
/** Whether it may wait: "Can this wait until Friday?", "I wonder if that can wait.". "Can we do it later?" and "Can you ask me again tonight?" want it. */
const THING = '(?!(?:i|we|you) )(?:[^ ]+ ){1,4}?', MAY_WAIT = new RegExp(`${LED}(?:do you think |does that mean )?(?:can|could|may|will|would) (?:not )?${THING}(?:wait|keep|hold)(?= |$)`, 'u')
const WONDERS = new RegExp(`${LED}(?:i (?:just |do |really )*wonder|i (?:m|am|was) (?:just )?wondering|do you (?:know|think)|any idea) (?:(?:if|whether) (?!(?:i|we|you) )|(?=(?:how|what|why|when|which|who|it|that|this) ))|(?:(?:i m )?not sure |(?:i )?don t know )?(?:if|whether) ${THING}(?:can|could|may|will) (?:wait|keep|hold)(?= |$)`, 'u')
const MAY_WAIT_VI = /^(?:(?:vậy|thế|mà|liệu|không biết|chẳng biết) )*(?:(?:cái|việc|chuyện|câu|vụ) (?:này|đó|kia|ấy)|nó) .*(?:chờ|đợi|để).* được (?:không|chưa|ko|hông)$/u
/** Nothing but a time, asked: "Tonight?". What it is to is not said, and all that waited was put off by it. */
const ONLY_TIME = /^(?:(?:in|after) )?(?:an?|half an|[^ ]+) (?:minutes?|hours?|days?|weeks?)(?: from now)?$|^(?:this |tomorrow )?afternoon$|^(?:trưa|chiều) (?:nay|mai)$|^[^ ]+ (?:phút|tiếng|giờ|ngày|tuần) nữa$/u
const onlyTime = (one: string): boolean => { const said = one.replace(/(?:[\s,]+(?:hả|à|ư|nhỉ|right|yeah))?[\s?!.]*$/iu, ''); return /\?\s*$/u.test(one) && (saysWhen(said) || ONLY_TIME.test(plain(said))) }
const asks = (one: string): boolean => [ASKS, ASKS_VI, MAY_WAIT, WONDERS, MAY_WAIT_VI].some((way) => way.test(plain(one))) || onlyTime(one)
/** Chief had asked them when: a time is the answer to that, however it is said. */
const ASKED_WHEN = /(?:what time|when (?:should|shall|do|would)|how long|until when|mấy giờ|khi nào|lúc nào|bao lâu|bao giờ)[^.?!]*\?\s*$/iu
/** All they do is ask: nothing is put off by that, whoever reads it so. "How long have I got? Ask me later." does both. [before]: what Chief had said. */
export function asksOnly(words: string, before = ''): boolean {
  const all = words.split(/(?<=[.!?…])\s+/u).filter((one) => plain(one) !== '')
  if (all.length === 1 && onlyTime(words) && ASKED_WHEN.test(before)) return false
  return all.some(asks) && !all.some((one) => !asks(one) && (asksLater(one) || wantsTime(one, { options: [], spoken: '' })))
}

const TO_ANSWER = '(?:decide|choose|answer|reply|respond|pick|settle|make up my mind|(?:make|give|take) (?:a|an|the|that|this|my) (?:decision|choice|answer))', ITS = '(?:(?:my|the|an|a|this|that|its|your) )?(?:answer|decision|reply|choice|response)', TIME = '(?:deadline|cut ?off|time limit|due (?:time|date))'
const LEFT = '(?:left|still|exactly|here|for (?:it|this|that)|on (?:it|this|that))'
const LONG = new RegExp(`${LED}(?:how (?:long|much (?:more )?time|many (?:more )?(?:minutes|hours)) (?:(?:do|have) (?:i|we)(?: still)?(?: have| got)?|is(?: there)?)(?: ${LEFT})*(?: (?:to|until i (?:have to|must)|before i (?:have to|must)) ${TO_ANSWER}(?: .*)?)?)$`, 'u')
const WHEN = new RegExp(`${LED}(?:(?:what time|when|by when|by what time|until when|how soon) (?:(?:do|must|should) (?:i|we) (?:(?:have|need) to |got to )?${TO_ANSWER}(?: .*)?|(?:does|did) (?:\\S+ ){1,3}?(?:need|want) (?:${ITS}|it|this|that)(?: by)?|(?:is|s) (?:it|this|that) due)|(?:what|when) (?:s|is|was) (?:the|its|their|that|\\S+(?: s)?) ${TIME}|what ${TIME} did (?:\\S+ ){1,4}(?:give|set|have)(?: (?:me|us))?|is there (?:a|any) ${TIME})$`, 'u')
const WHO = new RegExp(`${LED}(?:who (?:has |had )?(?:changed|moved|shifted|extended|pushed(?: back)?|put off|postponed) (?:the|that|this|its|my) ${TIME}|did (?:i|you|we|\\S+) (?:change|move|shift|extend|push|put off|postpone) (?:the|that|this|its|my) ${TIME}|(?:has|was|is) (?:the|that|this|its|my) ${TIME} (?:been )?(?:changed|moved|shifted|extended|put off))$`, 'u')
const TO_VI = '(?:quyết(?: định)?|trả lời|chọn|chốt|nghĩ)', LONG_VI = new RegExp(`^(?:(?:anh|em|chị|tôi|mình|vậy|thế|mà|giờ) )*(?:còn|có|được) (?:được )?(?:bao lâu|bao nhiêu (?:thời gian|phút|tiếng|lâu)|mấy (?:phút|tiếng))(?: nữa)?(?: (?:để|thì phải|là phải|mới phải) ${TO_VI}(?: .*)?)?$`, 'u')
const WHEN_VI = new RegExp(`^(?:(?:anh|em|chị|tôi|mình|vậy|thế|mà) )*(?:(?:trước |tới |đến )?(?:mấy giờ|khi nào|lúc nào|bao giờ|chừng nào) (?:thì |là )?(?:(?:anh|em|chị|tôi|mình) )?(?:phải|cần|hết hạn)(?: ${TO_VI}(?: .*)?)?|(?:cái )?hạn(?: chót)? (?:là |tới |đến )*(?:mấy giờ|khi nào|lúc nào|bao giờ)|(?:\\S+ ){1,3}cần (?:câu )?trả lời (?:lúc |trước )?(?:mấy giờ|khi nào|lúc nào))$`, 'u')
const WHO_VI = /^(?:(?:vậy|thế|mà) )*ai (?:đã )?(?:đổi|dời|hoãn|thay đổi|lùi) (?:cái )?(?:hạn|giờ hạn)(?: chót)?(?: (?:đó|này|vậy|thế))*$/u
export type OfDeadline = 'long' | 'when' | 'who'
/** They ask how long they have, until when, or who moved that. */
export function asksDeadline(words: string): OfDeadline | undefined {
  const said = plain(words)
  return LONG.test(said) || LONG_VI.test(said) ? 'long' : WHEN.test(said) || WHEN_VI.test(said) ? 'when' : WHO.test(said) || WHO_VI.test(said) ? 'who' : undefined
}

/** "Who changed it?", right after Chief spoke of when that is needed, or asked again. */
export const spokeOfTime = (before: string): boolean => /needs your answer |deadline|ask (?:you )?(?:again|before)|remind you|has to be settled|hạn |hỏi lại|nhắc/iu.test(before)
export const asksWho = (words: string): boolean => /^(?:(?:and|so|but|wait|vậy|thế|mà) )*(?:who (?:has )?(?:changed|moved|shifted|pushed|put) (?:it|that|this)(?: (?:back|off))?|did i (?:change|move|put) (?:it|that)(?: off)?|ai (?:đã )?(?:đổi|dời|hoãn|lùi)(?: (?:nó|cái đó|giờ|lại|vậy|thế|đó))*)$/u.test(plain(words))

const MINUTE = 60_000
const longSaid = (minutes: number, tongue: Tongue): string => {
  const vi = tongue === 'vi'
  if (minutes < 60) return vi ? `${Math.max(1, minutes)} phút` : minutes <= 1 ? 'a minute' : `${minutes} minutes`
  if (minutes < 118) { const rest = Math.round((minutes - 60) / 5) * 5; if (rest === 30) return vi ? 'một tiếng rưỡi' : 'an hour and a half'; return `${vi ? 'một tiếng' : 'an hour'}${rest ? (vi ? ` ${rest} phút` : ` and ${rest} minutes`) : ''}` }
  const halves = Math.round(minutes / 30), hours = Math.floor(halves / 2), isHalf = halves % 2 === 1
  return vi ? `${hours} tiếng${isHalf ? ' rưỡi' : ''}` : `${hours}${isHalf ? ' and a half' : ''} hours`
}
/** One of that day that was over as it was asked is no time to come: by its clock it would be tomorrow's. */
const later = (said: string, from: number): number | undefined => { const due = dueBy(said, new Date(from).toISOString()), time = due !== undefined ? Date.parse(due) : namesDay(said) && !namesToday(said, from) ? timeIn(`at ${said}`, from) : undefined; return time !== undefined && time > from ? time : undefined }
/** What its agent does by itself then, and until when they can say otherwise. */
const doesSaid = (does: string, name: string, time: string, vi: boolean): string => (vi ? `${name} sẽ ${does} ${atSaid(time, 'vi')} nếu chưa nghe trả lời.` : `${name} will ${does} ${atSaid(time, 'en')} unless you say otherwise.`)
/** The answer to that. The agent's time is only ever the agent's, and Chief's own reminder is said as Chief's. [before]: what Chief had just said, as nothing is heard twice running. */
export function deadlineSaid(of: OfDeadline, d: Timed, name: string, now: number, tongue: Tongue, before = ''): string {
  const [said, shorter] = bothSaid(of, d, name, now, tongue)
  return `[calm] ${plain(before).includes(plain(said)) ? shorter : said}`
}
type Timed = Pick<Decision, 'due' | 'how' | 'until' | 'isSet' | 'facts' | 'saw' | 't'>
function itselfOf(d: Timed, name: string, tongue: Tongue): { timesOf: (fact: string) => number[]; itself?: { does: string; time: number } } {
  const from = Date.parse(d.saw?.at ?? d.t), timesOf = (fact: string): number[] => { const all = clocksIn(fact); return all.length === 1 ? [later(all[0]!, from) ?? []].flat() : [] }
  // What its agent does by itself at a time is the time by which they have to answer. Of two such times nobody knows which, and a mere default is that only where the record has its time.
  const acts = d.facts.flatMap((fact) => timesOf(fact).flatMap((time) => { const does = promised(fact, name) ?? (d.due === undefined ? undefined : defaultIn(fact) && `${tongue === 'vi' ? 'lấy' : 'take'} ${defaultIn(fact)}`); return does === undefined ? [] : [{ does, time }] }))
  const itself = d.due === undefined ? (new Set(acts.map(({ time }) => time)).size === 1 ? acts[0] : undefined) : acts.find(({ does, time }) => does && Math.abs(time - Date.parse(d.due!)) < MINUTE)
  return { timesOf, ...(itself && { itself }) }
}
/** Whether [before], what Chief said last, named the time that [d] is needed by: "Who changed it?" is of that then. */
export function namesDue(d: Timed, name: string, now: number, tongue: Tongue, before: string): boolean {
  const due = d.due === undefined ? itselfOf(d, name, tongue).itself?.time : Date.parse(d.due)
  return due !== undefined && ` ${plain(before)} `.includes(` ${plain(clockSaid(due, now, tongue))} `)
}
/** Whether [before] was the answer about the time of [d]: what they ask next about that time is of it too, though no word of its question was in it. */
export const saidTimeOf = (d: Timed, name: string, now: number, tongue: Tongue, before: string): boolean =>
  namesDue(d, name, now, tongue, before) || (['when', 'who'] as const).some((of) => bothSaid(of, d, name, now, tongue).some((one) => plain(before).includes(plain(one))))
/** In full, and in other words where they have just heard that. */
function bothSaid(of: OfDeadline, d: Timed, name: string, now: number, tongue: Tongue): [string, string] {
  const { timesOf, itself } = itselfOf(d, name, tongue)
  const vi = tongue === 'vi', due = d.due === undefined ? itself?.time : Date.parse(d.due), its = `${name}${/s$/iu.test(name) ? "'" : "'s"}`
  if (due === undefined) {
    // What Chief does not know it never says is not so: its agent had named one, and they heard twice that there was none (2026-12-31).
    const times = new Set(d.facts.flatMap(timesOf))
    if (times.size !== 1) return vi ? [`Chưa thấy ${name} nói hạn trả lời.`, `Vẫn chưa có hạn nào từ ${name}.`] : [`I haven't seen a deadline from ${name}.`, `Still none from ${name}.`]
    const named = clockSaid([...times][0]!, now, tongue)
    return vi ? [`${name} có nhắc ${named}. Chưa chắc đó là hạn trả lời.`, `Chỉ biết ${name} nhắc ${named}.`] : [`${name} mentioned ${named}. I'm not sure that's the deadline.`, `${named} is all I have from ${name}.`]
  }
  const time = clockSaid(due, now, tongue)
  if (due <= now) return vi ? [`Đã quá hạn ${time} của ${name}.`, `Hạn là ${time}, qua rồi.`] : [`${its} ${time} deadline has passed.`, `It was ${time}, and that's over.`]
  if (of === 'who') {
    const again = d.how === 'later' && d.until !== undefined && Date.parse(d.until) > now ? clockSaid(Date.parse(d.until), now, tongue) : undefined
    // The time was Chief's own choice: it says that it was Chief.
    if (again && !d.isSet) return vi ? [`Chief dời giờ nhắc sang ${again}. Hạn trả lời ${name} vẫn là ${time}.`, `Hạn vẫn là ${time}. Chief chỉ dời giờ nhắc.`] : [`I moved my reminder to ${again}. ${its} deadline is still ${time}.`, `Still ${time}. I only moved my reminder.`]
    if (again) return vi ? [`Chỉ giờ nhắc thay đổi. Chief sẽ hỏi lại ${atSaid(again, 'vi')}. Hạn trả lời ${name} vẫn là ${time}.`, `Hạn vẫn là ${time}. Chỉ giờ nhắc thay đổi.`] : [`Only the reminder changed. I'll ask again ${atSaid(again, 'en')}. ${its} deadline is still ${time}.`, `Still ${time}. Only the reminder changed.`]
    return vi ? [`Chưa ai đổi. Vẫn là ${time}.`, `Hạn vẫn vậy, ${time}.`] : [`Nobody changed it. It's still ${time}.`, `Still ${time}.`]
  }
  const isToday = new Date(due).toDateString() === new Date(now).toDateString()
  const left = of === 'long' && isToday ? `${vi ? 'Còn khoảng' : 'About'} ${longSaid(Math.round((due - now) / MINUTE), tongue)}` : '', does = itself?.does ? doesSaid(itself.does, name, time, vi) : needsSaid(name, time, vi)
  return left ? [`${left}. ${does}`, `${left}, ${vi ? 'tới' : 'until'} ${time}.`] : [does, `${vi ? 'Trước' : 'By'} ${time}.`]
}
const needsSaid = (name: string, time: string, vi: boolean): string => (vi ? `Hạn trả lời ${name} là ${time}.` : `${name} needs your answer by ${time}.`)
/** Its own time, in one sentence, where that is sooner than they want it. */
export const dueSaid = (due: number, name: string, now: number, tongue: Tongue): string => (tongue === 'vi' ? `[calm] Hạn trả lời ${name} là ${whenSaid(due, now, tongue)}, nên trước đó sẽ hỏi lại nhé.` : `[calm] ${name} needs your answer ${whenSaid(due, now, tongue)}, so I'll ask you before that.`)
/** The time they named for a reminder is past the agent's own: they hear both, and when Chief asks. */
export const tooLateSaid = ({ theirs, due, until }: { theirs: number; due: number; until: number }, name: string, now: number, tongue: Tongue): string => {
  const [late, time, again] = [theirs, due, until].map((one) => clockSaid(one, now, tongue)) as [string, string, string]
  return tongue === 'vi' ? `[calm] ${late.charAt(0).toUpperCase()}${late.slice(1)} thì muộn quá. ${needsSaid(name, time, true)} Chief sẽ nhắc ${atSaid(again, 'vi')}.` : `[calm] ${late} would be too late. ${needsSaid(name, time, false)} I'll remind you ${atSaid(again, 'en')}.`
}
