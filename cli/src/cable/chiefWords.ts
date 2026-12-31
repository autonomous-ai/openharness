/**
 * The person's words as a new prompt of an agent on this computer, once they may go (chiefAnswer.ts), and what became of them.
 */
import type { SendOutcome } from './cableSession.js'
import type { Send } from './chiefAnswer.js'
import type { End } from './chiefHeld.js'
import { mayAgain, paneReason, REASONS, type Became } from './chiefSend.js'
import { TYPED_MID_TURN, type PaneEnd } from './paneDelivery.js'

export interface ChiefWordsDeps {
  /** To another app's agent, by its source, which answers once they are typed, held or refused, and tells what came of held ones by [ended].
   *  Undefined for any other agent. [rests]: nobody can say here whether that one does, so it takes none. */
  outside(agentId: string, text: string, ended: (end: End) => void, rests?: true): SendOutcome | Promise<SendOutcome> | undefined
  /** What an app made of words it held. */
  ended(id: string, end: End): void
  /** To a Harness agent running in a pane, by the core's delivery. Undefined for any other. */
  pane(agentId: string, text: string, rests?: true): Promise<{ end: PaneEnd; reason?: string }> | undefined
  /** To any other: one in the cloud, or why there is none. */
  elsewhere(agentId: string, text: string): Promise<Became>
}

export function createChiefWords(deps: ChiefWordsDeps): (send: Send) => Promise<Became> {
  return async ({ id, agentId, text, rests }) => {
    const outside = deps.outside(agentId, text, (end) => deps.ended(id, end), rests)
    if (outside) {
      const sent = await outside
      if (!sent.ok) return { ok: false, reason: sent.message ?? sent.reason ?? REASONS.refused }
      return sent.queued ? { ok: true, held: true, follow: 'held' } : { ok: true, held: false }
    }
    const pane = deps.pane(agentId, text, rests)
    // One in the cloud has no screen that says whether it rests.
    if (!pane) return rests ? { ok: false, reason: REASONS.busy } : deps.elsewhere(agentId, text)
    const { end, reason } = await pane
    if (end === 'refused') return { ok: false, reason: paneReason(reason), ...(mayAgain(reason) && { again: true }) }
    if (end === 'unknown') return { ok: false, reason: REASONS.unknown, unknown: true, follow: 'unknown' }
    if (end === 'queued') return { ok: true, held: true, follow: 'held' }
    // In its box, for when its turn lets it read them: an engine that ends before that never does.
    return { ok: true, held: false, ...(reason === TYPED_MID_TURN && { follow: 'taken' }) }
  }
}
