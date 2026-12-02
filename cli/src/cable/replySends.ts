// What a press on a card sends (Diego, 2026-11-30): one a card at a time, to the session that rang it and to no other.

import type { ClarifyOutcome, SendOutcome } from './cableSession.js'
import { clarifyBusy } from './hosts/clarifyTurn.js'
import type { SendKind } from './hosts/types.js'
import { clarifyText, replyText } from './noticeReply.js'
import type { NoticeRules } from './noticeRules.js'
import type { Notices, ReplyPin } from './notices.js'

export interface ReplySendsDeps {
  notices: Pick<Notices, 'claim' | 'card' | 'pin'> & {
    replied(id: string): void
    clarified(id: string): void
  }
  /** That agent as its list has it now: `session` is the whole key, as a pin's and a ListedAgent's. */
  listed(agentId: string): { session?: string; live: boolean; name: string } | undefined
  /** Whether a Clarify's turn can be told for that agent now. */
  takesClarify(agentId: string): boolean
  /** Waits for that agent to rest, for a Clarify: false once the wait is over and it does not. Asked only of one that takes it. */
  rests(agentId: string): Promise<boolean>
  /** The agent's own route, never the window's selection. */
  send(agentId: string, text: string, what: SendKind): SendOutcome | Promise<SendOutcome>
  clock(): number                  // wall-clock ms
  rules: NoticeRules
  /** A press of Clarify is use of the dial; a Voice's is counted by its own end. */
  used(): void
}

const refused = (message: string): SendOutcome => ({ ok: false, message })
const NOT_SENT = 'Not sent. Try again.'

export class ReplySends {
  constructor(private readonly deps: ReplySendsDeps) {}

  /** The person's [words] to the agent that rang the card [pin] names, with its line quoted. The card goes when the route
   *  says they reached it, and on nothing less: a throw may have sent them, so it keeps the card and is the caller's. */
  async voice(pin: ReplyPin, words: string): Promise<SendOutcome> {
    // The quote alone would be a turn the person said nothing in.
    if (!words.trim()) return refused("Didn't catch that")
    return this.claimed(pin.id, async () => {
      const outcome = await this.route(pin, replyText(words, pin, this.deps.clock()), 'card')
      if (outcome.ok) this.deps.notices.replied(pin.id)
      return outcome
    })
  }

  /** Asks the agent that rang card [id] to ask it again, in its own app (Diego, 2026-12-01). It goes to an agent at rest, so
   *  that its start is told from any other: one that works, as the agent that writes its last words after the ring, is waited
   *  for with the card claimed, and what is to hold is asked after that. One whose turn could not be told has no button, and is
   *  sent no words a press from an old list asks for. The card goes as a Voice's does, and no answer with it. One that reached
   *  names its agent, whose app comes forward. Off, it is as if it had not been pressed. */
  async clarify(id: string): Promise<ClarifyOutcome> {
    const { notices, rules } = this.deps
    if (!rules.clarify) return refused(NOT_SENT)
    this.deps.used()
    // Pinned before the claim, as the desk pins no card that is claimed, and in its tick.
    const card = notices.card(id)
    const pinned = card && notices.pin(id, card.agentId)
    return this.claimed(id, async () => {
      // Claude Code's alone: Diego said yes to no other.
      if (!pinned?.ok || pinned.pin.engine !== 'claude') return refused('Answered elsewhere.')
      const { pin } = pinned
      const rests = this.deps.takesClarify(pin.agentId) && await this.deps.rests(pin.agentId)
      if (!notices.card(id)) return refused('Answered elsewhere.')
      const outcome = await this.route(pin, clarifyText(pin, this.deps.clock()), 'clarify', rests)
      if (!outcome.ok) return outcome
      notices.clarified(id)
      return { ok: true, agentId: pin.agentId }
    })
  }

  /** One send answers that card while [run] is under way: every other press of it is told so. */
  private async claimed<T extends SendOutcome>(id: string, run: () => Promise<T>): Promise<T | SendOutcome> {
    const release = this.deps.notices.claim(id)
    if (!release) return refused('Still sending.')
    try {
      return await run()
    } finally {
      release()
    }
  }

  /** [text] to the session that rang, or to none. Nothing is awaited from this check to the route: another session may
   *  stand behind the agent's id by the next tick. */
  private async route(pin: ReplyPin, text: string, what: SendKind, rests = true): Promise<SendOutcome> {
    const agent = this.deps.listed(pin.agentId)
    if (!agent?.live || agent.session !== pin.session) return refused('Not sent. Its session changed.')
    if (what === 'clarify' && !this.deps.takesClarify(pin.agentId)) return refused(NOT_SENT)
    if (!rests) return refused(clarifyBusy(agent.name))
    return this.deps.send(pin.agentId, text, what)
  }
}
