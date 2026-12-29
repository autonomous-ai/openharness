import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Asker } from '../core/api.js'
import { cleanCloneStagings } from '../lib/cloneStaging.js'
import { emptyPorts, type WorkspacesPort } from '../core/api.js'
import { forgetAgentProject } from '../lib/agentProject.js'
import { nameBranchAfterSession } from '../lib/branchNaming.js'
import { gitFolderAnswer } from '../lib/gitProjectFolder.js'
import type { RegisteredSession } from '../lib/registry.js'
import { fakeCore } from '../testing/fakeCore.js'
import { startWorkspaces } from './workspaces.js'

// Nothing here may touch a real folder or a real repository: the rename is a fake.
vi.mock('../lib/branchNaming.js', () => ({ nameBranchAfterSession: vi.fn(async () => null) }))
vi.mock('../lib/agentProject.js', () => ({ forgetAgentProject: vi.fn() }))
vi.mock('../lib/gitProjectFolder.js', async (real) => ({ ...await real<object>(), gitFolderAnswer: vi.fn(async () => ({ ok: true, cwd: '/h/harnesses/app' })) }))
const worktrees = vi.hoisted(() => ({
  describeWorkspace: vi.fn(async () => ({ kind: 'folder' as const, path: '/work/tree', canDelete: false, reason: 'Not a worktree.' })),
  reviewWorktree: vi.fn(async () => ({ ok: false as const, reason: 'No separate worktree.' })),
  removeWorktree: vi.fn(async () => ({ ok: true as const })),
}))
vi.mock('../lib/worktreeDeletion.js', () => ({ worktreeAnswers: () => worktrees }))
vi.mock('../lib/registry.js', async (real) => ({
  ...await real<object>(),
  sessionDisplayTitle: vi.fn((s: { title?: string }) => s.title ?? null),
}))

const agent = (over: Partial<RegisteredSession>) => ({ agentId: 'a1', sessionId: 's1', cwd: '/work/tree', title: 'Fix login', ...over }) as RegisteredSession
const settle = () => new Promise((resolve) => setImmediate(resolve))

function setup(live: RegisteredSession[] = [], all: RegisteredSession[] = live, current: RegisteredSession | null = live[0] ?? null) {
  const core = fakeCore({
    agents: { live: vi.fn(() => live), all: vi.fn(() => all), byAgent: vi.fn(() => current ?? undefined), sync: vi.fn() },
  })
  const ports = emptyPorts()
  startWorkspaces(core, ports)
  return { core, port: ports.workspaces as WorkspacesPort }
}

describe('the workspaces service', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  describe('naming made-up branches after their sessions', () => {
    it('a completed rename cannot act after stop or after its session moves', async () => {
      let renamed!: (branch: string) => void
      vi.mocked(nameBranchAfterSession).mockReturnValueOnce(new Promise(resolve => { renamed = resolve }))
      const stopped = setup([agent({})])
      stopped.port.nameBranches()
      stopped.port.stop()
      stopped.port.nameBranches()
      renamed('renamed')
      await settle()
      expect(stopped.core.agents.sync).not.toHaveBeenCalled()
      for (const change of [{ cwd: '/work/other' }, { sessionId: 'other' }]) {
        vi.mocked(nameBranchAfterSession).mockResolvedValueOnce('renamed')
        const moved = setup([agent({})], [], agent(change))
        moved.port.nameBranches()
        await settle()
        expect(moved.core.agents.sync).not.toHaveBeenCalled()
        moved.port.stop()
      }
    })
    it('renames once per agent, then forgets the cached project and re-sends the agent\'s frame', async () => {
      vi.mocked(nameBranchAfterSession).mockResolvedValueOnce('secret-branch-marker')
      const { core, port } = setup([agent({})])
      port.nameBranches()
      await settle()
      expect(nameBranchAfterSession).toHaveBeenCalledWith('/work/tree', 'Fix login')
      // The branch's name is made of the session's title, the person's words: the log says only that it was named.
      expect(console.log).toHaveBeenCalledWith('[worktrees] agent a1 branch named after its title')
      expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toContain('secret')
      expect(forgetAgentProject).toHaveBeenCalledWith('/work/tree')
      expect(core.agents.sync).toHaveBeenCalledWith(agent({}))
      port.nameBranches()
      expect(nameBranchAfterSession).toHaveBeenCalledTimes(1)
    })

    it('leaves alone a branch that keeps its name, and an agent that left meanwhile', async () => {
      const kept = setup([agent({})])
      kept.port.nameBranches()
      await settle()
      expect(forgetAgentProject).not.toHaveBeenCalled()
      vi.mocked(nameBranchAfterSession).mockResolvedValueOnce('fix-login')
      const gone = setup([agent({})], [], null)
      gone.port.nameBranches()
      await settle()
      expect(forgetAgentProject).toHaveBeenCalled()
      expect(gone.core.agents.sync).not.toHaveBeenCalled()
    })

    it('asks again at a later pass an agent whose folder did not answer, as nothing was asked there', async () => {
      vi.mocked(nameBranchAfterSession).mockResolvedValueOnce(undefined)
      const { port } = setup([agent({})])
      port.nameBranches()
      await settle()
      port.nameBranches()
      expect(nameBranchAfterSession).toHaveBeenCalledTimes(2)
    })

    it('waits for a title and a folder, and survives a rename that fails', async () => {
      vi.mocked(nameBranchAfterSession).mockRejectedValueOnce(new Error('not a git repo'))
      const { port } = setup([agent({ agentId: 'untitled', title: undefined }), agent({ agentId: 'nowhere', cwd: undefined }), agent({})])
      port.nameBranches()
      await settle()
      expect(nameBranchAfterSession).toHaveBeenCalledTimes(1)
      expect(nameBranchAfterSession).toHaveBeenCalledWith('/work/tree', 'Fix login')
    })
  })

  // #4166: it swept clean, week-idle worktrees twice a day when the core said, the ones their person chose to keep too.
  it('removes no worktree on its own: only a purge the core asks for removes one', () => {
    const { core, port } = setup([agent({ cwd: '/h/live' })])
    expect(Object.keys(port)).toEqual(['stop', 'nameBranches', 'ready', 'prepareFolder', 'describeWorkspace', 'reviewWorktree', 'removeWorktree'])
    expect(core.agents.all).not.toHaveBeenCalled()
    expect(worktrees.removeWorktree).not.toHaveBeenCalled()
  })

  // The audit of 2026-11-12: a clone ran git, ssh and their helpers as children of the core.
  it('does the git of a create and a purge for the core, at once and always', async () => {
    const { port } = setup()
    expect(port.ready()).toBe(true)
    const project = { source: 'worktree' as const, gitSource: '/work/repo' }
    expect(await port.prepareFolder(project, { cloneFallback: true })).toEqual({ ok: true, cwd: '/h/harnesses/app' })
    expect(gitFolderAnswer).toHaveBeenCalledWith(project, expect.objectContaining({ cloneFallback: true }))
    const target = { cwd: '/work/tree' }
    expect(await port.describeWorkspace(target, ['/work/other'])).toEqual({ kind: 'folder', path: '/work/tree', canDelete: false, reason: 'Not a worktree.' })
    expect(worktrees.describeWorkspace).toHaveBeenCalledWith(target, ['/work/other'])
    expect(await port.reviewWorktree(target, [])).toEqual({ ok: false, reason: 'No separate worktree.' })
    expect(worktrees.reviewWorktree).toHaveBeenCalledWith(target, [])
    const review = { path: '/work/tree' } as never
    expect(await port.removeWorktree(review, target, [], true)).toEqual({ ok: true })
    expect(worktrees.removeWorktree).toHaveBeenCalledWith(review, target, [], true)
  })

  describe('a clone followed from its pane (#5664)', () => {
    const OWNER: Asker = { local: true, owner: true, connection: 'w1' }
    const GUEST: Asker = { local: false, owner: false, guest: 'guest@example.com', connection: 'g1' }
    let root: string
    beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-workspaces-clones-')) })
    afterEach(async () => { await rm(root, { recursive: true, force: true }) })

    /** Workspaces over [root], their clones run by [run] and their startup cleanup by [clean]. */
    function serving(over: { run?: never; clean?: (root: string) => Promise<unknown> } & Record<string, unknown> = {}) {
      const count = vi.fn()
      const core = fakeCore({ agents: { live: vi.fn(() => []), all: vi.fn(() => []) }, count })
      const ports = emptyPorts()
      const requests = startWorkspaces(core, ports, { root, clean: async () => {}, ...over })
      return { requests, port: ports.workspaces as WorkspacesPort, count }
    }

    it('a guest is refused the watch and the cancel', async () => {
      const { requests, port } = serving()
      expect(Object.keys(requests)).toEqual(['project_clone_watch', 'project_clone_cancel'])
      expect(await requests.project_clone_watch!({ repositoryUrl: 'o/repo' }, GUEST)).toEqual({ error: 'OWNER_REQUIRED' })
      expect(await requests.project_clone_cancel!({ repositoryUrl: 'o/repo' }, GUEST)).toEqual({ error: 'OWNER_REQUIRED' })
      expect(await requests.project_clone_watch!({ repositoryUrl: 'o/repo' }, OWNER)).toEqual({ revision: 0, clone: null })
      expect(await requests.project_clone_cancel!({ repositoryUrl: 'https://github.com/o/repo' }, OWNER)).toEqual({ cancelled: false })
      port.stop()
    })

    it('a malformed address or revision is refused', async () => {
      const { requests, port } = serving()
      for (const payload of [{ repositoryUrl: 42 }, { repositoryUrl: '' }, {}, { repositoryUrl: `o/${'a'.repeat(3000)}` },
        { repositoryUrl: 'https://gitlab.com/o/repo' }, { repositoryUrl: 'o/repo', after: -1 }, { repositoryUrl: 'o/repo', after: 1.5 },
        { repositoryUrl: 'o/repo', after: '3' }]) {
        expect(await requests.project_clone_watch!(payload, OWNER), JSON.stringify(payload).slice(0, 80)).toEqual({ error: 'INVALID_REPOSITORY' })
      }
      for (const payload of [{ repositoryUrl: 42 }, { repositoryUrl: '' }, { repositoryUrl: `o/${'a'.repeat(3000)}` }]) {
        expect(await requests.project_clone_cancel!(payload, OWNER)).toEqual({ error: 'INVALID_REPOSITORY' })
      }
      port.stop()
    })

    // Review focus 1: cleanup removes every staging; one made while it ran would be deleted under git.
    it('a clone asked for during startup cleanup waits for it', async () => {
      vi.mocked(gitFolderAnswer).mockImplementationOnce((await vi.importActual<typeof import('../lib/gitProjectFolder.js')>('../lib/gitProjectFolder.js')).gitFolderAnswer)
      let cleaned!: () => void
      const gate = new Promise<void>(resolve => { cleaned = resolve })
      // #5858: the clone's end is made before the clone starts. Made after its writes, it was not there yet on a busy
      // computer when the test, seeing only the folder, called it.
      let finish!: () => void
      const finished = new Promise<void>(resolve => { finish = resolve })
      const staging = join(root, '.harness-clone-new')
      const run = vi.fn(() => ({
        done: (async () => {
          await mkdir(staging)
          await writeFile(join(staging, 'owner.json'), JSON.stringify({ pid: 1 }))
          await finished
          await mkdir(join(root, 'repo'))
          return { cwd: join(root, 'repo'), via: 'https' as const }
        })(),
        stop: async () => {},
      }))
      const { port, requests } = serving({ run: run as never, clean: folder => gate.then(() => cleanCloneStagings(folder)) })
      const created = port.prepareFolder({ source: 'remote', repositoryUrl: 'https://github.com/o/repo', name: 'repo' }, { cloneFallback: false })
      await vi.waitFor(async () => expect(await requests.project_clone_watch!({ repositoryUrl: 'o/repo' }, OWNER)).toEqual({ revision: 0, clone: null }))
      await settle()
      expect(run).not.toHaveBeenCalled()
      cleaned()
      await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
      await vi.waitFor(async () => expect(await readdir(root)).toContain('.harness-clone-new'))
      expect(await requests.project_clone_watch!({ repositoryUrl: 'o/repo' }, OWNER)).toMatchObject({ clone: { repository: 'o/repo', phase: 'connecting' } })
      finish()
      expect(await created).toEqual({ ok: true, cwd: join(root, 'repo') })
      port.stop()
    })

    // Review focus 5.
    it('an address with a credential reaches no log, count or answer', async () => {
      vi.mocked(gitFolderAnswer).mockImplementationOnce((await vi.importActual<typeof import('../lib/gitProjectFolder.js')>('../lib/gitProjectFolder.js')).gitFolderAnswer)
      const said: unknown[] = []
      for (const method of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => { said.push(args) })
      const run = vi.fn()
      const { requests, port, count } = serving({ run: run as never })
      const url = 'https://x-access-token:ghp_abc@github.com/o/n'
      const answers = [
        await requests.project_clone_watch!({ repositoryUrl: url }, OWNER),
        await requests.project_clone_cancel!({ repositoryUrl: url }, OWNER),
        await port.prepareFolder({ source: 'remote', repositoryUrl: url, name: 'n' }, { cloneFallback: true }),
      ]
      expect(answers[0]).toEqual({ error: 'INVALID_REPOSITORY' })
      expect(run).not.toHaveBeenCalled()
      const everything = JSON.stringify([answers, said, count.mock.calls])
      for (const secret of ['ghp_abc', 'x-access-token']) expect(everything).not.toContain(secret)
      port.stop()
    })

    it('counts a clone through the core, and stops its clones as it stops', async () => {
      let stopped = false
      const run = vi.fn(() => {
        let fail!: (error: Error) => void
        return { done: new Promise<never>((_, no) => { fail = no }), stop: async () => { stopped = true; fail(new Error('killed')) } }
      })
      const { port, requests, count } = serving({ run: run as never })
      vi.mocked(gitFolderAnswer).mockImplementationOnce((await vi.importActual<typeof import('../lib/gitProjectFolder.js')>('../lib/gitProjectFolder.js')).gitFolderAnswer)
      const created = port.prepareFolder({ source: 'remote', repositoryUrl: 'o/repo', name: 'repo' }, { cloneFallback: false })
      await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
      expect(count).toHaveBeenCalledWith('clone_started')
      port.stop()
      expect(await created).toMatchObject({ ok: false, error: 'SERVICE_UNAVAILABLE' })
      expect(stopped).toBe(true)
      // Stopped, it holds nothing: a watch is answered at once, with nothing there.
      await vi.waitFor(async () => expect(await requests.project_clone_watch!({ repositoryUrl: 'o/repo', after: 0 }, OWNER)).toEqual({ revision: 0, clone: null }))
    })
  })
})
