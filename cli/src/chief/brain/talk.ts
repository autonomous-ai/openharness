/**
 * One talk with the person, begun by either side the same way: they tap and lead, or Chief asks for a minute (opening.ts). It
 * goes on by itself, from one thing that waits to the next they picked (picking.ts), until nobody speaks or one says goodbye.
 *
 * Code answers what needs no model, in the time speech takes: a decision is told in its own words, one of its options said back
 * is sent, "later" and "again" are done. The model gets the rest (brief.ts). What became of words for an agent is said by code
 * alone (speech.ts): never by the model, which says "sent" whether it sent or not.
 *
 * What the talk stands on is written with each line of it, so that a yes at another Pro, or to a Chief that has just started
 * again, is to what was asked here.
 *
 * Each step is written down for whoever watches (steps.ts), and nothing waits for that.
 */
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Book } from '../shared/book.js'
import { newSince } from '../listen/presence.js'
import type { ChiefLine, Decision, Devices, Log, NewSince, Reader, Trace } from '../types.js'
import { EVERYDAY, EXCHANGES, LATELY_MS, oneLine, openBrief, took, type Exchange, type Stands, type Talked } from './brief.js'
import { alike, isOpen } from './check.js'
import { LATER_MS, type Decisions } from './decisions.js'
import type { Again, Delivery, Sent, Turn } from './deliver.js'
import { endingIn, endsBy, endSaid, endsUnasked } from './ending.js'
import {
  asksAgain, asksAPerson, asksBackground, asksBeside, asksDecided, asksElse, asksOptions, asksPicture, asksSent, asksStatus, asksView, asksViewOf, asksWhy, beginsNo, content, doubts, chosenOf, forbidden, isAnswer, isBareHum, isForChief, isGlad, isHum, isNo, isNoise, isOrder, isOwnAnswer, isQuestion, isShaky, isRetry, isTold, isYes, isYesOrNo, letsItBe, meant, misheard, needsThought, optionOf, ordersIt, plain, readsAsAnswer, saidOfIt, saysBye, saysThanks, saysTheRest, saysWhat, shares, shortOf, stopsShort, takenBack, tongueOf, understood, viewOf, wantsAsked, wantsMore, within, wrongTongue,
  type Choice, type Put, type Tongue,
} from './heard.js'
import { openFeelings } from './feeling.js'
import { handles, mentioned, named, namedIn, type Mention } from './names.js'
import { everything, project } from './going.js'
import type { Notes } from './notes.js'
import { BUSY_MS, busyUntil, greetSaid, isBusy, isGreeting, isNear, isWait, newsAndSaid, openingSaid, quietSaid, openOpening, restMs, wantsIt, type Begun, type Raised } from './opening.js'
import { asksLimits, limitsSaid } from './limits.js'
import { holdLooks } from './reason.js'
import { openReports, reportSaid, type Report } from './report.js'
import { openSecond, type Reason } from './second.js'
import { SessionFailed, type Run, type Session } from './session.js'
import { aloud, arrivedSaid, askSaid, asksEither, backSaid, bareOption, behindSaid, bothSaid, countSaid, crowdSaid, decidedSaid, doneSaid, few, glanceSaid, heardSaid, inTongue, isBehind, lostSaid, nothingSaid, notPlain, offersLater, offersToAsk, onlyThisSaid, optionsSaid, outcomeSaid, plainest, questionsIn, sayable, saysAgain, saysUnseen, sentences, takesYes, tellSaid, toSaid, viewSaid, whySaid, tellsNothingNew, whichSaid, wholeSoFar, withoutClaims, BYES, FEW, MOMENTS, MORE, MOST_LETTERS, SAID, type Behind } from './speech.js'
import { untraced } from './steps.js'
import { openVoice, type Clip } from './voice.js'
import { loudness, setLoudness, type Loudness } from './volume.js'
import { nearTo } from './near.js'
import { namesOther, yesOrNoIn } from './other.js'
import { forWhom } from './room.js'
import { inWords, laterSaid, moreWaits, offSaid, pick, restSaid, wantsTopic, whatWaits, whichTopicSaid, type Waits } from './picking.js'
import { asksDone, order, sinceSaid } from './plain.js'
import { laterAt, putsOff, timeIn, whenSaid } from './when.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What was said at another computer of theirs is in the file: it is one talk. */
  shared(): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  /** The step of the talk that is on. */
  talking(): string | undefined
  /** What waits for them has changed: Chief may begin a talk with it. */
  changed(): void
  /** The languages they lately spoke with Chief in. */
  tongues(): Tongue[]
  /** The session is a new one: it is told everything again. */
  fresh(): void
  close(): Promise<void>
}

/** Our server reads a conversation again whole at each turn, and the person waits for that: 1.0 to 1.4 s to the first word at
 *  6,000 tokens, 1.7 s at 20,000, 3.7 s at 60,000 (measured 2026-12-29). So its session is a new one past this many. */
export const TALK_HOLDS = 10_000
/** The clock of a turn, in ms from the end of their words. What measures whether an answer is right gives it more (talkScore.ts). */
export interface Limits {
  /** With nothing said by then, code says a few words, as the first of the clip that the answer comes in. The model is never
   *  stopped for being slow: asked again it stood at the end of the same line (2026-12-29, a server that others use too). */
  word: number
  /** What code knows of the agent they ask about, or that nothing was found, is said by then. */
  known: number
  /** Nothing more is looked up. */
  looks: number
  /** The answer is over. An order that is still on its way then is told of once it is there. */
  answer: number
  /** A few words of the model's that code has its own for. */
  quick: number
}
export const LIMITS: Limits = { word: 4_000, known: 10_000, looks: 8_000, answer: 25_000, quick: 2_500 }
/** The model has begun to write: what it writes may be said in a moment. */
const WRITING_MS = 1_500
/** Past the devices' own bound on a delivery: an agent that is slow to take it is waited for. */
const DELIVERY_MS = 130_000
/** A talk in which nothing is heard or said for so long holds the looks no longer. */
const TALK_IDLE_MS = 60_000
/** What every ask of the model ends in: nothing else of what it writes is spoken. */
const inSay = (tongue: Tongue): string => `in ${tongue === 'vi' ? 'Vietnamese' : 'English'}, as <say>[feeling] …</say>.`
/** Someone who began to speak has said something by then, or never will. */
const SPEAKING_MS = 60_000
const AFTER_NO = /^\s*(?:no|nope|nah|không|thôi)\s*[,.!–-]\s*(?=\S)/iu
/** The rest of a sentence comes within this. */
const JOIN_MS = 12_000
/** An option no longer than this is said back as it is. */
const BACK_LETTERS = 60
/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80
/** From here on an answer is what they had just heard. */
const SAME_AGAIN = 0.7
/** Whether a decision still waits is asked of a model where something was written since, and for no longer than this. */
const STILL_MS = 1_000
/** What was just asked is what a "yes" is about, for this long. */
const TABLE_MS = 10 * 60_000
/** An order Chief asked back about is still meant for this long. */
const ORDER_MS = 2 * 60_000
/** What is remembered of the talk at once. The file keeps a month of it (shared/share.ts). */
const PAST = 50

/** A turn of theirs, as it is answered. */
interface Answering extends Turn {
  id: string
  since: number
  /** The end of their words: its clock runs from there. */
  from: number
  /** Stops the model alone. */
  over: AbortController
  abort: AbortController
  asked?: Decision
  /** Its answer was given, or there is none to give. */
  spoken: boolean
  /** The clip its answer has begun in, while more of it comes, and what of that the model wrote. */
  clip?: Clip
  words: string
  /** How many of [sent] they were told of. */
  told: number
  /** What code did, for whoever watches, and what the model made of it each time it was asked. */
  code: string[]
  runs: Run[]
  /** What Chief said last stands on this. */
  stands: Stands
  /** What code said while nothing else was. It is in the clip, and no part of the answer. */
  held?: string
  /** The model has begun to write. */
  isWriting?: boolean
  /** These words are for Chief, as far as code can tell: an answer, an order, or about what it follows. */
  isOurs: boolean
  /** Why these words are for somebody else in the room: nothing is said to them, and no model is asked. */
  forRoom?: string
  /** The first they say after a tap: for Chief, whatever they are about. */
  isFresh?: boolean
  /** All they said, where a part of it is done already and [heard] is the rest. */
  whole?: string
  /** It failed once, and was asked again. */
  isAgain?: boolean
  /** A question that came with an order, and stands to be answered. */
  left?: string
  /** They answered what they were asked, or gave an order; or it looks as if they gave one. */
  acting: boolean
  maybe: boolean
  /** The option that words nobody could follow may have been. */
  unclear?: number
  /** An order for many, to be asked about first. */
  crowd?: Stands['crowd']
  /** The model is theirs until they are answered: called at the end. */
  release: Array<() => void>
}
/** What Chief said last. */
interface Before extends Stands { text: string; at: number; step: string }
/** What Chief says, and what it comes from. [keeps]: their next words are to this, said before it, and not to these. */
interface Words extends Stands { text: string; answers?: string; from: string[]; decision?: string; code?: string[]; ends?: true; keeps?: Before }
/** What of a line stands for their next words. */
const standsOf = ({ put, asks, offer, isBack, later, crowd, again, opens, tells, cameFor, picks, rest, queue }: Stands): Stands => Object.fromEntries(Object.entries({ put, asks, offer, isBack, later, crowd, again, opens, tells, cameFor, picks, rest, queue }).filter(([, one]) => one !== undefined))

export function openTalk({ book, reader, decisions, notes, delivery, devices, session, reason, report, log, now = Date.now, limits = LIMITS, trace: write = untraced, about = () => undefined, behind = () => ({ agents: 0, starting: false }), still = async () => true, isUrgent = () => false }: {
  book: Book
  reader: Reader
  decisions: Decisions
  notes: Notes
  delivery: Delivery
  devices: Devices
  session: Session
  /** A call with room to think, for the second thought behind an answer (second.ts). Left out, there is none. */
  reason?: Reason
  /** The same for the sentence of what came of an order (report.ts). Left out, code has its own. */
  report?: Reason
  log: Log
  now?: () => number
  limits?: Limits
  trace?: Trace
  /** The last step about a decision (steps.ts). */
  about?: (decision: string) => string | undefined
  /** What was not looked at yet: until there is none, "nothing needs you" is not said. */
  behind?: () => Behind
  /** Whether a decision still waits for them, asked for so many ms at most (think.ts). */
  still?: (decision: string, ms: number) => Promise<boolean>
  /** An agent stands still on it, with a time within the hour. */
  isUrgent?: (d: Decision) => boolean
}): Talk {
  /** The talk that is on, a block of all that happens in it for whoever watches. */
  let talking: { step: string; at: number; isLater?: true; /** They tapped, and have said nothing yet: their first words are for Chief. */ isFresh: boolean } | undefined
  /** What thinks gives way while they talk, a minute past the last word at most: a talk whose end was never told holds nothing. */
  let holding: { release: () => void; idle: NodeJS.Timeout } | undefined
  const letGo = (): void => {
    clearTimeout(holding?.idle)
    holding?.release()
    holding = undefined
  }
  const stayOn = (): void => {
    if (!talking) return
    clearTimeout(holding?.idle)
    holding = { release: holding?.release ?? holdLooks(), idle: setTimeout(letGo, TALK_IDLE_MS) }
  }
  let endedAt = 0
  const trace: Trace = Object.assign((step: Parameters<Trace>[0]) => write({ ...(talking && step.kind !== 'conversation' && { talk: talking.step }), ...step }), { words: write.words })
  const brief = openBrief({ reader, decisions, notes, log, now })
  /** The last of what was said, on every computer of theirs. */
  let past: Exchange[] = []
  let tongue: Tongue = 'en'
  /** When the newest line was written. Each is written after those it follows, whatever the clock there says, so of two
   *  computers' lines the last is known: by their clocks alone, a yes went to the question before it. */
  let lastAt: string | undefined
  /** What the file holds that this Chief did not write, oldest first. */
  /** What came of the orders that went through Chief. */
  const reports = openReports({ reader, waits: () => decisions.open(), ...(report && { reason: report }), log, now, trace, changed: () => opening.changed() })
  const readOn = (): Exchange[] => {
    const all: Array<Exchange & { w: string }> = []
    book.news('talk', (line) => { all.push(line as unknown as Exchange & { w: string }) })
    all.sort((a, b) => (a.t < b.t ? -1 : 1))
    for (const one of all) heed(one)
    const lines = all.filter((one) => !one.landed), news = lines.filter((one) => !one.over)
    past = [...past, ...news].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-PAST)
    tongue = news.slice(-PAST).reduce<Tongue>((before, one) => tongueOf(one.heard, before), tongue)
    const newest = lines.length ? lines.reduce((a, b) => (a.w > b.w ? a : b)) : undefined
    // It is one talk: what was asked at the other Pro is what their next words here are to.
    if (newest && !(lastAt && newest.w < lastAt)) {
      lastAt = newest.w
      if (newest.over) forget(newest.table === undefined ? undefined : { id: newest.table, at: Date.parse(newest.t) })
      else {
        before = { ...newest.stands, text: newest.said, at: Date.parse(newest.t), step: '' }
        queue = newest.stands?.queue ?? []
        if (newest.stands?.asks) table = { id: newest.stands.asks, at: before.at }
      }
    }
    return news
  }
  /** Which decisions were put before them, when Chief last began a talk, and until when they want none. */
  const begun: Begun & { raised: Map<string, Raised> } = { raised: new Map(), at: 0, times: 0, until: 0 }
  /** What Chief last began with, as long as they have said nothing. */
  let opened: string[] = []
  const raise = (id: string, at: number, isMissed?: true): void => {
    const times = (begun.raised.get(id)?.times ?? 0) + (isMissed ? 1 : 0)
    begun.raised.set(id, { times, at, due: at + restMs(times), ...(isMissed && { isMissed }) })
  }
  /** Words that an agent did not have yet when they were sent, whenever that was: until their end is known. */
  const underWay = new Map<string, NonNullable<Exchange['sent']>[number]>()
  const heed = (one: Exchange): void => {
    const at = Date.parse(one.t)
    reports.line(one)
    for (const to of one.sent ?? []) if (to.id) underWay.set(to.id, to)
    if (one.landed) {
      const to = underWay.get(one.landed.id)
      if (to) { to.ok = one.landed.ok; delete to.held }
      underWay.delete(one.landed.id)
    }
    if (one.began) {
      opened = one.began
      for (const id of opened) raise(id, at, true)
      begun.at = Math.max(begun.at, at)
      begun.times++
      return
    }
    const asks = one.stands?.asks ?? one.table
    for (const id of [...(asks === undefined ? [] : [asks]), ...one.told ?? []]) raise(id, at)
    if (!one.heard) return
    // They were there to hear it. "Later" is until then, for these as for any other.
    // A line of before it had a time says `true`: an hour, as it was then.
    const until = (one.busy as unknown) === true ? at + BUSY_MS : Date.parse(one.busy ?? '')
    if (until > begun.until) begun.until = until
    for (const id of opened) begun.raised.set(id, { ...begun.raised.get(id)!, isMissed: undefined, ...(until && { due: until, isTheirs: true }) })
    opened = []
  }
  let table: { id: string; at: number } | undefined
  /** What the talk before this one had asked last: a yes is not to that any more, and it is put to them again. */
  let askedLast: { id: string; at: number } | undefined
  /** A talk that is over has no question before them. */
  const forget = (last: { id: string; at: number } | undefined): void => {
    askedLast = last
    before = table = undefined
    queue = []
  }
  let before: Before | undefined
  /** What they picked and has not come yet: it goes on with the next by itself. */
  let queue: string[] = []
  readOn()
  /** Those the session has not been told of: a new one, what code answered by itself, or what was said at another computer. */
  let unheard: Exchange[] = past.slice(-EXCHANGES)
  let current: Answering | undefined
  const feelings = openFeelings()
  const voice = openVoice({ devices, trace, feelings })
  /** When what they did not hear to its end was said: that was not told. */
  const halfHeard = new Set<string>()
  /** Which way "sent" is said next: never twice the same in a row. */
  let way = 0
  /** The step of what they are saying now, there from the moment the microphone opened. */
  let listening: { step: string; at: number } | undefined
  let pro: { pro: boolean; quiet: boolean } | undefined
  let isLocked = false
  /** What they had begun to say when a pause cut it. */
  let short: { text: string; at: number; unsure?: string[] } | undefined
  /** What was finished while they were away, until they were told. */
  let finished: NewSince['finished'] = []
  let byes = 0
  let closed = false
  /** From their first word on, looks give way. */
  let speaking: { release: () => void; late: NodeJS.Timeout } | undefined
  const spoke = (): (() => void) | undefined => {
    const was = speaking
    speaking = undefined
    clearTimeout(was?.late)
    return was?.release
  }

  const iso = (at: number): string => new Date(at).toISOString()
  const nameOf = (id: string): string => handles(reader.agents()).get(id) ?? 'it'

  /** The decision they were just asked, while it still waits. */
  const onTable = (): Decision | undefined => {
    const d = table && now() - table.at < TABLE_MS ? decisions.get(table.id) : undefined
    return d && isOpen(d) && d.how !== 'later' ? d : undefined
  }
  const recent = (): Before | undefined => (before && now() - before.at < TABLE_MS ? before : undefined)
  /** They have heard this one: a "yes" is about it. */
  const lay = (d: Decision): void => {
    table = { id: d.id, at: now() }
    queue = queue.filter((id) => id !== d.id)
    decisions.put(d.id)
  }
  /** What waits, in the order of the list, as they call it. */
  const waits = (): Waits[] => decisions.open().map((d) => ({ id: d.id, topic: d.topic ?? `${nameOf(d.agent)}'s question`, agent: nameOf(d.agent), question: d.question, options: d.options }))

  const talkBegins = (began: 'person' | 'chief', why: string, from: string[] = [], isFresh = false): void => {
    talking ??= { isFresh, step: write({ kind: 'conversation', title: began === 'person' ? 'They began to talk' : 'Chief began to talk', began, code: [why], ...(from.length && { from }) }), at: now() }
    stayOn()
  }
  /** [goesOn]: at another Pro, or here once the cable is back. After any other end nothing it asked is before them any more. */
  const talkEnds = (how: 'silence' | 'touch' | 'goodbye' | 'lost', code: string[] = []): void => {
    const goesOn = how === 'lost'
    if (!goesOn && (before || table)) {
      const d = onTable()
      forget(d && { id: d.id, at: now() })
      try { lastAt = book.write('talk', { t: iso(now()), heard: '', said: '', over: true, ...(d && { table: d.id }) }, lastAt).w } catch (error) { log(`talk: its end was not kept: ${errorKind(error)}`) }
    }
    if (talking) write({ id: talking.step, ended: talking.isLater && how === 'goodbye' ? 'later' : how, ms: now() - talking.at, ...(code.length && { code }) })
    talking = undefined
    letGo()
    endedAt = now()
    if (!goesOn) queue = []
    opening.poke()
  }

  const keep = (exchange: Exchange, heardBySession: boolean): void => {
    // In the words it was heard in at the end: only their marks can be others.
    if (guess) { const { turn, then } = guess; return void then.push(() => keep({ ...exchange, ...(exchange.heard && { heard: turn.heard }) }, heardBySession)) }
    past = [...past, exchange].slice(-PAST)
    heed(exchange)
    if (!heardBySession) unheard.push(exchange)
    try {
      lastAt = book.write('talk', { ...exchange, heard: redact(exchange.heard), said: redact(exchange.said) }, lastAt).w
    } catch (error) { log(`talk: an exchange was not kept: ${errorKind(error)}`) }
  }

  /** The clip it was said in, once the Pro took it. [on]: the clip it ends. */
  const speak = async (words: Words, on?: Clip): Promise<number | undefined> => {
    const { clip, taken } = voice.say({ ...words, text: feelings.words(words.text) }, on)
    stayOn()
    before = words.keeps ? { ...words.keeps, at: now() } : { ...standsOf(words), text: clip.text, at: now(), step: clip.step }
    if (await taken) return clip.id
    log(`talk: the Pro did not take what Chief had to say (${clip.text.length} letters)`)
    // They never heard it: a "yes" that comes next is not about this.
    if (before?.step === clip.step) before = table = undefined
    return undefined
  }
  /** Says the first of [turn]'s answer, or what comes after it, while the rest is still being written. */
  const begin = (turn: Answering, text: string, stands: Stands = {}): void => {
    if (turn.spoken || turn.signal.aborted || !text) return
    turn.clip = voice.say({ text: feelings.words(text), more: true, answers: turn.id, from: [turn.step], decision: turn.asked?.id }, turn.clip).clip
    before = { text: saidIn(turn), at: now(), step: turn.clip.step, asks: turn.asked?.id, ...stands }
  }
  /** What of its answer is in the clip. */
  const saidIn = (turn: Answering): string => (turn.clip?.text ?? '').slice(turn.held?.length ?? 0).trim()
  const second = reason && openSecond({
    reader, notes, reason, log, now, trace,
    async say(text, from) {
      const { clip, taken } = voice.say({ text, from: [from] })
      if (!await taken) return false
      // What was put forward before it still is.
      before = { ...before, text, at: now(), step: clip.step }
      keep({ t: iso(now()), heard: '', said: text, ...(before && { stands: standsOf(before) }) }, false)
      return true
    },
  })

  /** What became of the last words that went to an agent, or to [of]. */
  const arrived = (of?: string): string => {
    const last = past.findLast((one) => one.sent?.some((to) => !of || to.agent === of) && now() - Date.parse(one.t) < LATELY_MS)
    if (!last) return arrivedSaid(undefined, tongue)
    const to = last.sent!.filter((one) => !of || one.agent === of)
    // Held then, it may have been taken since: the person's words are in the agent's conversation.
    const how = (one: { agent: string; ok: boolean; held?: boolean }): 'has' | 'held' | 'not' => !one.ok ? 'not' : one.held && !((reader.agent(one.agent)?.personAt ?? '') > last.t) ? 'held' : 'has'
    const worst = (['not', 'held', 'has'] as const).find((state) => to.some((one) => how(one) === state))!
    return arrivedSaid({ how: worst, who: [...new Set(to.filter((one) => how(one) === worst).map((one) => nameOf(one.agent)))] }, tongue)
  }
  /** What they were not told of yet. */
  const outcome = (turn: Answering): string => {
    const names = handles(reader.agents()), told = turn.sent.slice(turn.told)
    return told.length ? outcomeSaid(told.map((one) => ({ ...one, who: names.get(one.agent) ?? 'it' })), tongue, way++) : ''
  }
  const exchange = (turn: Answering, said: string): Exchange => ({
    t: iso(turn.since), heard: turn.whole ?? turn.heard, said, ...(turn.asked && { table: turn.asked.id }),
    ...(turn.sent.length && { sent: turn.sent.map(({ agent, ok, held, id, text: words, decision }) => ({ agent, ok, ...(held && { held }), ...(id && { id, text: words, ...(decision && { decision }) }) })) }),
  })

  /** One turn of the model for [turn]: what of it is meant to be heard, and the rest for whoever watches. */
  const hearRun = (turn: Pick<Answering, 'runs'> | undefined, run: Run | undefined): { said?: string; run?: Run } => {
    if (!run) return {}
    const { said, aside } = aloud(run.out)
    const whole: Run = { ...run, ...(aside && { thought: [run.thought, aside].filter(Boolean).join('\n\n') }) }
    turn?.runs.push(whole)
    return { said, run: whole }
  }
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  const putIn = (d: Decision, text: string): Put | undefined => {
    const asked = new Set(content(questionsIn(text)))
    const all = d.options.flatMap((option, index) => { const own = content(option); return own.length && own.every((word) => asked.has(word)) ? [index] : [] })
    return all.length === 1 && !offersToAsk(questionsIn(text)) && isItsQuestion(d, questionsIn(text)) && !asksEither(questionsIn(text)) ? { option: all[0], how: 'back' } : undefined
  }
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  const isItsQuestion = (d: Decision, question: string): boolean => content(question).length > 0 && within(question, `${d.spoken} ${d.question} ${d.options.join(' ')}`)
  /** The agent that what Chief says ends in offering to ask. */
  const offerIn = (text: string, words: string): Stands['offer'] => {
    const question = questionsIn(text)
    if (!offersToAsk(question)) return undefined
    const { one, either } = named(reader.agents(), question)
    return one.length === 1 && !either.length ? { agent: one[0].agent.id, words } : undefined
  }
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  const unseen = (heard: string, words: string = SAID.unseen[tongue]): { text: string; offer?: Stands['offer'] } => {
    const who = brief.near(heard)
    return who ? { text: `${words} ${askSaid(nameOf(who.id), tongue)}`, offer: { agent: who.id, words: heard } } : { text: words }
  }

  /** The decision that still waits for what [one] did not take: with others that did, it is one of its own now. */
  const waitingOf = (one: Sent): string => decisions.open().find((d) => d.id !== one.decision && d.agent === one.agent && d.sent?.some((sent) => sent.agent === one.agent && !sent.ok))?.id ?? one.decision!
  /** What of [turn] did not reach its agent, to be sent again as it is. */
  const missed = (turn: Answering): Again[] => turn.sent.flatMap((one) => (one.ok || one.unknown || one.resting || !one.text ? [] : [{ agent: one.agent, text: one.text, ...(one.decision && { decision: waitingOf(one) }) }]))

  /** The next of what they picked, while it still waits. */
  const nextUp = async (): Promise<Decision | undefined> => {
    while (queue.length) {
      const d = decisions.get(queue.shift()!)
      if (d && decisions.open().some((one) => one.id === d.id) && await still(d.id, STILL_MS)) return d
    }
    return undefined
  }
  /** A decision in its own words, for the voice with its feeling, and that its agent does not stand still where it does not. */
  const words = (d: Decision): string => {
    const all = sentences(d.spoken), works = reader.agent(d.agent)?.state === 'working' ? SAID.worksOn[tongueOf(d.spoken)] : ''
    // What they are asked is what they hear last.
    const said = !works ? d.spoken : all.length > 1 ? [...all.slice(0, -1), works, all.at(-1)].join(' ') : `${d.spoken} ${works}`
    return d.tone ? `[${d.tone}] ${said}` : said
  }

  /** Gives a turn its answer, once: what became of what was sent, then [said]. [goesOn]: with the next of what they picked after it. */
  const finish = async (turn: Answering, said_: string, { heardBySession = false, view, goesOn, ends, busy, ...stands }: { heardBySession?: boolean; view?: boolean; goesOn?: true; ends?: true; /** They want no talk of Chief's own before this. */ busy?: number } & Stands = {}): Promise<void> => {
    if (turn.spoken || turn.signal.aborted) return
    turn.spoken = true
    const on = turn.clip, became = outcome(turn)
    // Decided, and more was picked: that comes by itself.
    const isDecided = said_ === '' && turn.asked !== undefined && turn.sent.some((one) => one.ok) && !isOpen(decisions.get(turn.asked.id) ?? turn.asked)
    // Chief had asked for a minute, and they had something of their own: that is done, and what it came for comes after it.
    const for_ = turn.stands.opens ?? turn.stands.cameFor, cameFor = for_ && !stands.opens && !ends && !busy ? openOf(for_).map((d) => d.id) : []
    if (cameFor.length && !said_.includes('?')) queue = [...queue, ...cameFor.filter((id) => !queue.includes(id))]
    else if (cameFor.length) stands.cameFor = cameFor
    const up = goesOn || isDecided || (cameFor.length && !said_.includes('?')) ? await nextUp() : undefined
    if (turn.signal.aborted) return
    // What is put to them is said whole: their own answer gives way to it.
    const mine = up && [saidIn(turn), became, said_, words(up)].join(' ').length > MOST_LETTERS ? few(said_, { sentences: 1, letters: Math.max(40, MOST_LETTERS - words(up).length - became.length - saidIn(turn).length) }) : said_
    // Asked whether to send it again, their yes is to that: a yes to the question itself could be the other answer.
    const again = up || said_.includes('?') ? [] : missed(turn)
    const all = feelings.words([became, mine, up && words(up), again.length ? SAID.again[tongue] : ''].filter(Boolean).join(' '))
    const rest = sayable(all, Math.max(60, MOST_LETTERS - (on?.text.length ?? 0)))
    if (rest.length < all.length - 40) turn.code.push('cut to the sentences that fit in one clip')
    const text = [saidIn(turn), rest].filter(Boolean).join(' ')
    if (up) turn.code.push(`${cameFor.length ? 'Chief had come for this' : 'they had picked more'}: "${up.topic ?? up.question}" comes by itself`)
    // What was put to them is what they answer next.
    const brought = up ?? decisions.open().find((d) => plain(text).includes(plain(d.spoken)))
    if (brought) lay(brought)
    const put = stands.put ?? (turn.asked && !stands.isBack && !brought && text.endsWith('?') ? putIn(turn.asked, text) : undefined)
    const asks = stands.asks ?? brought?.id ?? (turn.asked && (!text.endsWith('?') || put || stands.isBack || isItsQuestion(turn.asked, questionsIn(text))) ? turn.asked.id : undefined)
    const its: Stands = standsOf({ ...stands, put, asks, ...(again.length && { again }), ...(turn.asked && !brought && offersLater(questionsIn(text)) && { later: turn.asked.id }), offer: stands.offer ?? offerIn(text, turn.heard), ...(queue.length && { queue }) })
    // They asked about an agent, and hear of it: what came of their order to it is no news any more.
    const names = text.includes('?') ? [] : namedIn(reader.agents(), text).map((agent) => agent.id), told = news().filter((one) => names.includes(one.agent)).map((one) => one.id)
    keep({ ...exchange(turn, text), ms: now() - turn.since, ...(view && { view: true }), ...(busy && { busy: iso(busy) }), ...(told.length && { told }), stands: its }, heardBySession)
    // It was for Chief, and there is nothing to say to it: they are listened to anew.
    if (!text && !on) return await devices.end(true)
    const more = { ...its, from: [turn.step], decision: brought?.id ?? turn.asked?.id, ...(ends && { ends }) }
    // A clip that ran dry while the model wrote is over: what comes after it is said by itself.
    const clip = on?.isOver && rest ? await speak({ text: rest, ...more }) : await speak({ text: on ? rest : text, answers: turn.id, ...more }, on)
    // Apart from the answer, which is given: whatever comes of this changes nothing about it.
    if (clip !== undefined && heardBySession && !turn.sent.length && !turn.did && needsThought(turn.heard) && !turn.signal.aborted) {
      const think = (): void => second?.after({ heard: turn.heard, answer: text, clip, tongue, ...(turn.asked && { asked: turn.asked }), view: view === true, step: turn.step })
      if (guess) guess.then.push(think)
      else think()
    }
  }

  let moments = 0
  let greeted = 0
  /** Nothing was said yet: a few words by code, and the answer goes on in the same clip. No microphone opens in between. */
  const hold = (turn: Answering, isLast = false): void => {
    // What may be for somebody else in the room gets no word before the model has said that it is for Chief.
    if (turn.spoken || turn.clip || turn.signal.aborted || (!turn.isOurs && !turn.underway)) return
    if (turn.isWriting && !turn.underway && !isLast) return void turn.release.push(clearing(setTimeout(() => hold(turn, true), WRITING_MS)))
    const ways = MOMENTS[tongue][turn.acting || turn.maybe ? 'told' : 'asked'], said = feelings.words(turn.underway ? SAID.underway[tongue] : ways[moments++ % ways.length])
    turn.code.push(turn.underway ? 'it is on its way to the agent: they are told that' : 'nothing to say yet: they hear that it takes a moment, and the answer comes in the same clip')
    turn.clip = voice.say({ text: said, more: true, answers: turn.id, from: [turn.step], decision: turn.asked?.id }).clip
    turn.held = turn.clip.text
    // It asks nothing: what they were asked still is.
    if (before) before = { ...before, at: now() }
  }
  const clearing = (timer: NodeJS.Timeout) => (): void => clearTimeout(timer)
  /**
   * An agent can take forty seconds to take their word. They hear that it goes, and what came of it once that is known: they
   * were asked to say it again, it landed a moment later, and the agent had it twice (chiefFailures.e2e.ts).
   */
  const outlast = async (turn: Answering): Promise<void> => {
    turn.spoken = true
    turn.code.push('it is still on its way to the agent: they are told what came of it once that is known')
    await speak({ text: turn.clip ? '' : SAID.underway[tongue], answers: turn.id, keeps: before, from: [turn.step] }, turn.clip)
    await Promise.allSettled(turn.done.values())
    turn.over.abort()
    const again = missed(turn), became = [outcome(turn), again.length ? SAID.again[tongue] : ''].filter(Boolean).join(' '), its = standsOf({ again: again.length ? again : undefined })
    keep({ ...exchange(turn, feelings.words([SAID.underway[tongue], became].filter(Boolean).join(' '))), stands: its }, !turn.signal.aborted)
    if (became && !turn.signal.aborted && !closed) await speak({ text: became, ...its, from: [turn.step] })
  }
  /** The clock of [turn], until it is answered. */
  const watch = (turn: Answering): void => {
    const at = (ms: number, doing: () => unknown): void => {
      const run = async (): Promise<void> => { if (!turn.spoken && !turn.signal.aborted) await doing() }
      turn.release.push(clearing(setTimeout(() => { void run().catch((error) => log(`talk: the clock of a turn failed: ${errorKind(error)}`)) }, Math.max(1, turn.from + ms - now()))))
    }
    at(limits.word, () => hold(turn))
    at(limits.looks, () => { turn.isLate = true })
    at(limits.known, async () => {
      if (turn.acting || turn.maybe || turn.words || turn.underway || turn.sent.length) return
      const own = wasAtIt(turn) && !turn.hasFound ? undefined : await known(turn)
      // A question it looked for all that time, and found nothing: that is the answer. So is what code knows of whom they ask about.
      if (own === undefined && (!wasAtIt(turn) || turn.hasFound)) return
      const said = own === undefined ? unseen(turn.heard) : { text: own }
      turn.code.push('the model has no answer yet, and code has one: it is not waited for')
      await finish(turn, said.text, { offer: said.offer })
      turn.over.abort()
    })
    at(limits.answer, () => (turn.underway ? outlast(turn) : turn.over.abort()))
  }

  /** Puts the first of [all] to them that still waits, in its own words; [none] when none does. */
  const bring = async (all: Decision[], none: string, { answers, from, first }: { answers?: string; from: string; first?: string }): Promise<void> => {
    let d: Decision | undefined
    for (const one of all) if (!d && await still(one.id, STILL_MS)) d = one
    if (d) lay(d)
    const text = feelings.words([first, d ? words(d) : none].filter(Boolean).join(' '))
    const its: Stands = standsOf({ asks: d?.id, ...(queue.length && { queue }) })
    keep({ t: iso(now()), heard: '', said: text, ...(d && { table: d.id }), stands: its }, false)
    const opened = d && about(d.id)
    await speak({ text, answers, ...its, from: opened ? [from, opened] : [from], decision: d?.id, code: d ? ['its own words, written when it was opened'] : [] })
  }
  /** What waits after the one before them: first what they picked. */
  const next = async (turn: Answering): Promise<void> => {
    const open = decisions.open(), at = open.findIndex((d) => d.id === onTable()?.id), left = behind()
    const mine = queue.flatMap((id) => open.filter((d) => d.id === id))
    await bring([...mine, ...open.slice(at + 1).filter((d) => !mine.includes(d))], at >= 0 ? [SAID.noMore[tongue], behindSaid(left, tongue)].filter(Boolean).join(' ') : nothingSaid(left, tongue), { answers: turn.id, from: turn.step })
  }
  /** Those of these that still wait, in this order. */
  const openOf = (ids: string[]): Decision[] => { const open = decisions.open(); return ids.flatMap((id) => open.filter((d) => d.id === id)) }

  /** Words of theirs that were held, and never reached their agent: by the row they wait in now, or an id of their own. */
  const lost = new Map<string, Again>()
  const lostRows = (): Waits[] => [...lost].filter(([, one]) => !one.decision).map(([id, one]) => ({ id, topic: nameOf(one.agent), agent: nameOf(one.agent) }))
  /** Asks whether what never arrived goes again. Nothing is sent again by itself. */
  const askAgain = async (ids: string[]): Promise<{ text: string; stands: Stands }> => {
    const again = ids.map((id) => lost.get(id)!)
    return { text: lostSaid(again.map((one) => nameOf(one.agent)), again.every((one) => one.decision), tongue), stands: { again, ...(again.length === 1 && again[0].decision && { asks: again[0].decision }) } }
  }
  /** What came of words that an agent did not have yet when they were sent. */
  const landed = async ({ id, agentId, ok }: { id: string; agentId: string; ok: boolean }): Promise<void> => {
    const one = underWay.get(id)
    if (!one) return
    const line: Exchange = { t: iso(now()), heard: '', said: '', landed: { id, ok } }
    heed(line)
    try { book.write('talk', { ...line }) } catch (error) { log(`talk: what came of an order was not kept: ${errorKind(error)}`) }
    if (!one.text || ok) return
    const d = one.decision === undefined ? undefined : decisions.lost(one.decision, agentId), key = d?.id ?? `lost:${id}`
    lost.set(key, { agent: agentId, text: one.text, ...(d && { decision: d.id }) })
    trace({ kind: 'sent', title: `${nameOf(agentId)} never got what was held for it`, agent: agentId, ...(d && { decision: d.id }), code: ['it is not sent again by itself: they are asked'] })
    // In a talk, between two turns, it is said as it is known. Else Chief begins one with it.
    if (!talking || current || speaking) return opening.changed()
    const { text, stands } = await askAgain([key]), was = { before, table }
    if (stands.asks) table = { id: stands.asks, at: now() }
    if (await speak({ text, ...stands, from: [] }) === undefined) {
      // Not taken: it is still to be told.
      ({ before, table } = was)
      return opening.changed()
    }
    lost.delete(key)
    keep({ t: iso(now()), heard: '', said: feelings.words(text), stands, began: [key] }, false)
  }

  /** What came of their orders and they were not told, or not when it was said to an empty room: that once more (opening.ts). */
  const news = (): Report[] => reports.rows().filter(({ id }) => { const was = begun.raised.get(id); return !was || (was.isMissed === true && was.times < 2) })
  /** Chief has begun with each of these before. */
  const isAgain = (ids: string[]): boolean => ids.length > 0 && ids.every((id) => begun.raised.get(id)?.times)
  const opening = openOpening({
    waits: () => [...lostRows(), ...news().map(({ id, agent }) => ({ id, topic: nameOf(agent), agent: nameOf(agent) })), ...waits()], now, isNews: (id) => reports.rows().some((one) => one.id === id), isUrgent: (id) => { const d = decisions.get(id); return lost.has(id) || (d !== undefined && isUrgent(d)) },
    around: () => ({ pro: pro?.pro === true, quiet: pro?.quiet === true, locked: isLocked, there: isNear(reader.presence(), now()), isTalking: talking !== undefined || speaking !== undefined || current !== undefined, endedAt }),
    begun: () => begun,
    async begin(all, back) {
      // What did not arrive comes first, by itself.
      const gone = all.filter((id) => lost.has(id)), ids = gone.length ? gone : all, again = gone.length ? await askAgain(gone) : undefined
      const told = gone.length ? [] : news().filter(({ id }) => ids.includes(id)), asks = ids.filter((id) => !told.some((one) => one.id === id))
      const rows = waits(), needs = asks.flatMap((id) => rows.filter((one) => one.id === id)), isBack = back !== undefined
      const also = told.length ? newsAndSaid('', needs, { isBack, tongue }).length : 0
      const text = again?.text ?? (told.length ? newsAndSaid(reportSaid(told, handles(reader.agents()), tongue, MOST_LETTERS - also), needs, { isBack, tongue }) : openingSaid(needs, { isBack, isAgain: isAgain(ids), finished: back?.finished, times: begun.times, tongue }))
      const from = [...told.map(({ step }) => step), ...ids.map((id) => about(id))].filter((one) => one !== undefined)
      const { clip, taken } = voice.say({ text, from, decision: asks.length === 1 ? decisions.get(asks[0])?.id : undefined })
      // One that was not taken has said nothing: what they were asked before still stands.
      if (!await taken) return undefined
      talkBegins('chief', again ? 'words of theirs never reached their agent' : told.length ? `${told.length === 1 ? 'an order' : `${told.length} orders`} of theirs ${told.length === 1 ? 'has' : 'have'} ended${asks.length ? ', and something needs them' : ''}` : back ? 'they came back, and something waits for them' : `${ids.length === 1 ? 'a decision' : `${ids.length} decisions`} ${isAgain(ids) ? 'still waited' : 'opened'}`, from)
      write({ id: clip.step, talk: talking!.step })
      const its: Stands = again?.stands ?? (asks.length ? { opens: asks } : { tells: true })
      if (its.asks) table = { id: its.asks, at: now() }
      for (const id of gone) lost.delete(id)
      before = { ...its, text: clip.text, at: now(), step: clip.step }
      keep({ t: iso(now()), heard: '', said: clip.text, stands: its, began: ids }, false)
      return ids
    },
    held(id, why) {
      const d = decisions.get(id), one = d ? undefined : news().find((row) => row.id === id), step = heldSteps.get(id), agent = d?.agent ?? one?.agent
      if (!agent || heldWhy.get(id) === why) return
      heldWhy.set(id, why)
      heldSteps.set(id, write({ ...(step && { id: step }), kind: 'held', title: d ? `Chief began no talk with this yet: ${d.topic ?? d.question}` : `Chief has not told this yet: ${reportSaid([one!], handles(reader.agents()), tongue)}`, agent, ...(d && { decision: id }), code: [why] }))
    },
  })
  const heldSteps = new Map<string, string>(), heldWhy = new Map<string, string>()

  /** A question in at most ten words of theirs, from the model when code has none in their language. Undefined: neither has. */
  const askShort = async (turn: Answering, d: Decision, title: string, what: string): Promise<string | undefined> => {
    const asking = `They were just asked: "${d.spoken}" They said: "${turn.heard}" ${what} At most ten words. Call no tool. Write it ${inSay(tongue)}`
    const step = trace({ kind: 'talk', title, from: [turn.step], prompt: 'talk', in: asking, decision: d.id })
    try {
      const { said = '', run } = hearRun(undefined, (await session.ask(asking, { timeoutMs: limits.quick, signal: turn.signal })).run)
      const question = questionsIn(sayable(feelings.words(said)))
      const fits = question !== '' && question.length <= 2 * BACK_LETTERS && !wrongTongue(question, tongue)
      trace({ id: step, ...(run && { runs: [run], ms: run.ms }), code: [fits ? 'one short question: it is said' : 'no short question in their language: code says it'] })
      return fits ? question : undefined
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      trace({ id: step, ...(error.run && { runs: [error.run] }), code: ['the model did not answer at once: code says it'] })
      if (error.kind === 'cancelled' || error.kind === 'closed') throw error
      return undefined
    }
  }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  const sayBack = async (turn: Answering, d: Decision, choice: Choice, isHeard = false): Promise<void> => {
    const option = d.options[choice.option]
    const say = (of: string): string => (isHeard ? heardSaid(of) : backSaid(of, tongue))
    const text = tongueOf(option) === tongue && bareOption(option).length <= BACK_LETTERS ? say(option)
      : await askShort(turn, d, 'Saying it back, short and in their language', `They most likely mean this choice: "${option}" Say only that choice back to them as one yes-or-no question, such as ${tongue === 'vi' ? '"Phần mở đầu lên trước, đúng không?"' : '"The primer up front, yes?"'}`)
    trace({ id: turn.step, code: turn.code })
    await finish(turn, text ?? say(bareOption(option).split(/[:;,]/)[0]), { put: { option: choice.option, how: choice.how ?? 'back' } })
  }
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. */
  const askOptions = async (turn: Answering, d: Decision): Promise<void> => {
    if (d.options.length === 2) return sayBack(turn, d, { option: 0, sure: false })
    const all = d.options.map(bareOption).join()
    const text = all.length <= 2 * BACK_LETTERS && tongueOf(all) === tongue ? optionsSaid(d.options, tongue)
      : await askShort(turn, d, 'Asking which, short and in their language', `Ask them which of these they want, as one question: ${d.options.map((option) => `"${option}"`).join(', ')}.`)
    trace({ id: turn.step, code: turn.code })
    if (text) await finish(turn, text, { asks: d.id, isBack: true })
    else await sayBack(turn, d, { option: 0, sure: false })
  }

  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  const inOwnWords = async (turn: Answering): Promise<void> => {
    const { asked, heard } = turn
    if (!asked) {
      const { text, offer } = isQuestion(heard) ? unseen(heard) : { text: SAID.unsent[tongue], offer: undefined }
      return await finish(turn, text, { offer, heardBySession: true })
    }
    if (!doubts(heard) && !isQuestion(heard)) return await askOptions(turn, asked)
    const fact = asked.facts.find((one) => tongueOf(one, tongue) === tongue && one.length <= FACT_LETTERS)
    const again = doubts(heard) ? SAID.wait[tongue] : questionsIn(asked.spoken) || asked.spoken
    await finish(turn, [fact && `${fact.replace(/[.!]+$/, '')}.`, again].filter(Boolean).join(' '), { heardBySession: true, ...(!doubts(heard) && { asks: asked.id }) })
  }

  /** Their words say by themselves what they want of [asked], and speak of no other agent. */
  const isTheirAnswer = (turn: Answering, asked: Decision): boolean => !turn.question && !asksBeside(turn.heard) && isOwnAnswer(turn.heard, `${asked.question} ${asked.options.join(' ')} ${asked.spoken}`) && !isOrder(turn.heard) && misheard(asked.options, turn.heard) === undefined
    && !loudness(turn.heard, asked) && mentioned(reader.agents(), turn.heard).every((one) => one.agent.id === asked.agent)

  /** The decision they name, though another or none was put to them, and what they choose of it: "for the docs page, use the
   *  pictures" sent nothing, and they were told that Docs would. */
  const chosenElsewhere = (turn: Answering, named: Mention[]): { d: Decision; option: number } | undefined => {
    const { heard, asked } = turn, topic = wantsTopic(waits(), heard)
    const found = decisions.open().filter((d) => d.id !== asked?.id && (d.id === topic || named.some((one) => one.agent.id === d.agent))).flatMap((d) => {
      const option = chosenOf(d, heard, `${d.topic ?? ''} ${nameOf(d.agent)} ${named.map((one) => one.heard).join(' ')}`)
      return option === undefined ? [] : [{ d, option }]
    })
    return found.length === 1 ? found[0] : undefined
  }

  /** The one decision they name, just put to them or not, and what they say of it. Not a question, nor an order for an agent. */
  const saidOfOne = (heard: string, asked: Decision | undefined): { d: Decision; words: string; isIt: boolean } | undefined => {
    if (isQuestion(heard) || isForChief(heard) || isOrder(heard) || doubts(heard) || asksBeside(heard)) return undefined
    const all = decisions.open().flatMap((d) => { const said = saidOfIt(heard, { topic: d.topic ?? '', agent: nameOf(d.agent), asks: `${d.question} ${d.options.join(' ')}` }); return said ? [{ d, ...said }] : [] })
    // Of two that its agent asks, the one before them is meant.
    const found = all.some(({ d }) => d.id === asked?.id) ? all.filter(({ d }) => d.id === asked?.id) : all
    return found.length === 1 && saysWhat(found[0].words) && !isOrder(found[0].words) ? found[0] : undefined
  }

  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  const askWhether = (turn: Answering, d: Decision): Promise<void> => {
    const word = yesOrNoIn(turn.heard), choice = word === undefined ? undefined : understood(d, word), topic = inWords(d.topic ?? `${nameOf(d.agent)}'s question`, tongue)
    const isAlone = word !== undefined && typeof choice === 'object' && choice.sure
    return finish(turn, isAlone ? toSaid(isYes(word), topic, tongue) : tellSaid(nameOf(d.agent), turn.heard, tongue), isAlone ? { put: { option: choice.option, how: 'back' }, asks: d.id } : { offer: { agent: d.agent, words: turn.heard, decision: d.id } })
  }
  /** The agents they name, as they were heard. */
  const namesIn = (words: string): string[] => mentioned(reader.agents(), words).map((one) => one.heard)
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  const askEnding = (turn: Answering, { agent, words, decision }: { agent: string; words: string; decision?: string }, heardBySession = false): Promise<void> =>
    finish(turn, endSaid(words, nameOf(agent), tongue, namesIn(words)), { offer: { agent, words, ...(decision && { decision }) }, ...(turn.asked && { asks: turn.asked.id }), heardBySession })
  /** What code can say of what they asked, when the model is late, fails, or wrote nothing to be heard: what the agent they ask
   *  about does, or did last. */
  const known = async (turn: Answering): Promise<string | undefined> => {
    const { one, either } = named(reader.agents(), turn.heard), agent = one[0]?.agent
    if (turn.asked || one.length !== 1 || either.length) return undefined
    const said = (await reader.read(agent.id, { limit: 14 })).findLast((one) => one.from === 'agent')?.text ?? ''
    turn.code.push(`code says what it knows of ${nameOf(agent.id)}`)
    return glanceSaid({ name: nameOf(agent.id), state: agent.state, at: agent.at, words: said }, tongue)
  }

  /** What was finished while they were away, for one who wants to hear it. */
  const tellDone = (): string => {
    const all = finished.map(({ agent, asked }) => ({ who: nameOf(agent.id), asked: oneLine(asked.text, 60).replace(/[.!?…]+$/, '') }))
    finished = []
    return doneSaid(all, tongue)
  }
  /** What is before them stays in the list: only what they put off goes from it. Then what they had picked, or what else waits. */
  const leaveIt = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    const others = waits().filter(({ id }) => id !== turn.asked?.id && !queue.includes(id))
    table = undefined
    return did('they want this one left: it stays in the list', () => finish(turn, [SAID.stays[tongue], !queue.length && others.length ? moreWaits(others, tongue) : ''].filter(Boolean).join(' '), { goesOn: true, ...(!queue.length && others.length && { picks: others.map(({ id }) => id) }) }))
  }
  /** They were asked for a minute, or speak of what waits: which of it they want now, and which not. True once that is answered. */
  const byList = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const { heard, asked, stands: { opens, picks, rest } } = turn
    const all = waits(), got = pick(heard, all, { offered: picks, asked, queue, about: rest ?? (opens && { ids: opens }) }, now())
    const some = (n: number): string => (n === 1 ? 'one' : String(n))
    /** The first of these now, and the others after it by themselves. */
    const go = (ids: string[], line: string): Promise<true> => did(line, async () => {
      // What they bring up themselves comes before what they had picked. A pick from the list is all they want of it.
      queue = [...ids.slice(1), ...(picks ? [] : queue.filter((id) => !ids.includes(id)))]
      turn.spoken = true
      await bring(openOf(ids), SAID.settled[tongue], { answers: turn.id, from: turn.step })
    })
    // "Not now, later" to the opening is about the talk: what waits stays. With a time of theirs it is about that.
    const hush = opens && isBusy(heard) && !turn.acting && !turn.maybe
    // "What else is waiting?" leaves out what they know of already, and is answered further down.
    if (!got || ('all' in got && asksElse(heard)) || (hush && busyUntil(heard, now()) - now() <= BUSY_MS)) {
      if (opens && !hush && wantsIt(heard)) return openOf(opens).length ? go(openOf(opens).map(({ id }) => id), 'they have a minute') : opens.length && all.length ? go([all[0].id], 'they have a minute, and what Chief came for is settled: what waits first is brought') : did('they want to hear what is done', () => finish(turn, tellDone()))
      // "Tell Docs to wait until tomorrow" is an order of their own, and no "tomorrow" to that.
      if (hush) {
        if (talking) talking.isLater = true
        const until = busyUntil(heard, now())
        return did(`not now: Chief begins none for ${Math.round((until - now()) / 60_000)} minutes`, () => finish(turn, (isWait(heard) ? SAID.sure : SAID.busy)[tongue], { ends: true, busy: until }))
      }
      if (rest && isNo(heard)) return did('they do not want that put off', () => finish(turn, SAID.okay[tongue], asked ? { asks: asked.id } : { goesOn: true }))
      if (picks && isNo(heard)) return did('they want none of it now', () => finish(turn, SAID.okay[tongue]))
      return false
    }
    if ('all' in got) {
      if (all.length > 1) return did('they ask what waits: how many, and which matter most', () => finish(turn, whatWaits(all, tongue), { picks: all.slice(0, 3).map(({ id }) => id) }))
      turn.spoken = true
      return did('they ask what waits: the one there is, or that there is none', () => bring(decisions.open(), nothingSaid(behind(), tongue), { answers: turn.id, from: turn.step }))
    }
    if ('next' in got) { turn.spoken = true; return did('they ask for the next one', () => next(turn)) }
    if ('which' in got) return did('their words fit more than one: they are asked which', () => finish(turn, whichTopicSaid(all.filter(({ id }) => got.which.includes(id)).map(({ topic }) => topic), tongue), { picks: got.which, asks: asked?.id }))
    if ('skip' in got) {
      const others = picks?.filter((id) => !got.skip.includes(id)) ?? []
      if (others.length) return go(others, `they want the others that were named: ${some(others.length)}`)
      queue = queue.filter((id) => !got.skip.includes(id))
      // It stays in the list: only what they put off goes from it.
      if (!asked || !got.skip.includes(asked.id)) return did('they do not want that one now: it stays in the list', () => finish(turn, SAID.okay[tongue], { asks: asked?.id }))
      return leaveIt(turn, did)
    }
    if ('take' in got) {
      const { take, later, until } = got
      if (!later || until === undefined) return go(take, `they want ${some(take.length)} of what waits`)
      table = undefined
      queue = take
      return did('they picked, and put off the rest: that is said back with how many', () => finish(turn, restSaid(later.length, until, now(), tongue), { rest: { ids: later, until } }))
    }
    // Said back already, or each of them named: it is done. More at once are said back with how many.
    const { later, until } = got
    if (!rest && !opens && (got.rest || later.length > 3)) return did('they put off many: said back with how many', () => finish(turn, got.rest ? restSaid(later.length, until, now(), tongue) : laterSaid(later, until, all, now(), tongue), { rest: { ids: later, until }, asks: asked?.id }))
    for (const id of later) decisions.close(id, 'later', { until: iso(until) }, 'they said when')
    queue = queue.filter((id) => !later.includes(id))
    const isOff = asked !== undefined && later.includes(asked.id), said = offSaid(rest || opens ? [] : later, until, all, now(), tongue)
    if (isOff) table = undefined
    if (opens) return did('not now, and they said when', () => finish(turn, said, { ends: true, busy: Math.min(until, now() + BUSY_MS) }))
    return did(`put off until they said: ${some(later.length)}`, () => finish(turn, said, asked && !isOff ? { asks: asked.id } : { goesOn: true }))
  }

  /** It went. [besides], what they said beside it, is answered by itself, and the order is no part of that any more. */
  const sentThen = async (turn: Answering, line: string, besides: string | undefined, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    if (!besides) return did(line, () => finish(turn, ''))
    turn.code.push(`${line}, and what they said beside it comes next`)
    const became = outcome(turn)
    turn.told = turn.sent.length
    begin(turn, became)
    turn.whole ??= turn.heard
    Object.assign(turn, { heard: besides, left: besides, stands: {}, earlier: undefined, isOffered: undefined }, looksLike(besides, turn.asked, undefined))
    return await byCode(turn)
  }

  /** What needs no model. True once the turn is answered. */
  const byCode = async (turn: Answering): Promise<boolean> => {
    const { asked, heard } = turn
    const did = async (line: string, doing: () => Promise<unknown>): Promise<true> => {
      trace({ id: turn.step, code: [...turn.code, line, 'no model was asked'] })
      await doing()
      return true
    }
    // A hum may be anybody's in the room. It is a yes to "got a minute?" alone; what else was asked is asked once more, in a few
    // words, and a second hum is as if nobody had spoken.
    if (isBareHum(heard) && !turn.stands.opens) {
      const asks = questionsIn(turn.before), choice = asked && !turn.question ? understood(asked, heard, turn.put, turn.before, turn.isBack) : undefined
      if (!asks || turn.before === asks || turn.put?.how === 'back') { turn.spoken = true; return did('a hum, and it was asked back already: as if nobody had spoken', () => devices.end(true)) }
      return did('a hum is no answer: they are asked once more, in a few words', () => (asked && typeof choice === 'object' ? sayBack(turn, asked, { ...choice, sure: false }) : finish(turn, asks, turn.stands)))
    }
    const { again } = turn.stands, shaky = isShaky(heard, turn.unsure)
    /** They are asked whether these words go to [agent], as the answer to [decision] where they are one. */
    const askFirst = (agent: string, words: string, decision?: string, why = 'one of these words may have been heard wrong'): Promise<true> => did(`${why}: they are asked, and nothing is sent`, () => finish(turn, tellSaid(nameOf(agent), words, tongue), { offer: { agent, words, ...(decision && { decision }) } }))
    // A yes that the recognizer doubts is no yes yet: what it was to is asked again.
    if (shaky && isYesOrNo(heard) && (again || turn.stands.rest || turn.stands.crowd || turn.stands.offer || turn.stands.later) && questionsIn(turn.before)) return did('that yes or no may have been heard wrong: they are asked again', () => finish(turn, questionsIn(turn.before), turn.stands))
    if (again && (isYes(heard) || isRetry(heard))) {
      const sent = await delivery.again(turn, again)
      return did('they want it sent again: the very same words go', () => finish(turn, sent.ok ? '' : SAID.settled[tongue]))
    }
    if (again && isNo(heard)) return did('they do not want it sent again', () => finish(turn, SAID.okay[tongue], { asks: asked?.id }))
    if (takenBack(heard, asked)) return did('they took it back in the same breath: nothing is sent', () => finish(turn, SAID.unsaid[tongue], { asks: asked?.id }))
    const bar = forbidden(heard)
    if (bar && !ordersIt(bar.rest, mentioned(reader.agents(), bar.rest).map((one) => one.heard))) return did('they want it told to nobody: nothing is sent', () => finish(turn, SAID.unsaid[tongue], { asks: asked?.id }))
    if (saysBye(heard)) return did('they end the talk', () => finish(turn, BYES[tongue][byes++ % BYES[tongue].length], { ends: true }))
    if (isGreeting(heard) && !turn.stands.opens && (turn.isFresh || /(?:^| )chief(?= |$)/u.test(plain(heard)))) {
      const open = decisions.open(), rows = waits()
      if (asked) return did('they greet: what they were asked is said again', () => finish(turn, `${greetSaid(1, '', greeted++, tongue)} ${questionsIn(asked.spoken) || asked.spoken}`, { asks: asked.id }))
      if (!open.length) return did('they greet, and nothing waits', () => finish(turn, isBehind(behind()) ? `${greetSaid(1, '', greeted++, tongue)} ${nothingSaid(behind(), tongue)}` : quietSaid(greeted++, tongue)))
      turn.spoken = true
      return did('they greet: what waits comes', () => bring(open, '', { answers: turn.id, from: turn.step, first: greetSaid(open.length, rows[0].topic, greeted++, tongue) }))
    }
    // "Scrap the project" is an answer only where the question was just that (ending.ts).
    if (endingIn(heard, namesIn(heard)) === 'all') {
      const to = order(heard, reader.agents()), names = namedIn(reader.agents(), heard), whom = to?.agents ?? (names.length ? names.map((agent) => agent.id) : asked ? [asked.agent] : turn.about ?? []), isTheirs = !to && asked?.agent === whom[0], words = to?.message ?? heard
      if (whom.length === 1 && endsUnasked(words, isTheirs ? asked : undefined, namesIn(words))) return did('that ends a whole project, and nobody had put it to them: it is said back first, and nothing is sent', () => askEnding(turn, { agent: whom[0], words, ...(isTheirs && { decision: asked!.id }) }))
    }
    if (saysThanks(heard)) return did('they thank', () => finish(turn, SAID.welcome[tongue], { asks: asked?.id }))
    // An answer to what the talk before this one had asked is to nothing now, and may be about something else: it is put again.
    const old = asked || turn.before || !askedLast || now() - askedLast.at > TABLE_MS ? undefined : decisions.get(askedLast.id)
    if (old && isOpen(old) && old.how !== 'later') {
      const choice = understood(old, heard)
      if (isYesOrNo(heard) || (typeof choice === 'object' && choice.sure)) {
        askedLast = undefined
        turn.spoken = true
        return did('that would answer what was asked in the talk before this one: it is put to them again', () => bring([old], SAID.settled[tongue], { answers: turn.id, from: turn.step }))
      }
    }
    // "Not now", where that is one of the options, is the answer: it was taken for later, and the agent heard nothing.
    // "Leave it", to "Fix it, or leave it?", is what they choose too, and no wish to have it wait.
    const isOption = asked !== undefined && (optionOf(asked.options, heard) !== undefined || (letsItBe(heard) && shares(heard, `${asked.spoken} ${asked.options.join(' ')}`)))
    if (saysTheRest(heard) && putsOff(heard, now()) && !isOrder(heard) && waits().every(({ id }) => id === asked?.id)) {
      return did('they put off the rest, and there is none', () => finish(turn, asked ? onlyThisSaid(questionsIn(asked.spoken) || asked.spoken, tongue) : SAID.noneLeft[tongue], { asks: asked?.id }))
    }
    // "The key, tonight" answers "Add it tonight?"; of one that asks for no time it puts the asking off (picking.ts).
    const named_ = saidOfOne(heard, asked), isItsTime = named_?.isIt === true && shares(named_.words, `${named_.d.question} ${named_.d.options.join(' ')}`)
    // "Hm, hard to say. Skip that one for now.": the model had an opinion of its own on that.
    if (!isOption && asked && letsItBe(heard)) return leaveIt(turn, did)
    if (!isOption && !isItsTime && await byList(turn, did)) return true
    const { later, crowd, offer } = turn.stands
    if (later && isYes(heard)) {
      decisions.close(later, 'later', {}, 'they said yes to that')
      return did('they want it put off, as Chief had offered', () => finish(turn, SAID.later[tongue], { goesOn: true }))
    }
    if (crowd && isYes(heard)) {
      const { agents, message, words } = crowd
      turn.earlier = words
      if ((await delivery.tell(turn, { agents, message, words: heard, isSure: true })).ok) return did(`they said yes to all ${agents.length}: it goes to each`, () => finish(turn, ''))
    } else if (crowd && isNo(heard)) return did('they do not want it sent to all of them', () => finish(turn, SAID.okay[tongue]))
    if (offer && wantsAsked(heard)) {
      turn.earlier = offer.words
      turn.isOffered = true
      const given = offer.decision ? await delivery.decide(turn, { decision: offer.decision, words: offer.words }) : await delivery.tell(turn, { agents: [nameOf(offer.agent)], message: offer.words, words: heard })
      if (given.ok) return sentThen(turn, 'they want it asked, or told: it goes to that agent in their own words', offer.besides, did)
    } else if (offer && beginsNo(heard)) return did('they do not want it asked, or told', () => finish(turn, asked ? `${SAID.okay[tongue]} ${questionsIn(asked.spoken) || asked.spoken}` : SAID.okay[tongue], asked ? { asks: asked.id } : { goesOn: true }))
    // "No, remove the old photos": the no is to what was said back, and what comes after it is their answer.
    else if (offer && asked && AFTER_NO.test(heard)) {
      turn.whole ??= heard
      turn.code.push('their no is to what was said back, and what comes after it is the answer')
      const rest = heard.replace(AFTER_NO, '')
      Object.assign(turn, { heard: rest, stands: { ...turn.stands, offer: undefined } }, looksLike(rest, asked, undefined))
      return await byCode(turn)
    }
    const elsewhere = (): Promise<true> => did('they have answered it at another computer: nothing is sent', () => finish(turn, SAID.elsewhere[tongue]))
    // A yes is no answer to "What would you like instead?": they are asked again, with what there is to choose from.
    if (asked && turn.question && isYesOrNo(heard) && !takesYes(turn.question)) {
      turn.code.push('a yes or a no does not answer what they were asked: they are asked with the options')
      await askOptions(turn, asked)
      return true
    }
    if (asked && decisions.isAnswering(asked.id) && (isYesOrNo(heard) || isAnswer(asked, heard))) return did('their answer to that is on its way: it is not sent twice', () => finish(turn, SAID.underway[tongue]))
    if (asked) {
      const at = laterAt(heard, now(), LATER_MS, turn.stands.later !== undefined)
      if (at !== undefined && !isOption) {
        decisions.close(asked.id, 'later', { until: iso(at) }, 'they said when')
        const isTheirs = timeIn(heard, now()) !== undefined, when = whenSaid(at, now(), tongue)
        return did('they want it brought again then', () => finish(turn, isTheirs ? tongue === 'vi' ? `[cheerful] Ừ, ${when} nhé.` : `[cheerful] Okay, ${when}.` : SAID.later[tongue]))
      }
      if (asked.sent && isRetry(heard)) {
        const again = await delivery.decide(turn, { decision: asked.id, words: heard })
        if (again.ok) return did('what they answered before is tried again', () => finish(turn, ''))
        if (again.elsewhere) return elsewhere()
      }
      if (!named_?.isIt && yesOrNoIn(heard) !== undefined && !isYesOrNo(heard) && !isQuestion(heard) && namesOther(heard, asked, decisions.open(), reader.agents())) {
        return did('they name something else as well, so it may not be to what was put to them: they are asked, and nothing is sent', () => askWhether(turn, asked))
      }
      const choice = turn.question && isYesOrNo(heard) ? undefined : understood(asked, heard, turn.put, turn.before, turn.isBack) ?? endsBy(asked, heard, namesIn(heard))
      if (choice === 'neither') return did('they want none of what was put to them, and did not say what instead', () => finish(turn, SAID.neither[tongue]))
      if (choice) {
        const option = asked.options[choice.option]
        const wasBack = turn.put !== undefined && turn.put.how !== 'view' && turn.put.option === choice.option
        const knows = wasBack || isTold(asked, choice, `${asked.spoken} ${turn.before} ${heard}`)
        turn.code.push(`that is the option "${option}" of what they were just asked${turn.put?.option === choice.option ? turn.put.how === 'view' ? ': it was Chief\'s own view' : ': it was just said back to them' : ''}`)
        if (!choice.sure || !knows || shaky) {
          if (shaky) turn.code.push('a word it rests on may have been heard wrong')
          turn.code.push(choice.sure ? 'it says more than they were told, and cannot be taken back: it is said back first' : 'it could be another: it is said back first')
          await sayBack(turn, asked, choice)
          return true
        }
        // Sent before a model could have read it.
        const chosen = await delivery.choose(turn, choice.option)
        if (chosen.ok) return did('sent at once', () => finish(turn, ''))
        if (chosen.elsewhere) return elsewhere()
        turn.code.push('it is not open any more, so the model is asked')
      }
      if (endsUnasked(heard, asked, namesIn(heard))) return did('that may end the whole project, and nobody had put it to them: it is said back first, and nothing is sent', () => askEnding(turn, { agent: asked.agent, words: heard, decision: asked.id }))
      if (isTheirAnswer(turn, asked)) {
        if (shaky) return askFirst(asked.agent, heard, asked.id)
        const own = await delivery.decide(turn, { decision: asked.id, words: heard })
        if (own.ok) return did('they say in their own words what they want: that goes as it is', () => finish(turn, ''))
        if (own.elsewhere) return elsewhere()
      }
      const other = isQuestion(heard) || isOrder(heard) ? undefined : misheard(asked.options, heard)
      if (other !== undefined) {
        turn.code.push(`none of these words is an answer, and they sound like the option "${asked.options[other]}": they are asked whether they said that, and nothing is sent`)
        await sayBack(turn, asked, { option: other, sure: false }, true)
        return true
      }
      // The list is long to listen to: it is read only when they ask for it.
      const short = asked.options.map(bareOption).join()
      if (asksOptions(heard) && short.length <= 2 * BACK_LETTERS && tongueOf(short) === tongue) return did('they ask what they can choose from', () => finish(turn, optionsSaid(asked.options, tongue)))
    }
    const named = mentioned(reader.agents(), heard)
    const theirs = chosenElsewhere(turn, named)
    if (theirs) {
      if (shaky) return askFirst(theirs.d.agent, bareOption(theirs.d.options[theirs.option]), theirs.d.id)
      const own = await delivery.decide(turn, { decision: theirs.d.id, option: theirs.d.options[theirs.option], words: heard })
      if (own.ok) return did(`they named that one, and chose "${theirs.d.options[theirs.option]}"`, () => finish(turn, ''))
      if (own.elsewhere) return elsewhere()
    }
    // "The docs one, use topics": none of its options, and the answer all the same, as they said the one, or its topic. By its
    // agent's name alone it goes only where it is about that very question; else they are asked.
    const one = saidOfOne(heard, asked), reads = one && readsAsAnswer(one.words, '')
    if (one && (one.isIt ? reads !== undefined : reads === 'plain')) {
      if (!shaky && one.isIt) {
        const own = await delivery.decide(turn, { decision: one.d.id, words: heard })
        if (own.ok) return did('they named that one, and say what they want of it: it goes in their own words', () => finish(turn, ''))
        if (own.elsewhere) return elsewhere()
      }
      return askFirst(one.d.agent, one.words, one.d.id, 'they named that one, and it may be what they want of it')
    }
    // Nothing was put to them but what Chief has just named or proposed: the first of that is put, whole.
    const isOpen_ = !asked && !turn.earlier && Object.keys(turn.stands).every((key) => key === 'queue' || key === 'picks')
    const [near] = isOpen_ && isYes(heard) ? nearTo(decisions.open(), turn.before, 2) : isOpen_ && asksViewOf(heard, '') ? decisions.open() : []
    if (near) {
      turn.spoken = true
      return did('nothing is before them yet but what Chief had named: the first of that is put, in its own words', () => bring([near], SAID.settled[tongue], { answers: turn.id, from: turn.step }))
    }
    if (asked && asksWhy(heard)) {
      const ofView = turn.put?.how === 'view', why = whySaid(asked, ofView, tongue)
      if (why) return did(`they ask why: ${ofView ? 'why Chief would do that' : 'why it is theirs to decide'}, as it was written when it was opened`, () => finish(turn, why, { asks: asked.id, ...(ofView && { put: turn.put }) }))
    }
    if (asked && asksViewOf(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')} ${asked.topic ?? ''} ${nameOf(asked.agent)}`)) {
      const view = viewSaid(asked, tongue)
      if (view) return did(`they ask what Chief would do: its pick and why, written as it was opened. A "do that" now means "${asked.options[asked.pick]}"`, () => finish(turn, view, { view: true, put: { option: asked.pick, how: 'view' }, asks: asked.id }))
    }
    if (asksLimits(heard)) return did('they ask whether their accounts last: from what each computer tells of them', () => finish(turn, limitsSaid(reader.accounts(), now(), tongue), { asks: asked?.id }))
    if (asksElse(heard)) {
      const others = waits().filter(({ id }) => id !== asked?.id)
      if (others.length > 1) return did('they ask what else waits: by topic', () => finish(turn, moreWaits(others, tongue), { picks: others.map(({ id }) => id), asks: asked?.id }))
      if (!others.length) return asked ? did('they ask what else waits: only what is before them', () => finish(turn, onlyThisSaid(questionsIn(asked.spoken) || asked.spoken, tongue), { asks: asked.id })) : did('they ask what else waits: nothing', () => finish(turn, nothingSaid(behind(), tongue)))
      if (others.length === 1) { turn.spoken = true; return did('they ask what else waits: that is one, and it is brought', () => bring(openOf([others[0].id]), '', { answers: turn.id, from: turn.step })) }
    }
    // An order with a clear name goes in their own words, and no model is waited for. Where that is not sure they are asked.
    const ordered = order(heard, reader.agents())
    if (ordered?.asks) {
      const { asks, message, besides } = ordered
      return did('it reads like an order, but for whom, or whether, is not sure: they are asked, and nothing is sent', () => finish(turn, tellSaid(nameOf(asks), message, tongue), { offer: { agent: asks, words: message, ...(besides && { besides }) } }))
    }
    if (shaky && ordered?.agents?.length === 1) return askFirst(ordered.agents[0], ordered.message)
    if (ordered?.agents && ordered.agents.length > 1) {
      const crowd = { agents: ordered.agents, message: ordered.message, words: heard }
      return did(`that is for ${ordered.agents.length} agents at once: they are asked first`, () => finish(turn, crowdSaid(crowd.agents.length, crowd.message, tongue), { crowd }))
    }
    if (ordered?.agents) {
      turn.onCrowd = (all) => { turn.crowd = all }
      const given = await delivery.tell(turn, { agents: ordered.agents, message: ordered.message, words: heard })
      const { crowd } = turn
      if (crowd) return did(`that is for ${crowd.agents.length} agents at once: they are asked first, with how many`, () => finish(turn, crowdSaid(crowd.agents.length, crowd.message, tongue), { crowd }))
      if (given.ok) return sentThen(turn, 'an order with a clear name: it goes in their own words', ordered.besides, did)
      turn.isRefused = false
    }
    if (asksDecided(heard) && !content(heard.replace(/[\p{L}]*(?:decid|quyết|answer|order)\p{L}*/giu, '')).length) {
      const last = decisions.all().filter((d) => (d.how === 'said' || d.how === 'typed') && d.words && d.called).sort((a, b) => (a.called! < b.called! ? -1 : 1)).at(-1)
      if (last) return did('they ask what they decided: their last call, and what it was to', () => finish(turn, decidedSaid(inWords(last.topic ?? `${nameOf(last.agent)}'s question`, tongue), last.words!, tongue), { asks: asked?.id }))
    }
    // How everything goes, and how one project stands: from the page and what is open, where that has words for it (going.ts).
    const around = { page: notes.page(), open: decisions.open(), agentOf: (id: string) => reader.agent(id), tongue, now: now() }
    const isAll = asksPicture(heard), going = isAll ? everything({ ...around, heard, behind: behind(), before: past.filter((one) => !halfHeard.has(one.t)) }) : asked ? undefined : project({ ...around, heard })
    if (going) {
      turn.code.push(...going.code)
      return did(isAll ? 'they ask how everything goes' : `they ask how ${going.projects[0]} stands`, () => finish(turn, going.text, { asks: asked?.id }))
    }
    const loud = loudness(heard, asked, named.length > 0 || isOrder(heard))
    if (loud) return did('they speak of how loud Chief is: it is set, then said', () => turnUp(turn, loud))
    const sent = asksSent(heard, named.map((one) => one.heard))
    if (sent) return did('they ask whether their words arrived: answered from what the delivery said', () => finish(turn, arrived(sent.of === undefined ? undefined : named.find((one) => one.heard === sent.of)!.agent.id)))
    // Whether an agent has their word, or did what they ordered: from what was sent, and what it wrote since.
    const gone = past.flatMap((one) => (one.sent ?? []).map((to) => ({ agent: to.agent, at: one.t, words: one.heard, ok: to.ok, held: to.held === true && !((reader.agent(to.agent)?.personAt ?? '') > one.t) })))
    const done = asksDone(heard, reader.agents(), gone)
    if (done) return did('they ask whether it has their word, or did it: from what was sent and what it wrote since', async () => finish(turn, sinceSaid(await Promise.all(done.map(async (id) => {
      const last = gone.findLast((one) => one.agent === id), wrote = last && (await reader.read(id, { limit: 14 })).findLast((one) => one.from === 'agent' && one.at > last.at)?.text
      return { who: nameOf(id), state: reader.agent(id)?.state ?? 'gone', ...(last && { sent: { ok: last.ok, held: last.held } }), ...(wrote && { wrote }) }
    })), tongue)))
    // "Good", to news: they heard it. What they want done now they say.
    if (turn.stands.tells && (isYes(heard) || isGlad(heard))) return did('they have heard the news, and want nothing: nothing is said', () => finish(turn, ''))
    const short = shortOf(heard)
    if (short === 'next') { turn.spoken = true; return did('they ask for the next one', () => next(turn)) }
    if (short === 'later' && asked) {
      decisions.close(asked.id, 'later', {}, 'they said so')
      return did('what they were just asked is put off', () => finish(turn, SAID.later[tongue], { goesOn: true }))
    }
    // In a new talk too: only what it asked is over with the one before.
    const said_ = before?.text ?? past.at(-1)?.said
    if (asksAgain(heard) && said_) {
      turn.spoken = true
      return did('they want it said again', () => speak({ ...before, text: said_, answers: turn.id, from: [turn.step] }))
    }
    if (short === 'nothing') {
      turn.spoken = true
      return did('they want nothing: nothing is said', () => devices.end(true))
    }
    if (turn.forRoom && !turn.isFresh) {
      turn.spoken = true
      return did(`for somebody else in the room (${turn.forRoom}): nothing is said, and they are not listened to for longer`, () => devices.end())
    }
    return false
  }

  /** As loud as they want it. What they were asked stays before them, and what they could not hear is said again. */
  const turnUp = async (turn: Answering, wanted: Loudness): Promise<void> => {
    const last = recent()
    const { said, clear, level } = await setLoudness(devices, wanted, tongue)
    if (turn.spoken || turn.signal.aborted) return
    turn.spoken = true
    const again = wanted === 'unheard' && level !== undefined && last ? last.text : undefined
    const text = sayable(again === undefined ? said : clear ? again : `${said} ${again}`)
    keep({ ...exchange(turn, text), ms: now() - turn.since }, false)
    await speak({ text, answers: turn.id, keeps: last, from: [turn.step], decision: turn.asked?.id, code: [level === undefined ? 'the Pro did not say how loud it is' : `the volume is ${level} of 10`] })
  }

  /** What the model answers, held to what was done. */
  const byModel = async (turn: Answering): Promise<void> => {
    const { asked, heard, signal, code } = turn
    const from = turn.step
    // Said as soon as it is known, when that was all they said: what the model would add is only that it was sent.
    turn.onSent = (words) => {
      // "…, and is the price page live": what they said beside it, when that is a question, or an order for another.
      const at = heard.indexOf(words), after = heard.slice(at + words.length), other = (after.length >= at ? after : heard.slice(0, at)).replace(/^[\s,.;–-]*(?:and|then|also|và|rồi|còn)?\s+/iu, '').replace(/[\s,.;–-]+(?:and|then|và|rồi)?$/iu, '')
      code.push('what became of it is said at once')
      if (isQuestion(other) || isForChief(other)) turn.left = other
      // What the model would add is only that it was sent.
      else if (!turn.left && !ordersIt(other, mentioned(reader.agents(), other).map((one) => one.heard))) return void finish(turn, '', { heardBySession: true })
      const became = outcome(turn)
      turn.told = turn.sent.length
      begin(turn, became)
    }
    // Words nobody can follow are not sent, and what they may have been is asked at once: the model is not waited for.
    turn.onUnclear = (d, option) => {
      if (turn.spoken) return
      code.push(option === undefined ? 'nobody can follow these words, so they are not sent' : `nobody can follow these words, so they are not sent: they may have been "${d.options[option]}"`)
      if (option !== undefined && tongueOf(d.options[option]) === tongue && bareOption(d.options[option]).length <= BACK_LETTERS) return void finish(turn, heardSaid(d.options[option]), { put: { option, how: 'back' }, heardBySession: true })
      const both = option === undefined && d.options.every((one) => tongueOf(one) === tongue) ? d.options.length === 2 ? bothSaid(d.options, tongue) : d.options.map(bareOption).join().length <= 2 * BACK_LETTERS ? optionsSaid(d.options, tongue) : undefined : undefined
      if (both) return void finish(turn, both, { asks: d.id, isBack: true, heardBySession: true })
      // In their language only the model can ask it: their yes is to the option all the same.
      turn.unclear = option
    }
    turn.onOther = (d) => {
      if (turn.spoken) return
      code.push('they name something else as well, so it may not be to what was put to them: they are asked, and nothing is sent')
      void askWhether(turn, d)
    }
    turn.onEnding = (order) => {
      if (turn.spoken) return
      code.push('that ends a whole project, and nobody had put it to them: it is said back first, and nothing is sent')
      void askEnding(turn, order, true)
    }
    turn.onShaky = ({ agents, message, words }) => {
      if (turn.spoken) return
      code.push('one of these words may have been heard wrong: they are asked first, and nothing is sent')
      void finish(turn, agents.length === 1 ? tellSaid(nameOf(agents[0]), message, tongue) : crowdSaid(agents.length, message, tongue), { ...(agents.length === 1 ? { offer: { agent: agents[0], words: message } } : { crowd: { agents, message, words } }), heardBySession: true })
    }
    turn.onWhich = (agents) => {
      if (turn.spoken) return
      code.push(agents.length > 1 ? `they named nobody, and it could be ${agents.map(nameOf).join(' or ')}: they are asked which, and nothing is sent` : 'they named nobody, and nobody was just spoken of: they are asked which, and nothing is sent')
      void finish(turn, whichSaid(agents.map(nameOf), tongue), { heardBySession: true })
    }
    turn.onCrowd = (order) => {
      if (turn.spoken) return
      code.push(`that is for ${order.agents.length} agents at once: they are asked first, with how many`)
      void finish(turn, crowdSaid(order.agents.length, order.message, tongue), { crowd: order, heardBySession: true })
    }
    // They answered what they were asked, or gave an order. With no tool called for it, nothing was done.
    const { acting, maybe } = turn
    // With a decision before them, whatever is no question may be taken for an answer: "Okay, opening it now" is a claim then.
    const strict = acting || maybe || (asked !== undefined && !isQuestion(heard))
    // What an agent will do is only so once it was sent something. "Docs will add the overview" was said to "the docs one, use
    // topics", and nothing went. To who asks what comes next it may be news.
    const isStated = !isQuestion(heard) && !isForChief(heard) && !asksStatus(heard) && !asksPicture(heard) && !wantsMore(heard) && !asksBackground(heard)
    const sentBefore = isQuestion(heard) && past.some((one) => took(one).length && turn.since - Date.parse(one.t) < LATELY_MS)
    const did = (): boolean => turn.sent.length > 0 || turn.did === true
    const background = asked && asksBackground(heard) ? await backgroundOf(asked) : undefined
    const talked = (): Talked => ({ asked: onTable(), past, unheard, tongue, behind: behind(), background })
    const told = brief.compose(turn, talked())
    unheard = []
    const isPicture = asksPicture(heard), isOwners = !acting && !background && !told.view && (isPicture || asksStatus(heard))
    const itsView: Put | undefined = told.view && asked ? { option: asked.pick, how: 'view' } : undefined
    /** [one] may be said before the rest is there: it passes all that the whole would have to. A question is said last. */
    const mayBegin = (one: string): boolean => !one.endsWith('?') && !saysUnseen(one) && one.length <= MOST_LETTERS && (tongue === 'en' ? !wrongTongue(one, 'en') : tongueOf(one) === 'vi') && !(isOwners && notPlain(one, heard))
      && !(background && [asked!.spoken, turn.before].some((said) => said !== '' && saysAgain(one, said, alike, SAME_AGAIN)))
    /** The first sentence that may be said, as soon as it stands there whole: the rest can take seconds more. */
    const early = (soFar: string, besideTool: boolean): void => {
      // Beside a tool, or with a decision before them, it may say what its tool then refuses: those are heard whole first.
      if (turn.spoken || turn.words || besideTool || ((asked || acting || maybe || turn.isRefused) && !did()) || (turn.sent.length > 0 && !turn.left)) return
      const first = wholeSoFar(soFar).map((one) => withoutClaims(feelings.words(one), { acting: strict || turn.sent.length > 0, ordered: isStated && !turn.sent.length, sentBefore }).text).find((one) => /\p{L}/u.test(one))
      if (!first || !mayBegin(first)) return
      turn.words = first
      begin(turn, first, itsView && { put: itsView })
    }
    const ask = async (words: string): Promise<{ text: string; claimed: boolean; isMarked: boolean }> => {
      try {
        const reply = await session.ask(words, { timeoutMs: DELIVERY_MS, signal: AbortSignal.any([signal, turn.over.signal]), onText: (soFar, besideTool) => { turn.isWriting ||= soFar.trim() !== ''; early(soFar, besideTool) }, onWords: trace.words?.(turn.step) })
        const heardOf = reply.run ? hearRun(turn, reply.run).said : aloud(reply.text).said
        const said = withoutClaims(sayable(feelings.words(heardOf ?? ''), 1_000), { acting: strict || turn.sent.length > 0, ordered: isStated && !turn.sent.length, sentBefore })
        for (const claim of said.out) code.push(`took out "${claim}": ${turn.sent.length ? 'what became of it is said by code' : 'nothing was sent or done'}`)
        return { claimed: said.claimed, text: /^[\s.–—-]*$/.test(said.text) ? '' : said.text, isMarked: heardOf !== undefined }
      } catch (error) {
        if (error instanceof SessionFailed) hearRun(turn, error.run)
        if (turn.over.signal.aborted && !signal.aborted && error instanceof SessionFailed && error.kind === 'cancelled') throw new SessionFailed('timeout', error.given, error.run)
        throw error
      } finally { turn.isWriting = false }
    }
    if (background) code.push('they do not know what it is about: the model was given what the agent was asked, and what it wrote')
    turn.step = trace({ kind: 'talk', title: turn.isGuess ? `They paused: ${heard}` : `Answering: ${heard}`, ...(from && { from: [from] }), prompt: 'talk', in: told.text, ...(asked && { decision: asked.id }), ...(turn.isGuess && { early: 'begun' as const }) })
    if (told.view) code.push('they ask what Chief would do, so the model was told its own pick')
    if (acting) code.push('they gave an answer or an order: only a tool can carry it out')
    else if (maybe) code.push('that looks like an order: what sounds as if it was done is not said, unless a tool did it')
    // How many wait for them comes first, and from what is there: the model spoke of other things with five waiting.
    if (isPicture && !acting) {
      code.push('they ask for the whole picture: how many decisions wait is said first, counted by code')
      begin(turn, countSaid(waits().map(({ topic }) => inWords(topic, tongue)), behind(), tongue))
    }

    let reply: Awaited<ReturnType<typeof ask>>
    try {
      reply = await ask(told.text)
    } catch (error) {
      // It died in the middle: a new one is told everything and asked again, but nothing is sent twice (Turn.done).
      if (!(error instanceof SessionFailed) || error.kind !== 'crashed' || signal.aborted) throw error
      code.push('Claude Code ended in the middle: a new one was told everything, and asked again')
      reply = await ask(brief.compose(turn, { ...talked(), unheard: past.slice(-EXCHANGES) }).text)
    }
    if (!reply.isMarked && !turn.spoken && !did() && !acting) {
      log('talk: the model marked nothing to be heard')
      code.push('it marked nothing to be heard, so nothing of it is: it is asked once more')
      reply = await ask(`They heard nothing: only what is written as <say>[feeling] …</say> is spoken. Write your answer again ${inSay(tongue)}`)
    }
    if (turn.left && did() && !turn.spoken && !turn.words && !reply.text) {
      code.push('it did what they ordered, and said nothing to what they asked with it: it is asked for that')
      reply = await ask(`They also said: "${turn.left}" Answer that now, from what you know, in one short sentence. Answer ${inSay(tongue)}`)
    }
    if (background && !turn.spoken && !turn.words && tellsNothingNew(reply.text, `${asked!.spoken} ${turn.before}`, alike, SAME_AGAIN)) {
      code.push('it said again what they had not understood, and is asked for what is behind it')
      reply = await ask(`That is what they have just heard, and it told them nothing. Say who asks: ${background.who}, and what it works on for them. Say why it needs them now. Then the question, in words a friend would use. Answer ${inSay(tongue)}`)
    }
    // "The desk agent" is one agent when no other fits as well: asking whether they mean it is asking twice.
    const whom = isOrder(heard) || maybe || turn.earlier ? named(reader.agents(), heard) : undefined
    const only = whom?.one.length === 1 && !whom.either.length ? whom.one[0].agent : undefined
    const back = questionsIn(reply.text)
    if (!did() && only && !turn.spoken && back && mentioned(reader.agents(), back).some((one) => one.agent.id === only.id)) {
      code.push(`it asked whether they mean ${nameOf(only.id)}, and no other agent fits: it is told so`)
      reply = await ask(`They mean ${nameOf(only.id)}: no other agent fits what they said. Call tell with it now.`)
    }
    if (!did() && turn.isRefused && !turn.spoken) {
      // It was told no, and may say all the same that it was done: only what it asks is said, else code's own words.
      reply.text = questionsIn(reply.text)
      if (!reply.text) {
        code.push('what it wanted to send was refused, and it asked nothing: code answers')
        return await inOwnWords(turn)
      }
    } else if (!did() && (reply.claimed || acting || maybe) && !turn.spoken) {
      // Their own words for the open question are sent, though the model made nothing of them.
      if (asked && !turn.question && !isOrder(heard) && !turn.isRefused && readsAsAnswer(heard, '') === 'plain' && !loudness(heard, asked) && (await delivery.decide(turn, { decision: asked.id, words: heard })).ok) {
        code.push('the model did nothing with their answer: it goes in their own words')
        return await finish(turn, '', { heardBySession: true })
      }
      // Nothing but a question is said to an answer or an order that nothing was done with.
      if (acting || maybe) reply.text = questionsIn(reply.text)
      // They spoke of one that waits, and nothing went: no sentence that states anything is said. They are asked whether it goes.
      const one = maybe && !reply.text ? saidOfOne(heard, asked) : undefined
      if (one) {
        code.push('it called no tool, so nothing went: they are asked whether that is for the agent')
        return await finish(turn, tellSaid(nameOf(one.d.agent), one.words, tongue), { offer: { agent: one.d.agent, words: one.words, decision: one.d.id }, heardBySession: true })
      }
      if (!reply.text) {
        log('talk: the model did nothing with an answer or an order, or said it had done what it had not')
        code.push('it called no tool, so nothing was done, and it is asked once more')
        reply = await ask('You sent nothing: you called no tool. If they decided or gave an order, call decide or tell now. If you cannot tell what they want, ask them one short question. If it was neither, answer it, and say nothing of sending or doing. Whatever they are to hear is written as <say>…</say>.')
        if (!did()) {
          // It was asked twice, and says that it is no order: only what sounds as if it was done is left out then.
          if (acting) reply.text = questionsIn(reply.text)
          if (!reply.text) code.push('still nothing was done, so they are told that')
          reply.text ||= SAID.unsent[tongue]
        }
      }
    }
    // "Sent to Pumps! Pumps has it and will wait until tomorrow." After the first of that they know.
    if (turn.sent.length && !turn.left && !turn.spoken) reply.text = questionsIn(reply.text)
    // What was not begun is asked for again when it cannot be said as it is. What was is over, but for what comes after it.
    const why = turn.spoken || turn.words || !reply.text ? undefined : isOwners ? notPlain(reply.text, heard) : undefined
    if (why || (!turn.spoken && !turn.words && few(reply.text, FEW).length > MOST_LETTERS)) {
      code.push(`${why ?? 'That is too long to listen to.'} It is asked for once more, shorter`)
      const shorter = await ask(`${why ?? 'That is too long to listen to.'} Say it again in one short sentence, two at most, 20 words in all${isOwners ? `: what they can use or see now, then what comes next or is stuck. ${EVERYDAY}` : ', the answer first. A question you asked them stays, at the end.'} Answer ${inSay(tongue)}`)
      if (shorter.text) reply = shorter
    }
    if (reply.text && !turn.spoken && !turn.words && wrongTongue(reply.text, tongue)) {
      log('talk: the answer was in the other language')
      code.push(`it answered in the other language, and is asked for it in ${tongue === 'vi' ? 'Vietnamese' : 'English'}`)
      reply = await ask(tongue === 'vi' ? 'Nói lại đúng câu đó bằng tiếng Việt: <say>…</say>' : 'Say exactly that again, in English: <say>…</say>')
    }
    if (isOwners && notPlain(reply.text, heard)) {
      code.push('some of it is in the words of those who build it: that is left out')
      reply.text = plainest(reply.text, heard, turn.words)
    }
    if (turn.words) reply.text = inTongue(reply.text, tongue)
    // Its own view is what a "do that" is to: no question comes after it that a "yes" could be to instead.
    const put: Put | undefined = itsView && !turn.sent.length ? { option: viewOf(asked!.options, asked!.pick, reply.text), how: 'view' } : undefined
    if (put) {
      reply.text = reply.text.replace(questionsIn(reply.text), '').trim() || reply.text
      code.push(`its view is "${asked!.options[put.option]}": a "do that" now means this`)
    }
    // The model never puts a decision in its own words: one that its answer comes near is put whole, by code, and is before them
    // from then on. "Can you add it tonight?" had told them nothing of what for. A question of theirs is answered, and never met
    // with one they did not bring up: "How many days are in May" got "Add the key tonight, or leave it?".
    if (!asked && !did() && !background && !turn.spoken && !turn.stands.opens && reply.text && !offersToAsk(questionsIn(reply.text))) {
      const open = decisions.open(), asks = questionsIn(reply.text), [d] = asks && nearTo(open, asks, 2).length ? nearTo(open, asks, 2) : nearTo(open, `${turn.words} ${reply.text}`, 3)
      const isTheirs = d !== undefined && (!(isQuestion(heard) || isForChief(heard)) || shares(heard, `${d.topic ?? ''} ${d.question} ${nameOf(d.agent)}`))
      const without = (of: Decision): string => sentences(reply.text).filter((one) => !one.endsWith('?') && !nearTo([of], one, 2).length).join(' ')
      if (d && isTheirs && await still(d.id, STILL_MS)) {
        code.push(`its answer came near "${d.topic ?? d.question}", which nobody had put to them: that is put in its own words, by code`)
        queue = [d.id, ...queue.filter((id) => id !== d.id)]
        return await finish(turn, few(without(d), FEW, turn.words), { heardBySession: true, goesOn: true })
      }
      if (d && !isTheirs) {
        code.push(`it met their question with "${d.topic ?? d.question}", which they had not brought up: that is left out`)
        reply.text = without(d)
        if (!reply.text && !turn.words) {
          reply = await ask(`Answer only what they asked: "${heard}" Nothing of what waits for them. Answer ${inSay(tongue)}`)
          reply.text = sentences(reply.text).filter((one) => !nearTo(open, one, 2).length).join(' ')
        }
      }
    }
    const whole = reply.text
    reply.text = few(whole, wantsMore(heard) ? MORE : background ? { sentences: 3, letters: 170 } : FEW, turn.words)
    if (reply.text.length + turn.words.length < whole.length - 1) code.push('shortened to what they listen to')
    if (turn.spoken && reply.text) code.push('what it wrote after that is not said')
    // It meant nothing to be heard, and there was nothing to do: they spoke to somebody else. That gets no answer, and what is
    // left of the time to speak goes on.
    if (!whole && reply.isMarked && (!turn.clip || turn.clip.text === turn.held) && !turn.spoken && !did() && !acting && !turn.isRefused) {
      turn.spoken = true
      if (turn.clip) {
        code.push('the model means that this was not for Chief: the clip ends, and the talk with it')
        return void await speak({ text: '', ends: true, keeps: before, from: [turn.step] }, turn.clip)
      }
      code.push('the model means that this was not for Chief: nothing is said, and they are not listened to for longer')
      return await devices.end()
    }
    // It read something, or wrote its thinking alone: code knows more than that.
    if (!acting && !asked && !turn.words && !turn.clip && !turn.spoken && ((saysUnseen(whole) && turn.hasFound) || (!whole && !reply.isMarked))) {
      const own = await known(turn)
      if (own) return await finish(turn, own, { heardBySession: true })
      if (!whole && !turn.isAgain) return await onceMore(turn)
      if (!whole) reply.text = unseen(heard).text
    }
    if (!acting && saysUnseen(whole)) reply.text = turn.words ? unseen(heard, '').text.trim() : unseen(heard, reply.text).text
    await finish(turn, reply.text || (turn.clip || turn.sent.length ? '' : turn.did ? SAID.okay[tongue] : SAID.sorry[tongue]), { heardBySession: true, put: !reply.text && !turn.words ? undefined : turn.unclear !== undefined && reply.text.endsWith('?') ? { option: turn.unclear, how: 'back' } : put, view: told.view, ...(background && { asks: asked!.id }) })
  }

  /** `acting`: these words answer what they were asked, or are an order. `maybe`: they begin as one does, and name an agent or
   *  what waits. */
  const looksLike = (heard: string, asked: Decision | undefined, earlier: string | undefined): Pick<Answering, 'acting' | 'maybe' | 'isOurs' | 'forRoom'> => {
    const does = doesWhat(heard, asked, earlier)
    // "Got a minute?" is no question that the weather could be the answer to.
    const whom = forWhom(heard, { agents: reader.agents(), waits: waits(), asked, before: before?.opens ? undefined : before?.text, isNear: brief.near(heard) !== undefined })
    // A question that nothing marks as the room's is for the one who has just answered: with a model that hung, "Did the bank call
    // back?" got twenty-four seconds of silence.
    const isOurs = whom.to !== 'room' && (whom.to === 'chief' || (isQuestion(heard) && !asksAPerson(heard)) || does.acting || does.maybe || isForChief(heard) || /(?:^| )chief(?= |$)/.test(plain(heard)) || asksPicture(heard) || asksStatus(heard) || asksView(heard) || wantsMore(heard) || asksBackground(heard) || asksDecided(heard) || shortOf(heard) !== undefined
      || mentioned(reader.agents(), heard).length > 0 || wantsTopic(waits(), heard) !== undefined || brief.near(heard) !== undefined || (asked !== undefined && shares(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')} ${asked.facts.join(' ')}`)))
    // A question is the model's to tell: "Will it rain?" is asked of Chief as well, and it says that it does not know.
    return { ...does, isOurs, ...(whom.to === 'room' && !does.acting && !does.maybe && !(isQuestion(heard) && !asksAPerson(heard)) && { forRoom: whom.why }) }
  }
  const doesWhat = (heard: string, asked: Decision | undefined, earlier: string | undefined): Pick<Answering, 'acting' | 'maybe'> => {
    const acting = (asked !== undefined && isAnswer(asked, heard) && !doubts(heard)) || isOrder(heard) || earlier !== undefined
    if (acting || isQuestion(heard) || isForChief(heard)) return { acting, maybe: false }
    const names = mentioned(reader.agents(), heard).map((one) => one.heard)
    return { acting, maybe: ((names.length > 0 || wantsTopic(waits(), heard) !== undefined) && ordersIt(heard, names)) || saidOfOne(heard, asked) !== undefined }
  }
  /** Their order that Chief asked back about, when these words answer that. */
  const unfinished = (): string | undefined => {
    const said: string[] = []
    let from = now()
    for (const one of past.toReversed()) {
      const at = Date.parse(one.t)
      if (!one.heard || one.sent?.length || !one.said.includes('?') || from - at > ORDER_MS) return undefined
      said.unshift(one.heard)
      if (isOrder(one.heard)) return said.join(' … ')
      from = at
    }
    return undefined
  }

  /** The agents that "it" or "them" can mean: those Chief just spoke of, else the one whose question is before them, else whom
   *  their own last words were for or about. */
  const spokenOf = (last: Before | undefined, asked: Decision | undefined): string[] => {
    const said = last ? namedIn(reader.agents(), last.text).map((agent) => agent.id) : []
    if (said.length) return said
    if (asked) return [asked.agent]
    const before = last && past.at(-1)
    return before ? [...new Set([...took(before), ...named(reader.agents(), before.heard).one.map((one) => one.agent.id)])] : []
  }

  /** What is behind a decision: what its agent was asked last before it, and its own message that needs them. */
  const backgroundOf = async (d: Decision): Promise<NonNullable<Talked['background']>> => {
    const near = await reader.read(d.agent, { before: d.message + 1, limit: 60 })
    const order = near.findLast((one) => one.from === 'person') ?? near.findLast((one) => one.from === 'other')
    const wrote = near.find((one) => one.n === d.message)
    return { who: nameOf(d.agent), ...(order && { order: oneLine(order.text, 400) }), ...(wrote && { wrote: oneLine(wrote.text, 700) }) }
  }

  /** The model looked something up for [turn], or wrote something. */
  const wasAtIt = (turn: Answering): boolean => (turn.looks?.length ?? 0) > 0 || turn.runs.some((run) => (run.tools?.length ?? 0) > 0 || run.out.trim() !== '')
  /** The model failed, or wrote nothing to be heard: they hear that it takes a moment, and it is asked once more. */
  const onceMore = async (turn: Answering): Promise<void> => {
    turn.code.push('no answer came of that, and code knows none: it is asked once more')
    Object.assign(turn, { isAgain: true, looks: [] })
    hold(turn, true)
    await byModel(turn)
  }

  /** The model gave no answer to [turn]: what code can say, or it is asked once more. */
  const failed = async (turn: Answering, error: unknown): Promise<void> => {
    if (!(error instanceof SessionFailed)) throw error
    // Cut off before it was read: what it would have told the session is told again.
    if (!error.given) brief.fresh()
    if (error.kind === 'cancelled' || error.kind === 'closed') return void turn.code.push('they went on, so this is not answered any more')
    // Said by code meanwhile, or told of once it is there.
    if (turn.spoken) return
    const isActing = turn.acting || turn.maybe, isMissing = error.kind === 'missing'
    const own = turn.sent.length || turn.words || isActing || isMissing ? undefined : await known(turn)
    trace({ kind: 'fault', title: { timeout: 'The model did not answer in time', model: 'The model answered with an error', crashed: 'Claude Code ended in the middle, twice', missing: 'Claude Code is not on this computer' }[error.kind], from: [turn.step], code: turn.sent.length ? ['what was sent is told, and nothing else'] : [] })
    if (!own && !turn.sent.length && !turn.words && !isMissing && error.kind !== 'timeout' && !turn.isAgain) {
      return await onceMore(turn).catch((again: unknown) => failed(turn, again))
    }
    // Words that may be for somebody else, and nobody has said that they are for Chief: nothing is said to them.
    if (!turn.isOurs && !own && !turn.sent.length && !turn.words && !isMissing && !wasAtIt(turn) && (error.kind === 'timeout' || !isQuestion(turn.heard))) {
      turn.spoken = true
      turn.code.push('no answer came, and they may not have spoken to Chief: nothing is said')
      return await devices.end()
    }
    // It looked all that time and found nothing: that is the answer. An order that was not carried out is told as that.
    const said = turn.sent.length || turn.words ? '' : own ?? (isMissing ? SAID.missing : isActing ? SAID.unsent : error.kind === 'timeout' && wasAtIt(turn) ? SAID.which : SAID.down)[tongue]
    // What was sent is told, whatever became of the rest. Where the answer had begun, it ends there.
    await finish(turn, said)
  }

  /**
   * They paused, and this may be all they say. What only the model can answer is asked at once, and the answer is made; the
   * devices say it once they are done. Nothing is sent, decided or kept on it: "yes" may go on "but not Europe". All that a turn
   * changes is put back when they do go on.
   */
  let guess: { id: string; turn: Answering; then: Array<() => void>; putBack: () => void } | undefined
  /** Only the model can answer it, and it asks something of what Chief follows. */
  const mayGuess = (heard: string): boolean => {
    const asked = onTable(), names = reader.agents(), named_ = mentioned(names, heard)
    if (current || stopsShort(heard) || isHum(heard) || isNoise(heard) || !(isQuestion(heard) || isForChief(heard) || asksStatus(heard) || asksPicture(heard) || wantsMore(heard) || asksBackground(heard))) return false
    const { acting, maybe, isOurs } = looksLike(heard, asked, isQuestion(heard) ? undefined : unfinished())
    if (acting || maybe || !isOurs || shortOf(heard) || saysBye(heard) || saysThanks(heard) || asksDecided(heard) || asksElse(heard) || asksLimits(heard) || order(heard, names) || asksDone(heard, names, [])) return false
    if (asksSent(heard, named_.map((one) => one.heard)) || loudness(heard, asked, named_.length > 0) || pick(heard, waits(), { asked, queue }, now())) return false
    return !asked || !(asksWhy(heard) || asksOptions(heard) || asksView(heard))
  }
  const guessAt = (id: string, heard: string): void => {
    if (!mayGuess(heard)) return
    const was = { before, table, queue: [...queue], unheard: [...unheard], finished, way, moments, tongue }
    const { turn, done } = open(id, heard, undefined, undefined, true)
    guess = { id, turn, then: [], putBack: () => { ({ before, table, queue, unheard, finished, way, moments, tongue } = was) } }
    go(done)
  }
  /** It was all they said: what was begun stands. */
  const stand = (heard: string, ms?: number, unsure?: string[]): void => {
    const { turn, then } = guess!
    guess = short = undefined
    // What the end of the note doubts is doubted, whatever its pause said.
    Object.assign(turn, { isGuess: undefined, heard, ...(unsure?.length && { unsure }) })
    talkBegins('person', 'they spoke')
    if (talking) talking.isFresh = false
    stayOn()
    spoke()?.()
    const from = heardStep({ title: `They said: ${heard}`, in: heard, ...(turn.asked && { decision: turn.asked.id }), code: ['thought about since they paused, and it was all they said'] }, ms)
    trace({ id: turn.step, from: [from], early: 'stood' })
    for (const doing of then) doing()
  }
  /** They went on: it was never said. */
  const drop = (): void => {
    if (!guess) return
    const { turn, putBack } = guess
    guess = undefined
    turn.abort.abort()
    if (current === turn) current = undefined
    putBack()
    trace({ id: turn.step, early: 'dropped' })
  }

  const answer = (id: string, heard: string, ms?: number, unsure?: string[]): Promise<void> => open(id, heard, ms, unsure).done
  /** Begins to answer [heard]. */
  const open = (id: string, heard: string, ms?: number, unsure?: string[], isGuess = false): { turn: Answering; done: Promise<void> } => {
    const abort = new AbortController()
    const last = recent(), asked = onTable()
    // A new order, or a question, leaves the one before it.
    const earlier = isOrder(heard) || isQuestion(heard) ? undefined : unfinished()
    tongue = tongueOf(heard, tongue)
    const own = last?.text.endsWith('?') && last.asks !== asked?.id ? questionsIn(last.text) : undefined
    // A Chief that started in the middle of a talk goes on with it.
    if (!isGuess) {
      talkBegins('person', 'they spoke')
      stayOn()
    }
    const isFresh = talking?.isFresh === true, looks = looksLike(heard, asked, earlier)
    if (talking && !isGuess) talking.isFresh = false
    const turn: Answering = {
      id, heard, ...(unsure?.length && { unsure }), since: now(), from: now() - (ms ?? 0), over: new AbortController(), ...looks, isOurs: looks.isOurs || isFresh, ...(isFresh && { isFresh }), before: last?.text ?? '', ...(own && { question: own }), ...(asked && last?.isBack && { isBack: true }), stands: last ? standsOf(last) : {}, ...(own && past.at(-1)?.heard && { wish: past.at(-1)!.heard }), about: spokenOf(last, asked), ...(earlier && { earlier }), ...(asked && { asked, table: asked.id, tableAt: table!.at }), ...(asked && last?.put && { put: last.put }),
      signal: abort.signal, abort, sent: [], done: new Map(), spoken: false, words: '', told: 0, code: [], runs: [], release: [isGuess ? undefined : spoke()].filter((one) => one !== undefined), ...(isGuess && { isGuess: drop }),
      step: isGuess ? listening?.step ?? '' : heardStep({ title: `They said: ${heard}`, in: heard, ...(last?.step && { from: [last.step] }), ...(asked && { decision: asked.id }) }, ms),
    }
    current = turn
    return { turn, done: run(turn) }
  }
  const run = async (turn: Answering): Promise<void> => {
    const { step: first, heard } = turn
    watch(turn)
    try {
      if (turn.isGuess || !await byCode(turn)) await byModel(turn)
    } catch (error) {
      await failed(turn, error)
    } finally {
      if (turn.step !== first) {
        const text = aloud(turn.runs.at(-1)?.out ?? '').said || 'nothing that is to be heard'
        trace({ id: turn.step, title: turn.signal.aborted ? `Cut off while answering: ${heard}` : `Answered: ${text}`, ms: now() - turn.since, runs: turn.runs, ...(turn.code.length && { code: turn.code }) })
      }
      // They heard the first of it: the next turn knows.
      if (turn.isGuess) { /* They never did. */ }
      else if (!turn.spoken && turn.clip) keep(exchange(turn, turn.clip.text), true)
      else if (!turn.spoken && turn.done.size) {
        // Cut off while it was on its way: the next turn knows what became of it.
        void Promise.allSettled(turn.done.values()).then(() => { if (!turn.spoken && turn.sent.length) keep(exchange(turn, feelings.words(outcome(turn))), false) })
      }
      if (current === turn) current = undefined
      for (const release of turn.release) release()
    }
  }

  /** One they touched on the list: that one, though they had put it off. */
  const touched = async (id: string): Promise<void> => {
    const d = decisions.get(id)
    talkBegins('person', 'they tapped one on the list')
    const from = trace({ kind: 'touch', title: d ? `Tapped on the list: ${d.topic ?? d.question}` : 'Tapped one on the list that is not there any more', ...(d && { decision: d.id }) })
    await bring(d && isOpen(d) ? [d] : [], SAID.settled[tongue], { from })
  }
  /** They tapped, and said nothing: what waits first is brought. */
  const lead = async (): Promise<void> => {
    if (!decisions.open().length) return
    await bring(decisions.open(), '', { from: trace({ kind: 'touch', title: 'They began, and said nothing: the first that waits is brought' }) })
  }

  const cut = (): void => {
    second?.drop()
    drop()
    current?.abort.abort()
    current = undefined
  }
  const go = (doing: Promise<unknown>): void => {
    void doing.catch(async (error) => {
      log(`talk: a turn failed: ${errorKind(error)}`)
      trace({ kind: 'fault', title: 'Something of Chief\'s own broke in this turn', code: [errorKind(error), 'nothing is said, and the light stops thinking'] })
      await devices.end(true).catch(() => { /* no Pro */ })
    })
  }
  const heardNothing = (): void => {
    if (listening) trace({ id: listening.step, title: 'Heard nothing', ms: Date.now() - listening.at })
    listening = undefined
  }
  /** Their words, in the step that listened to them where there is one. */
  const heardStep = (step: { title: string; in: string; from?: string[]; decision?: string; code?: string[] }, ms?: number): string => {
    const heard = listening
    listening = undefined
    if (!heard) return trace({ kind: 'heard', ...step, ...(ms !== undefined && { ms, spent: [{ what: 'Their words made out', ms }] }) })
    const all = Date.now() - heard.at, made = Math.min(ms ?? 0, all)
    return trace({ id: heard.step, ...step, ms: all, spent: [{ what: 'They spoke', ms: all - made }, { what: 'Their words made out', ms: made }] })
  }
  const unfollow = reader.followPresence(({ there, wentAt }) => {
    if (!there) return
    if (!wentAt) return opening.poke()
    void newSince(reader, decisions.all(), wentAt).then((since) => {
      // What went through Chief is told with what came of it.
      const told = reports.rows()
      finished = since.finished.filter(({ agent }) => !told.some((one) => one.agent === agent.id))
      opening.back(finished.length)
    }).catch((error) => log(`talk: what is new since they went was not read: ${errorKind(error)}`))
  })
  return {
    line(line) {
      if (closed) return
      if ('said' in line || 'speaks' in line) {
        if ('said' in line) {
          second?.played(line.said.id, line.said.ok)
          const last = past.at(-1)
          if (!line.said.ok && last) halfHeard.add(last.t)
        }
        voice.line(line)
      }
      else if ('pro' in line) {
        if (!line.pro || line.quiet) second?.drop()
        if (line.pro !== pro?.pro) trace({ kind: 'touch', title: line.pro ? 'A Pro is there' : 'No Pro is there', ...(line.quiet && { code: ['it is set quiet'] }) })
        else if (line.quiet !== pro.quiet) trace({ kind: 'touch', title: line.quiet ? 'Set the Pro quiet' : 'Took quiet off' })
        pro = { pro: line.pro, quiet: line.quiet }
        opening.poke()
      } else if ('locked' in line) {
        isLocked = line.locked
        opening.poke()
      } else if ('over' in line) {
        // What is on its way to an agent goes on.
        cut()
        if (line.over === 'elsewhere') talkEnds('lost', ['they took it over at another Pro, where it goes on'])
        else talkEnds(({ silence: 'silence', tap: 'touch', end: 'goodbye', lost: 'lost' } as const)[line.over])
      } else if ('sent' in line) {
        go(landed(line.sent))
      } else if ('nothing' in line) {
        go(lead())
      } else if ('perhaps' in line) {
        const heard = redact(line.perhaps.text.trim())
        drop()
        if (heard) guessAt(line.perhaps.id, heard)
      } else if ('heard' in line) {
        const heard = redact(line.heard.text.trim())
        if (guess && guess.id === line.heard.id && heard) return stand(heard, line.heard.ms, line.heard.unsure)
        drop()
        // Nothing made out of it: the devices have told the Pro so. A microphone that closed on silence is no new talk.
        if (!heard) { heardNothing(); return void spoke()?.() }
        // A hum is an answer after a question, and after anything else it says that they heard.
        const last = recent()
        const isAnswering = last !== undefined && ((isHum(heard) && (last.put !== undefined || last.text.endsWith('?'))) || (last.opens !== undefined && wantsIt(heard)))
        cut()
        // A pause cut it in the middle: what comes next belongs to it, and is heard as one with it. What stands by itself does not:
        // "tell Docs to", "tell Shop to stop" was an order for Docs.
        const isWhole = isYesOrNo(heard) || isOrder(heard) || isQuestion(heard) || isForChief(heard) || shortOf(heard) === 'nothing' || looksLike(heard, onTable(), undefined).forRoom !== undefined
        const cutOff = short && now() - short.at < JOIN_MS && !isWhole ? short : undefined, whole = cutOff ? `${cutOff.text} ${heard}` : heard
        short = undefined
        if (!isHum(heard) && !isNoise(heard) && stopsShort(whole) && looksLike(whole, onTable(), undefined).forRoom === undefined) {
          short = { text: whole, at: now(), ...(line.heard.unsure && { unsure: line.heard.unsure }) }
          spoke()?.()
          heardStep({ title: `They said: ${whole}`, in: whole, code: ['it stops in the middle: nothing is answered, and what they say next belongs to it'] }, line.heard.ms)
          return go(devices.end(true))
        }
        if (isAnswering || !(isHum(heard) || isNoise(heard))) {
          // Put together from two recordings it is doubted as a whole: what would be sent of it is asked first.
          return go(answer(line.heard.id, whole, line.heard.ms, cutOff ? whole.split(/\s+/) : line.heard.unsure))
        }
        spoke()?.()
        if (isHum(heard)) {
          heardStep({ title: `They said: ${heard}`, in: heard, code: ['they heard it, and were asked nothing: nothing is answered'] }, line.heard.ms)
          // Written down, as news that nobody heard is told once more.
          if (last?.tells) keep({ t: iso(now()), heard, said: '' }, false)
          return go(devices.end(true))
        }
        heardStep({ title: `They said: ${heard}`, in: heard, code: ['a sound and no word: nothing is answered, and they are not listened to for longer'] }, line.heard.ms)
        go(devices.end())
      } else if ('speaking' in line) {
        drop()
        spoke()?.()
        if (line.speaking) listening ??= { step: trace({ kind: 'heard', title: 'Listening' }), at: Date.now() }
        else heardNothing()
        if (line.speaking) speaking = { release: holdLooks(), late: setTimeout(() => spoke()?.(), SPEAKING_MS) }
      } else if ('touch' in line) {
        cut()
        if (line.touch === 'next') go(touched(line.decision))
        else if (line.touch === 'talk') {
          talkBegins('person', 'they tapped the light', [], true)
          trace({ kind: 'touch', title: 'Tapped the light: they lead', code: [`${decisions.open().length} wait`] })
        } else trace({ kind: 'touch', title: 'Touched to stop', ...(before?.step && { from: [before.step] }), code: ['whatever was being said or thought ends here'] })
      }
    },
    turn: () => current,
    talking: () => talking?.step,
    changed() { opening.changed() },
    tongues: () => [...new Set(past.filter((one) => one.heard).map((one) => tongueOf(one.heard)))],
    shared() { unheard = [...unheard, ...readOn()].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-EXCHANGES) },
    fresh() {
      brief.fresh()
      unheard = past.slice(-EXCHANGES)
    },
    async close() {
      closed = true
      cut()
      letGo()
      unfollow()
      opening.close()
      reports.close()
      spoke()?.()
      brief.close()
    },
  }
}

/** The last month of talk; what is older is taken out of the file. */
