/**
 * When an answer counts as taken (#6158): a screen caught mid-repaint reads as no dialog, and a review whose row was pressed
 * may stay. Taken only once nothing is there on two reads in a row, or another dialog is in its place; a review still there
 * after its row is an answer not taken, said as one.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController, parseEngineQuestionPane, questionRequestId, type QuestionView } from './askQuestion.js'
import type { RegisteredSession } from './registry.js'

// Claude Code paints the tab on screen on a background. The capture of two questions kept no colours, so it is painted here.
const fixture = (name: string): string => readFileSync(join(__dirname, '__fixtures__', `question-${name}.txt`), 'utf8')
  .replace('←  ☐ Colors  ☐ Size', '← \u001b[48;5;153m ☐ Colors \u001b[49m ☐ Size')
const form = (name: string): string =>
  readFileSync(join(__dirname, '..', 'engines', 'claude', '__fixtures__', `ask-${name}-2.1.357-80x24.txt`), 'utf8')
const CLOSED = '❯ \n  ⏸ plan mode on (shift+tab to cycle)'
const PERMISSION = readFileSync(join(__dirname, '__fixtures__', 'permission-claude.txt'), 'utf8')
const NETWORK = readFileSync(join(__dirname, '..', 'engines', 'claude', '__fixtures__', 'teammate-network-host-lead-2.1.351-100x30.txt'), 'utf8')
/** The asking the question here is (#6153): with none known its id is another each time. */
const ASKING = '1766538000000|toolu_1'
/** The next one, once the call it was drawn for (`toolu_2`) settled. */
const NEXT = '1766538000000|toolu_2'
const idOf = (capture: string) => questionRequestId('s1', parseEngineQuestionPane('claude', capture) as QuestionView, ASKING)

/** Its asking is NEXT from the capture after the first [again]. */
function rig(captures: string[], again = Infinity) {
  const keys: string[] = []
  let i = 0
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', tmuxPane: '%1', engine: 'claude' } as unknown as RegisteredSession),
    capture: async () => captures[Math.min(i++, captures.length - 1)],
    sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true },
    wait: async () => {}, asking: () => i > again ? NEXT : ASKING, openCall: () => 'toolu_2', questionOpen: () => true,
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

  // A fast model asks its next at once: gone for one read, then a dialog that isn't ours, with every answer used.
  // From a dial too, which answers no permission (core/wifiAgents.ts).
  it.each([['a permission', PERMISSION, true], ['a permission, from a dial', PERMISSION, false], ['a new question', fixture('multi'), true],
    ['a new question, from a dial', fixture('multi'), false]] as const)('is taken when, gone for a read, the next dialog is %s', async (_what, next, allowPermissions) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('single'), CLOSED, next])
    expect(await r.controller.answer({ ...drink, allowPermissions })).toEqual({ ok: true })
    expect(r.keys).toEqual(['2'])
  })

  // The agent asks the same words again at once (#6153): its records say the asking our key went into is over.
  it.each([
    ['gone for a read', drink, [fixture('single'), CLOSED, fixture('single')], ['2']],
    ['its review sent', toppings, [fixture('multi'), fixture('review'), fixture('multi')], ['1', '3', 'Tab', '1']],
  ])('is taken when, %s, the same words are asked again, and nothing is pressed on them', async (_what, payload, captures, keys) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig(captures, 2)
    expect(await r.controller.answer(payload)).toEqual({ ok: true })
    expect(r.keys).toEqual(keys)
  })

  // A form goes in by its review alone (#6153): its asking over before that says nothing of ours. Real screens of 2.1.357.
  it.each([
    ['goes on to its review', [form('second'), form('submit'), CLOSED], ['1', '1', '1'], { ok: true }],
    ['is not taken when its question stays', [form('second')], ['1', '1'], { ok: false, error: 'ANSWER_FAILED', detail: 'The question did not take the answer.' }],
  ])('of a form whose asking is over before its review %s', async (_what, after, keys, told) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([form('first'), form('second'), ...after], 2)
    expect(await r.controller.answer({ requestId: idOf(form('first')), sessionId: 's1',
      answers: { 'Tea or coffee?': 'Tea', 'Milk or lemon?': 'Milk' } })).toEqual(told)
    expect(r.keys).toEqual(keys)
  })

  // A form closed at the computer before its review went in took none of our answers with it.
  it.each([
    ['nothing is there', [CLOSED, CLOSED], 'That question is no longer open.'],
    ['a permission is in its place', [PERMISSION], 'That question changed before your answer arrived.'],
    ['a network request is in its place', [NETWORK], 'That question changed before your answer arrived.'],
    ['a permission is in its place after a read with nothing there', [CLOSED, PERMISSION], 'That question changed before your answer arrived.'],
  ])('of a form is not taken when, before its review, %s', async (_what, after, detail) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([form('first'), form('second'), ...after])
    expect(await r.controller.answer({ requestId: idOf(form('first')), sessionId: 's1',
      answers: { 'Tea or coffee?': 'Tea', 'Milk or lemon?': 'Milk' } })).toEqual({ ok: false, error: 'STALE_QUESTION', detail })
    expect(r.keys).toEqual(['1', '1'])
  })

  it('is not taken when, gone for a read, the next question is the form\'s own, still to answer', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('tabs'), CLOSED, fixture('single'), fixture('review'), CLOSED])
    expect(await r.controller.answer({ requestId: idOf(fixture('tabs')), sessionId: 's1',
      answers: { 'Which colors do you like?': 'Blue', 'Which drink would you like?': 'Tea' } })).toEqual({ ok: true })
    expect(r.keys.length).toBeGreaterThan(1)
  })

  it('is taken when the review is still there at the first look after its row, and gone at the next', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('multi'), fixture('review'), fixture('review'), CLOSED])
    expect(await r.controller.answer(toppings)).toEqual({ ok: true })
    expect(r.keys).toEqual(['1', '3', 'Tab', '1'])
  })

  it('is not taken when the review is still there after its row was pressed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([fixture('multi'), fixture('review')])
    expect(await r.controller.answer(toppings)).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The answers could not be submitted.' })
    expect(r.keys).toEqual(['1', '3', 'Tab', '1'])
  })
})

// `ps` gives one process another second as the clock moves; its ticks never change (lib/terminalTypes.ts).
it.each([['the same process, its start told a second later', 1, { ok: true }, 3], ['another process on its number', 2, { ok: false, error: 'STALE_QUESTION' }, 1]] as const)(
  'an answer under way meets %s after its first key (#6417)', async (_what, startTicks, said, keys) => {
    const captures = [form('first'), form('second'), form('submit'), CLOSED, CLOSED], sendKey = vi.fn(async () => {
      session.processIdentity = { pid: 7, executable: 'claude', startMarker: 'Tue Dec 29 04:58:59 2026', startTicks }
      return true
    })
    const session = { agentId: 'a1', sessionId: 's1', tmuxPane: '%1', engine: 'claude',
      processIdentity: { pid: 7, executable: 'claude', startMarker: 'Tue Dec 29 04:58:58 2026', startTicks: 1 } } as unknown as RegisteredSession
    const controller = new AskQuestionController({ getSession: () => session, capture: async () => captures.length > 1 ? captures.shift()! : captures[0], sendText: async () => true,
      sendKey, wait: async () => {}, asking: () => ASKING, openCall: () => 'toolu_2', questionOpen: () => true })
    expect(await controller.answer({ requestId: idOf(form('first')), sessionId: 's1', answers: { 'Tea or coffee?': 'Tea', 'Milk or lemon?': 'Milk' } })).toMatchObject(said)
    expect(sendKey).toHaveBeenCalledTimes(keys)
  })
