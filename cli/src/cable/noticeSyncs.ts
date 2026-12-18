// A dial host asks each linked computer of the account for its open cards (docs/plans/2026-12-17-notify-across-machines-design.md
// §2): when a dial attaches here, and when that computer comes online on the live list. The request is also what wakes
// that computer's on-demand devices, so its answer can take their start. Its cards come back restored, never ringing.

import { ACCOUNT_MACHINES_MAX, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength } from '../lib/log.js'
import { parseNoticeSyncAnswer, type NoticeSyncAnswer } from './noticeFrames.js'

/** At most one sync a minute for each machine, so one that flaps online and offline, or a dial plugged in again and
 *  again, costs that computer one request a minute. What came inside it is owed, and sent once it is over. */
export const NOTICE_SYNC_MS = 60_000
/** The other computer's core starts its devices on demand for up to 20 s (core/serviceLinks.ts), plus margin. */
export const NOTICE_SYNC_WAIT_MS = 25_000

/** The failures logged by their code. Any other is `error`: another computer's error is never logged as it came. Every
 *  sync's outcome is logged, `ok` too: at most one a minute for each of 16 machines, and a line once a kind hid the real
 *  pair's second failure, a replug's, behind the first (#5597). */
const FAILURE_CODES: ReadonlySet<string> = new Set(['UNSUPPORTED', 'NOT_ALLOWED', 'NOT_LINKED'])

export interface NoticeSyncsDeps {
  /** linkedMachines(list, linked): the account's other computers this one can seal for. */
  machines(): readonly AccountMachine[]
  /** A dial is attached on this computer. */
  dialHere(): boolean
  /** RemoteNotices.held: the ids of [machineId]'s cards shown here, at most 40. */
  held(machineId: string): string[]
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** RemoteNotices.post(restored), then close(gone). */
  apply(machineId: string, answer: NoticeSyncAnswer): void
  /** This computer's machine id, which the other computer checks against the sealed session's. */
  self(): string
  /** Monotonic milliseconds. */
  now(): number
  log(line: string): void
}

export class NoticeSyncs {
  /** When each machine was last asked, only those asked within the minute: no timer, the clock is compared. */
  private readonly sentAt = new Map<string, number>()
  /** The machines whose last sync failed on the way (no sealed session yet, a timeout), each sent again when it is next
   *  heard from: the real pair's first sync went while their session was being made, and was never sent again (#5597,
   *  the real check). Owed until a sync is answered or refused. The first resend goes at once, as the session that was
   *  being made comes up; a resend that failed (true here) goes no sooner than a minute after the last send, so a
   *  machine that answers but cannot take a sync is asked once a minute at most. So is one whose attach or coming online
   *  fell inside its minute (#5597: a replug then was never told). At most the 16 machines synced. */
  private readonly owed = new Map<string, boolean>()

  constructor(private readonly deps: NoticeSyncsDeps) {}

  /** A dial attached here: every linked machine, each within its own minute. */
  attached(): void {
    if (!this.deps.dialHere()) return
    for (const m of this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX)) this.sync(m.machineId)
  }

  /** [machineId] came online on the live list. */
  online(machineId: string): void {
    if (!this.deps.dialHere()) return
    if (this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX).some((m) => m.machineId === machineId)) this.sync(machineId)
  }

  /** [machineId] answered under a sealed session (the lane's `alive`): a sync it is owed goes now, inside its minute. */
  alive(machineId: string): void {
    const resent = this.owed.get(machineId)
    if (resent === undefined || !this.deps.dialHere()) return
    if (!this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX).some((m) => m.machineId === machineId)) {
      this.owed.delete(machineId)
      return
    }
    const now = this.deps.now()
    const last = this.sentAt.get(machineId)
    if (resent && last !== undefined && now - last < NOTICE_SYNC_MS) return
    this.owed.delete(machineId)
    this.sentAt.set(machineId, now)
    void this.ask(machineId, true)
  }

  private sync(machineId: string): void {
    const now = this.deps.now()
    const last = this.sentAt.get(machineId)
    if (last !== undefined && now - last < NOTICE_SYNC_MS) {
      if (!this.owed.has(machineId)) this.owe(machineId, true)
      return
    }
    // Counted from the send, whatever comes back, so a failed sync is not tried again before its minute.
    for (const [id, at] of this.sentAt) if (now - at >= NOTICE_SYNC_MS) this.sentAt.delete(id)
    this.sentAt.set(machineId, now)
    this.owed.delete(machineId)
    void this.ask(machineId, false)
  }

  /** [resend]: whether this is a resend; a failure on the way is owed again either way, a resend's no sooner than its
   *  minute. */
  private async ask(machineId: string, resend: boolean): Promise<void> {
    const payload = { kind: 'sync', machineId: this.deps.self(), held: this.deps.held(machineId) }
    let answer: Record<string, unknown>
    try {
      answer = await this.deps.ask(machineId, payload, NOTICE_SYNC_WAIT_MS)
    } catch (error) {
      const code = codeOrLength(error instanceof Error ? error.message : '')
      // A refusal (an older CLI, not allowed, not linked) is the same at the next answer: only the way is owed again.
      if (!FAILURE_CODES.has(code)) this.owe(machineId, resend)
      return this.failed(FAILURE_CODES.has(code) ? code.toLowerCase() : 'error')
    }
    const read = parseNoticeSyncAnswer(answer, machineId)
    if (!read) return this.failed('unreadable')
    this.deps.log('[device] notice · sync · ok')
    this.deps.apply(machineId, read)
  }

  private owe(machineId: string, resend: boolean): void {
    this.owed.delete(machineId)
    this.owed.set(machineId, resend)
    // The oldest goes first past the account's linked machines: one that left them is not heard from again.
    if (this.owed.size > ACCOUNT_MACHINES_MAX) this.owed.delete(this.owed.keys().next().value!)
  }

  private failed(kind: string): void {
    this.deps.log(`[device] notice · sync · ${kind}`)
  }
}
