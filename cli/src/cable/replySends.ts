// The send of what answers a card (Diego, 2026-11-30): one a card at a time, to the session that rang it and to no other.

import type { SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { replyText } from './noticeReply.js'
import type { Notices, ReplyPin } from './notices.js'

export interface ReplySendsDeps {
  notices: Pick<Notices, 'claim' | 'replied'>
  /** That agent as its list has it now: `session` is the whole key, as a pin's and a ListedAgent's. */
  listed(agentId: string): { session?: string; live: boolean } | undefined
  /** The agent's own route, never the window's selection. */
  send(agentId: string, text: string, what: SendKind): SendOutcome | Promise<SendOutcome>
  clock(): number                  // wall-clock ms
}

const refused = (message: string): SendOutcome => ({ ok: false, message })

export class ReplySends {
  constructor(private readonly deps: ReplySendsDeps) {}

  /** The person's [words] to the agent that rang the card [pin] names, with its line quoted. The card goes when the route
   *  says they reached it, and on nothing less: a throw may have sent them, so it keeps the card and is the caller's. */
  async voice(pin: ReplyPin, words: string): Promise<SendOutcome> {
    // The quote alone would be a turn the person said nothing in.
    if (!words.trim()) return refused("Didn't catch that")
    const release = this.deps.notices.claim(pin.id)
    if (!release) return refused('Still sending.')
    try {
      // Nothing is awaited from this check to the route: another session may stand behind the agent's id by the next tick.
      const agent = this.deps.listed(pin.agentId)
      if (!agent?.live || agent.session !== pin.session) return refused('Not sent. Its session changed.')
      const outcome = await this.deps.send(pin.agentId, replyText(words, pin, this.deps.clock()), 'card')
      if (outcome.ok) this.deps.notices.replied(pin.id)
      return outcome
    } finally {
      release()
    }
  }
}
