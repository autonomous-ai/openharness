/**
 * What is being talked of: whose matter it is, and which question of that agent's, where one is open for it. Read from what they said and what they were
 * answered, never from what Chief put in by itself: behind bakery's cookies it had brought up Shop's price list, and "how long do I have?" got Shop's
 * deadline, and "which one did you recommend?" which agent they meant (2026-12-31). The one place that "it", "that" and "the other one" are read from.
 */
import type { ChiefAgent, Decision } from '../types.js'
import type { Exchange } from './brief.js'
import { content, plain, shares } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { sentences } from './speech.js'

export interface Matter { agents: string[]; /** The question of theirs that it is about, while that is open. */ decision?: string }

const BACK_TO = /(?:^| )(?:back to|return to|quay lại|về lại|trở lại)(?: (?:chuyện|vụ|việc|cái))? (.+)$/u
/** [heard]: what they say now. [past]: this talk, the oldest first. [open]: what waits for them. */
export function matterOf({ heard, past, agents, open }: { heard: string; past: readonly Exchange[]; agents: ChiefAgent[]; open: Decision[] }): Matter | undefined {
  const all = [...past.filter(({ to }) => !to), { heard, said: '' } as Exchange]
  const namedIn = (text: string): string[] => [...new Set(mentioned(agents, text).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id))]
  /** What was answered to them, without the question that Chief put behind it. */
  const answered = ({ said, stands, heard: theirs }: Exchange): string => {
    const put = theirs ? open.find(({ id }) => id === stands?.asks) : undefined, its = put && sentences(put.spoken).map(plain)
    return its ? sentences(said).filter((one) => !its.some((part) => plain(one).endsWith(part))).join(' ') : said
  }
  const aboutOf = (d: Decision): string => `${d.topic ?? ''} ${d.question} ${d.options.join(' ')}`
  /** Of these agents, since they came to it at [from]. */
  const matter = (ids: string[], from: number): Matter => {
    const its = open.filter((d) => [d.agent, ...d.also?.map(({ agent }) => agent) ?? []].some((id) => ids.includes(id)))
    const told = all.slice(from).map((one) => `${one.heard} ${answered(one)}`).join(' '), names = agents.filter(({ id }) => ids.includes(id)).map(({ name }) => name).join(' ')
    const words = content(told).filter((word) => !content(names).includes(word)), hits = (d: Decision): number => { const own = new Set(content(aboutOf(d))); return new Set(words.filter((word) => own.has(word))).size }
    // They have only just come to it, and heard nothing of it yet.
    if (from === all.length - 1 && its.length === 1) return { agents: ids, decision: its[0]!.id }
    const best = its.map((d) => ({ d, n: hits(d) })).filter(({ n }) => n > 0).sort((a, b) => b.n - a.n)
    return { agents: ids, ...(best[0] && best[0].n !== best[1]?.n && { decision: best[0].d.id }) }
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const one = all[i]!
    const named = namedIn(one.heard)
    if (named.length) return matter(named, i)
    if (!one.heard) {
      const began = open.find(({ id }) => id === one.stands?.asks)
      if (began) return { agents: [began.agent], decision: began.id }
    }
    const of = open.filter((d) => d.topic && content(d.topic).length > 0 && content(d.topic).every((word) => content(one.heard).includes(word)))
    if (of.length === 1) return { agents: [of[0]!.agent], decision: of[0]!.id }
    // "Back to the cookies.": to where these were last spoken of.
    const back = sentences(one.heard).map((part) => BACK_TO.exec(plain(part))?.[1]).find(Boolean)
    if (back) {
      const at = all.slice(0, i).findLastIndex((before) => shares(back, `${before.heard} ${answered(before)}`))
      if (at >= 0) { i = at + 1; continue }
    }
    const told = one.said ? namedIn(answered(one)) : []
    if (told.length > 1) return undefined
    if (told.length === 1) return matter(told, i)
  }
  return undefined
}
