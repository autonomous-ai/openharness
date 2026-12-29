import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import * as hooks from '../../engines/nativeHooks.js'
import { engineHooks } from '../../engines/hooks.js'
import { RegistryOwnershipChanged, type RegisteredSession } from '../../lib/registry.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { processRows } from '../../lib/terminalAgentDiscovery.js'
import { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { confirmHomes, recoverEngineHomes } from '../../lib/engineHomes.js'
import { createEngineHooks, installEngineHooks, installOpencodePluginBeforeSpawn, PROCESS_RECORD_WAIT_MS, PROCESS_TABLE_WAITERS_MAX,
  type EngineHookDeps } from './hooks.js'
import { loadEngine } from '../../engines/inProcess.js'
import { createPaneOperations } from '../agents/paneOperations.js'
import { missingHookScript } from '../../engines/kit/notifyHooks.js'

vi.mock('../../engines/hooks.js', async (real) => {
  const actual = await real<typeof import('../../engines/hooks.js')>()
  return { ...actual, engineHooks: {
    claude: { ...actual.engineHooks.claude, install: vi.fn(() => true), installIn: vi.fn(() => true) },
    codex: { ...actual.engineHooks.codex, install: vi.fn(() => true), installIn: vi.fn(() => true) },
  } }
})
vi.mock('../../engines/kit/notifyHooks.js', async (real) => ({ ...await real<object>(), missingHookScript: vi.fn(() => null) }))
vi.mock('../../lib/engineHomes.js', () => ({
  confirmHomes: vi.fn(() => ({ claude: null, codex: null })),
  recoverEngineHomes: vi.fn(() => ({ claude: [], codex: [] })),
}))
// Native installation must finish even when optional interpretation cannot be loaded.
const loading = vi.hoisted(() => ({ stalled: false }))
vi.mock('../../engines/inProcess.js', async (real) => {
  const actual = await real<typeof import('../../engines/inProcess.js')>()
  return { ...actual, loadEngine: vi.fn(() => loading.stalled ? new Promise(() => {}) : Promise.resolve(null)) }
})
vi.mock('../../lib/terminalAgentDiscovery.js', async (real) => ({ ...await real<object>(), processRows: vi.fn(async () => []) }))
vi.mock('../../engines/nativeHooks.js', async (real) => ({
  ...await real<object>(),
  installCursorHooks: vi.fn(),
  installOpencodePlugin: vi.fn(),
  installKiloPlugin: vi.fn(),
  installPiExtension: vi.fn(),
  installAmpPlugin: vi.fn(),
  installHermesHooks: vi.fn(),
  installDevinHooks: vi.fn(),
  installCommandCodeHooks: vi.fn(),
  installGrokHooks: vi.fn(),
  installAgyHooks: vi.fn(),
  installCopilotHooks: vi.fn(),
}))

const agent = (agentId: string, pid?: number) =>
  ({ agentId, engine: 'claude', ...(pid ? { processIdentity: { pid, startMarker: 'm' } } : {}) }) as unknown as RegisteredSession
/** A process tree: each [pid, parentPid]. */
const tree = (...pairs: Array<[number, number]>) => pairs.map(([pid, parentPid]) => ({ pid, parentPid, startMarker: 'm', args: '' }))
const hint = (paneId: string) => ({ backend: 'tmux' as const, paneId })

function setup(onPane: Record<string, RegisteredSession> = {}, over: Partial<EngineHookDeps> = {}) {
  const deps: EngineHookDeps = {
    tmuxBackend: {},
    syncSession: vi.fn(),
    agentReconciler: { triggerHint: vi.fn(async () => true), nudge: vi.fn() } as unknown as EngineHookDeps['agentReconciler'],
    registry: { byRuntimeEngine: vi.fn((runtime: { paneId: string }) => onPane[runtime.paneId]),
      byAgent: vi.fn((id: string) => Object.values(onPane).find(row => row.agentId === id)) } as unknown as EngineHookDeps['registry'],
    ...over,
  }
  return { deps, hooks: createEngineHooks(deps) }
}

describe('which agent a hook belongs to', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it('none, for a hook that did not say which process sent it', async () => {
    const { deps, hooks } = setup()
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')] })).toBeNull()
    expect(deps.agentReconciler.triggerHint).not.toHaveBeenCalled()
  })

  it('the agent on the hinted pane whose engine the caller descends from, once the pane is reconciled', async () => {
    const a1 = agent('a1', 100)
    const { deps, hooks } = setup({ '%1': a1 })
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    const onWait = vi.fn()
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300, onWait })).toEqual(a1)
    // Matched at once: nothing to wait for, and the hook is answered with its agent.
    expect(onWait).not.toHaveBeenCalled()
    expect(deps.agentReconciler.triggerHint).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%1' }, 'claude')
    expect(deps.registry.byRuntimeEngine).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%1' }, 'claude')
    expect(console.log).not.toHaveBeenCalled()
  })

  // A Linux hook names the nearest ancestor that outlives it (hook/notify.mjs hookCallerPid). When a held core reads
  // the table, the hook and the shells that ran it are gone, and the process it named is still there.
  it.each([
    ['the recorded engine itself', tree([100, 1]), 100],
    ['the engine program a recorded wrapper script started', tree([200, 100], [100, 1]), 200],
  ])('the agent whose engine the named caller is, the hook and its shells gone: %s', async (_case, rows, callerPid) => {
    const a1 = agent('a1', 100)
    vi.mocked(processRows).mockResolvedValueOnce(rows as never)
    expect(await setup({ '%1': a1 }).hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid })).toEqual(a1)
    expect(processRows).toHaveBeenCalledTimes(1)
    expect(console.log).not.toHaveBeenCalled()
  })

  it.each(['claude', 'cursor'] as const)('matches current %s evidence after a reconciliation owner changed', async engine => {
    const current = { ...agent('current', 100), engine } as RegisteredSession
    const { deps, hooks } = setup({ '%1': current })
    vi.mocked(processRows).mockResolvedValue(tree([300, 100], [100, 1]) as never)
    vi.mocked(deps.agentReconciler.triggerHint).mockRejectedValueOnce(new RegistryOwnershipChanged('fixture changed'))
    expect(await hooks.resolveHookAgent({ engine, runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(current)
  })

  // A pass whose observation changed before it could publish it fails every hook that waits on it. Answered 500,
  // the hook client wrote the registry itself while the daemon ran, and the agent it replaced never bound (e2e/scale.e2e.ts).
  it('matches current evidence after a reconciliation could not publish what it observed', async () => {
    const current = agent('current', 100)
    const { deps, hooks } = setup({ '%1': current })
    vi.mocked(processRows).mockResolvedValue(tree([300, 100], [100, 1]) as never)
    vi.mocked(deps.agentReconciler.triggerHint).mockRejectedValueOnce(new IdentityReadUnavailable('the observed process changed before publication'))
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(current)
    // Any of the pass's holds lands here: the log names its kind, never its words.
    expect(console.log).toHaveBeenCalledWith('[hooks] reconciliation held · IdentityReadUnavailable IDENTITY_UNAVAILABLE · checking current process evidence')
  })

  it.each(['committed', 'removed'] as const)('keeps Cursor resolution through a superseded reconciliation until pane %s', async outcome => {
    const current = { ...agent('cursor-current'), engine: 'cursor' } as RegisteredSession
    const panes: Record<string, RegisteredSession> = { '%1': current }
    let finish!: () => void, held = true
    const pending = new Promise<void>(resolve => { finish = resolve })
    const { deps, hooks } = setup(panes, { panePending: () => held ? pending : undefined })
    vi.mocked(processRows).mockResolvedValue(tree([300, 1]) as never)
    vi.mocked(deps.agentReconciler.triggerHint).mockRejectedValueOnce(new RegistryOwnershipChanged('fixture changed'))
    const onWait = vi.fn(), admitted = vi.fn()
    const answer = hooks.resolveHookAgent({ engine: 'cursor', runtimeHints: [hint('%1')], callerPid: 300, onWait })
      .then(result => { admitted(result); return { result } }, error => ({ error }))
    try {
      await vi.waitFor(() => expect(onWait).toHaveBeenCalledOnce())
      expect(admitted).not.toHaveBeenCalled()
    } finally {
      if (outcome === 'removed') delete panes['%1']
      held = false; finish()
    }
    expect(await answer).toEqual({ result: outcome === 'committed' ? current : null })
  })

  it('does not hide an unexpected hinted reconciliation failure', async () => {
    const { deps, hooks } = setup({ '%1': agent('current', 100) })
    const failure = new Error('fixture unexpected')
    vi.mocked(processRows).mockResolvedValue(tree([300, 100], [100, 1]) as never)
    vi.mocked(deps.agentReconciler.triggerHint).mockRejectedValueOnce(failure)
    await expect(hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).rejects.toBe(failure)
  })

  it('the agent on a hinted pty host pane, with no tmux to resolve tmux hints', async () => {
    const a1 = agent('a1', 100)
    const { deps, hooks } = setup({ '%1': a1 }, { tmuxBackend: null, ptyHostBackend: {} })
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    const pty = { backend: 'ptyhost' as const, instance: 'p1', paneId: '%1' }
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [pty], callerPid: 300 })).toEqual(a1)
    expect(deps.agentReconciler.triggerHint).toHaveBeenCalledExactlyOnceWith(pty, 'claude')
    expect(deps.registry.byRuntimeEngine).toHaveBeenCalledWith(pty, 'claude')
  })

  it('accepts tmux hints after the missing backend recovers in this daemon', async () => {
    const a1 = agent('a1', 100)
    const { deps, hooks } = setup({ '%1': a1 }, { tmuxBackend: null })
    deps.tmuxBackend = {}
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(a1)
    expect(deps.agentReconciler.triggerHint).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%1' }, 'claude')
  })

  it.each([
    ['no pty host backend', {}, { instance: 'p1', paneId: '%1' }],
    ['an instance that is not one', { ptyHostBackend: {} }, { instance: 'p1\u0000x', paneId: '%1' }],
    ['a pane that is not one', { ptyHostBackend: {} }, { instance: 'p1', paneId: '1' }],
  ] as const)('ignores a pty host hint with %s, and never throws on it', async (_case, over, fields) => {
    const { deps, hooks } = setup({ '%1': agent('a1', 100) }, { tmuxBackend: null, ...over })
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [{ backend: 'ptyhost', ...fields }], callerPid: 300 })).toBeNull()
    expect(deps.agentReconciler.triggerHint).not.toHaveBeenCalled()
    expect(deps.registry.byRuntimeEngine).not.toHaveBeenCalled()
  })

  it('does not give a delayed hook to a replacement with the same PID', async () => {
    const original = agent('original', 100)
    const replacement = { ...agent('replacement', 100), processIdentity: { pid: 100, startMarker: 'replacement' } } as RegisteredSession
    const panes = { '%1': original }
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 100], [100, 1]) as never)
    const { hooks } = setup(panes, { agentReconciler: {
      triggerHint: vi.fn(async () => { panes['%1'] = replacement; return true }), nudge: vi.fn(),
    } as unknown as EngineHookDeps['agentReconciler'] })
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toBeNull()
  })

  it('copies the arriving process identities before asynchronous reconciliation changes its table', async () => {
    const original = agent('original', 100)
    const rows = tree([300, 100], [100, 1])
    vi.mocked(processRows).mockResolvedValueOnce(rows as never)
    const { hooks } = setup({ '%1': original }, { agentReconciler: {
      triggerHint: vi.fn(async () => { await Promise.resolve(); rows[1]!.startMarker = 'replacement'; return true }), nudge: vi.fn(),
    } as unknown as EngineHookDeps['agentReconciler'] })
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(original)
  })

  it('reads the table again when the one in flight began before the hook\'s own process, and matches it', async () => {
    const a1 = agent('a1', 100)
    vi.mocked(processRows)
      .mockResolvedValueOnce(tree([200, 100], [100, 1]) as never)
      .mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    expect(await setup({ '%1': a1 }).hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(a1)
    expect(processRows).toHaveBeenCalledTimes(2)
    expect(console.log).not.toHaveBeenCalled()
  })

  it('a Cursor agent on the pane alone, saying the caller is outside its process tree', async () => {
    const c1 = { ...agent('cursor-1'), engine: 'cursor' } as RegisteredSession
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 1]) as never)
    expect(await setup({ '%1': c1 }).hooks.resolveHookAgent({ engine: 'cursor', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(c1)
    expect(console.log).toHaveBeenCalledWith('[hooks] cursor hook accepted on runtime evidence alone · agent=cursor-1 · caller=300 is outside that engine\'s process tree')
  })

  it.each(['committed', 'removed', 'failed', 'unreadable once', 'no acknowledgement'] as const)(
    'Cursor admission waits only for the pane commit, then rechecks the current row: %s', async outcome => {
      const operations = createPaneOperations()
      const c1 = { ...agent('cursor-1'), engine: 'cursor' } as RegisteredSession
      const onPane: Record<string, RegisteredSession> = { '%1': c1 }
      let commit!: () => void
      const work = operations.run(c1.agentId, async () => {
        await new Promise<void>(done => { commit = done })
        if (outcome === 'failed') throw new Error('pane uncertain')
        if (outcome === 'removed') delete onPane['%1']
        // Read again after one paced pause (250 ms on the real clock), the table is there.
        if (outcome === 'unreadable once') vi.mocked(processRows).mockResolvedValueOnce(null)
      })
      const finished = work.catch(() => {})
      vi.mocked(processRows).mockResolvedValue(tree([300, 1]) as never)
      const { hooks } = setup(onPane, { panePending: operations.pending })
      const onWait = vi.fn()
      const admitted = vi.fn()
      const resolution = hooks.resolveHookAgent({ engine: 'cursor', runtimeHints: [hint('%1')], callerPid: 300,
        ...(outcome === 'no acknowledgement' ? {} : { onWait }) }).then(result => { admitted(result); return result })
      await vi.waitFor(() => expect(processRows).toHaveBeenCalled())
      if (outcome !== 'no acknowledgement') await vi.waitFor(() => expect(onWait).toHaveBeenCalledOnce())
      else await new Promise(resolve => setImmediate(resolve))
      expect(admitted).not.toHaveBeenCalled()
      commit()
      await finished
      expect(await resolution).toEqual(['committed', 'unreadable once', 'no acknowledgement'].includes(outcome) ? c1 : null)
      vi.mocked(processRows).mockReset().mockResolvedValue([])
    },
  )

  it('none for any other engine on the pane alone, saying the caller is not its descendant', async () => {
    // 300's parent 200 is not in the table; the walk stops there.
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [100, 1]) as never)
    expect(await setup({ '%1': agent('a1', 100) }).hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toBeNull()
    expect(console.log).toHaveBeenCalledWith('[hooks] unmatched claude hook · hints=tmux:%1 · resolvedRuntimes=1 · agentsOnRuntime=1'
      + ' · callerPid=300 · caller is not a descendant of that engine process')
  })

  it('none for an agent with no process to descend from once the wait for one is over, and a process table that loops', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(processRows).mockResolvedValue(tree([300, 400], [400, 300], [100, 1]) as never)
      const { hooks } = setup({ '%1': agent('no-pid'), '%2': agent('a2', 100) })
      const answer = hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1'), hint('%2')], callerPid: 300 })
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await answer).toBeNull()
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('agentsOnRuntime=2 · callerPid=300 · caller is not a descendant'))
    } finally {
      vi.useRealTimers()
      vi.mocked(processRows).mockReset()
    }
  })

  // Hermes 0.22+ runs every session's hooks in one shared gateway, a child of the first Hermes client (DESKTOP-0TFH0OJ,
  // 2026-11-09: client 24240 in pane %2002, gateway 23704 under it). A hook typed in another pane came from there, so its
  // ancestry and pane named the first harness, which took the conversation (`5afb24e8 rebound local-fc`).
  describe('a Hermes hook from its shared gateway', () => {
    const gatewayTree = () => [
      { pid: 24240, parentPid: 24088, startMarker: 'm', args: 'python.exe -I C:\\h\\hermes\\bin\\hermes-boot.py' },
      { pid: 23704, parentPid: 24240, startMarker: 'm', args: 'python.exe -m hermes_cli.main --profile default gateway run --quiet --idle-exit' },
      { pid: 500, parentPid: 23704, startMarker: 'm', args: 'cmd.exe /c node notify.mjs --engine hermes' },
    ]
    const hermes = (agentId: string, pid?: number) => ({ ...agent(agentId, pid), engine: 'hermes' }) as unknown as RegisteredSession

    it('says it came by its session\'s pane when nothing is there to take it', async () => {
      const { hooks } = setup({})
      vi.mocked(processRows).mockResolvedValueOnce(gatewayTree() as never)
      expect(await hooks.resolveHookAgent({ engine: 'hermes', runtimeHints: [hint('%2005')], callerPid: 500, bySessionPane: true })).toBeNull()
      expect(console.log).toHaveBeenCalledWith('[hooks] unmatched hermes hook · from its shared gateway, by its session\'s pane'
        + ' · hints=tmux:%2005 · resolvedRuntimes=1 · agentsOnRuntime=0 · callerPid=500')
    })

    it('goes to the agent on its session\'s pane, not to the one whose Hermes the gateway sits under', async () => {
      const first = hermes('5afb24e8', 24240)
      const second = hermes('0c5a50a0', 24276)
      const { hooks } = setup({ '%2002': first, '%2005': second })
      vi.mocked(processRows).mockResolvedValue(gatewayTree() as never)
      try {
        // Without the session's pane, the gateway's own hint and ancestry pick the first harness: what happened.
        expect(await hooks.resolveHookAgent({ engine: 'hermes', runtimeHints: [hint('%2002')], callerPid: 500 })).toEqual(first)
        expect(await hooks.resolveHookAgent({ engine: 'hermes', runtimeHints: [hint('%2005')], callerPid: 500, bySessionPane: true })).toEqual(second)
        expect(console.log).toHaveBeenCalledWith('[hooks] hermes hook from its shared gateway accepted on its session\'s pane · agent=0c5a50a0')
        // Its pane alone is the evidence: the first harness's process above the gateway counts for nothing.
        expect(await hooks.resolveHookAgent({ engine: 'hermes', runtimeHints: [hint('%2002')], callerPid: 500, bySessionPane: true })).toEqual(first)
      } finally { vi.mocked(processRows).mockReset() }
    })
  })

  it('none when two agents could own the hook, saying it is ambiguous', async () => {
    vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
    const { hooks } = setup({ '%1': agent('a1', 100), '%2': agent('a2', 200) })
    expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1'), hint('%2')], callerPid: 300 })).toBeNull()
    expect(console.log).toHaveBeenCalledWith('[hooks] unmatched claude hook · hints=tmux:%1,tmux:%2 · resolvedRuntimes=2 · agentsOnRuntime=2'
      + ' · callerPid=300 · ambiguous (2 candidates)')
  })

  it('none when no agent is on the pane, when there is no tmux to resolve it, or no pane was named', async () => {
    const empty = setup()
    expect(await empty.hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%9')], callerPid: 300 })).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith('[hooks] unmatched claude hook · hints=tmux:%9 · resolvedRuntimes=1 · agentsOnRuntime=0 · callerPid=300')

    const noTmux = setup({ '%1': agent('a1', 100) }, { tmuxBackend: null })
    expect(await noTmux.hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toBeNull()
    expect(noTmux.deps.agentReconciler.triggerHint).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenLastCalledWith('[hooks] unmatched claude hook · hints=tmux:%1 · resolvedRuntimes=0 · agentsOnRuntime=0 · callerPid=300')

    expect(await empty.hooks.resolveHookAgent({ engine: 'claude', runtimeHints: undefined as never, callerPid: 300 })).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith('[hooks] unmatched claude hook · hints=none · resolvedRuntimes=0 · agentsOnRuntime=0 · callerPid=300')
  })

  describe('a hook that comes in before its agent has recorded the process it came from', () => {
    afterEach(() => { vi.mocked(processRows).mockReset() })
    // The new engine is 200 and the hook's process, 300, is its child. Pid 100 was the engine a restart
    // killed; nothing in the table is it any more.
    const newEngine = () => tree([300, 200], [200, 1])
    /** Asks, and says when the hook has started waiting: once it has been answered with `onWait`. */
    const ask = (hooks: ReturnType<typeof setup>['hooks'], panes = ['%1'], onWait?: () => void) => {
      let answer: Awaited<ReturnType<typeof hooks.resolveHookAgent>> | undefined
      let waited = false
      const asked = hooks.resolveHookAgent({ engine: 'claude', runtimeHints: panes.map(hint), callerPid: 300, onWait: () => { waited = true; onWait?.() } })
        .then((agent) => { answer = agent })
      const waiting = () => vi.waitFor(() => expect(waited).toBe(true))
      return { asked, waiting, answer: () => answer }
    }

    it('in a restart, waits while the recorded process is one that is gone, and belongs to the agent once the new one is recorded', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1', 100) }
      vi.mocked(processRows).mockResolvedValue(newEngine() as never)
      const onWait = vi.fn()
      const hook = ask(setup(onPane).hooks, ['%1', '%9'], onWait)
      await hook.waiting()
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(hook.answer()).toBeUndefined()
      // Said before the wait, so the hook is answered then: its engine waits on it, and its client gives
      // up after 500ms (hook/notify.mjs).
      expect(onWait).toHaveBeenCalledTimes(1)
      // What restart.ts does once the new process is found and probed.
      onPane['%1'] = agent('a1', 200)
      await hook.asked
      expect(hook.answer()).toEqual(agent('a1', 200))
      expect(onWait).toHaveBeenCalledTimes(1)
      expect(console.log).not.toHaveBeenCalled()
    })

    it('in a resume, waits while the row has no process yet, and belongs to it once the resume records one', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValue(newEngine() as never)
      const hook = ask(setup(onPane).hooks)
      await hook.waiting()
      expect(hook.answer()).toBeUndefined()
      // What resumeAgentService.ts does once waitForResumedAgent finds the engine in the pane.
      onPane['%1'] = agent('a1', 200)
      await hook.asked
      expect(hook.answer()).toEqual(agent('a1', 200))
    })

    it('when discovery was too slow to open its agent, waits for the agent to appear on its pane', async () => {
      // A hook from an engine started by hand in a terminal: only a discovery pass opens its agent, and
      // the pass outran its deadline (a loaded machine). Nothing is on the pane yet, so nothing waited.
      const onPane: Record<string, RegisteredSession> = {}
      vi.mocked(processRows).mockResolvedValue(newEngine() as never)
      const slow = setup(onPane, { agentReconciler: { triggerHint: vi.fn(async () => false), nudge: vi.fn() } as unknown as EngineHookDeps['agentReconciler'] })
      const onWait = vi.fn()
      const hook = ask(slow.hooks, ['%1'], onWait)
      await hook.waiting()
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(hook.answer()).toBeUndefined()
      expect(onWait).toHaveBeenCalledTimes(1)
      // The pass, done at last, opens the agent on the pane with the engine the hook came from.
      onPane['%1'] = agent('a1', 200)
      await hook.asked
      expect(hook.answer()).toEqual(agent('a1', 200))
    })

    it('when the pass that would open its agent could not publish what it observed, waits for the agent to appear on its pane', async () => {
      const onPane: Record<string, RegisteredSession> = {}
      vi.mocked(processRows).mockResolvedValue(newEngine() as never)
      const failed = setup(onPane, { agentReconciler: {
        triggerHint: vi.fn(async () => { throw new IdentityReadUnavailable('the observed process changed before publication') }),
        nudge: vi.fn(),
      } as unknown as EngineHookDeps['agentReconciler'] })
      const onWait = vi.fn()
      const hook = ask(failed.hooks, ['%1'], onWait)
      await hook.waiting()
      expect(onWait).toHaveBeenCalledTimes(1)
      // The next pass opens the agent.
      onPane['%1'] = agent('a1', 200)
      await hook.asked
      expect(hook.answer()).toEqual(agent('a1', 200))
    })

    // On Windows a shell (PowerShell, cmd.exe) stays the hook's parent and exits with it: once `onWait` has
    // answered the hook, the caller is gone from the table. It still belongs to its engine.
    it('belongs to the agent after the wait though its own process has exited by then, by its ancestry as it arrived', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1', 100) }
      vi.mocked(processRows).mockResolvedValueOnce(newEngine() as never).mockResolvedValue(tree([200, 1]) as never)
      const hook = ask(setup(onPane).hooks)
      await hook.waiting()
      onPane['%1'] = agent('a1', 200)
      await hook.asked
      expect(hook.answer()).toEqual(agent('a1', 200))
    })

    it('reads who it came from as it arrives, while the reconcile pass for its pane still runs', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1', 200) }
      vi.mocked(processRows).mockResolvedValueOnce(newEngine() as never)
      let readDuringPass = -1
      const { hooks } = setup(onPane, { agentReconciler: {
        triggerHint: vi.fn(async () => { readDuringPass = vi.mocked(processRows).mock.calls.length; return true }),
        nudge: vi.fn(),
      } as unknown as EngineHookDeps['agentReconciler'] })
      expect(await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 })).toEqual(agent('a1', 200))
      expect(readDuringPass).toBe(1)
    })

    it('none when what is recorded is a process it does not come from', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValue(newEngine() as never)
      const other = ask(setup(onPane).hooks)
      await other.waiting()
      onPane['%1'] = agent('a1', 999)
      await other.asked
      expect(other.answer()).toBeNull()
      expect(console.log).toHaveBeenLastCalledWith('[hooks] unmatched claude hook · hints=tmux:%1 · resolvedRuntimes=1 · agentsOnRuntime=1'
        + ' · callerPid=300 · caller is not a descendant of that engine process')
    })

    it('waits no longer than its bound for a record that does not come', async () => {
      vi.useFakeTimers()
      try {
        vi.mocked(processRows).mockResolvedValue(newEngine() as never)
        const hook = ask(setup({ '%1': agent('a1', 100) }).hooks)
        await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS - 1)
        expect(hook.answer()).toBeUndefined()
        await vi.advanceTimersByTimeAsync(1)
        await hook.asked
        expect(hook.answer()).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it('is not cut short by a step of the wall clock, as a wake or an NTP correction makes', async () => {
      // Round 29 steps the clock under working agents; a deadline on the wall clock ended this wait at
      // the first poll after a step forward, and the hook was dropped as if its record never came.
      vi.useFakeTimers()
      try {
        const onPane: Record<string, RegisteredSession> = { '%1': agent('a1', 100) }
        vi.mocked(processRows).mockResolvedValue(newEngine() as never)
        const hook = ask(setup(onPane).hooks)
        await vi.advanceTimersByTimeAsync(1_000)
        vi.setSystemTime(Date.now() + 3 * 3_600_000)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(hook.answer()).toBeUndefined()
        onPane['%1'] = agent('a1', 200)
        await vi.advanceTimersByTimeAsync(200)
        await hook.asked
        expect(hook.answer()).toEqual(agent('a1', 200))
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // A `ps` that fails (past its 3 s on a busy computer) is "could not look", not "no agent of this caller": refused as
  // none, a finished agent's Stop was dropped and its turn stayed Working on every screen (#6395).
  describe('a hook while the process table cannot be read', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
    afterEach(() => { vi.useRealTimers(); vi.mocked(processRows).mockReset() })
    const claude = (hooks: ReturnType<typeof setup>['hooks'], over: Partial<Parameters<typeof hooks.resolveHookAgent>[0]> = {}) =>
      hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300, ...over })

    it('waits for a table it could not read, reads it again, and matches the caller as at once', async () => {
      const a1 = agent('a1', 100)
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
        .mockResolvedValueOnce(tree([300, 200], [200, 100], [100, 1]) as never)
      const onWait = vi.fn(), onTableWait = vi.fn()
      const answer = claude(setup({ '%1': a1 }).hooks, { onWait, onTableWait })
      await vi.advanceTimersByTimeAsync(500)
      expect(await answer).toEqual(a1)
      expect(onTableWait).toHaveBeenCalledOnce()
      expect(onWait).not.toHaveBeenCalled()
      expect(processRows).toHaveBeenCalledTimes(3)
      expect(console.log).toHaveBeenCalledWith('[hooks] claude hook: process table read after 500 ms · 3 reads')
    })

    it('is refused as unread, not as no agent, once 20 s pass with no table, said once a minute', async () => {
      vi.mocked(processRows).mockResolvedValue(null)
      const { hooks } = setup({ '%1': agent('a1', 100) })
      const first = claude(hooks)
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await first).toBe('unread')
      const reads = vi.mocked(processRows).mock.calls.length
      expect(console.warn).toHaveBeenCalledExactlyOnceWith(`[hooks] claude hook refused · process table unread for 20 s · read ${reads} times`)
      const second = claude(hooks)
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await second).toBe('unread')
      expect(console.warn).toHaveBeenCalledOnce()
    })

    it('reads the table at most once each 250 ms however many hooks wait, and holds up none of them', async () => {
      const onPane: Record<string, RegisteredSession> = {}
      const pairs: Array<[number, number]> = []
      for (let i = 0; i < 50; i++) {
        onPane[`%${i}`] = agent(`a${i}`, 1_000 + i)
        pairs.push([2_000 + i, 1_000 + i], [1_000 + i, 1])
      }
      let readable = false
      vi.mocked(processRows).mockImplementation(async () => (readable ? tree(...pairs) : null) as never)
      const { hooks } = setup(onPane)
      const answers = Array.from({ length: 50 }, (_, i) =>
        hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint(`%${i}`)], callerPid: 2_000 + i }))
      await vi.advanceTimersByTimeAsync(1_999)
      readable = true
      await vi.advanceTimersByTimeAsync(1)
      expect(await Promise.all(answers)).toEqual(Array.from({ length: 50 }, (_, i) => onPane[`%${i}`]))
      expect(vi.mocked(processRows).mock.calls.length).toBeLessThanOrEqual(1 + 2_000 / 250 + 1)
    })

    it('waits after a read as long as that read took', async () => {
      const began = performance.now()
      const starts: number[] = []
      vi.mocked(processRows).mockImplementation(() => {
        starts.push(performance.now() - began)
        return new Promise(resolve => setTimeout(() => resolve(null), 1_000))
      })
      const answer = claude(setup({ '%1': agent('a1', 100) }).hooks)
      await vi.advanceTimersByTimeAsync(1_999)
      expect(starts).toEqual([0])
      await vi.advanceTimersByTimeAsync(1)
      expect(starts).toEqual([0, 2_000])
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS + 2_000)
      expect(await answer).toBe('unread')
    })

    /** When the hook first waited for a table, and when its answer came: what the 20 s bound is held to. */
    const timed = (hooks: ReturnType<typeof setup>['hooks'], over: Partial<Parameters<typeof hooks.resolveHookAgent>[0]> = {}) => {
      const at = { waited: NaN, answered: NaN }
      const answer = claude(hooks, { ...over, onTableWait: () => { at.waited = performance.now() } })
        .then(value => { at.answered = performance.now(); return value })
      return { answer, at }
    }

    it('ends its wait within 20 s of the first, though a pause and a read would end past it', async () => {
      // Each read takes 1.5 s, so each pause does too: a read whose pause began just inside 20 s ended 1 s past it.
      vi.mocked(processRows).mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(null), 1_500)))
      const { answer, at } = timed(setup({ '%1': agent('a1', 100) }).hooks)
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS + 5_000)
      expect(await answer).toBe('unread')
      expect(at.answered - at.waited).toBeLessThanOrEqual(PROCESS_RECORD_WAIT_MS)
    })

    it('waits for the table after the process-record wait only for what is left of the 20 s', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(tree([300, 200], [200, 1]) as never)
        .mockResolvedValue(null)
      const { answer, at } = timed(setup(onPane).hooks)
      await vi.advanceTimersByTimeAsync(10_000)
      onPane['%1'] = agent('a1', 200)
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS + 5_000)
      expect(await answer).toBe('unread')
      expect(at.answered - at.waited).toBeLessThanOrEqual(PROCESS_RECORD_WAIT_MS)
    })

    // #6395: a Hermes hook's gateway check waited up to 20 s for a table, and its resolution after it 20 s more.
    it('waits for the table in a resolution only for what is left of the 20 s an engine\'s own check of its caller began', async () => {
      vi.mocked(processRows).mockResolvedValue(null)
      const { hooks } = setup({ '%1': agent('a1', 100) })
      let began = NaN
      const table = hooks.readProcessTable('hermes', () => { began = performance.now() })
      await vi.advanceTimersByTimeAsync(15_000)
      vi.mocked(processRows).mockResolvedValueOnce(tree([300, 1]) as never)
      await vi.advanceTimersByTimeAsync(250)
      expect(await table).toEqual(tree([300, 1]))
      let answered = NaN
      const answer = claude(hooks, { engine: 'hermes', tableWaitBegan: began }).then(value => { answered = performance.now(); return value })
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS + 5_000)
      expect(await answer).toBe('unread')
      expect(answered - began).toBeLessThanOrEqual(PROCESS_RECORD_WAIT_MS)
    })

    // #6395: a wait that begins past the bound had a negative timer, which Node 24 warns of
    // (TimeoutNegativeWarning) for each such hook.
    it('answers at once a wait for the table that begins past the 20 s, setting no timer before now', async () => {
      const timeouts = vi.spyOn(globalThis, 'setTimeout')
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(tree([300, 200], [200, 1]) as never)
        .mockResolvedValue(null)
      let recordWait = NaN, answered = NaN
      const answer = claude(setup({ '%1': agent('a1') }).hooks, { onWait: () => { recordWait = performance.now() } })
        .then(value => { answered = performance.now(); return value })
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS + 5_000)
      expect(await answer).toBe('unread')
      // Its table wait began once the record wait was over, past the 20 s of its first: answered as it began.
      expect(answered - recordWait).toBeGreaterThanOrEqual(PROCESS_RECORD_WAIT_MS)
      expect(answered - recordWait).toBeLessThanOrEqual(PROCESS_RECORD_WAIT_MS + 100)
      expect(timeouts.mock.calls.filter(([, ms]) => (ms ?? 0) < 0)).toEqual([])
    })

    it('refuses a caller that is not ours once its table is read late', async () => {
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(tree([300, 200], [100, 1]) as never)
      const answer = claude(setup({ '%1': agent('a1', 100) }).hooks)
      await vi.advanceTimersByTimeAsync(250)
      expect(await answer).toBeNull()
      expect(console.log).toHaveBeenCalledWith('[hooks] unmatched claude hook · hints=tmux:%1 · resolvedRuntimes=1 · agentsOnRuntime=1'
        + ' · callerPid=300 · caller is not a descendant of that engine process')
    })

    it('waits the same after the process-record wait (after the pane commit: the Cursor admission case, unreadable once)', async () => {
      // The new engine is 200, the hook's process 300 its child; the row has recorded no process yet.
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 1]) as never).mockResolvedValueOnce(null)
        .mockResolvedValue(tree([300, 200], [200, 1]) as never)
      const onWait = vi.fn(), onTableWait = vi.fn()
      const answer = claude(setup(onPane).hooks, { onWait, onTableWait })
      await vi.advanceTimersByTimeAsync(0)
      expect(onWait).toHaveBeenCalledOnce()
      // What a resume does once it finds the engine in the pane.
      onPane['%1'] = agent('a1', 200)
      await vi.advanceTimersByTimeAsync(100)
      expect(onTableWait).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(250)
      expect(await answer).toEqual(agent('a1', 200))
      expect(onWait).toHaveBeenCalledOnce()
      expect(onTableWait).toHaveBeenCalledOnce()
    })

    it('is refused as unread when the table stays unread after the process-record wait', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValueOnce(tree([300, 200], [200, 1]) as never).mockResolvedValue(null)
      const onWait = vi.fn(), onTableWait = vi.fn()
      const answer = claude(setup(onPane).hooks, { onWait, onTableWait })
      await vi.advanceTimersByTimeAsync(0)
      expect(onWait).toHaveBeenCalledOnce()
      onPane['%1'] = agent('a1', 200)
      await vi.advanceTimersByTimeAsync(100)
      expect(onTableWait).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await answer).toBe('unread')
    })

    it('is refused as unread when the table stays unread after the pane commit', async () => {
      const operations = createPaneOperations()
      const c1 = { ...agent('cursor-1'), engine: 'cursor' } as RegisteredSession
      let commit!: () => void
      const work = operations.run(c1.agentId, () => new Promise<void>(done => { commit = done }))
      vi.mocked(processRows).mockResolvedValueOnce(tree([300, 1]) as never).mockResolvedValue(null)
      const onWait = vi.fn(), onTableWait = vi.fn()
      const answer = setup({ '%1': c1 }, { panePending: operations.pending }).hooks
        .resolveHookAgent({ engine: 'cursor', runtimeHints: [hint('%1')], callerPid: 300, onWait, onTableWait })
      await vi.advanceTimersByTimeAsync(0)
      expect(onWait).toHaveBeenCalledOnce()
      commit()
      await work
      await vi.advanceTimersByTimeAsync(0)
      expect(onTableWait).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await answer).toBe('unread')
    })

    it('says it waits for the table once, though it waits for it before the process-record wait and after it', async () => {
      const onPane: Record<string, RegisteredSession> = { '%1': agent('a1') }
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(tree([300, 200], [200, 1]) as never)
        .mockResolvedValueOnce(null).mockResolvedValue(tree([300, 200], [200, 1]) as never)
      const onWait = vi.fn(), onTableWait = vi.fn()
      const answer = claude(setup(onPane).hooks, { onWait, onTableWait })
      await vi.advanceTimersByTimeAsync(250)
      expect(onWait).toHaveBeenCalledOnce()
      onPane['%1'] = agent('a1', 200)
      await vi.advanceTimersByTimeAsync(100 + 250)
      expect(await answer).toEqual(agent('a1', 200))
      expect(processRows).toHaveBeenCalledTimes(4)
      expect(onTableWait).toHaveBeenCalledOnce()
    })

    it('reads the table for an engine\'s own check of its caller the same way, waiting for one it could not read', async () => {
      vi.mocked(processRows).mockResolvedValueOnce(null).mockResolvedValueOnce(tree([300, 1]) as never)
      const onTableWait = vi.fn()
      const table = setup().hooks.readProcessTable('hermes', onTableWait)
      await vi.advanceTimersByTimeAsync(250)
      expect(await table).toEqual(tree([300, 1]))
      expect(onTableWait).toHaveBeenCalledOnce()
    })

    it('refuses at once a hook over 256 waiting, says so once a minute with how many, and waits again once there is room', async () => {
      vi.mocked(processRows).mockResolvedValue(null)
      const { hooks } = setup({ '%1': agent('a1', 100) })
      const waiting = Array.from({ length: PROCESS_TABLE_WAITERS_MAX }, () => claude(hooks))
      await vi.advanceTimersByTimeAsync(0)
      const onTableWait = vi.fn()
      expect(await claude(hooks, { onTableWait })).toBe('full')
      expect(onTableWait).not.toHaveBeenCalled()
      const full = '[hooks] claude hook refused · 256 hooks already wait for the process table · 1'
      expect(console.warn).toHaveBeenCalledExactlyOnceWith(full)
      expect(await claude(hooks)).toBe('full')
      expect(console.warn).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(new Set(await Promise.all(waiting))).toEqual(new Set(['unread']))
      const again = claude(hooks, { onTableWait })
      await vi.advanceTimersByTimeAsync(0)
      expect(onTableWait).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(await again).toBe('unread')
    })

    it('holds the bound when two hooks that came with room find the table unread together', async () => {
      vi.mocked(processRows).mockResolvedValue(null)
      const { hooks } = setup({ '%1': agent('a1', 100) })
      const waiting = Array.from({ length: PROCESS_TABLE_WAITERS_MAX - 1 }, () => claude(hooks))
      await vi.advanceTimersByTimeAsync(0)
      const onTableWait = [vi.fn(), vi.fn()]
      const late = onTableWait.map(seen => claude(hooks, { onTableWait: seen }))
      await vi.advanceTimersByTimeAsync(250)
      expect(onTableWait.filter(seen => seen.mock.calls.length)).toHaveLength(1)
      expect(console.warn).toHaveBeenCalledExactlyOnceWith('[hooks] claude hook refused · 256 hooks already wait for the process table · 1')
      await vi.advanceTimersByTimeAsync(PROCESS_RECORD_WAIT_MS)
      expect(new Set(await Promise.all(late))).toEqual(new Set(['full', 'unread']))
      expect(new Set(await Promise.all(waiting))).toEqual(new Set(['unread']))
    })
  })

  // The engine runs its SessionEnd hook itself, so the pass that hook asks for still sees it, and counts no miss. Nothing
  // else told of the exit in a pane nobody views: the agent read as running until the 30 s backstop, then 5 s more (#5674).
  it('a SessionEnd whose engine goes a moment after it: its agent is dormant within 10 s, with no view of its pane', async () => {
    vi.useFakeTimers()
    const runtime = { backend: 'tmux' as const, paneId: '%1' }
    const row = { ...agent('a1', 100), active: true, sessionId: 's1', runtimes: [runtime], primaryRuntimeKey: terminalRouteKey(runtime) } as RegisteredSession
    let running = true
    const onDormant = vi.fn(() => { row.active = false })
    const probe = vi.fn(async () => ({ processTableAvailable: true, ambiguousPlacements: new Set<string>(),
      targets: [{ instanceId: 'tmux:default', result: { state: 'available' as const, roots: [{ runtime, rootPid: 1, cwd: '/work' }] } }],
      agents: running ? [{ engine: 'claude' as const, cwd: '/work', processIdentity: row.processIdentity!, args: 'claude',
        resumeSessionId: null, runtimes: [runtime], primaryRuntimeKey: terminalRouteKey(runtime) }] : [] }))
    const reconciler = new TerminalAgentReconciler({ current: () => [row], backends: [], backendOrder: ['tmux'], probe,
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved: vi.fn() })
    try {
      await reconciler.start(30_000)
      await vi.advanceTimersByTimeAsync(1_000)
      setup({}, { agentReconciler: reconciler }).hooks.onSessionEnd('s1', 'exit')
      await vi.advanceTimersByTimeAsync(100)
      running = false
      // The hook's own pass ran at once, and saw it.
      expect(probe).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(9_900)
      expect(onDormant).toHaveBeenCalledOnce()
      // One more look and its confirmation, then the backstop's pace again.
      expect(probe).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(29_000)
      expect(probe).toHaveBeenCalledTimes(4)
    } finally { reconciler.stop(); vi.useRealTimers() }
  })
})

describe('installing every engine\'s hooks', () => {
  const installs = [
    engineHooks.claude.install, engineHooks.codex.install, hooks.installCursorHooks, hooks.installOpencodePlugin,
    hooks.installKiloPlugin, hooks.installPiExtension, hooks.installAmpPlugin, hooks.installHermesHooks,
    hooks.installDevinHooks, hooks.installCommandCodeHooks, hooks.installGrokHooks, hooks.installAgyHooks,
    hooks.installCopilotHooks,
  ]
  const startupArgs = (install: unknown) => install === hooks.installOpencodePlugin || install === hooks.installHermesHooks
    ? [4242, undefined, { current: expect.any(Function) }] : [4242, { current: expect.any(Function) }]
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); loading.stalled = false })

  it('points all thirteen at the bound port without loading optional code', async () => {
    await installEngineHooks(4242)
    for (const install of installs) expect(install).toHaveBeenCalledWith(...startupArgs(install))
    expect(console.warn).not.toHaveBeenCalled()
    expect(loadEngine).not.toHaveBeenCalled()
  })

  it('installs OpenCode\'s plugin before a spawn without loading optional code', async () => {
    expect(await installOpencodePluginBeforeSpawn(4242)).toBe(true)
    expect(hooks.installOpencodePlugin).toHaveBeenCalledWith(4242)
    loading.stalled = true
    expect(await installOpencodePluginBeforeSpawn(4242)).toBe(true)
    expect(hooks.installOpencodePlugin).toHaveBeenCalledTimes(2)
    expect(loadEngine).not.toHaveBeenCalled()
  })

  it('keeps other native installers moving while the bounded version probe waits', async () => {
    let finish!: () => void
    vi.mocked(hooks.installOpencodePlugin).mockImplementationOnce(() => new Promise<boolean>(done => { finish = () => done(true) }))
    let completed = false
    const installed = installEngineHooks(4242)
    const pending = installed.settled.then(() => { completed = true })
    expect(hooks.installCopilotHooks).toHaveBeenCalledWith(...startupArgs(hooks.installCopilotHooks))
    await Promise.resolve()
    expect(completed).toBe(false)
    finish()
    await pending
    installed.close()
    expect(completed).toBe(true)
  })

  it('returns shutdown authority while all thirteen native preparations are still waiting', async () => {
    const writes: Array<{ current: () => boolean; finish: (ready: boolean) => void }> = []
    for (const install of installs) (install as Mock).mockImplementationOnce((...args: unknown[]) => {
      const { current } = args.at(-1) as { current: () => boolean }
      return new Promise<boolean>(finish => { writes.push({ current, finish }) })
    })
    const installed = installEngineHooks(4242, { environment: {} })
    expect(writes).toHaveLength(13)
    expect(writes.every(write => write.current())).toBe(true)
    installed.close()
    expect(writes.every(write => !write.current())).toBe(true)
    for (const write of writes) write.finish(false)
    await installed.settled
  })

  it('contains an asynchronous native installer rejection', async () => {
    vi.mocked(hooks.installOpencodePlugin).mockRejectedValueOnce(new Error('probe unavailable'))
    const installed = await installEngineHooks(4242)
    expect(hooks.installCopilotHooks).toHaveBeenCalledWith(...startupArgs(hooks.installCopilotHooks))
    expect(console.warn).toHaveBeenCalledWith('[hooks] opencode install skipped · Error')
    installed.close()
  })

  it('does not launch from an obsolete native installation', async () => {
    vi.mocked(hooks.installOpencodePlugin).mockResolvedValueOnce(false)
    expect(await installOpencodePluginBeforeSpawn(4242)).toBe(false)
  })

  it('passes the confirmed executable through to native preparation', async () => {
    const snapshot = { command: '/fixture/opencode', identity: 'file-v2', major: 2, current: () => true }
    vi.mocked(hooks.installOpencodePlugin).mockResolvedValueOnce(true)
    expect(await installOpencodePluginBeforeSpawn(4242, snapshot)).toBe(true)
    expect(hooks.installOpencodePlugin).toHaveBeenLastCalledWith(4242, snapshot)
  })

  it('reports synchronous and asynchronous holds without suppressing sibling installers', async () => {
    ;(hooks.installCursorHooks as Mock).mockReturnValueOnce(false)
    vi.mocked(hooks.installOpencodePlugin).mockResolvedValueOnce(false)
    const installed = await installEngineHooks(4242, { environment: {} })
    expect(console.warn).toHaveBeenCalledWith('[hooks] cursor install skipped · native hook preparation is unavailable')
    expect(console.warn).toHaveBeenCalledWith('[hooks] opencode install skipped · native hook preparation is unavailable')
    expect(hooks.installCopilotHooks).toHaveBeenCalledWith(...startupArgs(hooks.installCopilotHooks))
    installed.close()
  })

  // Review of #3954: an installer stopped by a missing notify.mjs says so in its own line, and the startup refresh added a
  // generic second one for each of those engines. An engine whose hooks do not run it still gets the generic line.
  it('says a failure once: nothing more for an engine whose installer named a missing notify.mjs', async () => {
    vi.mocked(missingHookScript).mockImplementation(engine => engine === 'opencode' ? null : '/opt/harness/hook/notify.mjs')
    try {
      vi.mocked(engineHooks.codex.install).mockReturnValueOnce(false as never)
      vi.mocked(hooks.installCursorHooks).mockReturnValueOnce(false as never)
      vi.mocked(hooks.installHermesHooks).mockResolvedValueOnce(false)
      vi.mocked(hooks.installOpencodePlugin).mockResolvedValueOnce(false)
      const installed = installEngineHooks(4242, { environment: {} })
      await installed.settled
      expect(vi.mocked(console.warn).mock.calls).toEqual([['[hooks] opencode install skipped · native hook preparation is unavailable']])
      installed.close()
    } finally { vi.mocked(missingHookScript).mockReset().mockReturnValue(null) }
  })

  it('retries failed hook preparation before considering a home adopted', async () => {
    vi.useFakeTimers()
    vi.mocked(recoverEngineHomes).mockReturnValue({ claude: ['/fixture/claude'], codex: [] })
    vi.mocked(engineHooks.claude.installIn).mockResolvedValueOnce(false)
    const installed = await installEngineHooks(4242, { environment: {} })
    await vi.advanceTimersByTimeAsync(0)
    try {
      // The hold names the engine by a code, as its kind: never an error's words.
      expect(console.warn).toHaveBeenCalledWith('[hooks] home adoption held · CLAUDE_HOOKS_UNAVAILABLE')
      expect(engineHooks.claude.installIn).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(engineHooks.claude.installIn).toHaveBeenCalledTimes(2)
      expect(engineHooks.claude.installIn).toHaveBeenLastCalledWith(4242, '/fixture/claude', { current: expect.any(Function) })
    } finally {
      installed.close(); vi.useRealTimers()
      vi.mocked(recoverEngineHomes).mockReturnValue({ claude: [], codex: [] })
    }
  })

  it('starts in the original order and exposes completion separately from the controller', async () => {
    const order: string[] = []
    for (const [index, install] of installs.entries()) (install as Mock).mockImplementationOnce(() => { order.push(String(index)); return index === 3 ? Promise.resolve(true) : true })
    const done = installEngineHooks(4242)
    expect(order).toEqual(installs.map((_, index) => String(index)))
    await done.settled
    done.close()
    expect(order).toEqual(installs.map((_, index) => String(index)))
  })

  it('only the engines asked for (HOOK_INSTALL_ENGINES), the homes they moved included', async () => {
    vi.mocked(recoverEngineHomes).mockReturnValueOnce({ claude: ['/w/claude'], codex: ['/w/codex'] })
    await installEngineHooks(4242, { only: new Set(['codex']), environment: {} })
    expect(engineHooks.codex.install).toHaveBeenCalledWith(...startupArgs(engineHooks.codex.install))
    expect(engineHooks.codex.installIn).toHaveBeenCalledWith(4242, '/w/codex', { current: expect.any(Function) })
    for (const install of installs.filter((one) => one !== engineHooks.codex.install)) expect(install).not.toHaveBeenCalled()
    expect(engineHooks.claude.installIn).not.toHaveBeenCalled()
    // Claude Code's and Codex's alone load none of the other engines' code.
    expect(loadEngine).not.toHaveBeenCalled()
    await installEngineHooks(4242, { only: new Set(['kilo']), environment: {} })
    expect(hooks.installKiloPlugin).toHaveBeenCalledWith(...startupArgs(hooks.installKiloPlugin))
    expect(hooks.installCursorHooks).not.toHaveBeenCalled()
  })

  it.each([false, true])('installs every vendor with optional imports unavailable (stalled=%s)', async (stalled) => {
    loading.stalled = stalled
    await installEngineHooks(4242, { environment: {} })
    for (const install of installs) expect(install).toHaveBeenCalledWith(...startupArgs(install))
    expect(loadEngine).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  // lib/engineHomes.ts: with CLAUDE_CONFIG_DIR or CODEX_HOME in the person's profile, no agent ever bound.
  it('puts the hooks in every home adopted on an earlier boot, at every start', async () => {
    vi.mocked(recoverEngineHomes).mockReturnValueOnce({ claude: ['/w/claude'], codex: ['/w/codex'] })
    await installEngineHooks(4242, { environment: {} })
    expect(engineHooks.claude.installIn).toHaveBeenCalledWith(4242, '/w/claude', { current: expect.any(Function) })
    expect(engineHooks.codex.installIn).toHaveBeenCalledWith(4242, '/w/codex', { current: expect.any(Function) })
    expect(recoverEngineHomes).toHaveBeenCalledTimes(1)
  })

  it('adopts the homes its own environment moves, then the login shell\'s once that is read, and installs there', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const own = { CLAUDE_CONFIG_DIR: '/m/claude' }
    const shell = { CODEX_HOME: '/s/codex' }
    vi.mocked(confirmHomes)
      .mockReturnValueOnce({ claude: '/m/claude', codex: null })
      .mockReturnValueOnce({ claude: null, codex: '/s/codex' })
    void installEngineHooks(4242, { environment: own, loginShell: Promise.resolve(shell) })
    expect(confirmHomes).toHaveBeenCalledWith(own)
    expect(engineHooks.claude.installIn).toHaveBeenCalledWith(4242, '/m/claude', { current: expect.any(Function) })
    await Promise.resolve()
    expect(log).toHaveBeenCalledWith('[hooks] Claude Code hooks installed in its adopted home')
    await Promise.resolve()
    expect(confirmHomes).toHaveBeenLastCalledWith(shell)
    expect(engineHooks.codex.installIn).toHaveBeenCalledWith(4242, '/s/codex', { current: expect.any(Function) })
    await Promise.resolve()
    expect(log).toHaveBeenCalledWith('[hooks] Codex hooks installed in its adopted home')
  })

  it('reads the daemon\'s own environment when none is given, and logs nothing when nothing moved', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubEnv('CODEX_HOME', '/fixture/codex')
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/fixture/claude')
    try {
      await installEngineHooks(4242)
      expect(confirmHomes).toHaveBeenCalledWith({ CODEX_HOME: '/fixture/codex', CLAUDE_CONFIG_DIR: '/fixture/claude' })
      expect(log).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })

  it('contains a rejected login-shell read and fences a late successful read after close', async () => {
    const rejected = await installEngineHooks(4242, { environment: {}, loginShell: Promise.reject('fixture unavailable') })
    expect(console.warn).toHaveBeenCalledWith('[hooks] login-shell homes unavailable · string')
    rejected.close()
    await installEngineHooks(4242, { environment: {}, loginShell: Promise.reject(new Error('fixture failed')) })
    expect(console.warn).toHaveBeenLastCalledWith('[hooks] login-shell homes unavailable · Error')
    let resolve!: (environment: NodeJS.ProcessEnv) => void
    const installed = await installEngineHooks(4242, { environment: {}, loginShell: new Promise(done => { resolve = done }) })
    const calls = vi.mocked(confirmHomes).mock.calls.length
    installed.close(); resolve({ CODEX_HOME: '/late' }); await Promise.resolve()
    expect(confirmHomes).toHaveBeenCalledTimes(calls)
  })

  it('reports held home adoption without withholding other installers, then recovers', async () => {
    vi.useFakeTimers()
    vi.mocked(confirmHomes).mockImplementationOnce(() => { throw new Error('fixture durability unavailable') })
    const installed = await installEngineHooks(4242, { environment: {} })
    await vi.advanceTimersByTimeAsync(0)
    try {
      expect(console.warn).toHaveBeenCalledWith('[hooks] home adoption held · Error')
      for (const install of installs) expect(install).toHaveBeenCalledWith(...startupArgs(install))
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await vi.advanceTimersByTimeAsync(1_000)
      expect(log).toHaveBeenCalledWith('[hooks] home adoption recovered')
    } finally { installed.close(); vi.useRealTimers() }
  })

  it('one at a time: a vendor whose install throws is skipped and named, and the rest still install', async () => {
    vi.mocked(engineHooks.codex.install).mockImplementationOnce(() => { throw new Error('config.toml is read-only') })
    vi.mocked(hooks.installGrokHooks).mockImplementationOnce(() => { throw 'settings mid-write' })
    await installEngineHooks(4242)
    expect(console.warn).toHaveBeenCalledWith('[hooks] codex install skipped · Error')
    expect(console.warn).toHaveBeenCalledWith('[hooks] grok install skipped · string')
    for (const install of installs) expect(install).toHaveBeenCalledTimes(1)
  })
})


it('returns an immutable authority snapshot across the resolver continuation', async () => {
  const row = agent('original', 100)
  row.runtimes = [{ backend: 'tmux', paneId: '%1' }]
  vi.mocked(processRows).mockResolvedValueOnce(tree([300, 100], [100, 1]) as never)
  const { hooks } = setup({}, { registry: { byAgent: vi.fn(), byRuntimeEngine: () => {
    queueMicrotask(() => {
      row.processIdentity!.startMarker = 'replacement'
      row.runtimes[0]!.paneId = '%2'
    })
    return row
  } } })
  const result = await hooks.resolveHookAgent({ engine: 'claude', runtimeHints: [hint('%1')], callerPid: 300 }) as RegisteredSession
  expect(row.processIdentity!.startMarker).toBe('replacement')
  expect(result?.processIdentity?.startMarker).toBe('m')
  expect(result?.runtimes[0]?.paneId).toBe('%1')
  expect(result).not.toBe(row)
})

it('publishes admission holds without changing binding authority and contains removed rows', () => {
  const row = agent('original', 100)
  row.evidenceRevision = 17
  const { hooks, deps } = setup({ '%1': row })
  hooks.onAdmissionHeld('original', 'Waiting for complete native evidence.')
  expect(row.admissionHold).toBe('Waiting for complete native evidence.')
  expect(row.evidenceRevision).toBe(17)
  hooks.onAdmissionHeld('original', undefined)
  expect(row.admissionHold).toBeUndefined()
  hooks.onAdmissionHeld('removed', 'Waiting')
  expect(deps.syncSession).toHaveBeenCalledTimes(2)
})
