/**
 * Cancelling a turn: the person interrupted it (the app's Stop, or a stop that must not wait). The
 * turn is marked closed in whichever engine holds it, input is told, the heartbeat stops, a question
 * asked goes once its dialog does, the device's tile closes without a recap, and every window reads the
 * agent as idle.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 10: docs/design/2026-10-03-harnessd.md).
 */
import type { QuestionWatcher } from '../../lib/questionController.js'
import type { WifiFeed } from '../wifi.js'
import type { TurnRecaps } from './recaps.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { SessionInputController } from '../../lib/sessionInput.js'
import type { TurnActivity } from '../../lib/turnActivity.js'
import type { SessionNormalizers } from '../transcripts/normalizers.js'

export interface CancelDeps {
  resolve: (id: string) => RegisteredSession | undefined
  beforeCancel?: (session: RegisteredSession) => void
  normalizers: Pick<SessionNormalizers, 'closeTurns'>
  input: Pick<SessionInputController, 'cancel' | 'cancelConfirmed' | 'stopReadsScreen'>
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
  resolve, normalizers, input, device, stopHeartbeat, questionWatcher, mirror, turnActivity, turnStartedAt, tell, beforeCancel,
}: CancelDeps) {
  // Web cancel (C-c) interrupts the turn — claude writes no end_turn line to close it, so stop the
  // heartbeat and mark the turn closed here (mirrors the hosted runtime stopping its heartbeat on cancel). We do
  // NOT emit turn_ended: the web clears its own dots on cancel, and a turn_ended would fire a device
  // recap for a killed turn. The next real prompt reopens a fresh turn.
  const cancelAgent = (id: string, confirmed = false): Promise<boolean> => {
    const record = resolve(id)
    const sessionId = record?.sessionId ?? id
    const target = record?.agentId ?? sessionId
    if (record) beforeCancel?.(record)
    // What the turn's end closes, once the key is on its way. [read]: the key read nothing of the screen, so a question
    // asked may still be open (#6141): it is read as at a turn's end, and goes only once its dialog is gone.
    const close = (read = true): void => {
      device()?.turnEnded(target, true)
      stopHeartbeat(sessionId)
      if (read) questionWatcher.stop(sessionId)
      else questionWatcher.linger(sessionId, 'turn')
      mirror.cancel(sessionId) // close the device's "Working…" tile (bare done, no recap) — a cancel emits no turn_ended
      // ...but the turn IS over, and every window — not only the one that cancelled — reads it so at once,
      // rather than as working until the 30-second lease runs out and as unknown after (found end to end).
      // An engine that ignores the interrupt says so with its next output, which reads as working again; one whose turns
      // end by hook reads idle until its next turn starts (core/turns/turnHooks.ts).
      turnStartedAt.delete(sessionId)
      turnActivity.observe(sessionId, 'turn_ended')
      tell(sessionId)
    }
    // A Stop that reads its screen says whether the turn ended (#6069): until it does, and when it did not, the turn is
    // not over, and every window still reads it going on.
    if (input.stopReadsScreen(target)) {
      const ended = (): void => { normalizers.closeTurns(sessionId); close() }
      if (!confirmed) return input.cancel(target).then((stopped) => { if (stopped) ended(); return stopped })
      return input.cancelConfirmed(target).then((pressed) => { ended(); return pressed }, () => false)
    }
    // Cursor's sub-agents end with its turn's cancel, in its worker (engines/others/streams.ts).
    normalizers.closeTurns(sessionId)
    const cancelled = confirmed ? input.cancelConfirmed(target) : (void input.cancel(target), Promise.resolve(true))
    close(false)
    return cancelled
  }
  return cancelAgent
}

/**
 * Takes a `cancel` frame: the person interrupted an agent's turn (C-c from the app), the agent named by
 * agent id or session id. Nothing is answered: every window reads the agent as idle once it is.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createCancelRequest(cancel: (id: string) => void) {
  return (payload: Record<string, unknown>): void => {
    const target = (payload.agentId as string | undefined) || (payload.sessionId as string | undefined)
    if (target) cancel(target)
  }
}
