/**
 * Close a turn whose final `Stop` never came, after a Stop that said its engine still waits.
 *
 * agy says `fullyIdle: false` when it waits on its own work: a timer it set, a command in the background, its
 * sub-agents. It wakes itself and sends one more Stop with `fullyIdle: true` at the real end: measured on 1.6.3 for each
 * of these (#6051). But one measured run finished its sub-agents, wrote its summary, and sent nothing further; the turn
 * stayed open with no recap. The pane is the only other place the answer exists, so a waiting Stop arms a watch of it,
 * which the engine declares (engines/otherEngines.ts `WaitWatch`, agy's in engines/agy/contract.ts):
 *
 *  - while the pane shows something running, the turn stays open, however long: closing a waiting turn after a fixed
 *    time told a finish while a timer or a long command still ran, which is what #6051 is about. The check slows once
 *    the watch is `slowAfterMs` old, and every waiting Stop (each wake ends in one) starts it over;
 *  - a pane idle with nothing running is the final Stop that never came: the turn closes;
 *  - a pane that reads neither (unreadable, or an unknown footer) closes the turn once it has read so for `limitMs`.
 *
 * Any real Stop clears the watch first. Its close is the worker's (core/engines/otherStreams.ts), which the core makes
 * itself when the worker does not answer. Nothing here is any engine's own: what to read is the engine's declaration.
 */
import { errorKind, sid } from '../../lib/log.js'
import type { LiveEvent } from '../../engines/kit/events.js'
import type { WaitWatch } from '../../engines/otherEngines.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { OtherStreams } from '../engines/otherStreams.js'

export interface WaitBackstopDeps {
  streams: Pick<OtherStreams, 'get' | 'close'>
  bySession: (sessionId: string) => RegisteredSession | undefined
  captureTerminal: (target: string, historyLines?: number) => Promise<string | null>
  /** Read what the transcript has that the tail has not delivered yet (Watcher.pollSession). */
  drain: (sessionId: string) => Promise<void>
  emit: (sessionId: string, events: LiveEvent[]) => void
  /** The session's pane asks the person something, a permission or a question (core/questions.ts openQuestions). */
  asks: (sessionId: string) => boolean
}

interface Watch { rule: WaitWatch; armedAt: number; timer?: NodeJS.Timeout; neitherSince?: number; idleOnce?: boolean }

export function createWaitBackstop({ streams, bySession, captureTerminal, drain, emit, asks }: WaitBackstopDeps) {
  const watches = new Map<string, Watch>()

  const clearWaitWatch = (sessionId: string): void => {
    const watch = watches.get(sessionId)
    if (!watch) return
    clearTimeout(watch.timer)
    watches.delete(sessionId)
  }

  const close = async (sessionId: string, watch: Watch, why: string): Promise<void> => {
    const stream = streams.get(sessionId)
    await drain(sessionId)
    if (watches.get(sessionId) !== watch) return
    // This watch is done either way: the drain ended the turn (an Esc step, a replaced stream), or it closes here.
    watches.delete(sessionId)
    if (streams.get(sessionId) !== stream || !stream?.turnOpen) return
    console.log(`[turn] ${sid(sessionId)} closed by its wait watch · ${bySession(sessionId)?.engine} · ${why}`)
    emit(sessionId, await streams.close(sessionId, {}))
  }

  const check = async (sessionId: string, watch: Watch): Promise<void> => {
    const entry = bySession(sessionId)
    if (!streams.get(sessionId)?.turnOpen || !entry) { watches.delete(sessionId); return }
    const capture = await captureTerminal(entry.agentId, watch.rule.lines)
    // A newer waiting Stop, or a real one, came while the pane was read: that one decides.
    if (watches.get(sessionId) !== watch) return
    if (capture !== null && watch.rule.runs(capture)) { watch.neitherSince = watch.idleOnce = undefined; next(sessionId, watch); return }
    // Idle twice in a row, 15 s apart: one reading may fall between the tray row going and a wake drawing its work, and
    // a finish told there is a false one.
    if (capture !== null && watch.rule.idle(capture)) {
      if (watch.idleOnce) { await close(sessionId, watch, 'no final Stop arrived'); return }
      watch.idleOnce = true
      next(sessionId, watch, watch.rule.everyMs)
      return
    }
    watch.idleOnce = undefined
    const now = Date.now()
    watch.neitherSince ??= now
    if (now - watch.neitherSince >= watch.rule.limitMs) { await close(sessionId, watch, 'at the wait limit'); return }
    next(sessionId, watch)
  }

  const next = (sessionId: string, watch: Watch, inMs?: number): void => {
    const slow = Date.now() - watch.armedAt >= watch.rule.slowAfterMs
    watch.timer = setTimeout(() => {
      check(sessionId, watch).catch((err) => {
        if (watches.get(sessionId) === watch) watches.delete(sessionId)
        console.error('[turn] wait watch failed:', errorKind(err))
      })
    }, inMs ?? (slow ? watch.rule.slowEveryMs : watch.rule.everyMs))
    watch.timer.unref?.()
  }

  /** A Stop said the engine still waits: watch its pane afresh. */
  const armWaitWatch = (sessionId: string, rule: WaitWatch): void => {
    clearWaitWatch(sessionId)
    const watch: Watch = { rule, armedAt: Date.now() }
    watches.set(sessionId, watch)
    next(sessionId, watch)
  }
  /**
   * The engine said it still waits and no real Stop came since: its work goes on with nothing in the transcript, as a
   * lead's subagents do (core/turns/activity.ts `atWork`). Without it the open turn read `unknown` 30 s into a wait,
   * as agy's pane shows nothing busy then (measured in the real run, #6051). Only while that turn is open: an Esc that
   * ends it between two checks ends the work at once, not at the next check. Nor while its pane asks the person: a wake
   * that asks for a permission or an answer is waiting on them, and `harness wait` reads the screen only of an agent
   * that is not working (Builder07's core review, #6051).
   */
  const waits = (sessionId: string): boolean => watches.has(sessionId) && !!streams.get(sessionId)?.turnOpen && !asks(sessionId)
  return { clearWaitWatch, armWaitWatch, waits }
}
