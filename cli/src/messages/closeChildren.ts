/**
 * Before the person closes agents, how many live harnesses those agents started, and where (#5704,
 * docs/plans/2026-12-18-close-warns-children-design.md):
 * - `children`, from the person's own CLI, window or phone, on the computer the agents run on: its own count, by the
 *   cleanup's rule (lib/startedChildren.ts), so it counts what a close would close; and each other computer its ledger
 *   says they started harnesses on, asked with `children_live` when the client asks again with `away: true`.
 * - `children_live`, from that computer: which of the harnesses here it asks about its agents started, and still live.
 * - `keep_children`, from the person as they pick "Only": the agents are kept here (lib/keptStarters.ts), so the
 *   cleanup makes their harnesses the person's as they stop, and each other computer with their harnesses is asked to
 *   keep them too, with `from`; `keep: false`, sent before Close all, forgets them on both (D2).
 * Neither count ever counts a harness the person typed into (`joined`): it is theirs, and no close closes it. Nor one the
 * same close closes (`closing`, a tab's): the person chose that already.
 */
import type { Ledger, Started } from '../agentClient/ledger.js'
import type { AgentView, Asker } from '../core/api.js'
import { forgetKeptStarters, keepStarters, type KeptStarter } from '../lib/keptStarters.js'
import { joinedPath, latestByChild, readJoined, startedByOneOf } from '../lib/startedChildren.js'
import { STARTER_ID } from '../lib/starterStops.js'
import { idStart } from './accountNames.js'
import { CHILDREN_ASK_MS, CHILDREN_BUDGET_MS, CHILDREN_CLOSING_MAX, CHILDREN_COMPUTERS_MAX, CHILDREN_IDS_MAX, CHILDREN_LINES_MAX,
  CHILDREN_PARENTS_MAX, type Computer, type Counted, MACHINES_WAIT_MS } from './childrenWire.js'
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

  /** The agents the person names, CHILDREN_PARENTS_MAX at most; only the person names them. */
  function parentsOf(payload: Record<string, unknown>, asker: Asker): Set<string> {
    if (!personsOwn(asker)) throw new MessageError('OWNER_REQUIRED')
    if (!Array.isArray(payload.agentIds)) throw new MessageError('INVALID_RECORD')
    return idsOf(payload.agentIds, CHILDREN_PARENTS_MAX)
  }

  /** The harnesses closing with the agents (`closing`: a tab's on the Desktop, the agent alone on the phone and the CLI),
   *  CHILDREN_CLOSING_MAX at most: none is counted, as none is left to warn about. An older client names none. */
  function closingOf(payload: Record<string, unknown>): Set<string> {
    if (payload.closing === undefined) return new Set()
    if (!Array.isArray(payload.closing)) throw new MessageError('INVALID_RECORD')
    return idsOf(payload.closing, CHILDREN_CLOSING_MAX)
  }

  /** The asking computer and its agents [payload].from names, refused unless that computer is the one asking. */
  function askingFrom(payload: Record<string, unknown>, asker: Asker): { machineId: string; starters: Set<string> } {
    const from = (payload.from ?? {}) as { machineId?: unknown; agentIds?: unknown }
    const { machineId } = from
    if (typeof machineId !== 'string' || !STARTER_ID.test(machineId) || machineId === deps.self() || !Array.isArray(from.agentIds)) {
      throw new MessageError('INVALID_RECORD')
    }
    deps.fromAsker(machineId, asker)
    return { machineId, starters: idsOf(from.agentIds, CHILDREN_PARENTS_MAX) }
  }

  /** [parents]' children on other computers by their latest lines, newest first, by computer, but those [closing]: those
   *  computers alone hold which still run, and which they keep. One left out here is never asked about, so no computer
   *  counts it, an older one included. */
  function awayOf(parents: ReadonlySet<string>, closing: ReadonlySet<string> = new Set()): Map<string, Started[]> {
    const self = deps.self()
    const lines = deps.ledger.latestLines()
      .filter((line) => line.by.machineId === self && parents.has(line.by.agentId) && line.child.machineId !== self
        && !closing.has(line.child.agentId))
      .slice(-CHILDREN_LINES_MAX).reverse()
    const byComputer = new Map<string, Started[]>()
    for (const line of lines) {
      const group = byComputer.get(line.child.machineId)
      if (group) group.push(line)
      else byComputer.set(line.child.machineId, [line])
    }
    return byComputer
  }

  /** This computer and the starters of [lines], as the computer [lines] are on is asked about them. */
  const fromHere = (lines: readonly Started[]) => ({ machineId: deps.self(), agentIds: [...new Set(lines.map((line) => line.by.agentId))] })

  /** What [askOne] made of each of [machineIds]' answers, by computer, none for null. One at a time, as #5693's tell is,
   *  and only while the 12 s from [started] last: past them, the rest are not asked. */
  async function inTurn<T>(machineIds: readonly string[], started: number,
    askOne: (machineId: string, ms: number) => Promise<T | null>): Promise<Map<string, T>> {
    const answers = new Map<string, T>()
    for (const machineId of machineIds) {
      const left = started + CHILDREN_BUDGET_MS - deps.now()
      if (left <= 0) break
      const answer = await askOne(machineId, Math.min(CHILDREN_ASK_MS, left))
      if (answer !== null) answers.set(machineId, answer)
    }
    return answers
  }

  /** Each computer by the account's name for it, else its id's start. The list is read only when [machineIds] names one,
   *  and beside the asks: its 3 s never take from theirs. */
  function naming(machineIds: readonly string[]): Promise<(machineId: string) => Computer> {
    const list = machineIds.length ? within(deps.machines(), MACHINES_WAIT_MS) : Promise.resolve(null)
    return list.then((computers) => {
      const names = new Map((computers ?? []).map((computer) => [computer.machineId, computer.name]))
      return (machineId) => ({ machineId, name: names.get(machineId) || idStart(machineId) })
    })
  }

  /** Keeps [starters] for the cleanup, or forgets them. A file it cannot read, lock or write answers
   *  MESSAGES_UNAVAILABLE, and nothing else is done: Only then closes nothing, as it could not keep them. */
  function write(keeping: boolean, starters: KeptStarter[]): void {
    try {
      if (keeping) keepStarters(deps.dataDir, starters, deps.now())
      else forgetKeptStarters(deps.dataDir, starters, deps.now())
    } catch {
      throw new MessageError('MESSAGES_UNAVAILABLE')
    }
  }

  /** What [lines]' computer says is live of its newest CHILDREN_IDS_MAX, within [ms]; null for no answer or another. */
  async function countThere(machineId: string, lines: readonly Started[], ms: number): Promise<Omit<Counted, keyof Computer> | null> {
    const ids = lines.slice(0, CHILDREN_IDS_MAX).map((line) => line.child.agentId)
    const answer = await within(deps.ask(machineId, { action: 'children_live', from: fromHere(lines), agentIds: ids }, ms), ms)
    if (!Array.isArray(answer?.live)) return null
    const live = new Set(answer.live)
    return { count: ids.filter((id) => live.has(id)).length, ...(lines.length > CHILDREN_IDS_MAX ? { more: true as const } : {}) }
  }

  async function children(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    const parents = parentsOf(payload, asker)
    const closing = closingOf(payload)
    const started = deps.now()
    const latest = latestByChild(deps.ledger)
    const person = joined()
    const here = deps.live().filter((s) => !person.has(s.agentId) && !closing.has(s.agentId) && startedByOneOf(s, parents, latest)).length
    const byComputer = awayOf(parents, closing)
    const computers = [...byComputer.keys()]
    const asked = computers.slice(0, CHILDREN_COMPUTERS_MAX)
    const named = naming(computers)
    const away = payload.away === true
    const counts = await inTurn(away ? asked : [], started, (machineId, ms) => countThere(machineId, byComputer.get(machineId)!, ms))
    const computer = await named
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
    if (!Array.isArray(payload.agentIds)) throw new MessageError('INVALID_RECORD')
    const { machineId, starters } = askingFrom(payload, asker)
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

  /** The person's "Only", or `keep: false` before Close all: here first, then each other computer with the agents'
   *  harnesses, which answers `{ kept: true }` or is named in `notKept`, where they close as the agents stop. */
  async function keep(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    if (payload.from !== undefined) return keepFrom(payload, asker)
    const parents = parentsOf(payload, asker)
    const started = deps.now()
    const keeping = payload.keep !== false
    write(keeping, [...parents].map((agentId) => ({ machineId: deps.self(), agentId })))
    const byComputer = awayOf(parents)
    const computers = [...byComputer.keys()]
    const named = naming(computers)
    const kept = await inTurn(computers.slice(0, CHILDREN_COMPUTERS_MAX), started, async (machineId, ms) => {
      const asked = { action: 'keep_children', from: fromHere(byComputer.get(machineId)!), ...(keeping ? {} : { keep: false }) }
      return (await within(deps.ask(machineId, asked, ms), ms))?.kept === true ? true : null
    })
    const notKept = computers.filter((machineId) => !kept.has(machineId)).map(await named)
    deps.log(`[messages] keep_children: ${keeping ? 'only' : 'all'}, ${parents.size} here, ${notKept.length} not kept`)
    return { notKept }
  }

  /** Another computer's keep, for its agents this computer's own record names as the starters of harnesses here: kept
   *  for the cleanup, or forgotten with `keep: false`. No line: the asking computer logs the person's choice. */
  function keepFrom(payload: Record<string, unknown>, asker: Asker): Record<string, unknown> {
    if (asker.local) throw new MessageError('REMOTE_ONLY')
    const { machineId, starters } = askingFrom(payload, asker)
    const self = deps.self()
    const theirs = new Set(deps.ledger.latestLines()
      .filter((line) => line.child.machineId === self && line.by.machineId === machineId && starters.has(line.by.agentId))
      .map((line) => line.by.agentId))
    write(payload.keep !== false, [...theirs].map((agentId) => ({ machineId, agentId })))
    return { kept: true }
  }

  return { children, childrenLive, keep }
}
