/**
 * One call to the model with room to think, and no session: a look at an agent (look.ts), a second thought behind an answer
 * (second.ts). At most [AT_ONCE] at a time, and those the person waits for before the others.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { ModelAccess } from '../types.js'

/** Where the model is, and the key that is good now. [refused]: one that no longer is. */
export type LookAccess = Pick<ModelAccess, 'baseUrl' | 'model' | 'key'>

/** Calls at once, over all that make one. */
export const AT_ONCE = 24

/** Why a call gave no answer, in fixed words that are safe to log. */
export class LookFailed extends Error {
  constructor(readonly kind: 'cancelled' | 'timeout' | 'refused' | 'used up' | 'model' | 'unreachable' | 'unreadable') { super(`no answer from a look: ${kind}`) }
}

export interface Reasoned {
  system: string
  text: string
  access: LookAccess
  /** Tokens it may think, of [maxTokens] in all. */
  thinking: number
  maxTokens: number
  /** From when its turn comes. */
  timeoutMs: number
  signal?: AbortSignal
  /** Before those that wait and are not. */
  first?: boolean
}

/** What it wrote, and what it thought before that, whole. */
export interface Reasoning { text: string; thought?: string; ms: number; tokens?: number }

/** One call. Rejects with LookFailed. */
export function reason(asked: Reasoned): Promise<Reasoning> {
  return inLine(asked.first ?? false, () => {
    if (asked.signal?.aborted) throw new LookFailed('cancelled')
    const limit = AbortSignal.timeout(asked.timeoutMs)
    return once(asked, asked.signal ? AbortSignal.any([asked.signal, limit]) : limit)
  })
}

async function once({ system, text, access, thinking, maxTokens }: Reasoned, signal: AbortSignal): Promise<Reasoning> {
  const since = Date.now()
  const ask = async (key: string) => fetch(`${access.baseUrl}/v1/messages`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key, authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: access.model, max_tokens: maxTokens, temperature: 0.7, thinking: { type: 'enabled', budget_tokens: thinking },
      system, messages: [{ role: 'user', content: text }],
    }),
  })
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
    const body = await response.json() as { content?: Array<{ type: string; text?: string; thinking?: string }>; usage?: { input_tokens?: number; output_tokens?: number } }
    const parts = body.content ?? []
    const thought = parts.filter((c) => c.type === 'thinking').map((c) => c.thinking ?? '').join('\n')
    const tokens = (body.usage?.input_tokens ?? 0) + (body.usage?.output_tokens ?? 0)
    return { text: parts.filter((c) => c.type === 'text').map((c) => c.text ?? '').join(''), ...(thought && { thought }), ms: Date.now() - since, ...(tokens && { tokens }) }
  } catch (error) {
    if (error instanceof LookFailed) throw error
    throw new LookFailed(!signal.aborted ? 'unreachable' : signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? 'timeout' : 'cancelled')
  }
}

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
