/**
 * Chief in conversation: what the person said or touched, answered aloud in a sentence or two.
 *
 * Code answers what needs no model, in the time speech takes: a tap is told the decision's own words, one of its options
 * said back is sent, "later" and "again" are done. The model gets the rest (brief.ts). What became of words for an agent is
 * said by code alone (speech.ts): never by the model, which says "sent" whether it sent or not.
 *
 * Each step is written down for whoever watches (steps.ts), and nothing waits for that.
 */
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Book } from '../shared/book.js'
import type { ChiefAgent, ChiefLine, Decision, Devices, Log, Reader, Trace } from '../types.js'
import { EVERYDAY, EXCHANGES, LATELY_MS, oneLine, openBrief, took, type Exchange, type Talked } from './brief.js'
import { alike, isOpen } from './check.js'
import { LATER_MS, type Decisions } from './decisions.js'
import type { Delivery, Turn } from './deliver.js'
import {
  asksBackground, asksOptions, asksPicture, asksSent, asksStatus, asksView, content, doubts, isAnswer, isFinal, isHum, isNo, isNoise, isOrder, isOwnAnswer, isQuestion, isRetry, isYes, isYesOrNo, meant, misheard, needsThought, plain, readsAsAnswer, shortOf, tongueOf, understood, viewOf, wantsAsked, wantsMore, within, wrongTongue,
  type Choice, type Put, type Tongue,
} from './heard.js'
import { openFeelings } from './feeling.js'
import { handles, mentioned, named, namedIn } from './names.js'
import type { Notes } from './notes.js'
import { stamp } from './page.js'
import { holdLooks } from './reason.js'
import { openSecond, type Reason } from './second.js'
import { SessionFailed, type Run, type Session } from './session.js'
import { aloud, arrivedSaid, asksEither, askSaid, backSaid, bothSaid, bareOption, behindSaid, countSaid, crowdSaid, few, firstSaid, glanceSaid, heardSaid, inTongue, isBehind, nothingSaid, notPlain, offersLater, offersToAsk, optionsSaid, outcomeSaid, plainest, questionsIn, sayable, saysAgain, saysUnseen, takesYes, tellsNothingNew, whichSaid, wholeSoFar, withoutClaims, FEW, MORE, MOST_LETTERS, SAID, type Behind } from './speech.js'
import { untraced } from './steps.js'
import { messageLine } from './tools.js'
import { openVoice, type Clip } from './voice.js'
import { loudness, setLoudness, type Loudness } from './volume.js'
import { laterAt, timeIn, whenSaid } from './when.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What was said at another computer of theirs is in the file: it is one talk. */
  shared(): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  /** The session is a new one: it is told everything again. */
  fresh(): void
  close(): Promise<void>
}

/** Our server reads a conversation again whole at each turn, and the person waits for that: 1.0 to 1.4 s to the first word at
 *  6,000 tokens, 1.7 s at 20,000, 3.7 s at 60,000 (measured 2026-12-29). So its session is a new one past this many. */
export const TALK_HOLDS = 10_000
/** From the end of the note to the end of the answer. With the pause before it and the voice after it that is twelve seconds from
 *  their last word (measured by chiefTimes.e2e.ts). */
const ANSWER_MS = 10_000
/** Past the devices' own bound on a delivery: an agent that is slow to take it is waited for. */
const DELIVERY_MS = 130_000
/** With no word of it by then, the model is told to answer with what it has. */
const WORDLESS_MS = 5_000
const HURRY = 'Answer now, in one short sentence, with what you have seen. Call no tool. If you have seen nothing about it, say only that.'
const HURRY_FOUND = 'Answer now, in one short sentence, from what you have just read. Call no tool.'
/** And so much longer once they were told that it takes a moment. */
const MOMENT_MS = 15_000
/** What every ask of the model ends in: nothing else of what it writes is spoken. */
const inSay = (tongue: Tongue): string => `in ${tongue === 'vi' ? 'Vietnamese' : 'English'}, as <say>[feeling] …</say>.`
/** A few words of the model's that code has its own for, when they do not come at once. */
const QUICK_MS = 2_500
/** Longer than it takes to say that something is on its way. */
const SAYING_MS = 4_000
/** Someone who began to speak has said something by then, or never will. */
const SPEAKING_MS = 60_000
/** An option no longer than this is said back as it is. */
const BACK_LETTERS = 60
/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80
/** From here on an answer is what they had just heard. */
const SAME_AGAIN = 0.7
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
  /** The answer is over by then. */
  until: number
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
  offer?: Stands['offer']
  crowd?: Stands['crowd']
  /** The decision that Chief had offered to put off. */
  later?: string
  /** They were told that it takes a moment: what comes after is said by itself. */
  isMoment?: boolean
  /** A question that came with an order, and stands to be answered. */
  left?: string
  /** The option that words nobody could follow may have been. */
  unclear?: number
  /** The model is theirs until they are answered: called at the end. */
  release: Array<() => void>
}
/** What their next words are to. [put]: the option of the decision on the table that Chief put forward. [asks]: the decision
 *  its question is about. [offer]: the agent it offers to ask, and the question of theirs that nobody had answered. */
interface Stands { put?: Put; asks?: string; offer?: { agent: string; words: string }; /** It asked the decision's two options back. */ isBack?: boolean; /** The decision it offered to put off. */ later?: string; /** An order for many, that goes with their yes. */ crowd?: { agents: string[]; message: string; words: string } }
/** What Chief said last. */
interface Before extends Stands { text: string; at: number; listen: boolean; step: string }
/** What Chief says, and what it comes from. [keeps]: their next words are to this, said before it, and not to these. */
interface Words extends Stands { text: string; listen: boolean; answers?: string; from: string[]; decision?: string; code?: string[]; keeps?: Before }

export function openTalk({ book, reader, decisions, notes, delivery, devices, session, reason, log, now = Date.now, trace = untraced, about = () => undefined, behind = () => ({ agents: 0, starting: false }) }: {
  book: Book
  reader: Reader
  decisions: Decisions
  notes: Notes
  delivery: Delivery
  devices: Devices
  session: Session
  /** A call with room to think, for the second thought behind an answer (second.ts). Left out, there is none. */
  reason?: Reason
  log: Log
  now?: () => number
  trace?: Trace
  /** The last step about a decision (steps.ts). */
  about?: (decision: string) => string | undefined
  /** What was not looked at yet: until there is none, "nothing needs you" is not said. */
  behind?: () => Behind
}): Talk {
  const brief = openBrief({ reader, decisions, notes, log, now })
  /** The last of what was said, on every computer of theirs. */
  let past: Exchange[] = []
  let tongue: Tongue = 'en'
  /** What the file holds that this Chief did not write, oldest first. */
  const readOn = (): Exchange[] => {
    const news: Exchange[] = []
    book.news('talk', (line) => { news.push(line as unknown as Exchange) })
    news.sort((a, b) => (a.t < b.t ? -1 : 1))
    past = [...past, ...news].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-PAST)
    tongue = news.slice(-PAST).reduce<Tongue>((before, one) => tongueOf(one.heard, before), tongue)
    return news
  }
  readOn()
  /** Those the session has not been told of: a new one, what code answered by itself, or what was said at another computer. */
  let unheard: Exchange[] = past.slice(-EXCHANGES)
  let table: { id: string; at: number } | undefined
  let before: Before | undefined
  let current: Answering | undefined
  let glancing: AbortController | undefined
  const feelings = openFeelings()
  const voice = openVoice({ devices, trace, feelings })
  /** Which way "sent" is said next: never twice the same in a row. */
  let way = 0
  /** The step of what they are saying now, there from the moment the microphone opened. */
  let listening: { step: string; at: number } | undefined
  let pro: { pro: boolean; quiet: boolean } | undefined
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
    decisions.put(d.id)
  }

  const keep = (exchange: Exchange, heardBySession: boolean): void => {
    past = [...past, exchange].slice(-PAST)
    if (!heardBySession) unheard.push(exchange)
    try {
      book.write('talk', { ...exchange, heard: redact(exchange.heard), said: redact(exchange.said) })
    } catch (error) { log(`talk: an exchange was not kept: ${errorKind(error)}`) }
  }

  let last: Clip | undefined
  /** The clip it was said in, once the Pro took it. [on]: the clip it ends. */
  const speak = async (words: Words, on?: Clip): Promise<number | undefined> => {
    const { clip, taken } = voice.say({ ...words, text: feelings.words(words.text) }, on)
    last = clip
    const { listen, put, asks, offer, isBack, crowd, later } = words
    before = words.keeps ? { ...words.keeps, at: now() } : { text: clip.text, at: now(), listen, step: clip.step, put, asks, offer, isBack, crowd, later }
    if (await taken) return clip.id
    log(`talk: the Pro did not take what Chief had to say (${clip.text.length} letters)`)
    // They never heard it: a "yes" that comes next is not about this.
    before = undefined
    table = undefined
    return undefined
  }
  /** Says the first of [turn]'s answer, or what comes after it, while the rest is still being written. */
  const begin = (turn: Answering, text: string, stands: Stands = {}): void => {
    if (turn.spoken || turn.signal.aborted || !text || turn.isMoment) return
    turn.clip = voice.say({ text: feelings.words(text), listen: false, more: true, answers: turn.id, from: [turn.step], decision: turn.asked?.id }, turn.clip).clip
    before = { text: turn.clip.text, at: now(), listen: false, step: turn.clip.step, asks: turn.asked?.id, ...stands }
  }
  const second = reason && openSecond({
    reader, notes, reason, log, now, trace,
    async say(text, listen, from) {
      const { clip, taken } = voice.say({ text, listen, from: [from] })
      if (!await taken) return false
      // What was put forward before it still is.
      before = { ...before, text, at: now(), listen, step: clip.step }
      keep({ t: iso(now()), heard: '', said: text }, false)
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
    t: iso(turn.since), heard: turn.heard, said, ...(turn.asked && { table: turn.asked.id }),
    ...(turn.sent.length && { sent: turn.sent.map(({ agent, ok, held }) => ({ agent, ok, ...(held && { held }) })) }),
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

  /** Gives a turn its answer, once: what became of what was sent, then [words]. */
  const finish = async (turn: Answering, words: string, { heardBySession = false, view, ...stands }: { heardBySession?: boolean; view?: boolean } & Stands = {}): Promise<void> => {
    if (turn.spoken || turn.signal.aborted) return
    turn.spoken = true
    const on = turn.clip
    const all = feelings.words([outcome(turn), words].filter(Boolean).join(' '))
    const rest = sayable(all, Math.max(60, MOST_LETTERS - (on?.text.length ?? 0)))
    if (rest.length < all.length - 40) turn.code.push('cut to the sentences that fit in one clip')
    const text = [on?.text, rest].filter(Boolean).join(' ')
    // What was put to them is what they answer next.
    const brought = decisions.open().find((d) => plain(text).includes(plain(d.spoken)))
    if (brought) lay(brought)
    keep({ ...exchange(turn, text), ms: now() - turn.since, ...(view && { view: true }) }, heardBySession)
    if (!text) return await devices.end()
    // After its own view the choice is still theirs.
    const listen = text.endsWith('?') || stands.put !== undefined
    const put = stands.put ?? (turn.asked && !stands.isBack && !brought && text.endsWith('?') ? putIn(turn.asked, text) : undefined)
    const asks = stands.asks ?? brought?.id ?? (turn.asked && (!text.endsWith('?') || put || stands.isBack || isItsQuestion(turn.asked, questionsIn(text))) ? turn.asked.id : undefined)
    const its = { listen, put, asks, isBack: stands.isBack, crowd: stands.crowd, ...(turn.asked && offersLater(questionsIn(text)) && { later: turn.asked.id }), offer: stands.offer ?? offerIn(text, turn.heard), from: [turn.step], decision: brought?.id ?? turn.asked?.id }
    // Not into "Give me a moment", and by itself, as that was the answer to what they said.
    if (turn.isMoment && last && !last.isOver) await Promise.race([last.ended, new Promise((done) => setTimeout(done, SAYING_MS))])
    if (turn.signal.aborted) return
    // A clip that ran dry while the model wrote is over: what comes after it is said by itself.
    const said = turn.isMoment || (on?.isOver && rest) ? await speak({ text: rest, ...its }) : await speak({ text: on ? rest : text, answers: turn.id, ...its }, on)
    // Apart from the answer, which is given: whatever comes of this changes nothing about it.
    if (said !== undefined && heardBySession && !turn.sent.length && !turn.did && needsThought(turn.heard) && !turn.signal.aborted) {
      second?.after({ heard: turn.heard, answer: text, clip: said, listen, tongue, ...(turn.asked && { asked: turn.asked }), view: view === true, step: turn.step })
    }
  }

  /**
   * An agent can take forty seconds to take their word. They hear that it goes, and what came of it once that is known: they
   * were asked to say it again, it landed a moment later, and the agent had it twice (chiefFailures.e2e.ts).
   */
  const underway = async (turn: Answering): Promise<void> => {
    if (turn.spoken || turn.signal.aborted) return
    turn.spoken = true
    turn.code.push('it is still on its way to the agent: they are told that, and then what came of it')
    await speak({ text: SAID.underway[tongue], listen: false, answers: turn.id, from: [turn.step] }, turn.clip)
    const said = last
    await Promise.allSettled(turn.done.values())
    // Not into its own words before that.
    if (said && !said.isOver) await Promise.race([said.ended, new Promise((done) => setTimeout(done, SAYING_MS))])
    const became = outcome(turn)
    keep(exchange(turn, feelings.words([SAID.underway[tongue], became].filter(Boolean).join(' '))), !turn.signal.aborted)
    if (became && !turn.signal.aborted && !closed) await speak({ text: became, listen: false, from: [turn.step] })
  }

  /** Puts a decision to them, with [first] before it. */
  const bring = async (d: Decision | undefined, none: string, { answers, first = '', from }: { answers?: string; first?: string; from: string }): Promise<void> => {
    if (d) lay(d)
    const text = feelings.words(d ? `${first}${d.spoken}` : none)
    keep({ t: iso(now()), heard: '', said: text, ...(d && { table: d.id }) }, false)
    const opened = d && about(d.id)
    await speak({ text, listen: d !== undefined, answers, asks: d?.id, from: opened ? [from, opened] : [from], decision: d?.id, code: d ? ['its own words, written when it was opened'] : [] })
  }
  const next = async (turn: Answering): Promise<void> => {
    const open = decisions.open()
    const at = open.findIndex((d) => d.id === onTable()?.id)
    const left = behind()
    await bring(open[at + 1], at >= 0 ? [SAID.noMore[tongue], behindSaid(left, tongue)].filter(Boolean).join(' ') : nothingSaid(left, tongue), { answers: turn.id, from: turn.step })
  }

  /** A question in at most ten words of theirs, from the model when code has none in their language. Undefined: neither has. */
  const askShort = async (turn: Answering, d: Decision, title: string, what: string): Promise<string | undefined> => {
    const asking = `They were just asked: "${d.spoken}" They said: "${turn.heard}" ${what} At most ten words. Call no tool. Write it ${inSay(tongue)}`
    turn.release.push(holdLooks())
    const step = trace({ kind: 'talk', title, from: [turn.step], prompt: 'talk', in: asking, decision: d.id })
    try {
      const { said = '', run } = hearRun(undefined, (await session.ask(asking, { timeoutMs: QUICK_MS, signal: turn.signal })).run)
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
  const isTheirAnswer = (turn: Answering, asked: Decision): boolean => !turn.question && isOwnAnswer(turn.heard) && !isOrder(turn.heard) && misheard(asked.options, turn.heard) === undefined
    && !loudness(turn.heard, asked) && mentioned(reader.agents(), turn.heard).every((one) => one.agent.id === asked.agent)

  /** What code can say of what they asked, when the model is late, fails, or wrote nothing to be heard: what the agent they ask
   *  about does, or did last. */
  const known = async (turn: Answering): Promise<string | undefined> => {
    const { one, either } = named(reader.agents(), turn.heard), agent = one[0]?.agent
    if (turn.asked || one.length !== 1 || either.length) return undefined
    const said = (await reader.read(agent.id, { limit: 14 })).findLast((one) => one.from === 'agent')?.text ?? ''
    turn.code.push(`code says what it knows of ${nameOf(agent.id)}`)
    return glanceSaid({ name: nameOf(agent.id), state: agent.state, at: agent.at, words: said }, tongue)
  }

  /** What needs no model. True once the turn is answered. */
  const byCode = async (turn: Answering): Promise<boolean> => {
    const { asked, heard } = turn
    const did = async (line: string, doing: () => Promise<unknown>): Promise<true> => {
      trace({ id: turn.step, code: [...turn.code, line, 'no model was asked'] })
      await doing()
      return true
    }
    if (turn.later && isYes(heard)) {
      decisions.close(turn.later, 'later', {}, 'they said yes to that')
      return did('they want it put off, as Chief had offered', () => finish(turn, SAID.later[tongue]))
    }
    if (turn.crowd && isYes(heard)) {
      const { agents, message, words } = turn.crowd
      turn.earlier = words
      if ((await delivery.tell(turn, { agents, message, words: heard, isSure: true })).ok) return did(`they said yes to all ${agents.length}: it goes to each`, () => finish(turn, ''))
    } else if (turn.crowd && isNo(heard)) return did('they do not want it sent to all of them', () => finish(turn, SAID.okay[tongue]))
    if (turn.offer && wantsAsked(heard)) {
      turn.earlier = turn.offer.words
      turn.isOffered = true
      if ((await delivery.tell(turn, { agents: [nameOf(turn.offer.agent)], message: turn.offer.words, words: heard })).ok) return did('they want it asked: their question goes to that agent, in their own words', () => finish(turn, ''))
    } else if (turn.offer && isNo(heard)) return did('they do not want it asked', () => finish(turn, SAID.okay[tongue]))
    const elsewhere = (): Promise<true> => did('they have answered it at another computer: nothing is sent', () => finish(turn, SAID.elsewhere[tongue]))
    // A yes is no answer to "What would you like instead?": they are asked again, with what there is to choose from.
    if (asked && turn.question && isYesOrNo(heard) && !takesYes(turn.question)) {
      turn.code.push('a yes or a no does not answer what they were asked: they are asked with the options')
      await askOptions(turn, asked)
      return true
    }
    if (asked && decisions.isAnswering(asked.id) && (isYesOrNo(heard) || isAnswer(asked, heard))) return did('their answer to that is on its way: it is not sent twice', () => finish(turn, SAID.underway[tongue]))
    if (asked) {
      const at = laterAt(heard, now(), LATER_MS, turn.later !== undefined)
      if (at !== undefined) {
        decisions.close(asked.id, 'later', { until: iso(at) }, 'they said when')
        const isTheirs = timeIn(heard, now()) !== undefined, when = whenSaid(at, now(), tongue)
        return did('they want it brought again then', () => finish(turn, isTheirs ? tongue === 'vi' ? `[cheerful] Ừ, ${when} nhé.` : `[cheerful] Okay, ${when}.` : SAID.later[tongue]))
      }
      if (asked.sent && isRetry(heard)) {
        const again = await delivery.decide(turn, { decision: asked.id, words: heard })
        if (again.ok) return did('what they answered before is tried again', () => finish(turn, ''))
        if (again.elsewhere) return elsewhere()
      }
      const choice = turn.question && isYesOrNo(heard) ? undefined : understood(asked, heard, turn.put, turn.before, turn.isBack)
      if (choice === 'neither') return did('they want none of what was put to them, and did not say what instead', () => finish(turn, SAID.neither[tongue]))
      if (choice) {
        const option = asked.options[choice.option]
        const wasBack = turn.put !== undefined && turn.put.how !== 'view' && turn.put.option === choice.option
        const isTold = wasBack || (choice.told && !['delete', 'spend', 'ship', 'access'].includes(asked.kind)) || within(option, `${asked.spoken} ${turn.before} ${heard}`)
        turn.code.push(`that is the option "${option}" of what they were just asked${turn.put?.option === choice.option ? turn.put.how === 'view' ? ': it was Chief\'s own view' : ': it was just said back to them' : ''}`)
        if (!choice.sure || (!isTold && isFinal(asked, choice))) {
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
      if (isTheirAnswer(turn, asked)) {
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
    const loud = loudness(heard, asked, named.length > 0 || isOrder(heard))
    if (loud) return did('they speak of how loud Chief is: it is set, then said', () => turnUp(turn, loud))
    const sent = asksSent(heard, named.map((one) => one.heard))
    if (sent) return did('they ask whether their words arrived: answered from what the delivery said', () => finish(turn, arrived(sent.of === undefined ? undefined : named.find((one) => one.heard === sent.of)!.agent.id)))
    const short = shortOf(heard)
    if (short === 'next' || short === 'needs') {
      turn.spoken = true
      const open = decisions.open()
      if (short === 'needs' && open.length) return did('they ask what needs them: how many, and the first', () => bring(open[0], '', { answers: turn.id, first: `${firstSaid(open.length, behind(), tongue)} `, from: turn.step }))
      return did('they ask for the next one', () => next(turn))
    }
    if (short === 'later' && asked) {
      decisions.close(asked.id, 'later', {}, 'they said so')
      return did('what they were just asked is put off', () => finish(turn, SAID.later[tongue]))
    }
    const last = before
    if (short === 'again' && last) {
      turn.spoken = true
      return did('they want it said again', () => speak({ ...last, answers: turn.id, from: [turn.step] }))
    }
    if (short === 'nothing') {
      turn.spoken = true
      return did('they want nothing: nothing is said', () => devices.end())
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
    const listen = last?.listen === true && (again !== undefined || turn.asked !== undefined)
    await speak({ text, listen, answers: turn.id, keeps: last, from: [turn.step], decision: turn.asked?.id, code: [level === undefined ? 'the Pro did not say how loud it is' : `the volume is ${level} of 10`] })
  }

  /** What the model answers, held to what was done. */
  const byModel = async (turn: Answering): Promise<void> => {
    const { asked, heard, signal, code } = turn
    const from = turn.step
    turn.release.push(holdLooks())
    // Said as soon as it is known, when that was all they said: what the model would add is only that it was sent.
    turn.onSent = (words) => {
      const left = new Set(meant(words))
      const more = meant(heard).filter((word) => !left.has(word))
      code.push('what became of it is said at once')
      if (!isQuestion(heard) && (more.length <= 1 || more.length <= meant(heard).length / 5)) return void finish(turn, '', { heardBySession: true })
      const became = outcome(turn)
      turn.told = turn.sent.length
      // "…, and is the price page live": what they said beside it, when that is a question.
      const at = heard.indexOf(words), after = heard.slice(at + words.length), other = (after.length >= at ? after : heard.slice(0, at)).replace(/^[\s,.;–-]*(?:and|then|also|và|rồi|còn)?\s+/iu, '').replace(/[\s,.;–-]+(?:and|then|và|rồi)?$/iu, '')
      if (isQuestion(other)) turn.left = other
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
    const acting = (asked !== undefined && isAnswer(asked, heard) && !doubts(heard)) || isOrder(heard) || turn.earlier !== undefined
    // With a decision before them, whatever is no question may be taken for an answer: "Okay, opening it now" is a claim then.
    const strict = acting || (asked !== undefined && !isQuestion(heard))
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
      if (turn.spoken || turn.words || turn.isMoment || besideTool || ((asked || acting || turn.isRefused) && !did())) return
      const first = wholeSoFar(soFar).map((one) => withoutClaims(feelings.words(one), { acting: strict || turn.sent.length > 0, sentBefore }).text).find((one) => /\p{L}/u.test(one))
      if (!first || !mayBegin(first)) return
      turn.words = first
      begin(turn, first, itsView && { put: itsView })
    }
    const ask = async (words: string): Promise<{ text: string; claimed: boolean; isMarked: boolean }> => {
      const late = new AbortController(), over = new AbortController()
      let hasWords = false
      const wait = turn.until - (ANSWER_MS - WORDLESS_MS) - now()
      const timer = !turn.isLate && wait > 0 ? setTimeout(() => {
        if (hasWords || did()) return
        if (turn.done.size) void underway(turn)
        else late.abort()
      }, wait) : undefined
      // What is on its way to an agent is waited for: it was told "not sent", and then it landed (chiefFailures.e2e.ts).
      const end = setTimeout(() => { void Promise.allSettled(turn.done.values()).then(() => over.abort()) }, Math.max(1, turn.until - now()))
      try {
        const reply = await session.ask(words, { timeoutMs: DELIVERY_MS, signal: AbortSignal.any([signal, late.signal, over.signal]), onText: (soFar, besideTool) => { hasWords ||= soFar.trim() !== ''; early(soFar, besideTool) }, onWords: trace.words?.(turn.step) })
        const heardOf = reply.run ? hearRun(turn, reply.run).said : aloud(reply.text).said
        const said = withoutClaims(sayable(feelings.words(heardOf ?? ''), 1_000), { acting: strict || turn.sent.length > 0, sentBefore })
        for (const claim of said.out) code.push(`took out "${claim}": ${turn.sent.length ? 'what became of it is said by code' : 'nothing was sent or done'}`)
        return { claimed: said.claimed, text: /^[\s.–—-]*$/.test(said.text) ? '' : said.text, isMarked: heardOf !== undefined }
      } catch (error) {
        if (error instanceof SessionFailed) hearRun(turn, error.run)
        if (over.signal.aborted && !signal.aborted && error instanceof SessionFailed && error.kind === 'cancelled') throw new SessionFailed('timeout', error.given, error.run)
        if (!late.signal.aborted || signal.aborted || !(error instanceof SessionFailed) || error.kind !== 'cancelled') throw error
        turn.isLate = true
        code.push(`${WORDLESS_MS / 1_000} seconds and no word yet: it is told to answer with what it has`)
        return await ask(`${turn.hasFound ? HURRY_FOUND : HURRY} Answer ${inSay(tongue)}`)
      } finally { clearTimeout(timer); clearTimeout(end) }
    }
    if (background) code.push('they do not know what it is about: the model was given what the agent was asked, and what it wrote')
    turn.step = trace({ kind: 'talk', title: `Answering: ${heard}`, from: [from], prompt: 'talk', in: told.text, ...(asked && { decision: asked.id }) })
    if (told.view) code.push('they ask what Chief would do, so the model was told its own pick')
    if (acting) code.push('they gave an answer or an order: only a tool can carry it out')
    // How many wait for them comes first, and from what is there: the model spoke of other things with five waiting.
    if (isPicture && !acting) {
      code.push('they ask for the whole picture: how many decisions wait is said first, counted by code')
      begin(turn, countSaid(decisions.open().length, behind(), tongue))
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
    // "The disk agent" is one agent when no other fits as well: asking whether they mean it is asking twice.
    const whom = isOrder(heard) || turn.earlier ? named(reader.agents(), heard) : undefined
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
    } else if (!did() && (reply.claimed || acting) && !turn.spoken) {
      // Their own words for the open question are sent, though the model made nothing of them.
      if (asked && !turn.question && !isOrder(heard) && !turn.isRefused && readsAsAnswer(heard, '') === 'plain' && !loudness(heard, asked) && (await delivery.decide(turn, { decision: asked.id, words: heard })).ok) {
        code.push('the model did nothing with their answer: it goes in their own words')
        return await finish(turn, '', { heardBySession: true })
      }
      // Nothing but a question is said to an answer or an order that nothing was done with.
      if (acting) reply.text = questionsIn(reply.text)
      if (!reply.text) {
        log('talk: the model did nothing with an answer or an order, or said it had done what it had not')
        code.push('it called no tool, so nothing was done, and it is asked once more')
        reply = await ask('You sent nothing: you called no tool. If they decided or gave an order, call decide or tell now. If you cannot tell what they want, ask them one short question. If it was neither, answer it, and say nothing of sending or doing. Whatever they are to hear is written as <say>…</say>.')
        if (!did()) {
          if (acting) reply.text = questionsIn(reply.text)
          if (!reply.text) code.push('still nothing was done, so they are told that')
          reply.text ||= SAID.unsent[tongue]
        }
      }
    }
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
    const whole = reply.text
    reply.text = few(whole, wantsMore(heard) ? MORE : background ? { sentences: 3, letters: 170 } : FEW, turn.words)
    if (reply.text.length + turn.words.length < whole.length - 1) code.push('shortened to what they listen to')
    if (turn.spoken && reply.text) code.push('what it wrote after that is not said')
    // It read something, or wrote its thinking alone: code knows more than that.
    if (!acting && !asked && !turn.words && !turn.clip && !turn.spoken && ((saysUnseen(whole) && turn.hasFound) || (!whole && !reply.isMarked))) {
      const own = await known(turn)
      if (own) return await finish(turn, own, { heardBySession: true })
      if (!whole && !turn.isMoment) return await inAMoment(turn)
      if (!whole) reply.text = unseen(heard).text
    }
    if (!acting && saysUnseen(whole)) reply.text = turn.words ? unseen(heard, '').text.trim() : unseen(heard, reply.text).text
    await finish(turn, reply.text || (turn.clip || turn.sent.length ? '' : turn.did ? SAID.okay[tongue] : SAID.sorry[tongue]), { heardBySession: true, put: !reply.text && !turn.words ? undefined : turn.unclear !== undefined && reply.text.endsWith('?') ? { option: turn.unclear, how: 'back' } : put, view: told.view, ...(background && { asks: asked!.id }) })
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

  /** They hear that it takes a moment, and then the answer: once, and by itself. */
  const inAMoment = async (turn: Answering): Promise<void> => {
    turn.code.push('no answer yet, and code knows none: they are told that it takes a moment, and it is asked once more')
    await speak({ text: SAID.moment[tongue], listen: false, answers: turn.id, from: [turn.step] }, turn.clip)
    const said = last
    Object.assign(turn, { isMoment: true, isLate: false, clip: undefined, looks: [], until: now() + MOMENT_MS })
    try {
      await byModel(turn)
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      if (error.kind === 'cancelled' || error.kind === 'closed') return
      if (said && !said.isOver) await Promise.race([said.ended, new Promise((done) => setTimeout(done, SAYING_MS))])
      await finish(turn, SAID.down[tongue])
    }
  }

  const answer = async (id: string, heard: string, ms?: number): Promise<void> => {
    const abort = new AbortController()
    const last = recent(), asked = onTable()
    // A new order, or a question, leaves the one before it.
    const earlier = isOrder(heard) || isQuestion(heard) ? undefined : unfinished()
    tongue = tongueOf(heard, tongue)
    const own = last?.text.endsWith('?') && last.asks !== asked?.id ? questionsIn(last.text) : undefined
    const turn: Answering = {
      id, heard, since: now(), until: now() - (ms ?? 0) + ANSWER_MS, before: last?.text ?? '', ...(own && { question: own }), ...(asked && last?.isBack && { isBack: true }), ...(last?.offer && { offer: last.offer }), ...(last?.crowd && { crowd: last.crowd }), ...(last?.later && { later: last.later }), ...(own && past.at(-1)?.heard && { wish: past.at(-1)!.heard }), about: spokenOf(last, asked), ...(earlier && { earlier }), ...(asked && { asked, table: asked.id }), ...(asked && last?.put && { put: last.put }),
      signal: abort.signal, abort, sent: [], done: new Map(), spoken: false, words: '', told: 0, code: [], runs: [], release: [spoke()].filter((one) => one !== undefined),
      step: heardStep({ title: `They said: ${heard}`, in: heard, ...(last?.step && { from: [last.step] }), ...(asked && { decision: asked.id }) }, ms),
    }
    const first = turn.step
    current = turn
    try {
      if (!await byCode(turn)) await byModel(turn)
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      // Cut off before it was read: what it would have told the session is told again.
      if (!error.given) brief.fresh()
      if (error.kind === 'cancelled' || error.kind === 'closed') {
        turn.code.push('they went on, so this is not answered any more')
        return
      }
      // It was at work all that time and found nothing: that is the answer. An order that was not carried out is told as that.
      const wasAtIt = error.kind === 'timeout' && ((turn.looks?.length ?? 0) > 0 || turn.runs.some((run) => (run.tools?.length ?? 0) > 0 || run.out.trim() !== ''))
      const isActing = isOrder(heard) || (asked !== undefined && isAnswer(asked, heard))
      const own = turn.sent.length || turn.words || isActing || error.kind === 'missing' ? undefined : await known(turn)
      trace({ kind: 'fault', title: { timeout: 'The model did not answer in time', model: 'The model answered with an error', crashed: 'Claude Code ended in the middle, twice', missing: 'Claude Code is not on this computer' }[error.kind], from: [turn.step], code: turn.sent.length ? ['what was sent is told, and nothing else'] : [] })
      // Nobody has an answer yet. They hear that it takes a moment, and it is asked once more.
      if (!own && !turn.sent.length && !turn.words && !isActing && !wasAtIt && error.kind !== 'missing' && !turn.isMoment) return await inAMoment(turn)
      const nothing = !own && wasAtIt && !turn.sent.length ? isActing ? { text: SAID.unsent[tongue] } : turn.hasFound ? undefined : unseen(heard) : undefined
      const said = turn.sent.length ? '' : own ?? nothing?.text ?? (error.kind === 'missing' ? SAID.missing[tongue] : SAID.down[tongue])
      // What was sent is told, whatever became of the rest. Where the answer had begun, it ends there.
      await finish(turn, turn.words ? '' : said, turn.words ? {} : { offer: nothing?.offer })
    } finally {
      if (turn.step !== first) {
        const text = aloud(turn.runs.at(-1)?.out ?? '').said || 'nothing that is to be heard'
        trace({ id: turn.step, title: turn.signal.aborted ? `Cut off while answering: ${heard}` : `Answered: ${text}`, ms: now() - turn.since, runs: turn.runs, ...(turn.code.length && { code: turn.code }) })
      }
      // They heard the first of it: the next turn knows.
      if (!turn.spoken && turn.clip) keep(exchange(turn, turn.clip.text), true)
      else if (!turn.spoken && turn.done.size) {
        // Cut off while it was on its way: the next turn knows what became of it.
        void Promise.allSettled(turn.done.values()).then(() => { if (!turn.spoken && turn.sent.length) keep(exchange(turn, feelings.words(outcome(turn))), false) })
      }
      if (current === turn) current = undefined
      for (const release of turn.release) release()
    }
  }

  /** A touch on an agent asks about that agent, and about nothing else: what it does, or did last, in one sentence. */
  const glance = async (agent: ChiefAgent, from: string): Promise<void> => {
    const stop = glancing = new AbortController()
    const release = holdLooks()
    const name = nameOf(agent.id)
    try {
      const said = (await reader.read(agent.id, { limit: 14 })).filter((one) => one.from !== 'tool').slice(-4)
      const asking = `They touched ${name} on the screen. In one sentence: what is it doing now, or what did it finish last?\n${brief.line(agent)}\nIts newest messages:\n${said.map((one) => messageLine(one, name, 600)).join('\n') || 'none'}\n`
        + `Say it in one plain sentence of at most 20 words that begins with "${name}". Nothing of another agent, nothing of what waits for them, no question. ${EVERYDAY} Call no tool. Write it ${inSay(tongue)}`
      const step = trace({ kind: 'talk', title: `Looking up ${name}`, from: [from], prompt: 'talk', in: asking, agent: agent.id })
      let text = ''
      let how = 'the model did not answer at once: code says it from what the agent wrote last'
      try {
        const reply = await session.ask(asking, { timeoutMs: QUICK_MS, signal: stop.signal, onWords: trace.words?.(step) })
        const { said: heard = '', run } = hearRun(undefined, reply.run)
        const words = withoutClaims(sayable(feelings.words(heard), 170)).text
        if (words && !words.includes('?') && words !== '-' && !wrongTongue(words, tongue)) { text = words; how = 'one sentence about this agent alone' }
        trace({ id: step, title: `${name}: ${text || 'nothing that can be said'}`, ...(run && { runs: [run], ms: run.ms }) })
      } catch (error) {
        if (!(error instanceof SessionFailed)) throw error
        if (error.run) trace({ id: step, runs: [error.run] })
        if (error.kind === 'cancelled' || error.kind === 'closed' || stop.signal.aborted) return
      }
      text ||= glanceSaid({ name, state: agent.state, at: agent.at, words: said.findLast((one) => one.from === 'agent')?.text ?? '' }, tongue)
      // That it needs nothing comes after what it does, and only where that is known: not of one that failed or nobody looked at.
      const isCalm = agent.state === 'working' || (agent.state === 'idle' && !isBehind(behind()))
      if (isCalm) text = `${/[.!?…]$/.test(text) ? text : `${text}.`} ${SAID.calm[tongue]}`
      text = feelings.words(text)
      keep({ t: iso(now()), heard: '', said: text, tap: name }, false)
      await speak({ text, listen: false, from: [step], code: [how, ...(isCalm ? ['it waits for nothing of theirs'] : [])] })
    } finally { release() }
  }

  const touched = async (light: number, agent?: string): Promise<void> => {
    const open = decisions.open()
    const from = trace({ kind: 'touch', title: agent ? `Tapped ${nameOf(agent)} on Live` : light ? `Tapped small light ${light}` : 'Tapped the light', code: [`${open.length} ${open.length === 1 ? 'decision waits' : 'decisions wait'}`, ...(isBehind(behind()) ? [behindSaid(behind(), 'en')] : [])] })
    if (agent === undefined) return bring(open[light] ?? open[0], nothingSaid(behind(), tongue), { from })
    // One they had put off is brought all the same: they came for it.
    const its = [...open, ...decisions.all().filter((d) => d.how === 'later')].find((d) => d.agent === agent || d.also?.some((side) => side.agent === agent))
    const one = reader.agent(agent)
    if (its) return bring(its, '', { from })
    if (!one) return void await speak({ text: SAID.unknown[tongue], listen: false, from: [from] })
    if (one.state !== 'asking' || !one.question) return glance(one, from)
    // No decision was made of it: they hear its own question.
    const text = sayable(`${nameOf(agent)}: ${one.question.text}`)
    keep({ t: iso(now()), heard: '', said: text, tap: nameOf(agent) }, false)
    await speak({ text, listen: true, from: [from], code: ['no decision was made of it: these are the agent\'s own words'] })
  }
  const putOff = (): void => {
    const d = onTable() ?? decisions.open()[0]
    const off = d && decisions.close(d.id, 'later', {}, 'they touched later')
    trace({ kind: 'touch', title: 'Touched later', ...(d && { decision: d.id }), code: [off ? `put off until ${stamp(off.until!)}: ${off.question}` : 'nothing waits, so nothing is put off'] })
  }

  const cut = (): void => {
    second?.drop()
    glancing?.abort()
    current?.abort.abort()
    current = undefined
  }
  const go = (doing: Promise<unknown>): void => {
    void doing.catch(async (error) => {
      log(`talk: a turn failed: ${errorKind(error)}`)
      trace({ kind: 'fault', title: 'Something of Chief\'s own broke in this turn', code: [errorKind(error), 'nothing is said, and the light stops thinking'] })
      await devices.end().catch(() => { /* no Pro */ })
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
  return {
    line(line) {
      if (closed) return
      if ('said' in line || 'speaks' in line) {
        if ('said' in line) second?.played(line.said.id, line.said.ok)
        voice.line(line)
      }
      else if ('pro' in line) {
        if (!line.pro || line.quiet) second?.drop()
        if (line.pro !== pro?.pro) trace({ kind: 'touch', title: line.pro ? 'A Pro is there' : 'No Pro is there', ...(line.quiet && { code: ['it is set quiet'] }) })
        else if (line.quiet !== pro.quiet) trace({ kind: 'touch', title: line.quiet ? 'Set the Pro quiet' : 'Took quiet off' })
        pro = { pro: line.pro, quiet: line.quiet }
      } else if ('heard' in line) {
        const heard = redact(line.heard.text.trim())
        // Nothing made out of it: the devices have told the Pro so. A microphone that closed on silence is no new talk.
        if (!heard) { heardNothing(); return void spoke()?.() }
        // A hum is an answer after a question, and after anything else it says that they heard.
        const last = recent()
        const isAnswering = isHum(heard) && last !== undefined && (last.listen || last.put !== undefined || last.text.endsWith('?'))
        cut()
        if (isAnswering || !(isHum(heard) || isNoise(heard))) return go(answer(line.heard.id, heard, line.heard.ms))
        spoke()?.()
        if (isHum(heard)) {
          heardStep({ title: `They said: ${heard}`, in: heard, code: ['they heard it, and were asked nothing: nothing is answered'] }, line.heard.ms)
          return go(devices.end())
        }
        heardStep({ title: `They said: ${heard}`, in: heard, code: ['a sound and no word: nothing is answered, and the microphone opens again'] }, line.heard.ms)
        go(devices.end(true))
      } else if ('speaking' in line) {
        spoke()?.()
        if (line.speaking) listening ??= { step: trace({ kind: 'heard', title: 'Listening' }), at: Date.now() }
        else heardNothing()
        if (line.speaking) speaking = { release: holdLooks(), late: setTimeout(() => spoke()?.(), SPEAKING_MS) }
      } else if ('touch' in line) {
        cut()
        if (line.touch === 'next') go(touched(line.light, line.agent))
        else if (line.touch === 'later') putOff()
        else trace({ kind: 'touch', title: 'Touched to stop', ...(before?.step && { from: [before.step] }), code: ['whatever was being said or thought ends here'] })
      }
    },
    turn: () => current,
    shared() { unheard = [...unheard, ...readOn()].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-EXCHANGES) },
    fresh() {
      brief.fresh()
      unheard = past.slice(-EXCHANGES)
    },
    async close() {
      closed = true
      cut()
      spoke()?.()
      brief.close()
    },
  }
}

/** The last month of talk; what is older is taken out of the file. */
