import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
