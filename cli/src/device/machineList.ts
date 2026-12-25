// The owner's machines, and which of them is this computer.
//
// A REST read, not a socket subscription — and that is the point. `GET /api/machines` is already proxied
// by this daemon with its own SSO session (cli.ts `proxyBackend`), which is exactly what the desktop app
// consumes; reusing it means the dial's wheel and the app's machine list cannot disagree, and it means the
// wheel exists before any lane to another machine does.
//
// The cache is SYNCHRONOUS to read. The cable session ticks every second and must never await a network
// call to decide whether to redraw a list that has not changed.
import { join } from 'node:path'

import { env } from '../config/env.js'
import { atomicWriteFile, jsonObject, probeState, readState } from '../lib/secureState.js'
import type { FleetMachine } from '../cable/machineFleet.js'
import { errorKind } from '../lib/log.js'

/** What `GET /api/machines` returns per row (MachineService.toOwner). Only the fields the dial uses. */
interface OwnerMachine {
  machineId?: unknown
  computerId?: unknown
  name?: unknown
  hostname?: unknown
  status?: unknown
  authMode?: unknown
  dial?: unknown
}

/** A fleet row plus the flag the wheel needs; `local` is derived here and nowhere else. `dial`: a dial is attached on
 *  that machine now, as the backend says of the owner's own rows (#5597). */
export type ListedMachine = FleetMachine & { local: boolean; dial?: true }

/**
 * Compare two computer ids the way the backend stores them.
 *
 * BOTH sides must be normalized and it is not defensive padding: this CLI mints a dashed `randomUUID()`
 * while the backend de-dashes and lowercases before storing, so a raw `===` never matches and every
 * machine — including this computer's own — reads as remote.
 */
export function sameComputer(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase().replace(/-/g, '')
  const na = norm(a)
  return na.length > 0 && na === norm(b)
}

export type MachineSource = 'backend' | 'local' | 'signed-out'

/** How long an UNCHANGED list may go without a rewrite — see `saveCache`. Matches the refresh poll. */
const REWRITE_UNCHANGED_AFTER_MS = 60_000

/** Where the cache lives. Exported so sign-out can delete exactly the file this class writes. */
export function machineListCachePath(dataDir = env.ADAPTER_DATA_DIR): string {
  return join(dataDir, 'machines.json')
}

function stateOf(status: unknown): FleetMachine['state'] {
  // `toOwner.status` is resolved live for computer-backed machines (`applyRemoteStatus`), so it is a real
  // presence signal for exactly the machines where presence is a question.
  if (status === 'running') return 'ready'
  if (status === 'stopped' || status === 'offline') return 'offline'
  return 'unknown'
}

/** The rows of a `GET /api/machines` body, null when it has none. */
function rowsOf(body: Record<string, unknown>): OwnerMachine[] | null {
  const raw = body?.machines ?? (body?.data as Record<string, unknown> | undefined)?.machines
  return Array.isArray(raw) ? raw as OwnerMachine[] : null
}

export { withStaleMarker } from '../lib/machineListReply.js'

export class MachineListCache {
  private machines: ListedMachine[] = []
  private source: MachineSource = 'local'
  private readonly path: string
  // The last SUCCESSFUL `GET /api/machines` body, kept verbatim. The dial only needs `ListedMachine`, but
  // the desktop app reads the raw backend row (computerId, hostname, …) straight off this endpoint, so a
  // fallback that served the lossy projection would silently change the wire shape. Keeping the original
  // is what lets `onMachinesList` answer from cache during an outage without the app noticing a difference.
  private lastBody: Record<string, unknown> | null = null
  private fetchedAt = 0
  private bodyOwner: string | null = null
  /** The CONTENT `saveCache` last wrote (timestamp excluded), so an unchanged list costs no disk write. */
  private lastWrittenContent = ''
  private lastWrittenAt = 0
  private readonly listeners = new Set<(body: Record<string, unknown> | null) => void>()
  private readonly dialListeners = new Set<() => void>()
  private readonly onlineListeners = new Set<(machineId: string, was: FleetMachine['state']) => void>()
  /** The rows with `dial`, as last told: a list that says the same again tells nobody. */
  private dialSet = ''
  /** The read in flight, which every refresh meanwhile shares. */
  private reading: Promise<{ status: number; body: Record<string, unknown> } | null> | null = null

  constructor(
    private readonly fetchMachines: () => Promise<{ status: number; body: Record<string, unknown> }>,
    private readonly localComputerId: () => string,
    private readonly log: (line: string) => void,
    dataDir = env.ADAPTER_DATA_DIR,
    /** The machine row this session belongs to. A machine row is per (user, computer), so it is the one
     *  local fact that tells two ACCOUNTS on this computer apart — see `lastResponse`. */
    private readonly owner: () => string | null = () => null,
    /** Whether it writes `machines.json`. The gateway's list does; the devices' own copy reads the file at
     *  start, to draw the wheel offline, and leaves writing it to the gateway, so one file has one writer. */
    private readonly persist = true,
  ) {
    this.path = machineListCachePath(dataDir)
    this.loadCache()
    this.dialSet = this.dials()
  }

  /**
   * Be told of every list this cache takes as known-good (its body, as the backend answered it), and of a
   * sign-out (null). For readers that keep their own history of it — which of the owner's computers have
   * been reading offline, and for how long (`lib/gridPresence.ts`).
   */
  listen(listener: (body: Record<string, unknown> | null) => void): void {
    this.listeners.add(listener)
  }

  private tell(body: Record<string, unknown> | null): void {
    for (const listener of this.listeners) {
      try { listener(body) } catch { /* a listener's failure is its own */ }
    }
  }

  /** Be told each time the set of rows with a dial changes, by a read or by a live row. Returns the unsubscribe. */
  onDial(listener: () => void): () => void {
    this.dialListeners.add(listener)
    return () => { this.dialListeners.delete(listener) }
  }

  /** Be told of a machine the live list shows come up (any state but `ready`, then `ready`), and the state it had:
   *  `offline` too when none was known (a start, a failed read) and the last list read says so. A read never tells it: a
   *  REST snapshot is no edge. Returns the unsubscribe. */
  onOnline(listener: (machineId: string, was: FleetMachine['state']) => void): () => void {
    this.onlineListeners.add(listener)
    return () => { this.onlineListeners.delete(listener) }
  }

  private dials(): string {
    return this.machines.filter((m) => m.dial).map((m) => m.machineId).sort().join('\n')
  }

  private tellDial(): void {
    const next = this.dials()
    if (next === this.dialSet) return
    this.dialSet = next
    for (const listener of this.dialListeners) {
      try { listener() } catch { /* a listener's failure is its own */ }
    }
  }

  /** Synchronous by contract — see the file header. */
  list(): { machines: ListedMachine[]; source: MachineSource } {
    return { machines: this.machines, source: this.source }
  }

  find(machineId: string): ListedMachine | undefined {
    return this.machines.find((m) => m.machineId === machineId)
  }

  /**
   * The last known-good response body and when it was read, or null if there is none to serve.
   *
   * Withheld unless it provably belongs to the session asking for it. `harness logout` deletes this file,
   * but a session can also be replaced in place (sign in as someone else without logging out), and
   * answering THAT with the previous account's machines would be a straight disclosure. Both ids must be
   * present and equal: a cache with no stamp — written by a daemon older than this check — is not served.
   */
  lastResponse(): { body: Record<string, unknown>; fetchedAt: number } | null {
    if (!this.lastBody) return null
    const mine = this.owner()
    if (!mine || !this.bodyOwner || this.bodyOwner !== mine) return null
    return { body: this.lastBody, fetchedAt: this.fetchedAt }
  }

  /**
   * Re-read the list.
   *
   * Never throws. A daemon that cannot reach the backend still has one machine that works perfectly — the
   * one on the other end of the cable — so an outage downgrades `source` and keeps the last known rows
   * rather than emptying the wheel.
   *
   * `maxAgeMs`: a list this session read that recently is answered as it is (spec 2026-11-02-poll-cost Part 4.4: the
   * fleet's own refresh, every daemon with a dial reading every minute). None, the default, always reads: a window that
   * re-reads after a rename or `machines_changed` must see it. Either way a read already in flight is shared.
   */
  async refresh(options: { maxAgeMs?: number } = {}): Promise<{ status: number; body: Record<string, unknown> } | null> {
    const asked = Date.now()
    const age = asked - this.fetchedAt
    // Under 0, the clock was set back since: read again.
    if (this.source === 'backend' && this.lastBody && this.bodyOwner === this.owner() && age >= 0 && age < (options.maxAgeMs ?? 0)) {
      return { status: 200, body: this.lastBody }
    }
    // A read that must be fresh (no maxAgeMs: after a rename or `machines_changed`) never takes one that began before it was
    // asked for, which may hold the old list (final review); it waits for that one and reads again.
    // Not `<`: the clock may have been set back meanwhile. One that began this very millisecond is shared.
    if (this.reading && !options.maxAgeMs && this.readingSince !== asked) await this.reading.catch(() => null)
    if (!this.reading) {
      this.readingSince = Date.now()
      this.reading = this.read().finally(() => { this.reading = null })
    }
    return this.reading
  }
  /** When the read in flight began. */
  private readingSince = 0

  private async read(): Promise<{ status: number; body: Record<string, unknown> } | null> {
    const owner = this.owner()
    let res: { status: number; body: Record<string, unknown> }
    try {
      res = await this.fetchMachines()
    } catch (err) {
      this.degrade(`unreachable (${errorKind(err)})`)
      return null
    }
    // A sign-in changed while the request was in flight: its response belongs to the old account.
    if (owner !== this.owner()) return null
    if (res.status === 401 || res.status === 403) this.signedOut()
    else if (res.status >= 400) this.degrade(`HTTP ${res.status}`)
    else if (!this.adopt(res.body)) this.degrade('no machines in the response')
    // What was read, as it was read: the devices' own copy of the list reads it from the core's.
    return res
  }

  /**
   * Take a body that a `GET /api/machines` just returned as the new known-good list.
   *
   * Split out of `refresh()` so the proxy handler can hand over the response it already has instead of
   * spending a second round trip to tell this cache the same thing.
   *
   * Returns false when the body carries no machine array — the caller decides whether that is a degrade
   * (a real read that came back wrong) or simply not its business.
   */
  adopt(body: Record<string, unknown>): boolean {
    const rows = rowsOf(body)
    if (!rows) return false

    const mine = this.localComputerId()
    this.machines = rows.map((r) => this.toListed(r, mine)).filter((m) => m.machineId)
    this.source = 'backend'
    this.lastBody = body
    this.bodyOwner = this.owner()
    this.fetchedAt = Date.now()
    this.saveCache()
    this.tell(body)
    this.tellDial()
    return true
  }

  /** Whether the last list read shows [machineId] offline. Its owner is not checked, unlike in `lastResponse`: nothing
   *  of it is shown, it only decides on one more read, for a machine this session's own lane has just named. */
  private readOffline(machineId: string): boolean {
    return !!this.lastBody && !!rowsOf(this.lastBody)?.some((r) => r.machineId === machineId && stateOf(r.status) === 'offline')
  }

  private toListed(r: OwnerMachine, mine: string): ListedMachine {
    const machineId = typeof r.machineId === 'string' ? r.machineId : ''
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim()
      : typeof r.hostname === 'string' && r.hostname.trim() ? r.hostname.trim()
        : `machine-${machineId.slice(0, 6)}`
    const authMode = r.authMode === 'managed' || r.authMode === 'remote' || r.authMode === 'provider' ? r.authMode : 'self'
    return {
      machineId,
      name,
      state: stateOf(r.status),
      authMode,
      // Derived, never declared — the same rule the desktop app follows.
      local: sameComputer(typeof r.computerId === 'string' ? r.computerId : '', mine),
      // Only `true` counts: a backend older than the flag sends none, which reads as no dial.
      ...(r.dial === true ? { dial: true as const } : {}),
    }
  }

  /**
   * Overlay live presence from a `machines_status` frame.
   *
   * The REST list is a SNAPSHOT — it is re-read on a timer, so on its own a machine that just came up
   * stays grey for up to a minute. This is the stream that fixes that, and it is why the socket is worth
   * holding while the dial is plugged in.
   *
   * Presence, and `dial` where a row says it: the name, the auth mode and which row is local all keep coming
   * from REST, which is the source that knows them. The full list's rows carry `dial`; a single `node_status`
   * row does not, and leaves it as it was. Returns true when presence actually changed, so the caller can push
   * a wheel that differs and stay silent about one that does not (the wheel draws no dial).
   */
  applyLive(rows: Array<{ machineId?: unknown; online?: unknown; dial?: unknown }>): boolean {
    let changed = false
    let unknown = false
    const cameOnline: Array<[string, FleetMachine['state']]> = []
    for (const r of rows) {
      const id = typeof r.machineId === 'string' ? r.machineId : ''
      if (!id) continue
      const row = this.machines.find((m) => m.machineId === id)
      if (!row) { unknown = true; continue }
      const next = r.online === true ? 'ready' : 'offline'
      if (row.state !== next) {
        if (next === 'ready') cameOnline.push([id, row.state === 'unknown' && this.readOffline(id) ? 'offline' : row.state])
        row.state = next
        changed = true
      }
      // A read in flight may have begun before that dial came, and would undo it: read again after it (#5597). Whatever the
      // row says: it may never have heard that the dial was out.
      if (r.dial === true && this.reading) unknown = true
      if (r.dial === true) row.dial = true
      else if (r.dial === false) delete row.dial
    }
    this.tellDial()
    for (const [id, was] of cameOnline) {
      for (const listener of this.onlineListeners) {
        try { listener(id, was) } catch { /* a listener's failure is its own */ }
      }
    }
    // A machine nobody has heard of means the account gained one since the last read. Go and find out
    // what it is called rather than inventing a row from a presence frame.
    if (unknown) void this.refresh()
    return changed
  }

  /** The list is stale but not wrong: keep the rows, stop claiming they are live. */
  private degrade(why: string): void {
    if (this.source !== 'local') this.log(`machines: ${why} — showing the last known list`)
    this.source = 'local'
    for (const m of this.machines) m.state = 'unknown'
  }

  signedOut(): void {
    if (this.source !== 'signed-out') this.log('machines: not signed in')
    this.source = 'signed-out'
    this.machines = []
    // Drop the body as well: a signed-out session must never be answered from a previous user's list.
    this.lastBody = null
    this.bodyOwner = null
    this.fetchedAt = 0
    this.saveCache()
    this.tell(null)
    this.tellDial()
  }

  /** So a daemon that starts offline still draws the list the user saw last time. */
  private loadCache(): void {
    // No cache yet, or one set aside as unreadable: an empty wheel plus the local row is correct. A copy that never
    // writes the file leaves a torn one where it is (probeState): its writer sets it aside as it reads it.
    const read = this.persist ? readState(this.path, 'cache', jsonObject) : probeState(this.path, jsonObject)
    if (read.state !== 'ok') return
    const parsed = read.value as {
      machines?: ListedMachine[]
      body?: Record<string, unknown>
      fetchedAt?: number
      bodyOwner?: string
    }
    if (Array.isArray(parsed.machines)) {
      this.machines = parsed.machines.map((m) => ({ ...m, state: 'unknown' as const }))
    }
    // `body`/`fetchedAt` arrived after this file already existed in the wild, so a cache written by an
    // older daemon has rows but no body. Rows still draw the wheel; the proxy fallback simply has
    // nothing to serve until the next successful read fills it in.
    if (parsed.body && typeof parsed.body === 'object') {
      this.lastBody = parsed.body
      this.fetchedAt = typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0
      this.bodyOwner = typeof parsed.bodyOwner === 'string' ? parsed.bodyOwner : null
    }
  }

  private saveCache(): void {
    if (!this.persist) return
    // `adopt` now runs on every local `/api/machines` too, not just the 60s poll, and this is a
    // synchronous write on the event loop of a daemon that is streaming terminals. An unchanged list is
    // the common case, so skip those. `fetchedAt` is deliberately NOT part of the comparison — it moves
    // on every read and would defeat the check entirely — but it must not drift arbitrarily either,
    // since it is what `staleSince` reports after a restart, so an unchanged list is still rewritten
    // once a minute (the poll's own cadence).
    const content = JSON.stringify({
      machines: this.machines,
      body: this.lastBody,
      bodyOwner: this.bodyOwner,
    })
    const now = Date.now()
    if (content === this.lastWrittenContent && now - this.lastWrittenAt < REWRITE_UNCHANGED_AFTER_MS) return
    try {
      atomicWriteFile(this.path, JSON.stringify({ ...JSON.parse(content), fetchedAt: this.fetchedAt }), 'cache')
      this.lastWrittenContent = content
      this.lastWrittenAt = now
    } catch { /* best effort */ }
  }
}
