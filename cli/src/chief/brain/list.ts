/**
 * DECISIONS in its order, for the Pro's list, for "what's waiting?" and for "next" alike: first what is urgent, then what an
 * agent stands still on, then what its agent works on beside; of each the older first. What was asked while no Chief was there comes
 * after the rest of each, the newest of it first: somebody new would begin with what they had let lie since yesterday. An idea of
 * Chief's own comes after all that an agent waits for.
 */
import type { ChiefAgent, ChiefRow, Decision, DecisionKind, Mode, Reader, RowIcon } from '../types.js'
import { pickOf, rowPick } from '../decide/advice.js'
import { isIdea } from './check.js'
import { topicFor } from './sound.js'
import { handles } from './names.js'
import { stamp } from './page.js'
import { privateRow } from './private.js'
import { tongueOf } from './heard.js'
import { DOES_EN, DOES_VI } from './words.js'
import { reportTime } from './talk/warning.js'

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

/** A topic can describe an outcome even while the agent only plans it. Keep the subject and reserve space for the time. */
function rowTopic(d: Decision, agent: string): string {
  const topic = topicFor(d, agent)
  if (!d.isPlan && !d.warning) return topic
  const vi = tongueOf(topic, tongueOf(d.spoken)) === 'vi'
  const done = !!d.warning?.did
  const time = done ? reportTime(d) : d.due ? stamp(d.due).slice(-5) : ''
  const tail = done
    ? vi ? ` · Đã làm trái lời dặn${time ? ', ' + time : ''}` : ` · Went against instructions${time ? ' at ' + time : ''}`
    : vi ? `: dự định${time ? ' ' + time : ''}` : ` planned${time ? ' for ' + time : ''}`
  const words = topic.split(/\s+/u)
  const end = words.findIndex((word, index) => {
    // The first word can name the subject, as in "Wedding photos" and "Shared folder".
    if (index === 0) return false
    const lower = word.toLowerCase()
    return vi ? DOES_VI.has(lower) || /^(?:đã|xong|bật|tắt|hoàn tất|sẽ|dự|đang)$/u.test(lower)
      : DOES_EN.has(lower) || /(?:ed|ing)$|^(?:live|done|sent|ready|complete|finished|on|off|up|out|now|was|is|will|has|already|went|gone|built|made|at|by|for)$/u.test(lower)
  })
  const head = words.slice(0, end < 0 ? words.length : end).join(' ') || (vi ? 'Việc' : 'Action')
  const room = 48 - Buffer.byteLength(tail)
  let subject = ''
  for (const letter of head) {
    if (Buffer.byteLength(subject + letter) > room) break
    subject += letter
  }
  return subject.trimEnd() + tail
}

/** A covered report shows the act's clock. Only an upcoming plan has a time to intervene. */
function coverOf(d: Decision, now: number): string {
  const vi = tongueOf(d.spoken) === 'vi'
  if (d.warning?.did) {
    const time = reportTime(d)
    return vi ? 'Riêng tư · Đã làm trái lời dặn' + (time ? ', ' + time : '')
      : 'Private · Went against instructions' + (time ? ' at ' + time : '')
  }
  if ((d.isPlan || d.warning) && d.due && Date.parse(d.due) > now) {
    const time = stamp(d.due).slice(-5)
    return (vi ? 'Riêng tư · trước ' : 'Private · before ') + time
  }
  return vi ? 'Riêng tư' : 'Private'
}

const CAREFUL: ReadonlySet<DecisionKind> = new Set(['delete', 'spend', 'fix'])
/** By what the decision is, never by its words. None: a question. */
const iconOf = (d: Decision): RowIcon | undefined => (isIdea(d) ? 'idea' : d.warning || CAREFUL.has(d.kind) ? 'care' : d.kind === 'ship' ? 'ship' : undefined)

/** Those that wait, which are in their order already, as rows, each with what Chief would choose, as it is said behind the question. [why]: why each stands
 *  where it does, for whoever watches. [mayBeHeard]: others may be there. */
export function rowsOf(open: Decision[], reader: Pick<Reader, 'agents' | 'agent'>, now: number, mode: Mode = 'ask', mayBeHeard = false, covered?: (d: Decision) => boolean): Array<ChiefRow & { why: string }> {
  const agents = reader.agents()
  const names = handles(agents)
  const agentOf: AgentOf = (id) => reader.agent(id)
  return open.map((d) => {
    const urgent = isUrgent(d, agentOf, now)
    const why = isIdea(d) ? "an idea of Chief's own: no agent waits for it" : urgent ? `its agent stands still, and it has to be settled by ${stamp(d.due!)}` : standsStill(d, agentOf) ? 'its agent stands still on it' : 'its agent works on beside it'
    const its = reader.agent(d.agent), agent = names.get(d.agent) ?? its?.name ?? '', pick = pickOf(d, mode, now), icon = iconOf(d)
    const cover = (covered ? covered(d) : mayBeHeard && privateRow(d, agents)) ? coverOf(d, now) : undefined
    return { id: d.id, topic: rowTopic(d, agent), agent: isIdea(d) ? 'Chief' : agent, ...(icon && { icon }), ...(!isIdea(d) && its?.engineId && { engine: its.engineId }), ...(cover && { cover }), since: Math.floor((askedBefore(d) ?? Date.parse(d.t)) / 1_000), ...(urgent && { urgent: byWhen(Date.parse(d.due!), now) }), ...(pick !== undefined && { pick: rowPick(d.options[pick]!) }), why: `${why}, open since ${stamp(d.t)}` }
  })
}
