/** `harness ps` and `harness show` on an agent whose turn is over while commands it started still run (#6127). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { EXIT, psCommand, showCommand, type ClientDeps } from './commands.js'
import { AgentClientError, type Daemon } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import { backgroundOf, stateShown, type Frame } from './model.js'

const NOW = Date.parse('2026-12-24T12:00:00Z')

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id, sessionId: `s-${id}`, name: id, engine: 'codex', status: 'active', activity: { state: 'idle' }, tmuxPane: `%${id}`,
  project: { cwd: `/work/${id}`, branch: 'main' }, createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T11:56:00Z', ...over,
})

type Reply = Record<string, unknown>

/** A daemon with [frames]; [inspect] is what its read of a screen answers, and may throw. */
class FakeDaemon implements Daemon {
  readonly machineId = 'm'
  modes: unknown[] = []
  constructor(readonly frames: Frame[], readonly inspect: (agentId: string) => Reply = () => ({})) {}
  async request(type: string, payload: Reply = {}): Promise<Reply> {
    if (type === 'agents_list') return { agents: this.frames }
    if (type === 'session_get') {
      return { events: [{ type: 'user_message', payload: { content: 'build it' } }, { type: 'text_delta', payload: { content: 'It builds.' } }], hasMore: false }
    }
    if (type !== 'agent_close') return { error: 'UNKNOWN' }
    this.modes.push(payload.mode)
    return this.inspect(String(payload.agentId))
  }
  close(): void {}
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'background-shown-'))
  writeFileSync(join(dir, 'machine-name'), 'studio\n')
  setAgentSettingsForTest(dir, { agentsStartAgents: true })
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }); signedOutForTest() })

/** What [command] prints with [argv], by the person unless [pane] names the agent that runs it. */
async function printed(command: typeof psCommand, argv: string[], daemon: FakeDaemon, over: { office?: FakeDaemon; pane?: string } = {}): Promise<string> {
  const out: string[] = []
  const deps: ClientDeps = {
    pane: over.pane, env: {}, where: () => ({ port: 1, dataDir: dir, machineId: 'm' }),
    open: async (_where, machineId) => {
      if (!machineId || machineId === 'm') return daemon
      if (!over.office) throw new AgentClientError('NO_PEER_LINK', 'not linked')
      return over.office
    },
    machines: async () => [{ machineId: 'm', label: 'studio', status: 'online', current: true }, { machineId: 'office-id', label: 'office', status: 'online', current: false }],
    ledger: (d) => new Ledger(ledgerPath(d)), out: (line) => out.push(line), err: (line) => out.push(line), now: () => NOW,
  }
  expect(await command(argv, deps)).toBe(EXIT.ok)
  return out.join('\n')
}

/** [kids] are the harnesses that `lead` started. */
const startedByLead = (...kids: string[]): void => {
  const ledger = new Ledger(ledgerPath(dir))
  for (const kid of kids) ledger.append({ at: NOW, depth: 1, by: { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }, child: { machineId: 'm', agentId: kid, name: kid } })
}

const rowsIn = (json: string): Array<Record<string, unknown>> => JSON.parse(json).harnesses

describe('the word', () => {
  it.each([
    ['idle', { count: 1 }, 'background'],
    ['working', { count: 1, waits: true }, 'background'],
    ['working', { count: 1 }, 'working'],
    ['needs-input', { count: 1 }, 'needs-input'],
    ['stopped', { count: 1 }, 'stopped'],
    ['idle', null, 'idle'],
    ['idle', undefined, 'idle'],
  ] as const)('%s with %o reads %s', (state, background, shown) => {
    expect(stateShown(state, background)).toBe(shown)
  })

  it.each([0, -1, 1.5, '2', null, undefined, {}])('a count of %s is none', (count) => {
    expect(backgroundOf(frame('kid', { background: { count } }))).toBeNull()
  })

  it.each([[undefined], [null], [2], ['two'], [[]]])('a field that is %j is none', (background) => {
    expect(backgroundOf(frame('kid', { background }))).toBeNull()
  })

  it('takes the count, and waits only when it is true', () => {
    expect(backgroundOf(frame('kid', { background: { count: 2, waits: true, command: 'make' } }))).toEqual({ count: 2, waits: true })
    expect(backgroundOf(frame('kid', { background: { count: 2, waits: 'yes' } }))).toEqual({ count: 2 })
  })
})

describe('harness ps', () => {
  it('says background, and its JSON idle with the count', async () => {
    const d = new FakeDaemon([frame('kid')], () => ({ activity: 'idle', backgroundCommands: null, background: { count: 1 } }))
    expect(await printed(psCommand, [], d)).toMatch(/^kid +Codex +background +person +4m +\/work\/kid \(main\)$/m)
    expect(rowsIn(await printed(psCommand, ['--json'], d))[0]).toMatchObject({ state: 'idle', background: { count: 1 } })
  })

  it('says background with a draft in its box', async () => {
    const d = new FakeDaemon([frame('kid')], () => ({ activity: 'draft', background: { count: 1 } }))
    expect(await printed(psCommand, [], d)).toMatch(/^kid +Codex +background /m)
    expect(rowsIn(await printed(psCommand, ['--json'], d))[0]).toMatchObject({ state: 'idle', background: { count: 1 } })
  })

  // Its turn held open by the core's wait watch, and one whose turn is closed while its tray still says a command runs:
  // the daemon gives the field to neither while it is at work, so its count always means the turn is over.
  it.each([['waiting', { count: 1, waits: true }], ['with its turn closed', { count: 1 }]])('says background for an agy %s, and its JSON working with the count', async (_how, background) => {
    const d = new FakeDaemon([frame('kid', { engine: 'agy', activity: { state: 'working' } })], () => ({ activity: 'working', background }))
    expect(await printed(psCommand, [], d)).toMatch(/^kid +\S.* background +person /m)
    expect(rowsIn(await printed(psCommand, ['--json'], d))[0]).toMatchObject({ state: 'working', background: { count: 1, waits: true } })
  })

  it.each([
    ['idle with none', { activity: 'idle', background: { count: 0 } }, 'idle'],
    ['idle, not known', { activity: 'idle' }, 'idle'],
    ['at work', { activity: 'working' }, 'working'],
    ['a question', { activity: 'needs_input' }, 'needs-input'],
  ])('goes by the screen it read, not by an older count in the frame: %s', async (_name, reply, state) => {
    const d = new FakeDaemon([frame('kid', { background: { count: 1, waits: true } })], () => reply)
    expect(await printed(psCommand, [], d)).toMatch(new RegExp(`^kid +Codex +${state} `, 'm'))
    const [row] = rowsIn(await printed(psCommand, ['--json'], d))
    expect(row.state).toBe(state)
    expect(row).not.toHaveProperty('background')
  })

  it('a row whose screen was not read goes by its frame', async () => {
    // Seventeen live: the last is past the sixteen whose screens are read. And one whose read fails.
    const d = new FakeDaemon(Array.from({ length: 17 }, (_, i) => frame(`a${i}`, i === 16 || i === 3 ? { background: { count: 2 } } : {})), (id) => {
      if (id === 'a3') throw new Error('slow')
      return { activity: 'idle', background: { count: 0 } }
    })
    const rows = rowsIn(await printed(psCommand, ['--json'], d))
    expect(d.modes).toEqual(Array(16).fill('inspect'))
    expect(rows.filter((r) => r.background).map((r) => [r.name, r.state, r.background])).toEqual([['a3', 'idle', { count: 2 }], ['a16', 'idle', { count: 2 }]])
    expect((await printed(psCommand, [], d)).match(/ background /g)).toHaveLength(2)
  })

  it('working, with a count and no waits, in the frame alone: working, and no count in its JSON', async () => {
    const d = new FakeDaemon([frame('kid', { activity: { state: 'working' }, background: { count: 1 } })])
    expect(await printed(psCommand, [], d)).toMatch(/^kid +Codex +working /m)
    expect(rowsIn(await printed(psCommand, ['--json'], d))[0]).not.toHaveProperty('background')
  })

  it("ends an agent's with an idle one that runs nothing first, and says nothing of closing one that still runs commands", async () => {
    const runs = (...ids: string[]) => (id: string): Reply => ({ activity: 'idle', background: { count: ids.includes(id) ? 1 : 0 } })
    const frames = [frame('lead', { engine: 'claude' }), frame('a'), frame('b')]
    startedByLead('a', 'b')
    const last = async (d: FakeDaemon) => (await printed(psCommand, [], d, { pane: '%lead' })).split('\n').at(-1)
    expect(await last(new FakeDaemon(frames, runs('a')))).toBe('Next: harness show b  (read its answer, then close it: harness close b)')
    expect(await last(new FakeDaemon(frames, runs('a', 'b')))).toBe('Next: harness show a  (read its answer)')
    const json = JSON.parse(await printed(psCommand, ['--json'], new FakeDaemon(frames, runs('a', 'b')), { pane: '%lead' }))
    expect(json.next).toEqual([{ run: 'harness show a', when: 'read its answer' }])
  })

  it('says it for a harness of another machine', async () => {
    const here = new FakeDaemon([]), office = new FakeDaemon([frame('kid', { background: { count: 1 } })], () => ({ activity: 'idle', background: { count: 1 } }))
    expect(await printed(psCommand, ['--machine', 'office'], here, { office })).toMatch(/^kid +Codex +background /m)
    // Every machine at once reads no screen: by the frame.
    const read = office.modes.length
    expect(await printed(psCommand, ['--machines'], here, { office })).toMatch(/^kid +Codex +background /m)
    const { machines } = JSON.parse(await printed(psCommand, ['--machines', '--json'], here, { office }))
    expect(machines[1].harnesses[0]).toMatchObject({ state: 'idle', background: { count: 1 } })
    expect(office.modes).toHaveLength(read)
  })
})

describe('harness show', () => {
  it('says background and how many run, and offers no close while any does', async () => {
    const d = new FakeDaemon([frame('lead', { engine: 'claude' }), frame('kid')], () => ({ activity: 'idle', backgroundCommands: null, background: { count: 1 } }))
    startedByLead('kid')
    const lines = (await printed(showCommand, ['kid'], d, { pane: '%lead' })).split('\n')
    expect(lines[0]).toBe('kid on studio: background · Codex · started by you')
    // Nor `wait`, which a Codex's commands don't hold.
    expect(lines.at(-1)).toBe('1 background command running')
    expect(JSON.parse(await printed(showCommand, ['kid', '--json'], d, { pane: '%lead' })).next).toEqual([])
    // None runs: as before.
    const none = new FakeDaemon([frame('lead', { engine: 'claude' }), frame('kid')], () => ({ activity: 'idle', backgroundCommands: null, background: { count: 0 } }))
    expect((await printed(showCommand, ['kid'], none, { pane: '%lead' })).split('\n').at(-1)).toBe('Next: harness close kid  (once you have what you need)')
  })

  it('still offers more work for it, where the person lets agents tell agents', async () => {
    setAgentSettingsForTest(dir, { agentsStartAgents: true, agentsTellAgents: true })
    startedByLead('kid')
    const d = new FakeDaemon([frame('lead', { engine: 'claude' }), frame('kid')], () => ({ activity: 'idle', backgroundCommands: null, background: { count: 1 } }))
    expect((await printed(showCommand, ['kid'], d, { pane: '%lead' })).split('\n').at(-1)).toBe('Next: harness tell kid -- <work>  (to give it more work in the same conversation)')
  })

  it('says it for a waiting agy, whose JSON is working with the count', async () => {
    const d = new FakeDaemon([frame('kid', { engine: 'agy', activity: { state: 'working' } })], () => ({ activity: 'working', background: { count: 2, waits: true } }))
    const text = await printed(showCommand, ['kid'], d)
    expect(text).toMatch(/^kid on studio: background · /)
    expect(text).toContain('\n2 background commands running\n')
    const json = JSON.parse(await printed(showCommand, ['kid', '--json'], d))
    expect(json).toMatchObject({ state: 'working', background: { count: 2, waits: true } })
    expect(json).not.toHaveProperty('backgroundCommands')
  })

  it('--json keeps backgroundCommands as today', async () => {
    const codex = new FakeDaemon([frame('kid')], () => ({ activity: 'idle', backgroundCommands: null, background: { count: 1 } }))
    expect(JSON.parse(await printed(showCommand, ['kid', '--json'], codex))).toMatchObject({ state: 'idle', backgroundCommands: null, background: { count: 1 } })
    const claude = new FakeDaemon([frame('kid', { engine: 'claude' })], () => ({ activity: 'idle', backgroundCommands: 2, background: { count: 2 } }))
    expect(JSON.parse(await printed(showCommand, ['kid', '--json'], claude))).toMatchObject({ state: 'idle', backgroundCommands: 2, background: { count: 2 } })
  })

  it('goes by the frame when its screen could not be read, and by the screen when it could', async () => {
    const kid = frame('kid', { background: { count: 1 } })
    expect(await printed(showCommand, ['kid'], new FakeDaemon([kid]))).toMatch(/^kid on studio: background · /)
    expect(await printed(showCommand, ['kid'], new FakeDaemon([kid], () => ({ activity: 'idle', background: { count: 0 } })))).toMatch(/^kid on studio: idle · /)
  })

  it('--work says the same word in its first line, and the count in its JSON', async () => {
    const d = new FakeDaemon([frame('kid')], () => ({ activity: 'idle', background: { count: 1 } }))
    expect(await printed(showCommand, ['kid', '--work'], d)).toMatch(/^kid on studio: background · Codex · started by person\n/)
    expect(JSON.parse(await printed(showCommand, ['kid', '--work', '--json'], d))).toMatchObject({ state: 'idle', background: { count: 1 } })
  })
})

it('a daemon without the field: every line as today', async () => {
  const d = new FakeDaemon([frame('kid', { engine: 'claude' })], () => ({ activity: 'idle', backgroundCommands: 2 }))
  expect(await printed(psCommand, [], d)).toMatch(/^kid +Claude Code +idle /m)
  const lines = (await printed(showCommand, ['kid'], d)).split('\n')
  expect(lines[0]).toBe('kid on studio: idle · Claude Code · started by person')
  expect(lines.slice(-2)).toEqual(['2 background commands running', 'Next: harness wait kid  (until its background commands end)'])
  for (const json of [rowsIn(await printed(psCommand, ['--json'], d))[0], JSON.parse(await printed(showCommand, ['kid', '--json'], d))]) {
    expect(json.state).toBe('idle')
    expect(json).not.toHaveProperty('background')
  }
})
