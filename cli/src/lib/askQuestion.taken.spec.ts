/**
 * When an answer counts as taken (#6158): a screen caught mid-repaint reads as no dialog, and a review whose row was pressed
 * may stay. Taken only once nothing is there on two reads in a row; a review still there after its row is an answer not
 * taken, said as one.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController, parseQuestionPane, questionRequestId, type QuestionView } from './askQuestion.js'
import type { RegisteredSession } from './registry.js'

const fixture = (name: string): string => readFileSync(join(__dirname, '__fixtures__', `question-${name}.txt`), 'utf8')
const CLOSED = '❯ \n  ⏸ plan mode on (shift+tab to cycle)'
const idOf = (capture: string) => questionRequestId('s1', parseQuestionPane(capture) as QuestionView)

function rig(captures: string[]) {
  const keys: string[] = []
  let i = 0
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', tmuxPane: '%1', engine: 'claude' } as unknown as RegisteredSession),
    capture: async () => captures[Math.min(i++, captures.length - 1)],
    sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true },
    wait: async () => {},
  })
  return { keys, controller }
}
const drink = { requestId: idOf(fixture('single')), sessionId: 's1', answers: { 'Which drink would you like?': 'Coffee' } }
const toppings = { requestId: idOf(fixture('multi')), sessionId: 's1', answers: { 'Which toppings do you want?': 'Cheese, Basil' } }

describe('an answer taken (#6158)', () => {
  it('is not taken when the dialog reads as nothing for one read and is back at the next', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([fixture('single'), CLOSED, fixture('single')])
    expect(await r.controller.answer(drink)).toMatchObject({ ok: false, error: 'ANSWER_FAILED' })
    expect(r.keys).toEqual(['2'])
  })

  it('is taken when nothing is there on two reads in a row', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('single'), CLOSED, CLOSED])
    expect(await r.controller.answer(drink)).toEqual({ ok: true })
    expect(r.keys).toEqual(['2'])
  })

  it('is not taken when the review is still there after its row was pressed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('multi'), fixture('review')])
    expect(await r.controller.answer(toppings)).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The answers could not be submitted.' })
    expect(r.keys).toEqual(['1', '3', 'Tab', '1'])
  })
})
