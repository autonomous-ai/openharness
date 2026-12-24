/**
 * A new Codex agent's turns on Windows, each told as it runs (#6110). Codex creates its rollout, holds it open and writes
 * every turn of its process through that handle, and a watch on Windows hears no write to a file another process holds
 * open (docs/windows-rules.md): the first turn, and the next one in the same process, were told only at the 5-minute
 * reconcile. The fake Codex writes its rollout as Codex does (fakeEngine.mjs `holdRollout`), in the daemon and profile of
 * accountsWindows.e2e.ts.
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFailed } from 'vitest'
import type { Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startWindowsAccounts } from './harness/windowsAccounts.js'

type Json = Record<string, any>
/** How long after the fake wrote a turn's start or end the apps are told it: a turn told as it runs. */
const LIVE_MS = 2_500
/** How long a frame is waited for at all: a turn missed is told only at the 5-minute reconcile. */
const TOLD_MS = 30_000
/** The fake answers 1.5 s after the turn's start: an end missed and read at the 5 s heartbeat would be told 3.5 s late. */
const PROMPT = '!slow 1500'

/** Whom each engine's System default is signed in as (fakeEngineAccounts.mjs). */
const SIGNED_IN = {
  claude: { email: 'ada@example.invalid', orgId: 'org-ada', orgName: 'Organization of ada', subscriptionType: 'max' },
  codex: { accountId: 'account-ada', rateLimits: {} },
}

it.runIf(process.platform === 'win32')("a new Codex agent's turns are told as they run, its first and the next in the same process, never refused", async () => {
  const a = await startWindowsAccounts((engine) => SIGNED_IN[engine], { agents: true })
  const { d, client } = a
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
  try {
    const cwd = join(d.root, 'work', 'codex-turns')
    mkdirSync(cwd, { recursive: true })
    const made = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    const id: string = made.agent.id
    const { sessionId } = await until('the agent to be active on its conversation', async () => {
      const row = (await client.request('agents_list', {}, 30_000)).agents.find((agent: Json) => agent.id === id)
      return row?.sessionId && row.status === 'active' ? row : null
    }, 60_000, 200)
    const rollout = join(a.profile, '.codex', 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-00-${sessionId}.jsonl`)
    const ofAgent = (type: string) => (frame: Frame) => frame.type === type && frame.agentId === id
    /** The frame [test] passes next, and when it came. */
    const told = (test: (frame: Frame) => boolean, what: string) =>
      client.next(test, TOLD_MS, what).then((frame) => ({ frame, at: Date.now() }))

    // The same Codex process, with no restart between: its first turn, then the next.
    for (const turn of ['first', 'second']) {
      const messageId = randomUUID(), since = client.frames.length
      const waits = Promise.all([
        told((frame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId && frame.payload.state !== 'waiting', `the ${turn} message's outcome`),
        told((frame) => ofAgent('turn_started')(frame) && frame.payload?.userMessage === PROMPT, `the ${turn} turn_started`),
        told(ofAgent('turn_ended'), `the ${turn} turn_ended`),
      ])
      client.send('message', { agentId: id, content: PROMPT, messageId })
      const [outcome, started, ended] = await waits

      expect(outcome.frame.payload, turn).toEqual({ messageId, state: 'sent' })
      expect(client.frames.slice(since).filter(ofAgent('error')).map((frame) => frame.payload), turn).toEqual([])
      // When the fake wrote this turn's start and end, each record with the time it was written.
      const records: Json[] = readFileSync(rollout, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      const begun = records.findLast((record) => record.type === 'event_msg' && record.payload?.type === 'task_started')
      const done = records.find((record) => record.type === 'event_msg' && record.payload?.type === 'task_complete'
        && record.payload.turn_id === begun?.payload.turn_id)
      expect(done, `${turn}: its task_complete`).toBeDefined()
      const late = { started: started.at - Date.parse(begun!.timestamp), ended: ended.at - Date.parse(done!.timestamp) }
      expect({ started: late.started <= LIVE_MS, ended: late.ended <= LIVE_MS }, `${turn}: told ${JSON.stringify(late)} ms after the fake wrote it`)
        .toEqual({ started: true, ended: true })
    }
  } finally {
    await a.close()
  }
}, 180_000)
