/**
 * LIVE: a desk phone for the person's agents (devices/harness-pro/docs/live-talk.md). A press on a tile opens the line to that agent. What they say goes to it word for
 * word, with no model in between and nobody asking back, and its answer is spoken in its own voice while they are on that line. Else it is news: its tile is green.
 *
 * Whom words are for is the tile they pressed, always. Chief itself begins nothing meanwhile.
 */
import { randomInt } from 'node:crypto'
import { errorKind } from '../../../lib/log.js'
import type { Book, Line as Written } from '../../shared/book.js'
import type { ChiefChange, ChiefLine, Devices, Log, Reader, Trace } from '../../types.js'
import { isOpen } from '../check.js'
import type { Decisions } from '../decisions.js'
import { tongueOf, type Tongue } from '../heard.js'
import { handles } from '../names.js'
import { holdLooks, type LookAccess } from '../reason.js'
import { openRoom, type Overheard } from '../toWhom.js'
import { openNews, type New } from './news.js'
import { OWN, saysNothingYet, saysOf, screenSaid, whyNot } from './says.js'
import { openVoices } from './voices.js'

/** Its answer opens the line again by itself for so long after their last word to it. */
const AGAIN_MS = 60_000
/** They are at LIVE for so long after they touched it or spoke there: Chief begins nothing. */
const AT_IT_MS = 10 * 60_000
/** A clip that ends within this after a touch was cut off by it: they had heard what they wanted. */
const CUT_MS = 1_500
/** What is new grows old with nobody writing anything. */
const LOOK_MS = 60_000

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
  /** Another computer's lines are in the files. */
  shared(): void
  /** What agents have for them may be another. */
  look(): void
  close(): Promise<void>
}

/** What they said last to an agent here. [n]: its newest message then. [p]: theirs among its own. [first]: the first of its that answers them. */
interface Asked { at: number; n: number; words: string; p?: number; first?: number; isNote?: true }

export function openLine({ book, reader, decisions, devices, access, voices: all, tongue, whom, isTalking = () => false, wrote = () => {}, trace, log, now = Date.now }: LineOptions): Line {
  const news = openNews({ reader, decisions: decisions.all, now }), voices = openVoices(book, all), room = openRoom(now), stop = new AbortController()
  let screen: 'light' | 'live' | 'decisions' | undefined
  /** The line they are on. [hasSpoken]: since they pressed, so that what comes next may be the room's. */
  let on: { to: string; hasSpoken: boolean; press: number; last?: { text: string; at: number } } | undefined
  let press = 0, touchedAt = -Infinity, cutAt = -Infinity, number = randomInt(2_000_000_000), green = '', isOver = false
  const asked = new Map<string, Asked>(), clips = new Map<number, { to: string; upTo?: string }>(), versions = new Map<string, { key: string; text: Promise<string> }>(), spoken = new Map<string, Tongue>()
  /** A Pro that knows no lines: that agent answered a note, and what they say next goes to it. */
  let noted: string | undefined
  let hold: (() => void) | undefined
  const iso = (at: number): string => new Date(at).toISOString(), nameOf = (id: string): string => handles(reader.agents()).get(id) ?? 'an agent that is gone'
  const tongueWith = (to: string): Tongue => spoken.get(to) ?? tongue()

  const read = (): void => {
    book.news('talk', (line: Written) => { if (typeof line.to === 'string' && typeof line.upTo === 'string') news.heard(line.to, line.upTo) })
    voices.shared()
  }
  const keep = (line: { heard: string; said: string; to: string; upTo?: string; told?: string[] }): void => {
    try { book.write('talk', { t: iso(now()), ...line }); wrote() } catch (error) { log(`line: what was said was not kept: ${errorKind(error)}`) }
  }
  const going = (doing: Promise<unknown>): void => void doing.catch((error: unknown) => { if (!isOver) log(`line: something of it failed: ${errorKind(error)}`) })

  /** What [item] sounds like: made once, as it comes. '' where it tells them nothing yet. */
  const version = (to: string, item: New): Promise<string> => {
    const its = tongueWith(to), key = `${item.of} ${item.n} ${item.at} ${its}`, had = versions.get(to)
    if (had?.key === key) return had.text
    const text = item.of === 'screen' ? Promise.resolve(screenSaid(reader.agent(to) ?? {}, its)) : saysOf({ text: item.text, asked: asked.get(to)?.words, tongue: its }, access, stop.signal)
    versions.set(to, { key, text })
    return text
  }
  /** The green tiles, and what each of them would say. */
  const look = (): void => {
    if (isOver) return
    // The one they are on speaks for itself.
    const ids = news.green().filter((id) => id !== on?.to), sent = ids.join()
    for (const id of ids) { const item = news.of(id); if (item) void version(id, item) }
    if (sent === green) return
    green = sent
    going(devices.news(ids))
  }
  const opens = (to: string): number => {
    hold ??= holdLooks()
    on = { to, hasSpoken: false, press: ++press }
    return press
  }
  const closes = (): void => {
    on = undefined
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
    if (isNote) noted = to
    else if (on?.to !== to) { hold ??= holdLooks(); on = { to, hasSpoken: true, press: ++press } }
    if (on?.to === to) on.last = { text, at: now() }
    const told = upTo === undefined ? [] : decisions.all().filter((d) => isOpen(d) && d.agent === to && d.message > 0 && d.message <= (reader.agent(to)?.last ?? 0)).map((d) => d.id)
    keep({ heard: '', said: text, to, ...(upTo && { upTo }), ...(told.length && { told }) })
    return true
  }
  /** Something that [to] has for them: spoken where they are on its line, or a minute after their last word to it on no other. Else its tile turns green. */
  const offer = async (to: string, item: New): Promise<void> => {
    const text = await version(to, item), was = asked.get(to), isLately = was !== undefined && now() - was.at < AGAIN_MS
    if (!text) return look()
    if (was?.isNote) { if (isLately && !isTalking()) await say(to, text, { upTo: item.at, isNote: true }); return look() }
    if (screen === 'live' && !isTalking() && (on ? on.to === to : isLately)) await say(to, text, { upTo: item.at })
    look()
  }
  /** Where it stands, in a sentence: they pressed and said nothing, or it had nothing new. */
  const stands = async (to: string, mine: number): Promise<void> => {
    const agent = reader.agent(to), its = tongueWith(to), last = news.last(to)
    const item = news.of(to) ?? (last && { agent: to, at: last.at, text: last.text, n: last.n, of: 'message' as const })
    const text = !agent || agent.state === 'stopped' || agent.state === 'gone' ? OWN.resting[its]
      : agent.state === 'asking' ? screenSaid(agent, its) || OWN.keyboard[its] : [agent.state === 'working' ? OWN.working[its] : '', item ? await version(to, item) : ''].filter(Boolean).join(' ') || OWN.nothing[its]
    if (on?.press === mine) await say(to, text, item && { upTo: item.at })
  }
  /** It was green: what is new. */
  const tells = async (to: string, mine: number): Promise<void> => {
    const item = news.of(to), text = item && await version(to, item)
    if (on?.press !== mine) return
    if (item && text) await say(to, text, { upTo: item.at })
    else await stands(to, mine)
  }

  /** What they said goes to that agent as it is. */
  const goes = async ({ id, text }: { id: string; text: string }, to: string): Promise<void> => {
    const words = text.trim(), its = on?.to === to ? on : undefined, isFirst = !its?.hasSpoken
    if (!words) return await devices.end(undefined, id)
    // The first words after a press are theirs. Later ones may be for a colleague.
    if (!isFirst && whom) {
      const odds = await whom({ heard: words, past: [], ...(its?.last && { before: { text: its.last.text, ago: now() - its.last.at } }) }, stop.signal)
      if (odds !== undefined) {
        const sure = odds + 1 + room.lean()
        room.heard(odds)
        if (sure < 0) { trace({ kind: 'heard', title: `For somebody else in the room: ${words}`, in: words, code: ['it goes to nobody'] }); return await devices.end(undefined, id) }
      }
    }
    if (its) its.hasSpoken = true
    touchedAt = now()
    spoken.set(to, tongueOf(words, tongueWith(to)))
    const agent = reader.agent(to), step = trace({ kind: 'sent', title: `To ${nameOf(to)}, from LIVE: ${words}`, in: words, agent: to, code: ['word for word, as if typed: no model has seen it'] })
    // Its answer may be there before the devices say that it has them.
    asked.set(to, { at: now(), n: agent?.last ?? 0, words })
    keep({ heard: words, said: '', to })
    const answer = await devices.send({ agentId: to, text: words, ...(agent?.machine && { machine: agent.machine }) }).catch((error: unknown) => ({ ok: false, reason: errorKind(error), unknown: undefined, held: undefined }))
    if (answer.ok) {
      trace({ id: step, title: `${nameOf(to)} has it: ${words}` })
      news.heard(to, iso(now()))
      look()
      return await devices.end(true, id)
    }
    if (!answer.unknown) asked.delete(to)
    trace({ id: step, title: `It did not reach ${nameOf(to)}: ${words}`, code: [answer.reason ?? 'no reason was given'] })
    if (!await say(to, whyNot(answer, tongueWith(to)), { answers: id })) await devices.end(true, id)
  }

  const changed = (change: ChiefChange): void => {
    news.change(change)
    const { agent, messages, ended, older } = change, was = asked.get(agent.id)
    if (was && !older) {
      // Their words stand in its conversation now: what it writes from there on answers them, also in the middle of a turn.
      if (was.p === undefined && agent.person > was.n) was.p = agent.person
      const from = was.p ?? (ended ? was.n : Infinity), its = messages.filter((one) => one.from === 'agent' && one.n > from && one.text.trim() !== '')
      const first = was.first === undefined ? its.find((one) => !saysNothingYet(one.text)) : undefined, last = its.at(-1)
      const item = (one: { n: number; at: string; text: string }): New => ({ agent: agent.id, at: one.at, text: one.text, n: one.n, of: 'message' })
      if (first) { was.first = first.n; news.answers(agent.id, first.n) }
      const newest = ended ? news.last(agent.id) : undefined, end = newest && newest.n > from && newest.n !== was.first && !saysNothingYet(newest.text) ? newest : undefined
      // What it ends with is its answer: a word in passing that came with it is not said as well.
      const one = end ?? first
      if (one) going(offer(agent.id, item(one)))
      else if (agent.state === 'asking') { const screenful = news.of(agent.id); if (screenful) going(offer(agent.id, screenful)) }
      if (ended || (last && agent.state === 'idle')) was.p ??= was.n
    }
    look()
  }
  const unfollow = reader.follow(changed), looking = setInterval(look, LOOK_MS)
  read()
  going(news.begin().then(look))

  return {
    takes(line) {
      if ('screen' in line) {
        screen = line.screen
        if (screen !== 'live' && on) closes()
        return true
      }
      if ('note' in line) {
        const { to, text } = line.note
        touchedAt = now()
        asked.set(to, { at: now(), n: reader.agent(to)?.last ?? 0, words: text, isNote: true })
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
        look()
        return true
      }
      if ('speaks' in line) return clips.has(line.speaks.id)
      if ('touch' in line) {
        noted = undefined
        if (!on || 'decision' in line) return false
        touchedAt = cutAt = now()
        // It speaks, and they stop it: what they say then is theirs, as after a press.
        if (line.touch === 'stop') on.hasSpoken = false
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
    shared: () => { read(); look() },
    look,
    async close() {
      isOver = true
      stop.abort()
      unfollow()
      clearInterval(looking)
      hold?.()
      hold = undefined
    },
  }
}
