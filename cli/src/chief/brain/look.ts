/**
 * One agent looked at on its own the moment it stops: the model is asked three times side by side, each time with room
 * to think, whether this is the person's to decide. How many of the three would bring it tells how sure it is
 * (measured on 99 real moments, 2026-12-29: one quick call without thinking caught 33 of 44, three with it 43).
 */
import { DECISION_KINDS, type DecisionKind, type Step } from '../types.js'
import { prompt } from './prompts.js'
import { LookFailed, reason, type LookAccess } from './reason.js'

export { AT_ONCE, LookFailed, type LookAccess } from './reason.js'

/** What one look makes of an agent. All after `why` is there only when it would bring it. */
export interface Answer {
  /** What the agent's last message leaves for the person to settle; empty for nothing. */
  asks: string
  if_silent: string
  bring: boolean
  why: string
  question: string
  options: string[]
  pick: number
  pick_why: string
  kind: DecisionKind
  spoken: string
  /** What the person would ask next, each with its answer from the messages. */
  facts: string[]
}

/** All that the model made of it once, for whoever watches. */
export type Run = NonNullable<Step['runs']>[number]

export const LOOKS = 3
/** Its standing prompt, `prompts/think-look.md`. */
export const LOOK_PROMPT = 'think-look'
const LOOK_MS = 60_000
const THINKING = 2_500
const MAX_TOKENS = 3_500
const FACTS = 8

const words = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(words).filter(Boolean) : [])

/** The JSON object in what the model wrote, whatever it put around it; undefined when there is none that says yes or no. */
export function readAnswer(text: string): Answer | undefined {
  const from = text.indexOf('{'), to = text.lastIndexOf('}')
  let said: Record<string, unknown>
  try { said = JSON.parse(text.slice(from, to + 1)) as Record<string, unknown> } catch { return undefined }
  if (typeof said?.bring !== 'boolean') return undefined
  return {
    asks: words(said.asks), if_silent: words(said.if_silent), bring: said.bring, why: words(said.why), question: words(said.question),
    options: list(said.options), pick: Number.isInteger(said.pick) ? said.pick as number : 0, pick_why: words(said.pick_why),
    kind: DECISION_KINDS.find((k) => k === said.kind) ?? 'other', spoken: words(said.spoken), facts: list(said.facts).slice(0, FACTS),
  }
}

/** One look: one call, one answer, and all that the model made of it, also when that is no answer. */
async function once(text: string, access: LookAccess, first: boolean, signal?: AbortSignal): Promise<{ answer?: Answer; run: Run; failed?: LookFailed['kind'] }> {
  const from = Date.now()
  try {
    const { text: out, ...run } = await reason({ system: prompt(LOOK_PROMPT), text, access, thinking: THINKING, maxTokens: MAX_TOKENS, timeoutMs: LOOK_MS, signal, first })
    const answer = readAnswer(out)
    return answer ? { answer, run: { ...run, out } } : { run: { ...run, out, failed: 'unreadable' }, failed: 'unreadable' }
  } catch (error) {
    const failed = error instanceof LookFailed ? error.kind : 'model'
    return { run: { out: '', ms: Date.now() - from, failed }, failed }
  }
}

/** [answers] are those that came, 0 to 3, in the order of [runs], and [failed] why the others did not. */
export interface Looks { answers: Answer[]; failed: LookFailed['kind'][]; runs: Run[] }

/** Three looks at one agent, [text] being all they are told. [first]: before the looks at others that wait. */
export async function lookAt(text: string, access: LookAccess, { first = false, signal }: { first?: boolean; signal?: AbortSignal } = {}): Promise<Looks> {
  const looks = await Promise.all(Array.from({ length: LOOKS }, () => once(text, access, first, signal)))
  return { answers: looks.flatMap((l) => l.answer ?? []), failed: looks.flatMap((l) => l.failed ?? []), runs: looks.map((l) => l.run) }
}
