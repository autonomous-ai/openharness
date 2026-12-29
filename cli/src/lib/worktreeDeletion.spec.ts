import { execFile } from 'node:child_process'
import { lstatSync, type PathLike } from 'node:fs'
import * as promises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'
import { FOLDER_NOT_ANSWERING } from './workspaceCheck.js'
import { inspectWorkspace, inspectWorktree, listedWorktrees, removeReviewedWorktree, worktreeAnswers, type WorkspaceTarget } from './worktreeDeletion.js'

/** Computers that do not answer, every folder on them as the folder check says (lib/folderCheck.ts), and every path a
 *  call was made on: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const asked = vi.hoisted((): string[] => [])
vi.mock('./folderCheck.js', async (real) => {
  const actual = await real<typeof import('./folderCheck.js')>()
  const answer = (check: (path: string) => Promise<'folder' | 'missing' | 'not-answering'>) =>
    async (path: string) => [...dead].some((host) => path.includes(host)) ? 'not-answering' as const : check(path)
  return { ...actual, checkFolder: answer(actual.checkFolder), checkFolderAgain: answer(actual.checkFolderAgain) }
})
// A plain object, so lstat can also be spied below: a worktree's folder answers a file id above 2^53 here too, where the
// system's own ids stay far below it.
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  const counted = <Call extends (path: string, ...rest: never[]) => unknown>(call: Call) =>
    ((path: string, ...rest: never[]) => { asked.push(String(path)); return call(path, ...rest) }) as Call
  return { ...actual, realpath: counted(actual.realpath), stat: counted(actual.stat), lstat: counted(actual.lstat) }
})
const realLstat = promises.lstat

const exec = promisify(execFile)
describe('explicit worktree deletion', { timeout: 30_000 }, () => {
  let root: string, repo: string, tree: string, session: WorkspaceTarget
  const git = async (cwd: string, ...args: string[]) => (await exec('git', ['-C', cwd,
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args])).stdout.trim()
  const exists = (path: string) => stat(path).then(() => true, () => false)
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'harness-worktree-delete-')))
    // The trailing space catches a trim of git's output (worktreeDeletion.ts `git`), which would name another folder.
    // Windows refuses a name ending in a space, so there the worktree has a plain one.
    repo = join(root, 'project'); tree = join(root, process.platform === 'win32' ? 'temporary worktree' : 'temporary worktree ')
    await mkdir(repo)
    await git(repo, 'init', '--quiet', '-b', 'main')
    await writeFile(join(repo, 'source'), 'keep main')
    await writeFile(join(repo, '.gitignore'), 'node_modules/\n')
    await git(repo, 'add', '.')
    await git(repo, 'commit', '--quiet', '-m', 'initial')
    await git(repo, 'worktree', 'add', '--quiet', '-b', 'feature', tree)
    session = { cwd: tree }
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    dead.clear()
    asked.length = 0
    await rm(root, { recursive: true, force: true })
  })
  /** The worktree's folder, read by its name, answers the inode [ino]. */
  const answering = (ino: bigint) => vi.spyOn(promises, 'lstat').mockImplementation((async (path: PathLike, ...rest: unknown[]) => {
    const info = await Reflect.apply(realLstat, promises, [path, ...rest])
    return String(path) === tree ? withIno(info, ino) : info
  }) as typeof promises.lstat)

  it('describes full working, worktree and main paths without changing files, including subfolders', async () => {
    await mkdir(join(tree, 'src'))
    expect(await inspectWorkspace({ ...session, cwd: join(tree, 'src') }, [])).toMatchObject({
      kind: 'worktree', path: join(tree, 'src'), worktreePath: tree, mainPath: repo, canDelete: true,
    })
    expect(await inspectWorkspace({ ...session, cwd: repo }, [])).toMatchObject({ kind: 'main', path: repo, mainPath: repo, canDelete: false })
    expect(await inspectWorkspace({ ...session, cwd: root }, [])).toMatchObject({ kind: 'folder', path: root, canDelete: false })
    expect(await inspectWorkspace({ ...session, cwd: join(root, 'missing') }, [])).toMatchObject({ kind: 'unavailable', canDelete: false })
    // [others] are the folders of every other harness here: one works in this worktree too.
    const shared = await inspectWorkspace(session, [tree])
    expect(shared).toMatchObject({ kind: 'worktree', worktreePath: tree, mainPath: repo, canDelete: false })
    expect(shared.reason).toContain('Another harness')
    expect(await exists(tree)).toBe(true)
    expect(await git(repo, 'show', 'feature:source')).toBe('keep main')
  })

  it('asks nothing of a folder on a computer that does not answer (Windows), its own or another harness\'s', async () => {
    // Harness Monitor's Delete preview describes every harness at once: on Windows the workspaces service runs in the
    // core's process, where each call on a share whose computer does not answer holds a pool thread for 43 s.
    const HOST = '192.0.2.1', AWAY = `//${HOST}/x/p`
    dead.add(HOST)
    expect(await inspectWorkspace({ cwd: AWAY }, [])).toEqual({ kind: 'unavailable', path: AWAY, canDelete: false, reason: FOLDER_NOT_ANSWERING })
    await expect(inspectWorktree({ cwd: AWAY }, [])).rejects.toThrow(FOLDER_NOT_ANSWERING)
    // Another harness's folder there is compared as it was saved.
    expect(await inspectWorktree(session, [AWAY])).toMatchObject({ path: tree, main: repo })
    expect(asked.filter((path) => path.includes(HOST))).toEqual([])
  })

  it('asks nothing of another worktree of the project on a computer that does not answer (Windows)', async () => {
    // Git lists every worktree of the project, and each is compared with this one. A folder of this computer stands for
    // one on a share: the folder check is told it does not answer.
    const HOST = '192.0.2.1'
    await git(repo, 'worktree', 'add', '--quiet', '-b', 'away', join(root, `on ${HOST}`))
    dead.add(HOST)
    expect(await inspectWorktree(session, [])).toMatchObject({ path: tree, main: repo })
    expect(asked.filter((path) => path.includes(HOST))).toEqual([])
  })

  it('removes the reviewed linked checkout and ignored output, retaining main and its branch', async () => {
    await mkdir(join(tree, 'node_modules'))
    await writeFile(join(tree, 'node_modules', 'package'), 'temporary dependencies')
    await writeFile(join(tree, 'source'), 'committed feature')
    await git(tree, 'commit', '--quiet', '-am', 'feature work')
    const review = await inspectWorktree(session, [])
    expect(review).toMatchObject({ path: tree, main: repo, branch: 'feature', dirty: false })
    expect(review.bytes).toBeGreaterThan(0)
    await removeReviewedWorktree(review, session, [], false)
    expect(await exists(tree)).toBe(false)
    expect(await exists(join(repo, 'source'))).toBe(true)
    expect(await git(repo, 'show', 'feature:source')).toBe('committed feature')
  })
  it('a review names its worktree by its exact file id above 2^53, as decimal text, and its removal goes through', async () => {
    answering(LARGE_INO)
    const review = await inspectWorktree(session, [])
    expect(review).toMatchObject({ path: tree, ino: '10414574138342295', dev: String(lstatSync(tree, { bigint: true }).dev) })
    await removeReviewedWorktree(review, session, [], false)
    expect(await exists(tree)).toBe(false)
  })
  it('refuses a removal whose review names the worktree by an id that differs only past 2^53', async () => {
    answering(LARGE_INO)
    const review = await inspectWorktree(session, [])
    answering(NEAR_INO)
    await expect(removeReviewedWorktree(review, session, [], false)).rejects.toThrow('The worktree or its changes changed')
    expect(await exists(tree)).toBe(true)
  })
  it('refuses the main checkout, locked worktrees, overlapping harnesses and nested worktrees', async () => {
    await expect(inspectWorktree({ ...session, cwd: repo }, [])).rejects.toThrow('main project')
    await git(repo, 'worktree', 'lock', tree)
    await expect(inspectWorktree(session, [])).rejects.toThrow('locked')
    await git(repo, 'worktree', 'unlock', tree)
    await expect(inspectWorktree(session, [join(tree, 'src')])).rejects.toThrow('Another harness')
    await git(repo, 'worktree', 'add', '--quiet', '-b', 'nested', join(tree, 'nested'))
    await expect(inspectWorktree(session, [])).rejects.toThrow('Another Git worktree')
  })
  it('requires explicit consent for uncommitted files and refuses a stale review', async () => {
    const clean = await inspectWorktree(session, [])
    await writeFile(join(tree, 'draft'), 'cannot recover')
    await expect(removeReviewedWorktree(clean, session, [], true)).rejects.toThrow('changed')
    const dirty = await inspectWorktree(session, [])
    expect(dirty.dirty).toBe(true)
    await expect(removeReviewedWorktree(dirty, session, [], false)).rejects.toThrow('Confirm discarding')
    expect(await exists(tree)).toBe(true)
    await removeReviewedWorktree(dirty, session, [], true)
    expect(await exists(tree)).toBe(false)
  })
  it('protects a detached unique commit and conversation data inside a worktree', async () => {
    await expect(inspectWorktree({ ...session, transcriptPath: join(tree, 'source') }, [])).rejects.toThrow('history')
    await git(tree, 'checkout', '--detach')
    await writeFile(join(tree, 'source'), 'only here')
    await git(tree, 'commit', '--quiet', '-am', 'detached work')
    await expect(inspectWorktree(session, [])).rejects.toThrow('no saved branch')
    expect(await exists(tree)).toBe(true)
  })

  // On POSIX each names a file inside the worktree, by its name or through a link, or one outside it.
  it.skipIf(process.platform === 'win32')('on Windows conversation data inside a worktree keeps it, however it is spelled', async () => {
    const link = join(root, 'link'), stream = join(root, 'of:stream'), host = Object.getOwnPropertyDescriptor(process, 'platform')!
    for (const path of [link, stream]) await symlink(tree, path)
    const review = await inspectWorktree(session, [])
    const inside = [join(tree, 'source'), join(tree, 'missing'), join(tree, 'source:stream'), join(link, 'source'),
      `/${link}/source`, `//.${link}/source`, join(stream, 'source')]
    const outside = [join(repo, 'source'), `//.${repo}/source`, join(repo, 'missing'), '\\\\server\\share\\s.jsonl', '\\\\server\\pipe\\s.jsonl']
    Object.defineProperty(process, 'platform', { ...host, value: 'win32' })
    try {
      for (const transcriptPath of inside) {
        await expect(inspectWorktree({ ...session, transcriptPath }, []), transcriptPath).rejects.toThrow('history')
      }
      await expect(removeReviewedWorktree(review, { ...session, transcriptPath: `//.${link}/source` }, [], false)).rejects.toThrow('history')
      for (const transcriptPath of outside) expect(await inspectWorktree({ ...session, transcriptPath }, []), transcriptPath).toMatchObject({ path: tree })
    } finally { Object.defineProperty(process, 'platform', host) }
    expect(await exists(join(tree, 'source'))).toBe(true)
  })

  it('answers the workspaces service in words, never a throw, which would count against it', async () => {
    const { describeWorkspace, reviewWorktree, removeWorktree } = worktreeAnswers()
    expect(await describeWorkspace(session, [])).toMatchObject({ kind: 'worktree', canDelete: true })
    const reviewed = await reviewWorktree(session, [])
    expect(reviewed).toMatchObject({ ok: true, review: { path: tree, main: repo, branch: 'feature' } })
    expect(await reviewWorktree({ cwd: repo }, [])).toEqual({ ok: false, reason: expect.stringContaining('main project') })
    expect(await reviewWorktree({ cwd: null }, [])).toEqual({ ok: false, reason: 'This harness has no working folder.' })
    await writeFile(join(tree, 'draft'), 'cannot recover')
    const stale = reviewed.ok ? reviewed.review : null
    expect(await removeWorktree(stale!, session, [], true)).toEqual({ ok: false, reason: 'The worktree or its changes changed. Review it again before deleting.' })
    expect(await exists(tree)).toBe(true)
    const dirty = await reviewWorktree(session, [])
    expect(await removeWorktree(dirty.ok ? dirty.review : stale!, session, [], true)).toEqual({ ok: true })
    expect(await exists(tree)).toBe(false)
  })
})

describe('git\'s worktree listing, read against a real path', () => {
  // Git for Windows lists `C:/…/tree` where realpath names `C:\…\tree` (the Dell, 2026-12-09): a fresh worktree read as
  // unregistered, and cleanup was never offered there.
  const listing = (...paths: string[]) => paths.map((path, i) => `worktree ${path}\0HEAD ${'0'.repeat(40)}\0branch refs/heads/b${i}\0\0`).join('')

  it('on Windows, finds the worktree git lists with forward slashes or another case, and no other as itself', () => {
    const read = listedWorktrees(listing('C:/Users/me/project', 'C:/Users/me/Trees/tree', 'C:/Users/me/Trees/tree-2'), 'c:\\Users\\me\\trees\\tree', 'win32')
    expect(read.map(({ path, self }) => [path, self])).toEqual([
      ['C:/Users/me/project', false], ['C:/Users/me/Trees/tree', true], ['C:/Users/me/Trees/tree-2', false]])
    expect(read[1]!.lines).toContain('branch refs/heads/b1')
  })

  it('elsewhere, compares the path as git prints it', () => {
    const read = listedWorktrees(listing('/work/project', '/work/Tree'), '/work/tree', 'linux')
    expect(read.map(({ self }) => self)).toEqual([false, false])
    expect(listedWorktrees(listing('/work/project', '/work/tree'), '/work/tree', 'linux').map(({ self }) => self)).toEqual([false, true])
  })
})
