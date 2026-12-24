/**
 * An answer goes in whatever message was typed before it (#6176), on the real daemon with the stand-in engines: a message
 * sent while the agent works, then a permission the agent asks before that message's turn. The answer from the app goes in,
 * the command runs only on a Yes, and the message is sent by one Enter, its own turn after, its outcome told once.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

type Engine = 'claude' | 'codex'
const of = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
const outcomeOf = (messageId: string) => (frame: Frame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId
const MESSAGE = 'look at the logs'

describe('an answer goes in whatever message was typed before it', () => {
  let daemon: IsolatedDaemon | undefined, client: LocalClient | undefined
  afterEach(async () => {
    client?.close()
    await daemon?.close()
    daemon = undefined; client = undefined
  })

  it.each<[Engine, string, number, string]>([
    ['claude', 'Yes', 0, 'ran printf hi'],
    ['claude', 'No', 2, 'did not run printf hi'],
    ['codex', 'Yes', 0, 'ran printf hi'],
  ])('%s, %s: the answer goes in, and the message typed before it is sent once', async (engine, _choice, row, outcome) => {
    const d = daemon = await IsolatedDaemon.create({ submissionGate: true })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
    await d.start()
    const c = client = await LocalClient.connect(d)
    const root = d.engineConfig.root
    const log = join(root, 'submitted-prompts')
    const submitted = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []

    const cwd = join(d.projectsDir, `behind-${engine}-${row}`)
    mkdirSync(cwd, { recursive: true })
    const created = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent = await until('the agent to bind its conversation', async () =>
      (await c.request('agents_list', {})).agents.find((one: any) => one.id === created.agent.id && one.sessionId), 60_000, 500)

    // The agent works, held until the test says.
    const working = c.next(of('turn_started', agent.id), 45_000, 'turn_started')
    c.send('message', { agentId: agent.id, content: '!until go' })
    await working
    const messageId = randomUUID()
    c.send('message', { agentId: agent.id, content: MESSAGE, messageId })
    await c.waitFor((frame) => outcomeOf(messageId)(frame) && frame.payload?.state === 'sent', 30_000, 'the message sent into the turn')
    await until('its Enter', async () => submitted().includes(MESSAGE) || null, 15_000, 100)

    // Then the agent asks, before that message's turn.
    const asked = c.next(of('commander_question', agent.id), 30_000, 'commander_question')
    writeFileSync(join(root, 'go.permit'), 'printf hi')
    const question = payloadOf(await asked)
    const reply = c.next((frame) => frame.type === 'question_response_result' && frame.payload?.requestId === question.requestId, 45_000, 'question_response_result')
    c.send('question_response', { requestId: question.requestId, agentId: agent.id, answers: { [question.questions[0].q]: question.questions[0].options[row] } })
    expect(payloadOf(await reply).error, JSON.stringify(payloadOf(await reply))).toBeUndefined()

    // The turn that asked ends, saying what the answer did, and the message's own follows.
    const since = c.frames.length
    writeFileSync(join(root, 'go.release'), '')
    await c.waitFor(of('turn_ended', agent.id), 45_000, 'the turn that asked to end', since)
    await until('the answer to show', async () => (await d.capture(agent.tmuxPane)).includes(outcome) || null, 15_000, 100)
    await until('the message\'s own turn', async () => (await d.capture(agent.tmuxPane)).includes(`: ${MESSAGE}`) || null, 45_000, 200)
    await until('its turn to end', async () => c.frames.slice(since).filter(of('turn_ended', agent.id)).length >= 2 || null, 45_000, 200)

    const pane = await d.capture(agent.tmuxPane)
    expect(pane.split('ran printf hi').length - 1).toBe(row === 0 ? 1 : 0)
    expect(submitted().filter((line) => line === MESSAGE)).toEqual([MESSAGE])
    const told = c.frames.filter(outcomeOf(messageId)).map((frame) => frame.payload?.state)
    expect(told.filter((state) => state !== 'waiting' && state !== 'sent')).toEqual([])
    expect(told.filter((state) => state === 'sent')).toEqual(['sent'])
  }, 180_000)
})
