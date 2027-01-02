/**
 * When Chief begins a talk, and with which words. That it comes to them by itself, so that nobody has to go from agent to agent
 * to see what waits, is what it is there for. It begins as a decision opens (20 s are waited for others, then it opens once for
 * all), and again for one that still waits: at the time they said, after an hour, then two, four and so on where they took it up and
 * left it open, else after ten minutes, then twenty, forty and so on, and once as they come back after ten minutes away when nobody had answered. What is not urgent
 * waits for a break in what they do, or their coming back (moment.ts). The devices have the last word: of the Chiefs on their computers one is let through, and one that is not has said nothing.
 *
 * What came of something they asked for (report.ts) is owed to them, and no cutting in: it begins one by itself as soon as their hands rest and nobody speaks, before all else. It
 * asks for nothing: it is told once, and once more as they come back where nobody had answered.
 */
import { asksElse, beforeNo, doubts, hadEnough, has, isHum, isNo, isQuestion, isYes, letsItBe, ordersIt, plain, saysNot, type Tongue } from './heard.js'
import { COUNTS, SAID } from './speech.js'
import { AT_DESK_MS } from '../listen/presence.js'
import { clockSaid, timeIn } from './when.js'
import type { Moment, Next, Waiting } from './moment.js'
import { inWords, isMany, type Waits, topicIn } from './picking.js'
import type { Presence } from '../types.js'
import { led, SAYS_YES, ofATalk } from './words.js'

/** Others that open within this are told in the same opening. */
export const GATHER_MS = 20_000
/** Leave to run a command is let be for so long: they may be at that computer, and answer it there. */
export const LEAVE_MS = 2 * 60_000
/** Not within this of a talk. */
const AFTER_MS = 60_000
/** And not twice within this with what they have heard of, or with news. A decision they never heard of is said as it comes: one that
 *  opened five minutes after a talk lay there unsaid, and they asked why (2026-12-29); not where they left the last one unanswered. Nor
 *  does it hold back one that is urgent,
 *  one at the time they said, or any as they come back. */
export const APART_MS = 10 * 60_000
/** Who tapped a talk shut wants none for as long as who says "be quiet". What is urgent, the time they said and their coming back are as above. */
const SHUT_MS = 10 * 60_000
/** "Later" is nothing for so long, and what still waits is brought again after this. */
export const BUSY_MS = 60 * 60_000
/** Each time twice as long, up to this. */
const MOST_MS = 24 * 60 * 60_000
/** The Pro did not take it, for a reason of its own, as a finger that is on it: asked again after this, then after twice as long each time, up
 *  to a minute. */
const SOON_MS = 3_000, AGAIN_MS = 60_000
/** One that works on is looked at again after this, where nothing tells that it stopped (something that ran beside it ended). */
const LOOK_MS = 60_000
/** Another app has the microphone: how long until Chief looks again, as it would begin. */
const MIC_AGAIN_MS = 60_000
/** The computer is unlocked, or the Pro awake, a moment before it is known that they came back, and from what. And who comes back with a touch
 *  has the finger still on the Pro, which takes nothing then. */
export const BACK_MS = 2_000
/** Where nobody can tell when the keyboard was touched, who did something at one of their computers within this may hear Chief. After ten minutes they were "away", and
 *  whoever sat at their desk with other work was never called (2026-12-29). Said to an empty room it is lost for nothing: it comes again. */
const NEAR_MS = 60 * 60_000
/** Leave time to act. Where the agent gives less notice, use half the time it gave. */
const NOTICE_MS = 15 * 60_000
/** A time they set themselves is kept while they type. It is not said into what people say to each other: until they are through, and so long at most. */
const VOICES_MS = 60_000
/** What is brought again within this of one that is due comes with it: of several, one opening, never one each. */
const AGAIN_WITH_MS = 60 * 60_000
/** The first reading is looked at again after this. */
export const READING_MS = 3_000

/** What stands in the way of a talk now, for whoever watches, and when that is over where a time is known. */
export interface Hold { why: string; until?: number }
/** What the devices and the talk know. */
export interface Around {
  pro: boolean
  quiet: boolean
  locked: boolean
  /** They may hear it, as far as anyone can tell (isNear). */
  there: boolean
  /** Nothing at the desk was touched for ten minutes: it is empty. */
  isGone?: boolean
  /** When they last did something Chief sees: a prompt to an agent, a touch of a Pro, a word to Chief, an unlock. 0 for never. */
  didAt: number
  /** A talk is on, or they are speaking. */
  isTalking: boolean
  /** They are at LIVE, with their agents (line/line.ts). A talk tells of its end, and this does not. */
  onLive?: boolean
  /** When the last talk ended, 0 for never. */
  endedAt: number
  /** Nobody has spoken with Chief yet: nothing is begun before this, and first it says who it is. */
  notYet?: number
}
/** A decision that was put before them, by Chief's own beginning or in any talk. */
export interface Raised {
  /** How often Chief began with it. */
  times: number
  at: number
  /** From when on Chief may begin with it again. */
  due: number
  /** Nobody said a word when Chief began: they may not have been there. */
  isMissed?: boolean
  /** The time is one they said. */
  isTheirs?: boolean
  /** They wanted none of it then, and named no time. */
  isNotNow?: boolean
  /** How often they took it up as Chief began with it, and left it open. */
  heard?: number
  /** Chief only said that it had come for it, and they have not heard what is asked: they spoke of something else. */
  isUnput?: boolean
}
/** They were there as Chief came for it, spoke of something else, and neither put it off nor took note of it. */
export const isPassed = (was: Raised | undefined): was is Raised => was?.isUnput === true && !was.isMissed && !was.isTheirs && !was.isNotNow && was.due !== Infinity
/** What was begun before, on any of their computers. */
export interface Begun { raised: ReadonlyMap<string, Raised>; /** When Chief last began, and how often it has. */ at: number; times: number; /** They want none before this. */ until: number; /** When they last wanted none, and named no time. */ noAt: number; /** Nor before this, which their wish for quiet set: over as it is opened again. */ hush: number; /** When they tapped the last talk shut, 0 where it ended otherwise. */ shutAt: number }

export const isNear = ({ there, lastWord, deskAt }: Pick<Presence, 'there' | 'lastWord' | 'deskAt'>, now: number): boolean => (deskAt !== undefined ? now - Date.parse(deskAt) < AT_DESK_MS : there || now - Date.parse(lastWord) < NEAR_MS)
/** How long what was brought so often for nothing is let be, where they come back meanwhile too: seven times in 84 minutes was nagging. [tries]: the last one too. */
export const againMs = (tries: number): number => Math.min(MOST_MS, APART_MS * 2 ** Math.max(0, tries - 1))
/** How long what they took up so often, and left open, is let be. */
export const restMs = (heard: number): number => Math.min(MOST_MS, BUSY_MS * 2 ** Math.max(0, heard - 1))

/** What a talk Chief begins comes after: they came back, and so many things they had asked for were finished meanwhile; or it was
 *  quiet. */
/** [isQuiet]: what waited is said as quiet ends, or as another app frees the microphone. */
export interface Back { finished: number; isQuiet?: true }
/** So long after they came back that is still news: later they have been at their agents, and may have seen it themselves. */
export const JUST_BACK_MS = 10 * 60_000

export interface Opening {
  /** What waits has changed. */
  changed(): void
  /** They came back, and so many things they had asked for were finished while they were away. */
  back(finished: number): void
  /** Another app took the microphone, which ended the talk: once it is free, what waits comes as after quiet. */
  taken(): void
  /** Something that stood in the way may not any more. */
  poke(): void
  /** They typed, or are at the mouse, or people began to talk or are through: the break that is waited for comes at another time. */
  moved(): void
  close(): void
}

export function openOpening({ waits, isUrgent, deadline = () => undefined, isNews = () => false, isLeave = () => false, isStill = () => true, isIdea = () => false, withUntil = () => 0, isSet = () => false, isWarning = () => false, toldOf = (id) => begun().raised.get(id), isFirst = () => false, isOwed = () => false, isBack = () => false, reminder = () => undefined, moment, around, begun, begin, held, isMicHeld = async () => false, now = Date.now }: {
  /** What waits for them, the most pressing first. */
  waits: () => Waits[]
  isUrgent: (id: string) => boolean
  /** A plan opposed to an instruction, or a report that it went ahead. */
  isWarning?: (id: string) => boolean
  /** The time the agent named, even if it can work on. */
  deadline?: (id: string) => number | undefined
  /** It is no decision, but what came of an order of theirs. */
  isNews?: (id: string) => boolean
  /** It is leave to run a command that a screen asks: news, told once [LEAVE_MS] after it came, with those due near it. */
  isLeave?: (id: string) => boolean
  /** The agent that asks it does nothing until it is answered: its turn is over and nothing of it runs on. Where it is not known,
   *  it does. Of one that works on Chief begins nothing by itself: it is a row on the list, said as they come back (part 13a). */
  isStill?: (id: string) => boolean | number | Promise<boolean | number>
  /** It is an idea of Chief's own: told once as news are, but where they said when, then. */
  isIdea?: (id: string) => boolean
  /** It is of the agent they are talking with now: nothing of it is brought until they leave it, but a deadline it set at its last
   *  useful moment, and a time they said (part 5). Until when that is, where time alone ends it, else Infinity. */
  withUntil?: (id: string) => number
  /** What became of a piece of news, or an idea, that was told already. */
  toldOf?: (id: string) => Raised | undefined
  /** It is what came of an order or a question of theirs: said as their hands rest, by itself and before all else. */
  isOwed?: (id: string) => boolean
  /** It is what somebody new hears first of all: others are not waited for. */
  isFirst?: (id: string) => boolean
  /** They had put it off, and its time has come. */
  isBack?: (id: string) => boolean
  /** The time of a promise, kept with the decision even once the row has returned. */
  reminder?: (id: string) => number | undefined
  /** They named the time of it themselves. */
  isSet?: (id: string) => boolean
  /** Whether now is a moment for it (moment.ts). */
  moment: Pick<Moment, 'next' | 'back' | 'isVoices'>
  around: () => Around
  begun: () => Begun
  /** Says it, and tells for which of these. Undefined: it was not taken, and nothing was said. [things]: since when each of them waits. */
  begin: (ids: string[], back: Back | undefined, things: Waiting[], /** The computer's microphone is known to be free. */ isMicFree: boolean) => Promise<string[] | undefined>
  /** A decision waits and no talk was begun with it, for this reason. */
  held: (id: string, why: string) => void
  /** Whether another app has the computer's microphone: someone is in a call, or dictating. A look that fails is no. */
  isMicHeld?: () => Promise<boolean>
  now?: () => number
}): Opening {
  /** What waits, since when. One that was put off, or never reached its agent, and waits again came up anew. */
  const came = new Map<string, number>(waits().map(({ id }) => [id, begun().raised.has(id) ? 0 : now()]))
  let returned: Back | undefined, returnedAt = 0
  const comesBack = (how: Back): void => { returned = how; returnedAt = now(); moment.back() }
  /** A break in what they do is waited for, for these. */
  let forBreak: Waiting[] | undefined
  /** What waits is one they set a time for, and only until people are through. */
  let isForVoices = false
  /** It was to be quiet when last looked: once that ends, what still needs them is said in one sentence. */
  let wasQuiet = around().quiet
  /** The last look found another app at the microphone: once it is free, what waited is said as after quiet. */
  let wasMicHeld = false
  let timer: NodeJS.Timeout | undefined
  let isBeginning = false, isClosed = false, refused = 0
  /** Asked of an agent that works on: let be until something changes, or until this time, when it is looked at again. */
  let working = new Map<string, number>()

  /** What waits, in the order of the list: the first of them is the one that is named. */
  const open = (): string[] => {
    const ids = waits().map(({ id }) => id)
    for (const id of came.keys()) if (!ids.includes(id)) came.delete(id)
    for (const id of ids) if (!came.has(id)) came.set(id, now())
    return ids
  }
  /** What became of it since it came up. */
  const raised = (id: string): Raised | undefined => {
    const was = toldOf(id)
    return was && was.at >= came.get(id)! ? was : undefined
  }
  const warning = (id: string): number => {
    const end = deadline(id)
    if (end === undefined) return Infinity
    const from = came.get(id)!
    return end - from < NOTICE_MS ? from + (end - from) / 2 : end - NOTICE_MS
  }
  const promised = (id: string): boolean => {
    const at = reminder(id)
    return at !== undefined && at <= now() && (begun().raised.get(id)?.at ?? 0) < at
  }
  /** The time that they set, and not one that Chief chose: said at an empty desk too. */
  const kept = (id: string): boolean => isSet(id) && promised(id)
  const pressing = (id: string): boolean => promised(id) || (isWarning(id) ? deadline(id) === undefined || warning(id) <= now() : isUrgent(id) || warning(id) <= now())
  /** From when on Chief may begin with it. */
  const dueAt = (id: string): number => !returned && working.has(id) ? Math.max(working.get(id)!, due(id)) : due(id)
  const due = (id: string): number => {
    // A clip played into an empty room can still be useful on the first return, while the act can be stopped.
    const told = toldOf(id)
    if (isWarning(id) && told && !promised(id)) {
      const end = deadline(id)
      return returned && !returned.isQuiet && told.isMissed && told.times === 1 && end !== undefined && end > now() ? 0 : Infinity
    }
    if (isNews(id)) {
      if (told && isIdea(id) && (told.isTheirs || told.isNotNow)) return told.due
      if (told) return returned && told.isMissed && told.times < 2 ? 0 : Infinity
      return returned || isFirst(id) || isOwed(id) ? 0 : came.get(id)! + (isLeave(id) ? LEAVE_MS : GATHER_MS)
    }
    const was = raised(id), end = deadline(id)
    if (promised(id) && (end === undefined || end > now())) return reminder(id)!
    if (end !== undefined) {
      if (was?.due === Infinity) return end <= now() ? Infinity : warning(id)
      // They spoke of something else, and that was not talked over: it is brought again while there is time to act.
      if (isPassed(was) && end > now()) return Math.min(was.due, warning(id))
      // A missed opening or a return never repeats a deadline. A time they asked for still stands, and so does the next break after a "not now".
      if (end <= now() || (was && ((!was.isTheirs && !was.isNotNow) || was.due >= end))) return Infinity
      if (was) return was.due
      return returned ? 0 : Math.min(came.get(id)! + GATHER_MS, warning(id))
    }
    // Once: whoever goes for a coffee every half an hour is not asked the same each time.
    if (returned && (!was || (was.isMissed && was.times < 2))) return 0
    return was ? was.due : came.get(id)! + GATHER_MS
  }
  const hold = (ids: string[], at: number): Hold | undefined => {
    const { pro, quiet, locked, there, isGone, isTalking, onLive, endedAt, notYet } = around(), before = begun()
    if (!pro) return { why: 'no Pro is there' }
    if (quiet) return { why: 'the Pro is set quiet' }
    if (locked) return { why: 'the computer is locked' }
    // A warning has its own clock. Who sits there and touches nothing can still hear it; at an empty desk it waits for them. A time that they set is kept: they were told that Chief would ask then.
    if (!there && !ids.some((id) => (isGone ? kept(id) : promised(id) || isWarning(id)))) return { why: 'they are away' }
    if (isTalking) return { why: 'they are talking' }
    if (onLive) return { why: 'they are at LIVE', until: at + BACK_MS }
    if (notYet !== undefined) return { why: 'they have never spoken with Chief: it says who it is first, and what it found once it has read their agents', until: notYet }
    if (at < endedAt + AFTER_MS && !ids.some((id) => isOwed(id) || promised(id) || (isWarning(id) && deadline(id) === undefined) || (warning(id) <= at && !(isPassed(raised(id)) && deadline(id)! > endedAt + AFTER_MS)))) return { why: 'a talk ended less than a minute ago', until: endedAt + AFTER_MS }
    // Not now, for a time they named or the one their wish for quiet set: a warning that something is about to go against their word
    // still comes, as it does when they are away.
    const notNow = Math.max(before.until, before.hush)
    if (at < notNow && !ids.some((id) => promised(id) || isWarning(id))) return { why: 'they said not now', until: notNow }
    // One whose time is near is never held back for that: it lay there past it (2026-12-31).
    const isNearEnd = (id: string): boolean => !raised(id) && (deadline(id) ?? Infinity) <= at + NOTICE_MS
    const presses = ids.some((id) => pressing(id) || isOwed(id) || raised(id)?.isTheirs || isNearEnd(id)), isPressing = returned !== undefined || presses
    // They may send a prompt off half a minute after a no, and that is a moment for all else.
    if (at < before.noAt + APART_MS && !presses) return { why: 'they wanted none less than ten minutes ago', until: before.noAt + APART_MS }
    const shutUntil = before.shutAt + SHUT_MS
    if (at < shutUntil && !ids.some((id) => {
      if (promised(id) || isOwed(id)) return true
      const end = deadline(id)
      return end === undefined ? returned !== undefined || isUrgent(id) || raised(id)?.isTheirs || (isBack(id) && !raised(id)) : end <= shutUntil
    })) return { why: 'they tapped the last talk shut', until: shutUntil }
    // Nobody took up the last one, and it waits still: they are at something else, and are not asked anew with each that comes. Every 90 s
    // for half an hour it had been twenty times "Got a minute?".
    // One that waits at its own screen waits as any other: that it is told once, as news are, makes it none (2026-12-31).
    const isWaiting = (id: string): boolean => !isNews(id) || isLeave(id)
    const isLetBe = waits().some(({ id }) => { const was = raised(id); return isWaiting(id) && was?.isMissed === true && was.at >= before.at })
    if (at < before.at + APART_MS && !isPressing && !ids.some((id) => isWaiting(id) && !raised(id) && !isLetBe)) return { why: 'Chief began a talk less than ten minutes ago', until: before.at + APART_MS }
    return undefined
  }
  /** Since when each of these waits, or was last brought, and how often for nothing. As they come back all of it waits since then. */
  const waitings = (ids: string[], at: number): Waiting[] => {
    // Of what they asked for only their hands are waited for: it needs no better moment than that.
    const all = ids.map((id) => { const was = raised(id); return isOwed(id) ? { since: 0, tries: 0 } : { since: returned ? returnedAt : was?.at ?? came.get(id) ?? at, tries: (was?.times ?? 0) - (was?.heard ?? 0) } })
    return all.length ? all : [{ since: returned ? returnedAt : at, tries: 0 }]
  }
  /** One look has one clock, [at]: asked by one that went on since, a moment that is there was none yet by a millisecond, each time anew.
   *  What Chief says by itself waits for a moment at which they would take it. What is urgent, their own time and the first words go at once, and take the rest with them; what they asked for as their hands rest.
   *  Undefined: it is one now. */
  const notYet = (ids: string[], at: number): (Next & { isSet?: true }) | undefined => {
    // Said once at once, what is urgent waits as all else does: unanswered, it came every ten minutes whatever they did.
    const isAtOnce = (id: string): boolean => isFirst(id) || isOwed(id) || raised(id)?.isTheirs === true || (pressing(id) && (!raised(id) || promised(id) || warning(id) <= at))
    if (ids.some(isAtOnce)) {
      const setAt = (id: string): number | undefined => (isUrgent(id) || isWarning(id) || warning(id) <= at ? undefined : promised(id) ? reminder(id) : raised(id)?.isTheirs ? raised(id)!.due : isOwed(id) ? came.get(id) : undefined)
      const first = ids.filter(isAtOnce), its = first.map(setAt), until = its.includes(undefined) ? 0 : Math.min(...(its as number[])) + VOICES_MS, areOwed = first.every(isOwed)
      if (at < until && moment.isVoices()) return { at: until, why: `it is ${areOwed ? 'what they asked for' : 'the time that was set'}, and people talk near the Pro: it waits until they are through, a minute at most`, isSet: true }
      if (!areOwed) return undefined
    }
    const next = moment.next(waitings(ids, at), around().didAt, at)
    return next.at > at ? next : undefined
  }
  // A hold on another row must never replace a deadline's wake-up. Once it comes due, a hard hold
  // still wins: a change of presence or of the Pro will poke us again.
  const wait = (ms: number): void => {
    clearTimeout(timer)
    if (isClosed) return
    const at = now()
    for (const id of open()) {
      if ((raised(id) && !isPassed(raised(id))) || deadline(id) === undefined) continue
      const warn = warning(id)
      if (warn > at) ms = Math.min(ms, warn - at)
    }
    if (Number.isFinite(ms)) timer = setTimeout(() => { void attempt() }, Math.max(0, ms))
  }
  /** What was let be at the last look because they talk with its agent: while they still do, only its deadline wakes Chief. */
  let withIt = new Set<string>()
  const comesAt = (id: string): number => withIt.has(id) && withUntil(id) > now() ? Math.min(warning(id), withUntil(id)) : dueAt(id)
  const rest = (): void => { const next = Math.min(...open().map(comesAt)); if (Number.isFinite(next)) wait(next - now()); else clearTimeout(timer) }
  /** What else comes due before that break is not held back by it: a time they said is none that waits for one. */
  const waitFor = (next: Next, at: number): void => {
    wait(Math.min(next.at, ...open().map(comesAt).filter((due) => due > at)) - at)
  }
  const attempt = async (): Promise<void> => {
    if (isBeginning || isClosed) return
    forBreak = undefined
    const all = open().filter((id) => dueAt(id) !== Infinity)
    let at = now()
    if (!returned?.finished && !all.some((id) => dueAt(id) <= at)) {
      returned = undefined
      return rest()
    }
    // With the first of them goes all that came up meanwhile.
    // Leave to run a command not as long as that: what is near it.
    // And with one that is brought again, those brought again within the hour.
    const isAgain = (id: string): boolean => !isNews(id) && raised(id) !== undefined && !raised(id)!.isTheirs
    const again = all.some((id) => isAgain(id) && dueAt(id) <= at)
    const first = Math.min(...all.filter((id) => warning(id) <= at && dueAt(id) <= at).map((id) => deadline(id)!))
    const together = (id: string): boolean => Number.isFinite(first) && !raised(id) && (deadline(id) ?? Infinity) <= first + NOTICE_MS
    const ids = all.filter((id) => (isNews(id) ? dueAt(id) < (isLeave(id) ? at + GATHER_MS : Infinity) : !raised(id)) || dueAt(id) <= at || (again && isAgain(id) && dueAt(id) <= at + AGAIN_WITH_MS))
    // What its agent works on is let be: it is on the list.
    isBeginning = true
    const still = await Promise.all(ids.map(async (id) => returned || isNews(id) || isWarning(id) || pressing(id) || together(id) ? 1 : Number(await Promise.resolve(isStill(id)).catch(() => true))))
    isBeginning = false
    if (isClosed) return
    // An answer or the deadline itself may have come while the agent was being checked.
    at = now()
    const waiting = new Set(open())
    const frees = new Map(ids.map((id, i) => [id, still[i]!]))
    const ready = ids.filter((id, i) => {
      if (!waiting.has(id) || dueAt(id) === Infinity) return false
      if (still[i] || pressing(id)) return true
      working.set(id, Math.min(at + LOOK_MS, warning(id)))
      held(id, 'its agent works on: it waits on the list')
      return false
    })
    // Part 5: they see it there themselves. Leaving it is a prompt to another, or going: the next look is theirs.
    withIt = new Set(ready.filter((id) => withUntil(id) > at && warning(id) > at && !raised(id)?.isTheirs && !isWarning(id) && !promised(id)))
    for (const id of withIt) held(id, 'they are talking with its agent: it waits until they leave it')
    // Said at its time, and nobody was there: it is the first they hear of.
    const priority = (id: string) => promised(id) || (isSet(id) && raised(id)?.isMissed === true) || (isWarning(id) && dueAt(id) <= at) || (deadline(id) ?? Infinity) <= at + NOTICE_MS
    // A warning goes first. Otherwise lead with the answer that frees the most agents, preserving list order on ties.
    ready.sort((a, b) => Number(priority(b)) - Number(priority(a)) || frees.get(b)! - frees.get(a)!)
    ids.splice(0, ids.length, ...ready.filter((id) => !withIt.has(id)))
    const owes = returned || ids.some(priority) ? [] : ids.filter(isOwed)
    if (owes.length) ids.splice(0, ids.length, ...owes)
    // Nothing else goes to an empty desk with a time they set.
    if (around().isGone && ids.some(kept)) {
      for (const id of ids) if (!kept(id)) held(id, 'they are away')
      ids.splice(0, ids.length, ...ids.filter(kept))
    }
    if (!returned?.finished && !ids.some((id) => dueAt(id) <= at)) return rest()
    const no = hold(ids, at)
    if (no) {
      for (const id of ids) held(id, no.why)
      // What comes due before that may pass what holds these.
      return no.until === undefined ? wait(Infinity) : waitFor({ at: no.until, why: no.why }, at)
    }
    // That another app frees the microphone is a moment, and only a look tells.
    const next = wasMicHeld ? undefined : notYet(ids, at)
    if (next) {
      for (const id of ids) held(id, next.why)
      forBreak = waitings(ids, at)
      isForVoices = next.isSet === true
      return waitFor(next, at)
    }
    isBeginning = true
    // Looked at once, as it would begin, and not while anything else holds it back.
    const isHeld = await isMicHeld().catch(() => undefined)
    if (isHeld) {
      isBeginning = false
      for (const id of ids) held(id, "another app has the computer's microphone")
      wasMicHeld = true
      return wait(MIC_AGAIN_MS)
    }
    if (wasMicHeld) {
      wasMicHeld = false
      comesBack({ finished: returned?.finished ?? 0, isQuiet: true })
    }
    // The look can take over a second: what came in it counts, and a key they pressed.
    at = now()
    if (hold(ids, at) || notYet(ids, at) || ids.some((id) => !open().includes(id))) {
      isBeginning = false
      return attempt()
    }
    const told = await begin(ids, returned, waitings(ids, at), isHeld === false).catch(() => undefined)
    isBeginning = false
    if (!told) {
      for (const id of ids) held(id, 'the Pro did not take it')
      return wait(Math.min(AGAIN_MS, SOON_MS * 2 ** refused++))
    }
    refused = 0
    // Who Chief is came first, by itself: what became of their work meanwhile is still to be told.
    if (told.length === ids.length && !(returned?.finished && told.some(isFirst))) returned = undefined
    rest()
  }
  // What waited as Chief started and was never brought is brought: to them it is news.
  if (came.size) wait(BACK_MS)

  return {
    changed() { working = new Map(); void attempt() },
    back(finished) {
      comesBack({ finished })
      wait(BACK_MS)
    },
    taken() {
      // Whether it is free by the time Chief may begin again, only a look tells.
      wasMicHeld = true
      comesBack({ finished: 0, isQuiet: true })
      wait(BACK_MS)
    },
    poke() {
      const { quiet } = around()
      if (wasQuiet && !quiet) comesBack({ finished: 0, isQuiet: true })
      wasQuiet = quiet
      if (returned || waits().length) wait(BACK_MS)
    },
    // No agent is asked anything then: that is for the moment itself.
    moved() {
      const at = now()
      if (forBreak === undefined || isBeginning) return
      if (isForVoices) { if (!moment.isVoices()) wait(0) } else waitFor(moment.next(forBreak, around().didAt, at), at)
    },
    close() { isClosed = true; clearTimeout(timer) },
  }
}

const upper = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
const count = (n: number, tongue: Tongue): string => COUNTS[tongue][n] || String(n)
type Ways = Record<Tongue, Array<(topic: string) => string>>
const BACK: Record<Tongue, string[]> = { en: ['Welcome back.', 'There you are.'], vi: ['Về rồi à!', 'Mừng về lại.'] }
const named = (names: string[], tongue: Tongue): string => names.join(tongue === 'vi' ? ' và ' : ' and ')
/** What they had asked for is done, by whose it is: from three on only how many, and "which ones?" gets the names. */
function doneSaid(names: string[], tongue: Tongue): string {
  const n = names.length
  if (!n) return ''
  if (tongue === 'vi') return n > 2 ? `Xong ${count(n, tongue)} việc rồi.` : `${named(names, tongue)}${n > 1 ? ' đều' : ''} làm xong rồi.`
  return n > 2 ? `${upper(count(n, tongue))} tasks are done.` : `${named(names, tongue)} ${n > 1 ? 'are' : 'is'} done.`
}
/** Its turn is over, and nobody could say that what they asked for is done. */
function stoppedSaid(names: string[], tongue: Tongue): string {
  const n = names.length
  if (!n) return ''
  const who = n > 2 ? `${upper(count(n, tongue))} agent${tongue === 'vi' ? '' : 's'}` : named(names, tongue)
  return tongue === 'vi' ? `${who} đã dừng.` : `${who} ${n > 1 ? 'have' : 'has'} stopped.`
}
function brokenSaid(names: string[], tongue: Tongue): string {
  const n = names.length
  if (!n) return ''
  const who = n > 2 ? `${upper(count(n, tongue))} agent${tongue === 'vi' ? '' : 's'}` : named(names, tongue)
  return tongue === 'vi' ? `${who} gặp lỗi nên đã dừng.` : `${who} stopped because of an error.`
}
/** Whose work was done while they were away, whose turn was over with nobody able to say that it is, and whose stopped on an error. */
export interface Meanwhile { done?: string[]; stopped?: string[]; broken?: string[] }
/** What became of their work while they were away. */
export const meanwhileSaid = ({ done = [], stopped = [], broken = [] }: Meanwhile, tongue: Tongue): string => [doneSaid(done, tongue), stoppedSaid(stopped, tongue), brokenSaid(broken, tongue)].filter(Boolean).join(' ')
/** What is no topic, but whose it is. */
const isBare = (topic: string, agent: string): boolean => !topic || topic === agent || /['’]s (?:question|news)$|^câu hỏi của /u.test(topic)
/** Who asks, or has news, and about what. What has no topic of its own is a question alone. */
function asksOf(one: Waits, broken: string[], tongue: Tongue, isFirst = false): string {
  const { agent, isTold } = one, topic = topicIn(one, tongue), isBare_ = isBare(topic, agent), about = inWords(topic, tongue)
  // That it stopped is what it has to say.
  const asks = broken.includes(agent) ? '' : isTold ? tongue === 'vi' ? `${agent} ${isBare_ ? 'có chuyện muốn báo' : `có tin về ${about}`}. ` : `${agent} has ${isBare_ ? 'something for you' : `news about ${about}`}. ` : tongue === 'vi' ? `${agent} ${isBare_ ? 'có câu hỏi' : `hỏi về ${about}`}. ` : `${agent} has a question${isBare_ ? ' for you' : ` about ${about}`}. `
  // By itself it asks for a moment of theirs, once it has said what for.
  return `${asks}${tongue === 'vi' ? 'Nghe luôn không?' : isFirst && !isBare_ ? 'Got a minute?' : 'Want to hear it?'}`
}
/** With what they know of, and that still waits. */
const stillAbout = (topic: string): string => topic.startsWith('câu hỏi của ') ? topic : `chuyện ${topic}`
const STILL: Ways = {
  en: [(topic) => `Back to ${topic}. Got a minute now?`, (topic) => `About ${topic} again. Good time?`],
  vi: [(topic) => `Vẫn còn ${stillAbout(topic)}. Rảnh chưa?`, (topic) => `Lại ${stillAbout(topic)} đây. Nghe chút nhé?`],
}
/** An agent's question comes back. [isHeard]: they have heard the question itself, and not only that there is one. [before]: what it began with the last time, as nothing is said twice running. */
const stillAsks = (who: string, isHeard: boolean, tongue: Tongue, before = ''): string => {
  const vi = tongue === 'vi', waits = vi ? `${who} vẫn đang chờ trả lời.` : `${who}${/s$/iu.test(who) ? ' is' : "'s"} still waiting.`, isSame = before.includes(waits)
  if (vi) return `${isSame ? `${who} vẫn đang chờ.` : waits} Nghe ${isHeard ? 'lại ' : ''}câu hỏi nhé?`
  return isSame ? `${who} still needs your answer. Want to hear ${isHeard ? 'it again' : 'the question'}?` : `${waits} Want to hear the question${isHeard ? ' again' : ''}?`
}
/** Several: how many, and whose the first of them is and about what. The name stays as they come back to it, so that they know who waits. */
function severalSaid(all: Waits[], isAgain: boolean, tongue: Tongue): string {
  const [{ agent, isTold }] = all as [Waits], topic = topicIn(all[0]!, tongue), about = isBare(topic, agent) ? undefined : inWords(topic, tongue), n = count(all.length, tongue)
  if (tongue === 'vi') return `${isAgain ? 'Vẫn còn' : 'Có'} ${n} việc cần quyết. Trước hết, ${agent} ${isTold ? about ? `có tin về ${about}` : 'có chuyện muốn báo' : about ? `hỏi về ${about}` : 'có câu hỏi'}.`
  return `${upper(n)} things ${isAgain ? 'still ' : ''}need your attention. First up, ${agent}${/s$/iu.test(agent) ? "'" : "'s"} ${isTold ? 'news' : 'question'}${about ? ` about ${about}` : ''}.`
}
/** The words it begins with. [times]: how often it has begun before, so that it is never the same twice in a row. */
export function openingSaid(all: Waits[], { done, stopped, broken = [], isBack, isAgain, isHeard = false, before, times, tongue, by, now = Date.now() }: Meanwhile & { isBack?: boolean; isAgain?: boolean; isHeard?: boolean; /** What Chief said as it last began with this one. */ before?: string; times: number; tongue: Tongue; by?: number; now?: number }): string {
  const news = meanwhileSaid({ done, stopped, broken }, tongue), greeting = isBack ? BACK[tongue][times % BACK[tongue].length] : ''
  if (news && by !== undefined && all.length) return [greeting, news, openingSaid(all, { times, tongue, by, now })].filter(Boolean).join(' ')
  if (by !== undefined && all.length) {
    const its = topicIn(all[0], tongue), topic = inWords(its, tongue), n = count(all.length, tongue)
    const when = clockSaid(by, now, tongue)
    if (all.length === 1 && !all[0].isTold) {
      const isBare_ = isBare(its, all[0].agent)
      return tongue === 'vi' ? `${all[0].agent} ${isAgain ? 'vẫn ' : ''}cần câu trả lời${isBare_ ? '' : ` về ${topic}`} trước ${when}.` : `${all[0].agent} ${isAgain ? 'still ' : ''}needs your answer${isBare_ ? '' : ` about ${topic}`} by ${when}.`
    }
    if (all.length === 1 && isBare(its, all[0].agent)) return tongue === 'vi' ? `${all[0].agent} có chuyện muốn báo, cần quyết định trước ${when}.` : `${all[0].agent} has something for you, by ${when}.`
    if (tongue === 'vi') return `${all.length > 1 ? `Có ${n} việc, ${topic}` : upper(topic)} ${isAgain ? 'vẫn ' : ''}cần quyết định trước ${when}.`
    return `${all.length > 1 ? `${upper(n)} things ${isAgain ? 'still ' : ''}need you, ${topic} first,` : `${upper(topic)} ${isAgain ? 'still ' : ''}${isMany(topic) ? 'need' : 'needs'} you`} by ${when}.`
  }
  const n = all.length
  if (n > 1) return [greeting, news, severalSaid(all, isAgain === true, tongue)].filter(Boolean).join(' ')
  const [one] = all
  if (!one || isBack || news) return [greeting, news, one ? asksOf(one, broken, tongue) : ''].filter(Boolean).join(' ')
  if (isAgain && !one.isTold) return stillAsks(one.agent, isHeard, tongue, before)
  const topic = topicIn(one, tongue)
  if (!isAgain || isBare(topic, one.agent)) return asksOf(one, [], tongue, true)
  return STILL[tongue][times % STILL[tongue].length](inWords(topic, tongue))
}

/** As quiet ends: how many things still need them, [asks] and [leaves] of them, leave to run a command by its own sentence [leave], and then the
 *  first question itself, as Chief brings it [first]. Only what is open: nothing said where none is. */
export function quietOverSaid({ asks, first, leave, leaves, tongue }: { asks: number; first?: string; leave: string; leaves: number; tongue: Tongue }): string {
  const n = asks + leaves
  if (!n) return ''
  const head = tongue === 'vi' ? n === 1 ? 'Vẫn còn một việc cần quyết.' : `Vẫn còn ${count(n, tongue)} việc cần quyết.`
    : n === 1 ? 'One thing still needs your attention.' : `${upper(count(n, tongue))} things still need your attention.`
  return [head, leave, asks ? first : ''].filter(Boolean).join(' ')
}

/** What came of an order of theirs, [news], and then what of [all] needs them, if anything does. */
export function newsAndSaid(news: string, all: Waits[], { isBack, tongue }: { isBack?: boolean; tongue: Tongue }): string {
  const n = all.length, its = n ? topicIn(all[0], tongue) : '', topic = inWords(its, tongue)
  if (n === 1 && isBare(its, all[0].agent)) return `${isBack ? (tongue === 'vi' ? 'Về rồi à! ' : 'Welcome back. ') : ''}${news} ${tongue === 'vi' ? `${all[0].agent} ${all[0].isTold ? 'có chuyện muốn báo' : 'có câu hỏi'}. Rảnh không?` : `And ${all[0].agent} has ${all[0].isTold ? 'something' : 'a question'} for you. Got a minute?`}`
  if (tongue === 'vi') return `${isBack ? 'Về rồi à! ' : ''}${news}${n ? n === 1 ? ` Còn ${topic} đang chờ. Rảnh không?` : ` Còn ${count(n, tongue)} việc đang chờ, ${topic} trước. Rảnh không?` : ''}`
  return `${isBack ? 'Welcome back. ' : ''}${news}${n ? n === 1 ? ` And ${topic} ${isMany(topic) ? 'need' : 'needs'} you. Got a minute?` : ` And ${count(n, tongue)} things need you, ${topic} first. Got a minute?` : ''}`
}

/** A first count gives away no project name and asks for no decision. */
export function restOfFirst(n: number, isReading: boolean, tongue: Tongue): string {
  if (tongue === 'vi') return n ? `${isReading ? 'Mới có' : 'Có'} ${count(n, tongue)} việc cần quyết.` : isReading ? 'Chưa thấy việc nào cần quyết.' : 'Hiện không có gì cần quyết.'
  if (!n) return isReading ? 'Nothing needs you so far.' : 'Nothing needs you right now.'
  return `${n === 1 ? 'One thing needs' : `${upper(count(n, tongue))} things need`} you${isReading ? ' so far' : ''}.`
}

const helloSaid = (tongue: Tongue, readsOutside?: boolean): string => tongue === 'vi'
    ? `Chào, Chief đây. Chief đọc các cuộc trò chuyện với agent trong Harness${readsOutside ? ' và trong các ứng dụng khác' : ''}.`
    : `Hi, I'm Chief. I read your conversations with agents in Harness${readsOutside ? ' and in other apps' : ''}.`
/** What tells them that Chief reads the agents of other apps: that alone, or its first words. */
const TELLS_APPS = (['en', 'vi'] as const).flatMap((tongue) => [helloSaid(tongue, true), SAID.readsApps[tongue].replace(/\[\w+\] /g, '')])
export const tellsApps = (said: string): boolean => TELLS_APPS.some((one) => said.includes(one))

export function introSaid(n: number, { agents, isReading, tongue, readsOutside }: { agents: number; isReading: boolean; tongue: Tongue; readsOutside?: boolean }): string {
  const hello = helloSaid(tongue, readsOutside)
  if (!agents && !n) return `[happy] ${hello} ${tongue === 'vi' ? 'Chưa thấy agent nào.' : "I haven't seen any of your agents yet."}`
  if (isReading && !n) return `[happy] ${hello} ${tongue === 'vi' ? 'Vẫn đang đọc.' : "I'm still reading."}`
  return `[happy] ${hello} ${restOfFirst(n, isReading, tongue)}`
}

/** What they ask of Chief itself. `hearsMe`: whether it hears them now. `there`: whether it is on. `off`: how to have it quiet. `hears`: when its microphone is open.
 *  `light`: to have its light otherwise. `near`: who hears them. `kept`: whether that is private, where it goes, and what is kept of it.
 *  `new`: what this version of it brings, or is new on their Pro. `fast`: how soon it answers. `voice`: whose voice it has. `voices`: whether it has another. */
export type OfItself = 'hearsMe' | 'there' | 'test' | 'this' | 'who' | 'how' | 'send' | 'off' | 'hears' | 'light' | 'near' | 'kept' | 'new' | 'fast' | 'voice' | 'voices'
const YOU = '(?:you|chief|this(?: thing)?)', EVER = '(?:always|ever|still|really|also)', ALL_THE_TIME = '(?:all (?:the time|day)|every ?thing|always|constantly|when i m not talking to you|to (?:me|us)|me|us|now|right now)'
const TO_IT = '(?:hello|hi|hey|sorry|excuse me|um|uh|chief|alo|a lô|ê|này)'
const HEARS_IT = `(?:${TO_IT} )*(?:can|could|do|did) you (?:still |even |actually |really )?hear (?:me|us)(?: (?:now|okay|ok|all right|alright|well|clearly|at all|from here|yet|there|from there|or not))*(?: ${TO_IT})*`
  + `|(?:${TO_IT} )*(?:em |bạn )?(?:có |còn |vẫn )*nghe (?:(?:được|rõ|thấy|anh|chị|tôi|mình|em|gì|nói) )*(?:không|hông|hả)(?: (?:vậy|thế|đó|đấy|em|ạ|nhỉ|chief|alo|a lô))*`
/** Said over, as who gets no answer says it. */
const HEARS_ME = `(?:${HEARS_IT})(?: (?:${HEARS_IT}))*`
const THERE = '(?:is )?any(?:one|body) (?:there|here|home)|are you (?:still )?(?:there|on|awake|listening|alive)|(?:có )?ai (?:đó|ở đó) không|(?:em |chief )?(?:có )?nghe (?:(?:rõ|thấy) )?(?:gì )?chưa'
  + '|is (?:this|it)(?: thing)? (?:on|working|alive|awake)|does (?:this|it)(?: thing)? work|is (?:some(?:one|body)|any(?:one|body)) (?:there|here|home)|(?:hello )?is any(?:one|body) there'
const ANYBODY = '(?:any(?:one|body)|some(?:one|body)|other people|others|the others|people|(?:my|our|the) (?:boss|manager|colleagues?|team|coworkers?|neighbou?rs?|family|wife|husband|partner|kids?|office|others|people(?: (?:here|next door))?))(?: else)?'
/** What they say here, and "this" for it. */
const SAID_HERE = '(?:(?:all |everything |anything |any )?(?:of )?(?:what (?:i|we) (?:say|said)(?: (?:here|to you))?|my (?:voice|words|data)|our (?:talks?|conversations?)|this (?:talk|conversation|chat)|the (?:audio|sound|recordings?|data)|recordings)|(?:everything|anything) (?:i|we) say|(?:all )?(?:this|that|it)(?: all)?)'
/** Said only to hear whether it hears: with a question before them "testing" may be the answer. */
const A_TEST = '(?:(?:testing|test|mic check|one two(?: three)?|1 2(?: 3)?|a lô|alo|thử mic|một hai(?: ba)?)(?: |$))+'
const VERSION = '(?:this|the|that|your|its) (?:(?:new|latest|last|newest) )?(?:version|update|release|upgrade)', BAN = '(?:bản|phiên bản|bản cập nhật)(?: (?:cập nhật|này|mới|vừa rồi|lần này))*', OR_SO = '(?: (?:mới|hay|khác|hơn|vậy|thế|không|nhỉ|à|hả))*'
/** The Pro as theirs, or this one: "the Pro", and "our Pro", is what somebody's agents build. */
const THEIR_PRO = '(?:my|this) (?:new )?(?:harness )?pro', PRO_CỦA = '(?:(?:con|cái|chiếc) )?pro (?:này|của (?:anh|chị|em|tôi|mình))'
const ANSWERS_THEM = '(?:answer|reply|respond|react)(?: (?:to )?(?:me|us))?', TRẢ_LỜI = '(?:trả lời|phản hồi)', NHÉ = '(?: (?:vậy|thế|quá|nhỉ|hả|à|không|nào))*'
/** What changed in Chief, said of "you": of an agent as well, where something else was spoken of. */
const YOU_CHANGED = ['what (?:did|have) you (?:change|changed|improve|improved|update|updated)(?: (?:about|in) (?:you|yourself))?', 'what(?: s| is) (?:new|different|better) (?:with|about|in) (?:you|chief)', 'what can you do now(?: that you couldn t(?: do)?(?: before)?)?', `(?:em|chief) (?:mới |vừa |có )*(?:đổi|thay đổi|cải tiến|khác) (?:gì|cái gì|những gì)${OR_SO}`]
/** And by itself: how everything goes, but right after "The new version is on." it is of that. */
const IS_NEW = ['what(?: s| is) (?:new|different|better|changed|in it)', 'what(?: has)? changed', 'anything new', 'what does it (?:do|bring|change)', `(?:có )?(?:gì|cái gì) (?:mới|khác|thay đổi)${OR_SO}`, `(?:khác|đổi|thay đổi) (?:gì|cái gì|chỗ nào|sao)${OR_SO}`]
const OF_ITSELF: Array<[OfItself, string[]]> = [
  ['hearsMe', [HEARS_ME]],
  ['there', [THERE]],
  ['test', [A_TEST]],
  // With a question before them it is that they mean.
  ['this', ['what(?: s| is) this(?: thing)?', '(?:cái )?(?:này|đây) là (?:gì|cái gì)(?: (?:vậy|thế|đây))*']],
  ['hears', [`(?:are|r) you ${EVER} (?:listening|recording)(?: ${ALL_THE_TIME})*`, `(?:are|r) you recording(?: ${ALL_THE_TIME})*`, `(?:are|r) you listening ${ALL_THE_TIME}(?: ${ALL_THE_TIME})*`, `(?:do|can) you (?:${EVER} )?(?:listen|hear|record)(?: ${ALL_THE_TIME})+`, 'when (?:do|are|can) you (?:listen|listening|hear me|record|recording)(?: to me)?', 'is the (?:microphone|mic) (?:always )?(?:on|open)(?: all the time)?',
    '(?:em |chief )?(?:có )?(?:nghe|ghi âm|thu âm)(?: (?:suốt|lén|hết|cả ngày|liên tục|anh|chị|tôi|mình))+(?: (?:không|à|hả|ngày|luôn))*', '(?:em |chief )?(?:khi nào|lúc nào) (?:thì )?(?:em |chief )?nghe']],
  ['near', [`who (?:all |else )?(?:(?:can|could) )?(?:(?:is |s )?listening|hears?|listens?)(?: (?:else|in|to|me|us|you|this|that|it|now|right now|here|what (?:i|we) say))*`, `(?:can|could|do|does|will|would) ${ANYBODY} (?:also )?(?:over)?(?:hear|listen)(?: (?:in|to|me|us|you|this|that|now|right now|what (?:i|we) say))*`, `(?:is|are) ${ANYBODY} (?:listening|hearing)(?: (?:in|to|me|us|you|this|that|now|right now|what (?:i|we) say))*`,
    '(?:(?:còn|có) )*ai (?:khác )?(?:(?:đang|có thể|có) )*nghe(?: (?:được|thấy|lén|anh|chị|tôi|mình|nói|này|cái này|không|vậy|thế|nữa))*', '(?:người khác|mọi người|sếp|đồng nghiệp)(?: (?:của )?(?:anh|chị|tôi|mình))? (?:(?:có|cũng|đang) )*nghe(?: (?:được|thấy|lén|anh|chị|tôi|mình|nói|không|vậy))*']],
  ['kept', [`(?:is|are) (?:${SAID_HERE}|we|you)(?: (?:being|all|really|totally|completely|still))* (?:private|confidential|secret|recorded|secure|encrypted|anonymous|stored|saved|logged|kept(?: private)?)`, '(?:am i|are we) (?:being )?recorded', `how (?:private|secure|confidential) (?:is|are) (?:${SAID_HERE}|you|we)`,
    `do you (?:keep|store|save|log|record|share|sell) ${SAID_HERE}(?: (?:somewhere|anywhere|(?:to|with) any(?:one|body)))?`, `where (?:does|do|is|are) ${SAID_HERE} (?:go|going|end up|stored|saved|kept|sent|processed)(?: to)?`, `what (?:happens|do you do) (?:to|with) ${SAID_HERE}`,
    `who (?:else )?(?:(?:can|could) )?(?:sees?|reads?|gets?|has access to) ${SAID_HERE}`, `(?:can|could|does|do|will) ${ANYBODY} (?:see|read|get) ${SAID_HERE}`,
    '(?:(?:cái|chuyện|cuộc nói chuyện) này|nói chuyện(?: ở đây| này)?|ở đây)(?: (?:có|được|là))* (?:riêng tư|bảo mật|bí mật|kín|ghi âm|thu âm|ghi lại|lưu lại)(?: (?:không|à|hả|vậy))*', '(?:em |chief )?có (?:bị )?(?:ghi âm|thu âm)(?: (?:không|à|hả|vậy))*',
    '(?:em |chief )?(?:có )?(?:lưu|giữ|ghi)(?: lại)? (?:lời|giọng|tiếng|những gì|gì)(?: (?:của|anh|chị|tôi|mình|nói|lại))* (?:không|à|hả)', '(?:dữ liệu|giọng|tiếng|lời)(?: (?:nói|này|của|anh|chị|tôi|mình))* (?:(?:được|bị|thì|sẽ) )*(?:đi|gửi|lưu|giữ|chuyển)(?: (?:đi|về|ở|tới|lại))* đâu(?: (?:vậy|thế))*']],
  ['new', [`what(?: s| is| was)? (?:new|different|changed|better|improved) (?:in|with|about|on|since) ${VERSION}`, `what(?: s| is) (?:in|inside) ${VERSION}`, `what (?:did|does|has|have) ${VERSION} (?:change|changed|bring|brought|do|done|add|added|fix|fixed|improve|improved)`, `what(?: has)? changed (?:in|with) ${VERSION}`, `(?:tell me |say something |more )?about ${VERSION}`, `what(?: s| is) ${VERSION}(?: (?:about|for))?`,
    `(?:trong )?${BAN} (?:(?:có|thì|nó|đã) )*(?:(?:gì|cái gì|những gì) (?:mới|khác|hay)|(?:khác|đổi|thay đổi|cải tiến|thêm)(?: (?:gì|cái gì|những gì))?)${OR_SO}`, `(?:có )?(?:gì|cái gì|những gì) (?:mới|khác|thay đổi|hay) (?:trong|ở|so với) ${BAN}${OR_SO}`]],
  ['new', [`(?:what(?: s| is) (?:new|different|better)|what(?: has)? changed|(?:is there )?anything new) (?:on|with|in|about) ${THEIR_PRO}`, `${PRO_CỦA} (?:(?:có|thì|nó|đã) )*(?:gì|cái gì|những gì) (?:mới|khác)${OR_SO}`, `(?:có )?(?:gì|cái gì|những gì) (?:mới|khác) (?:trên|trong|ở|với) ${PRO_CỦA}${OR_SO}`]],
  ['fast', [`how (?:fast|quick|quickly|soon) (?:do|can|will|would) you (?:usually |normally |mostly )?${ANSWERS_THEM}`, 'how (?:fast|quick|slow) (?:are|r) you', 'why (?:are|r) you (?:(?:so|this|that|always|being) )*slow(?: (?:today|now))?', `how long (?:do|does|will|would) (?:it (?:usually )?take(?: for)? you|you (?:usually )?(?:take|need)) (?:to|till you|until you) ${ANSWERS_THEM}`, `why (?:do|does|did) (?:it take you|you (?:always )?take) (?:so|this|that) long(?: to ${ANSWERS_THEM})?`,
    `(?:em|chief) (?:thường )?${TRẢ_LỜI} (?:nhanh|chậm|lâu|mau)(?: (?:cỡ|tới|đến|mức|như thế))*${NHÉ}`, `(?:em|chief) (?:thường )?(?:${TRẢ_LỜI} (?:mất |hết |cần )?bao lâu|(?:mất |hết |cần )?bao lâu (?:(?:thì|mới|để) )*${TRẢ_LỜI})${NHÉ}`, `(?:(?:tại|vì) )?sao (?:em|chief) (?:${TRẢ_LỜI} )?(?:chậm|lâu)${NHÉ}`]],
  ['voice', ['(?:what|which|whose) (?:kind of )?voice (?:is (?:that|this|it|yours)|are you(?: (?:using|speaking (?:in|with)))?|(?:do|did) you (?:have|use|speak (?:in|with)))', 'what(?: s| is) your voice(?: called)?', '(?:is|was) (?:that|this|it) (?:a |your )?(?:own |real |human |computer |robot |ai )+voice', 'is your voice (?:a )?(?:real|human|computer|robot|ai|fake|recorded)(?: (?:one|person))?',
    '(?:đây|đó) là giọng (?:của )?(?:ai|gì|nào)(?: (?:vậy|thế|đó|đấy))*', '(?:cái )?giọng (?:này|đó|(?:của )?(?:em|chief)) (?:là )?(?:(?:giọng|của) )*(?:ai|gì|nào)(?: (?:vậy|thế))*', '(?:em|chief) (?:đang )?(?:dùng|xài|nói|có) giọng (?:của )?(?:ai|gì|nào)(?: (?:vậy|thế))*']],
  ['voices', ['(?:can|could) (?:i|we|you) (?:change|switch|pick|choose|swap) your voice', '(?:do you have|have you got|(?:can|could) i (?:have|get|pick|choose)) (?:any |an|a )?(?:other|more|different) voices?', 'how many voices do you have', '(?:em|chief) (?:có )?đổi (?:được )?giọng(?: khác)?(?: được)? không']],
  ['off', [`(?:how|where) (?:do|can|would|should) (?:i|we|you) (?:turn|switch|shut) ${YOU} (?:off|down|up)`, `(?:how|where) (?:do|can|would|should) (?:i|we) (?:turn|switch|shut) (?:off|down|up) ${YOU}`, `(?:how|where) (?:do|can|would|should) (?:i|we) (?:mute|silence|stop|pause|disable|quiet|interrupt) ${YOU}`, `(?:how|where) (?:do|can|would|should) (?:i|we) (?:make|get|have) ${YOU} (?:to )?(?:be |keep |stay )?(?:quiet|silent|shut up|stop(?: talking| speaking)?)`, `can (?:i|we) (?:turn|switch) ${YOU} off`, `can (?:i|we) (?:mute|silence|pause) ${YOU}`,
    `(?:làm sao|làm thế nào|cách nào)(?: để)? (?:tắt|cho|bắt|ngắt) (?:em|chief|cái này|nó)(?: (?:im|dừng))?`, `(?:tắt|ngắt) (?:em|chief|cái này) (?:sao|thế nào|như thế nào|kiểu gì)`]],
  // To a wish about its light Chief asked back what they meant, after seven seconds (2026-12-30). "Your": the light is what some of their agents build.
  ['light', ['(?:(?:please|can you|could you|would you|can i|i want you to|just) )*(?:make|turn|set|change|switch|dim|keep|get|have) (?:(?:on|off|up|down) )?your (?:light|lights|colou?rs?|ring|glow|brightness)(?: \\p{L}+){0,6}', '(?:(?:em|chief) )?(?:đổi|tắt|bật|chỉnh|làm) (?:màu )?(?:cái )?đèn (?:của )?(?:em|chief)(?: \\p{L}+){0,5}']],
  ['how', [`how (?:do|does|can|should) (?:this|it|you|i|we) (?:thing )?(?:work|(?:use|talk to|speak to|start with) ${YOU})`, `what (?:do|can|should) (?:i|we) do with ${YOU}`, 'how do you work', 'how do i (?:start|begin)', '(?:cái này |chief )?(?:dùng|xài|sử dụng) (?:sao|thế nào|như thế nào|làm sao)(?: (?:vậy|thế))*', 'what (?:does|do|is) (?:a |the |one |that )?tap(?: on the light)?(?: (?:do|for))?', 'what happens (?:when|if) i tap(?: (?:it|you|again|the light))?']],
  // What a tap does was not clear to them (2026-12-30). "How do I send it?" is of a letter, and none of these.
  ['send', [`how do i send(?: (?:you )?(?:my (?:words|message|answer)|what i (?:say|said|m saying)|a message))?(?: to ${YOU})?`, '(?:do|should|must) i (?:(?:have|need) to )?tap(?: (?:it|again|the light)){0,2}(?: (?:to send(?: it)?|when i (?:m|am) (?:done|finished)|after(?:wards| that)|each time|every time))?', 'how do you know (?:when |that |if )?i (?:m|am) (?:done|finished|through)', 'when do you (?:answer|reply)',
    '(?:làm sao|làm thế nào|cách nào)(?: để)? gửi', '(?:nói xong )?(?:thì )?(?:có )?(?:cần|phải) (?:chạm|bấm)(?: (?:vào đèn|lại|nữa|lần nữa))*(?: (?:không|hả|à))?']],
  ['who', ['(?:who|what) (?:exactly )?(?:are|r) you(?: (?:anyway|again|exactly|then))?', 'what(?: s| is) your name', 'do you have a name', 'who am i (?:talking|speaking) (?:to|with)', '(?:are|r) you (?:a |an )?(?:siri|alexa|chatgpt|chat gpt|gpt|gemini|copilot|claude|codex|cortana|robot|bot|ai|human|person|real|assistant|agent|computer|machine)(?: or (?:a |an )?\\p{L}+)?', '(?:em|bạn|mày|chief)(?: tên)? (?:tên )?(?:là )?gì', '(?:who|what) (?:is|s) (?:chief|this(?: thing)? for)', 'what (?:can|could) (?:you|i|we) (?:do|ask|say|tell)(?: (?:you|for me|here|with (?:you|this|it)|all|to you|for us))*', 'what (?:do|are) you (?:do|doing here|for|good for|here for|there for)(?: (?:here|all day|exactly))?', 'help(?: me)?(?: please)?',
    '(?:(?:em|chief|mày|bạn|đây) )?là (?:ai|gì|cái gì)(?: (?:vậy|thế|đấy|đó))*', '(?:(?:em|chief|bạn|cái này) )?(?:làm|giúp|biết làm)(?: được)? (?:được )?(?:những )?gì(?: (?:cho (?:anh|chị|tôi|mình)|vậy|thế|được))*']],
]
const itself = (ways: string[]): RegExp => new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays'])}(?:${ways.join('|')})$`, 'u')
const ITSELF = OF_ITSELF.map(([what, ways]): [OfItself, RegExp] => [what, itself(ways)]), OF_YOU = itself(YOU_CHANGED), NEW_ALONE = itself(IS_NEW)
/** They ask of Chief itself, in one of these ways. */
export const asksOfItself = (words: string): OfItself | undefined => { const said = plain(words); return ITSELF.find(([, way]) => way.test(said))?.[0] }
/** What the newest version brings, for who asks after "The new version is on.": a thing or two that they see or hear. Set anew with each release (chief.md, "A new version"). */
const WHATS_NEW: Record<Tongue, string> = {
  en: '[cheerful] You can talk with each of your agents now, back and forth, and every one has a voice of its own.',
  vi: '[cheerful] Giờ nói chuyện qua lại với từng agent được rồi, mỗi agent một giọng riêng.',
}
const ITS_OWN: Record<OfItself | 'out', Record<Tongue, string>> = {
  new: WHATS_NEW,
  // With no "Yes," in front: another Chief in the room takes that for its own person's (withoutAnswer in speech.ts).
  hearsMe: { en: '[cheerful] I can hear you.', vi: '[cheerful] Nghe rõ.' },
  there: { en: '[cheerful] Loud and clear.', vi: '[cheerful] Nghe rõ nhé.' },
  test: { en: '[cheerful] Loud and clear.', vi: '[cheerful] Nghe rõ nhé.' },
  who: { en: "[cheerful] I'm Chief. I read along with your agents, and tell you when one needs you. Ask me how things stand, or say what to tell one of them.", vi: '[cheerful] Chief đây. Các agent làm gì đều đọc cả, cái nào cần quyết là báo ngay. Cứ hỏi tình hình, hoặc nhờ nhắn cho một agent.' },
  this: { en: "[cheerful] I'm Chief. I read along with your agents, and tell you when one needs you. Ask me how things stand, or say what to tell one of them.", vi: '[cheerful] Chief đây. Các agent làm gì đều đọc cả, cái nào cần quyết là báo ngay. Cứ hỏi tình hình, hoặc nhờ nhắn cho một agent.' },
  // It says "Let me look that up." first. No number: what each part took is on `harness chief watch` alone.
  fast: { en: '[cheerful] I usually answer in a few seconds. Looking things up can take longer.', vi: '[cheerful] Chief thường trả lời trong vài giây. Phải đi tìm thì có thể lâu hơn.' },
  // VOICE in model.ts, and in the backend's chiefRelay.ts.
  voice: { en: "[cheerful] That's Will, a computer-generated voice from ElevenLabs.", vi: '[cheerful] Đó là Will, giọng do máy tạo của ElevenLabs.' },
  voices: { en: "[cheerful] That's Will, a computer-generated voice from ElevenLabs. I have no other.", vi: '[cheerful] Đó là Will, giọng do máy tạo của ElevenLabs. Chief không có giọng khác.' },
  how: { en: '[cheerful] Ask me what needs you or how your agents are doing. To pause me, say "be quiet."', vi: '[cheerful] Cứ hỏi việc nào đang chờ hoặc các agent đang làm gì. Muốn Chief im thì nói "im lặng".' },
  off: { en: '[calm] Say "be quiet" and I\'ll stay quiet for ten minutes.', vi: '[calm] Nói "im lặng" thì Chief sẽ im trong mười phút.' },
  send: { en: '[cheerful] Just stop talking, and I answer.', vi: '[cheerful] Cứ ngừng nói là Chief trả lời.' },
  light: { en: "[calm] I can't change my light. It's bright while one of us talks, and dim while I rest.", vi: '[calm] Đèn này Chief không đổi được. Sáng là đang nói chuyện, mờ là đang nghỉ.' },
  // Each part of these is so in the code, and nothing more is promised: not that the microphone is off (it runs, and only a recording is kept and sent), nor
  // that nobody keeps anything (backend/README.md, "Voice"; chief.md, "Behind the sign-in").
  near: { en: '[calm] I do, while the light is bright. My answers are out loud, so whoever is near hears those.', vi: '[calm] Đèn sáng thì Chief nghe. Chief trả lời thành tiếng, nên ai ở gần cũng nghe được.' },
  kept: { en: '[calm] What we say is written down on your own computers. Your voice goes through our servers to become text, and I keep no sound.', vi: '[calm] Lời nói ở đây được ghi lại trên máy riêng. Giọng đi qua máy chủ để thành chữ, còn tiếng thì Chief không giữ.' },
  // And where the model that answers is not on our own servers (model.ts).
  out: { en: "[calm] What we say is written down on your own computers, and I keep no sound. Your voice becomes text on our servers, and DeepSeek's model reads that text to answer you.", vi: '[calm] Lời nói ở đây được ghi lại trên máy riêng, còn tiếng thì Chief không giữ. Giọng thành chữ trên máy chủ, rồi mô hình của DeepSeek đọc chữ đó để trả lời.' },
  hears: { en: '[calm] I listen while the light is bright, including twenty seconds after I speak.', vi: '[calm] Chief nghe khi đèn sáng, kể cả hai mươi giây sau khi nói xong.' },
}
export const ofItselfSaid = (what: OfItself | 'out', tongue: Tongue): string => ITS_OWN[what][tongue]
/** All of that, without its feelings. */
export const OF_ITSELF_SAID: readonly string[] = Object.values(ITS_OWN).flatMap((one) => Object.values(one)).map((one) => one.replace(/\[\w+\] /g, ''))
const SAYS_ITSELF = new Set(OF_ITSELF_SAID.map(plain))
/** Chief spoke of itself, and of nothing else. */
export const saysItself = (said: string): boolean => SAYS_ITSELF.has(plain(said))
const A_VOICE = /(?:^| )(?:voices?|narrat(?:ors?|ion)|giọng)(?= |$)/u, YOURS = /(?:^| )(?:you|your|yours|em|chief)(?= |$)/u
/** "Do you have another voice?": of Chief's own, or of what it knows of the film's. */
const MORE_VOICES = /(?:^| )(?:another|other|more|different|many) voices?(?= |$)/u
/** "Which voice is that?" is of Chief's, but where the question before them ([asked]), or the answer before it, has a voice in it. "Your voice" is always. */
export const isOfItsVoice = (words: string, asked: string | undefined, before: string): boolean => (YOURS.test(plain(words)) && !MORE_VOICES.test(plain(words))) || saysItself(before) || !A_VOICE.test(plain(`${asked ?? ''} ${before}`))
/** "Is this private?" is of their talk, and "where does this go?" only where nothing else was spoken of: not with a question before them ([asked], all of
 *  its words), nor after an answer about an agent ([before]). A word that the question has itself is of that: "Make the notes public?" */
export function isOfTheTalk(words: string, asked: string | undefined, before: string): boolean {
  const own = ofATalk(plain(words))
  if (asked === undefined) return own.length > 0 || before === '' || saysItself(before) || /(?:^|[\s,])(?:I['’]m Chief|Chief đây)\b/u.test(before)
  const its = plain(asked).split(' '), has = (word: string): boolean => its.some((one) => one.slice(0, 5) === word.slice(0, 5)) || (word === 'private' && its.includes('public'))
  return own.length > 0 && !own.some(has)
}

const SAYS_NEW = Object.values(SAID.isNew).map((one) => plain(one.replace(/\[\w+\] /g, '')))
/** They ask what is new in Chief, and do not name its version. [asked]: a question is before them. [last]: what Chief said last, '' for nothing in this talk. */
export function asksWhatsNew(words: string, isAsked: boolean, last: string): boolean {
  const said = plain(words), isAfter = SAYS_NEW.some((one) => plain(last).startsWith(one))
  return !isAsked && ((isAfter && NEW_ALONE.test(said)) || ((isAfter || last === '' || saysItself(last)) && OF_YOU.test(said)))
}

const HI: Record<Tongue, string[]> = { en: ['[happy] Hi!', '[cheerful] Hey!', '[happy] Hello!'], vi: ['[happy] Chào!', '[cheerful] Đây rồi!'] }
/** Back to a greeting, when they began: what waits comes after it. [topic]: of the first. */
export function greetSaid(n: number, topic: string, times: number, tongue: Tongue): string {
  const hi = HI[tongue][times % HI[tongue].length]
  if (n < 2) return hi
  return tongue === 'vi' ? `${hi} Có ${count(n, tongue)} việc đang chờ, ${inWords(topic, tongue)} trước.` : `${hi} ${upper(count(n, tongue))} things wait, ${inWords(topic, tongue)} first.`
}
/** And with nothing that waits. */
export const quietSaid = (times: number, tongue: Tongue): string => { const ways = tongue === 'vi' ? ['Mọi thứ đang yên.', 'Chưa có gì cần tới.'] : ['All quiet here.', 'Nothing needs you right now.']; return `${HI[tongue][times % HI[tongue].length]} ${ways[times % ways.length]}` }

/** All of what is said is these, one after the other: "is Shelf busy" is no "busy". */
const only = (...lists: string[]): RegExp => new RegExp(`^(?:(?:${lists.join('|')})(?: |$))+$`, 'u')
/** They answer it, and that says neither. By itself a greeting is an answer too: "Hi." was nothing to Chief (2026-12-29). */
const GREETS = 'hi|hello|hey|yo|hiya|hey there|hi there|hello there|good (?:morning|afternoon|evening)|morning|chief|how are you(?: doing)?|how s it going|oh|ah|well|so|and|alo|a lô|a lo|ơi|chào(?: (?:em|chief|bạn))?|em|chief ơi|em ơi'
const YES_THEN = SAYS_YES + '|right|good|m+ ?h+m+|m+|u+h+ ?h+u+h+|dạ|vâng|ừ+m*|ừa|ờ+|được|rồi'
const GOES_ON = [
  'what(?: is it| s up| s that| is that| s it| s going on| s wrong| now| then| about(?: it)?| happened| have you got| do you (?:need|want|have)| did (?:they|it|he|she) do)?(?: this time)?', 'huh', 'hm+', 'about what', 'which one', 'go(?: on| ahead| for it)?', 'shoot', 'tell me(?: about it| more)?', 'talk(?: to me)?', 'speak(?: up)?', 'say it', 'hit me', 'spill(?: it)?', 'bring it(?: on)?', 'let s (?:hear it|go|do it|have it)', 'come on',
  '(?:i m |i am |im |yes i m )?(?:(?:right |over |still )?here(?: now)?|back|listening|all ears|ready|free)', 'speaking', '(?:what s |whats |was)?sup|whats up|what are you up to', '(?:i do|i have|i ve got|i got|got)(?: (?:a|one) (?:minute|second|moment|sec|min))?', '(?:a|one) minute', '(?:now(?: s| is)? )?(?:is )?(?:a )?(?:good|fine)(?: time)?', 'now', '(?:make it |be |real |but )?quick(?:ly)?', 'why not', '(?:but |just )?(?:make|keep) it (?:short|quick|brief|fast)', 'i (?:guess|suppose)(?: so)?', '(?:but )?(?:only )?if it(?: s| is) (?:quick|short|brief|important|urgent)', '(?:nói )?(?:nhanh|ngắn|lẹ)(?: (?:thôi|nhé|nha))*', 'can i help(?: you)?', 'how can i help', 'is it (?:bad|urgent|important)', '(?:có )?(?:quan trọng|gấp)(?: lắm)? không', 'again', 'please',
  '(?:có )?(?:gì|cái gì|chuyện gì|việc gì|vụ gì)(?: (?:đó|vậy|thế|đấy|nữa|hả|không|ta))*', 'về (?:cái gì|gì|chuyện gì|vụ gì)(?: (?:đó|vậy|thế))?', 'sao(?: (?:vậy|thế|đó|rồi))?', 'nói(?: (?:đi|nghe|luôn|lẹ|nhanh|coi|xem|thử|nào))*', 'kể(?: (?:đi|nghe|coi|xem))*', '(?:anh |tôi |mình |chị )?(?:đang )?nghe(?: (?:nè|đây|đi|nói))*', '(?:anh |tôi |mình |chị )?(?:đây|rảnh)(?: (?:nè|đây|mà))?', 'có(?: đây)?', 'hả|hở|hử', '(?:anh |tôi |mình |chị )?(?:về rồi|tới rồi|xong rồi)', 'nhé|nha|nè|ạ|vậy|thì|đi|luôn',
].join('|')
const BACK_AGAIN = '(?:i m |i am |im |we re )?(?:back|ready|done|free)(?: (?:now|again|here))*|(?:so )?where were we|(?:we can |let s |you can )?(?:go on|continue|carry on)(?: now)?|(?:anh |chị |tôi |mình )?(?:về rồi|quay lại rồi|xong rồi|rảnh rồi)|tiếp (?:đi|nào|tục)(?: nào)?', IS_BACK = only(BACK_AGAIN, 'ok|okay|so|alright|all right|right|well|yes|yeah|chief|rồi|ok rồi|nhé|nha|nè'), SAYS_BACK = new RegExp(`(?:^| )(?:${BACK_AGAIN})(?= |$)`, 'u')
/** "Okay, I'm back.", "where were we?": whatever was said since they put something off, they are ready for it. */
export const isBackAgain = (words: string): boolean => IS_BACK.test(plain(words)) && SAYS_BACK.test(plain(words))
/** They want to hear what Chief has begun to tell. */
const GO_ON = only(GREETS, YES_THEN, GOES_ON)
const RIGHT_NOW = '(?: (?:right now|now|at the moment|today|just now|for now|then|lắm|rồi|quá|lúc này|bây giờ))*', SO = '(?:so |really |very |a bit |a little |kind of |kinda |pretty |too |still )*'
/** To "Three tasks are done.": whose they are. */
const WHICH_ONES = /^(?:(?:and|so|ok|okay|oh) )*(?:which(?: (?:one|ones|two|three|four|five|tasks?|agents?|of them))?(?: (?:is|are|was|were) (?:it|they|that|those|done))?|who(?: is| are| s)?(?: done| they)?|what (?:tasks|are they)|(?:là )?(?:(?:những|mấy|các) )?(?:việc|cái|agent|đứa|con)(?: gì| nào)|(?:của |là )?(?:ai|những ai)(?: xong)?)(?: (?:vậy|thế|đó|đấy|nhỉ|ta))*$/u
export const asksWhichOnes = (words: string): boolean => WHICH_ONES.test(plain(words))
const SAID_WHAT = /^(?:(?:and|so|ok|okay|oh|thế|vậy) )*(?:what (?:did|does|has) (?:\S+ ){1,4}(?:say|said|do|done|find|found|write)|what happened(?: there)?|(?:\S+ ){1,4}(?:nói|báo|làm)(?: được)? (?:gì|những gì|sao))(?: (?:vậy|thế|đó|rồi|then|there))*$/u
/** And what its agent said or did. */
export const asksWhatSaid = (words: string): boolean => SAID_WHAT.test(plain(words))
const THE_REST = new RegExp(`^(?:${[
  '(?:(?:and|so|ok|okay|oh) )*(?:(?:what (?:are|were|is|was|about)|tell me(?: about)?|and) )?the (?:other|others|rest)(?: (?:one|ones|two|three|four|five|six|seven|eight|nine|ten|tasks?|things?|of (?:it|them)))*', '(?:(?:and|so|ok|okay|oh) )*who else',
  '(?:(?:rồi|thế|vậy|còn) )*(?:(?:những|các|mấy|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười) )?(?:(?:việc|cái) )?(?:kia|nữa|còn lại)(?: (?:là )?(?:gì|sao|thì sao|sao rồi))?',
].join('|')})(?: (?:then|please|vậy|thế|đó|nhé|nhỉ))*$`, 'u')
const saidBy = (who: string): RegExp => new RegExp(`^(?:(?:and|so|ok|okay|oh|thế|vậy|rồi) )*(?:what (?:did|does|has) )?(?:${who})(?: (?:đã|vừa|mới|đang))* (?:say|said|do|done|find|found|write|nói|báo|làm)(?= |$)`, 'u')
const BY_ALL = saidBy('they(?: all)?|(?:all|both|each|any) of them|everyone|everybody|(?:all )?(?:my|the) agents|(?:tụi|bọn|chúng) nó|chúng|họ|(?:mấy|các) (?:đứa|agent)(?: nó)?')
const BY_REST = saidBy('the (?:other|others|rest)(?: (?:one|ones|two|three|four|five|agents?|of them))*|(?:những|các|mấy|hai|ba|bốn|năm) (?:agent |đứa |con )?(?:kia|còn lại)')
/** To "And two more.": whether these words ask what those are. 'points': they may point at whatever was said last ("The other one.", "Who?"). Of somebody that they name, or of one alone, it is none of it. */
export const asksForRest = (words: string): 'all' | 'points' | undefined => {
  const said = plain(words)
  if (BY_ALL.test(said) && asksWhatSaid(words)) return 'all'
  if (asksElse(words)) return /(?:^| )(?:others?|rest|khác|còn lại)(?= |$)/u.test(said) ? 'points' : 'all'
  return asksWhichOnes(words) || THE_REST.test(said) || (asksWhatSaid(words) && (BY_REST.test(said) || /^(?:\S+ )*what happened(?= |$)/u.test(said))) ? 'points' : undefined
}
/** So many names are said, and the rest counted. */
const MOST_NAMES = 5
export function whoseSaid(names: string[], tongue: Tongue): string {
  const left = names.length - MOST_NAMES, all = left > 0 ? [...names.slice(0, MOST_NAMES), tongue === 'vi' ? `${count(left, tongue)} agent nữa` : `${count(left, tongue)} more`] : names
  return `${all.length > 1 ? `${all.slice(0, -1).join(', ')} ${tongue === 'vi' ? 'và' : 'and'} ${all.at(-1)}` : all[0] ?? ''}.`
}
/** They are at something else: with several things before them that is to all of it. */
const AT_IT = [
  'not (?:right )?now', `(?:it s |this is |now s |now is )?(?:not a (?:good|great)|a bad|bad) (?:time|moment)${RIGHT_NOW}`,
  `(?:i m |i am |we re )?${SO}busy${RIGHT_NOW}`, `(?:i m |i am |we re )?(?:still )?(?:in|at) (?:a |the |my )?(?:meeting|call|lunch|dinner|class|middle of (?:something|it))${RIGHT_NOW}`, `(?:i m |i am |we re )?(?:on|having) (?:a |the |my )?(?:call|phone|lunch|dinner|break)${RIGHT_NOW}`,
  `(?:i m |i am )?(?:driving|eating|sleeping|asleep|working|talking|cooking)${RIGHT_NOW}`, `(?:i )?(?:can t|cannot|can not) (?:talk|speak|listen|do this)${RIGHT_NOW}`, `(?:i (?:have|ve got|got) |i (?:don t|do not) (?:really )?have |there s )?no time${RIGHT_NOW}|i (?:don t|do not) have (?:the )?time${RIGHT_NOW}`,
  '(?:anh |tôi |mình |chị )?(?:đang |hơi |còn |vẫn )*bận(?: (?:lắm|rồi|quá|xíu|chút|việc))*', '(?:anh |tôi |mình |chị )?đang (?:họp|ăn(?: cơm)?|ngủ|lái xe|nghe điện thoại|nói chuyện|gọi điện|làm việc|dở tay|đi đường)(?: rồi)?', '(?:anh |tôi |mình |chị )?(?:không|chưa|hông|ko) (?:rảnh|nói được|phải lúc này|phải bây giờ|nghe được)(?: (?:lắm|đâu|lúc này|bây giờ))*',
]
/** They have no time now. */
const NO_TIME = [
  ...AT_IT,
  `(?:maybe |perhaps |a bit |much )?later${RIGHT_NOW}`, `not (?:now|right now|today|yet|this minute)`,
  `(?:i )?(?:can t|cannot|can not)(?: talk| speak| listen)?${RIGHT_NOW}`, `(?:i (?:have|ve got|got) |i (?:don t|do not) (?:really )?have |there s )?(?:no |any |the )?time${RIGHT_NOW}`, '(?:some |an)?other (?:time|day)|next time', '(?:can|could) (?:it|this|that) wait(?: (?:a bit|a while|till later|until later))?', '(?:come|try|ask|check|get) (?:me |back |again |back to me )*(?:later|tomorrow|tonight|in .{3,20})', 'remind me later', 'give me (?:a few|a couple of|\\d+|five|ten|fifteen|twenty|thirty) minutes',
  'in (?:an|half an|one|two|a few|\\d+|five|ten|fifteen|twenty|thirty) (?:hours?|minutes?)', '(?:after|before) (?:lunch|dinner|work|the meeting|this call|this)', 'tomorrow(?: morning| afternoon| evening)?|tonight|this (?:afternoon|evening)|on (?:monday|tuesday|wednesday|thursday|friday)', 
  '(?:để |tí |chút |lát )?(?:sau|lát nữa|chút nữa|tí nữa|lát|tí)(?: (?:đi|nói))?', '(?:anh |tôi |mình |chị )?(?:không|chưa|hông|ko)(?: (?:rảnh|được|nói được|phải lúc này|phải bây giờ|nghe được))?',
  '(?:để )?(?:mai|tối|tối nay|chiều|chiều nay|hôm khác|khi khác|lúc khác|bữa khác)(?: (?:đi|nói|tính|hẵng nói))*',
].join('|')
/** They want none of it now: no time, a no, or quiet. */
const NOT_NOW = [
  NO_TIME, '(?:i m|i am|we re) (?:all )?(?:good|fine|set)(?: thanks| thank you)?', 'not really(?: now)?|not at all|rather not|i d rather not', 'no|nope|nah|no no|no thanks|no thank you|sorry|i m sorry', 'leave me alone|go away|(?:be )?quiet|shut up|sh+|stop(?: it| talking)?|not interested|please|but|i|let me finish(?: this)?', 'giờ|bây giờ|lúc này', 'thôi(?: khỏi)?|khỏi(?: (?:cần|đi))?', 'im(?: (?:đi|lặng))?|đừng (?:làm phiền|nói)(?: nữa)?|trật tự', 'xin lỗi',
].join('|')
const N_OF = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|\\d{1,2}|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)', SHORT_WHILE = '(?:sec|secs|second|seconds|moment|tick|bit)'
/** They want a moment first. */
const WAIT = [
  `(?:just |only |give me |gimme |in )*(?:a|one|1|another|two) ${SHORT_WHILE}`, `(?:hold|hang) on(?: (?:a|one) (?:${SHORT_WHILE}|minute|min))?`, `wait(?: (?:up|for me|a (?:${SHORT_WHILE}|minute|min)))?`, 'just a (?:minute|min)', '(?:(?:i ll |i will |will |ll )(?:be )?(?:right |straight )?|be (?:right |straight )?|right |straight )(?:back|there|with you)(?: (?:in a (?:sec|second|moment|minute|bit)|soon|shortly))?', '(?:i m |i am )?back (?:in a (?:sec|second|moment|minute|bit)|soon|shortly)', 'brb', '(?:i m |i am )?(?:almost|nearly) (?:done|there|finished|ready)', 'let me (?:just )?finish(?: this)?(?: first)?', 'not (?:just )?yet', 'soon|shortly',
  '(?:chờ|đợi|khoan)(?: (?:chút|tí|xíu|một chút|một tí|một xíu|anh|em|tôi|mình|chị|đã|nhé|nha))*', '(?:một |1 )?(?:chút|tí|xíu)(?: (?:thôi|nữa|nhé|nha))*', 'từ từ(?: (?:đã|nào))?', '(?:sắp|gần) xong(?: rồi)?', '(?:quay lại|ra|vô|vào) (?:liền|ngay)',
].join('|')
/** Or so many minutes. */
const MINUTES = `(?:just |only |give me |gimme |in |after |maybe |about |like |around |cho anh |cho tôi |chờ |đợi )*(?:(?:${N_OF} (?:more |other )?(?:minutes?|mins?|hours?|phút|tiếng|giờ)|half an hour|nửa tiếng)(?: (?:nữa|please|more|then|later|from now|or so|đi|nhé|nha))*)`
const WAITS = only(GREETS, YES_THEN, WAIT, MINUTES, 'please|nhé|nha|nè|ạ'), A_WAIT = only(WAIT), IN_MINUTES = only(MINUTES)
/** To "Got a minute?": in a moment, or in so many minutes. "One minute" may be what they have, and is a yes. */
export const isWait = (words: string): boolean => { const said = plain(words); return !/^(?:(?:yes|yeah|sure|ok|okay) )?(?:a|one) (?:minute|min)$/u.test(said) && WAITS.test(said) && said.split(' ').some((_, from, all) => all.slice(from).some((__, more) => { const part = all.slice(from, from + more + 1).join(' '); return (A_WAIT.test(part)) || IN_MINUTES.test(part) })) }
/** "One second" is no more than this. */
const MINUTE_MS = 60_000, MOMENT_MS = 2 * MINUTE_MS, FEW_MS = 5 * MINUTE_MS
/** Until when they want none of Chief's own talks: their time where they name one, two minutes for "hold on". "No" and "later" name none: Chief waits for their next break. */
export const busyUntil = (words: string, at: number): number | undefined => whenIn(words, at) ?? (isWait(words) ? at + MOMENT_MS : undefined)
const THEN = /[,.;!…]+\s+|\s+(?=(?:but|nhưng)\s)/iu
/** "Not now, how is the shop?" to "Got a minute?": they want none of it, until the time they name where they do, though they had something of their own. "Wait, how is the
 *  shop?" is for as long as that takes. */
export function putOffBefore(words: string, at: number): { until?: number } | undefined {
  const [first = '', ...rest] = words.split(THEN)
  if (!rest.length || !isBusy(first) || isWait(first)) return undefined
  const until = busyUntil(first, at)
  return until === undefined ? {} : { until }
}
/** What they want instead, "how is the shop?", of either. */
export function afterPutOff(words: string): string {
  const cut = THEN.exec(words)
  return cut && isBusy(words.slice(0, cut.index)) ? words.slice(cut.index + cut[0].length).replace(/^(?:but|nhưng)\s+/iu, '') : words
}
/** The same where they have had enough: "for today" is until the morning, and no "at eight tonight". */
export const enoughFor = (words: string, at: number): number | undefined => (/(?:^| )(?:today|tonight|one (?:day|evening)|hôm nay|tối nay)(?= |$)/u.test(plain(words)) ? timeIn('tomorrow morning', at) : undefined) ?? busyUntil(words, at)
/** And an hour where they name no time. */
export const enoughUntil = (words: string, at: number): number => enoughFor(words, at) ?? at + BUSY_MS
/** The time they name, "five minutes" as well as "in five minutes": undefined where they name none. "5 giờ" is five o'clock: "nhắc lại lúc 5 giờ chiều" had been five hours from then. "A minute", of somebody who has none
 *  to spare, is a few. */
export function whenIn(words: string, at: number): number | undefined {
  const said = plain(words), some = new RegExp(`(?:${N_OF} (?:minutes?|mins?|hours?)|half an hour)(?! (?:to|past) ${N_OF}(?= |$))(?= |$)`, 'u').exec(said.replace(/ (?:more|other)(?= )/gu, ''))?.[0], vài = new RegExp(`(?:${N_OF} (?:phút|tiếng|giờ(?= (?:nữa|đồng hồ)))|nửa tiếng)(?= |$)`, 'u').exec(said)?.[0]
  const time = (some === undefined ? undefined : timeIn(`in ${some}`, at)) ?? (vài === undefined ? undefined : timeIn(`${vài} nữa`, at)) ?? timeIn(words, at)
  if (time === undefined || time <= at) return undefined
  return time - at <= MINUTE_MS ? at + (isWait(words) ? MOMENT_MS : FEW_MS) : time
}
const VAGUELY = has('in (?:just )?an? (?:bit|while|little|moment|minute|second|sec|few (?:minutes|mins|hours))|a bit later|later today|soon|(?:lát|chút|tí|xíu|vài phút|vài tiếng) nữa')
/** They name the time themselves. "In a bit" is an hour because Chief says so. */
export const setsTime = (words: string, at: number): boolean => !isWait(words) && whenIn(words, at) !== undefined && !VAGUELY.test(plain(words))
const PUTS_OFF = only(NOT_NOW), HAS_NO_TIME = only(GREETS, YES_THEN, NO_TIME, WAIT, MINUTES, 'please|sorry|i m sorry|xin lỗi|but|nhé|nha|nè|ạ|đi|đã|em|vậy'), SAYS_NO_TIME = only(NO_TIME), NOT_NOW_THEN = only(GREETS, YES_THEN, NOT_NOW, WAIT, MINUTES, 'nhé|nha|nè|ạ|đi|đã|em|vậy')

const HELLO = new RegExp(`^${led(['sounds', 'joins', 'okays'])}(?:${THERE}|(?:hi|hey|hello|hallo|yo|hiya|howdy|morning|good (?:morning|afternoon|evening|day)|chief|chào|xin chào|alo|a lô|allo|ơi|dạ)(?: (?:hi|hey|hello|chief|there|again|you|em|anh|chị|bạn|ơi|nhé|nha))*)$`, 'u')
/** Nothing but a greeting, or its name. */
export const isGreeting = (words: string): boolean => HELLO.test(plain(words))
/** To "Got a minute?": they want to hear it. That is the one question then, so a greeting, a hum or "what is it" is the yes: to
 *  "Hi." it once said "Yes, I'm here.", and never told what it had come for (the first talk it began, 2026-12-29). */
export const wantsIt = (words: string): boolean => isYes(words) || isHum(words) || isGreeting(words) || /^(?:hu+h|h+m+) ?\?$/iu.test(words.trim()) || (GO_ON.test(plain(words)) && !isBusy(words) && !/^[hm ]+$/u.test(plain(words)))
/** A yes and at most three words more, misheard or misspelt ("Yes, go ahed."): to "Got a minute?" that can only open, whatever the rest was. */
const YES_LED = /^(?:ye+s+|ye+a+h*|ye+p+|yu+p+|sure|ok|okay|oke|alright|ừ+m*|dạ|vâng|được|có|rồi)(?: \S+){1,3}$/u
/** "Yes, stop them all." is an order. */
const STOPS = /(?:^| )(?:stop|cancel|halt|pause|dừng|ngừng|huỷ|hủy)(?= |$)/u
/** "Ừ, làm đi" is "yes, go ahead". */
const YES_DO = /^\S+ (?:\S+ )?đi$/u
/** A yes, and what may be the rest of it misheard. */
export const leadsWithYes = (words: string): boolean => YES_LED.test(plain(words)) && !isQuestion(words) && !isBusy(words) && !letsItBe(words) && !saysNot(words) && !doubts(words) && (!ordersIt(words, []) || YES_DO.test(plain(words))) && !STOPS.test(plain(words))
export const opensIt = (words: string): boolean => wantsIt(words) || leadsWithYes(words)
/** Or not now. "He is in a meeting" and "is Shelf busy" are none: they would have silenced Chief for an hour. */
export const isBusy = (heard: string): boolean => {
  // The "không" of "vậy được không?" is no "not now".
  const words = beforeNo(heard), said = plain(words)
  if (isNo(words) || isWait(words) || hadEnough(words)) return true
  // Something in it has to say so, and not only greet or agree.
  return NOT_NOW_THEN.test(said) && said.split(' ').some((_, from, all) => all.slice(from).some((__, more) => { const part = all.slice(from, from + more + 1).join(' '); return PUTS_OFF.test(part) && !SAYS_NOTHING.test(part) }))
}
const AT_IT_THEN = only(GREETS, YES_THEN, ...AT_IT, 'sorry|i m sorry|but|please|xin lỗi|nhé|nha|nè|ạ|đi|đã|em|thôi|no|không')
const IS_AT_IT = new RegExp(`(?:^| )(?:${AT_IT.join('|')})(?= |$)`, 'u')
/** They are busy with something else, name no time, and say it of nothing: "not now", "I'm in a meeting". */
export const isAtIt = (words: string): boolean => AT_IT_THEN.test(plain(words)) && IS_AT_IT.test(plain(words))
/** They are busy, or want a moment or some minutes: all of what they say is that. No quiet, and no "no". */
export const hasNoTime = (heard: string): boolean => {
  const words = beforeNo(heard), said = plain(words)
  return isWait(words) || (HAS_NO_TIME.test(said) && said.split(' ').some((_, from, all) => all.slice(from).some((__, more) => SAYS_NO_TIME.test(all.slice(from, from + more + 1).join(' ')))))
}
/** Of NOT_NOW, by themselves no "not now". */
const SAYS_NOTHING = only('please|but|i|giờ|bây giờ|lúc này|sorry|i m sorry|xin lỗi|đi|time')
