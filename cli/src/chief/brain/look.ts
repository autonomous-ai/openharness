/**
 * One agent looked at on its own the moment it stops: the model is asked three times side by side, each time with room
 * to think, whether this is the person's to decide. How many of the three would bring it tells how sure it is
 * (measured on 99 real moments, 2026-12-29: one quick call without thinking caught 33 of 44, three with it 43).
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { DECISION_KINDS, type DecisionKind, type ModelAccess } from '../types.js'
import { prompt } from './prompts.js'

/** Where the model is, and the key that is good now. [refused]: one that no longer is. */
export type LookAccess = Pick<ModelAccess, 'baseUrl' | 'model' | 'key'>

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

export const LOOKS = 3
/** Calls at once, over all agents. */
export const AT_ONCE = 24
const LOOK_MS = 60_000
const THINKING = 2_500
const MAX_TOKENS = 3_500
const FACTS = 8

/** Why a look gave no answer, in fixed words that are safe to log. */
export class LookFailed extends Error {
  constructor(readonly kind: 'cancelled' | 'timeout' | 'refused' | 'used up' | 'model' | 'unreachable' | 'unreadable') { super(`no answer from a look: ${kind}`) }
}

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

/** One look: one call, one answer. */
async function once(text: string, access: LookAccess, signal: AbortSignal): Promise<Answer> {
  const ask = async (key: string) => fetch(`${access.baseUrl}/v1/messages`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key, authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: access.model, max_tokens: MAX_TOKENS, temperature: 0.7, thinking: { type: 'enabled', budget_tokens: THINKING },
      system: prompt('think-look'), messages: [{ role: 'user', content: text }],
    }),
  })
  let body: { content?: Array<{ type: string; text?: string }> }
  try {
    let key = await access.key()
    let response = await ask(key)
    if (response.status === 401) {
      await response.body?.cancel()
      response = await ask(key = await access.key(key))
    }
    // Busy for a moment: asked again until its time is up. A day that is used up stays so.
    while ((response.status === 429 || response.status === 529) && response.headers.get('x-should-retry') !== 'false') {
      await response.body?.cancel()
      await sleep(Math.min(Math.max(Number(response.headers.get('retry-after')) || 1, 1), 10) * 1000, undefined, { signal })
      response = await ask(key)
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new LookFailed(response.status === 401 || response.status === 403 ? 'refused' : response.status === 429 ? 'used up' : 'model')
    }
    body = await response.json() as typeof body
  } catch (error) {
    if (error instanceof LookFailed) throw error
    throw new LookFailed(!signal.aborted ? 'unreachable' : signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? 'timeout' : 'cancelled')
  }
  const answer = readAnswer((body.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join(''))
  if (!answer) throw new LookFailed('unreadable')
  return answer
}

/** A line of its own for the calls to the model: [AT_ONCE] at a time, those of an agent that asks before the others. */
interface Turn { first: boolean; go(): void }
const waiting: Turn[] = []
let running = 0
async function inLine<T>(first: boolean, call: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) {
    await new Promise<void>((go) => {
      const after = first ? waiting.findIndex((t) => !t.first) : -1
      waiting.splice(after < 0 ? waiting.length : after, 0, { first, go })
    })
  } else running++
  // Whoever ends hands its place on, so the count stays as it is until nobody waits.
  try { return await call() } finally { const next = waiting.shift(); if (next) next.go(); else running-- }
}

/**
 * Three looks at one agent, [text] being all they are told: the answers that came, 0 to 3 of them, and why the others
 * did not. [first]: before the looks at others that wait.
 */
export async function lookAt(text: string, access: LookAccess, { first = false, signal }: { first?: boolean; signal?: AbortSignal } = {}): Promise<{ answers: Answer[]; failed: LookFailed['kind'][] }> {
  const looks = await Promise.allSettled(Array.from({ length: LOOKS }, () => inLine(first, () => {
    if (signal?.aborted) throw new LookFailed('cancelled')
    const limit = AbortSignal.timeout(LOOK_MS)
    return once(text, access, signal ? AbortSignal.any([signal, limit]) : limit)
  })))
  return {
    answers: looks.flatMap((l) => (l.status === 'fulfilled' ? [l.value] : [])),
    failed: looks.flatMap((l) => (l.status === 'rejected' ? [l.reason instanceof LookFailed ? l.reason.kind : 'model' as const] : [])),
  }
}
