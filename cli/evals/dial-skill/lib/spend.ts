import { sumUsage, type Usage } from './parse.js'

// One Usage, the stream's: the summary takes it from here, beside the prices.
export type { Usage }

/** What a row, error row or probe row billed: the agent's call and, when it was judged, the judge's, and what its runs
 *  cut before their result event are charged beyond their printed usage (cutUsd). */
export interface Billed { model?: string | null; usage?: Usage; judge_model?: string | null; judge_usage?: Usage; cut_usd?: number }

type Price = { in: number; out: number; cache_read: number }

// $ per million tokens: input and output from the claude-api skill's Current Models table (cached 2026-11-03); cache
// reads at each model's own rate, as Claude Code bills them (the spec checks a billed run's total_cost_usd).
export const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { in: 4, out: 20, cache_read: 0.2 },
}

// The guard must never count an unpriced call as free, so it bills one at the highest known rate of each kind.
const HIGHEST: Price = {
  in: Math.max(...Object.values(PRICES).map(p => p.in)),
  out: Math.max(...Object.values(PRICES).map(p => p.out)),
  cache_read: Math.max(...Object.values(PRICES).map(p => p.cache_read)),
}

/** Archived runs cost $0.32 at most, judge included; the late-need scenarios' longer runs and the crowd's longer
 *  prompt get room up to $1.50. */
export const RUN_RESERVE_USD = 1.5

function priceOf(model: string | null | undefined) {
  if (!model) return undefined
  // Longest matching prefix, as the runner accepts a served model that starts with the requested one.
  const key = Object.keys(PRICES).filter(k => model.startsWith(k)).sort((a, b) => b.length - a.length)[0]
  return key ? PRICES[key] : undefined
}

export function tokensOf(u: Usage | undefined): number {
  return (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0)
    + (u?.cache_creation_input_tokens ?? 0)
}

// A cache write bills by how long the cache keeps it: 1.25× input for 5 minutes, 2× for the hour Claude Code asks
// for. A write not known to be 5-minute, as in rows recorded before the split was kept, is priced as 1-hour.
function priced(p: Price, u: Usage): number {
  const writes = u.cache_creation_input_tokens ?? 0
  const fiveMinute = u.cache_creation?.ephemeral_5m_input_tokens ?? 0
  return (p.in * ((u.input_tokens ?? 0) + 1.25 * fiveMinute + 2 * (writes - fiveMinute))
    + p.cache_read * (u.cache_read_input_tokens ?? 0) + p.out * (u.output_tokens ?? 0)) / 1e6
}

/** Dollars for one call; null when billed tokens have no price. */
export function costOf(model: string | null | undefined, u: Usage | undefined): number | null {
  if (!tokensOf(u)) return 0
  const p = priceOf(model)
  return p ? priced(p, u!) : null
}

/** Dollars for a row's agent and judge calls, an unpriced one at the highest known price. */
export function guardCost(b: Billed): number {
  const one = (model: string | null | undefined, u: Usage | undefined) => costOf(model, u) ?? priced(HIGHEST, u!)
  return one(b.model, b.usage) + one(b.judge_model, b.judge_usage) + (b.cut_usd ?? 0)
}

/** What a run cut before its result event is charged beyond its printed usage. Claude Code prints a message's usage as
 *  it begins, so the output it then wrote, and a message it never printed, are not in it: the run is charged at least
 *  the reserve the guard kept for it, the most a run is taken to cost. */
export function cutUsd(r: { model?: string | null; usage?: Usage; cut?: boolean }): number {
  return r.cut ? Math.max(0, RUN_RESERVE_USD - guardCost({ model: r.model, usage: r.usage })) : 0
}

/** What a turn, or the error of one that failed, says it was billed; `cut` as a run's (lib/parse.ts). */
interface Spent { model?: string | null; usage?: Usage; cut?: boolean }

/** What a failed run is charged by its error: what it says it spent, and what the turn `ended` before it did. Claude had
 *  started, so an error that says nothing of its spend (a stream that cannot be read, a sweep or a removal that failed) is
 *  a run cut short, never a free one. */
export function chargeOf(error: Spent, ended: Spent = {}): Spent {
  const usages = [ended.usage, error.usage].filter((u) => u !== undefined)
  const model = error.model ?? ended.model
  return {
    ...(model !== undefined ? { model } : {}),
    ...(usages.length ? { usage: sumUsage(usages) } : {}),
    ...(ended.cut || error.cut || !error.usage ? { cut: true } : {}),
  }
}

/** A row charged at least the reserve: what was billed beyond what it says (an attempt still going at its case's ceiling, a
 *  judge call that gave nothing to read) is not known. */
export function toReserve<B extends Billed>(b: B): B {
  const short = RUN_RESERVE_USD - guardCost(b)
  return short > 0 ? { ...b, cut_usd: (b.cut_usd ?? 0) + short } : b
}

/** Keeps a pass under its cap: a case or probe starts only while a reserve for it and for each one in flight fits. */
export class SpendGuard {
  readonly #cap: number
  #spent: number
  constructor(capUsd: number, spentUsd: number) { this.#cap = capUsd; this.#spent = spentUsd }
  get spentUsd(): number { return this.#spent }
  mayStart(inFlight: number): boolean { return this.#spent + (inFlight + 1) * RUN_RESERVE_USD <= this.#cap }
  /** Adds what `b` cost less the `counted` dollars of it already added (a case's failed attempts, added as they happen,
   *  so a retry is weighed against them), and returns what it added. */
  add(b: Billed, counted = 0): number {
    const usd = guardCost(b) - counted
    this.#spent += usd
    return usd
  }
}
