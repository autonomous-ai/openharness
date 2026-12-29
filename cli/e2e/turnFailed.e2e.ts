/**
 * #6170: a turn the engine failed says so on its end and on the agent's row, so every app reads Failed alike, one that
 * was away too; a turn the person's limit refused and a turn the person stopped say neither. The engines are the fake
 * CLIs (harness/fakeEngine.mjs): Claude Code's `!fail` ends on an overloaded API with a StopFailure, Codex's `!fail` on
 * a `task_complete` with an error, and `!fail usage` on Codex's usage limit.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

type Engine = 'claude' | 'codex'
type Row = { id: string; sessionId?: string; status: string; lastTurn?: string }
const TURN_MS = 45_000

describe('a failed turn, told alike everywhere', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  /** A daemon and an agent of [engine] bound to its conversation, its first plain turn over. */
  async function setUp(engine: Engine) {
    const d = await IsolatedDaemon.create()
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    await d.start()
    const client = await LocalClient.connect(d)
    const rows = async (): Promise<Row[]> => (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents
    const cwd = join(d.projectsDir, `failed-${engine}`)
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent = await until(`${engine} to bind its conversation`, async () => {
      const now = (await rows()).find((row) => row.id === created.agent.id)
      return now?.sessionId && now.status === 'active' ? now : null
    }, 60_000, 500)
    await client.turn(agent.id, 'a first plain turn', TURN_MS)
    const row = async (): Promise<Row> => (await rows()).find((each) => each.id === agent.id)!
    return { client, agent, row }
  }

  for (const engine of ['claude', 'codex'] as const) {
    it(`${engine}: a failed turn's end and the agent's row say it failed, until the next turn; a finished one neither`, async () => {
      const { client, agent, row } = await setUp(engine)
      expect(await row()).not.toHaveProperty('lastTurn')
      const failed: Frame = await client.turn(agent.id, '!fail', TURN_MS)
      // A flag, never the error's words; Claude Code's end is aborted too, so no recap follows.
      expect(failed.payload?.error).toBe(true)
      expect(failed.payload?.aborted).toBe(engine === 'claude' ? true : undefined)
      expect((await row()).lastTurn).toBe('failed')
      // Opening the agent does not take it away, as it does not in the apps.
      expect((await client.request('agent_update', { agentId: agent.id, opened: true })).error).toBeUndefined()
      expect((await row()).lastTurn).toBe('failed')
      const next = await client.turn(agent.id, 'a plain turn after it', TURN_MS)
      expect(next.payload).not.toHaveProperty('error')
      expect(await row()).not.toHaveProperty('lastTurn')
    })
  }

  it('codex: a turn its usage limit refused is no failed turn', async () => {
    const { client, agent, row } = await setUp('codex')
    const refused = await client.turn(agent.id, '!fail usage', TURN_MS)
    expect(refused.payload).not.toHaveProperty('error')
    expect(await row()).not.toHaveProperty('lastTurn')
  })
})
