/** Restore may wait for preparation; session ownership must survive that wait before core writes. */
import { externalResumePending } from '../../lib/externalResume.js'
import type { FolderAnswer } from '../../lib/folderCheck.js'
import { launchedGrid } from '../../lib/gridAssignmentWire.js'
import type { AgentCreationReceipts } from '../../lib/agentCreationReceipt.js'
import { typedFirstPrompt } from '../../lib/engineLaunch.js'
import { heldFirstLaunch, type RegisteredSession } from '../../lib/registry.js'
import type { LaunchOverrides, LaunchOverridesResult } from '../../lib/launchOverrides.js'
import type { RunningLaunch } from './launch.js'
import { keptArgs, type RestartAnswer } from '../../engines/worker/restartProtocol.js'
import { DID_NOT_START, firstLaunchRebuildable, type RestoreAgentsDeps, type RestoreLaunch } from '../../lib/restoreAgents.js'
import { windowsLaunchRefusal } from '../../lib/windows/launch.js'
import { FOLDER_HELD, WORKSPACE_GONE } from '../../lib/workspaceCheck.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'
import { HOME_HELD, homeFrom, inItsHome, unknownHome } from './restartHome.js'

interface RestoreLaunchDeps {
  checkFolder(path: string): Promise<FolderAnswer>
  relaunchOverrides(entry: RegisteredSession, source: RegisteredSession, current: () => boolean): Promise<LaunchOverridesResult>
  downgradedPermission(entry: RegisteredSession, native?: LaunchOverrides['native']): Promise<{ permissionMode?: string | null; bypassPermission?: boolean; nativeHold?: string }>
  prepareSessionResume(entry: RegisteredSession, current: () => boolean): Promise<unknown>
  /** What the conversation ran, read from its own file once it is prepared (core/agents/launch.ts). */
  askRunning(entry: RegisteredSession, launch: RunningLaunch): Promise<RestartAnswer | null>
  refreshGridWebSearch(agentId: string, overrides: LaunchOverrides): void
  launch(entry: RegisteredSession, opts: { resumeSessionId?: string; agentId: string; firstPrompt?: string; forkSessionId?: string },
    overrides: LaunchOverrides, permission: { permissionMode?: string | null; bypassPermission?: boolean }): RestoreLaunch
  receipts: Pick<AgentCreationReceipts, 'firstLaunchTask'>
}

/** What a held first launch's relaunch adds to its argv: the first task the receipt the row names kept, and for a
 *  native fork the fork again. Null when that request cannot be rebuilt. The task is private: it goes to the argv
 *  only, never to a log or the row. */
function firstLaunch(entry: RegisteredSession, receipts: RestoreLaunchDeps['receipts']): { firstPrompt?: string; forkSessionId?: string } | null {
  if (!firstLaunchRebuildable(entry)) return null
  const fork = entry.forkedFrom
  const read = receipts.firstLaunchTask(entry.creationId, entry.agentId, fork ? 'fork' : 'create')
  if (!read) return null
  // An engine that takes its task typed keeps it on the row (`firstTask`), typed once after ready: none in the argv.
  const firstPrompt = read.task && !typedFirstPrompt(entry.engine, read.task) ? read.task : undefined
  return { ...(firstPrompt ? { firstPrompt } : {}), ...(fork?.sessionId ? { forkSessionId: fork.sessionId } : {}) }
}

export function createRestoreLaunch(deps: RestoreLaunchDeps): RestoreAgentsDeps['buildLaunch'] {
  return async (given, { current, prepare, ...opts }) => {
    // A guest's harness is never relaunched this way: every relaunch builds an owner's launch, which would run
    // the guest's conversation as the owner, with the owner's keys (core/guestPolicy.ts GUEST_HARNESS_REFUSAL).
    // On Windows the pane also belonged to the guest's own host, whose task may be gone.
    if (given.guest) return { error: GUEST_HARNESS_REFUSAL.error, detail: GUEST_HARNESS_REFUSAL.detail }
    // One the adoption held for its folder stays held for it (externalResume.ts): the start counts it with the rows held
    // for a folder, and a person's restart asks its folder with a call (heldLaunches.ts).
    if (externalResumePending(given.externalResume)) return {
      held: given.launch?.state === 'held' && given.launch.service === 'folder' ? 'folder' : 'search', holdScope: 'workspace',
      detail: given.launch?.state === 'held' ? given.launch.detail : 'Waiting to verify this external conversation.' }
    // Asked before anything else touches the folder: on Windows a synchronous call on a share whose computer does not
    // answer holds the whole core (lib/folderCheck.ts). Such a row waits alone, held for its folder, and a later held
    // pass asks again; the rest of the pass goes on.
    if (given.cwd) {
      const answer = await deps.checkFolder(given.cwd)
      if (!current()) return { cancelled: true }
      if (answer === 'not-answering') return { held: 'folder', detail: FOLDER_HELD, holdScope: 'workspace' }
      if (answer === 'missing') return { error: 'CWD_NOT_FOUND', detail: WORKSPACE_GONE }
    }
    const entry = given
    // A first launch the guard held is relaunched into its own held pane with the request that made it, read before
    // any service is asked; one that cannot be rebuilt did not start (lib/restoreAgents.ts firstLaunchRebuildable).
    const first = heldFirstLaunch(entry) ? firstLaunch(entry, deps.receipts) : {}
    if (!first) return { error: DID_NOT_START.error, detail: DID_NOT_START.detail }
    // Launched in the home its conversation is in, which a Claude Code started by hand has no word of in its row (#5751).
    // Nothing is done on it before the overrides below, which ask whether this restore is still current.
    const source = await inItsHome(entry, 'restore')
    // Held on its own ('workspace'), as for its work folder: one account folder away holds no other row's launch.
    if (source === 'not-answering') return { held: 'folder', detail: HOME_HELD, holdScope: 'workspace' }
    if (source === 'unknown') return { error: 'HOME_UNSUPPORTED', detail: unknownHome('resume') }
    const built = await deps.relaunchOverrides(entry, source, current)
    if (!current()) return { cancelled: true }
    if (!built.ok && built.error === 'AGENT_CHANGED') return { cancelled: true }
    if (!built.ok) return built.unavailable
      ? { held: built.unavailable, detail: built.detail, holdScope: built.holdScope }
      : { error: built.error, detail: built.detail }
    const permission = await deps.downgradedPermission(entry, built.overrides.native)
    if (!current()) return { cancelled: true }
    if (permission.nativeHold) return { held: 'native', detail: permission.nativeHold }
    if (built.overrides.native?.current() === false) return { held: 'native', detail: 'Waiting for fresh executable and hook evidence.' }
    // A move builds its launch while the engine still runs (hostMove/moveAgent.ts): the conversation may only be
    // prepared, and the row written, once that engine has stopped. The move runs this itself then, and relaunches with
    // these same overrides if it falls back, so nothing is asked of the grid or the Store again while the agent's input
    // is held.
    const preparation = async (waiting?: () => boolean) => {
      if (opts.resumeSessionId) await deps.prepareSessionResume(entry, () => current() && waiting?.() !== false)
      if (current()) deps.refreshGridWebSearch(entry.agentId, built.overrides)
    }
    // What the conversation ran (#6038). A move's launch, built while its engine still writes the file, asks nothing.
    let kept: RestartAnswer | null = null
    // These writes belong to the core. Neither a stopped conversation's transcript/tail nor a replacement binding's
    // grid may be changed by an old Store answer: the history is replaced only while this restore holds, and the grid
    // is written in the same turn as the check after it.
    if (prepare !== false) {
      if (opts.resumeSessionId) {
        try { await deps.prepareSessionResume(entry, current) } catch (error) {
          return { error: 'RESUME_PREPARATION_FAILED', detail: error instanceof Error ? error.message : String(error) }
        }
        if (!current()) return { cancelled: true }
        // The restore after a reboot is a restart (#6038): it passes what the conversation ran, whatever its account saves.
        // The ask is bounded by RESTART_WAIT_MS, and each row restores in a flight of its own (heldLaunches.ts).
        kept = await deps.askRunning(entry, built.overrides)
        if (!current()) return { cancelled: true }
      }
      deps.refreshGridWebSearch(entry.agentId, built.overrides)
    }
    // Windows refuses a batch-file engine whose arguments cmd.exe would read (lib/windows/launch.ts): this row fails
    // alone. Thrown, it ended the whole pass ("restore skipped") on every start.
    let launched: RestoreLaunch
    // The row's id goes with the launch: an engine whose sessions Harness names reopens the agent's own when it resumes
    // none (engineLaunch.ts `agentId`).
    const overrides = { ...built.overrides, extraArgs: keptArgs(entry.engine, built.overrides.extraArgs, kept) }
    try { launched = await deps.launch(entry, { ...opts, agentId: entry.agentId, ...first }, overrides, permission) } catch (error) {
      const { error: code, detail } = windowsLaunchRefusal(error)
      return { error: code, detail }
    }
    // The grid the row keeps is the launch's, with the saved API's endpoint as this build refreshed it. So is the home.
    launched = { ...launched, grid: launchedGrid(built.overrides.gridLaunchRecord?.override), ...homeFrom(entry, source, !opts.resumeSessionId) }
    return prepare === false ? { ...launched, deferred: { prepare: preparation, overrides: built.overrides, permission } } : launched
  }
}
