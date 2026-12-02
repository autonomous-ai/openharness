/** A hook's bind asks the folder check before it takes a drifted folder's real path (lib/folderCheck.ts). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

/** A share on a computer that does not answer: on Windows a realpathSync of it holds the core's loop for about 43 s. */
const DEAD = '//192.0.2.1/x/p'
const resolved = vi.hoisted(() => [] as string[])
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const realpathSync = Object.assign((path: Parameters<typeof actual.realpathSync>[0], options?: Parameters<typeof actual.realpathSync>[1]) => {
    resolved.push(String(path))
    return actual.realpathSync(path, options)
  }, { native: actual.realpathSync.native })
  return { ...actual, realpathSync }
})
// The check as Windows answers it: a folder on the dead share does not answer, every other folder does.
vi.mock('./folderCheck.js', async (original) => ({
  ...await original<typeof import('./folderCheck.js')>(),
  checkFolder: async (path: string) => path.startsWith(DEAD) ? 'not-answering' : 'folder',
}))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))

let dataDir = ''
beforeEach(() => {
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  // Its real path (macOS's temp folder is a link): the second test's link must resolve to the folder its transcript names.
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'adapter-registry-')))
  resolved.length = 0
})
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
  delete process.env.ADAPTER_DATA_DIR
  delete process.env.CLAUDE_PROJECTS_DIR
})

/** A registry on [dataDir] with one Claude agent opened in [cwd], and the transcript of its session s1, which names
 *  [project] as its folder. */
async function opened(cwd: string, project: string) {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  process.env.CLAUDE_PROJECTS_DIR = dataDir
  const { registry } = await import('./registry.js')
  registry.load()
  const projectDir = join(dataDir, project.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  const transcriptPath = join(projectDir, 's1.jsonl')
  writeFileSync(transcriptPath, JSON.stringify({ type: 'user', cwd: project }) + '\n')
  const processIdentity = { pid: 101, executable: 'claude', startMarker: 'Mon Aug 10 10:00:41 2026' }
  await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd, processIdentity })
  return { registry, transcriptPath, processIdentity }
}

it("a first bind on a share that does not answer resolves neither folder, and takes the transcript's", async () => {
  const project = join(dataDir, 'repo')
  const { registry, transcriptPath, processIdentity } = await opened(DEAD, project)
  const bound = await registry.register({ sessionId: 's1', transcriptPath, tmuxPane: '%1', cwd: `${DEAD}/cli`, processIdentity })
  expect(bound?.isNew).toBe(true)
  expect(resolved.filter((path) => path.startsWith(DEAD))).toEqual([])
  // As for a folder whose real path cannot be read: neither is the transcript's folder, which it names itself.
  expect(registry.byAgent('agent-1')?.cwd).toBe(project)
  await registry.flush({ exiting: true })
})

it("a first bind on a folder that answers takes its real path as before: a link to the transcript's folder is kept", async () => {
  const project = join(dataDir, 'repo')
  mkdirSync(project)
  const link = join(dataDir, 'link')
  symlinkSync(project, link)
  const { registry, transcriptPath, processIdentity } = await opened(link, project)
  await registry.register({ sessionId: 's1', transcriptPath, tmuxPane: '%1', cwd: link, processIdentity })
  expect(resolved).toContain(link)
  expect(registry.byAgent('agent-1')?.cwd).toBe(link)
  await registry.flush({ exiting: true })
})
