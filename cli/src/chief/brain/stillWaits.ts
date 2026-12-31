/**
 * What was read back to them waits for their yes, whatever they only ask in between. "What exactly did you tell them?" "Nothing yet." "Send it through, then." had sent
 * what they had put aside before it, as nothing said any more what it was that waited (2026-12-31).
 */
import type { Exchange } from './brief.js'
import { isQuestion, sendsOff } from './heard.js'

/** Behind that the talk is another one. */
const WAITS_MS = 10 * 60_000

/** The newest of [past] that waits so. Anything they said to it but a question, or that Chief brought since, is an end to that. */
export function waitingFor(past: readonly Exchange[], now: number): Exchange | undefined {
  for (const one of [...past].reverse()) {
    if (now - Date.parse(one.t) > WAITS_MS) return undefined
    if (one.stands && (one.stands.second || one.stands.offer || one.stands.crowd)) return one
    if (one.heard === '' || !isQuestion(one.heard) || sendsOff(one.heard)) return undefined
  }
  return undefined
}
