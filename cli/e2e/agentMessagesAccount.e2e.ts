/**
 * Agent Messages across the whole account (docs/plans/2026-12-10-account-agent-messages-design.md), on real daemons: two
 * machines of one account linked over the fake relay (harness/fleet.ts), Agent Messages on, and two tabs of the
 * account's own, with no leader (docs/plans/2026-12-11-remove-tab-leader-design.md): `app` on A (`lead` and `other`)
 * and `web` on B (`builder`, and `pm`: the PM's case). No harness shares a tab with one on the other computer, so each
 * thing here crosses both a computer and a tab. Every harness is named `Name-xxxx` (its title and the first 4 characters
 * of its id) in `harness send`, `show` and `keys`, and in a message's header. The fake engines draw the dialogs the CLIs
 * draw and take digits as they do (harness/fakeEngine.mjs). Any harness of the account presses keys in any other, a PM
 * too: joining.md's rule, not the product, keeps harnesses out of the PM's tab. A refused key command presses nothing:
 * the target's composer stays empty.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

/** `harness <args>` from [pane], as an agent's shell tool runs it. */
function harness(d: IsolatedDaemon, pane: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: pane }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => done({ code: code ?? -1, out, err }))
  })
}

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)
async function create(d: IsolatedDaemon, client: LocalClient, folder: string): Promise<Record<string, any>> {
  const cwd = join(d.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name: folder }, 90_000)
  expect(created.error, `${folder}: ${JSON.stringify(created)}`).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}
const kept = (d: IsolatedDaemon) => until('Agent Messages on for the account', () => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentMessages === true || null } catch { return null }
}, 30_000, 200)
const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
const history = async (client: LocalClient) =>
  (await client.request<{ messages?: Array<Record<string, any>> }>('agent_messages', { action: 'history' }, 30_000)).messages ?? []

describe('Agent Messages across two computers and two tabs of one account, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  /** The Desktop's case (#5299): a window on A selected onto B, on the relay entry A's messages service reaches B by. */
  let watchingB: LocalClient
  let lead: Record<string, any>, other: Record<string, any>, builder: Record<string, any>, pm: Record<string, any>
  /** Every harness's one name, as an agent reads it. */
  const name = (agent: Record<string, any>, title: string) => `${title}-${String(agent.id).slice(0, 4)}`
  let leadName: string, otherName: string, builderName: string, pmName: string

  beforeAll(async () => {
    fleet = await startFleet({ envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' } })
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    backend.setExperiment('agent_messages', true)
    await Promise.all([kept(a.daemon), kept(b.daemon)])
    onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    watchingB = await LocalClient.connect(a.daemon, { machineId: b.machineId })
    lead = await create(a.daemon, onA, 'lead')
    other = await create(a.daemon, onA, 'other')
    builder = await create(b.daemon, onB, 'builder')
    pm = await create(b.daemon, onB, 'pm')
    leadName = name(lead, 'lead'); otherName = name(other, 'other'); builderName = name(builder, 'builder'); pmName = name(pm, 'pm')
    const pane = (machineId: string, agent: Record<string, any>) => ({ machineId, agentId: agent.id })
    backend.agentMessages = { revision: 1, machines: [{ machineId: a.machineId, name: a.name }, { machineId: b.machineId, name: b.name }],
      tabs: [
        { id: 'app', name: 'app', panes: [pane(a.machineId, lead), pane(a.machineId, other)] },
        { id: 'web', name: 'web', panes: [pane(b.machineId, builder), pane(b.machineId, pm)] },
      ] }
    // Each computer has learned the other's names: B's harnesses by their names on A, A's on B.
    for (const [client, me, want] of [[onA, lead, builderName], [onB, pm, leadName]] as const) {
      await until(`${me === lead ? 'A' : 'B'} to name the other computer's harnesses`, async () => {
        const answer = await client.request('agent_messages', { action: 'send', pane: me.tmuxPane }, 40_000)
        if (String(answer.roster ?? '').includes(want)) return answer
        // Thrown, so a timeout says what the roster named instead.
        throw new Error(JSON.stringify(answer))
      }, 60_000, 1_000)
    }
  }, 300_000)
  afterAll(async () => {
    onA?.close(); onB?.close(); watchingB?.close()
    await fleet?.close()
  })
  beforeEach(() => onTestFailed(() => {
    for (const [label, machine] of [['A', fleet?.a], ['B', fleet?.b]] as const) {
      if (machine) console.log(`---- ${label}'s daemon log\n${machine.daemon.log().split('\n').slice(-150).join('\n')}`)
    }
  }))

  const onMachine = (agent: Record<string, any>) => (agent === builder || agent === pm ? fleet.b.daemon : fleet.a.daemon)
  const run = (from: Record<string, any>, ...args: string[]) => harness(onMachine(from), String(from.tmuxPane), args)

  it('harness send alone lists both tabs, its own first', async () => {
    const listed = await run(lead, 'send')
    expect(listed.code, listed.err).toBe(0)
    expect(listed.out).toContain(`Agent Messages are on in your account. Teammates in tab "app":\n  ${otherName}  `)
    expect(listed.out).toContain('2 more in other tabs: `harness send` lists them.')
    expect(listed.out).toContain(['Every harness of your account, by tab (yours first):',
      `  "app" (yours): ${otherName}`, `  "web": ${builderName}, ${pmName}`].join('\n'))
  })

  it.each([
    ['A\'s lead to B\'s builder', () => ({ from: lead, fromName: leadName, to: builder, toName: builderName, fromTab: 'app', toTab: 'web',
      sender: onA, receiver: onB, machine: fleet.a.name })],
    ['B\'s pm to A\'s lead', () => ({ from: pm, fromName: pmName, to: lead, toName: leadName, fromTab: 'web', toTab: 'app',
      sender: onB, receiver: onA, machine: fleet.b.name })],
  ])('a message across tabs and computers, %s, is delivered once and logged under both ends\' tabs', async (_way, ends) => {
    const { from, fromName, to, toName, fromTab, toTab, sender, receiver, machine } = ends()
    const text = `From ${fromTab} to ${toTab}: the review is in.`
    const watched = watchingB.frames.length
    const started = receiver.next((frame) => isTurn('turn_started', to.id)(frame) && String(frame.payload?.userMessage ?? '').includes(text),
      60_000, 'the message to start its turn')
    const ended = started.then(() => receiver.next(isTurn('turn_ended', to.id), 60_000, 'the message\'s turn to end'))
    const sent = await run(from, 'send', toName, text)
    expect(sent.code, sent.out + sent.err).toBe(0)
    const id = /^(\S+) → /.exec(sent.out)?.[1]
    expect(sent.out, sent.err).toMatch(new RegExp(`^\\S+ → ${toName}: `))
    // Headed by the sender's one name, its computer and the tab it came from: the recipient's note does not list it.
    const userMessage = String((await started).payload?.userMessage)
    expect(userMessage).toContain(`from ${fromName} · Claude Code · ${machine} · from tab "${fromTab}"]`)
    await ended
    const delivered = await until('the sender\'s log to say delivered', async () => {
      const entry = (await history(sender)).find((m) => m.id === id)
      return entry?.statuses?.[0]?.state === 'delivered' ? entry : null
    }, 60_000, 500)
    expect(receiver.frames.filter((frame) => isTurn('turn_started', to.id)(frame) && String(frame.payload?.userMessage ?? '').includes(text))).toHaveLength(1)
    // Under the sender's tab on the sender's computer, marked to the other; under the recipient's on its own, marked from.
    expect((await history(sender)).filter((m) => m.id === id)).toEqual([expect.objectContaining({ tabId: fromTab, otherTabs: { way: 'to', tabIds: [toTab] } })])
    expect(delivered.statuses).toEqual([expect.objectContaining({ agentId: to.id, state: 'delivered' })])
    expect((await history(receiver)).filter((m) => m.id === id)).toEqual([expect.objectContaining({ tabId: toTab, otherTabs: { way: 'from', tabIds: [fromTab] } })])
    // What A's messages service sends B (A→B its who and deliver, B→A its status push) is answered down the entry the
    // window watching B shares: that window reads none of those answers, and its own still come (#5299).
    expect(watchingB.frames.slice(watched).filter((frame) => frame.type === 'agent_messages_result')).toEqual([])
    const listed = await watchingB.request<{ agents: Array<{ id: string }> }>('agents_list', {}, 30_000)
    expect(listed.agents.map((agent) => agent.id)).toContain(builder.id)
  })

  it.each([
    ['on the sender\'s computer', () => ({ to: other, toName: otherName, receiver: onA })],
    ['on the other computer', () => ({ to: builder, toName: builderName, receiver: onB })],
  ])('harness send names a receiver %s whose last turn failed, and why, but not one whose last turn ended well or was stopped (#6228)', async (_where, ends) => {
    const { to, toName, receiver } = ends()
    /** What `harness send` adds of the receiver to what became of a message from the lead, once the message's turn is over. */
    const saidOf = async (text: string) => {
      const since = receiver.frames.length
      const sent = await run(lead, 'send', toName, text)
      expect(sent.code, sent.out + sent.err).toBe(0)
      // On a busy machine it may still wait to be typed as `send` answers.
      const [line, said] = sent.out.split('\n')[0].split(/(?= · its last turn)/)
      expect(line).toMatch(new RegExp(`^\\S+ → ${toName}: (delivered|queued)`))
      const started = await receiver.waitFor((frame) => isTurn('turn_started', to.id)(frame) && String(frame.payload?.userMessage ?? '').includes(text),
        60_000, 'the message to start its turn', since)
      await receiver.waitFor(isTurn('turn_ended', to.id), 60_000, 'the message\'s turn to end', receiver.frames.indexOf(started) + 1)
      return said
    }
    expect((await receiver.turn(to.id, '!fail login')).payload?.error).toBe(true)
    const listed = await run(lead, 'ps', '--machines')
    expect(listed.out, listed.err).toMatch(new RegExp(`^${toName.slice(0, -5)} +Claude Code +failed `, 'm'))
    expect(await saidOf('Is the login back?')).toBe(' · its last turn failed: signed out, run /login')
    expect(await saidOf('And now?')).toBeUndefined()
    // An overloaded API, whose row here has no code of Claude Code's: no reason is said.
    await receiver.turn(to.id, '!fail')
    expect(await saidOf('Try again.')).toBe(' · its last turn failed')
    const held = receiver.next(isTurn('turn_started', to.id), 45_000, 'the held turn')
    receiver.send('message', { agentId: to.id, content: '!hold' })
    await held
    // A stop sends no turn_ended (core/turns/cancel.ts): the row says it.
    receiver.send('cancel', { agentId: to.id })
    await until('the held turn to be stopped', async () => (await row(receiver, to.id))?.activity?.state !== 'working' || null, 15_000, 100)
    expect(await saidOf('Go on with this.')).toBeUndefined()
  })

  it('show by name reads the builder on the other computer', async () => {
    const shown = await run(lead, 'show', builderName)
    expect(shown.code, shown.out + shown.err).toBe(0)
    expect(shown.out).toMatch(new RegExp(`^builder on ${fleet.b.name}: `))
  })

  it.each([
    ['other into builder', () => ({ from: other, to: builder, toName: builderName, command: 'echo keyed by other' })],
    // The product no longer refuses the PM's tab: joining.md's rule keeps harnesses out of it.
    ['lead into pm', () => ({ from: lead, to: pm, toName: pmName, command: 'echo keyed by lead' })],
  ])('any harness presses a digit into one in another tab on another computer: %s', async (_way, ends) => {
    const { from, to, toName, command } = ends()
    const asked = onB.next((frame) => frame.type === 'commander_question' && frame.agentId === to.id, 30_000, 'the dialog')
    onB.send('message', { agentId: to.id, content: `!permit ${command}` })
    await asked
    const ended = onB.next(isTurn('turn_ended', to.id), 45_000, 'the turn to end')
    const sent = await run(from, 'keys', toName, '1')
    expect(sent, JSON.stringify(sent)).toMatchObject({ code: 0, out: 'sent\n' })
    await ended
    expect(await fleet.b.daemon.capture(to.tmuxPane)).toContain(`ran ${command}`)
  })

  it('refusals press nothing', async () => {
    // The row a digit or a word would change: the composer, empty while it waits. The rest of the screen is the
    // harness's to redraw.
    const composer = async (agent: Record<string, any>) => (await fleet.b.daemon.capture(agent.tmuxPane)).split('\n').find((line) => line.includes('❯')) ?? ''
    // Its dim example, after a no-break space as Claude Code draws it.
    const empty = /❯\sTry "/
    for (const agent of [builder, pm]) await until('the composer to be empty', async () => empty.test(await composer(agent)) || null, 15_000, 250)
    const refused = async (from: Record<string, any>, args: string[], line: string) => {
      const answer = await run(from, 'keys', ...args)
      expect(answer.code, JSON.stringify(answer)).toBe(1)
      expect(answer.err.trim()).toBe(line)
      for (const agent of [builder, pm]) expect(await composer(agent)).toMatch(empty)
    }
    await refused(lead, [builderName, 'C-c'], 'C-c is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9.')
  })
})
