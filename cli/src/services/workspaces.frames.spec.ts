import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPorts, type AgentLife, type AgentView } from '../core/api.js'
import { fakeCore } from '../testing/fakeCore.js'
import { LOOK_MS, REFRESH_MS } from './workspaceFrames.js'
import { startWorkspaces } from './workspaces.js'

const reads = vi.hoisted(() => ({ project: vi.fn(), describe: vi.fn(), context: vi.fn(), get: vi.fn(), observe: vi.fn(), rename: vi.fn(async (): Promise<string | null> => null) }))
vi.mock('../lib/agentProject.js', () => ({ agentProject: reads.project }))
vi.mock('../scm/scmProjects.js', () => ({ describeScmProject: reads.describe, renameScmProject: reads.rename, forgetScmProject: vi.fn() }))
vi.mock('../lib/sessionGitContext.js', async original => ({ ...await original<object>(), sessionGitContext: reads.context }))
vi.mock('../lib/sessionGitHistory.js', () => ({ sessionGitHistory: { get: reads.get, observe: reads.observe } }))
vi.mock('../lib/gitProjectFolder.js', async original => ({ ...await original<object>(), gitFolderAnswer: vi.fn() }))
vi.mock('../lib/worktreeDeletion.js', () => ({ worktreeAnswers: () => ({}) }))

const row = (over: Partial<AgentView> = {}): AgentView => ({ agentId: 'a', sessionId: 's', engine: 'claude', cwd: '/fixture/repo', active: true, registeredAt: 1, frameEpoch: 'core:1', ...over }) as AgentView
const project = { name: 'repo', cwd: '/fixture/repo', root: '/fixture/repo', remote: 'github.com/example/repo', branch: 'main' }
const history = { branches: [], pullRequests: [] }
const context = { state: 'workspace', current: project, observedAt: null, locations: [], pullRequests: [], truncated: false }
const stops: Array<() => void> = []
function setup() {
  let hear!: (event: AgentLife) => void
  const live = new Map<string, AgentView>()
  const publish = vi.fn(), usage = vi.fn(async () => ({ totalTokens: 3, updatedAt: '2026-11-16', work: { current: [], uncertain: false, locations: [], pullRequests: [], truncated: false } }))
  const follow = vi.fn((listener: (event: AgentLife) => void) => { hear = listener; return vi.fn() })
  const core = fakeCore({ agents: { follow, publishFrame: publish, live: () => [...live.values()], byAgent: id => live.get(id) } })
  core.usage = usage
  const ports = emptyPorts()
  startWorkspaces(core, ports)
  stops.push(() => ports.workspaces?.stop())
  return { core, ports, publish, usage, follow, live, hear: (event: AgentLife) => {
    if (event.kind === 'running') live.set(event.session.agentId, event.session)
    else if (event.kind === 'ended' || event.kind === 'purged') live.delete(event.agentId)
    hear(event)
  } }
}

beforeEach(() => {
  reads.rename.mockResolvedValue(null)
  reads.project.mockResolvedValue(project); reads.describe.mockResolvedValue({ kind: 'git', ...project })
  reads.get.mockResolvedValue(history); reads.observe.mockResolvedValue(history); reads.context.mockImplementation(async () => ({ ...context }))
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.useRealTimers() })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('workspaces frame facts', () => {
  it('follows captured leases and publishes the existing project, observed work and full history shapes', async () => {
    const service = setup()
    expect(service.follow).toHaveBeenCalledWith(expect.any(Function), { each: true, frames: true })
    const source = row()
    service.hear({ kind: 'running', session: source })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    expect(service.usage).toHaveBeenCalledWith(source)
    expect(reads.context).toHaveBeenCalledWith(project, (await service.usage.mock.results[0]!.value).work, undefined, history)
    expect(service.publish.mock.calls[0]![0]).toEqual(source)
    expect(service.publish.mock.calls[0]![1]).toMatchObject({ project: { kind: 'git', ...project }, gitContext: { ...context, history, version: { epoch: expect.any(String), revision: 1 } } })
  })

  it('coalesces repeated observations, and leaves reading again to its own clock, however often a view changes', async () => {
    vi.useFakeTimers()
    const service = setup(), source = row()
    service.hear({ kind: 'running', session: source })
    service.hear({ kind: 'running', session: source })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    service.hear({ kind: 'running', session: source })
    vi.advanceTimersByTime(REFRESH_MS)
    service.hear({ kind: 'running', session: row({ title: 'Another title' }) })
    expect(reads.project).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(LOOK_MS)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(2))
    expect(service.publish.mock.calls[1]![1]).toEqual(service.publish.mock.calls[0]![1])
  })

  // The core tells this follower an agent only when its view changed (core/agentLife.ts), so its own clock reads a
  // repository's commits, branches and pull requests again, as each look of the core's 5 s scan once did (#5674).
  it('refreshes an agent\'s git facts REFRESH_MS after its last read, with no new look from the core', async () => {
    vi.useFakeTimers()
    const service = setup()
    service.hear({ kind: 'running', session: row() })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    // One still being read as the clock ticks is not read again behind itself.
    const held = deferred<typeof project>()
    reads.project.mockReturnValueOnce(held.promise)
    service.hear({ kind: 'running', session: row({ agentId: 'b' }) })
    await vi.advanceTimersByTimeAsync(REFRESH_MS + LOOK_MS)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(2))
    expect(reads.project).toHaveBeenCalledTimes(3)
    held.resolve(project)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(3))
    expect(reads.project).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(REFRESH_MS + LOOK_MS)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(5))
    expect(reads.project).toHaveBeenCalledTimes(5)
  })

  it('runs no timer with no entry, and none after stop()', () => {
    vi.useFakeTimers()
    const service = setup()
    const base = vi.getTimerCount()
    service.hear({ kind: 'running', session: row({ agentId: 'a' }) })
    service.hear({ kind: 'running', session: row({ agentId: 'b' }) })
    expect(vi.getTimerCount()).toBe(base + 1)
    service.hear({ kind: 'ended', agentId: 'a' })
    expect(vi.getTimerCount()).toBe(base + 1)
    service.hear({ kind: 'purged', agentId: 'b', sessionIds: ['s'] })
    expect(vi.getTimerCount()).toBe(base)
    service.hear({ kind: 'running', session: row({ agentId: 'a' }) })
    expect(vi.getTimerCount()).toBe(base + 1)
    service.ports.workspaces!.stop()
    expect(vi.getTimerCount()).toBe(base)
  })

  it.each([{ cwd: '/fixture/other' }, { sessionId: 'next' }, { frameEpoch: 'core:2' }])('revokes older async work after %j changes', async change => {
    const held = deferred<typeof project>()
    reads.project.mockReturnValueOnce(held.promise)
    const service = setup(), source = row()
    service.hear({ kind: 'running', session: source })
    service.hear({ kind: 'running', session: row(change) })
    expect(service.publish).toHaveBeenCalledWith(expect.objectContaining(change), {})
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(2))
    held.resolve(project)
    await vi.waitFor(() => expect(reads.project).toHaveBeenCalledTimes(2))
    expect(reads.observe).toHaveBeenCalledOnce()
    expect(service.publish.mock.calls[1]![0]).toMatchObject(change)
  })

  it.each(['ended', 'purged', 'stop', 'changed-row'] as const)('revokes pending observations on %s before history writes', async kind => {
    const held = deferred<typeof context>()
    reads.context.mockReturnValueOnce(held.promise)
    const service = setup(), source = row()
    service.hear({ kind: 'running', session: source })
    await vi.waitFor(() => expect(reads.context).toHaveBeenCalledOnce())
    if (kind === 'stop') service.ports.workspaces!.stop()
    else if (kind === 'changed-row') source.cwd = '/fixture/rebound'
    else service.hear(kind === 'purged' ? { kind, agentId: 'a', sessionIds: ['s'] } : { kind, agentId: 'a' })
    held.resolve({ ...context })
    await held.promise
    await Promise.resolve(); await Promise.resolve()
    expect(reads.observe).not.toHaveBeenCalled()
    expect(service.publish).not.toHaveBeenCalled()
  })

  it('does no Git work for older cores, stopped services or unrelated lifecycle events', () => {
    const service = setup()
    service.hear({ kind: 'running', session: row({ frameEpoch: undefined }) })
    service.hear({ kind: 'stopped', agentId: 'a' })
    service.hear({ kind: 'taken', from: 'a', to: 'b' })
    service.ports.workspaces!.stop()
    service.hear({ kind: 'running', session: row() })
    expect(reads.project).not.toHaveBeenCalled()
  })

  it('reports failures without paths or content and retries on the next freshness interval', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    reads.project.mockRejectedValueOnce(new Error('/private/customer/secret'))
    const service = setup()
    service.hear({ kind: 'running', session: row() })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[workspaces] WORKSPACE_FACTS_UNAVAILABLE · Error'))
    await vi.advanceTimersByTimeAsync(REFRESH_MS + LOOK_MS)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
  })

  it('keeps at most four inspections running and 512 pending or cached observations', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const held = deferred<typeof project>()
    reads.project.mockReturnValue(held.promise)
    const service = setup()
    for (let i = 0; i < 514; i++) service.hear({ kind: 'running', session: row({ agentId: `agent-${i}` }) })
    expect(reads.project).toHaveBeenCalledTimes(4)
    expect(warn).toHaveBeenCalledExactlyOnceWith('[workspaces] WORKSPACE_FACTS_LIMIT')
    held.resolve(project)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(512))
    service.hear({ kind: 'running', session: row({ agentId: 'new' }) })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(513))
  })

  it('works without a usage provider and safely retires a service with no publication door', async () => {
    const service = setup()
    service.core.usage = undefined
    service.core.agents.publishFrame = undefined
    service.hear({ kind: 'running', session: row() })
    await vi.waitFor(() => expect(reads.observe).toHaveBeenCalledOnce())
    expect(reads.context).toHaveBeenCalledWith(project, undefined, undefined, history)
    service.hear({ kind: 'running', session: row({ cwd: '/fixture/changed' }) })
    await vi.waitFor(() => expect(reads.observe).toHaveBeenCalledTimes(2))
    expect(service.publish).not.toHaveBeenCalled()
  })

  it('clears retained facts immediately when the followed directory changes, before inspection completes', async () => {
    const service = setup()
    service.hear({ kind: 'running', session: row() })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    const held = deferred<typeof project>()
    reads.project.mockReturnValueOnce(held.promise)
    const next = row({ cwd: '/fixture/changed' })
    service.hear({ kind: 'running', session: next })
    expect(service.publish).toHaveBeenLastCalledWith(next, {})
    expect(service.publish).toHaveBeenCalledTimes(2)
    held.resolve(project)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(3))
  })

  it('refreshes immediately after a branch rename, including a rename during an inspection', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    reads.rename.mockResolvedValue('renamed')
    const service = setup(), source = row({ title: 'Repair the project', forkedFrom: { agentId: 'parent', name: 'Parent' } })
    // Inline byAgent returns the registry row without the publication lease.
    service.core.agents.byAgent = () => ({ ...source, frameEpoch: undefined })
    service.hear({ kind: 'running', session: source })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    service.ports.workspaces!.nameBranches()
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(2))

    const held = deferred<typeof project>()
    reads.project.mockReturnValueOnce(held.promise)
    const other = setup(), pending = row({ title: 'Repair the next project' })
    other.hear({ kind: 'running', session: pending })
    other.ports.workspaces!.nameBranches()
    await vi.waitFor(() => expect(reads.rename).toHaveBeenCalledTimes(2))
    held.resolve(project)
    await vi.waitFor(() => expect(other.publish).toHaveBeenCalledTimes(2))
  })

  it('revokes a vanished row even before its lifecycle notification arrives', async () => {
    const held = deferred<typeof project>()
    reads.project.mockReturnValueOnce(held.promise)
    const service = setup()
    service.hear({ kind: 'running', session: row() })
    service.live.clear()
    held.resolve(project)
    await held.promise
    await Promise.resolve(); await Promise.resolve()
    expect(service.publish).not.toHaveBeenCalled()
    expect(reads.observe).not.toHaveBeenCalled()
  })

  it('keeps one queued refresh and ignores a rename for a changed conversation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    reads.rename.mockResolvedValue('renamed')
    const held = deferred<typeof project>()
    reads.project.mockReturnValue(held.promise)
    const service = setup()
    for (let i = 0; i < 5; i++) service.hear({ kind: 'running', session: row({ agentId: String(i), title: i === 4 ? 'Repair the queue' : null }) })
    service.hear({ kind: 'running', session: row({ agentId: '4', title: 'Repair the queue' }) })
    service.ports.workspaces!.nameBranches()
    await vi.waitFor(() => expect(reads.rename).toHaveBeenCalledOnce())
    held.resolve(project)
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledTimes(5))
    // No running entry matches this stale rename's target, so it cannot refresh a new conversation.
    service.live.set('4', row({ agentId: '4', sessionId: 'replaced', title: 'Replacement' }))
    service.ports.workspaces!.stop()
    service.ports.workspaces!.nameBranches()
    expect(reads.rename).toHaveBeenCalledOnce()
  })

  it('does not refresh an old transcript target after a rename', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    reads.rename.mockResolvedValue('renamed')
    const service = setup(), source = row({ title: 'Repair project', transcriptPath: '/fixture/before' })
    service.hear({ kind: 'running', session: source })
    await vi.waitFor(() => expect(service.publish).toHaveBeenCalledOnce())
    service.live.set('a', { ...source, transcriptPath: '/fixture/after' })
    service.ports.workspaces!.nameBranches()
    await vi.waitFor(() => expect(reads.rename).toHaveBeenCalledOnce())
    expect(reads.project).toHaveBeenCalledOnce()
  })
})

/**
 * The same refresh over the real reader (lib/agentProject.ts) and real git, on a clock the test moves: the reader keeps
 * an answer for 15 s from the end of its read, so a clock of 15 s from the start of one read every second time from
 * memory, and a checkout showed after 28 s (#5674).
 */
describe('workspaces frame facts over the real Git reader', () => {
  const READ_MS = 200
  const roots: string[] = []
  afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

  async function followed() {
    const real = await vi.importActual<typeof import('../lib/agentProject.js')>('../lib/agentProject.js')
    reads.project.mockImplementation(real.agentProject)
    const root = mkdtempSync(join(tmpdir(), 'harness-workspace-frames-')); roots.push(root)
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', env: { ...process.env, GIT_TRACE2_EVENT: '' } })
    git('init', '-q', '-b', 'main')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'initial')
    reads.describe.mockImplementation(async (cwd: string) => ({ kind: 'git', ...await real.agentProject(cwd) }))
    const trace = join(root, '.git', 'trace.jsonl')
    vi.stubEnv('GIT_TRACE2_EVENT', trace)
    // The clock alone is the test's: git runs as it does, and takes READ_MS of it.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const service = setup()
    /** A read that has begun ends READ_MS from now: nothing of it ran yet, as no turn of the event loop has passed. */
    const read = async () => {
      vi.advanceTimersByTime(READ_MS)
      while (service.publish.mock.calls.length < service.usage.mock.calls.length) await new Promise(done => setImmediate(done))
    }
    service.hear({ kind: 'running', session: row({ cwd: root }) })
    await read()
    return {
      git,
      branch: () => service.publish.mock.lastCall![1].project.branch as string,
      /** Git processes the reader has run. */
      processes: () => existsSync(trace) ? readFileSync(trace, 'utf8').split('\n').filter(line => line.includes('"event":"start"')).length : 0,
      /** [ms] pass, in steps short enough to end each read before the next could begin. */
      pass: async (ms: number) => { for (let at = 0; at < ms; at += 2 * READ_MS) { vi.advanceTimersByTime(READ_MS); await read() } },
    }
  }

  it('shows a checkout within 20 s, whenever it was made', async () => {
    const agent = await followed()
    const shown: number[] = []
    for (const [i, after] of [1_600, 8_000, 14_000, 19_200].entries()) {
      await agent.pass(after)
      agent.git('checkout', '-q', '-b', `feature-${i}`)
      let waited = 0
      while (agent.branch() !== `feature-${i}`) { await agent.pass(2 * READ_MS); waited += 2 * READ_MS }
      shown.push(waited)
    }
    expect(Math.max(...shown), `shown after ${shown.join(', ')} ms`).toBeLessThanOrEqual(20_000 + 2 * READ_MS)
  })

  it('runs Git for a repository nothing moved in no more often than each look of the core\'s 5 s scan did', async () => {
    const agent = await followed()
    await agent.pass(60_000)
    const before = agent.processes()
    expect(before).toBeGreaterThan(0)
    await agent.pass(240_000)
    // Two processes an inspection, one every 80 s: three in four minutes.
    expect(agent.processes() - before).toBeLessThanOrEqual(6)
  })
})
