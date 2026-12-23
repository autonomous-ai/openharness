/**
 * The person stops an agent while a message waits in its engine's own queue, typed into the turn that ran (#6050). What the
 * engine does with it is its own (harness/fakeEngineStop.mjs): Claude Code reads it at once, by itself, and Codex, once the
 * person has said to cancel the task, puts it back in its box, unsent. One typed and not sent stays in Claude Code's box, and is
 * cleared from Codex's. A teammate's is read once either way, never with the person's next message; the person's own is theirs
 * again, and Harness never sends it by itself.
 *
 * What the model read is the stand-in's own note (`read-prompts`), and what was pressed in it are three more: each Enter
 * (`submitted-prompts`), each stop (`interrupts`), each key its menu took (`question-keys-codex`). The turn stopped holds for
 * ten minutes, so nothing but the stop ends it, and a stop is pressed only once the stand-in has noted the Enter of what waits.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { screen } from '../src/engines/codex/screen.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { CODEX_STOP_MENU, messagesWaiting, stopMenuPick, unsentAtStop } from './harness/fakeEngineStop.mjs'

const ME: FakeMachine = { machineId: 'b6'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000b6', name: 'studio', token: 'e2e-token-stop' }
const HOLD = '!slow 600000'

describe('the stand-ins\' waiting messages at a stop', () => {
  const waiting = () => {
    const messages = messagesWaiting()
    return { messages, first: messages.add('first'), second: messages.add('second') }
  }

  it('Claude Code\'s are read together, each a text of its own, in order; Codex\'s Esc as one message', () => {
    const claude = waiting()
    claude.messages.sendAll('claude')
    expect([claude.messages.take(claude.first), claude.messages.take(claude.second)]).toEqual([['first', 'second'], null])
    const codex = waiting()
    codex.messages.sendAll('codex')
    expect([codex.messages.take(codex.first), codex.messages.take(codex.second)]).toEqual([['first\nsecond'], null])
  })

  it('Codex\'s cancelled task gives them back to the box, one line under the other, and reads none', () => {
    const { messages, first, second } = waiting()
    expect(messages.giveBack()).toBe('first\nsecond')
    expect([messages.take(first), messages.take(second)]).toEqual([null, null])
    const next = messages.add('first\nsecond')
    expect(messages.take(next)).toEqual(['first\nsecond'])
    const one = messagesWaiting()
    one.add('first')
    expect(one.giveBack()).toBe('first')
  })

  it('words typed and not sent stay in Claude Code\'s box; Codex clears them alone, and stops at an empty box', () => {
    expect([unsentAtStop('claude', 'typed'), unsentAtStop('claude', '')]).toEqual([{ box: 'typed', stops: true }, { box: '', stops: true }])
    expect([unsentAtStop('codex', 'typed'), unsentAtStop('codex', '')]).toEqual([{ box: '', stops: false }, { box: '', stops: true }])
  })

  it('with no stop each is a request of its own', () => {
    const { messages, first, second } = waiting()
    expect([messages.take(first), messages.take(second), messages.take(first)]).toEqual([['first'], ['second'], null])
  })

  it('Codex\'s menu takes its first row on Enter or 1 and closes on Esc, and the core reads no prompt under it', () => {
    expect(['\r', '1', '\x1b', '2', 'x', '\x1b[200~words\x1b[201~'].map(stopMenuPick)).toEqual(['cancel', 'cancel', 'back', null, null, null])
    expect(screen.inspect([`> ${HOLD}`, ...CODEX_STOP_MENU].join('\n'))).toMatchObject({ messageHold: 'prompt_hidden', question: null })
  })
})

describe('a stop while a message waits in the engine\'s queue', () => {
  let daemon: IsolatedDaemon | undefined, backend: FakeBackend | undefined, client: LocalClient | undefined
  afterEach(async () => {
    client?.close(); client = undefined
    await daemon?.close(); daemon = undefined
    await backend?.close(); backend = undefined
  })

  /** An agent of [engine] on a turn that only a stop ends, and a teammate beside it in its tab, on an account whose Agent
   *  Messages are on. */
  const working = async (engine: 'claude' | 'codex') => {
    const relay = backend = await FakeBackend.start()
    relay.addMachine(ME)
    relay.experiments.agent_messages = true
    const d = daemon = await IsolatedDaemon.create({ submissionGate: true, realStop: true,
      env: { BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId } })
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token, autonomousEnv: 'prod',
      computerId: ME.computerId, machineId: ME.machineId, expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e' }), { mode: 0o600 })
    onTestFailed(() => console.log(d.log().split('\n').slice(-100).join('\n')))
    await d.start()
    await until('the account\'s Agent Messages to be on', () => {
      try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentMessages === true || null } catch { return null }
    }, 30_000, 200)
    const c = client = await LocalClient.connect(d, { machineId: ME.machineId })
    const row = async (id: string) => (await c.request('agents_list', {})).agents.find((agent: any) => agent.id === id)
    const create = async (folder: string, of: string) => {
      const cwd = join(d.projectsDir, folder); mkdirSync(cwd, { recursive: true })
      const created = await c.request('agent_create', { engine: of, cwd, bypassPermission: true }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()
      return until(`${folder} to bind its conversation`, async () => {
        const agent = await row(created.agent.id)
        return agent?.sessionId && agent.status === 'active' ? agent : null
      }, 60_000, 250)
    }
    const lead = await create('lead', 'claude'), agent = await create('api', engine)
    relay.agentMessages = { revision: 1, machines: [{ machineId: ME.machineId, name: ME.name }],
      tabs: [{ id: 'app', name: 'app', panes: [lead, agent].map(({ id }) => ({ machineId: ME.machineId, agentId: id })) }] }
    const messages = (payload: Record<string, unknown>) => c.request('agent_messages', payload, 40_000)
    const name = await until('the teammate to be named', async () =>
      /Teammates in tab "app":\n\s*(\S+)/.exec(String((await messages({ action: 'send', pane: lead.tmuxPane })).roster))?.[1] ?? null, 60_000, 500)

    const noted = (file: string): string[] => existsSync(join(d.root, file)) ? readFileSync(join(d.root, file), 'utf8').split('\n').filter(Boolean) : []
    // The first of each is the teammate's greeting (below).
    const sent = (): string[] => noted('submitted-prompts').slice(1).map((line) => JSON.parse(line))
    const read = (): string[][] => noted('read-prompts').slice(1).map((line) => JSON.parse(line))
    const pressed = () => ({ stops: noted('interrupts').length, menu: noted(`question-keys-${engine}`) })
    const say = (content: string) => c.send('message', { agentId: agent.id, content })
    /** The turn that read [words] ended, as Harness tells it: what its end sends has been sent. */
    const ended = async (words: string) => {
      const started = await c.waitFor((f) => f.type === 'turn_started' && f.agentId === agent.id && String(f.payload?.userMessage).endsWith(words), 60_000, `the turn of ${words}`)
      await c.waitFor((f) => f.type === 'turn_ended' && f.agentId === agent.id, 60_000, `the end of the turn of ${words}`, c.frames.indexOf(started) + 1)
    }
    // Agent Messages puts its own note, 1,200 characters, before the first message an agent is typed. A first one is read before
    // all this, so what waits is the few words the real engines were seen with, never a paste they fold.
    expect((await messages({ action: 'send', pane: lead.tmuxPane, to: [name], text: 'Hello.' })).error).toBeUndefined()
    await ended('Hello.')
    say(HOLD)
    await until('the long turn to be read as working', async () => read().length === 1 && (await row(agent.id)).activity?.state === 'working' || null, 60_000, 100)

    /** [text] from the teammate, typed into the running turn, and nothing more of its write to come: its words as they were typed. */
    const teammate = async (text: string): Promise<string> => {
      const answer = await messages({ action: 'send', pane: lead.tmuxPane, to: [name], text })
      expect(answer.error, JSON.stringify(answer)).toBeUndefined()
      expect(await until('the teammate\'s message to be typed', async () => {
        const status = (await messages({ action: 'history' })).messages?.find((m: any) => m.id === answer.id)?.statuses[0]
        return status?.state === 'delivered' ? status : null
      }, 60_000, 250)).toMatchObject({ via: 'prompt' })
      return until('the engine to hold it', () => sent().find((words) => words.includes(text)) ?? null, 15_000, 50)
    }
    /** [text] from the teammate, typed into the running turn with its Enter held back, as the box was not drawn. */
    const unsent = async (text: string): Promise<void> => {
      writeFileSync(join(d.root, 'composer.hide'), '')
      const answer = await messages({ action: 'send', pane: lead.tmuxPane, to: [name], text })
      expect(answer.error, JSON.stringify(answer)).toBeUndefined()
      await until('its Enter to wait', () => /typed, its Enter waits/.test(d.log()) || null, 60_000, 50)
    }
    return {
      d, say, sent, read, pressed, teammate, unsent,
      stop: () => c.send('cancel', { agentId: agent.id }),
      shown: async (what: string, words: string) => until(what, async () => (await d.capture(agent.tmuxPane)).includes(words) || null, 15_000, 50),
      enter: () => d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter'),
      idle: () => until('the agent to read as not working', async () => (await row(agent.id)).activity?.state !== 'working' || null, 30_000, 100),
      ended,
      waits: () => /left in box · waits · /.test(d.log()),
      told: () => c.frames.filter((frame) => frame.type === 'error').map((frame) => String(frame.payload?.message)),
    }
  }

  it.each([1, 2])('claude: %i of a teammate\'s, read once by themselves at the stop, never hold up the next message, read alone', async (count) => {
    const t = await working('claude')
    const theirs: string[] = []
    for (const text of ['The review is in.', 'The cleanup leaves workers running.'].slice(0, count)) theirs.push(await t.teammate(text))
    expect(t.read()).toEqual([[HOLD]])
    t.stop()
    await until('the engine to read what waited', () => t.read().length === 2 || null, 30_000, 50)
    await t.ended(theirs.join('\n'))
    // The stop alone was pressed: no Enter, an empty one included.
    expect(t.sent()).toEqual([HOLD, ...theirs])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    t.say('the next ask')
    await t.ended('the next ask')
    expect(t.read()).toEqual([[HOLD], theirs, ['the next ask']])
    expect(t.sent()).toEqual([HOLD, ...theirs, 'the next ask'])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    expect(t.waits()).toBe(false)
    expect(t.told()).toEqual([])
  })

  it.each([1, 2])('codex: %i of a teammate\'s, back in its box once its menu is answered, are read first, then the message that waited', async (count) => {
    const t = await working('codex')
    const theirs: string[] = []
    for (const text of ['The review is in.', 'The cleanup leaves workers running.'].slice(0, count)) theirs.push(await t.teammate(text))
    t.stop()
    await t.shown('the menu', 'Task is still running')
    t.say('the next ask')
    // Behind the teammate's words, which may be in the box the menu hides. Not answered in 15 s, the menu has the message refused
    // (lib/sessionInput.ts LEASE_WAIT_MS), which this does not wait out.
    await until('the next ask to wait behind them', () => t.waits() || null, 60_000, 50)
    expect(t.read()).toEqual([[HOLD]])
    expect(t.sent()).toEqual([HOLD, ...theirs])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    await t.enter()
    await until('the next ask to be read', () => t.read().at(-1)?.at(-1)?.includes('the next ask') || null, 60_000, 50)
    expect(t.read()).toEqual([[HOLD], [theirs.join('\n')], ['the next ask']])
    await t.ended('the next ask')
    expect(t.sent()).toEqual([HOLD, ...theirs, theirs.join('\n'), 'the next ask'])
    expect(t.pressed()).toEqual({ stops: 1, menu: ['Enter'] })
  })

  it('claude: a teammate\'s typed behind another, its Enter not in at the stop, stays in the box: read once, on its own, before the next message', async () => {
    const t = await working('claude')
    const first = await t.teammate('The review is in.')
    await t.unsent('The cleanup leaves workers running.')
    t.stop()
    await t.ended(first)
    expect(t.read()).toEqual([[HOLD], [first]])
    expect(t.sent()).toEqual([HOLD, first])
    t.say('the next ask')
    await t.ended('the next ask')
    const second = expect.stringContaining('The cleanup leaves workers running.')
    expect(t.read()).toEqual([[HOLD], [first], [second], ['the next ask']])
    expect(t.sent()).toEqual([HOLD, first, second, 'the next ask'])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    expect(t.told()).toEqual([])
  })

  it('codex: a teammate\'s whose Enter is not in at the stop is cleared from its box, the turn going on: typed again, it is read once', async () => {
    const t = await working('codex')
    await t.unsent('The review is in.')
    t.stop()
    await until('it to be typed again, and sent', () => t.sent().length === 2 || null, 60_000, 50)
    const [, theirs] = t.sent()
    expect(theirs).toContain('The review is in.')
    expect(t.read()).toEqual([[HOLD]])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    // The turn still runs: the person stops it again, with nothing in the box.
    t.stop()
    await t.shown('the menu', 'Task is still running')
    t.say('the next ask')
    await t.enter()
    await until('the next ask to be read', () => t.read().at(-1)?.at(-1)?.includes('the next ask') || null, 60_000, 50)
    expect(t.read()).toEqual([[HOLD], [theirs], ['the next ask']])
    expect(t.pressed()).toEqual({ stops: 2, menu: ['Enter'] })
  })

  it('codex: the person\'s own waiting message, back in its box, is never sent by itself; their next message goes in behind it', async () => {
    const t = await working('codex')
    t.say('my own ask')
    await until('the engine to hold it', () => t.sent().length === 2 || null, 30_000, 50)
    t.stop()
    await t.shown('the menu', 'Task is still running')
    // With nothing of Harness's in the box, a message waits for the menu 15 s, then is refused, and the person told.
    t.say('sent under the menu')
    await until('the person to be told', () => t.told().length || null, 60_000, 50)
    expect(t.told()).toEqual([expect.stringMatching(/^Codex isn't showing its prompt; .* then send the message again\.$/)])
    expect(t.pressed()).toEqual({ stops: 1, menu: [] })
    await t.enter()
    await t.shown('their words back in the box', '› my own ask')
    await t.idle()
    expect(t.read()).toEqual([[HOLD]])
    expect(t.sent()).toEqual([HOLD, 'my own ask'])
    // A person's message is typed into the box as it stands: the two are one, as today.
    t.say('the next ask')
    await t.ended('my own askthe next ask')
    expect(t.read()).toEqual([[HOLD], ['my own askthe next ask']])
    expect(t.sent()).toEqual([HOLD, 'my own ask', 'my own askthe next ask'])
    expect(t.pressed()).toEqual({ stops: 1, menu: ['Enter'] })
  })
})
