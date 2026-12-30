// When a Harness Pro was last there, at which computer: made-up computers, a clock that a test sets, and real files.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProTime } from './proTime.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const NOW = Date.parse('2026-12-30T03:00:00.000Z')
let root: string
let all: ProTime[]

/** One computer's. [skew]: how far its clock is off. */
class Computer {
  folder: string | null = mkdtempSync(join(root, 'c-'))
  skew = 0
  readonly told: boolean[] = []
  readonly lines: string[] = []
  pro = this.start()
  constructor(readonly id: string) {}
  now = (): number => Date.now() + this.skew
  start(): ProTime {
    const pro = new ProTime({ folder: () => this.folder, self: () => this.id, changed: (isOn) => { this.told.push(isOn) }, log: (line) => { this.lines.push(line) }, now: () => this.now() })
    all.push(pro)
    return pro
  }
  restart(): void { this.pro.stop(); this.pro = this.start(); this.pro.check() }
  /** An exchange as the other end hears it. */
  tell(other: Computer): void { other.pro.hear(this.pro.said(), new Date(this.now()).toISOString()) }
  file(): Record<string, string> { return JSON.parse(readFileSync(join(this.folder!, 'pro.json'), 'utf8')) as Record<string, string> }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chief-pro-'))
  all = []
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  for (const pro of all) pro.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})
const pass = (ms: number): void => { vi.advanceTimersByTime(ms) }

describe('the time of a Pro', () => {
  it('is on from when one is plugged in until 7 days after it went, and ends then with no restart', () => {
    const desk = new Computer('desk')
    desk.pro.check()
    expect([desk.pro.isOn(), desk.told]).toEqual([false, []])
    desk.pro.came()
    expect([desk.pro.isOn(), desk.told]).toEqual([true, [true]])
    pass(HOUR)
    desk.pro.went()
    pass(7 * DAY - 2 * MINUTE)
    expect([desk.pro.isOn(), desk.told]).toEqual([true, [true]])
    pass(3 * MINUTE)
    expect([desk.pro.isOn(), desk.told]).toEqual([false, [true, false]])
    desk.pro.came()
    expect(desk.told).toEqual([true, false, true])
  })

  it('goes on while one stays plugged in, however long, and is known within the hour after a crash', () => {
    const desk = new Computer('desk')
    desk.pro.came()
    pass(20 * DAY)
    expect([desk.pro.isOn(), desk.told]).toEqual([true, [true]])
    // The process is killed, and the Pro is gone as the next one starts.
    desk.restart()
    expect(desk.pro.isOn()).toBe(true)
    pass(7 * DAY - HOUR - 2 * MINUTE)
    expect(desk.pro.isOn()).toBe(true)
    pass(HOUR + 3 * MINUTE)
    expect(desk.told).toEqual([true, true, false])
  })

  it('has ended when the computer wakes after it: a timer does not count a sleep', () => {
    const desk = new Computer('desk')
    desk.pro.came()
    desk.pro.went()
    pass(HOUR)
    vi.setSystemTime(NOW + 8 * DAY)
    expect(desk.told).toEqual([true])
    pass(MINUTE)
    expect(desk.told).toEqual([true, false])
  })

  it('is told on from one computer to the next, the later one counts, and it outlives a restart', () => {
    const [desk, laptop, mini] = [new Computer('desk'), new Computer('laptop'), new Computer('mini')]
    desk.pro.came(); desk.pro.went()
    desk.tell(laptop)
    pass(DAY)
    // The mini was off then, and the desk is off now.
    laptop.tell(mini)
    expect(mini.told).toEqual([true])
    mini.restart()
    expect([mini.pro.isAt('desk'), mini.pro.isAt('laptop'), mini.pro.isAt('mini')]).toEqual([true, false, false])
    desk.pro.came(); desk.pro.went()
    desk.tell(mini)
    // What it hears after that is older.
    laptop.tell(mini)
    pass(6 * DAY + HOUR)
    expect([laptop.pro.isOn(), mini.pro.isOn()]).toEqual([false, true])
    pass(DAY)
    expect(mini.pro.isOn()).toBe(false)
  })

  it('says of each computer whether one was there', () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    desk.pro.came(); desk.pro.went()
    pass(4 * DAY)
    laptop.pro.came(); laptop.pro.went()
    laptop.tell(desk)
    expect(['desk', 'laptop', 'mini'].map((id) => desk.pro.isAt(id))).toEqual([true, true, false])
    pass(4 * DAY)
    expect(['desk', 'laptop', 'mini'].map((id) => desk.pro.isAt(id))).toEqual([false, true, false])
    // One that is over is not told on.
    expect(Object.keys(desk.pro.said())).toEqual(['laptop'])
  })

  it('counts from how long ago it was, so another computer\'s clock may be a year off', () => {
    for (const skew of [365 * DAY, -365 * DAY]) {
      const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
      desk.skew = skew
      desk.pro.came(); desk.pro.went()
      pass(3 * DAY)
      desk.tell(laptop)
      expect(laptop.pro.isOn()).toBe(true)
      pass(4 * DAY + 2 * MINUTE)
      expect(laptop.pro.isOn()).toBe(false)
    }
  })

  it('is never told or taken as later than now', () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.pro.hear({ desk: new Date(NOW + 300 * DAY).toISOString() }, new Date(NOW).toISOString())
    pass(7 * DAY + 2 * MINUTE)
    expect(laptop.pro.isOn()).toBe(false)
    desk.skew = 300 * DAY
    desk.pro.came(); desk.pro.went()
    desk.skew = 0
    expect(desk.pro.said()).toEqual({ desk: new Date(Date.now()).toISOString() })
  })

  it('is not made smaller by a clock that is set back for a while, kept or in memory', () => {
    const desk = new Computer('desk')
    desk.pro.came(); desk.pro.went()
    pass(DAY)
    desk.skew = -365 * DAY
    pass(5 * MINUTE)
    expect(desk.pro.isOn()).toBe(true)
    expect(desk.pro.said()).toEqual({ desk: new Date(desk.now()).toISOString() })
    // One is plugged in and out while it is so, and the process starts again.
    desk.pro.came(); desk.pro.went()
    desk.restart()
    desk.skew = 0
    pass(MINUTE)
    expect([desk.pro.isOn(), desk.told.includes(false)]).toEqual([true, false])
    expect(desk.file()).toEqual({ desk: new Date(NOW).toISOString() })
    pass(6 * DAY)
    expect(desk.pro.isOn()).toBe(false)
  })

  it('is written anew where its file went with what the person had forgotten', () => {
    const desk = new Computer('desk')
    desk.pro.came(); desk.pro.went()
    rmSync(join(desk.folder!, 'pro.json'))
    desk.pro.anew()
    desk.restart()
    expect(desk.pro.isOn()).toBe(true)
  })

  it('does not end for good by a clock that is a year ahead for a minute', () => {
    const desk = new Computer('desk')
    desk.pro.came(); desk.pro.went()
    pass(DAY)
    desk.skew = 365 * DAY
    pass(MINUTE)
    desk.skew = 0
    pass(MINUTE)
    expect(desk.told).toEqual([true, false, true])
  })

  it('does not grow by being told to and fro', () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    desk.pro.came(); desk.pro.went()
    desk.tell(laptop)
    for (let i = 0; i < 2_000; i++) {
      for (const [from, to] of [[laptop, desk], [desk, laptop]] as const) {
        const said = from.pro.said(), at = new Date(from.now()).toISOString()
        // It is on its way for 10 s.
        pass(10_000)
        to.pro.hear(said, at)
      }
    }
    expect(Date.now() - NOW).toBeLessThan(7 * DAY)
    pass(NOW + 7 * DAY + 2 * MINUTE - Date.now())
    expect([desk.pro.isOn(), laptop.pro.isOn()]).toEqual([false, false])
  })

  it('takes nothing that is no computer and no time, and 64 other computers at most', () => {
    const desk = new Computer('desk'), at = new Date(NOW).toISOString()
    for (const said of [null, 'x', ['x'], { '../x': at }, { x: 'yesterday' }, { x: 5 }, { x: '2026-13-41T00:00:00.000Z' }]) desk.pro.hear(said, at)
    desk.pro.hear({ x: at }, 'now')
    expect(desk.pro.isOn()).toBe(false)
    desk.pro.hear(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`m${i}`, at])), at)
    expect(Object.keys(desk.pro.said())).toHaveLength(64)
    desk.pro.came()
    expect(Object.keys(desk.pro.said())).toHaveLength(65)
    expect(desk.pro.isAt('desk')).toBe(true)
  })

  it('is each account\'s own, and nobody\'s with nobody signed in', () => {
    const desk = new Computer('desk'), mine = desk.folder
    desk.pro.came(); desk.pro.went()
    desk.folder = null
    expect(desk.pro.isOn()).toBe(false)
    pass(MINUTE)
    expect(desk.told).toEqual([true, false])
    desk.folder = mkdtempSync(join(root, 'other-'))
    expect(desk.pro.isOn()).toBe(false)
    desk.folder = mine
    pass(MINUTE)
    expect(desk.told).toEqual([true, false, true])
  })

  it('is written when it is new and then once an hour, not at every look', () => {
    const desk = new Computer('desk')
    desk.pro.came()
    expect(desk.file()).toEqual({ desk: new Date(NOW).toISOString() })
    pass(30 * MINUTE)
    expect(desk.file()).toEqual({ desk: new Date(NOW).toISOString() })
    pass(31 * MINUTE)
    expect(Date.parse(desk.file().desk!) - NOW).toBeGreaterThanOrEqual(HOUR)
    pass(5 * MINUTE)
    desk.pro.went()
    expect(desk.file()).toEqual({ desk: new Date(Date.now()).toISOString() })
  })

  it('counts on in memory where the file cannot be written, and says so once, with no path', () => {
    const desk = new Computer('desk')
    desk.folder = join(root, 'SECRET-gone')
    desk.pro.came()
    pass(10 * MINUTE)
    expect(desk.pro.isOn()).toBe(true)
    expect(desk.lines).toEqual(['[chief] words: the time of the last Pro was not kept (ENOENT)'])
  })

  it('starts anew from a file that is broken', () => {
    const desk = new Computer('desk'), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(join(desk.folder!, 'pro.json'), '{"desk":')
    desk.pro.check()
    expect(desk.pro.isOn()).toBe(false)
    desk.pro.came()
    desk.restart()
    expect(desk.pro.isOn()).toBe(true)
    warn.mockRestore()
  })
})
