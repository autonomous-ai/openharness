import { realpathSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { PurgeAgentService, type PurgeDeps } from './purgeAgentService.js'
import type { RegisteredSession } from './registry.js'
import type { WorktreeReview } from './worktreeDeletion.js'
import type { WorktreeAnswer } from '../core/api.js'

// Its own file: the guard's touch of a folder is realpathSync, which the main spec runs for real.
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, realpathSync: vi.fn((path: string) => path) }
})

const session = { agentId: 'a', engine: 'codex', sessionId: null, registeredAt: 1, cwd: '/work/tree' } as unknown as RegisteredSession
const tree: WorktreeReview = { path: '/work/tree', main: '/work/main', branch: 'feature', head: 'abc', bytes: 1,
  dirty: false, changes: [], signature: 's', dev: '1', ino: '1' }

function service(reviewWorktree: () => Promise<WorktreeAnswer>) {
  const deps = { live: () => session, sessions: () => [session], restarting: () => false,
    worktrees: () => ({ describeWorkspace: vi.fn(), reviewWorktree, removeWorktree: vi.fn() }) } as unknown as PurgeDeps
  return new PurgeAgentService(deps)
}
afterEach(() => vi.clearAllMocks())

it('with no worktree job the guard answers not blocked and touches no folder', () => {
  expect(service(async () => ({ ok: true, review: tree })).blocksFolder('\\\\192.0.2.1\\x\\proj')).toBe(false)
  expect(realpathSync).not.toHaveBeenCalled()
})

it('with a job it resolves the folder as today', async () => {
  let second!: (answer: WorktreeAnswer) => void
  const reviews = [Promise.resolve<WorktreeAnswer>({ ok: true, review: tree }), new Promise<WorktreeAnswer>(r => { second = r })]
  const purge = service(() => reviews.shift()!)
  const target = { agentId: 'a', sessionId: null, createdAt: 1 }
  const plan = await purge.worktreeRequest({ ...target, mode: 'inspect' })
  // The delete waits on its second review with the job held.
  const deleting = purge.worktreeRequest({ ...target, mode: 'delete', reviewId: String(plan.reviewId), path: tree.path })
  await vi.waitFor(() => expect(reviews).toHaveLength(0))
  expect(purge.blocksFolder('/work/tree/src')).toBe(true)
  expect(realpathSync).toHaveBeenCalledWith('/work/tree/src')
  second({ ok: false, reason: 'gone' })
  await deleting
  expect(purge.blocksFolder('/work/tree/src')).toBe(false)
})
