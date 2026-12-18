/**
 * Before the person closes agents, how many live harnesses those agents started, and where (#5704,
 * docs/plans/2026-12-18-close-warns-children-design.md):
 * - `children`, from the person's own CLI, window or phone, on the computer the agents run on: its own count, by the
 *   cleanup's rule (lib/startedChildren.ts), so it counts what a close would close; and each other computer its ledger
 *   says they started harnesses on, asked with `children_live` when the client asks again with `away: true`.
 * - `children_live`, from that computer: which of the harnesses here it asks about its agents started, and still live.
 * Neither ever counts a harness the person typed into (`joined`): it is theirs, and no close closes it.
 */
import type { Ledger, Started } from '../agentClient/ledger.js'
import type { AgentView, Asker } from '../core/api.js'
import { joinedPath, latestByChild, readJoined, startedByOneOf } from '../lib/startedChildren.js'
import { STARTER_ID } from '../lib/starterStops.js'
import { idStart } from './accountNames.js'
import { CHILDREN_ASK_MS, CHILDREN_BUDGET_MS, CHILDREN_COMPUTERS_MAX, CHILDREN_IDS_MAX, CHILDREN_LINES_MAX, CHILDREN_PARENTS_MAX,
  type Computer, type Counted, MACHINES_WAIT_MS } from './childrenWire.js'
import { MessageError } from './model.js'

export interface CloseChildrenDeps {
  self(): string
  dataDir: string
  ledger: Ledger
  live(): readonly AgentView[]
  now(): number
  log(line: string): void
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** The account's machines with their names; null when the list cannot be read. */
  machines(): Promise<ReadonlyArray<Computer> | null>
  /** Refuses a request whose named computer is not the one the relay names (service.ts `fromAsker`). */
  fromAsker(claimed: string, asker: Asker): void
}

/** The person: a process here, their own window or phone over the relay, or another of their own computers over its
 *  link. A guest and a machine shared with this account carry none of these. */
export function personsOwn(asker: Asker): boolean {
  return asker.owner && (asker.local || asker.accountOwner === true || !!asker.machine)
}

/** The first [max] of [value] that are ids. */
const idsOf = (value: unknown[], max: number): Set<string> =>
  new Set(value.filter((id): id is string => typeof id === 'string' && STARTER_ID.test(id)).slice(0, max))

/** [asking]'s answer within [ms]; null when it fails or comes later: one computer that does not answer is not waited for. */
async function within<T>(asking: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), ms); timer.unref?.() })
  return Promise.race([asking.catch(() => null), late]).finally(() => clearTimeout(timer))
}

export function createCloseChildren(deps: CloseChildrenDeps) {
  /** The harnesses the person typed into. Unreadable, nothing tells them from the rest, and a count would name them: the
   *  ask fails, and the client warns with no count (D7). */
  const joined = (): Map<string, number> => {
    const read = readJoined(joinedPath(deps.dataDir))
    if (!read) throw new MessageError('MESSAGES_UNAVAILABLE')
    return read
  }

  /** What [lines]' computer says is live of its newest CHILDREN_IDS_MAX, within [ms]; null for no answer or another. */
  async function countThere(machineId: string, lines: readonly Started[], ms: number): Promise<Omit<Counted, keyof Computer> | null> {
    const ids = lines.slice(0, CHILDREN_IDS_MAX).map((line) => line.child.agentId)
    const from = { machineId: deps.self(), agentIds: [...new Set(lines.map((line) => line.by.agentId))] }
    const answer = await within(deps.ask(machineId, { action: 'children_live', from, agentIds: ids }, ms), ms)
    if (!Array.isArray(answer?.live)) return null
    const live = new Set(answer.live)
    return { count: ids.filter((id) => live.has(id)).length, ...(lines.length > CHILDREN_IDS_MAX ? { more: true as const } : {}) }
  }

  async function children(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    if (!personsOwn(asker)) throw new MessageError('OWNER_REQUIRED')
    if (!Array.isArray(payload.agentIds)) throw new MessageError('INVALID_RECORD')
    const started = deps.now()
    const self = deps.self()
    const parents = idsOf(payload.agentIds, CHILDREN_PARENTS_MAX)
    const latest = latestByChild(deps.ledger)
    const person = joined()
    const here = deps.live().filter((s) => !person.has(s.agentId) && startedByOneOf(s, parents, latest)).length
    // Their children on other computers by their latest lines, newest first: those computers alone hold which still run.
    const lines = deps.ledger.latestLines()
      .filter((line) => line.by.machineId === self && parents.has(line.by.agentId) && line.child.machineId !== self)
      .slice(-CHILDREN_LINES_MAX).reverse()
    const byComputer = new Map<string, Started[]>()
    for (const line of lines) {
      const group = byComputer.get(line.child.machineId)
      if (group) group.push(line)
      else byComputer.set(line.child.machineId, [line])
    }
    const computers = [...byComputer.keys()]
    const asked = computers.slice(0, CHILDREN_COMPUTERS_MAX)
    // Read beside the asks: the list's 3 s never take from theirs.
    const naming = computers.length ? within(deps.machines(), MACHINES_WAIT_MS) : Promise.resolve(null)
    const away = payload.away === true
    const counts = new Map<string, Omit<Counted, keyof Computer>>()
    // One at a time, as #5693's tell is, and only while the 12 s last: past them, the rest are named as not asked.
    for (const machineId of away ? asked : []) {
      const left = started + CHILDREN_BUDGET_MS - deps.now()
      if (left <= 0) break
      const counted = await countThere(machineId, byComputer.get(machineId)!, Math.min(CHILDREN_ASK_MS, left))
      if (counted) counts.set(machineId, counted)
    }
    const names = new Map((await naming ?? []).map((computer) => [computer.machineId, computer.name]))
    const computer = (machineId: string): Computer => ({ machineId, name: names.get(machineId) || idStart(machineId) })
    const answer = {
      here,
      away: asked.flatMap((machineId): Counted[] => {
        const counted = counts.get(machineId)
        return !away ? [{ ...computer(machineId), count: null }] : counted ? [{ ...computer(machineId), ...counted }] : []
      }),
      notAsked: [...(away ? asked.filter((machineId) => !counts.has(machineId)) : []), ...computers.slice(CHILDREN_COMPUTERS_MAX)].map(computer),
    }
    // Once a warning: its last answer, or its first when no other computer is named.
    if (away || !computers.length) {
      const there = answer.away.reduce((sum, c) => sum + (c.count ?? 0), 0)
      deps.log(`[messages] children: ${here} here, ${there} away, ${answer.notAsked.length} not asked`)
    }
    return answer
  }

  /** From.machineId's agents named in from.agentIds: which of the asked harnesses here they started, by this computer's
   *  own record, are live, agent-started with no starter here, and not the person's. Only what it asked about. */
  function childrenLive(payload: Record<string, unknown>, asker: Asker): Record<string, unknown> {
    const from = (payload.from ?? {}) as { machineId?: unknown; agentIds?: unknown }
    const { machineId } = from
    if (typeof machineId !== 'string' || !STARTER_ID.test(machineId) || machineId === deps.self()
      || !Array.isArray(from.agentIds) || !Array.isArray(payload.agentIds)) throw new MessageError('INVALID_RECORD')
    deps.fromAsker(machineId, asker)
    const starters = idsOf(from.agentIds, CHILDREN_PARENTS_MAX)
    const asked = idsOf(payload.agentIds, CHILDREN_IDS_MAX)
    const person = joined()
    const latest = latestByChild(deps.ledger)
    return {
      live: deps.live().filter((s) => {
        // A row names its starter only when that one runs here, as the cleanup reads it: another computer's has none.
        if (!asked.has(s.agentId) || s.startedBy !== 'agent' || s.parentAgentId || person.has(s.agentId)) return false
        const line = latest.get(s.agentId)
        return !!line && line.by.machineId === machineId && starters.has(line.by.agentId)
      }).map((s) => s.agentId),
    }
  }

  return { children, childrenLive }
}
