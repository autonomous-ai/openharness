import type { LiveParser, LiveTurn } from '../../engines/facets/live.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnState } from '../../lib/normalize.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createSessionNormalizers } from '../transcripts/normalizers.js'
import { noOtherStreams } from '../../testing/otherStreams.js'
import { createTurnHooks, FIRST_STOP_MS, HOOK_SILENCE_MS, HOOKS_KEPT, STOP_HOOK_GRACE_MS, type TurnHookDeps, type TurnHooks } from './turnHooks.js'
import { SUBAGENT_TIMEOUT_MS, SUBAGENTS_MAX, WRITES_WAIT_MS } from '../../engines/kit/runningSubagents.js'
import { engineHooks } from '../../engines/hooks.js'
import { STOP_RULES } from '../../engines/otherEngines.js'
import { live as claudeLive } from '../../engines/claude/live.js'
import { live as codexLive } from '../../engines/codex/live.js'
import type { HookTurnContext } from '../../engines/facets/hooks.js'
import type { ScreenReading } from '../../engines/facets/screen.js'
import type { LiveEvent } from '../../engines/kit/events.js'
import { inspectCloseActivity } from '../../lib/closeAgentService.js'
import { TurnActivity, WORK_EVIDENCE_MS } from '../../lib/turnActivity.js'
import type { TranscriptRead } from '../transcripts/ingest.js'
import { createTurnActivity } from './activity.js'
import { createHeartbeats } from './heartbeats.js'
import { CommandCodeNormalizer } from '../../engines/commandcode/normalizer.js'
import { streamTurn } from '../../testing/streamTurn.js'

const END: LiveEvent[] = [{ type: 'turn_ended', payload: {} }]
const ABORT: LiveEvent[] = [{ type: 'turn_ended', payload: { aborted: true } }]
/** A failed turn's end: aborted, so no recap follows, and failed, so the apps say so (#6170). A stopped one is ABORT. */
const FAILED: LiveEvent[] = [{ type: 'turn_ended', payload: { aborted: true, error: true } }]

/** Another engine's parser, in its worker, with the turn calls the hooks make of its stream (core/engines/otherStreams.ts). */
const engineState = (turnOpen = true) => {
  const state = {
    turnOpen,
    /** Its turn's identity, as the worker's stream gives it: a turn read later is another. */
    identity: 't1',
    get turn() { return { identity: state.identity, turnOpen: state.turnOpen } },
    openTurn: vi.fn(() => [{ type: 'turn_started', payload: { userMessage: '' } }]),
    closeTurn: vi.fn(() => { state.turnOpen = false; return END }),
    abortTurn: vi.fn(() => { state.turnOpen = false; return ABORT }),
  }
  return state
}

function setup(engine: string, over: Partial<TurnHookDeps> = {}) {
  let hooks!: TurnHooks
  const normalizers = createSessionNormalizers(noOtherStreams(), { open: id => hooks.open(id), closed: () => {}, forget: () => {} })
  const states = new Map<string, ReturnType<typeof engineState>>()
  const others = {
    get: (id: string) => states.get(id) as never,
    close: vi.fn(async (id: string, how: { abort?: boolean }) => {
      const state = states.get(id)
      return state ? how.abort ? state.abortTurn() : state.closeTurn() : []
    }),
    openTurn: vi.fn(async (id: string) => states.get(id)?.openTurn() ?? []),
    task: vi.fn(),
  }
  const deps: TurnHookDeps = {
    resolve: (id) => id === 's1' ? ({ agentId: 'a1', sessionId: 's1', engine } as RegisteredSession) : undefined,
    normalizers,
    others: others as unknown as TurnHookDeps['others'],
    emit: vi.fn(),
    drain: vi.fn(async () => {}),
    announceTurnAborted: vi.fn(),
    armWaitWatch: vi.fn(),
    clearWaitWatch: vi.fn(),
    mirror: { noteEngineStopped: vi.fn() },
    turnActivity: { withdraw: vi.fn(), snapshot: vi.fn() },
    tell: vi.fn(),
    awaitDialog: vi.fn(),
    startHeartbeat: vi.fn(),
    ...over,
  }
  hooks = createTurnHooks(deps)
  return { deps, normalizers, others, states, hooks }
}

// Existing hook scenarios control transcript arrival without exposing mutable state through the port.
let generation = 0
function parserOf(state: TurnState & { openedAt?: number }): LiveParser {
  const identity = ++generation
  return {
    engine: 'claude',
    get turnOpen() { return state.turnOpen },
    snapshot: () => ({ identity: `${identity}:${state.opened ?? 0}`, turnOpen: state.turnOpen, continued: state.continued === true,
      ...(state.openedAt === undefined ? {} : { openedAt: state.openedAt }) }),
    closeTurn: () => { state.turnOpen = false; state.pendingTools.clear() },
    ingest: () => ({ events: [] }),
    windowStart: () => {},
  }
}
const setState = (run: ReturnType<typeof setup>, state: TurnState) => run.normalizers.liveParsers.set('s1', parserOf(state))

const put = (run: ReturnType<typeof setup>, state: unknown) => run.states.set('s1', state as ReturnType<typeof engineState>)

describe('turn hooks', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('opens Command Code\'s turn on its first tool call, in its worker, and nothing else\'s', async () => {
    const cc = setup('commandcode')
    const normalizer = engineState(false)
    cc.hooks.onTurnStart({ sessionId: 's1' })
    put(cc, normalizer)
    cc.hooks.onTurnStart({ sessionId: 's1' })
    cc.hooks.onTurnStart({ sessionId: 'nobody' })
    setup('claude').hooks.onTurnStart({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(cc.deps.emit).toHaveBeenCalledTimes(1)
    expect(cc.deps.emit).toHaveBeenCalledWith('s1', normalizer.openTurn.mock.results[0].value)
    // One that opened nothing says nothing.
    normalizer.openTurn.mockReturnValueOnce([])
    cc.hooks.onTurnStart({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(cc.deps.emit).toHaveBeenCalledTimes(1)
  })

  it('hands a Cursor Task tool start to its stream, which follows the sub-agent', () => {
    const { others, hooks } = setup('cursor')
    hooks.onToolStart({ sessionId: 's1', toolUseId: 't1', toolName: 'Task', input: { prompt: 'x' } })
    hooks.onToolStart({ sessionId: 's1', toolUseId: 't2', toolName: 'Read', input: {} })
    setup('claude').hooks.onToolStart({ sessionId: 's1', toolUseId: 't3', toolName: 'Task', input: {} })
    expect(others.task).toHaveBeenCalledTimes(1)
    expect(others.task).toHaveBeenCalledWith('s1', 't1', { prompt: 'x' })
  })

  it('does nothing for a Stop from a session it does not know, or an engine with no Stop rule', async () => {
    const unknown = setup('claude')
    unknown.hooks.onTurnStop({ sessionId: 'nobody' })
    const pi = setup('pi')
    pi.hooks.onTurnStop({ sessionId: 's1' })
    await vi.runAllTimersAsync()
    expect(unknown.deps.drain).not.toHaveBeenCalled()
    expect(pi.deps.drain).not.toHaveBeenCalled()
  })

  it('contains a synchronous engine failure and still handles another engine', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(engineHooks.claude, 'onStop').mockImplementationOnce(() => { throw new Error('engine failed') })
    expect(() => setup('claude').hooks.onTurnStop({ sessionId: 's1' })).not.toThrow()
    const other = setup('commandcode')
    const state = engineState()
    put(other, state)
    other.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
    expect(other.deps.emit).toHaveBeenCalledWith('s1', END)
    expect(error).toHaveBeenCalledWith('[hooks] claude stop hook failed:', 'Error')
  })

  it('refuses an engine closure for a replaced turn, changed engine or forgotten session', () => {
    let context!: HookTurnContext
    vi.spyOn(engineHooks.claude, 'onStop').mockImplementationOnce((value) => { context = value })
    const row = { sessionId: 's1', engine: 'claude' } as RegisteredSession
    const run = setup('claude', { resolve: (id) => id === 's1' ? row : undefined })
    const state = { turnOpen: true, opened: 1, pendingTools: new Set() } as TurnState
    setState(run, state)
    run.hooks.onTurnStop({ sessionId: 's1' })
    const first = context.turnState('s1')!
    state.opened = 2
    expect(context.closeTurn('s1', first.identity)).toBe(false)
    expect(state.turnOpen).toBe(true)
    row.engine = 'codex'
    expect(context.turnState('s1')).toBeUndefined()
    expect(context.closeTurn('s1', first.identity)).toBe(false)
    row.engine = 'claude'
    expect(context.closeTurn('s1', context.turnState('s1')!.identity)).toBe(true)
    expect(state.turnOpen).toBe(false)
    run.normalizers.forget('s1')
    expect(context.turnState('s1')).toBeUndefined()
    expect(context.closeTurn('s1', first.identity)).toBe(false)
    // A parser whose registry binding disappeared cannot authorize a closure either.
    run.normalizers.liveParsers.set('unbound', parserOf(state))
    expect(context.turnState('unbound')).toBeUndefined()
    expect(context.closeTurn('unbound', first.identity)).toBe(false)
  })

  describe('Claude Code', () => {
    it('lets the transcript close the turn when it can, and closes a wedged one after the grace', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('claude')
      const state = { turnOpen: true, pendingTools: new Map([['t', {}]]) } as unknown as TurnState
      setState(run, state)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.mirror.noteEngineStopped).toHaveBeenCalledWith('s1')
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(state.turnOpen).toBe(false)
      expect(state.pendingTools.size).toBe(0)
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(String(log.mock.calls[0][0])).toContain('force-closed by StopFailure hook')
      // Closed by the transcript before the grace ran out, or never open: nothing more to do.
      state.turnOpen = true
      vi.mocked(run.deps.drain).mockImplementation(async () => { if (vi.mocked(run.deps.drain).mock.calls.length > 3) state.turnOpen = false })
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(run.deps.emit).toHaveBeenCalledTimes(1)
    })

    // Found by the soak run (e2e/endurance.e2e.ts): a turn's Stop reached the daemon 6 s late under load, after
    // the next prompt's turn had opened, and force-closed that turn with a question open in it.
    it('leaves a turn that opened after the Stop arrived, the next prompt\'s, to its own end, unless the Stop is a failure', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('claude')
      // The Stop's own turn closed already; the drain reads the next prompt's turn opening.
      const state = { turnOpen: false, opened: 1, pendingTools: new Map() } as unknown as TurnState
      setState(run, state)
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { state.turnOpen = true; state.opened = 2 })
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      // Open as the Stop arrived, closed by the transcript in the drain, and the next one opened: left too.
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { state.opened = 3 })
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      // The engine's state started over meanwhile (the session attached again): not the turn the Stop found.
      setState(run, { turnOpen: true, opened: 3, pendingTools: new Map() } as unknown as TurnState)
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { setState(run, { ...state }) })
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(run.deps.emit).not.toHaveBeenCalled()
      // A StopFailure closes whatever is open.
      setState(run, state)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(false)
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(String(log.mock.calls[0][0])).toContain('force-closed by StopFailure hook')
    })

    it('closes nothing with a Stop its engine ran before the session\'s latest prompt hook, a failure included', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('claude')
      const state = { turnOpen: true, opened: 2, pendingTools: new Map() } as unknown as TurnState
      setState(run, state)
      run.hooks.onPromptHook('s1', 2_000)
      // An older prompt hook, arriving late, does not move it back.
      run.hooks.onPromptHook('s1', 1_500)
      for (const status of [undefined, 'error']) {
        run.hooks.onTurnStop({ sessionId: 's1', status, firedAt: 1_000 })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      }
      expect(state.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      // Run after it: about the open turn, which it closes once the grace is over, as before.
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(false)
      expect(String(log.mock.calls[0][0])).toContain('force-closed by Stop hook')
      // Remembered for a bounded number of sessions: the oldest goes first.
      for (let i = 0; i < 600; i++) run.hooks.onPromptHook(`s${i + 2}`, 5_000)
      state.turnOpen = true
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 1_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(false)
    })

    // The same-words end to end run under load (2026-11-10): a turn's Stop reached the daemon after the queued
    // next turn had been read opening but before that turn's prompt hook, so nothing said it was old, and it
    // force-closed the next turn 2.5 s in, losing its reply and the question open in it.
    it('closes nothing with a Stop its engine ran before the open turn opened, a failure included', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('claude')
      run.hooks.onPromptHook('s1', 500)
      const state = { turnOpen: true, opened: 2, openedAt: 2_000, pendingTools: new Map() } as unknown as TurnState & { openedAt: number }
      setState(run, state)
      for (const status of [undefined, 'error']) {
        run.hooks.onTurnStop({ sessionId: 's1', status, firedAt: 1_000 })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      }
      expect(state.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(log.mock.calls.map(call => String(call[0]))).toEqual([
        '[turn] s1 Stop ran before the open turn opened: left open',
        '[turn] s1 StopFailure ran before the open turn opened: left open'])
      log.mockClear()
      // Nor one read opening in the drain after the Stop ran, or once its grace is over.
      state.turnOpen = false
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { state.turnOpen = true; state.openedAt = 4_000 })
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error', firedAt: 3_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      state.openedAt = 2_000
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { state.opened = 3; state.openedAt = 4_000 })
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error', firedAt: 3_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(log.mock.calls.map(call => String(call[0]))).toEqual(Array(2).fill('[turn] s1 StopFailure ran before the open turn opened: left open'))
      // Run after the turn opened: about it, and closed once the grace is over, as before.
      log.mockClear()
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 5_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(state.turnOpen).toBe(false)
      expect(String(log.mock.calls[0][0])).toContain('force-closed by Stop hook')
    })

    it('says Stop for a clean stop', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('claude')
      setState(run, { turnOpen: true, pendingTools: new Map() } as unknown as TurnState)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(String(log.mock.calls[0][0])).toContain('force-closed by Stop hook')
    })
  })

  describe('engines whose Stop hook is their turn boundary', () => {
    for (const engine of ['commandcode', 'copilot', 'agy'] as const) {

      it(`${engine}: drains, waits the grace, then closes what is still open`, async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const run = setup(engine)
        const normalizer = engineState()
        put(run, normalizer)
        run.hooks.onTurnStop({ sessionId: 's1' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS - 1)
        expect(run.deps.emit).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(run.deps.drain).toHaveBeenCalledTimes(2)
        expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
        expect(log).toHaveBeenCalledTimes(1)
      })

      it(`${engine}: leaves a turn the transcript closed, before the grace or after it`, async () => {
        const run = setup(engine)
        run.hooks.onTurnStop({ sessionId: 's1' }) // no normalizer at all
        const normalizer = engineState(false)
        put(run, normalizer)
        run.hooks.onTurnStop({ sessionId: 's1' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        normalizer.turnOpen = true
        vi.mocked(run.deps.drain).mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { normalizer.turnOpen = false })
        run.hooks.onTurnStop({ sessionId: 's1' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.deps.emit).not.toHaveBeenCalled()
      })

      it(`${engine}: reports a Stop hook that fails`, async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const run = setup(engine)
        put(run, engineState())
        vi.mocked(run.deps.drain).mockRejectedValueOnce(new Error('tail gone')).mockRejectedValueOnce('worse')
        run.hooks.onTurnStop({ sessionId: 's1' })
        run.hooks.onTurnStop({ sessionId: 's1' })
        await vi.advanceTimersByTimeAsync(0)
        expect(error.mock.calls.map((call) => call[1])).toEqual(['Error', 'string'])
      })
    }

    for (const engine of ['copilot', 'agy'] as const) {
      it(`${engine}: says why a turn ended early, and aborts it`, async () => {
        const run = setup(engine)
        const normalizer = engineState()
        put(run, normalizer)
        run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.deps.announceTurnAborted).toHaveBeenCalledWith('s1', engine, expect.stringContaining('ended the turn early'))
        expect(run.deps.emit).toHaveBeenCalledWith('s1', FAILED)
      })

      it(`${engine}: marks only the end failed, not what closes before it`, async () => {
        const run = setup(engine)
        const normalizer = engineState()
        normalizer.abortTurn.mockImplementation(() => { normalizer.turnOpen = false; return [...TEXT, ...ABORT] })
        put(run, normalizer)
        run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.deps.emit).toHaveBeenCalledWith('s1', [...TEXT, ...FAILED])
      })
    }

    it('agy: a Stop that says it still waits arms the watch agy declares and closes nothing; any other clears it', async () => {
      const run = setup('agy')
      put(run, engineState())
      run.hooks.onTurnStop({ sessionId: 's1', status: 'waiting' })
      expect(run.deps.armWaitWatch).toHaveBeenCalledWith('s1', STOP_RULES.agy!.backstop)
      expect(run.deps.drain).not.toHaveBeenCalled()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      run.hooks.onTurnStop({ sessionId: 's1' })
      expect(run.deps.clearWaitWatch).toHaveBeenCalledWith('s1')
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
    })

    // #6395: a Stop that waited for the process table can reach its rule after the next turn was shown. An error Stop,
    // as every rule acts on one, Grok's on nothing else.
    it.each(Object.keys(STOP_RULES))('%s: a Stop that arrived before the open turn was shown closes nothing, after any wait', async (engine) => {
      const stop = async (over: Partial<TurnHookDeps>, arrivedAt?: number) => {
        const run = setup(engine, { log: vi.fn(), ...over })
        const normalizer = engineState()
        put(run, normalizer)
        run.hooks.onTurnStop({ sessionId: 's1', status: 'error', ...(arrivedAt === undefined ? {} : { arrivedAt }) })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        return { run, normalizer }
      }
      const calls = ({ run }: Awaited<ReturnType<typeof stop>>) => ({
        emit: vi.mocked(run.deps.emit).mock.calls, close: run.others.close.mock.calls,
        announce: vi.mocked(run.deps.announceTurnAborted).mock.calls, drain: vi.mocked(run.deps.drain).mock.calls.length,
        log: vi.mocked(run.deps.log!).mock.calls,
      })
      const late = await stop({ turnStarted: () => 5_000 }, 4_000)
      expect(late.normalizer.turnOpen).toBe(true)
      expect(calls(late)).toEqual({ emit: [], close: [], announce: [], drain: 0,
        log: [['[turn] s1 Stop arrived before its open turn was shown: left open']] })
      expect(late.run.deps.clearWaitWatch).not.toHaveBeenCalled()
      // Arrived after it opened, with no arrival, with no start shown, or against a start the wall clock was since set
      // back from: as before.
      const before = await stop({})
      expect(before.run.others.close).toHaveBeenCalledOnce()
      for (const today of [
        await stop({ turnStarted: () => 5_000 }, 6_000),
        await stop({ turnStarted: () => 5_000 }),
        await stop({ turnStarted: () => undefined }, 4_000),
        await stop({ turnStarted: () => Date.now() + 60_000 }, 4_000),
      ]) expect(calls(today)).toEqual(calls(before))
    })

    // #6395: Cursor drains, then closes. Turn 1's Stop waited for the table; turn 2, typed meanwhile, is first read
    // by that drain, and the close would end it. Its turn is compared, never a time: none is given here.
    it('cursor: a Stop leaves the later turn its drain showed in place of the one open as it reached its rule', async () => {
      const run = setup('cursor', { log: vi.fn() })
      const stream = engineState()
      put(run, stream)
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { stream.identity = 't2' })
      run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000, arrivedTurn: 't1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.drain).toHaveBeenCalledOnce()
      expect(run.others.close).not.toHaveBeenCalled()
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(stream.turnOpen).toBe(true)
      expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 Stop is of a turn before the one its read showed: left open')
    })

    // The same for every other rule that reads before it closes: by its drain (agy, Copilot, also after the grace), or
    // by its own reader during the grace (Devin, whose rows land as the model's round trip commits).
    it.each([['agy', 'drain', 1], ['copilot', 'drain', 1], ['copilot', 'drain after the grace', 2], ['devin', 'reader during the grace', 0]] as const)(
      '%s: a Stop leaves the later turn its %s showed in place of the one open as it reached its rule', async (engine, _by, read) => {
        const run = setup(engine, { log: vi.fn() })
        const stream = engineState()
        put(run, stream)
        if (read) vi.mocked(run.deps.drain).mockImplementation(async () => { if (vi.mocked(run.deps.drain).mock.calls.length === read) stream.identity = 't2' })
        else setTimeout(() => { stream.identity = 't2' }, STOP_HOOK_GRACE_MS / 2)
        run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000, arrivedTurn: 't1' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.others.close).not.toHaveBeenCalled()
        expect(run.deps.emit).not.toHaveBeenCalled()
        expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 Stop is of a turn before the one its read showed: left open')
      })

    // #6395: the turn a Stop is of is the one open as it arrived, not as it reached its rule after the table wait.
    // Turn 1's Stop waits; turn 1's own end is read, turn 2 is typed and not yet streamed; at the rule none is open, and
    // the drain reads turn 2. Cursor closes whatever its drain leaves; Grok's error Stop too, when turn 1 ended by itself.
    it.each([['cursor', 'completed'], ['grok', 'error']] as const)(
      '%s: a Stop leaves a turn its drain shows first after the turn open as it arrived ended by its own end', async (engine, status) => {
        const run = setup(engine, { log: vi.fn() })
        // The Stop arrived with turn 1 open; during its wait turn 1's end was read.
        const stream = engineState(false)
        stream.identity = 't1-ended'
        put(run, stream)
        vi.mocked(run.deps.drain).mockImplementationOnce(async () => { stream.turnOpen = true; stream.identity = 't2' })
        run.hooks.onTurnStop({ sessionId: 's1', status, arrivedAt: 4_000, arrivedTurn: 't1' })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.deps.drain).toHaveBeenCalledOnce()
        expect(run.others.close).not.toHaveBeenCalled()
        expect(run.deps.emit).not.toHaveBeenCalled()
        expect(run.deps.announceTurnAborted).not.toHaveBeenCalled()
        expect(stream.turnOpen).toBe(true)
        expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 Stop is of a turn before the one its read showed: left open')
      })

    // What the hook server takes as a Stop arrives: the open turn of the session's stream, by its identity.
    it('tells the turn a session\'s stream shows open, and none when it shows none or has no stream', () => {
      const run = setup('cursor')
      const stream = engineState()
      put(run, stream)
      expect(run.hooks.turnShown('s1')).toBe('t1')
      stream.turnOpen = false
      expect(run.hooks.turnShown('s1')).toBeUndefined()
      expect(run.hooks.turnShown('nobody')).toBeUndefined()
    })

    // No turn open as it arrived, or none known (another session, a session with no stream): a turn its read shows first
    // is its own, and closes.
    it('cursor: a Stop with no turn open as it arrived closes the turn its drain shows first', async () => {
      const run = setup('cursor', { log: vi.fn() })
      const stream = engineState(false)
      put(run, stream)
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { stream.turnOpen = true; stream.identity = 't2' })
      run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000 })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.others.close).toHaveBeenCalledOnce()
      expect(stream.turnOpen).toBe(false)
    })

    // #6395: a Stop that waited (for the process table) and reaches its rule with the turn shown before it arrived still
    // open, the one it arrived with: it closes that turn.
    it('cursor: a Stop closes the turn shown before it arrived, still the one its drain shows', async () => {
      const run = setup('cursor', { log: vi.fn(), turnStarted: () => 3_000 })
      const stream = engineState()
      put(run, stream)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'completed', arrivedAt: 4_000, arrivedTurn: 't1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.drain).toHaveBeenCalledOnce()
      expect(run.others.close).toHaveBeenCalledOnce()
      expect(stream.turnOpen).toBe(false)
      expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 closed by its cursor Stop hook')
    })

    // Command Code's turn opens on Harness's own paste, before its Stop (core/input.ts), and its drains read that turn's
    // records as the same turn: its own Stop still closes it.
    it('commandcode: a Stop still closes the turn opened by the paste before it, after its drains', async () => {
      const run = setup('commandcode', { log: vi.fn(), turnStarted: () => 1_000 })
      put(run, engineState())
      run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(run.deps.drain).toHaveBeenCalledTimes(2)
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 closed by its commandcode Stop hook (after grace)')
    })

    // #6395: Command Code writes a turn whole at its end, and the prompt line of that write opens the turn again
    // (commandcode/turnIdentity.spec.ts): a turn its first call opened, typed into its pane, or a paste of other words,
    // shows another identity once read. Its own Stop still closes it when the write leaves it open.
    it.each([['its PreToolUse', undefined], ['a paste of other words', 'list files']] as const)(
      'commandcode: its own Stop closes a turn %s opened, after its transcript write left it open', async (_by, text) => {
        const run = setup('commandcode', { log: vi.fn() })
        const stream = streamTurn(new CommandCodeNormalizer('live'))
        put(run, stream)
        if (text === undefined) run.hooks.onTurnStart({ sessionId: 's1' })
        else stream.openTurn(text)
        await vi.advanceTimersByTimeAsync(0)
        const arrivedTurn = run.hooks.turnShown('s1')
        expect(arrivedTurn).toBeDefined()
        // Its real records, as its drain reads them: the prompt, its call and the call's result, the answer yet to come.
        const call = 'call_00_U0MkyEAMP9Xu'
        const write = [
          '{"type":"message","id":"59ec89ec","parentId":"be03e3d9","timestamp":"t3","message":{"role":"user","content":[{"type":"text","text":"list the files"}],"meta":{"source":"user","messageId":"m3"}}}',
          `{"type":"message","id":"6c05e6e5","parentId":"59ec89ec","timestamp":"t4","message":{"role":"assistant","content":[{"type":"tool_use","id":"${call}","name":"shell_command","input":{"command":"ls -1"}}],"meta":{"source":"model","messageId":"m4"}}}`,
          `{"type":"message","id":"72d9f290","parentId":"6c05e6e5","timestamp":"t5","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"${call}","content":[{"type":"text","text":"a.txt"}]}],"meta":{"source":"tool","messageId":"m5"}}}`,
        ]
        vi.mocked(run.deps.drain).mockImplementationOnce(async () => { for (const record of write) stream.read(record) })
        run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000, arrivedTurn })
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
        expect(run.others.close).toHaveBeenCalledOnce()
        expect(stream.turnOpen).toBe(false)
        expect(run.deps.emit).toHaveBeenLastCalledWith('s1', END)
        expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 closed by its commandcode Stop hook (after grace)')
      })

    // Typed straight into its pane, with no tool call and no reply text: nothing showed the turn before its Stop, and
    // its drain shows it first, with no end of its own. No turn was open as the Stop reached its rule: it closes it.
    it('commandcode: a Stop closes a turn typed into its pane that its drain showed first', async () => {
      let started: number | undefined
      const run = setup('commandcode', { log: vi.fn(), turnStarted: () => started })
      const stream = engineState(false)
      put(run, stream)
      vi.mocked(run.deps.drain).mockImplementationOnce(async () => { stream.turnOpen = true; stream.identity = 't2'; started = 6_000 })
      run.hooks.onTurnStop({ sessionId: 's1', arrivedAt: 4_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(run.deps.log).toHaveBeenCalledExactlyOnceWith('[turn] s1 closed by its commandcode Stop hook (after grace)')
    })
  })

  describe('Devin', () => {
    it('closes an open turn after the grace, from its reader', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup('devin')
      const reader = engineState()
      put(run, reader)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(reader.closeTurn).toHaveBeenCalled()
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(String(log.mock.calls[0][0])).toContain('closed by its devin Stop hook (after grace)')
    })

    it('leaves a turn that is closed, or closes during the grace, and survives no reader', async () => {
      const run = setup('devin')
      run.hooks.onTurnStop({ sessionId: 's1' })
      const reader = engineState(false)
      put(run, reader)
      run.hooks.onTurnStop({ sessionId: 's1' })
      reader.turnOpen = true
      run.hooks.onTurnStop({ sessionId: 's1' })
      reader.turnOpen = false
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      expect(run.deps.emit).not.toHaveBeenCalled()
    })

    it('reports a Stop hook that fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const run = setup('devin')
      const broken = { get turnOpen(): boolean { throw new Error('store gone') } }
      put(run, broken)
      run.hooks.onTurnStop({ sessionId: 's1' })
      const worse = { get turnOpen(): boolean { throw 'worse' } }
      put(run, worse)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(error.mock.calls).toEqual([['[hooks] devin stop hook failed:', 'Error'], ['[hooks] devin stop hook failed:', 'string']])
    })
  })

  describe('Grok', () => {
    it('announces and aborts a turn that ended in error, and leaves a clean stop to the transcript', async () => {
      const run = setup('grok')
      const normalizer = engineState()
      put(run, normalizer)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).not.toHaveBeenCalled()
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.announceTurnAborted).toHaveBeenCalledWith('s1', 'grok', 'Grok ended the turn with an error')
      expect(run.deps.emit).toHaveBeenCalledWith('s1', FAILED)
      // With no stream there is nothing of it to close.
      run.states.delete('s1')
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).toHaveBeenCalledTimes(1)
    })

    it('reports a StopFailure hook that fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const run = setup('grok')
      vi.mocked(run.deps.drain).mockRejectedValueOnce(new Error('tail gone')).mockRejectedValueOnce('worse')
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(error.mock.calls).toEqual([['[hooks] grok stop hook failed:', 'Error'], ['[hooks] grok stop hook failed:', 'string']])
    })
  })

  describe('Cursor', () => {
    it('closes the turn once its transcript is in, in its worker, which ends its sub-agents and its queued Tasks', async () => {
      const run = setup('cursor')
      const normalizer = engineState()
      put(run, normalizer)
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.drain).toHaveBeenCalledWith('s1')
      expect(run.others.close).toHaveBeenCalledWith('s1', { abort: false, error: false, stop: true })
      expect(run.deps.emit).toHaveBeenCalledWith('s1', END)
      expect(run.deps.announceTurnAborted).not.toHaveBeenCalled()
    })

    it('announces a turn that failed before writing anything, and leaves a session with no normalizer', async () => {
      const run = setup('cursor')
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).not.toHaveBeenCalled()
      const silent = { ...engineState(false), closeTurn: vi.fn(() => []) }
      put(run, silent)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.others.close).toHaveBeenCalledWith('s1', { abort: false, error: true, stop: true })
      expect(run.deps.announceTurnAborted).toHaveBeenCalledWith('s1', 'cursor', expect.stringContaining('before producing any output'))
    })

    it('reports a stop hook that fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const run = setup('cursor')
      vi.mocked(run.deps.drain).mockRejectedValueOnce(new Error('queue gone')).mockRejectedValueOnce('worse')
      run.hooks.onTurnStop({ sessionId: 's1' })
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(error.mock.calls).toEqual([['[hooks] cursor stop hook failed:', 'Error'], ['[hooks] cursor stop hook failed:', 'string']])
    })
  })

  it('Claude Code: reports a stop hook that fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = setup('claude')
    vi.mocked(run.deps.drain).mockRejectedValueOnce(new Error('tail gone')).mockRejectedValueOnce('worse')
    run.hooks.onTurnStop({ sessionId: 's1' })
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(error.mock.calls).toEqual([['[hooks] claude stop hook failed:', 'Error'], ['[hooks] claude stop hook failed:', 'string']])
  })
})

const START: LiveEvent[] = [{ type: 'turn_started', payload: { userMessage: 'next' } }]
const TEXT: LiveEvent[] = [{ type: 'text_delta', payload: { content: 'done' } }]
const TOOL_START: LiveEvent[] = [{ type: 'tool_start', payload: { id: 'tool', tool: 'Read', input: {} } }]
/** A turn as the parser shows it once it has read its end. */
const turnOf = (identity: string, openedAt?: number): LiveTurn =>
  ({ identity, turnOpen: false, continued: false, ...(openedAt === undefined ? {} : { openedAt }) })

describe.each(['claude', 'codex'] as const)('%s: turns end by hook', (engine) => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  // An end held for its Stop is Claude Code's: no Stop follows a Codex end, which goes on at once (R1.2).
  const stopRule = it.runIf(engine === 'claude')

  /** A session whose engine has sent one Stop in this daemon run, with nothing emitted since. */
  const hookDriven = async (over: Partial<TurnHookDeps> = {}) => {
    const run = setup(engine, over)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(run.deps.emit).mockClear()
    return run
  }
  /** The parser's turn, open, as its worker's handle shows it. */
  const parse = (run: ReturnType<typeof setup>, identity: string, openedAt?: number, continued = false) => {
    const turn = { ...turnOf(identity, openedAt), turnOpen: true, continued }
    run.normalizers.liveParsers.set('s1', { engine, get turnOpen() { return turn.turnOpen }, snapshot: () => ({ ...turn }),
      closeTurn: () => { turn.turnOpen = false } })
    return turn
  }
  /** The parser reads the turn's end. */
  const end = (run: ReturnType<typeof setup>, turn: ReturnType<typeof parse>) => {
    turn.turnOpen = false
    run.hooks.transcript('s1', END, { turn: { ...turn } })
  }

  it('a session none of whose hooks came in this daemon run (an engine older than the event, or one running before the daemon): every read goes on as it came, the same array', () => {
    const { deps, hooks } = setup(engine)
    hooks.transcript('s1', END, { turn: turnOf('t1') })
    hooks.transcript('s1', TEXT, { replay: true })
    hooks.transcript('s1', START, { resumed: true })
    expect(vi.mocked(deps.emit).mock.calls).toEqual([['s1', END], ['s1', TEXT, { replay: true }], ['s1', START, { resumed: true }]])
    expect(vi.mocked(deps.emit).mock.calls[0][1]).toBe(END)
    expect(hooks.held('s1')).toBe(false)
  })

  // #6395 holds the arrival check to the Stop-rule engines: these already order a Stop by when their engine ran it.
  it('ignores when a Stop arrived: only its engine\'s own time decides, as before', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const stop = async (arrivedAt?: number) => {
      const run = await hookDriven({ turnStarted: () => 5_000 })
      const turn = parse(run, 't1', 1_000)
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 2_000, ...(engine === 'codex' ? { status: 'interrupted' } : {}),
        ...(arrivedAt === undefined ? {} : { arrivedAt }) })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      return { open: turn.turnOpen, emit: vi.mocked(run.deps.emit).mock.calls }
    }
    const before = await stop()
    expect(before).toEqual({ open: false, emit: [['s1', engine === 'codex' ? ABORT : END]] })
    expect(await stop(1)).toEqual(before)
  })

  // A Codex Stop closes nothing (R2): its prompt hook says nothing of how its turns end.
  it.runIf(engine === 'codex')('a prompt hook alone leaves its turns to their reads', () => {
    const { deps, hooks } = setup(engine)
    hooks.onPromptHook('s1', 1_000)
    hooks.transcript('s1', END, { turn: turnOf('t1') })
    expect(deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    expect(hooks.withheld('s1')).toBe(false)
  })

  // #5620: a pane's first turn, the main case a 401 "run /login" on its first prompt, rang as finished and not as
  // failed: its turns ended by hook only from its first Stop, so that turn's end went on before its StopFailure came.
  /** A session whose engine has run its prompt hook alone in this daemon run, its first turn read to its end. */
  const firstTurn = () => {
    const run = setup(engine)
    run.hooks.onPromptHook('s1', 1_000)
    run.hooks.transcript('s1', [...START, ...TEXT, ...END], { turn: turnOf('t1', 1_100) })
    return run
  }
  stopRule('a first turn, only its prompt hook heard: its end waits for its StopFailure, which rings it failed, once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = firstTurn()
    expect(run.hooks.held('s1')).toBe(true)
    run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'authentication_failed', firedAt: 2_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', [...START, ...TEXT]], ['s1', FAILED]])
    expect(run.deps.announceTurnAborted).toHaveBeenCalledExactlyOnceWith('s1', 'claude', 'Signed out: run /login')
    expect(vi.mocked(run.deps.announceTurnAborted).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(run.deps.emit).mock.invocationCallOrder[1])
  })

  stopRule('a first turn, only its prompt hook heard: its Stop ends it once, as finished', async () => {
    const run = firstTurn()
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 2_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', [...START, ...TEXT]], ['s1', END]])
    expect(run.deps.announceTurnAborted).not.toHaveBeenCalled()
  })

  // An engine that sends no Stop (its hooks half installed, or a release without one) ends its turns from the transcript
  // as before (e2e/hookStatus.e2e.ts): with only its prompt hooks heard, an end waits FIRST_STOP_MS for its Stop, not the
  // 2 minutes (R6) of a session whose Stops come, and so does each later turn's.
  stopRule('turns whose Stop never comes, only prompt hooks heard: each end goes on at the first beat FIRST_STOP_MS after it was read', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = firstTurn()
    vi.advanceTimersByTime(FIRST_STOP_MS - 1); run.hooks.beat('s1')
    expect(run.hooks.held('s1')).toBe(true)
    vi.advanceTimersByTime(1); run.hooks.beat('s1')
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', [...START, ...TEXT]], ['s1', END]])
    expect(run.hooks.held('s1')).toBe(false)
    run.hooks.onPromptHook('s1', 3_000)
    run.hooks.transcript('s1', [...START, ...END], { turn: turnOf('t2', 3_100) })
    vi.advanceTimersByTime(FIRST_STOP_MS); run.hooks.beat('s1')
    expect(vi.mocked(run.deps.emit).mock.calls.slice(2)).toEqual([['s1', START], ['s1', END]])
    expect(log.mock.calls.map(call => String(call[0]))).toEqual(Array(2).fill('[turn] s1 ended by its transcript · no Stop in 5 s'))
  })

  stopRule('a normal turn: its end is read and held, the turn reads open, and its Stop delivers it once', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', [...TEXT, ...END], { turn: turnOf('t1') })
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', TEXT]])
    expect(run.hooks.held('s1')).toBe(true)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.deps.emit).toHaveBeenLastCalledWith('s1', END)
    expect(run.hooks.held('s1')).toBe(false)
    // Text or a tool read after it goes on, and its turn stays closed.
    run.hooks.transcript('s1', TOOL_START, {})
    expect(run.deps.emit).toHaveBeenLastCalledWith('s1', TOOL_START)
    expect(run.deps.emit).toHaveBeenCalledTimes(3)
  })

  stopRule('the turn reads open while text goes on before its held end, and closed as that end goes on', async () => {
    const run = await hookDriven()
    const open: boolean[] = []
    vi.mocked(run.deps.emit).mockImplementation(() => { open.push(run.hooks.held('s1')) })
    run.hooks.transcript('s1', [...TEXT, ...END], { turn: turnOf('t1') })
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(open).toEqual([true, false])
  })

  // The Stop hook beats the transcript's final text by about 200 ms (lib/commander.ts).
  stopRule('final text after Stop: the Stop waits for the end and delivers it the moment it is read, not at 1.5 s', async () => {
    const run = await hookDriven()
    const turn = parse(run, 't1')
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(200)
    end(run, turn)
    await vi.advanceTimersByTimeAsync(0)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
    expect(run.deps.emit).toHaveBeenCalledTimes(1)
  })

  stopRule('no end within 1.5 s: the Stop closes the turn itself, as before, unless the drain after it reads the end', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    const turn = parse(run, 't1')
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS - 1)
    expect(run.deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(turn.turnOpen).toBe(false)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    expect(log.mock.calls.map(call => String(call[0]))).toEqual(['[turn] s1 force-closed by Stop hook (after grace)'])
    const next = parse(run, 't2')
    vi.mocked(run.deps.drain).mockImplementationOnce(async () => {}).mockImplementationOnce(async () => end(run, next))
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
    expect(run.hooks.held('s1')).toBe(false)
    expect(log).toHaveBeenCalledTimes(1)
  })

  stopRule('a next prompt read while an end is held: the held end, then the start, in one batch', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.transcript('s1', START, { turn: turnOf('t2') })
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...END, ...START])
    expect(run.hooks.held('s1')).toBe(false)
    // A start with nothing held goes on as it came.
    run.hooks.transcript('s1', START, { turn: turnOf('t3') })
    expect(run.deps.emit).toHaveBeenLastCalledWith('s1', START)
  })

  // An attach that read the transcript again (rewritten, or recovered) picks its open turn back up: before, its start
  // reached the funnel ahead of the end held, which then closed it.
  stopRule('a turn picked back up at attach while an end is held: the end, then the start, picked back up', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.transcript('s1', START, { resumed: true })
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', END], ['s1', START, { resumed: true }]])
    expect(run.hooks.held('s1')).toBe(false)
  })

  it('an aborted end, and an end the engine marked over, are never held', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', ABORT, { turn: turnOf('t1') })
    run.hooks.transcript('s1', END, { turn: turnOf('t2'), over: true })
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', ABORT], ['s1', END]])
    expect(run.hooks.held('s1')).toBe(false)
  })

  stopRule('a replay goes on untouched; one with a turn\'s start or end drops what was held', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.transcript('s1', TEXT, { replay: true })
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', TEXT, { replay: true }]])
    expect(vi.mocked(run.deps.emit).mock.calls[0][1]).toBe(TEXT)
    expect(run.hooks.held('s1')).toBe(true)
    // The transcript was read again: what it says of its turns is the latest word.
    const again = [...START, ...END]
    run.hooks.transcript('s1', again, { replay: true })
    expect(run.deps.emit).toHaveBeenLastCalledWith('s1', again, { replay: true })
    expect(run.hooks.held('s1')).toBe(false)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
  })

  // A hook of the person's can block the next prompt: its prompt hook ran and no turn opened, so the end held is still
  // the one this Stop is about. Left held, the turn read as working for 2 minutes.
  stopRule('a Stop run before the latest prompt hook still delivers the end held for its turn, a failure too', async () => {
    for (const status of [undefined, 'error']) {
      const run = await hookDriven()
      run.hooks.transcript('s1', END, { turn: turnOf('t1', 500) })
      run.hooks.onPromptHook('s1', 2_000)
      run.hooks.onTurnStop({ sessionId: 's1', status, firedAt: 1_000 })
      await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(run.hooks.held('s1')).toBe(false)
    }
  })

  stopRule('a stale Stop is not held for a binding being checked; one with no prompt hook before it, or a newer one, is', () => {
    const row = { agentId: 'a1', sessionId: 's1', engine, identityHold: 'pending' } as RegisteredSession
    const holdStop = vi.fn(() => true), run = setup(engine, { resolve: () => row, holdStop })
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 500 })
    expect(holdStop).toHaveBeenCalledOnce()
    run.hooks.onPromptHook('s1', 2_000)
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 1_000 })
    expect(holdStop).toHaveBeenCalledOnce()
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
    expect(holdStop).toHaveBeenCalledTimes(2)
  })

  stopRule('a Stop that came before its turn\'s end lets that end go on as it is read, and no other', () => {
    let context!: HookTurnContext
    vi.spyOn(engineHooks.claude, 'onStop').mockImplementationOnce(value => { context = value })
    const run = setup(engine)
    run.hooks.onTurnStop({ sessionId: 's1' })
    context.awaitEnd('s1', 't1')
    context.awaitEnd('nobody', 't1')
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    // A read that names no turn, or another turn, is held for its own Stop.
    run.hooks.transcript('s1', END, {})
    run.hooks.transcript('s1', END, { turn: turnOf('t2') })
    expect(run.deps.emit).toHaveBeenCalledOnce()
    expect(run.hooks.held('s1')).toBe(true)
    expect(run.hooks.withheld('nobody')).toBe(false)
  })

  // End to end on a loaded runner (cli-e2e, 2026-11-17): a Stop reached the daemon 2 ms before its turn was read, or 6 s
  // before while the transcript was attached after a restart. That turn's end was then held for a Stop that had come,
  // and the turn read as working for 2 minutes.
  stopRule('a Stop that came before its turn was read: that turn\'s end goes on as it is read, later or in its drain', async () => {
    const run = await hookDriven()
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
    await vi.advanceTimersByTimeAsync(0)
    run.hooks.transcript('s1', [...START, ...TEXT, ...END], { turn: turnOf('t1', 2_000) })
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...START, ...TEXT, ...END])
    expect(run.hooks.held('s1')).toBe(false)
    // The next turn opened after that Stop ran: its end is held for its own.
    run.hooks.transcript('s1', [...START, ...END], { turn: turnOf('t2', 4_000) })
    expect(run.deps.emit).toHaveBeenLastCalledWith('s1', START)
    expect(run.hooks.held('s1')).toBe(true)
    // Read in the Stop's own drain.
    const drained = await hookDriven()
    vi.mocked(drained.deps.drain).mockImplementationOnce(async () => drained.hooks.transcript('s1', END, { turn: turnOf('t1', 2_000) }))
    drained.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(drained.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    expect(drained.hooks.held('s1')).toBe(false)
  })

  // Review Focus 5: Codex's turn had no opening time, so a Stop that arrived after the next turn's start was read
  // and before its prompt hook could close that next turn.
  stopRule('a Stop run before the turn opened delivers and closes nothing', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1', 2_000) })
    run.hooks.onTurnStop({ sessionId: 's1', status: 'error', firedAt: 1_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).not.toHaveBeenCalled()
    expect(run.hooks.held('s1')).toBe(true)
    // The next turn is read opening, which sends the held end, and then the last turn's Stop comes.
    const next = parse(run, 't2', 4_000)
    run.hooks.transcript('s1', START, { turn: { ...next } })
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...END, ...START])
    expect(next.turnOpen).toBe(true)
  })

  // CI 44381432197: a Stop whose fired time read 1 ms before its own turn opened left that turn's end held for the
  // 2-minute backstop, and the daemon said nothing of why.
  stopRule('a Stop run before the held turn opened says so, once', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1', 1_000) })
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 999 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.hooks.held('s1')).toBe(true)
    expect(log.mock.calls.map(call => String(call[0])).filter(line => line.startsWith('[turn] s1 ')))
      .toEqual(['[turn] s1 Stop ran before the held turn opened: left held'])
  })

  // The wall clock set back an hour during a turn, as an NTP correction does (e2e/clockjump.e2e.ts): by the times taken
  // before the step, its Stop ran before its prompt hook and before the turn opened, and the end held for it waited.
  stopRule('the wall clock set back during a turn: its Stop delivers its end, read before it or after it', async () => {
    vi.setSystemTime(10_000_000)
    const run = await hookDriven()
    run.hooks.onPromptHook('s1', 9_999_000)
    run.hooks.transcript('s1', END, { turn: turnOf('t1', 9_999_500) })
    vi.setSystemTime(10_000_000 - 3_600_000)
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: Date.now() })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    // Its end read after it.
    vi.setSystemTime(20_000_000)
    run.hooks.onPromptHook('s1', 19_999_000)
    const turn = parse(run, 't2', 19_999_500)
    vi.setSystemTime(20_000_000 - 3_600_000)
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: Date.now() })
    await vi.advanceTimersByTimeAsync(200)
    end(run, turn)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
    expect(run.hooks.held('s1')).toBe(false)
  })

  // A /goal loop: the Stop of the pass before reached the daemon 520 ms after the next pass began (end to end, under
  // load). The pass opened after that Stop ran, so it is left open; its own Stop closes it.
  it.runIf(engine === 'claude')('a continued /goal pass is closed by its own Stop', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    const pass = parse(run, 't1', 2_000, true)
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 1_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(pass.turnOpen).toBe(true)
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 3_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
    expect(pass.turnOpen).toBe(false)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    // Its end read before its Stop: held, and delivered by it.
    const next = parse(run, 't2', undefined, true)
    end(run, next)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
  })

  stopRule('StopFailure closes whichever turn is open or held', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    // Open as it arrives, and the next one opened in the drain: that one is closed.
    parse(run, 't2')
    let next!: ReturnType<typeof parse>
    vi.mocked(run.deps.drain).mockImplementationOnce(async () => { next = parse(run, 't3') })
    run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
    expect(next.turnOpen).toBe(false)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
  })

  // #5620: a pane's Claude Code turn that ended on an API error drew a finished tile and never rang as failed. Its
  // failure takes every other pane engine's path: one error card, then the turn's end aborted, so no recap follows.
  /** The card went out once, with those words, before the turn's one end. */
  const cardThenEnd = (run: ReturnType<typeof setup>, words: string) => {
    expect(run.deps.announceTurnAborted).toHaveBeenCalledExactlyOnceWith('s1', 'claude', words)
    expect(vi.mocked(run.deps.announceTurnAborted).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(run.deps.emit).mock.invocationCallOrder[0])
  }
  stopRule('a StopFailure of an API error: its card, then its end aborted, held, read after it or force-closed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const held = await hookDriven()
    held.hooks.transcript('s1', END, { turn: turnOf('t1') })
    held.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'server_error' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(held.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', FAILED)
    cardThenEnd(held, 'API overloaded or down')
    // Its end read after it, by the turn open as it came.
    const late = await hookDriven()
    const turn = parse(late, 't1')
    late.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'authentication_failed' })
    await vi.advanceTimersByTimeAsync(200)
    end(late, turn)
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(late.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', FAILED)
    cardThenEnd(late, 'Signed out: run /login')
    // Its end read after it, by the time it ran, when none of its turn was read yet.
    const unread = await hookDriven()
    unread.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'server_error', firedAt: 3_000 })
    await vi.advanceTimersByTimeAsync(0)
    unread.hooks.transcript('s1', [...START, ...TEXT, ...END], { turn: turnOf('t1', 2_000) })
    expect(unread.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...START, ...TEXT, ...FAILED])
    cardThenEnd(unread, 'API overloaded or down')
    // A later turn's end is not that failure's: it is held for its own Stop.
    unread.hooks.transcript('s1', [...START, ...END], { turn: turnOf('t2', 4_000) })
    expect(unread.deps.emit).toHaveBeenLastCalledWith('s1', START)
    expect(unread.deps.announceTurnAborted).toHaveBeenCalledOnce()
    // None read within the grace: force-closed.
    const wedged = await hookDriven()
    const open = parse(wedged, 't1')
    wedged.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'model_not_found' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(open.turnOpen).toBe(false)
    expect(wedged.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', FAILED)
    cardThenEnd(wedged, 'API error')
    // Subagents run: a failure ends the turn all the same.
    const lead = await hookDriven()
    lead.hooks.onSubagent({ sessionId: 's1', started: true })
    lead.hooks.transcript('s1', END, { turn: turnOf('t1') })
    lead.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'server_error' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(lead.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', FAILED)
    cardThenEnd(lead, 'API overloaded or down')
  })

  // A Stop, the first hook of its session this daemon run heard (its turn began before the daemon did), finds its turn's
  // end gone on already, as no end was held for a Stop yet:
  // its recap rings that turn, and a card after it would ring it a second time and draw a turn over as one still to
  // start. Nor does a failure about an earlier turn touch the turn open now.
  stopRule('a StopFailure whose end went on before it, or about an earlier turn: no card, and nothing more ends', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const firedAt of [3_000, undefined]) {
      const gone = setup(engine)
      const turn = parse(gone, 't1', 2_000)
      end(gone, turn)
      gone.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'unknown', firedAt })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(gone.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(gone.deps.announceTurnAborted).not.toHaveBeenCalled()
    }
    const earlier = await hookDriven()
    earlier.hooks.onPromptHook('s1', 2_000)
    const next = parse(earlier, 't2', 2_500)
    earlier.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'server_error', firedAt: 1_000 })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(next.turnOpen).toBe(true)
    end(earlier, next)
    expect(earlier.deps.emit).not.toHaveBeenCalled()
    expect(earlier.deps.announceTurnAborted).not.toHaveBeenCalled()
  })

  // A quota stop keeps its own row (the harness-device plugin's quota report), and a hook too old to say the kind says
  // nothing of one.
  stopRule('a Stop, a quota StopFailure and one with no kind: no card, and the end as before', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const stop of [{}, { status: 'error', reason: 'rate_limit' }, { status: 'error' }]) {
      const held = await hookDriven()
      held.hooks.transcript('s1', END, { turn: turnOf('t1') })
      held.hooks.onTurnStop({ sessionId: 's1', ...stop })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(held.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      const wedged = await hookDriven()
      parse(wedged, 't1')
      wedged.hooks.onTurnStop({ sessionId: 's1', ...stop })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(wedged.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect([held, wedged].flatMap(run => vi.mocked(run.deps.announceTurnAborted).mock.calls)).toEqual([])
    }
  })

  stopRule('a Stop heard twice, or two at once, ends the turn once', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.onTurnStop({ sessionId: 's1' })
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    // Two waiting for the end when it is read.
    const turn = parse(run, 't2')
    run.hooks.onTurnStop({ sessionId: 's1' })
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(200)
    end(run, turn)
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).toHaveBeenCalledTimes(2)
    expect(run.hooks.held('s1')).toBe(false)
  })

  stopRule('a cancel drops the held end unsent, a forgotten session\'s record is gone, and a Stop then waiting sends nothing', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    run.hooks.closed('s1')
    run.hooks.closed('never-seen')
    expect(run.hooks.held('s1')).toBe(false)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).not.toHaveBeenCalled()
    // A Stop waits for the end, and the session is forgotten meanwhile.
    parse(run, 't2')
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(200)
    run.hooks.forget('s1')
    run.normalizers.forget('s1')
    await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
    expect(run.deps.emit).not.toHaveBeenCalled()
    // Its record is gone: a read goes on as it came.
    expect(run.hooks.withheld('s1')).toBe(false)
    run.hooks.transcript('s1', END, { turn: turnOf('t3') })
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
  })

  stopRule('the 513th session\'s record takes the oldest one\'s place, whose held end is delivered first', async () => {
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    for (let i = 1; i < HOOKS_KEPT; i++) run.hooks.onPromptHook(`other${i}`, 1)
    expect(run.deps.emit).not.toHaveBeenCalled()
    run.hooks.onPromptHook('last', 1)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    expect(run.hooks.held('s1')).toBe(false)
    expect(run.hooks.withheld('s1')).toBe(false)
  })

  stopRule('withheld: its turns end by hook, none is open and none is held', async () => {
    expect(setup(engine).hooks.withheld('s1')).toBe(false)
    const run = await hookDriven()
    expect(run.hooks.withheld('s1')).toBe(true)
    const turn = parse(run, 't1')
    expect(run.hooks.withheld('s1')).toBe(false)
    end(run, turn)
    expect(run.hooks.withheld('s1')).toBe(false)
    run.hooks.onTurnStop({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.hooks.withheld('s1')).toBe(true)
  })

  // A Stop hook that failed to run would leave the turn open for ever (R6).
  stopRule('a missing Stop: the held end is delivered at the first beat 2 minutes after it was read, with one line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    vi.advanceTimersByTime(30_000)
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    vi.advanceTimersByTime(HOOK_SILENCE_MS - 1); run.hooks.beat('s1')
    expect(run.deps.emit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1); run.hooks.beat('s1')
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    expect(run.hooks.held('s1')).toBe(false)
    run.hooks.beat('s1')
    expect(run.deps.emit).toHaveBeenCalledOnce()
    expect(log.mock.calls.map(call => String(call[0]))).toEqual(['[turn] s1 ended by its transcript · no Stop in 2 min'])
  })

  stopRule('a hook in between starts the 2 minutes again', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1', 2_000) })
    vi.advanceTimersByTime(60_000)
    // A late Stop of an earlier turn: it delivers nothing, and the engine is still sending hooks.
    run.hooks.onTurnStop({ sessionId: 's1', firedAt: 1_000 })
    await vi.advanceTimersByTimeAsync(HOOK_SILENCE_MS - 1); run.hooks.beat('s1')
    expect(run.deps.emit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1); run.hooks.beat('s1')
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
  })

  // Timed on the wall clock, an hour set back while the end was held (an NTP correction) held it an hour more.
  stopRule('the wall clock set back while an end waits for a lost Stop: it goes on 2 minutes after it was read all the same', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = await hookDriven()
    run.hooks.transcript('s1', END, { turn: turnOf('t1') })
    vi.setSystemTime(Date.now() - 3_600_000)
    vi.advanceTimersByTime(HOOK_SILENCE_MS); run.hooks.beat('s1')
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
  })

  it('nothing held, or a session with no record: a beat does nothing', async () => {
    const run = await hookDriven()
    vi.advanceTimersByTime(HOOK_SILENCE_MS)
    run.hooks.beat('s1')
    run.hooks.beat('nobody')
    expect(run.deps.emit).not.toHaveBeenCalled()
  })

  // A wait on the person: a permission or a question (R4). Its dialog is drawn after the hook returns, so no pane is
  // read at it: the question watcher shows it at its next poll and says when it is over.
  describe('waits', () => {
    const SUBAGENT: LiveEvent[] = [{ type: 'tool_start', payload: { id: 'sub', tool: 'Read', input: {}, parentToolUseId: 'task' } },
      { type: 'subagent_finished', payload: { id: 'task', status: 'completed' } }]
    /** A session in its first turn (no Stop sent yet), with the work lease main.ts gives it: it reads the turn hooks. */
    const waiting = () => {
      let withheld = (_: string): boolean => false
      const lease = new TurnActivity({ runtime: id => id === 's1' ? { key: 'pane', turnOpen: true, withheld: withheld(id) } : undefined,
        probe: async () => 'unknown', drain: async () => {} })
      /** What every window was told, as the heartbeats tell it: the lease as it reads then (core/turns/heartbeats.ts). */
      const told: unknown[] = []
      const run = setup(engine, { turnActivity: lease, tell: vi.fn((id: string) => { told.push(lease.snapshot(id)?.state) }) })
      withheld = run.hooks.withheld
      lease.observe('s1', 'text_delta')
      return { ...run, lease, told }
    }

    it('a permission wait: Working is withdrawn and told at once, and the watcher is told a dialog is coming', () => {
      const run = waiting()
      expect(run.lease.snapshot('s1')!.state).toBe('working')
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      expect(run.told).toEqual(['unknown'])
      expect(run.deps.awaitDialog).toHaveBeenCalledExactlyOnceWith('s1')
      expect(run.hooks.withheld('s1')).toBe(true)
      // What is read while it waits claims no work.
      run.lease.observe('s1', 'tool_end')
      expect(run.lease.snapshot('s1')!.state).toBe('unknown')
    })

    // The transcript lags the engine: a record written before the hook ran can be read after it.
    it('the waited tool\'s own start, or its turn\'s, read later with an earlier time, does not end the wait', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.transcript('s1', [...START, ...TOOL_START], { at: 4_900 })
      expect(run.hooks.withheld('s1')).toBe(true)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...START, ...TOOL_START])
    })

    it('progress written after the hook ends it', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.transcript('s1', TEXT, { at: 5_001 })
      expect(run.hooks.withheld('s1')).toBe(false)
      run.lease.observe('s1', 'text_delta')
      expect(run.lease.snapshot('s1')!.state).toBe('working')
    })

    it('a read with no time ends nothing', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.transcript('s1', [...TEXT, ...END], {})
      expect(run.hooks.withheld('s1')).toBe(true)
    })

    it('a subagent\'s progress never ends it', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.transcript('s1', SUBAGENT, { at: 6_000 })
      expect(run.hooks.withheld('s1')).toBe(true)
    })

    // Review Focus 4: a dialog answered before any poll found it leaves the watcher's two clear polls to end the wait.
    it('the watcher ends it: a question closed, or two polls read the pane clear; a session with no record is left alone', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.waitOver('s1')
      run.hooks.waitOver('nobody')
      expect(run.hooks.withheld('s1')).toBe(false)
      expect(run.hooks.withheld('nobody')).toBe(false)
    })

    it.each([['its end', END], ['an aborted end', ABORT], ['the next turn\'s start', START]])('%s, written after the hook, ends it', (_, events) => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.transcript('s1', events, { at: 5_001 })
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    stopRule('an end held for its Stop ends it as it is read', async () => {
      const run = await hookDriven()
      parse(run, 't1')
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      expect(run.hooks.withheld('s1')).toBe(true)
      run.hooks.transcript('s1', END, { at: 5_001, turn: turnOf('t1') })
      expect(run.hooks.held('s1')).toBe(true)
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    it('a cancel ends it', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.closed('s1')
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    // These ends are the core's own, or an end read with no time: left open, the wait withheld the next turn's Working.
    it('a turn the core ends ends it: its held end delivered, its close after the grace, or Codex\'s interrupt', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const ways = engine === 'claude'
        ? [async (run: ReturnType<typeof setup>) => { end(run, parse(run, 't1')); run.hooks.onTurnStop({ sessionId: 's1' }) },
            async (run: ReturnType<typeof setup>) => { parse(run, 't1'); run.hooks.onTurnStop({ sessionId: 's1' }) }]
        : [async (run: ReturnType<typeof setup>) => { parse(run, 't1'); run.hooks.onTurnStop({ sessionId: 's1', status: 'interrupted' }) }]
      for (const way of ways) {
        const run = await hookDriven()
        run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
        await way(run)
        await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
        expect(run.deps.emit).toHaveBeenCalledOnce()
        parse(run, 't2')
        expect(run.hooks.withheld('s1')).toBe(false)
      }
    })

    it('a wait hook run before the latest prompt hook opens nothing', () => {
      const run = waiting()
      run.hooks.onPromptHook('s1', 3_000)
      parse(run, 't1')
      run.hooks.onWait({ sessionId: 's1', firedAt: 2_000 })
      expect(run.lease.snapshot('s1')!.state).toBe('working')
      expect(run.deps.tell).not.toHaveBeenCalled()
      expect(run.deps.awaitDialog).not.toHaveBeenCalled()
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    it('a wait hook run after the wall clock was set back opens, whatever the prompt hook\'s time before the step', () => {
      vi.setSystemTime(10_000_000)
      const run = waiting()
      run.hooks.onPromptHook('s1', 9_999_000)
      vi.setSystemTime(10_000_000 - 3_600_000)
      run.hooks.onWait({ sessionId: 's1', firedAt: Date.now() })
      expect(run.deps.awaitDialog).toHaveBeenCalledExactlyOnceWith('s1')
      expect(run.hooks.withheld('s1')).toBe(true)
    })

    it('an agent the lease no longer knows waits all the same', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's2', firedAt: 5_000 })
      expect(run.deps.awaitDialog).toHaveBeenCalledExactlyOnceWith('s2')
      expect(run.hooks.withheld('s2')).toBe(true)
    })

    // Claude Code runs PreToolUse(AskUserQuestion), then PermissionRequest, for one dialog.
    it('one dialog posting its wait twice is one wait, said the same, open from the later hook', () => {
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_000 })
      run.hooks.onWait({ sessionId: 's1', firedAt: 5_010 })
      expect(run.told).toEqual(['unknown', 'unknown'])
      run.hooks.transcript('s1', TEXT, { at: 5_005 })
      expect(run.hooks.withheld('s1')).toBe(true)
      run.hooks.transcript('s1', TEXT, { at: 5_011 })
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    it('a wait whose hook time did not come opens when it arrives', () => {
      vi.setSystemTime(10_000)
      const run = waiting()
      run.hooks.onWait({ sessionId: 's1' })
      run.hooks.transcript('s1', TEXT, { at: 9_999 })
      expect(run.hooks.withheld('s1')).toBe(true)
      run.hooks.transcript('s1', TEXT, { at: 10_001 })
      expect(run.hooks.withheld('s1')).toBe(false)
    })

    // A subagent's permission while the lead's end is held: the engine is still sending hooks (R6).
    stopRule('a wait hook starts the 2 minutes of silence again', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await hookDriven()
      run.hooks.transcript('s1', END, { turn: turnOf('t1') })
      vi.advanceTimersByTime(60_000)
      run.hooks.onWait({ sessionId: 's1' })
      vi.advanceTimersByTime(HOOK_SILENCE_MS - 1); run.hooks.beat('s1')
      expect(run.deps.emit).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1); run.hooks.beat('s1')
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    })
  })

  // A lead stays working while its subagents run (R5). Claude Code only: Codex installs no subagent hooks.
  describe.runIf(engine === 'claude')('subagents', () => {
    const subagent = (run: ReturnType<typeof setup>, started: boolean) => run.hooks.onSubagent({ sessionId: 's1', started })
    const lines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map(call => String(call[0]))
    /** A lead whose end is read and held, with one subagent started before it. */
    const leading = async () => {
      const run = await hookDriven()
      subagent(run, true)
      run.hooks.transcript('s1', END, { turn: turnOf('t1') })
      return run
    }

    it('a background subagent: the lead\'s Stop leaves its turn open while one runs, and its first Stop after the last one stops ends it', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await leading()
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.runAllTimersAsync()
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.hooks.held('s1')).toBe(true)
      expect(lines(log)).toEqual(['[turn] s1 Stop left its turn open · subagents run'])
      subagent(run, false)
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.runAllTimersAsync()
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    })

    // The core names the shell of an engine killed now: its turn is open and nothing of it is held (#5545).
    it('a foreground subagent at work, the lead\'s end not read: nothing is held', async () => {
      const run = await hookDriven()
      parse(run, 't1')
      subagent(run, true)
      expect(run.hooks.atWork('s1')).toBe(true)
      expect(run.hooks.held('s1')).toBe(false)
      // Its turn's heartbeat runs already.
      expect(run.deps.startHeartbeat).not.toHaveBeenCalled()
    })

    it('a Stop that beats the lead\'s end while one runs does not close its turn after the grace', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await hookDriven()
      const turn = parse(run, 't1')
      subagent(run, true)
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.runAllTimersAsync()
      expect(turn.turnOpen).toBe(true)
      end(run, turn)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.hooks.held('s1')).toBe(true)
    })

    // The lead's wrap-up lands about 200 ms after the Stop that follows its last subagent (lib/commander.ts).
    it('that last Stop waits 1.5 s and drains again before it delivers, the wrap-up read in it first', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await leading()
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(60_000)
      subagent(run, false)
      vi.mocked(run.deps.drain).mockClear()
      run.hooks.onTurnStop({ sessionId: 's1' })
      await vi.advanceTimersByTimeAsync(200)
      run.hooks.transcript('s1', [...TEXT, ...END], { turn: turnOf('t1') })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS - 201)
      expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', TEXT]])
      expect(run.deps.drain).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      expect(run.deps.drain).toHaveBeenCalledTimes(2)
      expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', TEXT], ['s1', END]])
    })

    it('a stop with none running stays at zero; the 65th start is not counted, said once', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await hookDriven()
      subagent(run, false)
      subagent(run, true)
      expect(run.hooks.atWork('s1')).toBe(true)
      subagent(run, false)
      expect(run.hooks.atWork('s1')).toBe(false)
      for (let i = 0; i <= SUBAGENTS_MAX; i++) subagent(run, true)
      expect(lines(log)).toEqual(['[turn] s1 subagent not counted · 64 running'])
      for (let i = 1; i < SUBAGENTS_MAX; i++) subagent(run, false)
      expect(run.hooks.atWork('s1')).toBe(true)
      subagent(run, false)
      expect(run.hooks.atWork('s1')).toBe(false)
    })

    // Each hook is a process of its own: a slow daemon can take a subagent's stop before its start. Counted, that start
    // kept the lead working for 10 minutes.
    it('a stop taken before its start, at zero: that start, run before it, is not counted; the next is', async () => {
      const run = await hookDriven()
      run.hooks.onSubagent({ sessionId: 's1', started: false, firedAt: 2_000 })
      run.hooks.onSubagent({ sessionId: 's1', started: true, firedAt: 1_000 })
      expect(run.hooks.atWork('s1')).toBe(false)
      run.hooks.onSubagent({ sessionId: 's1', started: true, firedAt: 1_500 })
      expect(run.hooks.atWork('s1')).toBe(true)
    })

    it('a prompt hook sets it to zero', async () => {
      const run = await leading()
      run.hooks.onPromptHook('s1', 1)
      expect(run.hooks.atWork('s1')).toBe(false)
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    })

    // A lost SubagentStop keeps no agent working for more than 10 minutes.
    it('10 minutes with no hook and no progress: zero, one line, and the held end is delivered', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await leading()
      run.hooks.onTurnStop({ sessionId: 's1' }); await vi.advanceTimersByTimeAsync(0)
      log.mockClear()
      vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS - 1); run.hooks.beat('s1')
      expect(run.deps.emit).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1); run.hooks.beat('s1')
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(run.hooks.atWork('s1')).toBe(false)
      run.hooks.beat('s1')
      expect(lines(log)).toEqual(['[turn] s1 subagent count reset · no hook or progress in 10 min'])
    })

    it('progress or a hook inside the 10 minutes starts them again', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await leading()
      vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS - 1)
      run.hooks.transcript('s1', [{ type: 'tool_start', payload: { id: 'sub', tool: 'Read', input: {}, parentToolUseId: 'task' } }], {})
      vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS - 1); run.hooks.beat('s1')
      subagent(run, true)
      vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS - 1); run.hooks.beat('s1')
      expect(run.hooks.held('s1')).toBe(true)
      expect(run.hooks.atWork('s1')).toBe(true)
      vi.advanceTimersByTime(1); run.hooks.beat('s1')
      expect(run.hooks.held('s1')).toBe(false)
    })

    it('2 minutes of silence do not end a turn whose subagents run', async () => {
      const run = await leading()
      vi.advanceTimersByTime(HOOK_SILENCE_MS); run.hooks.beat('s1')
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.hooks.held('s1')).toBe(true)
    })

    it('a StopFailure ends the turn whatever runs', async () => {
      const run = await leading()
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error' }); await vi.advanceTimersByTimeAsync(0)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
    })

    it('atWork while any runs', () => {
      const run = setup(engine)
      expect(run.hooks.atWork('s1')).toBe(false)
      subagent(run, true)
      expect(run.hooks.atWork('s1')).toBe(true)
      subagent(run, false)
      expect(run.hooks.atWork('s1')).toBe(false)
    })
  })

  // Claude Code names its subagents, and at each Stop what runs (#6054). A subagent's end comes to its lead as a prompt,
  // which counted none: a lead was told finished while the others worked on.
  describe.runIf(engine === 'claude')('subagents by id', () => {
    const lines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map(call => String(call[0]))
    const T = 1_000_000
    /** A lead whose hooks say ids and times, [at] milliseconds after its first. */
    const leading = async () => {
      vi.setSystemTime(T + 100_000)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = await hookDriven({ resolve: (id) => id === 's1'
        ? ({ agentId: 'a1', sessionId: 's1', engine, transcriptPath: '/p/s1.jsonl' } as RegisteredSession) : undefined })
      return { ...run, log,
        start: (subagentId: string, at: number) => run.hooks.onSubagent({ sessionId: 's1', started: true, subagentId, firedAt: T + at }),
        stopped: (subagentId: string, at: number) => run.hooks.onSubagent({ sessionId: 's1', started: false, subagentId, firedAt: T + at }),
        prompt: (at: number) => run.hooks.onPromptHook('s1', T + at),
        /** The lead's turn ends in its transcript, and its Stop comes, naming [ids]. */
        stop: async (at: number, ids?: string[], unnamed?: true) => {
          run.hooks.transcript('s1', END, { turn: turnOf(`t${at}`) })
          run.hooks.onTurnStop({ sessionId: 's1', firedAt: T + at, ...(ids ? { running: { ids, ...(unnamed ? { unnamed } : {}) } } : {}) })
          await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
        } }
    }
    const open = (run: Awaited<ReturnType<typeof leading>>) => {
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.hooks.held('s1')).toBe(true)
      expect(run.hooks.atWork('s1')).toBe(true)
    }
    const ended = (run: Awaited<ReturnType<typeof leading>>) => {
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(run.hooks.atWork('s1')).toBe(false)
    }

    it('a prompt while a subagent runs, then its Stop: open until the Stop that lists none', async () => {
      const run = await leading()
      run.start('a', 1); await run.stop(2, ['a']); open(run)
      run.prompt(3)
      expect(run.hooks.atWork('s1')).toBe(true)
      // The end held for the first answer goes on with the next turn's start right behind it, as before.
      run.hooks.transcript('s1', START, { turn: turnOf('t3') })
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [...END, ...START])
      vi.mocked(run.deps.emit).mockClear()
      await run.stop(4, ['a']); open(run)
      run.stopped('a', 5); run.prompt(6); await run.stop(7, []); ended(run)
    })

    it('a late failure of the turn before leaves this turn\'s subagents at work', async () => {
      const run = await leading()
      run.prompt(2); run.start('a', 3)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'rate_limit', firedAt: T + 1 })
      expect(run.hooks.atWork('s1')).toBe(true)
    })

    it('a prompt that lands after its own turn\'s subagent started, with no list: open until that subagent stops', async () => {
      const run = await leading()
      run.start('a', 2); run.prompt(1)
      await run.stop(3); open(run)
      run.stopped('a', 4); await run.stop(5); ended(run)
    })

    it('two subagents, the first one\'s notice, then the Stop: open while the second works', async () => {
      const run = await leading()
      run.start('a', 1); run.start('b', 2); await run.stop(3, ['a', 'b'])
      run.stopped('a', 4); run.prompt(5); await run.stop(6, ['b']); open(run)
      run.stopped('b', 7); run.prompt(8); await run.stop(9, []); ended(run)
    })

    it('a subagent that was killed sends no stop: the Stop with an empty list ends the turn', async () => {
      const run = await leading()
      run.start('a', 1); await run.stop(2, ['a']); open(run)
      await run.stop(3, []); ended(run)
    })

    it('a stop taken before its start, and a Stop\'s list taken before a later start', async () => {
      const run = await leading()
      run.stopped('a', 2); run.start('a', 1)
      expect(run.hooks.atWork('s1')).toBe(false)
      run.start('b', 5); await run.stop(4, []); open(run)
      run.stopped('b', 6); await run.stop(7, []); ended(run)
    })

    it('a workflow, listed alone: open past a prompt, and between two of its agents', async () => {
      const run = await leading()
      run.start('of-it', 1); await run.stop(2, ['flow'], true); open(run)
      run.prompt(3); await run.stop(4, ['flow'], true); open(run)
      run.stopped('of-it', 5); await run.stop(6, ['flow'], true); open(run)
      await run.stop(7, []); ended(run)
    })

    it('an entry of a type it does not know, an agent started: open until that agent stops', async () => {
      const run = await leading()
      run.start('a', 1); await run.stop(2, [], true); open(run)
      run.prompt(3); await run.stop(4, [], true); open(run)
      run.stopped('a', 5); await run.stop(6, [], true); ended(run)
    })

    it('only a monitor or a command runs: the Stop ends the turn', async () => {
      const run = await leading()
      await run.stop(1, []); ended(run)
    })

    it('no list, from an older version: a prompt clears them, and the Stop ends the turn', async () => {
      const run = await leading()
      run.start('a', 1); await run.stop(2); open(run)
      run.prompt(3); await run.stop(4); ended(run)
    })

    // The person and the switch must see the failure, though its subagent runs on.
    it('a limit or an error while a subagent runs: told once, at once, and the agent reads no work', async () => {
      const run = await leading()
      run.start('a', 1); await run.stop(2, ['a']); open(run)
      run.hooks.onTurnStop({ sessionId: 's1', status: 'error', reason: 'rate_limit', firedAt: T + 3 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(run.hooks.withheld('s1')).toBe(true)
      expect(run.hooks.atWork('s1')).toBe(false)
      // Its end opens a new turn, which reads working and ends by its own Stop.
      run.stopped('a', 4); run.prompt(5)
      vi.mocked(run.deps.emit).mockClear()
      const turn = parse(run, 't5')
      expect(run.hooks.withheld('s1')).toBe(false)
      turn.turnOpen = false
      await run.stop(6, []); ended(run)
    })

    describe('at the 10-minute limit', () => {
      const reads = () => vi.spyOn(engineHooks.claude, 'subagentsWroteAt')
      /** A lead open with one subagent, 10 minutes silent. */
      const silent = async () => {
        const run = await leading()
        run.start('a', 1); await run.stop(2, ['a']); run.log.mockClear()
        vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS)
        return run
      }

      it('its transcript grows: open, and the limit counts from that write', async () => {
        const read = reads(), run = await silent()
        const wrote = Date.now() - 60_000
        read.mockResolvedValueOnce(wrote)
        run.hooks.beat('s1'); run.hooks.beat('s1')
        expect(read).toHaveBeenCalledExactlyOnceWith('/p/s1.jsonl', ['a'])
        await vi.advanceTimersByTimeAsync(0); open(run)
        vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS - 60_000 - 1); run.hooks.beat('s1')
        expect(read).toHaveBeenCalledOnce()
        read.mockResolvedValueOnce(wrote)
        vi.advanceTimersByTime(1); run.hooks.beat('s1'); await vi.advanceTimersByTimeAsync(0)
        expect(read).toHaveBeenCalledTimes(2)
        ended(run)
      })

      it('its transcript still, or none: ends, with one line', async () => {
        const read = reads(), run = await silent()
        read.mockResolvedValueOnce(undefined)
        run.hooks.beat('s1')
        expect(run.deps.emit).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(0); ended(run)
        expect(lines(run.log)).toEqual(['[turn] s1 subagent count reset · no hook or progress in 10 min'])
      })

      it('a read that hangs for good: its turn ends after the wait, and the next turn at its own limit, with no other read', async () => {
        const read = reads(), run = await silent()
        read.mockReturnValue(new Promise(() => {}))
        run.hooks.beat('s1'); await vi.advanceTimersByTimeAsync(WRITES_WAIT_MS); ended(run)
        vi.mocked(run.deps.emit).mockClear()
        run.prompt(3); run.start('b', 4); await run.stop(5, ['b']); open(run)
        vi.advanceTimersByTime(SUBAGENT_TIMEOUT_MS)
        run.hooks.beat('s1'); ended(run)
        expect(read).toHaveBeenCalledOnce()
      })

      it.each<[string, (run: Awaited<ReturnType<typeof leading>>) => void]>([
        ['a hook', (run) => run.start('b', 10)],
        ['a prompt', (run) => run.prompt(10)],
        ['progress', (run) => run.hooks.transcript('s1', TEXT)],
      ])('%s during the read: its answer is dropped', async (_, moves) => {
        const read = reads(), run = await silent()
        let answer!: (at?: number) => void
        read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
        run.hooks.beat('s1'); moves(run); answer()
        await vi.advanceTimersByTimeAsync(0)
        expect(run.hooks.atWork('s1')).toBe(true)
        expect(run.hooks.held('s1')).toBe(true)
      })

      it('its session forgotten during the read: nothing more', async () => {
        const read = reads(), run = await silent()
        let answer!: (at?: number) => void
        read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
        run.hooks.beat('s1'); run.hooks.forget('s1'); answer()
        await vi.advanceTimersByTimeAsync(0)
        expect(run.deps.emit).not.toHaveBeenCalled()
        expect(run.log).not.toHaveBeenCalled()
      })
    })
  })

  // Codex runs its Stop, and waits for it, before it writes the turn's end (facts-codex §5). A Stop that closed the turn
  // itself ended one a blocking Stop hook of the person's continued, or one still compacting after its Stop.
  describe.runIf(engine === 'codex')('Stop', () => {
    it('makes its turns end by hook, and closes, drains and waits for nothing: the turn\'s own end, read later, goes on', async () => {
      const run = setup(engine)
      const turn = parse(run, 't1')
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 1_000 })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(turn.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.deps.drain).not.toHaveBeenCalled()
      turn.turnOpen = false
      run.hooks.transcript('s1', END, { turn: { ...turn }, over: true })
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', END)
      expect(run.hooks.withheld('s1')).toBe(true)
    })

    // A held Stop is acted on after the binding is checked (core/transcripts/attach.ts holdStop): a Codex Stop has nothing
    // to act on.
    it('is never held for a binding being checked', () => {
      const row = { agentId: 'a1', sessionId: 's1', engine, identityHold: 'pending' } as RegisteredSession
      const holdStop = vi.fn(() => true), run = setup(engine, { resolve: () => row, holdStop })
      run.hooks.onTurnStop({ sessionId: 's1', firedAt: 500 })
      expect(holdStop).not.toHaveBeenCalled()
    })
  })

  // Codex's Interrupt comes on the Stop's route as `status: 'interrupted'` (R3). Codex runs it after it marks the turn
  // interrupted and before it writes turn_aborted, and waits for it up to 3 s (facts-codex §2).
  describe.runIf(engine === 'codex')('Interrupt', () => {
    const interrupt = (run: ReturnType<typeof setup>, firedAt?: number) =>
      run.hooks.onTurnStop({ sessionId: 's1', status: 'interrupted', ...(firedAt === undefined ? {} : { firedAt }) })

    it('an interrupt ends the open turn as aborted at once: no drain, no wait', async () => {
      const run = await hookDriven()
      vi.mocked(run.deps.drain).mockClear()
      const turn = parse(run, 't1')
      interrupt(run)
      expect(turn.turnOpen).toBe(false)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', ABORT)
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(run.deps.emit).toHaveBeenCalledOnce()
      expect(run.deps.drain).not.toHaveBeenCalled()
    })

    it('with no turn open (the app cancelled it, or its abort was read first) says nothing', async () => {
      const run = await hookDriven()
      vi.mocked(run.deps.drain).mockClear()
      interrupt(run)
      parse(run, 't1')
      run.normalizers.closeTurns('s1')
      interrupt(run)
      const turn = parse(run, 't2')
      turn.turnOpen = false
      run.hooks.transcript('s1', ABORT, { turn: { ...turn }, over: true })
      interrupt(run)
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', ABORT]])
      expect(run.deps.drain).not.toHaveBeenCalled()
    })

    // Codex writes turn_aborted only after the hook returns: the turn is closed by then, so its parser ends nothing.
    it('the transcript\'s turn_aborted, read after the interrupt closed the turn, sends nothing more', async () => {
      const run = await hookDriven()
      const parser = codexLive.create({ engine, codexHome: undefined })
      run.normalizers.liveParsers.set('s1', parser)
      const read = (payload: object): void => {
        const { events, at, over } = parser.ingest(JSON.stringify({ timestamp: '2026-11-17T01:02:03.000Z', type: 'event_msg', payload }))
        run.hooks.transcript('s1', events, { at, over, turn: parser.snapshot() })
      }
      read({ type: 'user_message', message: 'go' })
      interrupt(run)
      expect(run.deps.emit).toHaveBeenLastCalledWith('s1', ABORT)
      read({ type: 'turn_aborted', reason: 'interrupted' })
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      // A read with no events is nothing: the funnel drops it.
      expect(vi.mocked(run.deps.emit).mock.calls.filter(([, events]) => events.length))
        .toEqual([['s1', [{ type: 'turn_started', payload: { userMessage: 'go' } }]], ['s1', ABORT]])
    })

    // Review Focus 5: an interrupt that reaches the daemon after the next turn's start was read is about the turn before.
    it('run before the latest prompt hook, or before the open turn opened, closes nothing', async () => {
      const run = await hookDriven()
      run.hooks.onPromptHook('s1', 3_000)
      const turn = parse(run, 't1', 1_000)
      interrupt(run, 2_000)
      expect(turn.turnOpen).toBe(true)
      const next = parse(run, 't2', 5_000)
      interrupt(run, 4_000)
      await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS * 2)
      expect(next.turnOpen).toBe(true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      // Its own interrupt closes it.
      interrupt(run, 6_000)
      expect(next.turnOpen).toBe(false)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', ABORT)
    })

    it('an interrupt, the first hook the session sends, makes its turns end by hook', () => {
      const run = setup(engine)
      parse(run, 't1')
      interrupt(run, 1_000)
      expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith('s1', ABORT)
      expect(run.hooks.withheld('s1')).toBe(true)
    })

    it('an engine with no turn hooks, or a session it does not know, is left alone', async () => {
      const pi = setup('pi')
      const closeTurn = vi.fn()
      pi.normalizers.liveParsers.set('s1', { engine: 'pi', turnOpen: true, snapshot: () => ({ ...turnOf('t1'), turnOpen: true }), closeTurn })
      interrupt(pi)
      const run = setup(engine)
      run.hooks.onTurnStop({ sessionId: 'nobody', status: 'interrupted' })
      await vi.runAllTimersAsync()
      expect(closeTurn).not.toHaveBeenCalled()
      expect(pi.deps.emit).not.toHaveBeenCalled()
      expect(pi.hooks.withheld('s1')).toBe(false)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.hooks.withheld('nobody')).toBe(false)
    })
  })
})

it.each([
  ['cursor', 'drain1'], ['commandcode', 'drain1'], ['commandcode', 'grace'], ['commandcode', 'drain2'],
  ['copilot', 'drain1'], ['copilot', 'grace'], ['copilot', 'drain2'], ['agy', 'drain1'], ['agy', 'grace'], ['agy', 'drain2'],
  ['devin', 'grace'], ['grok', 'drain1'], ['claude', 'drain1'], ['claude', 'grace'], ['claude', 'drain2'],
])('retains %s Stop intent when evidence changes during %s', async (engine, phase) => {
  vi.useFakeTimers()
  const row = { agentId: 'a1', sessionId: 's1', engine, evidenceRevision: 0 } as RegisteredSession
  const holdStop = vi.fn(() => true), run = setup(engine, { resolve: () => row, holdStop })
  const state = engineState()
  if (engine === 'claude') setState(run, { turnOpen: true, pendingTools: new Set(), toolIdToName: new Map(), thinkingCounter: 0 })
  else put(run, state)
  let release!: () => void
  const pending = () => new Promise<void>(resolve => { release = resolve })
  if (phase === 'drain1') vi.mocked(run.deps.drain).mockImplementationOnce(pending)
  else if (phase === 'drain2') vi.mocked(run.deps.drain).mockResolvedValueOnce(undefined).mockImplementationOnce(pending)
  run.hooks.onTurnStop({ sessionId: 's1', status: 'error' })
  await vi.advanceTimersByTimeAsync(phase === 'drain2' ? STOP_HOOK_GRACE_MS : 0)
  row.evidenceRevision = 2 // A full hold and recovery can finish before the old callback resumes.
  if (phase === 'grace') await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  else { release(); await vi.advanceTimersByTimeAsync(0) }
  expect(holdStop).toHaveBeenCalledWith(row, true)
  expect(state.closeTurn).not.toHaveBeenCalled()
  expect(state.abortTurn).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(run.deps.announceTurnAborted).not.toHaveBeenCalled()
  expect(run.others.close).not.toHaveBeenCalled()
  vi.useRealTimers()
})

it.each(['cursor', 'commandcode', 'copilot', 'agy', 'devin', 'grok'])('holds %s completion eagerly before any optional drain', engine => {
  const row = { agentId: 'a1', sessionId: 's1', engine, interpretationHold: 'pending' } as RegisteredSession
  const holdStop = vi.fn(() => true), run = setup(engine, { resolve: () => row, holdStop })
  run.hooks.onTurnStop({ sessionId: 's1' })
  expect(holdStop).toHaveBeenCalledOnce()
  expect(run.deps.drain).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
})

it('rejects delayed engine emissions after its binding changes, even if the hold port rejects stale work', () => {
  let context!: HookTurnContext
  const spy = vi.spyOn(engineHooks.claude, 'onStop').mockImplementationOnce(value => { context = value })
  try {
    const row = { agentId: 'a1', sessionId: 's1', engine: 'claude', evidenceRevision: 0 } as RegisteredSession
    const holdStop = vi.fn(() => false), run = setup('claude', { resolve: () => row, holdStop })
    run.hooks.onTurnStop({ sessionId: 's1' })
    run.hooks.transcript('s1', END, { turn: { identity: 't1', turnOpen: false, continued: false } })
    row.evidenceRevision = 2
    context.emit('s1', [{ type: 'turn_ended', payload: {} }])
    expect(context.deliverHeldEnd('s1', 'API error')).toBe(false)
    context.announceTurnAborted('s1', 'API error')
    expect(run.deps.announceTurnAborted).not.toHaveBeenCalled()
    expect(holdStop).toHaveBeenCalledWith(row, true)
    expect(run.deps.emit).not.toHaveBeenCalled()
    expect(run.hooks.held('s1')).toBe(true)
  } finally { spy.mockRestore() }
})

it.each([
  ['cursor', 'error'], ['commandcode', undefined], ['devin', undefined], ['grok', 'error'],
  ['copilot', 'error'], ['copilot', undefined], ['agy', 'error'], ['agy', undefined],
])('retains successful native %s completion (status=%s) without waiting for a reader', async (engine, status) => {
  vi.useFakeTimers()
  try {
    const afterStop = vi.fn(), run = setup(engine!, { afterStop }), state = engineState()
    put(run, state)
    run.hooks.onTurnStop({ sessionId: 's1', status })
    await vi.runAllTimersAsync()
    expect(afterStop).toHaveBeenCalledOnce()
    expect(afterStop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', engine }))
    expect(state.turnOpen).toBe(false)
  } finally { vi.useRealTimers() }
})

// Claude Code hands its lead each subagent's end as a prompt that opens no turn, so what the lead writes then comes after its
// turn's end was read. It read Idle in the middle of a command, 2 minutes after that subagent's end (#6121).
describe('a lead that works on after a subagent ends', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-12-24T12:22:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  const record = (type: 'user' | 'assistant', content: unknown, stop?: string, more = {}) =>
    JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content, ...(stop ? { stop_reason: stop } : {}) }, ...more })
  const ESC = '[Request interrupted by user]'

  /** A lead as the daemon follows it: the real parser, turn table, turn hooks, heartbeats and work lease. [history] is what
   *  its transcript held when the daemon started: an attach folds it and sends none of it (core/transcripts/attach.ts). */
  const follow = (history: string[] = []) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const row = { agentId: 'a1', sessionId: 's1', engine: 'claude', active: true,
      processIdentity: { pid: 1, startMarker: 'a', executable: 'claude' } } as RegisteredSession
    const resolve = (id: string) => id === 's1' ? row : undefined
    const told: LiveEvent[] = [], rests: string[] = [], cards: string[] = []
    /** Its pane's sign of work, which moves whenever it is read, or stands still, and how often it was read. */
    const pane = { moves: true, reads: 0 }
    const parser = claudeLive.create(row)
    for (const line of history) parser.ingest(line)
    let hooks!: TurnHooks, beats!: ReturnType<typeof createHeartbeats>, spinner = 0
    const normalizers = createSessionNormalizers(noOtherStreams(), { open: id => hooks.open(id), closed: id => hooks.closed(id), forget: id => hooks.forget(id) })
    normalizers.liveParsers.set('s1', parser)
    const { turnActivity, runtimeActivity } = createTurnActivity({
      readScreen: async () => ({ activity: { indicator: `${pane.moves ? ++spinner : spinner}` }, stoppedGoal: false }) as unknown as ScreenReading,
      terminals: { capture: async () => { pane.reads++; return { state: 'succeeded', value: 'pane' } } },
      bySession: resolve, sessionTurnOpen: normalizers.sessionTurnOpen, drain: async () => {}, nativeActivity: async () => 'unknown',
      withheld: id => hooks.withheld(id), atWork: id => hooks.atWork(id), claimed: id => beats.watchClaim(id),
    })
    beats = createHeartbeats({
      bySession: resolve, sessionTurnOpen: normalizers.sessionTurnOpen, agentIdFor: () => 'a1', runtimeActivity, turnActivity,
      mirror: { heartbeat: () => false }, turns: { beat: id => hooks.beat(id) },
      clients: { send: (frame) => {
        const { state } = (frame.payload as { activity: { state: string } }).activity
        if (state !== 'working') rests.push(`${new Date().toISOString().slice(11, 19)} told ${state}`)
      } },
    })
    hooks = createTurnHooks({
      resolve, normalizers, others: { get: () => undefined } as unknown as TurnHookDeps['others'], drain: async () => {},
      emit: (id, events, opts) => {
        for (const event of events) {
          told.push(event)
          turnActivity.observe(id, event.type, !!opts?.replay)
          if (event.type === 'turn_started') beats.startHeartbeat(id)
        }
      },
      announceTurnAborted: (_id, _engine, card) => { cards.push(card) },
      armWaitWatch: vi.fn(), clearWaitWatch: vi.fn(), mirror: { noteEngineStopped: vi.fn() },
      turnActivity, tell: beats.tell, awaitDialog: vi.fn(), startHeartbeat: beats.startHeartbeat,
    })
    const read = (line: string, how: TranscriptRead = {}) => {
      const { events, at, over } = parser.ingest(line)
      hooks.transcript('s1', events, { at, over, turn: parser.snapshot(), ...how })
    }
    /** What an account switch and `harness wait` ask of it before they act (core/agents/close.ts), its pane not read. */
    const look = () => inspectCloseActivity(row, null, normalizers.sessionTurnState('s1'), false)
    const state = () => turnActivity.snapshot('s1')?.state
    /** [seconds] go by. Each one its row and that look are asked, and one that does not read working is kept in `rests`. */
    const after = async (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        await vi.advanceTimersByTimeAsync(1_000)
        if (state() !== 'working' || look() !== 'working') rests.push(`${new Date().toISOString().slice(11, 19)} ${state()} ${look()}`)
      }
    }
    const run = {
      row, hooks, normalizers, told, rests, cards, pane, read, look, state, after,
      until: (time: string) => after((Date.parse(`2026-12-24T${time}Z`) - Date.now()) / 1_000),
      ends: () => told.filter(event => event.type === 'turn_ended'),
      turns: () => told.filter(event => event.type === 'turn_started').length,
      prompt: (text = 'go') => { hooks.onPromptHook('s1', Date.now()); read(record('user', text)) },
      call: (id: string, tool = 'Bash') => read(record('assistant', [{ type: 'tool_use', id, name: tool, input: {} }], 'tool_use')),
      result: (id: string, of = {}) => read(record('user', [{ type: 'tool_result', tool_use_id: id, content: 'ok' }], undefined, of)),
      says: (text = 'done') => read(record('assistant', [{ type: 'text', text }], 'end_turn')),
      /** Its Stop, naming the subagents that run. */
      stop: (ids: string[], firedAt = Date.now()) => hooks.onTurnStop({ sessionId: 's1', firedAt, running: { ids } }),
      /** The API refuses its request (real 2.1.357): the error is its turn's last words, and a StopFailure comes for a Stop. */
      refused: () => read(record('assistant', [{ type: 'text', text: 'API Error: 400' }], 'stop_sequence', { isApiErrorMessage: true })),
      fails: (reason = 'unknown') => hooks.onTurnStop({ sessionId: 's1', status: 'error', reason, firedAt: Date.now() }),
      esc: () => read(record('user', ESC)),
      /** Harness's own Stop, whose Esc is read after it. */
      cancel: () => { normalizers.closeTurns('s1'); run.esc() },
      starts: (id: string) => hooks.onSubagent({ sessionId: 's1', started: true, subagentId: id, firedAt: Date.now() }),
      stops: (id: string) => hooks.onSubagent({ sessionId: 's1', started: false, subagentId: id, firedAt: Date.now() }),
      /** It runs a background subagent: its call is answered as it starts. */
      agent: (id: string) => {
        run.call(`call-${id}`, 'Agent'); run.starts(id)
        run.result(`call-${id}`, { toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } })
      },
      /** The lead is told a subagent's end: in a prompt that wakes it, its hook and then its record, or, at work, in an
       *  attachment. */
      hears: (id: string, by: 'prompt' | 'hook' | 'record' | 'attachment' = 'prompt') => {
        const notice = `<task-notification>\n<tool-use-id>call-${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`
        if (by === 'prompt' || by === 'hook') hooks.onPromptHook('s1', Date.now())
        if (by === 'prompt' || by === 'record') read(record('user', notice))
        if (by === 'attachment') read(JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: notice } }))
      },
      /** That subagent ends, and its notice wakes the lead. */
      wakes: (id: string) => { run.stops(id); run.hears(id) },
    }
    return run
  }
  type Lead = ReturnType<typeof follow>
  /** A lead whose one subagent has just ended, its own turn's end held since before. */
  const woken = async (): Promise<Lead> => {
    const run = follow()
    run.prompt(); run.agent('a'); await run.after(2)
    run.says('one runs'); run.stop(['a']); await run.after(10)
    run.wakes('a')
    expect(run.normalizers.sessionTurnOpen('s1')).toBe(true)
    return run
  }

  it('as it happened: it works on through a 2-minute command and two more subagents, never idle, and one finish is told', async () => {
    const run = follow()
    await run.until('12:22:01'); run.rests.length = 0; run.prompt()
    await run.until('12:22:02'); run.agent('a')
    await run.until('12:22:04'); run.says('one runs'); run.stop(['a'])
    await run.until('12:22:17'); run.wakes('a')
    await run.until('12:22:20'); run.call('b1')
    await run.until('12:22:22'); run.result('b1')
    await run.until('12:22:28'); run.call('b2')
    await run.until('12:24:31'); run.result('b2'); run.agent('b')
    await run.until('12:25:24'); run.agent('c')
    await run.until('12:26:44'); run.says('two run'); run.stop(['b', 'c'])
    await run.until('12:28:00'); run.wakes('b'); await run.after(3); run.says('one runs'); run.stop(['c'])
    await run.until('12:30:15'); run.wakes('c')
    await run.until('12:30:20')
    expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
    run.says(); run.stop([]); await run.after(2)
    expect(run.ends()).toEqual(END)
    expect(run.told.filter(event => event.type === 'turn_started')).toHaveLength(1)
    expect(run.look()).not.toBe('working')
    await run.after(600)
    expect(run.ends()).toEqual(END)
    expect(run.state()).toBe('idle')
  })

  it.each<[string, LiveEvent[]]>([
    ['a subagent\'s call', [{ type: 'tool_start', payload: { id: 'sub', tool: 'Read', input: {}, parentToolUseId: 'call-a' } }]],
    ['a subagent\'s result', [{ type: 'tool_end', payload: { id: 'sub', tool: 'Read', output: '', isError: false, summary: '', parentToolUseId: 'call-a' } }]],
    ['a subagent\'s end', [{ type: 'subagent_finished', payload: { id: 'call-a', status: 'completed' } }]],
    ['a result of a call made before its end', [{ type: 'tool_end', payload: { id: 'call-a', tool: 'Agent', output: '', isError: false, summary: '' } }]],
    ['its thinking, and a title', [{ type: 'thinking_delta', payload: { content: 'hm', thinkingId: 't' } }, { type: 'thinking_title', payload: { thinkingId: 't', title: 'hm' } }]],
    ['a compaction', [{ type: 'context_compact', payload: { message: 'compacted' } }]],
    ['a record with no event (a token count, a title)', []],
  ])('%s is not the lead at work: its lost Stop is counted as before', async (_, events) => {
    const run = await woken(); run.pane.moves = false
    await run.after(60); run.hooks.transcript('s1', events, { at: Date.now() })
    await run.after(55); expect(run.ends()).toEqual([])
    await run.after(10); expect(run.ends()).toEqual(END)
  })

  it('a lost Stop: 2 minutes from the last hook with nothing of its own written, else from the last it wrote', async () => {
    const lost = async () => { const run = await woken(); run.pane.moves = false; return run }
    const still = await lost()
    await still.after(115); expect(still.ends()).toEqual([])
    await still.after(10); expect(still.ends()).toEqual(END)
    const words = await lost()
    await words.after(60); words.says()
    await words.after(115); expect(words.ends()).toEqual([])
    await words.after(10); expect(words.ends()).toEqual(END)
    const result = await lost()
    result.call('b1'); await result.after(60); result.result('b1')
    await result.after(115); expect(result.ends()).toEqual([])
    await result.after(10); expect(result.ends()).toEqual(END)
  })

  it('minutes of thought, or of an answer being written: at work while its pane\'s sign moves, and its Stop ends it once', async () => {
    const run = await woken()
    await run.after(180)
    expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
    run.says(); run.stop([]); await run.after(2)
    expect(run.ends()).toEqual(END)
  })

  it('its heartbeat reads its pane once a beat, as any open turn\'s, and no file', async () => {
    const files = vi.spyOn(engineHooks.claude, 'subagentsWroteAt')
    const run = await woken(); run.call('b1'); run.pane.reads = 0
    await run.after(300)
    expect(run.pane.reads).toBe(60); expect(files).not.toHaveBeenCalled()
  })

  it('its pane\'s sign stands still: its Stop is lost, at the limit or as the last claim of work lapses', async () => {
    const still = await woken(); still.pane.moves = false
    await still.after(115); expect(still.ends()).toEqual([])
    await still.after(10); expect(still.ends()).toEqual(END)
    const later = await woken()
    await later.after(180); later.pane.moves = false
    await later.after(WORK_EVIDENCE_MS / 1_000 - 10); expect(later.ends()).toEqual([])
    await later.after(20); expect(later.ends()).toEqual(END)
  })

  it('no Stop sent yet: its end goes on after 5 seconds, though its words just claimed work', async () => {
    const run = follow()
    run.prompt(); run.says(); await run.after(FIRST_STOP_MS / 1_000 + 5)
    expect(run.ends()).toEqual(END)
  })

  it('a command longer than the limit: at work until its Stop, which ends it once', async () => {
    const run = await woken()
    run.call('b1'); run.call('b2'); await run.after(30); run.result('b1')
    await run.after(900)
    expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
    run.result('b2'); run.says(); run.stop([]); await run.after(2)
    expect(run.ends()).toEqual(END)
  })

  it('a command longer than the subagents\' limit, one of their ends lost: the turn outlives their count', async () => {
    const run = await woken()
    run.starts('b'); run.call('b1')
    await run.after(SUBAGENT_TIMEOUT_MS / 1_000 + 60)
    expect(run.hooks.atWork('s1')).toBe(false)
    expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
    run.result('b1'); run.stop([]); await run.after(2)
    expect(run.ends()).toEqual(END)
  })

  describe('a command whose result is never written', () => {
    /** Its command has run for longer than the limit. */
    const stuck = async (): Promise<Lead> => {
      const run = await woken()
      run.call('b1'); await run.after(180)
      expect(run.ends()).toEqual([])
      return run
    }
    /** Its turn is over, told as [ends], and nothing of it is told later. */
    const over = async (run: Lead, ends: LiveEvent[]) => {
      expect(run.look()).not.toBe('working')
      await run.after(600)
      expect(run.ends()).toEqual(ends)
      expect(run.state()).toBe('idle')
    }

    it('its Stop ends it', async () => {
      const run = await stuck()
      run.stop([]); await run.after(2)
      expect(run.ends()).toEqual(END); await over(run, END)
    })

    // Esc runs no Stop hook, and the parser, whose turn ended before, has none to end.
    it('an Esc ends it at once, aborted, and one before the lead wrote a word too', async () => {
      const run = await stuck()
      run.read(record('user', ESC))
      expect(run.ends()).toEqual(ABORT); expect(run.state()).toBe('idle'); await over(run, ABORT)
      const early = await woken()
      early.read(record('user', ESC))
      expect(early.ends()).toEqual(ABORT); await over(early, ABORT)
    })

    it('a cancel ends it, told nothing', async () => {
      const run = await stuck()
      run.normalizers.closeTurns('s1')
      expect(run.look()).not.toBe('working'); expect(run.ends()).toEqual([])
    })

    it('the next prompt ends it, before its own turn starts', async () => {
      const run = await stuck()
      run.told.length = 0; run.prompt('next')
      expect(run.told.map(event => event.type)).toEqual(['turn_ended', 'turn_started'])
    })

    it('its process gone: told as a turn it left open, and in a process restarted in its place its Stop is lost', async () => {
      const run = await stuck()
      // The core names the shell of an engine that died now (lib/retainExitedSession.ts).
      expect(run.hooks.held('s1')).toBe(false)
      run.row.processIdentity = { pid: 2, startMarker: 'b', executable: 'claude' }; run.pane.moves = false
      await run.after(WORK_EVIDENCE_MS / 1_000 + 5); await over(run, END)
    })
  })

  // An engine that leaves its pane now is told as stopped mid-turn, or not (#5545, lib/retainExitedSession.ts).
  it('its end reads held while it rests, and not while it works on', async () => {
    const run = await woken()
    const held = () => run.hooks.held('s1')
    expect(held()).toBe(true)
    run.call('b1'); expect(held()).toBe(false)
    run.result('b1'); expect(held()).toBe(false)
    run.says(); expect(held()).toBe(true)
    run.call('b2'); run.starts('b'); run.stop(['b']); expect(held()).toBe(true)
  })

  // Each hook is a process of its own: under load the Stop of the end before came after the lead was at work again.
  it.each([['after', 0, 1], ['before', 1, 0]])('a late Stop of the end before, taken %s its first call: at work; its own ends it once', async (_, late, first) => {
    const run = follow()
    run.prompt(); run.agent('a'); await run.after(2)
    run.says('one runs'); const ranAt = Date.now(); await run.after(10)
    run.wakes('a'); await run.after(1)
    if (first) run.call('b1')
    run.stop(['a'], ranAt); await run.after(4)
    if (late) run.call('b1')
    await run.after(300)
    expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
    run.result('b1'); run.says(); run.stop([]); await run.after(2)
    expect(run.ends()).toEqual(END)
  })

  // The lead was writing its answer as a subagent ended: that Stop lists none, and Claude Code wakes it right after.
  describe('a subagent that ends while its lead is at work', () => {
    const writing: [string, (run: Lead) => Promise<void>][] = [
      ['in its own turn', async run => { run.stops('a'); run.hears('a', 'attachment') }],
      ['in a wrap-up', async run => { run.says('two run'); run.stop(['a', 'b']); await run.after(10); run.wakes('a'); run.call('b0'); run.result('b0') }],
    ]
    const ending = async (before: (run: Lead) => Promise<void>): Promise<Lead> => {
      const run = follow()
      run.prompt(); run.agent('a'); run.agent('b'); await run.after(2)
      await before(run); expect(run.hooks.held('s1')).toBe(false)
      run.stops('b'); await run.after(1); run.says()
      return run
    }

    it.each(writing)('%s: the Stop before it is told ends nothing, and the one after ends the turn once', async (_, before) => {
      const run = await ending(before)
      run.stop([]); await run.after(1); run.hears('b'); await run.after(4)
      run.call('b1'); await run.after(180)
      expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
      run.result('b1'); run.says(); run.stop([]); await run.after(2)
      expect(run.ends()).toEqual(END)
      await run.after(600); expect(run.ends()).toEqual(END)
    })

    it.each(writing)('%s, and it is told nothing after: its Stop ends the turn', async (_, before) => {
      const run = await ending(before)
      run.stop([]); await run.after(2); expect(run.ends()).toEqual(END)
      // The next turn's waits for nothing.
      run.prompt('next'); run.says(); run.stop([]); await vi.advanceTimersByTimeAsync(0)
      expect(run.ends()).toEqual([...END, ...END])
    })

    it.each(writing)('%s, and it is woken but writes nothing: that Stop counts as lost', async (_, before) => {
      const run = await ending(before); run.pane.moves = false
      run.stop([]); await run.after(1); run.hears('b')
      await run.after(110); expect(run.ends()).toEqual([])
      await run.after(20); expect(run.ends()).toEqual(END)
    })

    // Real 2.1.357: that prompt comes 4 ms after the Stop, whose turn's last words can be read 200 ms after it.
    it.each([['Stop, prompt, words'], ['prompt, Stop, words'], ['prompt, words, Stop']])('%s, as they are taken: at work, and told once', async (order) => {
      const run = follow()
      run.prompt(); run.agent('b'); await run.after(2)
      run.stops('b'); await run.after(1)
      const ranAt = Date.now(); await vi.advanceTimersByTimeAsync(4)
      for (const taken of order.split(', ')) {
        if (taken === 'Stop') run.stop([], ranAt)
        else if (taken === 'prompt') run.hears('b', 'hook')
        else { run.says(); run.hears('b', 'record') }
        await vi.advanceTimersByTimeAsync(100)
      }
      await run.after(4); run.call('b1'); await run.after(180)
      expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
      run.result('b1'); run.says(); run.stop([]); await run.after(2)
      expect(run.ends()).toEqual(END)
    })

    it('two that end together, the second told after it answered the first: at work, and told once', async () => {
      const run = follow()
      run.prompt(); run.agent('a'); run.agent('b'); await run.after(2)
      run.says('two run'); run.stop(['a', 'b']); await run.after(10)
      run.stops('a'); run.stops('b'); run.hears('a'); await run.after(3)
      run.says('one is done'); run.stop([]); await run.after(1)
      run.hears('b'); await run.after(4); run.call('b1'); await run.after(180)
      expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
      run.result('b1'); run.says(); run.stop([]); await run.after(2)
      expect(run.ends()).toEqual(END)
    })

    it('the notice of one before it read again is not its own: its Stop still waits for that', async () => {
      const run = await ending(writing[0][1])
      run.hooks.transcript('s1', [{ type: 'subagent_finished', payload: { id: 'call-a', status: 'completed' } }], { replay: true })
      run.stop([]); await run.after(1); run.hears('b'); await run.after(4)
      expect(run.ends()).toEqual([])
    })

    it('told while it works: its Stop ends the turn with no wait', async () => {
      const run = await ending(writing[0][1])
      run.hears('b', 'attachment'); run.stop([]); await vi.advanceTimersByTimeAsync(0)
      expect(run.ends()).toEqual(END)
    })
  })

  it('read again, a call\'s result still answers it and an Esc still ends it, and its words are no new work', async () => {
    const again: TranscriptRead = { replay: true }
    const answered = await woken()
    answered.call('b1'); await answered.after(180)
    answered.hooks.transcript('s1', [{ type: 'tool_end', payload: { id: 'b1', tool: 'Bash', output: '', isError: false, summary: '' } }], again)
    answered.pane.moves = false
    await answered.after(115); expect(answered.ends()).toEqual([])
    await answered.after(10); expect(answered.ends()).toEqual(END)
    const words = await woken(); words.pane.moves = false
    await words.after(60); words.hooks.transcript('s1', TEXT, again)
    await words.after(65); expect(words.ends()).toEqual(END)
    const esc = await woken()
    esc.call('b1'); esc.hooks.transcript('s1', [], { ...again, over: true })
    expect(esc.ends()).toEqual(ABORT); expect(esc.look()).not.toBe('working')
  })

  describe('subagents at work with no turn open', () => {
    /** A lead whose turn is over and told. */
    const rested = async (): Promise<Lead> => {
      const run = follow()
      run.prompt(); run.says(); run.stop([]); await run.after(60)
      expect([run.ends(), run.state(), run.look()]).toEqual([END, 'idle', 'unknown'])
      run.rests.length = 0
      return run
    }
    /** At work by its first heartbeat, for good. */
    const works = async (run: Lead) => {
      expect(run.look()).toBe('working')
      await run.after(5); run.rests.length = 0
      await run.after(300); expect(run.rests).toEqual([])
    }

    it('they are an open turn; their end tells no finish, nor does the Stop after it', async () => {
      const run = await rested()
      run.starts('b'); await works(run)
      run.stops('b'); expect(run.look()).not.toBe('working')
      await run.after(WORK_EVIDENCE_MS / 1_000 + 5); expect(run.state()).toBe('idle')
      run.says(); run.stop([]); await run.after(600)
      expect(run.state()).toBe('idle'); expect(run.ends()).toEqual(END)
    })

    it('a Stop that names one too, and their limit ends them, told nothing', async () => {
      const run = await rested()
      run.stop(['b']); await works(run)
      await run.after(SUBAGENT_TIMEOUT_MS / 1_000 - 300 + WORK_EVIDENCE_MS / 1_000 + 5)
      expect([run.state(), run.look(), run.hooks.atWork('s1')]).toEqual(['idle', 'unknown', false])
      expect(run.ends()).toEqual(END)
    })

    // Claude Code 2.1.358: an Esc kills a subagent its lead waits on, which sends no stop. One in the background runs on, and
    // sends its own when it ends.
    it.each<[string, (run: Lead) => void]>([
      ['in its lead\'s turn', () => {}],
      ['after its end, held for them', run => { run.says(); run.stop(['b']) }],
    ])('an Esc %s: those in the background are work until their own end, and the one it waited on is gone', async (_, before) => {
      const run = follow()
      run.prompt(); run.agent('b'); before(run); run.call('call-c', 'Agent'); run.starts('c'); await run.after(5)
      run.read(record('user', ESC)); expect(run.ends()).toEqual(ABORT)
      await works(run)
      run.stops('b'); expect(run.look()).not.toBe('working')
      await run.after(600)
      expect([run.state(), run.ends()]).toEqual(['idle', ABORT])
    })

    const wrapsUp = (run: Lead): void => { run.agent('a'); run.says('two run'); run.stop(['a', 'b']); run.wakes('a') }
    // The turn it was launched in is over, told aborted, so nothing is held for the answer its end wakes the lead to.
    it.each<[string, (run: Lead) => void]>([
      ['an Esc', run => run.esc()],
      ['a cancel, whose Esc is read after it', run => run.cancel()],
      ['a failure', run => { run.refused(); run.fails() }],
      ['a failure its hook tells first', run => { run.fails(); run.refused() }],
      ['a failure that only its hook tells', run => run.fails()],
      ['a failure of its lead\'s wrap-up', run => { wrapsUp(run); run.refused(); run.fails() }],
      ['a failure of its lead\'s wrap-up that only its hook tells', run => { wrapsUp(run); run.fails() }],
    ])('one outlives %s: its lead\'s answer to its end is a turn, at work to its Stop, and told once', async (_, stopped) => {
      const run = follow()
      run.prompt(); run.agent('b'); await run.after(5)
      stopped(run); await run.after(60)
      run.told.length = run.rests.length = 0
      run.wakes('b'); run.call('b1'); await run.after(180)
      expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
      run.result('b1'); run.says(); run.stop([]); await run.after(2)
      expect(run.ends()).toEqual(END); expect(run.look()).not.toBe('working')
      expect(run.turns()).toBe(1)
    })

    it('one told after its lead\'s Stop closed the turn itself, its last words unread: that answer is a turn too', async () => {
      const run = follow()
      run.prompt(); run.agent('b'); await run.after(2)
      run.stops('b'); run.stop([]); await run.after(5); expect(run.ends()).toEqual(END)
      run.told.length = run.rests.length = 0
      run.hears('b'); run.call('b1'); await run.after(180)
      expect({ rests: run.rests, ends: run.ends() }).toEqual({ rests: [], ends: [] })
      run.result('b1'); run.says(); run.stop([]); await run.after(2)
      expect([run.turns(), run.ends()]).toEqual([1, END])
    })

    it('each wake that fails too is a failed turn, told once: one a subagent, and no more', async () => {
      const run = follow()
      run.prompt(); run.agent('b'); run.agent('c'); await run.after(5)
      run.refused(); run.fails(); await run.after(10)
      for (const [id, turns] of [['b', 2], ['c', 3]] as const) {
        run.wakes(id); await run.after(2); run.refused(); run.fails(); await run.after(10)
        expect([run.turns(), run.ends().length, run.cards.length]).toEqual([turns, turns, turns])
      }
      await run.after(600)
      expect(run.ends()).toEqual([...FAILED, ...FAILED, ...FAILED]); expect([run.state(), run.look()]).toEqual(['idle', 'unknown'])
    })

    it('an Esc with nothing of the lead\'s open or held: the same, told nothing', async () => {
      const run = await rested()
      run.stop(['b']); run.starts('c'); await run.after(5)
      run.read(record('user', ESC)); await works(run)
      run.stops('b'); expect(run.look()).not.toBe('working'); expect(run.ends()).toEqual(END)
    })

    it('a background one whose hook lands after its lead\'s call was answered is one still', async () => {
      const run = follow()
      run.prompt(); run.call('call-b', 'Agent')
      run.result('call-b', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'b' } }); run.starts('b'); await run.after(5)
      run.read(record('user', ESC)); await works(run)
    })

    // Each hook is a process of its own: the start of one its lead waited on can come after the Esc that ended it is read, and
    // it sends no stop. Counted, it was work for 10 minutes, and kept a switch waiting.
    it.each<[string, (run: Lead) => void]>([
      ['an Esc', () => {}],
      ['a cancel, whose Esc is read after it', run => run.normalizers.closeTurns('s1')],
    ])('one its lead waited on, its start taken after %s: no work', async (_, stopped) => {
      const run = follow()
      run.prompt(); run.call('call-c', 'Agent'); const ranAt = Date.now(); await run.after(1)
      stopped(run); run.read(record('user', ESC))
      run.hooks.onSubagent({ sessionId: 's1', started: true, subagentId: 'c', firedAt: ranAt })
      expect(run.look()).not.toBe('working')
      await run.after(WORK_EVIDENCE_MS / 1_000 + 5); expect(run.state()).toBe('idle')
    })

    it('an Esc read as history: the one its lead waited on is gone, and one started since runs', async () => {
      const run = follow()
      run.prompt(); run.call('call-c', 'Agent'); run.starts('c'); await run.after(5)
      const esc = record('user', ESC); await run.after(5); run.starts('d')
      run.read(esc, { replay: true }); expect(run.look()).toBe('working')
      run.stops('d'); expect(run.look()).not.toBe('working')
    })

    // R5's one exception: a turn its engine failed, or the person stopped from Harness, reads Idle though its subagents run, or a
    // switch of its model or its account waited for them.
    describe.each<[string, (run: Lead) => void, LiveEvent[]]>([
      ['its engine failed it', run => { run.refused(); run.fails() }, FAILED],
      ['a usage limit ended it', run => { run.refused(); run.fails('rate_limit') }, END],
      // Told by the cancel itself (core/turns/cancel.ts).
      ['Harness\'s own Stop ended it', run => run.cancel(), []],
    ])('a turn over with two at work, as %s', (_, stopped, ends) => {
      const over = async (): Promise<Lead> => {
        const run = follow()
        run.prompt(); run.agent('b'); run.agent('c'); await run.after(5)
        stopped(run); await run.after(WORK_EVIDENCE_MS / 1_000 + 5)
        expect([run.state(), run.look(), run.ends()]).toEqual(['idle', 'unknown', ends])
        return run
      }

      it('reads Idle while they run; its finish is told once, and none as they end', async () => {
        const run = await over()
        await run.after(300); expect([run.state(), run.look()]).toEqual(['idle', 'unknown'])
        run.stops('b'); await run.after(5); run.stops('c'); await run.after(600)
        expect([run.state(), run.look(), run.turns(), run.ends()]).toEqual(['idle', 'unknown', 1, ends])
      })

      it('until the next prompt: at work, and past its Stop, which names them', async () => {
        const run = await over()
        run.prompt('next'); expect(run.look()).toBe('working')
        run.says(); run.stop(['b', 'c']); await works(run)
      })

      it('until its lead works, woken by one: past its Stop too, which names the other', async () => {
        const run = await over()
        run.wakes('b'); run.call('b1'); expect(run.look()).toBe('working')
        run.result('b1'); run.says(); run.stop(['c']); await works(run)
      })

      it('until a subagent starts after it: at work to that one\'s end', async () => {
        const run = await over()
        run.starts('d'); await works(run)
        run.stops('d'); expect(run.look()).not.toBe('working')
        expect(run.ends()).toEqual(ends)
      })
    })

    it('a lost Stop is no failure: they are work past its limit, and so is one that starts after Harness ended the turn', async () => {
      const run = await rested()
      run.pane.moves = false; run.prompt('next'); run.agent('b'); run.says('one runs'); await works(run)
      expect(run.ends()).toEqual(END)
      run.wakes('b'); await run.after(HOOK_SILENCE_MS / 1_000 + 5)
      expect([run.look(), run.ends()]).toEqual(['unknown', [...END, ...END]])
      run.starts('d'); await works(run)
    })
  })

  // The daemon keeps nothing of a turn past its own end: the attach reads that turn as over and tells it once, as history
  // (core/transcripts/attach.spec.ts), so what comes after tells none.
  it('a daemon restarted while it works on: never at work for good, and no finish is told', async () => {
    const run = follow([record('user', 'go'), record('assistant', [{ type: 'tool_use', id: 'call-a', name: 'Agent', input: {} }], 'tool_use'),
      record('user', [{ type: 'tool_result', tool_use_id: 'call-a', content: 'ok' }]), record('assistant', [{ type: 'text', text: 'one runs' }], 'end_turn'),
      record('user', '<task-notification>\n<tool-use-id>call-a</tool-use-id>\n<status>completed</status>\n</task-notification>'),
      record('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: {} }], 'tool_use')])
    expect(run.look()).not.toBe('working')
    run.result('b1'); run.agent('b'); await run.after(5)
    expect([run.state(), run.look()]).toEqual(['working', 'working'])
    run.says('one runs'); run.stop(['b']); await run.after(60); run.wakes('b')
    run.says(); run.stop([]); await run.after(60)
    expect([run.state(), run.look()]).toEqual(['idle', 'unknown'])
    expect(run.ends()).toEqual([])
  })
})
