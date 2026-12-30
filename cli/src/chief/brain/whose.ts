/**
 * Whose work "is it ready?" is about, where they name nobody (`asksIfDone`, plain.ts): of the one that was just spoken of, else of what they
 * asked an agent for in the last hour, themselves or through Chief. Where that is several, code asks which, and no model picks one.
 */
import type { ChiefAgent } from '../types.js'

/** What they asked for longer ago is not what they come back for with two words. */
const ASKED_MS = 60 * 60_000

/** Their ids, what they asked for last first. [about]: who was just spoken of. [sent]: what went through Chief. Of several that were spoken
 *  of it is those that they asked for something, where there are any. */
export function whoseWork(agents: ChiefAgent[], { about, sent, now }: { about: string[]; sent: ReadonlyArray<{ agent: string; at: string; ok: boolean }>; now: number }): string[] {
  const asked = agents.flatMap(({ id, state, personAt }) => {
    const at = Math.max(...[personAt, ...sent.filter((one) => one.ok && one.agent === id).map((one) => one.at)].map((one) => Date.parse(one) || 0))
    return state === 'stopped' || state === 'gone' || now - at >= ASKED_MS ? [] : [{ id, at }]
  }).sort((a, b) => b.at - a.at).map(({ id }) => id)
  const spoken = about.filter((id) => agents.some((one) => one.id === id)), both = spoken.filter((id) => asked.includes(id))
  if (!spoken.length) return asked
  return spoken.length > 1 && both.length ? both : spoken
}
