// Tier A's clock (clock.ts): virtual time moves only while the world is quiet, to the next timer, never by a fixed step,
// and a world whose timers never let it reach its end stops with a name rather than spinning for good.
import { pbkdf2 } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countFsCalls, EVAL_EPOCH, installClock, MAX_ADVANCES, quiet, settle } from './clock.js'

// As dialAppEval.spec.ts mocks it: each read is counted from its call.
vi.mock('node:fs/promises', async (real) => (await import('./clock.js')).countFsCalls(await real<object>()))

const nothingInFlight = (): number => 0
/** Virtual ms since the clock was installed. */
const now = (): number => Date.now() - EVAL_EPOCH

afterEach(() => { vi.useRealTimers() })

describe("tier A's clock", () => {
  it('settle advances to the next timer only once the world is quiet', async () => {
    installClock()
    // Work queued ahead of the read on the thread pool holds it for many real turns, as a loaded host does.
    const backlog = Array.from({ length: 64 }, () => promisify(pbkdf2)('eval', 'salt', 20_000, 32, 'sha256'))
    const fired: number[] = []
    // The timer is set only once a real read lands: advancing first would run the end of the settle before it.
    void readFile(fileURLToPath(import.meta.url)).then(() => {
      setTimeout(() => fired.push(now()), 500)
    })
    await settle(1_000, undefined, nothingInFlight)
    expect(fired).toEqual([500])
    expect(now()).toBe(1_000)
    await Promise.all(backlog)
  })

  it('quiet waits for a file that is closing, the last step of every read', async () => {
    // A handle no counted `open` gave, so only the close's own request says it is under way.
    const { open } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const handle = await open(fileURLToPath(import.meta.url))
    // Work queued ahead of the close on the thread pool holds it for many real turns, as a loaded host does.
    const backlog = Array.from({ length: 64 }, () => promisify(pbkdf2)('eval', 'salt', 20_000, 32, 'sha256'))
    let closed = false
    void handle.close().then(() => { closed = true })
    await quiet(nothingInFlight)
    expect(closed).toBe(true)
    await Promise.all(backlog)
  })

  it('a world never quiet stops with what it was waiting on', async () => {
    let land: () => void = () => {}
    const fs = countFsCalls({ read: () => new Promise<void>((resolve) => { land = resolve }) })
    void fs.read()
    try {
      // A small limit: the product's is 10 s of real time.
      await expect(quiet(() => 3, 20)).rejects.toThrow(/^the world was not quiet in 20 ms: 3 store reads, 1 node:fs\/promises calls\b/)
    } finally {
      land()
    }
  })

  // Two reads in flight at one virtual instant: which lands first in real time must not decide what the world does next.
  // The first read's continuation takes several turns of microtasks, as a reader's nested awaits do: the second's waits
  // for all of them.
  const inCallOrder = async (first: () => Promise<string>, second: () => Promise<string>): Promise<string[]> => {
    const seen: string[] = []
    const after = async (read: Promise<string>): Promise<void> => {
      const name = await read
      seen.push(`${name} landed`)
      for (let hop = 0; hop < 3; hop++) await Promise.resolve()
      seen.push(`${name} done`)
    }
    await Promise.all([after(first()), after(second())])
    return seen
  }

  it('two reads at one instant are released in the order they were called, the first slowed 5 ms of real time', async () => {
    const fs = countFsCalls({ first: () => sleep(5).then(() => 'first'), second: async () => 'second' })
    expect(await inCallOrder(fs.first, fs.second)).toEqual(['first landed', 'first done', 'second landed', 'second done'])
  })

  it("a file handle's read is released in call order too", async () => {
    const fs = countFsCalls({
      open: async () => ({ read: () => sleep(5).then(() => 'first'), close: async () => {} }),
      second: async () => 'second',
    })
    const handle = await fs.open()
    expect(await inCallOrder(() => handle.read(), fs.second)).toEqual(['first landed', 'first done', 'second landed', 'second done'])
  })

  // A read that fails, as the lstat of a store not made yet does, waits its turn as one that lands does.
  it('a read that fails is released in call order too', async () => {
    const fs = countFsCalls({ first: () => sleep(5).then(() => 'first'), second: async () => { throw new Error('second') } })
    const failed = (): Promise<string> => fs.second().catch((error: Error) => error.message)
    expect(await inCallOrder(fs.first, failed)).toEqual(['first landed', 'first done', 'second landed', 'second done'])
  })

  it('settle stops at its limit, and as soon as until holds', async () => {
    installClock()
    let ticks = 0
    setInterval(() => { ticks++ }, 100)
    await settle(1_000, undefined, nothingInFlight)
    expect([now(), ticks]).toEqual([1_000, 10])
    await settle(60_000, () => ticks === 13, nothingInFlight)
    expect([now(), ticks]).toEqual([1_300, 13])
  })

  it('a world that sets a timer from every timer stops with "runaway timers"', async () => {
    installClock()
    // Each wait's next timer is set once the last one's promise lands, after its tick: due at once, it never lets time
    // move on. A timer set inside a tick is due a millisecond later, which time does reach.
    const forever = async (): Promise<void> => {
      for (;;) await new Promise((resolve) => setTimeout(resolve, 0))
    }
    void forever()
    // A small limit: each advance waits real turns, so the product's would take as long as the host is loaded.
    await expect(settle(1_000, undefined, nothingInFlight, 100)).rejects.toThrow(/^runaway timers: 100 timers ran/)
  })

  it('the runaway limit is 100,000 timers a settle', () => {
    expect(MAX_ADVANCES).toBe(100_000)
  })
})
