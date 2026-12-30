import type { LiveState } from '../../engines/facets/live.js'
import { isOtherEngine } from '../../engines/otherEngines.js'
import { TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { rethrowRefused, TranscriptRefused } from '../../engines/kit/transcriptOpen.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { recoveryBoundary, type RecoveryBoundary } from '../../lib/transcriptBoundary.js'
import { TRANSCRIPT_BACK, type TranscriptClose } from '../../lib/transcriptControls.js'
import type { SessionNormalizers } from './normalizers.js'

export interface ReplacementPlan { readonly revision: number; readonly closes: readonly TranscriptClose[] }

/** Control remains eager while interpretation is replaced. A cancellation is replayed at its original
 * file boundary, never against whichever turn a later retry happens to hydrate. Uncorrelated Stop
 * intent remains visible until native evidence can resolve it. A transcript that is not read says so in
 * its row's hold: `refused` is told of a Cancel that found it so, and a Stop or a Cancel under that `hold`
 * is about history, which the transcript says once it is read again. They leave nothing to resolve. */
export function createTurnReplacements(normalizers: Pick<SessionNormalizers, 'liveParsers' | 'sessionTurnState'>,
  row: { hold(session: RegisteredSession): string | undefined; refused(session: RegisteredSession): void }) {
  const pending = new Map<string, ReturnType<typeof create>>()
  let generation = 0
  const create = (session: RegisteredSession, active = true) => {
    const id = session.sessionId
    const binding = JSON.stringify([session.agentId, id, session.engine])
    let transcriptPath = session.transcriptPath
    let state = normalizers.liveParsers.get(id)?.snapshot()
      ?? { identity: `held:${++generation}`, turnOpen: normalizers.sessionTurnState(id) ?? false, continued: false }
    let revision = 0, stopRevision = 0, cancelRevision = 0, failure: Error | undefined, cancelledAt = -Infinity
    /** The latest turn an Interrupt closed, by its opening as its transcript says it. */
    let interruptedAt = -Infinity
    /** A Cancel of a store's turn, which has no byte to keep: each reading closes the turn it leaves open, as each
     *  reading of a file closes the one open at a Cancel's byte, until a newer turn is open. */
    let storeCancelled = false
    /** Its transcript was replaced, and is not read since: its turn may have ended with nobody told. */
    let back = false
    const boundaries: RecoveryBoundary[] = []
    const verify = (): void => {
      if (failure) throw failure
      for (const boundary of boundaries) recoveryBoundary(transcriptPath!, boundary)
    }
    const aboutHistory = (): boolean => row.hold(session) === TRANSCRIPT_REPLACED
    /** Whether the next reading has more to resolve than an interrupted turn, which it ends by its mark as it is installed. */
    const owes = (): boolean => back || !!failure || !!boundaries.length || !!stopRevision || cancelledAt !== -Infinity || storeCancelled
    /** An Interrupt that names the turn it closed is matched to it, and leaves no Stop to match. */
    const stop = (interrupted?: number): void => {
      if (aboutHistory()) back = true
      else if (interrupted === undefined) stopRevision = ++revision
      else interruptedAt = Math.max(interruptedAt, interrupted)
    }
    /** Its code is what the daemon's log says of the hold it leaves (lib/log.ts errorKind). */
    const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code })
    /** A Cancel with no boundary to keep: it resolves what came before it, and is replayed at none. A turn the
     *  transcript says began before it, and leaves open, is the one it ended, at each reading from then on. */
    const resolve = (): void => {
      boundaries.length = 0
      cancelRevision = revision
      failure = undefined
      cancelledAt = Date.now()
    }
    const handle: LiveState = {
      engine: session.engine,
      get turnOpen() { return state.turnOpen },
      snapshot: () => ({ ...state }),
      closeTurn(reason) {
        // The close of the turn an Interrupt named is that Interrupt's: it leaves no Stop to match, and a reading under
        // way ends that turn by its mark.
        const interrupts = reason !== 'cancel' && state.turnOpen && (state.openedAt ?? Infinity) <= interruptedAt
        state = { ...state, turnOpen: false }
        if (interrupts) return
        revision++
        if (reason !== 'cancel') { stop(); return }
        if (aboutHistory()) { resolve(); return }
        if (!transcriptPath && isOtherEngine(session.engine)) { boundaries.length = 0; cancelRevision = revision; failure = undefined; storeCancelled = true; return }
        try {
          if (!transcriptPath) throw new Error('the native store has no file cancellation boundary')
          const boundary = recoveryBoundary(transcriptPath)
          const last = boundaries.at(-1)
          // A new explicit cancellation also closes the current incarnation after a rewrite. This is
          // a new control decision, never a retry moving the old decision to a more convenient EOF.
          if (last) {
            try { recoveryBoundary(transcriptPath, last) }
            catch (error) { rethrowRefused(error); boundaries.length = 0 }
          }
          const current = boundaries.at(-1)
          if (current?.offset === boundary.offset) { recoveryBoundary(transcriptPath, current); cancelRevision = revision; failure = undefined; return }
          if (boundaries.length === 128) throw coded('too many unresolved cancellation boundaries', 'TOO_MANY_BOUNDARIES')
          boundaries.push(boundary)
          cancelRevision = revision
          failure = undefined
        } catch (error) {
          if (!(error instanceof TranscriptRefused)) failure = error instanceof Error ? error : new Error(String(error))
          else if (row.hold(session)) failure = coded('the transcript was replaced or truncated', 'TRANSCRIPT_REPLACED_OR_TRUNCATED')
          else { resolve(); row.refused(session) }
        }
      },
    }
    const replacement = {
      binding, handle, stop, owes,
      ends(next: LiveState): void {
        if (next.turnOpen && (next.snapshot().openedAt ?? Infinity) <= interruptedAt) { next.closeTurn('hook'); return }
        // As in [commit]: the reading went past it.
        interruptedAt = -Infinity
        if (!owes() && pending.get(id) === replacement) pending.delete(id)
      },
      returned(): void { back = true },
      storeCancel(newer: boolean): boolean { if (newer) storeCancelled = false; return storeCancelled },
      /** A turn open when its transcript was replaced, and not cancelled since: if it ended meanwhile, nobody was told. */
      untold: (): boolean => back && state.turnOpen,
      /** An Interrupt ended its turn, and its screens were told: a turn a reading leaves open is a newer one, untold. */
      reopens: (): boolean => interruptedAt > -Infinity && !state.turnOpen,
      cancel(path: RegisteredSession['transcriptPath']): string | undefined {
        transcriptPath = path
        handle.closeTurn('cancel')
        return failure?.message
      },
      activate(path: RegisteredSession['transcriptPath']): void {
        if (!active) {
          state = normalizers.liveParsers.get(id)?.snapshot()
            ?? { ...state, turnOpen: normalizers.sessionTurnState(id) ?? state.turnOpen }
          active = true; revision++
        }
        if (path !== transcriptPath) { transcriptPath = path; revision++ }
        normalizers.liveParsers.set(id, handle)
      },
      plan(): ReplacementPlan {
        // Back, it is read as at a start: such an engine's reader replays no Cancel, and a Stop that closed its turn is
        // not told from one that did not, so either would hold the row until the daemon starts again.
        if (back && isOtherEngine(session.engine)) {
          stopRevision = boundaries.length = 0
          failure = undefined
        }
        verify()
        return { revision, closes: boundaries.map(boundary => ({ offset: boundary.offset, reason: 'cancel', boundary: { ...boundary } })) }
      },
      check(plan: ReplacementPlan): void {
        if (revision !== plan.revision) throw coded('turn control changed while interpretation was being prepared', 'TURN_CONTROL_CHANGED')
        verify()
        // Even a naturally closed fold may predate this Stop's opener. Only a later explicit cancel
        // supersedes uncorrelated completion intent; parser availability does not grant that authority.
        if (stopRevision > cancelRevision) throw coded('Stop could not be matched to its turn; Cancel can resolve this hold', 'STOP_UNMATCHED')
      },
      /** `abandoned`: the reading closed its last turn itself, one the engine left when it was started again (attach.ts). */
      commit(plan: ReplacementPlan, next?: LiveState, abandoned = false): boolean {
        if (!active || pending.get(id) !== replacement || normalizers.liveParsers.get(id) !== handle) return false
        replacement.check(plan)
        active = back = false
        const openedAt = next?.turnOpen ? next.snapshot().openedAt ?? Infinity : Infinity
        if (openedAt <= cancelledAt) next!.closeTurn('cancel')
        else if (openedAt <= interruptedAt) next!.closeTurn('hook')
        // The reading went past the interrupted turn: its own record ended it, or a newer turn is its last. One it closed as
        // abandoned has no record of its end, and the next reading with no hold would open it again.
        else if (!abandoned || (next?.snapshot().openedAt ?? -Infinity) > interruptedAt) interruptedAt = -Infinity
        if (!owes() && interruptedAt === -Infinity) pending.delete(id)
        if (next) normalizers.liveParsers.set(id, next)
        else normalizers.liveParsers.delete(id)
        return true
      },
    }
    if (active) normalizers.liveParsers.set(id, handle)
    return replacement
  }
  const stage = (session: RegisteredSession) => {
    const previous = pending.get(session.sessionId)
    const kept = previous?.binding === JSON.stringify([session.agentId, session.sessionId, session.engine]) ? previous : undefined
    const replacement = kept ?? create(session)
    kept?.activate(session.transcriptPath)
    pending.set(session.sessionId, replacement)
    if (session.interpretationHold === TRANSCRIPT_BACK) replacement.returned()
    return replacement
  }
  const remember = (session: RegisteredSession) => {
    let record = pending.get(session.sessionId)
    if (record?.binding !== JSON.stringify([session.agentId, session.sessionId, session.engine])) {
      record = create(session, false)
      pending.set(session.sessionId, record)
    }
    return record
  }
  return { stage,
    retains: (session: RegisteredSession) => pending.get(session.sessionId)?.binding === JSON.stringify([session.agentId, session.sessionId, session.engine]),
    /** Whether a reading has to be held for what it retains. For an interrupted turn alone it is not: a Stop that comes under a
     *  hold fits no turn, and holds the row until a Cancel (#6398). */
    owes: (session: RegisteredSession) => {
      const record = pending.get(session.sessionId)
      return record?.binding === JSON.stringify([session.agentId, session.sessionId, session.engine]) && record.owes()
    },
    /** A reading installed with no hold ends the turn an Interrupt closed, before it or while it read. */
    settle: (session: RegisteredSession, next: LiveState) => {
      const record = pending.get(session.sessionId)
      if (record?.binding === JSON.stringify([session.agentId, session.sessionId, session.engine])) record.ends(next)
    },
    cancel: (session: RegisteredSession) => remember(session).cancel(session.transcriptPath),
    stop: (session: RegisteredSession, interrupted?: number) => remember(session).stop(interrupted),
    forget: (sessionId: string) => { pending.delete(sessionId) },
  }
}
