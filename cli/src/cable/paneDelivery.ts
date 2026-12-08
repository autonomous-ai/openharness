// A Needs you card's words to a Harness pane, and plain words to a Harness agent with a card on the dials, by the core's
// delivery (docs/plans/2026-12-08-needs-reply-every-app-design.md, "A Harness tab's card"). `turns.send` answers
// nothing, so a Harness pane's card could not close on "reached" (docs/plans/2026-11-30-notice-reply-design.md, "A
// Harness pane"); a delivery is told back under an id of the devices' own. An engine that takes typing mid-turn (Claude
// Code, Codex) takes one typed into a running turn as that turn's follow-up (#4836, #4850): reached at once. A delivery
// waits for a person's draft to leave the pane's box (#4843), and behind a running turn of an engine typed into between
// turns only, so one still waiting at 20 s is taken back and the dial says the agent is busy; one the pane is already
// taking is waited for, 65 s from the press at most.

import type { AgentView, CoreApi, TurnDelivery } from '../core/api.js'
import type { SendOutcome } from './cableSession.js'

/** Still queued this long after the press: taken back, as the agent is busy with a turn. */
export const PANE_QUEUED_MS = 20_000
/** Being written, waited for this long from the press and no longer. */
export const PANE_WAIT_MS = 65_000
/** Taken back and still not heard of: asked again this often, until it is heard of or the wait ends. A delivery a draft
 *  holds is read again by the core each second, and a take-back that lands during a read is refused with nothing said
 *  (lib/sessionInput.ts `cancelDelivery`); asked once, it was typed once the draft left, after the dial said its agent did
 *  not answer and kept the card, and a press again sent the words twice. One being written refuses each ask, harmlessly. */
const PANE_TAKE_BACK_MS = 1_000
/** `unknown` for words typed into a running turn of an engine that takes typing mid-turn: that turn's follow-up, taken
 *  (lib/sessionInput.ts `TYPED_MID_TURN`, #4850). Its value here: that module is the core's input, which this process
 *  never loads. */
const TYPED_MID_TURN = 'typed_mid_turn'

export interface PaneDeliveryDeps {
  turns: Pick<CoreApi['turns'], 'deliver' | 'cancelDelivery' | 'onDelivery'>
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
type End = 'reached' | 'busy' | 'refused' | 'unknown'

interface Press {
  name: string
  answer(outcome: SendOutcome): void
  /** Its own cancel was asked: only then is a `rejected` `cancelled` the agent being busy. */
  takenBack: boolean
  /** Its take-back's timer, then its wait's: each one's cancel. */
  timers: Array<() => void>
}

const outcome = (end: End, name: string): SendOutcome => {
  if (end === 'reached') return { ok: true }
  if (end === 'busy') return { ok: false, message: `${name} is busy. Say it when it is done.` }
  if (end === 'refused') return { ok: false, message: 'Not sent. Try again.' }
  return { ok: false, message: `${name} did not answer.` }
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

  /** [text] into Harness agent [agentId], answered as the dial says it: reached, busy, refused or no answer. [name] is
   *  the agent's, for the sentences. Each press is a delivery of its own, under a new id. */
  send(agentId: string, text: string, name: string): Promise<SendOutcome> {
    // `dial:`, never `team:` or `program:`: the core treats those as Agent Messages' and acknowledged input's.
    const id = `dial:${this.deps.uuid()}`
    return new Promise((resolve) => {
      const press: Press = { name, answer: resolve, takenBack: false, timers: [] }
      press.timers = [
        this.deps.after(PANE_QUEUED_MS, () => this.takeBack(id, press)),
        this.deps.after(PANE_WAIT_MS, () => this.end(id, press, 'unknown')),
      ]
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

  /** Asks the core to take [press] back, and again each PANE_TAKE_BACK_MS while nothing is heard of it. */
  private takeBack(id: string, press: Press): void {
    // Marked first: a core in this process says `rejected` `cancelled` before its cancel returns. Its return is not read,
    // as it is false from the devices' own process; a delivery the pane already takes is never taken back, and is then
    // heard `delivered`.
    press.takenBack = true
    this.deps.turns.cancelDelivery(id)
    if (this.presses.get(id) === press) press.timers[0] = this.deps.after(PANE_TAKE_BACK_MS, () => this.takeBack(id, press))
  }

  private heard(event: TurnDelivery): void {
    const press = this.presses.get(event.deliveryId)
    if (!press || event.state === 'queued') return
    if (event.state === 'delivered' || event.state === 'started'
      || (event.state === 'unknown' && event.reason === TYPED_MID_TURN)) this.end(event.deliveryId, press, 'reached')
    else if (event.state === 'rejected') this.end(event.deliveryId, press, press.takenBack && event.reason === 'cancelled' ? 'busy' : 'refused')
    else this.end(event.deliveryId, press, 'unknown')
  }

  /** Answers [press] once: its id is forgotten, so a late event for it changes nothing. Fixed words in the log alone. */
  private end(id: string, press: Press, end: End): void {
    this.forget(id, press)
    this.deps.log(`[device] pane words · ${end}`)
    press.answer(outcome(end, press.name))
  }

  private forget(id: string, press: Press): void {
    this.presses.delete(id)
    for (const cancel of press.timers) cancel()
  }
}
