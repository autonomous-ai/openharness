import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import type { TerminalActionResult } from '../../lib/terminalTypes.js'
import type { TerminalControlLease } from '../../lib/terminalBackendCoordinator.js'
import { createTerminalControl, type TerminalControlBackend } from './control.js'

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const lost: TerminalActionResult = { state: 'unknown', dispatch: 'possibly_executed', reason: 'pane went away' }

/** A backend whose leases are numbered, so a test can tell a reused lease from a new one. */
function backend() {
  let issued = 0
  const calls: string[] = []
  const fake = {
    calls,
    acquire: true,
    valid: true,
    action: ok,
    captured: { state: 'succeeded', value: 'screen' } as { state: 'succeeded'; value: string; pane?: { cols: number; rows: number; alternate: boolean } } | { state: 'failed'; reason: string },
    alive: true,
  }
  const terminals = {
    acquireLease: vi.fn(async () => {
      if (!fake.acquire) return { state: 'failed', reason: 'busy' }
      issued++
      calls.push(`acquire ${issued}`)
      return { state: 'succeeded', value: { id: issued } }
    }),
    validateLease: vi.fn(async (lease: { id: number }) => { calls.push(`validate ${lease.id}`); return fake.valid }),
    capture: vi.fn(async (_session: RegisteredSession, options?: { historyLines?: number }) => {
      calls.push(`capture ${options?.historyLines ?? '-'}`)
      return fake.captured
    }),
    captureLease: vi.fn(async (lease: { id: number }) => { calls.push(`captureLease ${lease.id}`); return fake.captured }),
    submitText: vi.fn(async () => ok),
    submitTextLease: vi.fn(async (lease: { id: number }, text: string) => { calls.push(`submitTextLease ${lease.id} ${text}`); return fake.action }),
    submitTextForLease: vi.fn(async (_session: RegisteredSession, lease: { id: number }, text: string) => {
      calls.push(`submitTextForLease ${lease.id} ${text}`)
      return fake.action
    }),
    typeLiteralLease: vi.fn(async (lease: { id: number }, text: string) => { calls.push(`type ${lease.id} ${text}`); return fake.action }),
    sendLegacyKeyLease: vi.fn(async (lease: { id: number }, key: string) => { calls.push(`key ${lease.id} ${key}`); return fake.action }),
    validate: vi.fn(async () => fake.alive ? { state: 'alive' } : { state: 'gone', reason: 'exited' }),
  }
  return { fake, terminals: terminals as unknown as TerminalControlBackend }
}

const session = { agentId: 'agent-1', sessionId: 'session-1' } as RegisteredSession
const resolve = (target: string): RegisteredSession | undefined =>
  target === 'agent-1' || target === 'session-1' ? session : undefined

describe('terminal control', () => {
  // A restart lets what was typed be written down first (#6398, agents/swap.ts). A long message takes half a second to go in.
  it.each<[string, (control: ReturnType<typeof createTerminalControl>) => Promise<unknown>]>([
    ['a message', (control) => control.submitTerminalAction('agent-1', 'words')],
    ['a key', (control) => control.keyTerminalAction('session-1', 'Enter')],
    ['words with no Enter', (control) => control.typeTerminal('agent-1', 'words')],
  ])('tells when %s is all in, not when it begins', async (_what, type) => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const { terminals } = backend(), landed = vi.fn(), control = createTerminalControl({ resolve, terminals, landed })
      const slowly = async () => { await new Promise((done) => setTimeout(done, 470)); return ok }
      for (const door of ['submitTextForLease', 'sendLegacyKeyLease', 'typeLiteralLease'] as const) vi.mocked(terminals[door]).mockImplementation(slowly)
      const done = type(control)
      await vi.advanceTimersByTimeAsync(469)
      expect(landed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await done
      expect(landed).toHaveBeenCalledExactlyOnceWith('agent-1')
    } finally { vi.useRealTimers() }
  })

  it('a sized capture asks how the pane is drawn and gives it with the text; a plain one asks for none', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    const pane = { cols: 43, rows: 40, alternate: true }
    fake.captured = { state: 'succeeded', value: 'screen', pane }
    expect(await control.captureSized('agent-1', 60)).toEqual({ text: 'screen', pane })
    expect(terminals.capture).toHaveBeenLastCalledWith(session, { historyLines: 60, sized: true })
    expect(await control.captureTerminal('agent-1', 60)).toBe('screen')
    expect(terminals.capture).toHaveBeenLastCalledWith(session, { historyLines: 60 })
    fake.captured = { state: 'failed', reason: 'gone' }
    expect(await control.captureSized('agent-1', 60)).toBeNull()
  })

  it('refuses new control immediately while an uncertain move holds the agent', async () => {
    const { terminals } = backend()
    const control = createTerminalControl({ resolve, terminals, refused: () => true })
    expect(await control.typeTerminal('agent-1', 'held')).toBe(false)
    expect(terminals.acquireLease).not.toHaveBeenCalled()
    expect(terminals.typeLiteralLease).not.toHaveBeenCalled()
  })

  it('refuses a cached lease whose validation finishes after the move becomes uncertain', async () => {
    const { terminals } = backend()
    let refused = false
    const control = createTerminalControl({ resolve, terminals, refused: () => refused })
    expect(await control.typeTerminal('agent-1', 'before')).toBe(true)
    vi.mocked(terminals.validateLease).mockImplementationOnce(async () => { refused = true; return true })
    expect(await control.typeTerminal('agent-1', 'held')).toBe(false)
    expect(terminals.typeLiteralLease).toHaveBeenCalledTimes(1)
  })

  it('carries refusal to the physical literal write', async () => {
    const { terminals } = backend()
    let refused = false
    vi.mocked(terminals.typeLiteralLease).mockImplementationOnce(async (_lease, _text, current) => {
      expect(current?.()).toBe(true)
      refused = true
      expect(current?.()).toBe(false)
      return { state: 'failed', dispatch: 'not_started', reason: 'held' }
    })
    const control = createTerminalControl({ resolve, terminals, refused: () => refused })
    expect(await control.typeTerminal('agent-1', 'held')).toBe(false)
  })
  it.each(['submit', 'type', 'key'] as const)('refuses %s after a pending lease is superseded by an uncertain move', async action => {
    const { terminals } = backend()
    let refused = false, finish!: () => void, entered!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve }), started = new Promise<void>(resolve => { entered = resolve })
    vi.mocked(terminals.acquireLease).mockImplementation(async () => { entered(); await pending; return { state: 'succeeded', value: { id: 1 } } as never })
    const control = createTerminalControl({ resolve, terminals, refused: () => refused })
    const result = action === 'submit' ? control.submitTerminalAction('agent-1', 'held')
      : action === 'type' ? control.typeTerminal('agent-1', 'held') : control.keyTerminalAction('agent-1', 'Enter')
    await started; refused = true; finish(); await result
    expect(terminals.submitTextForLease).not.toHaveBeenCalled()
    expect(terminals.typeLiteralLease).not.toHaveBeenCalled()
    expect(terminals.sendLegacyKeyLease).not.toHaveBeenCalled()
    expect(control.pinTerminalControl('agent-1')).toBeNull()
  })

  it('refuses a key when the move becomes uncertain after the lease returned', async () => {
    const { terminals } = backend()
    let refused = false, checks = 0
    const control = createTerminalControl({ resolve, terminals, refused: () => {
      if (++checks === 2) void Promise.resolve().then(() => { refused = true })
      return refused
    } })
    expect(await control.keyTerminalAction('agent-1', 'Enter')).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    expect(terminals.sendLegacyKeyLease).not.toHaveBeenCalled()
  })

  it('carries permanent refusal through a waiting key backend', async () => {
    const { terminals } = backend()
    let refused = false, finish!: () => void, entered!: () => void, sent = false
    const waiting = new Promise<void>(resolve => { finish = resolve }), started = new Promise<void>(resolve => { entered = resolve })
    vi.mocked(terminals.sendLegacyKeyLease).mockImplementation((async (_lease: unknown, _key: string, allowed?: () => boolean) => {
      entered(); await waiting
      if (allowed?.() === false) return { state: 'failed', dispatch: 'not_started', reason: 'revoked' }
      sent = true; return ok
    }) as typeof terminals.sendLegacyKeyLease)
    const control = createTerminalControl({ resolve, terminals, refused: () => refused })
    const result = control.keyTerminalAction('agent-1', 'Enter')
    await started; refused = true; finish()
    expect(await result).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    expect(sent).toBe(false)
  })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('answers nothing for a pane it cannot find', async () => {
    const { terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    expect(await control.captureTerminal('nobody')).toBeNull()
    expect(await control.submitTerminalAction('nobody', 'hi')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'terminal agent is unavailable' })
    expect(await control.submitTerminal('nobody', 'hi')).toBe(false)
    expect(await control.typeTerminal('nobody', 'hi')).toBe(false)
    expect(await control.keyTerminalAction('nobody', 'enter')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'terminal session is unavailable' })
    expect(await control.keyTerminal('nobody', 'enter')).toBe(false)
    expect(control.pinTerminalControl('nobody')).toBeNull()
  })

  it('reads a pane without a lease until one is taken, then through it while it lasts', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    expect(await control.captureTerminal('agent-1', 40)).toBe('screen')
    expect(await control.submitTerminal('agent-1', 'one')).toBe(true)
    expect(await control.captureTerminal('session-1')).toBe('screen')
    // Quiet for longer than the lease's idle time: the lease lapses and reads go back to plain capture.
    vi.advanceTimersByTime(15_001)
    expect(await control.captureTerminal('agent-1')).toBe('screen')
    fake.captured = { state: 'failed', reason: 'no pane' }
    expect(await control.captureTerminal('agent-1')).toBeNull()
    expect(fake.calls).toEqual([
      'capture 40',
      'acquire 1', 'submitTextForLease 1 one',
      'validate 1', 'captureLease 1',
      'capture -',
      'capture -',
    ])
  })

  it.each([false, true])('discards an old pane after its binding changes while capture is pending (leased: %s)', async leased => {
    for (const change of ['session', 'route', 'process', 'replacement', 'removed'] as const) {
      const { terminals } = backend()
      let current: RegisteredSession | undefined = { ...session, engine: 'codex', boundAt: 1,
        tmuxPane: '%1', primaryRuntimeKey: 'tmux\u0000%1', runtimes: [{ backend: 'tmux', paneId: '%1' }],
        processIdentity: { pid: 123, startMarker: 'before', executable: 'codex' } }
      const control = createTerminalControl({ resolve: () => current, terminals })
      if (leased) await control.submitTerminal(current.agentId, 'first')
      let finish!: (result: { state: 'succeeded'; value: string }) => void
      const pending = new Promise<{ state: 'succeeded'; value: string }>(resolve => { finish = resolve })
      const capture = vi.mocked(leased ? terminals.captureLease : terminals.capture).mockReturnValueOnce(pending)
      const reading = control.captureTerminal(current.agentId)
      await vi.waitFor(() => expect(capture).toHaveBeenCalled())
      if (change === 'session') { current.sessionId = 'session-2'; current.boundAt = 2 }
      if (change === 'route') current.runtimes[0]!.paneId = '%2'
      if (change === 'process') current.processIdentity!.startMarker = 'after'
      if (change === 'replacement') current = { ...current, engine: 'claude' }
      if (change === 'removed') current = undefined
      finish({ state: 'succeeded', value: 'old pane' })
      await expect(reading, change).resolves.toBeNull()
    }
  })

  it('does not begin a capture after the binding changes during lease validation', async () => {
    const { terminals } = backend()
    const current = { ...session }
    const control = createTerminalControl({ resolve: () => current, terminals })
    await control.submitTerminal(current.agentId, 'first')
    vi.mocked(terminals.validateLease).mockImplementationOnce(async () => {
      current.sessionId = 'session-2'
      return true
    })
    expect(await control.captureTerminal(current.agentId)).toBeNull()
    expect(terminals.captureLease).not.toHaveBeenCalled()
    expect(terminals.capture).not.toHaveBeenCalled()
  })

  it('keeps a lease while it is used, and takes a new one once it lapses or stops validating', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    await control.submitTerminal('agent-1', 'a')
    vi.advanceTimersByTime(10_000)
    await control.typeTerminal('agent-1', 'b') // within 15 s: the same lease, and its clock starts over
    vi.advanceTimersByTime(10_000)
    await control.keyTerminal('agent-1', 'enter') // 20 s after the first use, 10 s after the last
    vi.advanceTimersByTime(15_001)
    await control.submitTerminal('agent-1', 'c') // lapsed: a new lease
    fake.valid = false
    // No longer valid: this action fails rather than land in a pane that changed, and the lease goes…
    expect(await control.submitTerminal('agent-1', 'd')).toBe(false)
    fake.valid = true
    // …so the next action takes a new one.
    expect(await control.submitTerminal('agent-1', 'e')).toBe(true)
    expect(fake.calls).toEqual([
      'acquire 1', 'submitTextForLease 1 a',
      'validate 1', 'type 1 b',
      'validate 1', 'key 1 enter',
      'acquire 2', 'submitTextForLease 2 c',
      'validate 2',
      'acquire 3', 'submitTextForLease 3 e',
    ])
  })

  it('reports when no lease can be had', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    fake.acquire = false
    expect(await control.submitTerminalAction('agent-1', 'x')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'terminal control lease is unavailable or changed' })
    expect(await control.typeTerminal('agent-1', 'x')).toBe(false)
    expect(await control.keyTerminalAction('agent-1', 'enter')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'terminal control lease is unavailable or changed' })
    expect(fake.calls).toEqual([])
  })

  it('holds a pinned pane on one lease for as long as it is pinned, however long it is quiet', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    const release = control.pinTerminalControl('agent-1')!
    expect(release).toBeTypeOf('function')
    expect(control.pinTerminalControl('agent-1'), 'a pane is pinned once at a time').toBeNull()
    expect(control.pinnedControls.has('agent-1')).toBe(true)
    expect(await control.captureTerminal('agent-1')).toBe('screen') // pinned: read through a lease
    vi.advanceTimersByTime(60_000)
    expect(await control.submitTerminal('agent-1', 'go')).toBe(true) // still the same lease, through the pinned path
    release()
    expect(control.pinnedControls.has('agent-1')).toBe(false)
    expect(await control.submitTerminal('agent-1', 'after')).toBe(true) // the pinned lease went with the pin
    expect(fake.calls).toEqual([
      'acquire 1', 'captureLease 1',
      'validate 1', 'submitTextLease 1 go',
      'acquire 2', 'submitTextForLease 2 after',
    ])
  })

  it('fails every action on a pinned pane whose lease stopped validating, until it is unpinned', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    const release = control.pinTerminalControl('agent-1')!
    await control.submitTerminal('agent-1', 'first')
    fake.valid = false
    expect(await control.submitTerminal('agent-1', 'second')).toBe(false)
    fake.valid = true
    // Never quietly replaced: the pane may have changed under the sequence.
    expect(await control.captureTerminal('agent-1')).toBeNull()
    expect(await control.typeTerminal('agent-1', 'third')).toBe(false)
    release()
    expect(await control.typeTerminal('agent-1', 'fourth')).toBe(true)
    expect(fake.calls).toEqual(['acquire 1', 'submitTextLease 1 first', 'validate 1', 'acquire 2', 'type 2 fourth'])
  })

  it('a pinned pane that cannot get a lease cannot be read either', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    control.pinTerminalControl('agent-1')
    fake.acquire = false
    expect(await control.captureTerminal('agent-1')).toBeNull()
    expect(fake.calls).toEqual([])
  })

  it('stops a pinned sequence after any action that did not go through', async () => {
    for (const act of ['submit', 'type', 'key'] as const) {
      const { fake, terminals } = backend()
      const control = createTerminalControl({ resolve, terminals })
      control.pinTerminalControl('agent-1')
      fake.action = lost
      const first = act === 'submit' ? await control.submitTerminalAction('agent-1', 'x')
        : act === 'type' ? await control.typeTerminal('agent-1', 'x')
        : await control.keyTerminalAction('agent-1', 'enter')
      expect(first === lost || first === false, act).toBe(true)
      fake.action = ok
      expect(await control.submitTerminal('agent-1', 'next'), `${act}: the next action fails`).toBe(false)
    }
  })

  it('has a pane\'s own scroll mode left before a key only where asked to', async () => {
    const { terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    await control.keyTerminalAction('agent-1', 'Escape', undefined, true)
    await control.keyTerminalAction('agent-1', 'Escape')
    expect(vi.mocked(terminals.sendLegacyKeyLease).mock.calls.map(([, key, , ...scroll]) => [key, ...scroll])).toEqual([['Escape', true], ['Escape']])
  })

  it('lets an unpinned pane go on after an action that did not go through', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    fake.action = lost
    expect(await control.submitTerminalAction('agent-1', 'x')).toBe(lost)
    expect(await control.typeTerminal('agent-1', 'x')).toBe(false)
    expect(await control.keyTerminalAction('agent-1', 'enter')).toBe(lost)
    fake.action = ok
    expect(await control.submitTerminal('agent-1', 'next')).toBe(true)
  })

  it('invalidates a pane on request: an unpinned one just takes a new lease, a pinned one stops', async () => {
    const { terminals, fake } = backend()
    const control = createTerminalControl({ resolve, terminals })
    await control.submitTerminal('agent-1', 'a')
    control.invalidateTerminalControl('agent-1')
    expect(await control.submitTerminal('agent-1', 'b')).toBe(true)
    control.pinTerminalControl('agent-1')
    control.invalidateTerminalControl('agent-1')
    expect(await control.submitTerminal('agent-1', 'c')).toBe(false)
    expect(fake.calls).toEqual(['acquire 1', 'submitTextForLease 1 a', 'acquire 2', 'submitTextForLease 2 b'])
  })

  it('says whether a pane is alive', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    expect(await control.validateTerminal(session)).toBe(true)
    fake.alive = false
    expect(await control.validateTerminal(session)).toBe(false)
  })

  it('calls a terminal gone only when it is known to be, never on a probe that could not answer', async () => {
    const { fake, terminals } = backend()
    const control = createTerminalControl({ resolve, terminals })
    expect(await control.terminalGone(session)).toBe(false)
    fake.alive = false
    expect(await control.terminalGone(session)).toBe(true)
    // A probe that timed out at a wake: no reason to write to the pane, and no evidence it is gone.
    vi.mocked(terminals.validate).mockResolvedValueOnce({ state: 'unknown', reason: 'tmux runtime probe failed' })
    expect(await control.terminalGone(session)).toBe(false)
    vi.mocked(terminals.validate).mockResolvedValueOnce({ state: 'unknown', reason: 'tmux runtime probe failed' })
    expect(await control.validateTerminal(session)).toBe(false)
  })
})

it.each(['key', 'submit'] as const)('checks revoked %s authority after awaited terminal validation', async kind => {
  const { terminals } = backend()
  const control = createTerminalControl({ resolve, terminals })
  const release = control.pinTerminalControl('agent-1')!
  await control.keyTerminal('agent-1', 'Enter')
  let permitted = true
  vi.mocked(terminals.validateLease).mockImplementationOnce(async () => { permitted = false; return true })
  const result = kind === 'key'
    ? await control.keyTerminalAction('agent-1', 'Enter', () => permitted)
    : await control.submitTerminalAction('agent-1', '/model next', { allowed: () => permitted })
  expect(result).toMatchObject({ state: 'failed', dispatch: 'not_started', reason: 'terminal control revoked' })
  expect(terminals.sendLegacyKeyLease).toHaveBeenCalledTimes(1)
  expect(terminals.submitTextLease).not.toHaveBeenCalled()
  release()
})

it('passes a live submission guard through to paste/Enter, and permits a guarded key', async () => {
  const { terminals } = backend(), control = createTerminalControl({ resolve, terminals }), allowed = () => true
  expect(await control.submitTerminal('agent-1', '/model next', { allowed })).toBe(true)
  expect(terminals.submitTextForLease).toHaveBeenCalledWith(session, expect.anything(), '/model next', { allowed: expect.any(Function) })
  expect(vi.mocked(terminals.submitTextForLease).mock.calls[0]![3]!.allowed!()).toBe(true)
  expect(await control.keyTerminal('agent-1', 'Enter', allowed)).toBe(true)
})

// #6067: a plain Terminal has no engine for a lease to be checked against, so a person's message to it asks for its shell.
describe('a plain Terminal\'s shell', () => {
  const lease = { agentId: 'sh' } as unknown as TerminalControlLease
  function shell(leased: TerminalControlLease | 'ended' | 'unknown' = lease) {
    const { terminals } = backend()
    const t = { row: { agentId: 'sh', engine: 'terminal' } as RegisteredSession | undefined, refused: false, current: true }
    terminals.leaseShell = vi.fn(async () => leased)
    terminals.leaseIsCurrent = vi.fn(() => t.current)
    const control = createTerminalControl({ resolve: () => t.row, terminals, refused: () => t.refused })
    return Object.assign(t, { terminals, control })
  }

  it.each(['ended', 'unknown'] as const)('says it is %s, giving no way to type', async (state) => {
    expect(await shell(state).control.terminalShell('sh')).toBe(state)
  })

  it.each<[string, (t: ReturnType<typeof shell>) => void]>([
    ['an engine is there', (t) => { t.row!.engine = 'claude' }],
    ['the row is gone', (t) => { t.row = undefined }],
    ['an uncertain move refuses it', (t) => { t.refused = true }],
    ['a caller has its control pinned', (t) => { t.control.pinTerminalControl('sh') }],
  ])('is not asked for, nor typed into once it was found, when %s', async (_what, change) => {
    const before = shell()
    change(before)
    expect(await before.control.terminalShell('sh')).toBe('unknown')
    expect(before.terminals.leaseShell).not.toHaveBeenCalled()
    const after = shell()
    const type = await after.control.terminalShell('sh')
    if (typeof type === 'string') throw new Error(type)
    await type('ls')
    const { allowed } = vi.mocked(after.terminals.submitTextLease).mock.calls[0]![2]!
    expect(allowed!()).toBe(true)
    change(after)
    expect(allowed!()).toBe(false)
  })

  it('is typed into through its own pane, asked again whether it is still that pane, with the check before the Enter handed on', async () => {
    const t = shell(), beforeEnter = async () => null
    const type = await t.control.terminalShell('sh')
    if (typeof type === 'string') throw new Error(type)
    expect(await type('ls', { beforeEnter })).toBe(ok)
    expect(t.terminals.submitTextLease).toHaveBeenCalledExactlyOnceWith(lease, 'ls', { beforeEnter, allowed: expect.any(Function) })
    t.current = false
    expect(vi.mocked(t.terminals.submitTextLease).mock.calls[0]![2]!.allowed!()).toBe(false)
    t.current = true
    // Its sender was answered as Harness stopped, say (#6058).
    let may = true
    await type('ls', { allowed: () => may })
    const { allowed } = vi.mocked(t.terminals.submitTextLease).mock.calls[1]![2]!
    expect(allowed!()).toBe(true)
    may = false
    expect(allowed!()).toBe(false)
    expect(t.terminals.acquireLease).not.toHaveBeenCalled()
  })
})
