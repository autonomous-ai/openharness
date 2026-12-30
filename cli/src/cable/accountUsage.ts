// The dial's days kept by account (#6375), beside the totals of dialUsageFile.ts, which name no one: the devices' process
// counts here and the gateway reads it, so nothing of it goes through the core. Nothing is counted, and nothing kept in
// memory, unless the gateway's choice file says this computer's record is counted and its start day has come.
// Fixed names and numbers only. A dial has an id made up for the account, from its address and a secret of this file's
// own: the address, the serial, an agent's id or a name is never written or logged.
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import {
  ceiling, dayOf, oneOf, readAccountChoice, readAccounts, recent, releaseOf, type Account, type AccountChoice, type Accounts,
} from '../lib/accountUsageFile.js'
import {
  ACCOUNT_DIAL_BOARDS, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_ACCOUNTS_MAX, ACCOUNT_USAGE_DIALS_MAX, ACCOUNT_USAGE_FILE_VERSION,
  ACCOUNT_USAGE_PAIRS_MAX, DIAL_USAGE_AGENTS_MAX, type AccountDialBoard, type AccountDialCount, type AccountUsageDay,
  type DialOtherApp, type DialUsageEngine, type DialUsageHost,
} from '../lib/dialUsageContract.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile } from '../lib/secureState.js'
import type { DialHeard } from './dialHeard.js'

/** Changes that come close together are one write. */
export const ACCOUNT_USAGE_WRITE_MS = 5_000
/** How old the choice may be as something is counted; each write reads it again whatever its age. */
export const ACCOUNT_CHOICE_READ_MS = 60_000
/** A dial restarts into its new firmware after the update's last byte: its port closing within this is no disconnect. */
const UPDATE_RESTART_MS = 120_000
/** A dial can go a little before the computer sleeps, and be found gone a little after it wakes, or once it was silent 20 s from then
 *  (cableSession.ts SILENCE_MS). */
const BEFORE_SLEEP_MS = 10_000
const AFTER_SLEEP_MS = 30_000
/** How far a start read from a line, the clock less the dial's own time, may be off. */
const START_OFF_MS = 1_000
/** A start read this much later than the one before it is another start: the same one is read later only as far as a line is held up. */
const NEXT_START_MS = 5_000

/** A disconnect counted without its cause yet: whose day has it, when the dial was last known to run, and the start it came
 *  back with. */
interface Drop { machineId: string; startDay: string; day: string; dial: string; at: number; ran: number; slept: boolean; started?: number }

/** A dial as the fleet's status names it (cableSession.ts DialStatus). */
export interface SeenDial { id?: string; mac?: string; board?: string; fw?: string; attached: boolean; updating?: string }

/** otherApp: what is behind the Other page, for an agent on it. */
export interface ShownAgent { engine: DialUsageEngine; host: DialUsageHost; otherApp?: DialOtherApp }

/** Who the dial's usage counts by (dialUsage.ts). A dial is named by the fleet's own id and the account signed in as it was asked
 *  for, which stay in memory: a ring or a voice that ends after another account signed in is counted for neither. */
export interface AccountCounts {
  /** The dial whose press, words or answer is being handled now. */
  dial(): string | undefined
  /** The dials attached while an account is counted. */
  attached(): string[]
  /** The attached dials are connected today. */
  connected(): void
  count(dial: string | undefined, name: AccountDialCount): void
  /** An agent the dial showed: once a day for each account, described only then. */
  agent(agentId: string, describe: () => ShownAgent | undefined): void
  turn(): void
}

export interface AccountUsageDeps {
  file: string
  choiceFile: string
  now(): number // wall-clock ms
  after(ms: number, run: () => void): () => void
  /** This computer's record id: another account signed in here has another. */
  machineId(): string
  signedIn(): boolean
  hadDial(): boolean
  /** When that dial first greeted on this computer. */
  greetedAt(id: string): number | undefined
  dial(): string | undefined
  system: AccountUsageDay['system']
  cli: string
  /** Fixed lines only. */
  log(line: string): void
}

/** An older round dial's greeting names no board. */
const boardOf = (board: string | undefined): AccountDialBoard =>
  board === undefined ? 'round' : oneOf(ACCOUNT_DIAL_BOARDS, board) ? board : 'other'

export class AccountUsageFile implements AccountCounts {
  /** Undefined while nothing is counted: no choice, or its file could not be read. */
  private accounts: Accounts | undefined
  private choice: AccountChoice | undefined
  private lookedAt = -Infinity
  private lookedFor = ''
  private hadDial = false
  private cancel: (() => void) | undefined
  private dirty = false
  private closed = false
  /** This run wrote the file, or read it: gone since, it was deleted, and what is in memory goes too. */
  private onDisk = false
  private readonly seen = new Map<string, SeenDial>()
  private readonly updatedAt = new Map<string, number>()
  /** When each dial was last known to run: it connected, or a line of its log came. */
  private readonly ran = new Map<string, number>()
  /** Each dial's last disconnect, until the dial says why it went. In memory alone: one that never does has no cause known. */
  private readonly drops = new Map<string, Drop>()
  private sleep = { from: -Infinity, to: -Infinity }
  /** The agents counted today, for each account counted today. */
  private agentsOn = ''
  private readonly agents = new Map<string, Set<string>>()

  constructor(private readonly deps: AccountUsageDeps) {}

  dial(): string | undefined {
    const id = this.deps.dial()
    return id && this.signedInHere() + id
  }

  /** What a dial's name starts with under the account signed in now. */
  private signedInHere(): string { return `${this.deps.machineId()} ` }

  attached(): string[] {
    if (!this.account()) return []
    return [...this.seen].filter(([, dial]) => dial.attached).map(([id]) => this.signedInHere() + id)
  }

  /** The fleet's dials, at each status it says. */
  dials(now: readonly SeenDial[]): void {
    const at = this.deps.now()
    const listed = new Map(now.flatMap((dial) => dial.id === undefined ? [] : [[dial.id, dial] as const]))
    for (const [id, was] of this.seen) {
      if (!was.attached || listed.get(id)?.attached) continue
      // An earlier one still unexplained stays so: what the dial says next is of this one.
      this.drops.delete(id)
      if (at - (this.updatedAt.get(id) ?? -Infinity) >= UPDATE_RESTART_MS) this.dropped(id, at)
      // Its address stays: words sent before it went can still be counted as they arrive.
      this.seen.set(id, { ...was, attached: false })
    }
    for (const [id, dial] of listed) {
      if (!dial.attached) continue
      const was = this.seen.get(id)
      // Its end too: a transfer can outlast the restart's wait.
      if (dial.updating !== undefined || was?.updating !== undefined) this.updatedAt.set(id, at)
      this.seen.set(id, dial)
      if (!was?.attached) this.ran.set(id, at)
      if (!was?.attached || was.fw !== dial.fw) this.add(id, 'connected')
    }
  }

  /** What a line of the dial's log says: the first that tells why it went counts that, on the day it went. */
  heard(id: string | undefined, { up, reset }: DialHeard): void {
    if (id === undefined) return
    const now = this.deps.now()
    this.ran.set(id, now)
    const drop = this.drops.get(id)
    if (!drop) return
    const started = now - up
    drop.started ??= started
    // Another restart since, with its port open, says nothing of this disconnect; nor do times across a clock set back.
    if (started > drop.started + NEXT_START_MS || now < drop.at) {
      this.drops.delete(id)
      return
    }
    const keptRunning = started < drop.ran - START_OFF_MS
    if (!keptRunning && !reset) return
    this.drops.delete(id)
    const cause = reset === 'crash' && !keptRunning ? 'crash' : drop.slept ? 'sleep' : keptRunning ? 'link' : reset!
    const account = this.account()
    if (!account || this.lookedFor !== drop.machineId || account.startDay !== drop.startDay) return
    const counts = account.days[drop.day]?.dials[drop.dial]?.counts
    if (!counts) return
    counts[`disconnected_${cause}`] = (counts[`disconnected_${cause}`] ?? 0) + 1
    this.changed()
  }

  /** The computer slept from one moment to the other. */
  slept(from: number, to: number): void {
    this.sleep = { from, to }
    for (const drop of this.drops.values()) drop.slept ||= this.bySleep(drop.at)
  }

  private bySleep(at: number): boolean { return at >= this.sleep.from - BEFORE_SLEEP_MS && at <= this.sleep.to + AFTER_SLEEP_MS }

  private dropped(id: string, at: number): void {
    const dial = this.add(id, 'disconnects')
    const startDay = this.accounts?.[this.lookedFor]?.startDay
    if (dial === undefined || startDay === undefined) return
    this.drops.set(id, { machineId: this.lookedFor, startDay, day: dayOf(at), dial, at, ran: this.ran.get(id) ?? at, slept: this.bySleep(at) })
  }

  connected(): void {
    for (const id of this.attached()) this.count(id, 'connected')
  }

  count(dial: string | undefined, name: AccountDialCount): void {
    const here = this.signedInHere()
    if (dial?.startsWith(here)) this.add(dial.slice(here.length), name)
  }

  /** The made-up id of the dial it was counted for, if it was. */
  private add(id: string, name: AccountDialCount): string | undefined {
    const seen = this.seen.get(id)
    if (!seen) return undefined
    const account = this.account()
    if (!account) return undefined
    const dials = this.today(account).dials
    // The board's address where it says one: a port without a serial number is named by its path, which changes.
    const made = createHmac('sha256', Buffer.from(account.secret, 'hex')).update(seen.mac ?? id).digest('hex').slice(0, 16)
    if (!dials[made]) {
      if (Object.keys(dials).length >= ACCOUNT_USAGE_DIALS_MAX) return undefined
      const greeted = this.deps.greetedAt(id)
      dials[made] = { board: boardOf(seen.board), firmware: releaseOf(seen.fw),
        ...(greeted !== undefined && dayOf(greeted) < account.startDay && { earlier: true as const }), counts: {} }
      this.changed()
    }
    const day = dials[made]
    const firmware = releaseOf(seen.fw)
    if (day.firmware !== firmware) {
      day.firmware = firmware
      this.changed()
    }
    const was = day.counts[name] ?? 0
    if (was >= ceiling(name)) return undefined
    day.counts[name] = was + 1
    this.changed()
    return made
  }

  agent(agentId: string, describe: () => ShownAgent | undefined): void {
    const account = this.account()
    if (!account) return
    const day = this.today(account)
    if (day.day !== this.agentsOn) {
      this.agentsOn = day.day
      this.agents.clear()
    }
    const counted = this.agents.get(this.lookedFor) ?? new Set<string>()
    if (counted.has(agentId)) return
    const shown = describe()
    if (!shown) return
    const { engine, host, otherApp = 'unknown' } = shown
    const was = day.agents[engine]?.[host] ?? 0
    if (was >= DIAL_USAGE_AGENTS_MAX) return
    if (was === 0 && Object.values(day.agents).reduce((pairs, hosts) => pairs + Object.keys(hosts).length, 0) >= ACCOUNT_USAGE_PAIRS_MAX) return
    counted.add(agentId)
    this.agents.set(this.lookedFor, counted);
    (day.agents[engine] ??= {})[host] = was + 1
    if (host === 'other') (day.others ??= {})[otherApp] = (day.others[otherApp] ?? 0) + 1
    this.changed()
  }

  turn(): void {
    const account = this.account()
    if (!account || !(this.hadDial ||= this.deps.hadDial())) return
    const day = this.today(account)
    if (day.turns >= ACCOUNT_TURNS_MAX) return
    day.turns++
    this.changed()
  }

  /** The devices' process stops: what waits is written now, and nothing is counted after. */
  close(): void {
    if (this.closed) return
    this.cancel?.()
    this.cancel = undefined
    if (this.dirty) this.write()
    this.closed = true
  }

  /** Whether an account is counted here, whichever is signed in: with none, nothing is asked for a count's sake. */
  chosen(): boolean {
    const now = this.deps.now()
    if (Math.abs(now - this.lookedAt) >= ACCOUNT_CHOICE_READ_MS) this.look(this.deps.machineId(), now)
    return !this.closed && this.choice !== undefined
  }

  private today(account: Account): AccountUsageDay {
    const day = dayOf(this.deps.now())
    const today = account.days[day] ??= { day, system: this.deps.system, cli: releaseOf(this.deps.cli), turns: 0, dials: {}, agents: {} }
    today.cli = releaseOf(this.deps.cli)
    return today
  }

  /** The account being counted now, or none. */
  private account(): Account | undefined {
    const machineId = this.deps.machineId()
    if (this.closed || !machineId || !this.deps.signedIn()) return undefined
    const now = this.deps.now()
    // A clock set back is a look long ago too.
    if (machineId !== this.lookedFor || Math.abs(now - this.lookedAt) >= ACCOUNT_CHOICE_READ_MS) this.look(machineId, now)
    const { accounts, choice } = this
    if (!accounts || !choice || choice.machineId !== machineId || dayOf(now) < choice.startDay) return undefined
    const known = accounts[machineId]
    if (known?.startDay === choice.startDay) return known
    // New, or counted from a new day: nothing before it stays, its dials' ids included.
    const others = Object.keys(accounts).filter((id) => id !== machineId)
    const latest = (id: string): string => Object.keys(accounts[id].days).sort().at(-1) ?? ''
    others.sort((a, b) => latest(a) < latest(b) ? -1 : latest(a) > latest(b) ? 1 : 0)
    for (const id of others.slice(0, Math.max(0, others.length - ACCOUNT_USAGE_ACCOUNTS_MAX + 1))) {
      delete accounts[id]
      this.agents.delete(id)
    }
    this.agents.delete(machineId)
    return accounts[machineId] = { startDay: choice.startDay, secret: randomBytes(32).toString('hex'), days: {} }
  }

  /** Reads the choice, and the counts once it says yes. With none, what memory holds goes: off means gone. */
  private look(machineId: string, now: number): void {
    this.lookedAt = now
    this.lookedFor = machineId
    const read = readAccountChoice(this.deps.choiceFile)
    this.choice = typeof read === 'object' ? read : undefined
    // Not read this once, as the gateway writes it: nothing is counted until a look a few seconds on. Not at the next
    // count: a failed read holds this process up between its tries.
    if (read === 'unreadable') {
      this.lookedAt = now - ACCOUNT_CHOICE_READ_MS + ACCOUNT_USAGE_WRITE_MS
      return
    }
    if (!this.choice) return this.forget()
    if (this.onDisk && !existsSync(this.deps.file)) this.forget()
    this.accounts ??= this.read(now)
  }

  private forget(): void {
    this.accounts = undefined
    this.onDisk = false
    this.dirty = false
    this.agents.clear()
    this.drops.clear()
  }

  private read(now: number): Accounts | undefined {
    const read = readAccounts(this.deps.file, now, this.deps.system)
    // It may hold days not sent yet: left as it is, and read again at the next look.
    if (read === 'unreadable') return undefined
    this.onDisk = read !== 'missing'
    if (read === 'dropped') this.deps.log('[device] account usage · dropped')
    return typeof read === 'object' ? read : {}
  }

  private changed(): void {
    this.dirty = true
    this.cancel ??= this.deps.after(ACCOUNT_USAGE_WRITE_MS, () => {
      this.cancel = undefined
      if (this.dirty) this.write()
    })
  }

  private write(): void {
    const now = this.deps.now()
    this.look(this.deps.machineId(), now)
    const { accounts } = this
    if (!accounts || !this.dirty || !this.choice) return
    for (const account of Object.values(accounts)) {
      for (const day of Object.keys(account.days)) if (!recent(day, now)) delete account.days[day]
    }
    try {
      atomicWriteFile(this.deps.file, `${JSON.stringify({ version: ACCOUNT_USAGE_FILE_VERSION, accounts })}\n`, 'cache')
      this.dirty = false
      this.onDisk = true
      // Switched off as it was written: the gateway deletes the choice first, so it is seen gone here.
      if (existsSync(this.deps.choiceFile)) return
      this.forget()
      rmSync(this.deps.file, { force: true })
    } catch (error) {
      // Its kind, never the message, which names the path. The next change tries again.
      this.deps.log(`[device] account usage · not saved · ${errorKind(error)}`)
    }
  }
}
