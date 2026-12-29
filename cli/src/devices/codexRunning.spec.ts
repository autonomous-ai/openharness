// Which processes are a Codex that may run a session, and how long ago the devices' Codex agents at work were last
// active. Every process and agent here is made up: no test reads this machine's processes or transcripts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunningProcess } from '../lib/sessionSearch/externals/types.js'
import { codexRun, codexTurnAges, readCodexRun, type TurnRow } from './codexRunning.js'

/** A row as externals/support.ts listProcesses gives it: `executable` the system's name, macOS's whole path beside. */
const row = (pid: number, executable: string, args: string, extra: Partial<RunningProcess> = {}): RunningProcess =>
  ({ pid, ppid: 1, executable, args, ...extra })

const NPM_CODEX = '/usr/local/lib/node_modules/@openai/codex/bin/codex.js'
const LINUX_CODEX = '/opt/codex/codex-aarch64-unknown-linux-musl'
const WINDOWS_CODEX = 'C:\\Users\\p\\AppData\\Local\\Programs\\codex\\codex.exe'
/** Harness's own `plugin add` through npm's launcher (20) and the native Codex it starts (21). */
const OWN_ADD = [
  row(20, 'node', `node ${NPM_CODEX} plugin add harness-device@openharness --json`),
  row(21, 'codex', 'codex plugin add harness-device@openharness --json', { ppid: 20 }),
]
/** The TUIs' managed daemon as Codex 0.172+ runs it: its app server (30) under its supervisor (31). */
const DAEMON = row(30, 'codex', 'codex app-server --listen unix:// --analytics-default-enabled --managed-daemon', { ppid: 31 })
const LOOP = row(31, 'codex', 'codex app-server daemon pid-update-loop')

const chatgpt = '/Applications/ChatGPT.app/Contents/Resources/codex'
const vscode = '/Users/p/.vscode/extensions/openai.chatgpt-26.1.0/bin/macos-aarch64/codex'
/** Every Codex but the daemon: each may run a session of its own. */
const LIVE: [string, RunningProcess][] = [
  ['a TUI', row(10, 'codex', 'codex')],
  ['codex exec', row(10, 'codex', 'codex exec "fix it"')],
  ['codex queue', row(10, 'codex', 'codex queue --thread 019abc00-0000-7000-8000-000000000001')],
  ["the ChatGPT app's server", row(10, chatgpt.slice(0, 16), `${chatgpt} app-server`, { commandPath: chatgpt })],
  ["the VS Code extension's server", row(10, vscode.slice(0, 16), `${vscode} app-server`, { commandPath: vscode })],
  ["npm's launcher", row(10, 'node', `node ${NPM_CODEX}`)],
  ["Linux's native binary, its comm cut to 15 bytes", row(10, 'codex-aarch64-u', LINUX_CODEX)],
  ['Windows', row(10, WINDOWS_CODEX, `${WINDOWS_CODEX} app-server`)],
  ['codex-acp', row(10, '/opt/bin/codex-acp', '/opt/bin/codex-acp')],
]

beforeEach(() => {
  // The engine lookup reads PATH: never the worker's, whose folders decide what engineBin.ts covers (#4983).
  vi.stubEnv('PATH', '')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('codexRun', () => {
  it.each(LIVE)('every Codex counts: %s', (_, process) => {
    expect(codexRun([process], [])).toBe('live')
  })

  it.each([
    ['its app server', DAEMON],
    ['its supervisor', LOOP],
    ['its app server with a setting', row(30, 'codex', 'codex -c analytics.enabled=true app-server --listen unix:// --managed-daemon')],
    ["npm's app server", row(30, 'node', `node ${NPM_CODEX} app-server --listen unix:// --managed-daemon`)],
    ["npm's supervisor", row(31, 'node', `node ${NPM_CODEX} app-server daemon pid-update-loop`)],
    ["Linux's app server", row(30, 'codex-aarch64-u', `${LINUX_CODEX} app-server --listen unix:// --managed-daemon`)],
    ["Windows' app server", row(30, WINDOWS_CODEX, `${WINDOWS_CODEX} app-server --listen unix:// --managed-daemon`)],
  ])("the TUIs' managed daemon alone is the daemon, in each shape it runs as: %s", (_, process) => {
    expect(codexRun([process], [])).toBe('daemon')
  })

  it("the daemon's app server and its supervisor together are the daemon", () => {
    expect(codexRun([LOOP, DAEMON], [])).toBe('daemon')
  })

  it.each([
    ...LIVE,
    ["an app server on a unix socket that is not the daemon's", row(10, 'codex', 'codex app-server --listen unix:///tmp/app.sock')],
  ])('beside the daemon, every other Codex is live: %s', (_, process) => {
    expect(codexRun([LOOP, DAEMON, process], [])).toBe('live')
  })

  it.each([
    ['a prompt', row(10, 'codex', 'codex exec "why does app-server --managed-daemon hang"')],
    ['a quoted prompt', row(10, 'codex', 'codex "app-server daemon pid-update-loop"')],
    ['another daemon command', row(10, 'codex', 'codex app-server daemon stop')],
  ])("the daemon's words anywhere else are no daemon: %s", (_, process) => {
    expect(codexRun([process], [])).toBe('live')
  })

  it('under the daemon, a Codex is live and a tool command is no Codex', () => {
    expect(codexRun([LOOP, DAEMON, row(40, 'codex', 'codex exec "fix it"', { ppid: 30 })], [])).toBe('live')
    expect(codexRun([LOOP, DAEMON, row(40, 'bash', 'bash -c "npm test"', { ppid: 30 })], [])).toBe('daemon')
  })

  it("Harness's own commands and what runs under them do not count", () => {
    expect(codexRun(OWN_ADD, [20])).toBe('none')
    expect(codexRun(OWN_ADD, [])).toBe('live')
    expect(codexRun([...OWN_ADD, LOOP, DAEMON], [20])).toBe('daemon')
  })

  it.each([
    ['vim codex.json', row(10, 'vim', 'vim codex.json')],
    ['node server.js', row(10, 'node', 'node server.js')],
    ['codexbar', row(10, 'codexbar', 'codexbar')],
    ['a lone codex --version', row(10, 'codex', 'codex --version')],
  ])('what is not Codex does not count: %s', (_, process) => {
    expect(codexRun([process], [])).toBe('none')
  })
})

describe('readCodexRun', () => {
  it('a table that cannot be read counts as live', async () => {
    await expect(readCodexRun({ processes: async () => [], own: async () => [] })).resolves.toBe('live')
    await expect(readCodexRun({ processes: () => Promise.reject(new Error('ps failed')), own: async () => [] }))
      .resolves.toBe('live')
  })

  it('a record that cannot be read leaves nothing out', async () => {
    await expect(readCodexRun({ processes: async () => [OWN_ADD[0]!], own: () => Promise.reject(new Error('unreadable')) }))
      .resolves.toBe('live')
  })

  it("no Codex but Harness's own command is none", async () => {
    await expect(readCodexRun({ processes: async () => [...OWN_ADD, row(30, 'node', 'node server.js')], own: async () => [20] }))
      .resolves.toBe('none')
  })
})

describe('codexTurnAges', () => {
  const NOW = 1_800_000_000_000
  const agent = (id: string, engine: string, state: string, lastActivityAt = NOW - 60_000): TurnRow =>
    ({ id, engine, state, lastActivityAt })
  const working = (lastActivityAt: number): TurnRow[] => [agent('c1', 'codex', 'working', lastActivityAt)]

  it('only Codex agents at work count, by how long ago they were last active', async () => {
    const rows = [
      agent('c1', 'codex', 'working'), agent('c2', 'codex', 'needs-you'), agent('c3', 'codex', 'idle'),
      agent('c4', 'codex', 'done'), agent('a1', 'claude', 'working'),
    ]
    const transcriptMtime = vi.fn(async (_id: string): Promise<number | null> => null)
    await expect(codexTurnAges({ list: () => rows, transcriptMtime }, NOW)).resolves.toEqual([60_000])
    expect(transcriptMtime.mock.calls).toEqual([['c1']])
    await expect(codexTurnAges(null, NOW)).resolves.toEqual([])
  })

  it('a working row whose last hook is 40 minutes old but whose transcript was written 1 minute ago still holds', async () => {
    const rows = working(NOW - 40 * 60_000)
    await expect(codexTurnAges({ list: () => rows, transcriptMtime: async () => NOW - 60_000 }, NOW))
      .resolves.toEqual([60_000])
    await expect(codexTurnAges({ list: () => rows, transcriptMtime: async () => NOW - 50 * 60_000 }, NOW))
      .resolves.toEqual([40 * 60_000])
  })

  it('a missing or unreadable transcript falls back to the last hook', async () => {
    const rows = working(NOW - 40 * 60_000)
    await expect(codexTurnAges({ list: () => rows, transcriptMtime: async () => null }, NOW))
      .resolves.toEqual([40 * 60_000])
    await expect(codexTurnAges({ list: () => rows, transcriptMtime: () => Promise.reject(new Error('stat failed')) }, NOW))
      .resolves.toEqual([40 * 60_000])
  })

  it('at most 64 transcripts are read', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => agent(`c${i}`, 'codex', 'working'))
    const transcriptMtime = vi.fn(async (_id: string): Promise<number | null> => null)
    await expect(codexTurnAges({ list: () => rows, transcriptMtime }, NOW)).resolves.toHaveLength(70)
    expect(transcriptMtime).toHaveBeenCalledTimes(64)
  })
})
