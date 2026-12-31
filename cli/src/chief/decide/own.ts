/**
 * Chief's pick by a model of the person's own, that learned from their past calls (devices/harness-pro/training). On 678 calls of one person that
 * nothing had been chosen by it was right 543 times, recalling (recall.ts) 521 (44 to 22, p 0.009), and what the agent proposes 513; and it saw 39 of
 * their 154 no's coming (2026-12-30).
 *
 * It is asked in the words it was trained on, with what they had decided before in front, as recalling has it (recall.ts `beside`), though it was not taught with that: of 448
 * other calls it had 248 of the 318 with an option right so, and 242 without, and saw 20 of the 64 where they chose otherwise than the agent, and 9 without (p 0.003,
 * 2026-12-31). One letter comes back. A letter may be likely for its place, so
 * every order of the options, and of the one that is ours behind them (`OWN_WAY`), goes in the one request, and what counts is the mean of the logs. Nobody waits for it: where it is not there, is slow or
 * makes no sense, recalling's pick stands.
 */
import type { Decision, DecideAccess } from '../types.js'
import { prompt } from '../brain/prompts.js'
import type { Wrote } from './wrote.js'
import { beside, likeliest, meanOf, MOST_OPTIONS, orders, PICK_PROMPT, put } from './recall.js'

export interface OwnPick { pick: number; /** Its share of all the options, and of what they would do in their own way, 0 to 1. */ sure: number; /** It finds it likelier that they take none of them (`Decision.other`). */ isOther: boolean }
/** Longer than it takes over any network that people have, and shorter than anybody waits for Chief's view. */
const OWN_MS = 5_000

/** For each order asked how likely it holds A to Z, as logs (training/serve.py). */
interface Said { letters?: number[][] }

/** The one after the other: one card answers everybody, and with several of one person's at once its server refuses them. */
export function openOwn(decide: DecideAccess): (d: Parameters<typeof put>[0], all: readonly Decision[], wrote: readonly Wrote[], signal: AbortSignal) => Promise<OwnPick | undefined> {
  let last: Promise<unknown> = Promise.resolve()
  return (d, all, wrote, signal) => {
    const pick = last.then(() => signal.aborted ? undefined : ownPick(d, all, wrote, decide, { signal }))
    last = pick
    return pick
  }
}

/** [past]: all that they decided, of which it is shown what came before [d]. */
export async function ownPick(d: Parameters<typeof put>[0], past: readonly Decision[], wrote: readonly Wrote[], decide: DecideAccess, { signal, timeoutMs = OWN_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OwnPick | undefined> {
  const options = d.options.length, count = options + 1
  if (options < 2 || options > MOST_OPTIONS) return undefined
  const until = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]), system = prompt(PICK_PROMPT), all = orders(count), before = beside(d, past, wrote).text
  const said = await decide('pick', { asked: all.map((order) => [{ role: 'system', content: system }, { role: 'user', content: put(d, before, undefined, order) }]) }, until).catch(() => undefined) as Said | undefined
  const rows: unknown = said?.letters, logs = Array.isArray(rows) ? rows.map((one: unknown) => (Array.isArray(one) ? one.slice(0, count) as number[] : [])) : []
  if (logs.length !== all.length || !logs.every((one) => one.length === count && one.every(Number.isFinite))) return undefined
  const { pick, best, isOther } = likeliest(meanOf(count, logs))
  return { pick, sure: Math.exp(best), isOther }
}
