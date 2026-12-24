/**
 * A Claude Code question with boxes to tick, asked alone (2.1.339 on, #6158): no tab bar, and its Submit an unnumbered row
 * under the choices. The answer's ticks and Tab leave the cursor on that row, `enter to confirm`, and the answer is sent
 * only by Enter there, once the boxes on the screen are the ones asked for. Real captures, made-up content
 * (engines/claude/__fixtures__/ticks-*).
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController, parseEngineQuestionPane, questionRequestId, type QuestionView } from './askQuestion.js'
import type { RegisteredSession } from './registry.js'
import { screen as claudeScreen } from '../engines/claude/screen.js'
import { screenReading } from '../engines/worker/screenProtocol.js'

const screen = (name: string): string =>
  readFileSync(join(__dirname, '..', 'engines', 'claude', '__fixtures__', `ticks-${name}.txt`), 'utf8')
const ASKED = screen('asked-2.1.357-80x24')
const AT_SUBMIT = screen('at-submit-2.1.357-80x24')
const TWO_AT_SUBMIT = screen('two-at-submit-2.1.357-80x24')
const CLOSED = '❯ \n  ⏸ plan mode on (shift+tab to cycle)'
/** Dialogs of other words. */
const OTHER = readFileSync(join(__dirname, '__fixtures__', 'question-single.txt'), 'utf8')
const PERMISSION = readFileSync(join(__dirname, '__fixtures__', 'permission-claude.txt'), 'utf8')
const QUESTION = 'Which fruits go in?'
/** The asking the question here is (#6153): with none known its id is another each time. */
const ASKING = '1766538000000|toolu_1'
/** The next one, once the call it was drawn for (`toolu_2`) settled. */
const NEXT = '1766538000000|toolu_2'

const view = (capture: string): QuestionView => {
  const read = parseEngineQuestionPane('claude', capture)
  expect(read?.kind).toBe('question')
  return read as QuestionView
}

// The question as Claude Code's own AskUserQuestion hook gives it, which the daemon joins the screen with.
const HOOK = [{ question: QUESTION, options: ['Apple', 'Pear', 'Plum'] }]

/** Its asking is NEXT from the capture after the first [again]. */
function rig(captures: string[], hook = false, again = Infinity) {
  const keys: string[] = []
  let i = 0
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', tmuxPane: '%1', engine: 'claude' } as unknown as RegisteredSession),
    capture: async () => captures[Math.min(i++, captures.length - 1)],
    sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true },
    wait: async () => {}, asking: () => i > again ? NEXT : ASKING, openCall: () => 'toolu_2', questionOpen: () => true,
    ...(hook ? { hookQuestions: () => HOOK } : {}),
  })
  return { keys, controller }
}
// Announced by the id of the question as the screen has it, whether its hook is known or not.
const answer = (labels: string[], reviewed = false) => ({
  requestId: questionRequestId('s1', view(ASKED), ASKING), sessionId: 's1', answers: { [QUESTION]: labels.join(', ') },
  ...(reviewed ? { expectedQuestions: [{ key: QUESTION, q: QUESTION, options: ['Apple', 'Pear', 'Plum'], multi: true }],
    selectedLabels: { [QUESTION]: labels } } : {}),
})

describe('a Claude Code question with boxes to tick, asked alone (#6158)', () => {
  it.each(['at-submit-2.1.357-80x24', 'at-submit-2.1.358-80x24', 'at-submit-2.1.339-80x24', 'at-submit-2.1.357-60x24', 'at-submit-light-2.1.357-80x24',
    'two-at-submit-2.1.357-80x24'])('reads %s as that question, its cursor on its Submit row', (name) => {
    const read = view(screen(name))
    expect(read).toMatchObject({ question: QUESTION, multi: true, atSubmit: true })
    expect(read.rows.filter((row) => row.checked).map((row) => row.label)).toEqual(name.startsWith('two') ? ['Apple', 'Plum'] : ['Apple'])
    // As the engine's worker sends it to the daemon, which takes only a reading its protocol knows.
    expect(screenReading(claudeScreen.inspect(screen(name)))).toBe(true)
    // The same question as it was asked: its id doesn't move with the cursor.
    expect(questionRequestId('s1', read, ASKING)).toBe(questionRequestId('s1', view(ASKED), ASKING))
  })

  // 2.1.339 on draws that cursor as `❯` alone, dark or light: a `>` there is another's.
  it('reads no Submit row under another cursor', () => {
    expect(AT_SUBMIT).toMatch(/❯(\x1b\[[0-9;]*m)*\s+(\x1b\[[0-9;]*m)*Submit/)
    expect(view(AT_SUBMIT.replace(/❯((\x1b\[[0-9;]*m)*\s+(\x1b\[[0-9;]*m)*Submit)/, '>$1'))).not.toHaveProperty('atSubmit')
  })

  it('reads it as asked, its cursor on a choice, with no Submit to press', () => {
    expect(view(ASKED)).not.toHaveProperty('atSubmit')
  })

  it.each([[false, false], [true, false], [false, true], [true, true]])('sends one tick by Enter on its Submit row (reviewed on the device: %s, its hook known: %s)', async (reviewed, hook) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, AT_SUBMIT, CLOSED], hook)
    expect(await r.controller.answer(answer(['Apple'], reviewed))).toEqual({ ok: true })
    expect(r.keys).toEqual(['1', 'Tab', 'Enter'])
  })

  // A repaint can be slow before the Submit row and after its Enter: the answer is sent once, and taken once it is gone.
  it.each([['before', [ASKED, ASKED, AT_SUBMIT, AT_SUBMIT, CLOSED]], ['after', [ASKED, AT_SUBMIT, AT_SUBMIT, AT_SUBMIT, CLOSED]]])
  ('sends one tick with the screen slow %s its Enter', async (_when, captures) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig(captures)
    expect(await r.controller.answer(answer(['Apple']))).toEqual({ ok: true })
    expect(r.keys).toEqual(['1', 'Tab', 'Enter'])
  })

  // Asked again in the same words as soon as it was sent (#6153): the next one, never this one not sent.
  it.each([['its boxes empty', ASKED], ['its cursor on its Submit row', AT_SUBMIT]])('is sent when the same words are asked again, %s, and presses nothing on them', async (_what, next) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, AT_SUBMIT, next], false, 2)
    expect(await r.controller.answer(answer(['Apple']))).toEqual({ ok: true })
    expect(r.keys).toEqual(['1', 'Tab', 'Enter'])
  })

  // Over before our Enter, another hand ended it: ours was never sent, and the next one's row isn't pressed.
  it.each([
    ['its boxes empty', 'Apple', ASKED, ['1', 'Tab']],
    ['its cursor on its Submit row', 'Apple', AT_SUBMIT, ['1', 'Tab']],
    ['words of one\'s own in it', 'Mango and kiwi', screen('typed-at-submit-2.1.357-80x24'), ['4', 'Enter', 'Tab']],
  ])('is not sent when its asking is over before its Enter, says so, and presses nothing more: %s', async (_what, value, next, keys) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, next], false, 1)
    expect(await r.controller.answer({ ...answer([]), answers: { [QUESTION]: value } }))
      .toEqual({ ok: false, error: 'STALE_QUESTION', detail: 'That question changed before your answer arrived.' })
    expect(r.keys).toEqual(keys)
  })

  // Closed at the computer before our Enter: ticked is not sent, whatever is drawn after it.
  it.each([
    ['one tick', answer(['Apple']), ['1', 'Tab']],
    ['one tick, reviewed on the device', answer(['Apple'], true), ['1', 'Tab']],
    ['words of one\'s own in it', { ...answer([]), answers: { [QUESTION]: 'Mango and kiwi' } }, ['4', 'Enter', 'Tab']],
  ])('is not sent when it is closed before its Enter, and says it is no longer open: %s', async (_what, payload, keys) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, CLOSED, CLOSED])
    expect(await r.controller.answer(payload)).toEqual({ ok: false, error: 'STALE_QUESTION', detail: 'That question is no longer open.' })
    expect(r.keys).toEqual(keys)
  })

  it.each([
    ['a question, after a read with nothing there', [CLOSED, OTHER], true],
    ['a question, at the first look', [OTHER], true],
    ['a permission, after a read with nothing there', [CLOSED, PERMISSION], true],
    ['a permission, at the first look, from a dial', [PERMISSION], false],
  ])('is not sent when another dialog is drawn in its place before its Enter, and says so: %s', async (_what, after, allowPermissions) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([ASKED, ...after])
    expect(await r.controller.answer({ ...answer(['Apple']), allowPermissions }))
      .toEqual({ ok: false, error: 'STALE_QUESTION', detail: 'That question changed before your answer arrived.' })
    expect(r.keys).toEqual(['1', 'Tab'])
  })

  it('is not told as sent when its words stay unread before its Enter', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, ASKED.replace(QUESTION, ' '.repeat(QUESTION.length))])
    expect(await r.controller.answer(answer(['Apple']))).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The question could not be read.' })
    expect(r.keys).toEqual(['1', 'Tab'])
  })

  it('says the answer was not sent when its Submit row stays after Enter', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([ASKED, AT_SUBMIT])
    expect(await r.controller.answer(answer(['Apple']))).toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The answers could not be submitted.' })
    expect(r.keys).toEqual(['1', 'Tab', 'Enter'])
  })

  // Claude Code draws the words in the free-text row's place, ticked: they are the typed answer, not a box of their own.
  it.each([false, true])('sends words of one\'s own by Enter on its Submit row (its hook known: %s)', async (hook) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, screen('typed-at-submit-2.1.357-80x24'), CLOSED], hook)
    expect(await r.controller.answer({ ...answer([]), answers: { [QUESTION]: 'Mango and kiwi' } })).toEqual({ ok: true })
    expect(r.keys).toEqual(['4', 'Enter', 'Tab', 'Enter'])
  })

  it('sends nothing when the words on its row are not the answer\'s', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([ASKED, screen('typed-at-submit-2.1.357-80x24'), CLOSED])
    expect(await r.controller.answer({ ...answer([]), answers: { [QUESTION]: 'Mango and lime' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The ticks did not take, so nothing was sent.' })
    expect(r.keys).toEqual(['4', 'Enter', 'Tab'])
  })

  it('sends two ticks by Enter on its Submit row', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = rig([ASKED, TWO_AT_SUBMIT, CLOSED])
    expect(await r.controller.answer(answer(['Apple', 'Plum'], true))).toEqual({ ok: true })
    expect(r.keys).toEqual(['1', '3', 'Tab', 'Enter'])
  })

  it.each([
    ['a tick that did not take', ['Apple', 'Plum'], AT_SUBMIT],
    ['a box ticked that was not asked', ['Apple'], TWO_AT_SUBMIT],
  ] as const)('sends nothing on %s, and says so', async (_what, labels, after) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([ASKED, after, CLOSED])
    expect(await r.controller.answer(answer([...labels], true)))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'The ticks did not take, so nothing was sent.' })
    expect(r.keys).not.toContain('Enter')
  })
})
