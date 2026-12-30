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
 * - **Turned off**, what was not asked for yet stays, and so does what was asked for and has not reached the restart: only the one
 *   that restarts its agent goes on to its end.
 *
 * Each limit moves them once while it lasts: one heard again, or that ends later, is the same. Nothing here runs on a timer.
 *
 * **Move all** (#5820, docs/plans/2026-12-22-use-for-running-design.md): the person's `Use` may move the agents on other
 * accounts too. They wait in this same line, ahead of the automatic ones, and each goes as a tap to the account the person
 * picked (`named`: there or nowhere), whatever the automatic setting says. One the switch leaves stays, with the switch's own
 * reason; none is forced. With that account at its limit, the rest stay.
 */
import { TOGETHER_MAX } from './store.js'
import type { AgentView } from '../core/api.js'
import { TOOL_WATCH_MAX_AGENTS } from '../core/toolWatches.js'
import { errorKind } from '../lib/log.js'
import type { Look } from './coreDoor.js'
import { isOnOne } from './labels.js'
import { blocked } from './rules.js'
import type { createSwitcher } from './switcher.js'
import type { Account, AccountEngine, Batch, Cooldown, Stop, SwitchWhy } from './types.js'

/** How many agents wait to be moved at most: as many as the store keeps anything of (store.ts). */
export const QUEUE_MAX = 256
/** How many of those that wait are followed for their turn ends at most: as many as one line of the daemon's follows. */
export const FOLLOWED_MAX = TOOL_WATCH_MAX_AGENTS
/** How many limits and stops are remembered as acted on: as many as the store keeps. */
const LIMITS_MAX = 64
const STOPS_MAX = 256
/** Why an account takes no agent of a batch: none of the rest goes either. Its login no longer working there is its being
 *  signed out (#6030). */
const TAKES_NONE: ReadonlySet<SwitchWhy> = new Set(['no_room', 'signed_out', 'login_expired'])

export interface AutomaticDeps {
  switcher: Pick<ReturnType<typeof createSwitcher>, 'ask' | 'check' | 'dropAutomatic' | 'state'>
  /** The agents of [engine] that run here, each with the key of the account it is on: null where that can't be told, or where it
   *  is none of the person's subscriptions, as with an API key. Rejects when they can't be read. */
  agents(engine: AccountEngine): Promise<{ row: AgentView; key: string | null }[]>
  look(row: AgentView): Promise<Look>
  /** The limits that keep agents off an account now: none that ended, nor one set aside here. */
  cooldowns(now: number): Cooldown[]
  /** When the person last picked an account for that agent. 0: never. */
  pickedAt(agentId: string): number
  /** Whether the core still has that agent, its engine seen or not: as the daemon starts again it sees each a moment later. */
  isThere(agentId: string): Promise<boolean>
  /** Follows the ends of those agents' turns, by one line for all (turns.ts). */
  turns(hear: { ended(agentId: string): void; rests(agentId: string): void; caughtUp(): void }): { follow(agentIds: readonly string[]): void }
  /** Whether the setting is on still, as the account says now: it can be turned off on another computer, and nothing tells this
   *  one, so it is asked before each silent move. Never rejects. */
  stillOn(): Promise<boolean>
  now(): number
  log(line: string): void
  /** The batch of that engine changed: to be kept. Null: there is none. */
  kept(batch: Batch | null, engine: AccountEngine): void
}

/** An agent to be moved, and the limit it is to leave, or the person's batch it is in. `busy`: it waits for its turn to end.
 *  `rested`: a turn of it ended, or it came to rest, since it was last looked at. */
type Waiting = { agentId: string; engine: AccountEngine; busy: boolean; rested: boolean } & ({ limit: Cooldown; batch?: never } | { limit?: never; batch: Run })

/** A batch under way, with the account it goes to.
 *  [stops]: those that the person's Now, at a place that says that all they run stops (#6398), is for, each with its engine and
 *  conversation then. One that is another by its turn, or had to wait, goes at its turn's end. In memory alone, so a service that
 *  starts again waits for each turn's end. [under]: those under way. [were]: those that were as the process ended. */
interface Run { kept: Batch; to: Account; stops: Map<string, string>; under: Set<string>; were?: ReadonlySet<string> }

/** The engine and the conversation that [row]'s agent is in. */
const whichOf = ({ processIdentity: its, sessionId }: AgentView): string => `${its?.pid} ${its?.startMarker} ${sessionId}`

export function createAutomatic(deps: AutomaticDeps): {
  /** The setting, as it is now. Off, nothing more is asked for. */
  on(value: boolean): void
  /** An agent stopped at [stop], with an account to go to. */
  stop(row: AgentView, stop: Stop): void
  /** A limit of an account, made here or heard. */
  cooled(entry: Cooldown): void
  /** How many agents of [engine] are still to move, the ones under way among them. */
  left(engine: AccountEngine): number
  /** The person's Move all to [to]: how many agents it moves. The same [moveId] again is the same batch; another takes the place
   *  of what the last one has not begun. */
  moveAll(asked: { engine: AccountEngine; to: Account; moveId: string; at: number; now: boolean; stopsWork?: boolean }): Promise<number>
  /** The person's Stop: what has not begun stays. */
  stopAll(engine: AccountEngine): void
  /** Goes on with a batch kept before the process ended. */
  restore(batch: Batch, to: Account): void
  /** The batch of [engine], as it goes and once it ended, for the windows: null, none. */
  batch(engine: AccountEngine): { moveId: string; to: string; left: number; moved: string[]; stayed: Batch['stayed'] } | null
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
  /** Those whose Now `stops` all they run, which go side by side. */
  const side = new Set<string>()
  /** Each engine's batch, the last one kept after it ends. */
  const runs = new Map<AccountEngine, Run>()
  /** The batch whose agents are being read, by engine: the same request again meanwhile is the same. */
  const asking = new Map<AccountEngine, string>()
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
      for (let next; (next = nextOne());) {
        const { agentId } = next
        if (next.batch?.stops.has(agentId)) {
          if (side.size >= TOGETHER_MAX) break
          side.add(agentId)
          void goHand(next, next.batch).catch((error: unknown) => { log(`[accounts] move all · one stopped · ${errorKind(error)}`) })
            .finally(() => { side.delete(agentId); void pump() })
        } else {
          if (side.size) break
          await (next.batch ? goHand(next, next.batch) : go(next))
        }
      }
    } catch (error) {
      log(`[accounts] automatic · moves stopped · ${errorKind(error)}`)
    } finally {
      pumping = false
    }
  }

  /** The next to go: the person's first, then the automatic ones while the setting is on. */
  function nextOne(): Waiting | undefined {
    const idle = [...waiting.values()].filter(({ busy, agentId }) => !busy && !side.has(agentId))
    return idle.find(({ batch }) => batch) ?? (isOn ? idle.find(({ batch }) => !batch) : undefined)
  }

  /** Asks for [its] agent when it is still on a limited account and idle, and waits for that switch to end. */
  async function go(its: Waiting & { limit: Cooldown }): Promise<void> {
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
    its.batch?.stops.delete(its.agentId)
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

  /** Asks for [its] agent of the person's batch, to its account, once it is idle; and keeps what that came to. */
  async function goHand(its: Waiting, run: Run): Promise<void> {
    const { agentId, engine } = its, here = (): boolean => waiting.get(agentId) === its
    its.rested = false
    const failed = (what: string) => (error: unknown): null => {
      log(`[accounts] move all · ${what} · ${errorKind(error)}`)
      return null
    }
    const agents = await deps.agents(engine).catch(failed('agents not read'))
    if (!here()) return
    if (!agents) return wait(its)
    const found = agents.find(({ row }) => row.agentId === agentId)
    // There already, as another switch took it: moved. Gone, on no subscription, or picked for by the person since: theirs.
    if (found?.key === run.to.key) return done(run, agentId, null)
    // Its engine not seen now, as after a restart of the daemon: it goes once it rests.
    if (!found && await deps.isThere(agentId).catch(failed('agent not looked for'))) return here() ? wait(its) : undefined
    if (!here()) return
    if (!found || !isOnOne(found.row) || found.key === null || deps.pickedAt(agentId) > run.kept.at) return done(run, agentId, undefined)
    // Another switch of it is under way, which the person or the agent asked for: a tap of the batch's would take its place.
    const going = switcher.state(agentId)?.show
    if (going === 'waiting' || going === 'moving') return done(run, agentId, run.were?.has(agentId) ? 'unsure' : undefined)
    const look = await deps.look(found.row).catch(failed('agent not looked at'))
    if (!here()) return
    if (!look) return wait(its)
    const stops = run.stops.get(agentId) === whichOf(found.row)
    // Now stops a working one's turn; otherwise it goes once that turn ended.
    if (!run.kept.now && !stops && (look.state === 'working' || look.state === 'asks')) return wait(its)
    if (look.state === 'unknown') return done(run, agentId, undefined)
    // Checked first: a Now switch stops the turn before it finds that the account can't take it. Any other reason is the switch's,
    // which waits out one of a moment, as just after a restart.
    const no = await switcher.check(found.row, run.to, look.commands, 'tap', stops)
    if (!here()) return
    // One whose own account keeps its history apart stays alone (#6416).
    if (no && (TAKES_NONE.has(no.why) || no.why === 'history_apart')) return stays(run, agentId, no.why)
    waiting.delete(agentId)
    follow()
    // The person was told its background commands stop: those read now end, and one started since keeps it where it is.
    const taken = switcher.ask({
      row: found.row, stop: null, to: run.to, by: 'tap', mayEnd: look.commands, named: true, ...(stops ? { now: true, stopsWork: true } : run.kept.now ? { now: true } : {}),
    })
    // Another switch of it is under way, which the person or the agent asked for: that one is its own.
    if ('error' in taken) return done(run, agentId, undefined)
    run.under.add(agentId)
    keep(run)
    let end
    try {
      moving.set(agentId, { engine })
      end = await taken.ended
    } finally { moving.delete(agentId) }
    const state = switcher.state(agentId), why = end === 'done' ? null : state?.why ?? 'unsure'
    if (why === null) done(run, agentId, null)
    else stays(run, agentId, why, state?.back ? state.from : undefined)
  }

  /** [agentId] of [run] stays, for [why], [from] the account it is back on. The account at its limit or signed out takes none
   *  of the rest either: they stay for the same reason, and none of their turns is stopped. */
  function stays(run: Run, agentId: string, why: SwitchWhy, from?: string): void {
    done(run, agentId, why, from)
    if (TAKES_NONE.has(why)) for (const [other, each] of waiting) if (each.batch === run) done(run, other, why)
  }

  /** What became of [agentId] of [run]: moved (null), stayed with [why], or neither, as it is no longer the person's to move. */
  function done(run: Run, agentId: string, why: SwitchWhy | null | undefined, from?: string): void {
    if (waiting.get(agentId)?.batch === run) leave(agentId)
    run.under.delete(agentId)
    if (why === null) run.kept.moved.push(agentId)
    else if (why !== undefined) run.kept.stayed.push({ agentId, why, ...(from ? { from } : {}) })
    keep(run)
    if (runs.get(run.kept.engine) === run && !run.under.size && !inLine(run).length) {
      const { moved, stayed } = run.kept
      log(`[accounts] move all · ${run.kept.engine} · ended · ${moved.length} moved · ${stayed.length} stayed`)
    }
  }

  /** How many agents [run] moves: those waiting, those under way, and those it is done with. */
  const count = (run: Run): number => inLine(run).length + run.under.size + run.kept.moved.length + run.kept.stayed.length

  const inLine = (run: Run): string[] => [...waiting.values()].filter(({ batch }) => batch === run).map(({ agentId }) => agentId)

  /** Tells the store what [run] is now. */
  function keep(run: Run): void {
    if (runs.get(run.kept.engine) !== run) return
    run.kept.waiting = inLine(run)
    run.kept.asked = [...run.under]
    deps.kept({ ...run.kept, waiting: [...run.kept.waiting], moved: [...run.kept.moved], stayed: [...run.kept.stayed] }, run.kept.engine)
  }

  /** Puts [agentIds] of [run] in line, ahead of the automatic ones. */
  function start(run: Run, agentIds: readonly string[]): void {
    const { engine } = run.kept
    for (const [agentId, its] of waiting) if (its.batch && its.batch.kept.engine === engine) waiting.delete(agentId)
    runs.set(engine, run)
    const ahead = [...waiting.values()]
    waiting.clear()
    for (const agentId of agentIds.slice(0, QUEUE_MAX)) waiting.set(agentId, { agentId, engine, batch: run, busy: false, rested: false })
    for (const its of ahead) if (!waiting.has(its.agentId)) waiting.set(its.agentId, its)
    keep(run)
    follow()
    void pump()
  }

  function sweep(): void {
    const at = now()
    for (const [id, until] of limits) if (until <= at) limits.delete(id)
    for (const [agentId, { limit }] of waiting) if (limit && limit.until <= at) leave(agentId)
  }

  function off(): void {
    if (!isOn) return
    isOn = false
    for (const [agentId, { batch }] of waiting) if (!batch) waiting.delete(agentId)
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
      if (!isOn || stops.has(stop.id) || !isOnOne(row) || deps.pickedAt(agentId) >= stop.at) return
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
    async moveAll({ engine, to, moveId, at, now: hurried, stopsWork = false }) {
      const was = runs.get(engine)
      if (was?.kept.moveId === moveId) return count(was)
      if (asking.get(engine) === moveId) return 0
      asking.set(engine, moveId)
      let agents
      try { agents = await deps.agents(engine) } catch (error) {
        log(`[accounts] move all · agents not read · ${errorKind(error)}`)
        return 0
      } finally { if (asking.get(engine) === moveId) asking.delete(engine) }
      // Counted now: each is read again as its turn comes.
      // One under way already is that switch's.
      const rows = agents.flatMap(({ row, key }) => isOnOne(row) && key !== null && key !== to.key && !moving.has(row.agentId) ? [row] : [])
      const ids = rows.map(({ agentId }) => agentId)
      if (!ids.length) return 0
      if (ids.length > QUEUE_MAX) log(`[accounts] move all · ${engine} · ${ids.length - QUEUE_MAX} agents left out`)
      const run: Run = { kept: { engine, moveId, to: to.id, at, now: hurried && !stopsWork, waiting: [], asked: [], moved: [], stayed: [] }, to, under: new Set(),
        stops: new Map(stopsWork ? rows.map((row) => [row.agentId, whichOf(row)]) : []) }
      start(run, ids)
      log(`[accounts] move all · ${engine} · started · ${inLine(run).length}`)
      return inLine(run).length
    },
    stopAll(engine) {
      const run = runs.get(engine)
      if (!run) return
      const left = inLine(run)
      for (const agentId of left) leave(agentId)
      log(`[accounts] move all · ${engine} · stopped · ${left.length}`)
      keep(run)
    },
    restore(batch, to) {
      const run: Run = { kept: { ...batch, asked: [], waiting: [] }, to, stops: new Map(), under: new Set(), were: new Set(batch.asked) }
      start(run, [...batch.asked, ...batch.waiting])
    },
    batch(engine) {
      const run = runs.get(engine)
      if (!run) return null
      const { moveId, to, moved, stayed } = run.kept
      return { moveId, to, left: inLine(run).length + run.under.size, moved: [...moved], stayed: [...stayed] }
    },
  }
}
