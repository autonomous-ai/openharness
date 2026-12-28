import { dropWriteKey, keepWriteKey, takeWriteKey } from './bus.js'

/** One write per fact and time: a computer's last-seen stamp, a dial's, a person's mark of the day. Each has several
 *  connections, on either process, that would write the same. The first to take the fact's key in Redis writes; the rest do
 *  not, until the key expires. A writer that fails leaves the key, so its next try waits too.
 *
 *  This process remembers the keys it took. That alone decides when Redis is away or slow: one write per fact and process. */
const taken = new Map<string, number>()
/** Of the facts taken here, how many are remembered. Past it the oldest are forgotten, and Redis alone knows them. */
const REMEMBERED = 10_000
/** How long Redis is given to answer. A Redis that hangs must hold no stamp's place. */
const ASK_MS = 250

function remember(fact: string, seconds: number): void {
  taken.delete(fact) // to the end of the order: the oldest is forgotten first
  taken.set(fact, Date.now() + seconds * 1000)
  if (taken.size > REMEMBERED) taken.delete(taken.keys().next().value!)
}

/** Whether the caller is the one to write `fact` for these `seconds`. Never throws. */
export async function firstToWrite(fact: string, seconds: number): Promise<boolean> {
  if ((taken.get(fact) ?? 0) > Date.now()) return false
  remember(fact, seconds) // before Redis is asked: two connections here ask at the same moment
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), ASK_MS) })
  const first = await Promise.race([Promise.resolve().then(() => takeWriteKey(fact, seconds)).catch(() => true), late])
  clearTimeout(timer)
  if (!first) taken.delete(fact) // another process has it, and it may expire sooner than a key taken now would
  return first
}

/** After a write: nobody writes `fact` for these `seconds` from now, in place of its key's first time. */
export async function written(fact: string, seconds: number): Promise<void> {
  remember(fact, seconds)
  await keepWriteKey(fact, seconds)
}

/** Lets go of facts that were deleted, so they can be written again at once. */
export async function forgotten(facts: string[]): Promise<void> {
  for (const fact of facts) taken.delete(fact)
  await dropWriteKey(facts)
}

export function forgetWritesForTests(): void { taken.clear() }
