import type { CoreApi, CorePorts, ServiceRequests } from '../core/api.js'
import { env } from '../config/env.js'
import { startGateway as startGatewayService, type GatewayHost, type StartedGateway } from '../gateway/start.js'
import { keepBackendAddress } from '../lib/backendLookup.js'
import { startDevices as startDevicesService, type DevicesDeps } from './devices.js'
import { askAccounts } from './devicesLimits.js'
import { listenForDevices } from './devicesListener.js'
export { questionControlFor } from '../engines/questionControls.js'
/**
 * The services that run in a process of their own by default (harnessd/services.ts `SERVICE_HOSTS`), for
 * when they run in the core's instead: with `HARNESSD_SERVICES=none` (debugging, or a quick way back), a
 * subset named, a master too old to run them, or no master at all (`harness start -f`).
 *
 * The gateway (gateway/start.ts) is here too: the relay and its keys, run in the core's process the same way.
 *
 * The core imports this module only then, and only dynamically (core/main.ts): what it reaches is the
 * services' own code, which the core's process then never loads by default. That is how a service in its
 * own process leaves the core's import closure, which src/architecture.spec.ts checks for forbidden
 * dependencies without following this one import (docs/design/2026-10-06-core-boundary-next.md, "The
 * target, and its test"). The core still routes these services' requests and holds their fallbacks: both are
 * declared in core/api.ts, which it loads either way.
 */
export { engineTranscriptFor } from '../engines/transcripts.js'
// A conversation kept in a database read whole, for a service in this process (core/api.ts `transcripts`): theirs, as
// each service's own process reads it (lib/databaseHistory.ts), loaded only once one asks (engines/inProcess.ts).
export { databaseHistory } from '../engines/storeHistory.js'
export { liveFor } from '../engines/live.js'
// The other engines' live streams, and their reads, in this process: as their worker serves them.
export { otherEngineRequests } from '../engines/others/otherEnginesProcess.js'
export { screenFor } from '../engines/screens.js'
export { submissionFor } from '../engines/submissions.js'
export { nativeControlFor } from '../engines/nativeControls.js'
export { backgroundJobFor } from '../engines/backgroundJobs.js'
export { providerMoveFor } from '../engines/providerMoves.js'
export { prepareResume } from '../engines/resumePreparation.js'
export { modelControlFor } from '../engines/modelControls.js'
export { runtimeFor } from '../engines/runtime.js'
export { startAccounts } from './accounts.js'
export { startAgentBrowser } from './agentBrowser.js'
export { startAgentCleanup } from './agentCleanup.js'
export { startBackground } from './background.js'
export { startMemory } from './memory.js'
export { startCloud } from './cloud.js'
export { startConnectors } from './connectors.js'
export { startSharedMachines } from './sharedMachines.js'
export { startHomeBridgeInCore } from './homeBridge.js'
export { startHandoff } from './handoff.js'
export { startMessagesInCore } from './messages.js'
export { startModels } from './models.js'
export { startMonitor } from './monitor.js'
export { startOrchestrator } from './orchestrator.js'
export { startOsDevice } from './osDevice.js'
export { startMachineAddons } from './machineAddons.js'
export { startProjects } from './projects.js'
export { startRecaps } from './recaps.js'
export { startRouter } from './router.js'
export { startSearch } from './search.js'
export { startShell } from './shell.js'
export { startSharing } from './sharing.js'
export { startStoreInCore } from './store.js'
export { startUsageInCore } from './usage.js'
export { startViewers } from './viewers.js'
export { startWifi } from './wifi.js'
export { startWindowNames } from './windowNames.js'
export { startEngineProbe } from './engineProbe.js'
export { startWorkspaces } from './workspaces.js'

/**
 * The gateway in the core's process, where every service runs on Windows: the backend's last known address stands in there
 * too, for all of them, as in a service's own process (serviceProcess.ts).
 */
export function startGateway(host: GatewayHost): StartedGateway {
  keepBackendAddress(env.BACKEND_WS_URL)
  return startGatewayService(host)
}

/**
 * The devices in the core's process. On Windows with their own pipe, as in their own process: every service runs in the
 * core's there (masterProcess.ts `masterEnv`), and without it `harness device notify`, the editors' extensions and the
 * plugins reach no dial. Until Windows services run in their own process. Elsewhere none, as before. `platform` is for
 * its tests.
 */
export function startDevices(core: CoreApi, ports: CorePorts, deps: DevicesDeps, platform: NodeJS.Platform = process.platform): ServiceRequests {
  return startDevicesService(core, ports, platform === 'win32' ? { ...deps, listen: listenForDevices(core.dataDir, platform), accounts: askAccounts(core.dataDir) } : deps)
}
