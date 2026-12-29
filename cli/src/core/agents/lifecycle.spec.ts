import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PurgeDeps } from '../../lib/purgeAgentService.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createResumeAgentService } from '../../lib/resumeAgentService.js'
import { AgentStopError, createStopAgentService } from '../../lib/stopAgentService.js'
import { createRetainExitedSession } from '../../lib/retainExitedSession.js'
import { createAgentLifecycle, createPurgeRequest, createSavedHomeRequest, createStopRequest, TOLD_NOT_ERASED, type LifecycleDeps } from './lifecycle.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'
import { WORKSPACES_OFF, type WorkspacesPort } from '../api.js'
import { moveHeldLine } from '../../lib/hostMove/moveAgent.js'
import { FOLDER_NOT_ANSWERING, folderNotAnswering } from '../../lib/workspaceCheck.js'

vi.mock('../../lib/stopAgentService.js', async (real) => ({ ...await real<object>(), createStopAgentService: vi.fn(() => vi.fn(async () => {})) }))
vi.mock('../../lib/resumeAgentService.js', async (real) => ({
  ...await real<object>(),
  createResumeAgentService: vi.fn(() => vi.fn(async () => ({ ok: true }))),
}))
// The real checks, but whether the folder's computer answers, which each test settles (folderCheck.spec.ts pins the check).
vi.mock('../../lib/workspaceCheck.js', async (real) => ({ ...await real<object>(), folderNotAnswering: vi.fn(async () => null) }))
// The real purge service, recording what it was built with so its callbacks can be driven directly.
vi.mock('../../lib/purgeAgentService.js', async (real) => {
  const actual = await real<typeof import('../../lib/purgeAgentService.js')>()
  class RecordingPurgeAgentService extends actual.PurgeAgentService {
    constructor(readonly given: PurgeDeps) { super(given) }
  }
  return { ...actual, PurgeAgentService: RecordingPurgeAgentService }
})

const row = (over: Partial<RegisteredSession> = {}) => ({ agentId: 'a1', sessionId: 's1', cwd: '/work', ...over }) as RegisteredSession

function setup(over: Partial<LifecycleDeps> = {}) {
  const deps: LifecycleDeps = {
    registry: {
      byAgent: vi.fn(() => row()),
      resolve: vi.fn((id: string) => (id === 'a1' || id === 's1' ? row() : undefined)),
      list: vi.fn(() => [row()]),
      deleteSavedNames: vi.fn(),
    } as unknown as LifecycleDeps['registry'],
    stoppedAgents: { list: vi.fn(() => [row({ agentId: 'a2' })]), get: vi.fn(() => undefined) } as unknown as LifecycleDeps['stoppedAgents'],
    restartJobs: { busy: vi.fn(() => false) } as unknown as LifecycleDeps['restartJobs'],
    createBackend: null,
    backendFor: vi.fn(() => undefined),
    serverOf: vi.fn(async () => undefined),
    agentReconciler: {} as never,
    forgetSession: vi.fn(),
    markDeleted: vi.fn(),
    clearDeleted: vi.fn(),
    stopNative: vi.fn(async () => {}),
    sessionCheckpoints: {} as never,
    mirror: { deleteHistory: vi.fn() },
    send: vi.fn(),
    pinnedControls: new Set<string>(),
    retainExitedSession: vi.fn(),
    announceSession: vi.fn(),
    relaunchOverrides: vi.fn() as never,
    prepareSessionResume: vi.fn(),
    refreshGridWebSearch: vi.fn(),
    attach: vi.fn(),
    attachSession: vi.fn(async () => true),
    forgetTold: vi.fn(async () => true),
    scrubCreated: vi.fn(async () => 0),
    workspaces: vi.fn(() => null),
    ...over,
  }
  const lifecycle = createAgentLifecycle(deps)
  const purge = (lifecycle.purgeAgentService as unknown as { given: PurgeDeps }).given
  return { deps, lifecycle, purge }
}

describe('stopping, purging and resuming an agent', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it('builds stop on one map of stops in flight, which resume and the lifecycle share', () => {
    const { deps, lifecycle } = setup()
    expect(createStopAgentService).toHaveBeenCalledWith({
      registry: deps.registry, stoppedAgents: deps.stoppedAgents, restartJobs: deps.restartJobs, stopJobs: lifecycle.stopJobs,
      backendFor: deps.backendFor, serverOf: deps.serverOf, agentReconciler: deps.agentReconciler, forgetSession: deps.forgetSession,
      markDeleted: deps.markDeleted, clearDeleted: deps.clearDeleted, stopNative: deps.stopNative,
    })
    expect(createResumeAgentService).toHaveBeenCalledWith({
      registry: deps.registry, stoppedAgents: deps.stoppedAgents, createBackend: null, backendFor: deps.backendFor, restartJobs: deps.restartJobs,
      stopJobs: lifecycle.stopJobs, pinnedControls: deps.pinnedControls, retainExitedSession: deps.retainExitedSession,
      announceSession: deps.announceSession, relaunchOverrides: deps.relaunchOverrides, prepareSessionResume: deps.prepareSessionResume,
      refreshGridWebSearch: deps.refreshGridWebSearch, clearDeleted: deps.clearDeleted, attach: deps.attach,
      attachSession: deps.attachSession,
    })
  })

  it('stops through the stop service, then tells the cleanup the agent was stopped, never while the stop can fail', async () => {
    // A harness closed takes the harnesses it started with it (services/agentCleanup.ts): a window's close and Stop
    // Harness, `harness close` and a purge all stop through here.
    const stopped = vi.fn()
    const { lifecycle } = setup({ stopped })
    const stop = vi.mocked(createStopAgentService).mock.results[0].value as ReturnType<typeof vi.fn>
    const options = { current: () => true }
    await lifecycle.stopAgent('s1', options)
    expect(stop).toHaveBeenCalledWith('s1', options)
    expect(stopped).toHaveBeenCalledWith('a1')
    // One already gone is told by the id it was asked by: its harnesses are orphans all the same.
    await lifecycle.stopAgent('gone')
    expect(stopped).toHaveBeenLastCalledWith('gone')
    stop.mockRejectedValueOnce(new AgentStopError('Harness changed while saving its conversation. Try stopping again.'))
    await expect(lifecycle.stopAgent('a1')).rejects.toThrow('Harness changed')
    expect(stopped).toHaveBeenCalledTimes(2)
    // With nobody to tell, a stop is a stop.
    await expect(setup().lifecycle.stopAgent('a1')).resolves.toBeUndefined()
  })

  // anh Dee, 2026-11-13: an experiment never touches the core. The core refused to stop some agents for a component until
  // then; now every stop is a stop, whoever the agent is to a component.
  it('stops every agent asked, by agent or session id, with nothing to ask first', async () => {
    const stopped = vi.fn()
    const { lifecycle } = setup({ stopped })
    const stop = vi.mocked(createStopAgentService).mock.results[0].value as ReturnType<typeof vi.fn>
    for (const target of ['a1', 's1']) await lifecycle.stopAgent(target)
    expect(stop.mock.calls).toEqual([['a1', undefined], ['s1', undefined]])
    expect(stopped.mock.calls).toEqual([['a1'], ['a1']])
  })

  describe('purge', () => {
    it('sees live and stopped agents, stops through the stop service, and checkpoints where stop does', () => {
      const { deps, lifecycle, purge } = setup()
      expect(purge.live('a1')).toEqual(row())
      expect(deps.registry.byAgent).toHaveBeenCalledWith('a1')
      expect(purge.sessions()).toEqual([row(), row({ agentId: 'a2' })])
      expect(purge.stopped).toBe(deps.stoppedAgents)
      expect(purge.checkpoints).toBe(deps.sessionCheckpoints)
      expect(purge.stop).toBe(lifecycle.stopAgent)
    })

    it('asks workspaces, as they are at each call, for a worktree; while they are off, nothing of it is read or removed', async () => {
      const port = { ...WORKSPACES_OFF, ready: () => true }
      let workspaces: WorkspacesPort | null = null
      const { purge } = setup({ workspaces: () => workspaces })
      expect(purge.worktrees()).toBe(WORKSPACES_OFF)
      expect(await purge.worktrees().reviewWorktree({ cwd: '/work' }, [])).toEqual({ ok: false, reason: expect.stringContaining('did not answer') })
      workspaces = port
      expect(purge.worktrees()).toBe(port)
    })

    it('asks the pane, through the core, whether an agent waits at its folder-trust question', () => {
      const atFolderTrust = vi.fn(async () => true)
      const atEmptyComposer = vi.fn(async () => true)
      const { purge } = setup({ atFolderTrust, atEmptyComposer })
      expect(purge.atFolderTrust).toBe(atFolderTrust)
      expect(purge.atEmptyComposer).toBe(atEmptyComposer)
    })

    it('waits on an agent that is restarting or stopping', () => {
      const restarting = setup({ restartJobs: { busy: vi.fn((id: string) => id === 'a1') } as never })
      expect(restarting.purge.restarting('a1')).toBe(true)
      const { lifecycle, purge } = setup()
      expect(purge.restarting('a1')).toBe(false)
      lifecycle.stopJobs.set('a1', Promise.resolve())
      expect(purge.restarting('a1')).toBe(true)
    })

    it('waits for saved-name deletion before telling windows and lifecycle followers', async () => {
      const purged = vi.fn()
      const { deps, purge } = setup({ purged })
      let saved!: () => void
      vi.mocked(deps.registry.deleteSavedNames).mockImplementation(() => new Promise<void>(resolve => { saved = resolve }))
      const deletion = purge.deleted(row(), ['s1'])
      expect(deps.mirror.deleteHistory).toHaveBeenCalledWith('s1')
      expect(purged).not.toHaveBeenCalled()
      expect(deps.registry.deleteSavedNames).toHaveBeenCalledWith(['a1', 's1'])
      expect(deps.send).not.toHaveBeenCalled()
      saved()
      await deletion
      expect(purged).toHaveBeenCalledExactlyOnceWith('a1', ['s1'])
      expect(vi.mocked(deps.send).mock.invocationCallOrder[0]).toBeLessThan(purged.mock.invocationCallOrder[0]!)
      expect(deps.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: false } })
    })

    it('a purge forgets the recaps and the names under every session key, then its other records, and says every key', async () => {
      const closed = row({ engine: 'openclaw', sessionId: 'k2', earlierSessionIds: ['k1'], registeredAt: 7 })
      const purged = vi.fn()
      const { deps, lifecycle } = setup({
        purged,
        registry: { byAgent: vi.fn(() => undefined), list: vi.fn(() => []), deleteSavedNames: vi.fn() } as unknown as LifecycleDeps['registry'],
        stoppedAgents: { list: vi.fn(() => [closed]), get: vi.fn((id: string) => (id === 'a1' ? closed : undefined)),
          beginResume: vi.fn(() => 'held'), finishResume: vi.fn(), remove: vi.fn() } as unknown as LifecycleDeps['stoppedAgents'],
        sessionCheckpoints: { deletionFiles: vi.fn(() => []) } as never,
      })
      const target = { agentId: 'a1', sessionId: 'k2', createdAt: 7 }
      const { reviewId } = await lifecycle.purgeAgentService.request({ ...target, mode: 'inspect' })
      expect(await lifecycle.purgeAgentService.request({ ...target, mode: 'delete', reviewId: String(reviewId) })).toMatchObject({ deleted: true, sessionDeleted: true })
      expect(vi.mocked(deps.mirror.deleteHistory).mock.calls).toEqual([['k2'], ['k1']])
      expect(purged).toHaveBeenCalledExactlyOnceWith('a1', ['k2', 'k1'])
      expect(deps.registry.deleteSavedNames).toHaveBeenCalledWith(['a1', 'k2', 'k1'])
      // What it was told goes first, before anything of it is deleted here; the requests that made it after its
      // conversation; and only then is it gone for the windows.
      expect(deps.forgetTold).toHaveBeenCalledExactlyOnceWith('a1')
      expect(deps.scrubCreated).toHaveBeenCalledExactlyOnceWith('a1')
      expect(deps.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: false } })
      expect(vi.mocked(deps.forgetTold).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.mirror.deleteHistory).mock.invocationCallOrder[0]!)
      expect(vi.mocked(deps.forgetTold).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.scrubCreated).mock.invocationCallOrder[0]!)
      expect(vi.mocked(deps.scrubCreated).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.send).mock.invocationCallOrder[0]!)
    })

    // The agent cleanup erases them, in the edge host (the audit of 2026-11-12): its lock held, or its process down.
    // Asked first: refused after the conversation had gone, the harness was left with none and would not delete.
    it('refuses a purge whose told lines were not erased before anything is deleted, in words the person can act on', async () => {
      const closed = row({ engine: 'openclaw', sessionId: 'k2', registeredAt: 7 })
      const { deps, lifecycle } = setup({
        registry: { byAgent: vi.fn(() => undefined), list: vi.fn(() => []), deleteSavedNames: vi.fn() } as unknown as LifecycleDeps['registry'],
        stoppedAgents: { list: vi.fn(() => [closed]), get: vi.fn((id: string) => (id === 'a1' ? closed : undefined)),
          beginResume: vi.fn(() => 'held'), finishResume: vi.fn(), remove: vi.fn() } as unknown as LifecycleDeps['stoppedAgents'],
        sessionCheckpoints: { deletionFiles: vi.fn(() => []) } as never,
        forgetTold: vi.fn(async () => false),
        purged: vi.fn(),
      })
      const target = { agentId: 'a1', sessionId: 'k2', createdAt: 7 }
      const { reviewId } = await lifecycle.purgeAgentService.request({ ...target, mode: 'inspect' })
      expect(await lifecycle.purgeAgentService.request({ ...target, mode: 'delete', reviewId: String(reviewId) }))
        .toMatchObject({ error: 'DELETE_REFUSED', detail: expect.stringContaining(TOLD_NOT_ERASED) })
      expect(TOLD_NOT_ERASED).toBe('Harness could not erase what this harness was told, so nothing was deleted.')
      expect(deps.scrubCreated).not.toHaveBeenCalled()
      expect(deps.mirror.deleteHistory).not.toHaveBeenCalled()
      expect(deps.purged).not.toHaveBeenCalled()
      expect(deps.stoppedAgents.remove).not.toHaveBeenCalled()
      expect(deps.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'agent_deleted' }))
    })

    // The purge gives the keys no other harness has (purgeAgentService.ts `sharedKeys`): one another harness has keeps
    // its recaps, names and search entries (#4901).
    it('forgets only the keys it is given', async () => {
      const purged = vi.fn()
      const { deps, purge } = setup({ purged })
      await purge.deleted(row({ earlierSessionIds: ['k1'] }), ['k1'])
      expect(vi.mocked(deps.mirror.deleteHistory).mock.calls).toEqual([['k1']])
      expect(deps.registry.deleteSavedNames).toHaveBeenCalledExactlyOnceWith(['a1', 'k1'])
      expect(purged).toHaveBeenCalledExactlyOnceWith('a1', ['k1'])
    })

    // The agent browser's profile volume holds the agent's logins: only a purge deletes it, never a stop.
    it('a purge is said to whoever follows agents; a plain stop is not', async () => {
      const purged = vi.fn()
      const { lifecycle, purge } = setup({ purged })
      await lifecycle.stopAgent('a1')
      expect(purged).not.toHaveBeenCalled()
      await purge.deleted(row(), ['s1'])
      expect(purged).toHaveBeenCalledWith('a1', ['s1'])
    })
  })

  describe('resume', () => {
    it('goes ahead for an agent no purge holds, with the mode asked for', async () => {
      const { deps, lifecycle } = setup()
      expect(await lifecycle.resumeAgent('a1', 'plan')).toEqual({ ok: true })
      const resume = vi.mocked(createResumeAgentService).mock.results[0].value
      expect(resume).toHaveBeenCalledWith('a1', 'plan', undefined)
      expect(deps.stoppedAgents.get).toHaveBeenCalledWith('a1')
    })

    it('carries the owner\'s new launch words to the resume', async () => {
      const { lifecycle } = setup()
      await lifecycle.resumeAgent('a1', undefined, ['--chrome'])
      expect(vi.mocked(createResumeAgentService).mock.results[0].value).toHaveBeenCalledWith('a1', undefined, ['--chrome'])
    })

    it('resumes no guest\'s harness, stopped or running: it would run as the owner', async () => {
      const stopped = setup({ stoppedAgents: { list: () => [], get: vi.fn(() => row({ guest: 'kim@acme.io' })) } as never })
      expect(await stopped.lifecycle.resumeAgent('a1')).toEqual(GUEST_HARNESS_REFUSAL)
      const running = setup({ stoppedAgents: { list: () => [], get: vi.fn(() => undefined) } as never })
      vi.spyOn(running.deps.registry, 'byAgent').mockReturnValue(row({ guest: 'kim@acme.io' }))
      expect(await running.lifecycle.resumeAgent('a1')).toEqual(GUEST_HARNESS_REFUSAL)
      expect(vi.mocked(createResumeAgentService).mock.results.every((r) => !vi.mocked(r.value).mock.calls.length)).toBe(true)
    })

    it('starts no engine for an agent a stopped move may still run beside, stopped or running, this start', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const held = setup({ moveHeld: (id) => id === 'a1', stoppedAgents: { list: () => [], get: vi.fn(() => row()) } as never })
      expect(await held.lifecycle.resumeAgent('a1')).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
      expect(vi.mocked(createResumeAgentService).mock.results.at(-1)!.value).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(moveHeldLine('a1'))
      warn.mockRestore()
    })

    it('holds an id that no store knows by that id, as given', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const held = setup({ moveHeld: (id) => id === 'ghost', stoppedAgents: { list: () => [], get: vi.fn(() => undefined) } as never })
      vi.spyOn(held.deps.registry, 'byAgent').mockReturnValue(undefined)
      expect(await held.lifecycle.resumeAgent('ghost')).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
      expect(warn).toHaveBeenCalledWith(moveHeldLine('ghost'))
      warn.mockRestore()
    })

    it('waits while the agent is being purged, or while a purge holds its folder', async () => {
      const busy = setup()
      vi.spyOn(busy.lifecycle.purgeAgentService, 'busy').mockReturnValue(true)
      expect(await busy.lifecycle.resumeAgent('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })

      const folder = setup({ stoppedAgents: { list: () => [], get: vi.fn(() => row({ cwd: '/work/tree' })) } as never })
      const blocks = vi.spyOn(folder.lifecycle.purgeAgentService, 'blocksFolder').mockReturnValue(true)
      expect(await folder.lifecycle.resumeAgent('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(blocks).toHaveBeenCalledWith('/work/tree')
      expect(vi.mocked(createResumeAgentService).mock.results[1].value).not.toHaveBeenCalled()
    })

    it('a stopped harness whose folder\'s computer does not answer is refused before the worktree guard looks at it', async () => {
      const refusal = { ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING } as const
      vi.mocked(folderNotAnswering).mockResolvedValueOnce(refusal)
      const dead = setup({ stoppedAgents: { list: () => [], get: vi.fn(() => row({ cwd: '\\\\nas\\share\\proj' })) } as never })
      const blocks = vi.spyOn(dead.lifecycle.purgeAgentService, 'blocksFolder')
      expect(await dead.lifecycle.resumeAgent('a1')).toEqual(refusal)
      expect(folderNotAnswering).toHaveBeenCalledWith('\\\\nas\\share\\proj')
      expect(blocks).not.toHaveBeenCalled()
      expect(vi.mocked(createResumeAgentService).mock.results.at(-1)!.value).not.toHaveBeenCalled()

      vi.mocked(folderNotAnswering).mockClear()
      const busy = setup()
      vi.spyOn(busy.lifecycle.purgeAgentService, 'busy').mockReturnValue(true)
      expect(await busy.lifecycle.resumeAgent('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(folderNotAnswering).not.toHaveBeenCalled()
    })

    // The folder's ask can take 2 s, and resume joins no job until it runs: a delete started meanwhile passed its
    // own check, so the second look is what keeps the two apart.
    it('waits when a purge begins while the folder is asked', async () => {
      const { lifecycle } = setup()
      const busy = vi.spyOn(lifecycle.purgeAgentService, 'busy').mockReturnValue(false)
      vi.mocked(folderNotAnswering).mockImplementationOnce(async () => { busy.mockReturnValue(true); return null })
      expect(await lifecycle.resumeAgent('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(vi.mocked(createResumeAgentService).mock.results.at(-1)!.value).not.toHaveBeenCalled()
    })
  })
})

describe('agent_delete', () => {
  const agents = new Map([['a1', { agentId: 'a1', sessionId: 's1' }], ['pending', { agentId: 'pending', sessionId: '' }]]) as unknown as Map<string, RegisteredSession>
  const request = (stop: (agentId: string) => Promise<void>) => createStopRequest({ byAgent: (id) => agents.get(id), stop })

  it('stops the agent the frame names, by agent id or session id, and says so', async () => {
    const stop = vi.fn(async () => {})
    expect(await request(stop)({ agentId: 'a1' })).toStrictEqual({ deleted: true })
    expect(await request(stop)({ sessionId: 's9' })).toStrictEqual({ deleted: true })
    expect(stop.mock.calls).toEqual([['a1'], ['s9']])
    expect(await request(stop)({})).toStrictEqual({ error: 'MISSING_AGENT_ID' })
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('refuses a stop for a conversation that changed since it was reviewed', async () => {
    const stop = vi.fn(async () => {})
    const changed = await request(stop)({ agentId: 'a1', expectedSessionId: 's0' })
    expect(changed).toStrictEqual({ error: 'SESSION_CHANGED', detail: 'This conversation changed. Refresh and review it before stopping.' })
    expect(Object.keys(changed)).toEqual(['error', 'detail'])
    expect(await request(stop)({ agentId: 'gone', expectedSessionId: 's1' })).toMatchObject({ error: 'SESSION_CHANGED' })
    expect(stop).not.toHaveBeenCalled()
    // The conversation it reviewed: none yet, or the same one.
    expect(await request(stop)({ agentId: 'pending', expectedSessionId: null })).toStrictEqual({ deleted: true })
    expect(await request(stop)({ agentId: 'a1', expectedSessionId: 's1' })).toStrictEqual({ deleted: true })
  })

  it('says a stop it could not confirm was not confirmed, and lets any other failure through', async () => {
    const unconfirmed = await request(async () => { throw new AgentStopError('The process could not be verified.') })({ agentId: 'a1' })
    expect(unconfirmed).toStrictEqual({ error: 'STOP_UNCONFIRMED', detail: 'The process could not be verified.' })
    expect(Object.keys(unconfirmed)).toEqual(['error', 'detail'])
    await expect(request(async () => { throw new Error('tmux gone') })({ agentId: 'a1' })).rejects.toThrow('tmux gone')
  })

  it('returns an unavailable native identity as a retryable hold and permits the same Stop after recovery', async () => {
    const error = new IdentityReadUnavailable('the native record is incomplete')
    const stop = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)
    const run = request(stop)
    expect(await run({ agentId: 'a1' })).toStrictEqual({ error: error.code, detail: error.message, held: true, retryable: true })
    expect(await run({ agentId: 'a1' })).toStrictEqual({ deleted: true })
    expect(stop.mock.calls).toEqual([['a1'], ['a1']])
  })
})

// An account taken off takes its stopped agents to System default (#5895): the accounts service asks for each record, and
// the core says where its conversation is there.
describe('agent_saved_home', () => {
  let root = '', WORK = '', STD = '', CODEX = '', CODEX_STD = ''
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'saved-home-')))
    WORK = join(root, 'harness', 'claude-profiles', 'work'); STD = join(root, '.claude')
    CODEX = join(root, 'harness', 'codex-profiles', '2'); CODEX_STD = join(root, '.codex')
    // An added account's projects are System default's, through a link (#5844).
    mkdirSync(join(STD, 'projects', 'p'), { recursive: true }); mkdirSync(WORK, { recursive: true })
    symlinkSync(join(STD, 'projects'), join(WORK, 'projects'))
    writeFileSync(join(STD, 'projects', 'p', 's1.jsonl'), '{}\n')
  })
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })
  const saved = (over: Partial<RegisteredSession> = {}) => ({
    agentId: 'a1', engine: 'claude', sessionId: 's1', claudeHome: WORK, transcriptPath: join(WORK, 'projects', 'p', 's1.jsonl'), ...over,
  }) as RegisteredSession
  const to = () => join(STD, 'projects', 'p', 's1.jsonl')
  function setup(record: RegisteredSession | null, { running = false, resuming = false, standard = true } = {}) {
    const records = new Map(record ? [[record.agentId, record]] : [])
    const patched: object[] = []
    const request = createSavedHomeRequest({
      live: (id) => running && records.has(id) ? records.get(id) : undefined,
      stopped: {
        get: (id) => records.get(id) ?? null,
        patch: (id, patch) => { patched.push(patch); records.set(id, { ...records.get(id)!, ...patch }); return true },
        resumeReservedAt: () => resuming ? 1 : null,
      },
      standard: async (engine) => standard ? engine === 'codex' ? CODEX_STD : STD : null,
    })
    return { records, patched, request }
  }
  let logged: string[] = []
  afterEach(() => { logged = [] })
  const quiet = () => vi.spyOn(console, 'log').mockImplementation((...line) => { logged.push(line.join(' ')) })

  it('puts a stopped record on System default in its own conversation there, and says so with no id or path', async () => {
    quiet()
    const { records, patched, request } = setup(saved())
    expect(await request({ agentId: 'a1', home: WORK })).toStrictEqual({ ok: true })
    expect(records.get('a1')).toMatchObject({ claudeHome: null, transcriptPath: to(), sessionId: 's1' })
    expect(patched).toEqual([{ claudeHome: null, transcriptPath: to() }])
    expect(logged).toEqual(['[agents] stopped claude · to System default'])
  })

  // Any client on this computer can ask, an agent's tool too: a path it names is never the record's.
  it('refuses a request that names a path, and writes nothing', async () => {
    const planted = join(root, 'planted', 'projects', 'p', 's1.jsonl')
    mkdirSync(dirname(planted), { recursive: true }); writeFileSync(planted, '{}\n')
    for (const transcriptPath of [planted, to(), null]) {
      const { records, patched, request } = setup(saved())
      expect(await request({ agentId: 'a1', home: WORK, transcriptPath })).toStrictEqual({ error: 'INVALID_REQUEST' })
      expect([patched, records.get('a1')]).toEqual([[], saved()])
    }
  })

  it("moves a Codex record's own home to the same place under System default's, and one started by hand that names none", async () => {
    quiet()
    const rollout = join('sessions', '2026', '12', '22', 'rollout-2026-12-22T10-00-00-r.jsonl')
    for (const home of [CODEX, CODEX_STD]) { mkdirSync(dirname(join(home, rollout)), { recursive: true }); writeFileSync(join(home, rollout), '{}\n') }
    const codex = setup(saved({ engine: 'codex', claudeHome: undefined, codexHome: CODEX, transcriptPath: join(CODEX, rollout) }))
    expect(await codex.request({ agentId: 'a1', home: CODEX })).toStrictEqual({ ok: true })
    expect(codex.patched).toEqual([{ codexHome: null, transcriptPath: join(CODEX_STD, rollout) }])
    const byHand = setup(saved({ claudeHome: null }))
    expect(await byHand.request({ agentId: 'a1', home: WORK })).toStrictEqual({ ok: true })
    expect(byHand.patched).toEqual([{ claudeHome: null, transcriptPath: to() }])
  })

  it("refuses one whose conversation is not on System default, but takes one never written where it would be", async () => {
    quiet()
    const rollout = join('sessions', '2026', '12', '22', 'rollout-2026-12-22T10-00-00-r.jsonl')
    mkdirSync(dirname(join(CODEX, rollout)), { recursive: true }); writeFileSync(join(CODEX, rollout), '{}\n')
    const codex = saved({ engine: 'codex', claudeHome: undefined, codexHome: CODEX, transcriptPath: join(CODEX, rollout) })
    // Not copied there.
    const notCopied = setup(codex)
    expect(await notCopied.request({ agentId: 'a1', home: CODEX })).toStrictEqual({ error: 'CONVERSATION_NOT_COPIED' })
    expect(notCopied.patched).toEqual([])
    // Not under its home's sessions: no place there.
    const outside = setup({ ...codex, transcriptPath: join(CODEX, 'elsewhere.jsonl') })
    expect(await outside.request({ agentId: 'a1', home: CODEX })).toStrictEqual({ error: 'CONVERSATION_NOT_COPIED' })
    // System default's home can't be read.
    expect(await setup(saved(), { standard: false }).request({ agentId: 'a1', home: WORK })).toStrictEqual({ error: 'CONVERSATION_NOT_COPIED' })
    expect(logged).toContain('[agents] stopped codex · not to System default · no conversation')
    rmSync(join(CODEX, rollout))
    const never = setup(codex)
    expect(await never.request({ agentId: 'a1', home: CODEX })).toStrictEqual({ ok: true })
    expect(never.patched).toEqual([{ codexHome: null, transcriptPath: join(CODEX_STD, rollout) }])
  })

  // A command that arrives twice does its work once.
  it('asked twice, writes once and answers the same', async () => {
    quiet()
    const { patched, request } = setup(saved())
    const ask = { agentId: 'a1', home: WORK }
    expect([await request(ask), await request(ask)]).toStrictEqual([{ ok: true }, { ok: true }])
    expect(patched).toHaveLength(1)
    expect(logged).toHaveLength(1)
  })

  it('refuses a record that runs, or is being resumed, one on another home, one that is none, and a request that is none', async () => {
    const ask = { agentId: 'a1', home: WORK }
    expect(await setup(saved(), { running: true }).request(ask)).toStrictEqual({ error: 'AGENT_BUSY' })
    expect(await setup(saved(), { resuming: true }).request(ask)).toStrictEqual({ error: 'AGENT_BUSY' })
    expect(await setup(saved({ claudeHome: '/elsewhere' })).request(ask)).toStrictEqual({ error: 'INVALID_HOME' })
    expect(await setup(saved({ claudeHome: null, transcriptPath: '/elsewhere/projects/p/s1.jsonl' })).request(ask)).toStrictEqual({ error: 'INVALID_HOME' })
    expect(await setup(saved({ engine: 'gemini' } as never)).request(ask)).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
    expect(await setup(null).request(ask)).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
    for (const bad of [{ ...ask, agentId: 1 }, { ...ask, home: 'relative' }, { ...ask, home: `/${'x'.repeat(4096)}` }]) {
      expect(await setup(saved()).request(bad)).toStrictEqual({ error: 'INVALID_REQUEST' })
    }
    // One with no conversation keeps none.
    quiet()
    const none = setup(saved({ transcriptPath: null }))
    expect(await none.request(ask)).toStrictEqual({ ok: true })
    expect(none.patched).toEqual([{ claudeHome: null, transcriptPath: null }])
  })

  // Its conversation's place is looked for on disk, which takes a while: a resume may begin meanwhile.
  it('refuses one resumed while its conversation is looked for, and writes nothing', async () => {
    const records = new Map([['a1', saved()]]), patch = vi.fn(() => true)
    const resumeReservedAt = vi.fn((): number | null => null)
    const request = createSavedHomeRequest({
      live: () => undefined,
      stopped: { get: (id) => records.get(id) ?? null, patch, resumeReservedAt },
      standard: async () => STD,
    })
    vi.mocked(folderNotAnswering).mockImplementationOnce(async () => { resumeReservedAt.mockReturnValue(1); return null })
    expect(await request({ agentId: 'a1', home: WORK })).toStrictEqual({ error: 'AGENT_BUSY' })
    expect(patch).not.toHaveBeenCalled()
  })

  it.for([['System default\'s folder', 0], ["the conversation's folder", 1]] as const)(
    'refuses one whose place can\'t be told as %s does not answer, and writes nothing', async ([, which]) => {
      quiet()
      const { patched, request } = setup(saved())
      const asked: string[] = []
      vi.mocked(folderNotAnswering).mockImplementation(async (path) => {
        asked.push(path!)
        return asked.length - 1 === which ? { ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING } : null
      })
      try {
        expect(await request({ agentId: 'a1', home: WORK })).toStrictEqual({ error: 'CONVERSATION_NOT_COPIED' })
      } finally { vi.mocked(folderNotAnswering).mockImplementation(async () => null) }
      expect(asked).toEqual([STD, join(WORK, 'projects', 'p')].slice(0, which + 1))
      expect(patched).toEqual([])
      expect(logged).toEqual(['[agents] stopped claude · not to System default · no conversation'])
    })

  it('says a record it could not read or write was not moved', async () => {
    const request = createSavedHomeRequest({
      live: () => undefined,
      stopped: { get: () => { throw new Error('unreadable') }, patch: () => true, resumeReservedAt: () => null },
      standard: async () => STD,
    })
    expect(await request({ agentId: 'a1', home: WORK })).toStrictEqual({ error: 'UNAVAILABLE' })
  })
})

describe('agent_purge and agent_worktree_delete', () => {
  const OWNER = { owner: true }
  const reviewed = { agentId: 'a1', sessionId: 's1', createdAt: 1234, mode: 'inspect' }
  function setup(service: { request: ReturnType<typeof vi.fn>; worktreeRequest: ReturnType<typeof vi.fn> } | null = {
    request: vi.fn(async () => ({ reviewId: 'review' })), worktreeRequest: vi.fn(async () => ({ reviewId: 'review' })),
  }) {
    const invalidateStorage = vi.fn()
    const replies: Array<Record<string, unknown>> = []
    const purge = createPurgeRequest({ purgeAgentService: () => service as never, invalidateStorage })
    const ask = (type: string, payload: Record<string, unknown>, asker = OWNER) => purge(type, payload, asker, (result) => { replies.push(result) })
    return { service, invalidateStorage, replies, ask }
  }

  it('is the owner\'s alone, and needs a purge service to ask', () => {
    const { service, replies, ask } = setup()
    ask('agent_purge', reviewed, { owner: false })
    expect(replies).toStrictEqual([{ error: 'OWNER_REQUIRED' }])
    expect(service!.request).not.toHaveBeenCalled()
    const none = setup(null)
    none.ask('agent_purge', reviewed)
    expect(none.replies).toStrictEqual([{ error: 'UNSUPPORTED' }])
  })

  it('refuses a request that does not name what was reviewed, or a deletion without its review', () => {
    const { service, replies, ask } = setup()
    for (const wrong of [
      { ...reviewed, agentId: 7 }, { ...reviewed, sessionId: undefined }, { ...reviewed, createdAt: '1234' },
      { ...reviewed, createdAt: Number.NaN }, { ...reviewed, mode: 'erase' }, { ...reviewed, mode: 'describe' },
      { ...reviewed, mode: 'delete' }, { ...reviewed, choices: 'all' }, { ...reviewed, choices: null },
      { ...reviewed, choices: { sessionData: true, worktreeData: 'yes' } }, { ...reviewed, choices: { sessionData: 1, worktreeData: true } },
    ]) ask('agent_purge', wrong)
    expect(replies).toStrictEqual(Array.from({ length: 11 }, () => ({ error: 'INVALID_DELETE_REQUEST' })))
    expect(service!.request).not.toHaveBeenCalled()
  })

  it('hands the purge service exactly what was reviewed and chosen, and answers once it is done', async () => {
    let done!: (result: Record<string, unknown>) => void
    const { service, invalidateStorage, replies, ask } = setup({ request: vi.fn(() => new Promise((resolve) => { done = resolve })), worktreeRequest: vi.fn() })
    ask('agent_purge', { ...reviewed, sessionId: null, mode: 'delete', reviewId: 'review', path: '/reviewed', discardChanges: true,
      includeWorktree: true, choices: { sessionData: false, worktreeData: true }, requestId: 'r' })
    const deletion = service!.request.mock.calls[0][0]
    expect(deletion).toStrictEqual({ agentId: 'a1', sessionId: null, createdAt: 1234, mode: 'delete', reviewId: 'review', path: '/reviewed',
      discardChanges: true, includeWorktree: true, choices: { sessionData: false, worktreeData: true } })
    expect(Object.keys(deletion)).toEqual(['agentId', 'sessionId', 'createdAt', 'mode', 'reviewId', 'path', 'discardChanges', 'includeWorktree', 'choices'])
    expect(replies).toEqual([])
    done({ deleted: true })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ deleted: true }]))
    expect(invalidateStorage).toHaveBeenCalledOnce()
    ask('agent_purge', { ...reviewed, discardChanges: 'yes' })
    expect(service!.request).toHaveBeenLastCalledWith({ ...reviewed, discardChanges: false, includeWorktree: false })
  })

  it('describes, inspects and deletes a worktree through the worktree request, and forgets storage only once something went', async () => {
    const results = [{ worktreeDeleted: true }, { reviewId: 'review' }]
    const { service, invalidateStorage, replies, ask } = setup({ request: vi.fn(), worktreeRequest: vi.fn(async () => results.shift()) })
    ask('agent_worktree_delete', { ...reviewed, mode: 'describe' })
    ask('agent_worktree_delete', reviewed)
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(service!.worktreeRequest.mock.calls.map(([request]) => request.mode)).toEqual(['describe', 'inspect'])
    expect(service!.request).not.toHaveBeenCalled()
    expect(invalidateStorage).toHaveBeenCalledOnce()
  })

  it('says a deletion that failed failed', async () => {
    const { replies, ask } = setup({ request: vi.fn(async () => { throw new Error('disk full') }), worktreeRequest: vi.fn() })
    ask('agent_purge', reviewed)
    await vi.waitFor(() => expect(replies).toStrictEqual([{ error: 'DELETE_FAILED' }]))
  })
})
