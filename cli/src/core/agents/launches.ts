/**
 * The requests that start an agent's process: `agent_create`, `agent_fork`, `agent_resume` and
 * `agent_restart`, and `agent_create_status`, which asks what became of one. A client that names its
 * request with a `creationId` gets a durable receipt (lib/agentCreationReceipt.ts): a transport retry
 * carrying the same id never starts a second process, and a lost answer can be asked for again. Such a
 * request is answered outside the connection's line, so a status check can pass a slow launch.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md), with the
 * receipts the socket used to hold.
 */
import { readdir, rmdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import type { BackendSocket } from '../../backendSocket.js'
import { WORKSPACES_OFF, type Asker, type WorkspacesPort } from '../api.js'
import { installedDsh } from '../../dsh/installed.js'
import { DSH_ID_RE, dshSupportedEngines } from '../../dsh/manifest.js'
import { homeIsAbsolute } from '../../engines/kit/homeAdoption.js'
import { folderTrust } from '../../engines/launchPrep.js'
import type { NativeLaunchResult, NativeLaunchSource } from '../../engines/nativeLaunch.js'
import * as opencodeLaunch from '../../engines/launchControl.js'
import { OPENCLAW_KEY, OPENCLAW_LOCAL } from '../../engines/openclaw/contract.js'
import { ENGINES, isTerminalEngine, type AgentEngine } from '../../engines/types.js'
import { parseLaunchArgs } from '../../lib/launchArgs.js'
import { AgentCreationReceiptError, creationFingerprint, validCreationId, type AgentCreationOutcome, type AgentCreationReceipts, type AgentCreationStatus, type CreationAuthority } from '../../lib/agentCreationReceipt.js'
import type { AgentFrame } from '../../lib/agentFrame.js'
import { engineLabel } from '../../lib/agentNames.js'
import {
  AGENT_NAME_RE, FirstPromptUnsupportedError, MAX_FIRST_PROMPT_CHARS, NamedAgentUnsupportedError, permissionModeApproves,
  permissionModeFlags, supportsFirstPrompt, supportsNamedAgent, unsupportedLaunchModelFlag,
} from '../../lib/engineLaunch.js'
import { parseGridLaunchOverride, type GridLaunchOverride } from '../../lib/gridLaunchWire.js'
import { parseLaunchModel } from '../../lib/launchModel.js'
import { errorKind } from '../../lib/log.js'
import { parseNewAgentModel, type NewAgentModel } from '../../lib/newAgentModel.js'
import { parseProjectFolder, prepareNewFolder, projectsRoot, ProjectFolderError, type ProjectFolder } from '../../lib/projectFolder.js'
import { checkFolderAgain } from '../../lib/folderCheck.js'
import { folderNotAnswering } from '../../lib/workspaceCheck.js'
import type { ScmLaunchRecord } from '../../scm/types.js'
import { parentAgentIdOf, type RegisteredSession } from '../../lib/registry.js'
import { buildHarnessSessionLabel } from '../../lib/harnessSessionLabel.js'
import type { LaunchAuthority, LaunchPreparation } from '../../lib/launchPreparation.js'
import { createPendingLaunches, type PreparedCreation } from './pendingLaunches.js'
import type { GuestCreate } from './guestCreate.js'
import { defaultHome, notAnswering, parseHomeAsk, real, type HomeAsk } from './restartHome.js'
import { accountHome } from '../../lib/accountHome.js'

/** Creates an agent (core/agents/create.ts). The orchestrator creates through the same one. */
export type CreateAgent = NonNullable<BackendSocket['onCreateAgent']>
/** Opens a NEW agent that starts with another one's whole history (core/agents/fork.ts); `level` says
 *  what it got: the engine's own fork, or a handoff message. */
export type ForkAgent = NonNullable<BackendSocket['onForkAgent']>
/** Stops an agent's live engine process and relaunches it in the SAME tmux pane, keeping the SAME
 *  agentId and (best-effort) resuming the same engine session. `resumed` says whether the relaunch
 *  actually resumed the prior conversation or had to fall back to a fresh one (core/agents/restart.ts). `launchArgs` are
 *  the owner's new launch words (an empty list clears them): the relaunch is built with them and saves them on the record
 *  only once the engine is back, so a refused or failed restart saves nothing. `ask`: the home to bring it back in, with the
 *  same conversation (core/agents/restartHome.ts). */
export type RestartAgent = (agentId: string, launchArgs?: string[], ask?: HomeAsk) => Promise<
  { ok: true; session: RegisteredSession; resumed: boolean }
  | { ok: false; error: string; detail?: string; reason?: string }
>
/** Resumes stopped work directly, or attaches if it is already running. Never replaces a live process
 *  and never falls back to a fresh conversation (core/agents/lifecycle.ts). */
export type ResumeAgent = (agentId: string, permissionMode?: string, launchArgs?: string[]) => ReturnType<RestartAgent>

export interface LaunchRequestDeps {
  /** The receipts of launches asked for with a `creationId`. */
  receipts: Pick<AgentCreationReceipts, 'run' | 'status' | 'createdLaunchModel' | 'creator' | 'has' | 'runIntent' | 'pendingIntents' | 'pendingIntent' | 'cancelIntent'>
  /** Each launch, read when a request comes in: null on a machine that cannot launch agents. */
  createAgent: () => CreateAgent | null
  prepareCreate?: (input: Parameters<CreateAgent>[0], authority: LaunchAuthority, context?: { local: boolean; creationId?: string }) => Promise<LaunchPreparation<Awaited<ReturnType<CreateAgent>>>>
  /** The engine itself made ready, installed first when it is missing (engines/prepareNativeLaunch.ts): what a new
   *  project waits for before its folder is made. */
  prepareEngine?: (engine: CreateInput['engine'], source: NativeLaunchSource, authority: Pick<CreationAuthority, 'id' | 'current'>) => Promise<NativeLaunchResult>
  forkAgent: () => ForkAgent | null
  resumeAgent: () => ResumeAgent | null
  restartAgent: () => RestartAgent | null
  byAgent: (agentId: string) => RegisteredSession | undefined
  /** A stopped agent's saved row (the stopped-agents store): a resume may bring it back with new launch words. */
  stoppedAgent: (agentId: string) => RegisteredSession | undefined
  /** An agent's frame, as the socket builds it for every reply. */
  toProject: (s: RegisteredSession) => Promise<AgentFrame>
  /** Where a new agent on a grid model sends its inference: the models service's to resolve, on this
   *  machine (core/api.ts `ModelsPort.launchTarget`). Null or a rejection holds a durable model request;
   *  resolving the semantic choice may renew service-owned credentials, but never dispatches a launch. */
  modelTarget: (selection: NewAgentModel) => Promise<GridLaunchOverride | null>
  /** A guest's New Harness, as the guest's own OS user (core/agents/guestCreate.ts); null where there is none. */
  guestCreate?: () => GuestCreate | null
  /** The home a create or a restart of [engine] launches in when this machine lists [home], else null (lib/claudeHomes.ts
   *  listedHomeOr, the rule a resume falls back to System default by): a Claude home as named, a Codex home as the real
   *  folder the list's check found. Absent, any Claude home is taken as named, and no Codex home is listed. */
  listedHomeOr?: (engine: 'claude' | 'codex', home: string) => string | null
  /** Whether a `claudeHome` this machine does not list names a folder of Harness's own `claude-profiles`, there or not
   *  (lib/claudeHomes.ts underHarnessProfiles): a create into one is refused, never started on System default. Absent,
   *  none does. */
  underHarnessProfiles?: (claudeHome: string) => boolean
  /** Workspaces, which make the folder a create asks git for (a clone, a worktree, the folder itself on another branch):
   *  the core runs no git. Null while they are off. */
  workspaces: () => WorkspacesPort | null
}

type Reply = (result: Record<string, unknown>) => void
type CreateInput = Parameters<CreateAgent>[0]

/** What a create says while workspaces cannot make its folder: held, as a launch waiting for a model is, and continued
 *  once they can. A restart of the edge host takes a few seconds; a create asked then waits for it rather than failing. */
const WORKSPACES_HOLD = { service: 'workspaces', detail: 'Waiting for Harness\'s workspaces service to make the project folder. This request is saved and will continue when it is available.' }
/** How long a create waits for workspaces: a restart takes seconds, and one that never comes (parked, switched off, a
 *  build from before that never says it makes folders) must not keep a create to start hours later, when nobody waits. */
export const WORKSPACES_WAIT_MS = 10 * 60_000
const CODEX_HOME_REFUSED = { error: 'INVALID_CODEX_HOME', detail: 'codexHome is not a Codex profile of this machine' }
const CLAUDE_HOME_REFUSED = { error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is not a Claude profile of this machine' }
const WORKSPACES_GONE = { state: 'failed' as const, error: 'SERVICE_UNAVAILABLE',
  detail: 'Could not make the project folder: Harness\'s workspaces service was not available for 10 minutes. Try again, or restart Harness.' }

export function createLaunchRequests({ receipts, createAgent, prepareCreate, prepareEngine, forkAgent, resumeAgent, restartAgent, byAgent, stoppedAgent, toProject, modelTarget, guestCreate, listedHomeOr, underHarnessProfiles, workspaces }: LaunchRequestDeps) {
  /** Since when each create has waited for workspaces, by its creation id: in memory, as its hold is retried in this
   *  core. An entry lasts only while its create waits: it goes when the create goes on, gives up or is cancelled. */
  const waitingSince = new Map<string, number>()
  /** A create's folder: asked for now (`go`), held while workspaces cannot make it, or refused once they were not there
   *  for WORKSPACES_WAIT_MS. Decided before the create's effect is claimed, so one held for them is never a failed launch. */
  const waitForFolder = (authority: Pick<CreationAuthority, 'id' | 'hold'>, projectFolder: ProjectFolder | null): 'go' | PreparedCreation => {
    const { id } = authority
    if (!projectFolder || projectFolder.source === 'new' || workspaces()?.ready()) { waitingSince.delete(id); return 'go' }
    const since = waitingSince.get(id)
    if (since !== undefined && Date.now() - since >= WORKSPACES_WAIT_MS) { waitingSince.delete(id); return async () => WORKSPACES_GONE }
    if (since === undefined) waitingSince.set(id, Date.now())
    authority.hold(WORKSPACES_HOLD)
    return null
  }
  const validateInstalled = async (input: CreateInput, known?: ReturnType<typeof installedDsh>): Promise<{ error: string; detail: string } | null> => {
    if (input.dsh) {
      const installed = known ?? installedDsh(input.dsh)
      if (!installed) return { error: 'INVALID_DSH', detail: `${input.dsh} is not installed on this machine` }
      if (installed.manifest.kind === 'viewer') return { error: 'INVALID_DSH', detail: `${input.dsh} is a viewer package, not an agent` }
      if (!dshSupportedEngines(installed.manifest).includes(input.engine)) return { error: 'INVALID_DSH',
        detail: `${input.dsh} supports ${dshSupportedEngines(installed.manifest).join(', ')}; ${input.engine} is not compatible` }
    }
    if (input.agent && !supportsNamedAgent(input.engine, input.engine === 'opencode' ? await opencodeLaunch.opencodeMajorVersion() : null)) {
      return { error: 'AGENT_UNSUPPORTED', detail: new NamedAgentUnsupportedError(input.engine).message }
    }
    return null
  }

  const executeCreate = async (input: CreateInput, projectFolder: ProjectFolder | null, local: boolean, invoke: CreateAgent, validated = false): Promise<AgentCreationOutcome> => {
    if (!validated) {
      const refusal = await validateInstalled(input)
      if (refusal) return { state: 'failed', ...refusal }
    }
    const { dsh, resumeSessionId } = input
    let preparedFolder: string | undefined
    /** A new project's folder, which this made empty: removed again if nothing starts in it. */
    let made: string | undefined
    let scmLaunchRecord: ScmLaunchRecord | null = null
    /** The SSH alias a clone got in through, which the apps tell the person: it is the account later pushes go as. */
    let clonedVia: { alias: string } | undefined
    if (projectFolder?.source === 'new') {
      try { made = preparedFolder = await prepareNewFolder(projectFolder, { label: (dsh ? installedDsh(dsh)?.manifest.name : null) ?? engineLabel(input.engine) }) }
      catch (error) {
        return { state: 'failed', error: error instanceof ProjectFolderError ? error.code : 'PROJECT_PREPARATION_FAILED',
          detail: error instanceof ProjectFolderError ? error.message : 'Could not prepare the project folder.',
          // The folder a typed name found already there: the apps offer to start in it, and `harness new` names it.
          ...(error instanceof ProjectFolderError && error.folder ? { existingFolder: error.folder } : {}) }
      }
    } else if (projectFolder) {
      // Git's work, in the edge host (services/workspaces.ts). The person's own start may try every way this computer
      // reaches GitHub.
      const prepared = await (workspaces() ?? WORKSPACES_OFF).prepareFolder(projectFolder, { cloneFallback: true })
      if (!prepared.ok) {
        return { state: 'failed', error: prepared.error, detail: prepared.detail,
          // GitHub refused every way in: the apps say "No access" in their own words rather than git's.
          ...(prepared.access ? { access: prepared.access } : {}) }
      }
      preparedFolder = prepared.cwd
      scmLaunchRecord = prepared.scmLaunchRecord ?? null
      if (prepared.clonedVia) clonedVia = prepared.clonedVia
    }
    if (projectFolder && preparedFolder) {
      // Only a folder this daemon just made EMPTY is one the engine need not ask about. A clone or
      // the person's own repo is theirs to answer for (engines/kit/folderTrust.ts); a worktree gets only
      // the answer its source repo already has, and only where Harness makes worktrees: the folder is workspaces'
      // word, and a trust recorded above anything else would cover every repository under it. `branch` IS the
      // source folder: nothing to record.
      try {
        // A Codex agent on its own profile reads its trust from that profile's config.toml, not ~/.codex.
        const engineTrust = folderTrust(input.engine, input.codexHome ?? input.claudeHome ?? null)
        if (engineTrust && (projectFolder.source === 'new'
          || (projectFolder.source === 'worktree' && preparedFolder.startsWith(join(projectsRoot(), 'worktrees') + sep)
            && engineTrust.trusts(projectFolder.gitSource)))) {
          engineTrust.record(preparedFolder)
        }
      } catch (error) { console.warn(`[agent] pre-trust skipped · ${input.engine} · ${errorKind(error)}`) }
    } else if (!dsh && !resumeSessionId && local && dirname(input.cwd) === projectsRoot()) {
      // On the LOCAL machine the desktop makes a new workspace ITSELF and sends the path as a plain
      // cwd, so `projectFolder` above never sees it. Such a folder is empty and is trusted the way a
      // `new` project is — but only on evidence, and only where those workspaces live:
      //
      //   · directly inside the projects root, which is the one folder the app and this daemon
      //     create workspaces in. Claude Code's trust INHERITS downward, so recording it for a
      //     folder the person merely browsed to — an empty `~/code`, or a home with nothing in it —
      //     would silently cover every repo cloned under it later: OH-14 again by another door.
      //   · empty as read from disk, never on the client's word. A clone, a worktree or the
      //     person's own repo has content, so it stays the engine's question (engines/kit/folderTrust.ts).
      //   · from a LOCAL frame. agent_create is not backend-only, so a relayed peer would otherwise
      //     name an empty path on this host and have it trusted.
      //
      // DSH trust is decided in cli.ts, where the template count is known; leave that to it.
      //
      // Its computer asked first: on a share that does not answer, the look inside held the request ~43 s on Windows.
      const refused = await folderNotAnswering(input.cwd)
      if (refused) return { state: 'failed', error: refused.error, detail: refused.detail }
      try {
        const empty = await readdir(input.cwd).then((names) => names.length === 0, () => false)
        if (empty) folderTrust(input.engine, input.codexHome ?? input.claudeHome ?? null)?.record(input.cwd)
      } catch (error) { console.warn(`[agent] pre-trust skipped · ${input.engine} · ${errorKind(error)}`) }
    }
    const result = await invoke(preparedFolder ? { ...input, cwd: preparedFolder, scmLaunchRecord } : input)
    if (result.ok) return { state: 'created', agentId: result.session.agentId, ...(clonedVia ? { clonedVia } : {}) }
    // tmux may have executed before a timeout; registration cleanup is best-effort.
    // Neither can prove that no process started, so never encourage another launch.
    if (result.error === 'SPAWN_FAILED' || result.error === 'REGISTRATION_FAILED') return { state: 'unconfirmed' }
    // A new project's folder that nothing started in goes again while it is still empty: left, it made the same
    // `harness new codex scratch1` refuse its own name ("already exists", a fresh Ubuntu VM, 2026-10-12). rmdir
    // removes only an empty folder, so anything put there meanwhile stays, and the folder is then reported.
    if (made && await rmdir(made).then(() => true, () => false)) preparedFolder = undefined
    return { state: 'failed', error: result.error, ...(preparedFolder ? { preparedFolder } : {}), ...(result.detail ? { detail: result.detail.slice(0, 2000) } : {}) }
  }

  /** System default's own home as the login shell spells it, when [home], whose drive answered, is that folder; else null.
   *  Moved by the login shell (CODEX_HOME, CLAUDE_CONFIG_DIR), it is no account's, so it is never listed, and a create naming
   *  it stays there (as a restart does, restartHome.ts). By the shell's text, never a link's: Claude Code keys its sign-in
   *  to that text. */
  const defaultSpelling = async (engine: 'claude' | 'codex', home: string): Promise<string | null> => {
    const at = real(home), standard = at === null ? null : await defaultHome(engine)
    return standard !== null && !await folderNotAnswering(standard) && real(standard) === at ? standard : null
  }
  /** The Codex home a create launches in, by who asked: anyone but the owner's app in the folder this machine lists it as,
   *  or System default's own by the shell's spelling, else System default (null); the owner's app in any folder that is
   *  there, else System default, and one on a drive that does not answer as named. `not-answering` for anyone else's on a
   *  drive that does not answer: the list's look is synchronous, so its drive is asked first. Each fallback says so in a
   *  line that names no folder. */
  const codexHomeFor = async (codexHome: string, ownerApp: boolean): Promise<string | null | 'not-answering'> => {
    if (!ownerApp) {
      if (await folderNotAnswering(codexHome)) return 'not-answering'
      const standard = await defaultSpelling('codex', codexHome)
      if (standard !== null) return standard
      const listed = listedHomeOr?.('codex', codexHome) ?? null
      if (!listed) console.log('[launch] codex home not listed · System default')
      return listed
    }
    // One look, bounded where a drive may not answer (lib/folderCheck.ts).
    if (await checkFolderAgain(codexHome) !== 'missing') return codexHome
    console.log('[launch] codex home not there · System default')
    return null
  }
  /** The Claude Code home a create launches in, whoever asked: one this machine lists, or System default's own by the
   *  shell's spelling, else System default (null), said in a line that names no folder. `refused` for one under Harness's
   *  own `claude-profiles`, there or not: an old Desktop's "Add Claude account" names one and creates an agent in it to
   *  `/login`, which on System default would replace System default's sign-in (#5896). `refused` too for one on a drive
   *  that does not answer, as Codex's is: the list's look is synchronous, so its drive is asked first. */
  const claudeHomeFor = async (claudeHome: string): Promise<string | null | 'refused'> => {
    if (!listedHomeOr) return claudeHome
    if (await folderNotAnswering(claudeHome)) return 'refused'
    const standard = await defaultSpelling('claude', claudeHome)
    if (standard !== null) return standard
    const listed = listedHomeOr('claude', claudeHome)
    if (listed !== null) return listed
    if (underHarnessProfiles?.(claudeHome)) return 'refused'
    console.log('[launch] claude home not listed · System default')
    return null
  }
  /** A held create's homes, asked again as it launches, by the create's own rules: Remove may have taken one off its list,
   *  and deleted it, while the create waited (#5896), and a core from before saved one that today's refuses. The refusal a
   *  create gets, else null. */
  const homesAgain = async (input: CreateInput, ownerApp: boolean): Promise<{ error: string; detail: string } | null> => {
    if (input.claudeHome) {
      const found = await claudeHomeFor(input.claudeHome)
      if (found === 'refused') return CLAUDE_HOME_REFUSED
      if (found === null) delete input.claudeHome
    }
    if (!input.codexHome) return null
    const found = await codexHomeFor(input.codexHome, ownerApp)
    if (found === 'not-answering') return CODEX_HOME_REFUSED
    input.codexHome = found
    return null
  }
  const refused = (ready: { error: string; detail?: string }) => async (): Promise<AgentCreationOutcome> =>
    ({ state: 'failed', error: ready.error, ...(ready.detail ? { detail: ready.detail.slice(0, 2000) } : {}) })

  const modelHold = { service: 'models', detail: 'Waiting for the selected model. This request is saved and will continue when it is available.' }
  const launchHold = { service: 'launch', detail: 'Waiting for launch preparation. This request is saved and will continue when its dependencies are available.' }
  const pending = createPendingLaunches({ receipts, prepare: async (saved, authority) => {
    if (saved.kind === 'native-create-v1') {
      if (!prepareCreate || typeof saved.local !== 'boolean' || !saved.input || typeof saved.input !== 'object'
        || typeof saved.label !== 'string' || !/^harness-[a-z0-9-]+$/.test(saved.label)) return null
      const input = structuredClone(saved.input) as CreateInput
      const projectFolder = (saved.projectFolder ?? null) as ProjectFolder | null
      if (!ENGINES.includes(input.engine) || typeof input.cwd !== 'string' || input.resumeSessionId
        || (projectFolder !== null && typeof projectFolder.source !== 'string')) return null
      const { local, label } = saved
      // The intent's id goes on the row, where a launch the guard held reads its first task back from this receipt.
      const creationId = authority.id
      if (saved.selection) {
        authority.hold(modelHold)
        const target = await modelTarget(saved.selection as NewAgentModel)
        if (!authority.current()) return null
        if (!target) { authority.hold(modelHold); return null }
        input.grid = target
        authority.hold(launchHold)
      }
      const refusal = await homesAgain(input, saved.ownerApp === true)
      if (refusal) return refused(refusal)
      // An engine Harness is installing for this launch holds it under `install`, which `harness new` waits longer
      // for than any other hold (lib/newCommand.ts): installs take a minute on a fresh computer.
      const held = (ready: { installing?: boolean; unavailable?: string; detail?: string }) =>
        authority.hold({ service: ready.installing ? 'install' : ready.unavailable!, detail: ready.detail ?? 'Waiting for launch preparation.' })
      if (projectFolder) {
        // A new project waits for its engine before its folder is made, so a launch still waiting for an install leaves
        // nothing behind when it is cancelled or the install fails. It used to be refused at once, folder made, saying
        // "the saved launch continues after installation" of a launch that was over (a fresh Ubuntu VM, 2026-10-12).
        // The folder, the engine's final preparation and the launch are then one claimed effect, as they always were
        // for a project: a refusal there is its outcome, never a hold.
        const engine = prepareEngine ? await prepareEngine(input.engine, input, authority) : null
        if (!authority.current()) return null
        if (engine && !engine.ok) {
          if (engine.refusal) return refused({ error: engine.refusal, detail: engine.detail })
          held(engine); return null
        }
        const folder = waitForFolder(authority, projectFolder)
        if (folder !== 'go') return folder
        const invoke: CreateAgent = async (prepared) => {
          const ready = await prepareCreate(prepared, { ...authority, label }, { local, creationId })
          return ready.ok ? ready.dispatch() : { ok: false, error: ready.error, ...(ready.detail ? { detail: ready.detail } : {}) }
        }
        return () => executeCreate(input, projectFolder, local, invoke)
      }
      const ready = await prepareCreate(input, { ...authority, label }, { local, creationId })
      if (!authority.current()) return null
      if (!ready.ok) {
        if (ready.unavailable) { held(ready); return null }
        return refused(ready)
      }
      return async () => {
        if (!authority.current()) return { state: 'unconfirmed' }
        // All preparation, including local workspace trust, precedes the claim.
        // A trust write here would invalidate Codex's final config proof.
        const result = await ready.dispatch()
        if (result.ok) return { state: 'created', agentId: result.session.agentId }
        // Dispatch's outcome is uncertain once its exclusive claim is durable.
        // In particular, a stale guard must never reopen that claim for replay.
        return { state: 'unconfirmed' }
      }
    }
    // A future intent kind cannot be interpreted as this one. Keep unknown or
    // damaged requests held instead of guessing at their launch choices.
    if (saved.kind !== 'model-create-v1' || typeof saved.local !== 'boolean'
      || !saved.input || typeof saved.input !== 'object' || !saved.selection || typeof saved.selection !== 'object') return null
    const input = structuredClone(saved.input) as CreateInput
    const selection = saved.selection as NewAgentModel
    if (!ENGINES.includes(input.engine) || typeof input.cwd !== 'string' || input.resumeSessionId
      || input.grid !== null || typeof selection.model !== 'string' || typeof selection.grid !== 'string') return null
    const invoke = createAgent()
    if (!invoke) return null
    const target = await modelTarget(selection)
    if (!target) return null
    input.grid = target
    const refusal = await homesAgain(input, saved.ownerApp === true)
    if (refusal) return refused(refusal)
    const projectFolder = (saved.projectFolder ?? null) as ProjectFolder | null
    const folder = waitForFolder(authority, projectFolder)
    if (folder !== 'go') return folder
    return () => executeCreate(input, projectFolder, saved.local as boolean, invoke)
  } })

  /** Recover by stable runtime identity; a deleted agent must never become a fresh launch. */
  const creationStatusPayload = async (status: AgentCreationStatus): Promise<Record<string, unknown>> => {
    if (status.state === 'created') {
      const session = byAgent(status.agentId)
      return session
        ? { state: 'created', agent: await toProject(session), ...(status.level ? { level: status.level } : {}), ...(status.resumed !== undefined ? { resumed: status.resumed } : {}),
          ...(status.clonedVia ? { clonedVia: status.clonedVia } : {}) }
        : { state: 'unavailable', createdAgentId: status.agentId }
    }
    // A recorded refusal is a completed outcome. Keep it separate from transport/dispatch errors
    // so clients can distinguish "safe to correct the choices" from "outcome still unknown".
    if (status.state === 'failed') {
      return { state: 'failed', ...(status.preparedFolder ? { preparedFolder: status.preparedFolder } : {}), failure: { code: status.error,
        ...(status.reason ? { reason: status.reason } : {}), ...(status.detail ? { detail: status.detail } : {}),
        ...(status.existingFolder ? { existingFolder: status.existingFolder } : {}), ...(status.access ? { access: status.access } : {}) } }
    }
    return status
  }

  /** A guest sees only its own creations. For anyone else's id it hears what an unknown id gets, so the
   *  answer does not tell whether the id exists. The owner administers the machine and sees them all. */
  const hiddenFrom = (asker: Pick<Asker, 'local' | 'guest'>, creationId: string): boolean => {
    if (asker.guest === undefined) return false
    // Damaged evidence for this id is hidden the same way; the guest's own retry still meets it in `run`.
    try { return receipts.creator(creationId) !== asker.guest }
    catch (error) { if (error instanceof AgentCreationReceiptError) return true; throw error }
  }

  /** Answers `agent_create_status`: what became of the launch a `creationId` names. */
  const createStatus = async (payload: Record<string, unknown>, asker: Pick<Asker, 'local' | 'guest'>, reply: Reply): Promise<void> => {
    const creationId = payload.creationId
    if (!validCreationId(creationId)) { reply({ error: 'INVALID_CREATION_ID' }); return }
    try {
      if (hiddenFrom(asker, creationId)) { reply({ creationId, state: 'missing' }); return }
      const status = receipts.status(creationId)
      const launchModel = status.state === 'created' ? receipts.createdLaunchModel(creationId) : null
      reply({ creationId, ...await creationStatusPayload(status), ...(launchModel ? { launchModel } : {}) })
    } catch (error) {
      // The reason travels with the code, so the asker can say why the start waits (task #3861).
      reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL', ...error instanceof AgentCreationReceiptError && error.detail ? { detail: error.detail } : {} })
    }
  }

  /** A guest's `agent_create`: its own launch, never the owner's (core/agents/guestCreate.ts). A `creationId` keeps a
   *  receipt as the owner's launches do, so a status check or a retry finds the same harness. */
  const createForGuest = async (payload: Record<string, unknown>, guest: string, reply: Reply): Promise<void> => {
    const launch = guestCreate?.()
    if (!launch) { reply({ error: 'GUEST_NOT_ALLOWED' }); return }
    const creationId = payload.creationId
    if (creationId !== undefined && !validCreationId(creationId)) { reply({ error: 'INVALID_CREATION_ID' }); return }
    if (creationId === undefined) {
      const result = await launch(payload, guest)
      reply(result.ok ? { agent: await toProject(result.session) } : { error: result.error, ...(result.detail ? { detail: result.detail } : {}) })
      return
    }
    try {
      const fingerprint = creationFingerprint({ guest, engine: payload.engine, name: payload.name })
      void receipts.run(creationId, fingerprint, async () => {
        const result = await launch(payload, guest)
        return result.ok ? { state: 'created', agentId: result.session.agentId }
          : { state: 'failed', error: result.error, ...(result.detail ? { detail: result.detail } : {}) }
      }, guest).then(async (status) => {
        reply({ creationId, ...await creationStatusPayload(status) })
      }).catch(() => reply({ error: 'INTERNAL' }))
    } catch (error) {
      reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL' })
    }
  }

  /** Answers `agent_create`. `asker.local` says the frame came from this machine; `asker.guest`, that a guest
   *  of a machine shared with them asks (core/guestPolicy.ts); `asker.ownerApp`, as `relaunch`'s, that the owner's own
   *  app does. */
  const create = async (payload: Record<string, unknown>, asker: Pick<Asker, 'local' | 'guest'> & { ownerApp?: boolean }, reply: Reply): Promise<void> => {
    if (asker.guest !== undefined) { await createForGuest(payload, asker.guest, reply); return }
    const engine = payload.engine as AgentEngine | undefined
    const cwd = payload.cwd
    if (typeof engine !== 'string' || !ENGINES.includes(engine)) { reply({ error: 'INVALID_ENGINE' }); return }
    let projectFolder
    try { projectFolder = parseProjectFolder(payload) }
    catch (error) {
      reply(error instanceof ProjectFolderError
        ? { error: error.code, detail: error.message }
        : { error: 'INVALID_PROJECT_SOURCE' }); return
    }
    // A terminal opens where a terminal app would — the home directory — when the client names
    // no folder; every other engine works IN a folder and must be told which.
    const terminal = isTerminalEngine(engine)
    if (terminal && projectFolder) { reply({ error: 'INVALID_PROJECT_SOURCE', detail: 'a terminal opens in a folder, it does not prepare one' }); return }
    if (!projectFolder && !(terminal && cwd === undefined) && (typeof cwd !== 'string' || !isAbsolute(cwd))) { reply({ error: 'INVALID_CWD' }); return }
    const onCreateAgent = createAgent()
    if (!onCreateAgent) { reply({ error: 'UNSUPPORTED_ON_REMOTE' }); return }
    const creationId = payload.creationId
    if (creationId !== undefined && !validCreationId(creationId)) {
      reply({ error: 'INVALID_CREATION_ID' }); return
    }
    if (projectFolder && (!validCreationId(creationId) || cwd !== undefined)) {
      reply({ error: 'INVALID_PROJECT_SOURCE' }); return
    }
    // Absent is the ordinary case and stays indistinguishable from a client that predates grids;
    // present-but-malformed is refused here rather than half-applied at launch, because an agent
    // that quietly ran on the engine's own login would look like it worked.
    const model = parseNewAgentModel(engine, payload)
    if (model.state === 'invalid') { reply({ error: 'INVALID_GRID', detail: model.detail }); return }
    const grid = parseGridLaunchOverride(payload.grid)
    if (grid.state === 'invalid') { reply({ error: 'INVALID_GRID', detail: grid.reason }); return }
    if (terminal && grid.state === 'ok') { reply({ error: 'INVALID_GRID', detail: 'a terminal has no engine to point at a grid' }); return }
    // A model and effort for this session alone, as flags (lib/launchModel.ts). Refused, never ignored: a daemon that
    // dropped them would start the agent on the engine's own model and look like it worked, so a caller that gets
    // LAUNCH_MODEL_UNSUPPORTED switches the model after the start instead. A grid picks its own model.
    const launchModel = parseLaunchModel(engine, payload)
    if (launchModel.state === 'invalid') { reply({ error: 'INVALID_LAUNCH_MODEL', detail: launchModel.detail }); return }
    if (launchModel.state === 'unsupported') { reply({ error: 'LAUNCH_MODEL_UNSUPPORTED', detail: launchModel.detail }); return }
    if (launchModel.state === 'ok' && (grid.state === 'ok' || model.state === 'ok')) {
      reply({ error: 'INVALID_LAUNCH_MODEL', detail: 'a grid chooses its own model' }); return
    }
    // A Claude Code too old for the flags would print its help in the new pane. Refused here, before any receipt, so the
    // caller creates the agent without them and switches the model afterwards, as it did before the flags.
    if (launchModel.state === 'ok') {
      const missing = await unsupportedLaunchModelFlag(engine, launchModel.launchModel)
      if (missing) { reply({ error: 'LAUNCH_MODEL_UNSUPPORTED', detail: `The ${engine} on this machine does not support ${missing}; update ${engine} to launch it with a model.` }); return }
    }
    // Checked here whatever the client checked (`Agent._safeCodexHome` in the desktop app), because a client's own check is
    // not a guarantee about what arrives on the wire. Absolute as this platform spells it: on Windows a drive-letter path,
    // which a leading-'/' check refused, so a linked profile's agent ran on the default account (#4183).
    const rawCodexHome = typeof payload.codexHome === 'string' ? payload.codexHome : null
    let codexHome = rawCodexHome && homeIsAbsolute(rawCodexHome) && rawCodexHome.length <= 4096
      && !/[\x00-\x1f\x7f]/.test(rawCodexHome)
      ? rawCodexHome
      : null
    if (codexHome && (engine !== 'codex' || grid.state === 'ok')) {
      reply({ error: 'INVALID_CODEX_HOME', detail: 'codexHome is only valid for codex, without a grid' })
      return
    }
    // A home's settings run commands as the owner, so only the owner's own app may name one this machine does not list, any
    // folder that is there. Anyone else's not listed starts on System default, as an agent on a home no longer listed does
    // at a resume (lib/claudeHomes.ts listedHomeOr, #5895): a removed account's folder is no home (#5896), nor the owner's
    // app's that is gone. One that is no plain path, or anyone else's on a drive that does not answer, is refused, never
    // dropped (codexHomeFor).
    if (!asker.ownerApp && payload.codexHome !== undefined && payload.codexHome !== null && !codexHome) { reply(CODEX_HOME_REFUSED); return }
    if (codexHome) {
      const found = await codexHomeFor(codexHome, !!asker.ownerApp)
      if (found === 'not-answering') { reply(CODEX_HOME_REFUSED); return }
      codexHome = found
    }
    // Claude profiles (CLAUDE_CONFIG_DIR) follow the same rule: Claude only, without a grid.
    const rawClaudeHome = typeof payload.claudeHome === 'string' ? payload.claudeHome : null
    let claudeHome = rawClaudeHome && homeIsAbsolute(rawClaudeHome) && rawClaudeHome.length <= 4096
      && !/[\x00-\x1f\x7f]/.test(rawClaudeHome)
      ? rawClaudeHome
      : null
    if (claudeHome && (engine !== 'claude' || grid.state === 'ok')) {
      reply({ error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is only valid for claude, without a grid' })
      return
    }
    // One this machine does not list starts on System default, whoever asks, as Codex's does, but for one under Harness's own
    // `claude-profiles` or on a drive that does not answer (claudeHomeFor).
    if (claudeHome) {
      const found = await claudeHomeFor(claudeHome)
      if (found === 'refused') { reply(CLAUDE_HOME_REFUSED); return }
      claudeHome = found
    }
    // OpenClaw's own state folder for this run (`harness new --local`). Refused, never dropped as a bad codexHome is: a run
    // dropped onto the shared state folder would look like it worked.
    let openclawLocal: string | null = null
    if (payload.openclawLocal !== undefined && payload.openclawLocal !== null) {
      const raw = payload.openclawLocal
      if (engine !== 'openclaw') { reply({ error: 'INVALID_LOCAL_FOLDER', detail: OPENCLAW_LOCAL.notOpenclaw }); return }
      if (typeof raw !== 'string' || !homeIsAbsolute(raw) || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)
        || !await stat(raw).then(info => info.isDirectory(), () => false)) {
        reply({ error: 'INVALID_LOCAL_FOLDER', detail: OPENCLAW_LOCAL.notFolder(String(raw)) }); return
      }
      openclawLocal = raw
    }
    // A DSH is refused, never approximated: an agent created as its plain base engine would look
    // like it worked and have none of the skills the user picked the tile for.
    let dsh: string | null = null
    let installed: ReturnType<typeof installedDsh>
    if (payload.dsh !== undefined && payload.dsh !== null) {
      if (typeof payload.dsh !== 'string' || !DSH_ID_RE.test(payload.dsh)) {
        reply({ error: 'INVALID_DSH', detail: 'dsh must be an owner/name id' }); return
      }
      installed = installedDsh(payload.dsh)
      // Formerly-named packages used their canonical ID in both launch input
      // and v1 fingerprints. Resolve aliases without refusing a known receipt
      // merely because the package is no longer installed.
      dsh = installed?.id ?? payload.dsh
    }
    // A first prompt is refused BEFORE any pane exists: an engine with no way to take one would
    // otherwise open on an empty input and look like the person's request had been heard. The
    // length bound is a first message's, not a document's. The text itself is never logged.
    let prompt: string | null = null
    if (payload.prompt !== undefined && payload.prompt !== null) {
      if (typeof payload.prompt !== 'string') { reply({ error: 'INVALID_PROMPT', detail: 'prompt must be a string' }); return }
      const trimmed = payload.prompt.trim()
      if (trimmed.length > MAX_FIRST_PROMPT_CHARS) {
        reply({ error: 'PROMPT_TOO_LONG', detail: `prompt is longer than ${MAX_FIRST_PROMPT_CHARS} characters` }); return
      }
      if (trimmed && !supportsFirstPrompt(engine)) {
        reply({ error: 'PROMPT_UNSUPPORTED', detail: new FirstPromptUnsupportedError(engine).message }); return
      }
      prompt = trimmed || null
    }
    // Blank is "number it", the same as absent — a client that sends an empty field is not
    // asking for an agent with no name.
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : null
    // The engine's named agent is refused BEFORE any pane exists, like the prompt: an engine with
    // no way to open as one would otherwise come up as a general session under that agent's
    // name. The shape is an identifier the engine looks a file up by — never a path.
    let agent: string | null = null
    if (payload.agent !== undefined && payload.agent !== null) {
      if (typeof payload.agent !== 'string' || !AGENT_NAME_RE.test(payload.agent)) {
        reply({ error: 'INVALID_AGENT', detail: 'agent must be 1-64 letters, digits, `-` or `_`' }); return
      }
      agent = payload.agent
    }
    // A permission mode picked in New Harness. A client that predates the choice sends only
    // `bypassPermission`; one that sends a mode this engine does not have is refused rather than
    // quietly launched in some other mode.
    let permissionMode: string | null = null
    if (payload.permissionMode !== undefined && payload.permissionMode !== null) {
      if (typeof payload.permissionMode !== 'string' || !permissionModeFlags(engine, payload.permissionMode)) {
        reply({ error: 'INVALID_PERMISSION_MODE', detail: `${engine} has no permission mode ${JSON.stringify(payload.permissionMode)}` }); return
      }
      permissionMode = payload.permissionMode
    }
    // Opening a conversation Harness did not start: the engine resumes it, as it was. Nothing a new
    // conversation is created with applies to it.
    let resumeSessionId: string | null = null
    if (payload.resumeSessionId !== undefined && payload.resumeSessionId !== null) {
      // Engines' ids: uuids, `ses_…` (OpenCode, Kilo), `20260927_101500_ab12cd` (Hermes), slugs
      // (Devin), Pi's custom ids with dots, OpenClaw's `agent:<id>:<key>`. One word, never a path.
      const sessionId = payload.resumeSessionId
      if (typeof sessionId !== 'string' || !(/^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/.test(sessionId) || engine === 'openclaw' && OPENCLAW_KEY.test(sessionId))) {
        reply({ error: 'INVALID_SESSION', detail: 'resumeSessionId must be a session id' }); return
      }
      if (terminal || projectFolder || grid.state === 'ok' || model.state === 'ok' || launchModel.state === 'ok' || dsh || prompt || agent || openclawLocal) {
        reply({ error: 'INVALID_SESSION', detail: 'a resumed conversation takes no new folder, grid, harness, prompt or agent' }); return
      }
      resumeSessionId = sessionId
    }
    let takeOver: 'idle' | 'now' | 'wait' | null = null
    if (payload.takeOver !== undefined && payload.takeOver !== null) {
      if (!resumeSessionId || (payload.takeOver !== 'idle' && payload.takeOver !== 'now' && payload.takeOver !== 'wait')) {
        reply({ error: 'INVALID_SESSION', detail: 'takeOver is idle, now or wait, with a resumeSessionId' }); return
      }
      takeOver = payload.takeOver
    }
    // Another agent started it (`harness new` from its pane, agentClient/commands.ts `agentOrigin`): its pull requests
    // say so (lib/agentAttribution.ts). Refused, not ignored, when it is anything else: absent is the person.
    if (payload.startedBy !== undefined && payload.startedBy !== null && payload.startedBy !== 'agent') {
      reply({ error: 'INVALID_STARTED_BY', detail: 'startedBy is agent, or absent for the person' }); return
    }
    // Which harness here that agent is (`harness new` or `harness_start` from its pane): the windows open the new one
    // beside it and say who started it. Only with `startedBy: 'agent'`, and only an agent id; one this machine does not
    // know is left out rather than refused, so a harness that just closed does not stop its child from starting.
    let parentAgentId: string | null = null
    if (payload.parentAgentId !== undefined && payload.parentAgentId !== null) {
      parentAgentId = payload.startedBy === 'agent' ? parentAgentIdOf(payload.parentAgentId) : null
      if (!parentAgentId) { reply({ error: 'INVALID_STARTED_BY', detail: 'parentAgentId is the agent id of the harness that started it, with startedBy agent' }); return }
      if (!byAgent(parentAgentId)) parentAgentId = null
    }
    const input: Parameters<CreateAgent>[0] = {
      engine,
      cwd: typeof cwd === 'string' ? cwd : terminal ? accountHome() : '',
      // On unless a client says otherwise: a harness works without stopping to ask for each command.
      bypassPermission: permissionMode ? permissionModeApproves(permissionMode) : payload.bypassPermission !== false,
      permissionMode,
      grid: grid.state === 'ok' ? grid.override : null,
      codexHome,
      dsh,
      prompt,
      name,
      agent,
      resumeSessionId,
      takeOver,
      // Only when set: a person's create keeps the fingerprint its receipt was recorded with before the field.
      ...(claudeHome ? { claudeHome } : {}),
      ...(openclawLocal ? { openclawLocal } : {}),
      ...(payload.startedBy === 'agent' ? { startedBy: 'agent' as const } : {}),
      ...(launchModel.state === 'ok' ? { launchModel: launchModel.launchModel } : {}),
      ...(parentAgentId ? { parentAgentId } : {}),
      // A Desktop from before Browser left New agent still sends its checkbox (`browser: true`): its Browser is on, and
      // the browser starts once the agent runs. Delete on or after 2026-12-18.
      ...(payload.browser === true ? { browser: true } : {}),
    }
    const fingerprintInput = model.state === 'ok' ? { ...input, modelSelection: model.selection } : input
    if (creationId !== undefined) {
      // Reserve before spawning. A transport retry carries the SAME creationId; a deliberate
      // New agent action carries a new one. Detach so a status check can pass a slow create
      // on this connection, just as engines_probe is detached above.
      const create = onCreateAgent
      try {
        const fingerprint = creationFingerprint(projectFolder ? { ...fingerprintInput, projectFolder } : fingerprintInput)
        // A new project too, which waits for its engine as any other create does (above).
        const durableNative = !!prepareCreate && !resumeSessionId
        // Who asked, for the homes asked again as a held create launches (homesAgain). One saved without it is anyone's.
        const ownerApp = asker.ownerApp ? { ownerApp: true } : {}
        // A new project is refused at once for a harness or named agent it cannot have, as it always was, rather than
        // after its engine is installed and its folder made.
        if ((!durableNative || projectFolder) && model.state !== 'ok' && !receipts.has(creationId, fingerprint)) {
          const refusal = await validateInstalled(input, installed)
          if (refusal) { reply(refusal); return }
        }
        const operation = durableNative
          ? pending.start(creationId, fingerprint, { kind: 'native-create-v1', input, ...(projectFolder ? { projectFolder } : {}),
            selection: model.state === 'ok' ? model.selection : null, label: buildHarnessSessionLabel(engine), local: asker.local, ...ownerApp }, model.state === 'ok' ? modelHold : launchHold)
          : model.state === 'ok'
          ? pending.start(creationId, fingerprint, { kind: 'model-create-v1', input, selection: model.selection, projectFolder, local: asker.local, ...ownerApp }, modelHold)
          : receipts.run(creationId, fingerprint, () => executeCreate(input, projectFolder, asker.local, create, true))
        void operation.then(async (status) => {
          reply({ creationId, ...await creationStatusPayload(status) })
        }).catch(() => reply({ error: 'INTERNAL' }))
      } catch (error) {
        reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL' })
      }
      return
    }
    // Clients predating receipts retain their existing response shape.
    const refusal = await validateInstalled(input, installed)
    if (refusal) { reply(refusal); return }
    if (model.state === 'ok') {
      const target = await modelTarget(model.selection).catch(() => null)
      if (!target) { reply({ error: 'GRID_UNAVAILABLE', detail: 'The selected model is unavailable. Choose another model or refresh the list.' }); return }
      input.grid = target
    }
    const result = await onCreateAgent(input)
    // `detail` carries the underlying cause (tmux's own message) so the person who clicked
    // Create can read it, rather than having to open a log on the machine that failed.
    if (!result.ok) {
      reply(result.detail ? { error: result.error, detail: result.detail } : { error: result.error })
      return
    }
    reply({ agent: await toProject(result.session) })
  }

  // Resume attaches or restores a saved conversation; restart replaces a live process in its
  // existing pane. Both keep the agentId and use the same durable operation receipt protocol.
  const relaunch = async (type: string, payload: Record<string, unknown>, reply: Reply, asker: { ownerApp: boolean }): Promise<void> => {
    const target = payload.agentId as string | undefined
    if (!target) { reply({ error: 'MISSING_AGENT_ID' }); return }
    const operation = type === 'agent_resume' ? 'resume' : 'restart'
    const restart = operation === 'resume' ? resumeAgent() : restartAgent()
    if (!restart) { reply({ error: 'UNSUPPORTED_ON_REMOTE' }); return }
    const permissionMode = payload.permissionMode
    if (permissionMode !== undefined && (operation !== 'resume' || typeof permissionMode !== 'string'
      || !['ask', 'auto', 'plan', 'full'].includes(permissionMode))) {
      reply({ error: 'INVALID_PERMISSION_MODE' }); return
    }
    const home = parseHomeAsk(payload)
    if (home.state !== 'absent') {
      const refused = home.state === 'invalid' ? home.detail
        : operation === 'resume' ? 'home is only valid for a restart'
        : payload.launchArgs !== undefined ? 'home is only valid without launch flags' : null
      if (refused !== null) { reply({ error: 'INVALID_HOME', detail: refused }); return }
    }
    let ask = home.state === 'ok' ? home.ask : undefined
    if (ask && ask.home !== null) {
      // One whose restart ended with no engine is among the stopped: its receipt is still asked for below.
      const known = byAgent(target) ?? stoppedAgent(target)
      if (!known) { reply({ error: 'AGENT_NOT_FOUND' }); return }
      // Who may name which home is a create's rule, for the same reason: a home's settings run commands as the owner. Claude
      // Code's must be one this machine lists, whoever asks, and is launched by its text, which its sign-in goes by; Codex's
      // too, but for the owner's app, which names any, and is launched as the folder the list's check found. One not listed
      // is refused, never started on System default as a create's is: a switch names its target, and landing elsewhere
      // would be a wrong switch.
      const listed = known.engine === 'claude' ? listedHomeOr && ((path: string) => listedHomeOr('claude', path))
        : known.engine === 'codex' && !asker.ownerApp ? (path: string) => listedHomeOr?.('codex', path) ?? null : undefined
      if (listed) {
        // The look at it is synchronous: its drive is asked first whether it answers.
        if (await folderNotAnswering(ask.home)) { const { error, detail } = notAnswering(); reply({ error, detail }); return }
        const found = listed(ask.home)
        if (found === null) { reply({ error: 'INVALID_HOME', detail: 'home is not a profile of this machine' }); return }
        ask = { ...ask, home: found }
      }
    }
    // Extra launch flags ride a restart or a resume of an agent the owner may change, and are checked with the engine's
    // own refused list before anything is relaunched. The engine runs them as the owner, so only the owner's own app
    // may send them (a device, an agent's own CLI and a guest may not), as only it may change a permission.
    let launchArgs: string[] | undefined
    if (payload.launchArgs !== undefined) {
      if (!asker.ownerApp) { reply({ error: 'INVALID_LAUNCH_ARGS', detail: 'Launch flags can only be changed from your own Harness app.' }); return }
      // A harness a bad flag left stopped is in the stopped store, not the registry: the way back is to resume it.
      const known = byAgent(target) ?? stoppedAgent(target)
      if (typeof payload.launchArgs !== 'string') {
        reply({ error: 'INVALID_LAUNCH_ARGS' }); return
      }
      if (!known) { reply({ error: 'AGENT_NOT_FOUND' }); return }
      const parsed = parseLaunchArgs(known.engine, payload.launchArgs)
      if (!parsed.ok) { reply({ error: 'INVALID_LAUNCH_ARGS', detail: parsed.detail }); return }
      launchArgs = parsed.args
    }
    // The words travel with the relaunch and the launch saves them once the engine is back (core/agents/restart.ts,
    // lib/resumeAgentService.ts): a restart refused, a process gone or an engine that did not start leaves the record as
    // it was, and nothing here has to be undone.
    const invoke = () => operation === 'resume'
      ? (launchArgs ? resumeAgent()!(target, permissionMode as string | undefined, launchArgs)
        : permissionMode === undefined ? restart(target) : resumeAgent()!(target, permissionMode as string))
      : ask ? restartAgent()!(target, undefined, ask)
      : (launchArgs ? restartAgent()!(target, launchArgs) : restart(target))
    // What the record holds now: the words a successful launch saved, `[]` once cleared. Never on a failure.
    const echo = () => launchArgs ? { launchArgs: byAgent(target)?.launchArgs ?? [] } : {}
    const creationId = payload.creationId
    if (creationId !== undefined) {
      if (!validCreationId(creationId)) { reply({ error: 'INVALID_CREATION_ID' }); return }
      try {
        void receipts.run(creationId, creationFingerprint({ operation, agentId: target,
          ...(permissionMode === undefined ? {} : { permissionMode }), ...(launchArgs ? { launchArgs } : {}), ...ask }), async () => {
          const result = await invoke()
          if (result.ok) return { state: 'created', agentId: result.session.agentId, resumed: result.resumed }
          // RESTART_FAILED can follow an unobserved relaunch. Never silently
          // replace that process again when a caller checks this intent. One into another home says what runs after it.
          if (result.error === 'RESTART_FAILED' && result.reason === 'none') return { state: 'unconfirmed', reason: 'none' }
          if ((result.error === 'RESTART_FAILED' && result.reason !== 'old_home') || result.error === 'RESUME_UNCONFIRMED') return { state: 'unconfirmed' }
          return { state: 'failed', error: result.error, ...(result.reason ? { reason: result.reason } : {}),
            ...(result.detail ? { detail: result.detail.slice(0, 2000) } : {}) }
        }).then(async (status) => {
          reply({ creationId, ...await creationStatusPayload(status), ...(status.state === 'created' ? echo() : {}) })
        }).catch(() => reply({ error: 'INTERNAL' }))
      } catch (error) {
        reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL' })
      }
      return
    }
    const result = await invoke()
    if (!result.ok) {
      reply({ error: result.error, ...(result.reason ? { reason: result.reason } : {}), ...(result.detail ? { detail: result.detail } : {}) })
      return
    }
    reply({ agent: await toProject(result.session), resumed: result.resumed, ...echo() })
  }

  // Fork an agent: a second one with the first one's history — see lib/forkAgent.ts. The reply
  // is agent_create's shape plus `level`, so a client opens the pane the same way.
  const fork = async (payload: Record<string, unknown>, reply: Reply): Promise<void> => {
    const target = payload.agentId as string | undefined
    if (!target) { reply({ error: 'MISSING_AGENT_ID' }); return }
    const onForkAgent = forkAgent()
    if (!onForkAgent) { reply({ error: 'UNSUPPORTED_ON_REMOTE' }); return }
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 120) : null
    const rawPrompt = payload.prompt
    if (rawPrompt !== undefined && rawPrompt !== null && typeof rawPrompt !== 'string') { reply({ error: 'INVALID_PROMPT' }); return }
    const prompt = typeof rawPrompt === 'string' && rawPrompt.trim() ? rawPrompt : null
    if (prompt && prompt.length > MAX_FIRST_PROMPT_CHARS) { reply({ error: 'PROMPT_TOO_LONG' }); return }
    const creationId = payload.creationId
    if (creationId !== undefined) {
      if (!validCreationId(creationId)) { reply({ error: 'INVALID_CREATION_ID' }); return }
      // Forking starts a new process too. Reserve the same durable intent used
      // by agent_create so a lost receipt can be checked without another fork. The receipt keeps the first task, and
      // the fork's row names the receipt, so a launch the guard held can read its task back.
      const fork = onForkAgent
      try {
        void receipts.run(creationId, creationFingerprint({ operation: 'fork', agentId: target, name, prompt }), async () => {
          const result = await fork({ agentId: target, name, prompt, creationId })
          if (result.ok) return { state: 'created', agentId: result.session.agentId, level: result.level }
          if (result.error === 'SPAWN_FAILED' || result.error === 'REGISTRATION_FAILED') return { state: 'unconfirmed' }
          return { state: 'failed', error: result.error, ...(result.detail ? { detail: result.detail.slice(0, 2000) } : {}) }
        }, undefined, prompt ?? undefined).then(async (status) => {
          reply({ creationId, ...await creationStatusPayload(status) })
        }).catch(() => reply({ error: 'INTERNAL' }))
      } catch (error) {
        reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL' })
      }
      return
    }
    const result = await onForkAgent({ agentId: target, name, prompt })
    if (!result.ok) {
      reply(result.detail ? { error: result.error, detail: result.detail } : { error: result.error })
      return
    }
    reply({ agent: await toProject(result.session), level: result.level })
  }

  const cancelCreate = async (payload: Record<string, unknown>, asker: Pick<Asker, 'local' | 'guest'>, reply: Reply): Promise<void> => {
    if (!validCreationId(payload.creationId)) { reply({ error: 'INVALID_CREATION_ID' }); return }
    try {
      // A guest cancels nothing of another's, and leaves no cancelled mark for an id that is not its own.
      if (hiddenFrom(asker, payload.creationId)) { reply({ creationId: payload.creationId, state: 'missing' }); return }
      waitingSince.delete(payload.creationId)
      reply({ creationId: payload.creationId, ...await creationStatusPayload(receipts.cancelIntent(payload.creationId)) })
    }
    catch (error) { reply({ error: error instanceof AgentCreationReceiptError ? error.code : 'INTERNAL' }) }
  }

  return { createStatus, cancelCreate, create, relaunch, fork, open: pending.open, stop: pending.stop, recover: pending.recover }
}
