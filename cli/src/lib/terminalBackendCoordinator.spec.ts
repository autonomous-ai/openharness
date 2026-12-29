import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from './registry.js'
import { paneServers } from './paneServers.js'
import type { TerminalBackend } from './terminalBackend.js'
import { prepareTerminalBackends, TerminalBackendCoordinator, terminalLogicalKey } from './terminalBackendCoordinator.js'
import { TMUX_KEYS } from './terminalKeys.js'
import { terminalRouteKey } from './terminalRuntime.js'
import { TERMINAL_LEASE_REFUSED, type SubmitOptions, type TerminalPaneRead, type TerminalRuntimeRef, type TerminalStreamHandle, type TerminalStreamSink } from './terminalTypes.js'

const tmux: TerminalRuntimeRef = { backend: 'tmux', paneId: '%1' }
const second: TerminalRuntimeRef = { backend: 'tmux', paneId: '%2' }

function session(): RegisteredSession {
  return {
    schemaVersion: 2, active: true, agentId: 'agent-1', sessionId: 's1', boundAt: 1, engine: 'claude', transcriptPath: null,
    projectDir: 'work', cwd: '/work', runtimes: [tmux, second], primaryRuntimeKey: terminalRouteKey(tmux), tmuxPane: '%1',
    source: null, title: null, model: null, cliVersion: null,
    processIdentity: { pid: 42, executable: 'claude', startMarker: 'Sat Aug 15 10:00:00 2026' },
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
  }
}

function backend(instanceId: string, submit: TerminalBackend['submitText']): TerminalBackend {
  return {
    name: 'tmux', instanceId, prepare: vi.fn(), capabilities: vi.fn(),
    create: vi.fn(), kill: vi.fn(), inventory: vi.fn(),
    validate: vi.fn(async () => ({ state: 'alive' as const })), capture: vi.fn(), typeLiteral: vi.fn(), submitText: submit,
    sendKey: vi.fn(), setTitle: vi.fn(),
    releaseHold: vi.fn(), paneState: vi.fn(), paneInfo: vi.fn(), rootProcess: vi.fn(),
  }
}

function streamHandle(): TerminalStreamHandle {
  return {
    runtime: tmux,
    beginSnapshot: vi.fn(),
    snapshot: vi.fn(async () => ({
      state: 'succeeded' as const,
      value: { bytes: new Uint8Array(), cols: 80, rows: 24 },
    })),
    endSnapshot: vi.fn(),
    writeRaw: vi.fn(),
    pasteRaw: vi.fn(),
    resize: vi.fn(),
    scroll: vi.fn(),
    pauseOutput: vi.fn(),
    resumeOutput: vi.fn(),
    close: vi.fn(),
  }
}

/** A submit that answers `onFirst` on the first pane and succeeds on any other. */
function submitBy(onFirst: Awaited<ReturnType<TerminalBackend['submitText']>>) {
  return vi.fn(async (runtime: TerminalRuntimeRef) => runtime.paneId === tmux.paneId
    ? onFirst
    : { state: 'succeeded' as const, dispatch: 'executed' as const })
}

describe('TerminalBackendCoordinator', () => {
  afterEach(() => { paneServers.keep([]) })
  it.each(['leased', 'direct'] as const)('carries a revoked key predicate through the %s route', async route => {
    const native = backend('tmux:default', vi.fn())
    const allowed = () => false
    native.sendKey = vi.fn<TerminalBackend['sendKey']>(async (_runtime, _key, current) => current?.() === false
      ? { state: 'failed', dispatch: 'not_started', reason: 'revoked' }
      : { state: 'succeeded', dispatch: 'executed' })
    const coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    const row = session(), lease = await coordinator.acquireLease(row)
    expect(lease.state).toBe('succeeded')
    if (lease.state !== 'succeeded') throw new Error('fixture lease was refused')
    const result = route === 'leased' ? await coordinator.sendLegacyKeyLease(lease.value, 'Enter', allowed)
      : await coordinator.sendLegacyKey(row, 'Enter', allowed)
    expect(result).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    expect(native.sendKey).toHaveBeenCalledWith(expect.anything(), 'enter', allowed)
  })

  // A queued Codex question opens with the hint's Shift+arrow and its view's footer closes with one (#5520). Only
  // those two: no other shifted key is a door the core opens.
  it('names Shift+Left and Shift+Right for both backends, and no other shifted key (#5520)', async () => {
    expect(terminalLogicalKey('S-Left')).toBe('shift-left')
    expect(terminalLogicalKey('S-Right')).toBe('shift-right')
    expect(terminalLogicalKey('S-Up')).toBeNull()
    expect(terminalLogicalKey('S-Tab')).toBeNull()
    expect(TMUX_KEYS['shift-left']).toBe('S-Left')
    expect(TMUX_KEYS['shift-right']).toBe('S-Right')
    const native = backend('tmux:default', vi.fn())
    native.sendKey = vi.fn<TerminalBackend['sendKey']>(async () => ({ state: 'succeeded', dispatch: 'executed' }))
    const coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    expect(await coordinator.sendLegacyKey(session(), 'S-Left')).toMatchObject({ state: 'succeeded' })
    expect(native.sendKey).toHaveBeenCalledWith(expect.anything(), 'shift-left', undefined)
  })

  // An engine can bind an action to Alt+M. As two keys its Escape would cut the turn, so it is one key by name; no
  // other Alt key is a door the core opens (#6050).
  it('names Alt+M as one key for both backends, and no other Alt key (#6050)', async () => {
    expect(terminalLogicalKey('M-m')).toBe('alt-m')
    expect(terminalLogicalKey('M-x')).toBeNull()
    expect(terminalLogicalKey('M-M')).toBeNull()
    expect(TMUX_KEYS['alt-m']).toBe('M-m')
    const native = backend('tmux:default', vi.fn())
    native.sendKey = vi.fn<TerminalBackend['sendKey']>(async () => ({ state: 'succeeded', dispatch: 'executed' }))
    const coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    const lease = await coordinator.acquireLease(session())
    if (lease.state !== 'succeeded') throw new Error('fixture lease was refused')
    expect(await coordinator.sendLegacyKeyLease(lease.value, 'M-m')).toMatchObject({ state: 'succeeded' })
    expect(native.sendKey).toHaveBeenCalledWith(expect.anything(), 'alt-m', undefined)
  })

  // What every object inherits (`toString`, `constructor`, `__proto__`) is no key: found in the table, it was handed on
  // to the terminal as a function or an object.
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])('takes %s for no key, on either route', async name => {
    expect(terminalLogicalKey(name)).toBeNull()
    const native = backend('tmux:default', vi.fn())
    native.sendKey = vi.fn<TerminalBackend['sendKey']>(async () => ({ state: 'succeeded', dispatch: 'executed' }))
    const coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    const row = session(), lease = await coordinator.acquireLease(row)
    if (lease.state !== 'succeeded') throw new Error('fixture lease was refused')
    const unsupported = { state: 'failed', dispatch: 'not_started', reason: 'unsupported logical terminal key' }
    expect(await coordinator.sendLegacyKeyLease(lease.value, name)).toEqual(unsupported)
    expect(await coordinator.sendLegacyKey(row, name)).toEqual(unsupported)
    expect(native.sendKey).not.toHaveBeenCalled()
  })

  it('opens a retained terminal runtime even when engine discovery marked the agent dormant', async () => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    const handle = streamHandle()
    tmuxBackend.openStream = vi.fn(async () => ({ state: 'succeeded' as const, value: handle }))
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = session()
    current.active = false
    const sink: TerminalStreamSink = { onData: vi.fn(), onClose: vi.fn() }
    paneServers.made(current.agentId, tmux, '10:1')

    await expect(coordinator.openStream(current, { cols: 80, rows: 24 }, sink)).resolves.toEqual({
      state: 'succeeded', value: handle,
    })
    expect(tmuxBackend.openStream).toHaveBeenCalledWith(
      tmux,
      { engine: 'claude', processIdentity: current.processIdentity, server: '10:1' },
      { cols: 80, rows: 24 },
      sink,
      false,
    )
  })

  it('reports the backend failure when a dormant agent no longer has a terminal pane', async () => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    tmuxBackend.openStream = vi.fn(async () => ({ state: 'failed' as const, reason: 'tmux pane is unavailable' }))
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = session()
    current.active = false
    for (const runtime of current.runtimes) paneServers.made(current.agentId, runtime, '10:1')

    await expect(coordinator.openStream(
      current,
      { cols: 80, rows: 24 },
      { onData: vi.fn(), onClose: vi.fn() },
    )).resolves.toEqual({ state: 'failed', reason: 'tmux pane is unavailable' })
  })

  it('prefers the primary runtime\'s title among those a pass read', async () => {
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', vi.fn())], ['tmux'])
    const current = session()
    current.primaryRuntimeKey = terminalRouteKey(second)
    for (const runtime of current.runtimes) paneServers.made(current.agentId, runtime, '10:1')
    const first = [terminalRouteKey(tmux), { title: 'first title', server: '10:1' }] as const
    expect(coordinator.titleFor(current, new Map([first, [terminalRouteKey(second), { title: 'second title', server: '10:1' }]]))).toBe('second title')
    expect(coordinator.titleFor(current, new Map([first]))).toBe('first title')
    expect(coordinator.titleFor(current, new Map())).toBeUndefined()
    // Another server's pane of that number: somebody else's title.
    expect(coordinator.titleFor(current, new Map([first, [terminalRouteKey(second), { title: 'second title', server: '20:1' }]]))).toBe('first title')
  })

  it('fails over only when dispatch is proven not to have started', async () => {
    const submit = submitBy({ state: 'failed', dispatch: 'not_started', reason: 'missing' })
    const result = await new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux']).submitText(session(), 'hello')
    expect(result).toEqual({ state: 'succeeded', dispatch: 'executed' })
    expect(submit).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenLastCalledWith(second, 'hello', undefined)
  })

  it('never retries a possibly executed side effect', async () => {
    const submit = submitBy({ state: 'unknown', dispatch: 'possibly_executed', reason: 'lost response' })
    const result = await new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux']).submitText(session(), 'hello')
    expect(result).toMatchObject({ state: 'unknown', dispatch: 'possibly_executed' })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('allows read-only capture failover', async () => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    tmuxBackend.capture = vi.fn(async (runtime: TerminalRuntimeRef) => runtime.paneId === tmux.paneId
      ? { state: 'failed' as const, reason: 'capture failed' }
      : { state: 'succeeded' as const, value: 'screen' })
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = session()
    await expect(coordinator.capture(current)).resolves.toEqual({ state: 'succeeded', value: 'screen' })
    const acquired = await coordinator.acquireLease(current)
    expect(acquired.state).toBe('succeeded')
    if (acquired.state !== 'succeeded') return
    expect(coordinator.leaseIsCurrent(acquired.value, current)).toBe(true)
  })

  it.each(['terminal', 'claude'] as const)('captures a retained %s pane without enabling dormant engine controls', async engine => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    tmuxBackend.capture = vi.fn(async () => ({ state: 'succeeded' as const, value: 'saved screen' }))
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = { ...session(), engine, active: false }
    paneServers.made(current.agentId, tmux, '10:1')
    await expect(coordinator.capture(current)).resolves.toMatchObject({ state: 'failed' })
    await expect(coordinator.acquireLease(current)).resolves.toMatchObject({ state: 'failed' })
    await expect(coordinator.validate(current)).resolves.toMatchObject({ state: 'gone' })
    expect(tmuxBackend.capture).not.toHaveBeenCalled()
    await expect(coordinator.captureRetained(current, { historyLines: 2000 })).resolves.toEqual({
      state: 'succeeded', value: 'saved screen',
    })
    expect(tmuxBackend.capture).toHaveBeenCalledExactlyOnceWith(tmux, { historyLines: 2000 }, '10:1')
    expect(tmuxBackend.validate).not.toHaveBeenCalled()
    expect(current.active).toBe(false)
  })

  it('captures only retained routes and reports unavailable panes instead of inventing a snapshot', async () => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    const captures = vi.fn(async (runtime: TerminalRuntimeRef) => runtime.paneId === tmux.paneId
      ? { state: 'failed' as const, reason: 'pane unavailable' }
      : { state: 'succeeded' as const, value: '' })
    tmuxBackend.capture = captures
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = { ...session(), active: false }
    await expect(coordinator.captureRetained(current)).resolves.toEqual({ state: 'succeeded', value: '' })
    expect(captures.mock.calls.map(([runtime]) => runtime)).toEqual([tmux, second])
    current.runtimes = [tmux]
    await expect(coordinator.captureRetained(current)).resolves.toEqual({ state: 'failed', reason: 'pane unavailable' })
    coordinator.replaceBackends([])
    await expect(coordinator.captureRetained(current)).resolves.toMatchObject({ state: 'failed' })
    expect(captures).toHaveBeenCalledTimes(3)
  })

  it('routes a host added later (a guest\'s), and keeps it when the configured hosts are listed again', () => {
    const owner = backend('tmux:default', vi.fn())
    const guest = backend('ptyhost:p3-0.5.55-gu0123456789ab', vi.fn())
    const coordinator = new TerminalBackendCoordinator([owner], ['tmux'])
    const guestRuntime: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p3-0.5.55-gu0123456789ab', paneId: '%1' }
    coordinator.addBackend(guest)
    expect(coordinator.backendFor(guestRuntime)).toBe(guest)
    // The configured hosts re-listed (a tmux recovery) must not drop the guest's host.
    coordinator.replaceBackends([owner])
    expect(coordinator.backendFor(guestRuntime)).toBe(guest)
    expect(coordinator.instances()).toEqual([owner, guest])
    // A guest removed: its host is no longer this daemon's to route.
    coordinator.removeBackend(guest)
    expect(coordinator.backendFor(guestRuntime)).toBeUndefined()
  })

  it('uses lease-aware pre-dispatch fallback but never retries ambiguous completion', async () => {
    const tmuxBackend = backend('tmux:default', submitBy({ state: 'failed', dispatch: 'rejected', reason: 'rejected' }))
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = session()
    const acquired = await coordinator.acquireLease(current)
    expect(acquired.state).toBe('succeeded')
    if (acquired.state !== 'succeeded') return
    await expect(coordinator.submitTextForLease(current, acquired.value, 'hello')).resolves.toEqual({
      state: 'succeeded', dispatch: 'executed',
    })
    expect(acquired.value.runtime).toEqual(second)

    const ambiguous = submitBy({ state: 'unknown', dispatch: 'possibly_executed', reason: 'lost response' })
    tmuxBackend.submitText = ambiguous
    const another = await coordinator.acquireLease(current)
    if (another.state !== 'succeeded') return
    await expect(coordinator.submitTextForLease(current, another.value, 'again')).resolves.toMatchObject({
      state: 'unknown', dispatch: 'possibly_executed',
    })
    expect(ambiguous).toHaveBeenCalledOnce()
  })

  it('refuses a lease its session outgrew before typing as any lease is refused, so the input path asks again', async () => {
    const submit = submitBy({ state: 'succeeded', dispatch: 'executed' })
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux'])
    const acquired = await coordinator.acquireLease(session())
    if (acquired.state !== 'succeeded') throw new Error('no lease')
    // Restore records the resumed engine after the row already reads active.
    const restored = { ...session(), processIdentity: { pid: 43, executable: 'codex', startMarker: 'Sat Aug 15 10:01:00 2026' } }
    await expect(coordinator.submitTextForLease(restored, acquired.value, 'hello')).resolves.toEqual({
      state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED,
    })
    expect(submit).not.toHaveBeenCalled()
  })

  it('returns a submit whose lease changed while it typed as the backend answered it, typed once', async () => {
    const current = session()
    const typed = { state: 'unknown' as const, dispatch: 'possibly_executed' as const, reason: 'lost response' }
    const submit = vi.fn(async () => {
      current.processIdentity = { pid: 43, executable: 'codex', startMarker: 'Sat Aug 15 10:01:00 2026' }
      return typed
    })
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux'])
    const acquired = await coordinator.acquireLease(current)
    if (acquired.state !== 'succeeded') throw new Error('no lease')
    await expect(coordinator.submitTextForLease(current, acquired.value, 'hello')).resolves.toEqual(typed)
    expect(submit).toHaveBeenCalledOnce()
  })

  it('never changes placement for a side effect issued through an already pinned multi-step lease', async () => {
    const submit = submitBy({ state: 'failed', dispatch: 'rejected', reason: 'rejected' })
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux'])
    const acquired = await coordinator.acquireLease(session())
    expect(acquired.state).toBe('succeeded')
    if (acquired.state !== 'succeeded') return

    await expect(coordinator.submitTextLease(acquired.value, 'hello')).resolves.toMatchObject({
      state: 'failed', dispatch: 'rejected',
    })
    expect(submit).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledWith(tmux, 'hello', undefined)
  })

  it('refuses a revoked submit after the locator validation awaited', async () => {
    const submit = submitBy({ state: 'succeeded', dispatch: 'executed' })
    const terminal = backend('tmux:default', submit)
    const coordinator = new TerminalBackendCoordinator([terminal], ['tmux'])
    const current = session(), acquired = await coordinator.acquireLease(current)
    if (acquired.state !== 'succeeded') throw new Error('no lease')
    let allowed = true
    terminal.validate = vi.fn(async () => { allowed = false; return { state: 'alive' as const } })
    expect(await coordinator.submitTextForLease(current, acquired.value, 'hello', { allowed: () => allowed }))
      .toMatchObject({ state: 'failed', dispatch: 'not_started', reason: 'terminal control revoked' })
    expect(submit).not.toHaveBeenCalled()
  })

  it('a pane that turned the text away has none of it: told as waiting again, for the next one', async () => {
    const steps: string[] = [], submit = vi.fn(async (runtime: TerminalRuntimeRef, _text: string, options?: SubmitOptions) => {
      options!.at!('pasting')
      return runtime.paneId === '%1' ? { state: 'failed' as const, dispatch: 'rejected' as const, reason: 'gone' } : { state: 'succeeded' as const, dispatch: 'executed' as const }
    })
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux']), current = session(), acquired = await coordinator.acquireLease(current)
    if (acquired.state !== 'succeeded') throw new Error('no lease')
    expect(await coordinator.submitTextForLease(current, acquired.value, 'hello', { at: (step) => { steps.push(step) } })).toMatchObject({ state: 'succeeded' })
    expect(steps).toEqual(['pasting', 'waiting', 'pasting'])
  })

  it('hands the check before the Enter to the backend, on every way a text is submitted', async () => {
    const submit = submitBy({ state: 'succeeded', dispatch: 'executed' })
    const coordinator = new TerminalBackendCoordinator([backend('tmux:default', submit)], ['tmux'])
    const options = { beforeEnter: async () => null }
    await coordinator.submitText(session(), 'hello', options)
    const acquired = await coordinator.acquireLease(session())
    if (acquired.state !== 'succeeded') throw new Error('no lease')
    await coordinator.submitTextLease(acquired.value, 'hello', options)
    await coordinator.submitTextForLease(session(), acquired.value, 'hello', options)
    expect(submit.mock.calls.map((call) => (call as unknown[])[2])).toEqual([options, options, options])
  })

  // #6067: `validate` looks for an engine, and a plain Terminal has none.
  it('leases a plain Terminal\'s shell by its pane alone, and types through it', async () => {
    const native = backend('tmux:default', submitBy({ state: 'succeeded', dispatch: 'executed' }))
    native.validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'no engine' }))
    const onWrite = vi.fn(), coordinator = new TerminalBackendCoordinator([native], ['tmux'], { onWrite })
    const row: RegisteredSession = { ...session(), engine: 'terminal', processIdentity: null }
    paneServers.made(row.agentId, tmux, '10:1')
    const running: TerminalPaneRead = { dead: false, exitStatus: null, command: 'zsh', engineExit: null }
    for (const [pane, answer] of [['gone', 'ended'], [{ ...running, dead: true }, 'ended'], ['unknown', 'unknown']] as const) {
      vi.mocked(native.paneState).mockResolvedValueOnce(pane)
      expect(await coordinator.leaseShell(row)).toBe(answer)
    }
    vi.mocked(native.paneState).mockResolvedValue(running)
    const lease = await coordinator.leaseShell(row)
    if (typeof lease === 'string') throw new Error(lease)
    expect(native.paneState).toHaveBeenCalledWith(tmux, '10:1')
    expect(coordinator.leaseIsCurrent(lease, row)).toBe(true)
    expect(coordinator.leaseIsCurrent(lease, { ...row, runtimes: [second], primaryRuntimeKey: terminalRouteKey(second) })).toBe(false)
    expect(onWrite).not.toHaveBeenCalled()
    await coordinator.submitTextLease(lease, 'ls')
    expect(onWrite).toHaveBeenCalledOnce()
    expect(native.submitText).toHaveBeenCalledExactlyOnceWith(tmux, 'ls', undefined)
    expect(native.validate).not.toHaveBeenCalled()
  })

  it('reads what a pane runs, and its state, on the agent\'s own server, and nothing with none on record', async () => {
    const native = backend('tmux:default', vi.fn()), coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    const info = { command: 'zsh', path: '/work', pid: 42, tty: '/dev/pts/3', rows: 24 }, state: TerminalPaneRead = { dead: false, exitStatus: null, command: 'zsh', engineExit: null }
    vi.mocked(native.paneInfo).mockImplementation(async (_runtime, server) => server ? info : null)
    vi.mocked(native.paneState).mockResolvedValue(state)
    expect([await coordinator.paneInfo('agent-1', tmux), await coordinator.paneState('agent-1', tmux)]).toEqual([null, 'unknown'])
    expect(native.paneState).not.toHaveBeenCalled()
    paneServers.made('agent-1', tmux, '10:1')
    expect([await coordinator.paneInfo('agent-1', tmux), await coordinator.paneState('agent-1', tmux)]).toEqual([info, state])
    expect([vi.mocked(native.paneInfo).mock.lastCall, vi.mocked(native.paneState).mock.lastCall]).toEqual([[tmux, '10:1'], [tmux, '10:1']])
    // No backend to ask.
    coordinator.replaceBackends([])
    expect([await coordinator.paneInfo('agent-1', tmux), await coordinator.paneState('agent-1', tmux)]).toEqual([null, 'unknown'])
  })

  it('opens no window on a pane that turned out to be another agent\'s as it was opened', async () => {
    const native = backend('tmux:default', vi.fn()), handle = streamHandle()
    vi.mocked(handle.close).mockRejectedValue(new Error('already closed'))
    native.openStream = vi.fn(async () => {
      paneServers.made('maker', tmux, '10:1')
      return { state: 'succeeded' as const, value: handle }
    })
    const current = { ...session(), runtimes: [tmux] }
    paneServers.made(current.agentId, tmux, '10:1')
    expect(await new TerminalBackendCoordinator([native], ['tmux']).openStream(current, { cols: 80, rows: 24 }, { onData: vi.fn(), onClose: vi.fn() }))
      .toEqual({ state: 'failed', reason: 'TERMINAL_RUNTIME_UNAVAILABLE' })
    expect(handle.close).toHaveBeenCalledOnce()
  })

  it('leases no shell of an agent that has an engine, of a dormant row, nor of one whose backend is not there', async () => {
    const native = backend('tmux:default', vi.fn()), coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    expect(await coordinator.leaseShell(session())).toBe('unknown')
    expect(await coordinator.leaseShell({ ...session(), engine: 'terminal', active: false })).toBe('unknown')
    expect(native.paneState).not.toHaveBeenCalled()
    expect(await new TerminalBackendCoordinator([], ['tmux']).leaseShell({ ...session(), engine: 'terminal' })).toBe('unknown')
  })

  it('leases the shell in the pane its screen is read from: the primary one', async () => {
    const native = backend('tmux:default', vi.fn()), coordinator = new TerminalBackendCoordinator([native], ['tmux'])
    vi.mocked(native.paneState).mockResolvedValue({ dead: false, exitStatus: null, command: 'zsh', engineExit: null })
    vi.mocked(native.capture).mockResolvedValue({ state: 'succeeded', value: '$ ' })
    const row: RegisteredSession = { ...session(), engine: 'terminal', processIdentity: null, primaryRuntimeKey: terminalRouteKey(second) }
    paneServers.made(row.agentId, second, '10:1')
    await coordinator.capture(row)
    expect(native.capture).toHaveBeenCalledExactlyOnceWith(second, undefined, '10:1')
    expect(await coordinator.leaseShell(row)).toMatchObject({ runtime: second })
  })

  // What Harness types can start or stop an engine in a pane nobody views: discovery looks within 5 s (#5674).
  it('tells onWrite before each write it dispatches, and not for a read but one that failed', async () => {
    const log: string[] = []
    const dispatched = (op: string) => vi.fn(async () => {
      log.push(op)
      return { state: 'succeeded' as const, dispatch: 'executed' as const }
    })
    const terminal = backend('tmux:default', dispatched('submit'))
    terminal.typeLiteral = dispatched('type')
    terminal.sendKey = dispatched('key')
    terminal.capture = vi.fn(async () => ({ state: 'succeeded' as const, value: 'screen' }))
    const coordinator = new TerminalBackendCoordinator([terminal], ['tmux'], { onWrite: () => log.push('told') })
    const current = session()
    const acquired = await coordinator.acquireLease(current)
    if (acquired.state !== 'succeeded') throw new Error('no lease')

    await coordinator.capture(current)
    await coordinator.captureLease(acquired.value)
    await coordinator.validateLease(acquired.value, current)
    expect(log).toEqual([])
    vi.mocked(terminal.capture).mockResolvedValue({ state: 'failed', reason: 'gone' })
    await coordinator.capture(current)
    await coordinator.captureLease(acquired.value)
    expect(log.splice(0)).toEqual(['told', 'told'])

    await coordinator.submitText(current, 'hello')
    await coordinator.typeLiteral(current, 'hello')
    await coordinator.sendKey(current, 'enter')
    await coordinator.sendLegacyKey(current, 'Enter')
    await coordinator.typeLiteralLease(acquired.value, 'hello')
    await coordinator.submitTextLease(acquired.value, 'hello')
    await coordinator.submitTextForLease(current, acquired.value, 'hello')
    await coordinator.sendLegacyKeyLease(acquired.value, 'Enter')
    expect(log).toEqual([
      'told', 'submit', 'told', 'type', 'told', 'key', 'told', 'key',
      'told', 'type', 'told', 'submit', 'told', 'submit', 'told', 'key',
    ])
  })

  it('keeps an active lease valid when the backends are replaced by the same instance', async () => {
    const tmuxBackend = backend('tmux:default', vi.fn())
    const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'])
    const current = session()
    const acquired = await coordinator.acquireLease(current)
    expect(acquired.state).toBe('succeeded')
    if (acquired.state !== 'succeeded') return

    coordinator.replaceBackends([tmuxBackend])

    expect(coordinator.leaseIsCurrent(acquired.value, current)).toBe(true)
    await expect(coordinator.validateLease(acquired.value, current)).resolves.toBe(true)
  })

  describe('a validation that cannot answer yet is asked again', () => {
    const waits: number[] = []
    const patient = (validate: TerminalBackend['validate']) => {
      const tmuxBackend = { ...backend('tmux:default', vi.fn()), validate: vi.fn(validate) }
      waits.length = 0
      const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'], {
        unknownRetryMs: [10, 20, 30], sleep: async (ms) => { waits.push(ms) },
      })
      return { coordinator, tmuxBackend }
    }

    it('a probe that failed (a held event loop timed it out) is not taken for a dead terminal', async () => {
      const answers = [{ state: 'unknown' as const, reason: 'tmux runtime probe failed' }, { state: 'alive' as const }]
      const { coordinator } = patient(async () => answers.shift()!)
      await expect(coordinator.validate(session())).resolves.toEqual({ state: 'alive' })
      expect(waits).toEqual([10])
    })

    it('an engine restarted in place is waited for until the row records it', async () => {
      // A message sent while a restart is between starting the new engine and recording it: the pane
      // holds a process the row does not know yet. It used to be dropped as "no longer running".
      const current = session()
      const { coordinator, tmuxBackend } = patient(async (_runtime, expected) =>
        expected.processIdentity?.pid === 43 ? { state: 'alive' } : { state: 'gone', reason: 'process changed under tmux pane', replaced: true })
      const acquiring = coordinator.acquireLease(current)
      await Promise.resolve()
      current.processIdentity = { pid: 43, executable: 'claude', startMarker: 'Sat Aug 15 10:01:00 2026' }
      await expect(acquiring).resolves.toMatchObject({ state: 'succeeded' })
      expect(tmuxBackend.validate).toHaveBeenLastCalledWith(tmux, expect.objectContaining({ processIdentity: current.processIdentity }))
    })

    it('does not hold a lease to an engine a restart replaced while the lease was checked', async () => {
      const current = session()
      current.runtimes = [tmux]
      let live = 42
      const tmuxBackend = { ...backend('tmux:default', vi.fn()), validate: vi.fn(async (_runtime: TerminalRuntimeRef, expected: { processIdentity?: { pid: number } }) =>
        expected.processIdentity?.pid === live ? { state: 'alive' as const } : { state: 'gone' as const, reason: 'process changed under tmux pane', replaced: true as const }) }
      // The restart records its new engine on the row while the check waits.
      const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'], {
        unknownRetryMs: [10], sleep: async () => { current.processIdentity = { pid: 44, executable: 'claude', startMarker: 'Sat Aug 15 10:02:00 2026' } },
      })
      const acquired = await coordinator.acquireLease(current)
      if (acquired.state !== 'succeeded') throw new Error('no lease')
      live = 44
      await expect(coordinator.validateLease(acquired.value, current)).resolves.toBe(false)
    })

    it('does not type through a lease whose engine a restart replaced while the submit checked its terminal', async () => {
      const current = session()
      current.runtimes = [tmux]
      let live = 42
      const submit = vi.fn(async () => ({ state: 'succeeded' as const, dispatch: 'executed' as const }))
      const tmuxBackend = { ...backend('tmux:default', submit), validate: vi.fn(async (_runtime: TerminalRuntimeRef, expected: { processIdentity?: { pid: number } }) =>
        expected.processIdentity?.pid === live ? { state: 'alive' as const } : { state: 'gone' as const, reason: 'process changed under tmux pane', replaced: true as const }) }
      // The restart records its new engine on the row while the submit's check waits; the check then answers for it.
      const coordinator = new TerminalBackendCoordinator([tmuxBackend], ['tmux'], {
        unknownRetryMs: [10], sleep: async () => { current.processIdentity = { pid: 44, executable: 'claude', startMarker: 'Sat Aug 15 10:02:00 2026' } },
      })
      const acquired = await coordinator.acquireLease(current)
      if (acquired.state !== 'succeeded') throw new Error('no lease')
      live = 44
      await expect(coordinator.submitTextForLease(current, acquired.value, 'hello')).resolves.toEqual({
        state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED,
      })
      expect(submit).not.toHaveBeenCalled()
    })

    it('waits on a terminal with no engine in it while a restart is replacing that engine', async () => {
      const answers = [{ state: 'gone' as const, reason: 'no claude process under pane %1' }, { state: 'alive' as const }]
      const { coordinator } = patient(async () => answers.shift()!)
      const current = session()
      current.runtimes = [tmux]
      coordinator.whileChanging((agentId) => agentId === current.agentId)
      await expect(coordinator.validate(current)).resolves.toEqual({ state: 'alive' })
      expect(waits).toEqual([10])
    })

    it('waits for a restored agent whose launch is starting before an engine process exists', async () => {
      // Found by QA on a quiet machine: a message after restore was rejected before Codex started.
      const answers = [{ state: 'gone' as const, reason: 'no codex process under pane %1' }, { state: 'alive' as const }]
      const { coordinator } = patient(async () => answers.shift()!)
      const current = session()
      current.engine = 'codex'
      current.runtimes = [tmux]
      current.processIdentity = null
      current.launch = { state: 'starting' }
      await expect(coordinator.validate(current)).resolves.toEqual({ state: 'alive' })
      expect(waits).toEqual([10])
    })

    it('bounds the wait for a restored engine that never starts', async () => {
      const { coordinator, tmuxBackend } = patient(async () => ({ state: 'gone', reason: 'no engine process' }))
      const current = session()
      current.runtimes = [tmux]
      current.launch = { state: 'starting' }
      await expect(coordinator.acquireLease(current)).resolves.toMatchObject({ state: 'failed' })
      expect(waits).toEqual([10, 20, 30])
      expect(tmuxBackend.validate).toHaveBeenCalledTimes(4)
    })

    it('stops waiting when a restored launch fails', async () => {
      const current = session()
      current.runtimes = [tmux]
      current.launch = { state: 'starting' }
      const { coordinator } = patient(async () => {
        if (waits.length) current.launch = { state: 'failed', error: 'ENGINE_EXITED' }
        return { state: 'gone', reason: 'no engine process' }
      })
      await expect(coordinator.validate(current)).resolves.toMatchObject({ state: 'gone' })
      expect(waits).toEqual([10])
    })

    it('gives the last answer once the waits run out, and never waits on a terminal known to be gone', async () => {
      const unknown = patient(async () => ({ state: 'unknown' as const, reason: 'still failing' }))
      const current = session()
      current.runtimes = [tmux]
      await expect(unknown.coordinator.validate(current)).resolves.toEqual({ state: 'unknown', reason: 'still failing' })
      expect(waits).toEqual([10, 20, 30])
      const lease = { agentId: current.agentId, runtime: tmux, placementKey: 'tmux:default\u0000%1', generation: '' }
      const gone = patient(async () => ({ state: 'gone' as const, reason: 'tmux has no pane %1' }))
      await expect(gone.coordinator.validate(current)).resolves.toEqual({ state: 'gone', reason: 'no configured terminal runtime is alive' })
      await expect(gone.coordinator.validateLease(lease, current)).resolves.toBe(false)
      await expect(gone.coordinator.submitText(current, 'hello')).resolves.toMatchObject({ dispatch: 'not_started' })
      expect(waits).toEqual([])
    })
  })
})

describe('prepareTerminalBackends', () => {
  it('prepares every backend at once, each with its own panes, and keeps their answers in order', async () => {
    const tmux = { name: 'tmux', prepare: vi.fn(async () => ({ state: 'ready' as const })) } as unknown as TerminalBackend
    const ptyhost = {
      name: 'ptyhost',
      prepare: vi.fn(async () => ({ state: 'unavailable' as const, code: 'PTY_HOST_UNAVAILABLE', reason: 'not installed' })),
    } as unknown as TerminalBackend
    const owned = (backend: TerminalBackend) => new Map([[`%${backend.name}`, 'claude' as const]])
    expect(await prepareTerminalBackends([tmux, ptyhost], owned)).toEqual([
      { backend: tmux, result: { state: 'ready' } },
      { backend: ptyhost, result: { state: 'unavailable', code: 'PTY_HOST_UNAVAILABLE', reason: 'not installed' } },
    ])
    expect(tmux.prepare).toHaveBeenCalledWith({ ownedPanes: new Map([['%tmux', 'claude']]) })
    expect(ptyhost.prepare).toHaveBeenCalledWith({ ownedPanes: new Map([['%ptyhost', 'claude']]) })
  })

  it('a backend whose prepare throws is unavailable, and the others still start', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tmux = { name: 'tmux', prepare: async () => { throw new Error('spawn tmux ENOMEM') } } as unknown as TerminalBackend
    const ptyhost = { name: 'ptyhost', prepare: async () => { throw 'odd' } } as unknown as TerminalBackend
    const fine = { name: 'tmux', prepare: async () => ({ state: 'ready' as const }) } as unknown as TerminalBackend
    expect((await prepareTerminalBackends([tmux, ptyhost, fine], () => new Map())).map((p) => p.result)).toEqual([
      { state: 'unavailable', code: 'TMUX_UNAVAILABLE', reason: 'could not prepare tmux: spawn tmux ENOMEM' },
      { state: 'unavailable', code: 'PTY_HOST_UNAVAILABLE', reason: 'could not prepare ptyhost: odd' },
      { state: 'ready' },
    ])
    expect(error.mock.calls).toEqual([['[terminal] tmux: could not prepare tmux: Error'], ['[terminal] ptyhost: could not prepare ptyhost: string']])
    error.mockRestore()
  })
})

// A pane's number is an address only with its server on tmux (paneServers.ts): no other host is asked for one.
describe('a window on a host that is not tmux', () => {
  const pty: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p1', paneId: '%1' }
  const size = { cols: 80, rows: 24 }, sink: TerminalStreamSink = { onData: () => {}, onClose: () => {} }
  const row = (): RegisteredSession => ({ ...session(), runtimes: [pty], primaryRuntimeKey: terminalRouteKey(pty), tmuxPane: '' })
  const host = (opened: Awaited<ReturnType<NonNullable<TerminalBackend['openStream']>>>) => ({
    ...backend('ptyhost:p1', vi.fn()), name: 'ptyhost' as const, openStream: vi.fn(async () => opened) }) as unknown as TerminalBackend

  // Configured at the start, or reached later on another machine's behalf (`addBackend`).
  it.each(['configured', 'added'] as const)('opens and fails at once, with no server asked for and no pass (%s)', async (kind) => {
    for (const opened of [{ state: 'succeeded' as const, value: streamHandle() }, { state: 'failed' as const, reason: 'PTY_FIXTURE' }]) {
      const look = vi.fn(async () => {}), own = host(opened), current = row()
      const coordinator = new TerminalBackendCoordinator(kind === 'configured' ? [own] : [], ['ptyhost'], { look })
      if (kind === 'added') coordinator.addBackend(own)
      const opening = coordinator.openStream(current, size, sink)
      // In the same turn: nothing was waited for.
      expect(own.openStream).toHaveBeenCalledExactlyOnceWith(pty, { engine: 'claude', processIdentity: current.processIdentity }, size, sink, false)
      expect(await opening).toEqual(opened)
      expect(await coordinator.serverOf(current.agentId, pty)).toBeUndefined()
      expect(look).not.toHaveBeenCalled()
    }
  })
})
