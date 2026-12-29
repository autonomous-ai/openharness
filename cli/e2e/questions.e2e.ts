/**
 * An agent's question, end to end, for Claude Code and Codex: the dialog the engine draws reaches the
 * window as a question, the answer chosen there is typed into the dialog and is the one the agent gets,
 * and an answer to a question that is no longer the one on screen types nothing. A permission prompt
 * is a question too: Yes in the window runs the command, No leaves it unrun. A message a person sends
 * meanwhile is not typed into either: the prompt drops a paste and takes its Enter as the focused row.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

type Engine = 'claude' | 'codex'
const engines: Engine[] = ['claude', 'codex']
// A fake key, joined at run time so no line holds it whole, and whether any 6 characters of it show in a text.
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)
async function create(daemon: IsolatedDaemon, client: LocalClient, engine: Engine, folder: string): Promise<Record<string, any>> {
  const cwd = join(daemon.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
  expect(created.error, `${folder}: ${JSON.stringify(created)}`).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}
const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
async function turn(client: LocalClient, agentId: string, content: string): Promise<void> {
  const started = client.next(isTurn('turn_started', agentId), 45_000, 'turn_started')
  const ended = client.next(isTurn('turn_ended', agentId), 45_000, 'turn_ended')
  client.send('message', { agentId, content })
  await started
  await ended
}
/** An answer goes back under the question's own request id, which is how the client knows which. */
async function answer(client: LocalClient, agentId: string, requestId: string, answers: Record<string, string>): Promise<Record<string, any>> {
  const reply = client.next((frame) => frame.type === 'question_response_result' && frame.payload?.requestId === requestId, 45_000, 'question_response_result')
  client.send('question_response', { requestId, agentId, answers })
  return (await reply).payload as Record<string, any>
}
/** Starts the subagent scout, which works on past its lead's answer to the test's end, and asks to run `printf hi` each time
 *  the test writes `scout.ask` (fakeEngine.mjs `!spawn`). Harness keeps the lead's turn
 *  open while it does, so the wait is for the answer, not the turn's end. */
async function spawnScout(client: LocalClient, agentId: string): Promise<void> {
  const answered = client.next((frame) => isTurn('text_delta', agentId)(frame) && String(frame.payload?.content).includes('started scout'), 45_000, 'the lead\'s answer')
  client.send('message', { agentId, content: '!spawn scout asks printf hi' })
  await answered
}

describe('an agent asks a question', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })
  const fresh = async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
    await d.start()
    return d
  }

  it.each(engines)('%s: the question reaches the window, and the answer chosen there is the one the agent gets', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `ask-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!ask' })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    expect(shaped?.q).toBe('Which drink would you like?')
    expect(question.payload).not.toHaveProperty('permission')
    expect(shaped?.options).toEqual(expect.arrayContaining(['Tea', 'Coffee']))
    expect((await row(client, agent.id))?.status).toBe('active')

    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    const result = await answer(client, agent.id, payloadOf(question).requestId, { [shaped.q]: 'Coffee' })
    expect(result.error, JSON.stringify(result)).toBeUndefined()
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('you chose Coffee')
    await turn(client, agent.id, 'after the question')
    client.close()
  })

  it.each(engines)('%s: an answered question in scrollback does not block the next prompt or accept a late answer', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `ask-scrollback-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!askscrollback' })
    const question = (await asked).payload!
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    const answers = { [question.questions[0].q]: 'Coffee' }
    expect((await answer(client, agent.id, question.requestId, answers)).error).toBeUndefined()
    await ended
    // Read the same history the daemon reads, proving the old dialog really remains in the capture.
    const capture = await d.tmux.run('capture-pane', '-p', '-e', '-J', '-S', '-100', '-t', agent.tmuxPane)
    expect(capture).toContain(engine === 'claude' ? 'Enter to select' : 'enter to submit answer')
    expect(capture).toContain('you chose Coffee')
    expect((await answer(client, agent.id, question.requestId, answers)).error).toBe('STALE_QUESTION')
    await turn(client, agent.id, 'after the answered question in scrollback')
    client.close()
  })

  it.each(engines)('%s: a permission the agent asks for reaches the window, and Yes there runs the command, No does not', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `permit-${engine}`)
    for (const [choice, outcome] of [[0, 'ran printf hi'], [2, 'did not run printf hi']] as const) {
      const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
      client.send('message', { agentId: agent.id, content: '!permit printf hi' })
      const question = await asked
      const shaped = question.payload?.questions?.[0]
      expect(shaped?.q).toContain('printf hi')
      expect(payloadOf(question).permission).toEqual({ dialog: expect.stringContaining('printf hi'), resolution: 'desktop', command: 'printf hi', whole: true })
      expect(shaped?.options).toHaveLength(3)
      const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
      const result = await answer(client, agent.id, payloadOf(question).requestId, { [shaped.q]: shaped.options[choice] })
      expect(result.error, JSON.stringify(result)).toBeUndefined()
      await ended
      expect(await d.capture(agent.tmuxPane)).toContain(outcome)
    }
    client.close()
  })

  // The Stop on a permission (#6141): Claude Code's stays open at Ctrl-C, so its Stop reads the screen and presses Esc, as
  // Codex's does; the dialog closes and the turn ends with nothing run. The question goes from the screens with the
  // dialog, not before, and the next message is the agent's next turn.
  it.each(engines)('%s: a Stop while a permission is asked closes it with Esc, ends the turn, closes the question, and the next message goes', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `permit-stop-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!permit printf hi' })
    const requestId = payloadOf(await asked).requestId
    const closed = client.next((frame) => frame.type === 'commander_question_close' && frame.payload?.requestId === requestId, 30_000, 'commander_question_close')
    client.send('cancel', { agentId: agent.id })
    await closed
    const pane = await d.capture(agent.tmuxPane)
    expect(pane).toContain('did not run printf hi')
    expect(pane).not.toContain('Do you want to proceed?')
    const keys = readFileSync(join(d.root, `question-keys-${engine}`), 'utf8').split('\n').filter(Boolean)
    expect(keys).toEqual(['Escape'])
    await turn(client, agent.id, 'after the stopped permission')
    client.close()
  })

  // Harness updates itself while an agent waits (#6147): a client told twice under two ids alerted twice.
  it.each(engines)('%s: a permission still open after a restart is the same request, and the same command asked again while it was down is another', async (engine) => {
    const d = await fresh()
    let client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `permit-restart-${engine}`)
    const isAsked = (frame: Frame) => frame.type === 'commander_question' && frame.agentId === agent.id
    const back = async () => {
      client = await LocalClient.connect(d)
      return payloadOf(await client.waitFor(isAsked, 60_000, 'the permission after the restart'))
    }
    const ask = async () => {
      const asked = client.next(isAsked, 30_000, 'commander_question')
      client.send('message', { agentId: agent.id, content: '!permit printf hi' })
      return payloadOf(await asked)
    }
    const yes = (asked: Record<string, any>) => ({ [asked.questions[0].q]: asked.questions[0].options[0] })

    const first = await ask()
    client.close()
    await d.restart()
    const again = await back()
    expect(again.requestId).toBe(first.requestId)
    // The answer to what was told before the restart goes into it.
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, first.requestId, yes(first))).error).toBeUndefined()
    await ended
    expect(client.frames.filter(isAsked).map((frame) => frame.payload?.requestId).filter((id) => id !== first.requestId)).toEqual([])

    const second = await ask()
    expect(second.requestId).not.toBe(first.requestId)
    client.close()
    await d.stop()
    // Answered in the terminal while nobody watches, and asked again in the same words.
    const ran = async () => (await d.tmux.run('capture-pane', '-p', '-J', '-S', '-200', '-t', agent.tmuxPane)).split('ran printf hi').length - 1
    const before = await ran()
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter')
    await until('the command to run', async () => (await ran()) > before || null, 15_000, 100)
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', '!permit printf hi')
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter')
    await until('the command to be asked again', async () => /esc to cancel/i.test(await d.capture(agent.tmuxPane)) || null, 15_000, 100)
    await d.start()
    const third = await back()
    expect(third.questions[0].q).toBe(second.questions[0].q)
    expect([first.requestId, second.requestId]).not.toContain(third.requestId)
    // An answer to the one before types nothing into it, and its own goes in.
    const done = await ran()
    expect((await answer(client, agent.id, second.requestId, yes(second))).error).toBe('STALE_QUESTION')
    expect(await ran()).toBe(done)
    const over = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, third.requestId, yes(third))).error).toBeUndefined()
    await over
    client.close()
  })

  // Who asks is read off the dialog (#6153), so a subagent at work puts nothing its lead asks in doubt.
  it('claude: a permission of the lead\'s is the same request after a restart while a subagent works', async () => {
    const d = await fresh()
    let client = await LocalClient.connect(d)
    const agent = await create(d, client, 'claude', 'permit-restart-lead')
    const isAsked = (frame: Frame) => frame.type === 'commander_question' && frame.agentId === agent.id
    await spawnScout(client, agent.id)
    const asked = client.next(isAsked, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!permit printf hi' })
    const first = payloadOf(await asked)
    client.close()
    await d.restart()
    client = await LocalClient.connect(d)
    const again = payloadOf(await client.waitFor(isAsked, 60_000, 'the permission after the restart'))
    expect(again.requestId).toBe(first.requestId)
    // The answer to what was told before the restart goes into it, and nothing was told under another id.
    expect((await answer(client, agent.id, first.requestId, { [first.questions[0].q]: first.questions[0].options[0] })).error).toBeUndefined()
    await until('the command to run', async () => (await d.capture(agent.tmuxPane)).includes('ran printf hi') || null, 15_000, 100)
    expect(new Set(client.frames.filter(isAsked).map((frame) => frame.payload?.requestId))).toEqual(new Set([first.requestId]))
    client.close()
  })

  // A subagent's dialog stands in its lead's pane and settles in a transcript of its own, so the lead's says the same
  // however often it asked: with one id for two askings, a Yes to the first would be taken for the second's.
  it('claude: a subagent\'s permission is told again after a restart, and the same command asked again is another request', async () => {
    const d = await fresh()
    let client = await LocalClient.connect(d)
    const agent = await create(d, client, 'claude', 'permit-restart-subagent')
    const isAsked = (frame: Frame) => frame.type === 'commander_question' && frame.agentId === agent.id
    const ask = async () => {
      const asked = client.next(isAsked, 30_000, 'commander_question')
      writeFileSync(join(d.root, 'scout.ask'), '')
      return payloadOf(await asked)
    }
    const yes = (asked: Record<string, any>) => ({ [asked.questions[0].q]: asked.questions[0].options[0] })
    const keys = () => readFileSync(join(d.root, 'question-keys-claude'), 'utf8')

    await spawnScout(client, agent.id)
    // The lead's next turn stays open throughout.
    const started = client.next(isTurn('turn_started', agent.id), 45_000, 'turn_started')
    client.send('message', { agentId: agent.id, content: '!hold' })
    await started
    const first = await ask()
    expect(first.questions[0].q).toContain('printf hi')
    client.close()
    await d.restart()
    client = await LocalClient.connect(d)
    const second = payloadOf(await client.waitFor(isAsked, 60_000, 'the permission after the restart'))
    expect((await answer(client, agent.id, second.requestId, yes(second))).error).toBeUndefined()
    const third = await ask()
    expect(third.questions).toEqual(first.questions)
    expect(new Set([first, second, third].map((asked) => asked.requestId)).size).toBe(3)
    const typed = keys()
    expect((await answer(client, agent.id, first.requestId, yes(first))).error).toBe('STALE_QUESTION')
    expect(keys()).toBe(typed)
    expect((await answer(client, agent.id, third.requestId, yes(third))).error).toBeUndefined()
    client.close()
  })

  // A prompt typed in the terminal waits out the lead's turn, and its own starts under the dialog and makes no call (#6172).
  // With no window open meanwhile no poll tells the dialog first, so that start finds it untold every time.
  it('claude: a subagent\'s permission drawn as its lead\'s next turn starts is told once, and Yes there runs it', async () => {
    const d = await fresh()
    let client = await LocalClient.connect(d)
    const agent = await create(d, client, 'claude', 'permit-subagent-next-turn')
    const isAsked = (frame: Frame) => frame.type === 'commander_question' && frame.agentId === agent.id
    const starts = () => d.log().split(' started · engine=claude').length
    const projects = d.env.CLAUDE_PROJECTS_DIR!
    const ran = () => readdirSync(projects, { recursive: true, encoding: 'utf8' }).some((file) =>
      /subagents[\\/]agent-.*\.jsonl$/.test(file) && readFileSync(join(projects, file), 'utf8').includes('"ran printf hi"'))

    await spawnScout(client, agent.id)
    const started = client.next(isTurn('turn_started', agent.id), 45_000, 'turn_started')
    client.send('message', { agentId: agent.id, content: '!until lead' })
    await started
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', 'go on')
    await d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter')
    client.close()
    await until('the reads to pause', () => d.log().includes('watcher paused · no device'), 30_000, 50)
    writeFileSync(join(d.root, 'scout.ask'), '')
    await until('the subagent to ask', async () => /esc to cancel/i.test(await d.capture(agent.tmuxPane)), 15_000, 50)
    const before = starts()
    writeFileSync(join(d.root, 'lead.release'), '')
    await until('the lead\'s next turn to start', () => starts() > before, 30_000, 50)

    client = await LocalClient.connect(d)
    const asked = payloadOf(await client.waitFor(isAsked, 30_000, 'the subagent\'s permission'))
    expect(asked.questions[0].q).toContain('printf hi')
    expect(ran()).toBe(false)
    expect((await answer(client, agent.id, asked.requestId, { [asked.questions[0].q]: asked.questions[0].options[0] })).error).toBeUndefined()
    await until('the command to run', ran, 15_000, 50)
    expect(client.frames.filter(isAsked)).toHaveLength(1)
    client.close()
  })

  // What a mask hides is not seen, so such a command is not whole (#6063): its Yes is the computer's, its No is free.
  it.each(engines)('%s: a permission whose command holds a key reaches the window masked and not whole: Yes is refused, No goes through, nothing runs', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `permit-key-${engine}`)
    const command = `export OPENAI_API_KEY=${KEY} && printf hi`
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: `!permit ${command}` })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    // Masked in what a client shows: the question, its rows and the command. The painted dialog beside them stays as
    // drawn, as before #6063 (paneQuestionMask.ts: an approval's id rests on it).
    expect(leaks(JSON.stringify([question.payload?.questions, payloadOf(question).permission?.command]), KEY)).toBe(false)
    expect(shaped?.q).toContain('[secret]')
    expect(shaped?.q.startsWith('Not the whole command: ')).toBe(true)
    expect(payloadOf(question).permission).toMatchObject({ whole: false })
    const yes = await answer(client, agent.id, payloadOf(question).requestId, { [shaped.q]: shaped.options[0] })
    expect(yes, JSON.stringify(yes)).toMatchObject({ error: 'ANSWER_FAILED', detail: expect.stringContaining('on the computer') })
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    const no = shaped.options.find((label: string) => /^No\b/.test(label))
    const result = await answer(client, agent.id, payloadOf(question).requestId, { [shaped.q]: no })
    expect(result.error, JSON.stringify(result)).toBeUndefined()
    await ended
    const pane = await d.tmux.run('capture-pane', '-p', '-J', '-t', agent.tmuxPane)
    expect(pane).toContain('did not run')
    expect(pane).not.toContain(`ran ${command}`)
    client.close()
  })

  it.each(engines)('%s: an answer to a question that is not the one on screen types nothing', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `stale-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!ask' })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    const stale = await answer(client, agent.id, 'q_not_this_one', { [shaped.q]: 'Tea' })
    expect(stale.error, JSON.stringify(stale)).toBeTruthy()
    expect(await d.capture(agent.tmuxPane)).not.toContain('you chose')
    // The real question is still open, and still answerable.
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, payloadOf(question).requestId, { [shaped.q]: 'Tea' })).error).toBeUndefined()
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('you chose Tea')
    client.close()
  })

  it.each(engines)('%s: a message sent while a permission prompt is open approves nothing: refused with the reason, and the prompt still answers', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `permit-message-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!permit printf hi' })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    const from = client.frames.length
    client.send('message', { agentId: agent.id, content: 'what will that command do?' })
    // Either the refusal arrives, or the message's Enter took the focused row, Yes, and the command ran.
    const outcome = await until('the refusal, or the command run by the message', async () => {
      if ((await d.capture(agent.tmuxPane)).includes('ran printf hi')) return 'the message approved the command'
      const refused = client.frames.slice(from).find((frame) => frame.type === 'error' && frame.agentId === agent.id)
      return refused ? String(refused.payload?.message) : null
    }, 20_000, 250)
    expect(outcome).toBe(`${engine === 'claude' ? 'Claude Code' : 'Codex'} is asking for permission. Answer it first, in the app or in its terminal, then send the message again.`)
    // Still asking: the answer goes through its own path, and No leaves the command unrun.
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, String(question.payload?.requestId), { [shaped.q]: shaped.options[2] })).error).toBeUndefined()
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('did not run printf hi')
    // The prompt answered, the same message goes through.
    await turn(client, agent.id, 'what will that command do?')
    client.close()
  })

  it.each(engines)('%s: a message sent while a question is open answers nothing: refused with the reason, and the question still answers', async (engine) => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `ask-message-${engine}`)
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    client.send('message', { agentId: agent.id, content: '!ask' })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    const from = client.frames.length
    client.send('message', { agentId: agent.id, content: 'something stronger' })
    // Claude Code drops the paste and its Enter picks the focused option; Codex takes the paste as notes
    // on it and its Enter submits that.
    const outcome = await until('the refusal, or the question answered by the message', async () => {
      if ((await d.capture(agent.tmuxPane)).includes('you chose')) return 'the message answered the question'
      const refused = client.frames.slice(from).find((frame) => frame.type === 'error' && frame.agentId === agent.id)
      return refused ? String(refused.payload?.message) : null
    }, 20_000, 250)
    expect(outcome).toBe(`${engine === 'claude' ? 'Claude Code' : 'Codex'} is asking you a question. Answer it first, in the app or in its terminal, then send the message again.`)
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, String(question.payload?.requestId), { [shaped.q]: 'Coffee' })).error).toBeUndefined()
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('you chose Coffee')
    expect(await d.capture(agent.tmuxPane)).not.toContain('notes:')
    client.close()
  })

  it.each(engines)('%s: a request that opens between a message\'s paste and its Enter gets no Enter: the message waits, the person is told, and it is sent once they answered', async (engine) => {
    const name = engine === 'claude' ? 'Claude Code' : 'Codex'
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, engine, `between-${engine}`)
    // A turn that asks permission the moment a message is pasted: a request arriving mid-turn, in the gap
    // the daemon leaves for the engine to take a long or multi-line paste in before its Enter.
    const started = client.next(isTurn('turn_started', agent.id), 45_000, 'turn_started')
    client.send('message', { agentId: agent.id, content: '!permitnext printf hi' })
    await started
    const asked = client.next((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'commander_question')
    const held = client.next((frame) => frame.type === 'error' && frame.agentId === agent.id, 30_000, 'the notice')
    client.send('message', { agentId: agent.id, content: 'first line\nsecond line' })
    expect(String((await held).payload?.message)).toBe(`${name} asked for permission just as your message was typed. Answer it, and your message is sent.`)
    expect(await d.capture(agent.tmuxPane)).not.toContain('ran printf hi')
    // Still asking, and answered through its own path: No.
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    const ended = client.next(isTurn('turn_ended', agent.id), 45_000, 'turn_ended')
    expect((await answer(client, agent.id, String(question.payload?.requestId), { [shaped.q]: shaped.options[2] })).error).toBeUndefined()
    await ended
    expect(await d.capture(agent.tmuxPane)).toContain('did not run printf hi')
    // Nothing was pressed into the request (its answer was No), and the message goes in alone once it is gone, once (#5716).
    const isSent = (frame: Frame) => isTurn('turn_started', agent.id)(frame) && String(frame.payload?.userMessage).includes('second line')
    const sent = await client.waitFor(isSent, 30_000, 'the message sent', 0)
    expect(sent.payload?.userMessage).toBe('first line\nsecond line')
    await client.waitFor(isTurn('turn_ended', agent.id), 45_000, 'its turn to end', client.frames.indexOf(sent) + 1)
    expect(client.frames.filter(isSent)).toHaveLength(1)
    client.close()
  })

  it('codex: the answer to a question Codex 0.160 asks without stopping reads as the answer, not its wrapper, live and in the history', async () => {
    const d = await fresh()
    const client = await LocalClient.connect(d)
    const agent = await create(d, client, 'codex', 'askasync-codex')
    // The answer comes back as a user message wrapped in <send_user_message_question_reply> around JSON,
    // and was the person's words exactly so: in the live turn, the history, the recap and search.
    const readable = 'Which database should the service use? → SQLite'
    const since = client.frames.length
    client.send('message', { agentId: agent.id, content: '!askasync SQLite' })
    const started = await client.waitFor((frame) => isTurn('turn_started', agent.id)(frame) && frame.payload?.userMessage !== '!askasync SQLite', 45_000, 'the answer\'s turn', since)
    expect(started.payload?.userMessage).toBe(readable)
    await client.waitFor(isTurn('turn_ended', agent.id), 45_000, 'the answer\'s turn to end', client.frames.indexOf(started) + 1)
    const page = await client.request<{ events?: Array<{ type: string; payload: Record<string, any> }>; error?: string }>(
      'session_get', { sessionId: agent.sessionId, limit: 200 }, 30_000)
    expect(page.error).toBeUndefined()
    const said = (page.events ?? []).filter((event) => event.type === 'user_message').map((event) => event.payload.content)
    expect(said).toEqual(['!askasync SQLite', readable])
    client.close()
  })
})
