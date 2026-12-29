// How often the devices ring a wait or a failed turn, from which source, of which kind, and how many of them cleared on
// their own within 5 s (docs/plans/2026-12-16-passing-states-capacity-design.md, Part 1). One short record per ring,
// in memory, adds its fixed names to the dial's day counts as it settles. An agent id or a wait's key lives only in the
// two bounded maps here, never in a name: the sink's file is read and sent by the gateway.
//
// A wait's clear is decided at the end of the task that closed it, not at the close: a hook's needs-input ends inside
// the same hook event that carries the person's prompt, and `ObservedSource.ingest` emits the close before the devices
// know the prompt's source. Deciding a turn later lets that prompt mark the wait acted first.

import type { DialRingFailedKind, DialRingFailedSource, DialRingWaitSource, DialUsageSink } from '../lib/dialUsageContract.js'
import { QUOTA_TEXT_MAX, quotaStop } from './quotaStop.js'

/** A state gone this soon after its ring, with nothing of the person between, cleared on its own. */
export const RING_CLEAR_MS = 5_000
/** A failed turn's record waits this long for its kind: a quota report can come after the turn's error (#5343). */
export const RING_SETTLE_MS = 30_000
/** Records of each kind, as the devices' other per-agent records. */
export const RINGS_KEPT = 64

/** The outside sources a failed turn rings from, as the devices tell them. */
export interface OutsideRing { source: 'hook' | 'herdr_core' | 'listing' | 'rollout'; present: boolean }

export interface RingCountsDeps {
  sink: Pick<DialUsageSink, 'add'>
  now(): number // monotonic ms
  after(ms: number, run: () => void): () => void
}

export interface RingCounts {
  waitRang(key: string, agentId: string, source: DialRingWaitSource, present: boolean): void
  waitClosed(key: string): void
  failedRang(agentId: string, source: DialRingFailedSource, kind: DialRingFailedKind, present: boolean): void
  failedKind(agentId: string, kind: DialRingFailedKind): void
  turnStarted(agentId: string, byPerson: boolean): void
  errorLeft(agentId: string): void
  acted(agentId: string): void
  moved(from: string, agentId: string): void
  left(agentId: string): void
  stop(): void
}

interface WaitRecord {
  agentId: string
  source: DialRingWaitSource
  at: number
  acted: boolean
  /** When its source closed it; its clear is decided at the end of that task. */
  closedAt?: number
  cancel: () => void
}

interface FailedRecord {
  source: DialRingFailedSource
  kind: DialRingFailedKind
  at: number
  acted: boolean
  cleared?: boolean
  cancel: () => void
}

const STRENGTH: Record<DialRingFailedKind, number> = { other: 0, capacity: 1, quota: 2 }
const stronger = (a: DialRingFailedKind, b: DialRingFailedKind): DialRingFailedKind => STRENGTH[b] > STRENGTH[a] ? b : a

export function createRingCounts({ sink, now, after }: RingCountsDeps): RingCounts {
  // Insertion order is ring order, so the first entry is the oldest.
  const waits = new Map<string, WaitRecord>()
  const failed = new Map<string, FailedRecord>()
  let stopped = false

  const within = (from: number, to: number): boolean => to - from < RING_CLEAR_MS

  const settleWait = (key: string, cleared: boolean): void => {
    const record = waits.get(key)
    if (!record) return
    waits.delete(key)
    record.cancel()
    sink.add(`dial_ring_wait_${record.source}`)
    if (cleared) sink.add(`dial_ring_wait_${record.source}_cleared_5s`)
    sink.add('dial_ring_installation_days')
  }

  const settleFailed = (agentId: string): void => {
    const record = failed.get(agentId)
    if (!record) return
    failed.delete(agentId)
    record.cancel()
    sink.add(`dial_ring_failed_${record.source}`)
    if (record.cleared) sink.add(`dial_ring_failed_${record.source}_cleared_5s`)
    sink.add(`dial_ring_failed_kind_${record.kind}`)
    sink.add('dial_ring_installation_days')
  }

  /** A close that came in time, with nothing of the person before it or in its task. */
  const closedClear = (record: WaitRecord): boolean =>
    record.closedAt !== undefined && !record.acted && within(record.at, record.closedAt)

  /** A failed turn's state ended now: cleared unless the person acted, it came late or it was decided already. */
  const decideFailed = (record: FailedRecord): void => {
    record.cleared ??= !record.acted && within(record.at, now())
  }

  const acted = (agentId: string): void => {
    for (const record of waits.values()) if (record.agentId === agentId) record.acted = true
    const record = failed.get(agentId)
    if (record && record.cleared === undefined) record.acted = true
  }

  return {
    waitRang(key, agentId, source, present) {
      const held = waits.get(key)
      if (stopped || (held && held.closedAt === undefined)) return
      // Its source closed it and asked again before the close was decided (a hook wait is keyed by its agent): that one
      // counts as it stands, and this is a ring of its own.
      if (held) settleWait(key, closedClear(held))
      if (waits.size >= RINGS_KEPT) settleWait(waits.keys().next().value!, false)
      const cancel = after(RING_CLEAR_MS, () => settleWait(key, false))
      waits.set(key, { agentId, source, at: now(), acted: present, cancel })
    },
    waitClosed(key) {
      const record = waits.get(key)
      if (stopped || !record || record.closedAt !== undefined) return
      record.closedAt = now()
      record.cancel()
      record.cancel = after(0, () => settleWait(key, closedClear(record)))
    },
    failedRang(agentId, source, kind, present) {
      if (stopped) return
      const open = failed.get(agentId)
      if (open) {
        // The same turn told again (its error, then its quota row): one ring, named by its strongest cause.
        open.kind = stronger(open.kind, kind)
        if (present && open.cleared === undefined) open.acted = true
        return
      }
      if (failed.size >= RINGS_KEPT) settleFailed(failed.keys().next().value!)
      const cancel = after(RING_SETTLE_MS, () => settleFailed(agentId))
      failed.set(agentId, { source, kind, at: now(), acted: present, cancel })
    },
    failedKind(agentId, kind) {
      const record = failed.get(agentId)
      if (!stopped && record) record.kind = stronger(record.kind, kind)
    },
    turnStarted(agentId, byPerson) {
      if (stopped) return
      if (byPerson) acted(agentId)
      const record = failed.get(agentId)
      if (!record) return
      decideFailed(record)
      settleFailed(agentId)
    },
    errorLeft(agentId) {
      const record = failed.get(agentId)
      if (!stopped && record) decideFailed(record)
    },
    acted(agentId) {
      if (!stopped) acted(agentId)
    },
    // That agent has another id here from now: another computer's, once the fleet placed it (remoteNotices.ts placed).
    moved(from, agentId) {
      for (const record of waits.values()) if (record.agentId === from) record.agentId = agentId
    },
    left(agentId) {
      if (stopped) return
      // Gone is not cleared: an agent that leaves did ring (decided question 2). A failed turn's clear decided before
      // it left stands.
      for (const [key, record] of waits) if (record.agentId === agentId) settleWait(key, false)
      settleFailed(agentId)
    },
    stop() {
      if (stopped) return
      for (const [key, record] of waits) settleWait(key, closedClear(record))
      for (const agentId of failed.keys()) settleFailed(agentId)
      stopped = true
    },
  }
}

const CAPACITY = 'Selected model is at capacity'

/** A failed turn's kind from its words: anchored and bounded as `quotaStop` is, so an answer quoting either sentence
 *  is neither. The capacity sentence is codex-rs protocol/src/error.rs's, the #5343 fixture row. */
export function failedKindOf(text: string, now: number): DialRingFailedKind {
  if (quotaStop(text, now)) return 'quota'
  const said = text.trim()
  return said.length <= QUOTA_TEXT_MAX && said.startsWith(CAPACITY) ? 'capacity' : 'other'
}

/** Another computer's card (it carries its machine) or a cloud agent (`cloud_`, as lib/cloudAgents.ts names it). */
export function ringRemote(agentId: string, machineId?: string): boolean {
  return machineId !== undefined || agentId.startsWith('cloud_')
}
