/**
 * Who may message whom (docs/design/2026-10-10-agent-messages.md, "Who may message whom"): the account's
 * desk tabs, each with its owned panes, read from the backend (`GET /api/agent-messages`). A message goes only
 * between harnesses that share a tab, while the account has Agent Messages on (Settings ▸ Experimental, off by default).
 * Each tab's own flag, which the backend still answers for older windows, is not read: the tab's switch was a chat
 * icon beside its × that was easy to hit by mistake, and the owner made it one setting of the account (2026-10-12).
 *
 * Read on the account's `desk_changed` and `machines_changed` (service.ts), fresh before a send, and on its own every
 * SAFETY_NET_MS while this computer is signed in with Agent Messages on (`start`, `stop`: service.ts runs it only then),
 * for a push that was missed. An unreadable directory never clears what was read: a failed read keeps the last one,
 * and before any read nothing may be sent.
 *
 * The tabs shared across accounts are merged in (`extra`, sharedDirectory.ts): at every read, and whenever a roster
 * changes (`rebuild`), so another account's harness is in a tab here as soon as its roster is held.
 */
import { REPLIED_TAB } from './replyLocal.js'
import { TOLD_TAB } from './tell.js'

/** A harness in a tab. One of another account's carries that account and the name and engine its roster gives it:
 *  this account's machines cannot be asked about it (service.ts `teammate`). */
export interface Member { machineId: string; agentId: string; accountId?: string; name?: string; engine?: string }
/** `named`: the person named the tab; any other is labelled by the windows themselves (backend lib/agentMessages.ts).
 *  `sharedTabId`: the tab is shared across accounts, under that id. `leader`: the harness the account's tab setting
 *  names to lead it; null for none, or for one that may lead it no more: its pane left the tab, or a member's
 *  harness left the shared tab's roster (the backend derives that, and nothing clears it). Absent where no setting is listed: a backend from before tab leaders, and a tab another account
 *  shares with this one, whose leader is its roster's. `theirs`: the desk tab this account's Desktop shows another
 *  account's shared tab in, under that tab's id (sharedDirectory.ts `memberDeskTabId`). */
export interface DirectoryTab { id: string; name: string; named: boolean; panes: Member[]; sharedTabId?: string; leader?: { machineId: string; agentId: string } | null
  theirs?: string }
export interface Directory { revision: number; machines: ReadonlyMap<string, string | null>; tabs: DirectoryTab[] }

/** The read with no push: a missed one. It was every 15 s, a backend read from every signed-in daemon that almost always
 *  found nothing new (WebSocket roadmap, Phase 2.4); every input of the answer is pushed (backend lib/agentMessages.ts
 *  reads the desk, the machines and the tabs' settings, each written with `desk_changed` or `machines_changed`). */
export const SAFETY_NET_MS = 5 * 60_000
/** How often the timer looks: a read that failed, or none yet, is tried again this soon, as the old poll did. */
export const RETRY_MS = 15_000
/** A read this recent is fresh enough for a send. */
export const FRESH_MS = 2_000

/** The tab id Hachi's wakes are kept under (service.ts `wake`). */
export const HACHI_TAB = 'hachi'
/** The tabs an older release logged a message under outside any tab: `started`, 0.3.75's log of starts; `relayed`, an
 *  older release's words for its person's harness, no longer written. */
export const OUTSIDE_ANY_TAB: ReadonlySet<string> = new Set(['started', 'relayed'])
/** The tab ids this computer keeps for messages no tab carries, each read by rules of its own (no header, no tab's check,
 *  or never delivered): never a desk tab's, whatever the backend answers, or that tab's messages would be read by them
 *  (security review, 2026-12-11). */
const KEPT_TABS: ReadonlySet<string> = new Set([HACHI_TAB, TOLD_TAB, REPLIED_TAB, ...OUTSIDE_ANY_TAB])

const str = (value: unknown, max: number): string | null => (typeof value === 'string' && value && value.length <= max ? value : null)

/** The backend's answer, checked; null when it is not one. A tab under an id kept for messages no tab carries
 *  (`KEPT_TABS`) is not taken. */
export function parseDirectory(value: unknown): Directory | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object' || !Array.isArray(v.tabs)) return null
  const machines = new Map<string, string | null>()
  for (const m of Array.isArray(v.machines) ? v.machines as Record<string, unknown>[] : []) {
    const id = str(m?.machineId, 128)
    if (id) machines.set(id, str(m.name, 200))
  }
  const tabs: DirectoryTab[] = []
  for (const t of v.tabs as Record<string, unknown>[]) {
    const id = str(t?.id, 64), name = str(t?.name, 200)
    if (!id || name === null || !Array.isArray(t.panes) || KEPT_TABS.has(id)) continue
    const panes = (t.panes as Record<string, unknown>[]).flatMap((p) => {
      const machineId = str(p?.machineId, 128), agentId = str(p?.agentId, 160)
      return machineId && agentId ? [{ machineId, agentId }] : []
    })
    // A leader that is not one (a malformed answer) is taken as one not listed, as from a backend before tab leaders: a
    // shared tab's roster then keeps its own (sharedTabs.ts `ownLeader`), rather than lose it to a bad read.
    const lead = t.leader as Record<string, unknown> | null | undefined
    const machineId = str(lead?.machineId, 128), agentId = str(lead?.agentId, 160)
    const leader = lead === null ? null : machineId && agentId ? { machineId, agentId } : undefined
    // A backend from before `named` says nothing: then only the window's own default name is no name.
    tabs.push({ id, name, named: typeof t.named === 'boolean' ? t.named : name !== 'New Tab', panes, ...(leader !== undefined ? { leader } : {}) })
  }
  return { revision: typeof v.revision === 'number' ? v.revision : 0, machines, tabs }
}

const same = (a: Member, b: Member): boolean => a.machineId === b.machineId && a.agentId === b.agentId

/** The account's own part of the directory (docs/plans/2026-12-10-account-agent-messages-design.md, section 1): what
 *  `send` and `show` reach across tabs, and what decides who may press keys. */
export interface AccountScope {
  /** The account's own tabs (never one another account shares here: `id === sharedTabId`, nor the desk tab the Desktop
   *  shows one in: `theirs`), each with only its own panes: no `accountId`, on one of the account's machines. */
  tabs: DirectoryTab[]
  /** Every harness of those tabs, once by computer and agent id, as `inAccount` compares them, in directory order. */
  members: Member[]
}

const NO_ACCOUNT: AccountScope = { tabs: [], members: [] }

const paneKey = (p: Member): string => `${p.machineId}/${p.agentId}`

/** The account's harnesses working in another account's tab, by `${machineId}/${agentId}`, as the account's own data and
 *  this computer (`here`) can tell: each with a pane in the desk tab the Desktop shows such a tab in (`theirs`), and this
 *  computer's own that such a tab's roster lists, which this computer asked for (sharedDirectory.ts). Another computer's
 *  harness that a roster lists is that computer's to say, in its answer to `who` (service.ts `whoAre`): a roster is the
 *  other account's word, which would otherwise take any harness of the account out of it unasked (security review,
 *  2026-12-11). */
function inTheirTabs(directory: Directory, here: string): Set<string> {
  return new Set(directory.tabs.flatMap((tab) => (tab.theirs !== undefined ? tab.panes
    : tab.id === tab.sharedTabId ? tab.panes.filter((p) => p.machineId === here) : [])).map(paneKey))
}

/** A pane with an `accountId` is a roster's entry (sharedDirectory.ts), never the desk's word for one of the account's
 *  own: this account's own harness in another account's tab (`inTheirTabs`) is reached only inside its tabs, wherever its
 *  desk pane sits, an own tab included, which may name it to lead: it takes that account's messages, and as the account's
 *  it would carry them to every tab and press keys across the account (the leader, 2026-12-11, #5104). `own` says whether
 *  a desk pane is the account's harness: one on a machine the account does not list is another account's, which the desk
 *  carries only to show it, and so is one its computer keeps out of the account (a guest's, or one it marks as in
 *  another account's tab). `here`: this computer's machine id. */
export function accountScope(directory: Directory, own: (pane: Member) => boolean, here: string): AccountScope {
  const tabs: DirectoryTab[] = []
  const members: Member[] = []
  const seen = new Set<string>()
  const theirs = inTheirTabs(directory, here)
  for (const tab of directory.tabs) {
    if (tab.id === tab.sharedTabId || tab.theirs !== undefined) continue
    const panes = tab.panes.filter((p) => p.accountId === undefined && own(p) && !theirs.has(paneKey(p)))
    tabs.push({ ...tab, panes })
    for (const p of panes) {
      const key = paneKey(p)
      if (!seen.has(key)) { seen.add(key); members.push(p) }
    }
  }
  return { tabs, members }
}

/** The account's own tabs a harness is in. */
export function accountTabsOf(scope: AccountScope, member: Member): DirectoryTab[] {
  return scope.tabs.filter((tab) => tab.panes.some((p) => same(p, member)))
}

/** Whether a harness is one of the account's, in one of its own tabs. */
export function inAccount(scope: AccountScope, member: Member): boolean {
  return scope.members.some((p) => same(p, member))
}

/** The `leader` of one of `scope.tabs`, listed in that tab as its own pane. Leadership comes from the account's own tab
 *  data alone, never from a request or another account's roster (the PM's condition, 2026-12-10): a leader may press
 *  keys in any harness of the account that leads none, so a leader another account could name would be a way in. With
 *  `target`, of a tab that lists it too. */
export function leads(scope: AccountScope, member: Member, target?: Member): boolean {
  return scope.tabs.some((tab) => !!tab.leader && same(tab.leader, member) && tab.panes.some((p) => same(p, member))
    && (!target || tab.panes.some((p) => same(p, target))))
}

/** The tab a key command's entry belongs to (the plan's call 4), the same on the leader's computer and the target's: one
 *  of the account's own tabs both are in, else the first the leader leads, else the leader's first. None for a leader in
 *  no tab of the account. */
export function keysTab(scope: AccountScope, leader: Member, target: Member): DirectoryTab | undefined {
  const mine = accountTabsOf(scope, leader)
  return mine.find((tab) => tab.panes.some((p) => same(p, target)))
    ?? mine.find((tab) => !!tab.leader && same(tab.leader, leader)) ?? mine[0]
}

export interface DirectoryDeps {
  read(): Promise<unknown>
  /** The directory changed: deliveries and notes may need another look. */
  changed?(): void
  /** Whether Agent Messages are on, as this computer keeps the account's experiment; on when not said. */
  on?(): boolean
  /** The desk's tabs with the shared tabs merged in (sharedDirectory.ts `sharedTabsFor`), given the account's machines as
   *  read with them; the desk alone when not said. */
  extra?(desk: DirectoryTab[], machines: ReadonlyMap<string, string | null>): DirectoryTab[]
  /** This computer's machine id, read at each use: it is the sign-in's, which can change while the service runs. */
  self?(): string
  /** The harnesses their computers keep out of the account, by `${machineId}/${agentId}`: this one's it started for a
   *  guest, by their sessions' `guest`; the account's others' as their answers to `who` mark them, started for a guest or
   *  working in another account's tab. Asked at each use, as one may start after the tabs were read. */
  outside?(): ReadonlySet<string>
  /** Whether the account's part can be told: the account signed in here and the tabs of other accounts it is in are
   *  known (service.ts `accountKnown`); while they are not, none is. Told when not said. */
  known?(): boolean
  now?(): number
}

export class MessageDirectory {
  /** The backend's answer, as read; `value` is it with the shared tabs merged in. */
  private read: Directory | null = null
  private value: Directory | null = null
  /** `value`'s account, made once a settle: every request and note pass until the next one reads it as it is. */
  private scope = NO_ACCOUNT
  private readAt = -Infinity
  private reading: Promise<Directory | null> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  /** The timer's looks since the last good read, by the timer or a push; and whether the last read failed. */
  private quietLooks = 0
  private failed = false
  private wasOn = true
  constructor(private readonly deps: DirectoryDeps) {}
  private now(): number { return this.deps.now?.() ?? Date.now() }

  current(): Directory | null { return this.value }

  /** When the backend's answer was last read well (`now`'s ms), -Infinity before any: a failed read keeps that answer,
   *  and a key command judged on it asks how old it is (keyPress.ts). */
  lastRead(): number { return this.readAt }

  /** Whether this computer has Agent Messages on: off, no tab carries a message. */
  on(): boolean { return this.deps.on?.() ?? true }

  /** The directory, read again unless the last read is fresh; a failed read keeps the last one. */
  refresh(force = false): Promise<Directory | null> {
    if (!force && this.value && this.now() - this.readAt < FRESH_MS) return Promise.resolve(this.value)
    return this.reading ??= this.deps.read().then((raw) => {
      const next = parseDirectory(raw)
      this.failed = !next
      if (next) {
        // The size that warns first (the spec's Design, 4): the backend's answer against the desk's caps of 24 tabs of
        // 64 panes, before the shared tabs are merged in. Counts alone.
        console.log(`[agent-messages] directory · ${next.tabs.reduce((n, t) => n + t.panes.length, 0)} panes · ${next.tabs.length} tabs`)
        this.read = next
        this.readAt = this.now()
        this.quietLooks = 0
        this.settle(next)
      }
      return this.value
    }, () => { this.failed = true; return this.value }).finally(() => { this.reading = null })
  }

  /** The shared tabs changed (a roster taken, a tab left): merged again into the last read, with no read of its own. */
  rebuild(): void {
    if (this.read) this.settle(this.read)
  }

  private settle(read: Directory): void {
    const next = { ...read, tabs: this.deps.extra?.(read.tabs, read.machines) ?? read.tabs }
    // The setting counts as part of what was read: turned on or off, deliveries and notes get another look. So do the
    // shared tabs merged in: a member's harness added to a tab is a change like a pane added on the desk.
    const before = JSON.stringify(this.value ? [this.value.revision, this.value.tabs, this.wasOn] : null)
    this.value = next
    this.scope = accountScope(next, (pane) => this.ownMachine(pane.machineId), this.deps.self?.() ?? '')
    this.wasOn = this.on()
    if (JSON.stringify([next.revision, next.tabs, this.wasOn]) !== before) this.deps.changed?.()
  }

  start(): void {
    if (this.timer) return
    void this.refresh(true)
    this.timer = setInterval(() => this.look(), RETRY_MS)
    this.timer.unref?.()
  }

  /** Counted in looks, not by the clock: a good read holds the next one off for SAFETY_NET_MS. */
  private look(): void {
    if (this.read && !this.failed && ++this.quietLooks * RETRY_MS < SAFETY_NET_MS) return
    void this.refresh(true)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** The tabs a harness is in, while Agent Messages are on; none while they are off. With `account`, only the tabs that
   *  list it under that account (a shared tab's roster): a frame the relay stamped as Bob's speaks for a harness only
   *  where a roster names it Bob's, never where a desk pane, which carries no account, does. */
  tabsOf(member: Member, account?: string): DirectoryTab[] {
    if (!this.on()) return []
    return (this.value?.tabs ?? []).filter((tab) => tab.panes.some((p) => same(p, member) && (account === undefined || p.accountId === account)))
  }

  /** The first tab two harnesses share while Agent Messages are on, or null; with `account`, one that lists `a` under it. */
  shared(a: Member, b: Member, account?: string): DirectoryTab | null {
    return this.tabsOf(a, account).find((tab) => tab.panes.some((p) => same(p, b))) ?? null
  }

  /** Everyone a harness may message: the other members of its tabs, once each, while Agent Messages are on. */
  peers(member: Member): Member[] {
    const out: Member[] = []
    for (const tab of this.tabsOf(member)) {
      for (const pane of tab.panes) if (!same(pane, member) && !out.some((p) => same(p, pane))) out.push(pane)
    }
    return out
  }

  machineName(machineId: string): string | null {
    return this.value?.machines.get(machineId) ?? null
  }

  /** Whether a machine is the account's: this computer, or one the last read lists. Signed out, this computer has no
   *  id, and an empty one names no computer. */
  ownMachine(machineId: string): boolean {
    return machineId !== '' && (machineId === this.deps.self?.() || !!this.value?.machines.has(machineId))
  }

  /** The account's own tabs and harnesses, while Agent Messages are on; none while they are off, nothing was read, or
   *  the account is not known (`known`). A harness its computer keeps out of the account (`outside`) is not the
   *  account's, whatever tab of the account it is in: a tab both share still carries its messages (`shared`), as
   *  sharing works as before. */
  account(): AccountScope {
    if (!this.on() || this.deps.known?.() === false) return NO_ACCOUNT
    const outside = this.deps.outside?.()
    if (!outside?.size || !this.value) return this.scope
    return accountScope(this.value, (pane) => this.ownMachine(pane.machineId) && !outside.has(paneKey(pane)), this.deps.self?.() ?? '')
  }

  /** Whether a harness of this computer works in another account's tab (`inTheirTabs`), as its answer to `who` marks it
   *  for the account's other computers, which cannot tell it themselves. */
  theirTab(member: Member): boolean {
    const here = this.deps.self?.() ?? ''
    return !!this.value && member.machineId === here && inTheirTabs(this.value, here).has(paneKey(member))
  }
}
