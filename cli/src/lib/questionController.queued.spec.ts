import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen } from '../engines/codex/screen.js'
import type { PaneAsk, QuestionView, QueuedReading } from '../engines/facets/screen.js'
import { stripAnsi } from '../engines/kit/questionPane.js'
import { AgentNotifications } from './agentNotifications.js'
import type { QuestionStepFailure } from './questionControl.js'
import type { RegisteredSession } from './registry.js'
import { AskQuestionController, QuestionWatcher, dialogRequestId, queuedRequestId, questionRequestId, sameTitle,
  type AskQuestionDeps, type HookQuestion, type QuestionAnswerPayload, type QuestionWatcherDeps, type QueuedQuestion } from './questionController.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

// A question an agent queues under its working line while its turn goes on (#5520): its words come from the agent's hook,
// and the pane says while it waits. One row per agent (the spec's Q1 (a)): the oldest first, the next in its place.
describe('a question queued while the turn goes on (#5520)', () => {
  const POLL_MS = 1_500
  const Q1: HookQuestion = { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] }
  const Q2: HookQuestion = { question: 'Ship it today?', options: ['Yes', 'No'] }
  const A = queuedRequestId('s1', 'c1', 0)
  const B = queuedRequestId('s1', 'c1', 1)
  const LINE: QueuedReading = { line: { key: 'S-Left' }, message: false, view: null, submitted: [], sent: [] }
  // The opened view: the question's own rows and the one the engine adds.
  const VIEW = (asked: HookQuestion, of: { k: number; n: number } | null): QueuedReading =>
    ({ line: null, message: false, view: { title: asked.question, options: [...asked.options, 'Other'], of, mainPrompt: 'S-Right' }, submitted: [], sent: [] })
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
  it.each([[1, 1], [2, 2]])('the turn before\'s question left as a queued one shows: its words drawn again are asked again only after two reads in a row without it: reads %i, told %i', async (reads, times) => {
    const t = watching()
    await t.show(ASK)
    t.watcher.noteAnswered('s1', Q)
    t.watcher.linger('s1', 'turn')
    t.watcher.start('s1')
    t.watcher.noteTurnStart('s1')
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(ASK, pane(LINE), ASK, ...Array<PaneAsk>(reads).fill(pane(LINE)), ASK)
    expect(t.calls.filter(([what, id]) => what === 'question' && id === Q)).toHaveLength(times)
    t.watcher.stopAll()
  })
  it('a cut question that stands over the queued row is told in its place, as a whole one is, and the row comes back after it', async () => {
    const t = watching()
    const cut: PaneAsk = { question: { ...drink, question: '', partial: true, rows: drink.rows.slice(1) }, dialog: null }
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), cut, cut, cut)
    const id = t.calls.at(-1)![1]
    expect(t.calls).toEqual([['question', A], ['gone', A], ['dialog', id]])
    await t.show(pane(LINE), pane(LINE), pane(LINE))
    expect(t.calls.slice(3)).toEqual([['gone', id], ['question', A]])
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
    await t.show(pane({ line: null, message: false, view: null, submitted: [Q1.question, Q2.question], sent: [] }))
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
  it.each([
    ['one question', 'queued', [Q1]],
    ['two questions', 'queued-two-in-one-call', [Q1, Q2]],
  ] as Array<[string, string, HookQuestion[]]>)('keeps the row through the countdown Codex draws on its queued line: %s', async (_name, start, asked) => {
    // Codex counts down the last 20 s of a 30 s timer on the line (`? 1 question · 20s` to `· 1s`), then draws it plain
    // again, the question still waiting. Read as no block, it closed the row 1 s into the countdown (dry run of 2026-12-17).
    const read = (name: string, size = '0.175.0-100x30'): PaneAsk => {
      const reading = screen.inspect(readFileSync(new URL(`../engines/codex/__fixtures__/async-question-${name}-${size}.txt`, import.meta.url), 'utf8'))
      return { question: reading.question, dialog: reading.dialog, queued: reading.queued }
    }
    const panes = asked.length === 1
      ? ['queued', 'queued-countdown-20s', 'queued-countdown-12s', 'queued-countdown-9s', 'queued-countdown-1s', 'queued-countdown-ended'].map((name) => read(name))
      : [read(start), read('queued-two-in-one-call-countdown'),
        ...['9s', '1s'].map((tick) => read(`queued-two-in-one-call-background-terminal-countdown-${tick}`, '0.175.0-80x24'))]
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', asked)
    await t.show(...panes)
    expect(panes.every((shown) => shown.queued?.line)).toBe(true)
    expect(t.calls).toEqual([['question', A]])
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
    ['Messages to be submitted alone', { line: null, message: false, view: null, submitted: ['x'], sent: [] }],
    ['a queued message alone', { line: null, message: true, view: null, submitted: [], sent: [] }],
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
  // The block's misses are reads in a row without it, as a question's are: what shows between two of them breaks the run.
  it.each([
    ['a stopping question', ASK, [['question', A], ['question', Q], ['gone', Q], ['question', A]]],
    ['a dialog', { question: null, dialog: 'trust' }, [['question', A], ['gone', A], ['dialog', dialogRequestId('s1', 'trust')],
      ['gone', dialogRequestId('s1', 'trust')], ['question', A]]],
    ['a question cut off at its top', { question: { ...drink, partial: true }, dialog: null }, [['question', A], ['question', A]]],
  ] as Array<[string, PaneAsk, Array<[string, string]>]>)('%s between two misses of the block keeps the queued questions', async (_name, between, calls) => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE), NONE, between, NONE, pane(LINE), pane(LINE))
    expect(t.calls).toEqual(calls)
    t.watcher.stopAll()
  })
  // They live only within their turn: a hook held past its turn's end must not stand for the next turn's question.
  it('a turn starting drops queued questions whose block never showed', async () => {
    const t = watching()
    t.watcher.linger('s1', 'turn')
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    t.watcher.start('s1')
    t.watcher.noteTurnStart('s1')
    t.watcher.noteQueuedQuestions('s1', 'c2', [Q2])
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', queuedRequestId('s1', 'c2', 0)]])
    t.watcher.stopAll()
  })
  it('a turn seen to start once its block showed keeps its queued questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.noteTurnStart('s1')
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A]])
    expect(t.watcher.queuedQuestion('s1', A)).toEqual({ requestId: A, callId: 'c1', index: 0, ...Q1 })
    t.watcher.stopAll()
  })
  // The agent sends an answer back at once between its tool calls, as a message of the person's: the daemon reads it as
  // its turn ending and the next starting, in one batch, while the agent still holds the call's other questions. Measured
  // on a real agent running a command: the first answered, the next stood in the pane with no row for over 60 s.
  it('an answer that ends the turn and starts the next keeps the call\'s others: the next comes in place, answerable', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    // The drive holds the pane; the agent takes its answer before the drive's last key.
    t.state.driving = true
    await t.show(pane(VIEW(Q2, null)))
    t.watcher.linger('s1', 'turn')
    t.watcher.start('s1')
    t.watcher.noteTurnStart('s1')
    t.watcher.queuedAnswered('s1', A)
    t.state.driving = false
    await t.show(pane(LINE), pane(LINE))
    // Said again as the turn took it over, then the next in its place.
    expect(t.calls).toEqual([['question', A], ['question', A], ['question', B]])
    expect(t.watcher.queuedQuestion('s1', B)).toEqual({ requestId: B, callId: 'c1', index: 1, ...Q2 })
    // The pane still decides: the block gone for two reads closes the row.
    await t.show(NONE, NONE)
    expect(t.calls).toEqual([['question', A], ['question', A], ['question', B], ['gone', B]])
    t.watcher.stopAll()
  })
  // The phone lets go of a question at its turn's end, told a moment before in the same batch, and the devices of the
  // person's other computer keep a queued one's place through a start only when it is said again (services/devices.ts
  // farQueued). So the turn that takes the row over says it at once, before the recaps tell that start: the oldest
  // kept, under its id (#5687).
  it.each<[string, (watcher: QuestionWatcher) => void, Array<[string, string]>]>([
    ['the one held, under its id', () => {}, [['question', A], ['question', A]]],
    ['the next in its place, the one held answered before', (watcher) => watcher.queuedAnswered('s1', A), [['question', A], ['question', B]]],
  ])('a turn that takes the row over says it again at once: %s', async (_name, before, calls) => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    before(t.watcher)
    t.watcher.linger('s1', 'turn')
    t.watcher.start('s1')
    expect(t.calls).toEqual(calls)
    expect(t.onQuestion).toHaveBeenLastCalledWith('s1', calls[1][1], expect.any(Array), { permission: false, dialog: expect.any(String), queued: true })
    // Said once: the next read is a repaint.
    await t.show(pane(LINE))
    expect(t.calls).toEqual(calls)
    t.watcher.stopAll()
  })
  // A start told while the watcher already watches: the open turn's start told again at a re-attach mid-turn, after its
  // transcript was rewritten in place or rebound (core/transcripts/attach.ts, `resumed`). The person's other computer is
  // told that start too, and its devices keep the row only when it was said again since the last, so it is said again
  // here as well.
  it('a start told again mid-turn says the row held again, under its id', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    t.watcher.start('s1')
    expect(t.calls).toEqual([['question', A], ['question', A]])
    expect(t.onQuestion).toHaveBeenLastCalledWith('s1', A, expect.any(Array), { permission: false, dialog: Q1.question, queued: true })
    // Said once: the next read is a repaint.
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['question', A]])
    t.watcher.stopAll()
  })
  it('a start told again mid-turn says nothing when no queued row is held', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(ASK)
    t.watcher.start('s1')
    expect(t.calls).toEqual([['question', Q]])
    t.watcher.stopAll()
  })
  // The funnel tells the start from its turn-start handling: a row held through the end whose questions went before it
  // (the session forgotten) is said by none, and the start goes on.
  it('a turn that takes over a row whose questions are gone says nothing and still watches', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.linger('s1', 'turn')
    t.watcher.forgetHookQuestions('s1')
    expect(() => t.watcher.start('s1')).not.toThrow()
    expect(t.calls).toEqual([['question', A]])
    await t.show(ASK)
    expect(t.calls.at(-1)).toEqual(['question', Q])
    t.watcher.stopAll()
  })
  it('a turn that ends with none starting in its batch closes the row as the batch ends, and forgets the session\'s queued questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    // The turn's end as the funnel tells it (core/turns/funnel.ts): the pane is read on for a window after it (#5326).
    t.watcher.linger('s1', 'turn')
    expect(t.calls).toEqual([['question', A]])
    await vi.advanceTimersByTimeAsync(0)
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    expect(t.watcher.queuedQuestion('s1', A)).toBeUndefined()
    // The window that reads on after the end says none of them again.
    await t.show(pane(LINE))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  // The recaps decide a turn's done notice DONE_QUIET_MS after its end, and a question still open then is the person's
  // news instead (lib/agentNotifications.ts). A row the turn's end holds must close before that, or no done is told.
  it.each([0, 700, 1_499])('a turn that ends with its queued question open, no turn after, is still told done (its end %i ms after a read)', async (offset) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const notifications = new AgentNotifications()
    const current = { agentId: 'a1', sessionId: 's1', engine: 'codex', active: true } as RegisteredSession
    let shown = pane(LINE)
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => 'pane', hasDevice: () => true,
      readPane: async () => shown, isDriving: () => false,
      onQuestion: (s, id) => { notifications.asked(s, id) },
      onQuestionGone: (s, id) => notifications.answered(s, id) })
    notifications.started('s1')
    watcher.start('s1')
    watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await vi.advanceTimersByTimeAsync(POLL_MS + offset)
    expect(notifications.asking('s1')).toBe(true)
    // Codex ends its turn and drops the question: the funnel ends the watcher's turn (linger), then the recaps hear the end.
    shown = NONE
    watcher.linger('s1', 'turn')
    notifications.ended('s1')
    const told: unknown[] = []
    notifications.decide('s1', 'All done.', false, (notification, why) => told.push(notification ? notification.kind : why))
    await vi.advanceTimersByTimeAsync(2 * POLL_MS)
    expect(told).toEqual(['done'])
    watcher.stopAll()
  })
  it('a turn that starts in a later batch finds the session\'s queued questions gone', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.linger('s1', 'turn')
    await vi.advanceTimersByTimeAsync(0)
    t.watcher.start('s1')
    t.watcher.noteTurnStart('s1')
    await t.show(pane(LINE), pane(LINE))
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  // One close a session: an end said again in the batch closes nothing more, and a session pushed out of the 64 held still
  // closes its row. Nothing is put on the clock for it: the one there is the polls', which read on for the window.
  it('holds a turn\'s end for its batch alone, and closes its row once', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await t.show(pane(LINE))
    t.watcher.linger('s1', 'turn')
    t.watcher.linger('s1', 'turn')
    for (let s = 2; s <= 65; s++) t.watcher.noteQueuedQuestions(`s${s}`, 'c1', [Q1])
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.calls).toEqual([['question', A], ['gone', A]])
    t.watcher.stopAll()
  })
  // What a turn's end holds is a queued row alone: the rest goes with the turn, and the window it reads on after the end
  // (#5326) shows none of it. A stopping question in the slot is the turn's end's to read, as any question is.
  it('a turn\'s end drops at once what the block never showed, and the queued questions behind a question that is not a queued one', async () => {
    const hookAlone = watching()
    hookAlone.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await hookAlone.show(NONE)
    hookAlone.watcher.linger('s1', 'turn')
    await hookAlone.show(pane(LINE), pane(LINE))
    expect(hookAlone.calls).toEqual([])
    hookAlone.watcher.stopAll()
    const asking = watching()
    asking.watcher.noteQueuedQuestions('s1', 'c1', [Q1])
    await asking.show(pane(LINE), ASK)
    asking.watcher.linger('s1', 'turn')
    await asking.show(pane(LINE), pane(LINE), pane(LINE))
    expect(asking.calls).toEqual([['question', A], ['question', Q], ['gone', Q]])
    asking.watcher.stopAll()
  })
  // A turn cancelled through the daemon (core/turns/cancel.ts) or its agent removed: Codex drops what it queued as its
  // turn is interrupted, and no turn takes the row over.
  it('a turn cancelled, or its agent removed, closes its queued row at once and drops its questions', async () => {
    const t = watching()
    t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
    await t.show(pane(LINE))
    t.watcher.stop('s1')
    expect(t.calls).toEqual([['question', A], ['gone', A]])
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
    await t.show(...Array<PaneAsk>(3).fill(pane({ line: null, message: true, view: null, submitted: [], sent: [] })))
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

// The drive (#5520): an answer from the dial to a queued question is typed only from the queued line with its own hint,
// and only into the view that key opened: the hint's key, the option's digit, and the footer's main-prompt key when the
// engine leaves its view open on the next question. Never Esc, never Enter. Each pane is a real capture
// (engines/codex/__fixtures__), read by the engine's own reader.
describe('the drive types only behind the queued line (#5520)', () => {
  const Q1: HookQuestion = { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] }
  const Q2: HookQuestion = { question: 'Ship it today?', options: ['Yes', 'No'] }
  const A = queuedRequestId('s1', 'c1', 0)
  const B = queuedRequestId('s1', 'c1', 1)
  const held = (requestId: string, asked: HookQuestion, index = 0): QueuedQuestion => ({ requestId, callId: 'c1', index, ...asked })
  const MAC = '0.175.0-100x30'
  const fixture = (name: string) => readFileSync(new URL(`../engines/codex/__fixtures__/async-question-${name}.txt`, import.meta.url), 'utf8')
  const readPane = (_session: RegisteredSession, capture: string): PaneAsk => {
    const reading = screen.inspect(capture)
    return { question: reading.question, dialog: reading.dialog, queued: reading.queued }
  }
  const ON_COMPUTER = { ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' }
  const STUCK = { ok: false, error: 'ANSWER_FAILED', detail: 'The question did not take the answer.' }
  const BUSY = { ok: false, error: 'ANSWER_BUSY', detail: expect.any(String) }
  const KEYS_FAILED = { ok: false, error: 'ANSWER_FAILED', detail: 'The answer could not be typed into the agent\'s terminal.' }
  const STALE = { ok: false, error: 'STALE_QUESTION', detail: 'That question is no longer open.' }
  const CODES = 'submitted|view_left_open|no_line|queued_message|no_key|view_open|not_opened|wrong_title|not_an_option|stuck|keys_failed|busy'
  const KEY = String.raw`(?:S-Left|S-Right|[1-9])`
  const LOG = new RegExp(String.raw`^\[question\] s1 queued answer · (?:${CODES}) · keys (?:none|${KEY}(?:,${KEY})*) \(req=qu_[0-9a-f]{8}\)$`)
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const WORDS = new RegExp(`(?<!\\w)(?:${[Q1, Q2].flatMap((q) => [q.question, ...q.options]).map(escaped).join('|')})(?!\\w)`)

  /** Every key any case sent, through the engine's port or straight to the terminal, and every line logged. */
  const sent: string[] = []
  const logged: string[] = []
  afterEach(() => {
    // Never Esc, never Enter: only the hint's key, the main-prompt key and one digit of the question's own options.
    expect(sent.filter((key) => !new RegExp(`^${KEY}$`).test(key))).toEqual([])
    for (const line of logged.filter((text) => text.includes(' queued answer '))) expect(line).toMatch(LOG)
    expect(logged.join('\n')).not.toMatch(WORDS)
    sent.length = 0
    logged.length = 0
  })

  interface Run {
    /** The capture the pane shows first: its name under engines/codex/__fixtures__ less `async-question-` and the version. */
    start: string
    version?: string
    /** Per pane, the pane each key leaves; a list is shown one capture each, its last kept. */
    moves?: Record<string, Record<string, string | string[]>>
    /** Panes made from a capture, by name, in place of a fixture. */
    panes?: Record<string, string>
    held?: QueuedQuestion
    /** The port's failure for a key: `refused`, nothing typed; `uncertain`, typed before the worker failed. */
    fails?: Record<string, QuestionStepFailure>
    /** Every capture waits for this. */
    gate?: Promise<void>
    deps?: Partial<AskQuestionDeps>
  }

  /** A Codex agent whose pane follows [run]'s script, and a controller answering it through its port. */
  const driving = (run: Run) => {
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.join(' ')) })
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { logged.push(args.join(' ')) })
    const session = { agentId: 'a1', sessionId: 's1', engine: 'codex', active: true } as RegisteredSession
    const keys: string[] = []
    const captures: string[] = []
    const state = { held: run.held }
    let current = run.start
    let upcoming: string[] = [run.start]
    let failure: QuestionStepFailure | undefined
    const queuedAnswered = vi.fn()
    const controller = new AskQuestionController({
      getSession: () => session,
      questionControlFor: () => ({
        // As the engine's control turns a step into keys: a press into its key, a select into its digit.
        apply: async (step) => {
          const key = step.kind === 'press' ? step.key : step.kind === 'select' ? step.row.number : step.kind
          failure = run.fails?.[key]
          if (failure === 'refused') return false
          keys.push(key)
          sent.push(key)
          const next = run.moves?.[current]?.[key]
          if (next !== undefined) upcoming = [next].flat()
          return !failure
        },
        failure: () => failure,
      }),
      readQuestion: () => null,
      readPane,
      capture: async () => {
        await run.gate
        current = upcoming.length > 1 ? upcoming.shift()! : upcoming[0]
        captures.push(current)
        return run.panes?.[current] ?? fixture(`${current}-${run.version ?? MAC}`)
      },
      sendText: async (_target, text) => { sent.push(text); return true },
      sendKey: async (_target, key) => { sent.push(key); return true },
      acquireControl: () => () => {},
      queuedQuestion: (sessionId, requestId) => sessionId === 's1' && requestId === state.held?.requestId ? state.held : undefined,
      queuedAnswered,
      wait: async () => {},
      ...run.deps,
    })
    const answer = (value: string, over: QuestionAnswerPayload = {}) => controller.answer({
      requestId: state.held?.requestId ?? A, agentId: 'a1', answers: { [state.held?.question ?? Q1.question]: value }, ...over })
    const codes = () => logged.flatMap((line) => / queued answer · (\w+) · /.exec(line)?.[1] ?? [])
    return { controller, keys, captures, state, queuedAnswered, answer, codes }
  }

  const ONE = { queued: { 'S-Left': 'opened' }, opened: { '2': 'answered' } }
  const plain = (name: string) => stripAnsi(fixture(name))

  it('one question: the hint\'s key, the option\'s digit, done when its title waits under Messages', async () => {
    // With the controller's own wait: a pane that took the answer at the first read is waited on for nothing.
    const t = driving({ start: 'queued', moves: ONE, held: held(A, Q1), deps: { wait: undefined } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.captures).toEqual(['queued', 'opened', 'answered'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
    expect(logged).toEqual([`[question] s1 queued answer · submitted · keys S-Left,2 (req=${A})`])
  })

  it('answers while Codex counts down on its queued line (`? 1 question · 12s`)', async () => {
    const t = driving({ start: 'queued-countdown-12s', held: held(A, Q1),
      moves: { 'queued-countdown-12s': { 'S-Left': 'opened-during-countdown' }, 'opened-during-countdown': { '2': 'answered-during-countdown' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.codes()).toEqual(['submitted'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
  })

  it('a reviewed answer, as the dial sends it, carries the question as it was announced', async () => {
    const t = driving({ start: 'queued', moves: ONE, held: held(A, Q1) })
    const expectedQuestions = [{ key: Q1.question, q: Q1.question, options: Q1.options, multi: false }]
    expect(await t.answer('SQLite', { expectedQuestions })).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
  })

  it.each([
    ['with no queued line', 'turn-ended', 'no_line'],
    ['behind a queued message', 'queued-message', 'queued_message'],
    ['into a view it did not open', 'opened', 'view_open'],
    ['for a key Harness cannot name', 'remapped-queued', 'no_key'],
  ])('types nothing %s', async (_name, start, code) => {
    const t = driving({ start, held: held(A, Q1) })
    expect(await t.answer('SQLite')).toEqual(ON_COMPUTER)
    expect(t.keys).toEqual([])
    expect(t.codes()).toEqual([code])
    expect(t.queuedAnswered).not.toHaveBeenCalled()
  })

  it('types nothing under a stopping question or a dialog, the queued line there or not', async () => {
    const LINE: QueuedReading = { line: { key: 'S-Left' }, message: false, view: null, submitted: [], sent: [] }
    const drink: QuestionView = { kind: 'question', question: 'Which drink?', multi: false, typeRow: null,
      rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
    for (const shown of [{ question: drink, dialog: null, queued: LINE }, { question: null, dialog: 'trust' as const, queued: LINE }]) {
      const t = driving({ start: 'queued', held: held(A, Q1), deps: { readPane: () => shown } })
      expect(await t.answer('SQLite')).toEqual(ON_COMPUTER)
      expect(t.keys).toEqual([])
    }
  })

  it('types nothing on a pane it cannot read', async () => {
    for (const deps of [{ capture: async () => null }, { readPane: () => { throw new Error('unreadable') } }, { readPane: undefined }] as Array<Partial<AskQuestionDeps>>) {
      const t = driving({ start: 'queued', held: held(A, Q1), deps })
      expect(await t.answer('SQLite')).toEqual(ON_COMPUTER)
      expect(t.keys).toEqual([])
    }
    expect(logged.length).toBe(3)
    expect(logged.every((line) => line.includes(' no_line '))).toBe(true)
  })

  it('types nothing for an id no longer held', async () => {
    const t = driving({ start: 'queued' })
    expect(await t.answer('SQLite', { requestId: A })).toEqual(STALE)
    expect(t.keys).toEqual([])
    expect(t.captures).toEqual([])
    // Nor where the watcher's queued questions are not given.
    const u = driving({ start: 'queued', held: held(A, Q1), deps: { queuedQuestion: undefined } })
    expect(await u.answer('SQLite')).toEqual(STALE)
    expect(u.captures).toEqual([])
  })

  it('an answer that is not exactly one of its own options types nothing', async () => {
    const reviewed = (options: string[], q = Q1.question) => ({ expectedQuestions: [{ key: q, q, options, multi: false }] })
    const t = driving({ start: 'queued', moves: ONE, held: held(A, Q1) })
    for (const value of ['sqlite', 'Other', 'SQLite ', '2']) expect(await t.answer(value)).toEqual(ON_COMPUTER)
    expect(await t.answer('SQLite', { answers: { [Q1.question]: 'SQLite', [Q2.question]: 'Yes' } })).toEqual(ON_COMPUTER)
    expect(await t.answer('SQLite', reviewed(['Postgres', 'SQLite']))).toEqual(ON_COMPUTER)
    expect(await t.answer('SQLite', { answers: { 'Which database?': 'SQLite' }, ...reviewed(Q1.options, 'Which database?') })).toEqual(ON_COMPUTER)
    expect(await t.answer('SQLite', { expectedQuestions: [...reviewed(Q1.options).expectedQuestions, ...reviewed(Q2.options, Q2.question).expectedQuestions] })).toEqual(ON_COMPUTER)
    // A text answer is never typed into it, though a client says it takes one.
    expect(await t.answer('SQLite', { expectedQuestions: [{ ...reviewed(Q1.options).expectedQuestions[0], canText: true }], freeTextKeys: [Q1.question] })).toEqual(ON_COMPUTER)
    expect(t.keys).toEqual([])
    expect(t.captures).toEqual([])
    expect(t.codes()).toEqual(Array(9).fill('not_an_option'))
  })

  it.each([
    ['another question\'s title', held(B, Q2, 1), 'Yes', {}],
    ['its title with other options', held(A, { question: Q1.question, options: ['Postgres', 'SQLite'] }), 'SQLite', {}],
    // Review Focus 3: a title the pane cut is another question's.
    ['its title cut', held(A, Q1), 'SQLite', { opened: plain(`opened-${MAC}`).replace(`  ${Q1.question}`, '  Which database should I…') }],
  ])('a wrong title (%s): closes the view it opened with the main-prompt key, types nothing else', async (_name, asked, value, panes) => {
    const t = driving({ start: 'queued', moves: { queued: { 'S-Left': 'opened' }, opened: { 'S-Right': 'queued' } }, held: asked, panes })
    expect(await t.answer(value)).toEqual(ON_COMPUTER)
    expect(t.keys).toEqual(['S-Left', 'S-Right'])
    expect(t.codes()).toEqual(['wrong_title'])
    expect(t.queuedAnswered).not.toHaveBeenCalled()
  })

  it('a wrong view with no main-prompt key is left as it is, and nothing more is typed', async () => {
    // `2 of 2`'s footer has `prev question`, never a main-prompt key (Review Focus 1).
    const t = driving({ start: 'queued', moves: { queued: { 'S-Left': 'opened-2-of-2' } }, held: held(A, Q1) })
    expect(await t.answer('SQLite')).toEqual(ON_COMPUTER)
    expect(t.keys).toEqual(['S-Left'])
    expect(t.codes()).toEqual(['wrong_title'])
  })

  it('a key that opens nothing within two more reads types nothing more', async () => {
    const t = driving({ start: 'queued', held: held(A, Q1) })
    expect(await t.answer('SQLite')).toEqual(ON_COMPUTER)
    expect(t.keys).toEqual(['S-Left'])
    expect(t.captures).toEqual(['queued', 'queued', 'queued', 'queued'])
    expect(t.codes()).toEqual(['not_opened'])
  })

  // A read can land before the view's repaint, as after the digit: one such read is no proof the key opened nothing.
  it('a view that shows only at the second re-read after the key is the one it opened', async () => {
    const t = driving({ start: 'queued', held: held(A, Q1), moves: { queued: { 'S-Left': ['queued', 'queued', 'opened'] }, opened: { '2': 'answered' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.captures).toEqual(['queued', 'queued', 'queued', 'opened', 'answered'])
  })

  it('no title under Messages within two more reads is STUCK', async () => {
    const t = driving({ start: 'queued', moves: { queued: { 'S-Left': 'opened' }, opened: { '2': 'opened' } }, held: held(A, Q1) })
    expect(await t.answer('SQLite')).toEqual(STUCK)
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.captures).toEqual(['queued', 'opened', 'opened', 'opened', 'opened'])
    expect(t.codes()).toEqual(['stuck'])
    expect(t.queuedAnswered).not.toHaveBeenCalled()
  })

  // Review Focus 2: moving between the questions keeps the view's count, so the person's own move is no answer.
  it('a view moved to the next question with its count kept is no answer', async () => {
    const t = driving({ start: 'queued-two-in-one-call', held: held(A, Q1),
      moves: { 'queued-two-in-one-call': { 'S-Left': 'opened-1-of-2' }, 'opened-1-of-2': { '2': 'opened-2-of-2' } } })
    expect(await t.answer('SQLite')).toEqual(STUCK)
    expect(t.keys).toEqual(['S-Left', '2'])
  })

  it('a view the person closed, the queued line back, is no answer', async () => {
    const t = driving({ start: 'queued', moves: { queued: { 'S-Left': 'opened' }, opened: { '2': 'queued' } }, held: held(A, Q1) })
    expect(await t.answer('SQLite')).toEqual(STUCK)
  })

  // The block also leaves the pane when the engine drops the answer: the turn ended or was interrupted, or the person sent
  // a message (a skip and Esc leave it the same way). A view gone is no proof the answer went in (#5520 review, M1).
  it.each([
    ['turn-ended', MAC], ['steer', MAC], ['interrupted', MAC], ['interrupted', '0.175.0-80x24'],
    ['interrupted', '0.175.0-windows-100x30'], ['interrupted', '0.174.0-windows-100x30'],
  ])('a view gone with no sign of the answer (%s, %s) is STUCK, and nothing is claimed', async (pane, version) => {
    const t = driving({ version, start: 'queued', held: held(A, Q1), moves: { queued: { 'S-Left': 'opened' }, opened: { '2': pane } } })
    expect(await t.answer('SQLite')).toEqual(STUCK)
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.captures).toEqual(['queued', 'opened', pane, pane, pane])
    expect(t.codes()).toEqual(['stuck'])
    expect(t.queuedAnswered).not.toHaveBeenCalled()
  })

  const TWO = {
    'queued-two-in-one-call': { 'S-Left': 'opened-1-of-2' },
    'opened-1-of-2': { '2': 'answered-first-view-left-on-second' },
    'answered-first-view-left-on-second': { 'S-Right': 'back-to-queued-line' },
    'back-to-queued-line': { 'S-Left': 'opened-second' },
    'opened-second': { '1': 'answered-both-in-order' },
  }

  it('two from one call while Codex counts down on its queued line (`? 2 questions · 14s`)', async () => {
    const t = driving({ start: 'queued-two-in-one-call-countdown', held: held(A, Q1),
      moves: { ...TWO, 'queued-two-in-one-call-countdown': { 'S-Left': 'opened-1-of-2-during-countdown' },
        'opened-1-of-2-during-countdown': { '2': 'answered-first-view-left-on-second' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2', 'S-Right'])
    expect(t.codes()).toEqual(['submitted'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
  })

  it.each([[MAC, true], ['0.174.0-100x30', true], ['0.175.0-windows-100x30', false]])(
    'two from one call (%s): the main-prompt key after the first, back at the queued line, the second from there', async (version, second) => {
      const t = driving({ version, start: 'queued-two-in-one-call', moves: TWO, held: held(A, Q1) })
      expect(await t.answer('SQLite')).toEqual({ ok: true })
      expect(t.keys).toEqual(['S-Left', '2', 'S-Right'])
      expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
      expect(t.codes()).toEqual(['submitted'])
      if (!second) return
      // The watcher holds the next once the drive's answer took the first.
      t.state.held = held(B, Q2, 1)
      t.keys.length = 0
      expect(await t.answer('Yes')).toEqual({ ok: true })
      expect(t.keys).toEqual(['S-Left', '1'])
      expect(t.queuedAnswered).toHaveBeenLastCalledWith('s1', B)
      expect(t.codes()).toEqual(['submitted', 'submitted'])
    })

  // 0.174.0 on Windows sent the first of two to the model at once: no title waits under Messages, the transcript shows it
  // sent (`↪ Re: <title>`), and the view, left on the other question, lost its `1 of 2`. What the main-prompt key shows
  // there was not captured: the lone queued line of that version stands for it.
  const DELIVERED = 'answered-first-delivered-view-on-second'
  const SENT = `↪ Re: ${Q1.question}\n\n  SQLite\n`
  /** Two from one call, the first answered with [after] the pane the digit leaves. */
  const delivered = (after = DELIVERED, panes: Record<string, string> = {}) => driving({ version: '0.174.0-windows-100x30',
    start: 'queued-two-in-one-call', held: held(A, Q1), panes, moves: {
      'queued-two-in-one-call': { 'S-Left': 'opened-1-of-2' },
      'opened-1-of-2': { '2': after },
      [after]: { 'S-Right': 'queued' },
    } })

  it('an answer the engine sends at once: its title shown sent, the view moved on with its count fallen', async () => {
    const t = delivered()
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2', 'S-Right'])
    expect(t.captures).toEqual(['queued-two-in-one-call', 'opened-1-of-2', DELIVERED, 'queued'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
    expect(t.codes()).toEqual(['submitted'])
  })

  it('the view moved on with its count fallen is the answer taken, with no sign of it sent', async () => {
    const moved = plain(`${DELIVERED}-0.174.0-windows-100x30`).replace(SENT, '')
    expect(moved).not.toContain('↪')
    const t = delivered('moved', { moved })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2', 'S-Right'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
  })

  // The last question sent to the model at once: the engine closes its view and only its title shown sent is left. Made
  // from the capture above, its block taken off.
  const SENT_LAST = plain(`${DELIVERED}-0.174.0-windows-100x30`).replace(/\n• Queued follow-up inputs\n[^]*$/, '\n')
  const OPENED = plain('opened-0.174.0-windows-100x30')
  /** A pane whose transcript shows [count] answers to the question sent at once, over its working line. */
  const sentTimes = (pane: string, count: number) => pane.replace(/\n(◦ Working)/, `\n${`${SENT}\n`.repeat(count)}$1`)

  it('the last answer sent at once: its title shown sent at the first read, and nothing more is pressed', async () => {
    const t = driving({ version: '0.174.0-windows-100x30', start: 'queued', held: held(A, Q1), panes: { closed: SENT_LAST },
      moves: { queued: { 'S-Left': 'opened' }, opened: { '2': 'closed' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.captures).toEqual(['queued', 'opened', 'closed'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
    expect(t.codes()).toEqual(['submitted'])
  })

  // Two calls can ask the same thing: an answer of that title sent before the digit is not this one.
  it('a title shown sent counts only once more than before the digit', async () => {
    const earlier = sentTimes(OPENED, 1)
    const t = driving({ version: '0.174.0-windows-100x30', start: 'queued', held: held(A, Q1), panes: { earlier, closed: SENT_LAST },
      moves: { queued: { 'S-Left': 'earlier' }, earlier: { '2': 'closed' } } })
    expect(await t.answer('SQLite')).toEqual(STUCK)
    expect(t.captures).toEqual(['queued', 'earlier', 'closed', 'closed', 'closed'])
    expect(t.queuedAnswered).not.toHaveBeenCalled()
    const u = driving({ version: '0.174.0-windows-100x30', start: 'queued', held: held(A, Q1),
      panes: { earlier, closed: sentTimes(SENT_LAST.replace(SENT, ''), 2) }, moves: { queued: { 'S-Left': 'earlier' }, earlier: { '2': 'closed' } } })
    expect(await u.answer('SQLite')).toEqual({ ok: true })
    expect(u.captures).toEqual(['queued', 'earlier', 'closed'])
    expect(u.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
  })

  // An earlier answer of the same title, waiting to be submitted, goes to the model while the drive reads: the transcript
  // draws it sent, as the released capture does, and it leaves the waiting ones. That move is not this answer.
  it('an earlier answer of the title moving from waiting to sent is no sign of this one', async () => {
    const WAITING = `• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ > ${Q1.question}\n\n    Postgres\n\n`
    const waiting = plain(`opened-${MAC}`).replace('• Queued follow-up inputs', `${WAITING}• Queued follow-up inputs`)
    const sentOver = (pane: string) => pane.replace(/\n(◦ Working)/, `\n↪ Re: ${Q1.question}\n\n  Postgres\n\n$1`)
    const moved = sentOver(plain(`answered-${MAC}`).replace(/• Messages to be submitted[^]*?SQLite[^\n]*\n/, ''))
    const both = sentOver(plain(`answered-${MAC}`))
    expect(screen.inspect(waiting).queued).toMatchObject({ view: { title: Q1.question }, submitted: [Q1.question], sent: [] })
    expect(screen.inspect(moved).queued).toMatchObject({ submitted: [], sent: [Q1.question] })
    expect(screen.inspect(both).queued).toMatchObject({ submitted: [Q1.question], sent: [Q1.question] })
    const t = driving({ start: 'queued', held: held(A, Q1), panes: { waiting, moved }, moves: { queued: { 'S-Left': 'waiting' }, waiting: { '2': 'moved' } } })
    expect(await t.answer('SQLite')).toEqual(STUCK)
    expect(t.queuedAnswered).not.toHaveBeenCalled()
    // This answer waiting as the earlier one went: one more of the title.
    const u = driving({ start: 'queued', held: held(A, Q1), panes: { waiting, both }, moves: { queued: { 'S-Left': 'waiting' }, waiting: { '2': 'both' } } })
    expect(await u.answer('SQLite')).toEqual({ ok: true })
    expect(u.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
  })

  it('a draft does not block', async () => {
    const t = driving({ start: 'draft-queued', held: held(A, Q1),
      moves: { 'draft-queued': { 'S-Left': 'draft-opened' }, 'draft-opened': { '2': 'draft-answered' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
  })

  it('a view left open that the main-prompt key does not close is left and logged, and the answer stands', async () => {
    const t = driving({ start: 'queued-two-in-one-call', held: held(A, Q1), moves: { ...TWO, 'answered-first-view-left-on-second': {} } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2', 'S-Right'])
    expect(t.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
    expect(t.codes()).toEqual(['view_left_open'])
  })

  it('a view left open with no main-prompt key, or one the port refuses, is left, and the answer stands', async () => {
    const left = plain(`answered-first-view-left-on-second-${MAC}`).replace('⇧→ main prompt', '⌥m main prompt')
    const t = driving({ start: 'queued-two-in-one-call', held: held(A, Q1), panes: { left },
      moves: { ...TWO, 'opened-1-of-2': { '2': 'left' } } })
    expect(await t.answer('SQLite')).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    const u = driving({ start: 'queued-two-in-one-call', held: held(A, Q1), moves: TWO, fails: { 'S-Right': 'refused' } })
    expect(await u.answer('SQLite')).toEqual({ ok: true })
    expect(u.keys).toEqual(['S-Left', '2'])
    expect(u.queuedAnswered).toHaveBeenCalledExactlyOnceWith('s1', A)
    expect(u.codes()).toEqual(['view_left_open', 'view_left_open'])
  })

  it('a key the port refuses is BUSY, one that fails is KEYS_FAILED, and nothing more is typed', async () => {
    const refused = driving({ start: 'queued', moves: ONE, held: held(A, Q1), fails: { 'S-Left': 'refused' } })
    expect(await refused.answer('SQLite')).toEqual(BUSY)
    expect(refused.keys).toEqual([])
    const digit = driving({ start: 'queued', moves: ONE, held: held(A, Q1), fails: { '2': 'uncertain' } })
    expect(await digit.answer('SQLite')).toEqual(KEYS_FAILED)
    expect(digit.keys).toEqual(['S-Left', '2'])
    const close = driving({ start: 'queued', moves: { queued: { 'S-Left': 'opened' } }, held: held(B, Q2, 1), fails: { 'S-Right': 'uncertain' } })
    expect(await close.answer('Yes')).toEqual(KEYS_FAILED)
    expect(close.keys).toEqual(['S-Left', 'S-Right'])
    expect(logged).toEqual([
      `[question] s1 queued answer · busy · keys none (req=${A})`,
      `[question] s1 queued answer · keys_failed · keys S-Left,2 (req=${A})`,
      `[question] s1 queued answer · keys_failed · keys S-Left,S-Right (req=${B})`,
    ])
    for (const t of [refused, digit, close]) expect(t.queuedAnswered).not.toHaveBeenCalled()
  })

  it('a second answer while one drives is ANSWER_BUSY', async () => {
    let open!: () => void
    const t = driving({ start: 'queued', moves: ONE, held: held(A, Q1), gate: new Promise<void>((resolve) => { open = resolve }) })
    const first = t.answer('SQLite')
    expect(await t.answer('SQLite')).toEqual({ ok: false, error: 'ANSWER_BUSY', detail: 'Another answer is already being entered for this harness.' })
    expect(t.controller.isDriving('s1')).toBe(true)
    open()
    expect(await first).toEqual({ ok: true })
    expect(t.keys).toEqual(['S-Left', '2'])
    expect(t.controller.isDriving('s1')).toBe(false)
  })
})
