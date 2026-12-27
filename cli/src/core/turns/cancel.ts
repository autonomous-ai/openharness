/**
 * Cancelling a turn: the person interrupted it (the app's Stop, or a stop that must not wait). Once input says the Stop is
 * over, the engine's own end of the turn is waited for a moment; one that writes none, or late, has it told here. The turn is
 * marked closed in whichever engine holds it, the heartbeat stops, a question asked goes once its dialog does, the device's
 * tile closes without a recap, and every window reads the agent as idle.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 10: docs/design/2026-10-03-harnessd.md).
 */
import type { QuestionWatcher } from '../../lib/questionController.js'
import type { WifiFeed } from '../wifi.js'
import type { TurnRecaps } from './recaps.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { SessionInputController, StopOver, StopSource } from '../../lib/sessionInput.js'
import type { TurnActivity } from '../../lib/turnActivity.js'
import type { SessionNormalizers } from '../transcripts/normalizers.js'
import type { LiveEvent } from '../../engines/kit/events.js'

/** How long the engine's own end of a stopped turn may take to be read before the Stop tells it, with one more read's time at
 *  its end: within the two seconds a row may still say "working". */
const OWN_END_MS = 500
const OWN_END_READ_MS = 100
const OWN_END_LOOK_MS = 50

export interface CancelDeps {
  resolve: (id: string) => RegisteredSession | undefined
  beforeCancel?: (session: RegisteredSession) => void
  normalizers: Pick<SessionNormalizers, 'closeTurns'>
  input: Pick<SessionInputController, 'cancel' | 'cancelConfirmed'>
  /** Read what the engine's record has that is not delivered yet (Watcher.pollSession). */
  drain: (sessionId: string) => Promise<void>
  emit: (sessionId: string, events: LiveEvent[]) => void
  /** The Wi-Fi device's service, wherever it runs (core/wifi.ts). */
  device: () => Pick<WifiFeed, 'turnEnded'> | undefined
  stopHeartbeat: (sessionId: string) => void
  questionWatcher: Pick<QuestionWatcher, 'stop' | 'linger'>
  mirror: Pick<TurnRecaps, 'cancel'>
  turnActivity: Pick<TurnActivity, 'observe'>
  /** When each open turn started (the heartbeats'): the WiFi device reads an agent as running by it. */
  turnStartedAt: Map<string, number>
  /** Every window is told how the agent reads now (core/turns/heartbeats.ts). */
  tell: (sessionId: string) => void
}

export function createCancel({
  resolve, normalizers, input, drain, emit, device, stopHeartbeat, questionWatcher, mirror, turnActivity, turnStartedAt, tell, beforeCancel,
}: CancelDeps) {
  /** Waits for the engine's own end of the turn told open since [started]. What its record has that is not delivered yet is
   *  read first and last alone: its tail delivers the rest by itself. */
  const ownEnd = async (sessionId: string, started: number | undefined): Promise<void> => {
    const open = () => started !== undefined && turnStartedAt.get(sessionId) === started
    const read = (ms: number) => Promise.race([drain(sessionId).catch(() => {}), pause(ms)])
    const until = Date.now() + OWN_END_MS
    if (open()) await read(OWN_END_MS)
    while (open() && Date.now() < until) await pause(OWN_END_LOOK_MS)
    if (open()) await read(OWN_END_READ_MS)
  }
  // [source]: whose Stop (lib/sessionInput.ts `StopSource`). [confirmed]: the Wi-Fi dial's, which waits for input to confirm
  // it. [ended]: a Stop ended the turn before its start was recorded, so its end alone is told, with no key.
  return (id: string, source: StopSource = 'app', confirmed = false, ended = false): Promise<boolean> => {
    const record = resolve(id)
    const known = record?.sessionId ?? id
    const target = record?.agentId ?? known
    if (record && !ended) beforeCancel?.(record)
    const met = turnStartedAt.has(known)
    // Not reached when the Stop did not stop the turn, or can't know: the turn goes on, and every window reads it so.
    // True when the engine's own record told the end.
    const over = async ({ read, next }: StopOver): Promise<boolean> => {
      // The engine is at its next turn, a message it had queued: that one is the person's, and stays open.
      if (next) return true
      // A new conversation's is known only once its first turn starts, which may be while the Stop reads (#6216).
      const sessionId = known || resolve(target)?.sessionId || known
      const started = turnStartedAt.get(sessionId)
      await ownEnd(sessionId, started)
      const open = turnStartedAt.get(sessionId)
      if (open !== undefined && open !== started) return true
      // Cursor's sub-agents end with its turn's cancel, in its worker (engines/others/streams.ts). Closed there first, a line
      // of the engine's that comes later tells no second end.
      normalizers.closeTurns(sessionId)
      // Aborted, so no recap is cut of a killed turn. Still open just now, nobody told it: two Stops at once tell it once.
      if (open !== undefined) emit(sessionId, [{ type: 'turn_ended', payload: { aborted: true } }])
      // An end told, the engine's own (since the Stop came) or this one, has told the device and cleared the dial's "Working…"
      // tile already (core/turns/funnel.ts, lib/commander.ts): each hears of one end.
      if ((!met && started === undefined) || turnStartedAt.has(sessionId)) {
        device()?.turnEnded(target, true)
        mirror.cancel(sessionId)
      }
      stopHeartbeat(sessionId)
      // With nothing read of the screen, a question asked may still be open (#6141): it is read as at a turn's end, and goes
      // only once its dialog is gone.
      if (read) questionWatcher.stop(sessionId)
      else questionWatcher.linger(sessionId, 'turn')
      // The turn IS over, and every window, not only the one that cancelled, reads it so at once, whatever was told of it.
      // An engine that ignores the interrupt says so with its next output, which reads as working again; one whose turns
      // end by hook reads idle until its next turn starts (core/turns/turnHooks.ts).
      turnStartedAt.delete(sessionId)
      turnActivity.observe(sessionId, 'turn_ended')
      tell(sessionId)
      return open === undefined && (met || started !== undefined)
    }
    if (ended) return over({ read: true }).then(() => true)
    return confirmed ? input.cancelConfirmed(target, over).catch(() => false) : input.cancel(target, over, source)
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * Takes a `cancel` frame: the person interrupted an agent's turn from the app, the agent named by
 * agent id or session id. Every window reads the agent as idle once it is; how it ended is answered only to who names its
 * request, as the dial's Stop from another computer does (device/deviceFleet.ts).
 */
export function createCancelRequest(cancel: (id: string, source: StopSource) => Promise<boolean>) {
  return (payload: Record<string, unknown>, { tool }: { tool: boolean }, answer: (result: { ok: boolean }) => void): void => {
    const target = (payload.agentId as string | undefined) || (payload.sessionId as string | undefined)
    // Whose press (#6252): a process on this computer is a program, whatever it says; a dial's routed from another computer
    // says so (device/deviceFleet.ts), and may only say it, or a program's; any other frame is an app's.
    const said = payload.source === 'device' || payload.source === 'program' ? payload.source : 'app'
    const ended = target ? cancel(target, tool ? 'program' : said).catch(() => false) : Promise.resolve(false)
    if (payload.requestId !== undefined) void ended.then((ok) => answer({ ok }))
  }
}
