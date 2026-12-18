/**
 * A restart into another home of the agent's engine (`agent_restart`'s `home`): the same conversation, whose files the
 * asker has copied there, or the agent left as it was. In a file of its own, so that a restart without a home stays what
 * it is (core/agents/restart.ts).
 */
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { homeIsAbsolute } from '../../engines/kit/homeAdoption.js'
import { nativeHookLocations } from '../../engines/kit/nativeLocations.js'
import { launchContract } from '../../engines/launches.js'
import { folderTrust } from '../../engines/launchPrep.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { isSessionStoreEngine, sessionStoreContracts, type SessionStoreEngine } from '../../engines/sessionStoreContracts.js'
import { transcriptIn } from '../../lib/engineHomes.js'
import type { LaunchOverrides, LaunchOverridesDeps } from '../../lib/launchOverrides.js'
import { errorKind, sid } from '../../lib/log.js'
import { homeFacts, type HomeFacts, type RegisteredSession } from '../../lib/registry.js'
import { bypassPermissionFor, type RestartAgentReply } from '../../lib/restartAgent.js'
import { folderNotAnswering } from '../../lib/workspaceCheck.js'
import type { ConnectorsPort } from '../api.js'
import { transcriptSize } from '../transcripts/relaunch.js'
import type { createLaunchHelpers } from './launch.js'
import type { PaneSwap } from './swap.js'

type LaunchHelpers = ReturnType<typeof createLaunchHelpers>
type Refusal = Extract<RestartAgentReply, { ok: false }>

/** [home]: a home as its engine's list spells it, `null` the machine's default. The conversation is the one that was
 *  copied: its id, and its transcript's size then. [endBackground]: running background commands may end. */
export interface HomeAsk { home: string | null; sessionId: string; transcriptBytes: number; endBackground?: true }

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
  if (endBackground !== undefined && endBackground !== true) return invalid('endBackground must be true')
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
const held = (detail: string): Refusal => refuse('NATIVE_LAUNCH_HELD', detail)

/** Whether the computer [home] is on answers. Asked before any synchronous call on it: on Windows one on a drive that
 *  does not answer holds the core for 43 s. */
const answers = async (home: string): Promise<boolean> => !await folderNotAnswering(home)
const notAnswering = (): Refusal => refuse('CWD_NOT_FOUND', 'The computer this home is on does not answer. Nothing was stopped.')

/** The folder [home] names, whatever links or case it is spelled with; null for none. */
function realFolder(home: string): string | null {
  try { return realpathSync.native(home) } catch { return null }
}

/** The home [engine] runs in with [environment]. Claude Code's is the one its `projects` are in, as its session store says. */
function homeIn(engine: SessionStoreEngine, environment: Readonly<Record<string, string>>): string {
  const homes = nativeHookLocations(environment)
  return engine === 'codex' ? homes.CODEX_HOME : dirname(homes.CLAUDE_PROJECTS_DIR)
}

/** [session] as [facts] make it. */
function rowWith(session: RegisteredSession, { home, transcriptPath, conversationHome }: HomeFacts): RegisteredSession {
  const { claudeConversationHome: _left, ...row } = session
  return { ...row, ...(session.engine === 'codex' ? { codexHome: home } : { claudeHome: home }), transcriptPath,
    ...(conversationHome !== undefined ? { claudeConversationHome: conversationHome } : {}) }
}

/** The home's variable where [overrides] set none, and a moved conversation's where this is no launch of one. */
function paneEnvToClear(engine: SessionStoreEngine, overrides: LaunchOverrides, native: NativeLaunch): string[] {
  const home = sessionStoreContracts[engine].sessions.moved.variable
  return [...(home in overrides.env ? [] : [home]),
    ...(native.movedConversation ? [] : Object.keys(launchContract(engine)?.movedConversation ?? {}))]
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
  if (session.sessionId !== ask.sessionId) return changed()

  const newHomeAnswers = ask.home === null || await answers(ask.home)
  if (!current()) return changed()
  if (!newHomeAnswers) return notAnswering()
  // Back in the conversation's own home by another name of it: one folder is one home, and the mark goes.
  const own = session.claudeConversationHome
  const ownAgain = !!own && ask.home !== null && await answers(own) && realFolder(own) === realFolder(ask.home)
  if (!current()) return changed()
  const factsIn = (home: string | null, path: string) => homeFacts(ownAgain ? { ...session, claudeConversationHome: ask.home } : session, home, path)

  const authority = { id: session.agentId, current }
  const old = await deps.native(engine, session, authority)
  if (!current()) return changed()
  if (!old.ok) return refuse(old.error, old.detail)
  const next = await deps.native(engine, rowWith(session, factsIn(ask.home, transcriptPath)), authority)
  if (!current()) return changed()
  if (!next.ok) return refuse(next.error, next.detail)

  // The homes the two launches really run in: a row and a request may each leave the default unnamed.
  const from = homeIn(engine, old.launch.environment), to = homeIn(engine, next.launch.environment)
  const bothAnswer = await answers(from) && await answers(to)
  if (!current()) return changed()
  if (!bothAnswer) return notAnswering()
  const realFrom = realFolder(from), realTo = realFolder(to)
  if (realFrom !== null && realFrom === realTo) return refuse('INVALID_HOME', 'This harness already runs in that home.')
  // Codex names its rollouts by its home's real path, Claude Code its transcripts by the text it was given.
  const inside = engine === 'codex' ? realTo ?? to : to
  const copy = transcriptIn(transcriptPath, from, inside) ?? (realFrom && transcriptIn(transcriptPath, realFrom, inside))
  if (!copy) return unsupported('This conversation is not in the home its harness runs in.')
  if (transcriptSize(copy) !== ask.transcriptBytes) return refuse('CONVERSATION_NOT_COPIED', 'The conversation is not in that home as it was copied.')
  if (transcriptSize(transcriptPath) !== ask.transcriptBytes) return changed()

  const bypass = await bypassPermissionFor(session, () => deps.liveBypassPermission(session))
  const backPermission = await deps.downgradedPermission(session, bypass, 'restart', old.launch)
  const intoPermission = await deps.downgradedPermission(session, bypass, 'restart', next.launch)
  if (!current()) return changed()
  const hold = backPermission.nativeHold ?? intoPermission.nativeHold
  if (hold) return held(hold)

  const back = await deps.relaunchOverrides(session, session, current, old.launch)
  if (!current()) return changed()
  if (!back.ok) return back

  const facts = factsIn(engine === 'codex' ? to : ask.home, copy), row = rowWith(session, facts)
  let elsewhere = false
  let hooks: Parameters<NativeLaunch['prepareHooks']> = [0, current]
  // The hooks are the launch's first write in the new home, and its own settings (a harness's from the Store) are known
  // by then: the last moment to see that they name another home, with nothing written.
  const guarded = Object.create(next.launch, { prepareHooks: { value: async (...args: Parameters<NativeLaunch['prepareHooks']>) => {
    hooks = args
    elsewhere = homeIn(engine, { ...next.launch.environment, ...args[2] }) !== to
    if (elsewhere || !current()) return false
    carryTrust(session, old.launch, next.launch)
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
  if (!ready || !old.launch.current()) return held('Waiting for fresh executable and hook evidence.')

  return { ok: true,
    into: { row, facts, permission: intoPermission,
      overrides: { ...into.overrides, native: next.launch, clearPaneEnv: paneEnvToClear(engine, into.overrides, next.launch) } },
    back: { row: session, facts: homeFacts(session, (engine === 'codex' ? session.codexHome : session.claudeHome) ?? null, transcriptPath), permission: backPermission,
      overrides: { ...back.overrides, clearPaneEnv: paneEnvToClear(engine, back.overrides, old.launch) } } }
}
