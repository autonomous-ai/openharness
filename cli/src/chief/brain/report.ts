/**
 * What came of an order that went through Chief: once the agent has done it, one short sentence of news ("Shelf is done: the new
 * photo is up."), so that nobody goes from terminal to terminal to see.
 *
 * It follows from what is there already and is kept nowhere: the talk's lines have what was sent to whom and what they were
 * told of since, on every computer the same, and the reader has what the agent did with it. A failure and a question of the
 * agent's own are decisions, never a report; what they typed themselves they are looking at.
 */
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader } from '../types.js'
import type { Exchange } from './brief.js'
import { factHolds, invented, unspeakable } from './check.js'
import { quoted, withoutOrders } from './describe.js'
import { content, isBare, plain, shares, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { handles } from './names.js'
import { countSaid } from './picking.js'
import { prompt } from './prompts.js'
import { LookFailed } from './reason.js'
import type { Reason } from './second.js'
import { MOST_LETTERS, notPlain, sayable, sentences } from './speech.js'
import { asks } from './still.js'

/** After an agent's turn: whether it goes on by itself, and whether a command of its own still runs, is known by then. */
const SETTLE_MS = 5_000
/** While something of it still runs it is looked at again this often. A server that is left on never ends: past the last of
 *  these its turn's end is the end. */
const LOOK_MS = 60_000
const RUNS_MS = 10 * 60_000
/** Those that are done within this of the last one told are told together. */
const APART_MS = 10 * 60_000
/** News of a day at most: it is told in the morning, and not next week. */
const LATELY_MS = 24 * 60 * 60_000
/** With no sentence of the model's by then, code has its own. */
const SENTENCE_MS = 20_000
/** What it may think and write for one sentence. */
export const REPORT_TOKENS = { thinking: 1_024, maxTokens: 1_500 }
/** Words that quote nothing of theirs ("yes", an option on its screen) are found by when they came. The clocks of two
 *  computers may differ by a little, and an agent can take a minute to take them. */
const NEAR_MS = { before: 30_000, after: 3 * 60_000 }
const SAID_LETTERS = 110
/** A sentence of the agent's own may be a little longer: it is said as it stands. */
const OWN_LETTERS = 130
const WORDS_LETTERS = 6_000
const MESSAGES = 6

/** A line of the talk, as far as this follows from it. [reported]: the ids of those they were told of with it. */
export type Line = Pick<Exchange, 't' | 'heard' | 'sent' | 'landed'> & { reported?: string[] }

export interface Report {
  /** The same on every computer and after a restart: the talk's line that tells of it keeps this. */
  id: string
  agent: string
  /** What they had said to Chief. */
  order: string
  /** What came of it, as it is said. */
  said: string
  /** When it was done, ISO. */
  since: string
}

export interface Reports {
  /** Each line of the talk, oldest first: those of before, this computer's own and those of another. */
  line(line: Line): void
  /** What may be told now, the first that was done first. */
  rows(): Report[]
  close(): void
}

/** It says itself that more is to come. */
const WAITS = /\b(?:(?:is|are|still|now) running(?: in the background)?|in the background|in progress|kicked off|(?:I|we)(?:['’]ll| will) (?:report|update|let you know|check|continue|follow up|come back|keep|wait|be back)|waiting (?:for|on)|still (?:building|testing|uploading|going)|(?:once|when|after|until) (?:it|they|that|this|the [\w ]{2,30}) (?:is|are|has|have|finish(?:es)?|completes?|ends?|comes?)\b[^.]{0,40}(?:I|we)(?:['’]ll| will)?)\b|(?:đang chạy|đang đợi|đang chờ|còn chạy|sẽ báo|xong sẽ|chờ kết quả)/iu
/** Or that something was left undone. */
const LEFT = /\b(?:could ?n['’]?o?t|can ?n['’]?o?t|unable to|did ?n['’]?o?t (?:manage|work|finish|get|find|reach|fit|include)|not (?:yet )?(?:done|finished|able|possible|included|covered)|still (?:missing|open|broken|fails?|failing)|only part(?:ly|ially)?|partially|partly|left out|no way to)\b|(?:chưa (?:được|xong|làm)|không (?:được|thể|làm được)|còn thiếu|mới xong một phần)/iu
/** What asks nothing: "let me know if you would like it bigger". */
const COURTESY = /[^.!?\n]*\b(?:let me know if|happy to|feel free|if you(?:['’]d| would)? (?:like|want|prefer|need)|just say (?:so|the word)|nếu (?:cần|muốn)|cứ (?:nói|bảo))\b[^.!?\n]*[.!]?(?=\s|$)/giu
/** Beside those that check.ts knows: files that people hear of too, and that say nothing aloud. */
const FILE = /\b[\w-]+\.(?:jpe?g|png|webp|gif|svg|pdf|csv|xlsx?|docx?|pptx?|html?|css|mp[34]|mov|zip|txt|log|sql|xml|env)\b/i
const unsaid = (text: string, order: string): string | undefined => unspeakable(`${text}?`) ?? (FILE.test(text) ? 'it holds the name of a file' : notPlain(text, order))
/** All they wanted was that it stops or waits: "it has stopped" is no news. "Stop showing the old prices" is work. */
const HALTS = /^(?:please )?(?:(?:stop|wait|pause|hold(?: on| off)?)(?: (?:it|everything|that|this|there|working|now|please|for (?:now|today|me|a (?:bit|while|moment|minute))|the \p{L}+|(?:until|till) .+))*|(?:tạm )?(?:dừng|ngưng|chờ|đợi|nghỉ)(?: (?:lại|đi|hết|làm|nhé|(?:cho )?(?:tới|đến) .+))*)$/u
/** It has only understood, and done nothing yet. */
const HEARD = /^(?:got it|understood|noted|ok(?:ay)?|sure|will do|on it|right|đã hiểu|rõ rồi|vâng|dạ)\b/iu
const HEARD_LETTERS = 160
/** Words that say only that it is done. */
const DONE = new Set('done finished finish complete completed ready everything asked order task work all set now has been is are it that what you for wanted requested successfully xong rồi hoàn thành việc hết đã làm'.split(' '))
const NOT = /\b(?:not|no|but|except|still|only|without|\w+n['’]t)\b|(?:chưa|không|nhưng|trừ|còn)/iu

const isDone = (who: string, what: string, tongue: Tongue, isPart = false): string => (tongue === 'vi' ? `${who} xong ${isPart ? 'một phần' : 'rồi'}: ${what}.` : `${who} is ${isPart ? 'partly ' : ''}done: ${what}.`)
const inside = (text: string): string => text.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())

/** What the model wrote, as it is said, or why it is not. [words]: the agent's own since the order. */
export function readReport(written: string, { who, order, words, tongue }: { who: string; order: string; words: string; tongue: Tongue }): { said: string } | { not: 'not done' | 'unreadable' | 'unsayable'; why: string } {
  let found: { done?: unknown; said?: unknown }
  try { found = JSON.parse(written.slice(written.indexOf('{'), written.lastIndexOf('}') + 1)) as typeof found } catch { return { not: 'unreadable', why: 'what it wrote is not in the form it was asked for' } }
  if (found?.done === 'no') return { not: 'not done', why: 'by the agent\'s words it is not done' }
  if (found?.done !== 'yes' && found?.done !== 'part') return { not: 'unreadable', why: 'it did not say whether it is done' }
  const no = (why: string): { not: 'unsayable'; why: string } => ({ not: 'unsayable', why })
  const all = typeof found.said === 'string' ? found.said.replace(/\s+/g, ' ').trim() : '', own = all.replace(/^[^:.!?]{0,60}?(?: is (?:partly )?done| xong(?: rồi| một phần)?):\s*/iu, '')
  const what = inside(sayable(own, SAID_LETTERS)).replace(/[.!\s]+$/, ''), isPart = found.done === 'part', source = `${words}\n${order}`
  if (!what) return no('it gave no sentence')
  if (own.length > SAID_LETTERS || what.endsWith('…')) return no('too long to say in one breath')
  if (what.includes('?')) return no('it asks instead of telling')
  if (what.split(' ').every((word) => DONE.has(plain(word)))) return no('it says only that it is done')
  if (wrongTongue(what, tongue)) return no('it is in the other language')
  const bad = unsaid(own, order)
  if (bad) return no(bad)
  const number = invented(what, [source])
  if (number) return no(`it says ${number}, which is in none of the agent's words`)
  const name = (what.match(/(?<=\S\s)\p{Lu}[\p{L}\p{N}]+/gu) ?? []).find((one) => !plain(source).split(' ').includes(plain(one)))
  if (name) return no(`it names ${name}, which is in none of the agent's words`)
  // In another language than the agent's no program can hold them side by side.
  if (!wrongTongue(words, tongue) && !factHolds(what, { text: source, at: new Date(0).toISOString() })) return no('the agent has not said that')
  if (!isPart && LEFT.test(words) && !NOT.test(what)) return no('it hides that something was left undone')
  return { said: isDone(who, what, tongue, isPart) }
}

/** Code's own sentence: the first of the agent's words that is about what they asked for and that a person can listen to, else
 *  what they asked for. Nothing where its words leave a doubt whether that is done. */
function ownReport({ who, order, words, tongue }: { who: string; order: string; words: string; tongue: Tongue }): string | undefined {
  if (LEFT.test(words) || (HEARD.test(words.trim()) && words.length <= HEARD_LETTERS)) return undefined
  const isVi = tongue === 'vi'
  const all = words.split(/\n+/).filter((line) => !/^\s*(?:#|\||```|[-*•]\s|\*\*[^*]+\*\*:?\s*$)/.test(line)).flatMap((line) => sentences(sayable(line.replace(/ ?\([^()]*\)/g, ''), WORDS_LETTERS)))
  const first = all.find((one) => one.length <= OWN_LETTERS && content(one).length > 1 && shares(one, order) && !wrongTongue(one, tongue) && !unsaid(one, order) && !one.endsWith('…'))
  if (first) return `${who} ${isVi ? 'xong rồi. Nó viết' : 'is done. It says'}: ${first.replace(/[.!\s]*$/, '.')}`
  const what = inside(order.replace(/^(?:(?:please|ok|okay|chief|can you|could you) )*(?:tell|ask|have|get|let|remind) .{1,60}? (?:to |(?=how|what|why|when|where|who|which|if|whether)(?!\S+ to ))/iu, '').replace(/^(?:bảo|nhắn|nói với|kêu|nhờ|dặn) \S+ (?:là )?/iu, '')).replace(/[.!?\s]+$/, '')
  return what.length > OWN_LETTERS ? undefined : isVi ? `${who} xong việc này: ${what}.` : `${who} is done with this: ${what}.`
}

/** An order, and what its agent wrote since, the newest last. [given]: the order as the agent got it. */
export interface Ended { who: string; heard: string; given: string; since: string[]; tongue: Tongue }
/** One sentence of what came of it, the model's or code's own. Undefined: it is not done, or nobody can say so. */
export async function writeReport({ who, heard, given, since, tongue }: Ended, { reason, signal, log }: { reason: Reason; signal: AbortSignal; log: Log }): Promise<string | undefined> {
  const last = since.at(-1) ?? '', about = { who, order: given.split('\n')[0], words: last, tongue }
  const text = [`They said to ${who}, through you: "${heard}"`, `It was given:\n${quoted(given.slice(0, 1_200))}`, `It wrote since:\n\n${since.map((one) => quoted(one.slice(one === last ? -WORDS_LETTERS : -WORDS_LETTERS / MESSAGES))).join('\n\n')}`, `Write "said" in ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`].join('\n\n')
  const slow = new AbortController(), late = setTimeout(() => slow.abort(), SENTENCE_MS)
  try {
    const written = await Promise.race([reason({ system: prompt('report'), text, signal: AbortSignal.any([signal, slow.signal]) }), new Promise<never>((_, no) => { slow.signal.addEventListener('abort', () => no(new LookFailed('timeout')), { once: true }) })])
    const read = readReport(written.text, about)
    if ('said' in read) return read.said
    log(`report: ${read.not}`)
    return read.not === 'not done' ? undefined : ownReport(about)
  } catch (error) {
    if (!signal.aborted) log(`report: no sentence of the model's: ${error instanceof LookFailed ? error.kind : errorKind(error)}`)
    return ownReport(about)
  } finally { clearTimeout(late) }
}

/** All that is told at once: one as it is, and of several what came of each, as many as fit into one breath. */
export function reportSaid(rows: readonly Report[], names: ReadonlyMap<string, string>, tongue: Tongue): string {
  if (rows.length < 2) return rows[0]?.said ?? ''
  const isVi = tongue === 'vi', count = countSaid(rows.length, tongue).replace(/^./u, (first) => first.toUpperCase())
  const each = rows.map(({ agent, said }) => `${names.get(agent) ?? 'One'}: ${inside(said.replace(/^.*?(?: is (?:partly )?done| xong (?:rồi|một phần|việc này))(?:\. (?:It says|Nó viết)| with this)?: /u, ''))}`)
  const more = (n: number): string => (n ? isVi ? ` Và ${countSaid(n, 'vi')} việc nữa.` : ` And ${countSaid(n, 'en')} more.` : '')
  const say = (n: number): string => `${count} ${isVi ? 'việc xong rồi' : 'are done'}. ${each.slice(0, n).join(' ')}${more(rows.length - n)}`
  return [3, 2].filter((n) => n <= rows.length).map(say).find((text) => text.length <= MOST_LETTERS) ?? say(1)
}

/** Words of theirs that went to an agent. */
interface Order { id: string; t: number; heard: string; text?: string; held?: string; tongue: Tongue }

export function openReports({ reader, waits, reason, log, now = Date.now, changed }: {
  reader: Reader
  /** The decisions that wait for them. */
  waits: () => Decision[]
  reason: Reason
  log: Log
  now?: () => number
  /** There is something to tell. */
  changed: () => void
}): Reports {
  /** By agent, oldest first. */
  const orders = new Map<string, Order[]>()
  const told = new Set<string>()
  let tongue: Tongue = 'en', lastTold = -Infinity, isClosed = false
  let due: NodeJS.Timeout | undefined
  /** What is known of an agent's newest order. [n]: the last message it is looked at with. [isOver]: that look gave
   *  nothing. [isWaiting]: something of it still runs, and it is looked at again. */
  interface Known { stop: AbortController; timer?: NodeJS.Timeout; row?: Report; n: number; isOver?: true; isWaiting?: boolean }
  const known = new Map<string, Known>()

  const drop = (id: string): void => {
    const was = known.get(id)
    known.delete(id)
    was?.stop.abort()
    clearTimeout(was?.timer)
  }

  /** Which of theirs message [m] is, when it went through Chief: by its text, by what they said aloud, which it quotes, or, where
   *  it can quote nothing, as the first of theirs after that. [earlier]: what was written before it. */
  const orderIn = (id: string, m: ChiefMessage, earlier: ChiefMessage[]): Order | undefined => {
    const at = Date.parse(m.at), text = plain(m.text)
    return orders.get(id)?.findLast((one) => {
      if (one.text !== undefined) return plain(one.text) === text
      const heard = plain(one.heard), from = one.t - NEAR_MS.before
      if (at < from) return false
      return (heard.includes(' ') && text.includes(heard)) || (at <= one.t + NEAR_MS.after && !earlier.some((other) => other.from === 'person' && Date.parse(other.at) >= from))
    })
  }

  /** The agent, where its turn is over and the newest that was said to it are the person's own words. */
  const over = (id: string): ChiefAgent | undefined => {
    const agent = reader.agent(id)
    return agent && (agent.state === 'idle' || agent.state === 'stopped') && agent.person > 0 && agent.answered === agent.person && agent.last > agent.person ? agent : undefined
  }
  /** An agent that it started is still at it. */
  const helps = ({ name, machine }: ChiefAgent): boolean => reader.agents().some((one) => one.startedBy === name && one.machine === machine && one.state === 'working')

  const look = async (id: string, mine: Known): Promise<void> => {
    const { signal } = mine.stop, again = (ms: number): void => { mine.isWaiting = !signal.aborted; if (mine.isWaiting) mine.timer = setTimeout(() => { mine.isWaiting = false; void run(id, mine) }, ms) }
    const agent = over(id)
    if (!agent) return
    const earlier = await reader.read(id, { before: agent.person + 1, limit: MESSAGES * 4 }), asked = earlier.pop()
    const order = asked && orderIn(id, asked, earlier)
    if (!order || told.has(order.id) || HALTS.test(plain(asked.text.split('\n')[0]))) return
    const since = (await reader.read(id, { before: agent.last + 1, limit: 4 * MESSAGES })).filter(({ n, from }) => n > agent.person && from === 'agent').slice(-MESSAGES), last = since.at(-1)
    if (signal.aborted || !last || now() - Date.parse(last.at) > LATELY_MS) return
    const words = withoutOrders(last.text)
    // Its own question is a decision's, and so is what it left open since.
    if (asks(words.replace(COURTESY, ' ')) || WAITS.test(words) || waits().some((d) => d.agent === id && d.message > agent.person)) return
    const isNew = now() - Date.parse(last.at) < RUNS_MS
    if (isNew && (helps(agent) || await reader.runs(id) !== 0)) return again(LOOK_MS)
    if (signal.aborted) return
    const given = asked.text.split('\n')[0]
    const read = await writeReport({ who: handles(reader.agents()).get(id) ?? 'It', heard: order.heard, given: asked.text, since: since.map(({ text }) => withoutOrders(text)), tongue: order.tongue }, { reason, signal, log })
    if (signal.aborted || !read) return
    // "Yes" is no order: what it stood for is.
    mine.row = { id: order.id, agent: id, order: isBare(order.heard) ? given : order.heard, said: read, since: last.at }
    tellThem()
  }

  const run = (id: string, mine: Known): Promise<void> => look(id, mine).then(() => { if (!mine.row && !mine.isWaiting) mine.isOver = true }, (error) => {
    log(`report: an agent could not be looked at: ${errorKind(error)}`)
    if (!mine.stop.signal.aborted) mine.timer = setTimeout(() => { void run(id, mine) }, LOOK_MS)
  })

  /** From now on what it says is looked at anew: once it is still for a moment. */
  const watch = (id: string): void => {
    const agent = over(id), had = known.get(id)
    if (!agent || !orders.has(id)) return drop(id)
    // Nothing was said since: a row that is there stands, and a look that is under way goes on.
    if (had && had.n === agent.last && !had.isOver) return
    drop(id)
    const mine: Known = { stop: new AbortController(), n: agent.last }
    known.set(id, mine)
    mine.timer = setTimeout(() => { void run(id, mine) }, SETTLE_MS)
  }

  const ready = (): Report[] => [...known.entries()].flatMap(([id, { row, n }]) => (row && !told.has(row.id) && over(id)?.last === n ? [row] : [])).sort((a, b) => a.since.localeCompare(b.since))
  /** At once, or ten minutes after the last that was told. */
  const tellThem = (): void => {
    clearTimeout(due)
    if (isClosed || !ready().length) return
    const wait = lastTold + APART_MS - now()
    if (wait <= 0) return changed()
    due = setTimeout(tellThem, wait)
  }

  const unfollow = reader.follow(({ agent }) => {
    if (orders.has(agent.id)) watch(agent.id)
    // One that another had started is over: that one may be done with it.
    if (agent.startedBy) for (const [id, mine] of [...known]) { const starter = reader.agent(id); if (starter && mine.isWaiting && starter.name === agent.startedBy) { drop(id); watch(id) } }
  })

  return {
    line({ t, heard, sent, landed, reported }) {
      const at = Date.parse(t)
      if (heard) tongue = tongueOf(heard, tongue)
      if (reported?.length) {
        for (const id of reported) told.add(id)
        lastTold = Math.max(lastTold, at)
        for (const [id, { row }] of known) if (row && told.has(row.id)) drop(id)
      }
      if (now() - at > LATELY_MS) return
      if (landed && !landed.ok) for (const [id, all] of orders) orders.set(id, all.filter(({ held }) => held !== landed.id))
      for (const { agent, ok, id: held, text } of sent ?? []) {
        if (!ok) continue
        orders.set(agent, [...(orders.get(agent) ?? []).filter((one) => now() - one.t <= LATELY_MS), { id: `${t} ${agent}`, t: at, heard, tongue, ...(text !== undefined && { text }), ...(held && { held }) }])
        watch(agent)
      }
    },
    rows: () => (lastTold + APART_MS > now() ? [] : ready()),
    close() {
      isClosed = true
      unfollow()
      clearTimeout(due)
      for (const id of [...known.keys()]) drop(id)
    },
  }
}
