/**
 * Open a tmux pane for a new agent and claim it in the registry, retrying the claim up to
 * `maxAttempts` times.
 *
 * `registry.openPendingAgent` refuses a pane whose route is already in `runtimeIndex` — which
 * happens for real, rarely, when a STALE entry from a previous tmux-server generation (the
 * registry only clears its cache on a detected machine reboot, not a tmux-server-only restart)
 * collides with the brand-new pane's id. That collision is transient: a fresh `tmuxBackend.create`
 * call mints a never-before-used pane id from tmux's own monotonic counter, so a retry almost
 * always lands on an unclaimed route without needing to wait for anything. A tmux spawn failure
 * (`SPAWN_FAILED`/`TMUX_UNAVAILABLE`) is a different, not-obviously-transient problem and is
 * returned immediately — only the registration race is retried. A storage refusal is neither a taken route nor tmux's:
 * its one pane is closed and it is answered at once as `PERSISTENCE_UNCONFIRMED`.
 */
import type { AgentEngine } from '../engines/types.js'
import type { GridLaunchRecord } from './gridLaunchWire.js'
import type { ScmLaunchRecord } from '../scm/types.js'
import { paneServers } from './paneServers.js'
import type { ForkOrigin, RegisteredSession } from './registry.js'
import type { TerminalBackend } from './terminalBackend.js'
import type { TerminalCreateResult, TerminalRuntimeRef } from './terminalTypes.js'
import { terminalRouteKey } from './terminalRuntime.js'
import { RegistryPersistenceUnavailable } from './registryPersistence.js'
import { AtomicWriteUnconfirmed } from './secureState.js'
import type { ExternalResumeIntent } from './externalResume.js'
import type { WindowsPaneLaunch } from './windows/engineStart.js'
import type { StartedBy } from './agentAttribution.js'
import type { LaunchModel } from './launchModel.js'
import { errorKind } from './log.js'
import { accountHome } from './accountHome.js'

const DEFAULT_MAX_ATTEMPTS = 3

export interface CreateAgentPaneDeps<Ref extends TerminalRuntimeRef = TerminalRuntimeRef> {
  tmuxBackend: Pick<TerminalBackend<Ref>, 'create' | 'kill'>
  registry: { openPendingAgent: (input: {
    agentId?: string
    nativeToken?: string
    engine: AgentEngine
    runtimes: TerminalRuntimeRef[]
    primaryRuntimeKey?: string
    cwd?: string | null
    grid?: { baseUrl: string; model: string | null } | null
    gridLaunchRecord?: GridLaunchRecord | null
    scmLaunchRecord?: ScmLaunchRecord | null
    launchModel?: LaunchModel | null
    codexHome?: string | null
    claudeHome?: string | null
    dsh?: string | null
    dshRuntime?: string | null
    agent?: string | null
    bypassPermission?: boolean
    permissionMode?: string | null
    defaultName?: string | null
    label?: string | null
    forkedFrom?: ForkOrigin | null
    externalResume?: ExternalResumeIntent
    startedBy?: StartedBy | null
    parentAgentId?: string | null
    guest?: string | null
    browser?: boolean
    firstTask?: string
    openclawLocal?: string
    creationId?: string
  }) => Promise<RegisteredSession | null> }
  nativeToken?: string
  /** The agent id the row gets, chosen before the pane so its argv can name it (OpenClaw's session key). */
  agentId?: string
  engine: AgentEngine
  cwd?: string | null
  bypassPermission?: boolean
  /** The permission mode it was launched in (`PERMISSION_MODES`), kept so a relaunch reapplies it. */
  permissionMode?: string | null
  /** The name the creator asked for (`agent_create`'s `name`); without one the registry names the agent. */
  defaultName?: string | null
  /** Who the agent is when a DSH says ("Blender") — the name the registry gives is built from it. */
  label?: string | null
  /** Base tmux session name (`-s`). Retries append `-r<attempt>` — see module doc. */
  sessionLabel: string
  /** The pane's command, built for each attempt (1 first): an engine launch reads its script from a one-time file that
   *  the pane's shell removes as it reads it (engineLaunch.ts `sourcedOnce`), so a retry needs a file of its own. Handed
   *  the first attempt's, a retry ran a file already gone and its pane died with status 127 (CI, cli/e2e/scale.e2e.ts). */
  argv: (attempt: number) => string[]
  /** Explicit-argv terminals start here; engine wrappers still enter cwd after rc files. */
  spawnCwd?: string
  /** Windows: the folder the engine starts in (it has no wrapper to enter one) and the shell the pane becomes when it
   *  exits (lib/windows/engineStart.ts `windowsPaneLaunch`); nothing elsewhere. */
  paneLaunch?: WindowsPaneLaunch
  env?: Record<string, string>
  grid?: { baseUrl: string; model: string | null } | null
  /** The grid launch behind `grid` (credential included — what restore/restart relaunch the pane with)
   *  and what building it decided about web search (what the app shows for this agent). */
  gridLaunchRecord?: GridLaunchRecord | null
  /** What the workspace's SCM needs re-applied on every relaunch (`scmLaunch` on the row); null or
   *  absent for a folder no SCM prepared. The record, not the launch — `env` already carries it. */
  scmLaunchRecord?: ScmLaunchRecord | null
  /** The model and effort the engine was launched with as flags, kept on the row so every relaunch passes them again
   *  (`launchModel` on the row); absent for a launch with none. */
  launchModel?: LaunchModel | null
  /** The CODEX_HOME folder this agent was launched against, if the caller chose one; codex only. */
  codexHome?: string | null
  /** The CLAUDE_CONFIG_DIR folder (a Claude profile) this agent was launched against, if the caller chose one; claude only. */
  claudeHome?: string | null
  /** The domain-specific harness this agent is created as, if any. */
  dsh?: string | null
  dshRuntime?: string | null
  /** The engine's named agent the pane opens as (`agent_create`'s `agent`); kept on the row so a
   *  relaunch opens as it again. Already in `argv` — this is the record, not the launch. */
  agent?: string | null
  /** The agent this pane is a fork of (`agent_fork`), recorded on the row; null otherwise. */
  forkedFrom?: ForkOrigin | null
  /** `agent` when another agent started it, recorded on the row so every relaunch keeps its pull request line
   *  (lib/agentAttribution.ts). Already in `argv`: this is the record, not the launch. */
  startedBy?: StartedBy | null
  /** The harness here whose agent started it (registry.ts `parentAgentId`), recorded on the row; null otherwise. */
  parentAgentId?: string | null
  externalResume?: ExternalResumeIntent
  /** The guest (an email) whose harness this is: it runs as their own OS user (core/agents/guestCreate.ts). */
  guest?: string | null
  /** Its Browser is on from the start, recorded on the row (registry.ts `browser`). */
  browser?: boolean
  /** The first task an engine takes typed, not in argv (engineLaunch.ts `typedFirstPrompt`): kept on the row until the
   *  bind pass types it (registry.ts `firstTask`). */
  firstTask?: string
  /** OpenClaw's `--local` folder this pane runs on, recorded on the row so every relaunch keeps it (registry.ts
   *  `openclawLocal`). Already in `argv` and `env`: this is the record, not the launch. */
  openclawLocal?: string
  /** The creation receipt this agent is made from (a create's intent, a fork's receipt), recorded on the row: a first
   *  launch the native guard holds is recovered from it (registry.ts `creationId`). */
  creationId?: string
  /** Rechecked by the backend after its gates and immediately before process dispatch. */
  current?: () => boolean
  onDispatch?: () => void | Promise<void>
  maxAttempts?: number
}

export type CreateAgentPaneResult<Ref extends TerminalRuntimeRef = TerminalRuntimeRef> =
  | { ok: true; spawned: TerminalCreateResult<Ref> & { state: 'succeeded' }; pending: RegisteredSession }
  | { ok: false; error: 'TMUX_UNAVAILABLE' | 'SPAWN_FAILED' | 'REGISTRATION_FAILED' | 'PERSISTENCE_UNCONFIRMED'; detail: string }

export async function createAndRegisterPane<Ref extends TerminalRuntimeRef = TerminalRuntimeRef>(
  deps: CreateAgentPaneDeps<Ref>,
): Promise<CreateAgentPaneResult<Ref>> {
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const label = attempt === 1 ? deps.sessionLabel : `${deps.sessionLabel}-r${attempt}`
    const spawned = await deps.tmuxBackend.create({
      // The login shell starts somewhere stable; its argv enters the requested workspace after rc
      // files. `deps.cwd` still travels below, into the registry entry — this is only about where
      // the pane's OWN shell starts, not the workspace the agent ends up in.
      cwd: deps.spawnCwd ?? deps.paneLaunch?.cwd ?? accountHome(),
      ...(deps.paneLaunch?.afterExit ? { afterExit: deps.paneLaunch.afterExit } : {}),
      ...(deps.paneLaunch?.clearInherited?.length ? { clearInherited: deps.paneLaunch.clearInherited } : {}),
      label,
      command: deps.argv(attempt),
      ...(deps.current ? { current: deps.current } : {}),
      ...(deps.onDispatch ? { onDispatch: deps.onDispatch } : {}),
      // The caller's own variables win over the pane's PATH rule (lib/windows/engineStart.ts `windowsPaneLaunch`).
      ...(deps.paneLaunch?.env || deps.env ? { env: { ...(deps.paneLaunch?.env ?? {}), ...(deps.env ?? {}) } } : {}),
    })
    if (spawned.state !== 'succeeded') {
      const code = spawned.reason === 'tmux is unavailable' ? 'TMUX_UNAVAILABLE' : 'SPAWN_FAILED'
      console.warn(`[agent] create ${deps.engine} failed · tmux could not open a pane · ${code}`)
      return { ok: false, error: code, detail: spawned.reason }
    }
    let pending: RegisteredSession | null
    try {
      pending = await deps.registry.openPendingAgent({
        ...(deps.agentId ? { agentId: deps.agentId } : {}),
        ...(deps.nativeToken ? { nativeToken: deps.nativeToken } : {}),
        engine: deps.engine,
        runtimes: [spawned.runtime],
        primaryRuntimeKey: terminalRouteKey(spawned.runtime),
        cwd: deps.cwd,
        grid: deps.grid,
        gridLaunchRecord: deps.gridLaunchRecord,
        scmLaunchRecord: deps.scmLaunchRecord,
        ...(deps.launchModel ? { launchModel: deps.launchModel } : {}),
        codexHome: deps.codexHome,
        claudeHome: deps.claudeHome,
        dsh: deps.dsh,
        dshRuntime: deps.dshRuntime,
        agent: deps.agent,
        bypassPermission: deps.bypassPermission,
        permissionMode: deps.permissionMode,
        defaultName: deps.defaultName,
        label: deps.label,
        forkedFrom: deps.forkedFrom,
        ...(deps.externalResume ? { externalResume: deps.externalResume } : {}),
        ...(deps.startedBy ? { startedBy: deps.startedBy } : {}),
        ...(deps.startedBy && deps.parentAgentId ? { parentAgentId: deps.parentAgentId } : {}),
        ...(deps.guest ? { guest: deps.guest } : {}),
        ...(deps.browser ? { browser: true } : {}),
        ...(deps.firstTask ? { firstTask: deps.firstTask } : {}),
        ...(deps.openclawLocal ? { openclawLocal: deps.openclawLocal } : {}),
        ...(deps.creationId ? { creationId: deps.creationId } : {}),
      })
    } catch (error) {
      const closed = await deps.tmuxBackend.kill(spawned.runtime, undefined, spawned.server)
      if (!(error instanceof RegistryPersistenceUnavailable || error instanceof AtomicWriteUnconfirmed)) throw error
      console.warn(`[agent] create ${deps.engine} not saved · pane ${spawned.runtime.paneId} `
        + (closed?.state === 'succeeded' ? 'closed' : `close ${closed?.state ?? 'unknown'}`) + ` · ${errorKind(error)}`)
      return { ok: false, error: 'PERSISTENCE_UNCONFIRMED', detail: error.message }
    }
    if (pending) {
      paneServers.made(pending.agentId, spawned.runtime, spawned.server)
      return { ok: true, spawned, pending }
    }
    console.warn(`[agent] create ${deps.engine} registration failed · pane ${spawned.runtime.paneId} · `
      + `attempt ${attempt}/${maxAttempts}`)
    await deps.tmuxBackend.kill(spawned.runtime, undefined, spawned.server)
  }
  console.warn(`[agent] create ${deps.engine} registration failed · giving up after ${maxAttempts} attempts`)
  return {
    ok: false,
    error: 'REGISTRATION_FAILED',
    detail: `tmux pane could not be registered after ${maxAttempts} attempts`,
  }
}
