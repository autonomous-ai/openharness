/**
 * Terminal control: reading a pane and typing, submitting and sending keys to it, through a control
 * lease: a short one that lapses after 15 s of quiet, or one pinned for as long as a caller holds the
 * pane (a question being answered, a sequence of keys). A pinned lease that stops validating is not
 * quietly replaced: every later action on that pane fails until it is unpinned, so a sequence never
 * continues in a pane that changed under it.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 2: docs/design/2026-10-03-harnessd.md).
 */
import { isTerminalEngine } from '../../engines/types.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { TerminalBackendCoordinator } from '../../lib/terminalBackendCoordinator.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, type SizedCapture, type SubmitOptions, type TerminalActionResult, type TerminalCaptureOptions } from '../../lib/terminalTypes.js'
import { paneReadIdentity } from '../transcripts/readIdentity.js'

export type TerminalControlBackend = Pick<TerminalBackendCoordinator,
  'acquireLease' | 'validateLease' | 'capture' | 'captureLease' | 'submitText' | 'submitTextLease'
  | 'submitTextForLease' | 'typeLiteralLease' | 'sendLegacyKeyLease' | 'validate' | 'leaseShell' | 'leaseIsCurrent'>

export interface TerminalControlDeps {
  /** The agent a target names: its agent id, session id or pane. */
  resolve: (target: string) => RegisteredSession | undefined
  terminals: TerminalControlBackend
  refused?: (agentId: string) => boolean
  /** What was typed into its pane is in: a long message takes half a second (agents/swap.ts). */
  landed?: (agentId: string) => void
}

export function createTerminalControl({ resolve, terminals, refused, landed }: TerminalControlDeps) {
  const terminalSession = (target: string): RegisteredSession | undefined => resolve(target)
  const controlLeases = new Map<string, { lease: Awaited<ReturnType<typeof terminals.acquireLease>> & { state: 'succeeded' }; expiresAt: number }>()
  const pinnedControls = new Set<string>()
  const invalidControls = new Set<string>()
  const CONTROL_LEASE_IDLE_MS = 15_000
  const typed = <T>(session: RegisteredSession, typing: Promise<T>): Promise<T> => typing.finally(() => landed?.(session.agentId))
  const leasedTerminal = async (session: RegisteredSession): Promise<Extract<Awaited<ReturnType<typeof terminals.acquireLease>>, { state: 'succeeded' }> | null> => {
    if (refused?.(session.agentId)) return null
    const pinned = pinnedControls.has(session.agentId)
    if (pinned && invalidControls.has(session.agentId)) return null
    const current = controlLeases.get(session.agentId)
    if (current && (pinned || current.expiresAt > Date.now())) {
      if (!await terminals.validateLease(current.lease.value, session)) {
        controlLeases.delete(session.agentId)
        if (pinned) invalidControls.add(session.agentId)
        return null
      }
      if (refused?.(session.agentId)) return null
      current.expiresAt = Date.now() + CONTROL_LEASE_IDLE_MS
      return current.lease
    }
    controlLeases.delete(session.agentId)
    const acquired = await terminals.acquireLease(session)
    if (acquired.state !== 'succeeded' || refused?.(session.agentId)) return null
    const value = { lease: acquired, expiresAt: Date.now() + CONTROL_LEASE_IDLE_MS }
    controlLeases.set(session.agentId, value)
    return acquired
  }
  const pinTerminalControl = (target: string): (() => void) | null => {
    const session = terminalSession(target)
    if (!session || refused?.(session.agentId) || pinnedControls.has(session.agentId)) return null
    pinnedControls.add(session.agentId)
    invalidControls.delete(session.agentId)
    return () => {
      pinnedControls.delete(session.agentId)
      invalidControls.delete(session.agentId)
      controlLeases.delete(session.agentId)
    }
  }
  const invalidateTerminalControl = (agentId: string): void => {
    controlLeases.delete(agentId)
    if (pinnedControls.has(agentId)) invalidControls.add(agentId)
  }
  const readTerminal = async (target: string, options: TerminalCaptureOptions): Promise<SizedCapture | null> => {
    const session = terminalSession(target)
    if (!session) return null
    // Registry rows (including their runtime/process objects) can change in place while tmux reads.
    // Copy the identity before yielding so no caller interprets an old pane as the new conversation.
    const agentId = session.agentId, identity = paneReadIdentity(session)
    const current = () => paneReadIdentity(resolve(agentId)) === identity
    const pinned = pinnedControls.has(session.agentId)
    if (pinned && invalidControls.has(session.agentId)) return null
    let activeLease = controlLeases.get(session.agentId)
    if (activeLease && !pinned && activeLease.expiresAt <= Date.now()) {
      controlLeases.delete(session.agentId)
      activeLease = undefined
    }
    const leased = activeLease || pinned ? await leasedTerminal(session) : null
    if ((activeLease || pinned) && !leased) return null
    if (!current()) return null
    const result = leased
      ? await terminals.captureLease(leased.value, options)
      : await terminals.capture(session, options)
    return result.state === 'succeeded' && current() ? { text: result.value, pane: result.pane } : null
  }
  const captureTerminal = async (target: string, historyLines?: number): Promise<string | null> =>
    (await readTerminal(target, { historyLines }))?.text ?? null
  /** The same with how the pane is drawn: asked for by the questions' reads (lib/questionController.ts) and by the one
   *  look at words left in a box (core/leftInBox.ts `enterSame`). */
  const captureSized = (target: string, historyLines?: number): Promise<SizedCapture | null> => readTerminal(target, { historyLines, sized: true })
  const terminalActionSucceeded = (result: Awaited<ReturnType<typeof terminals.submitText>>): boolean =>
    result.state === 'succeeded'
  const submitTerminalAction = async (target: string, text: string, options?: SubmitOptions): Promise<TerminalActionResult> => {
    const session = terminalSession(target)
    if (!session) return terminalActionNotStarted('terminal agent is unavailable')
    const lease = await leasedTerminal(session)
    if (!lease) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    if (options?.allowed && !options.allowed()) return terminalActionNotStarted('terminal control revoked')
    const guarded = { ...options, allowed: () => !refused?.(session.agentId) && options?.allowed?.() !== false }
    const result = await typed(session, pinnedControls.has(session.agentId)
      ? terminals.submitTextLease(lease.value, text, guarded)
      : terminals.submitTextForLease(session, lease.value, text, guarded))
    if (result.state !== 'succeeded' && pinnedControls.has(session.agentId)) invalidateTerminalControl(session.agentId)
    return result
  }
  const submitTerminal = async (target: string, text: string, options?: SubmitOptions): Promise<boolean> => {
    return terminalActionSucceeded(await submitTerminalAction(target, text, options))
  }
  const typeTerminal = async (target: string, text: string): Promise<boolean> => {
    const session = terminalSession(target)
    if (!session) return false
    const lease = await leasedTerminal(session)
    if (!lease) return false
    const succeeded = terminalActionSucceeded(await typed(session, terminals.typeLiteralLease(lease.value, text, () => !refused?.(session.agentId))))
    if (!succeeded && pinnedControls.has(session.agentId)) invalidateTerminalControl(session.agentId)
    return succeeded
  }
  const keyTerminalAction = async (target: string, key: string, allowed?: () => boolean, leaveScroll?: true): Promise<TerminalActionResult> => {
    const session = terminalSession(target)
    if (!session) return terminalActionNotStarted('terminal session is unavailable')
    const lease = await leasedTerminal(session)
    if (!lease) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    const current = () => !refused?.(session.agentId) && allowed?.() !== false
    if (!current()) return terminalActionNotStarted('terminal control revoked')
    const result = await typed(session, leaveScroll ? terminals.sendLegacyKeyLease(lease.value, key, current, leaveScroll) : terminals.sendLegacyKeyLease(lease.value, key, current))
    if (result.state !== 'succeeded' && pinnedControls.has(session.agentId)) invalidateTerminalControl(session.agentId)
    return result
  }
  const keyTerminal = async (target: string, key: string, allowed?: () => boolean): Promise<boolean> => {
    return terminalActionSucceeded(await keyTerminalAction(target, key, allowed))
  }
  /**
   * A way to type a person's message into a plain Terminal's shell (core/input.ts `createTerminalMessage`), or why there is
   * none. No control lease can be had there, as one is validated by an engine. What it types, and then its Enter, go in only
   * while the row is still that Terminal in that pane, no uncertain move refuses it and no caller has it pinned: an engine
   * may start there, or the pane be replaced, between any two of these.
   */
  const terminalShell = async (agentId: string): Promise<'ended' | 'unknown' | ((text: string, options?: SubmitOptions) => Promise<TerminalActionResult>)> => {
    const shell = (): RegisteredSession | undefined => {
      const now = resolve(agentId)
      return now && isTerminalEngine(now.engine) && !refused?.(agentId) && !pinnedControls.has(agentId) ? now : undefined
    }
    const session = shell()
    const lease = session ? await terminals.leaseShell(session) : 'unknown'
    if (typeof lease === 'string') return lease
    return (text, options) => terminals.submitTextLease(lease, text, { ...options, allowed: () => {
      const now = shell()
      return now !== undefined && terminals.leaseIsCurrent(lease, now) && options?.allowed?.() !== false
    } })
  }
  const validateTerminal = async (session: RegisteredSession): Promise<boolean> =>
    (await terminals.validate(session)).state === 'alive'
  /**
   * Whether a session's terminal is known to be gone: the agent is dormant, tmux has no such pane, or
   * another process is in it. Not the same question as `validateTerminal`, which is the one to ask before
   * writing to a pane: a probe that could not answer (it timed out, or the process table could not be
   * read) is no reason to write, and no evidence either that the terminal is gone.
   */
  const terminalGone = async (session: RegisteredSession): Promise<boolean> =>
    (await terminals.validate(session)).state === 'gone'
  return {
    pinnedControls, pinTerminalControl, invalidateTerminalControl, captureTerminal, captureSized, submitTerminalAction,
    submitTerminal, typeTerminal, keyTerminalAction, keyTerminal, terminalShell, validateTerminal, terminalGone,
  }
}

export type TerminalControl = ReturnType<typeof createTerminalControl>
