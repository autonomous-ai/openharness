import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanCloneStagings, STAGING_PREFIX, writeCloneMarker } from './cloneStaging.js'
import { processExists } from './processLiveness.js'
import { ownProcessGroup } from './windows/noWindow.js'

// Real processes, as a crashed workspaces process leaves them: a git in its own group that started a child (on Windows
// a tree, which taskkill /T ends). Runs on macOS, Linux and Windows.
describe('a crashed clone, for real', () => {
  let root: string
  const started: number[] = []
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-clone-crash-')) })
  afterEach(async () => {
    for (const pid of started.splice(0)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    await rm(root, { recursive: true, force: true })
  })

  it('a crashed clone\'s group is stopped', async () => {
    const staging = join(root, `${STAGING_PREFIX}crashed`)
    await mkdir(join(staging, 'checkout'), { recursive: true })
    const pids = join(root, 'child.pid')
    // The stand-in for git: starts a child (as git starts index-pack), writes its pid, and both wait forever.
    const script = `const { spawn } = require('node:child_process'); const fs = require('node:fs');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
      fs.writeFileSync(${JSON.stringify(pids)}, String(child.pid)); setInterval(() => {}, 1e6)`
    const git = spawn(process.execPath, ['-e', script], { stdio: 'ignore', ...ownProcessGroup() })
    started.push(git.pid!)
    const child = await vi.waitFor(async () => Number(await readFile(pids, 'utf8')), { timeout: 5000, interval: 50 })
    started.push(child)
    await writeCloneMarker(staging, git.pid!)
    expect(await cleanCloneStagings(root)).toEqual({ killed: 1, removed: 1 })
    await vi.waitFor(() => { expect(processExists(git.pid!)).toBe(false); expect(processExists(child)).toBe(false) }, { timeout: 5000, interval: 50 })
    // Seen gone: afterEach kills neither pid, which another process may have by then.
    started.splice(0)
    expect(await readdir(root)).toEqual(['child.pid'])
  }, 20_000)
})
