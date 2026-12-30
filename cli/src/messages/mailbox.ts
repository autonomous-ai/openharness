/**
 * Agent Messages' deliveries to this machine's own agents (docs/design/2026-10-10-agent-messages.md,
 * "Delivery"). Each waits until it is delivered or fails, at the latest at 7 days (`EXPIRED`), its inbox file taken
 * so it is never typed later. Two routes race for it, decided by one rename in the pane's inbox (inbox.ts):
 * 1. the messages hook takes it at the agent's next tool call (engines/kit/messagesHook.ts), while it works, where its
 *    engine has that hook (`HOOKS`): Claude Code and Codex;
 * 2. the core types it into the agent's pane: a team delivery (`team:` id), written only into an empty composer,
 *    never over a draft or a dialog (engines/kit/screen.ts `teamHold`), and never twice. An engine whose submission
 *    policy says `typesWhileBusy` is typed into while a turn runs, as a person types, and gets it at once (#4836,
 *    #6050); any other engine, only once its turn ends.
 * Before handing the core a typed attempt the mailbox takes the file back from the hook; a refusal that proves
 * nothing was typed gives it back, and the next attempt waits a little longer. A refusal that may have left
 * text in the composer ends the delivery there, its hook copy withdrawn: never delivered twice.
 *
 * An inbox file names the conversation it is for, and the hook delivers it to that conversation only: a pane
 * number tmux gives out again (after a reboot, or to a person's own session) never takes another's message.
 * While its harness is stopped a file is withdrawn, and put back when the harness returns.
 */
import { createHash } from 'node:crypto'
import type { TurnDelivery } from '../core/api.js'
import { hooks as claude } from '../engines/claude/hookContract.js'
import { hooks as codex } from '../engines/codex/hookContract.js'
import type { HookContract } from '../engines/facets/hooks.js'
import type { hookContracts } from '../engines/hooks.js'
import { submissionPolicy } from '../engines/submissionPolicies.js'
import { errorKind } from '../lib/log.js'
import { isMessageHold } from '../lib/messageHolds.js'
import { TERMINAL_LEASE_REFUSED } from '../lib/terminalTypes.js'
import type { PaneInbox } from './inbox.js'
import type { DeliveryCode } from './messageLines.js'
import { deliveryLine, expiredReason, LIMITS, ownReason, paneNotice, typedHash, why, type DeliveryStatus, type Message, type Why } from './model.js'
import { REPLIED_TAB } from './replyLocal.js'
import type { LocalDelivery, MessageStore } from './store.js'

export const PUMP_MS = 2_000
/** The longest wait between typed attempts at an agent that keeps working. */
export const MAX_BACKOFF_MS = 30_000
/** How long a typed attempt the core never acknowledged is waited for before it is taken back: the core says
 *  `queued` as it takes any, so one it never mentioned never reached it. */
export const ATTEMPT_MS = 120_000
/**
 * How long the core may hold a typed attempt it said it queued before the mailbox takes it for one held behind a
 * running turn or another message. The core queues a delivery while the agent's turn is open and writes it only once the
 * turn ends (lib/sessionInput.ts `submit`), for every engine it does not type into at work (`typesWhileBusy`, #4836);
 * one it can write now it writes within seconds, a lease wait and a slow paste included. Found end to end: a message
 * for an agent twenty seconds into a turn sat in the core's queue, out of the hook's reach, and was typed at the end.
 * Long enough that a write in progress is never taken for one.
 */
export const PARK_MS = 20_000
/** How long a parked attempt is left with the core before it is forgotten: the core may have lost it. */
export const PARKED_MAX_MS = 10 * 60_000
/**
 * How long a message waits on a working agent's hook before its reason stops promising the next tool call. An
 * engine reads its hooks as it starts: Codex agents running since before Agent Messages never ran the hook, and
 * every message to their lead read "arrives at its next tool call" for an hour while it polled `harness send`
 * (2026-10-12).
 */
export const HOOKLESS_MS = 10 * 60_000
/** How long a finished delivery is kept: its outcome lives on in the history. */
export const FINISHED_KEEP_MS = 24 * 3600_000
/** How often a held delivery's log line says its code changed, at most: its pane may flip between a draft and work at
 *  each refusal, 2-30 s apart, and a line at each would bury the log (#5747). */
export const HOLD_LOG_MS = 60_000
/** How long the core's word on whether an agent's turn is closed is taken as read (`turnClosed`): the deliveries refused
 *  for one agent meanwhile share one ask, so the asks are bounded by agents, not by deliveries (#5747). */
export const TURN_FRESH_MS = 1_000

/** An agent as the mailbox needs it: where its pane is, which conversation is in it, whether it runs, and its engine,
 *  which a held delivery's log line names. */
export interface MailboxAgent { pane: string; session: string; available: boolean; engine: string }

export interface MailboxDeps {
  store: MessageStore
  inbox: PaneInbox
  agent(agentId: string): MailboxAgent | null
  /** Hand a typed attempt to the core (`core.turns.deliver`). */
  deliver(agentId: string, text: string, deliveryId: string): void
  /** Null while a delivery may still be made; otherwise why it can no longer be (it left the tab, the tab
   *  turned Agent Messages off). */
  refused(delivery: LocalDelivery): Why | null
  /** Null while a delivery may be made; otherwise why it waits, given to no one, the hook included: its tab no longer
   *  carries it, for less long than it is held before it is refused. */
  held?(delivery: LocalDelivery): Why | null
  /** Whether who may message whom is known yet: until it is, nothing is typed and nothing refused. */
  ready(): boolean
  /** Why a delivery may never be made, whatever the tabs say, or null: asked as the mailbox starts, before the
   *  directory is read and before anything goes back to a hook, which takes what waits in its inbox on its own. */
  forbidden?(delivery: LocalDelivery): Why | null
  /** The text an agent reads for a delivery: the message, and the roster note when it is new to the agent. */
  text(delivery: LocalDelivery, message: Message): string
  /** A delivery changed; the store is saved after. */
  changed(status: DeliveryStatus, delivery: LocalDelivery): void
  /** Whether a typed attempt may be written changed: its process tells the core (services/messagesProcess.ts). */
  writable?(): void
  /** Whether Agent Messages sleep here (off, or signed out): then the pump stops once nothing waits. */
  asleep?(): boolean
  /** Whether the agent's turn is known to be closed, as the core tells every client (`core.agents.activity` idle): a pane
   *  that does not read as ready then waits for the agent's next run, not its next tool call (#5747). */
  turnClosed?(agentId: string): Promise<boolean>
  /** The log's own line: a hold's start, change and end, by code, engine and length alone (#5747). */
  log?(line: string): void
  now?(): number
}

/** The hook contracts as the installer reads them, whose `inbox` installs the messages hook: data alone, without the
 *  installer (engines/hooks.ts), whose own list keys them, so an engine that joins it must join here to compile. */
const HOOKS: Readonly<Record<keyof typeof hookContracts, HookContract>> = { claude, codex }
/** Whether [engine] has the messages hook. Without it no tool call takes a message, and none is promised (#6050). */
const takesAtToolCall = (engine: string): boolean =>
  Object.hasOwn(HOOKS, engine) && HOOKS[engine as keyof typeof HOOKS].settings.inbox !== undefined

/** The reasons a refused typed attempt waits, by their codes (`why`): the sender tells them by those (#5463). */
const WAITING: Readonly<Record<string, DeliveryCode>> = {
  team_waiting_idle: 'AGENT_WORKING',
  team_waiting_draft: 'PANE_DRAFT',
  team_waiting_user: 'PANE_DIALOG',
  team_waiting_unavailable: 'PANE_UNAVAILABLE',
  team_waiting_control: 'PANE_WRITE_WAITING',
  // Claude Code's own wait for a limit's reset: no turn runs, so no tool call takes it, and it is typed once the agent has
  // run again and its prompt is free (#5661).
  team_waiting_limit: 'PANE_NOT_READY',
  [TERMINAL_LEASE_REFUSED]: 'PANE_LEASE',
}
/** The codes the core holds a delivery by as it refuses a typed attempt, and the next waits (#5747). */
const HELD: ReadonlySet<string> = new Set([...Object.values(WAITING), 'AGENT_IN_TURN', 'NO_TOOL_CALL', 'PANE_NOT_READY', 'PROMPT_UNREAD'])
/** A held delivery's log lines: the engine, the code its last line named and when, and the newest code. It is held
 *  since its own `heldAt`, which is kept with it through a restart. */
interface Hold { engine: string; logged: string; loggedAt: number; newest: string }
/** How long a hold lasted, as its log line says it: `42 s`, `5 min`, `11 h 42 min`. */
function heldFor(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return `${Math.floor(ms / 1000)} s`
  if (minutes < 60) return `${minutes} min`
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`
}

/** The words a waiting delivery's reason is looked at for at each pump: a working agent's next tool call, and a stopped
 *  harness's. */
const WORKING = deliveryLine('AGENT_WORKING')
const STOPPED = deliveryLine('STOPPED')

/** Refusals that prove nothing was typed (lib/sessionInput.ts; `held` and `stopped` are the gate's, lib/hostMove/gate.ts):
 *  the attempt goes back to the hook. Any other (`enter_withheld`: typed, its Enter held back; `paste_failed`: perhaps
 *  partly typed) may have left text. */
const NOT_TYPED: ReadonlySet<string> = new Set(['agent_gone', 'runtime_gone_pre_paste', 'queue_full', 'queue_expired', 'cancelled', 'held', 'stopped', 'left_in_box_unreadable', TERMINAL_LEASE_REFUSED])
const notTyped = (reason: string | undefined): boolean =>
  !!reason && (reason.startsWith('team_waiting_') || NOT_TYPED.has(reason) || isMessageHold(reason))

export const deliveryKey = (messageId: string, agentId: string): string =>
  `${messageId}-${createHash('sha256').update(agentId).digest('hex').slice(0, 8)}`

export class Mailbox {
  private timer: ReturnType<typeof setInterval> | null = null
  private started = false
  /** Deliveries held out of the hook's reach while their tab does not carry them ([hold]). */
  private readonly holding = new Set<LocalDelivery>()
  /** The deliveries the core holds back now, for their log lines (#5747): one each, at most, of those kept here. */
  private readonly holds = new Map<LocalDelivery, Hold>()
  /** The core's word on each agent's turn, asked at most once a TURN_FRESH_MS (`turnClosed`). */
  private readonly turns = new Map<string, { at: number; closed: Promise<boolean> }>()
  /** Whether the core's last answer on an agent's turn failed: a failure is logged once until one is answered again. */
  private turnsDown = false
  constructor(private readonly deps: MailboxDeps) {}
  private now(): number { return this.deps.now?.() ?? Date.now() }
  private get local(): LocalDelivery[] { return this.deps.store.state.local }

  start(): void {
    if (this.started) return
    this.started = true
    for (const delivery of this.local) {
      const forbidden = delivery.state === 'queued' ? this.deps.forbidden?.(delivery) : null
      if (forbidden) this.fail(delivery, forbidden)
    }
    this.takeBackAttempts()
    // What waited 7 days while the service was stopped ends before anything goes back to a hook; no attempt is in
    // flight now. One the hook took meanwhile was delivered: the first pump says so, never EXPIRED.
    const taken = this.deps.inbox.claimedNames()
    for (const delivery of this.local) {
      if (delivery.state === 'queued' && !taken.has(this.deps.inbox.claimName(delivery.pane, delivery.key) ?? '')) this.expire(delivery)
    }
    // Anything left taken back from a hook goes back to it, unless its delivery is over.
    for (const [pane, key] of this.deps.inbox.reclaimed()) {
      const delivery = this.local.find((d) => d.pane === pane && d.key === key)
      if (delivery?.state === 'queued') this.deps.inbox.restore(pane, key)
      else this.deps.inbox.typed(pane, key)
    }
    // Finished deliveries are only kept a day: their outcome is in the history.
    this.deps.store.state.local = this.local.filter((d) => d.state === 'queued' || this.now() - d.at < FINISHED_KEEP_MS)
    this.save()
    this.resume()
  }

  /** Stops, saving what is left to save: the service stops the mailbox last of what changes the store. */
  stop(): void {
    this.pause()
    this.deps.store.saveDue()
  }

  /**
   * Look every PUMP_MS from now on, unless it already does: while Agent Messages are on, and while they sleep with a
   * delivery still waiting here, which the pump holds out of the hook's reach and fails once it has waited
   * HELD_OUTSIDE_MS (messages/service.ts). Then it stops by itself.
   */
  resume(): void {
    if (!this.started || this.timer) return
    this.timer = setInterval(() => {
      try { this.pump() } catch { /* the next pump looks again */ }
      // Off costs nothing: once what waited has settled, nothing is looked at until Agent Messages wake.
      if (this.deps.asleep?.() && !this.waiting()) this.pause()
    }, PUMP_MS)
    this.timer.unref?.()
  }

  /** Look no more until resumed: Agent Messages sleep, with nothing here to settle or no account to settle it by. */
  pause(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Whether any delivery here still waits to be delivered or failed. */
  waiting(): boolean {
    return this.local.some((d) => d.state === 'queued')
  }

  /**
   * Forget every typed attempt in flight, giving its message back to the hook: as the service starts, and when
   * it reaches a new core, which holds none of them (an update restarts the core, not this process). Whatever
   * the old core still holds it may no longer write: none is writable now.
   */
  takeBackAttempts(): void {
    let any = false
    for (const delivery of this.local) {
      if (delivery.state !== 'queued' || !delivery.attempt) continue
      // Left in the agent's box by a core that is gone: the person's to send, and given to the hook too it would be read twice.
      if (delivery.attempt.typed) { this.fail(delivery, why('ENTER_WITHHELD')); continue }
      // Its Enter went in: read, most likely, by an engine that ran on past that core.
      if (delivery.attempt.entered) { this.finish(delivery, 'prompt', why('PANE_UNCONFIRMED')); continue }
      if (!delivery.attempt.parked && delivery.pane) this.deps.inbox.restore(delivery.pane, delivery.key)
      delivery.attempt = undefined
      delivery.nextTryAt = this.now()
      any = true
    }
    if (any) { this.deps.store.saveNow(); this.deps.writable?.() }
  }

  /** A message for one of this machine's agents: it waits in the agent's inbox from now on. */
  accept(message: Message, agentId: string): LocalDelivery {
    const key = deliveryKey(message.id, agentId)
    const known = this.local.find((d) => d.key === key)
    if (known) return known
    const delivery: LocalDelivery = { key, messageId: message.id, agentId, pane: '', state: 'queued', tries: 0, nextTryAt: this.now(), at: this.now() }
    this.local.push(delivery)
    this.save()
    this.pump()
    return delivery
  }

  /** Whether the core may write a typed attempt now: only the current attempt of a delivery still waiting, and
   *  not one parked behind a turn, which the hook has again. */
  canWrite(deliveryId: string): boolean {
    return this.local.some((d) => d.state === 'queued' && d.attempt?.id === deliveryId && !d.attempt.parked)
  }

  /** What the core says became of a typed attempt. */
  observe(event: TurnDelivery): void {
    const delivery = this.local.find((d) => d.attempt?.id === event.deliveryId)
    if (!delivery || delivery.state !== 'queued') return
    const attempt = delivery.attempt!
    if (event.state === 'queued') {
      attempt.queuedAt ??= this.now()
      // Typed, its Enter waiting (lib/sessionInput.ts `finishTyped`): the core finishes it, and the hook never has it as well.
      if (event.reason === 'enter_withheld') {
        attempt.typed = true
        this.report(delivery, why('ENTER_WITHHELD'))
      }
      // Its Enter went in, its engine's word awaited (`onWord` there): the hook's copy goes, as once it is delivered.
      if (event.reason === 'entered') {
        attempt.entered = true
        attempt.parked = false
        if (delivery.pane) this.deps.inbox.withdraw(delivery.pane, delivery.key)
      }
      return this.save()
    }
    if (event.state === 'delivered' || event.state === 'started') return this.finish(delivery, 'prompt')
    // It may have reached the engine: never typed again.
    if (event.state === 'unknown') return this.finish(delivery, 'prompt', why('PANE_UNCONFIRMED'))
    // Typed, its Enter held back: the text waits in the agent's input box, unread, so it is not called delivered, and
    // the person is told Enter in the pane sends it. Its sender saw "delivered" while a Codex agent never read it (a
    // fresh Mac, 2026-10-12).
    if (event.reason === 'enter_withheld') return this.fail(delivery, why('ENTER_WITHHELD'))
    if (!notTyped(event.reason)) return this.finish(delivery, 'prompt', why('PANE_UNCONFIRMED'))
    // Refused before anything was written: back to the hook, and the next attempt waits longer. A parked one is
    // the hook's already, and its turn has ended: the next attempt finds the agent idle.
    delivery.attempt = undefined
    delivery.nextTryAt = this.now() + (attempt.parked ? 0 : Math.min(MAX_BACKOFF_MS, PUMP_MS * 2 ** Math.min(delivery.tries, 4)))
    if (!attempt.parked) this.deps.inbox.restore(delivery.pane, delivery.key)
    // A parked attempt is refused once its turn ends because the mailbox took it back (`canWrite`), and the next goes at
    // once: normal traffic to a working agent, no hold of the core's to log (#5747).
    const held = !attempt.parked
    if (event.reason === 'team_waiting_idle' && this.deps.turnClosed) return this.idle(delivery, held)
    // Any other refusal the core names by a bare token (`queue_full`, `cancelled`, a screen hold such as
    // `permission_open`) has no code: no words of a person's.
    const waiting = event.reason === 'team_waiting_idle' ? this.idleReason(delivery) : WAITING[event.reason ?? '']
    this.report(delivery, waiting ? why(waiting) : { reason: event.reason ?? 'waiting' }, held)
    this.save()
  }

  /**
   * A pane that does not read as ready for a typed message: a working agent's, unless the core says its turn is closed
   * (`idleReason`). Then no tool call may come before the agent runs again: an idle target's messages
   * read "arrives at its next tool call" for 10-12 hours on one reporter's computer (#5747). Told once the core answers,
   * and only while that refusal is still the delivery's last word: no later attempt began, nothing ended it, and no other
   * reason came meanwhile (its tab let go of it). [held]: the refusal is the core's hold, logged (`report`).
   */
  private idle(delivery: LocalDelivery, held: boolean): void {
    const { tries, reason } = delivery
    void this.turnClosed(delivery.agentId).then((closed) => {
      if (delivery.state !== 'queued' || delivery.attempt || delivery.tries !== tries || delivery.reason !== reason) return
      this.report(delivery, why(this.idleReason(delivery, closed)), held)
      this.save()
    })
    this.save()
  }

  /**
   * Whether the core says [agentId]'s turn is closed: one ask a TURN_FRESH_MS for each agent, however many of its
   * deliveries are refused meanwhile. Not known when the core cannot say, which is logged once until it answers again,
   * by the error's kind alone: the words then stay today's.
   */
  private turnClosed(agentId: string): Promise<boolean> {
    const now = this.now()
    const asked = this.turns.get(agentId)
    if (asked && now - asked.at < TURN_FRESH_MS) return asked.closed
    for (const [id, old] of this.turns) if (now - old.at >= TURN_FRESH_MS) this.turns.delete(id)
    const closed = this.deps.turnClosed!(agentId).then((answer) => { this.turnsDown = false; return answer }, (error: unknown) => {
      if (!this.turnsDown) this.deps.log?.(`[agent-messages] agent activity unavailable: ${errorKind(error)}`)
      this.turnsDown = true
      return false
    })
    this.turns.set(agentId, { at: now, closed })
    return closed
  }

  /** Look at every delivery still waiting: taken by the hook, refused, moved, stopped, or due a typed attempt. */
  pump(): void {
    for (const hold of this.holds.values()) this.logChange(hold)
    // Each folder read once per look, however many deliveries wait: hundreds may.
    const taken = this.deps.inbox.claimedNames()
    const panes = new Map<string, Set<string>>()
    const waiting = (pane: string, key: string): boolean => {
      if (!panes.has(pane)) panes.set(pane, this.deps.inbox.keys(pane))
      return panes.get(pane)!.has(key)
    }
    for (const delivery of this.local) {
      if (delivery.state !== 'queued') continue
      if (delivery.reason === WORKING) this.report(delivery, why(this.idleReason(delivery)))
      if (delivery.pane && taken.has(this.deps.inbox.claimName(delivery.pane, delivery.key) ?? '') && this.deps.inbox.claimed(delivery.pane, delivery.key)) { this.finish(delivery, 'hook'); continue }
      if (delivery.attempt) {
        // A parked attempt is back in the hook's inbox: where its tab no longer carries it, the hook must not take it.
        if (!delivery.attempt.parked || !this.outside(delivery)) { this.watch(delivery); continue }
        delivery.attempt = undefined
      }
      // After a typed attempt in flight, never under it: the core may be writing it now, and the agent would read a
      // message its sender is told failed. An attempt that ends unwritten brings it back here.
      if (this.expire(delivery)) continue
      if (!this.deps.ready()) continue
      const refused = this.deps.refused(delivery)
      if (refused) { this.fail(delivery, refused); continue }
      const held = this.deps.held?.(delivery)
      if (held) { this.hold(delivery, held); continue }
      const agent = this.deps.agent(delivery.agentId)
      const message = this.deps.store.entry(delivery.messageId)?.message
      // No code: its status is in no history any more, so no other computer is told it.
      if (!message) { this.fail(delivery, { reason: 'the message is no longer kept' }); continue }
      if (!agent?.available || !agent.pane) {
        // Withdrawn while its harness is stopped: its pane number may be another's by the time it is back.
        if (delivery.pane) { this.deps.inbox.withdraw(delivery.pane, delivery.key); delivery.pane = ''; this.save() }
        this.report(delivery, why('STOPPED'))
        continue
      }
      // A harness restarted in another pane, or into another conversation: its inbox file follows it.
      if (agent.pane !== delivery.pane || agent.session !== (delivery.session ?? '') || !waiting(delivery.pane, delivery.key)) {
        if (delivery.pane && agent.pane !== delivery.pane) this.deps.inbox.withdraw(delivery.pane, delivery.key)
        delivery.pane = agent.pane
        delivery.session = agent.session
        this.put(delivery, message, agent)
        const wasHeld = this.holding.delete(delivery)
        if (wasHeld || delivery.reason === STOPPED) this.report(delivery, undefined)
        this.save()
      }
      // News waits for the hook, where its engine has one, or for the agent to read it: typed, it would start a turn.
      if (message.fyi) { this.report(delivery, why(takesAtToolCall(agent.engine) ? 'NEWS_WAITS' : 'NEWS_UNTIL_READ')); continue }
      if (this.now() < delivery.nextTryAt) continue
      if (!this.deps.inbox.reclaim(delivery.pane, delivery.key)) continue
      delivery.tries += 1
      // The person's own words, from a program, are never sent by themselves after a Stop, as a teammate's are (lib/sessionInput.ts).
      const whose = message.tabId === REPLIED_TAB ? 'reply' : 'msg'
      const text = this.deps.text(delivery, message)
      // A teammate's: what goes into its chat, for the owner's phone to know the row by once it went in (#6168).
      delivery.attempt = { id: `team:${whose}:${delivery.key}:${delivery.tries}`, at: this.now(), ...(whose === 'msg' ? { hash: typedHash(text) } : {}) }
      this.deps.store.saveNow()
      this.deps.deliver(delivery.agentId, text, delivery.attempt.id)
    }
  }

  /** Withdraw what waits for an agent's messages in a tab that turned off, or that it left: held for a while, then
   *  refused. */
  refuseAll(): void {
    if (!this.deps.ready()) return
    for (const delivery of this.local) {
      if (delivery.state !== 'queued' || (delivery.attempt && !delivery.attempt.parked)) continue
      const refused = this.deps.refused(delivery)
      const held = refused ? null : this.deps.held?.(delivery)
      if (refused || held) delivery.attempt = undefined
      if (refused) this.fail(delivery, refused)
      else if (held) this.hold(delivery, held)
    }
  }

  /** Whether the tabs no longer carry a delivery, for now or for good. */
  private outside(delivery: LocalDelivery): boolean {
    return this.deps.ready() && Boolean(this.deps.refused(delivery) || this.deps.held?.(delivery))
  }

  /** Its tab does not carry it, for now: out of the hook's reach, given to no one, and put back once it is carried
   *  again (the pump puts what is missing from the inbox). */
  private hold(delivery: LocalDelivery, held: Why): void {
    this.holding.add(delivery)
    if (delivery.pane && this.deps.inbox.waiting(delivery.pane, delivery.key)) { this.deps.inbox.withdraw(delivery.pane, delivery.key); this.save() }
    this.report(delivery, held)
  }

  /** A typed attempt in flight: parked once the core has held it behind a turn, forgotten when the core never
   *  took it or kept it too long. */
  private watch(delivery: LocalDelivery): void {
    const attempt = delivery.attempt!
    const now = this.now()
    if (attempt.typed || attempt.entered) return
    if (!attempt.parked && attempt.queuedAt !== undefined && now - attempt.queuedAt >= PARK_MS) {
      attempt.parked = true
      attempt.parkedAt = now
      this.deps.inbox.restore(delivery.pane, delivery.key)
      this.report(delivery, why(this.idleReason(delivery)))
      this.deps.store.saveNow()
      this.deps.writable?.()
    } else if ((attempt.parked && now - (attempt.parkedAt ?? now) > PARKED_MAX_MS)
      || (!attempt.parked && attempt.queuedAt === undefined && now - (attempt.at ?? now) > ATTEMPT_MS)) {
      // Never acknowledged, or held too long: the core lost it, or will be refused if it asks. The hook has it.
      if (!attempt.parked) this.deps.inbox.restore(delivery.pane, delivery.key)
      delivery.attempt = undefined
      delivery.nextTryAt = now
      this.deps.store.saveNow()
      this.deps.writable?.()
    }
  }

  /**
   * The agent read what waits for it (`harness send` alone): each of [messageIds] it was not given yet is
   * delivered, its inbox file withdrawn, so neither its hook nor a typed prompt gives it again. One being typed
   * this moment is left to that attempt. Answers the ids it marked.
   */
  read(agentId: string, messageIds: readonly string[]): string[] {
    const wanted = new Set(messageIds)
    const marked: string[] = []
    for (const delivery of this.local) {
      if (delivery.state !== 'queued' || delivery.agentId !== agentId || !wanted.has(delivery.messageId)) continue
      if (delivery.attempt && !delivery.attempt.parked) continue
      this.finish(delivery, 'read')
      marked.push(delivery.messageId)
    }
    return marked
  }

  /** Why a message waits for a working agent: its next tool call, until that has not come for a long while; without
   *  that hook its turn's end, or its input box's being free where its engine is typed into at work, however long that is
   *  (#6050). With its turn known to be [closed], its next run, whose hook takes the message, or without that hook its
   *  reading its messages. */
  private idleReason(delivery: LocalDelivery, closed = false): DeliveryCode {
    const engine = this.deps.agent(delivery.agentId)?.engine
    if (engine !== undefined && !takesAtToolCall(engine)) {
      return closed ? 'PROMPT_UNREAD' : submissionPolicy(engine)?.typesWhileBusy ? 'PANE_WRITE_WAITING' : 'AGENT_IN_TURN'
    }
    if (closed) return 'PANE_NOT_READY'
    return this.now() - delivery.at >= HOOKLESS_MS ? 'NO_TOOL_CALL' : 'AGENT_WORKING'
  }

  private put(delivery: LocalDelivery, message: Message, agent: MailboxAgent): void {
    try { this.deps.inbox.put(agent.pane, delivery.key, { session: agent.session, text: this.deps.text(delivery, message), notice: paneNotice(message) }) }
    catch { /* the next pump puts it again */ }
  }

  private finish(delivery: LocalDelivery, via: 'hook' | 'prompt' | 'read', said?: Why): void {
    this.holdOver(delivery, via === 'prompt' ? 'typed' : via)
    if (via === 'prompt' && delivery.attempt?.hash) this.deps.store.typedInto(delivery.messageId, delivery.agentId, delivery.attempt.hash)
    delivery.state = 'delivered'
    delivery.via = via
    delivery.reason = said?.reason
    delivery.attempt = undefined
    delivery.at = this.now()
    // Delivered one way: whatever copy the other way still holds goes.
    if (delivery.pane) this.deps.inbox.withdraw(delivery.pane, delivery.key)
    this.deps.changed(this.status(delivery, said?.code), delivery)
    this.save()
  }

  private fail(delivery: LocalDelivery, said: Why): void {
    this.holdOver(delivery, said.code === 'EXPIRED' ? 'expired' : 'failed')
    delivery.state = 'failed'
    delivery.reason = said.reason
    delivery.at = this.now()
    if (delivery.pane) this.deps.inbox.withdraw(delivery.pane, delivery.key)
    this.deps.changed(this.status(delivery, said.code), delivery)
    this.save()
  }

  /**
   * A delivery still waiting LIMITS.expiry after it was taken (its own time, this machine's clock) fails `EXPIRED`,
   * saying why it waited: seven messages that never ended were asked about every 15 s all day (2026-12-13, #5293).
   * Its inbox file goes with it (`fail`), so it is never typed later. True when it ended.
   */
  private expire(delivery: LocalDelivery): boolean {
    if (this.now() - delivery.at < LIMITS.expiry) return false
    this.fail(delivery, { reason: expiredReason(delivery.reason), code: 'EXPIRED' })
    return true
  }

  /** Say why a delivery waits, when that changed: its code goes with its words, which name it alone. [refused]: the core
   *  refused its typed attempt for it, which alone starts a hold's log; a message parked behind a working agent's turn,
   *  normal traffic, logs nothing (#5747). */
  private report(delivery: LocalDelivery, said?: Why, refused = false): void {
    // Before the words are compared: a refusal the same as before a restart starts its log again.
    if (said?.code && HELD.has(said.code) && (refused || delivery.heldAt !== undefined)) this.held(delivery, said.code)
    if (delivery.reason === said?.reason) return
    delivery.reason = said?.reason
    this.deps.changed(this.status(delivery, said?.code), delivery)
  }

  /**
   * The core held a delivery back, by [code]: a line as its hold starts, then one as its code changes, at most one a
   * HOLD_LOG_MS, the newest code winning (`logChange`). The receiving computer logged nothing while idle targets held plain
   * messages for 10-12 hours (#5747). Its code and engine alone: no id, name or text. Its start is kept with the delivery
   * (`heldAt`): after a restart its log starts again with one line, and its length still counts from the first refusal.
   */
  private held(delivery: LocalDelivery, code: string): void {
    const hold = this.holds.get(delivery)
    if (hold) { hold.newest = code; return this.logChange(hold) }
    delivery.heldAt ??= this.now()
    const engine = this.deps.agent(delivery.agentId)?.engine ?? 'unknown'
    this.holds.set(delivery, { engine, logged: code, loggedAt: this.now(), newest: code })
    this.deps.log?.(`[agent-messages] held · ${code} · engine=${engine}`)
  }

  /** A held delivery's newest code, logged once HOLD_LOG_MS has passed since its last line, when it is another code. */
  private logChange(hold: Hold): void {
    if (hold.newest === hold.logged || this.now() - hold.loggedAt < HOLD_LOG_MS) return
    hold.logged = hold.newest
    hold.loggedAt = this.now()
    this.deps.log?.(`[agent-messages] held · ${hold.newest} · engine=${hold.engine}`)
  }

  /** A delivery ended: one line when it was held, how it ended and how long it was held, a restart between included. */
  private holdOver(delivery: LocalDelivery, how: 'typed' | 'hook' | 'read' | 'expired' | 'failed'): void {
    this.holds.delete(delivery)
    const since = delivery.heldAt
    if (since === undefined) return
    delivery.heldAt = undefined
    this.deps.log?.(`[agent-messages] hold over · ${how} · after ${heldFor(this.now() - since)}`)
  }

  /** `code` is handed on, never stored with the delivery: what ended it or why it waits lives on in the history's
   *  status, which the sender is told. Its reason is this computer's own (`ownReason`): the mailbox's words, or the hold
   *  this computer's core named. */
  private status(delivery: LocalDelivery, code?: string): DeliveryStatus {
    return { messageId: delivery.messageId, machineId: '', agentId: delivery.agentId, state: delivery.state,
      ...(delivery.via ? { via: delivery.via } : {}), ...ownReason(delivery.reason), ...(code ? { code } : {}), at: this.now() }
  }

  private save(): void {
    this.deps.store.saveSoon()
  }
}
