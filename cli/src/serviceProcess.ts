/**
 * Services in their own process (`__service <a>,<b>`), as harnessd's master starts them: one, or the
 * several a host shares (harnessd/services.ts `SERVICE_HOSTS`).
 *
 * Its own module, so the bundle's entry (entry.ts) can start a process that evaluates only its own
 * services: each runner is imported by the process that runs it, and a search process never evaluates
 * the viewers. Isolation is the point of the split, and it cost the whole CLI per process while every
 * one evaluated the whole bundle: 115 to 160 MiB resident each at idle, measured from the bundle
 * (2026-10-05).
 */
import { env } from './config/env.js'
import { keepBackendAddress } from './lib/backendLookup.js'
import { ensureUtf8Locale } from './lib/childLocale.js'
import { harnessdEnv, holdHarnessdEnv } from './lib/harnessdEnv.js'
import { readOrMintComputerId } from './lib/computerIdentity.js'
import { unixSocketPath } from './lib/localSocket.js'
import { errorKind, exitOnFatal, ignoreLogWriteErrors, installTimestampedConsole } from './lib/log.js'
import { hostServices, type ServiceHost, type ServiceHostOptions, type ServiceProcess } from './services/process.js'

export interface ServiceProcessOptions {
  dataDir: string
  socketPath: string
  machineId: string
  token: string
}
type Runner = (options: ServiceProcessOptions) => ServiceProcess

/** The processes the master runs that speak only to it, never to the core: they need no local socket. */
const BESIDE_THE_CORE: ReadonlySet<string> = new Set(['updater'])

/** Every service this build can run in its own process, and how to load its runner alone. */
export const SERVICE_RUNNERS: ReadonlyMap<string, () => Promise<Runner>> = new Map<string, () => Promise<Runner>>([
  ['engine-claude', async () => (await import('./engines/claude/claudeReaderProcess.js')).runClaudeReader],
  ['engine-codex', async () => (await import('./engines/codex/codexReaderProcess.js')).runCodexReader],
  ['engine-others', async () => (await import('./engines/others/otherEnginesProcess.js')).runOtherEngines],
  ['search', async () => (await import('./services/searchProcess.js')).runSearchService],
  ['viewers', async () => (await import('./services/viewersProcess.js')).runViewersService],
  ['workspaces', async () => (await import('./services/workspacesProcess.js')).runWorkspacesService],
  ['usage', async () => (await import('./services/usageProcess.js')).runUsageService],
  ['monitor', async () => (await import('./services/monitorProcess.js')).runMonitorService],
  ['projects', async () => (await import('./services/projectsProcess.js')).runProjectsService],
  ['windowNames', async () => (await import('./services/windowNamesProcess.js')).runWindowNamesService],
  ['engineProbe', async () => (await import('./services/engineProbeProcess.js')).runEngineProbeService],
  ['homeBridge', async () => (await import('./services/homeBridgeProcess.js')).runHomeBridgeService],
  ['accounts', async () => (await import('./services/accountsProcess.js')).runAccountsService],
  ['background', async () => (await import('./services/backgroundProcess.js')).runBackgroundService],
  ['shell', async () => (await import('./services/shellProcess.js')).runShellService],
  ['handoff', async () => (await import('./services/handoffProcess.js')).runHandoffService],
  ['connectors', async () => (await import('./services/connectorsProcess.js')).runConnectorsService],
  ['sharedMachines', async () => (await import('./services/sharedMachinesProcess.js')).runSharedMachinesService],
  ['osDevice', async () => (await import('./services/osDeviceProcess.js')).runOsDeviceService],
  ['machineAddons', async () => (await import('./services/machineAddonsProcess.js')).runMachineAddonsService],
  ['recaps', async () => (await import('./services/recapsProcess.js')).runRecapsService],
  ['agentCleanup', async () => (await import('./services/agentCleanupProcess.js')).runAgentCleanupService],
  ['store', async () => (await import('./services/storeProcess.js')).runStoreService],
  // In the edge host since 2026-10-12; alone in a process of its own when a master from before starts it on this build.
  ['messages', async () => (await import('./services/messagesProcess.js')).runMessagesService],
  ['sharing', async () => (await import('./services/sharingProcess.js')).runSharingService],
  ['orchestrator', async () => (await import('./services/orchestratorProcess.js')).runOrchestratorService],
  ['memory', async () => (await import('./services/memoryProcess.js')).runMemoryService],
  ['router', async () => (await import('./services/routerProcess.js')).runRouterService],
  ['cloud', async () => (await import('./services/cloudProcess.js')).runCloudService],
  // Not a service the core knows: the master runs it beside them (harnessd/services.ts `UPDATER_HOST`).
  ['updater', async () => (await import('./services/updaterProcess.js')).runUpdaterService],
  ['gateway', async () => (await import('./gateway/gatewayProcess.js')).runGatewayService],
  ['models', async () => (await import('./services/modelsProcess.js')).runModelsService],
  ['devices', async () => (await import('./services/devicesProcess.js')).runDevicesService],
  ['wifi', async () => (await import('./services/wifiProcess.js')).runWifiService],
  ['agentBrowser', async () => (await import('./services/agentBrowserProcess.js')).runAgentBrowserService],
])

export interface ServiceProcessDeps {
  runners?: ReadonlyMap<string, () => Promise<Runner>>
  /** The process the services run in; swapped in tests for one that touches no channel, signal or exit. */
  host?: (options: ServiceHostOptions) => ServiceHost
  exit?: (code: number) => never
  /** What ends the process on an error nothing caught, under its tag (lib/log.ts `exitOnFatal`). */
  fatal?: (tag: string) => void
}

/**
 * Run the services [named] (`search`, or `workspaces,usage`) until the master stops them. A name this build
 * does not know is skipped, and with none it knows it exits 2. Exits 1 when none of them starts, as a lone
 * service whose start threw always did: the process ends, and the master decides whether to try again. Never
 * by throwing on: Node would print the error whole, its words and its stack, into the daemon's log.
 */
export async function startServiceProcess(named: string | undefined, deps: ServiceProcessDeps = {}): Promise<ServiceProcess> {
  // First, before any service starts a child that would inherit them: the viewers' servers, an engine's
  // app-server, a one-shot engine run (lib/harnessdEnv.ts). Read through `harnessdEnv()` from here on.
  holdHarnessdEnv()
  const runners = deps.runners ?? SERVICE_RUNNERS
  const exit = deps.exit ?? ((code: number) => process.exit(code))
  const fatal = deps.fatal ?? ((tag: string) => exitOnFatal(tag, 2))
  const asked = [...new Set((named ?? '').split(',').map((name) => name.trim()).filter(Boolean))]
  // A master from an older build can start this one, during an update, still asking for services it no longer
  // has: refusing them all would take down every service the host shares with them, retried until parked.
  const names = asked.filter((name) => runners.has(name))
  const skipped = asked.filter((name) => !runners.has(name))
  const socketPath = unixSocketPath(env.ADAPTER_DATA_DIR, env.PORT)
  if (!names.length) {
    console.error(`[service] ${skipped[0] ?? '(none)'}: no such service in this build`)
    return exit(2)
  }
  // The updater never reaches the core: it tells the master. Without a socket (a data folder too deep for
  // one) it still runs, or that machine would never get the update that fixes it.
  if (!socketPath && names.some((name) => !BESIDE_THE_CORE.has(name))) {
    console.error(`[service] ${names.join(',')}: the core has no local socket to reach`)
    return exit(2)
  }
  // The master names the process (`edge` for the services it shares); a process started by hand is named for what
  // it runs. The name is on its lines in the log. What ps and Activity Monitor call it is the hard link it was
  // exec'd through (harnessd/processName.ts), never a title: on macOS a title put the process's environment where
  // `pgrep -f` reads its arguments (architecture.processTitle.spec.ts).
  const processName = harnessdEnv().HARNESSD_SERVICE || names.join(',')
  // Its lines share the daemon's log with the master's: a write a full disk refuses is dropped, not fatal.
  ignoreLogWriteErrors()
  // And an error nothing caught is one line of its kind there, then exit 1 for the master to restart it: Node's own
  // report is its message and stack. Before any service loads, the gateway's among them.
  fatal(`[service ${processName}]`)
  // As every daemon process did at load: a service that runs `ps` or `git` must not get mangled output.
  ensureUtf8Locale()
  // Its lines go to the daemon's log between the core's and the master's, which are stamped: unstamped,
  // a service's said nothing of when.
  installTimestampedConsole()
  if (skipped.length) console.error(`[service] skipped, not in this build: ${skipped.join(',')}`)
  // Before any service connects: the sign-in's renewal, the link, the relays and the dial's requests alike.
  const forgetBackendAddress = keepBackendAddress(env.BACKEND_WS_URL)
  const loaded = await Promise.all(names.map(async (name) => [name, await runners.get(name)!()] as const))
  const options: ServiceProcessOptions = {
    dataDir: env.ADAPTER_DATA_DIR,
    socketPath: socketPath ?? '',
    machineId: readOrMintComputerId(env.ADAPTER_COMPUTER_ID_FILE, env.ADAPTER_COMPUTER_ID),
    token: harnessdEnv().HARNESSD_SERVICE_TOKEN ?? '',
  }
  const running: ServiceProcess[] = []
  for (const [name, run] of loaded) {
    try {
      running.push(run(options))
    } catch (error) {
      // One service that cannot start is off, and the others in its process run on: the core answers its
      // requests SERVICE_UNAVAILABLE, as for any service that is down. In-process, the core's host does
      // the same with a start that throws (core/serviceHost.ts).
      console.error(`[service ${name}] did not start · ${errorKind(error)}`)
    }
  }
  if (!running.length) return exit(1)
  const host = (deps.host ?? hostServices)({ name: processName, services: names })
  for (const service of running) host.add(service)
  return {
    stop: () => Promise.allSettled(running.map((service) => Promise.resolve().then(() => service.stop()))).then(forgetBackendAddress),
  }
}
