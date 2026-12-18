import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cloneRun } from './gitProjectFolder.js'
import { processExists } from './processLiveness.js'
import { createProjectClones } from './projectClones.js'

/**
 * Cancel on real processes: the real git, cloning over "ssh" from a stand-in ssh (GIT_SSH_COMMAND, a Node script) that
 * starts a child of its own, says a line of progress, and waits forever; nothing reaches the network. Git, the shell it
 * runs the command in, the stand-in and its child must all be gone: on macOS and Linux git's process group, on Windows
 * its tree (taskkill /T). Runs on macOS, Linux and Windows.
 */
describe('Cancel, for real', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-clone-cancel-')) })
  afterEach(async () => {
    for (const pid of await readFile(join(root, 'pids'), 'utf8').then(text => text.split(' ').map(Number), () => [])) {
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    }
    await rm(root, { recursive: true, force: true })
  })

  it('Cancel ends a fake git and the child it started, and leaves no staging', async () => {
    const pids = join(root, 'pids'), ssh = join(root, 'ssh.js'), emptyConfig = join(root, 'gitconfig')
    await writeFile(emptyConfig, '')
    await writeFile(ssh, `const { spawn } = require('node:child_process'); const fs = require('node:fs');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
      fs.writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + child.pid);
      process.stderr.write('Receiving objects:  10% (1/10), 1.00 MiB | 1.00 MiB/s\\r');
      setInterval(() => {}, 1e6)`)
    const slash = (path: string) => path.replace(/\\/g, '/')
    // Nothing of this machine's own git or ssh configuration: no url rewrite, no credential helper. A plain ssh: git
    // asks no `ssh -G` of the stand-in first.
    const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_VARIANT: 'simple',
      GIT_SSH_COMMAND: `"${slash(process.execPath)}" "${slash(ssh)}"` }
    const clones = createProjectClones({ run: (job, progress) => cloneRun(job, progress, { env, probe: async () => {} }) })
    const destination = join(root, 'repo')
    const created = clones.prepare({ destination, repository: 'o/repo', url: 'git@github.com:o/repo.git' }).then(() => null, (error: unknown) => error)
    await vi.waitFor(async () => expect(await clones.watch(destination, undefined, {})).toMatchObject({ clone: { phase: 'receiving', percent: 10 } }),
      { timeout: 15_000, interval: 100 })
    const [staging] = (await readdir(root)).filter(name => name.startsWith('.harness-clone-'))
    // The marker is written once the process table has answered, which a loaded runner can hold past git's first line.
    const git = await vi.waitFor(async () => JSON.parse(await readFile(join(root, staging!, 'owner.json'), 'utf8')) as { pid: number },
      { timeout: 10_000, interval: 50 })
    const tree = [git.pid, ...(await readFile(pids, 'utf8')).split(' ').map(Number)]
    expect(tree.every(processExists)).toBe(true)

    const asked = Date.now()
    expect(await clones.cancel(destination)).toEqual({ cancelled: true })
    expect(Date.now() - asked).toBeLessThan(11_000)
    expect(await created).toMatchObject({ code: 'CLONE_CANCELLED' })
    await vi.waitFor(() => { for (const pid of tree) expect(processExists(pid), String(pid)).toBe(false) }, { timeout: 5000, interval: 50 })
    // Seen gone: afterEach kills none of these pids, which another process may have by then.
    await rm(pids)
    expect((await readdir(root)).filter(name => name.startsWith('.harness-clone-'))).toEqual([])
    expect(await readdir(root)).not.toContain('repo')
  }, 40_000)
})

/**
 * What a large repository meets in the projects folder, on the real git and file system (Windows above all): a path over
 * Windows' 260 characters. GitHub is a bare repository of the test's own (`insteadOf`), and git may speak `file` alone:
 * nothing reaches the network.
 */
describe('A clone into place, for real', () => {
  let root: string, env: NodeJS.ProcessEnv
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harness-clone-place-'))
    const config = join(root, 'gitconfig')
    // Git for Windows reads `file://C:/…`, as its own tests name a local repository.
    await writeFile(config, `[user]\n\tname = t\n\temail = t@example.com\n[url "file://${join(root, 'github').replace(/\\/g, '/')}/"]\n\tinsteadOf = https://github.com/\n`)
    // Nothing of this machine's own configuration: a core.longpaths of its own would hide one the clone lacks.
    env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' }
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  /** `https://github.com/o/repo` holding [path] alone, written straight into git's objects: no file of that path is ever
   *  on disk here, where Windows could refuse it. */
  function repositoryWith(path: string, content: string): void {
    const bare = join(root, 'github', 'o', 'repo.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env })
    const git = (args: string[], input = '') => execFileSync('git', ['-C', bare, ...args], { env, input, encoding: 'utf8' }).trim()
    for (const key of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(['config', key, 'true'])
    git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], content)},${path}`])
    git(['update-ref', 'refs/heads/main', git(['commit-tree', git(['write-tree']), '-m', 'first'])])
  }
  const stagings = async () => (await readdir(root)).filter(name => name.startsWith('.harness-clone-'))

  it('a path over 260 characters is cloned, moved into place, and read by git afterwards', async () => {
    const path = ['a'.repeat(150), 'b'.repeat(150), 'deep.txt']
    repositoryWith(path.join('/'), 'deep\n')
    const destination = join(root, 'repo')
    expect(join(destination, ...path).length).toBeGreaterThan(260)
    await expect(cloneRun({ destination, repository: 'o/repo', url: 'https://github.com/o/repo' }, () => {}, { env }).done)
      .resolves.toMatchObject({ cwd: destination })
    expect(await readFile(join(destination, ...path), 'utf8')).toBe('deep\n')
    expect(await stagings()).toEqual([])
    // The agent's and the person's own git, later: the file is there and unchanged, never deleted or "Filename too long".
    const { status, stdout, stderr } = spawnSync('git', ['-C', destination, 'status', '--porcelain'], { env, encoding: 'utf8' })
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
  }, 60_000)
})
