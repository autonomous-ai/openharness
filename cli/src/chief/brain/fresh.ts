/**
 * Part 6: answers are never older than what Listen has. The page carries, for each agent, the newest message Think was shown of it
 * ([read]), and which agents each project is of ([of]). What an agent wrote past its mark, or the person wrote to it, the page has not
 * taken in: an answer about it is no answer from the page alone.
 */
import type { PageMarks } from '../shared/book.js'
import type { ChiefAgent, Decision, Reader } from '../types.js'
import type { Exchange } from './brief.js'
import { plain } from './heard.js'
import { hasFailed, sectionsOf, waitsOrBroken } from './page.js'
import { isTold } from './toldChief.js'

/** Of so many agents with something new the model is told; the others are named as not looked at. */
export const NEWS_AGENTS = 8


export interface Fresh {
  /** With something the page has not taken in, those that failed or ask first: NEWS_AGENTS at most. */
  news: ChiefAgent[]
  /** With something new beyond those. */
  unread: ChiefAgent[]
  /** The computers it does not hear from now. */
  away: string[]
  /** Whether it is known which agents it is about: a project the page has no agents of is about all of them. */
  known: boolean
  /** They told Chief something, or decided, that the page has not taken in. */
  said?: true
}

const FIRST: Partial<Record<ChiefAgent['state'], number>> = { failed: 0, asking: 1 }

/** What is new since the page, of [project]'s agents, or of all of them. */
export function freshFor({ agents, machines, marks, project, past = [], me = '' }: { agents: readonly ChiefAgent[]; machines: ReturnType<Reader['machines']>; marks: PageMarks; project?: string; /** The talk, and this computer's id for what was said here. */ past?: readonly Exchange[]; me?: string }): Fresh {
  const ids = project === undefined ? undefined : marks.of?.[plain(project)], known = project === undefined || ids !== undefined
  const read = marks.read ?? {}
  const news = agents
    .filter((one) => one.state !== 'gone' && (!ids || ids.includes(one.id)) && one.last > (read[one.id] ?? -1))
    .sort((a, b) => (FIRST[a.state] ?? 2) - (FIRST[b.state] ?? 2))
  const said = past.some((one) => isTold(one) && one.t > (marks.told?.[one.on ?? me] ?? ''))
  return { news: news.slice(0, NEWS_AGENTS), unread: news.slice(NEWS_AGENTS), away: machines.filter((one) => !one.reachable).map((one) => one.name), known, ...(said && { said: true as const }) }
}

/** Agents that stand now otherwise than the page tells: one that failed, where the lines of its project tell no failure; one that
 *  asks ([asking]), where they tell nothing that waits and no question of it is open. One of no project the page knows of is told
 *  of by no line. Where there is any, "all is well" is not said from the page (part 6). */
export function unknownStates({ agents, page, marks, open, now, asking }: { agents: readonly ChiefAgent[]; page: string; marks: PageMarks; open: readonly Decision[]; now: number; asking: boolean }): ChiefAgent[] {
  const sections = sectionsOf(page, now)
  const linesOf = (id: string): string[] => sections.filter((one) => marks.of?.[plain(one.project)]?.includes(id)).flatMap((one) => one.lines)
  return agents.filter((agent) => {
    if (agent.state === 'failed') return !linesOf(agent.id).some(hasFailed)
    if (!asking || agent.state !== 'asking') return false
    return !open.some((d) => [d, ...d.also ?? []].some((side) => side.agent === agent.id)) && !linesOf(agent.id).some(waitsOrBroken)
  })
}
