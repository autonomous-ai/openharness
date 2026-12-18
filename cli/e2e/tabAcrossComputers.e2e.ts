/**
 * A harness an agent starts on another of the person's computers opens in the agent's tab (#5693,
 * docs/plans/2026-12-18-cross-computer-harness-design.md), on real daemons: two computers of one account over the fake
 * relay (harness/fleet.ts), the account's desk on the fake backend (`backend.desk`), and fake Claude Code. `lead` runs on
 * A, in tab `app`. B's windows cannot open a harness beside a starter on A, so A puts it in `app` itself, by one
 * `pane.add`, as `--tab` does (#5673); with every tab showing `lead` full, the start is refused before B is asked.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import type { FakeDeskTab } from './harness/fakeBackend.js'
import { startFleet, type Fleet } from './harness/fleet.js'
import { DESK_MAX_PANES } from '../src/agentClient/deskTab.js'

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

const list = async (client: LocalClient) =>
  (await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
/** The account's experiment that lets agents start harnesses, as [d] keeps it. */
const kept = (d: IsolatedDaemon) => until('agents may start harnesses on the account', () => {
  try { return JSON.parse(readFileSync(join(d.dataDir, 'agent-settings.json'), 'utf8')).agentsStartAgents === true || null } catch { return null }
}, 30_000, 200)

describe('a harness an agent starts on another computer opens in the agent\'s tab, end to end', () => {
  let fleet: Fleet
  let onA: LocalClient, onB: LocalClient
  let lead: Record<string, any>
  const tab = (id: string): FakeDeskTab => fleet.backend.desk!.tabs.find((each) => each.id === id)!
  const run = (...args: string[]) => harness(fleet.a.daemon, String(lead.tmuxPane), args)

  beforeAll(async () => {
    fleet = await startFleet({ envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' } })
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    backend.setExperiment('agents_start_agents', true)
    await Promise.all([kept(a.daemon), kept(b.daemon)])
    onA = await LocalClient.connect(a.daemon, { machineId: a.machineId })
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    const cwd = join(a.daemon.projectsDir, 'lead')
    mkdirSync(cwd, { recursive: true })
    const created = await onA.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, name: 'lead' }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    lead = await until('lead to bind its conversation', async () => {
      const row = (await list(onA)).find((agent) => agent.id === created.agent.id)
      return row?.sessionId && row.status === 'active' ? row : null
    }, 60_000, 500)
    backend.desk = { revision: 1, tabs: [
      { id: 'app', name: 'app', nameIsCustom: true, panes: [{ machineId: a.machineId, agentId: lead.id }] },
      { id: 'web', name: 'web', nameIsCustom: true, panes: [] },
    ] }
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

  it('starts a harness on B from an agent in tab "app" on A, and puts it in "app"', async () => {
    const started = await run('new', 'claude', 'kid', '--machine', 'machine-b', '--name', 'kid', '--', 'hello kid')
    expect(started.code, started.out + started.err).toBe(0)
    expect(started.out.split('\n')).toContain('It is in "app".')
    const kid = await until('kid to run on B', async () => (await list(onB)).find((agent) => agent.name === 'kid' && agent.status === 'active') ?? null, 60_000, 500)
    // B's windows never open it beside a starter they do not have: the tab is its one place.
    expect(kid.parentAgentId ?? null).toBeNull()
    expect(tab('app').panes).toContainEqual({ machineId: fleet.b.machineId, agentId: kid.id })
    expect(tab('web').panes).toEqual([])
  })

  it('refuses the start when every tab showing the agent is full, and starts nothing on B', async () => {
    tab('app').panes = [{ machineId: fleet.a.machineId, agentId: lead.id },
      ...Array.from({ length: DESK_MAX_PANES - 1 }, (_, i) => ({ machineId: fleet.a.machineId, agentId: `other-${i}` }))]
    const before = (await list(onB)).map((agent) => agent.id)
    const refused = await run('new', 'claude', 'kid2', '--machine', 'machine-b', '--name', 'kid2', '--', 'hello kid2')
    expect(refused.code, refused.out + refused.err).toBe(5)
    expect(refused.err.split('\n')[0]).toBe('"app" is full: a tab holds 128 harnesses. Nothing was started.')
    expect((await list(onB)).map((agent) => agent.id)).toEqual(before)
    expect(tab('app').panes).toHaveLength(DESK_MAX_PANES)
  })
})
