import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DisposableOneShotPool,
  poolTargetForActiveSessions,
  type DisposableWorker,
  type OneShotEngine,
} from './disposableOneShotPool.js'

type Result = { workerId: number; engine: OneShotEngine }

class FakeWorker implements DisposableWorker<string, Result> {
  readonly createdAt = Date.now()
  private alive = true
  private used = false
  private readonly listeners = new Set<() => void>()

  constructor(readonly engine: OneShotEngine, readonly id: number) {}

  isAlive(): boolean { return this.alive }
  onExit(listener: () => void): void { this.listeners.add(listener) }
  async run(_options: string): Promise<Result> {
    if (this.used) throw new Error('worker reused')
    this.used = true
    return { workerId: this.id, engine: this.engine }
  }
  dispose(): void { this.alive = false }
  crash(): void {
    this.alive = false
    for (const listener of this.listeners) listener()
  }
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => vi.useRealTimers())

describe('DisposableOneShotPool', () => {
  it('sizes each active engine independently at ceil(active / 3), minimum one', () => {
    expect([0, 1, 2, 3, 4, 6, 7].map(poolTargetForActiveSessions)).toEqual([0, 1, 1, 1, 2, 2, 3])
  })

  it('backs off instead of forking a process every second forever', async () => {
    // MEASURED before this existed: an engine whose CLI could not be spawned
    // produced 69,341 log lines in ten hours — one fork per second, with
    // nothing in the loop able to notice it was losing.
    vi.useFakeTimers()
    let attempts = 0
    const lines: string[] = []
    const pool = new DisposableOneShotPool<string, Result>(async () => {
      attempts++
      throw new Error('spawn opencode ENOENT')
    }, 300_000, (line) => lines.push(line))

    pool.setActiveCounts({ claude: 0, codex: 0, cursor: 0, opencode: 1, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    expect(attempts).toBe(1)

    // A flat one-second retry would be 60 forks here. Doubling is 6.
    // Long enough to reach the ceiling: 1+2+4+8+16+32+60 = 123s of backoff.
    // A flat one-second retry would have forked 200 times by here.
    for (let i = 0; i < 200; i++) {
      await vi.advanceTimersByTimeAsync(1_000)
      await settle()
    }
    expect(attempts).toBeLessThan(12)

    // ...and it stops narrating once the delay stops changing.
    const failureLines = lines.filter((line) => line.includes('warm spawn failed'))
    expect(failureLines.length).toBeLessThanOrEqual(8)
    expect(failureLines.at(-1)).toContain('staying quiet')

    pool.shutdown()
  })

  it('a worker that finally comes up clears the backoff', async () => {
    vi.useFakeTimers()
    let attempts = 0
    const pool = new DisposableOneShotPool<string, Result>(async (engine) => {
      attempts++
      if (attempts < 3) throw new Error('spawn opencode ENOENT')
      return new FakeWorker(engine, attempts)
    }, 300_000, () => {})

    pool.setActiveCounts({ claude: 0, codex: 0, cursor: 0, opencode: 1, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(2_000)
      await settle()
    }
    expect(pool.snapshot().opencode).toMatchObject({ ready: 1 })
    pool.shutdown()
  })

  it('consumes a ready worker once and immediately replenishes that engine', async () => {
    let id = 0
    const created: FakeWorker[] = []
    const pool = new DisposableOneShotPool<string, Result>(async (engine) => {
      const worker = new FakeWorker(engine, ++id)
      created.push(worker)
      return worker
    }, 300_000, () => {})

    pool.setActiveCounts({ claude: 4, codex: 1, cursor: 2, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    expect(pool.snapshot()).toMatchObject({
      claude: { target: 2, ready: 2 },
      codex: { target: 1, ready: 1 },
      cursor: { target: 1, ready: 1 },
    })

    const first = await pool.run('claude', 'recap A')
    await settle()
    const second = await pool.run('claude', 'recap B')
    await settle()

    expect(first.engine).toBe('claude')
    expect(second.engine).toBe('claude')
    expect(second.workerId).not.toBe(first.workerId)
    expect(created.filter((worker) => worker.engine === 'codex')).toHaveLength(1)
    expect(created.filter((worker) => worker.engine === 'cursor')).toHaveLength(1)
    expect(pool.snapshot().claude).toMatchObject({ target: 2, ready: 2 })
    pool.shutdown()
  })

  it('cold-spawns immediately instead of waiting for a pooled worker that is still starting', async () => {
    const deferred: { resolve?: (worker: FakeWorker) => void } = {}
    let calls = 0
    const pool = new DisposableOneShotPool<string, Result>((engine) => {
      calls++
      if (calls === 1) return new Promise((resolve) => { deferred.resolve = resolve })
      return Promise.resolve(new FakeWorker(engine, calls))
    }, 300_000, () => {})

    pool.setActiveCounts({ claude: 1, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    expect(pool.snapshot().claude.starting).toBe(1)

    await expect(pool.run('claude', 'cold')).resolves.toEqual({ workerId: 2, engine: 'claude' })
    expect(calls).toBe(2)
    deferred.resolve?.(new FakeWorker('claude', 1))
    await settle()
    expect(pool.snapshot().claude).toMatchObject({ target: 1, starting: 0, ready: 1 })
    pool.shutdown()
  })

  it('keeps workers for five minutes after device disconnect and cancels grace on reconnect', async () => {
    vi.useFakeTimers()
    let id = 0
    const pool = new DisposableOneShotPool<string, Result>(
      async (engine) => new FakeWorker(engine, ++id),
      5 * 60_000,
      () => {},
    )
    pool.setActiveCounts({ claude: 1, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()

    pool.setDeviceConnected(false)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(pool.snapshot()).toMatchObject({ enabled: true, connected: false, claude: { ready: 1 } })

    pool.setDeviceConnected(true)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(pool.snapshot()).toMatchObject({ enabled: true, connected: true, claude: { ready: 1 } })

    pool.setDeviceConnected(false)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(pool.snapshot()).toMatchObject({ enabled: false, connected: false, claude: { target: 0, ready: 0 } })
    pool.shutdown()
  })

  it('replenishes an idle worker crash with backoff', async () => {
    vi.useFakeTimers()
    const created: FakeWorker[] = []
    const pool = new DisposableOneShotPool<string, Result>(async (engine) => {
      const worker = new FakeWorker(engine, created.length + 1)
      created.push(worker)
      return worker
    }, 300_000, () => {})
    pool.setActiveCounts({ claude: 1, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    expect(created).toHaveLength(1)

    created[0].crash()
    expect(pool.snapshot().claude.ready).toBe(0)
    await vi.advanceTimersByTimeAsync(999)
    expect(created).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(created).toHaveLength(2)
    expect(pool.snapshot().claude.ready).toBe(1)
    pool.shutdown()
  })

  it('never hands out a warm worker that has aged past its idle ceiling', async () => {
    vi.useFakeTimers()
    let id = 0
    const created: FakeWorker[] = []
    const pool = new DisposableOneShotPool<string, Result>(
      async (engine) => {
        const worker = new FakeWorker(engine, ++id)
        created.push(worker)
        return worker
      },
      300_000,
      () => {},
      60_000, // idle ceiling
    )

    pool.setActiveCounts({ claude: 1, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    expect(pool.snapshot()).toMatchObject({ claude: { ready: 1 } })
    const stale = created[0]

    // Past the ceiling: the parked process is a leak and its model session is cold.
    await vi.advanceTimersByTimeAsync(61_000)
    const result = await pool.run('claude', 'prompt')

    expect(stale.isAlive()).toBe(false)
    expect(result.workerId).not.toBe(stale.id)
    pool.shutdown()
  })

  it('retires an idle warm worker on its own, with no recap to trigger it', async () => {
    // The leak in the field: nobody asked for a recap for over an hour, so nothing ever looked at
    // the pool, and a warm worker sat on its stdin the whole time.
    vi.useFakeTimers()
    let id = 0
    const created: FakeWorker[] = []
    const pool = new DisposableOneShotPool<string, Result>(
      async (engine) => {
        const worker = new FakeWorker(engine, ++id)
        created.push(worker)
        return worker
      },
      300_000,
      () => {},
      60_000,
    )

    pool.setActiveCounts({ claude: 1, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    pool.setDeviceConnected(true)
    await settle()
    const first = created[0]

    await vi.advanceTimersByTimeAsync(90_000)

    expect(first.isAlive()).toBe(false)
    // Replaced, not merely dropped: the pool still owes its target a warm worker.
    expect(pool.snapshot()).toMatchObject({ claude: { ready: 1 } })
    expect(created.length).toBeGreaterThan(1)
    pool.shutdown()
  })

  describe('a warm one that exits at once', () => {
    const SECOND = 1_000, MINUTE = 60 * SECOND
    const claude = (active: number) => ({ claude: active, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, kilo: 0 })
    const READY = '[one-shot-pool] claude warm ready=1/1'
    const failed = (n: number, then = `retry in ${SECOND * 2 ** (n - 1)}ms`) =>
      `[one-shot-pool] claude warm spawn failed (${n}): exited at once · ${then}`
    const failedTo = (last: number) => Array.from({ length: last }, (_, i) => failed(i + 1))

    /** Its run ends as the case says: with an answer, or with its exit. */
    class Asked extends FakeWorker {
      answer: () => void = () => {}
      override run(): Promise<Result> {
        return new Promise((resolve, reject) => {
          this.answer = () => resolve({ workerId: this.id, engine: this.engine })
          this.onExit(() => reject(new Error('exited')))
        })
      }
    }

    /** A pool for [active] sessions, whose nth worker exits [lives](n) ms after its start. [starts] has when each started. */
    async function pooled(lives: (n: number) => number, { active = 1, maxIdleMs = 10 * MINUTE } = {}) {
      vi.useFakeTimers()
      const began = Date.now()
      const workers: Asked[] = [], starts: number[] = [], lines: string[] = []
      const pool = new DisposableOneShotPool<string, Result>(async (engine) => {
        const worker = new Asked(engine, workers.length + 1)
        starts.push(Date.now() - began)
        const ms = lives(workers.push(worker))
        if (ms !== Infinity) setTimeout(() => worker.crash(), ms)
        return worker
      }, 300_000, (line) => lines.push(line), maxIdleMs)
      pool.setActiveCounts(claude(active))
      pool.setDeviceConnected(true)
      await settle()
      return {
        pool, workers, starts, lines,
        failures: () => lines.filter((line) => line.includes('warm spawn failed')),
        readied: () => lines.filter((line) => line === READY).length,
        /** Until [ms] after the pool began. */
        until: (ms: number) => vi.advanceTimersByTimeAsync(ms - (Date.now() - began)),
        /** A word asked now, and what it has come to so far. */
        word: async () => {
          const come: { by?: number; failed?: boolean } = {}
          pool.run('claude', 'word').then(({ workerId }) => { come.by = workerId }, () => { come.failed = true })
          await settle()
          return come
        },
      }
    }
    type Rig = Awaited<ReturnType<typeof pooled>>

    it('is started as one whose spawn fails: 15 times in ten minutes, and the log goes quiet', async () => {
      const { pool, starts, lines, until } = await pooled(() => 500)
      await until(MINUTE)
      expect(starts).toEqual([0, 1_500, 4_000, 8_500, 17_000, 33_500])
      await until(10 * MINUTE)
      expect(starts).toHaveLength(15)
      expect(starts.slice(6)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => 66_000 + n * 60_500))
      expect(lines).toEqual([
        '[one-shot-pool] claude target 0→1 · active=1',
        READY,
        ...failedTo(6),
        failed(7, 'backing off to 60s and staying quiet'),
      ])
      pool.shutdown()
    })

    it('one gone before it is ready counts too', async () => {
      vi.useFakeTimers()
      const lines: string[] = []
      let starts = 0
      const pool = new DisposableOneShotPool<string, Result>(async (engine) => {
        const worker = new FakeWorker(engine, ++starts)
        worker.crash()
        return worker
      }, 300_000, (line) => lines.push(line))
      pool.setActiveCounts(claude(1))
      pool.setDeviceConnected(true)
      await vi.advanceTimersByTimeAsync(MINUTE)
      expect(starts).toBe(6)
      expect(lines.slice(1)).toEqual(failedTo(6))
      pool.shutdown()
    })

    it('one that lives 10 s ends the streak: it is said to be ready then, and its exit is retried after 1 s', async () => {
      const { pool, workers, starts, failures, readied, until } = await pooled((n) => (n <= 3 ? 500 : Infinity))
      await until(18_499)
      expect(starts).toEqual([0, 1_500, 4_000, 8_500])
      expect(readied()).toBe(1)
      await until(18_500)
      expect(readied()).toBe(2)
      workers[3]!.crash()
      await until(19_499)
      expect(starts).toHaveLength(4)
      await until(19_500)
      expect(starts).toHaveLength(5)
      expect(readied()).toBe(3)
      expect(failures()).toEqual(failedTo(3))
      // The next streak begins at 1.
      workers[4]!.crash()
      expect(failures()).toEqual([...failedTo(3), failed(1)])
      pool.shutdown()
    })

    it('10 s is what it has to live', async () => {
      const { pool, starts, failures, until } = await pooled((n) => (n === 1 ? 9_999 : 10_000))
      await until(9_999)
      expect(failures()).toEqual(failedTo(1))
      await until(33 * SECOND)
      expect(starts).toEqual([0, 10_999, 21_999, 32_999])
      expect(failures()).toEqual(failedTo(1))
      pool.shutdown()
    })

    it('one that exited has not lived, though its exit is not heard yet', async () => {
      const { pool, workers, readied, until } = await pooled((n) => (n === 1 ? 500 : Infinity))
      await until(1_500)
      // As a process whose output another one holds open.
      workers[1]!.dispose()
      await until(12 * SECOND)
      expect(readied()).toBe(1)
      pool.shutdown()
    })

    it('one that lived, beside those that do not, is retried after 1 s', async () => {
      const { pool, workers, starts, until } = await pooled((n) => (n === 1 || n > 4 ? Infinity : 500), { active: 4 })
      await until(10 * SECOND)
      expect(starts).toEqual([0, 0, 1_500, 4_000, 8_500])
      workers[0]!.crash()
      await until(11 * SECOND)
      expect(starts).toEqual([0, 0, 1_500, 4_000, 8_500, 11_000])
      pool.shutdown()
    })

    it.each<[string, number, (rig: Rig) => unknown]>([
      ['dropped for its age', MINUTE, ({ until }) => until(MINUTE)],
      ['dropped young, by a recycle', 10 * MINUTE, ({ pool }) => pool.recycleReady()],
    ])('one %s is replaced at once, and its end counts for nothing', async (_, maxIdleMs, drop) => {
      const rig = await pooled(() => Infinity, { maxIdleMs })
      await drop(rig)
      await settle()
      rig.workers[0]!.crash()
      expect(rig.starts).toHaveLength(2)
      expect(rig.readied()).toBe(2)
      expect(rig.failures()).toEqual([])
      rig.pool.shutdown()
    })

    it('handed out and gone at once: a word\'s refill is the next of the streak', async () => {
      const { pool, starts, word, failures, until } = await pooled(() => 500)
      await until(100)
      const first = await word()
      await until(4_200)
      expect(first).toEqual({ failed: true })
      const second = await word()
      await until(17 * SECOND)
      expect(second).toEqual({ failed: true })
      expect(starts).toEqual([0, 100, 1_600, 4_100, 4_200, 8_700])
      expect(failures()).toEqual(failedTo(4))
      pool.shutdown()
    })

    it('handed out and answered ends the streak', async () => {
      const { pool, workers, starts, word, failures, until } = await pooled(() => 500)
      await until(4_100)
      const asked = await word()
      workers[2]!.answer()
      await until(4_600)
      expect(asked).toEqual({ by: 3 })
      expect(failures()).toEqual([...failedTo(2), failed(1)])
      await until(5_600)
      expect(starts).toEqual([0, 1_500, 4_000, 4_100, 5_600])
      pool.shutdown()
    })

    it.each([true, false])('a cold one says nothing of the warm ones, answered: %s', async (answered) => {
      const { pool, workers, starts, word, failures, until } = await pooled(() => 500)
      await until(5 * SECOND)
      const asked = await word()
      if (answered) workers[3]!.answer()
      await until(9 * SECOND)
      expect(asked).toEqual(answered ? { by: 4 } : { failed: true })
      expect(starts).toEqual([0, 1_500, 4_000, 5_000, 8_500])
      expect(failures()).toEqual(failedTo(4))
      pool.shutdown()
    })

    it('an engine with no session any more ends the streak', async () => {
      const { pool, starts, failures, until } = await pooled(() => 500)
      await until(MINUTE)
      pool.setActiveCounts(claude(0))
      await until(2 * MINUTE)
      expect(starts).toHaveLength(6)
      pool.setActiveCounts(claude(1))
      await until(2 * MINUTE + 1_500)
      expect(starts.slice(6)).toEqual([120_000, 121_500])
      expect(failures()).toEqual([...failedTo(6), failed(1)])
      pool.shutdown()
    })

    it('a start that fails once the engine has no session is in no streak of the next one', async () => {
      const lines: string[] = []
      let refuse = (_: Error): void => {}, starts = 0
      const pool = new DisposableOneShotPool<string, Result>((engine) => ++starts === 1
        ? new Promise((_, reject) => { refuse = reject })
        : Promise.resolve(new FakeWorker(engine, starts)), 300_000, (line) => lines.push(line))
      pool.setDeviceConnected(true)
      pool.setActiveCounts(claude(1))
      pool.setActiveCounts(claude(0))
      refuse(new Error('spawn claude ENOENT'))
      await settle()
      pool.setActiveCounts(claude(1))
      await settle()
      expect(lines.filter((line) => line === READY)).toHaveLength(1)
      pool.shutdown()
    })

    it.each<[string, (rig: Rig) => void, number[]]>([
      ['a recycle', ({ pool }) => pool.recycleReady(), [0, 0, 1_000]],
      ['no session', ({ pool }) => pool.setActiveCounts(claude(0)), [0, 0]],
    ])('one dropped while it starts counts for nothing: %s', async (_, drop, starts) => {
      const rig = await pooled(() => Infinity)
      // Its refill starts in this turn.
      const asked = rig.word()
      drop(rig)
      await asked
      await settle()
      expect(rig.readied()).toBe(1)
      await rig.until(SECOND)
      expect(rig.starts).toEqual(starts)
      expect(rig.failures()).toEqual([])
      rig.pool.shutdown()
    })

    it.each<[string, number, (rig: Rig) => unknown]>([
      // Beside the sweep's: the retry's, or the replacement's own.
      ['its exit', 2, ({ workers }) => workers[1]!.crash()],
      ['a word', 2, ({ word }) => word()],
      ['a recycle', 2, ({ pool }) => pool.recycleReady()],
      ['no session', 1, ({ pool }) => pool.setActiveCounts(claude(0))],
      ['shutdown', 0, ({ pool }) => pool.shutdown()],
    ])('in a streak the ready one\'s timer keeps no process, and goes with it: %s', async (_, left, go) => {
      const rig = await pooled((n) => (n === 1 ? 500 : Infinity))
      const set = vi.spyOn(globalThis, 'setTimeout')
      await rig.until(1_500)
      const its = set.mock.results.at(-1)!.value as NodeJS.Timeout
      set.mockRestore()
      expect(its.hasRef()).toBe(false)
      // With the sweep's.
      expect(vi.getTimerCount()).toBe(2)
      await go(rig)
      await settle()
      expect(vi.getTimerCount()).toBe(left)
      rig.pool.shutdown()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('shut down between two starts, it leaves no timer', async () => {
      const { pool, failures, until } = await pooled(() => 500)
      await until(MINUTE)
      expect(failures()).toEqual(failedTo(6))
      pool.shutdown()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
