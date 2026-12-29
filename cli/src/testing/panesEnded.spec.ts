import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it, vi } from 'vitest'
import { writeExecutable } from './executableFixture.js'
import { panesEnded, running } from './spawnedRuns.js'

let parent: ChildProcess | undefined
let bin = ''
afterEach(async () => {
  // Its zombie child goes to init with it, which reaps it.
  if (parent && parent.exitCode === null && parent.signalCode === null) {
    parent.kill('SIGKILL')
    await once(parent, 'exit')
  }
  parent = undefined
  vi.unstubAllEnvs()
  if (bin) rmSync(bin, { recursive: true, force: true })
  bin = ''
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

// A parent that, [rounds] times, forks a child that exits at once, waits for its SIGCHLD, which comes once it has exited
// and is not reaped (a zombie), prints its pid, and reaps it 0-10 ms after a line on its stdin: as init reaps an orphaned
// pane at kill-server. Not os.waitid: macOS's own python3 (3.9) has none. A handler, so the blocked SIGCHLD stays pending
// for sigwait: macOS drops one whose action is the default, and sigwait then never returns.
const REAPS_ON_GO = `
import os, random, signal, sys, time
signal.signal(signal.SIGCHLD, lambda *_: None)
signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGCHLD])
for _ in range(int(sys.argv[1])):
    pid = os.fork()
    if pid == 0: os._exit(0)
    signal.sigwait([signal.SIGCHLD])
    print(pid, flush=True)
    sys.stdin.readline()
    time.sleep(random.uniform(0, 0.01))
    os.waitpid(pid, 0)
`

// A pane reaped between a check's kill -0 and its ps read was counted as running: a zombie counted as ended, then
// running on the next check, failed a CI teardown within 50 ms of kill-server (#5629).
it('a pane reaped while it is checked counts as ended', async () => {
  const rounds = 300
  parent = spawn('python3', ['-c', REAPS_ON_GO, String(rounds)], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: parent.stdout! })[Symbol.asyncIterator]()
  let thrown = 0
  for (let i = 0; i < rounds; i++) {
    const { value } = await lines.next()
    // A parent that failed prints no pid: every round would then pass on none.
    const pid = Number(value)
    expect(Number.isSafeInteger(pid) && pid > 1, `round ${i}: ${value}`).toBe(true)
    parent.stdin!.write('go\n')
    await panesEnded([pid]).catch(() => { thrown++ })
  }
  expect(thrown).toBe(0)
}, 60_000)

/** A `ps` first on PATH that runs [script] in place of the real one. */
const fakePs = (script: string) => {
  bin = mkdtempSync(join(tmpdir(), 'fake-ps-'))
  writeExecutable(join(bin, 'ps'), `#!/bin/sh\n${script}\n`)
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
}

it('a pid kill -0 answers and ps does not print has ended', () => {
  // As ps prints nothing of a pid reaped since kill -0 answered for it, exiting 1.
  fakePs('exit 1')
  expect(running([process.pid])).toEqual([])
})

it('a pid ps shows dead has ended', () => {
  // As Linux's ps shows a pid while its parent reaps it, after kill -0 answered for it.
  fakePs(`echo '${process.pid} X'`)
  expect(running([process.pid])).toEqual([])
})

it.each([
  // As ps ends at its timeout's signal.
  ['is killed', 'kill -9 $$'],
  // As a ps that takes other options than these refuses them.
  ['refuses it', 'echo "ps: illegal option -- w" >&2; exit 1'],
])('a pid keeps kill -0\'s answer when the ps read %s', (_, script) => {
  fakePs(script)
  expect(running([process.pid])).toEqual([process.pid])
})
