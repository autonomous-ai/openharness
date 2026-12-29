/**
 * The person's decision, sent to an agent by Chief (devices/harness-pro/docs/chief.md, `chiefSend`). A voice note on the Pro
 * may be answered before anything is known of it (cableHost.ts `sendTurn`); Chief tells the person "sent" and lights the
 * Pro green, so here an answer is what became of the words, waited for, and never a guess. A refusal is a sentence Chief
 * can say.
 */
import { isMessageHold } from '../lib/messageHolds.js'
import type { SendOutcome } from './cableSession.js'
import { answerTo, type OpenQuestion, type QuestionAnswer } from './chiefQuestion.js'
import type { PaneEnd } from './paneDelivery.js'

export type Sent = { ok: true; held: boolean } | { ok: false; reason: string }

/** The longest Chief waits for an answer. The Pro's light thinks for a minute at most from the person's last word
 *  (chiefPro.ts THINK_MS), and what they said is heard and Chief's answer spoken in that same minute. */
export const SEND_MS = 40_000

/** [machine]: the computer that agent is on, where Chief knows it. */
export interface ChiefWords { agentId: string; text: string; machine?: string }

export interface ChiefSendDeps {
  /** Reads this computer's agents again: the devices' copy is a moment old, and one made since is in no list of theirs. */
  refresh(): Promise<void>
  /** To another app's agent on this computer, by its source, which answers once they are typed, held or refused.
   *  Undefined for any other agent. */
  outside(agentId: string, text: string): SendOutcome | Promise<SendOutcome> | undefined
  /** What that agent has open on its screen, as its computer last said. */
  question(agentId: string): OpenQuestion | undefined
  /** Answers it on the computer it is on. Undefined when it was open no more, and nothing was typed. */
  answer(agentId: string, answer: QuestionAnswer): Promise<Sent | undefined>
  /** To a Harness agent running in a pane here, by the core's delivery. Undefined for any other. */
  pane(agentId: string, text: string): Promise<{ end: PaneEnd; reason?: string }> | undefined
  /** To any other: over a line to the computer it is on (chiefLine.ts), which answers for one that is nowhere too. */
  elsewhere(words: ChiefWords): Promise<Sent>
  /** An agent took them. */
  taken(agentId: string): void
  log(line: string): void
}

const no = (reason: string): Sent => ({ ok: false, reason })
export const REASONS = {
  gone: 'It is not there any more.',
  stopped: 'It is not running.',
  question: 'It waits for an answer on its screen.',
  permission: 'It is asking for permission on its screen. That is answered at the keyboard.',
  screen: 'Something is open on its screen. It takes no words until that is closed.',
  draft: 'Words already wait in its prompt. They have to be sent or cleared first.',
  full: 'Too many messages wait for it already.',
  refused: 'It did not take them. Try again.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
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

export function createChiefSend(deps: ChiefSendDeps): (words: ChiefWords) => Promise<Sent> {
  const send = async (words: ChiefWords): Promise<Sent> => {
    const { agentId, text } = words
    await deps.refresh()
    const outside = deps.outside(agentId, text)
    if (outside) {
      const sent = await outside
      return sent.ok ? { ok: true, held: sent.queued === true } : no(sent.message ?? sent.reason ?? REASONS.refused)
    }
    const open = deps.question(agentId)
    // A permission is never answered. Whether it still stands there, its screen says below, as for any words.
    if (open && !open.permission) {
      const answer = answerTo(open, text)
      if (!('reason' in answer)) {
        const answered = await deps.answer(agentId, answer)
        if (answered) return answered
      } else if (!open.queued) return no(answer.reason)
    }
    const pane = deps.pane(agentId, text)
    if (pane) {
      const { end, reason } = await pane
      if (end === 'reached' || end === 'queued') return { ok: true, held: end === 'queued' }
      return no(end === 'refused' ? paneReason(reason) : REASONS.unknown)
    }
    return deps.elsewhere(words)
  }
  return async (words) => {
    const began = performance.now()
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<Sent>((resolve) => { timer = setTimeout(() => resolve(no(REASONS.unknown)), SEND_MS) })
    const sent = await Promise.race([send(words), late]).finally(() => clearTimeout(timer))
    // One of our own sentences by its name. Any other may hold a computer's name or the agent's own choices.
    const why = sent.ok ? undefined : Object.entries(REASONS).find(([, reason]) => reason === sent.reason)?.[0] ?? 'other'
    deps.log(`[chief] send · ${sent.ok ? (sent.held ? 'held' : 'taken') : `refused · ${why}`} · ${Math.round(performance.now() - began)}ms`)
    if (sent.ok && !sent.held) deps.taken(words.agentId)
    return sent
  }
}
