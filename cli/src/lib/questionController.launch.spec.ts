import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngine } from '../engines/types.js'
import { screenFor } from '../engines/screens.js'
import { CLAUDE_TRUST_PROMPT } from './__fixtures__/takeoverScreens.js'
import { AskQuestionController, BACK_OFF_MIN, LAUNCH_READ_MS, LAUNCHES_MAX, QuestionWatcher, dialogRequestId, type AskQuestionDeps, type QuestionView, type QuestionWatcherDeps } from './questionController.js'
import type { RegisteredSession } from './registry.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const POLL_MS = 1_500
const MINUTE = 60_000
const NONE = ''
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
/** A question that keeps its id by its words, and an approval, whose id is its whole body's. */
const QUESTION = fixture('question-single.txt')
const APPROVAL = fixture('permission-claude.txt')
/** Codex 0.178.0's own captures (#5649, engines/codex/__fixtures__). */
const codex = (name: string) => readFileSync(new URL(`../engines/codex/__fixtures__/${name}`, import.meta.url), 'utf8')
const AUTO_MODE_OFFER = readFileSync(new URL('../engines/claude/__fixtures__/auto-mode-default-offer-2.1.358-42x39.txt', import.meta.url), 'utf8')
/** Its cursor on No, as Down leaves it. */
const MOVED_OFFER = AUTO_MODE_OFFER.replace('❯', ' ').replace('    No,', '  ❯ No,')
const CODEX_UPDATE_PROMPT = codex('update-prompt-0.178.0-100x30.txt')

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
      onRekey: vi.fn((from: string, to: string) => { calls.push(['rekey', from, to]) }),
    }
    const watcher = new QuestionWatcher(deps)
    const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    /** Its conversation binds, as a hook binds it: the core then attaches, which opens a window under the session. */
    const bind = (sessionId = 's1', attach = true) => {
      row.sessionId = sessionId
      row.boundAt = Date.now()
      if (attach) watcher.linger(sessionId, 'attach')
    }
    const ended = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('launch read ended'))
    return { watcher, row, state, reads, calls, deps, log, advance, bind, ended }
  }

  it.each<[AgentEngine, string, string]>([
    ['claude', 'trust', CLAUDE_TRUST_PROMPT],
    ['codex', 'update', CODEX_UPDATE_PROMPT],
    // #5649's readers: Codex's daemon mismatch, and its Windows sandbox setup, drawn before any session (0.178.0).
    ['codex', 'daemon', codex('daemon-mismatch-0.178.0-100x30.txt')],
    ['codex', 'daemon', codex('daemon-mismatch-0.178.0-60x20.txt')],
    ['codex', 'sandbox', codex('windows-sandbox-0.178.0-from-source.txt')],
    ['codex', 'sandbox', codex('windows-sandbox-fallback-0.178.0-from-source.txt')],
  ])('%s at its %s screen, which its reader names, rings once before the bind, with no turn and no attach, on a 60-line read', async (engine, kind, screen) => {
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

  it('with no dialog: the window\'s 7 reads, then one at +1, +3, +7, +15 and +31 min, 12 in all, none past its 60 min cap, and between reads one timeout and no clock', async () => {
    const t = launching('codex')
    const t0 = Date.now()
    t.watcher.readLaunch(t.row)
    await t.advance(15_000)
    expect(t.reads).toHaveLength(7)
    expect(vi.getTimerCount()).toBe(1)
    await t.advance(3 * 60 * MINUTE)
    expect(t.reads).toHaveLength(12)
    const at = t.reads.slice(6).map((read) => read.at)
    BACK_OFF_MIN.slice(0, 5).forEach((minutes, step) => {
      expect(at[step + 1] - at[step]).toBeGreaterThanOrEqual(minutes * MINUTE)
      expect(at[step + 1] - at[step]).toBeLessThan(minutes * MINUTE + 3 * POLL_MS)
    })
    expect(at.at(-1)! - t0).toBeLessThan(LAUNCH_READ_MS)
    expect(vi.getTimerCount()).toBe(0)
    expect(t.log).toHaveBeenCalledWith('[question] a1 launch read ended · cap · reads=12')
    expect(t.calls).toEqual([])
  })

  it('a scan\'s repeated look starts no second read of the same launch, after its cap too; a new launch is read again', async () => {
    const t = launching('codex')
    t.watcher.readLaunch(t.row)
    await t.advance(5_000)
    t.watcher.readLaunch(t.row)
    t.watcher.readLaunch({ ...t.row })
    await t.advance(3 * 60 * MINUTE)
    expect(t.reads).toHaveLength(12)
    t.watcher.readLaunch({ ...t.row })
    await t.advance(10 * MINUTE)
    expect(t.reads).toHaveLength(12)
    t.watcher.readLaunch({ ...t.row, registeredAt: 2 })
    await t.advance(15_000)
    expect(t.reads).toHaveLength(19)
    t.watcher.readLaunch({ ...t.row, registeredAt: 2, primaryRuntimeKey: 'tmux:%2' })
    await t.advance(15_000)
    expect(t.reads).toHaveLength(26)
    t.watcher.stopAll()
  })

  // The phone's Continue records the folder's trust and restarts the engine in the same pane (#6250): 24 to 54 s of Needs you.
  it('a restart in the same pane is read as a launch: the dialog the old engine stood at closes within 5 s, once its slow reads began', async () => {
    const t = launching('claude', { processIdentity: { pid: 1, startMarker: 'old', executable: '/bin/claude' } as never })
    t.state.screen = CLAUDE_TRUST_PROMPT
    t.watcher.readLaunch(t.row)
    await t.advance(20_000)
    expect(t.calls).toEqual([['dialog', dialogRequestId('a1', 'trust'), 'a1|trust']])
    t.state.screen = NONE
    t.row.processIdentity = null
    t.watcher.readLaunch(t.row)
    t.row.processIdentity = { pid: 2, startMarker: 'new', executable: '/bin/claude' } as never
    t.watcher.readLaunch(t.row)
    await t.advance(5_000)
    expect(t.calls.slice(1)).toEqual([['gone', dialogRequestId('a1', 'trust'), 'a1']])
    t.watcher.stopAll()
  })

  // Its Yes is answered on the computer, and refused from anywhere else: No, chosen next, is this question's still (#6250).
  it('takes an answer to a launch\'s question after one that was refused, before its conversation binds', async () => {
    const t = launching('claude')
    t.state.screen = AUTO_MODE_OFFER
    t.watcher.readLaunch(t.row)
    await t.advance(POLL_MS)
    const [[, requestId]] = t.calls
    const keys: string[] = []
    const deps: AskQuestionDeps = {
      getSession: t.deps.getSession, capture: async () => t.state.screen, sendText: async () => true, wait: async () => {},
      sendKey: async (_target, key) => { keys.push(key); if (key === 'Enter') t.state.screen = NONE; return true },
      questionControlFor: () => undefined, heldRequestId: (id, view) => t.watcher.heldRequestId(id, view),
      readQuestion: (session, capture) => screenFor(session.engine).inspect(capture).question,
    }
    const answers = new AskQuestionController(deps)
    answers.remember(requestId, 'a1')
    const pick = (label: string) => answers.answer({ requestId, agentId: 'a1', answers: { 'Make auto mode your default permission mode?': label } })
    expect(await pick('Yes, set auto mode as my default permission mode (answer on the computer)')).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(keys).toEqual([])
    expect(await pick('No, keep current mode')).toEqual({ ok: true })
    expect(keys).toEqual(['Down', 'Enter'])
    t.watcher.stopAll()
  })

  // Answered by hand in a Harness terminal, its card stood 14 and over 49 s (#6250).
  describe('a key typed by hand into its terminal', () => {
    it.each<[string, (t: ReturnType<typeof launching>) => void]>([
      ['before its conversation binds', () => {}],
      ['once it is bound', (t) => t.bind()],
    ])('brings the quick reads back to a question told, %s: its close is told within 5 s of the answer', async (_when, then) => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(3_000)
      then(t)
      await t.advance(20_000)
      t.watcher.typed(t.row)
      t.state.screen = NONE
      await t.advance(5_000)
      expect(t.deps.onQuestionGone).toHaveBeenCalledExactlyOnceWith(t.row.sessionId || 'a1', dialogRequestId('a1', 'trust'))
      t.watcher.stopAll()
    })

    it('costs no read of its own: many keys at once, the one window; with no question told, none', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(20_000)
      const before = t.reads.length
      for (let key = 0; key < 50; key++) t.watcher.typed(t.row)
      expect(t.reads).toHaveLength(before)
      await t.advance(25_000)
      expect(t.reads).toHaveLength(before + 7)
      expect(t.deps.onDialog).toHaveBeenCalledOnce()
      t.state.screen = NONE
      t.watcher.typed(t.row)
      await t.advance(15_000)
      expect(t.deps.onQuestionGone).toHaveBeenCalledOnce()
      const closed = t.reads.length
      t.watcher.typed(t.row)
      await t.advance(15_000)
      expect(t.reads).toHaveLength(closed)
      t.watcher.stopAll()
    })

    it('has one left unread, its slow reads over, read for the window and no longer', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.bind()
      await t.advance(60 * MINUTE)
      const before = t.reads.length
      t.watcher.typed(t.row)
      await t.advance(60 * MINUTE)
      expect(t.reads).toHaveLength(before + 7)
      expect(vi.getTimerCount()).toBe(0)
      t.watcher.typed(t.row)
      t.state.screen = NONE
      await t.advance(5_000)
      expect(t.deps.onQuestionGone).toHaveBeenCalledOnce()
      t.watcher.stopAll()
    })

    it('starts no read past a launch read\'s cap', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(3 * 60 * MINUTE)
      const before = t.reads.length
      t.watcher.typed(t.row)
      await t.advance(MINUTE)
      expect(t.reads).toHaveLength(before)
      expect(t.calls).toHaveLength(1)
      t.watcher.stopAll()
    })

    it('an answer from elsewhere, the cursor moved off its first row, types nothing', async () => {
      const t = launching('claude')
      const sendKey = vi.fn(async () => true)
      t.state.screen = MOVED_OFFER
      const answers = new AskQuestionController({ getSession: t.deps.getSession, capture: async () => t.state.screen, sendText: async () => true,
        wait: async () => {}, sendKey, questionControlFor: () => undefined, readQuestion: (session, capture) => screenFor(session.engine).inspect(capture).question })
      expect(await answers.answer({ requestId: '', agentId: 'a1', answers: { 'Make auto mode your default permission mode?': 'No, keep current mode' } }))
        .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })
      expect(sendKey).not.toHaveBeenCalled()
    })

    // Our own walk leaves the cursor on the row it picked, till Claude Code draws what comes next.
    it('an answer walked to a later row is taken, its screen still drawn for some looks', async () => {
      const t = launching('claude')
      t.state.screen = AUTO_MODE_OFFER
      const answers = new AskQuestionController({ getSession: t.deps.getSession, capture: async () => t.state.screen, sendText: async () => true,
        wait: async () => {}, sendKey: async (_target: string, key: string) => { if (key === 'Down') t.state.screen = MOVED_OFFER; return true },
        questionControlFor: () => undefined, readQuestion: (session, capture) => screenFor(session.engine).inspect(capture).question })
      expect(await answers.answer({ requestId: '', agentId: 'a1', answers: { 'Make auto mode your default permission mode?': 'No, keep current mode' } })).toEqual({ ok: true })
    })

    it('first seen with its cursor moved, it is told whole, once, when the cursor is back; the dialog told before it closes', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(3_000)
      t.state.screen = MOVED_OFFER
      await t.advance(4_500)
      expect(t.calls).toEqual([['dialog', dialogRequestId('a1', 'trust'), 'a1|trust'], ['gone', dialogRequestId('a1', 'trust'), 'a1']])
      t.state.screen = AUTO_MODE_OFFER
      await t.advance(3_000)
      expect(t.calls.slice(2)).toEqual([['question', expect.any(String)]])
      t.watcher.stopAll()
    })

    it('drawn as a turn starts with its cursor moved, it is that turn\'s still', async () => {
      const t = launching('claude')
      t.bind()
      t.state.screen = MOVED_OFFER
      t.watcher.noteTurnStart('s1')
      t.watcher.start('s1')
      await t.advance(4_500)
      expect(t.calls).toEqual([])
      t.state.screen = AUTO_MODE_OFFER
      await t.advance(3_000)
      expect(t.calls).toEqual([['question', expect.any(String)]])
      t.watcher.stopAll()
    })

    // No is picked with Down, then Enter: between the two its question stands still.
    it('moving the cursor off its first row, for however long, closes nothing and rings nothing', async () => {
      const t = launching('claude')
      t.state.screen = AUTO_MODE_OFFER
      t.watcher.readLaunch(t.row)
      await t.advance(20_000)
      const rung = [...t.calls]
      expect(rung).toHaveLength(1)
      t.state.screen = MOVED_OFFER
      t.watcher.typed(t.row)
      await t.advance(60_000)
      t.state.screen = AUTO_MODE_OFFER
      t.watcher.typed(t.row)
      await t.advance(60_000)
      expect(t.calls).toEqual(rung)
      t.watcher.stopAll()
    })
  })

  it('a pane\'s first process, seen after its launch, is that launch still: no read more', async () => {
    const t = launching('codex', { processIdentity: null })
    t.watcher.readLaunch(t.row)
    await t.advance(15_000)
    expect(t.reads).toHaveLength(7)
    t.row.processIdentity = { pid: 1, startMarker: 'first', executable: '/bin/codex' } as never
    t.watcher.readLaunch(t.row)
    await t.advance(15_000)
    expect(t.reads).toHaveLength(7)
    t.row.processIdentity = null
    t.watcher.readLaunch(t.row)
    await t.advance(15_000)
    expect(t.reads).toHaveLength(7)
    t.watcher.stopAll()
  })

  it('a dialog it rang that closes starts the back-off again at its first step', async () => {
    const t = launching('codex')
    t.watcher.readLaunch(t.row)
    // The window and two back-off reads with no dialog: the next would come 4 min on.
    await t.advance(4 * MINUTE)
    expect(t.reads).toHaveLength(9)
    t.state.screen = CODEX_UPDATE_PROMPT
    await t.advance(5 * MINUTE)
    expect(t.calls).toEqual([['dialog', dialogRequestId('a1', 'update'), 'a1|update']])
    t.state.screen = NONE
    await t.advance(40_000)
    expect(t.deps.onQuestionGone).toHaveBeenCalledOnce()
    const closed = t.reads.at(-1)!.at
    const before = t.reads.length
    await t.advance(2 * MINUTE)
    expect(t.reads).toHaveLength(before + 1)
    expect(t.reads.at(-1)!.at - closed).toBeLessThan(MINUTE + 3 * POLL_MS)
    t.watcher.stopAll()
  })

  it('at a dialog that stays: the window, then a read every 30 s for 30 min at most, then none until the bind, and one ring', async () => {
    const t = launching('claude')
    t.state.screen = CLAUDE_TRUST_PROMPT
    t.watcher.readLaunch(t.row)
    await t.advance(35 * MINUTE)
    const read = t.reads.length
    expect(read).toBeLessThanOrEqual(7 + 60)
    await t.advance(2 * 60 * MINUTE)
    expect(t.reads).toHaveLength(read)
    expect(vi.getTimerCount()).toBe(0)
    expect(t.deps.onDialog).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  // The cap holds on every path a read can begin from, not only the back-off's next step (review I1).
  describe('past its cap, no launch read begins', () => {
    const afterCap = (reads: Array<{ at: number }>, t0: number) => reads.filter((read) => read.at - t0 >= LAUNCH_READ_MS)

    it('with no client from its launch, a client that comes past its cap gets no read', async () => {
      const t = launching('codex')
      const t0 = Date.now()
      t.state.device = false
      t.watcher.readLaunch(t.row)
      await t.advance(5 * 60 * MINUTE)
      t.state.device = true
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.reads).toEqual([])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · cap · reads=0'])
      expect(vi.getTimerCount()).toBe(0)
      expect(afterCap(t.reads, t0)).toEqual([])
    })

    it('with no client at a due read, a client that comes hours on gets no read', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      t.state.device = false
      await t.advance(5 * 60 * MINUTE)
      t.state.device = true
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.reads).toHaveLength(7)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · cap · reads=7'])
      expect(vi.getTimerCount()).toBe(0)
    })

    // Past the cap nothing reads a held dialog on a clock, so its close was never seen: a screen skipped in the pane with
    // no prompt yet (Codex's update) kept Needs you on until the bind or its row went (finding N2). Each join gives it one
    // read instead: a client's coming, a device's join, an answer from a client. No clock, and none for nothing held.
    describe('a dialog held past its cap gets one read a join', () => {
      const D = dialogRequestId('a1', 'trust')
      const told = ['dialog', D, 'a1|trust']
      /** Claude Code at its trust screen from its launch, held past the cap with its slow reads spent. */
      const heldPastCap = async () => {
        const t = launching('claude')
        t.state.screen = CLAUDE_TRUST_PROMPT
        t.watcher.readLaunch(t.row)
        await t.advance(90 * MINUTE)
        return t
      }

      it('its screen gone, a client that comes gives it one read, and it closes once', async () => {
        const t = await heldPastCap()
        const read = t.reads.length
        t.state.screen = NONE
        t.watcher.clientCame()
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 1)
        expect(t.calls).toEqual([told, ['gone', D, 'a1']])
        expect(vi.getTimerCount()).toBe(0)
      })

      // A device that joins through the backend (a Wi-Fi device's hello, core/main.ts onCommanderJoin) is told what is
      // open only by reset: it is told the held dialog from what is held, under the id it rang with, and the read finds
      // it as held, so nothing changes.
      it('its screen still there, a device that joins gives it one read: told again under the same id, no new ring', async () => {
        const t = await heldPastCap()
        const read = t.reads.length
        t.watcher.reset()
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 1)
        expect(t.calls).toEqual([told, told])
        expect(t.ended()).toEqual([`[question] a1 launch read ended · cap · reads=${read}`])
        expect(vi.getTimerCount()).toBe(0)
      })

      it('many joins in a row: one read each, and no clock left running', async () => {
        const t = await heldPastCap()
        const read = t.reads.length
        for (let join = 0; join < 6; join++) {
          if (join % 2) t.watcher.reset()
          else t.watcher.clientCame()
          await t.advance(POLL_MS * 4)
          expect(t.reads).toHaveLength(read + join + 1)
          expect(vi.getTimerCount()).toBe(0)
        }
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 6)
        expect(t.calls).toEqual([told, told, told, told])
      })

      it('an approval answered from a client past its cap gets one read, so its close is seen', async () => {
        const t = launching('claude')
        t.state.screen = APPROVAL
        t.watcher.readLaunch(t.row)
        await t.advance(90 * MINUTE)
        const [asked] = t.calls.filter(([what]) => what === 'question').map(([, id]) => id)
        const read = t.reads.length
        t.state.screen = NONE
        t.watcher.noteAnswered('a1', asked)
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 1)
        expect(t.calls).toEqual([['question', asked], ['gone', asked, 'a1']])
        expect(vi.getTimerCount()).toBe(0)
      })

      it('an approval gone as its pane changed its size closes at that read\'s look', async () => {
        const t = launching('claude')
        const pane = { cols: 100, rows: 40, alternate: true }
        t.deps.capture = async (target, lines) => { t.reads.push({ at: Date.now(), target, lines }); return { text: t.state.screen ?? '', pane: { ...pane } } }
        t.state.screen = APPROVAL
        t.watcher.readLaunch(t.row)
        await t.advance(90 * MINUTE)
        const [asked] = t.calls.filter(([what]) => what === 'question').map(([, id]) => id)
        const read = t.reads.length
        t.state.screen = NONE
        pane.cols = 43
        t.watcher.clientCame()
        await t.advance(60 * MINUTE)
        expect(t.calls).toEqual([['question', asked], ['gone', asked, 'a1']])
        expect(t.reads).toHaveLength(read + 2)
        expect(vi.getTimerCount()).toBe(0)
      })

      it('two joins before its read give it one read', async () => {
        const t = await heldPastCap()
        const read = t.reads.length
        t.watcher.clientCame()
        t.watcher.clientCame()
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 1)
      })

      it('a join whose read finds no client to tell spends none and leaves no clock; the next client gives it its read', async () => {
        const t = await heldPastCap()
        const read = t.reads.length
        t.watcher.reset()
        t.state.device = false
        await t.advance(15 * MINUTE)
        expect(t.reads).toHaveLength(read)
        expect(vi.getTimerCount()).toBe(0)
        t.state.device = true
        t.watcher.clientCame()
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read + 1)
        expect(vi.getTimerCount()).toBe(0)
      })

      it('an answer past its cap reads its own pane alone', async () => {
        const t = launching('claude')
        const other = { ...t.row, agentId: 'a2', primaryRuntimeKey: 'tmux:%2' } as RegisteredSession
        const get = t.deps.getSession
        t.deps.getSession = (id) => id === 'a2' ? other : get(id)
        t.state.screen = CLAUDE_TRUST_PROMPT
        t.watcher.readLaunch(t.row)
        t.watcher.readLaunch(other)
        await t.advance(90 * MINUTE)
        const read = t.reads.length
        t.watcher.noteAnswered('a2', dialogRequestId('a2', 'trust'))
        await t.advance(60 * MINUTE)
        expect(t.reads.slice(read).map((one) => one.target)).toEqual(['a2'])
      })

      it('nothing held past its cap: a join reads nothing', async () => {
        const t = launching('codex')
        t.watcher.readLaunch(t.row)
        await t.advance(3 * 60 * MINUTE)
        const read = t.reads.length
        t.watcher.clientCame()
        t.watcher.reset()
        t.watcher.noteAnswered('a1', '')
        await t.advance(60 * MINUTE)
        expect(t.reads).toHaveLength(read)
        expect(t.calls).toEqual([])
        expect(vi.getTimerCount()).toBe(0)
      })
    })

    it('a dialog drawn late in its launch read is read slowly up to its cap, not past it', async () => {
      const t = launching('codex')
      const t0 = Date.now()
      t.watcher.readLaunch(t.row)
      await t.advance(20 * MINUTE)
      t.state.screen = CODEX_UPDATE_PROMPT
      await t.advance(2 * 60 * MINUTE)
      expect(t.calls).toEqual([['dialog', dialogRequestId('a1', 'update'), 'a1|update']])
      expect(t.reads.at(-1)!.at - t0).toBeGreaterThan(LAUNCH_READ_MS - MINUTE)
      expect(afterCap(t.reads, t0)).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a dialog held past its cap still hands over at the bind: one request id, told again to the device that joined, closed once', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(90 * MINUTE)
      t.watcher.reset()
      t.bind()
      await t.advance(POLL_MS * 3)
      t.state.screen = NONE
      await t.advance(POLL_MS * 3)
      const D = dialogRequestId('a1', 'trust')
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1']])
      t.watcher.stopAll()
    })
  })

  describe('the bind', () => {
    const D = dialogRequestId('a1', 'trust')

    it('a dialog drawn before the bind and still drawn after it rings once and closes once, under one request id', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 3)
      t.bind()
      await t.advance(POLL_MS * 4)
      t.state.screen = NONE
      await t.advance(POLL_MS * 4)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1']])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=3'])
      const read = t.reads.length
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(read)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a question told cut before the bind and read whole after it keeps its request id', async () => {
      const t = launching('codex')
      const whole = codex('request-user-input-0.178.0-60x20.txt'), lines = whole.split('\n')
      t.state.screen = lines.slice(lines.findIndex((line) => /^\s*2\. Green/.test(line))).join('\n')
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 3)
      t.bind()
      await t.advance(POLL_MS * 2)
      t.state.screen = whole
      await t.advance(POLL_MS * 3)
      const id = t.calls[0][1]
      expect(t.calls).toEqual([['dialog', id, 'a1|cut'], ['rekey', 'a1', 's1'], ['question', id]])
      t.watcher.stopAll()
    })

    it('a read that misses once after the bind keeps the request id, and closes nothing', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      for (const screen of [CLAUDE_TRUST_PROMPT, NONE, CLAUDE_TRUST_PROMPT, CLAUDE_TRUST_PROMPT]) {
        t.state.screen = screen
        await t.advance(POLL_MS)
      }
      expect(t.calls.filter(([what]) => what === 'gone')).toEqual([])
      expect(new Set(t.calls.filter(([what]) => what === 'dialog').map(([, id]) => id))).toEqual(new Set([D]))
      t.watcher.stopAll()
    })

    it('with no dialog, nothing more is launch-read after it', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      await t.advance(3 * 60 * MINUTE)
      // Two of the launch, then the attach's own window under the session.
      expect(t.reads).toHaveLength(2 + 7)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=2'])
      expect(vi.getTimerCount()).toBe(0)
    })

    it.each([['in its window', POLL_MS * 2, 2], ['in its back-off', 30_000, 7]])('a resume, read under its session id, ends at the bind %s with nothing moved', async (_when, at, launched) => {
      const t = launching('claude', { sessionId: 's1' })
      t.watcher.readLaunch(t.row)
      await t.advance(at)
      t.bind()
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(launched + 7)
      expect(t.calls).toEqual([])
      expect(t.ended()).toEqual([`[question] s1 launch read ended · bound · reads=${launched}`])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a read of the launch\'s key that finds its row bound, before its attach, hands over and reads nothing', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind('s1', false)
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(2)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1']])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=2'])
      // The attach then reads it under the session, as the dialog it rang: no second ring, and its close under its id.
      t.watcher.linger('s1', 'attach')
      await t.advance(POLL_MS * 3)
      t.state.screen = NONE
      await t.advance(POLL_MS * 3)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1']])
      t.watcher.stopAll()
    })

    it('a launch key left unread for want of a client hands over when one comes after the bind, and is not read', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.state.device = false
      await t.advance(11 * MINUTE)
      t.bind('s1', false)
      t.state.device = true
      t.watcher.clientCame()
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(2)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1']])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=2'])
    })

    it('a launch capped before its bind ends there with no second line, holding nothing to move', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(2 * 60 * MINUTE)
      t.watcher.stop('a1')
      t.bind()
      await t.advance(15_000)
      t.watcher.readLaunch(t.row)
      await t.advance(60 * MINUTE)
      expect(t.reads).toHaveLength(12 + 7)
      expect(t.calls).toEqual([['rekey', 'a1', 's1']])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · cap · reads=12'])
    })

    it('a due read whose row is bound, before its attach, hands over and reads nothing', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(30_000)
      t.bind('s1', false)
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(7)
      expect(t.calls).toEqual([['rekey', 'a1', 's1']])
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=7'])
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  // Each part of the hand-over, one test each: removed alone, its test fails (review I2).
  describe('the hand-over, part by part', () => {
    const D = dialogRequestId('a1', 'trust')
    const ids = (calls: Array<[string, string, string?]>, what: string) => calls.filter(([kind]) => kind === what).map(([, id]) => id)

    it('a dialog moved at the bind and still drawn when the first turn ends, with no client, stays open: one ring, no close', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      await t.advance(POLL_MS * 2)
      t.state.device = false
      t.watcher.start('s1')
      t.watcher.linger('s1', 'turn')
      await t.advance(POLL_MS)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1']])
      t.watcher.stopAll()
    })

    it('a miss read before the bind counts with one after it: the dialog closes on the second', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.state.screen = NONE
      await t.advance(POLL_MS)
      t.bind()
      await t.advance(POLL_MS)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1']])
      t.watcher.stopAll()
    })

    it('a dialog in its slow reads at the bind is read again under the session when a device joins', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      t.bind('s1', false)
      await t.advance(POLL_MS)
      t.watcher.reset()
      await t.advance(POLL_MS * 2)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['dialog', D, 's1|trust']])
      t.watcher.stopAll()
    })

    it('an approval answered before the bind and still drawn as the first turn ends closes then, and is not asked again', async () => {
      const t = launching('claude')
      t.state.screen = APPROVAL
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      const [asked] = ids(t.calls, 'question')
      t.watcher.noteAnswered('a1', asked)
      t.bind('s1', false)
      t.watcher.start('s1')
      t.watcher.linger('s1', 'turn')
      await t.advance(15_000)
      expect(t.calls).toEqual([['question', asked], ['rekey', 'a1', 's1'], ['gone', asked, 's1']])
      t.watcher.stopAll()
    })

    it('a question asked before the bind keeps its id by its words when its dialog moves after it', async () => {
      const t = launching('claude')
      t.state.screen = QUESTION
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      // Its words and options the same, the rest of its dialog not: another fingerprint, the same question.
      t.state.screen = QUESTION.replace('Lighter, steeped leaves.', 'Lighter, steeped green leaves.')
      t.watcher.reset()
      await t.advance(POLL_MS * 2)
      const asked = ids(t.calls, 'question')
      expect(asked).toHaveLength(2)
      expect(new Set(asked).size).toBe(1)
      t.watcher.stopAll()
    })

    // An approval keeps no id by its words, so a device's join, after the bind, asked it again under a new id: the dial
    // rang twice and the first id was never closed there (review m3). Its whole body unchanged, it is the one rung.
    it('an approval asked before the bind keeps its id when a device joins after it, and an answer to that id is to it', async () => {
      const t = launching('claude')
      t.state.screen = APPROVAL
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      t.watcher.reset()
      await t.advance(POLL_MS * 2)
      const asked = ids(t.calls, 'question')
      expect(asked).toHaveLength(2)
      expect(new Set(asked).size).toBe(1)
      expect(t.calls.filter(([what]) => what === 'gone')).toEqual([])
      const view = screenFor('claude').inspect(APPROVAL).question as QuestionView
      expect(t.watcher.heldRequestId('s1', view)).toBe(asked[0])
      // Another approval is never taken for it.
      const other = screenFor('claude').inspect(fixture('permission-claude-edit.txt')).question as QuestionView
      expect(t.watcher.heldRequestId('s1', other)).toBeUndefined()
      t.watcher.stopAll()
    })

    // What it is known by goes with it (#6172): its words and its call at a new width, and how many waited with it.
    it.each([
      ['at a new width', 'permission-width-2.1.358-100x40', 'permission-width-2.1.358-60x40', 1],
      ['fewer waiting', 'permission-subagent-count-first-2.1.358-100x40', '', 2],
    ])('an approval asked before the bind, after it drawn %s', async (_how, before, after, asked) => {
      const own = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
      const t = launching('claude')
      Object.assign(t.deps, { asking: () => '1766538000000|', openCall: () => 'toolu_1' })
      t.state.screen = own(before)
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      await t.advance(POLL_MS)
      t.state.screen = after ? own(after) : own(before).replace(/ {2,}((?:\u001b\[[0-9;]*m)*)1 of 2/, '$1')
      await t.advance(POLL_MS * 2)
      expect(new Set(ids(t.calls, 'question')).size).toBe(asked)
      expect(t.calls.filter(([what]) => what === 'rekey')).toHaveLength(1)
      t.watcher.stopAll()
    })

    it('a launch key left unread for want of a client is not read beside the session once the bind\'s attach took it over', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.state.device = false
      await t.advance(11 * MINUTE)
      t.state.device = true
      t.bind()
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1']])
      t.watcher.stopAll()
    })

    it('the moved dialog closed, the same kind drawn again under the session takes the session\'s id', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      t.state.screen = NONE
      await t.advance(POLL_MS * 2)
      t.state.screen = CLAUDE_TRUST_PROMPT
      await t.advance(POLL_MS)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1'],
        ['dialog', dialogRequestId('s1', 'trust'), 's1|trust']])
      t.watcher.stopAll()
    })

    it('the moved dialog closed by a stop, the same kind drawn again under the session takes the session\'s id', async () => {
      const t = launching('claude')
      t.state.screen = CLAUDE_TRUST_PROMPT
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      t.watcher.stop('s1')
      t.watcher.linger('s1', 'attach')
      await t.advance(POLL_MS)
      expect(t.calls).toEqual([['dialog', D, 'a1|trust'], ['rekey', 'a1', 's1'], ['gone', D, 's1'],
        ['dialog', dialogRequestId('s1', 'trust'), 's1|trust']])
      t.watcher.stopAll()
    })

    it('a read in flight under the launch key as the conversation binds rings nothing', async () => {
      const t = launching('claude')
      let land: (screen: string) => void = () => {}
      const capture = t.deps.capture
      t.deps.capture = vi.fn(() => new Promise<string | null>((resolve) => { land = resolve }))
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS)
      expect(t.deps.capture).toHaveBeenCalledOnce()
      t.deps.capture = capture
      t.bind()
      land(CLAUDE_TRUST_PROMPT)
      await t.advance(POLL_MS * 2)
      expect(t.calls).toEqual([['rekey', 'a1', 's1']])
      t.watcher.stopAll()
    })
  })

  // Once a launch, read once: what is not its row going neither ends nor starts its read again (review m1).
  describe('once a launch', () => {
    it('a Stop on a resumed pane not bound yet neither ends its launch read nor starts it again: it goes on to its cap', async () => {
      const t = launching('claude', { sessionId: 's1' })
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.watcher.stop('s1')
      t.watcher.readLaunch(t.row)
      await t.advance(3 * 60 * MINUTE)
      // The window cut at its 2nd read, then the back-off's 5 reads.
      expect(t.reads).toHaveLength(2 + 5)
      expect(t.ended()).toEqual(['[question] s1 launch read ended · cap · reads=7'])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a Stop while no client is there leaves the read to go on when one comes', async () => {
      const t = launching('claude', { sessionId: 's1' })
      t.state.device = false
      t.watcher.readLaunch(t.row)
      await t.advance(11 * MINUTE)
      t.watcher.stop('s1')
      t.state.device = true
      await t.advance(30 * MINUTE)
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.reads.length).toBeGreaterThan(0)
      expect(t.ended()).toEqual([])
      t.watcher.stopAll()
    })

    it('a bind, then an unbind, starts no launch read again for the same launch', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.bind()
      await t.advance(15_000)
      const read = t.reads.length
      t.row.sessionId = ''
      t.row.boundAt = null
      t.watcher.readLaunch(t.row)
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads).toHaveLength(read)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · bound · reads=2'])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('its agent gone, its record goes, capped or bound: no record outlives its agent', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(2 * 60 * MINUTE)
      t.watcher.agentGone('a1')
      // The same launch looked at again is read again: nothing was kept of it.
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      expect(t.reads).toHaveLength(12 + 7)
      t.bind()
      await t.advance(15_000)
      t.watcher.agentGone('a1')
      t.row.sessionId = ''
      t.row.boundAt = null
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      expect(t.reads).toHaveLength(12 + 7 + 7 + 7)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · cap · reads=12', '[question] a1 launch read ended · bound · reads=7'])
      t.watcher.stopAll()
    })
  })

  describe('a row gone, the records kept, and no client', () => {
    it('a row gone at a read ends its launch read, and its record goes', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.state.row = undefined
      await t.advance(POLL_MS * 3)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · gone · reads=2'])
      t.state.row = t.row
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      expect(t.reads).toHaveLength(2 + 7)
      t.watcher.stopAll()
    })

    it('a row gone by its due read ends it there, with no read and no timer left', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      t.state.row = undefined
      await t.advance(2 * MINUTE)
      expect(t.reads).toHaveLength(7)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · gone · reads=7'])
      expect(vi.getTimerCount()).toBe(0)
    })

    it(`past ${LAUNCHES_MAX} launches the oldest record goes: a scan's next look reads it again`, async () => {
      vi.useFakeTimers()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const rows = new Map<string, RegisteredSession>()
      const reads: string[] = []
      const watcher = new QuestionWatcher({ getSession: (id) => rows.get(id), capture: async (target) => { reads.push(target); return NONE },
        readPane: () => ({ question: null, dialog: null }), hasDevice: () => true, onQuestion: () => {} })
      for (let i = 0; i <= LAUNCHES_MAX; i++) {
        const row = { agentId: `a${i}`, sessionId: '', boundAt: null, engine: 'codex', active: true, registeredAt: 1, primaryRuntimeKey: `tmux:%${i}` } as RegisteredSession
        rows.set(row.agentId, row)
        watcher.readLaunch(row)
      }
      await vi.advanceTimersByTimeAsync(15_000)
      reads.length = 0
      watcher.readLaunch(rows.get('a1')!)
      watcher.readLaunch(rows.get('a0')!)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(reads.filter((target) => target === 'a0')).toHaveLength(7)
      expect(reads.filter((target) => target === 'a1')).toHaveLength(0)
      watcher.stopAll()
    })

    // Every launch read that ends says so, once (review n4).
    it('a launch read replaced by a new launch, or dropped past the records kept, says it ended', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(POLL_MS * 2)
      t.watcher.readLaunch({ ...t.row, registeredAt: 2 })
      expect(t.ended()).toEqual(['[question] a1 launch read ended · replaced · reads=2'])
      for (let i = 2; i <= LAUNCHES_MAX; i++) {
        t.watcher.readLaunch({ ...t.row, agentId: `a${i}`, primaryRuntimeKey: `tmux:%${i}` } as RegisteredSession)
      }
      expect(t.ended()).toEqual(['[question] a1 launch read ended · replaced · reads=2'])
      t.watcher.readLaunch({ ...t.row, agentId: 'a999', primaryRuntimeKey: 'tmux:%999' } as RegisteredSession)
      expect(t.ended()).toEqual(['[question] a1 launch read ended · replaced · reads=2', '[question] a1 launch read ended · evicted · reads=0'])
      t.watcher.stopAll()
    })

    it('with no client from its launch, no read is spent; the client that comes gets one window', async () => {
      const t = launching('codex')
      t.state.device = false
      t.watcher.readLaunch(t.row)
      await t.advance(15 * MINUTE)
      expect(t.reads).toEqual([])
      t.state.device = true
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.reads).toHaveLength(7)
      t.watcher.stopAll()
    })

    it('with no client at a due read, no read is spent and no clock runs; the client that comes gets one window, and the back-off goes on', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      t.state.device = false
      await t.advance(5 * MINUTE)
      expect(t.reads).toHaveLength(7)
      expect(vi.getTimerCount()).toBe(0)
      t.state.device = true
      t.watcher.clientCame()
      await t.advance(15_000)
      expect(t.reads).toHaveLength(14)
      await t.advance(2 * MINUTE + 10_000)
      expect(t.reads).toHaveLength(15)
      t.watcher.stopAll()
    })

    it('panes launched apart keep their own steps on the one timer', async () => {
      const t = launching('codex')
      const other = { ...t.row, agentId: 'a2', primaryRuntimeKey: 'tmux:%2' } as RegisteredSession
      const get = t.deps.getSession
      t.deps.getSession = (id) => id === 'a2' ? other : get(id)
      t.watcher.readLaunch(t.row)
      await t.advance(30_000)
      t.watcher.readLaunch(other)
      await t.advance(3 * 60 * MINUTE)
      expect(t.reads.filter((read) => read.target === 'a1')).toHaveLength(12)
      expect(t.reads.filter((read) => read.target === 'a2')).toHaveLength(12)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('stopAll leaves no timer and no launch read', async () => {
      const t = launching('codex')
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      expect(vi.getTimerCount()).toBe(1)
      t.watcher.stopAll()
      expect(vi.getTimerCount()).toBe(0)
      t.watcher.readLaunch(t.row)
      await t.advance(15_000)
      expect(t.reads).toHaveLength(14)
      t.watcher.stopAll()
    })
  })
})
