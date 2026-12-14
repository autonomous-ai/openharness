// A Needs you card's words to a Harness pane, and plain words to a Harness agent with a card on the dials, by the core's
// delivery (docs/plans/2026-12-08-needs-reply-every-app-design.md, "A Harness tab's card"). `turns.send` answers
// nothing, so a Harness pane's card could not close on "reached" (docs/plans/2026-11-30-notice-reply-design.md, "A
// Harness pane"); a delivery is told back under an id of the devices' own. An engine that takes typing mid-turn (Claude
// Code, Codex) takes one typed into a running turn as that turn's follow-up (#4836, #4850): reached at once. One the core
// holds (behind a person's draft, #4843, or another delivery on its way) it types once it can: the dial is told so, and
// nothing here takes it back. #4859 took one still held at 20 s back and told the Pro its agent was busy, a second busy
// check on top of the core's own delivery (#5173).

import type { AgentView, CoreApi, TurnDelivery } from '../core/api.js'
import { isMessageHold, type MessageHold } from '../lib/messageHolds.js'
import type { SendOutcome } from './cableSession.js'

/** Heard `queued` and nothing more this long: answered queued. The core says `queued` for a delivery it types at once as
 *  well as for one it holds (lib/sessionInput.ts `submitNow`, `enqueue`), so one being typed now is given this long to be
 *  heard taken or refused first; a few seconds, as the Pro waits on its sending screen for the answer. */
export const PANE_QUEUED_MS = 3_000
/** Nothing heard of it at all, waited for this long from the press and no longer. */
export const PANE_WAIT_MS = 65_000
/** `unknown` for words typed into a running turn of an engine that takes typing mid-turn: that turn's follow-up, taken
 *  (lib/sessionInput.ts `TYPED_MID_TURN`, #4850). Its value here: that module is the core's input, which this process
 *  never loads. */
const TYPED_MID_TURN = 'typed_mid_turn'

export interface PaneDeliveryDeps {
  turns: Pick<CoreApi['turns'], 'deliver' | 'onDelivery'>
  uuid(): string
  /** A timer; its return cancels it (devices.ts `timerIn`). */
  after(ms: number, run: () => void): () => void
  log(line: string): void
}

/** A Harness agent the core can deliver to: listed, its engine running (`active`), in a pane (a cloud agent has none). */
export function paneAgent(agents: Pick<CoreApi['agents'], 'byAgent'>, agentId: string): AgentView | undefined {
  const agent = agents.byAgent(agentId)
  return agent?.active && agent.runtimes.length > 0 ? agent : undefined
}

/** What a press became, as its log line says it. */
type End = 'reached' | 'queued' | 'refused' | 'unknown'

interface Press {
  name: string
  answer(outcome: SendOutcome): void
  /** Its wait's timer, then its grace's once it is heard queued: each one's cancel. */
  timers: Array<() => void>
}

const outcome = (end: End, name: string, reason?: string): SendOutcome => {
  if (end === 'reached') return { ok: true }
  // Ok: the core holds the words and types them once, so the card goes and a press again would send them twice.
  if (end === 'queued') return { ok: true, queued: true }
  if (end === 'refused') return { ok: false, message: refusal(reason) }
  return { ok: false, message: `${name} did not answer.` }
}

/**
 * The dial's line for words a screen in the agent's pane held, and where it is answered: the dial does not show such a
 * screen (Claude Code's menu at a usage limit is drawn as its turn ends, after the core stops looking for one). Its card
 * names the agent, so the line does not. Each is one line of the Pro's Needs page, 340 px of its 20 px Inter, which its
 * firmware's test measures and draws whole (devices/harness-device/firmware/test/test_touch_ui.py reads them here).
 */
export const HELD_LINES = {
  question: 'Not sent. Answer on the computer.',
  permission: 'Not sent. Allow on the computer.',
  screen: 'Not sent. Finish on the computer.',
  withheld: 'Not sent. Words wait in its prompt.',
} as const

function refusal(reason?: string): string {
  if (reason && isMessageHold(reason) && reason !== 'screen_unreadable') return heldBy(reason)
  // Typed, its Enter withheld: a screen opened between the two, and the words wait in the prompt box (lib/sessionInput.ts).
  // A press again cannot pass them: the core types into no box with words in it (core/input.ts `deliveryHold`).
  if (reason === 'enter_withheld') return HELD_LINES.withheld
  return 'Not sent. Try again.'
}

/** A screen in its pane that Enter would answer, which the core never types into (lib/messageHolds.ts): what waits there.
 *  A press again cannot pass it, so "Try again" is never the answer, as it was to every Reply after Claude Code's menu at
 *  a usage limit (#5324). A screen that could not be read is the one a press again can pass. */
function heldBy(hold: MessageHold): string {
  if (hold === 'question_open') return HELD_LINES.question
  if (hold === 'permission_open') return HELD_LINES.permission
  return HELD_LINES.screen
}

export class PaneDelivery {
  /** Each press not yet answered, by its delivery id. */
  private readonly presses = new Map<string, Press>()
  private readonly unhear: () => void

  constructor(private readonly deps: PaneDeliveryDeps) {
    // One listener for every press: inside the core's process (`HARNESSD_SERVICES=none`, Harness OS) it hears every
    // service's deliveries, and an id not one of these presses settles nothing.
    this.unhear = deps.turns.onDelivery((event) => this.heard(event))
  }

  /** [text] into Harness agent [agentId], answered as the dial says it: reached, queued, refused or no answer. [name] is
   *  the agent's, for the sentences. Each press is a delivery of its own, under a new id. */
  send(agentId: string, text: string, name: string): Promise<SendOutcome> {
    // `dial:`, never `team:` or `program:`: the core treats those as Agent Messages' and acknowledged input's.
    const id = `dial:${this.deps.uuid()}`
    return new Promise((resolve) => {
      const press: Press = { name, answer: resolve, timers: [] }
      press.timers = [this.deps.after(PANE_WAIT_MS, () => this.end(id, press, 'unknown'))]
      // Known before it is delivered: a core in this process may say what became of it before `deliver` returns.
      this.presses.set(id, press)
      try {
        this.deps.turns.deliver(agentId, text, id)
      } catch (error) {
        // It may have reached the core: the caller's, as any send that throws, with nothing left waiting here.
        this.forget(id, press)
        throw error
      }
    })
  }

  /** The devices stop: nothing more is heard, and each press waiting is answered that its agent did not answer. */
  stop(): void {
    this.unhear()
    for (const [id, press] of this.presses) this.end(id, press, 'unknown')
  }

  private heard(event: TurnDelivery): void {
    const press = this.presses.get(event.deliveryId)
    if (!press) return
    if (event.state === 'queued') {
      if (press.timers.length === 1) press.timers.push(this.deps.after(PANE_QUEUED_MS, () => this.end(event.deliveryId, press, 'queued')))
    } else if (event.state === 'delivered' || event.state === 'started'
      || (event.state === 'unknown' && event.reason === TYPED_MID_TURN)) this.end(event.deliveryId, press, 'reached')
    else if (event.state === 'rejected') this.end(event.deliveryId, press, 'refused', event.reason)
    else this.end(event.deliveryId, press, 'unknown')
  }

  /** Answers [press] once: its id is forgotten, so a late event for it changes nothing. Fixed words in the log alone. */
  private end(id: string, press: Press, end: End, reason?: string): void {
    this.forget(id, press)
    this.deps.log(`[device] pane words · ${end}`)
    press.answer(outcome(end, press.name, reason))
  }

  private forget(id: string, press: Press): void {
    this.presses.delete(id)
    for (const cancel of press.timers) cancel()
  }
}
