import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// "No server", from a tmux whose server was read from before: believed only once that one has ended (tmux.ts `tmuxCall`),
// and one whose socket was removed while it ran (e2e/tmuxsocket.e2e.ts) is asked to make it again with SIGUSR1. With a real
// server that is stalled: terminalServerReplaced.spec.ts.
const STARTED = 1_790_000_000
const tmux = vi.hoisted(() => ({ ps: '' as string | Error, socket: '', answers: [] as string[], asked: [] as string[][] }))
vi.mock('child_process', async (real) => {
  const actual = await real<typeof import('child_process')>()
  return {
    ...actual,
    execFile: (file: string, args: string[], _options: unknown, done: (err: Error | null, stdout: string, stderr: string) => void) => {
      tmux.asked.push([file, ...args])
      queueMicrotask(() => {
        if (file === 'ps') { if (typeof tmux.ps === 'string') done(null, tmux.ps, ''); else done(tmux.ps, '', ''); return }
        if (args[0] === '-V') { done(null, 'tmux 3.7c\n', ''); return }
        const said = tmux.answers.shift()!
        if (said.startsWith('no server') || said.startsWith('error')) done(Object.assign(new Error('Command failed'), { code: 1 }), '', said)
        else done(null, said, '')
      })
      return {}
    },
    // What loads a buffer: each is taken, and no tmux is run.
    spawn: () => {
      const child = Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { end: () => {} }), kill: () => true })
      queueMicrotask(() => child.emit('close', 0))
      return child
    },
  }
})

const { forgetTmuxServer, heardTmuxServer, sendKeyToTmux, sendLiteralToTmux, sendToTmux, tmuxPaneState, tmuxServerKnown } = await import('./tmux.js')

describe('a tmux that says that no server runs', () => {
  let running: Set<number>
  let signals: Array<[number, string | number | undefined]>
  let dir: string
  const psRow = (own: { stat?: string; start?: number; comm?: string } = {}) => {
    const [day, date, month, year, time] = new Date((own.start ?? STARTED) * 1_000).toUTCString().replace(',', '').split(' ')
    return `${own.stat ?? 'Ss'} ${day} ${month} ${date} ${time} ${year} ${own.comm ?? '/opt/homebrew/bin/tmux'}\n`
  }
  const refused = () => `no server running on ${tmux.socket}\n`
  const removed = () => `error connecting to ${tmux.socket} (No such file or directory)\n`
  const ALIVE = '4242:9|0|||zsh\n'
  // Each system's rules hold on either machine.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const on = (value: 'darwin' | 'linux') => Object.defineProperty(process, 'platform', { ...platform, value })
  /** A Linux server, its start as `ps` has it since the clock was set, hours after it started. */
  const clockSet = (comm = 'tmux: server') => psRow({ comm, start: STARTED - 7 * 3_600 })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tmux-revival-'))
    running = new Set([4242])
    signals = []
    Object.assign(tmux, { ps: psRow(), socket: join(dir, 'default'), answers: [], asked: [] })
    writeFileSync(tmux.socket, '')
    forgetTmuxServer()
    on('darwin')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (!running.has(pid)) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      if (signal !== 0) signals.push([pid, signal])
      return true
    }) as typeof process.kill)
  })
  afterEach(() => { Object.defineProperty(process, 'platform', platform); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

  it('is believed with none read from yet, and nothing else is asked', async () => {
    tmux.answers = [refused()]
    expect(await tmuxPaneState('%1')).toBe('gone')
    expect(tmux.asked.map(([file]) => file)).toEqual(['tmux'])
  })

  it.each([
    ['is stopped', psRow({ stat: 'Ts' })],
    ['started to the second as ps has it', psRow({ start: STARTED - 2 })],
  ])('did not answer on macOS while the server last read from still runs and %s', async (_, ps) => {
    heardTmuxServer(`4242:${STARTED}`)
    Object.assign(tmux, { ps, answers: [refused(), refused()] })
    expect(await tmuxPaneState('%1')).toBe('unknown')
    expect(tmuxServerKnown()).toBe(true)
  })

  it('did not answer, and is sent nothing, while ps does not say whose the pid is', async () => {
    heardTmuxServer(`4242:${STARTED}`)
    tmux.ps = Object.assign(new Error('ps did not answer'), { code: 'ETIMEDOUT', killed: true })
    for (const says of [refused, removed]) {
      if (says === removed) rmSync(tmux.socket)
      tmux.answers = [says(), says()]
      expect(await tmuxPaneState('%1')).toBe('unknown')
    }
    expect([signals, tmuxServerKnown()]).toEqual([[], true])
  })

  it.each(['tmux: server', 'tmux'])('did not answer while the server last read from still runs on Linux as "%s", whenever the clock was set', async (comm) => {
    on('linux')
    heardTmuxServer(`4242:${STARTED}`)
    Object.assign(tmux, { ps: clockSet(comm), answers: [refused(), refused()] })
    expect(await tmuxPaneState('%1')).toBe('unknown')
    expect([signals, tmuxServerKnown()]).toEqual([[[4242, 'SIGUSR1']], true])
  })

  it.each(['darwin', 'linux'] as const)('asks a server that takes no client for its socket once a minute, and only that read waits for it (%s)', async (system) => {
    on(system)
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000_000)
    heardTmuxServer(`4242:${STARTED}`)
    const reads = async (count: number, asks: number) => {
      const before = signals.length
      tmux.asked = []
      tmux.answers = Array.from({ length: count + asks }, refused)
      for (let read = 0; read < count; read++) expect(await tmuxPaneState('%1')).toBe('unknown')
      expect([signals.length - before, tmux.asked.filter(([file]) => file === 'tmux').length]).toEqual([asks, count + asks])
    }
    await reads(5, 1)
    now.mockReturnValue(1_059_000)
    await reads(2, 0)
    now.mockReturnValue(1_060_000)
    await reads(3, 1)
    expect(vi.mocked(console.log).mock.calls).toEqual(Array(2).fill(['[terminal] tmux\'s socket took no client while its server (pid 4242) still ran — asked it to make a new one']))
    // Another server's own minute, and a removed socket, which is asked for at once.
    running.add(4343)
    heardTmuxServer(`4343:${STARTED}`)
    await reads(1, 1)
    rmSync(tmux.socket)
    tmux.answers = [removed(), ALIVE]
    expect(await tmuxPaneState('%1')).toMatchObject({ dead: false })
  })

  it.each([
    ['Linux', 'has exited', null],
    ['macOS', 'has exited', null],
    ['macOS', 'gave its pid to another program', psRow({ comm: '/usr/bin/vim' })],
    ['Linux', 'gave its pid to another program', psRow({ comm: 'vim' })],
    ['Linux', 'gave its pid to a tmux client', psRow({ comm: 'tmux: client' })],
    ['macOS', 'gave its pid to a tmux that started later', psRow({ start: STARTED + 60 })],
    ['macOS', 'has ended and is still listed', psRow({ stat: 'Z', comm: '(tmux)' })],
    ['macOS', 'has ended and is still listed by its name', psRow({ stat: 'Z' })],
    ['Linux', 'has ended and is still listed', psRow({ stat: 'Z', comm: 'tmux: server' })],
    ['macOS', 'is no longer listed', Object.assign(new Error('Command failed: ps'), { code: 1 })],
  ])('is believed on %s once the server last read from %s', async (system, _, ps) => {
    on(system === 'Linux' ? 'linux' : 'darwin')
    heardTmuxServer(`4242:${STARTED}`)
    if (ps === null) running.delete(4242)
    else tmux.ps = ps
    tmux.answers = [removed()]
    expect(await tmuxPaneState('%1')).toBe('gone')
    expect([signals, tmuxServerKnown()]).toEqual([[], false])
  })

  // The server takes 200 ms to make its socket, and what the key was for may be over by then (a Stop whose turn ended).
  it.each<[string, string, string[], (allowed: () => boolean) => Promise<unknown>, unknown]>([
    ['a key', 'send-keys', [], (allowed) => sendKeyToTmux('%1', 'Escape', allowed), false],
    ['typed words', 'paste-buffer', [], (allowed) => sendLiteralToTmux('%1', 'hi', allowed), false],
    ['the Enter of a message', 'send-keys', [''], (allowed) => sendToTmux('%1', 'hi', { allowed }), false],
  ])('does not send %s again once it is no longer allowed, and does while it is', async (_, verb, before, send, refusal) => {
    for (const still of [false, true]) {
      heardTmuxServer(`4242:${STARTED}`)
      signals = []
      Object.assign(tmux, { asked: [], answers: [...before, removed(), '', ''] })
      rmSync(tmux.socket, { force: true })
      expect(await send(() => still || !signals.length)).toBe(still ? true : refusal)
      expect(signals).toEqual([[4242, 'SIGUSR1']])
      expect(tmux.asked.filter(([, asked]) => asked === verb)).toHaveLength(still ? 2 : 1)
    }
  })

  it('asks a server on macOS whose socket was removed to make it again, and asks it the same once more', async () => {
    heardTmuxServer(`4242:${STARTED}`)
    rmSync(tmux.socket)
    tmux.answers = [removed(), ALIVE]
    expect(await tmuxPaneState('%1')).toMatchObject({ dead: false })
    expect(signals).toEqual([[4242, 'SIGUSR1']])
    expect(console.log).toHaveBeenCalledWith('[terminal] tmux\'s socket was removed while its server (pid 4242) still ran — asked it to make a new one')
    // One that cannot make it yet did not answer; it is asked once, not until it does.
    tmux.answers = [removed(), removed()]
    expect(await tmuxPaneState('%1')).toBe('unknown')
    expect([signals.length, existsSync(tmux.socket)]).toEqual([2, false])
  })

  it.each([
    ['Linux', 'was removed', () => { rmSync(tmux.socket); return removed() }],
    ['Linux', 'is one that an ended server left there', refused],
    ['macOS', 'is one that an ended server left there', refused],
  ])('asks a server on %s whose socket %s to make it again', async (system, _, says) => {
    if (system === 'Linux') { on('linux'); tmux.ps = clockSet() }
    heardTmuxServer(`4242:${STARTED}`)
    tmux.answers = [says(), ALIVE]
    expect(await tmuxPaneState('%1')).toMatchObject({ dead: false })
    expect([signals, tmuxServerKnown()]).toEqual([[[4242, 'SIGUSR1']], true])
  })
})
