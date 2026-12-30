/**
 * A restart into another home of the agent's engine (`agent_restart`'s `home`): the same conversation, whose files the
 * asker has copied there, or the agent left as it was. In a file of its own, so that a restart without a home stays what
 * it is (core/agents/restart.ts).
 */
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { homeIsAbsolute } from '../../engines/kit/homeAdoption.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { launchEnvironment } from '../../engines/kit/launchExecutable.js'
import { nativeHookLocations } from '../../engines/kit/nativeLocations.js'
import { folderTrust } from '../../engines/launchPrep.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { isSessionStoreEngine, sessionStoreContracts, type SessionStoreEngine } from '../../engines/sessionStoreContracts.js'
import { claudeHomeListed, listedHomeOr, readLinkedPaths } from '../../lib/claudeHomes.js'
import { checkPidRuntime, ENGINE_STOP_LIMIT_MS } from '../../lib/deleteAgentFallback.js'
import { transcriptIn } from '../../lib/engineHomes.js'
import type { MoveGate } from '../../lib/hostMove/gate.js'
import { bounded } from '../../lib/hostMove/moveAgent.js'
import type { LaunchOverrides, LaunchOverridesDeps } from '../../lib/launchOverrides.js'
import { errorKind, sid } from '../../lib/log.js'
import { lookupPaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { paneServers } from '../../lib/paneServers.js'
import { within } from '../../lib/pathContainment.js'
import { matchesLaunchReceipt, pendingHome, RegistryOwnershipChanged, settledAs, type HomeFacts, type PaneLaunch, type RegisteredSession, type registry, type RegistryAuthority } from '../../lib/registry.js'
import { bypassPermissionFor, KILL_CONFIRMED, restartAgent, type RestartAgentReply } from '../../lib/restartAgent.js'
import { guardHold } from '../../lib/restoreAgents.js'
import type { SessionCheckpointStore } from '../../lib/sessionCheckpoint.js'
import type { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import type { RestartTarget } from '../../lib/terminalBackend.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { folderNotAnswering } from '../../lib/workspaceCheck.js'
import type { ConnectorsPort } from '../api.js'
import { transcriptSize } from '../transcripts/relaunch.js'
import type { IdleCheck } from './close.js'
import type { createLaunchHelpers } from './launch.js'
import { commitRelaunchedEngine, type RelaunchCommitDeps } from './restart.js'
import type { PaneSwap } from './swap.js'

type LaunchHelpers = ReturnType<typeof createLaunchHelpers>
type Refusal = Extract<RestartAgentReply, { ok: false }>

/** [home]: a home as its engine's list spells it, `null` the machine's default. The conversation is the one that was
 *  copied: its id, and its transcript's size then. [endBackground]: how many running background commands
 *  may end, as the person was told; left out, none. */
export interface HomeAsk { home: string | null; sessionId: string; transcriptBytes: number; endBackground?: number }

const MAX_PATH = 4096, MAX_SESSION_ID = 256
const CONTROL_CHARS = /[\x00-\x1f\x7f]/

/** What an `agent_restart` asks of homes. `absent`: nothing, whatever else it names. */
export function parseHomeAsk(payload: Record<string, unknown>):
  { state: 'absent' } | { state: 'ok'; ask: HomeAsk } | { state: 'invalid'; detail: string } {
  const { home, sessionId, transcriptBytes, endBackground } = payload
  if (home === undefined) return { state: 'absent' }
  const invalid = (detail: string) => ({ state: 'invalid', detail }) as const
  if (home !== null && (typeof home !== 'string' || !homeIsAbsolute(home) || home.length > MAX_PATH || CONTROL_CHARS.test(home))) {
    return invalid('home must be an absolute folder on this computer, or null')
  }
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > MAX_SESSION_ID) return invalid('home needs the sessionId that was copied')
  if (typeof transcriptBytes !== 'number' || !Number.isSafeInteger(transcriptBytes) || transcriptBytes < 0) {
    return invalid('home needs transcriptBytes, the size of the transcript that was copied')
  }
  if (endBackground !== undefined && (typeof endBackground !== 'number' || !Number.isSafeInteger(endBackground) || endBackground < 1)) {
    return invalid('endBackground must be how many background commands may end')
  }
  return { state: 'ok', ask: { home, sessionId, transcriptBytes, ...(endBackground ? { endBackground } : {}) } }
}

export interface HomeLaunchDeps {
  /** Required: a home is confirmed, and Claude Code's is given to it, by the native inspection alone. */
  native: NonNullable<LaunchOverridesDeps['native']>
  relaunchOverrides: LaunchHelpers['relaunchOverrides']
  downgradedPermission: LaunchHelpers['downgradedPermission']
  liveBypassPermission: PaneSwap['liveBypassPermission']
  syncProfileHome: ConnectorsPort['syncProfileHome']
}

/** One launch, ready to start: the row in its home, what the row learns once it runs, and how it starts. */
export interface HomeLaunch {
  row: RegisteredSession
  facts: HomeFacts
  /** [clearPaneEnv]: what a pane on a pty host was created with and this launch must not have (core/agents/swap.ts). */
  overrides: LaunchOverrides & { clearPaneEnv: readonly string[] }
  permission: Awaited<ReturnType<LaunchHelpers['downgradedPermission']>>
}

const refuse = (error: string, detail: string): Refusal => ({ ok: false, error, detail })
const changed = (): Refusal => refuse('AGENT_CHANGED', 'The harness changed or stopped during restart.')
const unsupported = (detail: string): Refusal => refuse('HOME_UNSUPPORTED', detail)
const notInItsHome = (): Refusal => unsupported('This conversation is not in the home its harness runs in.')
const STALE_EVIDENCE = 'Waiting for fresh executable and hook evidence.'
const heldLaunch = (detail: string): Refusal => refuse('NATIVE_LAUNCH_HELD', detail)

/** Whether the computer [home] is on answers. Asked before any synchronous call on it: on Windows one on a drive that
 *  does not answer holds the core for 43 s. */
const answers = async (home: string): Promise<boolean> => !await folderNotAnswering(home)
export const notAnswering = (): Refusal => refuse('INVALID_HOME', 'The computer this home is on does not answer. Nothing was stopped.')

/** What [path] names, whatever links or case it is spelled with; null for nothing. */
export function real(path: string): string | null {
  try { return realpathSync.native(path) } catch { return null }
}

/** The home [engine] runs in with [environment]. Claude Code's is the one its `projects` are in, as its session store says. */
function homeIn(engine: SessionStoreEngine, environment: Readonly<Record<string, string>>): string {
  const homes = nativeHookLocations(environment)
  return engine === 'codex' ? homes.CODEX_HOME : dirname(homes.CLAUDE_PROJECTS_DIR)
}

/** The home [path] was written in: the folder above its session store's, as the path's text names it; null for none. */
function typedHome(engine: SessionStoreEngine, path: string): string | null {
  const { folder } = sessionStoreContracts[engine].sessions.moved
  for (let at = dirname(path); dirname(at) !== at; at = dirname(at)) if (basename(at) === folder) return dirname(at)
  return null
}

/** [path], which is in the home [from], at its place in [to]; null when it is not in [from]. An engine started by hand names
 *  its transcript by the home as it was typed: through a link, in other letters, or by a Windows short name. So that home is
 *  looked up where the text differs, and nothing below it, as its conversations may be kept elsewhere by a link. */
export function carried(engine: SessionStoreEngine, path: string, from: string, to: string): string | null {
  const place = transcriptIn(path, from, to)
  if (place !== null) return place
  const typed = typedHome(engine, path)
  if (typed === null) return null
  const home = real(typed)
  return home !== null && home === real(from) ? transcriptIn(path, typed, to) : null
}

/** [typed], whose real path is [at], as the person's list of added homes spells it; null for a folder not on it. A folder
 *  leaves that list as its account is removed, the person's own too (#5896), and resumes there no more. A hook can name
 *  any path: it only picks from the list, and is no home to launch by itself. */
async function listedAs(typed: string, at: string | null): Promise<string | null> {
  if (claudeHomeListed(typed)) return typed
  if (at === null) return null
  const added = [...readLinkedPaths()], there = await Promise.all(added.map(answers))
  return added.find((home, i) => there[i] && real(home) === at && claudeHomeListed(home)) ?? null
}

/**
 * [session] in the home its conversation is in. The row of a Claude Code started by hand names no home, whichever it was
 * given (`CLAUDE_CONFIG_DIR=<folder> claude`): relaunched as it was, it opened on System default, where its conversation
 * is not, and a restart began a new one there (#5751). So its conversation's path says which, by its text: the folder it
 * was started with is the one above `projects`. Never by the conversation's real path: an added account's `projects` is a
 * link to System default's (#5844), so that path is under System default's whichever account wrote it. 'unknown': a
 * folder that is neither System default nor on the person's list, its conversation not System default's; 'not-answering': the computer one of them is on does not
 * answer. [what] names the operation in the log, which says the home's kind alone, never its path.
 */
export async function inItsHome(session: RegisteredSession, what: 'restart' | 'resume' | 'restore'): Promise<RegisteredSession | 'unknown' | 'not-answering'> {
  const { transcriptPath } = session
  const named = session.engine === 'codex' ? session.codexHome : session.engine === 'claude' ? session.claudeHome : null
  if (named) return await listedOrDefault(session as RegisteredSession & { engine: SessionStoreEngine }, named, what)
  if (session.engine !== 'claude' || !transcriptPath) return session
  // The environment the launch reads its homes from, as it reads it. Unread, the launch waits for it too.
  const environment = await launchEnvironment()
  if (!environment) return session
  let projects: string
  // One with no absolute HOME has no homes to read: the launch waits for one too, and says why (engines/nativeLaunch.ts).
  try {
    projects = nativeHookLocations(Object.fromEntries(Object.entries(environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined))).CLAUDE_PROJECTS_DIR
  } catch { return session }
  if (within(projects, transcriptPath)) return session
  const typed = typedHome('claude', transcriptPath), standard = dirname(projects)
  let at: string | null = null
  if (typed !== null) {
    if ((await Promise.all([standard, typed, dirname(transcriptPath)].map(answers))).includes(false)) return 'not-answering'
    // System default's, named through a link, in other letters, or by a Windows short name: the home folders are compared,
    // never their projects, which are one folder for an added account.
    at = real(typed)
    if (at !== null && at === real(standard)) return session
  }
  const home = typed === null ? null : await listedAs(typed, at)
  // On no list, as one that was System default until Harness started without its variable: no home to launch (#6416). Its
  // conversation opens on System default where that reaches the very same file.
  const same = home === null && typed !== null ? transcriptIn(transcriptPath, typed, standard) : null
  if (same !== null && !await answers(dirname(same))) return 'not-answering'
  if (same !== null && real(same) !== null && real(same) === real(transcriptPath)) {
    console.log(`[${what}] ${sid(session.agentId)} · home · not listed · System default`)
    return rowWith(session, { home: null, transcriptPath: same })
  }
  console.log(`[${what}] ${sid(session.agentId)} · home · ${home === null ? 'unknown' : 'added'}`)
  return home === null ? 'unknown' : rowWith(session, { home, transcriptPath })
}

/** [session], whose row names [named], there when this machine lists it or it is System default's; else on System default, in the same conversation
 *  by System default's path (#5895): an account no longer listed is no home to launch. Claude Code's is the one file through
 *  the account's links (#5838); Codex's is there only where it was copied. Where System default has no such conversation, or
 *  one that went another way since, it is as it is: a stopped conversation is never started afresh, nor from before its end. */
async function listedOrDefault(session: RegisteredSession & { engine: SessionStoreEngine }, named: string, what: string):
Promise<RegisteredSession | 'not-answering'> {
  if (!await answers(named)) return 'not-answering'
  if (listedHomeOr(session.engine, named) !== null) return session
  const standard = await defaultHome(session.engine)
  if (standard === null) return session
  if (!await answers(standard)) return 'not-answering'
  // System default's own home, moved by the login shell (CODEX_HOME, CLAUDE_CONFIG_DIR), is no account's: it is never listed.
  // It launches by the shell's text, never a link's: Claude Code keys its sign-in to that text.
  const at = real(named), { transcriptPath } = session
  if (at !== null && at === real(standard)) {
    if (named === standard) return session
    return transcriptPath
      ? rowWith(session, { home: standard, transcriptPath: transcriptIn(transcriptPath, named, standard) ?? transcriptPath })
      : { ...session, [session.engine === 'codex' ? 'codexHome' : 'claudeHome']: standard }
  }
  const path = transcriptPath ? transcriptIn(transcriptPath, named, standard) : null
  if (transcriptPath && path !== null && (await Promise.all([path, transcriptPath].map((each) => answers(dirname(each))))).includes(false)) return 'not-answering'
  if (transcriptPath && (path === null || !isWhole(path, transcriptPath))) {
    console.log(`[${what}] ${sid(session.agentId)} · home · not listed · conversation not on System default`)
    return session
  }
  console.log(`[${what}] ${sid(session.agentId)} · home · not listed · System default`)
  return path === null ? { ...session, [session.engine === 'codex' ? 'codexHome' : 'claudeHome']: null } : rowWith(session, { home: null, transcriptPath: path })
}

/** Whether the conversation at [there] is the one at [own]: the same file, or a copy of all of it. Its own gone, that is all
 *  there is. */
function isWhole(there: string, own: string): boolean {
  const at = real(there), its = real(own)
  return at !== null && (its === null || at === its || transcriptSize(at) === transcriptSize(its))
}

/** [engine]'s System default home, as a launch now reads it; null while that can't be read. */
export async function defaultHome(engine: SessionStoreEngine): Promise<string | null> {
  const environment = await launchEnvironment()
  if (!environment) return null
  try {
    return homeIn(engine, Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined)))
  } catch { return null }
}

/** Why a restore holds a harness whose home [inItsHome] found 'not-answering': its account folder is away, not the folder
 *  it works in, which answered. */
export const HOME_HELD = 'The computer this agent\'s account folder is on does not answer. It starts by itself once it does.'

/** What the person is told of a conversation in no home [inItsHome] can tell, with the [verb] Harness can't do there. */
export const unknownHome = (verb: 'restart' | 'resume'): string =>
  `This conversation is in a Claude Code folder that isn't one of your accounts, so Harness can't ${verb} it. Open it there by hand.`

/** Why a [verb] of a harness [inItsHome] could not place was refused. */
export function homeRefusal(home: 'unknown' | 'not-answering', verb: 'restart' | 'resume'): Refusal {
  return home === 'not-answering' ? notAnswering() : unsupported(unknownHome(verb))
}

/** [session] as [facts] make it. */
function rowWith(session: RegisteredSession, { home, transcriptPath }: HomeFacts): RegisteredSession {
  return { ...session, ...(session.engine === 'codex' ? { codexHome: home } : { claudeHome: home }), transcriptPath }
}

/** What the row of [session] says of its home once it runs as [source], where [inItsHome] placed it: its conversation there,
 *  or none for a [fresh] start. Nothing where it stays as it is. */
export function homeFrom(session: RegisteredSession, source: RegisteredSession, fresh = false): Pick<PaneLaunch, 'home'> {
  return source === session ? {} : { home: { home: (session.engine === 'codex' ? source.codexHome : source.claudeHome) ?? null,
    transcriptPath: fresh ? null : source.transcriptPath ?? null, resumeOnly: session.resumeOnly === true } }
}

/** The home's variable where [overrides] set none. */
function paneEnvToClear(engine: SessionStoreEngine, overrides: LaunchOverrides): string[] {
  const home = sessionStoreContracts[engine].sessions.moved.variable
  return home in overrides.env ? [] : [home]
}

/** The new home trusts [cwd] when the old one does: the person said so once already. The trust alone:
 *  what was answered of the folder's MCP servers in the old home is not in the new, and a "no" written for them here would
 *  be the project's, in every home. The engine's own question is all that is lost when it cannot be written. */
function carryTrust(session: RegisteredSession, old: NativeLaunch, next: NativeLaunch): void {
  const { engine, cwd } = session
  if (!cwd) return
  // Codex's file is in its home. Claude Code's is too, but for the default home, where it is beside it.
  const trust = ({ environment }: NativeLaunch) => folderTrust(engine, engine === 'codex' ? homeIn(engine, environment) : null, environment)
  try {
    if (trust(old)?.trusts(cwd) && !trust(next)?.trusts(cwd)) trust(next)?.recordTrust(cwd)
  } catch (error) { console.warn(`[restart] ${sid(session.agentId)} · folder trust not carried over · ${errorKind(error)}`) }
}

/**
 * The launch of [session] in the home it is asked into, and the one back in its own, both ready before anything is held:
 * nothing is held here and nothing closed. Every refusal that can be known comes before the first write, and the old
 * home's launch, whose hooks are there already, before the new one's. In the new home the trust is written first, then the
 * hooks, then the connections, one after another, as a create does. Only hooks that cannot be confirmed, or a harness
 * that changes meanwhile, are refused after a write there.
 */
export async function prepareHomeRestart(deps: HomeLaunchDeps, session: RegisteredSession, ask: HomeAsk, current: () => boolean):
Promise<{ ok: true; into: HomeLaunch; back: HomeLaunch } | Refusal> {
  if (!current()) return changed()
  session = structuredClone(session)
  const { engine, transcriptPath } = session
  if (!isSessionStoreEngine(engine)) return unsupported('Only Claude Code and Codex restart into another home.')
  if (!session.sessionId || !transcriptPath) return unsupported('This harness has no conversation to take to another home.')
  if (session.gridLaunch || session.grid) return unsupported('A harness on a grid has no home to change.')
  if (session.launch?.state === 'held') return unsupported('This harness is held and has not started yet.')
  // Its row still names the home it left: which one it runs in is known once its first hook settles it.
  if (pendingHome(session) || session.sessionId !== ask.sessionId) return changed()

  const newHomeAnswers = ask.home === null || await answers(ask.home)
  if (!current()) return changed()
  if (!newHomeAnswers) return notAnswering()

  // The way back is to the home its conversation is in, which a Claude Code started by hand has no word of in its row. One
  // whose row names its home runs there, listed or not: a switch goes from it, not from System default.
  const own = (engine === 'codex' ? session.codexHome : session.claudeHome) ? session : await inItsHome(session, 'restart')
  if (!current()) return changed()
  if (typeof own === 'string') return homeRefusal(own, 'restart')
  const authority = { id: session.agentId, current }
  const old = await deps.native(engine, own, authority)
  if (!current()) return changed()
  if (!old.ok) return refuse(old.error, old.detail)
  const next = await deps.native(engine, rowWith(session, { home: ask.home, transcriptPath }), authority)
  if (!current()) return changed()
  if (!next.ok) return refuse(next.error, next.detail)

  // The homes the two launches really run in: a row and a request may each leave the default unnamed.
  const from = homeIn(engine, old.launch.environment)
  const to = homeIn(engine, next.launch.environment)
  const allAnswer = await answers(from) && await answers(to) && await answers(dirname(transcriptPath))
  if (!current()) return changed()
  if (!allAnswer) return notAnswering()
  const oldLaunch = old.launch
  const realFrom = real(from), realTo = real(to)
  // One that runs in a folder on no list has its way back on System default, and does not run there yet.
  const written = own.transcriptPath!, strayed = written !== transcriptPath
  if (!strayed && realFrom !== null && realFrom === realTo) return refuse('INVALID_HOME', 'This harness already runs in that home.')
  // Codex names its rollouts by its home's real path, Claude Code its transcripts by the text it was given.
  const inside = engine === 'codex' ? realTo ?? to : to
  const copy = carried(engine, written, from, inside)
  if (copy === null) return notInItsHome()
  if (transcriptSize(copy) !== ask.transcriptBytes) return refuse('CONVERSATION_NOT_COPIED', 'The conversation is not in that home as it was copied.')
  if (transcriptSize(transcriptPath) !== ask.transcriptBytes) return changed()

  const bypass = await bypassPermissionFor(session, () => deps.liveBypassPermission(session))
  const backPermission = await deps.downgradedPermission(session, bypass, 'restart', oldLaunch)
  const intoPermission = await deps.downgradedPermission(session, bypass, 'restart', next.launch)
  if (!current()) return changed()
  const hold = backPermission.nativeHold ?? intoPermission.nativeHold
  if (hold) return heldLaunch(hold)

  const back = await deps.relaunchOverrides(own, own, current, oldLaunch)
  if (!current()) return changed()
  if (!back.ok) return back

  const facts = { home: engine === 'codex' ? to : ask.home, transcriptPath: copy }, row = rowWith(session, facts)
  let elsewhere = false
  let hooks: Parameters<NativeLaunch['prepareHooks']> = [0, current]
  // The hooks are the launch's first write in the new home, and its own settings (a harness's from the Store) are known
  // by then: the last moment to see that they name another home, with nothing written.
  const guarded = Object.create(next.launch, { prepareHooks: { value: async (...args: Parameters<NativeLaunch['prepareHooks']>) => {
    hooks = args
    elsewhere = homeIn(engine, { ...next.launch.environment, ...args[2] }) !== to
    if (elsewhere || !current()) return false
    carryTrust(session, oldLaunch, next.launch)
    return next.launch.prepareHooks(...hooks)
  } } }) as NativeLaunch
  const into = await deps.relaunchOverrides(row, row, current, guarded)
  if (!current()) return changed()
  if (elsewhere) return unsupported('This harness chooses its own home.')
  if (!into.ok) return into

  // The default home's entries are kept by every connection change.
  if (ask.home !== null) await deps.syncProfileHome(engine, ask.home)
  if (!current()) return changed()
  // Codex keeps its connections and its hooks' approval in one file: written again, the hooks are confirmed again.
  const ready = next.launch.current() || await next.launch.prepareHooks(...hooks)
  if (!current()) return changed()
  if (!ready || !oldLaunch.current()) return heldLaunch(STALE_EVIDENCE)

  return { ok: true,
    into: { row, facts, permission: intoPermission,
      overrides: { ...into.overrides, native: next.launch, clearPaneEnv: paneEnvToClear(engine, into.overrides) } },
    // The row as it is, by which the agent is told from another; what it learns is the home it is launched in.
    back: { row: session, facts: { home: (engine === 'codex' ? own.codexHome : own.claudeHome) ?? null, transcriptPath: written }, permission: backPermission,
      overrides: { ...back.overrides, clearPaneEnv: paneEnvToClear(engine, back.overrides) } } }
}

/** The longest each step may take while the agent's input is held. One after another, with the second record and the
 *  second try, they are 88 s, less than a sender waits (`HOLD_WAIT_MS`). `start` is a whole try: prepare, respawn, look, publish. */
export const HOME_RESTART_MS = { look: 5_000, record: 5_000, stop: ENGINE_STOP_LIMIT_MS, start: 30_000 } as const
/** From the hold to the old engine's end, for both tries to fit in those 88 s. An engine that was told to stop is waited for
 *  a `look` more, and one that leaves past this is followed by none. */
const STOPPED_WITHIN_MS = HOME_RESTART_MS.look + HOME_RESTART_MS.record + HOME_RESTART_MS.stop
const LEAVING_POLL_MS = 250
/** What of a try a long Codex history's repair may take, as a host move bounds it. Its own bound is 65 s: it could take
 *  both tries whole and leave no engine. Past this the engine starts on the history as it is, with the 24 s its respawn
 *  and its look may need: also those of a respawn sent again after a silent tmux (restartAgent.ts), not after a silent
 *  pty host, where the way back is taken. */
const REPAIR_MS = 4_000

export interface HomeRestartDeps extends HomeLaunchDeps, RelaunchCommitDeps {
  registry: Pick<typeof registry, 'byAgent' | 'confirmLaunch' | 'beginHomeRestart' | 'setLaunch'>
  paneSwapDeps: PaneSwap['paneSwapDeps']
  /** Its `endedWithServer` absent, no pane is known to have ended with its server. */
  agentReconciler: Pick<TerminalAgentReconciler, 'holdRoute'> & Partial<Pick<TerminalAgentReconciler, 'endedWithServer'>>
  /** The one gate of the agents' input, the host move's too. */
  gate: Pick<MoveGate, 'hold' | 'touched' | 'release' | 'refuseQueued'>
  idle: IdleCheck
  /** Whether input that passed the gate is still on its way into an agent's pane, or a caller holds that pane. */
  inputUnderWay: (agentId: string) => boolean
  checkpoints: Pick<SessionCheckpointStore, 'dropHome'>
  attachSession: (session: RegisteredSession) => Promise<unknown>
  retainExitedSession: (session: RegisteredSession, paneAlive: boolean, authority: RegistryAuthority) => Promise<unknown>
  /** The held passes, asked to try that agent again (core/agents/heldLaunches.ts `startAgain`). */
  startAgain: (agentId: string) => void
}

const busy = (reason: string): Refusal => ({ ...refuse('SESSION_NOT_IDLE', 'The harness is in use. Nothing was stopped.'), reason })
const failed = (detail: string, reason?: 'old_home' | 'none'): Refusal => ({ ...refuse('RESTART_FAILED', detail), ...(reason ? { reason } : {}) })
const inOldHome = (): Refusal => failed('The harness did not start in that home. It runs in the one it was in.', 'old_home')
const unsaved = (): Refusal => failed('The harness runs, but this could not be saved.')
const unknownWhichRuns = (): Refusal => failed('The harness was told to stop, and it is not known whether it did.')

/**
 * The restart itself. Its input held, the agent is looked at once more, the new launch is written down, and only then is
 * the old engine stopped; the new home is tried first, then the old one. Whatever ends it, the hold ends too: what waited
 * goes to the engine that runs, or back to its sender when none does.
 */
export function createHomeRestart(deps: HomeRestartDeps): {
  run(session: RegisteredSession, place: RestartTarget, ask: HomeAsk, operation: () => boolean): Promise<RestartAgentReply>
  /** The core hands over: a restart that has not begun to stop its engine leaves it alone; no other begins. */
  stop(): void
  /** Once every restart past its stop has ended. */
  settled(): Promise<void>
} {
  const { registry, gate, idle } = deps
  const held = new Set<Promise<unknown>>()
  let halted = false

  const whileHeld = async (place: RestartTarget, ask: HomeAsk, operation: () => boolean, into: HomeLaunch, back: HomeLaunch):
  Promise<Refusal | Extract<RestartAgentReply, { ok: true }>> => {
    const session = back.row, { agentId, engine } = session
    const native = into.overrides.native!, backNative = back.overrides.native!
    const releaseRoute = deps.agentReconciler.holdRoute(terminalRouteKey(place.runtime), null)
    gate.hold(agentId)
    /** The row as this restart wrote it down, before anything was stopped. */
    let recorded: RegisteredSession | null = null
    /** [stopping]: something of the old engine may have ended. [signalled]: it was told to leave, and can at any moment.
     *  [runs]: an engine is in the pane to read what waits. */
    let stopping = false, signalled = false, runs = true
    const heldAt = performance.now()

    const step = async <T>(name: keyof typeof HOME_RESTART_MS, work: (live: () => boolean) => Promise<T>) => {
      const began = performance.now()
      let over = false
      const result = await bounded(() => work(() => !over), HOME_RESTART_MS[name], name)
      over = true
      console.log(`[restart] ${sid(agentId)} home · ${name} · ${Math.round(performance.now() - began)} ms${result.done ? '' : ' · not done'}`)
      return result
    }

    /** The agent this restart began on: as it was, then as its own records leave it, or settled by the new engine's hook. */
    const ours = (): boolean => {
      const row = registry.byAgent(agentId)
      if (!recorded) return matchesLaunchReceipt(row, session)
      return !!row && row.registeredAt === session.registeredAt && row.sessionId === session.sessionId && row.primaryRuntimeKey === session.primaryRuntimeKey
        && (row.launch?.state !== 'starting' || row.launch.nativeToken === native.token || row.launch.nativeToken === backNative.token)
    }
    /** What was under way as the hold began can reach the engine after its screen is read, and be over by the next question. */
    let refusal: Refusal | null = deps.inputUnderWay(agentId) ? busy('used') : null
    /** The look found the engine refusing to open its conversation here (#5900): its dialog is the question open then. */
    let refusing = false
    /** Asked all together, and at once, up to the first thing that ends any part of the old engine. A refusal stays one: a
     *  turn that began and ended since leaves nothing to see. */
    const undisturbed = (): boolean => !(refusal ??= halted || !operation() || !ours() ? changed()
      : gate.touched(agentId) || deps.inputUnderWay(agentId) ? busy('used')
      : !idle.current(registry.byAgent(agentId)!, refusing) ? busy('unknown')
      : transcriptSize(session.transcriptPath!) !== ask.transcriptBytes ? changed()
      : native.current() && backNative.current() ? null : heldLaunch(STALE_EVIDENCE))

    /** The old engine is on its row again, as before the record: in the home it runs in, which is not the one it would be
     *  launched back in where that one is on no list (#6416). Only the record is asked: a cancelled restart takes its
     *  own write back too, and the Stop that cancelled it finds the process to end. */
    const takeBack = async (): Promise<void> => {
      const there = () => {
        const row = registry.byAgent(agentId)
        return row?.launch?.state === 'starting' && row.launch.nativeToken === native.token && row.sessionId === session.sessionId
      }
      if (there()) await step('record', (live) => registry.confirmLaunch(agentId, { processIdentity: session.processIdentity!,
        home: { home: (engine === 'codex' ? session.codexHome : session.claudeHome) ?? null, transcriptPath: session.transcriptPath!,
          resumeOnly: session.resumeOnly === true } }, { current: () => live() && there() }))
    }

    /** The old home's launch is written down as the new one's was: with no process, so that a late hook of the engine that
     *  failed is of none. Where one has settled the row in the new home already, the row goes back first: whatever comes
     *  next, a resume or a start by the held passes too, opens the old home. */
    const recordBack = async (current: () => boolean): Promise<void> => {
      const row = registry.byAgent(agentId)
      if (settledAs(recorded!, row) !== recorded) {
        await registry.confirmLaunch(agentId, { processIdentity: row!.processIdentity, home: { ...back.facts, resumeOnly: true } }, { current })
      }
      await registry.beginHomeRestart(agentId, backNative.token!, back.facts, { current })
    }

    /** One try: [launch]'s engine in the pane, then on the row. The first stops the old engine before it. */
    const tryIn = (launch: HomeLaunch) => {
      /** [cut]: the history's repair has had its time. [proven]: the engine was seen in the pane. */
      let over = false, cut = false, stopped = false, proven = false
      let confirmStop!: () => void
      const stopConfirmed = new Promise<void>((resolve) => { confirmStop = resolve })
      const mine = () => !over && (stopping ? operation() && ours() : undisturbed())
      const swap = deps.paneSwapDeps(registry.byAgent(agentId) ?? session, place, launch.overrides, launch.permission.permissionMode ?? null,
        () => !cut && mine(), { process: session.processIdentity, row: launch.row, stopping: () => { stopping = true; runs = false }, signalled: () => { signalled = true }, endTree: ask.endBackground !== undefined })
      const terminate: typeof swap.terminate = stopping ? async () => 'gone' : async (checkAfterMs) => {
        const outcome = await swap.terminate(checkAfterMs)
        if (KILL_CONFIRMED.has(outcome)) { stopped = true; confirmStop() }
        return outcome
      }
      const launched = restartAgent({ engine, sessionId: session.sessionId, resumeOnly: true }, launch.permission.bypassPermission === true, {
        ...swap, isCurrent: mine, terminate,
        prepareResume: async () => {
          const timer = setTimeout(() => { cut = true }, REPAIR_MS)
          try { await swap.prepareResume?.() } finally { clearTimeout(timer); cut = false }
        },
      })
      /** The row names the engine in this launch's home, whoever wrote it: discovery and the engine's own hook can come
       *  first, and the hook names the conversation's file as the engine spells it. */
      const settled = (): boolean => {
        const row = registry.byAgent(agentId)
        return proven && ours() && !!row?.processIdentity && row.launch?.state !== 'starting' && settledAs(recorded!, row, launch.facts.home) !== recorded
      }
      return {
        /** Null once the old engine is confirmed stopped, else why this try came to nothing before that. */
        stop: async (): Promise<{ error?: string; detail: string } | null> => {
          const ended = await step('stop', () => Promise.race([launched, stopConfirmed]))
          if (stopped) return null
          over = true
          return ended.done && ended.value && !ended.value.ok ? ended.value : { detail: 'The harness could not be stopped.' }
        },
        /** 'unsaved': the engine runs, and the row could not learn it. 'held': the native guard holds the launch. */
        start: async (): Promise<RegisteredSession | 'unsaved' | 'held' | 'none'> => {
          let guarded = false
          await step('start', async () => {
            const outcome = await launched
            if (!outcome.ok) { guarded = outcome.held === true; return }
            proven = true
            try {
              const published = await commitRelaunchedEngine(deps, agentId, outcome.processIdentity, null, place, mine,
                { home: { ...launch.facts, resumeOnly: session.resumeOnly === true } }, operation)
              if (typeof published === 'object') return
            } catch (error) { console.warn(`[restart] ${sid(agentId)} home · not saved · ${errorKind(error)}`) }
            // A row others settled can name an engine that has ended since: only its pane says that it runs.
            const found = await lookupPaneEngineProcess(place.backend, place.runtime, engine, paneServers.of(agentId, place.runtime))
            proven = found.ok || found.unknown
          })
          over = true
          return settled() ? registry.byAgent(agentId)! : proven ? 'unsaved' : guarded ? 'held' : 'none'
        },
      }
    }

    /** The engine runs on the row: its conversation is followed in the file it writes now. */
    const follow = (row: RegisteredSession): void => {
      runs = true
      void deps.attachSession(row).catch((error) => console.error(`[restart] ${sid(agentId)} attach failed · ${errorKind(error)}`))
    }

    /** No engine runs. A pane that proves it ends the row as a stopped harness; any other leaves the record `starting`, so
     *  that no second engine is started beside a late one. */
    const none = async (): Promise<Refusal> => {
      if (!operation() || !ours()) return changed()
      // First: the row's end forgets what its agent was sent.
      await gate.refuseQueued(agentId)
      const engineGone = async () => {
        const pane = await place.backend.paneState(place.runtime, paneServers.of(agentId, place.runtime))
        return pane !== 'unknown' && (pane === 'gone' || pane.dead || pane.engineExit != null) ? { alive: pane !== 'gone' && !pane.dead } : null
      }
      const pane = await step('look', engineGone)
      if (pane.done && pane.value && operation() && ours()) {
        await deps.retainExitedSession(rowWith(registry.byAgent(agentId)!, back.facts), pane.value.alive, { current: () => operation() && ours(), refresh: async () => {
          if (!await engineGone()) throw new IdentityReadUnavailable('the engine is not confirmed gone')
        } })
      }
      return failed('The harness did not start again. Resume it.', 'none')
    }

    try {
      const looked = await step('look', async () => {
        const { activity, refusesConversation } = await idle.activity(registry.byAgent(agentId)!)
        // An engine that refused to open its conversation in this home waits on the person with no work under way: another
        // home is the way out of it (Codex 0.175's "open in another app", #5900). Nothing else that waits on the person.
        refusing = activity === 'needs_input' && refusesConversation === true
        if (activity !== 'idle' && !refusing) return busy(activity)
        if (!undisturbed()) return refusal
        return (await idle.backgroundCommands(registry.byAgent(agentId)!) ?? 0) > (ask.endBackground ?? 0) ? busy('background') : null
      })
      if (!ours()) return changed()
      if (!looked.done) return busy('unknown')
      if (looked.value) return looked.value
      if (!undisturbed()) return refusal!

      const record = await step('record', (live) => registry.beginHomeRestart(agentId, native.token!, into.facts, { current: () => live() && undisturbed() }))
      if (!record.done || !record.value) {
        await takeBack()
        return refusal ?? failed('The restart could not be saved. Nothing was stopped.', 'old_home')
      }
      recorded = record.value

      let first = tryIn(into)
      const notStopped = await first.stop()
      if (notStopped && !stopping) {
        await takeBack()
        return refusal ?? (notStopped.error ? refuse(notStopped.error, notStopped.detail) : failed(notStopped.detail, 'old_home'))
      }
      if (notStopped) {
        // Waited for once it was told to leave: one that runs now can be gone a moment later, and reads nothing of what waits.
        const old = await step('look', async (live) => {
          for (;;) {
            const { state } = await checkPidRuntime(session)
            if (state === 'gone' || !signalled || !live() || !operation()) return state
            await new Promise((resolve) => setTimeout(resolve, LEAVING_POLL_MS))
          }
        })
        if (!old.done || old.value !== 'gone') {
          const stays = old.done && old.value === 'alive' && !signalled
          // A Stop finds the process to end on the row.
          if (stays || !operation()) await takeBack()
          runs = stays
          return stays ? inOldHome() : unknownWhichRuns()
        }
        if (performance.now() - heldAt > STOPPED_WITHIN_MS) return await none()
        first = tryIn(into)
      }
      const moved = await first.start()
      if (typeof moved === 'object') { follow(moved); return { ok: true, session: moved, resumed: true } }
      if (moved === 'unsaved') { runs = true; return unsaved() }

      // Not written, the old home is tried all the same: its engine running is worth more than its record. A hook can have
      // put the row in the new home by then, so whatever ends below names the old one itself.
      await step('record', (live) => {
        const current = () => live() && operation() && ours()
        return recordBack(current).catch((error) => {
          // That hook came while the record waited for the disk: once more, from the row it left.
          if (!(error instanceof RegistryOwnershipChanged) || !current()) throw error
          return recordBack(current)
        })
      })
      const returned = await tryIn(back).start()
      if (typeof returned === 'object') { follow(returned); return inOldHome() }
      if (returned === 'unsaved') { runs = true; return unsaved() }
      if (returned === 'held' && operation() && ours()) {
        // As any launch the guard held (restart.ts): marked, and started again by itself.
        deps.announceSession(registry.setLaunch(agentId, guardHold(registry.byAgent(agentId)!, backNative.token!), back.facts)!)
        deps.startAgain(agentId)
        return failed('The harness is starting again.', 'none')
      }
      return await none()
    } finally {
      // A Stop takes the engine too, whichever runs: what was typed goes back.
      await (runs && operation() ? gate.release(agentId) : gate.refuseQueued(agentId))
      releaseRoute()
    }
  }

  return {
    async run(session, place, ask, operation) {
      session = structuredClone(session)
      // Its pane ending with its server meanwhile changes no receipt of an agent already inactive: only the mark says so.
      // Once its route is held (whileHeld) no pass marks it.
      const current = () => !halted && operation() && matchesLaunchReceipt(registry.byAgent(session.agentId), session)
        && !deps.agentReconciler.endedWithServer?.(session)
      const prepared = await prepareHomeRestart(deps, session, ask, current)
      if (!prepared.ok) return prepared
      if (!current()) return changed()
      try { await deps.checkpoints.dropHome(session) } catch (error) {
        console.warn(`[restart] ${sid(session.agentId)} home · its saved checkpoint cannot be taken along · ${errorKind(error)}`)
        return failed('What Harness saved of this conversation could not be taken along. Nothing was stopped.', 'old_home')
      }
      if (!current()) return changed()
      const work = whileHeld(place, ask, operation, prepared.into, prepared.back)
      held.add(work)
      try {
        const reply = await work
        return operation() ? reply : changed()
      } finally { held.delete(work) }
    },
    stop() { halted = true },
    async settled() { await Promise.allSettled(held) },
  }
}
