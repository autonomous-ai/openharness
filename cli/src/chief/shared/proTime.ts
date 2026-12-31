/**
 * When a Harness Pro was last there, at which of the person's computers. Chief listens on each of them for 7 days after a
 * Pro was last plugged in at any, and words go only to those where one was within these days.
 *
 * Each computer tells the others all it knows with every exchange (words.ts), and the later time wins: so one that was off
 * hears it from any that is on. A time is told with the clock of who tells it and kept as so long ago by this one's: a
 * clock that is a year off somewhere moves nothing. What is kept is never made smaller, so a clock set back for a while
 * loses nothing; it counts as now while it is ahead of the clock.
 */
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import { isFileName } from '../listen/kept.js'

/** So long after a Pro was last there Chief goes on listening. */
export const PRO_MS = 7 * 24 * 60 * 60_000
/** A timer does not count the time a computer sleeps, so the clock is looked at. */
const CHECK_MS = 60_000
/** Two times nearer than this are one: what is on its way for a second would come back a second later each time. */
const SAME_MS = 60_000
/** A Pro that stays plugged in is written so often. A crash loses no more of it. */
const SAVE_MS = 60 * 60_000
/** More computers than a person has: another computer tells these. */
const MACHINES_MOST = 64
/** Not a machine id. Kept with the last Pro and carried with it, for this account alone. */
const APPS = '.apps'
export type ProNews = Record<string, string | true>

const timeIn = (value: unknown): number => (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? Date.parse(value) : NaN)

export interface ProTimeDeps {
  /** Chief's own folder for the account signed in here; null with nobody signed in. */
  folder(): string | null
  /** This computer's id in the account, empty while it is not known. */
  self(): string
  /** A Pro is there within 7 days somewhere, or no longer is. */
  changed(isOn: boolean, here: boolean): void
  apps?(isOn: boolean): void
  saved?(last: number): void
  log(line: string): void
  now(): number
}

export class ProTime {
  /** By computer, by this one's clock (ms). */
  private times = new Map<string, number>()
  private saved = new Map<string, number>()
  /** Whose times these are. */
  private folder: string | null = null
  private isHere = false
  private wasOn = false
  private wasHere = false
  private hasTold = false
  private reading: string | null = null
  private hasFailed = false
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly deps: ProTimeDeps) {}

  /** A Pro is plugged in here. */
  came(): void { this.isHere = true; this.check() }

  /** The last one here was unplugged. */
  went(): void {
    if (!this.isHere) return
    this.look()
    this.isHere = false
    this.save()
    this.check()
  }

  /** Whether one was at any computer within the 7 days. */
  isOn(): boolean {
    this.look()
    return [...this.times.keys()].some((machine) => this.isWithin(machine))
  }

  /** Whether one was at [machine] within them. */
  isAt(machine: string): boolean {
    this.look()
    return this.isWithin(machine)
  }

  /** Only a computer with a Pro of its own can first tell the person about other apps. */
  readsApps(): boolean {
    if (!this.isAt(this.deps.self()) || !this.markApps()) return false
    this.check()
    return true
  }

  /** What the other computers are told: each time that still counts, by this computer's clock and never later than it. */
  said(): ProNews {
    this.look()
    const now = this.deps.now()
    const news: ProNews = Object.fromEntries([...this.times].filter(([machine]) => this.isWithin(machine)).map(([machine, time]) => [machine, new Date(Math.min(time, now)).toISOString()]))
    if (this.hasTold) news[APPS] = true
    return news
  }

  /** The person said forget, and the file went with all the others: that a Pro was there is none of what they forgot. */
  anew(): void {
    this.look()
    this.save()
  }

  /** What another computer [said], [at] by its own clock. */
  hear(said: unknown, at: string): boolean {
    const now = this.deps.now(), theirs = timeIn(at)
    if (!this.look() || !said || typeof said !== 'object' || Number.isNaN(theirs)) return false
    for (const [machine, value] of Object.entries(said).slice(0, MACHINES_MOST)) {
      const ago = Math.max(0, theirs - timeIn(value))
      // One that is over is not taken up: it would be told on for ever.
      if (!isFileName(machine) || !(ago < PRO_MS) || now - ago - (this.times.get(machine) ?? -Infinity) < SAME_MS) continue
      this.times.set(machine, now - ago)
    }
    this.times = new Map([...this.times].sort(([, a], [, b]) => b - a).slice(0, MACHINES_MOST))
    const learned = APPS in said && said[APPS] === true && this.markApps()
    this.check()
    return learned
  }

  /** At the start, each minute, and at every change: tells when that a Pro was there has begun or ended. */
  check(): void {
    this.timer ??= setInterval(() => { this.check() }, CHECK_MS)
    const isOn = this.isOn()
    if ([...this.times].some(([machine, time]) => time - (this.saved.get(machine) ?? -Infinity) >= SAVE_MS)) this.save()
    const here = this.isWithin(this.deps.self())
    const reading = isOn && this.hasTold ? this.folder : null
    if (this.reading !== reading) {
      if (this.reading) this.deps.apps?.(false)
      this.reading = reading
      if (reading) this.deps.apps?.(true)
    }
    if (isOn === this.wasOn && here === this.wasHere) return
    this.wasOn = isOn
    this.wasHere = here
    this.deps.changed(isOn, here)
  }

  stop(): void {
    clearInterval(this.timer)
    if (this.reading) this.deps.apps?.(false)
    this.reading = null
  }

  private markApps(): boolean {
    if (this.hasTold || !this.isOn()) return false
    this.hasTold = true
    if (this.save()) return true
    this.hasTold = false
    return false
  }

  private isWithin(machine: string): boolean { return this.deps.now() - (this.times.get(machine) ?? -Infinity) < PRO_MS }

  /** The times as they are now. False with nobody signed in, or while the file cannot be read. */
  private look(): boolean {
    const folder = this.deps.folder(), now = this.deps.now(), self = this.deps.self()
    if (folder !== this.folder) {
      this.times = new Map()
      this.saved = new Map()
      this.hasTold = false
      this.folder = null
      if (!folder) return false
      const read = readState(join(folder, 'pro.json'), 'cache', jsonObject)
      if (read.state === 'unreadable') return false
      this.folder = folder
      if (read.state === 'ok') {
        this.hasTold = read.value[APPS] === true
        this.times = new Map(Object.entries(read.value).map(([machine, value]): [string, number] => [machine, timeIn(value)]).filter(([machine, time]) => isFileName(machine) && !Number.isNaN(time)))
      }
      this.saved = new Map(this.times)
    }
    if (!folder) return false
    if (this.isHere && self) this.times.set(self, Math.max(now, this.times.get(self) ?? 0))
    return true
  }

  private save(): boolean {
    if (!this.folder) return false
    try {
      const times = Object.fromEntries([...this.times].map(([machine, time]) => [machine, new Date(time).toISOString()]))
      atomicWriteFile(join(this.folder, 'pro.json'), JSON.stringify({ ...times, ...(this.hasTold && { [APPS]: true }) }), 'cache')
      this.deps.saved?.(Math.max(...this.times.values()))
      this.saved = new Map(this.times)
      this.hasFailed = false
      return true
    } catch (error) {
      if (!this.hasFailed) this.deps.log(`[chief] words: the time of the last Pro was not kept (${errorKind(error)})`)
      this.hasFailed = true
      return false
    }
  }
}
