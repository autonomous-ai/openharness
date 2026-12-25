/**
 * Turns at the computer's one clipboard. A picture goes into an agent's prompt by it, and from the clipboard's write until
 * the agent has taken the picture nobody else of ours may write there, or one agent gets another's (#6162). So all of them
 * stand in one line in memory, first come first served.
 */

/** The longest one holds the clipboard: one that hangs keeps nobody waiting for good. */
export const TURN_MAX_MS = 15_000

let held = false
/** Who waits, in the order they came. Each takes itself out as its turn begins or its wait ends. */
const waiting = new Set<() => void>()

function letNextGo(): void {
  held = false
  for (const begin of waiting) {
    if (held) return
    begin()
  }
}

/** A timer that keeps no process alive. */
const after = (ms: number, then: () => void): NodeJS.Timeout => setTimeout(then, ms).unref()

/**
 * [work] once it is its turn: within this call where nobody holds the clipboard. Null, and never started, where [until]
 * (performance.now(), already past counts too) or [signal] ended the wait; a turn begun goes on. A throw is the caller's.
 * The turn is released as [work] ends, throws or has run TURN_MAX_MS, whichever is first. `mine()`: not released yet.
 * `hold(ms)`: released that much later, however it ends, its caller answered at once all the same.
 */
export function clipboardTurn<T>(
  work: (turn: { mine(): boolean; hold(ms: number): void }) => Promise<T>,
  { until, signal }: { until: number; signal?: AbortSignal },
): Promise<T | null> {
  return new Promise((resolve) => {
    const over = () => signal?.aborted || performance.now() >= until
    let wait: NodeJS.Timeout | undefined
    const leaveLine = () => {
      waiting.delete(begin)
      clearTimeout(wait)
      signal?.removeEventListener('abort', giveUp)
    }
    const giveUp = () => { leaveLine(); resolve(null) }
    const begin = () => {
      if (over()) { giveUp(); return } // asked here too: its turn may come before a timer that is due
      leaveLine()
      held = true
      let mine = true, holdMs = 0
      // Once, though a turn that hung ends a second time later: by then it is somebody else's.
      const release = () => { if (mine) { mine = false; letNextGo() } }
      const end = () => { clearTimeout(longest); if (holdMs > 0) after(holdMs, release); else release() }
      const longest = after(TURN_MAX_MS, end)
      const turn = { mine: () => mine, hold: (ms: number) => { holdMs = ms } }
      const run = async () => { try { return await work(turn) } finally { end() } }
      resolve(run())
    }
    if (!held || over()) { begin(); return }
    waiting.add(begin)
    wait = after(until - performance.now(), giveUp)
    signal?.addEventListener('abort', giveUp)
  })
}
