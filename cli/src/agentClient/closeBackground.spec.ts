import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { closeCommand, EXIT } from './commands.js'
import type { Daemon } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'

/**
 * `harness close` refuses by `backgroundCommands` alone (#6127). `inspect`'s other field, `background`, is for the
 * windows' word: a close that read it would refuse a Codex it closes today.
 */
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'close-background-'))
  writeFileSync(join(dir, 'machine-name'), 'studio\n')
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

it('closes an idle Codex whose command still runs', async () => {
  const modes: unknown[] = [], out: string[] = [], err: string[] = []
  const daemon: Daemon = {
    machineId: 'm', close: () => {},
    request: async (type, payload = {}) => {
      if (type === 'agents_list') return { agents: [{ id: 'kid', sessionId: 's-kid', name: 'kid', status: 'active', tmuxPane: '%1', engine: 'codex', activity: { state: 'idle' } }] }
      if (type !== 'agent_close') return { error: 'UNKNOWN' }
      modes.push(payload.mode)
      return payload.mode === 'inspect' ? { activity: 'idle', backgroundCommands: null, background: { count: 1 } } : { closed: true }
    },
  }
  const code = await closeCommand(['kid'], {
    pane: undefined, env: {}, where: () => ({ port: 1, dataDir: dir, machineId: 'm' }), open: async () => daemon,
    ledger: (at) => new Ledger(ledgerPath(at)), out: (line) => out.push(line), err: (line) => err.push(line),
    // It started no harnesses, so the person is asked nothing.
    record: async () => ({ here: 0, away: [], notAsked: [] }),
  })
  expect(err).toEqual([])
  expect(out).toEqual(['kid on studio: closed. Its conversation is kept; the person can resume it.'])
  expect(code).toBe(EXIT.ok)
  expect(modes).toEqual(['inspect', 'idle'])
})
