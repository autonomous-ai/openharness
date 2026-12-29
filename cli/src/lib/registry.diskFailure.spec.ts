import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { DiscoveryDeps } from '../core/agents/discovery.js'
import { namesTheDisk } from '../harnessd/supervisor.js'
import { errorKind } from './log.js'
import type { registry as Registry } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'
import type { DiscoveredTerminalAgent } from './terminalAgentDiscovery.js'
import { terminalRouteKey } from './terminalRuntime.js'

/** Opens of the registry's and the names' files, and the images a write began among them, refused ones included. */
const opened = vi.hoisted(() => ({ files: 0, images: 0 }))
const refuse = vi.hoisted(() => ({ code: undefined as string | undefined, directorySync: undefined as string | undefined,
  ownModes: undefined as string | undefined, read: undefined as string | undefined }))
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', async original => {
  const actual = await deadline.slowSyncFsPromises(original)
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const image = /\/(registry|agent-names)\.json\..*\.tmp$/.test(String(args[0]))
    if (image) opened.images++
    if (image || /[\\/](registry|agent-names)\.json$/.test(String(args[0]))) opened.files++
    if (refuse.code && image) {
      throw Object.assign(new Error(`${refuse.code}: fixture, open '${String(args[0])}'`), { code: refuse.code })
    }
    return actual.open(...args)
  } }
})

// After the rename: the folder's fsync, where the write is on disk but unconfirmed. Also the own-modes marker's write
// and the registry's read, each refused on its own (a sandbox, a full disk).
vi.mock('./secureState.js', async original => {
  const actual = await original<typeof import('./secureState.js')>()
  return { ...actual, syncStateDirectory: (...args: Parameters<typeof actual.syncStateDirectory>) => {
    if (refuse.directorySync) throw Object.assign(new Error(`${refuse.directorySync}: fixture, fsync '${args[0]}'`), { code: refuse.directorySync })
    return actual.syncStateDirectory(...args)
  }, atomicWriteJson: (...args: Parameters<typeof actual.atomicWriteJson>) => {
    if (refuse.ownModes && basename(String(args[0])) === 'registry-own-modes') {
      throw Object.assign(new Error(`${refuse.ownModes}: fixture, open '${String(args[0])}'`), { code: refuse.ownModes })
    }
    return actual.atomicWriteJson(...args)
  }, readPrivateStateFile: (...args: Parameters<typeof actual.readPrivateStateFile>) => {
    if (refuse.read && basename(String(args[0])) === 'registry.json') {
      throw Object.assign(new Error(`${refuse.read}: fixture, open '${String(args[0])}'`), { code: refuse.read })
    }
    return actual.readPrivateStateFile(...args)
  } }
})
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine. Each test
// still imports fresh modules (vi.resetModules), now from the warm transform cache.
await Promise.all([import('./registry.js'), import('./terminalAgentReconciler.js'), import('../core/agents/discovery.js')])

let directory: string
let registry: typeof Registry
let AtomicWriteUnconfirmed: typeof import('./secureState.js').AtomicWriteUnconfirmed
const input = { agentId: 'persisted-agent', engine: 'claude' as const, tmuxPane: '%1',
  processIdentity: { pid: 101, executable: '/fixture/claude', startMarker: 'fixture-101' } }
beforeEach(async () => {
  // No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  vi.resetModules()
  directory = mkdtempSync(join(tmpdir(), 'registry-disk-'))
  for (const key of ['ADAPTER_DATA_DIR', 'CLAUDE_PROJECTS_DIR', 'CODEX_HOME', 'CURSOR_HOME']) vi.stubEnv(key, directory)
  registry = (await import('./registry.js')).registry
  AtomicWriteUnconfirmed = (await import('./secureState.js')).AtomicWriteUnconfirmed
  registry.load()
  await registry.openProcessAgent(input)
  await registry.flush()
})
afterEach(async () => {
  refuse.code = undefined
  refuse.directorySync = undefined
  refuse.ownModes = undefined
  refuse.read = undefined
  await registry.flush().catch(() => {})
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it.each(['EACCES', 'ENOSPC'])('a save refused with %s logs that code, and no path', async (code) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  refuse.code = code
  registry.setActive(input.agentId, false) // save(): logged, never thrown
  await registry.flush().catch(() => {})
  const lines = error.mock.calls.map((call) => call.map(String).join(' '))
  expect(lines).toContain(`[registry] save failed · ${code}`)
  expect(lines.join('\n')).not.toContain(directory)
})

it.each(['ENOSPC', 'EROFS'])('a strict save refused with %s keeps the disk code for the log, off the message', async (code) => {
  refuse.code = code
  const failure = await registry.transaction(() => { registry.setActive(input.agentId, false) }).catch((error: Error) => error)
  expect(errorKind(failure)).toBe(`RegistryPersistenceUnavailable ${code}`)
  expect((failure as { code?: unknown }).code).toBeUndefined()
})

it('a names save refused with ENOSPC logs the type and the disk code', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await registry.rename(input.agentId, 'Chosen name')
  refuse.code = 'ENOSPC'
  // An inherited name has no request to answer: saveNames() logs its failure, never throws it.
  registry.inheritName(input.agentId, 'next-session')
  await registry.flush().catch(() => {})
  expect(error.mock.calls.map((call) => call.map(String).join(' ')))
    .toContain('[registry] save names failed · RegistryPersistenceUnavailable ENOSPC')
})

it.each([
  ['ENOSPC', 'registry storage has no available space (ENOSPC)'],
  ['EDQUOT', 'registry storage has no available space (EDQUOT)'],
  ['EROFS', 'registry storage is read-only (EROFS)'],
])('a strict save refused with %s says so in words the master reads as the disk', async (code, words) => {
  refuse.code = code
  // The core's own startup save (core/main.ts): every row marked dormant, in one transaction.
  const failure = await registry.transaction(() => { registry.setActive(input.agentId, false) }).catch((error: Error) => error)
  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toBe(`Registry persistence unavailable: ${words}`)
  expect(namesTheDisk((failure as Error).message)).toBe(true)
  expect((failure as Error).message).not.toContain(directory)
})

it.each([['EIO', 'registry storage write failed'], ['EACCES', 'registry storage access was refused']])(
  'a save refused with %s still does not name the disk', async (code, words) => {
    refuse.code = code
    const failure = await registry.transaction(() => { registry.setActive(input.agentId, false) }).catch((error: Error) => error)
    expect((failure as Error).message).toBe(`Registry persistence unavailable: ${words}`)
    expect(namesTheDisk((failure as Error).message)).toBe(false)
  })

it.each([
  ['ENOSPC', 'has no available space (ENOSPC)'],
  ['EDQUOT', 'has no available space (EDQUOT)'],
  ['EROFS', 'is read-only (EROFS)'],
])('a save left unconfirmed by %s after its rename still names the disk', async (code, words) => {
  refuse.directorySync = code
  const rows = await registry.transaction(() => { registry.setActive(input.agentId, false) }).catch((error: Error) => error)
  const names = await registry.rename(input.agentId, 'Renamed').catch((error: Error) => error)
  for (const [failure, subject] of [[rows, 'registry storage'], [names, 'name storage']] as const) {
    expect(failure).toBeInstanceOf(AtomicWriteUnconfirmed)
    expect((failure as Error).message).toBe(`Registry persistence unavailable: ${subject} ${words}`)
    expect(namesTheDisk((failure as Error).message)).toBe(true)
    expect((failure as Error).message).not.toContain(directory)
  }
})

describe('the own-modes marker', () => {
  const second = { agentId: 'second-agent', engine: 'claude' as const, tmuxPane: '%2',
    processIdentity: { pid: 102, executable: '/fixture/claude', startMarker: 'fixture-102' } }
  let lines: () => string[]
  let marker: string
  // A second registry module over the same folder, as the next process (status, a restarted daemon) loads it.
  async function freshRegistry(): Promise<typeof Registry> {
    await registry.flush()
    vi.resetModules()
    registry = (await import('./registry.js')).registry
    return registry
  }
  beforeEach(() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    lines = () => error.mock.calls.map((call) => call.map(String).join(' '))
    marker = join(directory, 'registry-own-modes')
  })

  it('a refused write with no registry.json never throws from load and leaves the registry writable', async () => {
    const fresh = await freshRegistry()
    rmSync(join(directory, 'registry.json'))
    rmSync(marker, { force: true })
    refuse.ownModes = 'EPERM'
    expect(() => fresh.load()).not.toThrow()
    expect(await fresh.openProcessAgent(input)).not.toBeNull()
    await fresh.flush()
    expect(existsSync(join(directory, 'registry.json'))).toBe(true)
    expect(existsSync(marker)).toBe(false)
    expect(lines()).toContain('[registry] own-modes marker not written · EPERM')
    expect(lines().join('\n')).not.toContain(directory)
  })

  it('a refused write keeps the saved rows and never reads as an unreadable registry', async () => {
    const fresh = await freshRegistry()
    rmSync(marker)
    refuse.ownModes = 'EPERM'
    fresh.load()
    expect(fresh.byAgent(input.agentId)).toBeDefined()
    expect(lines().join('\n')).not.toContain('registry is unreadable')
    // Not blocked from writing: a second agent is admitted and saved.
    expect(await fresh.openProcessAgent(second)).not.toBeNull()
  })

  it('a refused write is logged once over two loads', async () => {
    const fresh = await freshRegistry()
    rmSync(marker)
    refuse.ownModes = 'EPERM'
    fresh.load()
    fresh.load()
    expect(lines().filter((line) => line.includes('own-modes marker not written'))).toHaveLength(1)
  })

  it('a registry.json whose read is refused still blocks writes and says it is unreadable', async () => {
    refuse.read = 'EACCES'
    const fresh = await freshRegistry()
    fresh.load()
    expect(lines()).toContain('[registry] registry is unreadable; refusing to overwrite it: EACCES')
    expect(await fresh.openProcessAgent(second)).toBeNull()
  })
})

// A pass saved every row it saw until #5674, changed or not, and that was the only retry of a write that had failed. A
// daemon that ends with no flush (a crash, a power cut) restarts from the file alone.
describe('a write that failed is made again by the next pass, though no agent changed', () => {
  const plan = { id: '12345678-1234-1234-1234-123456789012', identity: 'fixture-owner', requestedAt: 1790900000000, state: 'waiting' as const }
  const saved = () => (JSON.parse(readFileSync(join(directory, 'registry.json'), 'utf8')) as Array<Record<string, unknown>>)
    .find((row) => row.agentId === input.agentId)!
  const names = () => JSON.parse(readFileSync(join(directory, 'agent-names.json'), 'utf8')) as Record<string, string>
  const seen: DiscoveredTerminalAgent = { engine: 'claude', cwd: '/work', processIdentity: input.processIdentity, args: '/fixture/claude',
    resumeSessionId: null, runtimes: [{ backend: 'tmux', paneId: input.tmuxPane }], primaryRuntimeKey: terminalRouteKey({ backend: 'tmux', paneId: input.tmuxPane }) }

  /** The reconciler over the real registry and the real discovery, wired as core/main.ts does, its one agent settled. */
  async function settled() {
    const { TerminalAgentReconciler } = await import('./terminalAgentReconciler.js')
    const { createDiscoveryHandlers } = await import('../core/agents/discovery.js')
    const handlers = createDiscoveryHandlers({ registry, attach: vi.fn(), bindObservedAgent: async () => {}, bindDue: async () => false,
      terminals: { backendFor: () => undefined },
    } as unknown as DiscoveryDeps)
    const agents = [seen]
    const onObserved = vi.fn(handlers.onObserved)
    const reconciler = new TerminalAgentReconciler({ current: () => registry.list(), backends: [], backendOrder: ['tmux'],
      transaction: (apply) => registry.transaction(apply),
      probe: async () => ({ processTableAvailable: true, agents: [...agents], ambiguousPlacements: new Set<string>(), targets: [
        { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: seen.runtimes[0]!, rootPid: 1, cwd: '/work' }] } }] }),
      ...handlers, onObserved })
    registry.byAgent(input.agentId)!.sessionId = 'bound-session'
    await registry.flush()
    for (let pass = 0; pass < 2; pass++) await reconciler.trigger()
    onObserved.mockClear()
    opened.files = opened.images = 0
    return { reconciler, agents, onObserved }
  }
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it.each<[string, (run: Awaited<ReturnType<typeof settled>>) => Promise<unknown>, () => unknown, unknown]>([
    ['a row saved outside a pass', async () => {
      refuse.code = 'ENOSPC'
      registry.setCwd(input.agentId, '/moved')
      await registry.flush().catch(() => {})
    }, () => saved().cwd, '/moved'],
    ['a row the pass itself changed', async (run) => {
      refuse.code = 'ENOSPC'
      run.agents[0] = { ...seen, args: '/fixture/claude --dangerously-skip-permissions' }
      await run.reconciler.trigger()
    }, () => saved().bypassPermission, true],
    ['a row whose save found the write queue full', async () => {
      // Renames whose owner is gone by their turn: they fill the queue and write nothing.
      const filled = Array.from({ length: 66 }, () => registry.rename(input.agentId, 'Never', { current: () => false }))
      registry.setCwd(input.agentId, '/moved')
      await Promise.allSettled(filled)
    }, () => saved().cwd, '/moved'],
    ['a name', async () => {
      await registry.rename(input.agentId, 'Chosen name')
      refuse.code = 'ENOSPC'
      registry.inheritName('bound-session', 'next-session')
      await registry.flush().catch(() => {})
    }, () => names()['next-session'], 'Chosen name'],
    // The file holds the close its caller was told had failed: a restart would carry it out.
    ['a close left unconfirmed after its rename, taken back', async () => {
      refuse.directorySync = 'EIO'
      await expect(registry.setClosePlan(input.agentId, plan)).rejects.toBeInstanceOf(AtomicWriteUnconfirmed)
      expect(saved().closePlan).toEqual(plan)
    }, () => saved().closePlan, undefined],
  ])('%s', async (_what, fail, onDisk, want) => {
    const run = await settled()
    await fail(run)
    expect(onDisk()).not.toEqual(want)
    refuse.code = refuse.directorySync = undefined
    await run.reconciler.trigger()
    expect(onDisk()).toEqual(want)
  })

  it.each<[string, () => void]>([
    ['nothing was saved', () => {}],
    ['a save landed', () => { registry.setCwd(input.agentId, '/moved') }],
    ['a save found nothing to write', () => { registry.updateProcessIdentity(input.agentId, input.processIdentity) }],
  ])('with nothing unsaved, a pass applies nothing and opens no file: %s', async (_what, save) => {
    const run = await settled()
    await registry.transaction(save)
    opened.files = 0
    for (let pass = 0; pass < 3; pass++) await run.reconciler.trigger()
    expect(run.onObserved).not.toHaveBeenCalled()
    expect(opened.files).toBe(0)
  })

  it('a registry that may not be written is left alone, and the pass goes on', async () => {
    const run = await settled()
    refuse.code = 'ENOSPC'
    refuse.read = 'EACCES'
    registry.load()
    await registry.deleteSavedNames(['gone']).catch(() => {})
    opened.images = 0
    await run.reconciler.trigger()
    expect(run.reconciler.passes).toBe(3)
    expect(opened.images).toBe(0)
  })

  it('on a disk that stays broken, each pass tries once and the next comes within the activity period', async () => {
    const { RECONCILE_ACTIVITY_MS } = await import('./terminalAgentReconciler.js')
    const timers = deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS, { hold: [RECONCILE_ACTIVITY_MS] })
    const run = await settled()
    await run.reconciler.start(30_000)
    try {
      refuse.code = 'ENOSPC'
      registry.setCwd(input.agentId, '/moved')
      await registry.flush().catch(() => {})
      opened.images = 0
      for (let pass = 1; pass <= 3; pass++) {
        await run.reconciler.trigger()
        expect(opened.images).toBe(pass)
      }
      refuse.code = undefined
      timers.fire(RECONCILE_ACTIVITY_MS)
      await vi.waitFor(() => expect(saved().cwd).toBe('/moved'))
    } finally { run.reconciler.stop() }
  })
})
