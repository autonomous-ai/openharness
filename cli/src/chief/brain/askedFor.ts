/**
 * "Is the demo ready?": what they asked each agent for about it, typed or through Chief, held against what that agent has said since.
 * Silence is told as silence: that nobody has heard of it is no "not done", and that all who spoke are done is no "ready". Nothing of it
 * is kept beyond this process: the asks and the answers are in the conversations already.
 */
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Trace } from '../types.js'
import { withoutOrders } from './describe.js'
import { content, isBare, isQuestion, isYesOrNo, plain, shares, tongueOf, type Tongue } from './heard.js'
import { handles, mentioned, NAMED } from './names.js'
import { isNotAloud, wantsKey, wordsAsked } from './notAloud.js'
import { countSaid, inWords } from './picking.js'
import { HALTS, HOW, keptSaid, type News, type OpensNothing, writeReport } from './report.js'
import type { Reason } from './reason.js'
import { namesSaid } from './second.js'
import { INSIDE, isUntold, MOST_LETTERS, questionsIn, TOLD as WHO_ASKS } from './speech.js'
import { wasSaid } from './when.js'

/** What they asked for longer ago is not what "is the demo ready?" is about. */
const ASKED_MS = 14 * 24 * 60 * 60_000
const FOUND = 60, AGENTS = 6
/** Of what an agent wrote since: so much is read, and so many of those that speak of it go to the model, the newest always. */
const READ = 60, GIVEN = 5
/** They wait for the answer: half a second in the middle and two at most, where one with room to think took four and was as often right (2026-12-30). */
const READS_MS = 5_000
export const ASKED = { thinking: 0, maxTokens: 200, timeoutMs: READS_MS, theirs: true } as const
const KEPT = 200
/** So many are told aloud. */
const TOLD = 3

/** What such a question is made of beside the name of the thing: with it taken out, one stretch is left, and that is what they mean. */
const ASKING = {
  en: new RegExp(`(?<=^| )(?:${[
    'is|are|was|were|has|have|had|did|do|does|s|been|being|be|having|doing|there|here|the|my|our|this|that|these|those|all|any|some|of|on|with|for|from|to|at|it|they|them|their|we|you|i|me|us|and|or|not|now|yet|already|still|by now|today|tonight',
    'can|could|would|tell|if|whether|check|know|need|want|give|so|ok|okay|hey|well|chief|please|then|but|what|about|where|how|far|close|much|along|just|really|actually|finally|even|pretty|nearly|almost|fully|completely|half',
    'status|state|progress|news|update|an|a|ready|done|finished|finish|complete|completed|set|up|sorted|out|fixed|working|live|open|wrapped|good|in place|in shape|over|through',
    'get|gets|got|getting|go|goes|went|going|gone|come|coming|sent|together|shaping|everything|everybody|everyone|anyone|people|team|part|missing|left|work|anything|something',
  ].join('|')})(?= |$)`, 'gu'),
  vi: new RegExp(`(?<=^| )(?:${[
    'chuẩn bị|sắp xếp|lên lịch|tổ chức|hoàn thiện|hoàn thành|hoàn tất|sẵn sàng|tình hình|tiến độ|kiểm tra|mọi thứ|mọi người|tất cả|tụi nó|bọn nó|mấy đứa|bao nhiêu|thế nào|ra sao|(?<=^)cho|cho (?:anh|chị|em|tôi|mình) (?:hỏi|biết)|giúp(?: (?:anh|chị|em|tôi|mình))?',
    'xong|chưa|rồi|hết|cả|đã|đang|được|làm|lo|ổn|xuôi|mở|chạy|dùng|gửi|soạn|viết|in|tới|đến|đâu|còn|thiếu|gì|nữa|không|có|đủ|thì|là|sao|xem|hỏi|cái|con|mấy|vụ|việc|gần|hẳn|của|này|đó|nhỉ|vậy|thế|ạ|à|hả|em|anh|chị|chief|ơi|và|vẫn',
  ].join('|')})(?= |$)`, 'gu'),
}
/** That it is its state they ask for. */
const STATE = {
  en: /(?:^| )(?:ready|done|finished|finish|completed?|sorted|fixed|working|live|wrapped up|set(?: up)?|status|progress|update|good to go|in place|coming(?: along| on| together)|shaping up|getting (?:on|along)|how far|how close|how much of|(?:still|anything) (?:\p{L}+ )?(?:missing|left)|work left|where (?:are|do) (?:we|you|they|things)|(?:going|doing) (?:with|on)|go(?:ne)? (?:out|live)|sent out|(?:is|are) .+ (?:out|up|open))(?= |$)/u,
  vi: /(?:^| )(?:xong|sẵn sàng|hoàn thành|hoàn tất|ổn|(?:tới|đến) đâu|tình hình|tiến độ|còn thiếu|đủ chưa|được chưa|được bao nhiêu)(?= |$)/u,
}
/** When, why, by whom, for how much: they ask something else of it. Nor does it name a thing where they ask for the time of it. */
const ELSE = /^(?:(?:and|so|but|ok|okay|hey|chief) )*(?:when|why|who|whose|which|should|shall|will|what time|how (?:long|many|big|often)|tại sao|vì sao|sao|ai|chừng nào)(?= )|(?:^| )(?:what time|how long|how much (?:does|did|is|was)|cost|khi nào|bao giờ|mấy giờ|bao lâu|ở đâu|because|then|nếu|để|ready to talk)(?= |$)/u
const TELLS = /(?:^| )(?:status|progress|update|need to know|want to know|tell me (?:if|whether)|check (?:if|whether)|tình hình|tiến độ|xem .+ chưa)(?= |$)/u
/** What they want to know the state of: "demo" of "is the demo ready?". Nothing where they name nothing: that is asked otherwise (plain.ts). */
export function asksWhether(heard: string): string | undefined {
  const said = plain(heard), tongue = tongueOf(heard)
  if (!STATE[tongue].test(said) || ELSE.test(said) || !(isQuestion(heard) || TELLS.test(said))) return undefined
  // "Is the shop open for orders yet?", "is the app ready to go out?": what it is ready for says nothing of what it is.
  const alone = tongue === 'en' ? said.replace(/(?<=^(?:is|are|was|were) (?!(?:we|you|they|things|everything|all) ).+ (?:ready|open|set|done|finished)(?: (?:yet|now))?) (?:to|for) .+$/u, '') : said
  const left = alone.replace(ASKING[tongue], '|').split('|').map((one) => one.trim()).filter(Boolean)
  return left.length === 1 && left[0]!.split(' ').length <= 5 && content(left[0]!).length ? left[0] : undefined
}

/** "Can you send the invitations?" asks for something. */
const ASKS_TO = /^(?:(?:please|hey|ok|okay|so|and|now) )*(?:(?:can|could|would|will) (?:you|we)|(?:em |bạn )?(?:có thể|làm ơn|giúp))(?= )/u
/** It wants to know something and no more. What only ends as a question may ("print the menu and see if it fits", in Vietnamese) is an order: one that is left out here could be what is missing. */
const asksOnly = (text: string): boolean => /\?\s*$/.test(text) || (isQuestion(text) && /^(?:(?:and|so|but|ok|okay|hey) )*(?:is|are|was|were|do|does|did|has|have|how|what|when|where|who|why|which)(?= )|(?:^| )(?:chưa|thế nào|ra sao|đâu(?: rồi)?|bao nhiêu|mấy giờ|khi nào|bao giờ)$/u.test(plain(text)))
/** "The copy of", "the evening of", in Vietnamese. */
const CALLED = /^(?:bản|buổi|cuốn|phần|bài|tờ|trang) /u
const firstLine = (text: string): string => text.trim().split('\n')[0]!.trim()
/** They want something done about [what]. */
export const asksFor = (text: string, what: string): boolean => {
  const said = firstLine(text), about = content(what)
  return (!asksOnly(said) || ASKS_TO.test(plain(said))) && !isYesOrNo(said) && !HALTS.test(plain(said)) && content(said).some((word) => !about.includes(word))
}

/** How it stands with one of them. `silent`: not a word since. `nothing`: it wrote, and none of it is of that. `unclear`: it may be done, and no words
 *  of its bear that out. `unread`: nobody could read what it wrote. */
export type How = News['how'] | 'waits' | 'not yet' | 'at it' | 'unclear' | 'unread' | 'silent' | 'nothing'
export interface Part { agent: string; ask: string; at: number; how: How; what?: string; /** Of what is never said aloud (notAloud.ts). */ isKept?: News['isKept']; /** What it waits for an answer to. */ waits?: Decision }

/** So many letters of a question are heard with whose it is. */
const ASKS_LETTERS = 110
/** Its question as it is told in the same breath: undefined where that is more than a sentence, in another language, or not for the ear. */
const asksOne = (d: Decision | undefined, tongue: Tongue): string | undefined => {
  const text = d && !isUntold(d) && !d.isAtKeyboard && !isNotAloud(d.question, d.spoken, ...d.options) ? questionsIn(d.spoken).replace(WHO_ASKS, '').replace(INSIDE, (first) => first.toLowerCase()) : ''
  return text && text.length <= ASKS_LETTERS && tongueOf(text, tongue) === tongue ? text : undefined
}

/** What they ask the state of, where it is no agent of theirs: whoever is called that is asked for by name (plain.ts). */
export function asksOfWork(heard: string, agents: ChiefAgent[]): string | undefined {
  const what = asksWhether(heard)
  return what !== undefined && mentioned(agents, what).some((one) => one.score >= NAMED) ? undefined : what
}

export interface AskedFor { /** How it stands with [what], agent by agent. None: they asked nobody for it. */ parts(what: string, turn: { signal: AbortSignal; tongue: Tongue }): Promise<Part[]> }

export function openAskedFor({ reader, waits, reason, opensNothing, log, trace, now }: { reader: Reader; waits: () => Decision[]; reason?: Reason; opensNothing?: OpensNothing; log: Log; trace?: Trace; now: () => number }): AskedFor {
  /** What was read of an ask with that last word, so that only what is new is read again. */
  const read = new Map<string, Pick<Part, 'how' | 'what' | 'isKept'>>()

  const asks = async (what: string): Promise<Array<{ agent: ChiefAgent; message: ChiefMessage }>> => {
    const words = what.split(' ').map((word) => (/^[a-z]{3,}[^s]s$/.test(word) ? word.slice(0, -1) : word)), isVi = tongueOf(what) === 'vi' || CALLED.test(what)
    // "Bản demo" may have been "demo" when they asked for it, and "sổ tay hướng dẫn" the "sổ tay": a name of theirs goes from the wide to the narrow.
    const ways = [words, ...(isVi ? [...(CALLED.test(what) && words.length > 1 ? [words.slice(1)] : []), ...words.slice(2).map((_, at) => words.slice(0, words.length - 1 - at))] : [])]
    for (const way of ways) {
      const its = await asksOf(way.join(' '))
      if (its.length) return its
    }
    return []
  }
  const asksOf = async (what: string): Promise<Array<{ agent: ChiefAgent; message: ChiefMessage }>> => {
    const found = await reader.search(what, { by: ['person'], since: new Date(now() - ASKED_MS).toISOString(), limit: FOUND }), newest = new Map<string, { agent: ChiefAgent; message: ChiefMessage }>()
    for (const { agent, message, part } of found) if (part === 1 && asksFor(message.text, what) && !((newest.get(agent.id)?.message.n ?? 0) > message.n)) newest.set(agent.id, { agent, message })
    return [...newest.values()].sort((a, b) => b.message.at.localeCompare(a.message.at)).slice(0, AGENTS)
  }

  const stands = async ({ agent, message }: { agent: ChiefAgent; message: ChiefMessage }, what: string, { signal, tongue }: { signal: AbortSignal; tongue: Tongue }): Promise<Pick<Part, 'how' | 'what' | 'isKept' | 'waits'>> => {
    const is = reader.agent(agent.id) ?? agent, d = waits().findLast((one) => one.agent === agent.id && one.message > message.n)
    if (is.state === 'asking' || d) return { how: 'waits', ...(d && { waits: d }) }
    const later = (await reader.read(agent.id, { limit: READ })).filter(({ n }) => n > message.n), since = later.filter(({ from }) => from === 'agent'), last = since.at(-1)
    // "Go on" is of the same.
    if (is.state === 'working' && !later.some(({ from, text }) => from === 'person' && !isYesOrNo(firstLine(text)) && !isBare(firstLine(text)))) return { how: 'at it' }
    if (!last) return { how: 'silent' }
    const key = `${agent.id} ${message.n} ${last.n} ${tongue}`, had = read.get(key)
    if (had) return had
    const about = `${what} ${message.text}`, given = [...since.slice(0, -1).filter(({ text }) => shares(text, about)).slice(-GIVEN), last]
    const upTo = await reader.read(agent.id, { before: message.n + 1, limit: READ }), isOfKey = wantsKey(upTo), asksWords = wordsAsked(upTo)
    let late: NodeJS.Timeout | undefined
    const stop = new AbortController(), gone = new Promise<undefined>((done) => { late = setTimeout(() => { stop.abort(); done(undefined) }, READS_MS) })
    try {
      const its = reason && await Promise.race([gone, writeReport({ who: handles(reader.agents()).get(agent.id) ?? agent.name ?? 'It', heard: firstLine(message.text), given: message.text, since: given.map(({ text }) => withoutOrders(text)), isOfKey, asksWords, tongue }, { reason, opensNothing, signal: AbortSignal.any([signal, stop.signal]), log, agent: agent.id, trace, isAsked: true })])
      const of: Pick<Part, 'how' | 'what' | 'isKept'> | undefined = its?.news?.isKept ? { how: its.news.how, isKept: its.news.isKept } : its?.news ? { how: its.news.how, what: its.news.what } : its?.not === 'not done' ? { how: 'not yet' } : its?.not === 'nothing' ? { how: 'nothing' } : its?.not === 'part' || its?.not === 'cannot' ? { how: its.not } : its?.not ? { how: 'unclear' } : undefined
      if (!of) return { how: 'unread' }
      if (read.size >= KEPT) read.delete(read.keys().next().value!)
      read.set(key, of)
      return of
    } finally { clearTimeout(late) }
  }

  return {
    async parts(what, turn) {
      return await Promise.all((await asks(what)).map(async (one) => ({ agent: one.agent.id, ask: firstLine(one.message.text), at: Date.parse(one.message.at), ...await stands(one, what, turn) })))
    },
  }
}

/** What is not there comes first. */
const RANK: How[] = ['cannot', 'part', 'waits', 'not yet', 'at it', 'unclear', 'unread', 'says', 'silent', 'nothing', 'done']
const isOpen = ({ how }: Part): boolean => ['cannot', 'part', 'waits', 'not yet', 'at it'].includes(how), isSilent = ({ how }: Part): boolean => how === 'silent' || how === 'nothing'
const ASK_LETTERS = 36
/** What they asked for, as short as it is told: whole words, and no "with" that leads nowhere. */
const short = (text: string): string => {
  const all = text.replace(/[.!?…\s]+$/, '')
  if (all.length <= ASK_LETTERS) return all
  const words = all.slice(0, ASK_LETTERS + 1).replace(/[\s,;:–-]+\S*$/u, '')
  return words.replace(/(?:[\s,;:–-]+(?:with|and|or|but|for|to|of|in|on|at|by|from|the|a|an|my|our|so|that|và|với|cho|để|của|ở|là|thì|mà))+$/iu, '')
}

/** The answer in [most] letters, and the agents that it offers to ask: only those that said nothing of it. */
export function standsSaid(all: Part[], names: ReadonlyMap<string, string>, tongue: Tongue, now: number, most = MOST_LETTERS): { text: string; ask: string[]; /** The question that is before them with it. */ asks?: string } {
  const isVi = tongue === 'vi', nameOf = (id: string): string => names.get(id) ?? (isVi ? 'Một agent' : 'An agent'), one = all.length === 1
  const parts = [...all].sort((a, b) => RANK.indexOf(a.how) - RANK.indexOf(b.how) || b.at - a.at), done = parts.filter(({ how }) => how === 'done'), open = parts.filter(isOpen)
  const quiet = (how: How): string[] => parts.filter((part) => part.how === how).map(({ agent }) => nameOf(agent)), ask = parts.filter(isSilent).map(({ agent }) => agent)
  // Our model is away: what code knows of it by itself is who was asked for what, and when.
  const isAway = parts.some(({ how }) => how === 'unread') && !parts.some(({ how }) => ['done', 'part', 'cannot', 'not yet', 'says', 'unclear', 'nothing'].includes(how))
  const head = done.length === all.length ? (one ? '' : isVi ? 'Xong hết rồi.' : 'All of it is done.')
    : isAway ? (isVi ? 'Giờ chưa đọc được họ viết gì.' : "I can't read their answers now.")
      : one ? '' : open.length ? (isVi ? 'Chưa hết.' : 'Not all of it.') : isVi ? 'Chưa nói chắc được.' : "I can't say so yet."
  const asks = one ? asksOne(all[0]!.waits, tongue) : undefined
  const said = (part: Part): string => {
    const who = nameOf(part.agent)
    switch (part.how) {
      case 'waits': {
        // Of one alone it is told whole, and what they say next answers it. Beside others, or where it is no sentence to hear: what it is about.
        if (asks !== undefined) return isVi ? `${who} cần biết: ${asks}` : `${who} needs to know: ${asks}`
        const about = part.waits?.topic && !isNotAloud(part.waits.topic) ? inWords(part.waits.topic, tongue) : ''
        return isVi ? `${who} đang chờ câu trả lời${about && ` về ${about}`}.` : `${who} waits for your answer${about && ` about ${about}`}.`
      }
      case 'not yet': return isVi ? `${who} báo là chưa xong.` : `${who} says it is not done.`
      case 'at it': return isVi ? `${who} vẫn đang làm.` : `${who} is still at it.`
      case 'unclear': case 'unread': return isAway ? (isVi ? `Đã nhờ ${who} ${wasSaid(part.at, now, 'vi')}: ${short(part.ask)}.` : `You asked ${who} ${wasSaid(part.at, now, 'en')}: ${short(part.ask)}.`)
        : isVi ? `${who} có viết, nhưng chưa rõ đã xong chưa.` : `${who} has written since, and I can't tell from it yet.`
      case 'silent': return isVi ? `${namesSaid(quiet('silent'), tongue)} chưa báo gì.` : `I've heard nothing from ${namesSaid(quiet('silent'), tongue)} yet.`
      case 'nothing': return isVi ? `${namesSaid(quiet('nothing'), tongue)} chưa nói gì về việc đó.` : `${namesSaid(quiet('nothing'), tongue)} said nothing about it.`
      default: if (part.isKept) return keptSaid(part.how, who, tongue, part.isKept)
        return `${who} ${HOW[part.how][tongue]}${part.what === undefined ? '' : `: ${part.what}`}.`
    }
  }
  // Those that said nothing are one sentence, however many they are.
  const lines = parts.filter((part, at) => !isSilent(part) || parts.findIndex(({ how }) => how === part.how) === at)
  const offer = !ask.length ? '' : isVi ? `Hỏi ${ask.length > 1 ? 'họ' : one ? 'lại' : nameOf(ask[0]!)} nhé?` : `Shall I ask ${ask.length > 1 ? 'them' : one ? 'it' : nameOf(ask[0]!)}?`
  const say = (most: number): string => {
    // Whom it offers to ask they have to hear.
    const shown = [...lines.filter((part) => !isSilent(part)).slice(0, Math.max(1, most - (ask.length ? 1 : 0))), ...lines.filter(isSilent)].sort((a, b) => lines.indexOf(a) - lines.indexOf(b)), left = lines.filter((part) => !shown.includes(part))
    const n = left.length, rest = !n ? '' : left.every(({ how }) => how === 'done') ? (isVi ? `Và ${countSaid(n, 'vi')} phần nữa xong rồi.` : `And ${countSaid(n, 'en')} more ${n > 1 ? 'are' : 'is'} done.`) : isVi ? `Còn ${namesSaid(left.map(({ agent }) => nameOf(agent)), 'vi')} nữa.` : `There is more from ${namesSaid(left.map(({ agent }) => nameOf(agent)), 'en')}.`
    return [head, ...shown.map(said), rest, offer].filter(Boolean).join(' ')
  }
  const text = [TOLD, 2].map(say).find((all_) => all_.length <= most) ?? say(1)
  return { text, ask, ...(asks !== undefined && { asks: all[0]!.waits!.id }) }
}
