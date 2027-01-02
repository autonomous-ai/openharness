/**
 * What the model is told before what the person said: the page, their rules, what waits for them, what they decided and what
 * came of it, who is stuck, a line for each agent. Only what is new since it last heard, and never more than it can read in a
 * second: each 1,000 tokens are a tenth of a second the person waits.
 */
import type { Near } from './nearName.js'
import type { Quote } from './ownOffer.js'
import type { TwoThings } from './otherThing.js'
import type { ReadBack } from './second.js'
import type { Theirs } from './toldChief.js'
import type { Was } from './whereWas.js'
import type { Becomes } from './changed.js'
import { asksIn, outward } from './outward.js'
import { asksPast, followsPast } from './back.js'
import { errorKind } from '../../lib/log.js'
import { heedful, type Advised } from '../decide/advice.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader } from '../types.js'
import { asksHow, asksReason, namesIt, naming } from './beside.js'
import { clash, type Plan } from './plans.js'
import { isIdea } from './check.js'
import type { Decisions } from './decisions.js'
import type { Again } from './deliver.js'
import type { Turn } from './deliver.js'
import { thingLine } from './lacksIt.js'
import { answerAskedWhy } from './thatOne.js'
import { asksDecided, asksMore, asksPicture, asksStatus, asksStuck, asksView, asksWhy, content, doubts, isOrder, isQuestion, leavesIt, plain, wantsMore, type PutOf, type Tongue, type Advice } from './heard.js'
import { asSaid } from './lead.js'
import { madeBy, mentioned, NAMED, named, namesOf, type Name } from './names.js'
import { byPlace, inOrderOf, justOf, justThose, whomTheyMean, mayName, saysWhom, talkOfWhom } from './saidWhom.js'
import { changeOf, givesIt, slipOf } from './slip.js'
import { veiled } from './notAloud.js'
import type { Notes } from './notes.js'
import { isBehind, type Behind } from './speech.js'
import { makeRoom, sectionsOf, stamp, type Left, type Section } from './page.js'
import { aloudOf } from './passing.js'
import { asksOfSending } from './claims.js'
import { asksWhatGiven, fellOf, firstOf, ordersFor, wentTo, type Ordered, type Went } from './trueWords.js'

/** How many exchanges a new session is told. */
export const EXCHANGES = 6
/** And a conversation that takes over within a talk, of what was said in it: "where did you say the lock was from?" goes further back. */
const OF_A_TALK = 16
/** What each part may take, in letters: about 5,000 tokens for all of them. What does not fit is counted, and found by the tools. */
const ROOM = { page: 6_000, waiting: 4_000, agents: 6_000, since: 4_000 }
/** Of a message that came after the page. */
const SINCE_LETTERS = 300
/** Of those not looked at since the page, so many are named. */
const UNREAD_NAMED = 12
/** Beside the first ones, a decision that waits is told without its facts. */
const FACTS_SHOWN = 2
export const LAST_WORDS = 140
/** More agents than have room for a line. */
const READ_AT_START = 60
/** What they wrote to an agent last is told of so many, the newest first, and this much of it. */
const WROTE_TO = 12, THEIR_WORDS = 100
/** So many agents are told of by their name at least, and so many of those that do not run: the last to do anything first. */
const MOST_NAMED = 500, MOST_STOPPED = 20
/** What they lately decided or ordered, and what came of it. */
const DONE_SHOWN = 6
export const LATELY_MS = 24 * 60 * 60_000
/** Of their own orders so many stand beside a question for what they gave in one. */
const ORDERS_TOLD = 3
/** So many orders of which an agent got nothing are told of, the newest. */
const FELL = 2
/** A pause this long and they are talking again, not still. */
const PAUSE_MS = 10 * 60_000
const NEWS = 8

/** How work is told to the person whose it is. They were told of "three failing specs" (2026-12-29). */
export const EVERYDAY = 'Everyday words: nothing of tests, branches, commits, parts of the code, or who is doing which.'

/** [sent]: what the delivery to each agent answered. [view]: they had heard what Chief would do. */
export interface Exchange {
  /** On LIVE, to this agent or by it (line/line.ts): no word of Chief's. [upTo]: what of its they have heard with it. */
  to?: string
  upTo?: string
  t: string
  heard: string
  said: string
  table?: string
  /** One of their words may have been heard wrong; `all`: every one is doubted, and some may be missing. */
  isDoubted?: true | 'all'
  /** An order for an agent is in it, though the words alone do not show it (orders.ts). */
  isOrder?: true
  /** Of their order, the part for one who got nothing, where Chief asked whom that is. */
  rest?: string
  /** [id]: it was not there yet, so its end is still to come, with what goes again if it never arrives. [asks]: that agent asks something first. */
  sent?: Array<{ agent: string; ok: boolean; /** Nobody knows whether it arrived. */ unknown?: true; held?: boolean; asks?: true; id?: string; text?: string; /** What it was told, the first line of it, for as long as it is asked about. */ went?: string; decision?: string; unwanted?: true; /** To what that agent had asked. */ answers?: true; /** What it makes of orders before it (`makes`). */ makes?: NonNullable<Exchange['makes']>['of'] }>
  /** The one that asked was told that another does it: no order of theirs, and it has that all the same. */
  knows?: Exchange['sent']
  /** What was to go to [agent] and not to the one that asked [of], and did not get there: once it has, that question is over. */
  instead?: { agent: string; words: string; of: string }
  ms?: number
  /** How loud their voice was, in dB of full scale, where it surely was theirs. */
  loud?: number
  /** The computer it was said at, of what was read from the file. */
  on?: string
  /** The Pro it was said to, by the same digest as its volume. */
  device?: string
  view?: true
  /** What their next words are to, on whichever computer they say them. */
  stands?: Stands
  /** Chief began the talk with it, for these decisions. */
  began?: string[]
  /** A warning opened the talk, even when it asked for no answer. */
  warned?: true
  /** Chief broke in by itself with it: where their own last words to agents were before it (whereWas.ts). */
  was?: Was
  /** What came of these orders was in it, as they had asked about the agent, or what was finished while they were away: it is not told by itself any more. */
  told?: string[]
  /** Of those, what they heard only as a number, "And two more.": it does not come by itself any more, and is said as they ask for the rest. */
  counted?: string[]
  /** They said not now to that: Chief begins none before this, ISO. */
  busy?: string
  /** They wanted none of it then, and named no time: Chief waits for their next break (moment.ts). An older Harness reads no time in it: what it is about rests for an hour there. */
  notNow?: true
  /** The moment as Chief began, in numbers (moment.ts, SIGNS): what became of it tells which moments suit them. */
  moment?: number[]
  /** [busy] is the time their wish for quiet set, not one they named: opened again at any computer, it is over. An older Harness
   *  reads it as any [busy]. */
  hush?: true
  /** They asked for an idea, and there was no other: the Chief that thinks, on whichever computer, comes with one. */
  wished?: true
  /** The talk ended here: nothing it asked is before them any more, on no computer. No exchange of its own; [table] is the
   *  decision it had asked last. */
  over?: true
  /** Others spoke in this talk, beside this computer's Pro: that they did, and no word of theirs. */
  many?: true
  /** Words of theirs that had not arrived went once more, by themselves: beside what they had said then, and no exchange of its own. */
  again?: true
  /** The line to them broke here: what stood before them is put once more before a bare yes is to it. */
  lost?: true
  /** And they had tapped it shut. */
  by?: 'tap'
  /** Orders that waited behind a question, by their ids, which they want no more, where it was not known here whether they went. */
  unwanted?: string[]
  /** What came of words that an agent did not have yet when they were sent, by their id: no exchange of its own. */
  landed?: { id: string; ok: boolean; /** Nobody knows. */ unknown?: true }
  /** What the order at [nth] of what went at [t] makes of others before it, each by the same two, read a moment later (talk/makes.ts): no exchange of its own. */
  makes?: { t: string; nth: number; of: Array<{ t: string; nth: number; is: Becomes }> }
}
/** What their next words are to, after something Chief said. */
export interface Stands {
  /** Chief asked for whom a name stands that nobody has (nearName.ts), and this is what they had said with it. */
  near?: Near
  /** Chief asked whether these words, that nobody took, were for it: a yes to that has them answered, and is to nothing else. */
  forMe?: string
  /** Chief asked which agent they mean: a yes or a no to that is to nothing else. */
  which?: true
  /** The option of the decision on the table that Chief put forward. */
  put?: PutOf
  /** The decision its question is about. */
  asks?: string
  /** What Chief would do of that, as it said behind the question: it stands as long as the question does. */
  advice?: Advice
  /** It has just told them of these, which it took for them (decide/auto.ts), and of these it has not. */
  took?: string[]
  tookLeft?: string[]
  /** One of them that they may want another way: it goes so with their yes. */
  redo?: { id: string; option?: number; /** Without an option of its own, what they want in their words. */ words?: string }
  /** It asked whether another one is to look at it first: of which question. Only a yes or a no alone is to that (talk.ts). */
  looks?: string
  /** It read the whole of what cannot be taken back, and just that goes with their yes (second.ts). */
  second?: ReadBack
  /** The report they were just asked about. It has no order to approve. */
  replyTo?: string
  /** "No, the top of… what?": what they were putting right waits for the rest, and a yes to this sends nothing of it. */
  halfOf?: Pick<Stands, 'offer' | 'crowd' | 'second'>
  /** "The bell, not the lantern.", and "Shall I tell Kite: hang up the bell?" has all of it, though no word of the lantern. */
  isAllSaid?: true
  /** The agent it offers to ask or tell, and their words for that. [decision]: that they answer. */
  offer?: { agent: string; words: string; warning?: string; /** The question of another that this one does it for: it is over once this has gone. */ instead?: string; decision?: string; /** The agent's message that the person's fact would change. */ fact?: number; /** What Chief had said that it would do, as they said them. */ advice?: string; /** What is before them comes once more after it. */ goesOn?: true;
    /** The judge took their order for undecided, and they were asked for just that (deliver.ts). */ isLeft?: true;
    /** One of these words may have been heard wrong, or some are missing (`all`), and whether they were said back since. */ isDoubted?: true | 'all'; isSaid?: true;
    /** The model thought of it: what cannot be taken back is read back once more after their yes. */ isChiefs?: true;
    /** What they asked Chief beside the order: it is answered once that went. */ besides?: string; /** Who had it by mistake, and is told to stop as this one gets it. */ notFor?: { agent: string; id?: string }; /** They ordered it a moment ago, and said only that it is for this one. */ isMoved?: true
    /** The last of that agent's messages that had an answer, as it was asked: one that got another word since has gone on. */ answered?: number }
  /** It told what an agent asked, and that is before them: a yes is the answer to that agent, read back first (ownOffer.ts). */
  quote?: Quote
  /** It asked the decision's options back. */
  isBack?: boolean
  /** It asked which option they had pointed at (thatOne.ts): the one they name now is their pick. */
  means?: true
  /** The same question a second time, as they had answered it in words that only the second reader knew (talk/standing.ts). */
  isAgain?: true
  /** The decision it offered to put off. */
  later?: string
  /** An order for many, that goes with their yes. */
  crowd?: { agents: string[]; message: string; words: string }
  /** They said yes to what cannot be taken back, and named another thing: it asked which of the two (otherThing.ts). */
  things?: TwoThings
  /** They asked whether it is ready, it could be the work of each of these, and it asked whose. */
  whose?: { agents: string[]; words: string }
  /** They said a place in a list, or a yes, and these of one agent are open: it asked which (whichOpen.ts), and that goes to the one they name. [rest]: their words without a name.
   *  [asked]: they had named another agent than the one whose question this was, and were asked which of the two. */
  place?: { ids: string[]; words: string; rest: string; asked?: string }
  /** One agent asks all of these, and they wanted to hear of more than one: a place in a list, or a yes, is to none of them alone (whichOpen.ts). */
  several?: string[]
  /** They said something else since, and Chief nothing: a yes is to none of it, and has it asked once more. */
  isPast?: true
  /** What did not arrive, and is sent again with their yes. */
  again?: Again[]
  /** It asked whether this decision is still needed: a yes lets go of it. */
  leaves?: string
  /** It asked for their words once more, and they would not: what they had been asked before that is not before them any more, and a yes has it put again. */
  left?: string
  /** It asked for a minute, for these. */
  opens?: string[]
  /** It told what came of an order of theirs, and asked nothing. */
  tells?: true
  /** It said what became of what they had just sent, and nothing else: what they take back next is that. */
  went?: true
  /** It told whose work was done while they were away: they may ask whose, or for the words. */
  did?: true
  /** What it had come for, where it had to ask something else first: told after that. */
  cameFor?: string[]
  /** It named what waits, these first, and asked which. */
  picks?: string[]
  /** These are put off until then with their yes. */
  rest?: { ids: string[]; until: number }
  /** What they picked and has not come yet. */
  queue?: string[]
}
/** The agents that took their words. */
export const took = (one: Exchange): string[] => [...new Set(one.sent?.filter((to) => to.ok).map((to) => to.agent))]

/** Where the talk stands. */
export interface Talked {
  /** What they were just asked. */
  asked?: Advised
  past: Exchange[]
  /** Whose matter is being talked of, by name, where they name nobody now (matter.ts). */
  matter?: string[]
  /** All that whom they talk of wrote last, where its line in the news is only the beginning (beside.ts). */
  wrote?: string[]
  /** They want to hear the question of an agent that has no card: what it asked lately, and all that was said there since (beside.ts). */
  asks?: string[]
  /** Those the session has not been told of. */
  unheard: Exchange[]
  /** What they told Chief today, for a conversation begun anew. */
  theirs?: Theirs[]
  /** What the session was asked, and nobody heard its answer to: they went on, somebody else had said it, or code answered. */
  unsaid?: string[]
  tongue: Tongue
  /** What was not looked at yet (speech.ts `Behind`), and so may still need them. */
  behind: Behind
  /** They do not know what they were asked: what there is to tell them of it. */
  background?: { who: string; order?: string; wrote?: string }
  /** They ask why Chief would do what it said last, and have heard its reason. */
  isWhy?: boolean
  /** They ask for a song or a joke: what they were just asked is not put before the model. */
  isAside?: boolean
  /** The model server refused what an agent had written: nothing of theirs is quoted for a while. */
  isBare?: boolean
  /** What was written of what they ask (beside.ts), the newest last. The page has it better where they ask how a project stands. */
  written?: string[]
  /** What their agents wrote that the page has not taken in, of what they ask how it stands (fresh.ts). */
  since?: Since
  /** They ask what there was in a stretch of time: how it is said, and what code gathered of it (stretch.ts). */
  stretch?: { said: string; lines: string[] }
  /** It is quiet, until then: 0 where that is not known here yet, as they asked for it at another computer. */
  quietUntil?: number
}

/** Of each agent with news, its newest messages; and those with news that were not looked at. */
export interface Since { news: Array<{ agent: ChiefAgent; messages: ChiefMessage[] }>; unread: string[] }

export interface Brief {
  /** What the model reads this turn, and whether its own view is in it. Of no turn, all that is known and nothing to do with it. */
  compose(turn: Turn | undefined, talked: Talked): { text: string; view: boolean }
  /** The same for a conversation that is made ready beside this one: what this one was told stays as it is until the other is [taken]. */
  anew(talked: Talked): { text: string; taken(): void }
  /** All that an answer can be from, whole, and nothing of what the model is to do with it: what it states is held against that (borne.ts). */
  sources(asked?: Decision): string[]
  /** What this session has read in the journal, until it starts anew. */
  journal(found?: Left[]): Left[]
  /** Who cannot go on: those that wait for the person, by id, and those that ask or have failed without a word of it to them yet. */
  cannot(): { theirs: string[]; asking: ChiefAgent[]; failed: ChiefAgent[] }
  /** One agent's line, as the model reads it. */
  line(agent: ChiefAgent): string
  /** The agent that most likely knows: the one they name, else the one whose name and last words have most of theirs. */
  near(heard: string, least?: number): ChiefAgent | undefined
  /** One current plan that their words would change. */
  plan(heard: string, tongue: Tongue): Plan | undefined
  /** The session is a new one, or did not get the last: all of it is told again. */
  fresh(): void
  /** It is one that was told nothing yet. */
  isFresh(): boolean
  close(): void
}

/** Parts of what the model is told, each by its name: only what is new since the last turn goes in. */
class Told {
  private readonly parts = new Map<string, Map<string, { text: string; called: string }>>()
  clear(): void { this.parts.clear() }
  get isEmpty(): boolean { return this.parts.size === 0 }
  /** `<name>` with the entries that are new or not as they were, or nothing. [called]: what one is called once it is there no more, where that is not its key. */
  part(name: string, entries: Array<[key: string, text: string, called?: string]>, none: string): string {
    const before = this.parts.get(name)
    const now = new Map(entries.map(([key, text, called = key]) => [key, { text, called }]))
    this.parts.set(name, now)
    const changed = entries.filter(([key, text]) => before?.get(key)?.text !== text).map(([, text]) => text)
    const gone = before ? [...before].flatMap(([key, { called }]) => (now.has(key) ? [] : [called])) : []
    if (before && !changed.length && !gone.length) return ''
    const lines = now.size ? [...changed, ...(gone.length ? [`Gone: ${gone.join(', ')}.`] : [])] : [none]
    return `<${name}>\n${lines.join('\n')}\n</${name}>\n\n`
  }
}

/** As many entries as there is room for, in their order, and how many are left. The first is always there. */
function within(room: number, entries: Array<[string, string]>, more: (left: number) => string): Array<[string, string]> {
  let left = room
  const fits = entries.findIndex(([, text], index) => (left -= text.length + 1) < 0 && index > 0)
  return fits < 0 ? entries : [...entries.slice(0, fits), ['the rest', more(entries.length - fits)]]
}

export const oneLine = (text: string, most: number): string => {
  const flat = text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > most ? `${flat.slice(0, most).replace(/\s+\S*$/, '')}…` : flat
}
/** Ten sentences after "The drawer is better." ([n] changes): with "They changed that since" in its place the drawer alone was told 0 times of 40, and the shelf alone once; so 79 of 92 times, and the shelf never (2027-01-02). */
const lastWins = (n: number): string => (n > 1 ? 'So an earlier one is over wherever a later one says another thing: answer with the last that says it, and from the ones before only what that leaves as it was.' : 'So the first is over wherever the last says another thing: answer with what they said last, and from the first only what that leaves as it was.')
/** An agent's words on one line, as Talk's model of others may be given them (outward.ts). */
const itsLine = (text: string, most: number): string => outward(text, { most, asks: asksIn(text), flat: true })

/** "What is Shop still waiting for?", "What does Shop need from me?" */
const WAITS_FOR = /^(?:(?:and|so|ok|okay) )*what (?:is|s|are|does|do|else (?:is|does)) (?!(?:you|we|i|they) )(?:\S+ ){1,4}?(?:wait(?:ing)? (?:for|on)|need(?:ing)?|want(?:ing)?)(?: from me)?(?: (?:now|still))?$/u

/** What came after the page: a model of others reads no code, and a few sentences of a message (outward.ts); in its room, as each part. */
function sinceText({ news, unread }: Since, nameOf: (id: string) => string): string {
  const who = (m: ChiefMessage, agent: ChiefAgent): string => (m.from === 'person' ? 'they wrote to it' : m.from === 'agent' ? nameOf(agent.id) : 'another agent or a program')
  const entries = news.map(({ agent, messages }): [string, string] => [nameOf(agent.id), [`${nameOf(agent.id)}: ${agent.state} since ${stamp(agent.at)}`,
    ...veiled(messages).map((m) => `  ${stamp(m.at)} ${who(m, agent)}: "${outward(m.text, { most: SINCE_LETTERS, asks: m.from === 'agent' && asksIn(m.text), flat: true })}"`)].join('\n')])
  const shown = within(ROOM.since, entries, () => ''), left = [...entries.slice(shown.length - (shown.length < entries.length ? 1 : 0)).map(([name]) => name), ...unread]
  const lines = shown.filter(([key]) => key !== 'the rest').map(([, text]) => text)
  return `<since>\nWhat came after the page was written, the newest last. Where it differs from the page, this counts.\n${lines.join('\n')}${left.length ? `\nNot looked at yet, though they wrote since: ${left.slice(0, UNREAD_NAMED).join(', ')}${left.length > UNREAD_NAMED ? ` and ${left.length - UNREAD_NAMED} more` : ''}. Say that you have not looked at them yet, and never that nothing is wrong.` : ''}\n</since>\n\n`
}

const LATELY = 12
export function openBrief({ reader, decisions, notes, log, now }: { reader: Reader; decisions: Decisions; notes: Notes; log: Log; now: () => number }): Brief {
  let told = new Told()
  const history = new Map<string, Left>()
  /** The newest thing each agent said, in a line, and when; and what they wrote to it last: whom an order is for is often told by that. */
  const lastWords = new Map<string, { text: string; at: string; n: number; whole: boolean }>(), theirWords = new Map<string, { text: string; at: string }>()
  /** The last few messages of each: whether an answer may be read is told by what came before it (notAloud.ts). */
  const lately = new Map<string, ChiefMessage[]>()
  const keepWords = (agent: string, messages: ChiefMessage[]): void => {
    lately.set(agent, [...new Map([...lately.get(agent) ?? [], ...messages].map((one) => [one.n, one])).values()].sort((a, b) => a.n - b.n).slice(-LATELY))
    const wrote = messages.findLast((message) => message.from === 'person' && message.text.trim()), last = messages.findLast((message) => message.from === 'agent' && message.text.trim())
    // What was written before Chief ran comes in behind what is new.
    if (wrote && wrote.at >= (theirWords.get(agent)?.at ?? '')) theirWords.set(agent, { text: oneLine(wrote.text, THEIR_WORDS), at: wrote.at })
    if (last && last.at >= (lastWords.get(agent)?.at ?? '')) {
      const text = itsLine(veiled(lately.get(agent)!).find(({ n }) => n === last.n)?.text ?? last.text, LAST_WORDS)
      lastWords.set(agent, { text, at: last.at, n: last.n, whole: !last.cut && text === last.text.trim() })
    }
  }
  const listed = (): ChiefAgent[] => reader.agents().filter((agent) => agent.state !== 'gone' && agent.state !== 'stopped').sort((a, b) => (a.at < b.at ? 1 : -1))
  /** Those that they wrote to last. */
  const theirLast = (): ChiefAgent[] => listed().filter(({ personAt }) => personAt).sort((a, b) => (a.personAt < b.personAt ? 1 : -1)).slice(0, WROTE_TO)
  const sides = (d: Decision): string[] => [d.agent, ...d.also?.map((side) => side.agent) ?? []]
  const cannot = (): ReturnType<Brief['cannot']> => {
    const theirs = [...new Set(decisions.open().filter((d) => !isIdea(d)).flatMap(sides))], of = (state: ChiefAgent['state']): ChiefAgent[] => listed().filter((agent) => agent.state === state && !theirs.includes(agent.id)).slice(0, NEWS)
    return { theirs, asking: of('asking'), failed: of('failed') }
  }
  const unfollow = reader.follow(({ agent, messages }) => keepWords(agent.id, messages))
  void (async () => {
    for (const agent of listed().slice(0, READ_AT_START)) if (!lastWords.has(agent.id)) keepWords(agent.id, await reader.read(agent.id, { limit: 8 }))
    for (const { id } of theirLast()) if (!theirWords.has(id)) keepWords(id, await reader.read(id, { by: 'person', limit: 1 }))
  })().catch((error) => log(`talk: the agents' last words were not all read: ${errorKind(error)}`))

  /** When they last talked, before this conversation. */
  const lastTalked = (past: Exchange[]): number => {
    let from = now()
    for (const one of past.toReversed()) {
      const at = Date.parse(one.t)
      if (from - at > PAUSE_MS) return at
      from = at
    }
    return now() - LATELY_MS
  }

  const agentLine = (agent: ChiefAgent, { say, full }: Name, isBare = false, wrote?: ReadonlySet<string>): string => {
    const words = lastWords.get(agent.id), theirs = wrote?.has(agent.id) ? theirWords.get(agent.id) : undefined
    return [
      `${say}${full.length > say.length ? ` (whole title: ${full})` : ''}`, madeBy(agent, reader.agents()), `${agent.state} since ${stamp(agent.at)}`,
      ...(agent.personAt ? [`they wrote to it last at ${stamp(agent.personAt)}${theirs ? `: "${theirs.text}"` : ''}`] : []),
      ...(agent.startedBy ? [`works for ${agent.startedBy}`] : []),
      ...(agent.state === 'asking' && agent.question ? [`asks: "${itsLine(agent.question.text, 200)}"`] : words && !isBare ? [`said: "${words.text}"`] : []),
      // Else its state alone was told as news: "Harbor says it's finished."
      ...(agent.last === 0 ? ['has written nothing yet, so nobody knows how it stands'] : []),
    ].join(' · ')
  }

  /** Every agent that runs, as the model alone tells whom they mean: those they wrote to last and those that were at work last with a line, as far as there is
   *  room, and the others by their name. Of 125 agents it had known 25, and "100 more". */
  const everyAgent = (names: ReadonlyMap<string, Name>, isBare = false): Array<[string, string]> => {
    const lately = theirLast(), wrote = new Set(lately.map(({ id }) => id)), all = [...lately, ...listed().filter(({ id }) => !wrote.has(id))]
    let left = ROOM.agents
    const lines = all.slice(0, MOST_NAMED).map((agent): [string, string] => {
      const name = names.get(agent.id)!, line = agentLine(agent, name, isBare, wrote)
      left -= line.length + 1
      return [name.say, left >= 0 ? line : name.say]
    })
    return all.length > lines.length ? [...lines, ['more', `And ${all.length - lines.length} more that were quiet for longer: search finds them.`]] : lines
  }
  /** Those that do not run: an order for one of them is for no other, and the model can know that only where it knows of them. */
  const stopped = (names: ReadonlyMap<string, Name>): Array<[string, string]> => {
    const off = reader.agents().filter(({ state }) => state === 'gone' || state === 'stopped').sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, MOST_STOPPED)
    return off.length ? [['those that do not run', `Not running now, so nothing reaches them. An order for one of these is for no other, and tell says so to the person: ${off.map(({ id }) => names.get(id)!.say).join(', ')}`]] : []
  }

  return {
    line: (agent) => agentLine(agent, namesOf(reader.agents()).get(agent.id)!),
    plan(heard, tongue) {
      const names = namesOf(reader.agents())
      const away = reader.machines().filter((machine) => !machine.reachable)
      const plans = listed().flatMap((agent) => {
        const last = lastWords.get(agent.id), name = names.get(agent.id)?.say
        if (!name || !last?.whole || last.n !== agent.last || (agent.state !== 'working' && agent.state !== 'idle')) return []
        if (agent.question || away.some((machine) => machine.id === agent.machine || machine.name === agent.machineName)) return []
        return [{ agent: agent.id, name, n: last.n, text: last.text }]
      })
      return clash(heard, plans, tongue)
    },
    near(heard, least = 1) {
      const agents = listed()
      const [sure] = named(agents, heard).one
      if (sure) return sure.agent
      const words = new Set(content(heard))
      const [best] = agents.map((agent) => ({ agent, shared: new Set(content(`${agent.name} ${lastWords.get(agent.id)?.text ?? ''}`).filter((word) => words.has(word))).size })).sort((a, b) => b.shared - a.shared)
      return best && best.shared >= least ? best.agent : undefined
    },
    cannot,
    compose(turn, { asked, matter, past, unheard, theirs: today = [], unsaid = [], tongue, behind, background, isWhy, isAside, isBare, written, wrote = [], asks = [], since: after, stretch, quietUntil }) {
      const at = now(), isNew = told.isEmpty
      const all = reader.agents()
      const names = namesOf(all)
      const nameOf = (id: string): string => names.get(id)?.say ?? 'an agent that is gone'
      const who = (d: Decision): string => sides(d).map(nameOf).join(' and ')
      const agents = listed()
      const waiting = decisions.open(), needs = waiting.filter((d) => !isIdea(d))

      /** The agent's own time, apart from when Chief asks again: the one had been told as the other. */
      const needsBy = (d: Decision): string => (d.due === undefined || isIdea(d) ? '' : `${nameOf(d.agent)} ${Date.parse(d.due) > at ? 'needs' : 'needed'} the answer by ${stamp(d.due)}: that time is its own, and nobody has changed it.`)
      const waits = (d: Decision): string => [
        `${d.id} · ${isIdea(d) ? 'your own idea: nobody asked for it, and nobody waits for it' : who(d)}: ${d.question} Options: ${d.options.map((option) => `"${option}"`).join(' or ')}.`,
        d.facts.length ? `Facts: ${d.facts.slice(0, FACTS_SHOWN).join('; ')}.` : '',
        isIdea(d) ? `On a yes ${nameOf(d.agent)}, or whomever they name for it, is asked: "${oneLine(d.order!, 300)}" On a no nobody is told anything.` : '',
        d.sent ? `They answered "${oneLine(d.words ?? '', 80)}", and it did not reach the agent.` : '',
        needsBy(d), `To put it to them, say: "${d.spoken}"`,
      ].filter(Boolean).join(' ')

      /** An agent that was told something has done nothing until it says so. */
      const since = (ids: string[], from: string): string => ids.map((id) => {
        const words = lastWords.get(id)
        return words && words.at > from && !isBare ? `Since then ${nameOf(id)} said: "${words.text}"` : `Nothing from ${nameOf(id)} since.`
      }).join(' ')
      const became = (d: Decision): string => {
        if (d.how === 'later') return `You ask them this again at ${stamp(d.until ?? at)}: that is your own reminder, and no time of its agent's. ${needsBy(d) || 'Its agent gave no time by which it needs the answer.'}`
        const call = `${d.how === 'auto' ? 'you took it for them, as they want it in Auto:' : `they ${d.how === 'said' ? 'told you' : 'typed'}`} ${typeof d.call === 'number' ? `"${d.options[d.call]}"` : `"${oneLine(d.words ?? '', 120)}"`} at ${stamp(d.called!)}.`
        return `${call} ${d.outcome ? `What came of it: ${oneLine(d.outcome, 160)}` : d.sent?.some((one) => one.held) ? 'It gets this when its turn ends.' : since(sides(d), d.called!)}`
      }
      const lately = (t: string): boolean => at - Date.parse(t) < LATELY_MS
      // "Ask Docs to print the map and Shop to count the chairs.", and only Docs was told: that Shop had it too was read out of their own words (2027-01-01).
      const fell = fellOf(past, nameOf, [...new Set(all.map(({ id }) => nameOf(id)))], at, (who) => all.find(({ id }) => nameOf(id) === who)?.personAt), nothingFor = ({ t }: Exchange): string => { const who = fell.filter((one) => one.t === t).map((one) => one.who); return who.length ? ` Of this nothing went to ${who.join(' or ')}.` : '' }
      // Two orders of one minute are two: the first was told anew at every turn, as if nothing had come after it (2027-01-02).
      const done: Array<[at: string, key: string, text: string, called?: string]> = [
        ...[...decisions.all(), ...decisions.ideas()].filter((d) => d.called !== undefined && d.how !== undefined && d.how !== 'moved_on' && lately(d.called)).map((d): [string, string, string, string?] => [d.called!, d.id, `${d.id} · ${isIdea(d) ? `your own idea, for ${who(d)}` : who(d)}: ${d.question} ${isIdea(d) && d.call === d.no ? `They want none of it: "${oneLine(d.words ?? '', 120)}" Do not bring it up again.` : became(d)}`]),
        ...past.filter((one) => took(one).length && !one.table && lately(one.t))
          .map((one): [string, string, string, string?] => [one.t, one.t, `${stamp(one.t)} · they told ${took(one).map(nameOf).join(' and ')}: "${oneLine(one.heard, 160)}" ${since(took(one), one.t)}${nothingFor(one)}`, `the order of ${stamp(one.t)}`]),
      ].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-DONE_SHOWN)

      const { theirs, asking, failed } = cannot()
      const stuck: Array<[string, string]> = [
        ...(needs.length ? [['those that wait for them', `Wait for the person: ${needs.slice(0, NEWS).map((d) => `${who(d)} (${d.id})`).join(', ')}.`] as [string, string]] : []),
        ...asking.map((agent): [string, string] => [`${nameOf(agent.id)}'s question`, `${nameOf(agent.id)} waits with a question on its screen: "${itsLine(agent.question?.text ?? '', 160)}"`]),
        // Not read yet is not "it did not say why": the person heard that of one that had said it.
        ...failed.map((agent): [string, string] => { const words = lastWords.get(agent.id); return [`${nameOf(agent.id)}'s failure`, `${nameOf(agent.id)} stopped on a failure at ${stamp(agent.at)}${words ? `: "${words.text}"` : '.'}`] }),
      ]

      // By clocks to the minute, eighteen seconds were "a minute ago".
      const isJustNow = at - Date.parse(past.at(-1)?.t ?? '') < 60_000
      let text = `It is ${new Date(at).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(at)}.${isJustNow ? ' You last spoke with them just now, less than a minute ago.' : ''}\n\n`
      const show = (s: Section): string => {
        const said = aloudOf(s, tongue, at)
        return [`## ${s.project}`, ...(said.length ? [`As you say it: ${said.join(' ')}`] : []), ...s.lines].join('\n')
      }
      const full = sectionsOf(notes.page(), at)
      const short = full.map((s) => ({ ...s, lines: [...s.lines] }))
      makeRoom(short, at, ROOM.page, (s) => show(s).length)
      const projects = full.map((s, i) => ({ name: s.project, text: show(s), brief: show(short[i]!) }))
      text += told.part('page', projects.map(({ name, brief }) => [name, brief]), 'Nothing yet.')
      text += told.part('rules', notes.rules().map((rule, index) => [`rule ${index + 1}`, `${index + 1}. ${rule}`]), 'None yet.')
      text += told.part('waiting', within(ROOM.waiting, waiting.map((d) => [d.id, waits(d)]), (n) => `And ${n} more after these.`), 'Nothing waits for them.')
      text += told.part('done', done.map(([, ...one]) => one), 'Nothing yet.')
      text += told.part('stuck', stuck, 'No agent is stuck.')
      text += told.part('agents', [
        ...everyAgent(names, isBare), ...stopped(names),
        ...reader.machines().filter((machine) => !machine.reachable).map(({ name, isOld }): [string, string] => [name, isOld ? `${name} cannot be heard until its Harness is updated: nothing is known of its agents.` : `${name} cannot be reached now: its agents are as they last were.`]),
      ], 'No agent is running.')
      // Begun anew it has only the last exchanges: what they told it before those is handed over once, in their words.
      const shown = unheard.slice(turn ? -EXCHANGES : -OF_A_TALK)
      const handed = isNew ? today.filter((one) => !shown.some((before) => before.t === one.t)) : []
      if (handed.length) text += `<theirs>\nWhat they told you earlier, in their own words, the oldest first. The newer word counts, and it is theirs, never an agent's.\n${handed.map((one) => `${stamp(one.t)} "${one.words}"${one.to ? ` to your "${one.to}"` : ''}`).join('\n')}\n</theirs>\n\n`
      if (unsaid.length) text += `Nobody heard what you wrote to ${unsaid.map((one) => `"${oneLine(one, 120)}"`).join(' and to ')}.\n\n`
      if (shown.length) text += `<before>\n${shown.map((one) => `${stamp(one.t)} ${one.heard ? `They: "${oneLine(one.heard, 300)}" ` : ''}You: "${one.said}"`).join('\n')}\n</before>\n\n`
      if (!turn) return { text, view: false }

      if (after?.news.length || after?.unread.length) text += sinceText(after, nameOf)
      if (isBehind(behind)) {
        text += `You have not looked at ${behind.agents ? `${behind.agents} of their agents` : 'all of their agents'} yet${behind.since ? `, since ${stamp(behind.since)}` : ''}. More may wait for them: never say that nothing does, or that all is well.\n`
      }
      if (asksOfSending(turn.heard)) for (const one of [...new Set(fell.map(({ heard }) => heard))].slice(-FELL)) text += `Nothing has gone to ${fell.filter(({ heard }) => heard === one).map(({ who }) => who).join(' or ')} of "${oneLine(one, 160)}": it was neither told nor asked. Say so where they ask of it.\n`
      if (quietUntil !== undefined) text += `You are quiet${quietUntil ? ` until ${stamp(quietUntil)}` : ''}, as they asked.\n`
      else if (turn.speaksUp) text += 'You were quiet, as they asked, and with this that is over.\n'
      // What this turn needs stands right before what they said, where a small model heeds it.
      // Of an answer that Chief gave to what they asked of an open question: the reason is its own, and what its agent wrote is there for it.
      if (turn.points === 'last' && asked && answerAskedWhy(turn.heard, past) !== undefined) text += `Open before them is ${asked.id}: "${asked.spoken}"\n${asked.facts.length ? `What is known about it: ${asked.facts.join('; ')}.\n` : ''}They asked you something about it, and you answered: "${turn.before}" With this they ask why that is so. In one short sentence give the reason that you had for your answer, and say it in other words where you gave it already: from what is known, or from plain sense. Where it was your own view, the reason is yours as well: never say then that nobody has said why. Where you told how something stands or what an agent did, give only a reason that stands in what is known, and with none say that no reason was given. Where you answered that something is not known, say what is missing. Never why it is theirs to decide. Do not put the question to them again, and offer nothing. No tool.\n`
      else if (turn.points === 'last') text += `With this they point at what you said last, and at nothing else: "${turn.before}" Answer of that alone, in one short sentence, and not in the words that they have heard. It is about no other question that waits, and about nothing that they chose before. Where nothing more is known of it, say that, and do not ask what they mean. No tool.\n`
      else if (turn.ofPick) text += `They were asked "${turn.ofPick.asked}" and have just picked "${turn.ofPick.took}". "The other one" is "${turn.ofPick.other}", and "it", "that" and "which" are of this question too, before any older one.\n`
      // It sang of the beta, with the question of the beta right in front of what they said: 5 songs of 9 (2027-01-01).
      else if (asked && isAside) text += 'They want a moment off from work. Sing or joke of anything else in the world: the sea, a cat, the coffee. No word of their work, of their agents, or of what waits.\n'
      else if (asked) text += `They were just asked ${asked.id}: "${asked.spoken}"\n${asked.advice ? `Behind it you said what you would do: "${asked.advice.said}" A bare yes is to that, and takes "${asked.options[asked.advice.option]}".\n` : ''}${isIdea(asked) ? 'That is your own idea: nobody asked for it, and nobody waits for it.\n' : ''}${asked.about ? `What it is: ${asked.about}\n` : ''}${asked.facts.length ? `What is known about it: ${asked.facts.join('; ')}.\n` : ''}`
      if (asks.length && !isBare) text += `They want to hear what it asks them. What it asked, and all that was said there since, the newest last:\n${asks.map((line) => `- ${line}`).join('\n')}\n`
      if (wrote.length) text += `All that it wrote last, and its line above is only the beginning of it. Never say that it has not said what stands here:\n${wrote.map((line) => `- ${line}`).join('\n')}\n`
      if (matter) text += `You are talking of ${matter.map((one) => `${one}'s`).join(' and ')} matter. "It", "that", "that one", "the other one" and "which one" are of that, and of the things in it: never ask which agent they mean, and bring up nothing of another. Where they ask what you picked or recommended and you did not, say so, and the one thing known that speaks for one of them.\n`
      if (turn.waits) text += `Before that you asked: "${turn.waits}" That still waits for their yes: nothing of it has gone to anybody, and it is what counts of all that they said on it before.\n`
      // "That one." is to this, and it was taken for the answer to a question of the talk before (2026-12-30).
      else if (turn.before.includes('?')) text += `You have just asked them: "${turn.before}"\n`
      if (background) {
        text += `They do not know what this is about. ${background.order ? `What ${background.who} was asked: "${background.order}" ` : ''}${background.wrote ? `What it wrote that needs them: "${background.wrote}" ` : ''}\n`
          + 'Tell them in two short sentences who asks and what that is for, and why it came to them. Then put the question again in other, simpler words. At most 35 words in all. No tool.\n'
      }
      if (asked && doubts(turn.heard)) text += `They are not sure yet: that is no answer, so call nothing. Say the one fact that matters most for it, in a few words, and ask whether to leave it for later.\n`
      const isPast = !isBare && !background && !isWhy && (asksPast(turn.heard) || turn.followsPast || followsPast(turn.heard, turn.wish)), isStatus = !isPast && asksStatus(turn.heard), words = new Set(content(turn.heard))
      // What they tell you that names what an agent is at: its own words beside theirs, so that a clash is before your eyes (design part 5).
      // Whom they name themselves it is about: with two others in this line it asked which of those that name was.
      const isNamed = mentioned(agents, turn.heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
      // "Tell both to save their work" went to two others that wrote "I am working on …": an order that says whom it is for is about nobody else, and such a word names nothing.
      const its_ = naming(turn.heard), touched = asked || isPast || isStatus || isQuestion(turn.heard) || (isOrder(turn.heard) && saysWhom(turn.heard)) ? [] : agents.filter((agent) => (!isNamed.length || isNamed.includes(agent.id)) && content(lastWords.get(agent.id)?.text ?? '').some((word) => its_.includes(word))).slice(0, 2)
      if (touched.length) text += `What they say names what ${touched.map((agent) => nameOf(agent.id)).join(' and ')} works on. ${touched.map((agent) => `${nameOf(agent.id)} wrote at ${stamp(lastWords.get(agent.id)!.at)}: "${oneLine(lastWords.get(agent.id)!.text, 200)}"`).join(' ')} A fact alone is for the page. Do not offer or promise to tell an agent.\n`
      /** The page's lines on what they ask the state of. */
      const its = !isStatus ? undefined : projects.map(({ name, text: part }) => { const own = content(name); return { part, all: own.length, shared: own.filter((word) => words.has(word)).length, isAll: naming(turn.heard).every((word) => own.includes(word)) } })
          .filter(({ shared, all }) => shared > 0 && shared * 2 >= all).sort((a, b) => b.shared - a.shared)[0]
      if (isStatus) {
        text += 'They ask how this stands, and they own it: they do not build it. In two short sentences, 20 words in all: what is new that they can use or see, then what comes next and when, or what is stuck. '
          + `Leave out what nobody has said. ${EVERYDAY}\n${its ? `Your page on it:\n${its.part}\n` : ''}`
      } else if (asksMore(turn.heard) && asked) {
        text += `They want to know more of ${asked.id} before they choose. They have heard: "${turn.before}" Out of what is known about it, say the two things that matter most for that choice, in two short sentences, 25 words in all, and nothing they have heard. ${EVERYDAY} The question comes again after your words by itself: do not ask it. No tool.\n`
      } else if (asksMore(turn.heard) && turn.before && !stretch) {
        text += `They want more of what you said last: "${turn.before}" Two or three more short sentences on that same work, 35 words in all, and nothing you have said already. ${EVERYDAY}\n`
      }
      // A question can name a project without asking how it stands. Give its complete part on this turn only.
      if (!isStatus && !isPast && isQuestion(turn.heard)) {
        const words = ` ${plain(turn.heard)} `
        const named = projects.filter(({ name }) => words.includes(` ${plain(name)} `))
        if (named.length === 1 && named[0]!.brief !== named[0]!.text) text += `Your page on it:\n${named[0]!.text}\n`
      }
      // "Which of the two is further along?" was asked back, or answered of one that nobody had spoken of.
      const spoken = byPlace(turn.heard) ? inOrderOf(agents, talkOfWhom(turn)) : []
      const just = justOf(agents, { heard: turn.heard, ...talkOfWhom(turn) }), one = agents.find(({ id }) => id === just)
      if (one) text += `"It" and "them" are ${nameOf(one.id)}, the one that was just spoken of: do not ask which.\n`
      const are = whomTheyMean(agents, { heard: turn.heard, ...talkOfWhom(turn) }), isOpen_ = are.agents.length > are.n
      if (turn.remark !== undefined && are.agents.length === are.n && are.n > 1) text += `"${turn.heard}" is for ${are.agents.map(nameOf).join(' and ')}, whom they just named: do not ask.\n`
      // Of two that they had named a moment ago the model asked "these two, or all six?" (2027-01-01).
      const those = turn.remark === undefined && !one ? justThose(agents, { heard: turn.heard, ...talkOfWhom(turn) }) : []
      if (those.length > 1) text += `Those whom they mean in "${turn.heard}" are ${those.map(nameOf).join(' and ')}, just spoken of, and no others: do not ask which.\n`
      // Of three it went to the one that the model picked: "do not ask" is only for what can be one alone.
      if (spoken.length > 1) text += `The agents that this talk was about, in the order they came up: ${spoken.map(nameOf).join(', ')}. ${spoken.length === 2 && !isOpen_ ? '"The first one", "the other one" and "the two" are said of these, unless their words are about a question or its options: say which by its name, and do not ask.' : '"The first one" and "the last one" go by that order: say which by its name. Where "the other one", "the two" or "both" may be more than one of these, ask which, with their names, and pick none.'}\n`
      // Its own pick is in nothing the model reads until they ask for it.
      const viewed = asked && (asksView(turn.heard) || leavesIt(turn.heard)) ? [asked] : asksView(turn.heard) ? waiting.slice(0, 3).map(heedful) : []
      if (viewed.length) text += `They ask what you would do. ${viewed.map((d) => (d.options[d.pick] === undefined ? `On ${d.id} you have no view: say that you can't tell which is better, and advise nothing.` : `On ${d.id} your own view is "${d.options[d.pick]}"${d.why ? `: ${d.why}` : '. It goes by what they chose before, with ones like it, and you know no other reason: name none.'}`)).join(' ')}\n`
      if (asked && typeof turn.points === 'object') text += `${turn.points.length > 1 ? 'They ask of each of these' : 'With this they mean'} ${turn.points.map((one) => `"${asked.options[one]}"`).join(' and ')}, of ${asked.id}, and choose nothing by it. In one short sentence say what speaks for ${turn.points.length > 1 ? 'the one, and what for the other' : 'that one'}: only what is known about it, and nothing they have heard. Where nothing is known, say so. Speak of no other question that waits, and do not ask this one again. No tool.\n`
      if (asked && !isWhy && !background && turn.points === undefined && asksWhy(turn.heard)) text += `They ask why this is theirs to decide, and have heard: "${turn.before}" In one short sentence say what is behind it that they have not heard. Where nothing more is known, say so. No tool.\n`
      if (isWhy) text += `They ask why you would do that. They have heard: "${turn.before}" In one short sentence say what is behind it: only what is known about it, as a statement and never as a question with its answer, and nothing they have heard. Where nothing more is known, say so. No tool.\n`
      if (stretch) {
        text += `They ask what there was ${stretch.said}. This is all that your page and what left it have of that, and that they have not heard:\n${stretch.lines.map((line) => `- ${line}`).join('\n') || '- Nothing.'}\n`
          + `One that is gone from the page may be so no more, or was never done: say it only as it stands there, and where another line says otherwise, that is how it is. What stands in <since> counts too, where it is from that time. Tell three things at most, a short sentence each: what needs them first, then what is done, then what is stuck. Where there are more, end with how many, as in "Two more besides." With nothing at all, say that there is nothing new ${stretch.said}. ${EVERYDAY} No tool.\n`
      } else if (asksPicture(turn.heard)) {
        const from = lastTalked(past)
        const order: Partial<Record<ChiefAgent['state'], [rank: number, did: string]>> = { failed: [0, 'failed'], asking: [1, 'asks'], idle: [2, 'finished'] }
        // One that was only opened has finished nothing.
        const news = agents.filter((agent) => agent.last > 0 && Date.parse(agent.at) > from && order[agent.state]).sort((a, b) => order[a.state]![0] - order[b.state]![0]).slice(0, NEWS)
        text += 'They ask for the whole picture, not about one agent. They are told by someone else which decisions wait, so neither count nor name them. '
          + `In one sentence, say the one thing that matters most of what is new since you last talked, ${stamp(from)}. ${EVERYDAY}\n`
          + `${news.map((agent) => `- ${nameOf(agent.id)} ${order[agent.state]![1]} at ${stamp(agent.at)}: "${lastWords.get(agent.id)?.text ?? ''}"`).join('\n') || '- No agent has finished or failed since.'}\n`
      } else if (asksDecided(turn.heard)) {
        text += `They ask what they decided or ordered themselves: it is in <done>${written?.length ? ', or in their own words below' : `. The last: ${done.at(-1)?.[2] ?? 'nothing in the last day'}`}\n`
      } else if (asksStuck(turn.heard)) {
        text += `They ask which agents cannot go on: only those in <stuck>, each by name, and on what. ${theirs.length ? 'They have just heard who waits for them: name none of these. ' : ''}Work that is slow, or a test or a pull request that fails, is not an agent that is stuck.\n`
      }
      if (turn.earlier) text += `You asked them back about this order of theirs: "${turn.earlier}". What they say now answers that. With it the order is whole: call tell.\n`
      // "How many did we put aside?", right behind their own "set aside eighteen": it said 5 times of 5 that Shop had not said how many (2027-01-02).
      const orders = asksWhatGiven(turn.heard) ? ordersFor(turn.heard, wentTo(past, nameOf, at), all.map(({ id }) => nameOf(id))).slice(-ORDERS_TOLD).sort((a, b) => a.order.at - b.order.at) : []
      const has = (...of: Went[]): string => of.map((one) => `"${oneLine(one.went, 160)}"`).join(', and then: ')
      const sinceOf = ({ then, back }: Ordered): string => `${then.length ? ` They changed that since: ${has(...then)}${back ? '' : ' What was said last counts; what no later word replaces still stands.'}` : ''}${back ? ` They took that back, as they told ${back.who} since: ${has(back)}` : ''}`
      /** Search finds an order and not what became of it: "On the shelf", ten sentences after "The drawer is better.", 5 times of 6 (2027-01-02). */
      const withSince = (line: string): string => {
        const isIn = ({ who, went }: Went): boolean => { const text = oneLine(firstOf(went), 160), [, rest] = line.split(`they wrote to ${who}: "${text.replace(/…$/u, '')}`); return rest !== undefined && (text.endsWith('…') || /^(?:"| What I said aloud| Just before that I said| The same as I told| This puts right| This is for you)/u.test(rest)) }
        // Said twice, the newest of them is how it stands.
        for (const one of [...orders].reverse()) { const at = [one.order, ...one.then].findLastIndex(isIn); if (at >= 0) return line + sinceOf({ ...one, then: one.then.slice(at) }) }
        return line
      }
      if (written?.length && !isBare && !its?.isAll) {
        text += `This is what search finds for ${namesIt(turn.heard) ? 'what they ask' : 'what you had just told them'}, the newest last: where they just talk with you, it has nothing to do with it. "You" and "your" in an agent's words are the person's own.\n${written.map((line) => `- ${withSince(line)}`).join('\n')}\n`
          + (isPast ? '' : 'Answer from it at once, with no tool: from the newest that tells it, as an older one may be over. Only where none of it tells what they ask, and nothing else you were given does, look further.\n')
          + (asksReason(turn.heard) ? 'They ask why. What was written that speaks for it or against it is the answer, also where nobody calls it the reason: say that. Only where nothing of the kind was written has nobody said why.\n' : '')
      }
      if (orders.length) {
        const wroteAfter = (one: Went): boolean => all.some(({ id }) => nameOf(id) === one.who && Date.parse(lastWords.get(id)?.at ?? '') > one.at)
        // Only what nothing came back on: a price of yesterday, by which its agent had long worked, was "not confirmed yet" 8 times of 8 (2027-01-02).
        const open = orders.filter(({ order, then, back }) => !back && !wroteAfter(then.at(-1) ?? order)), over = orders.filter(({ back }) => back)
        if (open.length) text += `What they ordered they know, and nothing came back on this yet: ${open.map(({ order, then }) => (then.length ? `they told ${order.who} first: ${has(order)} Then they told it: ${has(...then)} ${lastWins(then.length)}` : `they told ${order.who}: ${has(order)}`)).join(' ')} Where what they ask for stands in it, a number, a time, a place or for whom, that is the answer: say it, and that its agent has not confirmed it yet, as in "Ten, as you told Otter; it has not confirmed that yet."\n`
        // Search finds the old order, and nothing in it says that it is over: "Eighteen, as you told Shop", right behind "Forget the whistles.", 3 times of 4 (2027-01-02).
        if (over.length) text += `${over.map((one) => `They told ${one.order.who}: ${has(one.order)}${sinceOf(one)}`).join(' ')} Where they ask of it, never say it as if it stood: "Ten at first, and then you told Otter to forget them." Where its agent wrote since that it was not undone, say that too.\n`
      }
      // Of two that one agent waited for only the first was told, 2 times of 15 (2027-01-01).
      if (WAITS_FOR.test(plain(turn.heard))) text += 'They ask what it waits for: where that is more than one thing, your sentence names each of them, with what there is to choose from.\n'
      // What was written stands before the model from the turn before: it is not found anew for this one.
      if (asksHow(turn.heard) && !turn.before.includes('?')) text += 'They ask how that was done, what you told them last, and not how it stands now: say what was done for it, in the words that were written. Only where nothing of the kind was written has nobody said how.\n'
      if (isPast) text += 'They ask of days that are over, and the page has no more of those: call look_back once, with the words that matter and the days they mean. Say the day with what you tell, and nothing of it as if it were so now.\n'
      if (turn.means?.length) text += `By "${turn.means.length > 1 ? 'they' : 'it'}" they mean ${turn.means.map(nameOf).join(' and ')}: do not ask whether they do, and say the name.\n`
      if (turn.misheard) text += `"${turn.misheard.as}" was heard, and ${nameOf(turn.misheard.agent)} is meant, one of your agents. Do not ask whether it is. Your answer says its name, ${nameOf(turn.misheard.agent)}.\n`
      const maybe = mayName(reader.agents(), turn.heard)
      if (maybe) text += `${maybe}\n`
      const thing = thingLine(turn, reader.agents(), needs.flatMap((d) => sides(d)), (id) => nameOf(id))
      if (thing) text += `${thing}\n`
      const slip = slipOf(turn.heard)
      if (slip) text += `They put themselves right as they spoke: "${slip.now}" stands in place of "${slip.was}". Only that counts, and it is clear: it is no "not", and no choice between the two.\n`
      const inTheEnd = slip || !givesIt(turn.heard, reader.agents().map(({ name }) => name)) ? undefined : changeOf(turn.heard)
      if (inTheEnd) text += `They changed their mind as they spoke: "${inTheEnd}" counts, in place of what it changes. An order goes once, as it is in the end. Where they say what an agent does or when ("Shop starts at eight, I mean nine."), that is their order for it: call tell ("Start at nine.").\n`
      return { text: `${text}They said: "${asSaid(turn)}"\n${asks.length && !isBare ? 'That is: what does it still need from them? Of two things that it asked in one breath one may have its answer already: leave that one out. Where each has its answer, say so, with what they chose.\n' : ''}Answer in ${tongue === 'vi' ? 'Vietnamese' : 'English'}, ${wantsMore(turn.heard) ? 'in up to four short sentences' : background || stretch ? 'in three short sentences' : isStatus ? 'in two short sentences' : 'in one short sentence'}, as <say>[feeling] …</say>.`, view: viewed.length > 0 }
    },
    sources(asked) {
      const names = namesOf(reader.agents())
      return [
        notes.page(), everyAgent(names).map(([, line]) => line).join('\n'),
        asked ? [asked.spoken, asked.about, asked.facts.join('; ')].filter(Boolean).join('\n') : '',
      ].filter(Boolean)
    },
    journal(found) {
      for (const one of found ?? []) history.set(JSON.stringify(one), one)
      return [...history.values()]
    },
    anew(talked) {
      const was = told, its = told = new Told()
      try { return { text: this.compose(undefined, talked).text, taken() { told = its; history.clear() } } } finally { told = was }
    },
    fresh() { told.clear(); history.clear() },
    isFresh: () => told.isEmpty,
    close: unfollow,
  }
}
