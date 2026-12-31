/**
 * Words that the core of this computer took from Chief and then refused, because something stood in the way (devices/harness-pro/docs/chief.md,
 * `chiefSend`): a draft in the agent's box, a question or a screen of its, its queue. Held is a promise, so they wait here, where their agent is, and are
 * typed as soon as nothing does: an answer had been lost behind three minutes of a draft (2026-12-31). Each time they go the way they went first
 * (chiefAnswer.ts), so what was the answer to a question reaches that one or none.
 *
 * Only what the core itself says it never typed is typed again. Words behind others for the same agent stay behind them: "Stop." never comes before
 * "Go on.". They are in this process alone, in no file and no log.
 */
import { errorKind } from '../lib/log.js'
import { isMessageHold } from '../lib/messageHolds.js'
import type { Send } from './chiefAnswer.js'
import type { Seen } from './chiefHeld.js'
import type { Became } from './chiefSend.js'
import type { WordsFate } from './paneDelivery.js'

const EVERY_MS = 5_000
/** An agent that rests so long with nothing on its way was never given what the core had for it (chiefHeld.ts `RESTED_MS`). */
const RESTED_MS = 30_000
const KEPT_MS = 24 * 3_600_000
/** The oldest goes first. */
const KEPT_MAX = 50

/** The core typed nothing, for a reason that passes. Not `enter_withheld`: those stand in its box, and would be there twice. */
const passes = (reason = ''): boolean => isMessageHold(reason) || reason === 'queue_full' || reason === 'queue_expired'

interface Waiting {
  send: Send
  at: number
  /** The core has them now. */
  isOut: boolean
  /** Since when they wait here. */
  since?: number
  /** Since when their agent rests without them, though the core has them. */
  rests?: number
}

export interface ChiefWaitsDeps {
  /** What an agent of this computer does now, by its own screen. */
  look(agentId: string): Promise<Pick<Seen, 'state' | 'coming'> | undefined>
  /** Sends them the way they went first. */
  again(send: Send): Promise<Became>
  log(line: string): void
}

export class ChiefWaits {
  /** In the order they were said. The first one of each agent goes first. */
  private all: Waiting[] = []
  private readonly going = new Set<string>()
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly deps: ChiefWaitsDeps) {}

  /** Whether words wait here for that agent. */
  has(agentId: string): boolean { return this.all.some((one) => one.send.agentId === agentId && one.since !== undefined) }

  /** [send] goes behind what that agent has yet to get, where there is any. */
  isBehind(send: Send): boolean {
    if (this.find(send.id) || !this.first(send.agentId)) return false
    this.add({ send, at: Date.now(), isOut: false, since: Date.now() }, 'behind others')
    return true
  }

  /** The core took them, and types them later. */
  held(send: Send): void {
    if (!this.find(send.id)) this.add({ send, at: Date.now(), isOut: true })
  }

  /** What the core made of them. */
  fated(id: string, fate: WordsFate, reason?: string): void {
    const one = this.find(id)
    if (!one) return
    if (fate === 'refused' && passes(reason)) {
      one.isOut = false
      if (one.since === undefined) this.deps.log(`[chief] waits · ${reason}`)
      one.since ??= Date.now()
      this.soon()
      return
    }
    if (one.since !== undefined && fate !== 'refused' && fate !== 'unknown') this.deps.log(`[chief] waits · typed after ${Math.round((Date.now() - one.since) / 1_000)}s`)
    this.remove(one)
    this.closed(one.send.agentId)
  }

  /** What stood in the way of that agent's may be over. */
  closed(agentId: string): void {
    if (!this.going.has(agentId)) void this.go(agentId)
  }

  /** The person had everything deleted that Chief keeps from [until] and before. */
  forget(until: number): void { this.all = this.all.filter(({ at }) => at > until) }

  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.all = []
  }

  private find(id: string): Waiting | undefined { return this.all.find(({ send }) => send.id === id) }
  private first(agentId: string): Waiting | undefined { return this.all.find(({ send }) => send.agentId === agentId) }
  private remove(one: Waiting): void { this.all = this.all.filter((other) => other !== one) }

  private add(one: Waiting, why?: string): void {
    this.all = [...this.all, one].slice(-KEPT_MAX)
    if (why) this.deps.log(`[chief] waits · ${why}`)
    this.soon()
  }

  private soon(): void {
    if (this.timer || this.all.every(({ isOut }) => isOut)) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.all = this.all.filter(({ at }) => Date.now() - at < KEPT_MS)
      for (const agentId of new Set(this.all.filter(({ isOut }) => !isOut).map(({ send }) => send.agentId))) this.closed(agentId)
      this.soon()
    }, EVERY_MS).unref()
  }

  /** Those of that agent that can go now, one after the other. */
  private async go(agentId: string): Promise<void> {
    this.going.add(agentId)
    try {
      for (let one = this.first(agentId), last: Waiting | undefined; one && one !== last; one = this.first(agentId)) {
        last = one
        await this.tries(one)
      }
    } catch (error) {
      this.deps.log(`[chief] waits · ${errorKind(error)}`)
    } finally { this.going.delete(agentId) }
  }

  private async tries(one: Waiting): Promise<void> {
    const { send } = one, seen = await this.deps.look(send.agentId)
    if (!seen || !this.all.includes(one)) return
    const { state } = seen
    // Whoever sent them finds that by itself.
    if (state === 'gone' || state === 'stopped') { this.all = this.all.filter((other) => other.send.agentId !== send.agentId); return }
    if (one.isOut) {
      // A core that started again tells nothing more of them, and nobody knows whether they were typed.
      if (state !== 'rests' || seen.coming) delete one.rests
      else if (Date.now() - (one.rests ??= Date.now()) >= RESTED_MS) this.remove(one)
      return
    }
    if (state === 'waits' || state === 'draft') return
    one.isOut = true
    delete one.rests
    const became = await this.deps.again(send)
    // What the core has now it tells of itself (`fated`), and has told already of what it refused at once.
    if (became.ok && became.held) return
    if (became.ok || became.over || became.unknown) { this.remove(one); return }
    one.isOut = false
    this.soon()
  }
}

/** [look], with what waits for the agent where it is ([waits], undefined while that cannot be asked): while any does it is not lost. */
export const seenWith = (look: (machine: string, agentId: string, since: number) => Promise<Seen | undefined>, waits: (machine: string, agentId: string) => Promise<boolean | undefined>) =>
  async (machine: string, agentId: string, since: number): Promise<Seen | undefined> => {
    const seen = await look(machine, agentId, since)
    if (!seen || seen.state === 'gone' || seen.state === 'stopped') return seen
    const has = await waits(machine, agentId)
    return has === undefined ? undefined : has ? { ...seen, coming: true } : seen
  }
