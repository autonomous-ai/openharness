// A dial host asks each linked computer of the account for its open cards (docs/plans/2026-12-17-notify-across-machines-design.md
// §2): when a dial attaches here, when that computer comes online on the live list, and when one whose cards here closed as
// it was out of reach is heard again. The request is also what wakes that computer's on-demand devices, so its answer can
// take their start. Its cards come back restored, never ringing.

import { ACCOUNT_MACHINES_MAX, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength } from '../lib/log.js'
import { parseNoticeSyncAnswer, ROWS_SKIPPED, type NoticeSyncAnswer } from './noticeFrames.js'

/** At most one sync a minute for each machine, so one that flaps online and offline costs that computer one request a
 *  minute. What came inside it is owed, and sent once it is over. A dial that comes, or a failed sync's first resend, does
 *  not wait for it (NOTICE_SYNCS_MAX). */
export const NOTICE_SYNC_MS = 60_000
/** The most syncs to one machine in any minute, however sent. A dial back (a loose cable, the dial moved) is news there,
 *  so it is told at once; past this, a cable that flaps is owed as the rest. */
const NOTICE_SYNCS_MAX = 3
/** The other computer's core starts its devices on demand for up to 20 s (core/serviceLinks.ts), plus margin. */
export const NOTICE_SYNC_WAIT_MS = 25_000

/** The failures logged by their code. Any other is `error`: another computer's error is never logged as it came. Every
 *  sync's outcome is logged, `ok` too: at most three a minute for each of 16 machines, and a line once a kind hid the real
 *  pair's second failure, a replug's, behind the first (#5597). */
const FAILURE_CODES: ReadonlySet<string> = new Set(['UNSUPPORTED', 'NOT_ALLOWED', 'NOT_LINKED'])

export interface NoticeSyncsDeps {
  /** linkedMachines(list, linked): the account's other computers this one can seal for. */
  machines(): readonly AccountMachine[]
  /** A dial is attached on this computer. */
  dialHere(): boolean
  /** RemoteNotices.held: the ids of [machineId]'s cards shown here, at most 40. */
  held(machineId: string): string[]
  /** RemoteNotices.heldRows: the ids of [machineId]'s own rows shown here, at most 40, apart from its cards', as a
   *  computer older than rows refuses a whole sync naming an id it does not know (#5683). */
  heldRows(machineId: string): string[]
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** RemoteNotices.synced: the answer to the sync asked at [asked], as `now` told it. */
  apply(machineId: string, answer: NoticeSyncAnswer, asked: number): void
  /** This computer's machine id, which the other computer checks against the sealed session's. */
  self(): string
  /** Monotonic milliseconds. */
  now(): number
  log(line: string): void
}

export class NoticeSyncs {
  /** When each machine was asked within the minute, the latest last, at most NOTICE_SYNCS_MAX: no timer, the clock is
   *  compared. A new array each send, so a sync knows whether a later one went (`ask`). */
  private readonly sends = new Map<string, readonly number[]>()
  /** The machines whose last sync failed on the way (no sealed session yet, a timeout), each sent again when it is next
   *  heard from: the real pair's first sync went while their session was being made, and was never sent again (#5597,
   *  the real check). Owed until a sync is answered or refused. The first resend goes at once, as the session that was
   *  being made comes up; a resend that failed (true here) goes no sooner than a minute after the last send, so a
   *  machine that answers but cannot take a sync is asked once a minute at most. So does a coming online inside the
   *  minute, and a dial's attach past NOTICE_SYNCS_MAX (#5597: either was never told). One `lost` goes at once, as a first
   *  resend does. At most the 16 machines synced. */
  private readonly owed = new Map<string, boolean>()

  constructor(private readonly deps: NoticeSyncsDeps) {}

  /** The first dial attached here, none being before (cableFleet.ts): every linked machine is told at once. */
  attached(): void {
    if (!this.deps.dialHere()) return
    for (const m of this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX)) this.sync(m.machineId, NOTICE_SYNCS_MAX)
  }

  /** [machineId] came online on the live list. */
  online(machineId: string): void {
    if (!this.deps.dialHere()) return
    if (this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX).some((m) => m.machineId === machineId)) this.sync(machineId, 1)
  }

  /** [machineId] was out of reach so long that its cards and rows here were closed (RemoteNotices.lost): it is owed a sync
   *  for when it is next heard from, as the list may never say it came online. */
  lost(machineId: string): void {
    if (this.deps.dialHere() && !this.owed.has(machineId)) this.owe(machineId, false)
  }

  /** [machineId] answered under a sealed session (the lane's `alive`): a sync it is owed goes now, inside its minute. */
  alive(machineId: string): void {
    const resent = this.owed.get(machineId)
    if (resent === undefined || !this.deps.dialHere()) return
    if (!this.deps.machines().slice(0, ACCOUNT_MACHINES_MAX).some((m) => m.machineId === machineId)) {
      this.owed.delete(machineId)
      return
    }
    if (this.recent(machineId).length < (resent ? 1 : NOTICE_SYNCS_MAX)) this.send(machineId, true)
  }

  /** Sent now if fewer than [most] went within the minute, else owed. */
  private sync(machineId: string, most: number): void {
    if (this.recent(machineId).length < most) this.send(machineId, false)
    else if (!this.owed.has(machineId)) this.owe(machineId, true)
  }

  private recent(machineId: string): readonly number[] {
    const now = this.deps.now()
    return (this.sends.get(machineId) ?? []).filter((at) => now - at < NOTICE_SYNC_MS)
  }

  /** Counted from the send, whatever comes back. */
  private send(machineId: string, resend: boolean): void {
    const sends = [...this.recent(machineId), this.deps.now()]
    for (const id of this.sends.keys()) if (this.recent(id).length === 0) this.sends.delete(id)
    this.sends.set(machineId, sends)
    this.owed.delete(machineId)
    void this.ask(machineId, resend, sends)
  }

  /** [resend]: whether this is a resend; a failure on the way is owed again either way, a resend's no sooner than its
   *  minute. One that ends after a later one went ([sends] is no longer the latest) is only logged: the later one says
   *  what is owed, and its answer's cards are newer. */
  private async ask(machineId: string, resend: boolean, sends: readonly number[]): Promise<void> {
    const late = (): boolean => (this.sends.get(machineId) ?? sends) !== sends
    const heldRows = this.deps.heldRows(machineId)
    const payload = { kind: 'sync', machineId: this.deps.self(), held: this.deps.held(machineId), heldRows }
    let answer: Record<string, unknown>
    try {
      answer = await this.deps.ask(machineId, payload, NOTICE_SYNC_WAIT_MS)
    } catch (error) {
      if (late()) return this.failed('late')
      const code = codeOrLength(error instanceof Error ? error.message : '')
      // A refusal (an older CLI, not allowed, not linked) is the same at the next answer: only the way is owed again.
      if (!FAILURE_CODES.has(code)) this.owe(machineId, resend)
      return this.failed(FAILURE_CODES.has(code) ? code.toLowerCase() : 'error')
    }
    if (late()) return this.failed('late')
    const read = parseNoticeSyncAnswer(answer, machineId)
    if (!read) return this.failed('unreadable')
    this.deps.log('[device] notice · sync · ok')
    if (read.post.skipped) this.deps.log(ROWS_SKIPPED)
    // Back on a CLI older than rows, that computer posts and closes none: those named to it are gone.
    this.deps.apply(machineId, { ...read, goneRows: read.goneRows ?? heldRows }, sends.at(-1)!)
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
