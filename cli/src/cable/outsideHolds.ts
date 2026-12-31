// A device's words to an agent outside a Harness pane that its source refused only as busy: held in memory and sent once
// its prompt shows (#5177). Pushed by the source's own changes, never polled, and the source's own checks run again
// before anything is typed. Nothing is written to disk.

import { errorKind } from '../lib/log.js'
import type { SendOutcome } from './cableSession.js'
import { agentPlace } from './hosts/hostDetect.js'
import type { HostEntry } from './hosts/registry.js'
import type { HostAgent, HostSource, SendKind, SendResult } from './hosts/types.js'
import type { ToastLine } from './toastLine.js'

/** Held words per agent: newer words replace older ones, which the person has taken back by speaking again. */
export const HOLDS_PER_AGENT = 1
/** Held words per device, so one dial cannot fill the process's memory. */
export const HOLDS_PER_DEVICE = 3
/** How long words wait for a busy agent before the device is told they were not sent. */
export const HOLD_MS = 10 * 60_000

/** The device that spoke, told later what came of its words, by a listed toast line (#5364). `device` keys its share of
 *  holds. */
export interface DeviceTell {
  device: string
  say(line: ToastLine): void
  /** The device's own id of the words, spoken ones' recording: the same however often they come. */
  message?: string
}

/** The id a source's send takes last, where the words have one. */
export const messageOf = (tell?: DeviceTell): [string?] => tell?.message ? [tell.message] : []

export interface OutsideHoldsDeps {
  now(): number
  /** Runs `run` once after `ms` and returns its cancel: one timer for every hold, armed for the earliest deadline. */
  after(ms: number, run: () => void): () => void
  log(line: string): void
  /** Whether that source's agents are on the device's list now. */
  isListed(source: HostSource): boolean
  /** Marks words on their way to that agent around a held send, as around the first; returns its end. */
  sending?(entry: HostEntry, what: SendKind): () => void
  /** Words came or went: how long the last of them may still wait, 0 with none. A restart would lose them. */
  waiting?(forMs: number): void
}

interface Hold {
  agentId: string
  source: HostSource
  /** The session the source listed it with: another session in its place takes nothing. None when it named none. */
  session?: string
  name: string
  /** Where the agent is, by id (agentPlace): the app a refusal names. */
  app: string
  text: string
  what?: SendKind
  device: string
  tell?: DeviceTell
  deadline: number
  /** Its time ran out while its send was under way: what that send answers decides. */
  expired?: true
  /** Newer words took its place while its send was under way. */
  replaced?: true
}

export class OutsideHolds {
  private holds: Hold[] = []
  /** The hold whose send is under way, by agent: at most one each, so a change during it sends nothing more. */
  private readonly sending = new Map<string, Hold>()
  private readonly watching = new Map<HostSource, () => void>()
  private timer?: { at: number; cancel: () => void }

  constructor(private readonly deps: OutsideHoldsDeps) {}

  /** Whether words wait for that agent: newer words join or replace them, and never go ahead of them. */
  has(agentId: string): boolean {
    return this.holds.some((h) => h.agentId === agentId)
  }

  /** Holds the words its source refused as busy, and answers queued at once; a device past its share is refused. */
  hold({ agent, source }: HostEntry, text: string, what: SendKind | undefined, tell?: DeviceTell): SendOutcome {
    const device = tell?.device ?? ''
    const mine = this.holds.filter((h) => h.agentId === agent.id)
    // A retry of the same words: they are sent once.
    if (mine.some((h) => h.text === text && (h.what ?? 'plain') === (what ?? 'plain'))) {
      this.log('held', agent.id, text.length, 'again')
      this.say(tell, { kind: 'queued', name: agent.name })
      return { ok: true, queued: true }
    }
    const replaced = mine.slice(0, Math.max(0, mine.length + 1 - HOLDS_PER_AGENT))
    const held = this.holds.filter((h) => h.device === device && !replaced.includes(h)).length
    if (held >= HOLDS_PER_DEVICE) {
      this.log('full', agent.id, text.length)
      const message = `${held} answers are waiting already.`
      return { ok: false, machine: '', reason: message, message }
    }
    for (const old of replaced) {
      this.remove(old)
      this.log('replaced', old.agentId, old.text.length)
      // One under way is told once its send answers: it may have been typed.
      if (this.sending.get(old.agentId) === old) old.replaced = true
      else this.say(old.tell, { kind: 'replaced' })
    }
    this.holds.push({ agentId: agent.id, source, session: agent.sessionId, name: agent.name, app: agentPlace(agent), text,
      what, device, tell, deadline: this.deps.now() + HOLD_MS })
    this.watch(source)
    this.arm()
    this.tellWaiting()
    this.log('held', agent.id, text.length, 'queued')
    this.say(tell, { kind: 'queued', name: agent.name })
    return { ok: true, queued: true }
  }

  /** Other sources are on the device's list now: what waits for an agent of one that left ends as where the agent itself goes. */
  listChanged(): void {
    for (const source of [...this.watching.keys()]) this.guard(() => this.changed(source))
  }

  private watch(source: HostSource): void {
    if (this.watching.has(source) || !source.onChange) return
    // Run inside the source's own telling, which guards none of its listeners (observed.ts emit): a throw stops here.
    this.watching.set(source, source.onChange(() => {
      try {
        this.changed(source)
      } catch (error) {
        this.failed(error)
      }
    }))
  }

  /** Stops listening to a source once nothing of it is held or under way. */
  private unwatch(source: HostSource): void {
    if (this.holds.some((h) => h.source === source) || [...this.sending.values()].some((h) => h.source === source)) return
    this.watching.get(source)?.()
    this.watching.delete(source)
  }

  /** The source's list changed: each hold whose agent is at its prompt is sent; one whose agent left is dropped. */
  private changed(source: HostSource): void {
    const listed = new Map(this.deps.isListed(source) ? source.list().map((a) => [a.id, a]) : [])
    for (const hold of this.holds.filter((h) => h.source === source)) {
      if (this.sending.has(hold.agentId) || !this.holds.includes(hold)) continue
      const agent = listed.get(hold.agentId)
      if (!agent || agent.ended || (hold.session !== undefined && agent.sessionId !== hold.session)) {
        this.end(hold, 'dropped', 'gone', { kind: 'gone', name: hold.name })
        continue
      }
      if (agent.state === 'working' || agent.state === 'needs-you') continue
      // Awaited by no one: a throw after the send would be an unhandled rejection, which ends the devices process.
      void this.deliver(hold, agent).catch((error) => this.failed(error))
    }
    this.unwatch(source)
  }

  private async deliver(hold: Hold, agent: HostAgent): Promise<void> {
    this.sending.set(hold.agentId, hold)
    // The mark is the core's: a throw there neither stops the words nor leaves them under way for good.
    const done = this.guard(() => this.deps.sending?.({ agent, source: hold.source }, hold.what ?? 'plain'))
    let sent: SendResult | 'threw'
    try {
      sent = await hold.source.send!(agent, hold.text, hold.what, ...messageOf(hold.tell))
    } catch {
      // It may have reached the agent: never sent again.
      sent = 'threw'
    } finally {
      // Ended while still under way: a change its end tells sends nothing more.
      this.guard(() => done?.())
      this.sending.delete(hold.agentId)
    }
    if (sent !== 'threw' && sent.ok) {
      this.end(hold, 'sent', 'ok', { kind: 'sent', name: hold.name })
    } else if (hold.replaced) {
      this.say(hold.tell, { kind: 'replaced' })
    } else if (sent === 'threw') {
      this.end(hold, 'dropped', 'refused', { kind: 'no_answer', name: hold.name })
    } else if (!sent.busy) {
      // The adapter's reason is its own words: the device hears that its app refused, the log only that (#5364).
      this.end(hold, 'dropped', 'refused', { kind: 'refused', app: hold.app })
    } else if (hold.expired) {
      // Still busy as its time ran out.
      this.end(hold, 'expired', undefined, { kind: 'stayed_busy', name: hold.name })
    }
    this.unwatch(hold.source)
    this.arm()
    // The newer words that replaced these go at once if the agent is still at its prompt.
    if (hold.replaced && this.has(hold.agentId)) this.changed(hold.source)
  }

  private expire(at: number): void {
    this.timer = undefined
    for (const hold of this.holds.filter((h) => h.deadline <= at)) {
      if (this.sending.get(hold.agentId) === hold) hold.expired = true
      else this.end(hold, 'expired', undefined, { kind: 'stayed_busy', name: hold.name })
    }
    this.arm()
  }

  /** The one timer, for the earliest deadline of the holds not yet expired. */
  private arm(): void {
    const next = Math.min(...this.holds.filter((h) => !h.expired).map((h) => h.deadline))
    if (this.timer?.at === next) return
    this.timer?.cancel()
    this.timer = undefined
    if (next === Infinity) return
    this.timer = { at: next, cancel: this.deps.after(Math.max(0, next - this.deps.now()), () => this.expire(next)) }
  }

  private end(hold: Hold, event: string, outcome: string | undefined, told: ToastLine): void {
    this.remove(hold)
    this.log(event, hold.agentId, hold.text.length, outcome)
    this.say(hold.tell, told)
    this.unwatch(hold.source)
    this.arm()
    this.tellWaiting()
  }

  private tellWaiting(): void {
    this.guard(() => this.deps.waiting?.(Math.max(0, ...this.holds.map((h) => h.deadline - this.deps.now()))))
  }

  /** Tells the device, whatever its toast does: a throw there neither keeps nor loses a hold. */
  private say(tell: DeviceTell | undefined, line: ToastLine): void {
    this.guard(() => tell?.say(line))
  }

  /** Runs what is not the holds' own; a throw is logged and stops there. */
  private guard<T>(run: () => T): T | undefined {
    try {
      return run()
    } catch (error) {
      this.failed(error)
      return undefined
    }
  }

  /** What threw, by its kind alone: its message may quote the words. */
  private failed(error: unknown): void {
    this.deps.log(`cable: outside hold · failed · ${errorKind(error)}`)
  }

  private remove(hold: Hold): void {
    this.holds = this.holds.filter((h) => h !== hold)
  }

  /** The agent's id, the words' length and what came of them: never the words. */
  private log(event: string, agentId: string, length: number, outcome?: string): void {
    this.deps.log(`cable: outside hold · ${event} ${agentId} · ${length} chars${outcome ? ` · ${outcome}` : ''}`)
  }
}
