/**
 * The person's words, taken where their agent is (devices/harness-pro/docs/chief.md, `chiefSend`): each computer's devices process
 * decides for its own agents, whichever computer they spoke at, right before anything is typed. A yes is for one question. It goes only
 * while that very question is open in that conversation, as Chief had read it, and once: a yes had gone into another question that opened
 * in the same second, and as a new prompt once its question was gone (2026-12-29).
 *
 * Every send has an id of its own. It is noted on disk before the first key, so the same one asked for again types nothing and hears what
 * became of the first; one that a process ended in the middle of is not known, and never typed a second time by itself.
 */
import { askedDigest, digest } from '../chief/shared/saw.js'
import { questionIn } from '../chief/listen/history.js'
import type { About, Over } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'
import { answerTo, labelOf, type OpenQuestion, type QuestionAnswer } from './chiefQuestion.js'
import { isAbout, isShort, REASONS, type Became } from './chiefSend.js'
import type { Stopped } from './chiefStop.js'

export const CHIEF_ANSWERS_FILE = 'chief-answers.json'
export const KEPT_MS = 24 * 3_600_000
/** More than a person answers in a day; the oldest goes first. */
export const KEPT_MAX = 200
/** Another computer hears by then that it is still on its way: the core gives a request to the devices 30 s in all. */
export const WITHIN_MS = 20_000
/** An agent that rests this long without them never took them (chiefHeld.ts). */
const RESTED_MS = 30_000
const TEXT_MAX = 20_000

export interface PlaceSaid { from: 'agent' | 'to' | 'program'; words: string }
/** Where an agent's conversation is now. */
export interface Place {
  conversation: string
  /** The end of it, the newest last. `to`: a prompt, or an answer, of the person's or another agent's; `program`: one that answers
   *  nothing. Undefined where nothing of what Chief had read was found. */
  said?: PlaceSaid[]
  /** Where its last turn begins: the same words may end two of them. */
  turn?: string
  /** The question that its turn stands at. */
  asks?: string
  /** That question's own words. They stay here. */
  asksOf?: string
  /** Undefined where its screen does not say. */
  rests: boolean | undefined
  /** When its conversation last grew: as it came to rest, for one that rests. */
  grewAt?: number
}

/** The person's words for an agent of this computer. [decision]: the one they answer. [rests]: Chief's own, in Auto (chiefSend.ts). [stops]: the turn that is on is stopped first. */
export interface Send { id: string; agentId: string; text: string; decision?: string; about?: About; rests?: true; stops?: true }

export interface ChiefAnswersDeps {
  file: string
  /** Reads this computer's agents again: the devices' copy is a moment old. */
  refresh(): Promise<void>
  /** Read back until something of [read] is found. Undefined where it cannot be read. */
  place(agentId: string, read: readonly string[]): Promise<Place | undefined>
  /** What it has open on its screen, as the core last said. */
  question(agentId: string): OpenQuestion | undefined
  /** The same, looked for and waited for a moment. */
  asked(agentId: string): Promise<OpenQuestion | undefined>
  /** What is said of one in another app that asks there. */
  asksOutside(agentId: string): string | undefined
  /** Undefined when that question was open no more, and nothing was typed. */
  answer(agentId: string, answer: QuestionAnswer): Promise<Became | undefined>
  /** Stops its turn, where it is at work (chiefStop.ts). */
  stop(agentId: string): Promise<Stopped>
  /** As a new prompt. */
  words(send: Send): Promise<Became>
  now(): number
  log(line: string): void
}

/** A send as it is kept: digests alone. */
interface Kept {
  id: string
  agent: string
  /** All that its question may be known by, its decision too. */
  about: string[]
  /** Its last turn then. */
  turn?: string
  at: number
  /** None: on its way, or cut off there. */
  became?: 'sent' | 'held' | 'unknown' | 'refused'
}

const no = (reason: string): Became => ({ ok: false, reason })
const UNKNOWN: Became = { ok: false, reason: REASONS.unknown, unknown: true }
const over = (what: Over): Became => ({ ok: false, over: what, reason: { changed: REASONS.changed, closed: REASONS.closed, answered: REASONS.answered }[what] })
/** Words in the box of one at work are held there: an end to its turn loses them. */
const keptAs = (became: Became): NonNullable<Kept['became']> => became.ok ? (became.held || became.follow === 'taken' ? 'held' : 'sent') : became.unknown ? 'unknown' : 'refused'
/** What is known of one from another process. */
const wasOf = ({ became }: Kept): Became => became === undefined || became === 'unknown' ? UNKNOWN : became === 'refused' ? no(REASONS.refused) : { ok: true, held: became === 'held' }
const turnOf = (place: Place | undefined): string | undefined => place && digest(place.turn ?? '')
const flat = (text: string): string => text.replace(/\s+/g, '')
/** Whether a screen shows the question that its conversation stands at. A screen cuts and wraps the words. */
const isShownIn = (place: Place, open: OpenQuestion): boolean => {
  const screen = flat(questionIn({ questions: open.questions })?.words ?? ''), its = flat(place.asksOf ?? '')
  return screen !== '' && its !== '' && (its.startsWith(screen) || screen.startsWith(its))
}
/** What stands on a screen, as Chief's own reading of it has it. */
const shownOf = (open: OpenQuestion): string | undefined => {
  const asked = questionIn({ questions: open.questions })
  return asked ? askedDigest(asked.words, asked.options) : undefined
}

const isSend = (value: unknown): value is Send => {
  const { id, agentId, text, decision, about, rests, stops } = (value ?? {}) as Record<string, unknown>
  return isShort(id) && isShort(agentId, 128) && isShort(text, TEXT_MAX) && (decision === undefined || isShort(decision)) && (about === undefined || isAbout(about)) && (rests === undefined || rests === true) && (stops === undefined || stops === true)
}
const isKept = (value: unknown): value is Kept => {
  const { id, agent, about, at, became } = (value ?? {}) as Record<string, unknown>
  return typeof id === 'string' && typeof agent === 'string' && Array.isArray(about) && typeof at === 'number' && (became === undefined || became === 'sent' || became === 'held' || became === 'unknown' || became === 'refused')
}

export class ChiefAnswers {
  private kept: Kept[]
  /** Those of this process, on their way or over. */
  private readonly running = new Map<string, Promise<Became>>()
  /** One look and its note after the other, for each agent. */
  private readonly turns = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: ChiefAnswersDeps) {
    const read = readState(deps.file, 'cache', (text) => { const { sends } = jsonObject(text); return Array.isArray(sends) ? sends.filter(isKept) : [] })
    this.kept = read.state === 'ok' ? read.value : []
  }

  /** What another computer of the person's asks: it was checked to be one. */
  async heard(payload: { ready?: unknown; send?: unknown; became?: unknown }): Promise<Record<string, unknown>> {
    const { ready, send, became: id } = payload
    if (ready === true) return { ready: true }
    if (send !== undefined ? !isSend(send) : !isShort(id)) return { error: 'BAD_REQUEST' }
    const known = send !== undefined ? this.take(send as Send) : this.became(id as string)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), WITHIN_MS) })
    const became = await Promise.race([known, late]).finally(() => clearTimeout(timer))
    return became ? { became } : { pending: true }
  }

  take(send: Send): Promise<Became> {
    const known = this.known(send.id)
    if (known) return known
    const running = this.run(send).catch((error: unknown): Became => {
      this.deps.log(`[chief] answer · ${errorKind(error)}`)
      return UNKNOWN
    }).then((became) => {
      this.end(send.id, became)
      return became
    })
    this.running.set(send.id, running)
    return running
  }

  /** One that was held, and that surely was not typed: as if it came now. What it answers is looked at once more. */
  again(send: Send): Promise<Became> {
    this.kept = this.kept.filter(({ id }) => id !== send.id)
    this.running.delete(send.id)
    return this.take(send)
  }

  /** One that never came is over with that: it may still be on its way here, and the person hears now that it was not sent. */
  private became(id: string): Promise<Became> {
    const known = this.known(id)
    if (known) return known
    this.note({ id, agent: '', about: [], at: this.deps.now(), became: 'refused' })
    return Promise.resolve(no(REASONS.refused))
  }

  /** The person had everything deleted that Chief keeps from [until] and before. */
  forget(until: number): void {
    this.kept = this.kept.filter(({ at }) => at > until)
    this.keep()
  }

  private known(id: string): Promise<Became> | undefined {
    const kept = this.kept.find((one) => one.id === id)
    return this.running.get(id) ?? (kept && Promise.resolve(wasOf(kept)))
  }

  private async run(send: Send): Promise<Became> {
    for (let hasRested = false; ;) {
      const before = this.turns.get(send.agentId), looking = (async () => {
        await before?.catch(() => {})
        return this.look(send)
      })()
      this.turns.set(send.agentId, looking)
      // Until it is over nothing was typed.
      const way = await looking.catch((error: unknown): Became => {
        this.deps.log(`[chief] answer · not looked · ${errorKind(error)}`)
        return no(REASONS.refused)
      }).finally(() => { if (this.turns.get(send.agentId) === looking) this.turns.delete(send.agentId) })
      if ('ok' in way) return way
      // Other words for that agent go meanwhile.
      if (way.after) await way.after
      else if (way.restsIn === undefined) return this.type(send, way.answer)
      // Once: a clock set back would have it wait on and on.
      else if (hasRested) return UNKNOWN
      else {
        hasRested = true
        await new Promise((rested) => { setTimeout(rested, way.restsIn) })
      }
    }
  }

  private async type(send: Send, answer: QuestionAnswer | undefined): Promise<Became> {
    // It is gone since that look: answered at the keyboard, or by another.
    if (answer) return await this.deps.answer(send.agentId, answer) ?? over('closed')
    // Words that are held and go later stop nothing: what it is at by then began since.
    const { stops, ...words } = send, { stop, inApp } = stops ? await this.deps.stop(send.agentId) : {} as Stopped, became = await this.deps.words(words)
    return { ...became, ...(stop && { stop }), ...(inApp !== undefined && became.ok && became.held && { inApp }) }
  }

  /** Whether they go, and how; noted before they do. [after], [restsIn]: that is known only then, and looked at again. */
  private async look(send: Send): Promise<Became | { answer?: QuestionAnswer; after?: Promise<unknown>; restsIn?: number }> {
    const { agentId, about, decision } = send
    await this.deps.refresh()
    // Where its conversation is not known, it is read back until the message that asked is found.
    const place = about || decision ? await this.deps.place(agentId, about?.conversation === '' && about.asked !== undefined ? [about.asked] : about?.read ?? []).catch((error: unknown) => { this.deps.log(`[chief] answer · not read · ${errorKind(error)}`); return undefined }) : undefined
    let open = this.deps.question(agentId)
    // A question stands in the conversation about a second before its screen is read, and where no window or dial is, nobody reads it.
    if (!open && this.deps.asksOutside(agentId) === undefined && (about?.screen || place?.asks !== undefined)) open = await this.deps.asked(agentId)
    const its = [about?.asked, about?.screen?.id && digest(about.screen.id), about?.screen?.words || undefined, decision && digest(decision)].filter((one) => one !== undefined && one !== '') as string[]
    const agent = digest(agentId), had = this.kept.findLast((one) => one.agent === agent && one.became !== 'refused' && one.about.some((key) => its.includes(key)))
    if (had) {
      // One on its way: refused, it is none.
      const running = had.became === undefined ? this.running.get(had.id) : undefined
      if (running) return { after: running }
      const isInTurn = turnOf(place) === had.turn, isOver = had.became === 'sent' || had.became === 'unknown'
      // The same words asked once more in that turn: another question on its screen, and theirs is to that one.
      const isAnew = isOver && open !== undefined && about?.screen !== undefined && ![open.requestId, about.screen.id].some((one) => one !== undefined && had.about.includes(digest(one)))
      // One that took it would be at work, and its question gone.
      const isWithout = isInTurn && had.became !== 'sent' && (place?.rests === true || (open !== undefined && about?.screen !== undefined))
      const left = Math.min(RESTED_MS, Math.max(had.at, place?.grewAt ?? 0) + RESTED_MS - this.deps.now())
      // They say it again to one that nobody knows of, as after Harness ended in the middle of it: it goes as soon as that is known.
      if (isWithout && !isAnew && had.became !== 'held' && left > 0) return { restsIn: left }
      if (isWithout && left <= 0) this.kept = this.kept.filter((one) => one !== had)
      else if (!isAnew && (isInTurn || !about)) return had.became === 'sent' || had.became === 'held' ? over('answered') : UNKNOWN
    }
    const outside = this.deps.asksOutside(agentId)
    if (outside !== undefined) return no(outside)
    const stands = this.stands(about, place, open)
    if ('ok' in stands) return had && !stands.ok && stands.over === 'closed' ? over('answered') : stands
    if (send.rests) {
      // What asks on its screen is the person's to answer.
      if (open) return no(REASONS.question)
      if (place?.rests !== true) return no(REASONS.busy)
    }
    let answer: QuestionAnswer | undefined
    if (stands.on) {
      const given = answerTo(stands.on, (about?.option !== undefined ? labelOf(stands.on, about.option) : undefined) ?? send.text)
      if (!('reason' in given)) answer = given
      // Words reach one that works on beside its question.
      else if (!stands.on.queued) return no(given.reason)
      its.push(digest(stands.on.requestId), ...[shownOf(stands.on)].filter((one) => one !== undefined))
    }
    if (place?.asks !== undefined) its.push(place.asks)
    // With no note of it, another process would say that these never went.
    if (!this.note({ id: send.id, agent: digest(agentId), about: [...new Set(its)], ...(place && { turn: turnOf(place) }), at: this.deps.now() })) return no(REASONS.refused)
    return { ...(answer && { answer }) }
  }

  /** What the words are typed into: the question on its screen, or its prompt. */
  private stands(about: About | undefined, place: Place | undefined, open: OpenQuestion | undefined): Became | { on?: OpenQuestion } {
    if (open?.permission) return no(REASONS.permission)
    if (!about) return open && !open.queued ? no(REASONS.question) : {}
    if (!place) return no(REASONS.unread)
    const isIn = about.conversation ? place.conversation === about.conversation
      : (open !== undefined && about.screen !== undefined) || (about.asked !== undefined && (place.asks === about.asked || place.said?.some(({ words }) => words === about.asked) === true))
    // Not found is not gone: of a long turn the end alone is read.
    if (!isIn) return over(about.conversation ? 'closed' : 'changed')
    if (open) {
      const { asked, screen } = about, isIt = !about.isOther && (screen?.id === open.requestId || (!!screen?.words && screen.words === shownOf(open)) || (asked !== undefined && asked === place.asks && isShownIn(place, open)))
      if (isIt) return { on: open }
      if (!open.queued || screen) return over('changed')
    } else if (place.asks !== undefined) return no(REASONS.question)
    else if (about.screen) return over('closed')
    const at = place.said?.findLastIndex(({ words }) => about.read.includes(words)) ?? -1
    if (!place.said || (at < 0 && about.read.length > 0)) return over('changed')
    const unread = place.said.slice(at + 1)
    if (unread.some(({ from }) => from === 'to')) return over('closed')
    // What it says in passing, in a turn that goes on, takes nothing back of what it asked. Its last words may ask for something else, with a
    // question mark or without.
    return place.rests !== false && unread.some(({ from }) => from === 'agent') ? over('changed') : {}
  }

  private note(one: Kept): boolean {
    const now = this.deps.now()
    this.kept = [...this.kept.filter(({ at }) => now - at < KEPT_MS), one].slice(-KEPT_MAX)
    for (const id of [...this.running.keys()].slice(0, -KEPT_MAX)) this.running.delete(id)
    if (this.keep()) return true
    this.kept = this.kept.filter((kept) => kept !== one)
    return false
  }

  private end(id: string, became: Became): void {
    const one = this.kept.find((kept) => kept.id === id)
    if (one) {
      one.became = keptAs(became)
      this.keep()
    }
    this.deps.log(`[chief] answer · ${became.ok ? keptAs(became) : became.over ?? keptAs(became)}`)
  }

  private keep(): boolean {
    try {
      atomicWriteJson(this.deps.file, { sends: this.kept }, 'cache')
      return true
    } catch (error) {
      this.deps.log(`[chief] answers not kept · ${errorKind(error)}`)
      return false
    }
  }
}
