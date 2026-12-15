import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screenFor } from '../engines/screens.js'
import type { PaneAsk, PaneView, QuestionView } from '../engines/facets/screen.js'
import type { RegisteredSession } from './registry.js'
import { AskQuestionController, QuestionWatcher, dialogRequestId, joinHookQuestion, partitionLabels, partitionTexts, questionRequestId, type AskQuestionDeps } from './questionController.js'

const capture = readFileSync(new URL('./__fixtures__/permission-claude.txt', import.meta.url), 'utf8')
const view = screenFor('claude').inspect(capture).question
const row = () => ({ agentId: 'agent', sessionId: 'session', engine: 'claude', active: true }) as RegisteredSession
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('asynchronous question evidence', () => {
  it('binds native control before capture and snapshots the reviewed answer', async () => {
    const current = row(), release = vi.fn(), apply = vi.fn(async () => true), questionControlFor = vi.fn(() => ({ apply }))
    const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
    const question = { kind: 'question' as const, question: 'Drink?', multi: false, typeRow: null,
      rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
    const payload = { agentId: 'agent', answers: { 'Drink?': 'Coffee' }, expectedQuestions: [{ key: 'Drink?', q: 'Drink?', options: ['Tea', 'Coffee'], multi: false }] }
    const readQuestion = vi.fn(async (): Promise<PaneView> => question).mockResolvedValueOnce(question).mockResolvedValueOnce(null)
    const controller = new AskQuestionController({ getSession: () => current, questionControlFor, readQuestion, sendKey, sendText,
      acquireControl: () => release, capture: async () => {
        expect(questionControlFor).toHaveBeenCalledOnce()
        payload.answers['Drink?'] = 'Tea'; payload.expectedQuestions[0].options = ['changed']
        return capture
      } })
    expect(await controller.answer(payload)).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledWith({ kind: 'select', row: question.rows[1], enterSubmits: undefined })
    expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it('does not use the local writer after the bound native driver fails', async () => {
    const current = row(), sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true), release = vi.fn()
    const controller = new AskQuestionController({ getSession: () => current, capture: async () => capture,
      readQuestion: async () => view, sendKey, sendText, acquireControl: () => release,
      questionControlFor: () => ({ apply: async () => { throw new Error('worker went away') } }) })
    if (!view || view.kind !== 'question') throw new Error('missing recorded fixture')
    expect(await controller.answer({ agentId: 'agent', answers: { [view.question]: view.rows[0].label } })).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it('releases its lease and types nothing when the control port cannot be bound', async () => {
    const current = row(), sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true), release = vi.fn()
    let bind: () => undefined = () => { throw new Error('no control port') }
    const controller = new AskQuestionController({ getSession: () => current, capture: async () => capture,
      readQuestion: async () => view, sendKey, sendText, acquireControl: () => release, questionControlFor: () => bind() })
    if (!view || view.kind !== 'question') throw new Error('missing recorded fixture')
    const answer = { agentId: 'agent', answers: { [view.question]: view.rows[0].label } }
    expect(await controller.answer(answer)).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
    // Nothing is left marked as driving this terminal: the next answer is entered, not refused as busy.
    bind = () => undefined
    expect(await controller.answer(answer)).not.toMatchObject({ error: 'ANSWER_BUSY' })
    expect(release).toHaveBeenCalledTimes(2)
  })

  describe('a native step that failed', () => {
    const question = { kind: 'question' as const, question: 'Drink?', multi: false, typeRow: null,
      rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
    const answer = { agentId: 'agent', answers: { 'Drink?': 'Coffee' } }
    const run = async (failure: 'refused' | 'uncertain' | undefined, views: PaneView[], applies = [false]) => {
      const current = row(), release = vi.fn(), sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
      const apply = vi.fn(async () => false)
      for (const value of applies) apply.mockResolvedValueOnce(value)
      const readQuestion = vi.fn(async (): Promise<PaneView> => views.at(-1)!)
      for (const view of views) readQuestion.mockResolvedValueOnce(view)
      const controller = new AskQuestionController({ getSession: () => current, capture: async () => capture, readQuestion, sendKey, sendText,
        acquireControl: () => release, wait: async () => {}, questionControlFor: () => ({ apply, failure: () => failure }) })
      const result = await controller.answer(answer)
      expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
      expect(release).toHaveBeenCalledOnce()
      return { result, apply }
    }

    it('says busy, with nothing typed, when the step was refused before any write', async () => {
      expect((await run('refused', [question])).result).toEqual({ ok: false, error: 'ANSWER_BUSY', detail: expect.stringContaining('Nothing was typed') })
    })

    it('reports the answer taken when a step that wrote failed and the dialog then closed', async () => {
      // Found by the chaos run: the worker was killed after the last key, and the answer was reported failed.
      const { result, apply } = await run('uncertain', [question, null])
      expect(result).toEqual({ ok: true })
      expect(apply).toHaveBeenCalledOnce()
    })

    it('types nothing more, and reports it stuck, when a step that wrote failed and the dialog stayed', async () => {
      const { result, apply } = await run('uncertain', [question])
      expect(result).toMatchObject({ ok: false, error: 'ANSWER_FAILED', detail: 'The question did not take the answer.' })
      expect(apply).toHaveBeenCalledOnce()
    })

    it('keeps the old failure when the port does not say why', async () => {
      expect((await run(undefined, [question])).result).toMatchObject({ ok: false, error: 'ANSWER_FAILED', detail: expect.stringContaining('could not be typed') })
    })

    it('checks the pane once after an uncertain submit of the review: gone is submitted, still there is not', async () => {
      const review: PaneView = { kind: 'review', submitRow: '1' }
      expect((await run('uncertain', [question, review, null], [true, false])).result).toEqual({ ok: true })
      const stayed = await run('uncertain', [question, review, review], [true, false])
      expect(stayed.result).toMatchObject({ ok: false, error: 'ANSWER_FAILED', detail: 'The answers could not be submitted.' })
      expect(stayed.apply).toHaveBeenCalledTimes(2)
      expect((await run('refused', [question, review], [true, false])).result).toMatchObject({ error: 'ANSWER_BUSY' })
      expect((await run(undefined, [question, review], [true, false])).result).toMatchObject({ detail: 'The answers could not be submitted.' })
    })
  })

  describe('a multi-choice answer joined with ", "', () => {
    // The labels of the rows the answer toggled, from an unreviewed answer string.
    const toggled = async (labels: string[], answer: string) => {
      const question = { kind: 'question' as const, question: 'Pick?', multi: true, typeRow: null,
        rows: labels.map((label, i) => ({ number: String(i + 1), label, checked: false })) }
      const apply = vi.fn(async (_step: { kind: string, rows?: { label: string }[] }) => true)
      const readQuestion = vi.fn(async (): Promise<PaneView> => null).mockResolvedValueOnce(question)
      const controller = new AskQuestionController({ getSession: () => row(), capture: async () => capture, readQuestion,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => ({ apply }) })
      expect(await controller.answer({ agentId: 'agent', answers: { 'Pick?': answer } })).toEqual({ ok: true })
      expect(apply).toHaveBeenCalledOnce()
      return apply.mock.calls[0][0].rows?.map(row => row.label)
    }

    it('keeps an option whose label holds a comma whole', async () => {
      expect(await toggled(['Yes, continue', 'No', 'Maybe'], 'Yes, continue, Maybe')).toEqual(['Yes, continue', 'Maybe'])
      expect(await toggled(['Yes, continue', 'No', 'Maybe'], 'Yes, continue')).toEqual(['Yes, continue'])
      // Cut on every comma, "Yes" reads as the first option it starts.
      expect(await toggled(['Yes, continue', 'Yes, stop', 'Maybe'], 'Yes, stop, Maybe')).toEqual(['Yes, stop', 'Maybe'])
    })

    it('reads the answer as labels that spell all of it, where taking the longest label first would not', async () => {
      expect(await toggled(['A, B', 'A', 'B, C'], 'A, B, C')).toEqual(['A', 'B, C'])
    })

    it('takes the reading with the fewest options when several spell it', async () => {
      expect(await toggled(['A', 'B', 'A, B'], 'A, B')).toEqual(['A, B'])
    })

    it('passes over a blank piece, as the loose reading always did', async () => {
      expect(await toggled(['Yes, continue', 'Yes, stop', 'Maybe'], 'Yes, stop, Maybe, ')).toEqual(['Yes, stop', 'Maybe'])
      expect(await toggled(['Yes, continue', 'Yes, stop', 'Maybe'], ', Yes, stop,, Maybe')).toEqual(['Yes, stop', 'Maybe'])
    })

    it('matches each piece loosely, as before, when no labels spell the answer', async () => {
      expect(await toggled(['Tea', 'Coffee', 'Milk'], 'tea, coff')).toEqual(['Tea', 'Coffee'])
    })

    it('reads each piece trimmed, as before, so a full stop before a space still matches', async () => {
      // norm drops a trailing full stop before it trims: " No. " reads "no." unless the piece is trimmed first.
      expect(await toggled(['Tea', 'Coffee', 'No'], 'tea, coff, No. ')).toEqual(['Tea', 'Coffee', 'No'])
      expect(await toggled(['Yes, continue', 'Yes, stop', 'No'], 'Yes, stop, No. ')).toEqual(['Yes, stop', 'No'])
    })

    it('refuses an answer longer than any dialog asks for, before anything reaches the terminal', async () => {
      const apply = vi.fn(async () => true), capture = vi.fn(async () => '')
      const controller = new AskQuestionController({ getSession: () => row(), capture, readQuestion: async () => null,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => ({ apply }) })
      const tooLong = { ok: false, error: 'ANSWER_FAILED', detail: 'The answer is too long. Answer it in the terminal.' }
      expect(await controller.answer({ agentId: 'agent', answers: { 'Pick?': 'A, '.repeat(2731) } })).toEqual(tooLong)
      const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`Q${i}?`, 'A']))
      expect(await controller.answer({ agentId: 'agent', answers: many })).toEqual(tooLong)
      expect(capture).not.toHaveBeenCalled()
      expect(apply).not.toHaveBeenCalled()
    })

    it('refuses an answer that is not text, before anything reaches the terminal', async () => {
      const apply = vi.fn(async () => true), capture = vi.fn(async () => '')
      const controller = new AskQuestionController({ getSession: () => row(), capture, readQuestion: async () => null,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => ({ apply }) })
      const notText = { ok: false, error: 'ANSWER_FAILED', detail: 'The answer named no agent or carried no choice.' }
      for (const value of [5, null, ['A'], { label: 'A' }]) {
        expect(await controller.answer({ agentId: 'agent', answers: { 'Pick?': 'A', 'Size?': value as never } })).toEqual(notText)
      }
      expect(capture).not.toHaveBeenCalled()
      expect(apply).not.toHaveBeenCalled()
    })

    it('reads an answer of 4096 bytes of labels whole', async () => {
      const answer = `A${', A'.repeat(1365)}`
      expect(Buffer.byteLength(answer, 'utf8')).toBe(4096)
      expect(await toggled(['A'], answer)).toHaveLength(1366)
    })

    it('reads a long answer in time that grows with its length', () => {
      // The answer is outside text and the core reads it in line: trying every run of pieces as a label held the
      // core 12 s on this 3 KB answer, its time growing with the cube of the pieces (2026-11-18).
      const rows = ['Yes, continue', 'No', 'A'].map((label, i) => ({ number: String(i + 1), label, checked: false }))
      const ms = (answer: string) => { const start = performance.now(); partitionLabels(rows, answer); return performance.now() - start }
      expect(ms(Array(1000).fill('x').join(', '))).toBeLessThan(50)
      expect(ms(Array(1000).fill('A').join(', '))).toBeLessThan(50)
      expect(partitionLabels(rows, Array(1000).fill('A').join(', '))).toHaveLength(1000)
    })

    it('reads a long answer in work that grows with its length times the labels\' length, however many commas they hold', () => {
      // A label on screen may hold many commas: trying every run of pieces up to the label with the most held the core
      // 16 s on a 4 KB answer against a label of 2,000 commas, its work growing with the square of them (2026-11-18).
      const texts = [`${'a,'.repeat(300)}b`, 'x'], answer = `${'a,'.repeat(2047)}a`
      let keyed = 0
      partitionTexts(texts, answer, (text) => { keyed += text.length; return text.trim() })
      expect(keyed).toBeLessThanOrEqual(answer.length * texts.reduce((sum, text) => sum + text.length, 0))
    })
  })

  it('keeps a previously announced question while the screen reader is unavailable', async () => {
    vi.useFakeTimers()
    const current = row(), onQuestion = vi.fn(), onQuestionGone = vi.fn()
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: view, dialog: null }))
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => capture,
      hasDevice: () => true, readPane, onQuestion, onQuestionGone })
    watcher.start(current.sessionId)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(onQuestion).toHaveBeenCalledOnce()
    readPane.mockRejectedValue(new Error('worker unavailable'))
    await vi.advanceTimersByTimeAsync(6_000)
    expect(onQuestionGone).not.toHaveBeenCalled()
    readPane.mockResolvedValue({ question: null, dialog: null })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it.each(['replace', 'stop'] as const)('holds one pending interpretation and discards it after %s', async change => {
    vi.useFakeTimers()
    const current = row(), pending = deferred<PaneAsk>(), onQuestion = vi.fn()
    const readPane = vi.fn(() => pending.promise)
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => capture,
      hasDevice: () => true, readPane, onQuestion })
    watcher.start(current.sessionId)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(readPane).toHaveBeenCalledOnce()
    if (change === 'stop') watcher.stop(current.sessionId)
    else current.sessionId = 'replacement'
    pending.resolve({ question: view, dialog: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestion).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it.each(['unavailable', 'rebound', 'capture-rebound'] as const)('types no answer after %s and releases its input lease', async change => {
    const current = row(), release = vi.fn(), sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
    const controller = new AskQuestionController({ questionControlFor: () => undefined, getSession: () => current,
      capture: async () => { if (change === 'capture-rebound') current.sessionId = 'replacement'; return capture },
      sendKey, sendText, acquireControl: () => release,
      readQuestion: async () => {
        if (change === 'unavailable') throw new Error('worker failed')
        current.sessionId = 'replacement'
        return view
      } })
    const result = await controller.answer({ agentId: 'agent', answers: { 'question': 'No' } })
    expect(result).toMatchObject({ ok: false, error: change === 'unavailable' ? 'ANSWER_FAILED' : 'STALE_QUESTION' })
    expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })
})

describe('a hook said a dialog is coming', () => {
  const POLL_MS = 1_500
  // The watcher polls one session; `pane` is what each read finds there, and `device` whether anyone listens.
  const watching = (pane: PaneView) => {
    vi.useFakeTimers()
    const current = row(), onQuestion = vi.fn(), onQuestionGone = vi.fn(), onClear = vi.fn()
    const state = { device: true }
    const capture = vi.fn(async (): Promise<string | null> => 'pane')
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: pane, dialog: null }))
    const watcher = new QuestionWatcher({ getSession: () => current, capture, hasDevice: () => state.device,
      readPane, onQuestion, onQuestionGone, onClear })
    watcher.start(current.sessionId)
    return { watcher, capture, readPane, onQuestion, onQuestionGone, onClear, state, id: current.sessionId }
  }

  it('told a dialog is coming, reads nothing until the next poll', async () => {
    const { watcher, capture, id } = watching(view)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(0)
    expect(capture).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it('two polls in a row with no dialog since it was told say the pane is clear, once', async () => {
    const { watcher, onClear, id } = watching(null)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(POLL_MS); expect(onClear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS); expect(onClear).toHaveBeenCalledExactlyOnceWith(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 4); expect(onClear).toHaveBeenCalledTimes(1)
    watcher.stopAll()
  })
  it('a dialog read since ends the count: its close is a question\'s close, and nothing is called clear', async () => {
    const { watcher, readPane, onQuestion, onQuestionGone, onClear, id } = watching(view)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    readPane.mockResolvedValue({ question: null, dialog: null })
    await vi.advanceTimersByTimeAsync(POLL_MS * 6)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(onClear).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it.each(['a capture that fails', 'a read that fails', 'a paused poll'] as const)('%s is no read', async (kind) => {
    const { watcher, capture, readPane, onClear, state, id } = watching(null)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    // A failed capture or read breaks the run; a paused poll reads nothing, so it neither counts nor breaks it.
    if (kind === 'a capture that fails') capture.mockResolvedValueOnce(null)
    if (kind === 'a read that fails') readPane.mockRejectedValueOnce(new Error('worker unavailable'))
    if (kind === 'a paused poll') state.device = false
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onClear).not.toHaveBeenCalled()
    state.device = true
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onClear).toHaveBeenCalledExactlyOnceWith(id)
    watcher.stopAll()
  })
  it('not told: polls with no dialog call nothing, as today', async () => {
    const { watcher, onQuestionGone, onClear } = watching(null)
    await vi.advanceTimersByTimeAsync(POLL_MS * 6)
    expect(onClear).not.toHaveBeenCalled()
    expect(onQuestionGone).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it.each(['stop', 'stopAll', 'never watched'] as const)('%s forgets what was told', async (kind) => {
    const { watcher, onClear, id } = watching(null)
    if (kind === 'never watched') watcher.stop(id)
    watcher.awaitDialog(id)
    if (kind === 'stop') watcher.stop(id)
    if (kind === 'stopAll') watcher.stopAll()
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(onClear).not.toHaveBeenCalled()
    watcher.stopAll()
  })
})

// Claude Code's account dialog, a trust or sign-in screen, Codex's update or model prompt: the engine waits on the person,
// who answers in its terminal. Said on the question path as a code, and closed as a question is (#5479).
describe('a dialog that waits on the person (#5479)', () => {
  const POLL_MS = 1_500
  const D = dialogRequestId('s1', 'account')
  const DIALOG: PaneAsk = { question: null, dialog: 'account' }
  const NONE: PaneAsk = { question: null, dialog: null }
  const drink: QuestionView = { kind: 'question', question: 'Which drink?', multi: false, typeRow: null,
    rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
  const Q = questionRequestId('s1', drink)
  // A watcher whose reads find `panes` in turn, then the last one again; every call it makes, in order.
  const watching = (...panes: PaneAsk[]) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const current = { ...row(), sessionId: 's1' } as RegisteredSession
    const calls: Array<[string, string, string?]> = []
    const readPane = vi.fn(async (): Promise<PaneAsk> => panes.at(-1)!)
    for (const pane of panes) readPane.mockResolvedValueOnce(pane)
    const onQuestion = vi.fn((_s: string, requestId: string) => { calls.push(['question', requestId]) })
    const onDialog = vi.fn((_s: string, requestId: string, dialog: string) => { calls.push(['dialog', requestId, dialog]) })
    const onQuestionGone = vi.fn((_s: string, requestId: string) => { calls.push(['gone', requestId]) })
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => 'pane', hasDevice: () => true,
      readPane, onQuestion, onDialog, onQuestionGone })
    watcher.start('s1')
    return { watcher, readPane, calls, onQuestion, onDialog, onQuestionGone, ticks: (n: number) => vi.advanceTimersByTimeAsync(POLL_MS * n) }
  }

  it('names it by its session and kind alone', () => {
    expect(D).toMatch(/^d_[0-9a-f]+$/)
    expect(dialogRequestId('s1', 'account')).toBe(D)
    expect(dialogRequestId('s1', 'trust')).not.toBe(D)
    expect(dialogRequestId('s2', 'account')).not.toBe(D)
  })
  it('announces it once, by its kind, under a stable id', async () => {
    const t = watching(DIALOG, DIALOG, DIALOG)
    await t.ticks(5)
    expect(t.onDialog).toHaveBeenCalledExactlyOnceWith('s1', D, 'account')
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
  it('closes it after two misses, once, and nothing rings after', async () => {
    const t = watching(DIALOG, NONE, NONE, NONE)
    await t.ticks(2)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    await t.ticks(1)
    expect(t.onQuestionGone).toHaveBeenCalledExactlyOnceWith('s1', D)
    await t.ticks(6)
    expect(t.calls).toEqual([['dialog', D, 'account'], ['gone', D]])
    t.watcher.stopAll()
  })
  it('a one-tick flicker says it again under the same id and closes nothing', async () => {
    const t = watching(DIALOG, NONE, DIALOG)
    await t.ticks(5)
    expect(t.calls).toEqual([['dialog', D, 'account'], ['dialog', D, 'account']])
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
  it('back after its close, it is announced again under its id, once however long it stays', async () => {
    const t = watching(DIALOG, NONE, NONE, DIALOG)
    await t.ticks(10)
    expect(t.calls).toEqual([['dialog', D, 'account'], ['gone', D], ['dialog', D, 'account']])
    t.watcher.stopAll()
  })
  it('a dialog in a question\'s place closes the question first, and the other way', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }
    const t = watching(asked, DIALOG, asked)
    await t.ticks(5)
    expect(t.calls).toEqual([['question', Q], ['gone', Q], ['dialog', D, 'account'], ['gone', D], ['question', Q]])
    t.watcher.stopAll()
  })
  it('a dialog of another kind in its place closes it first', async () => {
    const t = watching(DIALOG, { question: null, dialog: 'trust' })
    await t.ticks(4)
    const trust = dialogRequestId('s1', 'trust')
    expect(t.calls).toEqual([['dialog', D, 'account'], ['gone', D], ['dialog', trust, 'trust']])
    t.watcher.stopAll()
  })
  it('the turn\'s end closes an open dialog', async () => {
    const t = watching(DIALOG)
    await t.ticks(1)
    t.watcher.stop('s1')
    expect(t.calls).toEqual([['dialog', D, 'account'], ['gone', D]])
    t.watcher.stopAll()
  })
  it('a device joining has it said again, under its id', async () => {
    const t = watching(DIALOG)
    await t.ticks(2)
    t.watcher.reset()
    await t.ticks(2)
    expect(t.calls).toEqual([['dialog', D, 'account'], ['dialog', D, 'account']])
    t.watcher.stopAll()
  })
  // A question drawn before the turn may be one answered and still drawn; a dialog drawn is one still waiting.
  it('a dialog already on the pane when the turn starts is announced all the same', async () => {
    const t = watching(DIALOG)
    t.watcher.noteTurnStart('s1')
    await t.ticks(2)
    expect(t.calls).toEqual([['dialog', D, 'account']])
    t.watcher.stopAll()
  })
  it('an answer to a dialog\'s id types nothing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
    const controller = new AskQuestionController({ getSession: () => ({ ...row(), sessionId: 's1' }) as RegisteredSession,
      capture: async () => 'pane', readQuestion: async () => null, sendKey, sendText, wait: async () => {},
      questionControlFor: () => undefined })
    expect(await controller.answer({ requestId: D, sessionId: 's1', answers: { x: 'y' } })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(sendKey).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
  })
})

describe('the log of an answer that was not keyed', () => {
  // The question and the answer are the person's words: the log names the harness and their sizes, never the words.
  const QUESTION = 'SECRET-QUESTION-MARKER?'
  const question = { kind: 'question' as const, question: QUESTION, multi: false, typeRow: null,
    rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
  const warned = async (answer: { answers: Record<string, string>, requestId?: string }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const controller = new AskQuestionController({ getSession: () => row(), capture: async () => capture,
      readQuestion: async () => question, sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true),
      acquireControl: () => vi.fn(), wait: async () => {}, questionControlFor: () => ({ apply: async () => true }) })
    await controller.answer({ agentId: 'agent', ...answer })
    return warn.mock.calls.map(([line]) => String(line))
  }

  it.each([
    ['stuck on the dialog', { answers: { [QUESTION]: 'Coffee' } }, 'dialog stuck'],
    ['the dialog changed', { answers: { [QUESTION]: 'Coffee' }, requestId: 'req-1' }, 'req=req-1'],
    ['no answer names the question', { answers: { 'Other?': 'Coffee' } }, 'no answer names'],
    ['no option matches the answer', { answers: { [QUESTION]: 'SECRET-ANSWER-MARKER' } }, 'no option matched'],
  ])('says the harness and sizes, not the words, when %s', async (_, answer, says) => {
    const lines = (await warned(answer)).filter(line => line.includes(says))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('[question] agent ')
    expect(lines[0]).toMatch(/\d+ chars/)
    expect(lines[0]).not.toContain('SECRET')
  })
})

const REGION = 'Which region should the deploy use?'
const HOOK = [{ question: REGION, options: ['us-east-1', 'eu-west-1', 'ap-south-1', 'sa-east-1'] }]
const option = (number: string, label: string, checked = false) => ({ number, label, checked })
// Rows 1-2 and the question scrolled off; Claude Code's own rows at the bottom, kept in the rows here (the Claude reader
// keeps its Type something row apart and drops Chat about this: both are joined alike, below).
const CUT: QuestionView = { kind: 'question', partial: true, question: '', multi: false, typeRow: null,
  rows: [option('3', 'ap-south-1'), option('4', 'sa-east-1'), option('5', 'Type something.'), option('6', 'Chat about this')] }
const WHOLE: QuestionView = { kind: 'question', question: REGION, multi: false, typeRow: option('5', 'Type something.'),
  rows: [option('1', 'us-east-1'), option('2', 'eu-west-1'), option('3', 'ap-south-1'), option('4', 'sa-east-1')] }

describe('joinHookQuestion', () => {
  const row = option

  it('joins a cut dialog to the hook question whose options its rows show, by number', () => {
    expect(joinHookQuestion(CUT, HOOK)).toEqual(WHOLE)
    // The reader may keep its type row apart, as a whole view does: the same join.
    expect(joinHookQuestion({ ...CUT, rows: CUT.rows.filter((r) => r.number !== '5'), typeRow: row('5', 'Type something.') }, HOOK)).toEqual(WHOLE)
  })

  // Real captures of Claude Code 2.1.327-2.1.339 in a pane that cuts the question (engines/claude/__fixtures__/README.md).
  it('joins the cut view the Claude reader makes of a real dialog, and not one with its Type something row off screen', () => {
    const cache = (options: number) => [{ question: 'Which cache should the session store use?', options: ['Redis', 'Postgres', 'In-process', 'Measure first'].slice(0, options) }]
    const cut = (name: string) => screenFor('claude').inspect(readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')).question as QuestionView
    for (const [name, typeRow] of [['question-4opt-2.1.337-60x20', 'Type something.'], ['question-4opt-2.1.339-60x20', 'Type something else']] as const) {
      expect(cut(name)).toMatchObject({ partial: true, rows: [{ number: '2' }, { number: '3' }, { number: '4' }] })
      expect(joinHookQuestion(cut(name), cache(4))).toEqual({ kind: 'question', question: cache(4)[0].question, multi: false,
        rows: cache(4)[0].options.map((label, i) => option(String(i + 1), label)), typeRow: option('5', typeRow) })
    }
    // Two questions of one call: the cut one's rows fit only its own.
    expect(joinHookQuestion(cut('question-tabs-2.1.339-60x20'), [{ question: 'Which queue?', options: ['NATS', 'Kafka', 'SQS', 'Redis streams'] }, ...cache(4)])?.question)
      .toBe(cache(4)[0].question)
    // A pane that cuts the dialog's bottom too: no Type something row on screen, so nothing tells it from a permission prompt.
    expect(cut('question-2opt-2.1.339-60x12')).toMatchObject({ partial: true, typeRow: null })
    expect(joinHookQuestion(cut('question-2opt-2.1.339-60x12'), cache(2))).toBeNull()
  })

  it('matches a label the screen shows the start of, whitespace folded, and the reader\'s cut mark dropped', () => {
    const hook = [{ question: REGION, options: ['us-east-1', 'eu-west-1', 'Use the staging environment variables', 'sa-east-1'] }]
    for (const shown of ['Use the staging environment', 'Use  the   staging', 'Use the staging…']) {
      expect(joinHookQuestion({ ...CUT, rows: [row('3', shown), ...CUT.rows.slice(1)] }, hook)?.rows[2].label).toBe(hook[0].options[2])
    }
  })

  it('joins nothing when a row is not the hook\'s option of its number', () => {
    for (const rows of [
      [row('3', 'eu-west-1'), row('4', 'sa-east-1')],                             // another label at 3
      [row('4', 'sa-east-1')],                                                     // fewer than two option rows
      [row('3', 'ap-south-1'), row('4', 'sa-east-1'), row('5', 'me-central-1')],   // a row past the hook's 4
      [row('3', '(3) ap-south-1'), row('4', 'sa-east-1')],                         // masks that differ: the screen's prefix
      [row('3', 'ap-south-1x'), row('4', 'sa-east-1')],                            // longer than the hook's label
      [row('3', 'ap-south-1'), row('3', 'ap-south-1'), row('4', 'sa-east-1')],     // a number twice
      [row('3', '…'), row('4', 'sa-east-1')],                                      // only the cut mark
    ]) expect(joinHookQuestion({ ...CUT, rows: [...rows, row(String(Number(rows.at(-1)!.number) + 1), 'Type something.')] }, HOOK)).toBeNull()
  })

  it('never joins a cut dialog with no Type something row, or with Claude Code\'s own rows at other numbers', () => {
    const yesNo = [{ question: 'Ship it?', options: ['Yes', 'No'] }]
    expect(joinHookQuestion({ ...CUT, rows: [row('1', 'Yes'), row('2', 'No')] }, yesNo)).toBeNull()   // a cut permission prompt
    expect(joinHookQuestion({ ...CUT, rows: [...CUT.rows.slice(0, 2), row('6', 'Type something.')] }, HOOK)).toBeNull()
    expect(joinHookQuestion({ ...CUT, rows: [...CUT.rows.slice(0, 3), row('7', 'Chat about this')] }, HOOK)).toBeNull()
    expect(joinHookQuestion({ ...CUT, rows: CUT.rows.slice(0, 2), typeRow: row('6', 'Type something.') }, HOOK)).toBeNull()
  })

  it('joins nothing when two hook questions match with other words, and one when they are the same', () => {
    const twice = [{ question: REGION, options: HOOK[0].options }, { question: 'And the backup region?', options: HOOK[0].options }]
    expect(joinHookQuestion(CUT, twice)).toBeNull()
    expect(joinHookQuestion(CUT, [HOOK[0], HOOK[0]])).toEqual(WHOLE)
    // The other question of the call does not match: the one that does is joined.
    expect(joinHookQuestion(CUT, [{ question: 'Size?', options: ['S', 'M'] }, HOOK[0]])).toEqual(WHOLE)
  })

  it('joins a multi-select cut dialog only with every option row on screen, keeping each row\'s checked state', () => {
    const multi = { ...CUT, multi: true }
    expect(joinHookQuestion(multi, HOOK)).toBeNull()
    const all = { ...multi, rows: [row('1', 'us-east-1', true), row('2', 'eu-west-1'), row('3', 'ap-south-1', true), row('4', 'sa-east-1'),
      row('5', 'Type something'), row('6', 'Chat about this')] }
    expect(joinHookQuestion(all, HOOK)).toMatchObject({ multi: true, rows: [{ checked: true }, { checked: false }, { checked: true }, { checked: false }] })
  })

  it('joins nothing for a whole view of other words, a permission prompt, or no hook question', () => {
    expect(joinHookQuestion({ ...WHOLE, question: 'Which zone should the deploy use?' }, HOOK)).toBeNull()
    expect(joinHookQuestion({ ...CUT, permission: true }, HOOK)).toBeNull()
    expect(joinHookQuestion(CUT, [])).toBeNull()
  })
})

describe('a cut Claude Code dialog and its hook question', () => {
  const session = (engine: RegisteredSession['engine'] = 'claude') => ({ agentId: 'a1', sessionId: 's1', engine, active: true }) as RegisteredSession
  const tick = (w: QuestionWatcher) => (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
  // A watcher whose reads find `views` in turn, then the last one again.
  const watching = (views: PaneView[], engine: RegisteredSession['engine'] = 'claude') => {
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: views.at(-1)!, dialog: null }))
    for (const view of views) readPane.mockResolvedValueOnce({ question: view, dialog: null })
    const onQuestion = vi.fn()
    const w = new QuestionWatcher({ getSession: () => session(engine), capture: async () => 'pane', hasDevice: () => true, readPane, onQuestion })
    return { w, onQuestion }
  }
  // A controller whose reads find `views` in turn, then no dialog: the answer went in.
  const answering = (views: PaneView[], hookQuestions: AskQuestionDeps['hookQuestions'], engine: RegisteredSession['engine'] = 'claude') => {
    const apply = vi.fn(async (_step: unknown) => true)
    const readQuestion = vi.fn(async (): Promise<PaneView> => null)
    for (const view of views) readQuestion.mockResolvedValueOnce(view)
    const controller = new AskQuestionController({ getSession: () => session(engine), capture: async () => 'pane', readQuestion,
      sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
      questionControlFor: () => ({ apply }), hookQuestions })
    return { controller, apply }
  }
  const quiet = () => { vi.spyOn(console, 'warn').mockImplementation(() => {}); return vi.spyOn(console, 'log').mockImplementation(() => {}) }
  const lines = (log: ReturnType<typeof quiet>) => log.mock.calls.map(([line]) => String(line))
  const ID = questionRequestId('s1', joinHookQuestion(CUT, HOOK)!)
  const ASKED = [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }]
  // The person scrolled: row 2 is in view now, the rows' numbers unchanged.
  const SCROLLED: QuestionView = { ...CUT, rows: [option('2', 'eu-west-1'), ...CUT.rows] }

  it('announces a cut Claude Code dialog whole, with its hook question\'s words, once', async () => {
    const log = quiet()
    const { w, onQuestion } = watching([CUT])
    w.noteHookQuestions('s1', HOOK)
    await tick(w); await tick(w)
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', ID, ASKED, { permission: false, dialog: REGION })
    expect(lines(log)).toEqual(['[question] s1 cut dialog announced from its hook question'])
  })

  it('a cut dialog that scrolls keeps its id and is not announced again', async () => {
    quiet()
    const { w, onQuestion } = watching([CUT, SCROLLED])
    w.noteHookQuestions('s1', HOOK)
    await tick(w); await tick(w)
    expect(onQuestion).toHaveBeenCalledOnce()
    // A device that joins is told it again, under the same id.
    w.reset(); await tick(w)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    expect(onQuestion.mock.calls[1][1]).toBe(ID)
    // An answer to the id announced on the first rows is keyed into the scrolled ones.
    const { controller, apply } = answering([SCROLLED], () => HOOK)
    expect(await controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1'), enterSubmits: undefined })
  })

  it('announces nothing for a cut dialog with no hook question, or none that matches, and says so once', async () => {
    const log = quiet()
    const { w, onQuestion } = watching([CUT])
    await tick(w); await tick(w)
    w.noteHookQuestions('s1', [{ question: 'Which size?', options: ['small', 'medium', 'large'] }])
    await tick(w); await tick(w)
    expect(onQuestion).not.toHaveBeenCalled()
    expect(lines(log)).toEqual([
      '[question] s1 cut dialog not announced · no hook question',
      '[question] s1 cut dialog not announced · no hook question matches',
    ])
  })

  it('never joins another engine\'s cut dialog', async () => {
    const log = quiet()
    const { w, onQuestion } = watching([CUT], 'codex')
    w.noteHookQuestions('s1', HOOK)
    await tick(w)
    expect(onQuestion).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    const { controller, apply } = answering([CUT], () => HOOK, 'codex')
    expect(await controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The question is scrolled out of view.' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('announces a whole dialog from the screen, not from its hook question', async () => {
    const { w, onQuestion } = watching([WHOLE])
    w.noteHookQuestions('s1', [{ question: 'Other words?', options: HOOK[0].options }])
    await tick(w)
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', questionRequestId('s1', WHOLE), ASKED, { permission: false, dialog: REGION })
  })

  it('drops the hook questions at the turn\'s end, on forget and on stopAll', async () => {
    quiet()
    for (const drop of ['stop', 'forget', 'stopAll'] as const) {
      const { w, onQuestion } = watching([CUT])
      w.noteHookQuestions('s1', HOOK)
      if (drop === 'stop') w.stop('s1')   // turn_ended
      if (drop === 'forget') w.forgetHookQuestions('s1')
      if (drop === 'stopAll') w.stopAll()
      expect(w.hookQuestions('s1')).toBeUndefined()
      await tick(w)
      expect(onQuestion).not.toHaveBeenCalled()
    }
    // A device that joins ends nothing: the question is still asked.
    const { w } = watching([CUT])
    w.noteHookQuestions('s1', HOOK)
    w.reset()
    expect(w.hookQuestions('s1')).toEqual(HOOK)
  })

  it('a newer hook question replaces the older one', async () => {
    quiet()
    const { w, onQuestion } = watching([CUT])
    // An earlier AskUserQuestion of the turn, answered at once in the terminal, with the same options.
    w.noteHookQuestions('s1', [{ question: 'An earlier question?', options: HOOK[0].options }])
    w.noteHookQuestions('s1', HOOK)
    expect(w.hookQuestions('s1')).toEqual(HOOK)
    await tick(w)
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', ID, ASKED, { permission: false, dialog: REGION })
  })

  // A newer AskUserQuestion's wait comes with none (hookServer.ts): its words did not come, and the cut dialog is not
  // announced rather than announced with the words of the one before it.
  it('a newer hook with no questions leaves none of the older one', async () => {
    const log = quiet()
    const { w, onQuestion } = watching([CUT])
    w.noteHookQuestions('s1', HOOK)
    w.noteHookQuestions('s1', [])
    await tick(w)
    expect(onQuestion).not.toHaveBeenCalled()
    expect(lines(log)).toEqual(['[question] s1 cut dialog not announced · no hook question'])
  })

  it('keeps at most 64 sessions\' hook questions, dropping the oldest', () => {
    const { w } = watching([])
    for (let i = 0; i < 64; i++) w.noteHookQuestions(`s${i}`, HOOK)
    w.noteHookQuestions('s0', HOOK)   // noted again: the newest now
    w.noteHookQuestions('s64', HOOK)
    expect(w.hookQuestions('s1')).toBeUndefined()
    for (const id of ['s0', 's2', 's63', 's64']) expect(w.hookQuestions(id)).toEqual(HOOK)
  })

  it('keys an option scrolled off screen by its number', async () => {
    quiet()
    const hookQuestions = vi.fn(() => HOOK)
    const picked = answering([CUT], hookQuestions)
    expect(await picked.controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' } })).toEqual({ ok: true })
    expect(picked.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1'), enterSubmits: undefined })
    expect(hookQuestions).toHaveBeenCalledWith('s1')
    // The form reviewed on a device: the question as announced, every option the hook's.
    const reviewed = answering([CUT], () => HOOK)
    expect(await reviewed.controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' },
      expectedQuestions: ASKED, selectedLabels: { [REGION]: ['us-east-1'] } })).toEqual({ ok: true })
    expect(reviewed.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1'), enterSubmits: undefined })
    // Words that name no option go to Claude Code's own Type something row.
    const typed = answering([CUT], () => HOOK)
    expect(await typed.controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'me-central-1' } })).toEqual({ ok: true })
    expect(typed.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'text', row: option('5', 'Type something.'), text: 'me-central-1' })
  })

  it('refuses an answer once the turn\'s end dropped the hook question', async () => {
    quiet()
    const { w } = watching([CUT])
    w.noteHookQuestions('s1', HOOK)
    w.stop('s1')
    const { controller, apply } = answering([CUT], (id) => w.hookQuestions(id))
    expect(await controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The question is scrolled out of view.' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('answers the first question of a cut call and leaves the next cut one for its own announce', async () => {
    quiet()
    const SIZE = { question: 'Which size?', options: ['small', 'medium', 'large'] }
    const CALL = [HOOK[0], SIZE]
    const NEXT: QuestionView = { ...CUT, rows: [option('2', 'medium'), option('3', 'large'), option('4', 'Type something.'), option('5', 'Chat about this')] }
    const { controller, apply } = answering([CUT, NEXT], () => CALL)
    expect(await controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'sa-east-1' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('4', 'sa-east-1'), enterSubmits: undefined })
    const { w, onQuestion } = watching([CUT, NEXT])
    w.noteHookQuestions('s1', CALL)
    await tick(w); await tick(w)
    expect(onQuestion.mock.calls.map(([, , [asked]]) => asked.q)).toEqual([REGION, SIZE.question])
  })

  // A pane that grows or shrinks past the dialog's height while it is asked: whole, the reader takes the question's last
  // line only, so a question that wraps reads other words than its hook's. Real captures of Claude Code 2.1.337, the
  // question made to wrap at 60 columns.
  describe('going between cut and whole', () => {
    const fixture = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const LONG = 'Which cache should the session store use for the binder and the relay, now and next week?'
    const CACHE = [{ question: LONG, options: ['Redis', 'Postgres', 'In-process', 'Measure first'] }]
    const read = (capture: string) => screenFor('claude').inspect(capture).question as QuestionView
    const cut = read(fixture('question-4opt-2.1.337-60x20'))
    const whole = read(fixture('question-4opt-2.1.337-60x27')
      .replace('Which cache should the session store use?', 'Which cache should the session store use for the binder\nand the relay, now and next week?'))
    const id = questionRequestId('s1', joinHookQuestion(cut, CACHE)!)
    const asked = [{ key: LONG, q: LONG, options: CACHE[0].options, multi: false, canText: true }]

    it('is one question under one id, in its hook\'s words, whichever way the pane goes', async () => {
      quiet()
      expect(whole).toMatchObject({ question: 'and the relay, now and next week?' })
      for (const views of [[cut, whole, cut], [whole, cut, whole]]) {
        const { w, onQuestion } = watching(views)
        w.noteHookQuestions('s1', CACHE)
        await tick(w); await tick(w); await tick(w)
        expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', id, asked, { permission: false, dialog: LONG })
      }
    })

    it('takes the answer to the cut dialog\'s id once the dialog is whole, and the other way', async () => {
      quiet()
      for (const view of [whole, cut]) {
        const { controller, apply } = answering([view], () => CACHE)
        expect(await controller.answer({ requestId: id, sessionId: 's1', answers: { [LONG]: 'Postgres' },
          expectedQuestions: asked, selectedLabels: { [LONG]: ['Postgres'] } })).toEqual({ ok: true })
        expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('2', 'Postgres'), enterSubmits: undefined })
      }
    })

    it('reads a whole dialog from the screen when its question line ends no hook question, or an option is not on screen', async () => {
      expect(joinHookQuestion(whole, [{ ...CACHE[0], question: 'Which cache should the session store use?' }])).toBeNull()
      expect(joinHookQuestion({ ...whole, rows: whole.rows.slice(1) }, CACHE)).toBeNull()
      const { w, onQuestion } = watching([whole])
      w.noteHookQuestions('s1', [{ ...CACHE[0], question: 'Which cache should the session store use?' }])
      await tick(w)
      expect(onQuestion.mock.calls[0][2][0].q).toBe('and the relay, now and next week?')
    })
  })
})
