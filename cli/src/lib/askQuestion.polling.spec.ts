import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseEngineQuestionPane, QuestionWatcher, questionRequestId, type QuestionView } from './askQuestion.js'
import type { QuestionWatcherDeps } from './questionController.js'
import type { RegisteredSession } from './registry.js'

const QUESTION = readFileSync(join(__dirname, '__fixtures__/question-single.txt'), 'utf8')
const NEXT = readFileSync(join(__dirname, '__fixtures__/question-multi.txt'), 'utf8')
// The same question with a line of its dialog moved: its words and options as they were, its signature not.
const MOVED = QUESTION.replace('Lighter, steeped leaves.', 'Lighter, steeped leaves, freshly.')
const watchers: QuestionWatcher[] = []

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function harness(capture = vi.fn(async (_target: string): Promise<string | null> => QUESTION)) {
  const sessions = new Map<string, RegisteredSession>()
  const add = (id: string) => {
    const session = { sessionId: id, agentId: `agent-${id}`, engine: 'claude', active: true,
      tmuxPane: `%${sessions.size}`, processIdentity: { pid: 100 + sessions.size, startMarker: 'original', executable: '/bin/claude' } } as RegisteredSession
    sessions.set(id, session)
    return session
  }
  add('s1')
  const state = { audience: true, driving: false }
  const onQuestion = vi.fn()
  const onQuestionGone = vi.fn()
  const watcher = new QuestionWatcher({ getSession: id => sessions.get(id), capture,
    hasDevice: () => state.audience, isDriving: () => state.driving, onQuestion, onQuestionGone })
  watchers.push(watcher)
  return { watcher, sessions, add, state, capture, onQuestion, onQuestionGone }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'log').mockImplementation(() => {}) })
afterEach(() => { for (const watcher of watchers.splice(0)) watcher.stopAll(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('question polling resources and capture lifetime', () => {
  it('uses one clock for staggered sessions and releases it when the last watcher stops', async () => {
    const h = harness()
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(100)
    h.add('s2'); h.watcher.start('s2')
    await vi.advanceTimersByTimeAsync(100)
    h.add('s3'); h.watcher.start('s3')
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1_300)
    expect(h.capture.mock.calls.map(([target]) => target)).toEqual(['agent-s1', 'agent-s2', 'agent-s3'])
    h.watcher.stop('s1'); h.watcher.stop('s2')
    expect(vi.getTimerCount()).toBe(1)
    h.watcher.stop('s3')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not overlap a slow poll or delay other sessions behind it', async () => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async target => target === 'agent-s1' ? slow.promise : QUESTION))
    h.add('s2'); h.watcher.start('s1'); h.watcher.start('s2')
    await vi.advanceTimersByTimeAsync(4_500)
    expect(h.capture.mock.calls.filter(([target]) => target === 'agent-s1')).toHaveLength(1)
    expect(h.capture.mock.calls.filter(([target]) => target === 'agent-s2')).toHaveLength(3)
    expect(h.onQuestion.mock.calls.map(([id]) => id)).toEqual(['s2'])
    slow.resolve(QUESTION)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.onQuestion.mock.calls.map(([id]) => id)).toEqual(['s2', 's1'])
  })

  it.each(['stop', 'stopAll'] as const)('discards a poll that completes after %s', async method => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async () => slow.promise))
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    if (method === 'stop') h.watcher.stop('s1'); else h.watcher.stopAll()
    slow.resolve(QUESTION)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.onQuestion).not.toHaveBeenCalled()
    expect(h.onQuestionGone).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a stop/restart discards the old poll without starting a second concurrent capture', async () => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async (): Promise<string | null> => QUESTION).mockImplementationOnce(() => slow.promise))
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    h.watcher.stop('s1'); h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.capture).toHaveBeenCalledTimes(1)
    slow.resolve(NEXT)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.onQuestion).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestion).toHaveBeenCalledOnce()
    expect(h.onQuestion.mock.calls[0][2][0].q).toBe('Which drink would you like?')
  })

  it.each(['audience', 'driving'] as const)('rechecks %s after awaiting capture', async changed => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async () => slow.promise))
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    if (changed === 'audience') h.state.audience = false; else h.state.driving = true
    slow.resolve(QUESTION)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.onQuestion).not.toHaveBeenCalled()
  })

  it.each(['process', 'reused pid', 'pane', 'runtime', 'engine', 'inactive', 'removed'] as const)('rejects a capture when the session is %s before it returns', async changed => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async (): Promise<string | null> => QUESTION).mockImplementationOnce(() => slow.promise))
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    const session = h.sessions.get('s1')!
    if (changed === 'process') session.processIdentity = { pid: 500, startMarker: 'replacement', executable: '/bin/claude' }
    if (changed === 'reused pid') session.processIdentity!.startMarker = 'replacement'
    if (changed === 'pane') session.tmuxPane = '%50'
    if (changed === 'runtime') session.runtimes = [{ backend: 'tmux', paneId: '%50' }]
    if (changed === 'engine') session.engine = 'codex'
    if (changed === 'inactive') session.active = false
    if (changed === 'removed') h.sessions.delete('s1')
    slow.resolve(QUESTION)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.onQuestion).not.toHaveBeenCalled()
    if (changed === 'inactive' || changed === 'removed') {
      await vi.advanceTimersByTimeAsync(1_500)
      expect(h.capture).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('a failed read is not evidence a question closed, and breaks consecutive empty reads', async () => {
    const capture = vi.fn(async (): Promise<string | null> => '')
      .mockResolvedValueOnce(QUESTION).mockResolvedValueOnce('')
      .mockResolvedValueOnce(null).mockResolvedValueOnce('')
    const h = harness(capture)
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(h.onQuestion).toHaveBeenCalledOnce()
    expect(h.onQuestionGone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestionGone).toHaveBeenCalledOnce()
  })

  it('releases the pending poll after a rejected capture and retries on the next tick', async () => {
    const h = harness(vi.fn(async (): Promise<string | null> => QUESTION).mockRejectedValueOnce(new Error('capture failed')))
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.capture).toHaveBeenCalledTimes(2)
    expect(h.onQuestion).toHaveBeenCalledOnce()
  })

  it('a rejected turn-start read does not suppress a question or escape as an unhandled rejection', async () => {
    const h = harness(vi.fn(async (): Promise<string | null> => QUESTION).mockRejectedValueOnce(new Error('baseline failed')))
    h.watcher.start('s1'); h.watcher.noteTurnStart('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.capture).toHaveBeenCalledTimes(2)
    expect(h.onQuestion).toHaveBeenCalledOnce()
  })

  it.each(['stop', 'stopAll', 'next turn'] as const)('a late turn-start read cannot suppress a later question after %s', async changed => {
    const slow = deferred<string | null>()
    const h = harness(vi.fn(async (): Promise<string | null> => QUESTION)
      .mockImplementationOnce(() => slow.promise).mockResolvedValueOnce(''))
    h.watcher.start('s1'); h.watcher.noteTurnStart('s1')
    if (changed === 'stop') h.watcher.stop('s1')
    if (changed === 'stopAll') h.watcher.stopAll()
    h.watcher.start('s1'); h.watcher.noteTurnStart('s1')
    await vi.advanceTimersByTimeAsync(0)
    slow.resolve(QUESTION)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestion).toHaveBeenCalledOnce()
  })
})

describe('a reset (a device joined) keeps the question it must close', () => {
  async function announced(h: ReturnType<typeof harness>): Promise<string> {
    h.watcher.start('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestion).toHaveBeenCalledOnce()
    return h.onQuestion.mock.calls[0][1] as string
  }

  it('after a reset, stopping the session closes the question it announced', async () => {
    const h = harness()
    const id = await announced(h)
    h.watcher.reset()
    h.watcher.stop('s1')
    expect(h.onQuestionGone.mock.calls).toEqual([['s1', id]])
  })

  it('after a reset, the next poll announces the open question again under the id it holds, and a confirmed miss closes it', async () => {
    const view = (pane: string) => parseEngineQuestionPane('claude', pane) as QuestionView
    const words = (pane: string) => [view(pane).question, view(pane).rows.map((row) => row.label), view(pane).multi]
    expect(words(MOVED)).toEqual(words(QUESTION))
    expect(questionRequestId('s1', view(MOVED))).not.toBe(questionRequestId('s1', view(QUESTION)))
    const h = harness()
    const id = await announced(h)
    h.capture.mockResolvedValue(MOVED)
    await vi.advanceTimersByTimeAsync(1_500)
    h.watcher.reset()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestion.mock.calls.map(([, requestId]) => requestId)).toEqual([id, id])

    h.capture.mockResolvedValue('')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.onQuestionGone.mock.calls).toEqual([['s1', id]])
  })

  describe('a card known whole, and reads of the same dialog that can\'t say so', () => {
    const view = (dialog: string, whole: boolean) => ({ kind: 'question', permission: true, command: 'echo hi', whole, dialog, multi: false, typeRow: null,
      question: whole ? 'Approve: echo hi' : 'Not the whole command: Approve: echo hi', rows: [{ number: '1', label: 'Yes', checked: false }, { number: '2', label: 'No', checked: false }] }) as QuestionView
    /** An agy agent of session [bound], or one not bound yet, its card announced whole. */
    const shown = async (bound = 's1') => {
      const session = { sessionId: bound, agentId: 'a1', engine: 'agy', active: true, boundAt: null, registeredAt: 1, primaryRuntimeKey: 'tmux:%1' } as unknown as RegisteredSession
      const asked: boolean[] = [], onQuestionGone = vi.fn()
      const readPane = vi.fn<QuestionWatcherDeps['readPane']>(async () => ({ question: view('one', true), dialog: null }))
      const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => 'pane', hasDevice: () => true, readPane,
        onQuestion: (_session, _id, [{ q }]) => { asked.push(q.startsWith('Approve')) }, onQuestionGone, onDialog: vi.fn() })
      watchers.push(watcher)
      if (bound) watcher.start(bound)
      else watcher.readLaunch(session)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(asked).toHaveLength(1)
      /** One read of the pane, which shows [next]. */
      const read = async (next: { question: QuestionView | null; dialog: 'trust' | null }) => { readPane.mockResolvedValue(next); await vi.advanceTimersByTimeAsync(1_500) }
      const card = (dialog: string, whole: boolean) => read({ question: view(dialog, whole), dialog: null })
      return { watcher, session, asked: () => asked, onQuestionGone, read, card }
    }

    it('stays for one, and is announced as not whole at the second in a row', async () => {
      const t = await shown()
      for (const whole of [false, true, false]) await t.card('one', whole)
      expect(t.asked()).toEqual([true])
      await t.card('one', false)
      expect(t.asked()).toEqual([true, false])
      await t.card('one', true)
      expect(t.asked()).toEqual([true, false, true])
      expect(t.onQuestionGone).not.toHaveBeenCalled()
    })

    it('goes at once with another dialog', async () => {
      const t = await shown()
      await t.card('two', false)
      expect(t.asked()).toEqual([true, false])
    })

    it('a whole card in its place goes at once too', async () => {
      const t = await shown()
      await t.card('two', true)
      expect(t.asked()).toEqual([true, true])
      // Nor is one kept whose choices moved under the same dialog.
      await t.read({ question: { ...view('two', true), rows: [{ number: '1', label: 'No', checked: false }, { number: '2', label: 'Yes', checked: false }] }, dialog: null })
      expect(t.asked()).toEqual([true, true, true])
    })

    it('a device that joins is given the card as it reads now', async () => {
      const t = await shown()
      t.watcher.reset()
      await t.card('one', false)
      expect(t.asked()).toEqual([true, false])
    })

    it('is not kept over a dialog the person answered in the terminal', async () => {
      const t = await shown()
      await t.read({ question: null, dialog: 'trust' })
      await t.card('one', false)
      expect(t.asked()).toEqual([true, false])
    })

    it('is not kept once it was closed', async () => {
      const t = await shown()
      for (let i = 0; i < 4; i++) await t.read({ question: null, dialog: null })
      expect(t.onQuestionGone).toHaveBeenCalledOnce()
      await t.card('one', false)
      expect(t.asked()).toEqual([true, false])
    })

    it('stays across the bind of its session', async () => {
      const t = await shown('')
      Object.assign(t.session, { sessionId: 's1', boundAt: Date.now() })
      t.watcher.linger('s1', 'attach')
      await t.card('one', false)
      expect(t.asked()).toEqual([true])
      await t.card('one', false)
      expect(t.asked()).toEqual([true, false])
    })
  })

  it('after a reset, a removed agent\'s question is closed at the next poll', async () => {
    const h = harness()
    const id = await announced(h)
    h.watcher.reset()
    h.sessions.delete('s1')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.onQuestionGone.mock.calls).toEqual([['s1', id]])
  })
})
