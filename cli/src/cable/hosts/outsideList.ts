/**
 * The agents outside Harness that Chief is told of: made of the dial's own list as it changes, and written down for Listen
 * (chief/shared/outsideFile.ts). Loaded only while Chief listens.
 *
 * Whose a conversation is (conversation.ts) is asked for one at a time, as one answer may read many megabytes: when it is new, as
 * a turn of it begins, as another process or terminal has it, and ever more seldom while not enough of it is written.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { keepOutside, openOutsideFile, type OutsideRow, ROWS_MOST } from '../../chief/shared/outsideFile.js'
import { PROCESS_ENGINES, type ProcessEngine } from '../../engines/types.js'
import { errorKind } from '../../lib/log.js'
import { processAlive, processTtys } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { conversations, type ConversationsDeps, type Verdict } from './conversation.js'
import { agentPlaceName, hostDisplayName, UNKNOWN_APP } from './hostDetect.js'
import { observedAgentId, type ObservedSource } from './observed.js'
import { isPersonsRun } from './personsRun.js'
import type { HostEntry } from './registry.js'
import type { HostAgent } from './types.js'

/** Many hooks at once are one look. */
const LOOK_MS = 25
/** How long one that ended is told of, and one that no process runs after its last use. */
const DAY_MS = 86_400_000
/** How long an agent whose conversation has no head yet is not told of: a script's run would show for a moment. */
const HEAD_WAIT_MS = 5_000
/** From one ask for a conversation that isn't all written to the next, twice as long each time. */
const AGAIN_MS = 250
const AGAIN_MOST_MS = 600_000
/** A folder on a drive that went may never answer: the others wait this long for it, and for no more than two of them. */
const HANGS_MS = 10_000
const HANGING_MOST = 2

const STATES: Record<HostAgent['state'], OutsideRow['state']> = { working: 'working', idle: 'idle', done: 'idle', 'needs-you': 'asking', error: 'failed' }

export interface OutsideListDeps {
  folder: string
  log: (line: string) => void
  /** The dial's list, each agent once. */
  entries(): HostEntry[]
  /** The conversations of Harness's own agents, on the dial's list or not. */
  own(): Iterable<{ engine: string; sessionId?: string | null }>
  observed: Pick<ObservedSource, 'transcriptOf' | 'waitsFor'>
  /** This computer's processes, as the last scan read them. */
  processes(): Promise<readonly RunningProcess[]> | null
  conversations: ConversationsDeps
}

export interface OutsideList {
  /** The dial's list may be another. */
  changed(): void
  /** A scan of this computer is in. Before the first one nothing is told: agents that run would be missing. */
  scanned(): void
  /** The dial sent [agentId], by its id on the dial, a Clarify. */
  clarified(agentId: string | undefined): void
  close(): Promise<void>
}

interface Held {
  /** Its verdict's part aside, which is put in as it is told (rowOf). */
  row: OutsideRow
  path?: string
  folder?: string
  pid?: number
  /** Whether a terminal holds that process, and whether a person started it: once a process, as its command line and its parents
   *  change. Undefined until a scan saw it. */
  hasTty: boolean
  isPersons?: boolean
  /** Whether the dial's list has it now, and how often it came on it: its prompts are counted anew each time. */
  isListed: boolean
  times: number
  /** No process runs it. */
  isResting: boolean
  seenAt: number
  activeAt: number
  verdict?: Verdict
  /** When its verdict is asked for next; Infinity: once something changes. */
  dueAt: number
  wait: number
  isAsked: boolean
}

const iso = (ms: number): string => new Date(ms).toISOString()
const keyOf = (engine: string, conversation: string): string => `${engine}\0${conversation}`
const isOurs = (engine: string): engine is ProcessEngine => PROCESS_ENGINES.some((one) => one === engine)

export function openOutsideList(deps: OutsideListDeps): OutsideList {
  const whose = conversations(deps.conversations), held = new Map<string, Held>(), clarifies = new Map<string, string>()
  /** A question's id is of this run: after another start its prompts are counted from the first. */
  const run = randomUUID()
  let looking: NodeJS.Timeout | undefined, asking: NodeJS.Timeout | undefined, homes = ''
  let isScanned = false, isOver = false, isReadingTtys = false, hasFailed = false
  /** The one the others wait for, and how many have not answered. */
  let current: Held | undefined, hanging = 0

  // It is there before Chief is, whose folder this is.
  mkdirSync(deps.folder, { recursive: true, mode: 0o700 })
  const seen = openOutsideFile({ folder: deps.folder, changed: () => {} }), before = seen.rows() ?? []
  seen.close()
  const keeper = keepOutside({ folder: deps.folder, log: deps.log })
  for (const { path, store, clarifiedAt, ...row } of before) {
    held.set(row.id, {
      row, path, hasTty: false, isListed: false, times: 0, isResting: false, seenAt: -Infinity, activeAt: Date.parse(row.since),
      verdict: { told: { folder: row.folder, path, store } }, dueAt: Infinity, wait: AGAIN_MS, isAsked: false,
    })
    if (clarifiedAt) clarifies.set(row.id, clarifiedAt)
  }

  const drop = (id: string): void => { held.delete(id); clarifies.delete(id) }
  const due = (one: Held): void => { one.dueAt = Date.now(); one.wait = AGAIN_MS }

  function see(agent: HostAgent, engine: ProcessEngine, conversation: string, now: number): void {
    const id = observedAgentId(engine, conversation), state = agent.ended ? 'stopped' : STATES[agent.state]
    let one = held.get(id)
    // One that is over before it was ever seen is nobody to tell of.
    if (!one && agent.ended) return
    one ??= {
      row: { id, engine, conversation, name: '', folder: '', app: '', state, since: iso(agent.lastActivityAt), hasTerminal: false },
      hasTty: false, isListed: false, times: 0, isResting: false, seenAt: now, activeAt: 0, dueAt: Infinity, wait: AGAIN_MS, isAsked: false,
    }
    held.set(id, one)
    if (!one.isListed) one.times++
    const path = deps.observed.transcriptOf(id) ?? one.path, folder = agent.cwd ?? one.folder, pid = agent.callerPid ?? one.pid
    if (!one.isListed || path !== one.path || folder !== one.folder || pid !== one.pid || (state === 'working' && one.row.state !== 'working')) due(one)
    const waits = state === 'asking' ? deps.observed.waitsFor(id) : undefined
    stands(one, state, now, waits && { id: `${run} ${one.times} ${id} ${waits.nth}`, kind: waits.kind }, one.isListed ? now : agent.lastActivityAt)
    if (pid !== one.pid) Object.assign(one, { hasTty: false, isPersons: undefined })
    Object.assign(one, { path, folder, pid, isListed: true, isResting: agent.resting === true, activeAt: agent.lastActivityAt })
    Object.assign(one.row, { name: agent.name, app: agent.app === UNKNOWN_APP ? agentPlaceName(agent) : hostDisplayName(agent.app) })
  }

  /** [since]: from when it stands so, where it stood otherwise before. */
  function stands(one: Held, state: OutsideRow['state'], now: number, question?: OutsideRow['question'], since = now): void {
    const { row } = one
    if (state !== row.state || question?.id !== row.question?.id) row.since = iso(since)
    // Over: what it wrote last may still tell whose it is, once more.
    if (state === 'stopped' && row.state !== 'stopped') one.dueAt = !one.verdict || one.verdict.again ? now : Infinity
    row.state = state
    row.question = question
  }

  /** [one] is not on the dial's list. [pids]: the processes of those that are. */
  function missing(id: string, one: Held, pids: ReadonlySet<number | undefined>, now: number): void {
    one.isListed = false
    if (one.row.state === 'stopped') { if (now - Date.parse(one.row.since) >= DAY_MS || (one.verdict && !one.verdict.told)) drop(id); return }
    if (one.isResting) { drop(id); return }
    // That list holds fifty, and forgets the one that rested longest (observed.ts evict): this one is there while its process is.
    const rests = one.row.state === 'idle' || one.row.state === 'failed'
    if (rests && one.pid !== undefined && !pids.has(one.pid) && processAlive(one.pid)) return
    stands(one, 'stopped', now)
  }

  function look(): void {
    clearTimeout(looking)
    looking = undefined
    if (isOver) return
    try {
      const now = Date.now(), own = new Set<string>(), listed = new Set<string>(), pids = new Set<number | undefined>()
      for (const { engine, sessionId } of deps.own()) if (sessionId) own.add(keyOf(engine, sessionId))
      const entries = deps.entries()
      for (const { agent, source } of entries) if (source.id === 'harness' && agent.sessionId) own.add(keyOf(agent.engine, agent.sessionId))
      for (const { agent } of entries) {
        const { engine, sessionId, resting, lastActivityAt, callerPid } = agent
        if (!sessionId || !isOurs(engine) || own.has(keyOf(engine, sessionId)) || (resting && now - lastActivityAt > DAY_MS)) continue
        see(agent, engine, sessionId, now)
        listed.add(keyOf(engine, sessionId))
        pids.add(callerPid)
      }
      for (const [id, one] of held) {
        const key = keyOf(one.row.engine, one.row.conversation)
        if (own.has(key)) drop(id)
        else if (!listed.has(key)) missing(id, one, pids, now)
      }
      hasFailed = false
    } catch (error) {
      // Once, not at each hook of every agent.
      if (!hasFailed) deps.log(`[device] outside list · read · ${errorKind(error)}`)
      hasFailed = true
      return
    }
    tell()
    askNext()
  }

  /** Null: it is not told of, or not yet. */
  function rowOf(one: Held, now: number): OutsideRow | null {
    const { verdict, row } = one
    if (!verdict?.told || (verdict.again && now - one.seenAt < HEAD_WAIT_MS)) return null
    const { folder, path, store } = verdict.told, clarifiedAt = clarifies.get(row.id)
    return { ...row, folder, ...(path && { path }), ...(store && { store }), hasTerminal: row.hasTerminal && row.state !== 'stopped', ...(clarifiedAt && { clarifiedAt }) }
  }

  function tell(): void {
    const now = Date.now()
    let told = [...held.values()].flatMap((one) => { const row = rowOf(one, now); return row ? [{ one, row }] : [] })
    if (told.length > ROWS_MOST) {
      const rank = ({ row }: { row: OutsideRow }): number => row.state === 'asking' ? 0 : row.state === 'working' ? 1 : 2
      const kept = new Set([...told].sort((a, b) => rank(a) - rank(b) || b.one.activeAt - a.one.activeAt).slice(0, ROWS_MOST))
      // One that is over comes back by nothing but a hook, which tells of it anew.
      for (const { one, row } of told.filter((each) => !kept.has(each))) if (!one.isListed) drop(row.id)
      told = told.filter((each) => kept.has(each))
    }
    keeper.tell(told.map(({ row }) => row))
  }

  function askNext(): void {
    clearTimeout(asking)
    if (isOver || current || hanging >= HANGING_MOST) return
    let next: Held | undefined
    for (const one of held.values()) if (!one.isAsked && one.dueAt < (next?.dueAt ?? Infinity)) next = one
    if (next) { const one = next; asking = setTimeout(() => void ask(one), Math.max(0, one.dueAt - Date.now())) }
  }

  async function ask(one: Held): Promise<void> {
    current = one
    one.isAsked = true
    one.dueAt = Infinity
    hanging++
    const others = setTimeout(() => {
      one.verdict ??= { told: { folder: one.folder ?? '' }, again: true }
      goOn(one)
    }, HANGS_MS)
    const verdict = await verdictOf(one)
    clearTimeout(others)
    hanging--
    one.isAsked = false
    one.verdict = verdict
    const { row: { id, state }, seenAt, wait } = one, now = Date.now()
    // Unless something changed since it was asked for, and it is asked for again at once.
    if (verdict.again && one.dueAt === Infinity) {
      const left = seenAt + HEAD_WAIT_MS - now
      if (state !== 'stopped') {
        // Its head may take minutes: once the wait for it is over it is told of all the same.
        one.dueAt = now + (left > 0 ? Math.min(wait, left) : wait)
        one.wait = Math.min(wait * 2, AGAIN_MOST_MS)
      // It is over, and no more of it will be written.
      } else if (left > 0) drop(id)
    }
    goOn(one)
  }

  function goOn(one: Held): void {
    if (current === one) current = undefined
    if (isOver) return
    tell()
    askNext()
  }

  async function verdictOf(one: Held): Promise<Verdict> {
    const { row: { engine, conversation }, path, folder, pid } = one
    try {
      if (pid !== undefined) await lookAt([one])
      return await whose({ engine, session: conversation, path, folder, hasTerminal: one.row.hasTerminal })
    } catch (error) {
      deps.log(`[device] outside list · whose · ${errorKind(error)}`)
      return { told: { folder: folder ?? '' }, again: true }
    }
  }

  /** Whether a person is at each of [all], by its terminal, its command line and its parents. Returned are those where that changed. */
  async function lookAt(all: readonly Held[]): Promise<Held[]> {
    const rows = await deps.processes()?.catch(() => null), ttys = await processTtys(all.map(({ pid }) => pid!))
    const table = new Map(rows?.map((row) => [row.pid, row]))
    return all.filter((one) => {
      const { row, pid } = one, had = row.hasTerminal, tty = ttys.get(pid!)
      // One that `ps` didn't tell of keeps what is known of it.
      if (tty !== undefined) one.hasTty = tty !== null
      one.isPersons ??= isPersonsRun(row.engine, pid!, table)
      row.hasTerminal = one.hasTty && one.isPersons === true
      return row.hasTerminal !== had
    })
  }

  /** A terminal closes without a hook. */
  async function readTtys(): Promise<void> {
    const live = [...held.values()].filter(({ pid, row }) => pid !== undefined && row.state !== 'stopped')
    if (isReadingTtys || !live.length) return
    isReadingTtys = true
    for (const one of await lookAt(live).catch(() => [])) due(one)
    isReadingTtys = false
    askNext()
  }

  return {
    changed() { if (isScanned && !isOver) looking ??= setTimeout(look, LOOK_MS) },
    scanned() {
      if (isOver) return
      isScanned = true
      const { claude, codex } = deps.conversations.places, now = JSON.stringify([claude.roots(), codex.roots()])
      if (now !== homes) for (const one of held.values()) if (one.verdict?.again && one.row.state !== 'stopped') due(one)
      homes = now
      look()
      void readTtys()
    },
    clarified(agentId) {
      const agent = deps.entries().find((entry) => entry.source.id !== 'harness' && entry.agent.id === agentId)?.agent
      if (!agent?.sessionId || isOver) return
      clarifies.set(observedAgentId(agent.engine, agent.sessionId), iso(Date.now()))
      this.changed()
    },
    async close() {
      isOver = true
      clearTimeout(looking)
      clearTimeout(asking)
      await keeper.close()
    },
  }
}
