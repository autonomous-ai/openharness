/**
 * An agent's own question is known by how its engine draws it (lib/ownQuestion.ts), whatever its choices say: Yes and No
 * there are answered from anywhere, as any choice is. A permission keeps the one rule for every engine's card (#6251).
 *
 * The panes are real, taken in a container with no network and a stand-in model (engines/<engine>/__fixtures__/README.md).
 * Devin's and Muse's are made from their captured questions with two choices renamed, as neither runs with no account.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stripAnsi } from '../engines/kit/pane.js'
import type { AgentEngine } from '../engines/types.js'
import type { QuestionView } from '../engines/facets/screen.js'
import { AskQuestionController } from './questionController.js'
import { legacyScreen } from './legacyScreen.js'
import { parseEngineQuestionPane } from './questionPane.js'

const pane = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const captured = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
/** [text] with the last [from] on it drawn as [to], in the same cells. */
const renamed = (text: string, from: string, to: string) => {
  const at = text.lastIndexOf(from)
  if (at < 0) throw new Error(`no ${from}`)
  return text.slice(0, at) + to.padEnd(from.length) + text.slice(at + from.length)
}
const yesNo = (name: string, first: string, second: string) => renamed(renamed(captured(name), first, 'Yes'), second, 'No')
const read = (engine: AgentEngine, text: string): QuestionView => {
  const view = legacyScreen(engine, text).question
  if (view?.kind !== 'question') throw new Error(`${engine}: no dialog`)
  return view
}
const free = (view: QuestionView) => view.rows.filter((row) => !row.onComputer).map((row) => row.label)

const OPENCODE = 'Type your own answer', OTHER = 'Other (type your answer)', COMMANDCODE = 'Type something...', GROK = 'Type your answer here'
const QUESTIONS: Array<[AgentEngine, string, string, string | null, string]> = [
  ...['80x24', '45x24'].flatMap((size): Array<[AgentEngine, string, string, string | null, string]> => [
    ['opencode', size, pane('opencode', `question-yes-no-1.19.6-${size}`), OPENCODE, 'Yes'],
    ['copilot', size, pane('copilot', `question-yes-no-1.0.80-${size}`), OTHER, 'Yes'],
    ['grok', size, pane('grok', `question-yes-no-1.0.116-${size}`), GROK, 'Yes'],
    ['commandcode', size, pane('commandcode', `question-yes-no-1.100.3-${size}`), COMMANDCODE, 'Yes'],
    // Hermes marks the first choice itself.
    ['hermes', size, pane('hermes', `question-yes-no-1.1.1-${size}`), OTHER, 'Yes (Recommended)'],
  ]),
  ['opencode', 'two questions', pane('opencode', 'question-yes-no-two-1.19.6-100x30'), OPENCODE, 'Yes'],
  ['commandcode', 'two questions', pane('commandcode', 'question-yes-no-two-1.100.3-100x30'), COMMANDCODE, 'Yes'],
  ['hermes', 'two questions', pane('hermes', 'question-yes-no-two-1.1.1-100x30'), OTHER, 'Yes (Recommended)'],
  ['opencode', 'at 40 columns', pane('opencode', 'question-yes-no-1.19.6-40x24'), OPENCODE, 'Yes'],
  ['opencode', 'at 43', pane('opencode', 'question-yes-no-1.19.6-43x24'), OPENCODE, 'Yes'],
  ['opencode', 'two questions, at 48', pane('opencode', 'question-yes-no-two-1.19.6-48x24'), OPENCODE, 'Yes'],
  ['commandcode', 'two questions, at 78', pane('commandcode', 'question-yes-no-two-1.100.3-78x24'), COMMANDCODE, 'Yes'],
  ['commandcode', 'two questions, at 40', pane('commandcode', 'question-yes-no-two-1.100.3-40x24'), COMMANDCODE, 'Yes'],
  ['opencode', 'two questions, at 45', pane('opencode', 'question-yes-no-two-1.19.6-45x24'), OPENCODE, 'Yes'],
  ['commandcode', 'two questions, at 80', pane('commandcode', 'question-yes-no-two-1.100.3-80x24'), COMMANDCODE, 'Yes'],
  ['commandcode', 'two questions, at 45', pane('commandcode', 'question-yes-no-two-1.100.3-45x24'), COMMANDCODE, 'Yes'],
  ['hermes', 'two questions, at 45', pane('hermes', 'question-yes-no-two-1.1.1-45x24'), OTHER, 'Yes (Recommended)'],
  ['commandcode', 'the second of two', pane('commandcode', 'question-yes-no-second-1.100.3-100x30'), COMMANDCODE, 'Yes'],
  ['hermes', 'the second of two', pane('hermes', 'question-yes-no-second-1.1.1-100x30'), OTHER, 'Yes (Recommended)'],
  ['opencode', 'several may be ticked', pane('opencode', 'question-yes-no-multi-1.19.6-100x30'), OPENCODE, 'Yes'],
  ['opencode', 'several may be ticked, at 45', pane('opencode', 'question-yes-no-multi-1.19.6-45x24'), OPENCODE, 'Yes'],
  ['commandcode', 'several may be ticked', pane('commandcode', 'question-yes-no-multi-1.100.3-100x30'), COMMANDCODE, 'Yes'],
  ['opencode', 'a column beside', renamed(renamed(pane('opencode', 'question-1.19.6-160x40'), 'Red', 'Yes'), 'Blue', 'No'), OPENCODE, 'Yes'],
  ['grok', 'a frame of |', yesNo('question-grok', 'Red  ', 'Blue '), GROK, 'Yes'],
  ['devin', 'made', yesNo('question-devin', 'Xanh', 'Đỏ'), null, 'Yes'],
  ['devin', 'made, 3000.11', renamed(yesNo('question-devin-3000-11', 'Red', 'Green'), 'Blue', 'Ask'), null, 'Yes'],
  ['muse', 'made', yesNo('question-muse', 'Xanh', 'Đỏ'), null, 'Yes'],
]

describe("an agent's own question keeps every row, whatever its choices say", () => {
  it.each(QUESTIONS)('%s, %s', (engine, _size, text, own, yes) => {
    const view = read(engine, text)
    expect(view.permission).toBeFalsy()
    expect(view.unplaced).toBeUndefined()
    expect(free(view).slice(0, 2)).toEqual([yes, 'No'])
    expect(view.rows.some((row) => row.onComputer)).toBe(false)
    expect(view.typeRow?.label ?? null).toBe(own)
  })

  it.each(QUESTIONS.filter(([, size]) => size.startsWith('several')))('%s: its first box ticked', (engine, _size, text) => {
    const view = read(engine, text.replace('[ ]', engine === 'opencode' ? '[✓]' : '[✔]'))
    expect(view.rows.map((row) => [row.label, row.checked, row.onComputer])).toEqual([['Yes', true, undefined], ['No', false, undefined]])
  })

  it.each(QUESTIONS.filter(([, size]) => size === '80x24' || size.startsWith('made')))('%s, %s: Yes and No go in by their digits', async (engine, _size, text, _own, yes) => {
    for (const [pick, key] of [[yes, '1'], ['No', '2']]) {
      const keys: string[] = []
      const view = parseEngineQuestionPane(engine, text) as QuestionView
      const session = { agentId: 'a', sessionId: 's', engine, active: true, boundAt: 1 }
      const controller = new AskQuestionController({
        questionControlFor: () => undefined, getSession: () => session, capture: async () => keys.length ? '' : text,
        readQuestion: (_session: unknown, now: string) => parseEngineQuestionPane(engine, now),
        sendText: async () => { throw new Error('typed') }, sendKey: async (_target: string, sent: string) => { keys.push(sent); return true },
        wait: async () => {}, heldRequestId: () => 'r1',
      } as never)
      const result = await controller.answer({ agentId: 'a', requestId: 'r1', answers: { [view.question]: pick } } as never)
      expect([result.ok, keys]).toEqual([true, [key]])
    }
  })
})

describe('a permission keeps the one rule, whatever its command says', () => {
  const NO = 'No, and tell Copilot what to do differently (Esc to stop)', LESS = 'No, or tell Command Code what to do instead…'
  const PERMISSIONS: Array<[AgentEngine, string, string, string[]]> = [
    ['opencode', '80x24', 'permission-rows-1.19.6-80x24', ['Reject']], ['opencode', '45x20', 'permission-rows-1.19.6-45x20', ['Reject']],
    ['copilot', '80x24', 'permission-rows-1.0.80-80x24', [NO]], ['copilot', '45x20', 'permission-rows-1.0.80-45x20', ['No, and tell Copilot what to do']],
    ['grok', '80x24', 'permission-rows-1.0.116-80x24', ['No, reject (type to add feedback)']],
    ['grok', '45x20', 'permission-rows-1.0.116-45x20', ['No, reject (type to add…']],
    ['commandcode', '80x24', 'permission-rows-1.100.3-80x24', [LESS]], ['commandcode', '45x20', 'permission-rows-1.100.3-45x20', []],
    ['commandcode', '45x24', 'permission-rows-1.100.3-45x24', []],
    ['hermes', '80x24', 'permission-rows-1.1.1-80x24', ['Deny']], ['hermes', '45x20', 'permission-rows-1.1.1-45x20', ['Deny']],
  ]
  it.each(PERMISSIONS)('%s, %s', (engine, _size, name, rows) => {
    const view = read(engine, pane(engine, name))
    expect([view.permission, view.typeRow, free(view)]).toEqual([true, null, rows])
  })
})

describe('a question on a narrow pane', () => {
  it('has its choices masked by the pane as drawn, not by its keys on one row', () => {
    const key = 'zqkv9Rt4LmXw72PbNcYd83HsJfGaTe56UoQiVx1Zk0', room = 30
    const text = stripAnsi(pane('opencode', 'question-yes-no-1.19.6-40x24')).replace(/1\. Yes {27}/, `1. ${key.slice(0, room)}`)
      .replace(/Light and dark {16}/, key.slice(room).padEnd(room))
    expect(text).toContain(key.slice(room))
    expect(text).toContain(key.slice(0, room))
    const { rows } = legacyScreen('opencode', text, undefined, 40).question as QuestionView
    expect(rows.map((row) => row.label)).toEqual(['(1) …', '(2) No'])
  })
})

// The agent's words are in these too, with the permission's own rows past the pane's edge.
describe('a permission in part on the pane is answered on the computer', () => {
  it.each<[AgentEngine, string]>([
    ['copilot', 'permission-rows-1.0.80-80x15'], ['copilot', 'permission-rows-two-1.0.80-80x15'], ['copilot', 'permission-rows-wide-1.0.80'], ['copilot', 'permission-rows-wide-1.0.80-60x20'],
    ['opencode', 'permission-rows-1.19.6-80x12'], ['opencode', 'permission-rows-two-1.19.6-80x12'], ['opencode', 'permission-rows-1.19.6-34x30'], ['opencode', 'permission-rows-1.19.6-30x36'],
    ['commandcode', 'permission-rows-two-1.100.3-80x24'], ['commandcode', 'permission-rows-two-1.100.3-45x24'],
  ])('%s, %s', (engine, name) => {
    const view = read(engine, pane(engine, name))
    expect([view.typeRow, view.rows.filter((row) => !row.onComputer && !/^No$/.test(row.label))]).toEqual([null, []])
  })
})

it('no row of a list read from a permission\'s words is pressed, one that declines neither', () => {
  const text = stripAnsi(pane('commandcode', 'permission-rows-two-1.100.3-80x24')).split('\n')
  const first = text.findLastIndex((line) => /1\. Red/.test(line))
  text[first] = '❯ 1. Yes'; text[first + 1] = '  2. No'; text.splice(first + 2, 1)
  expect(free(read('commandcode', text.join('\n')))).toEqual([])
})

describe('a form\'s last screen beside a permission is answered on the computer', () => {
  const PAIR = ['  ┃  ❯ 1. Submit', '  ┃    2. Cancel']
  const CASES: Array<[AgentEngine, string, string, string]> = [
    ['commandcode', 'permission-words-1.100.3-45x24', 'as captured', '45x24'],
    ['opencode', 'permission-words-always-1.19.6-80x24', 'as captured', '80x24'],
    ['opencode', 'permission-words-always-two-1.19.6-80x12', 'as captured', '80x24'],
    ...['permission-words-1.19.6-30x36', 'permission-words-1.19.6-34x30', 'permission-words-always-1.19.6-80x12']
      .flatMap((name): typeof CASES => [['opencode', name, 'as captured', '80x24'], ['opencode', name, 'the other screen', '80x24']]),
  ]
  it.each(CASES)('%s, %s: %s', async (engine, name, drawn, size) => {
    const question = pane(engine, `question-yes-no-${engine === 'opencode' ? '1.19.6' : '1.100.3'}-${size}`), keys: string[] = []
    const lines = stripAnsi(pane(engine, name)).split('\n'), at = lines.findLastIndex((line) => /^ {2}┃ +Review *$/.test(line))
    if (drawn !== 'as captured') expect(at).toBeGreaterThan(0)
    const waits = drawn === 'as captured' ? pane(engine, name) : lines.toSpliced(at, 2, ...PAIR).join('\n')
    // It comes up as the answer to the question before it goes in: that answer's own key is pressed, and none after it.
    const controller = new AskQuestionController({
      questionControlFor: () => undefined, getSession: () => ({ agentId: 'a', sessionId: 's', engine, active: true, boundAt: 1 }),
      capture: async () => keys.length ? waits : question, readQuestion: (_session: unknown, now: string) => parseEngineQuestionPane(engine, now),
      wait: async () => {}, heldRequestId: () => 'r1', sendText: async () => { throw new Error('typed') },
      sendKey: async (_id: string, key: string) => { keys.push(key); return true },
    } as never)
    const answer = await controller.answer({ agentId: 'a', requestId: 'r1', answers: { [read(engine, question).question]: 'Yes' } } as never)
    expect([keys, answer]).toEqual([['1'], { ok: true }])
    // And the permission is told, to be answered on the computer.
    const view = read(engine, waits)
    expect([view.permission, view.typeRow, free(view)]).toEqual([true, null, []])
  })

  it('copilot, its box cut at the pane\'s end', () => {
    const lines = stripAnsi(pane('copilot', 'permission-rows-1.0.80-80x15')).trimEnd().split('\n'), at = lines.findLastIndex((line) => /❯ 1\. Yes/.test(line))
    expect(at).toBeGreaterThan(0)
    const view = read('copilot', lines.toSpliced(at, 5, ...['❯ 1. Submit', '  2. Cancel', ''].map((text) => `│ ${text.padEnd(77)}│`)).join('\n'))
    expect([view.permission, free(view)]).toEqual([true, []])
  })

  it('hermes, its box cut at the pane\'s end', () => {
    const lines = stripAnsi(pane('hermes', 'permission-rows-1.1.1-45x20')).trimEnd().split('\n'), at = lines.findLastIndex((line) => /Allow once/.test(line))
    expect(at).toBeGreaterThan(2)
    const width = lines[at].length - 4, view = read('hermes', [...lines.slice(0, at - 2), ...['❯ 1. Submit', '  2. Cancel'].map((text) => `│ ${text.padEnd(width)} │`), lines[at]].join('\n'))
    expect([view.permission, free(view)]).toEqual([true, []])
  })
})

describe('a question not known by all its engine draws is answered as a permission is', () => {
  const held = (engine: AgentEngine, text: string) => {
    const view = read(engine, text)
    expect(view.typeRow).toBeNull()
    expect(free(view).filter((label) => /^(yes|allow)/i.test(label))).toEqual([])
  }
  const plain = (text: string) => text.replace(/\u001b\[[0-9;:]*[A-Za-z]/g, '').trimEnd()
  const ALL = QUESTIONS.filter(([, size]) => size === '80x24' || size.startsWith('made'))

  it.each(ALL)('%s, %s: with rows under it', (engine, _size, text) => {
    for (const under of ['❯ 1. Yes\n  2. No', '  1 (●) Yes\n  2 (○) No', '❭ 1 Yes\n· 2 No', 'Allow once   Reject', 'something else'])
      held(engine, `${plain(text)}\n${under}\n`)
  })

  it.each(ALL)('%s, %s: with no row for words of one\'s own', (engine, _size, text) => {
    held(engine, plain(text).split('\n').filter((line) => !/type (your|something)|none of the above/i.test(line)).join('\n'))
  })

  it.each(ALL)('%s, %s: with a row for them that is not its last', (engine, _size, text) => {
    const lines = plain(text).split('\n'), at = lines.findLastIndex((line) => /type (your|something)|none of the above/i.test(line))
    const label = /type your own answer|other \(type your (own|answer)\)|type something\.\.\.|type your answer here|none of the above/i.exec(lines[at])![0]
    held(engine, [...lines.slice(0, at + 1), lines[at].replace(label, 'Later'.padEnd(label.length)).replace('3', '4').replace(/\bz\b/, '4'), ...lines.slice(at + 1)].join('\n'))
  })

  it("Hermes's, with another title or another prompt under it", () => {
    const text = plain(pane('hermes', 'question-yes-no-1.1.1-80x24'))
    held('hermes', text.replace(/╭─ Hermes Agent needs your input ─/, '╭─────────────────────────────────'))
    held('hermes', text.replace(/^\? ❯/m, '⚠ ❯'))
    held('hermes', `${text}\n⚠ ❯`)
  })

  it("Command Code's, with no tabs over it", () => {
    held('commandcode', plain(pane('commandcode', 'question-yes-no-two-1.100.3-100x30')).replace('● Theme | ◯ Size | ◯ Review', 'Execute Shell Command'))
  })

  it("OpenCode's, under a permission's title", () => {
    held('opencode', plain(pane('opencode', 'question-yes-no-1.19.6-80x24')).replace(/┃ {2}Should the page.*/, '┃  △ Permission required'))
  })
})
