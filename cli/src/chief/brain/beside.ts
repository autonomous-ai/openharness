/**
 * What was written of what they ask, put beside their question before the model begins. Nothing else that it reads has it: a project has
 * six lines on the page and an agent one, with its last words. "Is my cover ready?" was answered from another agent with that word in its
 * name, though the one that makes the cover had told them of it four times that night (2026-12-30).
 */
import { hasOf, wantedOf } from '../listen/search.js'
import { asksFor } from './askedFor.js'
import { asksIn, outward } from './outward.js'
import type { ChiefAgent, ChiefMessage, Reader } from '../types.js'
import { withoutOrders } from './describe.js'
import { asksDecided, content, decidedOf, isBare, isYesOrNo, plain } from './heard.js'
import { holdsNone, isOfKey, veiled, veiledFound } from './notAloud.js'
import { mentioned } from './names.js'
import { stamp } from './page.js'

/** With more of them the one that tells it is not seen. */
const SHOWN = 6
/** What has less of their words is about something else. */
const LEAST = 0.5
/** Of the agents that they or Chief just spoke of, so many are read, and of each so many messages. */
const ABOUT = 2, NEWEST = 12
/** So far back an agent's own questions are looked for, and so many of them are told. */
const ASKED_BACK = 30, ASKED = 3
/** What they ask is of these days, and this is read while they wait. The model may look for what is older. */
const BACK_MS = 7 * 24 * 60 * 60_000
/** Alone they name nothing: "is it done yet?" is about what was just spoken of. */
const NAMES_NOTHING = new Set(content('done ready finished works working working going start started stop stopped ends over new old good better best bad big small long short next last soon already again back right left '
  + 'time today tonight tomorrow yesterday morning evening night day week month hour minute people everybody everyone somebody update updates status progress happened happening latest project agent agents team '
  + 'yet longer take taking come problem problems trouble worry else told say said ask asked worth wait important doing done plan point expensive cheap went wrong safe true sure matter question answer idea reason since way thing things '
  + 'xong chưa chạy hôm nay tối mai sáng chiều tuần tháng bao giờ phút mới cũ tốt xấu dự án ai làm thế sao vấn đề về việc cái vì tại'))
/** "What are the tests saying?" is of the tests, and every message says something. In "the tell me more thing" it is what the thing is called. */
const SAYING = new Set(content('say says saying said tell telling told ask asking asked mean means meant know knows think thinks'))
const CALLED_SO = /(?:^| )(?:the|that|this|your|my|our) (\p{L}+)(?= \p{L})/gu
/** "Is that important?", "did it restart?": of what was just spoken of, whatever else has that one word. */
/** They ask on from what they have just heard. */
const FROM_BEFORE = /^(?:(?:and(?! (?:when|where|who|why|how|what|which|is|are|was|were|do|does|did|will|can|has|have) (?!about))|what about|how about|còn|thế còn) )|(?:^| )(?:they|them|their|theirs|họ|tụi nó)(?= |$)/u
const OF_IT = /(?:^| )(?:it|its|that|this|those|these|nó|(?:cái|vụ|việc) (?:đó|này))(?= |$)/u

/** What [heard] names, without the words that name nothing by themselves. */
export const naming = (heard: string): string[] => [...new Set(content(heard))].filter((word) => !NAMES_NOTHING.has(word))
const HOURS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'], MINUTES: Record<string, number> = { ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 }
const TIME = new RegExp(`(?<=^| )(${HOURS.join('|')}) (?:oh (five)|(${Object.keys(MINUTES).join('|')})(?: (five))?)(?= |$)`, 'gu')
/** The times of [heard] as they are written: "five fifteen" is 5:15, or 17:15. */
const timesIn = (heard: string): string[] => [...plain(heard).matchAll(TIME)].flatMap(([, hour, oh, tens, five]) => {
  const at = HOURS.indexOf(hour!) + 1, minutes = String((tens ? MINUTES[tens]! : 0) + (oh || five ? 5 : 0)).padStart(2, '0')
  return [`${at}:${minutes}`, `${(at + 12) % 24}:${minutes}`]
})
/** What they call theirs an agent calls "your": of "is my cover ready?" it is the one that writes "your cover". */
const THEIRS = /(?:^| )(?:my|our) ((?:[\p{L}\p{N}]+ )?[\p{L}\p{N}]+)/gu
function yoursOf(heard: string): RegExp | undefined {
  const what = [...plain(heard).matchAll(THEIRS)].flatMap(([, thing]) => content(thing!)).map((word) => word.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  return what.length ? new RegExp(`(?<![\\p{L}])your\\s+(?:[\\p{L}\\p{N}]+\\s+)?(?:${what.join('|')})`, 'iu') : undefined
}

/** "Why?", "how come?", "when was that?": they ask on, of what they have just heard. "What do you think?" and "what time is it?" are of something else. */
const ASKS_ON = /^(?:(?:and|but|so) )?how$|(?:^| )(?:why|how come|how so|since when|what for|vì sao|tại sao|sao vậy|sao thế|từ khi nào)(?= |$)/u, TIME_IS_IT = /(?:^| )what (?:time|day|date|month|year) is it(?= |$)/u
const asksOn = (heard: string): boolean => { const said = plain(heard); return (ASKS_ON.test(said) || OF_IT.test(said)) && !TIME_IS_IT.test(said) }
const FOR_WHY = /(?:^| )(?:why|how come|vì sao|tại sao|(?<!(?:có|làm|không|chẳng|chưa) )sao (?:vậy|thế|lại|không|chưa))(?= |$)/u
/** They ask for a reason, in a question of any length. */
export const asksReason = (heard: string): boolean => FOR_WHY.test(plain(heard))
const FOR_HOW = /^(?:(?:and|but|so) )?how(?: (?:did (?:it|that|they|he|she) do (?:it|that|this)|was (?:it|that|this) done))?$|(?:^| )(?:bằng|làm) cách nào$/u
/** They ask how what they have just heard was done, and not how it stands. */
export const asksHow = (heard: string): boolean => FOR_HOW.test(plain(heard))
/** With more of it the model takes longer to its first word than it did for its own look. */
const MOST_LETTERS = 4_000

interface Beside { nameOf(agent: ChiefAgent): string; now: number; /** What Chief said to them last. */ before?: string }
type Line = { at: string; line: string }
type Of = { agent: ChiefAgent; message: ChiefMessage; /** It wrote that behind another order of theirs than the one it was found by. */ isOfOther?: boolean }

/** One line for each, once, as Talk may have it: its model is of others, so no code, and no more than a message's few sentences (outward.ts). */
function linesOf(found: ReadonlyArray<Of>, near: string, nameOf: Beside['nameOf']): Line[] {
  const seen = new Set<string>()
  return found.flatMap(({ agent, message, isOfOther }) => {
    const text = outward(message.from === 'person' ? message.text : withoutOrders(message.text), { near })
    if (seen.has(text)) return []
    seen.add(text)
    return [{ at: message.at, line: `${stamp(message.at)} · ${message.from === 'person' ? `they wrote to ${nameOf(agent)}` : `${nameOf(agent)} wrote to them${isOfOther ? ', behind another order' : ''}`}: "${text}"` }]
  })
}
const oldestFirst = (lines: Line[]): string[] => lines.sort((a, b) => (a.at < b.at ? -1 : 1)).map(({ line }) => line)
/** Agents they write to themselves. */
const theirs = (reader: Reader): ChiefAgent[] => reader.agents().filter((agent) => agent.person && agent.state !== 'gone')

/** The words to look for. "Why?" names nothing: it is of what was just said to them. */
function wordsFor(heard: string, before = ''): { words: string[]; isOwn: boolean; /** They named it themselves. */ isNamed: boolean } {
  const isOwn = asksDecided(heard), called = new Set([...plain(heard).matchAll(CALLED_SO)].flatMap(([, word]) => content(word!)))
  const times = timesIn(heard), its = times.length ? plain(heard).replace(TIME, '') : heard
  const words = [...new Set([...content(isOwn ? decidedOf(its) : its), ...times])].filter((word) => !SAYING.has(word) || called.has(word))
  const isNamed = naming(words.join(' ')).length + times.length >= (OF_IT.test(plain(heard)) ? 2 : 1)
  // The search takes the first eight: of two sentences they ask on from the last.
  const last = asksOn(heard) ? before.split(/(?<=[.!?])\s+/).reverse().join(' ') : ''
  return { words: isNamed ? words : naming(last).filter((word) => !SAYING.has(word)), isOwn, isNamed }
}

/** Whether [heard] names what it asks of. */
export const namesIt = (heard: string): boolean => wordsFor(heard).isNamed

/** What came of an order is read in one piece, from so far before it: as far as search looks for what is kept to the person (notAloud.ts), or a password would be given on. */
const BEFORE = 60
/** An order with more behind it is another day's. */
const SINCE = 1_000
/** "Make it shorter.": they go on of the same. "Fix the bike page so that it loads fast." is something else. */
const isOfSame = (text: string): boolean => isBare(text) || isYesOrNo(text) || OF_IT.test(plain(text).split(' ').slice(0, 3).join(' '))
/** An order of theirs is found by its words, and what the agent answered need not repeat them: "What is missing is the name of the second singer." was no part of what was found
 *  of the radio show, and "Nobody has said what's missing." was heard 6 times of 12 (2027-01-02). Of each agent with an order that search [found]: the first and the newest since
 *  that have most of the [words] that the order has not, and the newest of that matter and of all, as what was missing may be there by now. [closest]: of
 *  those with any of these words, the most first. */
async function answersTo(reader: Reader, found: ReadonlyArray<Of>, words: readonly string[]): Promise<{ closest: Of[]; newest: Of[] }> {
  // "Get the export ready." is no order of a cover, where they ask whether that is ready.
  const all = words.join(' '), named = naming(all), orders = found.filter(({ message: { from, text } }) => from === 'person' && hasOf(named, text.toLowerCase()) && asksFor(text, all))
  const wanted = wantedOf(all).filter((word) => !orders.some(({ message }) => hasOf([word], message.text.toLowerCase()))), bits = (text: string): number => hasOf(wanted, text.toLowerCase()).toString(2).replaceAll('0', '').length
  const agents = [...new Map(orders.map(({ agent }) => [agent.id, agent])).values()].slice(0, SHOWN)
  const its = (await Promise.all(agents.map(async (agent) => {
    const asked = orders.filter((one) => one.agent.id === agent.id).map(({ message }) => message.n), newest = (await reader.read(agent.id, { limit: 1 }))[0]?.n ?? 0
    const read = veiled(await reader.read(agent.id, { limit: Math.min(SINCE, newest - Math.min(...asked) + 1 + BEFORE) })), first = read.findIndex(({ n }, at) => asked.includes(n) && (at >= BEFORE || read.length < SINCE))
    if (first < 0) return []
    // An answer may come late, or to another agent: behind any word of a password only what has their words, or surely holds none.
    const key = read.findIndex(({ from, text }) => from !== 'agent' && isOfKey(text)), isKept = (text: string, at: number): boolean => key >= 0 && at > key && !bits(text) && !holdsNone(text, true)
    const wrote = read.filter(({ from, text }, at) => at > first && from === 'agent' && text.trim() && !isKept(text, at)), told = wrote.filter(({ update }) => !update), since = told.length ? told : wrote
    let isOf = false
    const ofIt = read.filter((message, at) => {
      if (message.from === 'person') isOf = asked.includes(message.n) || (isOf && (isOfSame(message.text) || (read[at - 1]?.from === 'agent' && asksIn(read[at - 1]!.text))))
      return isOf && since.includes(message)
    })
    const most = Math.max(0, ...since.map(({ text }) => bits(text))), best = most ? since.filter(({ text }) => bits(text) === most) : []
    // What came behind another order is told as that, or it would be taken for the matter that they ask of. Not with the order: a password may be in their own words.
    return [{ most, lines: [...new Set([best[0], best.at(-1), ofIt.at(-1), since.at(-1)])].flatMap((message) => (message ? [{ agent, message, isOfOther: !ofIt.includes(message) }] : [])) }]
  }))).flat().sort((a, b) => b.most - a.most)
  return { closest: its.filter(({ most }) => most > 0).flatMap(({ lines }) => lines).slice(0, SHOWN - 2), newest: its.filter(({ most }) => !most).flatMap(({ lines }) => lines) }
}

/** The lines of it, the oldest first: between the person and the agents they write to themselves. None where nothing is named. */
export async function beside(reader: Reader, heard: string, { nameOf, now, before }: Beside): Promise<string[]> {
  const { words, isOwn } = wordsFor(heard, before), agents = theirs(reader).map(({ id }) => id)
  if (!agents.length || !words.length) return []
  const yours = isOwn ? undefined : yoursOf(heard)
  const found = await reader.search(words.join(' '), { agents, by: isOwn ? ['person'] : ['person', 'agent'], limit: SHOWN * 4, since: new Date(now - BACK_MS).toISOString(), ...(yours && { called: yours }) })
  const its = await veiledFound(reader, found.filter(({ part }) => part >= LEAST)), near = words.join(' ')
  // What they ask of their own words is not answered by an agent's.
  const { closest, newest } = isOwn ? { closest: [], newest: [] } : await answersTo(reader, its, words)
  return oldestFirst(linesOf([...closest, ...its, ...newest], near, nameOf).slice(0, SHOWN))
}

/** The newest that these agents wrote, as far as it goes on where the line on them in the page's news ends ([shown] letters): "Bakery hasn't said which costs less." was
 *  said of a message whose last sentence told it (2026-12-31). Whoever they write to themselves or not: it is what the two are talking of. */
export async function lastOf(reader: Reader, ids: readonly string[], heard: string, { nameOf, shown }: { nameOf: Beside['nameOf']; shown: number }): Promise<string[]> {
  const agents = reader.agents().filter(({ id }) => ids.includes(id)).slice(0, ABOUT)
  const all = await Promise.all(agents.map(async (agent) => ({ agent, message: veiled(await reader.read(agent.id, { limit: NEWEST })).findLast(({ from, text }) => from === 'agent' && text.trim()) })))
  const cut = all.flatMap(({ agent, message }) => (message && outward(withoutOrders(message.text), { flat: true }).length > shown ? [{ agent, message }] : []))
  return linesOf(cut, wordsFor(heard).words.join(' '), nameOf).map(({ line }) => line)
}

/** What this one asked them lately, and what was said there since: they want to hear its question, and it has no card, or none yet. Its last word was of the other thing it had asked, and
 *  they heard "Bakery hasn't asked you anything yet." (2026-12-31). */
export async function askedBy(reader: Reader, id: string, { nameOf }: { nameOf: Beside['nameOf'] }): Promise<string[]> {
  const agent = reader.agent(id), all = agent ? veiled(await reader.read(id, { limit: ASKED_BACK })).filter(({ text }) => text.trim()) : []
  const isAsked = (message: ChiefMessage): boolean => message.from === 'agent' && asksIn(message.text), since = all.slice(Math.max(0, all.findIndex(isAsked)))
  if (!agent || !since.some(isAsked)) return []
  // What it asked and what they answered is never what is left out. A second "Yes." is the answer to the second question, so each is told.
  const asked = since.filter(isAsked).slice(-ASKED), answers = asked.flatMap((one) => since.find((message) => message.n > one.n && message.from !== 'agent') ?? []), told = new Set([...asked, ...answers, ...since.filter(({ from }) => from === 'person').slice(-ASKED), ...since.slice(-ASKED)])
  return since.filter((message) => told.has(message) && message.n >= asked[0]!.n).map((message) => {
    const isTheirs = message.from === 'person', text = outward(isTheirs ? message.text : withoutOrders(message.text), isAsked(message) ? { asks: true, flat: true } : { near: '' })
    return `${stamp(message.at)} · ${isTheirs ? `they wrote to ${nameOf(agent)}` : message.from === 'agent' ? `${nameOf(agent)} wrote to them` : `another agent or a program wrote to ${nameOf(agent)}`}: "${text}"`
  })
}

/** Where none of that tells it: what was written of it at any time, and the newest of the agents it is about, without what they were [given] already. The model called
 *  a tool for this, and each time that was a round of its own: 0.7 to 3 s, for a look of 0.1 s (2026-12-31). [isAll]: there is no more to be found by other words. */
export async function further(reader: Reader, heard: string, { nameOf, before = '', given, of = [] }: Beside & { given: readonly string[]; /** Whom the two are talking of, where neither names one. */ of?: readonly string[] }): Promise<{ lines: string[]; isAll: boolean }> {
  const { words, isNamed } = wordsFor(heard, before), all = theirs(reader), near = words.join(' ')
  // Who was named in the line before is of this only where they ask on from it: "When are we going on air?" got the last message to Shop (2027-01-01).
  const spoken = [heard, ...(!isNamed || OF_IT.test(plain(heard)) || FROM_BEFORE.test(plain(heard)) ? [before] : [])].map((said) => mentioned(reader.agents(), said).map(({ agent }) => agent.id)), ids = spoken.find((some) => some.length) ?? of
  const agents = (of.length ? reader.agents() : all).filter(({ id }) => ids.includes(id)).slice(0, ABOUT)
  const found = (words.length ? await reader.search(near, { agents: all.map(({ id }) => id), by: ['person', 'agent'], limit: SHOWN * 4 }) : []).filter(({ part }) => part >= LEAST)
  const [answers, read] = await Promise.all([
    answersTo(reader, found, words),
    Promise.all(agents.map(async (agent) => veiled(await reader.read(agent.id, { limit: NEWEST })).filter(({ from }) => from === 'person' || from === 'agent').map((message) => ({ agent, message })))),
  ])
  // What was found by its words counts before what is only new.
  const lines = [...linesOf([...answers.closest, ...await veiledFound(reader, found), ...answers.newest], near, nameOf).slice(0, SHOWN), ...linesOf(read.flat(), near, nameOf).reverse()]
  const fresh = [...new Map(lines.map((one) => [one.line, one])).values()].filter(({ line }) => !given.includes(line))
  let letters = 0
  return { lines: oldestFirst(fresh.filter(({ line }) => (letters += line.length) <= MOST_LETTERS)), isAll: words.length > 0 && !naming(heard).length }
}
