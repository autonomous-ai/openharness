// What a press on a card sends (Diego, 2026-11-30): one a card at a time, to the session that rang it and to no other.

import type { ClarifyOutcome, SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { clarifyText, replyText } from './noticeReply.js'
import { clarifies, type NoticeRules } from './noticeRules.js'
import type { Notices, ReplyPin } from './notices.js'
import type { DeviceTell } from './outsideHolds.js'

export interface ReplySendsDeps {
  notices: Pick<Notices, 'claim' | 'card' | 'pin'> & {
    replied(id: string): void
    clarified(id: string): void
  }
  /** That agent as its list has it now: `session` is the whole key, as a pin's and a ListedAgent's. */
  listed(agentId: string): { session?: string; live: boolean; name: string } | undefined
  /** Whether a Clarify's turn can be told for that agent now. */
  takesClarify(agentId: string): boolean
  /** The sentence the agent's source answers its voice with (`voiceRefusal`), or none. Claude Code with no route has Reply
   *  on its card so that the press says what to do, as its voice would (#4829). */
  refusal(agentId: string): string | undefined
  /** The wait for a route that may still come to an agent `refusal` refuses (`HostSource.routeSoon`), or none. */
  routeSoon(agentId: string): Promise<unknown> | undefined
  /** The agent's own route, never the window's selection. [tell] is the dial told later of words held for a busy agent. */
  send(agentId: string, text: string, what: SendKind, tell?: DeviceTell): SendOutcome | Promise<SendOutcome>
  clock(): number                  // wall-clock ms
  rules: NoticeRules
  /** A press of Clarify is use of the dial; a Voice's is counted by its own end. */
  used(): void
  /** A Voice's words reached the agent of quota row [id] (Needs.quotaPin, #5343): that row goes, so a press again finds none. */
  quotaReplied(agentId: string, id: string): void
}

const refused = (message: string): SendOutcome => ({ ok: false, message })
const NOT_SENT = 'Not sent. Try again.'

export class ReplySends {
  constructor(private readonly deps: ReplySendsDeps) {}

  /** The person's [words] to the agent that rang the card [pin] names, with its line quoted; a quota stop's row asked
   *  nothing, so its words go as they are (#5343). The card or row goes when the route says they reached it, and on nothing
   *  less: a throw may have sent them, so it keeps them and is the caller's. */
  async voice(pin: ReplyPin, words: string, tell?: DeviceTell): Promise<SendOutcome> {
    // The quote alone would be a turn the person said nothing in.
    if (!words.trim()) return refused("Didn't catch that")
    return this.claimed(pin.id, async () => {
      const text = pin.quota ? words : replyText(words, pin, this.deps.clock())
      const outcome = await this.route(pin, text, 'card', tell)
      if (outcome.ok) {
        if (pin.quota) this.deps.quotaReplied(pin.agentId, pin.id)
        else this.deps.notices.replied(pin.id)
      }
      return outcome
    })
  }

  /** Asks the agent that rang card [id] to ask it again, in its own app (Diego, 2026-12-01). It goes at once, whatever its
   *  agent does, queued behind a turn as words typed in its chat are (Diego, 2026-12-03): one with a background task never
   *  rests, so a wait for its rest refused it every time. One whose turn could not be told has no button, and is sent no
   *  words a press from an old list asks for. The card goes as a Voice's does, and no answer with it. One that reached names
   *  its agent, whose app comes forward. Off, it is as if it had not been pressed. */
  async clarify(id: string, tell?: DeviceTell): Promise<ClarifyOutcome> {
    const { notices, rules } = this.deps
    if (!rules.clarify) return refused(NOT_SENT)
    this.deps.used()
    // Pinned before the claim, as the desk pins no card that is claimed, and in its tick.
    const card = notices.card(id)
    const pinned = card && notices.pin(id, card.agentId)
    return this.claimed(id, async () => {
      // Claude Code's and Codex's alone (clarifies).
      if (!pinned?.ok || !clarifies(pinned.pin.engine)) return refused('Answered elsewhere.')
      const { pin } = pinned
      const outcome = await this.route(pin, clarifyText(pin, this.deps.clock()), 'clarify', tell)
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
   *  stand behind the agent's id by the next tick. A wait for a route that may still come is before it, and every check
   *  is made again after it. */
  private async route(pin: ReplyPin, text: string, what: SendKind, tell?: DeviceTell, waited = false): Promise<SendOutcome> {
    const agent = this.deps.listed(pin.agentId)
    if (!agent?.live || agent.session !== pin.session) return refused('Not sent. Its session changed.')
    // A route that would not take the words is told before Clarify's turn, whose refusal would hide what to do.
    const sentence = this.deps.refusal(pin.agentId)
    if (sentence) {
      // Asked only here, so a press a route reaches waits for nothing: Claude Code's mod polls within moments of the devices'
      // start, and a press before it was told to enable a plugin that was on (#4829). Waited for once.
      const soon = waited ? undefined : this.deps.routeSoon(pin.agentId)
      if (!soon) return refused(sentence)
      await soon
      return this.route(pin, text, what, tell, true)
    }
    if (what === 'clarify' && !this.deps.takesClarify(pin.agentId)) return refused(NOT_SENT)
    return this.deps.send(pin.agentId, text, what, tell)
  }
}
