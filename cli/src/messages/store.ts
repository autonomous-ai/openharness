/**
 * What Agent Messages keeps on disk (`<data>/agent-messages/state.json`), private and written atomically:
 * - the history this machine saw: messages its agents sent or received, each with what became of it per
 *   recipient (the windows' log reads it);
 * - the deliveries this machine owns, to its own agents, until each is delivered or failed: a message never
 *   expires, so a restart must not lose one;
 * - the outbox: messages for another machine's agents not yet handed to that machine;
 * - which roster each local agent was last told (the note);
 * - the file hand-overs: the outbox of messages with a file, in a file of their own (`file-outbox.json`), each with its
 *   message's file header. A release without files reads `state.json`'s outbox and rewrites `state.json` with only the
 *   keys it knows and each message without `file`: in its outbox a file message's text would go alone, and a list
 *   inside `state.json` would be gone after its first save. It never reads this file, so after a downgrade a file
 *   message is not sent, and after an upgrade it goes on, or fails `FILE_EXPIRED` at 7 days (send-file design, call 16);
 * - the file headers of the messages a delivery here still waits for (`file-headers.json`): those deliveries stay in
 *   `state.json`'s local queue, whose messages a release without files saves without `file`, so after an upgrade each
 *   message is given its header back and reaches its agent with its file's line. Kept apart from the hand-overs, which
 *   the service pushes and ends: these are only kept, by the store alone, from the queue at each save.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/secureState.js'
import { inboxPaneKey } from './inbox.js'
import { parseKeysEntry } from './keys.js'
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
   */
  attempt?: { id: string; at?: number; queuedAt?: number; parked?: boolean; parkedAt?: number }
  tries: number
  nextTryAt: number
  at: number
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

/** A file message's header, kept apart while a delivery of it waits here. */
interface HeldHeader { messageId: string; file: FileHeader }

export interface Entry { message: Message; statuses: DeliveryStatus[] }

export interface State {
  history: Entry[]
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

export class MessageStore {
  readonly file: string
  readonly fileOutboxFile: string
  readonly fileHeadersFile: string
  state: State
  /** Each file kept apart from `state.json`, as it is on disk: a save writes one only when what it holds changed, so a
   *  machine that never sent or received a file has neither, and a save of anything else writes `state.json` alone. */
  private readonly apart = new Map<string, string>()
  /** The history by message id, kept with it: every pump looks each waiting delivery's message up. Rebuilt
   *  when the history is replaced as a whole. */
  private index = new Map<string, Entry>()
  private indexed: Entry[] | null = null
  constructor(readonly dir: string) {
    this.file = join(dir, 'state.json')
    this.fileOutboxFile = join(dir, 'file-outbox.json')
    this.fileHeadersFile = join(dir, 'file-headers.json')
    this.state = this.load()
    this.state.fileOutbox = this.loadFileOutbox()
    this.loadFileHeaders()
  }

  private load(): State {
    if (!existsSync(this.file)) return empty()
    let raw: Partial<State>
    try { raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<State> } catch {
      setAside(this.file)
      return empty()
    }
    const history = (Array.isArray(raw.history) ? raw.history : []).flatMap((entry) => {
      const message = parseMessage(entry?.message) ?? parseKeysEntry(entry?.message)
      return message ? [{ message, statuses: Array.isArray(entry.statuses) ? entry.statuses : [] }] : []
    })
    // Written before panes were keyed by their backend, a pane is a bare tmux `%N`: read as that tmux pane's key,
    // so a delivery or a note made then is still the same inbox file, never one put again beside the hook's claim.
    const local = Array.isArray(raw.local) ? raw.local.filter((d) => d && typeof d.key === 'string' && typeof d.pane === 'string') : []
    for (const delivery of local) delivery.pane = inboxPaneKey(delivery.pane)
    const notes = raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes) ? raw.notes : {}
    for (const note of Object.values(notes)) if (note && typeof note.pane === 'string') note.pane = inboxPaneKey(note.pane)
    return {
      history,
      local,
      outbox: Array.isArray(raw.outbox) ? raw.outbox.filter(isOutgoing) : [],
      fileOutbox: [],
      noted: raw.noted && typeof raw.noted === 'object' ? raw.noted : {},
      notes,
    }
  }

  /** A file kept apart from `state.json`, as a list; an unreadable one set aside and read as empty. */
  private readApart<T>(path: string): Array<T | null> {
    if (!existsSync(path)) return []
    let raw: unknown
    try {
      const text = readFileSync(path, 'utf8')
      raw = JSON.parse(text)
      this.apart.set(path, text)
    } catch {
      setAside(path)
      return []
    }
    return Array.isArray(raw) ? raw : []
  }

  private writeApart(path: string, list: unknown[]): void {
    const text = JSON.stringify(list)
    if (text === (this.apart.get(path) ?? '[]')) return
    atomicWriteFile(path, text, 'cache')
    this.apart.set(path, text)
  }

  /** The file hand-overs of messages still in the history, each message given back the header a release without
   *  files took off it. */
  private loadFileOutbox(): FileOutgoing[] {
    return this.readApart<FileOutgoing>(this.fileOutboxFile).flatMap((o) => {
      if (!isOutgoing(o)) return []
      const file = parseFileHeader(o.file), entry = this.entry(o.messageId)
      if (!file || !entry) return []
      entry.message.file ??= file
      return [{ ...o, file }]
    })
  }

  /** Gives each message still in the history the header a release without files took off it. */
  private loadFileHeaders(): void {
    for (const held of this.readApart<Partial<HeldHeader>>(this.fileHeadersFile)) {
      const file = parseFileHeader(held?.file), entry = typeof held?.messageId === 'string' ? this.entry(held.messageId) : undefined
      if (file && entry) entry.message.file ??= file
    }
  }

  /** The header of each file message a delivery here still waits for, once a message: at most `LIMITS.waiting`, the
   *  queue's bound. */
  private heldHeaders(): HeldHeader[] {
    const waiting = new Set(this.state.local.filter((d) => d.state === 'queued').map((d) => d.messageId))
    return [...waiting].flatMap((messageId) => {
      const file = this.entry(messageId)?.message.file
      return file ? [{ messageId, file }] : []
    })
  }

  save(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
    // The files kept apart first: a stop before `state.json` is written leaves a hand-over or a header whose message is
    // not yet kept, which the next load drops; the other order would leave a file message waiting with nothing to send
    // it, or a queued delivery whose header a release without files then takes off for good.
    this.writeApart(this.fileOutboxFile, this.state.fileOutbox)
    this.writeApart(this.fileHeadersFile, this.heldHeaders())
    const { fileOutbox: _apart, ...state } = this.state
    atomicWriteFile(this.file, JSON.stringify(state), 'cache')
  }

  entry(messageId: string): Entry | undefined {
    if (this.indexed !== this.state.history) {
      this.index = new Map(this.state.history.map((e) => [e.message.id, e]))
      this.indexed = this.state.history
    }
    return this.index.get(messageId)
  }

  /** Record a message, once. Keeps each tab's newest `LIMITS.history`, never one still waiting here. */
  record(message: Message): Entry {
    const known = this.entry(message.id)
    if (known) return known
    const entry: Entry = { message, statuses: [] }
    this.state.history.push(entry)
    if (this.indexed === this.state.history) this.index.set(message.id, entry)
    const tab = this.state.history.filter((e) => e.message.tabId === message.tabId)
    const waiting = new Set([...this.state.local.filter((d) => d.state === 'queued').map((d) => d.messageId), ...this.state.outbox.map((o) => o.messageId),
      ...this.state.fileOutbox.map((o) => o.messageId)])
    for (const old of tab.slice(0, Math.max(0, tab.length - LIMITS.history))) {
      if (!waiting.has(old.message.id)) {
        this.state.history.splice(this.state.history.indexOf(old), 1)
        this.index.delete(old.message.id)
      }
    }
    return entry
  }

  /** Set what became of a message for one recipient; true when it changed. */
  status(status: DeliveryStatus): boolean {
    const entry = this.entry(status.messageId)
    if (!entry) return false
    const at = entry.statuses.findIndex((s) => s.machineId === status.machineId && s.agentId === status.agentId)
    const prior = at >= 0 ? entry.statuses[at] : undefined
    // A final state is final: a late "queued" from another machine never undoes a delivery.
    if (prior && prior.state !== 'queued' && status.state === 'queued') return false
    if (prior && prior.state === status.state && prior.via === status.via && prior.reason === status.reason) return false
    if (at >= 0) entry.statuses[at] = status
    else entry.statuses.push(status)
    return true
  }
}
