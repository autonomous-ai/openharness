/**
 * Two machines on one account, end to end (harness/fleet.ts): real daemons for A and B, signed in to a
 * fake backend whose relay is blind, A linked to B, and a dial on A. What A's fleet does reaches B's
 * agents for real: ⌘K picks an agent on B and delivers to it; the dial on A stops, answers and forks
 * there; B going away is refused rather than lost, and B coming back is used again; and A's fleet
 * service failing costs A its routing and nothing else.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { shellSingleQuote } from '../src/lib/shellQuote.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'
import { launchesOf } from './harness/movedHomes.js'

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)

/** Start an agent and wait for it to bind its conversation. */
async function boundAgent(daemon: IsolatedDaemon, client: LocalClient, name: string, engine = 'claude'): Promise<string> {
  const cwd = join(daemon.projectsDir, name)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine, cwd, bypassPermission: true }, 60_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const agentId: string = created.agent.id
  await until('the agent to bind its conversation', async () => (await row(client, agentId))?.sessionId || null, 45_000, 500)
  return agentId
}

const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId

/** ⌘K's pick for a typed task: `route_task` answers as `route_result`, under the asker's request id. */
async function routeTask(client: LocalClient, text: string): Promise<Record<string, any>> {
  const requestId = randomUUID()
  const answered = client.next((frame) => frame.type === 'route_result' && frame.payload?.requestId === requestId, 30_000, 'route_result')
  client.send('route_task', { requestId, text })
  return (await answered).payload as Record<string, any>
}

const routeSend = (client: LocalClient, agentId: string, text: string) =>
  client.request('route_send', { agentId, text }, 30_000)

const notWorking = (client: LocalClient, agentId: string) =>
  until('the agent to read as not working', async () => {
    const agent = await row(client, agentId)
    return agent && agent.activity?.state !== 'working' ? agent : null
  }, 30_000, 250)

/** Both machines up, an agent on B, A's dial plugged in, and A's fleet listing that agent. */
async function linked(fleet: Fleet, engine = 'claude'): Promise<{ onA: LocalClient; onB: LocalClient; agentId: string }> {
  const { a, b, backend, dial } = fleet
  await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
  const onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
  const onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
  const agentId = await boundAgent(b.daemon, onB, 'lives-on-b', engine)
  // The dial on A is what opens A's lane to the other machines: a daemon holds it on a dial's behalf.
  await dial!.greet()
  await until('A to list the agent on B', async () => (await routeTask(onA, 'anything')).agentId === agentId || null, 60_000, 1_000)
  return { onA, onB, agentId }
}

describe('two machines in one fleet', () => {
  let fleet: Fleet | undefined
  afterEach(async () => { await fleet?.close(); fleet = undefined })

  const fresh = async (options: Parameters<typeof startFleet>[0] = {}): Promise<Fleet> => {
    const f = await startFleet(options)
    fleet = f
    onTestFailed(() => {
      for (const [name, machine] of [['A', f.a], ['B', f.b]] as const) {
        console.log(`---- daemon ${name} log\n${machine.daemon.log().split('\n').slice(-120).join('\n')}`)
      }
      console.log(`---- fake backend saw\n${f.backend.seen.slice(-60).join('\n')}`)
      console.log(`---- the dial heard\n${f.dial?.messages.map((m) => m.t).join(' ') ?? '(no dial)'}`)
    })
    return f
  }

  it('⌘K on A picks the agent on B, and its send is the turn B runs', async () => {
    const f = await fresh({ dialOnA: true })
    const { a, b, backend } = f
    const { onA, onB, agentId } = await linked(f)
    expect(backend.devicesOpen()).toBe(1)
    // Through an end-to-end encrypted session with B, which the relay could not read.
    expect(a.daemon.log()).toContain(`[device] device: e2e session ready ${b.machineId}`)
    // A has no agent of its own: the one agent ⌘K can weigh is B's, on B's machine id.
    const picked = await routeTask(onA, 'fix the parser')
    expect(picked).toMatchObject({ agentId, machineId: b.machineId, weighed: 1, machines: 1 })
    expect(picked.candidates[0]).toMatchObject({ agentId, machineId: b.machineId, machine: 'machine-b' })

    const started = onB.next(isTurn('turn_started', agentId), 30_000, 'turn_started on B')
    const ended = onB.next(isTurn('turn_ended', agentId), 30_000, 'turn_ended on B')
    expect(await routeSend(onA, agentId, 'sent from machine a')).toMatchObject({ ok: true })
    expect((await started).payload?.userMessage).toBe('sent from machine a')
    await ended
    // Sealed by A's gateway, which holds A's identity: the relay never read the turn.
    expect(backend.deviceSent.some((frame) => frame.machineId === b.machineId && (frame.payload as Record<string, unknown> | undefined)?.__e2e)).toBe(true)
    expect(JSON.stringify(backend.deviceSent)).not.toContain('sent from machine a')
    // Nothing tried to reach anywhere but the fake backend, and both daemons are the cores they started as.
    for (const machine of [a, b]) {
      expect(machine.daemon.log()).not.toMatch(/getaddrinfo|ENOTFOUND|autonomous\.ai/)
      expect(machine.daemon.coresStarted()).toBe(1)
    }
    onA.close()
    onB.close()
  })

  it('the dial on A stops a turn, answers a question and forks an agent, each on B', async () => {
    const f = await fresh({ dialOnA: true })
    const { b } = f
    const dial = f.dial!
    const { onA, onB, agentId } = await linked(f)

    // Stop: a turn held open on B ends when the dial on A says stop.
    const started = onB.next(isTurn('turn_started', agentId), 30_000, 'turn_started on B')
    expect(await routeSend(onA, agentId, '!hold')).toMatchObject({ ok: true })
    await started
    await until('the agent on B to read as working', async () => (await row(onB, agentId))?.activity?.state === 'working' || null, 15_000, 250)
    dial.send({ t: 'turn.stop', agentId })
    await notWorking(onB, agentId)

    // Answer: B's agent asks; the question reaches the dial on A, and the dial's answer is the one B's agent gets.
    const asked = onB.next((frame) => frame.type === 'commander_question' && frame.agentId === agentId, 30_000, 'commander_question on B')
    const since = dial.messages.length
    expect(await routeSend(onA, agentId, '!ask')).toMatchObject({ ok: true })
    const question = await asked
    const shaped = question.payload?.questions?.[0]
    expect(shaped?.options).toEqual(expect.arrayContaining(['Tea', 'Coffee']))
    await dial.next((m) => m.t === 'question' && m.agentId === agentId, 30_000, 'the question from B', since)
    const ended = onB.next(isTurn('turn_ended', agentId), 45_000, 'turn_ended on B')
    dial.send({ t: 'answer', agentId, requestId: payloadOf(question).requestId, answers: { [shaped.q]: 'Coffee' } })
    await ended
    const pane = String((await row(onB, agentId))?.tmuxPane)
    expect(await b.daemon.capture(pane)).toContain('you chose Coffee')

    // Fork: the dial forks B's agent on B, and the window on A is told where the fork is.
    const forked = onA.next((frame) => frame.type === 'dial_forked' && frame.payload?.sourceAgentId === agentId, 60_000, 'dial_forked on A')
    dial.send({ t: 'agent.fork', agentId })
    const fork = (await forked).payload as { machineId: string; agentId: string }
    expect(fork.machineId).toBe(b.machineId)
    expect(fork.agentId).not.toBe(agentId)
    await until('the fork to be an agent on B', async () => (await row(onB, fork.agentId)) ?? null, 30_000, 500)
    onA.close()
    onB.close()
  })

  it.each(['delivered', 'lost'] as const)('remote Codex Fork recovers once after a post-rc hold with the reply %s', async reply => {
    const f = await fresh({ dialOnA: true, envB: { SHELL: '/bin/bash' } })
    const { a, b, backend } = f
    const dial = f.dial!
    const { onA, onB, agentId } = await linked(f, 'codex')
    const d = b.daemon
    await onB.turn(agentId, 'private fork source')
    const source = (await row(onB, agentId))!
    const before = launchesOf(d).length

    // Only the new pane reads this change after preparation. Native probes have no TMUX_PANE.
    const config = join(d.engineConfig.codexHome, 'config.toml'), trigger = join(d.root, 'change-once')
    await until('the private Codex config to exist', () => existsSync(config), 10_000)
    writeFileSync(trigger, '')
    writeFileSync(join(d.env.HOME!, '.bashrc'), `if [ -n "$TMUX_PANE" ] && [ -f ${shellSingleQuote(trigger)} ]; then printf '\\n# changed by private pane fixture\\n' >> ${shellSingleQuote(config)}; /bin/rm ${shellSingleQuote(trigger)}; fi\n`)

    const isFork = (frame: Frame) => frame.type === 'dial_forked' && frame.payload?.sourceAgentId === agentId
    const since = dial.messages.length
    const sent = backend.deviceSent.length
    // Hold B's replies past the test's deadline. The request still goes down to B.
    if (reply === 'lost') backend.slowUp.set(b.machineId, 300_000)
    dial.send({ t: 'agent.fork', agentId })
    if (reply === 'lost') {
      const toast = await dial.next(m => m.t === 'toast', 30_000, 'the lost Fork reply', since)
      expect(toast.text).toBe('Could not fork. Try again.')
      expect(a.daemon.log()).toContain('device: agent_fork timed out')
    } else {
      await onA.next(isFork, 60_000, 'dial_forked on A')
    }
    const children = async () => {
      const { agents } = await onB.request('agents_list', { includeStopped: true })
      return agents.filter((agent: any) => agent.forkedFrom?.agentId === agentId)
    }
    const child = await until('the fork on B to settle', async () => {
      const [agent] = await children()
      return agent?.launch?.state === 'failed' || (agent?.launch?.state === 'ready' && agent.sessionId) ? agent : null
    }, 60_000)
    expect(existsSync(trigger)).toBe(false)
    const requests = backend.deviceSent.slice(sent).filter(frame => frame.type === 'agent_fork')
    expect(requests).toHaveLength(1)
    expect(requests[0].machineId).toBe(b.machineId)
    expect(dial.messages.slice(since).filter(m => m.t === 'toast')).toHaveLength(reply === 'lost' ? 1 : 0)
    expect(await children()).toHaveLength(1)
    const opened = onA.frames.filter(isFork).map(frame => frame.payload)
    expect(opened).toEqual(reply === 'lost' ? [] : [{ machineId: b.machineId, agentId: child.id, sourceAgentId: agentId }])
    expect(child.launch).toEqual({ state: 'ready' })
    expect(d.log()).toContain(`[launch] ${child.id.slice(0, 8)} starting → held`)
    expect(child.sessionId).not.toBe(source.sessionId)
    const dispatched = launchesOf(d).slice(before)
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0].engine).toBe('codex')
    expect(dispatched[0].args).toEqual(expect.arrayContaining(['fork', source.sessionId]))
    onA.close()
    onB.close()
  })

  // With no window on B, the dial on A counts as somebody there for B's core, which reads the pane on and closes the
  // question. B's next turn is held open, so no end of it closes the question.
  it('a question that left B\'s pane goes from the dial on A within seconds, with no window on B (#5687)', async () => {
    const f = await fresh({ dialOnA: true })
    const { b } = f
    const dial = f.dial!
    const { onA, onB, agentId } = await linked(f)
    const pane = String((await row(onB, agentId))?.tmuxPane)
    const unwatched = b.daemon.log().length
    onB.close()

    const since = dial.messages.length
    expect(await routeSend(onA, agentId, '!ask')).toMatchObject({ ok: true })
    const question = await dial.next((m) => m.t === 'question' && m.agentId === agentId, 30_000, 'the question from B', since)

    // Left in B's own terminal, whose next turn then starts there and stays open.
    const left = Date.now()
    await b.daemon.tmux.run('send-keys', '-t', pane, 'Escape')
    await until('the question to leave B\'s pane', async () =>
      (await b.daemon.capture(pane)).includes('(question cancelled)') || null, 10_000, 50)
    await b.daemon.tmux.run('send-keys', '-t', pane, '-l', '!hold')
    await b.daemon.tmux.run('send-keys', '-t', pane, 'Enter')
    const closed = await dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === question.id, 10_000,
      'the close of B\'s question', since)
    const took = dial.arrivedAt[dial.messages.indexOf(closed)] - left
    console.log(`[fleet e2e] question left B's pane → closed on A's dial: ${took} ms`)
    expect(b.daemon.log().slice(unwatched)).not.toContain('watcher paused · no device')

    // That turn is open still, as a window that comes now reads; the dial stops it.
    const window = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    await until('B\'s next turn to be open', async () =>
      (await row(window, agentId))?.activity?.state === 'working' || null, 15_000, 250)
    dial.send({ t: 'turn.stop', agentId })
    await notWorking(window, agentId)
    window.close()
    onA.close()
  })

  it('B going away is refused, not lost, and B coming back is used again', async () => {
    const f = await fresh({ dialOnA: true })
    const { a, b, backend } = f
    const { onA, onB, agentId } = await linked(f)
    onB.close()
    // B's daemon dies. The backend still lists B as running, as the real one does until B's presence
    // runs out, so A goes on asking B for its agents — and those requests never come back.
    await b.daemon.kill()
    await until('B to be gone from the backend', () => !backend.nodeUp(b.machineId), 15_000)
    const refused = await until('A to refuse a turn for B', async () => {
      const sent = await routeSend(onA, agentId, 'while machine b is away')
      return sent.ok === false ? sent : null
    }, 45_000, 500)
    expect(refused).toMatchObject({ ok: false, machine: 'machine-b', reason: 'the last request to it did not come back' })
    expect(a.daemon.log()).toContain(`cable: refused a turn for ${agentId.slice(0, 8)} — ${b.machineId.slice(0, 8)} last failed`)

    // B comes back with its agent, which lived on in its terminal. A asks again, opens a new session with
    // the new process, lists the agent again, and delivers to it.
    await b.daemon.start()
    const again = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    await until('the agent on B to be back', async () => (await row(again, agentId))?.sessionId || null, 45_000, 500)
    const delivered = await until('A to deliver to B again', async () => {
      if ((await routeTask(onA, 'anything')).agentId !== agentId) return null
      const started = again.next(isTurn('turn_started', agentId), 10_000, 'turn_started on B')
      const sent = await routeSend(onA, agentId, 'machine b is back')
      if (!sent.ok) { started.catch(() => {}); return null }
      return (await started.catch(() => null))?.payload?.userMessage === 'machine b is back' ? sent : null
    }, 120_000, 1_000)
    expect(delivered).toMatchObject({ ok: true })
    again.close()
    onA.close()
  })

  // Diego, 10-30: a slow but working Mac was treated as dead. Its replies came 5 to 25 s after the 15 s every request
  // waited, two timeouts threw its session away, its agents left the carousel and turns to them were refused.
  it('B slow to answer stays on A\'s carousel with its session, and its turns go through', async () => {
    const f = await fresh({ dialOnA: true })
    const { a, b, backend } = f
    const { onA, onB, agentId } = await linked(f)
    const sessions = () => a.daemon.log().split(`[device] device: e2e session ready ${b.machineId}`).length - 1
    const before = sessions()
    // From here B answers 20 s late: past the 15 s a request used to wait, inside the 45 s an agent list waits now.
    backend.slowUp.set(b.machineId, 20_000)
    await new Promise((resolve) => setTimeout(resolve, 75_000))
    const log = a.daemon.log()
    expect(log).not.toContain('in a row — dropped its E2EE session')
    expect(log).not.toContain('dropped off the carousel')
    expect(sessions()).toBe(before)
    // Still on the carousel, still reachable: ⌘K picks it, and the turn reaches B.
    expect((await routeTask(onA, 'fix the parser')).agentId).toBe(agentId)
    const started = onB.next(isTurn('turn_started', agentId), 30_000, 'turn_started on B')
    expect(await routeSend(onA, agentId, 'to a slow machine b')).toMatchObject({ ok: true })
    expect((await started).payload?.userMessage).toBe('to a slow machine b')
    onA.close()
    onB.close()
  }, 300_000)

  /** The test below's time, and how long it holds what B sends A while it cuts B off: past its end, so nothing held
   *  comes back during it. */
  const ANSWER_AGAIN_MS = 300_000
  it('the dial\'s routing failing at the port leaves the dial serving A, refusing B by name, and ⌘K both', async () => {
    const f = await fresh({ dialOnA: true, envA: { HARNESSD_TEST_FAULTS: 'fleet.sendTurn' } })
    const { a, b, backend } = f
    const dial = f.dial!
    const { onA, onB, agentId } = await linked(f)
    // The dial's words to B's agent fail at the port, every run: A's core never holds that agent, so the devices have
    // no pane to deliver them to (cable/paneDelivery.ts `paneAgent`) and ask the fleet's sendTurn. A's agent is no such
    // target: since #5497 the dial's words to one running in its pane go by the pane delivery, which never asks it.
    // The fallback is the host's own router, which never listed B's agent and has no lane: it refuses it by name and
    // the dial is told, where it took it for this computer's and A's core dropped the words while the dial heard
    // nothing (#5598). B never runs them, so ⌘K's turn below is B's first.
    const toldAt = dial.messages.length
    dial.send({ t: 'turn.send', agentId, text: 'from the dial on a to b' })
    const failed = '[devices] fleet.sendTurn failed · Error'
    await until('the dial\'s routing to fail at the port', () => a.daemon.log().includes(failed) || null)
    const toast = await dial.next((m) => m.t === 'toast', 30_000, 'the refusal toast', toldAt)
    expect(toast.text).toMatch(/^Not sent: .+ did not answer\.$/)
    const refusal = `cable: refused a turn for ${agentId.slice(0, 8)} — no machine`
    await until('A to log the refusal', () => a.daemon.log().includes(refusal) || null, 10_000)
    // And the dial still serves this computer: its words to its own agent go by the pane delivery, which never asks
    // the fleet's sendTurn, and its turn runs.
    const onlyA = await boundAgent(a.daemon, onA, 'on-a')
    // As a person talks to an agent the dial shows: boundAgent's wait has its engine running, and its row on the ring
    // says the devices' view lists it in its pane: what their pane delivery asks (cable/paneDelivery.ts `paneAgent`).
    await dial.next((m) => m.t === 'agent' && m.id === onlyA, 30_000, 'A\'s agent on the dial\'s ring')
    const started = onA.next(isTurn('turn_started', onlyA), 30_000, 'turn_started on A')
    dial.send({ t: 'turn.send', agentId: onlyA, text: 'from the dial on a' })
    expect((await started).payload?.userMessage).toBe('from the dial on a')
    // ⌘K's own send is another member, and B is still reached through it.
    const startedB = onB.next(isTurn('turn_started', agentId), 30_000, 'turn_started on B')
    expect(await routeSend(onA, agentId, 'cmd-k still reaches b')).toMatchObject({ ok: true })
    expect((await startedB).payload?.userMessage).toBe('cmd-k still reaches b')
    expect(b.daemon.coresStarted()).toBe(1)
    await notWorking(onB, agentId)

    // B's agent asks; A's dial answers while A cannot reach B. Refused before anything is sent, so it is no answer: B's
    // question stays open and the dial's stays unanswered (#5598). B stops answering A, its words held as a slow
    // machine's are, but its daemon lives on: a restarted one asks the open question again under an id of its own
    // reading, and only the same question, under the same token, shows that an answer refused before it was sent can
    // be given again.
    const pane = String((await row(onB, agentId))?.tmuxPane)
    // The dial's question read and answer, each heard back under its own request id.
    const read = async (requestId: string, ms = 30_000) => {
      const since = dial.messages.length
      dial.send({ t: 'question.read', agentId, requestId })
      return dial.next((m) => m.t === 'question.state' && m.requestId === requestId, ms, 'the question read', since)
    }
    const coffee = (state: Record<string, any>) => [1 << state.questions[0].options.indexOf('Coffee')]
    const press = async (requestId: string, state: Record<string, any>, ms = 30_000) => {
      const since = dial.messages.length
      dial.send({ t: 'answer.reviewed', agentId, requestId, token: state.token, choices: coffee(state) })
      return dial.next((m) => m.t === 'answer.receipt' && m.requestId === requestId, ms, 'the receipt', since)
    }
    const asked = dial.messages.length
    const askedOnB = onB.next((frame) => frame.type === 'commander_question' && frame.agentId === agentId, 30_000,
      'the question on B')
    expect(await routeSend(onA, agentId, '!ask')).toMatchObject({ ok: true })
    await dial.next((m) => m.t === 'question' && m.agentId === agentId, 30_000, 'the question from B', asked)
    // Awaited now, while its timer runs: left for the long waits below, a failure there would reject it unhandled.
    const onBQuestion = payloadOf(await askedOnB).requestId
    const open = await read('read-1')
    expect(open).toMatchObject({ ok: true, submitted: false })
    // Nothing B sends reaches A from here until the cut is lifted: held past this test's own time, so none of it comes
    // back later in it. What goes down to B still does, so a refusal is all that keeps the answer off B.
    const listsLost = () => a.daemon.log().split('device: agents_list timed out').length
    const lost = listsLost()
    backend.slowUp.set(b.machineId, ANSWER_AGAIN_MS)
    // A's next list to B does not come back: what refuses a turn for a machine whose last request did not come back
    // refuses an answer for it too. Waited on in A's log, as a turn sent to find out would reach B.
    await until('a list from A to B not to come back', () => listsLost() > lost || null, 60_000, 500)
    const refused = await press('send-1', open)
    expect(refused).toMatchObject({ ok: false, error: 'That machine is unavailable. Check its connection.' })
    expect(refused).not.toHaveProperty('unsent')
    const answerRefused = `cable: refused an answer for ${agentId.slice(0, 8)} — `
    await until('A to log the answer\'s refusal', () => a.daemon.log().includes(answerRefused) || null, 10_000)
    expect(await read('read-2')).toMatchObject({ ok: true, id: open.id, token: open.token, submitted: false })
    expect(await b.daemon.capture(pane)).not.toContain('you chose')
    // And B's own side, read there: a window that attaches to B now is told its agent's question is still open.
    const window = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    try {
      const stillOpen = await window.waitFor((frame) => frame.type === 'commander_questions_open', 10_000,
        'B\'s open questions')
      expect(stillOpen.payload?.requestIds).toContain(onBQuestion)
    } finally { window.close() }

    // B answers again. The dial answers the same question again, and this time it lands. A press made before A has heard
    // B again is refused as above, and is no answer.
    backend.slowUp.delete(b.machineId)
    let presses = 0
    const answered = await until('the dial on A to answer B\'s question again', async () => {
      const n = ++presses
      const state = await read(`read-back-${n}`, 15_000)
      if (!state.ok) return null
      const receipt = await press(`send-back-${n}`, state, 15_000)
      return receipt.ok ? state : null
    }, 120_000, 1_000)
    // The question the refused press was for: A's inbox kept its entry and its token, so only the inbox letting go of
    // the refusal lets it land.
    expect(answered).toMatchObject({ id: open.id, token: open.token })
    const landed = async () => (await b.daemon.capture(pane)).includes('you chose Coffee') || null
    await until('the answer to land on B', landed, 45_000, 500)
    onA.close()
    onB.close()
  }, ANSWER_AGAIN_MS)

  it('A\'s fleet service failing costs A its routing to B and nothing else', async () => {
    for (const [faults, reason] of [['fleet', 'no agent list yet'], ['fleet.routeTask,fleet.routeSend', 'the fleet service is unavailable']]) {
      const f = await startFleet({ dialOnA: true, envA: { HARNESSD_TEST_FAULTS: faults } })
      fleet = f
      onTestFailed(() => { console.log(`---- daemon A log (${faults})\n${f.a.daemon.log().split('\n').slice(-80).join('\n')}`) })
      const { a, b, backend } = f
      const dial = f.dial!
      await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
      const onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
      const onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
      const onlyB = await boundAgent(b.daemon, onB, 'on-b')
      await dial.greet()
      // ⌘K on A says it cannot route, and sends nothing.
      expect(await routeTask(onA, 'anything')).toMatchObject({ agentId: '', reason, candidates: [] })
      expect(await routeSend(onA, onlyB, 'not delivered')).toMatchObject({ ok: false, machine: '', reason })
      // Everything else on A goes on: its own agents' turns, its link to the backend, its dial.
      const onlyA = await boundAgent(a.daemon, onA, 'on-a')
      const started = onA.next(isTurn('turn_started', onlyA), 30_000, 'turn_started on A')
      const ended = onA.next(isTurn('turn_ended', onlyA), 30_000, 'turn_ended on A')
      dial.send({ t: 'turn.send', agentId: onlyA, text: 'from the dial on a' })
      expect((await started).payload?.userMessage).toBe('from the dial on a')
      await ended
      expect(backend.nodeUp(a.machineId)).toBe(true)
      // And B is untouched.
      const startedB = onB.next(isTurn('turn_started', onlyB), 30_000, 'turn_started on B')
      onB.send('message', { agentId: onlyB, content: 'b runs on' })
      expect((await startedB).payload?.userMessage).toBe('b runs on')
      expect(a.daemon.log()).toContain(faults === 'fleet' ? '[devices] fleet did not start · Error' : '[devices] fleet.routeSend failed · Error')
      expect(a.daemon.coresStarted()).toBe(1)
      onA.close()
      onB.close()
      await f.close()
      fleet = undefined
    }
  })
})
