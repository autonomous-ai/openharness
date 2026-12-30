/**
 * A tmux that stops answering (#6185): a command of ours ends at its limit, is told as a timeout, and leaves no client.
 *
 * A client with more to send than its socket holds (8 KB on macOS: its command, its environment, and some bytes more for
 * each variable) listens to no signal until its server reads: SIGTERM did nothing, and it took a whole core. Hence each
 * environment here is small or large, never the runner's own. Linux's socket holds some 200 KB, more than one variable
 * may have: there the same is asked of a client that waits for its answer.
 *
 * A real, private tmux (testing/isolatedTmux.ts), its server stopped by its own pid.
 */
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { basename, delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launch as codex } from '../engines/codex/launch.js'
import { startupProbe } from '../engines/kit/launchStartup.js'
import { defaultTmux } from '../homeMove/panes.js'
import { paneOwner } from '../messages/command.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { processProbe, runningPane } from './callerPane.js'
import { enableOffThreadExec, resetOffThreadExec } from './offThreadExec.js'
import type { TerminalStreamSink, TmuxRuntimeRef } from './terminalTypes.js'
import { harnessTtys } from './sessionSearch/externals/support.js'
import { forgetTmuxServer } from './tmux.js'
import { listTmuxPanes } from './tmuxAgentDiscovery.js'
import { TmuxBackend } from './tmuxBackend.js'
import { TmuxControlStream } from './tmuxStream.js'
import { resetTmuxVersionCache, tmuxFeatures } from './tmuxVersion.js'

const SMALL = 0, LARGE = 9_000
const UNKNOWN = { state: 'unknown', dispatch: 'possibly_executed' }
const SIZE = { cols: 80, rows: 24 }

describe.skipIf(!resolveBinaryOnPath('tmux'))('a tmux that stops answering', () => {
  let tmux: IsolatedTmux
  let backend: TmuxBackend
  let pid = 0
  let pane: TmuxRuntimeRef
  let server: string
  let goesOnLater: ChildProcess | undefined
  const sink: TerminalStreamSink = { onData() {}, onClose() {} }

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    resetTmuxVersionCache()
    forgetTmuxServer()
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', tmux.root)
    await tmux.run('new-session', '-d', '-s', 'fixture', '/bin/sh', '-c', 'while read -r line; do echo "GOT[$line]"; done')
    server = await tmux.run('display-message', '-p', '#{pid}:#{start_time}')
    pid = Number(server.split(':')[0])
    pane = { backend: 'tmux', paneId: await tmux.run('display-message', '-p', '#{pane_id}') }
    backend = new TmuxBackend(undefined, () => 'daemon-a', () => {})
    // Asked once and kept, so no case waits for it.
    await tmuxFeatures()
  })
  // Here and not in the case: one that ran out of time leaves its server stopped, which nothing below could end.
  afterEach(async () => {
    goesOnLater?.kill('SIGKILL')
    goesOnLater = undefined
    goesOn()
    for (const client of clients()) process.kill(client, 'SIGKILL')
    resetOffThreadExec()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await tmux.close()
  })

  const stops = (): void => { process.kill(pid, 'SIGSTOP') }
  /** Stops the server for [ms] at most: a call this thread waits in could otherwise wait for good, its case's limit with it. */
  const stopsFor = (ms: number): void => {
    goesOnLater = spawn(process.execPath, ['-e', `setTimeout(() => process.kill(${pid}, 'SIGCONT'), ${ms})`], { stdio: 'ignore' })
    stops()
  }
  const goesOn = (): void => { process.kill(pid, 'SIGCONT') }
  /** What a client started from here on sends of its environment: what tmux needs, and [bytes] more. */
  const environment = (bytes: number): void => {
    for (const name of Object.keys(process.env)) if (!['PATH', 'HOME', 'TERM', 'TMPDIR', 'TMUX_TMPDIR'].includes(name)) vi.stubEnv(name, undefined)
    if (bytes) vi.stubEnv('FIXTURE_LARGE', 'x'.repeat(bytes))
  }
  /** The tmux clients [of] started and has not seen the end of. */
  const clients = (of = process.pid): number[] => spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,stat=,args='], { encoding: 'utf8' }).stdout.split('\n')
    .map((line) => line.trim().split(/\s+/)).filter(([, parent, stat, program]) => Number(parent) === of && !stat!.startsWith('Z') && basename(program ?? '') === 'tmux')
    .map(([client]) => Number(client))
  /** A window that closes on a tmux before 3.7 has a last question for it, with 2 s of its own (tmuxStream.ts). */
  const noneLeft = () => vi.waitFor(() => expect(clients()).toEqual([]), { timeout: 4_000, interval: 50 })
  /** [work]'s answer, which comes while the server is stopped, within [ms]. */
  async function answers<T>(ms: number, work: Promise<T>): Promise<T> {
    const start = performance.now()
    try { return await work } finally { expect(performance.now() - start).toBeLessThan(ms) }
  }

  it.each(['on this thread', 'on the probe worker'] as const)('ends a pane listing at its limit, %s', async (where) => {
    environment(LARGE)
    if (where === 'on the probe worker') enableOffThreadExec()
    expect((await listTmuxPanes('daemon-a')).ok).toBe(true)
    stops()
    expect(await answers(4_500, Promise.all([1, 2, 3].map(() => listTmuxPanes('daemon-a'))))).toMatchObject([{ ok: false }, { ok: false }, { ok: false }])
    await noneLeft()
  }, 15_000)

  it.each([SMALL, LARGE])('does not say that no terminal is one of ours when it could not ask (%i bytes more in the environment)', async (bytes) => {
    environment(bytes)
    expect(await harnessTtys()).toEqual(new Set())
    stops()
    expect(await answers(5_500, harnessTtys())).toBeNull()
    await noneLeft()
  }, 15_000)

  it('says that a window could not open, and opens it once tmux goes on', async () => {
    environment(LARGE)
    stops()
    expect(await answers(4_500, TmuxControlStream.open(pane.paneId, server, SIZE, sink))).toEqual({ state: 'failed', reason: 'tmux pane metadata is unavailable' })
    await noneLeft()
    goesOn()
    const again = await TmuxControlStream.open(pane.paneId, server, SIZE, sink)
    expect(again.state).toBe('succeeded')
    if (again.state === 'succeeded') await again.value.close()
  }, 15_000)

  // The engine waits for its hook, and the person for the engine. The hook has the agent's own environment.
  it.each([SMALL, LARGE])('ends a hook that asks whose pane it is in (%i bytes more in the environment)', async (bytes) => {
    environment(bytes)
    vi.stubEnv('TMUX_PANE', pane.paneId)
    // Port 9 and a folder of its own: no daemon hears of it.
    const hook = fileURLToPath(new URL('../../hook/notify.mjs', import.meta.url))
    const runs = async (): Promise<number[]> => {
      const child = spawn(process.execPath, [hook, '--engine', 'claude', '--port', '9', '--data-dir', join(tmux.root, 'data')], { stdio: ['pipe', 'ignore', 'ignore'] })
      const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: '11111111-1111-4111-8111-111111111111', cwd: tmux.root, source: 'startup' }))
      const late = setTimeout(() => { for (const client of clients(child.pid)) process.kill(client, 'SIGKILL'); child.kill('SIGKILL') }, 8_000)
      await ended
      clearTimeout(late)
      return clients(child.pid)
    }
    await runs()
    stops()
    expect(await answers(6_000, runs())).toEqual([])
  }, 25_000)

  /** The tmux on PATH from here on does [first], in sh, and then is the real one. */
  async function tmuxFirst(first: string): Promise<void> {
    const folder = join(tmux.root, 'first')
    await mkdir(folder)
    await writeFile(join(folder, 'tmux'), `#!/bin/sh\n${first}\nexec '${resolveBinaryOnPath('tmux')}' "$@"\n`, { mode: 0o755 })
    vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH}`)
  }

  it('ends a window\'s client that tmux stopped answering as it attached', async () => {
    environment(LARGE)
    await tmuxFirst(`[ "$1" = -C ] && kill -STOP ${pid}`)
    expect((await answers(8_000, TmuxControlStream.open(pane.paneId, server, SIZE, sink))).state).toBe('failed')
    await noneLeft()
  }, 15_000)

  it.each([SMALL, LARGE])('closes a window while tmux does not answer (%i bytes more in the environment)', async (bytes) => {
    environment(bytes)
    const opened = await TmuxControlStream.open(pane.paneId, server, SIZE, sink)
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    stops()
    await answers(4_000, opened.value.close())
    await noneLeft()
  }, 15_000)

  it.each([SMALL, LARGE])('says that it does not know whether a pane was made, its command on stdin (%i bytes more in the environment)', async (bytes) => {
    environment(bytes)
    stops()
    expect(await answers(8_000, backend.create({ command: ['/bin/cat'], label: 'harness-made', env: { FIXTURE: 'x' } }))).toMatchObject(UNKNOWN)
    await noneLeft()
  }, 15_000)

  it.each([SMALL, LARGE])('does nothing twice of what it could not know was done, once tmux goes on (%i bytes more in the environment)', async (bytes) => {
    environment(bytes)
    const made = await backend.create({ command: ['/bin/cat'], label: 'harness-closed' })
    if (made.state !== 'succeeded') throw new Error(made.reason)
    // Stopped once the text is loaded: the paste itself is what gets no answer.
    const submitted = backend.submitText(pane, 'PASTED', { at: (step) => { if (step === 'pasting') stops() } })
    await vi.waitFor(() => expect(spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout).toMatch(/^T/), { timeout: 5_000 })
    expect(await answers(12_000, Promise.all([
      submitted, backend.sendKey(pane, 'enter'), backend.create({ command: ['/bin/cat'], label: 'harness-made' }),
      backend.respawn(made.runtime as TmuxRuntimeRef, { command: ['/bin/sh', '-c', 'echo RESPAWNED; exec cat'], server: made.server }),
    ]))).toMatchObject([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN])
    await noneLeft()
    goesOn()
    const count = async () => ({
      // As the terminal echoes it, not as the program says it again.
      pasted: (await tmux.run('capture-pane', '-p', '-t', pane.paneId)).replace(/^GOT\[.*$/gm, '').match(/PASTED/g)?.length ?? 0,
      entered: (await tmux.run('capture-pane', '-p', '-t', pane.paneId)).match(/GOT\[/g)?.length ?? 0,
      made: (await tmux.run('list-sessions', '-F', '#{session_name}')).split('\n').filter((name) => name === 'harness-made').length,
      respawned: (await tmux.run('capture-pane', '-p', '-t', (made.runtime as TmuxRuntimeRef).paneId)).match(/RESPAWNED/g)?.length ?? 0,
    })
    // What had reached the socket whole runs now: that is why the answer is that it is not known.
    if (bytes === SMALL) await vi.waitFor(async () => expect(await count()).toMatchObject({ pasted: 1, entered: 1, made: 1 }), { timeout: 5_000 })
    const settled = await count()
    for (const times of Object.values(settled)) expect(times).toBeLessThanOrEqual(1)
    expect(settled.respawned).toBe(0)
    // Tmux has answered these since: nothing of ours is still on its way.
    expect(await count()).toEqual(settled)
  }, 30_000)

  // From 3.2 to 3.7c a pane's output is held on its control clients while it is replaced (nativePaneHold.ts `outputHold`).
  describe('a pane replaced under a terminal', () => {
    /** A control client of the pane's, as tmux speaks to it: this one answers no hold by itself, as a window of ours would. */
    async function terminal(): Promise<{ child: ChildProcess; said: () => string }> {
      const child = spawn('tmux', ['-C', 'attach-session', '-t', 'fixture'], { stdio: ['pipe', 'pipe', 'ignore'] })
      let said = ''
      child.stdout!.on('data', (bytes: Buffer) => { said += bytes })
      await vi.waitFor(() => expect(said).toContain('%session-changed'), { timeout: 5_000 })
      return { child, said: () => said }
    }
    const held = (said: string): [number, number] => [said.match(/^%pause /gm)?.length ?? 0, said.match(/^%continue /gm)?.length ?? 0]
    /** What the pane prints now is heard, and nothing of it is still held. */
    async function hears(seen: { said: () => string }, word: string): Promise<void> {
      await tmux.run('send-keys', '-t', pane.paneId, word, 'Enter')
      await vi.waitFor(() => expect(seen.said()).toMatch(new RegExp(`^%output .*GOT\\[${word}\\]`, 'm')), { timeout: 5_000 })
      const [paused, went] = held(seen.said())
      expect(went).toBe(paused)
    }
    const into = () => backend.respawn(pane, { command: ['/bin/sh', '-c', 'while read -r line; do echo "GOT[$line]"; done'], server })
    const paneProcess = () => tmux.run('display-message', '-p', '-t', pane.paneId, '#{pane_pid}')
    /** The script's client is given its first 20 bytes, then [next] happens, then the rest. */
    const half = (next: string) => tmuxFirst(`case "$*" in *'source-file -')
  mkfifo '${join(tmux.root, 'rest')}'; exec 3<&0
  { dd bs=20 count=1 2>/dev/null; sleep 0.3; ${next}; cat; } <&3 > '${join(tmux.root, 'rest')}' &
  exec '${resolveBinaryOnPath('tmux')}' "$@" < '${join(tmux.root, 'rest')}'
esac`)

    it('leaves the server up under a terminal that is behind', async () => {
      const [behind, seen] = [await terminal(), await terminal()]
      const flood = { command: ['/bin/sh', '-c', 'while :; do echo 0123456789012345678901234567890123456789; done'], server }
      expect(await backend.respawn(pane, flood)).toMatchObject({ state: 'succeeded' })
      for (let round = 0; round < 5; round++) {
        behind.child.stdout!.pause()
        // Until tmux can write it no more: what it has for it from then on waits.
        let written = ''
        await vi.waitFor(async () => {
          const last = written
          written = await tmux.run('list-clients', '-F', '#{client_pid} #{client_written}')
          written = written.split('\n').find((line) => line.startsWith(`${behind.child.pid} `))!
          expect(written).toBe(last)
        }, { timeout: 5_000, interval: 50 })
        expect(await backend.respawn(pane, flood), `round ${round}`).toMatchObject({ state: 'succeeded' })
        behind.child.stdout!.resume()
        expect(await tmux.run('display-message', '-p', '#{pid}'), `round ${round}`).toBe(String(pid))
      }
      expect(await into()).toMatchObject({ state: 'succeeded' })
      await hears(seen, 'after')
      await hears(behind, 'later')
    }, 40_000)

    it.each(['its pane moved to another session', 'it went to another session'])('leaves the server up under a terminal that showed it until %s', async (moved) => {
      await tmux.run('new-window', '-d', '-t', 'fixture', '/bin/cat')
      await tmux.run('new-session', '-d', '-s', 'theirs', '/bin/cat')
      const seen = await terminal()
      await hears(seen, 'before')
      if (moved.startsWith('its pane')) await tmux.run('move-window', '-d', '-s', pane.paneId, '-t', 'theirs:9')
      else seen.child.stdin!.write('switch-client -t theirs\n')
      await vi.waitFor(async () => expect(await tmux.run('list-clients', '-F', '#{session_windows}')).toBe('1'))
      await tmux.run('send-keys', '-t', pane.paneId, 'unheard', 'Enter')
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', pane.paneId)).toContain('GOT[unheard]'))
      expect(await into()).toMatchObject({ state: 'succeeded' })
      await tmux.run('send-keys', '-t', pane.paneId, 'after', 'Enter')
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', pane.paneId)).toContain('GOT[after]'))
      expect(await tmux.run('display-message', '-p', '#{pid}')).toBe(String(pid))
    }, 15_000)

    it('goes on in every terminal after it, one gone since the ask or not', async () => {
      const [stays, goes] = [await terminal(), await terminal()]
      await tmuxFirst(`case "$*" in *'source-file -')
  kill -KILL ${goes.child.pid}; while [ "$('${resolveBinaryOnPath('tmux')}' list-clients | wc -l)" -gt 1 ]; do sleep 0.01; done
esac`)
      expect(await into()).toMatchObject({ state: 'succeeded' })
      await hears(stays, 'after')
      const { clientFlags, controlReplaceGuard } = await tmuxFeatures()
      expect(held(stays.said())).toEqual(clientFlags && !controlReplaceGuard ? [1, 1] : [0, 0])
    }, 15_000)

    it('goes on when tmux could not replace it', async () => {
      const seen = await terminal(), before = await paneProcess()
      // No `-k`: tmux refuses, its engine still running.
      await tmuxFirst(`case "$*" in *'source-file -') sed 's/-k/-c\\//' | '${resolveBinaryOnPath('tmux')}' "$@"; exit ;; esac`)
      expect(await into()).toMatchObject({ ...UNKNOWN, reason: expect.stringContaining('still active') })
      expect(await paneProcess()).toBe(before)
      await hears(seen, 'after')
    }, 15_000)

    it('is done all the same where tmux did not say in time who shows it, held on the terminals of ours', async () => {
      let replaced = 0
      const opened = await TmuxControlStream.open(pane.paneId, server, SIZE, { ...sink, onRespawn: () => { replaced++ } })
      if (opened.state !== 'succeeded') throw new Error(opened.reason)
      const [own] = clients()
      const script = join(tmux.root, 'script')
      await tmuxFirst(`case "$*" in
*list-clients*) kill -STOP ${pid} ;;
*'source-file -') tee '${script}' | '${resolveBinaryOnPath('tmux')}' "$@"; exit ;;
esac`)
      const done = answers(9_000, into())
      setTimeout(goesOn, 5_500)
      expect(await done).toMatchObject({ state: 'succeeded' })
      expect(replaced).toBe(1)
      const { clientFlags, controlReplaceGuard } = await tmuxFeatures()
      expect((await readFile(script, 'utf8')).match(/^refresh-client .*$/gm) ?? []).toEqual(clientFlags && !controlReplaceGuard
        ? ['pause', 'continue'].map((hold) => `refresh-client -t 'client-${own}' -A '${pane.paneId}:${hold}'`) : [])
      await tmux.run('send-keys', '-t', pane.paneId, 'after', 'Enter')
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', pane.paneId)).toContain('GOT[after]'))
      expect(await tmux.run('display-message', '-p', '#{pid}')).toBe(String(pid))
      await opened.value.close()
    }, 20_000)

    it('goes on when tmux stops answering in the middle of it, which is done whole or not at all', async () => {
      const seen = await terminal()
      await half(`kill -STOP ${pid}`)
      expect(await answers(12_000, into())).toMatchObject(UNKNOWN)
      await vi.waitFor(() => expect(clients()).toEqual([seen.child.pid]), { timeout: 4_000, interval: 50 })
      goesOn()
      await hears(seen, 'after')
    }, 25_000)

    it('is as it was when the daemon ends in the middle of it, its own terminal with it', async () => {
      const seen = await terminal(), own = await terminal(), before = await paneProcess()
      await half(`kill -KILL ${own.child.pid} $$`)
      expect(await into()).toMatchObject(UNKNOWN)
      expect(await paneProcess()).toBe(before)
      await hears(seen, 'after')
      expect(held(seen.said())).toEqual([0, 0])
    }, 15_000)
  })

  describe('a text whose client is killed on the way', () => {
    /** A pane that keeps each byte it is given, in [got]. */
    async function keeps(): Promise<{ into: TmuxRuntimeRef; got: () => Promise<string> }> {
      const file = join(tmux.root, 'got')
      const paneId = await tmux.run('new-window', '-d', '-P', '-F', '#{pane_id}', '/bin/sh', '-c', `stty raw -echo; printf READY; exec cat > '${file}'`)
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', paneId)).toContain('READY'))
      return { into: { backend: 'tmux', paneId }, got: () => readFile(file, 'utf8') }
    }
    const numbered = (bytes: number): string => Array.from({ length: bytes / 10 }, (_, index) => `${String(index).padStart(9, '0')} `).join('')

    it('is dropped by tmux when half of it was loaded: the pane gets none, and no buffer is left', async () => {
      const { into, got } = await keeps()
      // The first load is sent half its text, then the server stops, then it is sent the rest. No `delete-buffer` gets
      // through in this environment: what is not there after, tmux dropped.
      environment(LARGE)
      const once = join(tmux.root, 'once'), rest = join(tmux.root, 'rest'), half = join(tmux.root, 'half')
      await tmuxFirst(`if [ "$1" = load-buffer ] && mkdir '${once}' 2>/dev/null; then
  mkfifo '${rest}'; exec 3<&0
  { dd bs=1000 count=50 2>/dev/null; sleep 0.3; kill -STOP ${pid}; : > '${half}'; cat; } <&3 > '${rest}' &
  exec '${resolveBinaryOnPath('tmux')}' "$@" < '${rest}'
fi`)
      expect(await answers(18_000, backend.submitText(into, numbered(100_000)))).toMatchObject({ state: 'failed', dispatch: 'not_started' })
      expect(await readFile(half, 'utf8')).toBe('')
      await noneLeft()
      goesOn()
      expect(await tmux.run('list-buffers')).toBe('')
      expect(await got()).toBe('')
    }, 30_000)

    it('is pasted whole or not at all, with no Enter after it, when tmux did not say that it was', async () => {
      const { into, got } = await keeps()
      environment(SMALL)
      const text = `${numbered(1_000_000)}.`
      expect(await answers(8_000, backend.submitText(into, text, { at: (step) => { if (step === 'pasting') stops() } }))).toMatchObject(UNKNOWN)
      await noneLeft()
      goesOn()
      // This one had reached tmux, whose answer did not come: it runs now.
      await vi.waitFor(async () => expect((await got()).length).toBeGreaterThanOrEqual(text.length), { timeout: 5_000 })
      expect(await got() === text).toBe(true)
      expect(await tmux.run('list-buffers')).toBe('')
    }, 20_000)
  })

  // These wait for tmux on their own thread, in the environment of whoever runs them.
  describe('asked by a command that waits on its own thread', () => {
    const TAG = '0123456789abcdef', NEXT = 'fedcba9876543210'
    /** [work], which blocks this thread, begun once its time is being taken. */
    const waits = <T>(work: () => T): Promise<T> => Promise.resolve().then(work)
    const tagged = async (): Promise<string> => { await tmux.run('set-option', '-p', '-t', pane.paneId, '@harness_daemon', TAG); return TAG }

    it.each([SMALL, LARGE])('names no daemon of the pane a message is sent from (%i bytes more in the environment)', async (bytes) => {
      environment(bytes)
      await writeFile(join(tmux.root, `${await tagged()}.json`), JSON.stringify({ port: 18_999, dataDir: tmux.root }))
      const owner = () => paneOwner(pane.paneId, undefined, tmux.root)
      expect(owner()).toEqual({ port: 18_999, dataDir: tmux.root })
      stopsFor(6_000)
      expect(await answers(4_000, waits(owner))).toBeNull()
      await noneLeft()
    }, 15_000)

    it.each([SMALL, LARGE])('is refused when tmux did not say which pane it runs in (%i bytes more in the environment)', async (bytes) => {
      environment(bytes)
      // This process as one of that server's, and tmux where the system keeps it.
      const own = processProbe(process.env, process.platform, { runtimeDir: join(tmux.root, 'none'), systemTmux: [resolveBinaryOnPath('tmux')!] })
      const asks = () => runningPane(process.env, { ...own, ancestors: () => [{ pid: process.pid, command: 'node' }, { pid, command: 'tmux: server' }] })
      expect(own.panes({ pid, command: 'tmux: server' })).toContainEqual({ pane: pane.paneId, pid: expect.any(Number) })
      stopsFor(6_000)
      expect(await answers(4_000, waits(asks))).toEqual({ refused: expect.any(String) })
      await noneLeft()
    }, 15_000)

    it.each([SMALL, LARGE])('has no evidence to start an engine again on (%i bytes more in the environment)', async (bytes) => {
      environment(bytes)
      const binary = join(tmux.root, 'probed-tmux')
      await symlink(resolveBinaryOnPath('tmux')!, binary)
      const probe = () => new Promise<unknown>((resolve) => {
        execFile(process.execPath, ['-e', startupProbe(codex.startup!.retry!), 'before', binary, pane.paneId, ''], (error, stdout) => resolve([error?.code ?? 0, stdout]))
      })
      expect(await probe()).toEqual([0, expect.stringContaining('"hash"')])
      stops()
      expect(await answers(4_500, probe())).toEqual([1, ''])
      const left = spawnSync('/bin/ps', ['-axo', 'args='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.startsWith(`${binary} `))
      expect(left).toEqual([])
    }, 15_000)

    it.each([SMALL, LARGE])('does not read a tmux that did not answer as one with no panes (%i bytes more in the environment)', async (bytes) => {
      environment(bytes)
      await tagged()
      expect(defaultTmux().tags(true)).toContain(TAG)
      stopsFor(9_000)
      await expect(answers(7_000, waits(() => defaultTmux().retag(TAG, NEXT, { add() {} })))).rejects.toThrow('could not list')
      await noneLeft()
    }, 15_000)

    it.each([SMALL, LARGE])('does not say that a pane has its new tag when it could not know (%i bytes more in the environment)', async (bytes) => {
      environment(bytes)
      await tagged()
      const steps: unknown[] = []
      // Stopped between the listing and the tag.
      await expect(answers(7_000, waits(() => defaultTmux().retag(TAG, NEXT, { add: (step) => { steps.push(step); stopsFor(9_000) } })))).rejects.toThrow(pane.paneId)
      expect(steps).toEqual([{ did: 'pane', id: pane.paneId }])
      await noneLeft()
    }, 15_000)
  })
})
