// The dial's days kept by account (#6375), beside the totals of dialUsageFile.ts, which name no one: the devices' process
// counts here and the gateway reads it, so nothing of it goes through the core. Nothing is counted, and nothing kept in
// memory, unless the gateway's choice file says this computer's record is counted and its start day has come.
// Fixed names and numbers only. A dial has an id made up for the account, from its address and a secret of this file's
// own: the address, the serial, an agent's id or a name is never written or logged.
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, rmSync, statSync } from 'node:fs'
import {
  ACCOUNT_DIAL_BOARDS, ACCOUNT_DIAL_COUNTS, ACCOUNT_DIAL_FLAGS, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_ACCOUNTS_MAX,
  ACCOUNT_USAGE_DAYS, ACCOUNT_USAGE_DIALS_MAX, ACCOUNT_USAGE_FILE_MAX_BYTES, ACCOUNT_USAGE_FILE_VERSION,
  ACCOUNT_USAGE_PAIRS_MAX, DIAL_USAGE_AGENTS_MAX, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MAX_COUNT,
  type AccountDialBoard, type AccountDialCount, type AccountDialDay, type AccountUsageDay, type DialUsageEngine,
  type DialUsageHost,
} from '../lib/dialUsageContract.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile, readState } from '../lib/secureState.js'

/** Changes that come close together are one write. */
export const ACCOUNT_USAGE_WRITE_MS = 5_000
/** How old the choice may be as something is counted; each write reads it again whatever its age. */
export const ACCOUNT_CHOICE_READ_MS = 60_000
/** A dial restarts into its new firmware after the update's last byte: its port closing within this is no disconnect. */
const UPDATE_RESTART_MS = 120_000

const DAY_MS = 86_400_000
const CHOICE_MAX_BYTES = 4096
const FLAGS = new Set<string>(ACCOUNT_DIAL_FLAGS)
const COUNTS = new Set<string>(ACCOUNT_DIAL_COUNTS)
const RELEASE = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/

/** A dial as the fleet's status names it (cableSession.ts DialStatus). */
export interface SeenDial { id?: string; mac?: string; board?: string; fw?: string; attached: boolean; updating?: string }

export interface ShownAgent { engine: DialUsageEngine; host: DialUsageHost }

/** Who the dial's usage counts by (dialUsage.ts). A dial is named by the fleet's own id, which stays in memory. */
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

interface Account { startDay: string; secret: string; days: Record<string, AccountUsageDay> }
type Accounts = Record<string, Account>
interface Choice { machineId: string; startDay: string }

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = Date.parse(`${value}T00:00:00.000Z`)
  // A 2026-02-31 parses as another day.
  return Number.isFinite(at) && dayOf(at) === value
}
/** Among the last ACCOUNT_USAGE_DAYS, today's included: a later one is another clock's. */
const recent = (day: string, now: number): boolean => day <= dayOf(now) && day > dayOf(now - ACCOUNT_USAGE_DAYS * DAY_MS)
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const whole = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max
const ceiling = (name: string): number => FLAGS.has(name) ? 1 : DIAL_USAGE_MAX_COUNT
const oneOf = <T extends string>(names: readonly T[], value: unknown): value is T => (names as readonly unknown[]).includes(value)

/** The entries of an object read back, each kept by [keep] or left out. */
const kept = <T>(value: unknown, keep: (key: string, value: unknown) => T | undefined): Record<string, T> => {
  const out: Record<string, T> = {}
  if (!isObject(value)) return out
  for (const [key, each] of Object.entries(value)) {
    const read = keep(key, each)
    if (read !== undefined) out[key] = read
  }
  return out
}

const readDial = (id: string, value: unknown): AccountDialDay | undefined => {
  if (!/^[0-9a-f]{16}$/.test(id) || !isObject(value) || !oneOf(ACCOUNT_DIAL_BOARDS, value.board)) return undefined
  return {
    board: value.board, firmware: releaseOf(value.firmware), ...(value.earlier === true && { earlier: true as const }),
    counts: kept(value.counts, (name, n) => COUNTS.has(name) && whole(n, ceiling(name)) ? n : undefined),
  }
}

const readDay = (day: string, value: unknown, system: AccountUsageDay['system']): AccountUsageDay | undefined => {
  if (!isObject(value)) return undefined
  return {
    day, system, cli: releaseOf(value.cli), turns: whole(value.turns, ACCOUNT_TURNS_MAX) ? value.turns : 0,
    dials: Object.fromEntries(Object.entries(kept(value.dials, readDial)).slice(0, ACCOUNT_USAGE_DIALS_MAX)),
    agents: kept(value.agents, (engine, hosts) => oneOf(DIAL_USAGE_ENGINES, engine)
      ? kept(hosts, (host, n) => oneOf(DIAL_USAGE_HOSTS, host) && whole(n, DIAL_USAGE_AGENTS_MAX) ? n : undefined) : undefined),
  }
}

/** A release as `1.2.3`, or `unknown`: never another text. */
function releaseOf(value: unknown): string {
  return typeof value === 'string' && RELEASE.test(value) ? value : 'unknown'
}

/** An older round dial's greeting names no board. */
const boardOf = (board: string | undefined): AccountDialBoard =>
  board === undefined ? 'round' : oneOf(ACCOUNT_DIAL_BOARDS, board) ? board : 'other'

export class AccountUsageFile implements AccountCounts {
  /** Undefined while nothing is counted: no choice, or its file could not be read. */
  private accounts: Accounts | undefined
  private choice: Choice | undefined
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
  /** The agents counted today, for each account counted today. */
  private agentsOn = ''
  private readonly agents = new Map<string, Set<string>>()

  constructor(private readonly deps: AccountUsageDeps) {}

  dial(): string | undefined { return this.deps.dial() }

  attached(): string[] {
    if (!this.account()) return []
    return [...this.seen].filter(([, dial]) => dial.attached).map(([id]) => id)
  }

  /** The fleet's dials, at each status it says. */
  dials(now: readonly SeenDial[]): void {
    const at = this.deps.now()
    const listed = new Map(now.flatMap((dial) => dial.id === undefined ? [] : [[dial.id, dial] as const]))
    for (const [id, was] of this.seen) {
      if (!was.attached || listed.get(id)?.attached) continue
      if (at - (this.updatedAt.get(id) ?? -Infinity) >= UPDATE_RESTART_MS) this.count(id, 'disconnects')
      // Its address stays: words sent before it went can still be counted as they arrive.
      this.seen.set(id, { ...was, attached: false })
    }
    for (const [id, dial] of listed) {
      if (!dial.attached) continue
      const was = this.seen.get(id)
      // Its end too: a transfer can outlast the restart's wait.
      if (dial.updating !== undefined || was?.updating !== undefined) this.updatedAt.set(id, at)
      this.seen.set(id, dial)
      if (!was?.attached || was.fw !== dial.fw) this.count(id, 'connected')
    }
  }

  connected(): void {
    for (const id of this.attached()) this.count(id, 'connected')
  }

  count(id: string | undefined, name: AccountDialCount): void {
    const seen = id === undefined ? undefined : this.seen.get(id)
    if (id === undefined || !seen) return
    const account = this.account()
    if (!account) return
    const dials = this.today(account).dials
    // The board's address where it says one: a port without a serial number is named by its path, which changes.
    const made = createHmac('sha256', Buffer.from(account.secret, 'hex')).update(seen.mac ?? id).digest('hex').slice(0, 16)
    if (!dials[made]) {
      if (Object.keys(dials).length >= ACCOUNT_USAGE_DIALS_MAX) return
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
    if (was >= ceiling(name)) return
    day.counts[name] = was + 1
    this.changed()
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
    const { engine, host } = shown
    const was = day.agents[engine]?.[host] ?? 0
    if (was >= DIAL_USAGE_AGENTS_MAX) return
    if (was === 0 && Object.values(day.agents).reduce((pairs, hosts) => pairs + Object.keys(hosts).length, 0) >= ACCOUNT_USAGE_PAIRS_MAX) return
    counted.add(agentId)
    this.agents.set(this.lookedFor, counted);
    (day.agents[engine] ??= {})[host] = was + 1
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
    const read = this.readChoice()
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
  }

  private readChoice(): Choice | 'unreadable' | undefined {
    const text = this.text(this.deps.choiceFile, CHOICE_MAX_BYTES)
    if (typeof text !== 'object') return text === 'unreadable' ? text : undefined
    const { value } = text
    return isObject(value) && value.version === 1 && typeof value.machineId === 'string' && value.machineId && isDay(value.startDay)
      ? { machineId: value.machineId, startDay: value.startDay } : undefined
  }

  /** The file's JSON, or why there is none. */
  private text(file: string, max: number): { value: unknown } | 'missing' | 'unreadable' | 'dropped' {
    try {
      if (statSync(file).size > max) return 'dropped'
    } catch { /* not there, or not to be looked at: the read says which */ }
    const read = readState(file, 'cache', (text) => text)
    if (read.state !== 'ok') return read.state === 'missing' ? 'missing' : 'unreadable'
    try { return { value: JSON.parse(read.value) } } catch { return 'dropped' }
  }

  private read(now: number): Accounts | undefined {
    const read = this.text(this.deps.file, ACCOUNT_USAGE_FILE_MAX_BYTES)
    // It may hold days not sent yet: left as it is, and read again at the next look.
    if (read === 'unreadable') return undefined
    this.onDisk = read !== 'missing'
    if (read === 'missing') return {}
    const file = read === 'dropped' ? undefined : read.value
    if (!isObject(file) || file.version !== ACCOUNT_USAGE_FILE_VERSION || !isObject(file.accounts)) {
      this.deps.log('[device] account usage · dropped')
      return {}
    }
    return kept(file.accounts, (_, account) => {
      if (!isObject(account) || !isDay(account.startDay) || typeof account.secret !== 'string' || !/^[0-9a-f]{64}$/.test(account.secret)) return undefined
      const { startDay, secret } = account
      return { startDay, secret, days: kept(account.days, (day, value) =>
        isDay(day) && recent(day, now) && day >= startDay ? readDay(day, value, this.deps.system) : undefined) }
    })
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
