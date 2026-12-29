/** The mark that Harness's words may still be in an agent's box: kept while the row has the process it was typed into. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessIdentity, RegisteredSession, WordsInBox } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

/** The images writes made of the registry's file; `refuse` fails them, as a full disk does. */
const files = vi.hoisted(() => ({ images: 0, refuse: false }))
const boot = vi.hoisted(() => ({ changed: false }))
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', async original => {
  const actual = await deadline.slowSyncFsPromises(original)
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const image = /[\\/]registry\.json\..*\.tmp$/.test(String(args[0]))
    if (image) files.images++
    if (image && files.refuse) throw Object.assign(new Error('ENOSPC: fixture'), { code: 'ENOSPC' })
    return actual.open(...args)
  } }
})
vi.mock('./bootId.js', async original => ({ ...await original<object>(), currentBootId: () => 'fixture-boot', bootChanged: () => boot.changed }))
vi.mock('./processLiveness.js', async original => ({ ...await original<object>(),
  processLockIdentity: () => ({ startMarker: 'fixture-start', generationMarker: 'fixture-generation' }), lockOwnerAlive: () => true,
}))

const id = 'marked-agent'
const runtimes = [{ backend: 'tmux' as const, paneId: '%1' }]
const identity: ProcessIdentity = { pid: 101, executable: '/fixture/claude', startMarker: 'fixture-101' }
const another: ProcessIdentity = { pid: 202, executable: '/fixture/claude', startMarker: 'fixture-202' }
const mark: WordsInBox = { process: identity, at: 1_000 }
const instances = new Set<typeof import('./registry.js')['registry']>()
let root: string
beforeEach(() => {
  // No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  root = mkdtempSync(join(tmpdir(), 'registry-words-in-box-'))
  for (const key of ['ADAPTER_DATA_DIR', 'CLAUDE_PROJECTS_DIR']) vi.stubEnv(key, root)
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(async () => {
  files.refuse = boot.changed = false
  for (const instance of instances) await instance.flush({ exiting: true }).catch(() => {})
  instances.clear()
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules()
  rmSync(root, { recursive: true, force: true })
})

async function load() { vi.resetModules(); const mod = await import('./registry.js'); instances.add(mod.registry); mod.registry.load(); return mod }
const disk = (): RegisteredSession[] => JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'))
async function open(process = identity) {
  const mod = await load()
  expect(await mod.registry.openProcessAgent({ agentId: id, engine: 'claude', runtimes, cwd: root, processIdentity: process })).toBeTruthy()
  return mod
}
async function marked(process = identity) {
  const mod = await open(process)
  expect(mod.registry.setWordsInBox(id, { process, at: 1_000 })).toBe(true)
  await mod.registry.flush()
  expect(disk()[0].wordsInBox).toEqual({ process, at: 1_000 })
  return mod
}

it('is kept over a load', async () => {
  await marked()
  expect((await load()).registry.byAgent(id)?.wordsInBox).toEqual(mark)
})

it('says over a load that its Enter was pressed, and nothing else in its place', async () => {
  const { registry } = await marked()
  registry.setWordsInBox(id, { ...mark, entered: true })
  await registry.flush()
  expect((await load()).registry.byAgent(id)?.wordsInBox).toEqual({ ...mark, entered: true })
  const rows = disk()
  Object.assign(rows[0].wordsInBox!, { entered: 'the words' })
  writeFileSync(join(root, 'registry.json'), JSON.stringify(rows))
  expect((await load()).registry.byAgent(id)?.wordsInBox).toEqual(mark)
})

it('is carried when a session binds', async () => {
  const { registry } = await marked()
  const transcriptPath = join(root, 'session-1.jsonl')
  writeFileSync(transcriptPath, `${JSON.stringify({ type: 'user', sessionId: 'session-1' })}\n`)
  const bind = await registry.register({ engine: 'claude', sessionId: 'session-1', transcriptPath, runtimes, cwd: root, processIdentity: identity })
  expect(bind!.entry.agentId).toBe(id)
  expect(bind!.entry.wordsInBox).toEqual(mark)
  expect(disk()[0].wordsInBox).toEqual(mark)
})

type Registry = Awaited<ReturnType<typeof load>>['registry']
it.each<[string, (registry: Registry) => unknown]>([
  ['openProcessAgent', registry => registry.openProcessAgent({ engine: 'claude', runtimes, processIdentity: another })],
  ['updateProcessIdentity', registry => registry.updateProcessIdentity(id, another)],
  // What a restart and a change of account publish their new engine through.
  ['confirmLaunch', registry => registry.confirmLaunch(id, { processIdentity: another })],
])('goes when the row has another process: %s', async (_door, change) => {
  const { registry } = await marked()
  const changed = change(registry)
  // At once where the change itself is at once, before any write.
  if (!(changed instanceof Promise)) expect(registry.byAgent(id)).not.toHaveProperty('wordsInBox')
  await changed
  await registry.flush()
  expect(registry.byAgent(id)?.processIdentity).toEqual(another)
  expect(registry.byAgent(id)).not.toHaveProperty('wordsInBox')
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
})

it('goes when the row has no process', async () => {
  const { registry } = await marked()
  expect(registry.clearProcessIdentity(id)).toBe(true)
  expect(registry.byAgent(id)).not.toHaveProperty('wordsInBox')
  await registry.flush()
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
})

it('goes at the load after a reboot', async () => {
  await marked()
  boot.changed = true
  const row = (await load()).registry.byAgent(id)!
  expect(row.processIdentity).toBeNull()
  expect(row).not.toHaveProperty('wordsInBox')
})

// Linux: a stepped wall clock moves the start marker of a process that never ended (terminalTypes.ts `startTicks`).
it('stays when only the clock moved', async () => {
  const { registry } = await marked({ ...identity, startTicks: 500 })
  expect(registry.updateProcessIdentity(id, { ...identity, startTicks: 500, startMarker: 'after the step' })).toBe(true)
  await registry.flush()
  expect(registry.byAgent(id)?.wordsInBox).toBeDefined()
  expect((await load()).registry.byAgent(id)?.wordsInBox).toBeDefined()
})

it.each(['shell', 'successor'] as const)('goes when the engine leaves its shell: %s', async disposition => {
  const { registry } = await marked()
  const left = await registry.confirmEngineExit(id, disposition)
  expect(left).toMatchObject({ state: 'confirmed', entry: { engine: 'terminal' } })
  expect(registry.list()).toHaveLength(1)
  expect(registry.list()[0]).not.toHaveProperty('wordsInBox')
  expect(disk()).toHaveLength(1)
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
})

/** The marked agent archived while its pane goes on as a shell's, as a restore that cannot see its engine does
 *  (lib/retainExitedSession.ts). The engine may be running still, the words in its box. */
async function archived() {
  const { registry } = await marked()
  const { StoppedAgentStore } = await import('./stoppedAgents.js')
  const store = new StoppedAgentStore(join(root, 'stopped-agents'))
  store.save(registry.byAgent(id)!)
  expect(await registry.confirmEngineExit(id, 'successor')).toMatchObject({ state: 'confirmed', entry: { engine: 'terminal' } })
  return { registry, saved: store.get(id)!, shell: registry.list()[0].agentId }
}

it('is there when an archived agent is brought back with its engine running', async () => {
  const { registry, saved, shell } = await archived()
  expect((await registry.reinstateArchived(shell, saved, identity))?.wordsInBox).toEqual(mark)
  expect(disk()).toHaveLength(1)
  expect(disk()[0]).toMatchObject({ agentId: id, wordsInBox: mark })
})

// The row that kept the pane may have taken the running engine for its own, and had words typed into it since.
it.each(['an older one', 'none'])('is the pane\'s last holder\'s when an archived agent is brought back with %s', async had => {
  const { registry, saved, shell } = await archived()
  if (had === 'none') delete saved.wordsInBox
  expect(await registry.adoptEngine(shell, 'claude', identity)).toBeTruthy()
  const newer = { process: identity, at: 2_000 }
  expect(registry.setWordsInBox(shell, newer)).toBe(true)
  expect((await registry.reinstateArchived(shell, saved, identity))?.wordsInBox).toEqual(newer)
  expect(disk()).toHaveLength(1)
  expect(disk()[0]).toMatchObject({ agentId: id, wordsInBox: newer })
})

it('goes when an archived agent is brought back with another process', async () => {
  const { registry, saved, shell } = await archived()
  const back = await registry.reinstateArchived(shell, saved, another)
  expect(back?.agentId).toBe(id)
  expect(back).not.toHaveProperty('wordsInBox')
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
})

it('goes when an archived agent is resumed', async () => {
  const { registry, saved } = await archived()
  const resumed = await registry.resumePendingAgent(saved, [{ backend: 'tmux', paneId: '%2' }])
  expect(resumed?.agentId).toBe(id)
  expect(resumed).not.toHaveProperty('wordsInBox')
  expect(disk().find(row => row.agentId === id)).not.toHaveProperty('wordsInBox')
})

it.each<[unknown]>([[{ at: 1 }], [{ process: identity }], [{ process: identity, at: -1 }], [{ process: identity, at: 'x' }],
  [{ process: { pid: 101, startMarker: 'fixture-101' }, at: 1 }], [{ process: another, at: 1 }], ['words'], [null],
])('a half-formed one, or another process\'s, is dropped, and the row kept: %j', async wordsInBox => {
  const { strictPersistedRow } = await marked()
  const row = { ...disk()[0], wordsInBox }
  const read = strictPersistedRow(row)
  expect(read).not.toBeNull()
  expect(read).not.toHaveProperty('wordsInBox')
  writeFileSync(join(root, 'registry.json'), JSON.stringify([row]), { mode: 0o600 })
  const loaded = (await load()).registry.byAgent(id)
  expect(loaded).toBeDefined()
  expect(loaded).not.toHaveProperty('wordsInBox')
})

it('stores its process and time alone', async () => {
  const { registry } = await open()
  const more = { process: { ...identity, words: 'go on' }, at: 1_000, text: 'go on' }
  expect(registry.setWordsInBox(id, more)).toBe(true)
  await registry.flush()
  const stored = disk()[0].wordsInBox!
  expect(Object.keys(stored).sort()).toEqual(['at', 'process'])
  expect(Object.keys(stored.process).sort()).toEqual(['executable', 'pid', 'startMarker'])
  expect(readFileSync(join(root, 'registry.json'), 'utf8')).not.toContain('go on')
})

it('is not written again when nothing changes', async () => {
  const { registry } = await open()
  await registry.flush()
  const { touchedAt } = registry.byAgent(id)!
  // Asked for at all: a save of an unchanged row writes nothing, but it takes its turn and reads the file.
  const save = vi.spyOn(registry as unknown as { save(): Promise<void> }, 'save')
  const writes = async (set: WordsInBox | null) => {
    files.images = 0
    expect(registry.setWordsInBox(id, set)).toBe(true)
    await registry.flush()
    return files.images
  }
  expect(await writes(null)).toBe(0)
  expect(await writes(mark)).toBe(1)
  expect(await writes(structuredClone(mark))).toBe(0)
  expect(await writes(null)).toBe(1)
  expect(save).toHaveBeenCalledTimes(2)
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
  // A mark is no activity of the agent's.
  expect(registry.byAgent(id)!.touchedAt).toBe(touchedAt)
})

it('says false for an agent that is gone', async () => {
  const { registry } = await open()
  expect(registry.setWordsInBox('gone', mark)).toBe(false)
})

it('says false for a process that is not the row\'s, and marks nothing', async () => {
  const { registry } = await open()
  expect(registry.setWordsInBox(id, { process: another, at: 1_000 })).toBe(false)
  expect(registry.byAgent(id)).not.toHaveProperty('wordsInBox')
  registry.clearProcessIdentity(id)
  expect(registry.setWordsInBox(id, mark)).toBe(false)
  expect(registry.byAgent(id)).not.toHaveProperty('wordsInBox')
})

it('keeps the mark in memory when the write fails, and saveUnsaved writes it', async () => {
  const { registry } = await open()
  await registry.flush()
  files.refuse = true
  expect(registry.setWordsInBox(id, mark)).toBe(true)
  await registry.flush().catch(() => {})
  expect(registry.byAgent(id)?.wordsInBox).toEqual(mark)
  expect(disk()[0]).not.toHaveProperty('wordsInBox')
  files.refuse = false
  registry.saveUnsaved()
  await registry.flush()
  expect(disk()[0].wordsInBox).toEqual(mark)
})
