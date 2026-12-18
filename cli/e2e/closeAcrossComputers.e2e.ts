/**
 * A harness an agent starts on another of the person's computers closes when the agent closes (#5693,
 * docs/plans/2026-12-18-cross-computer-harness-design.md), on real daemons: two computers of one account over the fake
 * relay (harness/fleet.ts), each pinning and trusting the other, and fake Claude Code. The agents run on A and start
 * harnesses on B. Closing one tells B at once, and B closes by its own record, never what the person typed into; with B
 * off, B asks A once as it starts again. `mutual`: B's ask goes to A over B's own lane.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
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

type Agent = Record<string, any>
const list = async (client: LocalClient) =>
  (await client.request<{ agents: Agent[] }>('agents_list', { includeStopped: true }, 30_000)).agents
/** The account's experiment that lets agents start harnesses, as [d] keeps it. */
const kept = (d: IsolatedDaemon) => until('agents may start harnesses on the account', () => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentsStartAgents === true || null } catch { return null }
}, 30_000, 200)
/** The harnesses the person typed into, as [d]'s cleanup keeps them (lib/startedChildren.ts `joinedPath`). */
const joined = (d: IsolatedDaemon): Record<string, number> => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-cleanup.json'), 'utf8')).joined ?? {} } catch { return {} }
}

describe('closing an agent closes what it started on another computer, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  /** kept2: the harness on B the person typed into, which no close of its starter touches. */
  let kept2: Agent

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
  /** [name], started on B by [starter] from its pane on A, once it runs there. */
  const start = async (starter: Agent, name: string): Promise<Agent> => {
    const started = await harness(fleet.a.daemon, String(starter.tmuxPane), ['new', 'claude', name, '--machine', 'machine-b', '--name', name, '--', `hello ${name}`])
    expect(started.code, started.out + started.err).toBe(0)
    const child = await until(`${name} to run on B`, async () => (await list(onB)).find((agent) => agent.name === name && agent.status === 'active' && agent.sessionId) ?? null, 60_000, 500)
    // A row is active from its pane's open, before its start is recorded on B (`started`): a B stopped in between keeps
    // no line of who started it (run 50343798297 stopped B 59 ms into the create). Wait for B's own line.
    await until(`B to record who started ${name}`, () => startedOnB(child.id) || null, 30_000, 250)
    return child
  }
  /** Whether B's ledger names a starter on A for [agentId] (agentClient/ledger.ts, `agent-client/started.jsonl`). */
  const startedOnB = (agentId: string): boolean => {
    try {
      return readFileSync(join(fleet.b.daemon.dataDir, 'agent-client', 'started.jsonl'), 'utf8').split('\n').some((line) => {
        try { const row = JSON.parse(line); return row.child?.agentId === agentId && row.by?.machineId === fleet.a.machineId } catch { return false }
      })
    } catch { return false }
  }
  const stateOnB = async (agent: Agent) => (await list(onB)).find((each) => each.id === agent.id)?.status
  /** [agent] closed on A as a pane's close does (`agent_close`). */
  const close = async (agent: Agent) => {
    const closed = await onA.request('agent_close', { agentId: agent.id, sessionId: agent.sessionId, createdAt: agent.createdAt, mode: 'now' }, 60_000)
    expect(closed, JSON.stringify(closed)).toMatchObject({ closed: true })
  }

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

  it('closes the harness an agent started on B when the agent is closed on A, and keeps the one the person typed into', async () => {
    const lead2 = await lead('lead2')
    const kid2 = await start(lead2, 'kid2')
    kept2 = await start(lead2, 'kept2')
    onB.send('message', { agentId: kept2.id, content: 'hello from the person' })
    await until('B to keep kept2 as the person\'s', () => kept2.id in joined(fleet.b.daemon) || null, 30_000, 200)

    await close(lead2)
    await until('kid2 to close on B with lead2', async () => (await stateOnB(kid2)) === 'stopped' || null, 60_000, 500)
    expect(await stateOnB(kept2)).toBe('active')
    const onBLog = fleet.b.daemon.log()
    expect(onBLog).toContain(`[agent-cleanup] closed ${kid2.id.slice(0, 8)}: the harness that started it on another computer was closed.`)
    expect(onBLog).not.toContain(`[agent-cleanup] closed ${kept2.id.slice(0, 8)}`)
    // One line for the stop, and nothing after "computer": B heard it.
    await until('A to say it told B', () => /\[agent-cleanup\] told 1 other computer\r?$/m.test(fleet.a.daemon.log()) || null, 10_000, 200)
  }, 300_000)

  it('closes it once B is back when B was off as the agent closed, after one ask of A', async () => {
    const lead3 = await lead('lead3')
    const kid3 = await start(lead3, 'kid3')
    onB.close()
    await fleet.b.daemon.stop()
    await until('B to be off the backend', () => !fleet.backend.nodeUp(fleet.b.machineId) || null, 30_000, 200)

    await close(lead3)
    await until('A to find B out of reach', () => fleet.a.daemon.log().includes('[agent-cleanup] told 0 other computers; 1 out of reach') || null, 60_000, 500)

    await fleet.b.daemon.start()
    onB = await LocalClient.connect(fleet.b.daemon, { machineId: fleet.b.machineId })
    await until('kid3 to close on B once it is back', async () => (await stateOnB(kid3)) === 'stopped' || null, 90_000, 500)
    const onBLog = fleet.b.daemon.log()
    // Asked once, as B's cleanup started again: not at its first start, when no harness here had a starter elsewhere.
    expect(onBLog.split('\n').filter((line) => line.includes('[agent-cleanup] asked '))).toEqual([
      expect.stringMatching(/\[agent-cleanup\] asked 1 other computer which starters stopped: 1 stopped\r?$/),
    ])
    expect(onBLog).toContain(`[agent-cleanup] closed ${kid3.id.slice(0, 8)}: the harness that started it on another computer was closed.`)
    // B read the file again as it started: lead2's stop closes nothing new, and kept2 stays the person's.
    expect(await stateOnB(kept2)).toBe('active')
  }, 300_000)
})
