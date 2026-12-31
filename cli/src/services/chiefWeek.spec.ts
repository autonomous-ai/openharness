import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChiefWeek, WEEK_MS } from './chiefWeek.js'

const HOUR = 3_600_000, DAY = 24 * HOUR
let week: ChiefWeek, lastPro: number, here: number, rested: number, busy: boolean

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  lastPro = 0
  here = 0
  rested = 0
  busy = false
  week = new ChiefWeek({ lastPro: () => lastPro, hasPro: () => here > 0, isBusy: () => busy, rest: () => { rested++ } })
})
afterEach(() => { week.close(); vi.useRealTimers() })

const came = (): void => { here++; week.came() }
const left = (): void => { here--; lastPro = Date.now(); if (!here) week.left() }

describe('Chief stops by itself after seven days with no Pro on this computer', () => {
  it('counted from when the last Pro left, with no restart', async () => {
    came()
    await vi.advanceTimersByTimeAsync(3 * DAY)
    left()
    await vi.advanceTimersByTimeAsync(WEEK_MS - HOUR)
    expect(rested).toBe(0)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(rested).toBe(1)
    await vi.advanceTimersByTimeAsync(30 * DAY)
    expect(rested).toBe(1)
  })

  it('never while a Pro is here, however long, and a Pro that comes meanwhile holds it off', async () => {
    came()
    await vi.advanceTimersByTimeAsync(9 * DAY)
    expect(rested).toBe(0)
    left()
    await vi.advanceTimersByTimeAsync(6 * DAY)
    came()
    await vi.advanceTimersByTimeAsync(2 * DAY)
    expect(rested).toBe(0)
    left()
    await vi.advanceTimersByTimeAsync(WEEK_MS)
    expect(rested).toBe(1)
  })

  it('as Harness started it from a Pro of days ago: at that Pro\'s seventh day', async () => {
    lastPro = Date.now() - 5 * DAY
    week.started()
    await vi.advanceTimersByTimeAsync(2 * DAY - HOUR)
    expect(rested).toBe(0)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(rested).toBe(1)
  })

  // It starts his process before he has come up there, so before it counts as a Pro here.
  it('for a round dial that asked for him, from its last hello, where no Pro ever was', async () => {
    week.asked()
    await vi.advanceTimersByTimeAsync(3 * DAY)
    expect(rested).toBe(0)
    week.asked()
    await vi.advanceTimersByTimeAsync(WEEK_MS - HOUR)
    expect(rested).toBe(0)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(rested).toBe(1)
  })

  it('that asks while a Pro is here changes nothing for it', async () => {
    came()
    week.asked()
    await vi.advanceTimersByTimeAsync(9 * DAY)
    expect(rested).toBe(0)
  })

  // A Mac's timers stand still while it sleeps: the wall clock is what counts.
  it('across a sleep, within an hour of waking', async () => {
    came()
    left()
    await vi.advanceTimersByTimeAsync(DAY)
    vi.setSystemTime(Date.now() + 7 * DAY)
    expect(rested).toBe(0)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(rested).toBe(1)
  })

  it('a sending that is under way at the seventh day ends first, then it rests', async () => {
    came()
    left()
    await vi.advanceTimersByTimeAsync(WEEK_MS - HOUR)
    busy = true
    await vi.advanceTimersByTimeAsync(HOUR + 30 * 60_000)
    expect(rested).toBe(0)
    busy = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rested).toBe(1)
  })

  it('looks no more than once an hour while it waits, and not at all while a Pro is here or once it rested', () => {
    came()
    expect(vi.getTimerCount()).toBe(0)
    left()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(WEEK_MS)
    expect([rested, vi.getTimerCount()]).toEqual([1, 0])
  })
})
