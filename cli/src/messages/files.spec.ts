import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { MessageError } from './model.js'
import { ByteBudget, FilePacer, fileLog, type PacerClock } from './files.js'

const MiB = 1024 * 1024
const TEN_MIN = 600_000

/** Lets every promise already settled run its continuations, and theirs: no time passes. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** A clock that moves only when the test moves it: each sleep wakes once the clock reaches its time, and what it wakes
 *  runs before the clock moves on. */
function manualClock(): PacerClock & { advance(ms: number): Promise<void>; setBack(ms: number): void } {
  let at = 0
  const sleepers: Array<{ until: number; wake: () => void }> = []
  return {
    now: () => at,
    sleep: (ms) => new Promise((wake) => { sleepers.push({ until: at + ms, wake }) }),
    async advance(ms) {
      const end = at + ms
      for (;;) {
        await settle()
        const next = sleepers.filter((s) => s.until <= end).sort((a, b) => a.until - b.until)[0]
        if (!next) break
        sleepers.splice(sleepers.indexOf(next), 1)
        at = Math.max(at, next.until)
        next.wake()
      }
      at = end
      await settle()
    },
    /** The computer's clock set back, as a person or a time sync does: a sleep already asked keeps its wall-clock end. */
    setBack(ms) { at -= ms },
  }
}

describe('ByteBudget', () => {
  it('takes 100 MiB in 10 minutes, then names when the oldest file leaves the window; a refusal counts nothing', () => {
    const budget = new ByteBudget()
    for (const at of [1_000, 2_000, 3_000, 4_000, 5_000]) expect(budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, at)).toBe(true)
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 6_000)).toBe(601_000)
    expect(budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 6_000)).toBe(false)
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 600_999)).toBe(601_000)
    // At 601,000 the first take has left: had the refused one at 6,000 counted, the window would still be full.
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 601_000)).toBeNull()
    expect(budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 601_000)).toBe(true)
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 601_000)).toBe(602_000)
  })

  it('names the time enough of the oldest files have left for a larger one', () => {
    const budget = new ByteBudget()
    for (const at of [1_000, 2_000, 3_000, 4_000, 5_000]) budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, at)
    expect(budget.freeAt('lead tab', 40 * MiB, 100 * MiB, TEN_MIN, 6_000)).toBe(602_000)
  })

  it('names the earliest time when the clock was set back between takes', () => {
    const budget = new ByteBudget()
    budget.take('lead tab', 60 * MiB, 100 * MiB, TEN_MIN, 500_000)
    budget.take('lead tab', 40 * MiB, 100 * MiB, TEN_MIN, 100_000)
    // The take at 100,000 leaves first, at 700,000, and 20 MiB fits beside the 60 MiB left.
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 200_000)).toBe(700_000)
  })

  it('names a time within the window after the clock was set back an hour, not the hour too', () => {
    const budget = new ByteBudget()
    budget.take('lead tab', 100 * MiB, 100 * MiB, TEN_MIN, 4_000_000)
    // The take is from the clock's future now: it counts as just made, so the budget frees 10 minutes on, not 70.
    expect(budget.freeAt('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 400_000)).toBe(1_000_000)
  })

  it('fits a 0-byte file into a full window', () => {
    const budget = new ByteBudget()
    for (const at of [1_000, 2_000, 3_000, 4_000, 5_000]) budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, at)
    expect(budget.freeAt('lead tab', 0, 100 * MiB, TEN_MIN, 6_000)).toBeNull()
    expect(budget.take('lead tab', 0, 100 * MiB, TEN_MIN, 6_000)).toBe(true)
  })

  it('never fits a file larger than the limit', () => {
    const budget = new ByteBudget()
    expect(budget.freeAt('lead tab', 100 * MiB + 1, 100 * MiB, TEN_MIN, 0)).toBe(Infinity)
    expect(budget.take('lead tab', 100 * MiB + 1, 100 * MiB, TEN_MIN, 0)).toBe(false)
  })

  it('keeps each key to its own budget', () => {
    const budget = new ByteBudget()
    for (const at of [1_000, 2_000, 3_000, 4_000, 5_000]) budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, at)
    expect(budget.take('lead other-tab', 20 * MiB, 100 * MiB, TEN_MIN, 6_000)).toBe(true)
    expect(budget.take('api tab', 20 * MiB, 100 * MiB, TEN_MIN, 6_000)).toBe(true)
  })

  it('holds nothing for a key whose window emptied, whatever key is asked, nor for a 0-byte take', () => {
    const budget = new ByteBudget()
    budget.take('lead tab', 20 * MiB, 100 * MiB, TEN_MIN, 0)
    budget.take('web tab', 1, 100 * MiB, TEN_MIN, TEN_MIN)
    budget.take('api tab', 0, 100 * MiB, TEN_MIN, TEN_MIN)
    // Its memory is the only place this shows: a daemon up for weeks must not keep every sender it ever heard from.
    expect([...(budget as unknown as { taken: Map<string, unknown> }).taken.keys()]).toEqual(['web tab'])
  })
})

describe('FilePacer', () => {
  it('holds a fifth turn until one of four ends, and a turn ended twice frees one place', async () => {
    const pacer = new FilePacer({ inFlight: 4 }, manualClock())
    const ends = await Promise.all([1, 2, 3, 4].map(() => pacer.turn('m2')))
    const given: string[] = []
    void pacer.turn('m2').then(() => given.push('fifth'))
    void pacer.turn('m2').then(() => given.push('sixth'))
    await settle()
    expect(given).toEqual([])
    expect(pacer.load('m2')).toEqual({ held: 4, waiting: 2 })
    ends[0]()
    ends[0]()
    await settle()
    expect(given).toEqual(['fifth'])
    expect(pacer.load('m2')).toEqual({ held: 4, waiting: 1 })
  })

  it('gives turns in the order they were asked, whichever turn ends', async () => {
    const pacer = new FilePacer({ inFlight: 4 }, manualClock())
    const ends: Array<() => void> = []
    const given: number[] = []
    for (let i = 0; i < 6; i++) void pacer.turn('m2').then((end) => { given.push(i); ends[i] = end })
    await settle()
    ends[2]()
    await settle()
    ends[0]()
    await settle()
    expect(given).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('begins at most 10 turns in any 1,100 ms, the next ones as soon as the oldest leave the window', async () => {
    const clock = manualClock()
    const pacer = new FilePacer({ inFlight: 4, frames: 10, windowMs: 1_100 }, clock)
    const begun: Array<[number, number]> = []
    const all = Array.from({ length: 25 }, (_, i) => pacer.turn('tab').then((end) => { begun.push([i, clock.now()]); end() }))
    await clock.advance(5_000)
    await Promise.all(all)
    expect(begun).toEqual(Array.from({ length: 25 }, (_, i) => [i, i < 10 ? 0 : i < 20 ? 1_100 : 2_200]))
    expect(pacer.load('tab')).toEqual({ held: 0, waiting: 0 })
  })

  it('waits out one window, not the hour, when the clock is set back an hour', async () => {
    const clock = manualClock()
    const pacer = new FilePacer({ inFlight: 4, frames: 10, windowMs: 1_100 }, clock)
    for (let i = 0; i < 10; i++) (await pacer.turn('tab'))()
    clock.setBack(3_600_000)
    let given = false
    void pacer.turn('tab').then(() => { given = true })
    await clock.advance(1_099)
    expect(given).toBe(false)
    await clock.advance(1)
    expect(given).toBe(true)
  })

  it('keeps two keys to limits of their own', async () => {
    const clock = manualClock()
    const pacer = new FilePacer({ inFlight: 4, frames: 10, windowMs: 1_100 }, clock)
    for (let i = 0; i < 10; i++) (await pacer.turn('tab-a'))()
    let aGiven = false
    void pacer.turn('tab-a').then(() => { aGiven = true })
    // tab-a spent its 10 frames, yet tab-b begins four at once; and tab-b's four held do not hold tab-a back.
    await Promise.all([1, 2, 3, 4].map(() => pacer.turn('tab-b')))
    expect(pacer.load('tab-b')).toEqual({ held: 4, waiting: 0 })
    expect(aGiven).toBe(false)
    await clock.advance(1_100)
    expect(aGiven).toBe(true)
  })

  it('refuses a waiter whose signal aborts with CANCELLED, and the next waiter takes its place', async () => {
    const pacer = new FilePacer({ inFlight: 1 }, manualClock())
    const first = await pacer.turn('m2')
    const controller = new AbortController()
    const second = pacer.turn('m2', controller.signal)
    let thirdGiven = false
    void pacer.turn('m2').then(() => { thirdGiven = true })
    controller.abort()
    await expect(second).rejects.toBeInstanceOf(MessageError)
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' })
    first()
    await settle()
    expect(thirdGiven).toBe(true)
    expect(pacer.load('m2')).toEqual({ held: 1, waiting: 0 })
  })

  it('refuses a turn whose signal aborted before it asked, and keeps no place for it', async () => {
    const pacer = new FilePacer({ inFlight: 4 }, manualClock())
    await expect(pacer.turn('m2', AbortSignal.abort())).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(pacer.load('m2')).toEqual({ held: 0, waiting: 0 })
  })

  it('holds nothing for a machine whose turns ended, nor for a tab once its cancelled waiter has slept out the window', async () => {
    const clock = manualClock()
    const lanes = (pacer: FilePacer): Map<string, unknown> => (pacer as unknown as { lanes: Map<string, unknown> }).lanes
    const machines = new FilePacer({ inFlight: 4 }, clock)
    for (const end of await Promise.all([1, 2].map(() => machines.turn('m2')))) end()
    // Its memory is the only place this shows: a daemon up for weeks must not keep every machine and tab it pushed to.
    expect(lanes(machines).size).toBe(0)
    const tabs = new FilePacer({ inFlight: 4, frames: 10, windowMs: 1_100 }, clock)
    for (let i = 0; i < 10; i++) (await tabs.turn('tab'))()
    const controller = new AbortController()
    const waiting = tabs.turn('tab', controller.signal)
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ code: 'CANCELLED' })
    await clock.advance(1_100)
    expect(lanes(tabs).size).toBe(0)
  })

  it('lets go of the signal once the turn is given, so one signal for every push holds nothing', async () => {
    const pacer = new FilePacer({ inFlight: 1 }, manualClock())
    const controller = new AbortController()
    const first = await pacer.turn('m2', controller.signal)
    const second = pacer.turn('m2', controller.signal)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)
    first()
    ;(await second)()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    controller.abort()
    expect(pacer.load('m2')).toEqual({ held: 0, waiting: 0 })
  })
})

describe('fileLog', () => {
  it.each([
    [{ kind: 'spooled', bytes: 20 * MiB, machines: 3 } as const, '[agent-files] spooled · 20971520 bytes · 3 machines'],
    [{ kind: 'handed over', bytes: 20 * MiB, way: 'tab', chunks: 320, resent: 0, ms: 32_412, code: null } as const,
      '[agent-files] handed over · 20971520 bytes · tab · 320 chunks · 0 resent · 32.4 s · ok'],
    [{ kind: 'handed over', bytes: MiB, way: 'relay', chunks: 32, resent: 16, ms: 900, code: 'FILE_CORRUPT' } as const,
      '[agent-files] handed over · 1048576 bytes · relay · 32 chunks · 16 resent · 0.9 s · FILE_CORRUPT'],
    [{ kind: 'received', bytes: MiB, way: 'relay', ms: 1_960, code: null } as const, '[agent-files] received · 1048576 bytes · relay · 2.0 s · ok'],
    [{ kind: 'received', bytes: 0, way: 'tab', ms: 0, code: 'RECEIVED_FULL' } as const, '[agent-files] received · 0 bytes · tab · 0.0 s · RECEIVED_FULL'],
    [{ kind: 'refused', code: 'FILE_BUDGET' } as const, '[agent-files] refused · FILE_BUDGET'],
    [{ kind: 'swept', where: 'received', rule: 'room', files: 3, bytes: 60 * MiB } as const,
      '[agent-files] swept · received · room · 3 files · 62914560 bytes'],
    [{ kind: 'swept', where: 'spool', rule: 'part', files: 1, bytes: 65_536 } as const, '[agent-files] swept · spool · part · 1 files · 65536 bytes'],
  ])('writes %j as its line', (event, line) => expect(fileLog(event)).toBe(line))

  it('writes a code another machine answered only when it looks like one', () => {
    expect(fileLog({ kind: 'refused', code: '/home/a/build.zip' })).toBe('[agent-files] refused · ERROR')
    expect(fileLog({ kind: 'received', bytes: 1, way: 'tab', ms: 0, code: 'm0000001 from carol-pc' })).toBe('[agent-files] received · 1 bytes · tab · 0.0 s · ERROR')
  })

  it('takes no name', () => {
    // @ts-expect-error a log line carries no file name, path or id
    expect(fileLog({ kind: 'refused', code: 'FILE_BUDGET', name: 'build.zip' })).toBe('[agent-files] refused · FILE_BUDGET')
  })
})
