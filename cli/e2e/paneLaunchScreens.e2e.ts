/**
 * A Claude Code or Codex that Harness opens in a pane and that stops at a screen before its conversation binds rings
 * Needs you (#5650, docs/plans/2026-12-18-pane-launch-screens-design.md), on the real daemon with fake engines: the pane
 * is read from its launch, the window is told the screen by its kind with none of its words, and the bind hands the
 * wait over, so it stays one request, rung once and closed once.
 * - Claude Code at its trust screen (`trustPrompt`): trusted in the pane, its SessionStart binds it.
 * - Codex at its update screen (`updateAvailable`): Harness skips it (#6109), its session starts and binds.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { updateWaiting } from './harness/updateWaiting.js'

type Engine = 'claude' | 'codex'

/** Words of each fake engine's launch screen (harness/fakeEngine.mjs) that no frame or log line may hold. */
const WORDS: Record<Engine, string> = { claude: 'Files here can run code', codex: 'Update available' }
const KIND: Record<Engine, string> = { claude: 'trust', codex: 'update' }
/** The launch read's first window is 10.5 s from the create, and a screen drawn after it is read at the back-off's first
 *  step, 1 min on: a loaded runner can start the fake engine past the window, so the ring is waited for up to that read
 *  and 20 s more. */
const ASKED_MS = 90_000
/** A close, the bind and the log line each follow a read of the window's 1.5 s polls. */
const RUNG_MS = 30_000

const rows = async (client: LocalClient): Promise<Array<Record<string, any>>> =>
  (await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
const row = async (client: LocalClient, agentId: string) => (await rows(client)).find((agent) => agent.id === agentId)

describe('a launch screen in a Harness pane', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it.each<Engine>(['claude', 'codex'])('%s: its launch screen rings Needs you before the bind, by its kind alone, and the bind keeps it one request, closed once', async (engine) => {
    const d = daemon = await IsolatedDaemon.create(engine === 'claude' ? { trustPrompt: true } : {})
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    // Drawn once the accounts service's looks as the launch starts are done: the launch read rings it first.
    if (engine === 'codex') updateWaiting(d, { startDelayMs: 3_000 })
    await d.start()
    const client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, `launch-${engine}`)
    mkdirSync(cwd, { recursive: true })

    const isAsked = (agentId: string) => (frame: Frame) => frame.type === 'commander_question' && frame.agentId === agentId
    const created = await client.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)

    // Before any hook: the window is told the screen as a dialog, by its kind, while the row has no conversation.
    const asked = await client.waitFor(isAsked(agentId), ASKED_MS, `commander_question with the ${KIND[engine]} screen`)
    const { requestId } = payloadOf(asked)
    expect(payloadOf(asked)).toMatchObject({ questions: [], dialog: KIND[engine], notification: { id: requestId, kind: 'needsYou' } })
    expect(asked.dbSessionId).toBe(agentId)
    const before = await row(client, agentId)
    expect(before?.sessionId || '').toBe('')
    const pane = String(before?.tmuxPane)

    // Answered in the pane (Claude Code highlights `No, exit` first; Harness skips Codex's update itself, #6109): the
    // conversation binds, and the dialog closes under the id it rang with.
    const closed = client.waitFor((frame) => frame.type === 'commander_question_close' && frame.payload?.requestId === requestId, RUNG_MS,
      'commander_question_close', client.frames.indexOf(asked))
    if (engine === 'claude') {
      expect(await d.capture(pane)).toContain(WORDS[engine])
      await d.tmux.run('send-keys', '-t', pane, 'Down')
      await d.tmux.run('send-keys', '-t', pane, 'Enter')
    }
    await closed
    const bound = await until('the conversation to bind', async () => {
      const now = await row(client, agentId)
      return now?.sessionId && now.status === 'active' ? now : null
    }, 60_000, 500)
    await until('the launch read to end at the bind', () => /\[question\] \S+ launch read ended · bound · reads=\d+/.test(d.log()) || null, RUNG_MS, 200)

    // The bound agent's attach window reads its pane too, and a turn runs: neither rings it again.
    await client.turn(agentId, 'after the launch screen')
    expect(client.frames.filter(isAsked(agentId))).toHaveLength(1)
    expect(client.frames.filter((frame) => frame.type === 'commander_question_close' && frame.payload?.requestId === requestId)).toHaveLength(1)
    expect(bound.sessionId).toBeTruthy()
    // None of the screen's words left the pane: no frame the window was sent, no line the daemon logged.
    expect(JSON.stringify(client.frames)).not.toContain(WORDS[engine])
    expect(d.log()).not.toContain(WORDS[engine])
    client.close()
  }, 240_000)
})
