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

// A parent that never reaps its child: Node reaps only on its event loop, and Atomics.wait holds that loop until the
// parent is killed, 60 s at most. A shell's `sleep 0 & exec sleep 60` left no zombie whenever the sleep ended before
// the exec: the shell reaped it then, macOS's bash and Debian's dash alike.
const NEVER_REAPS = `
const child = require('node:child_process').spawn('true', { stdio: 'ignore' })
require('node:fs').writeSync(1, child.pid + '\\n')
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)
`

// The Codex hook trust workflow's container has no init, and its pid 1, the npx that runs vitest, never reaps an
// orphan: a codex pane that ended stayed a zombie, which still answers kill -0, and teardown failed waiting for it
// (#5584).
it('a zombie pane counts as ended', async () => {
  // The zombie lasts as long as its parent, past PANES_END_MS: only a zombie counted as ended passes.
  parent = spawn(process.execPath, ['-e', NEVER_REAPS], { stdio: ['ignore', 'pipe', 'ignore'] })
  const [line] = await once(createInterface({ input: parent.stdout! }), 'line') as [string]
  const zombie = Number(line)
  expect(Number.isSafeInteger(zombie) && zombie > 1, line).toBe(true)
  await expect.poll(() => state(zombie), { timeout: 4_000, interval: 20 }).toMatch(/^Z/)

  await expect(panesEnded([zombie])).resolves.toBeUndefined()
})
