import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { matchRow } from '../../lib/questionController.js'
import { stripAnsi } from '../kit/pane.js'
import { screenReading } from '../worker/screenProtocol.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.358 in a pane too low for its dialog's answers (#6258), real captures (__fixtures__/README.md): it draws
 * some of them, and a card of those alone would read as all there are.
 */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
/** With no colour, so that a test's change finds its row. */
const plain = (name: string) => stripAnsi(own(name))
const read = (pane: string): QuestionView | null => {
  const { question } = screen.inspect(pane)
  return question?.kind === 'question' ? question : null
}
const answers = (view: QuestionView | null) => view?.rows.map((row) => `${row.number} ${row.label}${row.onComputer ? ' @computer' : ''}`)
const HIDDEN = ['0 Choose @computer']
const BEDS = 'Where should the tomatoes go this spring?', TOPPINGS = 'Which toppings should the pizza page offer?'
const DEEP = 'How deep should the garden pond be?'

describe('a question that hides some of its answers', () => {
  it.each([
    ...['80x14', '80x12', '80x10', '80x8', '80x6', '42x12', '42x9'].map((size) => [`low-question-2.1.358-${size}`, BEDS]),
    ...['80x10', '42x12'].map((size) => [`low-question-moved-2.1.358-${size}`, BEDS]),
    ...['80x14', '80x12', '80x10', '80x8', '80x6'].map((size) => [`low-ticks-2.1.358-${size}`, TOPPINGS]),
    ['low-ticks-moved-2.1.358-80x10', TOPPINGS],
    // Cut before the run at the pane's edge, as every wrapped question is (#6166).
    ...['low-ticks-2.1.358-42x16', 'low-ticks-2.1.358-42x12', 'low-ticks-moved-2.1.358-42x12'].map((name) => [name, 'Which toppings should the pizza…']),
    ['low-question-long-2.1.358-42x39', DEEP],
  ])('%s: its words, and no answer', (name, words) => {
    const view = read(own(name))
    expect(view).toMatchObject({ question: words, multi: false, typeRow: null })
    expect(view?.partial).toBeUndefined()
    expect(answers(view)).toEqual(HIDDEN)
    expect(view?.dialog).not.toMatch(/\d\. /)
    expect(screen.inspect(own(name)).messageHold).toBe('question_open')
  })

  // Its frame is off the pane and its question on two rows, which only the frame's place tells whole.
  it('one whose words can\'t be told whole is told as cut', () => {
    expect(read(own('low-ticks-2.1.358-42x9'))).toMatchObject({ partial: true, question: '' })
  })

  it('all of its answers drawn, it is told as ever', () => {
    expect(read(own('low-question-2.1.358-42x16'))?.rows.map((row) => row.number)).toEqual(['1', '2', '3'])
  })

  // An arrow key, or a pane a row lower, draws other answers: the same question, not rung again.
  it('keeps its name whichever answers are drawn', () => {
    const named = (name: string) => { const { question, rows, mark, place, dialog } = read(own(name))!; return { question, rows, mark, place, dialog } }
    const first = named('low-question-2.1.358-80x12')
    expect(first).toMatchObject({ mark: expect.stringMatching(/^[0-9a-f]{8}$/), place: 0 })
    for (const name of ['80x14', '80x10', '80x8'].map((size) => `low-question-2.1.358-${size}`)) expect(named(name)).toEqual(first)
    expect(named('low-question-moved-2.1.358-80x10')).toEqual(first)
  })

  it.each([
    ['cut short', '  +2 mo'],
    ['one it can\'t read', '  …'],
    ['gone', ''],
  ])('its own row %s: the cut row still says it', (_name, row) => {
    expect(answers(read(plain('low-question-2.1.358-80x12').replace(/^.*\+2 more options.*$/m, row)))).toEqual(HIDDEN)
  })

  it('numbers with a gap are not all of them', () => {
    const gap = plain('low-question-2.1.358-42x16').replace(/^.*2\. [\s\S]*?(?=^.*3\. )/m, '')
    expect(gap).toContain('1. ')
    expect(answers(read(gap))).toEqual(HIDDEN)
  })

  it.each([
    ['wrapped', ' \u2191 1 more line \u00b7 +4 more\n options'],
    ['cut before its number', ' \u2191 1 more line \u00b7 +'],
    ['cut in its first half', ' \u2191 1 more'],
  ])('its own row %s, no row at the edge marked: still hidden', (_name, row) => {
    expect(answers(read(plain('low-question-2.1.358-80x6').replace(/^.*\+3 more options.*$/m, row)))).toEqual(HIDDEN)
  })

  // Its frame off the pane, only its keys say that it is the model's own.
  it('one whose answers are Yes and No is no permission, and its No is none to keep', () => {
    const pane = plain('low-question-2.1.358-80x6').replace(/^.*1\. .*\n.*$/m, '  \u276f 1. Yes, move them\n  \u2193 2. No')
    const view = read(pane)
    expect(view?.permission).toBeUndefined()
    expect(answers(view)).toEqual(HIDDEN)
  })

  // The end of a hidden answer over the first one drawn, not recorded: its words are not the question's.
  it('takes no words of an answer for the question', () => {
    const pane = plain('low-question-moved-2.1.358-80x10').replace(/^(.*2\. )/m, '       Warm and dry\n$1')
    expect(read(pane)).toMatchObject({ partial: true, question: '' })
  })

  // A reply's list over the dialog is none of its answers.
  it('takes no number from the conversation over it', () => {
    const pane = plain('low-question-moved-2.1.358-80x10').replace(/^\n*/, '⏺ Two steps:\n  1. Dig\n\n')
    expect(answers(read(pane))).toEqual(HIDDEN)
  })
})

describe('its own words said by someone else', () => {
  const whole = plain('low-question-2.1.358-42x16')
  const ALL = answers(read(whole))
  it.each([
    ['in an answer\'s description', whole.replace('Easy to move', '+4 more options')],
    ['in an answer', whole.replace('In the greenhouse', '+4 more options')],
    ['in the question', whole.replace('Where should the tomatoes go this', '+4 more options go where in this ')],
    ['in a reply over it', `⏺ Look:\n  +4 more options\n\n${whole}`],
  ])('%s: text', (_name, pane) => {
    expect(answers(read(pane))).toHaveLength(ALL!.length)
    expect(read(pane)!.rows.every((row) => !row.onComputer)).toBe(true)
  })

  it('in a reply with no dialog: no question', () => {
    expect(read('⏺ Pick one:\n  1. Yes\n  +4 more options\n\n────────\n❯ \n────────\n  ? for shortcuts\n')).toBeNull()
  })
})

describe('a permission that hides some of its answers', () => {
  const COMMAND = 'touch notes.txt && cp notes.txt garden-notes-for-the-spring-and-the-summer.txt'

  it.each(['low-permission-2.1.358-80x10', 'low-permission-2.1.358-80x8', 'low-permission-2.1.358-80x6',
    'low-permission-moved-2.1.358-80x10', 'low-permission-2.1.358-42x9'])('%s: still waits, and no answer is offered', (name) => {
    const view = read(own(name))
    expect(view).toMatchObject({ permission: true, multi: false, typeRow: null })
    expect(view?.question).toContain('Bash command')
    expect(answers(view)).toEqual(HIDDEN)
    expect(view?.dialog).not.toMatch(/\d\. /)
    expect(screen.inspect(own(name)).messageHold).toBe('permission_open')
  })

  it('names its command where that is drawn', () => {
    expect(read(own('low-permission-2.1.358-80x10'))?.command).toBe(COMMAND)
  })

  // Not recorded: the cursor on its last row, as the ticks' own capture moves (low-ticks-moved).
  it('keeps its No where No is drawn, and nothing else', () => {
    const last = plain('low-permission-2.1.358-80x8').replace(/^.*1\. .*$/m, ' ↑ 3. Yes, and switch to auto mode\n ❯ 4. No')
    expect(answers(read(last))).toEqual([...HIDDEN, '4 No'])
  })

  // Not recorded at these heights: a fetch asks under the footer a question has.
  it('a fetch that hides its No, too', () => {
    const fetch = plain('permission-fetch-2.1.357-100x30')
    for (const rows of [' \u276f 1. Yes\n \u2191 3 more lines ', '   1. Yes\n \u2193 2. Yes, and don\'t ask again for example.com\n \u2191 2 more lines ']) {
      const pane = fetch.replace(/^ \u276f 1\. [\s\S]*?3\. .*$/m, rows)
      expect(pane).not.toBe(fetch)
      const view = read(pane)
      expect(view).toMatchObject({ permission: true, question: expect.stringContaining('Fetch') })
      expect(answers(view)).toEqual(HIDDEN)
    }
  })

  // The end of a hidden row over the first one drawn, not recorded: a folder's name may read as the No.
  it('keeps no No that is another row\'s words', () => {
    const pane = plain('low-permission-2.1.358-80x8').replace(/^.*1\. .*$/m, '      4. No commands in /tmp/garden\n \u276f 3. Yes, and switch to auto mode')
    expect(answers(read(pane)) ?? HIDDEN).toEqual(HIDDEN)
  })

  it('takes no rows from over its question', () => {
    const pane = plain('low-permission-2.1.358-80x8').replace(/^.*1\. .*\n/m, '').replace(/^ touch .*$/m, ' Do you want to proceed?\n   4. No')
    expect(pane).toContain('4. No')
    expect(read(pane)).toBeNull()
  })

  it('names a file whose question wraps, its frame off the pane', () => {
    const pane = plain('low-permission-2.1.358-80x8').replace(/^[\s\S]*Do you want to proceed\?/, ' Do you want to make this edit to\n garden-notes.txt?')
    expect(read(pane)).toMatchObject({ permission: true, question: 'Do you want to make this edit to garden-notes.txt?' })
  })

  it('all of its answers drawn, it is told as ever', () => {
    for (const name of ['low-permission-2.1.358-80x14', 'low-permission-2.1.358-80x12', 'low-permission-2.1.358-42x12', 'low-permission-moved-2.1.358-42x12']) {
      expect(read(own(name))?.rows.map((row) => row.number)).toEqual(['1', '2', '3', '4'])
    }
  })

  it.each([
    ['a reply over the prompt box', '⏺ Do you want to proceed?\n  1. Yes\n\n────────────\n❯ \n────────────\n  esc to interrupt\n'],
    ['a reply in the same words', ' Do you want to proceed?\n ❯ 1. Yes\n ↑ 2 more lines\n tab to amend · esc to cancel\n────────────\n❯ \n────────────\n  ? for shortcuts\n'],
  ])('%s is none', (_name, pane) => expect(read(pane)).toBeNull())
})

// An app from before may still show the few it was told: its answer finds its own row, or none.
describe('an answer to a list told before', () => {
  it('goes to the row it names, or to none', () => {
    const question = read(own('low-question-2.1.358-80x10'))!, last = plain('low-permission-2.1.358-80x8').replace(/^.*1\. .*$/m, ' ❯ 4. No')
    expect(matchRow(question.rows, 'In the greenhouse')).toBeNull()
    expect(matchRow(read(last)!.rows, 'Yes')).toBeNull()
    expect(matchRow(read(last)!.rows, 'No')?.number).toBe('4')
  })
})

it('reads every low capture here', () => {
  const low = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter((name) => name.startsWith('low-'))
  expect(low).toHaveLength(31)
  for (const name of low) {
    expect(read(own(name.replace('.txt', '')))).not.toBeNull()
    // The core takes no reading its protocol refuses.
    expect(screenReading(screen.inspect(own(name.replace('.txt', '')))), name).toBe(true)
  }
})
