/**
 * The accounts in their own process (`harness __service accounts`, in the edge host): the same handlers as in the core's
 * process (services/accounts.ts). They follow the core's agents, put what each is offered on its row (framePublisher.ts),
 * and ask for all of them before an account is removed. What else they need of the daemon they ask as any tool of its
 * owner's does (accounts/coreDoor.ts).
 */
import { startAccounts } from './accounts.js'
import { followLink } from './followLink.js'
import { createFramePublisher } from './framePublisher.js'
import { runServiceProcess, type CoreConnection, type ServiceProcess } from './process.js'
import { agentsIn, processCoreApi } from './processCoreApi.js'

export interface AccountsServiceOptions {
  dataDir: string
  socketPath: string
  machineId: string
  token: string
  /** Swapped in tests for one that does not touch the real socket or process. */
  run?: typeof runServiceProcess
  /** Swapped in tests for one that starts no engine. */
  start?: typeof startAccounts
}

export function runAccountsService(options: AccountsServiceOptions): ServiceProcess {
  let core: CoreConnection | undefined, isFirst = true
  const reconnected: (() => void)[] = []
  let connect!: () => void
  const connected = new Promise<void>((resolve) => { connect = resolve })
  const lifecycle = followLink({ each: true, frames: true })
  const publisher = createFramePublisher(null)
  const api = processCoreApi(options.dataDir, 'accounts')
  api.agents.follow = lifecycle.follow
  // Its switches, adds and removals (#5661, #5944), to the core. A count the core cannot take now is lost: counters are
  // measures, never state.
  api.count = (metric) => { void core?.query('count', { metric }).catch(() => {}) }
  return (options.run ?? runServiceProcess)({
    name: 'accounts',
    socketPath: options.socketPath,
    machineId: options.machineId,
    token: options.token,
    requests: (options.start ?? startAccounts)(publisher.scope(api), {
      connected,
      reconnected: (listener) => { reconnected.push(listener) },
      rows: async () => {
        const agents = agentsIn(await core?.query('agents'))
        // None said is not none there: an account that one of them uses would be signed out under it.
        if (!agents) throw Object.assign(new Error('the core did not say its agents'), { code: 'AGENTS_UNREAD' })
        return agents
      },
    }),
    onEvent: (payload) => { lifecycle.heard(payload) },
    onConnected: (connection) => {
      core = connection
      publisher.connected(connection)
      void lifecycle.connected((query, payload) => connection.query(query, payload))
      connect()
      if (!isFirst) for (const listener of reconnected) listener()
      isFirst = false
    },
    onDisconnected: () => {
      publisher.disconnected()
      lifecycle.disconnected()
    },
  })
}
