/**
 * The person's decision, sent to an agent by Chief (devices/harness-pro/docs/chief.md, `chiefSend`). A voice note on the Pro
 * may be answered before anything is known of it (cableHost.ts `sendTurn`); Chief tells the person "sent" and lights the
 * Pro green, so here an answer is what became of the words, waited for, and never a guess. A refusal is a sentence Chief
 * can say.
 */
import { isMessageHold } from '../lib/messageHolds.js'
import type { SendOutcome } from './cableSession.js'
import type { PaneEnd } from './paneDelivery.js'

export type Sent = { ok: true; held: boolean } | { ok: false; reason: string }

export interface ChiefSendDeps {
  /** Reads this computer's agents again: the devices' copy is a moment old, and one made since is in no list of theirs. */
  refresh(): Promise<void>
  /** To another app's agent on this computer, by its source, which answers once they are typed, held or refused.
   *  Undefined for any other agent. */
  outside(agentId: string, text: string): SendOutcome | Promise<SendOutcome> | undefined
  /** To a Harness agent running in a pane here, by the core's delivery. Undefined for any other. */
  pane(agentId: string, text: string): Promise<{ end: PaneEnd; reason?: string }> | undefined
  /** An agent took them. */
  taken(agentId: string): void
  log(line: string): void
}

const no = (reason: string): Sent => ({ ok: false, reason })
export const REASONS = {
  gone: 'It is not there any more.',
  question: 'It has a question open on its screen.',
  permission: 'It is asking for permission on its screen. That is answered at the keyboard.',
  screen: 'Something is open on its screen. It takes no words until that is closed.',
  draft: 'Words already wait in its prompt. They have to be sent or cleared first.',
  full: 'Too many messages wait for it already.',
  refused: 'It did not take them. Try again.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
  elsewhere: 'Chief cannot send to an agent on another computer yet.',
} as const

/** Why the core did not type them, as a sentence (lib/sessionInput.ts, lib/messageHolds.ts). */
function paneReason(reason = ''): string {
  if (reason === 'question_open' || reason === 'resume_open') return REASONS.question
  if (reason === 'permission_open') return REASONS.permission
  if (reason === 'draft_open' || reason === 'enter_withheld' || reason.startsWith('left_in_box')) return REASONS.draft
  // A screen that could not be read may be read a moment later.
  if (isMessageHold(reason) && reason !== 'screen_unreadable' && reason !== 'prompt_hidden') return REASONS.screen
  if (reason === 'agent_gone' || reason.startsWith('runtime_gone') || reason === 'stopped') return REASONS.gone
  return reason === 'queue_full' ? REASONS.full : REASONS.refused
}

export function createChiefSend(deps: ChiefSendDeps): (to: { agentId: string; text: string }) => Promise<Sent> {
  const send = async (agentId: string, text: string): Promise<Sent> => {
    await deps.refresh()
    const outside = deps.outside(agentId, text)
    if (outside) {
      const sent = await outside
      return sent.ok ? { ok: true, held: sent.queued === true } : no(sent.message ?? sent.reason ?? REASONS.refused)
    }
    const pane = deps.pane(agentId, text)
    if (pane) {
      const { end, reason } = await pane
      if (end === 'reached' || end === 'queued') return { ok: true, held: end === 'queued' }
      return no(end === 'refused' ? paneReason(reason) : REASONS.unknown)
    }
    return no(REASONS.elsewhere)
  }
  return async ({ agentId, text }) => {
    const sent = await send(agentId, text)
    // Its reason alone, a fixed sentence or an app's own: never the agent or a word of what was sent.
    deps.log(`[chief] send · ${sent.ok ? (sent.held ? 'held' : 'taken') : 'refused'}`)
    if (sent.ok && !sent.held) deps.taken(agentId)
    return sent
  }
}
