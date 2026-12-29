/**
 * Claude Code's Submit tab with a question left unanswered (#6158): the form goes in with a gap if its row is pressed. Its
 * tab bar says which questions are answered (` ✔` from 2.1.339, `☒` and `☐` until 2.1.337), so the review is read as
 * unanswered and nothing is pressed. Real captures, made-up content (engines/claude/__fixtures__/gap-*).
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { AskQuestionController, parseEngineQuestionPane, questionRequestId, type QuestionView } from './askQuestion.js'
import type { RegisteredSession } from './registry.js'
import { screen as claudeScreen } from '../engines/claude/screen.js'
import { screenReading } from '../engines/worker/screenProtocol.js'

const screen = (name: string): string => readFileSync(join(__dirname, '..', 'engines', 'claude', '__fixtures__', `${name}.txt`), 'utf8')
const ASKED = screen('gap-asked-2.1.357-80x24')
/** The asking the question here is (#6153): with none known its id is another each time. */
const ASKING = '1766538000000|toolu_1'

function rig(captures: string[]) {
  const keys: string[] = []
  let i = 0
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', tmuxPane: '%1', engine: 'claude' } as unknown as RegisteredSession),
    capture: async () => captures[Math.min(i++, captures.length - 1)],
    sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true },
    wait: async () => {}, asking: () => ASKING,
  })
  return { keys, controller }
}

describe('a Submit tab with a question unanswered (#6158)', () => {
  it.each(['gap-at-submit-2.1.357-80x24', 'gap-none-at-submit-2.1.357-80x24', 'gap-at-submit-2.1.339-80x24', 'gap-at-submit-2.1.337-80x24'])
  ('reads %s as a review with a question unanswered', (name) => {
    expect(parseEngineQuestionPane('claude', screen(name))).toEqual({ kind: 'review', submitRow: '1', unanswered: true })
    expect(screenReading(claudeScreen.inspect(screen(name)))).toBe(true)
  })

  it.each(['ask-submit-2.1.357-80x24', 'ask-submit-2.1.339-80x24', 'ask-many-submit-2.1.337-80x24', 'ask-submit-2.1.337-80x24'])
  ('reads %s, every question answered, as a review to press', (name) => {
    expect(parseEngineQuestionPane('claude', screen(name))).toEqual({ kind: 'review', submitRow: '1' })
  })

  it('presses nothing on it, and says so', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rig([ASKED, screen('gap-at-submit-2.1.357-80x24')])
    const asked = parseEngineQuestionPane('claude', ASKED) as QuestionView
    expect(await r.controller.answer({ requestId: questionRequestId('s1', asked, ASKING), sessionId: 's1', answers: { [asked.question]: 'Tea' } }))
      .toEqual({ ok: false, error: 'ANSWER_FAILED', detail: 'A question is not answered, so nothing was sent.' })
    expect(r.keys).toEqual(['1'])
  })
})
