import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseEngineQuestionPane, screenFor } from '../engines/screens.js'
import { parsePermissionPane } from '../engines/kit/questionPane.js'
import { stripAnsi } from '../engines/kit/pane.js'
import type { PaneAsk, PaneView, PersonDialog, QuestionView } from '../engines/facets/screen.js'
import type { RegisteredSession } from './registry.js'
import { AskQuestionController, QuestionWatcher, dialogRequestId, joinHookQuestion, partitionLabels, partitionTexts, questionRequestId, type AskQuestionDeps, type QuestionAnswerPayload, type QuestionWatcherDeps } from './questionController.js'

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
    // Gone after its answer, and still gone at the next read: answered (#6158).
    const readQuestion = vi.fn(async (): Promise<PaneView> => null).mockResolvedValueOnce(question)
    const controller = new AskQuestionController({ getSession: () => current, questionControlFor, readQuestion, sendKey, sendText,
      acquireControl: () => release, capture: async () => {
        expect(questionControlFor).toHaveBeenCalledOnce()
        payload.answers['Drink?'] = 'Tea'; payload.expectedQuestions[0].options = ['changed']
        return capture
      } })
    expect(await controller.answer(payload)).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledWith({ kind: 'select', row: question.rows[1] }, undefined)
    expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it.each([false, true])("a form whose call is over at its review is not sent, and not said to be (review still drawn: %s)", async (stays) => {
    const option = (number: string, label: string) => ({ number, label, checked: false })
    const asks = (question: string): PaneView => ({ kind: 'question', question, multi: false, typeRow: null, rows: [option('1', 'Yes please'), option('2', 'Later')] })
    const screens: PaneView[] = [asks('Tea?'), asks('Cake?'), { kind: 'review', submitRow: '1' }]
    let at = 0
    const onAnswered = vi.fn(), current = row()
    const apply = vi.fn(async (step: { kind: string }) => {
      if (step.kind !== 'review') { at++; return true }
      if (!stays) at++
      return false
    })
    const controller = new AskQuestionController({ getSession: () => current, onAnswered, capture: async () => capture, wait: async () => {},
      questionControlFor: () => ({ apply, failure: () => 'over' }), readQuestion: async () => screens[at] ?? null,
      sendKey: async () => true, sendText: async () => true })
    expect(await controller.answer({ agentId: 'agent', answers: { 'Tea?': 'Later', 'Cake?': 'Later' } })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(apply).toHaveBeenCalledTimes(3)
    expect(onAnswered).not.toHaveBeenCalled()
  })

  // What lets a turn's end tell a question answered here, still drawn, from one still waiting (QuestionWatcher.noteAnswered).
  it('says which question it answered, under each id the watcher could hold it by, and says nothing of an answer not taken', async () => {
    const current = row(), onAnswered = vi.fn()
    const question = { kind: 'question' as const, question: 'Drink?', multi: false, typeRow: null,
      rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
    const make = (views: PaneView[]) => {
      const readQuestion = vi.fn(async (): Promise<PaneView> => views.at(-1)!)
      for (const view of views) readQuestion.mockResolvedValueOnce(view)
      return new AskQuestionController({ getSession: () => current, capture: async () => capture, readQuestion,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => ({ apply: async () => true }), onAnswered })
    }
    const requestId = questionRequestId(current.sessionId, question)
    expect(await make([question, null]).answer({ requestId, sessionId: current.sessionId, answers: { 'Drink?': 'Tea' } })).toEqual({ ok: true })
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(current.sessionId, requestId)
    onAnswered.mockClear()
    expect(await make([null]).answer({ requestId, sessionId: current.sessionId, answers: { 'Drink?': 'Tea' } })).toMatchObject({ ok: false })
    expect(onAnswered).not.toHaveBeenCalled()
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

  /**
   * A row that installs software or changes a lasting setting is answered on the computer (#5640): offered with
   * `(answer on the computer)` after its label, and keyed by no answer, through the worker's control or without it. A
   * screen of only such rows still rings, and every answer to it says to answer it on the computer.
   */
  describe('rows answered on the computer', () => {
    const SAVE = { number: '0', label: 'Save it', checked: false, walk: 'down' as const, onComputer: true as const }
    const KEEP = { number: '1', label: 'Keep it', checked: false, walk: 'down' as const, onComputer: true as const }
    const only: QuestionView = { kind: 'question', question: 'Save the setup?', multi: false, typeRow: null, rows: [SAVE, KEEP] }
    const run = async (question: PaneView, answers: Record<string, string>, native: boolean,
      reviewed: Partial<QuestionAnswerPayload> = {}) => {
      const apply = vi.fn(async () => true), sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
      const controller = new AskQuestionController({ getSession: () => row(), capture: async () => capture,
        readQuestion: async () => question, sendKey, sendText, acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => native ? { apply } : undefined })
      const result = await controller.answer({ agentId: 'agent', answers, ...reviewed })
      expect(apply).not.toHaveBeenCalled(); expect(sendKey).not.toHaveBeenCalled(); expect(sendText).not.toHaveBeenCalled()
      return result
    }

    it('rings a screen of only such rows, each offered as answered on the computer', async () => {
      vi.useFakeTimers()
      const current = row(), onQuestion = vi.fn()
      const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => 'pane', hasDevice: () => true,
        readPane: async () => ({ question: only, dialog: null }), onQuestion })
      watcher.start(current.sessionId)
      await vi.advanceTimersByTimeAsync(1_500)
      watcher.stopAll()
      expect(onQuestion).toHaveBeenCalledExactlyOnceWith(current.sessionId, questionRequestId(current.sessionId, only),
        [{ key: 'Save the setup?', q: 'Save the setup?', multi: false,
          options: ['Save it (answer on the computer)', 'Keep it (answer on the computer)'] }], expect.anything())
    })

    it.each([true, false])('keys no answer to one, by its label or as offered, with the worker\'s control: %s', async (native) => {
      for (const answer of ['Save it', 'Keep it (answer on the computer)']) {
        expect(await run(only, { 'Save the setup?': answer }, native))
          .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })
      }
    })

    const multi: QuestionView = { ...only, multi: true, rows: [{ number: '1', label: 'Lint', checked: false },
      { number: '2', label: 'Save it', checked: false, onComputer: true }] }

    it('keys no multi-choice answer that would toggle one', async () => {
      expect(await run(multi, { 'Save the setup?': 'Lint, Save it' }, true))
        .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })
    })

    // #6166: a folder's row that reads two ways is answered on the computer, its card whole. No answer naming it keys
    // anything, an older app's that sends its words without the mark or the folder it was told before too; Yes is row 1.
    describe('a folder row that reads two ways', () => {
      const cut = screenFor('claude').inspect(readFileSync(new URL('../engines/claude/__fixtures__/permission-access-cut-2.1.357-80x30.txt', import.meta.url), 'utf8')).question as QuestionView
      const asked = 'Approve Bash command: date >> ran.txt'
      const folder = `/tmp/htmux-LXKoJa/projects/${'x'.repeat(60)}`

      it.each([true, false])('keys no answer naming it, with the worker\'s control: %s', async (native) => {
        expect(cut).toMatchObject({ question: asked, whole: true })
        for (const answer of [cut.rows[1].label, `${cut.rows[1].label} (answer on the computer)`,
          `Yes, and always allow access to ${folder} from this project`, 'Yes, and always allow access to']) {
          expect(await run(cut, { [asked]: answer }, native)).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
        }
      })

      it('keys 1 for Yes', async () => {
        const sendKey = vi.fn(async () => true)
        const controller = new AskQuestionController({ getSession: () => row(), capture: async () => capture,
          readQuestion: vi.fn(async (): Promise<PaneView> => cut).mockResolvedValueOnce(cut).mockResolvedValue(null), sendKey,
          sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {}, questionControlFor: () => undefined })
        await controller.answer({ agentId: 'agent', answers: { [asked]: 'Yes' } })
        expect(sendKey.mock.calls[0]).toEqual(['agent', '1'])
      })
    })

    // A reviewed answer names the rows as it was offered them: one naming a row by its bare label names no option.
    it('keys no reviewed answer naming one by its bare label: it matches no option', async () => {
      const expectedQuestions = [{ key: 'Save the setup?', q: 'Save the setup?', multi: false,
        options: ['Save it (answer on the computer)', 'Keep it (answer on the computer)'] }]
      expect(await run(only, { 'Save the setup?': 'Save it' }, true, { expectedQuestions }))
        .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'That answer matches no option.' })
    })

    it('keys no reviewed multi-choice answer that would toggle one', async () => {
      const expectedQuestions = [{ key: 'Save the setup?', q: 'Save the setup?', multi: true,
        options: ['Lint', 'Save it (answer on the computer)'] }]
      expect(await run(multi, { 'Save the setup?': 'Lint, Save it (answer on the computer)' }, true,
        { expectedQuestions, selectedLabels: { 'Save the setup?': ['Lint', 'Save it (answer on the computer)'] } }))
        .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })
    })

    // The refusal is seen in the log, by the session alone: never the row's words.
    it('says in the log that it typed nothing, naming no row', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await run(only, { 'Save the setup?': 'Save it' }, true)
      expect(warn).toHaveBeenCalledExactlyOnceWith('[question] agent answer names a row answered on the computer, nothing typed')
    })
  })

  describe('a multi-choice answer joined with ", "', () => {
    // The labels of the rows the answer toggled, from an unreviewed answer string.
    const toggled = async (labels: string[], answer: string) => {
      const question = { kind: 'question' as const, question: 'Pick?', multi: true, typeRow: null,
        rows: labels.map((label, i) => ({ number: String(i + 1), label, checked: false })) }
      const apply = vi.fn(async (_step: { kind: string, rows?: { label: string }[] }) => true)
      const readQuestion = vi.fn(async (): Promise<PaneView> => null).mockResolvedValueOnce(question).mockResolvedValueOnce({ kind: 'review', submitRow: '1' })
      const controller = new AskQuestionController({ getSession: () => row(), capture: async () => capture, readQuestion,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
        questionControlFor: () => ({ apply }) })
      expect(await controller.answer({ agentId: 'agent', answers: { 'Pick?': answer } })).toEqual({ ok: true })
      expect(apply.mock.calls.map(([step]) => step.kind)).toEqual(['multiple', 'review'])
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
    const watcher = new QuestionWatcher({ getSession: () => current, capture, hasDevice: () => state.device, asking: () => '1|a',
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
  it('told as the turn before\'s dialog leaves, the wait has two reads of its own before the pane is called clear', async () => {
    const { watcher, readPane, onQuestion, onClear, id } = watching(view)
    watcher.noteTurnStart(id)
    await vi.advanceTimersByTimeAsync(0)
    readPane.mockResolvedValue({ question: null, dialog: null })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2); expect(onClear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS); expect(onClear).toHaveBeenCalledExactlyOnceWith(id)
    expect(onQuestion).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it('a turn that starts between leaves that wait its two reads', async () => {
    const { watcher, readPane, onClear, id } = watching(view)
    watcher.noteTurnStart(id)
    await vi.advanceTimersByTimeAsync(0)
    readPane.mockResolvedValue({ question: null, dialog: null })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.noteTurnStart(id)
    watcher.awaitDialog(id)
    await vi.advanceTimersByTimeAsync(POLL_MS); expect(onClear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS); expect(onClear).toHaveBeenCalledExactlyOnceWith(id)
    watcher.stopAll()
  })
  // What each read finds after the turn's start found the dialog; `start`: a turn starts, and its own read finds that.
  const DRAWN: PaneAsk = { question: view, dialog: null }, NONE: PaneAsk = { question: null, dialog: null }
  const SCROLLED: PaneAsk = { question: null, dialog: 'scrolled' }, TRUST: PaneAsk = { question: null, dialog: 'trust' }
  it.each([
    ['one read that misses it either side of a turn\'s start that finds it are not two in a row', [NONE, 'start', NONE, DRAWN], 0],
    ['nor either side of a view scrolled up', [NONE, SCROLLED, NONE, DRAWN], 0],
    ['a view scrolled up over it says nothing of it', [SCROLLED, SCROLLED, DRAWN], 0],
    ['another dialog in its place says it left', [TRUST, DRAWN], 1],
  ] as const)('the turn before\'s dialog: %s', async (_what, reads, told) => {
    const { watcher, readPane, onQuestion, id } = watching(view)
    watcher.noteTurnStart(id)
    await vi.advanceTimersByTimeAsync(0)
    for (const read of reads) {
      readPane.mockResolvedValue(read === 'start' ? DRAWN : read)
      if (read === 'start') watcher.noteTurnStart(id)
      await vi.advanceTimersByTimeAsync(read === 'start' ? 0 : POLL_MS)
    }
    expect(onQuestion).toHaveBeenCalledTimes(told)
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

// An engine can draw a dialog as its turn ends, after the turn's end is read (#5326), and an attach finds a session
// with no turn known: both are watched for a while, not until the next turn nor forever.
describe('the watch after a turn ends, and from an attach', () => {
  const POLL_MS = 1_500, AFTER_TURN_MS = 10_000
  // Past its window a kept question is read once every SLOW_MS for KEPT_MS; a window with no client ends after NO_CLIENT_MS.
  const SLOW_MS = 30_000, KEPT_MS = 30 * 60_000, NO_CLIENT_MS = 10 * 60_000
  /** What the pane shows: a question, or a dialog the person answers in the terminal (#5479). */
  type PaneState = { view: PaneView; dialog: PaneAsk['dialog'] }
  const watching = () => {
    vi.useFakeTimers()
    const current = row(), onQuestion = vi.fn(), onQuestionGone = vi.fn(), onDialog = vi.fn()
    const pane: PaneState = { view: null, dialog: null }, state = { device: true }
    const capture = vi.fn(async (): Promise<string | null> => 'pane')
    const watcher = new QuestionWatcher({ getSession: () => current, capture, hasDevice: () => state.device, asking: () => '1|a',
      readPane: async () => ({ question: pane.view, dialog: pane.dialog }), onQuestion, onQuestionGone, onDialog })
    // What a minute more of the clock reads: nothing, once the watch has stopped.
    const readsIn = async (ms: number) => { const before = capture.mock.calls.length; await vi.advanceTimersByTimeAsync(ms); return capture.mock.calls.length - before }
    return { watcher, capture, pane, state, current, onQuestion, onQuestionGone, onDialog, readsIn, id: current.sessionId }
  }
  // Another dialog than `view`: drawn after the turn that asked `view` ended.
  const other: PaneView = { kind: 'question', question: 'What do you want to do?', multi: false, typeRow: null,
    rows: [{ number: '1', label: 'Wait', checked: false }, { number: '2', label: 'Stop', checked: false }] }

  // Its words known to nobody, and told to answer on the computer (#6154): a turn's end with it still drawn keeps it.
  it('a turn\'s end with a cut question told and still drawn keeps it', async () => {
    const { watcher, pane, onDialog, onQuestionGone, id } = watching()
    pane.view = { kind: 'question', partial: true, question: '', multi: false, typeRow: null,
      rows: [{ number: '2', label: 'Stop', checked: false }, { number: '3', label: 'Retry', checked: false }] }
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onDialog).toHaveBeenCalledOnce()
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(onQuestionGone).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it('announces a dialog drawn after its turn ended, inside the window', async () => {
    const { watcher, pane, onQuestion, id } = watching()
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('with no dialog, reads nothing once the window has passed', async () => {
    const { watcher, readsIn, id } = watching()
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    expect(await readsIn(AFTER_TURN_MS)).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(await readsIn(60_000)).toBe(0)
  })
  it('a turn that starts inside the window is watched on until it ends', async () => {
    const { watcher, readsIn, id } = watching()
    watcher.start(id)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await readsIn(POLL_MS)).toBe(1)
    watcher.stopAll()
  })
  it('the pane ending inside the window ends the watch at once', async () => {
    const { watcher, current, readsIn, id } = watching()
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS)
    current.active = false
    expect(await readsIn(60_000)).toBe(0)
  })
  // Announced in the window, not at a turn's end: kept as the window passes all the same, and read slowly (KEPT_MS).
  it('a question drawn in the window and open when it passes is read slowly until it closes, and then the watch stops', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.linger(id, 'turn')
    pane.view = other
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2)
    expect(await readsIn(60_000)).toBe(2)
    expect(onQuestionGone).not.toHaveBeenCalled()
    pane.view = null
    await vi.advanceTimersByTimeAsync(SLOW_MS + POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(await readsIn(60_000)).toBe(0)
    expect(onQuestion).toHaveBeenCalledOnce()
  })
  // The turn ending is the answer to its question, or its end: as when the turn's end stopped the watch.
  it('a question of the turn gone from the pane as the turn ends is closed then, with no client to read it', async () => {
    const { watcher, pane, state, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    state.device = false
    pane.view = null
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  // An engine can draw a dialog inside its turn whose end is read while it still waits (a turn that stops on a limit).
  // (i) The race the dialog wins: a poll announced it before the turn's end was read.
  it('a question of the turn still waiting as the turn ends stays announced through the window and after, read only slowly after it', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2)
    expect(await readsIn(60_000)).toBe(2)
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  // An answer to a kept question can start no turn ("Stop and wait"): it reads one window again to see the dialog go.
  it('a kept question answered through the daemon after its reads are spent is read for one window more, and closed once it leaves', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2 + KEPT_MS + SLOW_MS)
    expect(await readsIn(60_000)).toBe(0)
    watcher.noteAnswered(id, onQuestion.mock.calls[0][1])
    pane.view = null
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    // The rest of that window is read, and nothing after it.
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS)
    expect(await readsIn(60_000)).toBe(0)
  })
  // Answered here and left drawn, as a turn's end closes one (endTurn): answered, not waiting.
  it('a kept question answered through the daemon and still drawn after one window more is closed as that window ends, and not announced again', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2)
    watcher.noteAnswered(id, onQuestion.mock.calls[0][1])
    expect(await readsIn(AFTER_TURN_MS)).toBeGreaterThan(0)
    expect(onQuestionGone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(await readsIn(60_000)).toBe(0)
    expect(onQuestion).toHaveBeenCalledOnce()
  })
  // (ii) Answered by hand in the terminal, not through the daemon, and left drawn: nothing tells it from one waiting.
  it('a question answered by hand and left drawn past its slow reads stays announced until the next turn, which closes it once two reads find it gone', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2 + KEPT_MS + SLOW_MS)
    pane.view = null
    expect(await readsIn(60_000)).toBe(0)
    expect(onQuestionGone).not.toHaveBeenCalled()
    watcher.start(id)
    watcher.noteTurnStart(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('a question of the turn answered through the daemon and still drawn as the turn ends is closed then, and not announced again', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, readsIn, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.noteAnswered(id, onQuestion.mock.calls[0][1])
    watcher.linger(id, 'turn')
    expect(onQuestionGone).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2)
    expect(await readsIn(60_000)).toBe(0)
    expect(onQuestion).toHaveBeenCalledOnce()
  })
  it('a read at the turn\'s end that a poll overlapped, and a turn started over, leaves nothing to hide that turn\'s dialog', async () => {
    const { watcher, pane, capture, onQuestion, onQuestionGone, id } = watching()
    const poll = deferred<string | null>(), atEnd = deferred<string | null>()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    capture.mockImplementationOnce(() => poll.promise).mockImplementationOnce(() => atEnd.promise)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    expect(capture).toHaveBeenCalledTimes(3)
    // The next turn starts while both reads run, with no dialog on the pane; the same one is drawn in it later.
    pane.view = null
    watcher.start(id)
    watcher.noteTurnStart(id)
    poll.resolve('pane'); atEnd.resolve('pane')
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    watcher.stopAll()
  })
  it('an answer to a question that closed is not kept for the same dialog drawn again, still waiting as the turn ends', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.noteAnswered(id, onQuestion.mock.calls[0][1])
    pane.view = null
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    expect(onQuestion.mock.calls[1][1]).toBe(onQuestion.mock.calls[0][1])
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('reads the pane once as the turn ends, with no client too, and keeps the question when that read fails', async () => {
    const { watcher, pane, state, capture, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    state.device = false
    capture.mockResolvedValueOnce(null)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(capture).toHaveBeenCalledTimes(2)
    expect(onQuestionGone).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  // One read at the turn's end is one read: one that fails or finds nothing mid-repaint is not the question's end.
  it('a read at the turn\'s end that fails keeps its question, with a client: it stays announced, said once', async () => {
    const { watcher, pane, capture, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    capture.mockResolvedValueOnce(null)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('a read at the turn\'s end taken mid-repaint closes nothing: the next read finds the question, said once', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = null
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('a dialog that flickers as the turn ends is said once and not closed: no second ring', async () => {
    const { watcher, pane, onDialog, onQuestionGone, id } = watching()
    pane.dialog = 'account'
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onDialog).toHaveBeenCalledOnce()
    pane.dialog = null
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    pane.dialog = 'account'
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(onDialog).toHaveBeenCalledOnce()
    expect(onQuestionGone).not.toHaveBeenCalled()
    watcher.stopAll()
  })
  it('a question gone as the turn ends, with a client, is closed once the next read agrees, and drawn again it is said again', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = null
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    watcher.stopAll()
  })
  // A Stop whose key read nothing of the screen (#6141): Claude Code's Esc closes its question a moment after the press, and
  // a Ctrl-C it ignores leaves it asking. Read as at a turn's end, the first goes once reads agree; the second stays said.
  it.each([
    ['closed by the Stop\'s key', true],
    ['left open by it', false],
  ])('a question as a Stop comes, %s, goes from the screens only once its dialog is gone', async (_how, closes) => {
    const { watcher, pane, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).not.toHaveBeenCalled()
    if (closes) pane.view = null
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 4)
    expect(onQuestionGone).toHaveBeenCalledTimes(closes ? 1 : 0)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  // A read that finds it drawn ends a run of misses, as a poll's does: one flicker after is one miss, not a close.
  // One ring: pushed again after a miss under the one id, which a device drops as a repeat (announce).
  it('a poll\'s miss, then a read at the turn\'s end that finds the question drawn, then one flicker: still open, under one id', async () => {
    const { watcher, pane, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = null
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = view
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    pane.view = null
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(new Set(onQuestion.mock.calls.map((call) => call[1])).size).toBe(1)
    watcher.stopAll()
  })
  it('a dialog in a question\'s place leaves nothing of the question to the turn\'s end: the dialog closes when the question is what is drawn', async () => {
    const { watcher, pane, state, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.view = null
    pane.dialog = 'account'
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    state.device = false
    pane.dialog = null
    pane.view = view
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).toHaveBeenCalledTimes(2)
    expect(onQuestionGone).toHaveBeenLastCalledWith(id, dialogRequestId(id, 'account'))
    watcher.stopAll()
  })
  it('a question in a dialog\'s place closes when the dialog is what is drawn as the turn ends', async () => {
    const { watcher, pane, state, onQuestion, onQuestionGone, id } = watching()
    pane.dialog = 'account'
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    pane.dialog = null
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    state.device = false
    pane.view = null
    pane.dialog = 'account'
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestionGone).toHaveBeenCalledTimes(2)
    expect(onQuestionGone).toHaveBeenLastCalledWith(id, onQuestion.mock.calls[0][1])
    watcher.stopAll()
  })
  it('drops the turn\'s hook questions as the turn ends', () => {
    const { watcher, id } = watching()
    watcher.start(id)
    watcher.noteHookQuestions(id, HOOK)
    watcher.linger(id, 'turn')
    expect(watcher.hookQuestions(id)).toBeUndefined()
    watcher.stopAll()
  })
  it('a session no longer running as its turn ends keeps nothing of the question it closed: an attach announces it again', async () => {
    const { watcher, pane, current, onQuestion, onQuestionGone, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    current.active = false
    watcher.linger(id, 'turn')
    expect(onQuestionGone).toHaveBeenCalledOnce()
    current.active = true
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    watcher.stopAll()
  })
  it('another dialog drawn after the turn\'s question closed is announced', async () => {
    const { watcher, pane, onQuestion, id } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.noteAnswered(id, onQuestion.mock.calls[0][1])
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    pane.view = other
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    expect(onQuestion.mock.calls[1][2][0].q).toBe('What do you want to do?')
    watcher.stopAll()
  })
  // A daemon restarted with a dialog up and no client yet: the window is the reads, and a paused poll reads nothing.
  it('an attach with a dialog open and no client for 30 s announces it when a client connects', async () => {
    const { watcher, pane, state, capture, onQuestion, id } = watching()
    state.device = false
    pane.view = view
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(capture).not.toHaveBeenCalled()
    state.device = true
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('a read in flight as the window ends completes, and announces what it found', async () => {
    const { watcher, pane, capture, onQuestion, id } = watching()
    const slow = deferred<string | null>()
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    capture.mockImplementationOnce(() => slow.promise)
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    pane.view = view
    slow.resolve('pane')
    await vi.advanceTimersByTimeAsync(0)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  // The window's end stops the reads only: what a hook said of the next turn is that turn's, which may start after it.
  it('hook questions noted inside the window outlive its end, and make a cut dialog whole when the turn starts', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { watcher, pane, readsIn, onQuestion, id } = watching()
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(POLL_MS)
    watcher.noteHookQuestions(id, HOOK)
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS * 2)
    expect(await readsIn(POLL_MS * 2)).toBe(0)
    watcher.start(id)
    pane.view = CUT
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onQuestion.mock.calls[0][2][0].q).toBe(REGION)
    watcher.stopAll()
  })
  it('an attach announces a dialog already open at its first read', async () => {
    const { watcher, pane, onQuestion, id } = watching()
    pane.view = view
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('an attach announces a dialog drawn inside its window', async () => {
    const { watcher, pane, onQuestion, id } = watching()
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS - POLL_MS)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
  it('an attach to a session whose turn is open leaves that turn watched until it ends', async () => {
    const { watcher, readsIn, id } = watching()
    watcher.start(id)
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await readsIn(POLL_MS)).toBe(1)
    watcher.stopAll()
  })
  // A dialog the person answers in the terminal (#5479) still drawn as the turn ends waits as a question does: it stays
  // said, once, through the window and past it, and its close is said once when it leaves. Closed at the turn's end and
  // read again in the window, it rang each dial twice.
  it('a dialog still drawn as the turn ends stays open, said once; its leaving later is said once', async () => {
    const { watcher, pane, onDialog, onQuestionGone, readsIn, id } = watching()
    pane.dialog = 'account'
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onDialog).toHaveBeenCalledOnce()
    watcher.linger(id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 4 + KEPT_MS + SLOW_MS)
    expect(onDialog).toHaveBeenCalledOnce()
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(await readsIn(60_000)).toBe(0)
    // Its next turn reads it again, and sees it leave.
    watcher.start(id)
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    pane.dialog = null
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(onDialog).toHaveBeenCalledOnce()
    expect(onQuestionGone).toHaveBeenCalledExactlyOnceWith(id, dialogRequestId(id, 'account'))
    watcher.stopAll()
  })
  // Past its window a question kept open past its turn is read once every 30 s, for 30 minutes at most, while a client
  // is there to tell; a window with no client ends after 10 minutes; a client that joins has both read again.
  /** A question announced in its turn, still drawn as the turn ends, and its window passed: kept, unread. */
  const keptPastWindow = async () => {
    const t = watching()
    t.watcher.start(t.id)
    t.pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    t.watcher.linger(t.id, 'turn')
    await vi.advanceTimersByTimeAsync(AFTER_TURN_MS + POLL_MS * 2)
    return t
  }
  it('a kept question that leaves the pane after its window is closed within 30 s', async () => {
    const { pane, onQuestionGone, readsIn } = await keptPastWindow()
    pane.view = null
    await vi.advanceTimersByTimeAsync(SLOW_MS + POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(await readsIn(60 * 60_000)).toBe(0)
  })
  it('a kept question still drawn is read once every 30 s past its window, and not after 30 minutes', async () => {
    const { onQuestion, onQuestionGone, readsIn } = await keptPastWindow()
    expect(await readsIn(60_000)).toBe(2)
    await vi.advanceTimersByTimeAsync(KEPT_MS)
    expect(await readsIn(60 * 60_000)).toBe(0)
    expect(onQuestionGone).not.toHaveBeenCalled()
    expect(onQuestion).toHaveBeenCalledOnce()
  })
  it('a kept question still drawn as its last slow read misses is closed by the next poll\'s read, not left announced', async () => {
    const { pane, onQuestionGone, readsIn } = await keptPastWindow()
    // Between the last slow read but one and the last.
    await vi.advanceTimersByTimeAsync(KEPT_MS - SLOW_MS / 2)
    pane.view = null
    await vi.advanceTimersByTimeAsync(SLOW_MS + POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    expect(await readsIn(60 * 60_000)).toBe(0)
  })
  it('a client coming while a kept question is read slowly leaves its 30 minutes as they are', async () => {
    const { watcher, readsIn } = await keptPastWindow()
    const before = await readsIn(KEPT_MS / 2)
    watcher.clientCame()
    expect(before + await readsIn(60 * 60_000)).toBe(KEPT_MS / SLOW_MS)
  })
  // M2: a question announced in a window, not kept by a turn's end, is bounded as a kept one is.
  it('a question an attach finds drawn is read slowly past its window, and not after 30 minutes', async () => {
    const { watcher, pane, onQuestion, readsIn, id } = watching()
    pane.view = view
    watcher.linger(id, 'attach')
    expect([await readsIn(60 * 60_000), await readsIn(60 * 60_000)]).toEqual([7 + KEPT_MS / SLOW_MS, 0])
    expect(onQuestion).toHaveBeenCalledOnce()
  })
  it('a dialog an attach finds drawn is read slowly past its window, and not after 30 minutes', async () => {
    const { watcher, pane, onDialog, readsIn, id } = watching()
    pane.dialog = 'account'
    watcher.linger(id, 'attach')
    expect([await readsIn(60 * 60_000), await readsIn(60 * 60_000)]).toEqual([7 + KEPT_MS / SLOW_MS, 0])
    expect(onDialog).toHaveBeenCalledOnce()
  })
  it('a new question a slow read finds is read slowly too, within the same 30 minutes', async () => {
    const { pane, onQuestion, readsIn } = await keptPastWindow()
    pane.view = other
    expect(await readsIn(60_000)).toBe(2)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    expect(2 + await readsIn(60 * 60_000)).toBe(KEPT_MS / SLOW_MS)
  })
  it('a kept question is not read with no client', async () => {
    const { state, readsIn } = await keptPastWindow()
    state.device = false
    expect(await readsIn(NO_CLIENT_MS - POLL_MS)).toBe(0)
  })
  it('a kept question whose session goes while it is read slowly is closed', async () => {
    const { current, onQuestionGone } = await keptPastWindow()
    current.active = false
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(onQuestionGone).toHaveBeenCalledOnce()
  })
  it('a client joining has a kept question no longer read read again, for one window, and said again', async () => {
    const { watcher, onQuestion, readsIn } = await keptPastWindow()
    await vi.advanceTimersByTimeAsync(KEPT_MS + SLOW_MS)
    expect(await readsIn(60_000)).toBe(0)
    watcher.reset()
    expect(await readsIn(AFTER_TURN_MS + POLL_MS)).toBe(7)
    expect(onQuestion).toHaveBeenCalledTimes(2)
    expect(onQuestion.mock.calls[1][1]).toBe(onQuestion.mock.calls[0][1])
    watcher.stopAll()
  })
  it('after 10 minutes with no client a window ends unread, and a client joining starts a new one', async () => {
    const { watcher, state, readsIn, id } = watching()
    state.device = false
    watcher.linger(id, 'attach')
    await vi.advanceTimersByTimeAsync(NO_CLIENT_MS + POLL_MS)
    state.device = true
    expect(await readsIn(60_000)).toBe(0)
    watcher.reset()
    expect(await readsIn(60_000)).toBe(7)
  })
  // A window on this computer is a client as a device is (someoneCanAnswer). It is sent what is open as it attaches
  // (localWsServer.ts), so nothing already said is said again: the reads alone start again.
  it('a window attaching starts a new window for a session read by none, and says nothing already said again', async () => {
    const { watcher, state, pane, readsIn, id, onQuestion } = watching()
    watcher.start(id)
    pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(onQuestion).toHaveBeenCalledTimes(1)
    watcher.linger(id, 'turn')
    state.device = false
    await vi.advanceTimersByTimeAsync(NO_CLIENT_MS + POLL_MS)
    state.device = true
    expect(await readsIn(60_000)).toBe(0)
    watcher.clientCame()
    // The window's 7; the question still drawn, its slow reads follow (above).
    expect(await readsIn(AFTER_TURN_MS + POLL_MS)).toBe(7)
    expect(onQuestion).toHaveBeenCalledTimes(1)
  })
  // The measure of the slow reads: one idle agent with a question kept past its turn, in its first hour and the next.
  // The read at the turn's end is taken as linger is called, so it is not in this count: 7 in the window, 60 slowly.
  it('reads one idle agent with a kept question 67 times in the hour after its turn, 60 of them slowly, and never in the next', async () => {
    const t = watching()
    t.watcher.start(t.id)
    t.pane.view = view
    await vi.advanceTimersByTimeAsync(POLL_MS)
    t.watcher.linger(t.id, 'turn')
    expect([await t.readsIn(60 * 60_000), await t.readsIn(60 * 60_000)]).toEqual([67, 0])
  })
  // The measure of #5326: the reads of one idle attached agent in its first minute, and in each minute after. An attach
  // watched it as an open turn (start), read every POLL_MS forever; it is now watched for the window only.
  it('reads one idle attached agent 7 times in its first minute and never after, where a watch with no end read it 40 times a minute', async () => {
    const before = watching()
    before.watcher.start(before.id)
    expect([await before.readsIn(60_000), await before.readsIn(60_000)]).toEqual([40, 40])
    before.watcher.stopAll()
    const after = watching()
    after.watcher.linger(after.id, 'attach')
    expect([await after.readsIn(60_000), await after.readsIn(60_000)]).toEqual([7, 0])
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
  // Claude Code's view scrolled up over the question told (#6144): it still waits below the edge, so it stays told, said
  // once; back at the bottom it is the same question, in silence. Answered at the computer, it goes as any question.
  it('a question told, its view scrolled up over it, then back: told once, never closed', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }
    const t = watching(asked, { question: null, dialog: 'scrolled' }, { question: null, dialog: 'scrolled' }, asked, asked)
    await t.ticks(6)
    expect(t.calls).toEqual([['question', Q]])
    t.watcher.stopAll()
  })
  it('a question told, its view scrolled up over it as the turn ends, with no client, stays told', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const calls: Array<[string, string]> = [], device = { here: true }
    let pane: PaneAsk = { question: drink, dialog: null }
    const watcher = new QuestionWatcher({ getSession: () => ({ ...row(), sessionId: 's1' }) as RegisteredSession, capture: async () => 'pane',
      hasDevice: () => device.here, readPane: async () => pane,
      onQuestion: (_s, requestId) => { calls.push(['question', requestId]) }, onQuestionGone: (_s, requestId) => { calls.push(['gone', requestId]) } })
    watcher.start('s1')
    await vi.advanceTimersByTimeAsync(POLL_MS)
    device.here = false
    pane = { question: null, dialog: 'scrolled' }
    watcher.linger('s1', 'turn')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual([['question', Q]])
    watcher.stopAll()
  })
  it('a different question that came while its view was scrolled up rings once, back at the bottom', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }
    const snack: QuestionView = { ...drink, question: 'Which snack?' }
    const t = watching(asked, { question: null, dialog: 'scrolled' }, { question: snack, dialog: null }, { question: snack, dialog: null })
    await t.ticks(5)
    expect(t.calls).toEqual([['question', Q], ['question', questionRequestId('s1', snack)]])
    t.watcher.stopAll()
  })
  // Asked while scrolled, the wait rings as the scrolled view once the hook said it waits, then once more as the question,
  // answerable from anywhere. The line alone, with no hook's wait, rings nobody.
  it('a question first seen under a scrolled view rings as it, then as the question back at the bottom', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }
    const t = watching({ question: null, dialog: 'scrolled' }, { question: null, dialog: 'scrolled' }, asked, asked)
    t.watcher.awaitDialog('s1')
    await t.ticks(5)
    const scrolled = dialogRequestId('s1', 'scrolled')
    expect(t.calls).toEqual([['dialog', scrolled, 'scrolled'], ['gone', scrolled], ['question', Q]])
    t.watcher.stopAll()
  })
  // Two notices at most for one wait (the PM): scrolled up and down again before the answer rings nothing a third time.
  it('a question first seen under a scrolled view, then scrolled up and down again, rings twice in all', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }, away: PaneAsk = { question: null, dialog: 'scrolled' }
    const t = watching(away, asked, away, away, asked, asked)
    t.watcher.awaitDialog('s1')
    await t.ticks(7)
    const scrolled = dialogRequestId('s1', 'scrolled')
    expect(t.calls).toEqual([['dialog', scrolled, 'scrolled'], ['gone', scrolled], ['question', Q]])
    t.watcher.stopAll()
  })
  // A wait scrolled over before the daemon or the watch began (Builder07): its hook said it to no one here, and never again.
  it('a scrolled view at a watch\'s first read is told from the line itself, once', async () => {
    const t = watching({ question: null, dialog: 'scrolled' })
    await t.ticks(4)
    expect(t.calls).toEqual([['dialog', dialogRequestId('s1', 'scrolled'), 'scrolled']])
    t.watcher.stopAll()
  })
  it('a scrolled view no hook said waits rings nobody, and a wait said with no ask read is counted, without words', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = watching(NONE, { question: null, dialog: 'scrolled' })
    await t.ticks(4)
    expect(t.calls).toEqual([])
    const u = watching({ question: null, dialog: null })
    u.watcher.awaitDialog('s1')
    await u.ticks(4)
    expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('no ask read'))).toEqual(['[question] wait said, no ask read · claude · 1'])
    t.watcher.stopAll(); u.watcher.stopAll()
  })
  it('a question told, answered at the computer after its view was scrolled up over it, is closed', async () => {
    const asked: PaneAsk = { question: drink, dialog: null }
    const t = watching(asked, { question: null, dialog: 'scrolled' }, asked, NONE, NONE)
    await t.ticks(6)
    expect(t.calls).toEqual([['question', Q], ['gone', Q]])
    t.watcher.stopAll()
  })
  it('a dialog of another kind in its place closes it first', async () => {
    const t = watching(DIALOG, { question: null, dialog: 'trust' })
    await t.ticks(4)
    const trust = dialogRequestId('s1', 'trust')
    expect(t.calls).toEqual([['dialog', D, 'account'], ['gone', D], ['dialog', trust, 'trust']])
    t.watcher.stopAll()
  })
  it('the turn\'s end keeps a dialog still drawn open, said once; a stop closes it', async () => {
    const t = watching(DIALOG)
    await t.ticks(1)
    t.watcher.linger('s1', 'turn')
    await t.ticks(3)
    expect(t.calls).toEqual([['dialog', D, 'account']])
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
  // Its card stays told while Claude Code's view is scrolled up over it (#6144): an answer from afar types nothing, and says
  // why in the card's place.
  it('an answer to a question under a scrolled view types nothing, and says to scroll down', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
    const controller = new AskQuestionController({ getSession: () => ({ ...row(), sessionId: 's1' }) as RegisteredSession,
      capture: async () => 'pane', readQuestion: async () => 'scrolled' as const, sendKey, sendText, wait: async () => {},
      questionControlFor: () => undefined })
    expect(await controller.answer({ requestId: Q, sessionId: 's1', answers: { 'Which drink?': 'Tea' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Scroll down to answer' })
    expect(sendKey).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
  })

  // Claude Code's permission or question over a draft in its box (2.1.358, #6173): its own screens, read by its own reader.
  // Its hook said it waits; the dialog stands, so the wait does too, told once as a dialog to answer on the computer under
  // an id of its own. The box cleared, its words come on that id: one alert in all. Nothing of the box leaves.
  const ownScreen = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
  const overDraft = (screens: string[], { asking = () => 'toolu_1' as string | null } = {}) => {
    vi.useFakeTimers()
    const said = vi.spyOn(console, 'log').mockImplementation(() => {}), warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const current = { ...row(), sessionId: 's1' } as RegisteredSession
    const calls: Array<[string, string, string?]> = [], frames: unknown[] = []
    const now = { screen: screens[0]! }
    const readPane = vi.fn(async (): Promise<PaneAsk> => {
      const { question, dialog } = screenFor('claude').inspect(now.screen)
      return { question, dialog }
    })
    const onQuestion = vi.fn((_s: string, requestId: string, ...rest: unknown[]) => { calls.push(['question', requestId]); frames.push(rest) })
    const onDialog = vi.fn((_s: string, requestId: string, dialog: string) => { calls.push(['dialog', requestId, dialog]) })
    const onQuestionGone = vi.fn((_s: string, requestId: string) => { calls.push(['gone', requestId]) })
    const onClear = vi.fn((_s: string) => { calls.push(['clear', 's1']) })
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => 'pane', hasDevice: () => true, asking,
      readPane, onQuestion, onDialog, onQuestionGone, onClear })
    watcher.start('s1')
    const words = () => JSON.stringify([calls, frames, said.mock.calls, warned.mock.calls])
    return { watcher, now, calls, words, ticks: (n: number) => vi.advanceTimersByTimeAsync(POLL_MS * n) }
  }
  it.each([['permission'], ['question']])('a %s over a draft keeps its hook\'s wait, told once; the box cleared, its words come on that id', async (kind) => {
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')])
    await t.ticks(1)
    t.now.screen = ownScreen(`draft-${kind}-2.1.358-80x24`)
    t.watcher.awaitDialog('s1')
    await t.ticks(8)
    const id = t.calls[0]?.[1]
    expect(t.calls).toEqual([['dialog', expect.stringMatching(/^q_[0-9a-f]{8}$/), 'draft']])
    t.now.screen = ownScreen(`draft-${kind}-cleared-2.1.358-80x24`)
    await t.ticks(4)
    expect(t.calls).toEqual([['dialog', id, 'draft'], ['question', id]])
    expect(t.words()).not.toContain('made-up sentence')
    t.watcher.stopAll()
  })
  // A plan to approve is not drawn while a draft stands in the box, only a sentence that it waits (#6222): its hook's wait was
  // taken back after two reads, and nobody was told.
  it.each([['cleared'], ['sent']])('a plan behind a draft keeps its hook\'s wait, told once as long as the draft stands; the box %s, the plan comes on that id', async (how) => {
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')])
    await t.ticks(1)
    t.now.screen = ownScreen('draft-plan-effort-2.1.358-80x24')
    t.watcher.awaitDialog('s1')
    await t.ticks(4)
    t.now.screen = ownScreen('draft-plan-2.1.358-80x24')
    await t.ticks(4)
    const id = t.calls[0]?.[1]
    expect(t.calls).toEqual([['dialog', expect.stringMatching(/^q_[0-9a-f]{8}$/), 'draft']])
    t.now.screen = ownScreen(`draft-plan-${how}-2.1.358-80x24`)
    await t.ticks(4)
    expect(t.calls).toEqual([['dialog', id, 'draft'], ['question', id]])
    expect(t.words()).not.toContain('made-up sentence')
    t.watcher.stopAll()
  })
  // From the box's last word gone to the plan drawn it takes Claude Code 1.5 s (2.1.358), as long as from one read to the next:
  // two reads can find neither. Closed on them, the same wait rang a second time.
  describe('a plan behind a draft, one wait', () => {
    const LINE = 'draft-plan-2.1.358-80x24', WHOLE = 'draft-plan-cleared-2.1.358-80x24', IDLE = 'multiline-draft-2.1.358-40x24'
    /** The plan's sentence told under its id, by its hook. */
    const told = async () => {
      const asked = { now: 'toolu_1' }
      const t = overDraft([ownScreen(IDLE)], { asking: () => asked.now })
      await t.ticks(1)
      const shows = async (name: string, reads: number) => { t.now.screen = ownScreen(name); await t.ticks(reads) }
      t.watcher.awaitDialog('s1')
      await shows(LINE, 2)
      return { ...t, asked, shows, id: t.calls[0]![1] }
    }
    it.each([['clearing', 'cleared'], ['sending', 'sent']])('rings once, two reads between its sentence and itself: %s', async (between, whole) => {
      const t = await told()
      await t.shows(`draft-plan-${between}-2.1.358-80x24`, 2)
      await t.shows(`draft-plan-${whole}-2.1.358-80x24`, 3)
      expect(t.calls).toEqual([['dialog', t.id, 'draft'], ['question', t.id]])
      t.watcher.stopAll()
    })
    it('rings once, its draft cleared and typed again and again', async () => {
      const t = await told()
      for (let n = 0; n < 3; n += 1) {
        await t.shows('draft-plan-clearing-2.1.358-80x24', 2)
        await t.shows(LINE, 2)
      }
      await t.shows(WHOLE, 2)
      expect(t.calls).toEqual([['dialog', t.id, 'draft'], ['question', t.id]])
      t.watcher.stopAll()
    })
    it('closes on the third read with nothing of it', async () => {
      const t = await told()
      await t.shows(IDLE, 2)
      expect(t.calls).toHaveLength(1)
      await t.shows(IDLE, 1)
      expect(t.calls).toEqual([['dialog', t.id, 'draft'], ['gone', t.id]])
      t.watcher.stopAll()
    })
    // Answered, its call has settled: whatever asks next is another wait.
    it.each([['the next plan, behind a draft', LINE, 'dialog'], ['the next plan, the same words', WHOLE, 'question'], ['a permission', 'draft-permission-cleared-2.1.358-80x24', 'question'],
      ['a permission over a draft', 'draft-permission-2.1.358-80x24', 'dialog']])('answered, %s rings anew', async (_what, next, as) => {
      const t = await told()
      await t.shows(WHOLE, 2)
      t.asked.now = 'toolu_2'
      await t.shows(IDLE, 2)
      expect(t.calls).toEqual([['dialog', t.id, 'draft'], ['question', t.id], ['gone', t.id]])
      t.watcher.awaitDialog('s1')
      await t.shows(next, 2)
      expect(t.calls.slice(3)).toEqual([[as, expect.not.stringMatching(t.id), ...(as === 'dialog' ? ['draft'] : [])]])
      t.watcher.stopAll()
    })
  })
  it.each([['form'], ['url']])('an MCP server\'s %s over a draft keeps its hook\'s wait, told once as long as the draft stands', async (what) => {
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')])
    await t.ticks(1)
    t.now.screen = ownScreen(`draft-${what}-effort-2.1.358-80x24`)
    t.watcher.awaitDialog('s1')
    await t.ticks(8)
    expect(t.calls).toEqual([['dialog', expect.stringMatching(/^q_[0-9a-f]{8}$/), 'draft']])
    t.watcher.stopAll()
  })
  // The box cleared, the form is drawn as the dialog it is, answered on the computer: the same wait, so the same id.
  it.each([
    ['the same wait', () => 'turn|1' as string | null, 'turn|1' as string | null, true],
    ['another, its call settled since', () => 'turn|1', 'turn|2', false],
    ['no knowing', () => null, null, false],
  ])('a form over a draft, the box cleared, comes on its id only as %s', async (_what, before, after, same) => {
    let asking = before()
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')], { asking: () => asking })
    await t.ticks(1)
    t.now.screen = ownScreen('draft-form-effort-2.1.358-80x24')
    t.watcher.awaitDialog('s1')
    await t.ticks(2)
    const id = t.calls[0]![1]
    asking = after
    t.now.screen = ownScreen('draft-form-clearing-2.1.358-80x24')
    await t.ticks(1)
    t.now.screen = ownScreen('draft-form-cleared-2.1.358-80x24')
    await t.ticks(4)
    expect(t.calls).toEqual(same ? [['dialog', id, 'draft'], ['dialog', id, 'mcp_input']]
      : [['dialog', id, 'draft'], ['gone', id], ['dialog', expect.stringMatching(/^d_/), 'mcp_input']])
    // Answered, it closes on two reads as any dialog does.
    t.now.screen = ownScreen('multiline-draft-2.1.358-40x24')
    await t.ticks(2)
    expect(t.calls.at(-1)).toEqual(['gone', t.calls.at(-2)![1]])
    t.watcher.stopAll()
  })
  it('a permission over a draft whose call moved before the box was cleared: the first closes, the next is its own', async () => {
    const asked = { now: 'toolu_1' }
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')], { asking: () => asked.now })
    await t.ticks(1)
    t.now.screen = ownScreen('draft-permission-2.1.358-80x24')
    t.watcher.awaitDialog('s1')
    await t.ticks(3)
    const id = t.calls[0]?.[1]
    asked.now = 'toolu_2'
    t.now.screen = ownScreen('draft-permission-cleared-2.1.358-80x24')
    await t.ticks(3)
    expect(t.calls).toEqual([['dialog', id, 'draft'], ['gone', id], ['question', expect.not.stringMatching(id!)]])
    t.watcher.stopAll()
  })
  it('a draft typed over a question told rings nothing, and the box cleared it is the same question', async () => {
    const t = overDraft([ownScreen('draft-question-cleared-2.1.358-80x24')])
    await t.ticks(2)
    const id = t.calls[0]?.[1]
    t.now.screen = ownScreen('draft-question-2.1.358-80x24')
    await t.ticks(6)
    t.now.screen = ownScreen('draft-question-cleared-2.1.358-80x24')
    await t.ticks(3)
    expect(t.calls).toEqual([['question', id]])
    t.watcher.stopAll()
  })
  it('a permission told whole, then a draft over it, its call the same: the same one, nothing rings', async () => {
    const t = overDraft([ownScreen('draft-permission-cleared-2.1.358-80x24')])
    await t.ticks(2)
    t.now.screen = ownScreen('draft-permission-2.1.358-80x24')
    await t.ticks(3)
    t.now.screen = ownScreen('draft-permission-cleared-2.1.358-80x24')
    await t.ticks(3)
    expect(t.calls).toEqual([['question', t.calls[0]![1]]])
    t.watcher.stopAll()
  })
  it('a dialog over a draft no hook said waits rings nobody past a watch\'s first read', async () => {
    const t = overDraft([ownScreen('multiline-draft-2.1.358-40x24')])
    await t.ticks(1)
    t.now.screen = ownScreen('draft-permission-2.1.358-80x24')
    await t.ticks(6)
    expect(t.calls).toEqual([])
    t.watcher.stopAll()
  })
  it('an answer to a question over a draft types nothing, and says to clear the message', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
    const controller = new AskQuestionController({ getSession: () => ({ ...row(), sessionId: 's1' }) as RegisteredSession,
      capture: async () => 'pane', readQuestion: async () => 'draft' as const, sendKey, sendText, wait: async () => {},
      questionControlFor: () => undefined })
    expect(await controller.answer({ requestId: Q, sessionId: 's1', answers: { 'Which drink?': 'Tea' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Clear your message to answer' })
    expect(sendKey).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
  })
  // Nothing to press for a plan behind a draft, or a server's form over one: a key would go into the box (#6222).
  it.each([['a plan behind', 'plan'], ['a form over', 'form'], ['a URL to open over', 'url-effort']])('an answer to %s a draft types nothing, and says to clear the message', async (_what, name) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true), read = screenFor('claude').inspect(ownScreen(`draft-${name}-2.1.358-80x24`))
    expect(read.question).toBeNull()
    const controller = new AskQuestionController({ getSession: () => ({ ...row(), sessionId: 's1' }) as RegisteredSession,
      capture: async () => 'pane', readQuestion: async () => (read.dialog === 'draft' ? read.dialog : null), sendKey, sendText, wait: async () => {},
      questionControlFor: () => undefined })
    expect(await controller.answer({ requestId: Q, sessionId: 's1', answers: { 'Would you like to proceed?': 'Yes, manually approve edits' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Clear your message to answer' })
    expect(sendKey).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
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
        rows: cache(4)[0].options.map((label, i) => option(String(i + 1), label)), typeRow: option('5', typeRow), mark: expect.stringMatching(/^[0-9a-f]{8}$/) })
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
  const ASKING = '1766538000000|toolu_1'
  const session = (engine: RegisteredSession['engine'] = 'claude') => ({ agentId: 'a1', sessionId: 's1', engine, active: true }) as RegisteredSession
  const tick = (w: QuestionWatcher) => (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
  // A watcher whose reads find `views` in turn, then the last one again.
  const watching = (views: PaneView[], engine: RegisteredSession['engine'] = 'claude') => {
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: views.at(-1)!, dialog: null }))
    for (const view of views) readPane.mockResolvedValueOnce({ question: view, dialog: null })
    const onQuestion = vi.fn()
    const w = new QuestionWatcher({ getSession: () => session(engine), capture: async () => 'pane', hasDevice: () => true, readPane, onQuestion, asking: () => ASKING })
    return { w, onQuestion }
  }
  // A controller whose reads find `views` in turn, then no dialog: the answer went in.
  const answering = (views: PaneView[], hookQuestions: AskQuestionDeps['hookQuestions'], engine: RegisteredSession['engine'] = 'claude', held?: QuestionWatcher) => {
    const apply = vi.fn(async (_step: unknown) => true)
    const readQuestion = vi.fn(async (): Promise<PaneView> => null)
    for (const view of views) readQuestion.mockResolvedValueOnce(view)
    const controller = new AskQuestionController({ getSession: () => session(engine), capture: async () => 'pane', readQuestion,
      sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
      questionControlFor: () => ({ apply }), hookQuestions, asking: () => ASKING, heldRequestId: (id, view) => held?.heldRequestId(id, view) })
    return { controller, apply }
  }
  const quiet = () => { vi.spyOn(console, 'warn').mockImplementation(() => {}); return vi.spyOn(console, 'log').mockImplementation(() => {}) }
  const lines = (log: ReturnType<typeof quiet>) => log.mock.calls.map(([line]) => String(line))
  // Named by the dialog as the screen has it (#6153).
  const ID = questionRequestId('s1', CUT, ASKING)
  const ASKED = [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }]
  // The person scrolled: row 2 is in view now, the rows' numbers unchanged.
  const SCROLLED: QuestionView = { ...CUT, rows: [option('2', 'eu-west-1'), ...CUT.rows] }

  // #6166: a dialog drawn in part (its last line) that more than one open hook question fits, the same end and choices
  // in other words, is joined to none: it is told as cut, to answer on the computer. One that fits joins as before.
  describe('a part that two hook questions fit', () => {
    const LAST: QuestionView = { ...WHOLE, question: 'should the deploy use?' }
    const ZONE = 'Which zone should the deploy use?'
    const TWO = [HOOK[0], { question: ZONE, options: HOOK[0].options }]
    const watchingDialogs = (view: QuestionView) => {
      const onQuestion = vi.fn(), onDialog = vi.fn()
      const w = new QuestionWatcher({ getSession: () => session(), capture: async () => 'pane', hasDevice: () => true,
        readPane: async () => ({ question: view, dialog: null }), onQuestion, onDialog, asking: () => ASKING })
      ;(w as unknown as { watch: (id: string) => boolean }).watch('s1')
      return { w, onQuestion, onDialog }
    }

    it.each([['its last line', LAST], ['nothing of its words', CUT]])('drawn with %s: told as cut, joined to neither', async (_, view) => {
      const log = quiet()
      const { w, onQuestion, onDialog } = watchingDialogs(view)
      w.noteHookQuestions('s1', TWO)
      for (let i = 0; i < 3; i++) await tick(w)
      expect(onQuestion).not.toHaveBeenCalled()
      expect(onDialog.mock.calls.map(([, , dialog]) => dialog)).toEqual(['cut'])
      expect(lines(log)).toContain('[question] s1 cut dialog not announced · more than one hook question matches')
      w.stopAll()
    })

    it('one fitting: joined with its words, as before', async () => {
      quiet()
      const { w, onQuestion, onDialog } = watchingDialogs(LAST)
      w.noteHookQuestions('s1', [HOOK[0], { question: ZONE, options: ['a', 'b', 'c', 'd'] }])
      for (let i = 0; i < 3; i++) await tick(w)
      expect(onDialog).not.toHaveBeenCalled()
      expect(onQuestion).toHaveBeenCalledOnce()
      expect(onQuestion.mock.calls[0][2]).toMatchObject([{ q: REGION }])
      w.stopAll()
    })
  })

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
    const { controller, apply } = answering([SCROLLED], () => HOOK, 'claude', w)
    expect(await controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1') }, undefined)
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
    expect(picked.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1') }, undefined)
    expect(hookQuestions).toHaveBeenCalledWith('s1')
    // The form reviewed on a device: the question as announced, every option the hook's.
    const reviewed = answering([CUT], () => HOOK)
    expect(await reviewed.controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'us-east-1' },
      expectedQuestions: ASKED, selectedLabels: { [REGION]: ['us-east-1'] } })).toEqual({ ok: true })
    expect(reviewed.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('1', 'us-east-1') }, undefined)
    // Words that name no option go to Claude Code's own Type something row.
    const typed = answering([CUT], () => HOOK)
    expect(await typed.controller.answer({ requestId: ID, sessionId: 's1', answers: { [REGION]: 'me-central-1' } })).toEqual({ ok: true })
    expect(typed.apply).toHaveBeenCalledExactlyOnceWith({ kind: 'text', row: option('5', 'Type something.'), text: 'me-central-1' }, undefined)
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
    expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('4', 'sa-east-1') }, undefined)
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
    const asked = [{ key: LONG, q: LONG, options: CACHE[0].options, multi: false, canText: true }]

    it('is one question under one id, in its hook\'s words, whichever way the pane goes', async () => {
      quiet()
      expect(whole).toMatchObject({ question: 'and the relay, now and next week?' })
      for (const views of [[cut, whole, cut], [whole, cut, whole]]) {
        const { w, onQuestion } = watching(views)
        w.noteHookQuestions('s1', CACHE)
        await tick(w); await tick(w); await tick(w)
        expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', expect.any(String), asked, { permission: false, dialog: LONG })
      }
    })

    it('takes the answer to the cut dialog\'s id once the dialog is whole, and the other way', async () => {
      quiet()
      for (const [told, view] of [[cut, whole], [whole, cut]]) {
        const { w, onQuestion } = watching([told])
        w.noteHookQuestions('s1', CACHE)
        await tick(w)
        const { controller, apply } = answering([view], () => CACHE, 'claude', w)
        expect(await controller.answer({ requestId: onQuestion.mock.calls[0][1], sessionId: 's1', answers: { [LONG]: 'Postgres' },
          expectedQuestions: asked, selectedLabels: { [LONG]: ['Postgres'] } })).toEqual({ ok: true })
        expect(apply).toHaveBeenCalledExactlyOnceWith({ kind: 'select', row: option('2', 'Postgres') }, undefined)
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

// Claude Code 2.1.347's own safety prompt on `rm -rf "$X"/*`, in bypass mode, counts down to an automatic block: the
// clock ticks every second, and the pane's width decides where it and the reason wrap. One such dialog was announced as
// 80 questions in 2 minutes (#5599). Real captures, engines/claude/__fixtures__/README.md.
// A question cut at its top by a short pane, with no words of a hook to make it whole (#6154): told as one to answer on
// the computer once it stood through a second read, and its words, read whole later, on the same id, so nothing rings
// again. Codex has no hook words at all; Claude Code's are joined first, as before.
// Codex's pane is read again once its record is, and can have another width by then (#6258).
describe('a read of the pane that fails while an answer goes in', () => {
  const card = { kind: 'question', question: 'Approve command: npm test', command: 'npm test', whole: true, multi: false, review: false, permission: true,
    rows: [{ number: '1', label: 'Yes, proceed (y)', checked: false }, { number: '2', label: 'No (esc)', checked: false }] } as unknown as QuestionView
  /** [reads]: what each read of the pane gives, an Error thrown; the last again and again. */
  const answering = async (...reads: Array<PaneView | Error>) => {
    const apply = vi.fn(async () => true); let read = 0
    const controller = new AskQuestionController({ getSession: () => ({ agentId: 'a1', sessionId: 's1', engine: 'codex', active: true }) as RegisteredSession,
      capture: async () => 'pane', sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => () => {}, wait: async () => {},
      questionControlFor: () => ({ apply }) as never,
      readQuestion: async () => { const now = reads[Math.min(read++, reads.length - 1)]; if (now instanceof Error) throw now; return now } })
    return { said: await controller.answer({ agentId: 'a1', answers: { [card.question]: 'Yes, proceed (y)' } }), apply }
  }
  const FAILED = new Error('PANE_UNREAD')

  it.each<[string, Array<PaneView | Error>]>([
    ['before its key', [FAILED, card, null]],
    ['after its key', [card, FAILED, null]],
    ['twice, and once more later', [FAILED, FAILED, card, FAILED, null]],
  ])('is read again: %s', async (_when, reads) => {
    const { said, apply } = await answering(...reads)
    expect(said).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledOnce()
  })

  it('is said after three in a row, nothing typed', async () => {
    const { said, apply } = await answering(FAILED)
    expect(said).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The question could not be read.' })
    expect(apply).not.toHaveBeenCalled()
  })
})

// The engine's record can be read a moment after its dialog (#6258).
describe('a command told with its yes left to the computer, then known whole', () => {
  const rows = [{ number: '1', label: 'Yes, proceed (y)', checked: false }, { number: '2', label: 'No (esc)', checked: false }]
  const known = { kind: 'question', question: 'Approve command: npm test', command: 'npm test', whole: true, rows, multi: false,
    review: false, permission: true, dialog: 'npm test' } as unknown as QuestionView
  const held = { ...known, whole: false, rows: [{ ...rows[0], onComputer: true as const }, rows[1]] }
  const watching = (views: PaneView[]) => {
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: views.at(-1)!, dialog: null }))
    for (const view of views) readPane.mockResolvedValueOnce({ question: view, dialog: null })
    const onQuestion = vi.fn(), onQuestionGone = vi.fn()
    const w = new QuestionWatcher({ getSession: () => ({ agentId: 'a1', sessionId: 's1', engine: 'codex', active: true }) as RegisteredSession,
      capture: async () => 'pane', hasDevice: () => true, readPane, onQuestion, onQuestionGone })
    ;(w as unknown as { watch: (id: string) => boolean }).watch('s1')
    return { w, onQuestion, onQuestionGone, tick: () => (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1') }
  }
  const told = (onQuestion: ReturnType<typeof vi.fn>) => onQuestion.mock.calls.map(([, , [asked], detail]) => [asked.options[0], detail.whole])

  it('is told again once on its id, its yes free', async () => {
    const { w, onQuestion, onQuestionGone, tick } = watching([held, held, known, known, held, known])
    for (let read = 0; read < 7; read++) await tick()
    expect(told(onQuestion)).toEqual([['Yes, proceed (y) (answer on the computer)', false], ['Yes, proceed (y)', true]])
    expect(onQuestion.mock.calls[1][1]).toBe(onQuestion.mock.calls[0][1])
    expect(onQuestionGone).not.toHaveBeenCalled()
    w.stopAll()
  })

  // A command over several rows leaves its `don't ask again` to the computer in any case (#6253).
  it('is told again so where another of its rows stays the computer\'s', async () => {
    const always = { number: '2', label: "Yes, and don't ask again (p)", checked: false, onComputer: true as const }, no = { ...rows[1], number: '3' }
    const { w, onQuestion, tick } = watching([held, held, known, known].map((view) => ({ ...view, rows: [view.rows[0], always, no] }) as QuestionView))
    for (let read = 0; read < 6; read++) await tick()
    expect(told(onQuestion)).toEqual([['Yes, proceed (y) (answer on the computer)', false], ['Yes, proceed (y)', true]])
    expect(onQuestion.mock.calls[1][1]).toBe(onQuestion.mock.calls[0][1])
    expect(onQuestion.mock.calls[1][2][0].options[1]).toBe("Yes, and don't ask again (p) (answer on the computer)")
    w.stopAll()
  })
})

describe('a cut question nobody can tell whole (#6154)', () => {
  const session = (engine: RegisteredSession['engine']) => ({ agentId: 'a1', sessionId: 's1', engine, active: true }) as RegisteredSession
  const tick = (w: QuestionWatcher) => (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
  /** A watched session whose reads find `views` in turn, then the last one again. */
  const watching = (views: PaneView[], engine: RegisteredSession['engine'] = 'codex',
    records: Pick<QuestionWatcherDeps, 'asking' | 'questionOpen'> = {}) => {
    const readPane = vi.fn(async (): Promise<PaneAsk> => ({ question: views.at(-1)!, dialog: null }))
    for (const view of views) readPane.mockResolvedValueOnce({ question: view, dialog: null })
    const onQuestion = vi.fn(), onDialog = vi.fn(), onQuestionGone = vi.fn()
    const w = new QuestionWatcher({ getSession: () => session(engine), capture: async () => 'pane', hasDevice: () => true, readPane,
      onQuestion, onDialog, onQuestionGone, ...records })
    ;(w as unknown as { watch: (id: string) => boolean }).watch('s1')
    made.push(w)
    return { w, onQuestion, onDialog, onQuestionGone }
  }
  const ASKED = [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }]
  const told = (onDialog: ReturnType<typeof vi.fn>) => onDialog.mock.calls.map(([, id, dialog]) => [id, dialog])
  const made: QuestionWatcher[] = []
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { for (const w of made.splice(0)) w.stopAll() })

  for (const engine of ['codex', 'claude'] as const) {
    it(`${engine}: told once it stood through a second read, then its words on the same id with no close`, async () => {
      const { w, onQuestion, onDialog, onQuestionGone } = watching([CUT, CUT, CUT, WHOLE], engine)
      await tick(w)
      expect(onDialog).not.toHaveBeenCalled()
      await tick(w); await tick(w)
      expect(told(onDialog)).toEqual([[expect.stringMatching(/^q_/), 'cut']])
      const id = onDialog.mock.calls[0][1]
      await tick(w); await tick(w)
      expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', id, ASKED, { permission: false, dialog: REGION })
      expect(onQuestionGone).not.toHaveBeenCalled()
      expect(onDialog).toHaveBeenCalledOnce()
    })
  }

  // An id of its own each time it is told, never of its rows (below): a daemon started again over it tells it anew, one
  // alert more. Its words, read whole, keep the id told, and an answer to it is checked against it.
  it('the cut card has an id of its own, another after a restart, and its whole words keep it', async () => {
    const before = watching([CUT, CUT])
    await tick(before.w); await tick(before.w)
    const id = before.onDialog.mock.calls[0][1]
    expect(id).not.toBe(questionRequestId('s1', CUT))
    const again = watching([CUT, CUT, WHOLE])
    await tick(again.w); await tick(again.w)
    const told = again.onDialog.mock.calls[0][1]
    expect(told).not.toBe(id)
    await tick(again.w)
    expect(again.onQuestion.mock.calls[0][1]).toBe(told)
    expect(again.w.heldRequestId('s1', WHOLE)).toBe(told)
  })

  // As #6153 names a dialog by the screen: one with a mark whose place is drawn may be a subagent's, as Claude Code draws a
  // fork's question as its lead's. While the lead has no question of its own open, its records say nothing of it; with
  // one open, the asking is held with a word of the daemon's own, so a restart names it anew.
  const MARKED = { mark: 'm1', place: 1 }
  it('a cut question in doubt, the lead with none of its own open: its id is not of the lead\'s asking, and its words keep it', async () => {
    const records = { asking: () => 'toolu_lead', questionOpen: () => false }
    const cut = { ...CUT, ...MARKED }, whole = { ...WHOLE, ...MARKED }
    const { w, onDialog, onQuestion } = watching([cut, cut, whole], 'claude', records)
    await tick(w); await tick(w)
    const id = onDialog.mock.calls[0][1]
    expect(id).not.toBe(questionRequestId('s1', cut, 'toolu_lead'))
    await tick(w)
    expect(onQuestion.mock.calls[0][1]).toBe(id)
    expect(w.heldRequestId('s1', whole)).toBe(id)
  })

  it('a cut question in doubt, the lead\'s own open: a new id over a restart, and its words keep the one told', async () => {
    const records = { asking: () => 'toolu_lead', questionOpen: () => true }
    const cut = { ...CUT, ...MARKED }, whole = { ...WHOLE, ...MARKED }
    const before = watching([cut, cut, whole], 'claude', records)
    await tick(before.w); await tick(before.w)
    const id = before.onDialog.mock.calls[0][1]
    expect(id).not.toBe(questionRequestId('s1', cut, 'toolu_lead'))
    await tick(before.w)
    expect(before.onQuestion.mock.calls[0][1]).toBe(id)
    expect(before.w.heldRequestId('s1', whole)).toBe(id)
    const again = watching([cut, cut], 'claude', records)
    await tick(again.w); await tick(again.w)
    expect(again.onDialog.mock.calls[0][1]).not.toBe(id)
  })

  it('a cut question read whole under another asking is the next one: the first closes', async () => {
    const records = (asking: { now: string }) => ({ asking: () => asking.now, questionOpen: () => false })
    const asking = { now: 'toolu_1' }
    const { w, onDialog, onQuestion, onQuestionGone } = watching([CUT, CUT, WHOLE], 'claude', records(asking))
    await tick(w); await tick(w)
    const id = onDialog.mock.calls[0][1]
    asking.now = 'toolu_2'
    await tick(w)
    expect(onQuestionGone).toHaveBeenCalledWith('s1', id)
    expect(onQuestion.mock.calls[0][1]).not.toBe(id)
  })

  // Nothing of the cut card is kept over a restart: drawn whole at the new daemon's first reads, the question is a new
  // one under its own words' id, the one ring more of any question whose id a restart changes.
  it('told cut, the daemon started again, then drawn whole: two alerts in all', async () => {
    const before = watching([CUT, CUT])
    await tick(before.w); await tick(before.w)
    const after = watching([WHOLE])
    await tick(after.w); await tick(after.w)
    const ids = [...before.onDialog.mock.calls, ...after.onQuestion.mock.calls].map(([, id]) => id)
    expect(ids).toEqual([expect.stringMatching(/^q_/), questionRequestId('s1', WHOLE)])
    expect(ids[0]).not.toBe(ids[1])
    expect(after.onDialog).not.toHaveBeenCalled()
  })

  // Builder07's review: that the cut card was told is held on the watch with its id, not in what a join or one blank read
  // clears. A device that joins is told it again on its id; its words, read whole after, keep it.
  it('a device that joins while it is cut is told it again on its id, and its words keep it', async () => {
    const { w, onQuestion, onDialog } = watching([CUT, CUT, CUT, WHOLE])
    await tick(w); await tick(w)
    const id = onDialog.mock.calls[0][1]
    w.reset()
    await tick(w)
    expect(told(onDialog)).toEqual([[id, 'cut'], [id, 'cut']])
    await tick(w)
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', id, ASKED, { permission: false, dialog: REGION })
  })

  it('one blank read between, then its words: on its id still', async () => {
    const { w, onQuestion, onDialog, onQuestionGone } = watching([CUT, CUT, null, WHOLE])
    for (let i = 0; i < 4; i++) await tick(w)
    expect(onQuestion.mock.calls[0][1]).toBe(onDialog.mock.calls[0][1])
    expect(onQuestionGone).not.toHaveBeenCalled()
  })

  // Question 1 told whole, answered at the computer, then question 2 of the same ask cut, with no read between: the rows
  // in view decide it. Rows that can't be question 1's by number and words are another question; rows that could be its
  // own are a scroll of it, which never rings.
  const SECOND: QuestionView = { ...CUT, rows: [option('2', 'medium'), option('3', 'large'), option('4', 'Type something.')] }
  it('question 2 cut after question 1 told whole: question 1 is closed and the cut one told', async () => {
    const { w, onQuestion, onDialog, onQuestionGone } = watching([WHOLE, SECOND, SECOND])
    for (let i = 0; i < 3; i++) await tick(w)
    const first = onQuestion.mock.calls[0][1]
    expect(onQuestionGone).toHaveBeenCalledExactlyOnceWith('s1', first)
    expect(told(onDialog)).toEqual([[expect.not.stringMatching(first), 'cut']])
    // A device that joins is told the cut one, not question 1.
    w.reset(); await tick(w)
    expect(onDialog).toHaveBeenCalledTimes(2)
    expect(onQuestion).toHaveBeenCalledOnce()
  })

  // Told cut, its rows are only those it showed: a scroll shows others of its own. Another number's other words are another
  // question; more rows of its own are not.
  it('question 1 told cut, question 2 cut: question 2 told in its place; question 1 scrolled: nothing', async () => {
    const OTHER: QuestionView = { ...CUT, rows: [option('3', 'large'), option('4', 'huge'), option('5', 'Type something.')] }
    const next = watching([CUT, CUT, OTHER, OTHER])
    for (let i = 0; i < 4; i++) await tick(next.w)
    const [[, first], [, second]] = next.onDialog.mock.calls
    expect(second).not.toBe(first)
    expect(next.onQuestionGone).toHaveBeenCalledExactlyOnceWith('s1', first)
    const scrolled = watching([CUT, CUT, { ...CUT, rows: [option('2', 'eu-west-1'), ...CUT.rows] }, CUT])
    for (let i = 0; i < 4; i++) await tick(scrolled.w)
    expect(scrolled.onDialog).toHaveBeenCalledOnce()
    expect(scrolled.onQuestionGone).not.toHaveBeenCalled()
  })

  // Builder07's second read. Words being typed stand in the row for one's own words: its number is that row's,
  // whatever the words.
  const typing = (words: string): QuestionView => ({ ...CUT, rows: CUT.rows.map((row) => row.number === '5' ? { ...row, label: words } : row) })
  it('words typed in its own row over a question told whole or cut ring nothing', async () => {
    const whole = watching([WHOLE, typing('Mango'), typing('Mango'), typing('Mango and kiwi'), typing('Mango and kiwi')])
    for (let i = 0; i < 5; i++) await tick(whole.w)
    expect(whole.onQuestion).toHaveBeenCalledOnce()
    expect(whole.onDialog).not.toHaveBeenCalled()
    expect(whole.onQuestionGone).not.toHaveBeenCalled()
    const cut = watching([CUT, CUT, typing('Mango'), typing('Mango'), typing('Mango and kiwi'), typing('Mango and kiwi')])
    for (let i = 0; i < 6; i++) await tick(cut.w)
    expect(cut.onDialog).toHaveBeenCalledOnce()
    expect(cut.onQuestionGone).not.toHaveBeenCalled()
  })

  it('read no more, then a device joins: the cut one is told again on its id, and its words keep it', async () => {
    const { w, onQuestion, onDialog } = watching([CUT, CUT, CUT, WHOLE])
    await tick(w); await tick(w)
    const id = onDialog.mock.calls[0][1]
    // Its slow reads spent: the watch ends, the question stays held.
    const inner = w as unknown as { unwatch: (s: string) => void; kept: Map<string, string>; lastId: Map<string, string> }
    inner.unwatch('s1'); inner.kept.set('s1', inner.lastId.get('s1')!)
    w.reset()
    await tick(w)
    expect(told(onDialog)).toEqual([[id, 'cut'], [id, 'cut']])
    await tick(w)
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith('s1', id, ASKED, { permission: false, dialog: REGION })
  })

  it('told cut with no row in view, another question read whole is a new one', async () => {
    const NEXT: QuestionView = { ...WHOLE, question: 'Which size?', rows: [option('1', 'small'), option('2', 'large')], typeRow: null }
    const { w, onQuestion, onDialog } = watching([{ ...CUT, rows: [] }, { ...CUT, rows: [] }, NEXT])
    for (let i = 0; i < 3; i++) await tick(w)
    expect(onQuestion.mock.calls[0][1]).not.toBe(onDialog.mock.calls[0][1])
  })

  it('question 1 scrolled so its top is cut: its own rows, so nothing rings', async () => {
    const { w, onQuestion, onDialog, onQuestionGone } = watching([WHOLE, CUT, CUT, CUT])
    for (let i = 0; i < 4; i++) await tick(w)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onDialog).not.toHaveBeenCalled()
    expect(onQuestionGone).not.toHaveBeenCalled()
  })

  it('read whole a moment later, as the pane grows: no notice but the question', async () => {
    const { w, onQuestion, onDialog } = watching([CUT, WHOLE])
    await tick(w); await tick(w); await tick(w)
    expect(onDialog).not.toHaveBeenCalled()
    expect(onQuestion).toHaveBeenCalledOnce()
  })

  it('one wait is told once: cut, then whole, then cut again', async () => {
    const { w, onQuestion, onDialog, onQuestionGone } = watching([CUT, CUT, WHOLE, CUT, CUT, CUT])
    for (let i = 0; i < 6; i++) await tick(w)
    expect(onDialog).toHaveBeenCalledOnce()
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onQuestion.mock.calls[0][1]).toBe(onDialog.mock.calls[0][1])
    expect(onQuestionGone).not.toHaveBeenCalled()
  })

  it('a question told whole stays told as the pane cuts it', async () => {
    const { w, onQuestion, onDialog } = watching([WHOLE, CUT, CUT, CUT])
    for (let i = 0; i < 4; i++) await tick(w)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onDialog).not.toHaveBeenCalled()
  })

  it('a cut drawn for one read only, as a dialog is drawn or closes, is told to nobody', async () => {
    const { w, onQuestion, onDialog } = watching([CUT, null, null, null])
    for (let i = 0; i < 4; i++) await tick(w)
    expect(onDialog).not.toHaveBeenCalled()
    expect(onQuestion).not.toHaveBeenCalled()
  })

  // Said over the cut one as a question over a question is (announce): one row per agent, and a new id rings.
  it('another question whole after it, its rows not the cut ones, is a new one under a new id', async () => {
    const other: QuestionView = { ...WHOLE, question: 'Which size?', rows: [option('1', 'small'), option('2', 'large'), option('3', 'ap-south')], typeRow: null }
    const { w, onQuestion, onDialog } = watching([CUT, CUT, other])
    for (let i = 0; i < 3; i++) await tick(w)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onQuestion.mock.calls[0][1]).not.toBe(onDialog.mock.calls[0][1])
  })

  it('an answer from afar to it is refused, with no key', async () => {
    const apply = vi.fn(async () => true)
    const controller = new AskQuestionController({ getSession: () => session('codex'), capture: async () => 'pane', readQuestion: async () => CUT,
      sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => vi.fn(), wait: async () => {},
      questionControlFor: () => ({ apply }) })
    expect(await controller.answer({ requestId: 'q_00000000', sessionId: 's1', answers: { [REGION]: 'us-east-1' } }))
      .toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(apply).not.toHaveBeenCalled()
  })

  // The readers' own: real captures of a cut question, and what only looks like one over each engine's prompt, ready
  // for the person: a question answered and left in the scrollback, a reply's numbered list with a footer's words, a
  // file read out in numbered lines. Codex's cut one is its real 60x20 question with the rows over row 2 out of the pane.
  describe('as the readers read real screens', () => {
    const fixture = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const drawn = (capture: string) => capture.split('\n').filter((line) => stripAnsi(line).trim())
    const CLAUDE_CUT = fixture('claude', 'question-4opt-2.1.337-60x20')
    const CLAUDE_BOX = drawn(fixture('claude', 'stop-permission-esc-2.1.358-80x24')).slice(-4).join('\n')
    const ASK = fixture('codex', 'request-user-input-0.178.0-60x20').split('\n')
    const CODEX_CUT = ASK.slice(ASK.findIndex((line) => /^\s*2\. Green/.test(stripAnsi(line)))).join('\n')
    const CODEX_BOX = drawn(fixture('codex', 'stop-idle-0.180.0-80x24')).slice(-6).join('\n')
    // Rows 2 and 3 and no row 1, as a cut question shows.
    const LIST = ['  2. Postgres   one store fewer', '  3. In-process   fastest reads']
    const looksLike = {
      claude: {
        'a question answered, in the scrollback': `${CLAUDE_CUT}\n${CLAUDE_BOX}`,
        'a reply\'s numbered list': [...LIST, '  Enter to select · ↑/↓ to navigate · Esc to cancel', '', CLAUDE_BOX].join('\n'),
        'a file read out': ['  1. # Cache', '  2. Pick one of the stores below.', '  3. Esc to cancel a run.', '  ⎿  Read 3 lines', '', CLAUDE_BOX].join('\n'),
      },
      codex: {
        'a question answered, in the scrollback': `${CODEX_CUT}\n${CODEX_BOX}`,
        'a reply\'s numbered list': ['• Pick one:', ...LIST, '  tab to add notes | enter to submit answer', '', CODEX_BOX].join('\n'),
        'a file read out': ['• Ran cat -n notes.md', '  └ 2. Pick one of the stores below.', '    3. enter to submit answer', '', CODEX_BOX].join('\n'),
      },
    }
    const fromScreen = (engine: 'claude' | 'codex', capture: string) => {
      const reading = screenFor(engine).inspect(capture)
      const { w, onQuestion, onDialog } = watching([reading.question], engine)
      return { w, onQuestion, onDialog, reading }
    }

    for (const [engine, capture] of [['claude', CLAUDE_CUT], ['codex', CODEX_CUT]] as const) {
      it(`${engine}: its cut question is told once, to answer on the computer`, async () => {
        const { w, onQuestion, onDialog, reading } = fromScreen(engine, capture)
        expect(reading.question).toMatchObject({ kind: 'question', partial: true })
        for (let i = 0; i < 3; i++) await tick(w)
        expect(told(onDialog)).toEqual([[expect.stringMatching(/^q_/), 'cut']])
        expect(onQuestion).not.toHaveBeenCalled()
      })
      for (const [what, screen] of Object.entries(looksLike[engine])) {
        it(`${engine}: ${what} is told to nobody`, async () => {
          const { w, onQuestion, onDialog } = fromScreen(engine, screen)
          for (let i = 0; i < 3; i++) await tick(w)
          expect(onDialog).not.toHaveBeenCalled()
          expect(onQuestion).not.toHaveBeenCalled()
        })
      }
    }
  })

  it('Claude Code\'s, with its hook\'s words, is told whole as before', async () => {
    const { w, onQuestion, onDialog } = watching([CUT, CUT], 'claude')
    w.noteHookQuestions('s1', HOOK)
    await tick(w); await tick(w)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(onDialog).not.toHaveBeenCalled()
  })
})

// Codex 0.180.0's command approval in a pane so short that only its last row shows: each one told has an id of its own.
describe('a cut question has an id of its own each time it is told (#6154)', () => {
  const read = (pane: string | null) => pane === null ? null : screenFor('codex').inspect(pane).question
  const whole = readFileSync(new URL('../engines/codex/__fixtures__/approval-command-ordinary-0.180.0-100x30.txt', import.meta.url), 'utf8')
  const asked = read(whole) as QuestionView
  const word = /(\S+)\s*$/.exec(asked.question)![1]!
  /** The same approval of another command, of the same length. */
  const another = (command: string) => whole.replaceAll(word, command.padEnd(word.length, 'x').slice(0, word.length))
  /** The pane from its last row down: what a pane that short shows of it. */
  const cut = (() => {
    const lines = whole.replace(/\s+$/, '').split('\n')
    return lines.slice(lines.findIndex((line) => stripAnsi(line).trimStart().startsWith('3.'))).join('\n') + '\n'
  })()
  const session = { agentId: 'a1', sessionId: 's1', engine: 'codex', active: true, tmuxPane: '%1', boundAt: 1, runtimes: [{ backend: 'tmux', paneId: '%1' }] } as unknown as RegisteredSession
  const made: QuestionWatcher[] = []
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { for (const w of made.splice(0)) w.stopAll() })

  /** A watched session whose pane is [now]'s, the engine's records saying its asking; and a client's reply. */
  const rig = () => {
    const now: { pane: string | null; asking: string | null } = { pane: cut, asking: '7|' }
    const onQuestion = vi.fn(), onDialog = vi.fn(), onQuestionGone = vi.fn(), typed: unknown[] = []
    const w = new QuestionWatcher({ getSession: () => session, capture: async () => 'pane', hasDevice: () => true,
      readPane: async () => ({ question: read(now.pane), dialog: null }), asking: () => now.asking, questionOpen: () => false,
      onQuestion, onDialog, onQuestionGone })
    made.push(w)
    ;(w as unknown as { watch: (id: string) => boolean }).watch('s1')
    const at = async (pane: string | null, asking: string | null, reads = 2) => {
      now.pane = pane; now.asking = asking
      for (let i = 0; i < reads; i++) await (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
    }
    const answer = (requestId: string, label: string) => new AskQuestionController({ getSession: () => session, capture: async () => 'pane',
      readQuestion: async () => read(now.pane), wait: async () => {}, sendText: async () => true, sendKey: async () => true,
      questionControlFor: () => ({ apply: async (step: unknown) => { typed.push(step); now.pane = null; return true } }),
      asking: () => now.asking, heldRequestId: (id: string, view: QuestionView) => w.heldRequestId(id, view) } as unknown as AskQuestionDeps)
      .answer({ agentId: 'a1', requestId, answers: { [asked.question]: label } } as QuestionAnswerPayload)
    const cuts = () => onDialog.mock.calls.filter(([, , dialog]) => dialog === 'cut').map(([, id]) => id as string)
    return { w, at, answer, typed, onQuestion, onDialog, onQuestionGone, cuts }
  }

  it('the same cut view told twice has two ids', async () => {
    const t = rig()
    await t.at(cut, '7|')
    await t.at(null, '7|', 3)
    await t.at(cut, '7|')
    const [first, second] = t.cuts()
    expect(first).toMatch(/^q_/)
    expect(second).toMatch(/^q_/)
    expect(second).not.toBe(first)
  })

  it('the next one, cut the same, has an id of its own, and the first card\'s is stale', async () => {
    const t = rig()
    await t.at(cut, '7|c1'); await t.at(another('TWO'), '7|c1')
    const two = t.onQuestion.mock.calls.at(-1)![1] as string
    await t.at(null, '7|c2', 3); await t.at(cut, '7|c2'); await t.at(another('THREE'), '7|c2')
    const three = t.onQuestion.mock.calls.at(-1)![1] as string
    expect(three).not.toBe(two)
    expect(await t.answer(two, asked.rows[0]!.label)).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(t.typed).toEqual([])
  })

  it.each([['another asking', '7|c2', 1], ['the same asking', '7|c1', 0]])('a permission told whole and answered from here, then a cut one with its rows, under %s', async (_what, asking, cards) => {
    const t = rig()
    await t.at(whole, '7|c1')
    const first = t.onQuestion.mock.calls[0]![1] as string
    t.w.noteAnswered('s1', first)
    await t.at(cut, asking, 3)
    expect(t.cuts()).toHaveLength(cards)
    expect(t.onQuestionGone.mock.calls).toEqual(cards ? [['s1', first]] : [])
    await t.at(another('TWO'), asking)
    expect(t.onQuestion).toHaveBeenCalledTimes(2)
    if (cards) expect(t.onQuestion.mock.calls[1]![1]).toBe(t.cuts()[0])
  })

  it('a cut permission, then the next read whole under another asking: the first closes, the next has its own id', async () => {
    const t = rig()
    await t.at(cut, '7|c1')
    const first = t.cuts()[0]!
    await t.at(another('TWO'), '7|c2')
    expect(t.onQuestionGone).toHaveBeenCalledWith('s1', first)
    expect(t.onQuestion.mock.calls.at(-1)![1]).not.toBe(first)
  })

  it('a cut permission read whole with no asking known: a new id; under the same asking: its own', async () => {
    const unknown = rig()
    await unknown.at(cut, null)
    const first = unknown.cuts()[0]!
    await unknown.at(whole, null)
    expect(unknown.onQuestionGone).toHaveBeenCalledWith('s1', first)
    expect(unknown.onQuestion.mock.calls.at(-1)![1]).not.toBe(first)

    const same = rig()
    await same.at(cut, '7|c1')
    const id = same.cuts()[0]!
    await same.at(whole, '7|c1')
    expect(same.onQuestion.mock.calls.at(-1)![1]).toBe(id)
    expect(same.onQuestionGone).not.toHaveBeenCalled()
  })
})

describe('a dialog that counts down to an automatic block (#5599)', () => {
  const read = (name: string) => parseEngineQuestionPane('claude', readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')) as QuestionView
  const wide = read('autoblock-2.1.347-100x30'), ticked = read('autoblock-ticked-2.1.347-100x30'), narrow = read('autoblock-2.1.347-60x30')
  const id = (view: QuestionView) => questionRequestId('s1', view, '1|a')
  const COMMAND = ' rm -rf "$X"/*\n'
  const edited = (view: QuestionView, from: string | RegExp, to: string): QuestionView => {
    const dialog = view.dialog!.replace(from, to)
    expect(dialog).not.toBe(view.dialog)
    return { ...view, dialog }
  }

  it('keeps one id while its clock ticks', () => {
    expect(ticked.dialog).not.toBe(wide.dialog)
    expect(id(ticked)).toBe(id(wide))
    expect(id(edited(wide, 'in 2:00', 'in 1:59:59'))).toBe(id(wide))
  })

  it('keeps that id in a narrower pane, where its reason and its clock wrap elsewhere', () => {
    expect(id(narrow)).toBe(id(wide))
  })

  it('keeps the question line under the notice, also with no blank line between them', () => {
    const close = edited(narrow, /session\n+/, 'session\n')
    expect(id(close)).toBe(id(narrow))
    expect(id(edited(close, 'Do you want to proceed?', 'Do you want to continue?'))).not.toBe(id(close))
  })

  it('is another question when an option, the command or the reason differs', () => {
    expect(id({ ...wide, rows: [wide.rows[0], { ...wide.rows[1], label: 'No, and tell Claude what to do differently' }] })).not.toBe(id(wide))
    expect(id(edited(wide, COMMAND, ' rm -rf "$HOME"/*\n'))).not.toBe(id(wide))
    expect(id(edited(narrow, COMMAND, `${COMMAND} rm -rf ~\n`))).not.toBe(id(narrow))
    // A command's line break is meaning: two commands are not one command with two arguments.
    expect(id(edited(wide, COMMAND, ' rm -rf a\n b\n'))).not.toBe(id(edited(wide, COMMAND, ' rm -rf a b\n')))
    expect(id(edited(wide, 'possibly-empty variable', 'unset variable'))).not.toBe(id(wide))
    expect(id(edited(narrow, '│ path)', '│ path) twice'))).not.toBe(id(narrow))
  })

  it('keeps every word of a command that holds a clock', () => {
    const run = (command: string) => id(edited(wide, COMMAND, ` ${command}\n`))
    expect(run('echo at 10:30')).not.toBe(run('echo at 11:30'))
    expect(run('echo in 1:30')).not.toBe(run('echo in 1:31'))
  })

  it('keeps a warning that counts nothing down', () => {
    const warned = (words: string) => id(edited(wide, COMMAND, `${COMMAND} ⚠ ${words}\n`))
    expect(warned('this deletes\n the folder')).not.toBe(warned('this deletes\n the home folder'))
  })

  // A heredoc or a commit message can start a command's line with `⚠` and hold a clock: only the clock may go.
  it('keeps every word of a command line that starts with a warning and holds a clock', () => {
    const run = (lines: string) => id(edited(wide, COMMAND, lines))
    expect(run(' ⚠ deploy in 1:30\n rm -rf ~\n')).not.toBe(run(' ⚠ deploy in 1:30\n ls ~\n'))
    expect(run(' ⚠ deploy in 1:30\n')).not.toBe(run(' ⚠ release in 1:30\n'))
    expect(run(' ⚠ backup at 10:30:00\n')).not.toBe(run(' ⚠ backup at 11:30:00\n'))
    expect(run(' ⚠ wait in 1:30\n sleep 5s\n')).not.toBe(run(' ⚠ wait in 1:30\n sleep 6s\n'))
    expect(run(' ⚠ wait in 1:30\n 5s\n')).not.toBe(run(' ⚠ wait in 1:30\n 6s\n'))
  })

  // A status-shaped line drops only itself: joined into the notice, it would take the warning and the command with it.
  it('keeps the command lines around a status-shaped line under a warning that holds a clock', () => {
    const run = (lines: string) => id(edited(wide, COMMAND, lines))
    expect(run(' ⚠ deploy in 1:30\n rm -rf ~\n sleep 1 (5s)\n')).not.toBe(run(' ⚠ deploy in 1:30\n ls ~\n sleep 1 (5s)\n'))
    expect(run(' ⚠ deploy in 1:30\n rm -rf ~\n esc to interrupt\n')).not.toBe(run(' ⚠ deploy in 1:30\n ls ~\n esc to interrupt\n'))
    expect(run(' ⚠ deploy in 1:30 (5s)\n rm -rf ~\n')).not.toBe(run(' ⚠ deploy in 1:30 (5s)\n ls ~\n'))
  })

  // Codex's queued-question line and its hint (#5520), drawn under the notice: the hint starts lowercase, as a notice's
  // wrap does, but the `?` line ends the notice first, so neither is joined into it and the queue's words stay.
  it('keeps a queued-question line under the notice as its own line', () => {
    const queued = (view: QuestionView, count: string) =>
      edited(view, /session\n/, `session\n  ? ${count}\n    shift+← to answer\n`)
    expect(id(queued(ticked, '2 questions'))).toBe(id(queued(wide, '2 questions')))
    expect(id(queued(narrow, '2 questions'))).toBe(id(queued(wide, '2 questions')))
    expect(id(queued(wide, '1 question'))).not.toBe(id(queued(wide, '2 questions')))
    expect(id(queued(wide, '2 questions'))).not.toBe(id(wide))
  })
})

// A permission prompt was read from rows that touch: a row the pane wraps put its second line between two rows, the walk
// up stopped short of row 1, and the prompt was no question, so nothing rang. A teammate's prompt in its lead's pane is
// one (#5622). Real captures: engines/claude/__fixtures__/README.md, and Codex 0.178.0's approval, which
// engines/codex/screenHolds.spec.ts reads too.
describe('a permission prompt whose row wraps (#5622)', () => {
  const fixture = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const labels = (lines: string[]) => parsePermissionPane(lines)?.view.rows.map(row => row.label) ?? null
  const FOOTER = ' Esc to cancel · Tab to amend'

  it.each(['100x30', '120x34', '60x20'])('reads all 4 rows of a teammate\'s prompt at %s', (size) => {
    const view = parseEngineQuestionPane('claude', fixture(`../engines/claude/__fixtures__/teammate-permission-2.1.351-${size}.txt`)) as QuestionView
    expect(view?.rows.map(row => row.number)).toEqual(['1', '2', '3', '4'])
  })

  it('reads all 3 rows of a Codex prompt whose row 2 wraps onto an indented line', () => {
    expect(labels(stripAnsi(fixture('../engines/codex/__fixtures__/codex-0.178.0-approval-100x30.txt')).split('\n'))).toEqual([
      'Yes, proceed (y)',
      "Yes, and don't ask again for commands that start with `python3 -c 'import time; time.sleep(40)'` (p)",
      'No, and tell Codex what to do differently (esc)',
    ])
  })

  // Rows, not lines: five rows of three lines each are one prompt.
  it('reads a prompt whose wrapped rows take more than 12 lines', () => {
    const wrapped = (row: string) => [row, '      in the build folder', '      of this project']
    expect(labels([
      ...wrapped(' ❯ 1. Yes'), ...wrapped('   2. Yes, and allow reads'), ...wrapped('   3. Yes, and allow writes'),
      ...wrapped('   4. Yes, and allow every command'), '   5. No', '', FOOTER,
    ])?.length).toBe(5)
  })

  it('reads no prompt from numbered prose with a line at the edge between its rows', () => {
    expect(labels(['1. Yes, the cache is warm', 'and the relay keeps a copy of it.', '2. No, the store is cold', '', FOOTER])).toBeNull()
  })

  // A blank line is blank whether it is empty or spaces alone, as a capture keeps the blanks a row was drawn with
  // (`capture-pane -J`, lib/tmuxCapture.ts): numbered prose with a blank line between its rows is no prompt.
  it('reads no prompt where a line of spaces alone sits between its rows', () => {
    expect(labels([' ❯ 1. Yes', '   2. Yes, and allow reads', '          ', '   3. No', '', FOOTER])).toBeNull()
  })

  it('reads no prompt where the line under a row starts left of its label', () => {
    expect(labels([' ❯ 1. Yes', '   2. Yes, and always allow access to', '    <home>/work from this project', '   3. No', '', FOOTER])).toBeNull()
  })

  // The last line under the row reads as a row itself: it is still the wrap's (#6172).
  it('reads a prompt with 12 lines under a row, and none with 13', () => {
    const under = (count: number) => labels([' ❯ 1. Yes', '   2. Yes, and allow', ...Array<string>(count - 1).fill('      a'), '      1. No, stop', '   3. No', '', FOOTER])
    expect(under(12)).toEqual(['Yes', expect.stringMatching(/^Yes, and allow/), 'No'])
    expect(under(13)).toBeNull()
  })

  // An answer's items run long too, and its next words may name a key: under a long row only a line of key hints counts.
  it('reads no prompt from a list of long items with a sentence that names a key under it', () => {
    const list = (last: string) => labels(['Two ways:', '', '  1. Yes, keep the cache', ...Array<string>(4).fill('     as it is warm'), '  2. No, drop it', '', last])
    expect(list('  Press Esc to stop me, or say which.')).toBeNull()
    expect(list(FOOTER)?.length).toBe(2)
  })

  // A narrow pane wraps the key hints too: under a long choice they are read from the row they start on.
  it.each([
    [' tab to amend · ctrl+x ctrl+k twice to stop', ' background agents · esc to cancel'],
    [' ↑/↓ to navigate · enter to', ' select · esc to cancel'],
    [' ↑/↓ navigate · enter', ' select · ctrl+e explain'],
  ])('reads a prompt with a long choice whose key hints wrap: %s', (...hints) => {
    const long = [' ❯ 1. Yes', '   2. Yes, and allow', ...Array<string>(4).fill('      a'), '   3. No', '']
    expect(labels([...long, ...hints])?.length).toBe(3)
    // Only from a row that starts with a key, and with no blank row between.
    expect(labels([...long, ' You can wait here, or press', hints[1]])).toBeNull()
    expect(labels([...long, hints[0], '', hints[1]])).toBeNull()
  })
})

// #6063: a command's card says its command apart, for the dial, which shows it alone.
describe('a command card\'s detail', () => {
  it('carries its command and whether it is whole', async () => {
    const pane = readFileSync(new URL('../engines/claude/__fixtures__/permission-rows-cut-2.1.357-100x12.txt', import.meta.url), 'utf8')
    const card = screenFor('claude').inspect(pane).question as QuestionView
    const onQuestion = vi.fn()
    const w = new QuestionWatcher({ getSession: () => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', active: true }) as RegisteredSession,
      capture: async () => 'pane', hasDevice: () => true, readPane: async (): Promise<PaneAsk> => ({ question: card, dialog: null }), onQuestion })
    await (w as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
    expect(onQuestion.mock.calls[0][3]).toMatchObject({ permission: true, command: 'done\nls out', whole: false })
    expect(onQuestion.mock.calls[0][2][0].q).toBe('Not the whole command: Approve Bash command: done\nls out')
  })
})

// An approval's id says which asking it is (#6147): the same dialog keeps it, the same words asked again do not, and
// where that is not known it is another, so it alerts.
describe('an approval is one asking', () => {
  const POLL_MS = 1_500
  const FIRST = '1766538000000|toolu_1', SECOND = '1766538000000|toolu_2'
  const PROMPT = readFileSync(new URL('../engines/claude/__fixtures__/permission-ordinary-2.1.357-100x30.txt', import.meta.url), 'utf8')
  const read = (screen: string) => parseEngineQuestionPane('claude', screen) as QuestionView
  const approval = read(PROMPT), another = read(PROMPT.replaceAll('touch ordinary.txt', 'touch another.txt'))
  const plain: QuestionView = { kind: 'question', question: 'Drink?', multi: false, typeRow: null,
    rows: [{ number: '1', label: 'Tea', checked: false }, { number: '2', label: 'Coffee', checked: false }] }
  const watching = (first: string | null | undefined = FIRST) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const state: { asking: string | null | undefined; view: PaneView; dialog: PersonDialog | null } = { asking: first, view: approval, dialog: null }
    const onQuestion = vi.fn(), onQuestionGone = vi.fn(), onClear = vi.fn(), onDialog = vi.fn(), asking = vi.fn(() => state.asking)
    const capture = vi.fn(async (): Promise<string | null> => 'pane')
    const watcher = new QuestionWatcher({ getSession: row, capture, hasDevice: () => true, asking,
      readPane: async () => ({ question: state.view, dialog: state.dialog }), onQuestion, onQuestionGone, onClear, onDialog })
    const polls = (count = 1) => vi.advanceTimersByTimeAsync(POLL_MS * count)
    const ids = () => onQuestion.mock.calls.map((call) => call[1] as string)
    watcher.start('session')
    return { watcher, state, capture, asking, onQuestionGone, onClear, onDialog, polls, ids }
  }

  describe('its id', () => {
    const id = (sessionId: string, view: QuestionView, asking?: string | null) => questionRequestId(sessionId, view, asking)

    it('is the same for one asking, and another for another asking, agent or command', () => {
      expect(id('s1', approval, FIRST)).toBe(id('s1', approval, FIRST))
      const others = [id('s1', approval, SECOND), id('s2', approval, FIRST), id('s1', another, FIRST), id('s1', another, SECOND)]
      expect(new Set([id('s1', approval, FIRST), ...others]).size).toBe(5)
    })

    it('keeps its parts apart: the end of one is never the start of the next', () => {
      expect(id('s1', approval, '7|a')).not.toBe(id('s17', approval, '|a'))
    })

    it.each([undefined, null, ''])('is new every time with no asking known (%s), and reads as any id', (asking) => {
      const made = Array.from({ length: 4 }, () => id('s1', approval, asking))
      expect(new Set(made).size).toBe(4)
      for (const one of made) expect(one).toMatch(/^q_[0-9a-f]{8}$/)
      expect(id('s1', approval, FIRST)).toMatch(/^q_[0-9a-f]{8}$/)
    })

    it('rests on the asking too for a question a row of which says yes', () => {
      const marked: QuestionView = { ...plain, mark: '0a1b2c3d' }
      expect(id('s1', marked, FIRST)).toBe(id('s1', marked, FIRST))
      expect(id('s1', marked, FIRST)).not.toBe(id('s1', marked, SECOND))
      expect(id('s1', marked)).not.toBe(id('s1', marked))
    })

    it('is a plain question\'s words alone, as before', () => {
      expect(id('s1', plain, FIRST)).toBe(id('s1', plain))
      expect(id('s1', plain, SECOND)).toBe(id('s1', plain, null))
    })
  })

  it('is told once while it is drawn, though another call settles beside it and its screen is painted again', async () => {
    const t = watching()
    await t.polls(2)
    t.state.asking = SECOND
    await t.polls(2)
    t.state.view = read(PROMPT.split('\n').map((line) => `${line}   `).join('\n'))
    await t.polls(3)
    expect(t.ids()).toEqual([questionRequestId('session', approval, FIRST)])
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    // Read once, as it was announced: never at a poll that finds it as it was.
    expect(t.asking).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('is told once where a choice is over five lines (#6172)', async () => {
    const t = watching()
    t.state.view = read(readFileSync(new URL('../engines/claude/__fixtures__/permission-long-folder-in-2.1.358-43x70.txt', import.meta.url), 'utf8'))
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it('is told again under its id to a device that joins, though another call settled beside it', async () => {
    const t = watching()
    await t.polls()
    t.state.asking = SECOND
    t.watcher.reset()
    await t.polls()
    expect(t.ids()).toEqual(Array(2).fill(questionRequestId('session', approval, FIRST)))
    t.watcher.stopAll()
  })

  it('gone for one read and drawn again is the same asking when nothing settled, and a new one when its call did', async () => {
    const t = watching()
    await t.polls()
    t.state.view = null
    await t.polls()
    t.state.view = approval
    await t.polls(2)
    t.state.view = null
    await t.polls()
    Object.assign(t.state, { view: approval, asking: SECOND })
    await t.polls(2)
    const [first, second] = [FIRST, SECOND].map((asking) => questionRequestId('session', approval, asking))
    expect(t.ids()).toEqual([first, first, second])
    t.watcher.stopAll()
  })

  it('answered from here, the same words asked again before the next read are a new asking', async () => {
    const t = watching()
    await t.polls()
    const [first, second] = [FIRST, SECOND].map((asking) => questionRequestId('session', approval, asking))
    t.watcher.noteAnswered('session', first)
    // Still drawn, its answer not settled yet: the same asking, already told.
    await t.polls(2)
    expect(t.ids()).toEqual([first])
    t.state.asking = SECOND
    await t.polls(3)
    expect(t.ids()).toEqual([first, second])
    t.watcher.stopAll()
  })

  it('a read begun before the answer went in says nothing once it did', async () => {
    const t = watching(null)
    await t.polls()
    const late = deferred<string | null>()
    t.capture.mockImplementationOnce(() => late.promise)
    await t.polls()
    t.watcher.noteAnswered('session', t.ids()[0])
    late.resolve('pane')
    await vi.advanceTimersByTimeAsync(0)
    t.state.view = null
    await t.polls(2)
    expect(t.ids()).toHaveLength(1)
    expect(t.onQuestionGone).toHaveBeenCalledExactlyOnceWith('session', t.ids()[0])
    t.watcher.stopAll()
  })

  // One read can miss a dialog mid-repaint. Its row is still open on every client then, so another id rings a second time.
  it('in doubt it is told under one id while it is drawn, through a read that misses it too', async () => {
    const t = watching(null)
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    const [told] = t.ids()
    for (let break_ = 0; break_ < 2; break_++) {
      t.state.view = null
      await t.polls()
      t.state.view = approval
      await t.polls(2)
    }
    expect(new Set(t.ids())).toEqual(new Set([told]))
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(t.watcher.heldRequestId('session', approval)).toBe(told)
    t.watcher.stopAll()
  })

  it.each<[string, (t: ReturnType<typeof watching>) => Promise<void>]>([
    ['its close was told', async (t) => { t.state.view = null; await t.polls(2) }],
    ['another was drawn between', async (t) => { t.state.view = another; await t.polls(); t.state.view = null; await t.polls() }],
    ['it was answered from here', async (t) => { t.watcher.noteAnswered('session', t.ids()[0]) }],
    ['it was answered from here and a read missed it', async (t) => {
      t.watcher.noteAnswered('session', t.ids()[0]); t.state.view = null; await t.polls()
    }],
    ['a read missed it, and the records tell which asking it is', async (t) => { t.state.view = null; await t.polls(); t.state.asking = SECOND }],
  ])('in doubt it is a new one, told once, when %s', async (_when, happens) => {
    const t = watching(null)
    await t.polls(2)
    const [told] = t.ids()
    await happens(t)
    const before = t.ids().length
    t.state.view = approval
    await t.polls(3)
    expect(t.ids()).toHaveLength(before + 1)
    expect(t.ids().at(-1)).not.toBe(told)
    t.watcher.stopAll()
  })

  // Its row is open on every client then, so an answer can come before the next read finds it drawn.
  it.each<[string, string | null, string | null, boolean]>([
    ['in doubt', null, null, true],
    ['nothing settled', FIRST, FIRST, true],
    ['another call settled', FIRST, SECOND, false],
    ['in doubt, and the records tell now', null, SECOND, false],
  ])('an answer that comes just after a read missed its dialog, %s', async (_when, told, now, goesIn) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = watching(told)
    await t.polls(2)
    t.state.view = null
    await t.polls()
    Object.assign(t.state, { view: approval, asking: now })
    const apply = vi.fn(async () => true)
    const controller = new AskQuestionController({ getSession: row, capture: async () => 'pane', acquireControl: () => () => {}, wait: async () => {},
      readQuestion: async (): Promise<PaneView> => apply.mock.calls.length ? null : approval, sendKey: vi.fn(async () => true),
      sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }), asking: t.asking,
      heldRequestId: (sessionId, view) => t.watcher.heldRequestId(sessionId, view) })
    const result = await controller.answer({ sessionId: 'session', requestId: t.ids()[0], answers: { [approval.question]: approval.rows[0].label } })
    expect(result).toMatchObject(goesIn ? { ok: true } : { ok: false, error: 'STALE_QUESTION' })
    expect(apply).toHaveBeenCalledTimes(goesIn ? 1 : 0)
    t.watcher.stopAll()
  })

  it('waits at most 3 reads for a transcript not attached yet, then is in doubt', async () => {
    const t = watching(undefined)
    t.state.asking = undefined
    await t.polls(3)
    expect(t.ids()).toEqual([])
    await t.polls()
    expect(t.ids()).toHaveLength(1)
    expect(t.ids()[0]).not.toBe(questionRequestId('session', approval, FIRST))
    t.state.asking = FIRST
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  // After an update every client comes back in the same few seconds.
  it('a device that joins at each of those reads does not make it wait longer', async () => {
    const t = watching()
    t.state.asking = undefined
    for (let read = 0; read < 4; read++) { await t.polls(); t.watcher.reset() }
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it('answered in the terminal while it waited for its transcript, the wait its hook said still ends', async () => {
    const t = watching()
    t.state.asking = undefined
    t.watcher.awaitDialog('session')
    await t.polls(2)
    t.state.view = null
    await t.polls(3)
    expect(t.ids()).toEqual([])
    expect(t.onClear).toHaveBeenCalledExactlyOnceWith('session')
    t.watcher.stopAll()
  })

  it('attached meanwhile, it is told at the next read by its asking', async () => {
    const t = watching()
    t.state.asking = undefined
    await t.polls(2)
    expect(t.ids()).toEqual([])
    t.state.asking = FIRST
    await t.polls(3)
    expect(t.ids()).toEqual([questionRequestId('session', approval, FIRST)])
    t.watcher.stopAll()
  })

  // Claude Code's view scrolled up over it (#6144): the line there is told only where a wait is known, and an approval read
  // and not told yet is one. Else nobody is told until the view is back at the bottom.
  it.each<[string, (t: ReturnType<typeof watching>) => Promise<void>, ((t: ReturnType<typeof watching>) => Promise<void>)?]>([
    ['at the watch\'s first read', async () => {}],
    ['at a later one, its hook\'s wait said', async (t) => { t.state.view = null; await t.polls(); t.watcher.awaitDialog('session'); t.state.view = approval }],
    ['at a later one, no hook heard', async (t) => { t.state.view = null; await t.polls(); t.state.view = approval }],
    ['at the first, then missed by one read', async () => {}, async (t) => { t.state.view = null; await t.polls() }],
  ])('scrolled away from while it waited for its transcript just after a start, the scrolled view is told: drawn %s', async (_when, before, after) => {
    const t = watching()
    t.state.asking = undefined
    await before(t)
    await t.polls()
    await after?.(t)
    Object.assign(t.state, { view: null, dialog: 'scrolled' })
    await t.polls(3)
    expect(t.onDialog.mock.calls).toEqual([['session', dialogRequestId('session', 'scrolled'), 'scrolled']])
    Object.assign(t.state, { asking: FIRST, view: approval, dialog: null })
    await t.polls(2)
    expect(t.ids()).toEqual([questionRequestId('session', approval, FIRST)])
    t.watcher.stopAll()
  })

  it('told as the scrolled view, seen at the bottom before its transcript came and scrolled up again, it is told once so', async () => {
    const t = watching(null)
    Object.assign(t.state, { asking: undefined, view: null, dialog: 'scrolled' })
    await t.polls()
    Object.assign(t.state, { view: approval, dialog: null })
    await t.polls()
    Object.assign(t.state, { view: null, dialog: 'scrolled' })
    await t.polls(2)
    expect(t.onDialog).toHaveBeenCalledOnce()
    // A device that joins is told what is open again, as ever.
    t.watcher.reset()
    await t.polls(2)
    expect(t.onDialog).toHaveBeenCalledTimes(2)
    t.watcher.stopAll()
  })

  it('told as the scrolled view, a device that joins while it waits at the bottom hears that view once it is back', async () => {
    const t = watching(null)
    Object.assign(t.state, { asking: undefined, view: null, dialog: 'scrolled' })
    await t.polls()
    Object.assign(t.state, { view: approval, dialog: null })
    await t.polls()
    t.watcher.reset()
    Object.assign(t.state, { view: null, dialog: 'scrolled' })
    await t.polls()
    expect(t.onDialog).toHaveBeenCalledTimes(2)
    t.watcher.stopAll()
  })

  it('answered before its transcript came, its wait ends as clear and is not counted as one whose ask was not read', async () => {
    const t = watching(null)
    t.state.asking = undefined
    t.watcher.awaitDialog('session')
    await t.polls()
    t.state.view = null
    await t.polls(2)
    expect(t.onClear).toHaveBeenCalledOnce()
    expect(vi.mocked(console.log).mock.calls.flat().filter((line) => String(line).includes('no ask read'))).toEqual([])
    t.watcher.stopAll()
  })

  it.each([
    ['another call settled beside it meanwhile', async (_polls: () => Promise<unknown>) => {}, SECOND],
    ['after a read that missed it, in doubt', async (polls: () => Promise<unknown>) => { await polls() }, null],
  ])('told, then scrolled up over and back, it keeps its id: %s', async (_how, missed, asking) => {
    const t = watching()
    await t.polls()
    t.state.view = null
    await missed(t.polls)
    Object.assign(t.state, { asking, dialog: 'scrolled' })
    await t.polls(3)
    Object.assign(t.state, { view: approval, dialog: null })
    await t.polls(2)
    expect(new Set(t.ids())).toEqual(new Set([questionRequestId('session', approval, FIRST)]))
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(t.onDialog).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a plain question waits for no transcript, and is known by its words', async () => {
    const t = watching()
    Object.assign(t.state, { asking: undefined, view: plain })
    await t.polls(2)
    expect(t.ids()).toEqual([questionRequestId('session', plain)])
    expect(t.asking).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('found by the last read of a window, it is told then, in doubt: no read follows to wait for', async () => {
    const t = watching()
    Object.assign(t.state, { asking: undefined, view: null })
    t.watcher.linger('session', 'turn')
    const reads = (t.watcher as unknown as { readsLeft: Map<string, number> }).readsLeft
    while (reads.get('session') !== 1) await t.polls()
    t.state.view = approval
    await t.polls()
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  // An answer sent before a restart can come before the transcript is attached, which says which asking is on the screen.
  it('an answer that comes before the transcript is attached looks again for a while, then types nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answering = async (attachedAfter: number, view: QuestionView = approval) => {
      let waits = 0
      const apply = vi.fn(async () => true), release = vi.fn()
      const controller = new AskQuestionController({ getSession: row, capture: async () => 'pane', acquireControl: () => release,
        wait: async () => { waits++ }, readQuestion: async (): Promise<PaneView> => apply.mock.calls.length ? null : view,
        sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }),
        asking: () => waits >= attachedAfter ? FIRST : undefined })
      const result = await controller.answer({ sessionId: 'session', requestId: questionRequestId('session', view, FIRST),
        answers: { [view.question]: view.rows[0].label } })
      expect(release).toHaveBeenCalledOnce()
      return { result, typed: apply.mock.calls.length, waits: apply.mock.calls.length ? 'some' : waits }
    }
    expect(await answering(3)).toMatchObject({ result: { ok: true }, typed: 1 })
    const never = await answering(Infinity)
    expect(never).toMatchObject({ result: { ok: false, error: 'STALE_QUESTION' }, typed: 0 })
    expect(never.waits).toBeLessThanOrEqual(6)
    // A plain question is known by its words: its answer waits for nothing.
    expect(await answering(Infinity, plain)).toMatchObject({ result: { ok: true }, typed: 1 })
  })

  // The words are the same, so only the id tells the two apart.
  it('an answer goes into its own asking alone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answering = async (told: string | null, now: string | null, held?: string) => {
      const apply = vi.fn(async () => true)
      const controller = new AskQuestionController({ getSession: row, capture: async () => 'pane', acquireControl: () => () => {}, wait: async () => {},
        readQuestion: vi.fn(async (): Promise<PaneView> => null).mockResolvedValueOnce(approval), sendKey: vi.fn(async () => true),
        sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }), asking: () => now, heldRequestId: () => held })
      const requestId = questionRequestId('session', approval, told)
      const result = await controller.answer({ sessionId: 'session', requestId, answers: { [approval.question]: approval.rows[0].label } })
      return { result, typed: apply.mock.calls.length }
    }
    expect(await answering(FIRST, FIRST)).toEqual({ result: { ok: true }, typed: 1 })
    expect(await answering(FIRST, SECOND)).toMatchObject({ result: { ok: false, error: 'STALE_QUESTION' }, typed: 0 })
    expect(await answering(FIRST, null)).toMatchObject({ result: { ok: false, error: 'STALE_QUESTION' }, typed: 0 })
    expect(await answering(null, null)).toMatchObject({ result: { ok: false, error: 'STALE_QUESTION' }, typed: 0 })
    // Another call settled beside the dialog it was told for, still drawn: the watcher holds its id.
    expect(await answering(FIRST, SECOND, questionRequestId('session', approval, FIRST))).toEqual({ result: { ok: true }, typed: 1 })
  })
})

// Claude Code's hook tells a question's words once, so a daemon started again has only the screen. The id is made from
// what the screen shows before and after, and from which asking it is, as an approval's is (#6153).
describe('a question of Claude Code is one asking (#6153)', () => {
  const POLL_MS = 1_500
  const FIRST = '1766538000000|toolu_1', SECOND = '1766538000000|toolu_2'
  const screen = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
  const edit = (capture: string, ...edits: Array<[string, string]>) => edits.reduce((text, [from, to]) => {
    expect(text.split(from).length - 1, from).toBe(1)
    return text.replace(from, to)
  }, capture)
  const inspect = (pane: string) => screenFor('claude').inspect(pane)
  const read = (pane: string) => inspect(pane).question as QuestionView
  const CACHE = 'Which cache should the session store use?', LONG = 'Which cache should the session store use for the binder and the relay, now and next week?'
  const FOUR = ['Redis', 'Postgres', 'In-process', 'Measure first']
  const LINE = screen('question-4opt-2.1.337-60x27'), CUT_TOP = screen('question-4opt-2.1.337-60x20')
  const WRAPPED = edit(LINE, [CACHE, 'Which cache should the session store use for the binder\nand the relay, now and next week?'])
  const MANY = screen('question-multi-2.1.339-60x26')
  const YES_NO = edit(screen('question-2opt-2.1.337-60x17'), ['mRedis', 'mYes'], [' Postgres\n', ' No\n'])
  /** The dialog of a call of two, its question on [tab]: the tab on screen is painted on a background. */
  const tabbed = (tab: 1 | 2, question: string, labels: string[], about = '') => {
    const on = (text: string) => `\u001b[38;5;16m\u001b[48;5;153m${text}\u001b[39m\u001b[49m`
    return ['─'.repeat(60), `←  ${tab === 1 ? on(' ☐ Cache ') : ' ☒ Cache '}${tab === 2 ? on(' ☐ Queue ') : ' ☐ Queue '} ✔ Submit  →`, '',
      ...about ? [about, ''] : [], question, '', ...labels.map((label, i) => `${i ? ' ' : '❯'} ${i + 1}. ${label}`),
      `  ${labels.length + 1}. Type something.`, '─'.repeat(60), `  ${labels.length + 2}. Chat about this`, '',
      'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'].join('\n')
  }

  /** A daemon over [state]'s pane: its watcher, and the answers wired to it as core/questions.ts wires them. */
  const daemon = (state: { pane: string; asking: string | null | undefined; openCall?: string; size?: string; keyed?: () => boolean | 'refused' }, hooks: Array<{ question: string; options: string[] }> = []) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onQuestion = vi.fn(), onQuestionGone = vi.fn(), failure = vi.fn(() => undefined as 'refused' | undefined)
    // What a key does to the pane and the records, unless `keyed` says else: the dialog closes, but boxes to tick and a
    // call's questions go on to the review that sends them.
    const apply = vi.fn(async (_step: { kind: string }) => {
      const asked = inspect(state.pane).question
      const reviewed = asked?.kind === 'question' && !asked.permission && (asked.multi || asked.place !== 0)
      const took = state.keyed ? state.keyed() : (state.pane = reviewed ? screen('ask-submit-2.1.357-80x24') : '', true)
      failure.mockReturnValue(took === 'refused' ? took : undefined)
      return took === true
    })
    const shown = async () => {
      const [cols, rows] = (state.size ?? '').split('x').map(Number)
      return state.size ? { text: state.pane, pane: { cols, rows, alternate: true } } : state.pane
    }
    const watcher = new QuestionWatcher({ getSession: row, capture: shown, hasDevice: () => true, asking: () => state.asking, openCall: () => state.openCall, questionOpen: () => true,
      readPane: async (_session, pane) => inspect(pane), onQuestion, onQuestionGone })
    const controller = new AskQuestionController({ getSession: row, capture: shown, acquireControl: () => () => {}, wait: async () => {},
      readQuestion: async (_session, pane) => inspect(pane).question, sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true),
      questionControlFor: () => ({ apply, failure }), asking: () => state.asking, openCall: () => state.openCall, questionOpen: () => true, heldRequestId: (id, view) => watcher.heldRequestId(id, view), isDrawn: (id, pane, view) => watcher.isDrawn(id, pane, view),
      hookQuestions: (id) => watcher.hookQuestions(id), onKeyed: (id, requestId) => watcher.noteKeyed(id, requestId), onAnswered: (id, requestId) => watcher.noteAnswered(id, requestId) })
    const ids = () => onQuestion.mock.calls.map((call) => call[1] as string)
    // `typed`: the answer's own keys, not its review's.
    const typed = () => apply.mock.calls.filter(([step]) => step.kind !== 'review').length
    const answer = async (requestId: string, value: string) => {
      const before = typed()
      const result = await controller.answer({ sessionId: 'session', requestId, answers: { [onQuestion.mock.lastCall?.[2][0].key ?? 'any']: value } })
      return { result, typed: typed() - before }
    }
    if (hooks.length) watcher.noteHookQuestions('session', hooks)
    watcher.start('session')
    return { watcher, onQuestion, onQuestionGone, ids, answer, polls: (count = 1) => vi.advanceTimersByTimeAsync(POLL_MS * count) }
  }
  /** The ids a daemon with the hook's words tells, and one started again that has only the screen. */
  const overRestart = async (before: { pane: string; asking: string | null }, hooks: Array<{ question: string; options: string[] }>, after = before) => {
    const first = daemon(before, hooks)
    await first.polls(3)
    first.watcher.stopAll()
    const again = daemon(after)
    await again.polls(3)
    expect([first.ids(), again.ids()].map((ids) => ids.length)).toEqual([1, 1])
    return { told: first.ids()[0], toldAgain: again.ids()[0], first, again }
  }
  const STALE = { result: { ok: false, error: 'STALE_QUESTION' }, typed: 0 }

  it.each<[string, string, { question: string; options: string[] }, string?]>([
    ['on one line', LINE, { question: CACHE, options: FOUR }],
    ['wrapped by the pane', WRAPPED, { question: LONG, options: FOUR }],
    ['with boxes to tick', MANY, { question: 'Which caches should the session store try?', options: FOUR }],
    ['with a box ticked meanwhile', MANY, { question: 'Which caches should the session store try?', options: FOUR }, edit(MANY, ['2.\u001b[39m [ ] ', '2.\u001b[39m [✔] '])],
    ['with a row that says yes', YES_NO, { question: CACHE, options: ['Yes', 'No'] }],
    ['in a call of two', tabbed(1, CACHE, FOUR), { question: CACHE, options: FOUR }],
  ])('a question gets a new id over a restart, and an answer to the old one types nothing: %s', async (_name, pane, hook, later = pane) => {
    const { told, toldAgain, first, again } = await overRestart({ pane, asking: FIRST }, [hook], { pane: later, asking: FIRST })
    expect(first.onQuestion.mock.calls[0][2][0]).toMatchObject({ q: hook.question, options: hook.options })
    expect(toldAgain).not.toBe(told)
    expect(await again.answer(told, hook.options[1])).toMatchObject(STALE)
    expect(await again.answer(toldAgain, hook.options[1])).toEqual({ result: { ok: true }, typed: 1 })
    again.watcher.stopAll()
  })

  // A pane too low for its answers, real ones (#6258): told by its words, once, whichever answers an arrow key draws.
  it.each([
    ['a question', ['low-question-2.1.358-80x12', 'low-question-2.1.358-80x10', 'low-question-moved-2.1.358-80x10'], 'In the greenhouse', 'Choose (answer on the computer)'],
    ['a permission, told closed before', ['low-permission-2.1.358-80x10', 'low-permission-moved-2.1.358-80x10', 'low-permission-2.1.358-80x8'], 'Yes', 'Choose (answer on the computer)'],
  ])('%s that hides its answers stays open, offers none and takes none', async (_name, panes, before, offered) => {
    const state = { pane: screen(panes[0]), asking: FIRST }
    const t = daemon(state)
    for (const name of panes) {
      state.pane = screen(name)
      await t.polls(4)
    }
    expect(t.onQuestion).toHaveBeenCalledTimes(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(t.onQuestion.mock.calls[0][2][0].options).toEqual([offered])
    for (const value of [before, offered]) expect(await t.answer(t.ids()[0], value)).toMatchObject({ result: { ok: false }, typed: 0 })
    t.watcher.stopAll()
  })

  // Real screens of one permission at two heights (#6258): the records name its call as the one open.
  describe('a permission whose pane changes height', () => {
    const at = (size: string) => screen(`low-permission-2.1.358-${size}`), CALL = 'toolu_2'
    type State = { pane: string; asking: string | null; openCall?: string; size?: string }
    /** [pane] in a pane [size] wide and high (`80x14`). */
    const sized = (size: string, pane = at(size)) => ({ pane, size })
    const offered = (t: ReturnType<typeof daemon>): string[] => t.onQuestion.mock.lastCall![2][0].options
    const free = (t: ReturnType<typeof daemon>) => offered(t).filter((label) => !label.endsWith('(answer on the computer)')).length

    it.each([['80x10', '80x14'], ['80x10', '80x12'], ['80x8', '80x12'], ['80x6', '80x14'], ['42x9', '42x16'], ['80x12', '80x14'], ['80x6', '80x10']])(
      'is one request, its card changed in its place: %s and %s', async (low, tall) => {
        for (const sizes of [[low, tall, low, tall], [tall, low, tall, low]]) {
          const state: State = { ...sized(sizes[0]), asking: FIRST, openCall: CALL }, t = daemon(state)
          for (const size of sizes) {
            Object.assign(state, sized(size))
            await t.polls(4)
            expect(offered(t), size).toEqual(read(state.pane).rows.map((row) => row.onComputer ? `${row.label} (answer on the computer)` : row.label))
          }
          expect(new Set(t.ids()).size).toBe(1)
          expect(t.onQuestion.mock.calls.length).toBeLessThanOrEqual(sizes.length)
          expect(t.onQuestionGone).not.toHaveBeenCalled()
          t.watcher.stopAll()
        }
      })

    it('takes its yes only while all of its answers are drawn', async () => {
      const state: State = { ...sized('80x14'), asking: FIRST, openCall: CALL }, t = daemon(state)
      await t.polls(3)
      Object.assign(state, sized('80x10'))
      expect(await t.answer(t.ids()[0], 'Yes')).toMatchObject({ result: { ok: false }, typed: 0 })
      await t.polls(3)
      expect(free(t)).toBe(0)
      expect(await t.answer(t.ids()[0], 'Yes')).toMatchObject({ result: { ok: false }, typed: 0 })
      Object.assign(state, sized('80x14'))
      await t.polls(3)
      expect(await t.answer(t.ids()[0], 'Yes')).toEqual({ result: { ok: true }, typed: 1 })
      t.watcher.stopAll()
    })

    // In doubt it is another request: a second ring, never one card for two.
    const other = (size: string) => at(size).replaceAll('touch notes.txt', 'touch other.txt')
    it.each<[string, Partial<State>, Partial<State>, Partial<State>?, Partial<State>?]>([
      ['another command, low', sized('80x14'), sized('80x10', other('80x10'))],
      ['another command, tall', sized('80x10'), sized('80x14', other('80x14'))],
      ['another choice', sized('80x12'), sized('80x14', at('80x14').replace('switch to auto mode', 'switch to plan mode'))],
      ['others waited with it', sized('80x14', at('80x14').replace('Bash command', `${'Bash command'.padEnd(72)}1 of 2`)), sized('80x10')],
      // A call let go on stays open while it runs, and a subagent's cut dialog names no one.
      ['the pane is as high as it was', sized('80x14'), sized('80x14', at('80x12'))],
      ['the pane is of no known size', { pane: at('80x14') }, { pane: at('80x10') }],
      ['a subagent\'s, by its heading', sized('80x10'), sized('80x14', at('80x14').replace('Bash command', 'Bash command · from the worker agent'))],
      ['its question alone the same', sized('80x14'), sized('80x5', at('80x6').split('\n').slice(at('80x6').split('\n').findIndex((line) => line.includes('Do you want to proceed?'))).join('\n'))],
      ['its question alone in sight, over all of its choices', sized('42x12'), sized('42x16')],
      ['its width changed too', sized('80x14'), sized('81x10', at('80x10'))],
      ['told before its call was named, and another\'s is', sized('80x10'), sized('80x14'), { openCall: undefined }, { openCall: 'toolu_3', asking: '1766538000000|toolu_2' }],
      ['the call open is another', sized('80x10'), sized('80x14'), {}, { openCall: 'toolu_3', asking: '1766538000000|toolu_2' }],
      ['no one call known open', sized('80x10'), sized('80x14'), { openCall: undefined, asking: null }],
      ['its call no more known', sized('80x10'), sized('80x14'), {}, { openCall: undefined, asking: null }],
    ])('is asked anew where it may be another: %s', async (what, first, then, before = {}, after = {}) => {
      const state: State = { pane: '', asking: FIRST, openCall: CALL, ...first, ...before }, t = daemon(state)
      if (what.startsWith('others')) expect(read(first.pane!).waiting).toBe(2)
      await t.polls(3)
      Object.assign(state, then, after)
      await t.polls(3)
      expect(t.ids()).toHaveLength(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    it('a read that missed it: what is drawn next is another, and an answer to the first types nothing', async () => {
      for (const [first, then] of [['80x14', '80x12'], ['80x10', '80x14']]) {
        const state: State = { ...sized(first), asking: FIRST, openCall: CALL }, t = daemon(state)
        await t.polls(3)
        Object.assign(state, { pane: '' })
        await t.polls(1)
        Object.assign(state, sized(then))
        await t.polls(3)
        expect(new Set(t.ids()).size).toBe(2)
        expect(await t.answer(t.ids()[0], 'No')).toMatchObject({ result: { ok: false }, typed: 0 })
        t.watcher.stopAll()
      }
    })

    it('one that differs in a blank alone is another', async () => {
      const state: State = { ...sized('80x14'), asking: FIRST, openCall: CALL }, t = daemon(state)
      await t.polls(3)
      Object.assign(state, sized('80x10'))
      await t.polls(3)
      const told = t.ids().at(-1)!
      expect(told).toBe(t.ids()[0])
      Object.assign(state, sized('80x14', at('80x14').replace('two made-up', 'two\u00a0made-up')))
      await t.polls(2)
      // Another row drawn: the pane is drawn anew.
      state.pane = state.pane.replace('tab to amend', 'tab to add more')
      await t.polls(3)
      expect(free(t)).toBeGreaterThan(1)
      expect(t.ids().at(-1)).not.toBe(told)
      t.watcher.stopAll()
    })

    it('one drawn whole after a low one is the whole one told before it, to the letter, or another', async () => {
      const state: State = { ...sized('80x14'), asking: FIRST, openCall: CALL }, t = daemon(state)
      await t.polls(3)
      Object.assign(state, sized('80x6'))
      await t.polls(3)
      const told = t.ids()[0]
      Object.assign(state, sized('80x14', at('80x14').replace('Make two made-up notes files', 'Make three made-up files')))
      await t.polls(3)
      expect(t.ids().at(-1)).not.toBe(told)
      expect(await t.answer(told, 'Yes')).toMatchObject({ result: { ok: false }, typed: 0 })
      t.watcher.stopAll()
    })

    it('after a key from here, what is drawn at another height is asked anew', async () => {
      const state: State & { keyed?: () => boolean } = { ...sized('80x14'), asking: FIRST, openCall: CALL }, t = daemon(state)
      await t.polls(3)
      state.keyed = () => (Object.assign(state, sized('80x10')), true)
      await t.answer(t.ids()[0], 'No')
      await t.polls(3)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    // The records come a little behind the screen.
    it('once the records name another call, the card kept over a change of height is asked anew', async () => {
      const state: State = { ...sized('80x14'), asking: FIRST, openCall: CALL }, t = daemon(state)
      await t.polls(3)
      Object.assign(state, sized('80x10'))
      await t.polls(3)
      Object.assign(state, { asking: '1766538000000|toolu_2', openCall: 'toolu_3' })
      await t.polls(3)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })
  })

  // Held by its whole body, as an approval is: its mark is its hook's words', the same however much of it the pane shows.
  it('a yes-or-no question keeps its card as a pane one row shorter cuts its top', async () => {
    const yesNo = (name: string) => screen(name).replace('Redis', 'Yes').replace('Postgres', 'No')
    const state = { pane: yesNo('question-2opt-2.1.337-60x17'), asking: FIRST }
    const t = daemon(state, [{ question: CACHE, options: ['Yes', 'No'] }])
    await t.polls(2)
    state.pane = yesNo('question-2opt-2.1.337-60x16')
    expect(read(state.pane).partial).toBe(true)
    await t.polls(2)
    expect(t.ids()).toHaveLength(1)
    expect(await t.answer(t.ids()[0], 'No')).toEqual({ result: { ok: true }, typed: 1 })
    t.watcher.stopAll()
  })

  // Claude Code 2.1.357's own tabs, a real screen for each step (#6158).
  const DRINK = { question: 'Tea or coffee?', options: ['Tea', 'Coffee'] }, WITH = { question: 'Milk or lemon?', options: ['Milk', 'Lemon'] }
  const ASK_FIRST = screen('ask-first-2.1.357-80x24'), ASK_SECOND = screen('ask-second-2.1.357-80x24')

  it('2.1.357: back on the first and on again, the second has its own id back', async () => {
    const state = { pane: ASK_FIRST, asking: FIRST }
    const before = daemon(state, [DRINK, WITH])
    // Its option carries a ✔ once answered, so the first is another dialog then.
    for (const pane of [ASK_FIRST, ASK_SECOND, screen('ask-first-again-2.1.357-80x24'), ASK_SECOND]) {
      state.pane = pane
      await before.polls(2)
    }
    const [first, second, again] = before.ids()
    expect(before.ids()).toEqual([first, second, again, second])
    expect(new Set([first, second, again]).size).toBe(3)
    expect(await before.answer(first, 'Milk')).toMatchObject(STALE)
    expect(await before.answer(second, 'Milk')).toMatchObject({ result: { ok: true }, typed: 1 })
    before.watcher.stopAll()
  })

  // The tabs over it are the call's: the third answered while the second stands open, or the bar wrapped by another width.
  it.each([
    ['another of its call answered', '  Sweet   Submit', '  Sweet ✔   Submit'],
    ['its bar on two lines', '  Sweet   Submit', '  Sweet\n   Submit'],
  ])('2.1.357: a question keeps its id with %s', async (_name, from, to) => {
    const state = { pane: screen('ask-three-second-2.1.357-80x24'), asking: FIRST }
    const t = daemon(state)
    await t.polls(2)
    state.pane = edit(state.pane, [from, to])
    await t.polls(2)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it('2.1.357: two questions of one call that read alike are two', async () => {
    const alike = (pane: string) => pane.replaceAll('Milk', 'Tea').replaceAll('Lemon', 'Coffee').replaceAll('lemon', 'coffee')
    const state = { pane: ASK_FIRST, asking: FIRST }
    const t = daemon(state)
    await t.polls(2)
    // Answered in the terminal between two reads, so no read missed it.
    state.pane = alike(ASK_SECOND)
    expect(read(state.pane).question).toBe(read(ASK_FIRST).question)
    expect(await t.answer(t.ids()[0], 'Tea')).toMatchObject(STALE)
    await t.polls(2)
    expect(t.ids()).toHaveLength(2)
    expect(t.ids()[1]).not.toBe(t.ids()[0])
    t.watcher.stopAll()
  })

  it('2.1.357: several answers to one question are one id, its cursor on an option or on Submit, at either width', async () => {
    const panes = ['80x24', '43x24'].flatMap((size) => [screen(`ask-many-2.1.357-${size}`), screen(`ask-many-on-submit-2.1.357-${size}`)])
    const state = { pane: panes[0], asking: FIRST }
    const one = daemon(state)
    for (const pane of panes) {
      state.pane = pane
      await one.polls(2)
    }
    one.watcher.stopAll()
    expect(one.ids()).toHaveLength(1)
  })

  it.each([[true], [false]])('two questions of one call that read alike are two, their words told by the hook: %s', async (told) => {
    const about = (which: string) => `This is about the ${which}, and what it should do from now on.`
    const alike = (tab: 1 | 2) => tabbed(tab, 'Which one should it use?', ['Redis', 'Postgres'])
    const hooks = ['cache', 'queue'].map((which) => ({ question: `${about(which)}\nWhich one should it use?`, options: ['Redis', 'Postgres'] }))
    const state = { pane: alike(1), asking: FIRST }
    const { watcher, polls, ids, answer } = daemon(state, told ? hooks : [])
    await polls(2)
    // Answered in the terminal between two reads, so no read missed it.
    state.pane = alike(2)
    expect(await answer(ids()[0], 'Redis')).toMatchObject(STALE)
    await polls(2)
    expect(ids()).toHaveLength(2)
    expect(ids()[1]).not.toBe(ids()[0])
    expect(await answer(ids()[0], 'Redis')).toMatchObject(STALE)
    expect(await answer(ids()[1], 'Redis')).toMatchObject({ result: { ok: true }, typed: 1 })
    watcher.stopAll()
  })

  it.each<[string, (t: ReturnType<typeof daemon>, state: { pane: string }) => Promise<void>]>([
    ['it was answered from here', async (t) => { t.watcher.noteAnswered('session', t.ids()[0]) }],
    ['a read missed it', async (t, state) => { state.pane = ''; await t.polls(); state.pane = LINE }],
  ])('the same words asked again after %s are another question', async (_name, happens) => {
    const state = { pane: LINE, asking: FIRST }
    const t = daemon(state, [{ question: CACHE, options: FOUR }])
    await t.polls(2)
    await happens(t, state)
    state.asking = SECOND
    expect(await t.answer(t.ids()[0], 'Postgres')).toMatchObject(STALE)
    await t.polls(3)
    expect(t.ids()).toHaveLength(2)
    expect(t.ids()[1]).not.toBe(t.ids()[0])
    t.watcher.stopAll()
  })

  // A fork can ask next in the same words, and no record of its lead's says so (2.1.358).
  it('once an answer from here went in, the same words drawn next are another question, and so is the call\'s next', async () => {
    const state = { pane: tabbed(1, CACHE, FOUR), asking: FIRST }
    const t = daemon(state, [{ question: CACHE, options: FOUR }, { question: 'Which queue should the jobs use?', options: FOUR }])
    await t.polls(2)
    t.watcher.noteAnswered('session', t.ids()[0])
    await t.polls(3)
    expect(t.ids()).toHaveLength(2)
    state.pane = tabbed(2, 'Which queue should the jobs use?', FOUR)
    await t.polls(3)
    expect(t.ids()).toHaveLength(3)
    expect(new Set(t.ids()).size).toBe(3)
    t.watcher.stopAll()
  })

  it.each([['no record says it', null, null], ['its transcript was attached since', undefined, FIRST]])(
    'told with no asking known, it is told once while it is drawn, through a read that misses it too: %s', async (_how, asking, later) => {
    const state: { pane: string; asking: string | null | undefined } = { pane: LINE, asking }
    const t = daemon(state, [{ question: CACHE, options: FOUR }])
    await t.polls(3)
    Object.assign(state, { pane: '', asking: later })
    await t.polls()
    state.pane = LINE
    await t.polls(2)
    expect(new Set(t.ids()).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  // Its tabs are over the pane's top, so the screen says the call has more than one question and not which this is.
  it('one of a call of several whose tabs the pane cut is in doubt', async () => {
    const TABS_CUT = screen('question-tabs-2.1.339-60x24')
    // The next of the call may ask in the same last line and labels: only what else it says tells it apart.
    const state = { pane: TABS_CUT, asking: FIRST }
    const t = daemon(state)
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    state.pane = edit(TABS_CUT, ['Leave the cache as it is and measure first.', 'Leave the queue as it is and measure first.'])
    expect(await t.answer(t.ids()[0], 'Redis')).toMatchObject(STALE)
    await t.polls(3)
    expect(t.ids()).toHaveLength(2)
    t.watcher.stopAll()
  })

  it('told by its hook\'s words, a pane that cuts it, grows and cuts it again tells it once', async () => {
    const state = { pane: CUT_TOP, asking: FIRST }
    const t = daemon(state, [{ question: LONG, options: FOUR }])
    for (const pane of [CUT_TOP, WRAPPED, CUT_TOP]) { state.pane = pane; await t.polls(2) }
    expect(t.ids()).toHaveLength(1)
    state.pane = WRAPPED
    expect(await t.answer(t.ids()[0], 'Postgres')).toMatchObject({ result: { ok: true }, typed: 1 })
    t.watcher.stopAll()
  })

  // Someone who opens the agent to answer sizes its pane, and a read in the middle of that repaint finds nothing.
  it.each([
    ['its pane resized meanwhile', WRAPPED, edit(LINE, [CACHE, 'Which cache should the session store use for the binder and the\nrelay, now and next week?']), LONG],
    ['one of a call of several whose tabs the pane cut', screen('question-tabs-2.1.339-60x24'), screen('question-tabs-2.1.339-60x24'), CACHE],
  ])('past one read that missed it, the same asking is the same question, and takes its answer: %s', async (_how, before, after, question) => {
    const state = { pane: before, asking: FIRST }
    const t = daemon(state, [{ question, options: FOUR }])
    await t.polls(2)
    state.pane = ''
    await t.polls()
    state.pane = after
    await t.polls(2)
    expect(new Set(t.ids()).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(await t.answer(t.ids()[0], 'Postgres')).toEqual({ result: { ok: true }, typed: 1 })
    t.watcher.stopAll()
  })

  it('tells no client the mark or the place its id rests on', async () => {
    const t = daemon({ pane: tabbed(2, CACHE, FOUR), asking: FIRST })
    await t.polls()
    expect(t.onQuestion.mock.calls[0]).toEqual(['session', expect.any(String),
      [{ key: CACHE, q: CACHE, options: FOUR, multi: false, canText: true }], { permission: false, dialog: expect.any(String) }])
    t.watcher.stopAll()
  })

  // No record says which asking they are, so their words name them and a restart tells nothing twice.
  it('Claude Code\'s own menu keeps its id by its words over a restart, though its turn is over', async () => {
    const { told, toldAgain, again } = await overRestart({ pane: screen('usage-limit-menu-2.1.346-60x20'), asking: null }, [])
    again.watcher.stopAll()
    expect(toldAgain).toBe(told)
  })

  it('another engine\'s question keeps its id by its words', () => {
    const asked = parseEngineQuestionPane('opencode', readFileSync(new URL('./__fixtures__/question-opencode.txt', import.meta.url), 'utf8')) as QuestionView
    expect(asked.question).toBeTruthy()
    expect(questionRequestId('s1', asked, FIRST)).toBe(questionRequestId('s1', asked))
  })

  it('its id rests on its place in its call, and is new every time where that is not known', () => {
    const id = (place: number | null | undefined, asking = FIRST) => questionRequestId('s1', { ...read(LINE), place }, asking)
    expect(new Set([id(0), id(0), id(1), id(2), id(2), id(2, SECOND)]).size).toBe(4)
    expect(id(null)).not.toBe(id(null))
  })

  // The turn's end lets go of the hook's words: read by the screen alone from then on, it is the question told (#6141).
  it.each([
    ['alone', LINE, [{ question: CACHE, options: FOUR }], 'Redis'],
    ['the second of its call', tabbed(2, 'Which queue should it use?', ['Redis', 'SQS']), [{ question: CACHE, options: FOUR }, { question: 'Which queue should it use?', options: ['Redis', 'SQS'] }], 'SQS'],
  ])('left open by a Stop, it stays told under its id, and an answer to it goes in: %s', async (_how, pane, hooks, choice) => {
    const state: { pane: string; asking: string | null } = { pane, asking: FIRST }
    const t = daemon(state, hooks)
    await t.polls(3)
    state.asking = null
    t.watcher.linger('session', 'turn')
    await t.polls(4)
    expect(t.ids()).toHaveLength(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(await t.answer(t.ids()[0], choice)).toEqual({ result: { ok: true }, typed: 1 })
    t.watcher.stopAll()
  })

  // Asked again in the same words as soon as it was answered: the drive never sees the pane without it.
  describe('a key of ours went into it, and the same words are drawn', () => {
    const PERMISSION = screen('permission-ordinary-2.1.357-100x30')
    type State = Parameters<typeof daemon>[0]
    const NOT_TAKEN = { result: { ok: false, error: 'ANSWER_FAILED', detail: 'The question did not take the answer.' }, typed: 1 }
    const WENT_IN = { result: { ok: true }, typed: 1 }
    const told = async (state: State) => {
      const t = daemon(state)
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      return t
    }

    it.each<[string, string, string, boolean]>([
      ['a permission, in the next turn', PERMISSION, 'No', true],
      ['a permission, in its turn', PERMISSION, 'Yes', false],
      ['a question', LINE, 'Postgres', false],
    ])('asked again at once, the answer went in, and it is told as another: %s', async (_what, pane, choice, turns) => {
      const state: State = { pane, asking: FIRST, openCall: 'toolu_2' }
      const t = await told(state)
      state.keyed = () => {
        state.asking = SECOND
        if (turns) { t.watcher.linger('session', 'turn'); t.watcher.start('session'); t.watcher.noteTurnStart('session') }
        return true
      }
      expect(await t.answer(t.ids()[0], choice)).toEqual(WENT_IN)
      // The same answer sent twice does its work once.
      expect(await t.answer(t.ids()[0], choice)).toMatchObject(STALE)
      await t.polls(3)
      expect(t.ids()).toHaveLength(2)
      expect(await t.answer(t.ids()[0], choice)).toMatchObject(STALE)
      state.keyed = undefined
      expect(await t.answer(t.ids()[1], choice)).toEqual(WENT_IN)
      t.watcher.stopAll()
    })

    it.each([['a permission', PERMISSION, 'No'], ['a question', LINE, 'Postgres'], ['boxes to tick', MANY, read(MANY).rows[1].label]])(
      'not taken, it keeps its id in silence, the answer says so, and a second try goes in: %s', async (_what, pane, choice) => {
        const state: State = { pane, asking: FIRST, keyed: () => true }
        const t = await told(state)
        expect(await t.answer(t.ids()[0], choice)).toEqual(NOT_TAKEN)
        await t.polls(3)
        expect(t.ids()).toHaveLength(1)
        expect(t.onQuestionGone).not.toHaveBeenCalled()
        state.keyed = undefined
        expect(await t.answer(t.ids()[0], choice)).toEqual(WENT_IN)
        t.watcher.stopAll()
      })

    it('the log says nothing typed only of an answer no key went in for', async () => {
      const state: State = { pane: MANY, asking: FIRST }
      const t = await told(state)
      const said = () => vi.mocked(console.log).mock.lastCall?.[0]
      expect(await t.answer('q_0a1b2c3d', read(MANY).rows[1].label)).toMatchObject(STALE)
      expect(said()).toMatch(/refused · STALE_QUESTION, nothing typed \(req=q_0a1b2c3d\)$/)
      // Its box ticked, another hand ends it before our Submit.
      state.keyed = () => { state.pane = ''; return true }
      expect(await t.answer(t.ids()[0], read(MANY).rows[1].label)).toMatchObject({ result: { error: 'STALE_QUESTION' }, typed: 1 })
      expect(said()).toMatch(/refused · STALE_QUESTION, after a key went in \(req=q_\w+\)$/)
      t.watcher.stopAll()
    })

    it.each<[string, boolean, string, string | null]>([
      ['the records come after the drive gave up', true, FIRST, SECOND],
      ['a key failed, and it may have gone in', false, FIRST, SECOND],
    ])('told as another once the records say so: %s', async (_how, took, before, after) => {
      const state: State = { pane: PERMISSION, asking: before, keyed: () => took }
      const t = await told(state)
      expect(await t.answer(t.ids()[0], 'No')).toMatchObject({ result: { ok: false, error: 'ANSWER_FAILED' }, typed: 1 })
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      state.asking = after
      expect(await t.answer(t.ids()[0], 'No')).toMatchObject(STALE)
      await t.polls(3)
      expect(t.ids()).toHaveLength(2)
      expect(t.ids()[1]).not.toBe(t.ids()[0])
      t.watcher.stopAll()
    })

    it('in doubt which asking it is, it is told once more', async () => {
      const state: State = { pane: PERMISSION, asking: null, keyed: () => true }
      const t = await told(state)
      expect(await t.answer(t.ids()[0], 'No')).toEqual(NOT_TAKEN)
      await t.polls(4)
      expect(new Set(t.ids()).size).toBe(2)
      expect(t.ids()).toHaveLength(2)
      t.watcher.stopAll()
    })

    it('another call settles beside it as its key is not taken: the answer says so', async () => {
      const state: State = { pane: PERMISSION, asking: FIRST, openCall: 'toolu_2' }
      const t = await told(state)
      state.keyed = () => { state.asking = '1766538000000|toolu_9'; return true }
      expect(await t.answer(t.ids()[0], 'No')).toEqual(NOT_TAKEN)
      t.watcher.stopAll()
    })

    // A message waiting in the queue: its turn's first call asks before that turn is seen to start.
    it.each([['told as that turn\'s, whose call is open', 'toolu_3', 2], ['not told, with no call of that turn open', undefined, 1]] as const)(
      'drawn already as the next turn is seen to start: %s', async (_what, openCall, tellings) => {
        const state: State = { pane: PERMISSION, asking: FIRST, openCall: 'toolu_2' }
        const t = await told(state)
        expect(await t.answer(t.ids()[0], 'No')).toEqual(WENT_IN)
        Object.assign(state, { pane: PERMISSION, asking: '1766538009000|', openCall })
        t.watcher.linger('session', 'turn')
        t.watcher.start('session')
        t.watcher.noteTurnStart('session')
        await t.polls(3)
        expect(new Set(t.ids()).size).toBe(tellings)
        expect(t.ids()).toHaveLength(tellings)
        t.watcher.stopAll()
      })

    it('refused before any key, it stays held while another call settles beside it', async () => {
      const state: State = { pane: PERMISSION, asking: FIRST, keyed: () => 'refused' }
      const t = await told(state)
      expect(await t.answer(t.ids()[0], 'No')).toMatchObject({ result: { ok: false, error: 'ANSWER_BUSY' } })
      state.asking = SECOND
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it('the next question of its call reads alike: the answer went in, and that one is told once', async () => {
      const state: State = { pane: tabbed(1, CACHE, FOUR), asking: FIRST, keyed: () => { state.pane = tabbed(2, CACHE, FOUR); return true } }
      const t = await told(state)
      expect(await t.answer(t.ids()[0], 'Redis')).toEqual(WENT_IN)
      expect(await t.answer(t.ids()[0], 'Redis')).toMatchObject(STALE)
      await t.polls(4)
      expect(t.ids()).toHaveLength(2)
      state.keyed = undefined
      expect(await t.answer(t.ids()[1], 'Postgres')).toEqual(WENT_IN)
      t.watcher.stopAll()
    })
  })
})

// A permission that names a subagent, or whose heading is off the pane, says no place, and a fork's question is drawn as its
// lead's would be: the lead's records say nothing of it, and it is told again wherever it can't be known for the one told (#6153).
describe('a dialog not known for the lead\'s (#6153)', () => {
  const POLL_MS = 1_500
  // The lead's turn with `toolu_2` open, the same once that call settled, and its next turn.
  const FIRST = '1766538000000|toolu_1', SECOND = '1766538000000|toolu_2', NEXT = '1766538009000|'
  const screen = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
  const LEAD = screen('permission-ordinary-2.1.357-100x30'), TALL = screen('permission-rows-cut-2.1.357-100x12')
  const AGENTS = [['a command', screen('permission-teammate-2.1.357-100x30')], ['the sandbox\'s network request', screen('teammate-network-host-lead-2.1.351-100x30')]]
  // The questions are a fork's: the lead has no question's call open.
  const ANYONES = [...AGENTS, ['a question', screen('question-4opt-2.1.337-60x27')], ['boxes to tick', screen('question-multi-2.1.339-60x26')]]
  const inspect = (pane: string) => screenFor('claude').inspect(pane)
  /** A daemon over [state]'s pane, its watcher and its answers wired as core/questions.ts wires them. A key closes the
   *  dialog, unless `keyed` says else; `question`: the lead's open call is a question of its own. */
  const daemon = (state: { pane: string; asking: string | null | undefined; call?: string; question?: boolean; keyed?: () => void }) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onQuestion = vi.fn(), onDialog = vi.fn(), onQuestionGone = vi.fn(), waits = vi.fn(async () => {})
    const apply = vi.fn(async () => { if (state.keyed) state.keyed(); else state.pane = ''; return true })
    const records = { asking: () => state.asking, openCall: () => state.call, questionOpen: () => state.question === true }
    const watcher = new QuestionWatcher({ getSession: row, capture: async () => state.pane, hasDevice: () => true, ...records,
      readPane: async (_session, pane) => inspect(pane), onQuestion, onDialog, onQuestionGone })
    const controller = new AskQuestionController({ getSession: row, capture: async () => state.pane, acquireControl: () => () => {}, wait: waits, ...records,
      readQuestion: async (_session, pane) => { const { dialog, question } = inspect(pane); return dialog === 'draft' ? dialog : question },
      sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true),
      questionControlFor: () => ({ apply }), heldRequestId: (id, view) => watcher.heldRequestId(id, view), wasLetGo: (id, view) => watcher.wasLetGo(id, view),
      heldQuestion: (id, requestId, view) => watcher.heldQuestion(id, requestId, view),
      onKeyed: (id, requestId) => watcher.noteKeyed(id, requestId), onAnswered: (id, requestId) => watcher.noteAnswered(id, requestId) })
    // Its last row, a No, unless [label] says another: the only one the network request takes from afar.
    const answer = (requestId: string, label?: string) => {
      const { question, rows } = inspect(state.pane).question as QuestionView
      return controller.answer({ sessionId: 'session', requestId, answers: { [question]: label ?? rows.at(-1)!.label } })
    }
    const nextTurn = () => { watcher.linger('session', 'turn'); watcher.start('session'); watcher.noteTurnStart('session') }
    watcher.start('session')
    return { watcher, controller, onQuestion, onDialog, onQuestionGone, waits, apply, answer, nextTurn, ids: () => onQuestion.mock.calls.map((call) => call[1] as string),
      polls: (count = 1) => vi.advanceTimersByTimeAsync(POLL_MS * count) }
  }
  type State = Parameters<typeof daemon>[0]

  it.each(ANYONES)('stays open when the lead\'s other call settles: %s', async (_what, pane) => {
    const state: State = { pane, asking: FIRST, call: 'toolu_2' }
    const t = daemon(state)
    await t.polls(2)
    // Its key is not taken, and the lead's call settles beside it: that is no answer taken.
    state.keyed = () => { state.asking = SECOND; state.call = undefined }
    expect(await t.answer(t.ids()[0])).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The question did not take the answer.' })
    expect(t.apply).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each(ANYONES)('is not told a second time when the lead\'s other call settles as a read misses it: %s', async (_what, pane) => {
    const state: State = { pane, asking: FIRST, call: 'toolu_2' }
    const t = daemon(state)
    await t.polls(2)
    Object.assign(state, { pane: '', asking: SECOND, call: undefined })
    await t.polls()
    state.pane = pane
    await t.polls(2)
    expect(new Set(t.ids()).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  // The lead's transcript says nothing of it, so there is nothing to wait for.
  it.each(ANYONES)('just after a start it is told at the first read, the lead\'s transcript not attached yet: %s', async (_what, pane) => {
    const t = daemon({ pane, asking: undefined })
    await t.polls()
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it.each(ANYONES)('just after a start an answer to one told before is refused with no wait, and types nothing: %s', async (_what, pane) => {
    const t = daemon({ pane, asking: undefined })
    expect(await t.answer('q_0a1b2c3d')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(t.waits).not.toHaveBeenCalled()
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  // What it costs the lead's own where its heading is off the pane: past a read that missed it the card told stays.
  it('the lead\'s own, taller than its pane, asked again in the same words after a read that missed it, keeps its card and does not ring anew', async () => {
    const state: State = { pane: TALL, asking: FIRST, call: 'toolu_2' }
    const t = daemon(state)
    await t.polls(2)
    Object.assign(state, { pane: '', asking: SECOND, call: 'toolu_3' })
    await t.polls()
    state.pane = TALL
    await t.polls(2)
    expect(new Set(t.ids()).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  /** The one id [pane] is told under before a restart, and after it, by the daemon started again. */
  const overRestart = async (pane: string) => {
    const before = daemon({ pane, asking: FIRST, call: 'toolu_2' })
    await before.polls(2)
    before.watcher.stopAll()
    const again = daemon({ pane, asking: FIRST, call: 'toolu_2' })
    await again.polls(2)
    expect([before.ids().length, again.ids().length]).toEqual([1, 1])
    return { told: before.ids()[0], toldAgain: again.ids()[0], again }
  }

  it('the lead\'s own keeps its id over a restart while a subagent works', async () => {
    const { told, toldAgain, again } = await overRestart(LEAD)
    expect(toldAgain).toBe(told)
    again.watcher.stopAll()
  })

  /** [pane] with [count] in place of its own `1 of 2`, or none. */
  const counted = (pane: string, count: string) =>
    pane.replace(/ {2,}((?:\u001b\[[0-9;]*m)*)1 of 2/, (drawn, sgr: string) => count === 'none' ? sgr : drawn.slice(0, -6) + count)

  // Claude Code writes how many requests wait on the heading of a dialog already open too (2.1.358).
  describe('the count of what waits (#6172)', () => {
    const LEADS = screen('permission-count-2.1.358-43x40'), FIRST_OF_TWO = screen('permission-subagent-count-first-2.1.358-100x40')
    const WHOSE = [['the lead\'s own', LEADS], ['a subagent\'s', FIRST_OF_TWO]]

    it.each(WHOSE)('comes to an open dialog and grows: one alert, and the first card\'s Yes goes in: %s', async (_whose, pane) => {
      const state: State = { pane: counted(pane, 'none'), asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = pane
      await t.polls(2)
      state.pane = counted(pane, '1 of 3')
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      expect(await t.answer(t.ids()[0], 'Yes')).toEqual({ ok: true })
      expect(t.apply).toHaveBeenCalledOnce()
      t.watcher.stopAll()
    })

    it('the next of two alike is told', async () => {
      const state: State = { pane: FIRST_OF_TWO, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = screen('permission-subagent-count-second-2.1.358-100x40')
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    // The total may rise with a request that comes; when it falls, another may be drawn.
    it.each([[['1 of 2', 'none']], [['1 of 3', '1 of 2']], [['none', '1 of 3', '1 of 2']]])('its total falls under a subagent\'s: a new id, and the first card\'s answer types nothing: %j', async (counts) => {
      const state: State = { pane: counted(FIRST_OF_TWO, counts[0]), asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      for (const count of counts.slice(0, -1)) {
        state.pane = counted(FIRST_OF_TWO, count)
        await t.polls(2)
      }
      expect(t.ids()).toHaveLength(1)
      state.pane = counted(FIRST_OF_TWO, counts.at(-1)!)
      expect(await t.answer(t.ids()[0], 'Yes')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
      expect(t.apply).not.toHaveBeenCalled()
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      expect(await t.answer(t.ids()[1], 'Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it.each([['rises', 'none', '1 of 2', 1], ['falls', '1 of 2', 'none', 2]])('a subagent\'s total %s over a read that missed its dialog', async (_what, before, after, alerts) => {
      const state: State = { pane: counted(FIRST_OF_TWO, before), asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = ''
      await t.polls()
      state.pane = counted(FIRST_OF_TWO, after)
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(alerts)
      t.watcher.stopAll()
    })

    // The network request, which a short pane cuts at its choices, where no heading and no count is drawn (#6154).
    const HOST = stripAnsi(AGENTS[1][1]).replace(/^ Network request outside of sandbox · from the worker agent/m, (heading) => `${heading.padEnd(93)}1 of 2`)
    const HOST_CUT = HOST.replace(/^[^]*\n(?= ❯ 1\. )/, ''), OVER = screen('draft-permission-2.1.358-100x30')

    it('is read off the network request, and none off one cut by its pane', () => {
      expect(inspect(HOST).question).toMatchObject({ waiting: 2, place: null })
      expect(inspect(HOST_CUT).question).toMatchObject({ partial: true })
      expect(inspect(HOST_CUT).question).not.toHaveProperty('waiting')
    })

    // That it draws none there says nothing of the total: it is compared once read whole.
    it.each([
      ['cut', '1 of 2', 1, HOST, HOST_CUT], ['cut', '1 of 3', 1, HOST, HOST_CUT], ['cut', 'none', 2, HOST, HOST_CUT],
      ['under a draft', '1 of 2', 1, FIRST_OF_TWO, OVER], ['under a draft', '1 of 3', 1, FIRST_OF_TWO, OVER], ['under a draft', 'none', 2, FIRST_OF_TWO, OVER],
    ])('a subagent\'s of `1 of 2`, then %s, then whole with %s: requests told, %i', async (_how, count, alerts, pane, over) => {
      const state: State = { pane, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = over
      await t.polls(3)
      state.pane = counted(pane, count)
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(alerts)
      expect(t.onDialog).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it.each([['cut', HOST, HOST_CUT], ['over a draft', FIRST_OF_TWO, OVER]])('a subagent\'s told %s, then by its words and a count, is one until its total falls', async (_how, pane, over) => {
      const state: State = { pane: over, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      t.watcher.awaitDialog('session')
      await t.polls(3)
      const id = t.onDialog.mock.calls[0][1]
      for (const count of ['1 of 2', '1 of 3']) { state.pane = counted(pane, count); await t.polls(2) }
      expect(t.ids()).toEqual([id])
      state.pane = counted(pane, '1 of 2')
      await t.polls(2)
      expect(t.ids()).toEqual([id, expect.not.stringMatching(id)])
      t.watcher.stopAll()
    })

    // Answered here and still drawn, it is the turn before's to the next turn. Fewer waiting, another may stand in its place.
    it.each<[string, string[], string, number]>([
      ['falls by the next turn\'s start', [], 'none', 2], ['falls after a read of it', ['1 of 2'], 'none', 2], ['rises, then falls', ['1 of 2', '1 of 3'], '1 of 2', 2],
      ['stays', ['1 of 2'], '1 of 2', 1], ['rises', ['1 of 2'], '1 of 3', 1],
    ])('a subagent\'s answered as a turn ends, its total %s', async (_what, reads, last, alerts) => {
      const state: State = { pane: FIRST_OF_TWO, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane: counted(FIRST_OF_TWO, reads[0] ?? last), asking: NEXT, call: undefined })
      t.nextTurn()
      for (const count of [...reads, last, last]) { state.pane = counted(FIRST_OF_TWO, count); await t.polls() }
      expect(new Set(t.ids()).size).toBe(alerts)
      t.watcher.stopAll()
    })

    it('a subagent\'s drawn as a prompt is typed here is told once its total falls', async () => {
      const state: State = { pane: FIRST_OF_TWO, asking: NEXT }
      const t = daemon(state)
      t.watcher.notePrompt('session', state.pane, inspect(state.pane).question)
      t.watcher.noteTurnStart('session')
      await t.polls(2)
      expect(t.ids()).toEqual([])
      state.pane = counted(FIRST_OF_TWO, 'none')
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it('the lead\'s own answered as its turn ends, its total falls: not told anew', async () => {
      const state: State = { pane: LEADS, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane: LEADS, asking: NEXT, call: undefined })
      t.nextTurn()
      await t.polls()
      state.pane = counted(LEADS, 'none')
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it('a subagent\'s total rises at the read of its turn\'s end, then falls: told anew', async () => {
      const state: State = { pane: counted(FIRST_OF_TWO, 'none'), asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = FIRST_OF_TWO
      t.watcher.linger('session', 'turn')
      await vi.advanceTimersByTimeAsync(0)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      state.pane = counted(FIRST_OF_TWO, 'none')
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    it('its total falls under the lead\'s own, its asking the same: one alert, and the first card\'s Yes goes in', async () => {
      const state: State = { pane: LEADS, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      state.pane = counted(LEADS, 'none')
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      expect(await t.answer(t.ids()[0], 'Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('the lead\'s own keeps its id over a restart, a count on it since', async () => {
      const before = daemon({ pane: counted(LEADS, 'none'), asking: FIRST, call: 'toolu_2' })
      await before.polls(2)
      before.watcher.stopAll()
      const again = daemon({ pane: LEADS, asking: FIRST, call: 'toolu_2' })
      await again.polls(2)
      expect(again.ids()).toEqual(before.ids())
      again.watcher.stopAll()
    })
  })

  // Claude Code draws an open dialog again at its pane's new width: its rows, and a long command, break at other places
  // (2.1.358). The records name the one call open, and what a call asks for does not change.
  describe('drawn again at another width (#6172)', () => {
    const MAIN = Object.fromEntries([100, 60, 43].map((width) => [width, screen(`permission-width-2.1.358-${width}x40`)]))
    const EDIT = Object.fromEntries([100, 60, 43].map((width) => [width, screen(`permission-width-edit-2.1.358-${width}x40`)]))
    /** The lead's command at [width] with [rows] in its box, drawn as Claude Code draws one row or more. */
    const boxed = (width: number, ...rows: string[]) => {
      const pane = stripAnsi(MAIN[width]).replace('\n touch made.txt\n', () => `\n${rows.map((line) => rows.length > 1 ? ` │ ${line}` : ` ${line}`).join('\n')}\n`)
      expect(inspect(pane).question).toMatchObject({ command: rows.join('\n'), whole: true })
      return pane
    }
    const AGENTS = Object.fromEntries([100, 60, 43].map((width) => [width, screen(`permission-subagent-width-2.1.358-${width}x40`)]))
    // Without a gutter (#6244), at 80 columns and at 43.
    const [ONE, TWO] = ['80x23', '43x45'].map((size) => screen(`permission-wrapped-variable-2.1.357-${size}`))
    const WIDE = boxed(100, 'touch made.txt && echo done'), NARROW = boxed(60, 'touch made.txt &&', 'echo done')
    /** An answer to the card first told, by its choice alone or with all it showed, as a client that reviews it sends. */
    const first = (t: ReturnType<typeof daemon>, how: string, choice = 'Yes') => {
      const [, requestId, asked] = t.onQuestion.mock.calls[0]
      return t.controller.answer({ sessionId: 'session', requestId, answers: { [asked[0].key]: choice }, ...(how === 'reviewed' && { expectedQuestions: asked }) })
    }
    const told = async (pane: string, state: Partial<State> = {}) => {
      const now: State = { pane, asking: FIRST, call: 'toolu_2', ...state }
      const t = daemon(now)
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      return { t, state: now }
    }
    const HOW = ['plain', 'reviewed'], STALE = { ok: false, error: 'STALE_QUESTION' }

    describe.each(HOW)('one alert, and the first card\'s Yes goes in: %s', (how) => {
      it.each([
        ['a command, 100 to 60', [MAIN[100], MAIN[60]]], ['a command, 60 to 43', [MAIN[60], MAIN[43]]], ['a command, 43 to 100', [MAIN[43], MAIN[100]]],
        ['a command at 100, 60, 43 and 100', [MAIN[100], MAIN[60], MAIN[43], MAIN[100]]], ['an Edit, 100 to 60', [EDIT[100], EDIT[60]]],
        ['an Edit at 100, 60, 43 and 100', [EDIT[100], EDIT[60], EDIT[43], EDIT[100]]], ['an Edit, 43 to 60', [EDIT[43], EDIT[60]]],
        ['a command that breaks elsewhere', [WIDE, NARROW]], ['the same and back', [WIDE, NARROW, WIDE]],
        ['a command of two rows without a gutter, and back', [ONE, TWO, ONE]],
      ])('%s', async (_what, panes) => {
        const { t, state } = await told(panes[0])
        for (const pane of panes.slice(1)) { state.pane = pane; await t.polls(2) }
        expect(t.ids()).toHaveLength(1)
        expect(t.onQuestionGone).not.toHaveBeenCalled()
        expect(await first(t, how)).toEqual({ ok: true })
        expect(t.apply).toHaveBeenCalledOnce()
        t.watcher.stopAll()
      })

      it('the answer comes before a read of the new width', async () => {
        const { t, state } = await told(WIDE)
        state.pane = NARROW
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('a read missed it as it was drawn anew: its id and its words stay', async () => {
        const { t, state } = await told(WIDE)
        state.pane = ''
        await t.polls()
        state.pane = NARROW
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(1)
        expect(t.onQuestion.mock.lastCall![2]).toEqual(t.onQuestion.mock.calls[0][2])
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('the read at its turn\'s end is the first of the new width', async () => {
        const { t, state } = await told(WIDE)
        state.pane = NARROW
        t.watcher.linger('session', 'turn')
        await vi.advanceTimersByTimeAsync(0)
        await t.polls(3)
        expect(t.ids()).toHaveLength(1)
        expect(t.onQuestionGone).not.toHaveBeenCalled()
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('its call is written after it was told', async () => {
        const { t, state } = await told(WIDE, { call: undefined })
        state.call = 'toolu_2'
        await t.polls()
        state.pane = NARROW
        await t.polls(2)
        expect(t.ids()).toHaveLength(1)
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('another call settled beside it, its own still open', async () => {
        const { t, state } = await told(WIDE)
        state.asking = '1766538000000|toolu_9'
        await t.polls(2)
        state.pane = NARROW
        await t.polls(2)
        expect(t.ids()).toHaveLength(1)
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      // Under a draft none of its words are read, so the read after it is still the first at a new width (#6173).
      it('under a draft as its pane is resized', async () => {
        const { t, state } = await told(WIDE)
        state.pane = screen('draft-permission-2.1.358-40x24')
        await t.polls(3)
        state.pane = NARROW
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(1)
        expect(t.onDialog).not.toHaveBeenCalled()
        expect(t.onQuestionGone).not.toHaveBeenCalled()
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('told over a draft, then by its words, then at a new width', async () => {
        const state: State = { pane: screen('draft-permission-2.1.358-40x24'), asking: FIRST, call: 'toolu_2' }
        const t = daemon(state)
        t.watcher.awaitDialog('session')
        await t.polls(3)
        state.pane = NARROW
        await t.polls(2)
        state.pane = WIDE
        await t.polls(2)
        expect(t.ids()).toEqual([t.onDialog.mock.calls[0][1]])
        expect(t.onQuestionGone).not.toHaveBeenCalled()
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('its pane goes back before the poll after that read', async () => {
        const { t, state } = await told(WIDE)
        state.pane = NARROW
        t.watcher.linger('session', 'turn')
        await vi.advanceTimersByTimeAsync(0)
        state.pane = WIDE
        await t.polls(3)
        expect(t.ids()).toHaveLength(1)
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('the count of what waits comes with the new width, and goes with the next', async () => {
        const { t, state } = await told(WIDE)
        state.pane = NARROW.replace('\n Bash command\n', `\n Bash command${' '.repeat(40)}1 of 2\n`)
        expect(inspect(state.pane).question).toMatchObject({ waiting: 2 })
        await t.polls(2)
        state.pane = WIDE
        await t.polls(2)
        expect(t.ids()).toHaveLength(1)
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('drawn anew as our key went in and not taken: the answer says so, and a second try goes in', async () => {
        const { t, state } = await told(WIDE)
        state.keyed = () => { state.pane = NARROW }
        expect(await first(t, how)).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
        expect(t.apply).toHaveBeenCalledOnce()
        await t.polls(2)
        expect(t.ids()).toHaveLength(1)
        state.keyed = undefined
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })
    })

    // The records are read a little behind the screen: the last call may still be open as the next request is drawn.
    const APART = boxed(100, 'touch made.txt && echo do ne')
    const SECOND_OF_TWO = NARROW.replace('\n Bash command\n', `\n Bash command${' '.repeat(40)}2 of 2\n`)
    /** The lead's Edit at [width] with [row] as the line it adds. */
    const adding = (width: number, row: string) => stripAnsi(EDIT[width]).replace(' 1 +two', () => ` 1 +${row}`)
    /** The lead's command at [width] with [rows] as the description over its box. */
    const described = (width: number, ...rows: string[]) => stripAnsi(MAIN[width]).replace('\n Make a file\n', () => `\n${rows.map((line) => ` ${line}`).join('\n')}\n`)
    /** The plan recorded at 100 columns with [step] in it, its rules as a pane of [width] draws them. */
    const plan = (width: number, step = 'Make a file') => stripAnsi(screen('permission-ready-plan-2.1.358-100x40'))
      .replace('1. Make a file', () => `1. ${step}`).replace(/([\u2594\u254c\u2500])\1{90,}/g, (rule, one: string) => one.repeat(rule.length - 100 + width))
    // A folder of 40 letters: on one row at 100 columns, broken inside its name at 43, where its row reads two ways.
    const FOLDER = `/tmp/${'folder-'.repeat(5)}`
    const inFolder = (width: number, ...rows: string[]) => {
      const pane = stripAnsi(MAIN[width]).replace(/ {3}2\. Yes, and always[^]*?(?=\n {3}3\.)/, () => rows.join('\n'))
      expect(inspect(pane).question).toMatchObject({ whole: true, rows: [{ label: 'Yes' }, { number: '2' }, { number: '3' }, { label: 'No' }] })
      return pane
    }
    // The choice that names two commands and that folder, whole at 100 columns and broken at a phone's (#6258).
    const NAMED = '   2. Yes, and don\'t ask again for touch * and echo * commands'
    const twoIn = (folder = FOLDER) => inFolder(43, '   2. Yes, and don\'t ask again for touch *',
      `      and echo * commands in ${folder.slice(0, 13)}`, `      ${folder.slice(13)}`)
    const ANOTHER: Array<[string, string, string, Partial<State>]> = [
      ['words a blank apart at one width, the last call still open', WIDE, APART, {}],
      ['words a blank apart at one width, after another width', NARROW, boxed(60, 'touch made.txt &&', 'echo do ne'), {}],
      ['a row that breaks elsewhere at one width', boxed(100, 'touch made.txt', 'echo done'), boxed(100, 'touch made.txt echo done'), {}],
      ['a row that breaks elsewhere at one width, after another width', NARROW, boxed(60, 'touch made.txt', '&& echo done'), {}],
      ['a row that breaks elsewhere back at the width it was told at', NARROW, boxed(100, 'touch made.txt &&', 'echo done'), {}],
      ['another call at a new width', WIDE, NARROW, { asking: SECOND, call: 'toolu_3' }],
      ['a new width with its top cut off by the pane', WIDE, NARROW.slice(NARROW.indexOf('\n Bash command\n') + 1), {}],
      ['no call named at a new width', WIDE, NARROW, { call: undefined }],
      ['other words at a new width', WIDE, boxed(60, 'touch mode.txt &&', 'echo done'), {}],
      ['words gone from the end at a new width', boxed(100, 'touch made.txt && echo done twice'), NARROW, {}],
      ['a bar before the command at a new width', boxed(100, '\u2502 touch made.txt'), boxed(60, 'touch made.txt'), {}],
      ['another folder, its name broken at the new width', inFolder(100, `   2. Yes, and always allow access to ${FOLDER} from this project`),
        inFolder(43, '   2. Yes, and always allow access to', `      ${FOLDER.slice(0, 36)}`, `      ${FOLDER.slice(36, -2)}s- from this project`), {}],
      ['two commands for another folder, its name broken at the new width', inFolder(100, `${NAMED} in`, `      ${FOLDER}`), twoIn(`${FOLDER.slice(0, -2)}s-`), {}],
      ['words a blank apart at a new width, on a row that breaks at neither', WIDE, boxed(60, 'touch made.txt &&', 'echo do ne'), {}],
      ['a row that reads as a status line at a new width', adding(100, 'wait (5s)'), adding(60, 'wait (9s)'), {}],
      ['an Edit\'s row a blank apart at a new width', adding(100, 'a b'), adding(60, 'ab'), {}],
      ['a row of dashes at a new width', stripAnsi(MAIN[100]).replace('Make a file\n', '--------\n'), stripAnsi(MAIN[60]).replace('Make a file\n', '---------\n'), {}],
      ['a row of a rule\'s marks at a new width', described(100, '\u2500'.repeat(6)), described(60, '\u2500'.repeat(8)), {}],
      ['a bar before its description at a new width', described(100, '\u2502 Make a file'), described(60, 'Make a file'), {}],
      ['another plan at a new width', plan(100), plan(60, 'Remove a file'), {}],
      ['the second of two at a new width', WIDE, SECOND_OF_TWO, {}],
      ['a choice a blank apart at a new width', MAIN[60], stripAnsi(MAIN[100]).replace('/project from', '/pro ject from'), {}],
      // At 43 columns its heading stands in two columns, and reads as at 60: its choices break elsewhere.
      ...[[100, 60], [60, 43], [43, 60], [100, 43], [43, 100]].map(([from, to]): [string, string, string, Partial<State>] =>
        [`a subagent's, ${from} to ${to}`, AGENTS[from], AGENTS[to], {}]),
    ]
    describe.each(HOW)('another request, and an answer to the first card types nothing: %s', (how) => {
      it.each(ANOTHER)('%s', async (_what, before, after, records) => {
        const { t, state } = await told(before === NARROW ? WIDE : before)
        if (before === NARROW) { state.pane = NARROW; await t.polls(2) }
        Object.assign(state, { pane: after }, records)
        expect(await first(t, how)).toMatchObject(STALE)
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(2)
        expect(await first(t, how)).toMatchObject(STALE)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })
    })

    // What a pane draws of its own accord moves as it is drawn anew: its rules, its cursor, its clock.
    it.each([
      ['a plan', plan(100), plan(60)],
      ['its description starts with a bar', described(100, '\u2502 Make a file'), described(60, '\u2502 \u2502 Make a', '\u2502 file')],
      ['a row full to the edge', boxed(100, `${'touch made.txt && '.repeat(5)}touch`, 'made.txt && echo done'),
        boxed(60, ...Array<string>(2).fill('touch made.txt && '.repeat(3).trim()), 'echo done')],
      ['its cursor on another row', stripAnsi(MAIN[100]).replace(' \u276f 1. Yes', '   1. Yes').replace('   2. Yes', ' \u276f 2. Yes'), MAIN[60]],
      ['its clock ran on', ...[['autoblock-2.1.347-100x30', '\n rm -rf "$X"/* && echo done'], ['autoblock-2.1.347-60x30', '\n \u2502 rm -rf "$X"/* &&\n \u2502 echo done']]
        .map(([name, command]) => stripAnsi(screen(name)).replace('\n rm -rf "$X"/*', () => command)) as [string, string]],
    ])('the same request: %s', async (_what, before, after) => {
      const { t, state } = await told(before)
      state.pane = after
      await t.polls(2)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    // Opening the chat on a phone makes the pane narrow: its choice for that folder goes to the computer, the rest stays.
    it('the same request, two commands for a folder whose name breaks at the new width', async () => {
      const { t, state } = await told(inFolder(100, `${NAMED} in`, `      ${FOLDER}`))
      state.pane = twoIn()
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(1)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      for (const cut of [`${NAMED.slice(6)} in ${FOLDER}`, `${NAMED.slice(6)} in\u2026`, `${NAMED.slice(6)} in\u2026 (answer on the computer)`]) {
        expect(await first(t, 'plain', cut)).toMatchObject({ ok: false })
      }
      expect(t.apply).not.toHaveBeenCalled()
      expect(await first(t, 'plain')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    // Its card doesn't show all of it, so it is told anew though its words are the same.
    describe('with words the mask hides, told anew at a new width', () => {
      const key = (n: number) => ['sk-', `F4keKey${n}`.repeat(4)].join('')
      const hidden = (width: number, ...rows: string[]) => {
        const pane = stripAnsi(MAIN[width]).replace('\n touch made.txt\n', () => `\n${rows.map((line) => rows.length > 1 ? ` \u2502 ${line}` : ` ${line}`).join('\n')}\n`)
        expect(inspect(pane).question).toMatchObject({ command: rows.join('\n').replace(/sk-\w+/, '[secret]') })
        return pane
      }
      it.each<[string, () => string, () => string]>([
        ['the same words', () => hidden(100, `deploy ${key(1)}`), () => hidden(60, `deploy ${key(1)}`)],
        ['another key', () => hidden(100, `deploy ${key(1)}`), () => hidden(60, `deploy ${key(2)}`)],
        ['another key on a row that reads as a status line', () => hidden(100, 'echo a b', `${key(1)} (5s)`), () => hidden(60, 'echo a b', `${key(2)} (5s)`)],
        ['a key at the new width alone', () => WIDE, () => hidden(60, `deploy ${key(1)}`)],
      ])('%s', async (_what, before, after) => {
        const { t, state } = await told(before())
        state.pane = after()
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(2)
        expect(await first(t, 'plain', 'No')).toMatchObject(STALE)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })
    })

    // As at one width (askedAnew): past a read that missed it, a call settled since is doubt.
    it('a read missed it as another call settled beside it: another at the new width', async () => {
      const { t, state } = await told(WIDE)
      state.pane = ''
      await t.polls()
      Object.assign(state, { pane: NARROW, asking: SECOND })
      expect(await first(t, 'plain')).toMatchObject(STALE)
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    it('another command at the new width once its draft is cleared, no read between: another', async () => {
      const { t, state } = await told(WIDE)
      state.pane = screen('draft-permission-2.1.358-40x24')
      expect(await first(t, 'plain')).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'Clear your message to answer' })
      await t.polls(2)
      state.pane = MAIN[43]
      expect(await first(t, 'plain')).toMatchObject(STALE)
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it.each([['at the width it was told', WIDE], ['at a new width', NARROW]])('its id with words it was never told with types nothing: %s', async (_when, pane) => {
      const { t, state } = await told(WIDE)
      state.pane = pane
      await t.polls(2)
      const asked = t.onQuestion.mock.calls[0][2].map((question: { q: string }) => ({ ...question, q: question.q.replace('echo done', 'echo do ne') }))
      expect(await t.controller.answer({ sessionId: 'session', requestId: t.ids()[0], answers: { [asked[0].key]: 'Yes' }, expectedQuestions: asked })).toMatchObject(STALE)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('a call open once another settled is not taken for the one it was told for', async () => {
      const { t, state } = await told(WIDE, { call: undefined })
      Object.assign(state, { asking: SECOND, call: 'toolu_3' })
      await t.polls()
      state.pane = NARROW
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    it.each([['its asking known', FIRST], ['nor any asking', null]])('no call named as it was told nor since is another at a new width: %s', async (_what, asking) => {
      const { t, state } = await told(WIDE, { call: undefined, asking })
      state.pane = NARROW
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

    // The records are read a little behind the screen, and catch up: what they say is asked at every read at another width.
    describe.each(HOW)('a permission at another width is held by its call: %s', (how) => {
      // The same letters as WIDE, a line break of its own where that one has a blank.
      const BROKEN = boxed(60, 'touch made.txt', '&& echo done')
      const LATER: Array<[string, Partial<State>]> = [
        ['the records name another call', { asking: SECOND, call: 'toolu_3' }], ['two calls are open, so none is named', { call: undefined }],
      ]
      it.each(LATER)('drawn before the records say it, then %s', async (_what, records) => {
        const { t, state } = await told(WIDE)
        state.pane = BROKEN
        await t.polls()
        Object.assign(state, records)
        await t.polls(4)
        expect(new Set(t.ids()).size).toBe(2)
        expect(t.ids()).toHaveLength(2)
        expect(await first(t, how)).toMatchObject(STALE)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })

      it.each(LATER)('the answer comes before the next read, and %s', async (_what, records) => {
        const { t, state } = await told(WIDE)
        state.pane = BROKEN
        await t.polls()
        Object.assign(state, records)
        expect(await first(t, how)).toMatchObject(STALE)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })

      it('let go there, it is not the first again back at the width it was told at', async () => {
        const { t, state } = await told(WIDE)
        for (const pane of [NARROW, WIDE, NARROW, WIDE]) {
          Object.assign(state, { pane, call: undefined })
          await t.polls(2)
          expect(await first(t, how)).toMatchObject(STALE)
        }
        expect(new Set(t.ids()).size).toBe(5)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })

      it('let go there by an answer alone, it is told anew back at the width it was told at', async () => {
        const { t, state } = await told(WIDE)
        Object.assign(state, { pane: NARROW, call: undefined })
        expect(await first(t, how)).toMatchObject(STALE)
        Object.assign(state, { pane: WIDE, call: 'toolu_2' })
        expect(await first(t, how)).toMatchObject(STALE)
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(2)
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      })

      it('never let go there, back at the width it was told at it holds as at one width', async () => {
        const { t, state } = await told(WIDE)
        for (const pane of [NARROW, WIDE]) { state.pane = pane; await t.polls(2) }
        state.call = undefined
        await t.polls(2)
        expect(t.ids()).toHaveLength(1)
        expect(await first(t, how)).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('told before the records named its call, the first they name is kept: a later one is another', async () => {
        const { t, state } = await told(WIDE, { call: undefined })
        for (const call of ['toolu_2', 'toolu_3']) { state.call = call; await t.polls() }
        state.pane = NARROW
        expect(await first(t, how)).toMatchObject(STALE)
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(2)
        t.watcher.stopAll()
      })

      // The records name no call once their turn is over.
      it('its turn ends: told once more, and that card\'s Yes goes in', async () => {
        const { t, state } = await told(WIDE)
        state.pane = NARROW
        await t.polls()
        Object.assign(state, { asking: null, call: undefined })
        t.watcher.linger('session', 'turn')
        await t.polls(4)
        expect(t.ids()).toHaveLength(2)
        expect(await first(t, how)).toMatchObject(STALE)
        expect(await t.answer(t.ids()[1], 'Yes')).toEqual({ ok: true })
        t.watcher.stopAll()
      })

      it('told before the records named its call, one named once another settled is not its own', async () => {
        const { t, state } = await told(WIDE, { call: undefined })
        Object.assign(state, { asking: SECOND, call: 'toolu_3' })
        await t.polls()
        state.pane = NARROW
        expect(await first(t, how)).toMatchObject(STALE)
        await t.polls(2)
        expect(new Set(t.ids()).size).toBe(2)
        t.watcher.stopAll()
      })
    })

    it.each([['at the width it was told', []], ['back at it', [NARROW, WIDE]], ['at another width', [NARROW]]])('a poll asks the records for its call once: %s', async (_when, panes) => {
      const { t, state } = await told(WIDE)
      for (const pane of panes) { state.pane = pane; await t.polls() }
      const asked = vi.fn(() => 'toolu_2')
      Object.defineProperty(state, 'call', { get: asked })
      await t.polls(5)
      expect(asked).toHaveBeenCalledTimes(5)
      t.watcher.stopAll()
    })

  })

  it.each([...AGENTS, ['the lead\'s own, taller than its pane', TALL]])('gets a new id over a restart, and the old one types nothing: %s', async (_what, pane) => {
    const { told, toldAgain, again } = await overRestart(pane)
    expect(toldAgain).not.toBe(told)
    expect(await again.answer(told)).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(again.apply).not.toHaveBeenCalled()
    again.watcher.stopAll()
  })

  // A message that waited in the queue starts a turn, and what it asks for is drawn before that start is read.
  it.each([['the lead\'s own, taller than its pane', TALL], ...AGENTS])('drawn as the lead\'s next turn starts, with a call of it open, it is told once: %s', async (_what, pane) => {
    const state: State = { pane: '', asking: FIRST }
    const t = daemon(state)
    await t.polls()
    t.watcher.linger('session', 'turn')
    Object.assign(state, { pane, asking: NEXT, call: 'toolu_3' })
    t.watcher.start('session')
    t.watcher.noteTurnStart('session')
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it.each([...AGENTS, ['the lead\'s own, taller than its pane', TALL]])('drawn as the lead\'s next turn starts, no call of it open, it is told at the next read: %s', async (_what, pane) => {
    const state: State = { pane: '', asking: FIRST }
    const t = daemon(state)
    await t.polls()
    Object.assign(state, { pane, asking: NEXT })
    t.nextTurn()
    await t.polls()
    expect(t.ids()).toHaveLength(1)
    state.call = 'toolu_3'
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it.each(AGENTS.flatMap(([what, pane]) => [[what, 1, pane], [what, 2, pane]] as const))('answered as a turn ends and still drawn as the lead\'s next starts, it is not told anew: %s, starts in one batch: %i', async (_what, starts, pane) => {
    const state: State = { pane, asking: FIRST, call: 'toolu_2', keyed: () => { state.pane = '' } }
    const t = daemon(state)
    await t.polls(2)
    expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
    Object.assign(state, { pane, asking: NEXT, call: undefined })
    for (let start = 0; start < starts; start++) t.nextTurn()
    await t.polls(3)
    expect(t.ids()).toHaveLength(1)
    t.watcher.stopAll()
  })

  it.each(AGENTS.flatMap(([what, pane]) => [[what, 0, pane], [what, 1, pane]] as const))('answered as a turn ends, it leaves, and the same words drawn again with no call of the lead\'s open are told: %s, turns started since: %i', async (_what, starts, pane) => {
    const state: State = { pane, asking: FIRST, call: 'toolu_2' }
    const t = daemon(state)
    await t.polls(2)
    expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
    Object.assign(state, { pane, asking: NEXT, call: undefined })
    if (starts) t.nextTurn()
    else t.watcher.linger('session', 'turn')
    await t.polls()
    // One read that misses it is no proof it left.
    state.pane = ''
    await t.polls()
    state.pane = pane
    await t.polls()
    expect(t.ids()).toHaveLength(1)
    state.pane = ''
    await t.polls(2)
    state.pane = pane
    await t.polls(2)
    expect(t.ids()).toHaveLength(2)
    expect(t.ids()[1]).not.toBe(t.ids()[0])
    t.watcher.stopAll()
  })

  it.each(AGENTS)('answered in the terminal as the lead\'s next turn starts, and gone by the next read, it is not told: %s', async (_what, pane) => {
    const state: State = { pane: '', asking: FIRST }
    const t = daemon(state)
    await t.polls()
    Object.assign(state, { pane, asking: NEXT })
    t.nextTurn()
    await vi.advanceTimersByTimeAsync(0)
    state.pane = ''
    await t.polls(3)
    expect(t.ids()).toEqual([])
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each(AGENTS)('answered as a turn ends and still drawn as the lead\'s next opens a call, it rings once more, then closes: %s', async (_what, pane) => {
    const state: State = { pane, asking: FIRST, call: 'toolu_2', keyed: () => { state.pane = '' } }
    const t = daemon(state)
    await t.polls(2)
    expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
    Object.assign(state, { pane, asking: NEXT, call: 'toolu_3' })
    t.nextTurn()
    await t.polls(2)
    expect(t.ids()).toHaveLength(2)
    expect(t.ids()[1]).not.toBe(t.ids()[0])
    state.pane = ''
    await t.polls(2)
    expect(t.onQuestionGone.mock.calls).toEqual(t.ids().map((id) => ['session', id]))
    t.watcher.stopAll()
  })

  it('the lead\'s own, taller than its pane, still drawn after a key from here, gets a new id', async () => {
    const t = daemon({ pane: TALL, asking: FIRST, call: 'toolu_2', keyed: () => {} })
    await t.polls(2)
    expect(await t.answer(t.ids()[0])).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    await t.polls(3)
    expect(t.ids()).toHaveLength(2)
    expect(t.ids()[1]).not.toBe(t.ids()[0])
    t.watcher.stopAll()
  })

  // A question's place is null where the pane cut its tabs, and it is the lead's own all the same, a row of it a yes or not.
  it.each([['', (text: string) => text], [', answered yes or no', (text: string) => text.replace('Redis', 'Yes').replace('Postgres', 'No')]])(
    'a question whose place the pane cut is none%s: told once as its turn starts, and as another once its call settled', async (_what, drawn) => {
      const pane = drawn(screen('question-tabs-2.1.339-60x24'))
      expect(screenFor('claude').inspect(pane).question).toMatchObject({ place: null, typeRow: expect.anything() })
      const state: State = { pane: '', asking: FIRST }
      const t = daemon(state)
      await t.polls()
      t.watcher.linger('session', 'turn')
      Object.assign(state, { pane, asking: NEXT, call: 'toolu_3', question: true })
      t.watcher.start('session')
      t.watcher.noteTurnStart('session')
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      Object.assign(state, { pane: '', asking: `${NEXT}toolu_3`, call: 'toolu_4' })
      await t.polls()
      state.pane = pane
      await t.polls(2)
      expect(new Set(t.ids()).size).toBe(2)
      t.watcher.stopAll()
    })

  // A pane made shorter cuts the turn before's dialog at its top, and it may be that one still (#6154, #6172).
  describe('the turn before\'s question, answered and still drawn, cut by its pane', () => {
    const WHOLE = screen('question-4opt-2.1.337-60x27'), CUT = screen('question-4opt-2.1.337-60x20')
    /** Told, answered as its turn ends, and drawn still. */
    const answered = async () => {
      const state: State = { pane: WHOLE, asking: FIRST, call: 'toolu_2', question: true }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane: WHOLE, asking: NEXT, call: undefined, question: false })
      return { state, t }
    }

    it.each([1, 2, 4])('and whole again, its words are not told anew; gone, both are let go: reads that find it cut: %i', async (reads) => {
      const { state, t } = await answered()
      t.nextTurn()
      await t.polls()
      state.pane = CUT
      await t.polls(reads)
      state.pane = WHOLE
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      // It leaves, with what was told of it cut, and the same words drawn again are another asking.
      state.pane = ''
      await t.polls(2)
      expect(t.onQuestionGone.mock.calls).toEqual([...t.ids(), ...t.onDialog.mock.calls.map(([, id]) => id)].map((id) => ['session', id]))
      state.pane = WHOLE
      await t.polls(2)
      expect(t.ids()).toHaveLength(2)
      expect(new Set([...t.ids(), ...t.onDialog.mock.calls.map(([, id]) => id)]).size).toBe(2 + t.onDialog.mock.calls.length)
      t.watcher.stopAll()
    })

    // A draft typed over it as the next turn starts hides its words the same way (#6173).
    it.each([[false, 1], [false, 4], [true, 0], [true, 2]])('a draft over it as the next turn starts, then cleared, its words are not told anew: before the start %s, reads that find the draft after: %i', async (first, reads) => {
      const OVER = screen('draft-question-2.1.358-80x24'), CLEARED = screen('draft-question-cleared-2.1.358-80x24')
      const state: State = { pane: CLEARED, asking: FIRST, call: 'toolu_2', question: true }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane: first ? OVER : CLEARED, asking: NEXT, call: undefined, question: false })
      t.nextTurn()
      if (first) await vi.advanceTimersByTimeAsync(0)
      else await t.polls()
      state.pane = OVER
      await t.polls(reads)
      state.pane = CLEARED
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it.each([['cut', 'question-4opt-2.1.337-60x20', 'question-4opt-2.1.337-60x27'], ['over a draft', 'draft-question-2.1.358-80x24', 'draft-question-cleared-2.1.358-80x24']])('a wait said as the next turn starts, then it drawn %s, then whole: its words are not told anew', async (_what, over, whole) => {
      const OVER = screen(over), CLEARED = screen(whole)
      const state: State = { pane: CLEARED, asking: FIRST, call: 'toolu_2', question: true }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane: CLEARED, asking: NEXT, call: undefined, question: false })
      t.nextTurn()
      await t.polls()
      t.watcher.awaitDialog('session')
      state.pane = OVER
      await t.polls(3)
      state.pane = CLEARED
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it.each([0, 1, 3])('cut as the next turn starts, then whole, its words are not told anew: reads that find it cut: %i', async (reads) => {
      const { state, t } = await answered()
      state.pane = CUT
      t.nextTurn()
      await vi.advanceTimersByTimeAsync(0)
      await t.polls(reads)
      state.pane = WHOLE
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it.each([['cut', CUT], ['whole', WHOLE]])('told cut, and %s as one more turn starts, its words are not told anew', async (_what, pane) => {
      const { state, t } = await answered()
      t.nextTurn()
      await t.polls()
      state.pane = CUT
      await t.polls(2)
      state.pane = pane
      await t.polls()
      t.nextTurn()
      await t.polls()
      state.pane = WHOLE
      await t.polls(3)
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })

    it.each([['is drawn', false], ['starts one more turn', true]])('another question, cut, in its place, then its words again with no read between: they are told, as that one %s', async (_what, starts) => {
      const pane = AGENTS[1][1]
      const state: State = { pane, asking: FIRST, call: 'toolu_2' }
      const t = daemon(state)
      await t.polls(2)
      expect(await t.answer(t.ids()[0])).toEqual({ ok: true })
      Object.assign(state, { pane, asking: NEXT, call: undefined })
      t.nextTurn()
      await t.polls()
      state.pane = CUT
      if (starts) t.nextTurn()
      await t.polls(2)
      expect(t.onDialog).toHaveBeenCalledOnce()
      state.pane = pane
      await t.polls(2)
      expect(t.ids()).toHaveLength(2)
      expect(new Set([...t.ids(), t.onDialog.mock.calls[0][1]]).size).toBe(3)
      t.watcher.stopAll()
    })

    it('a cut read between two that miss it: not two in a row, so its words are not told anew', async () => {
      const { state, t } = await answered()
      t.nextTurn()
      for (const pane of [WHOLE, '', CUT, '', WHOLE, WHOLE]) { state.pane = pane; await t.polls() }
      expect(t.ids()).toHaveLength(1)
      t.watcher.stopAll()
    })
  })

  // Its heading and its question off the pane, a subagent's network request is told as cut, and by its words once whole.
  it.each([1, 3])('a subagent\'s permission cut by its pane as the lead\'s next turn starts, no call of it open, is told once: reads that find it cut: %i', async (reads) => {
    const whole = AGENTS[1][1], cut = whole.trimEnd().split('\n').slice(-5).join('\n')
    expect(inspect(cut).question).toMatchObject({ partial: true, place: null })
    const state: State = { pane: '', asking: FIRST }
    const t = daemon(state)
    await t.polls()
    Object.assign(state, { pane: cut, asking: NEXT })
    t.nextTurn()
    await t.polls(reads)
    const told = t.onDialog.mock.calls.map(([, id, dialog]) => [id, dialog])
    expect(told).toEqual(reads > 1 ? [[expect.stringMatching(/^q_/), 'cut']] : [])
    state.pane = whole
    await t.polls(3)
    expect(t.ids()).toEqual(reads > 1 ? [told[0][0]] : [expect.stringMatching(/^q_/)])
    expect(t.onDialog).toHaveBeenCalledTimes(told.length)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each([['cut', true], ['whole', false]])('a subagent\'s permission told cut, a read that missed it, then the lead\'s turn ends over it %s: its card stays', async (_what, stays) => {
    const whole = AGENTS[1][1], cut = whole.trimEnd().split('\n').slice(-5).join('\n')
    const state: State = { pane: cut, asking: FIRST }
    const t = daemon(state)
    await t.polls(2)
    state.pane = ''
    await t.polls()
    state.pane = stays ? cut : whole
    t.watcher.linger('session', 'turn')
    await t.polls(3)
    expect(new Set(t.onDialog.mock.calls.map(([, id]) => id)).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(t.ids()).toEqual(stays ? [] : [t.onDialog.mock.calls[0][1]])
    t.watcher.stopAll()
  })

  // Told cut under the turn before's asking, it can't be known for the same one: its card closes, and it is told by its words.
  it.each([0, 2])('a subagent\'s permission told cut, then whole as the lead\'s next turn starts, waits on under a card of its own: reads that find it cut in that turn: %i', async (reads) => {
    const whole = AGENTS[1][1], cut = whole.trimEnd().split('\n').slice(-5).join('\n')
    const state: State = { pane: cut, asking: FIRST }
    const t = daemon(state)
    await t.polls(2)
    Object.assign(state, { pane: reads ? cut : whole, asking: NEXT })
    t.nextTurn()
    await t.polls(reads)
    state.pane = whole
    await t.polls(3)
    expect(t.onDialog).toHaveBeenCalledOnce()
    expect(t.onQuestionGone.mock.calls).toEqual([['session', t.onDialog.mock.calls[0][1]]])
    expect(t.ids()).toEqual([expect.not.stringMatching(t.onDialog.mock.calls[0][1])])
    t.watcher.stopAll()
  })
})
