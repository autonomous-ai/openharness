/**
 * What restore (restoreAgents.ts) asks of the terminals, each runtime of its own backend: the backend a row's pane
 * is on rebuilds it, relaunches it in place and is asked about it. Only a backend that respawns in place restores
 * (`canRestart`: tmux, the pty host); a row with no runtime on one is skipped.
 *
 * tmux's survey reads its own pane listing (`listTmuxPanes`) as it always did; another backend's is its
 * inventory, which lists this daemon's panes only, a dead held one included (ptyHostBackend.ts), as tmux's
 * listing keeps a remain-on-exit pane.
 *
 * On the pty host a native launch's held shell has no tmux to replace itself with (`nativePaneHold`'s tmux
 * binary is null there): it stays inert, and restore's `respawn`, which `expects` it, is what replaces it,
 * checked by the host in the same op, as tmux's `if-shell` does.
 */
import type { AgentEngine } from '../engines/types.js'
import { lookupPaneEngineProcess, resolvePaneEngineProcess } from './paneEngineProcess.js'
import { codeOrLength } from './log.js'
import { paneServers } from './paneServers.js'
import { restoreRuntimeOf, terminalSurvey, type RestoreAgentsDeps, type RestoreLaunch, type SurveyListing } from './restoreAgents.js'
import { canRestart, type RestartableBackend, type TerminalBackend } from './terminalBackend.js'
import { terminalRuntimeLabel } from './terminalRuntime.js'
import type { TerminalRuntimeRef } from './terminalTypes.js'

export interface RestoreTerminalsOptions {
  /** Each runtime's own backend (`TerminalBackendCoordinator.backendFor`). */
  backendFor(runtime: TerminalRuntimeRef): TerminalBackend | undefined
  /** The tmux server the agent's pane is on (`TerminalBackendCoordinator.serverOf`). */
  serverOf(agentId: string, runtime: TerminalRuntimeRef): Promise<string | undefined>
  log(line: string): void
  /** tmux's harness panes (`listTmuxPanes`), and, asked to say so, which are waiting shells. */
  listTmuxPanes(owner: undefined, waiting: true): Promise<{ ok: true; panes: ReadonlyArray<{ tmuxPane: string; server?: string; waiting?: boolean }> } | { ok: false }>
  /** The backend a rebuilt pane opens on when [backend], the row's own, takes no new panes (a draining pty host); else null. */
  newPanesOn?(backend: TerminalBackend): TerminalBackend | null
  /** Where a rebuilt pane opens (the home folder: the launch `cd`s into the row's own). */
  cwd: string
  /** What a rebuilt pane is called (`buildHarnessSessionLabel`). */
  label(engine: AgentEngine): string
}

export type RestoreTerminals = Required<Pick<RestoreAgentsDeps,
  'restorable' | 'survey' | 'waitingPane' | 'liveProcess' | 'createPane' | 'respawn' | 'probeProcess' | 'paneState'
  | 'clearRemainOnExit' | 'killPane'>>

const isPath = (name: string): boolean => name.toLowerCase() === 'path'

export function restoreTerminals(options: RestoreTerminalsOptions): RestoreTerminals {
  const restoring = (runtime: TerminalRuntimeRef): RestartableBackend | undefined => {
    const backend = options.backendFor(runtime)
    return canRestart(backend) ? backend : undefined
  }
  /** Every caller asks of a runtime restore chose (`restorable`): one with no backend left is an error, not a guess. */
  const backendOf = (runtime: TerminalRuntimeRef): RestartableBackend => {
    const backend = restoring(runtime)
    if (!backend) throw new Error(`no terminal backend restores ${terminalRuntimeLabel(runtime)}`)
    return backend
  }
  const listPanes = async (runtime: TerminalRuntimeRef): Promise<SurveyListing> => {
    if (runtime.backend === 'tmux') {
      const read = await options.listTmuxPanes(undefined, true)
      return read.ok ? { ok: true, panes: read.panes.map((pane) => ({ backend: 'tmux' as const, paneId: pane.tmuxPane, server: pane.server, waiting: pane.waiting })) } : { ok: false }
    }
    const inventory = await backendOf(runtime).inventory()
    return inventory.state === 'available' ? { ok: true, panes: inventory.roots.map((root) => root.runtime) } : { ok: false }
  }
  const lookup = async (runtime: TerminalRuntimeRef, engine: AgentEngine) => lookupPaneEngineProcess(backendOf(runtime), runtime, engine)
  const survey = () => terminalSurvey(listPanes, lookup, paneServers.of)
  const restorable = (runtime: TerminalRuntimeRef): boolean => !!restoring(runtime)
  /** The backend of the row's own runtime restore rebuilds (`restoreRuntimeOf`): a new pane opens there, unless that
   *  one takes none any more (a draining host refuses them for good), when it opens where new panes go. */
  const placed = (entry: { runtimes: readonly TerminalRuntimeRef[] }): RestartableBackend => {
    const runtime = restoreRuntimeOf(entry, restorable)
    if (!runtime) throw new Error('no terminal backend restores this harness')
    const own = backendOf(runtime)
    const instead = options.newPanesOn?.(own)
    return instead && canRestart(instead) ? instead : own
  }
  /** The launch's variables over those its pane adds on Windows, but for PATH: the pane's holds grid's folder and
   *  Harness's Node, and the two names, `Path` and `PATH`, are one there, of which the host kept either by chance. */
  const paneEnv = ({ env = {}, paneLaunch }: Pick<RestoreLaunch, 'env' | 'paneLaunch'>) => {
    const own = paneLaunch?.env ?? {}
    const names = Object.keys(own).some(isPath) ? Object.keys(env).filter((name) => !isPath(name)) : Object.keys(env)
    const merged = { ...own, ...Object.fromEntries(names.map((name) => [name, env[name]!])) }
    return Object.keys(merged).length ? { env: merged } : {}
  }
  return {
    restorable,
    survey,
    // Async throughout: a backend gone is a rejected promise, which every restore step already handles.
    waitingPane: async (runtime, token) => backendOf(runtime).isHeld?.(runtime, token) ?? 'unknown',
    liveProcess: (entry, runtime) => survey().liveProcess(entry, runtime),
    createPane: async (entry, launch, control) => {
      const created = await placed(entry).create({
        cwd: options.cwd,
        label: options.label(entry.engine),
        command: launch.argv,
        ...control,
        ...launch.paneLaunch,
        ...paneEnv(launch),
      })
      if (created.state !== 'succeeded') return { ok: false, reason: created.reason }
      paneServers.made(entry.agentId, created.runtime, created.server)
      return { ok: true, runtime: created.runtime }
    },
    respawn: async (runtime, launch, control, agentId) => {
      const server = paneServers.of(agentId, runtime)
      const result = await backendOf(runtime).respawn(runtime, {
        command: launch.argv,
        ...control,
        ...(server ? { server } : {}),
        cwd: options.cwd,
        ...launch.paneLaunch,
        ...paneEnv(launch),
      })
      // As the core starts no pass has named the server of a pane older than it: the respawn did, and proved the pane.
      if (result.state === 'succeeded' && !server) paneServers.made(agentId, runtime, result.server)
      return result.state === 'succeeded' ? { ok: true } : { ok: false, reason: result.reason }
    },
    // On the server on record, where there is one.
    probeProcess: async (runtime, engine, agentId) => resolvePaneEngineProcess(backendOf(runtime), runtime, engine, paneServers.of(agentId, runtime)),
    paneState: async (runtime, agentId) => backendOf(runtime).paneState(runtime, paneServers.of(agentId, runtime)),
    clearRemainOnExit: async (runtime, agentId, current) => backendOf(runtime).releaseHold(runtime, current, await options.serverOf(agentId, runtime)),
    killPane: async (runtime, agentId, current, token) => {
      const closed = await backendOf(runtime).killHeld?.(runtime, token, current, paneServers.of(agentId, runtime))
      if (closed?.state !== 'succeeded' && current()) options.log(`[restore] agent ${agentId} · its waiting pane stays open · ${codeOrLength(closed?.reason ?? 'UNSUPPORTED')}`)
    },
  }
}
