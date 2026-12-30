/**
 * Whom words were for that code cannot tell: Chief, or the room. Its microphone is open for twenty seconds after each answer, in an office
 * where others talk too; what a colleague said was answered thirty times in five minutes, and each answer opened it anew (2026-12-29).
 *
 * One small question to the model before the answer, and one word back, with how sure it is of that: 0.3 s. Three things go with it: what
 * code saw in the words (talk.ts), how loud the voice was against theirs, and how much of the room was heard lately. On 92 sentences that a
 * Pro had heard in an office, whom each was for known, 4 of 53 of theirs were lost and 5 of 39 of the room's answered, where all of those
 * had been.
 */
import type { LookAccess } from './reason.js'
import { oddsOf } from './reason.js'
import { prompt } from './prompts.js'

/** What was heard, and what of the talk was before it, the newest last. */
export interface Overheard {
  heard: string
  past: ReadonlyArray<{ heard: string; said: string }>
  /** What Chief said last, and how long ago it began to. */
  before?: { text: string; ago: number }
}

/** Nobody waits longer for a word: they get an answer then, or none, as code thinks. */
const WHOM_MS = 2_500
const PAST = 2

/** The log of the odds that it was for Chief: over 0, it more likely was. Undefined: the model told nothing. */
export async function toWhom(asked: Overheard, access: LookAccess, signal: AbortSignal): Promise<number | undefined> {
  const { before, past, heard } = asked, isLast = before !== undefined && past.at(-1)?.said === before.text
  const lines = past.slice(-PAST - 1).flatMap((one, i, all) => [one.heard && `They: ${one.heard}`, one.said && !(isLast && i === all.length - 1) && `Chief: ${one.said}`]).filter(Boolean)
  const last = before && `Chief spoke last, ${Math.round(before.ago / 1000)} seconds ago: "${before.text}"\n${before.text.trim().endsWith('?') ? 'It asked them that, and waits for an answer.' : 'It asked them nothing.'}`
  const text = [lines.length ? `Before:\n${lines.join('\n')}` : '', last, `\nHeard now: "${heard}"`].filter(Boolean).join('\n')
  return await oddsOf({ system: prompt('whom'), text, access, of: 'chief', against: 'room', timeoutMs: WHOM_MS, signal }).catch(() => undefined)
}

/** The same on a line of LIVE, between them and the agent they pressed: the log of the odds that it was for that one. Asked in words of its own, as what a person tells
 *  an agent is mostly about something new: of 60 real follow-ups the talk's question lost 6 in a quiet room and 23 in a loud one, this one 2 and 3 (2026-12-30). */
export async function onLine({ heard, before }: Overheard, access: LookAccess, signal: AbortSignal): Promise<number | undefined> {
  const last = before ? `The agent said last, ${Math.round(before.ago / 1000)} seconds ago: "${before.text}"` : 'The agent has not answered yet.'
  return await oddsOf({ system: prompt('line-whom'), text: `${last}\n\nHeard now: "${heard}"`, access, of: 'agent', against: 'room', timeoutMs: WHOM_MS, signal }).catch(() => undefined)
}

/** Where nobody else was heard, words are for Chief unless the model is this sure that they are not: at home none of theirs may get silence. */
const QUIET = 2
/** Less by this with each sentence of the room's, down to [LEAST]. Once three had been heard within five minutes, 40 of the next 41 were. */
const EACH = 0.7
const LEAST = -1.5
/** The room is remembered for this long. */
const ROOM_MS = 10 * 60_000
/** And that another Chief stands in it for a working day, as desks stay where they are. */
const DESKS_MS = 8 * 60 * 60_000
export interface Room {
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
  const hasChief = (): boolean => now() - chiefAt < DESKS_MS
  const lately = (): typeof theirs => theirs = theirs.filter(({ at }) => now() - at < ROOM_MS)
  return {
    heard(odds) { theirs.push({ at: now(), of: 1 / (1 + Math.exp(odds)) }) },
    heardChief() { chiefAt = now() },
    forget() { theirs.pop() },
    lean: () => Math.max(LEAST, Math.min(hasChief() ? 0 : QUIET, QUIET - EACH * lately().reduce((sum, { of }) => sum + of, 0))),
    hasOthers: () => hasChief() || lately().some(({ of }) => of > 1 / 2),
    hasChief,
  }
}

/** They are heard as loud as this many dB under what they mostly are, where the room's voices and theirs meet. */
const FURTHER = 4
/** How loud they mostly are is the louder part of what was learned: what of somebody else's got in there is lower. */
const MOSTLY = 0.7
/** What a dB is worth beside the words, fitted to those sentences. */
const PER_DB = 0.3
/** Their voice is known by so many sentences. By fewer it says less: the first may have been a loud "Hello?". Nothing at all until then let
 *  a yes from the next table through in the first talk of whoever is new. */
const KNOWN = 5
/** For Chief, or against it, by how loud it was against how loud they mostly are. Both in dB of full scale. */
export function nearer(loud: number | undefined, theirs: readonly number[]): number {
  if (loud === undefined || !theirs.length) return 0
  const usual = [...theirs].sort((a, b) => a - b)[Math.floor(theirs.length * MOSTLY)]!, n = Math.min(KNOWN, theirs.length)
  return Math.max(-3, Math.min(3, n / (n + 1) * (KNOWN + 1) / KNOWN * PER_DB * (loud - usual + FURTHER)))
}
