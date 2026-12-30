/**
 * Chief's pick by a model of the person's own, that learned from their past calls (devices/harness-pro/training). On 678 calls of one person that
 * nothing had been chosen by it was right 543 times, recalling (recall.ts) 521 (44 to 22, p 0.009), and what the agent proposes 513; and it saw 39 of
 * their 154 no's coming (2026-12-30).
 *
 * It is asked what it was trained on, word for word: recalling's text with no past call, and one letter back. A letter may be likely for its place, so
 * every order of the options, and of the one that is ours behind them (`OWN_WAY`), goes in the one request, and what counts is the mean of the logs. Nobody waits for it: where it is not there, is slow or
 * makes no sense, recalling's pick stands.
 */
import type { Decision, DecideAccess } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { meanOf, MOST_OPTIONS, orders, PICK_PROMPT, put } from './recall.js'

export interface OwnPick { pick: number; /** Its share of all the options, and of what they would do in their own way, 0 to 1. */ sure: number; /** As sure as Chief has to be to take one alone (`Decision.enough`). */ enough?: true }
/** Longer than it takes over any network that people have, and shorter than anybody waits for Chief's view. */
const OWN_MS = 5_000

/** For each order asked how likely it holds A to Z, as logs, and from how sure on it had nine in ten right: null where there is no such bar (training/serve.py). */
interface Said { letters?: number[][]; alone?: number | null }

/** The one after the other: one card answers everybody, and with several of one person's at once its server refuses them. */
export function openOwn(decide: DecideAccess): (d: Parameters<typeof put>[0], signal: AbortSignal) => Promise<OwnPick | undefined> {
  let last: Promise<unknown> = Promise.resolve()
  return (d, signal) => {
    const pick = last.then(() => signal.aborted ? undefined : ownPick(d, decide, { signal }))
    last = pick
    return pick
  }
}

export async function ownPick(d: Parameters<typeof put>[0], decide: DecideAccess, { signal, timeoutMs = OWN_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OwnPick | undefined> {
  const options = d.options.length, count = options + 1
  if (options < 2 || options > MOST_OPTIONS) return undefined
  const until = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]), system = prompt(PICK_PROMPT), all = orders(count)
  const said = await decide('pick', { asked: all.map((order) => [{ role: 'system', content: system }, { role: 'user', content: put(d, [], undefined, order) }]) }, until).catch(() => undefined) as Said | undefined
  const logs = said?.letters?.map((one) => one.slice(0, count))
  if (logs?.length !== all.length || !logs.every((one) => one.length === count && one.every(Number.isFinite))) return undefined
  // Only what is there to take is picked, and its share is of all: where they will most likely go a way of their own nothing reaches the bar, and it is brought to them.
  const mean = meanOf(count, logs).slice(0, options), best = Math.max(...mean), sure = Math.exp(best)
  return { pick: mean.indexOf(best), sure, ...(typeof said!.alone === 'number' && sure >= said!.alone && { enough: true as const }) }
}
