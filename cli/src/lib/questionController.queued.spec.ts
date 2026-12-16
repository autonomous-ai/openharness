import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaneAsk, QuestionView, QueuedReading } from '../engines/facets/screen.js'
import type { RegisteredSession } from './registry.js'
import { QuestionWatcher, dialogRequestId, queuedRequestId, questionRequestId, sameTitle, type HookQuestion, type QuestionWatcherDeps } from './questionController.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

// A question an agent queues under its working line while its turn goes on (#5520): its words come from the agent's hook,
// and the pane says while it waits. One row per agent (the spec's Q1 (a)): the oldest first, the next in its place.
describe('a question queued while the turn goes on (#5520)', () => {
  const POLL_MS = 1_500
  const Q1: HookQuestion = { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] }
  const Q2: HookQuestion = { question: 'Ship it today?', options: ['Yes', 'No'] }
  const A = queuedRequestId('s1', 'c1', 0)
  const B = queuedRequestId('s1', 'c1', 1)
  const LINE: QueuedReading = { line: { key: 'S-Left' }, message: false, view: null, submitted: [] }
  // The opened view: the question's own rows and the one the engine adds.
  const VIEW = (asked: HookQuestion, of: { k: number; n: number } | null): QueuedReading =>
    ({ line: null, message: false, view: { title: asked.question, options: [...asked.options, 'Other'], of, mainPrompt: 'S-Right' }, submitted: [] })
  const pane = (queued?: QueuedReading): PaneAsk => ({ question: null, dialog: null, ...(queued ? { queued } : {}) })
  const NONE = pane()
  const drink: QuestionView = { kind: 'question', question: 'Which drink?', multi: false, typeRow: null,
    rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
  const ASK: PaneAsk = { question: drink, dialog: null }
  const Q = questionRequestId('s1', drink)

  // A watcher on s1 whose every read finds the pane `show` set last (null: the pane could not be read); every call it
  // makes, in order.
  const watching = () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const current = { agentId: 'a1', sessionId: 's1', engine: 'codex', active: true } as RegisteredSession
    const calls: Array<[string, string]> = []
    let shown: PaneAsk | null = NONE
    const state = { driving: false }
    const onQuestion = vi.fn<QuestionWatcherDeps['onQuestion']>((_s, requestId) => { calls.push(['question', requestId]) })
    const onDialog = vi.fn((_s: string, requestId: string) => { calls.push(['dialog', requestId]) })
    const onQuestionGone = vi.fn((_s: string, requestId: string) => { calls.push(['gone', requestId]) })
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => shown && 'pane', hasDevice: () => true,
      readPane: async () => shown!, isDriving: () => state.driving, onQuestion, onDialog, onQuestionGone })
    watcher.start('s1')
    const show = async (...panes: Array<PaneAsk | null>) => {
      for (const next of panes) { shown = next; await vi.advanceTimersByTimeAsync(POLL_MS) }
    }
    return { watcher, calls, onQuestion, onQuestionGone, log, state, show }
  }

  it('names a queued question by its session, its call and its place in the call', () => {
    expect(A).toMatch(/^qu_[0-9a-f]{8}$/)
    expect(queuedRequestId('s1', 'c1', 0)).toBe(A)
    expect(new Set([A, B, queuedRequestId('s1', 'c2', 0), queuedRequestId('s2', 'c1', 0)]).size).toBe(4)
  })
  it('a title matches only whole: its spacing aside, never cut or a start of it', () => {
    expect(sameTitle('Which  database\nshould I use? ', Q1.question)).toBe(true)
    expect(sameTitle('Which database should I…', Q1.question)).toBe(false)
    expect(sameTitle('Which database should I', Q1.question)).toBe(false)
    expect(sameTitle(Q1.question, 'Which database should I')).toBe(false)
    expect(sameTitle('which database should i use?', Q1.question)).toBe(false)
  })
  it('announces nothing on the hook alone, nor on the block alone', async () => {
    const hookAlone = watching()
    hookAlone.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await hookAlone.show(NONE, NONE, NONE)
    expect(hookAlone.onQuestion).not.toHaveBeenCalled()
    hookAlone.watcher.stopAll()
    const blockAlone = watching()
    await blockAlone.show(pane(LINE), pane(LINE), pane(LINE))
    expect(blockAlone.onQuestion).not.toHaveBeenCalled()
    blockAlone.watcher.stopAll()
  })
  it('announces the oldest once the block shows, flagged queued, with only its own options', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE), pane(LINE), pane(LINE))
    expect(t.onQuestion).toHaveBeenCalledExactlyOnceWith('s1', A,
      [{ key: Q1.question, q: Q1.question, options: Q1.options, multi: false }], { permission: false, dialog: Q1.question, queued: true })
    expect(t.onQuestion.mock.calls[0][2][0]).not.toHaveProperty('canText')
    t.watcher.stopAll()
  })
  it('the same call posted twice adds its questions once', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.queuedAnswered('s1', A)
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    await t.show(pane(LINE), pane(LINE))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it('the next comes in place after the drive\'s answer', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    t.watcher.queuedAnswered('s1', A)
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', B]])
    t.watcher.stopAll()
  })
  it('the last one answered by the drive closes at once', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.queuedAnswered('s1', A)
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it('answered on the computer: its title under Messages drops it, the next in place', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE), pane({ ...LINE, submitted: [Q1.question] }))
    expect(t.calls).toEqual([['question', A], ['question', B]])
    // The last one's title under Messages closes the row at once, as after the drive (plan Q3).
    await t.show(pane({ line: null, message: false, view: null, submitted: [Q1.question, Q2.question] }))
    expect(t.calls).toEqual([['question', A], ['question', B], ['gone', B]])
    t.watcher.stopAll()
  })
  it('a title the drive answered, still under Messages, drops no other question of that title', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    t.watcher.noteQueuedQuestions('s1', 'c2', [Q1])
    await t.show(pane(LINE))
    t.watcher.queuedAnswered('s1', A)
    await t.show(pane({ ...LINE, submitted: [Q1.question] }), pane({ ...LINE, submitted: [Q1.question] }))
    expect(t.calls).toEqual([['question', A], ['question', queuedRequestId('s1', 'c2', 0)]])
    t.watcher.stopAll()
  })
  it('skipped in the opened view: its count falls and its title leaves', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(VIEW(Q1, { k: 1, n: 2 })), pane(VIEW(Q2, null)))
    expect(t.calls).toEqual([['question', A], ['question', B]])
    t.watcher.stopAll()
  })
  it('answered in the opened view: its title under Messages drops it once, though it left the view too', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    t.watcher.noteQueuedQuestions('s1', 'c2', [Q1])
    await t.show(pane(VIEW(Q1, { k: 1, n: 3 })), pane({ ...VIEW(Q2, { k: 1, n: 2 }), submitted: [Q1.question] }))
    expect(t.calls).toEqual([['question', A], ['question', B]])
    t.watcher.queuedAnswered('s1', B)
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', B], ['question', queuedRequestId('s1', 'c2', 0)]])
    t.watcher.stopAll()
  })
  it('the person\'s own navigation drops nothing', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(VIEW(Q1, { k: 1, n: 2 })), pane(VIEW(Q2, { k: 2, n: 2 })), pane(VIEW(Q1, { k: 1, n: 2 })))
    expect(t.calls).toEqual([['question', A]])
    t.watcher.stopAll()
  })
  it('two misses of the block close it, and the session\'s queued questions go', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE), NONE)
    expect(t.calls).toEqual([['question', A]])
    await t.show(NONE, pane(LINE), pane(LINE))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it('a one-tick flicker closes nothing and says it again under its id', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), NONE, pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', A]])
    t.watcher.stopAll()
  })
  it('a pane that could not be read breaks a run of misses', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), NONE, null, NONE)
    expect(t.calls).toEqual([['question', A]])
    await t.show(NONE)
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it.each([
    ['Messages to be submitted alone', { line: null, message: false, view: null, submitted: ['x'] }],
    ['a queued message alone', { line: null, message: true, view: null, submitted: [] }],
  ] as Array<[string, QueuedReading]>)('%s is no block', async (_name, reading) => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), pane(reading))
    expect(t.calls).toEqual([['question', A]])
    await t.show(pane(reading))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it('a stopping question takes the slot, and the queued one comes back as a new row after it went', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), ASK, pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', Q]])
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', Q], ['gone', Q]])
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', Q], ['gone', Q], ['question', A]])
    t.watcher.stopAll()
  })
  // The stopping question is said again under its own id after the repaint, as after any one-tick miss.
  it('a one-tick repaint of a stopping question closes nothing, and keeps the queued questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(ASK, pane(LINE), ASK)
    expect(t.calls).toEqual([['question', Q], ['question', Q]])
    await t.show(pane(LINE), pane(LINE), pane(LINE))
    expect(t.calls).toEqual([['question', Q], ['question', Q], ['gone', Q], ['question', A]])
    expect(t.watcher.queuedQuestion('s1', A)).toEqual({ requestId: A, callId: 'c1', index: 0, ...Q1 })
    t.watcher.stopAll()
  })
  it('a dialog takes the slot', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), { question: null, dialog: 'trust' }, pane(LINE), pane(LINE), pane(LINE))
    const D = dialogRequestId('s1', 'trust')
    expect(t.calls).toEqual([['question', A], ['gone', A], ['dialog', D], ['gone', D], ['question', A]])
    t.watcher.stopAll()
  })
  it('stop closes it and forgets the session\'s queued questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.stop('s1')
    t.watcher.start('s1')
    await t.show(pane(LINE), pane(LINE))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  it('a device joining has it said again under the same id', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.reset()
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', A]])
    t.watcher.stopAll()
  })
  it('holds 16 a session and 64 sessions, and logs a drop with no words', async () => {
    const t = watching()
    const asked = (n: number): HookQuestion => ({ question: `Question ${n}?`, options: ['Yes', 'No'] })
    // Four calls of four, then a fifth of one: the seventeenth question.
    for (let c = 1; c <= 5; c++) t.watcher.noteQueuedQuestions('s1', `c${c}`, c < 5 ? [1, 2, 3, 4].map((i) => asked((c - 1) * 4 + i)) : [asked(17)])
    const held = Array.from({ length: 16 }, (_, n) => queuedRequestId('s1', `c${Math.floor(n / 4) + 1}`, n % 4))
    for (const id of held) {
      await t.show(pane(LINE))
      expect(t.calls.at(-1)).toEqual(['question', id])
      t.watcher.queuedAnswered('s1', id)
    }
    await t.show(pane(LINE), pane(LINE))
    expect(t.calls.at(-1)).toEqual(['gone', held[15]])
    expect(t.calls.filter(([kind]) => kind === 'question')).toHaveLength(16)
    expect(t.calls.flat()).not.toContain(queuedRequestId('s1', 'c5', 0))
    expect(t.log).toHaveBeenCalledWith('[question] s1 queued question dropped · 16 held')
    expect(t.log.mock.calls.flat().join('\n')).not.toMatch(/Question \d/)
    t.watcher.stopAll()

    const u = watching()
    u.watcher.start('s2')
    for (let s = 1; s <= 65; s++) u.watcher.noteQueuedQuestions(`s${s}`, 'c1', [Q1])
    await u.show(pane(LINE))
    // s1, the oldest, went with the 65th session; s2 is kept.
    expect(u.onQuestion.mock.calls.map(([sessionId, requestId]) => [sessionId, requestId])).toEqual([['s2', queuedRequestId('s2', 'c1', 0)]])
    u.watcher.stopAll()
  })
  it('names the held question only while it is held', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    expect(t.watcher.queuedQuestion('s1', A)).toBeUndefined()
    await t.show(pane(LINE))
    expect(t.watcher.queuedQuestion('s1', A)).toEqual({ requestId: A, callId: 'c1', index: 0, ...Q1 })
    expect(t.watcher.queuedQuestion('s1', B)).toBeUndefined()
    expect(t.watcher.queuedQuestion('s2', A)).toBeUndefined()
    t.watcher.queuedAnswered('s1', A)
    expect(t.watcher.queuedQuestion('s1', A)).toBeUndefined()
    t.watcher.stopAll()
  })
  it('an answer to a question not held, or of a session with none, changes nothing', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.queuedAnswered('s1', B)
    t.watcher.queuedAnswered('s2', A)
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A]])
    expect(t.watcher.queuedQuestion('s1', A)).toEqual({ requestId: A, callId: 'c1', index: 0, ...Q1 })
    t.watcher.stopAll()
  })
  it('a hook during a drive only appends, and the oldest still goes first', async () => {
    const t = watching()
    t.state.driving = true
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    t.watcher.noteQueuedQuestions('s1', 'c2', [Q2])
    await t.show(pane(LINE))
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.state.driving = false
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A]])
    t.watcher.stopAll()
  })
  it('an old Codex: hooks installed, a pane with only a queued message, announces nothing', async () => {
    const t = watching()
    await t.show(...Array<PaneAsk>(3).fill(pane({ line: null, message: true, view: null, submitted: [] })))
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
  it('the session\'s end drops its queued questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    t.watcher.forgetHookQuestions('s1')
    await t.show(pane(LINE), pane(LINE))
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
  // The core and the watcher stay generic: the engine's reader reads its pane, its hook names its tool (spec, Anti-goals).
  it('names no engine\'s tool, hint text or key glyph in the core\'s question code', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
    const files = { questionController: read('./questionController.ts'), questions: read('../core/questions.ts'), hookServer: read('../hookServer.ts') }
    for (const text of Object.values(files)) {
      for (const word of ['request_user_input', 'Queued follow-up', 'Messages to be submitted', 'main prompt', '⇧', 'shift+']) expect(text).not.toContain(word)
      // The hint as drawn, `<key> to answer`, or a pattern of it; prose such as "none to answer" is not one.
      expect(text).not.toMatch(/(?:[^\w\s] |[`'"/])to answer/u)
    }
    const codex = files.hookServer.split('\n').filter((line) => line.includes('\'codex\''))
    expect(codex).toHaveLength(1)
    expect(codex[0]).toContain('body.engine === \'codex\'')
  })
})
