/**
 * LIVE: a desk phone for the person's agents (devices/harness-pro/docs/live-talk.md). A press on a tile opens the line to that agent. What they say goes to it word for
 * word, with no model in between and nobody asking back, and its answer is spoken in its own voice while they are on that line. Else it is news: its tile is green.
 *
 * Whom words are for is the tile they pressed, always. Chief itself begins nothing meanwhile.
 */
import { randomInt } from 'node:crypto'
import { errorKind } from '../../../lib/log.js'
import { redact } from '../../listen/redact.js'
import type { Book, Line as Written } from '../../shared/book.js'
import type { ChiefChange, ChiefLine, Devices, Log, Reader, Trace } from '../../types.js'
import { alike, isOpen } from '../check.js'
import type { Decisions } from '../decisions.js'
import { bareWords } from '../lead.js'
import { isYesOrNo, offers, tongueOf, understood, type Tongue } from '../heard.js'
import { handles } from '../names.js'
import { holdLooks, type LookAccess } from '../reason.js'
import { withoutMachines } from '../room.js'
import { nearer, openRoom, type Overheard } from '../toWhom.js'
import { openNews, type New } from './news.js'
import { OWN, saysNothingYet, saysOf, screenSaid, wantsLeave, whyNot } from './says.js'
import { openVoices } from './voices.js'

/** Its answer opens the line again by itself for so long after their last word to it. */
const AGAIN_MS = 60_000
/** They are at LIVE for so long after they touched it or spoke there: Chief begins nothing. */
const AT_IT_MS = 10 * 60_000
/** A clip that ends within this after a touch was cut off by it: they had heard what they wanted. */
const CUT_MS = 1_500
/** What is new grows old with nobody writing anything. */
const LOOK_MS = 60_000
/** An agent at work is read anew so often, while they wait on its line for its answer, and where its tile is green: they may have written to it since, which
 *  stands in its conversation before its turn is over. So many times, for each thing that is new of it. */
const AT_WORK_MS = 1_500, READS = 5
/** So many of their first words tell how loud they are. For so long a second time tells whose words were held back, and so much of them is said again then. */
const LOUDS = 8, HELD_MS = 20_000, SAME = 0.7
/** What agents write together is looked at together. */
const SOON_MS = 5
/** A line that nobody closed, as its Pro is gone without a word. */
const LEFT_MS = 5 * 60_000
/** So many green tiles have their words ready before a press, the newest, and so many are made at once. */
const READY = 12, LANES = 2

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
  /** Whether later words were for that agent, and not somebody else's in the room: the log of the odds (toWhom.ts). Left out, all are. */
  whom?: (asked: Overheard, signal: AbortSignal) => Promise<number | undefined>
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
  /** They heard here what [agent] had written until [at]. */
  hasHeard(agent: string, at: string): boolean
  /** Another computer's lines are in the files. */
  shared(): void
  /** What agents have for them may be another. */
  look(): void
  close(): Promise<void>
}

/** A line that they are on. [hasSpoken]: since they pressed, so that what comes next may be the room's. */
interface OnLine { to: string; hasSpoken: boolean; press: number; last?: { text: string; at: number } }
/** What they said last to an agent here. */
interface Told { at: number; words: string; isNote?: true }
/** It is to be answered. [n]: the agent's newest message then. [p]: theirs, once it stands there. [first]: the first of its that answers them. */
interface Asked { n: number; p?: number; first?: number }

export function openLine({ book, reader, decisions, devices, access, voices: all, tongue, whom, isTalking = () => false, wrote = () => {}, trace, log, now = Date.now }: LineOptions): Line {
  const news = openNews({ reader, decisions: decisions.all, now }), voices = openVoices(book, all), room = openRoom(now), stop = new AbortController()
  let screen: 'light' | 'live' | 'decisions' | undefined
  let on: OnLine | undefined
  /** Each line as they left it: what they said there may be read only then. */
  const left = new Map<string, OnLine>()
  /** When each of them was last heard to speak. */
  const spokeAt = new Map<string, number>()
  let press = 0, touchedAt = -Infinity, cutAt = -Infinity, number = randomInt(2_000_000_000), said_ = 0, green = '', isOver = false
  const told = new Map<string, Told>(), asked = new Map<string, Asked>(), clips = new Map<number, { to: string; upTo?: string }>(), versions = new Map<string, { key: string; text: Promise<string> }>(), spoken = new Map<string, Tongue>()
  /** It has more for them than the clip that they hear: next, once that is over. */
  let next: New | undefined
  /** A Pro that knows no lines: that agent answered a note, and what they say next goes to it. */
  let noted: string | undefined
  let hold: (() => void) | undefined
  const iso = (at: number): string => new Date(at).toISOString(), nameOf = (id: string): string => handles(reader.agents()).get(id) ?? 'an agent outside Harness'
  const tongueWith = (to: string): Tongue => spoken.get(to) ?? tongue()

  const read = (): void => {
    book.news('talk', (line: Written) => {
      if (typeof line.to === 'string') { if (typeof line.upTo === 'string') news.heard(line.to, line.upTo); return }
      // Chief has put a question of an agent's to them, or told of it: that agent's tile has no news of it.
      for (const id of [line.table, ...(Array.isArray(line.told) ? line.told : [])]) { const d = decisions.all().find((one) => one.id === id); if (d) news.heard(d.agent, d.saw?.at ?? d.t) }
    })
    voices.shared()
  }
  const keep = (line: { heard: string; said: string; to: string; upTo?: string; told?: string[] }): void => {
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
    const next = isOver || making >= LANES ? undefined : news.green().slice(0, READY).map((id) => news.of(id)).find((item) => item !== undefined && versions.get(item.agent)?.key !== keyOf(item))
    if (!next) return
    making++
    const item = next
    void version(item.agent, item, true).then((text) => { if (!text) { news.heard(item.agent, item.at); soon() } }, () => {}).finally(() => { making--; make() })
    make()
  }
  /** The green tiles, and what each of them would say. */
  const look = (): void => {
    if (isOver) return
    // The one they are on speaks for itself.
    const ids = news.green().filter((id) => id !== on?.to), sent = ids.join()
    make()
    if (sent === green) return
    green = sent
    going(devices.news(ids))
  }
  let looks: NodeJS.Timeout | undefined
  const soon = (): void => { looks ??= setTimeout(() => { looks = undefined; look() }, SOON_MS) }
  const opens = (to: string): number => {
    hold ??= holdLooks()
    if (on) left.set(on.to, on)
    on = { to, hasSpoken: false, press: ++press }
    next = undefined
    return press
  }
  const closes = (): void => {
    if (on) left.set(on.to, on)
    on = next = undefined
    hold?.()
    hold = undefined
    look()
  }

  /** [to] says it, where the Pro takes it. [upTo]: what of its they have heard with that. */
  const say = async (to: string, text: string, { answers, upTo, isNote }: { answers?: string; upTo?: string; isNote?: boolean } = {}): Promise<boolean> => {
    if (!text || isOver) return false
    const id = number = (number % 2_147_483_647) + 1, voice = isNote ? undefined : voices.of(to, reader.agents().filter((agent) => agent.state !== 'gone').map((agent) => agent.id))
    clips.set(id, { to, ...(upTo && { upTo }) })
    // Of a Pro that knows no lines Chief's own voice says whose words these are.
    const said = isNote ? `${nameOf(to)}: ${text}` : text
    const step = trace({ kind: 'said', title: `${nameOf(to)}: ${text}`, in: text, agent: to, from: [] })
    if (!await devices.say({ id, text: said, ...(!isNote && { to }), ...(voice && { voice }), ...(answers !== undefined && { answers }) })) {
      clips.delete(id)
      trace({ id: step, title: `Not said, so it is news: ${text}`, code: ['the Pro did not take it: they are elsewhere, or had gone on'] })
      return false
    }
    spokeAt.set(to, ++said_)
    if (isNote) noted = to
    else if (on?.to !== to) { hold ??= holdLooks(); on = { to, hasSpoken: true, press: ++press } }
    if (on?.to === to) on.last = { text, at: now() }
    const its = upTo === undefined ? [] : decisions.all().filter((d) => isOpen(d) && d.agent === to && d.message > 0 && d.message <= (reader.agent(to)?.last ?? 0)).map((d) => d.id)
    keep({ heard: '', said: text, to, ...(upTo && { upTo }), ...(its.length && { told: its }) })
    return true
  }
  /** What was last offered of each. */
  const offered = new Map<string, string>()
  /** Something that [to] has for them: spoken where they are on its line, or a minute after their last word to it on no other. Else its tile turns green. */
  const offer = async (to: string, item: New): Promise<void> => {
    offered.set(to, item.at)
    const text = await version(to, item), was = told.get(to), isLately = was !== undefined && now() - was.at < AGAIN_MS
    if (!text) { news.heard(to, item.at); return look() }
    if (was?.isNote) { if (isLately && !isTalking()) await say(to, text, { upTo: item.at, isNote: true }); return look() }
    if (screen === 'live' && !isTalking() && (on ? on.to === to : isLately) && !await say(to, text, { upTo: item.at }) && on?.to === to) next = item
    look()
  }
  /** Those that run in another app, as the reader knows none of them, and have said so: their words arrive, and what they answer is never read here. */
  const outside = new Set<string>()
  /** Where it stands, in a sentence: they pressed and said nothing, or it had nothing new. */
  const stands = async (to: string, mine: number): Promise<void> => {
    const agent = reader.agent(to), its = tongueWith(to), last = news.last(to) ?? (await reader.read(to, { limit: 1, by: 'agent' })).at(-1)
    // Of one at work only what it has said of this very turn: what it was done with before is no "still at it".
    const isOld = agent?.state === 'working' && last !== undefined && last.n < Math.max(agent.person, agent.answered)
    const item = news.of(to) ?? (last && !isOld ? { agent: to, at: last.at, text: last.text, n: last.n, of: 'message' as const } : undefined)
    if (!agent) outside.add(to)
    const text = !agent ? OWN.outside[its] : agent.state === 'stopped' || agent.state === 'gone' ? OWN.resting[its]
      : agent.state === 'asking' ? screenSaid(agent, its) || OWN.permission[its] : [agent.state === 'working' ? OWN.working[its] : '', item ? await version(to, item) : ''].filter(Boolean).join(' ') || OWN.nothing[its]
    if (on?.press === mine) await say(to, text, item && { upTo: item.at })
  }
  /** It was green: what is new. */
  const tells = async (to: string, mine: number): Promise<void> => {
    const item = news.of(to), text = item && await version(to, item)
    if (on?.press !== mine) return
    if (item && text) await say(to, text, { upTo: item.at })
    else await stands(to, mine)
  }

  /** A yes, a no or one of its ways, to what [to] has just asked them: nobody else in the room says that. */
  const answersIt = ({ to, last: said }: OnLine, words: string): boolean => {
    const last = said?.text, asks = last?.split(/(?<=[.!?…])\s+/).at(-1)
    if (!last || !asks?.endsWith('?')) return false
    const { first, second } = offers(last), options = reader.agent(to)?.question?.options ?? (second === undefined ? [] : [first, second]), one = options.length > 1 ? understood({ options, spoken: last }, bareWords(words)) : undefined
    return isYesOrNo(words) || (typeof one === 'object' && one.sure)
  }
  /** How loud their first words after a press were, on any line: these are surely theirs. */
  let louds: number[] = []
  /** What was taken for the room's a moment ago: said again, it is theirs. */
  let held: Array<{ to: string; words: string; at: number }> = []
  /** Whether [words] were for [to], and not somebody else's here. The first after a press are, and tell how loud they are from there. */
  const isTheirs = async (words: string, to: string, loud: number | undefined, its: OnLine | undefined): Promise<boolean> => {
    if (!its?.hasSpoken) {
      if (its && loud !== undefined) louds = [...louds, loud].slice(-LOUDS)
      return true
    }
    held = held.filter(({ at }) => now() - at < HELD_MS)
    if (!whom || answersIt(its, words) || held.some((one) => one.to === to && alike(one.words, words) >= SAME)) return true
    const odds = await whom({ heard: words, past: [], ...(its.last && { before: { text: its.last.text, ago: now() - its.last.at } }) }, stop.signal)
    if (odds === undefined) return true
    const near = nearer(loud, louds), lean = Math.max(0, room.lean()), signed = (is: number): string => `${is < 0 ? '' : '+'}${is.toFixed(1)}`
    // A press on the tile sent them, while the model looked at them.
    if (!its.hasSpoken) return true
    room.heard(odds)
    if (odds + near + lean >= 0) return true
    held.push({ to, words, at: now() })
    trace({ kind: 'heard', title: `For somebody else in the room: ${words}`, in: words, code: [`it goes to nobody: its words ${signed(odds)}, the voice ${signed(near)}, what else was heard here ${signed(lean)}`, 'said once more, it goes'] })
    return false
  }
  /** Words that an agent did not have yet as they went, or nobody knew: what came of them is told under this id. */
  const underway = new Map<string, string>()
  /** Two sentences to one agent reach it in the order they were said in: the second waits for whose the first was. */
  const turns = new Map<string, Promise<unknown>>()
  /** What they said goes to that agent as it is. */
  const goes = async ({ id, text, loud }: { id: string; text: string; loud?: number }, to: string): Promise<void> => {
    // The line that these were said on: they may have left it by now, or pressed again while the model looks at them.
    const words = withoutMachines(text.trim()), its = on?.to === to ? on : left.get(to)
    if (!words) return await devices.end(undefined, id)
    const mine = (turns.get(to) ?? Promise.resolve()).then(() => isTheirs(words, to, loud, its))
    turns.set(to, mine.catch(() => {}))
    if (!await mine) return await devices.end(undefined, id)
    if (its) its.hasSpoken = true
    touchedAt = now()
    spoken.set(to, tongueOf(words, tongueWith(to)))
    const agent = reader.agent(to), step = trace({ kind: 'sent', title: `To ${nameOf(to)}, from LIVE: ${words}`, in: words, agent: to, code: ['word for word, as if typed: no model has seen it'] })
    // Its answer may be there before the devices say that it has them.
    const at = now(), send = (said: string): ReturnType<Devices['send']> => devices.send({ agentId: to, text: said, ...(agent?.machine && { machine: agent.machine }) }).catch((error: unknown) => ({ ok: false, reason: errorKind(error) }))
    const before = said_
    next = undefined
    told.set(to, { at, words, ...(noted === to && { isNote: true as const }) })
    news.lost(to)
    asked.set(to, { n: agent?.last ?? 0 })
    keep({ heard: words, said: '', to })
    let answer = await send(words)
    // It takes one of its own answers alone: "the blue one" is "Blue", where code is sure of it.
    if (!answer.ok && !answer.unknown && agent?.question && !wantsLeave(agent)) {
      const { text: spoken, options } = agent.question, one = understood({ options, spoken }, bareWords(words))
      if (typeof one === 'object' && one.sure) answer = await send(options[one.option]!)
    }
    if (answer.id) underway.set(answer.id, to)
    if (answer.ok) {
      trace({ id: step, title: `${nameOf(to)} has it: ${words}` })
      // Its answer may have come before that: what they had not heard yet is what was there as they spoke.
      news.heard(to, iso(at))
      look()
      // It has spoken by now: that was the answer to what they said, and the microphone is open behind it.
      if ((spokeAt.get(to) ?? 0) > before) return
      if (!reader.agent(to) && !outside.has(to) && (!on || on.to === to)) {
        outside.add(to)
        if (await say(to, OWN.outside[tongueWith(to)], { answers: id })) return
      }
      // It lies behind a draft, or its turn has to end first. No tile says "Sent" for that.
      if (answer.held && (!on || on.to === to || noted === to) && await say(to, OWN.waits[tongueWith(to)], { answers: id, isNote: noted === to })) return
      await devices.end(true, id)
      // Or it could not yet, as they were still being answered.
      const more = next
      next = undefined
      return more && on?.to === to ? await offer(to, more) : undefined
    }
    if (!answer.unknown) asked.delete(to)
    trace({ id: step, title: `It did not reach ${nameOf(to)}: ${words}`, code: [answer.reason ?? 'no reason was given'] })
    // What it would take is said again, where it asks for one of a few.
    const again = /takes only one of its own/i.test(answer.reason ?? '') ? screenSaid(reader.agent(to) ?? {}, tongueWith(to)) : ''
    const why = again || whyNot(answer, tongueWith(to))
    if ((!on || on.to === to || noted === to) && await say(to, why, { answers: id, isNote: noted === to })) return
    // They are with another by now: its tile turns green, and says it then.
    news.lost(to, why)
    look()
    await devices.end(true, id)
  }

  const changed = (change: ChiefChange): void => {
    news.change(change)
    const { agent, messages, ended, older } = change, was = asked.get(agent.id)
    if (was && !older) {
      // Their words stand in its conversation now: what it writes from there on answers them, also in the middle of a turn.
      if (was.p === undefined && agent.person > was.n) was.p = agent.person
      const from = was.p ?? (ended ? was.n : Infinity), its = messages.filter((one) => one.from === 'agent' && one.n > from && one.text.trim() !== '')
      const first = was.first === undefined ? its.find((one) => !saysNothingYet(one.text)) : undefined
      const item = (one: { n: number; at: string; text: string }): New => ({ agent: agent.id, at: one.at, text: one.text, n: one.n, of: 'message' })
      if (first) { was.first = first.n; news.answers(agent.id, first) }
      const newest = ended ? news.last(agent.id) : undefined, end = newest && newest.n > from && newest.n !== was.first && !saysNothingYet(newest.text) ? newest : undefined
      // What it needs of them comes first, and what it stopped on. Else what it ends with is its answer: a word in passing that came with it is not said as well.
      const needs = agent.state === 'asking' || agent.state === 'failed' ? news.of(agent.id) : undefined, one = needs ?? (end ?? first)
      if (one) going(offer(agent.id, 'agent' in one ? one : item(one)))
      // What it writes in a turn that others begin is no answer to them.
      if (ended && (needs || (newest && newest.n > from))) asked.delete(agent.id)
    } else if (!older && ended && on?.to === agent.id) {
      // They are on its line, and it is done with what they had typed before: they hear that as well.
      const item = news.of(agent.id)
      if (item) going(offer(agent.id, item))
    }
    soon()
  }
  const unfollow = reader.follow(changed), looking = setInterval(() => { if (on && now() - Math.max(touchedAt, on.last?.at ?? 0) > LEFT_MS) closes(); else look() }, LOOK_MS)
  read()
  going(news.begin().then(look))
  /** How often each was read anew, and for what. */
  const reads = new Map<string, { of: string; n: number }>()
  const atWork = setInterval(() => {
    const ids = new Set(green.split(',').filter(Boolean))
    if (on && asked.has(on.to)) ids.add(on.to)
    for (const id of ids) {
      if (reader.agent(id)?.state !== 'working') continue
      const of = on?.to === id ? `line ${told.get(id)?.at}` : `tile ${news.of(id)?.n}`, was = reads.get(id), n = was?.of === of ? was.n + 1 : 1
      // On the line it goes on for as long as they are there.
      if (n > READS && on?.to !== id) continue
      reads.set(id, { of, n })
      // Reading it tells of what is new: that comes as any change of its does.
      going(reader.read(id, { limit: 1 }))
    }
    // What an agent wants leave for is told by nothing but that no question comes.
    const items = reader.agents().flatMap(({ id, state }) => (state === 'asking' && !green.includes(id) ? news.of(id) ?? [] : []))
    for (const item of items) if (offered.get(item.agent) !== item.at && (on ? on.to === item.agent : told.has(item.agent))) going(offer(item.agent, item))
    if (items.length) look()
  }, AT_WORK_MS)

  return {
    takes(line) {
      if ('screen' in line) {
        // As the stream opens it says where it is: that is no touch of theirs.
        if (screen !== undefined && screen !== line.screen) touchedAt = now()
        screen = line.screen
        if (screen !== 'live' && on) closes()
        return true
      }
      if ('note' in line) {
        const { to, text } = line.note
        touchedAt = now()
        told.set(to, { at: now(), words: text, isNote: true })
        asked.set(to, { n: reader.agent(to)?.last ?? 0 })
        spoken.set(to, tongueOf(text, tongueWith(to)))
        keep({ heard: text, said: '', to })
        return true
      }
      if ('touch' in line && 'to' in line) {
        const { to } = line
        screen = 'live'
        touchedAt = cutAt = now()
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
        if (ok) return true
        asked.delete(to)
        news.lost(to, whyNot({ reason }, tongueWith(to)))
        const item = news.of(to)
        if (item) going(offer(to, item))
        return true
      }
      if ('nothing' in line) {
        if (line.to === undefined) return false
        if (on?.to === line.to) going(stands(line.to, on.press))
        return true
      }
      if ('said' in line) {
        const clip = clips.get(line.said.id)
        if (!clip) return false
        clips.delete(line.said.id)
        // Cut off by a touch of theirs, they had heard enough of it. One that the voice failed stays news.
        if (clip.upTo && (line.said.ok || now() - cutAt < CUT_MS)) news.heard(clip.to, clip.upTo)
        const more = next
        next = undefined
        if (more && line.said.ok && on?.to === clip.to) going(offer(clip.to, more))
        look()
        return true
      }
      if ('speaks' in line) return clips.has(line.speaks.id)
      if ('touch' in line) {
        noted = undefined
        if (!on || 'decision' in line) return false
        touchedAt = cutAt = now()
        // It speaks, and they stop it: what they say then is theirs, as after a press. Or it listens, and that sends what they are saying.
        if (line.touch === 'stop') on = { ...on, hasSpoken: false }
        else if (line.touch === 'shut') on.hasSpoken = false
        return true
      }
      if ('over' in line) {
        noted = undefined
        if (!on) return false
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
