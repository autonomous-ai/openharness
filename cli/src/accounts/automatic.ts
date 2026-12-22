/**
 * The automatic setting, `switch_accounts` (docs/plans/2026-12-18-account-switch-design.md, "Automatic"): with it on, an agent
 * that stops at its account's limit goes on under the next account with no tap, and the other agents on that account follow it,
 * however this computer heard of the limit. All of them go through the one switch (switcher.ts), as the automatic kind, which
 * the person's tap or pick and an agent's ask always go before.
 *
 * - **At a stop** with an account to go to, that agent is asked for at once, with its stop: so whoever follows it hears the
 *   switch with the limit (events.ts), and it is told to go on once it is there. Its background commands end with the restart, and it is
 *   told which, to start them again (#5926). With unsent text the switch's own row says so, and the person chooses.
 * - **At a limit**, made here or heard from another computer, the others on that account move silently, one after another:
 *   never two of them asked for at once, so a tap waits behind one at most. An idle one goes when its turn comes; a busy one
 *   waits outside the line until its turn ends, which the daemon tells (turns.ts). Not a guest's, nor one on an API key or on a
 *   local, shared or API model, nor one the person picked an account for since the limit.
 * - **Codex agents** stay, at their own stop too: none switches yet (shared.ts `switchesAgents`). New ones start on the next account.
 * - **Turned off**, what was not asked for yet stays, and so does what was asked for and has not reached the restart: only the one
 *   that restarts its agent goes on to its end.
 *
 * Each limit moves them once while it lasts: one heard again, or that ends later, is the same. Nothing here runs on a timer.
 */
import type { AgentView } from '../core/api.js'
import { TOOL_WATCH_MAX_AGENTS } from '../core/toolWatches.js'
import { errorKind } from '../lib/log.js'
import type { Look } from './coreDoor.js'
import { isOnOne } from './labels.js'
import { switchesAgents } from './shared.js'
import { blocked } from './rules.js'
import type { createSwitcher } from './switcher.js'
import type { AccountEngine, Cooldown, Stop } from './types.js'

/** How many agents wait to be moved at most: as many as the store keeps anything of (store.ts). */
export const QUEUE_MAX = 256
/** How many of those that wait are followed for their turn ends at most: as many as one line of the daemon's follows. */
export const FOLLOWED_MAX = TOOL_WATCH_MAX_AGENTS
/** How many limits and stops are remembered as acted on: as many as the store keeps. */
const LIMITS_MAX = 64
const STOPS_MAX = 256

export interface AutomaticDeps {
  switcher: Pick<ReturnType<typeof createSwitcher>, 'ask' | 'dropAutomatic'>
  /** The agents of [engine] that run here, each with the key of the account it is on: null where that can't be told, or where it
   *  is none of the person's subscriptions, as with an API key. Rejects when they can't be read. */
  agents(engine: AccountEngine): Promise<{ row: AgentView; key: string | null }[]>
  look(row: AgentView): Promise<Look>
  /** The limits that keep agents off an account now: none that ended, nor one set aside here. */
  cooldowns(now: number): Cooldown[]
  /** When the person last picked an account for that agent. 0: never. */
  pickedAt(agentId: string): number
  /** Follows the ends of those agents' turns, by one line for all (turns.ts). */
  turns(hear: { ended(agentId: string): void; rests(agentId: string): void; caughtUp(): void }): { follow(agentIds: readonly string[]): void }
  /** Whether the setting is on still, as the account says now: it can be turned off on another computer, and nothing tells this
   *  one, so it is asked before each silent move. Never rejects. */
  stillOn(): Promise<boolean>
  now(): number
  log(line: string): void
}

/** An agent to be moved, and the limit it is to leave. `busy`: it waits for its turn to end. `rested`: a turn of it ended, or it
 *  came to rest, since it was last looked at. */
interface Waiting { agentId: string; engine: AccountEngine; limit: Cooldown; busy: boolean; rested: boolean }

export function createAutomatic(deps: AutomaticDeps): {
  /** The setting, as it is now. Off, nothing more is asked for. */
  on(value: boolean): void
  /** An agent stopped at [stop], with an account to go to. */
  stop(row: AgentView, stop: Stop): void
  /** A limit of an account, made here or heard. */
  cooled(entry: Cooldown): void
  /** How many agents of [engine] are still to move, the ones under way among them. */
  left(engine: AccountEngine): number
} {
  const { switcher, now, log } = deps
  let isOn = false
  /** In the order they are to go. */
  const waiting = new Map<string, Waiting>()
  /** Those asked for whose switch has not ended, by agent: each ask its own, as one may end after the next was asked for. */
  const moving = new Map<string, { engine: AccountEngine }>()
  /** Until when each limit that was acted on lasts, by the account and window. */
  const limits = new Map<string, number>()
  /** The stops asked for, with when each was met. */
  const stops = new Map<string, number>()
  /** When each agent's own stop was asked for: a limit from before then is its own, or older. */
  const stoppedAt = new Map<string, number>()
  /** Whom the daemon is asked to tell of, and those of them it may not follow yet. */
  let followed = new Set<string>()
  const unconfirmed = new Set<string>()
  let pumping = false
  const turns = deps.turns({ ended: rested, rests: rested, caughtUp })

  function rested(agentId: string): void {
    const its = waiting.get(agentId)
    if (!its) return
    its.rested = true
    if (!its.busy) return
    its.busy = false
    void pump()
  }

  /** The daemon follows the agents it was last told of: those it had not followed before may have ended their turn meanwhile.
   *  With none new, it is a line that was made again, which may have missed any of them. */
  function caughtUp(): void {
    const again = unconfirmed.size ? [...unconfirmed] : [...followed]
    unconfirmed.clear()
    for (const agentId of again) {
      const its = waiting.get(agentId)
      if (its?.busy) its.busy = false
    }
    void pump()
  }

  /** Each that waits is followed from when it is put in line, so that no turn of it ends unheard between a look and the follow. */
  function follow(): void {
    const next = [...waiting.keys()].slice(0, FOLLOWED_MAX)
    for (const agentId of next) if (!followed.has(agentId)) unconfirmed.add(agentId)
    for (const agentId of unconfirmed) if (!next.includes(agentId)) unconfirmed.delete(agentId)
    followed = new Set(next)
    turns.follow(next)
  }

  /** Keeps [value] for [id] in [map], as its newest, and forgets the oldest past [max]. */
  function remember<T>(map: Map<string, T>, id: string, value: T, max: number): void {
    map.delete(id)
    map.set(id, value)
    for (const oldest of map.keys()) {
      if (map.size <= max) break
      map.delete(oldest)
    }
  }

  /** Waits for that switch to end. */
  async function asked(agentId: string, engine: AccountEngine, ended: Promise<unknown>): Promise<void> {
    const one = { engine }
    moving.set(agentId, one)
    try { await ended } finally { if (moving.get(agentId) === one) moving.delete(agentId) }
  }

  /** The silent moves, one at a time. */
  async function pump(): Promise<void> {
    if (pumping) return
    pumping = true
    try {
      for (let next; isOn && (next = [...waiting.values()].find(({ busy }) => !busy));) await go(next)
    } catch (error) {
      log(`[accounts] automatic · moves stopped · ${errorKind(error)}`)
    } finally {
      pumping = false
    }
  }

  /** Asks for [its] agent when it is still on a limited account and idle, and waits for that switch to end. */
  async function go(its: Waiting): Promise<void> {
    const { agentId, engine, limit } = its, here = (): boolean => isOn && waiting.get(agentId) === its
    its.rested = false
    const failed = (what: string) => (error: unknown): null => {
      log(`[accounts] automatic · ${what} · ${errorKind(error)}`)
      return null
    }
    const agents = await deps.agents(engine).catch(failed('agents not read'))
    if (!here()) return
    if (!agents) return wait(its)
    const found = agents.find(({ row }) => row.agentId === agentId)
    if (!found || !isStill(found, limit)) return leave(agentId)
    const look = await deps.look(found.row).catch(failed('agent not looked at'))
    if (!here()) return
    if (!look || look.state === 'working' || look.state === 'asks') return wait(its)
    leave(agentId)
    // It is no longer the agent of that row.
    if (look.state === 'unknown') return
    if (!await deps.stillOn()) return off()
    if (!isOn) return
    const taken = switcher.ask({ row: found.row, stop: null, to: null, by: 'auto' })
    if (!('error' in taken)) await asked(agentId, engine, taken.ended)
  }

  /** Until its turn ends. One that ended as it was looked at is looked at again. */
  function wait(its: Waiting): void {
    its.busy = !its.rested
  }

  function leave(agentId: string): void {
    if (waiting.delete(agentId)) follow()
  }

  /** Whether that agent is to leave its account for [limit]: it is still on one that is limited, and nobody picked one for it since. */
  function isStill({ row, key }: { row: AgentView; key: string | null }, limit: Cooldown): boolean {
    const at = now()
    return isOnOne(row) && key !== null && deps.pickedAt(row.agentId) < limit.hitAt && (stoppedAt.get(row.agentId) ?? -Infinity) < limit.hitAt
      && blocked(key, row.model, [limit], at) !== null && blocked(key, row.model, deps.cooldowns(at), at) !== null
  }

  /** Puts in line the agents on the account of [limit]. */
  async function gather(limit: Cooldown): Promise<void> {
    // An engine whose agents can't switch moves none: its new agents start on the next account (services/accounts.ts).
    if (!switchesAgents(limit.engine)) return
    let agents
    try { agents = await deps.agents(limit.engine) } catch (error) {
      log(`[accounts] automatic · agents not read · ${errorKind(error)}`)
      return
    }
    if (!isOn) return
    let out = 0
    for (const found of agents) {
      const { agentId } = found.row
      if (waiting.has(agentId) || moving.has(agentId) || !isStill(found, limit)) continue
      if (waiting.size >= QUEUE_MAX) out++
      else waiting.set(agentId, { agentId, engine: limit.engine, limit, busy: false, rested: false })
    }
    if (out) log(`[accounts] automatic · ${out} agents left out`)
    follow()
    void pump()
  }

  function sweep(): void {
    const at = now()
    for (const [id, until] of limits) if (until <= at) limits.delete(id)
    for (const [agentId, { limit }] of waiting) if (limit.until <= at) leave(agentId)
  }

  function off(): void {
    if (!isOn) return
    isOn = false
    waiting.clear()
    follow()
    switcher.dropAutomatic()
  }

  return {
    on(value) {
      if (!value) return off()
      isOn = true
    },
    stop(row, stop) {
      const { agentId } = row
      if (!isOn || !switchesAgents(row.engine) || stops.has(stop.id) || !isOnOne(row) || deps.pickedAt(agentId) >= stop.at) return
      remember(stops, stop.id, stop.at, STOPS_MAX)
      remember(stoppedAt, agentId, stop.at, STOPS_MAX)
      leave(agentId)
      const taken = switcher.ask({ row, stop, to: null, by: 'auto' })
      if (!('error' in taken)) void asked(agentId, stop.engine, taken.ended)
    },
    cooled(entry) {
      sweep()
      const id = JSON.stringify([entry.engine, entry.key, entry.window, entry.model])
      if (entry.ended !== undefined || entry.until <= now()) return
      const until = limits.get(id)
      // One heard again, or that ends later, is the same limit; one met while the setting was off is no news once it is on.
      remember(limits, id, Math.max(until ?? 0, entry.until), LIMITS_MAX)
      if (until === undefined && isOn) void gather(entry)
    },
    left(engine) {
      sweep()
      return [...waiting.values(), ...moving.values()].filter((each) => each.engine === engine).length
    },
  }
}
