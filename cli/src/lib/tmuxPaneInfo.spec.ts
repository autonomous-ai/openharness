import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tmuxPaneInfo } from './tmux.js'

// A tmux server of its own, named outright on every call (-S) — the test's and the code's under
// test. Never `tmux` bare: inside a tmux pane (every harness runs in one) a bare call reaches the
// server in $TMUX, and on 2026-09-26 a kill-server here took down every harness on the real one.
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true } catch { return false } })()

describe.skipIf(!hasTmux)('tmuxPaneInfo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hn-paneinfo-'))
  const socket = join(dir, 'test.sock')
  // Even the environment points nowhere real while this runs.
  const env: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: dir }
  delete env.TMUX
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', socket, ...args], { env }).toString().trim()
  let pane = '', server = ''

  beforeAll(async () => {
    // A command whose name is certain (on macOS `sh` is bash).
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'info', '-x', '80', '-y', '17', '-c', dir, 'sleep 600')
    pane = tmux('display-message', '-p', '-t', 'info', '#{pane_id}')
    server = tmux('display-message', '-p', '#{pid}:#{start_time}')
    // The pane's process is tmux's own fork until it execs `sleep`: on the Linux CI runner
    // (2026-10-22) the read below came first and named `tmux`. Wait for the exec, briefly.
    const deadline = Date.now() + 5_000
    while (tmux('display-message', '-p', '-t', pane, '#{pane_current_command}') !== 'sleep' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  })

  afterAll(() => {
    // This socket's server only.
    try { tmux('kill-server') } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true })
  })

  it("reads the pane's command, folder, pid and tty as tmux knows them", async () => {
    const info = await tmuxPaneInfo(pane, server, socket)
    expect(info?.command).toBe('sleep')
    expect(info?.path.endsWith(dir.split('/').pop()!)).toBe(true)
    expect(info?.pid).toBeGreaterThan(0)
    expect(info?.tty).toMatch(/^\/dev\//)
    expect(info?.rows).toBe(Number(tmux('display-message', '-p', '-t', pane, '#{pane_height}')))
    expect(info?.rows).toBeGreaterThan(10)
  })

  it('is null for a pane tmux does not know, and from another server', async () => {
    expect(await tmuxPaneInfo('%99999', server, socket)).toBeNull()
    expect(await tmuxPaneInfo(pane, '41:9', socket)).toBeNull()
  })
})
