/** A restart into another home of the engine: the record before the old engine stops, and the publication that settles it. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HomeFacts, RegisteredSession } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

const write = vi.hoisted(() => ({ refuse: undefined as string | undefined, images: 0, loseSync: false }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    actual.renameSync(...args)
    if (/[\\/]registry\.json$/.test(String(args[1]))) write.images++
  }, fsyncSync: (fd: number) => {
    if (write.loseSync && write.images) { write.loseSync = false; throw Object.assign(new Error('fixture'), { code: 'EIO' }) }
    return actual.fsyncSync(fd)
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
  write.refuse = undefined; write.loseSync = false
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

/** An agent on its way from home A to [home], recorded, its old engine stopped. */
async function underway(engine: Engine, home = homeB, transcriptPath = at(engine, home)) {
  const row = await running(engine), facts = lib.homeFacts(row, home, transcriptPath)
  expect(await lib.registry.beginHomeRestart(row.agentId, token, facts)).not.toBeNull()
  write.images = 0
  return { agentId: row.agentId, facts }
}

/** A Claude Code agent that has moved to home B, named [home], `resumeOnly` as one resumed before. */
async function moved(home = homeB, transcriptPath = at('claude', homeB)): Promise<RegisteredSession> {
  const { agentId, facts } = await underway('claude', home, transcriptPath)
  expect((await lib.registry.confirmLaunch(agentId, { processIdentity: oldProcess, home: { ...facts, resumeOnly: true } })).state).toBe('confirmed')
  expect(lib.registry.byAgent(agentId)).toMatchObject({ claudeHome: home, claudeConversationHome: null, transcriptPath, resumeOnly: true })
  write.images = 0
  return structuredClone(lib.registry.byAgent(agentId)!)
}

it.each(engines.flatMap(engine => [true, false].map(resumeOnly => [engine, resumeOnly] as const)))(
  'the publication changes the home, the transcript, the mark and resumeOnly in one write: %s, resumeOnly %s', async (engine, resumeOnly) => {
    const { registry } = lib, { agentId, facts } = await underway(engine), [{ resumeOnly: _recorded, ...saved }] = disk() as [RegisteredSession]
    const publication = await registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly } })
    const settled = { ...saved, transcriptPath: at(engine, homeB), ...(engine === 'claude' ? { claudeHome: homeB, claudeConversationHome: null } : { codexHome: homeB }),
      ...(resumeOnly ? { resumeOnly } : {}), launch: { state: 'ready' }, processIdentity: newProcess, touchedAt: expect.any(Number) }
    expect(write.images).toBe(1)
    expect(disk()).toEqual([settled])
    expect(publication).toEqual({ state: 'confirmed', entry: registry.byAgent(agentId) })
    expect(registry.byAgent(agentId)).toEqual({ ...settled, evidenceRevision: expect.any(Number) })
  })

it('a conversation back in its own home keeps no mark', async () => {
  const { registry, homeFacts } = lib, row = await moved(), facts = homeFacts(row, null, at('claude', homeA))
  await registry.beginHomeRestart(row.agentId, token, facts)
  expect((await registry.confirmLaunch(row.agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: true } })).state).toBe('confirmed')
  expect(disk()[0]).toMatchObject({ claudeHome: null, transcriptPath: at('claude', homeA) })
  expect(disk()[0]).not.toHaveProperty('claudeConversationHome')
})

// Codex names its rollout by its home's real path, and the list may hold a link to that home. Windows follows no link.
it.skipIf(process.platform === 'win32').each(engines)('takes the transcript\'s real path under a home named through a link: %s', async engine => {
  const link = join(root, 'link-b')
  symlinkSync(homeB, link)
  const { agentId, facts } = await underway(engine, link, at(engine, homeB))
  expect((await lib.registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })).state).toBe('confirmed')
  expect(disk()[0]).toMatchObject({ transcriptPath: at(engine, homeB), [engine === 'claude' ? 'claudeHome' : 'codexHome']: link })
})

it.each<[string, () => Promise<RegisteredSession>, (row: RegisteredSession) => HomeFacts, (() => void)?]>([
  ['the old home\'s, Claude Code', () => running('claude'), row => lib.homeFacts(row, homeB, at('claude', homeA))],
  ['the old home\'s, Codex', () => running('codex'), row => lib.homeFacts(row, homeB, at('codex', homeA))],
  ['the named home\'s, on the way back to the default', () => moved(), row => lib.homeFacts(row, null, at('claude', homeB))],
  ['gone before the write', () => running('claude'), row => lib.homeFacts(row, homeB, at('claude', homeB)), () => rmSync(at('claude', homeB))],
])('changes none of them for a transcript that is not in the home: %s', async (_which, start, factsOf, late) => {
  const { registry } = lib, row = await start(), facts = factsOf(row)
  await registry.beginHomeRestart(row.agentId, token, facts)
  const recorded = disk(), held = structuredClone(registry.byAgent(row.agentId))
  await expect(registry.confirmLaunch(row.agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } },
    { refresh: async () => late?.() })).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE', message: expect.stringContaining('not in the home') })
  expect(registry.byAgent(row.agentId)).toEqual(held)
  await registry.flush()
  expect(disk()).toEqual(recorded)
})

// The default holds each adopted home, so the home a row leaves may be one of them by another name.
it.skipIf(process.platform === 'win32').each([
  ['refuses the transcript of the home the row leaves, named through a link', () => homeB, false],
  ['takes the default\'s own when the row leaves the same folder by another name', () => homeA, true],
] as const)('on the way back to the default, %s', async (_what, home, taken) => {
  const link = join(root, 'link'), transcriptPath = at('claude', home())
  symlinkSync(home(), link)
  const { registry, homeFacts } = lib, row = await moved(link, transcriptPath), facts = homeFacts(row, null, transcriptPath)
  await registry.beginHomeRestart(row.agentId, token, facts)
  const publication = registry.confirmLaunch(row.agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: true } })
  if (taken) expect(await publication).toMatchObject({ state: 'confirmed', entry: { claudeHome: null, transcriptPath } })
  else await expect(publication).rejects.toThrow('not in the home')
})

it.each<[string, () => Promise<RegisteredSession>, (row: RegisteredSession) => string | null]>([
  ['Claude Code in the default home', () => running('claude'), () => null],
  ['Claude Code moved before', () => moved(), () => homeB],
  ['Codex', () => running('codex'), () => homeA],
])('published with the old facts, the row is as before the record: %s', async (_which, start, home) => {
  const { registry, homeFacts } = lib, row = await start(), [saved] = disk()
  const homeC = join(root, 'home-c')
  expect(await registry.beginHomeRestart(row.agentId, token, homeFacts(row, homeC, at(row.engine as Engine, homeC)))).not.toBeNull()
  expect(await registry.confirmLaunch(row.agentId, { processIdentity: oldProcess,
    home: { ...homeFacts(row, home(row), row.transcriptPath!), resumeOnly: row.resumeOnly === true } })).toMatchObject({ state: 'confirmed' })
  expect(disk()).toEqual([{ ...saved, touchedAt: expect.any(Number) }])
  expect(registry.byAgent(row.agentId)).toEqual({ ...row, touchedAt: expect.any(Number) })
})

it.each(engines)('a publication that names no home leaves the pending one pending, each time: %s', async engine => {
  const { registry } = lib, { agentId, facts } = await underway(engine), [saved] = disk()
  for (let look = 0; look < 2; look++) {
    expect(await registry.confirmLaunch(agentId, { processIdentity: newProcess })).toMatchObject({ state: 'confirmed' })
    expect(disk()).toEqual([{ ...saved, launch: { state: 'ready', home: facts }, processIdentity: newProcess, touchedAt: expect.any(Number) }])
  }
})

it('a publication that waited behind discovery\'s of the same engine still settles the home', async () => {
  const { registry } = lib, { agentId, facts } = await underway('claude')
  const peer = registry.confirmLaunch(agentId, { processIdentity: newProcess, runtimes: [runtime] })
  const own = registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })
  expect(await peer).toMatchObject({ state: 'confirmed', entry: { claudeHome: null, launch: { state: 'ready', home: facts } } })
  expect(await own).toMatchObject({ state: 'confirmed', entry: { claudeHome: homeB, transcriptPath: at('claude', homeB) } })
  expect(disk()[0]!.launch).toEqual({ state: 'ready' })
})

// No folder is synced on Windows.
it.skipIf(process.platform === 'win32')('confirms the same facts after one lost directory sync', async () => {
  const { registry } = lib, { agentId, facts } = await underway('claude')
  write.loseSync = true
  expect(await registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } }))
    .toMatchObject({ state: 'confirmed', entry: { claudeHome: homeB, claudeConversationHome: null, transcriptPath: at('claude', homeB) } })
  expect(write.images).toBe(2)
  expect(disk()[0]).toMatchObject({ claudeHome: homeB, claudeConversationHome: null, transcriptPath: at('claude', homeB), launch: { state: 'ready' } })
})
