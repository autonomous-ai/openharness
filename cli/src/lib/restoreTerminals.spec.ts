import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupPaneEngineProcess, resolvePaneEngineProcess } from './paneEngineProcess.js'
import type { RegisteredSession } from './registry.js'
import { paneServers } from './paneServers.js'
import { restoreTerminals } from './restoreTerminals.js'
import type { TerminalBackend } from './terminalBackend.js'
import { PANE_CHANGED, type TerminalRuntimeRef } from './terminalTypes.js'

vi.mock('./paneEngineProcess.js', () => ({
  lookupPaneEngineProcess: vi.fn(async () => ({ ok: false, unknown: false, reason: 'none' })),
  resolvePaneEngineProcess: vi.fn(async () => null),
}))

const tmux: TerminalRuntimeRef = { backend: 'tmux', paneId: '%3' }
const pty: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p1', paneId: '%3' }

function fakeBackend(name: string, made: TerminalRuntimeRef) {
  return {
    name,
    holdOpen: vi.fn(),
    respawn: vi.fn(async (..._args: unknown[]) => ({ state: 'succeeded' as const, dispatch: 'executed' as const })),
    create: vi.fn(async (..._args: unknown[]) => ({ state: 'succeeded' as const, dispatch: 'executed' as const, runtime: made })),
    isHeld: vi.fn(async (..._args: unknown[]) => true as const),
    inventory: vi.fn(async () => ({ state: 'available' as const, roots: [{ runtime: pty, rootPid: 9, cwd: '/' }] })),
    paneState: vi.fn(async (..._args: unknown[]) => ({ dead: false })),
    releaseHold: vi.fn(async (..._args: unknown[]) => {}),
    killHeld: vi.fn(async (..._args: unknown[]) => ({ state: 'succeeded' as const, dispatch: 'executed' as const })),
  }
}

function setup() {
  const tmuxBackend = fakeBackend('tmux', { backend: 'tmux', paneId: '%9' })
  const ptyBackend = fakeBackend('ptyhost', { backend: 'ptyhost', instance: 'p1', paneId: '%9' })
  const listTmuxPanes = vi.fn(async () => ({ ok: true as const, panes: [{ tmuxPane: '%3' }] }))
  const backendFor = vi.fn((runtime: TerminalRuntimeRef) => (runtime.backend === 'tmux' ? tmuxBackend : ptyBackend) as unknown as TerminalBackend)
  const log = vi.fn()
  const terminals = restoreTerminals({ backendFor, serverOf: async (_agentId, { backend }) => backend === 'tmux' ? '41:9' : undefined, log, listTmuxPanes, cwd: '/home/me', label: (engine) => `harness-${engine}` })
  return { tmuxBackend, ptyBackend, listTmuxPanes, backendFor, log, terminals }
}

// A row on an old pty host that is draining: it refuses new panes for good, so eight agents stayed held and no message reached
// them (DESKTOP-0TFH0OJ, 2026-11-04). Its rebuilt pane opens on the host new panes go to.
describe('a row whose pane was on a host that takes no new panes', () => {
  const made: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2', paneId: '%1' }
  const row = { agentId: 'a1', engine: 'claude', runtimes: [pty] } as unknown as RegisteredSession

  it('rebuilds it on the host new panes go to', async () => {
    const draining = fakeBackend('ptyhost', pty), target = fakeBackend('ptyhost', made)
    const terminals = restoreTerminals({
      backendFor: () => draining as unknown as TerminalBackend, serverOf: vi.fn(), log: vi.fn(), listTmuxPanes: vi.fn(), cwd: '/home/me', label: () => 'harness',
      newPanesOn: () => target as unknown as TerminalBackend,
    })
    expect(await terminals.createPane(row, { argv: ['claude'] }, { current: () => true })).toEqual({ ok: true, runtime: made })
    expect(draining.create).not.toHaveBeenCalled()
  })

  it('stays on its own host when there is no other to go to', async () => {
    const own = fakeBackend('ptyhost', made)
    const terminals = restoreTerminals({
      backendFor: () => own as unknown as TerminalBackend, serverOf: vi.fn(), log: vi.fn(), listTmuxPanes: vi.fn(), cwd: '/home/me', label: () => 'harness', newPanesOn: () => null,
    })
    expect(await terminals.createPane(row, { argv: ['claude'] }, { current: () => true })).toEqual({ ok: true, runtime: made })
  })
})

const entry = (runtimes: TerminalRuntimeRef[]) => ({ agentId: 'a1', engine: 'claude', runtimes }) as unknown as RegisteredSession

describe('restore, on each pane\'s own backend', () => {
  it('remembers the tmux server a rebuilt pane was made on, for the row it was rebuilt for', async () => {
    const { terminals, tmuxBackend } = setup()
    const runtime: TerminalRuntimeRef = { backend: 'tmux', paneId: '%9' }
    tmuxBackend.create.mockResolvedValue({ state: 'succeeded', dispatch: 'executed', runtime, server: '10:1' } as never)
    expect(await terminals.createPane(entry([tmux]), { argv: ['claude'] }, { current: () => true })).toEqual({ ok: true, runtime })
    expect([paneServers.of('a1', runtime), paneServers.of('a1', tmux)]).toEqual(['10:1', undefined])
    paneServers.keep([])
  })

  it('restores only on a backend with the restart primitives', () => {
    const { terminals, backendFor, ptyBackend } = setup()
    expect(terminals.restorable(pty)).toBe(true)
    backendFor.mockReturnValueOnce({ name: 'ptyhost', respawn: vi.fn() } as unknown as TerminalBackend)
    expect(terminals.restorable(pty)).toBe(false)
    backendFor.mockReturnValueOnce(undefined as unknown as TerminalBackend)
    expect(terminals.restorable(pty)).toBe(false)
    expect(ptyBackend.create).not.toHaveBeenCalled()
  })

  it('surveys tmux by its pane listing and the pty host by its inventory: `%3` on one is not `%3` on the other', async () => {
    const { terminals, listTmuxPanes, ptyBackend } = setup()
    const survey = terminals.survey()
    expect(await survey.livePane!(tmux)).toBe(true)
    expect(await survey.livePane!(pty)).toBe(true)
    expect(await survey.livePane!({ ...pty, paneId: '%4' })).toBe(false)
    expect(listTmuxPanes).toHaveBeenCalledOnce()
    expect(ptyBackend.inventory).toHaveBeenCalled()
    listTmuxPanes.mockResolvedValueOnce({ ok: false } as never)
    ptyBackend.inventory.mockResolvedValueOnce({ state: 'unavailable', reason: 'down' } as never)
    const fresh = terminals.survey()
    expect(await fresh.livePane!(tmux)).toBe('unknown')
    expect(await fresh.livePane!(pty)).toBe('unknown')
    vi.mocked(lookupPaneEngineProcess).mockResolvedValueOnce({ ok: true, identity: { pid: 1, startMarker: 's' } } as never)
    expect(await terminals.liveProcess(entry([pty]), pty)).toEqual({ pid: 1, startMarker: 's' })
    expect(lookupPaneEngineProcess).toHaveBeenLastCalledWith(ptyBackend, pty, 'claude')
  })

  it('asks a held pane, probes, reads and releases through the pane\'s own backend', async () => {
    const { terminals, tmuxBackend, ptyBackend } = setup()
    expect(await terminals.waitingPane(pty, 'token')).toBe(true)
    expect(ptyBackend.isHeld).toHaveBeenCalledExactlyOnceWith(pty, 'token')
    expect(tmuxBackend.isHeld).not.toHaveBeenCalled()
    await terminals.probeProcess(pty, 'claude', 'a1')
    expect(resolvePaneEngineProcess).toHaveBeenLastCalledWith(ptyBackend, pty, 'claude', undefined)
    expect(await terminals.paneState(pty, 'a1')).toEqual({ dead: false })
    await terminals.paneState(tmux, 'a1')
    paneServers.seen('a1', tmux, '41:9', true)
    await terminals.paneState(tmux, 'a1')
    paneServers.keep([])
    expect(tmuxBackend.paneState.mock.calls).toEqual([[tmux, undefined], [tmux, '41:9']])
    await terminals.clearRemainOnExit(pty, 'a1')
    await terminals.clearRemainOnExit(tmux, 'a1')
    expect(ptyBackend.paneState).toHaveBeenCalledWith(pty, undefined)
    expect(ptyBackend.releaseHold).toHaveBeenCalledWith(pty, undefined, undefined)
    expect(tmuxBackend.releaseHold).toHaveBeenCalledWith(tmux, undefined, '41:9')
  })

  it('finds no engine of an agent in the next server\'s pane of its number, and asks with no server on record', async () => {
    const { terminals } = setup(), engine = { pid: 7, startMarker: 's', executable: 'claude' }
    vi.mocked(resolvePaneEngineProcess).mockImplementation(async (_backend, _runtime, _engine, server) => server === undefined || server === '52:1' ? engine : null)
    expect(await terminals.probeProcess(tmux, 'claude', 'a1')).toEqual(engine)
    paneServers.made('a1', tmux, '41:9')
    expect(await terminals.probeProcess(tmux, 'claude', 'a1')).toBeNull()
    paneServers.keep([])
    vi.mocked(resolvePaneEngineProcess).mockImplementation(async () => null)
  })

  it.each([['tmux', tmux], ['ptyhost', pty]] as const)('closes the shell an agent waited in, on %s, and nothing else in that pane', async (name, runtime) => {
    const { terminals, tmuxBackend, ptyBackend, log } = setup(), current = vi.fn(() => true)
    const { killHeld } = name === 'tmux' ? tmuxBackend : ptyBackend
    paneServers.made('a1', runtime, '41:9')
    await terminals.killPane(runtime, 'a1', current, 'token')
    paneServers.keep([])
    await terminals.killPane(runtime, 'a1', current)
    expect(killHeld.mock.calls).toEqual([[runtime, 'token', current, '41:9'], [runtime, undefined, current, undefined]])
    expect(log).not.toHaveBeenCalled()
    killHeld.mockResolvedValue({ state: 'failed', dispatch: 'not_started', reason: 'PRIVATE words' } as never)
    await terminals.killPane(runtime, 'a1', current)
    // The row is another by then, and says nothing.
    current.mockReturnValue(false)
    await terminals.killPane(runtime, 'a1', current)
    expect(log.mock.calls.flat()).toEqual(['[restore] agent a1 · its waiting pane stays open · text(13)'])
  })

  it('leaves a pane open on a backend that cannot tell its waiting shell', async () => {
    const { terminals, backendFor, log } = setup()
    backendFor.mockReturnValue({ name: 'ptyhost', holdOpen: vi.fn(), respawn: vi.fn() } as unknown as TerminalBackend)
    await terminals.killPane(pty, 'a1', () => true)
    expect(log.mock.calls.flat()).toEqual(['[restore] agent a1 · its waiting pane stays open · UNSUPPORTED'])
  })

  it('counts a tmux pane an agent waits in only while it is a waiting shell, and any other as before', async () => {
    const { terminals, listTmuxPanes } = setup()
    for (const [waiting, counts] of [[true, true], [false, false], [undefined, true]] as const) {
      listTmuxPanes.mockResolvedValueOnce({ ok: true, panes: [{ tmuxPane: '%3', waiting }] } as never)
      const survey = terminals.survey()
      expect([await survey.livePane!(tmux, 'a1'), await survey.livePane!(tmux)]).toEqual([counts, true])
    }
  })

  it('gives a respawn the server on record, and records the one that ran it where there is none', async () => {
    const { terminals, tmuxBackend } = setup(), control = { expects: { is: 'waiting' as const } }
    tmuxBackend.respawn.mockResolvedValueOnce({ state: 'failed', dispatch: 'not_started', reason: PANE_CHANGED } as never)
    expect(await terminals.respawn(tmux, { argv: ['claude'] }, control, 'a1')).toEqual({ ok: false, reason: PANE_CHANGED })
    tmuxBackend.respawn.mockResolvedValueOnce({ state: 'unknown', dispatch: 'possibly_executed', reason: 'no answer' } as never)
    expect(await terminals.respawn(tmux, { argv: ['claude'] }, control, 'a1')).toEqual({ ok: false, reason: 'no answer' })
    expect(paneServers.of('a1', tmux)).toBeUndefined()
    tmuxBackend.respawn.mockResolvedValueOnce({ state: 'succeeded', dispatch: 'executed', server: '41:9' } as never)
    for (let time = 0; time < 2; time++) expect(await terminals.respawn(tmux, { argv: ['claude'] }, control, 'a1')).toEqual({ ok: true })
    expect(paneServers.of('a1', tmux)).toBe('41:9')
    paneServers.keep([])
    const sent = { command: ['claude'], cwd: '/home/me', ...control }
    expect(tmuxBackend.respawn.mock.calls.map(([, request]) => request)).toEqual([sent, sent, sent, { ...sent, server: '41:9' }])
  })

  it('cannot say a pane holds a launch on a backend that cannot say', async () => {
    const { terminals, backendFor } = setup()
    backendFor.mockReturnValue({ name: 'ptyhost', holdOpen: vi.fn(), respawn: vi.fn() } as unknown as TerminalBackend)
    expect(await terminals.waitingPane(pty, 'token')).toBe('unknown')
  })

  it('opens a rebuilt pane on the backend of the row\'s own pane, tmux\'s first, and says why it could not', async () => {
    const { terminals, tmuxBackend, ptyBackend } = setup()
    const control = { current: () => true }
    expect(await terminals.createPane(entry([pty]), { argv: ['claude'], env: { K: 'v' } }, control))
      .toEqual({ ok: true, runtime: { backend: 'ptyhost', instance: 'p1', paneId: '%9' } })
    expect(ptyBackend.create).toHaveBeenCalledExactlyOnceWith({ cwd: '/home/me', label: 'harness-claude', command: ['claude'], ...control, env: { K: 'v' } })
    expect(await terminals.createPane(entry([pty, tmux]), { argv: ['claude'] })).toEqual({ ok: true, runtime: { backend: 'tmux', paneId: '%9' } })
    expect(tmuxBackend.create).toHaveBeenCalledExactlyOnceWith({ cwd: '/home/me', label: 'harness-claude', command: ['claude'] })
    ptyBackend.create.mockResolvedValueOnce({ state: 'failed', dispatch: 'not_started', reason: 'host down' } as never)
    expect(await terminals.createPane(entry([pty]), { argv: ['claude'] })).toEqual({ ok: false, reason: 'host down' })
    // Windows: the workspace and the hand-off the launch carries (lib/windows/engineStart.ts).
    const afterExit = { command: ['pwsh.exe'], env: { HARNESS_ENGINE_COMMAND: 'claude' } }
    await terminals.createPane(entry([pty]), { argv: ['claude'], paneLaunch: { cwd: 'C:\\work', afterExit } })
    expect(ptyBackend.create).toHaveBeenLastCalledWith({ cwd: 'C:\\work', label: 'harness-claude', command: ['claude'], afterExit })
  })

  it('respawns in place on the pane\'s own backend with the dispatch control, the held token included', async () => {
    const { terminals, ptyBackend, tmuxBackend } = setup()
    const control = { current: () => true, expects: { is: 'waiting' as const, token: 't' } }
    expect(await terminals.respawn(pty, { argv: ['claude'], env: { K: 'v' } }, control, 'a1')).toEqual({ ok: true })
    expect(ptyBackend.respawn).toHaveBeenCalledExactlyOnceWith(pty, { command: ['claude'], ...control, cwd: '/home/me', env: { K: 'v' } })
    expect(tmuxBackend.respawn).not.toHaveBeenCalled()
    ptyBackend.respawn.mockResolvedValueOnce({ state: 'failed', dispatch: 'not_started', reason: PANE_CHANGED } as never)
    expect(await terminals.respawn(pty, { argv: ['claude'] }, {}, 'a1')).toEqual({ ok: false, reason: PANE_CHANGED })
    const afterExit = { command: ['pwsh.exe'] }
    await terminals.respawn(pty, { argv: ['claude'], paneLaunch: { cwd: 'C:\\work', afterExit } }, {}, 'a1')
    expect(ptyBackend.respawn).toHaveBeenLastCalledWith(pty, { command: ['claude'], cwd: 'C:\\work', afterExit })
  })

  // Windows gives a pane variables of its own, and an agent on an added account was brought back without its folder.
  it("a launch's environment stays beside what its pane adds, and wins but for PATH", async () => {
    const { terminals, ptyBackend } = setup()
    // PATH is the pane's: Windows reads both spellings as one name, and the host kept either by chance.
    const launch = { argv: ['claude'], env: { PATH: 'C:\\tools', CLAUDE_CONFIG_DIR: 'C:\\acct', K: 'launch' }, paneLaunch: { cwd: 'C:\\work', env: { Path: 'C:\\node', K: 'pane' } } }
    const env = { Path: 'C:\\node', CLAUDE_CONFIG_DIR: 'C:\\acct', K: 'launch' }
    await terminals.createPane(entry([pty]), launch)
    expect(ptyBackend.create).toHaveBeenLastCalledWith(expect.objectContaining({ env, cwd: 'C:\\work' }))
    await terminals.respawn(pty, launch, {}, 'a1')
    expect(ptyBackend.respawn).toHaveBeenLastCalledWith(pty, expect.objectContaining({ env, cwd: 'C:\\work' }))
    // A pane with none of its own leaves the launch's.
    await terminals.createPane(entry([pty]), { ...launch, paneLaunch: { env: { K: 'pane' } } })
    expect(ptyBackend.create).toHaveBeenLastCalledWith(expect.objectContaining({ env: launch.env }))
    await terminals.createPane(entry([pty]), { argv: ['claude'], paneLaunch: { env: { K: 'pane' } } })
    expect(ptyBackend.create).toHaveBeenLastCalledWith(expect.objectContaining({ env: { K: 'pane' } }))
  })

  it('refuses, never guesses, for a pane whose backend went', async () => {
    const { terminals, backendFor } = setup()
    backendFor.mockReturnValue(undefined as unknown as TerminalBackend)
    await expect(terminals.paneState(pty, 'a1')).rejects.toThrow('no terminal backend restores ptyhost:p1:%3')
    await expect(terminals.createPane(entry([pty]), { argv: [] })).rejects.toThrow('no terminal backend restores this harness')
  })
})
