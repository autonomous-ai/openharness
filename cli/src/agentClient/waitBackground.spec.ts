import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { EXIT, waitCommand } from './commands.js'
import type { Daemon } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import type { Frame } from './model.js'

/**
 * `harness wait` ends by `backgroundCommands` alone (#6127). `inspect`'s other field, `background`, is for the windows'
 * word: a wait that read it would never return on a Codex that left a dev server running.
 */
let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'wait-background-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** The person waits up to 5 s on one harness whose last turn is answered and whose screen reads as [inspected]. */
async function waited(frame: Partial<Frame>, inspected: Record<string, unknown>) {
  const answers: Record<string, Record<string, unknown>> = {
    agents_list: { agents: [{ id: 'kid', sessionId: 's-kid', name: 'kid', status: 'active', tmuxPane: '%1', ...frame }] },
    agent_close: inspected,
    session_get: { events: [{ type: 'user_message', payload: { content: 'fix it' } }, { type: 'text_delta', payload: { content: 'Fixed.' } }, { type: 'done', payload: {} }], hasMore: false },
  }
  const daemon: Daemon = { machineId: 'm', request: async (type) => answers[type] ?? { error: 'UNKNOWN' }, close: () => {} }
  const out: string[] = [], slept: number[] = []
  let clock = Date.parse('2026-12-24T12:00:00Z')
  const code = await waitCommand(['kid', '--timeout', '5s'], {
    pane: undefined, env: {}, where: () => ({ port: 1, dataDir: dir, machineId: 'm' }), open: async () => daemon,
    ledger: (at) => new Ledger(ledgerPath(at)), out: (line) => out.push(line), err: (line) => out.push(line),
    now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms }, intervalMs: 1_000,
  })
  return { code, out, slept }
}

it('returns at once for an idle Codex whose command still runs', async () => {
  const { code, out, slept } = await waited({ engine: 'codex', activity: { state: 'idle' } },
    { activity: 'idle', backgroundCommands: null, background: { count: 1 } })
  expect(out).toEqual(['kid: idle · read it: harness show kid'])
  expect(code).toBe(EXIT.ok)
  // The one look every wait takes to confirm an idle one.
  expect(slept).toEqual([1_000])
})

it('still waits for an Antigravity whose turn only waits for its command', async () => {
  // Its activity unknown, so the wait goes by its screen: by the daemon's `working` it reads none.
  const { code, out } = await waited({ engine: 'agy', activity: { state: 'unknown' } },
    { activity: 'working', background: { count: 1, waits: true } })
  expect(out).toEqual(['kid: timeout · still working; wait again or read it: harness show kid'])
  expect(code).toBe(EXIT.timeout)
})
