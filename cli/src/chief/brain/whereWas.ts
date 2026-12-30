/**
 * "Where was I?" after Chief broke in (design part 13 e2): what they last wrote to their agents before it spoke up by itself, and what
 * of that is still open. What is kept is where their words are, never the words: Listen has them, and what they forget there is gone
 * here too. It is kept on the talk line Chief began with, added to the talk like every line of it (shared/book.ts).
 */
import type { ChiefAgent, ChiefMessage, Decision, Reader } from '../types.js'
import type { Exchange } from './brief.js'
import { plain, type Tongue } from './heard.js'
import { MASK } from '../listen/redact.js'
import { CODE_LEFT_OUT, CUT_END, CUT_MIDDLE, CUT_START, outward } from './outward.js'
import { awaySaid } from './speech.js'
import { led } from './words.js'

const MINUTE = 60_000
/** What they wrote this long before Chief spoke up is what they were at; past it, how long it had been is said too. */
export const AT_MS = 30 * MINUTE
/** A second agent is told where they wrote to it this close to the first. */
const BESIDE_MS = 10 * MINUTE
/** How far back a time Chief broke in is looked for, and what they wrote before it. */
export const BACK_MS = 8 * 60 * MINUTE
/** Of their words, so much is said aloud: with the rest, one breath (speech.ts MOST_LETTERS). */
const WORDS = 120
/** Of so many agents, newest written to first, their own last words are read. */
const READ_AGENTS = 6
/** What Chief sends for them lands in the agent as theirs this soon after the exchange that sent it. */
const SENT_MS = 60_000

/** Where their words are: an agent and the message's number there. */
export interface Was {
  /** When Chief broke in, ISO; where it broke in twice with nothing of theirs between, the first time. */
  at: string
  of: Array<{ agent: string; n: number }>
}

const ASKS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops'])}(?:${[
  '(?:so |ok |okay )?where (?:was i|were we|did i (?:leave off|stop|get to))(?: (?:at|again|before that|before you (?:broke|cut) in|before that))*',
  'what (?:was i|were we) (?:doing|at|on|working on)(?: (?:again|before (?:that|you (?:broke|cut) in)))*',
  '(?:remind me )?what was i (?:doing|on)',
  '(?:mình|tôi|em|anh|chị)? ?(?:đang|vừa) (?:làm|ở) (?:gì|đâu|tới đâu)(?: (?:vậy|thế|nhỉ|nhể|rồi|đó|ta))*',
  '(?:nãy|lúc nãy|vừa nãy) (?:mình|tôi|em|anh|chị)? ?(?:đang )?làm (?:gì|tới đâu)(?: (?:vậy|thế|nhỉ|ta))*',
].join('|')})(?: (?:chief|please|then|nhỉ|vậy))*$`, 'u')
/** They ask what they were at before Chief broke in. */
export const asksWhereWas = (words: string): boolean => ASKS.test(plain(words))

/** Theirs, and not what Chief sent for them: it lands as theirs within a minute of the exchange that sent it. */
export const sentByChief = (past: readonly Exchange[], agent: string, at: number): boolean =>
  past.some((one) => one.sent?.some((sent) => sent.agent === agent) && at >= Date.parse(one.t) - 5_000 && at <= Date.parse(one.t) + SENT_MS)

/** Their own newest words to agents before [now], within BACK_MS, newest first. */
async function written(reader: Reader, past: readonly Exchange[], now: number): Promise<Array<{ agent: ChiefAgent; message: ChiefMessage }>> {
  const agents = reader.agents().filter((one) => one.person > 0 && Date.parse(one.personAt) > now - BACK_MS)
    .sort((a, b) => (a.personAt < b.personAt ? 1 : -1)).slice(0, READ_AGENTS)
  const found = await Promise.all(agents.map(async (agent) => (await reader.read(agent.id, { by: 'person', limit: 5 }))
    .filter((m) => Date.parse(m.at) <= now && Date.parse(m.at) > now - BACK_MS && !sentByChief(past, agent.id, Date.parse(m.at))).map((message) => ({ agent, message }))))
  return found.flat().sort((a, b) => (a.message.at < b.message.at ? 1 : -1))
}

/** The newest time Chief broke in, of [past]. */
const brokeIn = (past: readonly Exchange[]): Exchange | undefined => past.findLast((one) => one.was !== undefined)

/** What Chief keeps as it breaks in at [now]: their newest words, a second agent's where it was close; the first time it broke in where
 *  they wrote nothing since. */
export async function wasNow(reader: Reader, past: readonly Exchange[], now: number): Promise<Was> {
  const all = await written(reader, past, now), before = brokeIn(past)
  if (before?.was && !all.some(({ message }) => message.at > before.t)) return before.was
  const [first, ...rest] = all, second = first && rest.find(({ agent, message }) => agent.id !== first.agent.id && Date.parse(first.message.at) - Date.parse(message.at) <= BESIDE_MS)
  return { at: new Date(now).toISOString(), of: [first, second].flatMap((one) => (one ? [{ agent: one.agent.id, n: one.message.n }] : [])) }
}

/** "10:42", "10 giờ 42". */
function clock(at: number, tongue: Tongue): string {
  const time = new Date(at), hour = time.getHours(), minute = time.getMinutes()
  return tongue === 'vi' ? `${hour} giờ${minute ? ` ${minute}` : ''}` : `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`
}

/** Their words as anything spoken is: masked, no code, a few sentences; and what stands in for what was left out said in words, as the
 *  voice drops what is in brackets. */
const words = (message: ChiefMessage, tongue: Tongue): string => {
  const vi = tongue === 'vi'
  return outward(message.text, { most: WORDS, flat: true }).replaceAll(MASK, vi ? 'một khoá' : 'a key').replaceAll(CODE_LEFT_OUT, vi ? 'một đoạn code' : 'some code')
    .replace(` ${CUT_END}`, '…').replace(`${CUT_START} `, '…').replace(` ${CUT_MIDDLE} `, '… ')
}

/** It says that it is done, and not that it is not. */
const SAYS_DONE = /\b(?:done|finished|complete(?:d)?|all set)\b|\bxong\b|hoàn (?:thành|tất)/iu, NOT_DONE = /\b(?:not|n't|never|almost|nearly|once)\b[^.!?]{0,20}\b(?:done|finished|complete)|chưa (?:\p{L}+ )?xong/iu

/** How the agent stands now, of what they wrote to it. At rest it may be done or not: that is its own word, never its state's. */
function standsSaid(agent: ChiefAgent | undefined, name: string, { waits, said }: { waits: boolean; said: string | undefined }, tongue: Tongue): string {
  const vi = tongue === 'vi', state = agent?.state ?? 'gone'
  if (state === 'failed') return vi ? `${name} đã dừng vì lỗi.` : `${name} stopped on a failure.`
  if (waits) return vi ? `${name} đang chờ câu trả lời.` : `${name} waits for your answer.`
  if (state === 'idle') return said !== undefined && SAYS_DONE.test(said) && !NOT_DONE.test(said) ? vi ? `${name} nhắn lần cuối: "${said}"` : `${name} last said: "${said}"` : vi ? `${name} đang dừng.` : `${name} has stopped for now.`
  const of = {
    working: { en: `${name} is still working on it.`, vi: `${name} vẫn đang làm việc đó.` },
    asking: { en: `${name} asks you something.`, vi: `${name} đang có câu hỏi.` },
    stopped: { en: `${name} was stopped.`, vi: `${name} đã bị dừng.` },
    gone: { en: `${name} is closed now.`, vi: `${name} đã đóng.` },
  }[state]
  return of[vi ? 'vi' : 'en']
}

export interface WhereWasAround {
  reader: Reader
  past: readonly Exchange[]
  open: readonly Decision[]
  now: number
  tongue: Tongue
  nameOf(id: string): string
}

/** The answer, in one breath: where they were, what of it is still open, and what Chief broke in with if that still waits. Where nothing is
 *  known it says so, and never guesses from what the agents did. */
export async function whereWasSaid({ reader, past, open, now, tongue, nameOf }: WhereWasAround): Promise<string> {
  const vi = tongue === 'vi', away = reader.machines().filter((one) => !one.reachable).map((one) => one.name)
  const line = past.findLast((one) => one.was !== undefined && Date.parse(one.t) > now - BACK_MS)
  const isAway = (agent: ChiefAgent | undefined): boolean => agent !== undefined && away.includes(agent.machineName)
  const tail = (agents: Array<ChiefAgent | undefined>): string => { const names = [...new Set(agents.filter(isAway).map((one) => one!.machineName))]; return names.length ? ` ${awaySaid(names, tongue)}` : '' }
  if (!line?.was) {
    const [last] = await written(reader, past, now)
    const none = away.length
      ? vi ? `Trong 8 giờ qua chưa xen vào lần nào ở máy này, còn ${away.join(', ')} thì chưa liên lạc được.` : `I haven't broken in here in the last 8 hours, and I can't reach ${away.join(', ')} now.`
      : vi ? 'Trong 8 giờ qua chưa xen vào lần nào.' : "I haven't broken in in the last 8 hours."
    if (!last) return none
    const name = nameOf(last.agent.id), at = clock(Date.parse(last.message.at), tongue)
    return `${none} ${vi ? `Lần nhắn gần nhất là cho ${name} lúc ${at}: "${words(last.message, tongue)}"` : `You last wrote to ${name} at ${at}: "${words(last.message, tongue)}"`}`
  }
  const at = Date.parse(line.was.at), when = clock(at, tongue)
  const found = (await Promise.all(line.was.of.map(async ({ agent, n }) => {
    const [message] = await reader.read(agent, { after: n - 1, limit: 1 })
    // Theirs only while it is theirs: Listen may find that a message was a program's after all.
    return message?.n === n && message.from === 'person' ? [{ agent: reader.agent(agent), id: agent, message }] : []
  }))).flat()
  const [first, second] = found
  if (!first) {
    const ofAway = line.was.of.length && away.length ? ` ${awaySaid(away, tongue)}` : ''
    return vi ? `Không rõ: chỉ thấy được những gì nhắn cho các agent, và trước lúc xen vào (${when}) không có gì.${ofAway}` : `I don't know: I only see what you write to your agents, and there's nothing from you before I broke in at ${when}.${ofAway}`
  }
  const name = nameOf(first.id), gap = Math.round((at - Date.parse(first.message.at)) / MINUTE)
  const head = gap * MINUTE > AT_MS
    ? vi ? `Lúc xen vào (${when}), đã ${gap} phút không nhắn cho agent nào. Lần cuối là cho ${name}: "${words(first.message, tongue)}"` : `When I broke in at ${when}, you hadn't written to an agent for ${gap} minutes. The last was to ${name}: "${words(first.message, tongue)}"`
    : vi ? `Trước lúc xen vào (${when}), việc đang làm là ${name}: "${words(first.message, tongue)}"` : `Before I broke in at ${when}, you were on ${name}: "${words(first.message, tongue)}"`
  const also = second ? ` ${vi ? `Ngay trước đó là ${nameOf(second.id)}.` : `Just before, ${nameOf(second.id)}.`}` : ''
  const waits = (line.began ?? []).some((id) => open.some((d) => d.id === id)) ? ` ${vi ? 'Việc xen vào lúc đó vẫn còn chờ.' : 'And what I broke in with still waits.'}` : ''
  const [itsLast] = first.agent?.state === 'idle' ? await reader.read(first.id, { by: 'agent', limit: 1 }) : []
  const stands = standsSaid(first.agent, name, { waits: open.some((d) => d.agent === first.id), said: itsLast && words(itsLast, tongue) }, tongue)
  return `${head} ${stands}${also}${waits}${tail([first.agent, second?.agent])}`
}
