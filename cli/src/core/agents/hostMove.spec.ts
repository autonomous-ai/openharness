import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

import type { RegisteredSession } from '../../lib/registry.js'
import type { RestartAgentDeps } from '../../lib/restartAgent.js'
import type { RestoreLaunch } from '../../lib/restoreAgents.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import type { ProcessIdentity, TerminalRuntimeRef } from '../../lib/terminalTypes.js'
import { paneServers } from '../../lib/paneServers.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { MoveGate } from '../../lib/hostMove/gate.js'
import { MOVE_MARKER_ENV } from '../../lib/hostMove/moveAgent.js'
import { SEED_HISTORY_LINES } from '../../lib/hostMove/seed.js'
import { createHostMove, hostMoveDeps, moveWaitingArgv, type HostMoveWiring } from './hostMove.js'

const OLD: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2', paneId: '%1' }
const NEW: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2-1.2.3', paneId: '%7' }
const OLD_ID: ProcessIdentity = { pid: 42, executable: 'claude', startMarker: 'old' }
const NEW_ID: ProcessIdentity = { pid: 43, executable: 'claude', startMarker: 'new' }

function session(): RegisteredSession {
  return {
    agentId: 'a1', sessionId: 's1', engine: 'claude', cwd: '/w', runtimes: [OLD], tmuxPane: '%1', registeredAt: 1,
    processIdentity: { ...OLD_ID }, permissionMode: null,
  } as unknown as RegisteredSession
}

const OVERRIDES = { env: { GRID: '1' }, extraArgs: ['--grid'], clearEnv: [] }
/** The grid the move's launch puts the engine on (core/agents/restoreLaunch.ts, from its launch record). */
const GRID = { baseUrl: 'https://saved.example/now/v1', model: 'm' }
function deferredLaunch(prepare = vi.fn(), grid: RestoreLaunch['grid'] = GRID): RestoreLaunch {
  return {
    argv: ['claude', '--resume', 's1'],
    grid,
    paneLaunch: { afterExit: ['pwsh'], clearInherited: ['ANTHROPIC_API_KEY'] } as unknown as RestoreLaunch['paneLaunch'],
    deferred: { prepare, overrides: OVERRIDES, permission: { permissionMode: 'plan', bypassPermission: false } },
  }
}

function backend(): TerminalBackend & Record<string, ReturnType<typeof vi.fn>> {
  return {
    name: 'ptyhost',
    holdOpen: vi.fn(async () => ({ state: 'succeeded', dispatch: 'executed' })),
    respawn: vi.fn(async () => ({ state: 'succeeded', dispatch: 'executed' })),
    releaseHold: vi.fn(async () => {}),
    kill: vi.fn(async () => ({ state: 'succeeded', dispatch: 'executed' })),
    create: vi.fn(async () => ({ state: 'succeeded', dispatch: 'executed', runtime: NEW })),
  } as unknown as TerminalBackend & Record<string, ReturnType<typeof vi.fn>>
}

function wiring(overrides: Partial<HostMoveWiring> = {}) {
  const row = session()
  const old = backend()
  const target = backend()
  const swapDeps = {
    holdOpen: vi.fn(async () => ({ ok: true })),
    terminate: vi.fn(async () => 'terminated' as const),
    respawn: vi.fn(async () => ({ ok: true })),
    waitForProcess: vi.fn(async () => ({ ...OLD_ID, pid: 44 })),
    engineEnded: vi.fn(async () => true),
    buildArgv: vi.fn(() => ['claude', '--resume', 's1']),
    server: vi.fn(async () => '4242:1766000000'),
    prepareResume: vi.fn(),
    log: vi.fn(),
  } satisfies RestartAgentDeps
  const releases: Array<ReturnType<typeof vi.fn>> = []
  const w: HostMoveWiring = {
    registry: {
      byAgent: vi.fn(() => row),
      clearProcessIdentity: vi.fn((_id: string, awaited?: string | true) => { row.processIdentity = null; if (awaited) row.awaitsEngine = awaited; else delete row.awaitsEngine; return true }),
      updateProcessIdentity: vi.fn((_id: string, identity: RegisteredSession['processIdentity']) => { row.processIdentity = identity; delete row.awaitsEngine; return true }),
      putBackPaneLaunch: vi.fn(() => true),
      confirmLaunch: vi.fn<HostMoveWiring['registry']['confirmLaunch']>(async (_id, input, authority) => {
        if (authority?.current?.() === false) return { state: 'not-published' }
        Object.assign(row, input, { active: true, launch: { state: 'ready' } })
        if (input.runtimes) row.primaryRuntimeKey = terminalRouteKey(input.runtimes[0]!)
        return { state: 'confirmed', entry: structuredClone(row) }
      }),
    },
    terminals: {
      backendFor: vi.fn((runtime: TerminalRuntimeRef) => terminalRouteKey(runtime) === terminalRouteKey(OLD) ? old : target),
      capture: vi.fn(async () => ({ state: 'succeeded' as const, value: 'history' })),
    },
    createBackend: () => target,
    restore: {
      respawn: vi.fn(async () => ({ ok: true })),
      probeProcess: vi.fn(async () => NEW_ID),
    },
    buildLaunch: vi.fn(async () => deferredLaunch()),
    paneSwapDeps: vi.fn(() => swapDeps) as unknown as HostMoveWiring['paneSwapDeps'],
    retarget: vi.fn(async () => {}),
    gate: new MoveGate(),
    eligible: vi.fn(() => true),
    holdRoute: vi.fn(() => { const release = vi.fn(); releases.push(release); return release }),
    announce: vi.fn(),
    refreshGridAssignment: vi.fn(),
    invalidateControl: vi.fn(),
    waitingArgv: () => ['wait'],
    log: vi.fn(),
    ...overrides,
  }
  return { w, row, old, target, swapDeps, releases }
}

describe('the move, wired to the core', () => {
  it.each(['same', 'gone', 'replaced', 'executable'] as const)('refreshes the exact destination before publishing: %s', async proof => {
    const { w, row } = wiring()
    const publish = vi.mocked(w.registry.confirmLaunch).getMockImplementation()!
    vi.mocked(w.registry.confirmLaunch).mockImplementation(async (id, input, authority) => {
      await authority?.refresh?.()
      return publish(id, input, authority)
    })
    vi.mocked(w.restore.probeProcess).mockResolvedValue(proof === 'gone' ? null : proof === 'replaced' ? OLD_ID
      : proof === 'executable' ? { ...NEW_ID, executable: 'another' } : NEW_ID)
    const deps = hostMoveDeps(row, () => true, w)
    if (proof === 'same') expect(await deps.swap('a1', NEW, NEW_ID)).toMatchObject({ state: 'confirmed' })
    else {
      await expect(deps.swap('a1', NEW, NEW_ID)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(row.runtimes).toEqual([OLD])
      expect(w.invalidateControl).not.toHaveBeenCalled()
      deps.complete()
      expect(w.announce).not.toHaveBeenCalled()
    }
  })

  const STARTED: ProcessIdentity = { ...NEW_ID, executable: 'node' }
  const refreshing = (w: HostMoveWiring) => {
    const publish = vi.mocked(w.registry.confirmLaunch).getMockImplementation()!
    vi.mocked(w.registry.confirmLaunch).mockImplementation(async (id, input, authority) => { await authority?.refresh?.(); return publish(id, input, authority) })
  }

  it('publishes a destination engine that named itself between the look and the refresh, under its new name', async () => {
    const { w, row } = wiring()
    refreshing(w) // probeProcess answers NEW_ID: `claude`
    const deps = hostMoveDeps(row, () => true, w)
    expect(await deps.swap('a1', NEW, STARTED)).toMatchObject({ state: 'confirmed', entry: { processIdentity: NEW_ID, runtimes: [NEW] } })
    const calls = vi.mocked(w.registry.confirmLaunch).mock.calls
    expect(calls.map(call => call[1].processIdentity)).toEqual([STARTED, NEW_ID])
    expect(calls.map(call => call[1].runtimes)).toEqual([[NEW], [NEW]])
    expect(calls[0]![2]!.expires).toEqual(expect.any(Number))
    expect(calls[1]![2]!.expires).toBe(calls[0]![2]!.expires)
    expect(w.restore.probeProcess).toHaveBeenCalledWith(NEW, 'claude', 'a1')
    expect(w.invalidateControl).toHaveBeenCalledExactlyOnceWith('a1')
    expect(w.log).toHaveBeenCalledWith('[move] publication · engine renamed · a1')
    deps.complete()
    expect(w.announce).toHaveBeenCalledWith(expect.objectContaining({ processIdentity: NEW_ID }))
  })

  it.each([['pid', { pid: 99 }], ['start', { startMarker: 'other' }]] as const)('still refuses a destination Node runtime whose %s changed', async (_what, change) => {
    const { w, row } = wiring()
    refreshing(w)
    vi.mocked(w.restore.probeProcess).mockResolvedValue({ ...NEW_ID, ...change })
    const deps = hostMoveDeps(row, () => true, w)
    await expect(deps.swap('a1', NEW, STARTED)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
    expect(w.registry.confirmLaunch).toHaveBeenCalledTimes(1)
    expect(row.runtimes).toEqual([OLD])
    expect(w.invalidateControl).not.toHaveBeenCalled()
    expect(w.log).not.toHaveBeenCalled()
  })

  it('carries the original move and backend authority to a waiting pane kill', async () => {
    const { w, row, target } = wiring()
    let live = true
    const deps = hostMoveDeps(row, () => live, w)
    vi.mocked(target.kill).mockImplementation(async (_runtime, current) => {
      expect(current?.()).toBe(true)
      live = false
      expect(current?.()).toBe(false)
      live = true
      vi.mocked(w.terminals.backendFor).mockReturnValue(undefined)
      expect(current?.()).toBe(false)
      return { state: 'failed', dispatch: 'not_started', reason: 'changed' }
    })
    expect(await deps.killPane(NEW)).toBe(false)
  })

  it('holds routes with the reconciler, with no auto-release, and hands back that hold\'s own release', () => {
    const { w, releases } = wiring()
    const deps = hostMoveDeps(session(), () => true, w)
    // The eligibility asked before the stop is the core's, of this agent.
    vi.mocked(w.eligible).mockReturnValueOnce(false)
    expect(deps.eligible()).toBe(false)
    expect(w.eligible).toHaveBeenCalledWith('a1')
    const release = deps.holdRoute(terminalRouteKey(OLD))
    expect(w.holdRoute).toHaveBeenCalledWith(terminalRouteKey(OLD), null)
    expect(release).toBe(releases[0])
  })

  it('captures the old pane with its history and colours, and opens the new pane waiting, marked and seeded', async () => {
    const { w, target } = wiring()
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.capture(session())).toBe('history')
    expect(w.terminals.capture).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1' }), { historyLines: SEED_HISTORY_LINES, ansi: true })
    expect(await deps.createSeeded(session(), 'seed')).toEqual({ ok: true, runtime: NEW })
    expect(target.create).toHaveBeenCalledWith(expect.objectContaining({
      command: ['wait'], cwd: '/w', env: { [MOVE_MARKER_ENV]: 'a1' }, seed: 'seed', current: expect.any(Function),
    }))
  })

  it('remembers the tmux server a pane was made on, over the one the agent had under that number before', async () => {
    const { w, target } = wiring()
    const pane: TerminalRuntimeRef = { backend: 'tmux', paneId: '%1' }
    paneServers.made('a1', pane, '10:1')
    // Its row names a pane of another host since: the old server is still known.
    paneServers.keep([session()])
    vi.mocked(target.create).mockResolvedValue({ state: 'succeeded', dispatch: 'executed', runtime: pane, server: '20:2' })
    expect(await hostMoveDeps(session(), () => true, w).createSeeded(session(), 'seed')).toEqual({ ok: true, runtime: pane })
    expect(paneServers.of('a1', pane)).toBe('20:2')
    paneServers.keep([])
  })

  it('starts the engine in the new pane with the whole launch, its Windows pane launch included', async () => {
    const { w } = wiring()
    let live = true
    const deps = hostMoveDeps(session(), () => live, w)
    const launch = deferredLaunch()
    await deps.respawn(NEW, launch)
    expect(w.restore.respawn).toHaveBeenCalledWith(NEW, launch, { current: expect.any(Function) }, 'a1')
    const control = vi.mocked(w.restore.respawn).mock.calls[0]![2]!
    expect(control.current!()).toBe(true)
    live = false
    expect(control.current!()).toBe(false)
  })

  it('publishes the row before completion announces it', async () => {
    const { w, row } = wiring()
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.swap('a1', NEW, NEW_ID)).toMatchObject({ state: 'confirmed' })
    expect(row.runtimes).toEqual([NEW])
    expect(row.processIdentity).toEqual(NEW_ID)
    expect(w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ runtimes: [NEW], processIdentity: NEW_ID }), expect.anything())
    expect(w.invalidateControl).toHaveBeenCalledWith('a1')
    expect(w.announce).not.toHaveBeenCalled()
    deps.complete()
    expect(w.announce).toHaveBeenCalledWith(row)
  })

  it('keeps resume-only fallback and an omitted permission mode on the old pane', async () => {
    const launch = deferredLaunch()
    launch.deferred!.permission.permissionMode = undefined
    const { w, row } = wiring({ buildLaunch: vi.fn(async () => launch) })
    row.resumeOnly = true
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(true)
    expect(w.paneSwapDeps).toHaveBeenCalledWith(expect.objectContaining({ resumeOnly: true }), expect.anything(), OVERRIDES, null, expect.any(Function), undefined, expect.objectContaining({ resumeOnly: true }))
    expect(w.registry.confirmLaunch).toHaveBeenCalled()
  })

  it('writes on the row the grid the move\'s launch puts the engine on, in the new pane or back in the old', async () => {
    for (const grid of [GRID, null]) {
      const moved = wiring({ buildLaunch: vi.fn(async () => deferredLaunch(vi.fn(), grid)) })
      const deps = hostMoveDeps(moved.row, () => true, moved.w)
      await deps.buildLaunch(moved.row, { resumeSessionId: 's1', current: () => true, prepare: false })
      await deps.swap('a1', NEW, NEW_ID)
      expect(moved.w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: NEW_ID, grid }), expect.anything())
      const back = wiring({ buildLaunch: vi.fn(async () => deferredLaunch(vi.fn(), grid)) })
      const fallback = hostMoveDeps(back.row, () => true, back.w)
      await fallback.buildLaunch(back.row, { resumeSessionId: 's1', current: () => true, prepare: false })
      expect(await fallback.relaunchOld(back.row)).toBe(true)
      expect(back.w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: { ...OLD_ID, pid: 44 }, grid }), expect.anything())
    }
  })

  it('writes on the row the home the move\'s launch puts the engine in, in the new pane or back in the old (#6416)', async () => {
    const home = { home: null, transcriptPath: '/homes/default/conversation.jsonl', resumeOnly: false }
    const built = async () => ({ ...deferredLaunch(vi.fn(), null), home })
    const moved = wiring({ buildLaunch: vi.fn(built) }), deps = hostMoveDeps(moved.row, () => true, moved.w)
    await deps.buildLaunch(moved.row, { resumeSessionId: 's1', current: () => true, prepare: false })
    await deps.swap('a1', NEW, NEW_ID)
    const back = wiring({ buildLaunch: vi.fn(built) }), fallback = hostMoveDeps(back.row, () => true, back.w)
    await fallback.buildLaunch(back.row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await fallback.relaunchOld(back.row)).toBe(true)
    for (const { w } of [moved, back]) expect(w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ home }), expect.anything())
  })

  it('does not announce an unpublished row', async () => {
    const { w } = wiring()
    vi.mocked(w.registry.confirmLaunch).mockResolvedValue({ state: 'not-published' })
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.swap('a1', NEW, NEW_ID)).toEqual({ state: 'not-published' })
    deps.complete()
    expect(w.announce).not.toHaveBeenCalled()
  })

  it('marks the old pane\'s new engine in the file it opens, where the launch is in another home than its row names (#6398)', async () => {
    const { w, row } = wiring({ buildLaunch: vi.fn(async () => ({ ...deferredLaunch(), home: { home: null, transcriptPath: '/default/s1.jsonl', resumeOnly: false } })) })
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(true)
    const [recorded, , , , , into, reopens] = vi.mocked(w.paneSwapDeps).mock.calls.at(-1)!
    expect([recorded.transcriptPath, into, reopens?.sessionId, reopens?.transcriptPath]).toEqual([row.transcriptPath, undefined, 's1', '/default/s1.jsonl'])
  })

  it('stops the process the row recorded when the move began, keeping its pane', async () => {
    const { w, row, swapDeps, old } = wiring()
    const deps = hostMoveDeps(row, () => true, w)
    expect(await deps.stopEngine(row)).toBe('terminated')
    const [target, place] = vi.mocked(w.paneSwapDeps).mock.calls[0]!
    expect(target.processIdentity).toEqual(OLD_ID)
    expect(place).toEqual({ backend: old, runtime: OLD })
    expect(swapDeps.holdOpen).toHaveBeenCalled()
    expect(swapDeps.holdOpen.mock.invocationCallOrder[0]).toBeLessThan(swapDeps.terminate.mock.invocationCallOrder[0]!)
  })

  it('a pane that cannot be kept open is not stopped', async () => {
    const { w, swapDeps } = wiring()
    swapDeps.holdOpen.mockResolvedValue({ ok: false, reason: 'gone' } as never)
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.stopEngine(session())).toBe('failed')
    expect(swapDeps.terminate).not.toHaveBeenCalled()
  })

  it('a pane that could not be kept open is logged by its reason\'s length', async () => {
    const { w, swapDeps } = wiring()
    swapDeps.holdOpen.mockResolvedValue({ ok: false, reason: '/Users/sentinel' } as never)
    expect(await hostMoveDeps(session(), () => true, w).stopEngine(session())).toBe('failed')
    const lines = vi.mocked(w.log).mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain('[terminal] move a1: could not keep the old pane open (text(15))')
  })

  it('does not stop a selected process after its owner changes while the pane hold is acquired', async () => {
    const { w, row, swapDeps } = wiring()
    const deps = hostMoveDeps(row, () => true, w)
    swapDeps.holdOpen.mockImplementationOnce(async () => { row.processIdentity = { ...OLD_ID, pid: 99 }; return { ok: true } })
    expect(await deps.stopEngine(row)).toBe('failed')
    expect(swapDeps.terminate).not.toHaveBeenCalled()
  })

  it('prepares the conversation with what the launch was built with, without asking for overrides again', async () => {
    const prepare = vi.fn()
    const { w } = wiring({ buildLaunch: vi.fn(async () => deferredLaunch(prepare)) })
    const deps = hostMoveDeps(session(), () => true, w)
    await expect(deps.prepareResume(session(), () => true)).rejects.toThrow()
    await deps.buildLaunch(session(), { resumeSessionId: 's1', current: () => true, prepare: false })
    await deps.prepareResume(session(), () => true)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(w.buildLaunch).toHaveBeenCalledTimes(1)
  })

  it('relaunches in the old pane with the launch\'s own overrides, and the row keeps the old pane', async () => {
    const prepare = vi.fn()
    const { w, swapDeps, old, row } = wiring({ buildLaunch: vi.fn(async () => deferredLaunch(prepare)) })
    const deps = hostMoveDeps(row, () => true, w)
    // No launch yet: nothing to relaunch with.
    expect(await deps.relaunchOld(row)).toBe(false)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    await deps.prepareResume(row, () => true)
    expect(await deps.relaunchOld(row)).toBe(true)
    const [, place, overrides, permissionMode] = vi.mocked(w.paneSwapDeps).mock.calls.at(-1)!
    expect(place).toEqual({ backend: old, runtime: OLD })
    expect(overrides).toBe(OVERRIDES)
    expect(permissionMode).toBe('plan')
    expect(swapDeps.respawn).toHaveBeenCalled()
    // Prepared already, before the stop: not prepared twice.
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(swapDeps.prepareResume).not.toHaveBeenCalled()
    // Committed as a restart commits (`commitRelaunchedEngine`): its process with no gateway and the launch's grid,
    // active, the pane released, announced, and its grid assignment refreshed.
    expect(w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: { ...OLD_ID, pid: 44 }, grid: GRID }), expect.anything())
    expect(w.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.anything(), expect.anything())
    expect(old.releaseHold).toHaveBeenCalledWith(OLD, expect.any(Function), undefined)
    expect(w.announce).toHaveBeenCalled()
    expect(w.refreshGridAssignment).toHaveBeenCalledWith(row)
  })

  it('a relaunch cancelled once the row has its engine still says the engine came back', async () => {
    const { w, old, row } = wiring()
    let live = true
    vi.mocked(old.releaseHold).mockImplementation(async () => { live = false })
    const deps = hostMoveDeps(row, () => live, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(true)
    expect(w.registry.confirmLaunch).toHaveBeenCalled()
    expect(w.announce).not.toHaveBeenCalled()
  })

  it('a relaunch whose engine does not come back says so', async () => {
    const { w, swapDeps, row } = wiring()
    swapDeps.waitForProcess.mockResolvedValue(null as never)
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(false)
    expect(w.registry.confirmLaunch).not.toHaveBeenCalled()
  })

  // #6146: as a restart's, the engine that comes up later in the old pane is this agent's.
  it.each(['starting', 'held'] as const)('after a relaunch whose engine was not seen, %s, the row names the process it should', async (left) => {
    const { w, swapDeps, row } = wiring()
    vi.mocked(w.paneSwapDeps).mockReturnValue({ ...swapDeps, waitForProcess: async () => null, engineEnded: async () => false, heldShell: async () => left === 'held' } as never)
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(false)
    expect(swapDeps.respawn).toHaveBeenCalledOnce()
    expect([row.processIdentity, row.awaitsEngine]).toEqual(left === 'starting' ? [null, '4242:1766000000'] : [OLD_ID, undefined])
  })

  it('a relaunch in the old pane that failed is logged by its code, or its detail\'s length', async () => {
    const { w, swapDeps, row } = wiring()
    vi.mocked(w.paneSwapDeps).mockReturnValueOnce({ ...swapDeps, launchRefusal: () => 'refused in /Users/sentinel.' } as never)
    swapDeps.waitForProcess.mockResolvedValue(null as never)
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(row)).toBe(false)
    expect(await deps.relaunchOld(row)).toBe(false)
    const lines = vi.mocked(w.log).mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain('[terminal] move a1: the relaunch in the old pane failed: ENGINE_LAUNCH_REFUSED')
    expect(lines).toContain(`[terminal] move a1: the relaunch in the old pane failed: text(${'claude did not come back up after restart'.length})`)
  })

  it('closes a pane on its own backend, and says whether it is gone', async () => {
    const { w, target } = wiring()
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.killPane(NEW)).toBe(true)
    vi.mocked(target.kill).mockResolvedValue({ state: 'failed', dispatch: 'rejected', reason: 'busy' })
    expect(await deps.killPane(NEW)).toBe(false)
    await deps.releaseHold(NEW)
    expect(target.releaseHold).toHaveBeenCalledWith(NEW, expect.any(Function), undefined)
  })

  it('closes the old pane on the server it was on as the move began, once the row names it no more', async () => {
    const { w, target, row } = wiring()
    paneServers.made('a1', OLD, '41:9')
    paneServers.keep([row])
    const deps = hostMoveDeps(row, () => true, w)
    paneServers.keep([{ agentId: 'a1', runtimes: [NEW] }])
    expect(paneServers.of('a1', OLD)).toBeUndefined()
    vi.mocked(w.terminals.backendFor).mockReturnValue(target)
    expect(await deps.killPane(OLD)).toBe(true)
    expect(target.kill).toHaveBeenCalledWith(OLD, expect.any(Function), '41:9')
  })

  it('the new pane waits printing nothing over its seed', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const argv = moveWaitingArgv(platform)
      expect(argv.join(' '), platform).not.toMatch(/printf|stdout|echo/)
    }
    expect(moveWaitingArgv('win32')[1]).toBe('-e')
  })

  // Node on Windows hears the console's close as SIGHUP (libuv src/win/signal.c), the close the respawn that starts
  // the engine sends. A signal here; on Windows, Node's kill is TerminateProcess.
  it.skipIf(process.platform === 'win32')('on Windows, the new pane ends on a hangup, as it does elsewhere', async () => {
    const [, flag, script, ...rest] = moveWaitingArgv('win32')
    // It prints nothing, so this copy prints a line once its listeners are on: a hangup sent before them would end
    // Node before the script ran.
    const child = spawn(process.execPath, [flag!, `${script};process.stdout.write("\\n")`, ...rest], { stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)))
    let bound: NodeJS.Timeout | undefined
    try {
      expect(await Promise.race([once(child.stdout, 'data').then(() => 'listening'), ended])).toBe('listening')
      child.kill('SIGHUP')
      const stillRunning = new Promise<string>((resolve) => { bound = setTimeout(resolve, 5_000, 'still running after 5 s') })
      expect(await Promise.race([ended, stillRunning])).toBe('SIGHUP')
    } finally {
      clearTimeout(bound)
      child.kill('SIGKILL')
    }
  })

  // Ctrl-C in the new pane before the engine starts there must not end it. A signal here, as above. It prints nothing,
  // so this copy says when its listeners are on and when its handler has taken the interrupt: once it has, the pane
  // lives on. A second signal sent behind it is no order (lib/windows/engineStart.spec.ts).
  it.skipIf(process.platform === 'win32')('on Windows, the new pane keeps waiting through an interrupt', async () => {
    const [, flag, script, ...rest] = moveWaitingArgv('win32')
    const telling = script!.replace('process.on(s,()=>{})', 'process.on(s,()=>process.stdout.write(s+"\\n"))')
    expect(telling).not.toBe(script)
    const child = spawn(process.execPath, [flag!, `${telling};process.stdout.write("listening\\n")`, ...rest], { stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise<string>((resolve) => child.once('exit', (_code, signal) => resolve(`ended by ${signal}`)))
    let output = ''
    const waiting: Array<() => void> = []
    child.stdout.on('data', (chunk: Buffer) => { output += chunk; for (const wake of waiting.splice(0)) wake() })
    const said = async (text: string) => {
      while (!output.includes(text)) await new Promise<void>((resolve) => waiting.push(resolve))
      return output
    }
    try {
      expect(await Promise.race([said('listening\n'), ended])).toBe('listening\n')
      child.kill('SIGINT')
      expect(await Promise.race([said('SIGINT'), ended])).toBe('listening\nSIGINT\n')
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()
    } finally { child.kill('SIGKILL') }
  })
})

describe('the move, wired to the core: the paths that do not go through', () => {
  it('reads no history from a pane that cannot be captured, and probes the new pane\'s engine', async () => {
    const { w } = wiring()
    vi.mocked(w.terminals.capture).mockResolvedValue({ state: 'failed', dispatch: 'rejected', reason: 'gone' } as never)
    const deps = hostMoveDeps(session(), () => true, w)
    expect(await deps.capture(session())).toBeNull()
    expect(await deps.probeProcess(NEW, 'claude')).toEqual(NEW_ID)
    expect(w.restore.probeProcess).toHaveBeenCalledWith(NEW, 'claude', 'a1')
    await deps.retarget('a1', NEW)
    expect(w.retarget).toHaveBeenCalledWith('a1', NEW)
    deps.log('a line')
    expect(w.log).toHaveBeenCalledWith('a line')
  })

  it('opens no pane without a target host, and says why a host refused one', async () => {
    const none = wiring({ createBackend: () => null })
    expect(await hostMoveDeps(session(), () => true, none.w).createSeeded(session(), 'seed')).toEqual({ ok: false, reason: 'no target host' })
    const { w, target } = wiring()
    vi.mocked(target.create).mockResolvedValue({ state: 'failed', dispatch: 'rejected', reason: 'full' } as never)
    expect(await hostMoveDeps(session(), () => true, w).createSeeded(session(), 'seed')).toEqual({ ok: false, reason: 'full' })
  })

  it('does not stop an engine whose pane has no backend, and names a hold failure that gave no reason', async () => {
    const lost = wiring()
    vi.mocked(lost.w.terminals.backendFor).mockReturnValue(undefined as never)
    expect(await hostMoveDeps(session(), () => true, lost.w).stopEngine(session())).toBe('failed')
    expect(lost.w.paneSwapDeps).not.toHaveBeenCalled()
    const { w, swapDeps } = wiring()
    swapDeps.holdOpen.mockResolvedValue({ ok: false } as never)
    expect(await hostMoveDeps(session(), () => true, w).stopEngine(session())).toBe('failed')
    expect(vi.mocked(w.log).mock.calls.flat().join('\n')).toContain('(UNKNOWN)')
  })

  it('preserves a publication failure and refuses a confirmed row that is no longer owned', async () => {
    const failed = wiring()
    const error = new Error('registry publication unavailable')
    vi.mocked(failed.w.registry.confirmLaunch).mockRejectedValue(error)
    await expect(hostMoveDeps(session(), () => true, failed.w).swap('a1', NEW, NEW_ID)).rejects.toBe(error)
    expect(failed.w.announce).not.toHaveBeenCalled()
    const gone = wiring()
    vi.mocked(gone.w.registry.confirmLaunch).mockResolvedValue({ state: 'confirmed', entry: null })
    const deps = hostMoveDeps(session(), () => true, gone.w)
    await deps.swap('a1', NEW, NEW_ID)
    deps.complete()
    expect(gone.w.announce).not.toHaveBeenCalled()
    const plain = wiring({ refreshGridAssignment: undefined })
    const ready = hostMoveDeps(session(), () => true, plain.w)
    await ready.swap('a1', NEW, NEW_ID)
    ready.complete()
    expect(plain.w.announce).toHaveBeenCalled()
  })

  it('releases no hold on a pane with no backend', async () => {
    const { w } = wiring()
    vi.mocked(w.terminals.backendFor).mockReturnValue(undefined as never)
    const deps = hostMoveDeps(session(), () => true, w)
    await expect(deps.releaseHold(NEW)).rejects.toThrow('no backend for the new pane')
    expect(await deps.killPane(NEW)).toBe(false)
  })

  it('relaunches a resume-only, bypassing agent that was never prepared, and says when the relaunch fails or the row is gone', async () => {
    const prepare = vi.fn()
    const launch = deferredLaunch(prepare)
    launch.deferred!.permission = { bypassPermission: true } as never
    const row = { ...session(), resumeOnly: true } as RegisteredSession
    const { w, swapDeps } = wiring({ buildLaunch: vi.fn(async () => launch) })
    const deps = hostMoveDeps(row, () => true, w)
    await deps.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    // The row is gone once the engine is back: not a failure of the relaunch.
    vi.mocked(w.registry.byAgent).mockReturnValue(undefined)
    expect(await deps.relaunchOld(row)).toBe(false)
    expect(w.paneSwapDeps).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    // A relaunch cancelled before the row learned the engine.
    expect(await hostMoveDeps(row, () => false, w).relaunchOld(row)).toBe(false)
    expect(swapDeps.waitForProcess).not.toHaveBeenCalled()
  })

  it('has nothing to relaunch without a conversation, or for a pane with no backend', async () => {
    const bare = { ...session(), sessionId: undefined } as unknown as RegisteredSession
    const { w } = wiring()
    const deps = hostMoveDeps(bare, () => true, w)
    await deps.buildLaunch(bare, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await deps.relaunchOld(bare)).toBe(false)
    const refused = wiring({ buildLaunch: vi.fn(async () => ({ error: 'no' }) as never) })
    const d2 = hostMoveDeps(session(), () => true, refused.w)
    expect(await d2.buildLaunch(session(), { resumeSessionId: 's1', current: () => true, prepare: false })).toEqual({ error: 'no' })
    expect(await d2.relaunchOld(session())).toBe(false)
  })

  it('createHostMove runs a move of a snapshot of the row, and a row with no conversation is not moved', async () => {
    const { w } = wiring()
    const bare = { ...session(), sessionId: undefined } as unknown as RegisteredSession
    expect(await createHostMove(w)(bare, () => true)).toEqual({ moved: false, reason: 'no conversation to resume', fellBack: false })
  })
})
