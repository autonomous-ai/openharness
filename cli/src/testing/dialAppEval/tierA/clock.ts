/**
 * Tier A's virtual time (docs/plans/2026-11-21-dial-app-eval-plan.md, "Decisions"): the timers, `Date` and `performance`
 * are fake, so the designed delays (the 1 s front settle, the 1 s list gap, the 1.5 s answer grace) count and the
 * machine's speed does not. Time moves only while the world is quiet, and then to the next timer, never by a fixed
 * step: a run's virtual times are the same on every host. `setImmediate`, `nextTick` and microtasks stay real, so the
 * real reads of the fixtures land.
 */
import { vi } from 'vitest'

export const EVAL_EPOCH = Date.UTC(2026, 10, 21, 9)
/** Per settle: the cable's 1 s tick and the carousel's refresh always leave a next timer, so a world that sets a timer
 *  from every timer would otherwise never reach the settle's end. */
export const MAX_ADVANCES = 100_000
/** A world still busy after this long of real time is stuck, not slow: a read of a temp file takes milliseconds. */
const QUIET_WITHIN_MS = 10_000
/** A real read under way that the count of calls below does not see, a file handle no counted `open` gave, a `for await`
 *  over a folder `opendir` gave and the callback API: the libuv requests each holds while it runs. A handle's close is
 *  named `CloseReq` there. */
const PENDING_IO: ReadonlySet<string> = new Set(['FSReqCallback', 'FSReqPromise', 'CloseReq'])

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** The calls into node:fs/promises in flight, in a spec that mocks that module with countFsCalls. */
let fsCalls = 0
/** The release of the last call counted: the next one's waits for it. */
let lastRelease: Promise<unknown> = Promise.resolve()

/**
 * `result`, released once every call counted before it is released, and a real turn after that. Reads in flight at one
 * virtual instant land in whatever order the host finishes them; IH4's scan of a Claude session's record and the Claude
 * app's store reads did (#4921), and the one that landed first chose what the dial was shown. Released in the order
 * they were called, each one's continuation running to its next real wait before the next is released, the world sees
 * them in one order on every host.
 */
function inCallOrder<V>(result: Promise<V>): Promise<V> {
  const earlier = lastRelease
  const release = async (): Promise<void> => {
    await earlier
    await turn()
  }
  const held = result.then(async (value) => {
    await release()
    return value
  }, async (error: unknown) => {
    await release()
    throw error
  })
  lastRelease = held.catch(() => {})
  return held
}

/** `member`'s calls that return a promise, counted from the call to the release, and those of what `open` and `opendir` give. */
function counted(member: (...args: unknown[]) => unknown, self?: object): (...args: unknown[]) => unknown {
  return (...args: unknown[]): unknown => {
    const result: unknown = member.apply(self, args)
    if (!(result instanceof Promise)) return result
    fsCalls++
    const landed = (): void => { fsCalls-- }
    const held = inCallOrder(result).then((value: unknown) => isFileHandle(value) ? countedHandle(value) : value)
    held.then(landed, landed)
    return held
  }
}

/** What `open` and `opendir` give: their read and close are reads of the file system as the module's own calls are. */
const isFileHandle = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && typeof (value as { close?: unknown }).close === 'function'

function countedHandle(handle: object): object {
  return new Proxy(handle, {
    get: (target, key) => {
      const member: unknown = Reflect.get(target, key, target)
      return typeof member === 'function' ? counted(member as (...args: unknown[]) => unknown, target) : member
    },
  })
}

/**
 * `node:fs/promises` with each call that returns a promise counted while it is in flight, for a spec's mock of that
 * module: on Node 26 a readFile holds no request the resource list shows (2026-11-21), so a read is counted from its
 * call to its release, which is in the order the calls were made (inCallOrder).
 */
export function countFsCalls<T extends object>(fs: T): T {
  return Object.fromEntries(Object.entries(fs).map(([name, member]: [string, unknown]) => {
    if (name === 'default' && typeof member === 'object' && member !== null) return [name, countFsCalls(member)]
    if (typeof member !== 'function') return [name, member]
    return [name, counted(member as (...args: unknown[]) => unknown)]
  })) as T
}

export function installClock(): void {
  vi.useFakeTimers({ now: EVAL_EPOCH, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
}

/** What the world is waiting on: the counts in flight, then each kind of real read under way; none when it is quiet. */
function pending(inFlight: () => number): string[] {
  const reads = inFlight()
  const requests = [...new Set(process.getActiveResourcesInfo().filter((resource) => PENDING_IO.has(resource)))]
  return reads === 0 && fsCalls === 0 && requests.length === 0 ? []
    : [`${reads} store reads`, `${fsCalls} node:fs/promises calls`, ...requests]
}

/**
 * Resolves once no store read and no call into node:fs/promises is in flight and no real read is under way, on two
 * real turns in a row. `withinMs` is for this file's tests: past it of real time the world is stuck, and says on what.
 */
export async function quiet(inFlight: () => number, withinMs = QUIET_WITHIN_MS): Promise<void> {
  const since = process.hrtime.bigint()
  for (let calm = 0; calm < 2;) {
    await turn()
    const waiting = pending(inFlight)
    calm = waiting.length > 0 ? 0 : calm + 1
    if (calm === 0 && process.hrtime.bigint() - since > BigInt(withinMs) * 1_000_000n) {
      throw new Error(`the world was not quiet in ${withinMs} ms: ${waiting.join(', ')} in flight`)
    }
  }
}

/**
 * Lets the world run for `ms` of virtual time, or until `until` holds once it is quiet. `maxAdvances` is for this
 * file's tests: each advance waits real turns, so reaching the product's limit takes as long as the host is loaded.
 */
export async function settle(ms: number, until: (() => boolean) | undefined, inFlight: () => number,
  maxAdvances = MAX_ADVANCES): Promise<void> {
  let ended = false
  const end = setTimeout(() => { ended = true }, ms)
  try {
    for (let advances = 0; ; advances++) {
      await quiet(inFlight)
      if (ended || until?.()) return
      if (advances === maxAdvances) throw new Error(`runaway timers: ${maxAdvances} timers ran and a settle of ${ms} ms never reached its end`)
      vi.advanceTimersToNextTimer()
    }
  } finally {
    clearTimeout(end)
  }
}
