import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController, parseEngineQuestionPane, questionRequestId, type QuestionView } from './askQuestion.js'
import { parseQuestionPane } from '../engines/kit/questionPane.js'
import { shortPane } from '../testing/shortPane.js'
import { messageHold } from './messageHold.js'
import { CLAUDE_PROMPT, CODEX_PROMPT } from './__fixtures__/rewindPickers.js'
import type { RegisteredSession } from './registry.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')

it('keeps a partial current Codex dialog open below an old composer', () => {
  const partial = `${CODEX_PROMPT}\n\n  3. None of the above\n  enter to submit answer | esc to interrupt`
  expect(parseEngineQuestionPane('codex', partial)).toMatchObject({ kind: 'question', partial: true })
  expect(messageHold('codex', partial)).toBe('question_open')
})

// Claude Code's fullscreen renderer keeps no history, so a dialog taller than its pane loses its question and its row 1
// (#4872): what is left is its other rows over its footer. Still an open dialog, too little to announce.
describe('a question dialog whose row 1 is cut', () => {
  const cut = shortPane(fixture('question-single'))

  it('is read from its footer at the bottom as an open dialog', () => {
    expect(parseQuestionPane(cut)).toMatchObject({ kind: 'question', partial: true, question: '' })
  })

  // At 60 columns Claude Code wraps its footer, its `Esc to cancel` on a row of its own (2.1.337, typed-after-paste).
  it('is read from a footer wrapped over two rows', () => {
    const wrapped = cut.replace('navigate · Esc to cancel', 'navigate ·\nEsc to cancel')
    expect(wrapped.split('\n')).toHaveLength(cut.split('\n').length + 1)
    expect(parseQuestionPane(wrapped)).toMatchObject({ kind: 'question', partial: true, question: '' })
  })

  // An answered dialog whose top left the history stays in the scrollback over the prompt box that came back: read as
  // open, it would hold that pane for good.
  it('is not read once a prompt box is drawn under its footer', () => {
    const rule = '─'.repeat(60)
    expect(parseQuestionPane([cut, '', '⏺ done', '', rule, '❯ ', rule, '  ? for shortcuts'].join('\n'))).toBeNull()
  })
})

// A capture includes scrollback. Compose the recorded dialog and the engine's composer to reproduce
// the long chaos run: the answer was accepted, but the old dialog kept every later prompt on hold.
describe.each([
  ['claude', 'question-single', CLAUDE_PROMPT],
  ['codex', 'question-codex', CODEX_PROMPT],
] as const)('%s with an answered dialog in scrollback', (engine, name, composer) => {
  // Codex's draws two of its four answers (#6258): here those two are all.
  const dialog = fixture(name).replace('option 1/4', 'option 1/2')
  const answered = `${dialog}\n\n${composer}`

  it('does not treat the old question or permission as open below a live composer', () => {
    for (const old of [dialog, fixture(`permission-${engine}`)]) {
      expect(parseEngineQuestionPane(engine, `${old}\n\n${composer}`)).toBeNull()
      expect(messageHold(engine, `${old}\n\n${composer}`)).toBeNull()
    }
  })

  it('still holds messages when the current dialog is below an old composer', () => {
    expect(messageHold(engine, `${composer}\n\n${dialog}`)).toBe('question_open')
    expect(messageHold(engine, `${composer}\n\n${fixture(`permission-${engine}`)}`)).toBe('permission_open')
  })

  it('finishes an answer once the composer returns, and refuses a late answer without keys', async () => {
    const session = { agentId: 'a1', sessionId: 's1', engine } as RegisteredSession
    const capture = vi.fn().mockResolvedValueOnce(dialog).mockResolvedValue(answered)
    const sendKey = vi.fn().mockResolvedValue(true)
    const sendText = vi.fn().mockResolvedValue(true)
    const controller = new AskQuestionController({ getSession: () => session, capture, sendKey, sendText, wait: async () => {}, asking: () => '1|a' })
    const view = parseEngineQuestionPane(engine, dialog) as QuestionView
    const payload = { agentId: 'a1', requestId: questionRequestId('s1', view, '1|a'), answers: { [view.question]: view.rows[0].label } }
    expect(await controller.answer(payload)).toEqual({ ok: true })
    const count = sendKey.mock.calls.length
    expect(count).toBeGreaterThan(0)
    expect(await controller.answer(payload)).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(sendKey).toHaveBeenCalledTimes(count)
    expect(sendText).not.toHaveBeenCalled()
  })
})
