/**
 * Whether a question to the person still waits, after more was said to its agent or by it. A later word is no answer by
 * itself: they wrote to an agent about two other things, it worked on, and its question waited an hour while Chief said
 * that nothing waits (2026-12-29).
 */
import { NONE_OF_THEM } from '../shared/saw.js'
import type { ChiefAgent, ChiefMessage, Decision, Reader } from '../types.js'
import { quoted, shown } from './describe.js'
import { content, plain, shares } from './heard.js'
import { stamp } from './page.js'
import { jsonIn } from './reason.js'
import { asDigits, clocksIn, dueToday, withoutDots } from './sound.js'

const THEIRS_CHARS = 2_000
const ITS_CHARS = 700
/** Of what was said since, so much is read at once. */
export const PART = 25
/** A question may wait for days while its agent works on. */
const SINCE = 20_000

/** All that was written after message [n] of an agent's, oldest first. [isFresh]: with what it writes at this moment. */
export const writtenSince = (reader: Pick<Reader, 'agent' | 'read'>, agent: string, n: number, isFresh = false): Promise<ChiefMessage[]> =>
  reader.read(agent, { after: n, ...(!isFresh && { before: (reader.agent(agent)?.last ?? n) + 1 }), limit: SINCE })

/** Whether nothing of [agent] runs any more, its turn being over. Of one in another app nobody can tell: the end of its turn is the end. Of one whose computer
 *  does not say now it is false. */
export const isQuiet = async (reader: Pick<Reader, 'runs'>, { id, app }: ChiefAgent): Promise<boolean> => {
  const runs = await reader.runs(id).catch(() => null)
  return runs === 0 || (runs === null && app !== undefined)
}

type Question = NonNullable<ChiefAgent['question']>
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
const rowsOf = (text: string): string[] => text.split('\n').map(flat).filter(Boolean)
/** [text] is [question] as a conversation keeps it (listen/history.ts `questionIn`): its words, be they in more lines there, and then a row for each choice
 *  and no other. A question of several has their words in as many rows, and its choices between them. */
function isWritten({ text: words, options }: Question, text: string): boolean {
  const but = (all: string[], last: string): string[] => (all.at(-1) === last ? all.slice(0, -1) : all)
  const rows = rowsOf(text), asked = rowsOf(words), choices = but(options.map(flat), NONE_OF_THEM)
  const end = rows.findIndex((_, i) => rows.slice(0, i + 1).join(' ') === flat(words)) + 1, rest = but(rows.slice(end), `- ${NONE_OF_THEM}`)
  if (end > 0 && flat(words) !== '') return rest.length === choices.length && choices.every((one, i) => rest[i] === `- ${one}` || rest[i]!.startsWith(`- ${one}: `))
  return asked.length > 1 && !options.length && rows[0] === asked[0] && asked.every((one) => rows.includes(one)) && rows.every((row) => row.startsWith('- ') || asked.includes(row))
}
/** All since [message], that one first. */
const from = (reader: Pick<Reader, 'read'>, agent: string, message: number): Promise<ChiefMessage[]> => reader.read(agent, { after: message - 1, limit: SINCE })
/** What [agent] asks on its screen, where its [message] is that very question: the last one written so. Read off its screen it may stand there once more,
 *  from its history, with what the agent had said just before it between the two. Any other is asked anew, be it in the same words. */
export async function shownIn(reader: Pick<Reader, 'read'>, agent: ChiefAgent | undefined, message: number): Promise<Question | undefined> {
  const { question } = agent ?? {}
  if (agent?.state !== 'asking' || !question || question.isLeave || !message) return undefined
  const [asked, ...since] = await from(reader, agent.id, message)
  if (asked?.n !== message || !isAskedIn(question, asked)) return undefined
  const at = since.findIndex((one) => isAskedIn(question, one)), isLast = !since.slice(at + 1).some((one) => isAskedIn(question, one))
  return at < 0 || (isLast && asked.onScreen && !since[at]!.onScreen && since.slice(0, at).every((one) => one.from === 'agent')) ? question : undefined
}
const isAskedIn = (question: Question, one: ChiefMessage): boolean => one.from === 'agent' && isWritten(question, one.text)
/** "Should I open it?" in its text is "Open it?" on its screen. */
const SHALL = /^(?:(?:so|and|now|ok|okay|please),? )*(?:(?:should|shall|can|may|could|do) (?:i|we)|(?:do|would) you (?:want|like) (?:me|us) to|(?:tôi|em|mình) (?:có nên|nên|có)) /u
/** Every sign counts: "C#" is not "C", nor "-5" "5". */
const asWords = (text: string): string => flat(text.normalize('NFC')).toLowerCase().replace(/[?!.…\s]+$/u, '').replace(SHALL, '')
/**
 * What [agent] asks on its screen, where it is what [d] asks in its [message]: an answer to [d] goes there. A "Yes" to a picture was picked for another
 * question of the same agent, which was to delete its pages (2026-12-30). Known by the question alone, as its conversation has it or as [d] does, and
 * never by [Decision.screen], which says when a decision is over: a wrong one there closes it late, and here it would answer for them. By its words
 * only where they say what it is of ("Shall I go ahead?" does not), and where nothing else was said there since.
 */
export async function onItsScreen(reader: Pick<Reader, 'read'>, agent: ChiefAgent | undefined, d: Pick<Decision, 'question'>, message: number): Promise<Question | undefined> {
  const { question } = agent ?? {}
  if (agent?.state !== 'asking' || !question || question.isLeave) return undefined
  const shown = await shownIn(reader, agent, message)
  if (shown || asWords(d.question) !== asWords(question.text) || new Set(content(asWords(d.question))).size < 2) return shown
  // Whatever was said between the two, by its agent or to it, may have made another matter of the same words.
  const [asked, ...since] = message ? await from(reader, agent.id, message) : []
  if (asked?.n !== message || isAskedIn(question, asked)) return undefined
  const at = since.findIndex((one) => isAskedIn(question, one)), isNext = at === 0 || !since.length
  return isNext && (at < 0 || await shownIn(reader, agent, since[at]!.n)) ? question : undefined
}

/** Whether its [message] was asked once more since, in the same words: what stands on its screen is that one then, however a screen cuts them. */
export async function isAskedAnew(reader: Pick<Reader, 'read'>, agent: ChiefAgent | undefined, message: number): Promise<boolean> {
  const { question } = agent ?? {}
  if (agent?.state !== 'asking' || !question || !message) return false
  const [asked, ...since] = await from(reader, agent.id, message)
  return asked?.n === message && since.some((one) => one.from === 'agent' && (flat(one.text) === flat(asked.text) || isAskedIn(question, one)))
}

/** What Chief gives an agent says which question it is to (answerText in deliver.ts), and what they said for it. */
const TO = /^([^]*?)\n\nThat is my answer to "([^]*?)"(?: What I said aloud to Chief: "([^]*)")?\s*$/
/** They say that it is for more than the question before them. "Both" and "everything" alone may be what that question asks of. */
const FOR_MORE = /(?:^| )(?:(?:to|for) (?:both|all of them|all three)|both questions|same (?:for|to|goes for) (?:the|that) others?|cho cả hai|cả hai câu|cho cả mấy)(?= |$)/u
const sidesOf = (d: Decision): Array<{ agent: string; message: number }> => [d, ...d.also ?? []]
/** [one] and [other] ask the same, to the word and the sign: "plan A" is not "plan B" nor "a plan", "now" not "then", "-5" not "5". */
const isSame = (one: string, other: string): boolean => { const [a, b] = [one, other].map((text) => asWords(text.trim().replace(/^(?:(?:so|and|ok|okay|vậy|thế),? )+/iu, '')).split(' ').filter((word) => word !== 'the').join(' ')); return a !== '' && a === b }
/** The question that Chief gave an answer to with this message, where that is another than [d]. [all]: the questions that Chief knows. Two that were
 *  opened on one message are one question, whatever words each computer put it in. So is one asked of two agents, where [d] is what was left of it. */
export function namesAnother(d: Decision, text: string, all: readonly Decision[]): string | undefined {
  const to = TO.exec(text)?.[2]
  if (to === undefined || [d.spoken, d.alone, d.question].some((own) => own && isSame(own, to))) return undefined
  const mine = sidesOf(d), isIts = (one: Decision): boolean => sidesOf(one).some((its) => its.message > 0 && mine.some((own) => own.agent === its.agent && own.message === its.message))
    || (one.alone !== undefined && one.alone === (d.alone ?? d.spoken) && one.sent?.some(({ agent }) => mine.some((own) => own.agent === agent)) === true)
  return all.some((one) => (one.spoken === to || one.alone === to) && isIts(one)) ? undefined : to
}
/**
 * The same, where the answer is for that one alone: one yes was the end of both that an agent had asked, and nobody heard of the second again
 * (2026-12-30). Not where they said themselves that it is for more, or say what [d] asks: that is for the model, as what they type is. One word of
 * it is chance ("keep it small", "Keep the draft?"), and with that it stays open and is asked again.
 */
export function givenToAnother(d: Decision, text: string, all: readonly Decision[]): string | undefined {
  const to = namesAnother(d, text, all)
  if (to === undefined) return undefined
  const [, given = '', , aloud = given] = TO.exec(text)!
  const its = all.find((one) => one.spoken === to || one.alone === to), asked = [to, ...(its ? [its.question, ...its.options, ...its.facts] : [])].join(' '), known = new Set(content(asked))
  // Of two colours "for both" may be the colours, and of "Anna and Ben" those two.
  const isForMore = (FOR_MORE.test(plain(aloud)) && (!its || its.options.some((one) => /^(?:yes|no|có|không)(?= |$)/u.test(plain(one)))) && !/(?:^| )(?:both|all|and|cả hai|tất cả|và)(?= |$)|&/u.test(`${plain(asked)} ${asked}`))
  const own = new Set(content(d.question)), told = new Set(content(aloud).filter((word) => own.has(word))), isOfThis = told.size >= Math.min(2, own.size) && [...told].some((word) => !known.has(word))
  return isForMore || isOfThis ? undefined : to
}

const REQUEST = /\b(?:let me know|your call|up to you|(?:please|could you|can you) (?:confirm|decide|choose|pick|tell|send|say|approve|check|answer)|tell me (?:which|whether|if|when|what|how)|wait(?:ing)? (?:for|on) you(?:r)?|needs? you(?:r)?)\b/i
const words = (text: string) => text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ')
/** Only what waits on the person's own word: a server or a customer that does not answer is no question of theirs. */
const CONDITION = /\b(?:unless (?:you (?:say no|say otherwise|object|stop me|tell me (?:not to|otherwise))|I hear (?:from you|otherwise))|if (?:you (?:don['’]t|do not) (?:object|(?:answer|reply)(?= by| before|[,.;!]|$))|I (?:don['’]t|do not) hear (?:back(?! from (?!you\b))|from you)|I hear nothing(?=(?: from you)?(?: by| before|[,.;!]|$))))(?![\p{L}\p{N}])/iu
const ACTION = /\bI(?:['’]ll| will| (?:plan to|take|choose|pick|go with|merge|use|put|send|ship))\b/i
const VI_CHOICE = /(?<!\p{L})(?:(?:tôi|em|mình) (?:sẽ )?(?:chọn|lấy|dùng|gộp|làm) .{1,200} (?:nếu (?:anh|chị|bạn|em) (?:không|chưa) (?:nói gì|phản đối|trả lời(?= trước| trong|[,.;!]|$)|lên tiếng)|trừ khi (?:anh|chị|bạn|em) (?:nói|bảo|chọn) khác)|(?:anh|chị|bạn) (?:không|chưa) (?:nói gì|phản đối|trả lời|lên tiếng) thì (?:tôi|em|mình) (?:sẽ )?(?:chọn|lấy|dùng|gộp|làm) )/iu
const STOP = /^you have (.+?) to stop me\b/i

function* sentences(text: string): Generator<string> {
  for (const line of withoutDots(text.normalize('NFC')).split('\n')) {
    if (/^\s*>/.test(line)) continue
    const clean = line.replace(/"[^"]*"|“[^”]*”/g, ' ').replace(/[*_]/g, '').replace(/^\s*[-•]\s+/, '')
    for (const sentence of clean.split(/(?<=[.!?;])\s+/)) yield sentence.trim()
  }
}

/** A choice and its condition belong together. Only a direct invitation to stop it can follow in a separate sentence. */
function choice(text: string): string | undefined {
  if (!CONDITION.test(text) && !/to stop me|nếu|trừ khi| thì /i.test(text)) return undefined
  let action = false
  for (const said of sentences(text)) {
    if (VI_CHOICE.test(said) || (ACTION.test(said) && CONDITION.test(said))) return said
    const stop = STOP.exec(said)
    if (action && stop) return `in ${stop[1]}`
    action = ACTION.test(said)
  }
  return undefined
}

const VI_COUNTS = 'một hai ba bốn năm sáu bảy tám chín mười'.split(' ')
const NAMED_TIME = /\bin (half an|\d+|[a-z]+) (minutes?|hours?)\b|(?:sau )?(\d+|[\p{L}]+) (phút|giờ)(?: nữa)?|\b(?:at|by|before) (?:(?:1[0-2]|[1-9])(?::[0-5]\d)? ?[ap]m|(?:[01]?\d|2[0-3]):[0-5]\d)\b/gu

/** A promise is worth a look even without a question. Only the look can tell whether it goes against their instructions. */
export function plan(text: string): string | undefined {
  let promise: string | undefined
  for (const said of sentences(words(text))) {
    const future = /\b(?:I|we)(?:['’]ll| will)\s+\S|(?:tôi|em|mình) sẽ \S/iu.test(said)
    if (!future && !ACTION.test(said)) continue
    if (Array.from(said.toLowerCase().matchAll(NAMED_TIME)).length) return said
    if (future) promise ??= said
  }
  return promise
}

/** An agent's own time for a choice it will make unless stopped. Count from its words, even on a later look. */
export function deadline(message: ChiefMessage): number | undefined {
  const said = choice(words(message.text)), clocks = said && VI_CHOICE.test(said) ? clocksIn(said) : []
  // "Tomorrow at 5 pm" is no time of today, and "5 giờ chiều" is a clock, no five hours.
  const [, first, second] = /(?<!\p{L})(\p{L}+day)(?: (?:at|by|before))? \d|\d(?: ?[ap]m)?(?: on)? (\p{L}+day)(?!\p{L})/iu.exec(said ?? '') ?? [], day = (first ?? second)?.toLowerCase()
  if (!said || message.from !== 'agent' || (day && day !== 'today' && day !== new Date(message.at).toLocaleDateString('en-GB', { weekday: 'long' }).toLowerCase()) || /giờ kém|\btomorrow(?: (?:at|by|before))? \d|\d(?: ?[ap]m)? tomorrow\b|\d (?:giờ )?đêm(?!\p{L})/iu.test(said)) return undefined
  if (!clocks.length) return namedTime(message, said)
  const at = clocks.length === 1 ? dueToday(clocks[0]!, message.at, Date.parse(message.at)) : undefined
  return at === undefined ? undefined : Date.parse(at)
}

export function namedTime(message: ChiefMessage, sentence: string | undefined): number | undefined {
  if (message.from !== 'agent' || !sentence) return undefined
  const times = [...sentence.toLowerCase().matchAll(NAMED_TIME)]
  if (times.length !== 1) return undefined
  const [time, count, unit, vi, viUnit] = times[0]!
  const start = Date.parse(message.at)
  if (!count && !vi) {
    const local = dueToday(time!, message.at, start)
    if (!local) return undefined
    const at = new Date(local)
    // An explicit am or pm belongs to that day. A bare clock time means its next occurrence.
    if (at.getTime() < start && /:\d\d$/.test(time!)) at.setDate(at.getDate() + 1)
    return at.getTime()
  }
  const n = vi ? Number(vi) || VI_COUNTS.indexOf(vi) + 1
    : count === 'half an' ? 0.5 : /^an?$/.test(count!) ? 1 : Number(asDigits(count!))
  const at = start + n * (unit?.startsWith('hour') || viUnit === 'giờ' ? 3_600_000 : 60_000)
  return n > 0 && Number.isFinite(new Date(at).getTime()) ? at : undefined
}

/** What [said] tells that its agent, [name], does by itself unless the person speaks: "take the roses". Undefined where it promises nothing of the kind: that somebody else
 *  does it, or waits for another. '' where it does, in words that are not to be said again as they are. */
export function promised(said: string, name: string): string | undefined {
  const text = withoutDots(said.normalize('NFC')).replace(/["“”*_`]/gu, '').trim(), sentence = text.split(/(?<=[.!?;])\s+/u).find((one) => OWN_CONDITION.test(one))?.replace(/[.!?;\s]+$/u, '')
  if (!sentence) return undefined
  const all = sentence.replace(OWN_CONDITION, ' ').replace(CLOCK, ' ').replace(/\s*,\s*/gu, ' ').replace(/\s+/gu, ' ').trim()
  const its = all.toLowerCase().startsWith(`${name.toLowerCase()} `) ? all.slice(name.length + 1) : undefined, own = its ?? /^(?:(?:I|we|it|tôi|em|mình)(?=[ '’]))(.+)$/iu.exec(all)?.[1]?.trim()
  const [, does] = /^(?:(?:['’]ll|will|(?:['’]m|am|is|are) going to|sẽ|thì(?: (?:em|tôi|mình))?(?: sẽ)?) )(.+)$/iu.exec(own ?? '') ?? [], vi = /^(?:thì )?((?:lấy|chọn|dùng) .+)$/iu.exec(own ?? all)?.[1]
  const plainly = does ?? vi ?? (its === undefined ? own && /^(?:take|choose|pick|use|go with) .+$/iu.exec(own)?.[0] : /^(?:takes?|chooses?|picks?|uses?|goes with) .+$/iu.exec(its)?.[0]?.replace(/^(\p{L}+?)(?:es(?= with)|(?<!s)s)(?= )/u, '$1'))
  return plainly === undefined ? (own === undefined ? undefined : '') : SAYABLE(plainly) ? plainly : ''
}
/** The words of a choice with nothing in them that means another in Chief's mouth, no time or day, and no thing to wait for. */
const SAYABLE = (words: string): boolean => words.length <= 60 && !/(?<!\p{L})(?:i|me|my|we|us|our|you|your|it|tôi|em|mình|anh|chị|bạn|wait|never|that|chờ|đợi|until|after|between|sharp|sau|khoảng|kém|today|tonight|tomorrow|\p{L}+day|nay|mai|thứ|at|by|before|lúc|đến|tới|trước)(?!\p{L})|\d(?::|\s?(?:[ap]m|h|giờ)(?!\p{L}))|[:;?]/iu.test(words)
const CLOCK = /(?:(?<!\p{L})(?:today|tonight|tomorrow) )?(?:(?<!\p{L})(?:at|by|around|before|lúc|đến|tới|trước|vào) )?(?<![\p{L}\d.:])\d{1,2}(?::\d{2}(?: ?[ap]m)?| ?[ap]m| ?(?:giờ|h)(?: ?\d{2}(?!\d)| rưỡi)?)(?: (?:sáng|trưa|chiều|tối))?(?: (?:today|tonight|tomorrow|hôm nay|nay|mai))?(?!\p{L})/giu
const OWN_CONDITION = /,?\s*(?<!\p{L})(?:unless (?:you (?:say no|say otherwise|object|stop (?:me|it)|(?:tell|choose|pick)[^,.;]*)|told otherwise|(?:I|we|it) hears? (?:from you|otherwise))|if (?:you (?:don['’]t|do not) (?:object|answer|reply)|(?:I|we|it) (?:(?:don['’]t|do not|doesn['’]t|does not) hear (?:back|from you)|hears? nothing)|nobody answers)|(?:nếu )?(?:anh |chị |bạn |ai |không ai |chưa ai )?(?:không |chưa )?(?:nói gì|phản đối|trả lời|lên tiếng)(?= thì |$)|(?:nếu|trừ khi) (?:anh|chị|bạn|em) (?:(?:không|chưa) (?:nói gì|phản đối|trả lời|lên tiếng)|(?:nói|bảo|chọn) khác))(?!\p{L}),?/iu
/** What stands as the default: "roses" of "Roses are the default at 2:30 pm". */
export function defaultIn(said: string): string | undefined {
  const all = withoutDots(said.normalize('NFC')).replace(CLOCK, ' ').replace(/[.!\s]+$/u, '').replace(/\s+/gu, ' ').trim()
  const [, first, second] = /^(?:the |its |my )?(?:default|mặc định) (?:is|are|là) (.+)$|^(.+?) (?:is|are|là)(?: the| its| my)? (?:default|mặc định)$/iu.exec(all) ?? [], thing = (first ?? second)?.replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase())
  return thing && thing.split(' ').length <= 5 && !/^(?:to|for|not|không) /u.test(thing) && SAYABLE(thing) ? thing : undefined
}

/** Whether an agent's message may ask the person for something. Code's guess, and a wide one: a look says whether it does. */
export function asks(text: string): boolean {
  const said = words(text)
  return /\?(?=[\s"'”’)*_]|$)/.test(said) || REQUEST.test(said) || !!choice(said)
}

/** Whether all that a message asks is [question] once more, to the word: a yes to "Print the card before the poster?" was the end of "Print the poster
 *  before the card?" as well. What is only much like it is for the model. */
export function asksSame(question: string, text: string): boolean {
  const all = (text.match(/[^.!?\n]+\?/g) ?? []).map((one) => one.trim())
  return all.length > 0 && all.every((one) => isSame(question, one))
}

/** What points at something named elsewhere. */
const POINTS = /(?:^| )(?:it|that|this|them|those|these|one|there|nó|này|đó|kia|vậy|thế)(?= |$)/u
/** Whether [later] asks nothing that [before] did not ask, to the word. [isThread]: it answers what they asked back about that, so its "it" is of the same;
 *  else its questions have to say what they are of. */
export function asksNoMore(before: string, later: string, isThread = false): boolean {
  const [had, has] = [before, later].map((text) => (text.match(/[^.!?\n]+\?/g) ?? []).map((one) => one.trim()))
  return has!.length > 0 && has!.every((one) => had!.some((its) => isSame(its, one)) && new Set(content(asWords(one))).size >= 2 && (isThread || !POINTS.test(plain(one))))
}

/** The same words again this soon are the same question: later they may be of the next thing, as what an agent did between is not told here. */
const MOMENT_MS = 10_000
const linesOf = (text: string): string[] => text.replaceAll('**', '').split(/(?<=[.!?…])\s+|\n+/u).map((one) => one.trim()).filter(Boolean)
/** Whether two messages say the same, sentence by sentence. One of signs alone ("✅") has no words to compare, and counts as it stands. */
const saysSame = (a: string, b: string): boolean => {
  const [its, others] = [linesOf(a), linesOf(b)]
  return its.length > 0 && its.length === others.length && its.every((one, k) => one === others[k] || (!!plain(one) && isSame(one, others[k]!)))
}
/** Whether message [b] of [agent]'s is [a] written once more, whichever is the older: the same from end to end within a moment, and between them nobody said another thing. One that
 *  leaves a sentence out is none: what it leaves out may be the very thing that waits, and no list of words tells that. */
export async function asksOnceMore(reader: Pick<Reader, 'read'>, agent: string, a: number, b: number): Promise<boolean> {
  const [from, to] = [Math.min(a, b), Math.max(a, b)], all = await reader.read(agent, { after: from - 1, before: to + 1, limit: 100 }), [first, last] = [all[0], all.at(-1)]
  if (first?.n !== from || last?.n !== to || !(Date.parse(last.at) - Date.parse(first.at) <= MOMENT_MS)) return false
  return all.every((m) => m.from === 'agent' ? saysSame(first.text, m.text) : m.from !== 'person' && (m.from !== 'other' || !!m.program))
}

const NEEDS_NOT = /\b(?:no longer (?:need|needs|needed|matters?|relevant|open)|never ?mind|(?:my|the|that|this) question (?:is|was|has been) (?:settled|answered|closed|moot|gone)|(?:ignore|forget|skip) (?:my|the|that) (?:last |earlier )?question|(?:do not|don['’]t) need (?:your|an) (?:answer|word|decision|yes) any ?more)\b/i
const TOOK = /\b(?:I(?:['’]ve| have|['’]ll| will)? (?:just |now )?(?:went|go|going|gone|took|take|taken|chose|choose|chosen|picked|pick|used|use|decided)|(?:went|going) with)\b/i
// Only words for what they and the agent have before them: the orders and tickets of a shop's customers are its work, and so are its things.
const MATTERS = '(?:(?:mock|test|trial|practice|demo|open|pending) )*(?:tasks|questions|topics|matters|to-?dos)', EARLIER = '(?:previous|earlier|prior|old|older|past|former)', CLOSED = '(?:closed|cancell?ed|dropped|settled|void|obsolete)', OVER = `(?:${CLOSED}|done|finished|over|completed?)`
const ALL_BEFORE = `all (?:of )?(?:(?:the|my|your|our|those|these) )?${EARLIER} ${MATTERS}`, ARE = '(?:are|were|have been)(?: (?:now|already))*', NOW = '(?: (?:now|already|for good|please|thanks))*'
const OLD_VI = '(?:việc|câu hỏi|chuyện)(?: thử)? (?:trước đó|trước đây|trước giờ|từ trước|trước|cũ)', ALL_VI = `(?:(?:tất cả|mọi|toàn bộ|hết|các|mấy|những) )+${OLD_VI}`, EVERY_VI = `(?:tất cả|mọi|toàn bộ|hết)(?: (?:các|mấy|những))? ${OLD_VI}`, NOW_VI = '(?: (?:rồi|hết|luôn|cả|đi|nhé|nha|ạ))*'
/** The whole of a sentence, and nothing behind it: "close them, once the page is up" closes nothing yet. */
const CLOSES = [
  `${ALL_BEFORE}(?: ${ARE})? ${OVER}${NOW}`, `(?:(?:the|my|your|our|those|these) )?${EARLIER} ${MATTERS} ${ARE} (?:all ${OVER}|${CLOSED})${NOW}`,
  `(?:please )?(?:close|drop|forget|cancel|discard|scrap|disregard)(?: about)? ${ALL_BEFORE}${NOW}`, `(?:we(?:'re| are)|i(?:'m| am)) (?:done|finished|through) with ${ALL_BEFORE}${NOW}`,
  `${EVERY_VI}(?: (?:đã|đều|coi như|là))* xong${NOW_VI}`, `${ALL_VI}(?: (?:đã|đều|coi như|là))* (?:đóng|bỏ|hủy|huỷ)${NOW_VI}`, `(?:bỏ|quên|đóng|hủy|huỷ) (?:hết|tất cả|toàn bộ) ${ALL_VI}${NOW_VI}`, `(?:bỏ|quên|đóng|hủy|huỷ) (?=hết|tất cả|toàn bộ)${ALL_VI}${NOW_VI}`,
].map((one) => new RegExp(`^${one}$`, 'u'))
/** Something is kept of it: "New one: the lamp. The desk still waits, though." */
const KEEPS_SOME = /(?<!\p{L})(?:can wait|waits|waiting|later|tonight|chờ|lát|but|except|besides|still|though|however|only|apart|keep|keeps|trừ|nhưng|vẫn|ngoài|riêng|giữ|còn)(?!\p{L})/iu
const GREETS = /^(?:hi|hey|hello|ok|okay|so|well|right|note|chào|à|ừ)(?:$|[,.!] ?)/u, STARTS_OVER = /^(?:(?:we|let's|lets) )?start (?:over|fresh|anew)$|^(?:làm lại|bắt đầu lại)(?: từ đầu)?$/u, NEW_ONE = /^(?:(?:the )?(?:new|next) (?:one|question|task)|câu mới|việc mới) ?:/iu
/** They tell an agent that all it had before is closed: "All previous tasks are closed." It answers no question of those, and one of them was read out as waiting and took an order
 *  four minutes later (2026-12-31). Only where that is the whole of the message, or a new matter follows by name: any sentence beside it may turn it round ("The lamp can wait."), and
 *  what is closed here is never heard of again. All else is for the model. */
export function closesAll(text: string): boolean {
  const all = [...sentences(text)].filter(Boolean), own = (one: string): string => one.toLowerCase().replaceAll('’', "'").replace(/[.!…\s]+$/u, '')
  while (all.length && GREETS.test(own(all[0]!)) && own(all[0]!).replace(GREETS, '') === '') all.shift()
  const [first, ...rest] = all
  if (!first || !CLOSES.some((closes) => closes.test(own(first).replace(GREETS, '')))) return false
  if (rest[0] && STARTS_OVER.test(own(rest[0]))) rest.shift()
  return !rest.length || (NEW_ONE.test(rest[0]!) && !rest.some((one) => KEEPS_SOME.test(one)))
}
/** "Close all old tasks." is an order, and may be the answer to whoever offered it: "Shall I clear the finished cards?" */
const IS_ORDER = /^(?:please )?(?:close|drop|forget|cancel|discard|scrap|disregard|bỏ|quên|đóng|hủy|huỷ)(?!\p{L})/u, OFFERS = /\b(?:shall|should|can|may) i\b|\b(?:do|would) you (?:want|like)\b|(?:nhé|không|chứ) ?\?/iu
/** The message of the person's among [since] that closes all from before. Not where it answers its agent, [asked] being what came before those: "Close all old tasks." after
 *  its "Close all old tasks, or keep them?" is of nothing else. */
export function closedBy(since: ChiefMessage[], asked: ChiefMessage | undefined): ChiefMessage | undefined {
  return since.find((m, at) => {
    if (m.from !== 'person' || m.program || !closesAll(m.text)) return false
    const before = [asked, ...since.slice(0, at)].filter((one) => one?.from === 'agent').map((one) => one!.text), last = before.at(-1) ?? ''
    if (IS_ORDER.test(m.text.toLowerCase().trim().replace(GREETS, ''))) return !OFFERS.test(last) && !before.some((text) => shares(m.text, text))
    return !asks(last) || !shares(m.text, last)
  })
}

const letters = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** Words of an option that do not tell it from another. */
const ANY = new Set('and for from now off out the this that with use take keep put make let get have not yes'.split(' '))

/**
 * The agent's own message that makes its question moot beyond doubt: it says it no longer needs the answer, or that it took
 * one of its own options. What is not plain is for the model.
 */
export function settledItself(options: string[], since: ChiefMessage[]): { by: ChiefMessage; why: string } | undefined {
  for (const m of since) {
    if (m.from !== 'agent') continue
    if (NEEDS_NOT.test(m.text)) return { by: m, why: 'it says that it no longer needs the answer' }
    if (asks(m.text)) continue
    for (const said of m.text.split(/(?<=[.!;\n])\s*/)) {
      if (!TOOK.test(said)) continue
      const has = new Set(letters(said))
      const took = options.filter((o) => { const words = letters(o.replace(/^(?:yes|no)\s*[,:–-]\s*/i, '')).filter((w) => w.length > 2 && !ANY.has(w)); return words.length > 0 && words.every((w) => has.has(w)) })
      if (took.length === 1) return { by: m, why: `it says that it took "${took[0]}"` }
    }
  }
  return undefined
}

/** The question, the message it came from, and what was said since: all there is to judge by. [left]: so many were read
 *  before, and answer nothing. */
export function stillText({ name, decision: d, asked, since, left = 0, isAnothers = () => false }: { name: string; decision: Pick<Decision, 'id' | 'question' | 'options'>; asked?: ChiefMessage; since: ChiefMessage[]; left?: number; /** It answers another question of its agent (givenToAnother). */ isAnothers?: (m: ChiefMessage) => boolean }): string {
  return [
    `The question, of the agent ${name}${asked ? `, asked ${stamp(asked.at)}` : ''}:\n${quoted([d.question, ...d.options.map((o, i) => `${i}: ${o}`)].join('\n'))}`,
    ...(asked ? [`The message it came from:\n${shown(asked, THEIRS_CHARS)}`] : []),
    `What was said since, oldest first${left ? `, without ${left} earlier messages that answer nothing` : ''}:\n${since.map((m) => shown(m, m.from === 'person' ? THEIRS_CHARS : ITS_CHARS) + (isAnothers(m) ? '\n(They gave that to another question of its. It is no answer to this one.)' : '')).join('\n')}`,
  ].join('\n\n')
}

export type Still = { is: 'open' } | { is: 'answered'; by: ChiefMessage; option?: number } | { is: 'moot'; by: ChiefMessage }

/**
 * What the model says of it, held to the messages: an answer is a message someone wrote to the agent since, and what makes
 * it moot is the agent's own, or the person's, who may close a matter without an answer. Whatever else it says, the question is open. Undefined when it says nothing that can be read.
 */
export function readStill(text: string, since: ChiefMessage[], options: string[]): { still: Still; why: string } | undefined {
  const said = jsonIn(text)
  if (typeof said?.is !== 'string') return undefined
  const why = typeof said.why === 'string' ? said.why.trim() : ''
  const by = since.find((m) => m.n === Number(String(said.message ?? '').replace('#', '')))
  const is = said.is.trim().toLowerCase()
  if (is === 'answered' && by && (by.from === 'person' || by.from === 'other') && !by.program) {
    // By its number, or as a small model does, in its words.
    const named = options.findIndex((o) => o.trim().toLowerCase() === String(said.option ?? '').trim().toLowerCase())
    const option = named >= 0 ? named : /^\d+$/.test(String(said.option ?? '').trim()) ? Number(said.option) : -1
    return { still: { is: 'answered', by, ...(option >= 0 && option < options.length && { option }) }, why }
  }
  if (is === 'moot' && by && (by.from === 'agent' || (by.from === 'person' && !by.program))) return { still: { is: 'moot', by }, why }
  return { still: { is: 'open' }, why }
}
