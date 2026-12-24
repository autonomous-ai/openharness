/**
 * A Codex Harness launched that stops on "Update available" goes on by Skip (#6109), on the real daemon with the fake
 * Codex (harness/fakeEngine.mjs `updateAvailable`, whose Esc is Skip): nobody presses a key.
 * - Several launched at once, each with its task: each skipped once, its conversation binds, its task runs once, and
 *   Codex is never updated. A Codex the person started in a tmux of their own, at the same screen, gets no key.
 * - One already at the screen before the accounts service could hear of it (a version without Skip, or a service that
 *   was down): read as the service comes back, and skipped.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { InOwnTmux } from './harness/ownTmux.js'
import { updateWaiting } from './harness/updateWaiting.js'

const AGENTS = 6
/** The launch read rings the screen within its first window, 10.5 s from the create; a loaded runner, a minute more. */
const SKIPPED_MS = 90_000
const SKIPS = /\[codex-update\] skip · taken · /g

const rows = async (client: LocalClient): Promise<Array<Record<string, any>>> =>
  (await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId

describe('a Codex Harness launched at its update screen goes on by Skip (#6109)', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it(`${AGENTS} launched at once are each skipped once and run their task once; a Codex in a person's own tmux gets no key`, async () => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    updateWaiting(d)
    await d.start()
    const client = await LocalClient.connect(d)
    const own = await InOwnTmux.atDialog(d, 'person', 'in-own-tmux', 'codex')
    await until('the person\'s Codex at its update screen', async () => (await d.capture(own)).includes('Update available') || null, 30_000, 250)

    const tasks = Array.from({ length: AGENTS }, (_, i) => `task number ${i}`)
    const ids = await Promise.all(tasks.map(async (prompt, i) => {
      const cwd = join(d.projectsDir, `skip-${i}`)
      mkdirSync(cwd, { recursive: true })
      const created = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true, prompt }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()
      return String(created.agent.id)
    }))
    for (const [i, agentId] of ids.entries()) {
      const ended = await client.waitFor(isTurn('turn_ended', agentId), SKIPPED_MS, `the task of agent ${i} to end`)
      expect(ended).toBeTruthy()
    }
    const listed = await rows(client)
    for (const [i, agentId] of ids.entries()) {
      const started = client.frames.filter(isTurn('turn_started', agentId))
      expect(started.map((frame) => frame.payload?.userMessage)).toEqual([tasks[i]])
      const row = listed.find((agent) => agent.id === agentId)
      expect(row?.sessionId).toBeTruthy()
      const shown = await d.capture(String(row?.tmuxPane))
      expect(shown).not.toContain('Update available')
      expect(shown).not.toContain('Update ran successfully')
    }
    expect(d.log().match(SKIPS)).toHaveLength(AGENTS)
    // The person's own Codex still asks: no key reached it.
    expect(await d.capture(own)).toContain('Update available')
    client.close()
  }, 300_000)

  it('one at the screen before the accounts service heard of it is read as the service comes back, and skipped', async () => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    // Drawn 5 s after it starts: the service is held before that, so its look as the launch starts finds nothing.
    updateWaiting(d, { startDelayMs: 5_000 })
    await d.start()
    const client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'waited')
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true, prompt: 'the task' }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const [edge] = d.servicePids('edge')
    process.kill(edge, 'SIGSTOP')
    try {
      // The core's launch read rings it to the window: it waits at the screen, and nobody has pressed a key.
      await client.waitFor((frame) => frame.type === 'commander_question' && frame.agentId === agentId && frame.payload?.dialog === 'update',
        SKIPPED_MS, 'the update screen told')
      const pane = String((await rows(client)).find((agent) => agent.id === agentId)?.tmuxPane)
      expect(await d.capture(pane)).toContain('Update available')
      expect(d.log().match(SKIPS)).toBeNull()
    } finally {
      // Ended while held, as a version without Skip ends at an update: its master starts it again.
      process.kill(edge, 'SIGKILL')
    }
    await client.waitFor(isTurn('turn_ended', agentId), SKIPPED_MS, 'the task to end')
    expect(client.frames.filter(isTurn('turn_started', agentId)).map((frame) => frame.payload?.userMessage)).toEqual(['the task'])
    expect(d.log().match(SKIPS)).toHaveLength(1)
    client.close()
  }, 300_000)
})
