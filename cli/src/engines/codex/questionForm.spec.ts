import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskQuestionController, QuestionWatcher, questionRequestId } from '../../lib/questionController.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { QuestionView } from '../facets/screen.js'
import { screenFor } from '../screens.js'
import { createQuestionControl } from './questionControl.js'

const pane = (name: string, size = '80x30') => readFileSync(new URL(`./__fixtures__/form-${name}-${size}.txt`, import.meta.url), 'utf8')
const read = (capture: string) => screenFor('codex').inspect(capture).question
const asked = (capture: string) => read(capture) as QuestionView
const session = { agentId: 'agent', sessionId: 'session', engine: 'codex', active: true } as RegisteredSession
const ASKING = 'turn|'
const id = (capture: string) => questionRequestId(session.sessionId, asked(capture), ASKING)

/**
 * Codex's form as it was measured on 0.110.0, 0.130.0, 0.149.0, 0.172.0, 0.175.0, 0.178.0, 0.179.0 and 0.180.0: a number answers
 * the question it stands on and goes to the next, Enter answers it by the row marked, the first. Past the last the form is sent.
 * [late] is how many reads after a key still show the pane as it was before it.
 */
function codex(panes: string[], { late = 0, deaf = false, note = false } = {}) {
  const answers: string[] = [], keys: string[] = []
  let at = 0, drawn = 0, behind = 0
  const controller = new AskQuestionController({
    getSession: () => session, asking: () => ASKING, acquireControl: () => () => {}, wait: async () => {}, sendText: async () => false, sendKey: async () => false,
    capture: async () => { if (behind > 0) behind--; else drawn = at; return panes[drawn] ?? '› Ask Codex to do anything\n' },
    readQuestion: async (_, capture) => read(capture),
    questionControlFor: () => ({ apply: (step) => createQuestionControl(async () => {}).apply(step, {
      text: async () => false,
      key: async (key) => {
        keys.push(key)
        if (deaf || note || at >= panes.length) return true
        const row = asked(panes[at]).rows.find(({ number }) => number === (key === 'Enter' ? '1' : key))
        if (row) { answers.push(row.label); at++; behind = late }
        return true
      },
    }) }),
  })
  const answer = (q: string, label: string, requestId = id(panes[at])) =>
    controller.answer({ sessionId: session.sessionId, requestId, answers: { [q]: label } })
  return { answer, answers, keys }
}
const BEDS = 'Where should the tomatoes go?', WATER = 'How often to water?', FEED = 'What to feed them?'

afterEach(() => { vi.useRealTimers() })

describe('a Codex form is answered question by question, by what was chosen (#6262)', () => {
  for (const version of ['0.149.0', '0.180.0']) {
    it(`${version}: one question`, async () => {
      const form = codex([pane(`1-of-1-${version}`)])
      expect(await form.answer(BEDS, 'South wall')).toEqual({ ok: true })
      expect(form.answers).toEqual(['South wall'])
      expect(form.keys).toEqual(['2'])
    })

    it(`${version}: the first of two leaves the second to the person, whose answer ends the form`, async () => {
      const form = codex([pane(`1-of-2-${version}`), pane(`2-of-2-${version}`)])
      expect(await form.answer(BEDS, 'South wall')).toEqual({ ok: true })
      expect(form.answers).toEqual(['South wall'])
      expect(await form.answer(WATER, 'Weekly')).toEqual({ ok: true })
      expect(form.answers).toEqual(['South wall', 'Weekly'])
      expect(form.keys).toEqual(['2', '2'])
    })
  }

  it('three questions', async () => {
    const form = codex([1, 2, 3].map((n) => pane(`${n}-of-3-0.180.0`)))
    for (const [q, label] of [[BEDS, 'South wall'], [WATER, 'Weekly'], [FEED, 'Seaweed']]) expect(await form.answer(q, label)).toEqual({ ok: true })
    expect(form.answers).toEqual(['South wall', 'Weekly', 'Seaweed'])
  })

  it('a pane one look late after the number gets no second key', async () => {
    const form = codex([pane('1-of-2-0.180.0'), pane('2-of-2-0.180.0')], { late: 1 })
    expect(await form.answer(BEDS, 'South wall')).toEqual({ ok: true })
    expect(form.keys).toEqual(['2'])
  })

  it('a pane that never answers the number gets no second key, and the answer is told as not taken', async () => {
    const form = codex([pane('1-of-2-0.180.0')], { deaf: true })
    expect(await form.answer(BEDS, 'South wall')).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(form.keys).toEqual(['2'])
  })

  it('two questions of the same words and choices are two, by their place', async () => {
    const panes = [pane('same-1-of-2-0.180.0'), pane('same-2-of-2-0.180.0')]
    expect(panes.map((capture) => asked(capture).place)).toEqual([1, 2])
    expect(id(panes[0])).not.toBe(id(panes[1]))
    const form = codex(panes), first = id(panes[0])
    expect(await form.answer(BEDS, 'South wall', first)).toEqual({ ok: true })
    // The same answer once more, from another device: it was the first question's.
    expect(await form.answer(BEDS, 'South wall', first)).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(form.answers).toEqual(['South wall'])
    expect(form.keys).toEqual(['2'])
  })

  it('a note open under the choices takes every key: nothing is typed', async () => {
    const form = codex([pane('note-open-0.180.0')], { note: true })
    expect(await form.answer(BEDS, 'South wall')).toMatchObject({ ok: false })
    expect(form.keys).toEqual([])
    // Open still, as a question whose top the pane cuts: told whole once the note is closed.
    expect(asked(pane('note-open-0.180.0')).partial).toBe(true)
    // At a phone's width its footer breaks, and the pane reads as no question: no key either.
    expect(read(pane('note-open-0.180.0', '46x30'))).toBeNull()
  })

  it('first seen with a note open, it is told with its choices once the note is closed', async () => {
    vi.useFakeTimers()
    let drawn = pane('note-open-0.180.0')
    const onQuestion = vi.fn()
    const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => drawn, hasDevice: () => true, asking: () => ASKING,
      readPane: async (_, capture) => ({ question: read(capture), dialog: null }), onQuestion })
    watcher.start(session.sessionId)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(onQuestion).not.toHaveBeenCalled()
    drawn = pane('1-of-2-0.180.0')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(onQuestion).toHaveBeenCalledOnce()
    expect(JSON.stringify(onQuestion.mock.calls[0])).toContain('"South wall"')
    watcher.stopAll()
  })

  it('a choice that opens with a bracket is no box to tick', async () => {
    const boxed = pane('1-of-2-0.180.0').replace('1. Greenhouse', '1. [x] House').replace('2. South wall', '2. [x] Wall ')
    expect(asked(boxed).multi).toBe(false)
    const form = codex([boxed, pane('2-of-2-0.180.0')])
    expect(await form.answer(BEDS, asked(boxed).rows[1].label)).toEqual({ ok: true })
    expect(form.keys).toEqual(['2'])
  })

  it('words of one\'s own are not typed into the form', async () => {
    const form = codex([pane('1-of-2-0.180.0')])
    expect(await form.answer(BEDS, 'On the roof')).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(form.keys).toEqual([])
  })
})
