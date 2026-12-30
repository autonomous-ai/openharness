import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { shellValues, windowsAfterExit } from '../../lib/windows/engineStart.js'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkPidRuntime, terminateDeletedAgent } from '../../lib/deleteAgentFallback.js'
import { engineDescendants, treeSurvivors } from '../../lib/processTree.js'
import { buildEngineLaunchArgv } from '../../lib/engineLaunch.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { processRows } from '../../lib/terminalAgentDiscovery.js'
import { ENGINE_SETTLE_MS, lookupPaneEngineProcess, resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { bypassPermissionActive } from '../../lib/processTable.js'
import { AgentRestartCoordinator, restartAgent } from '../../lib/restartAgent.js'
import { setAgentSignaller } from '../../lib/processSignals.js'
import { createPaneSwap, type Door, type PaneSwapDeps } from './swap.js'
import { SessionInputController } from '../../lib/sessionInput.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted } from '../../lib/terminalTypes.js'
import { QuietClock } from '../../lib/hostMove/quiet.js'
import { readInlineScreen } from '../../testing/inlineScreen.js'
import { inlineSubmission } from '../../testing/inlineSubmission.js'
import { createLaunchHelpers } from './launch.js'
import type { RestartAsk } from '../../engines/worker/restartProtocol.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { NATIVE_LAUNCH_MARKER } from '../../lib/nativePaneHold.js'

vi.mock('../../lib/processTree.js', async (real) => ({ ...await real<object>(), engineDescendants: vi.fn() }))
vi.mock('../../lib/deleteAgentFallback.js', async (real) => ({ ...await real<object>(), terminateDeletedAgent: vi.fn(async () => 'terminated') }))
vi.mock('../../lib/engineLaunch.js', async (real) => ({ ...await real<object>(), buildEngineLaunchArgv: vi.fn(() => ['zsh', '-lc', 'claude']) }))
vi.mock('../../lib/terminalAgentDiscovery.js', async (real) => ({ ...await real<object>(), processRows: vi.fn(async () => null) }))
vi.mock('../../lib/paneEngineProcess.js', async (real) => ({
  ...await real<object>(),
  resolvePaneEngineProcess: vi.fn(async () => null),
  lookupPaneEngineProcess: vi.fn(async () => ({ ok: false, unknown: false, reason: 'no engine' })),
}))
vi.mock('../../lib/processTable.js', async (real) => ({
  ...await real<object>(),
  bypassPermissionActive: vi.fn(() => true),
}))

const runtime = { backend: 'tmux', paneId: '%4' } as never
const session = (over: Partial<RegisteredSession> = {}): RegisteredSession =>
  ({ agentId: 'a1', sessionId: 's1', engine: 'claude', registeredAt: 100, tmuxPane: '%4', cwd: '/work',
    processIdentity: { pid: 41, executable: 'claude', startMarker: 'saved' }, ...over }) as RegisteredSession

/** Core's stop of a `claude --bg` job holding the session (core/engines/backgroundJobs.ts), as main.ts hands it in. */
const stopBackgroundJob = vi.fn(async (_engine: string, _ask: unknown, _log: (line: string) => void) => {})

/** The pane the last `setup` swaps in, on its fake tmux backend (`restartTargetOf`'s answer). */
let latest: { backend: never; runtime: never }
const place = () => latest

function setup(row: RegisteredSession | null = session(), over: Partial<PaneSwapDeps> = {}) {
  const tmuxBackend = {
    holdOpen: vi.fn(async () => ({ state: 'succeeded' })),
    respawn: vi.fn(async () => ({ state: 'succeeded' })),
    respawnRefusal: vi.fn(async (request: { env?: Record<string, string> }) => request.env ? 'too old' : null),
    isHeld: vi.fn(async (_runtime: unknown, _token: string) => true),
    server: vi.fn(async (): Promise<string | null> => '41:9'),
  }
  latest = { backend: tmuxBackend as never, runtime }
  const deps: PaneSwapDeps = {
    byAgent: vi.fn(() => row ?? undefined),
    prepareSessionResume: vi.fn(),
    keepAbandonedConversation: vi.fn(),
    serverOf: async (_agentId, { backend }) => backend === 'tmux' ? '41:9' : undefined,
    stopNative: vi.fn(async () => {}),
    stopBackgroundJob: stopBackgroundJob,
    askRunning: vi.fn(async () => null),
    typedAgo: vi.fn(() => Infinity),
    door: vi.fn(),
    ending: vi.fn(),
    ...over,
  }
  return { deps, tmuxBackend, swap: createPaneSwap(deps) }
}

describe('the pane-process swap', () => {
  it('passes the prepared native snapshot into the final argv builder', () => {
    const native = { token: 'prepared-native' } as NativeLaunch
    const prepared = setup().swap.paneSwapDeps(session(), place(), { native })
    prepared.buildArgv({ resumeSessionId: 's1', bypassPermission: false })
    expect(buildEngineLaunchArgv).toHaveBeenCalledWith('claude', expect.objectContaining({ native, resumeSessionId: 's1' }))
  })
  it('reads its own launch\'s held shell by that launch\'s token', async () => {
    const { swap, tmuxBackend } = setup()
    const prepared = swap.paneSwapDeps(session(), place(), { native: { token: 'tok-1' } as NativeLaunch })
    expect(await prepared.heldShell?.()).toBe(true)
    expect(tmuxBackend.isHeld).toHaveBeenCalledExactlyOnceWith(runtime, 'tok-1')
  })
  it('has no held-shell read without a native launch or a backend that can tell', () => {
    const { swap } = setup()
    expect(swap.paneSwapDeps(session(), place(), {}).heldShell).toBeUndefined()
    expect(swap.paneSwapDeps(session(), place(), { native: {} as NativeLaunch }).heldShell).toBeUndefined()
    const cannotTell = { holdOpen: vi.fn(), respawn: vi.fn() } as never
    expect(swap.paneSwapDeps(session(), { backend: cannotTell, runtime }, { native: { token: 'tok-1' } as NativeLaunch }).heldShell).toBeUndefined()
  })
  it('hands the owner\'s launch words to the argv builder, which puts them last, for a restart, a retarget and a host move alike', () => {
    const prepared = setup().swap.paneSwapDeps(session(), place(), { ownerArgs: ['--chrome'] })
    prepared.buildArgv({ resumeSessionId: 's1', bypassPermission: false })
    expect(buildEngineLaunchArgv).toHaveBeenLastCalledWith('claude', expect.objectContaining({ ownerArgs: ['--chrome'] }))
    setup().swap.paneSwapDeps(session(), place(), {}).buildArgv({ bypassPermission: false })
    expect(vi.mocked(buildEngineLaunchArgv).mock.lastCall![1]).not.toHaveProperty('ownerArgs')
  })
  it('wires a background-job check for a plain Claude pane restart, with its own session and env', async () => {
    const prepared = setup().swap.paneSwapDeps(session(), place(), { env: { CLAUDE_CONFIG_DIR: '/custom' } })
    expect(prepared.stopConflictingJob).toBeDefined()
    await prepared.stopConflictingJob!()
    expect(stopBackgroundJob).toHaveBeenCalledWith('claude', expect.objectContaining({
      sessionId: 's1', env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/custom' }),
    }), expect.any(Function))
    // What the stop says reaches the daemon's log as a resume's.
    const said = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      stopBackgroundJob.mock.lastCall![2]('stopped background job bg-1 holding session s1')
      expect(said).toHaveBeenCalledWith('[resume] stopped background job bg-1 holding session s1')
    } finally { said.mockRestore() }
  })
  it('prepares the conversation only while the swap holds: its history is replaced under the same check', async () => {
    const { deps, swap } = setup(session({ engine: 'codex' }))
    let holds = true
    await swap.paneSwapDeps(session({ engine: 'codex' }), place(), {}, null, () => holds).prepareResume!()
    const [prepared, current] = vi.mocked(deps.prepareSessionResume).mock.lastCall!
    expect(prepared).toEqual(session({ engine: 'codex' }))
    expect(current()).toBe(true)
    holds = false
    expect(current()).toBe(false)
  })
  it('skips the background-job check for a non-Claude engine', () => {
    const prepared = setup(session({ engine: 'codex' })).swap.paneSwapDeps(session({ engine: 'codex' }), place())
    expect(prepared.stopConflictingJob).toBeUndefined()
  })
  it('skips the background-job check for a DSH agent: its pane may run on a different host', () => {
    const dshSession = session({ dsh: { id: 'fixture-dsh', url: 'https://example.test' } as never })
    const prepared = setup(dshSession).swap.paneSwapDeps(dshSession, place())
    expect(prepared.stopConflictingJob).toBeUndefined()
  })
  it('still checks for a background job on a captured-native launch, with that launch\'s own environment', async () => {
    // `native` is the captured launch for every ordinary LOCAL Claude run (launchOverrides.ts), not a
    // signal the pane is elsewhere — it must not turn this off. `env` here stands in for what
    // launchOverrides.ts really produces: `native.environment` (its CLAUDE_CONFIG_DIR) merged in already.
    const native: NativeLaunch = { token: 'prepared-native', opencodeMajor: null,
      environment: { CLAUDE_CONFIG_DIR: '/native/claude-home' }, proofs: [], current: () => true,
      prepareHooks: async () => true, permission: async () => 'supported' }
    const prepared = setup().swap.paneSwapDeps(session(), place(), { native, env: { CLAUDE_CONFIG_DIR: '/native/claude-home' } })
    expect(prepared.stopConflictingJob).toBeDefined()
    await prepared.stopConflictingJob!()
    expect(stopBackgroundJob).toHaveBeenCalledWith('claude', expect.objectContaining({
      sessionId: 's1', env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/native/claude-home' }),
    }), expect.any(Function))
  })
  it('refuses, before anything is stopped, a relaunch Windows would run through cmd.exe; builds no launch script for it', () => {
    vi.mocked(buildEngineLaunchArgv).mockClear()
    const tools = mkdtempSync(join(tmpdir(), 'swap-windows-'))
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      writeFileSync(join(tools, 'claude.cmd'), '@echo off\r\nclaude-real %*\r\n')
      vi.stubEnv('PATH', tools)
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const prepared = setup().swap.paneSwapDeps(session(), place(), { extraArgs: ['--append-system-prompt', 'a & b'] })
      expect(prepared.launchRefusal?.({ bypassPermission: false, resumeSessionId: 's1' })).toMatch(/^Harness cannot start claude on Windows .*claude\.cmd is a batch file/)
      const clean = setup().swap.paneSwapDeps(session(), place(), { extraArgs: ['--model', 'opus'] })
      expect(clean.launchRefusal?.({ bypassPermission: false, resumeSessionId: 's1' })).toBeNull()
      expect(buildEngineLaunchArgv).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.unstubAllEnvs()
      rmSync(tools, { recursive: true, force: true })
    }
  })

  it('sends the launch\'s Windows variables (its engine\'s own and a native launch\'s marker) in the respawn env, after its own', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const { swap, tmuxBackend } = setup()
      const native = { token: 'prepared-native' } as NativeLaunch
      await swap.paneSwapDeps(session(), place(), { native, env: { GRID: '1' } }).respawn(['claude'])
      expect(tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, expect.objectContaining({
        command: ['claude'], env: expect.objectContaining({ GRID: '1', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1', [NATIVE_LAUNCH_MARKER]: 'prepared-native',
          // What the pane adds stays beside them: a switch left it out, and the agent lost grid's folder on PATH.
          GRID_NO_UPDATE_CHECK: '1' }),
      }))
      // In the agent's folder, which no launch script enters there, and the pane a shell after the engine.
      expect(tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, expect.objectContaining({ cwd: '/work',
        afterExit: windowsAfterExit('claude', undefined, shellValues('claude', process.env)) }))
      // A grid swap's vendor keys: this launch alone does not inherit them from the host.
      await swap.paneSwapDeps(session(), place(), { clearEnv: ['ANTHROPIC_API_KEY'] }).respawn(['claude'])
      expect(tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, expect.objectContaining({ clearInherited: ['ANTHROPIC_API_KEY'] }))
      expect((tmuxBackend.respawn.mock.lastCall as unknown[])[1]).not.toHaveProperty('clearEnv')
      // A retarget home (retarget.ts: `clearPaneEnv` = the grid's own variables) clears the pane's create env alone,
      // never the person's own variables the host inherited: no provider key, and its list sent apart.
      await swap.paneSwapDeps(session(), place(), { clearPaneEnv: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] }).respawn(['claude'])
      expect(tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, expect.objectContaining({ clearEnv: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] }))
      expect((tmuxBackend.respawn.mock.lastCall as unknown[])[1]).not.toHaveProperty('clearInherited')
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      await swap.paneSwapDeps(session(), place(), { native }).respawn(['claude'])
      expect((tmuxBackend.respawn.mock.lastCall as unknown[] | undefined)?.[1]).not.toHaveProperty('env')
      expect((tmuxBackend.respawn.mock.lastCall as unknown[] | undefined)?.[1]).toMatchObject({ cwd: homedir() })
      expect((tmuxBackend.respawn.mock.lastCall as unknown[] | undefined)?.[1]).not.toHaveProperty('afterExit')
    } finally { Object.defineProperty(process, 'platform', platform) }
  })

  beforeEach(() => {
    vi.mocked(terminateDeletedAgent).mockClear()
    vi.mocked(resolvePaneEngineProcess).mockReset().mockResolvedValue(null)
    vi.mocked(buildEngineLaunchArgv).mockClear()
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('uses the coordinator that already owns boot restore revisions', () => {
    const restartJobs = new AgentRestartCoordinator()
    const boot = restartJobs.revision('a1')
    const swap = createPaneSwap({ ...setup().deps, restartJobs })
    expect(swap.restartJobs).toBe(restartJobs)
    expect(swap.restartJobs.revision('a1')).toBe(boot)
  })

  it('passes revocable ownership into the final signal and tmux dispatch boundaries', async () => {
    const { swap, tmuxBackend } = setup()
    let allowed = true
    const current = () => allowed
    const prepared = swap.paneSwapDeps(session(), place(), {}, null, current)
    expect(prepared.isCurrent?.()).toBe(true)
    await prepared.holdOpen()
    expect(tmuxBackend.holdOpen).toHaveBeenCalledWith(runtime, current, '41:9')
    await prepared.terminate()
    const signalCurrent = vi.mocked(terminateDeletedAgent).mock.lastCall?.[1].current
    expect(signalCurrent?.()).toBe(true)
    allowed = false
    expect(signalCurrent?.()).toBe(false)
    await prepared.respawn(['fixture-engine'])
    expect(tmuxBackend.respawn).toHaveBeenCalledWith(runtime, expect.objectContaining({ current }))
  })

  // Every swap is this one: a plain restart, a move to a grid or another host, a person's Now into another account (#6398).
  describe('before it signals the engine', () => {
    afterEach(() => { vi.useRealTimers(); vi.mocked(terminateDeletedAgent).mockReset().mockResolvedValue('terminated') })
    const others = { process: session().processIdentity, row: session(), stopping: () => {}, signalled: () => {} }
    const swapped = (typedAgo: (at: number) => number, over: Partial<PaneSwapDeps> = {}, into?: typeof others, current = () => true) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      vi.mocked(terminateDeletedAgent).mockClear()
      const began = performance.now(), { swap, deps } = setup(session(), { typedAgo: () => typedAgo(performance.now() - began), ...over })
      const done = swap.paneSwapDeps(session(), place(), {}, null, current, into).terminate()
      return { deps, done, signalledBy: async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms - (performance.now() - began))
        return vi.mocked(terminateDeletedAgent).mock.calls.length > 0
      } }
    }

    it.each([['a plain restart', undefined], ['one into another home', others]] as const)('lets what is being typed go in, and 0.5 s after it, for %s', async (_what, into) => {
      const run = swapped((at) => at < 400 ? 0 : at - 400, {}, into)
      expect([await run.signalledBy(850), await run.signalledBy(950)]).toEqual([false, true])
      expect(await run.done).toBe('terminated')
    })

    it('waits only for what is left of the 0.5 s, and not at all with nothing typed in them', async () => {
      const late = swapped((at) => 300 + at)
      expect([await late.signalledBy(150), await late.signalledBy(250)]).toEqual([false, true])
      vi.useRealTimers()
      expect(await swapped(() => 500).signalledBy(0)).toBe(true)
    })

    it('goes on after 3 s of typing that does not end', async () => {
      const run = swapped(() => 0)
      expect([await run.signalledBy(2_950), await run.signalledBy(3_050)]).toEqual([false, true])
    })

    // Claude Code writes a message down only once its prompt hook ran, a second or more on a slow computer, and one stopped
    // before that was in no file (#6398). The input and the clock, as core/main.ts tells them the engine's word.
    it.each([['a plain restart', undefined], ['one into another home', others]] as const)('waits for its engine to say it took each message typed, then 0.5 s, for %s', async (_what, into) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
      vi.mocked(terminateDeletedAgent).mockClear()
      const quiet = new QuietClock({ now: Date.now }), input = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: (id) => ['s1', 'a1'].includes(id) ? session() : undefined, validateRuntime: async () => true, inject: async () => true,
        sendKey: async () => true, capture: async () => `✻ Working… (3s)\n\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`, onError: () => {} })
      const typed = async (text: string) => { input.submit('a1', text); await vi.advanceTimersByTimeAsync(0); quiet.noteLanded('a1') }
      const heard = () => { quiet.noteLanded('a1'); input.promptTaken('a1') }
      input.setTurnOpen('s1', true)
      await typed('one')
      await vi.advanceTimersByTimeAsync(600)
      await typed('two')
      await vi.advanceTimersByTimeAsync(400)
      heard()
      const { swap } = setup(session(), { typedAgo: (id) => input.typing(id) ? 0 : quiet.sinceLanded(id) })
      const done = swap.paneSwapDeps(session(), place(), {}, null, () => true, into).terminate()
      const signalledBy = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return vi.mocked(terminateDeletedAgent).mock.calls.length > 0 }
      expect(await signalledBy(600)).toBe(false)
      heard()
      expect([await signalledBy(450), await signalledBy(100)]).toEqual([false, true])
      expect(await done).toBe('terminated')
      input.forget('a1')
    })

    // The wait left the door open: a message sent just after a Restart was typed into the engine on its way out, and lost, told
    // sent (#6398). It waits for the new one; the one being typed as the wait begins is finished.
    it.each([['a plain restart', undefined], ['one into another home', others]] as const)('begins no message meanwhile: it is typed after the respawn, and the wait is not for it, for %s', async (_what, into) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
      vi.mocked(terminateDeletedAgent).mockClear()
      let door: () => Door = () => 'open', engine = 'old'
      const quiet = new QuietClock({ now: Date.now }), typed: string[] = []
      const input = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
        getSession: (id) => ['s1', 'a1'].includes(id) ? session() : undefined, validateRuntime: async () => true,
        inject: async (_id, text) => {
          if (door() !== 'open') return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
          await new Promise((resolve) => setTimeout(resolve, 100))
          typed.push(`${text} in the ${engine}`)
          quiet.noteLanded('a1')
          return true
        }, sendKey: async () => true, capture: async () => `✻ Working… (3s)\n\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`, onError: () => {} })
      input.setTurnOpen('s1', true)
      input.submit('a1', 'before')
      await vi.advanceTimersByTimeAsync(50)
      const { swap } = setup(session(), { typedAgo: (id) => input.typing(id) ? 0 : quiet.sinceLanded(id), door: (_id, now) => { door = now } })
      const swapDeps = swap.paneSwapDeps(session(), place(), {}, null, () => true, into), done = swapDeps.terminate()
      await vi.advanceTimersByTimeAsync(0)
      input.submit('a1', 'after')
      input.submit('a1', 'and then')
      await vi.advanceTimersByTimeAsync(100)
      input.promptTaken('a1')
      expect(typed).toEqual(['before in the old'])
      await vi.advanceTimersByTimeAsync(400)
      expect(vi.mocked(terminateDeletedAgent)).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(100)
      expect(await done).toBe('terminated')
      await swapDeps.respawn(['claude'])
      engine = 'new'
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed).toEqual(['before in the old', 'after in the new', 'and then in the new'])
      input.forget('a1')
    })

    // A picture typed for 7 to 16 s on a slow computer outlasted the 3 s, and its Enter went in as its engine was stopped, its
    // sender told it was sent (#6398). From the end of the wait to the respawn, nothing more is typed into that engine.
    it.each([['a plain restart', undefined], ['one into another home', others]] as const)('types nothing more into the engine it stops, until its respawn, for %s', async (_what, into) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      vi.mocked(terminateDeletedAgent).mockClear()
      let now: () => Door = () => 'open'
      const ending = vi.fn<PaneSwapDeps['ending']>(() => { expect(now()).toBe('shut') })
      const { swap } = setup(session(), { typedAgo: () => 0, ending, door: (id, its) => { expect(id).toBe('a1'); now = its } })
      const swapDeps = swap.paneSwapDeps(session(), place(), {}, null, () => true, into), done = swapDeps.terminate()
      await vi.advanceTimersByTimeAsync(2_950)
      expect([now(), ending.mock.calls]).toEqual(['begun', []])
      await vi.advanceTimersByTimeAsync(100)
      expect(ending.mock.calls).toEqual([['a1']])
      expect(ending.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(terminateDeletedAgent).mock.invocationCallOrder[0]!)
      expect(await done).toBe('terminated')
      expect(now()).toBe('shut')
      await swapDeps.respawn(['claude'])
      expect(now()).toBe('open')
    })

    // Every way out of the wait and of the stop: a door left closed would hold every message to an agent that runs on.
    it.each<[string, Partial<PaneSwapDeps>, string | Error]>([
      ['an engine it could not stop', {}, 'failed'],
      ['one whose server does not let go of it', { stopNative: async () => { throw new Error('no answer') } }, new Error('no answer')],
      ['one whose typing it could not ask for', { typedAgo: () => { throw new Error('closed') } }, new Error('closed')],
    ])('takes messages again for %s', async (_what, over, end) => {
      vi.mocked(terminateDeletedAgent).mockResolvedValueOnce('failed')
      const door = vi.fn<PaneSwapDeps['door']>(), { swap } = setup(session(), { ...over, door })
      const done = swap.paneSwapDeps(session(), place(), {}, null, () => true).terminate()
      if (end instanceof Error) await expect(done).rejects.toThrow(end.message)
      else expect(await done).toBe(end)
      expect(door.mock.calls[0]![1]()).toBe('open')
    })

    // Its launch refused, held, or its history not prepared: nothing comes to the pane by this swap, whose respawn opens the door.
    it.each(['its job is over', 'another engine is on its row'])('takes messages again after a stop with no respawn once %s', async (how) => {
      let over = false
      const row = session(), door = vi.fn<PaneSwapDeps['door']>(), { swap } = setup(row, { door })
      expect(await swap.paneSwapDeps(session(), place(), {}, null, () => !over).terminate()).toBe('terminated')
      const now = door.mock.calls[0]![1]
      expect(now()).toBe('shut')
      if (how === 'its job is over') over = true
      else row.processIdentity = { ...row.processIdentity!, pid: 9_999 }
      expect(now()).toBe('open')
    })

    it('takes messages again, and signals nothing, when its agent changes meanwhile', async () => {
      let current = true
      const door = vi.fn<PaneSwapDeps['door']>(), run = swapped(() => 0, { door }, undefined, () => current)
      expect([await run.signalledBy(1_000), door.mock.calls[0]![1]()]).toEqual([false, 'begun'])
      current = false
      // At once, not at the next look: the pane is another's.
      expect(door.mock.calls[0]![1]()).toBe('open')
      expect(await run.signalledBy(4_000)).toBe(false)
      expect(await run.done).toBe('not-ours')
      current = true
      expect(door.mock.calls[0]![1]()).toBe('open')
    })
  })

  it('restarts only the agent it was asked about: same registration, same pane, same engine', () => {
    expect(setup().swap.sameRestartTarget(session())).toBe(true)
    expect(setup(null).swap.sameRestartTarget(session())).toBe(false)
    for (const changed of [{ registeredAt: 101 }, { tmuxPane: '%5' }, { engine: 'codex' }] as Array<Partial<RegisteredSession>>) {
      expect(setup(session(changed)).swap.sameRestartTarget(session()), JSON.stringify(changed)).toBe(false)
    }
    expect(setup().swap.restartJobs).toBeDefined()
  })

  // #6146: the row can be in the fresh engine's conversation by the time the one it left is kept.
  it('keeps the conversation it began in, and asks the pane itself whether its engine ended', async () => {
    const { deps, swap, tmuxBackend } = setup(), row = session()
    const paneState = vi.fn(async () => ({ dead: false, engineExit: 1 } as unknown))
    Object.assign(tmuxBackend, { paneState })
    const swapDeps = swap.paneSwapDeps(row, place())
    row.sessionId = 's2'
    swapDeps.keepAbandoned?.()
    expect(deps.keepAbandonedConversation).toHaveBeenCalledWith(session())
    expect(await swapDeps.engineEnded()).toBe(true)
    paneState.mockResolvedValue('unknown')
    expect(await swapDeps.engineEnded()).toBe(false)
    expect(paneState).toHaveBeenCalledWith(runtime, '41:9')
  })

  // Not known is not another one: a restart is refused over either, and neither is the mark of a wait (#6146).
  it.each<[string, string | undefined, string | null, string | true | undefined, string | null]>([
    ['its own, which answers', '41:9', '41:9', undefined, '41:9'],
    ['its own, when tmux does not answer now', '41:9', null, undefined, '41:9'],
    ['none, when another answers', '41:9', '41:10', undefined, null],
    ['none, with none on record, whichever answers', undefined, '41:9', undefined, null],
    ['its own, where it waits for its engine', '41:9', '41:9', '41:9', '41:9'],
    ['none, where it waits on another', '41:10', '41:10', '41:9', null],
    ['none, where it waits on one nothing told', '41:9', '41:9', true, null],
  ])('says which server the agent\'s pane is on: %s', async (_, record, now, awaitsEngine, said) => {
    const row = session(awaitsEngine ? { processIdentity: null, awaitsEngine } : {}), serverOf = vi.fn(async () => record)
    const { swap, tmuxBackend } = setup(row, { serverOf })
    tmuxBackend.server.mockResolvedValue(now)
    expect(await swap.paneSwapDeps(row, place()).server!()).toBe(said)
    expect(serverOf).toHaveBeenCalledExactlyOnceWith('a1', runtime)
    expect(tmuxBackend.server.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('needs no server for a pane whose backend gives no number out again', async () => {
    const { swap, deps } = setup(session(), { serverOf: vi.fn(async () => undefined) })
    expect(await swap.paneSwapDeps(session(), { backend: {}, runtime } as never).server!()).toBe(true)
    expect(deps.serverOf).not.toHaveBeenCalled()
  })

  it('prepares the resume, holds the pane open and respawns it in the home folder, saying why when tmux will not', async () => {
    const { deps, tmuxBackend, swap } = setup()
    const swapDeps = swap.paneSwapDeps(session(), place(), { env: { GRID_KEY: 'k' } })
    await swapDeps.prepareResume?.()
    // With no hold of its own, the history is replaced as the restart's own checks allow.
    expect(deps.prepareSessionResume).toHaveBeenCalledWith(session(), expect.any(Function))
    expect(vi.mocked(deps.prepareSessionResume).mock.lastCall![1]()).toBe(true)
    swapDeps.keepAbandoned?.()
    expect(deps.keepAbandonedConversation).toHaveBeenCalledWith(session())
    // Asked of tmux with the relaunch's own environment, before anything is stopped.
    expect(await swapDeps.respawnRefusal?.()).toBe('too old')
    expect(await swap.paneSwapDeps(session(), place()).respawnRefusal?.()).toBeNull()
    // Nor over a pane that may be someone else's: on another server than its own, or one nothing tells.
    const waiting = session({ processIdentity: null, awaitsEngine: '7:1766000000' }), untold = createPaneSwap({ ...deps, serverOf: async () => undefined })
    expect(await swap.paneSwapDeps(waiting, place()).respawnRefusal?.()).toBe('Its terminal did not answer.')
    expect(await untold.paneSwapDeps(session(), place()).respawnRefusal?.()).toBe('Its terminal did not answer.')
    expect(await swapDeps.holdOpen()).toEqual({ ok: true })
    tmuxBackend.holdOpen.mockResolvedValueOnce({ state: 'failed', reason: 'pane gone' } as never).mockResolvedValueOnce({ state: 'unknown' } as never)
    expect(await swapDeps.holdOpen()).toEqual({ ok: false, reason: 'pane gone' })
    expect(await swapDeps.holdOpen()).toEqual({ ok: false, reason: 'could not re-arm remain-on-exit' })
    expect(await swapDeps.respawn(['claude', '--resume', 's1'])).toEqual({ ok: true })
    expect(tmuxBackend.respawn).toHaveBeenCalledWith(runtime, { command: ['claude', '--resume', 's1'], server: '41:9', cwd: homedir(), env: { GRID_KEY: 'k' } })
    tmuxBackend.respawn.mockResolvedValueOnce({ state: 'failed', reason: 'busy' } as never).mockResolvedValueOnce({ state: 'unknown' } as never)
    // Refused, it never reached the pane; unanswered, it may have.
    expect(await swapDeps.respawn(['claude'])).toEqual({ ok: false, untouched: true, reason: 'busy' })
    expect(await swapDeps.respawn(['claude'])).toEqual({ ok: false, reason: 'tmux respawn-pane did not complete' })
    await swap.paneSwapDeps(session(), place()).respawn(['claude'])
    expect(tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, { command: ['claude'], server: '41:9', cwd: homedir() })
  })

  it('swaps a ptyhost pane through its own backend, which refuses no environment', async () => {
    const { swap, tmuxBackend } = setup()
    const pty = { backend: 'ptyhost' as const, instance: 'p1', paneId: '%3' }
    const ptyBackend = { holdOpen: vi.fn(async () => ({ state: 'succeeded' })), respawn: vi.fn(async () => ({ state: 'succeeded' })) }
    const current = () => true
    const swapDeps = swap.paneSwapDeps(session(), { backend: ptyBackend as never, runtime: pty }, { env: { GRID_KEY: 'k' }, clearPaneEnv: ['ANTHROPIC_BASE_URL'] }, null, current)
    expect(swapDeps.respawnRefusal).toBeUndefined()
    expect(await swapDeps.holdOpen()).toEqual({ ok: true })
    expect(ptyBackend.holdOpen).toHaveBeenCalledWith(pty, current, undefined)
    expect(await swapDeps.respawn(['claude'])).toEqual({ ok: true })
    // The grid's names leave what the pane was created with (tmux clears its session env instead).
    expect(ptyBackend.respawn).toHaveBeenCalledWith(pty, { command: ['claude'], current, cwd: homedir(), env: { GRID_KEY: 'k' }, clearEnv: ['ANTHROPIC_BASE_URL'] })
    vi.useFakeTimers()
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue({ pid: 9, startMarker: 'm' } as never)
    const waiting = swapDeps.waitForProcess()
    await vi.advanceTimersByTimeAsync(150 + ENGINE_SETTLE_MS)
    expect(await waiting).toEqual({ pid: 9, startMarker: 'm' })
    expect(resolvePaneEngineProcess).toHaveBeenCalledWith(ptyBackend, pty, 'claude', undefined)
    expect(tmuxBackend.holdOpen).not.toHaveBeenCalled()
    expect(tmuxBackend.respawn).not.toHaveBeenCalled()
    expect(tmuxBackend.respawnRefusal).not.toHaveBeenCalled()
  })

  it('terminates the engine through the deleted-agent fallback, with real signals and sleeps', async () => {
    const { swap } = setup()
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await swap.paneSwapDeps(session(), place()).terminate(250)
    const [target, used, after] = vi.mocked(terminateDeletedAgent).mock.calls[0]
    expect(target).toEqual(session())
    expect(after).toBe(250)
    expect(used.checkRuntime).toBe(checkPidRuntime)
    used.kill?.(42, 'SIGTERM')
    expect(kill).toHaveBeenCalledWith(42, 'SIGTERM')
    const injected = vi.fn()
    setAgentSignaller(injected)
    try { used.kill?.(43, 'SIGKILL') } finally { setAgentSignaller(null) }
    expect(injected).toHaveBeenCalledExactlyOnceWith(43, 'SIGKILL')
    await used.sleep?.(1)
    used.log?.('stopping')
    expect(log).toHaveBeenCalledWith('stopping')
  })

  // The row a restart leaves when it did not see its engine (#6146): that engine may have come up since.
  it('stops the engine it finds in the pane of a row that names none, and starts over nothing it cannot read', async () => {
    const bare = session({ processIdentity: null }), late = { pid: 77, executable: 'claude', startMarker: 'late' }
    const { swap, deps, tmuxBackend } = setup(bare)
    vi.mocked(lookupPaneEngineProcess).mockResolvedValueOnce({ ok: true, identity: late })
    await swap.paneSwapDeps(bare, place()).terminate(250)
    expect(deps.stopNative).toHaveBeenCalledOnce()
    expect(lookupPaneEngineProcess).toHaveBeenCalledWith(tmuxBackend, runtime, 'claude', '41:9')
    expect(terminateDeletedAgent).toHaveBeenCalledExactlyOnceWith({ ...bare, processIdentity: late }, expect.any(Object), 250)

    vi.mocked(terminateDeletedAgent).mockClear()
    vi.mocked(lookupPaneEngineProcess).mockResolvedValueOnce({ ok: false, unknown: false, reason: 'no engine' })
    expect(await swap.paneSwapDeps(bare, place()).terminate()).toBe('gone')
    vi.mocked(lookupPaneEngineProcess).mockResolvedValueOnce({ ok: false, unknown: true, reason: 'the process table could not be read' })
    expect(await swap.paneSwapDeps(bare, place()).terminate()).toBe('failed')
    // Stopped or replaced while it looked: nothing of the pane is this swap's any more.
    let owned = true
    vi.mocked(lookupPaneEngineProcess).mockImplementationOnce(async () => { owned = false; return { ok: true, identity: late } })
    expect(await swap.paneSwapDeps(bare, place(), {}, null, () => owned).terminate()).toBe('not-ours')
    expect(terminateDeletedAgent).not.toHaveBeenCalled()
  })

  it('ends what the engine started with it, as Close does, only where its background commands may end', async () => {
    const { swap } = setup(), process_ = { pid: 42, executable: 'claude', startMarker: 'before' }, tree = [{ pid: 43, pgid: 43, startMarker: 'its command' }]
    const into = { process: process_, row: session(), stopping: () => {}, signalled: () => {} }
    vi.mocked(engineDescendants).mockResolvedValue(tree)
    const used = async (endTree: boolean) => {
      await swap.paneSwapDeps(session(), place(), {}, null, undefined, { ...into, endTree }).terminate()
      return vi.mocked(terminateDeletedAgent).mock.lastCall![1]
    }
    const ends = await used(true)
    expect(await ends.descendants!()).toBe(tree)
    expect(engineDescendants).toHaveBeenCalledExactlyOnceWith(process_)
    expect(ends.survivors).toBe(treeSurvivors)
    const leaves = await used(false)
    expect([leaves.descendants, leaves.survivors]).toEqual([undefined, undefined])
  })

  it('releases the conversation on its native server before signalling the terminal client', async () => {
    const { deps, swap } = setup(session({ engine: 'codex' }))
    let release!: () => void
    vi.mocked(deps.stopNative).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const stopping = swap.paneSwapDeps(session({ engine: 'codex' }), place()).terminate()
    expect(deps.stopNative).toHaveBeenCalledWith(session({ engine: 'codex' }), expect.any(Function))
    expect(terminateDeletedAgent).not.toHaveBeenCalled()
    release()
    await stopping
    expect(terminateDeletedAgent).toHaveBeenCalledOnce()
  })

  it('leaves the terminal client running when its native server cannot release the conversation', async () => {
    const { deps, swap } = setup()
    vi.mocked(deps.stopNative).mockRejectedValueOnce(new Error('Could not confirm the conversation stopped'))
    await expect(swap.paneSwapDeps(session(), place()).terminate()).rejects.toThrow('Could not confirm')
    expect(terminateDeletedAgent).not.toHaveBeenCalled()
  })

  it('does nothing when the swap was cancelled before releasing its conversation', async () => {
    const { deps, swap } = setup()
    expect(await swap.paneSwapDeps(session(), place(), {}, null, () => false).terminate()).toBe('not-ours')
    expect(deps.stopNative).not.toHaveBeenCalled()
    expect(terminateDeletedAgent).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'conversation', 'profile', 'process', 'registration', 'removed'] as const)('revokes the native stop and the terminal signal when %s while the server answers', async change => {
    const row = session({ engine: 'codex', processIdentity: { pid: 42, executable: 'codex', startMarker: 'before' } })
    const { deps, swap } = setup(row)
    let allowed = true
    const prepared = swap.paneSwapDeps(row, place(), {}, null, () => allowed)
    vi.mocked(deps.stopNative).mockImplementationOnce(async (target, current) => {
      expect(current()).toBe(true)
      if (change === 'cancelled') allowed = false
      if (change === 'conversation') row.sessionId = 'new-conversation'
      if (change === 'profile') row.codexHome = '/new-profile'
      if (change === 'process') row.processIdentity!.startMarker = 'replacement'
      if (change === 'registration') row.registeredAt++
      if (change === 'removed') vi.mocked(deps.byAgent).mockReturnValue(undefined)
      expect(target.sessionId).toBe('s1')
      expect(target.processIdentity!.startMarker).toBe('before')
      expect(current()).toBe(false)
    })
    expect(await prepared.terminate()).toBe('not-ours')
    expect(terminateDeletedAgent).not.toHaveBeenCalled()
  })

  it('waits for the new process with growing pauses, and gives up once eight seconds have passed', async () => {
    vi.useFakeTimers()
    const { swap, tmuxBackend } = setup()
    const found = { pid: 99, startMarker: 'now' }
    vi.mocked(resolvePaneEngineProcess).mockResolvedValueOnce(null).mockResolvedValueOnce(found as never).mockResolvedValueOnce({ ...found } as never)
    const waiting = swap.paneSwapDeps(session(), place()).waitForProcess()
    await vi.advanceTimersByTimeAsync(150 + 300 + ENGINE_SETTLE_MS)
    expect(await waiting).toEqual(found)
    // Asked of the pane's own backend, about the pane being swapped.
    expect(resolvePaneEngineProcess).toHaveBeenCalledWith(tmuxBackend, runtime, 'claude', '41:9')
    const never = swap.paneSwapDeps(session(), place()).waitForProcess()
    // 150, 300, 600, then 750 ms at a time: the budget is spent on the look that crosses 8 s.
    await vi.advanceTimersByTimeAsync(9_000)
    expect(await never).toBeNull()
  })

  // A Node engine started as `node` (Claude Code installed with npm) renames itself (process.title), which on
  // Linux changes its `comm`, the row's executable, but not its pid or start; the publication's refresh compares
  // the executable.
  it('returns the later look of a process that renamed itself while settling', async () => {
    vi.useFakeTimers()
    const { swap } = setup()
    vi.mocked(resolvePaneEngineProcess)
      .mockResolvedValueOnce({ pid: 99, startMarker: 'now', executable: 'node' } as never)
      .mockResolvedValueOnce({ pid: 99, startMarker: 'now', executable: 'codex' } as never)
    const waiting = swap.paneSwapDeps(session(), place()).waitForProcess()
    await vi.advanceTimersByTimeAsync(150 + ENGINE_SETTLE_MS)
    expect(await waiting).toEqual({ pid: 99, startMarker: 'now', executable: 'codex' })
  })

  // A launch the engine refuses (`codex resume` after an update dropped it) runs for an instant: seen in
  // that instant, a restart called the conversation resumed and never fell back to a fresh start.
  it('counts a process as come up only when it is still the pane\'s engine a moment later', async () => {
    vi.useFakeTimers()
    const { swap } = setup()
    const refused = { pid: 98, startMarker: 'then' }
    const lasting = { pid: 99, startMarker: 'now' }
    vi.mocked(resolvePaneEngineProcess)
      .mockResolvedValueOnce(refused as never).mockResolvedValueOnce(null)
      // Another process in its place by the second look is not the one seen: it is looked at afresh.
      .mockResolvedValueOnce(lasting as never).mockResolvedValueOnce({ pid: 99, startMarker: 'later' } as never)
      .mockResolvedValueOnce(lasting as never).mockResolvedValueOnce({ ...lasting } as never)
    const waiting = swap.paneSwapDeps(session(), place()).waitForProcess()
    await vi.advanceTimersByTimeAsync(150 + ENGINE_SETTLE_MS + 300 + ENGINE_SETTLE_MS + 600 + ENGINE_SETTLE_MS)
    expect(await waiting).toEqual(lasting)
    expect(resolvePaneEngineProcess).toHaveBeenCalledTimes(6)
    // One that never stays up is no engine: the wait ends as one that found none.
    vi.mocked(resolvePaneEngineProcess).mockReset().mockImplementation(async () => {
      refused.pid++
      return { ...refused } as never
    })
    const never = swap.paneSwapDeps(session(), place()).waitForProcess()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await never).toBeNull()
  })

  it('builds the relaunch argv with the row\'s mode, folder, the caller\'s argv and the keys a grid must clear', () => {
    const { swap } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const plain = swap.paneSwapDeps(session({ permissionMode: 'plan' } as Partial<RegisteredSession>), place())
    plain.buildArgv({ resumeSessionId: 's1' } as never)
    expect(buildEngineLaunchArgv).toHaveBeenLastCalledWith('claude', { resumeSessionId: 's1', agentId: 'a1', permissionMode: 'plan', cwd: '/work' })
    const grid = swap.paneSwapDeps(session({ cwd: undefined }), place(), { env: { HARNESS_DSH: 'blender' }, extraArgs: ['--grid'], clearEnv: ['ANTHROPIC_API_KEY'] }, null)
    grid.buildArgv({} as never)
    expect(buildEngineLaunchArgv).toHaveBeenLastCalledWith('claude', { agentId: 'a1', extraArgs: ['--grid'], clearEnv: ['ANTHROPIC_API_KEY'], harnessNode: true })
    swap.paneSwapDeps(session(), place(), { extraArgs: [], clearEnv: [] }).buildArgv({} as never)
    expect(buildEngineLaunchArgv).toHaveBeenLastCalledWith('claude', { agentId: 'a1', cwd: '/work' })
    grid.log('swapped')
    expect(log).toHaveBeenCalledWith('swapped')
  })

  describe('the relaunch mark', () => {
    const RECORDS = '{"type":"user"}\n{"type":"assistant"}\n'
    let folder: string
    let transcriptPath: string
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), 'swap-mark-'))
      transcriptPath = join(folder, 'transcript.jsonl')
      writeFileSync(transcriptPath, RECORDS)
    })
    afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

    it.each(['claude', 'codex', 'grok', 'commandcode', 'cursor', 'copilot', 'pi'])('marks where the new %s engine\'s writing begins, for a restart, a retarget and a host move alike', (engine) => {
      const note = vi.fn()
      const row = session({ engine: engine as RegisteredSession['engine'], transcriptPath })
      const { swap } = setup(row, { relaunchMarks: { note } })
      swap.paneSwapDeps(row, latest).relaunching!()
      expect(note).toHaveBeenCalledExactlyOnceWith('s1', RECORDS.length, true)
    })

    it.each(['opencode', 'hermes'])('marks nothing for %s, whose worker reads no bytes', (engine) => {
      const note = vi.fn()
      const row = session({ engine: engine as RegisteredSession['engine'], transcriptPath })
      const { swap } = setup(row, { relaunchMarks: { note } })
      swap.paneSwapDeps(row, latest).relaunching?.()
      expect(note).not.toHaveBeenCalled()
    })

    it('marks the file its engine reopens, where a Restart brings it to System default\'s copy', () => {
      const note = vi.fn()
      const row = session({ engine: 'codex', transcriptPath }), copy = join(folder, 'copy.jsonl')
      writeFileSync(copy, '{"type":"user"}\n')
      const { swap } = setup(row, { relaunchMarks: { note } })
      swap.paneSwapDeps(row, latest, {}, null, undefined, undefined, { ...row, transcriptPath: copy }).relaunching!()
      expect(note).toHaveBeenCalledExactlyOnceWith('s1', '{"type":"user"}\n'.length, true)
    })

    it('marks nothing for a row with no conversation or no transcript on disk', () => {
      const note = vi.fn()
      for (const row of [session({ engine: 'grok', sessionId: '', transcriptPath }), session({ engine: 'grok', transcriptPath: undefined }),
        session({ engine: 'grok', transcriptPath: join(folder, 'missing.jsonl') })]) {
        setup(row, { relaunchMarks: { note } }).swap.paneSwapDeps(row, latest).relaunching?.()
      }
      expect(note).not.toHaveBeenCalled()
    })
  })

  describe('into another row\'s home', () => {
    const recorded = { pid: 42, executable: 'codex', startMarker: 'old' }
    /** The row once its restart is on record: in its old home, with no process. */
    const row = (over: Partial<RegisteredSession> = {}) => session({ engine: 'codex', codexHome: '/home-a', processIdentity: null, resumeOnly: true, ...over })
    const into = (over: object = {}) => ({ process: recorded, row: row({ codexHome: '/home-b' }), stopping: vi.fn(), signalled: vi.fn(), ...over })

    it('stops the recorded process, which the row no longer has, in the home it ran in', async () => {
      const { deps, swap } = setup(row())
      await swap.paneSwapDeps(row(), place(), {}, null, () => true, into()).terminate(250)
      // Its server is asked with the process too: how that client was started says whose server it is on.
      expect(deps.stopNative).toHaveBeenCalledWith(row({ processIdentity: recorded }), expect.any(Function))
      const [target, used, after] = vi.mocked(terminateDeletedAgent).mock.lastCall!
      expect(target).toEqual(row({ processIdentity: recorded }))
      expect(after).toBe(250)
      // The row still has no process, and is still the one being swapped.
      expect(used.current?.()).toBe(true)
    })

    it('says once that the old engine is stopping, in one step with the last check and before its server is asked', async () => {
      const { deps, swap } = setup(row())
      const calls: string[] = []
      vi.mocked(deps.stopNative).mockImplementationOnce(async () => { calls.push('stopNative') })
      vi.mocked(terminateDeletedAgent).mockImplementationOnce(async () => { calls.push('signal'); return 'terminated' })
      const stopping = vi.fn(() => { calls.push('stopping') })
      const done = swap.paneSwapDeps(row(), place(), {}, null, () => { calls.push('current'); return true }, into({ stopping })).terminate()
      expect(calls.slice(0, 2)).toEqual(['current', 'stopping'])
      expect(await done).toBe('terminated')
      expect(calls.filter(call => call !== 'current')).toEqual(['stopping', 'stopNative', 'signal'])
    })

    it('says that a signal went out, and not for one that could not be sent', async () => {
      const { swap } = setup(row()), target = into()
      await swap.paneSwapDeps(row(), place(), {}, null, () => true, target).terminate()
      const { kill } = vi.mocked(terminateDeletedAgent).mock.lastCall![1]
      const sent = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(Error('fixture'), { code: 'EPERM' }) }).mockImplementation(() => true)
      expect(() => kill(42, 'SIGTERM')).toThrow('fixture')
      expect(target.signalled).not.toHaveBeenCalled()
      kill(42, 'SIGTERM')
      expect(sent).toHaveBeenLastCalledWith(42, 'SIGTERM')
      expect(target.signalled).toHaveBeenCalledOnce()
    })

    it('stops nothing, and does not say it is stopping, once the swap no longer holds', async () => {
      const { deps, swap } = setup(row())
      const target = into()
      expect(await swap.paneSwapDeps(row(), place(), {}, null, () => false, target).terminate()).toBe('not-ours')
      expect(target.stopping).not.toHaveBeenCalled()
      expect(deps.stopNative).not.toHaveBeenCalled()
      expect(terminateDeletedAgent).not.toHaveBeenCalled()
    })

    it('finds the engine gone when no process was recorded and none is in the pane', async () => {
      const { swap } = setup(row())
      expect(await swap.paneSwapDeps(row(), place(), {}, null, () => true, into({ process: null })).terminate()).toBe('gone')
      expect(terminateDeletedAgent).not.toHaveBeenCalled()
    })

    it('prepares the history of the home the launch goes to', async () => {
      const { deps, swap } = setup(row())
      await swap.paneSwapDeps(row(), place(), {}, null, () => true, into()).prepareResume!()
      expect(deps.prepareSessionResume).toHaveBeenCalledExactlyOnceWith(row({ codexHome: '/home-b' }), expect.any(Function))
    })

    it.each(['claude', 'codex'] as const)('marks where the new %s engine\'s writing begins in that home\'s file', (engine) => {
      const folder = mkdtempSync(join(tmpdir(), 'swap-into-'))
      try {
        const there = join(folder, 'there.jsonl'), here = join(folder, 'here.jsonl')
        writeFileSync(there, '{"type":"user"}\n')
        writeFileSync(here, '{"type":"user"}\n{"type":"assistant"}\n')
        const note = vi.fn()
        const { swap } = setup(row({ engine }), { relaunchMarks: { note } })
        swap.paneSwapDeps(row({ engine, transcriptPath: here }), place(), {}, null, () => true, into({ row: row({ engine, transcriptPath: there }) })).relaunching!()
        expect(note).toHaveBeenCalledExactlyOnceWith('s1', 16, true)
      } finally { rmSync(folder, { recursive: true, force: true }) }
    })
  })

  describe('what the conversation runs now (#6038)', () => {
    const KEPT = { args: ['--effort', 'max'], rule: 'command' } as const
    /** The core's ask as main.ts gives it (core/agents/launch.ts `askRunning`), its worker's answer [answer]. */
    const asking = (answer: unknown = KEPT, calls: string[] = []) => {
      const readRunning = vi.fn(async (_engine: string, _ask: RestartAsk) => { calls.push('read'); return answer })
      const { askRunning } = createLaunchHelpers({ authority: () => () => true, prepareApiTools: () => {}, launchOverridesDeps: {} as never,
        setGridLaunch: () => true, prepareResume: async () => ({ repairedItems: 0 }), readRunning, runningHosted: () => true })
      return { readRunning, askRunning }
    }
    const running = (over: Partial<RegisteredSession> = {}) => session({ transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', ...over })
    const built = () => vi.mocked(buildEngineLaunchArgv).mock.lastCall![1]!
    beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
    afterEach(() => { vi.mocked(console.log).mockRestore() })

    it('a restart asks after the old engine stopped and its conversation is prepared, and passes the answer', async () => {
      const calls: string[] = []
      const { readRunning, askRunning } = asking(KEPT, calls)
      vi.mocked(terminateDeletedAgent).mockImplementationOnce(async () => { calls.push('stop'); return 'terminated' })
      vi.mocked(buildEngineLaunchArgv).mockImplementationOnce(() => { calls.push('argv'); return ['claude'] })
      const { swap } = setup(running(), { askRunning, prepareSessionResume: vi.fn(async () => { calls.push('prepare') }) })
      const identity = { pid: 9, startMarker: 'new', executable: 'claude' }
      const outcome = await restartAgent({ engine: 'claude', sessionId: 's1', resumeOnly: true }, false,
        { ...swap.paneSwapDeps(running(), place(), { extraArgs: ['--mcp-config', '/c.json'] }), waitForProcess: async () => identity })
      expect(outcome).toMatchObject({ ok: true })
      expect(calls).toEqual(['stop', 'prepare', 'read', 'argv'])
      expect(readRunning).toHaveBeenCalledExactlyOnceWith('claude', { sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', launchMode: false })
      expect(built()).toMatchObject({ resumeSessionId: 's1', extraArgs: ['--mcp-config', '/c.json', '--effort', 'max'] })
    })

    it('no answer: the relaunch has the words it was built with', async () => {
      for (const extraArgs of [['--model', 'opus', '--effort', 'high'], undefined]) {
        const { askRunning } = asking(null)
        const prepared = setup(running(), { askRunning }).swap.paneSwapDeps(running(), place(), extraArgs ? { extraArgs } : {})
        await prepared.prepareResume!()
        prepared.buildArgv({ resumeSessionId: 's1', bypassPermission: false })
        if (extraArgs) expect(built().extraArgs).toEqual(extraArgs)
        else expect(built()).not.toHaveProperty('extraArgs')
      }
    })

    it('the answer takes the place of the launch model\'s words and Codex\'s remembered -m; the owner\'s words stay last', async () => {
      const cases = [
        { engine: 'claude', extraArgs: ['--model', 'opus', '--mcp-config', '/c.json', '--effort', 'high'], answer: KEPT,
          kept: ['--mcp-config', '/c.json', '--effort', 'max'] },
        { engine: 'codex', extraArgs: ['-c', 'model_provider="own"', '-m', 'gpt-5.4'],
          answer: { args: ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="xhigh"'], rule: 'thread' },
          kept: ['-c', 'model_provider="own"', '-m', 'gpt-5.5', '-c', 'model_reasoning_effort="xhigh"'] },
        // `/effort auto` with no reply since: the model's default, so the launch's own pairs go and none come.
        { engine: 'claude', extraArgs: ['--model', 'opus', '--effort', 'high'], answer: { args: [], rule: 'auto' }, kept: [] },
      ] as const
      for (const { engine, extraArgs, answer, kept } of cases) {
        const row = running({ engine, transcriptPath: engine === 'codex' ? '/sessions/rollout-2026-12-23T10-00-00-s1.jsonl' : '/projects/-work/s1.jsonl' })
        const { askRunning } = asking(answer)
        const prepared = setup(row, { askRunning }).swap.paneSwapDeps(row, place(), { extraArgs: [...extraArgs], ownerArgs: ['--chrome'] })
        await prepared.prepareResume!()
        prepared.buildArgv({ resumeSessionId: 's1', bypassPermission: false })
        expect(built().extraArgs ?? []).toEqual(kept)
        expect(built().ownerArgs).toEqual(['--chrome'])
      }
    })

    it('a swap onto or off a grid asks nothing', async () => {
      const grid = { launch: { grid: 'g' } } as never
      for (const [row, launch] of [[running({ gridLaunch: grid }), {}], [running(), { gridLaunchRecord: grid }]] as const) {
        const { readRunning, askRunning } = asking()
        const prepared = setup(row, { askRunning }).swap.paneSwapDeps(row, place(), { ...launch, extraArgs: ['--grid'] })
        await prepared.prepareResume!()
        prepared.buildArgv({ resumeSessionId: 's1', bypassPermission: false })
        expect(readRunning).not.toHaveBeenCalled()
        expect(built().extraArgs).toEqual(['--grid'])
      }
    })

    it('a restart with no conversation to resume asks nothing', async () => {
      const { readRunning, askRunning } = asking()
      const { swap } = setup(running({ sessionId: '' }), { askRunning })
      vi.mocked(terminateDeletedAgent).mockImplementationOnce(async () => 'terminated')
      const outcome = await restartAgent({ engine: 'claude', sessionId: '' }, false,
        { ...swap.paneSwapDeps(running({ sessionId: '' }), place()), waitForProcess: async () => ({ pid: 9, startMarker: 'new', executable: 'claude' }) })
      expect(outcome).toMatchObject({ ok: true, resumed: false })
      expect(readRunning).not.toHaveBeenCalled()
    })

    it('the read is of the conversation the swap reopens: a home restart\'s copy', async () => {
      const original = running({ transcriptPath: '/home-a/projects/-work/s1.jsonl' }), copy = running({ transcriptPath: '/home-b/projects/-work/s1.jsonl' })
      const { readRunning, askRunning } = asking()
      const { swap } = setup(original, { askRunning })
      const into = { process: null, row: copy, stopping: () => {}, signalled: () => {} }
      await swap.paneSwapDeps(original, place(), {}, null, () => true, into).prepareResume!()
      // Its way back, the second try, reopens the original.
      await swap.paneSwapDeps(original, place(), {}, null, () => true).prepareResume!()
      expect(readRunning.mock.calls.map(([, ask]) => ask.transcriptPath)).toEqual(['/home-b/projects/-work/s1.jsonl', '/home-a/projects/-work/s1.jsonl'])
    })
  })

  it('reads the live process\'s bypass flag, and says no when it cannot find the process', async () => {
    const { swap } = setup()
    expect(await swap.liveBypassPermission(session())).toBe(false)
    // A row that names no process has none to look for.
    vi.mocked(processRows).mockClear()
    expect(await swap.liveBypassPermission(session({ processIdentity: null }))).toBe(false)
    expect(processRows).not.toHaveBeenCalled()
    const identity = { pid: 42, startMarker: 'm1' }
    expect(await swap.liveBypassPermission(session({ processIdentity: identity } as Partial<RegisteredSession>))).toBe(false)
    vi.mocked(processRows).mockResolvedValue([{ pid: 42, startMarker: 'other', args: 'claude' }, { pid: 42, startMarker: 'm1', args: 'claude --dangerously-skip-permissions' }] as never)
    expect(await swap.liveBypassPermission(session({ processIdentity: identity } as Partial<RegisteredSession>))).toBe(true)
    expect(bypassPermissionActive).toHaveBeenCalledWith('claude', 'claude --dangerously-skip-permissions')
    expect(await swap.liveBypassPermission(session({ processIdentity: { pid: 43, startMarker: 'm1' } } as Partial<RegisteredSession>))).toBe(false)
  })
})
