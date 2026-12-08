import * as fs from 'node:fs'
import * as promises from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LARGE_INO, withIno } from '../testing/largeFileId.js'
import type { RegisteredSession } from './registry.js'
import type { PurgeDeps } from './purgeAgentService.js'

vi.mock('node:fs', async original => ({ ...await original<object>() }))
vi.mock('node:fs/promises', async original => ({ ...await original<object>() }))
let root: string, cwd: string, path: string, catalog: string, row: RegisteredSession
const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const codex = (id = ID) => JSON.stringify({ type: 'session_meta', payload: { id, cwd, source: 'cli' } }) + '\n'
const write = (file: string, text: string) => { fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o600 }) }
beforeEach(() => {
  // The temp folder as git and the review name it: a runner's TEMP can be 8.3 (RUNNER~1), which JS realpathSync keeps.
  root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'native-history-deletion-'))); cwd = join(root, 'project')
  for (const key of ['HOME', 'ADAPTER_DATA_DIR', 'ADAPTER_RUNTIME_DIR', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PI_HOME', 'AGY_HOME',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) {
    vi.stubEnv(key, join(root, key)); fs.mkdirSync(join(root, key), { recursive: true, mode: 0o700 })
  }
  vi.stubEnv('USERPROFILE', join(root, 'HOME'))
  vi.stubEnv('TZ', 'UTC'); fs.mkdirSync(cwd)
  catalog = join(root, 'ADAPTER_DATA_DIR', 'engine-homes.json'); write(catalog, '{}')
  path = join(root, 'CODEX_HOME', 'sessions', `${ID}.jsonl`); write(path, codex())
  row = { agentId: 'selected', sessionId: ID, engine: 'codex', cwd, transcriptPath: path, registeredAt: 1000,
    boundAt: 1000, codexHome: null, hermesHome: null, processIdentity: null, runtimes: [] } as unknown as RegisteredSession
  vi.resetModules()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); fs.rmSync(root, { recursive: true, force: true }) })

async function setup(over: Partial<PurgeDeps> = {}, rows = [row]) {
  const { PurgeAgentService } = await import('./purgeAgentService.js')
  // The worktree's answers on the module a test spies on, as workspaces give them (lib/worktreeDeletion.ts).
  const deletion = await import('./worktreeDeletion.js')
  const live = new Map(rows.map(entry => [entry.agentId, entry])), saved = new Map<string, RegisteredSession>()
  const deleted = vi.fn(), stop = vi.fn(async (id: string) => { saved.set(id, live.get(id)!); live.delete(id) })
  const service = new PurgeAgentService({ live: (id: string) => live.get(id), sessions: () => [...live.values(), ...saved.values()],
    stopped: { get: (id: string) => saved.get(id) ?? null, beginResume: () => 'fixture-reservation',
      finishResume: () => {}, remove: (id: string) => saved.delete(id) },
    checkpoints: { deletionFiles: () => [] }, stop, restarting: () => false, deleted,
    worktrees: () => deletion.worktreeAnswers(deletion), ...over,
  } as unknown as PurgeDeps)
  const request = { agentId: row.agentId, sessionId: row.sessionId, createdAt: row.registeredAt }
  return { service, live, saved, stop, deleted, request }
}

it('cannot lend the reviewed inode to a pathname redirected only during realpath', async () => {
  // A turn of 2 KB: NTFS keeps a file under about 700 bytes inside its MFT record, with no cluster of its own, so
  // erasing a smaller one frees 0 bytes there (Dell run, #4919).
  write(path, codex() + JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'A later turn. '.repeat(150) } }) + '\n')
  const { inspectNativeHistory, eraseNativeHistory } = await import('./purgeAgentService.js')
  const history = await inspectNativeHistory(row), other = join(root, 'unreviewed', basename(path))
  write(other, codex())
  const realpath = fs.realpathSync
  vi.spyOn(fs, 'realpathSync').mockImplementation(((input: fs.PathLike, ...options: unknown[]) => {
    if (String(input) !== path) return Reflect.apply(realpath, fs, [input, ...options])
    fs.renameSync(dirname(path), dirname(path) + '.original'); fs.symlinkSync(dirname(other), dirname(path))
    try { return Reflect.apply(realpath, fs, [input, ...options]) }
    finally { fs.unlinkSync(dirname(path)); fs.renameSync(dirname(path) + '.original', dirname(path)) }
  }) as typeof fs.realpathSync)
  await expect(eraseNativeHistory(history)).resolves.toBeGreaterThan(0)
  expect(fs.existsSync(other)).toBe(true)
  expect(fs.readFileSync(other, 'utf8')).toBe(codex()); expect(fs.existsSync(path)).toBe(false)
})

/** A stopped Claude Code harness whose transcript and its project folder are gone (#4901); its transcript's path. */
async function goneClaude(over: Partial<PurgeDeps> = {}) {
  const projects = join(root, 'CLAUDE_CONFIG_DIR', 'projects')
  vi.stubEnv('CLAUDE_PROJECTS_DIR', projects); fs.mkdirSync(projects, { mode: 0o700 })
  Object.assign(row, { engine: 'claude', transcriptPath: join(projects, 'gone-slug', `${ID}.jsonl`) })
  const ctx = await setup(over, [])
  ctx.saved.set(row.agentId, row)
  return { ...ctx, transcript: row.transcriptPath! }
}

it('deletes a stopped Claude Code harness whose transcript and project folder are gone, with everything Harness keeps of it', async () => {
  const checkpoint = join(root, 'checkpoint.json'); write(checkpoint, '{}')
  const eraseFirst = vi.fn(async () => {}), eraseRecords = vi.fn(async () => {})
  const ctx = await goneClaude({ eraseFirst, eraseRecords,
    checkpoints: { deletionFiles: () => [checkpoint] } as unknown as PurgeDeps['checkpoints'] })
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true })
  expect(result).not.toHaveProperty('kept')
  expect(fs.existsSync(checkpoint)).toBe(false)
  expect(eraseFirst).toHaveBeenCalledOnce(); expect(eraseRecords).toHaveBeenCalledOnce(); expect(ctx.deleted).toHaveBeenCalledOnce()
  expect(ctx.saved.has(row.agentId)).toBe(false)
})

/** What a delete answers when the engine's part could not be proven again: kept, named by the record's path (#4901). */
const unverified = (engine: string, at: string) => ({ what: 'engine-store', reason: `${engine}'s conversation is kept: Harness could not verify ${at}.` })

// Delete takes the harness out of Harness; a proof that fails keeps the engine's part untouched (Ken, 2026-12-08).
it.each(['transcript', 'project folder'])('a Claude Code %s recreated between review and delete is kept untouched, and the harness is deleted', async back => {
  const ctx = await goneClaude()
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  fs.mkdirSync(dirname(ctx.transcript), { mode: 0o700 })
  if (back === 'transcript') write(ctx.transcript, '{}\n')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified('Claude Code', ctx.transcript)] })
  expect(ctx.deleted).toHaveBeenCalledOnce(); expect(ctx.saved.has(row.agentId)).toBe(false)
  if (back === 'transcript') expect(fs.readFileSync(ctx.transcript, 'utf8')).toBe('{}\n')
  else expect(fs.readdirSync(dirname(ctx.transcript))).toEqual([])
})

it.for(['above every root', "not the user's"])('a nearest folder above every root, or not the user\'s, keeps the conversation and deletes the harness: %s', async (where, { skip }) => {
  // Windows has no file owner (Node reports uid 0 and has no process.getuid), so no owner is checked there.
  skip(where !== 'above every root' && process.platform === 'win32', 'Windows has no file owner')
  const ctx = await goneClaude(), projects = join(root, 'CLAUDE_CONFIG_DIR', 'projects')
  if (where === 'above every root') fs.rmdirSync(projects)
  else {
    const lstat = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation(((at: fs.PathLike, ...options: unknown[]) => {
      const info = Reflect.apply(lstat, fs, [at, ...options])
      if (String(at) !== projects) return info
      return Object.assign(info, { uid: typeof info.uid === 'bigint' ? info.uid + 1n : info.uid + 1 })
    }) as typeof fs.lstatSync)
  }
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified('Claude Code', ctx.transcript)] })
  expect(ctx.deleted).toHaveBeenCalledOnce(); expect(ctx.saved.has(row.agentId)).toBe(false)
})

// Antigravity keeps a conversation in `brain/<id>/`, its transcript two folders down; the rest of the folder is
// Antigravity's (#4901).
it('deletes an Antigravity harness: its transcript goes, the rest of its folder stays and is named', async () => {
  const folder = join(root, 'AGY_HOME', 'brain', ID), transcript = join(folder, '.system_generated', 'logs', 'transcript_full.jsonl')
  write(transcript, '{}\n'); write(join(folder, 'task.md'), 'plan')
  Object.assign(row, { engine: 'agy', transcriptPath: transcript })
  const ctx = await setup()
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true,
    kept: [{ what: 'engine-store', reason: `Antigravity's other files of this conversation are kept in ${folder}.` }] })
  expect(fs.existsSync(transcript)).toBe(false)
  expect(fs.readFileSync(join(folder, 'task.md'), 'utf8')).toBe('plan')
  expect(ctx.deleted).toHaveBeenCalledOnce()
})

// Antigravity's transcript names no conversation inside it: its folder's name is the proof, and the proof follows links.
it("keeps an Antigravity conversation whose folder is a link to another conversation's, untouched, and deletes the harness", async () => {
  const brain = join(root, 'AGY_HOME', 'brain'), logs = ['.system_generated', 'logs', 'transcript_full.jsonl']
  const theirs = join(brain, OTHER, ...logs), transcript = join(brain, ID, ...logs)
  write(theirs, 'their conversation\n'); fs.symlinkSync(join(brain, OTHER), join(brain, ID))
  Object.assign(row, { engine: 'agy', transcriptPath: transcript })
  const ctx = await setup()
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified('Antigravity', transcript)] })
  expect(fs.readFileSync(theirs, 'utf8')).toBe('their conversation\n')
  expect(ctx.deleted).toHaveBeenCalledOnce(); expect(ctx.saved.has(row.agentId)).toBe(false)
})

// A home reached through a link (dotfiles) still ends in this conversation's own name, spelled as recorded.
it.for(['unlinked', 'in a linked home'])('erases a Claude Code transcript %s', async (kind, { skip }) => {
  // Windows refuses every link or junction on a native path (engines/kit/nativePaths.ts `walkWindows`).
  skip(kind !== 'unlinked' && process.platform === 'win32', 'Windows does not follow a linked home')
  const home = join(root, 'CLAUDE_CONFIG_DIR'), projects = join(kind === 'unlinked' ? home : join(root, 'linked-claude'), 'projects')
  if (kind !== 'unlinked') fs.symlinkSync(home, dirname(projects))
  const transcript = join(projects, 'project', `${ID}.jsonl`)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', projects)
  write(transcript, JSON.stringify({ type: 'user', cwd, sessionId: ID, isSidechain: false }) + '\n')
  Object.assign(row, { engine: 'claude', transcriptPath: transcript })
  const ctx = await setup()
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  expect(plan, String(plan.detail)).toHaveProperty('reviewId')
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true })
  expect(result).not.toHaveProperty('kept')
  expect(fs.existsSync(transcript)).toBe(false); expect(ctx.deleted).toHaveBeenCalledOnce()
})

it('names the rest of an Antigravity folder whose transcript is already gone, and nothing once the folder is gone', async () => {
  const { inspectNativeHistory } = await import('./purgeAgentService.js')
  const folder = join(root, 'AGY_HOME', 'brain', ID), transcript = join(folder, '.system_generated', 'logs', 'transcript_full.jsonl')
  write(join(folder, 'task.md'), 'plan')
  const agy = { ...row, engine: 'agy' as const, transcriptPath: transcript }
  expect(await inspectNativeHistory(agy)).toMatchObject({ missingFile: transcript,
    kept: { what: 'engine-store', reason: `Antigravity's other files of this conversation are kept in ${folder}.` } })
  fs.rmSync(folder, { recursive: true })
  expect(await inspectNativeHistory(agy)).not.toHaveProperty('kept')
})

// A passing read error (EIO) at the erase keeps the transcript for good: no retry (PM, 2026-12-08, #4901).
it('a read failure at the erase keeps the transcript untouched and deletes the harness', async () => {
  const { eraseNativeHistory } = await import('./purgeAgentService.js')
  let armed = false, injected = false
  const lstat = fs.lstatSync
  vi.spyOn(fs, 'lstatSync').mockImplementation(((input: fs.PathLike, ...options: unknown[]) => {
    if (armed && String(input) === path) { armed = false; injected = true; throw Object.assign(Error('fixture read failure'), { code: 'EIO' }) }
    return Reflect.apply(lstat, fs, [input, ...options])
  }) as typeof fs.lstatSync)
  const ctx = await setup({ erase: async history => {
    const verify = history.verify!
    history.verify = key => { verify(key); if (!injected) armed = true }
    try { return await eraseNativeHistory(history) } finally { history.verify = verify }
  } })
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId) })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified('Codex', path)] })
  expect(injected).toBe(true); expect(fs.readFileSync(path, 'utf8')).toBe(codex())
  expect(ctx.deleted).toHaveBeenCalledOnce(); expect(ctx.saved.has(row.agentId)).toBe(false)
  expect(ctx.stop).toHaveBeenCalledOnce()
})

// Windows refuses every link or junction on a native path (engines/kit/nativePaths.ts `walkWindows`); this case needs one.
it.skipIf(process.platform === 'win32')('keeps both files when the reviewed alias moves between final acquisition and logical verification', async () => {
  const { inspectNativeHistory, eraseNativeHistory } = await import('./purgeAgentService.js')
  const sessions = dirname(path), a = join(sessions, 'A'), c = join(sessions, 'C'), alias = join(sessions, 'selected')
  const original = join(a, basename(path)), replacement = codex(OTHER)
  write(original, codex()); fs.symlinkSync(a, alias)
  const history = await inspectNativeHistory({ ...row, transcriptPath: join(alias, basename(path)) })
  const verify = history.verify!
  history.verify = key => {
    if (key !== undefined) {
      fs.renameSync(a, c); write(original, replacement)
      fs.unlinkSync(alias); fs.symlinkSync(c, alias)
    }
    verify(key)
  }
  await expect(eraseNativeHistory(history)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
  expect(fs.readFileSync(original, 'utf8')).toBe(replacement)
  expect(fs.readFileSync(join(c, basename(path)), 'utf8')).toBe(codex())
})

it.each(['shared conversation', 'saved binding'])('keeps history when %s changes during the worktree await', async change => {
  const worktrees = await import('./worktreeDeletion.js')
  const tree = { path: join(root, 'tree'), main: cwd, branch: 'fixture', head: 'fixture', bytes: 1,
    dirty: false, changes: [], signature: 'fixture', dev: '1', ino: '2' }
  vi.spyOn(worktrees, 'inspectWorktree').mockResolvedValue(tree)
  const { registry } = await import('./registry.js')
  const ctx = await setup({ sessions: () => [...ctx.live.values(), ...ctx.saved.values(), ...registry.list()] })
  const removeTree = vi.spyOn(worktrees, 'removeReviewedWorktree').mockImplementation(async () => {
    await Promise.resolve()
    if (change === 'saved binding') { ctx.saved.get(row.agentId)!.boundAt! += 1; return }
    const owner = (await registry.openPendingAgent({ engine: 'codex', cwd: root, runtimes: [{ backend: 'tmux', paneId: '%90077' }] }))!
    const bound = await registry.register({ engine: 'codex', cwd, sessionId: ID, transcriptPath: path,
      codexHome: join(root, 'CODEX_HOME'), runtimes: owner.runtimes,
      processIdentity: { pid: 90077, executable: 'codex', startMarker: 'fixture' } })
    expect(bound?.entry.agentId).toBe(owner.agentId)
    expect(registry.list().some(entry => entry.agentId === owner.agentId && entry.sessionId === ID)).toBe(true)
  })
  const plan = await ctx.service.request({ ...ctx.request, mode: 'inspect', includeWorktree: true })
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId),
    choices: { sessionData: true, worktreeData: true }, path: tree.path })
  // A harness that took the conversation meanwhile keeps it, and its key's records stay with it (#4901).
  const shared = change === 'shared conversation'
  expect(result, String(result.detail)).toMatchObject({ deleted: true, worktreeDeleted: true, sessionDeleted: true,
    kept: [shared ? { what: 'engine-store', reason: "Codex's conversation is kept: another harness uses it." } : unverified('Codex', path)] })
  expect(ctx.deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: row.agentId }), shared ? [] : [ID])
  expect(fs.readFileSync(path, 'utf8')).toBe(codex()); expect(removeTree).toHaveBeenCalledOnce()
})

it('keeps an in-flight confirmation at capacity, refusing excess previews, and frees it once its delete is done', async () => {
  const otherPath = join(dirname(path), `${OTHER}.jsonl`); write(otherPath, codex(OTHER))
  const other = { ...row, agentId: 'preview', sessionId: OTHER, transcriptPath: otherPath }
  const ctx = await setup({}, [row, other])
  let finish!: () => void
  const blocked = new Promise<void>(resolve => { finish = resolve })
  ctx.stop.mockImplementation(async id => { await blocked; ctx.saved.set(id, ctx.live.get(id)!); ctx.live.delete(id); write(catalog, '{') })
  const first = await ctx.service.request({ ...ctx.request, mode: 'inspect' })
  const remove = () => ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(first.reviewId) })
  const pending = remove()
  await vi.waitFor(() => expect(ctx.stop).toHaveBeenCalledOnce())
  const preview = () => ctx.service.request({ agentId: other.agentId, sessionId: OTHER, createdAt: other.registeredAt, mode: 'inspect' })
  for (let i = 0; i < 63; i++) expect(await preview()).toHaveProperty('reviewId')
  expect(await preview()).toMatchObject({ error: 'DELETE_REFUSED', detail: expect.stringContaining('too many unexpired') })
  finish()
  // The home catalog broke during the stop: the transcript is kept, and the harness still goes.
  expect(await pending).toMatchObject({ deleted: true, sessionDeleted: true, kept: [unverified('Codex', path)] })
  expect(fs.readFileSync(path, 'utf8')).toBe(codex()); expect(fs.existsSync(otherPath)).toBe(true)
  write(catalog, '{}')
  expect(await preview()).toHaveProperty('reviewId')
  expect(await preview()).toMatchObject({ error: 'DELETE_REFUSED', detail: expect.stringContaining('too many unexpired') })
})

const git = (directory: string, ...args: string[]) => execFileSync('git', ['-C', directory,
  '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
{ encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })

function piWorktree(kind: string) {
  const tree = join(root, 'worktree')
  git(cwd, 'init', '--quiet', '-b', 'main'); write(join(cwd, 'source'), 'keep main')
  git(cwd, 'add', '.'); git(cwd, 'commit', '--quiet', '-m', 'fixture'); git(cwd, 'worktree', 'add', '--quiet', '-b', 'feature', tree)
  const workspace = kind === 'root' ? tree : join(tree, 'nested')
  fs.mkdirSync(workspace, { recursive: true })
  row.cwd = workspace
  if (kind === 'alias') { row.cwd = join(root, 'workspace-alias'); fs.symlinkSync(workspace, row.cwd) }
  row.engine = 'pi'; path = join(root, 'PI_HOME', 'agent', 'sessions', 'fixture', `${ID}.jsonl`); row.transcriptPath = path
  write(path, JSON.stringify({ type: 'session', version: 3, id: ID, cwd: workspace }) + '\n')
  return tree
}

it.for(['root', 'nested', 'alias'])('deletes real Pi history with its reviewed %s worktree workspace', async (kind, { skip }) => {
  // Windows refuses every link or junction on a native path (engines/kit/nativePaths.ts `walkWindows`).
  skip(kind === 'alias' && process.platform === 'win32', 'Windows does not follow a linked workspace')
  const tree = piWorktree(kind)
  const ctx = await setup(), plan = await ctx.service.request({ ...ctx.request, mode: 'inspect', includeWorktree: true })
  expect(plan).toMatchObject({ choices: { sessionData: { available: true }, worktreeData: { available: true, path: tree } } })
  expect(await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId),
    choices: { sessionData: true, worktreeData: true }, path: tree })).toMatchObject({ deleted: true, sessionDeleted: true, worktreeDeleted: true })
  expect(fs.existsSync(tree)).toBe(false); expect(fs.existsSync(path)).toBe(false)
  expect(fs.readFileSync(join(cwd, 'source'), 'utf8')).toBe('keep main')
})

it('deletes real Pi history with its reviewed worktree whose file id is above 2^53', async () => {
  const tree = piWorktree('root'), lstat = fs.lstatSync, lstatAsync = promises.lstat
  // The review is made in workspaces (an async lstat), the proof in the core (a sync one): both read the folder's id.
  vi.spyOn(fs, 'lstatSync').mockImplementation(((input: fs.PathLike, ...options: unknown[]) => {
    const info = Reflect.apply(lstat, fs, [input, ...options])
    return String(input) === tree ? withIno(info, LARGE_INO) : info
  }) as typeof fs.lstatSync)
  vi.spyOn(promises, 'lstat').mockImplementation((async (input: fs.PathLike, ...options: unknown[]) => {
    const info = await Reflect.apply(lstatAsync, promises, [input, ...options])
    return String(input) === tree ? withIno(info, LARGE_INO) : info
  }) as typeof promises.lstat)
  const ctx = await setup(), plan = await ctx.service.request({ ...ctx.request, mode: 'inspect', includeWorktree: true })
  expect(plan).toMatchObject({ choices: { worktreeData: { available: true, path: tree } } })
  const result = await ctx.service.request({ ...ctx.request, mode: 'delete', reviewId: String(plan.reviewId),
    choices: { sessionData: true, worktreeData: true }, path: tree })
  expect(result, String(result.detail)).toMatchObject({ deleted: true, sessionDeleted: true, worktreeDeleted: true })
  expect(fs.existsSync(tree)).toBe(false); expect(fs.existsSync(path)).toBe(false)
})

it.each(['failed removal', 'unavailable header'])('keeps Pi history through %s and reports completed work truthfully', async failure => {
  const tree = piWorktree('alias'), originalHeader = fs.readFileSync(path, 'utf8')
  const worktrees = await import('./worktreeDeletion.js'), removeTree = worktrees.removeReviewedWorktree
  const removal = vi.spyOn(worktrees, 'removeReviewedWorktree').mockImplementation(async (...args) => {
    if (failure === 'failed removal') throw Error('fixture worktree removal failed')
    await removeTree(...args)
    write(path, '{')
  })
  const ctx = await setup(), plan = await ctx.service.request({ ...ctx.request, mode: 'inspect', includeWorktree: true })
  const request = { ...ctx.request, mode: 'delete' as const, reviewId: String(plan.reviewId),
    choices: { sessionData: true, worktreeData: true }, path: tree }
  const result = await ctx.service.request(request)
  if (failure === 'failed removal') {
    expect(result).toMatchObject({ error: 'DELETE_REFUSED', stopped: true, worktreeDeleted: false, sessionDeleted: false })
    expect(fs.readFileSync(path, 'utf8')).toBe(originalHeader); expect(ctx.deleted).not.toHaveBeenCalled()
  } else {
    // Its header could not be read once the worktree went: the transcript is kept, the harness still goes.
    expect(result, String(result.detail)).toMatchObject({ deleted: true, worktreeDeleted: true, sessionDeleted: true, kept: [unverified('Pi', path)] })
    expect(fs.readFileSync(path, 'utf8')).toBe('{'); expect(ctx.deleted).toHaveBeenCalledOnce()
  }
  expect(fs.existsSync(tree)).toBe(failure === 'failed removal')
  expect(removal).toHaveBeenCalledOnce(); expect(ctx.stop).toHaveBeenCalledOnce()
})

it('does not earn Pi absent-workspace authority before removal has completed', async () => {
  const { nativeHistoryEvidence } = await import('./nativeHistoryEvidence.js')
  const tree = piWorktree('nested'), info = fs.statSync(tree, { bigint: true })
  const proof = nativeHistoryEvidence('pi', ID, path, undefined, row.cwd)
  proof.prepareWorkspaceRemoval!({ path: tree, dev: String(info.dev), ino: String(info.ino) })
  fs.rmSync(tree, { recursive: true })
  expect(() => proof.verify()).toThrow(expect.objectContaining({ code: 'IDENTITY_UNAVAILABLE' }))
  expect(fs.existsSync(path)).toBe(true)
})

// Windows refuses every link or junction on a native path (engines/kit/nativePaths.ts `walkWindows`); this case needs one.
it.skipIf(process.platform === 'win32').each(['recreated root', 'changed ancestor', 'changed alias', 'changed header'])('rejects Pi removal authority with a %s', async change => {
  const { nativeHistoryEvidence } = await import('./nativeHistoryEvidence.js')
  const tree = join(root, 'workspace-parent', 'tree'), workspace = join(tree, 'nested'), alias = join(root, 'workspace-alias')
  fs.mkdirSync(workspace, { recursive: true }); fs.symlinkSync(workspace, alias)
  const piPath = join(root, 'PI_HOME', 'agent', 'sessions', 'fixture', `${ID}.jsonl`)
  const header = (folder: string) => JSON.stringify({ type: 'session', version: 3, id: ID, cwd: folder }) + '\n'
  write(piPath, header(workspace))
  const proof = nativeHistoryEvidence('pi', ID, piPath, undefined, alias), info = fs.statSync(tree, { bigint: true })
  const removed = proof.prepareWorkspaceRemoval!({ path: tree, dev: String(info.dev), ino: String(info.ino) })
  fs.rmSync(tree, { recursive: true }); removed()
  if (change === 'recreated root') fs.mkdirSync(tree)
  if (change === 'changed ancestor') { fs.renameSync(dirname(tree), dirname(tree) + '.original'); fs.mkdirSync(dirname(tree)) }
  if (change === 'changed alias') { fs.unlinkSync(alias); fs.symlinkSync(join(root, 'another-missing-workspace'), alias) }
  if (change === 'changed header') write(piPath, header(alias))
  expect(() => proof.verify()).toThrow(expect.objectContaining({ code: 'IDENTITY_UNAVAILABLE' }))
  expect(fs.existsSync(piPath)).toBe(true)
})

it.each(['exact leaf', 'missing ancestor', 'dangling alias'])('requires complete Pi absent-workspace evidence: %s', async kind => {
  const { inspectNativeHistory } = await import('./purgeAgentService.js')
  const workspace = kind === 'missing ancestor' ? join(root, 'absent-parent', 'workspace') : join(root, 'absent-workspace')
  if (kind === 'dangling alias') fs.symlinkSync(join(root, 'missing-target'), workspace)
  const piPath = join(root, 'PI_HOME', 'agent', 'sessions', 'fixture', `${ID}.jsonl`)
  write(piPath, JSON.stringify({ type: 'session', version: 3, id: ID, cwd: workspace }) + '\n')
  const result = inspectNativeHistory({ ...row, engine: 'pi', cwd: workspace, transcriptPath: piPath })
  if (kind === 'exact leaf') expect(await result).toMatchObject({ file: { path: piPath } })
  else await expect(result).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
})

it.skipIf(process.platform === 'win32')('on Windows a conversation is looked for by its path only on a drive', async () => {
  const { inspectNativeHistory } = await import('./purgeAgentService.js')
  const stream = join(root, 'of:stream', basename(path)), exists = vi.spyOn(fs, 'existsSync')
  for (const transcriptPath of [`/${path}`, `//.${path}`, stream, `/${join(dirname(path), `rollout-${ID}.jsonl`)}`]) {
    await inspectNativeHistory({ ...row, transcriptPath }, 'win32').catch(() => {})
    expect(exists).not.toHaveBeenCalledWith(transcriptPath)
  }
  expect(await inspectNativeHistory(row, 'win32')).toMatchObject({ file: { path } })
})

it.skipIf(process.platform === 'win32')('on Windows a working folder on a share changes nothing for a transcript on a drive', async () => {
  const { inspectNativeHistory } = await import('./purgeAgentService.js')
  const piPath = join(root, 'PI_HOME', 'agent', 'sessions', 'fixture', `${ID}.jsonl`), folder = `/${cwd}`
  write(piPath, JSON.stringify({ type: 'session', version: 3, id: ID, cwd: folder }) + '\n')
  const pi = { ...row, engine: 'pi' as const, cwd: folder, transcriptPath: piPath }
  expect(await inspectNativeHistory(pi, 'win32')).toMatchObject({ file: { path: piPath } })
  const { validTranscriptPath } = await import('./registry.js')
  expect(validTranscriptPath('pi', piPath, undefined, false, 'win32')).toBe(true)
  // The folder a transcript belongs to is looked up as it is given.
  const { projectMatches } = await import('../engines/kit/projectFolder.js')
  expect(projectMatches({ mangle: /[^A-Za-z0-9]/g, with: '-' } as never, folder, join(root, cwd.replace(/[^A-Za-z0-9]/g, '-'), 't.jsonl'))).toBe(true)
})

it.skipIf(process.platform === 'win32')('on Windows only a transcript on a drive is an engine\'s file', async () => {
  const { validTranscriptPath } = await import('./registry.js')
  const stream = join(dirname(path), 'of:stream', basename(path))
  write(stream, codex())
  const valid = (platform: NodeJS.Platform) => [path, `/${path}`, `//.${path}`, stream]
    .map(at => validTranscriptPath('codex', at, undefined, false, platform))
  expect(valid('linux')).toEqual([true, true, true, true])
  expect(valid('win32')).toEqual([true, false, false, false])
})
