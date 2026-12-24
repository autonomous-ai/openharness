/**
 * The pane writer lock, and the Wi-Fi device's queued turns behind it: one writer at a time into an
 * agent's pane, whoever is writing (a device's turn, a window's message, a team's), and a device turn
 * held until the pane can take it.
 *
 * The core's, not the device's: every write the core makes into a pane takes this lock (core/input.ts),
 * so it has to be where the writes are. It lived beside the Wi-Fi device (lib/autonomous-device/input.ts)
 * until the devices moved into a process of their own (docs/design/2026-10-06-core-boundary-next.md,
 * step 9): a lock that every pane write waits on cannot sit on the far side of a process boundary.
 */
import { createHash } from 'node:crypto'
import type { RegisteredSession } from '../lib/registry.js'
import { behindLeft, BOX_NOT_EMPTY, LEFT_UNREAD, LEFT_UNREADABLE, leftUnreadable, PANE_WAIT_MAX_MS, STOPPED_FIRST, type LeftEnd, type SessionInputDelivery, type Typing } from '../lib/sessionInput.js'
import type { LiveEvent } from '../engines/kit/events.js'
import { isMessageHold } from '../lib/messageHolds.js'
import { enterWithheldReason, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalEnterWithheld, type ProcessIdentity, type TerminalActionResult } from '../lib/terminalTypes.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import type { SubmissionPolicy } from '../engines/facets/submission.js'
const VERIFY_MS = 1500
const TTL_MS = 5 * 60_000
export interface DeviceInputStatus {
  sessionId: string
  deliveryId: string
  mode: 'direct' | 'steering' | 'native_queue' | 'native_input' | 'daemon_queue'
  phase: 'waiting_for_writer' | 'waiting_for_user' | 'waiting_for_turn' | 'submitted' | 'accepted' | 'unconfirmed'
}
interface Input {
  deliveryId: string
  content: string
  fingerprint: string
  expires: number
  started: boolean
  dispatched: boolean
  cancelled: boolean
  mode: DeviceInputStatus['mode']
  retry: boolean
  retries: number
  observes: number
  /** When its write was first held for a person's draft in the box ([BOX_NOT_EMPTY]), which it waits out up to PANE_WAIT_MAX_MS. */
  draftSince?: number
  /** Typed, its Enter waiting (core/leftInBox.ts): finished where it stands, never typed again, and never expired. */
  typed?: boolean
  typedAt?: number
  /** The process it was typed into (lib/sessionInput.ts `Typing`). */
  typedInto?: ProcessIdentity | null
  /** Whether no Stop came since it was sent: asked before it is typed, and before its Enter is pressed again. */
  going?: () => boolean
  /** Said taken already, as a question opened over it ([verify]): its turn, should one follow, says so no more. */
  accepted?: boolean
}
interface State {
  busy: boolean
  userAction: boolean
  queue: Input[]
  pending: Input[]
  active?: Input
  writing: boolean
  release?: () => void
  timer?: NodeJS.Timeout
}
interface Writer {
  held: boolean
  legacy: number
  waiters: Array<() => void>
  /** Writes that take the pane alone (`exclusiveWrite`), first come first: the first starts once no write is in the pane. */
  alone: Array<() => void>
}
export interface DeviceInputDeps {
  getSession: (id: string) => RegisteredSession | undefined
  validateRuntime: (session: RegisteredSession) => Promise<boolean>
  /** Typed only into an empty box: a person's draft holds it, nothing written ([BOX_NOT_EMPTY]). Its Enter retry
   *  (`sendKey`) is not held, as its own text in the box reads as a draft. */
  inject: (id: string, text: string, at: Typing['at']) => Promise<boolean | TerminalActionResult>
  sendKey: (id: string, key: string, allowed?: () => boolean) => Promise<boolean | TerminalActionResult>
  capture: (id: string) => Promise<string | null>
  /** The words Harness left in an agent's box (core/leftInBox.ts). */
  left?: { look: (agentId: string) => Promise<LeftEnd>; keep: (agentId: string, text: string, typedInto?: ProcessIdentity | null) => void; has: (agentId: string) => boolean; stopped: (agentId: string) => boolean
    going: (agentId: string) => () => boolean }
  /** The engine's reading of its composer after a paste, from its own code; core decides on it. */
  submission: Pick<SubmissionReader, 'read' | 'policy'>
  isAwaitingUser?: (session: RegisteredSession) => Promise<boolean>
  /** Whether a permission or a question the agent asks is open on its screen, read now: not when it cannot be read. */
  asking?: (session: RegisteredSession) => Promise<boolean>
  acquireControl: (id: string) => (() => void) | null
  legacySubmit: (id: string, text: string, deliveryId: string) => void
  legacyCancel: (deliveryId: string) => boolean
  onDispatch?: (id: string, deliveryId: string, text: string) => void
  onDelivery: (event: SessionInputDelivery) => void
  onInputStatus: (event: DeviceInputStatus) => void
  onForget?: (id: string) => void
}
const fingerprint = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex')
/**
 * How a message typed mid-turn is taken, as the engine declares it: steering from the release it names on,
 * its own mode before that or with no release known. An engine without a policy (one retargeted after its
 * message was queued) is native input: never claimed as steering.
 */
function busyMode(policy: SubmissionPolicy | undefined, session: RegisteredSession): DeviceInputStatus['mode'] {
  const busy = policy?.busyInput ?? { mode: 'native_input' }
  const version = session.cliVersion?.match(/(\d+)\.(\d+)\.(\d+)/)
  const [major, minor] = busy.steeringSince ?? [Infinity, 0]
  return version && (Number(version[1]) > major || (Number(version[1]) === major && Number(version[2]) >= minor)) ? 'steering' : busy.mode
}
const executed = (result: boolean | TerminalActionResult) => result === true || (typeof result !== 'boolean' && result.dispatch === 'executed')
/** One typed whose words left the box without Harness's Enter ([AutonomousDeviceInput.finishTyped]). */
const LEFT_GONE = 'left_gone'
const draftHeld = (result: boolean | TerminalActionResult) => typeof result !== 'boolean' && result.state === 'failed'
  && result.dispatch === 'not_started' && result.reason === BOX_NOT_EMPTY
const rejected = (result: boolean | TerminalActionResult) => result === false || (typeof result !== 'boolean' && (result.dispatch === 'not_started' || result.dispatch === 'rejected'))

/** A separate route, used exclusively by Autonomous Device turn.send. */
export class AutonomousDeviceInput {
  private states = new Map<string, State>()
  private writers = new Map<string, Writer>()
  constructor(private readonly deps: DeviceInputDeps) {}
  /** The engines whose TUI takes a message typed mid-turn, as their submission policies declare, which this route queues
   *  and verifies itself; every other engine's goes the legacy way. */
  private native(engine: string): boolean {
    return this.deps.submission.policy(engine)?.typesWhileBusy === true
  }
  private state(id: string): State {
    let state = this.states.get(id)
    if (!state) { state = { busy: false, userAction: false, queue: [], pending: [], writing: false }; this.states.set(id, state) }
    return state
  }
  private writer(id: string): Writer {
    let writer = this.writers.get(id)
    if (!writer) { writer = { held: false, legacy: 0, waiters: [], alone: [] }; this.writers.set(id, writer) }
    return writer
  }
  /** Legacy writes run unchanged unless a Device write, or a write that takes the pane alone, currently owns this same pane.
   * This also covers a local validation that began before Device acquired the existing control lock.
   */
  legacyWrite<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const writer = this.writer(id)
    const run = async () => {
      writer.legacy++
      try { return await operation() }
      finally { writer.legacy--; this.nextAlone(writer) }
    }
    if (!writer.held) return run()
    return new Promise<T>((resolve, reject) => writer.waiters.push(() => { void run().then(resolve, reject) }))
  }

  /**
   * The pane alone, for a client's keys (`agent_keys`, core/input.ts): once no Device write holds it and every other write
   * in it has ended, it is held as a Device write holds it, so a write that comes meanwhile (a Device's, a message's, its
   * retry's) waits for [operation] to end. Legacy writes alone ran side by side, and a key landed between a message's paste
   * and its Enter (#4886). First come, first served. One still waiting at [until] (epoch ms) runs nothing and comes back
   * null: whoever asked has given up by then, and what it would write would land on whatever the pane shows later.
   */
  exclusiveWrite<T>(id: string, until: number, operation: () => Promise<T>): Promise<T | null> {
    const writer = this.writer(id)
    return new Promise<T | null>((resolve, reject) => {
      const start = (): void => {
        clearTimeout(timer)
        // Woken by a write's end before its own timer ran: past [until] all the same.
        if (Date.now() >= until) { resolve(null); this.nextAlone(writer); return }
        writer.held = true
        operation().then(resolve, reject).finally(() => {
          writer.held = false
          for (const resume of writer.waiters.splice(0)) resume()
          this.nextAlone(writer)
        })
      }
      const timer = setTimeout(() => {
        writer.alone.splice(writer.alone.indexOf(start), 1)
        resolve(null)
      }, until - Date.now())
      writer.alone.push(start)
      this.nextAlone(writer)
    })
  }

  /** Whether a write holds this pane alone: a Device write, or a client's keys (`exclusiveWrite`). */
  paneHeld(id: string): boolean {
    return this.writers.get(id)?.held === true
  }

  /** The first write waiting for the pane alone starts once no write is in it. */
  private nextAlone(writer: Writer): void {
    if (!writer.held && !writer.legacy) writer.alone.shift()?.()
  }
  private delivery(id: string, item: Input, state: SessionInputDelivery['state'], reason?: string): void {
    this.deps.onDelivery({ sessionId: id, deliveryId: item.deliveryId, state, ...(reason ? { reason } : {}) })
  }
  private status(id: string, item: Input, phase: DeviceInputStatus['phase'], mode = item.mode): void {
    this.deps.onInputStatus({ sessionId: id, deliveryId: item.deliveryId, mode, phase })
  }
  submit(id: string, content: string, deliveryId: string): void {
    const session = this.deps.getSession(id)
    if (!session) { this.deps.onDelivery({ sessionId: id, deliveryId, state: 'rejected', reason: 'agent_gone' }); return }
    const state = this.state(id)
    if (!this.native(session.engine)) {
      this.deps.legacySubmit(id, content, deliveryId)
      this.deps.onInputStatus({ sessionId: id, deliveryId, mode: state.busy ? 'daemon_queue' : 'direct', phase: state.busy ? 'waiting_for_turn' : 'waiting_for_writer' })
      return
    }
    this.expire(id, state)
    const item: Input = { deliveryId, content, fingerprint: fingerprint(content), expires: Date.now() + TTL_MS,
      started: false, dispatched: false, cancelled: false, mode: 'direct', retry: false, retries: 0, observes: 0, going: this.deps.left?.going(session.agentId) }
    if (state.pending.length >= 64 || state.queue.length >= 8 || state.queue.reduce((bytes, next) => bytes + Buffer.byteLength(next.content), Buffer.byteLength(content)) > 24 * 1024) {
      this.delivery(id, item, 'rejected', 'queue_full'); return
    }
    state.queue.push(item)
    this.delivery(id, item, 'queued')
    this.status(id, item, state.userAction ? 'waiting_for_user' : 'waiting_for_writer', 'daemon_queue')
    this.pump(id, state)
  }
  private expire(id: string, state: State): void {
    state.queue = state.queue.filter(item => {
      if (item.typed || item.expires > Date.now()) return true
      this.delivery(id, item, 'rejected', 'queue_expired'); return false
    })
  }
  private later(id: string, state: State, delay = VERIFY_MS): void {
    if (this.states.get(id) !== state || state.timer) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      if (state.active && !state.writing) void this.verify(id, state, state.active)
      else this.pump(id, state)
    }, delay)
  }
  private pump(id: string, state: State): void {
    if (this.states.get(id) !== state || state.active) return
    this.expire(id, state)
    if (!state.queue.length || state.pending.length >= 64) return
    const session = this.deps.getSession(id)
    if (!session) { this.forget(id); return }
    const writer = this.writer(id)
    if (writer.held || writer.legacy) { this.later(id, state, 100); return }
    const release = this.deps.acquireControl(id)
    if (!release) { this.later(id, state, 100); return }
    writer.held = true
    state.release = () => {
      writer.held = false
      // Register delayed legacy writes before another Device write can acquire the pane.
      for (const resume of writer.waiters.splice(0)) resume()
      release()
      // Only once the Device's control is let go too: a client's keys are refused while a caller holds one.
      this.nextAlone(writer)
    }
    const item = state.queue.shift()!
    state.active = item
    state.writing = true
    void this.dispatch(id, state, session, item)
  }
  private finishWrite(id: string, state: State, item: Input): void {
    if (state.active !== item) return
    if (state.timer) clearTimeout(state.timer)
    state.timer = undefined
    state.active = undefined
    state.writing = false
    state.release?.()
    state.release = undefined
    this.pump(id, state)
  }
  private async dispatch(id: string, state: State, session: RegisteredSession, item: Input): Promise<void> {
    try {
      if (!await this.deps.validateRuntime(session)) { this.delivery(id, item, 'rejected', 'runtime_gone_pre_paste'); this.finishWrite(id, state, item); return }
      if (this.states.get(id) !== state || item.cancelled) { this.finishWrite(id, state, item); return }
      // One typed is looked at whatever is open: its look presses nothing then, and knows when a box is waited for no more.
      const blocked = item.typed ? false : this.deps.isAwaitingUser ? await this.deps.isAwaitingUser(session) : state.userAction
      if (this.states.get(id) !== state || item.cancelled) { this.finishWrite(id, state, item); return }
      if (!item.typed) state.userAction = blocked
      if (!item.typed && item.going?.() === false) { this.delivery(id, item, 'rejected', 'cancelled'); this.finishWrite(id, state, item); return }
      if (blocked) { this.waitForUser(id, state, item); return }
      item.mode = !state.busy ? 'direct' : busyMode(this.deps.submission.policy(session.engine), session)
      this.deps.onDispatch?.(id, item.deliveryId, item.content)
      item.dispatched = true
      state.pending.push(item)
      const result = item.typed ? await this.finishTyped(session.agentId) : await this.deps.inject(session.agentId, item.content, (_step, into) => { item.typedInto = into })
      if (this.states.get(id) !== state) return
      if (item.started) { this.finishWrite(id, state, item); return }
      // A person's draft was in the box, nothing written (#4843): it waits for the box to empty as for a dialog to close,
      // up to the wait a delivery is given for one (lib/sessionInput.ts), then it is given up.
      if (draftHeld(result)) {
        state.pending = state.pending.filter(next => next !== item)
        item.dispatched = false
        item.draftSince ??= Date.now()
        if (Date.now() - item.draftSince < PANE_WAIT_MAX_MS) { this.waitForUser(id, state, item); return }
        this.delivery(id, item, 'rejected', 'draft_open'); this.finishWrite(id, state, item); return
      }
      // Words Harness left in the box, this message's or an earlier one's: it waits for them as for a dialog (#5716).
      const left = this.deps.left
      if (behindLeft(result) || (enterWithheldReason(result) && left?.has(session.agentId))) {
        state.pending = state.pending.filter(next => next !== item)
        item.dispatched = false
        if (enterWithheldReason(result)) { item.typed = true; item.typedAt = Date.now() }
        // The person stopped the agent meanwhile: never sent behind their Stop.
        if (item.typed && left?.stopped(session.agentId)) {
          this.delivery(id, item, 'unknown', 'cancelled_after_paste'); this.finishWrite(id, state, item); return
        }
        this.waitForUser(id, state, item, behindLeft(result) === LEFT_UNREAD); return
      }
      if (leftUnreadable(result)) {
        state.pending = state.pending.filter(next => next !== item)
        // This one's own words may still be sent, by the person or before the next message; a later one was never typed.
        if (item.typed) this.delivery(id, item, 'unknown', 'enter_withheld')
        else this.delivery(id, item, 'rejected', LEFT_UNREADABLE)
        this.finishWrite(id, state, item); return
      }
      if (enterWithheldReason(result)) {
        // Typed, its Enter not pressed, and the person's to send now.
        state.pending = state.pending.filter(next => next !== item)
        this.delivery(id, item, 'rejected', 'enter_withheld'); this.finishWrite(id, state, item); return
      }
      if (rejected(result)) {
        state.pending = state.pending.filter(next => next !== item)
        // A dialog that opened between the look for one and the write: refused unwritten, and why.
        const why = typeof result !== 'boolean' && result.state === 'failed' && result.reason
        const reason = why === STOPPED_FIRST ? 'cancelled' : why && isMessageHold(why) ? why : 'paste_failed'
        this.delivery(id, item, 'rejected', reason); this.finishWrite(id, state, item); return
      }
      if (item.typed && typeof result !== 'boolean' && result.state !== 'succeeded' && result.reason === LEFT_GONE) {
        // Its words left the box and no Enter was pressed here: nothing to look for, as on the app's route.
        this.delivery(id, item, 'unknown', 'dispatch_ambiguous'); this.finishWrite(id, state, item); return
      }
      item.retry = executed(result)
      this.status(id, item, 'submitted')
      this.delivery(id, item, item.retry ? 'delivered' : 'unknown', item.retry ? undefined : 'dispatch_ambiguous')
      state.writing = false
      await this.verify(id, state, item, false)
    } catch {
      if (this.states.get(id) !== state || item.cancelled) return
      if (item.started) { this.finishWrite(id, state, item); return }
      this.delivery(id, item, item.dispatched ? 'unknown' : 'rejected', item.dispatched ? 'dispatch_ambiguous' : 'runtime_gone_pre_paste')
      state.writing = false
      if (item.dispatched) this.later(id, state)
      else this.finishWrite(id, state, item)
    } finally {
      if (this.states.get(id) !== state) { state.writing = false; state.release?.(); state.release = undefined }
    }
  }
  /** One look at this message where it was typed: sent, waiting still, or over, as the write that typed it would have said. */
  private async finishTyped(agentId: string): Promise<TerminalActionResult> {
    const look = await this.deps.left!.look(agentId)
    if (look.end === 'sent') return look.result
    if (look.end === 'waits') return terminalActionNotStarted(look.reason)
    if (look.end === 'unreadable') return terminalActionNotStarted(LEFT_UNREADABLE)
    return look.end === 'gone' ? terminalActionPossiblyExecuted(LEFT_GONE) : terminalEnterWithheld(look.end)
  }
  /** Back to the queue's head, nothing written, until the person is done with the pane: looked at again `later`. One typed is
   *  looked at so for PANE_WAIT_MAX_MS, then when something happens to the agent ([pump]); behind a box that cannot be read
   *  ([unread]), until it is waited for no more. */
  private waitForUser(id: string, state: State, item: Input, unread = false): void {
    state.queue.unshift(item)
    this.status(id, item, 'waiting_for_user', 'daemon_queue')
    // Do not immediately pump the item returned to the queue.
    state.active = undefined; state.writing = false; state.release?.(); state.release = undefined
    if (unread || item.typedAt === undefined || Date.now() - item.typedAt < PANE_WAIT_MAX_MS) this.later(id, state)
  }
  private async verify(id: string, state: State, item: Input, allowRetry = true): Promise<void> {
    const stopped = () => item.going?.() === false
    const cancelled = () => { this.delivery(id, item, 'unknown', 'cancelled_after_paste'); this.finishWrite(id, state, item) }
    try {
      const pane = await this.deps.capture(id)
      if (this.states.get(id) !== state || state.active !== item) return
      const evidence = pane ? await this.draft(id, pane, item.content) : 'unreadable'
      if (this.states.get(id) !== state || state.active !== item) return
      if (item.started || evidence === 'clear') {
        this.status(id, item, 'accepted'); this.finishWrite(id, state, item); return
      }
      // Stopped with its words still in the box: no Enter sends them now, and the Stop's own key waits for this write to end.
      if (stopped()) { cancelled(); return }
      // Its Enter in, and a question the agent asks over its box: taken, as one typed while the agent works is, into that turn
      // or the next. The pane goes to the answer now, not after its looks; no Enter of it is pressed after. Its words are kept
      // as a message given up is, should they be in the box once the question closes (#6176).
      const asking = item.retry && evidence === 'unreadable' ? this.deps.getSession(id) : undefined
      if (asking && await this.deps.asking?.(asking)) {
        if (this.states.get(id) !== state || state.active !== item || item.started) return
        if (stopped()) { cancelled(); return }
        item.accepted = true
        this.status(id, item, 'accepted')
        this.deps.left?.keep(id, item.content, item.typedInto)
        this.finishWrite(id, state, item)
        return
      }
      if (allowRetry && evidence === 'pending' && item.retry && item.retries < 2 && !state.userAction) {
        state.writing = true
        const session = this.deps.getSession(id)
        // The write is over either way: left active, it held every message behind it until a turn began
        // or ended, and an agent that had gone, or could not be checked, never gave one.
        if (!session || !await this.deps.validateRuntime(session)) {
          this.delivery(id, item, 'unknown', 'runtime_gone_post_paste')
          this.finishWrite(id, state, item)
          return
        }
        const blocked = await this.deps.isAwaitingUser?.(session)
        if (this.states.get(id) !== state || state.active !== item || item.started) return
        if (!blocked) {
          item.retry = false
          item.retries++
          item.retry = executed(await this.deps.sendKey(id, 'Enter',
            () => this.states.get(id) === state && state.active === item && !item.started && !stopped()))
          if (stopped() && !item.started) { cancelled(); return }
        }
      }
      if (++item.observes <= 7) this.later(id, state)
      else { this.delivery(id, item, 'unknown', 'input_acceptance_unconfirmed'); this.giveUp(id, state, item) }
    } catch {
      if (this.states.get(id) !== state || item.started) return
      this.delivery(id, item, 'unknown', 'dispatch_ambiguous')
      if (++item.observes <= 7) this.later(id, state)
      else this.giveUp(id, state, item)
    } finally {
      if (state.active === item) state.writing = false
      if (this.states.get(id) !== state) { state.release?.(); state.release = undefined }
      if (item.started) this.finishWrite(id, state, item)
    }
  }
  /** Never confirmed after its last look. Its words may still be in the box, so they are kept there for the next write to finish
   *  or let go, as on the app's route, and what waits goes on; where no box is read at all, it holds its place. */
  private giveUp(id: string, state: State, item: Input): void {
    this.status(id, item, 'unconfirmed')
    const { left } = this.deps
    if (!left) return
    // Not kept where the agent is in a new process, whose box holds none of them: what waits goes on all the same.
    left.keep(id, item.content, item.typedInto)
    this.finishWrite(id, state, item)
  }
  /** Whether the prompt is still in the engine's composer, as its own code reads it; no reading is unreadable. */
  private async draft(id: string, pane: string, content: string): Promise<'pending' | 'clear' | 'unreadable'> {
    const session = this.deps.getSession(id)
    const reading = session ? await this.deps.submission.read(session, pane, content).catch(() => null) : null
    return reading?.nativeDraft ?? 'unreadable'
  }
  onTurnStarted(id: string, content: string): void {
    const state = this.state(id)
    state.busy = true
    const item = state.pending.find(next => next.fingerprint === fingerprint(content))
    if (!item) return
    item.started = true
    state.pending = state.pending.filter(next => next !== item)
    if (!item.accepted) this.status(id, item, 'accepted')
    this.delivery(id, item, 'started')
    if (state.active === item && !state.writing) this.finishWrite(id, state, item)
    else this.pump(id, state)
  }
  onTurnEnded(id: string): void {
    const state = this.state(id)
    state.busy = false
    if (state.active && !state.writing) this.later(id, state)
    else this.pump(id, state)
  }
  setUserAction(id: string, open: boolean): void {
    const state = this.state(id)
    state.userAction = open
    if (!open) this.pump(id, state)
  }
  cancelDelivery(deliveryId: string): boolean {
    for (const [id, state] of this.states) {
      // One typed already is in the agent's box: it is not taken back, as the app's is not (lib/sessionInput.ts).
      const item = state.queue.find(next => next.deliveryId === deliveryId)
        ?? (state.active?.deliveryId === deliveryId && !state.active.dispatched ? state.active : undefined)
      if (!item || item.typed) continue
      item.cancelled = true
      state.queue = state.queue.filter(next => next !== item)
      this.delivery(id, item, 'rejected', 'cancelled')
      return true
    }
    return this.deps.legacyCancel(deliveryId)
  }
  /** The agent is in another conversation in the same pane (`/clear`), as [SessionInputController.rebound] has it: what is
   *  being written and what waits goes on, and what awaited a turn of the old one is over. */
  rebound(id: string): void {
    this.deps.onForget?.(id)
    const state = this.states.get(id)
    if (!state) return
    state.busy = false
    state.userAction = false
    const { active } = state
    // One looked at since its Enter is written, though that Enter may be going in again ([verify]).
    const writing = state.writing && active?.observes === 0 ? active : undefined
    for (const item of state.pending) if (item !== writing) this.delivery(id, item, 'unknown', 'agent_gone')
    state.pending = state.pending.filter(item => item === writing)
    // Told that the old conversation is gone, the device hears that these are not.
    for (const item of [...(writing ? [writing] : []), ...state.queue]) this.delivery(id, item, 'queued')
    if (active && !writing) {
      this.deps.left?.keep(id, active.content, active.typedInto)
      this.finishWrite(id, state, active)
    } else this.pump(id, state)
  }
  forget(id: string): void {
    const state = this.states.get(id)
    this.states.delete(id)
    if (state) {
      if (state.timer) clearTimeout(state.timer)
      for (const item of new Set([...state.queue, ...state.pending, ...(state.active ? [state.active] : [])])) {
        item.cancelled = true
        this.delivery(id, item, item.dispatched ? 'unknown' : 'rejected', 'agent_gone')
      }
      // An in-progress terminal write cannot be recalled; release only when its promise settles.
      if (!state.writing) { state.release?.(); state.release = undefined }
    }
    this.deps.onForget?.(id)
  }
}

/** Filter only the Autonomous Device view. Shared normalizers and other consumers stay unchanged.
 * A same-batch end immediately preceding new input is not sufficient completion evidence.
 */
export function isDeviceInputBoundary(policy: SubmissionPolicy | undefined, events: readonly LiveEvent[], index: number): boolean {
  return policy?.typesWhileBusy === true && events[index]?.type === 'turn_ended' && events[index + 1]?.type === 'turn_started'
}
