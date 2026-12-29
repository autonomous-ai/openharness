/**
 * Whom words were for that code cannot tell: Chief, or the room. Its microphone is open for twenty seconds after each answer, in an office
 * where others talk too; what a colleague said was answered thirty times in five minutes, and each answer opened it anew (2026-12-29).
 *
 * One small question to the model before the answer, and one word back, with how sure it is of that: 0.3 s. On 104 sentences that a Pro had
 * heard in an office, whom each was for known: words alone were right in 9 of 10, whatever the question's wording. How loud the voice was,
 * against theirs, is a second sign that has nothing to do with the words: with both, 3 of 47 of theirs were lost and 3 of 25 of the room's
 * answered, where all of those had been.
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

/** They are heard as loud as this many dB under what they mostly are, where the room's voices and theirs meet. */
const FURTHER = 4
/** What a dB is worth beside the words, fitted to those sentences. */
const PER_DB = 0.3
/** A voice has to be known before it says anything: theirs, in so many sentences. */
const KNOWN = 5
/** For Chief, or against it, by how loud it was against how loud they mostly are. Both in dB of full scale. */
export function nearer(loud: number | undefined, theirs: readonly number[]): number {
  if (loud === undefined || theirs.length < KNOWN) return 0
  const usual = [...theirs].sort((a, b) => a - b)[theirs.length >> 1]!
  return Math.max(-3, Math.min(3, PER_DB * (loud - usual + FURTHER)))
}
