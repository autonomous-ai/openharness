/**
 * Which agents have something new for the person: their tiles on LIVE are green (devices/harness-pro/docs/live-talk.md, "What is news, and what is spoken"). A message of
 * the agent's that they have not heard, and that is for them. By code alone.
 */
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision, Reader } from '../../types.js'
import { isIdea, isOpen } from '../check.js'
import { saysNothingYet } from './says.js'

/** What is older is no news. */
const NEWS_MS = 4 * 60 * 60_000
/** So many green tiles go to the Pro. */
const MOST = 100

/** Something an agent has for them. [of]: the question on its screen, else a message of its. */
export interface New { agent: string; at: string; text: string; n: number; of: 'message' | 'screen'; /** It stopped on this. */ failure?: string }

export interface NewsOf {
  /** What is new of [agent] for them, or undefined. */
  of(agent: string): New | undefined
  /** All that have something new, the newest first. */
  green(): string[]
  /** The newest that [agent] has written, whoever it was for. */
  last(agent: string): ChiefMessage | undefined
  /** They heard all of [agent]'s up to [at]. */
  heard(agent: string, at: string): void
  /** Their words did not reach it, and it could not say so: [text] is that. Without it that is over. */
  lost(agent: string, text?: string): void
  hasHeard(agent: string, at: string): boolean
  /** The first that [agent] wrote after their words of LIVE that says something. */
  answers(agent: string, n: number): void
  change(change: ChiefChange): void
  /** What the agents wrote lately, read once at the start. */
  begin(): Promise<void>
}

export function openNews({ reader, decisions, now }: { reader: Pick<Reader, 'agents' | 'agent' | 'read'>; decisions: () => Decision[]; now: () => number }): NewsOf {
  const latest = new Map<string, ChiefMessage>(), notices = new Map<string, ChiefMessage>(), upTo = new Map<string, string>(), answer = new Map<string, number>(), undelivered = new Map<string, New>()
  const put = (id: string, message: ChiefMessage): void => { if (message.from === 'harness') notices.set(id, message); if (message.from === 'agent' && message.text.trim() && message.n > (latest.get(id)?.n ?? 0)) latest.set(id, message) }
  const isFresh = (at: string): boolean => now() - Date.parse(at) < NEWS_MS
  /** They have heard it, or have written to that agent since. */
  const isKnown = (agent: ChiefAgent, at: string): boolean => (upTo.get(agent.id) ?? '') >= at || (agent.personAt !== '' && agent.personAt > at)

  /** Which agents have a question before them that is open, and since which message of theirs. */
  const waiting = (): Map<string, number> => { const all = new Map<string, number>(); for (const d of decisions()) if (isOpen(d) && !isIdea(d) && d.how === undefined && d.message > 0) all.set(d.agent, Math.min(d.message, all.get(d.agent) ?? Infinity)); return all }
  const of = (id: string, waits = waiting()): New | undefined => {
    const own = undelivered.get(id), agent = reader.agent(id)
    if (own) return own
    if (!agent || agent.state === 'gone') return undefined
    if (agent.state === 'asking' && agent.question) return isFresh(agent.at) && !isKnown(agent, agent.at) ? { agent: id, at: agent.at, text: agent.question.text, n: agent.last, of: 'screen' } : undefined
    const message = latest.get(id), notice = notices.get(id)
    // It failed in what they had it do: that is news, whatever it wrote before.
    if (agent.state === 'failed' && agent.person > 0 && agent.answered === agent.person) {
      const isOf = notice !== undefined && notice.n > agent.person, since = message !== undefined && message.n > agent.person ? message : undefined
      return isFresh(agent.at) && !isKnown(agent, agent.at) ? { agent: id, at: agent.at, text: since?.text ?? '', n: agent.last, of: 'message', failure: isOf ? notice.text : '' } : undefined
    }
    if (!message || !isFresh(message.at) || isKnown(agent, message.at) || saysNothingYet(message.text)) return undefined
    // Its turn is over, and the last word to it was theirs.
    const isOver = agent.state !== 'working' && agent.person > 0 && agent.answered === agent.person && message.n > agent.person
    const isAsked = (waits.get(id) ?? Infinity) <= message.n
    return isOver || isAsked || (answer.get(id) ?? Infinity) <= message.n ? { agent: id, at: message.at, text: message.text, n: message.n, of: 'message' } : undefined
  }
  return {
    of: (id) => of(id),
    green: () => { const waits = waiting(); return reader.agents().flatMap(({ id }) => of(id, waits) ?? []).sort((a, b) => (a.at > b.at ? -1 : 1)).slice(0, MOST).map(({ agent }) => agent) },
    last: (id) => latest.get(id),
    heard(id, at) {
      if (at > (upTo.get(id) ?? '')) upTo.set(id, at)
      if ((undelivered.get(id)?.at ?? '') <= at) undelivered.delete(id)
      if ((latest.get(id)?.at ?? '') <= at) answer.delete(id)
    },
    lost(id, text) { if (text === undefined) undelivered.delete(id); else undelivered.set(id, { agent: id, at: new Date(now()).toISOString(), text, n: reader.agent(id)?.last ?? 0, of: 'message' }) },
    hasHeard: (id, at) => (upTo.get(id) ?? '') >= at,
    answers(id, n) { answer.set(id, n) },
    change({ agent, messages, older }) { if (!older) for (const message of messages) put(agent.id, message) },
    async begin() {
      await Promise.all(reader.agents().filter((agent) => agent.state !== 'gone' && isFresh(agent.at)).map(async ({ id }) => { for (const by of ['agent', 'harness'] as const) for (const one of await reader.read(id, { limit: 1, by })) put(id, one) }))
    },
  }
}
