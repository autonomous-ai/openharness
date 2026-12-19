/**
 * The accounts in their own process (`harness __service accounts`, in the edge host): the same handlers as in the core's
 * process (services/accounts.ts). They ask the core for one thing, the agents, before an account is removed. What else they
 * need of the daemon they ask as any tool of its owner's does (accounts/coreDoor.ts).
 */
import { startAccounts } from './accounts.js'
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
  let core: CoreConnection | undefined
  let connect!: () => void
  const connected = new Promise<void>((resolve) => { connect = resolve })
  return (options.run ?? runServiceProcess)({
    name: 'accounts',
    socketPath: options.socketPath,
    machineId: options.machineId,
    token: options.token,
    requests: (options.start ?? startAccounts)(processCoreApi(options.dataDir, 'accounts'), {
      connected,
      rows: async () => {
        const agents = agentsIn(await core?.query('agents'))
        // None said is not none there: an account that one of them uses would be signed out under it.
        if (!agents) throw Object.assign(new Error('the core did not say its agents'), { code: 'AGENTS_UNREAD' })
        return agents
      },
    }),
    onConnected: (connection) => { core = connection; connect() },
  })
}
