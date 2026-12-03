// Which processes are a Codex that may run a session. Every process here is made up: no test reads this machine's
// processes.
import { describe, expect, it } from 'vitest'
import type { RunningProcess } from '../lib/sessionSearch/externals/types.js'
import { anyCodex, codexMayRun } from './codexRunning.js'

/** A row as externals/support.ts listProcesses gives it: `executable` the system's name, macOS's whole path beside. */
const row = (pid: number, executable: string, args: string, extra: Partial<RunningProcess> = {}): RunningProcess =>
  ({ pid, ppid: 1, executable, args, ...extra })

const NPM_CODEX = '/usr/local/lib/node_modules/@openai/codex/bin/codex.js'
/** Harness's own `plugin add` through npm's launcher (20) and the native Codex it starts (21). */
const OWN_ADD = [
  row(20, 'node', `node ${NPM_CODEX} plugin add harness-device@openharness --json`),
  row(21, 'codex', 'codex plugin add harness-device@openharness --json', { ppid: 20 }),
]

describe('anyCodex', () => {
  const chatgpt = '/Applications/ChatGPT.app/Contents/Resources/codex'
  const vscode = '/Users/p/.vscode/extensions/openai.chatgpt-26.1.0/bin/macos-aarch64/codex'
  const windows = 'C:\\Users\\p\\AppData\\Local\\Programs\\codex\\codex.exe'
  it.each([
    ['a TUI', row(10, 'codex', 'codex')],
    ['codex exec', row(10, 'codex', 'codex exec "fix it"')],
    ['codex queue', row(10, 'codex', 'codex queue --thread 019abc00-0000-7000-8000-000000000001')],
    ['the managed daemon', row(10, 'codex', 'codex app-server --listen unix:///tmp/codex.sock --managed-daemon')],
    ["the ChatGPT app's server", row(10, chatgpt.slice(0, 16), `${chatgpt} app-server`, { commandPath: chatgpt })],
    ["the VS Code extension's server", row(10, vscode.slice(0, 16), `${vscode} app-server`, { commandPath: vscode })],
    ["npm's launcher", row(10, 'node', `node ${NPM_CODEX}`)],
    ["Linux's native binary, its comm cut to 15 bytes", row(10, 'codex-aarch64-u', '/opt/codex/codex-aarch64-unknown-linux-musl')],
    ['Windows', row(10, windows, `${windows} app-server`)],
    ['codex-acp', row(10, '/opt/bin/codex-acp', '/opt/bin/codex-acp')],
  ])('every Codex counts: %s', (_, process) => {
    expect(anyCodex([process], [])).toBe(true)
  })

  it("Harness's own commands and what runs under them do not count", () => {
    expect(anyCodex(OWN_ADD, [20])).toBe(false)
    expect(anyCodex(OWN_ADD, [])).toBe(true)
  })

  it.each([
    ['vim codex.json', row(10, 'vim', 'vim codex.json')],
    ['node server.js', row(10, 'node', 'node server.js')],
    ['codexbar', row(10, 'codexbar', 'codexbar')],
    ['a lone codex --version', row(10, 'codex', 'codex --version')],
  ])('what is not Codex does not count: %s', (_, process) => {
    expect(anyCodex([process], [])).toBe(false)
  })
})

describe('codexMayRun', () => {
  it('a table that cannot be read counts as running', async () => {
    await expect(codexMayRun({ processes: async () => [], own: async () => [] })).resolves.toBe(true)
    await expect(codexMayRun({ processes: () => Promise.reject(new Error('ps failed')), own: async () => [] }))
      .resolves.toBe(true)
  })

  it('a record that cannot be read leaves nothing out', async () => {
    await expect(codexMayRun({ processes: async () => [OWN_ADD[0]!], own: () => Promise.reject(new Error('unreadable')) }))
      .resolves.toBe(true)
  })

  it("no Codex but Harness's own command is none running", async () => {
    await expect(codexMayRun({ processes: async () => [...OWN_ADD, row(30, 'node', 'node server.js')], own: async () => [20] }))
      .resolves.toBe(false)
  })
})
