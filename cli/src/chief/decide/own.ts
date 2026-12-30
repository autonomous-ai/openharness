/**
 * Chief's pick by a model of the person's own, that learned from their past calls (devices/harness-pro/training). On 678 calls of one person that
 * nothing had been chosen by it was right 543 times, recalling (recall.ts) 521 (44 to 22, p 0.009), and what the agent proposes 513; and it saw 39 of
 * their 154 no's coming (2026-12-30).
 *
 * It is asked what it was trained on, word for word: recalling's text with no past call, and one letter back. A letter may be likely for its place, so
 * it is asked once for each order of the options, and what counts is the mean of the logs. Nobody waits for it: where it is not there, is slow or gives
 * no letter, recalling's pick stands.
 */
import type { Decision, OwnAccess } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { likeliest, PICK_PROMPT, put } from './recall.js'

export type { OwnAccess }
export interface OwnPick { pick: number; /** Its share of all the options, 0 to 1. */ sure: number }
/** In all, with every order asked at once. */
const OWN_MS = 5_000
const LETTERS = 26

interface Said { choices?: Array<{ logprobs?: { content?: Array<{ top_logprobs?: Array<{ token: string; logprob: number }> }> } }> }

export async function ownPick(d: Parameters<typeof put>[0], own: OwnAccess, { signal, timeoutMs = OWN_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OwnPick | undefined> {
  const count = d.options.length
  if (count < 2 || count > LETTERS) return undefined
  const until = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
  const ask = async (order: number[]): Promise<number[]> => {
    const response = await fetch(`${own.url}/v1/chat/completions`, {
      method: 'POST', redirect: 'error', signal: until, headers: { 'content-type': 'application/json', authorization: `Bearer ${own.key}` },
      body: JSON.stringify({ max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: LETTERS, messages: [{ role: 'system', content: prompt(PICK_PROMPT) }, { role: 'user', content: put(d, [], undefined, order) }] }),
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error('no answer') }
    const top = ((await response.json()) as Said).choices?.[0]?.logprobs?.content?.[0]?.top_logprobs ?? []
    const by = order.map((_, place) => top.find(({ token }) => token === String.fromCharCode(65 + place))?.logprob), known = by.filter((one) => one !== undefined)
    if (!known.length) throw new Error('no letter')
    // One that is not among the likeliest is at most as likely as the last of those.
    return by.map((one) => one ?? Math.min(...known))
  }
  return await likeliest(count, ask).catch(() => undefined)
}
