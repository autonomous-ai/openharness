/**
 * LIVE: voice notes between the person and their agents (devices/harness-pro/docs/live-talk.md). A press on a key records a note, and what they said goes to that agent, word for
 * word, with nobody asking back. What an agent has for them turns its key green, and a press on that says it, in its own voice. Nothing speaks by itself, and no microphone opens
 * by itself. Chief begins nothing meanwhile.
 *
 * Whom a note is for is the key they pressed, always, and no model is asked anything about it.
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
import { tongueOf, understood, type Tongue } from '../heard.js'
import { handles } from '../names.js'
import { whenTaken } from '../microphone.js'
import { asHeard } from '../pronouns.js'
import type { LookAccess } from '../reason.js'
import { openNews, type Heard, type New } from './news.js'
import { isKeptThere } from '../notAloud.js'
import { OWN, saysNothingYet, saysOf, screenSaid, wantsLeave, whyNot } from './says.js'
import { openVoices } from './voices.js'
import { type HeardThere, isTheirs } from './whose.js'

/** So long after their last word to it an agent's answer is waited for: one at work is read anew, and to a note of a Pro that shows no green it is spoken. */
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
/** What an agent had asked is known for so many changes of it: words are read late, and by then it may ask the next. */
const STOOD = 4
/** The words of so many green tiles are made at once: they are ready before a press. */
const LANES = 2
export interface LineOptions {
  /** On Chief's folder, and nobody else's: what is read of it here is read by no other. */
  book: Book
  reader: Reader
  decisions: Pick<Decisions, 'all'>
  devices: Pick<Devices, 'say' | 'send' | 'news' | 'keys' | 'over'>
  /** The model of the talk. */
  access: LookAccess
  voices: readonly string[]
  /** The language they speak, before they have said a word here. */
  tongue: () => Tongue
  /** The odds that words were for that agent, and not for somebody in the room (whose.ts). */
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

/** What [to] says. [item]: what of its they have heard with that, [told]: its questions that they know of then. */
interface Clip { to: string; said: string; item?: New; told: string[] }
/** What stood on an agent's screen, and that they knew of, from [at] on. */
interface Stood { question: ChiefAgent['question']; at: number }
/** What they said last to an agent here. */
interface Told { at: number; words: string; isNote?: true }
/** It is to be answered. [n]: the agent's newest message then. [p]: theirs, once it stands there. [first]: the first of its that answers them. */
interface Asked { n: number; p?: number; first?: number }

export function openLine({ book, reader, decisions, devices, access, voices: all, tongue, whose = async () => undefined, isTalking = () => false, watchMic = () => () => {}, wrote = () => {}, trace, log, now = Date.now }: LineOptions): Line {
  const news = openNews({ reader, decisions: decisions.all, now }), voices = openVoices(book, all), stop = new AbortController()
  let screen: 'light' | 'live' | 'decisions' | undefined
  let unwatchMic: (() => void) | undefined
  let press = 0, touchedAt = -Infinity, number = randomInt(2_000_000_000), green = '', order = '', isOver = false
  const told = new Map<string, Told>(), asked = new Map<string, Asked>(), clips = new Map<number, Clip>(), versions = new Map<string, { key: string; text: Promise<string> }>(), spoken = new Map<string, Tongue>()
  /** What they heard last of each. */
  const lastSaid = new Map<string, string>()
  /** When they last had to do with each here: a note to it, or something of its that they heard. */
  const lastAt = new Map<string, string>()
  const iso = (at: number): string => new Date(at).toISOString(), nameOf = (id: string): string => handles(reader.agents()).get(id) ?? news.nameOf(id) ?? 'an agent of another app'
  const tongueWith = (to: string): Tongue => spoken.get(to) ?? tongue()

  const read = (): void => {
    book.news('talk', (line: Written) => {
      // Another computer has a time of its own for what they heard there: that message is known by its words, too. Here the time is exact, and the same words asked again are new.
      const heardThen = (at: string, text: unknown): Heard => ({ at, ...(line.on !== book.me && typeof text === 'string' && { text }) })
      if (typeof line.to === 'string') {
        if (typeof line.t === 'string' && line.t > (lastAt.get(line.to) ?? '')) lastAt.set(line.to, line.t)
        if (typeof line.upTo === 'string') news.heard(line.to, heardThen(line.upTo, line.words))
        if (typeof line.heard === 'string' && line.heard && typeof line.t === 'string') news.called(line.to, line.heard, line.t)
        return
      }
      // Chief has put a question of an agent's to them, or told of it: that agent's tile has no news of it.
      for (const id of [line.table, ...(Array.isArray(line.told) ? line.told : [])]) { const d = decisions.all().find((one) => one.id === id); if (d) news.heard(d.agent, heardThen(d.saw?.at ?? d.t, d.saw?.text)) }
    })
    voices.shared()
  }
  const keep = (line: { heard: string; said: string; to: string; loud?: number; upTo?: string; words?: string; told?: string[] }): void => {
    lastAt.set(line.to, iso(now()))
    try { book.write('talk', { t: iso(now()), ...line, heard: redact(line.heard), said: redact(line.said) }); wrote() } catch (error) { log(`line: what was said was not kept: ${errorKind(error)}`) }
  }
  const going = (doing: Promise<unknown>): void => void doing.catch((error: unknown) => { if (!isOver) log(`line: something of it failed: ${errorKind(error)}`) })

  const keyOf = ({ agent, of, n, at }: New): string => `${of} ${n} ${at} ${tongueWith(agent)}`
  /** What [item] sounds like: made once, as it comes. '' where it tells them nothing yet. */
  const version = (to: string, item: New, isSoon = false): Promise<string> => {
    const its = tongueWith(to), key = keyOf(item), had = versions.get(to)
    if (had?.key === key) return had.text
    const text = item.of === 'screen' ? Promise.resolve(screenSaid(reader.agent(to) ?? {}, its) || OWN.permission[its]) : (item.failure === undefined ? isKeptThere(reader, item.agent, item.n, item.text) : Promise.resolve(false)).then((isKept) => isKept ? OWN.kept[its] : saysOf({ text: item.text, asked: told.get(to)?.words, ...(item.failure !== undefined && { failure: item.failure }), tongue: its, isSoon }, access, stop.signal))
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
  /** How the keys stand that are not green: whom they had to do with last, first. Those they typed to count as those they spoke to. */
  const orders = (): void => {
    const at = new Map(lastAt)
    for (const { id, personAt, state } of reader.agents()) if (state === 'gone') at.delete(id); else if (personAt > (at.get(id) ?? '')) at.set(id, personAt)
    const ids = [...at].sort(([, a], [, b]) => (a > b ? -1 : 1)).map(([id]) => id), sent = ids.join()
    if (sent === order) return
    order = sent
    going(devices.keys(ids))
  }
  /** The green keys, and what each of them would say. [isAsked]: told also where they are the same, as one was pressed that has nothing. */
  const look = (isAsked = false): void => {
    if (isOver) return
    const ids = news.green(), sent = ids.join()
    make()
    noteSaid()
    orders()
    if (sent === green && !isAsked) return
    green = sent
    going(devices.news(ids))
  }
  let looks: NodeJS.Timeout | undefined
  const soon = (): void => { looks ??= setTimeout(() => { looks = undefined; look() }, SOON_MS) }
  /** Since when they know that what they say to an agent waits there: they hear it once, until it has all of that. */
  const waitsSaid = new Map<string, number>()
  const knowsWait = ({ to, said }: Clip): void => { if (WAITS.includes(said)) waitsSaid.set(to, now()) }
  /** They heard that, or as much of it as they wanted. */
  const wasHeard = ({ to, said, item, told }: Clip): void => {
    lastSaid.set(to, said)
    if (item) news.heard(to, { at: item.at, of: item.of, ...(item.of === 'message' && { n: item.n }) })
    keep({ heard: '', said, to, ...(item && item.of !== 'own' && { upTo: item.at, words: sawOf(item).text }), ...(told.length && { told }) })
  }
  /** [to] says it, where the Pro takes it. [item]: what of its they have heard with that. */
  const say = async (to: string, text: string, { item, isNote }: { item?: New; isNote?: boolean } = {}): Promise<boolean> => {
    if (!text || isOver) return false
    const id = number = (number % 2_147_483_647) + 1, voice = isNote ? undefined : voices.of(to, reader.agents().filter((agent) => agent.state !== 'gone').map((agent) => agent.id))
    clips.set(id, { to, said: text, ...(item && { item }), told: item && item.of !== 'own' ? decisions.all().filter((d) => isOpen(d) && d.agent === to && d.message > 0 && d.message <= (reader.agent(to)?.last ?? 0)).map((d) => d.id) : [] })
    // Of a Pro that knows no lines Chief's own voice says whose words these are.
    const its = asHeard(text), said = isNote ? `${nameOf(to)}: ${its}` : its
    const step = trace({ kind: 'said', title: `${nameOf(to)}: ${text}`, in: text, agent: to, from: [] })
    if (!await devices.say({ id, text: said, ...(!isNote && { to, ends: true as const }), ...(voice && { voice }) })) {
      clips.delete(id)
      trace({ id: step, title: `Not said, so it stays news: ${text}`, code: ['the Pro did not take it: they had gone on'] })
      return false
    }
    return true
  }
  /** What was last said of each that they left a note for. */
  const noteSaidOf = new Map<string, string>()
  /** A Pro with an older image shows no green: what comes of a note there is said a moment after it, by Chief's own voice. */
  const noteSaid = (): void => {
    for (const [to, { isNote }] of told) {
      const item = isNote && isLately(to) && !isTalking() ? news.of(to) : undefined
      if (!item || noteSaidOf.get(to) === item.at) continue
      noteSaidOf.set(to, item.at)
      going(version(to, item).then(async (text) => { if (text) await say(to, text, { item, isNote: true }); else news.heard(to, { at: item.at }) }))
    }
  }
  /** They pressed a green key: what is new there is said, and nothing where there is nothing after all. */
  const says = async (to: string): Promise<void> => {
    const mine = press
    for (let item = news.of(to); item !== undefined; item = news.of(to)) {
      const text = await version(to, item)
      if (press !== mine) return
      if (text) return void await say(to, text, { item })
      news.heard(to, { at: item.at, ...(item.of === 'message' && { n: item.n }) })
    }
    look(true)
  }

  /** As they began a note for each. It answers what stood there then, and nothing that opened since or that it has not said to them yet. */
  const stood = new Map<string, Stood[]>()
  const begins = (to: string): void => {
    const all = stood.get(to) ?? [], question = news.asks(to) ? undefined : reader.agent(to)?.question
    if (!all.length || all.at(-1)!.question?.id !== question?.id) stood.set(to, [...all, { question, at: now() }].slice(-STOOD))
  }
  /** Words that an agent did not have yet as they went, or nobody knew: what came of them is told under this id. */
  const underway = new Map<string, string>()
  /** One after another for each agent: what they said first is there first. */
  const inTurn = <T>(rows: Map<string, Promise<unknown>>, to: string, doing: () => Promise<T>): Promise<T> => {
    const mine = (rows.get(to) ?? Promise.resolve()).then(doing)
    rows.set(to, mine.catch(() => {}))
    return mine
  }
  const given = new Map<string, Promise<unknown>>()
  /** A note is over: it goes to [to], or they hear that nothing of it was made out. */
  const hears = async ({ id, text, loud, ms = 0, isLeft }: { id: string; text: string; loud?: number; ms?: number; isLeft?: true }, to: string): Promise<void> => {
    const words = text.trim(), ended = now() - ms, answers = stood.get(to)?.findLast(({ at }) => at <= ended)
    if (!words) { news.lost(to, OWN.unheard[tongueWith(to)]); return look() }
    // Nobody ended it: a song, or a colleague, may be all that is in it. In doubt it goes, as they pressed for that agent.
    const before = told.get(to)?.words, last = lastSaid.get(to)
    const odds = isLeft && whose({ heard: words, before: before === undefined ? [] : [before], ...(last !== undefined && { last }) }, stop.signal).catch(() => undefined)
    await inTurn(given, to, async () => {
      const chance = await odds
      if (typeof chance === 'number' && !isTheirs(chance)) return void trace({ kind: 'heard', title: `For somebody else in the room: ${words}`, in: words, code: [`nobody ended that note, and it goes to nobody: ${chance.toFixed(1)}`] })
      await goes({ id, words, answers, ...(loud !== undefined && { loud }) }, to)
    })
  }
  /** What they said goes to that agent as it is. What it does not get, or not yet, is news of it. [answers]: what it had asked on its screen. */
  const goes = async ({ id, words, loud, answers }: { id: string; words: string; loud?: number; answers?: Stood }, to: string): Promise<void> => {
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
    told.set(to, { at: now(), words })
    news.lost(to)
    asked.set(to, { n: agent?.last ?? 0 })
    news.called(to, words, iso(now()))
    keep({ heard: words, said: '', to, ...(loud !== undefined && { loud }) })
    orders()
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
    } else {
      if (!answer.unknown) asked.delete(to)
      trace({ id: step, title: `It did not reach ${nameOf(to)}: ${words}`, code: [answer.reason ?? 'no reason was given'] })
      // What it would take is said again, where it asks for one of a few.
      became = (/takes only one of its own/i.test(answer.reason ?? '') && screenSaid(reader.agent(to) ?? {}, its)) || whyNot(answer, its, !reader.agent(to))
    }
    if (became) news.lost(to, became)
    look()
  }

  /** That their words wait there is news no more, and stood before its answer to them. */
  const waitsNoMore = (to: string): void => { if (WAITS.includes(news.of(to)?.text ?? '')) news.lost(to) }

  const changed = (change: ChiefChange): void => {
    news.change(change)
    const { agent, messages, ended, older } = change, isThere = news.stands(agent.id)
    // They have typed to it since, and see at the computer what it answers.
    if (isThere === undefined) asked.delete(agent.id)
    const was = asked.get(agent.id)
    if (was && !older) {
      // Their words stand in its conversation now: what it writes from there on answers them, also in the middle of a turn. What was there before may be of words they typed.
      if (was.p === undefined && isThere && agent.person > was.n) { was.p = agent.person; was.first = undefined; waitsNoMore(agent.id) }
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
  const unfollow = reader.follow(changed), looking = setInterval(() => look(), LOOK_MS)
  read()
  going(news.begin().then(() => look()))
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
      if ('recorded' in line) {
        unwatchMic?.()
        unwatchMic = undefined
        return true
      }
      if ('outside' in line) {
        const { agent, ...its } = line.outside
        news.apart(agent, { ...its, name: redact(its.name), text: redact(its.text) })
        look()
        return true
      }
      if ('touch' in line && 'to' in line) {
        const { to } = line
        screen = 'live'
        touchedAt = now()
        press++
        // An app that takes the microphone from here on, as a call does, has what they say then.
        unwatchMic?.()
        unwatchMic = line.touch === 'talk' ? whenTaken(watchMic, false, () => going(devices.over())) : undefined
        if (line.touch === 'talk') begins(to)
        else going(says(to))
        return true
      }
      if ('heard' in line) {
        const { to } = line.heard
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
        if (ok) waitsNoMore(to)
        else { asked.delete(to); news.nowhere(to); news.lost(to, whyNot({ reason }, tongueWith(to), !reader.agent(to))) }
        look()
        return true
      }
      if ('said' in line) {
        const clip = clips.get(line.said.id)
        if (!clip) return false
        clips.delete(line.said.id)
        if (line.said.ok) { knowsWait(clip); wasHeard(clip) }
        look()
        return true
      }
      if ('speaks' in line) {
        const clip = clips.get(line.speaks.id)
        if (!clip) return false
        knowsWait(clip)
        return true
      }
      return false
    },
    isBusy: () => screen === 'live' && now() - touchedAt < AT_IT_MS,
    hasHeard: news.hasHeard,
    shared: () => { read(); look() },
    look: () => look(),
    async close() {
      isOver = true
      stop.abort()
      unwatchMic?.()
      unfollow()
      clearInterval(looking)
      clearInterval(atWork)
      clearTimeout(looks)
    },
  }
}
