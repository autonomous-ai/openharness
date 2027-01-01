import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { registry as Registry } from './registry.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'
import { RENAME_WAIT_MS } from './secureState.js'

const io = vi.hoisted(() => ({ file: '', namesPublished: false, failDirectorySync: false, refuse: undefined as undefined | (() => void),
  publications: [] as string[], read: undefined as undefined | (() => Promise<void>),
  prepare: undefined as undefined | (() => Promise<void>) }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (String(args[1]) === io.file) io.refuse?.()
      actual.renameSync(...args)
      if (String(args[1]) === io.file) {
        io.publications.push(actual.readFileSync(io.file, 'utf8'))
        io.namesPublished = true
      }
    },
    fsyncSync: (fd: number) => {
      if (io.namesPublished && actual.fstatSync(fd).isDirectory()) {
        io.namesPublished = false
        if (io.failDirectorySync) throw new Error('fixture names directory durability unavailable')
      }
      actual.fsyncSync(fd)
    },
  }
})
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', async original => {
  const actual = await deadline.slowSyncFsPromises(original)
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args), close = handle.close.bind(handle), sync = handle.sync.bind(handle)
    handle.close = async () => {
      await close()
      if (String(args[0]) === io.file) await io.read?.()
    }
    handle.sync = async () => {
      await sync()
      if (String(args[0]).startsWith(io.file + '.') && String(args[0]).endsWith('.tmp')) await io.prepare?.()
    }
    return handle
  } }
})
vi.mock('./bootId.js', async original => ({ ...await original<object>(),
  currentBootId: () => 'fixture-boot', bootChanged: () => false,
}))
// Loads the module graph once, before any hook's time limit: cold, it takes seconds on a loaded machine. Each test
// still imports fresh modules (vi.resetModules), now from the warm transform cache.
await import('./registry.js')

const ID = 'names-cost-agent', CHOSEN = 'Chosen name'
let root = '', registry: typeof Registry | undefined, release: (() => void) | undefined
const accepted: Promise<unknown>[] = []
const names = (): Record<string, string> => JSON.parse(readFileSync(io.file, 'utf8'))
function within<T>(pending: Promise<T>, name: string, ms = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(name + ' deadline')), ms)
    pending.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}
function track<T>(pending: Promise<T>): Promise<T> {
  accepted.push(pending)
  void pending.catch(() => {})
  return pending
}
function hold(boundary: 'read' | 'prepare') {
  let enter!: () => void, resume!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const waiting = new Promise<void>(resolve => { resume = resolve })
  release = resume
  io[boundary] = async () => {
    io[boundary] = undefined
    enter()
    await within(waiting, 'names image release')
  }
  return { entered: () => within(entered, 'names image arrival'), release: resume }
}

beforeEach(async () => {
  // No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  vi.resetModules()
  registry = undefined; release = undefined; accepted.length = 0
  io.namesPublished = false; io.failDirectorySync = false; io.publications = []
  io.read = undefined; io.prepare = undefined
  root = mkdtempSync(join(tmpdir(), 'registry-names-cost-'))
  for (const folder of ['home', 'data', 'runtime']) mkdirSync(join(root, folder), { mode: 0o700 })
  for (const [key, value] of Object.entries({ HOME: join(root, 'home'), USERPROFILE: join(root, 'home'),
    ADAPTER_DATA_DIR: join(root, 'data'), ADAPTER_RUNTIME_DIR: join(root, 'runtime'),
    CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), CLAUDE_PROJECTS_DIR: join(root, 'home', '.claude', 'projects'),
    CODEX_HOME: join(root, 'home', '.codex'), CURSOR_HOME: join(root, 'home', '.cursor') })) vi.stubEnv(key, value)
  io.file = join(root, 'data', 'agent-names.json')
  writeFileSync(join(root, 'data', 'engine-homes.json'), '{}', { mode: 0o600 })
  registry = (await import('./registry.js')).registry
  registry.load()
  expect(await registry.openProcessAgent({ agentId: ID, engine: 'claude', tmuxPane: '%1',
    processIdentity: { pid: 1001, executable: '/fixture/claude', startMarker: 'fixture-owner' },
  })).not.toBeNull()
  expect(await registry.rename(ID, CHOSEN)).not.toBeNull()
  await registry.flush()
  io.publications = []
})

afterEach(async () => {
  io.read = undefined; io.prepare = undefined; release?.(); release = undefined
  io.failDirectorySync = false; io.namesPublished = false
  let settled = false
  try {
    await within(Promise.allSettled(accepted), 'accepted names caller cleanup', 10_000)
    if (registry) await within(registry.flush({ exiting: true }), 'registry cleanup', 10_000)
    settled = true
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs()
    if (settled && root) rmSync(root, { recursive: true, force: true })
  }
})

it.each([false, true])('keeps an unchanged names image without republishing it (empty=%s)', async empty => {
  if (empty) await registry!.deleteSavedNames([ID])
  io.publications = []
  const before = readFileSync(io.file, 'utf8'), owner = registry!.byAgent(ID)
  await registry!.flush()
  await registry!.flush()
  expect(readFileSync(io.file, 'utf8')).toBe(before)
  expect(registry!.byAgent(ID)).toBe(owner)
  expect(io.publications).toEqual([])
})

it('still publishes an explicit same-value rename before acknowledging it', async () => {
  const held = hold('prepare'), replied = vi.fn()
  const pending = track(registry!.rename(ID, CHOSEN).then(value => { replied(value); return value }))
  await held.entered()
  expect(replied).not.toHaveBeenCalled()
  expect(io.publications).toEqual([])
  held.release()
  expect(await pending).not.toBeNull()
  expect(io.publications).toEqual([JSON.stringify({ [ID]: CHOSEN }, null, 2)])
  expect(registry!.displayName(registry!.byAgent(ID)!)).toBe(CHOSEN)
})

it('refuses a same-value rename whose authority changed during preparation', async () => {
  const before = readFileSync(io.file, 'utf8'), held = hold('prepare')
  let current = true
  const pending = track(registry!.rename(ID, CHOSEN, { current: () => current }))
  await held.entered()
  current = false
  held.release()
  await expect(pending).rejects.toThrow('owner')
  expect(readFileSync(io.file, 'utf8')).toBe(before)
  expect(io.publications).toEqual([])
})

it.skipIf(process.platform === 'win32')('retries an uncertain same-value rename even when its bytes already match', async () => {
  const before = readFileSync(io.file, 'utf8')
  io.failDirectorySync = true
  await expect(registry!.rename(ID, CHOSEN)).rejects.toThrow('name storage write failed')
  expect(io.publications).toEqual([before])
  expect(readFileSync(io.file, 'utf8')).toBe(before)
  io.failDirectorySync = false; io.publications = []
  await registry!.flush()
  expect(io.publications).toEqual([before])
  expect(registry!.displayName(registry!.byAgent(ID)!)).toBe(CHOSEN)
})

it('preserves a name inherited while an earlier flush holds its read', async () => {
  const held = hold('read'), pending = track(registry!.flush())
  await held.entered()
  registry!.inheritName(ID, 'next-session')
  held.release()
  await pending
  await registry!.flush()
  expect(names()).toEqual({ [ID]: CHOSEN, 'next-session': CHOSEN })
})

it('keeps a peer-only name on the existing merge and publication path', async () => {
  writeFileSync(io.file, JSON.stringify({ peer: 'Peer name' }, null, 2))
  await registry!.flush()
  expect(names()).toEqual({ peer: 'Peer name', [ID]: CHOSEN })
  expect(io.publications).toHaveLength(1)
})

it('recreates a missing names image from the local names', async () => {
  rmSync(io.file)
  await registry!.flush()
  expect(names()).toEqual({ [ID]: CHOSEN })
  expect(io.publications).toHaveLength(1)
})

it('still refuses malformed names when no local rename is pending', async () => {
  const before = readFileSync(io.file, 'utf8'), invalid = 'private-invalid-names'
  writeFileSync(io.file, invalid)
  try {
    const failure = await registry!.flush().catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).toContain('name storage contains invalid JSON')
    expect(String(failure)).not.toContain(invalid)
    expect(io.publications).toEqual([])
  } finally { writeFileSync(io.file, before) }
})

/** [write], whose first rename over the names file Windows refuses, another program holding it: [during] runs in its wait. */
async function refusedOnce<T>(write: () => Promise<T>, during: () => void): Promise<T> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const timers = deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS, { hold: [RENAME_WAIT_MS] })
  const refused = new Promise<void>(resolve => {
    io.refuse = () => {
      io.refuse = undefined
      resolve()
      throw Object.assign(new Error('EBUSY: fixture, rename'), { code: 'EBUSY' })
    }
  })
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    const pending = track(write())
    // By the next turn of the event loop the write waits; one that failed instead throws here.
    await within(Promise.race([pending, refused.then(() => new Promise(resolve => setImmediate(resolve)))]), 'refused names rename')
    expect(io.publications).toEqual([])
    during()
    timers.fire(RENAME_WAIT_MS)
    // Only that wait was the test's: a refusal by this machine's own scanner waits on the host's clock.
    deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
    return await pending
  } finally { Object.defineProperty(process, 'platform', platform); io.refuse = undefined }
}

// Windows refuses a rename over a file another program holds, for a moment (#6500).
it('saves a name once the names file is let go', async () => {
  expect(await refusedOnce(() => registry!.rename(ID, 'Second name'), () => {})).not.toBeNull()
  expect(names()).toEqual({ [ID]: 'Second name' })
  expect(io.publications).toHaveLength(1)
})

it('saves once a name and another that came while the names file was held', async () => {
  await refusedOnce(() => registry!.rename(ID, 'Second name'), () => registry!.inheritName(ID, 'next-session'))
  await registry!.flush()
  expect(names()).toEqual({ [ID]: 'Second name', 'next-session': CHOSEN })
  expect(io.publications).toHaveLength(1)
})

it('refuses a name whose authority ended while the names file was held', async () => {
  let current = true
  await expect(refusedOnce(() => registry!.rename(ID, 'Second name', { current: () => current }), () => { current = false })).rejects.toThrow('owner')
  expect(names()).toEqual({ [ID]: CHOSEN })
  expect(io.publications).toEqual([])
})

it.each<[string, () => void, Record<string, string>]>([
  ['a name inherited', () => registry!.inheritName(ID, 'next-session'), { [ID]: 'Second name', peer: 'Peer name', 'next-session': CHOSEN }],
  ['another name deleted', () => { void track(registry!.deleteSavedNames(['peer'])) }, { [ID]: 'Second name' }],
  // The later word: the rename must not bring the name back.
  ['the same name deleted', () => { void track(registry!.deleteSavedNames([ID])) }, { peer: 'Peer name' }],
  // The names have no lock: another process writes its own over them at any time.
  ['a name another process saved', () => writeFileSync(io.file, JSON.stringify({ [ID]: CHOSEN, peer: 'Peer name', other: 'Other name' }, null, 2)),
    { [ID]: 'Second name', peer: 'Peer name', other: 'Other name' }],
])('%s while the names file was held is in the file renamed over it', async (_what, during, want) => {
  writeFileSync(io.file, JSON.stringify({ [ID]: CHOSEN, peer: 'Peer name' }, null, 2))
  await refusedOnce(() => registry!.rename(ID, 'Second name'), during)
  expect(JSON.parse(io.publications[0]!)).toEqual(want)
  await registry!.flush()
  expect(names()).toEqual(want)
})
