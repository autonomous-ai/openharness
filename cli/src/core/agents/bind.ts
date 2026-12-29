/**
 * Binding: a session to its agent (`handleRegistered`, after the registry took a hook's or a discovery's
 * registration) and a running engine process to the session it is in (`bindObservedAgent`, from the
 * reconciler's scans: a resume named on the command line, a session the process changed to without a
 * hook, or one repaired by looking for it).
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 10: docs/design/2026-10-03-harnessd.md).
 */
import { stat } from 'node:fs/promises'
import { transcriptOf, processSessionOf } from '../../engines/identities.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { cursorDataDir } from '../../engines/cursor/contract.js'
import { HERMES_SANDBOX_HOLD } from '../../engines/hermes/contract.js'
import { isOpenclawLocalStopped, openclawLocalStopped, OPENCLAW_FIRST_TASK, OPENCLAW_SCREEN_HOLDS, OPENCLAW_STATES, readOpenclawScreen, type OpenclawScreen } from '../../engines/openclaw/contract.js'
import { OTHER_ENGINE_STATES } from '../../engines/otherEngines.js'
import { continuationOf } from '../../engines/sessionFiles.js'
import { sessionStoreOf } from '../../engines/sessionStoreContracts.js'
import type { TurnRecaps } from '../turns/recaps.js'
import { paneReadIdentity } from '../transcripts/readIdentity.js'
import type { AutonomousDeviceInput } from '../deviceInput.js'
import { openclawStartingUntil } from '../../lib/agentFrame.js'
import { isRecentlyDeleted } from '../../lib/deletedSessions.js'
import { transcriptIsFirstTurn } from '../../lib/firstTurnReplay.js'
import { errorKind, sid } from '../../lib/log.js'
import type { openclawUserRowSince } from '../../lib/openclawStore.js'
import { startMarkerMs } from '../../lib/processProof.js'
import { matchesLaunchReceipt, projectDisplayName, type registry, type RegisteredSession } from '../../lib/registry.js'
import type { SessionInputController } from '../../lib/sessionInput.js'
import { findLiveSession, findResumedTranscript } from '../../lib/sessionRepair.js'
import type { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import { conversationKey, type ConversationOwners } from './conversationOwners.js'
import type { createHermesTerminal } from './hermesTerminal.js'
import type { DiscoveredTerminalAgent } from '../../lib/terminalAgentDiscovery.js'
import type { PassAnswer } from '../../lib/terminalAgentReconciler.js'

/** Between session-binding attempts for a process whose engine store is not resolvable yet. */
export const REPAIR_RETRY_MS = 60_000
/** A NEW process is waiting for a session that is about to appear. Muse makes
 *  this concrete — its session is only claimable once the user has typed, because a file with no turn in
 *  it cannot be told apart from the ones muse opens for itself. Backing off a full minute there costs the
 *  FIRST message: the pane answers while web and device show nothing. So keep sweeping for a while first,
 *  then settle into the slow rhythm for processes that will never resolve. */
const REPAIR_EAGER_ATTEMPTS = 24   // ≈2 min at the activity period: each eager sweep asks for the next pass soon

/**
 * What an OpenClaw agent says while its Gateway is gone, by what the TUI's activity says of its sign-in: each names its
 * own fix. Each is cleared only by a line the Gateway answered.
 */
const GATEWAY_HOLDS = { approval: OPENCLAW_STATES.approval, refused: OPENCLAW_STATES.signInRefused, gone: OPENCLAW_STATES.noGateway }
const GATEWAY_HOLD_SAID = new Set<string>(Object.values(GATEWAY_HOLDS))
/** What an OpenClaw agent says while its pane shows a screen its TUI cannot work for Harness on. */
const OPENCLAW_HOLDS = new Set<string>([...Object.values(OPENCLAW_SCREEN_HOLDS), ...GATEWAY_HOLD_SAID, OPENCLAW_STATES.boxHeld])
/** What the other engines' reader says on a row while its worker is out or it rebuilds the live view. */
const OTHER_ENGINE_HOLDS = new Set<string>(Object.values(OTHER_ENGINE_STATES))
/** How long OpenClaw's Gateway is gone before its agent is held: a drop the TUI reconnects from by itself is not. */
const GATEWAY_HOLD_MS = 10_000
/** How long a pane is read every 5 s once its Gateway went or came back: GATEWAY_HOLD_MS, and one read more, as the one
 *  due then may land on the `connecting` of a try. */
const GATEWAY_FOLLOW_MS = 15_000
/** How long a run, or a wait on the pane, brings a pass every 5 s: its end can stay unseen for good, and then the
 *  backstop's passes look for it. */
const PANE_FOLLOW_MS = 60 * 60_000
/** Between two `/session` tries on a pane whose history did not load, and how many in a row: OpenClaw's own remedy,
 *  which a load that fails again answers with one more `history failed:` line. */
const SESSION_RETRY_MS = 20_000
const SESSION_TRIES = 5
/** How long a `/session`'s load is left to end when no line says it failed: OpenClaw's history request times out at
 *  30 s, and a newer `/session` drops the load in flight (its tui `setSession`). */
const SESSION_LOAD_MS = 35_000
/** How long an OpenClaw's first task waits, not counting the time its agent is held or its TUI starts, before its launch
 *  fails. */
const FIRST_TASK_BOUND_MS = 180_000
/** How long the serial discovery pass waits for OpenClaw's store about a typed first task, every other agent behind it: a
 *  read waits up to 5 s on a locked database. A store slower than this says nothing this pass. */
const STORE_READ_MS = 1_000
/** The keys an agent moved off last (`/new`) asked about its typed first task besides its own: its user row is under the
 *  key the pane was on as OpenClaw took it. More moves than this within the task's bound are not a case. */
const EARLIER_KEYS_ASKED = 3

/**
 * The status line says the Gateway answered: the TUI connected, its history loaded or not, or the Gateway said it is
 * starting. The one line that ends a Gateway outage: a starting Gateway is running.
 */
const openclawGatewayAnswered = (screen: OpenclawScreen): boolean =>
  screen.state === 'ready' || screen.state === 'no-history' || screen.gatewayStarting

/**
 * The status line says the Gateway is gone: `gateway disconnected: <error>` at a failed try, or the bare `disconnected`
 * the TUI draws once that line has stood 5 s with no try answered (its status timeout), the same outage. Late in one the
 * tries come 16 and 30 s apart, so a pane is mostly read on the bare line: counted only from the other, a lasting
 * outage was held a minute late or not at all (e2e/openclawShow.e2e.ts row 8).
 */
const openclawGatewayGone = (screen: OpenclawScreen): boolean =>
  screen.state === 'no-gateway' || (screen.state === null && screen.gatewayLost)

/**
 * The hold a pane's screen gives its agent. A stopped local run keeps the reason it was seen with once OpenClaw's later
 * footer no longer says it. The Gateway holds never apply to a local run, which has no Gateway, and the Gateway gone
 * holds only once it has been gone GATEWAY_HOLD_MS.
 */
function openclawScreenHold(screen: OpenclawScreen, agent: RegisteredSession, gatewayGoneMs: number): string | undefined {
  if (screen.state === 'local-stopped') {
    if (screen.stopped !== null) return openclawLocalStopped(screen.stopped)
    return isOpenclawLocalStopped(agent.identityHold) ? agent.identityHold : openclawLocalStopped(null)
  }
  if (openclawGatewayGone(screen)) return gatewayGoneMs < GATEWAY_HOLD_MS || agent.openclawLocal ? undefined : GATEWAY_HOLDS[screen.signIn ?? 'gone']
  return screen.state && !agent.openclawLocal ? OPENCLAW_SCREEN_HOLDS[screen.state] : undefined
}

/** Birth time of a transcript in ms, or 0 when it cannot be read (treated as "not newer than the agent").
 *  A filesystem that keeps no birth time reports 0 for it: the change time, then the write time, stand in. */
export async function statBirthMs(path: string, statFile: (path: string) => Promise<{ birthtimeMs: number; ctimeMs: number; mtimeMs: number }> = stat): Promise<number> {
  const st = await statFile(path).catch(() => null)
  if (!st) return 0
  const birth = st.birthtimeMs || st.ctimeMs || st.mtimeMs
  return Number.isFinite(birth) ? birth : 0
}

/** What the registry says about a registration it just took. */
export type RegisteredMeta = {
  isNew: boolean
  evicted: string | null
  rebound: string | null
  orphaned?: { agentId: string; sessionId: string } | null
  hookEvent?: string
  /**
   * When the binding a rebind replaced began, epoch ms. Set by the hook door only, on the engine's own
   * new-conversation hook (Claude Code's `/clear`, Codex's `/new`).
   */
  newConversationSince?: number
  /** A saved binding's evidence recovered; rebuild even an inline parser of the old file. */
  recovered?: boolean
}

export interface BindDeps {
  registry: Pick<typeof registry, 'inheritName' | 'confirmSessionUnbound' | 'byAgent' | 'byProcess' | 'register' | 'has' | 'bySession' | 'setIdentityHold' | 'revalidateBinding' | 'setOpenclawStateDir' | 'takeFirstTask' | 'firstTaskTaken' | 'afterTransaction' | 'setLaunch'>
  mirror: Pick<TurnRecaps, 'inheritSummary'>
  forgetSession: (id: string, opts?: { force?: boolean; keepAgent?: boolean; keepInput?: boolean; agentId?: string }) => Promise<void>
  /** The app. */
  clients: { send(frame: { type: string; payload: Record<string, unknown> }): void }
  attachSession: (session: RegisteredSession, reset?: boolean, replayCursorFromStart?: boolean, replayFromStart?: boolean) => Promise<boolean>
  announceSession: (session: RegisteredSession) => void
  stoppedAgents: Pick<StoppedAgentStore, 'save' | 'finishResume' | 'get'>
  syncRecapPool: () => void
  input: Pick<SessionInputController, 'forget' | 'awaitingConfirmation' | 'waitsForPane' | 'firstTaskWaiting' | 'typeCommand' | 'expectFirstTask' | 'isStopping' | 'ownsBox' | 'adoptTypedFirstTask' | 'firstTaskConfirmed'>
  /** Types an agent's first task into its pane as the person's own message (core/input.ts `submitAgent`), which the input
   *  keeps from its hand-over until a turn takes it (`expectFirstTask`). */
  submitFirstTask: (agentId: string, task: string) => void
  deviceInput: Pick<AutonomousDeviceInput, 'forget'>
  /** Where Copilot, Grok and agy keep their sessions. */
  homes: { copilot: string; grok: string; agy: string }
  /** One owner per conversation, stopped harnesses included (conversationOwners.ts). */
  owners?: Pick<ConversationOwners, 'settle'>
  /** The agent's pane as it shows now, or null when it cannot be read: OpenClaw's TUI names its session nowhere else. */
  capturePane: (agentId: string) => Promise<string | null>
  /** The revision of a session's turn activity as it is now (lib/turnActivity.ts), read before its pane is captured. */
  activityRevision: (sessionId: string) => number | undefined
  /** Tells an OpenClaw session's live stream what its pane read on this pass (engines/openclaw/live.ts), and hands the
   *  capture on to the model chip, as the footer draws the model, and to the turn activity with [revision], its
   *  revision read before the capture: what landed after the capture wins over it (core rule 6). This is the pane's one
   *  capture. Whether a stream took the reading: an agent bound but not yet attached has none. */
  openclawPaneRead: (sessionId: string, reading: { ready: boolean; gatewayLost: boolean; running: boolean }, capture: string, revision: number | undefined) => boolean
  /** Whether a bound OpenClaw session's pane may show anything its last read did not (live.ts `paneDue`). */
  openclawPaneDue: (sessionId: string) => boolean
  /** The state folder an OpenClaw TUI holds open, or null when its open files cannot be read (lib/openclawStore.ts). */
  openclawStateDir: (pid: number) => Promise<string | null>
  /** Whether OpenClaw's store holds a user row for a session key written after a time; null when it cannot say. */
  openclawUserRowSince: typeof openclawUserRowSince
  /** What a Hermes's record of its own terminal says (hermesTerminal.ts). Absent, a Hermes is bound by its hooks and the repair. */
  hermesTerminal?: ReturnType<typeof createHermesTerminal>
  /** Whether the session's live stream is still held, to be resumed where it stopped, by its reader itself. */
  followsLive: (sessionId: string) => boolean
}

/** What one pass over a process works with: its authority check, its holds, and its contained native reads and registrations. */
interface BindPass {
  current: () => boolean
  hold: (error: unknown) => boolean
  commit: (input: Parameters<BindDeps['registry']['register']>[0]) => ReturnType<BindDeps['registry']['register']>
  /** `empty` says when a completed read read nothing, so it counts as none: an OpenClaw pane with no screen. */
  read: <T>(work: () => Promise<T>, empty?: (value: T) => boolean) => Promise<{ value: T } | null>
  mayClaim: (id: string) => boolean
}

export function createBinding({
  registry, mirror, forgetSession, clients, attachSession, announceSession, stoppedAgents, syncRecapPool,
  input, submitFirstTask, deviceInput, homes, owners, capturePane, activityRevision, openclawPaneRead, openclawPaneDue, openclawStateDir, hermesTerminal,
  followsLive, openclawUserRowSince,
}: BindDeps) {
  /**
   * Forks whose engine session has not reported in yet, agentId → the SOURCE's sessionId. A fork's tile
   * should open with the source's last recap on it, the way its pane opens with the source's transcript
   * — but the mirror keys by session, and the fork's session id is the engine's to name, minutes later
   * over a hook. Settled the moment it binds, below.
   */
  const pendingForkInherit = new Map<string, string>()
  /** Whether a stop, restart, retarget or resume owns the agent right now (`whileChanging`). */
  let changing: (agentId: string) => boolean = () => false
  /**
   * The OpenClaw TUI process whose state folder each agent's was last read from, agentId → `pid:startMarker`. A restart
   * resumes the same key, so only a new process says the folder may have changed. Cleared at 256 entries rather than
   * aged: that costs one more read per agent.
   */
  const openclawFolderReads = new Map<string, string>()
  const tuiProcess = (tui: DiscoveredTerminalAgent['processIdentity']): string => `${tui.pid}:${tui.startMarker}`
  const readOpenclawStateDir = (agentId: string, tui: DiscoveredTerminalAgent['processIdentity']): Promise<string | null> => {
    if (openclawFolderReads.size >= 256) openclawFolderReads.clear()
    openclawFolderReads.set(agentId, tuiProcess(tui))
    return openclawStateDir(tui.pid)
  }
  /**
   * When each agent's pane first read its Gateway gone since the Gateway last answered, agentId → ms. Through a lasting
   * outage the TUI redraws `gateway disconnected: <error>` at each try to reconnect and a bare `disconnected | idle` or
   * `startup failed | idle` between them, so a hold set and cleared by each line went and came back every few seconds
   * (reproduction, 2026-11-19); those lines and a start or a run neither end the outage nor count it again.
   * Cleared at 256 entries rather than aged: a hold then comes late, never early.
   */
  const gatewayGone = new Map<string, number>()
  /** How long the pane has read its Gateway gone, as of this pass; 0 for a pass that reads anything else. */
  const gatewayGoneMs = (agentId: string, screen: OpenclawScreen): number => {
    if (openclawGatewayAnswered(screen)) gatewayGone.delete(agentId)
    if (!openclawGatewayGone(screen)) return 0
    const since = gatewayGone.get(agentId)
    if (since !== undefined) return Date.now() - since
    if (gatewayGone.size >= 256) gatewayGone.clear()
    gatewayGone.set(agentId, Date.now())
    return 0
  }
  /**
   * When each agent's pane was first read with its Gateway gone, or back, agentId → which, and when. Only a pane a drop
   * was read on has one, until GATEWAY_FOLLOW_MS after its return. A new one first lets go of those whose agent the
   * registry no longer has, so it holds the live rows' at most.
   */
  const gatewayTurns = new Map<string, { back: boolean; at: number }>()
  /**
   * Whether the pane's Gateway went or came back within GATEWAY_FOLLOW_MS, as of this pass. Either takes several reads to
   * settle, the hold above as it goes and two idle reads as it is back (engines/openclaw/live.ts closes a turn its restart
   * left open), and nothing else brings a pass in a pane nobody views (#5674). Counted from the change alone: an outage
   * lasts hours, and an idle pane keeps its `gateway reconnected` until it is next redrawn.
   */
  const gatewayTurned = (agentId: string, ready: boolean, lost: boolean): boolean => {
    const now = Date.now()
    const last = gatewayTurns.get(agentId)
    // A run, a start or an overlay over the line says neither.
    if (last ? (ready || lost) && ready !== last.back : lost) {
      if (!last) for (const id of gatewayTurns.keys()) if (!registry.byAgent(id)) gatewayTurns.delete(id)
      gatewayTurns.set(agentId, { back: ready, at: now })
      return true
    }
    if (!last) return false
    if (now - last.at < GATEWAY_FOLLOW_MS) return true
    if (ready && !lost) gatewayTurns.delete(agentId)
    return false
  }
  /** Since when each agent's pane shows its run, and since when it waits: `<which> <agentId>` → ms. A new one first lets
   *  go of those whose agent the registry no longer has, so it holds two for each live row at most. */
  const followedSince = new Map<string, number>()
  /** Whether a run or a wait of the agent's is `on` as of this pass, and began within PANE_FOLLOW_MS. A TUI that missed its
   *  run's end or hangs shows the run for as long as it lives, and a first task waits as long as the Gateway is gone
   *  (`firstTaskOverdue`): one such pane kept a pass coming every 5 s for good (#5674). */
  const follows = (which: 'run' | 'wait', agentId: string, on: boolean): boolean => {
    const key = `${which} ${agentId}`
    if (!on) { followedSince.delete(key); return false }
    const since = followedSince.get(key)
    if (since !== undefined) return Date.now() - since < PANE_FOLLOW_MS
    for (const other of followedSince.keys()) if (!registry.byAgent(other.slice(other.indexOf(' ') + 1))) followedSince.delete(other)
    followedSince.set(key, Date.now())
    return true
  }
  /**
   * The `/session` tries on each agent's pane since its history last failed to load, agentId → how many, when the last,
   * and how many `history failed:` lines the pane showed then. A pass that reads any other state forgets them: a
   * reconnect or a load that worked ends the run. Cleared at 256 entries rather than aged: a try then comes sooner, and
   * OpenClaw takes a `/session` at any time.
   */
  const sessionTries = new Map<string, { tries: number; lastAt: number; failures: number }>()
  /**
   * How long each agent's first task has waited, agentId → when this daemon first saw it wait, the time it was paused
   * since, and since when it is paused now. A first task once waited for ever: typed into a TUI whose history had not
   * loaded, it was refused, given up with a log line, and `show` said idle (reproduction, 2026-11-19). The time held,
   * or starting, is not counted, so a person who starts the Gateway late, or a Gateway slow to start, still gets the task
   * typed. In memory, as holds are: after a restart the count starts again from the new daemon's first pass, late, never
   * early; cleared at 256 entries too.
   */
  const firstTaskClock = new Map<string, { seenAt: number; pausedMs: number; pausedSince?: number }>()
  /**
   * Whether the agent's first task waits: on its row untyped, or typed and not yet confirmed (a mark a restart keeps), or
   * handed over and not yet confirmed. Its clock goes once it does not.
   */
  const firstTaskWaits = (agent: RegisteredSession): boolean => {
    const waits = !!agent.firstTask || !!agent.firstTaskTyped || input.firstTaskWaiting(agent.agentId)
    if (!waits) firstTaskClock.delete(agent.agentId)
    return waits
  }
  /**
   * Whether the agent's waiting first task has waited FIRST_TASK_BOUND_MS, from the latest of its TUI's start, its
   * registration and this daemon's first pass over it. A resume keeps its old `registeredAt`, so the row's own time alone
   * would fail a resumed task at once. Paused while the agent is held, and while its pane reads starting (its TUI still
   * reaching its Gateway, or the Gateway starting): no TUI can take a task then. Not while the box holds the person's
   * text: a draft nobody clears would keep the task waiting for ever. Never while the pane shows a run with the task
   * typed: OpenClaw at work on it, its user row late. Kept up to date on every pass that reads the pane.
   */
  const firstTaskOverdue = (agent: RegisteredSession, tui: DiscoveredTerminalAgent['processIdentity'], screen: OpenclawScreen): boolean => {
    const now = Date.now()
    let clock = firstTaskClock.get(agent.agentId)
    if (!clock) {
      if (firstTaskClock.size >= 256) firstTaskClock.clear()
      clock = { seenAt: now, pausedMs: 0 }
      firstTaskClock.set(agent.agentId, clock)
    }
    if ((agent.identityHold && agent.identityHold !== OPENCLAW_STATES.boxHeld) || screen.state === 'starting') {
      clock.pausedSince ??= now
      return false
    }
    if (clock.pausedSince !== undefined) {
      clock.pausedMs += now - clock.pausedSince
      delete clock.pausedSince
    }
    if (screen.state === 'busy' && input.awaitingConfirmation(agent.agentId)) return false
    const from = Math.max(agent.registeredAt, startMarkerMs(tui.startMarker) ?? 0, clock.seenAt)
    return now - from - clock.pausedMs >= FIRST_TASK_BOUND_MS
  }
  /**
   * The end of each unbound OpenClaw's starting minute already announced, agentId → that end
   * (lib/agentFrame.ts `openclawStartingUntil`). A frame reads `starting` off the clock, so nothing else tells a window
   * or a watch that it ended. Keyed by the end, so a TUI started again has its own minute announced. Cleared at 256
   * entries rather than aged: an agent is then announced once more, never missed.
   */
  const startingAnnounced = new Map<string, number>()
  const announceStartingEnd = (agent: RegisteredSession): void => {
    const until = openclawStartingUntil(agent)
    if (until === null || Date.now() < until || startingAnnounced.get(agent.agentId) === until) return
    if (startingAnnounced.size >= 256) startingAnnounced.clear()
    startingAnnounced.set(agent.agentId, until)
    announceSession(agent)
  }
  /**
   * The hold a failed native read set, agentId → that hold as the row stored it: its reason, and the row's
   * `evidenceRevision` right after. Nothing else let that hold go: a Codex at its folder-trust question has no
   * conversation to check or register, so one process read that failed while the npm wrapper was still starting its
   * native child held it for good, and `harness wait` never saw the question (e2e/agentClient.e2e.ts, "an agent is told,
   * not left waiting…", CLI end to end runs 43670913136 shard 5 and 43503224991). Every later change to the row's
   * evidence raises its revision, so a hold another reason set since, or the same words set again by another path, is
   * never this one. In memory only, as holds are.
   */
  const readHolds = new Map<string, { reason: string; revision: number | undefined }>()
  /** The agent's row, while it still carries the hold remembered for it. */
  const readHeld = (agentId: string): RegisteredSession | undefined => {
    const remembered = readHolds.get(agentId)
    if (!remembered) return undefined
    const row = registry.byAgent(agentId)
    return row?.identityHold === remembered.reason && row.evidenceRevision === remembered.revision ? row : undefined
  }
  /**
   * First goes every entry whose agent is gone or whose row moved on, so one whose agent is gone lasts only until the
   * next hold is remembered. At 256 the map starts over, as `openclawFolderReads` does: a hold forgotten that way stays
   * until its own reason clears it, as every hold did before.
   */
  const rememberReadHold = (agentId: string): void => {
    for (const id of readHolds.keys()) if (!readHeld(id)) readHolds.delete(id)
    if (readHolds.size >= 256) readHolds.clear()
    const row = registry.byAgent(agentId)
    if (row?.identityHold) readHolds.set(agentId, { reason: row.identityHold, revision: row.evidenceRevision })
  }
  /**
   * Each agent's transcript as its last continuation look found it, agentId → the path, its size and time stated before
   * that read, and whether it found a marker the agent is not on yet, or could not read the tail (`waiting`): then each
   * pass that comes looks again, and asks for none sooner. A marker is the file's last record, so a transcript whose size
   * and time have not moved holds none it did not hold then. A new agent's entry first lets go of those whose agent the
   * registry no longer has, so it holds the live rows' at most.
   */
  const continuations = new Map<string, { path: string; size: number; mtimeMs: number; waiting: boolean }>()
  const lookedAt = (agentId: string, path: string, before: { size: number; mtimeMs: number } | null, waiting: boolean): void => {
    if (!before) { continuations.delete(agentId); return }
    if (!continuations.has(agentId)) for (const id of continuations.keys()) if (!registry.byAgent(id)) continuations.delete(id)
    continuations.set(agentId, { path, size: before.size, mtimeMs: before.mtimeMs, waiting })
  }
  /**
   * Whether a bind pass over [row]'s process may read or bind anything, asked before a discovery pass skips an
   * observation that has not changed (discovery.ts `onUnchanged`, #5674): a row with no conversation is repaired and a
   * held one revalidated; OpenClaw's footer, Copilot's lock and a Hermes's own record are read on every pass by their own
   * rules; a hold a failed read set waits for a pass that reads completely; and a conversation that may continue in
   * another file is looked for once its transcript moved, or while the last look found a marker waiting or could not
   * read the tail. That tail was read on every pass before, for every bound Claude Code (#5674).
   */
  const due = async (row: RegisteredSession): Promise<boolean> => {
    if (!row.sessionId || row.identityHold || readHolds.has(row.agentId)) return true
    if (row.engine === 'openclaw' || row.engine === 'copilot' || (row.engine === 'hermes' && !!hermesTerminal)) return true
    if (!sessionStoreOf(row.engine)?.continuation || !row.transcriptPath) return false
    const looked = continuations.get(row.agentId)
    if (!looked || looked.path !== row.transcriptPath || looked.waiting) return true
    const now = await stat(row.transcriptPath).catch(() => null)
    return !now || now.size !== looked.size || now.mtimeMs !== looked.mtimeMs
  }

  const handleRegistered = async (entry: RegisteredSession, meta: RegisteredMeta): Promise<void> => {
    const authority = paneReadIdentity(entry)
    const current = () => paneReadIdentity(registry.byAgent(entry.agentId)) === authority
    if (!current() || entry.identityHold) return
    const forkSource = pendingForkInherit.get(entry.agentId)
    if (forkSource && entry.sessionId) {
      pendingForkInherit.delete(entry.agentId)
      mirror.inheritSummary(forkSource, entry.sessionId)
    }
    if (meta.rebound) {
      registry.inheritName(meta.rebound, entry.sessionId)
      mirror.inheritSummary(meta.rebound, entry.sessionId)
      await forgetSession(meta.rebound, { force: true, keepAgent: true, keepInput: true, agentId: entry.agentId })
      if (!current()) return
      clients.send({ type: 'session_reset', payload: { staleSessionId: meta.rebound } })
      console.log(`[agent] ${sid(entry.agentId)} rebound ${sid(meta.rebound)} → ${sid(entry.sessionId)}`)
    } else if (meta.evicted) {

      await forgetSession(meta.evicted, { force: true })
      if (!current()) return
    }
    // The agent this bind emptied out — `claude --resume` in a second pane, with
    // the first one's engine already gone. The registry dropped it; without this
    // the app kept showing it until someone hit Reload machines by hand, and
    // opening it landed on TERMINAL FROZEN because it has nothing left to open.
    //
    // Not part of the chain above: a rebound bind can orphan an agent too, so
    // this has to be asked independently of which branch ran.
    if (meta.orphaned) {
      await forgetSession(meta.orphaned.agentId, {
        force: true,
        agentId: meta.orphaned.agentId,
      })
      if (!current()) return
    }

    // Registration is complete before any optional history reader runs. In particular a stalled
    // module cannot withhold a resumed agent's record, name or announcement. Capture this fact before
    // finishResume changes the stopped record used to decide whether history may be replayed below.
    const resumedConversation = !!entry.resumeOnly && stoppedAgents.get(entry.agentId)?.sessionId === entry.sessionId
    try {
      stoppedAgents.save(entry)
    } catch (error) {
      console.error(`[agent] ${sid(entry.agentId)} could not save the record it resumes from: ${errorKind(error)}`)
    }
    if (entry.resumeOnly) stoppedAgents.finishResume(entry.agentId)
    // A conversation new to this harness has one owner from now on: a stopped harness it came from (a
    // `/resume`, `claude --resume` in a terminal, a compaction) lets it go, as a running one already has.
    if (meta.isNew) {
      try { owners?.settle([conversationKey(entry)]) }
      catch (error) { console.warn(`[agent] ${sid(entry.agentId)} could not settle who owns ${sid(entry.sessionId)}: ${errorKind(error)}`) }
    }
    syncRecapPool()
    if (meta.isNew) {
      registry.inheritName(entry.agentId, entry.sessionId)
      announceSession(entry)
      clients.send({
        type: 'session_synced',
        payload: {
          sessionId: entry.sessionId,
          agentId: entry.agentId,
          title: projectDisplayName(entry),
          createdAt: new Date(entry.boundAt ?? Date.now()).toISOString(),
        },
      })
    }

    // agy is excluded for the same reason as cursor, arriving by a different road: it has no
    // session-start event at all. The closest thing is `PreInvocation`, which fires before EVERY model
    // round-trip — four to seven times in one measured turn — and each one re-folded the transcript and
    // re-emitted `turn_started` for a turn already open (measured: two turn_started, one turn_ended).
    // Its first bind is covered by `meta.isNew`, and registry derives the transcript path from the
    // conversation id, so nothing here depends on a later announcement carrying it.
    // Copilot joins cursor and agy for a third reason: it announces the SAME turn twice. Its
    // `userPromptSubmitted` and `sessionStart` hooks both register (measured 2.5s apart, and in that
    // order — sessionStart fires AFTER the first prompt), so treating the second as a reset re-folded
    // the transcript and emitted a second `turn_started` for one exchange.
    const reset = meta.isNew || !!meta.recovered
      || (entry.engine !== 'cursor' && entry.engine !== 'agy' && entry.engine !== 'copilot'
        && meta.hookEvent === 'SessionStart')
    // Deliberately NOT gated on `meta.isNew`. `isNew` is false in exactly the case this is meant to catch:
    // a session announced once BEFORE its transcript exists and registered again when the file appears —
    // the second announcement is the only one that can carry the path, and it reports `isNew=false`
    // (measured: `[hooks] 019fff7f SessionStart · engine=codex · isNew=false`, whose whole first turn was
    // then folded away as history and never reached web or device).
    //
    // `statBirthMs >= registeredAt` is what actually separates the two cases. Measured on one machine,
    // same claude session, transcript birth relative to each timestamp:
    //
    //             first turn      resumed (`claude --continue`)
    //   registeredAt   +18.1s          -81.5s      ← separates cleanly
    //   boundAt         -0.5s          -81.6s      ← negative for BOTH; useless as a test
    //
    // so the birth-vs-`registeredAt` comparison stays, and comparing against `boundAt` instead — the
    // obvious-looking alternative, since `boundAt` is when this session was bound — does not work: the
    // transcript is created a moment BEFORE the hook binds it.
    //
    // And only while the file is new (`transcriptIsFirstTurn`): a long session's transcript was born after
    // its agent too, and after a daemon restart its next SessionStart replayed the whole history live.
    //
    // On a rebind, only on the engine's own new-conversation hook, for a transcript born after the binding
    // it replaced: a fork or a resume is born late too (the rule and its reasons: `firstTurnReplay.ts`).
    //
    // And never for the conversation a resume put back: its transcript existed before the row did,
    // whatever its birth says against the row's ORIGINAL `registeredAt`, which a resume keeps. Replaying
    // it sent the whole first turn out again as live, and a turn the stopped process had left open was
    // announced as running with nothing left to end it (found end to end: stop in the middle of a first
    // turn, resume, and the agent read as working for good). A new session started in the agent after
    // the resume is not this conversation, and is judged like any other.
    const bornAfterAgent = !meta.recovered && !resumedConversation && transcriptIsFirstTurn(
      entry,
      entry.transcriptPath ? await statBirthMs(entry.transcriptPath) : 0,
      { rebound: !!meta.rebound, newConversationSince: meta.newConversationSince, now: Date.now() },
    )
    if (!current() || entry.identityHold) return
    const attached = await attachSession(entry, reset, entry.engine === 'cursor', bornAfterAgent)
    // The registry mutates rows in place. This completion cannot unbind or re-announce a later
    // conversation, nor an agent that Stop has already retired.
    if (!current() || entry.identityHold) return
    if (!attached) {
      // A terminal reads as gone while a stop or a restart ends its engine. A registration that comes in
      // then, such as the old engine's own SessionStart arriving late on a loaded machine, is still the
      // agent's conversation, and the operation owns what happens to it. Unbound, a stop that had just
      // signalled the engine found the conversation changed and gave up, leaving an active agent with no
      // engine; and a second restart queued behind a first found no conversation to resume and started a
      // fresh one (e2e/races.e2e.ts). The binding stands while one of them runs: a stop retires it, and a
      // restart's new engine registers it again.
      // The October 6 TUI picker exit/resume incident: a verified engine exited while its startup
      // attach was pending. Unbinding here erased the conversation before discovery retired it, so
      // Open started a fresh one under the saved title. Keep that verified id for the existing lifecycle.
      if (!changing(entry.agentId) && !entry.processIdentity) {
        const publication = await registry.confirmSessionUnbound(entry.agentId, entry.sessionId, {
          current: () => current() && !changing(entry.agentId),
        })
        if (publication.state !== 'confirmed' || !publication.entry || changing(entry.agentId)
          || !matchesLaunchReceipt(registry.byAgent(entry.agentId), publication.entry)) return
        announceSession(publication.entry)
        return
      }
      announceSession(entry)
      return
    }
  }

  const lastRepairAttempt = new Map<string, number>()
  const repairAttempts = new Map<string, number>()
  // Binding is committed before optional interpretation starts. A missing reader must not hold the
  // discovery pass (and therefore readiness) or prevent another process from being bound.
  /** Settles once the binding's attach completed or came to nothing; never rejects. */
  const followRegistered = (entry: RegisteredSession, meta: RegisteredMeta): Promise<void> =>
    handleRegistered(entry, meta).catch(error => console.error(
      `[agent] ${sid(entry.agentId)} transcript attachment is unavailable: ${errorKind(error)}`))
  /**
   * The agent's first task, taken off its row. This pass runs inside the reconcile pass's registry transaction
   * (core/main.ts), which holds saves back: taken after it commits, the removal is saved before the task is typed, so a
   * daemon that stops in between never types it twice. A pass that reads the pane again before then takes nothing. Null
   * when there is none, when it is not [wanted] any more by then, or when the removal could not be saved, which is said.
   */
  const takeFirstTask = (agentId: string, wanted = (): boolean => true): Promise<string | null> =>
    registry.afterTransaction(() => wanted() ? registry.takeFirstTask(agentId) : null).catch((error) => {
      console.error(`[agent] ${sid(agentId)} first task kept · ${errorKind(error)}`)
      return null
    })
  /**
   * The agents whose typed first task the input adopted here, agentId → when: one an earlier daemon typed, or one the
   * input forgot. Cleared at 256 entries rather than aged: an adopted task then counts as one typed here, which its turn
   * confirms, or the bound fails.
   */
  const firstTasksAdopted = new Map<string, number>()
  /** The agents whose store read about a typed first task is out: one at a time each, as a read outlasts its pass's wait. */
  const storeReads = new Set<string>()
  /**
   * Whether OpenClaw's store holds a user row written after [at], under the agent's key or one it moved off last, and at
   * [adoptedAt] or before when given: a later one is the adopted task's turn's to confirm (core/turns/funnel.ts), as a
   * task typed here is, or the person's next message's. A store that cannot say, has not answered within STORE_READ_MS,
   * or is still read from an earlier pass, does not.
   */
  const storeShowsTaken = async (agent: RegisteredSession, pid: number, at: number, adoptedAt: number | undefined): Promise<boolean> => {
    if (storeReads.has(agent.agentId)) return false
    storeReads.add(agent.agentId)
    const keys = [agent.sessionId, ...(agent.earlierSessionIds ?? []).slice(0, EARLIER_KEYS_ASKED)]
    const pane = { pid, stateDir: agent.openclawStateDir }
    // A row under any key says yes.
    const read = Promise.all(keys.map((key) => openclawUserRowSince(key, pane, at, undefined, adoptedAt).catch(() => null)))
      .then((said) => said.includes(true))
      .finally(() => storeReads.delete(agent.agentId))
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<false>((resolve) => { timer = setTimeout(resolve, STORE_READ_MS, false) })
    try { return await Promise.race([read, late]) }
    finally { clearTimeout(timer) }
  }
  /**
   * The typed first tasks whose removal failed, agentId → the mark's `at`: said once a mark, as every pass tries again.
   * Cleared at 256 entries rather than aged: a failure is then said once more.
   */
  const removalsFailed = new Map<string, number>()
  /**
   * A typed first task OpenClaw's store shows taken leaves its row, the mark typed at [at] only, once the pass's
   * transaction commits (the registry waits for it, as for `takeFirstTask`); then the controller's wait for it ends and the
   * row, as the registry holds it now, is pushed, no longer starting. A removal not made (not saved, or the mark gone
   * already) confirms nothing: the next pass reads the store again.
   */
  const confirmTypedFirstTask = (agentId: string, at: number): void => {
    void registry.firstTaskTaken(agentId, at).then((taken) => {
      if (!taken) return
      input.firstTaskConfirmed(agentId)
      const row = registry.byAgent(agentId)
      if (row) announceSession(row)
      console.log(`[agent] ${sid(agentId)} first task confirmed`)
    }, (error: unknown) => {
      // The registry's try again (RegistryOwnershipChanged among them, as a restarted daemon takes the registry over): the
      // next pass settles it, so it is no failure.
      if (error instanceof IdentityReadUnavailable || removalsFailed.get(agentId) === at) return
      if (removalsFailed.size >= 256) removalsFailed.clear()
      removalsFailed.set(agentId, at)
      console.error(`[agent] ${sid(agentId)} first task typed kept · ${errorKind(error)}`)
    })
  }
  /**
   * Types the agent's first task as the person's own message, under the agent: its turn is confirmed there
   * (core/turns/funnel.ts), and under the session key it was failed as not accepted. A submit that throws has the task
   * off the row already: it is said, not put back. Once the daemon's stop began its row keeps it, for the next daemon to
   * type: off it, it is given back only after that save, which the registry may have closed by (#6058).
   */
  const handOverFirstTask = (agentId: string): void => {
    // Expected before its row lets it go: the frame reads starting from the one or the other all the way to its turn.
    if (!input.expectFirstTask(agentId)) return
    void takeFirstTask(agentId, () => !input.isStopping()).then((task) => {
      if (!task) return
      console.log(`[agent] ${sid(agentId)} first task handed over`)
      try { submitFirstTask(agentId, task) }
      catch (error) { console.error(`[agent] ${sid(agentId)} first task not typed · ${errorKind(error)}`) }
    })
  }
  /**
   * A first task OpenClaw did not take within its bound fails the launch with it, so every verb says so and the person
   * can start it again; taken off the row and out of the controller, it is typed nowhere after this. Discovery leaves
   * the failed launch alone while the same TUI runs (discovery.ts). The launch fails first: the registry lets the task
   * of a row with no session go only then.
   */
  const failFirstTask = (agent: RegisteredSession): void => {
    firstTaskClock.delete(agent.agentId)
    registry.setLaunch(agent.agentId, { state: 'failed', ...OPENCLAW_FIRST_TASK })
    void takeFirstTask(agent.agentId)
    input.forget(agent.agentId)
    announceSession(agent)
    console.log(`[agent] ${sid(agent.agentId)} first task not taken · ${OPENCLAW_FIRST_TASK.error}`)
  }
  /**
   * Once the stream an attach brought up is there, the pane is read once more and the first task handed over: the pass
   * that binds the session or clears a hold types it, not the next one (reproduction: three passes, 5 s apart, before a
   * task was typed). The same rule as the pass's own: a ready pane on the row's key with an empty box, and a stream that
   * took the reading.
   */
  const handOverAttached = async (agentId: string): Promise<void> => {
    const row = registry.byAgent(agentId)
    if (!row?.firstTask) return
    const revision = activityRevision(row.sessionId)
    const capture = await capturePane(agentId).catch(() => null)
    if (!capture) return
    const screen = readOpenclawScreen(capture)
    if (screen.state === 'ready' && screen.box === '' && screen.key === row.sessionId
      && openclawPaneRead(row.sessionId, { ready: true, gatewayLost: screen.gatewayLost, running: screen.running }, capture, revision)) handOverFirstTask(agentId)
  }
  const ownTranscript = (engine: 'cursor' | 'grok' | 'agy' | 'copilot', sessionId: string, cwd: string): Promise<string | null> =>
    transcriptOf(engine, engine === 'cursor' ? cursorDataDir() : homes[engine], sessionId, cwd)
  /** Binds the agent [observed] runs as to its session. `soon` when the next pass should come within the activity
   *  period: a repair still sweeping, or an OpenClaw pane that waits, starts, shows a run, or whose Gateway just went or
   *  came back. */
  const bindObservedAgent = async (observed: DiscoveredTerminalAgent): Promise<PassAnswer> => {
    const found = registry.byProcess(observed.engine, observed.processIdentity)
    if (!found || changing(found.agentId) || isRecentlyDeleted(found.agentId)) return
    let agent: RegisteredSession = found
    // The other engines' reader hold is otherStreams' to clear while it holds the session's stream, with its resume from
    // the byte the core held. Revalidated then, it was cleared and the session attached again while the worker was down;
    // on the worker's return a second stream opened from the transcript's end, and the turn typed meanwhile came as
    // history (#4362, CLI end to end shard 5, e2e/otherEngines.e2e.ts). A reader that gave up on a session (five
    // retries, then nothing queued, or a stream lost with its worker still connected) takes it up on no later
    // connection, or on none that may come: this pass is the row's one rescue, as before #4362, or it stays held until
    // the daemon restarts.
    if (agent.identityHold && agent.sessionId && agent.transcriptPath
      && !(OTHER_ENGINE_HOLDS.has(agent.identityHold) && followsLive(agent.sessionId))) {
      const selected = paneReadIdentity(agent)
      const lifecycle = () => !changing(agent.agentId) && !isRecentlyDeleted(agent.agentId)
      const current = () => lifecycle() && paneReadIdentity(registry.byAgent(agent.agentId)) === selected
      try {
        const previous = agent.sessionId
        const retried = await registry.revalidateBinding(agent.agentId, { current })
        if (!retried || !lifecycle() || !matchesLaunchReceipt(registry.byAgent(agent.agentId), retried)) return
        agent = retried
        if (!agent.sessionId) await forgetSession(previous, { force: true, keepAgent: true, agentId: agent.agentId })
        else followRegistered(agent, { isNew: false, evicted: null, rebound: null, recovered: true })
        if (!lifecycle() || !matchesLaunchReceipt(registry.byAgent(agent.agentId), retried)) return
        announceSession(agent)
      } catch (error) {
        if (!current()) return
        const reason = error instanceof Error ? error.message : String(error)
        if (registry.setIdentityHold(agent.agentId, reason)) announceSession(agent)
        return
      }
    }
    const authority = paneReadIdentity(agent)
    const current = () => !changing(agent.agentId) && !isRecentlyDeleted(agent.agentId)
      && paneReadIdentity(registry.byProcess(observed.engine, observed.processIdentity)) === authority
    // Whether this pass completed a native read that read something, and whether anything in it said to hold the agent: a
    // read that failed, a refused register, Hermes's follower. A register refused in the words of the hold already there
    // changes nothing on the row (its transcript check reads with the lookups' own scan), and still says to hold.
    let ran = false, held = false
    /** Whether this set a hold on the row: one already there in the same words is left as it is. */
    const hold = (error: unknown): boolean => {
      held = true
      if (!current()) return false
      const reason = error instanceof Error ? error.message : String(error)
      const set = registry.setIdentityHold(agent.agentId, reason)
      // Said when the row changes, not on every pass: a hold only the person can clear lasts hours.
      if (set) {
        announceSession(agent)
        console.log(`[discovery] ${sid(agent.agentId)} binding held · ${errorKind(error)}`)
      }
      return set
    }
    const commit = async (input: Parameters<typeof registry.register>[0]) => {
      try { return await registry.register(input, { current }) }
      catch (error) { hold(error); return null }
    }
    // Only native reads are contained here. A rejected lookup cannot end the serial
    // discovery/readiness pass or bind an unwritten session as if evidence were absent.
    const read = async <T>(work: () => Promise<T>, empty?: (value: T) => boolean): Promise<{ value: T } | null> => {
      try {
        const value = await work()
        if (!empty?.(value)) ran = true
        return { value }
      } catch (error) {
        if (hold(error)) rememberReadHold(agent.agentId)
        return null
      }
    }
    const mayClaim = (id: string): boolean => {
      if (isRecentlyDeleted(id)) return false
      const owner = registry.bySession(id)
      if (!owner || owner.agentId === agent.agentId) return true
      const observedStarted = startMarkerMs(observed.processIdentity.startMarker) ?? NaN
      const ownerStarted = startMarkerMs(owner.processIdentity?.startMarker ?? '') ?? NaN
      return !Number.isFinite(ownerStarted) || (Number.isFinite(observedStarted) && observedStarted > ownerStarted)
    }
    const soon = await bindPass(observed, agent, { current, hold, commit, read, mayClaim })
    // A pass whose native reads all completed, and that nothing in it held, lets go of the hold an earlier pass's failed
    // read set, and of no other: the row must still carry that very hold, and be the row this pass began with
    // (`current`), so every read here began after the hold was set (core rule 6). A pass that read nothing, or that
    // threw, proves nothing.
    const row = readHeld(agent.agentId)
    if (!row) { readHolds.delete(agent.agentId); return soon }
    if (!ran || held || !current()) return soon
    readHolds.delete(agent.agentId)
    registry.setIdentityHold(agent.agentId, undefined)
    announceSession(row)
    console.log(`[discovery] ${sid(agent.agentId)} binding released · its native evidence was read completely`)
    // An agent bound or woken while held never had its stream attached: discovery skips a held agent as it wakes, and a
    // held row attaches nothing. So it is attached now, with the hold gone and without waiting; one already attached is
    // left as it is.
    if (row.sessionId) void attachSession(row).catch((error) => console.error(
      `[agent] ${sid(row.agentId)} transcript attachment is unavailable: ${errorKind(error)}`))
    return soon
  }
  /** One pass over a process an agent runs: what it reads, and the session it binds from that. */
  const bindPass = async (observed: DiscoveredTerminalAgent, agent: RegisteredSession, { current, hold, commit, read, mayClaim }: BindPass): Promise<PassAnswer> => {
    // Copilot can change session WITHOUT changing process: `/resume` inside the CLI opens another one,
    // and the pane then shows a conversation the daemon is not streaming. Every other engine here
    // starts a new process for that, which is why this path used to stop at `agent.sessionId`.
    //
    // The switch leaves exactly one trace — the `inuse.<pid>.lock` Copilot takes on the new session
    // directory. It writes nothing to the transcript and fires no hook until the next prompt.
    if (agent.resumeOnly && agent.launch && agent.launch.state !== 'ready') return
    if (observed.engine === 'openclaw') {
      // The TUI renames its process to a bare `openclaw`, so its session is read off its footer (contract.ts), on every
      // pass: `/new` moves a running pane to a new key, and the new key becomes the agent's session. A key that existed
      // before the process (`main`, a resume) is the pane's all the same, so nothing is compared with the process's
      // start. A key another agent holds stays that agent's: two panes on `main` share one conversation, and the first
      // keeps it. A bound pane is read when its stream says it may show something new: an idle one is not read every pass.
      // One a message was typed into is read on every pass until the message is confirmed: the run it starts shows on the
      // pane before the store, which may never show it (live.ts NO_SESSION_MS counts from the first pass that reads it).
      // So is one whose first task, or a message waiting untyped for the pane to be able to send, waits: a history that
      // did not load reads idle, and its `/session` and the message wait. So is one held for the person's text in its box:
      // a message given up leaves the pane as quiet as it was, and only a read lets the hold go.
      const taskWaits = firstTaskWaits(agent)
      // A waiting first task keeps it starting (agentStarting): its end is announced by the turn that takes it.
      if (!taskWaits) announceStartingEnd(agent)
      const waiting = taskWaits || input.awaitingConfirmation(agent.agentId) || input.waitsForPane(agent.agentId)
      // A pane that waits is read again within the activity period, not at the backstop: nothing else brings a pass for
      // what it waits on (#5674). Nor for the footer that binds a new one, which its starting minute is given to draw.
      const starting = Date.now() < (openclawStartingUntil(agent) ?? 0)
      const waits = waiting || agent.identityHold === OPENCLAW_STATES.boxHeld
      let soon: PassAnswer = follows('wait', agent.agentId, waits) || starting ? 'soon' : undefined
      if (agent.sessionId && !waits && !openclawPaneDue(agent.sessionId)) return
      // A first task typed and not confirmed. One the input awaits as typed here is its turn's to confirm: the store, read
      // before the live reader opens that turn, would end the input's wait with OpenClaw at work, and a message waiting
      // behind the task would be typed into the run. Any other, typed before a restart or forgotten by the input (its state
      // folder changed, say), OpenClaw's store settles, though the daemon was down when its user row landed, so a mark an
      // older daemon left is settled the same, at any age; one adopted, only by a user row from before its adoption. Until
      // then, the input awaits it as one typed here (an Enter or a clear, never a paste), asked on every pass until it
      // takes it: a write under way or an open turn refuses it. The bound below runs from this daemon's first pass, and never
      // fails one the store shows taken. The pane is read all the same: a removal that keeps failing stops no hold.
      let taken = false
      if (agent.firstTaskTyped) {
        const { text, at } = agent.firstTaskTyped
        const awaited = input.firstTaskWaiting(agent.agentId)
        const adoptedAt = awaited ? firstTasksAdopted.get(agent.agentId) : undefined
        if (!awaited || adoptedAt !== undefined) {
          taken = await storeShowsTaken(agent, observed.processIdentity.pid, at, adoptedAt)
          if (!current()) return soon
          if (taken) confirmTypedFirstTask(agent.agentId, at)
          else if (!awaited && input.adoptTypedFirstTask(agent.agentId, text)) {
            if (firstTasksAdopted.size >= 256) firstTasksAdopted.clear()
            firstTasksAdopted.set(agent.agentId, Date.now())
            console.log(`[agent] ${sid(agent.agentId)} first task typed earlier · awaiting confirmation`)
          }
        }
      }
      const revision = agent.sessionId ? activityRevision(agent.sessionId) : undefined
      const captured = await read(() => capturePane(agent.agentId), (screen) => !screen)
      if (!captured?.value || !current()) return soon
      const screen = readOpenclawScreen(captured.value)
      // A first task past its bound is failed before anything else is read off the pane: nothing is typed after it.
      if (taskWaits && !taken && firstTaskOverdue(agent, observed.processIdentity, screen)) {
        failFirstTask(agent)
        return soon
      }
      if (screen.state !== 'no-history') sessionTries.delete(agent.agentId)
      // Told on every pass, the ones that say a state too: a pass that reads the Gateway gone is what lets the stream
      // close a turn its restart left `running`. A history that did not load is under a status line that says idle.
      const ready = screen.state === 'ready' || screen.state === 'no-history'
      // A run is judged over several reads (its moving timer, core/turns/activity.ts; a key its store never gets and a drop
      // that shows for seconds, live.ts), so it is read every 5 s until it ends, but for one whose Gateway stays gone, and
      // for an hour at most.
      const runs = follows('run', agent.agentId, screen.state === 'busy' && !screen.gatewayLost)
      if (gatewayTurned(agent.agentId, ready, screen.gatewayLost) || runs) soon = 'soon'
      const streamed = !!agent.sessionId && openclawPaneRead(agent.sessionId, { ready, gatewayLost: screen.gatewayLost, running: screen.running }, captured.value, revision)
      // Text in the box that Harness did not type and does not own blocks a message of Harness's: an Enter would send it
      // with the person's, and Harness never clears the person's (decision 1). Only they can, so the agent says so. Told the
      // pane's state: on one that can send, Harness's message scrolled in its box is what its Enter would send.
      const held = openclawScreenHold(screen, agent, gatewayGoneMs(agent.agentId, screen))
        ?? (ready && waiting && !!screen.box && !input.ownsBox(agent.agentId, screen.box, screen.boxHidden, screen.state) ? OPENCLAW_STATES.boxHeld : undefined)
      const ours = !agent.identityHold || OPENCLAW_HOLDS.has(agent.identityHold) || isOpenclawLocalStopped(agent.identityHold)
      if (held) {
        // A hold another reason set (the store unreadable, an identity read that failed) is that reason's to clear.
        if (ours && registry.setIdentityHold(agent.agentId, held)) {
          // A stop's reason is OpenClaw's output, which may carry anything: the log names the hold only.
          console.log(`[discovery] ${sid(agent.agentId)} openclaw · ${isOpenclawLocalStopped(held) ? "OpenClaw's local run stopped" : held}`)
          announceSession(agent)
        }
        return soon
      }
      if (agent.identityHold && ours) {
        // A remote TUI's title scrolls off a long conversation: only a title naming this machine's Gateway clears it.
        // The Gateway's and a sign-in's only a line it answered does: a bare `disconnected` between two tries is the same
        // outage.
        // The person's text in the box only an empty box does, or nothing of Harness's left to wait behind it: a run or an
        // overlay can still hide that text.
        // The others only a footer does: an overlay or autocomplete that hides it shows no state at all.
        const clears = agent.identityHold === OPENCLAW_STATES.remote ? !!screen.url
          : GATEWAY_HOLD_SAID.has(agent.identityHold) ? openclawGatewayAnswered(screen)
            : agent.identityHold === OPENCLAW_STATES.boxHeld ? screen.box === '' || !waiting : !!screen.footer
        if (!clears) return soon
        if (registry.setIdentityHold(agent.agentId, undefined)) {
          console.log(`[discovery] ${sid(agent.agentId)} openclaw · working again`)
          announceSession(agent)
          // A hold that came up while the agent woke kept its stream from attaching; an attached one is left as it is.
          // Its completion hands the first task over in this pass: the release changed the row, so the pass itself ends at
          // its first read of a TUI's folder, below.
          if (agent.sessionId) void attachSession(agent).then(() => handOverAttached(agent.agentId)).catch((error) => console.error(
            `[agent] ${sid(agent.agentId)} transcript attachment is unavailable: ${errorKind(error)}`))
        }
      }
      // A TUI the person relaunched with another OPENCLAW_STATE_DIR (as the store hold asks) shows the same key, so the
      // pass below never binds it again: its new folder replaces the row's, and the session is let go so the next pass
      // binds it again and attaches its stream there. Before the handover: a task is typed only into a session read.
      // A row that kept no folder, on this daemon's first read of its TUI, has its stream on the store these same open
      // files name (lib/openclawStore.ts): the folder is only recorded, the session kept.
      // A local row's folder is its `--local` folder from the start, never one read off its TUI.
      const readBefore = openclawFolderReads.get(agent.agentId)
      if (!agent.openclawLocal && agent.sessionId && screen.key === agent.sessionId && readBefore !== tuiProcess(observed.processIdentity)) {
        const streamMayDiffer = !!agent.openclawStateDir || readBefore !== undefined
        const stateDir = await readOpenclawStateDir(agent.agentId, observed.processIdentity)
        if (!current()) return soon
        if (stateDir && registry.setOpenclawStateDir(agent.agentId, stateDir) && streamMayDiffer) {
          console.log(`[discovery] ${sid(agent.agentId)} openclaw · state folder changed`)
          await forgetSession(agent.sessionId, { force: true, keepAgent: true, agentId: agent.agentId })
          return 'soon'
        }
      }
      // The first task is typed once the Gateway answers and the history loaded, into the session the pane shows, and
      // only with a stream attached: typed before it, its user row is history, nothing confirms it, and the person sends
      // it again. A pane that moved to another key binds it below first, and hands the task over once its stream is up.
      // Only into an empty box: the person's text or a message OpenClaw refused would go with it on one Enter.
      if (streamed && agent.firstTask && screen.state === 'ready' && screen.box === '' && screen.key === agent.sessionId) handOverFirstTask(agent.agentId)
      // A history that did not load (a Gateway too slow to answer the TUI's first read) refuses every message until a
      // load works: `/session` loads it again, typed only into an empty box, never over the person's text or a message
      // OpenClaw refused, and only for a first task or a message of Harness's waiting there: a TUI the person runs alone
      // is theirs to reload. The key is the footer's, the session the pane is on; the row's would undo a `/new`.
      if (screen.state === 'no-history' && screen.box === '' && screen.key && waiting) {
        const now = Date.now()
        const tried = sessionTries.get(agent.agentId) ?? { tries: 0, lastAt: -Infinity, failures: 0 }
        // The next is typed once the last load failed, or had its time: one typed while a load is in flight drops it.
        const ended = screen.historyFailures > tried.failures || now - tried.lastAt >= SESSION_LOAD_MS
        if (tried.tries < SESSION_TRIES && now - tried.lastAt >= SESSION_RETRY_MS && ended) {
          // Counted before it is typed and not waited for: a pass while it is typed types no second one, and this pass is
          // the serial discovery pass, every other agent's behind it.
          const tries = tried.tries + 1
          const counted = { tries, lastAt: now, failures: screen.historyFailures }
          if (sessionTries.size >= 256) sessionTries.clear()
          sessionTries.set(agent.agentId, counted)
          console.log(`[discovery] ${sid(agent.agentId)} openclaw · history not loaded · /session ${tries}/${SESSION_TRIES}`)
          void input.typeCommand(agent.agentId, `/session ${screen.key}`).catch(() => 'unsure').then((outcome) => {
            if (outcome === 'typed') return
            console.warn(`[discovery] ${sid(agent.agentId)} openclaw · /session ${tries}/${SESSION_TRIES} not typed`)
            // Refused with nothing written, as while a waiting message reads the pane: no try, so the next pass asks again (#5716).
            if (outcome === 'refused' && sessionTries.get(agent.agentId) === counted) sessionTries.set(agent.agentId, tried)
          })
        }
      }
      const key = screen.key
      if (!key || key === agent.sessionId || isRecentlyDeleted(key)) return soon
      const owner = registry.bySession(key)
      if (owner && owner.agentId !== agent.agentId) return soon
      const moved = !!agent.sessionId
      const bound = await commit({
        engine: 'openclaw',
        sessionId: key,
        cwd: observed.cwd,
        source: moved ? 'openclaw-new' : 'openclaw-footer',
        runtimes: observed.runtimes,
        primaryRuntimeKey: observed.primaryRuntimeKey,
        processIdentity: observed.processIdentity,
        hookEvent: moved ? 'OpenclawNew' : 'OpenclawFooter',
      })
      if (!bound?.isNew) return soon
      void followRegistered(bound.entry, bound).then(() => handOverAttached(bound.entry.agentId)).catch((error) => console.error(
        `[agent] ${sid(bound.entry.agentId)} first task not handed over · ${errorKind(error)}`))
      console.log(`[discovery] ${moved ? `${sid(agent.agentId)} openclaw session moved ${sid(agent.sessionId)} → ` : 'bound openclaw session '}${sid(key)} via ${observed.primaryRuntimeKey}`)
      // Where its store is once this TUI is gone (a `--profile` TUI's is not the default): read while it runs.
      if (bound.entry.openclawLocal) return soon
      const stateDir = await readOpenclawStateDir(bound.entry.agentId, observed.processIdentity)
      if (stateDir) registry.setOpenclawStateDir(bound.entry.agentId, stateDir)
      return soon
    }
    // Hermes v0.21.6+ writes down which session its terminal is on, in its own home (hermesTerminal.ts): it is bound and
    // followed from that, with no hook, in a sandbox or out of one. A Hermes that keeps no record goes on to the repair.
    let followed: { sessionId: string; hermesHome?: string } | undefined
    if (observed.engine === 'hermes' && hermesTerminal) {
      // Nothing a sandbox names is readable when its home or folder has no path here: held, never bound by a guess.
      if (observed.sandbox === 'unseen') {
        if (registry.setIdentityHold(agent.agentId, HERMES_SANDBOX_HOLD)) {
          console.log(`[discovery] ${sid(agent.agentId)} binding held · ${HERMES_SANDBOX_HOLD}`)
          announceSession(agent)
        }
        return
      }
      if (agent.identityHold === HERMES_SANDBOX_HOLD) {
        registry.setIdentityHold(agent.agentId, undefined)
        announceSession(agent)
        return
      }
      const answer = await hermesTerminal.follow(agent, { ...observed, sandboxed: !!observed.sandbox }, { current, mayClaim, hold })
      if (answer === 'wait' || !current()) return
      if (answer !== 'none' && agent.sessionId) {
        // `/new`, `/resume`, a branch and a compression split all rewrite the record: the rotation the Copilot switch
        // takes, so the reader, the recaps and the apps see a session change as they saw one from a hook.
        const was = agent.sessionId
        const rotated = await commit({
          engine: 'hermes',
          sessionId: answer.sessionId,
          cwd: observed.cwd,
          source: 'hermes-terminal',
          runtimes: observed.runtimes,
          primaryRuntimeKey: observed.primaryRuntimeKey,
          processIdentity: observed.processIdentity,
          hookEvent: 'HermesTerminal',
        })
        // A new session is a switch, said once the registry took it (a resumed row's included): one it refuses is tried
        // again in the repair's rhythm, and is no switch; a resumed one confirmed is none either.
        if (!rotated) return
        if (rotated.isNew) console.log(`[discovery] ${sid(agent.agentId)} switched hermes session ${sid(was)} → ${sid(answer.sessionId)}`)
        // A confirmed one is followed all the same, as a hook's re-register is: the confirmation binds the row (`boundAt`),
        // and the attach the resume started for the unbound row gives up on a binding that moved on (attach.ts).
        followRegistered(rotated.entry, rotated)
        return
      }
      if (answer !== 'none') followed = answer
    }
    if (agent.sessionId) {
      if (observed.engine === 'copilot') {
        const process = await read(() => processSessionOf('copilot', homes.copilot, observed.processIdentity.pid))
        if (!process) return
        const next = process.value
        if (!next || next === agent.sessionId || isRecentlyDeleted(next)) return
        const located = await read(async () => {
          const path = await transcriptOf('copilot', homes.copilot, next)
          if (await processSessionOf('copilot', homes.copilot, observed.processIdentity.pid) !== next) {
            throw new IdentityReadUnavailable('the process conversation changed during transcript lookup')
          }
          return path
        })
        if (!located) return
        const transcript = located.value
        if (!current() || !mayClaim(next)) return
        console.log(`[discovery] ${sid(agent.agentId)} switched copilot session ${sid(agent.sessionId)} → ${sid(next)} (/resume)`)
        const rotated = await commit({
          engine: 'copilot',
          sessionId: next,
          transcriptPath: transcript ?? undefined,
          cwd: observed.cwd,
          source: 'copilot-resume',
          runtimes: observed.runtimes,
          primaryRuntimeKey: observed.primaryRuntimeKey,
          processIdentity: observed.processIdentity,
          hookEvent: 'CopilotResume',
        })
        if (rotated?.isNew) followRegistered(rotated.entry, rotated)
        return
      }
      // Claude can also change session WITHOUT any hook firing: a long conversation's transcript
      // rolls over to a new file on its own (compaction/a resume chain), and if the turn that follows
      // lands on a pooled/"spare" worker process rather than one spawned fresh in the pane, no
      // SessionStart/UserPromptSubmit ever reaches us for it — the agent is left bound to a transcript
      // that has gone quiet forever while the real conversation continues one file over. Looked for
      // once the transcript moved since the last look, or while that look found a marker waiting (`due`).
      // Its session store declares the marker (`continuation`), read in core with the kit.
      const store = sessionStoreOf(observed.engine)
      if (store?.continuation && agent.transcriptPath) {
        const path = agent.transcriptPath
        // Stated before the read: a transcript written while it is read is read again (core rule 6).
        const before = await stat(path).catch(() => null)
        let waiting = false
        const located = await read(() => continuationOf(observed.engine, path, () => { waiting = true }))
        if (!located) return
        const continuation = located.value
        // A marker the agent is not on yet is looked at again though its transcript no longer grows: its file holds no
        // turn yet, another agent holds its session and may let it go, or it is not bound yet below. So is a tail that
        // could not be read.
        lookedAt(agent.agentId, path, before, waiting || (!!continuation && continuation.sessionId !== agent.sessionId))
        if (!continuation || continuation.sessionId === agent.sessionId
          || registry.has(continuation.sessionId) || isRecentlyDeleted(continuation.sessionId)) return
        // The marker is the file's last record, so the file was written when it was. One already there when the process
        // started (a resume of a conversation that had continued elsewhere) is no rollover of this process: evidence must
        // be newer than the binding it contradicts (core rule 6). Taken for one, it moved the agent off the file its
        // process writes, until the process's next hook moved it back. A file or start that cannot be read proves nothing.
        const written = await stat(path).then(info => info.mtimeMs, () => null)
        const started = startMarkerMs(observed.processIdentity.startMarker)
        if (written === null || started === null) return
        // Nor is it while the file stays as it is.
        if (written < started) { lookedAt(agent.agentId, path, before, false); return }
        if (!current()) return
        console.log(`[discovery] ${sid(agent.agentId)} ${observed.engine} session continued ${sid(agent.sessionId)} → ${sid(continuation.sessionId)}`)
        const rotated = await commit({
          engine: observed.engine,
          sessionId: continuation.sessionId,
          transcriptPath: continuation.transcriptPath,
          cwd: observed.cwd,
          source: `${observed.engine}-continuation`,
          runtimes: observed.runtimes,
          primaryRuntimeKey: observed.primaryRuntimeKey,
          processIdentity: observed.processIdentity,
          hookEvent: `${store.label}Continuation`,
        })
        if (rotated?.isNew) followRegistered(rotated.entry, rotated)
        return
      }
      return
    }

    let sessionId = followed?.sessionId ?? observed.resumeSessionId
    let transcriptPath: string | undefined
    let hermesHome = followed?.hermesHome
    let source = followed ? 'hermes-terminal' : 'terminal-resume'
    // While the repair sweeps eagerly, the next pass comes within the activity period, not at the backstop.
    let soon: PassAnswer = undefined
    // A session a terminal record names is a row of its store: there is no transcript to look up.
    if (sessionId && !followed) {
      if (!mayClaim(sessionId)) return
      const located = await read(async () => observed.engine === 'cursor' || observed.engine === 'grok' || observed.engine === 'agy' || observed.engine === 'copilot'
        ? await ownTranscript(observed.engine, sessionId!, observed.cwd) ?? undefined
        : observed.engine === 'claude' || observed.engine === 'codex'
          ? await findResumedTranscript(observed.engine, sessionId!, { codexHome: agent.codexHome ?? undefined, claudeHome: agent.claudeHome }) ?? undefined
          : undefined)
      if (!located) return
      transcriptPath = located.value
      // The registry refuses a claude/codex session without its file, so a resume of a transcript this
      // machine does not have is not a session — the hook that follows the user's next prompt will say.
      if ((observed.engine === 'cursor' || observed.engine === 'grok' || observed.engine === 'claude' || observed.engine === 'codex')
        && !transcriptPath) return
    } else if (!sessionId) {
      const attempts = repairAttempts.get(agent.agentId) ?? 0
      const lastAttempt = lastRepairAttempt.get(agent.agentId) ?? 0
      if (attempts >= REPAIR_EAGER_ATTEMPTS && Date.now() - lastAttempt < REPAIR_RETRY_MS) return
      lastRepairAttempt.set(agent.agentId, Date.now())
      repairAttempts.set(agent.agentId, attempts + 1)
      if (attempts + 1 < REPAIR_EAGER_ATTEMPTS) soon = 'soon'
      const startedAtMs = startMarkerMs(observed.processIdentity.startMarker) ?? NaN
      if (!Number.isFinite(startedAtMs)) return soon
      // agy cannot be found by directory — its repair reads the presence lock the process holds open.
      //
      // A sandboxed Hermes wrote its folder as it names it; the row keeps the daemon's path of it.
      const located = await read(() => findLiveSession(observed.engine, typeof observed.sandbox === 'object' ? observed.sandbox.cwd : observed.cwd, startedAtMs, {
        bornOnly: true,
        ...(agent.forkedFrom?.sessionId ? { excludedSessionId: agent.forkedFrom.sessionId } : {}),
        pid: observed.processIdentity.pid,
        expectedProcess: observed.processIdentity,
        codexHome: agent.codexHome ?? undefined,
        hermesHome: agent.hermesHome ?? undefined,
      }))
      if (!located) return soon
      const found = located.value
      if (!found || registry.has(found.sessionId) || isRecentlyDeleted(found.sessionId)) return soon
      sessionId = found.sessionId
      transcriptPath = found.transcriptPath
      // Which Hermes home the repair found it in, so the row starts life reading the right store
      // rather than looking it up again on its first poll.
      hermesHome = found.hermesHome
      source = 'process-repair'
    }

    if (!current() || !mayClaim(sessionId)) return soon
    const previousOwner = registry.bySession(sessionId)
    const result = await commit({
      engine: observed.engine,
      sessionId,
      transcriptPath,
      ...(hermesHome ? { hermesHome } : {}),
      // The daemon's path of a sandboxed process's home: a relaunch must not export it.
      ...(hermesHome && followed && observed.hermesHomeDerived ? { hermesHomeDerived: true as const } : {}),
      cwd: observed.cwd,
      source,
      runtimes: observed.runtimes,
      primaryRuntimeKey: observed.primaryRuntimeKey,
      processIdentity: observed.processIdentity,
      hookEvent: source === 'terminal-resume' ? 'TerminalResumeDiscovery' : followed ? 'HermesTerminal' : 'ProcessRepair',
    })
    if (!result || !result.isNew) return soon
    if (previousOwner && previousOwner.agentId !== result.entry.agentId) {
      input.forget(previousOwner.agentId)
      deviceInput.forget(previousOwner.agentId)
      announceSession(previousOwner)
    }
    lastRepairAttempt.delete(agent.agentId)
    repairAttempts.delete(agent.agentId)
    followRegistered(result.entry, result)
    console.log(`[discovery] bound ${observed.engine} session ${sid(result.entry.sessionId)} via ${observed.primaryRuntimeKey}`)
    // The repair binds a Hermes only when no record named its session: nothing follows its switches then (said once).
    if (source === 'process-repair' && observed.engine === 'hermes') hermesTerminal?.fellBack(agent.agentId)
  }
  return {
    pendingForkInherit, handleRegistered, bindObservedAgent, due,
    /** Set by cli.ts once the lifecycle operations exist: they are made long after the binding. */
    whileChanging: (test: (agentId: string) => boolean): void => { changing = test },
  }
}
