import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cloneFailure, cloneRepository, cloneRun, moveIntoPlace, prepareGitFolder, probeWayIn, RepositoryAccessError, RepositoryHostKeyError, type RunningGit } from './gitProjectFolder.js'
import { stopTree } from './gitProject.js'
import { writeCloneMarker } from './cloneStaging.js'
import { repositoryIdentity } from './githubRepository.js'
import { CANCEL_CLOSE_MS, createProjectClones } from './projectClones.js'
import { parseProjectFolder, ProjectFolderError, type GitProjectFolder } from './projectFolder.js'
import { writeExecutable } from '../testing/executableFixture.js'

// Every kill of a process tree, seen: a Cancel must never kill a pid whose git has ended (Windows reuses pids quickly).
vi.mock('./gitProject.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./gitProject.js')>()
  return { ...actual, stopTree: vi.fn(actual.stopTree) }
})

/** A checkout at [folder] whose origin is [origin] (none when null), made by the real git, with no network. */
function checkout(folder: string, origin: string | null): void {
  execFileSync('git', ['init', '-q', folder])
  if (origin !== null) execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', origin])
}

/** A clone, as the core parses its request: the workspaces service makes its folder. */
/** A probe every way in answers: no network. */
const answered = async (): Promise<void> => {}
const remoteFolder = (repositoryUrl: string) => parseProjectFolder({ projectSource: 'remote', repositoryUrl }) as GitProjectFolder

describe('a clone\'s project folder', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-project-test-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('publishes a complete clone and never replaces existing files or starts a second clone', async () => {
    const project = remoteFolder('owner/repo')
    const clone = vi.fn(async (url: string, destination: string) => {
      expect(url).toBe('https://github.com/owner/repo.git')
      await mkdir(destination)
      await writeFile(join(destination, 'README.md'), 'saved checkout')
    })
    const folder = await prepareGitFolder(project, { root, probe: answered, clone })
    expect(folder).toBe(join(root, 'repo'))
    expect(await readFile(join(folder, 'README.md'), 'utf8')).toBe('saved checkout')
    expect(await readdir(root)).toEqual(['repo'])
    await expect(prepareGitFolder(project, { root, probe: answered, clone })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' })
    expect(clone).toHaveBeenCalledTimes(1)
    expect(await readFile(join(folder, 'README.md'), 'utf8')).toBe('saved checkout')
  })

  it('knows one repository however git spells it, and nothing that names no host', () => {
    for (const address of ['https://github.com/owner/repo.git', 'https://github.com/owner/repo', 'https://github.com/owner/repo/',
      'https://GitHub.com/Owner/Repo.git', 'http://github.com/owner/repo', 'https://x-access-token:secret@github.com/owner/repo.git',
      'git@github.com:owner/repo.git', 'git@github.com:Owner/repo', 'ssh://git@github.com/owner/repo.git', 'ssh://git@github.com:22/owner/repo',
      'git://github.com/owner/repo.git', '  https://github.com/owner/repo.git\n']) {
      expect(repositoryIdentity(address), address).toBe('github.com/owner/repo')
    }
    expect(repositoryIdentity('https://github.com/owner/other.git')).toBe('github.com/owner/other')
    expect(repositoryIdentity('https://gitlab.com/owner/repo.git')).toBe('gitlab.com/owner/repo')
    for (const address of ['/srv/git/repo.git', './repo', 'file:///srv/git/repo.git', 'not a url', '', 'https://github.com/']) {
      expect(repositoryIdentity(address), address).toBeNull()
    }
  })

  it('tells a refused clone from one that failed for another reason, keeping the code the apps know', () => {
    for (const diagnostic of [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      'ERROR: Repository not found.\nfatal: Could not read from remote repository.',
      'git@github.com: Permission denied (publickey).',
      'remote: Invalid username or token. Password authentication is not supported.\nfatal: Authentication failed',
    ]) {
      const error = cloneFailure(diagnostic)
      expect(error, diagnostic).toBeInstanceOf(RepositoryAccessError)
      expect(error.code).toBe('CLONE_FAILED')
      expect(error.message).toContain('GitHub access on the selected machine')
    }
    for (const diagnostic of ['fatal: unable to access: Could not resolve host: github.com', '']) {
      const error = cloneFailure(diagnostic)
      expect(error, diagnostic).not.toBeInstanceOf(RepositoryAccessError)
      expect(error).toMatchObject({ code: 'CLONE_FAILED' })
    }
    expect(cloneFailure('').message).toBe('Could not clone the repository. Check the URL and connection, then retry.')
  })

  // Six first starts failed on 11-05 with "Could not clone the repository" and nothing else to go on.
  it('names git\'s own reason in a failed clone, without a credential', () => {
    expect(cloneFailure('Cloning into \'x\'...\nfatal: unable to access \'https://github.com/o/r/\': Could not resolve host: github.com\n').message)
      .toBe('Could not clone the repository (git said: unable to access \'https://github.com/o/r/\': Could not resolve host: github.com). Check the URL and connection, then retry.')
    const leaked = cloneFailure('fatal: unable to access \'https://x-access-token:ghs_abcdefghijklmnop1234@github.com/o/r/\': The requested URL returned error: 500').message
    expect(leaked).toContain('returned error: 500')
    expect(leaked).not.toMatch(/ghs_|x-access-token/)
    expect(cloneFailure(`error: ${'a'.repeat(900)}`).message.length).toBeLessThan(400)
    // A progress line is no reason: the last error line is.
    expect(cloneFailure('error: RPC failed; HTTP 502\nfatal: early EOF\nReceiving objects: 40%\n').message).toContain('git said: early EOF')
  })

  it('names an untrusted host key, which is no refusal: GitHub was never asked', () => {
    const error = cloneFailure('Host key verification failed.\nfatal: Could not read from remote repository.')
    expect(error).toBeInstanceOf(RepositoryHostKeyError)
    expect(error).not.toBeInstanceOf(RepositoryAccessError)
    expect(error.code).toBe('CLONE_FAILED')
    expect(error.message).toContain('ssh -T git@github.com')
    // A changed key's warning mentions authentication: it is still the key, and never "No access".
    expect(cloneFailure('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nPassword authentication is disabled to avoid man-in-the-middle attacks.\nHost key verification failed.'))
      .toBeInstanceOf(RepositoryHostKeyError)
  })

  it('starts in a checkout of the same repository already at the destination, and never clones it again', async () => {
    const clone = vi.fn(async () => { throw new Error('must not clone') })
    // The address asked for and the origin git keeps, in each other's spellings.
    for (const [asked, origin] of [['owner/repo', 'https://github.com/owner/repo.git'], ['https://github.com/Owner/repo/','git@github.com:owner/repo.git'],
      ['git@github.com:owner/repo', 'https://github.com/owner/repo'], ['https://github.com/owner/repo.git', 'ssh://git@GitHub.com/owner/repo/']] as const) {
      const at = await mkdtemp(join(root, 'root-'))
      checkout(join(at, 'repo'), origin)
      await writeFile(join(at, 'repo', 'work.txt'), 'local changes')
      const project = remoteFolder(asked)
      expect(await prepareGitFolder(project, { root: at, probe: answered, clone }), asked).toBe(join(at, 'repo'))
      expect(await readFile(join(at, 'repo', 'work.txt'), 'utf8')).toBe('local changes')
      expect(await readdir(at)).toEqual(['repo'])
    }
    expect(clone).not.toHaveBeenCalled()
  })

  it('still refuses a destination holding another repository, a checkout without origin, or a folder inside a checkout', async () => {
    const clone = vi.fn(async () => { throw new Error('must not clone') })
    const project = remoteFolder('owner/repo')
    checkout(join(root, 'repo'), 'https://github.com/owner/other.git')
    await expect(prepareGitFolder(project, { root, probe: answered, clone }))
      .rejects.toMatchObject({ code: 'PROJECT_EXISTS', message: '“repo” already exists. Select that folder from your projects.' })
    await rm(join(root, 'repo'), { recursive: true })
    checkout(join(root, 'repo'), 'https://gitlab.com/owner/repo.git')
    await expect(prepareGitFolder(project, { root, probe: answered, clone, resolveHost: async () => null })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' })
    await rm(join(root, 'repo'), { recursive: true })
    checkout(join(root, 'repo'), null)
    await expect(prepareGitFolder(project, { root, probe: answered, clone })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' })
    await rm(join(root, 'repo'), { recursive: true })
    // The projects folder is itself that repository's checkout: `repo` inside it is a plain folder, not the checkout.
    checkout(root, 'https://github.com/owner/repo.git')
    await mkdir(join(root, 'repo'))
    const refusal = await prepareGitFolder(project, { root, probe: answered, clone }).catch((error: unknown) => error)
    expect(refusal).toMatchObject({ code: 'PROJECT_EXISTS' })
    // A clone's refusal names no folder to start in: only a typed name's does.
    expect((refusal as ProjectFolderError).folder).toBeUndefined()
    expect(clone).not.toHaveBeenCalled()
  })

  it('takes the checkout of the same repository another start made while this one cloned, and leaves no staging', async () => {
    const project = remoteFolder('owner/repo')
    const folder = await prepareGitFolder(project, { root, probe: answered, clone: async (_, destination) => {
      await mkdir(destination)
      checkout(join(root, 'repo'), 'git@github.com:owner/repo.git')
    } })
    expect(folder).toBe(join(root, 'repo'))
    expect(await readdir(root)).toEqual(['repo'])
  })

  it('cleans only its private staging on failure and preserves a concurrently created destination', async () => {
    const project = remoteFolder('owner/repo')
    await expect(prepareGitFolder(project, { root, probe: answered, clone: async (_, destination) => {
      await mkdir(destination)
      throw new ProjectFolderError('CLONE_FAILED', 'Could not clone')
    } })).rejects.toMatchObject({ code: 'CLONE_FAILED' })
    expect(await readdir(root)).toEqual([])
    await expect(prepareGitFolder(project, { root, probe: answered, clone: async (_, destination) => {
      await mkdir(destination)
      await mkdir(join(root, 'repo'))
      await writeFile(join(root, 'repo', 'draft'), 'keep me')
    } })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' })
    expect(await readFile(join(root, 'repo', 'draft'), 'utf8')).toBe('keep me')
    expect(await readdir(root)).toEqual(['repo'])
  })
})

describe('a clone GitHub refuses', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-clone-fallback-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  const refused = () => new RepositoryAccessError('CLONE_FAILED', 'Could not access this repository.')
  /** A GitHub that answers only [reachable] and refuses every other address, the ways probed in [tried], and a clone. */
  function git(reachable: string | null, failure: () => Error = refused) {
    const tried: string[] = []
    const probe = vi.fn(async (url: string) => {
      tried.push(url)
      if (url !== reachable) throw failure()
    })
    const clone = vi.fn(async (_url: string, destination: string) => { await mkdir(destination) })
    return { probe, clone, tried }
  }
  const remote = remoteFolder

  it('tries the other transport, then the computer\'s GitHub aliases, and says which alias worked', async () => {
    const { probe, clone, tried } = git('git@gh-b:owner/repo.git')
    const aliases = vi.fn(async () => ['gh-a', 'gh-b'])
    const onCloned = vi.fn()
    const folder = await prepareGitFolder(remote('https://github.com/owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: aliases, onCloned })
    expect(folder).toBe(join(root, 'repo'))
    expect(tried).toStrictEqual(['https://github.com/owner/repo.git', 'git@github.com:owner/repo.git', 'git@gh-a:owner/repo.git', 'git@gh-b:owner/repo.git'])
    expect(aliases).toHaveBeenCalledOnce()
    expect(onCloned).toHaveBeenCalledWith({ alias: 'gh-b' })
    expect(await readdir(root)).toStrictEqual(['repo'])
  })

  it('reads no aliases when the first address works, and names no alias for a transport switch', async () => {
    const aliases = vi.fn(async () => ['gh-a'])
    const first = git('https://github.com/owner/repo.git'), onCloned = vi.fn()
    await prepareGitFolder(remote('owner/repo'), { root, probe: first.probe, clone: first.clone, cloneFallback: true, githubAliases: aliases, onCloned })
    expect(first.tried).toHaveLength(1)
    expect(aliases).not.toHaveBeenCalled()
    expect(onCloned).toHaveBeenCalledWith({})
    await rm(join(root, 'repo'), { recursive: true })
    const second = git('https://github.com/owner/repo.git')
    await prepareGitFolder(remote('git@github.com:owner/repo'), { root, probe: second.probe, clone: second.clone, cloneFallback: true, githubAliases: async () => [], onCloned })
    expect(onCloned).toHaveBeenLastCalledWith({})
  })

  it('stays refused once every way in is, and leaves no staging behind', async () => {
    const { probe, clone, tried } = git(null)
    await expect(prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: async () => ['gh-a'] }))
      .rejects.toBeInstanceOf(RepositoryAccessError)
    expect(tried).toHaveLength(3)
    expect(await readdir(root)).toStrictEqual([])
  })

  describe('with a host key this computer does not trust', () => {
    const untrusted = () => new RepositoryHostKeyError('CLONE_FAILED', 'host key')
    /** HTTPS refused, as with no credential stored; ssh to github.com stopped by its host key; an alias [reachable]. */
    function gitWithoutKnownHost(reachable: string | null) {
      const tried: string[] = []
      const probe = vi.fn(async (url: string) => {
        tried.push(url)
        if (url !== reachable) throw url.startsWith('https://') ? refused() : untrusted()
      })
      const clone = vi.fn(async (_url: string, destination: string) => { await mkdir(destination) })
      return { probe, clone, tried }
    }

    it('still tries the aliases, one of which may reach it', async () => {
      const { probe, clone, tried } = gitWithoutKnownHost('git@gh-a:owner/repo.git')
      await prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: async () => ['gh-a'] })
      expect(tried).toStrictEqual(['https://github.com/owner/repo.git', 'git@github.com:owner/repo.git', 'git@gh-a:owner/repo.git'])
    })

    it('says so when nothing got in, rather than calling it no access', async () => {
      const { probe, clone, tried } = gitWithoutKnownHost(null)
      await expect(prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: async () => [] }))
        .rejects.toBeInstanceOf(RepositoryHostKeyError)
      expect(tried).toHaveLength(2)
      expect(await readdir(root)).toStrictEqual([])
    })

    it('says so even when a later way in was refused', async () => {
      const refusedLast = vi.fn(async (url: string) => { throw url === 'git@github.com:owner/repo.git' ? untrusted() : refused() })
      await expect(prepareGitFolder(remote('git@github.com:owner/repo'), { root, probe: refusedLast, clone: vi.fn(), cloneFallback: true, githubAliases: async () => [] }))
        .rejects.toBeInstanceOf(RepositoryHostKeyError)
      expect(refusedLast).toHaveBeenCalledTimes(2)
    })
  })

  it('stops at a failure other than a refusal: another way in would fail the same', async () => {
    for (const failure of [() => new ProjectFolderError('CLONE_TIMEOUT', 'Cloning took too long.'), () => new ProjectFolderError('CLONE_FAILED', 'Could not resolve host'), () => new Error('disk full')]) {
      const { probe, clone, tried } = git(null, failure)
      const aliases = vi.fn(async () => ['gh-a'])
      await expect(prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: aliases })).rejects.toBeTruthy()
      expect(tried).toHaveLength(1)
      expect(aliases).not.toHaveBeenCalled()
    }
  })

  it('tries one address only when not asked for more', async () => {
    const { probe, clone, tried } = git('git@github.com:owner/repo.git')
    await expect(prepareGitFolder(remote('owner/repo'), { root, probe, clone })).rejects.toBeInstanceOf(RepositoryAccessError)
    expect(tried).toStrictEqual(['https://github.com/owner/repo.git'])
  })

  it('clones a pasted alias first, and refuses one that is not a GitHub host here', async () => {
    const { probe, clone, tried } = git('git@gh-work:owner/repo.git')
    const resolveHost = vi.fn(async (alias: string) => alias === 'gh-work' ? 'github.com' : 'gitlab.com')
    const project = remote('git@gh-work:owner/repo.git')
    expect(project).toStrictEqual({ source: 'remote', repositoryUrl: 'git@gh-work:owner/repo.git', name: 'repo' })
    await prepareGitFolder(project, { root, probe, clone, resolveHost, cloneFallback: true })
    expect(tried).toStrictEqual(['git@gh-work:owner/repo.git'])
    await expect(prepareGitFolder(remote('git@gitlab-work:owner/repo'), { root, probe, clone, resolveHost, cloneFallback: true }))
      .rejects.toMatchObject({ code: 'INVALID_REPOSITORY', message: '“gitlab-work” isn\'t a GitHub host on this machine.' })
    expect(clone).toHaveBeenCalledOnce()
  })

  it('refuses an alias in a start that is not the owner\'s own, without asking ssh which aliases exist', async () => {
    // Another person's start names the address of a project that starts on this computer.
    const { probe, clone } = git('git@gh-work:owner/repo.git')
    const resolveHost = vi.fn(async () => 'github.com')
    for (const url of ['git@gh-work:owner/repo.git', 'git@no-such-alias:owner/repo.git']) {
      await expect(prepareGitFolder(remote(url), { root, probe, clone, resolveHost }))
        .rejects.toMatchObject({ code: 'INVALID_REPOSITORY', message: 'Enter a GitHub HTTPS or SSH URL, or owner/repository.' })
    }
    expect(resolveHost).not.toHaveBeenCalled()
    expect(clone).not.toHaveBeenCalled()
  })

  // #5664: each refused way in was a whole clone, minutes of a large repository's pack, before the next was tried.
  it('a refusal moves to the next way; one clone by the first that answers', async () => {
    const { probe, clone, tried } = git('git@github.com:owner/repo.git')
    await prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true, githubAliases: async () => ['gh-a'] })
    expect(tried).toStrictEqual(['https://github.com/owner/repo.git', 'git@github.com:owner/repo.git'])
    expect(clone).toHaveBeenCalledOnce()
    expect(clone.mock.calls[0]![0]).toBe('git@github.com:owner/repo.git')
  })

  it('at most five ways', async () => {
    const { probe, clone, tried } = git(null)
    const failure = await prepareGitFolder(remote('owner/repo'), { root, probe, clone, cloneFallback: true,
      githubAliases: async () => ['gh-a', 'gh-b', 'gh-c', 'gh-d', 'gh-e'] }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RepositoryAccessError)
    expect(tried.length).toBeLessThanOrEqual(5)
    expect(clone).not.toHaveBeenCalled()
    expect(await readdir(root)).toStrictEqual([])
  })

  // A log line is read by whoever reads the daemon's log: the repository and the person's alias are theirs (#5664).
  it('a failed way in is logged by transport only', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { probe, clone, tried } = git('https://github.com/acme/secret-repo.git')
      await prepareGitFolder(remote('git@gh-work:acme/secret-repo.git'), { root, probe, clone, cloneFallback: true,
        resolveHost: async () => 'github.com', githubAliases: async () => [] })
      expect(tried).toStrictEqual(['git@gh-work:acme/secret-repo.git', 'https://github.com/acme/secret-repo.git'])
      const lines = info.mock.calls.map(call => call.map(String).join(' '))
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines) {
        expect(line).toMatch(/^\[project\] clone over (https|ssh|ssh alias): \S+$/)
        for (const secret of ['acme', 'secret-repo', 'gh-work']) expect(line).not.toContain(secret)
      }
    } finally { info.mockRestore() }
  })

  it('starts in a checkout cloned through an alias when the browser link asks for the same repository', async () => {
    checkout(join(root, 'repo'), 'git@gh-work:Owner/repo.git')
    const clone = vi.fn()
    const folder = await prepareGitFolder(remote('https://github.com/owner/repo'), { root, probe: answered, clone, resolveHost: async alias => alias === 'gh-work' ? 'github.com' : null })
    expect(folder).toBe(join(root, 'repo'))
    expect(clone).not.toHaveBeenCalled()
  })
})

/** Real git with nothing of this machine's own config: no owner credential helper or url rewrite reaches these clones. */
const isolatedGit: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
  { cwd, env: isolatedGit, encoding: 'utf8' }).trim()

/** An origin that serves partial clones, with `main` and a `feature` branch, each holding a file of its own. */
async function originWithBranches(root: string): Promise<string> {
  const origin = join(root, 'origin')
  execFileSync('git', ['init', '-q', '-b', 'main', origin], { env: isolatedGit })
  for (const [key, value] of [['uploadpack.allowFilter', 'true'], ['uploadpack.allowAnySHA1InWant', 'true']]) gitIn(origin, 'config', key!, value!)
  await writeFile(join(origin, 'main.txt'), 'first\n')
  gitIn(origin, 'add', '.'); gitIn(origin, 'commit', '-q', '-m', 'first')
  await writeFile(join(origin, 'main.txt'), 'first\nsecond\n')
  gitIn(origin, 'commit', '-q', '-am', 'second')
  gitIn(origin, 'checkout', '-q', '-b', 'feature')
  await writeFile(join(origin, 'feature.txt'), 'feature work\n')
  gitIn(origin, 'add', '.'); gitIn(origin, 'commit', '-q', '-m', 'feature')
  gitIn(origin, 'checkout', '-q', 'main')
  return origin
}

describe('the project clone of a large repository', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-clone-test-')) })
  afterEach(async () => {
    // The child an unkillable git left, ended even when its test was cut off at its timeout.
    try { process.kill(Number(await readFile(join(root, 'escaped'), 'utf8')), 'SIGKILL') } catch { /* none, or gone */ }
    await rm(root, { recursive: true, force: true })
  })

  it('clones only the default branch without file contents, and fetches another branch on demand', async () => {
    const origin = await originWithBranches(root)
    const dest = join(root, 'checkout')
    await cloneRepository(`file://${origin}`, dest, isolatedGit)
    expect(gitIn(dest, 'config', 'remote.origin.promisor')).toBe('true')
    expect(gitIn(dest, 'config', 'remote.origin.partialclonefilter')).toBe('blob:none')
    // Only the default branch came: lampOS has about 4,400.
    expect(gitIn(dest, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/')).not.toContain('feature')
    // A later fetch still sees every branch, as a full clone's would.
    expect(gitIn(dest, 'config', '--get-all', 'remote.origin.fetch')).toBe('+refs/heads/*:refs/remotes/origin/*')
    expect(gitIn(dest, 'log', '--format=%s')).toBe('second\nfirst')
    expect(gitIn(dest, 'blame', '--porcelain', 'main.txt')).toContain('summary first')
    gitIn(dest, 'fetch', '-q', 'origin', 'feature')
    gitIn(dest, 'checkout', '-q', 'feature')
    expect(await readFile(join(dest, 'feature.txt'), 'utf8')).toBe('feature work\n')
    // It runs a real git clone, which took over the default 5 s on a loaded CI runner.
  }, 60_000)

  /** A stand-in for git at [root]/fake-git: [body] runs for [command] (`clone` by default), whose pid is written to
   *  [root]/pid; anything else succeeds. */
  async function fakeGit(body: string, command = 'clone'): Promise<string> {
    const path = join(root, `fake-git-${command}`)
    writeExecutable(path, `#!/bin/sh\n[ "$1" = ${command} ] || exit 0\necho $$ > '${join(root, 'pid')}'\n${body}\n`)
    return path
  }
  const running = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const groupRunning = (pid: number) => { try { process.kill(-pid, 0); return true } catch { return false } }

  // #5664: a hung way in ended at its own deadline, and a network that fails every way ends the start at the first.
  it('a hung probe ends the start', async () => {
    const git = await fakeGit('sleep 30', 'ls-remote')
    const started = Date.now()
    const failure = await probeWayIn('https://github.com/owner/repo.git', { git, deadlineMs: 200 }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CLONE_UNREACHABLE', message: 'Could not reach GitHub. Check the connection, then retry.' })
    expect(Date.now() - started).toBeLessThan(2000)
    const pid = Number(await readFile(join(root, 'pid'), 'utf8'))
    await vi.waitFor(() => expect(groupRunning(pid)).toBe(false), { timeout: 5000, interval: 50 })
  }, 20_000)

  /** A git whose child left its group and holds its stderr open: the group's kill does not end it, so git's `close`
   *  never comes (a kill that failed: taskkill refused, a process in uninterruptible I/O). The child's pid is in
   *  [root]/escaped, for the test to end. */
  async function unkillableGit(command: string): Promise<string> {
    const script = join(root, 'escape.js')
    await writeFile(script, `const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
      require('node:fs').writeFileSync(${JSON.stringify(join(root, 'escaped'))}, String(child.pid)); child.unref()`)
    return fakeGit(`"${process.execPath}" '${script}'\necho 'Receiving objects:   1%' >&2\nexec sleep 30`, command)
  }

  // #5664 review M2: past its deadline a probe, and past its stall a clone, waited for a close that never came, holding
  // one of the three clone slots until the core's 4 h backstop.
  it('a probe whose kill does not end it still ends the start, bounded', async () => {
    const git = await unkillableGit('ls-remote')
    const started = Date.now()
    const failure = await probeWayIn('https://github.com/owner/repo.git', { git, deadlineMs: 200, graceMs: 300 }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CLONE_UNREACHABLE' })
    expect(Date.now() - started).toBeLessThan(3000)
  }, 10_000)

  it('a stalled clone whose kill does not end it still ends, bounded', async () => {
    const git = await unkillableGit('clone')
    const started = Date.now()
    const failure = await cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, stallMs: 300, graceMs: 300 })
      .then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CLONE_TIMEOUT' })
    expect(Date.now() - started).toBeLessThan(3000)
  }, 10_000)

  /** A git that answers, says [said] on stderr and exits with [code] while a process it started, in a group of its own,
   *  holds its stderr, as one started beside it at the same moment can on Windows (#5749). The holder's pid is in
   *  [root]/escaped. */
  async function heldGit(command: string, code: number, said = ''): Promise<string> {
    const script = join(root, 'holder.js')
    await writeFile(script, `const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
      require('node:fs').writeFileSync(${JSON.stringify(join(root, 'escaped'))}, String(child.pid)); child.unref()`)
    return fakeGit(`"${process.execPath}" '${script}'\n${said ? `echo '${said}' >&2\n` : ''}exit ${code}`, command)
  }
  /** [answer], or a failure once [ms] have passed with it still waiting. */
  const within = <T>(ms: number, answer: Promise<T>): Promise<T> => {
    let bound: ReturnType<typeof setTimeout> | undefined
    return Promise.race([answer, new Promise<never>((_, reject) => { bound = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })])
      .finally(() => clearTimeout(bound))
  }

  // Its answer is its exit code, which a held stderr does not change: GitHub let this computer in. It was failed as "Could
  // not reach GitHub", and the person retried a start that would have gone through.
  it('a probe that exited 0 while another process holds its stderr lets the start in, at its deadline', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const git = await heldGit('ls-remote', 0)
      await expect(within(3_000, probeWayIn('https://github.com/owner/repo.git', { git, deadlineMs: 500, graceMs: 20_000 })))
        .resolves.toBeUndefined()
      expect(warn.mock.calls).toEqual([['[probe] a command: output held open by another process']])
    } finally {
      warn.mockRestore()
    }
  }, 10_000)

  // A refusal is named by its words, which may not all have been read (ssh's changed-key warning says "authentication"
  // before "Host key verification failed"): at its deadline it fails as a probe that did not answer, with no wait for a
  // close that never comes, and one log line of a fixed kind.
  it('a probe refused while another process holds its stderr fails at its deadline as unreachable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const git = await heldGit('ls-remote', 128, 'git@github.com: Permission denied (publickey).')
      const failure = await within(3_000, probeWayIn('https://github.com/owner/repo.git', { git, deadlineMs: 500, graceMs: 20_000 })
        .catch((error: unknown) => error))
      expect(failure).toMatchObject({ code: 'CLONE_UNREACHABLE' })
      expect(warn.mock.calls).toEqual([['[probe] a command: output held open by another process']])
    } finally {
      warn.mockRestore()
    }
  }, 10_000)

  // An act: a clone git finished is not failed, nor made again, because another process holds its stderr.
  it('a clone whose git exited 0 while another process holds its stderr is a clone, at its stall deadline', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const git = await heldGit('clone', 0)
      await expect(within(3_000, cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env,
        { git, stallMs: 500, graceMs: 20_000 }))).resolves.toBeUndefined()
      expect(warn.mock.calls).toEqual([['[probe] a command: output held open by another process']])
    } finally {
      warn.mockRestore()
    }
  }, 10_000)

  it('a network failure ends here', async () => {
    const git = await fakeGit("echo 'fatal: unable to access the repository: Could not resolve host: github.com' >&2\nexit 128", 'ls-remote')
    const probes: string[] = []
    const clone = vi.fn()
    const failure = await prepareGitFolder(remoteFolder('owner/repo'), { root, clone, cloneFallback: true, githubAliases: async () => ['gh-a'],
      probe: url => { probes.push(url); return probeWayIn(url, { git }) } }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CLONE_UNREACHABLE' })
    expect(probes).toHaveLength(1)
    expect(clone).not.toHaveBeenCalled()
  }, 20_000)

  it('a probe tells a refusal, an untrusted key and an answer apart, and git that cannot start', async () => {
    const refusing = await fakeGit("echo 'ERROR: Repository not found.' >&2\nexit 128", 'ls-remote')
    await expect(probeWayIn('git@github.com:owner/repo.git', { git: refusing })).rejects.toBeInstanceOf(RepositoryAccessError)
    const untrusting = await fakeGit("echo 'Host key verification failed.' >&2\nexit 128", 'ls-remote')
    await expect(probeWayIn('git@github.com:owner/repo.git', { git: untrusting })).rejects.toBeInstanceOf(RepositoryHostKeyError)
    // What it was asked, and that it may not prompt: ls-remote of HEAD alone.
    const answering = await fakeGit(`echo "$@" > '${join(root, 'argv')}'\necho "$GIT_TERMINAL_PROMPT $GCM_INTERACTIVE" > '${join(root, 'env')}'\necho 'abc HEAD'`, 'ls-remote')
    await expect(probeWayIn('https://github.com/owner/repo.git', { git: answering })).resolves.toBeUndefined()
    expect((await readFile(join(root, 'argv'), 'utf8')).trim()).toBe('ls-remote --heads -- https://github.com/owner/repo.git HEAD')
    expect((await readFile(join(root, 'env'), 'utf8')).trim()).toBe('0 Never')
    await expect(probeWayIn('https://github.com/owner/repo.git', { git: join(root, 'no-such-git') })).rejects.toMatchObject({ code: 'GIT_UNAVAILABLE' })
  }, 20_000)

  it('gives up on a clone that stops making progress, and stops its git', async () => {
    const git = await fakeGit("echo 'Receiving objects:   1%' >&2\nexec sleep 30")
    const started = Date.now()
    const failure = await cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, stallMs: 1500 })
      .then(() => null, (error: unknown) => error)
    expect(failure).toBeInstanceOf(ProjectFolderError)
    expect(failure).toMatchObject({ code: 'CLONE_TIMEOUT', message: expect.stringContaining('Cloning stopped making progress') })
    expect((failure as Error).message).toContain('git\'s last words: Receiving objects:   1%')
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(running(Number(await readFile(join(root, 'pid'), 'utf8')))).toBe(false)
  }, 20_000)

  // anh Dee, 2026-11-10, a project of lampOS on Mac 2: "Cloning stopped making progress (git's last words: Resolving deltas:
  // 100% (70463/70463), done.)". After its history a blob-less clone's checkout fetches the files in a fetch of its own, which
  // shows progress only to a terminal: git is quiet, and its pack grows.
  it('never cuts off a quiet clone whose pack keeps growing, as a blob-less checkout fetching its files', async () => {
    const git = await fakeGit([
      'dest="$7"; mkdir -p "$dest/.git/objects/pack"',
      "echo 'Resolving deltas: 100% (70463/70463), done.' >&2",
      // Over three times the window with nothing said, 4 KB more of the pack every 200 ms.
      'i=0; while [ $i -lt 25 ]; do head -c 4096 /dev/zero >> "$dest/.git/objects/pack/tmp_pack_x"; sleep 0.2; i=$((i+1)); done',
      'exit 0',
    ].join('\n'))
    const started = Date.now()
    await expect(cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, stallMs: 1500, lookMs: 300 }))
      .resolves.toBeUndefined()
    expect(Date.now() - started).toBeGreaterThan(4500)
  }, 20_000)

  it('still gives up on a quiet clone whose pack stopped growing', async () => {
    const git = await fakeGit([
      'dest="$7"; mkdir -p "$dest/.git/objects/pack"',
      'head -c 4096 /dev/zero > "$dest/.git/objects/pack/tmp_pack_x"',
      "echo 'Resolving deltas: 100% (70463/70463), done.' >&2",
      'exec sleep 30',
    ].join('\n'))
    const failure = await cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, stallMs: 1500, lookMs: 300 })
      .then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CLONE_TIMEOUT', message: expect.stringContaining('Resolving deltas: 100%') })
  }, 20_000)

  it('never cuts off a slow clone that keeps making progress', async () => {
    // Over three times the window, a line every 200 ms: the receiving part of a big clone on a slow connection.
    const git = await fakeGit("i=0\nwhile [ $i -lt 25 ]; do echo \"Receiving objects: $i%\" >&2; sleep 0.2; i=$((i+1)); done\nexit 0")
    const started = Date.now()
    await expect(cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, stallMs: 1500 })).resolves.toBeUndefined()
    expect(Date.now() - started).toBeGreaterThan(4500)
  }, 20_000)

  // #5664: the pane shows the clone's numbers, read from git's own lines as they come.
  it('progress lines reach onProgress', async () => {
    const lines = ['Receiving objects:  10% (1/10)', 'Receiving objects:  50% (5/10), 1.00 MiB | 1.00 MiB/s',
      'Receiving objects: 100% (10/10), 2.00 MiB | 1.00 MiB/s, done.', 'Resolving deltas: 100% (4/4), done.']
    const git = await fakeGit(`printf '%b' '${lines.slice(0, 3).join('\\r')}\\r' >&2\nprintf '%b' '${lines[3]}\\n' >&2\nexit 0`)
    const progress: unknown[] = []
    await cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), process.env, { git, onProgress: n => progress.push(n) })
    expect(progress.map(n => [(n as { phase: string }).phase, (n as { percent?: number }).percent]))
      .toEqual([['receiving', 10], ['receiving', 50], ['receiving', 100], ['resolving', 100]])
  }, 20_000)

  // #5664 review M9: git translates its progress and its refusals; on a machine in another language the bar never moved
  // and a refusal read as no connection.
  it('git speaks English to the clone and the probe, whatever the machine\'s language', async () => {
    const german = { ...process.env, LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8', LC_MESSAGES: 'de_DE.UTF-8', LANGUAGE: 'de' }
    const git = await fakeGit(`if [ "$LC_ALL" = C ]; then echo 'Receiving objects:  50% (5/10)' >&2; else echo 'Empfange Objekte:  50% (5/10)' >&2; fi\nexit 0`)
    const progress: unknown[] = []
    await cloneRepository('https://github.com/owner/repo', join(root, 'checkout'), german, { git, onProgress: n => progress.push(n) })
    expect(progress).toMatchObject([{ phase: 'receiving', percent: 50 }])
    const refusing = await fakeGit(`if [ "$LC_ALL" = C ]; then echo 'ERROR: Repository not found.' >&2; else echo 'FEHLER: Repository nicht gefunden.' >&2; fi\nexit 128`, 'ls-remote')
    await expect(probeWayIn('https://github.com/owner/repo.git', { git: refusing, env: german })).rejects.toBeInstanceOf(RepositoryAccessError)
  }, 20_000)

  it('the marker is written before git ends', async () => {
    const staging = join(root, '.harness-clone-x')
    await mkdir(staging)
    const marker = join(staging, 'owner.json'), seen = join(root, 'seen')
    // Git waits (bounded) for its marker, and says whether it was there while it ran.
    const git = await fakeGit(`i=0\nwhile [ ! -f '${marker}' ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done\n[ -f '${marker}' ] && touch '${seen}'\nexit 0`)
    let spawned: RunningGit | undefined
    await cloneRepository('https://github.com/owner/repo', join(staging, 'checkout'), process.env, { git,
      onSpawn: running => { spawned = running; void writeCloneMarker(staging, running.pid!) } })
    expect(spawned?.pid).toBe(Number(await readFile(join(root, 'pid'), 'utf8')))
    await expect(spawned!.closed).resolves.toBeUndefined()
    expect(await readdir(root)).toContain('seen')
  }, 20_000)

  // #5664 review I1: Cancel pressed as the bar reached 100 % removed the staging while its checkout was being renamed into
  // place, and killed git's pid after git had ended.
  it('a Cancel once git has ended lets the move finish, and kills nothing', async () => {
    const git = await fakeGit(['dest="$7"', 'mkdir -p "$dest/.git"',
      'i=0; while [ $i -lt 50 ]; do echo $i > "$dest/file-$i"; i=$((i+1)); done', 'exit 0'].join('\n'))
    let release!: () => void
    const held = new Promise<void>(next => { release = next })
    const moving = vi.fn()
    const { rename } = await import('node:fs/promises')
    const destination = join(root, 'repo')
    const run = cloneRun({ destination, repository: 'o/repo', url: 'https://github.com/o/repo.git' }, () => {}, { git, probe: async () => {},
      rename: async (from: string, to: string) => { moving(); await held; await rename(from, to) } })
    await vi.waitFor(() => expect(moving).toHaveBeenCalled(), { timeout: 10_000, interval: 20 })
    vi.mocked(stopTree).mockClear()
    await run.stop()
    release()
    await expect(run.done).resolves.toMatchObject({ cwd: destination })
    expect(stopTree).not.toHaveBeenCalled()
    expect((await readdir(destination)).sort()).toEqual(['.git', ...Array.from({ length: 50 }, (_, i) => `file-${i}`)].sort())
    await vi.waitFor(async () => expect((await readdir(root)).filter(name => name.startsWith('.harness-clone-'))).toEqual([]),
      { timeout: 5000, interval: 20 })
  }, 20_000)

  it.each([
    ['refused', async () => 'taskkill exit 1 · 0 B'],
    ['never answered', () => new Promise<string | null>(() => {})],
  ])('a Cancel whose kill is %s fails the clone, and what git then finishes is never moved into place', async (_how, kill) => {
    const go = join(root, 'go'), destination = join(root, 'repo')
    const git = await fakeGit(`mkdir -p "$7/.git"\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\nexit 0`)
    const stagings = async () => (await readdir(root)).filter(name => name.startsWith('.harness-clone-'))
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const clones = createProjectClones({ log: () => {}, run: (job, progress) => cloneRun(job, progress, { git, probe: answered }) })
    const created = clones.prepare({ destination, repository: 'o/repo', url: 'https://github.com/o/repo.git' }).then(() => null, (error: unknown) => error)
    try {
      await vi.waitFor(async () => expect(await readdir(join(root, (await stagings())[0]!, 'checkout'))).toEqual(['.git']), { timeout: 5000, interval: 20 })
      vi.mocked(stopTree).mockImplementationOnce(kill)
      // The two waits of a Cancel, for git's close and for the run's end: the clock alone is the test's.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const answer = vi.fn()
      void clones.cancel(destination).then(answer)
      await vi.advanceTimersByTimeAsync(CANCEL_CLOSE_MS)
      await vi.advanceTimersByTimeAsync(CANCEL_CLOSE_MS)
      vi.useRealTimers()
      expect(answer).toHaveBeenCalledWith({ cancelled: false })
      expect(await created).toMatchObject({ code: 'CLONE_FAILED', message: 'Could not stop git on the selected machine. It may still be running.' })
      expect(said.mock.calls.map(call => String(call[0]))).toContain('[project] a clone\'s git did not stop')
    } finally {
      vi.useRealTimers()
      said.mockRestore()
      await writeFile(go, '')
    }
    await vi.waitFor(async () => expect(await stagings()).toEqual([]), { timeout: 5000, interval: 20 })
    expect(await readdir(root)).not.toContain('repo')
  }, 20_000)

  // #5664 review M3: a Cancel during `connecting` waited out the probe (up to 15 s), past the Desktop's own wait.
  it('a Cancel while a way in is asked ends the run at once, and stops the probe\'s git', async () => {
    const probing = vi.fn()
    const run = cloneRun({ destination: join(root, 'repo'), repository: 'o/repo', url: 'https://github.com/o/repo.git' }, () => {},
      { probe: () => { probing(); return new Promise<void>(() => {}) } })
    await vi.waitFor(() => expect(probing).toHaveBeenCalled())
    const asked = Date.now()
    await run.stop()
    await expect(run.done).rejects.toMatchObject({ code: 'CLONE_CANCELLED' })
    expect(Date.now() - asked).toBeLessThan(1000)

    // Its child is there before the Cancel: a kill of the group as the shell forks can miss the child being made (4 of
    // 300 on macOS), which then ran out its 30 s.
    const started = join(root, 'started')
    const git = await fakeGit(`sleep 30 &\n: > '${started}'\nwait`, 'ls-remote')
    const abort = new AbortController()
    const probe = probeWayIn('https://github.com/owner/repo.git', { git, signal: abort.signal }).catch((error: unknown) => error)
    // Not 0: the shell may have made its pid file and not yet written it, and a kill of group 0 is this process's own.
    const pid = await vi.waitFor(async () => {
      await readFile(started)
      const read = Number(await readFile(join(root, 'pid'), 'utf8'))
      expect(read).toBeGreaterThan(0)
      return read
    }, { timeout: 5000, interval: 20 })
    abort.abort()
    expect(await probe).toMatchObject({ code: 'CLONE_CANCELLED' })
    await vi.waitFor(() => expect(groupRunning(pid)).toBe(false), { timeout: 5000, interval: 50 })
  }, 20_000)

  // #5664 review M8: a staging the end of a run could not remove was dropped in silence, filling the disk unseen.
  it.skipIf(process.platform === 'win32')('a staging that cannot be removed is said in the log, by its code alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let locked = ''
    const run = cloneRun({ destination: join(root, 'repo'), repository: 'o/repo', url: 'https://github.com/o/repo.git' }, () => {}, {
      probe: async () => {},
      clone: async (_url: string, checkout: string) => {
        locked = join(checkout, 'locked')
        await mkdir(locked, { recursive: true })
        await writeFile(join(locked, 'file'), 'x')
        await chmod(locked, 0o500)
        throw new ProjectFolderError('CLONE_FAILED', 'failed')
      } })
    try {
      await expect(run.done).rejects.toMatchObject({ code: 'CLONE_FAILED' })
      expect(warn.mock.calls.map(call => String(call[0]))).toContain('[project] could not remove a clone\'s staging · EACCES')
    } finally {
      warn.mockRestore()
      await chmod(locked, 0o700)
    }
  })

  it('a scanner holding a file is waited out', async () => {
    const checkout = join(root, 'staging', 'checkout'), destination = join(root, 'repo')
    await mkdir(checkout, { recursive: true })
    const busy = (code: string) => Object.assign(new Error(code), { code })
    let refusals = 2
    const rename = vi.fn(async (from: string, to: string) => {
      if (refusals-- > 0) throw busy('EBUSY')
      await (await import('node:fs/promises')).rename(from, to)
    })
    await moveIntoPlace(checkout, destination, { rename, gapMs: 0, platform: 'win32' })
    expect(rename).toHaveBeenCalledTimes(3)
    expect(await readdir(root)).toEqual(['repo', 'staging'])
    const held = vi.fn(async () => { throw busy('EPERM') })
    await expect(moveIntoPlace(checkout, join(root, 'other'), { rename: held, gapMs: 0, platform: 'win32' })).rejects.toMatchObject({ code: 'CLONE_FAILED' })
    expect(held).toHaveBeenCalledTimes(5)
    // Elsewhere nothing holds a file that way: a refusal is the answer.
    const once = vi.fn(async () => { throw busy('EPERM') })
    await expect(moveIntoPlace(checkout, join(root, 'other'), { rename: once, gapMs: 0, platform: 'darwin' })).rejects.toMatchObject({ code: 'EPERM' })
    expect(once).toHaveBeenCalledOnce()
  })

  it('a full disk says so', () => {
    expect(cloneFailure('Receiving objects:  40%\nfatal: write error: No space left on device\nfatal: index-pack failed'))
      .toMatchObject({ code: 'CLONE_DISK_FULL', message: 'The disk is full. Free some space, then retry.' })
  })

  it('long paths on Windows', async () => {
    const argv = join(root, 'argv')
    const git = join(root, 'argv-git')
    writeExecutable(git, `#!/bin/sh\n[ -f '${argv}' ] || echo "$@" > '${argv}'\nexit 0\n`)
    await cloneRepository('https://github.com/owner/repo', join(root, 'a'), process.env, { git, platform: 'win32' })
    expect(await readFile(argv, 'utf8')).toMatch(/^-c core\.longpaths=true clone -c core\.longpaths=true --progress /)
    await rm(argv)
    await cloneRepository('https://github.com/owner/repo', join(root, 'b'), process.env, { git, platform: 'darwin' })
    expect(await readFile(argv, 'utf8')).toMatch(/^clone --progress /)
  }, 20_000)

  // `git -c … clone` sets it for that one command: the agent's own `git status` in the project then could not read its
  // long files on Windows ("Filename too long"). Git keeps the setting on any platform, so it is read back here.
  it('long paths stay on in the project, for every git that runs there later', async () => {
    const origin = await originWithBranches(root)
    await cloneRepository(`file://${origin}`, join(root, 'windows'), isolatedGit, { platform: 'win32' })
    expect(gitIn(join(root, 'windows'), 'config', '--local', '--default', 'unset', 'core.longpaths')).toBe('true')
    await cloneRepository(`file://${origin}`, join(root, 'mac'), isolatedGit, { platform: 'darwin' })
    expect(gitIn(join(root, 'mac'), 'config', '--local', '--default', 'unset', 'core.longpaths')).toBe('unset')
  }, 60_000)
})
