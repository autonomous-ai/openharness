/** An answer to a command's prompt counts for that exact command alone (#6063), on real prompts of both engines. */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { stripAnsi } from '../engines/kit/questionPane.js'
import { parseEngineQuestionPane } from '../engines/screens.js'
import { AskQuestionController } from './askQuestion.js'
import { maskPaneView } from './paneQuestionMask.js'
import { questionRequestId, type QuestionView } from './questionController.js'
import type { RegisteredSession } from './registry.js'

const PROMPT = {
  claude: readFileSync(new URL('../engines/claude/__fixtures__/permission-ordinary-2.1.357-100x30.txt', import.meta.url), 'utf8'),
  codex: readFileSync(new URL('../engines/codex/__fixtures__/approval-command-ordinary-0.180.0-100x30.txt', import.meta.url), 'utf8'),
}
type Engine = keyof typeof PROMPT
/** The asking every approval here is (#6147): with none known its id is another each time. */
const ASKING = '1766538000000|toolu_1'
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
    getSession: () => ({ sessionId: 's1', agentId: 'a1', engine, active: true }) as RegisteredSession, asking: () => ASKING,
    capture: async () => keys.length ? '' : running(engine, shown), sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true }, wait: async () => {},
  })
  await controller.answer({ sessionId: 's1', ...(withId ? { requestId: questionRequestId('s1', view, ASKING) } : {}), answers: { [view.question]: row.label } })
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

  it('what tells two approvals apart says nothing of them, and is each one\'s own', () => {
    const marks = ['ls', 'rm -r Docs', `use ${key('A')}`, `use ${key('B')}`].map((command) => viewOf(engine, command).mark)
    for (const mark of marks) expect(mark).toMatch(/^[0-9a-f]{8}$/)
    expect(new Set(marks).size).toBe(marks.length)
    expect(viewOf(engine, 'ls').mark).toBe(marks[0])
  })

  it('its id can\'t be worked out outside the process that made it', async () => {
    const here = viewOf(engine, 'ls').mark
    vi.resetModules()
    const again = (await import('../engines/screens.js')).parseEngineQuestionPane(engine, running(engine, 'ls')) as QuestionView
    expect(again.mark).toMatch(/^[0-9a-f]{8}$/)
    expect(again.mark).not.toBe(here)
  })
})

/** A tool's prompt, whose words Harness shows no command of, with [args] for its own. */
const TOOL = {
  claude: [readFileSync(new URL('../engines/claude/__fixtures__/permission-mcp-2.1.357-100x30.txt', import.meta.url), 'utf8'), /^ version: "1\.2\.0"$/, ' '],
  codex: [readFileSync(new URL('../engines/codex/__fixtures__/mcp-tool-approval-0.178.0-100x30.txt', import.meta.url), 'utf8'), /^ {2}version: 1\.2\.0$/, '  '],
} as const
const tool = (engine: Engine, args: string[]) => {
  const [screen, at, indent] = TOOL[engine]
  return screen.split('\n').flatMap((line) => at.test(stripAnsi(line).trimEnd()) ? args.map((arg) => `${indent}${arg}`) : [line]).join('\n')
}
const idOf = (engine: Engine, screen: string) => questionRequestId('s1', parseEngineQuestionPane(engine, screen) as QuestionView, ASKING)

describe.each(['claude', 'codex'] as const)('a tool\'s prompt of %s', (engine) => {
  const many = Array.from({ length: 16 }, (_, i) => `arg${i}: ${i}`)
  it.each([['a row with a time on it', ['cmd: ls (1s)'], ['cmd: rm -r Docs (1s)']], ['spaces', ["cmd: rm 'a  b'"], ["cmd: rm 'a b'"]],
    ['a row far over its choices', ['cmd: ls', ...many], ['cmd: rm -r Docs', ...many]], ['a no-break space', ['cmd: rm a b'], ['cmd: rm a\u00a0b']]])(
    'is another when it differs in %s', (_what, one, other) => {
      expect(idOf(engine, tool(engine, one))).not.toBe(idOf(engine, tool(engine, other)))
      expect(idOf(engine, tool(engine, one))).toBe(idOf(engine, tool(engine, one)))
    })

  it('is the same with its cursor on another choice, and with other words over it', () => {
    const screen = tool(engine, ['cmd: ls']), rows = screen.split('\n').map((line) => stripAnsi(line))
    const first = rows.findLastIndex((line) => /^\s*[❯›] 1\. /.test(line))
    const moved = rows.map((line, i) => i === first ? line.replace(/[❯›]/, ' ') : /^\s*2\. /.test(line) && i > first ? line.replace(/ (\s*)2\./, (_all, more: string) => `${more.slice(1)}❯ 2.`) : line)
    expect(moved.join('\n')).not.toBe(rows.join('\n'))
    expect(idOf(engine, moved.join('\n'))).toBe(idOf(engine, rows.join('\n')))
    expect(idOf(engine, ['words above', ...rows].join('\n'))).toBe(idOf(engine, rows.join('\n')))
  })
})

it('a plan ready to run is another when a row of the plan differs', () => {
  const frame = '─'.repeat(60)
  const plan = (row: string) => [frame, ' Ready to code?', '', " Here is Claude's plan:", '╌'.repeat(60), ` ${row}`, ...Array.from({ length: 14 }, (_, i) => ` step ${i}`), '╌'.repeat(60), '',
    frame, ' Claude has written up a plan and is ready to execute. Would you like to proceed?', '', ' ❯ 1. Yes, and use auto mode', '   2. Yes, manually approve edits', '   3. No, keep planning', '', ' esc to cancel'].join('\n')
  expect(idOf('claude', plan('Remove Docs'))).toBe(idOf('claude', plan('Remove Docs')))
  expect(idOf('claude', plan('Remove Docs'))).not.toBe(idOf('claude', plan('Remove docs')))
})

it('a question of yes and no with boxes to tick is the same as they are ticked', () => {
  const boxes = (first: string) => ['─'.repeat(60), ' ☐ Checks', '', ' Which ones?', '', `❯ 1. [${first}] Yes, the fast ones`, '  2. [ ] No slow ones', '  3. [ ] Type something', '',
    ' Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n')
  expect(parseEngineQuestionPane('claude', boxes('✔'))).toMatchObject({ multi: true })
  expect(idOf('claude', boxes('✔'))).toBe(idOf('claude', boxes(' ')))
})

it('an approval of any other engine is told by what is masked in it, a choice too', () => {
  const view = (letter: string, where: 'question' | 'label'): QuestionView => ({ kind: 'question', permission: true, multi: false, typeRow: null,
    question: where === 'question' ? `Approve Shell: use ${key(letter)}` : 'Approve Shell: use it', rows: [{ number: '1', label: where === 'label' ? `Yes, and always ${key(letter)}` : 'Yes', checked: false }, { number: '2', label: 'No', checked: false }] })
  for (const where of ['question', 'label'] as const) {
    const [one, other] = ['A', 'B'].map((letter) => maskPaneView(view(letter, where), '', null) as QuestionView)
    expect([one.question, one.rows]).toEqual([other.question, other.rows])
    expect(JSON.stringify(one)).not.toContain(key('A'))
    expect(questionRequestId('s1', one, ASKING)).not.toBe(questionRequestId('s1', other, ASKING))
  }
})

describe('Claude Code\'s countdown', () => {
  const screen = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}-2.1.347-100x30.txt`, import.meta.url), 'utf8')
  it('changes nothing as it ticks, also where a longer time wraps its words elsewhere', () => {
    const id = idOf('claude', screen('autoblock'))
    expect(idOf('claude', screen('autoblock-ticked'))).toBe(id)
    const longer = stripAnsi(screen('autoblock')).replace(/in 2:00, to avoid holding up an unattended *\n( *)session/, 'in 12:00, to avoid holding up an\n$1unattended session')
    expect(longer).toContain('in 12:00')
    expect(idOf('claude', longer)).toBe(id)
  })

  it('changes nothing in a dialog with no dashed rule either', () => {
    const bare = (name: string) => screen(name).split('\n').filter((line) => !stripAnsi(line).startsWith('╌')).join('\n')
    expect(idOf('claude', bare('autoblock-ticked'))).toBe(idOf('claude', bare('autoblock')))
  })

  it('is no other row\'s: a command that says such words differs by its time', () => {
    const says = (time: string) => viewOf('claude', `⚠ Claude Code will automatically block this request in ${time}, ok`).mark
    expect(says('1:55')).not.toBe(says('2:55'))
  })
})
