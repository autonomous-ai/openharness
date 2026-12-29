/**
 * Chief's steps in plain words, for the person to watch it work (chief.md, "Watching it"): what became of a decision, and the
 * chain that leads from an agent's message to what came of it.
 */
import type { Decision, Trace } from '../types.js'
import { stamp } from './page.js'

/** With nobody to watch. */
export const untraced: Trace = () => ''

export interface Chain {
  trace: Trace
  /** The last step that was about this decision: what comes next came from it. */
  last(decision: string): string | undefined
}

/** [trace], which remembers the last step of each decision, whoever wrote it. */
export function chained(trace: Trace): Chain {
  const last = new Map<string, string>()
  const about = new Map<string, string>()
  return {
    trace(step) {
      const id = trace(step)
      // A step that is added to says once which decision it is about.
      if (step.decision) about.set(id, step.decision)
      const decision = step.decision ?? about.get(id)
      if (decision && id) last.set(decision, id)
      return id
    },
    last: (decision) => last.get(decision),
  }
}

/** Why the store changed one by itself, in plain words. */
export type Why = string

/**
 * What became of a decision: the change from [before] to [now]. Undefined for one that was just opened, whose step is its
 * opener's. [nameOf]: an agent's spoken name.
 */
export function decisionStep(now: Decision, before: Decision | undefined, nameOf: (agent: string) => string, why?: Why): { title: string; code?: string[] } | undefined {
  const who = [now.agent, ...now.also?.map((side) => side.agent) ?? []].map(nameOf).join(' and ')
  const answer = typeof now.call === 'number' ? `"${now.options[now.call]}"` : `"${now.words ?? ''}"`
  const code = (...lines: Array<string | false | undefined>): { code?: string[] } => { const said = lines.filter((line): line is string => !!line); return said.length ? { code: said } : {} }
  if (!before) return why === undefined ? undefined : { title: `Opened for ${who}: ${now.question}`, ...code(why) }
  if (now.how !== before.how) {
    if (now.how === 'said') return { title: `They decided for ${who}: ${answer}`, ...code(typeof now.call !== 'number' && 'none of the options: their own words are the answer', now.sent?.some((one) => one.held) ? `${who} gets it when its turn ends` : `${who} has it, so it no longer waits`, typeof now.call === 'number' && (now.call === now.pick ? 'Chief would have picked the same' : `Chief would have picked "${now.options[now.pick]}"`)) }
    if (now.how === 'typed') return { title: `They answered ${who} at the keyboard: ${answer}`, ...code('so it no longer waits, and Chief does not ask', now.call === undefined && 'none of the options word for word: Think says later which one it was') }
    if (now.how === 'later') return { title: `Put off until ${stamp(now.until ?? now.t)}: ${now.question}`, ...code(why ?? 'off the light until then') }
    if (now.how === 'moved_on') return { title: `No longer waits: ${now.question}`, ...code(why) }
    return { title: `Back after it was put off: ${now.question}`, ...code('its time has come, and nobody has answered it meanwhile') }
  }
  if (now.outcome !== before.outcome) return { title: `What came of it: ${now.outcome}` }
  if ((now.sent?.length ?? 0) > (before.sent?.length ?? 0)) return { title: `Answered, and ${who} did not take it: ${answer}`, ...code('nobody has it, so it still waits, with their answer kept for when they say "try again"') }
  if (now.call !== before.call && now.how === 'typed') return { title: `Their answer at the keyboard was the option ${answer}` }
  const more = (now.also?.length ?? 0) - (before.also?.length ?? 0)
  if (more > 0) return { title: `${nameOf(now.also!.at(-1)!.agent)} waits on the same answer`, ...code('one question to them, and the answer goes to both') }
  if (more < 0) return { title: `${who} still waits: ${now.question}`, ...code('another that asked the same has its answer') }
  return undefined
}
