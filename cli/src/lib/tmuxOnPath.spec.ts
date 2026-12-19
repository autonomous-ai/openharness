import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TmuxBackend } from './tmuxBackend.js'
import { tmuxFinder } from './binaryFinder.js'
import { ensureTmuxOnPath, managedTmuxPath, probe, resolveViaLoginShell, TMUX_CHECK_MS, tmuxAvailableNow, tmuxInstallDirectories, type TmuxPathOutcome } from './tmuxOnPath.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'

const dirs: string[] = []
const originalPath = process.env.PATH
afterEach(() => {
  process.env.PATH = originalPath
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A runtime dir with no managed tmux — so a developer machine's real ~/.harness never leaks in. */
const noManagedTmux = () => scratch('tmux-onpath-no-runtime-')

/** A stand-in for the user's shell: it knows about `binDir`, the daemon's own PATH does not. */
function fakeShell(binDir: string): string {
  const dir = scratch('tmux-onpath-shell-')
  const shell = join(dir, 'sh')
  writeExecutable(shell, `#!/bin/sh
# Mimics "zsh -lic <script> $0 $1": drop the flag, run the script with the remaining positionals.
shift
# Hermetic: ONLY this dir, or the real tmux on the test machine leaks in and the
# "cannot find it either" case silently passes for the wrong reason.
PATH="${binDir}" exec /bin/sh -c "$@"
`)
  return shell
}

/** A shell that answers ONLY when asked as a login shell — a bash user with PATH in ~/.bash_profile. */
function loginOnlyShell(binDir: string): string {
  const dir = scratch('tmux-onpath-login-')
  const shell = join(dir, 'bash')
  writeExecutable(shell, `#!/bin/sh
# The daemon asks bash with '-ic'; only '-lic' reads the file this user's PATH lives in.
case "$1" in
  -lic) ;;
  *) exit 0 ;;
esac
shift
PATH="${binDir}" exec /bin/sh -c "$@"
`)
  return shell
}

function fakeTmux(): string {
  const dir = scratch('tmux-onpath-bin-')
  const tmux = join(dir, 'tmux')
  writeFileSync(tmux, '#!/bin/sh\nexit 0\n')
  chmodSync(tmux, 0o700)
  return dir
}

it('notices a tmux appearing on PATH, in the managed runtime or a known install folder without running it', () => {
  const runtime = noManagedTmux(), home = scratch('tmux-recheck-home-')
  const environment = { PATH: '/missing', HOME: home, HARNESS_HOMEBREW_PREFIXES: join(home, 'no-brew') }
  expect(tmuxAvailableNow(environment, runtime)).toBe(false)
  const bin = fakeTmux()
  expect(tmuxAvailableNow({ ...environment, PATH: bin }, runtime)).toBe(true)
  expect(tmuxAvailableNow({ ...environment, HARNESS_BIN_DIR: bin }, runtime)).toBe(true)
  const managed = join(runtime, 'tmux')
  writeFileSync(managed, '#!/bin/sh\nexit 99\n', { mode: 0o700 })
  writeFileSync(join(runtime, 'current-tmux'), managed)
  expect(tmuxAvailableNow(environment, runtime)).toBe(true)
})

describe('ensureTmuxOnPath', () => {
  it('adopts the directory the user\'s shell finds tmux in', async () => {
    const binDir = fakeTmux()
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent-for-this-test' }

    const outcome = await ensureTmuxOnPath(env, fakeShell(binDir), noManagedTmux())

    expect(outcome.state).toBe('adopted')
    if (outcome.state !== 'adopted') return
    expect(outcome.from).toBe('login shell')
    // The point of the whole exercise: every later execFile('tmux', …) now resolves.
    expect(env.PATH?.split(delimiter)[0]).toBe(binDir)
    expect(env.PATH).toContain('/nonexistent-for-this-test')
  })

  it('asks again as a login shell when the interactive one comes back empty', async () => {
    // A bash machine, measured here: `bash -ic` resolved nothing and `bash -lic` returned
    // /usr/local/bin/tmux, so the daemon logged "tmux: unavailable (spawn tmux ENOENT)" and served
    // ZERO agents while nine tmux sessions were running. zsh keeps PATH in .zshrc, which `-i` reads;
    // bash keeps it in .bash_profile, which only `-l` does.
    const binDir = fakeTmux()
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }
    const outcome = await ensureTmuxOnPath(env, loginOnlyShell(binDir), noManagedTmux())

    expect(outcome.state).toBe('adopted')
    expect(env.PATH?.split(delimiter)[0]).toBe(binDir)
  })

  it('finds tmux after startup chatter from the login shell', async () => {
    const binDir = fakeTmux()
    const shell = join(scratch('tmux-onpath-chatty-shell-'), 'zsh')
    writeExecutable(shell, `#!/bin/sh
shift
printf '%s\\n' 'Now using node v25.7.0'
PATH="${binDir}" exec /bin/sh -c "$@"
`)
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent-for-this-test' }

    const outcome = await ensureTmuxOnPath(env, shell, noManagedTmux())

    expect(outcome).toMatchObject({ state: 'adopted', path: join(binDir, 'tmux') })
    expect(env.PATH?.split(delimiter)[0]).toBe(binDir)
  })

  it('falls back to the managed tmux when no shell can resolve one', async () => {
    const runtimeDir = scratch('tmux-onpath-runtime-')
    const binDir = join(runtimeDir, 'tmux-9.9-darwin-arm64', 'bin')
    mkdirSync(binDir, { recursive: true })
    const managed = join(binDir, 'tmux')
    writeFileSync(managed, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(runtimeDir, 'current-tmux'), `${managed}\n`)
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }

    const outcome = await ensureTmuxOnPath(env, '/nonexistent/shell', runtimeDir)

    expect(outcome).toEqual({ state: 'adopted', path: managed, from: 'managed runtime' })
    expect(env.PATH!.split(delimiter)[0]).toBe(binDir)
  })

  it("prefers the tmux the user's shell resolves over the managed one", async () => {
    // Both exist: the daemon must run what the terminal runs, or they talk to two servers.
    const runtimeDir = scratch('tmux-onpath-runtime-both-')
    const managedBin = join(runtimeDir, 'tmux-9.9-darwin-arm64', 'bin')
    mkdirSync(managedBin, { recursive: true })
    writeFileSync(join(managedBin, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(runtimeDir, 'current-tmux'), `${join(managedBin, 'tmux')}\n`)
    const usersBin = scratch('tmux-onpath-users-')
    writeFileSync(join(usersBin, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }

    const outcome = await ensureTmuxOnPath(env, fakeShell(usersBin), runtimeDir)

    expect(outcome).toEqual({ state: 'adopted', path: join(usersBin, 'tmux'), from: 'login shell' })
    expect(env.PATH!.split(delimiter)[0]).toBe(usersBin)
  })

  it('ignores a current-tmux that points outside the runtime dir or cannot run', () => {
    const runtimeDir = scratch('tmux-onpath-runtime-bad-')
    const elsewhere = scratch('tmux-onpath-elsewhere-')
    const outside = join(elsewhere, 'tmux')
    writeFileSync(outside, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(runtimeDir, 'current-tmux'), `${outside}\n`)
    expect(managedTmuxPath(runtimeDir)).toBeNull()

    writeFileSync(join(runtimeDir, 'current-tmux'), `${join(runtimeDir, 'gone', 'bin', 'tmux')}\n`)
    expect(managedTmuxPath(runtimeDir)).toBeNull()

    expect(managedTmuxPath(scratch('tmux-onpath-runtime-empty-'))).toBeNull()
  })

  it('leaves an already-working PATH untouched', async () => {
    const binDir = fakeTmux()
    const env: NodeJS.ProcessEnv = { PATH: binDir }

    const outcome = await ensureTmuxOnPath(env, fakeShell(binDir), noManagedTmux())

    expect(outcome.state).toBe('present')
    // No duplicate entry: this runs on every start, so it has to be idempotent.
    expect(env.PATH).toBe(binDir)
  })

  it('reports absent when neither the daemon nor the shell can find tmux', async () => {
    const emptyBin = scratch('tmux-onpath-empty-')
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent-for-this-test' }

    const outcome = await ensureTmuxOnPath(env, fakeShell(emptyBin), noManagedTmux(), [])

    expect(outcome.state).toBe('absent')
    expect(env.PATH).toBe('/nonexistent-for-this-test')
  })

  it('does not consult a shell it cannot trust', async () => {
    // A relative SHELL is not something to hand a command to.
    expect(await resolveViaLoginShell('tmux', 'sh')).toBeNull()
  })
  it('turns the reported failure into a working create', async () => {
    // A tmux that answers like the real one, in a directory the daemon's PATH does not list.
    const binDir = scratch('tmux-onpath-real-')
    const tmux = join(binDir, 'tmux')
    writeExecutable(tmux, `#!/bin/sh
case "$1" in
  new-session) printf '%%7\\n' ;;
esac
exit 0
`)
    const shell = fakeShell(binDir)

    // Before: exactly what the machine reported after its reboot.
    process.env.PATH = '/nonexistent-for-this-test'
    const before = await new TmuxBackend().create({ cwd: '/tmp', label: 'harness-test' })
    expect(before.state).not.toBe('succeeded')
    if (before.state !== 'succeeded') expect(before.reason).toBe('tmux is unavailable')

    // After: the same call, once the daemon has been told where the user's shell finds tmux.
    expect((await ensureTmuxOnPath(process.env, shell, noManagedTmux())).state).toBe('adopted')
    const after = await new TmuxBackend().create({ cwd: '/tmp', label: 'harness-test' })

    expect(after).toEqual({
      state: 'succeeded', dispatch: 'executed', runtime: { backend: 'tmux', paneId: '%7' },
    })
  })

  it('creates the first pane with an installed tmux absent from a fresh user’s shell', async () => {
    const binDir = scratch('tmux-onpath-installed-')
    writeExecutable(join(binDir, 'tmux'), `#!/bin/sh
case "$1" in
  -V) printf 'tmux 3.7c\\n' ;;
  new-session) printf '%%0\\n' ;;
esac
`)
    const runtimeDir = noManagedTmux()
    process.env.PATH = '/nonexistent-for-this-test'
    const backend = new TmuxBackend()
    expect(await backend.create({ label: 'harness-first' })).toMatchObject({
      state: 'failed', reason: 'tmux is unavailable',
    })

    // The installer found Homebrew in a known prefix. Neither the daemon nor
    // this new OS user's login shell inherited the installer's temporary PATH.
    const outcome = await ensureTmuxOnPath(process.env, '/nonexistent/shell', runtimeDir, [binDir])
    expect(outcome).toMatchObject({ state: 'adopted', path: join(binDir, 'tmux') })
    expect(await backend.create({ label: 'harness-first' })).toMatchObject({
      state: 'succeeded', runtime: { backend: 'tmux', paneId: '%0' },
    })
  })

  it('checks the user bin and both macOS Homebrew prefixes, but not Homebrew on Linux', () => {
    expect(tmuxInstallDirectories({ HOME: '/Users/new-user' }, 'darwin')).toEqual([
      '/Users/new-user/.local/bin', '/opt/homebrew/bin', '/usr/local/bin',
    ])
    expect(tmuxInstallDirectories({ HOME: '/home/new-user' }, 'linux')).toEqual(['/home/new-user/.local/bin'])
    expect(tmuxInstallDirectories({ HARNESS_BIN_DIR: '/custom/bin', HARNESS_HOMEBREW_PREFIXES: '/custom/brew' }, 'darwin'))
      .toEqual(['/custom/bin', '/custom/brew/bin'])
  })

  it('a relative HARNESS_BIN_DIR is the home\'s, as config/env.ts reads it', () => {
    expect(tmuxInstallDirectories({ HOME: '/home/new-user', HARNESS_BIN_DIR: 'bin' }, 'linux')).toEqual([join('/home/new-user', 'bin')])
  })

  it('skips a broken install candidate and adopts the next runnable tmux', async () => {
    const broken = scratch('tmux-onpath-broken-')
    writeFileSync(join(broken, 'tmux'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    const working = scratch('tmux-onpath-working-')
    writeExecutable(join(working, 'tmux'), '#!/bin/sh\nprintf "tmux 3.7c\\n"\n')
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }
    expect(await ensureTmuxOnPath(env, '/nonexistent/shell', noManagedTmux(), [broken, working]))
      .toEqual({ state: 'adopted', path: join(working, 'tmux'), from: 'standard install location' })
    expect(env.PATH?.split(delimiter)[0]).toBe(working)
  })

  // Under load a working tmux's `-V` took past the 2 s it was given and read as absent (flipped absent/adopted on a loaded Mac).
  it('adopts an install candidate whose version check is slow but answers, and never one that does not answer', async () => {
    const slow = scratch('tmux-onpath-slow-')
    writeExecutable(join(slow, 'tmux'), '#!/bin/sh\n/bin/sleep 2.5\nprintf "tmux 3.7c\\n"\n')
    const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }
    expect(await ensureTmuxOnPath(env, '/nonexistent/shell', noManagedTmux(), [slow]))
      .toMatchObject({ state: 'adopted', path: join(slow, 'tmux') })
    const hung = scratch('tmux-onpath-hung-')
    writeFileSync(join(hung, 'tmux'), '#!/bin/sh\nexec /bin/sleep 60\n', { mode: 0o700 })
    expect(await ensureTmuxOnPath({ PATH: '/nonexistent' }, '/nonexistent/shell', noManagedTmux(), [hung]))
      .toMatchObject({ state: 'absent' })
  }, 2.5_000 + TMUX_CHECK_MS + 20_000) // A slow answer, then the whole limit for one that never answers.
})

describe('tmuxFinder', () => {
  const ADOPTED = async (): Promise<TmuxPathOutcome> => ({ state: 'adopted', path: '/x/bin/tmux', from: 'login shell' })

  // As the core retries its own (terminalBackendRecovery.ts): a tmux installed after the process started, or a login
  // shell that timed out on a loaded Mac, otherwise left the dial with no tmux until the process restarted.
  it('no tmux found, or a lookup that threw, is asked again once a tmux is where the core looks without a shell', async () => {
    const answers: Array<() => Promise<TmuxPathOutcome>> = [
      async () => { throw new Error('lookup failed') },
      async () => ({ state: 'absent', reason: 'tmux was not found' }),
      ADOPTED,
    ]
    let finds = 0
    let there = false
    const tmux = tmuxFinder(() => answers[finds++](), () => there)
    expect((await tmux()).state).toBe('absent')
    // None there yet: nothing is asked again.
    expect((await tmux()).state).toBe('absent')
    expect(finds).toBe(1)
    there = true
    expect((await tmux()).state).toBe('absent')
    expect(await tmux()).toEqual(await ADOPTED())
    expect(finds).toBe(3)
    // Found, it holds.
    expect(await tmux()).toEqual(await ADOPTED())
    expect(finds).toBe(3)
  })

  it('asks as the core does, on a copy of this process\'s environment: its own PATH stays the master\'s', async () => {
    const binDir = fakeTmux()
    const shell = process.env.SHELL
    process.env.PATH = '/nonexistent-for-this-test'
    process.env.SHELL = fakeShell(binDir)
    try {
      expect(await tmuxFinder()()).toEqual({ state: 'adopted', path: join(binDir, 'tmux'), from: 'login shell' })
      expect(process.env.PATH).toBe('/nonexistent-for-this-test')
    } finally {
      if (shell === undefined) delete process.env.SHELL
      else process.env.SHELL = shell
    }
  })
})

// An interactive bash ignores SIGTERM, and execFile's timeout sends only that, to the shell alone, then waits for its
// output to close: the probe, and the first send to a Zellij or kitty agent that waited on it, hung with no bound (#5677).
describe.skipIf(process.platform === 'win32')('probe', () => {
  const DEADLINE_MS = 1_000
  const started: (() => number[])[] = []
  // A failing run must not leave its sleeps on the machine. Before the outer afterEach, which deletes the pid files.
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const pid of started.splice(0).flatMap(pids => pids())) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  })
  /** A shell that writes its pid (and its child's) to files, then never answers. */
  function hungShell(body: (dir: string) => string): { shell: string; pids: () => number[] } {
    const dir = scratch('tmux-onpath-hung-')
    const shell = join(dir, 'zsh')
    writeExecutable(shell, `#!/bin/sh\necho $$ > '${dir}/shell.pid'\n${body(dir)}\n`)
    // Only a file written whole: a pid of 0, read while `echo` writes, would signal the test's own group.
    const pids = () => ['shell.pid', 'child.pid'].map(name => join(dir, name)).filter(existsSync)
      .map(path => readFileSync(path, 'utf8')).filter(text => text.endsWith('\n')).map(Number).filter(pid => pid > 0)
    started.push(pids)
    return { shell, pids }
  }
  /**
   * Probes on the test's clock: waits, in real time and bounded, until the shell has written its `count` pids, then
   * moves the clock past the deadline. A real 1 s deadline raced the shell's start on a loaded Mac.
   */
  async function probePastDeadline(shell: string, pids: () => number[], count: number): Promise<string | null> {
    vi.useFakeTimers()
    try {
      const found = probe(shell, ['-ic'], 'tmux', DEADLINE_MS)
      for (let tries = 0; pids().length < count && tries < 500; tries++) await delay(20)
      expect(pids()).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(DEADLINE_MS)
      return await found
    } finally {
      vi.useRealTimers()
    }
  }
  /** The shell's process group is empty: it and all it started have ended and been reaped. */
  const groupGone = (pids: number[]) => vi.waitFor(() => {
    expect(pids.filter(alive)).toEqual([])
    expect(() => process.kill(-pids[0]!, 0)).toThrow(/ESRCH/)
  }, { timeout: 2_000, interval: 20 })

  it('answers null at its deadline from a shell that ignores SIGTERM, and ends its group', { timeout: 15_000 }, async () => {
    const { shell, pids } = hungShell(() => "trap '' TERM\nexec sleep 600")
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await probePastDeadline(shell, pids, 1)).toBeNull()
    // One line, with no path, command or id.
    expect(log.mock.calls).toEqual([[`[tmux] login shell probe cut at ${DEADLINE_MS} ms`]])
    await groupGone(pids())
  })

  it('answers null at its deadline when a child the shell started holds its output open, and ends the child too', { timeout: 15_000 }, async () => {
    const { shell, pids } = hungShell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\nexec sleep 600`)
    expect(await probePastDeadline(shell, pids, 2)).toBeNull()
    await groupGone(pids())
  })
})
