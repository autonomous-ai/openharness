import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { askShell } from './askShell.js'

const scratch = mkdtempSync(join(tmpdir(), 'ask-shell-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const DEADLINE_MS = 1_000
const ROOMY = { deadlineMs: 5_000, maxBytes: 1024 }
let made = 0
const started: (() => number[])[] = []
// A failing run must not leave its sleeps on the machine.
afterEach(() => {
  vi.restoreAllMocks()
  for (const pid of started.splice(0).flatMap(pids => pids())) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
})

/** A stand-in for the person's shell running `body`, which writes its pid (and a child's, to child.pid) to files. */
function shell(body: (dir: string) => string): { path: string; pids: () => number[] } {
  const dir = join(scratch, String(made++))
  mkdirSync(dir)
  const path = join(dir, 'zsh')
  writeExecutable(path, `#!/bin/sh\necho $$ > '${dir}/shell.pid'\n${body(dir)}\n`)
  const pids = () => ['shell.pid', 'child.pid'].map(name => join(dir, name)).filter(existsSync)
    .map(file => Number(readFileSync(file, 'utf8')))
  started.push(pids)
  return { path, pids }
}
/** The shell's process group is empty: it and all it started have ended and been reaped. */
const groupGone = (pids: number[]) => vi.waitFor(() => {
  expect(pids.filter(alive)).toEqual([])
  expect(() => process.kill(-pids[0]!, 0)).toThrow(/ESRCH/)
}, { timeout: 2_000, interval: 20 })

describe.skipIf(process.platform === 'win32')('askShell', () => {
  it('answers with what a healthy shell printed', async () => {
    const { path } = shell(() => 'printf "%s" "$1"')
    expect(await askShell(path, ['café'], ROOMY)).toEqual({ ended: 'exited', code: 0, stdout: 'café' })
  })

  it('waits for a slow shell that answers inside the bound', async () => {
    // A loaded Mac starts a shell in seconds: 5 s is the bound so that one is still heard.
    const { path } = shell(() => 'sleep 0.3\nprintf found')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'exited', code: 0, stdout: 'found' })
  })

  it('gives a non-zero exit its code: a probe answers with it', async () => {
    const { path } = shell(() => 'printf partial\nexit 42')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'exited', code: 42, stdout: 'partial' })
  })

  it('fails a shell that cannot start, or that a signal from elsewhere ends, and says why', async () => {
    expect(await askShell(join(scratch, 'no-such-shell'), [], ROOMY)).toEqual({ ended: 'failed', why: 'ENOENT' })
    const { path } = shell(() => 'kill -9 $$')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'failed', why: 'SIGKILL' })
    expect(await askShell(path, ['nul\0byte'], ROOMY)).toEqual({ ended: 'failed', why: expect.stringContaining('ERR_INVALID_ARG_VALUE') })
  })

  // An interactive bash ignores SIGTERM: execFile's timeout sent only that, and waited on (#5677).
  it('cuts a shell that ignores SIGTERM at the deadline, with its group', { timeout: 6_000 }, async () => {
    const { path, pids } = shell(() => "trap '' TERM\nexec sleep 600")
    const start = Date.now()
    expect(await askShell(path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024 })).toEqual({ ended: 'deadline' })
    expect(Date.now() - start).toBeGreaterThanOrEqual(DEADLINE_MS)
    expect(pids()).toHaveLength(1)
    await groupGone(pids())
  })

  it('cuts a shell whose child holds its output open, and the child with it', { timeout: 6_000 }, async () => {
    const { path, pids } = shell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\nprintf partial\nexec sleep 600`)
    expect(await askShell(path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024 })).toEqual({ ended: 'deadline' })
    expect(pids()).toHaveLength(2)
    await groupGone(pids())
  })

  it('cuts a shell past the byte cap, with its group', { timeout: 6_000 }, async () => {
    const { path, pids } = shell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\nwhile :; do echo 0123456789; done`)
    expect(await askShell(path, [], { deadlineMs: 5_000, maxBytes: 4096 })).toEqual({ ended: 'limit' })
    expect(pids()).toHaveLength(2)
    await groupGone(pids())
  })

  it('kills the shell alone where there is no group to signal: on Windows, or a group already gone', { timeout: 6_000 }, async () => {
    const windows = shell(() => 'exec sleep 600')
    expect(await askShell(windows.path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024, platform: 'win32' })).toEqual({ ended: 'deadline' })
    await vi.waitFor(() => expect(windows.pids().filter(alive)).toEqual([]), { timeout: 2_000, interval: 20 })

    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      return kill(pid, signal)
    })
    const gone = shell(() => 'exec sleep 600')
    expect(await askShell(gone.path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024 })).toEqual({ ended: 'deadline' })
    await vi.waitFor(() => expect(gone.pids().filter(alive)).toEqual([]), { timeout: 2_000, interval: 20 })
  })
})
