// What a press on a card sends (Diego, 2026-11-30): one a card at a time, to the session that rang it and to no other.

import type { SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { clarifyText, replyText } from './noticeReply.js'
import type { NoticeRules } from './noticeRules.js'
import type { Notices, ReplyPin } from './notices.js'

export interface ReplySendsDeps {
  notices: Pick<Notices, 'claim' | 'card' | 'pin'> & {
    replied(id: string): void
    clarified(id: string): void
    /** Its taking back; none when the desk failed. */
    excuse(agentId: string): (() => void) | undefined
  }
  /** That agent as its list has it now: `session` is the whole key, as a pin's and a ListedAgent's. */
  listed(agentId: string): { session?: string; live: boolean } | undefined
  /** The agent's own route, never the window's selection. */
  send(agentId: string, text: string, what: SendKind): SendOutcome | Promise<SendOutcome>
  clock(): number                  // wall-clock ms
  rules: NoticeRules
  /** A press of Clarify is use of the dial; a Voice's is counted by its own end. */
  used(): void
}

const refused = (message: string): SendOutcome => ({ ok: false, message })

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

  /** Asks the agent that rang card [id] to say it again (Diego, 2026-11-30). The card goes as a Voice's does, and no answer
   *  with it: its agent may ring again past the limits, excused before the send, as a route that types answers seconds
   *  after its agent started, which may ring by then. Taken back when it is not known to have reached. Off, it is as if it
   *  had not been pressed. */
  async clarify(id: string): Promise<SendOutcome> {
    const { notices, rules } = this.deps
    if (!rules.clarify) return refused('Not sent. Try again.')
    this.deps.used()
    // Pinned before the claim, as the desk pins no card that is claimed, and in its tick.
    const card = notices.card(id)
    const pinned = card && notices.pin(id, card.agentId)
    return this.claimed(id, async () => {
      // Claude Code's alone: Diego said yes to no other.
      if (!pinned?.ok || pinned.pin.engine !== 'claude') return refused('Answered elsewhere.')
      const { pin } = pinned
      const takeBack = notices.excuse(pin.agentId)
      let reached = false
      try {
        const outcome = await this.route(pin, clarifyText(pin, this.deps.clock()), 'clarify')
        reached = outcome.ok
        if (reached) notices.clarified(id)
        return outcome
      } finally {
        if (!reached) takeBack?.()
      }
    })
  }

  /** One send answers that card while [run] is under way: every other press of it is told so. */
  private async claimed(id: string, run: () => Promise<SendOutcome>): Promise<SendOutcome> {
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
  private async route(pin: ReplyPin, text: string, what: SendKind): Promise<SendOutcome> {
    const agent = this.deps.listed(pin.agentId)
    if (!agent?.live || agent.session !== pin.session) return refused('Not sent. Its session changed.')
    return this.deps.send(pin.agentId, text, what)
  }
}
