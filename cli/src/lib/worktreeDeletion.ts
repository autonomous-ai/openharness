/**
 * Explicit cleanup of a linked Git worktree. Main checkouts and branches are never removed. It runs `git` and `du`, so it
 * runs in the workspaces service (services/workspaces.ts), in the edge host: a purge in the core asks it for the review
 * and the removal (lib/purgeAgentService.ts), and a review is plain data that crosses the link as it is.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { env } from '../config/env.js'
import { checkFolder, checkFolderAgain } from './folderCheck.js'
import { inRepositoryTurn, insideGitCheckout } from './gitProject.js'
import { gitPath } from './gitOnPath.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { sameWindowsPath } from './windows/guestShare.js'
import type { FileId } from './transcriptBoundary.js'
import { FOLDER_NOT_ANSWERING } from './workspaceCheck.js'
import type { WorkspacesPort } from '../core/api.js'

const exec = promisify(execFile)
const within = (parent: string, path: string) => parent === path || path.startsWith(parent + sep)
async function git(cwd: string, args: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[key]
  return (await exec(await gitPath(), ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args],
    { env, timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 })).stdout.replace(/\r?\n$/, '')
}
export type WorktreeReview = {
  path: string; main: string; branch: string | null; head: string; bytes: number | null
  dirty: boolean; changes: string[]; signature: string; dev: FileId; ino: FileId
}

export type WorkspaceInspection = {
  kind: 'main' | 'worktree' | 'folder' | 'unavailable'
  path: string | null; worktreePath?: string; mainPath?: string
  canDelete: boolean; reason: string
}

/** A harness, as a review of its folder reads it: where it works, and the files of its conversation, which a removal
 *  never takes with it. */
export type WorkspaceTarget = { cwd: string | null; transcriptPath?: string | null; codexHome?: string | null; hermesHome?: string | null }

/** Read-only location and cleanup eligibility. No review token or deletion is created by Inspect. [others]: the folders
 *  every other harness here works in, live or stopped. */
export async function inspectWorkspace(s: WorkspaceTarget, others: readonly string[]): Promise<WorkspaceInspection> {
  let path: string | null = s.cwd ?? null
  try {
    if (!path) throw new Error('No working folder')
    // Harness Monitor's Delete preview asks this of every harness at once: on Windows in the core's process, where a call
    // on a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
    if (await checkFolderAgain(path) === 'not-answering') return { kind: 'unavailable', path, canDelete: false, reason: FOLDER_NOT_ANSWERING }
    path = await realpath(path)
    // A plain folder, said without git (insideGitCheckout): Harness Monitor's Delete preview asks this
    // of every harness, and Apple's git stub answered with an install dialog and no "not a git
    // repository", so the folder read as unverifiable.
    if (!(await insideGitCheckout(path))) {
      return { kind: 'folder', path, canDelete: false, reason: 'This folder is not a Git worktree. Its files are kept.' }
    }
    let root: string
    try { root = await realpath(await git(path, ['rev-parse', '--show-toplevel'])) }
    catch (error) {
      if (/not a git repository/i.test(String((error as { stderr?: string }).stderr))) {
        return { kind: 'folder', path, canDelete: false, reason: 'This folder is not a Git worktree. Its files are kept.' }
      }
      throw error
    }
    const gitDir = await realpath(resolve(root, await git(root, ['rev-parse', '--git-dir'])))
    const common = await realpath(resolve(root, await git(root, ['rev-parse', '--git-common-dir'])))
    if (gitDir === common) {
      return { kind: 'main', path, mainPath: root, canDelete: false, reason: 'This is the main project checkout. It cannot be deleted here.' }
    }
    const location = { kind: 'worktree' as const, path, worktreePath: root,
      ...(basename(common) === '.git' ? { mainPath: dirname(common) } : {}) }
    try {
      const review = await inspectWorktree(s, others)
      return { ...location, worktreePath: review.path, mainPath: review.main, canDelete: true,
        reason: 'Selecting Worktree data in Delete removes this entire worktree folder after confirmation. The main project and branch are kept. Leave Session data unchecked to keep the conversation.' }
    } catch (error) {
      return { ...location, canDelete: false, reason: error instanceof Error ? error.message : 'Worktree cleanup is unavailable.' }
    }
  } catch {
    return { kind: 'unavailable', path, canDelete: false, reason: 'The working folder could not be verified. Reopen Inspect to try again.' }
  }
}

/** git's `worktree list --porcelain -z`: each worktree's path as git prints it, its lines, and whether it is [root], a
 *  real path. Git for Windows prints `C:/…/tree` where realpath names `C:\…\tree` (the Dell, 2026-12-09): compared as
 *  text, a fresh worktree read as unregistered and cleanup was never offered there. On Windows any separator and any
 *  case is the same folder; elsewhere the path is compared as git prints it. */
export function listedWorktrees(listing: string, root: string, platform: NodeJS.Platform = hostPlatform()):
  { path: string; lines: string[]; self: boolean }[] {
  return listing.split('\0\0').flatMap(block => {
    const lines = block.split('\0')
    const path = lines.find(line => line.startsWith('worktree '))?.slice(9)
    return path ? [{ path, lines, self: platform === 'win32' ? sameWindowsPath(path, root) : path === root }] : []
  })
}

export async function inspectWorktree(s: WorkspaceTarget, others: readonly string[]): Promise<WorktreeReview> {
  if (!s.cwd) throw new Error('This harness has no working folder.')
  if (await checkFolderAgain(s.cwd) === 'not-answering') throw new Error(FOLDER_NOT_ANSWERING)
  if (!(await insideGitCheckout(s.cwd))) throw new Error('No separate worktree. This folder is not a Git worktree.')
  const root = await realpath(await git(s.cwd, ['rev-parse', '--show-toplevel']))
  // The folder's ids from a bigint lstat, exact (FileId, lib/transcriptBoundary.ts): the core matches them to its own
  // bigint lstat before a Pi purge (lib/nativeHistoryEvidence.ts), and a Number one rounds NTFS's ids above 2^53.
  const [folder, marker] = await Promise.all([lstat(root, { bigint: true }), lstat(join(root, '.git'))])
  const gitDir = await realpath(resolve(root, await git(root, ['rev-parse', '--git-dir'])))
  const common = await realpath(resolve(root, await git(root, ['rev-parse', '--git-common-dir'])))
  if (!folder.isDirectory() || !marker.isFile() || gitDir === common || basename(common) !== '.git') {
    throw new Error('No separate worktree. This is the main project folder; it cannot be deleted here.')
  }
  const main = dirname(common)
  if (within(root, main)) throw new Error('The main project is inside this folder. It cannot be deleted here.')
  const worktrees = listedWorktrees(await git(main, ['worktree', 'list', '--porcelain', '-z']), root)
  const listed = worktrees.find(worktree => worktree.self)
  if (!listed || listed.lines.some(line => line === 'locked' || line.startsWith('locked ') || line.startsWith('prunable'))) {
    throw new Error('This worktree is locked or no longer registered. It cannot be deleted here.')
  }
  for (const { path, self } of worktrees) {
    // A worktree on a computer that does not answer is compared as Git lists it, as another harness's folder is below.
    if (!self && within(root, await checkFolder(path) === 'not-answering' ? resolve(path) : await realpath(path).catch(() => resolve(path)))) {
      throw new Error('Another Git worktree is inside this folder. It cannot be removed here.')
    }
  }
  for (const other of others) {
    // Every other harness's folder, one after another: one on a computer that does not answer is compared as it was saved.
    const path = await checkFolder(other) === 'not-answering' ? resolve(other) : await realpath(other).catch(() => resolve(other))
    if (within(root, path) || within(path, root)) throw new Error('Another harness uses this worktree or an overlapping folder. Its files must be kept.')
  }
  for (const protectedPath of [env.ADAPTER_DATA_DIR, env.CLAUDE_PROJECTS_DIR, env.CODEX_HOME,
    env.OPENCODE_DATA_DIR, env.KILO_DATA_DIR, env.HERMES_HOME, env.DEVIN_HOME, env.CURSOR_HOME,
    env.PI_HOME, env.COMMANDCODE_HOME, env.MUSE_HOME, env.GROK_HOME, env.AGY_HOME,
    env.COPILOT_HOME, env.AMP_SESSIONS_DIR, env.OPENCLAW_STATE_DIR, s.transcriptPath, s.codexHome, s.hermesHome]) {
    if (protectedPath && within(root, await realpath(protectedPath).catch(() => resolve(protectedPath)))) {
      throw new Error('Session history or shared application data is inside this worktree. It cannot be removed here.')
    }
  }
  const branch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null)
  if (!branch && await git(root, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes']) !== '0') {
    throw new Error('This detached worktree has commits with no saved branch. Create a branch before deleting it.')
  }
  const head = await git(root, ['rev-parse', 'HEAD'])
  const status = await git(root, ['status', '--porcelain', '--untracked-files=normal'])
  const size = await exec('du', ['-sk', '-P', root], { timeout: 2500, maxBuffer: 4096 }).catch(() => null)
  const kb = size && /^(\d+)\s/.exec(size.stdout)?.[1]
  return { path: root, main, branch, head, bytes: kb ? Number(kb) * 1024 : null,
    dirty: status.length > 0, changes: status.split('\n').filter(Boolean).slice(0, 12),
    signature: createHash('sha256').update(JSON.stringify([root, main, branch, head, status])).digest('hex'),
    dev: String(folder.dev), ino: String(folder.ino) }
}

export async function removeReviewedWorktree(review: WorktreeReview, s: WorkspaceTarget, others: readonly string[], discardChanges: boolean): Promise<void> {
  const current = await inspectWorktree(s, others)
  if (current.path !== review.path || current.dev !== review.dev || current.ino !== review.ino || current.signature !== review.signature) {
    throw new Error('The worktree or its changes changed. Review it again before deleting.')
  }
  if (current.dirty && !discardChanges) throw new Error('Confirm discarding the listed uncommitted files before deleting this worktree.')
  await inRepositoryTurn(current.main, () => git(current.main, ['worktree', 'remove', ...(current.dirty && discardChanges ? ['--force'] : []), '--', current.path]))
}

type WorktreeWork = { inspectWorkspace: typeof inspectWorkspace; inspectWorktree: typeof inspectWorktree; removeReviewedWorktree: typeof removeReviewedWorktree }

/**
 * The worktree members of the workspaces service's port (core/api.ts `WorkspacesPort`), answered on [work]: a refusal is
 * an answer in its own words, never a throw, which would count against the service. [work] is this module's own, or a
 * spec's that watches it, each read as it is called.
 */
export function worktreeAnswers(work: WorktreeWork = { inspectWorkspace, inspectWorktree, removeReviewedWorktree }):
  Pick<WorkspacesPort, 'describeWorkspace' | 'reviewWorktree' | 'removeWorktree'> {
  const reason = (error: unknown, otherwise: string) => error instanceof Error ? error.message : otherwise
  return {
    describeWorkspace: (target, others) => work.inspectWorkspace(target, others),
    reviewWorktree: (target, others) => work.inspectWorktree(target, others)
      .then(review => ({ ok: true as const, review }), (error: unknown) => ({ ok: false as const, reason: reason(error, 'The worktree could not be verified.') })),
    removeWorktree: (review, target, others, discardChanges) => work.removeReviewedWorktree(review, target, others, discardChanges)
      .then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, reason: reason(error, 'The worktree could not be deleted.') })),
  }
}
