/**
 * LIVE: a desk phone for the person's agents (devices/harness-pro/docs/live-talk.md). A press on a tile opens the line to that agent, and a second one sends what they
 * said to it, word for word, with no model in between and nobody asking back. Whatever an agent has for them turns its tile green, and a press on that says it, in its own
 * voice: nothing here speaks by itself.
 *
 * Whom words are for is the tile they pressed, always, and the two presses say that they are theirs. Chief itself begins nothing meanwhile.
 */
import { randomInt } from 'node:crypto'
import { errorKind } from '../../../lib/log.js'
import { redact } from '../../listen/redact.js'
import type { Book, Line as Written } from '../../shared/book.js'
import { sawOf } from '../../shared/saw.js'
import type { ChiefChange, ChiefLine, ChiefMessage, Devices, Log, Reader, Trace } from '../../types.js'
import { isOpen } from '../check.js'
import type { Decisions } from '../decisions.js'
import { bareWords } from '../lead.js'
import { tongueOf, understood, type Tongue } from '../heard.js'
import { handles } from '../names.js'
import { holdLooks, type LookAccess } from '../reason.js'
import { withoutMachines } from '../room.js'
import { openNews, type Heard, type New } from './news.js'
import { OWN, saysNothingYet, saysOf, screenSaid, wantsLeave, whyNot } from './says.js'
import { openVoices } from './voices.js'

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
/** A line that nobody closed, as its Pro is gone without a word. */
const LEFT_MS = 5 * 60_000
/** The words of so many green tiles are made at once: they are ready before a press. */
const LANES = 2

export interface LineOptions {
  /** On Chief's folder, and nobody else's: what is read of it here is read by no other. */
  book: Book
  reader: Reader
  decisions: Pick<Decisions, 'all'>
  devices: Pick<Devices, 'say' | 'send' | 'end' | 'news'>
  /** The model of the talk. */
  access: LookAccess
  voices: readonly string[]
  /** The language they speak, before they have said a word here. */
  tongue: () => Tongue
  /** They talk with Chief. */
  isTalking?: () => boolean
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
  hasHeard(agent: string, message: Pick<ChiefMessage, 'at' | 'text'>): boolean
  /** Another computer's lines are in the files. */
  shared(): void
  /** What agents have for them may be another. */
  look(): void
  close(): Promise<void>
}

/** One turn on a line, from a press to its end: what they say to [to], or what it says. */
interface Turn { to: string; press: number }
/** What [to] says. [upTo]: the message of its that they have heard with that, [told]: its questions that they know of then. [hasBegun]: they heard something of it. */
interface Clip { to: string; said: string; upTo?: Pick<ChiefMessage, 'at' | 'text'>; told: string[]; hasBegun?: true }
/** What they said last to an agent here. */
interface Told { at: number; words: string; isNote?: true }
/** It is to be answered. [n]: the agent's newest message then. [p]: theirs, once it stands there. [first]: the first of its that answers them. */
interface Asked { n: number; p?: number; first?: number }

export function openLine({ book, reader, decisions, devices, access, voices: all, tongue, isTalking = () => false, wrote = () => {}, trace, log, now = Date.now }: LineOptions): Line {
  const news = openNews({ reader, decisions: decisions.all, now }), voices = openVoices(book, all), stop = new AbortController()
  let screen: 'light' | 'live' | 'decisions' | undefined
  /** The turn that is on. */
  let on: Turn | undefined
  let press = 0, touchedAt = -Infinity, number = randomInt(2_000_000_000), green = '', isOver = false
  const told = new Map<string, Told>(), asked = new Map<string, Asked>(), clips = new Map<number, Clip>(), versions = new Map<string, { key: string; text: Promise<string> }>(), spoken = new Map<string, Tongue>()
  /** What was not heard to its end. The cable tells that first, and right after it how the talk ended. */
  let stopped: Clip | undefined
  /** They left a line by a swipe, and its end is told after that. */
  let isLeft = false
  /** A Pro that knows no lines: that agent answered a note, and what they say next goes to it. */
  let noted: string | undefined
  let hold: (() => void) | undefined
  const iso = (at: number): string => new Date(at).toISOString(), nameOf = (id: string): string => handles(reader.agents()).get(id) ?? 'an agent outside Harness'
  const tongueWith = (to: string): Tongue => spoken.get(to) ?? tongue()

  const read = (): void => {
    book.news('talk', (line: Written) => {
      // Another computer has a time of its own for what they heard there: that message is known by its words, too. Here the time is exact, and the same words asked again are new.
      const heardThen = (at: string, text: unknown): Heard => ({ at, ...(line.on !== book.me && typeof text === 'string' && { text }) })
      if (typeof line.to === 'string') { if (typeof line.upTo === 'string') news.heard(line.to, heardThen(line.upTo, line.words)); if (typeof line.heard === 'string' && line.heard && typeof line.t === 'string') news.called(line.to, line.heard, line.t); return }
      // Chief has put a question of an agent's to them, or told of it: that agent's tile has no news of it.
      for (const id of [line.table, ...(Array.isArray(line.told) ? line.told : [])]) { const d = decisions.all().find((one) => one.id === id); if (d) news.heard(d.agent, heardThen(d.saw?.at ?? d.t, d.saw?.text)) }
    })
    voices.shared()
  }
  const keep = (line: { heard: string; said: string; to: string; upTo?: string; words?: string; told?: string[] }): void => {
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
    void version(item.agent, item, true).then((text) => { if (!text) { news.heard(item.agent, { at: item.at }); soon() } }, () => {}).finally(() => { making--; make() })
    make()
  }
  /** Their last word to it was a moment ago. */
  const isLately = (to: string): boolean => now() - (told.get(to)?.at ?? -Infinity) < LATELY_MS
  /** The green tiles, and what each of them would say. */
  const look = (): void => {
    if (isOver) return
    // How the one they are on looks is the Pro's own until its turn is over.
    const ids = news.green().filter((id) => id !== on?.to), sent = ids.join()
    make()
    noteSaid()
    if (sent === green) return
    green = sent
    going(devices.news(ids))
  }
  let looks: NodeJS.Timeout | undefined
  const soon = (): void => { looks ??= setTimeout(() => { looks = undefined; look() }, SOON_MS) }
  const opens = (to: string): number => {
    hold ??= holdLooks()
    on = { to, press: ++press }
    return press
  }
  const closes = (): void => {
    on = undefined
    hold?.()
    hold = undefined
    look()
  }

  /** They heard that, or as much of it as they wanted. */
  const wasHeard = ({ to, said, upTo, told }: Clip): void => {
    if (upTo) news.heard(to, { at: upTo.at })
    keep({ heard: '', said, to, ...(upTo && { upTo: upTo.at, words: sawOf(upTo).text }), ...(told.length && { told }) })
  }
  /** [to] says it, where the Pro takes it. [upTo]: what of its they have heard with that. */
  const say = async (to: string, text: string, { answers, upTo, isNote }: { answers?: string; upTo?: Pick<ChiefMessage, 'at' | 'text'>; isNote?: boolean } = {}): Promise<boolean> => {
    if (!text || isOver) return false
    const id = number = (number % 2_147_483_647) + 1, voice = isNote ? undefined : voices.of(to, reader.agents().filter((agent) => agent.state !== 'gone').map((agent) => agent.id))
    clips.set(id, { to, said: text, ...(upTo && { upTo }), told: upTo ? decisions.all().filter((d) => isOpen(d) && d.agent === to && d.message > 0 && d.message <= (reader.agent(to)?.last ?? 0)).map((d) => d.id) : [] })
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
      going(version(to, item).then(async (text) => { if (text) await say(to, text, { upTo: item, isNote: true }); else news.heard(to, { at: item.at }) }))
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
    if (on?.press === mine) await say(to, text, item && { upTo: item })
  }
  /** It was green: what is new. */
  const tells = async (to: string, mine: number): Promise<void> => {
    const item = news.of(to), text = item && await version(to, item)
    if (on?.press !== mine) return
    if (item && text) await say(to, text, { upTo: item })
    else await stands(to, mine)
  }

  /** Words that an agent did not have yet as they went, or nobody knew: what came of them is told under this id. */
  const underway = new Map<string, string>()
  /** What they said goes to that agent as it is. What it does not get, or not yet, is news of it. */
  const goes = async ({ id, text }: { id: string; text: string }, to: string): Promise<void> => {
    const words = withoutMachines(text.trim()), isNote = noted === to
    if (!words) return await devices.end(isNote || undefined, id)
    touchedAt = now()
    spoken.set(to, tongueOf(words, tongueWith(to)))
    const agent = reader.agent(to), its = tongueWith(to), step = trace({ kind: 'sent', title: `To ${nameOf(to)}, from LIVE: ${words}`, in: words, agent: to, code: ['word for word, as if typed: no model has seen it'] })
    const send = (said: string): ReturnType<Devices['send']> => devices.send({ agentId: to, text: said, ...(agent?.machine && { machine: agent.machine }) }).catch((error: unknown) => ({ ok: false, reason: errorKind(error) }))
    told.set(to, { at: now(), words, ...(isNote && { isNote }) })
    news.lost(to)
    asked.set(to, { n: agent?.last ?? 0 })
    news.called(to, words, iso(now()))
    keep({ heard: words, said: '', to })
    let answer = await send(words)
    // It takes one of its own answers alone: "the blue one" is "Blue", where code is sure of it.
    if (!answer.ok && !answer.unknown && agent?.question && !wantsLeave(agent)) {
      const { text: spoken, options } = agent.question, one = understood({ options, spoken }, bareWords(words))
      if (typeof one === 'object' && one.sure) { news.called(to, options[one.option]!, iso(now())); answer = await send(options[one.option]!) }
    }
    if (answer.id) underway.set(answer.id, to)
    if (agent?.state === 'asking' || (!answer.ok && !answer.unknown)) news.nowhere(to)
    /** What it says of these words itself. */
    let became: string | undefined
    if (answer.ok) {
      trace({ id: step, title: `${nameOf(to)} has it: ${words}` })
      // It lies behind a draft, or its turn has to end first.
      if (answer.held) became = OWN.waits[its]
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
    if (!item || !await say(to, item.text, { answers: id, upTo: item, isNote })) await devices.end(isNote || undefined, id)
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
        const mine = opens(to)
        look()
        if (line.touch === 'next') going(tells(to, mine))
        return true
      }
      if ('heard' in line) {
        const to = line.heard.to ?? noted
        if (to === undefined) return false
        going(goes(line.heard, to))
        return true
      }
      if ('sent' in line) {
        const { id, ok, reason } = line.sent, to = underway.get(id)
        if (to === undefined) return false
        underway.delete(id)
        // They are there, and wait no more.
        if (ok) { if (WAITS.includes(news.of(to)?.text ?? '')) news.lost(to) }
        else { asked.delete(to); news.nowhere(to); news.lost(to, whyNot({ reason }, tongueWith(to))) }
        look()
        return true
      }
      if ('said' in line) {
        const clip = clips.get(line.said.id)
        if (!clip) return false
        clips.delete(line.said.id)
        if (line.said.ok) wasHeard(clip)
        // One whose voice had not begun yet they have heard nothing of.
        stopped = line.said.ok || !clip.hasBegun ? undefined : clip
        look()
        return true
      }
      if ('speaks' in line) {
        const clip = clips.get(line.speaks.id)
        if (clip) clip.hasBegun = true
        return clip !== undefined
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
        if (!on) return wasLeft
        closes()
        return true
      }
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
      unfollow()
      clearInterval(looking)
      clearInterval(atWork)
      clearTimeout(looks)
      hold?.()
      hold = undefined
    },
  }
}
