/**
 * What Agent Messages keeps on disk (`<data>/agent-messages/state.json`), private and written atomically:
 * - the history this machine saw: messages its agents sent or received, each with what became of it per
 *   recipient and the tabs it is logged under (logTabs.ts; the windows' log reads it);
 * - the deliveries this machine owns, to its own agents, each waiting until it is delivered or fails, at the latest
 *   `EXPIRED` at 7 days: a restart still must not lose one;
 * - the outbox: messages for another machine's agents not yet handed to that machine;
 * - which roster each local agent was last told (the note);
 * - the file hand-overs: the outbox of messages with a file, in a file of their own (`file-outbox.json`), each with its
 *   message's file header. A release without files reads `state.json`'s outbox and rewrites `state.json` with only the
 *   keys it knows and each message without `file`: in its outbox a file message's text would go alone, and a list
 *   inside `state.json` would be gone after its first save. It never reads this file, so after a downgrade a file
 *   message is not sent, and after an upgrade it goes on, or fails `FILE_EXPIRED` at 7 days (send-file design, call 16);
 * - the file messages (`file-messages.json`): each message with a file the history keeps, and its deliveries here, never
 *   in `state.json`. There, a release without files would type a waiting one's text alone, and `harness send` alone,
 *   which lists the history's messages still waiting for its agent, would give its text without its file. That release
 *   never reads this file: while it runs a file message waits unseen, and after an upgrade it is delivered with its file
 *   (call 8: the message and its file go together). Split by whether a message has a file, which never changes, so no
 *   record moves between this file and `state.json`, and a stop between their writes never loses a delivery or keeps
 *   one twice.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/secureState.js'
import { inboxPaneKey } from './inbox.js'
import { parseKeysEntry } from './keys.js'
import { parseLogTabs, type LogTab, type OtherTabs } from './logTabs.js'
import { LIMITS, parseFileHeader, parseMessage, type DeliveryState, type DeliveryStatus, type FileHeader, type Message } from './model.js'

/** A delivery this machine makes to one of its own agents. */
export interface LocalDelivery {
  /** The inbox key: the message and the agent, safe as a file name. */
  key: string
  messageId: string
  agentId: string
  /** The pane the inbox file was put in, by its route key (inbox.ts), and the conversation it names; none while its
   *  harness is stopped. */
  pane: string
  session?: string
  state: DeliveryState
  via?: 'hook' | 'prompt' | 'read'
  reason?: string
  /**
   * A typed attempt the core was handed, under its own delivery id. `queuedAt`: when the core said it holds it;
   * `parked`: held behind a running turn, so given back to the hook and no longer writable.
   * `typed`: in the agent's box with its Enter waiting, so the core's to finish and never the hook's as well.
   * `entered`: its Enter went in, and its engine has yet to say it took it: never the hook's either.
   * `hash`: of the text it types (`typedHash`), kept on the entry once it went in (`typedInto`).
   */
  attempt?: { id: string; at?: number; queuedAt?: number; parked?: boolean; parkedAt?: number; typed?: boolean; entered?: boolean; hash?: string }
  tries: number
  nextTryAt: number
  at: number
  /** When the core first refused its typed attempt with a hold (mailbox.ts `held`): its hold-over log line counts from
   *  here, through a restart (#5747). */
  heldAt?: number
}

/** A message this machine sent, waiting to be handed to another machine. `sharedTabId`: the shared tab it goes through,
 *  to another account's machine; none for a machine of this account, over its paired relay. Kept with it, so a message
 *  for another account's harness is never handed to this account's relay later (service.ts `route`). */
export interface Outgoing { messageId: string; machineId: string; nextTryAt: number; tries: number; reason?: string; sharedTabId?: string }

/** A message with a file, waiting to be handed to another machine, with its file: `resent` once the file was sent
 *  again from its first chunk after it arrived damaged. */
export interface FileOutgoing extends Outgoing { file: FileHeader; resent?: true }

const isOutgoing = (o: Partial<Outgoing> | null): o is Outgoing =>
  !!o && typeof o.messageId === 'string' && (o.sharedTabId === undefined || typeof o.sharedTabId === 'string')

/** `tabs`: the tabs the entry is under here, each marked when the other end is not in it; none, for an entry under
 *  `message.tabId` alone, as every entry from before log tabs is. `typed`: by agent of this computer, the hash of the text
 *  typed into it (`typedHash`, #6168), the owner's phone's proof that a row of its chat is this message. Kept here only,
 *  gone with the entry; never on a status, which goes back to the sender, and never logged. */
export interface Entry { message: Message; statuses: DeliveryStatus[]; tabs?: LogTab[]; typed?: Record<string, string> }

const HASH = /^[0-9a-f]{64}$/

/** The hashes a file holds that are hashes, by agent; none when none are. */
function parseTyped(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const typed = Object.fromEntries(Object.entries(raw).filter(([, hash]) => typeof hash === 'string' && HASH.test(hash)))
  return Object.keys(typed).length ? typed : undefined
}

export interface State {
  /** Those of messages with a file, with their deliveries in `local`, are kept in `file-messages.json`, never in
   *  `state.json`: bounded as the history is, each tab's newest `LIMITS.history` and those still waiting. */
  history: Entry[]
  /** At most `LIMITS.waiting` waiting, and the finished ones of the last day (mailbox.ts `FINISHED_KEEP_MS`). */
  local: LocalDelivery[]
  outbox: Outgoing[]
  /** Kept in `file-outbox.json`, never in `state.json`. Bounded by its files: each is in the spool (500 MB) until its
   *  hand-overs end, and a hand-over fails `FILE_EXPIRED` at 7 days. */
  fileOutbox: FileOutgoing[]
  /** Per local agent: the roster note it was last given, by signature. */
  noted: Record<string, string>
  /** Per local agent: the roster note waiting in its inbox, kept so a restart never orphans one. */
  notes: Record<string, { pane: string; key: string; signature: string }>
}

const empty = (): State => ({ history: [], local: [], outbox: [], fileOutbox: [], noted: {}, notes: {} })

/** An unreadable file is kept for a person to inspect, never read as empty and then overwritten. */
const setAside = (path: string): void => renameSync(path, `${path}.unreadable-${Date.now()}`)

/** The history and deliveries a file holds, each kept only if it parses. */
function parseKept(raw: Partial<Pick<State, 'history' | 'local'>>): Pick<State, 'history' | 'local'> {
  const history = (Array.isArray(raw.history) ? raw.history : []).flatMap((entry) => {
    const message = parseMessage(entry?.message) ?? parseKeysEntry(entry?.message)
    // Tabs that do not parse are dropped, never the entry: it is then under its message's tab, as before log tabs.
    const tabs = entry?.tabs === undefined ? null : parseLogTabs(entry.tabs)
    const typed = parseTyped(entry?.typed)
    return message ? [{ message, statuses: Array.isArray(entry.statuses) ? entry.statuses : [], ...(tabs?.length ? { tabs } : {}), ...(typed ? { typed } : {}) }] : []
  })
  // Written before panes were keyed by their backend, a pane is a bare tmux `%N`: read as that tmux pane's key,
  // so a delivery made then is still the same inbox file, never one put again beside the hook's claim.
  const local = Array.isArray(raw.local) ? raw.local.filter((d) => d && typeof d.key === 'string' && typeof d.pane === 'string') : []
  for (const delivery of local) {
    delivery.pane = inboxPaneKey(delivery.pane)
    // A hold's start is a time or none: anything else would log its length as NaN (mailbox.ts `holdOver`).
    if (delivery.heldAt !== undefined && !Number.isFinite(delivery.heldAt)) delete delivery.heldAt
  }
  return { history, local }
}

/** [rest] with [kept] put back among it by [at], each keeping its own order: only what was kept apart moves. */
function mergedByTime<T>(rest: T[], kept: T[], at: (item: T) => number): T[] {
  const out: T[] = []
  let next = 0
  for (const item of rest) {
    while (next < kept.length && at(kept[next]) < at(item)) out.push(kept[next++])
    out.push(item)
  }
  return out.concat(kept.slice(next))
}

export class MessageStore {
  readonly file: string
  readonly fileOutboxFile: string
  readonly fileMessagesFile: string
  state: State
  /** Each file kept apart from `state.json`, as it is on disk: a save writes one only when what it holds changed, so a
   *  machine that never sent or received a file has neither, and a save of anything else writes `state.json` alone. */
  private readonly apart = new Map<string, string>()
  /** The state as last written (`save`): '' until this store has written it. */
  private written = ''
  /** A save `saveSoon` queued that has not run yet. */
  private due = false
  /** The keys of the deliveries `file-messages.json` holds: one whose message the history has let go (only a finished
   *  one's ever is) stays there, as the message's file can no longer say where it belongs. */
  private keptApart = new Set<string>()
  /** The history by message id, kept with it: every pump looks each waiting delivery's message up. Rebuilt
   *  when the history is replaced as a whole. */
  private index = new Map<string, Entry>()
  private indexed: Entry[] | null = null
  constructor(readonly dir: string) {
    this.file = join(dir, 'state.json')
    this.fileOutboxFile = join(dir, 'file-outbox.json')
    this.fileMessagesFile = join(dir, 'file-messages.json')
    this.state = this.load()
    this.loadFileMessages()
    this.state.fileOutbox = this.loadFileOutbox()
  }

  private load(): State {
    if (!existsSync(this.file)) return empty()
    let raw: Partial<State>
    try { raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<State> } catch {
      setAside(this.file)
      return empty()
    }
    const notes = raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes) ? raw.notes : {}
    // A note's pane is read as a delivery's is (parseKept).
    for (const note of Object.values(notes)) if (note && typeof note.pane === 'string') note.pane = inboxPaneKey(note.pane)
    return {
      ...parseKept(raw),
      outbox: Array.isArray(raw.outbox) ? raw.outbox.filter(isOutgoing) : [],
      fileOutbox: [],
      noted: raw.noted && typeof raw.noted === 'object' ? raw.noted : {},
      notes,
    }
  }

  /** A file kept apart from `state.json`, parsed; none, or an unreadable one set aside, is null. */
  private readApart(path: string): unknown {
    if (!existsSync(path)) return null
    try {
      const text = readFileSync(path, 'utf8')
      const raw: unknown = JSON.parse(text)
      this.apart.set(path, text)
      return raw
    } catch {
      setAside(path)
      return null
    }
  }

  /** Writes [value] to a file kept apart when it changed; [none]: what no file holds. */
  private writeApart(path: string, value: unknown, none: unknown): void {
    const text = JSON.stringify(value)
    if (text === (this.apart.get(path) ?? JSON.stringify(none))) return
    atomicWriteFile(path, text, 'cache')
    this.apart.set(path, text)
  }

  /**
   * The file messages and their deliveries here, put back in their place in time: the history by when each message was
   * sent, each file's own order kept; the queue by when each delivery came, the order its waiting ones are typed in (a
   * finished one's `at` is when it finished, so the queue is sorted, not merged).
   */
  private loadFileMessages(): void {
    const kept = parseKept((this.readApart(this.fileMessagesFile) ?? {}) as Partial<State>)
    this.state.history = mergedByTime(this.state.history, kept.history, (e) => e.message.at)
    this.state.local = [...this.state.local, ...kept.local].sort((a, b) => a.at - b.at)
    this.keptApart = new Set(kept.local.map((d) => d.key))
  }

  /** The file hand-overs of messages still in the history. */
  private loadFileOutbox(): FileOutgoing[] {
    const kept = this.readApart(this.fileOutboxFile)
    return (Array.isArray(kept) ? kept as Array<Partial<FileOutgoing> | null> : []).flatMap((o) => {
      const file = parseFileHeader(o?.file)
      return isOutgoing(o) && file && this.entry(o.messageId) ? [{ ...o, file }] : []
    })
  }

  /** Saves once for the changes made together: the notes pump changed the state once for each harness and a send
   *  several times, each a whole-file save, which a disk other processes keep flushing made ~45 ms (#5112). Queued as a
   *  microtask, through the event loop with no timer. A save that fails is kept in memory for the next. */
  saveSoon(): void {
    if (this.due) return
    this.due = true
    queueMicrotask(() => this.saveDue())
  }

  /** Saves now what `saveSoon` left to save, if anything: as the mailbox stops. */
  saveDue(): void {
    if (this.due) this.saveQuietly()
  }

  /** Saves now, with what `saveSoon` left: before what was changed is handed on, so a stop never leaves it unsaved. */
  saveNow(): void {
    this.saveQuietly()
  }

  private saveQuietly(): void {
    this.due = false
    try { this.save() } catch { /* kept in memory; the next change saves again */ }
  }

  save(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
    const { history, local, fileOutbox, ...rest } = this.state
    const kept = (d: LocalDelivery): boolean => {
      const entry = this.entry(d.messageId)
      return entry ? entry.message.file !== undefined : this.keptApart.has(d.key)
    }
    const keptLocal = local.filter(kept), ownLocal = local.filter((d) => !kept(d))
    // The files kept apart first, the hand-overs before their messages: a stop between two writes leaves at worst a
    // hand-over whose message is not kept yet, which the next load drops; the other way round would leave a file message
    // waiting with nothing to send it. A file message and its deliveries are in one file, so no stop splits them.
    this.writeApart(this.fileOutboxFile, fileOutbox, [])
    this.writeApart(this.fileMessagesFile, { history: history.filter((e) => e.message.file), local: keptLocal }, { history: [], local: [] })
    this.keptApart = new Set(keptLocal.map((d) => d.key))
    const text = JSON.stringify({ history: history.filter((e) => !e.message.file), local: ownLocal, ...rest })
    // An unchanged state is not written again: each write is a rename, which a disk other processes keep flushing made
    // ~45 ms (#5112). Set once written: a save that failed is written by the next one.
    if (text === this.written) return
    atomicWriteFile(this.file, text, 'cache')
    this.written = text
  }

  entry(messageId: string): Entry | undefined {
    if (this.indexed !== this.state.history) {
      this.index = new Map(this.state.history.map((e) => [e.message.id, e]))
      this.indexed = this.state.history
    }
    return this.index.get(messageId)
  }

  /** [hash] of what was typed into [agentId] for [messageId] (#6168), on its entry. */
  typedInto(messageId: string, agentId: string, hash: string): void {
    const entry = this.entry(messageId)
    if (entry) entry.typed = { ...entry.typed, [agentId]: hash }
  }

  /**
   * Record a message, once, under [tabs] (logTabs.ts `logTabsFor`), or under its own tab when none: a retry is the same
   * entry, and changes nothing. Keeps each tab's newest `LIMITS.history`, an entry counted in each tab it is under, never
   * one still waiting here: past them, the oldest loses that tab, and goes once it is under none.
   */
  record(message: Message, tabs?: readonly LogTab[]): Entry {
    const known = this.entry(message.id)
    if (known) return known
    const entry: Entry = { message, statuses: [], ...(tabs?.length ? { tabs: [...tabs] } : {}) }
    this.state.history.push(entry)
    if (this.indexed === this.state.history) this.index.set(message.id, entry)
    // One pass over the history for all of the new entry's tabs, not one a tab, and no list made for an entry under its
    // message's tab alone (most of them): on a full log, 24 tabs of 2,000, a record took 0.96 ms making one, and takes
    // 0.49 ms without, as before log tabs.
    const under = new Map(this.tabsOf(entry).map((tabId) => [tabId, [] as Entry[]]))
    for (const e of this.state.history) {
      if (!e.tabs) under.get(e.message.tabId)?.push(e)
      else for (const tab of e.tabs) under.get(tab.tabId)?.push(e)
    }
    const waiting = new Set([...this.state.local.filter((d) => d.state === 'queued').map((d) => d.messageId), ...this.state.outbox.map((o) => o.messageId),
      ...this.state.fileOutbox.map((o) => o.messageId)])
    for (const [tabId, kept] of under) {
      for (const old of kept.slice(0, Math.max(0, kept.length - LIMITS.history))) if (!waiting.has(old.message.id)) this.leave(old, tabId)
    }
    return entry
  }

  /** [entry] taken out of one tab's log, and out of the history once it is under no tab. */
  private leave(entry: Entry, tabId: string): void {
    const left = entry.tabs?.filter((t) => t.tabId !== tabId) ?? []
    if (left.length) {
      entry.tabs = left
      return
    }
    this.state.history.splice(this.state.history.indexOf(entry), 1)
    this.index.delete(entry.message.id)
  }

  /** The tabs [entry] is under here: its own, or its message's tab alone. */
  tabsOf(entry: Entry): string[] {
    return entry.tabs ? entry.tabs.map((t) => t.tabId) : [entry.message.tabId]
  }

  /**
   * Each entry under `tabId` (every tab when null), oldest first, once per tab it is under. The windows' log asks it at
   * each read: a loop with no list made per entry reads one tab of a full log (24 tabs of 2,000) in 0.26 ms, where the
   * history's filter took 0.48 ms and a `flatMap` 2.4 ms.
   */
  rows(tabId: string | null): Array<{ entry: Entry; tabId: string; other?: OtherTabs }> {
    const out: Array<{ entry: Entry; tabId: string; other?: OtherTabs }> = []
    for (const entry of this.state.history) {
      if (!entry.tabs) {
        if (tabId === null || entry.message.tabId === tabId) out.push({ entry, tabId: entry.message.tabId })
        continue
      }
      for (const t of entry.tabs) if (tabId === null || t.tabId === tabId) out.push({ entry, tabId: t.tabId, ...(t.other ? { other: t.other } : {}) })
    }
    return out
  }

  /** Set what became of a message for one recipient; true when it changed. */
  status(status: DeliveryStatus): boolean {
    const entry = this.entry(status.messageId)
    if (!entry) return false
    const at = entry.statuses.findIndex((s) => s.machineId === status.machineId && s.agentId === status.agentId)
    const prior = at >= 0 ? entry.statuses[at] : undefined
    // A final state is final: a late "queued" from another machine never undoes a delivery.
    if (prior && prior.state !== 'queued' && status.state === 'queued') return false
    // Its code and mark too: what the person reads of a status is its own reason, or its code's line (`shownReason`).
    if (prior && prior.state === status.state && prior.via === status.via && prior.reason === status.reason && prior.ours === status.ours
      && prior.code === status.code) return false
    if (at >= 0) entry.statuses[at] = status
    else entry.statuses.push(status)
    return true
  }
}
