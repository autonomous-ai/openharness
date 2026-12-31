// Whether a person has a terminal before them: by who made it, and by who looks at it (personsTerminal.ts). Every path and name is made
// up, and the tmux servers are this file's own.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveBinaryOnPath } from '../../lib/binaryOnPath.js'
import { listProcesses } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { isolatedTmux, type IsolatedTmux } from '../../testing/isolatedTmux.js'
import { type Before, inPersonsTerminal, type PersonsTerminalDeps } from './personsTerminal.js'

const present = async () => ({ state: 'present' as const })
const at = (n: number): number => Date.parse('2026-12-31T08:00:00.000Z') + n * 60_000
/** A process, by its number and its parent's, its program, its terminal's number (0: none), and when it started. */
type Made = [pid: number, ppid: number, program: string, tty: number, started?: number, args?: string]
const tableOf = (...rows: Made[]): Map<number, RunningProcess> => new Map(rows.map(([pid, ppid, program, tty, started = 0, args = program]) =>
  [pid, { pid, ppid, executable: program, args, tty: tty ? `ttys00${tty}` : null, started: at(started) }]))
const look = async (table: Map<number, RunningProcess>, deps: Partial<PersonsTerminalDeps> = {}): Promise<Before | null | undefined> => (await inPersonsTerminal([100], table, {
  tmux: present, exec: async () => '', ttys: async () => new Map(), platform: 'darwin', bundleId: async (bundle) => BUNDLES[bundle], ...deps,
})).get(100)
/** When 100 is before a person: minutes since the first, 0 from its start; null for nobody, undefined for not known. */
async function since(table: Map<number, RunningProcess>, deps: Partial<PersonsTerminalDeps> = {}): Promise<number | null | undefined> {
  const found = await look(table, deps)
  return found ? found.from && Math.floor((found.from - at(0)) / 60_000) : found
}
const BUNDLES: Record<string, string> = {
  '/Applications/iTerm.app': 'com.googlecode.iterm2', '/Applications/Alacritty.app': 'org.alacritty', '/Applications/Zed.app': 'dev.zed.Zed',
  '/Applications/Xcode.app': 'com.apple.dt.Xcode', '/Applications/VSCodium.app': 'com.vscodium',
  '/Applications/Kiro.app': 'dev.kiro.desktop', '/Applications/Emacs.app': 'org.gnu.Emacs',
}
const PI: Made[] = [[100, 99, 'pi', 1], [99, 98, 'zsh', 1]]

describe('who made it', () => {
  it.each<[string, NodeJS.Platform]>([
    ['/Applications/iTerm.app/Contents/MacOS/iTerm2', 'darwin'],
    ['/Applications/Alacritty.app/Contents/MacOS/alacritty', 'darwin'],
    ['/Applications/Zed.app/Contents/MacOS/zed', 'darwin'],
    ['iTermServer-3.6.1', 'darwin'],
    ['/Applications/WezTerm.app/Contents/MacOS/wezterm-gui', 'darwin'],
    ['/Applications/VSCodium.app/Contents/Frameworks/VSCodium Helper.app/Contents/MacOS/VSCodium Helper', 'darwin'],
    ['/Users/made/.local/share/made/Herdr Core.app/Contents/MacOS/herdr-core', 'darwin'],
    // It writes its own title over its name.
    ['sshd-session: made@ttys001', 'darwin'],
    ['/usr/sbin/sshd', 'darwin'],
    ['zed-editor', 'linux'],
    ['cosmic-term', 'linux'],
    ['/usr/bin/etterminal', 'linux'],
    ['/usr/sbin/tailscaled', 'linux'],
    ['/Applications/Kiro.app/Contents/Frameworks/Kiro Helper.app/Contents/MacOS/Kiro Helper', 'darwin'],
    ['/Applications/Emacs.app/Contents/MacOS/Emacs', 'darwin'],
    ['gnome-terminal-', 'linux'],
    ['ghostty', 'linux'],
    ['code', 'linux'],
    ['sshd', 'linux'],
  ])('a terminal, or a login from another computer: %s on %s', async (program, platform) => {
    expect(await since(tableOf(...PI, [98, 1, program, 0]), { platform })).toBe(0)
  })

  it.each<[string, NodeJS.Platform]>([
    ['/opt/homebrew/bin/expect', 'darwin'],
    ['/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python', 'darwin'],
    ['/Users/made/Downloads/iTerm.app/Contents/MacOS/iTerm2', 'darwin'],
    ['python3', 'linux'],
    ['node', 'linux'],
    // Claude Code from npm: not the Claude app, whose program has that name on Windows.
    ['claude.exe', 'linux'],
    ['harness-pty', 'linux'],
    ['/Users/made/sshd: x/tidy', 'darwin'],
  ])('a script\'s, or one that isn\'t known: %s on %s', async (program, platform) => {
    expect(await since(tableOf(...PI, [98, 1, program, 0]), { platform })).toBeNull()
    // At a person's own screen too: what it types is not theirs.
    expect(await since(tableOf(...PI, [98, 97, program, 2], [97, 1, 'kitty', 0]), { platform })).toBeNull()
  })

  it.each(['/Users/made/.local/bin/zsh (figterm)', 'kiro-cli-term', 'nvim', 'vim', 'emacs'])('one that a person has in their own terminal: before them as that is: %s', async (program) => {
    const inIt = (outer: string): Map<number, RunningProcess> => tableOf(...PI, [98, 97, program, 2], [97, 96, 'zsh', 2], [96, 1, outer, 0])
    expect(await since(inIt('kitty'))).toBe(0)
    expect(await since(inIt('expect'))).toBeNull()
    // The editor's own server has none, and a script's editor has nobody.
    expect(await since(tableOf(...PI, [98, 97, program, 0], [97, 96, program, 2], [96, 95, 'zsh', 2], [95, 1, 'kitty', 0]))).toBe(0)
    expect(await since(tableOf(...PI, [98, 1, program, 0]))).toBeNull()
  })

  it.each(['nvim --headless', 'vim -es', 'emacs --daemon', 'emacs --batch', 'emacs --fg-daemon'])('an editor that nobody is at: none: %s', async (args) => {
    expect(await since(tableOf(...PI, [98, 97, args.split(' ')[0], 2, 0, args], [97, 96, 'zsh', 2], [96, 1, 'kitty', 0]))).toBeNull()
  })

  it('one that isn\'t known is told of, by its process alone', async () => {
    const unknown = vi.fn()
    await since(tableOf(...PI, [98, 1, 'expect', 0]), { unknown })
    await since(tableOf(...PI, [98, 1, 'kitty', 0]), { unknown })
    expect(unknown.mock.calls).toEqual([[98]])
  })

  it('the terminal of an editor that is connected to this computer', async () => {
    const run = (args: string): Made => [98, 1, 'node', 0, 0, args]
    expect(await since(tableOf(...PI, run('/home/made/.vscode-server/bin/1/node /home/made/.vscode-server/bin/1/out/bootstrap-fork --type=ptyHost --log')), { platform: 'linux' })).toBe(0)
    expect(await since(tableOf(...PI, run('/home/made/.vscode-server/bin/1/node /home/made/.vscode-server/bin/1/out/bootstrap-fork --type=extensionHost')), { platform: 'linux' })).toBeNull()
  })

  it('past a login that is another account\'s; the computer\'s own console; and with no terminal, or one that isn\'t known: none', async () => {
    const table = tableOf(...PI, [98, 97, 'login', 1], [97, 1, 'kitty', 0])
    table.set(98, { ...table.get(98)!, other: true })
    expect(await since(table)).toBe(0)
    const console = tableOf(...PI, [98, 1, 'login', 1])
    expect(await since(console)).toBeNull()
    for (const row of console.values()) row.tty = 'tty1'
    expect(await since(console, { platform: 'linux' })).toBe(0)
    expect(await since(tableOf([100, 99, 'pi', 0], [99, 1, 'kitty', 0]))).toBeUndefined()
    delete table.get(97)!.tty
    expect(await since(table)).toBeUndefined()
    expect(await since(table, { ttys: async (pids) => new Map(pids.map((pid) => [pid, null])) })).toBe(0)
    expect(await since(tableOf())).toBeUndefined()
  })
})

describe('in a multiplexer', () => {
  const said = (...lines: string[]) => ({ exec: vi.fn(async (_program: string, _args: readonly string[]) => lines.join('\n')) })
  const PANE = `pane|$1|/dev/ttys001|${at(5) / 1_000}|1`, CLIENT = `client|$1|/dev/ttys005|50|${at(5) / 1_000}`
  const TMUX: Made[] = [...PI, [98, 1, 'tmux', 0, 0, 'tmux new-session -d'], [50, 49, 'tmux', 5, 5], [49, 48, 'zsh', 5], [48, 1, 'kitty', 0]]

  it('tmux: from when a person came to its session, and none while nobody has, or it is another session\'s', async () => {
    expect(await since(tableOf(...TMUX), said(PANE, CLIENT))).toBe(5)
    expect(await since(tableOf(...TMUX), said(PANE))).toBeNull()
    expect(await since(tableOf(...TMUX), said(PANE, 'pane|$2|/dev/ttys002|1|1', 'client|$2|/dev/ttys005|50'))).toBeNull()
    expect(await since(tableOf(...TMUX), said())).toBeUndefined()
    expect(await since(tableOf(...TMUX), { ...said(PANE, CLIENT), tmux: async () => ({ state: 'absent', reason: 'made up' }) })).toBeUndefined()
  })

  it('tmux: a client that a script holds, an agent\'s, and one that shows nobody anything are no person', async () => {
    const [pi, shell, server, client, zsh] = TMUX
    for (const rows of [[client, zsh, [48, 1, 'expect', 0]], [client, [49, 48, 'claude', 5], [48, 1, 'kitty', 0]]] as Made[][]) {
      expect(await since(tableOf(pi, shell, server, ...rows), said(PANE, CLIENT))).toBeNull()
    }
    // By a pipe, begun at a person's screen: `ps` has it on that terminal, and tmux on none.
    expect(await since(tableOf(...TMUX), said(PANE, 'client|$1||50'))).toBeNull()
  })

  it('tmux: a client that came after the list was read is looked for on one read now, and isn\'t known where there is none', async () => {
    const before = tableOf(...TMUX.filter(([pid]) => pid !== 50)), now = vi.fn(async () => tableOf(...TMUX))
    expect(await since(before, { ...said(PANE, CLIENT), now })).toBe(5)
    expect(now).toHaveBeenCalledTimes(1)
    expect(await since(before, said(PANE, CLIENT))).toBeUndefined()
    expect(await since(before, { ...said(PANE, CLIENT), now: async () => undefined })).toBeUndefined()
  })

  it('tmux: another of theirs comes: before them since the first of them runs', async () => {
    const both: Made[] = [...TMUX, [60, 59, 'tmux', 6, 7], [59, 58, 'zsh', 6], [58, 1, 'kitty', 0]]
    const second = said(PANE.replace(String(at(5) / 1_000), String(at(7) / 1_000)), CLIENT, `client|$1|/dev/ttys006|60|${at(7) / 1_000}`)
    const found = (await look(tableOf(...both), second))!
    expect([found.from, found.came].map((ms) => Math.floor((ms - at(0)) / 60_000))).toEqual([7, 5])
  })

  it('a person can leave a multiplexer, and a window there may be behind another; an app\'s terminal is theirs for good', async () => {
    expect(await look(tableOf(...TMUX), said(PANE, CLIENT))).toMatchObject({ canLeave: true, isInFront: true })
    expect(await look(tableOf(...TMUX), said(PANE.replace(/1$/, '0'), CLIENT))).toMatchObject({ canLeave: true, isInFront: false })
    expect(await look(tableOf(...PI, [98, 1, 'kitty', 0]))).toEqual({ from: 0, came: 0, canLeave: false, isInFront: true })
  })

  it('tmux: the server that has the pane is asked, once for all of its panes', async () => {
    const one = said(PANE, `pane|$1|/dev/ttys003|${at(5) / 1_000}|1`, CLIENT)
    const table = tableOf(...TMUX.filter(([pid]) => pid !== 98), [98, 1, 'tmux: server', 0, 0, 'tmux -2 -f /made/conf -L made new-session -S x'], [200, 98, 'pi', 3])
    expect([...(await inPersonsTerminal([100, 200], table, { tmux: async () => ({ state: 'adopted', path: '/made/bin/tmux', from: 'login shell' }), ...one, platform: 'linux' })).keys()]).toEqual([100, 200])
    expect(one.exec).toHaveBeenCalledTimes(1)
    const [program, args] = one.exec.mock.calls[0]
    expect([program, ...args.slice(0, 3)]).toEqual(['/made/bin/tmux', '-L', 'made', 'list-panes'])
  })

  it('terminals that the list doesn\'t name are asked for in one run for all', async () => {
    const table = tableOf(...TMUX, [200, 98, 'pi', 3]), ttys = vi.fn(async (pids: readonly number[]) => new Map(pids.map((pid) => [pid, named.get(pid) ?? null])))
    const named = new Map([...table].map(([pid, { tty }]) => [pid, tty && `/dev/${tty}`]))
    for (const row of table.values()) delete row.tty
    const found = await inPersonsTerminal([100, 200], table, { tmux: present, ...said(PANE, CLIENT), ttys, platform: 'linux' })
    expect([...found.keys()]).toEqual([100])
    // And one more for the client's.
    expect(ttys).toHaveBeenCalledTimes(2)
    expect(ttys.mock.calls.flatMap(([pids]) => pids)).toHaveLength(table.size)
  })

  it('one in another: from the later of the two, and no person where two show each other', async () => {
    const table = tableOf(...PI, [98, 1, 'tmux', 0], [50, 40, 'tmux', 5, 5], [40, 1, 'zellij', 0], [60, 59, 'zellij', 6, 7], [59, 1, 'kitty', 0])
    expect(await since(table, said(PANE, CLIENT))).toBe(7)
    const loop = tableOf(...PI, [98, 1, 'tmux', 0], [50, 98, 'tmux', 5, 5])
    expect(await since(loop, said(PANE, `pane|$1|/dev/ttys005|${at(5) / 1_000}|1`, CLIENT))).toBeNull()
  })

  it.each(['zellij', 'herdr', 'SCREEN'])('%s: from when its one client came, where there is one server', async (program) => {
    const server: Made = [98, 1, program, 0], client: Made = [60, 59, program.toLowerCase(), 6, 7], app: Made = [59, 1, 'kitty', 0]
    expect(await since(tableOf(...PI, server, client, app))).toBe(7)
    expect(await since(tableOf(...PI, server))).toBeNull()
    // Which of two the client shows isn't told.
    expect(await since(tableOf(...PI, server, client, app, [97, 1, program, 0]))).toBeUndefined()
    // One in a pane of its own is no client of anybody's.
    expect(await since(tableOf(...PI, server, [60, 99, program.toLowerCase(), 1, 7]))).toBeNull()
    // herdr's server is a child of its first client.
    expect(await since(tableOf(...PI, [98, 60, program, 0], client, app))).toBe(7)
  })
})

describe.skipIf(!resolveBinaryOnPath('tmux'))('a tmux of a script\'s own', () => {
  let inner: IsolatedTmux, outer: IsolatedTmux
  beforeAll(async () => { [inner, outer] = [await isolatedTmux({ TERM: 'xterm-256color' }), await isolatedTmux({ TERM: 'xterm-256color' })] })
  afterAll(async () => { await inner.close(); await outer.close() })

  /** What is said of [pid] now, the other's server standing for a person's terminal. */
  async function looked(pid: number): Promise<Before | null | undefined> {
    const server = Number(await outer.run('display-message', '-p', '#{pid}'))
    const table = new Map((await listProcesses()).map((row) => [row.pid, row.pid === server ? { ...row, executable: 'kitty', commandPath: 'kitty', args: 'kitty' } : row]))
    return (await inPersonsTerminal([pid], table, { tmux: present })).get(pid)
  }
  const opens = async (...args: string[]): Promise<number> => Number(await inner.run(...args, '-P', '-F', '#{pane_pid}', 'sleep 600'))
  const attach = (how: string): Promise<string> => outer.run('send-keys', `TMUX= '${resolveBinaryOnPath('tmux')}' -S '${inner.socket}' ${how}`, 'Enter')

  it('typed into with nobody there: no person\'s, until one comes, and no more once they left', async () => {
    const pid = await opens('new-session', '-d', '-s', 'a')
    await inner.run('send-keys', '-t', 'a', 'made up', 'Enter')
    await outer.run('new-session', '-d', '-x', '80', '-y', '24', '/bin/sh')
    expect(await looked(pid)).toBeNull()
    // One of a script's, by a pipe, at a person's screen.
    await outer.run('send-keys', `sleep 20 | TMUX= '${resolveBinaryOnPath('tmux')}' -S '${inner.socket}' -C attach -t a >/dev/null 2>&1 &`, 'Enter')
    await vi.waitFor(async () => expect(await inner.run('list-clients', '-F', '#{client_control_mode}')).toBe('1'), 10_000)
    expect(await looked(pid)).toBeNull()
    await inner.run('detach-client', '-s', 'a')
    const came = Date.now()
    await attach('attach -t a')
    await vi.waitFor(async () => expect(await looked(pid)).toMatchObject({ canLeave: true, isInFront: true }), 10_000)
    const { from } = (await looked(pid))!
    expect(from).toBeGreaterThanOrEqual(came - 1)
    expect(from).toBeLessThan(came + 10_000)
    // Another window, behind theirs.
    expect(await looked(await opens('new-window', '-d', '-t', 'a'))).toMatchObject({ isInFront: false })
    await inner.run('detach-client', '-s', 'a')
    await vi.waitFor(async () => expect(await looked(pid)).toBeNull(), 10_000)
  }, 60_000)
})
