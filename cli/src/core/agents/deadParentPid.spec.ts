/**
 * A plain terminal whose shell was given the pid of a dead process. Windows never re-parents a process and gives pids out
 * again, so what the dead process started still names that pid as its parent. From the pty host's table to the close of
 * the terminal.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStopAgentService } from '../../lib/stopAgentService.js'
import { setAgentSignaller } from '../../lib/processSignals.js'
import { setProcessTableSource } from '../../lib/processTable.js'
import { registry } from '../../lib/registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from '../../lib/registryPersistence.js'
import { AgentRestartCoordinator } from '../../lib/restartAgent.js'
import { stoppedAgents } from '../../lib/stoppedAgents.js'
import { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import { windowsProcessRows } from '../../lib/windows/processTable.js'
import type { PtyHostClient } from '../../lib/ptyHost/client.js'
import { removeRegistryAgent } from '../../testing/registryFixtures.js'
import { createDiscoveryHandlers, type DiscoveryDeps } from './discovery.js'

// The rows' pids are made up: no image is read for them.
vi.mock('../../lib/processTable.js', async (real) => ({ ...await real<typeof import('../../lib/processTable.js')>(), enrichProcessRows: vi.fn(async (rows: unknown) => rows) }))
// Nor is one of them asked what conversation it holds.
vi.mock('../../lib/captureResumeIdentity.js', () => ({ captureResumeIdentity: async (session: unknown) => session }))
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))

const process_ = (pid: number, parentPid: number, executable: string, started: number) =>
  ({ pid, parentPid, executable, startMarker: `w:${134_431_496_000_000_000 + started * 10_000_000}`, args: executable })
const at = (paneId: string) => ({ backend: 'ptyhost' as const, instance: 'p2', paneId })
/** The dead process's pid, the plain terminal's shell's ten minutes on. */
const DEAD = 5000
const HOST = process_(80, DEAD, 'harness-pty.exe', 0)
const SHELL = process_(DEAD, HOST.pid, 'powershell.exe', 600)

let roots: { paneId: string; rootPid: number }[]
let table: ReturnType<typeof process_>[]
const closed: string[] = [], signalled: number[] = []
const backend = {
  kind: 'ptyhost', instanceId: 'ptyhost:p2',
  inventory: async () => ({ state: 'available', roots: roots.map(({ paneId, rootPid }) => ({ runtime: at(paneId), rootPid, cwd: 'C:\\work' })) }),
  rootProcess: async (runtime: { paneId: string }) => roots.find(({ paneId }) => paneId === runtime.paneId)?.rootPid ?? 'missing',
  validate: async () => ({ state: 'alive' }), paneState: async () => ({ dead: false }),
  kill: async (runtime: { paneId: string }) => { closed.push(runtime.paneId); return { state: 'succeeded', dispatch: 'executed' } },
} as unknown as TerminalBackend

/** One discovery pass over [rows], as the pty host lists them. */
async function pass(rows: ReturnType<typeof process_>[]): Promise<void> {
  table = rows
  const client = { call: async () => ({ state: 'ok', value: { rows: table } }) } as unknown as PtyHostClient
  setProcessTableSource(() => windowsProcessRows(client))
  const terminals = { backendFor: () => backend }
  const deps = { registry, terminals, stoppedAgents, stopping: () => false, restoreDegraded: () => false, bindDue: async () => false,
    bindObservedAgent: async () => undefined, attachSession: async () => true } as Partial<DiscoveryDeps>
  // What a pass tells the rest of the core, which this spec does not ask about.
  const handlers = createDiscoveryHandlers(new Proxy(deps, { get: (of, name) => Reflect.get(of, name)
    ?? (name === 'current' ? undefined : name === 'input' || name === 'deviceInput' ? { forget: () => {} }
      : name === 'questionWatcher' ? { stop: () => {} } : () => {}) }) as DiscoveryDeps)
  await new TerminalAgentReconciler({ current: () => registry.list(), backends: [backend], backendOrder: ['ptyhost'], ...handlers }).trigger()
}

const close = (agentId: string) => createStopAgentService({ registry, stoppedAgents, restartJobs: new AgentRestartCoordinator(), stopJobs: new Map(),
  backendFor: () => backend, serverOf: async () => undefined,
  agentReconciler: { suppress: () => {}, holdRoute: () => {}, releaseRoute: () => {}, nudge: () => {} },
  forgetSession: async (id, options) => { await registry.confirmEngineExit(id, 'remove', options.authority) },
  markDeleted: () => {}, clearDeleted: () => {}, stopNative: async () => {} } as Parameters<typeof createStopAgentService>[0])(agentId)

const plainTerminal = async () => {
  const { agentId } = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [at('%9')], cwd: 'C:\\work' }))!
  await registry.confirmLaunch(agentId, { processIdentity: null })
  return agentId
}

beforeEach(() => {
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  vi.stubEnv('PATH', '')
  // Every pid of the table runs, whatever this computer's do.
  vi.spyOn(process, 'kill').mockReturnValue(true)
  closed.length = 0
  signalled.length = 0
  setAgentSignaller((pid) => { signalled.push(pid); table = table.filter((row) => row.pid !== pid) })
})
afterEach(async () => {
  setProcessTableSource(null)
  setAgentSignaller(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  for (const entry of registry.list()) await removeRegistryAgent(registry, entry.agentId)
  await registry.flush()
})

it.each(['claude', 'codex', 'muse'])('a %s in a window of the person\'s own is not the terminal\'s', async (engine) => {
  roots = [{ paneId: '%9', rootPid: DEAD }]
  const agentId = await plainTerminal()
  await pass([HOST, SHELL, process_(70, DEAD, 'WindowsTerminal.exe', 0), process_(71, 70, 'powershell.exe', 1), process_(72, 71, `${engine}.exe`, 2)])
  const taken = registry.byAgent(agentId)?.engine
  await close(agentId)
  expect({ taken, signalled, closed }).toEqual({ taken: 'terminal', signalled: [], closed: ['%9'] })
})

it('an agent of another pane is not the terminal\'s, nor its pane', async () => {
  roots = [{ paneId: '%3', rootPid: 81 }]
  const ENGINE = process_(81, HOST.pid, 'claude.exe', 2)
  await pass([HOST, ENGINE])
  const [agent] = registry.list()
  expect(agent).toMatchObject({ engine: 'claude', runtimes: [at('%3')] })
  roots.push({ paneId: '%9', rootPid: DEAD })
  const agentId = await plainTerminal()
  await pass([HOST, ENGINE, SHELL]).catch(() => {})
  const panes = () => registry.list().map((row) => [row.agentId, row.engine, row.runtimes.map((runtime) => runtime.paneId)])
  expect(panes()).toEqual([[agent!.agentId, 'claude', ['%3']], [agentId, 'terminal', ['%9']]])
  await close(agentId)
  expect({ signalled, closed, left: panes() }).toEqual({ signalled: [], closed: ['%9'], left: [[agent!.agentId, 'claude', ['%3']]] })
})
