/**
 * The readers the projects service answers a window's requests with (services/projects.ts): a folder's Git shape
 * (`git_project_info`, `scm_project_info`), its preview and its subfolders for the folder picker, and media from an
 * agent's folder, each fenced to the home and the folders agents run in (lib/pathContainment.ts). On Windows they run
 * in the core's process, where each call on a share whose computer does not answer holds one of libuv's four pool
 * threads for 43 s (lib/folderCheck.ts): none may be made.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { checkFolder } from './folderCheck.js'
import { listDir } from './fsBrowse.js'
import { prepareGitProject, readGitProject } from './gitProject.js'
import { readMediaPreviewChunk } from './mediaPreview.js'
import { withinRoots } from './pathContainment.js'
import { projectPreview } from './projectPreview.js'

/** Computers that do not answer, every folder on them as the folder check says, and every path a call was made on:
 *  the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const asked = vi.hoisted((): string[] => [])
vi.mock('./folderCheck.js', async (real) => {
  const actual = await real<typeof import('./folderCheck.js')>()
  const answer = (check: (path: string) => Promise<'folder' | 'missing' | 'not-answering'>) =>
    async (path: string) => [...dead].some((host) => path.includes(host)) ? 'not-answering' as const : check(path)
  return { ...actual, checkFolder: answer(actual.checkFolder), checkFolderAgain: answer(actual.checkFolderAgain) }
})
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  const counted = <Call extends (path: string, ...rest: never[]) => unknown>(call: Call) =>
    ((path: string, ...rest: never[]) => { asked.push(String(path)); return call(path, ...rest) }) as Call
  return {
    ...actual, realpath: counted(actual.realpath), stat: counted(actual.stat), lstat: counted(actual.lstat),
    open: counted(actual.open), opendir: counted(actual.opendir), readdir: counted(actual.readdir),
  }
})

const HOST = '192.0.2.1'
const AWAY = `//${HOST}/x/p`
const onAway = () => asked.filter((path) => path.includes(HOST))
// The fence is under test: the opt-out, set in the environment this runs in, would lift it.
const unrestricted = env.HARNESS_FS_BROWSE_UNRESTRICTED
beforeEach(() => { env.HARNESS_FS_BROWSE_UNRESTRICTED = undefined })
afterEach(() => { dead.clear(); asked.length = 0; env.HARNESS_FS_BROWSE_UNRESTRICTED = unrestricted })

describe('a folder on a computer that does not answer (Windows), asked of the projects service', () => {
  it('has its Git shape refused as Git could not be asked, with no call on it', async () => {
    dead.add(HOST)
    expect(await readGitProject(AWAY)).toEqual({ error: 'GIT_UNAVAILABLE' })
    expect(onAway()).toEqual([])
  })

  it('has its preview refused as unreadable, with no call on it', async () => {
    dead.add(HOST)
    expect(await projectPreview(AWAY)).toEqual({ error: 'UNREADABLE' })
    expect(onAway()).toEqual([])
  })

  it('has its subfolders refused as unavailable, with no call on it', async () => {
    dead.add(HOST)
    expect(await listDir(AWAY)).toEqual({ error: 'UNAVAILABLE' })
    expect(onAway()).toEqual([])
  })

  it('has its media refused as unreadable, with no call on it', async () => {
    dead.add(HOST)
    await expect(readMediaPreviewChunk(AWAY, 'render.png', 0)).rejects.toThrow('MEDIA_READ_FAILED')
    expect(onAway()).toEqual([])
  })

  it('has media named by its full path refused as unreadable, from an agent working elsewhere, with no call on it', async () => {
    // A path an agent's answer names, outside its own folder: it is resolved before the fence, so it is asked too.
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'harness-media-')))
    try {
      dead.add(HOST)
      await expect(readMediaPreviewChunk(folder, `${AWAY}/render.png`, 0)).rejects.toThrow('MEDIA_READ_FAILED')
      expect(onAway()).toEqual([])
    } finally { await rm(folder, { recursive: true, force: true }) }
  })

  it('is no root of a fence, and no call is made on it, as the folders agents run in are every agent\'s', async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'harness-fence-')))
    try {
      dead.add(HOST)
      expect(await withinRoots(folder, [AWAY, folder], checkFolder)).toBe(true)
      expect(await withinRoots(join(AWAY, 'src'), [AWAY], checkFolder)).toBe(false)
      expect(onAway()).toEqual([])
    } finally { await rm(folder, { recursive: true, force: true }) }
  })
})

describe('a worktree on a computer that does not answer (Windows), listed by its repository', () => {
  /** A repository with two linked worktrees: one on the local drive, one in a folder the check says does not answer. */
  async function repository() {
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'harness-trees-')))
    const main = join(folder, 'main'), local = join(folder, 'local'), away = join(folder, HOST, 'w')
    const git = (...args: string[]) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { stdio: 'pipe' })
    await mkdir(main)
    await mkdir(join(folder, HOST))
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'initial')
    git('worktree', 'add', '-q', '-b', 'away', away)
    git('worktree', 'add', '-q', '-b', 'local', local)
    dead.add(HOST)
    return { folder, main, local }
  }

  it('is not resolved when another worktree\'s Git shape names its main checkout', async () => {
    // git lists worktrees by path, the one that does not answer before the one asked.
    const { folder, main, local } = await repository()
    try {
      expect(await readGitProject(local, { knownRoots: [folder] })).toMatchObject({ isGit: true, mainFolder: main })
      expect(onAway()).toEqual([])
    } finally { await rm(folder, { recursive: true, force: true }) }
  })

  it('is not opened for its branch: the folder switches as with a worktree that is not there', async () => {
    const { folder, main } = await repository()
    try {
      await expect(prepareGitProject(main, { root: join(folder, 'harnesses'), worktree: false, ref: 'refs/heads/away' }))
        .rejects.toMatchObject({ code: 'BRANCH_SWITCH_FAILED' })
      expect(onAway()).toEqual([])
    } finally { await rm(folder, { recursive: true, force: true }) }
  })
})
