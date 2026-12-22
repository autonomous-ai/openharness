import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registry, type RegisteredSession } from './registry.js'
import { StoppedAgentStore } from './stoppedAgents.js'
import { AgentCreationReceiptError } from './agentCreationReceipt.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { SessionCheckpointStore } from './sessionCheckpoint.js'
import { PurgeAgentService, inspectNativeHistory, eraseNativeHistory, sessionDataBytes, type PurgeDeps, type PurgeRequest } from './purgeAgentService.js'
import { builtinSqlite, closeSqliteHandles, type DatabaseLike } from './sqliteBuiltin.js'
import type { StopAgentOptions } from './stopAgentService.js'
import * as secureState from './secureState.js'
import * as worktrees from './worktreeDeletion.js'
import { WORKSPACES_OFF } from '../core/api.js'
import { env } from '../config/env.js'
import { createSavedHomeRequest } from '../core/agents/lifecycle.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

// The clock a write checks its deadline on, held too (beforeEach holds the deadline's timer); a registry image sync
// stands in for a loaded disk.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))

let root: string, session: RegisteredSession, stopped: StoppedAgentStore, checkpoints: SessionCheckpointStore
let service: PurgeAgentService, target: Omit<PurgeRequest, 'mode'>, now: number
let stop = vi.fn<(id: string, options: StopAgentOptions) => Promise<void>>()
let deleted = vi.fn<(session: RegisteredSession) => void>()
let eraseRecords = vi.fn<(session: RegisteredSession) => Promise<void>>()
let eraseFirst = vi.fn<(session: RegisteredSession) => Promise<void>>()
/** Workspaces as the purge finds them at each call: up, on this module's functions, unless a test takes them down. */
let workspaces: PurgeDeps['worktrees']
let restarting = false
beforeEach(async () => {
  // A write the disk stalls fails by design (the product's 5 s deadline); no case here means it to, so the deadline is
  // held off the host's clock: a loaded runner expired one, #5240.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  // The temp folder as git and the review name it: a runner's TEMP can be 8.3 (RUNNER~1), which JS realpathSync keeps.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'harness-purge-')))
  const codexHome = join(root, 'profile'), cwd = join(root, 'project')
  mkdirSync(join(codexHome, 'sessions'), { recursive: true }); mkdirSync(cwd)
  session = (await registry.openPendingAgent({ engine: 'codex', cwd, codexHome, runtimes: [{ backend: 'tmux', paneId: '%77' }] }))!
  const transcriptPath = join(codexHome, 'sessions', 'selected-session.jsonl')
  writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: {
    id: 'selected-session', cwd, source: 'cli',
  } }) + '\n')
  const bound = await registry.register({ engine: 'codex', sessionId: 'selected-session', tmuxPane: '%77', cwd, codexHome, transcriptPath })
  expect(bound?.entry.agentId).toBe(session.agentId)
  session = registry.byAgent(session.agentId)!
  registry.setLaunch(session.agentId, { state: 'ready' })
  writeFileSync(join(codexHome, 'sessions', 'other.jsonl'), 'another conversation')
  writeFileSync(join(cwd, 'project.txt'), 'project files stay')
  stopped = new StoppedAgentStore(join(root, 'stopped'))
  checkpoints = new SessionCheckpointStore(join(root, 'checkpoints'))
  stop = vi.fn(async (id, options) => {
    expect(options.current?.()).toBe(true)
    stopped.save(registry.byAgent(id)!)
    ;(await removeRegistryAgent(registry, id))
  })
  deleted = vi.fn(); eraseRecords = vi.fn(async () => {}); eraseFirst = vi.fn(async () => {}); now = 1000; restarting = false
  workspaces = () => worktrees.worktreeAnswers(worktrees)
  service = new PurgeAgentService({ live: id => registry.byAgent(id), sessions: () => [...registry.list(), ...stopped.list()],
    worktrees: () => workspaces(), stopped, checkpoints, stop, restarting: () => restarting, deleted, eraseRecords, eraseFirst, now: () => now })
  target = { agentId: session.agentId, sessionId: session.sessionId, createdAt: session.registeredAt }
})
// The native-history reads keep their read-only SQLite handles cached, and Windows does not remove a folder holding an
// open file: close them first, or `rm` fails with EPERM (the Dell run, #4919).
afterEach(async () => {
  for (const row of registry.list()) (await removeRegistryAgent(registry, row.agentId))
  closeSqliteHandles(); rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks()
})
const review = () => service.request({ ...target, mode: 'inspect' })
const remove = (reviewId: unknown) => service.request({ ...target, mode: 'delete', reviewId: String(reviewId) })
const deleteOnce = async () => service.request({ ...target, mode: 'delete', reviewId: String((await review()).reviewId),
  choices: { sessionData: true, worktreeData: false } })
/** What a delete answers when the engine's part could not be proven again: kept, named by the record's path (#4901). */
const unverified = (at: string) => ({ what: 'engine-store', reason: `Codex's conversation is kept: Harness could not verify ${at}.` })

it('says where a harness works is unknown while workspaces do not answer, and asks git nothing itself', async () => {
  workspaces = () => WORKSPACES_OFF
  expect(await service.worktreeRequest({ ...target, mode: 'describe' })).toEqual({ workspace: { kind: 'unavailable', path: session.cwd,
    canDelete: false, reason: 'The working folder could not be verified. Reopen Inspect to try again.' } })
  expect(await service.worktreeRequest({ ...target, mode: 'inspect' }))
    .toEqual({ error: 'WORKTREE_DELETE_REFUSED', stopped: false, detail: expect.stringContaining('The worktree could not be checked.') })
  // Delete's own review offers the session data alone, and says why not the worktree.
  expect(await service.request({ ...target, mode: 'inspect', includeWorktree: true })).toMatchObject({ choices: {
    sessionData: { available: true }, worktreeData: { available: false, reason: expect.stringContaining('did not answer') } } })
  expect(stop).not.toHaveBeenCalled()
})

it('workspace inspection is read-only and binds the selected session identity', async () => {
  expect(await service.worktreeRequest({ ...target, mode: 'describe' })).toMatchObject({ workspace: { kind: 'folder', path: realpathSync(session.cwd!), canDelete: false } })
  expect(await service.worktreeRequest({ ...target, sessionId: 'different', mode: 'describe' })).toHaveProperty('error')
  expect(stop).not.toHaveBeenCalled(); expect(deleted).not.toHaveBeenCalled()
  expect(existsSync(session.transcriptPath!)).toBe(true)
})

describe('selected session and worktree cleanup', () => {
  const choices = (sessionData: boolean, worktreeData: boolean) => ({ sessionData, worktreeData })
  const treeReview = () => ({ path: join(root, 'temporary'), main: session.cwd!, branch: 'feature', head: 'commit',
    bytes: 1e9, dirty: false, changes: [], signature: 'tree-review', dev: '1', ino: '2' })
  it('deletes both real selected stores while keeping the main checkout and committed branch', async () => {
    const main = session.cwd!, tree = join(root, 'real-worktree')
    const git = (...args: string[]) => execFileSync('git', ['-C', main, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' })
    git('init', '--quiet', '-b', 'main'); git('add', '.'); git('commit', '--quiet', '-m', 'main project')
    git('worktree', 'add', '--quiet', '-b', 'feature', tree)
    session.cwd = tree
    const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
    expect(plan).toMatchObject({ choices: { sessionData: { available: true }, worktreeData: { available: true, path: realpathSync(tree) } } })
    expect(await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(true, true), path: realpathSync(tree) })).toMatchObject({ deleted: true, worktreeDeleted: true, sessionDeleted: true })
    expect(existsSync(tree)).toBe(false); expect(existsSync(session.transcriptPath!)).toBe(false)
    expect(existsSync(join(main, 'project.txt'))).toBe(true)
    expect(git('show', 'feature:project.txt')).toBe('project files stay')
  })
  it.each([[true, false], [false, true], [true, true]])('only deletes the selected data: session %s, worktree %s', async (sessionData, worktreeData) => {
    const tree = treeReview()
    vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
    const eraseTree = vi.spyOn(worktrees, 'removeReviewedWorktree').mockImplementation(async () => {
      expect(service.busy(session.agentId)).toBe(true)
      expect(service.blocksFolder(tree.path)).toBe(true)
      expect(stopped.beginResume(session.agentId)).toBeNull()
    })
    const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
    expect(plan).toMatchObject({ choices: { sessionData: { available: true, paths: [realpathSync(session.transcriptPath!)] }, worktreeData: { available: true, path: tree.path } } })
    expect(stop).not.toHaveBeenCalled(); expect(eraseTree).not.toHaveBeenCalled()
    const result = await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(sessionData, worktreeData), path: tree.path })
    expect(result).toMatchObject({ deleted: true, sessionDeleted: sessionData, worktreeDeleted: worktreeData, historyKept: !sessionData })
    expect(stop).toHaveBeenCalledOnce()
    expect(eraseTree).toHaveBeenCalledTimes(worktreeData ? 1 : 0)
    expect(existsSync(session.transcriptPath!)).toBe(!sessionData)
    expect(existsSync(join(session.cwd!, 'project.txt'))).toBe(true)
    expect(stopped.get(session.agentId) !== null).toBe(!sessionData)
  })
  it('refuses unreviewed, protected, empty or dirty selections before stopping', async () => {
    for (const scenario of ['legacy', 'protected', 'empty', 'dirty', 'path']) {
      vi.restoreAllMocks()
      deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) // the restore ends it; this case writes on
      const tree = { ...treeReview(), dirty: scenario === 'dirty', changes: ['?? draft'] }
      vi.spyOn(worktrees, 'inspectWorktree').mockImplementation(async () => {
        if (scenario === 'protected') throw new Error('Main project folder is protected.')
        return tree
      })
      const eraseTree = vi.spyOn(worktrees, 'removeReviewedWorktree')
      const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: scenario !== 'legacy' })
      const result = await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(false, scenario !== 'empty'), path: scenario === 'path' ? '/wrong' : tree.path })
      expect(result).toHaveProperty('error')
      expect(stop).not.toHaveBeenCalled(); expect(eraseTree).not.toHaveBeenCalled()
      expect(existsSync(session.transcriptPath!)).toBe(true)
    }
  })
  // A conversation Harness cannot verify is kept, never offered for erasure; the rest of the session data still is.
  it('can clean a worktree while unverified conversation data is kept', async () => {
    const tree = treeReview()
    vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
    vi.spyOn(worktrees, 'removeReviewedWorktree').mockResolvedValue()
    const originalPath = session.transcriptPath!
    session.transcriptPath = join(root, 'unverified-history')
    const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
    expect(plan).toMatchObject({ choices: { sessionData: { available: true, paths: [] }, worktreeData: { available: true } } })
    expect(await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(false, true), path: tree.path })).toMatchObject({ deleted: true, historyKept: true })
    expect(existsSync(originalPath)).toBe(true)
  })
  // A Delete that keeps the conversation leaves its record, which holds no account: an account removed takes it to System
  // default like any other stopped one (#5895), and it comes back there in that conversation.
  it('keeps the record of one whose conversation is kept, which an account removed moves to System default', async () => {
    const tree = treeReview()
    vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
    vi.spyOn(worktrees, 'removeReviewedWorktree').mockResolvedValue()
    const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
    expect(await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(false, true), path: tree.path })).toMatchObject({ deleted: true, historyKept: true })
    expect(stopped.get(session.agentId)).toMatchObject({ codexHome: session.codexHome, transcriptPath: session.transcriptPath })
    const copy = join(root, 'default', 'sessions', 'selected-session.jsonl')
    mkdirSync(dirname(copy), { recursive: true }); writeFileSync(copy, readFileSync(session.transcriptPath!))
    const toDefault = createSavedHomeRequest({ live: (id) => registry.byAgent(id), stopped, standard: async () => join(root, 'default') })
    expect(await toDefault({ agentId: session.agentId, home: session.codexHome })).toEqual({ ok: true })
    expect(stopped.get(session.agentId)).toMatchObject({ codexHome: null, transcriptPath: copy })
  })
  // A worktree's removal is git's, in the workspaces service: asked again before the stop, the harness's first step that
  // cannot be undone, so a delete it cannot finish leaves the harness running and every file where it was.
  it.each(['workspaces down', 'the worktree changed'])('refuses a delete before the stop when %s since the review', async (since) => {
    const tree = treeReview()
    const inspect = vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
    const eraseTree = vi.spyOn(worktrees, 'removeReviewedWorktree').mockResolvedValue()
    for (const sessionData of [true, false]) {
      const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
      const alone = await service.worktreeRequest({ ...target, mode: 'inspect' })
      if (since === 'workspaces down') workspaces = () => WORKSPACES_OFF
      else inspect.mockResolvedValue({ ...tree, signature: 'changed-since' })
      const both = await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(sessionData, true), path: tree.path })
      const worktree = await service.worktreeRequest({ ...target, mode: 'delete', reviewId: String(alone.reviewId), path: tree.path })
      const why = since === 'workspaces down' ? 'did not answer' : 'changed. Review it again'
      expect(both).toMatchObject({ error: 'DELETE_REFUSED', stopped: false, worktreeDeleted: false, sessionDeleted: false, detail: expect.stringContaining(why) })
      expect(worktree).toEqual({ error: 'WORKTREE_DELETE_REFUSED', stopped: false, detail: expect.stringContaining(why) })
      expect(stop).not.toHaveBeenCalled(); expect(eraseTree).not.toHaveBeenCalled(); expect(deleted).not.toHaveBeenCalled()
      expect(registry.byAgent(session.agentId)).toBeDefined()
      expect(existsSync(session.transcriptPath!)).toBe(true)
      workspaces = () => worktrees.worktreeAnswers(worktrees); inspect.mockResolvedValue(tree)
    }
  })
  it('keeps a transcript replaced during the worktree removal untouched, and still deletes the harness', async () => {
    const tree = treeReview()
    vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
    const reviewed = readFileSync(session.transcriptPath!, 'utf8')
    const eraseTree = vi.spyOn(worktrees, 'removeReviewedWorktree').mockImplementation(async () => {
      renameSync(session.transcriptPath!, session.transcriptPath! + '.old')
      writeFileSync(session.transcriptPath!, 'replacement must stay')
    })
    const plan = await service.request({ ...target, mode: 'inspect', includeWorktree: true })
    const result = await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId), choices: choices(true, true), path: tree.path })
    expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, worktreeDeleted: true, kept: [unverified(session.transcriptPath!)] })
    expect(readFileSync(session.transcriptPath!, 'utf8')).toBe('replacement must stay')
    expect(readFileSync(session.transcriptPath! + '.old', 'utf8')).toBe(reviewed)
    expect(stop).toHaveBeenCalledOnce(); expect(eraseTree).toHaveBeenCalledOnce(); expect(deleted).toHaveBeenCalledOnce()
    expect(stopped.get(session.agentId)).toBeNull()
  })
})

it('previews without stopping, then deletes only reviewed history and checkpoints', async () => {
  await checkpoints.save(session, { screen: 'saved terminal' })
  const files = checkpoints.deletionFiles(session)
  const plan = await review()
  expect(plan.sessionBytes).toBe(await sessionDataBytes(session, checkpoints))
  expect(plan.sessionBytes).toBeGreaterThan(0)
  expect(stop).not.toHaveBeenCalled()
  expect(await remove(plan.reviewId)).toMatchObject({ deleted: true, workspaceKept: true })
  expect(existsSync(session.transcriptPath!)).toBe(false)
  expect(files.every(path => !existsSync(path))).toBe(true)
  expect(existsSync(join(session.codexHome!, 'sessions', 'other.jsonl'))).toBe(true)
  expect(existsSync(join(session.cwd!, 'project.txt'))).toBe(true)
  expect(stopped.get(session.agentId)).toBeNull()
  expect(deleted).toHaveBeenCalledOnce()
  expect(await remove(plan.reviewId)).toHaveProperty('error')
  expect(stop).toHaveBeenCalledOnce()
})
// The size is asked for every harness each minute, and the folder keeps a checkpoint of each one ever closed.
it('sizes a harness by its own checkpoint alone, and reads no other', async () => {
  const another = { ...session, agentId: 'another-agent' }
  await checkpoints.save(another)
  await checkpoints.save(session)
  const { sessionBytes } = await review(), manifest = (s: RegisteredSession) => checkpoints.deletionFiles(s).at(-1)
  const own = manifest(session), others = manifest(another), read = vi.spyOn(secureState, 'readPrivateStateFile')
  expect(await sessionDataBytes(session, new SessionCheckpointStore(join(root, 'checkpoints')))).toBe(sessionBytes)
  const paths = read.mock.calls.map(([path]) => path)
  expect(paths).toContain(own)
  expect(paths).not.toContain(others)
})

describe('every record of a harness', () => {
  const KEPT = { what: 'engine-store', reason: "OpenClaw's store is kept: delete its session with OpenClaw." }

  it('an OpenClaw harness is deleted: what Harness keeps goes, its store is kept and said', async () => {
    Object.assign(session, { engine: 'openclaw', sessionId: 'agent:main:harness-1', transcriptPath: null, codexHome: null })
    target.sessionId = session.sessionId
    expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept: KEPT })
    expect(await deleteOnce()).toMatchObject({ deleted: true, sessionDeleted: true, historyKept: false, kept: [KEPT] })
    expect(eraseRecords).toHaveBeenCalledWith(expect.objectContaining({ agentId: session.agentId }))
    expect(deleted).toHaveBeenCalledOnce()
    expect(eraseRecords.mock.invocationCallOrder[0]).toBeLessThan(deleted.mock.invocationCallOrder[0]!)
    expect(stopped.get(session.agentId)).toBeNull()
  })

  // A file engine whose record names no transcript (a Pi harness, #4901): Harness cannot tell which file is its
  // conversation, so nothing of the engine is erased, and the harness still leaves Harness.
  it('a Pi record with no transcript path: deleted, kept names Pi', async () => {
    Object.assign(session, { engine: 'pi', transcriptPath: null, codexHome: null })
    const kept = { what: 'engine-store', reason: "Pi's conversation is kept: Harness does not know its file. Delete it in Pi." }
    expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept })
    expect(await deleteOnce()).toMatchObject({ deleted: true, sessionDeleted: true, kept: [kept] })
    expect(eraseRecords).toHaveBeenCalledOnce(); expect(deleted).toHaveBeenCalledOnce()
    expect(stopped.get(session.agentId)).toBeNull()
  })

  it('a harness whose engine\'s history Harness erases keeps nothing', async () => {
    const result = await deleteOnce()
    expect(result).toMatchObject({ deleted: true, sessionDeleted: true, historyKept: false })
    expect(result).not.toHaveProperty('kept')
    expect(existsSync(session.transcriptPath!)).toBe(false)
  })

  it('erases the checkpoints saved under every session key the harness had', async () => {
    session.earlierSessionIds = ['earlier-session']
    const saved = (s: RegisteredSession) => join(root, `${s.sessionId}.checkpoint`)
    const files = vi.spyOn(checkpoints, 'deletionFiles').mockImplementation(s => [saved(s)])
    for (const key of ['selected-session', 'earlier-session']) writeFileSync(join(root, `${key}.checkpoint`), `screen of ${key}`)
    const plan = await review()
    expect(plan.sessionPaths).toEqual(expect.arrayContaining(['selected-session', 'earlier-session'].map(key => realpathSync(join(root, `${key}.checkpoint`)))))
    expect(await service.request({ ...target, mode: 'delete', reviewId: String(plan.reviewId) })).toMatchObject({ deleted: true, sessionDeleted: true })
    expect(files.mock.calls.map(([s]) => s.sessionId)).toEqual(['selected-session', 'earlier-session', 'selected-session', 'earlier-session'])
    expect(files.mock.calls.every(([s]) => s.agentId === session.agentId && s.engine === 'codex')).toBe(true)
    expect(existsSync(join(root, 'selected-session.checkpoint'))).toBe(false)
    expect(existsSync(join(root, 'earlier-session.checkpoint'))).toBe(false)
  })

  // What another process keeps of the harness (its told lines, the agent cleanup's) is erased before anything here:
  // that process may be down, and a refusal after the conversation had gone left a harness that would not delete.
  it('erases what another process keeps first, and refused there deletes nothing; asked again, it finishes', async () => {
    eraseFirst.mockRejectedValueOnce(new Error('Harness could not erase what this harness was told, so nothing was deleted.'))
    const refused = await deleteOnce()
    expect(refused).toMatchObject({ error: 'DELETE_REFUSED', sessionDeleted: false, worktreeDeleted: false, stopped: true })
    expect(String(refused.detail)).toBe('Harness could not erase what this harness was told, so nothing was deleted. The harness is stopped; refresh before trying again.')
    // The conversation is still there, and so is everything else of it.
    expect(existsSync(session.transcriptPath!)).toBe(true)
    expect(eraseRecords).not.toHaveBeenCalled()
    expect(deleted).not.toHaveBeenCalled()
    expect(stopped.get(session.agentId)).not.toBeNull()
    expect(await deleteOnce()).toMatchObject({ deleted: true, sessionDeleted: true })
    expect(eraseFirst).toHaveBeenCalledTimes(2)
    expect(eraseFirst).toHaveBeenLastCalledWith(expect.objectContaining({ agentId: session.agentId }))
    expect(existsSync(session.transcriptPath!)).toBe(false)
    expect(eraseFirst.mock.invocationCallOrder[1]).toBeLessThan(eraseRecords.mock.invocationCallOrder[0]!)
    expect(deleted).toHaveBeenCalledOnce()
  })

  it('is refused, and says why, when its other records cannot be erased; asked again, it finishes', async () => {
    eraseRecords.mockRejectedValueOnce(new Error('The agent ledger is busy. Try again.'))
    const refused = await deleteOnce()
    expect(refused).toMatchObject({ error: 'DELETE_REFUSED', sessionDeleted: false })
    expect(String(refused.detail)).toContain('The agent ledger is busy. Try again.')
    expect(deleted).not.toHaveBeenCalled()
    expect(stopped.get(session.agentId)).not.toBeNull()
    expect(await deleteOnce()).toMatchObject({ deleted: true, sessionDeleted: true })
    expect(eraseRecords).toHaveBeenCalledTimes(2)
    expect(deleted).toHaveBeenCalledOnce()
    expect(stopped.get(session.agentId)).toBeNull()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('says in plain words a launch request it could not erase, never the receipt\'s code', async () => {
    eraseRecords.mockRejectedValueOnce(new AgentCreationReceiptError('CREATION_STORAGE_FAILED'))
    const refused = await deleteOnce()
    expect(refused).toMatchObject({ error: 'DELETE_REFUSED', sessionDeleted: false })
    expect(String(refused.detail)).toMatch(/^Harness could not erase this harness's saved launch request\. Try deleting it again\./)
    expect(String(refused.detail)).not.toContain('CREATION_STORAGE_FAILED')
    // A folder this account may not use: what its owner does about it, too.
    eraseRecords.mockRejectedValueOnce(new AgentCreationReceiptError('CREATION_STORAGE_FAILED', 'The creation folder ~/x is not usable by this account (permissions).'))
    expect(String((await deleteOnce()).detail)).toContain("saved launch request. The creation folder ~/x is not usable by this account (permissions). Try deleting it again.")
  })
})

it('rejects an absent, expired, rotated or replaced review before stopping', async () => {
  expect(await remove('never-reviewed')).toHaveProperty('error')
  const expired = await review(); now += 120_001
  expect(await remove(expired.reviewId)).toHaveProperty('error')
  const rotated = await review(); session.sessionId = 'replacement'
  expect(await remove(rotated.reviewId)).toHaveProperty('error')
  session.sessionId = target.sessionId!
  const replaced = await review(); session.cwd = root
  expect(await remove(replaced.reviewId)).toHaveProperty('error')
  expect(stop).not.toHaveBeenCalled()
  expect(existsSync(session.transcriptPath!)).toBe(true)
})
it('keeps history if stopping fails, or the file was replaced', async () => {
  const plan = await review()
  stop.mockRejectedValueOnce(new Error('process still alive'))
  expect(await remove(plan.reviewId)).toHaveProperty('error')
  expect(existsSync(session.transcriptPath!)).toBe(true)
  expect(deleted).not.toHaveBeenCalled()
  // A file replaced after the review is kept untouched, and the harness still leaves Harness (Ken, 2026-12-08, #4901).
  const changed = await review()
  const reviewed = readFileSync(session.transcriptPath!, 'utf8')
  renameSync(session.transcriptPath!, session.transcriptPath! + '.old')
  writeFileSync(session.transcriptPath!, 'different file')
  const result = await remove(changed.reviewId)
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified(session.transcriptPath!)] })
  expect(readFileSync(session.transcriptPath!, 'utf8')).toBe('different file')
  expect(readFileSync(session.transcriptPath! + '.old', 'utf8')).toBe(reviewed)
  expect(deleted).toHaveBeenCalledOnce(); expect(stopped.get(session.agentId)).toBeNull()
})
const SHARED = { what: 'engine-store', reason: "Codex's conversation is kept: another harness uses it." }
// Two harnesses on one conversation (a resume in another pane): the delete takes this one out of Harness and leaves
// the conversation, and the recaps, saved names and search entries under its key, to the other (#4901).
it("two harnesses on one conversation: deleting one keeps it and the other's records", async () => {
  stopped.save({ ...session, agentId: 'other-agent' })
  const result = await deleteOnce()
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [SHARED] })
  expect(readFileSync(session.transcriptPath!, 'utf8')).toContain('selected-session')
  expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: session.agentId }), [])
  expect(stopped.get(session.agentId)).toBeNull(); expect(stopped.get('other-agent')).not.toBeNull()
})
it.each([
  ['its own', { sessionId: 'earlier-session' }, true, ['selected-session']],
  ['one it moved off', { sessionId: 'other-session', earlierSessionIds: ['selected-session'] }, false, ['earlier-session']],
])('a conversation another harness has as %s is not forgotten here', async (_, other, erased, forgotten) => {
  stopped.save({ ...session, agentId: 'other-agent', ...other })
  session.earlierSessionIds = ['earlier-session']
  const result = await deleteOnce()
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true })
  expect(result.kept).toEqual(erased ? undefined : [SHARED])
  expect(existsSync(session.transcriptPath!)).toBe(!erased)
  expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: session.agentId }), forgotten)
})
describe("keeps a symlinked, hard-linked or foreign-named transcript untouched, and still refuses the monitor's harness", () => {
  it.each(['symlinked', 'hard-linked', 'foreign-named'])('a %s transcript is kept, and the harness deleted', async kind => {
    const original = session.transcriptPath!, other = join(session.codexHome!, 'sessions', 'other.jsonl')
    if (kind !== 'foreign-named') renameSync(original, original + '.old')
    if (kind === 'symlinked') symlinkSync(original + '.old', original)
    if (kind === 'hard-linked') linkSync(original + '.old', original)
    if (kind === 'foreign-named') session.transcriptPath = other
    const files = [original, other, ...(kind === 'foreign-named' ? [] : [original + '.old'])]
    const before = files.map(at => readFileSync(at, 'utf8'))
    const result = await deleteOnce()
    expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified(session.transcriptPath!)] })
    expect(files.map(at => readFileSync(at, 'utf8'))).toEqual(before)
    expect(deleted).toHaveBeenCalledOnce(); expect(stopped.get(session.agentId)).toBeNull()
  })
  it("the monitor's harness is refused before it is stopped", async () => {
    session.dsh = 'autonomous/harness-monitor'
    expect(await review()).toMatchObject({ error: 'DELETE_REFUSED' })
    expect(stop).not.toHaveBeenCalled(); expect(existsSync(session.transcriptPath!)).toBe(true)
  })
})
// Ken's refusals (2026-12-08): nothing deleted, the transcript and the harness's record where they were.
it.each(['still running', 'restarting', 'being resumed', 'being deleted', "the monitor's"])('refuses, with nothing deleted, a harness %s', async kind => {
  const plan = await review()
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const original = stop.getMockImplementation()!
  let release = () => {}, first: Promise<Record<string, unknown>> | undefined, reservation: string | null = null
  if (kind === 'still running') stop.mockImplementationOnce(async () => {})
  if (kind === 'restarting') restarting = true
  if (kind === 'being resumed') reservation = stopped.beginResume(session.agentId)
  if (kind === "the monitor's") session.dsh = 'autonomous/harness-monitor'
  if (kind === 'being deleted') {
    const held = new Promise<void>(resolve => { release = resolve })
    stop.mockImplementationOnce(async (id, options) => { await held; return original(id, options) })
    first = remove(plan.reviewId)
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
  }
  const refused = await remove(plan.reviewId)
  expect(refused).toMatchObject({ error: kind === 'being deleted' ? 'DELETE_IN_PROGRESS' : 'DELETE_REFUSED' })
  expect(readFileSync(session.transcriptPath!, 'utf8')).toContain('selected-session')
  expect(registry.byAgent(session.agentId) ?? stopped.get(session.agentId)).toBeTruthy()
  expect(eraseFirst).not.toHaveBeenCalled(); expect(eraseRecords).not.toHaveBeenCalled(); expect(deleted).not.toHaveBeenCalled()
  if (reservation) stopped.finishResume(session.agentId, reservation)
  release()
  if (first) expect(await first).toMatchObject({ deleted: true })
})
it('logs a kept conversation by its engine and its failure\'s kind, never its path', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const plan = await review()
  writeFileSync(session.transcriptPath!, 'different file')
  expect(await remove(plan.reviewId)).toMatchObject({ deleted: true, kept: [unverified(session.transcriptPath!)] })
  const lines = warn.mock.calls.map(args => args.map(String).join(' '))
  expect(lines.filter(line => line.startsWith('[purge] codex conversation kept · '))).toHaveLength(1)
  expect(lines.filter(line => line.includes(root) || line.includes('selected-session'))).toEqual([])
})
// A lamp's run teardown deletes its harness while an OpenClaw --local run still reads "starting local runtime": the
// launch is stopped, as a close stops it, and erased; refused only while it cannot be stopped yet, and said so.
describe('a harness still starting', () => {
  beforeEach(() => {
    Object.assign(session, { launch: { state: 'starting' }, sessionId: '', transcriptPath: null, processIdentity: null })
    target.sessionId = null
  })

  it('is stopped and erased, its engine found between the review and the delete', async () => {
    const plan = await review()
    expect(plan.reviewId).toEqual(expect.any(String))
    session.processIdentity = { pid: 4242, startMarker: 'Thu Nov 12 10:00:00 2026', executable: 'codex' }
    expect(await remove(plan.reviewId)).toMatchObject({ deleted: true, sessionDeleted: true })
    expect(stop).toHaveBeenCalledOnce()
    expect(eraseRecords).toHaveBeenCalledOnce()
    // No conversation yet: no key to forget.
    expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: session.agentId }), [])
    expect(stopped.get(session.agentId)).toBeNull()
  })

  it('that cannot be stopped yet is refused in plain words, nothing deleted', async () => {
    const plan = await review()
    stop.mockRejectedValueOnce(new IdentityReadUnavailable('the native control descriptor type is unavailable'))
    const refused = await remove(plan.reviewId)
    expect(refused).toMatchObject({ error: 'DELETE_REFUSED', stopped: false, sessionDeleted: false })
    expect(refused.detail).toBe('This harness is still starting. Try again in a moment.')
    expect(eraseRecords).not.toHaveBeenCalled()
    expect(deleted).not.toHaveBeenCalled()
    expect(registry.byAgent(session.agentId)).toBeDefined()
  })
})

it('can explicitly review remaining checkpoints after an interrupted partial deletion', async () => {
  await checkpoints.save(session, { screen: 'keep until confirmed' })
  stopped.save(session); (await removeRegistryAgent(registry, session.agentId))
  rmSync(session.transcriptPath!)
  const plan = await review()
  expect(plan.reviewId).toBeTypeOf('string')
  expect(await remove(plan.reviewId)).toMatchObject({ deleted: true })
  expect(stop).not.toHaveBeenCalled()
  expect(checkpoints.deletionFiles(session)).toEqual([])
})
it('binds worktree deletion to the reviewed path and dirty consent, blocking concurrent lifecycle work', async () => {
  const path = join(root, 'temporary')
  const inspect = vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue({ path, main: session.cwd!, branch: 'feature', head: 'commit', bytes: 1e9, dirty: true, changes: ['?? draft'], signature: 'review', dev: '1', ino: '2' })
  const erase = vi.spyOn(worktrees, 'removeReviewedWorktree').mockImplementation(async () => {
    expect(service.busy(session.agentId)).toBe(true)
    expect(service.blocksFolder(join(path, 'src'))).toBe(true)
    expect(stopped.beginResume(session.agentId)).toBeNull()
  })
  const plan = await service.worktreeRequest({ ...target, mode: 'inspect' })
  expect(stop).not.toHaveBeenCalled()
  expect(await service.worktreeRequest({ ...target, mode: 'delete', reviewId: String(plan.reviewId), path: session.cwd!, discardChanges: true })).toHaveProperty('error')
  const next = await service.worktreeRequest({ ...target, mode: 'inspect' })
  expect(await service.worktreeRequest({ ...target, mode: 'delete', reviewId: String(next.reviewId), path })).toHaveProperty('error')
  expect(stop).not.toHaveBeenCalled()
  const final = await service.worktreeRequest({ ...target, mode: 'inspect' })
  expect(await service.worktreeRequest({ ...target, mode: 'delete', reviewId: String(final.reviewId), path, discardChanges: true })).toMatchObject({ deleted: true, historyKept: true, branchKept: true })
  expect(erase).toHaveBeenCalledOnce()
  expect(existsSync(session.transcriptPath!)).toBe(true)
  expect(stopped.get(session.agentId)).not.toBeNull()
  expect(service.busy(session.agentId)).toBe(false)
  expect(service.blocksFolder(path)).toBe(false)
  expect(deleted).not.toHaveBeenCalled()
  inspect.mockRestore(); erase.mockRestore()
})

describe('shared native databases', () => {
  /** Write transactions committed to a store so far: SQLite's file change counter, the header's 4 big-endian bytes at
   * offset 24. Every commit flushes the disk, which one stalled Windows runner paid 29 times in one fixture (#5244).
   * The counter rises once per commit only in rollback-journal mode (WAL leaves it to checkpoints); these stores run
   * SQLite's default, `delete`, as checked here. */
  const commits = (db: DatabaseLike, path: string) => {
    expect(db.prepare('PRAGMA journal_mode').all()).toEqual([{ journal_mode: 'delete' }])
    return readFileSync(path).readUInt32BE(24)
  }
  const dbFixture = () => {
    const home = join(root, 'hermes'); mkdirSync(home)
    const Database = builtinSqlite()!
    const db = new Database(join(home, 'state.db'), { readOnly: false })
    // One commit: each one flushes the disk (#5244).
    db.exec("BEGIN; CREATE TABLE sessions(id TEXT PRIMARY KEY, parent_session_id TEXT); CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT REFERENCES sessions(id), content TEXT); INSERT INTO sessions VALUES ('selected-session', NULL), ('keep', NULL); INSERT INTO messages VALUES (1, 'selected-session', 'remove'), (2, 'keep', 'retained'); COMMIT;")
    Object.assign(session, { engine: 'hermes', hermesHome: home, transcriptPath: null })
    return db
  }
  it('deletes only one conversation atomically, retaining the shared database and other sessions', async () => {
    const db = dbFixture()
    try {
      const path = join(session.hermesHome!, 'state.db')
      expect(commits(db, path)).toBe(1)
      const history = await inspectNativeHistory(session)
      expect(history.bytes).toBeGreaterThan(0)
      await eraseNativeHistory(history)
      expect(commits(db, path)).toBe(2)
      expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'keep' }])
      expect(db.prepare('SELECT content FROM messages').all()).toEqual([{ content: 'retained' }])
      expect(existsSync(join(session.hermesHome!, 'state.db'))).toBe(true)
    } finally { db.close() }
  })
  it('keeps a conversation others depend on or refer to, and refuses a new dependency or changed schema at the erase without partial deletion', async () => {
    const db = dbFixture()
    try {
      const history = await inspectNativeHistory(session)
      db.exec("INSERT INTO sessions VALUES ('child', 'selected-session')")
      await expect(eraseNativeHistory(history)).rejects.toThrow()
      expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept: { what: 'engine-store',
        reason: "Hermes's conversation is kept: other Hermes conversations depend on it. Delete it in Hermes." } })
      expect(db.prepare('SELECT id FROM messages').all()).toHaveLength(2)
      db.exec("DELETE FROM sessions WHERE id='child'")
      const next = await inspectNativeHistory(session)
      db.exec('CREATE TABLE added(id TEXT REFERENCES sessions(id) ON DELETE CASCADE)')
      await expect(eraseNativeHistory(next)).rejects.toThrow()
      expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept: { what: 'engine-store',
        reason: "Hermes's conversation is kept: other Hermes data refers to it. Delete it in Hermes." } })
      expect(db.prepare('SELECT id FROM sessions').all()).toHaveLength(2)
    } finally { db.close() }
  })

  // A dependency made after the review fails the erase's guard, which rolls back the whole transaction: the store is
  // kept as it is, and the harness still leaves Harness (Ken, 2026-12-08, #4901).
  it('a store changed between review and delete keeps every row', async () => {
    const db = dbFixture()
    try {
      const plan = await review()
      expect(plan, String(plan.detail)).toHaveProperty('reviewId')
      db.exec("INSERT INTO sessions VALUES ('child', 'selected-session')")
      const rows = () => [db.prepare('SELECT * FROM sessions').all(), db.prepare('SELECT * FROM messages').all()]
      const before = rows()
      const result = await remove(plan.reviewId)
      expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, sharedStore: false,
        kept: [{ what: 'engine-store', reason: "Hermes's conversation is kept: Harness could not verify it. Delete it in Hermes." }] })
      expect(rows()).toEqual(before)
      expect(deleted).toHaveBeenCalledOnce(); expect(stopped.get(session.agentId)).toBeNull()
    } finally { db.close() }
  })

  // OpenCode 2.2.6's tables that name a conversation (MSI, 2026-11-19), trimmed to their keys: every delete of one was
  // refused as "Other engine data" while only session_message was known.
  const opencode2Fixture = () => {
    const data = join(root, 'opencode'); mkdirSync(data)
    const was = env.OPENCODE_DATA_DIR
    ;(env as { OPENCODE_DATA_DIR: string }).OPENCODE_DATA_DIR = data
    const Database = builtinSqlite()!
    const db = new Database(join(data, 'opencode.db'), { readOnly: false })
    const cascade = "REFERENCES session_v2(id) ON DELETE CASCADE"
    // One commit, not 29: each one flushes the disk, and a stalled Windows runner took 47 s over them (#5244).
    db.exec(`BEGIN; CREATE TABLE project(id TEXT PRIMARY KEY);
      CREATE TABLE session(id TEXT PRIMARY KEY);
      CREATE TABLE session_v2(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE, parent_id TEXT, fork_session_id TEXT);
      CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL ${cascade}, data TEXT);
      CREATE TABLE session_part(message_id TEXT NOT NULL REFERENCES session_message(id) ON DELETE CASCADE, session_id TEXT NOT NULL ${cascade}, ordinal INTEGER, data TEXT, PRIMARY KEY(message_id, ordinal));
      CREATE TABLE blob(hash TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE blob_ref(session_id TEXT NOT NULL ${cascade}, message_id TEXT NOT NULL, hash TEXT NOT NULL REFERENCES blob(hash) ON DELETE CASCADE, PRIMARY KEY(session_id, message_id, hash));
      CREATE TABLE instruction_entry(session_id TEXT NOT NULL ${cascade}, key TEXT, PRIMARY KEY(session_id, key));
      CREATE TABLE instruction_state(session_id TEXT PRIMARY KEY ${cascade});
      CREATE TABLE session_inbox(id TEXT PRIMARY KEY, session_id TEXT NOT NULL ${cascade});
      CREATE TABLE schedule(id TEXT PRIMARY KEY, session_id TEXT ${cascade});
      INSERT INTO project VALUES ('p'); INSERT INTO blob VALUES ('h', x'00');`)
    for (const id of ['selected-session', 'keep']) db.exec(`INSERT INTO session_v2 VALUES ('${id}', 'p', NULL, NULL);
      INSERT INTO session_message VALUES ('${id}-m', '${id}', 'said');
      INSERT INTO session_part VALUES ('${id}-m', '${id}', 0, 'part');
      INSERT INTO blob_ref VALUES ('${id}', '${id}-m', 'h');
      INSERT INTO instruction_entry VALUES ('${id}', 'k'); INSERT INTO instruction_state VALUES ('${id}');
      INSERT INTO session_inbox VALUES ('${id}-i', '${id}'); INSERT INTO schedule VALUES ('${id}-s', '${id}');`)
    db.exec('COMMIT')
    Object.assign(session, { engine: 'opencode', transcriptPath: null })
    return { db, restore: () => { db.close(); (env as { OPENCODE_DATA_DIR: string }).OPENCODE_DATA_DIR = was } }
  }
  const opencode2Tables = ['session_v2', 'session_message', 'session_part', 'blob_ref', 'instruction_entry', 'instruction_state', 'session_inbox', 'schedule']

  it('deletes an OpenCode 2 conversation with everything that names it, keeping the others and the shared blobs', async () => {
    const { db, restore } = opencode2Fixture()
    try {
      // The fixture is one commit, and the erase is one more: one transaction, whatever it deletes.
      const path = join(env.OPENCODE_DATA_DIR, 'opencode.db')
      expect(commits(db, path)).toBe(1)
      await eraseNativeHistory(await inspectNativeHistory(session))
      expect(commits(db, path)).toBe(2)
      for (const table of opencode2Tables) {
        const column = table === 'session_v2' ? 'id' : 'session_id'
        expect(db.prepare(`SELECT ${column} AS id FROM ${table}`).all(), table).toEqual([{ id: 'keep' }])
      }
      expect(db.prepare('SELECT hash FROM blob').all()).toEqual([{ hash: 'h' }])
    } finally { restore() }
  })

  const REFS = { what: 'engine-store', reason: "OpenCode's conversation is kept: other OpenCode data refers to it. Delete it in OpenCode." }
  const DEPENDENTS = { what: 'engine-store', reason: "OpenCode's conversation is kept: other OpenCode conversations depend on it. Delete it in OpenCode." }
  it('keeps an OpenCode 2 conversation another was forked from, or a table it does not know refers to', async () => {
    const { db, restore } = opencode2Fixture()
    try {
      db.exec("INSERT INTO session_v2 VALUES ('fork', 'p', NULL, 'selected-session')")
      expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept: DEPENDENTS })
      db.exec("DELETE FROM session_v2 WHERE id = 'fork'")
      db.exec('CREATE TABLE added(session_id TEXT REFERENCES session_v2(id) ON DELETE CASCADE)')
      expect(await inspectNativeHistory(session)).toEqual({ bytes: 0, kept: REFS })
      for (const table of opencode2Tables) expect(db.prepare(`SELECT 1 FROM ${table}`).all(), table).toHaveLength(2)
    } finally { restore() }
  })

  // A store with data Harness does not know referring to the session (#4901: 7 OpenCode harnesses refused): the
  // harness is still deleted from Harness, and not one row of the engine's store changes.
  describe('an OpenCode store Harness cannot safely erase from: the harness is deleted, no row changes, kept names OpenCode', () => {
    const rows = (db: { prepare(sql: string): { all(): unknown[] } }) =>
      Object.fromEntries(['project', 'blob', ...opencode2Tables].map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()]))
    it.each([
      ['other data refers to it', 'CREATE TABLE added(session_id TEXT REFERENCES session_v2(id) ON DELETE CASCADE)', REFS],
      ['a trigger on its tables', 'CREATE TRIGGER t AFTER DELETE ON session_message BEGIN SELECT 1; END', REFS],
      ['a session that depends on it', "INSERT INTO session_v2 VALUES ('fork', 'p', NULL, 'selected-session')", DEPENDENTS],
    ])('%s', async (_, sql, kept) => {
      const { db, restore } = opencode2Fixture()
      try {
        db.exec(sql)
        const before = rows(db)
        expect(await deleteOnce()).toMatchObject({ deleted: true, sessionDeleted: true, kept: [kept] })
        expect(rows(db)).toEqual(before)
        expect(eraseRecords).toHaveBeenCalledOnce(); expect(deleted).toHaveBeenCalledOnce()
        expect(stopped.get(session.agentId)).toBeNull()
      } finally { restore() }
    })
  })
})
