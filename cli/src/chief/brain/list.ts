/**
 * DECISIONS in its order, for the Pro's list, for "what's waiting?" and for "next" alike: first what is urgent, then what an
 * agent stands still on, then what its agent works on beside; of each the older first. What was asked while no Chief was there comes
 * after the rest of each, the newest of it first: somebody new would begin with what they had let lie since yesterday. An idea of
 * Chief's own comes after all that an agent waits for.
 */
import type { ChiefAgent, ChiefRow, Decision, Mode, Reader } from '../types.js'
import { pickOf, rowPick } from '../decide/advice.js'
import { isIdea } from './check.js'
import { topicFor } from './sound.js'
import { handles } from './names.js'
import { stamp } from './page.js'

/** A time that has passed presses on for so long. */
const LATE_MS = 60 * 60_000

type AgentOf = (id: string) => ChiefAgent | undefined

/** Whether an agent that asked it does nothing until it is answered. */
const standsStill = (d: Decision, agentOf: AgentOf): boolean => [d, ...d.also ?? []].some((side) => { const state = agentOf(side.agent)?.state; return state !== undefined && state !== 'working' })

/** What amber means on the Pro: an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago. */
export const isUrgent = (d: Decision, agentOf: AgentOf, now: number): boolean => {
  if (!d.due || isIdea(d)) return false
  const due = Date.parse(d.due)
  return due > now - LATE_MS && due < now + 24 * 60 * 60_000 && standsStill(d, agentOf)
}

/** Why a row is amber, in its own words: the person saw one lit and asked what for (2026-12-29). */
const byWhen = (due: number, now: number): string => {
  const at = new Date(due), time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
  return due <= now ? `was due ${time}` : at.getDate() === new Date(now).getDate() ? `by ${time}` : `by ${time} tomorrow`
}

/** Opened so long after it was asked, nobody was there to open it. */
const MISSED_MS = 30 * 60_000
/** When it was asked, where that was before Chief was there. */
const askedBefore = (d: Decision): number | undefined => { const asked = Date.parse(d.saw?.at ?? ''); return Date.parse(d.t) - asked > MISSED_MS ? asked : undefined }

const rank = (d: Decision, agentOf: AgentOf, now: number): number => (isIdea(d) ? 3 : isUrgent(d, agentOf, now) ? 0 : standsStill(d, agentOf) ? 1 : 2)

export function inOrder(open: Decision[], agentOf: AgentOf, now: number): Decision[] {
  const ranks = new Map(open.map((d) => [d, rank(d, agentOf, now)]))
  return [...open].sort((a, b) => {
    const [before, other] = [askedBefore(a), askedBefore(b)]
    return ranks.get(a)! - ranks.get(b)! || Number(before !== undefined) - Number(other !== undefined) || (before !== undefined && other !== undefined ? other - before : Date.parse(a.t) - Date.parse(b.t)) || (a.id < b.id ? -1 : 1)
  })
}

/** Those that wait, which are in their order already, as rows, each with what Chief would choose, as it is said behind the question. [why]: why each stands
 *  where it does, for whoever watches. */
export function rowsOf(open: Decision[], reader: Pick<Reader, 'agents' | 'agent'>, now: number, mode: Mode = 'ask'): Array<ChiefRow & { why: string }> {
  const names = handles(reader.agents())
  const agentOf: AgentOf = (id) => reader.agent(id)
  return open.map((d) => {
    const urgent = isUrgent(d, agentOf, now)
    const why = isIdea(d) ? "an idea of Chief's own: no agent waits for it" : urgent ? `its agent stands still, and it has to be settled by ${stamp(d.due!)}` : standsStill(d, agentOf) ? 'its agent stands still on it' : 'its agent works on beside it'
    const its = reader.agent(d.agent), agent = names.get(d.agent) ?? its?.name ?? '', pick = pickOf(d, mode, now)
    return { id: d.id, topic: topicFor(d, agent), agent: isIdea(d) ? 'Chief' : agent, ...(!isIdea(d) && its?.engineId && { engine: its.engineId }), since: Math.floor((askedBefore(d) ?? Date.parse(d.t)) / 1_000), ...(urgent && { urgent: byWhen(Date.parse(d.due!), now) }), ...(pick !== undefined && { pick: rowPick(d.options[pick]!) }), why: `${why}, open since ${stamp(d.t)}` }
  })
}
