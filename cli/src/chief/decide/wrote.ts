/**
 * What the person wrote last to any of their agents: "no release yet, we test it first" to one of them decides what the next asks, and answers no question, so it is no decision. Both models have
 * it in front of a question (recall.ts `beside`). With it recalling had 243 right of 318, and 240 without, and 58 in place of 51 of the 130 that they answered in a way of their own (2027-01-01).
 *
 * It is out of Chief's own record (listen/), read once as Chief begins to think and then kept as it comes: ten agents of 40,000 messages each took 230 ms to look through at a question.
 */
import { setImmediate as others } from 'node:timers/promises'
import { errorKind } from '../../lib/log.js'
import type { ChiefMessage, Log, Reader } from '../types.js'
import { projectOf, theirs } from './collect.js'
import { isSecretAlone } from './handedOver.js'

/** [to]: the folder that the agent works in, by its name. */
export interface Wrote { at: string; to: string; text: string }
export interface WroteLast {
  /** The last [WROTE] of the [WROTE_MS] before [t], the newest last. */
  before(t: string): Wrote[]
  close(): void
}
export const WROTE = 10
const WROTE_MS = 6 * 60 * 60_000
/** So many are kept: a question may have opened a while ago. */
const KEPT = 200

export function openWrote(reader: Pick<Reader, 'agents' | 'read' | 'follow'>, log: Log = () => {}, now: () => number = Date.now): WroteLast {
  /** By the agent and the message's number, as one may come both ways. In the order of time. */
  let kept: Array<Wrote & { id: string }> = [], isOver = false
  const take = (agent: { id: string; folder: string }, messages: readonly ChiefMessage[]): void => {
    const have = new Set(kept.map(({ id }) => id)), since = new Date(now() - WROTE_MS).toISOString()
    const its = messages.filter(({ n, from, at }) => from === 'person' && at >= since && !have.has(`${agent.id} ${n}`)).flatMap(({ n, at, text }) => {
      const words = theirs(text)
      // A bare password says whom it was given to and nothing else, and no mask knows it.
      return words && !isSecretAlone(words) ? [{ id: `${agent.id} ${n}`, at, to: projectOf(agent.folder), text: words }] : []
    })
    if (its.length) kept = [...kept.filter(({ at }) => at >= since), ...its].sort((a, b) => a.at.localeCompare(b.at)).slice(-KEPT)
  }
  const unfollow = reader.follow(({ agent, messages }) => { take(agent, messages) })
  const begin = async (): Promise<void> => {
    for (const agent of reader.agents()) {
      if (isOver) return
      if (now() - (Date.parse(agent.personAt) || 0) > WROTE_MS) continue
      take(agent, await reader.read(agent.id, { by: 'person', limit: WROTE }))
      await others()
    }
  }
  begin().catch((error: unknown) => { log(`[chief] what they wrote last was not read: ${errorKind(error)}`) })
  return {
    before(t) {
      const since = new Date(Date.parse(t) - WROTE_MS).toISOString()
      return kept.filter(({ at }) => at >= since && at < t).slice(-WROTE).map(({ at, to, text }) => ({ at, to, text }))
    },
    close() { isOver = true; unfollow() },
  }
}
