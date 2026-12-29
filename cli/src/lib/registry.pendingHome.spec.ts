/** A restart into another home of the engine: the record before the old engine stops, and the publication that settles it. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Server } from 'node:http'
import type { HomeFacts, RegisteredSession, RegisterInput } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

const write = vi.hoisted(() => ({ refuse: undefined as string | undefined, images: 0, loseSync: false, wait: undefined as undefined | (() => Promise<void>) }))
/** A folder whose lookup cannot finish, as on a drive that does not answer. */
const unread = vi.hoisted(() => ({ path: undefined as string | undefined }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    actual.renameSync(...args)
    if (/[\\/]registry\.json$/.test(String(args[1]))) write.images++
  }, fsyncSync: (fd: number) => {
    if (write.loseSync && write.images) { write.loseSync = false; throw Object.assign(new Error('fixture'), { code: 'EIO' }) }
    return actual.fsyncSync(fd)
  }, lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
    if (unread.path !== undefined && String(args[0]) === unread.path) throw Object.assign(new Error('fixture'), { code: 'EIO' })
    return actual.lstatSync(...args)
  } }
})
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', async original => {
  const actual = await deadline.slowSyncFsPromises(original)
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    if (/[\\/]registry\.json\..*\.tmp$/.test(String(args[0]))) {
      await write.wait?.()
      if (write.refuse) throw Object.assign(new Error(write.refuse), { code: write.refuse })
    }
    return actual.open(...args)
  } }
})
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine.
await import('./registry.js'); await import('../hookServer.js')

type Engine = 'claude' | 'codex'
const engines: Engine[] = ['claude', 'codex']
const id = '33333333-3333-4333-8333-333333333333'
const token = '11111111-1111-1111-1111-111111111111', otherToken = '22222222-2222-2222-2222-222222222222'
const runtime = { backend: 'tmux' as const, paneId: '%70' }
const oldProcess = { pid: 7001, startMarker: 'old', executable: '/fixture/engine' }
const newProcess = { pid: 7002, startMarker: 'new', executable: '/fixture/engine' }
let root: string, homeA: string, homeB: string, lib: typeof import('./registry.js'), server: Server | undefined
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
  write.refuse = undefined; write.loseSync = false; write.wait = undefined; unread.path = undefined
  if (server) await new Promise<void>(done => { server!.close(() => done()) })
  server = undefined
  await lib.registry.flush().catch(() => {})
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules()
  rmSync(root, { recursive: true, force: true })
})

/** An agent in home A, bound to its conversation and then restarted there: the row a restart into home B begins from.
 *  Codex's names its home, unless [named] says it runs in the default. */
async function running(engine: Engine, named = engine === 'codex'): Promise<RegisteredSession> {
  const { registry } = lib
  const { agentId } = (await registry.openPendingAgent({ engine, runtimes: [runtime], cwd: root, ...(named ? { codexHome: homeA } : {}) }))!
  registry.updateProcessIdentity(agentId, oldProcess)
  expect(await registry.register({ engine, sessionId: id, transcriptPath: at(engine, homeA), cwd: root, runtimes: [runtime],
    processIdentity: oldProcess })).not.toBeNull()
  expect((await registry.confirmLaunch(agentId, { processIdentity: oldProcess })).state).toBe('confirmed')
  await registry.flush()
  write.images = 0
  return structuredClone(registry.byAgent(agentId)!)
}

it.each(engines)('records the new launch, its home and no process before the old engine stops, and the row keeps its own home: %s', async engine => {
  const { registry } = lib, row = await running(engine), [saved] = disk()
  const home = { home: homeB, transcriptPath: at(engine, homeB) }
  const recorded = { launch: { state: 'starting', nativeToken: token, home }, processIdentity: null, resumeOnly: true }
  expect(await registry.beginHomeRestart(row.agentId, token, home)).toEqual({ ...row, ...recorded })
  expect(disk()).toEqual([{ ...saved, ...recorded }])
  expect(write.images).toBe(1)
  // A late hook of the old engine no longer finds the row by its process.
  expect(registry.byProcess(engine, oldProcess)).toBeUndefined()
})

it('leaves the row and the disk as they were when the record cannot be written', async () => {
  const { registry } = lib, row = await running('claude'), saved = disk()
  write.refuse = 'ENOSPC'
  await expect(registry.beginHomeRestart(row.agentId, token, { home: homeB, transcriptPath: at('claude', homeB) })).rejects.toThrow('ENOSPC')
  write.refuse = undefined
  expect(registry.byAgent(row.agentId)).toEqual(row)
  await registry.flush()
  expect(disk()).toEqual(saved)
})

it.each<[string, (agentId: string) => void]>([
  ['another launch', agentId => { lib.registry.setLaunch(agentId, { state: 'starting', nativeToken: otherToken }) }],
  ['another process', agentId => { lib.registry.updateProcessIdentity(agentId, newProcess) }],
])('records nothing over a row changed since: %s', async (_change, change) => {
  const { registry, RegistryOwnershipChanged } = lib, row = await running('claude')
  // Once the image is prepared: the last moment before it is published.
  await expect(registry.beginHomeRestart(row.agentId, token, { home: homeB, transcriptPath: at('claude', homeB) },
    { refresh: async () => change(row.agentId) })).rejects.toBeInstanceOf(RegistryOwnershipChanged)
  await registry.flush()
  expect(disk()[0]!.launch).not.toHaveProperty('home')
  expect(disk()[0]).not.toHaveProperty('resumeOnly')
  expect(disk()[0]!.processIdentity).not.toBeNull()
})

it('records nothing for a token or a home that would not be read back, nor for an agent that is gone', async () => {
  const { registry } = lib, row = await running('claude'), home = { home: homeB, transcriptPath: at('claude', homeB) }
  expect(await registry.beginHomeRestart(row.agentId, 'no-token', home)).toBeNull()
  expect(await registry.beginHomeRestart(row.agentId, token, { ...home, home: 'home-b' })).toBeNull()
  expect(await registry.beginHomeRestart('gone', token, home)).toBeNull()
  expect(write.images).toBe(0)
  expect(registry.byAgent(row.agentId)).toEqual(row)
})

it('a launch in the row\'s own home ends the pending one', async () => {
  const { registry } = lib, row = await running('claude')
  await registry.beginHomeRestart(row.agentId, token, { home: homeB, transcriptPath: at('claude', homeB) })
  expect((await registry.beginNativeDispatch(row.agentId, otherToken))?.launch).toEqual({ state: 'starting', nativeToken: otherToken })
  expect(disk()[0]).toMatchObject({ launch: { state: 'starting', nativeToken: otherToken }, processIdentity: null, resumeOnly: true })
  expect(disk()[0]!.launch).not.toHaveProperty('home')
})

/** An agent on its way from home A to [home], recorded, its old engine stopped. */
async function underway(engine: Engine, home = homeB, transcriptPath = at(engine, home), named?: boolean) {
  const row = await running(engine, named), facts = { home, transcriptPath }
  expect(await lib.registry.beginHomeRestart(row.agentId, token, facts)).not.toBeNull()
  write.images = 0
  return { agentId: row.agentId, facts }
}

/** A Claude Code agent that has moved to home B, named [home], `resumeOnly` as one resumed before. */
async function moved(home = homeB, transcriptPath = at('claude', homeB)): Promise<RegisteredSession> {
  const { agentId, facts } = await underway('claude', home, transcriptPath)
  expect((await lib.registry.confirmLaunch(agentId, { processIdentity: oldProcess, home: { ...facts, resumeOnly: true } })).state).toBe('confirmed')
  expect(lib.registry.byAgent(agentId)).toMatchObject({ claudeHome: home, transcriptPath, resumeOnly: true })
  write.images = 0
  return structuredClone(lib.registry.byAgent(agentId)!)
}

it.each(engines.flatMap(engine => [true, false].map(resumeOnly => [engine, resumeOnly] as const)))(
  'the publication changes the home, the transcript and resumeOnly in one write: %s, resumeOnly %s', async (engine, resumeOnly) => {
    const { registry } = lib, { agentId, facts } = await underway(engine), [{ resumeOnly: _recorded, ...saved }] = disk() as [RegisteredSession]
    const publication = await registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly } })
    const settled = { ...saved, transcriptPath: at(engine, homeB), ...(engine === 'claude' ? { claudeHome: homeB } : { codexHome: homeB }),
      ...(resumeOnly ? { resumeOnly } : {}), launch: { state: 'ready' }, processIdentity: newProcess, touchedAt: expect.any(Number) }
    expect(write.images).toBe(1)
    expect(disk()).toEqual([settled])
    expect(publication).toEqual({ state: 'confirmed', entry: registry.byAgent(agentId) })
    expect(registry.byAgent(agentId)).toEqual({ ...settled, evidenceRevision: expect.any(Number) })
  })

// A harness on a home no longer listed starts again on System default (#6416), also one that never had a turn.
it.each(engines)('a launch with no conversation says its home alone: %s', async engine => {
  const { registry } = lib, { agentId } = (await registry.openPendingAgent({ engine, runtimes: [runtime], cwd: root,
    ...(engine === 'codex' ? { codexHome: homeB } : { claudeHome: homeB }) }))!
  expect((await registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { home: null, transcriptPath: null, resumeOnly: false } })).state).toBe('confirmed')
  await registry.flush()
  expect(disk()[0]).toMatchObject({ [engine === 'claude' ? 'claudeHome' : 'codexHome']: null, transcriptPath: null, launch: { state: 'ready' } })
})

it('a launch with no conversation keeps the one its engine has begun since', async () => {
  const { registry } = lib, { agentId } = await running('codex')
  expect((await registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { home: null, transcriptPath: null, resumeOnly: false } })).state).toBe('confirmed')
  expect(registry.byAgent(agentId)).toMatchObject({ codexHome: null, sessionId: id, transcriptPath: at('codex', homeA) })
})

// Codex names its rollout by its home's real path, and the list may hold a link to that home. Windows follows no link.
it.skipIf(process.platform === 'win32').each(engines)('takes the transcript\'s real path under a home named through a link: %s', async engine => {
  const link = join(root, 'link-b')
  symlinkSync(homeB, link)
  const { agentId, facts } = await underway(engine, link, at(engine, homeB))
  expect((await lib.registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })).state).toBe('confirmed')
  expect(disk()[0]).toMatchObject({ transcriptPath: at(engine, homeB), [engine === 'claude' ? 'claudeHome' : 'codexHome']: link })
})

it.each<[string, () => Promise<RegisteredSession>, () => HomeFacts, (() => void)?]>([
  ['the old home\'s, Claude Code', () => running('claude'), () => ({ home: homeB, transcriptPath: at('claude', homeA) })],
  ['the old home\'s, Codex', () => running('codex'), () => ({ home: homeB, transcriptPath: at('codex', homeA) })],
  ['the named home\'s, on the way back to the default', () => moved(), () => ({ home: null, transcriptPath: at('claude', homeB) })],
  ['gone before the write', () => running('claude'), () => ({ home: homeB, transcriptPath: at('claude', homeB) }), () => rmSync(at('claude', homeB))],
])('changes none of them for a transcript that is not in the home: %s', async (_which, start, factsOf, late) => {
  const { registry } = lib, row = await start(), facts = factsOf()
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
  const { registry } = lib, row = await moved(link, transcriptPath), facts = { home: null, transcriptPath }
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
  const { registry } = lib, row = await start(), [saved] = disk()
  const homeC = join(root, 'home-c')
  expect(await registry.beginHomeRestart(row.agentId, token, { home: homeC, transcriptPath: at(row.engine as Engine, homeC) })).not.toBeNull()
  expect(await registry.confirmLaunch(row.agentId, { processIdentity: oldProcess,
    home: { home: home(row), transcriptPath: row.transcriptPath!, resumeOnly: row.resumeOnly === true } })).toMatchObject({ state: 'confirmed' })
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
    .toMatchObject({ state: 'confirmed', entry: { claudeHome: homeB, transcriptPath: at('claude', homeB) } })
  expect(write.images).toBe(2)
  expect(disk()[0]).toMatchObject({ claudeHome: homeB, transcriptPath: at('claude', homeB), launch: { state: 'ready' } })
})

/** The engine found in the pane, its process recorded, before it has said where it runs. */
async function found(...to: Parameters<typeof underway>) {
  const row = await underway(...to)
  expect((await lib.registry.confirmLaunch(row.agentId, { processIdentity: newProcess })).state).toBe('confirmed')
  write.images = 0
  return row
}
/** The engine's own hook, as the hook server hands it over. */
const hook = (engine: Engine, transcriptPath: string, over: Partial<RegisterInput> = {}, verifiedNativeSource = true) => lib.registry.register({
  engine, sessionId: id, transcriptPath, cwd: root, runtimes: [runtime], processIdentity: newProcess, hookEvent: 'SessionStart', ...over,
}, { verifiedNativeSource })
/** The home, the path and the launch of the only row on disk. */
const place = () => {
  const [{ codexHome, claudeHome, transcriptPath, launch }] = disk() as [RegisteredSession]
  return { home: codexHome ?? claudeHome ?? null, transcriptPath, launch }
}

it.each(engines)('the engine\'s first hook settles the pending home with the path it announces, in one write: %s', async engine => {
  const { agentId } = await found(engine)
  const bound = await hook(engine, at(engine, homeB))
  expect(write.images).toBe(1)
  expect(place()).toEqual({ home: homeB, transcriptPath: at(engine, homeB), launch: { state: 'ready' } })
  expect(disk()[0]).toMatchObject({ agentId, sessionId: id, processIdentity: newProcess, resumeOnly: true })
  expect(bound).toMatchObject({ isNew: false, entry: lib.registry.byAgent(agentId) })
})

it.each(engines)('a first hook from the old home ends the pending one: %s', async engine => {
  await found(engine)
  expect(await hook(engine, at(engine, homeA))).toMatchObject({ isNew: false })
  expect(place()).toEqual({ home: engine === 'codex' ? homeA : null, transcriptPath: at(engine, homeA), launch: { state: 'ready' } })
})

// The default is the daemon's own home and every adopted one, home B too: the named home is asked about first.
it.each<[string, () => string | null, () => string]>([['the default\'s', () => null, () => homeA], ['the named home\'s', () => homeB, () => homeB]])(
  'on the way back to the default, the first hook settles it: %s', async (_which, home, from) => {
    const row = await moved()
    await lib.registry.beginHomeRestart(row.agentId, token, { home: null, transcriptPath: at('claude', homeA) })
    await lib.registry.confirmLaunch(row.agentId, { processIdentity: newProcess })
    expect(await hook('claude', at('claude', from()))).not.toBeNull()
    expect(place()).toEqual({ home: home(), transcriptPath: at('claude', from()), launch: { state: 'ready' } })
  })

it('a first hook that names another conversation in the pending home settles it too', async () => {
  const next = '44444444-4444-4444-8444-444444444444', transcriptPath = join(dirname(at('codex', homeB)), `rollout-${next}.jsonl`)
  writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: next, cwd: root, source: 'cli' } }) + '\n')
  const { agentId } = await found('codex')
  expect(await hook('codex', transcriptPath, { sessionId: next })).toMatchObject({ isNew: true, rebound: id, entry: { agentId } })
  expect(place()).toEqual({ home: homeB, transcriptPath, launch: { state: 'ready' } })
})

/** That [hooked] changed nothing: the home is still pending, in memory and on disk. */
async function pendsThrough(agentId: string, hooked: () => Promise<unknown>) {
  const row = structuredClone(lib.registry.byAgent(agentId)), saved = disk()
  expect(await hooked()).toBeNull()
  expect(lib.registry.byAgent(agentId)).toEqual(row)
  await lib.registry.flush()
  expect(disk()).toEqual(saved)
  expect(saved[0]!.launch).toHaveProperty('home')
}

it.each(engines.flatMap(engine => [[engine, 'no verified process'], [engine, 'no hook of its engine']] as const))(
  'only a hook of the engine in the row settles it: %s, %s', async (engine, what) => {
    const { agentId } = await found(engine)
    for (const home of [homeB, homeA]) await pendsThrough(agentId, () => what === 'no verified process'
      ? hook(engine, at(engine, home), { processIdentity: undefined }) : hook(engine, at(engine, home), {}, false))
    expect(await hook(engine, at(engine, homeB))).not.toBeNull()
  })

it.each<[string, Engine, () => string, () => string | undefined]>([
  ['neither home holds', 'codex', () => join(root, 'home-c'), () => undefined],
  ['the old home holds, from a Codex that says it runs in the new one', 'codex', () => homeA, () => homeB],
  ['the new home holds, from a Codex that says it runs in the old one', 'codex', () => homeB, () => homeA],
  ['neither home holds, as the Codex says', 'codex', () => join(root, 'home-c'), () => join(root, 'home-c')],
  ['neither home holds, Claude Code\'s', 'claude', () => homeA, () => undefined],
])('a transcript %s settles nothing, and is said once without its path', async (_what, engine, from, codexHome) => {
  let agentId: string
  if (engine === 'codex') {
    mkdirSync(dirname(at('codex', join(root, 'home-c'))), { recursive: true })
    writeFileSync(at('codex', join(root, 'home-c')), readFileSync(at('codex', homeA)))
    ;({ agentId } = await found('codex'))
  } else {
    const row = await moved(), homeC = join(root, 'home-c')
    agentId = row.agentId
    await lib.registry.beginHomeRestart(agentId, token, { home: homeC, transcriptPath: at('claude', homeC) })
    await lib.registry.confirmLaunch(agentId, { processIdentity: newProcess })
  }
  const log = vi.spyOn(console, 'log')
  await pendsThrough(agentId, () => hook(engine, at(engine, from()), { codexHome: codexHome() }))
  expect(log.mock.calls).toEqual([[expect.stringContaining(agentId.slice(0, 8))]])
  expect(String(log.mock.calls[0])).not.toContain(root)
})

it('a Codex that names the home its transcript is in settles it, the default\'s too', async () => {
  const { agentId } = await found('codex', homeB, at('codex', homeB), false)
  expect(await hook('codex', at('codex', homeB), { codexHome: homeB })).not.toBeNull()
  expect(place()).toMatchObject({ home: homeB, transcriptPath: at('codex', homeB) })
  await lib.registry.beginHomeRestart(agentId, token, { home: null, transcriptPath: at('codex', homeA) })
  await lib.registry.confirmLaunch(agentId, { processIdentity: newProcess })
  expect(await hook('codex', at('codex', homeA), { codexHome: homeA })).not.toBeNull()
  expect(place()).toMatchObject({ home: null, transcriptPath: at('codex', homeA) })
})

// Codex names its rollout by its home's real path, and the list may hold a link to that home. Windows follows no link.
it.skipIf(process.platform === 'win32').each(engines)('a home named through a link settles as it was named: %s', async engine => {
  const link = join(root, 'link-b')
  symlinkSync(homeB, link)
  await found(engine, link)
  expect(await hook(engine, at(engine, homeB), engine === 'codex' ? { codexHome: link } : {})).not.toBeNull()
  expect(place()).toMatchObject({ home: link, transcriptPath: at(engine, homeB) })
})

it.each(engines)('a transcript not written yet is waited for, the home still pending: %s', async engine => {
  const { agentId } = await found(engine), written = readFileSync(at(engine, homeB))
  rmSync(at(engine, homeB))
  await expect(hook(engine, at(engine, homeB))).rejects.toThrow('not yet available')
  expect(lib.registry.byAgent(agentId)?.launch).toHaveProperty('home')
  writeFileSync(at(engine, homeB), written)
  expect(await hook(engine, at(engine, homeB))).not.toBeNull()
  expect(place()).toMatchObject({ home: homeB, transcriptPath: at(engine, homeB) })
})

it.each(engines)('discovery that finds the engine by its pane keeps the agent and the pending home, and fills none: %s', async engine => {
  const { registry } = lib, { agentId, facts } = await underway(engine, homeB, at(engine, homeB), false)
  const opened = await registry.openProcessAgent({ engine, runtimes: [runtime], cwd: root, processIdentity: newProcess,
    ...(engine === 'codex' ? { codexHome: homeB } : { claudeHome: homeB }) })
  expect(opened).toMatchObject({ isNew: false, evicted: [], entry: { agentId } })
  if (engine === 'codex') expect(registry.setCodexHome(agentId, homeB)).toBe(false)
  await registry.flush()
  expect(place()).toEqual({ home: null, transcriptPath: at(engine, homeA), launch: { state: 'ready', home: facts } })
  expect(disk()).toHaveLength(1)
  expect(await hook(engine, at(engine, homeB))).not.toBeNull()
  expect(place()).toEqual({ home: homeB, transcriptPath: at(engine, homeB), launch: { state: 'ready' } })
})

/** The next registry write stops before its image until released. */
function held() {
  let entered!: () => void, release!: () => void
  const reached = new Promise<void>(done => { entered = done }), open = new Promise<void>(done => { release = done })
  write.wait = async () => { write.wait = undefined; entered(); await open }
  return { reached, release }
}
/** The hook server as the core runs it, and the engine in the pane posting its hook to it. */
async function hookServer() {
  const { startHookServer } = await import('../hookServer.js'), { readHookCredential } = await import('./hookAuth.js')
  const bound = vi.fn<(entry: RegisteredSession) => void>()
  const started = await startHookServer(0, { onRegistered: bound, onSessionEnd: () => {} }, { peerAccount: async () => true })
  server = started.server
  let deliveries = 0
  const post = async (engine: Engine, home: string, sessionId = id, transcriptPath = at(engine, home)): Promise<unknown> => (await fetch(
    `http://127.0.0.1:${started.port}/api/hook/session-start`, { method: 'POST', headers: { 'content-type': 'application/json',
      'x-harness-hook-token': readHookCredential(join(root, 'data'))!, 'x-harness-hook-delivery-id': `fixture-delivery-${++deliveries}`,
      'x-harness-hook-fired-at': String(Date.now()),
      ...(engine === 'codex' ? { 'x-harness-hook-codex-home': encodeURIComponent(home) } : {}) },
    body: JSON.stringify({ engine, sessionId, transcriptPath, tmuxPane: runtime.paneId, cwd: root, hookEvent: 'SessionStart' }) })).json()
  return { post, bound }
}

it.each(engines)('the publication is accepted over the row its engine\'s hook settled while it waited: %s', async engine => {
  const { registry } = lib, { agentId, facts } = await found(engine), { post, bound } = await hookServer()
  const settling = held(), hooked = post(engine, homeB)
  await settling.reached
  const publication = registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })
  settling.release()
  await hooked
  expect(await publication).toEqual({ state: 'confirmed', entry: registry.byAgent(agentId) })
  expect(place()).toEqual({ home: homeB, transcriptPath: at(engine, homeB), launch: { state: 'ready' } })
  expect(disk()[0]).not.toHaveProperty('resumeOnly')
  expect(bound).toHaveBeenCalledOnce()
})

it.each(engines)('the engine\'s hook binds after the publication it waited for: %s', async engine => {
  const { registry } = lib, { agentId, facts } = await found(engine), { post, bound } = await hookServer()
  const publishing = held(), publication = registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })
  await publishing.reached
  expect(await post(engine, homeB)).toEqual({ pending: true })
  publishing.release()
  expect(await publication).toMatchObject({ state: 'confirmed', entry: { agentId, transcriptPath: at(engine, homeB) } })
  await vi.waitFor(() => expect(bound).toHaveBeenCalledOnce(), { timeout: 10_000 })
  expect(place()).toMatchObject({ home: homeB, transcriptPath: at(engine, homeB) })
  expect(registry.byAgent(agentId)).toMatchObject({ agentId, sessionId: id, processIdentity: newProcess })
})

// What was not looked up says nothing of where the transcript is. Taken for neither home, a Codex's hook was refused for
// good; a Claude Code's settled the row in the default, whose adopted homes hold the same folder.
it.skipIf(process.platform === 'win32').each(engines)('a lookup of the two homes that cannot finish holds the hook, and the next one settles: %s', async engine => {
  const link = join(root, 'link-b')
  symlinkSync(homeB, link)
  const { agentId } = await found(engine, link, at(engine, link), false), { post, bound } = await hookServer(), before = place()
  unread.path = link
  expect(await post(engine, link, id, at(engine, homeB))).toEqual({ pending: true })
  expect(lib.registry.byAgent(agentId)?.launch).toHaveProperty('home')
  expect(place()).toEqual(before)
  unread.path = undefined
  await post(engine, link, id, at(engine, homeB))
  await vi.waitFor(() => expect(bound).toHaveBeenCalled(), { timeout: 10_000 })
  expect(place()).toEqual({ home: link, transcriptPath: at(engine, homeB), launch: { state: 'ready' } })
})

// Codex names its rollout by its home's real path: the settled row keeps the path its engine announced.
it.skipIf(process.platform === 'win32')('the publication keeps the path the hook announced, and the home as the row spells it', async () => {
  const link = join(root, 'link-b')
  symlinkSync(homeB, link)
  const { registry } = lib, { agentId, facts } = await found('codex', link, at('codex', link)), { post } = await hookServer()
  const settling = held(), hooked = post('codex', link, id, at('codex', homeB))
  await settling.reached
  const publication = registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } })
  settling.release()
  await hooked
  expect(await publication).toMatchObject({ state: 'confirmed', entry: { codexHome: link, transcriptPath: at('codex', homeB) } })
  expect(place()).toMatchObject({ home: link, transcriptPath: at('codex', homeB) })
})

it('a publication that comes after the hook keeps the conversation the hook named, with its path', async () => {
  const next = '44444444-4444-4444-8444-444444444444', transcriptPath = join(dirname(at('codex', homeB)), `rollout-${next}.jsonl`)
  writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: next, cwd: root, source: 'cli' } }) + '\n')
  const { agentId, facts } = await found('codex')
  expect(await hook('codex', transcriptPath, { sessionId: next })).not.toBeNull()
  expect(await lib.registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } }))
    .toMatchObject({ state: 'confirmed', entry: { sessionId: next, codexHome: homeB, transcriptPath } })
})

it('a publication back to the default that comes after the hook keeps them too', async () => {
  const next = '44444444-4444-4444-8444-444444444444', transcriptPath = join(dirname(at('claude', homeA)), `${next}.jsonl`)
  writeFileSync(transcriptPath, '{}\n')
  const { registry } = lib, row = await moved(), facts = { home: null, transcriptPath: at('claude', homeA) }
  await registry.beginHomeRestart(row.agentId, token, facts)
  await registry.confirmLaunch(row.agentId, { processIdentity: newProcess })
  expect(await hook('claude', transcriptPath, { sessionId: next })).not.toBeNull()
  expect(await registry.confirmLaunch(row.agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } }))
    .toMatchObject({ state: 'confirmed', entry: { sessionId: next, claudeHome: null, transcriptPath } })
})

it('the old facts are accepted over the row the old engine\'s hook settled while they waited', async () => {
  const { registry } = lib, { agentId } = await found('codex'), { post } = await hookServer()
  const settling = held(), hooked = post('codex', homeA)
  await settling.reached
  const publication = registry.confirmLaunch(agentId, { processIdentity: newProcess,
    home: { home: homeA, transcriptPath: at('codex', homeA), resumeOnly: false } })
  settling.release()
  await hooked
  expect(await publication).toMatchObject({ state: 'confirmed', entry: { codexHome: homeA, transcriptPath: at('codex', homeA) } })
})

it.each<[string, () => string, string, ((agentId: string) => void)?]>([
  ['in the old home', () => homeA, id],
  ['on another conversation', () => homeB, '44444444-4444-4444-8444-444444444444'],
  ['and then another process', () => homeB, id, agentId => { lib.registry.updateProcessIdentity(agentId, { ...newProcess, pid: 7003 }) }],
  ['and then another launch', () => homeB, id, agentId => { lib.registry.setLaunch(agentId, { state: 'starting', nativeToken: otherToken }) }],
])('a row a hook settled %s while the publication waited is not published over', async (_what, home, sessionId, then) => {
  const { registry, RegistryOwnershipChanged } = lib, { agentId, facts } = await found('codex'), { post } = await hookServer()
  const transcriptPath = join(dirname(at('codex', home())), `rollout-${sessionId}.jsonl`)
  writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: root, source: 'cli' } }) + '\n')
  const settling = held(), hooked = post('codex', home(), sessionId, transcriptPath)
  await settling.reached
  const publication = registry.confirmLaunch(agentId, { processIdentity: newProcess, home: { ...facts, resumeOnly: false } },
    { refresh: async () => then?.(agentId) })
  const refused = expect(publication).rejects.toBeInstanceOf(RegistryOwnershipChanged)
  settling.release()
  await hooked; await refused
  await registry.flush()
  expect(place()).toMatchObject({ home: home(), transcriptPath })
  expect(disk()[0]).toMatchObject({ sessionId, resumeOnly: true })
})
