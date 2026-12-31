// A Needs you card's words to a Harness pane, and plain words to a Harness agent on the dials, by the core's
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
import type { Seen } from './chiefHeld.js'
import type { DeviceTell } from './outsideHolds.js'
import type { ToastLine } from './toastLine.js'

/** Heard `queued` and nothing more this long: answered queued. The core says `queued` for a delivery it types at once as
 *  well as for one it holds (lib/sessionInput.ts `submitNow`, `enqueue`), so one being typed now is given this long to be
 *  heard taken or refused first; a few seconds, as the Pro waits on its sending screen for the answer. */
export const PANE_QUEUED_MS = 3_000
/** Nothing heard of it at all, waited for this long from the press and no longer. */
export const PANE_WAIT_MS = 65_000
/** Typed into the pane, how long the start of its turn is waited for (deliver): a prompt hook says it a fraction of a
 *  second later, on a loaded computer some seconds. Never seen, nobody knows whether the engine took them. */
export const PANE_TAKEN_MS = 15_000
/** How long plain words answered at once (sendTold) are listened for, then nothing. The core keeps no hard bound: words
 *  held behind a turn of an engine that takes no typing mid-turn are refused `queue_expired` only when that turn ends and
 *  the queue is next read (lib/sessionInput.ts `dropExpired`). A refusal later than this, rare, goes untold. */
export const PANE_TOLD_MS = 30 * 60_000
/** At most this many plain words listened for at once: one more and the oldest goes, telling nothing. */
export const PANE_TOLD_MAX = 32
/** How long the devices, as they stop, wait for what the core makes of words still unanswered: the 1 s it gives a paste
 *  under way at its own stop, and a little. With the cable's last write (cableSession.ts `LAST_WRITE_MS`) it fits the
 *  1.5 s a service has to stop. */
export const SETTLE_WITHIN_MS = 1_100
/** `unknown` for words typed into a running turn of an engine that takes typing mid-turn: that turn's follow-up, taken
 *  (lib/sessionInput.ts `TYPED_MID_TURN`, #4850). Its value here: that module is the core's input, which this process
 *  never loads. */
export const TYPED_MID_TURN = 'typed_mid_turn'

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

/** What became of the words, for the dial's counts (dialUsage.ts), to the end the core tells: `typed` into the pane, which more
 *  follows, then once `started` (their turn), `queued` (into a running turn, its follow-up), `refused` (never sent: untyped, or
 *  typed and their Enter withheld) or `unknown` (nobody can tell). */
export type WordsFate = 'typed' | 'started' | 'queued' | 'refused' | 'unknown'
/** Told each of these, with the core's own reason. */
type Fated = (fate: WordsFate, reason?: string) => void

/** What a press became, as its log line says it. */
type End = 'reached' | 'queued' | 'refused' | 'unknown'
export type PaneEnd = End
/** What that agent does now, as its own screen shows it. Undefined while it cannot be read. */
type StateOf = () => Promise<Pick<Seen, 'state' | 'coming'> | undefined>

interface Press {
  /** What it became, once. */
  answer(end: End, reason?: string): void
  /** Answered already (sendTold): held is not an end, so it takes no grace and waits for what the core makes of it. */
  told: boolean
  /** Of a delivery reached only once its engine took it (deliver), where typed into the pane is enough for a dial's own
   *  press. Known to rest, it holds nothing. */
  state?: StateOf
  /** It goes now or not at all: held, it is taken back, once. */
  isNow?: 'now' | 'takenBack'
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
  // Nor can it pass words that may be there while the prompt cannot be read (`LEFT_UNREADABLE`).
  if (reason === 'enter_withheld' || reason === 'left_in_box_unreadable') return HELD_LINES.withheld
  return 'Not sent. Try again.'
}

/** A screen in its pane that Enter would answer, which the core never types into (lib/messageHolds.ts): what waits there.
 *  A press again cannot pass it, so "Try again" is never the answer, as it was to every Reply after Claude Code's menu at
 *  a usage limit (#5324). A screen that could not be read is the one a press again can pass. */
function heldBy(hold: MessageHold): string {
  if (hold === 'question_open' || hold === 'resume_open') return HELD_LINES.question
  if (hold === 'permission_open') return HELD_LINES.permission
  return HELD_LINES.screen
}

/** The toast for words the core refused (sendTold): an agent or its engine gone before the paste (`stopped`: a restart
 *  started none again) is gone; words typed, their Enter withheld, wait in its prompt box, which said again they would
 *  land behind (#6372); any other refusal (a screen open, a draft, a queue full or expired) refused. */
function refusedLine(name: string, reason?: string): ToastLine {
  if (reason === 'enter_withheld') return { kind: 'withheld' }
  return reason === 'agent_gone' || reason === 'runtime_gone_pre_paste' || reason === 'stopped' ? { kind: 'gone', name } : { kind: 'refused', app: 'harness' }
}

export class PaneDelivery {
  /** Each press not yet answered, by its delivery id. */
  private readonly presses = new Map<string, Press>()
  /** Each press's words still followed for the counts, by delivery id, oldest first: past the press's own answer, which
   *  `delivered` gives. */
  private readonly followed = new Map<string, { fate: Fated; cancel: () => void }>()
  private readonly unhear: () => void
  /** Ends `settle`'s wait, told as the last press is answered. */
  private settled: (() => void) | undefined
  /** No link to the core is up (`coreLinked`): always so inside the core's process, whose shutdown does not await the devices'
   *  stop, so what they save there must not wait behind an answer. */
  private linkDown = true

  constructor(private readonly deps: PaneDeliveryDeps) {
    // One listener for every press: inside the core's process (`HARNESSD_SERVICES=none`, Harness OS) it hears every
    // service's deliveries, and an id not one of these presses settles nothing.
    this.unhear = deps.turns.onDelivery((event) => this.heard(event))
  }

  /** [text] into Harness agent [agentId], answered as the dial says it: reached, queued, refused or no answer. [name] is
   *  the agent's, for the sentences. Each press is a delivery of its own, under a new id. [fate]: the counts'. */
  send(agentId: string, text: string, name: string, fate?: (fate: WordsFate) => void): Promise<SendOutcome> {
    return new Promise((resolve, reject) => {
      try {
        this.press(agentId, text, {}, (end, reason) => resolve(outcome(end, name, reason)), fate)
      } catch (error) {
        reject(error)
      }
    })
  }

  /** For Chief, which says "Sent" by it: reached once the engine took the words, never as they are typed, which an engine
   *  that hangs has too; and held unless by its [state] it rests, as Chief says "it gets them when it finishes" by it. With
   *  the core's own reason: Chief's sentences are its own. [isNow]: Chief's own words, in Auto. They go only while it rests
   *  with an empty box, and are taken back where the core holds them for a draft or a turn that began meanwhile: they came
   *  right behind what the person had typed there themselves. Nor while other words are on their way to it, which its screen
   *  shows only once they are typed: the person's own answer, sent from a window a moment before. [fate]: what the core makes of
   *  them, past this answer too: words it held it may refuse minutes later (chiefWaits.ts). */
  async deliver(agentId: string, text: string, state: StateOf, isNow = false, fate?: Fated): Promise<{ end: End; reason?: string }> {
    if (isNow) {
      const is = await state().catch(() => undefined)
      if (is?.state !== 'rests' || is.coming) return { end: 'refused', reason: 'not_resting' }
    }
    return new Promise((resolve, reject) => {
      try {
        this.press(agentId, text, { state, ...(isNow && { isNow: 'now' as const }) }, (end, reason) => resolve({ end, reason }), fate)
      } catch (error) {
        reject(error)
      }
    })
  }

  /** Plain words to a Harness agent with no card on the dials (#5497): answered ok at once, as `turns.send` answered them,
   *  so the reply is no slower, and [tell] the device later only when the core refused them: words it does not know the
   *  end of may be in the pane already, and a "Not sent" there would have them said again. [name] is the agent's.
   *  [fate]: the counts'. */
  sendTold(agentId: string, text: string, name: string, tell: DeviceTell | undefined, fate?: (fate: WordsFate) => void): SendOutcome {
    const oldest = [...this.presses].find(([, press]) => press.told)
    if (oldest && [...this.presses.values()].filter((press) => press.told).length >= PANE_TOLD_MAX) this.end(...oldest, 'unknown')
    this.press(agentId, text, { told: true }, (end, reason) => {
      const line = end === 'refused' ? refusedLine(name, reason) : undefined
      if (line) tell?.say(line)
    }, fate)
    return { ok: true }
  }

  /** One delivery of [text] under a new id, [answer] told once what became of it. A deliver that throws is the caller's. */
  private press(agentId: string, text: string, { told = false, state, isNow }: Partial<Pick<Press, 'told' | 'state' | 'isNow'>>, answer: Press['answer'], fate?: Fated): void {
    // `dial:`, never `team:` or `program:`: the core treats those as Agent Messages' and acknowledged input's.
    const id = `dial:${this.deps.uuid()}`
    const press: Press = { answer, told, state, isNow, timers: [] }
    press.timers = [this.deps.after(told ? PANE_TOLD_MS : PANE_WAIT_MS, () => this.end(id, press, 'unknown'))]
    // Known before it is delivered: a core in this process may say what became of it before `deliver` returns.
    this.presses.set(id, press)
    if (fate) this.follow(id, fate)
    try {
      this.deps.turns.deliver(agentId, text, id)
    } catch (error) {
      // It may have reached the core: the caller's, as any send that throws, with nothing left waiting here.
      this.forget(id, press)
      this.unfollow(id)
      throw error
    }
  }

  /** At most PANE_TOLD_MAX, each for PANE_TOLD_MS: one the core never answers, as one a core that went held, ends unknown. */
  private follow(id: string, fate: Fated): void {
    this.followed.set(id, { fate, cancel: this.deps.after(PANE_TOLD_MS, () => this.fated(id, 'unknown')) })
    if (this.followed.size > PANE_TOLD_MAX) this.fated(this.followed.keys().next().value!, 'unknown')
  }

  private unfollow(id: string): void {
    this.followed.get(id)?.cancel()
    this.followed.delete(id)
  }

  /** Tells whoever counts or follows those words [said] of them; any but `typed` is the last. */
  private fated(id: string, said: WordsFate, reason?: string): void {
    const words = this.followed.get(id)
    if (said !== 'typed') this.unfollow(id)
    words?.fate(said, reason)
  }

  /** The devices stop, on `harness stop` beside the core, which says what became of each press before it goes (#6058): over
   *  once it has, or after SETTLE_WITHIN_MS. A press it said `queued` of may be being typed, so none is called "Not sent"
   *  here. With none unanswered, or no link for an answer to come over, over at once. */
  async settle(): Promise<void> {
    // A new core already up reads as the one that held them, and is waited for to the end: nothing here tells the two apart.
    if (this.presses.size === 0 || this.linkDown) return
    await new Promise<void>((resolve) => {
      const cancel = this.deps.after(SETTLE_WITHIN_MS, resolve)
      this.settled = () => { cancel(); resolve() }
    })
    // A card's answer reaches its dial's session through promises: one turn of the loop lets the last one there.
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  }

  /** The link to the core came up or dropped. No press ends by it: the same core may be back, and tells then what became of
   *  each meanwhile (core/main.ts `untilDelivered`). Only a stop's wait does. */
  coreLinked(up: boolean): void {
    this.linkDown = !up
    if (!up) this.settled?.()
  }

  /** The devices stop: nothing more is heard, and each press waiting is answered that its agent did not answer. The counts
   *  are told nothing: they stop too, and words unanswered by then count as nothing. */
  stop(): void {
    this.unhear()
    for (const id of [...this.followed.keys()]) this.unfollow(id)
    for (const [id, press] of this.presses) this.end(id, press, 'unknown')
  }

  private heard(event: TurnDelivery): void {
    if (event.state !== 'queued') this.fated(event.deliveryId, event.state === 'delivered' ? 'typed' : event.state === 'rejected' ? 'refused'
      : event.state === 'unknown' && event.reason === TYPED_MID_TURN ? 'queued' : event.state, event.reason)
    const press = this.presses.get(event.deliveryId)
    if (!press) return
    if (event.state === 'queued') {
      if (!press.told && press.timers.length === 1) {
        this.held(event.deliveryId, press)
        if (press.isNow) this.takeBack(event.deliveryId, press)
      }
    } else if (event.state === 'delivered' && press.state) {
      // Typed, so held no more: what is left is whether its engine takes it.
      for (const cancel of press.timers) cancel()
      press.timers = [this.deps.after(PANE_TAKEN_MS, () => this.end(event.deliveryId, press, 'unknown'))]
    } else if (event.state === 'delivered' || event.state === 'started'
      || (event.state === 'unknown' && event.reason === TYPED_MID_TURN)) this.end(event.deliveryId, press, 'reached', event.reason)
    else if (event.state === 'rejected') this.end(event.deliveryId, press, 'refused', event.reason)
    else this.end(event.deliveryId, press, 'unknown')
  }

  /** Heard queued: held, when nothing more is heard for a moment. An agent at rest holds nothing: a loaded computer takes
   *  longer than that to type into it, so for one that has to be busy it is waited on. So are words in its box that did
   *  not stand there [before]: they may be these, half typed, and ones that stay are a person's, which hold these. */
  private held(id: string, press: Press, before?: Seen['state']): void {
    press.timers.push(this.deps.after(PANE_QUEUED_MS, () => {
      if (!press.state) return this.end(id, press, 'queued')
      // What is on its way by now is these words themselves, so that is not asked.
      void press.state().catch(() => undefined).then((is) => {
        const state = is?.state
        // Heard of meanwhile.
        if (this.presses.get(id) !== press || press.timers.length === 1) return
        if (state === 'rests' || (state === 'draft' && before !== 'draft')) this.held(id, press, state)
        // The core says whether it could be taken back; until then nobody knows.
        else if (press.isNow) { this.cancel(id, press); this.held(id, press, state) }
        else this.end(id, press, 'queued')
      })
    }))
  }

  /** Its agent rested as it went. Where it does no more, the core holds it for that. */
  private takeBack(id: string, press: Press): void {
    void press.state!().catch(() => undefined).then((is) => {
      if (this.presses.get(id) === press && is?.state !== 'rests') this.cancel(id, press)
    })
  }

  /** One that is being typed is not taken back: the core says then that it was delivered. */
  private cancel(id: string, press: Press): void {
    if (press.isNow !== 'now') return
    press.isNow = 'takenBack'
    this.deps.turns.cancelDelivery(id)
  }

  /** Answers [press] once: its id is forgotten, so a late event for it changes nothing. Fixed words in the log alone. */
  private end(id: string, press: Press, end: End, reason?: string): void {
    this.forget(id, press)
    this.deps.log(`[device] pane words · ${end}`)
    press.answer(end, reason)
  }

  private forget(id: string, press: Press): void {
    this.presses.delete(id)
    for (const cancel of press.timers) cancel()
    if (this.presses.size === 0) this.settled?.()
  }
}
