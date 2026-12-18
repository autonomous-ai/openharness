// A dial host asks each linked computer of the account for its open cards (docs/plans/2026-12-17-notify-across-machines-design.md
// §2): when a dial attaches here, and when that computer comes online on the live list. The request is also what wakes
// that computer's on-demand devices, so its answer can take their start. Its cards come back restored, never ringing.

import { ACCOUNT_MACHINES_MAX, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength } from '../lib/log.js'
import { parseNoticeSyncAnswer, type NoticeSyncAnswer } from './noticeFrames.js'

/** At most one sync a minute for each machine, so one that flaps online and offline, or a dial plugged in again and
 *  again, costs that computer one request a minute. */
export const NOTICE_SYNC_MS = 60_000
/** The other computer's core starts its devices on demand for up to 20 s (core/serviceLinks.ts), plus margin. */
export const NOTICE_SYNC_WAIT_MS = 25_000

/** The failures logged by their code. Any other is `error`: another computer's error is never logged as it came. */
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
  private readonly logged = new Set<string>()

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

  private sync(machineId: string): void {
    const now = this.deps.now()
    const last = this.sentAt.get(machineId)
    if (last !== undefined && now - last < NOTICE_SYNC_MS) return
    // Counted from the send, whatever comes back, so a failed sync is not tried again before its minute.
    for (const [id, at] of this.sentAt) if (now - at >= NOTICE_SYNC_MS) this.sentAt.delete(id)
    this.sentAt.set(machineId, now)
    void this.ask(machineId)
  }

  private async ask(machineId: string): Promise<void> {
    const payload = { kind: 'sync', machineId: this.deps.self(), held: this.deps.held(machineId) }
    let answer: Record<string, unknown>
    try {
      answer = await this.deps.ask(machineId, payload, NOTICE_SYNC_WAIT_MS)
    } catch (error) {
      const code = codeOrLength(error instanceof Error ? error.message : '')
      return this.failed(FAILURE_CODES.has(code) ? code.toLowerCase() : 'error')
    }
    const read = parseNoticeSyncAnswer(answer, machineId)
    if (!read) return this.failed('unreadable')
    this.deps.apply(machineId, read)
  }

  /** Once for each kind: a flapping machine's failures would fill the log. */
  private failed(kind: string): void {
    if (this.logged.has(kind)) return
    this.logged.add(kind)
    this.deps.log(`[device] notice · sync · ${kind}`)
  }
}
