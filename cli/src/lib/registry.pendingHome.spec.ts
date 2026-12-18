/** A restart into another home of the engine: the record before the old engine stops, and the publication that settles it. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RegisteredSession } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

const write = vi.hoisted(() => ({ refuse: undefined as string | undefined, images: 0 }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    actual.renameSync(...args)
    if (/[\\/]registry\.json$/.test(String(args[1]))) write.images++
  } }
})
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', async original => {
  const actual = await deadline.slowSyncFsPromises(original)
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    if (write.refuse && /[\\/]registry\.json\..*\.tmp$/.test(String(args[0]))) throw Object.assign(new Error(write.refuse), { code: write.refuse })
    return actual.open(...args)
  } }
})
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine.
await import('./registry.js')

type Engine = 'claude' | 'codex'
const engines: Engine[] = ['claude', 'codex']
const id = '33333333-3333-4333-8333-333333333333'
const token = '11111111-1111-1111-1111-111111111111', otherToken = '22222222-2222-2222-2222-222222222222'
const runtime = { backend: 'tmux' as const, paneId: '%70' }
const oldProcess = { pid: 7001, startMarker: 'old', executable: '/fixture/engine' }
const newProcess = { pid: 7002, startMarker: 'new', executable: '/fixture/engine' }
let root: string, homeA: string, homeB: string, lib: typeof import('./registry.js')
/** The conversation's file in [home]. */
const at = (engine: Engine, home: string) => engine === 'claude'
  ? join(home, 'projects', 'fixture', `${id}.jsonl`) : join(home, 'sessions', '2026', `rollout-${id}.jsonl`)
const disk = (): RegisteredSession[] => JSON.parse(readFileSync(join(root, 'data', 'registry.json'), 'utf8'))

beforeEach(async () => {
  // No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'registry-pending-home-')))
  homeA = join(root, 'home-a'); homeB = join(root, 'home-b')
  vi.stubEnv('ADAPTER_DATA_DIR', join(root, 'data'))
  vi.stubEnv('CLAUDE_PROJECTS_DIR', join(homeA, 'projects')); vi.stubEnv('CODEX_HOME', homeA)
  for (const engine of engines) for (const home of [homeA, homeB]) {
    mkdirSync(dirname(at(engine, home)), { recursive: true })
    writeFileSync(at(engine, home), JSON.stringify({ type: 'session_meta', payload: { id, cwd: root, source: 'cli' } }) + '\n')
  }
  mkdirSync(join(root, 'data'))
  // Claude Code's homes are all known ones; a Codex row names its own.
  writeFileSync(join(root, 'data', 'engine-homes.json'), JSON.stringify({ claude: [homeB], codex: [] }), { mode: 0o600 })
  vi.resetModules(); lib = await import('./registry.js')
  lib.registry.load()
})
afterEach(async () => {
  write.refuse = undefined
  await lib.registry.flush().catch(() => {})
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules()
  rmSync(root, { recursive: true, force: true })
})

/** An agent in home A, bound to its conversation and then restarted there: the row a restart into home B begins from. */
async function running(engine: Engine): Promise<RegisteredSession> {
  const { registry } = lib
  const { agentId } = (await registry.openPendingAgent({ engine, runtimes: [runtime], cwd: root, ...(engine === 'codex' ? { codexHome: homeA } : {}) }))!
  registry.updateProcessIdentity(agentId, oldProcess)
  expect(await registry.register({ engine, sessionId: id, transcriptPath: at(engine, homeA), cwd: root, runtimes: [runtime],
    processIdentity: oldProcess })).not.toBeNull()
  expect((await registry.confirmLaunch(agentId, { processIdentity: oldProcess })).state).toBe('confirmed')
  await registry.flush()
  write.images = 0
  return structuredClone(registry.byAgent(agentId)!)
}

it.each(engines)('records the new launch, its home and no process before the old engine stops, and the row keeps its own home: %s', async engine => {
  const { registry, homeFacts } = lib, row = await running(engine), [saved] = disk()
  const home = homeFacts(row, homeB, at(engine, homeB))
  const recorded = { launch: { state: 'starting', nativeToken: token, home }, processIdentity: null, resumeOnly: true }
  expect(await registry.beginHomeRestart(row.agentId, token, home)).toEqual({ ...row, ...recorded })
  expect(disk()).toEqual([{ ...saved, ...recorded }])
  expect(write.images).toBe(1)
  // A late hook of the old engine no longer finds the row by its process.
  expect(registry.byProcess(engine, oldProcess)).toBeUndefined()
})

it('leaves the row and the disk as they were when the record cannot be written', async () => {
  const { registry, homeFacts } = lib, row = await running('claude'), saved = disk()
  write.refuse = 'ENOSPC'
  await expect(registry.beginHomeRestart(row.agentId, token, homeFacts(row, homeB, at('claude', homeB)))).rejects.toThrow('ENOSPC')
  write.refuse = undefined
  expect(registry.byAgent(row.agentId)).toEqual(row)
  await registry.flush()
  expect(disk()).toEqual(saved)
})

it.each<[string, (agentId: string) => void]>([
  ['another launch', agentId => { lib.registry.setLaunch(agentId, { state: 'starting', nativeToken: otherToken }) }],
  ['another process', agentId => { lib.registry.updateProcessIdentity(agentId, newProcess) }],
])('records nothing over a row changed since: %s', async (_change, change) => {
  const { registry, homeFacts, RegistryOwnershipChanged } = lib, row = await running('claude')
  // Once the image is prepared: the last moment before it is published.
  await expect(registry.beginHomeRestart(row.agentId, token, homeFacts(row, homeB, at('claude', homeB)),
    { refresh: async () => change(row.agentId) })).rejects.toBeInstanceOf(RegistryOwnershipChanged)
  await registry.flush()
  expect(disk()[0]!.launch).not.toHaveProperty('home')
  expect(disk()[0]).not.toHaveProperty('resumeOnly')
  expect(disk()[0]!.processIdentity).not.toBeNull()
})

it('records nothing for a token or a home that would not be read back, nor for an agent that is gone', async () => {
  const { registry, homeFacts } = lib, row = await running('claude'), home = homeFacts(row, homeB, at('claude', homeB))
  expect(await registry.beginHomeRestart(row.agentId, 'no-token', home)).toBeNull()
  expect(await registry.beginHomeRestart(row.agentId, token, { ...home, home: 'home-b' })).toBeNull()
  expect(await registry.beginHomeRestart('gone', token, home)).toBeNull()
  expect(write.images).toBe(0)
  expect(registry.byAgent(row.agentId)).toEqual(row)
})

it('a launch in the row\'s own home ends the pending one', async () => {
  const { registry, homeFacts } = lib, row = await running('claude')
  await registry.beginHomeRestart(row.agentId, token, homeFacts(row, homeB, at('claude', homeB)))
  expect((await registry.beginNativeDispatch(row.agentId, otherToken))?.launch).toEqual({ state: 'starting', nativeToken: otherToken })
  expect(disk()[0]).toMatchObject({ launch: { state: 'starting', nativeToken: otherToken }, processIdentity: null, resumeOnly: true })
  expect(disk()[0]!.launch).not.toHaveProperty('home')
})
