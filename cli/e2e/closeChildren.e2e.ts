/**
 * The person's `harness close` of an agent that started harnesses says how many and where first, and the person picks
 * (#5704, docs/plans/2026-12-18-close-warns-children-design.md), on real daemons: two computers of one account over the
 * fake relay (harness/fleet.ts), each pinning and trusting the other, and fake Claude Code. The agents run on A and start
 * harnesses on A and on B. With no terminal to ask on, the close is refused unless a flag picks: `--only` keeps the
 * agent's harnesses on both computers as the person's, `--with-children` closes them with it. `mutual`: B answers A's
 * asks over B's own lane.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

/** `harness <args>` from [pane], as an agent's shell tool runs it; with no pane, as the person runs it from their own
 *  shell. Never a terminal: stdin is closed, so a close cannot ask. */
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

type Agent = Record<string, any>
const list = async (client: LocalClient) =>
  (await client.request<{ agents: Agent[] }>('agents_list', { includeStopped: true }, 30_000)).agents
/** The account's experiment that lets agents start harnesses, as [d] keeps it. */
const kept = (d: IsolatedDaemon) => until('agents may start harnesses on the account', () => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentsStartAgents === true || null } catch { return null }
}, 30_000, 200)
/** The harnesses the person typed into or kept, as [d]'s cleanup keeps them (lib/startedChildren.ts `joinedPath`). */
const joined = (d: IsolatedDaemon): Record<string, number> => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-cleanup.json'), 'utf8')).joined ?? {} } catch { return {} }
}

describe('closing an agent that started harnesses: Only keeps them, Close all closes them, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  let lead1: Agent, kidA: Agent, kidB: Agent

  /** An agent on A, given one turn by the person: a close keeps a conversation, and A says a starter stopped only for a
   *  row it keeps. */
  const lead = async (name: string): Promise<Agent> => {
    const cwd = join(fleet.a.daemon.projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const made = await onA.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name }, 90_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    const bound = await until(`${name} to bind its conversation`, async () => {
      const row = (await list(onA)).find((agent) => agent.id === made.agent.id)
      return row?.sessionId && row.status === 'active' ? row : null
    }, 60_000, 500)
    const from = onA.frames.length
    onA.send('message', { agentId: bound.id, content: `hello ${name}` })
    const opened = await onA.waitFor((f) => f.type === 'turn_started' && f.agentId === bound.id, 60_000, `${name}'s first turn`, from)
    await onA.waitFor((f) => f.type === 'turn_ended' && f.agentId === bound.id, 60_000, `${name}'s first turn to end`, onA.frames.indexOf(opened) + 1)
    return bound
  }
  /** [name], started by [starter] from its pane on A, on B when [elsewhere], else on A, once it runs there. */
  const start = async (starter: Agent, name: string, elsewhere = false): Promise<Agent> => {
    const started = await harness(fleet.a.daemon, String(starter.tmuxPane),
      ['new', 'claude', name, ...(elsewhere ? ['--machine', 'machine-b'] : []), '--name', name, '--', `hello ${name}`])
    expect(started.code, started.out + started.err).toBe(0)
    const client = elsewhere ? onB : onA
    return until(`${name} to run on ${elsewhere ? 'B' : 'A'}`, async () => (await list(client)).find((agent) => agent.name === name && agent.status === 'active') ?? null, 60_000, 500)
  }
  /** The person's `harness close <args>` on A, from their own shell. */
  const close = (...args: string[]) => harness(fleet.a.daemon, '', ['close', ...args])
  const state = async (client: LocalClient, agent: Agent) => (await list(client)).find((each) => each.id === agent.id)?.status

  beforeAll(async () => {
    fleet = await startFleet({ mutual: true, envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' } })
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    backend.setExperiment('agents_start_agents', true)
    await Promise.all([kept(a.daemon), kept(b.daemon)])
    onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
  }, 300_000)
  afterAll(async () => {
    onA?.close(); onB?.close()
    await fleet?.close()
  })
  beforeEach(() => onTestFailed(() => {
    for (const [label, machine] of [['A', fleet?.a], ['B', fleet?.b]] as const) {
      if (machine) console.log(`---- ${label}'s daemon log\n${machine.daemon.log().split('\n').slice(-150).join('\n')}`)
    }
  }))

  it('off a terminal, refuses to close an agent with harnesses here and on B, naming both', async () => {
    lead1 = await lead('lead1')
    kidA = await start(lead1, 'kidA')
    kidB = await start(lead1, 'kidB', true)

    const refused = await close('lead1')
    expect(refused.code, refused.out + refused.err).toBe(5)
    expect(refused.err).toContain('lead1 started 2 harnesses: 1 here, 1 on machine-b. Add --with-children to close them too, or --only to keep them.')
    expect(await state(onA, lead1)).toBe('active')
    expect(await state(onA, kidA)).toBe('active')
    expect(await state(onB, kidB)).toBe('active')
  }, 300_000)

  it('--only: the agent closes, and its harnesses here and on B keep running as the person\'s', async () => {
    const closed = await close('lead1', '--only')
    expect(closed.code, closed.out + closed.err).toBe(0)
    // B kept them: no line says it did not, and A's messages service says so by count.
    expect(closed.err).not.toContain('did not keep them')
    await until('A to log the keep', () => fleet.a.daemon.log().includes('[messages] keep_children: only, 1 here, 0 not kept') || null, 10_000, 200)
    await until('lead1 to stop on A', async () => (await state(onA, lead1)) === 'stopped' || null, 60_000, 500)

    const keptLine = '[agent-cleanup] kept 1 as the person\'s'
    await until('A to keep kidA as the person\'s', () => fleet.a.daemon.log().includes(keptLine) || null, 60_000, 500)
    await until('B to keep kidB as the person\'s', () => fleet.b.daemon.log().includes(keptLine) || null, 60_000, 500)
    expect(await state(onA, kidA)).toBe('active')
    expect(await state(onB, kidB)).toBe('active')
    expect(Object.keys(joined(fleet.a.daemon))).toContain(kidA.id)
    expect(Object.keys(joined(fleet.b.daemon))).toContain(kidB.id)
    expect(fleet.a.daemon.log()).not.toContain(`[agent-cleanup] closed ${kidA.id.slice(0, 8)}`)
    expect(fleet.b.daemon.log()).not.toContain(`[agent-cleanup] closed ${kidB.id.slice(0, 8)}`)
  }, 300_000)

  it('--with-children: the agent closes, and its harness on B closes with it', async () => {
    const lead2 = await lead('lead2')
    const kidB2 = await start(lead2, 'kidB2', true)

    const closed = await close('lead2', '--with-children')
    expect(closed.code, closed.out + closed.err).toBe(0)
    await until('kidB2 to close on B with lead2', async () => (await state(onB, kidB2)) === 'stopped' || null, 60_000, 500)
    expect(fleet.b.daemon.log()).toContain(`[agent-cleanup] closed ${kidB2.id.slice(0, 8)}: the harness that started it on another computer was closed.`)
    // What the person kept stays theirs.
    expect(await state(onB, kidB)).toBe('active')
  }, 300_000)
})
