import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { heldPaneArgv } from '../core/agents/heldLaunches.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { nativePaneHold, NATIVE_LAUNCH_MARKER } from './nativePaneHold.js'
import { shellSingleQuote } from './shellQuote.js'
import type { PaneStart } from './terminalTypes.js'
import { TmuxBackend } from './tmuxBackend.js'
import { resetTmuxVersionCache, tmuxFeatures } from './tmuxVersion.js'
import { paneOwnerFormat, paneOwnerOf } from './harnessSessionLabel.js'
import { writeExecutable } from '../testing/executableFixture.js'

const binary = resolveBinaryOnPath('tmux')
const owner = 'd00df00dd00df00d'
const hold = (token: string, binary: string | null, command: string) => nativePaneHold(token, binary, command, process.execPath, owner)
describe.skipIf(!binary)('native guard publication on private tmux servers', () => {
  let tmux: IsolatedTmux, other: IsolatedTmux | undefined
  const backend = new TmuxBackend(undefined, () => owner, () => {})
  beforeEach(async () => {
    tmux = await isolatedTmux()
    tmux.env.HOME = tmux.root; tmux.env.ZDOTDIR = tmux.root
    vi.stubEnv('HOME', tmux.root); vi.stubEnv('ZDOTDIR', tmux.root)
    vi.stubEnv('TMUX', undefined); vi.stubEnv('TMUX_PANE', undefined); vi.stubEnv('TMUX_TMPDIR', tmux.root)
    resetTmuxVersionCache()
    await tmux.run('new-session', '-d', '-s', 'fixture-anchor', '/bin/sleep', '300')
  })
  afterEach(async () => { await other?.close(); other = undefined; await tmux.close(); vi.unstubAllEnvs(); resetTmuxVersionCache() })
  const start = async (token: string, script: string, sourced = false) => {
    const file = join(tmux.root, randomUUID() + '.sh'); writeFileSync(file, script)
    const result = await backend.create({ label: `harness-fixture-${randomUUID()}`, command: [
      '/usr/bin/env', `${NATIVE_LAUNCH_MARKER}=${token}`, '/bin/sh', '-c', sourced ? `. ${shellSingleQuote(file)}` : script,
    ] })
    if (result.state !== 'succeeded') throw Error(result.reason)
    return result.runtime
  }
  const held = (token: string) => heldPaneArgv('Private native hold.', token).map(shellSingleQuote).join(' ')

  it.each([false, true])('recognizes a guard only after its inert transition: sourced %s', async sourced => {
    const token = randomUUID(), release = join(tmux.root, 'release')
    const script = `while [ ! -f ${shellSingleQuote(release)} ]; do sleep 0.01; done\n` + hold(token, binary!, held(token))
    const pane = await start(token, script, sourced)
    expect(await backend.isHeld(pane, token)).toBe(false)
    expect(await backend.respawn(pane, { command: ['/bin/false'], expects: { is: 'waiting', token: token } })).toMatchObject({ dispatch: 'not_started' })
    expect(await backend.killHeld(pane, token, () => true)).toMatchObject({ dispatch: 'not_started' })
    writeFileSync(release, '')
    await vi.waitFor(async () => expect(await backend.isHeld(pane, token)).toBe(true))
    // Before tmux 3.0 a renamed/moved pane cannot borrow its old window tag.
    const session = await tmux.run('display-message', '-p', '-t', pane.paneId, '#{session_id}')
    await tmux.run('rename-session', '-t', session, 'foreign-' + randomUUID())
    expect(paneOwnerOf(await tmux.run('display-message', '-p', '-t', pane.paneId, paneOwnerFormat(false)))).toBe(owner)
    expect(await backend.killHeld(pane, token, () => true)).toMatchObject({ state: 'succeeded' })
  })

  it('replaces a launch by its own token, and a waiting shell with or without one, no server on record', async () => {
    const token = randomUUID(), pane = await start(token, 'exec cat'), before = () => tmux.run('display-message', '-p', '-t', pane.paneId, '#{pane_pid} #{remain-on-exit}')
    const into = (expects: PaneStart, command = ['/bin/cat']) => backend.respawn(pane, { command, expects })
    const launch = await before()
    for (const other of [{ is: 'launch', token: randomUUID() }, { is: 'launch', token: `${token.slice(0, -1)}*` }, { is: 'waiting' }, { is: 'waiting', token }] as const) {
      expect(await into(other)).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    }
    expect(await before()).toBe(launch)
    expect(await into({ is: 'launch', token }, heldPaneArgv('No token.'))).toMatchObject({ state: 'succeeded' })
    const waiting = await before()
    for (const other of [{ is: 'launch', token }, { is: 'waiting', token }] as const) expect(await into(other)).toMatchObject({ dispatch: 'not_started' })
    expect(await before()).toBe(waiting)
    expect(await into({ is: 'waiting' }, heldPaneArgv('Its token.', token))).toMatchObject({ state: 'succeeded' })
    expect(await into({ is: 'waiting' })).toMatchObject({ state: 'succeeded' })
    // What a person starts there is neither.
    const theirs = await before()
    expect(await backend.killHeld(pane, `${token.slice(0, -1)}*`, () => true)).toMatchObject({ reason: 'invalid waiting pane identity' })
    expect(await backend.killHeld(pane, undefined, () => true)).toMatchObject({ dispatch: 'not_started' })
    expect(await into({ is: 'waiting' })).toMatchObject({ dispatch: 'not_started' })
    expect(await before()).toBe(theirs)
  })

  /** The guard as the release has it: `outputHold` goes into it as its own text, which the bundle makes smaller. */
  async function shipped(): Promise<typeof nativePaneHold> {
    const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('./nativePaneHold.ts', import.meta.url))], bundle: true, write: false,
      minify: true, keepNames: true, platform: 'node', format: 'esm', target: 'node20' })
    const file = join(tmux.root, 'shipped.mjs')
    writeFileSync(file, outputFiles[0]!.text)
    return (await import(/* @vite-ignore */ pathToFileURL(file).href)).nativePaneHold
  }

  it.each(['as written', 'as shipped'])('keeps the server up when the guard, %s, replaces its pane under a terminal that is behind', async (form) => {
    const guard = form === 'as shipped' ? await shipped() : nativePaneHold
    const token = randomUUID(), release = join(tmux.root, 'release')
    const pane = await start(token, `while [ ! -f ${shellSingleQuote(release)} ]; do sleep 0.01; done\nyes 0123456789012345678901234567890123456789 | head -c 400000\n` + guard(token, binary!, held(token), process.execPath, owner))
    const session = await tmux.run('display-message', '-p', '-t', pane.paneId, '#{session_id}')
    const server = await tmux.run('display-message', '-p', '#{pid}')
    const terminal = async () => {
      const child = spawn(binary!, ['-S', tmux.socket, '-C', 'attach-session', '-t', session], { stdio: ['pipe', 'pipe', 'ignore'] })
      const seen = { child, said: '' }
      child.stdout.on('data', (bytes: Buffer) => { seen.said += bytes })
      await vi.waitFor(() => expect(seen.said).toContain('%session-changed'), { timeout: 5_000 })
      return seen
    }
    // One keeps up: with none that does, tmux takes no more of what the pane prints, and the guard's turn never comes.
    const terminals = [await terminal(), await terminal()]
    try {
      terminals[0]!.child.stdout.pause()
      writeFileSync(release, '')
      await vi.waitFor(async () => expect(await backend.isHeld(pane, token)).toBe(true), { timeout: 8_000 })
      terminals[0]!.child.stdout.resume()
      const { clientFlags, controlReplaceGuard } = await tmuxFeatures()
      if (clientFlags && !controlReplaceGuard) for (const seen of terminals) {
        await vi.waitFor(() => expect(seen.said).toMatch(/^%pause [^]*^%continue /m), { timeout: 5_000 })
      }
      expect(await tmux.run('display-message', '-p', '#{pid}')).toBe(server)
    } finally { for (const { child } of terminals) child.kill('SIGKILL') }
  }, 20_000)

  it.each(['pane', 'socket'] as const)('does not replace a foreign pane when rc changes the %s', async changed => {
    other = await isolatedTmux(tmux.env)
    await other.run('new-session', '-d', '-s', 'foreign', '/bin/sleep', '300')
    const foreign = await backend.create({ label: `harness-foreign-${randomUUID()}`, command: ['/bin/sleep', '300'] })
    if (foreign.state !== 'succeeded') throw Error(foreign.reason)
    const original = await tmux.run('display-message', '-p', '-t', foreign.runtime.paneId, '#{pane_pid}')
    const otherPid = await other.run('display-message', '-p', '-t', '%0', '#{pane_pid}')
    const token = randomUUID()
    const redirect = changed === 'pane' ? `export TMUX_PANE=${shellSingleQuote(foreign.runtime.paneId)}\n`
      : `export TMUX=${shellSingleQuote(other.socket + ',1,0')}; export TMUX_PANE=%0\n`
    const pane = await start(token, redirect + hold(token, binary!, held(token)))
    await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', pane.paneId)).toContain('Private native hold.'))
    expect(await tmux.run('display-message', '-p', '-t', foreign.runtime.paneId, '#{pane_pid}')).toBe(original)
    expect(await other.run('display-message', '-p', '-t', '%0', '#{pane_pid}')).toBe(otherPid)
    expect(await backend.isHeld(pane, token)).toBe(false)
  })

  it('bounds a stalled transition and kills its client before falling back inert', async () => {
    const token = randomUUID(), pidFile = join(tmux.root, 'client-pid'), binary = join(tmux.root, 'stalled-tmux')
    // The pid is written aside and renamed in whole: the case reads the file once it exists, and a client off the CPU
    // between creating it and writing it, as on a loaded Mac, left it empty, read as pid 0, the test's own process
    // group, alive (#4961). The client is held off the CPU 200 ms there, so a write in place fails here too: four of
    // the wait's 50 ms looks, and little of the 2 s its transition gives it, after its own Node start, before the kill.
    writeExecutable(binary, `#!${process.execPath}\nconst fs = require('node:fs'); const part = ${JSON.stringify(`${pidFile}.part`)}; const fd = fs.openSync(part, 'w');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd);
fs.renameSync(part, ${JSON.stringify(pidFile)}); setInterval(() => {}, 1000);\n`)
    const pane = await start(token, hold(token, binary, held(token)))
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 3_000 })
    const pid = Number(readFileSync(pidFile, 'utf8'))
    // The screen, if the hold never shows, is in this wait's own failure: an onTestFailed ran after afterEach had closed
    // the server, and reported only its missing socket.
    await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', pane.paneId)).toContain('Private native hold.'), { timeout: 5_000 })
    expect(() => process.kill(pid, 0)).toThrow()
    expect(await backend.isHeld(pane, token)).toBe(false)
  }, 10_000)

  it('rejects a delayed server command after a replacement, even if it carries the original nonce', async () => {
    const token = randomUUID(), replacement = randomUUID(), invocation = join(tmux.root, 'invocation')
    const recorder = join(tmux.root, 'record-tmux')
    // A shell, as fast to start as tmux itself: a Node stand-in took 0.4 s to start at load 30, inside the 2 s the
    // transition gives its tmux client after its own Node start, and was killed before it recorded anything.
    writeExecutable(recorder, `#!/bin/sh\nprintf '%s\\0' "$@" > ${shellSingleQuote(invocation + '.part')} && mv ${shellSingleQuote(invocation + '.part')} ${shellSingleQuote(invocation)}\n`)
    const pane = await start(token, hold(token, recorder, held(token)))
    // The transition is a Node start, then its client, bounded at 2 s: vi.waitFor's 1 s default was shorter than that.
    await vi.waitFor(() => expect(existsSync(invocation)).toBe(true), { timeout: 5_000 })
    const args = readFileSync(invocation, 'utf8').split('\0').slice(0, -1)
    // Preserve the old nonce in the new start command too: PID must independently fence it.
    const replacementCommand = heldPaneArgv(`Replacement ${NATIVE_LAUNCH_MARKER}=${token}`, replacement)
    expect(await backend.respawn(pane, { command: replacementCommand, expects: { is: 'launch', token } })).toMatchObject({ state: 'succeeded' })
    const before = await tmux.run('display-message', '-p', '-t', pane.paneId, '#{pane_pid}')
    await tmux.run(...args)
    expect(await tmux.run('display-message', '-p', '-t', pane.paneId, '#{pane_pid}')).toBe(before)
    expect(await tmux.run('display-message', '-p', '-t', pane.paneId, '#{pane_start_command}')).toContain(replacement)
  }, 10_000)
})
