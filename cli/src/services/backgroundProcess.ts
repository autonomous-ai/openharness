/**
 * What agents still run, looked at in a process of its own (`harness __service background`, in the edge host): the same
 * service as in the core's process (services/background.ts). It follows the core's agents and puts each count on its row
 * (framePublisher.ts). The apps ask it nothing.
 */
import { startBackground } from './background.js'
import { followLink } from './followLink.js'
import { createFramePublisher } from './framePublisher.js'
import { runServiceProcess, type ServiceProcess } from './process.js'
import { processCoreApi } from './processCoreApi.js'

export interface BackgroundServiceOptions {
  dataDir: string
  socketPath: string
  machineId: string
  token: string
  /** Swapped in tests for one that does not touch the real socket or process. */
  run?: typeof runServiceProcess
  /** Swapped in tests. */
  start?: typeof startBackground
}

export function runBackgroundService(options: BackgroundServiceOptions): ServiceProcess {
  let isFirst = true
  const reconnected: (() => void)[] = []
  const lifecycle = followLink({ each: true, frames: true })
  const publisher = createFramePublisher(null)
  const api = processCoreApi(options.dataDir, 'background')
  api.agents.follow = lifecycle.follow
  return (options.run ?? runServiceProcess)({
    name: 'background',
    socketPath: options.socketPath,
    machineId: options.machineId,
    token: options.token,
    requests: (options.start ?? startBackground)(publisher.scope(api), { reconnected: (listener) => { reconnected.push(listener) } }),
    onEvent: (payload) => { lifecycle.heard(payload) },
    onConnected: (connection) => {
      publisher.connected(connection)
      void lifecycle.connected((query, payload) => connection.query(query, payload))
      if (!isFirst) for (const listener of reconnected) listener()
      isFirst = false
    },
    onDisconnected: () => {
      publisher.disconnected()
      lifecycle.disconnected()
    },
  })
}
