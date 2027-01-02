/**
 * Whom words were for that code cannot tell: Chief, or the room. Its microphone is open for twenty seconds after each answer, in an office
 * where others talk too; what a colleague said was answered thirty times in five minutes, and each answer opened it anew (2026-12-29).
 *
 * One small question to the model that holds the talk before the answer, and one word back, with how sure it is of that: 0.39 s, 0.63 at nine in ten.
 * Three things go with it: what code saw in the words (talk.ts), how loud the voice was against theirs, and how much of the room was heard lately.
 * On 2026-12-30 it took, by the word and the voice alone, 54 of 61 real sentences of theirs for Chief and 9 of 49 of the room's; Chief's own model before it
 * 45 and 3 (whomCases.ts has the made-up ones).
 */
import { redact } from '../listen/redact.js'
import type { ChiefAgent } from '../types.js'
import { content, plain } from './heard.js'
import type { MaybeOrder } from './orders.js'
import type { LookAccess } from './reason.js'
import { oddsOf, twice } from './reason.js'
import { prompt } from './prompts.js'
import { questionsIn } from './speech.js'

/** What was heard, and what of the talk was before it, the newest last. */
export interface Overheard {
  heard: string
  past: ReadonlyArray<{ heard: string; said: string }>
  /** What Chief said last, and how long ago it began to. */
  before?: { text: string; ago: number }
  /** What other people in the room said in the last minute, the newest last. "Why is that?", to a colleague, was one to Chief without it. */
  room?: readonly string[]
  /** What their agents are called ([calledOf]). Nobody had told the judge that there are any: with others about it held 112 of 290 true orders, and with this 14
   *  (orderCases.ts, 2026-12-31). */
  agents?: readonly string[]
  /** They touched the device to talk, and nothing was said since. Only code knows of it. */
  isTouched?: true
  /** Nobody else was heard since this talk began, and none work here. Only code knows of it. */
  isAlone?: true
  /** Others are about: where no word comes in time there is silence, so it has longer ([WHOM_MANY_MS]). The model is not told. */
  isMany?: true
}

const CALLED = 40
/** The names of those they are likely to speak of: whom they wrote to last first. */
export const calledOf = (agents: ReadonlyArray<Pick<ChiefAgent, 'name' | 'personAt' | 'state'>>): string[] =>
  [...new Set(agents.filter(({ state }) => state !== 'gone').sort((a, b) => b.personAt.localeCompare(a.personAt)).map(({ name }) => name))].slice(0, CALLED)

/** At home nobody waits longer for a word: they get an answer then, as code thinks. */
const WHOM_MS = 2_500
/** With others about no word is silence, and on a computer under load 39 of 1,507 had none by then (2026-12-31). */
const WHOM_MANY_MS = 5_000
/** With two of them, what they said to an idea of four turns before was the room's (2026-12-31). */
const PAST = 5

/** Only beside what others said: told always, it made the judge a worse one where nobody else speaks (whomScore.ts, 2026-12-30). */
const TWO_TALKS = "So two talks go on side by side: theirs, and the one with Chief. Tell by the meaning which of the two the words heard now go on with. What speaks of the same thing as Chief's last words is for Chief, however lively the room is."
const TOUCHED = 'They touched the device a moment ago to talk with Chief, and these are the first words since.'
const ALONE = 'Nobody else was heard since this talk with Chief began. So a question to "you" about what one thinks or likes is for Chief. What tells of somebody who is there is still for the room: what "you" did or shall do in the house, or "we" do together, a name that is called, a phone call.'
/** From these odds on it is for Chief: this model says "room" a little too soon. */
const EVEN = -1
/** The log of the odds that it was for Chief, from [EVEN] on: over 0, it more likely was. Undefined: the model told nothing. [byOurs]: ours told it, in place of the one that is asked first. */
export async function toWhom(asked: Overheard, access: LookAccess, signal: AbortSignal, byOurs?: () => void): Promise<number | undefined> {
  // One of theirs gives no odds, and a bare "room" would have them get silence: code's own rules tell.
  if (access.isTheirs) return undefined
  const { before, past, heard } = asked, isLast = before !== undefined && past.at(-1)?.said === before.text
  const lines = past.slice(-PAST - 1).flatMap((one, i, all) => [one.heard && `They: ${one.heard}`, one.said && !(isLast && i === all.length - 1) && `Chief: ${one.said}`]).filter(Boolean)
  const last = before && `Chief spoke last, ${Math.round(before.ago / 1000)} seconds ago: "${before.text}"\n${questionsIn(before.text) ? 'It asked them that, and waits for an answer.' : 'It asked them nothing.'}`
  const others = asked.room?.length ? `\nOther people in the room said in the last minute:\n${asked.room.map((one) => `Somebody: ${one}`).join('\n')}\n${TWO_TALKS}` : ''
  const called = asked.agents?.length ? `Their agents: ${asked.agents.join(', ')}.\n` : ''
  const text = [called, lines.length ? `Before:\n${lines.join('\n')}` : '', last, asked.isTouched ? TOUCHED : '', asked.isAlone && !others ? ALONE : '', others, `\nHeard now: "${heard}"`].filter(Boolean).join('\n')
  const odds = await twice((timeoutMs, until) => oddsOf({ system: prompt('whom'), text: redact(text), access, of: 'chief', against: 'room', timeoutMs, signal: until, ...(byOurs && { bySecond: byOurs }) }), access, signal, asked.isMany ? WHOM_MANY_MS : WHOM_MS)
  return odds === undefined ? undefined : odds - EVEN
}

/**
 * Whether they call somebody in the room by name, and say it to that one: "Felix, your tea is here", to which Chief had said that it only reaches agents (2026-12-31). The names of the
 * agents tell a colleague from an agent that was misheard. Of 92 made-up sentences that its question was not written on, five times each, it was wrong of one alone, and never
 * of an agent's name. Undefined: nobody could say.
 */
export async function isCalled({ agents, heard }: MaybeOrder, access: LookAccess, signal: AbortSignal): Promise<boolean | undefined> {
  const odds = await oddsOf({ system: prompt('called'), text: redact(`The agents: ${agents.slice(0, CALLED).join(', ')}\nHeard now: "${heard}"`), access, of: 'yes', against: 'no', timeoutMs: WHOM_MS, signal }).catch(() => undefined)
  return odds === undefined ? undefined : odds >= CALLS
}
/** From here on somebody is called. */
const CALLS = -1
/** The one answer of both: for a person in the room only where one is called by name, and [toWhom] does not clearly have the words for Chief. Alone it leans a little to Chief at "Khôi tắt nhạc giùm anh với." (up to 0.9),
 *  and has an agent's misheard name that sounds like a person's far beyond that (from 2.1; 28 made-up sentences, five times each, 2026-12-31). */
export const isForPerson = (called: boolean | undefined, odds: number | undefined): boolean | undefined => (called === false ? false : called === undefined || odds === undefined ? undefined : odds < FOR_CHIEF)
const FOR_CHIEF = 1.5

/** Where nobody else was heard, words are for Chief unless the model is this sure that they are not: at home none of theirs may get silence. */
const QUIET = 2
/** Less by this with each sentence of the room's, down to [LEAST]. Once three had been heard within five minutes, 40 of the next 41 were. */
const EACH = 0.7
const LEAST = -1.5
/** The room is remembered for this long. */
const ROOM_MS = 10 * 60_000
/** And that another Chief stands in it for a working day, as desks stay where they are. */
const DESKS_MS = 8 * 60 * 60_000
/** And that others work there for a week, over a long weekend too: their first two sentences of a day were taken for the person's, and what they agreed on among
 *  themselves went (2026-12-30). */
const MANY_MS = 7 * 24 * 60 * 60_000
/** What others said lately, as the judge is told it. */
const TOLD_MS = 60_000, TOLD = 4
export interface Room {
  /** [words] were taken for somebody else's. */
  others(words: string): void
  /** Those that [are] were the person's after all. */
  theirs(are: (words: string) => boolean): void
  /** What others said in the last minute, in a room of many. */
  said(): string[]
  /** Somebody else has spoken since [at]. */
  saidSince(at: number): boolean
  /** Others work here, too: heard twice within a working day, in the last seven days. One sentence may be the person's own, taken wrongly, and "Good." or "Thanks." is
   *  theirs to Chief: alone in their room nothing changes for them. */
  isOfMany(): boolean
  /** So it was [at] that time, as the book says of a talk before this Chief began. */
  wasOfMany(at: number): void
  /** Words were heard, and are the room's by [odds] of the same kind as the model's: under 0, more likely so. */
  heard(odds: number): void
  /** Another Chief was: its person speaks to it here as well, so this is no home. */
  heardChief(): void
  /** The last of them were theirs after all. */
  forget(): void
  /** What that says of the next words: over 0 for Chief. */
  lean(): number
  /** One of them at least was more likely somebody else's. */
  hasOthers(): boolean
  /** Another Chief stands here. */
  hasChief(): boolean
}
export function openRoom(now: () => number): Room {
  let theirs: Array<{ at: number; of: number }> = [], chiefAt = -Infinity
  let said: Array<{ at: number; words: string }> = [], manyAt = -Infinity, manyBefore = -Infinity
  const hasChief = (): boolean => now() - chiefAt < DESKS_MS
  const within = (ms: number): typeof said => said.filter(({ at }) => now() - at < ms), isOfMany = (): boolean => now() - manyAt < MANY_MS
  const areMany = (): boolean => within(DESKS_MS).filter(({ words }) => content(words).length > 0).length > 1
  const lately = (): typeof theirs => theirs = theirs.filter(({ at }) => now() - at < ROOM_MS)
  return {
    heard(odds) { theirs.push({ at: now(), of: 1 / (1 + Math.exp(odds)) }) },
    heardChief() { chiefAt = now() },
    others(words) {
      const kept = [...within(DESKS_MS), { at: now(), words }].slice(-20)
      // Who is no longer kept was somebody else for good: a room that was of many by them stays so.
      if (kept.length <= said.length) manyBefore = Math.max(manyBefore, manyAt)
      said = kept
      if (areMany()) manyAt = now()
    },
    theirs(are) {
      const left = said.filter(({ words }) => !are(words)), isLess = left.length < said.length
      said = left
      // A bare "Yes." went to an agent the next morning, as they had said something twice (2026-12-31).
      if (isLess && !areMany()) manyAt = manyBefore
    },
    wasOfMany(at) { manyBefore = Math.max(manyBefore, at); manyAt = Math.max(manyAt, at) },
    said: () => isOfMany() ? within(TOLD_MS).slice(-TOLD).map(({ words }) => words) : [],
    saidSince: (since) => said.some(({ at }) => at > since),
    isOfMany,
    forget() { theirs.pop() },
    lean: () => Math.max(LEAST, Math.min(hasChief() ? 0 : QUIET, QUIET - EACH * lately().reduce((sum, { of }) => sum + of, 0))),
    hasOthers: () => hasChief() || lately().some(({ of }) => of > 1 / 2),
    hasChief,
  }
}

/** From this much of the judge's odds on nobody doubts that they are for Chief: what stops a sending goes at once. */
export const SURELY = 2
/** And from this much on Chief may ask back what they mean. */
export const LIKELY = 1

/** They are heard as loud as this many dB under what they mostly are, where the room's voices and theirs meet. */
const FURTHER = 4
/** How loud they mostly are is the louder part of what was learned: what of somebody else's got in there is lower. */
const MOSTLY = 0.7
/** What a dB is worth beside the words, fitted to those sentences. */
const PER_DB = 0.3
/** Their voice is known by so many sentences. By fewer it says less: the first may have been a loud "Hello?". Nothing at all until then let
 *  a yes from the next table through in the first talk of whoever is new. */
export const KNOWN = 5
/** Of 56 recordings in an office those said to Chief lay within 2.4 dB of each other, and the room's in which nobody speaks by the sound 9 and more below them. A soft "Yes."
 *  has no speech in it either, by the sound, but is 6 below, or 8 (2026-12-31). */
const FAR_BELOW = 9
export const isFarBelow = (loud: number | undefined, theirs: readonly number[]): boolean => loud !== undefined && theirs.length > 0 && loud <= usualOf(theirs) - FAR_BELOW
/** So far below, and their voice is known: it is as likely somebody else, also where nobody else was heard yet. */
export const isNoneOf = (loud: number | undefined, theirs: readonly number[]): boolean => theirs.length >= KNOWN && isFarBelow(loud, theirs)
export const usualOf = (theirs: readonly number[]): number => [...theirs].sort((a, b) => a - b)[Math.floor(theirs.length * MOSTLY)]!
/** For Chief, or against it, by how loud it was against how loud they mostly are. Both in dB of full scale. */
export function nearer(loud: number | undefined, theirs: readonly number[]): number {
  if (loud === undefined || !theirs.length) return 0
  const usual = usualOf(theirs), n = Math.min(KNOWN, theirs.length)
  return Math.max(-3, Math.min(3, n / (n + 1) * (KNOWN + 1) / KNOWN * PER_DB * (loud - usual + FURTHER)))
}

/** From so far under [theirs] on it is not who speaks with Chief, where what they say cannot be taken back: a loudspeaker's "Yes." sent "Delete them" 24 times of 24, as no judge tells it from theirs (2027-01-02). */
const NOT_THEIRS = 8
/** [ordered]: how loud they were as they ordered what it is about, from where they stood then. Nothing where no loudness is known. */
export function isNotThem(loud: number | undefined, theirs: readonly number[], ordered?: number): boolean {
  if (loud === undefined || (!theirs.length && ordered === undefined)) return false
  const usual = theirs.length ? usualOf(theirs) : ordered!
  return loud <= (ordered !== undefined && ordered > usual - NOT_THEIRS ? Math.min(usual, ordered) : usual) - NOT_THEIRS
}

const WAS = '(?:yes|yeah|yep|yup|sure|of course|right|(?:it|that|this) (?:was|is)|(?:it|that) s|(?:it|that) was (?:for|to) (?:you|chief)|for (?:you|chief)|to you|có|ừ+|ừa|vâng|dạ|đúng|phải|(?:(?:nói|hỏi) )?(?:cho|với) (?:em|chief|bạn|cậu))', BESIDE = '(?:chief|please|rồi|đó|đấy|mà|nhé|nha|ạ)'
const WAS_FOR = new RegExp(`^${WAS}(?: (?:${WAS}|${BESIDE}))*$`, 'u')
const NOT_FOR = /^(?:(?:no|nope|nah|sorry|không|dạ) )*(?:(?:(?:it|that|this) (?:wasn t|was not|isn t|is not)|not)(?: really)?(?: (?:for|to) \S+(?: \S+)?)?|(?:it|that) was (?:for|to) \S+(?: \S+)?|không phải(?: (?:đâu|rồi|cho \S+|với \S+))*|(?:nói|hỏi) (?:cho|với) \S+(?: \S+)?)$/u
/** What they say to "Was that for me?", in more words than a yes or a no: "Yes, it was.", "No, that was for Daniel.". Undefined: something else. */
export const wasForMe = (words: string): boolean | undefined => { const said = plain(words); return WAS_FOR.test(said) ? true : NOT_FOR.test(said) ? false : undefined }
