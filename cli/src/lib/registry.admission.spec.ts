import { removeRegistryAgent } from '../testing/registryFixtures.js'
import type { Server } from 'node:http'
import type { HookServerHandlers } from '../hookServer.js'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { noOtherStreams } from '../testing/otherStreams.js'
import { startMarkerMs } from './processProof.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

// These are ownership and injected-I/O outcomes, independent of host scheduling. Actual
// elapsed-work deadlines are exercised separately in engines/kit/nativeEvidence.spec.ts.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))

const fault = vi.hoisted(() => ({ file: '', rename: false, directorySync: false, renamed: false,
  afterProof: undefined as (() => void) | undefined, beforeVerify: undefined as (() => void) | undefined }))
vi.mock('fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    if (fault.rename && String(args[1]) === fault.file) throw new Error('fixture registry write failure')
    const result = actual.renameSync(...args)
    if (String(args[1]) === fault.file) fault.renamed = true
    return result
  }, fsyncSync: (fd: number) => {
    if (fault.directorySync && fault.renamed && actual.fstatSync(fd).isDirectory()) throw new Error('fixture directory sync failure')
    return actual.fsyncSync(fd)
  } }
})
// A registry image flush a test holds open, as a slow disk does.
const preparation = vi.hoisted(() => ({ wait: undefined as undefined | (() => Promise<void>), release: undefined as undefined | (() => void) }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original, { afterSync: async () => { await preparation.wait?.() } }))
function hold() {
  let entered!: () => void, release!: () => void
  const reached = new Promise<void>(done => { entered = done }), released = new Promise<void>(done => { release = done })
  preparation.release = release
  preparation.wait = async () => { preparation.wait = undefined; entered(); await released }
  return { entered: reached, release }
}
vi.mock('./bootId.js', async original => ({ ...await original<object>(), currentBootId: () => 'fixture-boot', bootChanged: () => false }))
vi.mock('./processLiveness.js', async original => ({ ...await original<object>(),
  processLockIdentity: () => ({ startMarker: 'fixture-start', generationMarker: 'fixture-generation' }), lockOwnerAlive: () => true,
}))
function observeNativeProof(): void { vi.doMock('../engines/transcriptBindings.js', async original => {
  const actual = await original<typeof import('../engines/transcriptBindings.js')>()
  return { ...actual, transcriptEvidence: (...args: Parameters<typeof actual.transcriptEvidence>) => {
    const proof = actual.transcriptEvidence(...args)
    fault.afterProof?.()
    return { ...proof, verify: (...selected: Parameters<typeof proof.verify>) => { fault.beforeVerify?.(); proof.verify(...selected) } }
  } }
}) }
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine. Each test
// still imports fresh modules (vi.resetModules), now from the warm transform cache.
await import('./registry.js'); await import('../hookServer.js')
const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
let server: Server | undefined
let root: string, home: string, file: string, transcript: string
let registry: typeof import('./registry.js')['registry'], target: string, source: string
let timers: ReturnType<typeof deadline.holdRegistryDeadline>
const header = (id = A, delegated = false) => JSON.stringify({ type: 'session_meta', payload: {
  id, cwd: root, source: delegated ? { subagent: { thread_spawn: { parent_thread_id: B, depth: 1 } } } : 'cli',
} }) + '\n'
const input = (id = A, path = transcript, pane = '%1') => ({ engine: 'codex' as const, sessionId: id,
  transcriptPath: path, tmuxPane: pane, cwd: root,
  processIdentity: { pid: pane === '%1' ? 5101 : 5102, startMarker: 'fixture-start', executable: '<codex>' } })
const snapshot = () => ({ live: JSON.stringify(registry.list()), disk: readFileSync(file, 'utf8') })
const unchanged = (before: ReturnType<typeof snapshot>) => {
  expect(JSON.stringify(registry.list())).toBe(before.live)
  expect(readFileSync(file, 'utf8')).toBe(before.disk)
}
beforeEach(async () => {
  // The hook server answers a commit still in flight after 250 ms, and the registry expires a write after 5 s.
  // Only a test fires either here, so how fast this machine writes the registry never changes the outcomes these tests pin.
  timers = deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS, { hold: [250] })
  fault.rename = false; fault.directorySync = false; fault.renamed = false; fault.afterProof = undefined; fault.beforeVerify = undefined
  root = realpathSync(mkdtempSync(join(tmpdir(), 'registry-admission-')))
  home = join(root, 'codex'); file = join(root, 'data', 'registry.json'); fault.file = file
  mkdirSync(join(home, 'sessions'), { recursive: true }); mkdirSync(join(root, 'data'))
  for (const [key, value] of Object.entries({ HOME: root, ADAPTER_DATA_DIR: join(root, 'data'),
    ADAPTER_RUNTIME_DIR: join(root, 'runtime'), CODEX_HOME: home, CLAUDE_CONFIG_DIR: join(root, 'claude'),
    COMMANDCODE_HOME: join(root, 'commandcode'), GROK_HOME: join(root, 'grok'),
    AGY_HOME: join(root, 'agy'), COPILOT_HOME: join(root, 'copilot') })) vi.stubEnv(key, value)
  writeFileSync(join(root, 'data', 'engine-homes.json'), '{}')
  transcript = join(home, 'sessions', `rollout-${A}.jsonl`); writeFileSync(transcript, header())
  vi.resetModules(); observeNativeProof(); ({ registry } = await import('./registry.js'))
  target = (await registry.openProcessAgent({ engine: 'terminal', tmuxPane: '%1', cwd: root,
    processIdentity: { pid: 4101, startMarker: 'fixture-start', executable: '<shell>' } }))!.entry.agentId
  source = (await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%2', cwd: root, processIdentity: input(A, transcript, '%2').processIdentity }))!.entry.agentId
  await registry.flush()
})
afterEach(async () => {
  preparation.wait = undefined; preparation.release?.(); preparation.release = undefined
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
  server = undefined
  fault.rename = false; fault.directorySync = false; fault.renamed = false; fault.afterProof = undefined; fault.beforeVerify = undefined
  await registry.flush().catch(() => {})
  vi.restoreAllMocks(); vi.doUnmock('../engines/transcriptBindings.js'); vi.unstubAllEnvs(); vi.resetModules(); rmSync(root, { recursive: true, force: true })
})

it.each(['', '{', '{"type":"session_meta"}\n'])('holds incomplete native evidence without promoting the terminal: %s', async text => {
  writeFileSync(transcript, text)
  const before = snapshot()
  await expect((async () => (await registry.register(input())))()).rejects.toThrow()
  unchanged(before)
  expect(registry.byRuntimeTerminal({ backend: 'tmux', paneId: '%1' })?.agentId).toBe(target)
})
it.each(['different-id', 'delegated'])('refuses confirmed %s without changing the terminal or its durable row', async kind => {
  writeFileSync(transcript, header(kind === 'different-id' ? B : A, kind === 'delegated'))
  const before = snapshot()
  expect((await registry.register(input()))).toBeNull()
  unchanged(before)
})
it.each(['terminal', 'active-owner', 'dormant-owner'])('keeps every live and durable owner when the %s commit fails', async kind => {
  if (kind !== 'terminal') {
    expect((await registry.register(input(A, transcript, '%2')))).not.toBeNull()
    if (kind === 'dormant-owner') { registry.setActive(source, false); await registry.flush() }
  }
  const before = snapshot(); fault.rename = true
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  unchanged(before)
  expect(registry.byAgent(target)?.engine).toBe('terminal')
  if (kind !== 'terminal') expect(registry.bySession(A)?.agentId).toBe(source)
})
it('rechecks the native header under the write lock before publishing any registration', async () => {
  const before = snapshot()
  let checked = false
  fault.beforeVerify = () => {
    checked = true
    expect(JSON.parse(readFileSync(join(file + '.lock', 'owner.json'), 'utf8')).pid).toBe(process.pid)
    writeFileSync(transcript, header(B))
  }
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('header changed')
  expect(checked).toBe(true)
  unchanged(before)
})
it('never overwrites a different durable admission that arrived during inspection', async () => {
  const peer = new (registry.constructor as new () => typeof registry)(); peer.load()
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  const before = JSON.stringify(registry.list())
  let committed = ''
  fault.afterProof = () => {
    fault.afterProof = undefined
    const rows = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(rows.find((row: { agentId: string }) => row.agentId === target), {
      engine: 'codex', sessionId: B, transcriptPath: other, boundAt: Date.now(), processIdentity: input(B, other).processIdentity,
    })
    writeFileSync(file, JSON.stringify(rows, null, 2))
    committed = readFileSync(file, 'utf8')
  }
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('saved binding changed')
  expect(JSON.stringify(registry.list())).toBe(before)
  expect(readFileSync(file, 'utf8')).toBe(committed)
  peer.load()
  expect(peer.bySession(B)?.agentId).toBe(target)
})
it('returns the committed row snapshot and publishes only after the registry write', async () => {
  const former = registry.byAgent(target)!, before = structuredClone(former)
  const entered: string[] = []
  registry.onEnter = engine => {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Array<{ agentId: string; sessionId: string }>
    expect(saved.find(row => row.agentId === target)?.sessionId).toBe(A)
    entered.push(engine)
  }
  const result = (await registry.register(input()))!
  expect(result.entry).not.toBe(former)
  expect(former).toEqual(before)
  expect(result.entry).toEqual(registry.byAgent(target))
  expect(result.entry.sessionId).toBe(A)
  expect(registry.bySession(A)).toEqual(result.entry)
  expect(entered).toContain('codex')
})


it('publishes all displaced owners before optional entry notification and contains its failure', async () => {
  expect((await registry.register(input(A, transcript, '%2')))).not.toBeNull()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const observations: string[] = []
  registry.onEnter = engine => {
    expect(registry.bySession(A)?.agentId).toBe(target)
    expect(registry.byAgent(source)?.sessionId).toBe('')
    expect(registry.byAgent(target)?.engine).toBe('codex')
    observations.push(engine)
    throw new Error('optional engine startup unavailable')
  }
  const result = (await registry.register(input()))!
  expect(result.entry).toEqual(registry.byAgent(target))
  expect(observations.length).toBe(2)
  expect(warning).toHaveBeenCalledTimes(2)
  const rows = JSON.parse(readFileSync(file, 'utf8')) as Array<{ agentId: string; sessionId: string }>
  expect(rows.find(row => row.agentId === target)?.sessionId).toBe(A)
  expect(rows.find(row => row.agentId === source)?.sessionId).toBe('')
})


it.each(['terminal', 'active-owner', 'dormant-owner'])('reconciles its own post-rename uncertainty for %s before publishing', async kind => {
  if (kind !== 'terminal') {
    expect((await registry.register(input(A, transcript, '%2')))).not.toBeNull()
    if (kind === 'dormant-owner') { registry.setActive(source, false); await registry.flush() }
  }
  const before = JSON.stringify(registry.list())
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  expect(JSON.stringify(registry.list())).toBe(before)
  const written = readFileSync(file, 'utf8')
  expect(JSON.parse(written).find((row: { agentId: string }) => row.agentId === target).sessionId).toBe(A)
  fault.directorySync = false
  const result = (await registry.register(input()))!
  expect(result.entry.sessionId).toBe(A)
  expect(result.entry).toEqual(registry.byAgent(target))
  expect(readFileSync(file, 'utf8')).toBe(written)
  if (kind === 'active-owner') expect(registry.byAgent(source)?.sessionId).toBe('')
  if (kind === 'dormant-owner') expect(registry.byAgent(source)).toBeUndefined()
})

it('does not consume post-rename uncertainty as success after a local removal changes ownership', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const written = readFileSync(file, 'utf8')
  ;(await removeRegistryAgent(registry, target))
  expect((await registry.register(input()))).toBeNull()
  expect(registry.byAgent(target)).toBeUndefined()
  const saved = JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === target)
  expect(saved).toBeUndefined()
  expect(readFileSync(file, 'utf8')).not.toBe(written)
})

it.each(['rename', 'changed-proof', 'peer-commit'])('keeps a resumed binding intact when its rotation\'s write meets %s', async mode => {
  expect((await registry.register(input()))).not.toBeNull()
  const row = registry.byAgent(target)!
  row.resumeOnly = true; row.lastHookAt = 0; row.launch = { state: 'starting' }; (await registry.flush())
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  const before = snapshot()
  if (mode === 'rename') fault.rename = true
  if (mode === 'changed-proof') fault.beforeVerify = () => writeFileSync(other, header(A))
  let peerDisk: string | undefined
  if (mode === 'peer-commit') {
    const peer = new (registry.constructor as new () => typeof registry)(); peer.load()
    fault.afterProof = () => {
      fault.afterProof = undefined
      const rows = JSON.parse(readFileSync(file, 'utf8'))
      rows.find((row: { agentId: string }) => row.agentId === target).launch = { state: 'ready' }
      writeFileSync(file, JSON.stringify(rows, null, 2))
      peerDisk = readFileSync(file, 'utf8')
    }
  }
  await expect((async () => (await registry.register(input(B, other))))()).rejects.toThrow()
  expect(JSON.stringify(registry.list())).toBe(before.live)
  expect(readFileSync(file, 'utf8')).toBe(peerDisk ?? before.disk)
})

it('cannot flush an unrelated stale discovery claim over a newer durable peer', async () => {
  const peer = new (registry.constructor as new () => typeof registry)(); peer.load()
  let peerDisk = ''
  await registry.transaction(async () => {
    registry.updateRuntimes(source, [{ backend: 'tmux', paneId: '%3' }], 'tmux\u0000%3')
    const third = (await peer.openProcessAgent({ engine: 'claude', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 9103, startMarker: 'fixture-peer', executable: '<claude>' } }))!
    await peer.flush()
    peerDisk = readFileSync(file, 'utf8')
    expect(third.entry.agentId).not.toBe(source)
    const live = JSON.stringify(registry.list())
    await expect((async () => (await registry.register(input())))()).rejects.toThrow()
    expect(JSON.stringify(registry.list())).toBe(live)
    expect(readFileSync(file, 'utf8')).toBe(peerDisk)
    // Finish the observation without the stale route; it never earns a write through registration.
    registry.updateRuntimes(source, [{ backend: 'tmux', paneId: '%2' }], 'tmux\u0000%2')
  })
  expect(JSON.parse(readFileSync(file, 'utf8')).some((row: { tmuxPane: string; agentId: string }) => row.tmuxPane === '%3' && row.agentId !== source)).toBe(true)
})


it('rolls back only its unpublished image before a different local write and then retries the held admission', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  registry.setCwd(source, '/fixture/next-folder')
  expect(registry.byAgent(target)?.engine).toBe('terminal')
  expect(registry.byAgent(source)?.cwd).toBe('/fixture/next-folder')
  const result = (await registry.register(input()))!
  expect(result.entry.sessionId).toBe(A)
  expect(registry.byAgent(source)?.cwd).toBe('/fixture/next-folder')
  expect(JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === source).cwd).toBe('/fixture/next-folder')
})

it('contains another directory failure while reversing an unpublished binding for removal', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  await expect(removeRegistryAgent(registry, target)).rejects.toThrow('registry storage write failed')
  expect(registry.byAgent(target)).toBeDefined()
  fault.directorySync = false
  await removeRegistryAgent(registry, target)
  ;(await registry.flush())
  expect((await registry.register(input()))).toBeNull()
  const saved = JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === target)
  expect(saved).toBeUndefined()
})

it('reconciles a peer-changed ownership group and allows unrelated strict writes and fresh admission', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === target).cwd = '/fixture/peer-folder'
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  const peerDisk = readFileSync(file, 'utf8')
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('different durable owner')
  expect(readFileSync(file, 'utf8')).toBe(peerDisk)
  expect(registry.byAgent(target)?.engine).toBe('codex')
  expect(registry.byAgent(target)?.identityHold).toContain('concurrent binding')
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  expect((await registry.register(input(B, other, '%2')))?.entry.sessionId).toBe(B)
  expect(registry.byAgent(target)?.cwd).toBe('/fixture/peer-folder')
  expect((await registry.register(input()))?.entry.sessionId).toBe(A)
  expect(registry.bySession(B)?.agentId).toBe(source)
})

it('confirms an unpublished group while retaining an unrelated peer write', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === source).cwd = '/fixture/peer-folder'
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  expect((await registry.register(input()))?.entry.sessionId).toBe(A)
  expect(registry.byAgent(source)?.cwd).toBe('/fixture/peer-folder')
  expect(JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === source).cwd).toBe('/fixture/peer-folder')
})

it('keeps its unconfirmed image independent of mutable input objects', async () => {
  const pending = input()
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(pending)))()).rejects.toThrow('registry storage write failed')
  const written = readFileSync(file, 'utf8')
  pending.processIdentity.startMarker = 'mutated-after-write'
  fault.directorySync = false
  await expect((async () => (await registry.register(input())))()).resolves.not.toBeInstanceOf(Error)
  expect(registry.byAgent(target)?.sessionId).toBe(A)
  expect(readFileSync(file, 'utf8')).toBe(written)
})

it('lets a late hook recover a launch timeout while its live process remains the owner', async () => {
  registry.setLaunch(source, { state: 'failed', error: 'START_TIMEOUT' })
  expect((await registry.register(input(A, transcript, '%2')))?.entry.sessionId).toBe(A)
})


it('does not acknowledge a Close plan discarded by peer ownership recovery', async () => {
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === target).cwd = '/fixture/peer-folder'
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  const disk = readFileSync(file, 'utf8')
  const plan = { id: 'cccccccc-3333-4333-8333-cccccccccccc', state: 'waiting' as const, identity: 'fixture-binding', requestedAt: Date.now() }
  await expect((async () => (await registry.setClosePlan(target, plan)))()).rejects.toThrow('different durable owner')
  expect(registry.byAgent(target)?.closePlan).toBeUndefined()
  expect(readFileSync(file, 'utf8')).toBe(disk)
  expect((await registry.setClosePlan(source, plan))?.closePlan).toEqual(plan)
})

// A Close after the task waits for the pass's commit (lib/closeAgentService.ts); its write can then wait on the writer behind
// another one, a slow disk holding it, while the next pass opens its transaction and awaits its handlers.
it('acknowledges a Close plan whose queued write comes due while a reconcile pass applies', async () => {
  const slow = hold()
  const ahead = registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%3' }] })
  const plan = { id: 'cccccccc-3333-4333-8333-cccccccccccc', state: 'waiting' as const, identity: 'fixture-binding', requestedAt: Date.now() }
  const acknowledged = registry.afterTransaction(() => registry.setClosePlan(source, plan)).catch((error: Error) => error.message)
  await slow.entered
  let applied!: () => void
  const pass = registry.transaction(() => new Promise<void>(resolve => { applied = resolve }))
  slow.release()
  expect(await ahead).toBeTruthy()
  // A pane the pass opens, queued behind the Close plan's write: its turn has come by then.
  expect(await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%4' }] })).toBeTruthy()
  applied(); await pass
  expect(await acknowledged).toMatchObject({ closePlan: plan })
  expect(JSON.parse(readFileSync(file, 'utf8')).find((row: { agentId: string }) => row.agentId === source).closePlan).toEqual(plan)
})

it('does not authorize an external dispatch discarded by recovery of a staged batch', async () => {
  const external = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%3' }],
    externalResume: { token: 'cccccccc-3333-4333-8333-cccccccccccc', request: { engine: 'codex', sessionId: B }, takeOver: null, phase: 'waiting' } }))!
  ;(await registry.setExternalResume(external.agentId, { ...external.externalResume!, phase: 'admitted', session: {
    engine: 'codex', sessionId: B, cwd: root, origin: 'terminal', title: 'fixture', mtime: 1, transcriptPath: null,
  } }))
  registry.byAgent(external.agentId)!.cwd = '/fixture/staged-folder'
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === external.agentId).cwd = '/fixture/peer-folder'
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  const disk = readFileSync(file, 'utf8')
  await expect((async () => (await registry.beginExternalDispatch(external.agentId)))()).rejects.toThrow('different durable owner')
  expect(registry.byAgent(external.agentId)?.externalResume?.dispatched).toBeUndefined()
  expect(registry.byAgent(external.agentId)?.launch?.state).toBe('held')
  expect(registry.byAgent(external.agentId)?.cwd).toBe('/fixture/peer-folder')
  expect(readFileSync(file, 'utf8')).toBe(disk)
})


it('reconciles a whole alias-only ownership transfer after an unconfirmed write', async () => {
  const alias = 'shared-alias'
  const previous = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%3' }],
    externalResume: { token: 'cccccccc-3333-4333-8333-cccccccccccc', request: { engine: 'codex', sessionId: B }, takeOver: null, phase: 'waiting' } }))!
  ;(await registry.setExternalResume(previous.agentId, { ...previous.externalResume!, phase: 'admitted', session: {
    engine: 'codex', sessionId: B, aliases: [alias], cwd: root, origin: 'terminal', title: 'fixture', mtime: 1, transcriptPath: null,
  } }))
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === previous.agentId).externalResume.session.aliases = []
  peerRows.find((row: { agentId: string }) => row.agentId === target).externalResume = {
    token: 'dddddddd-4444-4444-8444-dddddddddddd', request: { engine: 'codex', sessionId: A }, takeOver: null, phase: 'admitted',
    session: { engine: 'codex', sessionId: A, aliases: [alias], cwd: root, origin: 'terminal', title: 'fixture', mtime: 1, transcriptPath: transcript },
  }
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  const disk = readFileSync(file, 'utf8')
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('different durable owner')
  expect(readFileSync(file, 'utf8')).toBe(disk)
  expect(registry.externalConflict([alias])?.agentId).toBe(target)
  expect(registry.byAgent(previous.agentId)?.externalResume?.session?.aliases).toEqual([])
  expect((await registry.register(input()))?.entry.sessionId).toBe(A)
})



async function httpFixture(blocked: (agentId: string) => boolean = () => false, admissionReceiptCapacity = 65_536,
  overrides: Partial<HookServerHandlers> = {}, admissionBytesCapacity?: number) {
  const { startHookServer } = await import('../hookServer.js')
  const { readHookCredential } = await import('./hookAuth.js')
  const registered = vi.fn<HookServerHandlers['onRegistered']>(), reasons: Array<string | undefined> = []
  const started = await startHookServer(0, { onRegistered: registered, onSessionEnd: () => {},
    hookAdmissionBlocked: blocked,
    onAdmissionHeld: (_id, reason) => reasons.push(reason),
    ...overrides,
  // The order of concurrent retries is what this file pins; each real lookup of who is calling takes its own time.
  }, { admissionReceiptCapacity, admissionBytesCapacity, peerAccount: async () => true })
  server = started.server
  const post = async (override: Record<string, unknown> = {}, order: { id?: string; firedAt?: number } = {}, path = 'session-start') => {
    const response = await fetch(`http://127.0.0.1:${started.port}/api/hook/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-harness-hook-token': readHookCredential(join(root, 'data'))!,
        ...(order.id ? { 'x-harness-hook-delivery-id': order.id } : {}),
        ...(order.firedAt ? { 'x-harness-hook-fired-at': String(order.firedAt) } : {}),
      },
      body: JSON.stringify({ engine: 'codex', sessionId: A, transcriptPath: transcript,
        tmuxPane: '%2', cwd: root, hookEvent: 'UserPromptSubmit', ...override }),
    })
    return { status: response.status, body: await response.json() }
  }
  // Each committed UserPromptSubmit announces its binding once, in commit order.
  const committed = () => registered.mock.calls.map(([entry]) => entry.sessionId)
  return { post, registered, committed, reasons }
}

it('keeps each prompt through an HTTP registration write failure and announces it only after recovery', async () => {
  const f = await httpFixture()
  const before = readFileSync(file, 'utf8')
  fault.rename = true
  // The model tells the two deliveries apart in the bindings they announce.
  expect(await f.post({ model: 'first' })).toEqual({ status: 200, body: { pending: true } })
  expect(await f.post({ model: 'second' })).toEqual({ status: 200, body: { pending: true } })
  expect(f.registered).not.toHaveBeenCalled()
  expect(registry.byAgent(source)?.sessionId).toBe('')
  expect(readFileSync(file, 'utf8')).toBe(before)
  expect(f.reasons.some(reason => reason?.includes('registry storage write failed'))).toBe(true)
  fault.rename = false
  await vi.waitFor(() => expect(f.registered.mock.calls.map(([entry]) => entry.model)).toEqual(['first', 'second']), { timeout: 4_000 })
  expect(registry.bySession(A)?.agentId).toBe(source)
})

it('holds a missing announced transcript on the actual HTTP path and retries complete evidence', async () => {
  const f = await httpFixture()
  rmSync(transcript)
  expect(await f.post()).toEqual({ status: 200, body: { pending: true } })
  expect(f.registered).not.toHaveBeenCalled()
  writeFileSync(transcript, header())
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 4_000 })
  expect(registry.bySession(A)?.agentId).toBe(source)
})

it('holds a Claude SessionStart whose transcript is not written yet, and binds it once it is', async () => {
  const agent = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<claude>' } }))!.entry
  const announced = join(root, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${A}.jsonl`)
  mkdirSync(dirname(announced), { recursive: true })
  const f = await httpFixture()
  expect(await f.post({ engine: 'claude', tmuxPane: '%3', transcriptPath: announced, hookEvent: 'SessionStart' }))
    .toEqual({ status: 200, body: { pending: true } })
  expect(f.reasons.at(-1)).toContain('not yet available')
  expect(registry.byAgent(agent.agentId)).toMatchObject({ sessionId: '', transcriptPath: null })
  expect(f.registered).not.toHaveBeenCalled()
  writeFileSync(announced, JSON.stringify({ type: 'user', sessionId: A, cwd: root, isSidechain: false }) + '\n')
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 4_000 })
  expect(registry.byAgent(agent.agentId)).toMatchObject({ sessionId: A, transcriptPath: announced })
})

it.each(['commandcode', 'grok', 'agy', 'copilot'] as const)('admits the %s SessionStart before its deterministic transcript directories exist', async engine => {
  const agent = (await registry.openProcessAgent({ engine, tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: `<${engine}>` } }))!.entry
  const f = await httpFixture()
  expect(await f.post({ engine, tmuxPane: '%3', transcriptPath: undefined, hookEvent: 'SessionStart' }))
    .toEqual({ status: 200, body: { ok: true } })
  expect(registry.byAgent(agent.agentId)?.sessionId).toBe(A)
  expect(registry.byAgent(agent.agentId)?.transcriptPath).toContain(join(root, engine))
  expect(f.registered).toHaveBeenCalledOnce()
})

it('rechecks an unwritten derived locator proof under the lock and never grants it to a reported path', async () => {
  const agent = (await registry.openProcessAgent({ engine: 'commandcode', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<commandcode>' } }))!.entry
  await registry.flush()
  const body = { engine: 'commandcode' as const, sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: agent.processIdentity! }
  const before = snapshot()
  await expect((async () => (await registry.register({ ...body, transcriptPath: join(root, 'commandcode', 'projects', 'announced.jsonl') })))()).rejects.toThrow('not yet available')
  unchanged(before)
  fault.beforeVerify = () => {
    expect(JSON.parse(readFileSync(join(file + '.lock', 'owner.json'), 'utf8')).pid).toBe(process.pid)
    mkdirSync(join(root, 'commandcode'))
  }
  await expect((async () => (await registry.register(body)))()).rejects.toThrow('changed')
  unchanged(before)
  fault.beforeVerify = undefined
  expect((await registry.register(body))?.entry.sessionId).toBe(A)
})

it('the actual Stop job blocks hook admission before its first asynchronous step settles', async () => {
  const { createStopAgentService } = await import('./stopAgentService.js')
  const stopJobs = new Map<string, Promise<void>>()
  let fail!: (error: Error) => void
  const never = vi.fn(() => { throw new Error('native mutation is forbidden in this fixture') })
  const stop = createStopAgentService({ registry, stopJobs,
    settlePane: () => new Promise((_resolve, reject) => { fail = reject }),
    restartJobs: { cancel: vi.fn() } as unknown as import('./restartAgent.js').AgentRestartCoordinator,
    stoppedAgents: { save: never } as unknown as import('./stoppedAgents.js').StoppedAgentStore,
    backendFor: () => ({ kill: never, paneState: never }), serverOf: never, agentReconciler: { suppress: never, holdRoute: never, releaseRoute: never, nudge: never },
    forgetSession: never, markDeleted: never, clearDeleted: never, stopNative: never,
  })
  const f = await httpFixture(id => stopJobs.has(id))
  const stopping = stop(source)
  const refused = expect(stopping).rejects.toThrow('fixture Stop did not proceed')
  expect(await f.post()).toEqual({ status: 200, body: { pending: true } })
  expect(f.registered).not.toHaveBeenCalled()
  expect(registry.byAgent(source)?.sessionId).toBe('')
  expect(f.reasons.some(reason => reason?.includes('Stop'))).toBe(true)
  expect(never).not.toHaveBeenCalled()
  fail(new Error('fixture Stop did not proceed'))
  await refused
})

it('recovers a peer-changed fileless binding only after fresh native source admission', async () => {
  ;(await removeRegistryAgent(registry, target))
  const agent = (await registry.openProcessAgent({ engine: 'hermes', tmuxPane: '%1', cwd: root,
    processIdentity: { pid: 6101, startMarker: 'fixture-start', executable: '<hermes>' } }))!.entry
  const body = { engine: 'hermes' as const, tmuxPane: '%1', sessionId: '20261010_050000_abcdef', cwd: root, processIdentity: agent.processIdentity! }
  await registry.flush()
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register(body)))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  peerRows.find((row: { agentId: string }) => row.agentId === agent.agentId).cwd = '/fixture/peer-folder'
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  await expect((async () => (await registry.register(body)))()).rejects.toThrow('different durable owner')
  expect((await registry.register(body))?.entry.identityHold).toContain('concurrent binding')
  const result = (await registry.register(body, { verifiedNativeSource: true }))!
  expect(result.entry.identityHold).toBeUndefined()
  expect(result.entry.interpretationHold).toBeTruthy()
})

it('revokes a stale displaced-owner draft when a peer gave that owner another conversation', async () => {
  expect((await registry.register(input(A, transcript, '%2')))).not.toBeNull()
  registry.setActive(source, false)
  await registry.flush()
  fault.directorySync = true; fault.renamed = false
  await expect((async () => (await registry.register({ ...input(A, transcript, '%2'), title: 'unconfirmed title' })))()).rejects.toThrow('registry storage write failed')
  fault.directorySync = false
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  const peerRows = JSON.parse(readFileSync(file, 'utf8'))
  Object.assign(peerRows.find((row: { agentId: string }) => row.agentId === source), { sessionId: B, transcriptPath: other })
  writeFileSync(file, JSON.stringify(peerRows, null, 2))
  const disk = readFileSync(file, 'utf8')
  // This draft's target is outside the recovered group, but its displaced owner is
  // inside it. Returning stale orphan metadata would let binding delete that owner.
  await expect((async () => (await registry.register(input())))()).rejects.toThrow('different durable owner')
  expect(registry.byAgent(target)?.engine).toBe('terminal')
  expect(registry.bySession(B)?.agentId).toBe(source)
  expect(readFileSync(file, 'utf8')).toBe(disk)
  expect((await registry.register(input()))?.orphaned).toBeNull()
  expect(registry.bySession(B)?.agentId).toBe(source)
})


it('does not let a newly healthy prompt bypass its already-held predecessor', async () => {
  const f = await httpFixture()
  fault.rename = true
  expect((await f.post({ model: 'first' })).body).toEqual({ pending: true })
  fault.rename = false
  await f.post({ model: 'second' })
  await vi.waitFor(() => expect(f.registered.mock.calls.map(([entry]) => entry.model)).toEqual(['first', 'second']), { timeout: 4_000 })
})

it('keeps the older hold visible when a competing delegated delivery is refused', async () => {
  const f = await httpFixture(), firedAt = Date.now()
  fault.rename = true
  await f.post({}, { firedAt })
  const child = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(child, '{\n')
  await f.post({ sessionId: B, transcriptPath: child }, { firedAt: firedAt + 1 })
  writeFileSync(child, header(B, true))
  await vi.waitFor(() => expect(f.reasons.at(-1)).toContain('registry storage write failed'), { timeout: 3_000 })
  expect(f.registered).not.toHaveBeenCalled()
  fault.rename = false
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 3_000 })
  expect(f.reasons.at(-1)).toBeUndefined()
})

it('contains a failed status publisher without losing durable prompt notification', async () => {
  const f = await httpFixture(() => false, 65_536, { onAdmissionHeld: () => { throw Error('fixture status unavailable') } })
  fault.rename = true
  await f.post()
  fault.rename = false
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 3_000 })
})

it('does not let a delayed older ordinary hook replace a newer accepted conversation', async () => {
  ;(await registry.register(input(A, transcript, '%2')))
  const f = await httpFixture()
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  const time = Date.now() + 10_000
  expect((await f.post({ sessionId: B, transcriptPath: other }, { firedAt: time + 1 })).body).toEqual({ ok: true })
  expect((await f.post({}, { firedAt: time })).body).toEqual({ ignored: true, reason: 'stale_hook' })
  expect(registry.byAgent(source)?.sessionId).toBe(B)
  expect(f.committed()).toEqual([B])
})

// A rebind replays the new transcript's first turn only on the engine's own new-conversation hook, born after the
// binding it replaced (lib/firstTurnReplay.ts). Codex's threads that start with no history are `startup` and `clear`;
// a resume (the retarget's fork comes back as `codex resume`), a compaction, a fork or a hook with no source carries
// history, and says nothing.
it.each([
  ['SessionStart', 'startup', true], ['SessionStart', 'clear', true], ['SessionStart', 'resume', false],
  ['SessionStart', 'compact', false], ['SessionStart', 'fork', false], ['UserPromptSubmit', undefined, false],
] as const)('a Codex rebind on %s %s says when the binding it replaced began only for a new conversation', async (hookEvent, from, said) => {
  const f = await httpFixture(), time = Date.now() + 10_000
  expect((await f.post({ hookEvent: 'SessionStart', source: 'startup' }, { firedAt: time })).body).toEqual({ ok: true })
  expect(f.registered.mock.calls[0]![1]).not.toHaveProperty('newConversationSince')
  const since = registry.byAgent(source)!.boundAt
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  expect((await f.post({ sessionId: B, transcriptPath: other, hookEvent, source: from }, { firedAt: time + 1 })).body).toEqual({ ok: true })
  const meta = f.registered.mock.calls[1]![1]
  expect(meta.rebound).toBe(A)
  if (said) expect(meta.newConversationSince).toBe(since)
  else expect(meta).not.toHaveProperty('newConversationSince')
})

it.each([['clear', true], ['startup', false], ['resume', false], ['compact', false]] as const)(
  'a Claude Code rebind on SessionStart %s says when the binding it replaced began only for a new conversation', async (from, said) => {
    const agent = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<claude>' } }))!.entry
    const conversation = (id: string) => {
      const path = join(root, '.claude', 'projects', 'fixture', `${id}.jsonl`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify({ type: 'user', cwd: root, sessionId: id, isSidechain: false }) + '\n')
      return path
    }
    const f = await httpFixture(), time = Date.now() + 10_000
    const post = (sessionId: string, value: string, firedAt: number) => f.post({ engine: 'claude', tmuxPane: '%3', sessionId,
      transcriptPath: conversation(sessionId), hookEvent: 'SessionStart', source: value }, { firedAt })
    expect((await post(A, 'startup', time)).body).toEqual({ ok: true })
    const since = registry.byAgent(agent.agentId)!.boundAt
    expect((await post(B, from, time + 1)).body).toEqual({ ok: true })
    const meta = f.registered.mock.calls[1]![1]
    expect(meta.rebound).toBe(A)
    if (said) expect(meta.newConversationSince).toBe(since)
    else expect(meta).not.toHaveProperty('newConversationSince')
  })

// An engine whose contract names no new-conversation hook never says one, whatever source its hook carries.
it('a rebind of an engine with no new-conversation hook says nothing of when the binding it replaced began', async () => {
  const agent = (await registry.openProcessAgent({ engine: 'grok', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<grok>' } }))!.entry
  const f = await httpFixture(), time = Date.now() + 10_000
  const post = (sessionId: string, firedAt: number) => f.post({ engine: 'grok', tmuxPane: '%3', sessionId, transcriptPath: undefined,
    hookEvent: 'SessionStart', source: 'clear' }, { firedAt })
  expect((await post(A, time)).body).toEqual({ ok: true })
  expect((await post(B, time + 1)).body).toEqual({ ok: true })
  expect(registry.byAgent(agent.agentId)?.sessionId).toBe(B)
  expect(f.registered.mock.calls[1]![1].rebound).toBe(A)
  expect(f.registered.mock.calls[1]![1]).not.toHaveProperty('newConversationSince')
})

// #4622: a resumed row no hook has bound yet (`boundAt: null`) began with its engine's process, whose start it holds.
it('a resumed Codex row that starts a new conversation says its engine process began the binding it replaced', async () => {
  ;(await registry.register(input(A, transcript, '%2')))
  const saved = structuredClone(registry.byAgent(source)!)
  ;(await removeRegistryAgent(registry, source))
  ;(await registry.resumePendingAgent(saved, [{ backend: 'tmux', paneId: '%2' }]))
  const startMarker = 'w:134400000000000000'
  ;(await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%2', cwd: root,
    processIdentity: { pid: 5102, startMarker, executable: '<codex>' } }))
  expect(registry.byAgent(source)).toMatchObject({ sessionId: A, boundAt: null, processIdentity: { startMarker } })
  const f = await httpFixture()
  const other = join(home, 'sessions', `rollout-${B}.jsonl`); writeFileSync(other, header(B))
  expect((await f.post({ sessionId: B, transcriptPath: other, hookEvent: 'SessionStart', source: 'startup' },
    { firedAt: Date.now() + 10_000 })).body).toEqual({ ok: true })
  expect(f.registered.mock.calls[0]![1]).toMatchObject({ rebound: A, newConversationSince: startMarkerMs(startMarker) })
})

it('acknowledges a repeated delivery both while held and after acceptance without announcing it twice', async () => {
  const f = await httpFixture()
  const delivery = { id: 'fixture-delivery-0001' }
  fault.rename = true
  expect((await f.post({}, delivery)).body).toEqual({ pending: true })
  expect((await f.post({}, delivery)).body).toEqual({ pending: true })
  expect(await f.post({ prompt: 'conflicting prompt' }, delivery)).toEqual({ status: 409, body: { pending: false, error: 'HOOK_DELIVERY_CONFLICT' } })
  fault.rename = false
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 4_000 })
  expect((await f.post({}, delivery)).body).toEqual({ ok: true })
  expect(f.committed()).toEqual([A])
})

it('holds new deliveries at receipt capacity without evicting completed acknowledgements', async () => {
  const f = await httpFixture(() => false, 1)
  const original = { id: 'fixture-delivery-0001' }
  expect((await f.post({}, original)).body).toEqual({ ok: true })
  expect((await f.post({}, { id: 'fixture-delivery-0002' })).status).toBe(429)
  expect((await f.post({}, original)).body).toEqual({ ok: true })
  expect(f.registered).toHaveBeenCalledOnce()
})

it('bounds retained native payload bytes without dropping an already-owned prompt', async () => {
  const f = await httpFixture(() => false, 65_536, {}, 100_000)
  fault.rename = true
  const delivery = { id: 'fixture-delivery-0001' }
  const prompt = 'x'.repeat(40_000)
  expect((await f.post({ prompt }, delivery)).body).toEqual({ pending: true })
  expect((await f.post({ prompt }, { id: 'fixture-delivery-0002' })).status).toBe(429)
  fault.rename = false
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 3_000 })
  expect((await f.post({ prompt }, delivery)).body).toEqual({ ok: true })
  expect((await f.post({ prompt }, { id: 'fixture-delivery-0002' })).body).toEqual({ ok: true })
})

it('keeps a completed delivery acknowledgement when the same process gains another route', async () => {
  const f = await httpFixture()
  const delivery = { id: 'fixture-delivery-0001' }
  expect((await f.post({}, delivery)).body).toEqual({ ok: true })
  const row = registry.byAgent(source)!
  row.runtimes.push({ backend: 'tmux', paneId: '%3' })
  row.primaryRuntimeKey = 'tmux\u0000%3'
  expect((await f.post({}, delivery)).body).toEqual({ ok: true })
  expect(f.committed()).toEqual([A])
})

it('refuses an HTTP hook whose matched process changed at the real core resolver continuation', async () => {
  const discovery = await import('./terminalAgentDiscovery.js')
  vi.spyOn(discovery, 'processRows').mockResolvedValue([
    { pid: 6102, parentPid: 5102, startMarker: 'fixture-start', executable: '<hook>', args: '' },
    { pid: 5102, parentPid: 1, startMarker: 'fixture-start', executable: '<codex>', args: '' },
  ])
  const { createEngineHooks } = await import('../core/engines/hooks.js')
  const row = registry.byAgent(source)!
  const hooks = createEngineHooks({ tmuxBackend: {}, syncSession: vi.fn(), registry: { byAgent: registry.byAgent, byRuntimeEngine: () => {
    queueMicrotask(() => { row.processIdentity!.startMarker = 'replacement' })
    return row
  } }, agentReconciler: { triggerHint: vi.fn(async () => true), nudge: vi.fn() } as never })
  const f = await httpFixture(() => false, 65_536, { resolveHookAgent: hooks.resolveHookAgent })
  expect((await f.post({ callerPid: 6102 })).body).toEqual({ ignored: true, reason: 'stale_hook' })
  expect(f.registered).not.toHaveBeenCalled()
  expect(row.sessionId).toBe('')
})

it.each(['cursor', 'commandcode'] as const)('retains %s Stop before recovered registration can attach or close a newer turn', async engine => {
  if (engine === 'commandcode') {
    const { commandcodeTranscriptPath } = await import('../engines/commandcode/contract.js')
    const path = commandcodeTranscriptPath(root, A)!
    mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{}\n')
  }
  const owner = (await registry.openProcessAgent({ engine, tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  const onTurnStop = vi.fn(), order: string[] = []
  let retain = false
  const onAdmissionStop = vi.fn((_row, unmatched) => { expect(unmatched).toBe(true); order.push('retain'); return retain })
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop,
    onRegistered: () => { order.push('attach'); expect(order[order.length - 2]).toBe('retain') } })
  const delivery = { id: 'fixture-stop-delivery-01', firedAt: Date.now() }
  const body = { engine, sessionId: A, transcriptPath: undefined, tmuxPane: '%3', callerPid: 7203,
    hookEvent: engine === 'cursor' ? 'stop' : 'Stop', prompt: undefined, status: 'error' }
  fault.rename = true
  expect((await f.post(body, delivery)).body).toEqual({ pending: true })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  expect(onAdmissionStop).not.toHaveBeenCalled()
  fault.rename = false
  await vi.waitFor(() => expect(onAdmissionStop).toHaveBeenCalled(), { timeout: 3_000 })
  expect(order).not.toContain('attach')
  // Native binding is durable now, but a refused completion claim remains pending.
  expect(registry.byAgent(owner.agentId)?.sessionId).toBe(A)
  retain = true
  await vi.waitFor(() => expect(order).toContain('attach'), { timeout: 3_000 })
  expect(onTurnStop).not.toHaveBeenCalled()
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  expect((await f.post({ ...body, status: 'done' }, delivery, 'turn-stop')).status).toBe(409)
  expect((await f.post({ ...body, transcriptPath: '/fixture/changed' }, delivery, 'turn-stop')).status).toBe(409)
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('claims an immediate already-bound linked Stop once, including concurrent retries', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn()
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop: (_row, unmatched) => {
    expect(unmatched).toBe(false); return false
  } })
  const delivery = { id: 'fixture-stop-delivery-02', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  expect((await f.post(body, delivery)).body).toEqual({ ok: true })
  expect((await Promise.all([f.post(body, delivery, 'turn-stop'), f.post(body, delivery, 'turn-stop')])).map(value => value.body))
    .toEqual([{ ok: true }, { ok: true, duplicate: true }])
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ ok: true, duplicate: true })
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: A, status: undefined, transcriptPath: undefined, firedAt: delivery.firedAt,
    arrivedAt: expect.any(Number) })
})

it('claims an already-bound linked Stop once when its registration write outlives the reply grace', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  // As the core's attach does for a bound session with a turn: it holds only an unmatched Stop.
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop })
  const delivery = { id: 'fixture-stop-slow-write-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const flush = hold(), registration = f.post(body, delivery)
  await flush.entered
  timers.fire(250)
  // notify.mjs sends turn-stop once, whatever the registration answered, and leaves on pending.
  expect((await registration).body).toEqual({ pending: true })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  // A duplicate in flight is the same Stop, never a second one.
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  flush.release()
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce())
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), false)
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce())
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: A, status: undefined, transcriptPath: undefined, firedAt: delivery.firedAt,
    arrivedAt: expect.any(Number) })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ ok: true, duplicate: true })
  expect(onTurnStop).toHaveBeenCalledOnce()
})

it('never claims a parked linked Stop whose registration is rejected', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  const log = vi.spyOn(console, 'log')
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop })
  const delivery = { id: 'fixture-stop-rejected-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const flush = hold(), registration = f.post(body, delivery)
  await flush.entered
  timers.fire(250)
  expect((await registration).body).toEqual({ pending: true })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  // The agent goes inactive while its write is in flight: the registration is refused as stale.
  registry.byAgent(owner.agentId)!.active = false
  flush.release()
  await vi.waitFor(() => expect(log.mock.calls.some(([line]) => String(line).includes('ignored · stale_hook'))).toBe(true), { timeout: 3_000 })
  expect(f.registered).not.toHaveBeenCalled()
  expect(onAdmissionStop).not.toHaveBeenCalled()
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('says when a parked linked Stop closes nothing once its registration is accepted', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  const log = vi.spyOn(console, 'log')
  // The agent goes inactive the moment its registration is accepted, before the parked Stop is claimed.
  const onRegistered = vi.fn(() => { registry.byAgent(owner.agentId)!.active = false })
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop, onRegistered })
  const delivery = { id: 'fixture-stop-unclaimed-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const flush = hold(), registration = f.post(body, delivery)
  await flush.entered
  timers.fire(250)
  expect((await registration).body).toEqual({ pending: true })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  flush.release()
  // Its client left on pending and hears nothing more: the daemon log is where it is seen.
  await vi.waitFor(() => expect(log.mock.calls.map(([line]) => String(line)))
    .toContain(`[hooks] ${A.slice(0, 8)} parked Stop not claimed · status=403`), { timeout: 3_000 })
  expect(onRegistered).toHaveBeenCalledOnce()
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('counts a parked linked Stop in the hook receipts\' byte budget until its registration settles', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  // Room for the registration, its 200 KB parked Stop, or the 100 KB prompt below: never all three.
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop }, 250_000)
  const delivery = { id: 'fixture-stop-parked-budget-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const flush = hold(), registration = f.post(body, delivery)
  await flush.entered
  timers.fire(250)
  expect((await registration).body).toEqual({ pending: true })
  expect((await f.post({ ...body, prompt: 'x'.repeat(100_000) }, delivery, 'turn-stop')).body).toEqual({ pending: true })
  const prompt = { ...body, hookEvent: 'beforeSubmitPrompt', prompt: 'y'.repeat(50_000) }, next = { id: 'fixture-prompt-after-park-01' }
  expect(await f.post(prompt, next)).toEqual({ status: 429, body: expect.objectContaining({ error: 'HOOK_ADMISSION_BUSY' }) })
  flush.release()
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce())
  // Claimed, the parked Stop no longer holds its bytes.
  expect((await f.post(prompt, next)).status).toBe(200)
})

it('claims a linked Stop once when it queued only behind the slow registry write of its agent\'s earlier hook', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  // The turn its session's stream shows open: the Stop's own as it arrives with its registration, a later one after.
  let shown = 'turn-1'
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop, turnShown: () => shown })
  const firedAt = Date.now()
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  // The turn's prompt hook, whose registry write a slow disk holds open.
  const flush = hold(), prompt = f.post({ ...body, hookEvent: 'beforeSubmitPrompt' }, { id: 'fixture-prompt-slow-write-01', firedAt: firedAt - 1 })
  await flush.entered
  timers.fire(250)
  expect((await prompt).body).toEqual({ pending: true })
  const delivery = { id: 'fixture-stop-queued-write-01', firedAt }
  const sent = Date.now()
  expect((await f.post(body, delivery)).body).toEqual({ pending: true })
  const answered = Date.now()
  shown = 'turn-2'
  // The linked delivery comes on a later millisecond: the Stop arrived with its registration, not with it.
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(answered))
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  flush.release()
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledTimes(2))
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), false)
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce())
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: A, status: undefined, transcriptPath: undefined, firedAt,
    arrivedAt: expect.any(Number), arrivedTurn: 'turn-1' })
  const { arrivedAt } = onTurnStop.mock.calls[0]![0] as { arrivedAt: number }
  expect(arrivedAt).toBeGreaterThanOrEqual(sent)
  expect(arrivedAt).toBeLessThanOrEqual(answered)
})

it.each(['before', 'after'] as const)('keeps a linked Stop unmatched when the earlier hook it queued behind is held %s it arrives', async when => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop })
  const firedAt = Date.now()
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  // A held hook is a real wait, unlike a slow write: the Stop behind it may belong to an earlier turn.
  const flush = when === 'after' ? hold() : undefined
  if (!flush) fault.rename = true
  const prompt = f.post({ ...body, hookEvent: 'beforeSubmitPrompt' }, { id: 'fixture-prompt-held-01', firedAt: firedAt - 1 })
  if (flush) { await flush.entered; timers.fire(250) }
  expect((await prompt).body).toEqual({ pending: true })
  const delivery = { id: 'fixture-stop-queued-hold-01', firedAt }
  expect((await f.post(body, delivery)).body).toEqual({ pending: true })
  if (flush) { fault.rename = true; flush.release() }
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  await vi.waitFor(() => expect(f.reasons.some(reason => reason?.includes('registry storage write failed'))).toBe(true), { timeout: 3_000 })
  fault.rename = false
  await vi.waitFor(() => expect(onAdmissionStop).toHaveBeenCalled(), { timeout: 3_000 })
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), true)
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledTimes(2))
  expect(onTurnStop).not.toHaveBeenCalled()
})

it.each([false, true])('retains an overtaking Stop after process resolution recovers, with onWait: %s', async waiting => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  let finish: ((row: typeof owner) => void) | undefined
  const held = vi.fn(() => true), stopped = vi.fn()
  const f = await httpFixture(() => false, 65_536, { onAdmissionStop: held, onTurnStop: stopped,
    resolveHookAgent: async ({ onWait }) => { if (waiting) onWait?.(); return new Promise(resolve => { finish = resolve }) } })
  const delivery = { id: 'fixture-stop-delivery-03', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const registration = f.post(body, delivery)
  if (waiting) expect(await registration).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  await vi.waitFor(() => expect(finish).toBeDefined())
  // Before any wait it is kept, as its first read may yet go into the table wait; it is judged unmatched all the same.
  expect(await f.post(body, delivery, 'turn-stop')).toMatchObject(waiting
    ? { status: 202, body: { pending: false, retry: true } } : { status: 200, body: { pending: true } })
  finish!(structuredClone(registry.byAgent(owner.agentId)!))
  await registration
  await vi.waitFor(() => expect(held).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), true))
  expect(stopped).not.toHaveBeenCalled()
})

// A Cursor registration Stop of session A whose process resolution waits on the test: for the process table at once
// (`tableAtOnce`), or for whatever the test calls. Later resolutions, the linked Stop's own check, read the pane at once.
async function tableWaitFixture({ tableAtOnce = true } = {}) {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const waits: { finish?: (row: RegisteredRow | null) => void; onWait?: () => void; onTableWait?: () => void } = {}
  // As the core's attach does: it holds only an unmatched Stop.
  const onTurnStop = vi.fn(), onAdmissionStop = vi.fn((_row: unknown, unmatched: boolean) => unmatched)
  let resolutions = 0
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop,
    resolveHookAgent: async ({ onWait, onTableWait }) => {
      if (resolutions++) return structuredClone(registry.byPaneEngine('%3', 'cursor') ?? null)
      Object.assign(waits, { onWait, onTableWait })
      if (tableAtOnce) onTableWait?.()
      return new Promise(resolve => { waits.finish = resolve })
    } })
  const delivery = { id: 'fixture-stop-table-wait-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  const registration = f.post(body, delivery)
  await vi.waitFor(() => expect(waits.finish).toBeDefined())
  const finish = () => waits.finish!(structuredClone(registry.byPaneEngine('%3', 'cursor') ?? null))
  return { f, owner, waits, onTurnStop, onAdmissionStop, delivery, body, registration, finish }
}
type RegisteredRow = NonNullable<ReturnType<typeof registry.byAgent>>

it('judges a linked Stop that waited only for the process table by its row as it stands, and claims it once', async () => {
  const { f, owner, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture()
  expect(await registration).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  // Its client sends the linked turn-stop once and leaves on pending: kept, it is claimed after acceptance.
  expect(await f.post(body, delivery, 'turn-stop')).toEqual({ status: 200, body: { pending: true } })
  finish()
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), false)
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce())
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: A, status: undefined, transcriptPath: undefined, firedAt: delivery.firedAt,
    arrivedAt: expect.any(Number) })
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ ok: true, duplicate: true })
  expect(onTurnStop).toHaveBeenCalledOnce()
})

it.each([
  ['its row records another process meanwhile', async () => {
    await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 7104, startMarker: 'fixture-start', executable: '<engine>' } })
  }],
  ['its row is bound to another session', async (owner: RegisteredRow) => {
    await registry.register({ engine: 'cursor', sessionId: B, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! })
  }],
  ['its row names another transcript', async (owner: RegisteredRow) => {
    const other = join(root, '.cursor', 'projects', 'fixture', 'agent-transcripts', B, `${B}.jsonl`)
    mkdirSync(dirname(other), { recursive: true }); writeFileSync(other, '{}\n')
    registry.byAgent(owner.agentId)!.transcriptPath = other
  }],
  ['its row is held', async (owner: RegisteredRow) => {
    registry.byAgent(owner.agentId)!.interpretationHold = 'Stop could not be matched to its turn'
  }],
] as const)('keeps a Stop that waited only for the process table unmatched or refused when %s, and closes nothing', async (_case, meanwhile) => {
  const { f, owner, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture()
  const log = vi.spyOn(console, 'log')
  expect((await registration).status).toBe(202)
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  await meanwhile(owner)
  finish()
  // Settled one way or the other: judged unmatched at commit, or refused by the admission (a row moved to another
  // session takes no registration of an earlier one).
  await vi.waitFor(() => expect(onAdmissionStop.mock.calls.length
    + log.mock.calls.filter(([line]) => String(line).includes(`${A.slice(0, 8)} stop ignored · `)).length).toBe(1), { timeout: 3_000 })
  expect(onAdmissionStop.mock.calls.every(([, unmatched]) => unmatched)).toBe(true)
  // The delivery kept during the wait, claimed after acceptance or dropped with its registration, closes nothing.
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  expect(onTurnStop).not.toHaveBeenCalled()
})

// Its client gives up on the registration at 500 ms and sends the linked turn-stop at once, while the first read of the
// table still runs: a read that fails does so only at its 3 s timeout, and only then is the table waited for.
it('keeps a linked Stop that came during the first table read, and claims it once that read went into the table wait', async () => {
  const { f, owner, waits, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture({ tableAtOnce: false })
  expect(await f.post(body, delivery, 'turn-stop')).toEqual({ status: 200, body: { pending: true } })
  waits.onTableWait!()
  expect((await registration).status).toBe(202)
  finish()
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: owner.agentId }), false)
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: A, firedAt: delivery.firedAt }))
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ ok: true, duplicate: true })
})

it('judges a linked Stop that came during a first read that then succeeded as before: unmatched, and closes nothing', async () => {
  const { f, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture({ tableAtOnce: false })
  expect(await f.post(body, delivery, 'turn-stop')).toEqual({ status: 200, body: { pending: true } })
  finish()
  expect((await registration).status).toBe(200)
  await vi.waitFor(() => expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.anything(), true), { timeout: 3_000 })
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('keeps today\'s rule when a process-record wait follows the table wait', async () => {
  const { f, waits, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture()
  expect((await registration).status).toBe(202)
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  waits.onWait!()
  finish()
  await vi.waitFor(() => expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.anything(), true), { timeout: 3_000 })
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('keeps today\'s rule for a second delivery of the registration itself during a table-only wait', async () => {
  const { f, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture()
  expect((await registration).status).toBe(202)
  expect(await f.post(body, delivery)).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  expect(await f.post(body, delivery, 'turn-stop')).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  finish()
  await vi.waitFor(() => expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.anything(), true), { timeout: 3_000 })
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('refuses a linked delivery that names another session during a table-only wait, 409, keeps nothing and closes nothing', async () => {
  const { f, onTurnStop, onAdmissionStop, delivery, body, registration, finish } = await tableWaitFixture()
  expect((await registration).status).toBe(202)
  expect((await f.post({ ...body, sessionId: B }, delivery, 'turn-stop')).status).toBe(409)
  finish()
  await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(onAdmissionStop).toHaveBeenCalledOnce()
  expect(onTurnStop).not.toHaveBeenCalled()
})

it('refuses a second linked delivery kept during a table-only wait that says something else, 409, and claims the first once', async () => {
  const { f, onTurnStop, delivery, body, registration, finish } = await tableWaitFixture()
  expect((await registration).status).toBe(202)
  expect(await f.post(body, delivery, 'turn-stop')).toEqual({ status: 200, body: { pending: true } })
  expect((await f.post({ ...body, transcriptPath: join(root, 'other.jsonl') }, delivery, 'turn-stop')).status).toBe(409)
  finish()
  await vi.waitFor(() => expect(onTurnStop).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(onTurnStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: A, transcriptPath: undefined }))
})

it('drops the kept linked delivery of a registration rejected after its table wait, and closes nothing', async () => {
  const { f, waits, onTurnStop, onAdmissionStop, delivery, body, registration } = await tableWaitFixture()
  const log = vi.spyOn(console, 'log')
  expect((await registration).status).toBe(202)
  expect((await f.post(body, delivery, 'turn-stop')).body).not.toMatchObject({ ok: true })
  waits.finish!(null)
  await vi.waitFor(() => expect(log.mock.calls.some(([line]) => String(line).includes('ignored · no_matching_engine_process'))).toBe(true))
  expect(await f.post(body, delivery, 'turn-stop')).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  expect(f.registered).not.toHaveBeenCalled()
  expect(onAdmissionStop).not.toHaveBeenCalled()
  expect(onTurnStop).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a held delivery through route changes and requires its original pane: %s', async removeHint => {
  const f = await httpFixture(), delivery = { id: 'fixture-held-route-01', firedAt: Date.now() }
  fault.rename = true
  expect((await f.post({}, delivery)).body).toEqual({ pending: true })
  fault.rename = false
  registry.updateRuntimes(source, removeHint ? [{ backend: 'tmux', paneId: '%3' }]
    : [{ backend: 'tmux', paneId: '%2' }, { backend: 'tmux', paneId: '%3' }], 'tmux\u0000%3')
  if (removeHint) {
    await vi.waitFor(() => expect(f.reasons.some(reason => reason?.includes('original hook pane'))).toBe(true), { timeout: 3_000 })
    expect(f.registered).not.toHaveBeenCalled()
    registry.updateRuntimes(source, [{ backend: 'tmux', paneId: '%2' }, { backend: 'tmux', paneId: '%3' }], 'tmux\u0000%3')
  }
  expect((await f.post({}, delivery)).body).toEqual({ pending: true })
  await vi.waitFor(() => expect(f.committed()).toEqual([A]), { timeout: 3_000 })
  expect(registry.byAgent(source)?.primaryRuntimeKey).toBe('tmux\u0000%3')
  expect(registry.byAgent(source)?.runtimes).toEqual([{ backend: 'tmux', paneId: '%2' }, { backend: 'tmux', paneId: '%3' }])
  expect((await f.post({}, delivery)).body).toEqual({ ok: true })
  expect(f.registered).toHaveBeenCalledOnce()
})

it('holds a same-owner linked Stop after interpretation recovered, without closing its later turn', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn(), holds: boolean[] = []
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop: (row, unmatched) => {
    holds.push(unmatched)
    if (unmatched) row.interpretationHold = 'Stop could not be matched to its turn'
    return unmatched
  } })
  const delivery = { id: 'fixture-stop-recovered-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  expect((await f.post(body, delivery)).body).toEqual({ ok: true })
  const row = registry.byAgent(owner.agentId)!
  row.identityHold = 'native source unavailable'
  row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
  delete row.identityHold
  row.evidenceRevision++
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  expect(row.interpretationHold).toContain('could not be matched')
  expect(holds).toEqual([false, true])
  expect(onTurnStop).not.toHaveBeenCalled()
  // A later Cancel clears interpretation; a duplicate must not recreate the old obligation.
  delete row.interpretationHold
  expect((await f.post(body, delivery, 'turn-stop')).body).toEqual({ pending: true })
  expect(row.interpretationHold).toBeUndefined()
  expect(holds).toEqual([false, true])
})

it.each(['before-followup', 'during-followup', 'during-registration', 'during-initial-resolution'] as const)('Cancel supersedes original Stop %s without closing a newer turn', async phase => {
  const { createAttach } = await import('../core/transcripts/attach.js')
  const { createSessionNormalizers } = await import('../core/transcripts/normalizers.js')
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const row = registry.byAgent(owner.agentId)!
  // Only the core's eager cancellation fence is needed. Unexpected attachment
  // or native interpretation would fail this fixture before any external access.
  const attach = createAttach({ normalizers: createSessionNormalizers(noOtherStreams(), { open: () => false, closed: () => {}, forget: () => {} }), resolve: registry.byAgent } as import('../core/transcripts/attach.js').AttachDeps)
  let laterTurnOpen = false, resolutions = 0
  let finish: (() => void) | undefined
  const onTurnStop = vi.fn(() => { laterTurnOpen = false })
  const onAdmissionStop = vi.fn(() => false)
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop,
    captureAdmissionStop: attach.captureAdmissionStop,
    resolveHookAgent: async () => {
      resolutions++
      if (phase === 'during-followup' && resolutions === 2 || phase === 'during-initial-resolution' && resolutions === 1) {
        await new Promise<void>(resolve => { finish = resolve })
      }
      return structuredClone(registry.byAgent(row.agentId)!)
    } })
  const delivery = { id: 'fixture-stop-cancelled-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  if (phase === 'during-registration') fault.rename = true
  const registration = f.post(body, delivery)
  if (phase === 'during-initial-resolution') await vi.waitFor(() => expect(finish).toBeDefined())
  else expect((await registration).body).toEqual(phase === 'during-registration' ? { pending: true } : { ok: true })
  const followup = phase === 'during-followup' ? f.post(body, delivery, 'turn-stop') : undefined
  if (followup) await vi.waitFor(() => expect(finish).toBeDefined())
  attach.beforeCancel(row)
  laterTurnOpen = true
  if (phase === 'during-initial-resolution') {
    // A retry must share the original cancellation witness, even when it could
    // resolve sooner after Cancel than the first request that was already taken.
    expect(await f.post(body, delivery)).toMatchObject({ status: 202, body: { pending: false, retry: true } })
    expect(await f.post({ ...body, title: 'different delivery' }, delivery)).toMatchObject({ status: 409 })
    expect(resolutions).toBe(1)
  }
  fault.rename = false
  finish?.()
  await registration
  if (phase === 'during-registration') await vi.waitFor(() => expect(f.registered).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect((await (followup ?? f.post(body, delivery, 'turn-stop'))).body).toEqual({ ok: true, duplicate: true })
  expect(onTurnStop).not.toHaveBeenCalled()
  expect(onAdmissionStop).toHaveBeenCalledTimes(phase === 'during-registration' || phase === 'during-initial-resolution' ? 0 : 1)
  expect(laterTurnOpen).toBe(true)
  attach.forget(A)
})

it('rechecks the completion claim after a concurrent duplicate waits across recovery', async () => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const finishes: Array<() => void> = [], onAdmissionStop = vi.fn(() => false)
  let resolutions = 0
  const onTurnStop = vi.fn(() => {
    const row = registry.byAgent(owner.agentId)!
    row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
  })
  const f = await httpFixture(() => false, 65_536, { onTurnStop, onAdmissionStop,
    resolveHookAgent: async () => {
      if (++resolutions > 1) await new Promise<void>(resolve => finishes.push(resolve))
      return structuredClone(registry.byAgent(owner.agentId)!)
    } })
  const delivery = { id: 'fixture-stop-concurrent-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  expect((await f.post(body, delivery)).body).toEqual({ ok: true })
  const first = f.post(body, delivery, 'turn-stop')
  await vi.waitFor(() => expect(finishes).toHaveLength(1))
  const duplicate = f.post(body, delivery, 'turn-stop')
  await vi.waitFor(() => expect(finishes).toHaveLength(2))
  finishes[0]()
  expect((await first).body).toEqual({ ok: true })
  finishes[1]()
  expect((await duplicate).body).toEqual({ ok: true, duplicate: true })
  expect(onTurnStop).toHaveBeenCalledOnce()
  expect(onAdmissionStop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: A }), false)
})

it.each(['records', 'bytes'] as const)('never lets a linked Stop bypass refused admission at %s capacity', async capacity => {
  const owner = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
    processIdentity: { pid: 7103, startMarker: 'fixture-start', executable: '<engine>' } }))!.entry
  ;(await registry.register({ engine: 'cursor', sessionId: A, tmuxPane: '%3', cwd: root, processIdentity: owner.processIdentity! }))
  const onTurnStop = vi.fn()
  const f = await httpFixture(() => false, capacity === 'records' ? 0 : 65_536, { onTurnStop }, capacity === 'bytes' ? 0 : undefined)
  const delivery = { id: 'fixture-unowned-stop-01', firedAt: Date.now() }
  const body = { engine: 'cursor', sessionId: A, transcriptPath: undefined, tmuxPane: '%3', hookEvent: 'stop', prompt: undefined }
  expect(await f.post(body, delivery)).toMatchObject({ status: 429, body: { pending: false } })
  expect(await f.post(body, delivery, 'turn-stop')).toMatchObject({ status: 202, body: { pending: false, retry: true } })
  expect(onTurnStop).not.toHaveBeenCalled()
  expect(await f.post(body, {}, 'turn-stop')).toMatchObject({ status: 200, body: { ok: true } })
  expect(onTurnStop).toHaveBeenCalledOnce()
})
