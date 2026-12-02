/** A hook's bind decides at once from what the folder check knows, and never waits on it (lib/folderCheck.ts). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FolderAnswer } from './folderCheck.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

/** A share on a computer that does not answer: on Windows a realpathSync of it holds the core's loop for about 43 s. */
const DEAD = '//192.0.2.1/x/p'
/** realpathSync's calls, and the real paths of folders on the share (each a link to a folder here). */
const fs = vi.hoisted(() => ({ resolved: [] as string[], shares: new Map<string, string>() }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const realpathSync = Object.assign((path: Parameters<typeof actual.realpathSync>[0], options?: Parameters<typeof actual.realpathSync>[1]) => {
    fs.resolved.push(String(path))
    return fs.shares.get(String(path)) ?? actual.realpathSync(path, options)
  }, { native: actual.realpathSync.native })
  return { ...actual, realpathSync }
})
/** The check: a folder on the dead share is answered only when a test settles its check, every other folder `folder`
 *  once the bind that asked has gone on. On Windows a folder may be resolved once its last answer is `folder`; off
 *  Windows always. */
const check = vi.hoisted(() => ({
  windows: true,
  asked: [] as string[],
  answers: new Map<string, FolderAnswer>(),
  open: [] as Array<{ path: string; settle(answer: FolderAnswer): void }>,
}))
vi.mock('./folderCheck.js', async (original) => {
  const actual = await original<typeof import('./folderCheck.js')>()
  const checkFolder = (path: string): Promise<FolderAnswer> => {
    check.asked.push(path)
    if (!path.startsWith(DEAD)) return Promise.resolve().then(() => { check.answers.set(path, 'folder'); return 'folder' })
    return new Promise((resolve) => {
      check.open.push({ path, settle: (answer) => { check.answers.set(path, answer); resolve(answer) } })
    })
  }
  const answered = (path: string): boolean => !check.windows || check.answers.get(path) === 'folder'
  return { ...actual, checkFolder, folders: { ...actual.folders, check: checkFolder, answered } }
})
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))

let dataDir = ''
beforeEach(() => {
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  // Its real path (macOS's temp folder is a link): a link must resolve to the folder its transcript names.
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'adapter-registry-')))
  fs.resolved.length = 0
  fs.shares.clear()
  check.windows = true
  check.asked.length = 0
  check.answers.clear()
  check.open.length = 0
})
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
  delete process.env.ADAPTER_DATA_DIR
  delete process.env.CLAUDE_PROJECTS_DIR
})

/** A registry on [dataDir] with one Claude agent opened in [cwd]; `bind` binds its session [sessionId] from [at], whose
 *  transcript names [project] as its folder. */
async function opened(cwd: string, project: string) {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  process.env.CLAUDE_PROJECTS_DIR = dataDir
  const { registry } = await import('./registry.js')
  registry.load()
  const projectDir = join(dataDir, project.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  const processIdentity = { pid: 101, executable: 'claude', startMarker: 'Mon Aug 10 10:00:41 2026' }
  await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd, processIdentity })
  const bind = (sessionId: string, at: string) => {
    const transcriptPath = join(projectDir, `${sessionId}.jsonl`)
    writeFileSync(transcriptPath, JSON.stringify({ type: 'user', cwd: project }) + '\n')
    return registry.register({ sessionId, transcriptPath, tmuxPane: '%1', cwd: at, processIdentity })
  }
  return { registry, bind }
}

/** How long a bind may take, with its check still pending: the check's own bound is 2 s, and a hook has 5 s on Windows.
 *  A bind took 20 ms alone and 95 ms beside 29 other spec files (a Mac, 2026-12-02): 100 ms would be flaky. */
const BIND_MS = 1_000

/** The host's own: from 250 ms the registry deadline's stand-in for a loaded disk fires a wait at each registry sync. */
const realTimeout = globalThis.setTimeout
/** [bound]'s value, or 'waited' when it has not settled within [ms] of real time. */
const within = <T>(bound: Promise<T>, ms: number): Promise<T | 'waited'> =>
  Promise.race([bound, new Promise<'waited'>((resolve) => { realTimeout(resolve, ms, 'waited') })])

it('Windows: a bind on a share the check has not heard from waits on nothing and resolves no folder; once it answers, the next bind takes its real path', async () => {
  const project = join(dataDir, 'repo')
  mkdirSync(project)
  const folder = `${DEAD}/cli`
  fs.shares.set(folder, project)
  const { registry, bind } = await opened(DEAD, project)
  const onShare = () => fs.resolved.filter((path) => path.startsWith(DEAD))

  const began = performance.now()
  const first = await within(bind('s1', folder), BIND_MS)
  expect(performance.now() - began).toBeLessThan(BIND_MS)
  expect(first !== 'waited' && first?.isNew).toBe(true)
  expect(onShare()).toEqual([])
  // As for a folder whose real path cannot be read: neither is the transcript's folder, which it names itself.
  expect(registry.byAgent('agent-1')?.cwd).toBe(project)
  // Checked for the next bind, which does not wait on it either.
  expect(check.asked).toContain(folder)

  for (const call of check.open.splice(0)) call.settle('not-answering')
  expect(await within(bind('s2', folder), BIND_MS)).not.toBe('waited')
  expect(onShare()).toEqual([])
  expect(registry.byAgent('agent-1')?.cwd).toBe(project)

  for (const call of check.open.splice(0)) call.settle('folder')
  expect(await within(bind('s3', folder), BIND_MS)).not.toBe('waited')
  expect(onShare()).toEqual([folder])
  // Its real path is the transcript's folder: kept as the person's own.
  expect(registry.byAgent('agent-1')?.cwd).toBe(folder)
  await registry.flush({ exiting: true })
})

it("Windows: a folder that answers takes its real path from the bind after the check answered it: a link to the transcript's folder is kept", async () => {
  const project = join(dataDir, 'repo')
  mkdirSync(project)
  const link = join(dataDir, 'link')
  symlinkSync(project, link)
  const { registry, bind } = await opened(link, project)
  await bind('s1', link)
  expect(fs.resolved).not.toContain(link)
  expect(registry.byAgent('agent-1')?.cwd).toBe(project)
  await bind('s2', link)
  expect(fs.resolved).toContain(link)
  expect(registry.byAgent('agent-1')?.cwd).toBe(link)
  await registry.flush({ exiting: true })
})

it("macOS and Linux: a first bind on a folder that answers takes its real path as before, with no check: a link to the transcript's folder is kept", async () => {
  check.windows = false
  const project = join(dataDir, 'repo')
  mkdirSync(project)
  const link = join(dataDir, 'link')
  symlinkSync(project, link)
  const { registry, bind } = await opened(link, project)
  await bind('s1', link)
  expect(fs.resolved).toContain(link)
  expect(check.asked).toEqual([])
  expect(registry.byAgent('agent-1')?.cwd).toBe(link)
  await registry.flush({ exiting: true })
})
