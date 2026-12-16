import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { panesEnded } from './spawnedRuns.js'

let parent: ChildProcess | undefined
afterEach(async () => {
  // Its zombie child goes to init with it, which reaps it.
  if (parent && parent.exitCode === null && parent.signalCode === null) {
    parent.kill('SIGKILL')
    await once(parent, 'exit')
  }
  parent = undefined
})

const state = (pid: number) => spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()

// The Codex hook trust workflow's container runs vitest as pid 1 with no init, which never reaps an orphan: a codex
// pane that ended stayed a zombie, which still answers kill -0, and teardown failed waiting for it (#5584).
it('a zombie pane counts as ended', async () => {
  // The background sleep exits at once, and its parent is then `sleep 60`, which never waits for a child: it outlives
  // PANES_END_MS, so only a zombie counted as ended passes.
  parent = spawn('sh', ['-c', 'sleep 0 & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const [line] = await once(createInterface({ input: parent.stdout! }), 'line') as [string]
  const zombie = Number(line)
  expect(Number.isSafeInteger(zombie) && zombie > 1, line).toBe(true)
  await expect.poll(() => state(zombie), { timeout: 4_000, interval: 20 }).toMatch(/^Z/)

  await expect(panesEnded([zombie])).resolves.toBeUndefined()
})
