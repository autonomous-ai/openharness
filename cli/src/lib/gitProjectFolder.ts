/**
 * The project folders git makes for a create: a clone, a worktree, or the folder itself on another branch. They run in
 * the workspaces service (services/workspaces.ts), in the edge host: a clone took minutes and ran `git`, `ssh` and its
 * helpers as children of the core, the most trusted process (the audit of 2026-11-12, security item 5). The core parses
 * the request and makes a new empty folder itself (lib/projectFolder.ts), and asks for these.
 */
import { execFile, spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PreparedFolder } from '../core/api.js'
import { GitProjectError, prepareGitProject, stopTree } from './gitProject.js'
import { cloneAttempts, isGitHubHost, parseGitHubRepository, resolvedRepositoryIdentity, type GitHubRepository } from './githubRepository.js'
import { ProjectFolderError, projectsRoot, type GitProjectFolder } from './projectFolder.js'
import { githubAliases, resolveHost } from './sshHosts.js'
import { ownProcessGroup } from './windows/noWindow.js'
import { gitPath } from './gitOnPath.js'
import { endHeldOutput } from './patientExec.js'
import { removeStaging, STAGING_PREFIX, writeCloneMarker } from './cloneStaging.js'
import { CANCEL_CLOSE_MS, type CloneJob, type CloneProgressUpdate, type CloneRun, type ProjectClones } from './projectClones.js'
import { progressLines, type CloneNumbers } from './cloneProgress.js'
import { scmByKind } from '../scm/scmProjects.js'
import type { ScmLaunchRecord } from '../scm/types.js'

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

type HostResolver = (alias: string) => Promise<string | null>

/**
 * Whether [folder] is itself a checkout whose `origin` is [repositoryUrl]. Bounded and local: `.git` is looked for before
 * git runs (on a Mac without the Command Line Tools, `git` is Apple's stub, which opens an install dialog), git may not
 * look above [folder] for a repository (GIT_CEILING_DIRECTORIES), and it gets four seconds, as gitProject.ts's reads do.
 * Anything else — no `.git`, another remote, an origin git cannot read — is not that repository. An SSH alias on either
 * side is read as the host it names, so a checkout cloned as `git@gh-work:org/repo` is the browser link's repository.
 */
async function holdsRepository(folder: string, repositoryUrl: string, resolveAlias: HostResolver): Promise<boolean> {
  const wanted = await resolvedRepositoryIdentity(repositoryUrl, resolveAlias)
  if (!wanted || !await exists(join(folder, '.git')).catch(() => false)) return false
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GIT_OPTIONAL_LOCKS: '0',
    GIT_CEILING_DIRECTORIES: dirname(folder) }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[key]
  const git = await gitPath().catch(() => null)
  if (git === null) return false
  const origin = await new Promise<string | null>((resolve) => {
    execFile(git, ['-c', 'core.fsmonitor=false', '-C', folder, 'remote', 'get-url', 'origin'],
      { env, timeout: 4000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 },
      (error, stdout) => resolve(error ? null : stdout.trim()))
  })
  return origin !== null && await resolvedRepositoryIdentity(origin, resolveAlias) === wanted
}

export async function prepareGitFolder(
  project: GitProjectFolder,
  options: {
    root?: string
    clone?: (url: string, destination: string) => Promise<void>
    /** Told, before the folder is returned, what the SCM that made an isolated workspace needs on its
     *  every relaunch (`scmLaunch` on the registry row). A clone or the folder itself on a branch reports
     *  nothing. A callback rather than a wider return so the folder stays the answer here, for every caller. */
    onPrepared?: (prepared: { cwd: string; scmLaunchRecord: ScmLaunchRecord }) => void
    /** A clone GitHub refuses tries the other transport, then this computer's SSH aliases for github.com
     *  (sshHosts.ts), stopping at the first that works: a person who reaches a private repository only over SSH, or
     *  only through a second account's key, can paste the browser's link. It is also what lets an address name an
     *  alias at all. Set only for the computer owner's own start, which the core says (core/agents/launches.ts). Off,
     *  one attempt and no alias: a start whose address someone else chose never picks the owner's accounts. */
    cloneFallback?: boolean
    /** Told, when it cloned, the SSH alias the clone got in by, if it was one. */
    onCloned?: (clone: { alias?: string }) => void
    /** The workspaces' clone registry (lib/projectClones.ts), which admits, shares and stops clones; without one (a
     *  spec) the clone runs at once. */
    clones?: Pick<ProjectClones, 'prepare'>
    /** Asks GitHub whether a way in answers ([probeWayIn]); swapped in tests. */
    probe?: (url: string) => Promise<void>
    resolveHost?: HostResolver
    githubAliases?: () => Promise<string[]>
  } = {},
): Promise<string> {
  const root = options.root ?? projectsRoot()
  try {
    if (project.source === 'worktree') {
      // The isolated-workspace path, through the SCM seam. The git implementation makes exactly the
      // prepareGitProject call this used to make.
      const { cwd, launchRecord } = await scmByKind('git')!.prepareIsolated(project.gitSource, {
        root, base: project.branchRef,
        ...(project.branchName ? { name: project.branchName, existing: project.existingBranch === true, placeholder: project.placeholder === true } : {}),
      })
      options.onPrepared?.({ cwd, scmLaunchRecord: launchRecord })
      return cwd
    }
    if (project.source === 'branch') {
      // The folder itself, on a branch: git's own in-place mode, not an isolated workspace.
      return await prepareGitProject(project.gitSource, {
        root, worktree: false, ref: project.branchRef,
        ...(project.branchName ? { branchName: project.branchName } : {}),
      })
    }
    await mkdir(root, { recursive: true })
    const repository = parseGitHubRepository(project.repositoryUrl)
    if (!repository) throw new ProjectFolderError('INVALID_REPOSITORY', 'Enter a GitHub URL or owner/repository.')
    const resolve = options.resolveHost ?? resolveHost
    // An alias picks one of this computer's GitHub accounts, so only its owner's own start may name one. Someone else
    // setting the address of a project that starts here would choose the owner's second account, and "isn't a GitHub
    // host" would tell them which aliases exist. Such a start is refused in the same words as any other address, before
    // ssh is asked anything.
    if (repository.alias && !options.cloneFallback) {
      throw new ProjectFolderError('INVALID_REPOSITORY', 'Enter a GitHub HTTPS or SSH URL, or owner/repository.')
    }
    // An alias names a host in THIS computer's SSH configuration, so it is checked here, where git will use it.
    if (repository.alias && !isGitHubHost(await resolve(repository.alias))) {
      throw new ProjectFolderError('INVALID_REPOSITORY', `“${repository.alias}” isn't a GitHub host on this machine.`)
    }
    // The folder is named from the address itself, as the core's parse named it (lib/projectFolder.ts): never a name
    // that could climb out of the projects folder.
    const destination = join(root, repository.name)
    // A checkout of the very repository asked for is that project, already there: started in, never cloned again. It
    // was refused as PROJECT_EXISTS (4 of 7 failed starts on Oct 18, CLI 0.4.18), a failed start for asking twice.
    // Anything else there (another repository, a folder of files) is still the person's, and still refused.
    if (await exists(destination)) {
      if (await holdsRepository(destination, project.repositoryUrl, resolve)) return destination
      throw new ProjectFolderError('PROJECT_EXISTS', `“${repository.name}” already exists. Select that folder from your projects.`)
    }
    const job = { destination, repository: `${repository.owner}/${repository.name}`, url: project.repositoryUrl, cloneFallback: options.cloneFallback === true }
    const cloned = options.clones ? await options.clones.prepare(job) : await cloneRun(job, () => {}, options).done
    options.onCloned?.(cloned.alias ? { alias: cloned.alias } : {})
    return cloned.cwd
  } catch (error) {
    if (error instanceof GitProjectError) throw new ProjectFolderError(error.code, error.message)
    if (error instanceof ProjectFolderError) throw error
    throw new ProjectFolderError('PROJECT_PREPARATION_FAILED', 'Could not create a project folder on this machine. Browse for a folder you can edit.')
  }
}

/** A clone that ended with its folder in place: where, and the way in that answered. */
export interface Cloned { cwd: string; url: string; via: GitHubRepository['transport']; alias?: string }

/**
 * One clone of [job], as the workspaces' clone registry runs it (lib/projectClones.ts): the first way in that answers
 * ([wayIn]), a staging in the projects folder marked with git's process (lib/cloneStaging.ts), one clone into it with
 * its progress told, then the move into place. A destination that appeared meanwhile is kept when it holds the
 * repository, and the clone refused PROJECT_EXISTS when it holds anything else.
 *
 * `stop()` is Cancel's: a way in being asked is given up, git is killed with everything it started (its group; its tree
 * on Windows) and its close waited for at most [CANCEL_CLOSE_MS]; the run's end then removes its staging. A stop that comes once git has ended kills nothing: its pid may
 * already be another process's (Windows reuses them quickly). A stop that comes once the move has begun removes nothing
 * and lets it finish: the folder is then in place and the run ends as done, never half moved (#5664 review I1).
 */
export function cloneRun(job: CloneJob, progress: (update: CloneProgressUpdate) => void, options: {
  git?: string; env?: NodeJS.ProcessEnv; probe?: (url: string, signal?: AbortSignal) => Promise<void>
  clone?: (url: string, destination: string) => Promise<void>; resolveHost?: HostResolver; githubAliases?: () => Promise<string[]>
  rename?: (from: string, to: string) => Promise<void>
} = {}): CloneRun & { done: Promise<Cloned> } {
  // Beside its destination: the move into place is then one rename on one volume, and startup cleanup finds it there.
  const root = dirname(job.destination)
  let staging: string | undefined, git: RunningGit | undefined, stopped = false, gitClosed = false, moving = false
  // A stop while a way in is asked ends the run at once, and the probe's git with it: it waited out the probe's 15 s,
  // past the Desktop's own wait for its Cancel (#5664 review M3).
  const abort = new AbortController()
  const aborted = new Promise<never>((_, no) => abort.signal.addEventListener('abort', () => no(cloneCancelled()), { once: true }))
  aborted.catch(() => {})
  const done = (async (): Promise<Cloned> => {
    const repository = parseGitHubRepository(job.url)
    if (!repository) throw new ProjectFolderError('INVALID_REPOSITORY', 'Enter a GitHub URL or owner/repository.')
    progress({ phase: 'connecting' })
    const used = await Promise.race([aborted, wayIn(repository, { cloneFallback: job.cloneFallback === true, githubAliases: options.githubAliases,
      signal: abort.signal,
      probe: options.probe ?? ((url, signal) => probeWayIn(url, { ...(options.git ? { git: options.git } : {}), ...(options.env ? { env: options.env } : {}),
        ...(signal ? { signal } : {}) })) })])
    if (stopped) throw cloneCancelled()
    staging = await mkdtemp(join(root, STAGING_PREFIX))
    const checkout = join(staging, 'checkout')
    let marked: Promise<void> = Promise.resolve()
    await (options.clone ?? ((url: string, destination: string) => cloneRepository(url, destination, options.env, {
      ...(options.git ? { git: options.git } : {}),
      onProgress: report => progress(report.phase === 'checking_out' ? { phase: 'checking_out', bytes: report.bytes } : { phase: report.phase, numbers: report }),
      onSpawn: running => {
        git = running
        void running.closed.then(() => { gitClosed = true })
        // A Cancel that came while git was being found stops it as it starts.
        if (stopped) void stopTree(running.pid)
        else if (running.pid !== undefined) marked = writeCloneMarker(staging!, running.pid).catch(() => {})
      },
    })))(used, checkout)
    await marked
    if (stopped) throw cloneCancelled()
    // From here the checkout goes into place: a stop no longer removes it (in the same turn as the check above).
    moving = true
    const answered = parseGitHubRepository(used)!
    const cloned = { cwd: job.destination, url: used, via: answered.transport, ...(answered.alias ? { alias: answered.alias } : {}) }
    if (await exists(job.destination)) {
      // Another start cloned the same repository meanwhile: that one is kept and this staging goes (below).
      if (await holdsRepository(job.destination, job.url, options.resolveHost ?? resolveHost)) return cloned
      throw new ProjectFolderError('PROJECT_EXISTS', `“${repository.name}” was created while cloning. Select that folder from your projects.`)
    }
    await moveIntoPlace(checkout, job.destination, options.rename ? { rename: options.rename } : {})
    return cloned
  })().finally(async () => { if (staging) await removeStaging(staging) })
  return {
    done,
    gitRunning: () => git !== undefined && !gitClosed,
    stop: async () => {
      stopped = true
      abort.abort()
      if (!git || moving) return
      const killed = gitClosed ? undefined : stopTree(git.pid).then(problem => {
        if (problem) console.error(`[project] could not stop a clone: ${problem}`)
      })
      // The staging is removed by the run's own end, once git has closed: a large checkout's removal takes longer than
      // a Cancel should wait for its answer (#5664 review M3).
      let late: ReturnType<typeof setTimeout> | undefined
      // The kill is waited for no longer than the close: a taskkill that hung held the Cancel's answer for good.
      await Promise.race([Promise.all([killed, git.closed]), new Promise<void>(next => { late = setTimeout(next, CANCEL_CLOSE_MS) })])
      clearTimeout(late)
      if (!gitClosed) console.error("[project] a clone's git did not stop")
    },
  }
}

/**
 * The first way into [repository] GitHub answers, asked once each with `git ls-remote` ([probeWayIn]), in
 * `cloneAttempts` order: what was pasted, the other transport, then this computer's SSH aliases for github.com
 * (`cloneFallback` only). Only then is the repository cloned, once: each refused way was a whole clone before, minutes of
 * a large repository's pack each (#5664).
 */
async function wayIn(repository: GitHubRepository, options: { cloneFallback?: boolean; probe?: (url: string, signal?: AbortSignal) => Promise<void>;
  githubAliases?: () => Promise<string[]>; signal?: AbortSignal }): Promise<string> {
  // The aliases are read only once GitHub has refused: a computer that answers at once never runs ssh for them.
  // cloneAttempts with them keeps the order it had without them, so the ways so far stay a prefix.
  let attempts = options.cloneFallback ? cloneAttempts(repository, []) : [repository.url]
  let aliasesRead = !options.cloneFallback
  let hostKeyFailure: RepositoryHostKeyError | undefined
  for (let index = 0; ; index++) {
    const url = attempts[index]!
    try {
      await (options.probe ?? ((each, signal) => probeWayIn(each, signal ? { signal } : {})))(url, options.signal)
      if (index > 0) logAttempt(url, 'answered')
      return url
    } catch (error) {
      if (options.signal?.aborted) throw cloneCancelled()
      logAttempt(url, error instanceof ProjectFolderError ? error instanceof RepositoryAccessError ? 'refused' : error.code : 'failed')
      // Only a refusal or an untrusted host key is worth another way in: a network failure or a timeout would fail every
      // one of them. An alias may carry its own HostKeyAlias, and https never looks at ssh's keys.
      if (error instanceof RepositoryHostKeyError) hostKeyFailure ??= error
      else if (!(error instanceof RepositoryAccessError)) throw error
      if (!aliasesRead) { aliasesRead = true; attempts = cloneAttempts(repository, await (options.githubAliases ?? githubAliases)()) }
      // What the person can act on: a machine that may have access once it trusts the key has not been refused.
      if (index === attempts.length - 1) throw hostKeyFailure ?? error
    }
  }
}

/** How long one way in may take to answer. GitHub answers a refusal in about a second; past this, the network is the
 *  trouble, and every other way would wait the same. */
export const PROBE_MS = 15_000

/** How long a probe or a clone stopped at its deadline or its stall may take to close before it is given up anyway: a
 *  kill that fails (taskkill refused, a process in uninterruptible I/O, a child that left its group holding stderr)
 *  brings no `close`, and the clone would hold one of its three slots until the core's 4 h backstop (#5664 review M2). */
export const KILLED_CLOSE_MS = 10_000

/** The environment git runs a clone or a probe in: it never prompts, ssh gives up rather than asking, and git speaks
 *  English (LC_ALL=C, as the CLI's other git runs: lib/worktreeDeletion.ts): its progress and its refusals are read by
 *  their English words, and translated they read as no progress and no connection (#5664 review M9). */
function cloneEnvironment(base: NodeJS.ProcessEnv, connectTimeout: number): NodeJS.ProcessEnv {
  return { ...base, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never',
    GIT_SSH_COMMAND: base.GIT_SSH_COMMAND ?? `ssh -oBatchMode=yes -oConnectTimeout=${connectTimeout}` }
}

function cloneCancelled(): ProjectFolderError {
  return new ProjectFolderError('CLONE_CANCELLED', 'The clone was cancelled.')
}

function unreachable(): ProjectFolderError {
  return new ProjectFolderError('CLONE_UNREACHABLE', 'Could not reach GitHub. Check the connection, then retry.')
}

/**
 * Whether GitHub lets this computer into [url]: `git ls-remote --heads -- <url> HEAD`, which asks for one ref and fetches
 * nothing. Resolves when it answers; throws the clone's own refusal (no access, an untrusted host key), CLONE_UNREACHABLE
 * when it fails any other way or does not answer by the deadline (it is then stopped, with what it started), and
 * GIT_UNAVAILABLE when git cannot start. What it prints is discarded: only its stderr's last 8 KB are read, for the kind.
 */
export async function probeWayIn(url: string, options: { git?: string; env?: NodeJS.ProcessEnv; deadlineMs?: number; graceMs?: number;
  signal?: AbortSignal } = {}): Promise<void> {
  const git = options.git ?? await gitPath().catch(() => { throw gitUnavailable() })
  if (options.signal?.aborted) throw cloneCancelled()
  return new Promise((resolve, reject) => {
    const child = spawn(git, ['ls-remote', '--heads', '--', url, 'HEAD'], {
      stdio: ['ignore', 'ignore', 'pipe'], env: cloneEnvironment(options.env ?? process.env, 10), ...ownProcessGroup(),
    })
    let diagnostic = '', late = false, held = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(() => {
      // git answered, and another process holds its stderr (#5749): its exit code is its answer once that is closed, and a
      // refusal's words may not all have been read. Its pid may be another process's by now (Windows reuses them): not stopped.
      if (child.exitCode !== null || child.signalCode !== null) { endHeldOutput(git, child, () => { held = true }); return }
      late = true
      void stopTree(child.pid).then(problem => { if (problem) console.error(`[project] could not stop a probe: ${problem}`) })
      // A kill that did not end it (see [KILLED_CLOSE_MS]) still ends the start.
      grace = setTimeout(() => reject(unreachable()), options.graceMs ?? KILLED_CLOSE_MS)
    }, options.deadlineMs ?? PROBE_MS)
    // Cancel: its git is stopped with what it started, and the start ends now, not at its close.
    const cancel = () => {
      clearTimeout(deadline)
      clearTimeout(grace)
      void stopTree(child.pid).then(problem => { if (problem) console.error(`[project] could not stop a probe: ${problem}`) })
      reject(cloneCancelled())
    }
    options.signal?.addEventListener('abort', cancel, { once: true })
    child.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-8192) })
    child.on('error', () => { clearTimeout(deadline); clearTimeout(grace); options.signal?.removeEventListener('abort', cancel); reject(gitUnavailable()) })
    child.on('close', (code) => {
      clearTimeout(deadline)
      clearTimeout(grace)
      options.signal?.removeEventListener('abort', cancel)
      if (late) return reject(unreachable())
      if (code === 0) return resolve()
      if (held) return reject(unreachable())
      const failure = cloneFailure(diagnostic)
      reject(failure instanceof RepositoryAccessError || failure instanceof RepositoryHostKeyError ? failure : unreachable())
    })
  })
}

/** [prepareGitFolder] as the workspaces service answers the core (core/api.ts `WorkspacesPort.prepareFolder`): the folder,
 *  with what its relaunch needs and the alias a clone got in through, or the refusal in the create's own code and words.
 *  Never a throw, which would count against the service. */
export async function gitFolderAnswer(project: GitProjectFolder,
  options: { cloneFallback: boolean; clones?: Pick<ProjectClones, 'prepare'>; root?: string }): Promise<PreparedFolder> {
  let scmLaunchRecord: ScmLaunchRecord | undefined, alias: string | undefined
  try {
    const cwd = await prepareGitFolder(project, { cloneFallback: options.cloneFallback,
      ...(options.clones ? { clones: options.clones } : {}), ...(options.root ? { root: options.root } : {}),
      onPrepared: prepared => { scmLaunchRecord = prepared.scmLaunchRecord }, onCloned: clone => { alias = clone.alias } })
    return { ok: true, cwd, ...(scmLaunchRecord ? { scmLaunchRecord } : {}), ...(alias ? { clonedVia: { alias } } : {}) }
  } catch (error) {
    // prepareGitFolder words every failure as a ProjectFolderError.
    const refusal = error as ProjectFolderError
    return { ok: false, error: refusal.code, detail: refusal.message, ...(error instanceof RepositoryAccessError ? { access: 'denied' as const } : {}) }
  }
}

const strings = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.every(key => value[key] === undefined || typeof value[key] === 'string')

/** The folder a core asked for, as the workspaces' process reads it off the link: one of git's three sources, its fields
 *  of the types they have, or null. What each names is checked where it is used (prepareGitProject, the address's parse). */
export function gitProjectFolderOf(value: unknown): GitProjectFolder | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.source === 'remote') return typeof v.repositoryUrl === 'string' && typeof v.name === 'string' ? { source: 'remote', repositoryUrl: v.repositoryUrl, name: v.name } : null
  if ((v.source !== 'worktree' && v.source !== 'branch') || typeof v.gitSource !== 'string' || !strings(v, ['branchRef', 'branchName'])) return null
  const branch = { gitSource: v.gitSource, ...(typeof v.branchRef === 'string' ? { branchRef: v.branchRef } : {}), ...(typeof v.branchName === 'string' ? { branchName: v.branchName } : {}) }
  if (v.source === 'branch') return { source: 'branch', ...branch }
  return { source: 'worktree', ...branch, ...(v.existingBranch === true ? { existingBranch: true } : {}), ...(v.placeholder === true ? { placeholder: true } : {}) }
}

/** One line per clone attempt that failed, or that worked after another had: which way in (https, ssh, or an alias) and
 *  how it ended. Never git's own words, which may quote a credential helper, nor the repository or the alias's name: both
 *  are the person's, and the daemon's log is read by whoever helps them (#5664). */
function logAttempt(url: string, outcome: string): void {
  const via = url.startsWith('https://') ? 'https' : url.startsWith('git@github.com:') ? 'ssh' : 'ssh alias'
  console.info(`[project] clone over ${via}: ${outcome}`)
}

/** Every branch a fetch sees, as a full clone's `origin` has: a single-branch clone writes only its own. */
const ALL_BRANCHES = '+refs/heads/*:refs/remotes/origin/*'

/** How long a clone may go without git reporting any progress before it is given up. Git reports at least once a second
 *  while objects arrive (`--progress`); the longest silence measured cloning lampOS was 4.4 s. A clone that keeps
 *  progressing is never cut off, however long it takes on a slow connection. */
export const CLONE_STALL_MS = 120_000

/** How often a clone's pack files are looked at, for progress git does not say. After its history, a blob-less clone's
 *  checkout fetches the files in a fetch of its own that shows progress only to a terminal: creating a project of lampOS on
 *  Mac 2, git said nothing after "Resolving deltas: 100% (70463/70463), done." for longer than [CLONE_STALL_MS] while that
 *  pack was still arriving, and the clone was cut off (anh Dee, 2026-11-10). A pack that grows is progress too. */
export const CLONE_LOOK_MS = 5_000

/** The bytes of [destination]'s pack files, a fetch's objects as they arrive; 0 before git has made any. */
async function packBytes(destination: string): Promise<number> {
  const folder = join(destination, '.git', 'objects', 'pack')
  const names = await readdir(folder).catch(() => [] as string[])
  let total = 0
  for (const name of names) total += await stat(join(folder, name)).then(file => file.size, () => 0)
  return total
}

/** Git's own process, as a clone's caller holds it: its pid (its group's, but on Windows), and when it has ended. */
export interface RunningGit { pid: number | undefined; closed: Promise<void> }

/** What a clone reports as it goes: git's receiving and resolving lines, then the pack its checkout fetches. */
export type CloneReport = CloneNumbers | { phase: 'checking_out'; bytes: number }

/** No shell interpolation or interactive password prompt. Diagnostics stay
 * bounded and private; only actionable, credential-free messages reach the UI.
 *
 * Blob-less and single-branch: the default branch with its whole history, file contents fetched as they are needed (the
 * checkout's own, then whatever `blame` or another branch's checkout reads). lampOS (576 MB pack, about 4,400 branches)
 * took 48 s in full on MACs-Mac-Studio and longer than the 5 minutes once allowed on a slower Mac; blob-less, 6 s. The
 * fetch rule is then widened to every branch, so `git fetch origin X && git checkout X` works as in a full clone.
 * `onProgress` hears git's progress as numbers (lib/cloneProgress.ts), and `onSpawn` git's process the moment it starts,
 * before anything is awaited: its caller marks the staging with it and stops it on Cancel (#5664).
 * [options] are for tests: `git` the command, `stallMs` the no-progress window, `lookMs` how often its pack is looked at,
 * `platform` the OS. */
export async function cloneRepository(url: string, destination: string, gitEnv?: NodeJS.ProcessEnv,
  options: { git?: string; stallMs?: number; graceMs?: number; lookMs?: number; platform?: NodeJS.Platform;
    onProgress?: (report: CloneReport) => void; onSpawn?: (git: RunningGit) => void } = {}): Promise<void> {
  const git = options.git ?? await gitPath().catch(() => { throw gitUnavailable() })
  const platform = options.platform ?? process.platform
  return new Promise((resolve, reject) => {
    const env = cloneEnvironment(gitEnv ?? process.env, 20)
    // A large repository's paths pass Windows' 260 characters inside the projects folder: git then fails the checkout
    // ("Filename too long") unless it is told it may use the long form. Said twice: to this command, over the person's
    // own setting, and to `clone`, which keeps it in the project's config for every git that runs there later.
    const longPaths = platform === 'win32' ? ['-c', 'core.longpaths=true'] : []
    // Its own process group, so a stalled clone's remote helper and index-pack stop with it.
    const child = spawn(git, [...longPaths, 'clone', ...longPaths, '--progress', '--filter=blob:none', '--single-branch', '--', url, destination], {
      stdio: ['ignore', 'ignore', 'pipe'], env, ...ownProcessGroup(platform),
    })
    options.onSpawn?.({ pid: child.pid, closed: new Promise(ended => { child.once('close', () => ended()); child.once('error', () => ended()) }) })
    let diagnostic = '', stalled = false, resolved = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const stallFailure = () => {
      const last = lastLine(diagnostic)
      return new ProjectFolderError('CLONE_TIMEOUT', `Cloning stopped making progress${last ? ` (git's last words: ${last})` : ''}. Check the connection and retry.`)
    }
    const stall = setTimeout(() => {
      // git exited, and another process holds its stderr (#5749): its exit code says how the clone went, once that is
      // closed. Its pid may be another process's by now (Windows reuses them): not stopped.
      if (child.exitCode !== null || child.signalCode !== null) { endHeldOutput(git, child); return }
      stalled = true
      void stopTree(child.pid).then(problem => { if (problem) console.error(`[project] could not stop a stalled clone: ${problem}`) })
      // A kill that did not end it (see [KILLED_CLOSE_MS]) still ends the clone.
      grace = setTimeout(() => { clearInterval(look); reject(stallFailure()) }, options.graceMs ?? KILLED_CLOSE_MS)
    }, options.stallMs ?? CLONE_STALL_MS)
    stall.unref()
    let packed = 0
    const look = setInterval(() => {
      void packBytes(destination).then(bytes => {
        if (bytes > packed && !stalled) {
          stall.refresh()
          // After its history, a blob-less clone's checkout fetches the files quietly: its pack is its progress.
          if (resolved) options.onProgress?.({ phase: 'checking_out', bytes })
        }
        packed = Math.max(packed, bytes)
      })
    }, options.lookMs ?? CLONE_LOOK_MS)
    look.unref()
    const read = progressLines()
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!stalled) stall.refresh()
      const text = chunk.toString()
      diagnostic = (diagnostic + text).slice(-8192)
      for (const numbers of read(text)) {
        if (numbers.phase === 'resolving' && numbers.percent === 100) resolved = true
        options.onProgress?.(numbers)
      }
    })
    child.on('error', () => {
      clearTimeout(stall)
      clearTimeout(grace)
      clearInterval(look)
      reject(gitUnavailable())
    })
    child.on('close', (code) => {
      clearTimeout(stall)
      clearTimeout(grace)
      clearInterval(look)
      if (stalled) reject(stallFailure())
      else if (code !== 0) reject(cloneFailure(diagnostic))
      else {
        execFile(git, ['-C', destination, 'config', 'remote.origin.fetch', ALL_BRANCHES], { env, timeout: 10_000, killSignal: 'SIGKILL' },
          error => error ? reject(new ProjectFolderError('CLONE_FAILED', 'Could not clone the repository. Check the URL and connection, then retry.')) : resolve())
      }
    })
  })
}

/** The codes a Windows scanner (Defender, an indexer, a sync client) answers a rename with while it holds a file it is
 *  reading in a folder just written: a moment later the same rename goes through. */
const HELD = new Set(['EPERM', 'EBUSY'])

/** Moves a finished clone from its staging into the projects folder: one rename, inside one volume (the staging is in the
 *  projects folder). On Windows a held file is waited out, [tries] tries [gapMs] apart, then the clone fails. */
export async function moveIntoPlace(checkout: string, destination: string, options: { rename?: (from: string, to: string) => Promise<void>;
  tries?: number; gapMs?: number; platform?: NodeJS.Platform } = {}): Promise<void> {
  const move = options.rename ?? rename
  const tries = (options.platform ?? process.platform) === 'win32' ? options.tries ?? 5 : 1
  for (let attempt = 1; ; attempt++) {
    try { return await move(checkout, destination) } catch (error) {
      if (tries === 1 || !HELD.has((error as NodeJS.ErrnoException).code ?? '')) throw error
      if (attempt >= tries) throw new ProjectFolderError('CLONE_FAILED', 'Could not move the clone into your projects: another program held one of its files. Retry.')
      await new Promise(next => setTimeout(next, options.gapMs ?? 200))
    }
  }
}

function gitUnavailable(): ProjectFolderError {
  return new ProjectFolderError('GIT_UNAVAILABLE', 'Git could not start. Install Git on the selected machine, then retry.')
}

/** CLONE_FAILED because the host refused this machine's credentials, not because of the network or the URL. The code
 *  stays CLONE_FAILED for the apps; a caller that knows another way in can tell the two apart. */
export class RepositoryAccessError extends ProjectFolderError {}

/** CLONE_FAILED because ssh stopped before GitHub was asked: this machine does not trust the host key it was shown. Not a
 *  refusal, so the apps never call it "No access", and it may mean the key changed. Another way in checks its own key. */
export class RepositoryHostKeyError extends ProjectFolderError {}

/** Credentials and tokens cut from a line of git's, which may quote the address it used or a helper's answer. */
function plain(line: string): string {
  return line.replace(/\/\/[^/@\s]*@/g, '//').replace(/\b(gh[pousr]_|github_pat_)\w+/g, '').replace(/x-access-token\S*/gi, '').trim().slice(0, 200)
}
/** The last thing git said, a progress line or not (carriage returns are its progress redraws). */
function lastLine(diagnostic: string): string {
  return plain(diagnostic.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean).at(-1) ?? '')
}
/** Why git says it failed: its last `fatal:` or `error:` line, else nothing. Six first starts on 11-05 failed with "Could not
 *  clone the repository" and no way to tell GitHub's 5xx from a DNS failure. */
function gitsReason(diagnostic: string): string {
  const lines = diagnostic.split(/[\r\n]+/).map(line => /^(?:fatal|error):\s*(.+)$/i.exec(line.trim())?.[1]).filter((line): line is string => !!line)
  return plain(lines.at(-1) ?? '')
}

/** What git's diagnostic of a failed clone becomes. A private GitHub repository answers "not found" without access. */
export function cloneFailure(diagnostic: string): ProjectFolderError {
  if (/no space left on device/i.test(diagnostic)) return new ProjectFolderError('CLONE_DISK_FULL', 'The disk is full. Free some space, then retry.')
  // First: ssh's warning about a changed key also says "Password authentication is disabled".
  if (/host key verification failed/i.test(diagnostic)) {
    return new RepositoryHostKeyError('CLONE_FAILED', "The selected machine doesn't trust GitHub's SSH host key. Check it by connecting once with ssh -T git@github.com, then retry.")
  }
  return /authentication|permission denied|could not read username|repository not found/i.test(diagnostic)
    ? new RepositoryAccessError('CLONE_FAILED', 'Could not access this repository. Check the URL and GitHub access on the selected machine.')
    : new ProjectFolderError('CLONE_FAILED', `Could not clone the repository${gitsReason(diagnostic) ? ` (git said: ${gitsReason(diagnostic)})` : ''}. Check the URL and connection, then retry.`)
}
