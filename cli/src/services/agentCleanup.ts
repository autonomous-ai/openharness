/**
 * Cleaning up after agents (docs/design/2026-10-11-agent-client.md, "Cleaning up"). Every harness an agent starts
 * spends the person's tokens while it works and sits in their windows while it waits, and its starter may forget it:
 * Harness closes the ones nobody needs any more (owner, October 12: "we need to properly clean up after too").
 *
 * - **With its starter.** A harness closed, by the person (a window, the phone, `harness close`) or by the agent that
 *   started it, closes the harnesses it started on this machine at once, working or not (`now`): nobody reads what an
 *   orphan does, and one that keeps working spends tokens for no one. It hears each stop as every service that follows
 *   agents does, once the stop is done (`CoreApi.agents.follow`, `stopped`), held for it while its process is down. Each
 *   other computer of the person's it started harnesses on is told the stop, and closes them by its own record (#5693):
 *   here, a stop another computer told is in `<data>/agent-cleanup-starters.json` (lib/starterStops.ts), and what that
 *   starter started here before it closes the same way. A computer that was off or out of reach then heard no stop: as
 *   its cleanup starts, and at its next look for what its core restored after, it asks each starter's computer which of
 *   them stopped (`starters_live`), and one it did not reach again at each of its next `START_ASK_AGAIN_LOOKS` looks.
 * - **When idle.** A harness another agent started that has sat `IDLE_CLOSE_MS` after its last answer is closed, once
 *   its screen says it is idle (`idle`): never one that works, waits for the person or holds a draft. Looked at every
 *   `LOOK_EVERY_MS`, by when its conversation last moved (`CoreApi.agents.lastActivity`), so a look costs no screen
 *   read until one has been quiet that long. Its process starting again counts as moving: a resume writes nothing a
 *   conversation's time is read from, and a harness the person resumed to read its answer was closed again within a
 *   minute (the review of #1234). Nor one that still runs background commands (a dev server, a test watcher), which the
 *   core refuses with their count (`SESSION_NOT_IDLE`, `backgroundCommands`), said once: until it has sat
 *   `BACKGROUND_CLOSE_MS` after its last answer, when it is closed whatever runs. An agent often leaves a server or a
 *   watcher running on purpose and a stale Hermes entry never ends, so without a ceiling it would stay open for ever.
 * - **Never the person's.** Neither touches a harness the person typed or pasted into from a window or the phone: it is
 *   theirs from then on, and kept so in `<data>/agent-cleanup.json` across restarts. Nor one whose starter the person
 *   kept as they closed it ("Only", #5704): the messages service writes that starter in `<data>/agent-cleanup-kept.json`
 *   (lib/keptStarters.ts) before the close, and each try of a cascade reads it, not a watch that could come late; what
 *   the try would have closed becomes theirs the same way. A harness the person started is never one this may close:
 *   the core refuses (`CoreApi.agents.closeStarted`).
 *
 * A close keeps the conversation, as `harness close` does: the person can resume it, and `harness show` still reads its
 * answer. One that had not started a conversation has none to keep, and its line says so. One line in the log for each
 * close.
 */
import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { Ledger, ledgerPath, type LedgerMember } from '../agentClient/ledger.js'
import { env } from '../config/env.js'
import type { AgentCleanupPort, CoreApi, CorePorts } from '../core/api.js'
import { backgroundSaid } from '../lib/backgroundSaid.js'
import type { AgentCloseResult } from '../lib/closeAgentService.js'
import { forgetKeptStarters, readKeptStarters, type KeptStarter } from '../lib/keptStarters.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import type { RegisteredSession } from '../lib/registry.js'
import { atomicWriteFile } from '../lib/secureState.js'
import { joinedPath, latestByChild, readJoined, startedByOneOf } from '../lib/startedChildren.js'
import { ensureStarterStops, readStarterStops, starterStopOf, starterStopsPath, type StarterStop } from '../lib/starterStops.js'
import { messagesRpc, RefusedError } from '../messages/rpc.js'
import { watchSettingFile } from '../messages/settingWatch.js'
import { removeSwarmLeftovers } from './swarmLeftovers.js'

/** How long a harness another agent started may sit idle after its last answer before it is closed. */
export const IDLE_CLOSE_MS = 30 * 60_000
/** How long one that still runs background commands may sit after its last answer before it is closed whatever runs. */
export const BACKGROUND_CLOSE_MS = 2 * 60 * 60_000
/** How often the harnesses agents started are looked at. */
export const LOOK_EVERY_MS = 60_000
/** How long one that would not close (working after all, waiting for the person) is left before it is asked again. */
export const ASK_AGAIN_MS = 5 * 60_000
/** How often a starter's harnesses are tried, and how far apart: a close can fail for a moment (its conversation's
 *  identity between two writes, `IDENTITY_UNAVAILABLE`), and one left open may go on working for no one. */
export const CASCADE_TRIES = 3
export const CASCADE_RETRY_MS = 5_000
/** The harnesses the person joined that are remembered, the newest. */
export const JOINED_MAX = 1_000
/** A stop is told to this many other computers at most, those of the starter's newest children, one at a time, each
 *  waited for ACROSS_MS and never asked again. */
export const TELL_COMPUTERS_MAX = 16
export const TELL_CHILDREN_MAX = 128
export const ACROSS_MS = 10_000
/** One request at a time to a computer, across stops: a tab of 128 agents closing at once asked one computer 128 times
 *  together. This many stops wait for it at most, the oldest dropped first and said in its stop's line. */
export const TELL_QUEUE_MAX = 128
/** How long a computer found out of reach is skipped by every stop, and what waits for it counted out of reach too: its
 *  harnesses get the restart check. A tab of 128 agents closing at once would otherwise wait 10 s a stop on a computer
 *  that is off (the leader, 2026-12-18). */
export const SKIP_AWAY_MS = 60_000
/** As the cleanup starts, this many computers are asked which of their starters stopped, those of the newest lines, one
 *  at a time, each waited for ACROSS_MS; and of each, this many starters, the newest: what `starters_live` reads. */
export const START_ASK_COMPUTERS_MAX = 16
export const START_ASK_IDS_MAX = 64
/** A computer that ask did not reach is asked again, the same starters, at each of this many of the next looks, until
 *  it answers: one that was off as this computer started may be back a minute later. A refusal is an answer. */
export const START_ASK_AGAIN_LOOKS = 5
/** The stops another computer told that are remembered as handled, the newest: the starters file's 64, and the start's
 *  ask of 16 computers for 64 starters each. */
export const HANDLED_MAX = 1_088

/** How long a delete's erase waits for the ledger's lock: a writer holds it for one appended line. The wait blocks this
 *  process, which the edge host's other services share, so it is a quarter of a second and not the ledger's own two:
 *  refused, the delete has deleted nothing yet and is asked again. */
export const FORGET_LOCK_WAIT_MS = 250

export interface AgentCleanupDeps {
  now?: () => number
  log?: (line: string) => void
  /** Before each look and each close of a starter's harnesses: a cleanup in its own process asks the core for the live
   *  agents then (services/agentCleanupProcess.ts). False: the core could not say which agents live. */
  refresh?: () => Promise<boolean>
  /** One request to another computer's messages service, through this computer's daemon. */
  ask?: (machineId: string, payload: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>
  /** Runs [look] every [ms]; returns how to stop. */
  every?: (ms: number, look: () => void) => () => void
  /** Waits [ms] before a starter's harnesses are tried again. */
  wait?: (ms: number) => Promise<void>
  /** Calls [changed] whenever the file at [path] may have changed; returns how to stop. */
  watch?: (path: string, changed: () => void) => () => void
  /** How long a delete's erase waits for the ledger's lock (`FORGET_LOCK_WAIT_MS`). */
  forgetLockWaitMs?: number
}


/** The starters file as one look sees it; null when it is not there or cannot be looked at: a throw in the minute's
 *  timer would end the edge host. */
function fileKey(file: string): string | null {
  try {
    const stats = statSync(file, { bigint: true })
    return `${stats.ino}:${stats.size}:${stats.mtimeNs}`
  } catch {
    return null
  }
}

/** One starter, whichever computer it runs on: agent ids hold no '/'. */
const starterKey = (starter: LedgerMember): string => `${starter.machineId}/${starter.agentId}`

/** How a request to another computer went; a stop's, too, dropped while it waited for that computer (TELL_QUEUE_MAX). */
type Reach = 'answered' | 'unreachable' | 'dropped' | { refused: string }
/** A stop waiting to be told to one computer, and how its tell went once it is. */
interface Waiting { stop: Record<string, unknown>; told: (reach: Reach) => void }

/** How a request to another computer that threw went: refused by its code, else not reached. */
const reachOf = (error: unknown): Reach => (error instanceof RefusedError ? { refused: codeOrLength(error.code) } : 'unreachable')

/** What did not go as asked, by kind: `; 1 out of reach; 1 dropped from a full queue; 1 refused UNKNOWN_ACTION`
 *  (refusals by code, in code order). */
function unanswered(reaches: readonly Reach[]): string {
  const outOfReach = reaches.filter((reach) => reach === 'unreachable').length
  const dropped = reaches.filter((reach) => reach === 'dropped').length
  const refused = new Map<string, number>()
  for (const reach of reaches) if (typeof reach === 'object') refused.set(reach.refused, (refused.get(reach.refused) ?? 0) + 1)
  const codes = [...refused.keys()].sort()
  return `${outOfReach ? `; ${outOfReach} out of reach` : ''}${dropped ? `; ${dropped} dropped from a full queue` : ''}${codes.map((code) => `; ${refused.get(code)} refused ${code}`).join('')}`
}

/** What one try of a starter's close closes: null when the core could not say which harnesses live. */
type Pick = () => Promise<RegisteredSession[] | null>
/** Whether the person kept [s] by [entry] as they closed its starter (#5704). */
type KeptBy = (s: RegisteredSession, entry: KeptStarter) => boolean

/** One run of a harness's process: a resume, a restore or a restart is another. */
const incarnation = (s: RegisteredSession): string => `${s.agentId}|${s.processIdentity?.pid ?? ''}|${s.processIdentity?.startMarker ?? ''}`

/** A harness in the log: its id, as its name and title hold the person's words. */
const label = (s: RegisteredSession): string => s.agentId.slice(0, 8)
const STARTER_CLOSED = 'the harness that started it was closed'
const STARTER_CLOSED_ELSEWHERE = 'the harness that started it on another computer was closed'

export function createAgentCleanup(core: CoreApi, deps: AgentCleanupDeps = {}) {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((line: string) => console.log(line))
  const refresh = deps.refresh ?? (async () => true)
  // Its daemon as the CLI reaches it, by its port and data folder: in its own process the core's link answers no
  // `daemon` query, so `core.daemon.port` is not known there.
  const ask = deps.ask ?? ((machineId: string, payload: Record<string, unknown>, timeoutMs: number) =>
    messagesRpc({ port: env.PORT, dataDir: core.dataDir, machineId }, payload, timeoutMs))
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((done) => { setTimeout(done, ms).unref() }))
  const watch = deps.watch ?? watchSettingFile
  const file = joinedPath(core.dataDir)
  const startersFile = starterStopsPath(core.dataDir)
  const saved = readJoined(file)
  // Kept in memory this run, and never written over the file it could not read.
  const joined = saved ?? new Map<string, number>()
  /** When one that would not close may be asked again. */
  const askAgainAt = new Map<string, number>()
  /** The ones whose close failed for more than their state, said once each. */
  const said = new Set<string>()
  /** The ones left open for their background commands, said once each. */
  const leftOpen = new Set<string>()
  /** When each run of a harness was first seen here: one seen since less than IDLE_CLOSE_MS is not closed, whatever
   *  its conversation says. A cleanup that just started has seen every run just now, so it closes nothing for its
   *  first half hour: not the harnesses the person typed into before it kept them (`joined`). */
  const seen = new Map<string, number>()
  /** The starters whose harnesses are being closed: two stops of one harness tell this twice. */
  const cascading = new Set<string>()
  /** The closes of starters' harnesses whose last try the core could not say which harnesses live at, with that try and
   *  what was left open (null: no try could say yet): the next look tries again, with no timer of its own. Each goes at
   *  that look. */
  let kept: Array<{ why: string; starters: number; pick: Pick; keptBy: KeptBy; attempt: number; left: RegisteredSession[] | null }> = []
  /** The ledger those stops share, read again only when a file changed: each read is both files whole, up to 4 MB and
   *  13 ms, so a tab of 128 agents closing at once read apart held this process 1.7 s. Let go after the last. */
  let cascadeLedger: Ledger | null = null
  /** Until when each computer found out of reach is skipped by every stop (SKIP_AWAY_MS). */
  const away = new Map<string, number>()
  /** The stops waiting for each computer one is told to now: one request at a time a computer (TELL_QUEUE_MAX). */
  const telling = new Map<string, Waiting[]>()
  /** Each stop another computer told, by its starter, at the time it was handled: a harness the person resumed to read
   *  it is not closed again when another stop rewrites the file. */
  const handled = new Map<string, number>()
  /** The starters file as the last pass read it, for the minute look. */
  let startersSeen: string | null = null
  /** The pass running over the starters file, and whether a change was heard since it began. */
  let passing: Promise<void> | null = null
  let owed = false
  /** The pass over the starters file as the cleanup first reaches its core (`onCoreReady`). */
  let firstPass: Promise<void> | null = null
  /** When this run began: a harness here from before it may have missed its starter's stop while this computer was off
   *  or out of reach; one started since was here to be told it. */
  const began = now()
  /** The passes of the start's ask over the live harnesses still to come: as the core can first say which live, and
   *  once more at the next look, for those it restored after (#5711). One that comes live later was resumed since, by
   *  the person or an agent, and is not asked about. */
  let startPasses = 2
  /** The starters asked which stopped this run, by computer, each with the asks it has left: the first, then one at each
   *  look while its computer is not reached, none once it answered or refused. START_ASK_COMPUTERS_MAX computers at
   *  most, of START_ASK_IDS_MAX starters each, over the run. */
  const startersAsked = new Map<string, Map<string, number>>()
  /** An ask of the starters' computers is under way: a connection or a look meanwhile asks nothing. */
  let asking = false
  let looking = false
  let stopped = false

  const save = (): void => {
    if (!saved) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      atomicWriteFile(file, JSON.stringify({ version: 1, joined: Object.fromEntries(joined) }), 'cache')
    } catch (error) {
      log(`[agent-cleanup] could not keep which harnesses the person joined: ${errorKind(error)}`)
    }
  }
  /** [agentId] is the person's from now: neither a cascade nor the idle rule closes it. False: it was already. */
  const markJoined = (agentId: string): boolean => {
    if (joined.has(agentId)) return false
    joined.set(agentId, now())
    for (const oldest of joined.keys()) {
      if (joined.size <= JOINED_MAX) break
      joined.delete(oldest)
    }
    return true
  }
  /** Of [picked], those whose starter the person kept as they closed it ([keptBy] an entry) become theirs, and the
   *  entries used are forgotten: each keeps once (#5704). The rest, to close; null when the file cannot be read now:
   *  read as none, it would close what the person kept, so nothing closes. */
  const keepKept = (picked: readonly RegisteredSession[], keptBy: KeptBy): RegisteredSession[] | null => {
    const entries = readKeptStarters(core.dataDir, now())
    if (!entries) return null
    const rest: RegisteredSession[] = []
    const used = new Set<KeptStarter>()
    for (const s of picked) {
      const by = entries.filter((entry) => keptBy(s, entry))
      if (!by.length) {
        rest.push(s)
        continue
      }
      for (const entry of by) used.add(entry)
      markJoined(s.agentId)
    }
    if (!used.size) return rest
    save()
    log(`[agent-cleanup] kept ${picked.length - rest.length} as the person's`)
    try {
      forgetKeptStarters(core.dataDir, [...used], now())
    } catch (error) {
      // Kept all the same: an entry left lapses within 24 hours, and until then only keeps what its starter started.
      log(`[agent-cleanup] could not forget which harnesses the person kept: ${errorKind(error)}`)
    }
    return rest
  }

  /** Closes [s] as the core lets this, whatever background commands it runs once [pastCeiling]; a close done is said. */
  const close = async (s: RegisteredSession, mode: 'idle' | 'now', why: string, pastCeiling = false): Promise<AgentCloseResult> => {
    // The ceiling is passed only when reached, so a core from before it is asked as it always was.
    const closing = pastCeiling ? core.agents.closeStarted?.(s.agentId, mode, true) : core.agents.closeStarted?.(s.agentId, mode)
    const result: AgentCloseResult = await (closing ?? Promise.resolve({ error: 'UNSUPPORTED' }))
    const running = result.backgroundCommands ?? 0
    // The sentence `harness close` prints (agentClient/commands.ts), from the same answer of the core.
    const kept = result.withoutConversation ? 'It had not started a conversation, so none was kept.' : 'Its conversation is kept.'
    if (result.closed) log(`[agent-cleanup] closed ${label(s)}: ${why}${running > 0 ? `, with ${backgroundSaid(running)}` : ''}. ${kept}`)
    return result
  }
  const failed = (s: RegisteredSession, why: string, result: AgentCloseResult): void =>
    log(`[agent-cleanup] could not close ${label(s)} (${why}): ${codeOrLength(result.error)}`)

  /** The harnesses [parentId] started, closed now: told after it stopped. Here, tried again a moment later when one
   *  would not close, and said once the tries are spent; then each other computer it started some on is told. */
  const closeStartedBy = async (parentId: string): Promise<void> => {
    if (cascading.has(parentId)) return
    cascading.add(parentId)
    const ledger = cascadeLedger ??= new Ledger(ledgerPath(core.dataDir))
    try {
      await closeOrphans(parentId, ledger)
      if (!stopped) await tellOthers(parentId, ledger)
    } finally {
      cascading.delete(parentId)
      if (!cascading.size) cascadeLedger = null
    }
  }
  /** Closes now what [starters] stopped starters started, as [pick] gives it at each try from try [first], of it only
   *  what is still left open ([open], null until a try could say) once a try left some, but those [keptBy] says the
   *  person kept: each that would not close, or all when the kept file could not be read, is tried again a moment later,
   *  and said once the tries are spent. A try at which the core could not say which harnesses live, the first too, keeps
   *  the close for the next look (`kept`), or counts what stayed open in one line if it was the last: a minute gives the
   *  core time to come back, and one left open goes on working for no one. */
  const closeTrying = async (why: string, starters: number, pick: Pick, keptBy: KeptBy, first = 1,
    open: RegisteredSession[] | null = null): Promise<void> => {
    let left = open
    for (let attempt = first; ; attempt++) {
      const picked = await pick()
      if (!picked) {
        if (attempt < CASCADE_TRIES) {
          kept.push({ why, starters, pick, keptBy, attempt, left })
          return
        }
        // No harness is known when no try could say: its stopped starters are counted.
        const what = left ? `${left.length} harness${left.length === 1 ? '' : 'es'}` : `what ${starters} stopped starter${starters === 1 ? '' : 's'} started`
        log(`[agent-cleanup] could not close ${what} (${why}); the core did not say which harnesses live`)
        return
      }
      // A retry is of those the last try left open: not one the person resumed since its close.
      const still = left
      const orphans = still ? picked.filter((s) => still.some((l) => l.agentId === s.agentId)) : picked
      if (!orphans.length) return
      // Read at each try: a keep written just before the close may land between two (#5704).
      const closing = keepKept(orphans, keptBy)
      const refused: Array<[RegisteredSession, AgentCloseResult]> = []
      // One at a time: each close saves a screen and stops a process, and a starter may have several.
      for (const s of closing ?? []) {
        const result = await close(s, 'now', why)
        if (!result.closed) refused.push([s, result])
      }
      // A kept file that could not be read closed none: each is tried again.
      left = closing ? refused.map(([s]) => s) : orphans
      if (!left.length || stopped) return
      if (attempt >= CASCADE_TRIES) {
        if (!closing) log('[agent-cleanup] could not read which harnesses the person kept; closed none')
        for (const [s, result] of refused) failed(s, why, result)
        return
      }
      await wait(CASCADE_RETRY_MS)
    }
  }
  const closeOrphans = (parentId: string, ledger: Ledger): Promise<void> => closeTrying(STARTER_CLOSED, 1, async () => {
    // In its own process a core that cannot say lists none, which is not none to close.
    if (!(await refresh())) return null
    const live = core.agents.live()
    // Its starter is back (resumed while this notice was held, or between tries): its harnesses are its again.
    if (live.some((s) => s.agentId === parentId)) return []
    const parents = new Set([parentId])
    const latest = latestByChild(ledger)
    return live.filter((s) => !joined.has(s.agentId) && startedByOneOf(s, parents, latest))
  },
  // Kept by its agent id alone: this process does not know its computer's id, and one id names one agent (#5704).
  (_s, entry) => entry.agentId === parentId)

  /** Tells each other computer [parentId] started harnesses on that it stopped, by each child's latest line, which names
   *  its starter. That computer closes them by its own record, as only it knows which of them the person typed into
   *  (docs/plans/2026-12-18-cross-computer-harness-design.md, approach 2). One line for the stop, by kind. */
  const tellOthers = async (parentId: string, ledger: Ledger): Promise<void> => {
    const lines = ledger.latestLines().filter((line) => line.by.agentId === parentId && line.child.machineId !== line.by.machineId)
      .slice(-TELL_CHILDREN_MAX)
    const computers = [...new Set(lines.map((line) => line.child.machineId).reverse())].slice(0, TELL_COMPUTERS_MAX)
    if (!computers.length) return
    // Told nothing, what it started there runs on until that computer's idle rule or its next start: said, by kind.
    if (!(await refresh())) {
      log('[agent-cleanup] told 0 other computers; the core did not say which harnesses live')
      return
    }
    if (core.agents.live().some((s) => s.agentId === parentId)) return
    // Dated after that check, as the core's stop carries no time: a starter resumed meanwhile is live and told nothing,
    // and the other computer closes only what its lines say was started before this.
    const stop = { action: 'starter_stopped', from: { machineId: lines.at(-1)!.by.machineId, agentId: parentId }, at: now() }
    for (const [machineId, until] of away) if (until <= now()) away.delete(machineId)
    const reaches: Reach[] = []
    for (const machineId of computers) reaches.push(await tell(machineId, stop))
    const told = reaches.filter((reach) => reach === 'answered').length
    log(`[agent-cleanup] told ${told} other computer${told === 1 ? '' : 's'}${unanswered(reaches)}`)
  }
  /** Tells [machineId] [stop] once the stops before it there were told: out of reach at once while it is skipped. */
  const tell = (machineId: string, stop: Record<string, unknown>): Promise<Reach> => new Promise((told) => {
    if ((away.get(machineId) ?? 0) > now()) { told('unreachable'); return }
    const waiting = telling.get(machineId)
    if (!waiting) {
      telling.set(machineId, [])
      void send(machineId, { stop, told })
      return
    }
    waiting.push({ stop, told })
    if (waiting.length > TELL_QUEUE_MAX) waiting.shift()!.told('dropped')
  })
  /** Asks [machineId] [first], then each stop that waits for it, one at a time. */
  const send = async (machineId: string, first: Waiting): Promise<void> => {
    const waiting = telling.get(machineId)!
    for (let next: Waiting | undefined = first; next; next = waiting.shift()) {
      let reach: Reach
      try {
        const answer = await ask(machineId, next.stop, ACROSS_MS)
        reach = answer.heard === true ? 'answered' : { refused: 'INVALID_RESPONSE' }
      } catch (error) {
        reach = reachOf(error)
      }
      next.told(reach)
      if (reach !== 'unreachable') continue
      away.set(machineId, now() + SKIP_AWAY_MS)
      for (const skipped of waiting.splice(0)) skipped.told('unreachable')
    }
    telling.delete(machineId)
  }

  const markHandled = (stop: StarterStop): void => {
    // Marked last, kept last: the oldest goes first.
    const key = starterKey(stop)
    handled.delete(key)
    handled.set(key, stop.at)
    for (const oldest of handled.keys()) {
      if (handled.size <= HANDLED_MAX) break
      handled.delete(oldest)
    }
  }
  /** Closes the harnesses here that a starter on another computer started before it stopped, as [stops] say: by each
   *  one's latest line, which names its starter, and this computer's own record of which the person typed into. */
  const closeStoppedElsewhere = async (stops: readonly StarterStop[]): Promise<void> => {
    if (!stops.length) return
    const stoppedAt = new Map(stops.map((stop) => [starterKey(stop), stop.at]))
    const latest = new Map(new Ledger(ledgerPath(core.dataDir)).latestLines().map((line) => [line.child.agentId, line]))
    // Handled from here on, the core able to say or not: what it cannot say of now is kept for the next looks
    // (`closeTrying`), and a file read again closes by them no more.
    for (const stop of stops) markHandled(stop)
    await closeTrying(STARTER_CLOSED_ELSEWHERE, stops.length, async () => {
      if (!(await refresh())) return null
      return core.agents.live().filter((s) => {
        // Its row names a starter only when it runs here (the core drops another computer's).
        if (s.startedBy !== 'agent' || s.parentAgentId || joined.has(s.agentId)) return false
        const line = latest.get(s.agentId)
        // A line after the stop is a run its starter began since. Both times are the starter's computer's clock.
        return !!line && line.at < (stoppedAt.get(starterKey(line.by)) ?? 0)
      })
    },
    // Kept by the starter its latest line names, as that computer's `keep_children { from }` wrote it here (#5704).
    (s, entry) => starterKey(latest.get(s.agentId)!.by) === starterKey(entry))
  }
  /** One read of the starters file: the stops not handled yet close what their starters started here. */
  const pass = async (): Promise<void> => {
    const seen = fileKey(startersFile)
    const stops = readStarterStops(core.dataDir, now())
    if (!stops) return
    startersSeen = seen
    await closeStoppedElsewhere(stops.filter((stop) => stop.at > (handled.get(starterKey(stop)) ?? 0)))
  }
  /** The starters file may have changed: one pass at a time, and one more after it for a change heard meanwhile. */
  const heard = (): Promise<void> => {
    owed = true
    passing ??= (async () => {
      try {
        while (owed) {
          owed = false
          await pass()
        }
      } catch (error) {
        log(`[agent-cleanup] could not close what a starter on another computer started: ${errorKind(error)}`)
      } finally { passing = null }
    })()
    return passing
  }

  /** One look at the harnesses agents started: each quiet for IDLE_CLOSE_MS is closed if it is idle. */
  const look = async (): Promise<void> => {
    if (looking || stopped) return
    looking = true
    try {
      await refresh()
      const live = core.agents.live()
      const gone = (id: string) => !live.some((s) => s.agentId === id)
      for (const id of askAgainAt.keys()) if (gone(id)) askAgainAt.delete(id)
      for (const id of said) if (gone(id)) said.delete(id)
      for (const id of leftOpen) if (gone(id)) leftOpen.delete(id)
      const runs = new Set(live.map(incarnation))
      for (const run of seen.keys()) if (!runs.has(run)) seen.delete(run)
      for (const s of live) if (!seen.has(incarnation(s))) seen.set(incarnation(s), now())
      for (const s of live) {
        if (stopped) return
        if (s.startedBy !== 'agent' || joined.has(s.agentId) || (askAgainAt.get(s.agentId) ?? 0) > now()) continue
        // Not before this run of it has been here that long; then by when its conversation last moved, its last answer
        // or later. Not known (an engine that keeps no dated transcript), it is left alone.
        const since = seen.get(incarnation(s))!
        if (now() - since < IDLE_CLOSE_MS) continue
        const last = await (core.agents.lastActivity?.(s.agentId) ?? Promise.resolve(null))
        if (last === null) continue
        const quiet = now() - Math.max(last, since)
        if (quiet < IDLE_CLOSE_MS) continue
        const why = `another agent started it, and it has sat idle ${Math.round(quiet / 60_000)} minutes`
        const result = await close(s, 'idle', why, quiet >= BACKGROUND_CLOSE_MS)
        if (result.closed) continue
        askAgainAt.set(s.agentId, now() + ASK_AGAIN_MS)
        const running = result.backgroundCommands ?? 0
        if (running > 0 && !leftOpen.has(s.agentId)) {
          leftOpen.add(s.agentId)
          log(`[agent-cleanup] left ${label(s)} open: ${backgroundSaid(running)}`)
        }
        // Working after all, or waiting for the person: asked again later, nothing to say. Anything else is said once.
        if (result.error !== 'SESSION_NOT_IDLE' && !said.has(s.agentId)) {
          said.add(s.agentId)
          failed(s, why, result)
        }
      }
      // Before the ask, so what its close keeps waits for the next look.
      const due = kept
      kept = []
      for (const { why, starters, pick, keptBy, attempt, left } of due) await closeTrying(why, starters, pick, keptBy, attempt + 1, left)
      await askStarters()
    } finally {
      looking = false
    }
  }

  const every = deps.every ?? ((ms: number, run: () => void) => {
    const timer = setInterval(run, ms)
    timer.unref()
    return () => clearInterval(timer)
  })
  const unschedule = every(LOOK_EVERY_MS, () => {
    // A watch can miss a change (one made as it re-armed, a file it could not watch): the file's look says to read it
    // again.
    if (fileKey(startersFile) !== startersSeen) void heard()
    void look().catch((error: unknown) => log(`[agent-cleanup] a look failed: ${errorKind(error)}`))
  })

  // Made before the first stop, so it can be watched from then: the messages service writes it as a stop arrives.
  try {
    ensureStarterStops(core.dataDir)
  } catch (error) {
    log(`[agent-cleanup] could not make the starters file: ${errorKind(error)}`)
  }
  const unwatch = watch(startersFile, () => { void heard() })

  // A harness closed or stopped (`agent_close`, Stop Harness, a purge): the harnesses it started close too. It follows no
  // agent as it runs: the looks above ask for the live ones.
  const unfollow = core.agents.follow?.((event) => {
    if (event.kind !== 'stopped') return
    void closeStartedBy(event.agentId).catch((error: unknown) => log(`[agent-cleanup] could not close what ${event.agentId.slice(0, 8)} started: ${errorKind(error)}`))
  }, { running: false })
  const port: AgentCleanupPort = {
    typed: (id) => {
      const s = core.agents.resolve(id)
      // The person's own harness has nothing to keep; one not known here is the core's word (it sends only these).
      if (s && s.startedBy !== 'agent') return
      if (markJoined(s?.agentId ?? id)) save()
    },
    forgetTold: async (agentId) => {
      try {
        new Ledger(ledgerPath(core.dataDir), deps.forgetLockWaitMs ?? FORGET_LOCK_WAIT_MS).forgetTold(agentId)
        return true
      } catch (error) {
        // Said here, where the kind is known: the delete is refused in the person's words (core/agents/lifecycle.ts).
        log(`[agent-cleanup] could not erase what ${agentId.slice(0, 8)} was told: ${errorKind(error)}`)
        return false
      }
    },
    stop: () => {
      stopped = true
      unschedule()
      unfollow?.()
      unwatch()
    },
  }
  /** As the cleanup starts: each computer a live harness here from before this run was started from is asked which of
   *  those starters stopped, as one that stopped while this computer was off or out of reach told it nothing. At its
   *  first connection where the core can say which harnesses live, and at the next look for those the core restored
   *  after (`startPasses`), each starter once; one not reached, again at each of the next START_ASK_AGAIN_LOOKS looks
   *  until it answers. Only at a start, not when the relay comes back without one: that event is the core's alone
   *  (docs/plans/2026-12-18-cross-computer-harness-design.md, "When B comes back"). One ask at a time. */
  const askStarters = async (): Promise<void> => {
    if (asking) return
    asking = true
    try {
      let fresh = false
      if (startPasses > 0) {
        // The ledger first, as for a stop: a computer no starter on another ever started a harness on asks its core
        // nothing. A core that cannot say leaves the pass to the next connection or look.
        const remote = new Ledger(ledgerPath(core.dataDir)).latestLines().filter((line) => line.by.machineId !== line.child.machineId)
        const live = remote.length ? await refresh() && core.agents.live() : []
        if (live) {
          startPasses--
          const candidates = new Set(live.filter((s) => s.startedBy === 'agent' && !s.parentAgentId && !joined.has(s.agentId)
            && s.registeredAt < began).map((s) => s.agentId))
          // The newest line's computer first: the map keeps its computers in the order they came.
          for (const { by, child } of remote.reverse()) {
            const ids = startersAsked.get(by.machineId)
            if (!candidates.has(child.agentId) || ids?.has(by.agentId)) continue
            if (ids ? ids.size >= START_ASK_IDS_MAX : startersAsked.size >= START_ASK_COMPUTERS_MAX) continue
            startersAsked.set(by.machineId, (ids ?? new Map<string, number>()).set(by.agentId, 1 + START_ASK_AGAIN_LOOKS))
            fresh = true
          }
        }
      }
      const computers: Array<[string, Set<string>]> = []
      for (const [machineId, ids] of startersAsked) {
        const due = [...ids].filter(([, asks]) => asks > 0).map(([agentId]) => agentId)
        if (due.length) computers.push([machineId, new Set(due)])
      }
      if (computers.length) await askWhichStopped(computers, !fresh)
    } finally {
      asking = false
    }
  }
  /** Asks each of [computers] which of its starters stopped, one at a time, each waited for ACROSS_MS: what it says
   *  stopped closes as a told stop does, at the time it gave, kept for the next looks when the core cannot say which
   *  harnesses live (`closeTrying`). One not reached has an ask fewer left, one that answered or refused none. One line,
   *  by kind. */
  const askWhichStopped = async (computers: ReadonlyArray<[string, Set<string>]>, again: boolean): Promise<void> => {
    const stops: StarterStop[] = []
    const reaches: Reach[] = []
    for (const [machineId, ids] of computers) {
      try {
        const answer = await ask(machineId, { action: 'starters_live', agentIds: [...ids] }, ACROSS_MS)
        if (Array.isArray(answer.stopped)) {
          reaches.push('answered')
          // Only a starter asked of that computer, once, at a time it gave: what it says of any other closes nothing.
          const open = new Set(ids)
          for (const entry of answer.stopped) {
            const stop = typeof entry === 'object' ? starterStopOf({ ...entry, machineId }) : null
            if (stop && open.delete(stop.agentId)) stops.push(stop)
          }
        } else reaches.push({ refused: 'INVALID_RESPONSE' })
      } catch (error) {
        reaches.push(reachOf(error))
      }
      const asked = startersAsked.get(machineId)!
      for (const agentId of ids) asked.set(agentId, reaches.at(-1) === 'unreachable' ? asked.get(agentId)! - 1 : 0)
    }
    log(`[agent-cleanup] asked ${computers.length} other computer${computers.length === 1 ? '' : 's'}${again ? ' again' : ''} which starters stopped: ${stops.length} stopped${unanswered(reaches)}`)
    await closeStoppedElsewhere(stops)
  }
  /** As the cleanup reaches its core, at each connection: once, what another computer told while it was down; then the
   *  start's ask of the starters' computers (`askStarters`). */
  const onCoreReady = async (): Promise<void> => {
    await (firstPass ??= heard())
    // Its callers do not wait for it: a rejection would end the process. One that threw is said; the next look passes.
    await askStarters().catch((error: unknown) => log(`[agent-cleanup] could not ask the starters' computers which stopped: ${errorKind(error)}`))
  }
  return { port, look, closeStartedBy, onCoreReady }
}

export function startAgentCleanup(core: CoreApi, ports: CorePorts): void {
  const cleanup = createAgentCleanup(core, {})
  ports.agentCleanup = cleanup.port
  // In the core's own process its core is there from the start.
  void cleanup.onCoreReady()
  // What the deleted Swarm left in the data folder goes as the edge host starts, out of the core's way (until 2027-01-14).
  // It never rejects: each name's failure is its own, said in the log.
  void removeSwarmLeftovers({ dataDir: core.dataDir, log: (line) => console.log(`[agent-cleanup] ${line}`) })
}
