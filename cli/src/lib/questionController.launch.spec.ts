import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngine } from '../engines/types.js'
import { screenFor } from '../engines/screens.js'
import { CLAUDE_TRUST_PROMPT, CODEX_UPDATE_PROMPT } from './__fixtures__/takeoverScreens.js'
import { QuestionWatcher, dialogRequestId, type QuestionWatcherDeps } from './questionController.js'
import type { RegisteredSession } from './registry.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const POLL_MS = 1_500
const MINUTE = 60_000
const NONE = ''

// A pane Harness opened, before its conversation binds (#5650): read from its launch on the watcher's own path, and a
// screen the engine's own reader names rings as a dialog in a turn does.
describe('a pane read from its launch until it binds (#5650)', () => {
  /** An unbound row of [engine] whose pane shows what `show` set last, read by the engine's own reader. */
  const launching = (engine: AgentEngine = 'claude', over: Partial<RegisteredSession> = {}) => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const row = { agentId: 'a1', sessionId: '', boundAt: null, engine, active: true, registeredAt: 1,
      primaryRuntimeKey: 'tmux:%1', ...over } as RegisteredSession
    const state = { screen: NONE as string | null, device: true, row: row as RegisteredSession | undefined }
    const reads: Array<{ at: number; target: string; lines?: number }> = []
    const calls: Array<[string, string, string?]> = []
    const deps: QuestionWatcherDeps = {
      getSession: (id) => state.row && (id === state.row.agentId || (state.row.sessionId && id === state.row.sessionId)) ? state.row : undefined,
      capture: vi.fn(async (target: string, lines?: number) => { reads.push({ at: Date.now(), target, lines }); return state.screen }),
      readPane: (session, capture) => {
        const reading = screenFor(session.engine).inspect(capture)
        return { question: reading.question, dialog: reading.dialog }
      },
      hasDevice: () => state.device,
      onQuestion: vi.fn((_s: string, requestId: string) => { calls.push(['question', requestId]) }),
      onDialog: vi.fn((key: string, requestId: string, dialog: string) => { calls.push(['dialog', requestId, `${key}|${dialog}`]) }),
      onQuestionGone: vi.fn((key: string, requestId: string) => { calls.push(['gone', requestId, key]) }),
    }
    const watcher = new QuestionWatcher(deps)
    const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    return { watcher, row, state, reads, calls, deps, log, advance }
  }

  it.each<[AgentEngine, string, string]>([
    ['claude', CLAUDE_TRUST_PROMPT, 'trust'],
    ['codex', CODEX_UPDATE_PROMPT, 'update'],
  ])('%s: a launch screen its reader names rings once before the bind, with no turn and no attach, on a 60-line read', async (engine, screen, kind) => {
    const t = launching(engine)
    t.state.screen = screen
    t.watcher.readLaunch(t.row)
    await t.advance(POLL_MS * 6)
    expect(t.deps.onDialog).toHaveBeenCalledExactlyOnceWith('a1', dialogRequestId('a1', kind as never), kind)
    expect(t.deps.onQuestion).not.toHaveBeenCalled()
    expect(t.reads[0]).toMatchObject({ target: 'a1', lines: 60 })
    t.watcher.stopAll()
  })

  it.each<[string, Partial<RegisteredSession>]>([
    ['bound (a hook came, a wait hook among them)', { sessionId: 's1', boundAt: 5 }],
    ['stopped', { active: false }],
    ['of an engine whose screen is not read', { engine: 'terminal' as AgentEngine }],
  ])('a row %s is never launch-read', async (_name, over) => {
    const t = launching('claude', over)
    t.state.screen = CLAUDE_TRUST_PROMPT
    t.watcher.readLaunch(t.row)
    await t.advance(90 * MINUTE)
    expect(t.reads).toEqual([])
    expect(t.calls).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
