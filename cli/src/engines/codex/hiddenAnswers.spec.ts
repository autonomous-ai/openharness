import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { stripAnsi } from '../kit/pane.js'
import { screenReading } from '../worker/screenProtocol.js'
import { screen } from './screen.js'

/** Codex 0.180.0 in a pane too low for its answers (#6258), real captures: only its footer's `option 1/5` says how many. */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/low-${name}.txt`, import.meta.url), 'utf8')
const read = (pane: string): QuestionView | null => {
  const { question } = screen.inspect(pane)
  return question?.kind === 'question' ? question : null
}
const answers = (view: QuestionView | null) => view?.rows.map((row) => `${row.number} ${row.label}${row.onComputer ? ' @computer' : ''}`)
const HIDDEN = ['0 Choose @computer']

describe('a question of Codex that hides some of its answers', () => {
  it.each(['three-0.180.0-80x10', 'three-0.180.0-80x8', 'three-0.180.0-42x12', 'three-last-0.180.0-80x10',
    'four-0.180.0-80x24', 'four-0.180.0-80x12', 'four-0.180.0-80x10', 'four-0.180.0-80x8', 'four-0.180.0-42x12', 'four-last-0.180.0-80x10',
  ])('%s: its words, and no answer', (name) => {
    const view = read(own(name))
    expect(view?.question).toMatch(name.startsWith('three') ? /^Which colour should the garden shed/ : /^Where should the tomatoes go this/)
    expect(view?.partial).toBeUndefined()
    expect(answers(view)).toEqual(HIDDEN)
    expect(view?.dialog).not.toMatch(/\d\. /)
    expect(screen.inspect(own(name)).messageHold).toBe('question_open')
    expect(screenReading(screen.inspect(own(name)))).toBe(true)
  })

  // The last question's footer reads otherwise (#6262).
  it('the last question of a form too', () => {
    const pane = stripAnsi(own('three-0.180.0-80x10')), last = pane.replace('enter to submit answer', 'enter to submit all')
    expect(last).not.toBe(pane)
    expect(answers(read(last))).toEqual(HIDDEN)
    expect(read(last)?.question).toBe(read(own('three-0.180.0-80x10'))?.question)
  })

  // The count is drawn with nothing hidden too.
  it.each(['three-0.180.0-80x24', 'three-0.180.0-80x12'])('%s: all of them drawn, told as ever', (name) => {
    expect(read(own(name))?.rows.map((row) => row.number)).toEqual(['1', '2', '3', '4'])
  })

  it('its count in an answer\'s words is text', () => {
    const pane = stripAnsi(own('three-0.180.0-80x24')).replace('A dark blue ', 'option 1/9  ')
    expect(read(pane)?.rows).toHaveLength(4)
  })
})

describe('an approval of Codex that hides its No', () => {
  it('still waits, by what it asks, and no answer is offered', () => {
    const view = read(own('command-0.180.0-42x12'))
    expect(view).toMatchObject({ permission: true, question: 'Would you like to run the following command?' })
    expect(answers(view)).toEqual(HIDDEN)
    expect(screen.inspect(own('command-0.180.0-42x12')).messageHold).toBe('permission_open')
  })

  // The cursor on its last row, as drawn in the real run on #6258: only that row is in sight.
  it('keeps its No where that is the row drawn', () => {
    const pane = stripAnsi(own('command-0.180.0-42x12'))
      .replace(/^› 1\. Yes[\s\S]*?\(p\).*$/m, '› 3. No, and tell Codex what to do\n     differently (esc)')
    const view = read(pane)
    expect(view).toMatchObject({ permission: true, question: 'Would you like to run the following command?', rows: [{ label: 'Choose', onComputer: true }, { number: '3' }] })
    expect(view?.rows).toHaveLength(2)
    expect(view?.rows[1].label).toMatch(/^No, and tell Codex what to do/)
  })

  // The reason and the conversation are the model's words, in the title's column.
  it('takes no words of the model for what it asks', () => {
    const pane = stripAnsi(own('command-0.180.0-42x12'))
      .replace(/^ {2}Environment: local.*$/m, '  Reason: To save the notes.\n  Do you want to approve the notes folder?')
    expect(read(pane)).toMatchObject({ permission: true, question: 'Approval required' })
  })

  it('an answered question over it changes nothing', () => {
    const pane = stripAnsi(own('command-0.180.0-42x12'))
    expect(read(pane.replace(/^ {2}Would you/m, '  Question 1/1 (1 unanswered)\n\n$&'))).toMatchObject({ permission: true, question: read(pane)!.question })
  })

  // Not recorded in a low pane: a tool of a server's is allowed by another word.
  it('a tool\'s approval that hides its Cancel, too', () => {
    const tool = stripAnsi(readFileSync(new URL('./__fixtures__/mcp-tool-approval-0.178.0-100x30.txt', import.meta.url), 'utf8'))
    const pane = tool.replace(/^.*4\. Cancel.*\n/m, '')
    expect(pane).not.toBe(tool)
    expect(read(pane)).toMatchObject({ permission: true })
    expect(answers(read(pane))).toEqual(HIDDEN)
  })

  it.each(['80x24', '80x12', '80x10', '80x8'])('all drawn at %s, it is told as ever', (size) => {
    expect(read(own(`command-0.180.0-${size}`))?.rows.map((row) => row.number)).toEqual(['1', '2', '3'])
  })
})

// Not recorded: an approval's last rows alone in sight, under numbered lines that are not its rows.
describe('the row of an approval that declines is its last one', () => {
  const pane = (rows: string) => stripAnsi(own('command-0.180.0-42x12')).replace(/^› 1\. Yes[\s\S]*?\(p\).*$/m, rows)
  const AGAIN = '› 2. Yes, and don\'t ask again for commands\n     that start with `touch notes.txt` (p)'
  const NO = '› 3. No, and tell Codex what to do\n     differently (esc)'
  const reason = (line: string, rows: string) => pane(rows).replace(/^ {2}Environment: local.*$/m, `  Reason: tidy the notes, see list step\n  ${line}`)
  const tool = (line: string, row: number) => {
    const whole = stripAnsi(readFileSync(new URL('./__fixtures__/mcp-tool-approval-0.178.0-100x30.txt', import.meta.url), 'utf8')).split('\n')
    const rows = whole.flatMap((text, i) => /^ {2}(?:›| ) \d\. /.test(text) ? [i] : [])
    return whole.flatMap((text, i) => rows.includes(i) ? (i === rows[row - 1] ? [text.replace(/^ {2}./, '  ›')] : []) : [text.replace('version: 1.2.0', `version: 1\n  ${line}`)]).join('\n')
  }
  const free = (text: string) => (read(text)?.rows ?? []).filter((row) => !row.onComputer).map((row) => `${row.number} ${row.label}`)

  it.each([
    ['a reason\'s line, numbered as the row drawn', reason('2. No, nothing is lost', AGAIN)],
    ['a reason\'s line, numbered before it', reason('1. No, nothing is lost', AGAIN)],
    ['a line of the talk', `• Steps:\n\n  1. No, stop here\n\n${pane(AGAIN)}`],
    ['a line of the talk under a question of its own', `• I would ask:\n\n  Would you like to run the tests?\n  2. No, nothing\n\n${pane(AGAIN)}`],
    ['a tool\'s value, numbered as another row', tool('2. Cancel', 3)],
    ['a tool\'s value, numbered as the row drawn', tool('3. Cancel', 3)],
  ])('%s is never offered', (_name, text) => {
    const view = read(text)
    if (view && !view.partial) expect(free(text)).toEqual([])
  })

  it('the last one is, under a line that declines too', () => {
    for (const line of ['1. No, nothing is lost', '2. No, nothing is lost', '3. Cancel']) {
      const offered = free(reason(line, NO))
      expect(offered, line).toEqual([expect.stringMatching(/^3 No, and tell Codex/)])
    }
    expect(free(reason('1. No, nothing is lost', `  ${AGAIN.slice(2)}\n${NO}`))).toEqual([expect.stringMatching(/^3 No, and tell Codex/)])
  })

  // Real panes of 0.180.0, whose command and its `don't ask again` row hold numbered words.
  it.each([
    ['again-long-0.180.0-42x74', []],
    ['command-row-second-0.180.0-42x24', []],
    ['command-rows-last-0.180.0-80x18', [expect.stringMatching(/^3 No, and tell Codex/)]],
  ])('%s: its rows are the ones right over its keys', (name, offered) => {
    const view = read(own(name))
    expect(view).toMatchObject({ permission: true, rows: [{ label: 'Choose', onComputer: true }], ...(offered.length ? { rows: [{ label: 'Choose' }, { number: '3' }] } : {}) })
    expect(free(own(name))).toEqual(offered)
  })

  // At these heights Codex drops the blank row between the command and its answers.
  it.each([
    ['command-rows-touch-0.180.0-80x15', [expect.stringMatching(/^3 No, and tell Codex/)]],
    ['command-rows-touch-0.180.0-80x17', [expect.stringMatching(/^3 No, and tell Codex/)]],
    ['command-row-touches-0.180.0-42x22', []],
  ])('%s: a command\'s rows that touch them approve nothing', (name, offered) => {
    const view = read(own(name))
    expect(view?.whole).not.toBe(true)
    expect(free(own(name))).toEqual(offered)
  })

  it('a command\'s own rows in the words of answers are not whole, but in Codex\'s very words', () => {
    for (const [first, second] of [['Yes, only show it; ls', 'Yes, and more'], ['Yes, proceed (y)', 'Yes, and don\'t ask again for commands that start with `echo`; ls (p)'],
      ['Yes, proceed (y)', 'Yes, and don\'t ask again for this command in this session (a)'], ['Yes, proceed (";ls;")', 'Yes, and allow these permissions for this session']]) {
      const pane = stripAnsi(own('command-rows-touch-0.180.0-80x15')).replace(/1\. No.*/, `1. ${first}`).replace(/2\. No.*/, `2. ${second}`)
      expect(read(pane)?.whole).toBe(false)
      expect(free(pane)).toEqual([expect.stringMatching(/^3 No, and tell Codex/)])
    }
  })

  it('nor a tool\'s values in the words of a No', () => {
    const pane = tool('1. No a\n  2. No b\n  3. Cancel', 4).replace(/3\. Cancel[\s\S]*?\n(?= {2}› 4\.)/, '3. Cancel\n')
    expect(pane).toMatch(/3\. Cancel\n {2}› 4\. Cancel/)
    expect(free(pane)).toEqual([expect.stringMatching(/^4 Cancel/)])
  })

  // The mark stands in the pane's first column, where no row of a command does.
  it('a command is whole only with the mark on its first answer', () => {
    const whole = stripAnsi(own('command-0.180.0-80x24'))
    expect(read(whole)?.whole).toBe(true)
    const moved = whole.replace('› 1. Yes', '  1. Yes').replace('  3. No', '› 3. No')
    expect(read(moved)?.whole).toBe(false)
    expect(free(moved)).toEqual([expect.stringMatching(/^3 No, and tell Codex/)])
  })

  it('a key of the person\'s own keeps the answers', () => {
    const whole = stripAnsi(own('command-0.180.0-80x24'))
    for (const key of ['ctrl + y', '\u2325 + y', 'f5', '=']) expect(read(whole.replace('proceed (y)', `proceed (${key})`))?.whole, key).toBe(true)
  })

  it('a question of the talk\'s is not what it asks', () => {
    const view = read(`• I would ask:\n\n  Would you like to run the tests?\n  2. Later\n\n${pane(NO).replace(/^[\s\S]*?(?=^ {2}Environment)/m, '')}`)
    expect(view?.question ?? '').not.toContain('tests')
  })
})
