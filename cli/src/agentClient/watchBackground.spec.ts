import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { EXIT, watchCommand } from './commands.js'
import type { Daemon } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'

/**
 * `harness watch` says `background` by `backgroundCommands` alone (#6127). `inspect`'s other field, `background`, is for
 * the windows' word: a watch that read it would never say `done` for a Codex that left a dev server running.
 */
let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'watch-background-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** What the person's 5 s watch says of one idle [engine] whose last turn is answered and whose screen reads as [inspected]. */
async function watched(engine: string, inspected: Record<string, unknown>) {
  const answers: Record<string, Record<string, unknown>> = {
    agents_list: { agents: [{ id: 'kid', sessionId: 's-kid', name: 'kid', status: 'active', tmuxPane: '%1', engine, activity: { state: 'idle' } }] },
    agent_close: inspected,
    session_get: { events: [{ type: 'user_message', payload: { content: 'fix it' } }, { type: 'text_delta', payload: { content: 'Fixed.' } }, { type: 'done', payload: {} }], hasMore: false },
  }
  const daemon: Daemon = { machineId: 'm', request: async (type) => answers[type] ?? { error: 'UNKNOWN' }, close: () => {} }
  const out: string[] = []
  let clock = Date.parse('2026-12-24T12:00:00Z')
  const code = await watchCommand(['kid', '--json', '--timeout', '5s'], {
    pane: undefined, env: {}, where: () => ({ port: 1, dataDir: dir, machineId: 'm' }), open: async () => daemon,
    ledger: (at) => new Ledger(ledgerPath(at)), out: (line) => out.push(line), err: (line) => out.push(line),
    now: () => clock, sleep: async (ms) => { clock += ms }, intervalMs: 1_000,
  })
  expect(code).toBe(EXIT.timeout)
  return out.map((line) => JSON.parse(line) as Record<string, unknown>).map((line) => [line.event, line.state, line.backgroundCommands])
}

it('says done, never background, for an idle Codex whose command still runs', async () => {
  expect(await watched('codex', { activity: 'idle', backgroundCommands: null, background: { count: 1 } })).toEqual([['done', 'idle', null]])
})

it('says background for an idle Claude Code with two commands, as before', async () => {
  expect(await watched('claude', { activity: 'idle', backgroundCommands: 2, background: { count: 2 } })).toEqual([['background', 'idle', 2]])
})
