/**
 * What became of a message, told to the app that sent it (#6057), on the real daemon with the stand-in Claude Code: a
 * `message` with a `messageId` is answered by one `message_outcome`, refused with the reason while a permission is open,
 * waiting and then sent when the request opens as it is typed, and sealed on its way to a phone. One Claude Code takes in
 * mid-turn is told live by its own line (#6149).
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { startPhoneMachine, type PhoneMachine } from './harness/fleet.js'
import { RelayPhone, type PhoneFrame } from './harness/relayPhone.js'

const ASKING = 'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.'
const ASKED_AS_TYPED = 'Claude Code asked for permission just as your message was typed. Answer it, and your message is sent.'

type AnyFrame = Frame | PhoneFrame
const of = (type: string, agentId: string) => (frame: AnyFrame) => frame.type === type && frame.agentId === agentId
const outcomeOf = (messageId: string) => (frame: AnyFrame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId
const outcomes = (client: { frames: AnyFrame[] }, messageId: string) => client.frames.filter(outcomeOf(messageId)).map((frame) => frame.payload)

async function claude(daemon: IsolatedDaemon, client: LocalClient, folder: string): Promise<{ id: string; tmuxPane: string }> {
  const cwd = join(daemon.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  return until('the agent to bind its conversation', async () =>
    (await client.request('agents_list', {})).agents.find((agent: any) => agent.id === created.agent.id && agent.sessionId), 60_000, 500)
}
/** Answers the open permission No, and waits for the turn that asked it to end. */
async function answerNo(client: LocalClient, agentId: string, question: Frame): Promise<void> {
  const { requestId, questions } = payloadOf(question)
  const ended = client.next(of('turn_ended', agentId), 45_000, 'turn_ended')
  const reply = client.next((frame) => frame.type === 'question_response_result' && frame.payload?.requestId === requestId, 45_000, 'question_response_result')
  client.send('question_response', { requestId, agentId, answers: { [questions[0].q]: questions[0].options[2] } })
  expect(payloadOf(await reply).error).toBeUndefined()
  await ended
}

describe('what became of a message, told to the app that sent it', () => {
  let daemon: IsolatedDaemon | undefined, world: PhoneMachine | undefined, client: LocalClient | undefined, phone: RelayPhone | undefined
  afterEach(async () => {
    client?.close(); phone?.close()
    await daemon?.close(); await world?.close()
    daemon = undefined; world = undefined; client = undefined; phone = undefined
  })
  const logOnFailure = (d: IsolatedDaemon) => onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
  const fresh = async () => {
    const d = daemon = await IsolatedDaemon.create({ submissionGate: true })
    logOnFailure(d)
    await d.start()
    const log = join(d.engineConfig.root, 'submitted-prompts')
    /** Every prompt the engine was given, Enter pressed. */
    const submitted = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
    return { d, c: client = await LocalClient.connect(d), submitted }
  }

  it('a message sent while a permission is open is refused, once, with the reason', async () => {
    const { d, c, submitted } = await fresh()
    const agent = await claude(d, c, 'outcome-refused')
    const asked = c.next(of('commander_question', agent.id), 30_000, 'commander_question')
    c.send('message', { agentId: agent.id, content: '!permit printf hi' })
    const question = await asked
    const content = 'what will that command do?', refused = randomUUID(), again = randomUUID(), from = c.frames.length
    c.send('message', { agentId: agent.id, content, messageId: refused })
    const outcome = await c.waitFor(outcomeOf(refused), 30_000, 'its outcome')
    expect(outcome.agentId).toBe(agent.id)
    expect(outcome.payload).toEqual({ messageId: refused, state: 'refused', message: ASKING, question: { id: payloadOf(question).requestId } })
    // An older app hears it as before.
    expect(payloadOf(await c.waitFor(of('error', agent.id), 30_000, 'the error', from)).message).toBe(ASKING)
    expect(await d.capture(agent.tmuxPane)).not.toContain(content)

    await answerNo(c, agent.id, question)
    const since = c.frames.length
    c.send('message', { agentId: agent.id, content, messageId: again })
    await c.waitFor(outcomeOf(again), 30_000, 'the outcome of the one sent again')
    await c.waitFor(of('turn_ended', agent.id), 45_000, 'its turn to end', since)
    expect(outcomes(c, again)).toEqual([{ messageId: again, state: 'sent' }])
    expect(outcomes(c, refused)).toHaveLength(1)
    expect(submitted()).toEqual(['!permit printf hi', content])
  })

  it('a request that opens as it is typed: it waits, then it is sent', async () => {
    const { d, c, submitted } = await fresh()
    const agent = await claude(d, c, 'outcome-waits')
    // The turn asks permission the moment a message is pasted, before its Enter (a paste of two lines leaves that gap).
    const started = c.next(of('turn_started', agent.id), 45_000, 'turn_started')
    c.send('message', { agentId: agent.id, content: '!permitnext printf hi' })
    await started
    const asked = c.next(of('commander_question', agent.id), 30_000, 'commander_question')
    const content = 'first line\nsecond line', messageId = randomUUID()
    for (let copy = 0; copy < 2; copy++) c.send('message', { agentId: agent.id, content, messageId })
    await c.waitFor(outcomeOf(messageId), 30_000, 'why it waits')
    const question = await asked
    expect(outcomes(c, messageId)).toEqual([{ messageId, state: 'waiting', message: ASKED_AS_TYPED }])
    expect(submitted()).toEqual(['!permitnext printf hi'])

    await answerNo(c, agent.id, question)
    await c.waitFor((frame) => outcomeOf(messageId)(frame) && frame.payload?.state !== 'waiting', 30_000, 'its ending')
    const turn = await c.waitFor((frame) => of('turn_started', agent.id)(frame) && frame.payload?.userMessage === content, 30_000, 'its turn')
    await c.waitFor(of('turn_ended', agent.id), 45_000, 'its turn to end', c.frames.indexOf(turn) + 1)
    // Asked after, so a second copy typed behind the first would be here too.
    await c.turn(agent.id, 'and then')
    expect(outcomes(c, messageId).filter((payload) => payload?.state !== 'waiting')).toEqual([{ messageId, state: 'sent' }])
    expect(submitted()).toEqual(['!permitnext printf hi', content, 'and then'])
  })

  // #6217: typed into the box as it stood, the message joined a prompt half typed in the terminal, and both went as one. From
  // an app that marks its own puts, over a draft none of them made since the last turn, it waits.
  it('a prompt half typed in the terminal: it waits, told once, and goes alone once the box is emptied', async () => {
    const { d, c, submitted } = await fresh()
    const agent = await claude(d, c, 'outcome-half-typed')
    await c.turn(agent.id, 'an earlier ask')
    const draft = 'half a made-up sentence'
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', draft)
    await until('the draft to be drawn', async () => (await d.capture(agent.tmuxPane)).includes(draft) || null, 15_000, 250)
    const content = 'the phone\'s made-up note', messageId = randomUUID()
    c.send('message', { agentId: agent.id, content, messageId, marksPuts: true })
    await c.waitFor(outcomeOf(messageId), 30_000, 'why it waits')
    expect(outcomes(c, messageId)).toEqual([{ messageId, state: 'waiting', message: expect.stringMatching(/^Waiting: a prompt is half typed on .+\.$/) }])
    expect(await d.capture(agent.tmuxPane)).not.toContain(content)
    // The person empties it there.
    for (let key = 0; key < draft.length; key++) await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'BSpace')
    const turn = await c.waitFor((frame) => of('turn_started', agent.id)(frame) && frame.payload?.userMessage === content, 30_000, 'its turn')
    await c.waitFor(of('turn_ended', agent.id), 45_000, 'its turn to end', c.frames.indexOf(turn) + 1)
    expect(outcomes(c, messageId)).toEqual([expect.objectContaining({ state: 'waiting' }), { messageId, state: 'sent' }])
    expect(submitted()).toEqual(['an earlier ask', content])
  })

  it('a message Claude Code takes in mid-turn is told live, once', async () => {
    const { d, c } = await fresh()
    const agent = await claude(d, c, 'outcome-mid-turn')
    const started = c.next(of('turn_started', agent.id), 45_000, 'turn_started')
    c.send('message', { agentId: agent.id, content: '!hold' })
    await started
    const { transcriptPath } = JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')).find((row: any) => row.agentId === agent.id)
    const write = (record: object) => appendFileSync(transcriptPath, `${JSON.stringify({ uuid: randomUUID(), timestamp: new Date().toISOString(), ...record })}\n`)
    const content = 'and the footer too', from = c.frames.length
    write({ type: 'attachment', attachment: { type: 'queued_command', prompt: content, commandMode: 'prompt', origin: { kind: 'human' } } })
    // The agent's next words, read after it: whatever its line made is here by then.
    write({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The footer next.' }], stop_reason: null } })
    await c.waitFor((frame) => of('text_delta', agent.id)(frame) && frame.payload?.content === 'The footer next.', 30_000, 'the words after it', from)
    const live = c.frames.slice(from).filter((frame) => frame.agentId === agent.id)
    const told = live.filter((frame) => frame.type === 'user_message')
    expect(told.map((frame) => frame.payload?.content)).toEqual([content])
    expect(told[0].payload?.replay).toBeUndefined()
    expect(live.filter((frame) => frame.type === 'turn_started' || frame.type === 'turn_ended')).toEqual([])
  })

  it('to a phone over the relay it is sealed', async () => {
    const w = world = await startPhoneMachine()
    const { backend, machine } = w
    logOnFailure(machine.daemon)
    const desk = client = await LocalClient.connect(machine.daemon, { machineId: machine.machineId })
    const agent = await claude(machine.daemon, desk, 'outcome-phone')
    const mobile = phone = new RelayPhone({ backend, machineId: machine.machineId, identity: w.phone.identity, machinePub: machine.identity.pub, token: w.phone.token })
    await until('the machine to be on the relay', () => backend.nodeUp(machine.machineId) || null, 30_000)
    await mobile.open(30_000)
    const asked = mobile.next(of('commander_question', agent.id), 45_000, 'commander_question')
    expect(mobile.send('message', { agentId: agent.id, content: '!permit printf hi' })).toBe(true)
    const { requestId } = payloadOf(await asked)
    const messageId = randomUUID()
    expect(mobile.send('message', { agentId: agent.id, content: 'what will that command do?', messageId })).toBe(true)
    await mobile.waitFor(outcomeOf(messageId), 30_000, 'its outcome')
    expect(outcomes(mobile, messageId)).toEqual([{ messageId, state: 'refused', message: ASKING, question: { id: requestId } }])

    // On the wire: the outcome is ciphertext. The `error` older apps hear carries the same words in the clear, as before.
    const relayed = backend.webReceived.get(mobile.connId!) ?? []
    const wire = relayed.filter((frame) => frame.type === 'message_outcome' && frame.agentId === agent.id)
    expect(wire).toHaveLength(1)
    expect(wire[0].payload).toHaveProperty('__e2e')
    expect(JSON.stringify(wire)).not.toContain(ASKING)
    expect(JSON.stringify(relayed)).not.toContain(messageId)
  })
})
