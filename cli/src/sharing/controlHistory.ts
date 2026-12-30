import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, probeState, readState } from '../lib/secureState.js'

const END = ['taken', 'released', 'disconnected', 'removed', 'expired', 'owner offline'] as const
export type ControlEnd = typeof END[number]
/** One stretch a write guest held control of the owner's pane: no input, no byte counts. `by` names who took it. */
export interface ControlSpan { at: number; until: number | null; end: ControlEnd | null; by?: string }
export const HISTORY_SPANS = 100, HISTORY_KEEP_MS = 30 * 86_400_000
/** Since when a guest can be given control (#5035). */
const SINCE = Date.UTC(2026, 11, 10)
/** Its file, in the data folder. */
export const CONTROL_HISTORY_FILE = 'harness-share-control.json'

const spanSchema = z.object({
  at: z.number(), until: z.number().nullable(),
  // An end a later version saved that this one does not know reads as disconnected, so the file stays readable.
  end: z.enum(END).nullable().catch('disconnected'), by: z.string().optional(),
})
const fileSchema = z.object({
  version: z.literal(1),
  invitations: z.record(z.string(), z.object({ spans: z.array(spanSchema), endedAt: z.number().nullable() })),
})
const parsed = (text: string) => fileSchema.parse(JSON.parse(text))
/** Spans newest first; `endedAt`: when its invitation was removed or expired, null while it lives. */
interface Invitation { spans: ControlSpan[]; endedAt: number | null }

/** A span left open was cut off: by Share stopping, or by the same guest taking control again. */
const closed = (span: ControlSpan, at: number): ControlSpan =>
  span.until === null ? { ...span, until: at, end: 'disconnected' } : span

/**
 * Every hold in the history, for a process that only reads it (chief/decide/collect.ts). As the file stands, an open one too: nothing is written or
 * moved, as Share may be at it. A full list has dropped its oldest, so all the time before it is told as one. Null: it cannot be read, or could not in the
 * time that it keeps a history for, when Share put it aside and began anew.
 */
export function controlHolds(path: string, now = Date.now()): ControlSpan[] | null {
  const read = probeState(path, parsed), aside = statSync(`${path}.unreadable`, { throwIfNoEntry: false })
  if (read.state === 'unreadable' || (aside && now - aside.mtimeMs < HISTORY_KEEP_MS)) return null
  return read.state === 'missing' ? [] : Object.values(read.value.invitations).flatMap(({ spans }): ControlSpan[] =>
    spans.length < HISTORY_SPANS ? spans : [...spans, { at: SINCE, until: spans.at(-1)!.at, end: null }])
}

/**
 * Who held control of a shared harness and how each hold ended, per invitation, for its owner alone. A record, not an
 * authority: a file that cannot be parsed is set aside and the history starts empty, and a write that fails is logged
 * and tried again, whole, at the next change, so control itself never waits on this file.
 */
export class ControlHistoryStore {
  private readonly invitations = new Map<string, Invitation>()
  /** The file could not be read (EIO, EACCES, EMFILE): this run keeps its history in memory and writes nothing over
   *  it, as a transient failure would otherwise cost every invitation its 30 days. */
  private readonly unread: boolean

  constructor(private readonly path: string, private readonly now = () => Date.now()) {
    const read = readState(path, 'cache', parsed)
    this.unread = read.state === 'unreadable'
    if (read.state !== 'ok') return
    const at = now()
    const saved = Object.entries(read.value.invitations)
    for (const [id, { spans, endedAt }] of saved) {
      this.invitations.set(id, { spans: spans.map(s => closed(s, at)), endedAt })
    }
    // Written now: another restart before the next change must not move the end of the span it cut off.
    if (saved.some(([, { spans }]) => spans.some(s => s.until === null))) this.save()
  }

  private save(): void {
    if (this.unread) return
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      atomicWriteJson(this.path, { version: 1, invitations: Object.fromEntries(this.invitations) }, 'cache')
    } catch (error) {
      console.warn(`[share] the control history could not be saved (${errorKind(error)})`)
    }
  }

  began(invitationId: string): void {
    const at = this.now(), held = this.invitations.get(invitationId)
    const spans = [{ at, until: null, end: null }, ...(held?.spans ?? []).map(s => closed(s, at))]
    this.invitations.set(invitationId, { spans: spans.slice(0, HISTORY_SPANS), endedAt: held?.endedAt ?? null })
    this.save()
  }

  ended(invitationId: string, end: ControlEnd, by?: string): void {
    const spans = this.invitations.get(invitationId)?.spans
    if (spans?.[0]?.until !== null) return
    spans[0] = { ...spans[0], until: this.now(), end, ...(by === undefined ? {} : { by }) }
    this.save()
  }

  spans(invitationId: string): ControlSpan[] {
    return (this.invitations.get(invitationId)?.spans ?? []).map(s => ({ ...s }))
  }

  has(invitationId: string): boolean {
    return this.invitations.has(invitationId)
  }

  /** The invitations it holds a history for, so its owner can end one whose invitation is gone. */
  ids(): string[] {
    return [...this.invitations.keys()]
  }

  /** Its 30 days count from the first end: a revoke after an expiry does not move it. An invitation no guest ever took
   *  control under has no history, and none is made for it. */
  invitationEnded(invitationId: string, at: number): void {
    const held = this.invitations.get(invitationId)
    if (!held || (held.endedAt !== null && held.endedAt <= at)) return
    held.endedAt = at
    this.save()
  }

  /** The same invitation given again before its history was dropped: the history goes on. */
  invitationRenewed(invitationId: string): void {
    const held = this.invitations.get(invitationId)
    if (!held || held.endedAt === null) return
    held.endedAt = null
    this.save()
  }

  prune(): void {
    const before = this.invitations.size
    for (const [id, { endedAt }] of this.invitations) {
      if (endedAt !== null && this.now() - endedAt > HISTORY_KEEP_MS) this.invitations.delete(id)
    }
    if (this.invitations.size < before) this.save()
  }
}
