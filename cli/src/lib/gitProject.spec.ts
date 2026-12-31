import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { encryptDownFrame, encryptRpcResult } from './e2ee/applicationFrames.js'
import { placeholderBranch, sessionBranchNames, worktreeFolderName } from './branchNames.js'
import { nameBranchAfterSession } from './branchNaming.js'
import { validProjectPath } from './projectPath.js'
import { prepareGitProject, readGitProject, stopTree } from './gitProject.js'
import { prepareGitFolder } from './gitProjectFolder.js'
import { parseProjectFolder, type GitProjectFolder } from './projectFolder.js'
import { engineSessionTitle, namingTitle } from './sessionTitle.js'
import { systemProgram } from './windows/powershell.js'
import { writeExecutable } from '../testing/executableFixture.js'

// gitPath keeps the git it finds for the process, and asks the login shell when PATH has none; these tests change PATH
// between runs, so each run looks on PATH alone, again. The git is this computer's, even where a test stubs the platform.
vi.mock('./gitOnPath.js', async (original) => {
  const real = await original<typeof import('./gitOnPath.js')>()
  const platform = process.platform
  return { ...real, gitPath: () => real.createProgramPath('git', () => real.findGit({ platform, loginShell: async () => null }))() }
})

const exec = promisify(execFile)
// The fence is under test: the opt-out, set in the environment this runs in, would lift it.
const unrestricted = env.HARNESS_FS_BROWSE_UNRESTRICTED
beforeEach(() => { env.HARNESS_FS_BROWSE_UNRESTRICTED = undefined })
afterEach(() => { env.HARNESS_FS_BROWSE_UNRESTRICTED = unrestricted })
// Real Git, several worktrees a test: slower than the default 5s under a full, parallel run.
describe('launch Git preparation', { timeout: 30_000 }, () => {
  let root: string, repo: string
  const git = async (...args: string[]) => (await exec('git', ['-C', repo, ...args])).stdout.trim()
  /** The fixture builds its repos in the temp directory, outside the browsable home, so each read
   *  names that root — exactly as the daemon names the workspaces its agents are running in. */
  const read = (path: string, options: { refresh?: boolean } = {}) =>
    readGitProject(path, { ...options, knownRoots: [root] })
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harness-git-test-'))
    repo = join(root, 'project with spaces')
    await mkdir(repo)
    await git('init', '-b', 'main')
    await git('config', 'user.name', 'Test')
    await git('config', 'user.email', 'test@example.invalid')
    await git('config', 'commit.gpgsign', 'false')
    await git('config', 'core.hooksPath', '/dev/null')
    await mkdir(join(repo, 'src'))
    await writeFile(join(repo, 'src', 'value'), 'main')
    await git('add', '.')
    await git('commit', '-m', 'initial')
    await git('switch', '-c', 'feature')
    await writeFile(join(repo, 'src', 'value'), 'feature')
    await git('commit', '-am', 'feature')
    await git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature')
    await git('switch', 'main')
  })
  afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })
  const options = () => ({ root: join(root, 'harnesses'), label: 'Codex', now: () => new Date(2026, 8, 21, 12, 0) })
  const prepare = (source: 'worktree' | 'branch', branchRef = 'refs/heads/feature', path = repo, extra: Record<string, unknown> = {}) =>
    prepareGitFolder(parseProjectFolder({ projectSource: source, gitSource: path, branchRef, ...extra }) as GitProjectFolder, options())
  const worktrees = () => join(root, 'harnesses', 'worktrees', 'project with spaces')
  const current = async (path: string) => (await exec('git', ['-C', path, 'branch', '--show-current'])).stdout.trim()

  it('encrypts Git metadata requests and replies', () => {
    expect(encryptDownFrame('git_project_info')).toBe(true)
    expect(encryptRpcResult('git_project_info_result')).toBe(true)
  })

  it('never runs a program the repository names as its fsmonitor', async () => {
    const marker = join(root, 'fsmonitor-ran')
    const hook = join(root, 'fsmonitor.sh')
    await writeFile(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    await git('config', 'core.fsmonitor', hook)
    await read(repo)
    await prepare('branch', 'refs/heads/feature')
    await expect(readFile(marker)).rejects.toThrow()
  })

  it('reads local and remote branches without switching or creating anything', async () => {
    expect(await read(repo)).toMatchObject({ isGit: true, branch: 'main', branches: [
      { ref: 'refs/heads/feature', name: 'feature', remote: false },
      { ref: 'refs/heads/main', name: 'main', remote: false },
      { ref: 'refs/remotes/origin/feature', name: 'origin/feature', remote: true },
    ] })
    expect(await git('branch', '--show-current')).toBe('main')
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('harness/')
    expect(await read(root)).toMatchObject({ isGit: false })
    expect(await read('relative/path')).toEqual({ error: 'INVALID_PATH' })
  })

  it('runs git only inside the browsable home and the workspaces it was given', async () => {
    // No known roots: the fixture's repo is in the temp directory, outside the home folder.
    expect(await readGitProject(repo)).toEqual({ error: 'FORBIDDEN' })
    expect(await readGitProject(repo, { knownRoots: [root] })).toMatchObject({ isGit: true })
    // Named inside an allowed root, pointing outside it: the real path is what decides.
    const outside = await mkdtemp(join(tmpdir(), 'harness-git-outside-'))
    const allowed = await mkdtemp(join(tmpdir(), 'harness-git-allowed-'))
    try {
      await symlink(repo, join(allowed, 'link'))
      expect(await readGitProject(join(allowed, 'link'), { knownRoots: [allowed] })).toEqual({ error: 'FORBIDDEN' })
      // Gone, not refused: a deleted folder answers the way running git in it always did.
      expect(await readGitProject(join(outside, 'gone'), { knownRoots: [outside] })).toEqual({ isGit: false, branches: [] })
    } finally {
      await rm(outside, { recursive: true, force: true })
      await rm(allowed, { recursive: true, force: true })
    }
  })

  it('reads a repository outside the home for the account\'s owner, and for nobody else', async () => {
    expect(await readGitProject(repo, { anywhere: true })).toMatchObject({ isGit: true, branch: 'main' })
    expect(await readGitProject(repo, { anywhere: false })).toEqual({ error: 'FORBIDDEN' })
  })

  it('outside the home, looks for branches on its remote, unless its own settings name a program for that', async () => {
    const remote = join(root, 'remote.git'), ran = join(root, 'ran'), program = join(root, 'program')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', remote)
    expect(await readGitProject(repo, { anywhere: true, refresh: true })).toMatchObject({ isGit: true, refreshed: true })
    writeExecutable(program, `#!/bin/sh\necho ran >> '${ran}'\n`)
    for (const [key, value] of [['remote.origin.uploadpack', program], ['core.sshCommand', program], ['credential.helper', `!${program}`],
      ['credential.https://example.invalid.helper', `!${program}`], ['core.askPass', program], ['core.gitProxy', program], ['protocol.ext.allow', 'always'], ['remote.origin.vcs', 'x'],
      // Nor is it asked by a way the repository chose, on which a sign-in of the person's own could be read.
      ['http.proxy', 'http://nowhere.invalid'], ['http.sslVerify', 'false'], ['http.https://example.invalid.sslCAInfo', 'x'], ['remote.origin.proxy', 'http://nowhere.invalid']] as const) {
      await git('config', key, value)
      // The saved ones are all there, and the picker says that they could not be refreshed.
      expect(await readGitProject(repo, { anywhere: true, refresh: true }), key).toMatchObject({ isGit: true, branch: 'main', refreshed: false })
      await git('config', '--unset', key)
    }
    await expect(readFile(ran)).rejects.toMatchObject({ code: 'ENOENT' })
    // What a clone and its branches write there stops nothing.
    for (const [key, value] of [['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], ['remote.origin.tagOpt', '--no-tags'], ['remote.origin.gh-resolved', 'base'], ['remote.pushDefault', 'origin'],
      ['branch.main.remote', 'origin'], ['user.name', 'A'], ['core.ignoreCase', 'true'], ['lfs.repositoryformatversion', '0']] as const) await git('config', key, value)
    expect(await readGitProject(repo, { anywhere: true, refresh: true })).toMatchObject({ refreshed: true })
    // Where an agent of theirs runs, as in the home: a key of its own for ssh is what they set there.
    await git('config', 'core.sshCommand', 'ssh')
    expect(await readGitProject(repo, { knownRoots: [root], anywhere: true, refresh: true })).toMatchObject({ refreshed: true })
    expect(await readGitProject(repo, { anywhere: true, refresh: true })).toMatchObject({ refreshed: false })
  })

  it('reads repositories by their own folder only: one laid out inside a project is no project', async () => {
    const sub = join(repo, 'sub')
    await git('init', '--bare', sub)
    for (const [key, value] of [['core.bare', 'false'], ['core.worktree', '.']] as const) await exec('git', ['--git-dir', sub, 'config', key, value])
    expect(await readGitProject(sub, { knownRoots: [root], anywhere: true })).toEqual({ isGit: false, branches: [] })
    // The project itself, and a working copy of a repository that has none of its own, are read as ever.
    expect(await readGitProject(repo, { knownRoots: [root], anywhere: true })).toMatchObject({ isGit: true, branch: 'main' })
    const bare = join(root, 'bare.git'), copy = join(root, 'copy')
    await git('clone', '--bare', repo, bare)
    await exec('git', ['-C', bare, 'worktree', 'add', copy, 'main'])
    expect(await readGitProject(copy, { knownRoots: [root], anywhere: true })).toMatchObject({ isGit: true, branch: 'main' })
  })

  it('a repository in a folder shared for edit is refreshed as one outside the home, a working copy of it elsewhere too', async () => {
    const remote = join(root, 'remote.git'), copy = join(root, 'copy')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', remote)
    await git('worktree', 'add', copy, 'feature')
    const refreshed = async (path: string, shared: () => string[]) =>
      (await readGitProject(path, { knownRoots: [root], anywhere: true, refresh: true, sharedForEdit: shared }) as { refreshed?: boolean }).refreshed
    // Nothing chosen by its own settings: it is asked, shared or not.
    expect(await refreshed(repo, () => [repo])).toBe(true)
    await git('config', 'core.sshCommand', 'ssh')
    expect(await refreshed(repo, () => [])).toBe(true)
    expect(await refreshed(repo, () => [join(root, 'other')])).toBe(true)
    expect(await refreshed(repo, () => [repo])).toBe(false)
    expect(await refreshed(join(repo, 'src'), () => [join(repo, 'src')])).toBe(false)
    expect(await refreshed(copy, () => [repo])).toBe(false)
    expect(await refreshed(repo, () => { throw new Error('unreadable') })).toBe(false)
  })

  it('starts no program of a repository for somebody the computer is shared with, there too', async () => {
    const remote = join(root, 'remote.git'), ran = join(root, 'ran'), program = join(root, 'program')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', remote)
    expect(await read(repo, { refresh: true })).toMatchObject({ refreshed: true })
    writeExecutable(program, `#!/bin/sh\necho ran >> '${ran}'\nexec git-upload-pack "$@"\n`)
    await git('config', 'remote.origin.uploadpack', program)
    expect(await readGitProject(repo, { knownRoots: [root], anywhere: false, refresh: true })).toMatchObject({ isGit: true, branch: 'main', refreshed: false })
    await expect(readFile(ran)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('discovers a newly pushed branch without fetching objects, then fetches only on Start', async () => {
    const remote = join(root, 'remote.git')
    const clone = join(root, 'other computer')
    await git('clone', '--bare', repo, remote)
    await git('clone', '--no-local', '--single-branch', '--branch', 'main', remote, clone)
    const there = async (...args: string[]) => (await exec('git', ['-C', clone, ...args])).stdout.trim()
    await git('remote', 'add', 'origin', remote)
    await git('switch', '-c', 'feat/toolbar-onboarding')
    await writeFile(join(repo, 'src', 'value'), 'new remote work')
    await git('commit', '-am', 'new work')
    await git('push', 'origin', 'feat/toolbar-onboarding')
    await writeFile(join(clone, 'src', 'value'), 'unsaved local work')
    const refs = await there('show-ref')
    expect((await read(clone) as any).branches.map((b: any) => b.name)).not.toContain('origin/feat/toolbar-onboarding')
    const info = await read(clone, { refresh: true })
    expect(info).toMatchObject({ refreshed: true, branch: 'main', branches: expect.arrayContaining([
      { ref: 'refs/remotes/origin/feat/toolbar-onboarding', name: 'origin/feat/toolbar-onboarding', remote: true },
    ]) })
    expect(await there('show-ref')).toBe(refs)
    expect(await readFile(join(clone, 'src', 'value'), 'utf8')).toBe('unsaved local work')
    const path = await prepare('worktree', 'refs/remotes/origin/feat/toolbar-onboarding', clone,
      { branchName: 'feat/toolbar-onboarding' })
    expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('new remote work')
    expect(await there('branch', '--show-current')).toBe('main')
  })

  it('keeps saved branches from unreachable remotes and refreshes the others', async () => {
    const remote = join(root, 'remote.git')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', join(root, 'missing.git'))
    await git('remote', 'add', 'upstream', remote)
    const info = await read(repo, { refresh: true })
    expect(info).toMatchObject({ refreshed: false, branches: expect.arrayContaining([
      { ref: 'refs/remotes/origin/feature', name: 'origin/feature', remote: true },
      { ref: 'refs/remotes/upstream/main', name: 'upstream/main', remote: true },
    ]) })
    expect(await git('branch', '--show-current')).toBe('main')
  })

  it.skipIf(process.platform === 'win32')('asks a remote once for all who refresh a repository at one time, from any working copy of it', async () => {
    const remote = join(root, 'remote.git'), copy = join(root, 'copy'), asked = join(root, 'asked'), answer = join(root, 'answer')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', remote)
    await git('worktree', 'add', copy, 'feature')
    // Notes that it was asked, and answers once told to.
    await writeFile(answer, `#!/bin/sh\necho x >> '${asked}'\nwhile [ ! -f '${asked}.go' ]; do sleep 0.05; done\nexec git-upload-pack "$@"\n`, { mode: 0o755 })
    await git('config', 'remote.origin.uploadpack', answer)
    const refresh = (path: string) => readGitProject(path, { knownRoots: [root], anywhere: true, refresh: true })
    const first = refresh(repo)
    await vi.waitFor(async () => { expect(await readFile(asked, 'utf8')).toBe('x\n') }, { timeout: 20_000 })
    const others = [refresh(repo), refresh(copy)]
    // Both have joined the one that waits once a read that asks nothing, begun after them, has come back.
    await read(repo)
    await writeFile(`${asked}.go`, '')
    for (const info of await Promise.all([first, ...others])) expect(info).toMatchObject({ refreshed: true })
    expect(await readFile(asked, 'utf8')).toBe('x\n')
  })

  it.skipIf(process.platform === 'win32')('keeps the saved branches of a remote that does not answer in its time', async () => {
    const silent = join(root, 'silent')
    await writeFile(silent, '#!/bin/sh\nexec sleep 12\n', { mode: 0o755 })
    await git('remote', 'add', 'origin', repo)
    await git('config', 'remote.origin.uploadpack', silent)
    expect(await readGitProject(repo, { knownRoots: [root], anywhere: true, refresh: true })).toMatchObject({ refreshed: false,
      branches: expect.arrayContaining([{ ref: 'refs/remotes/origin/feature', name: 'origin/feature', remote: true }]) })
  })

  it('removes deleted remote choices after a successful lookup without changing saved refs', async () => {
    const remote = join(root, 'remote.git')
    await git('clone', '--bare', repo, remote)
    await git('remote', 'add', 'origin', remote)
    await exec('git', ['-C', remote, 'branch', '-D', 'feature'])
    const info = await read(repo, { refresh: true }) as { branches: Array<{ name: string }> }
    expect(info.branches.map(b => b.name)).toContain('feature')
    expect(info.branches.map(b => b.name)).not.toContain('origin/feature')
    expect(await git('show-ref', '--verify', 'refs/remotes/origin/feature')).toBeTruthy()
  })

  it('starts concurrent worktrees on distinct branches from the chosen ref and preserves dirty source files', async () => {
    await writeFile(join(repo, 'src', 'value'), 'my uncommitted work')
    const paths = await Promise.all([prepare('worktree'), prepare('worktree', 'refs/remotes/origin/feature')])
    expect(new Set(paths).size).toBe(2)
    const branches = []
    for (const path of paths) {
      expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('feature')
      const branch = (await exec('git', ['-C', path, 'branch', '--show-current'])).stdout.trim()
      expect(branch).toMatch(/^[a-z]+-[a-z]+(-\d+)?$/)
      branches.push(branch)
    }
    expect(new Set(branches).size).toBe(2)
    expect(await readFile(join(repo, 'src', 'value'), 'utf8')).toBe('my uncommitted work')
    expect(await git('branch', '--show-current')).toBe('main')
  })

  describe('concurrent starts take turns per repository', () => {
    const log = () => join(root, 'worktree-adds.log')
    /** git as the daemon runs it, writing `start <repo>` and `end <repo>` around each `worktree add` and `branch -m`. With
     *  PEER_WAIT set, each waits (at most PEER_WAIT seconds by the clock, however long a turn of the wait takes under load)
     *  until another has started, so two that run at once are seen to. */
    beforeEach(async () => {
      const realGit = (await exec('sh', ['-c', 'command -v git'])).stdout.trim()
      const bin = join(root, 'bin')
      await mkdir(bin)
      writeExecutable(join(bin, 'git'), `#!/bin/sh
case " $* " in *" worktree add "*|*" branch -m "*)
  repo=; prev=; for arg in "$@"; do [ "$prev" = -C ] && repo=$arg; prev=$arg; done
  echo "start $repo" >> '${log()}'
  if [ -n "$PEER_WAIT" ]; then end=$(($(date +%s) + PEER_WAIT)); while [ "$(grep -c '^start' '${log()}')" -lt 2 ] && [ "$(date +%s)" -lt $end ]; do sleep 0.11; done; fi
  '${realGit}' "$@"; code=$?
  echo "end $repo" >> '${log()}'
  exit $code;;
esac
exec '${realGit}' "$@"
`)
      vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
    })
    const lines = async () => (await readFile(log(), 'utf8')).trim().split('\n')

    // 2026-11-11: two adds at once in one repository, and one read the other's half-written .git/worktrees/<name> ("fatal:
    // failed to read .../commondir"), exit 128, WORKTREE_FAILED. Starts that draw the same made-up name both start, too.
    it('all start, on distinct branches, one worktree add at a time', async () => {
      const harnesses = join(root, 'harnesses')
      const paths = await Promise.all(Array.from({ length: 4 }, () =>
        prepareGitProject(repo, { root: harnesses, worktree: true, ref: 'refs/heads/feature', pick: () => 0 })))
      const branches = await Promise.all(paths.map(current))
      expect(new Set(branches)).toEqual(new Set(['amber-badger', 'amber-badger-2', 'amber-badger-3', 'amber-badger-4']))
      for (const branch of branches) expect(await git('config', '--get', `branch.${branch}.harness`)).toBe('placeholder')
      for (const path of paths) expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('feature')
      expect((await lines()).map(line => line.split(' ')[0])).toEqual(['start', 'end', 'start', 'end', 'start', 'end', 'start', 'end'])
    })

    it('with a branch named after its session, in turn', async () => {
      const harnesses = join(root, 'harnesses')
      const made = await prepareGitProject(repo, { root: harnesses, worktree: true, pick: () => 0 })
      await rm(log())
      // Well inside the rename's own 10 s (branchNaming.ts).
      vi.stubEnv('PEER_WAIT', '3')
      // The rename first, and the start asked while its git waits for a peer: the turn holds the start back, so the
      // rename's git waits its whole time, here each of its turns as long as a loaded Mac took one (#4961).
      const renamed = nameBranchAfterSession(made, 'Fix the login page')
      for (let tries = 0; !(await readFile(log(), 'utf8').catch(() => '')).includes('start') && tries < 750; tries++) await delay(20)
      const [named] = await Promise.all([renamed, prepareGitProject(repo, { root: harnesses, worktree: true, branchName: 'other' })])
      expect(named).toBe('login')
      expect(await git('config', '--get', 'branch.other.harness')).toBe('created')
      expect((await lines()).map(line => line.split(' ')[0])).toEqual(['start', 'end', 'start', 'end'])
    })

    it('in different repositories at once', async () => {
      vi.stubEnv('PEER_WAIT', '10')
      const other = join(root, 'other')
      await exec('git', ['clone', '--quiet', repo, other])
      const harnesses = join(root, 'harnesses')
      await Promise.all([repo, other].map(source => prepareGitProject(source, { root: harnesses, worktree: true, branchName: 'both' })))
      expect((await lines()).map(line => line.split(' ')[0])).toEqual(['start', 'start', 'end', 'end'])
    })
  })

  it('makes up a two-word branch no branch uses, in a folder named for it, grouped by repository', async () => {
    expect(placeholderBranch([], () => 0)).toBe('amber-badger')
    expect(placeholderBranch(['refs/heads/amber-badger', 'amber-badger-2'], () => 0)).toBe('amber-badger-3')
    expect(worktreeFolderName('deehw/brave-otter')).toBe('brave-otter')
    expect(worktreeFolderName('fix/login page')).toBe('loginpage')
    // Two words when both carry the meaning.
    expect(sessionBranchNames('Worktree and branches organization')).toEqual(['worktree-branches', 'worktree-branches-organization'])
    expect(sessionBranchNames('Fix the harness list order')).toEqual(['harness-list', 'harness-list-order'])
    expect(sessionBranchNames('Add dark mode to settings')).toEqual(['dark-mode', 'dark-mode-settings'])
    expect(sessionBranchNames('Review and fix flaky tests')).toEqual(['flaky-tests'])
    expect(sessionBranchNames('Portable harnesses, launch models')).toEqual(['portable-harnesses', 'portable-harnesses-launch'])
    expect(sessionBranchNames('Release 0.3.1 notes')).toEqual(['release-notes'])
    expect(sessionBranchNames('Café résumé')).toEqual(['cafe-resume'])
    // One word when the second is generic, the two-word name kept for a clash.
    expect(sessionBranchNames('✳ Fix: the login page — redirects twice?')).toEqual(['login', 'login-page', 'login-page-redirects'])
    expect(sessionBranchNames('Onboarding experience')).toEqual(['onboarding', 'onboarding-experience'])
    expect(sessionBranchNames('UI polish')).toEqual(['ui', 'ui-polish'])
    // One word when that is all the title has.
    expect(sessionBranchNames('Onboarding')).toEqual(['onboarding'])
    expect(sessionBranchNames('Fix')).toEqual(['fix'])
    expect(sessionBranchNames('0.3.1')).toEqual(['0-3', '0-3-1'])
    expect(sessionBranchNames('a'.repeat(30) + ' ' + 'b'.repeat(30))).toEqual(['a'.repeat(24) + '-' + 'b'.repeat(24)])
    // Real session titles from Claude Code, Codex and this repository's PRs (2026-09-25).
    for (const [title, name] of [
      ['Catch up on autonomous-grid', 'autonomous-grid'],
      ['ok catch up on this landing page. we', 'landing'],
      ['Look at my Chrome. Open the file, au', 'chrome'],
      ['What time is it', 'time'],
      ['Build simple Pacman game', 'pacman-game'],
      ['Respond to greeting', 'greeting'],
      ['Define GPU Pod concept', 'gpu-pod'],
      ['Research roleplay app names', 'roleplay-app'],
      ['Device stuck issue', 'device-stuck'],
      ['Harness landing page redesign', 'harness-landing'],
      ['Review inventory protection', 'inventory-protection'],
      ['Remove Grid desktop app', 'grid-desktop'],
      ['feat(cli): add a Requesty preset to saved APIs', 'requesty-preset'],
      ['perf(desktop): redraw only terminal lines that changed', 'redraw-terminal'],
      ['fix(cli): unlink a linked dsh on remove instead of rmSync', 'unlink-linked'],
      ['feat(harnesses): add eight interactive experiences', 'interactive-experiences'],
      ['feat(login): record whether a sign-in came from the terminal', 'sign-in'],
      ['Study autonomous-code repo', 'autonomous-code'],
      ['8-bit CPU Fibonacci on iCEBreaker', '8-bit'],
      ['Restore split-right and split-down pane controls', 'split-right'],
      ['App auto-opening extra tabs', 'app-auto'],
      ['Explore print-in-place uses', 'print-place'],
      ['desktop: an on-screen banner for the same two moments', 'desktop'],
      ['Harness on-off switch', 'harness-switch'],
      ['Simplify Cmd-P with single-line results', 'cmd-p'],
      ['Give Harness Monitor its stacked-terminal identity', 'harness-monitor'],
      ['ci: CI and release workflows', 'ci-release'],
      ['catch up', 'catch'],
    ] as const) expect(sessionBranchNames(title)[0], title).toBe(name)
    expect(sessionBranchNames('The and of')).toEqual([])
    expect(sessionBranchNames('✳ ✳')).toEqual([])
    expect(sessionBranchNames(null)).toEqual([])
    const made = [await prepare('worktree'), await prepare('worktree')]
    expect(new Set(made).size).toBe(2)
    for (const path of made) {
      const branch = await current(path)
      expect(branch).toMatch(/^[a-z]+-[a-z]+(-\d+)?$/)
      expect(path).toBe(join(worktrees(), worktreeFolderName(branch)))
      expect(await git('config', '--get', `branch.${branch}.harness`)).toBe('placeholder')
    }
  })

  it('says a branch it could not mark as Harness\'s by the failure\'s kind, never the branch a person named', async () => {
    // A held lock on the repository's config: the mark, the one config write of this start, fails.
    await writeFile(join(repo, '.git', 'config.lock'), '')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const named = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'fix/sentinel-login' })
      expect(await current(named)).toBe('fix/sentinel-login')
      const lines = error.mock.calls.map(call => call.map(String).join(' '))
      expect(lines.join('\n')).not.toContain('sentinel')
      expect(lines).toEqual(["[worktree] could not mark its branch as Harness's, so it is not renamed after its session: Error"])
    } finally {
      error.mockRestore()
    }
  })

  it('creates a named branch once, and refuses names Git would not take', async () => {
    const named = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'fix/login' })
    expect(named).toBe(join(worktrees(), 'login'))
    expect(await current(named)).toBe('fix/login')
    expect(await git('config', '--get', 'branch.fix/login.harness')).toBe('created')
    const made = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'quiet-owl', branchMode: 'placeholder' })
    expect(await current(made)).toBe('quiet-owl')
    expect(await git('config', '--get', 'branch.quiet-owl.harness')).toBe('placeholder')
    const info = await read(repo) as { branches: Array<{ name: string; harness?: true }> }
    expect(info.branches.filter(b => b.harness).map(b => b.name).sort()).toEqual(['fix/login', 'quiet-owl'])
    await expect(prepare('worktree', 'refs/heads/feature', repo, { branchName: 'fix/login' })).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
    await expect(prepare('worktree', 'refs/heads/feature', repo, { branchName: 'bad..name' })).rejects.toMatchObject({ code: 'INVALID_BRANCH' })
    for (const extra of [{ branchName: '-x' }, { branchName: 'a b' }, { branchName: 'ok', branchMode: 'other' }]) {
      expect(() => parseProjectFolder({ projectSource: 'worktree', gitSource: repo, ...extra })).toThrow()
    }
  })

  // Desktop makes the name up before the start and keeps it; the person never chose it, so taken is no refusal.
  it('gives a made-up worktree branch name that is already taken the next free number', async () => {
    await git('branch', 'quiet-owl')
    await git('branch', 'quiet-owl-2')
    const made = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'quiet-owl', branchMode: 'placeholder' })
    expect(await current(made)).toBe('quiet-owl-3')
    expect(await git('config', '--get', 'branch.quiet-owl-3.harness')).toBe('placeholder')
  })

  it('makes a new branch for the folder itself, keeping its uncommitted work, and refuses one that exists', async () => {
    await writeFile(join(repo, 'src', 'value'), 'in progress')
    expect(await prepare('branch', 'refs/heads/login-fix', repo, { branchName: 'login-fix' })).toBe(repo)
    expect(await git('branch', '--show-current')).toBe('login-fix')
    expect(await readFile(join(repo, 'src', 'value'), 'utf8')).toBe('in progress')
    await expect(prepare('branch', 'refs/heads/feature', repo, { branchName: 'feature' })).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
    expect(() => parseProjectFolder({ projectSource: 'branch', gitSource: repo, branchRef: 'refs/heads/other', branchName: 'login-fix' })).toThrow()
  })

  it('names a made-up worktree branch after its session once, and never a pushed or chosen one', async () => {
    const path = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'quiet-owl', branchMode: 'placeholder' })
    expect(await nameBranchAfterSession(path, null)).toBeNull()
    expect(await nameBranchAfterSession(path, 'Worktree and branches organization')).toBe('worktree-branches')
    expect(await current(path)).toBe('worktree-branches')
    expect(await git('config', '--get', 'branch.worktree-branches.harness')).toBe('created')
    expect(await nameBranchAfterSession(path, 'A later name')).toBeNull()
    expect(await current(path)).toBe('worktree-branches')
    // Taken, with no third word to add: a number.
    const second = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'calm-fox', branchMode: 'placeholder' })
    expect(await nameBranchAfterSession(second, 'Fix the worktree branches')).toBe('worktree-branches-2')
    // A clash takes the fuller name, then a third word, then numbers the shortest.
    const named = async (title: string, placeholders: string[]) => {
      const out = []
      for (const branchName of placeholders) {
        const at = await prepare('worktree', 'refs/heads/feature', repo, { branchName, branchMode: 'placeholder' })
        out.push(await nameBranchAfterSession(at, title))
      }
      return out
    }
    expect(await named('Fix the login page', ['keen-lynx', 'tidy-heron', 'rosy-finch']))
      .toEqual(['login', 'login-page', 'login-2'])
    expect(await named('Harness monitor DDOS requests', ['warm-ibis', 'glad-crane', 'bold-lark']))
      .toEqual(['harness-monitor', 'harness-monitor-ddos', 'harness-monitor-2'])
    // A repository's own names are never taken, whatever the title says.
    // This repository has no `master`: only the reserved list keeps a session from taking it.
    expect(await git('branch', '--list', 'master')).toBe('')
    expect(await named('Master', ['sunny-moose'])).toEqual(['master-2'])
    // Case does not tell names apart: on macOS `Deploy` and `deploy` are one ref file.
    await git('update-ref', 'refs/remotes/origin/Deploy', 'main')
    expect(await named('Deploy', ['noble-reef'])).toEqual(['deploy-2'])
    // A name a remote has is taken too.
    const third = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'quiet-fox', branchMode: 'placeholder' })
    await git('update-ref', 'refs/remotes/origin/onboarding', 'main')
    expect(await nameBranchAfterSession(third, 'Onboarding experience')).toBe('onboarding-experience')
    const chosen = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'fix/mine' })
    expect(await nameBranchAfterSession(chosen, 'Anything')).toBeNull()
    const pushed = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'sunny-owl', branchMode: 'placeholder' })
    await git('config', 'branch.sunny-owl.remote', 'origin')
    expect(await nameBranchAfterSession(pushed, 'Anything')).toBeNull()
    expect(await current(pushed)).toBe('sunny-owl')
  })

  it('waits through Codex rename statuses before naming the worktree after its conversation', async () => {
    const path = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'quiet-owl', branchMode: 'placeholder' })
    const session = { engine: 'codex', sessionId: 'naming-test', codexHome: join(root, 'codex'), cwd: path }
    await writeFile(join(path, 'src', 'value'), 'work in progress')
    for (const status of ['Starting | quiet-owl', 'renaming... ⠹', 'renaming… ⠴']) {
      const title = namingTitle(engineSessionTitle(session, status), session)
      expect(await nameBranchAfterSession(path, title)).toBeNull()
      expect(await current(path)).toBe('quiet-owl')
      expect(await git('config', '--get', 'branch.quiet-owl.harness')).toBe('placeholder')
    }

    await mkdir(session.codexHome)
    await writeFile(join(session.codexHome, 'session_index.jsonl'), JSON.stringify({
      id: session.sessionId, thread_name: 'Discuss configurable harness agents',
    }) + '\n')
    const title = namingTitle(engineSessionTitle(session, 'renaming... ⠴'), session)
    expect(await nameBranchAfterSession(path, title)).toBe('configurable-harness')
    expect(await current(path)).toBe('configurable-harness')
    expect(await git('config', '--get', 'branch.configurable-harness.harness')).toBe('created')
    expect(await git('rev-parse', 'configurable-harness')).toBe(await git('rev-parse', 'feature'))
    expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('work in progress')
    expect(await nameBranchAfterSession(path, 'A later conversation title')).toBeNull()
    expect(await current(path)).toBe('configurable-harness')
  })

  it('checks out an existing branch as it is in a new worktree, once', async () => {
    await git('branch', 'topic', 'main')
    const path = await prepare('worktree', 'refs/heads/topic', repo, { branchName: 'topic', branchMode: 'existing' })
    expect(path).toBe(join(worktrees(), 'topic'))
    expect(await current(path)).toBe('topic')
    expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('main')
    await expect(prepare('worktree', 'refs/heads/topic', repo, { branchName: 'topic', branchMode: 'existing' }))
      .rejects.toMatchObject({ code: 'BRANCH_IN_USE' })
  })

  it('fetches a remote base first, reports the default, and tracks a remote branch under its own name', async () => {
    const origin = join(root, 'origin.git'), upstream = join(root, 'upstream')
    await exec('git', ['clone', '--quiet', '--bare', repo, origin])
    await git('remote', 'add', 'origin', origin)
    await git('fetch', '--quiet', 'origin')
    await git('remote', 'set-head', 'origin', 'main')
    expect(await read(repo)).toMatchObject({ defaultRef: 'refs/remotes/origin/main' })
    await exec('git', ['clone', '--quiet', origin, upstream])
    const up = (...args: string[]) => exec('git', ['-C', upstream, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args])
    await writeFile(join(upstream, 'src', 'value'), 'pushed')
    await up('commit', '-qam', 'pushed')
    await up('push', '--quiet', 'origin', 'main', 'main:fix/typo')
    await git('fetch', '--quiet', 'origin', 'fix/typo:refs/remotes/origin/fix/typo')
    const fresh = await prepare('worktree', 'refs/remotes/origin/main', repo, { branchName: 'harness/fresh' })
    expect(await readFile(join(fresh, 'src', 'value'), 'utf8')).toBe('pushed')
    await expect(exec('git', ['-C', fresh, 'rev-parse', '--abbrev-ref', '@{upstream}'])).rejects.toThrow()
    // A local branch starts from the newer of itself and its upstream.
    await git('branch', '--set-upstream-to=origin/main', 'main')
    await git('update-ref', 'refs/remotes/origin/main', 'main')
    const behind = await prepare('worktree', 'refs/heads/main', repo, { branchName: 'from-behind' })
    expect(await readFile(join(behind, 'src', 'value'), 'utf8')).toBe('pushed')
    await writeFile(join(repo, 'src', 'value'), 'local')
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qam', 'local')
    const ahead = await prepare('worktree', 'refs/heads/main', repo, { branchName: 'from-ahead' })
    expect(await readFile(join(ahead, 'src', 'value'), 'utf8')).toBe('local')
    const tracking = await prepare('worktree', 'refs/remotes/origin/fix/typo', repo, { branchName: 'fix/typo' })
    expect((await exec('git', ['-C', tracking, 'rev-parse', '--abbrev-ref', '@{upstream}'])).stdout.trim()).toBe('origin/fix/typo')
  })

  describe('a worktree whose git is slow or fails', () => {
    const harnesses = () => join(root, 'harnesses')
    const listed = () => git('worktree', 'list', '--porcelain')
    /** A file checked out through the `name` filter, whose smudge command is [smudge]. Set after the
     *  commit: `git add` needs no filter. */
    const filtered = async (name: string, smudge: string) => {
      await writeFile(join(repo, '.gitattributes'), `filtered filter=${name}\n`)
      await writeFile(join(repo, 'filtered'), 'content\n')
      await git('add', '.')
      await git('commit', '-m', 'filtered file')
      await git('config', `filter.${name}.smudge`, smudge)
      await git('config', `filter.${name}.required`, 'true')
    }
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
    /** Fakes only the start's timeout and its wait for what git left (gitProject.ts's only timers), so each runs out
     *  when a test advances it: in real time, git and what it left outlasted them on a loaded Mac (#4961). */
    const fakeTimeout = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    /** Waits until a hook has written [file], once git has checked out, by reading it: no file watch. Not `vi.waitFor`,
     *  which advances faked time at each check and so ran the timeout out mid-checkout; these delays are not faked. */
    const written = async (file: string) => {
      for (let tries = 0; tries < 750; tries++) {
        if (await readFile(file).then(() => true, () => false)) return
        await delay(20)
      }
      throw new Error('the hook never ran')
    }
    /** [run], shell, starts a process that holds the output it is given for 10 s, in a process group of its own, as an
     *  unrelated process that inherited it would on Windows (#5749); [end] ends it. */
    const holding = async () => {
      const script = join(root, 'holder.cjs'), pidFile = join(root, 'holder.pid')
      await writeFile(script, "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], "
        + "{ detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); require('node:fs').writeFileSync(process.argv[2], String(c.pid)); c.unref()")
      const end = async () => {
        try { process.kill(Number.parseInt(await readFile(pidFile, 'utf8'), 10)) } catch { /* not started, or gone */ }
      }
      return { run: `'${process.execPath}' '${script}' '${pidFile}'`, end }
    }

    it('uses a checkout that finished although git was still running at the timeout, and stops what git left running', async () => {
      // git checked everything out and is in its post-checkout hook when the time runs out. The checkout takes longer
      // than the timeout in real time, as one on a loaded Mac does, so the timeout runs out once the hook has started.
      await filtered('slow', 'sleep 2; cat')
      // A required filter with no clean command fails the `git status` that tells a finished checkout.
      await git('config', 'filter.slow.clean', 'cat')
      const hooks = join(root, 'hooks')
      await mkdir(hooks)
      const pidFile = join(root, 'hook.pid')
      writeExecutable(join(hooks, 'post-checkout'), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 60\n`)
      await git('config', 'core.hooksPath', hooks)
      fakeTimeout()
      const started = prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'slow', worktreeTimeout: 1_500 })
      await written(pidFile)
      vi.advanceTimersByTime(1_500)
      const path = await started
      expect(path).toBe(join(worktrees(), 'slow'))
      expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('main')
      expect(await current(path)).toBe('slow')
      expect(await git('config', '--get', 'branch.slow.harness')).toBe('created')
      // Unlocked: git marks a worktree locked while it is being made.
      const real = await realpath(path)
      const entry = (await listed()).split(/\n\s*\n/).find(block => block.includes(`worktree ${real}`))
      expect(entry).toBeDefined()
      expect(entry).not.toContain('locked')
      const hookPid = Number((await readFile(pidFile, 'utf8')).trim())
      expect(() => process.kill(hookPid, 0)).toThrow()
    })

    // git did its work and exited, while a process its hook started outside git's group holds its stderr, as one started
    // beside it at the same moment can on Windows (#5749): it was failed as still running once the timeout and the wait
    // after it ran out. Real time, as the timeout must run out after git has exited: a 2-file checkout takes milliseconds.
    it('takes a git that exited 0 for a worktree made, at the timeout, while another process holds its stderr', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const hooks = join(root, 'hooks'), holder = await holding()
      await mkdir(hooks)
      // Its own process group: the start's stop of git's group leaves it, as it leaves an unrelated process.
      writeExecutable(join(hooks, 'post-checkout'), `#!/bin/sh\n${holder.run}\n`)
      await git('config', 'core.hooksPath', hooks)
      try {
        const path = await prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'held', worktreeTimeout: 3_000 })
        expect(path).toBe(join(worktrees(), 'held'))
        expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('main')
        expect(warn.mock.calls).toEqual([['[probe] git: output held open by another process']])
      } finally {
        await holder.end()
      }
    })

    it('removes the partial folder and its new branch when the checkout is cut off at the timeout', async () => {
      // git's group ends 2 s after the start stops it, longer than the start's own wait in real time, as on a loaded Mac.
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
        if (pid >= 0 || signal !== 'SIGKILL') return kill(pid, signal)
        void delay(2_000).then(() => kill(pid, signal))
        return true
      })
      // The timeout runs out once git checks the file out, and the wait never in this case.
      const smudging = join(root, 'smudging')
      await filtered('slow', `: > '${smudging}'; sleep 60; cat`)
      fakeTimeout()
      const failed = expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'cut', worktreeTimeout: 1_500 }))
        .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
      await written(smudging)
      vi.advanceTimersByTime(1_500)
      await failed
      await expect(readFile(join(worktrees(), 'cut', 'src', 'value'))).rejects.toThrow()
      await expect(realpath(join(worktrees(), 'cut'))).rejects.toThrow()
      expect(await git('branch', '--list', 'cut')).toBe('')
      expect(await listed()).not.toContain('cut')
    })

    it('says how git failed, none of what it printed, and leaves no partial folder or new branch', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      await filtered('broken', "echo 'cannot reach https://robot:s3cret-token@example.invalid/lfs' >&2; exit 1")
      await expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'broken' }))
        .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
      const lines = said.mock.calls.map(call => call.join(' ')).filter(line => line.startsWith('[worktree]'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/^\[worktree\] git worktree add failed \(exit 128\) at the worktree · stderr \d+ B$/)
      expect(lines[0]).not.toContain('cannot reach')
      expect(lines[0]).not.toContain('s3cret-token')
      await expect(realpath(join(worktrees(), 'broken'))).rejects.toThrow()
      expect(await git('branch', '--list', 'broken')).toBe('')
      expect(await listed()).not.toContain('broken')
      // The next start finds the name free.
      await git('config', '--unset', 'filter.broken.required')
      await git('config', 'filter.broken.smudge', 'cat')
      expect(await prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'broken' })).toBe(join(worktrees(), 'broken'))
    })

    it('leaves a registration that existed before the failed start, even one for the same folder', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      // An earlier worktree at the folder this start picks, whose folder was deleted without `git worktree remove`.
      await git('worktree', 'add', '-b', 'earlier', '--', join(worktrees(), 'again'), 'main')
      await rm(join(worktrees(), 'again'), { recursive: true, force: true })
      await expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'again' }))
        .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
      expect(await listed()).toContain('branch refs/heads/earlier')
      expect(await git('branch', '--list', 'again')).toBe('')
    })

    it('never deletes a branch a person made at their own commit after the first check and before the add', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      // git, as the daemon runs it, with the person's own `git branch mine feature` landing just after the name was checked.
      const realGit = (await exec('sh', ['-c', 'command -v git'])).stdout.trim()
      const bin = join(root, 'bin'), made = join(root, 'person-made-it')
      await mkdir(bin)
      writeExecutable(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = check-ref-format ] && [ ! -e '${made}' ]; then\n`
        + `  : > '${made}'; '${realGit}' -C '${repo}' branch mine feature\nfi; done\nexec '${realGit}' "$@"\n`)
      vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
      await expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'mine' })).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
      expect(await git('rev-parse', 'mine')).toBe(await git('rev-parse', 'feature'))
      await expect(realpath(join(worktrees(), 'mine'))).rejects.toThrow()
      expect(await listed()).not.toContain('worktrees/project with spaces/mine')
    })

    it('a git that cannot be stopped is logged by how it failed', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      const kill = process.kill.bind(process)
      const groups: number[] = []
      // The first stop of git's group is refused with words naming a folder; the group is ended for real afterwards.
      vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
        if (pid < 0 && signal === 'SIGKILL' && !groups.length) {
          groups.push(pid)
          throw Object.assign(new Error('kill EPERM /Users/sentinel/x'), { code: 'EPERM' })
        }
        return kill(pid, signal)
      })
      await filtered('slow', 'sleep 60; cat')
      try {
        await expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'unstoppable', worktreeTimeout: 1_500 }))
          .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
      } finally {
        for (const group of groups) { try { kill(group, 'SIGKILL') } catch { /* already gone */ } }
      }
      const lines = said.mock.calls.map(call => call.map(String).join(' ')).join('\n')
      expect(lines).not.toContain('sentinel')
      expect(lines).toContain('[worktree] could not stop git and what it started: EPERM')
    })

    describe('on Windows, where taskkill cannot stop what git started', () => {
      const platform = process.platform
      // taskkill is System32's, which is not here: it fails to stop git as it does where git's tree has moved on.
      beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'win32', configurable: true }) })
      afterEach(() => { Object.defineProperty(process, 'platform', { value: platform, configurable: true }) })
      /** The start's log, with a file written once it says it could not stop git. */
      const hear = () => vi.spyOn(console, 'error').mockImplementation((...line: unknown[]) => {
        if (String(line[0]).startsWith('[worktree] could not stop git')) writeFileSync(join(root, 'stop-failed'), '')
      })
      /** Shell that returns once the start has tried to stop git; bounded (30 s), so a test that fails first leaves nothing
       *  running. */
      const untilStopped = () => `n=0; while [ ! -e '${join(root, 'stop-failed')}' ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n + 1)); done`
      /** git checks out; its post-checkout hook touches `ran` and leaves a process behind, holding git's stderr, that ends
       *  once [wait] (shell) returns by touching `ended`. git itself stays in its hook until the start has tried to stop
       *  it, so it is still running at the timeout: one that had exited is judged by its exit code. */
      const leftBehind = async (wait: string) => {
        const hooks = join(root, 'hooks')
        await mkdir(hooks)
        await writeFile(join(hooks, 'post-checkout'),
          `#!/bin/sh\n: > '${join(root, 'ran')}'\n(${wait}; : > '${join(root, 'ended')}') &\n${untilStopped()}\nexit 0\n`, { mode: 0o755 })
        await git('config', 'core.hooksPath', hooks)
      }

      it('waits for what git left running to end before it looks at the checkout, and says taskkill failed', async () => {
        // What git left ends 2 s after the start has given up on stopping it, longer than the start's own wait in real
        // time, as a loaded Mac takes; the timeout runs out once git has checked out, and the wait never in this case.
        // Still after the timeout, so a start that stopped waiting for git's stderr would read it unfinished.
        const said = hear()
        await leftBehind(`${untilStopped()}; sleep 2`)
        fakeTimeout()
        const started = prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'outlived', worktreeTimeout: 1_500 })
        await written(join(root, 'ran'))
        vi.advanceTimersByTime(1_500)
        const path = await started
        expect(await readFile(join(root, 'ended'), 'utf8')).toBe('')
        expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('main')
        expect(said.mock.calls.map(call => call.join(' ')).join('\n')).toMatch(/\[worktree\] could not stop git.*taskkill/)
      })

      it('removes nothing while something git started may still be writing', async () => {
        const said = hear()
        // The checkout takes longer than the timeout and the start's wait together in real time, as one on a loaded Mac
        // does, so both run out once git has checked out.
        await filtered('slow', 'sleep 4; cat')
        await leftBehind('sleep 8')
        fakeTimeout()
        const failed = expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'still-running', worktreeTimeout: 1_500 }))
          .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
        await written(join(root, 'ran'))
        // The timeout, then the wait it starts.
        vi.advanceTimersByTime(3_000)
        await failed
        await expect(readFile(join(root, 'ended'))).rejects.toThrow()
        expect(await readFile(join(worktrees(), 'still-running', 'src', 'value'), 'utf8')).toBe('main')
        expect(said.mock.calls.map(call => call.join(' ')).join('\n')).toMatch(/\[worktree\] .*still running.*left as it is/)
      })

      // taskkill has no deadline of its own: a process holding its output held its answer, and with it the clones' start-up
      // cleanup, for as long as that process lived (#5749). Its exit code is its answer.
      it('takes taskkill\'s answer at its exit, while another process holds its output', async () => {
        // System32's taskkill by its Windows path, which this machine looks for on PATH as one name.
        const bin = join(root, 'bin'), holder = await holding()
        await mkdir(bin)
        writeExecutable(join(bin, systemProgram('taskkill.exe')), `#!/bin/sh\n${holder.run}\nexit 0\n`)
        vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
        let bound: ReturnType<typeof setTimeout> | undefined
        try {
          expect(await Promise.race([stopTree(424242),
            new Promise<never>((_, reject) => { bound = setTimeout(() => reject(new Error('still waiting after 3000 ms')), 3_000) })])).toBeNull()
        } finally {
          clearTimeout(bound)
          await holder.end()
        }
      })
    })

    it('never deletes a branch that existed before the failed start', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await filtered('broken', 'exit 1')
      await git('branch', 'topic', 'main')
      const before = await git('rev-parse', 'topic')
      await expect(prepareGitProject(repo, { root: harnesses(), worktree: true, branchName: 'topic', existingBranch: true }))
        .rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
      expect(await git('rev-parse', 'topic')).toBe(before)
      await expect(realpath(join(worktrees(), 'topic'))).rejects.toThrow()
      expect(await listed()).not.toContain('topic')
    })
  })

  it('copies ignored files named in .worktreeinclude into new worktrees', async () => {
    await writeFile(join(repo, '.gitignore'), '.env\n*.log\nlocal/\n')
    await writeFile(join(repo, '.worktreeinclude'), '.env\nlocal/\n')
    await writeFile(join(repo, '.env'), 'SECRET=1')
    await writeFile(join(repo, 'debug.log'), 'noise')
    await mkdir(join(repo, 'local'))
    await writeFile(join(repo, 'local', 'settings.json'), '{}')
    const path = await prepare('worktree')
    expect(await readFile(join(path, '.env'), 'utf8')).toBe('SECRET=1')
    expect(await readFile(join(path, 'local', 'settings.json'), 'utf8')).toBe('{}')
    await expect(readFile(join(path, 'debug.log'))).rejects.toThrow()
  })

  it('reads a linked worktree as its repository, and a worktree started from one joins the same repository', async () => {
    const linked = await prepare('worktree', 'refs/heads/feature', repo, { branchName: 'harness/linked' })
    const info = await read(join(linked, 'src'))
    expect(info).toMatchObject({ isGit: true, branch: 'harness/linked', mainBranch: 'main' })
    expect(await realpath((info as { mainFolder: string }).mainFolder)).toBe(await realpath(join(repo, 'src')))
    const branches = (info as { branches: Array<{ name: string; worktree?: string }> }).branches
    expect(await realpath(branches.find(branch => branch.name === 'harness/linked')!.worktree!)).toBe(await realpath(linked))
    expect(await realpath(branches.find(branch => branch.name === 'main')!.worktree!)).toBe(await realpath(repo))
    expect(await read(repo)).not.toHaveProperty('mainFolder')
    expect(await prepare('worktree', 'refs/heads/main', linked, { branchName: 'harness/second' })).toBe(join(worktrees(), 'second'))
  })

  it('keeps the selected subfolder in its new worktree', async () => {
    const path = await prepare('worktree', 'refs/heads/feature', join(repo, 'src'))
    expect(await readFile(join(path, 'value'), 'utf8')).toBe('feature')
    expect(path.endsWith('/src/')).toBe(false)
  })

  it('switches the shared folder only when requested, without forcing conflicting changes', async () => {
    expect(await prepare('branch')).toBe(repo)
    expect(await git('branch', '--show-current')).toBe('feature')
    await writeFile(join(repo, 'src', 'value'), 'keep this')
    await expect(prepare('branch', 'refs/heads/main')).rejects.toMatchObject({ code: 'BRANCH_SWITCH_FAILED' })
    expect(await git('branch', '--show-current')).toBe('feature')
    expect(await readFile(join(repo, 'src', 'value'), 'utf8')).toBe('keep this')
    expect(await git('stash', 'list')).toBe('')
    // Selecting the current branch is a no-op even with dirty files.
    expect(await prepare('branch')).toBe(repo)
    await git('checkout', '--', '.')
    await writeFile(join(repo, 'notes.txt'), 'untracked')
    await expect(prepare('branch', 'refs/heads/main')).rejects.toMatchObject({ code: 'BRANCH_SWITCH_FAILED' })
    expect(await git('branch', '--show-current')).toBe('feature')
  })

  it('opens a branch checked out elsewhere in its worktree, and refuses missing refs, revision expressions, and untracked subfolders', async () => {
    await git('worktree', 'add', join(root, 'other'), 'feature')
    expect(await realpath(await prepare('branch'))).toBe(await realpath(join(root, 'other')))
    expect(await realpath(await prepare('branch', 'refs/heads/feature', join(repo, 'src')))).toBe(await realpath(join(root, 'other', 'src')))
    expect(await git('branch', '--show-current')).toBe('main')
    for (const ref of ['refs/heads/missing', 'refs/heads/main~0', 'refs/heads/main^{commit}']) {
      await expect(prepare('worktree', ref)).rejects.toMatchObject({ code: 'GIT_PROJECT_UNAVAILABLE' })
    }
    await mkdir(join(repo, 'untracked'))
    await expect(prepare('worktree', 'refs/heads/main', join(repo, 'untracked'))).rejects.toMatchObject({ code: 'GIT_PROJECT_UNAVAILABLE' })
    expect(() => parseProjectFolder({ projectSource: 'branch', gitSource: repo, branchRef: 'refs/remotes/origin/feature' })).toThrow()
  })

  it('detects an empty repository but refuses a worktree until its first commit', async () => {
    const empty = join(root, 'empty')
    await mkdir(empty)
    await exec('git', ['-C', empty, 'init', '-b', 'main'])
    expect(await read(empty)).toMatchObject({ isGit: true, branch: 'main', branches: [] })
    await expect(prepareGitFolder({ source: 'worktree', gitSource: empty }, options()))
      .rejects.toMatchObject({ code: 'GIT_PROJECT_UNAVAILABLE' })
  })

  it('validates source paths and requires an exact local branch when isolation is disabled', async () => {
    for (const path of [null, 7, '', 'relative', '/bad\npath', '/bad\0path', `/${'x'.repeat(4096)}`]) {
      expect(validProjectPath(path)).toBe(false)
      expect(() => parseProjectFolder({ projectSource: 'worktree', gitSource: path })).toThrow()
    }
    await expect(prepareGitProject('relative', { ...options(), worktree: true }))
      .rejects.toMatchObject({ code: 'INVALID_PROJECT_SOURCE' })
    await expect(prepareGitProject(repo, { ...options(), worktree: true, ref: '--help' }))
      .rejects.toMatchObject({ code: 'GIT_PROJECT_UNAVAILABLE' })
    for (const ref of [undefined, 'refs/remotes/origin/feature']) {
      await expect(prepareGitProject(repo, { ...options(), worktree: false, ref }))
        .rejects.toMatchObject({ code: 'INVALID_BRANCH' })
    }
    for (const payload of [
      { branchRef: 7 }, { branchRef: 'refs/heads/bad name' },
      { branchRef: `refs/heads/${'x'.repeat(1024)}` }, { repositoryUrl: 'https://github.com/a/b' },
    ]) {
      expect(() => parseProjectFolder({ projectSource: 'worktree', gitSource: repo, ...payload })).toThrow()
    }
  })

  it('supports detached HEAD, default worktree names, and switching back to a local branch', async () => {
    await git('checkout', '--detach', 'HEAD')
    expect(await read(repo)).toMatchObject({ isGit: true, branch: null })
    const path = await prepareGitProject(repo, { root, worktree: true })
    expect(await readFile(join(path, 'src', 'value'), 'utf8')).toBe('main')
    expect(path).toMatch(/\/worktrees\/project with spaces\/[a-z]+-[a-z]+(-\d+)?$/)
    expect(await prepare('branch')).toBe(repo)
    expect(await git('branch', '--show-current')).toBe('feature')
  })

  it('distinguishes an unavailable Git executable from a non-Git folder', async () => {
    vi.stubEnv('PATH', join(root, 'missing-binaries'))
    expect(await read(repo)).toEqual({ error: 'GIT_UNAVAILABLE' })
  })

  // A fresh Mac's /usr/bin/git is Apple's Command Line Tools installer stub, which exits 1. A folder
  // that is not a checkout must still read as one without git, or no harness can start in it.
  it('reads a non-Git folder without running git, so the macOS installer stub cannot fail it', async () => {
    const stubs = join(root, 'stub-bin')
    await mkdir(stubs)
    await writeFile(join(stubs, 'git'), '#!/bin/sh\necho "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1\n', { mode: 0o755 })
    vi.stubEnv('PATH', stubs)
    const plain = join(root, 'plain project')
    await mkdir(plain)
    expect(await read(plain)).toEqual({ isGit: false, branches: [] })
    expect(await read(repo)).toEqual({ error: 'GIT_UNAVAILABLE' })
  })

  it('reports unreadable refs instead of silently treating the repository as non-Git', async () => {
    await writeFile(join(repo, '.git', 'packed-refs'), 'invalid packed refs\n')
    expect(await read(repo)).toEqual({ error: 'GIT_UNAVAILABLE' })
  })

  it('rejects a subfolder that became a file on the selected branch', async () => {
    await git('switch', 'feature')
    await git('rm', '-r', 'src')
    await writeFile(join(repo, 'src'), 'a file now')
    await git('add', 'src')
    await git('commit', '-m', 'replace folder with file')
    await git('switch', 'main')
    await expect(prepare('worktree', 'refs/heads/feature', join(repo, 'src')))
      .rejects.toMatchObject({ code: 'GIT_PROJECT_UNAVAILABLE' })
  })

  it('removes a worktree whose checkout hook fails, so a retry starts clean, and logs how git failed', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const hooks = join(root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\necho "hook refused" >&2\nexit 1\n', { mode: 0o755 })
    await git('config', 'core.hooksPath', hooks)
    const before = await git('for-each-ref', '--format=%(refname)', 'refs/heads')
    await expect(prepare('worktree')).rejects.toMatchObject({ code: 'WORKTREE_FAILED' })
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('/worktrees/')
    expect(await git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe(before)
    const lines = said.mock.calls.map(call => call.join(' ')).join('\n')
    expect(lines).toMatch(/\[worktree\] git worktree add failed \(exit 1\) at the worktree · stderr \d+ B/)
    expect(lines).not.toContain('hook refused')
    expect(await git('branch', '--show-current')).toBe('main')
    said.mockRestore()
  })

  it.each(['No space left on device', 'Disk quota exceeded'])('explains worktree disk exhaustion: %s', async (message) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const hooks = join(root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), `#!/bin/sh\necho 'private-file: ${message}' >&2\nexit 1\n`, { mode: 0o755 })
    await git('config', 'core.hooksPath', hooks)
    await expect(prepare('worktree')).rejects.toMatchObject({
      code: 'WORKTREE_FAILED',
      message: 'Not enough disk space to create the worktree. Free space on this machine, then retry.',
    })
    said.mockRestore()
  })
})
