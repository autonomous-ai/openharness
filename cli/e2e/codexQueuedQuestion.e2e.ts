/**
 * A question Codex queues under its working line while its turn goes on (`request_user_input_async`, #5520), end to end
 * on the real daemon: the fake Codex's `!queued` (harness/fakeEngine.mjs) runs the PostToolUse hooks the daemon installed
 * and draws the block in the 0.175.0 captures' words, and a fake round dial that says `needs` sits on the desk
 * (harness/desk.ts):
 * - one ring for the agent's row, the oldest question first, counted once as `dial_needs_question_queued`;
 * - an answer from the window types only behind the queued line: the hint's key, the option's digit, and the main-prompt
 *   key when Codex leaves its view open on the next; the next comes in place, quiet on the dial;
 * - a view the person opened is not the drive's: nothing is typed, the answer says to answer on the computer, and the
 *   row stays;
 * - the row closes when the block leaves.
 * No line of the daemon's log, and no frame but the questions' own, holds a question's words.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { DIAL_USAGE_FILE } from '../src/lib/dialUsageContract.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { acrossDays } from './harness/dialUsageDays.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'

/** The questions and options of the stub the 0.175.0 captures were taken on, as `!queued` asks them. */
const Q1 = 'Which database should I use?'
const Q1_OPTIONS = ['Postgres', 'SQLite', 'MySQL']
const Q2 = 'Ship it today?'
const Q2_OPTIONS = ['Yes', 'No']
const WORDS = [Q1, Q2]
/** What a round dial says in its greeting (dialNeeds.e2e.ts). */
const ROUND = { needs: 'v1', appFilter: 'v1', questionTier: 'v1' }
/** The machine a daemon signs in as: the devices count a dial's rings only on a signed-in computer (dialUsageFile.ts). */
const ME: FakeMachine = { machineId: 'c5'.repeat(16), computerId: 'e2e-queued-question-computer', name: 'Fixture', token: 'e2e-queued-question-token' }
/** For a frame or a row: the devices' start and a process scan are in it. */
const SEEN_MS = 60_000

type Row = Record<string, unknown>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
/** The first row of a needs frame since [since] that passes [test]. */
const row = async (dial: FakeDial, test: (row: Row) => boolean, what: string, since = 0): Promise<Row> => {
  const frame = await dial.next((m) => m.t === 'needs' && rowsOf(m).some(test), SEEN_MS, what, since)
  return rowsOf(frame).find(test)!
}
/** The frames since [since] in which that row rang. */
const rang = (dial: FakeDial, id: unknown, since = 0): DialMessage[] =>
  dial.messages.slice(since).filter((m) => m.t === 'needs' && rowsOf(m).some((each) => each.id === id && each.ring !== undefined))

/** `harness <args>` as a person's shell runs it: not a terminal, so plain text. */
function harness(d: IsolatedDaemon, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => done({ code: code ?? -1, out, err }))
  })
}

describe('a question Codex queued while it works (#5520)', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let window: LocalClient | undefined
  let backend: FakeBackend | undefined
  afterEach(async () => {
    window?.close()
    await desk?.close()
    await daemon?.close()
    await backend?.close()
    window = undefined
    desk = undefined
    daemon = undefined
    backend = undefined
  })

  /** A daemon signed in as ME to a fake backend, with a round dial that says `needs`, shown its first list, and a Codex
   *  agent in a pane, listed on it. */
  const fresh = async () => {
    const relay = await FakeBackend.start()
    backend = relay
    relay.addMachine(ME)
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId } })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    // The session `harness login` leaves, which the core reads at start (dialNeeds.e2e.ts freshHearing).
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token,
      autonomousEnv: 'prod', computerId: ME.computerId, machineId: ME.machineId,
      expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
    }), { mode: 0o600 })
    const theDesk = new Desk(file)
    desk = theDesk
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    await d.start()
    const client = await LocalClient.connect(d, { machineId: ME.machineId })
    window = client
    const dial = await theDesk.plug('E2E-A', 'e2:e0:00:00:00:0a', ROUND)
    const welcome = await dial.next((m) => m.t === 'welcome', SEEN_MS, 'a welcome')
    expect(welcome.features as string[]).toContain('needs')
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list')

    const cwd = join(d.projectsDir, 'queued')
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const agent = await until('the agent to bind its conversation', async () => {
      const { agents } = await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((each) => each.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    await dial.next((m) => m.t === 'agent' && m.id === agentId, SEEN_MS, 'the agent listed')
    return { d, client, dial, agentId, name: String(agent.name), pane: String(agent.tmuxPane) }
  }
  type Setup = Awaited<ReturnType<typeof fresh>>

  /** Every key the fake Codex took in its `!queued` turn, whoever typed it and whatever it reached. */
  const keys = (d: IsolatedDaemon): string[] => {
    const file = join(d.engineConfig.root, 'question-keys-codex')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
  }
  const isQuestion = (agentId: string, q: string) => (frame: Frame) =>
    frame.type === 'commander_question' && frame.agentId === agentId && frame.payload?.questions?.[0]?.q === q
  const isClose = (requestId: string) => (frame: Frame) => frame.type === 'commander_question_close' && frame.payload?.requestId === requestId

  /** Asks Q1, or Q1 and Q2 in one call: the window's question and the dial's row for it. */
  const ask = async ({ client, dial, agentId }: Setup, directive: string) => {
    const since = dial.messages.length
    const asked = client.next(isQuestion(agentId, Q1), SEEN_MS, 'the queued question')
    client.send('message', { agentId, content: directive })
    const question = await asked
    return { since, question, requestId: String(payloadOf(question).requestId), pane: await row(dial, (each) => each.agentId === agentId, 'the row', since) }
  }
  /** Ends the turn, as the agent's own work ends, and makes the release file ready for the next. */
  const release = async ({ d, client, agentId }: Setup) => {
    const file = join(d.engineConfig.root, 'queued.release')
    const ended = client.next((frame) => frame.type === 'turn_ended' && frame.agentId === agentId, SEEN_MS, 'turn_ended')
    writeFileSync(file, '')
    await ended
    rmSync(file, { force: true })
  }
  /** An answer from the window, under the question's own request id. */
  const answer = async ({ client, agentId }: Setup, requestId: string, answers: Record<string, string>) => {
    const reply = client.next((frame) => frame.type === 'question_response_result' && frame.payload?.requestId === requestId, SEEN_MS, 'question_response_result')
    client.send('question_response', { requestId, agentId, answers })
    return (await reply).payload as Record<string, unknown>
  }

  it('rings a needs dial once for the agent, oldest first; the answer opens it with the hint\'s key and its digit; the next comes in place with no ring (#5520)', async () => {
    const setup = await fresh()
    const { d, client, dial, agentId, name } = setup
    // A row first heard within 5 s of the first dial's plug is one that may have stood before it: it rings no dial
    // (needs.ts PANE_SETTLE_MS), and nothing else says when that is over. Asked again, in a turn of its own, until it is:
    // the plug came before the agent was made, so a second turn is always past it.
    let first: Awaited<ReturnType<typeof ask>> | undefined
    for (let attempt = 1; !first; attempt++) {
      const each = await ask(setup, '!queued two')
      if (each.pane.ring) { first = each; break }
      expect(attempt, 'a queued question past the plug\'s settle').toBeLessThan(2)
      const closed = client.next(isClose(each.requestId), SEEN_MS, 'the quiet row closed with its turn')
      await release(setup)
      await closed
    }
    const { since, question, requestId, pane } = first!

    // 1. The oldest, flagged queued, with its own options and not the `Other` Codex adds.
    expect(payloadOf(question)).toMatchObject({ requestId, queued: true })
    expect(payloadOf(question).questions).toEqual([expect.objectContaining({ q: Q1, options: Q1_OPTIONS })])
    // 2. One row for the agent, with the question's line, ringing.
    expect(pane).toEqual({
      id: `q${createHash('sha256').update(requestId).digest('hex').slice(0, 8)}`, agentId, name: expect.any(String),
      machine: expect.any(String), engine: 'codex', text: Q1, ageS: expect.any(Number), kind: 'pane', act: '', where: 'Tim',
      ring: true, take: true,
    })
    // 3. ps and show say the agent waits on the person.
    const listed = await harness(d, ['ps'])
    expect(listed.code, listed.err).toBe(0)
    const line = listed.out.split('\n').find((each) => each.startsWith(`${name} `))
    expect(line, listed.out).toMatch(/ needs-input /)
    const shown = await harness(d, ['show', name])
    expect(shown.code, shown.err).toBe(0)
    expect(shown.out.split('\n')[0], shown.out).toContain(': needs the person · ')

    // 4. Answered from the window: opened by the hint's key, its digit, and the main-prompt key, as Codex leaves its view
    // open on the other question.
    const afterFirst = client.frames.length
    const answeredAt = dial.messages.length
    const next = client.waitFor(isQuestion(agentId, Q2), SEEN_MS, 'the next queued question', afterFirst)
    expect((await answer(setup, requestId, { [Q1]: 'SQLite' })).error).toBeUndefined()
    expect(keys(d)).toEqual(['S-Left', '2', 'S-Right'])

    // 5. The next in place: no close between, and the dial's row keeps its id and takes the line with no ring.
    const second = await next
    const secondId = String(payloadOf(second).requestId)
    expect(secondId).not.toBe(requestId)
    expect(payloadOf(second)).toMatchObject({ queued: true, questions: [expect.objectContaining({ q: Q2, options: Q2_OPTIONS })] })
    expect(client.frames.slice(afterFirst, client.frames.indexOf(second)).filter((frame) => frame.type === 'commander_question_close')).toEqual([])
    const kept = await row(dial, (each) => each.id === pane.id && each.text === Q2, 'the row in place', answeredAt)
    expect(kept.ring).toBeUndefined()

    // 6. The last answered: its key and its digit, and the row closes, on the window and the dial.
    const closed = client.waitFor(isClose(secondId), SEEN_MS, 'the last question closed', client.frames.length)
    const lastAt = dial.messages.length
    expect((await answer(setup, secondId, { [Q2]: 'Yes' })).error).toBeUndefined()
    expect(keys(d)).toEqual(['S-Left', '2', 'S-Right', 'S-Left', '1'])
    await closed
    await dial.next((m) => m.t === 'needs' && !rowsOf(m).some((each) => each.agentId === agentId), SEEN_MS, 'the row gone', lastAt)

    // 7. The turn ends; the dial rang once for the agent, and that ring alone is counted.
    await release(setup)
    expect(rang(dial, pane.id, since)).toHaveLength(1)
    const usage = join(d.dataDir, DIAL_USAGE_FILE)
    await until('the devices to count the ring', () => {
      if (!existsSync(usage)) return null
      const counts = acrossDays((JSON.parse(readFileSync(usage, 'utf8')) as { days: Record<string, Record<string, number>> }).days)
      return counts.dial_needs_question_queued === 1 || null
    }, 30_000, 500)

    // 8. The words are in the questions' own frames and rows, and nowhere else: the window's question frames, and the
    // conversation's own call that asked them, as Codex's rollout records it.
    expect(d.log().split('\n').filter((each) => WORDS.some((words) => each.includes(words)))).toEqual([])
    const theCall = (frame: Frame) => frame.type === 'tool_start' && frame.payload?.tool === 'request_user_input_async'
    const others = client.frames.filter((frame) => frame.type !== 'commander_question' && !theCall(frame))
    expect(others.filter((frame) => WORDS.some((words) => JSON.stringify(frame).includes(words))).map((frame) => frame.type)).toEqual([])
    const dialOthers = dial.messages.filter((m) => m.t !== 'needs' && m.t !== 'question')
    expect(dialOthers.filter((m) => WORDS.some((words) => JSON.stringify(m).includes(words))).map((m) => m.t)).toEqual([])
  })

  it('a view the person opened is not the drive\'s: the answer types nothing and says to answer on the computer (#5520)', async () => {
    const setup = await fresh()
    const { d, client, dial, agentId, pane } = setup
    const { requestId, pane: shown } = await ask(setup, '!queued')

    // The person opens it in the pane with its hint's key.
    await d.tmux.run('send-keys', '-t', pane, 'S-Left')
    await until('the view open in the pane', async () => (await d.capture(pane)).includes('enter submit') || null, 15_000, 100)
    const before = client.frames.length
    const result = await answer(setup, requestId, { [Q1]: 'SQLite' })
    expect(result).toMatchObject({ error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })
    expect(keys(d)).toEqual(['S-Left'])

    // The row stays, on the window and on the dial, until the block leaves the pane with the turn.
    const held = (m: DialMessage) => m.t === 'needs' && rowsOf(m).some((each) => each.id === shown.id)
    const closed = client.waitFor(isClose(requestId), SEEN_MS, 'the question closed', before)
    const releasedAt = dial.messages.length
    await release(setup)
    const close = await closed
    const ended = client.frames.findIndex((frame, i) => i >= before && frame.type === 'turn_ended' && frame.agentId === agentId)
    expect(ended).toBeGreaterThan(-1)
    expect(client.frames.indexOf(close)).toBeGreaterThan(ended)
    expect(dial.messages.slice(dial.messages.findIndex(held), releasedAt).filter((m) => m.t === 'needs' && !held(m))).toEqual([])
    await dial.next((m) => m.t === 'needs' && !held(m), SEEN_MS, 'the row gone', releasedAt)
  })
})
