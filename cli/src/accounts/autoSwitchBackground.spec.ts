/**
 * The automatic switch never sees the count that a Codex's screen alone gives (`background`, #6127): it goes without asking,
 * and its restart is asked for what it was before there was one. By the whole service and its own door to the core.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentLife, AgentView } from '../core/api.js'
import { LINKED_FILE } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { startAccounts } from '../services/accounts.js'
import { fakeCore } from '../testing/fakeCore.js'
import { answers } from '../testing/silentDisk.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import { createCoreDoor, type Look } from './coreDoor.js'

// The computer's own processes say nothing of a made-up agent.
vi.mock('./holders.js', () => ({ isHeldElsewhere: async () => false }))

const SESSION = '01a20001-1111-7222-8333-444455556666', HOUR = 3_600_000
const ROLLOUT = `sessions/2026/12/24/rollout-2026-12-24T10-00-00-${SESSION}.jsonl`
let root = '', home = '', logged: string[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'auto-switch-background-')))
  home = join(root, 'home')
  mkdirSync(home); mkdirSync(join(root, 'data'), { mode: 0o700 })
  logged = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(async () => {
  await answers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  rmSync(LINKED_FILE, { force: true })
})

it('an idle Codex at its limit, with two background commands, is switched without asking', async () => {
  const spare = join(harnessPath('codex-profiles', home), 'spare')
  mkdirSync(spare, { recursive: true })
  for (const part of CODEX_HISTORY_FOLDERS) {
    mkdirSync(join(home, '.codex', part), { recursive: true })
    symlinkSync(join(home, '.codex', part), join(spare, part), 'junction')
  }
  await linkCodexProfile(spare)
  const transcriptPath = join(home, '.codex', ROLLOUT)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  const spent = { primary: { used_percent: 100, window_minutes: 300, resets_at: Math.round((Date.now() + 3 * HOUR) / 1000) } }
  writeFileSync(transcriptPath, [
    { type: 'session_meta', payload: { id: SESSION, cwd: '/work/app' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'go on' } },
    { type: 'event_msg', payload: { type: 'token_count', rate_limits: spent } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_exceeded' } } },
  ].map((line) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...line })}\n`).join(''))

  let agent = { agentId: 'one', engine: 'codex', sessionId: SESSION, codexHome: null, claudeHome: null, model: null, transcriptPath,
    registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
  let tell: (event: AgentLife) => void = () => {}
  const restarts: Record<string, unknown>[] = [], shown: unknown[] = [], looks: Look[] = []
  const door = createCoreDoor(async () => ({
    machineId: 'here', features: ['restart-home'], close: () => {}, watch: async () => true,
    request: async (type, payload = {}) => {
      switch (type) {
        case 'agent_close': return { activity: 'idle', backgroundCommands: null, background: { count: 2 } }
        case 'agent_restart':
          restarts.push(payload)
          tell({ kind: 'ended', agentId: 'one' })
          agent = { ...agent, codexHome: payload.home as string, transcriptPath: join(payload.home as string, ROLLOUT) }
          tell({ kind: 'running', session: agent })
          return { state: 'created', agent: { sessionId: SESSION } }
        case 'input_ack': return { state: 'taken' }
        case 'usage_read': return { providers: [] }
        default: throw new Error(`not asked here: ${type}`)
      }
    },
  }))
  startAccounts(fakeCore({ dataDir: join(root, 'data'), agents: {
    follow: (listener) => { tell = listener; return () => {} },
    publishFrame: (_session, fields) => { shown.push((fields.accountState as { show?: string } | undefined)?.show) },
  } }), {
    home, env: async () => ({ PATH: '' }), shellAnswers: async () => true, rows: async () => [agent],
    identities: { read: async (account) => account.engine === 'codex'
      ? { state: 'in', key: (account.home === null ? 'a' : 'b').repeat(16), email: null, organization: null, plan: null } : { state: 'out' } },
    // Whom the switch asks what the agent does before it moves it.
    door: { ...door, settled: async (...asked) => { const look = await door.settled(...asked); looks.push(look); return look } },
    local: async () => ({ machineId: 'here', request: async () => ({}), watch: async () => true, close: () => {} }),
    machines: async () => [], linked: () => true, tellDials: async () => {},
    switchAccounts: async () => true, writeSwitchAccounts: async () => null,
  })
  tell({ kind: 'running', session: agent })

  await vi.waitFor(() => { expect(logged).toContain('[accounts] codex switch · auto · done') }, { timeout: 10_000 })
  expect(shown).not.toContain('refused')
  expect(looks.map(({ state, commands }) => [state, commands])).toEqual([['idle', 0]])
  // `commandsMayEnd` 0 goes to the core as no `endBackground`.
  expect(restarts).toEqual([expect.objectContaining({ agentId: 'one', home: spare })])
  expect(restarts[0]).not.toHaveProperty('endBackground')
})
