/**
 * The agent cleanup in its own process (`harness __service agentCleanup`, in the edge host): the same cleanup as in
 * the core's process (services/agentCleanup.ts), on the live agents the core names as each look and each close of a
 * starter's harnesses begins (`service_query live`). The core tells it what happens and never waits for it: a stop, as
 * every service that follows agents hears one (`service_event` kind `agent`, services/followLink.ts), held for it while
 * this process is down, and the person typing into a harness another agent started (`typed`). One answer it waits for:
 * that a harness being deleted has had what it was told erased (`forgetTold`). It asks the core when a harness last moved
 * (`lastActivity`) and to close one (`closeStarted`), which the core does for a harness another agent started and
 * nothing else (core/agentCleanupLink.ts).
 */
import type { CoreApi } from '../core/api.js'
import type { AgentCloseResult } from '../lib/closeAgentService.js'
import type { RegisteredSession } from '../lib/registry.js'
import { createAgentCleanup } from './agentCleanup.js'
import { followLink, type FollowLink } from './followLink.js'
import { runServiceProcess, type CoreConnection, type ServiceProcess } from './process.js'
import { agentsIn, processCoreApi } from './processCoreApi.js'
import { removeSwarmLeftovers } from './swarmLeftovers.js'

export interface AgentCleanupServiceOptions {
  dataDir: string
  socketPath: string
  machineId: string
  token: string
  /** Swapped in tests for one that does not touch the real socket or process. */
  run?: typeof runServiceProcess
  /** Swapped in tests. */
  create?: typeof createAgentCleanup
}

/** The core API the cleanup runs on here: the light services' (processCoreApi.ts), with the two ways it acts, and what
 *  it hears of agents ([follow], services/followLink.ts). */
export function agentCleanupCoreApi(dataDir: string, live: () => RegisteredSession[], ask: (query: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
  follow?: FollowLink): CoreApi {
  const api = processCoreApi(dataDir, 'agentCleanup', { live })
  return {
    ...api,
    agents: {
      ...api.agents,
      ...(follow ? { follow: follow.follow } : {}),
      // Not answered (the core gone, a link that dropped) is not closed: asked again at the next look.
      closeStarted: async (agentId, mode, pastCeiling) =>
        await ask('closeStarted', { agentId, mode, ...(pastCeiling ? { pastCeiling } : {}) }).catch(() => ({ error: 'SERVICE_UNAVAILABLE' })) as AgentCloseResult,
      lastActivity: async (agentId) => {
        const answer = await ask('lastActivity', { agentId }).catch(() => null)
        return typeof answer?.at === 'number' ? answer.at : null
      },
    },
  }
}

export function runAgentCleanupService(options: AgentCleanupServiceOptions): ServiceProcess {
  let agents: RegisteredSession[] = []
  let core: CoreConnection | null = null
  const ask = (query: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
    core ? core.query(query, payload) : Promise.reject(new Error('no core to ask'))
  // A stop, which the core holds for this service while its process is down (harnessd/services.ts `hears`).
  const follow = followLink({ running: false })
  const cleanup = (options.create ?? createAgentCleanup)(agentCleanupCoreApi(options.dataDir, () => agents, ask, follow), {
    // A core that cannot say leaves none: nothing is closed on a list that may be stale, and no stop is told.
    refresh: async () => {
      const listed = agentsIn(await ask('live', {}).catch(() => null))
      agents = listed ?? []
      return listed !== null
    },
  })
  // What the deleted Swarm left in the data folder goes as this process starts (until 2027-01-14). It never rejects: each
  // name's failure is its own, said in the log.
  void removeSwarmLeftovers({ dataDir: options.dataDir, log: (line) => console.log(`[agent-cleanup] ${line}`) })
  const service = (options.run ?? runServiceProcess)({
    name: 'agentCleanup',
    socketPath: options.socketPath,
    machineId: options.machineId,
    token: options.token,
    // The apps ask it nothing; the core tells it what happens, and asks it one thing (core/agentCleanupLink.ts).
    requests: {
      // A delete's erase of what the harness was told, under its port member's name (core/agentCleanupLink.ts): `ok` only
      // once erased, and the delete is refused without it.
      forgetTold: async (payload) => {
        if (typeof payload.agentId !== 'string' || !payload.agentId) return { error: 'INVALID_REQUEST' }
        return { ok: await cleanup.port.forgetTold(payload.agentId) }
      },
    },
    onEvent: (payload) => {
      if (follow.heard(payload)) return
      if (typeof payload.agentId !== 'string' || !payload.agentId) return
      if (payload.kind === 'typed') cleanup.port.typed(payload.agentId)
      // A core from before stops were told as what happens to agents (2026-11-15) tells one so: what it started still
      // closes with it. Delete on or after 2026-12-18.
      else if (payload.kind === 'closed') follow.heard({ kind: 'agent', event: { kind: 'stopped', agentId: payload.agentId } })
    },
    // What another computer told while this process was down is read once the core can say which harnesses live, and
    // the starters' computers asked once: at the first connection, or the next where the core could say
    // (services/agentCleanup.ts `onCoreReady`).
    onConnected: (connection) => {
      core = connection
      void cleanup.onCoreReady()
    },
    onDisconnected: () => { core = null },
  })
  return { stop: () => { cleanup.port.stop(); return service.stop() } }
}
