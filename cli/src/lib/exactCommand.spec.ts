/** An answer to a command's prompt counts for that exact command alone (#6063), on real prompts of both engines. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stripAnsi } from '../engines/kit/questionPane.js'
import { parseEngineQuestionPane } from '../engines/screens.js'
import { AskQuestionController } from './askQuestion.js'
import { questionRequestId, type QuestionView } from './questionController.js'
import type { RegisteredSession } from './registry.js'

const PROMPT = {
  claude: readFileSync(new URL('../engines/claude/__fixtures__/permission-ordinary-2.1.357-100x30.txt', import.meta.url), 'utf8'),
  codex: readFileSync(new URL('../engines/codex/__fixtures__/approval-command-ordinary-0.180.0-100x30.txt', import.meta.url), 'utf8'),
}
type Engine = keyof typeof PROMPT
/** [engine]'s prompt for [command]: its row, plain, as Codex colours its words one by one. */
const running = (engine: Engine, command: string) => PROMPT[engine].split('\n').map((line) => {
  const row = stripAnsi(line).trimEnd()
  return /^\s*(?:\$ )?touch ordinary\.txt$/.test(row) ? row.replace('touch ordinary.txt', () => command) : line.replaceAll('touch ordinary.txt', () => command)
}).join('\n')
const viewOf = (engine: Engine, command: string) => parseEngineQuestionPane(engine, running(engine, command)) as QuestionView
/** The keys an answer of [label] to [asked]'s prompt presses, with [shown]'s on the screen. */
async function pressed(engine: Engine, asked: string, shown: string, withId: boolean, label = 'No') {
  const keys: string[] = [], view = viewOf(engine, asked)
  const row = view.rows.find((found) => found.label.startsWith(label))!
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', agentId: 'a1', engine, active: true }) as RegisteredSession,
    capture: async () => keys.length ? '' : running(engine, shown), sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true }, wait: async () => {},
  })
  await controller.answer({ sessionId: 's1', ...(withId ? { requestId: questionRequestId('s1', view) } : {}), answers: { [view.question]: row.label } })
  return keys.length > 0
}
const key = (letter: string) => `sk-ant-api03-${letter.repeat(93)}`

describe.each(['claude', 'codex'] as const)('%s', (engine) => {
  it.each([true, false])('an answer goes in for its own command, with its request id: %s', async (withId) => {
    for (const label of ['Yes', 'No']) expect(await pressed(engine, 'rm -r Docs', 'rm -r Docs', withId, label)).toBe(true)
  })

  it.each([['capitals', 'rm -r Docs', 'rm -r docs'], ['spaces', "rm 'a  b'", "rm 'a b'"], ['its last dots', 'ls .', 'ls ..']])(
    'not for one that differs only in %s', async (_what, asked, shown) => {
      for (const withId of [true, false]) for (const label of ['Yes', 'No']) expect(await pressed(engine, asked, shown, withId, label), `id ${withId}, ${label}`).toBe(false)
    })

  // The line a timer stands on is left out of what the dialog is told by, so nothing else on the card tells these apart.
  it.each([['', ''], [' (30s)', ' with a time on its line']])('nor for one that differs only in what is masked%s', async (more) => {
    const [asked, shown] = ['A', 'B'].map((letter) => `use ${key(letter)}${more}`)
    expect(viewOf(engine, asked).question).toBe(viewOf(engine, shown).question)
    expect(await pressed(engine, asked, shown, true)).toBe(false)
    expect(await pressed(engine, asked, asked, true)).toBe(true)
  })

  it('the command on the screen is the one asked about', () => {
    expect(viewOf(engine, 'rm -r Docs').command).toBe('rm -r Docs')
  })

  it('what tells masked commands apart says nothing of them, and is there only for them', () => {
    expect(viewOf(engine, 'ls')).not.toHaveProperty('mark')
    const { mark } = viewOf(engine, `use ${key('A')}`)
    expect(mark).toMatch(/^[0-9a-f]{8}$/)
    expect(viewOf(engine, `use ${key('A')}`).mark).toBe(mark)
  })
})
