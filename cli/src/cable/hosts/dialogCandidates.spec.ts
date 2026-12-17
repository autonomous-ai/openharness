// Which Claude Code and Codex processes the dialog look may read: those no listed agent holds. Every process here is
// made up, in the shapes externals/support.ts listProcesses gives: no test reads this machine's processes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { dialogCandidates } from './dialogCandidates.js'

/** No installed engine is known: identity comes from the rows alone, never from this machine's PATH. */
const OWNERSHIP: AgentCommandOwnershipSnapshot = {
  cursorFileKeys: new Set(), grokFileKeys: new Set(), conflictingFileKeys: new Set(),
  agentCandidates: [], cursorAgentCandidates: [], grokCandidates: [],
}
const HOME = '/Users/someone'
const CLAUDE_NATIVE = `${HOME}/.local/share/claude/versions/2.1.246`
const NODE = '/opt/homebrew/bin/node'
const CODEX_JS = '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'
const CODEX_NATIVE = '/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex/codex'

/** macOS: `executable` cut to 16 bytes, the whole path beside, a start from ps's lstart. */
const mac = (pid: number, ppid: number, command: string, args: string = command, generation: string | null = `ps:${1_765_000_000_000 + pid}`): RunningProcess =>
  ({ pid, ppid, executable: command.slice(0, 16), commandPath: command, args, ...(generation ? { generation } : {}) })
/** Linux: `comm` cut to 15 bytes, no path, a start in clock ticks. */
const linux = (pid: number, ppid: number, comm: string, args: string): RunningProcess =>
  ({ pid, ppid, executable: comm.slice(0, 15), args, generation: `linux:${90_000 + pid}` })

/** A terminal and its login shell (12), as tmux makes a pane on macOS. */
const PANE = [mac(10, 1, '/opt/homebrew/bin/tmux', 'tmux'), mac(11, 10, 'login', 'login -pfl someone'), mac(12, 11, '-zsh')]

const candidates = (rows: readonly RunningProcess[], listed: readonly number[] = []) =>
  dialogCandidates(rows, new Set(listed), OWNERSHIP)

beforeEach(() => {
  // An override would name the engine by its path: none here.
  vi.stubEnv('PATH', '')
  vi.stubEnv('CLAUDE_PATH', '')
  vi.stubEnv('CODEX_PATH', '')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('dialogCandidates', () => {
  it('Claude Code\'s native binary, named by its version, and npm\'s node running it, are candidates', () => {
    const rows = [
      ...PANE,
      mac(100, 12, CLAUDE_NATIVE),
      linux(200, 12, 'node', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'),
    ]
    expect(candidates(rows)).toEqual([
      { pid: 100, generation: rows[3].generation, engine: 'claude', group: [100] },
      { pid: 200, generation: rows[4].generation, engine: 'claude', group: [200] },
    ])
  })

  it('Codex from npm is one candidate: its launcher, its native child in its group', () => {
    const rows = [...PANE, mac(300, 12, NODE, `node ${CODEX_JS}`), mac(301, 300, CODEX_NATIVE)]
    expect(candidates(rows)).toEqual([{ pid: 300, generation: rows[3].generation, engine: 'codex', group: [300, 301] }])
    // Linux, where comm keeps 15 bytes of the native binary's name.
    const linuxRows = [linux(400, 1, 'node', `node ${CODEX_JS}`),
      linux(401, 400, 'codex-x86_64-unknown-linux-musl', '/usr/lib/node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/codex/codex-x86_64-unknown-linux-musl')]
    expect(candidates(linuxRows)).toEqual([{ pid: 400, generation: linuxRows[0].generation, engine: 'codex', group: [400, 401] }])
  })

  it('a Codex server (app-server, mcp-server) is no candidate', () => {
    expect(candidates([
      ...PANE,
      mac(500, 12, '/opt/homebrew/bin/codex', 'codex app-server --listen unix://'),
      mac(501, 12, '/opt/homebrew/bin/codex', 'codex mcp-server'),
      mac(502, 12, `${HOME}/.codex/packages/app-server-daemon/current/bin/codex`, `${HOME}/.codex/packages/app-server-daemon/current/bin/codex app-server --managed-daemon`),
    ])).toEqual([])
  })

  it('a listed group is no candidate: by its own pid, by its native child\'s, or an engine started under a listed one', () => {
    expect(candidates([...PANE, mac(100, 12, CLAUDE_NATIVE)], [100])).toEqual([])
    const npmCodex = [...PANE, mac(300, 12, NODE, `node ${CODEX_JS}`), mac(301, 300, CODEX_NATIVE)]
    expect(candidates(npmCodex, [301])).toEqual([])
    expect(candidates(npmCodex, [300])).toEqual([])
    // Claude Code started inside a Codex turn on the same terminal: one candidate, the outer engine, and none once
    // either is listed.
    const nested = [...PANE, mac(600, 12, '/opt/homebrew/bin/codex', 'codex'), mac(601, 600, '/bin/bash', '/bin/bash'),
      mac(602, 601, CLAUDE_NATIVE)]
    expect(candidates(nested)).toEqual([{ pid: 600, generation: nested[3].generation, engine: 'codex', group: [600, 602] }])
    expect(candidates(nested, [600])).toEqual([])
    expect(candidates(nested, [602])).toEqual([])
    // Codex's daemon runs the turn of a TUI its hooks list: an engine its turn started is under a listed process.
    const served = [...PANE, mac(700, 12, '/opt/homebrew/bin/codex', 'codex app-server --managed-daemon'),
      mac(701, 700, '/bin/zsh', '/bin/zsh'), mac(702, 701, CLAUDE_NATIVE)]
    expect(candidates(served)).toEqual([{ pid: 702, generation: served[5].generation, engine: 'claude', group: [702] }])
    expect(candidates(served, [700])).toEqual([])
  })

  it('a listed process below it holds it, whatever its program: Codex\'s daemon its first TUI started, a hook\'s shell', () => {
    // Codex 0.167+: the first TUI starts the daemon, which runs every hook, below it until that TUI exits.
    const daemon = [...PANE, mac(900, 12, '/opt/homebrew/bin/codex', 'codex'),
      mac(901, 900, `${HOME}/.codex/packages/app-server-daemon/current/bin/codex`, `${HOME}/.codex/packages/app-server-daemon/current/bin/codex app-server --managed-daemon`)]
    expect(candidates(daemon).map(({ pid }) => pid)).toEqual([900])
    expect(candidates(daemon, [901])).toEqual([])
    const shell = [...PANE, mac(100, 12, CLAUDE_NATIVE), mac(101, 100, '/bin/zsh', '/bin/zsh -c hook')]
    expect(candidates(shell, [101])).toEqual([])
  })

  it('a process with no start is no candidate', () => {
    expect(candidates([...PANE, mac(100, 12, CLAUDE_NATIVE, CLAUDE_NATIVE, null)])).toEqual([])
  })

  it('a program whose arguments only mention claude or codex is no candidate', () => {
    expect(candidates([
      ...PANE,
      mac(800, 12, '/usr/bin/python3', 'python worker.py "ask claude"'),
      mac(801, 12, '/usr/bin/vim', 'vim notes-on-codex.md'),
      linux(802, 12, 'python3', 'python3 worker.py codex'),
    ])).toEqual([])
  })
})
