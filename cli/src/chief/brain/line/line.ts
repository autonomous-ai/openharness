/**
 * LIVE: a desk phone for the person's agents (devices/harness-pro/docs/live-talk.md). A press on a tile opens the line to that agent, and it stays open: what they say goes to
 * it, word for word, with nobody asking back, and what it has for them it says by itself, in its own voice, until nobody has said a word for twenty seconds. Whatever an agent
 * has for them that is on no line with them turns its tile green, and a press on that says it.
 *
 * Whom words are for is the tile they pressed, always. Only whether they are the person's at all is asked, where the microphone had opened by itself: others talk there too. Chief
 * itself begins nothing meanwhile.
 */
import { randomInt } from 'node:crypto'
import { errorKind } from '../../../lib/log.js'
import { redact } from '../../listen/redact.js'
import type { Book, Line as Written } from '../../shared/book.js'
import { aboutOf, askedDigest, sawOf } from '../../shared/saw.js'
import type { ChiefAgent, ChiefChange, ChiefLine, ChiefMessage, Devices, Log, Reader, Trace } from '../../types.js'
import { isOpen } from '../check.js'
import type { Decisions } from '../decisions.js'
import { bareWords } from '../lead.js'
import { isBareHum, tongueOf, understood, type Tongue } from '../heard.js'
import { handles } from '../names.js'
import { whenTaken } from '../microphone.js'
import { openPause, type Pause, type Paused, type Chances } from '../pause.js'
import { holdLooks, type LookAccess } from '../reason.js'
import { withoutMachines } from '../room.js'
import { nearer } from '../toWhom.js'
import { openNews, type Heard, type New } from './news.js'
import { OWN, saysNothingYet, saysOf, screenSaid, wantsLeave, whyNot } from './says.js'
import { openVoices } from './voices.js'
import { type HeardThere, isForAgent } from './whose.js'

/** So long after their last word to it an agent's answer is waited for: one at work is read anew, and on a Pro that knows no lines it is spoken. */
const LATELY_MS = 60_000
/** They are at LIVE for so long after they touched it or spoke there: Chief begins nothing. */
const AT_IT_MS = 10 * 60_000
/** What is new grows old with nobody writing anything. */
const LOOK_MS = 60_000
/** An agent at work is read anew so often, while they wait for its answer, and where its tile is green: they may have written to it since, which
 *  stands in its conversation before its turn is over. So many times, for each thing that is new of it. */
const AT_WORK_MS = 1_500, READS = 5
/** What agents write together is looked at together. */
const SOON_MS = 5
/** What is said of words that wait. */
const WAITS = Object.values(OWN.waits)
/** By then they may have forgotten that their words wait there. */
const WAITS_AGAIN_MS = 10 * 60_000
/** A line that nobody closed, as its Pro is gone without a word. */
const LEFT_MS = 5 * 60_000
/** So many of their first words after a press tell how loud they are. */
const LOUDS = 20
/** What was cut off is told right before the touch that did it. */
const CUT_MS = 1_500
/** What an agent had asked is known for so many changes of it: words are read late, and by then it may ask the next. */
const STOOD = 4
/** The words of so many green tiles are made at once: they are ready before a press. */
const LANES = 2
/** So many turns in a row are taken for theirs with no model that has read them. A lamp that answers each sentence of an agent's, and an agent that answers the lamp, would talk all night. */
const UNREAD = 3

export interface LineOptions {
  /** On Chief's folder, and nobody else's: what is read of it here is read by no other. */
  book: Book
  reader: Reader
  decisions: Pick<Decisions, 'all'>
  devices: Pick<Devices, 'say' | 'send' | 'end' | 'news' | 'through' | 'aside' | 'room' | 'over'>
  /** The model of the talk. */
  access: LookAccess
  voices: readonly string[]
  /** The language they speak, before they have said a word here. */
  tongue: () => Tongue
  /** Read as they pause: how likely it is that they are through (through.ts), and the odds that the words were for that agent (whose.ts). */
  through?: (asked: Paused, signal: AbortSignal) => Promise<Chances | undefined>
  whose?: (asked: HeardThere, signal: AbortSignal) => Promise<number | undefined>
  /** They talk with Chief. */
  isTalking?: () => boolean
  /** Whether another app has the computer's microphone (microphone.ts). */
  watchMic?: (told: (isHeld: boolean) => void) => () => void
  /** Something was written down that the talk with Chief has to know: what they heard here is told. */
  wrote?: () => void
  trace: Trace
  log: Log
  now?: () => number
}

export interface Line {
  /** Whether [line] was of LIVE, and is done with here: the talk with Chief hears nothing of it. */
  takes(line: ChiefLine): boolean
  /** They are on LIVE and at it. */
  isBusy(): boolean
  /** They heard [message] of [agent]'s here, or at another computer of theirs. */
  hasHeard(agent: string, message: Pick<ChiefMessage, 'at' | 'text'> & { n?: number }): boolean
  /** Another computer's lines are in the files. */
  shared(): void
  /** What agents have for them may be another. */
  look(): void
  close(): Promise<void>
}

/** The line that is open, from a press to its end. [isAsked]: they pressed a green one, and hear where it stands where nothing is new. [saying]: what [to] says there now, or is
 *  about to. [cut]: what it began and could not say to the end: that is not begun again. [unread]: so many turns there, up to the last, no model has read. */
interface Open { to: string; press: number; isAsked?: boolean; saying?: string; cut?: string; unread?: number }
/** What [to] says. [item]: what of its they have heard with that, [told]: its questions that they know of then. [hasBegun]: they heard something of it. */
interface Clip { to: string; said: string; /** What is new that it says (Open.saying). */ key?: string; item?: New; told: string[]; hasBegun?: true }
/** What stood on an agent's screen, and that they knew of, from [at] on. */
interface Stood { question: ChiefAgent['question']; at: number }
/** What they said last to an agent here. */
interface Told { at: number; words: string; isNote?: true }
/** It is to be answered. [n]: the agent's newest message then. [p]: theirs, once it stands there. [first]: the first of its that answers them. */
interface Asked { n: number; p?: number; first?: number }

export function openLine({ book, reader, decisions, devices, access, voices: all, tongue, through = async () => undefined, whose = async () => undefined, isTalking = () => false, watchMic = () => () => {}, wrote = () => {}, trace, log, now = Date.now }: LineOptions): Line {
  const news = openNews({ reader, decisions: decisions.all, now }), voices = openVoices(book, all), stop = new AbortController()
  let screen: 'light' | 'live' | 'decisions' | undefined
  let on: Open | undefined
  let press = 0, touchedAt = -Infinity, number = randomInt(2_000_000_000), green = '', isOver = false
  const told = new Map<string, Told>(), asked = new Map<string, Asked>(), clips = new Map<number, Clip>(), versions = new Map<string, { key: string; text: Promise<string> }>(), spoken = new Map<string, Tongue>()
  /** What was not heard to its end. The cable tells that first, and right after it how the talk ended. */
  let stopped: (Clip & { at: number }) | undefined
  /** They have pressed these to speak, and when: what they say there next is theirs, and tells how loud they are from here. */
  const pressed = new Map<string, number>()
  let louds: number[] = []
  /** What they said to each lately, and what each said last on its line. */
  const saidTo = new Map<string, string[]>(), lastSaid = new Map<string, string>()
  const pause: Pause = openPause(through, devices, whose)
  /** They left a line by a swipe, and its end is told after that. */
  let isLeft = false
  /** A Pro that knows no lines: that agent answered a note, and what they say next goes to it. */
  let noted: string | undefined
  let hold: (() => void) | undefined, unwatchMic: (() => void) | undefined
  const iso = (at: number): string => new Date(at).toISOString(), nameOf = (id: string): string => handles(reader.agents()).get(id) ?? 'an agent outside Harness'
  const tongueWith = (to: string): Tongue => spoken.get(to) ?? tongue()

  const read = (): void => {
    book.news('talk', (line: Written) => {
      if (typeof line.loud === 'number' && line.on === book.me) louds = [...louds, line.loud].slice(-LOUDS)
      // Another computer has a time of its own for what they heard there: that message is known by its words, too. Here the time is exact, and the same words asked again are new.
      const heardThen = (at: string, text: unknown): Heard => ({ at, ...(line.on !== book.me && typeof text === 'string' && { text }) })
      if (typeof line.to === 'string') { if (typeof line.upTo === 'string') news.heard(line.to, heardThen(line.upTo, line.words)); if (typeof line.heard === 'string' && line.heard && typeof line.t === 'string') news.called(line.to, line.heard, line.t); return }
      // Chief has put a question of an agent's to them, or told of it: that agent's tile has no news of it.
      for (const id of [line.table, ...(Array.isArray(line.told) ? line.told : [])]) { const d = decisions.all().find((one) => one.id === id); if (d) news.heard(d.agent, heardThen(d.saw?.at ?? d.t, d.saw?.text)) }
    })
    voices.shared()
  }
  const keep = (line: { heard: string; said: string; to: string; loud?: number; upTo?: string; words?: string; told?: string[] }): void => {
    try { book.write('talk', { t: iso(now()), ...line, heard: redact(line.heard), said: redact(line.said) }); wrote() } catch (error) { log(`line: what was said was not kept: ${errorKind(error)}`) }
  }
  const going = (doing: Promise<unknown>): void => void doing.catch((error: unknown) => { if (!isOver) log(`line: something of it failed: ${errorKind(error)}`) })

  const keyOf = ({ agent, of, n, at }: New): string => `${of} ${n} ${at} ${tongueWith(agent)}`
  /** What [item] sounds like: made once, as it comes. '' where it tells them nothing yet. */
  const version = (to: string, item: New, isSoon = false): Promise<string> => {
    const its = tongueWith(to), key = keyOf(item), had = versions.get(to)
    if (had?.key === key) return had.text
    const text = item.of === 'screen' ? Promise.resolve(screenSaid(reader.agent(to) ?? {}, its) || OWN.permission[its]) : saysOf({ text: item.text, asked: told.get(to)?.words, ...(item.failure !== undefined && { failure: item.failure }), tongue: its, isSoon }, access, stop.signal)
    versions.set(to, { key, text })
    return text
  }
  /** What the green ones would say, a few at a time. */
  let making = 0
  const make = (): void => {
    const next = isOver || making >= LANES ? undefined : news.green().map((id) => news.of(id)).find((item) => item !== undefined && versions.get(item.agent)?.key !== keyOf(item))
    if (!next) return
    making++
    const item = next
    void version(item.agent, item, true).then((text) => { if (!text) { news.heard(item.agent, { at: item.at, ...(item.of === 'message' && { n: item.n }) }); soon() } }, () => {}).finally(() => { making--; make() })
    make()
  }
  /** Their last word to it was a moment ago. */
  const isLately = (to: string): boolean => now() - (told.get(to)?.at ?? -Infinity) < LATELY_MS
  /** The green tiles, and what each of them would say. */
  const look = (): void => {
    if (isOver) return
    // How the one they are on looks is the Pro's own until its line is over.
    const ids = news.green().filter((id) => id !== on?.to), sent = ids.join()
    make()
    noteSaid()
    speaksOn()
    if (sent === green) return
    green = sent
    going(devices.news(ids))
  }
  let looks: NodeJS.Timeout | undefined
  const soon = (): void => { looks ??= setTimeout(() => { looks = undefined; look() }, SOON_MS) }
  /** [isPressed]: to speak to it. A green one speaks first. */
  const opens = (to: string, isPressed: boolean): void => {
    hold ??= holdLooks()
    // A call that begins then ends the line: each sentence of it would go to that agent.
    unwatchMic ??= whenTaken(watchMic, false, () => going(devices.over()))
    // They had heard enough of what they cut off with that.
    if (stopped && now() - stopped.at < CUT_MS) wasHeard(stopped)
    stopped = undefined
    if (now() - (told.get(to)?.at ?? -Infinity) > AT_IT_MS) for (const all of [saidTo, lastSaid]) all.delete(to)
    if (isPressed) pressed.set(to, now())
    else pressed.delete(to)
    on = { to, press: ++press, isAsked: !isPressed }
  }
  const closes = (): void => {
    on = undefined
    hold?.()
    unwatchMic?.()
    hold = unwatchMic = undefined
    look()
  }

  /** They heard that, or as much of it as they wanted. */
  /** Since when they know that what they say to an agent waits there. They hear it once, until it has all of that: while it speaks their microphone is shut, and said after each of
   *  their sentences it was a cut, with what they said right behind in no recording (2026-12-30). */
  const waitsSaid = new Map<string, number>()
  const knowsWait = ({ to, said }: Clip): void => { if (WAITS.includes(said)) waitsSaid.set(to, now()) }
  const wasHeard = ({ to, said, item, told }: Clip): void => {
    if (item) news.heard(to, { at: item.at, of: item.of, ...(item.of === 'message' && { n: item.n }) })
    keep({ heard: '', said, to, ...(item && item.of !== 'own' && { upTo: item.at, words: sawOf(item).text }), ...(told.length && { told }) })
  }
  /** [to] says it, where the Pro takes it. [item]: what of its they have heard with that. */
  const say = async (to: string, text: string, { answers, item, key, isNote }: { answers?: string; item?: New; key?: string; isNote?: boolean } = {}): Promise<boolean> => {
    if (!text || isOver) return false
    const id = number = (number % 2_147_483_647) + 1, voice = isNote ? undefined : voices.of(to, reader.agents().filter((agent) => agent.state !== 'gone').map((agent) => agent.id))
    clips.set(id, { to, said: text, ...(key !== undefined && { key }), ...(item && { item }), told: item && item.of !== 'own' ? decisions.all().filter((d) => isOpen(d) && d.agent === to && d.message > 0 && d.message <= (reader.agent(to)?.last ?? 0)).map((d) => d.id) : [] })
    // Of a Pro that knows no lines Chief's own voice says whose words these are.
    const said = isNote ? `${nameOf(to)}: ${text}` : text
    const step = trace({ kind: 'said', title: `${nameOf(to)}: ${text}`, in: text, agent: to, from: [] })
    if (!await devices.say({ id, text: said, ...(!isNote && { to }), ...(voice && { voice }), ...(answers !== undefined && { answers }) })) {
      clips.delete(id)
      trace({ id: step, title: `Not said, so it stays news: ${text}`, code: ['the Pro did not take it: they are elsewhere, or had gone on'] })
      return false
    }
    if (isNote) noted = to
    return true
  }
  /** What was last said of each that they left a note for. */
  const noteSaidOf = new Map<string, string>()
  /** A Pro that knows no lines shows no green: what comes of a note there is said a moment after it, by Chief's own voice. */
  const noteSaid = (): void => {
    for (const [to, { isNote }] of told) {
      const item = isNote && isLately(to) && !isTalking() ? news.of(to) : undefined
      if (!item || noteSaidOf.get(to) === item.at) continue
      noteSaidOf.set(to, item.at)
      going(version(to, item).then(async (text) => { if (text) await say(to, text, { item, isNote: true }); else news.heard(to, { at: item.at }) }))
    }
  }
  /** Those that run in another app, as the reader knows none of them, and have said so: their words arrive, and what they answer is never read here. */
  const outside = new Set<string>()
  /** Where it stands, in a sentence: it was green, and has nothing left that is new. */
  const stands = async (to: string, mine: number): Promise<void> => {
    const agent = reader.agent(to), its = tongueWith(to), last = news.last(to) ?? (await reader.read(to, { limit: 1, by: 'agent' })).at(-1)
    // Of one at work only what it has said of this very turn: what it was done with before is no "still at it".
    const isOld = agent?.state === 'working' && last !== undefined && last.n < Math.max(agent.person, agent.answered)
    const item = news.of(to) ?? (last && !isOld ? { agent: to, at: last.at, text: last.text, n: last.n, of: 'message' as const } : undefined)
    const text = !agent || agent.state === 'stopped' || agent.state === 'gone' ? OWN.resting[its]
      : agent.state === 'asking' ? screenSaid(agent, its) || OWN.permission[its] : [agent.state === 'working' ? OWN.working[its] : '', item ? await version(to, item) : ''].filter(Boolean).join(' ') || OWN.nothing[its]
    if (on?.press === mine) await say(to, text, { ...(item && { item }) })
  }
  /** What the agent of the open line has for them it says by itself, as it comes. The devices wait with it for the end of their words. */
  const speaksOn = (): void => {
    const line = on, item = line && news.of(line.to), key = item && keyOf(item)
    if (!line || line.saying !== undefined || (item && key === line.cut) || (line.unread ?? 0) > UNREAD) return
    const { isAsked } = line
    line.isAsked = false
    if (!item) return void (isAsked && going(stands(line.to, line.press)))
    line.saying = key
    going(version(line.to, item).then(async (text) => {
      if (on !== line) return
      if (text && await say(line.to, text, { item, key })) return
      // It tells them nothing yet; or the devices take it no more, as the line is over.
      if (text) line.cut = key
      else news.heard(line.to, { at: item.at })
      line.saying = undefined
      if (!text && isAsked && !news.of(line.to)) await stands(line.to, line.press)
      else soon()
    }))
  }

  /** As they began to speak to each. Their words answer what stood there then, and nothing that opened since or that it has not said to them yet: on an open line they are told to
   *  begin again behind each pause, and a turn of theirs may have begun before that is told. */
  const stood = new Map<string, Stood[]>()
  const begins = (to: string): void => {
    const all = stood.get(to) ?? [], question = news.asks(to) ? undefined : reader.agent(to)?.question
    if (!all.length || all.at(-1)!.question?.id !== question?.id) stood.set(to, [...all, { question, at: now() }].slice(-STOOD))
  }
  /** Words that an agent did not have yet as they went, or nobody knew: what came of them is told under this id. */
  const underway = new Map<string, string>()
  let reading: { to: string; words: string; odds: Promise<number | undefined> } | undefined
  /** Whose [words] on that line were. Asked as they pause, so that it is there as they are through: the same words once. */
  const oddsOf = (to: string, words: string): Promise<number | undefined> => {
    if (reading?.to !== to || reading.words !== words) {
      const last = lastSaid.get(to)
      reading = { to, words, odds: whose({ heard: words, before: saidTo.get(to) ?? [], ...(last !== undefined && { last }) }, stop.signal).catch(() => undefined) }
    }
    return reading.odds
  }
  /** One after another for each agent: what they said first is there first. */
  const inTurn = <T>(rows: Map<string, Promise<unknown>>, to: string, doing: () => Promise<T>): Promise<T> => {
    const mine = (rows.get(to) ?? Promise.resolve()).then(doing)
    rows.set(to, mine.catch(() => {}))
    return mine
  }
  const known = new Map<string, Promise<unknown>>(), given = new Map<string, Promise<unknown>>()
  /** They are through, or somebody else beside the Pro is: theirs goes to [to], and all else to nobody. */
  const hears = async ({ id, text, loud, ms = 0 }: { id: string; text: string; loud?: number; ms?: number }, to: string): Promise<void> => {
    const words = withoutMachines(text.trim()), ended = now() - ms, answers = stood.get(to)?.findLast(({ at }) => at <= ended)
    // From a Pro that knows no lines: they recorded it for that agent.
    if (noted === to) return words ? await goes({ id, words, answers: { question: reader.agent(to)?.question, at: now() } }, to, true) : await devices.end(true, id)
    pause.over()
    // Words are read late, and by then they may have pressed it again: what was said before that is none behind it.
    const isPressed = words !== '' && (pressed.get(to) ?? Infinity) <= ended && pressed.delete(to), odds = words && !isPressed ? oddsOf(to, words) : undefined
    // "Mhm" is an answer after a question, and else no word for anybody.
    const isNothing = words === '' || (isBareHum(words) && !lastSaid.get(to)?.trim().endsWith('?'))
    const isTheirs = inTurn(known, to, async () => {
      const near = nearer(loud, louds), chance = await odds, is = !isNothing && (isPressed || isForAgent(words, chance, near))
      if (is) saidTo.set(to, [...saidTo.get(to) ?? [], words].slice(-3))
      else if (!isNothing) trace({ kind: 'heard', title: `For somebody else in the room: ${words}`, in: words, code: [`it goes to nobody: its words ${chance === undefined ? 'were not read' : chance.toFixed(1)}, the voice ${near.toFixed(1)}`] })
      if (is && isPressed && loud !== undefined) louds = [...louds, loud].slice(-LOUDS)
      const line = on?.to === to ? on : undefined
      if (line && !isNothing) line.unread = isPressed || chance !== undefined ? 0 : (line.unread ?? 0) + 1
      // As soon as that is known, and not once the agent has them: with it their twenty seconds begin anew, or do not.
      await devices.end((is && (line?.unread ?? 0) <= UNREAD) || undefined, id)
      return is
    })
    await inTurn(given, to, async () => { if (await isTheirs) await goes({ id, words, answers, ...(isPressed && loud !== undefined && { loud }) }, to) })
  }
  /** What they said goes to that agent as it is. What it does not get, or not yet, is news of it. [answers]: what it had asked on its screen. */
  const goes = async ({ id, words, loud, answers }: { id: string; words: string; loud?: number; answers?: Stood }, to: string, isNote = false): Promise<void> => {
    touchedAt = now()
    spoken.set(to, tongueOf(words, tongueWith(to)))
    const agent = reader.agent(to), its = tongueWith(to), step = trace({ kind: 'sent', title: `To ${nameOf(to)}, from LIVE: ${words}`, in: words, agent: to, code: ['word for word, as if typed: no model has seen it'] })
    const question = answers?.question, isAnswer = question !== undefined && !wantsLeave({ question })
    const send = async (said: string, option?: string): ReturnType<Devices['send']> => {
      try {
        // An answer says which question it is to: its computer takes it for that one alone (cable/chiefAnswer.ts).
        const about = isAnswer ? { ...await aboutOf(reader, agent, { screen: { id: question.id, words: askedDigest(question.text, question.options) }, until: answers?.at }), ...(option !== undefined && { option }) } : undefined
        return await devices.send({ agentId: to, text: said, ...(agent?.machine && { machine: agent.machine }), ...(about && { about }) })
      } catch (error) { return { ok: false, reason: errorKind(error) } }
    }
    told.set(to, { at: now(), words, ...(isNote && { isNote }) })
    news.lost(to)
    asked.set(to, { n: agent?.last ?? 0 })
    news.called(to, words, iso(now()))
    keep({ heard: words, said: '', to, ...(loud !== undefined && { loud }) })
    let answer = await send(words)
    // It takes one of its own answers alone: "the blue one" is "Blue", where code is sure of it.
    if (!answer.ok && !answer.unknown && !answer.over && isAnswer) {
      const { text: spoken, options } = question, one = understood({ options, spoken }, bareWords(words))
      if (typeof one === 'object' && one.sure) { news.called(to, options[one.option]!, iso(now())); answer = await send(options[one.option]!, options[one.option]) }
    }
    if (answer.id) underway.set(answer.id, to)
    if (agent?.state === 'asking' || (!answer.ok && !answer.unknown)) news.nowhere(to)
    /** What it says of these words itself. */
    let became: string | undefined
    if (answer.ok) {
      trace({ id: step, title: `${nameOf(to)} has it: ${words}` })
      // It lies behind a draft, or its turn has to end first. Behind a question of its own they hear that, and no more.
      if (answer.held && !(answer.asks && news.asks(to))) became = now() - (waitsSaid.get(to) ?? -Infinity) < WAITS_AGAIN_MS ? undefined : OWN.waits[its]
      else if (!reader.agent(to) && !outside.has(to)) { outside.add(to); became = OWN.outside[its] }
    } else {
      if (!answer.unknown) asked.delete(to)
      trace({ id: step, title: `It did not reach ${nameOf(to)}: ${words}`, code: [answer.reason ?? 'no reason was given'] })
      // What it would take is said again, where it asks for one of a few.
      became = (/takes only one of its own/i.test(answer.reason ?? '') && screenSaid(reader.agent(to) ?? {}, its)) || whyNot(answer, its)
    }
    if (became) news.lost(to, became)
    // The light of a Pro that knows no lines thinks about these words, and what became of them is its answer.
    const item = became && isNote ? news.of(to) : undefined
    if (item) noteSaidOf.set(to, item.at)
    look()
    if (isNote && (!item || !await say(to, item.text, { answers: id, item, isNote }))) await devices.end(true, id)
  }

  const changed = (change: ChiefChange): void => {
    news.change(change)
    const { agent, messages, ended, older } = change, isThere = news.stands(agent.id)
    // They have typed to it since, and see at the computer what it answers.
    if (isThere === undefined) asked.delete(agent.id)
    const was = asked.get(agent.id)
    if (was && !older) {
      // Their words stand in its conversation now: what it writes from there on answers them, also in the middle of a turn. What was there before may be of words they typed.
      if (was.p === undefined && isThere && agent.person > was.n) { was.p = agent.person; was.first = undefined }
      const from = was.p ?? (ended ? was.n : Infinity), newest = ended ? news.last(agent.id) : undefined
      const first = was.first === undefined ? messages.find((one) => one.from === 'agent' && one.n > from && !saysNothingYet(one.text)) : undefined
      if (first) {
        was.first = first.n
        // One that is read as its turn is over, with all of it at once: what it ended with is its answer, and not how it began.
        news.answers(agent.id, newest && newest.n > from && !saysNothingYet(newest.text) ? newest : first)
      }
      // What it writes in a turn that others begin is no answer to them.
      if (ended && isThere && ((newest && newest.n > from) || ((agent.state === 'asking' || agent.state === 'failed') && news.of(agent.id)))) asked.delete(agent.id)
    }
    soon()
  }
  const unfollow = reader.follow(changed), looking = setInterval(() => { if (on && now() - touchedAt > LEFT_MS) closes(); else look() }, LOOK_MS)
  read()
  going(news.begin().then(look))
  /** How often each green one was read anew, and for what. */
  const reads = new Map<string, { of: number; n: number }>()
  const atWork = setInterval(() => {
    for (const id of new Set([...asked.keys(), ...green.split(',').filter(Boolean)])) {
      if (reader.agent(id)?.state !== 'working') continue
      if (!asked.has(id) || !isLately(id)) {
        const item = news.of(id), was = reads.get(id), n = item && was?.of === item.n ? was.n + 1 : 1
        if (!item || n > READS) continue
        reads.set(id, { of: item.n, n })
      }
      // Reading it tells of what is new: that comes as any change of its does.
      going(reader.read(id, { limit: 1 }))
    }
    // What an agent wants leave for is told by nothing but that no question comes.
    if (reader.agents().some(({ id, state }) => state === 'asking' && !green.includes(id) && news.of(id))) look()
  }, AT_WORK_MS)

  return {
    takes(line) {
      if ('screen' in line) {
        // As the stream opens it says where it is: that is no touch of theirs.
        if (screen !== undefined && screen !== line.screen) touchedAt = now()
        screen = line.screen
        if (screen !== 'live' && on) {
          closes()
          isLeft = true
        }
        return true
      }
      if ('note' in line) {
        const { to, text } = line.note
        touchedAt = now()
        told.set(to, { at: now(), words: text, isNote: true })
        asked.set(to, { n: reader.agent(to)?.last ?? 0 })
        news.called(to, text, iso(now()))
        spoken.set(to, tongueOf(text, tongueWith(to)))
        keep({ heard: text, said: '', to })
        return true
      }
      if ('touch' in line && 'to' in line) {
        const { to } = line
        screen = 'live'
        touchedAt = now()
        opens(to, line.touch === 'talk')
        begins(to)
        look()
        return true
      }
      if ('heard' in line) {
        const to = line.heard.to ?? noted
        if (to === undefined) return false
        going(hears(line.heard, to))
        return true
      }
      if ('sent' in line) {
        const { id, ok, reason } = line.sent, to = underway.get(id)
        if (to === undefined) return false
        underway.delete(id)
        // They are there, and wait no more.
        if (![...underway.values()].includes(to)) waitsSaid.delete(to)
        if (ok) { if (WAITS.includes(news.of(to)?.text ?? '')) news.lost(to) }
        else { asked.delete(to); news.nowhere(to); news.lost(to, whyNot({ reason }, tongueWith(to))) }
        look()
        return true
      }
      if ('said' in line) {
        const clip = clips.get(line.said.id)
        if (!clip) return false
        clips.delete(line.said.id)
        if (line.said.ok) { knowsWait(clip); wasHeard(clip) }
        // One whose voice had not begun yet they have heard nothing of.
        stopped = line.said.ok || !clip.hasBegun ? undefined : { ...clip, at: now() }
        if (on && clip.key !== undefined && on.saying === clip.key) Object.assign(on, { cut: line.said.ok ? undefined : clip.key, saying: undefined })
        look()
        return true
      }
      if ('speaks' in line) {
        const clip = clips.get(line.speaks.id)
        if (!clip) return false
        clip.hasBegun = true
        knowsWait(clip)
        lastSaid.set(clip.to, clip.said)
        return true
      }
      if ('touch' in line) {
        noted = undefined
        isLeft = false
        // The light, or a row of DECISIONS: they are with Chief then.
        if (on && ('decision' in line || line.touch === 'talk')) closes()
        if (!on) return false
        touchedAt = now()
        return true
      }
      if ('over' in line) {
        noted = undefined
        // Cut off by a touch of theirs, they had heard enough of it. One that the voice failed stays news.
        if (line.over === 'tap' && stopped) wasHeard(stopped)
        stopped = undefined
        // It is LIVE's still, and no end of a talk with Chief: one that they tap shut has him silent for ten minutes.
        const wasLeft = isLeft
        isLeft = false
        if (!on) {
          look()
          return wasLeft
        }
        closes()
        return true
      }
      if ('perhaps' in line && line.perhaps.to !== undefined) {
        const { id, text, to } = line.perhaps, said = withoutMachines(text.trim()), last = lastSaid.get(to)
        if (!said) return true
        pause.at(id, { said, isOnLine: true, talk: { past: [], ...(last !== undefined && { before: { text: last, ago: 0 } }) } }, line.perhaps.silentMs)
        if (!pressed.has(to)) void oddsOf(to, said).then((odds) => {
          // Their time is over: a colleague at the desk holds the line no longer than to here. With nothing read it goes on.
          if (line.perhaps.late && odds !== undefined && !isForAgent(said, odds, nearer(line.perhaps.loud, louds))) return devices.room(id)
        }).catch(() => {})
        return true
      }
      if ('aside' in line && line.aside.to !== undefined) { pause.aside(line.aside); return true }
      if (on && 'speaking' in line && line.speaking) begins(on.to)
      // They speak on a line: Chief thinks nothing about it.
      return on !== undefined && ('speaking' in line || 'perhaps' in line)
    },
    isBusy: () => on !== undefined || (screen === 'live' && now() - touchedAt < AT_IT_MS),
    hasHeard: news.hasHeard,
    shared: () => { read(); look() },
    look,
    async close() {
      isOver = true
      stop.abort()
      pause.over()
      unfollow()
      clearInterval(looking)
      clearInterval(atWork)
      clearTimeout(looks)
      hold?.()
      unwatchMic?.()
      hold = unwatchMic = undefined
    },
  }
}
