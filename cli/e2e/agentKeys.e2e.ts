/**
 * `harness keys` across two of the person's computers (docs/plans/2026-12-08-leader-sends-keys-design.md), on real
 * daemons: two machines of one account linked over the fake relay (harness/fleet.ts), Agent Messages on, one tab of
 * the account's own. Any harness of the account presses keys in a builder's pane on B, through B's own Agent Messages,
 * which checks the sender is the account's from its own directory, then B's key door (`agent_keys`); no tab has a
 * leader (docs/plans/2026-12-11-remove-tab-leader-design.md). The fake engines draw the dialogs the CLIs draw and take
 * digits and Esc as they do (harness/fakeEngine.mjs). Refused commands press nothing: none reaches the builder's key
 * door, and its composer stays empty; C-c is one of them (docs/plans/2026-12-10-account-agent-messages-design.md).
 * Across tabs: agentMessagesAccount.e2e.ts.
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

describe('harness keys across two of the person\'s computers, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  let lead: Record<string, any>, other: Record<string, any>, builder: Record<string, any>

  beforeAll(async () => {
    fleet = await startFleet({ envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' } })
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    backend.setExperiment('agent_messages', true)
    await Promise.all([kept(a.daemon), kept(b.daemon)])
    onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    lead = await create(a.daemon, onA, 'lead')
    other = await create(a.daemon, onA, 'other')
    builder = await create(b.daemon, onB, 'builder')
    // One tab of the person's own, with no leader: two harnesses on A, the builder on B.
    backend.agentMessages = { revision: 1, machines: [{ machineId: a.machineId, name: a.name }, { machineId: b.machineId, name: b.name }],
      tabs: [{ id: 'app', name: 'app',
        panes: [{ machineId: a.machineId, agentId: lead.id }, { machineId: a.machineId, agentId: other.id }, { machineId: b.machineId, agentId: builder.id }] }] }
    const roster = await until('lead\'s roster to name the builder', async () => {
      const answer = await onA.request('agent_messages', { action: 'send', pane: lead.tmuxPane }, 40_000)
      if (/^\s*builder\b/m.test(String(answer.roster ?? ''))) return answer
      // Thrown, so a timeout says what the roster named instead.
      throw new Error(JSON.stringify(answer))
    }, 60_000, 1_000)
    expect(roster.roster).toContain('Agent Messages are on in your account. Teammates in tab "app":')
  }, 300_000)
  afterAll(async () => {
    onA?.close(); onB?.close()
    await fleet?.close()
  })
  beforeEach(() => onTestFailed(() => {
    for (const [name, machine] of [['A', fleet?.a], ['B', fleet?.b]] as const) {
      if (machine) console.log(`---- ${name}'s daemon log\n${machine.daemon.log().split('\n').slice(-150).join('\n')}`)
    }
  }))

  const keys = (from: Record<string, any>, ...args: string[]) => harness(fleet.a.daemon, String(from.tmuxPane), ['keys', ...args])
  const asked = () => onB.next((frame) => frame.type === 'commander_question' && frame.agentId === builder.id, 30_000, 'the builder\'s dialog')

  it('a harness on one machine answers a builder\'s permission dialog on the other with a digit', async () => {
    const dialog = asked()
    onB.send('message', { agentId: builder.id, content: '!permit echo keyed' })
    await dialog
    const ended = onB.next(isTurn('turn_ended', builder.id), 45_000, 'the builder\'s turn to end')
    const told = onA.next((frame) => frame.type === 'messages_changed' && Array.isArray(frame.payload?.keys), 30_000, 'A\'s window told of the keys')
    const sent = await keys(lead, 'builder', '1')
    expect(sent, JSON.stringify(sent)).toMatchObject({ code: 0, out: 'sent\n' })
    await ended
    expect(await fleet.b.daemon.capture(builder.tmuxPane)).toContain('ran echo keyed')
    expect((await told).payload).toMatchObject({ tabId: 'app', keys: ['1'],
      from: { machineId: fleet.a.machineId, agentId: lead.id }, to: [{ machineId: fleet.b.machineId, agentId: builder.id, state: 'delivered' }] })
    for (const [machine, client] of [['A', onA], ['B', onB]] as const) {
      const entries = (await history(client)).filter((m) => m.keys)
      expect(entries, machine).toEqual([expect.objectContaining({ tabId: 'app', keys: ['1'],
        statuses: [expect.objectContaining({ agentId: builder.id, state: 'delivered' })] })])
    }
  })

  it('any harness of the account presses keys: a second one on A answers the builder\'s next dialog', async () => {
    const before = new Set([...(await history(onA)), ...(await history(onB))].map((m) => m.id))
    const dialog = asked()
    onB.send('message', { agentId: builder.id, content: '!permit echo by another' })
    await dialog
    const ended = onB.next(isTurn('turn_ended', builder.id), 45_000, 'the builder\'s turn to end')
    // No tab leader: where `other` once got NOT_LEADER, its digit goes in.
    const sent = await keys(other, 'builder', '1')
    expect(sent, JSON.stringify(sent)).toMatchObject({ code: 0, out: 'sent\n' })
    await ended
    expect(await fleet.b.daemon.capture(builder.tmuxPane)).toContain('ran echo by another')
    for (const [machine, client] of [['A', onA], ['B', onB]] as const) {
      const entries = (await history(client)).filter((m) => m.keys && !before.has(m.id))
      expect(entries, machine).toEqual([expect.objectContaining({ tabId: 'app', keys: ['1'],
        from: expect.objectContaining({ agentId: other.id }), statuses: [expect.objectContaining({ agentId: builder.id, state: 'delivered' })] })])
    }
  })

  it('a held message\'s Enter: words in the builder\'s box without their Enter start its turn', async () => {
    const words = 'the review is in, take it'
    await fleet.b.daemon.tmux.run('send-keys', '-t', builder.tmuxPane, '-l', words)
    await until('the words to be drawn', async () => (await fleet.b.daemon.capture(builder.tmuxPane)).includes(words) || null, 15_000, 250)
    const started = onB.next((frame) => isTurn('turn_started', builder.id)(frame) && String(frame.payload?.userMessage ?? '').includes(words), 45_000, 'the held words\' turn')
    const ended = onB.next(isTurn('turn_ended', builder.id), 60_000, 'the held words\' turn to end')
    expect(await keys(lead, 'builder', 'enter')).toMatchObject({ code: 0, out: 'sent\n' })
    await started
    await ended
  })

  it('Esc closes a dialog', async () => {
    const dialog = asked()
    onB.send('message', { agentId: builder.id, content: '!permit echo declined' })
    await dialog
    const declined = onB.next(isTurn('turn_ended', builder.id), 45_000, 'the declined turn to end')
    expect(await keys(lead, 'builder', 'Esc')).toMatchObject({ code: 0, out: 'sent\n' })
    await declined
    expect(await fleet.b.daemon.capture(builder.tmuxPane)).toContain('did not run echo declined')
  })

  it('refusals press nothing', async () => {
    // The row a digit or a word would change: the builder's composer, empty while it waits. The rest of the screen is
    // the builder's to redraw.
    const composer = async () => (await fleet.b.daemon.capture(builder.tmuxPane)).split('\n').find((line) => line.includes('❯')) ?? ''
    // Its dim example, after a no-break space as Claude Code draws it.
    const empty = /❯\sTry "/
    await until('the builder\'s composer to be empty', async () => empty.test(await composer()) || null, 15_000, 250)
    const commands = async (client: LocalClient) => (await history(client)).filter((m) => m.keys)
    const known = async (client: LocalClient) => new Set((await commands(client)).map((m) => m.id))
    const refused = async (from: Record<string, any>, args: string[], line: string | RegExp) => {
      const [onSender, onBuilder] = await Promise.all([known(onA), known(onB)])
      const answer = await keys(from, 'builder', ...args)
      expect(answer.code, JSON.stringify(answer)).toBe(1)
      expect(answer.err.trim()).toMatch(line)
      // Every refusal is made on the sender's computer before any command: nothing is logged on either end.
      expect((await commands(onA)).filter((m) => !onSender.has(m.id))).toEqual([])
      expect((await commands(onB)).filter((m) => !onBuilder.has(m.id))).toEqual([])
      expect(await composer()).toMatch(empty)
    }
    await refused(lead, ['1', '2'], /^One digit per command\.$/)
    await refused(lead, ['Space'], /^Space is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9\.$/)
    // No harness stops another's turn: the person does.
    await refused(lead, ['C-c'], /^C-c is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9\.$/)
    // 60 keys a minute: three commands of 16 go in, the fourth is refused.
    const sixteen = Array.from({ length: 16 }, () => 'Down')
    for (let i = 0; i < 3; i++) expect(await keys(lead, 'builder', ...sixteen)).toMatchObject({ code: 0, out: 'sent\n' })
    await refused(lead, sixteen, /^60 keys a minute: try again in \d+ s\.$/)
  })
})
